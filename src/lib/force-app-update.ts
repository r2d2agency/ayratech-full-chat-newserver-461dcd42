// Troca o app instalado pela versão publicada: remove o service worker e os
// arquivos guardados e recarrega. Mantém o login (inclusive o sem internet),
// o tema e TODO o IndexedDB — fotos e operações pendentes não se perdem.
// Usado pela Config e pelo aviso de atualização da tela inicial.

const KEEP_KEYS = [
  'promotor_token',
  'promotor_employee',
  'promotor-theme',
  'promotor_offline_logins',
  'promotor_last_employee_id',
  'promotor_device_id',
];

export async function forceAppUpdate(): Promise<void> {
  if (!navigator.onLine) throw new Error('Conecte-se à internet antes de atualizar o app.');
  if ('serviceWorker' in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((r) => r.unregister()));
  }
  if ('caches' in window) {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  }
  // Também a marcação de foto DEPOIS ainda na fila: sem ela a categoria
  // voltaria a pedir a foto até a fila enviar.
  const keepPrefixes = ['promotor-after-photo:'];
  const kept: Array<readonly [string, string | null]> = KEEP_KEYS.map((k) => [k, localStorage.getItem(k)] as const);
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && keepPrefixes.some((pre) => k.startsWith(pre))) kept.push([k, localStorage.getItem(k)] as const);
  }
  localStorage.clear();
  for (const [k, v] of kept) if (v != null) localStorage.setItem(k, v);
  setTimeout(() => window.location.reload(), 800);
}
