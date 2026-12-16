import { db } from './offline-db';
import { queuedItemOwner } from './promotor-session';

/** Dá dono aos itens da fila que ficaram sem identificação. */
export async function claimOrphanQueue(employeeId: string) {
  const orphan = (item: any) => !queuedItemOwner(item);
  await Promise.all([
    db.pending_api_calls.filter(orphan).modify({ employeeId }),
    db.pending_uploads.filter(orphan).modify({ employeeId }),
  ]).catch(() => {});
}
