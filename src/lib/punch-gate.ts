import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { usePromotorHome } from '@/hooks/use-promotor';

const EXEMPT_EMPLOYMENT = ['pj', 'freelance', 'freelancer'];

export type PunchGate = { blocked: boolean; title: string; message: string };

const OPEN: PunchGate = { blocked: false, title: '', message: '' };

/**
 * Regra "check-in só com ponto registrado" (Configurações > Controle de ponto).
 * Liberado quando a regra está desligada, quando o próprio check-in bate a
 * entrada (ponto pelo check-in), para PJ/freelancer, ou quando o promotor está
 * em jornada: já bateu a entrada hoje e a última batida não é saída/almoço.
 * O servidor confere de novo; aqui só evita a foto e a fila à toa.
 */
export function evaluatePunchGate(home: any, config: any): PunchGate {
  if (!config?.require_punch_for_checkin || config?.enabled) return OPEN;
  const employment = String(home?.employee?.employment_type || 'clt').trim().toLowerCase();
  if (EXEMPT_EMPLOYMENT.includes(employment)) return OPEN;
  if (!home) return OPEN;
  const punches = [...(home?.today_punches || [])]
    .filter((p: any) => p?.punch_type)
    .sort((a: any, b: any) => String(a.punched_at || '').localeCompare(String(b.punched_at || '')));
  const hasEntry = punches.some((p: any) => p.punch_type === 'entrada');
  const last = punches[punches.length - 1]?.punch_type;
  if (!hasEntry) {
    return { blocked: true, title: 'Bata o ponto primeiro', message: 'Para fazer o check-in, registre a ENTRADA no ponto na tela inicial.' };
  }
  if (last === 'saida_intervalo') {
    return { blocked: true, title: 'Você está no intervalo', message: 'Bata o RETORNO do intervalo no ponto antes de fazer o check-in.' };
  }
  if (last === 'saida') {
    return { blocked: true, title: 'Jornada encerrada', message: 'Você já bateu a SAÍDA hoje. Fale com o supervisor se precisar fazer este check-in.' };
  }
  return OPEN;
}

export function usePunchCheckinConfig() {
  return useQuery({
    queryKey: ['promotor-punch-on-checkin'],
    queryFn: async () => { const r = await api<any>('/api/merch/punch-on-checkin-config'); return r?.config || r; },
    staleTime: 5 * 60 * 1000,
  });
}

export function usePunchGate(): PunchGate {
  const { data: home } = usePromotorHome();
  const { data: config } = usePunchCheckinConfig();
  return evaluatePunchGate(home, config);
}
