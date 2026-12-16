import { test } from 'node:test';
import assert from 'node:assert/strict';
import { medicalDay, parseCertificateMinutes } from '../backend/src/lib/medical-day.js';

test('lê as horas do atestado nos formatos que o RH digita', () => {
  for (const v of ['13:00-17:00', '13:00 - 17:00', '13h-17h', '13h às 17h', '13:00 a 17:00', 'das 13:00 às 17:00', '4', '4,0', '4h', '04:00', '4h00', '4 horas']) {
    assert.equal(parseCertificateMinutes(v), 240, v);
  }
  assert.equal(parseCertificateMinutes('4h30'), 270);
  assert.equal(parseCertificateMinutes('4,5'), 270);
  for (const v of ['', null, undefined, 'manhã', '17:00-13:00']) assert.equal(parseCertificateMinutes(v), 0, String(v));
});

test('dia inteiro com ponto batido: vale o trabalhado e abona o resto', () => {
  const d = medicalDay({ workedMinutes: 180, scheduledMinutes: 480 });
  assert.deepEqual(d, { partial: false, workedMinutes: 180, creditMinutes: 0, debitMinutes: 0, abonoMinutes: 300, expectedMinutes: 180 });
});

test('só a entrada batida abona a jornada toda', () => {
  const d = medicalDay({ workedMinutes: 0, scheduledMinutes: 480 });
  assert.deepEqual([d.abonoMinutes, d.debitMinutes, d.expectedMinutes], [480, 0, 0]);
});

test('parcial soma as horas e não vira saldo no banco', () => {
  const d = medicalDay({ workedMinutes: 240, scheduledMinutes: 480, isPartial: true, hours: '4h' });
  assert.deepEqual([d.partial, d.workedMinutes, d.creditMinutes, d.expectedMinutes], [true, 480, 0, 480]);
});

test('parcial sem horas legíveis ainda abona', () => {
  const d = medicalDay({ workedMinutes: 240, scheduledMinutes: 480, isPartial: true, hours: 'manhã' });
  assert.deepEqual([d.partial, d.abonoMinutes, d.debitMinutes], [false, 240, 0]);
});

test('atestado em folga não cria horas', () => {
  const d = medicalDay({ workedMinutes: 0, scheduledMinutes: 480, isWorkday: false, isPartial: true, hours: '4h' });
  assert.deepEqual([d.workedMinutes, d.abonoMinutes, d.expectedMinutes], [0, 0, 0]);
});
