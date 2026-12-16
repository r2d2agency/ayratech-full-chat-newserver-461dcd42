import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Lock, Trash2, Undo2 } from "lucide-react";
import { api } from "@/lib/api";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";

// O mesmo ponto gravado várias vezes. Só o superadmin vê: escolhe a empresa,
// confere, retira e pode desfazer.

interface Punch { id: string; punch_type: string; punched_at: string; manual?: boolean }
interface DuplicateDay {
  employee_id: string;
  employee_name: string;
  date: string;
  closed: boolean;
  total: number;
  groups: { punch_type: string; keep: Punch; remove: string[] }[];
  review: Punch[];
}
interface Batch { batch_id: string; removed_at: string; punches: number; employees: number; removed_by_name: string | null }
interface Duplicates { days: DuplicateDay[]; batches: Batch[] }

const LABELS: Record<string, string> = {
  entrada: "Entrada", saida_intervalo: "Saída intervalo", retorno_intervalo: "Retorno intervalo", saida: "Saída", extraordinaria: "Extra",
};
const TZ = "America/Sao_Paulo";
const label = (type: string) => LABELS[type] || type;
const day = (offset = 0) => new Date(Date.now() - offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: TZ });
const clock = (at: string) => new Date(at).toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" });
const brDate = (iso: string) => iso.split("-").reverse().join("/");
const ids = (d: DuplicateDay) => d.groups.flatMap((g) => g.remove);
const keyOf = (d: DuplicateDay) => `${d.employee_id}:${d.date}`;

