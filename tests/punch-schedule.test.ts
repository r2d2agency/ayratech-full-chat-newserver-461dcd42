import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePunchJornada } from '../backend/src/lib/punch-schedule.js';

const day = (start: string, end: string, enabled = true) => ({ enabled, start, end });
const empresa = {
  work_days: [1, 2, 3, 4, 5], work_start: '07:00', work_end: '16:00',
  dayConfig: {
    0: day('07:00', '16:00', false), 1: day('07:00', '16:00'), 2: day('07:00', '16:00'), 3: day('07:00', '16:00'),
    4: day('07:00', '16:00'), 5: day('07:00', '16:00'), 6: day('07:00', '16:00', false),
  },
};
const TER = 2; const SAB = 6;
const resolve = (employee: unknown, dow = TER, organizationSchedule: unknown = empresa) => resolvePunchJornada({ employee, organizationSchedule, dow });

test('sem jornada na ficha (importado ou padrão da coluna) vale a da empresa', () => {
  for (const ficha of [null, '', '08:00-17:00']) {
    assert.deepEqual(resolve(ficha), { start: '07:00', end: '16:00', source: 'JORNADA_GLOBAL', dayOff: false });
    assert.equal(resolve(ficha, SAB).dayOff, true);
  }
});

test('empresa que trabalha no sábado libera o sábado', () => {
  const org = { ...empresa, work_days: [1, 2, 3, 4, 5, 6], dayConfig: { ...empresa.dayConfig, 6: day('08:00', '12:00') } };
  assert.deepEqual(resolve('08:00-17:00', SAB, org), { start: '08:00', end: '12:00', source: 'JORNADA_GLOBAL', dayOff: false });
});

test('jornada definida na ficha continua valendo', () => {
  assert.equal(resolve('09:00-18:00').start, '09:00');
  const propria = { days: { seg: true, ter: true, qua: true, qui: true, sex: true, sab: true, dom: false }, entry: '06:00', exit: '14:20' };
  assert.deepEqual(resolve(JSON.stringify(propria), SAB), { start: '06:00', end: '14:20', source: 'JORNADA_FUNCIONARIO', dayOff: false });
  assert.equal(resolve(JSON.stringify({ ...propria, days: { ...propria.days, ter: false } }), TER).start, '06:00');
});

test('sem nada configurado fica o padrão', () => {
  assert.deepEqual(resolve(null, TER, null), { start: '08:00', end: '17:00', source: 'PADRAO', dayOff: false });
});
