// Plano do dia: o promotor escolhe as lojas da carteira, na ordem em que vai
// visitar. O plano não cria rota: ela continua nascendo no check-in, então loja
// planejada e não visitada não vira "rota não realizada".
//
// Cada gravação traz a lista inteira. Assim o plano montado sem internet pode ser
// enviado depois, ou duas vezes, sem duplicar nada.
import { query } from '../db.js';
import { logError, logWarn } from '../logger.js';
import { resolveOfflineInstant, saoPauloDateStr } from './offline-instant.js';
import { routeExecutor } from './route-executor.js';
import { managedBy } from './employee-managers.js';
import { ensurePortfolioSchema, isUuid, readSingleBrandConfig } from './pdv-portfolio.js';

const MAX_ITEMS = 100;
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !Number.isNaN(Date.parse(v));

export async function readDayPlan(employeeId, date) {
  const row = (await query(
    `SELECT items, saved_at FROM promoter_day_plans WHERE employee_id=$1 AND plan_date=$2::date`, [employeeId, date])).rows[0];
  return row ? { date, items: row.items || [], saved_at: new Date(row.saved_at).toISOString() } : null;
}

/** Quem mais colocou cada loja no plano do dia: Map pdv_id -> nomes. */
export async function plannedByOthers(orgId, date, employeeId) {
  const r = await query(
    `SELECT i.pdv_id, e.full_name AS name
       FROM promoter_day_plans d JOIN employees e ON e.id = d.employee_id
       CROSS JOIN LATERAL jsonb_to_recordset(d.items) AS i(pdv_id uuid, skip jsonb)
      WHERE d.organization_id=$1 AND d.plan_date=$2::date AND d.employee_id <> $3 AND COALESCE(jsonb_typeof(i.skip),'null') = 'null'
      ORDER BY e.full_name`, [orgId, date, employeeId]);
  const out = new Map();
  for (const x of r.rows) out.set(x.pdv_id, [...(out.get(x.pdv_id) || []), x.name]);
  return out;
}

export async function saveDayPlan(req, res) {
  const fail = (status, error_code, message) => res.status(status).json({ error: message, message, error_code });
  try {
    const employeeId = req.employeeId;
    const date = req.body?.date;
    const raw = req.body?.items;
    if (!isDate(date) || !Array.isArray(raw) || raw.length > MAX_ITEMS) return fail(400, 'INVALID_PLAN', 'Plano inválido.');
    const offlineAt = resolveOfflineInstant(req.body?.offline_at);
    const today = saoPauloDateStr();
    // Outro dia só entra se foi montado naquele dia, sem internet.
    if (date !== today && !(offlineAt && saoPauloDateStr(offlineAt) === date)) return fail(409, 'PLAN_DATE', 'O plano é só do dia de hoje. Atualize a tela.');
    const me = (await query(`SELECT organization_id, full_name FROM employees WHERE id=$1`, [employeeId])).rows[0];
    const config = await readSingleBrandConfig(me?.organization_id);
    if (!config.brand_id || (!config.enabled && !offlineAt)) return fail(403, 'PLAN_DISABLED', 'O plano do dia não está ativo nesta empresa.');
    await ensurePortfolioSchema();

    const savedAt = offlineAt || new Date();
    const items = new Map();
    for (const x of raw) {
      if (!isUuid(x?.pdv_id) || items.has(x.pdv_id)) continue;
      const reason = String(x.skip?.reason || '').trim().slice(0, 200);
      items.set(x.pdv_id, {
        pdv_id: x.pdv_id,
        skip: reason ? {
          reason, note: String(x.skip.note || '').trim().slice(0, 500) || null,
          at: (resolveOfflineInstant(x.skip.at) || savedAt).toISOString(),
        } : null,
      });
    }
    const pdvs = new Map((await query(`SELECT id, name FROM pdvs WHERE organization_id=$1 AND id = ANY($2::uuid[])`,
      [me.organization_id, [...items.keys()]])).rows.map((p) => [p.id, p.name]));
    const list = [...items.values()].filter((x) => pdvs.has(x.pdv_id));

    const before = await readDayPlan(employeeId, date);
    // Um plano antigo que ficou na fila não apaga o mais novo. `base_saved_at` é
    // o plano que o aparelho editou: se ainda é o gravado, o relógio não importa.
    const saved = await query(
      `INSERT INTO promoter_day_plans (employee_id, plan_date, organization_id, items, saved_at) VALUES ($1,$2::date,$3,$4::jsonb,$5)
       ON CONFLICT (employee_id, plan_date) DO UPDATE SET items=EXCLUDED.items, saved_at=EXCLUDED.saved_at
         WHERE promoter_day_plans.saved_at <= EXCLUDED.saved_at OR promoter_day_plans.saved_at = $6::timestamptz
       RETURNING employee_id`,
      [employeeId, date, me.organization_id, JSON.stringify(list), savedAt, resolveOfflineInstant(req.body?.base_saved_at)]);

    if (saved.rows.length) {
      const known = new Set((before?.items || []).filter((x) => x.skip).map((x) => `${x.pdv_id}|${x.skip.reason}`));
      for (const x of list.filter((i) => i.skip && !known.has(`${i.pdv_id}|${i.skip.reason}`))) {
        // Avisa os supervisores; o aviso nunca desfaz o plano.
        await query(
          `INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type)
           SELECT $1::uuid, s.id, 'Loja fora do plano de hoje', $3, 'alert' FROM employees me JOIN employees s
               ON s.id = me.direct_manager_id OR s.id = me.supervisor_id OR s.id = ANY(COALESCE(me.extra_manager_ids, '{}'::uuid[]))
            WHERE me.id=$2 AND s.id <> me.id`,
          [me.organization_id, employeeId, `${me.full_name} não vai a ${pdvs.get(x.pdv_id)}: ${x.skip.reason}${x.skip.note ? ` (${x.skip.note})` : ''}`])
          .catch((e) => logWarn('day_plan.notify', { error: e?.message }));
      }
    }
    res.json(await readDayPlan(employeeId, date));
  } catch (e) {
    logError('promotor.day_plan', e);
    res.status(500).json({ error: 'Erro ao salvar o plano do dia' });
  }
}

