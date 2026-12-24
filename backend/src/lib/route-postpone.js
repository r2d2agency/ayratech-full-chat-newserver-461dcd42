// Adiar uma rota ("caminhão não descarregou") e acompanhar a semana das lojas.
//
// A rota adiada fica no dia em que foi adiada, com o motivo. A loja continua
// pendente, sem data, até alguém fazer um check-in nela depois disso; nenhuma
// ligação entre as rotas é gravada, então dois promotores sem internet podem
// retomar a mesma loja sem perder trabalho.
import { query } from '../db.js';
import { logError, logWarn } from '../logger.js';
import { resolveOfflineInstant, saoPauloDateStr } from './offline-instant.js';
import { canWorkRoute, routeExecutor } from './route-executor.js';
import { managedBy } from './employee-managers.js';
import { ensurePortfolioSchema, isUuid, readSingleBrandConfig, weekStartOf } from './pdv-portfolio.js';

/** Lojas pendentes: rota adiada, ou tirada do plano com motivo, e ainda não retomada. Map pdv_id -> resumo. */
export async function pendingPostponed(orgId, pdvIds = null) {
  const r = await query(
    `SELECT r.pdv_id, r.promoter_id, r.supervisor_id, r.notes, r.postponed_reason AS reason, r.postponed_note AS note,
            TO_CHAR(r.postponed_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS date, e.full_name AS by_name, r.postponed_at AS at
       FROM merch_routes r LEFT JOIN employees e ON e.id = r.postponed_by
      WHERE r.organization_id=$1 AND r.status='postponed' AND ($2::uuid[] IS NULL OR r.pdv_id = ANY($2::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM merch_routes n
              WHERE n.organization_id = r.organization_id AND n.pdv_id = r.pdv_id
                AND n.status IN ('in_progress','completed') AND n.checkin_at > r.postponed_at)
     UNION ALL
     SELECT i.pdv_id, NULL, NULL, NULL, i.skip->>'reason', i.skip->>'note', TO_CHAR(d.plan_date, 'YYYY-MM-DD'), e.full_name, (i.skip->>'at')::timestamptz
       FROM promoter_day_plans d JOIN employees e ON e.id = d.employee_id
       CROSS JOIN LATERAL jsonb_to_recordset(d.items) AS i(pdv_id uuid, skip jsonb)
      WHERE d.organization_id=$1 AND jsonb_typeof(i.skip) = 'object' AND ($2::uuid[] IS NULL OR i.pdv_id = ANY($2::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM merch_routes n
              WHERE n.organization_id = d.organization_id AND n.pdv_id = i.pdv_id AND n.status IN ('in_progress','completed')
                AND (n.checkin_at > (i.skip->>'at')::timestamptz OR n.visit_date = d.plan_date))
      ORDER BY at`, [orgId, pdvIds]);
  const byPdv = new Map();
  for (const row of r.rows) {
    const prev = byPdv.get(row.pdv_id);
    byPdv.set(row.pdv_id, {
      since: prev?.since || row.date, count: (prev?.count || 0) + 1, date: row.date, reason: row.reason, note: row.note, by: row.by_name,
      // Loja só tirada do plano não dá acesso a quem saiu da carteira.
      promoter_ids: [...(prev?.promoter_ids || []), ...(row.promoter_id ? [row.promoter_id] : [])],
      supervisor_id: row.supervisor_id || prev?.supervisor_id || null, notes: row.notes || prev?.notes || null,
    });
  }
  return byPdv;
}

/** O que as telas mostram de uma loja adiada. */
export const postponedInfo = (p) => (p ? { since: p.since, count: p.count, date: p.date, reason: p.reason, note: p.note, by: p.by } : null);

/** O escritório deu nova data a uma rota adiada: ela volta a ser uma rota comum. */
export async function reactivateIfRescheduled(route, newDate) {
  if (route?.status !== 'postponed' || !newDate) return;
  await query(
    `UPDATE merch_routes SET status='scheduled', checkin_at=NULL, checkin_photo_url=NULL, executor_id=NULL, updated_at=NOW()
      WHERE id=$1 AND status='postponed' AND visit_date <> $2::date`, [route.id, String(newDate).slice(0, 10)]);
}

