// Nome de quem fez a rota: quando o apoio assumiu no lugar do titular, mostra
// o apoio e diz de quem era a rota.
export function routePersonLabel(route: any): string {
  const titular = route?.promoter_name || '';
  const executor = route?.executor_name || '';
  if (!executor) return titular;
  return titular ? `${executor} (apoio de ${titular})` : executor;
}
