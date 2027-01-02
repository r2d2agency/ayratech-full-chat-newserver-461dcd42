import express from 'express';
import { query } from '../db.js';
import { ensureExtraManagersColumn, normalizeManagerIds } from '../lib/employee-managers.js';
import { authenticate } from '../middleware/auth.js';
import { callAI } from '../lib/ai-caller.js';
import { logInfo, logError } from '../logger.js';
import { findByName } from '../lib/name-key.js';
import {
  TZ,
  DEFAULT_ENTRY,
  DEFAULT_EXIT,
  DEFAULT_PUNCH_TOLERANCE,
  formatHHMM,
  parseHHMMToMinutes,
  timeColumnToMinutes,
  classifyDay,
  dayBalance,
  accumulate,
  punchTypeAt,
  withDayTypes,
} from '../lib/time-calc.js';
import { resolveDaySchedule } from '../lib/work-schedule.js';
import { vacationStatusFor } from '../lib/vacation-status.js';
import { medicalDay } from '../lib/medical-day.js';
import { registerMedicalEdit } from '../lib/medical-edit.js';
import { closureRange, isClosedOn, planClosure } from '../lib/period-closure.js';
import { listAppDevices } from '../lib/app-devices.js';
import { employersInPeriod } from '../lib/rh-companies.js';
import { listDuplicates, removeDuplicates, restoreBatch } from '../lib/punch-duplicates.js';


const router = express.Router();

// Public route for client-side logging (must be BEFORE router.use(authenticate))
router.post('/client-logs', async (req, res) => {
  try {
    const { logFromClient } = await import('../logger.js');
    const { level, event, payload } = req.body;
    
    // Enrich with request context (userId will be null if not authenticated, which is expected for public logs)
    const enrichedPayload = {
      ...payload,
      ip: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress,
      user_id: req.userId || null
    };

    logFromClient(level || 'info', event || 'client_event', enrichedPayload);
    res.json({ ok: true });
  } catch (err) {
    console.error('Client logs error:', err);
    res.status(500).json({ error: 'Erro ao registrar log do cliente' });
  }
});

router.use(authenticate);

const BR_GEOCODE_USER_AGENT = 'Ayratech/1.0 (suporte@ayratech.app.br)';

function splitAddressAndNumber(address = '') {
  const normalized = String(address || '').trim().replace(/\s+/g, ' ');
  const match = normalized.match(/^(.*?)(?:,\s*|\s+)(?:n[ºo°.]?\s*)?(\d{1,6}[a-zA-Z]?)\s*$/i);
  if (!match) return { street: normalized, number: '' };
  return {
    street: String(match[1] || '').trim().replace(/,$/, ''),
    number: String(match[2] || '').trim(),
  };
}

function normalizeGeocodeInput({ address, address_number, complement, neighborhood, city, state, zip_code, requireComplete = false }) {
  const parsed = splitAddressAndNumber(address);
  const cleanZip = String(zip_code || '').replace(/\D/g, '');
  const street = String(parsed.street || '').trim();
  const number = String(address_number || parsed.number || '').trim();
  const normalized = {
    street,
    number,
    complement: String(complement || '').trim(),
    neighborhood: String(neighborhood || '').trim(),
    city: String(city || '').trim(),
    state: String(state || '').trim().toUpperCase(),
    cleanZip,
  };

  if (requireComplete) {
    if (!street || !number || !normalized.neighborhood || !normalized.city || !normalized.state || cleanZip.length !== 8) {
      return {
        normalized,
        validationError: 'Endereço incompleto: informe rua, número, bairro, cidade, UF e CEP válido (8 dígitos).',
      };
    }
  }

  return { normalized, validationError: null };
}

function buildGeocodeCandidates(normalized) {
  const { street, number, complement, neighborhood, city, state, cleanZip } = normalized;
  const streetWithNumber = [street, number].filter(Boolean).join(', ');
  const streetWithComplement = [streetWithNumber, complement].filter(Boolean).join(', ');

  return [
    [streetWithComplement, neighborhood, `${city} - ${state}`, cleanZip, 'Brasil'].filter(Boolean).join(', '),
    [streetWithComplement, neighborhood, city, state, cleanZip, 'Brasil'].filter(Boolean).join(', '),
    [streetWithComplement, neighborhood, city, state, 'Brasil'].filter(Boolean).join(', '),
    [streetWithNumber, neighborhood, `${city} - ${state}`, cleanZip, 'Brasil'].filter(Boolean).join(', '),
    [streetWithNumber, neighborhood, city, state, cleanZip, 'Brasil'].filter(Boolean).join(', '),
    [streetWithNumber, neighborhood, city, state, 'Brasil'].filter(Boolean).join(', '),
    [street, neighborhood, city, state, cleanZip, 'Brasil'].filter(Boolean).join(', '),
  ].filter((candidate, index, arr) => candidate && arr.indexOf(candidate) === index);
}

async function geocodeAddressWithFallback(input, options = {}) {
  const { requireComplete = false } = options;
  const { normalized, validationError } = normalizeGeocodeInput({ ...input, requireComplete });
  const candidates = buildGeocodeCandidates(normalized);

  if (validationError) {
    return {
      geo: null,
      validationError,
      attemptedAddress: candidates[0] || [normalized.street, normalized.number, normalized.complement, normalized.neighborhood, normalized.city, normalized.state, normalized.cleanZip, 'Brasil'].filter(Boolean).join(', '),
    };
  }

  for (const candidate of candidates) {
    try {
      const q = encodeURIComponent(candidate);
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=br&q=${q}`;
      const res = await fetch(url, { headers: { 'User-Agent': BR_GEOCODE_USER_AGENT } });
      const data = await res.json();
      if (Array.isArray(data) && data[0]) {
        return {
          geo: {
            lat: parseFloat(data[0].lat),
            lng: parseFloat(data[0].lon),
            display_name: data[0].display_name,
          },
          validationError: null,
          attemptedAddress: candidate,
        };
      }
    } catch (_) {}
  }

  return { geo: null, validationError: null, attemptedAddress: candidates[0] || '' };
}

// Auto-geocode using canonical Brazilian address + Nominatim
async function autoGeocodeAddress(address, city, state, zip_code, neighborhood, address_number = null, complement = null) {
  const result = await geocodeAddressWithFallback({ address, address_number, complement, neighborhood, city, state, zip_code });
  return result.geo;
}

// Importação em massa: localiza os endereços um por vez, em segundo plano, sem
// segurar a importação nem sobrecarregar o serviço de mapas.
let geocodeQueue = Promise.resolve();
function queueEmployeeGeocode(employeeId, d) {
  geocodeQueue = geocodeQueue.then(async () => {
    const geo = await autoGeocodeAddress(d.address, d.city, d.state, d.zip_code, d.neighborhood, d.address_number, d.complement);
    if (geo) {
      await query(
        'UPDATE employees SET home_latitude=$2, home_longitude=$3 WHERE id=$1 AND home_latitude IS NULL AND home_longitude IS NULL',
        [employeeId, geo.lat, geo.lng]
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }).catch((e) => logError('rh.employees.import_geocode', e, { employee_id: employeeId }));
}

// Importação em massa: quem já foi importado sem CPF é reconhecido pelo nome,
// para importar a mesma planilha de novo não duplicar ninguém. Nome igual com
// outro CPF é outra pessoa.
async function findImportedByName(orgId, fullName, cpfDigits) {
  const { rows } = await query(
    `SELECT id FROM employees
      WHERE organization_id = $1
        AND LOWER(REGEXP_REPLACE(BTRIM(full_name), '\\s+', ' ', 'g')) = LOWER(REGEXP_REPLACE(BTRIM($2::text), '\\s+', ' ', 'g'))
        AND ($3::text = '' OR COALESCE(REGEXP_REPLACE(cpf, '\\D', '', 'g'), '') = '')
      LIMIT 2`,
    [orgId, fullName, cpfDigits]
  );
  if (rows.length > 1) throw new Error('Há mais de um colaborador com este nome no cadastro. Coloque o CPF na planilha.');
  return rows[0] || null;
}

// Importação em massa: vincula a jornada a quem ainda não tem. A vigência começa
// na admissão, para o cartão de ponto já calcular os dias anteriores. Devolve
// true quando a pessoa já tinha outra jornada, que é mantida.
async function linkImportedSchedule(orgId, employeeId, scheduleId) {
  const sched = await query('SELECT id FROM work_schedules WHERE id = $1 AND organization_id = $2', [scheduleId, orgId]);
  if (!sched.rows[0]) throw new Error('Jornada não encontrada');
  const current = await query(
    'SELECT schedule_id FROM employee_schedules WHERE employee_id = $1 AND organization_id = $2 AND active = true AND (end_date IS NULL OR end_date >= CURRENT_DATE) ORDER BY start_date DESC LIMIT 1',
    [employeeId, orgId]
  );
  if (current.rows[0]) return current.rows[0].schedule_id !== scheduleId;
  await query(
    `INSERT INTO employee_schedules (organization_id, employee_id, schedule_id, start_date)
     SELECT e.organization_id, e.id, $2, COALESCE(e.admission_date, (NOW() AT TIME ZONE 'America/Sao_Paulo')::date)
       FROM employees e WHERE e.id = $1`,
    [employeeId, scheduleId]
  );
  await syncEmployeeScheduleWithId(employeeId, scheduleId);
  return false;
}

let holidaysInfraPromise = null;
const seededHolidayYears = new Set();

function padDatePart(value) {
  return String(value).padStart(2, '0');
}

function formatHolidayDate(year, month, day) {
  return `${year}-${padDatePart(month)}-${padDatePart(day)}`;
}

function calculateEasterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function addUtcDays(date, days) {
  const nextDate = new Date(date);
  nextDate.setUTCDate(nextDate.getUTCDate() + days);
  return nextDate;
}

function toIsoDate(date) {
  return formatHolidayDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function getBrazilNationalHolidays(year) {
  const safeYear = Number(year);
  if (!Number.isInteger(safeYear) || safeYear < 2000 || safeYear > 2100) {
    return [];
  }

  const easterSunday = calculateEasterSunday(safeYear);
  const goodFriday = addUtcDays(easterSunday, -2);

  return [
    { name: 'Confraternização Universal', holiday_date: formatHolidayDate(safeYear, 1, 1), type: 'nacional', recurring: true },
    { name: 'Paixão de Cristo', holiday_date: toIsoDate(goodFriday), type: 'nacional', recurring: false },
    { name: 'Tiradentes', holiday_date: formatHolidayDate(safeYear, 4, 21), type: 'nacional', recurring: true },
    { name: 'Dia do Trabalho', holiday_date: formatHolidayDate(safeYear, 5, 1), type: 'nacional', recurring: true },
    { name: 'Independência do Brasil', holiday_date: formatHolidayDate(safeYear, 9, 7), type: 'nacional', recurring: true },
    { name: 'Nossa Senhora Aparecida', holiday_date: formatHolidayDate(safeYear, 10, 12), type: 'nacional', recurring: true },
    { name: 'Finados', holiday_date: formatHolidayDate(safeYear, 11, 2), type: 'nacional', recurring: true },
    { name: 'Proclamação da República', holiday_date: formatHolidayDate(safeYear, 11, 15), type: 'nacional', recurring: true },
    { name: 'Natal', holiday_date: formatHolidayDate(safeYear, 12, 25), type: 'nacional', recurring: true },
  ];
}

async function ensureHolidaysInfrastructure() {
  if (!holidaysInfraPromise) {
    holidaysInfraPromise = (async () => {
      await query(`
        CREATE TABLE IF NOT EXISTS holidays (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          name VARCHAR(255) NOT NULL,
          holiday_date DATE NOT NULL,
          type VARCHAR(20) DEFAULT 'nacional',
          state VARCHAR(2),
          city VARCHAR(100),
          recurring BOOLEAN DEFAULT true,
          active BOOLEAN DEFAULT true,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )
      `);
      await query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE`);
      await query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS name VARCHAR(255)`);
      await query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS holiday_date DATE`);
      await query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS type VARCHAR(20) DEFAULT 'nacional'`);
      await query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS state VARCHAR(2)`);
      await query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS city VARCHAR(100)`);
      await query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS recurring BOOLEAN DEFAULT true`);
      await query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT true`);
      await query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()`);
      await query(`ALTER TABLE holidays ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()`);
      await query(`CREATE INDEX IF NOT EXISTS idx_holidays_org ON holidays(organization_id)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_holidays_date ON holidays(holiday_date)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_holidays_type ON holidays(type)`);
      await query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_holidays_org_name_date ON holidays(organization_id, name, holiday_date)`);
    })().catch((error) => {
      holidaysInfraPromise = null;
      throw error;
    });
  }

  return holidaysInfraPromise;
}

async function seedNationalHolidays(orgId, year) {
  const safeYear = Number(year);
  const holidays = getBrazilNationalHolidays(safeYear);
  if (!orgId || !holidays.length) {
    return;
  }

  const cacheKey = `${orgId}:${safeYear}`;
  if (seededHolidayYears.has(cacheKey)) {
    return;
  }

  await Promise.all(
    holidays.map((holiday) =>
      query(
        `INSERT INTO holidays (organization_id, name, holiday_date, type, state, city, recurring, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,true)
         ON CONFLICT (organization_id, name, holiday_date) DO NOTHING`,
        [orgId, holiday.name, holiday.holiday_date, holiday.type, null, null, holiday.recurring]
      )
    )
  );

  seededHolidayYears.add(cacheKey);
}

router.use('/holidays', async (req, res, next) => {
  try {
    await ensureHolidaysInfrastructure();

    if (req.method === 'GET') {
      const orgId = req.query.org_id || await getUserOrgId(req.userId);
      const requestedYear = Number(req.query.year || new Date().getFullYear());
      if (orgId && Number.isInteger(requestedYear)) {
        await seedNationalHolidays(orgId, requestedYear);
      }
    }

    next();
  } catch (err) {
    logError('rh.holidays.bootstrap', err, { user_id: req.userId, path: req.path, method: req.method });
    res.status(500).json({ error: err?.message || 'Erro ao inicializar feriados' });
  }
});

let employeeExtraColsReady = false;
async function ensureEmployeeExtraColumns() {
  if (employeeExtraColsReady) return;
  try {
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS voter_zone VARCHAR(20)`);
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS voter_section VARCHAR(20)`);
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS skin_color VARCHAR(50)`);
    // facial_required: null = segue config da organização; true = sempre exigir; false = dispensado
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS facial_required BOOLEAN`);
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS punch_tolerance_minutes INTEGER`);
    // Ações: permissões para bater ponto
    // punch_requires_checkin: true = só pode bater ponto após fazer check-in numa loja/rota
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS punch_requires_checkin BOOLEAN DEFAULT false`);
    // punch_without_active_route: true = pode bater ponto sem ter uma rota ativa
    await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS punch_without_active_route BOOLEAN DEFAULT false`);
    // Outros supervisores além do principal (direct_manager_id)
    await ensureExtraManagersColumn();
    EMPLOYEE_TABLE_COLS_CACHE = null;
    employeeExtraColsReady = true;

  } catch (e) {
    logError('rh.employees.ensureExtraCols', e);
  }
}

router.use('/employees', async (req, _res, next) => {
  await ensureEmployeeExtraColumns();
  next();
});

// Colunas reais da tabela employees que podem ser gravadas
const EMPLOYEE_UPDATABLE_COLS = new Set([
  'full_name','social_name','cpf','rg','rg_issuer','birth_date','gender','marital_status',
  'email','phone','phone2','address','address_number','complement','neighborhood','city',
  'state','zip_code','registration_number','worker_profile','employment_type','position',
  'role_level','branch_id','pdv_id','department_id','cost_center_id','direct_manager_id',
  'admission_date','contract_end_date','salary','work_schedule','bank_name','bank_agency',
  'bank_account','bank_account_type','pix_key','pix_key_type','ctps_number','ctps_series',
  'pis_pasep','voter_id','voter_zone','voter_section','skin_color','cnpj','company_name',
  'status','photo_url','home_latitude','home_longitude','facial_required','punch_tolerance_minutes',
  'punch_requires_checkin','punch_without_active_route','extra_manager_ids'
]);

let EMPLOYEE_TABLE_COLS_CACHE = null;
async function getEmployeeTableColumns() {
  if (EMPLOYEE_TABLE_COLS_CACHE) return EMPLOYEE_TABLE_COLS_CACHE;
  const res = await query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'employees'`
  );
  EMPLOYEE_TABLE_COLS_CACHE = new Set(res.rows.map((r) => r.column_name));
  return EMPLOYEE_TABLE_COLS_CACHE;
}

// A foto do cadastro facial é gravada na própria ficha (a imagem inteira, não um
// link). Na lista, isso baixava a foto e a biometria de todos os colaboradores a
// cada abertura da tela. Quem precisa delas usa as rotas de biometria.
const EMPLOYEE_LIST_HIDDEN_COLS = new Set(['face_photo_url', 'face_descriptor']);
async function getEmployeeListColumns() {
  const cols = [...await getEmployeeTableColumns()].filter((c) => !EMPLOYEE_LIST_HIDDEN_COLS.has(c));
  return cols.length ? cols.map((c) => `e."${c}"`).join(', ') : 'e.*';
}

function emptyToNull(value) {

  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  return value;
}

function parseOptionalInteger(value) {
  const normalized = emptyToNull(value);
  if (normalized === null) return null;
  const parsed = Number.parseInt(String(normalized), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeEmployeePayload(body = {}) {
  // Sem jornada explícita, grava NULL para que o ponto use a jornada global
  // da organização (valor legado '08:00-17:00' tinha precedência indevida).
  const workSchedule = body.work_schedule
    ? (typeof body.work_schedule === 'object' ? JSON.stringify(body.work_schedule) : String(body.work_schedule))
    : null;

  return {
    ...body,
    full_name: typeof body.full_name === 'string' ? body.full_name.trim() : body.full_name,
    social_name: emptyToNull(body.social_name),
    cpf: emptyToNull(body.cpf),
    rg: emptyToNull(body.rg),
    rg_issuer: emptyToNull(body.rg_issuer),
    birth_date: emptyToNull(body.birth_date),
    gender: emptyToNull(body.gender),
    marital_status: emptyToNull(body.marital_status),
    email: emptyToNull(body.email),
    phone: emptyToNull(body.phone),
    phone2: emptyToNull(body.phone2),
    address: emptyToNull(body.address),
    address_number: emptyToNull(body.address_number),
    complement: emptyToNull(body.complement),
    neighborhood: emptyToNull(body.neighborhood),
    city: emptyToNull(body.city),
    state: (() => {
      const raw = emptyToNull(body.state);
      if (!raw) return null;
      const s = String(raw).trim().toUpperCase();
      if (s.length <= 2) return s;
      const UF_MAP = {
        'ACRE':'AC','ALAGOAS':'AL','AMAPA':'AP','AMAZONAS':'AM','BAHIA':'BA',
        'CEARA':'CE','DISTRITO FEDERAL':'DF','ESPIRITO SANTO':'ES','GOIAS':'GO',
        'MARANHAO':'MA','MATO GROSSO':'MT','MATO GROSSO DO SUL':'MS',
        'MINAS GERAIS':'MG','PARA':'PA','PARAIBA':'PB','PARANA':'PR',
        'PERNAMBUCO':'PE','PIAUI':'PI','RIO DE JANEIRO':'RJ',
        'RIO GRANDE DO NORTE':'RN','RIO GRANDE DO SUL':'RS','RONDONIA':'RO',
        'RORAIMA':'RR','SANTA CATARINA':'SC','SAO PAULO':'SP','SERGIPE':'SE',
        'TOCANTINS':'TO',
      };
      const normalized = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return UF_MAP[normalized] || s.substring(0, 2);
    })(),
    zip_code: emptyToNull(body.zip_code),
    registration_number: emptyToNull(body.registration_number),
    worker_profile: emptyToNull(body.worker_profile) || 'operacional',
    employment_type: emptyToNull(body.employment_type) || 'clt',
    position: emptyToNull(body.position),
    role_level: emptyToNull(body.role_level),
    branch_id: emptyToNull(body.branch_id),
    pdv_id: emptyToNull(body.branch_id),
    department_id: emptyToNull(body.department_id),
    cost_center_id: emptyToNull(body.cost_center_id),
    direct_manager_id: emptyToNull(body.direct_manager_id),
    extra_manager_ids: normalizeManagerIds(body.extra_manager_ids, emptyToNull(body.direct_manager_id)),
    admission_date: emptyToNull(body.admission_date),
    contract_end_date: emptyToNull(body.contract_end_date),
    salary: emptyToNull(body.salary) ?? 0,
    work_schedule: workSchedule,
    bank_name: emptyToNull(body.bank_name),
    bank_agency: emptyToNull(body.bank_agency),
    bank_account: emptyToNull(body.bank_account),
    bank_account_type: emptyToNull(body.bank_account_type),
    pix_key: emptyToNull(body.pix_key),
    pix_key_type: emptyToNull(body.pix_key_type),
    ctps_number: emptyToNull(body.ctps_number),
    ctps_series: emptyToNull(body.ctps_series),
    pis_pasep: emptyToNull(body.pis_pasep),
    voter_id: emptyToNull(body.voter_id),
    voter_zone: emptyToNull(body.voter_zone),
    voter_section: emptyToNull(body.voter_section),
    skin_color: emptyToNull(body.skin_color),
    cnpj: emptyToNull(body.cnpj),
    company_name: emptyToNull(body.company_name),
    status: emptyToNull(body.status) || 'ativo',
    photo_url: emptyToNull(body.photo_url),
    salary_items: Array.isArray(body.salary_items) ? body.salary_items : [],
    benefits: Array.isArray(body.benefits) ? body.benefits : [],
    home_latitude: emptyToNull(body.home_latitude) ? Number(body.home_latitude) : null,
    home_longitude: emptyToNull(body.home_longitude) ? Number(body.home_longitude) : null,
    punch_tolerance_minutes: parseOptionalInteger(body.punch_tolerance_minutes),
    punch_requires_checkin: body.punch_requires_checkin === true ? true : body.punch_requires_checkin === false ? false : null,
    punch_without_active_route: body.punch_without_active_route === true ? true : body.punch_without_active_route === false ? false : null,
  };
}


// Helper: get user org_id
async function getUserOrgId(userId) {
  if (!userId) return null;
  const r = await query(
    `SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`,
    [userId]
  );
  return r.rows[0]?.organization_id;
}

// Helper: audit log
async function auditLog(orgId, entityType, entityId, action, changes, userId) {
  for (const ch of changes) {
    await query(
      `INSERT INTO rh_audit_log (organization_id, entity_type, entity_id, action, field_name, old_value, new_value, changed_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [orgId, entityType, entityId, action, ch.field, ch.oldVal, ch.newVal, userId]
    );
  }
}

