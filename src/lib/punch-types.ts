export const DAY_PUNCH_TYPES: Record<string, string> = {
  entrada: 'Entrada',
  saida_intervalo: 'Saída intervalo',
  retorno_intervalo: 'Retorno intervalo',
  saida: 'Saída',
};

const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/**
 * Tipo sugerido para cada horário digitado, na ordem em que aparecem na janela.
 * Mesma regra do servidor (punchTypeAt em backend/src/lib/time-calc.js). Linha
 * ainda sem horário fica sem sugestão.
 */
export function suggestPunchTypes(times: string[]): string[] {
  const order = times.map((time, row) => ({ time, row })).filter((x) => x.time).sort((a, b) => toMinutes(a.time) - toMinutes(b.time));
  const types = times.map(() => '');
  order.forEach(({ row }, i) => {
    if (i === 0) types[row] = 'entrada';
    else if (i === order.length - 1) {
      const backFromBreak = order.length === 3 && toMinutes(order[2].time) - toMinutes(order[1].time) <= 120;
      types[row] = backFromBreak ? 'retorno_intervalo' : 'saida';
    } else types[row] = i % 2 === 1 ? 'saida_intervalo' : 'retorno_intervalo';
  });
  return types;
}
