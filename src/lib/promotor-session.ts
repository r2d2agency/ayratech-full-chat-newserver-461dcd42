// Sessão do app do promotor. O token (JWT de 30 dias) fica no localStorage e
// precisa continuar valendo ao reabrir o app — inclusive sem internet.

export const PROMOTOR_AUTH_INVALID_EVENT = 'promotor-auth-invalid';

interface PromotorClaims { employeeId?: string; organizationId?: string; iat?: number; exp?: number }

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

/** Login com mais de um dia: hora de renovar, para não vencer aos 30 dias. */
export function shouldRenewPromotorToken(token: string | null | undefined, now = Date.now()): boolean {
  const iat = decodePromotorToken(token)?.iat;
  return typeof iat === 'number' && !isPromotorTokenExpired(token, now) && now - iat * 1000 > 24 * 60 * 60 * 1000;
}

export function invalidatePromotorSession(usedToken: string | null | undefined) {
  // Só derruba a sessão se o token recusado ainda é o atual.
  if (!usedToken || localStorage.getItem('promotor_token') !== usedToken) return;
  localStorage.removeItem('promotor_token');
  window.dispatchEvent(new CustomEvent(PROMOTOR_AUTH_INVALID_EVENT));
}

/**
 * Quem está usando o aparelho. Continua respondendo depois que a sessão vence
 * (o token é apagado, mas o último colaborador fica guardado).
 */
export function currentPromotorId(store: Pick<Storage, 'getItem'> = localStorage): string | null {
  const fromToken = decodePromotorToken(store.getItem('promotor_token'))?.employeeId;
  if (fromToken) return String(fromToken);
  const last = store.getItem('promotor_last_employee_id');
  if (last) return last;
  try { return JSON.parse(store.getItem('promotor_employee') || '{}')?.id || null; } catch { return null; }
}

/** Dono de um item da fila: o gravado nele ou, nos antigos, o do token. */
export function queuedItemOwner(item: { employeeId?: string | null; token?: string | null; headers?: Record<string, string> | null }): string | null {
  const token = item.token || String(item.headers?.Authorization || '').replace(/^Bearer /, '');
  return item.employeeId || decodePromotorToken(token)?.employeeId || null;
}

/**
 * Token para reenviar um item da fila: o atual, desde que seja o MESMO
 * colaborador que gravou o item. Um ponto batido logo depois de a sessão
 * vencer é gravado sem token válido ("null"); quem diz de quem ele é, nesse
 * caso, é o `owner`. Nunca envia o item de um colaborador em nome de outro.
 */
export function tokenForQueuedItem(captured: string | null | undefined, current: string | null | undefined, owner?: string | null): string | null {
  if (!captured && !owner) return current || null;
  if (!current || captured === current) return captured || null;
  const itemOwner = owner || decodePromotorToken(captured)?.employeeId;
  return itemOwner && itemOwner === decodePromotorToken(current)?.employeeId ? current : captured || null;
}
