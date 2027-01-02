import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestPunchTypes } from '../src/lib/punch-types.ts';
// @ts-ignore módulo JS do backend
import { punchTypeAt } from '../backend/src/lib/time-calc.js';

test('a janela sugere o mesmo tipo que o servidor grava', () => {
  for (const t of [['08:16'], ['08:16', '11:41'], ['08:16', '11:41', '12:43'], ['07:00', '12:00', '16:00'],
    ['08:16', '11:41', '12:43', '14:15'], ['07:00', '09:00', '09:15', '12:00', '13:00', '16:00']]) {
    assert.deepEqual(suggestPunchTypes(t), t.map((_, i) => punchTypeAt(t, i)), t.join());
  }
});

test('segue o horário, não a ordem das linhas, e espera o horário ser digitado', () => {
  assert.deepEqual(suggestPunchTypes(['08:16:00', '11:41:00', '12:43:00', '']), ['entrada', 'saida_intervalo', 'retorno_intervalo', '']);
  assert.deepEqual(suggestPunchTypes(['07:00', '16:00', '12:00', '13:00']), ['entrada', 'saida', 'saida_intervalo', 'retorno_intervalo']);
});
