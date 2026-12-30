// Correção de um atestado já lançado, inclusive validado. Além do atestado,
// acerta os dias marcados em time_records e registra cada campo alterado.
import { pool, query } from '../db.js';
import { logError } from '../logger.js';
import { br, closedEmployees, isDate } from './schedule-periods.js';

const TEXT_FIELDS = {
  doctor_name: ['Médico', 255],
  doctor_crm: ['CRM', 30],
  cid_code: ['CID', 20],
  healthcare_unit: ['Local', 255],
  absence_hours: ['Horário parcial', 20],
  document_url: ['Documento', 2000],
  notes: ['Observações', 5000],
};
// Mudam o que o cartão de ponto mostra em todos os dias do atestado.
const AFFECTS_EVERY_DAY = ['employee_id', 'is_partial', 'absence_hours', 'cid_code'];

const CERT_SQL = `SELECT mc.*, to_char(mc.absence_start, 'YYYY-MM-DD') AS absence_start,
    to_char(mc.absence_end, 'YYYY-MM-DD') AS absence_end, e.full_name AS employee_name, mc.updated_at::text AS version
  FROM rh_medical_certificates mc JOIN employees e ON e.id = mc.employee_id WHERE mc.id = $1`;

const shift = (date, days) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Trechos de A que não estão em B. Períodos { from, to } com as pontas incluídas. */
export function periodMinus(a, b) {
  if (b.to < a.from || b.from > a.to) return [a];
  const out = [];
  if (a.from < b.from) out.push({ from: a.from, to: shift(b.from, -1) });
  if (a.to > b.to) out.push({ from: shift(b.to, 1), to: a.to });
  return out;
}

async function canAccess(userId, orgId) {
  const r = await query(
    `SELECT 1 FROM organization_members WHERE user_id = $1 AND organization_id = $2
     UNION ALL SELECT 1 FROM users WHERE id = $1 AND is_superadmin = true LIMIT 1`,
    [userId, orgId]
  );
  return r.rows.length > 0;
}

/** Junta o que veio da tela com o atestado atual. Devolve { next, changes } ou { error }. */
export function planMedicalEdit(cert, body) {
  const next = {};
  for (const [field, [label, max]] of Object.entries(TEXT_FIELDS)) {
    const value = field in body ? String(body[field] ?? '').trim() || null : cert[field] || null;
    if (value && value.length > max) return { error: `${label}: use até ${max} caracteres.` };
    next[field] = value;
  }
  next.employee_id = body.employee_id || cert.employee_id;
  next.is_partial = 'is_partial' in body ? body.is_partial === true : cert.is_partial === true;
  next.absence_start = body.absence_start ? String(body.absence_start).slice(0, 10) : cert.absence_start;
  next.absence_end = body.absence_end ? String(body.absence_end).slice(0, 10) : cert.absence_end;
  if (!isDate(next.absence_start) || !isDate(next.absence_end)) return { error: 'Período de afastamento inválido.' };
  if (next.absence_end < next.absence_start) return { error: 'O fim do afastamento é antes do início.' };
  next.absence_days = Math.round((new Date(`${next.absence_end}T12:00:00Z`) - new Date(`${next.absence_start}T12:00:00Z`)) / 86400000) + 1;
  if (next.absence_days > 731) return { error: 'Período de afastamento muito longo. Confira as datas.' };

  const changed = ['employee_id', 'absence_start', 'absence_end', 'is_partial', ...Object.keys(TEXT_FIELDS)]
    .filter((f) => (f === 'is_partial' ? (cert[f] === true) !== next[f] : (cert[f] || null) !== next[f]));
  return { next, changed };
}

