import { pool } from '../db.js';

// Mesmo tipo de ponto da mesma pessoa dentro deste intervalo é reenvio.
export const REPEAT_WINDOW_SECONDS = 120;

/**
 * Executa `fn` com o ponto da pessoa travado: pedidos simultâneos dela passam
 * um de cada vez. Sem isso, reenvios que ficaram presos num servidor lento
 * conferiam juntos que o ponto ainda não existia e gravavam todos.
 */
export async function withPunchLock(employeeId, fn) {
  const client = await pool.connect();
  let failed = null;
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`punch:${employeeId}`]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch((e) => { failed = e; });
    throw err;
  } finally {
    client.release(failed || undefined);
  }
}

/**
 * Grava o ponto uma única vez. `insert(client)` devolve o registro gravado; se
 * já houver um igual perto de `punchedAt`, devolve o existente.
 */
export function recordPunchOnce({ employeeId, punchType, punchedAt }, insert) {
  return withPunchLock(employeeId, async (client) => {
    const same = await client.query(
      `SELECT * FROM time_punches
        WHERE employee_id = $1 AND punch_type = $2
          AND punched_at BETWEEN $3::timestamptz - $4 * INTERVAL '1 second' AND $3::timestamptz + $4 * INTERVAL '1 second'
        ORDER BY punched_at LIMIT 1`,
      [employeeId, punchType, punchedAt, REPEAT_WINDOW_SECONDS]
    );
    if (same.rows[0]) return { punch: same.rows[0], duplicate: true };
    return { punch: await insert(client), duplicate: false };
  });
}
