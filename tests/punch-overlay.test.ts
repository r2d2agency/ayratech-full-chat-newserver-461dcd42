import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyActionsToHome } from '../src/lib/offline-overlay.ts';

const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const punch = (slotKey: string, type: string, at: number) => ({ type: 'punch' as const, slotKey, timestamp: iso(at), payload: { punch_type: type } });

test('batida repetida em até 2 minutos aparece uma vez só', () => {
  const home = { today_routes: [], pdv_visits: [], today_punches: [{ id: 's1', punch_type: 'retorno_intervalo', punched_at: iso(now - 30_000) }] };
  const out = applyActionsToHome(home, [punch('l1', 'retorno_intervalo', now), punch('l2', 'retorno_intervalo', now + 5_000)]);
  assert.equal(out.today_punches.filter((p: any) => p.punch_type === 'retorno_intervalo').length, 1);
});

test('batidas locais iguais sem a do servidor viram uma', () => {
  const home = { today_routes: [], pdv_visits: [], today_punches: [] };
  const out = applyActionsToHome(home, [punch('l1', 'saida', now), punch('l2', 'saida', now + 1_000), punch('l3', 'saida', now + 2_000)]);
  assert.equal(out.today_punches.length, 1);
  assert.equal(out.today_punches[0]._local, true);
});

test('tipos diferentes continuam todos', () => {
  const home = { today_routes: [], pdv_visits: [], today_punches: [] };
  const out = applyActionsToHome(home, [punch('l1', 'saida_intervalo', now - 60_000), punch('l2', 'retorno_intervalo', now)]);
  assert.deepEqual(out.today_punches.map((p: any) => p.punch_type), ['saida_intervalo', 'retorno_intervalo']);
});