export function PunchDuplicatesPanel() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { user } = useAuth();
  const [chosenOrg, setChosenOrg] = useState("");
  const orgId = chosenOrg || user?.organization_id || "";
  const { data: organizations = [] } = useQuery({
    queryKey: ["admin-organizations-names"],
    queryFn: () => api<{ id: string; name: string }[]>("/api/admin/organizations"),
    select: (list) => [...list].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
  });
  const [start, setStart] = useState(() => day(6));
  const [end, setEnd] = useState(() => day());
  const [search, setSearch] = useState("");
  const [skippedDays, setSkippedDays] = useState<Set<string>>(new Set());
  const [reviewed, setReviewed] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const orgName = organizations.find((o) => o.id === orgId)?.name;
  const validPeriod = !!start && !!end && start <= end;

  const { data, isLoading, error } = useQuery({
    queryKey: ["rh-punch-duplicates", orgId, start, end],
    queryFn: () => api<Duplicates>(`/api/rh/ponto/duplicados?start=${start}&end=${end}&org_id=${orgId}`),
    enabled: validPeriod && !!orgId,
  });
  useEffect(() => { setSkippedDays(new Set()); setReviewed(new Set()); }, [data]);

  const days = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.days || []).filter((d) => !term || d.employee_name?.toLowerCase().includes(term));
  }, [data, search]);

  // Só entra o que está na tela: o que a busca escondeu não é retirado.
  const chosenDays = days.filter((d) => !d.closed).map((d) => ({
    day: d,
    ids: [
      ...(skippedDays.has(keyOf(d)) ? [] : ids(d)),
      ...d.review.filter((p) => reviewed.has(p.id)).map((p) => p.id),
    ],
  })).filter((d) => d.ids.length);
  const chosen = chosenDays.flatMap((d) => d.ids);
  const people = new Set(chosenDays.map((d) => d.day.employee_id)).size;
  const repeated = days.reduce((n, d) => n + ids(d).length, 0);

  const toggle = (set: Set<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };
  const failed = (err: any) => toast({ title: "Não foi possível concluir", description: err?.message, variant: "destructive" });

  const remove = useMutation({
    mutationFn: () => api<{ removed: number; skipped: number; employees: number }>("/api/rh/ponto/duplicados/remover", { method: "POST", body: { org_id: orgId, start, end, ids: chosen } }),
    onSuccess: (r) => {
      toast({
        title: `${r.removed} ponto(s) repetido(s) retirado(s)`,
        description: r.skipped ? `${r.skipped} não foram retirados: o dia está fechado, mudou ou ficaria sem esse ponto.` : "Se precisar, use Desfazer no fim da tela.",
      });
      void qc.invalidateQueries();
    },
    onError: failed,
  });
  const undo = useMutation({
    mutationFn: (batchId: string) => api<{ restored: number }>("/api/rh/ponto/duplicados/desfazer", { method: "POST", body: { org_id: orgId, batch_id: batchId } }),
    onSuccess: (r) => { toast({ title: `${r.restored} ponto(s) devolvido(s)` }); void qc.invalidateQueries(); },
    onError: failed,
  });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Pontos repetidos</CardTitle>
          <p className="text-sm text-muted-foreground">
            O mesmo ponto gravado mais de uma vez em até 5 minutos. Fica o primeiro registro, ou o que o RH lançou, e os outros saem do cartão.
          </p>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="min-w-[220px]">
            <Label htmlFor="dup-org">Empresa</Label>
            <Select value={orgId} onValueChange={setChosenOrg}>
              <SelectTrigger id="dup-org"><SelectValue placeholder="Escolha a empresa" /></SelectTrigger>
              <SelectContent>{organizations.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div><Label htmlFor="dup-start">De</Label><Input id="dup-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} className="w-[160px]" /></div>
          <div><Label htmlFor="dup-end">Até</Label><Input id="dup-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="w-[160px]" /></div>
          <div className="min-w-[200px] flex-1"><Label htmlFor="dup-search">Colaborador</Label><Input id="dup-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nome..." /></div>
          <Button variant="destructive" className="gap-2" disabled={!chosen.length || remove.isPending} onClick={() => setConfirming(true)}>
            {remove.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            Retirar {chosen.length} repetido(s)
          </Button>
        </CardContent>
      </Card>

      {!validPeriod && <p className="text-sm text-destructive">Escolha um período válido.</p>}
      {error && <p className="text-sm text-destructive">{(error as Error).message}</p>}
      {isLoading && <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>}
      {data && !days.length && <p className="py-10 text-center text-sm text-muted-foreground">Nenhum ponto repetido neste período.</p>}
      {days.length > 0 && <p className="text-sm text-muted-foreground">{repeated} repetido(s) em {days.length} dia(s) de trabalho.</p>}

      {days.map((d) => {
        const key = keyOf(d);
        return (
          <Card key={key}>
            <CardContent className="space-y-2 p-4">
              <div className="flex flex-wrap items-center gap-2">
                {ids(d).length > 0 && (
                  <Checkbox
                    checked={!d.closed && !skippedDays.has(key)}
                    disabled={d.closed}
                    onCheckedChange={() => setSkippedDays((s) => toggle(s, key))}
                    aria-label={`Retirar os repetidos de ${d.employee_name} em ${brDate(d.date)}`}
                  />
                )}
                <span className="font-medium">{d.employee_name}</span>
                <span className="text-sm text-muted-foreground">{brDate(d.date)} · {d.total} registros no dia</span>
                {d.closed && <Badge variant="outline" className="gap-1"><Lock className="h-3 w-3" /> Período fechado: reabra para retirar</Badge>}
              </div>
              {d.groups.map((g) => (
                <p key={g.keep.id} className="text-sm">
                  <strong>{label(g.punch_type)}</strong>: {g.remove.length + 1} registros. Fica {clock(g.keep.punched_at)}{g.keep.manual ? " (lançado pelo RH)" : ""}, {g.remove.length === 1 ? "sai 1" : `saem ${g.remove.length}`}.
                </p>
              ))}
              {d.review.length > 0 && (
                <div className="rounded-md border border-amber-300 bg-amber-500/10 p-3 text-sm dark:border-amber-700">
                  <p className="mb-2">Mesmo tipo de ponto em horários diferentes. Confira com o colaborador e marque só o que deve sair:</p>
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    {d.review.map((p) => (
                      <label key={p.id} className="flex items-center gap-2">
                        <Checkbox checked={reviewed.has(p.id)} disabled={d.closed || p.manual} onCheckedChange={() => setReviewed((s) => toggle(s, p.id))} />
                        {label(p.punch_type)} {clock(p.punched_at)}{p.manual ? " (RH)" : ""}
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}

      {!!data?.batches.length && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Limpezas feitas</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {data.batches.map((b) => (
              <div key={b.batch_id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>
                  {new Date(b.removed_at).toLocaleString("pt-BR", { timeZone: TZ, dateStyle: "short", timeStyle: "short" })}: {b.punches} ponto(s) de {b.employees} colaborador(es)
                  {b.removed_by_name ? `, por ${b.removed_by_name}` : ""}
                </span>
                <Button variant="outline" size="sm" className="gap-2" disabled={undo.isPending} onClick={() => undo.mutate(b.batch_id)}>
                  <Undo2 className="h-4 w-4" /> Desfazer
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Retirar {chosen.length} ponto(s) repetido(s)?</AlertDialogTitle>
            <AlertDialogDescription>
              São de {people} colaborador(es){orgName ? ` da empresa ${orgName}` : ""}. Eles saem do cartão de ponto, a retirada fica no Log e dá para desfazer nesta tela.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>Retirar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
