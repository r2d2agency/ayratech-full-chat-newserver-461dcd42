// Reconhece o mesmo ponto gravado várias vezes. Funções puras (testadas).

// Mesmo tipo em até 5 min do primeiro é o mesmo ponto gravado de novo.
const REPEAT_MS = 5 * 60 * 1000;

const ms = (p) => new Date(p.punched_at).getTime();
export const isManual = (p) => p.manual_adjustment === true || p.source === 'manual';

/**
 * Analisa os pontos de uma pessoa num dia.
 * - `groups`: repetições certas. Fica o lançado pelo RH ou, sem ele, o primeiro.
 * - `review`: o mesmo tipo de novo, mais tarde, sem outro ponto no meio. Pode
 *   ser repetição com hora errada ou ponto verdadeiro: quem decide é o RH.
 */
export function analyzeDay(punches) {
  const sorted = [...punches].sort((a, b) => ms(a) - ms(b) || new Date(a.created_at || 0) - new Date(b.created_at || 0));
  const clusters = [];
  for (const punch of sorted) {
    const same = clusters.filter((c) => c.punch_type === punch.punch_type).pop();
    if (same && ms(punch) - ms(same.items[0]) <= REPEAT_MS) same.items.push(punch);
    else clusters.push({ punch_type: punch.punch_type, items: [punch] });
  }
  for (const c of clusters) {
    const manual = c.items.filter(isManual);
    c.keep = manual[0] || c.items[0];
    c.remove = c.items.filter((p) => p !== c.keep && !isManual(p));
  }
  const review = [];
  clusters.forEach((c, i) => {
    const repeatsNeighbor = clusters[i - 1]?.punch_type === c.punch_type || clusters[i + 1]?.punch_type === c.punch_type;
    if (repeatsNeighbor) review.push(c.keep);
  });
  return { groups: clusters.filter((c) => c.remove.length), review };
}
