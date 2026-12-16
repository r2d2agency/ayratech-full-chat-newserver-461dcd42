import { api } from './api';

const DEVICE_ID_KEY = 'promotor_device_id';
const REPORT_EVERY_MS = 60 * 60 * 1000;
let reportedAt = 0;
let reportedFor: string | null = null;

/** Identificador do aparelho: aleatório, criado no primeiro uso. */
function deviceId(): string {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

/** Informa ao RH a versão que está rodando neste aparelho (ao abrir e a cada hora de uso). */
export async function reportAppVersion(): Promise<void> {
  const token = localStorage.getItem('promotor_token');
  if (!token || !navigator.onLine) return;
  const employee = localStorage.getItem('promotor_last_employee_id');
  if (reportedFor === employee && Date.now() - reportedAt < REPORT_EVERY_MS) return;
  const previous = reportedAt;
  reportedAt = Date.now();
  reportedFor = employee;
  try {
    await api('/api/promotor/app-device', {
      method: 'POST',
      silent: true,
      body: {
        device_id: deviceId(),
        build_time: __APP_BUILD_TIME__,
        app_hash: __PROMOTER_APP_HASH__,
        installed: window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true,
      },
    });
  } catch {
    reportedAt = previous; // tenta de novo na próxima vez que o app voltar à tela
  }
}

/** Liga o envio da versão enquanto a tela do app estiver aberta. */
export function startVersionReports(): () => void {
  const report = () => { if (document.visibilityState === 'visible') void reportAppVersion(); };
  report();
  document.addEventListener('visibilitychange', report);
  window.addEventListener('online', report);
  const timer = setInterval(report, 15 * 60 * 1000);
  return () => {
    document.removeEventListener('visibilitychange', report);
    window.removeEventListener('online', report);
    clearInterval(timer);
  };
}
