import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, subDays } from "date-fns";
import { History, Loader2 } from "lucide-react";
import { api } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

// Linha do tempo do ponto, montada pelo servidor (GET /api/rh/ponto/log):
// batidas, correções e exclusões do RH, check-ins/checkouts de rota e
// tentativas recusadas por estar fora da área. Batida que o promotor vê no app
// e que não aparece aqui nunca chegou ao servidor: ficou na fila do aparelho.

type LogKind = "punch" | "correction" | "deleted" | "checkin" | "checkout" | "refused";

interface LogEvent {
  id: string;
  kind: LogKind;
  at: string;
  received_at?: string | null;
  employee_id: string;
  employee_name: string;
  punch_type?: string;
  source?: string;
  offline?: boolean;
  geo_status?: string | null;
  distance_meters?: number | null;
  radius_meters?: number | null;
  accuracy_meters?: number | null;
  pdv_name?: string | null;
  note?: string | null;
  adjusted?: boolean;
  adjustment_reason?: string | null;
  adjusted_by?: string | null;
  day?: string | null;
  old_value?: string | null;
  new_value?: string | null;
  editor?: string | null;
  action?: string;
}

const PUNCH_LABELS: Record<string, string> = {
  entrada: "Entrada",
  saida_intervalo: "Saída intervalo",
  retorno_intervalo: "Retorno intervalo",
  saida: "Saída",
  extraordinaria: "Extra",
};

const SOURCE_LABELS: Record<string, string> = {
  app: "app",
  checkin: "automática pelo check-in",
  manual: "lançada pelo RH",
  totem: "totem",
};

