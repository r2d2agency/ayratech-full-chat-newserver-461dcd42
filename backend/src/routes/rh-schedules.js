// RH — Escalas de trabalho, Totem de ponto e Exportação AFD (Portaria 671/2021)
import express from 'express';
import crypto from 'crypto';
import { query } from '../db.js';
import { recordPunchOnce } from '../lib/punch-write.js';
import { authenticate } from '../middleware/auth.js';
import { logError } from '../logger.js';
import { cleanCnpj, ensureCompanySchema, linkOn, loadLinks } from '../lib/rh-companies.js';
import {
  assignPeriod, br, closedEmployees, hasUncoveredPast, isDate, today, versionSchedule,
} from '../lib/schedule-periods.js';

const router = express.Router();

async function getUserOrgId(userId) {
  const r = await query(
    `SELECT organization_id FROM organization_members WHERE user_id = $1 LIMIT 1`,
    [userId]
  );
  return r.rows[0]?.organization_id;
}

let tablesReady = false;
async function ensureTables() {
  if (tablesReady) return;

  await query(`
    CREATE TABLE IF NOT EXISTS work_schedules (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL,
      name VARCHAR(120) NOT NULL,
      schedule_type VARCHAR(20) NOT NULL DEFAULT '5x2',
      -- 5x2, 6x1, 12x36, 4x2, livre, personalizado
      weekly_hours NUMERIC(6,2) DEFAULT 44,
      daily_hours NUMERIC(6,2) DEFAULT 8.8,
      break_minutes INTEGER DEFAULT 60,
      entry_time TIME DEFAULT '08:00',
      exit_time TIME DEFAULT '17:48',
      break_start TIME DEFAULT '12:00',
      break_end TIME DEFAULT '13:00',
      workdays INTEGER[] DEFAULT '{1,2,3,4,5}'::int[], -- 0=dom..6=sab
      dsr_day INTEGER DEFAULT 0, -- descanso semanal remunerado
      tolerance_minutes INTEGER DEFAULT 10,
      night_shift BOOLEAN DEFAULT false,
      pattern JSONB DEFAULT '{}'::jsonb, -- para 12x36 e escalas complexas
      active BOOLEAN DEFAULT true,
      notes TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_ws_org ON work_schedules(organization_id);
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS employee_schedules (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL,
      employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      schedule_id UUID NOT NULL REFERENCES work_schedules(id) ON DELETE RESTRICT,
      pdv_id UUID,
      start_date DATE NOT NULL DEFAULT CURRENT_DATE,
      end_date DATE,
      active BOOLEAN DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_es_emp ON employee_schedules(employee_id);
    CREATE INDEX IF NOT EXISTS idx_es_org ON employee_schedules(organization_id);
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS totem_devices (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL,
      name VARCHAR(120) NOT NULL,
      pdv_id UUID,
      device_token VARCHAR(80) NOT NULL UNIQUE,
      require_face BOOLEAN DEFAULT true,
      require_geo BOOLEAN DEFAULT false,
      active BOOLEAN DEFAULT true,
      last_seen_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_totem_org ON totem_devices(organization_id);
    CREATE INDEX IF NOT EXISTS idx_totem_token ON totem_devices(device_token);
  `);

  // AFD sequence tracking (NSR — número sequencial de registro)
  await query(`
    CREATE TABLE IF NOT EXISTS afd_sequence (
      organization_id UUID PRIMARY KEY,
      last_nsr BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  tablesReady = true;
}

// ============================================================
// SCHEDULES (auth)
// ============================================================
router.get('/schedules', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const r = await query(
      `SELECT ws.*,
        (SELECT COUNT(DISTINCT es.employee_id) FROM employee_schedules es WHERE es.schedule_id = ws.id AND es.active
           AND (es.end_date IS NULL OR es.end_date >= (NOW() AT TIME ZONE 'America/Sao_Paulo')::date)) as assigned_count
       FROM work_schedules ws WHERE ws.organization_id = $1 ORDER BY ws.name`,
      [orgId]
    );
    res.json(r.rows);
  } catch (err) { logError('rh.schedules.list', err); res.status(500).json({ error: err.message }); }
});

router.post('/schedules', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const b = req.body || {};
    const r = await query(
      `INSERT INTO work_schedules
        (organization_id, name, schedule_type, weekly_hours, daily_hours, break_minutes,
         entry_time, exit_time, break_start, break_end, workdays, dsr_day, tolerance_minutes,
         night_shift, pattern, active, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
      [orgId, b.name, b.schedule_type || '5x2', b.weekly_hours || 44, b.daily_hours || 8.8,
       b.break_minutes ?? 60, b.entry_time || '08:00', b.exit_time || '17:48',
       b.break_start || '12:00', b.break_end || '13:00',
       b.workdays || [1,2,3,4,5], b.dsr_day ?? 0, b.tolerance_minutes ?? 10,
       !!b.night_shift, b.pattern || {}, b.active !== false, b.notes || null]
    );
    res.json(r.rows[0]);
  } catch (err) { logError('rh.schedules.create', err); res.status(500).json({ error: err.message }); }
});

