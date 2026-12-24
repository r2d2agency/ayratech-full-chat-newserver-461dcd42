import { lazy, Suspense, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Map as MapIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { DayPanel, DayPromoter, DayStop } from "@/lib/day-plan";

const DayMapDialog = lazy(() => import("@/components/merch/DayMapDialog"));

const STATUS: Record<DayStop["status"], { label: string; className: string }> = {
  planned: { label: "Falta", className: "bg-blue-500/20 text-blue-700 dark:text-blue-300" },
  in_progress: { label: "Em execução", className: "bg-orange-500/20 text-orange-700 dark:text-orange-300" },
  completed: { label: "Feita", className: "bg-green-500/20 text-green-700 dark:text-green-300" },
  pending: { label: "Pendente", className: "bg-amber-400/30 text-amber-800 dark:text-amber-300" },
  not_done: { label: "Não feita", className: "bg-red-500/20 text-red-700 dark:text-red-300" },
};
const ORIGIN: Record<DayStop["origin"], string | null> = { plan: null, office: "marcada pelo escritório", extra: "fora do plano" };
const time = (v: string) => new Date(v).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
const shift = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** O dia dos promotores: planejado, em execução e o que falta. */
export function DayBoard({ data, error, onDate }: { data?: DayPanel; error?: unknown; onDate: (date: string) => void }) {
  const [filter, setFilter] = useState<DayStop["status"] | null>(null);
  const [search, setSearch] = useState("");
  const [map, setMap] = useState<DayPromoter | null>(null);
  const promoters = useMemo(() => data?.promoters || [], [data]);
  const mapStops = useMemo(() => (map ? map.items : []), [map]);

  if (!data) return <p className="py-8 text-center text-sm text-muted-foreground">{error ? "Não foi possível carregar o plano do dia" : "Carregando..."}</p>;
  if (!data.enabled) return <p className="py-8 text-center text-sm text-muted-foreground">O plano do dia não está ativo nesta empresa.</p>;

  const isToday = data.date === data.today;
  const total = (s: DayStop["status"]) => promoters.reduce((n, p) => n + p.items.filter((i) => i.status === s).length, 0);
  const tiles: DayStop["status"][] = isToday ? ["planned", "in_progress", "completed", "pending"] : ["completed", "not_done", "pending"];
  const shown = promoters.filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase()) && (!filter || p.items.some((i) => i.status === filter)));
  const withStops = shown.filter((p) => p.items.length);
  const without = shown.filter((p) => !p.items.length);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="icon" aria-label="Dia anterior" onClick={() => { setFilter(null); onDate(shift(data.date, -1)); }}><ChevronLeft className="h-4 w-4" /></Button>
        <div className="text-center">
          <p className="text-sm font-semibold">{isToday ? "Hoje" : "Dia"}</p>
          <p className="text-xs text-muted-foreground">{data.date.split("-").reverse().join("/")}</p>
        </div>
        <Button variant="outline" size="icon" aria-label="Próximo dia" disabled={data.date >= data.today} onClick={() => { setFilter(null); onDate(shift(data.date, 1)); }}><ChevronRight className="h-4 w-4" /></Button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {tiles.map((s) => (
          <button key={s} type="button" aria-pressed={filter === s} onClick={() => setFilter(filter === s ? null : s)}
            className={`rounded-lg border p-3 text-left ${filter === s ? "border-primary bg-primary/5" : "bg-card"}`}>
            <span className="block text-xl font-bold">{total(s)}</span><span className="text-xs text-muted-foreground">{STATUS[s].label}</span>
          </button>
        ))}
      </div>
      {promoters.length > 5 && <Input aria-label="Buscar promotor" placeholder="Buscar promotor" value={search} onChange={(e) => setSearch(e.target.value)} />}

      {withStops.map((p) => (
        <Card key={p.id} className="p-3 space-y-2" data-testid="day-promoter">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-medium">{p.name}</p>
              <p className="text-xs text-muted-foreground">
                {p.done} de {p.items.length} feita(s){p.planned_at ? ` • plano salvo às ${time(p.planned_at)}` : " • não montou plano"}
              </p>
            </div>
            <Button size="sm" variant="outline" className="h-8 shrink-0" aria-label={`Ver mapa de ${p.name}`} onClick={() => setMap(p)}><MapIcon className="h-4 w-4 mr-1" /> Mapa</Button>
          </div>
          <ol className="space-y-1.5">
            {p.items.map((s, i) => (!filter || s.status === filter) && (
              <li key={s.pdv_id} className="flex items-start gap-2 text-sm">
                <span className="w-5 shrink-0 text-right text-muted-foreground">{i + 1}.</span>
                <div className="flex-1 min-w-0">
                  <p>{s.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {[s.city, ORIGIN[s.origin], s.status === "completed" && s.completed_at ? `concluída às ${time(s.completed_at)}` : s.status === "in_progress" && s.checkin_at ? `desde ${time(s.checkin_at)}` : null].filter(Boolean).join(" • ")}
                  </p>
                  {s.reason && <p className="text-xs text-amber-700 dark:text-amber-300">{s.reason}{s.note ? ` (${s.note})` : ""}</p>}
                </div>
                <Badge className={`${STATUS[s.status].className} text-[10px] shrink-0`}>{STATUS[s.status].label}</Badge>
              </li>
            ))}
          </ol>
        </Card>
      ))}
      {without.length > 0 && !filter && (
        <Card className="p-3" data-testid="day-without">
          <p className="text-sm font-medium">{isToday ? "Ainda sem plano" : "Sem plano"} ({without.length})</p>
          <p className="text-xs text-muted-foreground mt-1">{without.map((p) => p.name).join(", ")}</p>
        </Card>
      )}
      {!withStops.length && !(without.length && !filter) && <p className="py-8 text-center text-sm text-muted-foreground">Nada para mostrar neste dia</p>}
      {map && <Suspense fallback={null}><DayMapDialog title={map.name} stops={mapStops} onClose={() => setMap(null)} /></Suspense>}
    </div>
  );
}
