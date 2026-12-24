// Plano do dia do promotor: quais lojas, em que ordem. Funções puras, usadas no
// app (também sem internet) e nas telas de acompanhamento.
import type { MyPdvs, PdvRow } from './my-pdvs.ts';

export interface PlanSkip { reason: string; note?: string | null; at?: string }
export interface PlanItem { pdv_id: string; skip?: PlanSkip | null }
export interface DayPlan { date: string; items: PlanItem[]; saved_at: string }

export type PlanStatus = 'planned' | 'in_progress' | 'completed';
export interface PlanRow { row: PdvRow; status: PlanStatus; /** Rota criada pelo escritório: não sai do plano, só pode ser adiada. */ office: boolean; planned: boolean }

/** O plano de hoje. O de ontem, ainda guardado no aparelho, não vale. */
export const planOf = (data: MyPdvs, today: string): DayPlan | null => (data.plan?.date === today ? data.plan : null);

const statusOf = (row: PdvRow): PlanStatus =>
  (row.state === 'done_today' ? 'completed' : row.route?.checkin_at || row.route?.status === 'in_progress' ? 'in_progress' : 'planned');

/** Adiada depois de o plano ser gravado: saiu do plano. Recolocada depois, volta a valer. */
const postponedSince = (pdvId: string, todayRoutes: any[], savedAt: string) => todayRoutes.some((r) =>
  String(r.pdv_id) === pdvId && r.status === 'postponed' && !r.executed_by_other && new Date(r.postponed_at || 0) > new Date(savedAt));

/** Lojas do plano na ordem escolhida; no fim, as rotas que o escritório marcou e o que foi aberto fora do plano. */
export function planRows(data: MyPdvs, rows: PdvRow[], todayRoutes: any[], today: string): PlanRow[] {
  const plan = planOf(data, today);
  const out: PlanRow[] = [];
  for (const item of plan?.items || []) {
    const row = rows.find((r) => r.pdv.id === item.pdv_id);
    if (!row) continue;
    const status = statusOf(row);
    if (status === 'planned' && (item.skip || postponedSince(item.pdv_id, todayRoutes, plan!.saved_at)) && !row.route) continue;
    out.push({ row, status, office: status === 'planned' && !!row.route, planned: true });
  }
  for (const row of rows) {
    if (!row.route || out.some((x) => x.row.pdv.id === row.pdv.id)) continue;
    out.push({ row, status: statusOf(row), office: statusOf(row) === 'planned', planned: false });
  }
  return out;
}

/**
 * Lista a gravar quando as lojas ativas passam a ser `ids`. As que já tinham
 * motivo continuam com ele, a não ser que tenham voltado para o plano.
 */
export function nextItems(plan: DayPlan | null, ids: string[], skip?: { pdv_id: string } & PlanSkip): PlanItem[] {
  const active = ids.filter((id) => id !== skip?.pdv_id).map((pdv_id) => ({ pdv_id }));
  const kept = (plan?.items || []).filter((i) => i.skip && !ids.includes(i.pdv_id) && i.pdv_id !== skip?.pdv_id);
  return [...active, ...kept, ...(skip ? [{ pdv_id: skip.pdv_id, skip: { reason: skip.reason, note: skip.note || null, at: skip.at } }] : [])];
}

export function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

export interface MapStop { name: string; address?: string | null; city?: string | null; latitude: any; longitude: any; status: string }

export function pointOf(stop: Pick<MapStop, 'latitude' | 'longitude'>): [number, number] | null {
  const lat = parseFloat(stop.latitude);
  const lng = parseFloat(stop.longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0) ? [lat, lng] : null;
}

/** O Google Maps aceita até 9 paradas antes do destino. */
export const MAX_MAP_STOPS = 10;

/** Trajeto no Google Maps, a partir de onde a pessoa está, só com o que ainda falta. */
export function googleMapsUrl(stops: MapStop[]): string | null {
  const next = stops.filter((s) => ['planned', 'in_progress'].includes(s.status)).slice(0, MAX_MAP_STOPS)
    .map((s) => pointOf(s)?.join(',') || [s.name, s.address, s.city].filter(Boolean).join(', '));
  if (!next.length) return null;
  const params = new URLSearchParams({ api: '1', travelmode: 'driving', destination: next[next.length - 1] });
  if (next.length > 1) params.set('waypoints', next.slice(0, -1).join('|'));
  return `https://www.google.com/maps/dir/?${params}`;
}

/** Plano montado neste aparelho e ainda na fila: vale mais que o do servidor. */
export function withQueuedPlan(data: MyPdvs, actions: { type: string; payload?: any }[], employeeId: string | null): MyPdvs {
  const mine = actions.find((a) => a.type === 'day_plan' && a.payload?.employeeId === employeeId && a.payload?.plan?.date === data.today);
  return data.enabled && mine ? { ...data, plan: mine.payload.plan } : data;
}

export interface DayStop extends MapStop {
  pdv_id: string; route_id: string | null; checkin_at: string | null; completed_at: string | null;
  origin: 'plan' | 'office' | 'extra'; status: 'planned' | 'in_progress' | 'completed' | 'pending' | 'not_done'; reason: string | null; note: string | null;
}
export interface DayPromoter { id: string; name: string; planned_at: string | null; items: DayStop[]; done: number; in_progress: number; left: number; pending: number; not_done: number }
export interface DayPanel { enabled: boolean; today: string; date: string; promoters: DayPromoter[] }
