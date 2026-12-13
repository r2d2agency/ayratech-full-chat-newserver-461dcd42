import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyActionsToHome } from '../src/lib/offline-overlay.ts';
import { hasCheckoutForSlot } from '../src/lib/route-slot.ts';

// A abriu a loja e foi embora; B (apoio) termina e faz o checkout sem internet.
const route = { id: 'r1', pdv_id: 'p1', scheduled_time: '08:00', status: 'in_progress', checkin_at: '2026-12-13T11:00:00Z', executed_by_other: true };
const home = { today_routes: [route], pdv_visits: [], today_punches: [] };
const done = { type: 'route_completed' as const, routeId: 'r1', pdvId: 'p1', slotKey: '08:00', timestamp: '2026-12-13T15:00:00Z' };

test('quem concluiu a rota do colega passa a dever o checkout da loja', () => {
  const out = applyActionsToHome(home, [done]);
  assert.equal(out.today_routes[0].executed_by_other, false);
  assert.equal(hasCheckoutForSlot(out.pdv_visits, out.today_routes[0]), false);
});

test('checkout sem internet some da lista mesmo sem visita própria', () => {
  const out = applyActionsToHome(home, [done, { type: 'pdv_checkout', routeId: 'r1', pdvId: 'p1', slotKey: '08:00', timestamp: '2026-12-13T15:05:00Z' }]);
  assert.equal(hasCheckoutForSlot(out.pdv_visits, out.today_routes[0]), true);
});