// ===== EMPLOYEES =====

// List employees
router.get('/employees', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);

    // Portal da marca: trava a listagem de colaboradores à marca do usuário logado
    const member = await query('SELECT brand_id FROM organization_members WHERE user_id=$1 AND organization_id=$2 LIMIT 1', [req.userId, orgId]);
    const lockedBrandId = member.rows[0]?.brand_id || null;

    const { status, search, department_id, branch_id } = req.query;
    const brand_id = lockedBrandId || req.query.brand_id;
    const listColumns = await getEmployeeListColumns();
    let sql = `SELECT ${listColumns}, d.name as department_name, b.name as branch_name,
               CASE WHEN caa.access_status IN ('liberado','aguardando_login','ativo') THEN true ELSE false END as promotor_access,
               COALESCE(caa.access_status, 'sem_acesso') as app_access_status,
               caa.last_login as app_last_login
               FROM employees e
               LEFT JOIN rh_departments d ON d.id = e.department_id
               LEFT JOIN branches b ON b.id = e.branch_id
               LEFT JOIN collaborator_app_access caa ON caa.employee_id = e.id
               WHERE e.organization_id = $1`;
    const params = [orgId];
    let idx = 2;

    if (status) { sql += ` AND e.status = $${idx++}`; params.push(status); }
    if (department_id) { sql += ` AND e.department_id = $${idx++}`; params.push(department_id); }
    if (branch_id) { sql += ` AND e.branch_id = $${idx++}`; params.push(branch_id); }
    if (brand_id) { sql += ` AND EXISTS (SELECT 1 FROM merch_routes r WHERE r.promoter_id = e.id AND r.brand_id = $${idx})`; params.push(brand_id); idx++; }
    if (search) { sql += ` AND (e.full_name ILIKE $${idx} OR e.cpf ILIKE $${idx} OR e.email ILIKE $${idx})`; params.push(`%${search}%`); idx++; }

    sql += ` ORDER BY e.full_name`;
    const result = await query(sql, params);
    res.json(result.rows);
  } catch (err) {
    logError('rh.employees.list', err);
    res.status(500).json({ error: 'Erro ao listar colaboradores' });
  }
});

// Get single employee
router.get('/employees/:id', async (req, res) => {
  try {
    const result = await query(
      `SELECT e.*, d.name as department_name, b.name as branch_name, cc.name as cost_center_name
       FROM employees e
       LEFT JOIN rh_departments d ON d.id = e.department_id
       LEFT JOIN branches b ON b.id = e.branch_id
       LEFT JOIN cost_centers cc ON cc.id = e.cost_center_id
       WHERE e.id = $1`, [req.params.id]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Não encontrado' });
    res.json(result.rows[0]);
  } catch (err) {
    logError('rh.employees.get', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// Create employee
router.post('/employees', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada para o usuário' });

    const d = normalizeEmployeePayload(req.body);
    d.facial_required = req.body.facial_required === undefined ? null : req.body.facial_required;

    if (!d.full_name) return res.status(400).json({ error: 'Nome do colaborador é obrigatório' });

    const bulkImport = req.body.bulk_import === true;
    const respond = async (employee, updated) => {
      if (!bulkImport) return res.json(employee);
      const scheduleKept = req.body.schedule_id ? await linkImportedSchedule(orgId, employee.id, req.body.schedule_id) : false;
      return res.json({ ...employee, import_updated: updated, schedule_kept: scheduleKept });
    };
    if (bulkImport && d.department_id) {
      const dept = await query('SELECT id FROM rh_departments WHERE id = $1 AND organization_id = $2', [d.department_id, orgId]);
      if (!dept.rows[0]) return res.status(400).json({ error: 'Departamento não encontrado' });
    }

    // Upsert: se CPF existir na mesma org, atualiza em vez de duplicar
    const cleanCpf = String(d.cpf || '').replace(/\D/g, '');
    if (cleanCpf.length >= 11 || bulkImport) {
      const byCpf = cleanCpf.length < 11 ? null : (await query(
        `SELECT id FROM employees WHERE organization_id = $1 AND REPLACE(REPLACE(REPLACE(cpf, '.', ''), '-', ''), ' ', '') = $2 LIMIT 1`,
        [orgId, cleanCpf]
      )).rows[0];
      const found = byCpf || (bulkImport ? await findImportedByName(orgId, d.full_name, cleanCpf) : null);
      if (found) {
        // Atualiza o existente com os novos dados
        const empId = found.id;
        const updateFields = [];
        const updateValues = [];
        let pi = 1;
        const skipKeys = ['organization_id', 'created_by', 'salary_items', 'benefits'];
        for (const [k, v] of Object.entries(d)) {
          if (skipKeys.includes(k) || !EMPLOYEE_UPDATABLE_COLS.has(k)) continue;
          if (v === null || v === undefined || v === '') continue;
          // Só o que veio no pedido: o valor padrão (salário 0, "operacional",
          // "ativo") não pode apagar o que já está no cadastro.
          if (emptyToNull(req.body[k === 'pdv_id' ? 'branch_id' : k]) === null) continue;
          updateFields.push(`${k} = $${pi++}`);
          updateValues.push(v);
        }
        if (updateFields.length) {
          updateValues.push(empId);
          await query(`UPDATE employees SET ${updateFields.join(', ')}, updated_at = NOW() WHERE id = $${pi}`, updateValues);
        }
        const updated = await query(`SELECT * FROM employees WHERE id = $1`, [empId]);
        return await respond(updated.rows[0], true);
      }
    }

    // Auto-geocode home address if no coordinates provided
    // (na importação em massa isso fica para depois: a busca leva segundos por pessoa)
    const needsGeocode = !d.home_latitude && !d.home_longitude && (d.address || d.city);
    if (needsGeocode && !bulkImport) {
      const geo = await autoGeocodeAddress(d.address, d.city, d.state, d.zip_code, d.neighborhood, d.address_number, d.complement);
      if (geo) { d.home_latitude = geo.lat; d.home_longitude = geo.lng; }
    }

    // INSERT dinâmico: usa somente colunas que realmente existem na tabela employees
    const tableCols = await getEmployeeTableColumns();

    const insertData = {
      organization_id: orgId,
      created_by: req.userId,
      salary_items: JSON.stringify(d.salary_items || []),
      benefits: JSON.stringify(d.benefits || []),
    };

    for (const col of EMPLOYEE_UPDATABLE_COLS) {
      if (d[col] !== undefined) insertData[col] = d[col];
    }
    // pdv_id e branch_id apontam para a mesma unidade
    const unitId = d.pdv_id || d.branch_id || null;
    if (unitId) {
      insertData.pdv_id = unitId;
      insertData.branch_id = unitId;
    }

    const cols = [];
    const placeholders = [];
    const values = [];
    for (const [k, v] of Object.entries(insertData)) {
      if (!tableCols.has(k)) continue;
      cols.push(k);
      values.push(v === undefined ? null : v);
      placeholders.push(`$${values.length}`);
    }

    const result = await query(
      `INSERT INTO employees (${cols.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
      values
    );


    // Auto-sync schedule if a branch/HQ is linked on creation
    if (result.rows[0] && d.branch_id) {
      try {
        const branchRes = await query(`SELECT schedule_id FROM pdvs WHERE id = $1`, [d.branch_id]);
        const branch = branchRes.rows[0];
        if (branch?.schedule_id) {
          await syncEmployeeScheduleWithId(result.rows[0].id, branch.schedule_id);
        }
      } catch (e) {
        logError('rh.employees.create.auto_sync', e);
      }
    }

    await auditLog(orgId, 'employee', result.rows[0].id, 'create', [{ field: 'full_name', oldVal: null, newVal: d.full_name }], req.userId);
    if (needsGeocode && bulkImport) queueEmployeeGeocode(result.rows[0].id, d);
    await respond(result.rows[0], false);

  } catch (err) {
    logError('rh.employees.create', err, { body: req.body });
    const message = err?.message || 'Erro ao criar colaborador';
    res.status(400).json({
      error: message,
      details: err?.detail || null,
      code: err?.code || null,
      column: err?.column || null,
      constraint: err?.constraint || null,
    });
  }

});

// Update employee
router.put('/employees/:id', async (req, res) => {
  try {
    // Only process fields actually sent in the request body
    const allowedCols = new Set([
      'full_name','social_name','cpf','rg','rg_issuer','birth_date','gender','marital_status',
      'email','phone','phone2','address','address_number','complement','neighborhood','city',
      'state','zip_code','registration_number','worker_profile','employment_type','position',
      'role_level','branch_id','department_id','cost_center_id','direct_manager_id',
      'admission_date','contract_end_date','salary','work_schedule','bank_name','bank_agency',
      'bank_account','bank_account_type','pix_key','pix_key_type','ctps_number','ctps_series','pis_pasep',
      'voter_id','voter_zone','voter_section','skin_color','cnpj',
      'company_name','status','photo_url','salary_items','benefits',
      'home_latitude','home_longitude','facial_required','punch_tolerance_minutes',
      'punch_requires_checkin','punch_without_active_route','extra_manager_ids'
    ]);


    const sentKeys = Object.keys(req.body).filter(k => allowedCols.has(k));
    if (!sentKeys.length) {
      const existing = await query(`SELECT * FROM employees WHERE id = $1`, [req.params.id]);
      return existing.rows[0] ? res.json(existing.rows[0]) : res.status(404).json({ error: 'Não encontrado' });
    }

    // Normalize only sent fields
    const d = {};
    const jsonbFields = ['salary_items', 'benefits'];
    for (const k of sentKeys) {
      if (k === 'work_schedule') {
        d[k] = req.body[k] == null || req.body[k] === ''
          ? null
          : (typeof req.body[k] === 'object' ? JSON.stringify(req.body[k]) : String(req.body[k]));
      } else if (k === 'extra_manager_ids') {
        d[k] = normalizeManagerIds(req.body[k], req.body.direct_manager_id);
      } else if (jsonbFields.includes(k)) {
        d[k] = JSON.stringify(Array.isArray(req.body[k]) ? req.body[k] : []);
      } else {
        d[k] = emptyToNull(req.body[k]);
      }
    }

    // Special logic: If a new Branch/HQ (branch_id/pdv_id) is being linked, 
    // check if it's a "Sede" type and update the work journey accordingly.
    if (sentKeys.includes('branch_id') || sentKeys.includes('pdv_id')) {
      const targetPdvId = d.branch_id || d.pdv_id;
      if (targetPdvId) {
        try {
          const pdvRes = await query(`SELECT type, name, schedule_id FROM pdvs WHERE id = $1`, [targetPdvId]);
          const pdv = pdvRes.rows[0];
          // If it's a headquarters (sede), we could auto-apply a default journey if requested,
          // but for now we just ensure the link is consistent.
          d.pdv_id = targetPdvId;
          d.branch_id = targetPdvId;

          // Auto-sync schedule if the branch/HQ has one linked
          if (pdv?.schedule_id) {
            await syncEmployeeScheduleWithId(req.params.id, pdv.schedule_id);
          }
        } catch (e) {
          logError('rh.employees.update.pdv_sync', e);
        }
      }
    }


    // Auto-geocode home address if address changed and no coords sent
    const addressChanged = ['address', 'city', 'state', 'zip_code'].some(k => sentKeys.includes(k));
    if (addressChanged && !d.home_latitude && !d.home_longitude) {
      const addrVal = d.address || req.body.address;
      const addressNumberVal = d.address_number || req.body.address_number;
      const complementVal = d.complement || req.body.complement;
      const cityVal = d.city || req.body.city;
      const stateVal = d.state || req.body.state;
      const zipVal = d.zip_code || req.body.zip_code;
      const neighborhoodVal = d.neighborhood || req.body.neighborhood;
      if (addrVal || cityVal) {
        try {
          const geo = await autoGeocodeAddress(addrVal, cityVal, stateVal, zipVal, neighborhoodVal, addressNumberVal, complementVal);
          if (geo) { d.home_latitude = geo.lat; d.home_longitude = geo.lng; }
        } catch (geoErr) {
          logError('rh.employees.update.geocode', geoErr);
        }
      }
    }

    const old = await query(`SELECT * FROM employees WHERE id = $1`, [req.params.id]);
    if (!old.rows[0]) return res.status(404).json({ error: 'Não encontrado' });

    const fields = Object.keys(d);
    const sets = fields.map((f, i) => `${f} = $${i + 2}`);
    sets.push(`updated_at = NOW()`);
    const vals = fields.map(f => d[f]);

    const result = await query(
      `UPDATE employees SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
      [req.params.id, ...vals]
    );

    const changes = fields
      .filter(f => String(old.rows[0][f]) !== String(d[f]))
      .map(f => ({ field: f, oldVal: String(old.rows[0][f] ?? ''), newVal: String(d[f] ?? '') }));
    if (changes.length) {
      await auditLog(old.rows[0].organization_id, 'employee', req.params.id, 'update', changes, req.userId);
    }

    res.json(result.rows[0]);
  } catch (err) {
    logError('rh.employees.update', err, { body: req.body, employee_id: req.params.id });
    const message = err?.detail || err?.message || 'Erro ao atualizar colaborador';
    
    // Log detailed context to help debug 400 errors
    console.error('[RH_UPDATE_ERROR]', {
      id: req.params.id,
      error: err,
      detail: err?.detail,
      constraint: err?.constraint,
      bodyKeys: Object.keys(req.body)
    });

    res.status(400).json({ 
      error: message, 
      details: err?.detail || err?.hint || '',
      code: err?.code,
      constraint: err?.constraint
});
  }
});

// Helper: Internal function to sync employee work journey with a specific scale ID
async function syncEmployeeScheduleWithId(employeeId, scheduleId, userId = null) {
  const schedRes = await query(`SELECT * FROM work_schedules WHERE id = $1`, [scheduleId]);
  const sched = schedRes.rows[0];
  if (!sched) return null;

  // Map schedule_type to work_schedule days
  const days = { seg: false, ter: false, qua: false, qui: false, sex: false, sab: false, dom: false };
  const type = String(sched.schedule_type || '').toLowerCase();

  if (type.includes('5x2')) {
    days.seg = days.ter = days.qua = days.qui = days.sex = true;
  } else if (type.includes('6x1')) {
    days.seg = days.ter = days.qua = days.qui = days.sex = days.sab = true;
  } else {
    // Default to 5x2 if unknown
    days.seg = days.ter = days.qua = days.qui = days.sex = true;
  }

  const workSchedule = {
    days,
    entry: (sched.entry_time || '08:00').slice(0, 5),
    exit: (sched.exit_time || '17:00').slice(0, 5),
    lunch_start: (sched.break_start || '12:00').slice(0, 5),
    lunch_end: (sched.break_end || '13:00').slice(0, 5),
  };

  const result = await query(
    `UPDATE employees SET work_schedule = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
    [JSON.stringify(workSchedule), employeeId]
  );

  if (result.rows[0] && userId) {
    await auditLog(result.rows[0].organization_id, 'employee', employeeId, 'update', 
      [{ field: 'work_schedule', oldVal: 'auto_sync', newVal: JSON.stringify(workSchedule) }], 
      userId
    );
  }
  return result.rows[0];
}

// Sync employee work journey with a specific scale
router.post('/employees/:id/sync-schedule', async (req, res) => {
  try {
    const { schedule_id } = req.body;
    if (!schedule_id) return res.status(400).json({ error: 'ID da escala é obrigatório' });

    const updated = await syncEmployeeScheduleWithId(req.params.id, schedule_id, req.userId);
    if (!updated) return res.status(404).json({ error: 'Escala não encontrada' });

    res.json(updated);
  } catch (err) {
    logError('rh.employees.sync-schedule', err);
    res.status(500).json({ error: 'Erro ao sincronizar jornada' });
  }
});

// Delete employee (soft by default, hard delete with ?hard=true)
router.delete('/employees/:id', async (req, res) => {
  try {
    const hard = req.query.hard === 'true' || req.query.hard === '1';
    if (hard) {
      // Hard delete: remove dependents first, then employee
      await query(`DELETE FROM employee_dependents WHERE employee_id = $1`, [req.params.id]).catch(() => {});
      await query(`DELETE FROM employee_documents WHERE employee_id = $1`, [req.params.id]).catch(() => {});
      await query(`DELETE FROM time_records WHERE employee_id = $1`, [req.params.id]).catch(() => {});
      await query(`DELETE FROM hour_bank WHERE employee_id = $1`, [req.params.id]).catch(() => {});
      await query(`DELETE FROM employee_absences WHERE employee_id = $1`, [req.params.id]).catch(() => {});
      await query(`DELETE FROM payslips WHERE employee_id = $1`, [req.params.id]).catch(() => {});
      await query(`DELETE FROM employees WHERE id = $1`, [req.params.id]);
    } else {
      await query(`UPDATE employees SET status = 'desligado', termination_date = NOW(), updated_at = NOW() WHERE id = $1`, [req.params.id]);
    }
    res.json({ ok: true });
  } catch (err) {
    logError('rh.employees.delete', err);
    res.status(500).json({ error: 'Erro ao apagar colaborador' });
  }
});

// ===== TIME RECORDS (PONTO) =====

// App punches (time_punches from promotor app)
router.get('/app-punches', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);
    const { employee_id, start_date, end_date } = req.query;
    let sql = `SELECT tp.*, e.full_name as employee_name, p.name as pdv_name
               FROM time_punches tp
               JOIN employees e ON e.id = tp.employee_id
               LEFT JOIN pdvs p ON p.id = tp.pdv_id
               WHERE tp.organization_id = $1`;
    const params = [orgId];
    let idx = 2;
    if (employee_id) { sql += ` AND tp.employee_id = $${idx++}`; params.push(employee_id); }
    // Ensure comparison uses Brazil timezone date for filtered results
    if (start_date) { sql += ` AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date >= $${idx++}`; params.push(start_date); }
    if (end_date) { sql += ` AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date <= $${idx++}`; params.push(end_date); }
    sql += ` ORDER BY tp.punched_at DESC LIMIT 500`;
    const result = await query(sql, params);
    res.json(result.rows);
  } catch (err) {
    logError('rh.app_punches.list', err);
    res.status(500).json({ error: 'Erro ao listar registros do app' });
  }
});

// ===== MANUAL PUNCH ADJUSTMENTS =====
let _punchExtraColsReady = false;
async function ensurePunchAdjustmentCols() {
  if (_punchExtraColsReady) return;
  try {
    await query(`
      ALTER TABLE time_punches
        ADD COLUMN IF NOT EXISTS manual_adjustment BOOLEAN DEFAULT false,
        ADD COLUMN IF NOT EXISTS adjustment_reason TEXT,
        ADD COLUMN IF NOT EXISTS adjusted_by UUID,
        ADD COLUMN IF NOT EXISTS adjusted_at TIMESTAMPTZ
    `);
    _punchExtraColsReady = true;
  } catch (err) { logError('rh.ensure_punch_extra_cols', err); }
}

// Create manual punch
router.post('/app-punches', async (req, res) => {
  try {
    await ensurePunchAdjustmentCols();
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não identificada' });
    const { employee_id, punch_type, punched_at, pdv_id, justification, adjustment_reason } = req.body || {};
    if (!employee_id || !punch_type || !punched_at) return res.status(400).json({ error: 'employee_id, punch_type e punched_at são obrigatórios' });
    const reason = adjustment_reason || justification || 'Ajuste manual pelo RH';
    // We treat punched_at from the frontend as already in the correct local time string
    const r = await query(
      `INSERT INTO time_punches
        (organization_id, employee_id, punch_type, punched_at, pdv_id, geo_status, is_offline, sync_status,
         justification, manual_adjustment, adjustment_reason, adjusted_by, adjusted_at)
       VALUES ($1,$2,$3,$4,$5,'manual',false,'synced',$6,true,$6,$7,NOW())
       RETURNING *`,
      [orgId, employee_id, punch_type, punched_at, pdv_id || null, reason, req.userId]
    );
    res.json(r.rows[0]);
  } catch (err) {
    logError('rh.app_punches.create', err);
    res.status(500).json({ error: err.message });
  }
});

// Edit punch (manual adjustment)
router.patch('/app-punches/:id', async (req, res) => {
  try {
    await ensurePunchAdjustmentCols();
    const orgId = await getUserOrgId(req.userId);
    const { punched_at, punch_type, pdv_id, adjustment_reason } = req.body || {};
    if (!adjustment_reason) return res.status(400).json({ error: 'Informe o motivo do ajuste' });
    
    // We treat punched_at from the frontend as already in the correct local time string
    const r = await query(
      `UPDATE time_punches SET
         punched_at = COALESCE($1, punched_at),
         punch_type = COALESCE($2, punch_type),
         pdv_id = COALESCE($3, pdv_id),
         manual_adjustment = true,
         adjustment_reason = $4,
         adjusted_by = $5,
         adjusted_at = NOW()
       WHERE id = $6 AND organization_id = $7
       RETURNING *`,
      [punched_at || null, punch_type || null, pdv_id || null, adjustment_reason, req.userId, req.params.id, orgId]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'Registro não encontrado' });
    res.json(r.rows[0]);
  } catch (err) {
    logError('rh.app_punches.update', err);
    res.status(500).json({ error: err.message });
  }
});

// Delete punch (with audit reason)
router.delete('/app-punches/:id', async (req, res) => {
  try {
    await ensurePunchAdjustmentCols();
    const orgId = await getUserOrgId(req.userId);
    const reason = req.query.reason || req.body?.reason || 'Removido pelo RH';
    // Log before delete. field_name leva o colaborador ('punch:<id>') e
    // old_value a batida apagada, para o Log do Ponto mostrar a exclusão.
    try {
      const gone = await query(
        `SELECT employee_id, punch_type,
                to_char(punched_at AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI') AS at
           FROM time_punches WHERE id=$1 AND organization_id=$2`,
        [req.params.id, orgId]
      );
      const p = gone.rows[0];
      await query(
        `INSERT INTO rh_audit_log (organization_id, entity_type, entity_id, action, field_name, old_value, new_value, changed_by)
         VALUES ($1,'time_punch',$2,'delete',$3,$4,NULL,$5)`,
        [orgId, req.params.id, p ? `punch:${p.employee_id}` : 'punch',
         p ? `${p.punch_type} de ${p.at} — motivo: ${reason}` : reason, req.userId]
      );
    } catch {}
    const r = await query(`DELETE FROM time_punches WHERE id=$1 AND organization_id=$2 RETURNING id`, [req.params.id, orgId]);
    if (!r.rows[0]) return res.status(404).json({ error: 'Registro não encontrado' });
    res.json({ success: true });
  } catch (err) {
    logError('rh.app_punches.delete', err);
    res.status(500).json({ error: err.message });
  }
});

// Sync diagnostics
router.get('/sync-diagnostics', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json({ total: 0, synced: 0, pending: 0, employees: [] });

    const [stats, byEmployee, recent] = await Promise.all([
      query(`SELECT 
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE sync_status = 'synced') as synced,
        COUNT(*) FILTER (WHERE sync_status = 'pending') as pending,
        COUNT(*) FILTER (WHERE is_offline = true) as offline_originated,
        MAX(punched_at) as last_punch_at
       FROM time_punches WHERE organization_id = $1`, [orgId]),
      query(`SELECT e.id, e.full_name, e.photo_url,
        COUNT(tp.id) as total_punches,
        COUNT(tp.id) FILTER (WHERE tp.sync_status = 'synced') as synced,
        COUNT(tp.id) FILTER (WHERE tp.sync_status = 'pending') as pending,
        COUNT(tp.id) FILTER (WHERE tp.is_offline = true) as offline,
        MAX(tp.punched_at) as last_punch,
        MAX(CASE WHEN tp.sync_status = 'synced' THEN tp.punched_at END) as last_synced_at
       FROM employees e
       LEFT JOIN time_punches tp ON tp.employee_id = e.id
       WHERE e.organization_id = $1 AND e.status = 'ativo'
       GROUP BY e.id, e.full_name, e.photo_url
       HAVING COUNT(tp.id) > 0
       ORDER BY MAX(tp.punched_at) DESC NULLS LAST`, [orgId]),
      query(`SELECT tp.id, tp.employee_id, e.full_name, tp.punch_type, tp.punched_at, tp.sync_status, tp.is_offline, tp.geo_status, p.name as pdv_name
       FROM time_punches tp JOIN employees e ON e.id = tp.employee_id LEFT JOIN pdvs p ON p.id = tp.pdv_id
       WHERE tp.organization_id = $1 ORDER BY tp.punched_at DESC LIMIT 20`, [orgId]),
    ]);

    res.json({
      ...stats.rows[0],
      employees: byEmployee.rows,
      recent_punches: recent.rows,
    });
  } catch (err) {
    logError('rh.sync_diagnostics', err);
    res.status(500).json({ error: 'Erro' });
  }
});

router.get('/time-records', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);
    const { employee_id, start_date, end_date } = req.query;
    let sql = `SELECT tr.*, e.full_name as employee_name
               FROM time_records tr
               JOIN employees e ON e.id = tr.employee_id
               WHERE tr.organization_id = $1`;
    const params = [orgId];
    let idx = 2;
    if (employee_id) { sql += ` AND tr.employee_id = $${idx++}`; params.push(employee_id); }
    if (start_date) { sql += ` AND tr.record_date >= $${idx++}`; params.push(start_date); }
    if (end_date) { sql += ` AND tr.record_date <= $${idx++}`; params.push(end_date); }
    sql += ` ORDER BY tr.record_date DESC, e.full_name`;
    const result = await query(sql, params);
    res.json(result.rows);
  } catch (err) {
    logError('rh.time_records.list', err);
    res.status(500).json({ error: 'Erro' });
  }
});

router.post('/time-records', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    const d = req.body;
    const result = await query(
      `INSERT INTO time_records (organization_id, employee_id, record_date, entry1, exit1, entry2, exit2, entry3, exit3, total_hours, overtime_hours, status, justification)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (employee_id, record_date) DO UPDATE SET
         entry1=EXCLUDED.entry1, exit1=EXCLUDED.exit1, entry2=EXCLUDED.entry2, exit2=EXCLUDED.exit2,
         entry3=EXCLUDED.entry3, exit3=EXCLUDED.exit3, total_hours=EXCLUDED.total_hours,
         overtime_hours=EXCLUDED.overtime_hours, status=EXCLUDED.status, justification=EXCLUDED.justification, updated_at=NOW()
       RETURNING *`,
      [orgId, d.employee_id, d.record_date,
        d.entry1 || null, d.exit1 || null, d.entry2 || null, d.exit2 || null,
        d.entry3 || null, d.exit3 || null, d.total_hours || 0, d.overtime_hours || 0,
        d.status || 'normal', d.justification]
    );
    res.json(result.rows[0]);
  } catch (err) {
    logError('rh.time_records.create', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// work_schedules is created with CREATE TABLE IF NOT EXISTS, which never adds
// a column to a table that already exists. An environment provisioned before
// entry_time/exit_time/workdays existed therefore lacks them, and selecting
// them takes the whole query down. Probing once lets the SELECT fall back to
// the columns that are actually there.
let scheduleColumnCache = null;
async function getScheduleColumns() {
  if (scheduleColumnCache) return scheduleColumnCache;
  try {
    const r = await query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'work_schedules'
          AND column_name = ANY($1::text[])`,
      [['entry_time', 'exit_time', 'workdays', 'daily_hours', 'break_minutes', 'pattern']]
    );
    const present = new Set(r.rows.map((x) => x.column_name));
    scheduleColumnCache = {
      entry_time: present.has('entry_time'),
      exit_time: present.has('exit_time'),
      workdays: present.has('workdays'),
      daily_hours: present.has('daily_hours'),
      break_minutes: present.has('break_minutes'),
      pattern: present.has('pattern'),
    };
  } catch (err) {
    if (!isMissingRelation(err)) throw err;
    scheduleColumnCache = {
      entry_time: false, exit_time: false, workdays: false,
      daily_hours: false, break_minutes: false, pattern: false,
    };
  }
  return scheduleColumnCache;
}

// Consolidated timesheet (app punches grouped by employee+date)
router.get('/consolidated-timesheet', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);
    const { employee_id, start_date, end_date } = req.query;

    const cols = await getScheduleColumns();
    const col = (name) => (cols[name] ? `ws.${name}` : 'NULL');

    let sql = `
      SELECT
        tp.employee_id,
        e.full_name as employee_name,
        e.cpf,
        e.position,
        e.work_schedule,
        schedule.daily_hours,
        schedule.schedule_name,
        schedule.entry_time,
        schedule.exit_time,
        schedule.workdays,
        schedule.break_minutes,
        schedule.pattern,
        (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date as record_date,
        json_agg(json_build_object(
          'id', tp.id, 'punch_type', tp.punch_type, 'punched_at', tp.punched_at,
          'geo_status', tp.geo_status, 'is_offline', tp.is_offline, 'pdv_name', p.name,
          'sync_status', tp.sync_status,
          'manual_adjustment', tp.manual_adjustment, 'adjustment_reason', tp.adjustment_reason
        ) ORDER BY tp.punched_at) as punches,
        COUNT(*) as punch_count
      FROM time_punches tp
      JOIN employees e ON e.id = tp.employee_id
      LEFT JOIN pdvs p ON p.id = tp.pdv_id
      LEFT JOIN LATERAL (
        SELECT ${col('daily_hours')}, ws.name AS schedule_name, ${col('workdays')},
               ${col('pattern')},
               ${col('entry_time')}, ${col('exit_time')}, ${col('break_minutes')}
        FROM employee_schedules es
        JOIN work_schedules ws ON ws.id = es.schedule_id
        WHERE es.employee_id = tp.employee_id
          AND es.organization_id = tp.organization_id
          AND es.active = true
          AND es.start_date <= (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date
          AND (es.end_date IS NULL OR es.end_date >= (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date)
        ORDER BY es.start_date DESC
        LIMIT 1
      ) schedule ON true
      WHERE tp.organization_id = $1`;
    const params = [orgId];
    let idx = 2;
    if (employee_id) { sql += ` AND tp.employee_id = $${idx++}`; params.push(employee_id); }
    sql += ` AND (e.admission_date IS NULL OR (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date >= e.admission_date)`;
    
    // Default to today if no dates provided to ensure something appears
    const saoPauloToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const sd = start_date || saoPauloToday();
    const ed = end_date || saoPauloToday();
    
    sql += ` AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date >= $${idx++}`; params.push(sd);
    sql += ` AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date <= $${idx++}`; params.push(ed);
    
    // Every non-aggregated column must appear in GROUP BY. entry_time,
    // exit_time and workdays were added to the SELECT after the original
    // list was written, and a missing one takes the whole query down.
    sql += ` GROUP BY tp.employee_id, e.full_name, e.cpf, e.position, e.work_schedule,
                    (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date,
                    schedule.daily_hours, schedule.schedule_name,
                    schedule.entry_time, schedule.exit_time, schedule.workdays,
                    schedule.break_minutes, schedule.pattern
             ORDER BY (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date DESC, e.full_name`;
    const result = await query(sql, params);
    
    // Server-side calculation logic for hours.
    // Uses the same shared module as the Cartão de Ponto (lib/time-calc.js), so
    // the two screens can never disagree about a day's total.
    const rows = result.rows.map(row => {
      const punches = withDayTypes(Array.isArray(row.punches) ? row.punches : []);
      // record_date is a DATE column: it arrives as a JS Date at UTC midnight,
      // so getUTCDay() is the civil weekday with no timezone shift involved.
      const civil = row.record_date instanceof Date
        ? row.record_date.toISOString().slice(0, 10)
        : String(row.record_date).slice(0, 10);
      const isoDow = new Date(`${civil}T12:00:00Z`).getUTCDay() || 7;

      const workSchedule = resolveDaySchedule({
        scale: {
          entry_time: row.entry_time,
          exit_time: row.exit_time,
          break_minutes: row.break_minutes,
          workdays: row.workdays,
          pattern: row.pattern,
        },
        employee: row.work_schedule,
        isoDow,
      });
      const entryMinutes = workSchedule.entry ?? timeColumnToMinutes(row.entry_time);
      const exitMinutes = workSchedule.exit ?? timeColumnToMinutes(row.exit_time);
      const schedule = {
        entryMinutes: entryMinutes ?? parseHHMMToMinutes(DEFAULT_ENTRY),
        exitMinutes: exitMinutes ?? parseHHMMToMinutes(DEFAULT_EXIT),
        expectedMinutes: row.pattern?.per_day && workSchedule.entry != null && workSchedule.exit != null
          ? Math.max(0, workSchedule.exit - workSchedule.entry - (workSchedule.breakMinutes || 0))
          : row.daily_hours != null ? Math.round(Number(row.daily_hours) * 60) : undefined,
        breakMinutes: workSchedule.breakMinutes,
      };

      const dayType = classifyDay({ date: civil, isHoliday: false, isWorkday: workSchedule.isWorkday });

      const { workedMinutes: total_minutes } = dayBalance({ punches, schedule, dayType });

      // As horas previstas saem do horário da escala, como no cartão: a tela de
      // escalas não edita daily_hours, que ficava com o valor antigo.
      const windowMinutes = entryMinutes != null && exitMinutes > entryMinutes
        ? Math.max(0, exitMinutes - entryMinutes - (workSchedule.breakMinutes || 0)) : null;

      return {
        ...row,
        punches,
        daily_hours: row.daily_hours != null && windowMinutes != null ? windowMinutes / 60 : row.daily_hours,
        total_minutes: total_minutes,
        formatted_hours: formatHHMM(total_minutes),
        first_punch: punches[0]?.punched_at,
        last_punch: punches[punches.length - 1]?.punched_at
      };
    });

    res.json(rows);
  } catch (err) {
    logError('rh.consolidated_timesheet', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// ===== CARTAO DE PONTO =====
// Ficha individual dia a dia de UM colaborador: batidas, totais calculados pelo
// modulo compartilhado (lib/time-calc.js) e correcao com trilha de auditoria.
//
// Fonte canonica: time_punches. O 'time_records' existe por causa do dialogo
// manual legado e nao e migrado aqui.

const CARTAO_MAX_PUNCHES = 8;
const CARTAO_TIME_RE = /^\d{1,2}:\d{2}$/;
const CARTAO_TYPE_LABELS = {
  entrada: 'Entrada', saida_intervalo: 'Saída intervalo', retorno_intervalo: 'Retorno', saida: 'Saída', extraordinaria: 'Extra', ajuste: 'Ajuste',
};

function saoPauloTodayStr() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

function isValidCivilDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const [y, m, day] = String(value).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, day));
  if (Number.isNaN(d.getTime())) return false;
  // Rejects 2026-02-30 and friends, which Date would otherwise roll over.
  return d.getUTCFullYear() === y && d.getUTCMonth() + 1 === m && d.getUTCDate() === day;
}

