const request = (options: PositionOptions) => new Promise<GeolocationPosition>((resolve, reject) => {
  if (!navigator.geolocation) return reject(new Error('GPS não suportado neste aparelho.'));
  navigator.geolocation.getCurrentPosition(resolve, reject, options);
});

/**
 * Posição atual para check-in/checkout. Sem internet o iPhone não tem ajuda de
 * rede (A-GPS) e demora mais: damos 25s e, se estourar, aceitamos uma leitura
 * de até 1 minuto. Erros já saem com mensagem para o promotor.
 */
export async function getPosition(): Promise<GeolocationPosition> {
  try {
    return await request({ enableHighAccuracy: true, timeout: navigator.onLine ? 15000 : 25000, maximumAge: 0 });
  } catch (first: any) {
    if (first?.code !== 1 && navigator.geolocation) {
      try { return await request({ enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }); } catch { /* usa o 1º erro */ }
    }
    if (first?.code === 1) throw new Error('Permissão de GPS negada. Autorize a localização nos Ajustes do aparelho.');
    if (first?.code === 2) throw new Error('Posição indisponível. Verifique se o GPS está ativado.');
    if (first?.code === 3) throw new Error('O GPS demorou demais. Tente de novo em um local mais aberto.');
    throw new Error(first?.message || 'Não foi possível obter sua localização.');
  }
}
