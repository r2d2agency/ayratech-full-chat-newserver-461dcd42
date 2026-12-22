import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidCnpj, linkOn, linksInPeriod } from '../backend/src/lib/company-rules.js';

const links = [{ company_id: 'B', start_date: '2026-12-10' }, { company_id: 'A', start_date: '2026-03-01' }];

test('CNPJ: numérico, com máscara e o novo com letras', () => {
  for (const v of ['11.222.333/0001-81', '11222333000181', '12.ABC.345/01DE-35', '12abc34501de35']) assert.equal(isValidCnpj(v), true, v);
  for (const v of ['11222333000182', '00000000000000', '123', '', null, '12ABC34501DE36']) assert.equal(isValidCnpj(v), false, String(v));
});

test('vale o vínculo da data, e o primeiro cobre o que veio antes', () => {
  assert.equal(linkOn(links, '2026-12-09')?.company_id, 'A');
  assert.equal(linkOn(links, '2026-12-10')?.company_id, 'B');
  assert.equal(linkOn(links, '2025-01-01')?.company_id, 'A');
  assert.equal(linkOn([], '2026-01-01'), null);
});

test('período com transferência traz as duas empresas', () => {
  assert.deepEqual(linksInPeriod(links, '2026-12-01', '2026-12-31'), [
    { company_id: 'A', from: '2026-12-01', to: '2026-12-09' },
    { company_id: 'B', from: '2026-12-10', to: '2026-12-31' },
  ]);
  assert.deepEqual(linksInPeriod(links, '2026-11-01', '2026-11-30').map((l) => l.company_id), ['A']);
  assert.deepEqual(linksInPeriod(links, '2026-02-01', '2026-03-31').map((l) => l.company_id), ['A']);
  assert.deepEqual(linksInPeriod(links, '2026-12-10', '2026-12-31').map((l) => l.company_id), ['B']);
});
