import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Search, Store } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { DayPlan } from "@/components/promotor/DayPlan";
import { planRows, withQueuedPlan } from "@/lib/day-plan";
import { getPendingActions } from "@/lib/offline-actions";
import { currentPromotorId } from "@/lib/promotor-session";
import { pdvRows, type MyPdvs as MyPdvsData, type PdvRow } from "@/lib/my-pdvs";
import { saoPauloDate } from "@/lib/offline-overlay";

/** Carteira do promotor. Só existe quando a empresa liga a escolha de loja. */
export function useMyPdvs() {
  return useQuery({
    queryKey: ["promotor-my-pdvs"],
    queryFn: async () => withQueuedPlan(await api<MyPdvsData>("/api/merch/promotor/my-pdvs"), await getPendingActions(), currentPromotorId()),
    staleTime: 60_000,
    retry: 1,
  });
}

const BADGE: Record<PdvRow["state"], { label: string; className: string }> = {
  open: { label: "Em aberto", className: "bg-orange-500/20 text-orange-700" },
  postponed: { label: "Pendente", className: "bg-amber-400/30 text-amber-800 dark:text-amber-300" },
  missing: { label: "Falta visitar", className: "bg-blue-500/20 text-blue-700" },
  free: { label: "Disponível", className: "bg-muted text-foreground" },
  met: { label: "Meta cumprida", className: "bg-green-500/20 text-green-700" },
  done_today: { label: "Atendida hoje", className: "bg-green-500/20 text-green-700" },
};

export function MyPdvs({ data, todayRoutes, busyId, onChoose, onPostpone }: { data: MyPdvsData; todayRoutes: any[]; busyId: string | null; onChoose: (row: PdvRow) => void; onPostpone: (route: any) => void }) {
  const [search, setSearch] = useState("");
  const rows = useMemo(() => pdvRows(data, todayRoutes, saoPauloDate()), [data, todayRoutes]);
  const missing = rows.filter((r) => r.goal > r.done).length;
  const plan = useMemo(() => (data.plan === undefined ? [] : planRows(data, rows, todayRoutes, saoPauloDate())), [data, rows, todayRoutes]);
  // As do plano já aparecem em cima, na ordem escolhida.
  const others = rows.filter((r) => !plan.some((p) => p.row.pdv.id === r.pdv.id));
  const shown = others.filter((r) => `${r.pdv.name} ${r.pdv.city || ""}`.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <>
    {data.plan !== undefined && <DayPlan data={data} plan={plan} rows={rows} busyId={busyId} onChoose={onChoose} onPostpone={onPostpone} />}
    <section aria-label="Meus PDVs" className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold flex items-center gap-2"><Store className="h-4 w-4 text-primary" /> Meus PDVs</h3>
        {rows.length > 0 && <span className="text-xs text-muted-foreground">{missing ? `${missing} faltando na semana` : "Nada faltando na semana"}</span>}
      </div>
      {rows.length === 0 && <p className="text-sm text-muted-foreground text-center py-4">Nenhuma loja na sua carteira. Fale com o supervisor.</p>}
      {rows.length > 0 && others.length === 0 && <p className="text-sm text-muted-foreground text-center py-4">Todas as suas lojas estão no plano de hoje.</p>}
      {others.length > 8 && (
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="Buscar loja" aria-label="Buscar loja" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      )}
      {shown.map((row) => (
        <Card key={row.pdv.id} role="button" aria-label={`Abrir ${row.pdv.name}`}
          className={`cursor-pointer active:scale-[0.98] transition-all ${row.state === "done_today" ? "opacity-60" : "hover:border-primary/30"}`}
          aria-disabled={!!busyId} onClick={() => { if (!busyId) onChoose(row); }}>
          <CardContent className="p-3 flex items-center justify-between gap-2">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium truncate">{row.pdv.name}</span>
                <Badge className={`${BADGE[row.state].className} text-[9px] shrink-0`}>{BADGE[row.state].label}</Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5 truncate">
                {[row.goal ? `${row.done} de ${row.goal} na semana` : row.done ? `${row.done} na semana` : null, `${row.pdv.product_ids.length} itens`, row.pdv.city].filter(Boolean).join(" • ")}
              </p>
              {row.postponed && (
                <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
                  Pendente desde {row.postponed.date.slice(8, 10)}/{row.postponed.date.slice(5, 7)}{row.postponed.by ? ` por ${row.postponed.by}` : ""}: {row.postponed.reason}
                </p>
              )}
              {!row.teammate && !!row.pdv.planned_by?.length && data.today === saoPauloDate() && (
                <p className="text-xs text-muted-foreground mt-0.5">No plano de hoje de {row.pdv.planned_by.join(", ")}</p>
              )}
              {row.teammate && (
                <p className="text-xs text-amber-600 mt-0.5">
                  {row.teammate.status === "in_progress" ? `${row.teammate.name} está atendendo agora` : `Atendida hoje por ${row.teammate.name}`}
                </p>
              )}
            </div>
            {busyId === row.pdv.id
              ? <span className="text-xs text-muted-foreground shrink-0">Confirmando local...</span>
              : <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />}
          </CardContent>
        </Card>
      ))}
    </section>
    </>
  );
}
