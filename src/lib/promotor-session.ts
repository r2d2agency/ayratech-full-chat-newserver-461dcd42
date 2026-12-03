// Sessão do app do promotor. O token (JWT de 30 dias) fica no localStorage e
// precisa continuar valendo ao reabrir o app — inclusive sem internet.

export const PROMOTOR_AUTH_INVALID_EVENT = 'promotor-auth-invalid';

interface PromotorClaims { employeeId?: string; organizationId?: string; exp?: number }

export function decodePromotorToken(token: string | null | undefined): PromotorClaims | null {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
  } catch {
    return null;
  }
}

export function isPromotorTokenExpired(token: string | null | undefined, now = Date.now()): boolean {
  const claims = decodePromotorToken(token);
  if (!claims) return true;
  return typeof claims.exp === 'number' && claims.exp * 1000 <= now;
}

/**
 * Tela inicial da sessão salva, ou null se o promotor precisa entrar de novo.
 * Offline, um token vencido ainda abre o app: o trabalho fica na fila e o
 * login é pedido quando a internet voltar.
 */
export function getPromotorSessionPath(online = navigator.onLine): string | null {
  const token = localStorage.getItem('promotor_token');
  if (!decodePromotorToken(token)) return null;
  if (online && isPromotorTokenExpired(token)) return null;
  let employee: any = {};
  try { employee = JSON.parse(localStorage.getItem('promotor_employee') || '{}') || {}; } catch { /* sem perfil salvo */ }
  // Troca obrigatória de senha pendente: passa pelo login normalmente.
  if (employee.force_password_change) return null;
  if (employee?.agency?.uses_merchandising === false || employee?.is_access_only) return '/acesso/promotor/home';
  return '/promotor/home';
}

export function invalidatePromotorSession(usedToken: string | null | undefined) {
  // Só derruba a sessão se o token recusado ainda é o atual.
  if (!usedToken || localStorage.getItem('promotor_token') !== usedToken) return;
  localStorage.removeItem('promotor_token');
  window.dispatchEvent(new CustomEvent(PROMOTOR_AUTH_INVALID_EVENT));
}

/**
 * Token para reenviar um item da fila. Vale o token de quando o item foi
 * gravado; se ele venceu, usa o atual — desde que seja o MESMO colaborador.
 */
export function tokenForQueuedItem(captured: string | null | undefined, current: string | null | undefined): string | null {
  if (!captured) return current || null;
  if (!current || captured === current) return captured;
  const a = decodePromotorToken(captured);
  const b = decodePromotorToken(current);
  return a?.employeeId && a.employeeId === b?.employeeId ? current : captured;
}
