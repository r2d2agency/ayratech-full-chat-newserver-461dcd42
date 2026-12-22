// Regras de empresa (CNPJ) do colaborador. Puras, sem banco, para serem testáveis.
//
// Datas são sempre texto 'YYYY-MM-DD'. O primeiro vínculo vale também para tudo
// que veio antes dele, para o cadastro inicial não deixar documento sem CNPJ.

/** CNPJ sem máscara. Desde 2026 os 12 primeiros caracteres podem ter letras. */
export const cleanCnpj = (value) => String(value ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');

export function isValidCnpj(value) {
  const c = cleanCnpj(value);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1{13}$/.test(c)) return false;
  const digit = (size) => {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += (c.charCodeAt(i) - 48) * (((size - 1 - i) % 8) + 2);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return digit(12) === Number(c[12]) && digit(13) === Number(c[13]);
}

const sorted = (links) => [...links].sort((a, b) => (a.start_date < b.start_date ? -1 : 1));

/** Vínculo em vigor na data, ou null se a pessoa nunca teve empresa. */
export function linkOn(links, date) {
  const list = sorted(links);
  return list.filter((l) => l.start_date <= date).pop() || list[0] || null;
}

/** Empresas que valeram no período: [{ company_id, from, to }], em ordem. */
export function linksInPeriod(links, start, end) {
  const first = linkOn(links, start);
  if (!first) return [];
  const out = [{ company_id: first.company_id, from: start, to: end }];
  for (const link of sorted(links)) {
    if (link.start_date <= start || link.start_date > end || link === first) continue;
    const last = out[out.length - 1];
    if (last.company_id === link.company_id) continue;
    const before = new Date(`${link.start_date}T12:00:00Z`);
    before.setUTCDate(before.getUTCDate() - 1);
    last.to = before.toISOString().slice(0, 10);
    out.push({ company_id: link.company_id, from: link.start_date, to: end });
  }
  return out;
}
