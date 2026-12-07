// Posição para check-in/checkout.
//
// Sem internet o iPhone não tem a ajuda da rede (A-GPS/Wi-Fi) e o GPS demora
// para "pegar". Antes o app desistia na primeira tentativa e o promotor
// precisava fechar e abrir o app várias vezes até funcionar. Agora:
//  - enquanto o app está aberto, o GPS fica aquecido (startGpsWarmup) e a
//    melhor leitura recente fica guardada;
//  - no check-in usamos essa leitura se for recente e boa; senão acompanhamos
//    o GPS por mais tempo e ficamos com a leitura mais precisa.

interface Fix { latitude: number; longitude: number; accuracy: number; timestamp: number }

const LAST_FIX_KEY = 'promotor_last_gps_fix';
const GOOD_ACCURACY_M = 100;
const FRESH_MS = 60_000;
const OFFLINE_STALE_MS = 5 * 60_000;

let lastFix: Fix | null = (() => {
  try { return JSON.parse(localStorage.getItem(LAST_FIX_KEY) || 'null'); } catch { return null; }
})();

function remember(pos: GeolocationPosition) {
  const fix: Fix = {
    latitude: pos.coords.latitude,
    longitude: pos.coords.longitude,
    accuracy: Number(pos.coords.accuracy) || 9999,
    timestamp: pos.timestamp || Date.now(),
  };
  // Leitura nova substitui; leitura velha só substitui se for mais precisa.
  if (!lastFix || fix.timestamp - lastFix.timestamp > 15_000 || fix.accuracy <= lastFix.accuracy) {
    lastFix = fix;
    try { localStorage.setItem(LAST_FIX_KEY, JSON.stringify(fix)); } catch { /* sem espaço */ }
  }
}

function toPosition(fix: Fix): GeolocationPosition {
  const coords = {
    latitude: fix.latitude, longitude: fix.longitude, accuracy: fix.accuracy,
    altitude: null, altitudeAccuracy: null, heading: null, speed: null,
  };
  return { coords: { ...coords, toJSON: () => coords }, timestamp: fix.timestamp, toJSON: () => ({ coords, timestamp: fix.timestamp }) } as unknown as GeolocationPosition;
}

const recentFix = (maxAgeMs: number, maxAccuracy = Infinity) =>
  lastFix && Date.now() - lastFix.timestamp <= maxAgeMs && lastFix.accuracy <= maxAccuracy ? lastFix : null;

let warmWatchId: number | null = null;
let warmUsers = 0;

function startWatch() {
  if (warmWatchId !== null || !navigator.geolocation?.watchPosition || document.visibilityState === 'hidden') return;
  warmWatchId = navigator.geolocation.watchPosition(remember, () => { /* tenta de novo sozinho */ }, {
    enableHighAccuracy: true, maximumAge: 10_000, timeout: 60_000,
  });
}

function stopWatch() {
  if (warmWatchId !== null) navigator.geolocation?.clearWatch(warmWatchId);
  warmWatchId = null;
}

const onVisibility = () => (document.visibilityState === 'hidden' ? stopWatch() : startWatch());

/** Mantém o GPS ligado enquanto o app está na tela. Devolve a função para parar. */
export function startGpsWarmup(): () => void {
  warmUsers++;
  if (warmUsers === 1) {
    document.addEventListener('visibilitychange', onVisibility);
    startWatch();
  }
  return () => {
    warmUsers = Math.max(0, warmUsers - 1);
    if (warmUsers === 0) {
      document.removeEventListener('visibilitychange', onVisibility);
      stopWatch();
    }
  };
}

function describe(err: any): Error {
  if (err?.code === 1) return new Error('Permissão de GPS negada. Autorize a localização nos Ajustes do aparelho.');
  if (err?.code === 2) return new Error('Posição indisponível. Verifique se o GPS está ativado e tente em um local mais aberto.');
  if (err?.code === 3) return new Error('O GPS demorou demais. Tente de novo em um local mais aberto.');
  return new Error(err?.message || 'Não foi possível obter sua localização.');
}

