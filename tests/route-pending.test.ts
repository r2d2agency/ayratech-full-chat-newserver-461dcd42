import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeProgress, describePending, photoWasLost } from '../src/lib/route-pending.ts';
import { findBlockingCall } from '../src/lib/offline-queue-rules.ts';

const brand = (id: string, cfg: any = {}) => ({ id, brand_id: `m-${id}`, brand_name: id, checklist_type: 'standard', require_category_photos: true, category_photo_mode: 'both', min_category_photos_after: 1, ...cfg });
const exec = (id: string, rb: string | null, cat: string, status = 'pending', extra: any = {}) => ({ id, route_brand_id: rb, category_id: cat, category_name: cat, status, ...extra });
const kinds = (r: any) => r.pending.map((p: any) => `${p.brand_name}:${p.kind}:${p.category_name}`);

test('marca com foto faltando não fica em 100% nem libera a rota', () => {
  const route = {
    route_brands: [brand('Apti', { require_stock_count: true }), brand('Copini')],
    executions: [exec('1', 'Apti', 'Sucos', 'completed'), exec('2', 'Apti', 'Doces', 'completed'), exec('3', 'Copini', 'Sucos', 'completed')],
    category_statuses: [
      { category_id: 'Sucos', route_brand_id: 'Apti', category_before_photo: 'a', completed: true },
      { category_id: 'Doces', route_brand_id: 'Apti', category_before_photo: 'a' },
      { category_id: 'Sucos', route_brand_id: 'Copini', category_before_photo: 'a', completed: true },
    ],
  };
  const r = routeProgress(route);
  assert.deepEqual(kinds(r), ['Apti:after:Doces']);
  assert.ok(r.brands.Apti.pct < 100 && r.pct < 100);
  assert.equal(r.brands.Copini.pct, 100);
  assert.equal(describePending(r.pending), 'Apti: foto DEPOIS de Doces');
  // a foto feita no aparelho, ainda na fila, conta
  assert.deepEqual(routeProgress(route, { afterDone: { Doces_Apti: true } }).pending, []);
  // a foto de outra marca com a mesma categoria não conta
  assert.equal(routeProgress(route, { afterDone: { Doces_Copini: true } }).pending.length, 1);
});

test('rota de uma marca só: o que foi gravado sem marca é da marca', () => {
  const gtex = brand('Gtex', { category_photo_mode: 'after' });
  const route = {
    route_brands: [gtex],
    // Parte dos produtos gravada sem marca, parte com a marca.
    executions: [exec('1', null, 'Gtex'), exec('2', 'Gtex', 'Gtex')],
    category_statuses: [{ category_id: 'Gtex', route_brand_id: null, category_after_photo: 'f1', completed: true }],
    photos: [{ category_id: 'Gtex', route_brand_id: null, photo_type: 'category_after', photo_url: 'f1' }],
  };
  const r = routeProgress(route);
  assert.deepEqual(r.pending, []);
  assert.equal(r.pct, 100);
  assert.equal(r.brands.Gtex.pct, 100);
  // Sem foto nenhuma: um único pedido, para a marca.
  const empty = routeProgress({ ...route, category_statuses: [], photos: [] });
  assert.deepEqual(kinds(empty), ['Gtex:after:Gtex']);
  // Foto feita no aparelho, guardada na chave sem marca, também conta.
  assert.deepEqual(routeProgress({ ...route, category_statuses: [], photos: [] }, { afterDone: { Gtex_null: true } }).pending, []);
  // Com duas marcas, produto sem marca continua fora.
  const two = routeProgress({ route_brands: [gtex, brand('Outra')], executions: [exec('1', null, 'Gtex')] });
  assert.deepEqual(two.pending, []);
});

test('100% só quando não falta nada, mesmo com muitos produtos', () => {
  const route = {
    route_brands: [brand('Apti', { require_stock_count: true, require_category_photos: false })],
    executions: Array.from({ length: 400 }, (_, i) => exec(String(i), 'Apti', 'Sucos', i ? 'completed' : 'pending')),
  };
  const r = routeProgress(route);
  assert.equal(r.pct, 99);
  assert.deepEqual(kinds(r), ['Apti:products:Sucos']);
  assert.deepEqual(routeProgress(route, { completedExecs: { 0: true } }).pending, []);
});

