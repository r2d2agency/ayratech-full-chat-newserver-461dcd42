import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveOfflineLogin, tryOfflineLogin, normalizeLogin, isNetworkFailure } from '../src/lib/offline-login.ts';

const memoryStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, raw: m };
};

const session = { token: 'header.payload.sig', employee: { id: 'e1', full_name: 'Promotor' } };

test('login sem internet abre a sessão com o mesmo CPF e senha', async () => {
  const store = memoryStore();
  await saveOfflineLogin('123.456.789-00', 'segredo1', session, store);
  const r = await tryOfflineLogin('12345678900', 'segredo1', store);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.session, session);
});

test('senha errada não abre nada e a senha não fica gravada', async () => {
  const store = memoryStore();
  await saveOfflineLogin('Fulano@Email.com', 'segredo1', session, store);
  assert.deepEqual(await tryOfflineLogin('fulano@email.com', 'outra', store), { ok: false, reason: 'wrong_password' });
  const saved = [...store.raw.values()].join('');
  assert.ok(!saved.includes('segredo1') && !saved.includes('header.payload.sig'));
});

test('login que nunca entrou com internet neste aparelho', async () => {
  const store = memoryStore();
  await saveOfflineLogin('11111111111', 'a', session, store);
  assert.deepEqual(await tryOfflineLogin('22222222222', 'a', store), { ok: false, reason: 'unknown_login' });
});

test('normaliza CPF e e-mail; reconhece falha de rede', () => {
  assert.equal(normalizeLogin(' 123.456.789-00 '), '12345678900');
  assert.equal(normalizeLogin('A@B.COM'), 'a@b.com');
  assert.equal(isNetworkFailure(new TypeError('Load failed')), true);
  assert.equal(isNetworkFailure(new Error('Senha incorreta')), false);
});