/**
 * Acompanha o GPS por até `timeoutMs` e devolve a leitura mais precisa.
 * Termina antes quando chega uma leitura boa.
 */
function watchBest(timeoutMs: number): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('GPS não suportado neste aparelho.'));
    let best: GeolocationPosition | null = null;
    let lastError: any = null;
    let done = false;
    const finish = (pos: GeolocationPosition | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      if (pos) resolve(pos); else reject(lastError || { code: 3 });
    };
    const timer = setTimeout(() => finish(best), timeoutMs);
    let watchId: number | null = null;
    const onPos = (pos: GeolocationPosition) => {
      remember(pos);
      if (!best || pos.coords.accuracy < best.coords.accuracy) best = pos;
      if (pos.coords.accuracy <= 50) finish(pos);
    };
    const onErr = (err: any) => {
      lastError = err;
      if (err?.code === 1) finish(null); // permissão negada: não adianta esperar
    };
    if (navigator.geolocation.watchPosition) {
      watchId = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs });
      // Leitura entregue na hora (antes de termos o id): encerra agora.
      if (done) navigator.geolocation.clearWatch(watchId);
    } else {
      navigator.geolocation.getCurrentPosition((p) => { onPos(p); finish(p); }, (e) => { onErr(e); finish(null); },
        { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs });
    }
  });
}

/**
 * Posição para validar a área do PDV. A primeira leitura sem internet costuma
 * ser imprecisa ou de minutos atrás (ainda no caminho) e caía fora do raio;
 * o promotor reabria o app até o GPS acertar. Agora, se a leitura cai fora,
 * acompanhamos o GPS mais um pouco com leituras novas e ficamos com a primeira
 * que cai dentro da área. Se nenhuma cair, devolve a mais precisa.
 */
export async function getPositionNear(
  isInside: (pos: GeolocationPosition) => boolean,
  onRefining?: () => void,
): Promise<GeolocationPosition> {
  const first = await getPosition();
  if (isInside(first)) return first;
  onRefining?.();
  const started = Date.now();
  const timeoutMs = navigator.onLine ? 25_000 : 45_000;
  const refined = await new Promise<GeolocationPosition | null>((resolve) => {
    if (!navigator.geolocation?.watchPosition) return resolve(null);
    let best: GeolocationPosition | null = null;
    let done = false;
    let watchId: number | null = null;
    const finish = (pos: GeolocationPosition | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      resolve(pos);
    };
    const timer = setTimeout(() => finish(best), timeoutMs);
    watchId = navigator.geolocation.watchPosition((pos) => {
      // Leitura guardada pelo aparelho antes de começarmos: ignora.
      if (pos.timestamp && pos.timestamp < started - 2_000) return;
      remember(pos);
      if (isInside(pos)) return finish(pos);
      if (!best || pos.coords.accuracy < best.coords.accuracy) best = pos;
    }, (err) => { if (err?.code === 1) finish(best); }, { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs });
    if (done) navigator.geolocation.clearWatch(watchId);
  });
  if (!refined) return first;
  return isInside(refined) || refined.coords.accuracy <= first.coords.accuracy ? refined : first;
}

export async function getPosition(): Promise<GeolocationPosition> {
  const online = navigator.onLine;
  // GPS aquecido com leitura boa e recente: responde na hora.
  const warm = recentFix(FRESH_MS, GOOD_ACCURACY_M);
  if (warm) return toPosition(warm);
  try {
    return await watchBest(online ? 20_000 : 45_000);
  } catch (err: any) {
    if (err?.code === 1) throw describe(err);
    // Sem internet: aceita a última leitura dos últimos minutos.
    const fallback = recentFix(online ? FRESH_MS : OFFLINE_STALE_MS);
    if (fallback) return toPosition(fallback);
    throw describe(err);
  }
}
