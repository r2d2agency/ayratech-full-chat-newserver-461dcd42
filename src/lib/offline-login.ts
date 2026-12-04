// Login do promotor sem internet.
//
// A cada login com internet guardamos, no próprio aparelho, a sessão (token e
// perfil) criptografada com uma chave derivada do login + senha (PBKDF2 +
// AES-GCM). Sem rede, o mesmo login e a mesma senha abrem essa cópia; senha
// errada não decifra nada. A senha nunca é gravada.

const STORAGE_KEY = 'promotor_offline_logins';
const ITERATIONS = 120_000;
const MAX_ACCOUNTS = 5;

export interface OfflineSession { token: string; employee: any }

interface VaultRecord { v: 1; salt: string; iv: string; data: string; savedAt: number }

type Store = Pick<Storage, 'getItem' | 'setItem'>;

export function normalizeLogin(login: string): string {
  const raw = String(login || '').trim().toLowerCase();
  if (raw.includes('@')) return raw;
  const digits = raw.replace(/\D/g, '');
  return digits || raw;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

async function accountId(login: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`promotor:${normalizeLogin(login)}`));
  return toB64(new Uint8Array(digest));
}

async function deriveKey(login: string, password: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(`${normalizeLogin(login)}\u0000${password}`), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function sealSession(login: string, password: string, session: OfflineSession): Promise<VaultRecord> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(login, password, salt);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(session)));
  return { v: 1, salt: toB64(salt), iv: toB64(iv), data: toB64(new Uint8Array(data)), savedAt: Date.now() };
}

/** Abre a sessão guardada; null quando a senha não confere ou o registro está corrompido. */
export async function openSession(record: VaultRecord, login: string, password: string): Promise<OfflineSession | null> {
  try {
    const key = await deriveKey(login, password, fromB64(record.salt));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(record.iv) }, key, fromB64(record.data));
    const session = JSON.parse(dec.decode(plain));
    return session?.token ? session : null;
  } catch {
    return null;
  }
}

function readAll(store: Store): Record<string, VaultRecord> {
  try { return JSON.parse(store.getItem(STORAGE_KEY) || '{}') || {}; } catch { return {}; }
}

export async function saveOfflineLogin(login: string, password: string, session: OfflineSession, store: Store = localStorage): Promise<void> {
  if (!login || !password || !session?.token || typeof crypto?.subtle === 'undefined') return;
  const all = readAll(store);
  all[await accountId(login)] = await sealSession(login, password, session);
  // Mantém só os aparelhos/colaboradores mais recentes.
  const kept = Object.entries(all).sort((a, b) => b[1].savedAt - a[1].savedAt).slice(0, MAX_ACCOUNTS);
  store.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
}

export type OfflineLoginResult =
  | { ok: true; session: OfflineSession }
  | { ok: false; reason: 'unknown_login' | 'wrong_password' | 'unsupported' };

export async function tryOfflineLogin(login: string, password: string, store: Store = localStorage): Promise<OfflineLoginResult> {
  if (typeof crypto?.subtle === 'undefined') return { ok: false, reason: 'unsupported' };
  const record = readAll(store)[await accountId(login)];
  if (!record) return { ok: false, reason: 'unknown_login' };
  const session = await openSession(record, login, password);
  return session ? { ok: true, session } : { ok: false, reason: 'wrong_password' };
}

/** Há alguma sessão guardada para login sem internet neste aparelho? */
export function hasOfflineLogin(store: Store = localStorage): boolean {
  return Object.keys(readAll(store)).length > 0;
}

/**
 * Falha de rede de verdade (sem resposta do servidor). No iPhone o
 * navigator.onLine costuma dizer "online" mesmo sem sinal no PDV.
 */
export function isNetworkFailure(err: unknown): boolean {
  return err instanceof TypeError || /network|failed to fetch|load failed|internet/i.test(String((err as any)?.message || ''));
}
