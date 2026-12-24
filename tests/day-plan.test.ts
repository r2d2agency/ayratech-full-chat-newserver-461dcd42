import { test } from 'node:test';
import assert from 'node:assert/strict';
import { googleMapsUrl, move, nextItems, planRows, withQueuedPlan } from '../src/lib/day-plan.ts';
import { pdvRows, type MyPdvs } from '../src/lib/my-pdvs.ts';

const today = '2026-12-23';
const at = (h: number) => `2026-12-23T${String(h).padStart(2, '0')}:00:00.000Z`;
const pdv = (id: string, x: any = {}) => ({ id, name: id, address: null, city: null, latitude: null, longitude: null, radius_meters: null, geofence_polygon: null,
  visits_per_week: 0, done_this_week: 0, done_today: false, product_ids: ['p'], teammate: null, ...x });
const data = (items: any[] | null, x: any = {}): MyPdvs => ({ enabled: true, today, week_start: '2026-12-21', products: {}, pdvs: ['a', 'b', 'c', 'd'].map((i) => pdv(i)),
  plan: items && { date: today, items, saved_at: at(12) }, ...x });
const rowsOf = (d: MyPdvs, routes: any[] = []) => planRows(d, pdvRows(d, routes, today), routes, today).map((p) => `${p.row.pdv.id}:${p.status}${p.office ? ':office' : ''}${p.planned ? '' : ':fora'}`);

test('plano segue a ordem escolhida e mostra o andamento', () => {
  const routes = [{ id: '1', pdv_id: 'b', status: 'completed' }, { id: '2', pdv_id: 'a', status: 'in_progress', checkin_at: at(13) }];
  assert.deepEqual(rowsOf(data([{ pdv_id: 'c' }, { pdv_id: 'b' }, { pdv_id: 'a' }]), routes), ['c:planned', 'b:completed', 'a:in_progress']);
});

test('rota do escritório e loja aberta fora do plano entram no fim', () => {
  const routes = [{ id: '1', pdv_id: 'b', status: 'scheduled' }, { id: '2', pdv_id: 'd', status: 'in_progress', checkin_at: at(13) }];
  assert.deepEqual(rowsOf(data([{ pdv_id: 'c' }]), routes).sort(), ['b:planned:office:fora', 'c:planned', 'd:in_progress:fora']);
});

test('loja justificada sai do plano e volta para a lista como pendente', () => {
  const d = data([{ pdv_id: 'a' }, { pdv_id: 'b', skip: { reason: 'Loja fechada' } }]);
  assert.deepEqual(rowsOf(d), ['a:planned']);
  const b = pdvRows(d, [], today).find((r) => r.pdv.id === 'b')!;
  assert.deepEqual([b.state, b.postponed?.reason], ['postponed', 'Loja fechada']);
});

test('rota adiada sai do plano; recolocada depois, volta', () => {
  const route = (h: number) => [{ id: '1', pdv_id: 'a', status: 'postponed', postponed_at: at(h), postponed_reason: 'x' }];
  assert.deepEqual(rowsOf(data([{ pdv_id: 'a' }, { pdv_id: 'b' }]), route(13)), ['b:planned']);
  assert.deepEqual(rowsOf(data([{ pdv_id: 'a' }, { pdv_id: 'b' }]), route(11)), ['a:planned', 'b:planned']);
});

test('plano de ontem não vale hoje', () => {
  assert.deepEqual(rowsOf(data(null, { plan: { date: '2026-12-22', items: [{ pdv_id: 'a' }], saved_at: at(1) } })), []);
});

test('gravar mantém os motivos, e recolocar a loja apaga o motivo dela', () => {
  const plan = { date: today, saved_at: at(12), items: [{ pdv_id: 'a' }, { pdv_id: 'b', skip: { reason: 'x', at: at(12) } }] };
  assert.deepEqual(nextItems(plan, ['c', 'a']), [{ pdv_id: 'c' }, { pdv_id: 'a' }, plan.items[1]]);
  assert.deepEqual(nextItems(plan, ['b', 'a']), [{ pdv_id: 'b' }, { pdv_id: 'a' }]);
  assert.deepEqual(nextItems(plan, ['a', 'c'], { pdv_id: 'c', reason: 'y', at: at(13) }).map((i) => [i.pdv_id, i.skip?.reason]), [['a', undefined], ['b', 'x'], ['c', 'y']]);
});

test('mudar a ordem', () => {
  assert.deepEqual([move([1, 2, 3], 2, 0), move([1, 2, 3], 0, 1), move([1, 2], 0, -1)], [[3, 1, 2], [2, 1, 3], [1, 2]]);
});

test('Google Maps recebe só o que falta, na ordem', () => {
  const s = (name: string, latitude: any, status = 'planned') => ({ name, address: 'Rua 1', city: 'Bauru', latitude, longitude: latitude && '-49.1', status });
  const url = new URL(googleMapsUrl([s('A', '-22.1', 'completed'), s('B', '-22.2'), s('C', null), s('D', '-22.4')])!);
  assert.deepEqual([url.searchParams.get('waypoints'), url.searchParams.get('destination')], ['-22.2,-49.1|C, Rua 1, Bauru', '-22.4,-49.1']);
  assert.equal(googleMapsUrl([s('A', '1', 'completed')]), null);
  assert.equal(new URL(googleMapsUrl(Array.from({ length: 14 }, (_, i) => s(`L${i}`, `${i + 1}`)))!).searchParams.get('waypoints')!.split('|').length, 9);
});

test('plano ainda na fila vale mais que o do servidor, só para quem o montou', () => {
  const plan = { date: today, items: [{ pdv_id: 'd' }], saved_at: at(14) };
  const actions = [{ type: 'day_plan', payload: { employeeId: 'eu', plan } }];
  assert.equal(withQueuedPlan(data([]), actions, 'eu').plan, plan);
  assert.deepEqual(withQueuedPlan(data([]), actions, 'colega').plan!.items, []);
});
