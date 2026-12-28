// Vigência das escalas. Cada vínculo (employee_schedules) vale de start_date até
// end_date, e o ponto usa em cada dia o vínculo que cobre aquele dia. Vínculos
// passados continuam com active = true e end_date preenchido: é isso que preserva
// o cálculo dos dias antigos. active = false significa "substituído, não vale".
import { pool, query } from '../db.js';
import { closureRange } from './period-closure.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

export const br = (date) => String(date).slice(0, 10).split('-').reverse().join('/');

/** Data 'YYYY-MM-DD' que existe no calendário. */
export function isDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Colaboradores com ponto fechado em algum dia entre start e end (end nulo = em diante). */
export async function closedEmployees(orgId, employeeIds, start, end = null) {
  if (!employeeIds.length) return new Set();
  const table = await query(`SELECT to_regclass('rh_period_closures') AS t`);
  if (!table.rows[0]?.t) return new Set();
  const r = await query(
    `SELECT to_jsonb(c) AS c FROM rh_period_closures c
      WHERE c.organization_id = $1 AND c.employee_id = ANY($2::uuid[]) AND c.closed = true`,
    [orgId, employeeIds]
  );
  const closed = new Set();
  for (const { c } of r.rows) {
    const range = closureRange(c.reference_month, c);
    if (range.through >= start && (!end || range.from <= end)) closed.add(c.employee_id);
  }
  return closed;
}

/**
 * Põe a escala em vigor de start até end (nulo = em diante). O que valia antes e
 * depois desse intervalo continua valendo.
 */
async function applyRange(client, { orgId, employeeIds, scheduleId, start, end = null, pdvId = null, userId = null }) {
  const scope = [orgId, employeeIds, start, end];
  // Quem está mudando a mesma pessoa espera, para não sobrar vínculo sobreposto.
  await client.query('SELECT id FROM employees WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [employeeIds]);
  // Pedaço que continua depois do intervalo
  await client.query(
    `INSERT INTO employee_schedules (organization_id, employee_id, schedule_id, pdv_id, start_date, end_date, active)
     SELECT organization_id, employee_id, schedule_id, pdv_id, $4::date + 1, end_date, true
       FROM employee_schedules
      WHERE organization_id = $1 AND employee_id = ANY($2::uuid[]) AND active = true
        AND $4::date IS NOT NULL AND $3::date <= $4::date
        AND start_date <= $4::date AND (end_date IS NULL OR end_date > $4::date)`,
    scope
  );
  // Vínculos que começam dentro do intervalo são substituídos
  await client.query(
    `UPDATE employee_schedules SET active = false
      WHERE organization_id = $1 AND employee_id = ANY($2::uuid[]) AND active = true
        AND start_date >= $3::date AND ($4::date IS NULL OR start_date <= $4::date)`,
    scope
  );
  // Pedaço que já valia antes termina na véspera
  await client.query(
    `UPDATE employee_schedules SET end_date = $3::date - 1
      WHERE organization_id = $1 AND employee_id = ANY($2::uuid[]) AND active = true
        AND start_date < $3::date AND (end_date IS NULL OR end_date >= $3::date)`,
    scope.slice(0, 3)
  );
  const created = await client.query(
    `INSERT INTO employee_schedules (organization_id, employee_id, schedule_id, pdv_id, start_date, end_date, active)
     SELECT $1, e.id, $3, $4, $5::date, $6::date, true
       FROM employees e WHERE e.id = ANY($2::uuid[]) AND e.organization_id = $1
     RETURNING *`,
    [orgId, employeeIds, scheduleId, pdvId, start, end]
  );
  if (userId) {
    await client.query(
      `INSERT INTO rh_audit_log (organization_id, entity_type, entity_id, action, field_name, old_value, new_value, changed_by)
       SELECT $1, 'employee', e, 'update', 'schedule_period', NULL, $3, $4 FROM unnest($2::uuid[]) e`,
      [orgId, employeeIds, `${scheduleId} | ${start} | ${end || 'em diante'}`, userId]
    );
  }
  return created.rows;
}

export const assignPeriod = (options) => transaction((client) => applyRange(client, options));

/** Há dias trabalhados antes de `start` que nenhuma escala cobre? */
export async function hasUncoveredPast(orgId, employeeId, start) {
  const r = await query(
    `SELECT COALESCE(e.admission_date, $3::date) < $3::date
            AND NOT EXISTS (
              SELECT 1 FROM employee_schedules es
               WHERE es.employee_id = e.id AND es.organization_id = $1 AND es.active = true
                 AND es.start_date <= e.admission_date) AS uncovered
       FROM employees e WHERE e.id = $2 AND e.organization_id = $1`,
    [orgId, employeeId, start]
  );
  return Boolean(r.rows[0]?.uncovered);
}

/**
 * Edita a escala só de `from` em diante: os horários antigos ficam guardados numa
 * cópia, e os dias anteriores passam a apontar para ela. `update(client)` grava
 * os horários novos na escala original.
 */
export async function versionSchedule({ orgId, scheduleId, from, update }) {
  return transaction(async (client) => {
    const current = await client.query(
      'SELECT name FROM work_schedules WHERE id = $1 AND organization_id = $2 FOR UPDATE', [scheduleId, orgId]
    );
    if (!current.rows[0]) return null;
    const used = await client.query(
      `SELECT 1 FROM employee_schedules
        WHERE schedule_id = $1 AND organization_id = $2 AND active = true AND start_date < $3::date LIMIT 1`,
      [scheduleId, orgId, from]
    );
    if (used.rows[0]) {
      const eve = new Date(`${from}T12:00:00Z`);
      eve.setUTCDate(eve.getUTCDate() - 1);
      const suffix = ` (até ${br(eve.toISOString())})`;
      const copy = await client.query(
        `INSERT INTO work_schedules
           (organization_id, name, schedule_type, weekly_hours, daily_hours, break_minutes, entry_time, exit_time,
            break_start, break_end, workdays, dsr_day, tolerance_minutes, night_shift, pattern, active, notes)
         SELECT organization_id, $3, schedule_type, weekly_hours, daily_hours, break_minutes, entry_time, exit_time,
                break_start, break_end, workdays, dsr_day, tolerance_minutes, night_shift, pattern, active, notes
           FROM work_schedules WHERE id = $1 AND organization_id = $2
         RETURNING id`,
        [scheduleId, orgId, current.rows[0].name.slice(0, 120 - suffix.length) + suffix]
      );
      const oldId = copy.rows[0].id;
      // De `from` em diante segue na escala original, agora com horário novo
      await client.query(
        `INSERT INTO employee_schedules (organization_id, employee_id, schedule_id, pdv_id, start_date, end_date, active)
         SELECT organization_id, employee_id, schedule_id, pdv_id, $3::date, end_date, true
           FROM employee_schedules
          WHERE schedule_id = $1 AND organization_id = $2 AND active = true
            AND start_date < $3::date AND (end_date IS NULL OR end_date >= $3::date)`,
        [scheduleId, orgId, from]
      );
      await client.query(
        `UPDATE employee_schedules
            SET schedule_id = $4, end_date = LEAST(COALESCE(end_date, $3::date - 1), $3::date - 1)
          WHERE schedule_id = $1 AND organization_id = $2 AND active = true AND start_date < $3::date`,
        [scheduleId, orgId, from, oldId]
      );
    }
    return update(client);
  });
}
