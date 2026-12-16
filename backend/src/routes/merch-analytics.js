import express from 'express';
import { query } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { logInfo, logError } from '../logger.js';
import { routeExecutorReady, routeExecutor } from '../lib/route-executor.js';
import { once } from '../lib/once.js';

const router = express.Router();
router.use(authenticate);
router.use(routeExecutorReady);

async function getOrgInfo(userId) {
  await ensureBrandRefs();
  const r = await query('SELECT organization_id, brand_id FROM organization_members WHERE user_id=$1 LIMIT 1', [userId]);
  return r.rows[0];
}

// Portal do cliente: cada relatório só é liberado se a marca permitir
// (Marcas > Permissões de Visualização do Cliente). Bloqueia quando TODAS as
// permissões indicadas estão desligadas. Usuário interno passa direto.
async function portalDenied(orgInfo, keys) {
  if (!orgInfo?.brand_id) return false;
  try {
    const r = await query('SELECT * FROM merch_brands WHERE id=$1 AND organization_id=$2 LIMIT 1', [orgInfo.brand_id, orgInfo.organization_id]);
    const b = r.rows[0];
    if (!b) return false;
    return keys.every((k) => b[k] === false);
  } catch {
    return false;
  }
}
const DENIED = { error: 'Relatório não liberado para este acesso', error_code: 'PORTAL_REPORT_HIDDEN' };