/** Dias de cada pessoa em que o cartão de ponto muda com a correção. */
export function touchedPeriods(cert, next, changed) {
  const before = { from: cert.absence_start, to: cert.absence_end };
  const after = { from: next.absence_start, to: next.absence_end };
  if (changed.some((f) => AFFECTS_EVERY_DAY.includes(f))) {
    return [{ employeeId: cert.employee_id, ...before }, { employeeId: next.employee_id, ...after }];
  }
  return [...periodMinus(before, after), ...periodMinus(after, before)].map((p) => ({ employeeId: cert.employee_id, ...p }));
}

async function syncTimeRecords(client, cert, next) {
  // Dias que saíram: some a marcação, a não ser que outro atestado os cubra.
  const gone = cert.employee_id === next.employee_id
    ? periodMinus({ from: cert.absence_start, to: cert.absence_end }, { from: next.absence_start, to: next.absence_end })
    : [{ from: cert.absence_start, to: cert.absence_end }];
  for (const { from, to } of gone) {
    const scope = `tr.employee_id = $1 AND tr.status = 'atestado' AND tr.record_date BETWEEN $2::date AND $3::date
      AND NOT EXISTS (SELECT 1 FROM rh_medical_certificates mc
         WHERE mc.employee_id = $1 AND mc.id <> $4 AND (mc.validated = true OR mc.rejection_reason IS NULL)
           AND tr.record_date BETWEEN mc.absence_start AND mc.absence_end)`;
    const params = [cert.employee_id, from, to, cert.id];
    // Registro com horas digitadas à mão volta ao normal em vez de ser apagado.
    await client.query(`UPDATE time_records tr SET status = 'normal', justification = NULL, updated_at = NOW()
      WHERE ${scope} AND (tr.entry1 IS NOT NULL OR COALESCE(tr.total_hours, 0) > 0)`, params);
    await client.query(`DELETE FROM time_records tr WHERE ${scope}`, params);
  }
  await client.query(
    `INSERT INTO time_records (organization_id, employee_id, record_date, status, justification, total_hours, overtime_hours)
     SELECT $1, $2, d::date, 'atestado', $5, 0, 0 FROM generate_series($3::date, $4::date, '1 day'::interval) d
     ON CONFLICT (employee_id, record_date) DO UPDATE SET status = 'atestado', justification = EXCLUDED.justification, updated_at = NOW()`,
    [cert.organization_id, next.employee_id, next.absence_start, next.absence_end,
      `Atestado: CID ${next.cid_code || 'N/I'} - Dr. ${next.doctor_name || 'N/I'}`]
  );
}

const isUuid = (v) => /^[0-9a-f-]{36}$/i.test(String(v || ''));

