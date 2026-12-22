// O que ainda falta para concluir a rota. Mesma regra do servidor
// (calculateRouteExecutionProgress em merch-routes.js), somando o que já foi
// feito no aparelho e ainda não subiu. Função pura, testada em
// tests/route-pending.test.ts.

export type PendingKind = 'before' | 'after' | 'products' | 'extra';

export interface PendingItem {
  kind: PendingKind;
  missing: number;
  route_brand_id: string | null;
  brand_name: string | null;
  category_id: string | null;
  category_name: string;
}

export interface LocalEvidence {
  completedExecs?: Record<string, boolean>;
  beforeUnlocked?: Record<string, boolean>;
  afterDone?: Record<string, boolean>;
  /** Chaves `extra_<categoria>_<marca>`. */
  extraPhotos?: Record<string, boolean>;
  photos?: any[];
}

export interface RouteProgress {
  pct: number;
  pending: PendingItem[];
  /** Só marcas com alguma tarefa. */
  brands: Record<string, { total: number; done: number; pct: number }>;
}

export const photoKey = (categoryId: any, routeBrandId: any) => `${categoryId ?? 'null'}_${routeBrandId || 'null'}`;

/**
 * A foto guardada no aparelho se perdeu? Só dá para afirmar isso com a rota
 * baixada do servidor DEPOIS do envio. Com uma cópia antiga na tela (internet
 * ruim, app reaberto), a foto já entregue parecia perdida e era pedida de novo.
 */
export const photoWasLost = ({ queued, savedAt, fetchedAt }: { queued: boolean; savedAt?: number; fetchedAt?: number }) =>
  !queued && !!fetchedAt && fetchedAt - (savedAt || 0) > 10 * 60_000;

// Para baixo: 100% só quando não falta nada.
const pctOf = (done: number, total: number) => (total > 0 ? Math.floor((done / total) * 100) : 0);

export function routeProgress(route: any, local: LocalEvidence = {}): RouteProgress {
  const brands: any[] = Array.isArray(route?.route_brands) ? route.route_brands : [];
  const pending: PendingItem[] = [];
  const perBrand: RouteProgress['brands'] = {};
  let total = 0;
  let done = 0;
  // Rota de uma marca só: o que foi gravado sem marca é dessa marca (igual ao servidor).
  const solo = brands.length === 1 ? brands[0].id : null;
  const brandOf = (v: any) => v || solo || null;

  const groups = new Map<string, { categoryId: any; rb: any; execs: any[] }>();
  for (const e of route?.executions || []) {
    const rb = brands.find((b) => b.id === brandOf(e.route_brand_id)) || null;
    // Produto de marca que saiu da rota, ou sem marca numa rota de várias
    // marcas: o app não mostra, então não pode travar.
    if (!rb && (e.route_brand_id || brands.length > 1)) continue;
    const key = photoKey(e.category_id, brandOf(e.route_brand_id));
    if (!groups.has(key)) groups.set(key, { categoryId: e.category_id ?? null, rb, execs: [] });
    groups.get(key)!.execs.push(e);
  }

  const photos = [...(route?.photos || []), ...(local.photos || [])];
  for (const [key, { categoryId, rb, execs }] of groups) {
    const cfg = rb || route;
    if (cfg.checklist_type === 'checkin_only') continue;
    const mode = cfg.category_photo_mode || 'both';
    const needsPhotos = cfg.require_category_photos !== false;
    const photoOnly = !cfg.require_stock_count && !cfg.require_validity_check;
    const status = (route.category_statuses || []).find((c: any) => photoKey(c.category_id, brandOf(c.route_brand_id)) === key);
    const countPhotos = (match: (p: any) => boolean) =>
      new Set(photos.filter((p) => p.photo_url && photoKey(p.category_id, brandOf(p.route_brand_id)) === key && match(p)).map((p) => p.photo_url)).size;

    // O aparelho pode ter guardado a foto na chave sem marca.
    const keys = solo ? [key, photoKey(categoryId, null)] : [key];
    const localHas = (map: Record<string, boolean> | undefined, prefix = '') => keys.some((k) => !!map?.[prefix + k]);
    let photosOk = true;
    const tally = (t: number, d: number, kind: PendingKind, missing = t - d) => {
      total += t;
      done += d;
      if (rb) {
        const b = (perBrand[rb.id] ||= { total: 0, done: 0, pct: 0 });
        b.total += t;
        b.done += d;
        b.pct = pctOf(b.done, b.total);
      }
      // Faltando a foto num checklist só de fotos, basta pedir a foto: ela resolve os produtos.
      if (d < t && !(kind === 'products' && photoOnly && !photosOk)) {
        pending.push({
          kind, missing, route_brand_id: rb?.id || null, brand_name: rb?.brand_name || null,
          category_id: categoryId, category_name: execs[0].category_name || 'Sem categoria',
        });
      }
    };

    if (needsPhotos && (mode === 'before' || mode === 'both')) {
      const ok = !!status?.category_before_photo || !!status?.products_unlocked || localHas(local.beforeUnlocked)
        || countPhotos((p) => p.photo_type === 'category_before') > 0;
      photosOk = photosOk && ok;
      tally(1, ok ? 1 : 0, 'before');
    }
    if (needsPhotos && (mode === 'after' || mode === 'both')) {
      const min = Math.max(1, parseInt(cfg.min_category_photos_after, 10) || 1);
      const count = countPhotos((p) => p.photo_type === 'category_after');
      const ok = !!status?.completed || localHas(local.afterDone) || (min === 1 && !!status?.category_after_photo) || count >= min;
      photosOk = photosOk && ok;
      tally(1, ok ? 1 : 0, 'after', Math.max(1, min - count));
    }

    const isDone = (e: any) => e.status === 'completed' || !!local.completedExecs?.[e.id];
    const natural = execs.filter((e) => e.exposure_point !== 'extra');
    const extra = execs.filter((e) => e.exposure_point === 'extra');
    // Só foto (sem contagem nem validade): as fotos valem pelos produtos.
    if (natural.length && !(photoOnly && needsPhotos && mode === 'after')) {
      tally(natural.length, photoOnly && photosOk ? natural.length : natural.filter(isDone).length, 'products');
    }
    if (extra.length) {
      const hasPhoto = localHas(local.extraPhotos, 'extra_') || countPhotos((p) => p.photo_type === 'extra_point' || p.exposure_point === 'extra') > 0;
      tally(extra.length, hasPhoto ? extra.length : extra.filter(isDone).length, 'extra');
    }
  }
  return { pct: pctOf(done, total), pending, brands: perBrand };
}

/** "Apti: foto DEPOIS de Sucos, 2 produto(s) de Biscoitos; Copini: ..." */
export function describePending(pending: PendingItem[]): string {
  const text = (p: PendingItem) =>
    p.kind === 'before' ? `foto ANTES de ${p.category_name}`
      : p.kind === 'after' ? `${p.missing > 1 ? `${p.missing} fotos` : 'foto'} DEPOIS de ${p.category_name}`
        : p.kind === 'extra' ? `ponto extra de ${p.category_name}`
          : `${p.missing} produto(s) de ${p.category_name}`;
  const byBrand = new Map<string, string[]>();
  for (const p of pending) byBrand.set(p.brand_name || '', [...(byBrand.get(p.brand_name || '') || []), text(p)]);
  return [...byBrand].map(([brand, list]) =>
    `${brand ? `${brand}: ` : ''}${list.slice(0, 4).join(', ')}${list.length > 4 ? ` e mais ${list.length - 4}` : ''}`).join('; ');
}