// ===== Marca em rotas multi-marca =====
// Rota de uma marca: merch_routes.brand_id. Rota com várias marcas: brand_id nulo e
// as marcas em route_brands; produtos e fotos apontam a marca por route_brand_id.
// As regras abaixo recebem a marca como expressão SQL (ex.: '$3' ou 'b.id').
// Nenhum alias termina em "r" ou "p", porque alguns relatórios trocam "r." e "p."
// por replace para montar subconsultas.
let brandRefsReady = null;
function ensureBrandRefs() {
  if (!brandRefsReady) {
    brandRefsReady = (async () => {
      // Mesma definição de merch-routes.js: só cria se ainda não existir.
      await query(`CREATE TABLE IF NOT EXISTS route_brands (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        route_id UUID NOT NULL,
        brand_id UUID NOT NULL,
        checklist_id UUID,
        status VARCHAR(30) DEFAULT 'pending',
        progress_pct NUMERIC(5,2) DEFAULT 0,
        started_at TIMESTAMPTZ,
        completed_at TIMESTAMPTZ,
        sort_order INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(route_id, brand_id)
      )`);
      for (const t of ['route_product_executions', 'route_photos']) {
        await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS route_brand_id UUID`).catch(() => {});
      }
    })().catch((e) => { brandRefsReady = null; logError('merch-analytics.brand_refs', e); });
  }
  return brandRefsReady;
}

const BrandRule = {
  // A rota atende a marca (uma marca ou várias)
  route: (a, bx) => `(${a}.brand_id = ${bx} OR (${a}.brand_id IS NULL AND EXISTS (SELECT 1 FROM route_brands rbf WHERE rbf.route_id = ${a}.id AND rbf.brand_id = ${bx})))`,
  // Execução de produto ou foto da marca (em rota de uma marca, route_brand_id é nulo)
  item: (x, bx) => `(${x}.route_brand_id IS NULL OR EXISTS (SELECT 1 FROM route_brands rbi WHERE rbi.id = ${x}.route_brand_id AND rbi.brand_id = ${bx}))`,
  // Avaria: tem a marca no próprio registro
  damage: (d, a, bx) => `(${a}.brand_id = ${bx} OR ${d}.brand_id = ${bx})`,
  // Ruptura e validade: a marca vem do produto
  product: (x, a, bx) => `(${a}.brand_id = ${bx} OR EXISTS (SELECT 1 FROM merch_products mpx WHERE mpx.id = ${x}.product_id AND mpx.brand_id = ${bx}))`,
  // Situação da rota para a marca: em rota multi-marca ainda em andamento, a marca
  // que já terminou a parte dela conta como concluída.
  status: (a, bx) => (bx
    ? `(CASE WHEN ${a}.brand_id IS NULL AND ${a}.status = 'in_progress' AND EXISTS (SELECT 1 FROM route_brands rbs WHERE rbs.route_id = ${a}.id AND rbs.brand_id = ${bx} AND rbs.status = 'completed') THEN 'completed' ELSE ${a}.status END)`
    : `${a}.status`),
};
// " AND <regra>" só quando há marca filtrada
const andBrand = (bx, sql) => (bx ? ` AND ${sql}` : '');

// Portal da marca: força brand_id do usuário logado nos filtros de analytics
function withBrandLock(queryParams, orgInfo) {
  if (orgInfo?.brand_id) return { ...queryParams, lockedBrandId: orgInfo.brand_id };
  return queryParams;
}

const ensureTables = once(runEnsureTables);
async function runEnsureTables() {
  await query(`CREATE TABLE IF NOT EXISTS merchan_kpi_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL,
    snapshot_date DATE NOT NULL, total_routes INT DEFAULT 0, completed_routes INT DEFAULT 0,
    partial_routes INT DEFAULT 0, pending_routes INT DEFAULT 0, total_products INT DEFAULT 0,
    executed_products INT DEFAULT 0, brands_served INT DEFAULT 0, pdvs_served INT DEFAULT 0,
    active_promoters INT DEFAULT 0, photos_captured INT DEFAULT 0, damages_registered INT DEFAULT 0,
    stockouts_registered INT DEFAULT 0, price_research_completed INT DEFAULT 0, price_research_pending INT DEFAULT 0,
    stock_counts INT DEFAULT 0, expiry_counts INT DEFAULT 0, avg_visit_duration_min NUMERIC(6,1),
    avg_photos_per_route NUMERIC(5,1), operational_score NUMERIC(5,2), metadata JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW(), UNIQUE(organization_id, snapshot_date)
  )`);
  await query(`CREATE TABLE IF NOT EXISTS merchan_ai_summaries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL,
    summary_type VARCHAR(50) NOT NULL, reference_id UUID, reference_type VARCHAR(50),
    period_start DATE, period_end DATE, summary TEXT NOT NULL, highlights JSONB,
    filters_applied JSONB, generated_at TIMESTAMPTZ DEFAULT NOW(), created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await query(`CREATE TABLE IF NOT EXISTS merchan_ai_alerts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL,
    alert_type VARCHAR(50) NOT NULL, severity VARCHAR(20) DEFAULT 'medium', title VARCHAR(255) NOT NULL,
    description TEXT, reference_id UUID, reference_type VARCHAR(50), data JSONB,
    acknowledged BOOLEAN DEFAULT false, acknowledged_by UUID, acknowledged_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
  await query(`CREATE TABLE IF NOT EXISTS merchan_operational_scores (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL,
    entity_type VARCHAR(50) NOT NULL, entity_id UUID, score_date DATE NOT NULL,
    score NUMERIC(5,2) NOT NULL, breakdown JSONB, created_at TIMESTAMPTZ DEFAULT NOW()
  )`);
}

const ensureOrganizationSettingsTable = once(runEnsureOrganizationSettingsTable);
async function runEnsureOrganizationSettingsTable() {
  await query(`CREATE TABLE IF NOT EXISTS organization_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL,
    setting_key TEXT NOT NULL,
    config JSONB DEFAULT '{}',
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(organization_id, setting_key)
  )`);
}

function normalizePositiveInt(value, fallback) {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function getInactivityConfig(orgId) {
  const defaults = {
    enabled: true,
    threshold_minutes: 20,
  };

  if (!orgId) return defaults;

  await ensureOrganizationSettingsTable();
  const result = await query(
    `SELECT config FROM organization_settings WHERE organization_id = $1 AND setting_key = 'merch_inactivity_config'`,
    [orgId]
  );

  const stored = result.rows[0]?.config || {};
  return {
    enabled: stored.enabled !== false,
    threshold_minutes: normalizePositiveInt(stored.threshold_minutes, defaults.threshold_minutes),
  };
}

// Helper: build date filter
function buildDateFilter(params, paramIdx, dateFrom, dateTo, dateCol = 'r.visit_date') {
  let sql = '';
  if (dateFrom) { sql += ` AND ${dateCol} >= $${paramIdx}`; params.push(dateFrom); paramIdx++; }
  if (dateTo) { sql += ` AND ${dateCol} <= $${paramIdx}`; params.push(dateTo); paramIdx++; }
  return { sql, paramIdx };
}

// Filtro por cidade do PDV (portal do cliente). Sem "r." nem "p." no SQL, porque
// alguns relatórios trocam esses prefixos com replace para montar subconsultas.
function cityClause(routeAlias, idx) {
  return ` AND ${routeAlias}.pdv_id IN (SELECT cty.id FROM pdvs cty WHERE lower(trim(cty.city)) = lower(trim($${idx})))`;
}

function buildRouteFiltersFromQuery(queryParams, params, startIdx, routeAlias = 'r') {
  const { date_from, date_to, pdv_id, promoter_id } = queryParams;
  // brand_id pode vir da query ou do override do portal da marca (lockedBrandId)
  const brand_id = queryParams.lockedBrandId || queryParams.brand_id;
  let idx = startIdx;
  let filters = '';
  // Marca filtrada como parâmetro ('$n'), para as regras de produto/foto/avaria
  let brandRef = null;

  if (date_from) { filters += ` AND ${routeAlias}.visit_date >= $${idx}`; params.push(date_from); idx++; }
  if (date_to) { filters += ` AND ${routeAlias}.visit_date <= $${idx}`; params.push(date_to); idx++; }
  if (brand_id) { brandRef = `$${idx}`; filters += ` AND ${BrandRule.route(routeAlias, brandRef)}`; params.push(brand_id); idx++; }
  if (pdv_id) { filters += ` AND ${routeAlias}.pdv_id = $${idx}`; params.push(pdv_id); idx++; }
  if (promoter_id) { filters += ` AND ${routeExecutor(routeAlias)} = $${idx}`; params.push(promoter_id); idx++; }
  if (queryParams.city) { filters += cityClause(routeAlias, idx); params.push(queryParams.city); idx++; }

  return { filters, idx, brandRef };
}

const tableExistsCache = new Map();

async function tableExists(tableName) {
  if (tableExistsCache.has(tableName)) return tableExistsCache.get(tableName);

  const result = await query('SELECT to_regclass($1) as table_name', [`public.${tableName}`]);
  const exists = Boolean(result.rows[0]?.table_name);
  tableExistsCache.set(tableName, exists);
  return exists;
}

// ===== Dashboard KPIs (real-time from existing tables) =====
router.get('/dashboard', async (req, res) => {
  try {
    await ensureTables();
    const orgInfo = await getOrgInfo(req.userId);
    if (!orgInfo?.organization_id) return res.status(403).json({ error: 'Sem organização' });
    const orgId = orgInfo.organization_id;

    let { date_from, date_to, brand_id, pdv_id, promoter_id } = req.query;
    // Force brand filter if user is linked to a specific brand
    if (orgInfo.brand_id) brand_id = orgInfo.brand_id;
    const params = [orgId];
    let idx = 2;
    let dateFilter = '';
    let brandFilter = '';
    let pdvFilter = '';
    let promoterFilter = '';
    let bx = null;

    if (date_from) { dateFilter += ` AND r.visit_date >= $${idx}`; params.push(date_from); idx++; }
    if (date_to) { dateFilter += ` AND r.visit_date <= $${idx}`; params.push(date_to); idx++; }
    if (brand_id) { bx = `$${idx}`; brandFilter = ` AND ${BrandRule.route('r', bx)}`; params.push(brand_id); idx++; }
    if (pdv_id) { pdvFilter = ` AND r.pdv_id = $${idx}`; params.push(pdv_id); idx++; }
    if (promoter_id) { promoterFilter = ` AND COALESCE(r.executor_id, r.promoter_id) = $${idx}`; params.push(promoter_id); idx++; }
    let cityFilter = '';
    if (req.query.city) { cityFilter = cityClause('r', idx); params.push(req.query.city); idx++; }

    const extraFilter = dateFilter + brandFilter + pdvFilter + promoterFilter + cityFilter;
    const st = BrandRule.status('r', bx);
    // Mesmo filtro com a rota como r2, para as subconsultas
    const extraFilter2 = extraFilter.replace(/r\./g, 'r2.');

    // Route KPIs
    const routeKpis = (await query(`
      SELECT
        COUNT(*) as total_routes,
        COUNT(*) FILTER (WHERE ${st} = 'completed') as completed_routes,
        COUNT(*) FILTER (WHERE ${st} = 'in_progress') as partial_routes,
        COUNT(*) FILTER (WHERE ${st} IN ('scheduled','confirmed','pending')) as pending_routes,
        COUNT(*) FILTER (WHERE ${st} NOT IN ('completed','in_progress','scheduled','confirmed','pending')) as other_routes,
        COUNT(DISTINCT r.brand_id) as brands_served,
        COUNT(DISTINCT r.pdv_id) as pdvs_served,
        COUNT(DISTINCT COALESCE(r.executor_id, r.promoter_id)) as active_promoters,
        AVG(EXTRACT(EPOCH FROM (r.checkout_at - r.checkin_at))/60) FILTER (WHERE r.checkin_at IS NOT NULL AND r.checkout_at IS NOT NULL) as avg_visit_min
      FROM merch_routes r WHERE r.organization_id = $1 ${extraFilter}
    `, params)).rows[0];

    // Product execution KPIs
    let productKpis = { total_products: 0, executed_products: 0 };
    try {
      const pRes = (await query(`
        SELECT COUNT(*) as total_products,
          COUNT(*) FILTER (WHERE rpe.status = 'completed') as executed_products
        FROM route_product_executions rpe
        JOIN merch_routes r ON r.id = rpe.route_id
        WHERE r.organization_id = $1 ${extraFilter}${andBrand(bx, BrandRule.item('rpe', bx))}
      `, params)).rows[0];
      productKpis = pRes;
    } catch {}

    // Photo count
    let photosCount = 0;
    try {
      const phRes = (await query(`
        SELECT COUNT(*) as cnt FROM route_photos rp
        JOIN merch_routes r ON r.id = rp.route_id
        WHERE r.organization_id = $1 ${extraFilter}${andBrand(bx, BrandRule.item('rp', bx))}
      `, params)).rows[0];
      photosCount = parseInt(phRes.cnt) || 0;
    } catch {}

    // Damages & stockouts
    let damages = 0, stockouts = 0, stockCounts = 0, expiryCounts = 0;
    try {
      const dRes = (await query(`
        SELECT 
          (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM product_damages pd JOIN merch_routes r2 ON r2.id = pd.route_id WHERE r2.organization_id = $1 ${extraFilter2}${andBrand(bx, BrandRule.damage('pd', 'r2', bx))}) as damages,
          (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM product_ruptures pr JOIN merch_routes r2 ON r2.id = pr.route_id WHERE r2.organization_id = $1 ${extraFilter2}${andBrand(bx, BrandRule.product('pr', 'r2', bx))}) as stockouts,
          (SELECT COUNT(*) FROM route_product_executions rpe JOIN merch_routes r2 ON r2.id = rpe.route_id WHERE r2.organization_id = $1 ${extraFilter2}${andBrand(bx, BrandRule.item('rpe', bx))} AND (rpe.qty_store > 0 OR rpe.qty_stock > 0)) as stock_counts,
          (SELECT COUNT(*) FROM product_validity_entries pve JOIN merch_routes r2 ON r2.id = pve.route_id WHERE r2.organization_id = $1 ${extraFilter2}${andBrand(bx, BrandRule.product('pve', 'r2', bx))}) as expiry_counts
      `, params)).rows[0];
      damages = parseInt(dRes.damages) || 0;
      stockouts = parseInt(dRes.stockouts) || 0;
      stockCounts = parseInt(dRes.stock_counts) || 0;
      expiryCounts = parseInt(dRes.expiry_counts) || 0;
    } catch (err) { logError('dashboard.stats_fail', err); }

    // Price research
    let priceCompleted = 0, pricePending = 0;
    try {
      const prRes = (await query(`
        SELECT 
          COUNT(*) FILTER (WHERE e.status IN ('completed','validated')) as completed,
          COUNT(*) FILTER (WHERE e.status IN ('pending','scheduled')) as pending
        FROM price_research_executions e
        WHERE e.organization_id = $1
      `, [orgId])).rows[0];
      priceCompleted = parseInt(prRes.completed) || 0;
      pricePending = parseInt(prRes.pending) || 0;
    } catch {}

    // Derived metrics
    const totalRoutes = parseInt(routeKpis.total_routes) || 0;
    const completedRoutes = parseInt(routeKpis.completed_routes) || 0;
    const totalProducts = parseInt(productKpis.total_products) || 0;
    const executedProducts = parseInt(productKpis.executed_products) || 0;

    const completionRate = totalRoutes > 0 ? Math.round((completedRoutes / totalRoutes) * 100) : 0;
    const productExecutionRate = totalProducts > 0 ? Math.round((executedProducts / totalProducts) * 100) : 0;
    const avgPhotosPerRoute = totalRoutes > 0 ? Math.round((photosCount / totalRoutes) * 10) / 10 : 0;

    // Operational score (weighted average)
    const routeScore = completionRate;
    const productScore = productExecutionRate;
    const damageScore = totalProducts > 0 ? Math.max(0, 100 - (damages / totalProducts) * 100) : 100;
    const stockoutScore = totalProducts > 0 ? Math.max(0, 100 - (stockouts / totalProducts) * 100) : 100;
    const operationalScore = Math.round((routeScore * 0.3 + productScore * 0.3 + damageScore * 0.2 + stockoutScore * 0.2));

    res.json({
      kpis: {
        total_routes: totalRoutes,
        completed_routes: completedRoutes,
        partial_routes: parseInt(routeKpis.partial_routes) || 0,
        pending_routes: parseInt(routeKpis.pending_routes) || 0,
        total_products: totalProducts,
        executed_products: executedProducts,
        brands_served: parseInt(routeKpis.brands_served) || 0,
        pdvs_served: parseInt(routeKpis.pdvs_served) || 0,
        active_promoters: parseInt(routeKpis.active_promoters) || 0,
        photos_captured: photosCount,
        damages_registered: damages,
        stockouts_registered: stockouts,
        price_research_completed: priceCompleted,
        price_research_pending: pricePending,
        stock_counts: stockCounts,
        expiry_counts: expiryCounts,
      },
      derived: {
        completion_rate: completionRate,
        product_execution_rate: productExecutionRate,
        avg_visit_duration_min: Math.round(parseFloat(routeKpis.avg_visit_min) || 0),
        avg_photos_per_route: avgPhotosPerRoute,
        damage_rate: totalProducts > 0 ? Math.round((damages / totalProducts) * 10000) / 100 : 0,
        stockout_rate: totalProducts > 0 ? Math.round((stockouts / totalProducts) * 10000) / 100 : 0,
        operational_score: operationalScore,
      },
    });
  } catch (err) { logError('merch-analytics.dashboard', err); res.status(500).json({ error: 'Erro ao carregar dashboard' }); }
});

// ===== Report by PDV =====
router.get('/report/pdv', async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    if (!orgInfo?.organization_id) return res.status(403).json({ error: 'Sem organização' });
    if (await portalDenied(orgInfo, ["show_pdv_report"])) return res.status(403).json(DENIED);
    const orgId = orgInfo.organization_id;
    let { date_from, date_to, pdv_id, brand_id, promoter_id } = req.query;
    if (orgInfo.brand_id) brand_id = orgInfo.brand_id;
    const params = [orgId];
    let idx = 2;
    let filters = '';
    if (date_from) { filters += ` AND r.visit_date >= $${idx}`; params.push(date_from); idx++; }
    if (date_to) { filters += ` AND r.visit_date <= $${idx}`; params.push(date_to); idx++; }
    if (pdv_id) { filters += ` AND r.pdv_id = $${idx}`; params.push(pdv_id); idx++; }
    let bx = null;
    if (brand_id) { bx = `$${idx}`; filters += ` AND ${BrandRule.route('r', bx)}`; params.push(brand_id); idx++; }
    if (promoter_id) { filters += ` AND COALESCE(r.executor_id, r.promoter_id) = $${idx}`; params.push(promoter_id); idx++; }
    if (req.query.city) { filters += cityClause('r', idx); params.push(req.query.city); idx++; }

    const rows = (await query(`
      SELECT p.id as pdv_id, p.name as pdv_name, p.city,
        (SELECT STRING_AGG(DISTINCT mr.name, ', ' ORDER BY mr.name)
         FROM merch_rede_pdvs mrp
         JOIN merch_redes mr ON mr.id = mrp.rede_id
         WHERE mrp.pdv_id = p.id AND mr.organization_id = p.organization_id) as network,
        COUNT(DISTINCT r.id) as total_visits,
        COUNT(DISTINCT r.brand_id) as brands_served,
        COUNT(DISTINCT COALESCE(r.executor_id, r.promoter_id)) as promoters,
        COUNT(*) FILTER (WHERE ${BrandRule.status('r', bx)} = 'completed') as completed,
        AVG(EXTRACT(EPOCH FROM (r.checkout_at - r.checkin_at))/60) FILTER (WHERE r.checkin_at IS NOT NULL AND r.checkout_at IS NOT NULL) as avg_duration_min
      FROM merch_routes r
      JOIN pdvs p ON p.id = r.pdv_id
      WHERE r.organization_id = $1 ${filters}
      GROUP BY p.id, p.name, p.city
      ORDER BY total_visits DESC
      LIMIT 200
    `, params)).rows;

    // Enrich with product execution stats (rebuild filters per-row with fresh param indexes)
    for (const row of rows) {
      try {
        const p2 = [row.pdv_id, orgId];
        let i2 = 3;
        let f2 = '';
        if (date_from) { f2 += ` AND r2.visit_date >= $${i2}`; p2.push(date_from); i2++; }
        if (date_to) { f2 += ` AND r2.visit_date <= $${i2}`; p2.push(date_to); i2++; }
        let b2 = null;
        if (brand_id) { b2 = `$${i2}`; f2 += ` AND ${BrandRule.route('r2', b2)}`; p2.push(brand_id); i2++; }
        if (promoter_id) { f2 += ` AND COALESCE(r2.executor_id, r2.promoter_id) = $${i2}`; p2.push(promoter_id); i2++; }
        const fExec = f2 + andBrand(b2, BrandRule.item('rpe', b2));
        const stats = (await query(`
          SELECT
            (SELECT COUNT(*) FROM route_product_executions rpe JOIN merch_routes r2 ON r2.id = rpe.route_id WHERE r2.pdv_id = $1 AND r2.organization_id = $2 ${fExec}) as total,
            (SELECT COUNT(*) FROM route_product_executions rpe JOIN merch_routes r2 ON r2.id = rpe.route_id WHERE r2.pdv_id = $1 AND r2.organization_id = $2 AND rpe.status = 'completed' ${fExec}) as executed,
            (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM product_damages pd JOIN merch_routes r2 ON r2.id = pd.route_id WHERE r2.pdv_id = $1 AND r2.organization_id = $2 ${f2}${andBrand(b2, BrandRule.damage('pd', 'r2', b2))}) as damages,
            (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM product_ruptures pr JOIN merch_routes r2 ON r2.id = pr.route_id WHERE r2.pdv_id = $1 AND r2.organization_id = $2 ${f2}${andBrand(b2, BrandRule.product('pr', 'r2', b2))}) as stockouts
        `, p2)).rows[0];
        
        row.total_products = parseInt(stats?.total) || 0;
        row.executed_products = parseInt(stats?.executed) || 0;
        row.damages = parseInt(stats?.damages) || 0;
        row.stockouts = parseInt(stats?.stockouts) || 0;
      } catch (e) { 
        logError('pdv_report_enrich', e);
        row.total_products = 0; row.executed_products = 0; row.damages = 0; row.stockouts = 0; 
      }
      row.score = row.total_visits > 0 ? Math.round((parseInt(row.completed) / parseInt(row.total_visits)) * 100) : 0;
    }
    res.json(rows);
  } catch (err) { logError('merch-analytics.report.pdv', err); res.status(500).json({ error: 'Erro ao carregar relatório de PDV' }); }
});

// ===== Report by Brand =====
router.get('/report/brand', async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    if (!orgInfo?.organization_id) return res.status(403).json({ error: 'Sem organização' });
    const orgId = orgInfo.organization_id;
    let { date_from, date_to, brand_id } = req.query;
    if (orgInfo.brand_id) brand_id = orgInfo.brand_id;
    const params = [orgId];
    let idx = 2;
    let filters = '';
    if (date_from) { filters += ` AND r.visit_date >= $${idx}`; params.push(date_from); idx++; }
    if (date_to) { filters += ` AND r.visit_date <= $${idx}`; params.push(date_to); idx++; }
    if (brand_id) { filters += ` AND b.id = $${idx}`; params.push(brand_id); idx++; }
    if (req.query.city) { filters += cityClause('r', idx); params.push(req.query.city); idx++; }

    // Cada rota conta para cada marca que atende (rota multi-marca entra em todas)
    const rows = (await query(`
      SELECT b.id as brand_id, b.name as brand_name,
        COUNT(DISTINCT r.id) as total_routes,
        COUNT(DISTINCT r.pdv_id) as pdvs_served,
        COUNT(DISTINCT COALESCE(r.executor_id, r.promoter_id)) as promoters,
        COUNT(*) FILTER (WHERE ${BrandRule.status('r', 'b.id')} = 'completed') as completed
      FROM merch_routes r
      JOIN LATERAL (
        SELECT r.brand_id AS bid WHERE r.brand_id IS NOT NULL
        UNION
        SELECT rbm.brand_id FROM route_brands rbm WHERE rbm.route_id = r.id AND r.brand_id IS NULL
      ) rb_all ON TRUE
      JOIN merch_brands b ON b.id = rb_all.bid
      WHERE r.organization_id = $1 ${filters}
      GROUP BY b.id, b.name
      ORDER BY total_routes DESC
    `, params)).rows;

    for (const row of rows) {
      try {
        // Mesmo período e cidade do relatório; marca = $1
        const p2 = [row.brand_id, orgId];
        let f2 = '';
        if (date_from) { p2.push(date_from); f2 += ` AND r2.visit_date >= $${p2.length}`; }
        if (date_to) { p2.push(date_to); f2 += ` AND r2.visit_date <= $${p2.length}`; }
        if (req.query.city) { p2.push(req.query.city); f2 += cityClause('r2', p2.length); }
        f2 += ` AND ${BrandRule.route('r2', '$1')}`;
        const stats = (await query(`
          SELECT
            (SELECT COUNT(*) FROM route_product_executions rpe JOIN merch_routes r2 ON r2.id = rpe.route_id WHERE r2.organization_id = $2 ${f2} AND ${BrandRule.item('rpe', '$1')}) as total,
            (SELECT COUNT(*) FROM route_product_executions rpe JOIN merch_routes r2 ON r2.id = rpe.route_id WHERE r2.organization_id = $2 ${f2} AND ${BrandRule.item('rpe', '$1')} AND rpe.status = 'completed') as executed,
            (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM product_damages pd JOIN merch_routes r2 ON r2.id = pd.route_id WHERE r2.organization_id = $2 ${f2} AND ${BrandRule.damage('pd', 'r2', '$1')}) as damages,
            (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM product_ruptures pr JOIN merch_routes r2 ON r2.id = pr.route_id WHERE r2.organization_id = $2 ${f2} AND ${BrandRule.product('pr', 'r2', '$1')}) as stockouts
        `, p2)).rows[0];
        
        row.total_products = parseInt(stats?.total) || 0;
        row.executed_products = parseInt(stats?.executed) || 0;
        row.damages = parseInt(stats?.damages) || 0;
        row.stockouts = parseInt(stats?.stockouts) || 0;
      } catch (e) { 
        logError('brand_report_enrich', e);
        row.total_products = 0; row.executed_products = 0; row.damages = 0; row.stockouts = 0; 
      }
      row.score = parseInt(row.total_routes) > 0 ? Math.round((parseInt(row.completed) / parseInt(row.total_routes)) * 100) : 0;
    }
    res.json(rows);
  } catch (err) { logError('merch-analytics.report.brand', err); res.status(500).json({ error: 'Erro' }); }
});

// ===== Report by Promoter =====
router.get('/report/promoter', async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    if (!orgInfo?.organization_id) return res.status(403).json({ error: 'Sem organização' });
    if (await portalDenied(orgInfo, ["show_promoter_report"])) return res.status(403).json(DENIED);
    const orgId = orgInfo.organization_id;
    const { date_from, date_to, promoter_id } = req.query;
    const locked = withBrandLock(req.query, orgInfo);
    const params = [orgId];
    let idx = 2;
    let filters = '';
    if (date_from) { filters += ` AND r.visit_date >= $${idx}`; params.push(date_from); idx++; }
    if (date_to) { filters += ` AND r.visit_date <= $${idx}`; params.push(date_to); idx++; }
    if (promoter_id) { filters += ` AND COALESCE(r.executor_id, r.promoter_id) = $${idx}`; params.push(promoter_id); idx++; }
    // Portal da marca: só promotores com rotas da marca + só rotas da marca
    const brandId = locked.lockedBrandId || req.query.brand_id || null;
    let bx = null;
    if (brandId) { bx = `$${idx}`; filters += ` AND ${BrandRule.route('r', bx)}`; params.push(brandId); idx++; }
    if (req.query.city) { filters += cityClause('r', idx); params.push(req.query.city); idx++; }
    const st = BrandRule.status('r', bx);

    const rows = (await query(`
      SELECT e.id as promoter_id, e.full_name as promoter_name,
        COUNT(DISTINCT r.id) as total_routes,
        COUNT(*) FILTER (WHERE ${st} = 'completed') as completed_routes,
        COUNT(*) FILTER (WHERE ${st} IN ('scheduled','confirmed','pending')) as pending_routes,
        COUNT(DISTINCT r.brand_id) as brands_served,
        COUNT(DISTINCT r.pdv_id) as pdvs_visited,
        AVG(EXTRACT(EPOCH FROM (r.checkout_at - r.checkin_at))/60) FILTER (WHERE r.checkin_at IS NOT NULL AND r.checkout_at IS NOT NULL) as avg_visit_min
      FROM merch_routes r
      JOIN employees e ON e.id = COALESCE(r.executor_id, r.promoter_id)
      WHERE r.organization_id = $1 ${filters}
      GROUP BY e.id, e.full_name
      ORDER BY total_routes DESC
    `, params)).rows;

    for (const row of rows) {
      try {
        const enrichParams = [row.promoter_id, orgId];
        let enrichExtra = '';
        let eb = null;
        if (brandId) { enrichParams.push(brandId); eb = `$${enrichParams.length}`; enrichExtra = ` AND ${BrandRule.route('r2', eb)}`; }
        const stats = (await query(`
          SELECT
            (SELECT COUNT(*) FROM route_product_executions rpe JOIN merch_routes r2 ON r2.id = rpe.route_id WHERE COALESCE(r2.executor_id, r2.promoter_id) = $1 AND r2.organization_id = $2${enrichExtra}${andBrand(eb, BrandRule.item('rpe', eb))}) as executed,
            (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM product_damages pd JOIN merch_routes r2 ON r2.id = pd.route_id WHERE COALESCE(r2.executor_id, r2.promoter_id) = $1 AND r2.organization_id = $2${enrichExtra}${andBrand(eb, BrandRule.damage('pd', 'r2', eb))}) as damages,
            (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM product_ruptures pr JOIN merch_routes r2 ON r2.id = pr.route_id WHERE COALESCE(r2.executor_id, r2.promoter_id) = $1 AND r2.organization_id = $2${enrichExtra}${andBrand(eb, BrandRule.product('pr', 'r2', eb))}) as stockouts
        `, enrichParams)).rows[0];
        
        row.products_executed = parseInt(stats?.executed) || 0;
        row.damages = parseInt(stats?.damages) || 0;
        row.stockouts = parseInt(stats?.stockouts) || 0;
      } catch (e) { 
        logError('promoter_report_enrich', e);
        row.products_executed = 0; row.damages = 0; row.stockouts = 0; 
      }

      // Photos
      try {
        const phParams = [row.promoter_id, orgId];
        let phExtra = '';
        if (brandId) {
          phParams.push(brandId);
          const pb = `$${phParams.length}`;
          phExtra = ` AND ${BrandRule.route('r', pb)} AND ${BrandRule.item('rp', pb)}`;
        }
        const ph = (await query(`SELECT COUNT(*) as cnt FROM route_photos rp JOIN merch_routes r ON r.id = rp.route_id WHERE COALESCE(r.executor_id, r.promoter_id)=$1 AND r.organization_id=$2${phExtra}`, phParams)).rows[0];
        row.photos = parseInt(ph?.cnt) || 0;
      } catch { row.photos = 0; }

      row.score = parseInt(row.total_routes) > 0 ? Math.round((parseInt(row.completed_routes) / parseInt(row.total_routes)) * 100) : 0;
    }
    res.json(rows);
  } catch (err) { logError('merch-analytics.report.promoter', err); res.status(500).json({ error: 'Erro' }); }
});

// ===== Report by Product =====
router.get('/report/product', authenticate, async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    if (!orgInfo?.organization_id) return res.status(403).json({ error: 'Sem organização' });
    if (await portalDenied(orgInfo, ["show_product_report","show_damages","show_stockouts"])) return res.status(403).json(DENIED);
    const orgId = orgInfo.organization_id;
    const { product_id } = req.query;
    const groupPdv = ['1', 'true', 'yes'].includes(String(req.query.group_pdv || '').toLowerCase());

    const routeParams = [orgId];
    const { filters: routeFilters, brandRef: bx } = buildRouteFiltersFromQuery(withBrandLock(req.query, orgInfo), routeParams, 2);

    const productParams = [...routeParams];
    let productFilter = '';
    if (product_id) {
      productFilter = ` AND rpe.product_id = $${productParams.length + 1}`;
      productParams.push(product_id);
    }

    const rowKey = (productId, pdvId) => (groupPdv ? `${productId}|${pdvId || ''}` : String(productId));

    const rows = (await query(`
      SELECT p.id as product_id, p.name as product_name, p.sku, p.image_url as photo_url,
        ${groupPdv
          ? `b.name as brand_name, pv.id as pdv_id, pv.name as pdv_name,`
          : `COALESCE(STRING_AGG(DISTINCT b.name, ', ' ORDER BY b.name), '') as brand_name,
             COALESCE(STRING_AGG(DISTINCT pv.name, ', ' ORDER BY pv.name), '') as pdv_name,`}
        COUNT(DISTINCT r.pdv_id) as pdvs,
        COUNT(DISTINCT r.id) as routes,
        COUNT(*) FILTER (WHERE rpe.status='completed') as executed,
        COALESCE(SUM(rpe.qty_store),0) as stock_store,
        COALESCE(SUM(rpe.qty_stock),0) as stock_stock,
        COUNT(DISTINCT COALESCE(r.executor_id, r.promoter_id)) as promoters_count,
        COALESCE(STRING_AGG(DISTINCT e.full_name, ', ' ORDER BY e.full_name), '') as promoters
      FROM route_product_executions rpe
      JOIN merch_routes r ON r.id = rpe.route_id
      JOIN merch_products p ON p.id = rpe.product_id
      LEFT JOIN employees e ON e.id = COALESCE(r.executor_id, r.promoter_id)
      LEFT JOIN merch_brands b ON b.id = COALESCE(p.brand_id, r.brand_id)
      LEFT JOIN pdvs pv ON pv.id = r.pdv_id
      WHERE r.organization_id = $1 ${routeFilters}${andBrand(bx, BrandRule.item('rpe', bx))} ${productFilter}
      GROUP BY p.id, p.name, p.sku, p.image_url${groupPdv ? ', b.name, pv.id, pv.name' : ''}
      ORDER BY ${groupPdv ? 'pv.name ASC, p.name ASC' : 'routes DESC, p.name ASC'}
      LIMIT ${groupPdv ? 1000 : 200}
    `, productParams)).rows;

    rows.forEach((row) => {
      row.photo_url = row.photo_url || row.image_url || null;
      row.damages = 0;
      row.stockouts = 0;
      row.expiries = 0;
      row.next_expiry_date = null;
      row.next_expiry_qty_store = 0;
      row.next_expiry_qty_stock = 0;
      row.next_expiry_total = 0;
    });

    // Saldo (Loja + Estoque): a contagem de estoque do promotor fica em
    // stock_count_items, separada da execução da rota (rpe.qty_store/qty_stock).
    // Por PDV+produto vale a contagem mais recente do período; sem contagem,
    // fica o que foi lançado na execução da rota.
    try {
      const perPdv = new Map(); // product|pdv -> { store, stock }
      const rpeParams = [...productParams];
      const rpeRows = (await query(`
        SELECT rpe.product_id, r.pdv_id,
               COALESCE(SUM(rpe.qty_store),0) AS store, COALESCE(SUM(rpe.qty_stock),0) AS stock
        FROM route_product_executions rpe
        JOIN merch_routes r ON r.id = rpe.route_id
        WHERE r.organization_id = $1 ${routeFilters}${andBrand(bx, BrandRule.item('rpe', bx))} ${productFilter}
        GROUP BY rpe.product_id, r.pdv_id
      `, rpeParams)).rows;
      rpeRows.forEach((x) => perPdv.set(`${x.product_id}|${x.pdv_id || ''}`, { store: Number(x.store) || 0, stock: Number(x.stock) || 0 }));

      if (await tableExists('stock_count_items') && await tableExists('stock_count_executions')) {
        const scParams = [...routeParams];
        let scFilter = '';
        if (bx) scFilter += ` AND e.brand_id = ${bx}`;
        if (product_id) { scFilter += ` AND i.product_id = $${scParams.length + 1}`; scParams.push(product_id); }
        const counts = (await query(`
          SELECT DISTINCT ON (r.pdv_id, i.product_id)
                 i.product_id, r.pdv_id, i.final_store, i.final_stock, i.quantity
          FROM stock_count_items i
          JOIN stock_count_executions e ON e.id = i.execution_id
          JOIN merch_routes r ON r.id = e.route_id
          WHERE r.organization_id = $1 ${routeFilters}${scFilter}
            AND (i.final_store IS NOT NULL OR i.final_stock IS NOT NULL OR i.quantity IS NOT NULL)
          ORDER BY r.pdv_id, i.product_id, r.visit_date DESC, COALESCE(i.collected_at, i.updated_at) DESC NULLS LAST
        `, scParams)).rows;
        counts.forEach((c) => {
          const store = c.final_store != null ? Number(c.final_store) : null;
          const stock = c.final_stock != null ? Number(c.final_stock) : null;
          perPdv.set(`${c.product_id}|${c.pdv_id || ''}`, store == null && stock == null
            ? { store: Number(c.quantity) || 0, stock: 0 }
            : { store: store || 0, stock: stock || 0 });
        });

        // Produtos só contados (sem execução na rota) também aparecem
        const missing = [...new Set(counts
          .filter((c) => !byProductIdKey(c.product_id, c.pdv_id))
          .map((c) => c.product_id))];
        function byProductIdKey(pid, pdv) {
          return rows.some((row) => String(row.product_id) === String(pid) && (!groupPdv || String(row.pdv_id || '') === String(pdv || '')));
        }
        if (missing.length && rows.length < (groupPdv ? 1000 : 200)) {
          const info = (await query(`
            SELECT p.id as product_id, p.name as product_name, p.sku, p.image_url as photo_url, b.name as brand_name
            FROM merch_products p LEFT JOIN merch_brands b ON b.id = p.brand_id
            WHERE p.id = ANY($1::uuid[])`, [missing])).rows;
          const pdvNames = new Map((await query(
            `SELECT id, name FROM pdvs WHERE id = ANY($1::uuid[])`,
            [[...new Set(counts.map((c) => c.pdv_id).filter(Boolean))]]
          ).catch(() => ({ rows: [] }))).rows.map((x) => [String(x.id), x.name]));
          const infoById = new Map(info.map((x) => [String(x.product_id), x]));
          for (const c of counts) {
            if (byProductIdKey(c.product_id, c.pdv_id)) continue;
            const pi = infoById.get(String(c.product_id));
            if (!pi) continue;
            rows.push({
              ...pi,
              ...(groupPdv ? { pdv_id: c.pdv_id, pdv_name: pdvNames.get(String(c.pdv_id)) || null } : { pdv_name: pdvNames.get(String(c.pdv_id)) || '' }),
              pdvs: 1, routes: 0, executed: 0, promoters_count: 0, promoters: '',
              damages: 0, stockouts: 0, expiries: 0, next_expiry_date: null,
              next_expiry_qty_store: 0, next_expiry_qty_stock: 0, next_expiry_total: 0,
            });
          }
        }
      }

      const totals = new Map();
      for (const [key, v] of perPdv) {
        const [pid, pdv] = key.split('|');
        const k = rowKey(pid, pdv || null);
        const t = totals.get(k) || { store: 0, stock: 0 };
        t.store += v.store; t.stock += v.stock;
        totals.set(k, t);
      }
      rows.forEach((row) => {
        const t = totals.get(rowKey(row.product_id, row.pdv_id)) || { store: 0, stock: 0 };
        row.stock_store = t.store;
        row.stock_stock = t.stock;
        row.stock_total = t.store + t.stock;
      });
    } catch (error) {
      logInfo('merch-analytics.report.product.stock-count-fallback', { error: error.message });
      rows.forEach((row) => {
        row.stock_total = (Number(row.stock_store) || 0) + (Number(row.stock_stock) || 0);
      });
    }


    const extraSelect = groupPdv ? ', r.pdv_id' : '';
    const extraGroup = groupPdv ? ', r.pdv_id' : '';
    const byProductId = new Map(rows.map((row) => [rowKey(row.product_id, row.pdv_id), row]));

    if (rows.length > 0 && await tableExists('product_damages')) {
      try {
        const damageParams = [...routeParams];
        let damageFilter = '';
        if (product_id) {
          damageFilter = ` AND pd.product_id = $${damageParams.length + 1}`;
          damageParams.push(product_id);
        }

        const damageRows = (await query(`
          SELECT pd.product_id${extraSelect}, COALESCE(SUM(pd.qty_store + pd.qty_stock), 0) as damages
          FROM product_damages pd
          JOIN merch_routes r ON r.id = pd.route_id
          WHERE r.organization_id = $1 ${routeFilters}${andBrand(bx, BrandRule.damage('pd', 'r', bx))} ${damageFilter}
          GROUP BY pd.product_id${extraGroup}
        `, damageParams)).rows;

        damageRows.forEach((row) => {
          const product = byProductId.get(rowKey(row.product_id, row.pdv_id));
          if (product) product.damages = parseInt(row.damages, 10) || 0;
        });
      } catch (error) {
        logInfo('merch-analytics.report.product.damage-fallback', { error: error.message });
      }
    }

    if (rows.length > 0 && await tableExists('product_ruptures')) {
      try {
        const ruptureParams = [...routeParams];
        let ruptureFilter = '';
        if (product_id) {
          ruptureFilter = ` AND pr.product_id = $${ruptureParams.length + 1}`;
          ruptureParams.push(product_id);
        }

        const ruptureRows = (await query(`
          SELECT pr.product_id${extraSelect}, COALESCE(SUM(pr.qty_store + pr.qty_stock), 0) as stockouts
          FROM product_ruptures pr
          JOIN merch_routes r ON r.id = pr.route_id
          WHERE r.organization_id = $1 ${routeFilters}${andBrand(bx, BrandRule.product('pr', 'r', bx))} ${ruptureFilter}
          GROUP BY pr.product_id${extraGroup}
        `, ruptureParams)).rows;

        ruptureRows.forEach((row) => {
          const product = byProductId.get(rowKey(row.product_id, row.pdv_id));
          if (product) product.stockouts = parseInt(row.stockouts, 10) || 0;
        });
      } catch (error) {
        logInfo('merch-analytics.report.product.rupture-fallback', { error: error.message });
      }
    }

    if (rows.length > 0 && await tableExists('product_validity_entries')) {
      try {
        const expiryParams = [...routeParams];
        let expiryFilter = '';
        if (product_id) {
          expiryFilter = ` AND pve.product_id = $${expiryParams.length + 1}`;
          expiryParams.push(product_id);
        }

        const expiryRows = (await query(`
          SELECT pve.product_id${extraSelect}, COALESCE(SUM(pve.qty_store + pve.qty_stock), 0) as expiries
          FROM product_validity_entries pve
          JOIN merch_routes r ON r.id = pve.route_id
          WHERE r.organization_id = $1 ${routeFilters}${andBrand(bx, BrandRule.product('pve', 'r', bx))} ${expiryFilter}
          GROUP BY pve.product_id${extraGroup}
        `, expiryParams)).rows;

        expiryRows.forEach((row) => {
          const product = byProductId.get(rowKey(row.product_id, row.pdv_id));
          if (product) product.expiries = parseInt(row.expiries, 10) || 0;
        });
      } catch (error) {
        logInfo('merch-analytics.report.product.expiry-fallback', { error: error.message });
      }

      // Nearest expiry date per product (with quantities in that date)
      try {
        const nearParams = [...routeParams];
        let nearFilter = '';
        if (product_id) {
          nearFilter = ` AND pve.product_id = $${nearParams.length + 1}`;
          nearParams.push(product_id);
        }

        const nearRows = (await query(`
          SELECT DISTINCT ON (pve.product_id${extraSelect})
            pve.product_id${extraSelect},
            pve.expiry_date,
            SUM(pve.qty_store) OVER (PARTITION BY pve.product_id${extraSelect}, pve.expiry_date) as qty_store,
            SUM(pve.qty_stock) OVER (PARTITION BY pve.product_id${extraSelect}, pve.expiry_date) as qty_stock
          FROM product_validity_entries pve
          JOIN merch_routes r ON r.id = pve.route_id
          WHERE r.organization_id = $1 ${routeFilters}${andBrand(bx, BrandRule.product('pve', 'r', bx))} ${nearFilter}
            AND pve.expiry_date IS NOT NULL
          ORDER BY pve.product_id${extraSelect}, pve.expiry_date ASC
        `, nearParams)).rows;

        nearRows.forEach((row) => {
          const product = byProductId.get(rowKey(row.product_id, row.pdv_id));
          if (!product) return;
          product.next_expiry_date = row.expiry_date;
          product.next_expiry_qty_store = parseInt(row.qty_store, 10) || 0;
          product.next_expiry_qty_stock = parseInt(row.qty_stock, 10) || 0;
          product.next_expiry_total = product.next_expiry_qty_store + product.next_expiry_qty_stock;
        });
      } catch (error) {
        logInfo('merch-analytics.report.product.next-expiry-fallback', { error: error.message });
      }
    }

    res.json(rows);
  } catch (err) { logError('merch-analytics.report.product', err); res.status(500).json({ error: 'Erro' }); }
});


// ===== Report by Category =====
router.get('/report/category', authenticate, async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });
    if (await portalDenied(orgInfo, ["show_category_report"])) return res.status(403).json(DENIED);
    const { date_from, date_to } = req.query;
    const locked = withBrandLock(req.query, orgInfo);
    const params = [orgId];
    let idx = 2;
    let filters = '';
    if (date_from) { filters += ` AND r.visit_date >= $${idx}`; params.push(date_from); idx++; }
    if (date_to) { filters += ` AND r.visit_date <= $${idx}`; params.push(date_to); idx++; }
    // Marca: rota da marca (uma ou várias marcas) e só os itens dela
    const effectiveBrandId = locked.lockedBrandId || req.query.brand_id;
    let bx = null;
    if (effectiveBrandId) {
      bx = `$${idx}`; filters += ` AND ${BrandRule.route('r', bx)}`; params.push(effectiveBrandId); idx++;
    }
    if (req.query.city) { filters += cityClause('r', idx); params.push(req.query.city); idx++; }

    const subFilters = filters.replace(/\br\./g, 'r2.').replace(/\bp\./g, 'p2.');
    const rows = (await query(`
      SELECT c.id as category_id, c.name as category_name,
        COUNT(DISTINCT p.id) as total_products,
        COUNT(DISTINCT rpe.id) as total_executions,
        COUNT(*) FILTER (WHERE rpe.status='completed') as executed,
        (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM product_damages pd JOIN merch_routes r2 ON r2.id = pd.route_id JOIN merch_products p2 ON p2.id = pd.product_id WHERE p2.category_id = c.id AND r2.organization_id = $1 ${subFilters}${andBrand(bx, BrandRule.damage('pd', 'r2', bx))}) as damages,
        (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM product_ruptures pr JOIN merch_routes r2 ON r2.id = pr.route_id JOIN merch_products p2 ON p2.id = pr.product_id WHERE p2.category_id = c.id AND r2.organization_id = $1 ${subFilters}${andBrand(bx, BrandRule.product('pr', 'r2', bx))}) as stockouts,
        COALESCE(SUM(rpe.qty_store + rpe.qty_stock),0) as total_stock,
        (SELECT COUNT(*) FROM product_validity_entries pve JOIN merch_routes r2 ON r2.id = pve.route_id JOIN merch_products p2 ON p2.id = pve.product_id WHERE p2.category_id = c.id AND r2.organization_id = $1 ${subFilters}${andBrand(bx, BrandRule.product('pve', 'r2', bx))}) as expiries
      FROM route_product_executions rpe
      JOIN merch_routes r ON r.id = rpe.route_id
      JOIN merch_products p ON p.id = rpe.product_id
      LEFT JOIN merch_categories c ON c.id = p.category_id
      WHERE r.organization_id = $1 ${filters}${andBrand(bx, BrandRule.item('rpe', bx))}
      GROUP BY c.id, c.name
      ORDER BY total_executions DESC
    `, params)).rows;
    res.json(rows);
  } catch (err) { logError('merch-analytics.report.category', err); res.status(500).json({ error: 'Erro' }); }
});

// ===== Report: Stockouts / Ruptures Details =====

router.get('/report/stockouts', async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });
    if (await portalDenied(orgInfo, ["show_stockouts"])) return res.status(403).json(DENIED);
    
    const params = [orgId];
    const { filters, brandRef: bx } = buildRouteFiltersFromQuery(withBrandLock(req.query, orgInfo), params, 2);

    const rows = (await query(`
      SELECT 
        r.id as route_id,
        r.visit_date,
        p.name as pdv_name,
        p.city as pdv_city,
        e.full_name as promoter_name,
        b.name as brand_name,
        pr.name as product_name,
        pr.sku as product_sku,
        COALESCE(rup.qty_store, 0) + COALESCE(rup.qty_stock, 0) as qty,
        rup.reason as reason
      FROM product_ruptures rup
      JOIN merch_routes r ON r.id = rup.route_id
      JOIN pdvs p ON p.id = r.pdv_id
      JOIN employees e ON e.id = COALESCE(r.executor_id, r.promoter_id)
      JOIN merch_products pr ON pr.id = rup.product_id
      LEFT JOIN merch_brands b ON b.id = COALESCE(r.brand_id, pr.brand_id)
      WHERE r.organization_id = $1 ${filters}${andBrand(bx, BrandRule.product('rup', 'r', bx))}
      ORDER BY r.visit_date DESC, p.name ASC
      LIMIT 1000
    `, params)).rows;

    res.json(rows);
  } catch (err) {
    logError('merch-analytics.report.stockouts', err);
    res.status(500).json({ error: 'Erro ao gerar relatório de rupturas' });
  }
});

// ===== Ocorrências (avarias + rupturas), uma linha por registro: usado no Excel da aba Avarias/Rupturas =====
// A marca vem do registro (avaria) ou do produto (ruptura), porque rotas multi-marca têm brand_id nulo.
// No portal do cliente, respeita as permissões "Ver Avarias" e "Ver Rupturas" da marca.
router.get('/report/occurrences', async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });
    const brandId = orgInfo.brand_id || req.query.brand_id || null;

    let showDamages = true;
    let showStockouts = true;
    if (orgInfo.brand_id) {
      try {
        const fl = (await query('SELECT show_damages, show_stockouts FROM merch_brands WHERE id=$1 AND organization_id=$2', [orgInfo.brand_id, orgId])).rows[0];
        if (fl) { showDamages = fl.show_damages !== false; showStockouts = fl.show_stockouts !== false; }
      } catch { /* sem colunas -> libera */ }
    }

    const params = [orgId];
    const { filters, idx } = buildRouteFiltersFromQuery({ ...req.query, brand_id: undefined, lockedBrandId: undefined }, params, 2);
    let brandIdx = null;
    if (brandId) { params.push(brandId); brandIdx = idx; }

    const parts = [];
    if (showDamages) parts.push(`
      SELECT r.visit_date, p.name AS pdv_name, p.city AS pdv_city, b.name AS brand_name, e.full_name AS promoter_name,
             pr.name AS product_name, pr.sku, 'damage' AS type,
             COALESCE(d.qty_store, 0) AS qty_store, COALESCE(d.qty_stock, 0) AS qty_stock,
             COALESCE(d.qty_store, 0) + COALESCE(d.qty_stock, 0) AS total, d.reason, d.created_at
        FROM product_damages d
        JOIN merch_routes r ON r.id = d.route_id
        LEFT JOIN pdvs p ON p.id = r.pdv_id
        LEFT JOIN employees e ON e.id = COALESCE(r.executor_id, r.promoter_id)
        LEFT JOIN merch_products pr ON pr.id = d.product_id
        LEFT JOIN merch_brands b ON b.id = COALESCE(d.brand_id, pr.brand_id, r.brand_id)
       WHERE r.organization_id = $1 ${filters}
         ${brandIdx ? `AND COALESCE(d.brand_id, pr.brand_id, r.brand_id) = $${brandIdx}` : ''}`);
    if (showStockouts) parts.push(`
      SELECT r.visit_date, p.name AS pdv_name, p.city AS pdv_city, b.name AS brand_name, e.full_name AS promoter_name,
             pr.name AS product_name, pr.sku, 'stockout' AS type,
             COALESCE(rup.qty_store, 0) AS qty_store, COALESCE(rup.qty_stock, 0) AS qty_stock,
             COALESCE(rup.qty_store, 0) + COALESCE(rup.qty_stock, 0) AS total, rup.reason, rup.created_at
        FROM product_ruptures rup
        JOIN merch_routes r ON r.id = rup.route_id
        LEFT JOIN pdvs p ON p.id = r.pdv_id
        LEFT JOIN employees e ON e.id = COALESCE(r.executor_id, r.promoter_id)
        LEFT JOIN merch_products pr ON pr.id = rup.product_id
        LEFT JOIN merch_brands b ON b.id = COALESCE(pr.brand_id, r.brand_id)
       WHERE r.organization_id = $1 ${filters}
         ${brandIdx ? `AND COALESCE(pr.brand_id, r.brand_id) = $${brandIdx}` : ''}`);
    if (!parts.length) return res.json([]);

    const rows = (await query(`
      SELECT * FROM (${parts.join(' UNION ALL ')}) o
      ORDER BY o.visit_date DESC, o.pdv_name ASC NULLS LAST, o.product_name ASC NULLS LAST, o.created_at DESC
      LIMIT 5000
    `, params)).rows;
    res.json(rows.map(({ created_at, ...r }) => r));
  } catch (err) {
    logError('merch-analytics.report.occurrences', err);
    res.status(500).json({ error: 'Erro ao gerar relatório de avarias e rupturas' });
  }
});


// ===== Charts: Route completion over time =====
router.get('/charts/routes-timeline', authenticate, async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });
    const { date_from, date_to } = req.query;
    const locked = withBrandLock(req.query, orgInfo);
    const params = [orgId];
    let idx = 2;
    let filters = '';
    if (date_from) { filters += ` AND r.visit_date >= $${idx}`; params.push(date_from); idx++; }
    if (date_to) { filters += ` AND r.visit_date <= $${idx}`; params.push(date_to); idx++; }
    const tlBrand = locked.lockedBrandId || locked.brand_id || null;
    let bx = null;
    if (tlBrand) { bx = `$${idx}`; filters += ` AND ${BrandRule.route('r', bx)}`; params.push(tlBrand); idx++; }
    const st = BrandRule.status('r', bx);
    if (req.query.city) { filters += cityClause('r', idx); params.push(req.query.city); idx++; }

    const rows = (await query(`
      SELECT r.visit_date::text as date,
        COUNT(*) as total,
        COUNT(*) as scheduled,
        COUNT(*) FILTER (WHERE ${st}='completed') as completed,
        COUNT(*) FILTER (WHERE ${st}='in_progress') as partial,
        COUNT(*) FILTER (WHERE ${st} IN ('scheduled','confirmed','pending')) as pending
      FROM merch_routes r
      WHERE r.organization_id = $1 ${filters}
      GROUP BY r.visit_date ORDER BY r.visit_date
    `, params)).rows;
    res.json(rows);
  } catch (err) { logError('merch-analytics.charts.routes', err); res.status(500).json({ error: 'Erro' }); }
});

// ===== Alerts =====
router.get('/alerts', authenticate, async (req, res) => {
  try {
    await ensureTables();
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });
    const rows = (await query(
      'SELECT * FROM merchan_ai_alerts WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 50', [orgId]
    )).rows;
    res.json(rows);
  } catch (err) { logError('merch-analytics.alerts', err); res.status(500).json({ error: 'Erro' }); }
});

router.get('/inactivity/config', authenticate, async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });

    const config = await getInactivityConfig(orgId);
    res.json(config);
  } catch (err) {
    logError('merch-analytics.inactivity-config.get', err);
    res.status(500).json({ error: 'Erro ao carregar configuração de inatividade' });
  }
});

router.put('/inactivity/config', authenticate, async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });

    const payload = {
      enabled: req.body?.enabled !== false,
      threshold_minutes: Math.min(720, Math.max(1, normalizePositiveInt(req.body?.threshold_minutes, 20))),
    };

    await ensureOrganizationSettingsTable();
    await query(
      `INSERT INTO organization_settings (organization_id, setting_key, config, updated_at)
       VALUES ($1, 'merch_inactivity_config', $2, NOW())
       ON CONFLICT (organization_id, setting_key) DO UPDATE
       SET config = $2, updated_at = NOW()`,
      [orgId, JSON.stringify(payload)]
    );

    res.json({ success: true, config: payload });
  } catch (err) {
    logError('merch-analytics.inactivity-config.put', err);
    res.status(500).json({ error: 'Erro ao salvar configuração de inatividade' });
  }
});

router.get('/inactivity/report', authenticate, async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });
    if (orgInfo.brand_id) return res.status(403).json(DENIED);

    let { brand_id } = req.query;
    if (orgInfo.brand_id) brand_id = orgInfo.brand_id;

    const config = await getInactivityConfig(orgId);
    const params = [orgId];
    const { filters } = buildRouteFiltersFromQuery({ ...req.query, brand_id }, params, 2);

    const rows = (await query(`
      WITH active_routes AS (
        SELECT
          r.id AS route_id,
          r.visit_date,
          r.status,
          r.checkin_at,
          r.checkout_at,
          r.completed_at,
          COALESCE(r.executor_id, r.promoter_id) AS promoter_id,
          r.pdv_id,
          r.brand_id,
          COALESCE(p.name, '') AS pdv_name,
          COALESCE(p.city, '') AS pdv_city,
          COALESCE(p.state, '') AS pdv_state,
          COALESCE(e.full_name, '') AS promoter_name,
          COALESCE(NULLIF(b.name, ''), (SELECT string_agg(bm.name, ', ' ORDER BY bm.name) FROM route_brands rbn JOIN merch_brands bm ON bm.id = rbn.brand_id WHERE rbn.route_id = r.id), '') AS brand_name
        FROM merch_routes r
        LEFT JOIN pdvs p ON p.id = r.pdv_id
        LEFT JOIN employees e ON e.id = COALESCE(r.executor_id, r.promoter_id)
        LEFT JOIN merch_brands b ON b.id = r.brand_id
        WHERE r.organization_id = $1
          AND r.checkin_at IS NOT NULL
          AND r.checkout_at IS NULL
          AND r.completed_at IS NULL
          AND r.status = 'in_progress'
          ${filters}
      )
      SELECT
        ar.*,
        last_photo.last_photo_at,
        ROUND(EXTRACT(EPOCH FROM (NOW() - COALESCE(last_photo.last_photo_at, ar.checkin_at))) / 60.0)::int AS inactivity_minutes,
        ROUND(EXTRACT(EPOCH FROM (NOW() - ar.checkin_at)) / 60.0)::int AS minutes_since_checkin
      FROM active_routes ar
      LEFT JOIN LATERAL (
        SELECT MAX(COALESCE(rp.captured_at, rp.created_at)) AS last_photo_at
        FROM route_photos rp
        WHERE rp.route_id = ar.route_id
          AND rp.photo_url IS NOT NULL
          AND rp.photo_url NOT LIKE 'blob:%'
          AND rp.photo_url NOT LIKE 'local-file:%'
          AND COALESCE(rp.captured_at, rp.created_at) >= ar.checkin_at
      ) last_photo ON TRUE
      ORDER BY inactivity_minutes DESC, ar.checkin_at ASC
    `, params)).rows;

    const threshold = config.threshold_minutes;
    const normalizedRows = rows.map((row) => {
      const inactivityMinutes = parseInt(row.inactivity_minutes, 10) || 0;
      const minutesSinceCheckin = parseInt(row.minutes_since_checkin, 10) || 0;
      const isAlert = config.enabled && inactivityMinutes >= threshold;
      const severity = !config.enabled
        ? 'disabled'
        : inactivityMinutes >= threshold * 2
          ? 'critical'
          : inactivityMinutes >= threshold
            ? 'high'
            : 'normal';

      return {
        ...row,
        inactivity_minutes: inactivityMinutes,
        minutes_since_checkin: minutesSinceCheckin,
        is_alert: isAlert,
        severity,
        has_photo_after_checkin: Boolean(row.last_photo_at),
      };
    });

    const alertRows = normalizedRows.filter((row) => row.is_alert);
    const summary = {
      monitored_routes: normalizedRows.length,
      alert_routes: alertRows.length,
      threshold_minutes: threshold,
      enabled: config.enabled,
      max_inactivity_minutes: normalizedRows.length ? Math.max(...normalizedRows.map((row) => row.inactivity_minutes || 0)) : 0,
      avg_inactivity_minutes: normalizedRows.length
        ? Math.round(normalizedRows.reduce((sum, row) => sum + (row.inactivity_minutes || 0), 0) / normalizedRows.length)
        : 0,
    };

    res.json({ summary, rows: normalizedRows, config });
  } catch (err) {
    logError('merch-analytics.inactivity-report', err);
    res.status(500).json({ error: 'Erro ao gerar relatório de inatividade' });
  }
});

// ===== Analytical Report (same content as PDF) =====
router.get('/analytical', async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });
    if (await portalDenied(orgInfo, ["show_analytics"])) return res.status(403).json(DENIED);

    const params = [orgId];
    const { filters, brandRef: bx } = buildRouteFiltersFromQuery(withBrandLock(req.query, orgInfo), params, 2);
    // Situação da rota para a marca filtrada (multi-marca: a parte da marca)
    const st = BrandRule.status('r', bx);

    // Summary
    const summaryQ = `
      SELECT
        COUNT(*)::int AS scheduled,
        COUNT(*) FILTER (WHERE ${st}='completed')::int AS completed,
        COUNT(*) FILTER (
          WHERE ${st} IN ('cancelled','justified','no_show','skipped')
             OR (${st} NOT IN ('completed','in_progress') AND r.visit_date < CURRENT_DATE)
        )::int AS not_done,
        COUNT(*) FILTER (WHERE ${st}='in_progress')::int AS in_progress,
        COUNT(*) FILTER (
          WHERE ${st} NOT IN ('completed','cancelled','justified','no_show','skipped')
            AND r.visit_date >= CURRENT_DATE
        )::int AS upcoming
      FROM merch_routes r
      WHERE r.organization_id=$1 ${filters}
    `;
    const summaryRow = (await query(summaryQ, params)).rows[0] || {};
    const scheduled = summaryRow.scheduled || 0;
    const completed = summaryRow.completed || 0;
    const summary = {
      scheduled,
      completed,
      not_done: summaryRow.not_done || 0,
      in_progress: summaryRow.in_progress || 0,
      upcoming: summaryRow.upcoming || 0,
      completion_pct: scheduled > 0 ? Math.round((completed / scheduled) * 100) : 0,
    };

    // Progresso: em rota multi-marca, o da marca filtrada
    const progressExpr = bx
      ? `COALESCE(CASE WHEN r.brand_id IS NULL THEN (SELECT rbp.progress_pct FROM route_brands rbp WHERE rbp.route_id = r.id AND rbp.brand_id = ${bx} LIMIT 1) END, r.progress_pct, 0)`
      : `COALESCE(r.progress_pct,0)`;

    // Detail rows — one per route, grouped by PDV
    const baseSelect = (itemsExpr, brandExpr) => `
      SELECT
        r.id,
        to_char(r.visit_date, 'YYYY-MM-DD') AS visit_date,
        ${st} AS status, ${progressExpr} AS progress_pct,
        COALESCE(p.id::text, '') AS pdv_id,
        COALESCE(p.name, '') AS pdv_name,
        COALESCE(p.city, '') AS pdv_city,
        COALESCE(p.state, '') AS pdv_state,
        COALESCE(e.full_name, '') AS promoter_name,
        ${brandExpr} AS brand_name,
        ${itemsExpr.scheduled} AS items_scheduled,
        ${itemsExpr.executed} AS items_executed
      FROM merch_routes r
      LEFT JOIN pdvs p ON p.id = r.pdv_id
      LEFT JOIN employees e ON e.id = COALESCE(r.executor_id, r.promoter_id)
      LEFT JOIN merch_brands b ON b.id = r.brand_id
      WHERE r.organization_id=$1 ${filters}
      ORDER BY p.name NULLS LAST, r.visit_date
    `;
    // Com marca filtrada, a linha mostra só essa marca e os itens dela
    const brandWithMulti = bx
      ? `COALESCE(NULLIF(b.name,''), (SELECT b2.name FROM merch_brands b2 WHERE b2.id = ${bx}), '')`
      : `COALESCE(NULLIF(b.name,''), (SELECT string_agg(b2.name, ', ' ORDER BY b2.name) FROM route_brands rb JOIN merch_brands b2 ON b2.id = rb.brand_id WHERE rb.route_id = r.id), '')`;
    const brandSimple = `COALESCE(b.name, '')`;
    const execBrand = andBrand(bx, BrandRule.item('rpe', bx));
    const withExec = {
      scheduled: `(SELECT COUNT(*)::int FROM route_product_executions rpe WHERE rpe.route_id=r.id${execBrand})`,
      executed: `(SELECT COUNT(*)::int FROM route_product_executions rpe WHERE rpe.route_id=r.id AND rpe.checked=true${execBrand})`,
    };
    const noExec = { scheduled: '0', executed: '0' };
    const fallbacks = [
      baseSelect(withExec, brandWithMulti),
      baseSelect(withExec, brandSimple),
      baseSelect(noExec, brandWithMulti),
      baseSelect(noExec, brandSimple),
    ];

    let rows = [];
    for (const q of fallbacks) {
      try { rows = (await query(q, params)).rows; break; }
      catch (e) { /* fallback */ }
    }

    res.json({ summary, rows });
  } catch (err) {
    logError('merch-analytics.analytical', err);
    res.status(500).json({ error: 'Erro ao gerar relatório analítico' });
  }
});

// ===== Ranking: Top PDVs by issues =====
router.get('/ranking/issues', authenticate, async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });
    const params = [orgId];
    const { filters, brandRef: bx } = buildRouteFiltersFromQuery(withBrandLock(req.query, orgInfo), params, 2);

    const rows = (await query(`
      WITH filtered_pdvs AS (
        SELECT DISTINCT r.pdv_id
        FROM merch_routes r
        WHERE r.organization_id = $1 ${filters}
      )
      SELECT p.id as pdv_id, p.name as pdv_name
      FROM filtered_pdvs fp
      JOIN pdvs p ON p.id = fp.pdv_id
      ORDER BY p.name ASC
      LIMIT 200
    `, params)).rows.map((row) => ({ ...row, damages: 0, stockouts: 0, total_issues: 0 }));

    const byPdvId = new Map(rows.map((row) => [row.pdv_id, row]));

    if (rows.length > 0 && await tableExists('product_damages')) {
      try {
        const damageRows = (await query(`
          SELECT r.pdv_id, COALESCE(SUM(pd.qty_store + pd.qty_stock), 0) as damages
          FROM product_damages pd
          JOIN merch_routes r ON r.id = pd.route_id
          WHERE r.organization_id = $1 ${filters}${andBrand(bx, BrandRule.damage('pd', 'r', bx))}
          GROUP BY r.pdv_id
        `, params)).rows;

        damageRows.forEach((row) => {
          const pdv = byPdvId.get(row.pdv_id);
          if (pdv) pdv.damages = parseInt(row.damages, 10) || 0;
        });
      } catch (error) {
        logInfo('merch-analytics.ranking.damage-fallback', { error: error.message });
      }
    }

    if (rows.length > 0 && await tableExists('product_ruptures')) {
      try {
        const ruptureRows = (await query(`
          SELECT r.pdv_id, COALESCE(SUM(pr.qty_store + pr.qty_stock), 0) as stockouts
          FROM product_ruptures pr
          JOIN merch_routes r ON r.id = pr.route_id
          WHERE r.organization_id = $1 ${filters}${andBrand(bx, BrandRule.product('pr', 'r', bx))}
          GROUP BY r.pdv_id
        `, params)).rows;

        ruptureRows.forEach((row) => {
          const pdv = byPdvId.get(row.pdv_id);
          if (pdv) pdv.stockouts = parseInt(row.stockouts, 10) || 0;
        });
      } catch (error) {
        logInfo('merch-analytics.ranking.rupture-fallback', { error: error.message });
      }
    }

    const rankedRows = rows
      .map((row) => ({
        ...row,
        total_issues: (parseInt(row.damages, 10) || 0) + (parseInt(row.stockouts, 10) || 0),
      }))
      .filter((row) => row.total_issues > 0)
      .sort((a, b) => b.total_issues - a.total_issues || a.pdv_name.localeCompare(b.pdv_name))
      .slice(0, 20);

    res.json(rankedRows);
  } catch (err) { logError('merch-analytics.ranking', err); res.status(500).json({ error: 'Erro' }); }
});

// ===== Brand Record (Prontuário) =====
router.get('/brand-record/:brandId', async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    const orgId = orgInfo?.organization_id;
    if (!orgId) return res.status(403).json({ error: 'Sem organização' });
    const { brandId } = req.params;
    const { date_from, date_to } = req.query;

    const params = [orgId, brandId];
    let idx = 3;
    let dateFilter = '';
    if (date_from) { dateFilter += ` AND r.visit_date >= $${idx}`; params.push(date_from); idx++; }
    if (date_to) { dateFilter += ` AND r.visit_date <= $${idx}`; params.push(date_to); idx++; }

    // 1. Brand Info
    const brand = (await query('SELECT id, name FROM merch_brands WHERE id=$1 AND organization_id=$2', [brandId, orgId])).rows[0];
    if (!brand) return res.status(404).json({ error: 'Marca não encontrada' });

    // 2. Summary & KPIs
    const summary = (await query(`
      SELECT 
        COUNT(DISTINCT r.id) as total_routes,
        COUNT(DISTINCT r.pdv_id) as pdvs_served,
        COUNT(DISTINCT COALESCE(r.executor_id, r.promoter_id)) as promoters,
        COUNT(*) FILTER (WHERE ${BrandRule.status('r', '$2')} = 'completed') as completed_routes
      FROM merch_routes r WHERE r.organization_id = $1 AND ${BrandRule.route('r', '$2')} ${dateFilter}
    `, params)).rows[0];

    // 3. Recent/Current Routes
    const routes = (await query(`
      SELECT r.id, r.visit_date, ${BrandRule.status('r', '$2')} AS status, r.scheduled_time,
             p.name as pdv_name, p.city as pdv_city,
             e.full_name as promoter_name,
             (SELECT COUNT(*) FROM route_product_executions rpe WHERE rpe.route_id = r.id AND ${BrandRule.item('rpe', '$2')}) as total_products,
             (SELECT COUNT(*) FROM route_product_executions rpe WHERE rpe.route_id = r.id AND rpe.status = 'completed' AND ${BrandRule.item('rpe', '$2')}) as completed_products
      FROM merch_routes r
      JOIN pdvs p ON p.id = r.pdv_id
      JOIN employees e ON e.id = COALESCE(r.executor_id, r.promoter_id)
      WHERE r.organization_id = $1 AND ${BrandRule.route('r', '$2')} ${dateFilter}
      ORDER BY r.visit_date DESC, r.scheduled_time DESC
      LIMIT 50
    `, params)).rows;

    // 4. PDVs List with Details
    const pdvs = (await query(`
      SELECT p.id, p.name, p.city, p.address, p.latitude, p.longitude,
             COUNT(DISTINCT r.id) as visit_count,
             MAX(r.visit_date) as last_visit,
             (SELECT COUNT(*) FROM merch_products mp WHERE mp.brand_id = $2) as product_count
      FROM pdvs p
      JOIN merch_routes r ON r.pdv_id = p.id
      WHERE r.organization_id = $1 AND ${BrandRule.route('r', '$2')} ${dateFilter}
      GROUP BY p.id, p.name, p.city, p.address, p.latitude, p.longitude
      ORDER BY p.name ASC
    `, params)).rows;

    // 5. Audited Products Execution Data
    const auditedProducts = (await query(`
      SELECT mp.id, mp.name, mp.sku,
             COUNT(rpe.id) as executions,
             COUNT(*) FILTER (WHERE rpe.status = 'completed') as completed,
             (SELECT COALESCE(SUM(qty_store + qty_stock), 0) FROM route_product_executions rpe2 WHERE rpe2.product_id = mp.id AND rpe2.route_id IN (SELECT id FROM merch_routes r2 WHERE ${BrandRule.route('r2', '$2')} AND r2.organization_id = $1 ${dateFilter.replace(/r\./g, 'r2.')})) as total_stock,
             (SELECT COUNT(*) FROM product_ruptures pr JOIN merch_routes r2 ON r2.id = pr.route_id WHERE pr.product_id = mp.id AND ${BrandRule.route('r2', '$2')} AND r2.organization_id = $1 ${dateFilter.replace(/r\./g, 'r2.')}) as total_ruptures,
             (SELECT COUNT(*) FROM product_damages pd JOIN merch_routes r2 ON r2.id = pd.route_id WHERE pd.product_id = mp.id AND ${BrandRule.route('r2', '$2')} AND r2.organization_id = $1 ${dateFilter.replace(/r\./g, 'r2.')}) as total_damages
      FROM merch_products mp
      LEFT JOIN route_product_executions rpe ON rpe.product_id = mp.id
      LEFT JOIN merch_routes r ON r.id = rpe.route_id
      WHERE mp.brand_id = $2 AND r.organization_id = $1 ${dateFilter}
      GROUP BY mp.id, mp.name, mp.sku
      ORDER BY mp.name ASC
    `, params)).rows;

    // 6. Detailed Ruptures
    const stockouts = (await query(`
      SELECT pr.id, pr.qty_store, pr.qty_stock, pr.reason, pr.observation, pr.photo_url, pr.created_at as report_date,
             p.name as pdv_name, mp.name as product_name, mp.sku as product_sku,
             e.full_name as promoter_name
      FROM product_ruptures pr
      JOIN merch_routes r ON r.id = pr.route_id
      JOIN pdvs p ON p.id = r.pdv_id
      JOIN merch_products mp ON mp.id = pr.product_id
      JOIN employees e ON e.id = pr.recorded_by
      WHERE r.organization_id = $1 AND ${BrandRule.route('r', '$2')} AND ${BrandRule.product('pr', 'r', '$2')} ${dateFilter}
      ORDER BY pr.created_at DESC
    `, params)).rows;

    // 7. Detailed Damages
    const damages = (await query(`
      SELECT pd.id, pd.qty_store, pd.qty_stock, pd.reason, pd.description, pd.photo_url, pd.created_at as report_date,
             p.name as pdv_name, mp.name as product_name, mp.sku as product_sku,
             e.full_name as promoter_name
      FROM product_damages pd
      JOIN merch_routes r ON r.id = pd.route_id
      JOIN pdvs p ON p.id = r.pdv_id
      JOIN merch_products mp ON mp.id = pd.product_id
      JOIN employees e ON e.id = pd.promoter_id
      WHERE r.organization_id = $1 AND ${BrandRule.route('r', '$2')} AND ${BrandRule.damage('pd', 'r', '$2')} ${dateFilter}
      ORDER BY pd.created_at DESC
    `, params)).rows;

    // 8. Scheduled Future Routes
    const scheduledRoutes = (await query(`
      SELECT r.id, r.visit_date, r.status, r.scheduled_time,
             p.name as pdv_name, e.full_name as promoter_name
      FROM merch_routes r
      JOIN pdvs p ON p.id = r.pdv_id
      JOIN employees e ON e.id = COALESCE(r.executor_id, r.promoter_id)
      WHERE r.organization_id = $1 AND ${BrandRule.route('r', '$2')} AND r.visit_date > CURRENT_DATE
      ORDER BY r.visit_date ASC
      LIMIT 20
    `, [orgId, brandId])).rows;

    res.json({
      brand,
      summary,
      routes,
      pdvs,
      auditedProducts,
      stockouts,
      damages,
      scheduledRoutes
    });
  } catch (err) { 
    logError('merch-analytics.brand-record', err); 
    res.status(500).json({ error: 'Erro ao carregar prontuário da marca' }); 
  }
});

// ============================================================
// AI Chat — perguntas em linguagem natural sobre os relatórios
// ============================================================
async function gatherAiContext(orgId, filters = {}) {
  const { date_from, date_to, brand_id, pdv_id, promoter_id } = filters;
  const params = [orgId];
  let idx = 2;
  let extra = '';
  if (date_from) { extra += ` AND r.visit_date >= $${idx++}`; params.push(date_from); }
  if (date_to) { extra += ` AND r.visit_date <= $${idx++}`; params.push(date_to); }
  if (brand_id) { extra += ` AND ${BrandRule.route('r', `$${idx++}`)}`; params.push(brand_id); }
  if (pdv_id) { extra += ` AND r.pdv_id = $${idx++}`; params.push(pdv_id); }
  if (promoter_id) { extra += ` AND COALESCE(r.executor_id, r.promoter_id) = $${idx++}`; params.push(promoter_id); }

  const kpi = (await query(`
    SELECT
      COUNT(*)::int AS total_routes,
      COUNT(*) FILTER (WHERE r.status='completed')::int AS completed,
      COUNT(*) FILTER (WHERE r.status='in_progress')::int AS partial,
      COUNT(*) FILTER (WHERE r.status IN ('scheduled','confirmed','pending'))::int AS pending,
      COUNT(DISTINCT r.brand_id)::int AS brands_served,
      COUNT(DISTINCT r.pdv_id)::int AS pdvs_served,
      COUNT(DISTINCT COALESCE(r.executor_id, r.promoter_id))::int AS active_promoters
    FROM merch_routes r WHERE r.organization_id=$1 ${extra}
  `, params)).rows[0] || {};

  const topBrands = (await query(`
    SELECT COALESCE(b.name,'—') AS brand,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE r.status='completed')::int AS completed
    FROM merch_routes r
    LEFT JOIN merch_brands b ON b.id=r.brand_id
    WHERE r.organization_id=$1 ${extra}
    GROUP BY b.name ORDER BY total DESC LIMIT 10
  `, params)).rows;

  const topPdvs = (await query(`
    SELECT COALESCE(p.name,'—') AS pdv, COALESCE(p.city,'') AS city,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE r.status='completed')::int AS completed
    FROM merch_routes r
    LEFT JOIN pdvs p ON p.id=r.pdv_id
    WHERE r.organization_id=$1 ${extra}
    GROUP BY p.name, p.city ORDER BY total DESC LIMIT 15
  `, params)).rows;

  const topPromoters = (await query(`
    SELECT COALESCE(e.full_name,'—') AS promoter,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE r.status='completed')::int AS completed
    FROM merch_routes r
    LEFT JOIN employees e ON e.id=COALESCE(r.executor_id, r.promoter_id)
    WHERE r.organization_id=$1 ${extra}
    GROUP BY e.full_name ORDER BY completed DESC LIMIT 10
  `, params)).rows;

  let issues = { damages: 0, stockouts: 0 };
  try {
    const r = (await query(`
      SELECT
        (SELECT COALESCE(SUM(qty_store+qty_stock),0)::int FROM product_damages pd JOIN merch_routes r2 ON r2.id=pd.route_id WHERE r2.organization_id=$1 ${extra.replace(/r\./g,'r2.')}) AS damages,
        (SELECT COALESCE(SUM(qty_store+qty_stock),0)::int FROM product_ruptures pr JOIN merch_routes r2 ON r2.id=pr.route_id WHERE r2.organization_id=$1 ${extra.replace(/r\./g,'r2.')}) AS stockouts
    `, params)).rows[0];
    issues = r || issues;
  } catch {}

  return { filters, kpi, topBrands, topPdvs, topPromoters, issues };
}

router.post('/ai-chat', async (req, res) => {
  try {
    const orgInfo = await getOrgInfo(req.userId);
    if (!orgInfo?.organization_id) return res.status(403).json({ error: 'Sem organização' });
    const orgId = orgInfo.organization_id;

    const { messages = [], filters = {} } = req.body || {};
    const apiKey = process.env.LOVABLE_API_KEY;
    if (!apiKey) return res.status(500).json({ error: 'LOVABLE_API_KEY não configurada' });

    const context = await gatherAiContext(orgId, filters);

    const system = `Você é um analista de merchandising da Ayratech. Responda em português (pt-BR), de forma clara, objetiva e com números.
Use SOMENTE os dados do CONTEXTO abaixo (JSON) para responder. Se a informação não estiver disponível, diga que não há dados suficientes no período/filtros atuais.
Formate com listas e destaques em Markdown quando fizer sentido. Sempre cite números e percentuais quando aplicável.

CONTEXTO (JSON):
${JSON.stringify(context).slice(0, 12000)}`;

    const chatMessages = [
      { role: 'system', content: system },
      ...messages.filter(m => m && m.role && m.content).map(m => ({ role: m.role, content: String(m.content).slice(0, 4000) })),
    ];

    const r = await fetch('https://ai.gateway.lovable.dev/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'google/gemini-3-flash-preview',
        messages: chatMessages,
      }),
    });

    if (!r.ok) {
      const txt = await r.text();
      if (r.status === 429) return res.status(429).json({ error: 'Limite temporário de IA atingido. Tente novamente em instantes.' });
      if (r.status === 402) return res.status(402).json({ error: 'Créditos de IA esgotados. Adicione créditos em Configurações.' });
      logError('merch-analytics.ai_chat_gateway', new Error(txt.slice(0, 500)));
      return res.status(500).json({ error: 'Falha na IA', detail: txt.slice(0, 300) });
    }

    const data = await r.json();
    const reply = data?.choices?.[0]?.message?.content || 'Sem resposta.';
    res.json({ reply, context_summary: { ...context.kpi, damages: context.issues.damages, stockouts: context.issues.stockouts } });
  } catch (err) {
    logError('merch-analytics.ai_chat', err);
    res.status(500).json({ error: 'Erro na análise IA' });
  }
});

export default router;
