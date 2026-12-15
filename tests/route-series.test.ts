import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBrandWeekdays, diffSeries, generateRouteDates, inferBrandsConfig, legacySeriesIntact, openEndedUntil, pickLegacySeries, planSeries, sameSeriesConfig,
} from '../backend/src/lib/route-series.js';

const weekly = { visit_date: '2026-12-07', recurrence_type: 'weekly', recurrence_interval: 1, recurrence_until: '2026-12-20' };
const brand = (id: string, weekdays: number[], checklists: any[] = []) => ({ brand_id: id, weekdays, checklists });

test('semanal usa a união dos dias das marcas, dentro do período', () => {
  const dates = generateRouteDates({ ...weekly, brands: [brand('a', [1, 3]), brand('b', [0])] });
  assert.deepEqual(dates, ['2026-12-07', '2026-12-09', '2026-12-13', '2026-12-14', '2026-12-16', '2026-12-20']);
});

test('última semana entra mesmo quando o início cai depois no dia da semana', () => {
  // início sexta 11/12, fim terça 22/12: a segunda 21/12 faz parte
  const dates = generateRouteDates({ ...weekly, visit_date: '2026-12-11', recurrence_until: '2026-12-22', brands: [brand('a', [1])] });
  assert.deepEqual(dates, ['2026-12-14', '2026-12-21']);
});

test('dias da marca valem mesmo com checklist sem dias', () => {
  const wds = computeBrandWeekdays([brand('a', [1, 3], [{ checklist_id: 'x', weekdays: [] }])]);
  assert.deepEqual([...wds.a], [1, 3]);
});

test('cada data recebe só as marcas e checklists do seu dia', () => {
  const plan = planSeries({ ...weekly, recurrence_until: '2026-12-09', brands: [brand('a', [1, 3], [{ checklist_id: 'x', weekdays: [] }]), brand('b', [3])] });
  assert.deepEqual(plan, [
    { date: '2026-12-07', brands: [{ brand_id: 'a', checklist_ids: ['x'] }] },
    { date: '2026-12-09', brands: [{ brand_id: 'a', checklist_ids: ['x'] }, { brand_id: 'b', checklist_ids: [] }] },
  ]);
});

test('série antiga: deduz a configuração e regenera a mesma programação', () => {
  const config = [
    brand('a', [1, 3], [{ checklist_id: 'x', weekdays: [1, 3] }, { checklist_id: 'y', weekdays: [3] }]),
    brand('b', [5], [{ checklist_id: 'z', weekdays: [] }]),
  ];
  const input = { ...weekly, recurrence_until: '2027-01-10', brands: config };
  const plan = planSeries(input);
  const inferred = inferBrandsConfig(plan.map((p: any) => ({ visit_date: p.date, brands: p.brands })), 'weekly');
  assert.ok(sameSeriesConfig(input, { ...input, brands: inferred }));
  assert.deepEqual(planSeries({ ...input, brands: inferred }), plan);
});

test('série antiga: não mistura outra criação igual feita em seguida', () => {
  const row = (id: string, visit_date: string, s: number) => ({ id, visit_date, created_at: new Date(1e12 + s * 1000).toISOString() });
  const rows = [row('a1', '2026-12-07', 0), row('a2', '2026-12-14', 1), row('b1', '2026-12-07', 20), row('b2', '2026-12-14', 21)];
  assert.deepEqual(pickLegacySeries(rows, 'a2').map((r: any) => r.id), ['a1', 'a2']);
  assert.deepEqual(pickLegacySeries(rows, 'b1').map((r: any) => r.id), ['b1', 'b2']);
});

test('diferença aproveita a rota da mesma data e não duplica a já iniciada', () => {
  const plan = ['2026-12-01', '2026-12-07', '2026-12-08', '2026-12-09'].map((date) => ({ date, brands: [] }));
  const diff = diffSeries(plan, [{ id: 'r7', visit_date: '2026-12-07' }, { id: 'r15', visit_date: '2026-12-15' }], [{ id: 'k8', visit_date: '2026-12-08' }], '2026-12-03');
  assert.deepEqual(diff.update.map((u: any) => u.row.id), ['r7']);
  assert.deepEqual(diff.create.map((c: any) => c.date), ['2026-12-09']);
  assert.deepEqual(diff.remove.map((r: any) => r.id), ['r15']);
});

test('trocar seg/qua/sex por qui/sáb move as rotas da semana e remove só a sobra', () => {
  const input = { ...weekly, recurrence_until: '2026-12-20' };
  const open = planSeries({ ...input, brands: [brand('a', [1, 3, 5])] }).map((p: any, i: number) => ({ id: `r${i}`, visit_date: p.date }));
  const diff = diffSeries(planSeries({ ...input, brands: [brand('a', [4, 6])] }), open, [], '2026-12-07');
  assert.deepEqual(diff.update.map((u: any) => [u.row.visit_date, u.newDate]), [
    ['2026-12-07', '2026-12-10'], ['2026-12-09', '2026-12-12'], ['2026-12-14', '2026-12-17'], ['2026-12-16', '2026-12-19'],
  ]);
  assert.equal(diff.create.length, 0);
  assert.deepEqual(diff.remove.map((r: any) => r.visit_date), ['2026-12-11', '2026-12-18']);
});

test('seg/qua/sex com checklists marcados só na sexta cria os três dias', () => {
  const plan = planSeries({
    ...weekly, recurrence_until: '2026-12-11',
    brands: [
      brand('a', [1, 3, 5], [{ checklist_id: 'x', weekdays: [5] }]),
      brand('b', [1, 3, 5], [{ checklist_id: 'y', weekdays: [5] }]),
    ],
  });
  assert.deepEqual(plan.map((p) => p.date), ['2026-12-07', '2026-12-09', '2026-12-11']);
  assert.deepEqual(plan[0].brands, [{ brand_id: 'a', checklist_ids: ['x'] }, { brand_id: 'b', checklist_ids: ['y'] }]);
});

test('sem data final cria ao menos 3 meses à frente', () => {
  for (const type of ['daily', 'weekly', 'monthly']) assert.ok(openEndedUntil('2026-12-15', type, 1) >= '2027-03-22', type);
  const dates = generateRouteDates({ ...weekly, visit_date: '2026-12-15', recurrence_until: '', brands: [brand('a', [2])] });
  assert.equal(dates.at(-1), '2027-03-16');
});

test('mensal no dia 31 volta ao dia 31 depois de fevereiro', () => {
  const dates = generateRouteDates({ visit_date: '2027-01-31', recurrence_type: 'monthly', recurrence_interval: 1, recurrence_until: '2027-05-31' });
  assert.deepEqual(dates, ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
});

test('série antiga com o fim no lugar segue; com o fim excluído, não', () => {
  const rows = generateRouteDates({ ...weekly, recurrence_until: '2027-03-07', brands: [brand('a', [1, 3])] }).map((visit_date: string) => ({ visit_date, created_at: '2026-12-07T12:00:00Z' }));
  assert.ok(legacySeriesIntact(rows, { type: 'weekly', interval: 1 }));
  assert.ok(!legacySeriesIntact(rows.slice(0, 6), { type: 'weekly', interval: 1 }));
});
