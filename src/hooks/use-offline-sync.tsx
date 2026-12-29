import { createContext, useContext, useState, useEffect, useCallback, useRef, type ReactNode, useSyncExternalStore } from 'react';
import { db, type PendingApiCall, type PendingUpload, reopenOfflineDb } from '@/lib/offline-db';
import { api, API_URL, getAuthToken } from '@/lib/api';

import { logger } from '@/lib/logger';
import { onlineManager } from '@tanstack/react-query';
import { forgetLocalEvidence } from '@/lib/route-evidence';
import { MAX_API_ATTEMPTS, classifyFailure, findBlockingCall, isTerminalCall, uploadDepsOf, withoutPhoto } from '@/lib/offline-queue-rules';
import { clearActionForCall } from '@/lib/offline-actions';
import { currentPromotorId, decodePromotorToken, invalidatePromotorSession, isPromotorTokenExpired, queuedItemOwner, tokenForQueuedItem } from '@/lib/promotor-session';

// navigator.onLine do iOS diz 'online' em Wi-Fi sem internet. Distingue 'sem
// rede de verdade' (não é culpa da foto) de uma falha daquele envio.
async function isServerReachable() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    await fetch(`${API_URL}/health`, { cache: 'no-store', mode: 'no-cors', signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function getCurrentOfflineAccountKey() {
  if (typeof window === 'undefined') return null;
  const userId = localStorage.getItem('user_id') || localStorage.getItem('promotor_employee_id') || localStorage.getItem('employee_id');
  const organizationId = localStorage.getItem('organization_id') || localStorage.getItem('org_id') || '';
  const authDomain = localStorage.getItem('auth_type') || 'promotor';
  return userId ? `${authDomain}:${organizationId}:${userId}` : null;
}

function getCurrentOfflineToken() {
  return (
    localStorage.getItem('promotor_token') ||
    getAuthToken() ||
    localStorage.getItem('agency_auth_token') ||
    localStorage.getItem('supermarket_auth_token') ||
    localStorage.getItem('network_auth_token')
  );
}

async function readResponseError(response: Response) {
  const fallback = `Falha no envio (${response.status})`;
  try {
    const text = await response.text();
    if (!text) return fallback;
    try {
      const parsed = JSON.parse(text);
      return parsed?.error || parsed?.message || fallback;
    } catch {
      return text.slice(0, 300);
    }
  } catch {
    return fallback;
  }
}

// Depois de tantas tentativas automáticas seguidas falhando, paramos de
// insistir sozinhos (a cada 30s) numa foto que aparentemente nunca vai
// conseguir subir daquele aparelho — ela fica visível como "Falhou" na
// galeria, com um botão para descartar ou (via "Reenviar" manual) tentar de
// novo do zero. Sem esse limite, uma foto permanentemente quebrada (ex.:
// algum bloqueio de rede específico daquele envio) ficava repetindo o mesmo
// erro genérico pra sempre, sem nenhum jeito de destravar a fila.
const MAX_UPLOAD_ATTEMPTS = 6;
const UPLOAD_GAVE_UP = 'parou de tentar sozinho';
// Uma requisição da fila sem resposta não pode segurar a sincronização.
const QUEUE_CALL_TIMEOUT_MS = 60_000;
// Sincronização sem nenhum avanço por esse tempo é considerada travada.
const SYNC_STALL_MS = 150_000;
const RETRY_BASE_MS = 5000;
const RETRY_MAX_MS = 5 * 60 * 1000;

// Reseta o status de fotos travadas em 'uploading'/'failed' para 'pending'.
// modify() em lote roda numa única transação: se UM registro estiver
// corrompido (ex.: um Blob antigo ilegível no Safari, de antes da foto
// passar a ser guardada como ArrayBuffer), a transação inteira falha e
// NENHUM item é resetado — travando a sincronização por completo, até para
// fotos novas e saudáveis, sem gerar nenhum erro visível no fluxo normal.
// Por isso, quando o lote falha, cai para um reset item a item — o que
// isola e remove só o registro irrecuperável.
//
// `force` (clique manual em "Reenviar"): reseta e zera as tentativas de
// TODOS os itens, mesmo os que já bateram o limite — é um pedido explícito
// do usuário, diferente do retry automático silencioso.
async function resetStuckUploads(force = false, accountKey: string | null = getCurrentOfflineAccountKey()) {
  const withinLimit = (u: PendingUpload) => force || !u.error?.includes(UPLOAD_GAVE_UP);
  // Pedido manual: tenta já, sem esperar o intervalo entre tentativas.
  const forced = { status: 'pending' as const, attempts: 0, retryAt: undefined, error: undefined };
  try {
    await db.pending_uploads
      .where('status').anyOf('failed', 'uploading', ...(force ? ['pending'] : []))
      .and((u) => u.accountKey === accountKey && withinLimit(u))
      .modify(force ? forced : { status: 'pending' });
    return;
  } catch (err: any) {
    logger.warn('[OfflineSync] Reset em lote de fotos falhou, tentando item a item', { error: err?.message });
  }

  const stuck = (await db.pending_uploads.where('status').anyOf('failed', 'uploading').toArray()).filter(item => item.accountKey === accountKey);
  for (const item of stuck) {
    if (!item.id || !withinLimit(item)) continue;
    try {
      await db.pending_uploads.update(item.id, force ? forced : { status: 'pending' });
    } catch (err: any) {
      // Esse registro específico está corrompido e nunca vai conseguir
      // sincronizar (o dado armazenado no aparelho está ilegível) — melhor
      // remover e avisar do que travar a fila pra sempre.
      logger.error('[OfflineSync] Foto irrecuperável neste aparelho, removida da fila', {
        id: item.id,
        localId: item.localId,
        fileName: item.fileName,
        error: err?.message,
      });
      await db.pending_uploads.delete(item.id).catch(() => {});

      // Chamadas de API que dependem dessa foto nunca vão resolver a
      // referência local (ela nunca vai existir no servidor) — sem isso,
      // ficariam reenfileiradas pra sempre esperando um upload que não vai
      // acontecer.
      const stuckCalls = (await db.pending_api_calls.toArray()).filter(call =>
        call.accountKey === accountKey && (call.dependsOnUploadIds?.includes(item.localId) || call.dependsOnUploadId === item.localId)
      );
      for (const call of stuckCalls) {
        if (!call.id) continue;
        await db.pending_api_calls.update(call.id, {
          status: 'failed',
          error: 'Foto não pôde ser recuperada neste aparelho — registre novamente.',
        }).catch(() => {});
      }
    }
  }
}

/**
 * A foto não existe mais no aparelho (descartada ou ilegível). Sem isto o envio
 * que dependia dela ficava "aguardando foto" para sempre, contando como pendente
 * e segurando a conclusão da rota. Na foto de categoria, a tela volta a pedir.
 */
async function releaseCallsOfMissingPhoto(localId: string) {
  const calls = (await db.pending_api_calls.toArray()).filter((c) => !isTerminalCall(c) && uploadDepsOf(c).includes(localId));
  for (const call of calls) {
    const m = call.url.match(/\/promotor\/routes\/([^/]+)\/categories\/([^/]+)\/(photo|after-photo)$/);
    if (m) {
      const rest = withoutPhoto(call, localId);
      if (rest) { await db.pending_api_calls.update(call.id!, { ...rest, status: 'pending', error: undefined }); continue; }
      await db.pending_api_calls.delete(call.id!);
      await forgetLocalEvidence(m[1], [{ kind: m[3] === 'photo' ? 'before' : 'after', category_id: m[2], route_brand_id: call.body?.route_brand_id || null }]);
      continue;
    }
    await db.pending_api_calls.update(call.id!, {
      status: 'failed',
      attempts: MAX_API_ATTEMPTS,
      error: 'A foto deste envio não está mais no aparelho. Registre novamente. (não será reenviado automaticamente)',
    });
  }
}

const SYNC_LEASE_NAME = 'offline-sync';
const SYNC_LEASE_TTL_MS = 45_000;
const SYNC_OWNER_ID = typeof crypto !== 'undefined' && crypto.randomUUID
  ? crypto.randomUUID()
  : `tab_${Date.now()}_${Math.random().toString(36).slice(2)}`;

async function acquireSyncLease(accountKey: string | null) {
  const now = Date.now();
  return db.transaction('rw', db.sync_leases, async () => {
    const current = await db.sync_leases.get(SYNC_LEASE_NAME);
    if (current && current.expiresAt > now && current.ownerId !== SYNC_OWNER_ID) return false;
    await db.sync_leases.put({
      name: SYNC_LEASE_NAME,
      ownerId: SYNC_OWNER_ID,
      accountKey,
      acquiredAt: current?.ownerId === SYNC_OWNER_ID ? current.acquiredAt : now,
      expiresAt: now + SYNC_LEASE_TTL_MS,
    });
    return true;
  });
}

async function renewSyncLease(accountKey: string | null) {
  const lease = await db.sync_leases.get(SYNC_LEASE_NAME);
  if (!lease || lease.ownerId !== SYNC_OWNER_ID || lease.accountKey !== accountKey) return false;
  await db.sync_leases.update(SYNC_LEASE_NAME, { expiresAt: Date.now() + SYNC_LEASE_TTL_MS });
  return true;
}

async function releaseSyncLease() {
  const lease = await db.sync_leases.get(SYNC_LEASE_NAME);
  if (lease?.ownerId === SYNC_OWNER_ID) await db.sync_leases.delete(SYNC_LEASE_NAME);
}

async function resetStuckApiCalls(force = false) {
  if (force) {
    // Pedido manual: o que ainda pode ser reenviado vai agora, sem esperar.
    await db.pending_api_calls
      .filter((call) => (call.attempts || 0) < MAX_API_ATTEMPTS && !call.error?.includes('(não será reenviado automaticamente)') && !!call.retryAt)
      .modify({ retryAt: undefined })
      .catch(() => {});
  }
  try {
    await db.pending_api_calls
      .where('status').anyOf('failed', 'processing')
      .and((call) => (call.attempts || 0) < MAX_API_ATTEMPTS && !call.error?.includes('(não será reenviado automaticamente)') && (!call.retryAt || call.retryAt <= Date.now()))
      .modify({ status: 'pending' });
    return;
  } catch (err: any) {
    logger.warn('[OfflineSync] Reset em lote de chamadas de API falhou, tentando item a item', { error: err?.message });
  }

  const stuck = await db.pending_api_calls.where('status').anyOf('failed', 'processing').toArray();
  for (const item of stuck) {
    if (!item.id || (item.attempts || 0) >= MAX_API_ATTEMPTS || item.error?.includes('(não será reenviado automaticamente)') || (item.retryAt && item.retryAt > Date.now())) continue;
    try {
      await db.pending_api_calls.update(item.id, { status: 'pending' });
    } catch (err: any) {
      logger.error('[OfflineSync] Chamada de API irrecuperável, removida da fila', {
        id: item.id,
        url: item.url,
        error: err?.message,
      });
      await db.pending_api_calls.delete(item.id).catch(() => {});
    }
  }
}

export function useOnlineStatus() {
  return useConnectivity().isOnline;
}

function useConnectivity() {
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const markOnline = useCallback(() => {
    setIsOnline(true);
    onlineManager.setOnline(true);
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      logger.info('connectivity_changed', { event_name: 'connectivity_changed', state: 'online', online: true });
      setIsOnline(true);
    };
    const handleOffline = () => {
      logger.warn('connectivity_changed', { event_name: 'connectivity_changed', state: 'offline', online: false });
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // O app instalado no iPhone nem sempre recebe o evento 'online' (ex.: a
  // internet volta com o app em segundo plano). Sem isso o app continuava
  // "offline" e as fotos só subiam depois de fechar e abrir o app. Enquanto
  // estiver offline, testa o servidor a cada 15s e ao voltar para a tela.
  useEffect(() => {
    if (isOnline) return;
    let alive = true;
    let probing = false;
    const probe = async () => {
      if (probing || document.visibilityState === 'hidden') return;
      probing = true;
      try {
        if (await isServerReachable() && alive) {
          logger.info('connectivity_changed', { event_name: 'connectivity_changed', state: 'online', online: true, via: 'probe' });
          setIsOnline(true);
          // As telas (React Query) também voltam a atualizar.
          onlineManager.setOnline(true);
        }
      } finally {
        probing = false;
      }
    };
    const timer = setInterval(probe, 15000);
    const onVisible = () => { if (document.visibilityState === 'visible') void probe(); };
    document.addEventListener('visibilitychange', onVisible);
    void probe();
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isOnline]);

  return { isOnline, markOnline };
}

// A lógica completa fica aqui, numa função interna — useOfflineSync() (a API
// pública, no fim do arquivo) só decide se cria uma instância nova ou reusa
// a instância compartilhada do OfflineSyncProvider.
// Uma trava só para o app inteiro. A tela da rota, o cabeçalho e cada troca de
// tela criam uma instância deste hook; com a trava em cada uma, elas rodavam
// juntas, devolviam à fila o que a outra estava enviando e mandavam tudo em
// dobro (409 "já está sendo processada" e fotos que nunca terminavam).
const syncingRef = { current: false };
const syncProgressAtRef = { current: 0 };
const syncRunRef = { current: 0 };
const rerunRef: { current: false | 'auto' | 'force' } = { current: false };

type SyncView = { isSyncing: boolean; progress: { total: number; done: number; failed: number } };
let syncView: SyncView = { isSyncing: false, progress: { total: 0, done: 0, failed: 0 } };
const syncViewListeners = new Set<() => void>();
const showSync = (next: Partial<SyncView>) => {
  syncView = { ...syncView, ...next };
  syncViewListeners.forEach((l) => l());
};
const setIsSyncing = (isSyncing: boolean) => showSync({ isSyncing });
const setSyncProgress = (p: SyncView['progress'] | ((prev: SyncView['progress']) => SyncView['progress'])) =>
  showSync({ progress: typeof p === 'function' ? p(syncView.progress) : p });
const subscribeSyncView = (l: () => void) => { syncViewListeners.add(l); return () => { syncViewListeners.delete(l); }; };

function useOfflineSyncState() {
  const { isSyncing, progress: syncProgress } = useSyncExternalStore(subscribeSyncView, () => syncView);
  const { isOnline, markOnline } = useConnectivity();
  // Último avanço da sincronização em curso (para detectar uma rodada travada).
  const [localFileUrls, setLocalFileUrls] = useState<Record<string, string>>({});
  const urlsToRevoke = useRef<Set<string>>(new Set());

  // Helper to get actual blob URL from localId
  const getLocalFileUrl = useCallback(async (localId: string) => {
    // If we already have a URL for this localId in state, use it
    if (localFileUrls[localId]) return localFileUrls[localId];
    
    // Check if we have a URL for this localId in the ref (already created but not yet in state)
    // Actually, state is better for reactivity.
    
    const upload = await db.pending_uploads.where('localId').equals(localId).first();
    const blob = upload?.fileData
      ? new Blob([upload.fileData], { type: upload.fileType || 'application/octet-stream' })
      : upload?.file;
    if (blob) {
      const url = URL.createObjectURL(blob);
      urlsToRevoke.current.add(url);
      
      // Update state and return the URL immediately
      setLocalFileUrls(prev => {
        const next = { ...prev, [localId]: url };
        return next;
      });
      return url;
    }
    return null;
  }, [localFileUrls]);

  // Cleanup blob URLs on unmount
  useEffect(() => {
    return () => {
      urlsToRevoke.current.forEach(url => URL.revokeObjectURL(url));
      urlsToRevoke.current.clear();
    };
  }, []);

  const sync = useCallback(async (options?: { force?: boolean }) => {
    const force = options?.force === true;
    if (!isOnline) {
      // Toque manual em "Reenviar": o iPhone às vezes não avisa que a internet
      // voltou. Testa o servidor e, se responder, envia na hora.
      if (!force || !(await isServerReachable())) return;
      markOnline();
    }
    // Ref-based lock: state (`isSyncing`) fica desatualizado em closures e
    // permite execuções paralelas de sync() que duplicam uploads.
    if (syncingRef.current) {
      const stalled = Date.now() - syncProgressAtRef.current > SYNC_STALL_MS;
      if (!stalled) {
        // Entrou item novo durante o envio: roda de novo ao terminar.
        rerunRef.current = force || rerunRef.current === 'force' ? 'force' : 'auto';
        return;
      }
      // A rodada anterior ficou presa (o iPhone suspendeu uma conexão): começa
      // outra. Os envios usam chave de idempotência, então não duplicam.
      logger.warn('[OfflineSync] Sincronização anterior travada, reiniciando');
    }
    syncingRef.current = true;
    syncProgressAtRef.current = Date.now();
    const myRun = ++syncRunRef.current;
    setIsSyncing(true);
    const accountKey = getCurrentOfflineAccountKey();
    const leaseAcquired = await acquireSyncLease(accountKey).catch(async (err: any) => {
      // iOS fechou o IndexedDB em segundo plano: reabre; a próxima rodada envia.
      logger.warn('[OfflineSync] IndexedDB indisponível, reabrindo', { error: err?.message });
      await reopenOfflineDb().catch(() => {});
      return false;
    });
    if (!leaseAcquired) {
      syncingRef.current = false;
      setIsSyncing(false);
      return;
    }

    const leaseHeartbeat = window.setInterval(() => {
      // Rodada presa não renova o lease: outra pode assumir.
      if (Date.now() - syncProgressAtRef.current <= SYNC_STALL_MS) void renewSyncLease(accountKey);
    }, Math.floor(SYNC_LEASE_TTL_MS / 3));
    const progressed = () => { syncProgressAtRef.current = Date.now(); };

    try {
    // Recupera itens travados em 'uploading'/'processing' de execuções anteriores
    // e reprocessa também os 'failed' — retry automático a cada sync.
    //
    // modify() em lote roda numa única transação: se UM registro estiver
    // corrompido (ex.: um Blob antigo ilegível no Safari, de antes da foto
    // passar a ser guardada como ArrayBuffer), a transação inteira falha e
    // NENHUM item é resetado — travando a sincronização por completo, até
    // para fotos novas e saudáveis, sem gerar nenhum erro visível no fluxo
    // normal (só nos logs). Por isso cada tabela cai para um reset item a
    // item quando o lote falha, removendo (e avisando) só o registro
    // irrecuperável em vez de travar todo mundo.
    await resetStuckUploads(force, accountKey);
    await resetStuckApiCalls(force);

    const now = Date.now();
    const pendingUploads = (await db.pending_uploads.where('status').equals('pending').toArray())
      .filter(upload => upload.accountKey === accountKey && (!upload.retryAt || upload.retryAt <= now));
    const pendingCalls = (await db.pending_api_calls.where('status').equals('pending').toArray())
      .filter(call => call.accountKey === accountKey && (!call.retryAt || call.retryAt <= now));

    const totalItems = pendingUploads.length + pendingCalls.length;
    setSyncProgress({ total: totalItems, done: 0, failed: 0 });

    if (totalItems === 0) {
      // Fila vazia: nenhum estado local pode continuar valendo sobre o servidor.
      if ((await db.pending_api_calls.count()) === 0) await db.offline_action_states.clear();
      return;
    }

    // Remove mapeamentos antigos somente quando nenhuma chamada pendente
    // depende deles. Caso contrário, a chamada ficaria presa em local-file://
    // depois de três dias offline.
    const threeDaysAgo = Date.now() - (3 * 24 * 60 * 60 * 1000);
    const dependentUploadIds = new Set(
      (await db.pending_api_calls.toArray())
        .flatMap(call => call.dependsOnUploadIds?.length ? call.dependsOnUploadIds : (call.dependsOnUploadId ? [call.dependsOnUploadId] : [])),
    );
    const oldMappings = await db.upload_mappings.where('timestamp').below(threeDaysAgo).toArray();
    for (const mapping of oldMappings) {
      if (!dependentUploadIds.has(mapping.localId)) {
        await db.upload_mappings.delete(mapping.localId);
      }
    }

    logger.info('[OfflineSync] Iniciando sincronização', { 
      uploads: pendingUploads.length, 
      calls: pendingCalls.length 
    });

    // 1. Process Uploads (concorrência limitada — #5)
    const UPLOAD_CONCURRENCY = 3;
    // Com muitas fotos e internet lenta, os checklists só saíam depois de tentar
    // todas elas. Agora vai em partes: algumas fotos, os envios já prontos, e segue.
    const UPLOADS_PER_ROUND = 6;
    let networkDown = false;
    let slowNetwork = false;
    const processOneUpload = async (upload: typeof pendingUploads[number]) => {
      try {
        // Claim atômico: só processa se ainda estiver 'pending'.
        // modify() retorna o número de linhas alteradas — se 0, outro
        // processo já pegou este upload e devemos ignorar.
        const claimed = await db.pending_uploads
          .where('id').equals(upload.id!)
          .and(u => u.status === 'pending')
          .modify({ status: 'uploading' });
        if (claimed === 0) {
          logger.info('[OfflineSync] Upload já reivindicado por outra execução', { id: upload.id });
          return;
        }

        // Se já existe mapeamento (upload anterior concluído mas a linha
        // não foi apagada por qualquer motivo), apenas limpa e sai.
        const existing = await db.upload_mappings.get(upload.localId);
        if (existing) {
          await db.pending_uploads.delete(upload.id!);
          return;
        }

        // Monta o Blob direto do ArrayBuffer e manda pro FormData assim mesmo
        // (sem embrulhar num File extra) — um passo a menos de cópia em
        // memória, o que importa em aparelhos mais fracos como o iPhone XR.
        // FormData.append(name, blob, filename) já manda o nome do arquivo
        // sem precisar de um objeto File de verdade.
        const blob = upload.fileData
          ? new Blob([upload.fileData], { type: upload.fileType || 'application/octet-stream' })
          : upload.file;
        if (!blob || (typeof blob.size === 'number' && blob.size <= 0)) {
          throw new Error('Arquivo offline não está mais disponível neste aparelho');
        }

        const formData = new FormData();
        formData.append('file', blob, upload.fileName);
        // Use o token capturado quando a foto foi enfileirada. Usar o token
        // atualmente armazenado poderia enviar uma foto do usuário A para a
        // conta do usuário B após logout/login antes da sincronização.
        const currentAccount = getCurrentOfflineAccountKey();
        if (upload.accountKey && currentAccount && upload.accountKey !== currentAccount) {
          await db.pending_uploads.update(upload.id!, { status: 'failed', error: 'Foto pertence a outra conta. Entre com o usuário original para sincronizar.' });
          return;
        }
        const authToken = tokenForQueuedItem(upload.token, localStorage.getItem('promotor_token'),
          // Foto enviada pelo painel, no mesmo navegador, continua com o login do painel.
          decodePromotorToken(upload.token) ? null : queuedItemOwner(upload));

        const uploadStartedAt = Date.now();
        // Upload com timeout: o Safari/iOS encerra a conexão silenciosamente
        // (Load failed, sem resposta HTTP) quando demora demais ou muda de rede.
        // Sem timeout o fetch ficaria travado para sempre no pending.
        const controller = new AbortController();
        const uploadTimeout = setTimeout(() => controller.abort(), 120_000);
        const response = await fetch(`${API_URL}/api/uploads`, {
          method: 'POST',
          headers: {
            ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}),
            // Chave de idempotência: mesmo se um retry de rede reenviar,
            // o cliente reconhece o mesmo upload lógico. Backend pode
            // opcionalmente honrar para deduplicar server-side.
            'X-Idempotency-Key': upload.localId,
          },
          body: formData,
          signal: controller.signal,
        });
        clearTimeout(uploadTimeout);
        const uploadDurationMs = Date.now() - uploadStartedAt;
        if (uploadDurationMs > 8000) {
          logger.warn('[OfflineSync] Upload demorou mais que o esperado', {
            id: upload.id,
            duration_ms: uploadDurationMs,
            file_size_kb: Math.round((blob.size || 0) / 1024),
          });
        }

        if (!response.ok) {
          const errorMessage = await readResponseError(response);
          throw Object.assign(new Error(`${errorMessage} [upload ${response.status}]`), { status: response.status });
        }

        const result = await response.json();
        if (!result?.file?.url || typeof result.file.url !== 'string') {
          throw new Error('Resposta inválida do servidor ao enviar a foto');
        }
        let fileUrl = result.file.url;
        if (fileUrl.startsWith('/') && API_URL) {
          fileUrl = `${API_URL}${fileUrl}`;
        }

        logger.info('[OfflineSync] Upload concluído, salvando mapeamento', { localId: upload.localId, url: fileUrl });

        // Save to persistent mapping so future API calls can resolve it
        await db.upload_mappings.put({ localId: upload.localId, serverUrl: fileUrl, timestamp: Date.now(), accountKey: upload.accountKey ?? accountKey });

        // CRITICAL: Update all currently pending API calls that might use this localId
        const callsToUpdate = await db.pending_api_calls.toArray();
        const fullLocalRef = `local-file://${upload.localId}`;

        for (const call of callsToUpdate) {
          let bodyChanged = false;

          const updateBodyRefs = (obj: any): any => {
            if (typeof obj === 'string') {
              if (obj === fullLocalRef || obj === upload.localId) {
                bodyChanged = true;
                return fileUrl;
              }
              return obj;
            }
            if (Array.isArray(obj)) return obj.map(updateBodyRefs);
            if (obj !== null && typeof obj === 'object') {
              const newObj: any = {};
              for (const key in obj) {
                newObj[key] = updateBodyRefs(obj[key]);
              }
              return newObj;
            }
            return obj;
          };

          const newBody = updateBodyRefs(call.body);
          if (bodyChanged) {
            await db.pending_api_calls.update(call.id!, { body: newBody });
          }
        }

        await db.pending_uploads.delete(upload.id!);
        progressed();
        setSyncProgress(p => ({ ...p, done: p.done + 1 }));
      } catch (err: any) {
        // Sem rede ou sessão vencida não é defeito da foto: não gasta tentativa.
        const noNetwork = typeof err?.status !== 'number' && (err?.name === 'TypeError' || err?.name === 'AbortError')
          && !(await isServerReachable());
        if (noNetwork || err?.status === 401) {
          if (noNetwork) networkDown = true;
          await db.pending_uploads.update(upload.id!, {
            status: 'pending',
            error: noNetwork ? 'Aguardando internet para enviar.' : 'Sessão expirada. Entre novamente para enviar.',
          });
          return;
        }
        // Falhou, mas a rodada anda: não é uma sincronização travada.
        progressed();
        if (typeof err?.status !== 'number') slowNetwork = true;
        const attempts = (upload.attempts || 0) + 1;
        // Só desiste sozinho quando o servidor recusa a foto (4xx). Falha de
        // rede ou do servidor continua tentando, no máximo a cada 5 minutos —
        // antes a foto parava após 6 falhas na volta da internet e não subia.
        const refused = typeof err?.status === 'number' && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
        const cappedOut = refused && attempts >= MAX_UPLOAD_ATTEMPTS;
        logger.error('[OfflineSync] Erro no upload', {
          id: upload.id,
          error: err.message,
          attempts,
          cappedOut,
          fileSizeKb: Math.round((upload.fileData?.byteLength || upload.file?.size || 0) / 1024),
        });
        await db.pending_uploads.update(upload.id!, {
          status: 'failed',
          attempts,
          retryAt: cappedOut ? undefined : Date.now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1)),
          error: cappedOut
            ? `${err.message} — falhou ${attempts}x, ${UPLOAD_GAVE_UP}. Toque em "Reenviar" ou descarte a foto.`
            : err.message,
        });
        setSyncProgress(p => ({ ...p, failed: p.failed + 1 }));
      }
    };

    // Processa em "lotes" do tamanho de UPLOAD_CONCURRENCY
    // Depois de uma falha de conexão, uma foto por vez: três juntas dividiam a
    // internet fraca e nenhuma terminava dentro do tempo.
    let sent = 0;
    while (sent < pendingUploads.length && sent < UPLOADS_PER_ROUND && !networkDown) {
      const slice = pendingUploads.slice(sent, sent + (slowNetwork ? 1 : UPLOAD_CONCURRENCY));
      sent += slice.length;
      await Promise.all(slice.map(processOneUpload));
    }
    if (!networkDown && sent < pendingUploads.length) rerunRef.current ||= 'auto';


    // Refresh pending calls list since we might have updated them
    const updatedPendingCalls = networkDown ? [] : (await db.pending_api_calls.where('status').equals('pending').toArray())
      .filter(call => call.accountKey === accountKey && (!call.retryAt || call.retryAt <= Date.now()))
      .sort((a, b) => (a.id || 0) - (b.id || 0));

    // Load only mappings from the active account to prevent cross-account refs.
    const allMappings = (await db.upload_mappings.toArray())
      .filter(mapping => !mapping.accountKey || mapping.accountKey === accountKey);
    const mappingMap = new Map(allMappings.map(m => [m.localId, m.serverUrl]));

    // 2. Process API Calls
    for (const call of updatedPendingCalls) {
      let sentToken: string | null = null;
      try {
        // Mantém a ordem check-in → execução → checkout (offline-queue-rules).
        if (findBlockingCall(call, await db.pending_api_calls.toArray())) continue;
        // Reivindicação condicional: outra instância/aba pode ter lido a
        // mesma chamada antes desta. Só a instância que ainda encontrar
        // status=pending pode processá-la.
        if (call.accountKey && getCurrentOfflineAccountKey() && call.accountKey !== getCurrentOfflineAccountKey()) {
          await db.pending_api_calls.update(call.id!, { status: 'failed', error: 'Operação pertence a outra conta. Entre com o usuário original para sincronizar.' });
          continue;
        }
        const claimed = await db.pending_api_calls
          .where('id').equals(call.id!)
          .and(item => item.status === 'pending')
          .modify({ status: 'processing' });
        if (claimed !== 1) continue;

        // Resolve any local-file references using the mapping map
        const resolveRefs = (obj: any): any => {
          if (typeof obj === 'string') {
            if (obj.startsWith('local-file://')) {
              const lid = obj.replace('local-file://', '');
              return mappingMap.get(lid) || obj;
            }
            return mappingMap.get(obj) || obj;
          }
          if (Array.isArray(obj)) return obj.map(resolveRefs);
          if (obj !== null && typeof obj === 'object') {
            const newObj: any = {};
            for (const key in obj) {
              newObj[key] = resolveRefs(obj[key]);
            }
            return newObj;
          }
          return obj;
        };

        const missingDependencies = uploadDepsOf(call).filter(localId => !mappingMap.has(localId));
        if (missingDependencies.length > 0) {
          let gone = false;
          for (const localId of missingDependencies) {
            // Nesta ordem: o envio grava o mapeamento antes de apagar a foto.
            if (await db.pending_uploads.where('localId').equals(localId).count()) continue;
            if (await db.upload_mappings.get(localId)) continue;
            logger.warn('[OfflineSync] Foto do envio não existe mais no aparelho', { url: call.url, localId });
            await db.pending_api_calls.update(call.id!, { status: 'pending' });
            await releaseCallsOfMissingPhoto(localId);
            gone = true;
          }
          if (gone) { rerunRef.current ||= 'auto'; continue; }
          await db.pending_api_calls.update(call.id!, { status: 'pending', error: `Aguardando ${missingDependencies.length} foto(s) da operação.` });
          continue;
        }

        const body = resolveRefs(call.body);
        const resolvedUrl = resolveRefs(call.url);
        const resolvedHeaders = resolveRefs(call.headers) || {};
        const capturedToken = String(resolvedHeaders.Authorization || '').replace(/^Bearer /, '') || null;
        const currentToken = localStorage.getItem('promotor_token');
        sentToken = tokenForQueuedItem(capturedToken, currentToken, queuedItemOwner(call));
        // Sem sessão válida do dono, o servidor só recusaria. Fica guardado até
        // ele entrar de novo, sem segurar os itens de quem está logado agora.
        if (sentToken !== currentToken && isPromotorTokenExpired(sentToken)) {
          await db.pending_api_calls.update(call.id!, { status: 'pending', error: 'Aguardando o login de quem registrou para enviar.' });
          continue;
        }
        if (sentToken) resolvedHeaders.Authorization = `Bearer ${sentToken}`;

        // Final safety check
        const hasLocalRefs = (obj: any): boolean => {
          if (typeof obj === 'string') return obj.startsWith('local-file://');
          if (Array.isArray(obj)) return obj.some(hasLocalRefs);
          if (obj !== null && typeof obj === 'object') {
            return Object.values(obj).some(hasLocalRefs);
          }
          return false;
        };

        if (hasLocalRefs(body) || hasLocalRefs(resolvedUrl) || hasLocalRefs(resolvedHeaders)) {
          logger.warn('[OfflineSync] Chamada API ainda possui referências locais, aguardando upload...', { url: call.url });
          await db.pending_api_calls.update(call.id!, { status: 'pending' });
          continue;
        }

        const isPunch = call.url.endsWith('/api/promotor/punch');
        const result = await api<any>(resolvedUrl, {
          method: call.method as any,
          // O relógio do aparelho agora: o servidor desconta a diferença da batida.
          body: isPunch && body && typeof body === 'object' ? { ...body, device_now: new Date().toISOString() } : body,
          // Um 401 de item antigo não pode derrubar a sessão atual.
          auth: false,
          headers: { ...resolvedHeaders, ...(call.idempotencyKey ? { 'X-Idempotency-Key': call.idempotencyKey } : {}) },
          // silent: o catch logo abaixo já registra a falha com o contexto
          // da fila offline (id, url, erro). Sem isso, toda falha de rede
          // aqui era gravada DUAS vezes na Central de Logs — uma genérica
          // por dentro do api() ("[API NETWORK]"), outra por aqui
          // ("[OfflineSync] Erro na chamada API") — dificultando saber
          // quantos incidentes realmente aconteceram.
          silent: true,
          // Sem limite, uma conexão que o iPhone deixou pendurada ao trocar
          // de rede segurava a sincronização inteira até reabrir o app.
          timeoutMs: QUEUE_CALL_TIMEOUT_MS,
        });

        if (isPunch && result?.clock_drift_minutes) {
          const minutes = Math.abs(result.clock_drift_minutes);
          const { toast } = await import('sonner');
          toast.warning('Acerte a hora do celular', {
            description: `O relógio está ${minutes} min ${result.clock_drift_minutes > 0 ? 'adiantado' : 'atrasado'}. O ponto foi registrado com a hora certa. Ative a data e hora automáticas do aparelho.`,
            duration: 15000,
          });
        }

        // Guarda a hora da entrega antes de sair da fila: até a tela baixar a
        // rota de novo, é isto que mostra que a foto já foi tirada.
        const sentPhoto = call.url.match(/\/promotor\/routes\/([^/]+)\/categories\/([^/]+)\/(photo|after-photo)$/);
        if (sentPhoto) {
          const bodyData: any = call.body && typeof call.body === 'object' ? call.body : {};
          const isAfter = sentPhoto[3] === 'after-photo';
          await db.offline_category_states.put({
            key: `${isAfter ? 'category' : 'category-before'}:${sentPhoto[1]}:${sentPhoto[2]}:${bodyData.route_brand_id || 'null'}`,
            accountKey: call.accountKey ?? accountKey,
            routeId: sentPhoto[1], categoryId: sentPhoto[2], routeBrandId: bodyData.route_brand_id || null,
            photoType: isAfter ? 'after' : 'before', photoCount: Array.isArray(bodyData.photos) ? bodyData.photos.length : 1,
            status: 'synced', updatedAt: Date.now(),
          }).catch(() => {});
        }
        await db.pending_api_calls.delete(call.id!);
        progressed();
        await clearActionForCall(call);
        setSyncProgress(p => ({ ...p, done: p.done + 1 }));
        logger.info('[OfflineSync] Chamada API concluída', { url: call.url });
      } catch (err: any) {
        const status = (err as any)?.status;
        const response = (err as any)?.response || {};
        const kind = classifyFailure(call.url, status, response);

        if (kind === 'network' || kind === 'auth') {
          // O registro continua na fila, sem gastar tentativa. Para a rodada
          // aqui para não enviar o checkout antes do check-in.
          await db.pending_api_calls.update(call.id!, {
            status: 'pending',
            error: kind === 'network' ? 'Aguardando internet para enviar.' : 'Sessão expirada. Entre novamente para enviar.',
          });
          if (kind === 'auth') {
            const isCurrent = sentToken === localStorage.getItem('promotor_token');
            invalidatePromotorSession(sentToken);
            // Sessão antiga de outra pessoa: não para os itens de quem está logado.
            if (!isCurrent) continue;
          }
          break;
        }
        if (kind === 'already_done') {
          await db.pending_api_calls.delete(call.id!);
          await clearActionForCall(call);
          setSyncProgress(p => ({ ...p, done: p.done + 1 }));
          continue;
        }
        if (kind === 'retry') {
          const attempts = (call.attempts || 0) + 1;
          await db.pending_api_calls.update(call.id!, {
            status: 'failed',
            attempts,
            retryAt: Date.now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(10, attempts - 1)),
            error: response?.message || err.message,
          });
          logger.warn('[OfflineSync] Nova tentativa agendada', { url: call.url, status, attempts });
          setSyncProgress(p => ({ ...p, failed: p.failed + 1 }));
          continue;
        }
        // Recusa definitiva: a tela volta a mostrar o estado do servidor.
        if (!call.url.includes('/promotor/pdv-checkout')) await clearActionForCall(call);
        // Foto ANTES recusada pelo servidor: a categoria volta a pedir a foto.
        const beforeMatch = call.url.match(/\/promotor\/routes\/([^/]+)\/categories\/([^/]+)\/photo$/);
        if (beforeMatch) {
          const rbId = (typeof call.body === 'object' && call.body?.route_brand_id) || 'null';
          await db.offline_category_states.delete(`category-before:${beforeMatch[1]}:${beforeMatch[2]}:${rbId}`).catch(() => {});
        }

        // Foto DEPOIS recusada: sem isto a categoria continuava verde no aparelho
        // e a rota podia ser concluída sem a foto.
        const afterMatch = call.url.match(/\/promotor\/routes\/([^/]+)\/categories\/([^/]+)\/after-photo$/);
        if (afterMatch) {
          await forgetLocalEvidence(afterMatch[1], [{
            kind: 'after', category_id: afterMatch[2], route_brand_id: (typeof call.body === 'object' && call.body?.route_brand_id) || null,
          }]);
        }
        // O servidor disse o que falta na rota: vale ele, não a memória do aparelho.
        const checkoutMatch = call.url.match(/\/promotor\/routes\/([^/]+)\/checkout$/);
        if (checkoutMatch && Array.isArray(response?.pending)) await forgetLocalEvidence(checkoutMatch[1], response.pending);

        const errorCode = response?.error_code || response?.code || (typeof response?.error === 'string' ? null : null);
        const details = response?.details || {};
        const isGeoError =
          response?.error === 'outside_geofence' ||
          errorCode === 'GEO_OUT_OF_RANGE' ||
          (typeof err?.message === 'string' && (
            err.message.includes('fora da área permitida') ||
            err.message.includes('GEO_OUT_OF_RANGE') ||
            err.message.includes('outside_geofence')
          ));

        const isTimeWindowError =
          response?.error === 'outside_time_window' ||
          errorCode === 'OUTSIDE_TIME_WINDOW' ||
          (typeof err?.message === 'string' && err.message.includes('OUTSIDE_TIME_WINDOW'));

        const isLocationError =
          response?.error === 'location_required' ||
          errorCode === 'LOCATION_REQUIRED' ||
          response?.error === 'geofence_unavailable' ||
          errorCode === 'GEO_VALIDATION_FAILED';

        if (isLocationError && (call.url.includes('/promotor/routes/') && call.url.endsWith('/checkin'))) {
          // Sem coordenadas (ou com a área do PDV indisponível) não dá para
          // confirmar a presença no local. A chamada morre: o promotor precisa
          // refazer o check-in com o GPS ligado.
          const fullMsg = response?.message || 'Não foi possível validar sua localização para o check-in. Ative o GPS e tente novamente.';
          try {
            const { toast } = await import('sonner');
            toast.error('📍 Localização indisponível', { description: fullMsg, richColors: true, duration: 10000 });
          } catch {}
          await db.pending_api_calls.update(call.id!, {
            status: 'failed',
            attempts: (call.attempts || 0) + 1,
            error: `${fullMsg} (não será reenviado automaticamente)`,
          });
          setSyncProgress(p => ({ ...p, failed: p.failed + 1 }));
          continue;
        }

        if (isTimeWindowError && (call.url.includes('/promotor/routes/') && call.url.endsWith('/checkin'))) {
          // Check-in gravado offline FORA da janela da rota. A chamada morre
          // aqui de propósito (4xx é terminal): o promotor precisa refazer o
          // check-in dentro do horário. As demais chamadas da fila seguem.
          const fullMsg = response?.message || 'Fora do horário da rota. O check-in fica disponível a partir do horário agendado.';
          try {
            const { toast } = await import('sonner');
            toast.error('⏰ Fora do horário da rota', { description: fullMsg, richColors: true, duration: 10000 });
          } catch {}
          await db.pending_api_calls.update(call.id!, {
            status: 'failed',
            attempts: (call.attempts || 0) + 1,
            error: `${fullMsg} (não será reenviado automaticamente)`,
          });
          setSyncProgress(p => ({ ...p, failed: p.failed + 1 }));
          continue;
        }

        // Check-in recusado por outro motivo (rota em status inválido,
        // justificativa pendente, etc.): a chamada morre aqui de propósito
        // (4xx é terminal) para o promotor ver o motivo e refazer o check-in
        // na rota. Sem isso o replay marcava a chamada como falha genérica e a
        // rota ficava "iniciada" no app sem check-in gravado — travando depois
        // no checkout com "faça o check-in".
        if (call.url.includes('/promotor/routes/') && call.url.endsWith('/checkin')
          && !isGeoError && !isTimeWindowError && !isLocationError) {
          const fullMsg = response?.message
            || (response?.error === 'pending_justifications'
              ? 'Existem rotas anteriores em aberto. Justifique antes de iniciar uma nova.'
              : null)
            || 'Não foi possível fazer o check-in. Tente novamente.';
          try {
            const { toast } = await import('sonner');
            toast.error('Erro no check-in', { description: fullMsg, richColors: true, duration: 10000 });
          } catch {}
          await db.pending_api_calls.update(call.id!, {
            status: 'failed',
            attempts: (call.attempts || 0) + 1,
            error: `${fullMsg} (não será reenviado automaticamente)`,
          });
          setSyncProgress(p => ({ ...p, failed: p.failed + 1 }));
          continue;
        }

        if (isGeoError && (call.url.includes('/promotor/routes/') && call.url.endsWith('/checkin'))) {
          const placeType = details.place_type === 'sede' ? 'Sede' : (details.place_name || 'PDV');
          const modeLabel = details.mode === 'polygon'
            ? 'polígono geográfico (perímetro)'
            : (details.radius_meters != null ? `raio de ${Number(details.radius_meters)} m` : 'raio de alcance');
          const distText = details.distance_meters != null
            ? ` — você está a ~${details.distance_meters >= 1000
                ? `${(details.distance_meters/1000).toFixed(1).replace('.',',')} km`
                : `${details.distance_meters} m`} do local`
            : '';
          const fullMsg = `${response?.message || `Você precisa estar no ${placeType} para fazer check-in.`}${distText}`;
          try {
            const { toast } = await import('sonner');
            toast.error('📍 Fora da área permitida', { description: fullMsg, richColors: true, duration: 10000 });
            toast.error(`Área permitida: ${placeType}`, {
              description: `Verificação: ${modeLabel}. Aproxime-se do local para habilitar o check-in.`,
              richColors: true,
              duration: 10000,
            });
          } catch {}
          await db.pending_api_calls.delete(call.id!);
          setSyncProgress(p => ({ ...p, failed: p.failed + 1 }));
          continue;
        }

        if (isGeoError && call.url.endsWith('/api/promotor/punch')) {
          const placeType = details.place_type === 'sede' ? 'Sede cadastrada' : (details.place_name
            ? `PDV (${details.place_name})`
            : 'PDV ou Sede selecionada');
          const modeLabel = details.mode === 'polygon'
            ? 'polígono geográfico (perímetro)'
            : (details.radius_meters != null ? `raio de ${Number(details.radius_meters)} m` : 'raio de alcance');
          const distText = details.distance_meters != null
            ? ` — você está a ~${details.distance_meters >= 1000
                ? `${(details.distance_meters/1000).toFixed(1).replace('.',',')} km`
                : `${details.distance_meters} m`} do local`
            : '';
          const fullMsg = `${response?.message || `Você precisa estar no ${placeType} dentro da área permitida para bater o ponto.`}${distText}`;
          try {
            const { toast } = await import('sonner');
            toast.error('📍 Fora da área permitida', { description: fullMsg, richColors: true, duration: 11000 });
            toast.error(`Área permitida: ${placeType}`, {
              description: details.mode_hint
                ? `${details.mode_hint} Aproxime-se para registrar.`
                : `Verificação: ${modeLabel}. Aproxime-se do local para habilitar o registro.${details.accept_justification ? ' Caso esteja impossibilitado, envie justificativa.' : ''}`,
              richColors: true,
              duration: 11000,
            });
          } catch {}
          await db.pending_api_calls.delete(call.id!);
          setSyncProgress(p => ({ ...p, failed: p.failed + 1 }));
          continue;
        }

        // Conclusão de rota recusada pelo servidor (ex.: contagem de estoque
        // pendente): antes saía da fila em silêncio, a rota voltava a aberta e
        // o checkout da loja ficava preso em "rotas pendentes".
        if (/\/promotor\/routes\/[^/]+\/checkout$/.test(call.url)) {
          const msg = response?.message || response?.error || err.message;
          try {
            const { toast } = await import('sonner');
            toast.error('Rota não concluída', { description: `${msg} Abra a rota, resolva e conclua de novo.`, richColors: true, duration: 15000 });
          } catch {}
          // Falta item na rota: reenviar não resolve e a promotora vai concluir de
          // novo, então a recusada não fica contando como pendente.
          if (Array.isArray(response?.pending)) {
            await db.pending_api_calls.delete(call.id!);
            continue;
          }
        }

        // Checkout da loja recusado com rotas ainda abertas no servidor. Ele só
        // é enviado depois das rotas da loja saírem da fila (findBlockingCall),
        // então insistir não resolve: alguma rota não foi concluída lá.
        if (call.url.endsWith('/promotor/pdv-checkout') && typeof response?.remaining === 'number' && response.remaining > 0) {
          await clearActionForCall(call);
          await db.pending_api_calls.update(call.id!, {
            status: 'failed',
            attempts: (call.attempts || 0) + 1,
            error: `${response.remaining} rota(s) desta loja não foram concluídas no servidor. Conclua as rotas e faça o checkout da loja de novo. (não será reenviado automaticamente)`,
          });
          try {
            const { toast } = await import('sonner');
            toast.error('Checkout da loja não enviado', {
              description: `${response.remaining} rota(s) desta loja ainda constam como abertas. Abra as rotas, conclua de novo e refaça o checkout da loja.`,
              richColors: true,
              duration: 15000,
            });
          } catch {}
          setSyncProgress(p => ({ ...p, failed: p.failed + 1 }));
          continue;
        }

        const attempts = (call.attempts || 0) + 1;
        // Checkout de PDV pode receber 400 enquanto a fila ainda está
        // sincronizando rotas/fotos do mesmo horário. Isso NÃO é recusa
        // definitiva — marcar como terminal travava o checkout para sempre.
        const isPdvCheckout = call.url.endsWith('/promotor/pdv-checkout') || call.url.endsWith('/promotor/pdv-checkout/photo');
        const terminal = !isPdvCheckout && (
          attempts >= MAX_API_ATTEMPTS || (status >= 400 && status < 500 && status !== 408 && status !== 429)
        );
        if (terminal && call.url.endsWith('/api/promotor/punch')) {
          const { toast } = await import('sonner');
          const sent: any = typeof call.body === 'object' && call.body ? call.body : {};
          const label = ({ entrada: 'Entrada', saida_intervalo: 'Saída intervalo', retorno_intervalo: 'Retorno intervalo', saida: 'Saída' } as Record<string, string>)[sent.punch_type] || 'Ponto';
          const at = new Date(sent.offline_local_time || NaN);
          const when = Number.isNaN(at.getTime()) ? '' : ` de ${at.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
          toast.error('Ponto offline recusado', { description: `${label}${when}: ${err.message} Procure o RH para ajuste.`, duration: 15000 });
        }
        logger.error('[OfflineSync] Erro na chamada API', { id: call.id, error: err.message, url: call.url, attempts, terminal });
        await db.pending_api_calls.update(call.id!, {
          status: terminal ? 'failed' : 'failed',
          attempts,
          retryAt: terminal ? undefined : Date.now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1)),
          error: terminal ? `${err.message} (não será reenviado automaticamente)` : err.message,
        });
        setSyncProgress(p => ({ ...p, failed: p.failed + 1 }));
      }
    }
    } finally {
      window.clearInterval(leaseHeartbeat);
      // Uma rodada antiga que destravou tarde não solta a trava da rodada nova.
      if (syncRunRef.current === myRun) {
        await releaseSyncLease().catch(() => {});
        syncingRef.current = false;
        setIsSyncing(false);
      }
      if (rerunRef.current && !syncingRef.current) {
        const again = rerunRef.current;
        rerunRef.current = false;
        setTimeout(() => void syncRef.current?.({ force: again === 'force' }), 100);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('offline-sync-finished'));
      }
    }
  }, [isOnline, markOnline]);
  const syncRef = useRef(sync);
  syncRef.current = sync;

  const queueUpload = useCallback(async (file: File, token: string | null): Promise<string> => {
    const localId = `local_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const queueStartedAt = Date.now();

    await logger.info('photo_queue_started', {
      event_name: 'photo_queue_started',
      local_id: localId,
      file_size_kb: Math.round((file.size || 0) / 1024),
      file_type: file.type,
      online: navigator.onLine,
    });

    // Guardamos os bytes como ArrayBuffer (não Blob/File) — no Safari/iOS,
    // especialmente em aparelhos com pouca RAM, gravar um Blob direto no
    // IndexedDB pode falhar ou ficar corrompido/truncado sob pressão de
    // memória ("Error preparing Blob/File data to be stored in object store",
    // ou upload truncado no servidor com "Unexpected end of form"). ArrayBuffer
    // usa structured clone puro e não sofre desse problema — o preço é uma
    // cópia extra em memória, que pode pesar em aparelhos mais fracos. Medimos
    // aqui pra saber se é isso que está deixando algum aparelho lento.
    const fileData = await file.arrayBuffer();

    try {
      await db.pending_uploads.add({
        fileData,
        fileName: file.name,
        fileType: file.type,
        timestamp: Date.now(),
        token,
        accountKey: getCurrentOfflineAccountKey(),
        employeeId: currentPromotorId(),
        status: 'pending',
        localId
      });
    } catch (error: any) {
      // iOS Safari pode fechar a conexão do IndexedDB (memória/bateria/app em
      // segundo plano). Tentamos reabrir e repetir uma vez antes de falhar.
      if (error?.name === 'DatabaseClosedError' || /Connection to Indexed Database server lost/i.test(error?.message || '')) {
        try {
          await reopenOfflineDb();
          await db.pending_uploads.add({
            fileData,
            fileName: file.name,
            fileType: file.type,
            timestamp: Date.now(),
            token,
            accountKey: getCurrentOfflineAccountKey(),
            employeeId: currentPromotorId(),
            status: 'pending',
            localId
          });
          if (isOnline) setTimeout(() => sync(), 100);
          return `local-file://${localId}`;
        } catch (retryErr: any) {
          error = retryErr;
        }
      }
      await logger.error('photo_queue_failed', {
        event_name: 'photo_queue_failed',
        local_id: localId,
        file_size_kb: Math.round((file.size || 0) / 1024),
        duration_ms: Date.now() - queueStartedAt,
        online: navigator.onLine,
        error_name: error?.name,
        error_message: error?.message,
      }, error instanceof Error ? error : undefined);
      throw new Error('Não foi possível salvar a foto na fila offline. Tente novamente.');
    }

    const queueDurationMs = Date.now() - queueStartedAt;
    await logger.info('photo_queued', {
      event_name: 'photo_queued',
      local_id: localId,
      duration_ms: queueDurationMs,
      file_size_kb: Math.round((file.size || 0) / 1024),
      online: navigator.onLine,
    });

    if (queueDurationMs > 1500) {
      logger.warn('[OfflineSync] Enfileirar foto demorou mais que o esperado', {
        localId,
        duration_ms: queueDurationMs,
        file_size_kb: Math.round((file.size || 0) / 1024),
      });
    }

    if (isOnline) {
      setTimeout(() => sync(), 100);
    }

    // IMPORTANT: Return the localId as the reference, NOT a transient blob URL
    // This allows the UI to know it's a pending file
    return `local-file://${localId}`;
  }, [isOnline, sync]);

  const queueApiCall = useCallback(async (config: Omit<PendingApiCall, 'status' | 'timestamp'>) => {
    const record: PendingApiCall = {
      ...config,
      idempotencyKey: config.idempotencyKey || `offline_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      accountKey: getCurrentOfflineAccountKey(),
      employeeId: currentPromotorId(),
      status: 'pending',
      timestamp: Date.now()
    };
    try {
      await db.pending_api_calls.add(record);
    } catch (err: any) {
      logger.warn('[OfflineSync] Falha ao gravar na fila, reabrindo o banco', { error: err?.message });
      await reopenOfflineDb();
      await db.pending_api_calls.add(record);
    }

    if (isOnline) {
      setTimeout(() => sync(), 100);
    }

  }, [isOnline, sync]);

  // Descarta manualmente uma foto pendente que não consegue subir (ex.:
  // atingiu MAX_UPLOAD_ATTEMPTS). Sem isso não havia nenhum jeito de
  // destravar a fila a não ser reinstalar o app — a foto ficava presa pra
  // sempre. O promotor precisa tirar essa foto de novo depois.
  const discardUpload = useCallback(async (localId: string) => {
    const upload = await db.pending_uploads.where('localId').equals(localId).first();
    if (upload?.id) await db.pending_uploads.delete(upload.id);

    await releaseCallsOfMissingPhoto(localId);
  }, []);

  const retryFailedApiCall = useCallback(async (id: number) => {
    const call = await db.pending_api_calls.get(id);
    if (!call) throw new Error('Operação offline não encontrada');
    const accountKey = getCurrentOfflineAccountKey();
    if (call.accountKey !== accountKey) throw new Error('Operação pertence a outra conta');
    await db.pending_api_calls.update(id, {
      status: 'pending',
      attempts: 0,
      retryAt: undefined,
      error: undefined,
    });
    await sync({ force: true });
  }, [sync]);

  const retryFailedUpload = useCallback(async (localId: string) => {
    const upload = await db.pending_uploads.where('localId').equals(localId).first();
    if (!upload?.id) throw new Error('Foto offline não encontrada');
    if (upload.accountKey !== getCurrentOfflineAccountKey()) throw new Error('Foto pertence a outra conta');
    await db.pending_uploads.update(upload.id, { status: 'pending', attempts: 0, retryAt: undefined, error: undefined });
    await sync({ force: true });
  }, [sync]);

  // Auto-sync when coming online
  useEffect(() => {
    if (isOnline) {
      sync();
    }
  }, [isOnline, sync]);

  // iOS congela o app em segundo plano: sincroniza ao voltar para a tela.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') void syncRef.current?.(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // Retry periódico enquanto houver pendências e o app estiver online.
  // Evita a situação em que o promotor tira fotos, a rede oscila e os itens
  // ficam parados com status='failed' até o próximo evento 'online'.
  useEffect(() => {
    if (!isOnline) return;
    const interval = setInterval(async () => {
      try {
        const [u, c] = await Promise.all([
          db.pending_uploads.count(),
          db.pending_api_calls.count(),
        ]);
        if ((u + c) > 0) sync();
      } catch {}
    }, 30000);
    return () => clearInterval(interval);
  }, [isOnline, sync]);

  return { isOnline, isSyncing, syncProgress, queueUpload, queueApiCall, sync, getLocalFileUrl, discardUpload, retryFailedApiCall, retryFailedUpload };
}

type OfflineSyncApi = ReturnType<typeof useOfflineSyncState>;
const OfflineSyncContext = createContext<OfflineSyncApi | null>(null);

// Cada componente que chamava useOfflineSync() diretamente (layout, galeria
// de fotos pendentes, cada <LocalImage>, captura de câmera...) criava sua
// PRÓPRIA instância independente — com seu próprio setInterval de retry a
// cada 30s, seus próprios listeners de online/offline, e seu próprio sync()
// concorrente. Com poucas fotos pendentes isso passa despercebido; com uma
// fila maior (justamente o cenário de um aparelho mais lento, como o iPhone
// XR, que não dá conta de sincronizar rápido) isso vira várias sincronizações
// duplicadas rodando ao mesmo tempo, todas disputando o mesmo IndexedDB —
// piorando exatamente o problema que estavam tentando resolver.
//
// OfflineSyncProvider roda a lógica UMA vez só e compartilha o resultado via
// contexto. useOfflineSync() continua com a mesma assinatura de sempre — quem
// já a chamava não precisa mudar nada — mas agora reaproveita a instância do
// provider quando ela existe, e só cria uma instância própria (comportamento
// antigo) como fallback para quem estiver fora dele.
export function OfflineSyncProvider({ children }: { children: ReactNode }) {
  const state = useOfflineSyncState();
  return (
    <OfflineSyncContext.Provider value={state}>
      {children}
    </OfflineSyncContext.Provider>
  );
}

export function useOfflineSync() {
  const shared = useContext(OfflineSyncContext);
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const own = shared ? null : useOfflineSyncState();
  return shared || own!;
}
