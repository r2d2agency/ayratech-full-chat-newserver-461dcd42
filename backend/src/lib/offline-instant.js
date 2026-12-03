// Momento real de uma ação feita offline no app do promotor (`offline_at`).
// O relógio é o do aparelho, então só aceitamos até 7 dias atrás e nunca futuro;
// fora disso vale a hora do servidor (null).
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// Relógio do aparelho alguns minutos adiantado: usa a hora do servidor.
const CLOCK_SKEW_MS = 5 * 60 * 1000;

export function resolveOfflineInstant(raw, now = new Date()) {
  if (typeof raw !== 'string' || !raw) return null;
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) return null;
  if (at > now) return at - now <= CLOCK_SKEW_MS ? now : null;
  if (now - at > MAX_AGE_MS) return null;
  return at;
}

/** 'YYYY-MM-DD' em São Paulo. */
export const saoPauloDateStr = (date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
