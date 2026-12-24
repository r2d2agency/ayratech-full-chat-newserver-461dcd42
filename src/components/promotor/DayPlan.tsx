import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, CalendarCheck, ChevronRight, Map as MapIcon, Pencil, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PostponeRouteDialog } from "@/components/promotor/PostponeRouteDialog";
import { useSaveDayPlan } from "@/hooks/use-day-plan";
import { move, nextItems, planOf, type PlanItem, type PlanRow } from "@/lib/day-plan";
import type { MyPdvs, PdvRow } from "@/lib/my-pdvs";
import { saoPauloDate } from "@/lib/offline-overlay";

const DayMapDialog = lazy(() => import("@/components/merch/DayMapDialog"));

const STATUS: Record<PlanRow["status"], { label: string; className: string }> = {
  planned: { label: "Falta", className: "bg-blue-500/20 text-blue-700 dark:text-blue-300" },
  in_progress: { label: "Em atendimento", className: "bg-orange-500/20 text-orange-700 dark:text-orange-300" },
  completed: { label: "Feita", className: "bg-green-500/20 text-green-700 dark:text-green-300" },
};
const goalText = (row: PdvRow) => (row.goal ? `${row.done} de ${row.goal} na semana` : null);

interface Props { data: MyPdvs; plan: PlanRow[]; rows: PdvRow[]; busyId: string | null; onChoose: (row: PdvRow) => void; onPostpone: (route: any) => void }

/** Plano do dia: o promotor monta, ordena, vê no mapa e tira a loja que não vai dar para fazer. */
export function DayPlan({ data, plan, rows, busyId, onChoose, onPostpone }: Props) {
  const save = useSaveDayPlan();
  const [editing, setEditing] = useState(false);
  const [map, setMap] = useState(false);
  const [skipping, setSkipping] = useState<PdvRow | null>(null);
  const saved = planOf(data, saoPauloDate());
  const done = plan.filter((p) => p.status === "completed").length;
  const stops = useMemo(() => plan.map((p) => ({ ...p.row.pdv, status: p.status })), [plan]);

  const store = async (items: PlanItem[], message: string) => {
    const how = await save(items);
    toast.success(how === "sent" ? message : `${message} no aparelho. Será enviado quando houver internet.`);
  };

  if (!plan.length && !rows.some((r) => r.pdv.product_ids.length)) return null;
  return (
    <section aria-label="Plano de hoje" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold flex items-center gap-2"><CalendarCheck className="h-4 w-4 text-primary" /> Plano de hoje</h3>
        {plan.length > 0 && <span className="text-xs text-muted-foreground">{done} de {plan.length} feita{plan.length > 1 ? "s" : ""}</span>}
      </div>
      {plan.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="p-4 text-center space-y-3">
            <p className="text-sm text-muted-foreground">Escolha as lojas que você vai visitar hoje e a ordem.</p>
            <Button onClick={() => setEditing(true)}>Montar plano do dia</Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="flex-1" onClick={() => setEditing(true)}><Pencil className="h-4 w-4 mr-1" /> Editar plano</Button>
            <Button size="sm" variant="outline" className="flex-1" onClick={() => setMap(true)}><MapIcon className="h-4 w-4 mr-1" /> Ver no mapa</Button>
          </div>
          {plan.map(({ row, status, office, planned }, i) => (
            <Card key={row.pdv.id} data-testid="plan-item" className={status === "completed" ? "opacity-60" : status === "in_progress" ? "border-orange-400/50" : ""}>
              <CardContent className="p-3 flex items-center gap-2">
                <button type="button" aria-label={`Iniciar ${row.pdv.name}`} disabled={!!busyId} onClick={() => onChoose(row)} className="flex flex-1 min-w-0 items-center gap-3 text-left">
                  <span className="h-7 w-7 shrink-0 rounded-full bg-primary/10 text-primary text-sm font-semibold flex items-center justify-center">{i + 1}</span>
                  <span className="flex-1 min-w-0">
                    <span className="flex items-center gap-2">
                      <span className="text-sm font-medium truncate">{row.pdv.name}</span>
                      <Badge className={`${STATUS[status].className} text-[10px] shrink-0`}>{STATUS[status].label}</Badge>
                    </span>
                    <span className="block text-xs text-muted-foreground truncate">
                      {busyId === row.pdv.id ? "Confirmando local..." : [goalText(row), row.pdv.city, office ? "marcada pelo escritório" : !planned ? "fora do plano" : null].filter(Boolean).join(" • ")}
                    </span>
                    {row.teammate && status === "planned" && (
                      <span className="block text-xs text-amber-700 dark:text-amber-300">
                        {row.teammate.status === "in_progress" ? `${row.teammate.name} está atendendo agora` : `Atendida hoje por ${row.teammate.name}`}
                      </span>
                    )}
                  </span>
                </button>
                {status === "planned"
                  ? <Button size="sm" variant="outline" className="h-8 shrink-0" aria-label={`Não vou a ${row.pdv.name}`} onClick={() => (office ? onPostpone(row.route) : setSkipping(row))}>Não vou</Button>
                  : <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />}
              </CardContent>
            </Card>
          ))}
        </>
      )}

      {editing && <PlanEditor plan={plan} rows={rows} onClose={() => setEditing(false)}
        onSave={(ids) => store(nextItems(saved, ids), ids.length ? "Plano salvo" : "Plano limpo")} />}
      {map && <Suspense fallback={null}><DayMapDialog title="Plano de hoje" stops={stops} onClose={() => setMap(false)} /></Suspense>}
      <PostponeRouteDialog route={skipping && { pdv_name: skipping.pdv.name }} onClose={() => setSkipping(null)}
        onSkip={async (reason, note) => {
          const id = skipping!.pdv.id;
          const ids = plan.filter((p) => p.planned && p.row.pdv.id !== id).map((p) => p.row.pdv.id);
          await store(nextItems(saved, ids, reason ? { pdv_id: id, reason, note, at: new Date().toISOString() } : undefined), "Loja fora do plano de hoje");
        }} />
    </section>
  );
}

