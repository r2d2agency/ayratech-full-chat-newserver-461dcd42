import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmsPunch, countByVersion, deviceLabel, deviceStatus, deviceSystem, NO_VERSION } from '../src/lib/app-device-status.ts';

const published = Date.parse('2026-12-16T12:00:00Z');
const device = (build_time: string | null) => ({ build_time, last_seen: '2026-12-16T13:00:00Z' });

test('situação do aparelho', () => {
  assert.equal(deviceStatus(device('2026-12-16T12:00:00Z'), { ms: published }), 'updated');
  assert.equal(deviceStatus(device('2026-12-10T12:00:00Z'), { ms: published }), 'outdated');
  assert.equal(deviceStatus(device(null), { ms: published }), 'unknown');
  assert.equal(deviceStatus(undefined, { ms: published }), 'unused');
});

test('confirmação do ponto só é garantida com versão conhecida', () => {
  assert.equal(confirmsPunch(device('2026-12-05T00:00:00Z')), true);
  assert.equal(confirmsPunch(device('2026-12-03T00:00:00Z')), false);
  assert.equal(confirmsPunch(device(null)), false);
});

test('nome do aparelho', () => {
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36'), 'Android · Chrome');
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1'), 'iPhone/iPad · Safari');
  assert.equal(deviceLabel(null), 'Aparelho não identificado');
});

test('aparelhos por versão: mais nova primeiro, sem versão por último', () => {
  const list = [null, '2026-12-10T12:00:00Z', '2026-12-16T12:00:00Z', '2026-12-16T12:00:00.000Z', '2026-12-12T12:00:00Z', null, null].map(device);
  assert.deepEqual(countByVersion(list, { ms: published }).map((v) => [v.key, v.count, v.status]), [
    ['2026-12-16T12:00:00.000Z', 2, 'updated'],
    ['2026-12-12T12:00:00.000Z', 1, 'outdated'],
    ['2026-12-10T12:00:00.000Z', 1, 'outdated'],
    [NO_VERSION, 3, 'unknown'],
  ]);
});

test('sistema do aparelho', () => {
  assert.equal(deviceSystem('Mozilla/5.0 (Linux; Android 10; K)'), 'android');
  assert.equal(deviceSystem('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)'), 'ios');
  assert.equal(deviceSystem('Mozilla/5.0 (Windows NT 10.0)'), 'other');
});
