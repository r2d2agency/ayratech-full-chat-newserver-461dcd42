import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyActionsToHome } from '../src/lib/offline-overlay.ts';
import { pickActiveRoute } from '../src/lib/route-slot.ts';

// Apoio no Atacadão, já aberto pelo titular, e rota própria no Comprimix.
const apoio = { id: 'atacadao', pdv_id: 'p1', promoter_id: 'titular', status: 'in_progress', checkin_at: '2026-12-21T10:00:00Z', executed_by_other: true };
const propria = { id: 'comprimix', pdv_id: 'p2', promoter_id: 'eu', status: 'in_progress', checkin_at: '2026-12-21T11:00:00Z', executed_by_other: false };

test('rota aberta por um colega não vira a rota atual do apoio', () => {
  assert.equal(pickActiveRoute([apoio, propria], 'eu')?.id, 'comprimix');
  assert.equal(pickActiveRoute([apoio, { ...propria, status: 'scheduled' }], 'eu'), null);
});

test('tendo trabalhado nas duas, vale a que ele mesmo abriu', () => {
  assert.equal(pickActiveRoute([{ ...apoio, executed_by_other: false }, propria], 'eu')?.id, 'comprimix');
  // apoio que abriu a rota do titular
  assert.equal(pickActiveRoute([{ ...apoio, executed_by_other: false, executor_id: 'eu' }], 'eu')?.id, 'atacadao');
});

test('check-in sem internet na rota própria mostra a loja certa', () => {
  const home = { employee: { id: 'eu' }, today_routes: [apoio, { ...propria, status: 'scheduled', checkin_at: null }], pdv_visits: [], today_punches: [] };
  const out = applyActionsToHome(home, [{ type: 'checkin', routeId: 'comprimix', pdvId: 'p2', slotKey: '00:00', timestamp: '2026-12-21T11:00:00Z' }]);
  assert.equal(out.active_route.id, 'comprimix');
});
