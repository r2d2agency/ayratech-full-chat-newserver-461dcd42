// RH — Empresas (CNPJs) da organização e a empresa de cada colaborador.
import express from 'express';
import { query, pool } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { logError } from '../logger.js';
import { cleanCnpj, ensureCompanySchema, isValidCnpj, linkOn, loadLinks } from '../lib/rh-companies.js';

const router = express.Router();
router.use(authenticate);

router.use(async (req, res, next) => {
  try {
    await ensureCompanySchema();
    const { rows } = await query(
      `SELECT organization_id, role, brand_id FROM organization_members WHERE user_id = $1 LIMIT 1`, [req.userId]);
    // Usuário do portal da marca não enxerga dados de RH.
    if (!rows[0] || rows[0].brand_id) return res.status(403).json({ error: 'Sem acesso' });
    req.orgId = rows[0].organization_id;
    if (req.method !== 'GET' && !['owner', 'admin', 'manager'].includes(rows[0].role)) {
      return res.status(403).json({ error: 'Somente administradores alteram empresas' });
    }
    next();
  } catch (err) {
    logError('rh.companies.access', err);
    res.status(500).json({ error: 'Erro ao carregar empresas' });
  }
});

// Data do primeiro vínculo: antes de qualquer data real, para uma transferência
// retroativa nunca apagar a empresa anterior.
const BEGINNING = '1900-01-01';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`))
  && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;

const text = (v) => String(v ?? '').trim() || null;
function readCompany(body) {
  const company = {
    legal_name: text(body.legal_name), trade_name: text(body.trade_name), cnpj: cleanCnpj(body.cnpj),
    address: text(body.address), city: text(body.city), state: text(body.state)?.toUpperCase().slice(0, 2) ?? null,
  };
  if (!company.legal_name) return { error: 'Informe a razão social' };
  if (!isValidCnpj(company.cnpj)) return { error: 'CNPJ inválido' };
  return { company };
}

function saveError(res, event, err) {
  if (err.code === '23505') return res.status(409).json({ error: 'Já existe uma empresa com este CNPJ' });
  logError(event, err);
  return res.status(500).json({ error: 'Erro ao salvar a empresa' });
}

router.get('/', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, legal_name, trade_name, cnpj, address, city, state FROM rh_companies
        WHERE organization_id = $1 ORDER BY COALESCE(trade_name, legal_name)`, [req.orgId]);
    res.json(rows);
  } catch (err) { logError('rh.companies.list', err); res.status(500).json({ error: 'Erro ao carregar empresas' }); }
});

// Empresa atual de cada colaborador: { [employee_id]: company_id }
router.get('/current', async (req, res) => {
  try {
    const links = await loadLinks(req.orgId);
    const date = today();
    res.json(Object.fromEntries([...links].map(([id, list]) => [id, linkOn(list, date).company_id])));
  } catch (err) { logError('rh.companies.current', err); res.status(500).json({ error: 'Erro ao carregar empresas' }); }
});

