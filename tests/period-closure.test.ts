import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closureRange, isClosedOn, monthSegments, planClosure } from '../backend/src/lib/period-closure.js';

const closed = (month: string, closed_from: string | null, closed_through: string | null) =>
  new Map([[month, { closed: true, closed_from, closed_through }]]);

test('período dentro do mês fecha só aqueles dias', () => {
  const { rows } = planClosure('2026-12-01', '2026-12-10', new Map()) as any;
  assert.deepEqual(rows, [{ month: '2026-12', from: null, through: '2026-12-10' }]);
  const c = { closed: true, closed_from: null, closed_through: '2026-12-10' };
  assert.equal(isClosedOn(c, '2026-12-10'), true);
  assert.equal(isClosedOn(c, '2026-12-11'), false);
  assert.equal(isClosedOn({ ...c, closed: false }, '2026-12-05'), false);
  assert.equal(isClosedOn(undefined, '2026-12-05'), false);
});

test('período que atravessa meses e ano', () => {
  assert.deepEqual(monthSegments('2026-11-26', '2027-01-25').map((s) => [s.from, s.through]), [
    ['2026-11-26', '2026-11-30'], ['2026-12-01', '2026-12-31'], ['2027-01-01', '2027-01-25']]);
  assert.deepEqual(closureRange('2028-02'), { from: '2028-02-01', through: '2028-02-29' });
});

test('segundo fechamento encostado completa o mês', () => {
  const { rows } = planClosure('2026-12-11', '2026-12-31', closed('2026-12', null, '2026-12-10')) as any;
  assert.deepEqual(rows, [{ month: '2026-12', from: null, through: null }]);
});

test('não fecha trechos separados nem finge que encurtou um mês já fechado', () => {
  assert.equal((planClosure('2026-12-20', '2026-12-25', closed('2026-12', null, '2026-12-10')) as any).conflict.reason, 'gap');
  const c = (planClosure('2026-12-01', '2026-12-10', closed('2026-12', null, null)) as any).conflict;
  assert.deepEqual([c.reason, c.from, c.through], ['covered', '2026-12-01', '2026-12-31']);
});

test('mês anterior já fechado inteiro não impede fechar o seguinte', () => {
  const { rows } = planClosure('2026-11-26', '2026-12-25', closed('2026-11', null, null)) as any;
  assert.deepEqual(rows.map((r: any) => r.month), ['2026-12']);
});