router.put('/schedules/:id', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const b = req.body || {};
    // Com effective_from, o horário novo vale só dali em diante; sem ela, a edição
    // corrige também os dias passados.
    const from = b.effective_from || null;
    if (from && !isDate(from)) return res.status(400).json({ error: 'Data de início inválida' });
    if (from) {
      const linked = await query(
        `SELECT DISTINCT employee_id FROM employee_schedules
          WHERE schedule_id=$1 AND organization_id=$2 AND active=true AND (end_date IS NULL OR end_date >= $3::date)`,
        [req.params.id, orgId, from]
      );
      const closed = await closedEmployees(orgId, linked.rows.map((x) => x.employee_id), from);
      if (closed.size) {
        return res.status(409).json({
          error: `${closed.size} colaborador(es) desta escala têm ponto fechado em algum dia a partir de ${br(from)}. Reabra o período ou escolha uma data posterior.`,
        });
      }
    }
    const update = (db) => db.query(
      `UPDATE work_schedules SET
        name=COALESCE($1,name), schedule_type=COALESCE($2,schedule_type),
        weekly_hours=COALESCE($3,weekly_hours), daily_hours=COALESCE($4,daily_hours),
        break_minutes=COALESCE($5,break_minutes), entry_time=COALESCE($6,entry_time),
        exit_time=COALESCE($7,exit_time), break_start=COALESCE($8,break_start),
        break_end=COALESCE($9,break_end), workdays=COALESCE($10,workdays),
        dsr_day=COALESCE($11,dsr_day), tolerance_minutes=COALESCE($12,tolerance_minutes),
        night_shift=COALESCE($13,night_shift), pattern=COALESCE($14,pattern),
        active=COALESCE($15,active), notes=COALESCE($16,notes), updated_at=NOW()
       WHERE id=$17 AND organization_id=$18 RETURNING *`,
      [b.name, b.schedule_type, b.weekly_hours, b.daily_hours, b.break_minutes,
       b.entry_time, b.exit_time, b.break_start, b.break_end, b.workdays,
       b.dsr_day, b.tolerance_minutes, b.night_shift, b.pattern, b.active, b.notes,
       req.params.id, orgId]
    );
    const r = from
      ? await versionSchedule({ orgId, scheduleId: req.params.id, from, update })
      : await update({ query });
    if (!r?.rows[0]) return res.status(404).json({ error: 'Escala não encontrada' });
    res.json(r.rows[0]);
  } catch (err) { logError('rh.schedules.update', err); res.status(500).json({ error: err.message }); }
});

router.delete('/schedules/:id', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    await query(`DELETE FROM work_schedules WHERE id=$1 AND organization_id=$2`, [req.params.id, orgId]);
    res.json({ success: true });
  } catch (err) { logError('rh.schedules.delete', err); res.status(500).json({ error: err.message }); }
});

