import { api } from './api';
import { shouldRenewPromotorToken } from './promotor-session';

/** Renova o login de quem usa o app, para ele não vencer no meio do trabalho. */
export async function renewPromotorSession(): Promise<void> {
  const token = localStorage.getItem('promotor_token');
  if (!shouldRenewPromotorToken(token)) return;
  const res = await api<{ token: string | null }>('/api/promotor/session/renew', { method: 'POST', body: {}, silent: true }).catch(() => null);
  // Saiu ou trocou de conta enquanto a resposta não chegava: descarta.
  if (res?.token && localStorage.getItem('promotor_token') === token) localStorage.setItem('promotor_token', res.token);
}
