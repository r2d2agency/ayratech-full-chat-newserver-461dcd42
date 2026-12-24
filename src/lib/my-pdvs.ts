import type { DayPlan } from './day-plan.ts';
import type { PostponedInfo } from './week-panel.ts';

// "Meus PDVs": o promotor escolhe a loja do dia. A rota nasce no check-in; até o
// servidor receber, o aparelho trabalha com uma cópia montada aqui, com os
// mesmos ids que o servidor vai gravar. Funções puras.

export interface MyPdv {
  id: string; name: string; address: string | null; city: string | null; type?: string | null;
  /** Ausentes enquanto o servidor ou a lista guardada forem de antes destes campos. */
  client_name?: string | null; neighborhood?: string | null; state?: string | null; zip_code?: string | null;
  latitude: any; longitude: any; radius_meters: any; geofence_polygon: any;
  visits_per_week: number; done_this_week: number; done_today: boolean; product_ids: string[];
  teammate: { name: string; status: string } | null;
  postponed?: PostponedInfo | null;
  /** Colegas que têm esta loja no plano de hoje. */
  planned_by?: string[];
}

export interface MyPdvs {
  enabled: boolean; today?: string; week_start?: string; organization_id?: string;
  brand?: { id: string; name: string | null; logo_url: string | null };
  checklist?: Record<string, any>;
  products?: Record<string, any>;
  pdvs?: MyPdv[];
  /** Plano de hoje. `undefined`: servidor ainda sem esta função. */
  plan?: DayPlan | null;
}

/** Segunda-feira da semana de `date` ('YYYY-MM-DD'). */
export function weekStartOf(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export type PdvState = 'open' | 'postponed' | 'done_today' | 'missing' | 'met' | 'free';
export interface PdvRow { pdv: MyPdv; done: number; goal: number; state: PdvState; route: any | null; teammate: MyPdv['teammate']; postponed: { date: string; reason: string; by: string | null } | null }

const OPEN = ['scheduled', 'confirmed', 'in_progress'];

/**
 * Lojas na ordem de trabalho: a aberta, as adiadas, as que faltam na semana (mais atrasadas
 * primeiro), as sem meta, as que já cumpriram e as atendidas hoje.
 */
export function pdvRows(data: MyPdvs, todayRoutes: any[], today: string): PdvRow[] {
  // Lista baixada em outra semana ou outro dia: as contagens não valem mais.
  const sameWeek = data.week_start === weekStartOf(today);
  const sameDay = data.today === today;
  const rows = (data.pdvs || []).map((pdv): PdvRow => {
    const mine = todayRoutes.filter((r) => String(r.pdv_id) === String(pdv.id) && !r.executed_by_other);
    const open = mine.find((r) => r.status === 'in_progress') || mine.find((r) => OPEN.includes(r.status)) || null;
    const finished = mine.find((r) => r.status === 'completed') || null;
    // Hoje é contado à parte: a lista pode ser anterior à visita que acabou de
    // terminar neste aparelho.
    const doneToday = sameDay && pdv.done_today;
    const before = sameWeek ? pdv.done_this_week - (doneToday ? 1 : 0) : 0;
    const done = before + (finished || doneToday ? 1 : 0);
    const goal = pdv.visits_per_week || 0;
    // Adiada agora neste aparelho, ou antes por alguém e ainda não retomada.
    const local = mine.find((r) => r.status === 'postponed');
    const skip = data.plan?.date === today ? data.plan.items.find((i) => i.pdv_id === pdv.id)?.skip : null;
    const postponed = open || finished ? null
      : skip ? { date: today, reason: skip.reason, by: null } : local ? { date: today, reason: local.postponed_reason || 'Sem motivo', by: null } : pdv.postponed || null;
    const state: PdvState = open ? 'open' : finished ? 'done_today' : postponed ? 'postponed' : !goal ? 'free' : done < goal ? 'missing' : 'met';
    return { pdv, done, goal, state, route: open || finished, postponed, teammate: sameDay ? pdv.teammate : null };
  });
  const order: Record<PdvState, number> = { open: 0, postponed: 1, missing: 2, free: 3, met: 4, done_today: 5 };
  return rows.sort((a, b) => order[a.state] - order[b.state]
    || (b.goal - b.done) - (a.goal - a.done) || a.pdv.name.localeCompare(b.pdv.name, 'pt-BR'));
}

/** Rota da loja escolhida, no mesmo formato que o servidor devolve. */
export function buildChosenRoute(data: MyPdvs, pdv: MyPdv, today: string, employeeId: string | null, newId: () => string) {
  const id = newId();
  const executions = pdv.product_ids.map((pid) => data.products?.[pid]).filter(Boolean).map((p) => ({
    ...p, id: newId(), route_id: id, route_brand_id: null, status: 'pending', checked: false, qty_store: 0, qty_stock: 0, qty_total: 0,
  }));
  const needsPhoto = data.checklist?.require_category_photos !== false;
  const categories = new Map<string, any>();
  for (const e of executions) {
    const key = String(e.category_id ?? null);
    if (!categories.has(key)) {
      categories.set(key, { route_id: id, category_id: e.category_id ?? null, route_brand_id: null, category_name: e.category_name || 'Sem nome', status: 'pending', products_unlocked: !needsPhoto });
    }
  }
  const summary = {
    id, organization_id: data.organization_id, promoter_id: employeeId, executor_id: null, pdv_id: pdv.id, brand_id: data.brand?.id,
    visit_date: today, status: 'scheduled', scheduled_time: null, window_start: null, window_end: null, slot_key: '00:00',
    checkin_at: null, completed_at: null, progress_pct: 0, self_started: true, executed_by_other: false, promoter_role: 'titular',
    pdv_name: pdv.name, pdv_address: pdv.address, pdv_city: pdv.city, pdv_lat: pdv.latitude, pdv_lng: pdv.longitude,
    pdv_radius: pdv.radius_meters, pdv_type: pdv.type || 'pdv', pdv_geofence_polygon: pdv.geofence_polygon,
    brand_name: data.brand?.name, brand_logo: data.brand?.logo_url, product_count: executions.length, products_done: 0,
    ...data.checklist,
  };
  const detail = {
    ...summary, executions, photos: [], postponed_items: [], category_statuses: [...categories.values()],
    route_brands: [], is_multi_brand: false, time_window: { has_window: false, enforced: false }, checkin_window_config: { enabled: false },
  };
  return { summary, detail, request: { pdv_id: pdv.id, executions: executions.map((e) => ({ id: e.id, product_id: e.product_id })) } };
}

export type ChosenRoute = ReturnType<typeof buildChosenRoute>;
