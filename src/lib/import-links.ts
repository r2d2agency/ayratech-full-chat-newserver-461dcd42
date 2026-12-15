// De/para da importação: liga os textos da planilha (departamento, cargo,
// jornada) aos cadastros que já existem, para não criar nada repetido.

export interface LinkOption { id: string; name: string; entry_time?: string | null; exit_time?: string | null }
export interface LinkGroup { key: string; label: string; count: number }
/** "id:<cadastro>", "new:<chave do grupo>" ou "skip". */
export type LinkChoice = string;
export interface LinkSuggestion { choice: LinkChoice; match: "exact" | "similar" | "none" }

// Mesma regra de backend/src/lib/name-key.js
const tokens = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .split(/[^a-z0-9]+/).filter((w) => w && !["de", "do", "da", "dos", "das", "e"].includes(w));
export const nameKey = (s: unknown) => tokens(s).join(" ");

/** Valores diferentes da coluna, do mais usado ao menos usado. */
export function groupValues(values: (string | undefined)[]): LinkGroup[] {
  const groups = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const v of values) {
    const key = nameKey(v);
    if (!v || !key) continue;
    const g = groups.get(key) || { count: 0, spellings: new Map<string, number>() };
    g.count++;
    g.spellings.set(v, (g.spellings.get(v) || 0) + 1);
    groups.set(key, g);
  }
  return [...groups].map(([key, g]) => ({
    key, count: g.count, label: [...g.spellings].sort((a, b) => b[1] - a[1])[0][0].trim(),
  })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function distance(a: string, b: string) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

// "Analista I" e "Analista II" são cargos diferentes, por mais parecidos que sejam
const LEVEL = /^(\d+|i{1,3}|iv|v|jr|junior|pl|pleno|sr|senior|b|c)$/;
const level = (t: string[]) => t.filter((w) => LEVEL.test(w)).join(" ");

/** De 0 a 1. Sigla conta como parecida: RH e Recursos Humanos. */
export function similarity(a: string, b: string): number {
  const ta = tokens(a), tb = tokens(b);
  const ka = ta.join(" "), kb = tb.join(" ");
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  const initials = (t: string[]) => (t.length > 1 ? t.map((w) => w[0]).join("") : "");
  if (initials(ta) === kb || initials(tb) === ka) return 0.9;
  if (level(ta) !== level(tb)) return 0;
  return 1 - distance(ka, kb) / Math.max(ka.length, kb.length);
}

function closest<T>(label: string, items: T[], name: (i: T) => string): T | null {
  let best: T | null = null;
  let top = 0.85; // abaixo disso são nomes diferentes
  for (const item of items) {
    const s = similarity(label, name(item));
    if (s > top || (s === top && !best)) { best = item; top = s; }
  }
  return best;
}

const times = (s: string) => [...s.matchAll(/(?:^|\D)([01]?\d|2[0-3])\s*[:hH]\s*([0-5]\d)?(?!\d)/g)]
  .map((m) => `${m[1].padStart(2, "0")}:${m[2] || "00"}`);

/** Sugere o destino de cada valor. Sem cadastro igual ou parecido: cria, se puder. */
export function suggestLinks(groups: LinkGroup[], options: LinkOption[], canCreate: boolean): Record<string, LinkSuggestion> {
  const out: Record<string, LinkSuggestion> = {};
  const created: LinkGroup[] = [];
  for (const g of groups) {
    const exact = options.find((o) => nameKey(o.name) === g.key);
    if (exact) { out[g.key] = { choice: `id:${exact.id}`, match: "exact" }; continue; }
    let similar = closest(g.label, options, (o) => o.name);
    const t = canCreate ? [] : times(g.label);
    if (t.length >= 2) {
      // Horário escrito na planilha: só vale jornada com a mesma entrada e saída
      const same = options.filter((o) => String(o.entry_time || "").slice(0, 5) === t[0] && String(o.exit_time || "").slice(0, 5) === t[t.length - 1]);
      similar = same.length === 1 ? same[0] : null;
    }
    if (similar) { out[g.key] = { choice: `id:${similar.id}`, match: "similar" }; continue; }
    if (!canCreate) { out[g.key] = { choice: "skip", match: "none" }; continue; }
    // "Repositor" e "Repositora" na mesma planilha viram um cadastro só
    const twin = closest(g.label, created, (c) => c.label);
    if (twin) { out[g.key] = { choice: `new:${twin.key}`, match: "similar" }; continue; }
    created.push(g);
    out[g.key] = { choice: `new:${g.key}`, match: "none" };
  }
  return out;
}

/** Destino final de um valor, seguindo "usar o mesmo que outro valor da planilha". */
export function resolveChoice(value: string | undefined, choices: Record<string, LinkChoice>): LinkChoice {
  let key = nameKey(value);
  const seen = new Set<string>();
  while (key && !seen.has(key)) {
    seen.add(key);
    const c = choices[key] || "skip";
    if (!c.startsWith("new:") || c === `new:${key}`) return c;
    key = c.slice(4);
  }
  return "skip";
}
