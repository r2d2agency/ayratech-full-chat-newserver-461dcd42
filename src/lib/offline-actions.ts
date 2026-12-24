import type { QueryClient } from '@tanstack/react-query';
import { db, type OfflineActionState } from './offline-db';
import { applyActionsToHome, type LocalAction } from './offline-overlay';

const keyOf = (a: { type: string; routeId?: string | null; pdvId?: string | null; slotKey?: string | null }) =>
  `${a.type}:${a.routeId || ''}:${a.pdvId || ''}:${a.slotKey || ''}`;

export async function persistOfflineAction(action: Omit<OfflineActionState, 'key' | 'accountKey' | 'status' | 'updatedAt'>) {
  await db.offline_action_states.put({ ...action, key: keyOf(action), accountKey: null, status: 'pending', updatedAt: Date.now() });
}

/** Um plano gravado direto no servidor vale mais que o que estava na fila. */
export const clearQueuedDayPlan = (employeeId: string | null) =>
  db.offline_action_states.filter((a) => a.type === 'day_plan' && a.payload?.employeeId === employeeId).delete().catch(() => 0);

export const getPendingActions = () =>
  db.offline_action_states.where('status').equals('pending').toArray().catch(() => [] as OfflineActionState[]);

/** Grava a ação no aparelho e já reflete na tela inicial. */
export async function recordLocalAction(qc: QueryClient, action: LocalAction) {
  const actions = [action];
  const home = qc.getQueryData<any>(['promotor-home']);
  const config = qc.getQueryData<any>(['promotor-punch-on-checkin']);
  // A tela inicial pode não estar carregada (app aberto direto na rota): a
  // entrada de hoje também pode estar só na fila do aparelho. Sem olhar a fila,
  // o segundo check-in do dia mostrava uma segunda "Entrada".
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const entradaQueued = action.type === 'checkin' && (await getPendingActions()).some((a) =>
    a.type === 'punch' && a.payload?.punch_type === 'entrada'
    && new Date(a.timestamp).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) === today);
  // Empresa com 'ponto pelo check-in': o servidor criará a entrada ao receber
  // este check-in; sem isto o app ofereceria 'Entrada' de novo.
  if (action.type === 'checkin' && config?.enabled
    && !['pj', 'freelance', 'freelancer'].includes(String(home?.employee?.employment_type || 'clt').trim().toLowerCase())
    && !entradaQueued
    && !(home?.today_punches || []).some((p: any) => p.punch_type === 'entrada')) {
    actions.push({ type: 'punch', routeId: action.routeId, slotKey: `checkin-${action.routeId}`, timestamp: action.timestamp, payload: { punch_type: 'entrada' } });
  }
  for (const a of actions) await persistOfflineAction(a);
  qc.setQueryData(['promotor-home'], (old: any) => applyActionsToHome(old, actions));
}

/** A chamada saiu da fila (aceita ou recusada): o servidor volta a ser a verdade. */
export async function clearActionForCall(call: { url: string; body?: any }) {
  const route = call.url.match(/\/promotor\/routes\/([^/]+)\/(checkin|checkout|postpone)$/);
  if (route) {
    const type = route[2] === 'checkin' ? 'checkin' : route[2] === 'postpone' ? 'postponed' : 'route_completed';
    await db.offline_action_states
      .filter((a) => a.routeId === route[1] && (a.type === type || (type === 'checkin' && a.type === 'punch')))
      .delete();
  } else if (call.url.endsWith('/api/promotor/punch')) {
    await db.offline_action_states.filter((a) => a.type === 'punch' && a.slotKey === call.body?.local_id).delete();
  } else if (call.url.endsWith('/promotor/day-plan')) {
    // Só o plano desta chamada: um mais novo pode estar logo atrás na fila.
    await db.offline_action_states.filter((a) => a.type === 'day_plan' && a.payload?.plan?.saved_at === call.body?.offline_at).delete();
  } else if (call.url.endsWith('/promotor/pdv-checkout')) {
    const slot = String(call.body?.slot_time || '00:00').slice(0, 5);
    await db.offline_action_states
      .filter((a) => a.type === 'pdv_checkout' && a.pdvId === call.body?.pdv_id && String(a.slotKey || '00:00').slice(0, 5) === slot)
      .delete();
  }
}