// Escala em vigor hoje (ou a próxima a começar), com o histórico de períodos
router.get('/employees/:id/schedule', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const r = await query(
      `SELECT es.*, es.start_date::text AS start_date, es.end_date::text AS end_date,
              ws.name as schedule_name, ws.schedule_type, ws.entry_time, ws.exit_time, ws.workdays, ws.pattern
       FROM employee_schedules es
       JOIN work_schedules ws ON ws.id = es.schedule_id
       WHERE es.employee_id = $1 AND es.organization_id = $2 AND es.active = true
       ORDER BY es.start_date DESC, es.created_at DESC`,
      [req.params.id, orgId]
    );
    const day = today();
    const open = r.rows.filter((x) => !x.end_date || x.end_date >= day);
    const current = open.find((x) => x.start_date <= day) || open[open.length - 1];
    res.json(current ? {
      ...current,
      history: r.rows.map(({ id, schedule_name, start_date, end_date }) => ({ id, schedule_name, start_date, end_date })),
    } : null);
  } catch (err) { logError('rh.employee.schedule', err); res.status(500).json({ error: err.message }); }
});

router.get('/schedules/:id/assignments', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const r = await query(
      `SELECT es.*, es.start_date::text AS start_date, es.end_date::text AS end_date, e.full_name, e.cpf, p.name as pdv_name
       FROM employee_schedules es
       JOIN employees e ON e.id = es.employee_id
       LEFT JOIN pdvs p ON p.id = es.pdv_id
       WHERE es.schedule_id = $1 AND es.organization_id = $2
       ORDER BY es.active DESC, e.full_name, es.start_date DESC`,
      [req.params.id, orgId]
    );
    res.json(r.rows);
  } catch (err) { logError('rh.schedules.assignments', err); res.status(500).json({ error: err.message }); }
});

router.get('/employee-schedules/november-2026-correction-preview', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });
    const result = await query(
      `SELECT es.id AS assignment_id, e.id AS employee_id, e.full_name,
              ws.name AS schedule_name, es.start_date,
              GREATEST(DATE '2026-11-01', e.admission_date) AS corrected_start_date
         FROM employee_schedules es
         JOIN employees e ON e.id = es.employee_id
         JOIN work_schedules ws ON ws.id = es.schedule_id
        WHERE es.organization_id = $1
          AND e.organization_id = $1
          AND COALESCE(e.status::text, '') IN ('ativo', 'active')
          AND es.active = true
          AND es.start_date BETWEEN DATE '2026-11-01' AND DATE '2026-11-30'
          AND es.start_date > GREATEST(DATE '2026-11-01', e.admission_date)
          AND NOT EXISTS (
            SELECT 1 FROM employee_schedules prev
             WHERE prev.employee_id = es.employee_id AND prev.active = true AND prev.start_date < es.start_date)
        ORDER BY e.full_name`,
      [orgId]
    );
    res.json(result.rows);
  } catch (err) {
    logError('rh.employee_schedules.november_2026_correction.preview', err);
    res.status(500).json({ error: 'Erro ao verificar jornadas que podem ser corrigidas' });
  }
});

router.post('/employee-schedules/november-2026-correction', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    if (!orgId) return res.status(400).json({ error: 'Organização não encontrada' });
    const result = await query(
      `WITH candidates AS (
         SELECT es.id, es.employee_id, es.organization_id, es.start_date AS old_start_date,
                GREATEST(DATE '2026-11-01', e.admission_date) AS new_start_date
           FROM employee_schedules es
           JOIN employees e ON e.id = es.employee_id
          WHERE es.organization_id = $1
            AND e.organization_id = $1
            AND COALESCE(e.status::text, '') IN ('ativo', 'active')
            AND es.active = true
            AND es.start_date BETWEEN DATE '2026-11-01' AND DATE '2026-11-30'
            AND es.start_date > GREATEST(DATE '2026-11-01', e.admission_date)
          AND NOT EXISTS (
            SELECT 1 FROM employee_schedules prev
             WHERE prev.employee_id = es.employee_id AND prev.active = true AND prev.start_date < es.start_date)
       ),
       changed AS (
         UPDATE employee_schedules es
            SET start_date = c.new_start_date
           FROM candidates c
          WHERE es.id = c.id
            AND es.active = true
            AND es.start_date = c.old_start_date
         RETURNING es.id
       ),
       audited AS (
         INSERT INTO rh_audit_log
           (organization_id, entity_type, entity_id, action, field_name, old_value, new_value, changed_by)
         SELECT c.organization_id, 'employee_schedule', c.id, 'update', 'start_date',
                c.old_start_date::text, c.new_start_date::text, $2
           FROM candidates c
           JOIN changed ch ON ch.id = c.id
         RETURNING entity_id
       )
       SELECT c.employee_id
         FROM candidates c
         JOIN changed ch ON ch.id = c.id
         JOIN audited a ON a.entity_id = c.id`,
      [orgId, req.userId]
    );
    res.json({ ok: true, corrected_count: result.rowCount });
  } catch (err) {
    logError('rh.employee_schedules.november_2026_correction', err);
    res.status(500).json({ error: 'Erro ao corrigir jornadas de novembro de 2026' });
  }
});