test('respeita o checklist: só depois, mínimo de fotos, só presença e só foto', () => {
  const st = (extra: any) => [{ category_id: 'Sucos', route_brand_id: 'Apti', ...extra }];
  const one = (cfg: any, extra: any, photos: any[] = []) => routeProgress({
    route_brands: [brand('Apti', cfg)], executions: [exec('1', 'Apti', 'Sucos')], category_statuses: st(extra), photos,
  });
  assert.deepEqual(one({ category_photo_mode: 'after' }, { category_after_photo: 'x' }).pending, []);
  const min3 = one({ category_photo_mode: 'after', min_category_photos_after: 3 }, { category_after_photo: 'x' }, [{ photo_type: 'category_after', category_id: 'Sucos', route_brand_id: 'Apti', photo_url: 'x' }]);
  assert.equal(describePending(min3.pending), 'Apti: 2 fotos DEPOIS de Sucos');
  assert.deepEqual(one({ checklist_type: 'checkin_only' }, {}).pending, []);
  // só foto, antes e depois feitas: os produtos contam como vistos
  assert.deepEqual(one({}, { category_before_photo: 'a', completed: true }).pending, []);
  // com contagem, a foto não substitui o produto
  assert.deepEqual(kinds(one({ require_stock_count: true }, { category_before_photo: 'a', completed: true })), ['Apti:products:Sucos']);
});

test('produto que a promotora não vê não trava a rota', () => {
  const r = routeProgress({
    route_brands: [brand('Apti', { require_category_photos: false }), brand('Copini', { require_category_photos: false })],
    executions: [exec('1', 'saiu', 'Sucos'), exec('2', null, 'Sucos')],
  });
  assert.deepEqual(r.pending, []);
});

test('ponto extra: pede a foto do ponto extra', () => {
  const route = {
    route_brands: [brand('Apti', { require_category_photos: false, require_stock_count: true })],
    executions: [exec('1', 'Apti', 'Sucos', 'completed'), exec('2', 'Apti', 'Sucos', 'pending', { exposure_point: 'extra' })],
  };
  assert.deepEqual(kinds(routeProgress(route)), ['Apti:extra:Sucos']);
  assert.deepEqual(routeProgress(route, { extraPhotos: { extra_Sucos_Apti: true } }).pending, []);
});

test('a conclusão espera a foto do ponto extra que está na fila', () => {
  const checkout = { id: 1, url: '/api/merch/promotor/routes/r1/checkout', status: 'pending' };
  const photo = { id: 2, url: '/api/merch/promotor/routes/r1/photos', status: 'pending' };
  assert.equal(findBlockingCall(checkout, [checkout, photo]), photo);
  assert.equal(findBlockingCall(checkout, [checkout, { ...photo, url: '/api/merch/promotor/routes/r2/photos' }]), undefined);
});

test('foto entregue não é pedida de novo por causa de uma cópia antiga da rota', () => {
  const min = 60_000;
  const sentAt = 1_000 * min;
  // Rota baixada antes da foto (internet ruim ao reabrir): não prova nada.
  assert.equal(photoWasLost({ queued: false, savedAt: sentAt, fetchedAt: sentAt - 5 * min }), false);
  assert.equal(photoWasLost({ queued: false, savedAt: sentAt, fetchedAt: undefined }), false);
  // Ainda na fila: não se perdeu, por mais que demore.
  assert.equal(photoWasLost({ queued: true, savedAt: sentAt, fetchedAt: sentAt + 60 * min }), false);
  // Servidor consultado bem depois do envio e sem a foto: aí sim.
  assert.equal(photoWasLost({ queued: false, savedAt: sentAt, fetchedAt: sentAt + 11 * min }), true);
});

test('a foto ANTES espera o tipo de ponto da mesma categoria', () => {
  const C = '/api/merch/promotor/routes/r1/categories';
  const type = { id: 1, url: `${C}/c1/point-type`, status: 'failed', attempts: 1 };
  const photo = { id: 2, url: `${C}/c1/photo`, status: 'pending' };
  assert.equal(findBlockingCall(photo, [type, photo]), type);
  assert.equal(findBlockingCall(photo, [{ ...type, url: `${C}/c2/point-type` }, photo]), undefined);
  assert.equal(findBlockingCall(photo, [{ ...type, id: 3 }, photo]), undefined);
});