// Every civil date that leaves this module is a text 'YYYY-MM-DD', never a Date.
// A DATE column serialised to JSON becomes midnight UTC, which the browser
// reads as the previous day in São Paulo.
// A scale's entry-to-exit span is wall-clock time and contains the break; the
// daily figure is net. Mirrors applyBreak() in lib/time-calc.js so the card and
// the module agree on what one hour of lunch is worth.
function subtractBreak(span, breakMinutes) {
  const b = Number(breakMinutes);
  if (!Number.isFinite(b) || b <= 0) return span;
  return Math.max(0, span - Math.min(b, span));
}

function toCharLocal(value) {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
}

function isoDowOf(value) {
  const str = toCharLocal(value);
  if (!str) return null;
  const d = new Date(`${str}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d.getUTCDay() === 0 ? 7 : d.getUTCDay();
}

function monthsBetween(start, end) {
  const out = [];
  let y = Number(String(start).slice(0, 4));
  let m = Number(String(start).slice(5, 7));
  const endY = Number(String(end).slice(0, 4));
  const endM = Number(String(end).slice(5, 7));
  for (let guard = 0; guard < 240; guard += 1) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    if (y === endY && m === endM) break;
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

function isMissingRelation(err) {
  const code = err?.code || '';
  const msg = String(err?.message || '');
  return code === '42P01' || code === '42703' || /does not exist/i.test(msg);
}

function formatSignedHHMM(minutes) {
  const m = Math.round(minutes || 0);
  const sign = m < 0 ? '-' : '';
  return `${sign}${formatHHMM(Math.abs(m))}`;
}

// 'YYYY-MM-DD' -> 'YYYY-MM', no local timezone games.
function referenceMonthOf(date) {
  return String(date).slice(0, 7);
}

// As datas saem do banco como texto: o driver entrega DATE como objeto Date, e
// comparar isso com 'YYYY-MM-DD' fazia o fechamento parcial valer o mês inteiro.
const CLOSURE_COLUMNS = `reference_month, closed, to_char(closed_from, 'YYYY-MM-DD') AS closed_from,
       to_char(closed_through, 'YYYY-MM-DD') AS closed_through`;

async function isPeriodClosed(orgId, employeeId, date) {
  const r = await query(
    `SELECT ${CLOSURE_COLUMNS} FROM rh_period_closures WHERE organization_id = $1 AND employee_id = $2 AND reference_month = $3`,
    [orgId, employeeId, referenceMonthOf(date)]
  );
  return isClosedOn(r.rows[0], date);
}

// Turns one row of the generate_series query into a day of the card. The
// punches arrive already grouped by the same civil date, so the grouping never
// depends on JavaScript date arithmetic.
function buildCartaoDay(row, { employee, organizationSchedule, tolerance, closure }) {
  const date = toCharLocal(row.date) || String(row.date || '').slice(0, 10);
  const punches = withDayTypes(Array.isArray(row.punches) ? row.punches : []);
  const isoDow = row.iso_dow || isoDowOf(row.date);
  const dayClosed = isClosedOn(closure, date);

  const sched = resolveDaySchedule({
    scale: {
      entry_time: row.entry_time,
      exit_time: row.exit_time,
      break_minutes: row.break_minutes,
      workdays: row.workdays,
      pattern: row.pattern,
    },
    employee: employee?.work_schedule,
    organizationSchedule,
    isoDow,
  });
  const entry = sched.entry;
  const exit = sched.exit;
  const dayType = classifyDay({
    isHoliday: Boolean(row.holiday_name),
    isWorkday: sched.isWorkday,
  });
  // O CID é opcional no atestado: quem manda é existir um validado no dia.
  if (row.medical_validated) {
    const expMin = exit > entry ? subtractBreak(exit - entry, sched.breakMinutes) : 0;
    const bal = dayBalance({
      punches,
      schedule: { entryMinutes: entry, exitMinutes: exit, expectedMinutes: expMin, breakMinutes: sched.breakMinutes },
      dayType,
      tolerance,
    });
    const med = medicalDay({
      workedMinutes: punches.length ? bal.workedMinutes : 0,
      scheduledMinutes: expMin,
      isWorkday: dayType === 'util',
      isPartial: Boolean(row.medical_partial),
      hours: row.medical_hours,
    });
    return {
      date,
      isoDow,
      dayType: 'atestado',
      absenceType: 'atestado',
      medicalCid: row.medical_cid || null,
      medicalHours: row.medical_hours || null,
      medicalPartial: med.partial,
      // Só interessa quando houve batida: sem ela o dia inteiro está abonado.
      abono: punches.length && med.abonoMinutes ? formatHHMM(med.abonoMinutes) : null,
      punches: punches.map((p) => ({
        id: p.id,
        punch_type: p.punch_type,
        punched_at: p.punched_at,
        time: instantToSaoPauloClock(p.punched_at),
        source: p.source || 'app',
        adjustment_reason: p.adjustment_reason || null,
      })),
      workedMinutes: med.workedMinutes,
      creditMinutes: med.creditMinutes,
      debitMinutes: med.debitMinutes,
      worked: punches.length || med.workedMinutes ? formatHHMM(med.workedMinutes) : '--',
      credit: med.creditMinutes ? formatHHMM(med.creditMinutes) : '--',
      debit: '--',
      expected: expMin ? formatHHMM(expMin) : '--',
      expectedMinutes: med.expectedMinutes,
      schedule: { entry: formatHHMM(entry), exit: formatHHMM(exit), name: row.schedule_name || null, source: sched.source },
      closed: dayClosed,
    };
  }
  if (row.absence_type) {
    // An approved absence overrides the type but keeps the punches visible, so
    // the manager can see the day was worked on paper but marked as leave.
    if (!punches.length) {
      return {
        date,
        isoDow,
        dayType: 'ausencia',
        absenceType: row.absence_type,
        punches: [],
        workedMinutes: 0,
        creditMinutes: 0,
        debitMinutes: 0,
        worked: '--',
        credit: '--',
        debit: '--',
        // An approved leave is not a shortfall: the day keeps its type as
        // 'ausencia', so accumulate() never counts it as expected time. The
        // manager sees the hours the day would have been, and the month is
        // measured against the days actually expected.
        expected: formatHHMM(subtractBreak(exit > entry ? exit - entry : 0, sched.breakMinutes)),
        expectedMinutes: 0,
        schedule: { entry: formatHHMM(entry), exit: formatHHMM(exit), name: row.schedule_name || null, source: sched.source },
        closed: dayClosed,
      };
    }
  }

  // resolveDaySchedule already resolved the break: the scale row's declared
  // break wins, otherwise the lunch the RH screen saved per weekday. Without
  // it a 07:00-16:00 day with a 12:00-13:00 lunch reads as nine hours.
  const breakMinutes = sched.breakMinutes;
  const expectedMinutes = exit > entry ? subtractBreak(exit - entry, breakMinutes) : 0;
  const balance = dayBalance({
    punches,
    schedule: { entryMinutes: entry, exitMinutes: exit, expectedMinutes, breakMinutes },
    dayType,
    tolerance,
  });

  return {
    date,
    isoDow,
    dayType,
    holidayName: row.holiday_name || null,
    absenceType: row.absence_type || null,
    medicalPending: Boolean(row.medical_pending),
    schedule: { entry: formatHHMM(entry), exit: formatHHMM(exit), name: row.schedule_name || null, source: sched.source },
    expected: expectedMinutes ? formatHHMM(expectedMinutes) : '--',
    expectedMinutes,
    punches: punches.map((p) => ({
      id: p.id,
      punch_type: p.punch_type,
      punched_at: p.punched_at,
      time: instantToSaoPauloClock(p.punched_at),
      source: p.source || 'app',
      adjustment_reason: p.adjustment_reason || null,
    })),
    workedMinutes: balance.workedMinutes,
    creditMinutes: balance.creditMinutes,
    debitMinutes: balance.debitMinutes,
    worked: punches.length ? formatHHMM(balance.workedMinutes) : '--',
    credit: balance.creditMinutes ? formatHHMM(balance.creditMinutes) : '--',
    debit: balance.debitMinutes ? formatHHMM(balance.debitMinutes) : '--',
    closed: dayClosed,
  };
}

// Banco de horas month by month. The 220h figure is a legal convention, not a
// fact about the calendar: a month rarely has 22 workdays, and the one that
// does still loses days to holidays and to the employee's own schedule. So the
// expectation is derived from the days the month actually has, never assumed.
function buildMonthBank(days) {
  const byMonth = new Map();
  for (const day of days || []) {
    const month = String(day.date || '').slice(0, 7);
    if (!month) continue;
    if (!byMonth.has(month)) {
      byMonth.set(month, { reference_month: month, days: [], workedMinutes: 0, expectedMinutes: 0 });
    }
    const bucket = byMonth.get(month);
    bucket.days.push(day);
    bucket.workedMinutes += day.workedMinutes || 0;
    if (day.dayType === 'util') bucket.expectedMinutes += day.expectedMinutes || 0;
  }

  return [...byMonth.values()]
    .sort((a, b) => a.reference_month.localeCompare(b.reference_month))
    .map((bucket) => {
      const totals = accumulate(bucket.days);
      const saldo = totals.saldoMinutes;
      return {
        reference_month: bucket.reference_month,
        workedMinutes: totals.workedMinutes,
        expectedMinutes: totals.expectedMinutes,
        worked: totals.worked,
        expected: totals.expected,
        creditMinutes: totals.creditMinutes,
        debitMinutes: totals.debitMinutes,
        daysWorked: totals.daysWorked,
        daysAbsent: totals.daysAbsent,
        saldoMinutes: saldo,
        saldo: formatSignedHHMM(saldo),
        // Three states, decided by the schedule rather than by the tolerance:
        // positive means banco de horas, negative means deficit.
        status: saldo > 0 ? 'banco' : saldo < 0 ? 'deficit' : 'nivel',
      };
    });
}

// The wall-clock time in São Paulo, as 'HH:MM', for a timestamptz.
function instantToSaoPauloClock(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d);
}

async function getCartaoTolerance(orgId, employeeId) {
  const r = await query(
    `SELECT e.punch_tolerance_minutes, o.work_schedule AS organization_work_schedule
       FROM employees e
       JOIN organizations o ON o.id = e.organization_id
      WHERE e.id = $1 AND o.id = $2`,
    [employeeId, orgId]
  );
  const row = r.rows[0];
  if (!row) throw new Error('Colaborador não encontrado ao carregar tolerância de ponto');

  const organizationSchedule = typeof row.organization_work_schedule === 'string'
    ? JSON.parse(row.organization_work_schedule)
    : row.organization_work_schedule;
  const configured = row.punch_tolerance_minutes
    ?? organizationSchedule?.punch_tolerance_minutes
    ?? DEFAULT_PUNCH_TOLERANCE;
  const minutes = Number(configured);
  if (!Number.isFinite(minutes) || minutes < 0) {
    throw new Error('Tolerância de ponto inválida');
  }
  return { minutes };
}

// work_schedules/employee_schedules are created at runtime by the schedule
// router and holidays by the holiday bootstrap, so neither is guaranteed to
// exist on a fresh database. Probing once lets the day grid degrade to
// employee.work_schedule instead of failing the whole request.
let cartaoTableCaps = null;
async function getCartaoTableCapabilities() {
  if (cartaoTableCaps) return cartaoTableCaps;
  const missing = [];
  const has = async (table) => {
    try {
      await query(`SELECT 1 FROM ${table} LIMIT 1`);
      return true;
    } catch (err) {
      if (isMissingRelation(err)) return false;
      throw err;
    }
  };
  if (!(await has('work_schedules'))) missing.push('escalas');
  if (!(await has('employee_schedules'))) missing.push('escalas');
  if (!(await has('holidays'))) missing.push('feriados');
  if (!(await has('employee_absences'))) missing.push('afastamentos');
  cartaoTableCaps = {
    schedules: !missing.includes('escalas'),
    holidays: !missing.includes('feriados'),
    absences: !missing.includes('afastamentos'),
    vacations: await has('rh_vacations'),
    missing,
  };
  return cartaoTableCaps;
}

// The Cartao de Ponto reads time_punches.source and rh_period_closures, but
// neither exists in schema-promotor-app.sql -- the columns and the table are
// only added by init-db.js. On a database provisioned from that schema the
// grid query would 500 on an unqualified column name. Every statement is
// idempotent and the whole thing is best-effort: if it cannot run we still
// try the request and let the real error surface.
let cartaoSchemaPromise = null;
async function ensureCartaoSchema() {
  if (!cartaoSchemaPromise) {
    cartaoSchemaPromise = (async () => {
      await query(`ALTER TABLE time_punches ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'app'`);
      await query(`ALTER TABLE time_punches ADD COLUMN IF NOT EXISTS punched_by UUID REFERENCES users(id) ON DELETE SET NULL`);
      await query(`
        CREATE TABLE IF NOT EXISTS rh_period_closures (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
          reference_month VARCHAR(7) NOT NULL,
          closed BOOLEAN DEFAULT true,
          closed_by UUID REFERENCES users(id) ON DELETE SET NULL,
          closed_at TIMESTAMPTZ DEFAULT NOW(),
          reopened_by UUID REFERENCES users(id) ON DELETE SET NULL,
          reopened_at TIMESTAMPTZ,
          UNIQUE (employee_id, reference_month)
        )
      `);
      // Fechamento parcial: permite fechar o ponto até um dia específico do mês.
      await query(`ALTER TABLE rh_period_closures ADD COLUMN IF NOT EXISTS closed_through DATE`);
      await query(`ALTER TABLE rh_period_closures ADD COLUMN IF NOT EXISTS closed_from DATE`);
      await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS termination_date DATE`);
      await query(`CREATE INDEX IF NOT EXISTS idx_rh_period_closures ON rh_period_closures(employee_id, reference_month)`);
    })().catch((error) => {
      logError('rh.ponto.cartao.schema', error);
      cartaoSchemaPromise = null;
    });
  }
  return cartaoSchemaPromise;
}

