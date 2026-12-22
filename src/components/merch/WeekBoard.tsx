import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { WeekPanel, WeekPdv } from "@/lib/week-panel";

const day = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const shift = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const VISIT: Record<string, { label: string; className: string }> = {
  completed: { label: "feita", className: "bg-green-500/20 text-green-700 dark:text-green-300" },
  in_progress: { label: "em andamento", className: "bg-orange-500/20 text-orange-700 dark:text-orange-300" },
  postponed: { label: "adiada", className: "bg-amber-400/30 text-amber-800 dark:text-amber-300" },
  not_done: { label: "não realizada", className: "bg-red-500/20 text-red-700 dark:text-red-300" },
};
const PLANNED = { label: "agendada", className: "bg-blue-500/20 text-blue-700 dark:text-blue-300" };

type Filter = "all" | "missing" | "postponed" | "done";
const matches = (p: WeekPdv, f: Filter) =>
  f === "all" || (f === "missing" ? p.missing > 0 : f === "postponed" ? !!p.postponed : p.goal > 0 && !p.missing);

/** Semana das lojas: o que foi feito, o que falta e o que foi adiado. */
export function WeekBoard({ data, error, onWeek }: { data?: WeekPanel; error?: unknown; onWeek: (start: string) => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [view, setView] = useState<"pdv" | "promoter">("pdv");
  const [person, setPerson] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const pdvs = useMemo(() => data?.pdvs || [], [data]);

  if (!data) return <p className="py-8 text-center text-sm text-muted-foreground">{error ? "Não foi possível carregar a semana" : "Carregando..."}</p>;
  if (!data.enabled) return <p className="py-8 text-center text-sm text-muted-foreground">O acompanhamento da semana não está ativo nesta empresa.</p>;

  const count = (f: Filter) => pdvs.filter((p) => matches(p, f)).length;
  const term = search.trim().toLowerCase();
  const shown = pdvs
    .filter((p) => matches(p, filter) && `${p.name} ${p.city || ""}`.toLowerCase().includes(term)
      && (!person || p.promoters.some((x) => x.id === person) || p.visits.some((v) => v.promoter_id === person)))
    .sort((a, b) => Number(b.late && b.missing > 0) - Number(a.late && a.missing > 0) || b.missing - a.missing || a.name.localeCompare(b.name, "pt-BR"));
  const current = data.today >= data.week_start && data.today <= data.week_end;
  const personName = data.promoters.find((x) => x.id === person)?.name;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="icon" aria-label="Semana anterior" onClick={() => onWeek(shift(data.week_start, -7))}><ChevronLeft className="h-4 w-4" /></Button>
        <div className="text-center">
          <p className="text-sm font-semibold">{current ? "Esta semana" : "Semana"}</p>
          <p className="text-xs text-muted-foreground">{day(data.week_start)} a {day(data.week_end)}</p>
        </div>
        <Button variant="outline" size="icon" aria-label="Próxima semana" disabled={data.week_end >= data.today} onClick={() => onWeek(shift(data.week_start, 7))}><ChevronRight className="h-4 w-4" /></Button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {([["all", "Lojas"], ["missing", "Faltando"], ["postponed", "Adiadas"], ["done", "Meta cumprida"]] as [Filter, string][]).map(([f, label]) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => { setFilter(f); setView("pdv"); }}
            className={`rounded-lg border p-3 text-left ${filter === f ? "border-primary bg-primary/5" : "bg-card"}`}>
            <span className="block text-xl font-bold">{count(f)}</span><span className="text-xs text-muted-foreground">{label}</span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={view === "pdv" ? "default" : "outline"} onClick={() => setView("pdv")}>Por loja</Button>
        <Button size="sm" variant={view === "promoter" ? "default" : "outline"} onClick={() => setView("promoter")}>Por promotor</Button>
        {person && <Button size="sm" variant="secondary" onClick={() => setPerson(null)}>{personName} ✕</Button>}
        {view === "pdv" && (
          <div className="relative flex-1 min-w-[160px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input className="pl-9 h-9" aria-label="Buscar loja" placeholder="Buscar loja" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        )}
      </div>

      {view === "promoter" ? (
        <div className="space-y-2">
          {data.promoters.map((x) => (
            <Card key={x.id} role="button" aria-label={`Ver lojas de ${x.name}`} className="p-3 cursor-pointer hover:border-primary/40" onClick={() => { setPerson(x.id); setFilter("all"); setView("pdv"); }}>
              <p className="text-sm font-medium">{x.name}</p>
              <p className="text-xs text-muted-foreground">
                {x.visits} visita(s) feita(s) • {x.missing} faltando nas {x.stores} loja(s) da carteira • {x.postponed} adiamento(s)
              </p>
            </Card>
          ))}
          {!data.promoters.length && <p className="py-8 text-center text-sm text-muted-foreground">Nenhum promotor com loja nesta semana</p>}
        </div>
      ) : (
        <div className="space-y-2">
          {shown.map((p) => (
            <Card key={p.id} className="p-3 space-y-1.5" data-testid="week-pdv">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{p.name}</p>
                  <p className="text-xs text-muted-foreground">{[p.city, p.promoters.map((x) => x.name).join(", ") || "Sem promotor na carteira"].filter(Boolean).join(" • ")}</p>
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <span className="text-sm font-semibold">{p.goal ? `${p.done} de ${p.goal}` : `${p.done} visita(s)`}</span>
                  {p.goal > 0 && !p.missing && <Badge className="bg-green-500/20 text-green-700 dark:text-green-300 text-[10px]">Meta cumprida</Badge>}
                  {p.missing > 0 && (
                    <Badge className={`text-[10px] ${p.late ? "bg-red-500/20 text-red-700 dark:text-red-300" : "bg-blue-500/20 text-blue-700 dark:text-blue-300"}`}>
                      {p.missing === 1 ? "Falta 1" : `Faltam ${p.missing}`}{p.late && current ? " • prazo curto" : ""}
                    </Badge>
                  )}
                </div>
              </div>
              {p.postponed && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  Adiada em {day(p.postponed.date)} por {p.postponed.by || "promotor"}: {p.postponed.reason}{p.postponed.note ? ` (${p.postponed.note})` : ""}
                  {p.postponed.count > 1 ? ` • ${p.postponed.count} vezes desde ${day(p.postponed.since)}` : ""}
                </p>
              )}
              {p.visits.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {p.visits.map((v) => {
                    const s = VISIT[v.status] || PLANNED;
                    return <Badge key={v.id} className={`${s.className} text-[10px] font-normal`} title={v.reason || undefined}>{day(v.date)} {s.label} • {v.promoter}</Badge>;
                  })}
                </div>
              )}
            </Card>
          ))}
          {!shown.length && <p className="py-8 text-center text-sm text-muted-foreground">Nenhuma loja neste filtro</p>}
        </div>
      )}
    </div>
  );
}
