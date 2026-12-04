import { query } from '../db.js';
import { logWarn } from '../logger.js';

// Um colaborador pode ter mais de um supervisor: o principal continua em
// employees.direct_manager_id (ou supervisor_id, legado) e os demais ficam em
// employees.extra_manager_ids. Todos eles enxergam o colaborador.
let ready = null;
export function ensureExtraManagersColumn() {
  if (!ready) {
    ready = query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS extra_manager_ids UUID[] DEFAULT '{}'`)
      .catch((e) => { ready = null; logWarn('employees.extra_manager_ids.ensure_failed', { error: e?.message }); });
  }
  return ready;
}

/** SQL: o colaborador `alias` é da equipe do supervisor `param` (ex.: '$2'). */
export function managedBy(alias, param) {
  const a = alias ? `${alias}.` : '';
  return `(${a}direct_manager_id = ${param} OR ${a}supervisor_id = ${param} OR ${param} = ANY(COALESCE(${a}extra_manager_ids, '{}'::uuid[])))`;
}

/** Normaliza a lista vinda do formulário: ids únicos, sem vazios e sem o principal. */
export function normalizeManagerIds(value, primaryId) {
  const arr = Array.isArray(value) ? value : (typeof value === 'string' && value ? value.split(',') : []);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return [...new Set(arr.map((v) => String(v || '').trim()).filter((v) => uuid.test(v) && v !== primaryId))];
}
