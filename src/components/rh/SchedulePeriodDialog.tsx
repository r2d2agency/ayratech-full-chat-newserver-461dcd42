import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useApplySchedulePeriod, useSchedulesOnDate } from "@/hooks/use-rh-schedules";
import { toast } from "sonner";

const ALL = "__all__";
const NONE = "__none__";
const br = (d: string) => d.split("-").reverse().join("/");

/** Aplica uma escala a várias pessoas entre duas datas, sem mexer nos outros dias. */
export function SchedulePeriodDialog({ open, onOpenChange, schedules }: {
  open: boolean; onOpenChange: (open: boolean) => void; schedules: any[];
}) {
  const [scheduleId, setScheduleId] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState(ALL);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const { data: people = [], isLoading } = useSchedulesOnDate(start, open);
  const apply = useApplySchedulePeriod();

  useEffect(() => {
    if (open) { setScheduleId(""); setStart(""); setEnd(""); setSearch(""); setFrom(ALL); setPicked(new Set()); }
  }, [open]);

  const current = useMemo(
    () => [...new Map(people.filter((p) => p.schedule_id).map((p) => [p.schedule_id as string, p.schedule_name as string]))],
    [people],
  );
  const term = search.trim().toLowerCase();
  const visible = people.filter((p) =>
    (from === ALL || (from === NONE ? !p.schedule_id : p.schedule_id === from)) &&
    (!term || p.full_name.toLowerCase().includes(term)));
  const chosen = people.filter((p) => picked.has(p.id));
  const allVisible = visible.length > 0 && visible.every((p) => picked.has(p.id));
  const toggle = (ids: string[], on: boolean) => setPicked((prev) => {
    const next = new Set(prev);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    return next;
  });
  const wrongEnd = Boolean(end && start && end < start);

  const submit = () => apply.mutate(
    { schedule_id: scheduleId, start_date: start, end_date: end || null, employee_ids: chosen.map((p) => p.id) },
    {
      onSuccess: ({ applied_count, skipped_closed }) => {
        if (applied_count) toast.success(`Escala aplicada a ${applied_count} colaborador(es)`);
        if (skipped_closed.length) {
          toast.warning(`Não alterados, porque o ponto está fechado nesse período: ${skipped_closed.join(", ")}`, { duration: 15000 });
        }
        if (applied_count) onOpenChange(false);
      },
      onError: (e) => toast.error(e instanceof Error ? e.message : "Não foi possível aplicar a escala"),
    },
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Aplicar escala por período</DialogTitle>
          <DialogDescription>
            A escala vale só nos dias escolhidos. Antes e depois deles, cada pessoa continua com a escala que já tinha.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div className="sm:col-span-2">
            <Label>Escala</Label>
            <Select value={scheduleId} onValueChange={setScheduleId}>
              <SelectTrigger aria-label="Escala"><SelectValue placeholder="Escolha a escala" /></SelectTrigger>
              <SelectContent>
                {schedules.filter((s) => s.active).map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="period-start">De</Label>
            <Input id="period-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="period-end">Até</Label>
            <Input id="period-end" type="date" min={start} value={end} onChange={(e) => setEnd(e.target.value)} />
          </div>
        </div>
        <p className={`text-xs ${wrongEnd ? "text-destructive" : "text-muted-foreground"}`}>
          {wrongEnd ? "A data final não pode ser antes da inicial." : "Deixe “Até” em branco para valer dali em diante."}
        </p>

        {!start ? (
          <p className="text-sm text-muted-foreground border rounded p-4 text-center">Informe a data inicial para ver os colaboradores.</p>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input placeholder="Buscar colaborador" value={search} onChange={(e) => setSearch(e.target.value)} />
              <Select value={from} onValueChange={setFrom}>
                <SelectTrigger aria-label="Filtrar pela escala"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Todas as escalas em {br(start)}</SelectItem>
                  {current.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
                  <SelectItem value={NONE}>Sem escala</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="border rounded overflow-y-auto min-h-[8rem] flex-1">
              <label className="flex items-center gap-3 px-3 py-2 border-b bg-muted/40 sticky top-0 text-sm font-medium cursor-pointer">
                <Checkbox checked={allVisible} onCheckedChange={(v) => toggle(visible.map((p) => p.id), v === true)} />
                Selecionar todos da lista ({visible.length})
              </label>
              {visible.map((p) => (
                <label key={p.id} className="flex items-center gap-3 px-3 py-2 border-b last:border-0 text-sm cursor-pointer">
                  <Checkbox checked={picked.has(p.id)} onCheckedChange={(v) => toggle([p.id], v === true)} />
                  <span className="flex-1">{p.full_name}</span>
                  <span className="text-xs text-muted-foreground text-right">{p.schedule_name || "Sem escala"}</span>
                </label>
              ))}
              {!visible.length && <p className="p-4 text-sm text-center text-muted-foreground">{isLoading ? "Carregando..." : "Nenhum colaborador"}</p>}
            </div>
          </>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button disabled={!scheduleId || !start || wrongEnd || !chosen.length || apply.isPending} onClick={submit}>
            {apply.isPending ? "Aplicando..." : `Aplicar a ${chosen.length} colaborador(es)`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
