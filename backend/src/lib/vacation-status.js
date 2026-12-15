// Situação das férias pelas datas. Férias lançadas depois do fim ficam no
// histórico como concluídas e não mudam a situação atual do colaborador.
import { query } from '../db.js';
import { logInfo } from '../logger.js';

const TODAY = `(NOW() AT TIME ZONE 'America/Sao_Paulo')::date`;

/** Datas no formato 'YYYY-MM-DD'. */
export function vacationStatusFor({ start, end, today }) {
  if (end < today) return 'concluida';
  return start <= today ? 'em_andamento' : 'agendada';
}

/**
 * Diário: inicia as férias agendadas que começam e encerra as que acabaram,
 * devolvendo o colaborador para "ativo". Cada férias muda uma única vez, então
 * uma situação escolhida à mão depois disso é respeitada.
 */
export async function syncVacationStatuses() {
  const started = await query(
    `WITH due AS (
       UPDATE rh_vacations SET status='em_andamento', updated_at=NOW()
        WHERE COALESCE(status, 'agendada') = 'agendada' AND start_date <= ${TODAY} AND end_date >= ${TODAY}
       RETURNING employee_id, start_date)
     UPDATE employees e SET status='ferias', updated_at=NOW()
       FROM due WHERE e.id = due.employee_id AND e.status='ativo'
        -- só quem está começando: se o RH já reativou a pessoa, não desfaz
        AND due.start_date >= ${TODAY} - 2
     RETURNING e.id`
  );
  const ended = await query(
    `WITH done AS (
       UPDATE rh_vacations SET status='concluida', updated_at=NOW()
        WHERE COALESCE(status, 'agendada') IN ('agendada', 'em_andamento') AND end_date < ${TODAY}
       RETURNING employee_id)
     UPDATE employees e SET status='ativo', updated_at=NOW()
      WHERE e.status='ferias' AND e.id IN (SELECT employee_id FROM done)
        AND NOT EXISTS (SELECT 1 FROM rh_vacations v WHERE v.employee_id = e.id
                         AND COALESCE(v.status, 'agendada') <> 'cancelada' AND ${TODAY} BETWEEN v.start_date AND v.end_date)
     RETURNING e.id`
  );
  const total = { started: started.rowCount || 0, returned: ended.rowCount || 0 };
  if (total.started || total.returned) logInfo('rh.vacations.synced', total);
  return total;
}
