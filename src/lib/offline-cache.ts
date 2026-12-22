// Cache em disco das telas do promotor. O iOS encerra o app em segundo plano a
// todo momento; sem isto, reabrir sem internet mostrava a tela vazia.
import Dexie, { type Table } from 'dexie';
import { dehydrate, hydrate, type QueryClient } from '@tanstack/react-query';
import { decodePromotorToken } from './promotor-session';
import { rollHomeToDate, saoPauloDate } from './offline-overlay';

const KEYS = ['promotor-home', 'promotor-route', 'promotor-agenda', 'promotor-facial-config', 'promotor-punch-on-checkin', 'promotor-face-enrollment', 'stock-count-route', 'promotor-damages', 'promotor-my-pdvs'];
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;

interface Snapshot { id: string; employeeId: string | null; savedAt: number; state: any }
class CacheDb extends Dexie {
  snapshots!: Table<Snapshot>;
  constructor() { super('AyraQueryCache'); this.version(1).stores({ snapshots: 'id' }); }
}
const cacheDb = new CacheDb();
const currentEmployee = () => decodePromotorToken(localStorage.getItem('promotor_token'))?.employeeId || null;

async function save(client: QueryClient) {
  const employeeId = currentEmployee();
  if (!employeeId) return;
  const state = dehydrate(client, {
    shouldDehydrateMutation: () => false,
    shouldDehydrateQuery: (q) => KEYS.includes(String(q.queryKey[0])) && q.state.data !== undefined && q.state.data !== null,
  });
  // Uma atualização que falhou sem rede não invalida o dado que já tínhamos.
  state.queries = state.queries.map(({ promise: _p, ...q }: any) => ({
    ...q, state: { ...q.state, status: 'success', error: null, fetchStatus: 'idle', fetchFailureCount: 0, fetchFailureReason: null },
  }));
  await cacheDb.snapshots.put({ id: 'promotor', employeeId, savedAt: Date.now(), state });
}

/** Cache de um dia anterior: mostra as rotas de hoje que já foram baixadas. */
export function refreshHomeDay(client: QueryClient) {
  const home = client.getQueryState(['promotor-home']);
  const today = saoPauloDate();
  if (!home?.data || saoPauloDate(home.dataUpdatedAt) === today) return;
  const byId = new Map<string, any>();
  for (const [, list] of client.getQueriesData<any>({ queryKey: ['promotor-agenda'] })) {
    if (Array.isArray(list)) list.forEach((r) => byId.set(r.id, r));
  }
  for (const [, r] of client.getQueriesData<any>({ queryKey: ['promotor-route'] })) {
    if (r?.id) byId.set(r.id, { ...byId.get(r.id), ...r });
  }
  client.setQueryData(['promotor-home'], rollHomeToDate(home.data, today, [...byId.values()]));
}

export async function restoreOfflineCache(client: QueryClient) {
  const work = (async () => {
    const snap = await cacheDb.snapshots.get('promotor');
    if (!snap || Date.now() - snap.savedAt > MAX_AGE) return;
    if (snap.employeeId !== currentEmployee()) { client.clear(); await cacheDb.snapshots.clear(); return; }
    hydrate(client, snap.state);
    refreshHomeDay(client);
  })().catch(() => {});
  // O IndexedDB do iOS às vezes não responde: nunca segurar a abertura do app.
  await Promise.race([work, new Promise((r) => setTimeout(r, 2500))]);
}

export function startOfflineCache(client: QueryClient) {
  KEYS.forEach((key) => client.setQueryDefaults([key], { gcTime: MAX_AGE }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    void save(client).catch(() => {});
  };
  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' && event.type !== 'removed') return;
    if (!KEYS.includes(String(event.query.queryKey[0])) || timer) return;
    timer = setTimeout(flush, 800);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { if (timer) flush(); }
    else refreshHomeDay(client);
  });
}

/** Troca de usuário: nada do anterior pode aparecer para o próximo. */
export async function clearOfflineCache(client: QueryClient) {
  client.clear();
  await cacheDb.snapshots.clear().catch(() => {});
}
