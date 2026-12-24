import { useQueryClient } from "@tanstack/react-query";
import { useOfflineSync } from "@/hooks/use-offline-sync";
import { api } from "@/lib/api";
import { planOf, type DayPlan, type PlanItem } from "@/lib/day-plan";
import type { MyPdvs } from "@/lib/my-pdvs";
import { clearQueuedDayPlan, persistOfflineAction } from "@/lib/offline-actions";
import { saoPauloDate } from "@/lib/offline-overlay";
import { currentPromotorId } from "@/lib/promotor-session";

const URL = "/api/merch/promotor/day-plan";

/** Grava o plano do dia. Sem internet, vale no aparelho e segue pela fila. */
export function useSaveDayPlan() {
  const qc = useQueryClient();
  const { isOnline, queueApiCall } = useOfflineSync();
  return async (items: PlanItem[]): Promise<"sent" | "queued"> => {
    const date = saoPauloDate();
    const at = new Date().toISOString();
    const employeeId = currentPromotorId();
    const data = qc.getQueryData<MyPdvs>(["promotor-my-pdvs"]);
    const body = { date, items, base_saved_at: (data && planOf(data, date)?.saved_at) || null };
    // Lista baixada ontem: o plano novo é de hoje e precisa aparecer assim mesmo.
    const show = (plan: DayPlan) => qc.setQueryData<MyPdvs>(["promotor-my-pdvs"], (old) => (old ? { ...old, plan } : old));
    if (isOnline) {
      try {
        const saved = await api<DayPlan>(URL, { method: "PUT", body });
        await clearQueuedDayPlan(employeeId);
        show(saved);
        qc.invalidateQueries({ queryKey: ["promotor-my-pdvs"] });
        return "sent";
      } catch (e: any) {
        // Recusa do servidor aparece na hora; só a queda de rede usa a fila.
        if (typeof e?.status === "number" && e.status < 500) throw e;
      }
    }
    const plan: DayPlan = { date, items, saved_at: at };
    await persistOfflineAction({ type: "day_plan", slotKey: employeeId, timestamp: at, payload: { employeeId, plan } });
    await queueApiCall({
      url: URL, method: "PUT", body: { ...body, offline_at: at },
      headers: { Authorization: `Bearer ${localStorage.getItem("promotor_token") || localStorage.getItem("auth_token")}` },
    });
    show(plan);
    return "queued";
  };
}
