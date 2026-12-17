// Pontos repetidos: acha e retira, guardando cópia para poder desfazer.

import crypto from 'crypto';
import { pool, query } from '../db.js';
import { once } from './once.js';
import { analyzeDay, isManual } from './punch-repeats.js';

const TYPE_LABELS = { entrada: 'Entrada', saida_intervalo: 'Saída intervalo', retorno_intervalo: 'Retorno intervalo', saida: 'Saída', extraordinaria: 'Extra' };

const ensureRemovedTable = once(async () => {
  await query(`CREATE TABLE IF NOT EXISTS time_punches_removed (
    id UUID PRIMARY KEY,
    batch_id UUID NOT NULL,
    organization_id UUID NOT NULL,
    employee_id UUID NOT NULL,
    punch JSONB NOT NULL,
    removed_by UUID,
    removed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await query(`CREATE INDEX IF NOT EXISTS idx_punches_removed_org ON time_punches_removed(organization_id, removed_at DESC)`);
});

const DAY = `to_char(t.punched_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD')`;

async function loadDays(run, orgId, start, end) {
  // Só os dias em que algum tipo de ponto aparece mais de uma vez.
  const { rows } = await run(
    `WITH repeated AS (
       SELECT DISTINCT employee_id, (punched_at AT TIME ZONE 'America/Sao_Paulo')::date AS day
         FROM time_punches
        WHERE organization_id = $1
          AND punched_at >= ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
          AND punched_at < (($3::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')
        GROUP BY employee_id, (punched_at AT TIME ZONE 'America/Sao_Paulo')::date, punch_type
       HAVING COUNT(*) > 1)
     SELECT t.id, t.employee_id, e.full_name AS employee_name, t.punch_type, t.punched_at, t.created_at, t.source, t.manual_adjustment,
            ${DAY} AS day,
            EXISTS (SELECT 1 FROM rh_period_closures c
                     WHERE c.employee_id = t.employee_id AND c.closed = true AND c.reference_month = to_char(r.day, 'YYYY-MM')
                       AND (c.closed_from IS NULL OR r.day >= c.closed_from)
                       AND (c.closed_through IS NULL OR r.day <= c.closed_through)) AS closed
       FROM repeated r
       JOIN time_punches t ON t.employee_id = r.employee_id AND (t.punched_at AT TIME ZONE 'America/Sao_Paulo')::date = r.day
       JOIN employees e ON e.id = t.employee_id
      WHERE t.organization_id = $1
      ORDER BY r.day DESC, e.full_name, t.punched_at`,
    [orgId, start, end]
  );
  const days = new Map();
  for (const row of rows) {
    const key = `${row.employee_id}:${row.day}`;
    if (!days.has(key)) days.set(key, { employee_id: row.employee_id, employee_name: row.employee_name, date: row.day, closed: row.closed, punches: [] });
    days.get(key).punches.push(row);
  }
  return [...days.values()];
}

const brief = (p) => ({ id: p.id, punch_type: p.punch_type, punched_at: p.punched_at, manual: isManual(p) });

export async function listDuplicates(orgId, start, end) {
  await ensureRemovedTable();
  const days = (await loadDays(query, orgId, start, end)).map(({ punches, ...day }) => {
    const { groups, review } = analyzeDay(punches);
    return {
      ...day,
      total: punches.length,
      groups: groups.map((g) => ({ punch_type: g.punch_type, keep: brief(g.keep), remove: g.remove.map((p) => p.id) })),
      review: review.map(brief),
    };
  }).filter((day) => day.groups.length || day.review.length);
  const batches = await query(
    `SELECT r.batch_id, MIN(r.removed_at) AS removed_at, COUNT(*)::int AS punches, COUNT(DISTINCT r.employee_id)::int AS employees, MAX(u.name) AS removed_by_name
       FROM time_punches_removed r LEFT JOIN users u ON u.id = r.removed_by
      WHERE r.organization_id = $1 AND r.removed_at > NOW() - INTERVAL '90 days'
      GROUP BY r.batch_id ORDER BY 2 DESC LIMIT 10`,
    [orgId]
  );
  return { days, batches: batches.rows };
}

async function inTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Retira os pontos pedidos. A análise é refeita aqui: só sai o que continua
 * sendo repetição, fora de período fechado, e todo tipo de ponto que o dia
 * tinha permanece com pelo menos um registro.
 */
export async function removeDuplicates({ orgId, start, end, ids, userId }) {
  await ensureRemovedTable();
  const wanted = new Set(ids.map(String));
  return inTransaction(async (client) => {
    const batchId = crypto.randomUUID();
    let removed = 0, skipped = 0;
    const people = new Set();
    for (const day of await loadDays((sql, params) => client.query(sql, params), orgId, start, end)) {
      const { groups, review } = analyzeDay(day.punches);
      const allowed = new Set([...groups.flatMap((g) => g.remove), ...review.filter((p) => !isManual(p))].map((p) => p.id));
      let chosen = day.punches.filter((p) => wanted.has(p.id));
      if (!chosen.length) continue;
      const before = chosen.length;
      chosen = day.closed ? [] : chosen.filter((p) => allowed.has(p.id));
      const chosenIds = new Set(chosen.map((p) => p.id));
      const left = new Set(day.punches.filter((p) => !chosenIds.has(p.id)).map((p) => p.punch_type));
      // Se o tipo sumiria do dia, o primeiro registro dele fica.
      chosen = chosen.filter((p) => {
        if (left.has(p.punch_type)) return true;
        left.add(p.punch_type);
        return false;
      });
      skipped += before - chosen.length;
      if (!chosen.length) continue;

      const moved = await client.query(
        `WITH gone AS (DELETE FROM time_punches t WHERE t.organization_id = $1 AND t.id = ANY($2::uuid[]) RETURNING t.*)
         INSERT INTO time_punches_removed (id, batch_id, organization_id, employee_id, punch, removed_by)
         SELECT gone.id, $3, gone.organization_id, gone.employee_id, to_jsonb(gone), $4 FROM gone`,
        [orgId, chosen.map((p) => p.id), batchId, userId || null]
      );
      removed += moved.rowCount;
      people.add(day.employee_id);

      const counts = {};
      for (const p of chosen) counts[p.punch_type] = (counts[p.punch_type] || 0) + 1;
      const detail = Object.entries(counts).map(([type, n]) => `${TYPE_LABELS[type] || type} x${n}`).join(', ');
      await client.query(
        `INSERT INTO rh_audit_log (organization_id, entity_type, entity_id, action, field_name, old_value, new_value, changed_by)
         VALUES ($1,'time_punch',$2,'delete',$3,$4,NULL,$5)`,
        [orgId, day.employee_id, `punch:${day.employee_id}`,
         `${chosen.length} ponto(s) repetido(s) de ${day.date.split('-').reverse().join('/')}: ${detail}`, userId || null]
      );
    }
    return { removed, skipped, employees: people.size, batch_id: removed ? batchId : null };
  });
}

/** Devolve ao cartão os pontos de uma limpeza. */
export async function restoreBatch({ orgId, batchId, userId }) {
  await ensureRemovedTable();
  return inTransaction(async (client) => {
    const back = await client.query(
      `WITH gone AS (DELETE FROM time_punches_removed WHERE organization_id = $1 AND batch_id = $2 RETURNING *)
       INSERT INTO time_punches SELECT p.* FROM gone, LATERAL jsonb_populate_record(NULL::time_punches, gone.punch) p
       RETURNING employee_id`,
      [orgId, batchId]
    );
    const counts = new Map();
    for (const r of back.rows) counts.set(r.employee_id, (counts.get(r.employee_id) || 0) + 1);
    for (const [employeeId, n] of counts) {
      await client.query(
        `INSERT INTO rh_audit_log (organization_id, entity_type, entity_id, action, field_name, old_value, new_value, changed_by)
         VALUES ($1,'time_punch',$2,'update',$3,'limpeza de repetidos',$4,$5)`,
        [orgId, employeeId, `punch:${employeeId}`, `${n} ponto(s) devolvido(s)`, userId || null]
      );
    }
    return { restored: back.rowCount };
  });
}
