// Regras das séries de rotas recorrentes, sem acesso a banco.
// Usadas na criação (POST /routes) e na edição da série (PUT /routes/:id/series),
// para que as duas telas gerem exatamente as mesmas datas, marcas e checklists.
// Dias da semana: 0=Dom, 1=Seg ... 6=Sáb.

const DAY_MS = 86400000;
export const MAX_SERIES_DATES = 800;

export const weekdayOf = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

const addDays = (date, days) => new Date(new Date(`${date}T12:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);

const mondayOf = (date) => addDays(date, -((weekdayOf(date) + 6) % 7));

const sortedWeekdays = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number))].sort((a, b) => a - b);

// Séries sem data final: as rotas são criadas pelo menos 3 meses à frente (mais um
// intervalo, para séries espaçadas sempre terem a próxima visita) e a rotina
// diária renewOpenSeries vai completando.
const OPEN_SERIES_MONTHS = 3;

export function addMonthsClamped(date, months) {
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last)); // dia 31 vira 30/28 só nos meses curtos
  return d.toISOString().slice(0, 10);
}

export function openEndedUntil(from, type, interval) {
  const n = Math.max(1, Number(interval) || 1);
  if (type === 'monthly') return addMonthsClamped(from, OPEN_SERIES_MONTHS + n);
  return addDays(addMonthsClamped(from, OPEN_SERIES_MONTHS), type === 'weekly' ? 7 * n : Math.max(7, n));
}

// Série antiga sem data final: a criação parava em 3 meses. Se as últimas rotas
// ainda existem, ela segue valendo; se o fim sumiu, alguém cancelou a série.
export function legacySeriesIntact(rows, { type, interval }) {
  if (rows.length < 2) return false; // uma rota solta não prova uma série
  const dates = rows.map((r) => r.visit_date).sort();
  const created = rows.map((r) => new Date(r.created_at).toISOString().slice(0, 10)).sort()[0];
  const start = created < dates[0] ? created : dates[0];
  const period = Math.max(1, Number(interval) || 1) * (type === 'monthly' ? 31 : 7);
  return dates[dates.length - 1] >= addDays(addMonthsClamped(start, OPEN_SERIES_MONTHS), -2 * period);
}

export function parseRecurrence(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return null; }
}

// Normaliza o payload de checklists de uma marca:
// aceita { checklists: [{checklist_id, weekdays}] } ou o legado { checklist_id, weekdays }
export function normalizeBrandChecklists(mb) {
  if (!mb) return [];
  if (Array.isArray(mb.checklists) && mb.checklists.length > 0) {
    return mb.checklists
      .filter((c) => c && c.checklist_id)
      .map((c) => ({
        checklist_id: c.checklist_id,
        weekdays: Array.isArray(c.weekdays) ? c.weekdays.map(Number) : [],
      }));
  }
  if (mb.checklist_id) {
    return [{ checklist_id: mb.checklist_id, weekdays: Array.isArray(mb.weekdays) ? mb.weekdays.map(Number) : [] }];
  }
  return [];
}

// Retorna os checklists da marca aplicáveis numa data (0=Dom..6=Sáb).
// Checklist sem dias definidos aplica-se em todas as datas geradas (catch-all).
// Quando um checklist é restrito a dias específicos que incluem essa data,
// ele tem prioridade exclusiva sobre os catch-all — evita que um checklist
// antigo "todos os dias" seja mesclado (e dilua as regras) com um checklist
// novo criado especificamente para aquele dia.
export function checklistsForWeekday(entries, weekday) {
  if (!entries || entries.length === 0) return [];
  const specific = entries.filter((c) => Array.isArray(c.weekdays) && c.weekdays.length > 0 && c.weekdays.includes(weekday));
  if (specific.length > 0) return specific;
  return entries.filter((c) => !c.weekdays || c.weekdays.length === 0);
}

// Forma guardada em merch_routes.recurrence e devolvida à tela de edição.
export function normalizeBrandsConfig(brands) {
  return (Array.isArray(brands) ? brands : [])
    .filter((b) => b?.brand_id)
    .map((b) => ({
      brand_id: b.brand_id,
      weekdays: sortedWeekdays(b.weekdays),
      checklists: normalizeBrandChecklists(b).map((c) => ({ checklist_id: c.checklist_id, weekdays: sortedWeekdays(c.weekdays) })),
    }));
}

// Dias de cada marca numa recorrência semanal (Set vazio = todas as datas geradas).
// A marca também roda nos dias exigidos por qualquer um dos seus checklists.
export function computeBrandWeekdays(brands) {
  const result = {};
  for (const mb of brands || []) {
    const wds = new Set(Array.isArray(mb.weekdays) ? mb.weekdays.map(Number) : []);
    const entries = normalizeBrandChecklists(mb);
    const anyChecklistAllDays = entries.length > 0 && entries.some((c) => !c.weekdays || c.weekdays.length === 0);
    // Marca sem dias e com checklist "todos os dias" vale em todas as datas.
    // Com dias escolhidos na marca, eles são respeitados.
    if (wds.size > 0 || !anyChecklistAllDays) {
      for (const c of entries) for (const w of c.weekdays || []) wds.add(Number(w));
    }
    result[mb.brand_id] = wds;
  }
  return result;
}

export function generateRouteDates({ visit_date, recurrence_type, recurrence_interval, recurrence_until, recurrence_weekdays, brands }) {
  if (!recurrence_type || recurrence_type === 'none') return [visit_date];

  const hasBrands = Array.isArray(brands) && brands.length > 0;
  // Dias efetivos = união dos dias das marcas (com recurrence_weekdays de reserva)
  let effectiveWeekdays = recurrence_weekdays;
  if (hasBrands && recurrence_type === 'weekly') {
    const union = new Set();
    let anyBrandWithoutWeekdays = false;
    const perBrand = computeBrandWeekdays(brands);
    for (const mb of brands) {
      const set = perBrand[mb.brand_id];
      if (!set || set.size === 0) anyBrandWithoutWeekdays = true;
      else for (const w of set) union.add(w);
    }
    if (anyBrandWithoutWeekdays && Array.isArray(recurrence_weekdays)) {
      for (const w of recurrence_weekdays) union.add(Number(w));
    }
    if (union.size > 0) effectiveWeekdays = [...union];
  }

  const dates = new Set();
  const startDate = new Date(`${visit_date}T12:00:00Z`);
  const endDate = new Date(`${recurrence_until || openEndedUntil(visit_date, recurrence_type, recurrence_interval)}T12:00:00Z`);
  const interval = Math.max(1, Number(recurrence_interval) || 1);
  const ymd = (d) => d.toISOString().split('T')[0];
  const current = new Date(startDate);

  if (recurrence_type === 'weekly' && effectiveWeekdays?.length > 0) {
    // Parte da segunda-feira: assim a última semana não perde dias quando a
    // data de início cai no fim da semana e a data fim no começo.
    current.setUTCDate(current.getUTCDate() - ((current.getUTCDay() + 6) % 7));
  }
  if (recurrence_type === 'monthly') {
    for (let k = 0; ; k += interval) {
      const date = addMonthsClamped(visit_date, k);
      if (date > ymd(endDate)) break;
      dates.add(date);
    }
    return [...dates].sort();
  }
  while (current <= endDate) {
    if (recurrence_type === 'daily') {
      dates.add(ymd(current));
      current.setUTCDate(current.getUTCDate() + interval);
    } else if (recurrence_type === 'weekly') {
      if (effectiveWeekdays?.length > 0) {
        for (const wd of effectiveWeekdays) {
          const d = new Date(current);
          d.setUTCDate(d.getUTCDate() + ((Number(wd) + 6) % 7)); // Seg=0..Dom=6
          if (d >= startDate && d <= endDate) dates.add(ymd(d));
        }
      } else {
        dates.add(ymd(current));
      }
      current.setUTCDate(current.getUTCDate() + 7 * interval);
    } else {
      break;
    }
  }
  return [...dates].sort();
}

// O que cada data da série deve ter. checklist_ids vazio = usar o checklist
// ativo padrão da marca. Segue as mesmas regras do POST /routes.
export function planSeries(input) {
  const brands = input.brands;
  const isMulti = brands.length > 1;
  const weekly = input.recurrence_type === 'weekly';
  const perBrand = weekly ? computeBrandWeekdays(brands) : {};
  const plan = [];
  for (const date of generateRouteDates(input)) {
    const wd = weekdayOf(date);
    const list = [];
    for (const mb of brands) {
      const entries = normalizeBrandChecklists(mb);
      let ids = checklistsForWeekday(entries, wd).map((c) => c.checklist_id);
      if (isMulti) {
        const set = perBrand[mb.brand_id];
        if (set && set.size > 0 && !set.has(wd)) continue;
        // A marca roda neste dia, mas nenhum checklist foi marcado para ele:
        // usa o primeiro checklist da marca em vez de sumir com a rota do dia.
        if (entries.length > 0 && ids.length === 0) ids = [entries[0].checklist_id];
      } else if (entries.length > 0 && ids.length === 0) {
        ids = [entries[0].checklist_id];
      }
      list.push({ brand_id: mb.brand_id, checklist_ids: ids });
    }
    if (list.length > 0) plan.push({ date, brands: list });
  }
  return plan;
}

// Séries antigas não têm series_id. As rotas de uma mesma criação são gravadas
// em sequência, com datas crescentes. `rows` já vem filtrado por promotor, PDV,
// autor e recorrência iguais. Na dúvida separa: é melhor deixar uma rota de fora
// do que mexer em outra série.
export function pickLegacySeries(rows, baseId) {
  const ordered = [...rows].sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || a.visit_date.localeCompare(b.visit_date));
  let group = [];
  for (const row of ordered) {
    const prev = group[group.length - 1];
    const newGroup = prev && (
      new Date(row.created_at) - new Date(prev.created_at) > 60000
      || row.visit_date < addDays(prev.visit_date, -7)
      || group.some((g) => g.visit_date === row.visit_date)
    );
    if (newGroup) {
      if (group.some((g) => g.id === baseId)) return group;
      group = [];
    }
    group.push(row);
  }
  return group.some((g) => g.id === baseId) ? group : rows.filter((r) => r.id === baseId);
}

// Deduz a configuração por marca a partir das rotas existentes. Uma marca (ou
// checklist) vale para um dia da semana quando aparece em pelo menos metade das
// rotas daquele dia, para que um ajuste avulso não vire regra.
export function inferBrandsConfig(rows, recurrenceType) {
  const totals = {};
  const brandCount = new Map();
  for (const row of rows) {
    const wd = weekdayOf(row.visit_date);
    totals[wd] = (totals[wd] || 0) + 1;
    for (const b of row.brands) {
      if (!brandCount.has(b.brand_id)) brandCount.set(b.brand_id, { days: {}, checklists: new Map() });
      const info = brandCount.get(b.brand_id);
      info.days[wd] = (info.days[wd] || 0) + 1;
      for (const id of b.checklist_ids) {
        if (!info.checklists.has(id)) info.checklists.set(id, {});
        const days = info.checklists.get(id);
        days[wd] = (days[wd] || 0) + 1;
      }
    }
  }
  const seriesDays = sortedWeekdays(Object.keys(totals));
  const result = [];
  for (const [brand_id, info] of brandCount) {
    const days = sortedWeekdays(Object.keys(info.days).filter((wd) => info.days[wd] * 2 >= totals[wd]));
    if (days.length === 0) continue;
    const checklists = [...info.checklists]
      .map(([checklist_id, c]) => ({ checklist_id, weekdays: days.filter((wd) => (c[wd] || 0) * 2 >= info.days[wd]) }))
      .filter((c) => c.weekdays.length > 0);
    // Um checklist restrito a dias exclui os "todos os dias" naquela data, por
    // isso ou todos ficam sem dias ou todos ficam com os dias explícitos.
    const reference = recurrenceType === 'daily' ? seriesDays : days;
    if (recurrenceType === 'monthly' || checklists.every((c) => c.weekdays.join() === reference.join())) {
      for (const c of checklists) c.weekdays = [];
    }
    result.push({ brand_id, weekdays: recurrenceType === 'weekly' ? days : [], checklists });
  }
  return result;
}

const brandsKey = (brands) => JSON.stringify(
  normalizeBrandsConfig(brands)
    .map((b) => ({ ...b, checklists: [...b.checklists].sort((x, y) => x.checklist_id.localeCompare(y.checklist_id)) }))
    .sort((a, b) => a.brand_id.localeCompare(b.brand_id))
);

export function sameSeriesConfig(a, b) {
  return (a.recurrence_type || 'none') === (b.recurrence_type || 'none')
    && Number(a.recurrence_interval || 1) === Number(b.recurrence_interval || 1)
    && (a.recurrence_until || '') === (b.recurrence_until || '')
    && a.visit_date === b.visit_date
    && brandsKey(a.brands) === brandsKey(b.brands);
}

// Compara o planejado com o que existe. `open` são as rotas que podem mudar e
// `kept` as já iniciadas, concluídas ou justificadas, cujas datas não recebem
// uma segunda rota. Rotas na mesma data são aproveitadas, para o id não mudar. Na troca
// de dias (ex.: seg/qua/sex -> qui/sáb), as rotas da semana são movidas para os
// dias novos; só a sobra é removida e só o que falta é criado.
export function diffSeries(plan, open, kept, cutoff) {
  const keptDates = new Set(kept.map((r) => r.visit_date));
  const byDate = new Map();
  for (const row of open) if (!byDate.has(row.visit_date)) byDate.set(row.visit_date, row);
  const update = [];
  const create = [];
  const used = new Set();
  for (const item of plan) {
    if (item.date < cutoff) continue;
    const row = byDate.get(item.date);
    if (row) { update.push({ row, brands: item.brands }); used.add(row.id); }
    else if (!keptDates.has(item.date)) create.push(item);
  }
  const leftover = open.filter((r) => !used.has(r.id)).sort((a, b) => a.visit_date.localeCompare(b.visit_date));
  const moved = new Set();
  const toCreate = create.filter((item) => {
    const row = leftover.find((r) => !moved.has(r.id) && mondayOf(r.visit_date) === mondayOf(item.date));
    if (!row) return true;
    moved.add(row.id);
    update.push({ row, brands: item.brands, newDate: item.date });
    return false;
  });
  return { update, create: toCreate, remove: leftover.filter((r) => !moved.has(r.id)) };
}