// One query builds the full day grid for a period. The LATERAL subqueries are
// conditional on the probed capabilities so a missing table cannot take the
// whole statement down with it.
async function queryCartaoDays({ employeeId, orgId, start, end, capabilities }) {
  // Same column caveat as the consolidated view: work_schedules may predate
  // entry_time/exit_time. Selecting a missing column kills the whole grid.
  const schedCols = await getScheduleColumns();
  const sc = (name) => (schedCols[name] ? `ws.${name}` : 'NULL');

  const schedSql = capabilities.schedules ? `
       LEFT JOIN LATERAL (
         SELECT ${sc('entry_time')}, ${sc('exit_time')}, ${sc('break_minutes')}, ${sc('workdays')}, ${sc('pattern')}, ws.name AS schedule_name
           FROM employee_schedules es
           JOIN work_schedules ws ON ws.id = es.schedule_id
          WHERE es.employee_id = $1
            AND es.organization_id = $2
            AND COALESCE(es.active, true) = true
            AND es.start_date <= d.dt::date
            AND (es.end_date IS NULL OR es.end_date >= d.dt::date)
          ORDER BY es.start_date DESC
          LIMIT 1
       ) sched ON true` : '';

  const holidaySql = capabilities.holidays ? `
       LEFT JOIN LATERAL (
         SELECT hd.name
           FROM holidays hd
          WHERE hd.organization_id = $2
            AND hd.holiday_date = d.dt::date
            AND COALESCE(hd.active, true) = true
          ORDER BY hd.name
          LIMIT 1
       ) h ON true` : '';

  const absenceSql = capabilities.absences ? `
       LEFT JOIN LATERAL (
         SELECT ab.absence_type
           FROM employee_absences ab
          WHERE ab.employee_id = $1
            AND d.dt::date BETWEEN ab.start_date AND ab.end_date
            AND COALESCE(ab.approved, false) = true
          ORDER BY ab.start_date DESC
          LIMIT 1
       ) a ON true` : '';

  // Férias lançadas no RH (aba Férias). Valem em todos os dias corridos do
  // período; só as canceladas ficam de fora.
  const vacationSql = capabilities.vacations ? `
       LEFT JOIN LATERAL (
         SELECT 'Férias'::text AS label
           FROM rh_vacations v
          WHERE v.employee_id = $1
            AND d.dt::date BETWEEN v.start_date AND v.end_date
            AND COALESCE(v.status, 'agendada') <> 'cancelada'
          LIMIT 1
       ) vac ON true` : '';
  const absenceTypes = [
    capabilities.vacations ? 'vac.label' : null,
    capabilities.absences ? `CASE WHEN lower(a.absence_type) IN ('ferias', 'férias') THEN 'Férias' ELSE a.absence_type END` : null,
  ].filter(Boolean);

  const medicalSql = `
       LEFT JOIN LATERAL (
         SELECT mc.cid_code, mc.absence_hours, mc.is_partial, COALESCE(mc.validated, false) AS validated
           FROM rh_medical_certificates mc
          WHERE mc.employee_id = $1
            AND d.dt::date BETWEEN mc.absence_start AND mc.absence_end
            -- Reprovado fica de fora; o que espera o RH vem só para avisar na tela.
            AND (COALESCE(mc.validated, false) = true OR mc.rejection_reason IS NULL)
          ORDER BY COALESCE(mc.validated, false) DESC, COALESCE(mc.is_partial, false), mc.absence_start DESC
          LIMIT 1
       ) mc ON true`;

  const r = await query(
    `SELECT
       to_char(d.dt, 'YYYY-MM-DD') AS date,
       EXTRACT(ISODOW FROM d.dt)::int AS iso_dow,
       sched.entry_time,
       sched.exit_time,
       sched.break_minutes,
       sched.workdays,
       sched.pattern,
       sched.schedule_name,
       h.name AS holiday_name,
       ${absenceTypes.length ? `COALESCE(${absenceTypes.join(', ')})` : 'NULL'} AS absence_type,
       (mc.validated IS TRUE) AS medical_validated,
       (mc.validated IS FALSE) AS medical_pending,
       mc.cid_code AS medical_cid,
       mc.absence_hours AS medical_hours,
       mc.is_partial AS medical_partial,
       COALESCE(
         (SELECT json_agg(json_build_object(
             'id', p.id, 'punch_type', p.punch_type, 'punched_at', p.punched_at,
             'source', p.source, 'adjustment_reason', p.adjustment_reason
           ) ORDER BY p.punched_at)
            FROM time_punches p
           WHERE p.employee_id = $1
             AND p.organization_id = $2
             AND (p.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = d.dt::date),
         '[]'::json) AS punches
     FROM generate_series($3::date, $4::date, '1 day'::interval) d(dt)
     ${schedSql}
     ${holidaySql}
     ${absenceSql}
     ${vacationSql}
     ${medicalSql}
    ORDER BY d.dt`,
    [employeeId, orgId, start, end]
  );
  return r.rows;
}

// GET /ponto/cartao?employee_id=&start=&end=
router.get('/ponto/cartao', async (req, res) => {
  const { employee_id, start, end } = req.query;
  if (!employee_id) return res.status(400).json({ error: 'employee_id obrigatório' });
  if (!isValidCivilDate(start) || !isValidCivilDate(end)) {
    return res.status(400).json({ error: 'start e end devem ser datas válidas (YYYY-MM-DD)' });
  }
  if (start > end) return res.status(400).json({ error: 'start deve ser anterior a end' });

  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });

    await ensureCartaoSchema();

    const empRes = await query(
      `SELECT e.id, e.full_name, e.cpf, e.position, e.work_schedule, e.admission_date,
              CASE WHEN lower(e.status::text) = 'desligado' THEN to_char(e.termination_date, 'YYYY-MM-DD') END AS termination_date,
              (SELECT to_char(MAX(p.punched_at AT TIME ZONE 'America/Sao_Paulo'), 'YYYY-MM-DD')
                 FROM time_punches p WHERE p.employee_id = e.id AND p.organization_id = e.organization_id) AS last_punch_date,
              o.work_schedule AS organization_work_schedule
         FROM employees e
         LEFT JOIN organizations o ON o.id = e.organization_id
        WHERE e.id = $1 AND e.organization_id = $2`,
      [employee_id, orgId]
    );
    const employee = empRes.rows[0];
    if (!employee) return res.status(404).json({ error: 'Colaborador não encontrado' });
    const organizationSchedule = employee.organization_work_schedule || null;
    const admissionDate = employee.admission_date
      ? employee.admission_date instanceof Date
        ? employee.admission_date.toISOString().slice(0, 10)
        : String(employee.admission_date).slice(0, 10)
      : null;
    const periodStart = admissionDate && start < admissionDate ? admissionDate : start;
    // Depois do desligamento não há jornada: sem isto o resto do mês virava falta.
    // Batida posterior à data informada continua aparecendo, para o RH conferir.
    const lastDay = [employee.termination_date, employee.termination_date && employee.last_punch_date].filter(Boolean).sort().pop() || null;
    const periodEnd = lastDay && lastDay < end ? lastDay : end;

    const period = periodStart <= periodEnd ? { start: periodStart, end: periodEnd } : { start, end };
    const employers = await employersInPeriod(orgId, employee_id, period.start, period.end);
    const tolerance = await getCartaoTolerance(orgId, employee_id);

    const closedRes = await query(
      `SELECT ${CLOSURE_COLUMNS}, closed_at, reopened_at
         FROM rh_period_closures
        WHERE organization_id = $1 AND employee_id = $2 AND reference_month = ANY($3::varchar[])
        ORDER BY reference_month`,
      [orgId, employee_id, monthsBetween(start, end)]
    );
    const closures = new Map(closedRes.rows.map((c) => [c.reference_month, c]));

    const capabilities = await getCartaoTableCapabilities(orgId);
    const days = (await queryCartaoDays({
      employeeId: employee_id, orgId, start: periodStart, end: periodEnd, capabilities,
    })).map((row) => buildCartaoDay(row, {
      employee,
      organizationSchedule,
      tolerance,
      closure: closures.get(referenceMonthOf(row.date)) || null,
    }));

    const periodTotals = accumulate(days);

    // Balance is accumulated from 1 January, not read from hour_bank: that
    // table has no organization_id and is never written, so reading it would
    // return zero for everyone. Same day-grid query as the visible period, so
    // the YTD figure and the on-screen rows are computed by identical code.
    const yearStart = `${String(start).slice(0, 4)}-01-01`;
    const ytdStart = admissionDate && yearStart < admissionDate ? admissionDate : yearStart;
    const ytdDays = (await queryCartaoDays({
      employeeId: employee_id, orgId, start: ytdStart, end: periodEnd, capabilities,
    })).map((row) => buildCartaoDay(row, {
      employee, organizationSchedule, tolerance, closure: null,
    }));
    const ytdTotals = accumulate(ytdDays);

    res.json({
      employee: {
        id: employee.id,
        full_name: employee.full_name,
        cpf: employee.cpf,
        position: employee.position,
        work_schedule: employee.work_schedule,
        admission_date: admissionDate,
        termination_date: employee.termination_date || null,
      },
      employers,
      period,
      days,
      totals: periodTotals,
      // Saldo is worked minus what the employee's own schedule says those days
      // should have lasted. Splitting by month is what makes it a banco de
      // horas: the legal figure is a monthly one, and a single saldo over a
      // period that straddles two months would not survive a payroll review.
      monthBank: buildMonthBank(days),
      yearToDate: {
        from: ytdStart,
        to: periodEnd,
        creditMinutes: ytdTotals.creditMinutes,
        debitMinutes: ytdTotals.debitMinutes,
        workedMinutes: ytdTotals.workedMinutes,
        balanceMinutes: ytdTotals.balanceMinutes,
        credit: ytdTotals.credit,
        debit: ytdTotals.debit,
        worked: ytdTotals.worked,
        balance: formatSignedHHMM(ytdTotals.balanceMinutes),
        expectedMinutes: ytdTotals.expectedMinutes,
        expected: ytdTotals.expected,
        saldoMinutes: ytdTotals.saldoMinutes,
        saldo: formatSignedHHMM(ytdTotals.saldoMinutes),
      },
      warning: capabilities.missing.length
        ? `Sem ${capabilities.missing.join(' e ')} neste ambiente: jornada e feriados caem no padrão 08:00-17:00.`
        : undefined,
    });
  } catch (err) {
    logError('rh.ponto.cartao', err);
    // The generic message hid every real cause: a missing column, a bad
    // parameter type and a dead pool all looked identical from the browser.
    // Postgres errors carry no secrets beyond schema shape, so returning the
    // text here is what makes this diagnosable instead of guessable.
    res.status(500).json({
      error: 'Erro ao carregar o cartão de ponto',
      detail: err?.message || String(err),
      code: err?.code || null,
    });
  }
});

// PUT /ponto/cartao — corrige as batidas de um dia.
// Bloqueia com 423 quando o mês do dia está fechado.
router.put('/ponto/cartao', async (req, res) => {
  const { employee_id, date, times, reason } = req.body || {};
  if (!employee_id) return res.status(400).json({ error: 'employee_id obrigatório' });
  if (!isValidCivilDate(date)) return res.status(400).json({ error: 'date deve ser uma data válida (YYYY-MM-DD)' });

  const list = Array.isArray(times) ? times : [];
  if (list.length > CARTAO_MAX_PUNCHES) {
    return res.status(400).json({ error: `Máximo de ${CARTAO_MAX_PUNCHES} batidas por dia` });
  }
  // types acompanha times, na mesma ordem. Sem ele (painel antigo) ou em branco,
  // o tipo sai da posição do horário no dia.
  const types = Array.isArray(req.body?.types) ? req.body.types : [];
  const entries = list
    .map((t, i) => ({ time: t == null ? '' : String(t).trim(), type: types[i] || null }))
    .filter((p) => p.time !== '')
    // Fora de ordem, a posição trocava os tipos.
    .sort((a, b) => a.time.padStart(5, '0').localeCompare(b.time.padStart(5, '0')));
  const cleaned = entries.map((p) => p.time);
  for (const p of entries) {
    if (p.type && !Object.hasOwn(CARTAO_TYPE_LABELS, p.type)) {
      return res.status(400).json({ error: 'Tipo de batida inválido' });
    }
  }
  for (const t of cleaned) {
    if (!CARTAO_TIME_RE.test(t)) {
      return res.status(400).json({ error: `Horário inválido: "${t}". Use HH:MM.` });
    }
  }
  // Editing punches without saying why defeats the point of the audit trail.
  if (!String(reason || '').trim()) {
    return res.status(400).json({ error: 'Justificativa obrigatória' });
  }

  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });

    await ensureCartaoSchema();

    const empRes = await query(
      `SELECT id FROM employees WHERE id = $1 AND organization_id = $2`,
      [employee_id, orgId]
    );
    if (!empRes.rows[0]) return res.status(404).json({ error: 'Colaborador não encontrado' });

    if (await isPeriodClosed(orgId, employee_id, date)) {
      return res.status(423).json({
        error: `Período ${referenceMonthOf(date)} fechado. Reabra o período para corrigir batidas.`,
        code: 'PERIOD_CLOSED',
        reference_month: referenceMonthOf(date),
      });
    }

    const before = await query(
      `SELECT json_agg(json_build_object('punch_type', punch_type, 'punched_at', punched_at) ORDER BY punched_at) AS punches
         FROM time_punches
        WHERE employee_id = $1 AND organization_id = $2
          AND (punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $3::date`,
      [employee_id, orgId, date]
    );
    const previous = before.rows[0]?.punches || [];
    const finalTypes = entries.map((p, i) => p.type || punchTypeAt(cleaned, i));
    const oldTimes = previous.map((p) => instantToSaoPauloClock(p.punched_at)).filter(Boolean);
    // Só o tipo mudou: sem ele no histórico, o antes e o depois ficavam iguais.
    const onlyTypes = oldTimes.join() === cleaned.map((t) => t.padStart(5, '0')).join()
      && previous.some((p, i) => p.punch_type !== finalTypes[i]);
    const label = (times, kinds) => times.map((t, i) => (onlyTypes ? `${t} ${CARTAO_TYPE_LABELS[kinds[i]] || kinds[i]}` : t)).join(', ');
    const oldLabel = label(oldTimes, previous.map((p) => p.punch_type));

    // Replace the day wholesale: a half-updated punch set is what makes the
    // totals disagree with what the manager sees.
    await query(
      `DELETE FROM time_punches
        WHERE employee_id = $1 AND organization_id = $2
          AND (punched_at AT TIME ZONE 'America/Sao_Paulo')::date = $3::date`,
      [employee_id, orgId, date]
    );

    for (let i = 0; i < cleaned.length; i += 1) {
      // The instant is built from the civil date and the wall-clock time in
      // São Paulo, never from the server clock, which runs in another zone.
      await query(
        `INSERT INTO time_punches
           (organization_id, employee_id, punch_type, punched_at, source, punched_by,
            sync_status, justification, manual_adjustment, adjustment_reason, adjusted_by, adjusted_at)
         VALUES ($1, $2, $3, (($4::date + $5::time) AT TIME ZONE 'America/Sao_Paulo'), 'manual', $6,
                 'synced', $7, true, $7, $6, NOW())`,
        [orgId, employee_id, finalTypes[i], date, cleaned[i], req.userId, String(reason).trim()]
      );
    }

    const newLabel = label(cleaned, finalTypes);
    await auditLog(
      orgId, 'time_punch', employee_id, 'update',
      [{ field: `times:${date}`, oldVal: oldLabel, newVal: newLabel }],
      req.userId
    );

    res.json({ ok: true, date, times: cleaned, previous: previous.length });
  } catch (err) {
    logError('rh.ponto.cartao.update', err);
    res.status(500).json({ error: 'Erro ao salvar as batidas' });
  }
});

// GET /ponto/cartao/audit?employee_id=&date=
router.get('/ponto/cartao/audit', async (req, res) => {
  const { employee_id, date } = req.query;
  if (!employee_id) return res.status(400).json({ error: 'employee_id obrigatório' });
  if (date && !isValidCivilDate(date)) {
    return res.status(400).json({ error: 'date deve ser uma data válida (YYYY-MM-DD)' });
  }
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });

    await ensureCartaoSchema();

    // rh_audit_log.entity_id is a UUID and a day has none, so the day is encoded
    // in field_name as 'times:YYYY-MM-DD' against the employee id.
    const r = await query(
      `SELECT a.id, a.field_name, a.old_value, a.new_value, a.action, a.created_at,
              u.name AS editor_name
         FROM rh_audit_log a
         LEFT JOIN users u ON u.id = a.changed_by
        WHERE a.organization_id = $1
          AND a.entity_type = 'time_punch'
          AND a.entity_id = $2
          AND a.field_name LIKE 'times:%'
          AND ($3::date IS NULL OR a.field_name = 'times:' || $3::date::text)
        ORDER BY a.created_at DESC
        LIMIT 100`,
      [orgId, employee_id, date || null]
    );
    res.json(r.rows);
  } catch (err) {
    logError('rh.ponto.cartao.audit', err);
    res.status(500).json({ error: 'Erro ao carregar o histórico' });
  }
});

