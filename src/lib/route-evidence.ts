import { db } from './offline-db';

export const EVIDENCE_EVENT = 'promotor-route-evidence-dropped';

/**
 * O aparelho guarda que a foto da categoria "já foi tirada" para não pedir de
 * novo enquanto ela sobe. Quando o servidor diz que a foto não está lá, essa
 * marca precisa sumir; senão a categoria fica verde e a foto nunca é refeita.
 */
export async function forgetLocalEvidence(
  routeId: string,
  pending: Array<{ kind: string; category_id: string | null; route_brand_id?: string | null }>,
) {
  for (const p of pending) {
    const rb = p.route_brand_id || 'null';
    try {
      if (p.kind === 'after') {
        localStorage.removeItem(`promotor-after-photo:${routeId}:${p.category_id}:${rb}`);
        await db.offline_category_states.delete(`category:${routeId}:${p.category_id}:${rb}`);
      } else if (p.kind === 'before') {
        await db.offline_category_states.delete(`category-before:${routeId}:${p.category_id}:${rb}`);
      }
    } catch { /* armazenamento local indisponível */ }
  }
  window.dispatchEvent(new CustomEvent(EVIDENCE_EVENT, { detail: { routeId, pending } }));
}
