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

/**
 * SQL: a rota ainda depende do promotor `param` para o checkout da loja.
 * Rota iniciada por outra pessoa não prende a saída dele.
 */
export const routeIsMine = (alias, param) => `(${canWorkRoute(alias, param)} AND (
  ${alias}.executor_id = ${param}
  OR (${alias}.executor_id IS NULL AND (${alias}.promoter_id = ${param} OR ${alias}.checkin_at IS NULL))))`;