const KIND_META: Record<LogKind, { label: string; className: string }> = {
  punch: { label: "Batida", className: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200" },
  correction: { label: "Correção", className: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200" },
  deleted: { label: "Excluída", className: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200" },
  checkin: { label: "Check-in", className: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200" },
  checkout: { label: "Checkout", className: "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200" },
  refused: { label: "Recusada", className: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200" },
};

const fmt = (value: string | null | undefined, mask = "dd/MM/yyyy HH:mm") => {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : format(d, mask);
};

// Batida que chegou ao servidor bem depois de feita: foi feita sem internet.
function arrivedLate(e: LogEvent) {
  if (!e.received_at) return null;
  const diff = new Date(e.received_at).getTime() - new Date(e.at).getTime();
  return diff > 10 * 60_000 ? fmt(e.received_at) : null;
}

function readTimes(value: string | null | undefined) {
  if (!value) return "—";
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.length ? parsed.join(", ") : "sem batidas";
  } catch { /* texto livre */ }
  return value;
}

function describe(e: LogEvent): { title: string; details: string[] } {
  const details: string[] = [];
  if (e.pdv_name) details.push(e.pdv_name);
  switch (e.kind) {
    case "punch": {
      if (e.source) details.push(SOURCE_LABELS[e.source] || e.source);
      if (e.offline) details.push("feita sem internet");
      const late = arrivedLate(e);
      if (late) details.push(`chegou ao servidor em ${late}`);
      if (e.geo_status && e.geo_status !== "dentro_area") details.push(`fora da área${e.distance_meters != null ? ` (${Math.round(e.distance_meters)} m)` : ""}`);
      if (e.adjusted) details.push(`ajustada${e.adjusted_by ? ` por ${e.adjusted_by}` : ""}${e.adjustment_reason ? `: ${e.adjustment_reason}` : ""}`);
      if (e.note && !e.adjusted) details.push(e.note);
      return { title: PUNCH_LABELS[e.punch_type || ""] || e.punch_type || "Batida", details };
    }
    case "correction":
      return {
        title: `Batidas de ${e.day ? e.day.split("-").reverse().join("/") : "um dia"} alteradas${e.editor ? ` por ${e.editor}` : ""}`,
        details: [`antes: ${readTimes(e.old_value)}`, `depois: ${readTimes(e.new_value)}`],
      };
    case "deleted":
      return { title: `Batida excluída${e.editor ? ` por ${e.editor}` : ""}`, details: e.old_value ? [e.old_value] : [] };
    case "checkin":
    case "checkout": {
      if (e.offline) details.push("feito sem internet");
      const late = arrivedLate(e);
      if (late) details.push(`chegou ao servidor em ${late}`);
      return { title: e.kind === "checkin" ? "Check-in na loja" : "Checkout da rota", details };
    }
    case "refused": {
      if (e.distance_meters != null) details.push(`a ${e.distance_meters} m${e.radius_meters != null ? ` (raio ${e.radius_meters} m)` : ""}`);
      if (e.accuracy_meters != null) details.push(`precisão do GPS ${e.accuracy_meters} m`);
      return { title: `${e.action === "punch" ? "Ponto" : "Check-in"} recusado: fora da área`, details };
    }
  }
}

export function PontoLogPanel({ employees }: { employees: Array<{ id: string; full_name: string }> }) {
  const today = format(new Date(), "yyyy-MM-dd");
  const [employeeId, setEmployeeId] = useState<string>("all");
  const [start, setStart] = useState(format(subDays(new Date(), 6), "yyyy-MM-dd"));
  const [end, setEnd] = useState(today);
  const [kind, setKind] = useState<string>("all");

  const valid = !!start && !!end && start <= end;
  const { data, isLoading, error } = useQuery({
    queryKey: ["rh-ponto-log", employeeId, start, end],
    enabled: valid,
    queryFn: () => {
      const params = new URLSearchParams({ start, end });
      if (employeeId !== "all") params.set("employee_id", employeeId);
      return api<{ events: LogEvent[]; truncated: boolean }>(`/api/rh/ponto/log?${params.toString()}`);
    },
  });

  const events = useMemo(
    () => (data?.events || []).filter((e) => kind === "all" || e.kind === kind || (kind === "checkin" && e.kind === "checkout")),
    [data, kind],
  );
  const sortedEmployees = useMemo(
    () => [...employees].sort((a, b) => (a.full_name || "").localeCompare(b.full_name || "", "pt-BR")),
    [employees],
  );

  // Agrupa por dia (horário de São Paulo, o do navegador do RH).
  const byDay = useMemo(() => {
    const groups: Array<{ day: string; items: LogEvent[] }> = [];
    for (const e of events) {
      const day = fmt(e.at, "yyyy-MM-dd");
      const last = groups[groups.length - 1];
      if (last && last.day === day) last.items.push(e);
      else groups.push({ day, items: [e] });
    }
    return groups;
  }, [events]);

  return (
    <Card>
      <CardHeader className="space-y-3">
        <CardTitle className="text-sm flex items-center gap-2">
          <History className="h-4 w-4 text-primary" /> Log do ponto
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Tudo que chegou ao servidor: batidas, correções do RH, check-ins e tentativas recusadas.
          Se o app do colaborador mostra uma batida que não está aqui, ela ainda está guardada no aparelho
          esperando internet (no app aparece como "aguardando envio").
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1 min-w-[220px]">
            <Label>Colaborador</Label>
            <Select value={employeeId} onValueChange={setEmployeeId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos</SelectItem>
                {sortedEmployees.map((e) => (
                  <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ponto-log-start">De</Label>
            <Input id="ponto-log-start" type="date" value={start} max={end} onChange={(ev) => setStart(ev.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ponto-log-end">Até</Label>
            <Input id="ponto-log-end" type="date" value={end} min={start} onChange={(ev) => setEnd(ev.target.value)} />
          </div>
          <div className="space-y-1 min-w-[180px]">
            <Label>Tipo</Label>
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Tudo</SelectItem>
                <SelectItem value="punch">Batidas</SelectItem>
                <SelectItem value="correction">Correções</SelectItem>
                <SelectItem value="deleted">Exclusões</SelectItem>
                <SelectItem value="checkin">Check-in / checkout</SelectItem>
                <SelectItem value="refused">Recusadas (fora da área)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {!valid ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Escolha um período válido.</p>
        ) : isLoading ? (
          <p className="py-8 text-center text-sm text-muted-foreground flex items-center justify-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Carregando...
          </p>
        ) : error ? (
          <p className="py-8 text-center text-sm text-destructive">
            Não foi possível carregar o log: {error instanceof Error ? error.message : "erro desconhecido"}
          </p>
        ) : !events.length ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Nenhum registro no período.</p>
        ) : (
          <div className="space-y-5">
            {data?.truncated && (
              <p className="text-xs text-amber-700 dark:text-amber-400">Mostrando os 2.000 registros mais recentes. Diminua o período para ver o resto.</p>
            )}
            {byDay.map((group) => (
              <div key={group.day}>
                <h4 className="text-xs font-semibold text-muted-foreground mb-2">
                  {group.day.split("-").reverse().join("/")}
                </h4>
                <div className="divide-y rounded-md border">
                  {group.items.map((e) => {
                    const { title, details } = describe(e);
                    const meta = KIND_META[e.kind];
                    return (
                      <div key={e.id} className="flex items-start gap-3 p-2.5 text-sm">
                        <span className="w-12 shrink-0 font-mono text-xs pt-0.5">{fmt(e.at, "HH:mm")}</span>
                        <Badge variant="outline" className={`shrink-0 border-0 text-[10px] ${meta.className}`}>{meta.label}</Badge>
                        <div className="min-w-0 flex-1">
                          <div className="font-medium">
                            {title}
                            {employeeId === "all" && <span className="font-normal text-muted-foreground"> · {e.employee_name}</span>}
                          </div>
                          {details.length > 0 && (
                            <div className="text-xs text-muted-foreground break-words">{details.join(" · ")}</div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
