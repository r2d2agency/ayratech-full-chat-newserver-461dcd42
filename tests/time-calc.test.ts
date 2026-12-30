import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore módulo JS do backend
import { dayBalance, punchTypeAt, withDayTypes, workedMinutes } from '../backend/src/lib/time-calc.js';

const day = (...list: [string, string][]) => list.map(([time, punch_type]) => ({ time, punch_type, punched_at: `2026-12-29T${time}:00-03:00` }));
const opts = { breakMinutes: 60 };
const E = 'entrada', I = 'saida_intervalo', R = 'retorno_intervalo', S = 'saida';

test('retorno lançado como saída não apaga a tarde', () => {
  const punches = day(['06:58', E], ['12:19', I], ['13:20', S], ['16:00', S]);
  assert.equal(workedMinutes(punches, opts), 481); // 08:01, e não 05:22
  const b = dayBalance({ punches, schedule: { expectedMinutes: 504, breakMinutes: 60 }, tolerance: { minutes: 15 } });
  assert.equal(b.debitMinutes, 8);
});

test('outros tipos trocados seguem o horário', () => {
  for (const [x, y, z] of [[I, S, R], [S, R, S], [R, I, S], [I, R, 'extraordinaria'], [I, I, S]]) {
    assert.equal(workedMinutes(day(['06:58', E], ['12:19', x], ['13:20', y], ['16:00', z]), opts), 481, [x, y, z].join());
  }
});

test('dias que já estavam certos não mudam', () => {
  assert.equal(workedMinutes(day(['06:58', E], ['12:19', I], ['13:20', R], ['16:00', S]), opts), 481);
  assert.equal(workedMinutes(day(['07:00', E], ['16:00', S]), opts), 480);
  assert.equal(workedMinutes(day(['06:54', E], ['10:54', S]), opts), 180);
  // intervalo de 3 h batido com os tipos certos
  assert.equal(workedMinutes(day(['07:00', E], ['11:00', I], ['14:00', R], ['18:00', S]), opts), 480);
  // batida repetida e retorno esquecido: seguem as regras de antes
  assert.equal(workedMinutes(day(['07:00', E], ['07:31', E], ['12:00', I], ['16:00', S]), opts), 480);
  assert.equal(workedMinutes(day(['07:00', E], ['12:00', I], ['16:00', S], ['16:20', S]), opts), 480);
  assert.equal(workedMinutes(day(['07:00', E], ['12:00', I], ['12:02', I], ['16:00', S]), opts), 480);
});

test('tipo das batidas digitadas pelo RH', () => {
  const types = (...t: string[]) => t.map((_, i) => punchTypeAt(t, i));
  assert.deepEqual(types('06:58', '12:19', '13:20'), [E, I, R]); // dia em andamento
  assert.deepEqual(types('07:00', '12:00', '16:00'), [E, I, S]); // faltou o retorno
  assert.deepEqual(types('07:00'), [E]);
  assert.deepEqual(types('07:00', '16:00'), [E, S]);
  assert.deepEqual(types('07:00', '12:00', '13:00', '16:00'), [E, I, R, S]);
  assert.deepEqual(types('07:00', '09:00', '09:15', '12:00', '13:00', '16:00'), [E, I, R, I, R, S]);
});

test('as telas recebem o tipo certo, sem alterar o que está gravado', () => {
  const wrong = day(['06:58', E], ['12:19', I], ['13:20', S], ['16:00', S]);
  assert.deepEqual(withDayTypes(wrong).map((p: any) => p.punch_type), [E, I, R, S]);
  assert.equal(wrong[2].punch_type, S);
  const unclear = day(['07:00', E], ['12:00', I], ['16:00', S], ['16:20', S]);
  assert.equal(withDayTypes(unclear), unclear);
});