export async function postponeRoute(req, res) {
  const fail = (status, error_code, message) => res.status(status).json({ error: message, message, error_code });
  try {
    const reason = String(req.body?.reason || '').trim().slice(0, 200);
    const note = String(req.body?.note || '').trim().slice(0, 500) || null;
    if (!isUuid(req.params.id)) return fail(400, 'INVALID_ROUTE', 'Rota inválida.');
    if (!reason) return fail(400, 'REASON_REQUIRED', 'Informe o motivo.');
    await ensurePortfolioSchema();
    const route = (await query(
      `SELECT r.*, p.name AS pdv_name, TO_CHAR(r.visit_date,'YYYY-MM-DD') AS day FROM merch_routes r LEFT JOIN pdvs p ON p.id = r.pdv_id
        WHERE r.id=$1 AND ${canWorkRoute('r', '$2')}`, [req.params.id, req.employeeId])).rows[0];
    if (!route) return fail(404, 'ROUTE_NOT_FOUND', 'Rota não encontrada.');
    if (route.status === 'postponed') return res.json({ ok: true, already: true });
    const offlineAt = resolveOfflineInstant(req.body?.offline_at);
    const config = await readSingleBrandConfig(route.organization_id);
    if (!config.brand_id || (!config.enabled && !offlineAt)) return fail(403, 'POSTPONE_DISABLED', 'Adiar rota não está ativo nesta empresa.');
    if (!['scheduled', 'confirmed', 'changed', 'in_progress'].includes(route.status)) return fail(409, 'ROUTE_CLOSED', 'Esta rota já foi encerrada.');
    if (route.day > saoPauloDateStr()) return fail(409, 'ROUTE_FUTURE', 'Esta rota ainda não chegou ao dia.');
    if (route.checkin_at && (route.executor_id || route.promoter_id) !== req.employeeId) return fail(409, 'ROUTE_OF_TEAMMATE', 'Esta rota foi aberta por um colega.');
    const done = await query(`SELECT 1 FROM route_product_executions WHERE route_id=$1 AND status='completed' LIMIT 1`, [route.id]);
    if (done.rows.length) return fail(409, 'ROUTE_HAS_WORK', 'Esta rota já tem produtos feitos. Conclua a rota em vez de adiar.');

    const updated = await query(
      `UPDATE merch_routes SET status='postponed', postponed_at=COALESCE($2::timestamptz, NOW()), postponed_reason=$3, postponed_note=$4,
              postponed_by=$5, updated_at=NOW()
        WHERE id=$1 AND status IN ('scheduled','confirmed','changed','in_progress') RETURNING id`,
      [route.id, offlineAt, reason, note, req.employeeId]);
    if (!updated.rows.length) return fail(409, 'ROUTE_CLOSED', 'Esta rota já foi encerrada.');

    // O promotor saiu da loja: fecha a visita, se ela era só desta rota.
    if (route.checkin_at) {
      await query(
        `UPDATE pdv_visits v SET checkout_at=GREATEST(COALESCE($3::timestamptz, NOW()), v.checkin_at), status='completed', updated_at=NOW()
          WHERE v.promoter_id=$2 AND v.checkout_at IS NULL
            AND EXISTS (SELECT 1 FROM pdv_visit_routes l WHERE l.visit_id=v.id AND l.route_id=$1)
            AND NOT EXISTS (SELECT 1 FROM pdv_visit_routes l JOIN merch_routes o ON o.id=l.route_id WHERE l.visit_id=v.id AND o.status <> 'postponed')`,
        [route.id, req.employeeId, offlineAt]).catch((e) => logWarn('postpone.visit', { error: e?.message }));
    }
    await query(
      `INSERT INTO route_execution_logs (route_id, action, details, performed_by, source) VALUES ($1,'route_postponed',$2,$3,'app')`,
      [route.id, JSON.stringify({ reason, note, offline: !!offlineAt }), req.employeeId]).catch((e) => logWarn('postpone.log', { error: e?.message }));
    // Avisa os supervisores; o aviso nunca desfaz o adiamento.
    await query(
      `INSERT INTO collaborator_notifications (organization_id, employee_id, title, message, type)
       SELECT $1::uuid, s.id, 'Rota adiada', $3, 'alert' FROM employees me JOIN employees s
           ON s.id = me.direct_manager_id OR s.id = me.supervisor_id OR s.id = ANY(COALESCE(me.extra_manager_ids, '{}'::uuid[]))
        WHERE me.id=$2 AND s.id <> me.id`,
      [route.organization_id, req.employeeId, `${route.pdv_name || 'Loja'}: ${reason}${note ? ` (${note})` : ''}`])
      .catch((e) => logWarn('postpone.notify', { error: e?.message }));
    res.json({ ok: true });
  } catch (e) {
    logError('promotor.postpone_route', e);
    res.status(500).json({ error: 'Erro ao adiar a rota' });
  }
}