export function registerMedicalEdit(router) {
  router.put('/medical-certificates/:id', async (req, res) => {
    let client;
    try {
      if (!isUuid(req.params.id)) return res.status(404).json({ error: 'Atestado não encontrado' });
      const stop = (status, error, extra = {}) => res.status(status).json({ error, ...extra });
      const cert = (await query(CERT_SQL, [req.params.id])).rows[0];
      if (!cert || !(await canAccess(req.userId, cert.organization_id))) return stop(404, 'Atestado não encontrado');
      if (!cert.validated && cert.rejection_reason) return stop(409, 'Este atestado foi reprovado. Registre um novo.');

      const { next, changed, error } = planMedicalEdit(cert, req.body || {});
      if (error) return stop(400, error);
      if (!changed.length) return res.json({ ...cert, changed: 0 });

      let employeeName = cert.employee_name;
      if (next.employee_id !== cert.employee_id) {
        const e = isUuid(next.employee_id)
          ? await query('SELECT full_name FROM employees WHERE id = $1 AND organization_id = $2', [next.employee_id, cert.organization_id])
          : { rows: [] };
        if (!e.rows[0]) return stop(400, 'Colaborador não encontrado nesta empresa.');
        employeeName = e.rows[0].full_name;
      }

      // Pendente ainda não mexe no ponto; validado não muda dia já fechado.
      if (cert.validated) {
        for (const p of touchedPeriods(cert, next, changed)) {
          if ((await closedEmployees(cert.organization_id, [p.employeeId], p.from, p.to)).size) {
            const name = p.employeeId === cert.employee_id ? cert.employee_name : employeeName;
            return stop(409, `O ponto de ${name} está fechado ${p.from === p.to ? `em ${br(p.from)}` : `em dias entre ${br(p.from)} e ${br(p.to)}`}. Reabra o período, corrija o atestado e feche de novo.`, { code: 'PERIOD_CLOSED' });
          }
        }
      }

      client = await pool.connect();
      await client.query('BEGIN');
      const locked = await client.query('SELECT updated_at::text AS version FROM rh_medical_certificates WHERE id = $1 FOR UPDATE', [cert.id]);
      if (locked.rows[0]?.version !== cert.version) {
        await client.query('ROLLBACK');
        return stop(409, 'Este atestado acabou de ser alterado por outra pessoa. Abra de novo e confira.');
      }
      await client.query(
        `UPDATE rh_medical_certificates SET employee_id = $2, doctor_name = $3, doctor_crm = $4, cid_code = $5, healthcare_unit = $6,
           absence_start = $7, absence_end = $8, absence_days = $9, absence_hours = $10, is_partial = $11, document_url = $12, notes = $13, updated_at = NOW()
         WHERE id = $1`,
        [cert.id, next.employee_id, next.doctor_name, next.doctor_crm, next.cid_code, next.healthcare_unit,
          next.absence_start, next.absence_end, next.absence_days, next.absence_hours, next.is_partial, next.document_url, next.notes]
      );
      await syncTimeRecords(client, cert, next);

      const period = (c) => `${br(c.absence_start)} a ${br(c.absence_end)}`;
      const log = [];
      if (changed.includes('employee_id')) log.push(['Colaborador', cert.employee_name, employeeName]);
      if (changed.includes('absence_start') || changed.includes('absence_end')) log.push(['Período', period(cert), period(next)]);
      if (changed.includes('is_partial')) log.push(['Atestado parcial', cert.is_partial ? 'Sim' : 'Não', next.is_partial ? 'Sim' : 'Não']);
      for (const f of changed) if (TEXT_FIELDS[f]) log.push([TEXT_FIELDS[f][0], cert[f], next[f]]);
      for (const [field, before, after] of log) {
        await client.query(
          `INSERT INTO rh_audit_log (organization_id, entity_type, entity_id, action, field_name, old_value, new_value, changed_by)
           VALUES ($1, 'medical_certificate', $2, 'update', $3, $4, $5, $6)`,
          [cert.organization_id, cert.id, field, before || null, after || null, req.userId]
        );
      }
      const saved = (await client.query(CERT_SQL, [cert.id])).rows[0];
      await client.query('COMMIT');
      res.json({ ...saved, changed: log.length });
    } catch (err) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      logError('rh.medical.edit', err);
      if (!res.headersSent) res.status(500).json({ error: 'Erro ao corrigir atestado' });
    } finally {
      client?.release();
    }
  });

  router.get('/medical-certificates/:id/history', async (req, res) => {
    try {
      if (!isUuid(req.params.id)) return res.json([]);
      const cert = (await query('SELECT organization_id FROM rh_medical_certificates WHERE id = $1', [req.params.id])).rows[0];
      if (!cert || !(await canAccess(req.userId, cert.organization_id))) return res.status(404).json({ error: 'Atestado não encontrado' });
      const r = await query(
        `SELECT a.id, a.field_name, a.old_value, a.new_value, a.changed_at, u.name AS changed_by_name
           FROM rh_audit_log a LEFT JOIN users u ON u.id = a.changed_by
          WHERE a.entity_type = 'medical_certificate' AND a.entity_id = $1 AND a.action = 'update'
          ORDER BY a.changed_at DESC, a.field_name`,
        [req.params.id]
      );
      res.json(r.rows);
    } catch (err) { logError('rh.medical.history', err); res.status(500).json({ error: 'Erro' }); }
  });
}
