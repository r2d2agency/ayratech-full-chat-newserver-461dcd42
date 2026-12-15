import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupValues, nameKey, resolveChoice, suggestLinks, type LinkOption } from '../src/lib/import-links.ts';
// @ts-ignore módulo JS do backend
import { findByName, nameKey as serverKey } from '../backend/src/lib/name-key.js';

const suggest = (value: string, options: LinkOption[], create = true) => {
  const g = groupValues([value]);
  return suggestLinks(g, options, create)[g[0].key];
};

test('usa o cadastro que já existe, com acento, caixa e "de" diferentes', () => {
  const g = groupValues(['OPERAÇÕES', 'operacoes', 'Operações ', undefined, '']);
  assert.equal(g.length, 1);
  assert.equal(g[0].count, 3);
  assert.deepEqual(suggestLinks(g, [{ id: '1', name: 'Operações' }], true)[g[0].key], { choice: 'id:1', match: 'exact' });
  assert.equal(suggest('PROMOTOR VENDAS', [{ id: '2', name: 'Promotor de Vendas' }]).choice, 'id:2');
});

test('parecido é sugerido para conferir; nível diferente não', () => {
  assert.deepEqual(suggest('Promotora de Vendas', [{ id: '1', name: 'Promotor de Vendas' }]), { choice: 'id:1', match: 'similar' });
  assert.deepEqual(suggest('RH', [{ id: '1', name: 'Recursos Humanos' }]), { choice: 'id:1', match: 'similar' });
  assert.equal(suggest('Supervisor II', [{ id: '1', name: 'Supervisor I' }]).choice, 'new:supervisor ii');
  assert.equal(suggest('Analista Fiscal', [{ id: '1', name: 'Analista Financeiro' }]).choice, 'new:analista fiscal');
});

test('dois nomes novos parecidos criam um cadastro só', () => {
  const g = groupValues(['Repositor', 'Repositor', 'Repositora']);
  const c = Object.fromEntries(Object.entries(suggestLinks(g, [], true)).map(([k, v]) => [k, v.choice]));
  assert.equal(resolveChoice('Repositora', c), 'new:repositor');
  // se o primeiro passa a usar um cadastro existente, o segundo acompanha
  assert.equal(resolveChoice('Repositora', { ...c, repositor: 'id:9' }), 'id:9');
  assert.equal(resolveChoice('x', { x: 'new:y', y: 'new:x' }), 'skip');
});

test('jornada casa pelo nome ou pelo horário e nunca é criada', () => {
  const opts = [
    { id: '1', name: 'Comercial', entry_time: '08:00:00', exit_time: '17:48:00' },
    { id: '2', name: '08:00 às 17:00', entry_time: '08:00:00', exit_time: '17:00:00' },
  ];
  assert.equal(suggest('COMERCIAL', opts, false).choice, 'id:1');
  assert.deepEqual(suggest('8h - 17:48', opts, false), { choice: 'id:1', match: 'similar' });
  assert.deepEqual(suggest('08:00 às 17:30', opts, false), { choice: 'skip', match: 'none' });
});

test('servidor e tela comparam nomes pela mesma regra', () => {
  for (const v of ['Promotor(a) de Vendas', ' ÇÃO  e  Ação ', 'RH/DP', '']) assert.equal(serverKey(v), nameKey(v));
  assert.equal(findByName([{ id: 1, name: 'Logística' }], 'LOGISTICA').id, 1);
  assert.equal(findByName([{ id: 1, name: '--' }], ''), null);
});
