import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildChosenRoute, pdvRows, weekStartOf, type MyPdvs } from '../src/lib/my-pdvs.ts';
import { applyActionsToHome, saoPauloDate } from '../src/lib/offline-overlay.ts';
import { findBlockingCall } from '../src/lib/offline-queue-rules.ts';
import { routeProgress } from '../src/lib/route-pending.ts';

const today = '2026-12-23'; // quarta
const pdv = (id: string, x: any = {}) => ({ id, name: id, address: null, city: null, latitude: null, longitude: null, radius_meters: null, geofence_polygon: null,
  visits_per_week: 0, done_this_week: 0, done_today: false, product_ids: ['p1', 'p2'], teammate: null, ...x });
const data = (pdvs: any[], x: any = {}): MyPdvs => ({
  enabled: true, today, week_start: '2026-12-21', brand: { id: 'b', name: 'Kinino', logo_url: null },
  checklist: { require_category_photos: true, category_photo_mode: 'both', min_category_photos_before: 1, min_category_photos_after: 1 },
  products: { p1: { product_id: 'p1', category_id: 'c1', category_name: 'Doces' }, p2: { product_id: 'p2', category_id: 'c1', category_name: 'Doces' } }, pdvs, ...x,
});

test('semana começa na segunda', () => {
  assert.equal(weekStartOf('2026-12-21'), '2026-12-21');
  assert.equal(weekStartOf('2026-12-27'), '2026-12-21');
  assert.equal(weekStartOf('2026-12-28'), '2026-12-28');
});

test('faltando primeiro, cumpridas depois, aberta no topo', () => {
  const rows = pdvRows(data([
    pdv('cumprida', { visits_per_week: 1, done_this_week: 1 }), pdv('livre'), pdv('falta1', { visits_per_week: 2, done_this_week: 1 }),
    pdv('falta3', { visits_per_week: 3 }), pdv('aberta', { visits_per_week: 1 }),
  ]), [{ id: 'r', pdv_id: 'aberta', status: 'in_progress' }], today);
  assert.deepEqual(rows.map((r) => r.pdv.id), ['aberta', 'falta3', 'falta1', 'livre', 'cumprida']);
});

test('a visita de hoje conta uma vez, antes e depois de atualizar a lista', () => {
  const routes = [{ id: 'r', pdv_id: 'x', status: 'completed' }];
  const old = pdvRows(data([pdv('x', { visits_per_week: 3, done_this_week: 1 })]), routes, today)[0];
  const fresh = pdvRows(data([pdv('x', { visits_per_week: 3, done_this_week: 2, done_today: true })]), routes, today)[0];
  assert.deepEqual([old.done, fresh.done, old.state], [2, 2, 'done_today']);
});

test('lista baixada na semana passada não vale para esta', () => {
  const r = pdvRows(data([pdv('x', { visits_per_week: 1, done_this_week: 1, done_today: true, teammate: { name: 'Maria', status: 'completed' } })]), [], '2026-12-28')[0];
  assert.deepEqual([r.done, r.state, r.teammate], [0, 'missing', null]);
});

test('rota aberta por colega não é a minha', () => {
  const r = pdvRows(data([pdv('x')]), [{ id: 'r', pdv_id: 'x', status: 'in_progress', executed_by_other: true }], today)[0];
  assert.equal(r.route, null);
});

test('loja escolhida sem internet vira rota de hoje na tela inicial', () => {
  let n = 0;
  const d = data([pdv('x')]);
  const c = buildChosenRoute(d, d.pdvs![0], saoPauloDate(), 'eu', () => `id${n++}`);
  assert.deepEqual(c.request, { pdv_id: 'x', executions: [{ id: 'id1', product_id: 'p1' }, { id: 'id2', product_id: 'p2' }] });
  assert.equal(c.detail.category_statuses.length, 1);
  assert.ok(routeProgress(c.detail, {} as any).pending.length > 0, 'pede as fotos');
  const at = new Date().toISOString();
  const action = { type: 'checkin' as const, routeId: c.summary.id, pdvId: 'x', slotKey: '00:00', timestamp: at, payload: { localRoute: c.summary } };
  const home = { employee: { id: 'eu' }, today_routes: [], pdv_visits: [], today_punches: [] };
  const out = applyActionsToHome(home, [action]);
  assert.deepEqual([out.active_route?.id, out.has_routes_today, out.pdv_visits.length], [c.summary.id, true, 1]);
  // Depois que o servidor devolve a rota, ela não aparece duas vezes.
  assert.equal(applyActionsToHome({ ...home, today_routes: [{ ...c.summary, status: 'in_progress', checkin_at: at }] }, [action]).today_routes.length, 1);
});

test('adiar sem internet fecha a visita e a loja pode ser retomada no mesmo dia', () => {
  const day = saoPauloDate();
  const t = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
  const route = { id: 'r1', pdv_id: 'x', pdv_name: 'x', status: 'scheduled', visit_date: day, slot_key: '00:00', promoter_id: 'eu' };
  const home = { employee: { id: 'eu' }, today_routes: [route], pdv_visits: [], today_punches: [] };
  const acts: any[] = [
    { type: 'checkin', routeId: 'r1', pdvId: 'x', slotKey: '00:00', timestamp: t(1) },
    { type: 'postponed', routeId: 'r1', pdvId: 'x', slotKey: '00:00', timestamp: t(2), payload: { reason: 'Caminhão não descarregou' } },
  ];
  const after = applyActionsToHome(home, acts);
  assert.deepEqual([after.today_routes[0].status, after.active_route, after.next_route, !!after.pdv_visits[0].checkout_at], ['postponed', null, null, true]);
  const d = data([pdv('x', { visits_per_week: 1 })], { today: day, week_start: weekStartOf(day) });
  const row = pdvRows(d, after.today_routes, day)[0];
  assert.deepEqual([row.state, row.route, row.postponed?.reason], ['postponed', null, 'Caminhão não descarregou']);
  let n = 0;
  const c = buildChosenRoute(d, d.pdvs![0], day, 'eu', () => `n${n++}`);
  const back = applyActionsToHome(home, [...acts, { type: 'checkin', routeId: c.summary.id, pdvId: 'x', slotKey: '00:00', timestamp: t(3), payload: { localRoute: c.summary } }]);
  assert.deepEqual([back.active_route.id, back.pdv_visits.length, back.pdv_visits[0].checkout_at], [c.summary.id, 1, null]);
  assert.equal(pdvRows(d, back.today_routes, day)[0].state, 'open');
});

test('adiamento na fila espera o check-in da mesma rota', () => {
  const base = '/api/merch/promotor/routes/r1';
  const all = [{ id: 1, url: `${base}/checkin`, body: { pdv_id: 'x' } }, { id: 2, url: `${base}/postpone`, body: {} }];
  assert.equal(findBlockingCall(all[1], all)?.id, 1);
});
