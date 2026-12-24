// Operação de marca única: cada promotor tem uma carteira de PDVs e escolhe a
// loja do dia. A rota nasce no check-in, com a marca do tenant e o mix da loja,
// para o resto do sistema continuar trabalhando sobre rotas.
//
// Tudo depende da opção do tenant (organization_settings.single_brand_config),
// desligada por padrão: as agências não mudam em nada.
import { query, pool } from '../db.js';
import { logError, logWarn } from '../logger.js';
import { once } from './once.js';
import { resolveOfflineInstant, saoPauloDateStr } from './offline-instant.js';
import { canWorkRoute } from './route-executor.js';
import { pendingPostponed, postponedInfo } from './route-postpone.js';
import { plannedByOthers, readDayPlan } from './day-plan.js';

const SETTING_KEY = 'single_brand_config';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID.test(v);

export const ensurePortfolioSchema = once(async () => {
  await query(`CREATE TABLE IF NOT EXISTS promoter_pdv_portfolio (
    organization_id UUID NOT NULL,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    pdv_id UUID NOT NULL REFERENCES pdvs(id) ON DELETE CASCADE,
    created_by UUID,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (employee_id, pdv_id)
  )`);
  await query(`CREATE INDEX IF NOT EXISTS idx_portfolio_org ON promoter_pdv_portfolio(organization_id, pdv_id)`);
  await query(`ALTER TABLE pdvs ADD COLUMN IF NOT EXISTS visits_per_week SMALLINT`);
  await query(`ALTER TABLE merch_routes ADD COLUMN IF NOT EXISTS self_started BOOLEAN DEFAULT false`);
  await query(`ALTER TABLE merch_routes ADD COLUMN IF NOT EXISTS postponed_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS postponed_reason TEXT,
    ADD COLUMN IF NOT EXISTS postponed_note TEXT, ADD COLUMN IF NOT EXISTS postponed_by UUID`);
  await query(`CREATE INDEX IF NOT EXISTS idx_merch_routes_postponed ON merch_routes(organization_id, pdv_id) WHERE status='postponed'`);
  await query(`CREATE TABLE IF NOT EXISTS promoter_day_plans (
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    plan_date DATE NOT NULL,
    organization_id UUID NOT NULL,
    items JSONB NOT NULL DEFAULT '[]',
    saved_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (employee_id, plan_date)
  )`);
  await query(`CREATE INDEX IF NOT EXISTS idx_day_plans_org ON promoter_day_plans(organization_id, plan_date)`);
});

export async function readSingleBrandConfig(orgId) {
  const off = { enabled: false, brand_id: null };
  if (!orgId) return off;
  try {
    const r = await query(`SELECT config FROM organization_settings WHERE organization_id=$1 AND setting_key=$2`, [orgId, SETTING_KEY]);
    const c = r.rows[0]?.config || {};
    return { enabled: c.enabled === true && !!c.brand_id, brand_id: c.brand_id || null };
  } catch (e) {
    if (e?.code !== '42P01') logWarn('single_brand.read_failed', { error: e?.message });
    return off;
  }
}

export async function saveSingleBrandConfig(orgId, config) {
  await query(`CREATE TABLE IF NOT EXISTS organization_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL, setting_key TEXT NOT NULL,
    config JSONB DEFAULT '{}', updated_at TIMESTAMPTZ DEFAULT NOW(), UNIQUE(organization_id, setting_key))`);
  await query(
    `INSERT INTO organization_settings (organization_id, setting_key, config) VALUES ($1,$2,$3::jsonb)
     ON CONFLICT (organization_id, setting_key) DO UPDATE SET config = EXCLUDED.config, updated_at = NOW()`,
    [orgId, SETTING_KEY, JSON.stringify(config)]);
}

/** Tem loja na carteira? Libera o ponto de quem ainda não abriu rota no dia. */
export async function hasPortfolio(orgId, employeeId) {
  try {
    if (!(await readSingleBrandConfig(orgId)).enabled) return false;
    await ensurePortfolioSchema();
    return (await query(`SELECT 1 FROM promoter_pdv_portfolio WHERE employee_id=$1 LIMIT 1`, [employeeId])).rows.length > 0;
  } catch (e) {
    logWarn('portfolio.has_failed', { error: e?.message });
    return false;
  }
}

