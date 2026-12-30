// Canonical time calculation for the time-clock module.
//
// This is the single source of truth for "how many minutes did this person
// work on this day". It was extracted from the inline algorithm that used to
// live in routes/rh.js (GET /consolidated-timesheet) so that the Cartão de
// Ponto and the consolidated timesheet cannot drift apart — they used to be
// two independent implementations, which is how day/total mismatches got in.
//
// The module is intentionally pure: no database access, no Date.now() for
// civil dates. Callers pass the punches already grouped by day.

export const TZ = 'America/Sao_Paulo';

export const DEFAULT_ENTRY = '08:00';
export const DEFAULT_EXIT = '17:00';
export const DEFAULT_PUNCH_TOLERANCE = 15;

export function formatHHMM(minutes) {
  const m = Math.max(0, Math.round(minutes || 0));
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function parseHHMMToMinutes(value) {
  if (!value) return null;
  const match = String(value).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}

// Postgres TIME columns come back as 'HH:MM:SS' strings.
export function timeColumnToMinutes(value) {
  if (!value) return null;
  const match = String(value).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

// Postgres TIME WITH TIME ZONE / timestamptz come back as Date. For a punch we
// want the wall-clock time in São Paulo, not the server clock.
export function instantToSaoPauloMinutes(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d);
  const h = Number(parts.find((p) => p.type === 'hour')?.value);
  const m = Number(parts.find((p) => p.type === 'minute')?.value);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

// Classifies a civil date. Priority is deliberate: a holiday that falls on a
// Saturday is still a holiday, and a scheduled rest day is never a workday.
export function classifyDay({ date, isHoliday, isWorkday }) {
  if (isHoliday) return 'feriado';
  if (!isWorkday) return 'folga';
  return 'util';
}

function punchMinutes(punch) {
  if (!punch) return null;
  if (punch.minutes != null) return punch.minutes;
  if (punch.time) return parseHHMMToMinutes(punch.time);
  return instantToSaoPauloMinutes(punch.punched_at);
}

function byType(punches, type) {
  return punches.find((p) => p && p.punch_type === type) || null;
}

// Subtracts the scheduled break from a raw span. Non-positive or unknown
// breaks are ignored rather than guessed: a wrong break length silently
// moves every day total, which is worse than reporting jornada bruta.
function applyBreak(span, breakMinutes) {
  const b = Number(breakMinutes);
  if (!Number.isFinite(b) || b <= 0) return span;
  return Math.max(0, span - Math.min(b, span));
}

const DAY_ORDER = ['entrada', 'saida_intervalo', 'retorno_intervalo', 'saida'];
// Intervalo plausível entre a 2ª e a 3ª batida, e o mínimo do último período.
const MIN_GAP_MINUTES = 15;
const MAX_BREAK_MINUTES = 120;

/**
 * Tipo da batida na posição `index` de um dia digitado pelo RH ('HH:MM' em ordem).
 * A última é a saída, menos quando o dia tem três e a terceira vem logo depois
 * da segunda: é a volta do intervalo de um dia em andamento. Como "saída", ela
 * encerrava o dia, e a saída de verdade, batida depois no app, ficava de fora.
 */
export function punchTypeAt(times, index) {
  if (index === 0) return 'entrada';
  if (index === times.length - 1) {
    const pause = times.length === 3 ? parseHHMMToMinutes(times[2]) - parseHHMMToMinutes(times[1]) : null;
    return pause != null && pause <= MAX_BREAK_MINUTES ? 'retorno_intervalo' : 'saida';
  }
  return index % 2 === 1 ? 'saida_intervalo' : 'retorno_intervalo';
}

/**
 * Dia com as quatro batidas e um tipo trocado (ex.: o RH lançou o retorno como
 * "saída"). O horário mostra o que aconteceu: entrada, intervalo, retorno e
 * saída. Pelo tipo, a tarde inteira sumia da conta. Devolve as batidas com o
 * tipo certo, sem mexer no que está gravado. Quando os tipos já estão certos ou
 * o desenho do dia não deixa claro (batida repetida, retorno esquecido),
 * devolve a própria lista. Espera as batidas em ordem de horário.
 */
export function withDayTypes(list) {
  if (list.length !== 4 || list.every((p, i) => p?.punch_type === DAY_ORDER[i])) return list;
  if (list[0]?.punch_type !== 'entrada' || list.slice(1).some((p) => p?.punch_type === 'entrada')) return list;
  const [a, b, c, d] = list.map(punchMinutes);
  if ([a, b, c, d].some((m) => m == null)) return list;
  const pause = c - b;
  if (b - a < MIN_GAP_MINUTES || d - c < MIN_GAP_MINUTES || pause < MIN_GAP_MINUTES || pause > MAX_BREAK_MINUTES) return list;
  return list.map((p, i) => ({ ...p, punch_type: DAY_ORDER[i] }));
}

/**
 * Minutes actually worked on a single day.
 *
 * Primary path pairs entrada→saida_intervalo and retorno_intervalo→saida, which
 * already excludes the break without needing to know how long it was. The
 * fallbacks cover punch sequences that don't follow that shape (a two-punch day
 * with no break marks, or an odd number of punches) and only then subtract the
 * break explicitly, so we never subtract it twice.
 *
 * A two-punch day has no break mark to subtract, but the schedule still
 * declares one (break_start/break_end/break_minutes). Without subtracting it
 * the day reads as jornada bruta, which overstates it by the length of lunch.
 */
export function workedMinutes(punches, { tolerance = 0, expectedEntry = null, expectedExit = null, breakMinutes = null } = {}) {
  const list = withDayTypes((punches || []).slice().sort(
    (a, b) => new Date(a.punched_at || 0) - new Date(b.punched_at || 0)
  ));
  if (list.length < 2) return 0;

  const entrada = byType(list, 'entrada');
  const saidaInt = byType(list, 'saida_intervalo');
  const retorno = byType(list, 'retorno_intervalo');
  const saida = byType(list, 'saida');

  let total = 0;

  // 1. Two clean periods: entrada → saida_intervalo, retorno_intervalo → saida.
  if (entrada && saidaInt && retorno && saida) {
    const a = punchMinutes(entrada);
    const b = punchMinutes(saidaInt);
    const c = punchMinutes(retorno);
    const d = punchMinutes(saida);
    if (a != null && b != null && b > a) total += b - a;
    if (c != null && d != null && d > c) total += d - c;
    return total;
  }

  // 2. entrada → saida with no break marks: the span is jornada bruta, so the
  //    declared break has to come off, capped so it can never exceed the day.
  if (entrada && saida) {
    const a = punchMinutes(entrada);
    const d = punchMinutes(saida);
    if (a != null && d != null && d > a) return applyBreak(d - a, breakMinutes);
  }

  // 3. A full four-punch sequence missing one of the middle marks: subtract the
  //    interval between the two middle punches, capped so a missing mark can
  //    never invent a negative or absurd day.
  if (list.length >= 3) {
    const a = punchMinutes(list[0]);
    const d = punchMinutes(list[list.length - 1]);
    if (a != null && d != null && d > a) {
      const b = punchMinutes(list[1]);
      const c = punchMinutes(list[list.length - 2]);
      if (b != null && c != null && c > b) return Math.max(0, d - a - (c - b));
      return d - a;
    }
  }

  // 4. Períodos iniciados mas não fechados: o tempo trabalhado até a última
  //    batida existe mesmo sem retorno/saída final. Um dia com entrada +
  //    saída_intervalo (ex.: 07:26 → 13:14) não pode virar 00:00 só porque o
  //    promotor não bateu o retorno. Contamos cada período iniciado; o tempo
  //    do intervalo não é somado (a última batida é justamente a saída dele).
  const morningEnd = saidaInt || retorno || saida || list[list.length - 1];
  if (entrada && morningEnd) {
    const a = punchMinutes(entrada);
    const b = punchMinutes(morningEnd);
    if (a != null && b != null && b > a) total += b - a;
  }
  if (retorno) {
    const afternoonEnd = saida || list[list.length - 1];
    const c = punchMinutes(retorno);
    const d = punchMinutes(afternoonEnd);
    if (c != null && d != null && d > c) total += d - c;
  }

  // 5. Sequência genérica sem tipos reconhecidos: primeira → última.
  if (total === 0 && list.length >= 2) {
    const a = punchMinutes(list[0]);
    const d = punchMinutes(list[list.length - 1]);
    if (a != null && d != null && d > a) total = d - a;
  }

  return total;
}

/**
 * Credit / debit for a day, in minutes.
 *
 * Credit is worked time beyond the expected workday. For days with punches,
 * the configured tolerance is deducted from the daily deficit; an unpunched
 * day receives no tolerance.
 */
export function dayBalance({ punches, schedule = {}, dayType = 'util', tolerance = {} }) {
  const worked = workedMinutes(punches, schedule);
  // The worked figure has the break off. Expected time has it off too, or a
  // normal day would look short by exactly the length of lunch.
  const result = {
    workedMinutes: worked,
    creditMinutes: 0,
    debitMinutes: 0,
    dayType,
  };

  if (dayType !== 'util') return result;

  const expected = schedule.expectedMinutes != null
    ? schedule.expectedMinutes
    : (() => {
        const e = schedule.entryMinutes ?? null;
        const x = schedule.exitMinutes ?? null;
        if (e == null || x == null) return 0;
        const span = x - e;
        // daily_hours already means net time, but an entry/exit pair means the
        // wall-clock span, which contains the break. Take it off here so the
        // two stay comparable.
        return applyBreak(span, schedule.breakMinutes);
      })();
  if (!expected) return result;

  const delta = worked - expected;
  if (delta > 0) {
    result.creditMinutes = delta;
  } else if (delta < 0) {
    const configuredTolerance = Number(tolerance.minutes ?? DEFAULT_PUNCH_TOLERANCE);
    const allowance = punches?.length && Number.isFinite(configuredTolerance)
      ? Math.max(0, configuredTolerance)
      : 0;
    result.debitMinutes = Math.max(0, Math.abs(delta) - allowance);
  }
  return result;
}

/**
 * Accumulates day results into period totals. Kept here so the totals row on
 * the screen and the totals row in the PDF come from one implementation.
 */
export function accumulate(days) {
  const totals = {
    workedMinutes: 0,
    expectedMinutes: 0,
    creditMinutes: 0,
    debitMinutes: 0,
    balanceMinutes: 0,
    saldoMinutes: 0,
    daysWorked: 0,
    daysAbsent: 0,
  };
  for (const day of days || []) {
    totals.workedMinutes += day.workedMinutes || 0;
    totals.creditMinutes += day.creditMinutes || 0;
    totals.debitMinutes += day.debitMinutes || 0;
    if (day.dayType === 'util') {
      // Only a workday carries an expectation. A holiday, weekend or approved
      // absence contributes none, so a month with four holidays does not
      // quietly read as a deficit.
      totals.expectedMinutes += day.expectedMinutes || 0;
      if ((day.workedMinutes || 0) > 0) totals.daysWorked += 1;
      else totals.daysAbsent += 1;
    } else if (day.dayType === 'atestado') {
      // Só o que foi cumprido no dia (ver lib/medical-day.js). Sem isto as horas
      // do atestado entravam no banco como saldo positivo.
      totals.expectedMinutes += day.expectedMinutes || 0;
    }
  }
  totals.balanceMinutes = totals.creditMinutes - totals.debitMinutes;
  // The month is measured against the schedule, not against the tolerance:
  // tolerance decides whether a single day gets flagged, this decides whether
  // the month lands in credit, in deficit, or level.
  //
  // workedMinutes covers every day while expectedMinutes covers only
  // workdays, so time spent on a holiday or a rest day lands here as credit.
  // That is the intent: someone who showed up on a holiday worked those hours.
  totals.saldoMinutes = totals.workedMinutes - totals.expectedMinutes;
  totals.worked = formatHHMM(totals.workedMinutes);
  totals.expected = formatHHMM(totals.expectedMinutes);
  totals.credit = formatHHMM(totals.creditMinutes);
  totals.debit = formatHHMM(totals.debitMinutes);
  return totals;
}
