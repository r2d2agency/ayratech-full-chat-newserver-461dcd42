// Regras puras da fila offline (sem Dexie/React), testadas em
// tests/offline.test.ts.

import { queuedItemOwner } from './promotor-session.ts';

export const MAX_API_ATTEMPTS = 50;
export const TERMINAL_MARKER = '(não será reenviado automaticamente)';

export interface QueueItem {
  id?: number;
  url: string;
  method?: string;
  body?: any;
  status?: string;
  error?: string;
  attempts?: number;
  accountKey?: string | null;
  employeeId?: string | null;
  headers?: Record<string, string>;
}

export function isTerminalCall(call: QueueItem): boolean {
  return call.status === 'failed' &&
    ((call.attempts || 0) >= MAX_API_ATTEMPTS || !!call.error?.includes(TERMINAL_MARKER));
}

/** Fotos (localId) de que a chamada depende, no formato novo ou no antigo. */
export const uploadDepsOf = (call: { dependsOnUploadIds?: string[]; dependsOnUploadId?: string }): string[] =>
  call.dependsOnUploadIds?.length ? call.dependsOnUploadIds : (call.dependsOnUploadId ? [call.dependsOnUploadId] : []);

/**
 * Tira do envio uma foto que não existe mais no aparelho. Devolve null quando
 * não sobra foto nenhuma: a chamada não tem mais o que enviar.
 */
export function withoutPhoto(call: { body?: any; dependsOnUploadIds?: string[]; dependsOnUploadId?: string }, localId: string) {
  const ref = `local-file://${localId}`;
  const body = call.body || {};
  const all: string[] = Array.isArray(body.photos) && body.photos.length ? body.photos : (body.photo_url ? [body.photo_url] : []);
  const photos = all.filter((p) => p !== ref && p !== localId);
  if (!photos.length) return null;
  return {
    body: { ...body, photos, photo_url: photos[0] },
    dependsOnUploadIds: uploadDepsOf(call).filter((d) => d !== localId),
    dependsOnUploadId: undefined,
  };
}

export type FailureKind = 'network' | 'auth' | 'already_done' | 'retry' | 'rejected';

/** Decide o que fazer com uma chamada da fila que falhou. */
export function classifyFailure(url: string, status: number | undefined, response: any): FailureKind {
  if (typeof status !== 'number') return 'network';
  if (status === 401) return 'auth';
  // Gravado com o login de outro aplicativo: espera o login do colaborador.
  if (status === 403 && response?.error === 'Token inválido para este app') return 'auth';
  if (status === 408 || status === 425 || status === 429 || status >= 500) return 'retry';
  const code = response?.error_code || response?.code || response?.error;
  // A 1ª tentativa chegou ao servidor mas a resposta se perdeu: já está feito.
  if (url.endsWith('/checkin') && code === 'ROUTE_STATUS_NOT_ALLOWED' && response?.details?.checkin_at) return 'already_done';
  if (response?.retryable === true) return 'retry';
  // Dependem de outra ação do promotor; depois dela a chamada passa.
  if (code === 'PENDING_JUSTIFICATIONS' || code === 'CHECKIN_REQUIRED' || response?.error === 'checkin_required') return 'retry';
  return 'rejected';
}

const routeIdOf = (url: string) => url.match(/\/promotor\/routes\/([^/]+)\//)?.[1] || null;

/**
 * A ordem do trabalho precisa ser mantida no servidor: check-in → execução →
 * checkout da rota → checkout da loja → foto. Devolve a chamada que segura esta.
 */
export function findBlockingCall<T extends QueueItem>(call: T, all: T[]): T | undefined {
  // Celular compartilhado: o que é de um colega não segura o meu envio.
  const owner = queuedItemOwner(call);
  const mine = (o: T) => !owner || queuedItemOwner(o) === owner;
  const alive = all.filter((o) => o.id !== call.id && o.accountKey === call.accountKey && mine(o) && !isTerminalCall(o));
  const earlier = alive.filter((o) => (o.id || 0) < (call.id || 0));
  const routeId = routeIdOf(call.url);

  // Ponto: na ordem em que foi batido e depois do check-in (pode ser exigido).
  // Checkout espera o ponto, que pode exigir a visita ainda aberta.
  if (call.url.endsWith('/api/promotor/punch')) {
    return earlier.find((o) => o.url.endsWith('/api/promotor/punch') || o.url.endsWith('/checkin'));
  }
  if (/\/(checkout|pdv-checkout)$/.test(call.url)) {
    const punch = earlier.find((o) => o.url.endsWith('/api/promotor/punch'));
    if (punch) return punch;
  }

  if (routeId && !call.url.endsWith('/checkin')) {
    const checkin = earlier.find((o) => o.url.endsWith(`/promotor/routes/${routeId}/checkin`));
    if (checkin) return checkin;
  }

  if (call.url.includes('/promotor/executions/')) {
    return earlier.find((o) => o.url.endsWith('/checkin'));
  }

  // A foto ANTES espera o tipo de ponto: sem ele o servidor recusa de vez e a
  // foto seria pedida de novo.
  const before = call.url.match(/(\/promotor\/routes\/[^/]+\/categories\/[^/]+)\/photo$/);
  if (before) return earlier.find((o) => o.url.endsWith(`${before[1]}/point-type`));

  // A foto DEPOIS só sobe depois da foto ANTES da mesma categoria.
  const after = call.url.match(/(\/promotor\/routes\/[^/]+\/categories\/[^/]+)\/after-photo$/);
  if (after) return alive.find((o) => o.url.endsWith(`${after[1]}/photo`));

  if (routeId && call.url.endsWith(`/promotor/routes/${routeId}/checkout`)) {
    return alive.find((o) => o.url.includes(`/promotor/routes/${routeId}/categories/`) || o.url.endsWith(`/promotor/routes/${routeId}/photos`)) ||
      earlier.find((o) => o.url.includes('/promotor/executions/'));
  }

  if (call.url.endsWith('/promotor/pdv-checkout')) {
    // O servidor recusa de vez se outra marca da mesma loja ainda estiver aberta,
    // então espera todas as rotas desta loja. Outra loja não segura esta.
    return earlier.find((o) => /\/(checkin|checkout)$/.test(o.url) && !!routeIdOf(o.url) &&
      (!o.body?.pdv_id || !call.body?.pdv_id || String(o.body.pdv_id) === String(call.body.pdv_id)));
  }

  if (call.url.endsWith('/promotor/pdv-checkout/photo')) {
    return earlier.find((o) => o.url.endsWith('/promotor/pdv-checkout') && o.body?.pdv_id === call.body?.pdv_id);
  }
  return undefined;
}