// GET /ponto/log?start=&end=&employee_id=
// Linha do tempo do ponto: batidas (com quando chegaram ao servidor), correções
// do RH, check-ins/checkouts de rota e tentativas recusadas por estar fora da
// área. Serve para responder "o app mostra a batida e o RH não": se não há
// registro aqui, a batida nunca chegou ao servidor (ficou na fila do aparelho).
router.get('/ponto/log', async (req, res) => {
  const { start, end } = req.query;
  const employeeId = req.query.employee_id || null;
  if (!isValidCivilDate(start) || !isValidCivilDate(end)) {
    return res.status(400).json({ error: 'start e end devem ser datas válidas (YYYY-MM-DD)' });
  }
  if (end < start) return res.status(400).json({ error: 'A data final é anterior à inicial' });
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });
    await ensurePunchAdjustmentCols();
    const params = [orgId, start, end, employeeId];
    const inPeriod = (col) => `(${col} AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN $2::date AND $3::date`;
    const events = [];
    const safe = async (label, sql) => {
      try { return (await query(sql, params)).rows; } catch (err) { logError(`rh.ponto.log.${label}`, err); return []; }
    };

    const punches = await safe('punches', `
      SELECT t.id, t.employee_id, e.full_name AS employee_name, t.punch_type, t.punched_at, t.created_at,
             t.source, t.is_offline, t.geo_status, t.distance_from_pdv, t.justification,
             t.manual_adjustment, t.adjustment_reason, t.adjusted_at, u.name AS adjusted_by_name,
             p.name AS pdv_name
        FROM time_punches t
        JOIN employees e ON e.id = t.employee_id
        LEFT JOIN pdvs p ON p.id = t.pdv_id
        LEFT JOIN users u ON u.id = t.adjusted_by
       WHERE t.organization_id = $1 AND ${inPeriod('t.punched_at')}
         AND ($4::uuid IS NULL OR t.employee_id = $4::uuid)`);
    for (const r of punches) {
      events.push({
        id: `punch-${r.id}`, kind: 'punch', at: r.punched_at, received_at: r.created_at,
        employee_id: r.employee_id, employee_name: r.employee_name,
        punch_type: r.punch_type, source: r.source, offline: !!r.is_offline,
        geo_status: r.geo_status, distance_meters: r.distance_from_pdv != null ? Number(r.distance_from_pdv) : null,
        pdv_name: r.pdv_name, note: r.justification || null,
        adjusted: !!r.manual_adjustment, adjustment_reason: r.adjustment_reason || null,
        adjusted_by: r.adjusted_by_name || null, adjusted_at: r.adjusted_at || null,
      });
    }

    const corrections = await safe('corrections', `
      SELECT a.id, a.action, a.field_name, a.old_value, a.new_value, a.created_at, u.name AS editor_name,
             e.id AS employee_id, e.full_name AS employee_name
        FROM rh_audit_log a
        JOIN employees e ON e.organization_id = a.organization_id
         AND (
           (a.field_name LIKE 'times:%' AND a.entity_id = e.id)
           OR a.field_name = 'punch:' || e.id::text
         )
        LEFT JOIN users u ON u.id = a.changed_by
       WHERE a.organization_id = $1 AND a.entity_type = 'time_punch'
         AND ${inPeriod('a.created_at')}
         AND ($4::uuid IS NULL OR e.id = $4::uuid)`);
    for (const r of corrections) {
      const day = String(r.field_name || '').startsWith('times:') ? String(r.field_name).slice(6) : null;
      events.push({
        id: `audit-${r.id}`, kind: r.action === 'delete' ? 'deleted' : 'correction', at: r.created_at,
        employee_id: r.employee_id, employee_name: r.employee_name,
        day, old_value: r.old_value, new_value: r.new_value, editor: r.editor_name || null,
      });
    }

    const visits = await safe('route_logs', `
      SELECT l.id, l.action, l.created_at, l.details, e.id AS employee_id, e.full_name AS employee_name, p.name AS pdv_name
        FROM route_execution_logs l
        JOIN merch_routes r ON r.id = l.route_id
        JOIN employees e ON e.id = l.performed_by
        LEFT JOIN pdvs p ON p.id = r.pdv_id
       WHERE e.organization_id = $1 AND l.action IN ('checkin', 'checkout')
         AND ${inPeriod("COALESCE(NULLIF(l.details->>'offline_at', '')::timestamptz, l.created_at)")}
         AND ($4::uuid IS NULL OR e.id = $4::uuid)`);
    for (const r of visits) {
      const offlineAt = r.details?.offline_at || null;
      events.push({
        id: `route-${r.id}`, kind: r.action, at: offlineAt || r.created_at, received_at: r.created_at,
        employee_id: r.employee_id, employee_name: r.employee_name, pdv_name: r.pdv_name,
        offline: !!r.details?.offline,
      });
    }

    const refused = await safe('refused', `
      SELECT a.id, a.attempt_at, a.action, a.reason, a.distance_meters, a.radius_meters, a.accuracy_meters,
             e.id AS employee_id, e.full_name AS employee_name, p.name AS pdv_name
        FROM pdv_geofence_attempts a
        JOIN employees e ON e.id = a.promoter_id AND e.organization_id = $1
        LEFT JOIN pdvs p ON p.id = a.pdv_id
       WHERE a.accepted = false AND ${inPeriod('a.attempt_at')}
         AND ($4::uuid IS NULL OR e.id = $4::uuid)`);
    for (const r of refused) {
      events.push({
        id: `refused-${r.id}`, kind: 'refused', at: r.attempt_at,
        employee_id: r.employee_id, employee_name: r.employee_name, pdv_name: r.pdv_name,
        action: r.action, note: r.reason || null,
        distance_meters: r.distance_meters != null ? Math.round(Number(r.distance_meters)) : null,
        radius_meters: r.radius_meters != null ? Number(r.radius_meters) : null,
        accuracy_meters: r.accuracy_meters != null ? Math.round(Number(r.accuracy_meters)) : null,
      });
    }

    events.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
    res.json({ events: events.slice(0, 2000), truncated: events.length > 2000 });
  } catch (err) {
    logError('rh.ponto.log', err);
    res.status(500).json({ error: 'Erro ao carregar o log do ponto' });
  }
});

// ===== PONTOS REPETIDOS =====
// O mesmo ponto gravado várias vezes (reenvios com o servidor lento). Só o
// superadmin vê a lista, confirma a retirada e pode desfazer, na empresa que escolher.
const MAX_DUPLICATE_DAYS = 62;
function duplicatePeriodError(start, end) {
  if (!isValidCivilDate(start) || !isValidCivilDate(end) || start > end) return 'Informe um período válido';
  if ((Date.parse(end) - Date.parse(start)) / 86400000 > MAX_DUPLICATE_DAYS) return 'Escolha um período de até 2 meses';
  return null;
}

router.use('/ponto/duplicados', async (req, res, next) => {
  try {
    const su = await query('SELECT is_superadmin FROM users WHERE id = $1', [req.userId]);
    if (su.rows[0]?.is_superadmin !== true) return res.status(403).json({ error: 'Acesso restrito ao superadmin' });
    const chosen = req.query.org_id || req.body?.org_id;
    if (chosen && !/^[0-9a-f-]{36}$/i.test(String(chosen))) return res.status(400).json({ error: 'Empresa inválida' });
    req.duplicatesOrgId = chosen || await getUserOrgId(req.userId);
    if (!req.duplicatesOrgId) return res.status(400).json({ error: 'Escolha a empresa' });
    next();
  } catch (err) {
    logError('rh.ponto.duplicados.acesso', err);
    res.status(500).json({ error: 'Erro ao verificar o acesso' });
  }
});

router.get('/ponto/duplicados', async (req, res) => {
  const { start, end } = req.query;
  const invalid = duplicatePeriodError(start, end);
  if (invalid) return res.status(400).json({ error: invalid });
  try {
    const orgId = req.duplicatesOrgId;
    await ensureCartaoSchema();
    await ensurePunchAdjustmentCols();
    res.json(await listDuplicates(orgId, start, end));
  } catch (err) {
    logError('rh.ponto.duplicados', err);
    res.status(500).json({ error: 'Erro ao procurar pontos repetidos' });
  }
});

router.post('/ponto/duplicados/remover', async (req, res) => {
  const { start, end, ids } = req.body || {};
  const invalid = duplicatePeriodError(start, end);
  if (invalid) return res.status(400).json({ error: invalid });
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'Selecione os pontos repetidos' });
  try {
    const orgId = req.duplicatesOrgId;
    await ensureCartaoSchema();
    await ensurePunchAdjustmentCols();
    const result = await removeDuplicates({ orgId, start, end, ids, userId: req.userId });
    logInfo('rh.ponto.duplicados_removidos', { organization_id: orgId, ...result });
    res.json(result);
  } catch (err) {
    logError('rh.ponto.duplicados.remover', err);
    res.status(500).json({ error: 'Erro ao retirar os pontos repetidos. Nada foi alterado.' });
  }
});

router.post('/ponto/duplicados/desfazer', async (req, res) => {
  const batchId = String(req.body?.batch_id || '');
  if (!/^[0-9a-f-]{36}$/i.test(batchId)) return res.status(400).json({ error: 'Limpeza não identificada' });
  try {
    const orgId = req.duplicatesOrgId;
    const result = await restoreBatch({ orgId, batchId, userId: req.userId });
    if (!result.restored) return res.status(404).json({ error: 'Esta limpeza já foi desfeita' });
    res.json(result);
  } catch (err) {
    logError('rh.ponto.duplicados.desfazer', err);
    res.status(500).json({ error: 'Erro ao desfazer a limpeza. Nada foi alterado.' });
  }
});

// POST /ponto/cartao/period-close — fecha ou reabre o ponto de um colaborador.
// Fechar: { employee_id, start, end } fecha exatamente esse período, que pode
// atravessar meses. Reabrir: { closed: false, start, end } reabre os meses tocados.
// Também aceita reference_month (mês inteiro, ou até closed_through).
router.post('/ponto/cartao/period-close', async (req, res) => {
  const { employee_id, reference_month, closed, closed_through } = req.body || {};
  if (!employee_id) return res.status(400).json({ error: 'employee_id obrigatório' });
  let { start, end } = req.body || {};
  if (!start && !end) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(reference_month || ''))) {
      return res.status(400).json({ error: 'Informe a data inicial e a final do fechamento' });
    }
    const full = closureRange(reference_month);
    start = full.from;
    end = closed === false || !closed_through || closed_through === 'null' ? full.through : String(closed_through);
    if (referenceMonthOf(end) !== reference_month) {
      return res.status(400).json({ error: 'closed_through deve ser YYYY-MM-DD dentro do mês fechado' });
    }
  }
  if (!isValidCivilDate(start) || !isValidCivilDate(end)) {
    return res.status(400).json({ error: 'Informe a data inicial e a final do fechamento' });
  }
  if (start > end) return res.status(400).json({ error: 'A data inicial não pode ser depois da final' });
  const months = monthsBetween(start, end);
  if (months.length > 12) return res.status(400).json({ error: 'Feche no máximo 12 meses de cada vez' });
  const shouldClose = closed !== false;
  const br = (d) => d.split('-').reverse().join('/');

  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });

    await ensureCartaoSchema();

    const empRes = await query(
      `SELECT id FROM employees WHERE id = $1 AND organization_id = $2`,
      [employee_id, orgId]
    );
    if (!empRes.rows[0]) return res.status(404).json({ error: 'Colaborador não encontrado' });

    const current = await query(
      `SELECT ${CLOSURE_COLUMNS} FROM rh_period_closures
        WHERE organization_id = $1 AND employee_id = $2 AND reference_month = ANY($3::varchar[])`,
      [orgId, employee_id, months]
    );

    if (!shouldClose) {
      await query(
        `UPDATE rh_period_closures
            SET closed = false, closed_from = NULL, closed_through = NULL, reopened_by = $4, reopened_at = NOW()
          WHERE organization_id = $1 AND employee_id = $2 AND reference_month = ANY($3::varchar[]) AND closed = true`,
        [orgId, employee_id, months, req.userId]
      );
      const reopened = current.rows.filter((c) => c.closed);
      await auditLog(orgId, 'time_period', employee_id, 'reopen', reopened.map((c) => {
        const r = closureRange(c.reference_month, c);
        return { field: `period:${c.reference_month}`, oldVal: `fechado de ${br(r.from)} a ${br(r.through)}`, newVal: 'aberto' };
      }), req.userId);
      return res.json({ ok: true, employee_id, closed: false, months: reopened.map((c) => c.reference_month) });
    }

    const plan = planClosure(start, end, new Map(current.rows.map((c) => [c.reference_month, c])));
    if (plan.conflict) {
      const c = plan.conflict;
      const already = `O ponto já está fechado de ${br(c.from)} a ${br(c.through)}.`;
      return res.status(409).json({
        error: c.reason === 'gap'
          ? `${already} Deixe os períodos encostados ou reabra o mês antes.`
          : `${already} Para mudar as datas, reabra o ponto e feche de novo.`,
      });
    }

    // Um comando só: ou todos os meses do período fecham, ou nenhum.
    await query(
      `INSERT INTO rh_period_closures
         (organization_id, employee_id, reference_month, closed, closed_from, closed_through, closed_by, closed_at)
       SELECT $1, $2, s.month, true, s.day_from, s.day_through, $6, NOW()
         FROM unnest($3::varchar[], $4::date[], $5::date[]) AS s(month, day_from, day_through)
       ON CONFLICT (employee_id, reference_month) DO UPDATE
         SET closed = true, closed_from = EXCLUDED.closed_from, closed_through = EXCLUDED.closed_through,
             closed_by = EXCLUDED.closed_by, closed_at = NOW(), reopened_by = NULL, reopened_at = NULL`,
      [orgId, employee_id, plan.rows.map((r) => r.month), plan.rows.map((r) => r.from), plan.rows.map((r) => r.through), req.userId]
    );

    await auditLog(orgId, 'time_period', employee_id, 'close', plan.rows.map((row) => {
      const r = closureRange(row.month, { closed_from: row.from, closed_through: row.through });
      return { field: `period:${row.month}`, oldVal: 'aberto', newVal: `fechado de ${br(r.from)} a ${br(r.through)}` };
    }), req.userId);

    res.json({ ok: true, employee_id, start, end, closed: true, months: plan.rows.map((r) => r.month) });
  } catch (err) {
    logError('rh.ponto.cartao.period_close', err);
    res.status(500).json({ error: 'Erro ao alterar o fechamento do período' });
  }
});

// GET /ponto/cartao/period-closed — quem tem ponto fechado no mês, inteiro ou só
// parte dele, incluindo quem já foi desligado.
router.get('/ponto/cartao/period-closed', async (req, res) => {
  const month = String(req.query.reference_month || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return res.status(400).json({ error: 'reference_month deve estar no formato YYYY-MM' });
  }
  try {
    const orgId = await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });
    await ensureCartaoSchema();
    const { rows } = await query(
      `SELECT e.id, e.full_name, e.status, ${CLOSURE_COLUMNS}
         FROM rh_period_closures pc
         JOIN employees e ON e.id = pc.employee_id AND e.organization_id = pc.organization_id
        WHERE pc.organization_id = $1 AND pc.reference_month = $2 AND pc.closed = true
        ORDER BY e.full_name`,
      [orgId, month]
    );
    res.json(rows.map(({ id, full_name, status, closed_from, closed_through }) => {
      const { from, through } = closureRange(month, { closed_from, closed_through });
      return { id, full_name, status, start: from, end: through, partial: Boolean(closed_from || closed_through) };
    }));
  } catch (err) {
    logError('rh.ponto.cartao.period_closed', err);
    res.status(500).json({ error: 'Erro ao carregar os pontos fechados' });
  }
});

// GET /ponto/cartao/period-close-active — active employee list with this
// month's closure status.
router.get('/ponto/cartao/period-close-active', async (req, res) => {
  const { reference_month } = req.query;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(reference_month || ''))) {
    return res.status(400).json({ error: 'reference_month deve estar no formato YYYY-MM' });
  }

  try {
    const orgId = await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });
    await ensureCartaoSchema();
    const result = await query(
      `SELECT e.id, e.full_name,
              (COALESCE(pc.closed, false) AND pc.closed_from IS NULL AND pc.closed_through IS NULL) AS closed
         FROM employees e
         LEFT JOIN rh_period_closures pc
           ON pc.employee_id = e.id
          AND pc.organization_id = e.organization_id
          AND pc.reference_month = $2
        WHERE e.organization_id = $1
          AND COALESCE(e.status::text, '') IN ('ativo', 'active')
        ORDER BY e.full_name`,
      [orgId, reference_month]
    );
    res.json(result.rows);
  } catch (err) {
    logError('rh.ponto.cartao.period_close_active.list', err);
    res.status(500).json({ error: 'Erro ao carregar colaboradores ativos e status do período' });
  }
});

// POST /ponto/cartao/period-close-active — close a full month for all active
// employees or for a validated subset in the current organization.
router.post('/ponto/cartao/period-close-active', async (req, res) => {
  const { reference_month, employee_ids } = req.body || {};
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(reference_month || ''))) {
    return res.status(400).json({ error: 'reference_month deve estar no formato YYYY-MM' });
  }
  if (employee_ids !== undefined && (
    !Array.isArray(employee_ids)
    || !employee_ids.length
    || employee_ids.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(id)))
  )) {
    return res.status(400).json({ error: 'employee_ids deve ser uma lista não vazia de IDs válidos' });
  }

  try {
    const orgId = await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });
    await ensureCartaoSchema();

    const selectedIds = employee_ids === undefined ? null : [...new Set(employee_ids)];
    if (selectedIds) {
      const activeResult = await query(
        `SELECT COUNT(DISTINCT e.id)::int AS count
           FROM employees e
           LEFT JOIN rh_period_closures pc
             ON pc.employee_id = e.id
            AND pc.organization_id = e.organization_id
            AND pc.reference_month = $3::varchar(7)
          WHERE e.organization_id = $1
            AND COALESCE(e.status::text, '') IN ('ativo', 'active')
            AND (COALESCE(pc.closed, false) = false OR pc.closed_from IS NOT NULL OR pc.closed_through IS NOT NULL)
            AND e.id = ANY($2::uuid[])`,
        [orgId, selectedIds, reference_month]
      );
      if (activeResult.rows[0]?.count !== selectedIds.length) {
        return res.status(400).json({ error: 'A seleção contém colaboradores inativos, já fechados ou fora da organização' });
      }
    }

    const result = await query(
      `WITH closed_employees AS (
         INSERT INTO rh_period_closures
           (organization_id, employee_id, reference_month, closed, closed_through, closed_by, closed_at, reopened_by, reopened_at)
         SELECT $1, e.id, $2::varchar(7), true, NULL, $3, NOW(), NULL, NULL
           FROM employees e
          WHERE e.organization_id = $1
            AND COALESCE(e.status::text, '') IN ('ativo', 'active')
            AND ($5::uuid[] IS NULL OR e.id = ANY($5::uuid[]))
            AND NOT EXISTS (
              SELECT 1
                FROM rh_period_closures existing
               WHERE existing.organization_id = e.organization_id
                 AND existing.employee_id = e.id
                 AND existing.reference_month = $2::varchar(7)
                 AND existing.closed = true
                 AND existing.closed_from IS NULL
                 AND existing.closed_through IS NULL
            )
         ON CONFLICT (employee_id, reference_month) DO UPDATE
           SET closed = true,
               closed_from = NULL,
               closed_through = NULL,
               closed_by = EXCLUDED.closed_by,
               closed_at = NOW(),
               reopened_by = NULL,
               reopened_at = NULL
         RETURNING employee_id
       )
       INSERT INTO rh_audit_log
         (organization_id, entity_type, entity_id, action, field_name, old_value, new_value, changed_by)
       SELECT $1, 'time_period', employee_id, 'close', $4, 'aberto', 'fechado', $3
         FROM closed_employees
       RETURNING entity_id`,
      [orgId, reference_month, req.userId, `period:${reference_month}`, selectedIds]
    );

    res.json({
      ok: true,
      reference_month,
      closed_count: result.rowCount,
    });
  } catch (err) {
    logError('rh.ponto.cartao.period_close_active', err);
    res.status(500).json({
      error: 'Erro ao fechar o período dos colaboradores ativos',
      detail: err?.message || String(err),
      code: err?.code || null,
    });
  }
});

