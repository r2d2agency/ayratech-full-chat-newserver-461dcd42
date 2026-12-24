// Aplica sobre os dados do servidor (ou do cache) o que o promotor já fez no
// aparelho e ainda não sincronizou. Funções puras.
import { pickActiveRoute, routeSlotKey, visitSlotKey } from './route-slot.ts';

export interface LocalAction {
  type: 'checkin' | 'pdv_checkout' | 'route_completed' | 'punch' | 'postponed' | 'day_plan';
  routeId?: string | null;
  pdvId?: string | null;
  slotKey?: string | null;
  timestamp: string;
  payload?: any;
}

export function applyActionsToRoute(route: any, actions: LocalAction[]): any {
  if (!route) return route;
  let next = route;
  for (const a of actions) {
    if (String(a.routeId) !== String(route.id)) continue;
    if (a.type === 'checkin' && !next.checkin_at && next.status !== 'completed') {
      next = { ...next, status: 'in_progress', checkin_at: a.timestamp, checkin_photo_url: next.checkin_photo_url || a.payload?.photoUrl || null };
    }
  }
  for (const a of actions) {
    if (a.type === 'postponed' && String(a.routeId) === String(route.id) && next.status !== 'completed') {
      next = { ...next, status: 'postponed', postponed_at: a.timestamp, postponed_reason: a.payload?.reason || null };
    }
    if (a.type === 'route_completed' && String(a.routeId) === String(route.id)) {
      next = { ...next, status: 'completed', completed_at: next.completed_at || a.timestamp, progress_pct: 100, executed_by_other: false };
    }
  }
  return next;
}

export function applyActionsToHome(home: any, actions: LocalAction[]): any {
  if (!home || !actions.length) return home;
  // Loja escolhida pelo promotor: até o check-in sincronizar, o servidor ainda não
  // tem a rota, então ela vem da própria ação guardada no aparelho.
  const known = [...(home.today_routes || [])];
  for (const a of actions) {
    const own = a.type === 'checkin' ? a.payload?.localRoute : null;
    if (own && own.visit_date === saoPauloDate() && !known.some((r: any) => String(r.id) === String(own.id))) known.push(own);
  }
  const routes = known.map((r: any) => applyActionsToRoute(r, actions));
  const visits = [...(home.pdv_visits || [])];
  const find = (a: LocalAction) => visits.findIndex((v: any) =>
    String(v.pdv_id) === String(a.pdvId) && visitSlotKey(v) === String(a.slotKey || '00:00').slice(0, 5));
  // Na ordem em que aconteceram: a loja pode ser adiada e retomada no mesmo dia.
  for (const a of [...actions].sort((x, y) => new Date(x.timestamp).getTime() - new Date(y.timestamp).getTime())) {
    if (a.type === 'postponed') {
      const open = find(a);
      const others = routes.some((r: any) => String(r.pdv_id) === String(a.pdvId) && routeSlotKey(r) === String(a.slotKey || '00:00').slice(0, 5)
        && String(r.id) !== String(a.routeId) && ['in_progress', 'completed'].includes(r.status) && new Date(r.checkin_at) <= new Date(a.timestamp));
      if (open >= 0 && !others) visits[open] = { ...visits[open], checkout_at: visits[open].checkout_at || a.timestamp, status: 'completed' };
      continue;
    }
    // Só entram visitas das rotas que estão na tela (as de hoje).
    if (a.type !== 'checkin' || !routes.some((r: any) => String(r.id) === String(a.routeId))) continue;
    const i = find(a);
    if (i >= 0) {
      const back = a.payload?.localRoute && visits[i].checkout_at && new Date(visits[i].checkout_at) <= new Date(a.timestamp);
      visits[i] = { ...visits[i], checkin_at: visits[i].checkin_at || a.timestamp, ...(back ? { checkout_at: null, status: 'active' } : {}) };
    }
    else visits.push({ id: `local-${a.routeId}`, pdv_id: a.pdvId, slot_time: a.slotKey, slot_key: a.slotKey, checkin_at: a.timestamp, checkout_at: null, status: 'active' });
  }
  for (const a of actions) {
    if (a.type !== 'pdv_checkout') continue;
    const i = find(a);
    if (i >= 0) visits[i] = { ...visits[i], checkout_at: visits[i].checkout_at || a.timestamp, status: 'completed' };
    // Loja aberta por um colega: este aparelho não tem a visita, só o checkout.
    else if (routes.some((r: any) => String(r.pdv_id) === String(a.pdvId) && routeSlotKey(r) === String(a.slotKey || '00:00').slice(0, 5))) {
      visits.push({ id: `local-checkout-${a.pdvId}`, pdv_id: a.pdvId, slot_time: a.slotKey, slot_key: a.slotKey, checkin_at: null, checkout_at: a.timestamp, status: 'completed' });
    }
  }
  const punches = [...(home.today_punches || [])];
  const today = saoPauloDate();
  const DUPLICATE_WINDOW_MS = 2 * 60_000;
  for (const a of actions) {
    if (a.type !== 'punch' || saoPauloDate(new Date(a.timestamp)) !== today) continue;
    if (punches.some((p: any) => p.id === a.slotKey)) continue;
    const type = a.payload?.punch_type;
    // A mesma batida repetida em até 2 minutos é uma só: o servidor também
    // descarta a repetida. Sem isto o app listava "Retorno" 5 vezes.
    if (punches.some((p: any) => p.punch_type === type
      && Math.abs(new Date(p.punched_at).getTime() - new Date(a.timestamp).getTime()) <= DUPLICATE_WINDOW_MS)) continue;
    // Entrada prevista pelo check-in: o servidor só cria se ainda não houver.
    if (String(a.slotKey || '').startsWith('checkin-') && punches.some((p: any) => p.punch_type === 'entrada')) continue;
    // _local: só existe no aparelho; o RH ainda não vê esta batida.
    punches.push({ id: a.slotKey, punch_type: a.payload?.punch_type, punched_at: a.timestamp, is_offline: true, sync_status: 'pending', _local: true });
  }
  punches.sort((x: any, y: any) => new Date(x.punched_at).getTime() - new Date(y.punched_at).getTime());
  return { ...home, today_routes: routes, pdv_visits: visits, today_punches: punches, ...summarize(routes, home.employee?.id) };
}

function summarize(routes: any[], employeeId?: string | null) {
  const pending = routes.filter((r) => ['scheduled', 'confirmed'].includes(r.status));
  return {
    active_route: pickActiveRoute(routes, employeeId),
    next_route: pending[0] || null,
    completed_routes_count: routes.filter((r) => r.status === 'completed').length,
    pending_routes_count: pending.length,
    has_routes_today: routes.length > 0,
  };
}

export const saoPauloDate = (date: Date | number = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

/** Home salva ontem, aberta hoje sem internet: troca pelas rotas de hoje já baixadas. */
export function rollHomeToDate(home: any, today: string, cachedRoutes: any[]): any {
  if (!home) return home;
  const routes = cachedRoutes
    .filter((r) => r?.id && String(r.visit_date || '').slice(0, 10) === today)
    .sort((a, b) => routeSlotKey(a).localeCompare(routeSlotKey(b)));
  return { ...home, today_routes: routes, pdv_visits: [], today_punches: [], daily_assignment: null, ...summarize(routes, home.employee?.id) };
}
