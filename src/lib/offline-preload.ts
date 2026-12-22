import type { QueryClient } from '@tanstack/react-query';
import { api } from './api';
import { applyActionsToRoute, saoPauloDate } from './offline-overlay';
import { getPendingActions } from './offline-actions';
import { db } from './offline-db';

/** Itens de ponto extra criados no aparelho e ainda não enviados. */
export async function queuedExtraExecutions(routeId: string): Promise<any[]> {
  const calls = await db.pending_api_calls.toArray().catch(() => [] as any[]);
  const out: any[] = [];
  for (const call of calls) {
    if (!String(call.url || '').includes(`/promotor/routes/${routeId}/categories/`) || !String(call.url).endsWith('/extra-point')) continue;
    for (const exec of call.body?._local_execs || []) if (exec?.id) out.push(exec);
  }
  return out;
}

export function mergeExtraExecutions(route: any, extras: any[]): any {
  if (!route || !extras.length) return route;
  const have = new Set((route.executions || []).map((e: any) => String(e.id)));
  const missing = extras.filter((e) => !have.has(String(e.id)));
  return missing.length ? { ...route, executions: [...(route.executions || []), ...missing] } : route;
}

/** Detalhe da rota já com o que foi feito no aparelho e ainda está na fila. */
export async function fetchPromotorRoute(id: string) {
  // Hora em que o servidor foi consultado: a tela usa para saber se esta cópia
  // já deveria conter a foto enviada (photoWasLost).
  const fetchedAt = Date.now();
  const route = await api<any>(`/api/merch/promotor/routes/${id}`);
  const merged = mergeExtraExecutions(applyActionsToRoute(route, await getPendingActions()), await queuedExtraExecutions(id));
  return merged ? { ...merged, _fetched_at: fetchedAt } : merged;
}

/** Baixa as rotas de hoje e de amanhã (agenda, checklists e contagens). */
export async function preloadPromotorRoutes(
  client: QueryClient,
  todayRoutes: any[],
  { force = false, onProgress }: { force?: boolean; onProgress?: (pct: number) => void } = {},
) {
  await client.prefetchQuery({
    queryKey: ['promotor-punch-on-checkin'],
    queryFn: async () => { const r = await api<any>('/api/merch/punch-on-checkin-config'); return r?.config || r; },
    staleTime: 30 * 60 * 1000,
  });
  await client.prefetchQuery({
    queryKey: ['promotor-damages', undefined],
    queryFn: () => api<any[]>('/api/merch/promotor/damages'),
    staleTime: 0,
  }).catch(() => {});
  const today = saoPauloDate();
  const tomorrow = saoPauloDate(Date.now() + 24 * 60 * 60 * 1000);
  const agenda = await api<any[]>(`/api/merch/promotor/agenda?date_from=${today}&date_to=${tomorrow}`).catch(() => null);
  for (const day of agenda ? [today, tomorrow] : []) {
    client.setQueryData(['promotor-agenda', `date_from=${day}&date_to=${day}`],
      agenda!.filter((r) => String(r.visit_date || '').slice(0, 10) === day));
  }
  const ids = [...new Set([...todayRoutes, ...(agenda || [])].map((r) => r.id))];
  const staleTime = force ? 0 : 30 * 60 * 1000;
  let done = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      await client.fetchQuery({ queryKey: ['promotor-route', id], queryFn: () => fetchPromotorRoute(id), staleTime });
      await client.prefetchQuery({ queryKey: ['stock-count-route', id], queryFn: () => api<any[]>(`/api/stock-count/route/${id}`), staleTime });
    } catch { failed++; }
    onProgress?.(Math.round((++done / ids.length) * 100));
  }
  return { total: ids.length, failed };
}
