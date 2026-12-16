// Cor do aviso de atualização pela idade da versão publicada (dias de
// calendário em São Paulo): de hoje = verde, de 1 a 2 dias = amarelo,
// 3 dias ou mais sem atualizar = vermelho. Funções puras (testadas).

export type UpdateAge = 'today' | 'recent' | 'old';

const spDay = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

/** Dias de calendário entre a publicação e agora, no fuso de São Paulo. */
export function daysSince(publishedMs: number, nowMs = Date.now()): number {
  const a = Date.parse(`${spDay(publishedMs)}T00:00:00Z`);
  const b = Date.parse(`${spDay(nowMs)}T00:00:00Z`);
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

export function updateAge(publishedMs: number, nowMs = Date.now()): UpdateAge {
  const days = daysSince(publishedMs, nowMs);
  if (days === 0) return 'today';
  if (days <= 2) return 'recent';
  return 'old';
}

/** Há versão nova quando a publicada é mais recente que a que está rodando. */
export function hasNewerBuild(runningMs: number, publishedMs: number | null | undefined): boolean {
  if (!Number.isFinite(runningMs) || !publishedMs || !Number.isFinite(publishedMs)) return false;
  // Folga de 1 minuto: a mesma build pode gravar horários um pouco diferentes.
  return publishedMs - runningMs > 60_000;
}

export interface BuildInfo { ms: number | null | undefined; promoterHash?: string | null }

/**
 * O app do promotor precisa atualizar? Só quando a publicação é mais nova E mudou
 * algo do app dele: publicar mudanças do painel não gera aviso. Sem a impressão
 * digital de um dos lados (versões antigas), vale só a data.
 */
export function needsAppUpdate(running: BuildInfo, published: BuildInfo): boolean {
  if (!hasNewerBuild(Number(running.ms ?? NaN), published.ms)) return false;
  return !running.promoterHash || !published.promoterHash || running.promoterHash !== published.promoterHash;
}