router.post('/', async (req, res) => {
  const { company: c, error } = readCompany(req.body || {});
  if (error) return res.status(400).json({ error });
  try {
    const { rows } = await query(
      `INSERT INTO rh_companies (organization_id, legal_name, trade_name, cnpj, address, city, state)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.orgId, c.legal_name, c.trade_name, c.cnpj, c.address, c.city, c.state]);
    res.json(rows[0]);
  } catch (err) { saveError(res, 'rh.companies.create', err); }
});

// Define a empresa de um ou mais colaboradores.
// whole_history: corrige um cadastro errado, valendo também para o passado.
// only_missing: não mexe em quem já tem empresa (importação e cadastro novo).
router.post('/assign', async (req, res) => {
  const { company_id, employee_ids, start_date, only_missing } = req.body || {};
  const whole_history = req.body?.whole_history || only_missing;
  let ids = [...new Set(Array.isArray(employee_ids) ? employee_ids : [])];
  if (!company_id || !ids.length) return res.status(400).json({ error: 'Escolha a empresa e os colaboradores' });
  if (!whole_history && !(isDate(start_date) && start_date > BEGINNING)) return res.status(400).json({ error: 'Informe a data de início na empresa' });
  // Data futura mudaria a empresa sozinha dias depois, sem ninguém ver.
  if (!whole_history && start_date > today()) return res.status(400).json({ error: 'A data não pode ser futura' });
  let client;
  try {
    const company = await query(`SELECT 1 FROM rh_companies WHERE id = $1 AND organization_id = $2`, [company_id, req.orgId]);
    if (!company.rows.length) return res.status(404).json({ error: 'Empresa não encontrada' });
    const own = await query(`SELECT id FROM employees WHERE organization_id = $1 AND id = ANY($2::uuid[])`, [req.orgId, ids]);
    if (own.rows.length !== ids.length) return res.status(404).json({ error: 'Colaborador não encontrado' });

    let kept = 0;
    if (only_missing) {
      const linked = await query(
        `SELECT DISTINCT employee_id FROM employee_company_links WHERE employee_id = ANY($1::uuid[]) AND company_id <> $2::uuid`, [ids, company_id]);
      const other = new Set(linked.rows.map((r) => r.employee_id));
      ids = ids.filter((id) => !other.has(id));
      kept = other.size;
      if (!ids.length) return res.json({ ok: true, count: 0, kept });
    }

    client = await pool.connect();
    await client.query('BEGIN');
    // A empresa vale da data em diante, então vínculos dali para frente saem.
    const since = whole_history ? BEGINNING : start_date;
    await client.query(
      `DELETE FROM employee_company_links WHERE organization_id = $1 AND employee_id = ANY($2::uuid[]) AND start_date >= $3::date`,
      [req.orgId, ids, since]);
    await client.query(
      `INSERT INTO employee_company_links (organization_id, employee_id, company_id, start_date, created_by)
       SELECT $1::uuid, e, $3::uuid,
              CASE WHEN EXISTS (SELECT 1 FROM employee_company_links l WHERE l.employee_id = e) THEN $4::date ELSE $6::date END,
              $5::uuid
         FROM unnest($2::uuid[]) AS e`,
      [req.orgId, ids, company_id, since, req.userId, BEGINNING]);
    await client.query('COMMIT');
    res.json({ ok: true, count: ids.length, kept });
  } catch (err) {
    await client?.query('ROLLBACK').catch(() => {});
    logError('rh.companies.assign', err);
    res.status(500).json({ error: 'Erro ao definir a empresa' });
  } finally { client?.release(); }
});

router.put('/:id', async (req, res) => {
  const { company: c, error } = readCompany(req.body || {});
  if (error) return res.status(400).json({ error });
  try {
    const { rows } = await query(
      `UPDATE rh_companies SET legal_name=$3, trade_name=$4, cnpj=$5, address=$6, city=$7, state=$8, updated_at=NOW()
        WHERE id=$1 AND organization_id=$2 RETURNING *`,
      [req.params.id, req.orgId, c.legal_name, c.trade_name, c.cnpj, c.address, c.city, c.state]);
    if (!rows[0]) return res.status(404).json({ error: 'Empresa não encontrada' });
    res.json(rows[0]);
  } catch (err) { saveError(res, 'rh.companies.update', err); }
});

router.delete('/:id', async (req, res) => {
  try {
    const { rowCount } = await query(`DELETE FROM rh_companies WHERE id=$1 AND organization_id=$2`, [req.params.id, req.orgId]);
    if (!rowCount) return res.status(404).json({ error: 'Empresa não encontrada' });
    res.json({ ok: true });
  } catch (err) {
    if (err.code === '23503' || err.code === '23001') return res.status(409).json({ error: 'Esta empresa tem colaboradores, atuais ou no histórico, e não pode ser excluída' });
    logError('rh.companies.delete', err);
    res.status(500).json({ error: 'Erro ao excluir a empresa' });
  }
});

export default router;