function PlanEditor({ plan, rows, onClose, onSave }: { plan: PlanRow[]; rows: PdvRow[]; onClose: () => void; onSave: (ids: string[]) => Promise<void> }) {
  const [ids, setIds] = useState<string[]>(() => plan.filter((p) => p.planned || p.office).map((p) => p.row.pdv.id));
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  // Já iniciada, feita ou marcada pelo escritório: pode mudar de lugar, não sai.
  // O que foi aberto fora do plano continua fora dele.
  const locked = useMemo(() => new Set(plan.filter((p) => p.office || (p.planned && p.status !== "planned")).map((p) => p.row.pdv.id)), [plan]);
  // Uma rota que chegou enquanto o plano estava aberto entra no fim.
  useEffect(() => { setIds((old) => [...old, ...[...locked].filter((id) => !old.includes(id))]); }, [locked]);
  const byId = useMemo(() => new Map(rows.map((r) => [r.pdv.id, r])), [rows]);
  const chosen = ids.filter((id) => byId.has(id));
  const others = rows.filter((r) => !ids.includes(r.pdv.id) && r.state !== "done_today" && r.state !== "open"
    && `${r.pdv.name} ${r.pdv.city || ""}`.toLowerCase().includes(search.trim().toLowerCase()));

  const submit = async () => {
    setSaving(true);
    try { await onSave(chosen); onClose(); }
    catch (e: any) { toast.error(e?.message || "Não foi possível salvar o plano"); }
    finally { setSaving(false); }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-w-md h-[92vh] flex flex-col gap-3">
        <DialogHeader>
          <DialogTitle>Plano do dia</DialogTitle>
          <DialogDescription>Marque as lojas de hoje e use as setas para mudar a ordem.</DialogDescription>
        </DialogHeader>
        <div className="flex-1 min-h-0 overflow-y-auto space-y-4">
          <div className="space-y-1">
            <p className="text-sm font-semibold">Vou visitar ({chosen.length})</p>
            {!chosen.length && <p className="text-sm text-muted-foreground py-2">Nenhuma loja marcada.</p>}
            {chosen.map((id, i) => {
              const name = byId.get(id)!.pdv.name;
              return (
                <div key={id} data-testid="plan-chosen" className="flex items-center gap-1 rounded-md border p-2">
                  <span className="w-6 shrink-0 text-center text-sm font-semibold text-primary">{i + 1}</span>
                  <span className="flex-1 min-w-0 text-sm truncate">{name}</span>
                  <Button variant="ghost" size="icon" aria-label={`Subir ${name}`} disabled={i === 0} onClick={() => setIds(move(chosen, i, i - 1))}><ArrowUp className="h-4 w-4" /></Button>
                  <Button variant="ghost" size="icon" aria-label={`Descer ${name}`} disabled={i === chosen.length - 1} onClick={() => setIds(move(chosen, i, i + 1))}><ArrowDown className="h-4 w-4" /></Button>
                  <Button variant="ghost" size="icon" aria-label={`Desmarcar ${name}`} disabled={locked.has(id)} onClick={() => setIds(chosen.filter((x) => x !== id))}><X className="h-4 w-4" /></Button>
                </div>
              );
            })}
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold">Minhas lojas</p>
            {rows.length > 8 && (
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input className="pl-9" placeholder="Buscar loja" aria-label="Buscar loja para o plano" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
            )}
            {others.map((r) => {
              const empty = !r.pdv.product_ids.length;
              const info = [goalText(r), r.pdv.city, r.pdv.planned_by?.length ? `no plano de ${r.pdv.planned_by.join(", ")}` : null].filter(Boolean).join(" • ");
              return (
                <label key={r.pdv.id} className={`flex items-center gap-3 rounded-md border p-3 ${empty ? "opacity-60" : "cursor-pointer"}`}>
                  <Checkbox aria-label={`Marcar ${r.pdv.name}`} checked={false} disabled={empty} onCheckedChange={() => setIds([...chosen, r.pdv.id])} />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm truncate">{r.pdv.name}</span>
                    <span className="block text-xs text-muted-foreground">{empty ? "Sem produtos cadastrados. Fale com o supervisor." : info}</span>
                    {r.postponed && <span className="block text-xs text-amber-700 dark:text-amber-300">Pendente: {r.postponed.reason}</span>}
                  </span>
                </label>
              );
            })}
            {!others.length && <p className="text-sm text-muted-foreground py-2">{search ? "Nenhuma loja encontrada." : "Todas as lojas já estão no plano."}</p>}
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button onClick={() => { void submit(); }} disabled={saving || (!chosen.length && !plan.length)}>{saving ? "Salvando..." : "Salvar plano"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