const RANK = { in_progress: 0, completed: 1, postponed: 2, scheduled: 3, confirmed: 3, changed: 3, not_done: 4 };

/** O dia de cada promotor: o que planejou, o que faz agora, o que falta. Com supervisorId, só a equipe dele. */
export async function dayPanel(orgId, { date, supervisorId = null } = {}) {
  const config = await readSingleBrandConfig(orgId);
  if (!config.enabled) return { enabled: false };
  await ensurePortfolioSchema();
  const today = saoPauloDateStr();
  const day = isDate(date) ? date : today;
  const [plans, routes, linked, team] = await Promise.all([
    query(`SELECT d.employee_id, d.items, d.saved_at, e.full_name AS name FROM promoter_day_plans d JOIN employees e ON e.id = d.employee_id
            WHERE d.organization_id=$1 AND d.plan_date=$2::date`, [orgId, day]),
    query(`SELECT r.id, r.pdv_id, r.status, r.checkin_at, r.completed_at, r.postponed_at, r.postponed_reason, r.postponed_note,
                  COALESCE(r.self_started,false) AS self_started, e.id AS employee_id, e.full_name AS name
             FROM merch_routes r JOIN employees e ON e.id = ${routeExecutor('r')}
            WHERE r.organization_id=$1 AND r.visit_date=$2::date
              AND r.status IN ('scheduled','confirmed','changed','in_progress','completed','not_done','postponed')
            ORDER BY r.checkin_at NULLS LAST, r.scheduled_time NULLS LAST`, [orgId, day]),
    query(`SELECT DISTINCT e.id AS employee_id, e.full_name AS name FROM promoter_pdv_portfolio pp JOIN employees e ON e.id = pp.employee_id
            WHERE pp.organization_id=$1 AND e.status='ativo'`, [orgId]),
    supervisorId ? query(`SELECT id FROM employees WHERE organization_id=$2 AND ${managedBy('', '$1')}`, [supervisorId, orgId]) : null,
  ]);
  const mine = team && new Set(team.rows.map((e) => e.id));
  const people = new Map();
  for (const x of [...linked.rows, ...plans.rows, ...routes.rows]) {
    if (!mine || mine.has(x.employee_id)) people.set(x.employee_id, { id: x.employee_id, name: x.name });
  }
  const pdvIds = [...new Set([...plans.rows.flatMap((p) => p.items.map((i) => i.pdv_id)), ...routes.rows.map((r) => r.pdv_id)])];
  const pdvs = new Map((await query(`SELECT id, name, address, city, latitude, longitude FROM pdvs WHERE id = ANY($1::uuid[])`, [pdvIds])).rows.map((p) => [p.id, p]));

  const promoters = [...people.values()].map((person) => {
    const plan = plans.rows.find((p) => p.employee_id === person.id);
    const own = routes.rows.filter((r) => r.employee_id === person.id);
    const best = (pdvId) => own.filter((r) => r.pdv_id === pdvId).sort((a, b) => RANK[a.status] - RANK[b.status])[0] || null;
    const waiting = day < today ? 'not_done' : 'planned';
    const stop = (pdvId, route, extra) => {
      const { id, ...pdv } = pdvs.get(pdvId);
      return { pdv_id: id, ...pdv, route_id: route?.id || null, checkin_at: route?.checkin_at || null, completed_at: route?.completed_at || null, reason: null, note: null, ...extra };
    };
    const items = [];
    for (const i of plan?.items || []) {
      if (!pdvs.has(i.pdv_id)) continue;
      const r = best(i.pdv_id);
      const started = r && ['in_progress', 'completed'].includes(r.status);
      // Adiada e recolocada no plano depois: volta a valer como planejada.
      const postponed = r?.status === 'postponed' && new Date(r.postponed_at) > new Date(plan.saved_at);
      items.push(stop(i.pdv_id, r, {
        origin: 'plan',
        status: started ? r.status : i.skip ? 'pending' : postponed ? 'pending' : r?.status === 'not_done' ? 'not_done' : waiting,
        reason: started ? null : i.skip?.reason || (postponed ? r.postponed_reason : null),
        note: started ? null : i.skip?.note || (postponed ? r.postponed_note : null),
      }));
    }
    for (const pdvId of new Set(own.map((r) => r.pdv_id))) {
      if (!pdvs.has(pdvId) || items.some((x) => x.pdv_id === pdvId)) continue;
      const r = best(pdvId);
      items.push(stop(pdvId, r, {
        origin: r.self_started ? 'extra' : 'office',
        status: ['in_progress', 'completed', 'not_done'].includes(r.status) ? r.status : r.status === 'postponed' ? 'pending' : waiting,
        reason: r.status === 'postponed' ? r.postponed_reason : null, note: r.status === 'postponed' ? r.postponed_note : null,
      }));
    }
    const count = (s) => items.filter((x) => x.status === s).length;
    return {
      ...person, planned_at: plan?.saved_at || null, items,
      done: count('completed'), in_progress: count('in_progress'), left: count('planned'), pending: count('pending'), not_done: count('not_done'),
    };
  });
  return { enabled: true, today, date: day, promoters: promoters.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')) };
}