// Divergence detection
router.get('/punch-divergences', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);
    const { start_date, end_date } = req.query;
    // Default em horário do Brasil. `toISOString()` usa UTC, então às 21:00 BRT
    // (ou antes, em horário de verão) já devolvia o dia seguinte e a janela
    // padrão não cobria o dia corrente.
    const saoPauloToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const sd = start_date || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() - 7 * 86400000));
    const ed = end_date || saoPauloToday();

    // Find employees who didn't punch on workdays + incomplete punch sequences
    const divergences = [];

    // 1. Employees with no punches on workdays (férias não são divergência)
    const { vacations: hasVacations } = await getCartaoTableCapabilities();
    const noPunch = await query(`
      SELECT e.id, e.full_name, e.work_schedule, d.dt::date as missing_date
      FROM employees e
      CROSS JOIN generate_series($2::date, $3::date, '1 day'::interval) d(dt)
      WHERE e.organization_id = $1 AND e.status = 'ativo'
        AND EXTRACT(DOW FROM d.dt) NOT IN (0, 6)
        AND NOT EXISTS (
          SELECT 1 FROM time_punches tp WHERE tp.employee_id = e.id AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = d.dt::date
        )
        AND NOT EXISTS (
          SELECT 1 FROM time_records tr WHERE tr.employee_id = e.id AND tr.record_date = d.dt::date
        )
        AND NOT EXISTS (
          SELECT 1 FROM employee_absences ea WHERE ea.employee_id = e.id AND d.dt::date BETWEEN ea.start_date AND ea.end_date
        )
        ${hasVacations ? `AND NOT EXISTS (
          SELECT 1 FROM rh_vacations v WHERE v.employee_id = e.id AND d.dt::date BETWEEN v.start_date AND v.end_date
            AND COALESCE(v.status, 'agendada') <> 'cancelada'
        )` : ''}
      ORDER BY d.dt DESC, e.full_name
      LIMIT 100
    `, [orgId, sd, ed]);

    for (const r of noPunch.rows) {
      divergences.push({
        employee_id: r.id,
        employee_name: r.full_name,
        date: r.missing_date,
        type: 'sem_registro',
        description: 'Nenhum registro de ponto neste dia',
        severity: 'high',
      });
    }

    // 2. Incomplete punch sequences (odd number of punches = missing entry/exit)
    const incomplete = await query(`
      SELECT tp.employee_id, e.full_name, (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date as punch_date, COUNT(*) as punch_count
      FROM time_punches tp
      JOIN employees e ON e.id = tp.employee_id
      WHERE tp.organization_id = $1 AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN $2 AND $3
      GROUP BY tp.employee_id, e.full_name, (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date
      HAVING COUNT(*) % 2 != 0
      ORDER BY (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date DESC
    `, [orgId, sd, ed]);

    for (const r of incomplete.rows) {
      divergences.push({
        employee_id: r.employee_id,
        employee_name: r.full_name,
        date: r.punch_date,
        type: 'incompleto',
        description: `Sequência incompleta (${r.punch_count} registros - ímpar)`,
        severity: 'medium',
      });
    }

    // 3. Outside PDV punches
    const outsidePdv = await query(`
      SELECT tp.employee_id, e.full_name, (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date as punch_date, COUNT(*) as count
      FROM time_punches tp
      JOIN employees e ON e.id = tp.employee_id
      WHERE tp.organization_id = $1 AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN $2 AND $3
        AND tp.geo_status = 'fora_area'
      GROUP BY tp.employee_id, e.full_name, (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date
      ORDER BY (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date DESC
    `, [orgId, sd, ed]);

    for (const r of outsidePdv.rows) {
      divergences.push({
        employee_id: r.employee_id,
        employee_name: r.full_name,
        date: r.punch_date,
        type: 'fora_pdv',
        description: `${r.count} registro(s) fora do PDV`,
        severity: 'low',
      });
    }

    res.json(divergences);
  } catch (err) {
    logError('rh.punch_divergences', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// ===== PAYSLIPS (HOLERITE) =====

router.get('/payslips', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);
    const { employee_id, reference_month } = req.query;
    let sql = `SELECT p.*, e.full_name as employee_name, e.cpf, e.position
               FROM payslips p
               JOIN employees e ON e.id = p.employee_id
               WHERE p.organization_id = $1`;
    const params = [orgId];
    let idx = 2;
    if (employee_id) { sql += ` AND p.employee_id = $${idx++}`; params.push(employee_id); }
    if (reference_month) { sql += ` AND p.reference_month = $${idx++}`; params.push(reference_month); }
    sql += ` ORDER BY p.reference_month DESC, e.full_name`;
    const result = await query(sql, params);
    res.json(result.rows);
  } catch (err) {
    logError('rh.payslips.list', err);
    res.status(500).json({ error: 'Erro' });
  }
});

router.post('/payslips', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });
    const d = req.body;
    const result = await query(
      `INSERT INTO payslips (organization_id, employee_id, reference_month, payment_type, gross_salary, earnings, total_earnings, deductions, total_deductions, net_salary, fgts_base, fgts_value, inss_base, inss_value, irrf_base, irrf_value, payment_date, status, notes, generated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       RETURNING *`,
      [orgId, d.employee_id, d.reference_month, d.payment_type || 'mensal', d.gross_salary || 0,
        JSON.stringify(d.earnings || []), d.total_earnings || 0, JSON.stringify(d.deductions || []), d.total_deductions || 0,
        d.net_salary || 0, d.fgts_base || 0, d.fgts_value || 0, d.inss_base || 0, d.inss_value || 0,
        d.irrf_base || 0, d.irrf_value || 0, d.payment_date, d.status || 'rascunho', d.notes, req.userId]
    );
    res.json(result.rows[0]);
  } catch (err) {
    logError('rh.payslips.create', err);
    res.status(500).json({ error: 'Erro' });
  }
});

