// Fechamento do ponto por período. O banco guarda uma linha por mês: um período
// que atravessa meses vira um trecho em cada um. Datas são sempre texto
// 'YYYY-MM-DD'; trecho com from/through nulos vai até o começo/fim do mês.

const lastDayOf = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

const nextDay = (date) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** Trecho com as duas pontas preenchidas. */
export const closureRange = (month, { closed_from = null, closed_through = null } = {}) =>
  ({ from: closed_from || `${month}-01`, through: closed_through || lastDayOf(month) });

/** O dia está dentro de um fechamento em vigor? */
export function isClosedOn(closure, date) {
  if (!closure?.closed) return false;
  const { from, through } = closureRange(date.slice(0, 7), closure);
  return date >= from && date <= through;
}

/** Um trecho por mês entre as duas datas. */
export function monthSegments(start, end) {
  const out = [];
  for (let month = start.slice(0, 7); month <= end.slice(0, 7); month = nextDay(lastDayOf(month)).slice(0, 7)) {
    const full = closureRange(month);
    out.push({ month, from: start > full.from ? start : full.from, through: end < full.through ? end : full.through });
  }
  return out;
}

/**
 * Junta o período pedido com o que já está fechado (Map mês -> linha do banco).
 * Só cabe um trecho por mês, então dois trechos separados no mesmo mês não dão.
 * Devolve { rows } para gravar ou { conflict: { month, from, through, reason } }.
 */
export function planClosure(start, end, existing) {
  const rows = [];
  let covered = null;
  for (const seg of monthSegments(start, end)) {
    const current = existing.get(seg.month);
    let { from, through } = seg;
    if (current?.closed) {
      const now = closureRange(seg.month, current);
      if (nextDay(now.through) < from || nextDay(through) < now.from) {
        return { conflict: { month: seg.month, ...now, reason: 'gap' } };
      }
      if (now.from <= from && now.through >= through) {
        covered = covered || { month: seg.month, ...now, reason: 'covered' };
        continue;
      }
      from = now.from < from ? now.from : from;
      through = now.through > through ? now.through : through;
    }
    const full = closureRange(seg.month);
    rows.push({ month: seg.month, from: from === full.from ? null : from, through: through === full.through ? null : through });
  }
  return rows.length ? { rows } : { conflict: covered };
}
