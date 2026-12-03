import type { QueryClient } from '@tanstack/react-query';
import { db, type OfflineActionState } from './offline-db';
import { applyActionsToHome, type LocalAction } from './offline-overlay';

const keyOf = (a: { type: string; routeId?: string | null; pdvId?: string | null; slotKey?: string | null }) =>
  `${a.type}:${a.routeId || ''}:${a.pdvId || ''}:${a.slotKey || ''}`;

export async function persistOfflineAction(action: Omit<OfflineActionState, 'key' | 'accountKey' | 'status' | 'updatedAt'>) {
  await db.offline_action_states.put({ ...action, key: keyOf(action), accountKey: null, status: 'pending', updatedAt: Date.now() });
}

export const getPendingActions = () =>
  db.offline_action_states.where('status').equals('pending').toArray().catch(() => [] as OfflineActionState[]);

/** Grava a ação no aparelho e já reflete na tela inicial. */
export async function recordLocalAction(qc: QueryClient, action: LocalAction) {
  const actions = [action];
  const home = qc.getQueryData<any>(['promotor-home']);
  const config = qc.getQueryData<any>(['promotor-punch-on-checkin']);
  // Empresa com 'ponto pelo check-in': o servidor criará a entrada ao receber
  // este check-in; sem isto o app ofereceria 'Entrada' de novo.
  if (action.type === 'checkin' && config?.enabled
    && !['pj', 'freelance', 'freelancer'].includes(String(home?.employee?.employment_type || 'clt').trim().toLowerCase())
    && !(home?.today_punches || []).some((p: any) => p.punch_type === 'entrada')) {
    actions.push({ type: 'punch', routeId: action.routeId, slotKey: `checkin-${action.routeId}`, timestamp: action.timestamp, payload: { punch_type: 'entrada' } });
  }
  for (const a of actions) await persistOfflineAction(a);
  qc.setQueryData(['promotor-home'], (old: any) => applyActionsToHome(old, actions));
}

/** A chamada saiu da fila (aceita ou recusada): o servidor volta a ser a verdade. */
export async function clearActionForCall(call: { url: string; body?: any }) {
  const route = call.url.match(/\/promotor\/routes\/([^/]+)\/(checkin|checkout)$/);
  if (route) {
    const type = route[2] === 'checkin' ? 'checkin' : 'route_completed';
    await db.offline_action_states
      .filter((a) => a.routeId === route[1] && (a.type === type || (type === 'checkin' && a.type === 'punch')))
      .delete();
  } else if (call.url.endsWith('/api/promotor/punch')) {
    await db.offline_action_states.filter((a) => a.type === 'punch' && a.slotKey === call.body?.local_id).delete();
  } else if (call.url.endsWith('/promotor/pdv-checkout')) {
    const slot = String(call.body?.slot_time || '00:00').slice(0, 5);
    await db.offline_action_states
      .filter((a) => a.type === 'pdv_checkout' && a.pdvId === call.body?.pdv_id && String(a.slotKey || '00:00').slice(0, 5) === slot)
      .delete();
  }
}