/** Semana das lojas: feito, faltando e adiado. Com supervisorId, só a equipe dele. */
export async function weekPanel(orgId, { start, supervisorId = null } = {}) {
  const config = await readSingleBrandConfig(orgId);
  if (!config.enabled) return { enabled: false };
  await ensurePortfolioSchema();
  const today = saoPauloDateStr();
  const weekStart = weekStartOf(/^\d{4}-\d{2}-\d{2}$/.test(start || '') && !Number.isNaN(Date.parse(start)) ? start : today);
  const end = new Date(`${weekStart}T12:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  const weekEnd = end.toISOString().slice(0, 10);
  const [pdvs, links, routes, pending, team] = await Promise.all([
    query(`SELECT id, name, city, COALESCE(visits_per_week,0)::int AS goal FROM pdvs
            WHERE organization_id=$1 AND active IS NOT FALSE AND COALESCE(type,'pdv') <> 'sede' ORDER BY name`, [orgId]),
    query(`SELECT pp.pdv_id, e.id, e.full_name AS name FROM promoter_pdv_portfolio pp JOIN employees e ON e.id = pp.employee_id
            WHERE pp.organization_id=$1 ORDER BY e.full_name`, [orgId]),
    query(`SELECT r.id, r.pdv_id, TO_CHAR(r.visit_date,'YYYY-MM-DD') AS date, r.status, r.postponed_reason AS reason,
                  e.id AS promoter_id, e.full_name AS promoter
             FROM merch_routes r JOIN employees e ON e.id = ${routeExecutor('r')}
            WHERE r.organization_id=$1 AND r.visit_date BETWEEN $2::date AND $3::date
              AND r.status IN ('scheduled','confirmed','changed','in_progress','completed','not_done','postponed')
            ORDER BY r.visit_date, r.checkin_at`, [orgId, weekStart, weekEnd]),
    pendingPostponed(orgId),
    supervisorId ? query(`SELECT id FROM employees WHERE organization_id=$2 AND ${managedBy('', '$1')}`, [supervisorId, orgId]) : null,
  ]);
  const mine = team && new Set(team.rows.map((e) => e.id));
  // Dias que ainda restam na semana, contando hoje (0 em semana passada).
  const left = today > weekEnd ? 0 : today < weekStart ? 7 : Math.round((Date.parse(weekEnd) - Date.parse(today)) / 864e5) + 1;
  const people = new Map();
  const person = (id, name) => {
    if (!people.has(id)) people.set(id, { id, name, stores: 0, visits: 0, missing: 0, postponed: 0 });
    return people.get(id);
  };
  const out = [];
  for (const p of pdvs.rows) {
    const promoters = links.rows.filter((l) => l.pdv_id === p.id).map(({ id, name }) => ({ id, name }));
    const visits = routes.rows.filter((r) => r.pdv_id === p.id).map(({ pdv_id, ...r }) => r);
    const open = pending.get(p.id);
    if (!p.goal && !promoters.length && !visits.length && !open) continue;
    if (mine && ![...promoters.map((x) => x.id), ...visits.map((v) => v.promoter_id), ...(open?.promoter_ids || [])].some((id) => mine.has(id))) continue;
    const doneDays = new Set(visits.filter((v) => v.status === 'completed').map((v) => v.date));
    const missing = Math.max(p.goal - doneDays.size, 0);
    // Uma visita por dia: hoje só conta como disponível se ainda não foi feita.
    const daysLeft = left - (left && doneDays.has(today) ? 1 : 0);
    out.push({
      ...p, done: doneDays.size, missing, late: missing > daysLeft || (missing > 0 && daysLeft <= 2),
      in_progress: visits.some((v) => v.status === 'in_progress' && v.date === today), promoters, visits, postponed: postponedInfo(open),
    });
    for (const x of promoters) if (!mine || mine.has(x.id)) { const q = person(x.id, x.name); q.stores += 1; q.missing += missing; }
    const counted = new Set();
    for (const v of visits) {
      if (mine && !mine.has(v.promoter_id)) continue;
      const q = person(v.promoter_id, v.promoter);
      if (v.status === 'postponed') q.postponed += 1;
      if (v.status === 'completed' && !counted.has(`${v.promoter_id}${v.date}`)) { counted.add(`${v.promoter_id}${v.date}`); q.visits += 1; }
    }
  }
  return {
    enabled: true, today, week_start: weekStart, week_end: weekEnd, pdvs: out,
    promoters: [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
  };
}
