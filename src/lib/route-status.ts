/**
 * Status para exibição. Rota atendida (com check-in) mas sem checkout, fechada
 * pelo sistema quando o promotor justificou no dia seguinte, conta como
 * concluída e aparece em AMARELO como "Finalizada pelo sistema".
 */
export function routeDisplayStatus(r: any): string {
  if (r?.status === 'completed' && r?.auto_closed) return 'auto_closed';
  return r?.status;
}
