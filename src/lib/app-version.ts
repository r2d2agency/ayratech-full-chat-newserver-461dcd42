import type { BuildInfo } from "./app-update-age";

export interface AppVersion {
  version: string;
  commit: string;
  commitShort: string;
  buildId: string;
  buildTime: string;
  dirty: boolean;
  web?: string;
  promoter?: string;
  timestamp?: number;
  /** Muda só quando o app do promotor muda (scripts/promoter-version.mjs). */
  promoterHash?: string;
}

/** Busca a versão publicada, sem cache. null = sem rede ou resposta inválida. */
export async function fetchPublishedVersion(): Promise<AppVersion | null> {
  try {
    const response = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store" });
    return response.ok ? await response.json() as AppVersion : null;
  } catch {
    return null;
  }
}

export const publishedBuild = (v: AppVersion): BuildInfo =>
  ({ ms: Number(v.timestamp) || Date.parse(v.buildTime), promoterHash: v.promoterHash });

export const runningBuild: BuildInfo = { ms: Date.parse(__APP_BUILD_TIME__), promoterHash: __PROMOTER_APP_HASH__ };

let cachedVersion: AppVersion | null = null;

export async function loadAppVersion(): Promise<AppVersion | null> {
  if (cachedVersion) return cachedVersion;

  cachedVersion = await fetchPublishedVersion();
  return cachedVersion;
}

/** Versão em uso neste aparelho (a do servidor pode ser mais nova). */
export function formatRunningVersion(): string {
  const date = new Date(__APP_BUILD_TIME__);
  return Number.isNaN(date.getTime()) ? "Versão indisponível"
    : `Versão deste aparelho: ${new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(date)}`;
}

export function formatAppVersion(version: AppVersion | null): string {
  if (!version) return "Versão indisponível";
  const date = new Date(version.buildTime);
  const builtAt = Number.isNaN(date.getTime())
    ? ""
    : ` · ${new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(date)}`;
  return `v${version.version} · build ${version.commitShort}${builtAt}`;
}
