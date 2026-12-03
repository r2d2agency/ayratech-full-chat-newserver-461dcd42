import { Capacitor } from '@capacitor/core';

export const isNativeApp = () => Capacitor.isNativePlatform();

/**
 * No app iOS, navigator.geolocation pede permissão em nome de "localhost" a
 * cada abertura. Aqui ele passa a usar o GPS nativo, sem mudar quem o chama.
 */
export async function setupNative() {
  if (!isNativeApp()) return;
  const { Geolocation } = await import('@capacitor/geolocation');
  const getCurrentPosition = (ok: PositionCallback, fail?: PositionErrorCallback | null, options?: PositionOptions) => {
    Geolocation.getCurrentPosition(options).then(
      (pos) => ok(pos as unknown as GeolocationPosition),
      async (err: any) => {
        const perm = await Geolocation.checkPermissions().catch(() => null);
        const denied = perm?.location === 'denied';
        const code = denied ? 1 : /tim(e|ed)\s*out|timeout/i.test(String(err?.message)) ? 3 : 2;
        fail?.({ code, message: err?.message || 'GPS indisponível', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError);
      },
    );
  };
  Object.defineProperty(navigator.geolocation, 'getCurrentPosition', { value: getCurrentPosition, configurable: true });
}