/** Segunda-feira da semana de `date` ('YYYY-MM-DD'). */
export function weekStartOf(date) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/**
 * Dias com visita concluída na semana, por PDV. A visita conta para a loja, não
 * para cada promotor: dois juntos no mesmo dia são uma visita.
 */
export async function weeklyVisits(orgId, weekStart, pdvIds = null) {
  const r = await query(
    `SELECT pdv_id, COUNT(DISTINCT visit_date)::int AS done, BOOL_OR(visit_date = $4::date) AS today FROM merch_routes
      WHERE organization_id=$1 AND status='completed' AND visit_date >= $2::date AND visit_date < $2::date + 7
        AND ($3::uuid[] IS NULL OR pdv_id = ANY($3::uuid[]))
      GROUP BY pdv_id`,
    [orgId, weekStart, pdvIds, saoPauloDateStr()]);
  return new Map(r.rows.map((x) => [x.pdv_id, x]));
}

const activeChecklist = async (orgId, brandId, q = query) => (await q(
  `SELECT * FROM brand_checklists WHERE organization_id=$1 AND brand_id=$2 AND active=true ORDER BY created_at DESC LIMIT 1`,
  [orgId, brandId])).rows[0] || null;

/** Tudo que o app precisa para escolher a loja e abrir a rota sem internet. */
export async function myPdvs(employeeId) {
  const orgId = (await query(`SELECT organization_id FROM employees WHERE id=$1`, [employeeId])).rows[0]?.organization_id;
  const config = await readSingleBrandConfig(orgId);
  if (!config.enabled) return { enabled: false };
  await ensurePortfolioSchema();
  const today = saoPauloDateStr();
  const weekStart = weekStartOf(today);
  const pending = await pendingPostponed(orgId);
  // Loja adiada por ele aparece mesmo fora da carteira: é por ali que se retoma.
  const mine = [...pending].filter(([, x]) => x.promoter_ids.includes(employeeId)).map(([id]) => id);
  const pdvs = (await query(
    `SELECT p.id, p.name, p.client_name, p.address, p.neighborhood, p.city, p.state, p.zip_code, p.type, p.latitude, p.longitude, p.radius_meters, p.geofence_polygon,
            COALESCE(p.visits_per_week, 0)::int AS visits_per_week
       FROM pdvs p
      WHERE p.organization_id=$2 AND p.active IS NOT FALSE
        AND (p.id = ANY($3::uuid[]) OR EXISTS (SELECT 1 FROM promoter_pdv_portfolio pp WHERE pp.pdv_id=p.id AND pp.employee_id=$1))
      ORDER BY p.name`,
    [employeeId, orgId, mine])).rows;
  const ids = pdvs.map((p) => p.id);
  const [visits, mix, others, brand, checklist, plan, planned] = await Promise.all([
    weeklyVisits(orgId, weekStart, ids),
    query(
      `SELECT pbp.pdv_id, pr.id AS product_id, pr.category_id, pr.name AS product_name, pr.sku, pr.barcode, pr.image_url,
              pc.name AS category_name, ps.name AS subcategory_name
         FROM merch_pdv_brand_products pbp JOIN merch_products pr ON pr.id = pbp.product_id
         LEFT JOIN merch_categories pc ON pc.id = pr.category_id
         LEFT JOIN merch_subcategories ps ON ps.id = pr.subcategory_id
        WHERE pbp.pdv_id = ANY($1::uuid[]) AND pbp.brand_id=$2 AND pbp.active=true
        ORDER BY pc.name, ps.name, pr.name`, [ids, config.brand_id]),
    query(
      `SELECT DISTINCT ON (r.pdv_id) r.pdv_id, r.status, e.full_name AS name
         FROM merch_routes r JOIN employees e ON e.id = COALESCE(r.executor_id, r.promoter_id)
        WHERE r.organization_id=$1 AND r.visit_date=$2 AND r.pdv_id = ANY($3::uuid[])
          AND r.status IN ('in_progress','completed') AND e.id <> $4
        ORDER BY r.pdv_id, (r.status='in_progress') DESC, r.checkin_at DESC`, [orgId, today, ids, employeeId]),
    query(`SELECT id, name, logo_url FROM merch_brands WHERE id=$1`, [config.brand_id]),
    activeChecklist(orgId, config.brand_id),
    readDayPlan(employeeId, today),
    plannedByOthers(orgId, today, employeeId),
  ]);
  // Cada produto vai uma vez só; as lojas guardam apenas os ids do mix.
  const products = {};
  const mixOf = new Map();
  for (const { pdv_id, ...p } of mix.rows) {
    products[p.product_id] = p;
    mixOf.set(pdv_id, [...(mixOf.get(pdv_id) || []), p.product_id]);
  }
  const c = checklist || {};
  return {
    enabled: true, today, week_start: weekStart, organization_id: orgId, plan,
    brand: brand.rows[0] || { id: config.brand_id, name: null, logo_url: null },
    // Mesmos padrões do detalhe da rota quando o checklist não define o campo.
    checklist: {
      checklist_id: c.id || null, checklist_name: c.name || null,
      checklist_type: c.checklist_type ?? 'standard',
      require_checkin_photo: c.require_checkin_photo ?? true,
      require_checkout_photo: c.require_checkout_photo ?? false,
      require_stock_count: c.require_stock_count ?? false,
      require_validity_check: c.require_validity_check ?? false,
      require_extra_point: c.require_extra_point ?? false,
      require_category_photos: c.require_category_photos ?? true,
      min_category_photos_before: c.min_category_photos_before ?? 1,
      min_category_photos_after: c.min_category_photos_after ?? 1,
      category_photo_mode: c.category_photo_mode ?? 'both',
    },
    products,
    pdvs: pdvs.map((p) => ({
      ...p, done_this_week: visits.get(p.id)?.done || 0, done_today: visits.get(p.id)?.today === true, product_ids: mixOf.get(p.id) || [],
      teammate: others.rows.find((o) => o.pdv_id === p.id) || null, postponed: postponedInfo(pending.get(p.id)), planned_by: planned.get(p.id) || [],
    })),
  };
}