// Quem estava na empresa na data e qual escala valia nela
router.get('/employee-schedules/on-date', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const date = req.query.date || today();
    if (!isDate(date)) return res.status(400).json({ error: 'Data inválida' });
    const r = await query(
      `SELECT e.id, e.full_name, e.position, cur.schedule_id, cur.schedule_name
         FROM employees e
         LEFT JOIN LATERAL (
           SELECT es.schedule_id, ws.name AS schedule_name
             FROM employee_schedules es JOIN work_schedules ws ON ws.id = es.schedule_id
            WHERE es.employee_id = e.id AND es.organization_id = $1 AND es.active = true
              AND es.start_date <= $2::date AND (es.end_date IS NULL OR es.end_date >= $2::date)
            ORDER BY es.start_date DESC LIMIT 1
         ) cur ON true
        WHERE e.organization_id = $1
          AND (COALESCE(e.status::text, '') IN ('ativo', 'active') OR e.termination_date >= $2::date)
        ORDER BY e.full_name`,
      [orgId, date]
    );
    res.json(r.rows);
  } catch (err) { logError('rh.employee_schedules.on_date', err); res.status(500).json({ error: err.message }); }
});

// Aplica uma escala a várias pessoas entre duas datas (sem data final = em diante)
router.post('/employee-schedules/period', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const { schedule_id, start_date, end_date = null, employee_ids } = req.body || {};
    if (!isDate(start_date) || (end_date && !isDate(end_date))) return res.status(400).json({ error: 'Informe datas válidas' });
    if (end_date && end_date < start_date) return res.status(400).json({ error: 'A data final não pode ser antes da inicial' });
    if (!Array.isArray(employee_ids) || !employee_ids.length) return res.status(400).json({ error: 'Selecione os colaboradores' });
    const sched = await query('SELECT id FROM work_schedules WHERE id=$1 AND organization_id=$2', [schedule_id, orgId]);
    if (!sched.rows[0]) return res.status(404).json({ error: 'Escala não encontrada' });
    const people = await query(
      'SELECT id, full_name FROM employees WHERE organization_id=$1 AND id = ANY($2::uuid[]) ORDER BY full_name',
      [orgId, employee_ids]
    );
    const closed = await closedEmployees(orgId, people.rows.map((p) => p.id), start_date, end_date);
    const ids = people.rows.filter((p) => !closed.has(p.id)).map((p) => p.id);
    if (ids.length) {
      await assignPeriod({ orgId, employeeIds: ids, scheduleId: schedule_id, start: start_date, end: end_date || null, userId: req.userId });
    }
    res.json({ applied_count: ids.length, skipped_closed: people.rows.filter((p) => closed.has(p.id)).map((p) => p.full_name) });
  } catch (err) { logError('rh.employee_schedules.period', err); res.status(500).json({ error: 'Erro ao aplicar a escala no período' }); }
});

router.post('/employee-schedules', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const b = req.body || {};
    const start = b.start_date || today();
    if (!isDate(start)) return res.status(400).json({ error: 'Data de início inválida' });
    const sched = await query('SELECT id FROM work_schedules WHERE id=$1 AND organization_id=$2', [b.schedule_id, orgId]);
    if (!sched.rows[0]) return res.status(404).json({ error: 'Escala não encontrada' });
    if ((await closedEmployees(orgId, [b.employee_id], start)).size) {
      return res.status(409).json({ error: `O ponto deste colaborador está fechado em algum dia a partir de ${br(start)}. Reabra o período ou escolha uma data posterior.` });
    }
    const [row] = await assignPeriod({
      orgId, employeeIds: [b.employee_id], scheduleId: b.schedule_id, pdvId: b.pdv_id || null, start, userId: req.userId,
    });
    if (!row) return res.status(404).json({ error: 'Colaborador não encontrado' });
    // A jornada do cadastro calcula os dias sem escala. Só pode acompanhar a escala
    // nova quando não há dia passado dependendo dela.
    const sync = start <= today() && !(await hasUncoveredPast(orgId, b.employee_id, start));
    res.json({ ...row, sync });
  } catch (err) { logError('rh.employee_schedules.create', err); res.status(500).json({ error: err.message }); }
});

