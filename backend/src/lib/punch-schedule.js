// Jornada usada para liberar o ponto no app quando não há escala no dia.
// A tela inicial (GET /home) e o registro (POST /punch) usam esta mesma regra:
// com regras separadas, o botão bloqueava um horário que o registro aceitava
// (e vice-versa).

import { resolveDaySchedule, normalizeDow } from './work-schedule.js';
import { DEFAULT_ENTRY, DEFAULT_EXIT, formatHHMM } from './time-calc.js';

const hhmmOf = (minutes) => (minutes == null ? null : formatHHMM(minutes));

// True when a jornada carries no real intent: the flat legacy "08:00-17:00", or
// the DEFAULT_SCHEDULE the collaborator form pre-fills (08:00-17:00 with an
// identical dayConfig on every day). Such a value must not outrank the
// organization's global jornada, or the app rejects a legitimate early punch.
export function isAutoFilledJornada(raw) {
  if (raw == null) return true;
  let parsed = raw;
  if (typeof raw === 'string') {
    const str = raw.trim();
    if (!str) return true;
    if (!str.startsWith('{')) return /^0?8:00\s*(?:-|até|ate|ao)\s*0?17:00$/i.test(str);
    try { parsed = JSON.parse(str); } catch { return true; }
  }
  if (!parsed || typeof parsed !== 'object') return true;
  const isDefaultWindow = (c) => (c?.entry ?? c?.start) === '08:00' && (c?.exit ?? c?.end) === '17:00';
  const defaultDays = { seg: true, ter: true, qua: true, qui: true, sex: true, sab: false, dom: false };
  // A change in which days are workdays is real intent even when the hours
  // themselves are the default 08:00-17:00 (e.g. enabling Saturday while keeping
  // default hours). Otherwise a customized "folga só no domingo" schedule is
  // mistaken for the auto-filled default and the point falls back to the org
  // default, which rests on Saturday.
  if (parsed.days && typeof parsed.days === 'object') {
    for (const k of Object.keys(defaultDays)) {
      if (parsed.days[k] !== undefined && Boolean(parsed.days[k]) !== defaultDays[k]) return false;
    }
  }
  const dayConfig = parsed.dayConfig;
  const anyFilledDay = dayConfig && typeof dayConfig === 'object'
    ? Object.values(dayConfig).some((d) => d && (d.entry || d.start) && (d.exit || d.end) && !isDefaultWindow(d))
    : false;
  // A dayConfig block on a day that is off by default (sab/dom) is also intent,
  // even with default hours.
  const hasNonDefaultDayConfig = dayConfig && typeof dayConfig === 'object'
    ? Object.keys(dayConfig).some((k) => !defaultDays[k] && dayConfig[k] && (dayConfig[k].entry || dayConfig[k].start) && (dayConfig[k].exit || dayConfig[k].end))
    : false;
  if (anyFilledDay || hasNonDefaultDayConfig) return false;
  // No dayConfig at all, or every day is 08:00-17:00: only the top-level window
  // decides, and it counts as intent only if it is not the default.
  if (isDefaultWindow(parsed)) return true;
  return !isDefaultWindow(parsed) && !parsed.entry && !parsed.exit && !parsed.work_start;
}

/**
 * Jornada do dia sem escala: a da ficha, se foi realmente definida; senão a da
 * empresa; senão 08:00-17:00. `dow` é o dia no padrão do Postgres (0 = domingo).
 */
export function resolvePunchJornada({ employee, organizationSchedule, dow }) {
  const resolved = resolveDaySchedule({
    scale: null,
    employee: isAutoFilledJornada(employee) ? null : employee,
    organizationSchedule,
    isoDow: normalizeDow(dow),
  });
  // Quem trabalha num horário explícito bate o ponto mesmo em dia sem marcação;
  // a folga só vale quando a própria ficha ou a empresa desligou o dia.
  if (resolved.isWorkday === false && resolved.source !== 'JORNADA_FUNCIONARIO') {
    return { start: null, end: null, source: 'JORNADA_GLOBAL', dayOff: true };
  }
  if (resolved.isWorkday === false && resolved.entry == null) {
    return { start: null, end: null, source: 'JORNADA_FUNCIONARIO', dayOff: true };
  }
  if (resolved.source === 'PADRAO') {
    return { start: DEFAULT_ENTRY, end: DEFAULT_EXIT, source: 'PADRAO', dayOff: false };
  }
  return { start: hhmmOf(resolved.entry), end: hhmmOf(resolved.exit), source: resolved.source, dayOff: false };
}
