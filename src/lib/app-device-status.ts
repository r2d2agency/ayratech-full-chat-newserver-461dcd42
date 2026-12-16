import { needsAppUpdate, type BuildInfo } from './app-update-age.ts';

export interface AppDevice { build_time: string | null; app_hash?: string | null; installed?: boolean | null; user_agent?: string | null; last_seen: string }

export type DeviceStatus = 'updated' | 'outdated' | 'unknown' | 'unused';

// Versões publicadas a partir daqui pedem confirmação antes de bater o ponto.
const PUNCH_CONFIRM_SINCE = Date.parse('2026-12-04T06:01:15Z');

/**
 * Situação do aparelho em relação à versão publicada. `unknown`: foi usado, mas
 * o app é antigo demais para informar a versão. `unused`: nenhum uso recente.
 */
export function deviceStatus(device: AppDevice | null | undefined, published: BuildInfo): DeviceStatus {
  if (!device) return 'unused';
  if (!device.build_time) return 'unknown';
  return needsAppUpdate({ ms: Date.parse(device.build_time), promoterHash: device.app_hash }, published) ? 'outdated' : 'updated';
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

export type DeviceSystem = 'android' | 'ios' | 'other';

export function deviceSystem(ua: string | null | undefined): DeviceSystem {
  const s = ua || '';
  return /iPhone|iPad|iPod/i.test(s) ? 'ios' : /Android/i.test(s) ? 'android' : 'other';
}

/** Chave dos aparelhos cujo app não informa a versão. */
export const NO_VERSION = 'sem-versao';

export const versionKey = (device: AppDevice): string =>
  device.build_time ? new Date(device.build_time).toISOString() : NO_VERSION;

export interface VersionCount { key: string; count: number; status: DeviceStatus }

/** Quantos aparelhos há em cada versão, da mais nova para a mais antiga. */
export function countByVersion(devices: AppDevice[], published: BuildInfo): VersionCount[] {
  const groups = new Map<string, VersionCount>();
  for (const device of devices) {
    const key = versionKey(device);
    const group = groups.get(key) || { key, count: 0, status: deviceStatus(device, published) };
    group.count++;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) =>
    Number(a.key === NO_VERSION) - Number(b.key === NO_VERSION) || b.key.localeCompare(a.key));
}
