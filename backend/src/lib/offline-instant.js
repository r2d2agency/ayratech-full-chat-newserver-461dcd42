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

// Diferença de relógio abaixo disto é demora de rede, não relógio errado.
const CLOCK_DRIFT_MS = 2 * 60 * 1000;
// Aplicativo antigo não informa o relógio dele. Batida "no futuro" até aqui vale
// a hora em que chegou: o erro nunca passa do adiantamento do aparelho.
const MAX_UNKNOWN_DRIFT_MS = 15 * 60 * 1000;

/**
 * Hora real de um ponto batido no aparelho. `deviceNow` é o relógio do aparelho
 * no momento do envio: a diferença para o servidor é descontada da batida, então
 * um celular adiantado ou atrasado não perde nem distorce o ponto.
 * Devolve { at, driftMinutes }; `at` null = não dá para confiar na hora.
 */
export function resolvePunchInstant(raw, deviceNow, now = new Date()) {
  const punched = typeof raw === 'string' && raw ? new Date(raw).getTime() : NaN;
  if (Number.isNaN(punched)) return { at: null, driftMinutes: 0 };
  const sent = typeof deviceNow === 'string' && deviceNow ? new Date(deviceNow).getTime() : NaN;
  const drift = Number.isNaN(sent) ? 0 : sent - now.getTime();
  const corrected = Math.abs(drift) > CLOCK_DRIFT_MS;
  let at = corrected ? punched - drift : punched;
  if (at > now.getTime()) {
    if (at - now.getTime() > MAX_UNKNOWN_DRIFT_MS) return { at: null, driftMinutes: Math.round(drift / 60000) };
    at = now.getTime();
  }
  if (now.getTime() - at > MAX_AGE_MS) return { at: null, driftMinutes: Math.round(drift / 60000) };
  return { at: new Date(at), driftMinutes: corrected ? Math.round(drift / 60000) : 0 };
}

/** 'YYYY-MM-DD' em São Paulo. */
export const saoPauloDateStr = (date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