/** Cria a rota da loja escolhida com os ids que o aparelho já está usando. */
async function createChosenRoute({ routeId, employeeId, chosen, offlineAt }) {
  const fail = (status, error_code, message) => ({ status, body: { error: message, message, error_code } });
  const orgId = (await query(`SELECT organization_id FROM employees WHERE id=$1`, [employeeId])).rows[0]?.organization_id;
  const pdv = (await query(`SELECT id, active FROM pdvs WHERE id=$1 AND organization_id=$2`, [chosen.pdv_id, orgId])).rows[0];
  if (!orgId || !pdv) return fail(404, 'PDV_NOT_FOUND', 'Loja não encontrada.');
  const config = await readSingleBrandConfig(orgId);
  if (!config.brand_id) return fail(403, 'SELF_START_DISABLED', 'A escolha de loja não está ativa. Fale com o supervisor.');
  const date = saoPauloDateStr(offlineAt || new Date());
  const postponed = (await pendingPostponed(orgId, [pdv.id])).get(pdv.id);
  // Trabalho já feito sem internet entra mesmo que a carteira ou a opção tenham
  // mudado depois. Com internet, vale a situação de agora.
  if (!offlineAt) {
    if (!config.enabled) return fail(403, 'SELF_START_DISABLED', 'A escolha de loja não está ativa. Fale com o supervisor.');
    const linked = await query(`SELECT 1 FROM promoter_pdv_portfolio WHERE employee_id=$1 AND pdv_id=$2`, [employeeId, pdv.id]);
    if ((!linked.rows.length && !postponed?.promoter_ids.includes(employeeId)) || pdv.active === false) return fail(403, 'PDV_NOT_IN_PORTFOLIO', 'Esta loja não está mais na sua carteira.');
    const same = (await query(
      `SELECT status FROM merch_routes r WHERE r.pdv_id=$1 AND r.visit_date=$2 AND ${canWorkRoute('r', '$3')}
         AND r.status IN ('scheduled','confirmed','in_progress','completed')
         AND COALESCE(r.executor_id, $3::uuid) = $3::uuid LIMIT 1`, [pdv.id, date, employeeId])).rows[0];
    if (same) {
      return fail(409, 'ROUTE_EXISTS', same.status === 'completed'
        ? 'Você já atendeu esta loja hoje.' : 'Já existe uma rota sua hoje nesta loja. Atualize a tela e abra por ela.');
    }
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const q = (sql, params) => client.query(sql, params);
    const checklist = await activeChecklist(orgId, config.brand_id, q);
    const created = await q(
      `INSERT INTO merch_routes (id, organization_id, promoter_id, pdv_id, brand_id, checklist_id, visit_date,
         estimated_duration_min, priority, visit_type, status, self_started, supervisor_id, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,60,'normal','regular','scheduled',true,$8,$9) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [routeId, orgId, employeeId, pdv.id, config.brand_id, checklist?.id || null, date, postponed?.supervisor_id || null, postponed?.notes || null]);
    if (created.rows.length) {
      const ids = (Array.isArray(chosen.executions) ? chosen.executions : []).filter((e) => isUuid(e?.id) && isUuid(e?.product_id));
      // Os itens que o aparelho já mostra ficam com o id dele; o restante é o mix atual.
      await q(
        `INSERT INTO route_product_executions (id, route_id, product_id, category_id)
         SELECT DISTINCT ON (x.product_id) x.id, $1::uuid, p.id, p.category_id
           FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, product_id uuid)
           JOIN merch_products p ON p.id = x.product_id
          WHERE p.organization_id = $3 AND NOT EXISTS (SELECT 1 FROM route_product_executions e WHERE e.id = x.id)
          ORDER BY x.product_id`, [routeId, JSON.stringify(ids), orgId]);
      await q(
        `INSERT INTO route_product_executions (route_id, product_id, category_id)
         SELECT $1::uuid, p.id, p.category_id FROM merch_pdv_brand_products m JOIN merch_products p ON p.id = m.product_id
          WHERE m.pdv_id=$2 AND m.brand_id=$3 AND m.active=true
            AND NOT EXISTS (SELECT 1 FROM route_product_executions e WHERE e.route_id=$1::uuid AND e.product_id = p.id)`,
        [routeId, pdv.id, config.brand_id]);
    }
    await client.query('COMMIT');
    return null;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
}

/** Check-in recusado: a rota criada só para ele não pode ficar aberta. */
async function dropUnstartedRoute(routeId) {
  const r = await query(`DELETE FROM merch_routes WHERE id=$1 AND self_started=true AND checkin_at IS NULL RETURNING id`, [routeId]);
  if (r.rows.length) await query(`DELETE FROM route_product_executions WHERE route_id=$1`, [routeId]);
}

/** Voltou no mesmo dia a uma loja adiada: a visita fechada no adiamento reabre. */
async function reopenVisit(visitId, routeId) {
  await query(
    `UPDATE pdv_visits v SET checkout_at=NULL, status='active', updated_at=NOW()
      WHERE v.id=$1 AND v.checkout_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM merch_routes r WHERE r.id=$2 AND r.checkin_at >= v.checkout_at)
        AND NOT EXISTS (SELECT 1 FROM pdv_visit_routes l JOIN merch_routes o ON o.id=l.route_id
                         WHERE l.visit_id=v.id AND o.id <> $2 AND o.status <> 'postponed')`, [visitId, routeId]);
}

/**
 * Antes do check-in: se o app mandou `chosen_pdv`, cria a rota escolhida. Vai
 * junto com o check-in (e não numa chamada própria) para a fila offline manter a
 * ordem atual e para desistir antes da foto não deixar rota vazia.
 */
export async function startChosenPdv(req, res, next) {
  const chosen = req.body?.chosen_pdv;
  if (!chosen) return next();
  const routeId = req.params.id;
  try {
    if (!isUuid(routeId) || !isUuid(chosen.pdv_id)) return res.status(400).json({ error: 'Loja inválida' });
    await ensurePortfolioSchema();
    const exists = await query(`SELECT 1 FROM merch_routes WHERE id=$1`, [routeId]);
    if (!exists.rows.length) {
      const refused = await createChosenRoute({ routeId, employeeId: req.employeeId, chosen, offlineAt: resolveOfflineInstant(req.body.offline_at) });
      if (refused) return res.status(refused.status).json(refused.body);
    }
    const send = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode < 400) {
        if (!body?.visit_id) return send(body);
        reopenVisit(body.visit_id, routeId).catch((e) => logWarn('portfolio.reopen_visit', { error: e?.message })).finally(() => send(body));
        return res;
      }
      dropUnstartedRoute(routeId).catch((e) => logError('portfolio.drop_unstarted', e)).finally(() => send(body));
      return res;
    };
    next();
  } catch (e) {
    logError('portfolio.start', e);
    res.status(500).json({ error: 'Erro ao abrir a loja escolhida' });
  }
}
