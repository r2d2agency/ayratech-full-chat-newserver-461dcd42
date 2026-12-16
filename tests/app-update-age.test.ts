import { test } from 'node:test';
import assert from 'node:assert/strict';
import { daysSince, updateAge, hasNewerBuild, needsAppUpdate } from '../src/lib/app-update-age.ts';

// 10/12/2026 10:00 em São Paulo (UTC-3)
const now = Date.parse('2026-12-10T13:00:00Z');

test('publicada hoje fica verde', () => {
  assert.equal(updateAge(Date.parse('2026-12-10T03:30:00Z'), now), 'today');
});

test('publicada ontem fica amarela, mesmo com menos de 24h', () => {
  // 09/12 23:00 em São Paulo
  assert.equal(daysSince(Date.parse('2026-12-10T02:00:00Z'), now), 1);
  assert.equal(updateAge(Date.parse('2026-12-10T02:00:00Z'), now), 'recent');
});

test('dois dias ainda amarela, três dias vermelha', () => {
  assert.equal(updateAge(Date.parse('2026-12-08T15:00:00Z'), now), 'recent');
  assert.equal(updateAge(Date.parse('2026-12-07T15:00:00Z'), now), 'old');
});

test('só avisa quando a publicada é mais nova que a que está rodando', () => {
  const running = Date.parse('2026-12-09T12:00:00Z');
  assert.equal(hasNewerBuild(running, running + 30_000), false);
  assert.equal(hasNewerBuild(running, running + 10 * 60_000), true);
  assert.equal(hasNewerBuild(running, running - 10 * 60_000), false);
  assert.equal(hasNewerBuild(running, null), false);
});

test('publicação só do painel não pede atualização ao promotor', () => {
  const ms = Date.parse('2026-12-09T12:00:00Z');
  const later = ms + 60 * 60_000;
  assert.equal(needsAppUpdate({ ms, promoterHash: 'a1' }, { ms: later, promoterHash: 'a1' }), false);
  assert.equal(needsAppUpdate({ ms, promoterHash: 'a1' }, { ms: later, promoterHash: 'b2' }), true);
  assert.equal(needsAppUpdate({ ms: later, promoterHash: 'b2' }, { ms, promoterHash: 'a1' }), false);
  // App ou servidor ainda sem a impressão digital: vale a data, como antes.
  assert.equal(needsAppUpdate({ ms }, { ms: later, promoterHash: 'b2' }), true);
  assert.equal(needsAppUpdate({ ms, promoterHash: 'a1' }, { ms: later }), true);
  assert.equal(needsAppUpdate({ ms, promoterHash: 'a1' }, { ms: null }), false);
});
