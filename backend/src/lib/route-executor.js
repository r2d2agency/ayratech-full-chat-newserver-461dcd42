import { query } from '../db.js';
import { logWarn } from '../logger.js';

// Quem executou a rota.
//
// `promoter_id` é o titular (para quem a rota foi programada). Quando quem faz
// o check-in é um promotor de APOIO, `executor_id` guarda essa pessoa; nas
// demais rotas fica nulo. Relatórios, pendências e ponto automático usam
// COALESCE(executor_id, promoter_id): assim a rota conta para quem esteve na
// loja, e o titular que faltou não aparece como se tivesse trabalhado.

let ready = null;

export function ensureRouteExecutorColumn() {
  ready = ready || (async () => {
    await query(`ALTER TABLE merch_routes ADD COLUMN IF NOT EXISTS executor_id UUID`);
    // Rotas já iniciadas por um apoio antes desta coluna existir: o log do
    // check-in diz quem foi.
    try {
      await query(
        `UPDATE merch_routes r SET executor_id = l.performed_by
           FROM (SELECT DISTINCT ON (route_id) route_id, performed_by
                   FROM route_execution_logs
                  WHERE action = 'checkin' AND performed_by IS NOT NULL
                  ORDER BY route_id, created_at DESC) l
          WHERE l.route_id = r.id
            AND r.executor_id IS NULL
            AND r.checkin_at IS NOT NULL
            AND l.performed_by IS DISTINCT FROM r.promoter_id
            AND EXISTS (SELECT 1 FROM route_person_assignments rpa
                         WHERE rpa.route_id = r.id AND rpa.employee_id = l.performed_by
                           AND COALESCE(rpa.active, true) = true)`
      );
    } catch (e) { logWarn('route_executor.backfill_failed', { error: e?.message }); }
  })().catch((e) => {
    ready = null; // tenta de novo na próxima chamada
    logWarn('route_executor.ensure_failed', { error: e?.message });
  });
  return ready;
}

/** Middleware: garante a coluna antes das consultas que a usam. */
export async function routeExecutorReady(_req, _res, next) {
  await ensureRouteExecutorColumn();
  next();
}

/** SQL: quem executou a rota (ou o titular, se ninguém do apoio assumiu). */
export const routeExecutor = (alias) => `COALESCE(${alias}.executor_id, ${alias}.promoter_id)`;

/** SQL: o promotor `param` é titular da rota ou apoio ativo nela. */
export const canWorkRoute = (alias, param) => `(${alias}.promoter_id = ${param} OR EXISTS (
  SELECT 1 FROM route_person_assignments rpa_w
   WHERE rpa_w.route_id = ${alias}.id AND rpa_w.employee_id = ${param} AND COALESCE(rpa_w.active, true) = true))`;

/** SQL: o promotor `param` trabalhou na rota (qualquer registro feito por ele). */
export const workedOnRoute = (alias, param) => `EXISTS (
  SELECT 1 FROM route_execution_logs rel_w
   WHERE rel_w.route_id = ${alias}.id AND rel_w.performed_by = ${param})`;

/** SQL: quem concluiu a rota (quem fez o check-in pode ter ido embora antes). */
export const routeFinisher = (alias) => `COALESCE((
  SELECT rel_f.performed_by FROM route_execution_logs rel_f
   WHERE rel_f.route_id = ${alias}.id AND rel_f.action = 'route_completed' AND rel_f.performed_by IS NOT NULL
   ORDER BY rel_f.created_at DESC LIMIT 1), ${routeExecutor(alias)})`;

/**
 * Visitas ABERTAS de colegas neste PDV/horário, ligadas a rotas em que o
 * promotor também trabalhou. É o caso "A abriu a loja e foi embora; B ficou e
 * terminou": quem ficou fecha a loja.
 */
export async function openTeammateVisits({ employeeId, pdvId, date, slotKey }) {
  const r = await query(
    `SELECT v.id, v.promoter_id,
            (SELECT COUNT(*)::int FROM merch_routes o
              WHERE ${routeExecutor('o')} = v.promoter_id AND o.pdv_id = v.pdv_id AND o.visit_date = v.visit_date
                AND o.status IN ('scheduled','confirmed','in_progress')
                AND COALESCE(o.window_start, o.scheduled_time, '00:00'::time) = v.slot_time) AS open_routes
       FROM pdv_visits v
      WHERE v.promoter_id <> $1 AND v.pdv_id = $2 AND v.visit_date = $3 AND v.slot_time = $4::time
        AND v.checkin_at IS NOT NULL AND v.checkout_at IS NULL
        AND EXISTS (SELECT 1 FROM pdv_visit_routes pvr JOIN merch_routes r ON r.id = pvr.route_id
                     WHERE pvr.visit_id = v.id AND ${canWorkRoute('r', '$1')} AND ${workedOnRoute('r', '$1')})`,
    [employeeId, pdvId, date, slotKey]
  );
  return r.rows;
}

/**
 * SQL: a rota ainda depende do promotor `param` para o checkout da loja.
 * Rota iniciada por outra pessoa não prende a saída dele.
 */
export const routeIsMine = (alias, param) => `(${canWorkRoute(alias, param)} AND (
  ${alias}.executor_id = ${param}
  OR (${alias}.executor_id IS NULL AND (${alias}.promoter_id = ${param} OR ${alias}.checkin_at IS NULL))))`;
