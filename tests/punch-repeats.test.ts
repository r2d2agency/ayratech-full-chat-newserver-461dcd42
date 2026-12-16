import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDay } from '../backend/src/lib/punch-repeats.js';

let n = 0;
const p = (punch_type: string, time: string, extra = {}) => ({ id: String(++n), punch_type, punched_at: `2026-12-16T${time}-03:00`, ...extra });

test('34 entradas iguais viram uma', () => {
  const { groups, review } = analyzeDay(Array.from({ length: 34 }, () => p('entrada', '07:00:00')));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].remove.length, 33);
  assert.equal(review.length, 0);
});

test('jornada normal não tem repetição', () => {
  const r = analyzeDay([p('entrada', '07:00:00'), p('saida_intervalo', '12:00:00'), p('retorno_intervalo', '13:00:00'), p('saida', '17:00:00')]);
  assert.deepEqual(r, { groups: [], review: [] });
});

test('dois turnos no dia não são repetição', () => {
  const r = analyzeDay([p('entrada', '07:00:00'), p('saida', '11:00:00'), p('entrada', '14:00:00'), p('saida', '18:00:00')]);
  assert.deepEqual(r, { groups: [], review: [] });
});

test('mesmo tipo meia hora depois fica para o RH decidir', () => {
  const r = analyzeDay([p('entrada', '07:00:00'), p('entrada', '07:00:10'), p('entrada', '07:31:00'), p('entrada', '07:31:02')]);
  assert.deepEqual(r.groups.map((g) => g.remove.length), [1, 1]);
  assert.deepEqual(r.review.map((x) => x.punched_at.slice(11, 19)), ['07:00:00', '07:31:00']);
});

test('o ponto lançado pelo RH é o que fica', () => {
  const manual = p('entrada', '07:02:00', { source: 'manual' });
  const r = analyzeDay([p('entrada', '07:00:00'), p('entrada', '07:00:00'), manual]);
  assert.equal(r.groups[0].keep, manual);
  assert.equal(r.groups[0].remove.length, 2);
});
