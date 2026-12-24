import { Router } from 'express';
import { query } from '../db.js';
import { logError } from '../logger.js';
import { authenticate } from '../middleware/auth.js';
import { ensurePortfolioSchema, isUuid, readSingleBrandConfig, saveSingleBrandConfig, weekStartOf, weeklyVisits } from '../lib/pdv-portfolio.js';
import { saoPauloDateStr } from '../lib/offline-instant.js';
import { weekPanel } from '../lib/route-postpone.js';
import { dayPanel } from '../lib/day-plan.js';

// Painel: opção de marca única, carteira de PDVs por promotor e meta semanal.
const router = Router();
router.use(authenticate, async (req, res, next) => {
  try {
    const m = (await query(`SELECT organization_id, brand_id, role FROM organization_members WHERE user_id=$1 LIMIT 1`, [req.userId])).rows[0];
    if (!m?.organization_id || m.brand_id) return res.status(403).json({ error: 'Sem permissão' });
    if (req.method !== 'GET' && !['owner', 'admin', 'manager'].includes(m.role)) return res.status(403).json({ error: 'Sem permissão para alterar' });
    req.orgId = m.organization_id;
    await ensurePortfolioSchema();
    next();
  } catch (e) { logError('portfolio.access', e); res.status(500).json({ error: 'Erro' }); }
});

const handle = (event, fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) { logError(event, e); res.status(500).json({ error: 'Erro ao processar a carteira' }); }
};

router.get('/config', handle('portfolio.config', async (req, res) => res.json(await readSingleBrandConfig(req.orgId))));

router.put('/config', handle('portfolio.config_save', async (req, res) => {
  const enabled = req.body?.enabled === true;
  const brandId = req.body?.brand_id || null;
  if (enabled && !brandId) return res.status(400).json({ error: 'Escolha a marca' });
  if (brandId) {
    const b = isUuid(brandId) && await query(`SELECT 1 FROM merch_brands WHERE id=$1 AND organization_id=$2`, [brandId, req.orgId]);
    if (!b || !b.rows.length) return res.status(404).json({ error: 'Marca não encontrada' });
  }
  await saveSingleBrandConfig(req.orgId, { enabled, brand_id: brandId });
  res.json(await readSingleBrandConfig(req.orgId));
}));

router.get('/', handle('portfolio.list', async (req, res) => {
  const weekStart = weekStartOf(saoPauloDateStr());
  const config = await readSingleBrandConfig(req.orgId);
  const [pdvs, links, visits] = await Promise.all([
    query(
      `SELECT p.id, p.name, p.city, p.state, p.client_name, COALESCE(p.visits_per_week,0)::int AS visits_per_week,
              (SELECT COUNT(*)::int FROM merch_pdv_brand_products m WHERE m.pdv_id=p.id AND m.brand_id=$2 AND m.active=true) AS products
         FROM pdvs p WHERE p.organization_id=$1 AND p.active IS NOT FALSE AND COALESCE(p.type,'pdv') <> 'sede' ORDER BY p.name`,
      [req.orgId, config.brand_id]),
    query(
      `SELECT pp.pdv_id, e.id, e.full_name FROM promoter_pdv_portfolio pp JOIN employees e ON e.id = pp.employee_id
        WHERE pp.organization_id=$1 ORDER BY e.full_name`, [req.orgId]),
    weeklyVisits(req.orgId, weekStart),
  ]);
  res.json({
    week_start: weekStart,
    pdvs: pdvs.rows.map((p) => ({
      ...p, done_this_week: visits.get(p.id)?.done || 0,
      promoters: links.rows.filter((l) => l.pdv_id === p.id).map(({ id, full_name }) => ({ id, full_name })),
    })),
  });
}));

router.get('/week', handle('portfolio.week', async (req, res) => res.json(await weekPanel(req.orgId, { start: req.query.start }))));

router.get('/day-plans', handle('portfolio.day', async (req, res) => res.json(await dayPanel(req.orgId, { date: req.query.date }))));

const idList = (v) => [...new Set(Array.isArray(v) ? v : [])];
const allOwned = async (table, orgId, ids) => ids.length > 0 && ids.every(isUuid)
  && (await query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE organization_id=$1 AND id = ANY($2::uuid[])`, [orgId, ids])).rows[0].n === ids.length;

router.put('/visits', handle('portfolio.visits', async (req, res) => {
  const ids = idList(req.body?.pdv_ids);
  const visits = Number(req.body?.visits_per_week);
  if (!Number.isInteger(visits) || visits < 0 || visits > 7) return res.status(400).json({ error: 'Informe de 0 a 7 visitas por semana' });
  if (!(await allOwned('pdvs', req.orgId, ids))) return res.status(404).json({ error: 'PDV não encontrado' });
  await query(`UPDATE pdvs SET visits_per_week=$2 WHERE id = ANY($1::uuid[])`, [ids, visits || null]);
  res.json({ count: ids.length });
}));

router.post('/links', handle('portfolio.links', async (req, res) => {
  const pdvIds = idList(req.body?.pdv_ids);
  const employeeIds = idList(req.body?.employee_ids);
  if (!(await allOwned('pdvs', req.orgId, pdvIds))) return res.status(404).json({ error: 'PDV não encontrado' });
  if (!(await allOwned('employees', req.orgId, employeeIds))) return res.status(404).json({ error: 'Promotor não encontrado' });
  if (req.body?.remove === true) {
    await query(`DELETE FROM promoter_pdv_portfolio WHERE organization_id=$1 AND pdv_id = ANY($2::uuid[]) AND employee_id = ANY($3::uuid[])`,
      [req.orgId, pdvIds, employeeIds]);
  } else {
    await query(
      `INSERT INTO promoter_pdv_portfolio (organization_id, employee_id, pdv_id, created_by)
       SELECT $1, e, p, $4 FROM unnest($2::uuid[]) e CROSS JOIN unnest($3::uuid[]) p ON CONFLICT DO NOTHING`,
      [req.orgId, employeeIds, pdvIds, req.userId]);
  }
  res.json({ ok: true });
}));

export default router;