router.put('/payslips/:id', async (req, res) => {
  try {
    const d = req.body;
    const result = await query(
      `UPDATE payslips SET gross_salary=$2, earnings=$3, total_earnings=$4, deductions=$5, total_deductions=$6,
       net_salary=$7, fgts_value=$8, inss_value=$9, irrf_value=$10, payment_date=$11, status=$12, notes=$13, updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [req.params.id, d.gross_salary, JSON.stringify(d.earnings || []), d.total_earnings, JSON.stringify(d.deductions || []),
        d.total_deductions, d.net_salary, d.fgts_value, d.inss_value, d.irrf_value, d.payment_date, d.status, d.notes]
    );
    res.json(result.rows[0]);
  } catch (err) {
    logError('rh.payslips.update', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// Import payslip (PDF already uploaded via /api/uploads)
router.post('/payslips/import', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });
    const { employee_id, reference_month, payment_type, pdf_url, notes, send_for_signature } = req.body;
    if (!employee_id || !reference_month || !pdf_url) {
      return res.status(400).json({ error: 'employee_id, reference_month e pdf_url são obrigatórios' });
    }

    // Create payslip record with imported PDF
    const result = await query(
      `INSERT INTO payslips (organization_id, employee_id, reference_month, payment_type, pdf_url, status, notes, generated_by)
       VALUES ($1,$2,$3,$4,$5,'gerado',$6,$7) RETURNING *`,
      [orgId, employee_id, reference_month, payment_type || 'mensal', pdf_url, notes || '', req.userId]
    );
    const payslip = result.rows[0];

    // If send_for_signature, create a doc_signature_document and signer
    if (send_for_signature) {
      try {
        // Get employee info for signer
        const empRes = await query('SELECT full_name, email, cpf, phone FROM employees WHERE id=$1', [employee_id]);
        const emp = empRes.rows[0];
        if (emp) {
          // Create signature document
          const docRes = await query(
            `INSERT INTO doc_signature_documents (organization_id, title, description, file_url, status, created_by)
             VALUES ($1,$2,$3,$4,'pendente',$5) RETURNING *`,
            [orgId, `Holerite ${reference_month} - ${emp.full_name}`, `Demonstrativo de pagamento ref. ${reference_month}`, pdf_url, req.userId]
          );
          const doc = docRes.rows[0];

          // Add employee as signer
          const crypto = await import('crypto');
          const token = crypto.randomBytes(32).toString('hex');
          await query(
            `INSERT INTO doc_signature_signers (document_id, name, email, cpf, phone, sign_order, token)
             VALUES ($1,$2,$3,$4,$5,1,$6)`,
            [doc.id, emp.full_name, emp.email, emp.cpf, emp.phone, token]
          );

          // Update payslip with signature doc reference
          await query('UPDATE payslips SET notes = COALESCE(notes,\'\') || $2 WHERE id=$1',
            [payslip.id, `\n[Assinatura: ${doc.id}]`]);

          payslip.signature_document_id = doc.id;
        }
      } catch (sigErr) {
        logError('rh.payslips.import.signature', sigErr);
        // Don't fail the import if signature creation fails
      }
    }

    res.json(payslip);
  } catch (err) {
    logError('rh.payslips.import', err);
    res.status(500).json({ error: 'Erro ao importar holerite' });
  }
});

// ===== BULK IMPORT (multiple PDFs at once, auto-match by filename) =====

function normalizeText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function onlyDigits(s) { return String(s || '').replace(/\D+/g, ''); }

function scoreFilenameEmployee(filename, emp) {
  const base = normalizeText(filename.replace(/\.pdf$/i, '').replace(/[_\-]+/g, ' '));
  const digits = onlyDigits(filename);
  let score = 0;
  // CPF (11 digits) match
  const cpfDigits = onlyDigits(emp.cpf);
  if (cpfDigits && digits.includes(cpfDigits)) score += 100;
  // Registration number
  if (emp.registration_number) {
    const reg = onlyDigits(emp.registration_number) || String(emp.registration_number).toLowerCase();
    if (reg && (digits.includes(reg) || base.includes(String(reg).toLowerCase()))) score += 60;
  }
  // Name tokens
  const name = normalizeText(emp.full_name);
  if (!name) return score;
  const tokens = name.split(' ').filter(t => t.length >= 3);
  let hits = 0;
  for (const t of tokens) if (base.includes(t)) hits++;
  if (hits > 0) score += hits * 10 + (hits === tokens.length ? 20 : 0);
  // Full name substring
  if (base.includes(name)) score += 40;
  return score;
}

// Match a list of filenames against active employees (no persistence)
router.post('/payslips/bulk-match', async (req, res) => {
  try {
    const orgId = await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });
    const filenames = Array.isArray(req.body?.filenames) ? req.body.filenames : [];
    if (!filenames.length) return res.json({ matches: [] });
    const empRes = await query(
      `SELECT id, full_name, cpf, registration_number FROM employees WHERE organization_id=$1 AND status='ativo'`,
      [orgId]
    );
    const employees = empRes.rows;
    const matches = filenames.map((filename) => {
      let best = null;
      let bestScore = 0;
      for (const emp of employees) {
        const s = scoreFilenameEmployee(filename, emp);
        if (s > bestScore) { bestScore = s; best = emp; }
      }
      return {
        filename,
        employee_id: bestScore >= 20 ? best.id : null,
        employee_name: bestScore >= 20 ? best.full_name : null,
        score: bestScore,
      };
    });
    res.json({ matches, employees: employees.map(e => ({ id: e.id, full_name: e.full_name })) });
  } catch (err) {
    logError('rh.payslips.bulk-match', err);
    res.status(500).json({ error: 'Erro ao mapear holerites' });
  }
});

// Import many payslips at once (each with its own employee_id + pdf_url)
router.post('/payslips/bulk-import', async (req, res) => {
  try {
    const orgId = await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });
    const { reference_month, payment_type, send_for_signature, items } = req.body || {};
    if (!reference_month || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'reference_month e items são obrigatórios' });
    }
    const created = [];
    const errors = [];
    for (const it of items) {
      if (!it?.employee_id || !it?.pdf_url) {
        errors.push({ filename: it?.filename, error: 'employee_id/pdf_url ausente' });
        continue;
      }
      try {
        const r = await query(
          `INSERT INTO payslips (organization_id, employee_id, reference_month, payment_type, pdf_url, status, notes, generated_by)
           VALUES ($1,$2,$3,$4,$5,'gerado',$6,$7) RETURNING *`,
          [orgId, it.employee_id, reference_month, payment_type || 'mensal', it.pdf_url, it.notes || '', req.userId]
        );
        const payslip = r.rows[0];

        if (send_for_signature) {
          try {
            const empRes = await query('SELECT full_name, email, cpf, phone FROM employees WHERE id=$1', [it.employee_id]);
            const emp = empRes.rows[0];
            if (emp) {
              const docRes = await query(
                `INSERT INTO doc_signature_documents (organization_id, title, description, file_url, status, created_by)
                 VALUES ($1,$2,$3,$4,'pendente',$5) RETURNING *`,
                [orgId, `Holerite ${reference_month} - ${emp.full_name}`, `Demonstrativo de pagamento ref. ${reference_month}`, it.pdf_url, req.userId]
              );
              const doc = docRes.rows[0];
              const crypto = await import('crypto');
              const token = crypto.randomBytes(32).toString('hex');
              await query(
                `INSERT INTO doc_signature_signers (document_id, name, email, cpf, phone, sign_order, token)
                 VALUES ($1,$2,$3,$4,$5,1,$6)`,
                [doc.id, emp.full_name, emp.email, emp.cpf, emp.phone, token]
              );
              await query('UPDATE payslips SET notes = COALESCE(notes,\'\') || $2 WHERE id=$1',
                [payslip.id, `\n[Assinatura: ${doc.id}]`]);
              payslip.signature_document_id = doc.id;
            }
          } catch (sigErr) {
            logError('rh.payslips.bulk-import.signature', sigErr);
          }
        }
        created.push({ filename: it.filename, payslip });
      } catch (e) {
        errors.push({ filename: it?.filename, error: e.message });
      }
    }
    res.json({ created_count: created.length, error_count: errors.length, created, errors });
  } catch (err) {
    logError('rh.payslips.bulk-import', err);
    res.status(500).json({ error: 'Erro ao importar holerites em lote' });
  }
});

// ===== ABSENCES =====

router.get('/absences', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    const { employee_id } = req.query;
    let sql = `SELECT a.*, e.full_name as employee_name
               FROM employee_absences a
               JOIN employees e ON e.id = a.employee_id
               WHERE e.organization_id = $1`;
    const params = [orgId];
    if (employee_id) { sql += ` AND a.employee_id = $2`; params.push(employee_id); }
    sql += ` ORDER BY a.start_date DESC`;
    const result = await query(sql, params);
    res.json(result.rows);
  } catch (err) {
    logError('rh.absences.list', err);
    res.status(500).json({ error: 'Erro' });
  }
});

router.post('/absences', async (req, res) => {
  try {
    const d = req.body;
    const result = await query(
      `INSERT INTO employee_absences (employee_id, absence_type, start_date, end_date, days_count, reason, document_url, approved, approved_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [d.employee_id, d.absence_type, d.start_date, d.end_date, d.days_count, d.reason, d.document_url, d.approved || false, d.approved ? req.userId : null]
    );
    res.json(result.rows[0]);
  } catch (err) {
    logError('rh.absences.create', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// ===== BRANCHES, DEPARTMENTS, COST CENTERS =====

router.get('/branches', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    const result = await query(`SELECT * FROM branches WHERE organization_id = $1 ORDER BY name`, [orgId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/branches', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    const result = await query(`INSERT INTO branches (organization_id, name, cnpj, address, city, state) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [orgId, req.body.name, req.body.cnpj, req.body.address, req.body.city, req.body.state]);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.get('/rh-departments', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    const result = await query(`SELECT * FROM rh_departments WHERE organization_id = $1 ORDER BY name`, [orgId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/rh-departments', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    // Nome que já existe (mesmo com acento ou maiúscula diferente): devolve o cadastro atual
    const branchId = req.body.branch_id || null;
    const current = await query('SELECT * FROM rh_departments WHERE organization_id = $1 ORDER BY created_at', [orgId]);
    const same = findByName(branchId ? current.rows.filter((r) => r.branch_id === branchId) : current.rows, req.body.name);
    if (same) return res.json(same);
    const result = await query(`INSERT INTO rh_departments (organization_id, name, branch_id) VALUES ($1,$2,$3) RETURNING *`,
      [orgId, req.body.name, req.body.branch_id || null]);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.get('/cost-centers', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    const result = await query(`SELECT * FROM cost_centers WHERE organization_id = $1 ORDER BY code`, [orgId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/cost-centers', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    const result = await query(`INSERT INTO cost_centers (organization_id, code, name) VALUES ($1,$2,$3) RETURNING *`,
      [orgId, req.body.code, req.body.name]);
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// ===== POSITIONS (CARGOS) =====
router.get('/positions', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    const result = await query(`SELECT * FROM rh_positions WHERE organization_id = $1 ORDER BY name`, [orgId]);
    res.json(result.rows);
  } catch (err) {
    // Table may not exist yet — auto-create
    try {
      await query(`CREATE TABLE IF NOT EXISTS rh_positions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id UUID NOT NULL,
        name VARCHAR(200) NOT NULL,
        department_id UUID REFERENCES rh_departments(id),
        description TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )`);
      res.json([]);
    } catch (e2) { res.status(500).json({ error: 'Erro' }); }
  }
});

router.post('/positions', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    // Ensure table exists
    await query(`CREATE TABLE IF NOT EXISTS rh_positions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL,
      name VARCHAR(200) NOT NULL,
      department_id UUID REFERENCES rh_departments(id),
      description TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    const current = await query('SELECT * FROM rh_positions WHERE organization_id = $1 ORDER BY created_at', [orgId]);
    const same = findByName(current.rows, req.body.name);
    if (same) return res.json(same);
    const result = await query(
      `INSERT INTO rh_positions (organization_id, name, department_id, description) VALUES ($1,$2,$3,$4) RETURNING *`,
      [orgId, req.body.name, req.body.department_id || null, req.body.description || null]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro ao criar cargo' }); }
});

router.delete('/positions/:id', async (req, res) => {
  try {
    await query(`DELETE FROM rh_positions WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.delete('/rh-departments/:id', async (req, res) => {
  try {
    await query(`DELETE FROM rh_departments WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.delete('/branches/:id', async (req, res) => {
  try {
    await query(`DELETE FROM branches WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// ===== WORKER PROFILES (PERFIS FUNCIONAIS) =====
router.get('/worker-profiles', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    await query(`CREATE TABLE IF NOT EXISTS rh_worker_profiles (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL,
      name VARCHAR(200) NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    const result = await query(`SELECT * FROM rh_worker_profiles WHERE organization_id = $1 ORDER BY name`, [orgId]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

router.post('/worker-profiles', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    await query(`CREATE TABLE IF NOT EXISTS rh_worker_profiles (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL,
      name VARCHAR(200) NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    const result = await query(
      `INSERT INTO rh_worker_profiles (organization_id, name) VALUES ($1,$2) RETURNING *`,
      [orgId, req.body.name]
    );
    res.json(result.rows[0]);
  } catch (err) { res.status(500).json({ error: 'Erro ao criar perfil' }); }
});

router.delete('/worker-profiles/:id', async (req, res) => {
  try {
    await query(`DELETE FROM rh_worker_profiles WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: 'Erro' }); }
});

// ===== AUDIT LOG =====

// ===== RH DASHBOARD STATS =====
router.get('/dashboard-stats', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json({});
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const lateRes = await query(
      `SELECT tr.*, e.full_name, e.work_schedule
       FROM time_records tr JOIN employees e ON e.id = tr.employee_id
       WHERE tr.organization_id = $1 AND tr.record_date = $2
         AND tr.entry1 IS NOT NULL AND e.work_schedule IS NOT NULL
         AND tr.entry1 > (
           CAST(
             COALESCE(
               NULLIF(e.work_schedule::jsonb->>'entry', ''),
               SPLIT_PART(e.work_schedule, '-', 1)
             ) AS TIME
           ) + INTERVAL '5 minutes'
         )
       ORDER BY tr.entry1 DESC`, [orgId, today]);
    const absenceRes = await query(
      `SELECT e.id, e.full_name, e.position, d.name as department_name
       FROM employees e LEFT JOIN rh_departments d ON d.id = e.department_id
       WHERE e.organization_id = $1 AND e.status = 'ativo'
         AND NOT EXISTS (SELECT 1 FROM time_records tr WHERE tr.employee_id = e.id AND tr.record_date = $2)
       ORDER BY e.full_name`, [orgId, today]);
    const vacExpiring = await query(
      `SELECT e.id, e.full_name, e.admission_date, e.position
       FROM employees e WHERE e.organization_id = $1 AND e.status = 'ativo' AND e.admission_date IS NOT NULL
         AND (DATE_PART('month', e.admission_date) = DATE_PART('month', CURRENT_DATE + INTERVAL '30 days')
           AND DATE_PART('day', e.admission_date) <= DATE_PART('day', CURRENT_DATE + INTERVAL '30 days'))
       ORDER BY e.admission_date`, [orgId]);
    let pendingCerts = { rows: [] };
    try {
      pendingCerts = await query(
        `SELECT mc.*, e.full_name FROM rh_medical_certificates mc JOIN employees e ON e.id = mc.employee_id
         WHERE mc.organization_id = $1 AND mc.validated = false ORDER BY mc.created_at DESC LIMIT 20`, [orgId]);
    } catch(e) { /* table may not exist yet */ }
    let activeVacations = { rows: [] };
    try {
      activeVacations = await query(
        `SELECT v.*, e.full_name FROM rh_vacations v JOIN employees e ON e.id = v.employee_id
         WHERE v.organization_id = $1 AND v.status IN ('agendada', 'em_andamento') ORDER BY v.start_date`, [orgId]);
    } catch(e) { /* table may not exist yet */ }
    const countRes = await query(
      `SELECT
         (SELECT COUNT(*) FROM employees WHERE organization_id = $1 AND status = 'ativo') as total_active,
         (SELECT COUNT(*) FROM employees WHERE organization_id = $1 AND status = 'ferias') as on_vacation,
         (SELECT COUNT(*) FROM employees WHERE organization_id = $1 AND status = 'afastado') as on_leave`, [orgId]);
    res.json({
      late_arrivals: lateRes.rows, absences_today: absenceRes.rows,
      vacations_expiring: vacExpiring.rows, pending_certificates: pendingCerts.rows,
      active_vacations: activeVacations.rows, summary: countRes.rows[0] || {},
    });
  } catch (err) { logError('rh.dashboard', err); res.status(500).json({ error: 'Erro ao carregar dashboard' }); }
});

// ===== VACATIONS =====
router.get('/vacations', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);
    const { employee_id, status } = req.query;
    let sql = `SELECT v.*, e.full_name as employee_name, e.position FROM rh_vacations v JOIN employees e ON e.id = v.employee_id WHERE v.organization_id = $1`;
    const params = [orgId]; let idx = 2;
    if (employee_id) { sql += ` AND v.employee_id = $${idx++}`; params.push(employee_id); }
    if (status) { sql += ` AND v.status = $${idx++}`; params.push(status); }
    sql += ` ORDER BY v.start_date DESC`;
    res.json((await query(sql, params)).rows);
  } catch (err) { logError('rh.vacations.list', err); res.status(500).json({ error: 'Erro' }); }
});

router.post('/vacations', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    const d = req.body;
    const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    if (!d.employee_id || !isDate(d.start_date) || !isDate(d.end_date)) {
      return res.status(400).json({ error: 'Informe o colaborador, a data de início e a data de fim.' });
    }
    if (d.end_date < d.start_date) return res.status(400).json({ error: 'A data de fim não pode ser anterior à de início.' });
    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    // A situação vem das datas: férias que já acabaram entram como concluídas.
    const vacationStatus = d.status || vacationStatusFor({ start: d.start_date, end: d.end_date, today: todayStr });
    const result = await query(
      `INSERT INTO rh_vacations (organization_id, employee_id, vacation_type, acquisition_start, acquisition_end,
        start_date, end_date, days_total, days_taken, days_remaining, abono_pecuniario, abono_days, status, notes, approved, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [orgId, d.employee_id, d.vacation_type || 'completa', d.acquisition_start || null, d.acquisition_end || null,
        d.start_date, d.end_date, d.days_total || 30, d.days_taken || 0,
        (d.days_total || 30) - (d.days_taken || 0), d.abono_pecuniario || false, d.abono_days || 0,
        vacationStatus, d.notes, d.approved || false, req.userId]);
    if (vacationStatus === 'em_andamento') {
      await query(`UPDATE employees SET status = 'ferias', updated_at = NOW() WHERE id = $1 AND status IS DISTINCT FROM 'desligado'`, [d.employee_id]);
    }
    await auditLog(orgId, 'vacation', result.rows[0].id, 'create', [{ field: 'vacation', oldVal: null, newVal: `${d.vacation_type}: ${d.start_date} - ${d.end_date}` }], req.userId);
    res.json(result.rows[0]);
  } catch (err) { logError('rh.vacations.create', err); res.status(500).json({ error: 'Erro ao registrar férias' }); }
});

router.put('/vacations/:id', async (req, res) => {
  try {
    const d = req.body;
    const result = await query(
      `UPDATE rh_vacations SET vacation_type=$2, start_date=$3, end_date=$4, days_total=$5, days_taken=$6, days_remaining=$7,
        abono_pecuniario=$8, abono_days=$9, status=$10, notes=$11, approved=$12, updated_at=NOW() WHERE id=$1 RETURNING *`,
      [req.params.id, d.vacation_type, d.start_date, d.end_date, d.days_total, d.days_taken, d.days_remaining, d.abono_pecuniario, d.abono_days, d.status, d.notes, d.approved]);
    res.json(result.rows[0]);
  } catch (err) { logError('rh.vacations.update', err); res.status(500).json({ error: 'Erro' }); }
});

// ===== MEDICAL CERTIFICATES =====
router.get('/medical-certificates', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);
    const { employee_id, validated } = req.query;
    // Datas DATE são serializadas como calendário 'YYYY-MM-DD' para o
    // frontend nunca deslocar o período por fuso horário.
    let sql = `SELECT mc.*, to_char(mc.absence_start, 'YYYY-MM-DD') AS absence_start, to_char(mc.absence_end, 'YYYY-MM-DD') AS absence_end, e.full_name as employee_name FROM rh_medical_certificates mc JOIN employees e ON e.id = mc.employee_id WHERE mc.organization_id = $1`;
    const params = [orgId]; let idx = 2;
    if (employee_id) { sql += ` AND mc.employee_id = $${idx++}`; params.push(employee_id); }
    if (validated !== undefined) { sql += ` AND mc.validated = $${idx++}`; params.push(validated === 'true'); }
    sql += ` ORDER BY mc.created_at DESC`;
    res.json((await query(sql, params)).rows);
  } catch (err) { logError('rh.medical.list', err); res.status(500).json({ error: 'Erro' }); }
});

router.post('/medical-certificates', async (req, res) => {
  try {
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    const d = req.body;
    const toYmd = (v) => {
      if (!v) return null;
      const s = String(v).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
      return m ? m[1] : null;
    };
    const startYmd = toYmd(d.absence_start);
    const endYmd = toYmd(d.absence_end);
    if (!startYmd || !endYmd) return res.status(400).json({ error: 'Período de afastamento inválido' });
    const startD = new Date(`${startYmd}T12:00:00Z`);
    const endD = new Date(`${endYmd}T12:00:00Z`);
    const daysCount = Math.max(1, Math.round((endD - startD) / 86400000) + 1);
    const result = await query(
      `INSERT INTO rh_medical_certificates (organization_id, employee_id, doctor_name, doctor_crm, cid_code,
        healthcare_unit, absence_start, absence_end, absence_days, absence_hours, is_partial,
        document_url, ai_extracted_data, ai_confidence, notes, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [orgId, d.employee_id, d.doctor_name, d.doctor_crm, d.cid_code, d.healthcare_unit,
        startYmd, endYmd, daysCount, d.absence_hours, d.is_partial || false,
        d.document_url, d.ai_extracted_data ? JSON.stringify(d.ai_extracted_data) : null,
        d.ai_confidence, d.notes, req.userId]);
    // Auto-justify time records
    for (let i = 0; i < daysCount; i++) {
      const dt = new Date(`${startYmd}T12:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() + i);
      const dateStr = dt.toISOString().slice(0, 10);
      await query(
        `INSERT INTO time_records (organization_id, employee_id, record_date, status, justification, total_hours, overtime_hours)
         VALUES ($1, $2, $3, 'atestado', $4, 0, 0)
         ON CONFLICT (employee_id, record_date) DO UPDATE SET status = 'atestado', justification = EXCLUDED.justification, updated_at = NOW()`,
        [orgId, d.employee_id, dateStr, `Atestado: CID ${d.cid_code || 'N/I'} - Dr. ${d.doctor_name || 'N/I'}`]);
    }
    await auditLog(orgId, 'medical_certificate', result.rows[0].id, 'create',
      [{ field: 'certificate', oldVal: null, newVal: `CID: ${d.cid_code}, Dr: ${d.doctor_name}` }], req.userId);
    res.json(result.rows[0]);
  } catch (err) { logError('rh.medical.create', err); res.status(500).json({ error: 'Erro ao registrar atestado' }); }
});

router.put('/medical-certificates/:id/validate', async (req, res) => {
  try {
    const { validated, rejection_reason } = req.body;
    const result = await query(
      `UPDATE rh_medical_certificates SET validated = $2, validated_by = $3, validated_at = NOW(), rejection_reason = $4, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [req.params.id, validated, req.userId, rejection_reason || null]);
    const cert = result.rows[0];
    if (cert) {
      // Sincroniza o ponto com o período exato do atestado aprovado, para que
      // nenhum dia fora do intervalo fique marcado como atestado.
      const startYmd = cert.absence_start instanceof Date ? cert.absence_start.toISOString().slice(0, 10) : String(cert.absence_start || '').slice(0, 10);
      const endYmd = cert.absence_end instanceof Date ? cert.absence_end.toISOString().slice(0, 10) : String(cert.absence_end || '').slice(0, 10);
      if (validated && startYmd && endYmd) {
        const startD = new Date(`${startYmd}T12:00:00Z`);
        const endD = new Date(`${endYmd}T12:00:00Z`);
        const days = Math.max(1, Math.round((endD - startD) / 86400000) + 1);
        for (let i = 0; i < days; i++) {
          const dt = new Date(`${startYmd}T12:00:00Z`);
          dt.setUTCDate(dt.getUTCDate() + i);
          const dateStr = dt.toISOString().slice(0, 10);
          await query(
            `INSERT INTO time_records (organization_id, employee_id, record_date, status, justification, total_hours, overtime_hours)
             VALUES ($1, $2, $3, 'atestado', $4, 0, 0)
             ON CONFLICT (employee_id, record_date) DO UPDATE SET status = 'atestado', justification = EXCLUDED.justification, updated_at = NOW()`,
            [cert.organization_id, cert.employee_id, dateStr, `Atestado: CID ${cert.cid_code || 'N/I'} - Dr. ${cert.doctor_name || 'N/I'}`]);
        }
      } else if (validated === false) {
        // Ao reprovar, remove a marcação de atestado apenas dos dias deste
        // certificado que não pertençam a outro atestado validado.
        await query(
          `DELETE FROM time_records tr
            WHERE tr.employee_id = $1
              AND tr.status = 'atestado'
              AND tr.record_date >= $2::date AND tr.record_date <= $3::date
              AND NOT EXISTS (
                SELECT 1 FROM rh_medical_certificates mc
                 WHERE mc.employee_id = $1
                   AND mc.id <> $4
                   AND COALESCE(mc.validated, false) = true
                   AND tr.record_date BETWEEN mc.absence_start AND mc.absence_end
              )`,
          [cert.employee_id, startYmd, endYmd, cert.id]);
      }
    }
    res.json(cert);
  } catch (err) { logError('rh.medical.validate', err); res.status(500).json({ error: 'Erro' }); }
});

// Correção de atestado já lançado e o histórico do que mudou
registerMedicalEdit(router);

// ===== EMPLOYEE DOCUMENTS =====
router.get('/documents', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);
    const { employee_id, doc_type } = req.query;
    let sql = `SELECT ed.*, e.full_name as employee_name FROM employee_documents ed JOIN employees e ON e.id = ed.employee_id WHERE e.organization_id = $1`;
    const params = [orgId]; let idx = 2;
    if (employee_id) { sql += ` AND ed.employee_id = $${idx++}`; params.push(employee_id); }
    if (doc_type) { sql += ` AND ed.doc_type = $${idx++}`; params.push(doc_type); }
    sql += ` ORDER BY ed.created_at DESC`;
    res.json((await query(sql, params)).rows);
  } catch (err) { logError('rh.documents.list', err); res.status(500).json({ error: 'Erro' }); }
});

router.post('/documents', async (req, res) => {
  try {
    const d = req.body;
    const result = await query(
      `INSERT INTO employee_documents (employee_id, doc_type, title, file_url, expiry_date, notes, status, uploaded_by, ai_extracted_data)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [d.employee_id, d.doc_type, d.title, d.file_url, d.expiry_date, d.notes, d.status || 'pendente', req.userId,
        d.ai_extracted_data ? JSON.stringify(d.ai_extracted_data) : null]);
    res.json(result.rows[0]);
  } catch (err) { logError('rh.documents.create', err); res.status(500).json({ error: 'Erro' }); }
});

router.put('/documents/:id/validate', async (req, res) => {
  try {
    const { status, rejection_reason } = req.body;
    const result = await query(
      `UPDATE employee_documents SET status = $2, validated_by = $3, validated_at = NOW(), rejection_reason = $4 WHERE id = $1 RETURNING *`,
      [req.params.id, status || 'aprovado', req.userId, rejection_reason || null]);
    res.json(result.rows[0]);
  } catch (err) { logError('rh.documents.validate', err); res.status(500).json({ error: 'Erro' }); }
});

router.delete('/documents/:id', async (req, res) => {
  try {
    await query(`DELETE FROM employee_documents WHERE id = $1`, [req.params.id]);
    res.json({ success: true });
  } catch (err) { logError('rh.documents.delete', err); res.status(500).json({ error: 'Erro' }); }
});



router.get('/audit-log', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    const { entity_type, entity_id } = req.query;
    let sql = `SELECT a.*, u.name as changed_by_name
               FROM rh_audit_log a
               LEFT JOIN users u ON u.id = a.changed_by
               WHERE a.organization_id = $1`;
    const params = [orgId];
    let idx = 2;
    if (entity_type) { sql += ` AND a.entity_type = $${idx++}`; params.push(entity_type); }
    if (entity_id) { sql += ` AND a.entity_id = $${idx++}`; params.push(entity_id); }
    sql += ` ORDER BY a.changed_at DESC LIMIT 200`;
    const result = await query(sql, params);
    res.json(result.rows);
  } catch (err) {
    logError('rh.audit.list', err);
    res.status(500).json({ error: 'Erro' });
  }
});

// ===== AI CERTIFICATE ANALYSIS =====
async function getAIConfig(userId) {
  const orgResult = await query(
    `SELECT o.ai_provider, o.ai_model, o.ai_api_key 
     FROM organizations o
     JOIN organization_members om ON om.organization_id = o.id
     WHERE om.user_id = $1 LIMIT 1`,
    [userId]
  );
  const org = orgResult.rows[0];
  if (!org || !org.ai_api_key || org.ai_provider === 'none') return null;
  return {
    provider: org.ai_provider,
    model: org.ai_model || (org.ai_provider === 'openai' ? 'gpt-4o-mini' : 'gemini-2.0-flash'),
    apiKey: org.ai_api_key,
  };
}

router.post('/analyze-certificate', async (req, res) => {
  try {
    const { document_url } = req.body;
    if (!document_url) return res.status(400).json({ error: 'document_url é obrigatório' });

    const aiConfig = await getAIConfig(req.userId);
    if (!aiConfig) {
      return res.status(400).json({ error: 'IA não configurada. Configure a chave de IA nas configurações da organização.' });
    }

    // Build image/document content for AI
    const resolvedUrl = document_url.startsWith('/') 
      ? `${process.env.BASE_URL || 'http://localhost:3000'}${document_url}`
      : document_url;

    const messages = [
      {
        role: 'system',
        content: `Você é um especialista em análise de atestados médicos brasileiros. Analise a imagem/documento do atestado e extraia as seguintes informações em JSON:
{
  "doctor_name": "nome completo do médico",
  "doctor_crm": "número do CRM (apenas números e UF, ex: 12345/SP)",
  "cid_code": "código CID (ex: J11, Z76.3)",
  "healthcare_unit": "nome do hospital, clínica ou unidade de saúde",
  "absence_start": "data início do afastamento no formato YYYY-MM-DD",
  "absence_end": "data fim do afastamento no formato YYYY-MM-DD",
  "absence_days": número de dias de afastamento,
  "absence_hours": "horários se parcial (ex: 08:00-12:00) ou vazio",
  "is_partial": true ou false se é atestado parcial (horas),
  "notes": "observações relevantes do atestado"
}
Se algum campo não for legível ou não estiver presente, use string vazia "" ou 0 para números. Responda APENAS com o JSON, sem texto adicional.`
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Analise este atestado médico e extraia as informações:' },
          { type: 'image_url', image_url: { url: resolvedUrl } }
        ]
      }
    ];

    const result = await callAI(aiConfig, messages, { temperature: 0.1, maxTokens: 800 });
    
    let parsed = {};
    try {
      const jsonStr = (result.content || '').replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
      parsed = JSON.parse(jsonStr);
    } catch {
      logError('rh.analyze-certificate.parse', { raw: result.content });
      return res.status(422).json({ error: 'Não foi possível extrair dados do atestado. Tente uma imagem mais nítida.' });
    }

    logInfo('rh.analyze-certificate', { parsed });
    res.json({ success: true, data: parsed });
  } catch (err) {
    logError('rh.analyze-certificate', err);
    res.status(500).json({ error: 'Erro ao analisar atestado' });
  }
});

// ===== CRM VALIDATION =====
router.post('/validate-crm', async (req, res) => {
  try {
    const { crm, uf } = req.body;
    if (!crm || !uf) return res.status(400).json({ error: 'CRM e UF são obrigatórios' });

    const cleanCrm = crm.replace(/\D/g, '');
    const cleanUf = uf.toUpperCase().trim();

    // Use CFM portal search
    const url = `https://portal.cfm.org.br/api/public/medicos?crm=${cleanCrm}&uf=${cleanUf}`;
    
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        'Accept': 'application/json',
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      // Fallback: try alternative endpoint
      const altUrl = `https://www.consultacrm.com.br/api/index.php?tipo=crm&q=${cleanCrm}&chave=1173&destession=&ession=&ession=`;
      try {
        const altResp = await fetch(altUrl, { 
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(10000),
        });
        if (altResp.ok) {
          const altData = await altResp.json();
          const items = altData?.item || [];
          const match = items.find(i => i.uf?.toUpperCase() === cleanUf);
          if (match) {
            return res.json({
              valid: match.situacao?.toLowerCase().includes('regular') || match.situacao?.toLowerCase().includes('ativo'),
              doctor_name: match.nome || '',
              situation: match.situacao || 'Desconhecida',
              specialty: match.especialidade || '',
              source: 'consultacrm',
            });
          }
        }
      } catch { /* ignore fallback errors */ }

      return res.json({ valid: null, message: 'Não foi possível verificar o CRM no momento. Tente novamente mais tarde.' });
    }

    const data = await response.json();
    const medicos = data?.dados || data?.items || (Array.isArray(data) ? data : []);
    
    if (medicos.length === 0) {
      return res.json({ valid: false, message: 'CRM não encontrado no CFM.' });
    }

    const medico = medicos[0];
    const situacao = medico.situacao || medico.status || '';
    const isValid = situacao.toLowerCase().includes('regular') || situacao.toLowerCase().includes('ativo');

    res.json({
      valid: isValid,
      doctor_name: medico.nome || medico.name || '',
      situation: situacao,
      specialty: medico.especialidade || medico.specialty || '',
      source: 'cfm',
    });
  } catch (err) {
    logError('rh.validate-crm', err);
    res.json({ valid: null, message: 'Erro ao consultar CRM. Serviço pode estar indisponível.' });
  }
});

// ===== HOLIDAYS =====

// List holidays
router.get('/holidays', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);

    const { year, type } = req.query;
    const params = [orgId];
    let sql = `SELECT * FROM holidays WHERE organization_id = $1 AND active = true`;

    if (year) {
      sql += ` AND EXTRACT(YEAR FROM holiday_date) = $${params.length + 1}`;
      params.push(Number(year));
    }

    if (type) {
      sql += ` AND type = $${params.length + 1}`;
      params.push(type);
    }

    sql += ` ORDER BY holiday_date ASC, name ASC`;
    const r = await query(sql, params);
    res.json(r.rows);
  } catch (err) {
    logError('rh.holidays.list', err);
    res.status(500).json({ error: err.message });
  }
});

// Create holiday
router.post('/holidays', async (req, res) => {
  try {
    const orgId = await getUserOrgId(req.userId);
    const { name, holiday_date, type, state, city, recurring } = req.body;
    if (!name || !holiday_date) return res.status(400).json({ error: 'Nome e data obrigatórios' });

    const r = await query(
      `INSERT INTO holidays (organization_id, name, holiday_date, type, state, city, recurring)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (organization_id, name, holiday_date) DO UPDATE SET
         type = EXCLUDED.type,
         state = EXCLUDED.state,
         city = EXCLUDED.city,
         recurring = EXCLUDED.recurring,
         active = true,
         updated_at = NOW()
       RETURNING *`,
      [orgId, name, holiday_date, type || 'nacional', emptyToNull(state), emptyToNull(city), recurring !== false]
    );
    res.json(r.rows[0]);
  } catch (err) {
    logError('rh.holidays.create', err);
    res.status(500).json({ error: err.message });
  }
});

// Bulk import holidays (from CSV/Excel)
router.post('/holidays/bulk', async (req, res) => {
  try {
    const orgId = await getUserOrgId(req.userId);
    const { holidays } = req.body;
    if (!Array.isArray(holidays) || !holidays.length) return res.status(400).json({ error: 'Lista de feriados vazia' });

    let imported = 0;
    for (const h of holidays) {
      if (!h.name || !h.holiday_date) continue;
      await query(
        `INSERT INTO holidays (organization_id, name, holiday_date, type, state, city, recurring)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (organization_id, name, holiday_date) DO UPDATE SET
           type = EXCLUDED.type,
           state = EXCLUDED.state,
           city = EXCLUDED.city,
           recurring = EXCLUDED.recurring,
           active = true,
           updated_at = NOW()`,
        [orgId, h.name, h.holiday_date, h.type || 'nacional', emptyToNull(h.state), emptyToNull(h.city), h.recurring !== false]
      );
      imported++;
    }

    res.json({ imported });
  } catch (err) {
    logError('rh.holidays.bulk', err);
    res.status(500).json({ error: err.message });
  }
});

// Update holiday
router.put('/holidays/:id', async (req, res) => {
  try {
    const orgId = await getUserOrgId(req.userId);
    const { name, holiday_date, type, state, city, recurring } = req.body;
    if (!name || !holiday_date) return res.status(400).json({ error: 'Nome e data obrigatórios' });
    const result = await query(
      `UPDATE holidays SET name=$1, holiday_date=$2, type=$3, state=$4, city=$5,
       recurring=$6, active=true, updated_at=NOW()
       WHERE id=$7 AND organization_id=$8 RETURNING *`,
      [name, holiday_date, type || 'nacional', emptyToNull(state), emptyToNull(city), recurring !== false, req.params.id, orgId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Feriado não encontrado' });
    res.json(result.rows[0]);
  } catch (err) { logError('rh.holidays.update', err); res.status(500).json({ error: err.message }); }
});

// Delete holiday
router.delete('/holidays/:id', async (req, res) => {
  try {
    await query(`DELETE FROM holidays WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  } catch (err) { logError('rh.holidays.delete', err); res.status(500).json({ error: err.message }); }
});

// ===== SERVICE REGIONS (auto-heal) =====
let regionsInfraPromise = null;
async function ensureRegionsInfrastructure() {
  if (!regionsInfraPromise) {
    regionsInfraPromise = (async () => {
      // Try with FK first, fall back without FK if organizations table missing
      try {
        await query(`
          CREATE TABLE IF NOT EXISTS service_regions (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
            name VARCHAR(255) NOT NULL,
            color VARCHAR(7) DEFAULT '#3b82f6',
            polygon JSONB DEFAULT '[]',
            cities JSONB DEFAULT '[]',
            states JSONB DEFAULT '[]',
            supervisor_id UUID,
            active BOOLEAN DEFAULT true,
            notes TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW()
          )
        `);
      } catch (_fkErr) {
        await query(`
          CREATE TABLE IF NOT EXISTS service_regions (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            organization_id UUID NOT NULL,
            name VARCHAR(255) NOT NULL,
            color VARCHAR(7) DEFAULT '#3b82f6',
            polygon JSONB DEFAULT '[]',
            cities JSONB DEFAULT '[]',
            states JSONB DEFAULT '[]',
            supervisor_id UUID,
            active BOOLEAN DEFAULT true,
            notes TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW()
          )
        `);
      }
      await query(`CREATE INDEX IF NOT EXISTS idx_service_regions_org ON service_regions(organization_id)`);

      // Ensure all columns exist (safe for already-created tables)
      const cols = [
        ['organization_id', 'UUID'],
        ['color', "VARCHAR(7) DEFAULT '#3b82f6'"],
        ['polygon', "JSONB DEFAULT '[]'"],
        ['cities', "JSONB DEFAULT '[]'"],
        ['states', "JSONB DEFAULT '[]'"],
        ['supervisor_id', 'UUID'],
        ['active', 'BOOLEAN DEFAULT true'],
        ['notes', 'TEXT'],
        ['updated_at', 'TIMESTAMPTZ DEFAULT NOW()'],
      ];
      for (const [col, def] of cols) {
        try { await query(`ALTER TABLE service_regions ADD COLUMN IF NOT EXISTS ${col} ${def}`); } catch (_e) { /* ignore */ }
      }

      try {
        await query(`
          CREATE TABLE IF NOT EXISTS region_pdvs (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            region_id UUID NOT NULL REFERENCES service_regions(id) ON DELETE CASCADE,
            pdv_id UUID NOT NULL,
            auto_assigned BOOLEAN DEFAULT false,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            UNIQUE(region_id, pdv_id)
          )
        `);
      } catch (_e) {
        await query(`
          CREATE TABLE IF NOT EXISTS region_pdvs (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            region_id UUID NOT NULL,
            pdv_id UUID NOT NULL,
            auto_assigned BOOLEAN DEFAULT false,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            UNIQUE(region_id, pdv_id)
          )
        `);
      }
      await query(`CREATE INDEX IF NOT EXISTS idx_region_pdvs_region ON region_pdvs(region_id)`);

      // Ensure geo columns
      try { await query(`ALTER TABLE pdvs ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION`); } catch (_e) { /* */ }
      try { await query(`ALTER TABLE pdvs ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION`); } catch (_e) { /* */ }
      try { await query(`ALTER TABLE pdvs ADD COLUMN IF NOT EXISTS schedule_id UUID REFERENCES rh_schedules(id) ON DELETE SET NULL`); } catch (_e) { /* */ }
      try { await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS home_latitude NUMERIC(10,7)`); } catch (_e) { /* */ }
      try { await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS home_longitude NUMERIC(10,7)`); } catch (_e) { /* */ }
    })().catch(err => { regionsInfraPromise = null; throw err; });
  }
  return regionsInfraPromise;
}

// Middleware: ensure tables exist before any region/map route
router.use(['/regions', '/map-data'], async (req, res, next) => {
  try {
    await ensureRegionsInfrastructure();
    next();
  } catch (err) {
    logError('rh.regions.bootstrap', err);
    res.status(500).json({ error: err?.message || 'Erro ao inicializar regiões' });
  }
});

// List regions
router.get('/regions', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);
    const r = await query(
      `SELECT sr.*, e.full_name as supervisor_name,
         (SELECT COUNT(*) FROM region_pdvs rp WHERE rp.region_id = sr.id) as pdv_count
       FROM service_regions sr
       LEFT JOIN employees e ON e.id = sr.supervisor_id
       WHERE sr.organization_id = $1
       ORDER BY sr.name`,
      [orgId]
    );
    res.json(r.rows);
  } catch (err) { logError('rh.regions.list', err); res.status(500).json({ error: err.message }); }
});

// Create region
router.post('/regions', async (req, res) => {
  try {
    const orgId = await getUserOrgId(req.userId);
    const { name, color, polygon, cities, states, supervisor_id, notes } = req.body;
    if (!name) return res.status(400).json({ error: 'Nome obrigatório' });
    const r = await query(
      `INSERT INTO service_regions (organization_id, name, color, polygon, cities, states, supervisor_id, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [orgId, name, color || '#3b82f6', JSON.stringify(polygon || []), JSON.stringify(cities || []), JSON.stringify(states || []), emptyToNull(supervisor_id), emptyToNull(notes)]
    );
    res.json(r.rows[0]);
  } catch (err) { logError('rh.regions.create', err); res.status(500).json({ error: err.message }); }
});

// Update region
router.put('/regions/:id', async (req, res) => {
  try {
    const { name, color, polygon, cities, states, supervisor_id, notes, active } = req.body;
    const r = await query(
      `UPDATE service_regions SET name=$1, color=$2, polygon=$3, cities=$4, states=$5, supervisor_id=$6, notes=$7, active=$8, updated_at=NOW()
       WHERE id=$9 RETURNING *`,
      [name, color, JSON.stringify(polygon || []), JSON.stringify(cities || []), JSON.stringify(states || []), emptyToNull(supervisor_id), emptyToNull(notes), active !== false, req.params.id]
    );
    res.json(r.rows[0]);
  } catch (err) { logError('rh.regions.update', err); res.status(500).json({ error: err.message }); }
});

// Delete region
router.delete('/regions/:id', async (req, res) => {
  try {
    await query(`DELETE FROM service_regions WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  } catch (err) { logError('rh.regions.delete', err); res.status(500).json({ error: err.message }); }
});

// Link PDVs to region
router.post('/regions/:id/pdvs', async (req, res) => {
  try {
    const { pdv_ids, auto_assigned } = req.body;
    if (!Array.isArray(pdv_ids)) return res.status(400).json({ error: 'pdv_ids obrigatório' });
    for (const pdvId of pdv_ids) {
      await query(
        `INSERT INTO region_pdvs (region_id, pdv_id, auto_assigned) VALUES ($1,$2,$3) ON CONFLICT (region_id, pdv_id) DO NOTHING`,
        [req.params.id, pdvId, auto_assigned || false]
      );
    }
    res.json({ ok: true });
  } catch (err) { logError('rh.regions.link-pdvs', err); res.status(500).json({ error: err.message }); }
});

// Get PDVs in a region
router.get('/regions/:id/pdvs', async (req, res) => {
  try {
    const r = await query(
      `SELECT p.*, rp.auto_assigned FROM region_pdvs rp JOIN pdvs p ON p.id = rp.pdv_id WHERE rp.region_id = $1 ORDER BY p.name`,
      [req.params.id]
    );
    res.json(r.rows);
  } catch (err) { logError('rh.regions.pdvs', err); res.status(500).json({ error: err.message }); }
});

// Remove PDV from region
router.delete('/regions/:regionId/pdvs/:pdvId', async (req, res) => {
  try {
    await query(`DELETE FROM region_pdvs WHERE region_id = $1 AND pdv_id = $2`, [req.params.regionId, req.params.pdvId]);
    res.json({ ok: true });
  } catch (err) { logError('rh.regions.remove-pdv', err); res.status(500).json({ error: err.message }); }
});

// ===== GEOCODING (via Nominatim - free) =====
router.post('/geocode', async (req, res) => {
  try {
    const payload = req.body || {};
    const address = payload.address || payload.endereco || '';
    const address_number = payload.address_number || payload.numero || '';
    const complement = payload.complement || payload.complemento || '';
    const neighborhood = payload.neighborhood || payload.bairro || '';
    const city = payload.city || payload.cidade || '';
    const state = payload.state || payload.estado || '';
    const zip_code = payload.zip_code || payload.cep || '';

    const result = await geocodeAddressWithFallback(
      { address, address_number, complement, neighborhood, city, state, zip_code },
      { requireComplete: true }
    );

    if (result.validationError) {
      return res.status(400).json({ error: result.validationError, details: `Busca: ${result.attemptedAddress}`, attempted_address: result.attemptedAddress });
    }

    if (!result.geo) {
      return res.json({ found: false, attempted_address: result.attemptedAddress });
    }

    res.json({
      found: true,
      latitude: result.geo.lat,
      longitude: result.geo.lng,
      display_name: result.geo.display_name,
      attempted_address: result.attemptedAddress,
    });
  } catch (err) { logError('rh.geocode', err); res.status(500).json({ error: err.message }); }
});

// ===== MAP DATA: PDVs + Employees with coords =====
router.get('/map-data', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json({ pdvs: [], employees: [], regions: [] });
    const [pdvsR, empsR, regionsR] = await Promise.all([
      query(`SELECT id, name, client_name, address, city, state, latitude, longitude, radius_meters, supervisor_id, active FROM pdvs WHERE organization_id = $1 AND active = true`, [orgId]),
      query(`SELECT id, full_name, position, worker_profile, city, state, home_latitude, home_longitude, photo_url FROM employees WHERE organization_id = $1 AND status = 'ativo'`, [orgId]),
      query(`SELECT sr.*, e.full_name as supervisor_name FROM service_regions sr LEFT JOIN employees e ON e.id = sr.supervisor_id WHERE sr.organization_id = $1 AND sr.active = true`, [orgId]),
    ]);
    res.json({ pdvs: pdvsR.rows, employees: empsR.rows, regions: regionsR.rows });
  } catch (err) { logError('rh.map-data', err); res.status(500).json({ error: err.message }); }
});

router.get('/pdvs', async (req, res) => {
  try {
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);

    const result = await query(
      `SELECT p.*, e.full_name as supervisor_name
       FROM pdvs p
       LEFT JOIN employees e ON e.id = p.supervisor_id
       WHERE p.organization_id = $1
       ORDER BY p.name`,
      [orgId]
    );

    res.json(result.rows);
  } catch (err) {
    logError('rh.pdvs.list', err);
    res.status(500).json({ error: err.message || 'Erro ao listar PDVs' });
  }
});

// ─── Facial Recognition Config ───
let facialRecognitionInfraReady = false;

async function ensureFacialRecognitionInfra() {
  if (facialRecognitionInfraReady) return;
  await query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
  await query(`
    CREATE TABLE IF NOT EXISTS facial_recognition_config (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      enabled BOOLEAN DEFAULT false,
      use_for_attendance BOOLEAN DEFAULT false,
      use_for_checkin BOOLEAN DEFAULT false,
      min_confidence NUMERIC(5,2) DEFAULT 70.00,
      require_photo_registration BOOLEAN DEFAULT true,
      auto_verify_on_clock_in BOOLEAN DEFAULT false,
      allow_manual_fallback BOOLEAN DEFAULT true,
      photo_quality_check BOOLEAN DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(organization_id)
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS face_verification_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      employee_id UUID REFERENCES employees(id) ON DELETE SET NULL,
      agency_promoter_id UUID REFERENCES agency_promoters(id) ON DELETE SET NULL,
      verification_context VARCHAR(30) NOT NULL,
      confidence_score NUMERIC(5,2),
      result VARCHAR(20) NOT NULL,
      captured_image_url TEXT,
      device_info TEXT,
      ip_address VARCHAR(45),
      processing_time_ms INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_face_verify_org ON face_verification_logs(organization_id, created_at)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_face_verify_employee ON face_verification_logs(employee_id, created_at)`);
  facialRecognitionInfraReady = true;
}

router.get('/facial-recognition/config', async (req, res) => {
  try {
    await ensureFacialRecognitionInfra();
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json({ enabled: false });
    const result = await query(
      `SELECT * FROM facial_recognition_config WHERE organization_id = $1 LIMIT 1`,
      [orgId]
    );
    if (result.rows.length === 0) {
      return res.json({
        enabled: false,
        use_for_attendance: false,
        use_for_checkin: false,
        min_confidence: 70,
        require_photo_registration: true,
        auto_verify_on_clock_in: false,
        allow_manual_fallback: true,
        photo_quality_check: true,
      });
    }
    res.json(result.rows[0]);
  } catch (err) {
    logError('rh.facial-config.get', err);
    res.status(500).json({ error: err.message || 'Erro ao carregar configuração da biometria facial' });
  }
});

router.put('/facial-recognition/config', async (req, res) => {
  try {
    await ensureFacialRecognitionInfra();
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });

    const d = {
      enabled: !!req.body.enabled,
      use_for_attendance: !!req.body.use_for_attendance,
      use_for_checkin: !!req.body.use_for_checkin,
      min_confidence: Number(req.body.min_confidence) || 70,
      require_photo_registration: req.body.require_photo_registration !== false,
      auto_verify_on_clock_in: !!req.body.auto_verify_on_clock_in,
      allow_manual_fallback: req.body.allow_manual_fallback !== false,
      photo_quality_check: req.body.photo_quality_check !== false,
    };

    const result = await query(
      `INSERT INTO facial_recognition_config (
         organization_id, enabled, use_for_attendance, use_for_checkin, min_confidence,
         require_photo_registration, auto_verify_on_clock_in, allow_manual_fallback, photo_quality_check
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (organization_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         use_for_attendance = EXCLUDED.use_for_attendance,
         use_for_checkin = EXCLUDED.use_for_checkin,
         min_confidence = EXCLUDED.min_confidence,
         require_photo_registration = EXCLUDED.require_photo_registration,
         auto_verify_on_clock_in = EXCLUDED.auto_verify_on_clock_in,
         allow_manual_fallback = EXCLUDED.allow_manual_fallback,
         photo_quality_check = EXCLUDED.photo_quality_check,
         updated_at = NOW()
       RETURNING *`,
      [
        orgId,
        d.enabled,
        d.use_for_attendance,
        d.use_for_checkin,
        d.min_confidence,
        d.require_photo_registration,
        d.auto_verify_on_clock_in,
        d.allow_manual_fallback,
        d.photo_quality_check,
      ]
    );
    res.json(result.rows[0]);
  } catch (err) {
    logError('rh.facial-config.put', err);
    res.status(500).json({ error: err.message || 'Erro ao salvar configuração da biometria facial' });
  }
});

// ─── Facial Enrollment for Employees ───

// Ensure employees have face_descriptor column
let faceEnrollColumnReady = false;
async function ensureFaceEnrollColumn() {
  if (faceEnrollColumnReady) return;
  await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS face_descriptor JSONB`);
  await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS face_photo_url TEXT`);
  await query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS face_enrolled_at TIMESTAMPTZ`);
  faceEnrollColumnReady = true;
}

const ACTIVE_EMPLOYEE_STATUS_SQL = `COALESCE(e.status::text, '') IN ('ativo', 'active')`;

// List employees with facial enrollment status
router.get('/facial-recognition/employees', async (req, res) => {
  try {
    await ensureFacialRecognitionInfra();
    await ensureFaceEnrollColumn();
    await ensureEmployeeExtraColumns();
    const orgId = req.query.org_id || await getUserOrgId(req.userId);
    if (!orgId) return res.json([]);

    const { filter } = req.query; // 'all' | 'enrolled' | 'pending'
    let sql = `SELECT e.id, e.full_name, e.photo_url, e.cpf, e.position, e.status,
                      e.face_descriptor IS NOT NULL as face_enrolled,
                      e.face_photo_url, e.face_enrolled_at,
                      COALESCE(e.facial_required, true) as facial_verification_enabled
               FROM employees e
               WHERE e.organization_id = $1 AND ${ACTIVE_EMPLOYEE_STATUS_SQL}`;

    if (filter === 'enrolled') sql += ` AND e.face_descriptor IS NOT NULL`;
    else if (filter === 'pending') sql += ` AND e.face_descriptor IS NULL`;

    sql += ` ORDER BY e.face_descriptor IS NULL DESC, e.full_name`;
    const result = await query(sql, [orgId]);
    res.json(result.rows);
  } catch (err) {
    logError('rh.facial.employees', err);
    res.status(500).json({ error: err.message });
  }
});

// Enroll employee face
router.post('/facial-recognition/enroll/:employeeId', async (req, res) => {
  try {
    await ensureFacialRecognitionInfra();
    await ensureFaceEnrollColumn();
    const { employeeId } = req.params;
    const { descriptor, landmarks, imageDataUrl, geometricProfile } = req.body;

    if (!descriptor || !Array.isArray(descriptor)) {
      return res.status(400).json({ error: 'Descriptor facial é obrigatório' });
    }

    const faceData = { descriptor, landmarks, geometricProfile };

    await query(
      `UPDATE employees SET
         face_descriptor = $1,
         face_photo_url = $2,
         face_enrolled_at = NOW()
       WHERE id = $3`,
      [JSON.stringify(faceData), imageDataUrl || null, employeeId]
    );

    // Log the enrollment
    const emp = await query(`SELECT organization_id FROM employees WHERE id = $1`, [employeeId]);
    if (emp.rows[0]) {
      await query(
        `INSERT INTO face_verification_logs
         (organization_id, employee_id, verification_context, confidence_score, result, captured_image_url)
         VALUES ($1, $2, 'enrollment', 100, 'approved', $3)`,
        [emp.rows[0].organization_id, employeeId, imageDataUrl || null]
      );
    }

    res.json({ success: true });
  } catch (err) {
    logError('rh.facial.enroll', err);
    res.status(500).json({ error: err.message });
  }
});

// Remove employee face enrollment
router.delete('/facial-recognition/enroll/:employeeId', async (req, res) => {
  try {
    await ensureFaceEnrollColumn();
    await query(
      `UPDATE employees SET face_descriptor = NULL, face_photo_url = NULL, face_enrolled_at = NULL WHERE id = $1`,
      [req.params.employeeId]
    );
    res.json({ success: true });
  } catch (err) {
    logError('rh.facial.remove', err);
    res.status(500).json({ error: err.message });
  }
});

// Toggle per-employee facial verification override
router.put('/facial-recognition/toggle-verification/:employeeId', async (req, res) => {
  try {
    await ensureEmployeeExtraColumns();
    const orgId = req.body.organization_id || await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });

    const { employeeId } = req.params;
    const enabled = req.body?.enabled !== false;

    const result = await query(
      `UPDATE employees
          SET facial_required = $1,
              updated_at = NOW()
        WHERE id = $2
          AND organization_id = $3
        RETURNING id, full_name, facial_required`,
      [enabled, employeeId, orgId]
    );

    if (!result.rows[0]) {
      return res.status(404).json({ error: 'Colaborador não encontrado' });
    }

    res.json({
      success: true,
      employee: result.rows[0],
      facial_verification_enabled: enabled,
    });
  } catch (err) {
    logError('rh.facial.toggle-verification', err, { employee_id: req.params.employeeId, body: req.body });
    res.status(500).json({ error: err.message || 'Erro ao atualizar verificação facial' });
  }
});

// Placeholder: alerts about employees with facial recognition disabled.
// Returns an empty array by default; may be enriched in the future.
router.get('/facial-recognition/disabled-alerts', async (_req, res) => {
  try {
    res.json([]);
  } catch (e) {
    logError('rh.facial.disabled-alerts', e);
    res.json([]);
  }
});

// Get face descriptor for testing verification
router.get('/facial-recognition/descriptor/:employeeId', async (req, res) => {
  try {
    await ensureFaceEnrollColumn();
    const { rows } = await query(
      `SELECT face_descriptor, face_photo_url, full_name FROM employees WHERE id = $1`,
      [req.params.employeeId]
    );
    if (!rows.length || !rows[0].face_descriptor) {
      return res.status(404).json({ error: 'Sem dados faciais cadastrados' });
    }
    const desc = typeof rows[0].face_descriptor === 'string'
      ? JSON.parse(rows[0].face_descriptor)
      : rows[0].face_descriptor;
    const descriptor = Array.isArray(desc)
      ? desc
      : Array.isArray(desc?.descriptor)
        ? desc.descriptor
        : [];

    if (!descriptor.length) {
      return res.status(422).json({ error: 'Dados faciais inválidos para teste' });
    }

    res.json({
      descriptor,
      photo_url: rows[0].face_photo_url,
      name: rows[0].full_name,
    });
  } catch (err) {
    logError('rh.facial.descriptor', err);
    res.status(500).json({ error: err.message });
  }
});


// ─── Monitoring & Logs ───
router.get('/runtime-logs', async (req, res) => {
  try {
    const { getRecentLogs } = await import('../logger.js');
    const { level, limit, event_prefix } = req.query;
    const safeLimit = parseInt(limit) || 100;
    const memoryLogs = getRecentLogs({
      level,
      limit: safeLimit,
      eventPrefixes: event_prefix ? [event_prefix] : []
    });

    // Erros/fatais também ficam persistidos no banco (ver logger.js) — o
    // buffer em memória acima é pequeno e compartilhado com todos os níveis,
    // então um erro visível agora pode sumir da lista minutos depois (ou some
    // de vez após um restart do servidor). Mesclamos os dois aqui para que
    // filtrar por "Erros" sempre mostre um histórico confiável.
    let dbLogs = [];
    if (!level || level === 'all' || level === 'error' || level === 'fatal' || level === 'warn') {
      try {
        const params = [];
        let sql = 'SELECT payload FROM system_error_logs WHERE 1=1';
        if (level && level !== 'all') { params.push(level); sql += ` AND level = $${params.length}`; }
        if (event_prefix) { params.push(`${event_prefix}%`); sql += ` AND event ILIKE $${params.length}`; }
        params.push(safeLimit);
        sql += ` ORDER BY ts DESC LIMIT $${params.length}`;
        const r = await query(sql, params);
        dbLogs = r.rows.map((row) => row.payload).filter(Boolean);
      } catch {
        // Tabela pode ainda não existir se nenhum erro foi persistido ainda.
      }
    }

    const merged = new Map();
    for (const l of [...dbLogs, ...memoryLogs]) {
      merged.set(l.id || `${l.ts}-${l.event}`, l);
    }
    const combined = Array.from(merged.values())
      .sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime())
      .slice(0, safeLimit);

    res.json(combined);
  } catch (err) {
    console.error('Runtime logs error:', err);
    res.status(500).json({ error: 'Erro ao buscar logs em tempo real' });
  }
});


router.get('/connected-devices', async (req, res) => {
  try {
    const orgId = req.orgId || await getUserOrgId(req.userId);
    if (!orgId) {
      return res.status(403).json({ error: 'Organização não identificada para este usuário' });
    }

    const result = await query(
      `SELECT 
        e.id as employee_id,
        e.full_name as employee_name, 
        e.email as employee_email,
        e.photo_url,
        caa.last_device as device_info,
        caa.last_login as last_seen,
        caa.last_ip as ip_address
       FROM collaborator_app_access caa
       JOIN employees e ON e.id = caa.employee_id
       WHERE e.organization_id = $1
         AND e.status::text IS DISTINCT FROM 'desligado'
         AND caa.access_status IN ('liberado', 'aguardando_login', 'ativo')
       ORDER BY caa.last_login DESC NULLS LAST`,
      [orgId]
    );
    const devices = await listAppDevices(orgId);
    res.json(result.rows.map((row) => ({ ...row, devices: devices.get(row.employee_id) || [] })));
  } catch (err) {
    logError('rh.devices.list', err);
    res.status(500).json({ 
      error: 'Erro ao listar dispositivos',
      details: err.message,
      hint: 'Verifique se a coluna last_login existe na tabela collaborator_app_access'
    });
  }
});

export default router;
