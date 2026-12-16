import { hasNewerBuild } from './app-update-age.ts';

export interface AppDevice { build_time: string | null; installed?: boolean | null; user_agent?: string | null; last_seen: string }

export type DeviceStatus = 'updated' | 'outdated' | 'unknown' | 'unused';

// Versões publicadas a partir daqui pedem confirmação antes de bater o ponto.
const PUNCH_CONFIRM_SINCE = Date.parse('2026-12-04T06:01:15Z');

/**
 * Situação do aparelho em relação à versão publicada. `unknown`: foi usado, mas
 * o app é antigo demais para informar a versão. `unused`: nenhum uso recente.
 */
export function deviceStatus(device: AppDevice | null | undefined, publishedMs: number | null): DeviceStatus {
  if (!device) return 'unused';
  if (!device.build_time) return 'unknown';
  return hasNewerBuild(Date.parse(device.build_time), publishedMs) ? 'outdated' : 'updated';
}

export function confirmsPunch(device: AppDevice | null | undefined): boolean {
  return !!device?.build_time && Date.parse(device.build_time) >= PUNCH_CONFIRM_SINCE;
}

/** "Android · Chrome", a partir do user agent. */
export function deviceLabel(ua: string | null | undefined): string {
  const s = ua || '';
  const os = /iPhone|iPad|iPod/i.test(s) ? 'iPhone/iPad' : /Android/i.test(s) ? 'Android' : /Windows/i.test(s) ? 'Windows' : /Macintosh/i.test(s) ? 'Mac' : '';
  const browser = /SamsungBrowser/i.test(s) ? 'Samsung Internet' : /Edg/i.test(s) ? 'Edge' : /Firefox|FxiOS/i.test(s) ? 'Firefox' : /Chrome|CriOS/i.test(s) ? 'Chrome' : /Safari/i.test(s) ? 'Safari' : '';
  return [os, browser].filter(Boolean).join(' · ') || 'Aparelho não identificado';
}
