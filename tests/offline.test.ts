import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFailure, findBlockingCall, isTerminalCall, TERMINAL_MARKER } from '../src/lib/offline-queue-rules.ts';
import { applyActionsToHome, rollHomeToDate } from '../src/lib/offline-overlay.ts';
import { isPromotorTokenExpired, tokenForQueuedItem } from '../src/lib/promotor-session.ts';
// @ts-ignore módulo JS do backend
import { resolveOfflineInstant } from '../backend/src/lib/offline-instant.js';

const R = '/api/merch/promotor/routes/r1';
const jwt = (c: object) => `h.${Buffer.from(JSON.stringify(c)).toString('base64url')}.s`;

test('queda de rede e sessão vencida nunca descartam o registro', () => {
  assert.equal(classifyFailure(`${R}/checkin`, undefined, {}), 'network');
  assert.equal(classifyFailure(`${R}/checkin`, 401, {}), 'auth');
  assert.equal(classifyFailure(`${R}/checkin`, 503, {}), 'retry');
  assert.equal(classifyFailure(`${R}/checkin`, 409, { error: 'pending_justifications', error_code: 'PENDING_JUSTIFICATIONS' }), 'retry');
  assert.equal(classifyFailure(`${R}/checkin`, 400, { error_code: 'GEO_OUT_OF_RANGE' }), 'rejected');
  assert.equal(classifyFailure(`${R}/checkin`, 400, { error_code: 'ROUTE_STATUS_NOT_ALLOWED', details: { checkin_at: 'x' } }), 'already_done');
});

test('um dia inteiro offline sai na ordem certa', () => {
  const calls = [
    { id: 1, url: `${R}/checkin` },
    { id: 2, url: '/api/promotor/punch' },
    { id: 3, url: '/api/merch/promotor/executions/e1' },
    { id: 4, url: `${R}/checkout` },
    { id: 5, url: '/api/merch/promotor/pdv-checkout', body: { route_id: 'r1', pdv_id: 'p1' } },
    { id: 6, url: '/api/merch/promotor/pdv-checkout/photo', body: { pdv_id: 'p1' } },
  ].map((c) => ({ ...c, status: 'pending' }));
  let queue = [...calls];
  const sent: number[] = [];
  while (queue.length) {
    const free = queue.filter((c) => !findBlockingCall(c, queue));
    assert.ok(free.length > 0, 'fila travada');
    const next = free[free.length - 1]; // pior caso: o mais novo liberado
    sent.push(next.id);
    queue = queue.filter((c) => c !== next);
  }
  assert.deepEqual(sent, [1, 3, 2, 4, 5, 6]);
});

test('recusa definitiva não segura o resto da fila', () => {
  const dead = { id: 1, url: `${R}/checkin`, status: 'failed', error: `x ${TERMINAL_MARKER}` };
  assert.ok(isTerminalCall(dead));
  assert.equal(findBlockingCall({ id: 2, url: `${R}/checkout` }, [dead]), undefined);
});

test('home mostra check-in, checkout e ponto feitos no aparelho', () => {
  const now = new Date().toISOString();
  const home = { today_routes: [{ id: 'r1', pdv_id: 'p1', status: 'scheduled', slot_key: '07:00' }], pdv_visits: [], today_punches: [] };
  const actions: any[] = [
    { type: 'checkin', routeId: 'r1', pdvId: 'p1', slotKey: '07:00', timestamp: now },
    { type: 'punch', slotKey: 'l1', timestamp: now, payload: { punch_type: 'entrada' } },
  ];
  const a = applyActionsToHome(home, actions);
  assert.equal(a.active_route.id, 'r1');
  assert.equal(a.today_punches.length, 1);
  assert.equal(applyActionsToHome(a, actions).today_punches.length, 1);
  assert.equal(applyActionsToHome(a, actions).pdv_visits.length, 1);
  const b = applyActionsToHome(a, [{ type: 'route_completed', routeId: 'r1', timestamp: now }, { type: 'pdv_checkout', pdvId: 'p1', slotKey: '07:00', timestamp: now }]);
  assert.equal(b.completed_routes_count, 1);
  assert.ok(b.pdv_visits[0].checkout_at);
});

test('virada do dia sem internet mostra só as rotas de hoje', () => {
  const h = rollHomeToDate({ today_routes: [{ id: 'old' }], today_punches: [1] }, '2026-12-03', [
    { id: 'old', visit_date: '2026-12-02' }, { id: 'new', visit_date: '2026-12-03T00:00:00.000Z', status: 'scheduled' }]);
  assert.deepEqual(h.today_routes.map((r: any) => r.id), ['new']);
  assert.equal(h.today_punches.length, 0);
});

test('token: expiração e troca segura de usuário', () => {
  const old = jwt({ employeeId: 'a', exp: 1 });
  assert.ok(isPromotorTokenExpired(old));
  assert.equal(tokenForQueuedItem(old, jwt({ employeeId: 'a', exp: 9e9 })), jwt({ employeeId: 'a', exp: 9e9 }));
  assert.equal(tokenForQueuedItem(old, jwt({ employeeId: 'b' })), old);
});

test('hora offline: aceita a real, recusa futuro e muito antigo', () => {
  const now = new Date('2026-12-02T18:00:00Z');
  assert.equal(resolveOfflineInstant('2026-12-02T11:00:00Z', now).toISOString(), '2026-12-02T11:00:00.000Z');
  assert.equal(resolveOfflineInstant('2026-12-02T18:02:00Z', now), now);
  assert.equal(resolveOfflineInstant('2026-12-02T19:00:00Z', now), null);
  assert.equal(resolveOfflineInstant('2026-11-20T11:00:00Z', now), null);
  assert.equal(resolveOfflineInstant(undefined, now), null);
});

test('checkout da loja espera todas as marcas, mesmo com uma em nova tentativa', () => {
  const sibling = { id: 1, url: '/api/merch/promotor/routes/r3/checkout', status: 'failed', attempts: 1 };
  const pdv = { id: 2, url: '/api/merch/promotor/pdv-checkout', status: 'pending', body: { route_id: 'r1', pdv_id: 'p1' } };
  assert.equal(findBlockingCall(pdv, [sibling, pdv]), sibling);
  const otherStore = { ...sibling, body: { pdv_id: 'p2' } };
  assert.equal(findBlockingCall(pdv, [otherStore, pdv]), undefined);
  assert.equal(findBlockingCall({ id: 3, url: '/api/merch/promotor/routes/r2/checkin' }, [sibling, pdv]), undefined);
});