// Encerra o vínculo: os dias já passados continuam com a escala que valia
router.delete('/employee-schedules/:id', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    await query(
      `UPDATE employee_schedules
          SET active = (start_date < $3::date),
              end_date = CASE WHEN start_date < $3::date THEN $3::date - 1 ELSE end_date END
       WHERE id=$1 AND organization_id=$2 AND active=true AND (end_date IS NULL OR end_date >= $3::date)`,
      [req.params.id, orgId, today()]
    );
    res.json({ success: true });
  } catch (err) { logError('rh.employee_schedules.delete', err); res.status(500).json({ error: err.message }); }
});

// ============================================================
// TOTEM DEVICES (auth)
// ============================================================
router.get('/totem-devices', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const r = await query(
      `SELECT td.*, p.name as pdv_name FROM totem_devices td
       LEFT JOIN pdvs p ON p.id = td.pdv_id
       WHERE td.organization_id = $1 ORDER BY td.created_at DESC`,
      [orgId]
    );
    res.json(r.rows);
  } catch (err) { logError('rh.totem.list', err); res.status(500).json({ error: err.message }); }
});

router.post('/totem-devices', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const b = req.body || {};
    const token = crypto.randomBytes(24).toString('hex');
    const r = await query(
      `INSERT INTO totem_devices (organization_id, name, pdv_id, device_token, require_face, require_geo)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [orgId, b.name, b.pdv_id || null, token, b.require_face !== false, !!b.require_geo]
    );
    res.json(r.rows[0]);
  } catch (err) { logError('rh.totem.create', err); res.status(500).json({ error: err.message }); }
});

router.delete('/totem-devices/:id', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    await query(`DELETE FROM totem_devices WHERE id=$1 AND organization_id=$2`, [req.params.id, orgId]);
    res.json({ success: true });
  } catch (err) { logError('rh.totem.delete', err); res.status(500).json({ error: err.message }); }
});

// ============================================================
// TOTEM PUBLIC API (device_token auth)
// ============================================================
async function totemAuth(req, res, next) {
  try {
    await ensureTables();
    const token = req.headers['x-totem-token'] || req.query.token;
    if (!token) return res.status(401).json({ error: 'Token de totem ausente' });
    const r = await query(
      `SELECT td.*, o.id as org_id FROM totem_devices td
       JOIN organizations o ON o.id = td.organization_id
       WHERE td.device_token = $1 AND td.active = true LIMIT 1`,
      [token]
    );
    if (!r.rows.length) return res.status(401).json({ error: 'Totem inválido' });
    req.totem = r.rows[0];
    await query(`UPDATE totem_devices SET last_seen_at=NOW() WHERE id=$1`, [r.rows[0].id]);
    next();
  } catch (err) { res.status(500).json({ error: err.message }); }
}

// Totem: lookup employee by CPF and return face descriptor
router.post('/totem/lookup', totemAuth, async (req, res) => {
  try {
    const cpf = String(req.body?.cpf || '').replace(/\D/g, '');
    if (cpf.length !== 11) return res.status(400).json({ error: 'CPF inválido' });
    const r = await query(
      `SELECT id, full_name, face_descriptor, face_photo_url, status
       FROM employees WHERE organization_id=$1 AND regexp_replace(cpf,'[^0-9]','','g')=$2 LIMIT 1`,
      [req.totem.organization_id, cpf]
    );
    if (!r.rows.length) return res.status(404).json({ error: 'Colaborador não encontrado' });
    const e = r.rows[0];
    if (e.status && String(e.status).toLowerCase() === 'desligado') {
      return res.status(403).json({ error: 'Colaborador desligado' });
    }
    res.json({
      employee_id: e.id,
      full_name: e.full_name,
      face_photo_url: e.face_photo_url,
      face_descriptor: typeof e.face_descriptor === 'string' ? JSON.parse(e.face_descriptor) : e.face_descriptor,
      require_face: req.totem.require_face,
    });
  } catch (err) { logError('rh.totem.lookup', err); res.status(500).json({ error: err.message }); }
});

// Totem: face-only roster (returns employees with facial descriptor for 1:N match)
router.post('/totem/roster', totemAuth, async (req, res) => {
  try {
    const r = await query(
      `SELECT id, full_name, face_descriptor, face_photo_url
       FROM employees
       WHERE organization_id=$1
         AND (status IS NULL OR lower(status) <> 'desligado')
         AND face_descriptor IS NOT NULL`,
      [req.totem.organization_id]
    );
    const rows = r.rows.map(e => ({
      employee_id: e.id,
      full_name: e.full_name,
      face_photo_url: e.face_photo_url,
      face_descriptor: typeof e.face_descriptor === 'string' ? JSON.parse(e.face_descriptor) : e.face_descriptor,
    })).filter(e => Array.isArray(e.face_descriptor) && e.face_descriptor.length > 0);
    res.json({ employees: rows, require_face: req.totem.require_face });
  } catch (err) { logError('rh.totem.roster', err); res.status(500).json({ error: err.message }); }
});

// Totem: register punch
router.post('/totem/punch', totemAuth, async (req, res) => {
  try {
    const { employee_id, punch_type, latitude, longitude, face_match_score } = req.body || {};
    if (!employee_id) return res.status(400).json({ error: 'employee_id obrigatório' });
    const employee = await query(`SELECT employment_type FROM employees WHERE id = $1 AND organization_id = $2`, [employee_id, req.totem.organization_id]);
    const employmentType = String(employee.rows[0]?.employment_type || 'clt').trim().toLowerCase();
    if (['pj', 'freelance', 'freelancer'].includes(employmentType)) {
      return res.status(403).json({ error: 'O registro de ponto não está disponível para este tipo de contratação.', code: 'EMPLOYMENT_TYPE_NOT_ELIGIBLE' });
    }

    // Determine punch_type automatically if not provided (alternate entrada/saida)
    let type = punch_type;
    if (!type) {
      // Dia civil de Brasilia. `toISOString()` e UTC do servidor: entre 21:00 e
      // 23:59 aqui ainda e ontem, e o totem repetia o ultimo tipo do dia errado.
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
      const last = await query(
        `SELECT punch_type FROM time_punches
         WHERE employee_id=$1 AND (punched_at AT TIME ZONE 'America/Sao_Paulo')::date=$2
         ORDER BY punched_at DESC LIMIT 1`,
        [employee_id, today]
      );
      const order = ['entrada','saida_intervalo','retorno_intervalo','saida'];
      const idx = last.rows.length ? order.indexOf(last.rows[0].punch_type) : -1;
      type = order[(idx + 1) % order.length];
    }

    const { punch } = await recordPunchOnce({ employeeId: employee_id, punchType: type, punchedAt: new Date() }, async (client) => (await client.query(
      `INSERT INTO time_punches
        (organization_id, employee_id, punch_type, punched_at, latitude, longitude, pdv_id,
         geo_status, device_info, sync_status)
       VALUES ($1,$2,$3,NOW(),$4,$5,$6,'dentro_area',$7,'synced') RETURNING *`,
      [req.totem.organization_id, employee_id, type,
       latitude || null, longitude || null, req.totem.pdv_id || null,
       JSON.stringify({ totem: req.totem.name, face_score: face_match_score })]
    )).rows[0]);
    res.json({ success: true, punch });
  } catch (err) { logError('rh.totem.punch', err); res.status(500).json({ error: err.message }); }
});

// ============================================================
// AFD EXPORT (Portaria MTE 671/2021)
// ============================================================
// Formato NSR|Tipo|Conteúdo — usamos o layout REP-P simplificado

function pad(s, n, ch = '0') { s = String(s || ''); return s.length >= n ? s.slice(0,n) : ch.repeat(n - s.length) + s; }
function padR(s, n, ch = ' ') { s = String(s || ''); return s.length >= n ? s.slice(0,n) : s + ch.repeat(n - s.length); }
function onlyDigits(s) { return String(s || '').replace(/\D/g,''); }
function afdDate(d) {
  // Data/hora do AFD tem que ser a civil de Brasilia; `getDate()`/`getHours()`
  // usam o fuso do servidor e, em UTC, atrasavam um dia nas batidas da noite.
  const dt = new Date(new Date(d).getTime() + (-3 * 60 + new Date(d).getTimezoneOffset()) * 60000);
  return `${pad(dt.getDate(),2)}${pad(dt.getMonth()+1,2)}${dt.getFullYear()}`;
}
function afdTime(d) {
  const dt = new Date(new Date(d).getTime() + (-3 * 60 + new Date(d).getTimezoneOffset()) * 60000);
  return `${pad(dt.getHours(),2)}${pad(dt.getMinutes(),2)}`;
}

router.get('/afd/export', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgId = await getUserOrgId(req.userId);
    const { start, end, company_id } = req.query;
    if (!start || !end) return res.status(400).json({ error: 'start e end são obrigatórios (YYYY-MM-DD)' });

    // O AFD é de um empregador só: com empresas cadastradas, sai um por CNPJ.
    await ensureCompanySchema();
    const companies = (await query(`SELECT id, legal_name, cnpj FROM rh_companies WHERE organization_id=$1`, [orgId])).rows;
    const company = companies.find((c) => c.id === company_id) || null;
    if (companies.length && !company) return res.status(400).json({ error: 'Escolha a empresa do AFD' });

    // `toISOString()` e UTC do servidor; entre 21:00 e 23:59 de Brasilia o AFD
    // era emitido com a data do dia seguinte.
    const afdNow = new Date(new Date().getTime() + (-3 * 60 + new Date().getTimezoneOffset()) * 60000);
    const org = await query(`SELECT name FROM organizations WHERE id=$1`, [orgId]);
    const allPunches = await query(
      `SELECT tp.*, e.cpf, e.pis_pasep AS pis, e.full_name,
              to_char(tp.punched_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS civil_date
       FROM time_punches tp
       JOIN employees e ON e.id = tp.employee_id
       WHERE tp.organization_id = $1
         AND (tp.punched_at AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN $2 AND $3
       ORDER BY tp.punched_at ASC`,
      [orgId, start, end]
    );

    // Vale a empresa do dia da batida, e não a atual.
    const links = company ? await loadLinks(orgId) : null;
    const punches = {
      rows: company
        ? allPunches.rows.filter((p) => linkOn(links.get(p.employee_id) || [], p.civil_date)?.company_id === company.id)
        : allPunches.rows,
    };

    const now = afdNow;
    const lines = [];
    let nsr = 1;
    const cnpj = pad(cleanCnpj(company?.cnpj), 14);
    const empName = padR(company?.legal_name || org.rows[0]?.name || 'EMPREGADOR', 150);

    // Header (tipo 1)
    lines.push(
      pad(nsr++, 9) + '1' + '2' + cnpj + pad('',12) +
      empName + afdDate(start) + afdDate(end) + afdDate(now) + afdTime(now)
    );

    // Registros de marcação (tipo 3)
    for (const p of punches.rows) {
      const cpf = pad(onlyDigits(p.cpf), 11);
      const pis = pad(onlyDigits(p.pis), 12);
      lines.push(
        pad(nsr++, 9) + '3' + afdDate(p.punched_at) + afdTime(p.punched_at) + pis + cpf
      );
    }

    // Trailer (tipo 9)
    lines.push(pad(nsr, 9) + '9' + pad(punches.rows.length, 9) + pad(0,9) + pad(0,9) + pad(0,9));

    // Update NSR sequence
    await query(
      `INSERT INTO afd_sequence (organization_id, last_nsr, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (organization_id) DO UPDATE SET last_nsr=EXCLUDED.last_nsr, updated_at=NOW()`,
      [orgId, nsr]
    );

    const content = lines.join('\r\n') + '\r\n';
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="AFD_${cnpj}_${start}_${end}.txt"`);
    res.send(content);
  } catch (err) { logError('rh.afd.export', err); res.status(500).json({ error: err.message }); }
});

export default router;
