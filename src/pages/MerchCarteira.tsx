import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Search, Store, UserMinus, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { MainLayout } from "@/components/layout/MainLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useEmployees } from "@/hooks/use-rh";
import { DayBoard } from "@/components/merch/DayBoard";
import { WeekBoard } from "@/components/merch/WeekBoard";
import { useLinkPromoters, usePortfolio, usePortfolioDay, usePortfolioWeek, useSetVisits, useSingleBrandConfig } from "@/hooks/use-portfolio";

const VISITS = [0, 1, 2, 3, 4, 5, 6, 7];
const visitsLabel = (n: number) => (n ? `${n}x por semana` : "Sem meta");

/** Carteira de PDVs: quem atende cada loja e quantas visitas por semana. */
export default function MerchCarteira() {
  const { data: config, isLoading: loadingConfig } = useSingleBrandConfig();
  const { data, isLoading, error } = usePortfolio(!!config?.enabled);
  const { data: employees = [] } = useEmployees({ status: "ativo" });
  const [tab, setTab] = useState<"stores" | "day" | "week">("stores");
  const [day, setDay] = useState("");
  const { data: dayData, error: dayError } = usePortfolioDay(!!config?.enabled && tab === "day", day);
  const [week, setWeek] = useState("");
  const { data: weekData, error: weekError } = usePortfolioWeek(!!config?.enabled && tab === "week", week);
  const setVisits = useSetVisits();
  const link = useLinkPromoters();
  const [search, setSearch] = useState("");
  const [promoter, setPromoter] = useState("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [dialog, setDialog] = useState<"add" | "remove" | null>(null);
  const [people, setPeople] = useState<string[]>([]);
  const [peopleSearch, setPeopleSearch] = useState("");

  const pdvs = data?.pdvs || [];
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return pdvs.filter((p) => `${p.name} ${p.city || ""} ${p.client_name || ""}`.toLowerCase().includes(term)
      && (promoter === "all" || (promoter === "none" ? !p.promoters.length : p.promoters.some((x) => x.id === promoter))));
  }, [pdvs, search, promoter]);

  // Ao desvincular, só quem está ligado a alguma das lojas marcadas.
  const candidates = useMemo(() => {
    const list = dialog === "remove"
      ? [...new Map(pdvs.filter((p) => selected.includes(p.id)).flatMap((p) => p.promoters).map((p) => [p.id, p])).values()]
      : employees.filter((e: any) => e.promotor_access !== false);
    return list.filter((e: any) => (e.full_name || "").toLowerCase().includes(peopleSearch.trim().toLowerCase()));
  }, [dialog, pdvs, selected, employees, peopleSearch]);

  const run = async (action: Promise<any>, message: string, after?: () => void) => {
    try { await action; toast.success(message); after?.(); } catch (e: any) { toast.error(e?.message || "Não foi possível salvar"); }
  };
  const openDialog = (mode: "add" | "remove") => { setPeople([]); setPeopleSearch(""); setDialog(mode); };
  // Filtrar limpa a seleção: nenhuma loja fora da tela entra numa ação em lote.
  const filter = (apply: () => void) => { apply(); setSelected([]); };
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));

  return (
    <MainLayout>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Store className="h-6 w-6 text-primary" /> Carteira de PDVs</h1>
          <p className="text-sm text-muted-foreground">Quem atende cada loja e quantas visitas por semana. A semana vai de segunda a domingo.</p>
        </div>

        {!loadingConfig && !config?.enabled ? (
          <Card className="p-8 text-center space-y-3">
            <p className="text-muted-foreground">A escolha de loja pelo promotor está desligada nesta empresa.</p>
            <Button asChild variant="outline"><Link to="/configuracoes">Abrir Configurações</Link></Button>
          </Card>
        ) : (
          <>
            <div className="flex gap-2">
              <Button size="sm" variant={tab === "stores" ? "default" : "outline"} onClick={() => setTab("stores")}>Carteira</Button>
              <Button size="sm" variant={tab === "day" ? "default" : "outline"} onClick={() => setTab("day")}>Plano do dia</Button>
              <Button size="sm" variant={tab === "week" ? "default" : "outline"} onClick={() => setTab("week")}>Semana das lojas</Button>
            </div>
            {tab === "day" ? <DayBoard data={dayData} error={dayError} onDate={setDay} />
              : tab === "week" ? <WeekBoard data={weekData} error={weekError} onWeek={setWeek} /> : <>
            <div className="flex flex-wrap gap-2">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input className="pl-9" placeholder="Buscar por loja, cidade ou rede" value={search} onChange={(e) => filter(() => setSearch(e.target.value))} />
              </div>
              <Select value={promoter} onValueChange={(v) => filter(() => setPromoter(v))}>
                <SelectTrigger className="w-56" aria-label="Filtrar por promotor"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos os promotores</SelectItem>
                  <SelectItem value="none">Lojas sem promotor</SelectItem>
                  {[...new Map(pdvs.flatMap((p) => p.promoters).map((p) => [p.id, p])).values()].map((p) => <SelectItem key={p.id} value={p.id}>{p.full_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            {selected.length > 0 && (
              <Card className="p-3 flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium mr-2">{selected.length} loja(s) marcada(s)</span>
                <Button size="sm" onClick={() => openDialog("add")}><UserPlus className="h-4 w-4 mr-1" /> Vincular promotor</Button>
                <Button size="sm" variant="outline" onClick={() => openDialog("remove")}><UserMinus className="h-4 w-4 mr-1" /> Desvincular</Button>
                <Select value="" onValueChange={(v) => { void run(setVisits.mutateAsync({ pdv_ids: selected, visits_per_week: Number(v) }), "Visitas por semana atualizadas"); }}>
                  <SelectTrigger className="w-52 h-9" aria-label="Visitas das lojas marcadas"><SelectValue placeholder="Definir visitas por semana" /></SelectTrigger>
                  <SelectContent>{VISITS.map((n) => <SelectItem key={n} value={String(n)}>{visitsLabel(n)}</SelectItem>)}</SelectContent>
                </Select>
              </Card>
            )}

            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <Checkbox aria-label="Marcar todas" checked={shown.length > 0 && shown.every((p) => selected.includes(p.id))}
                        onCheckedChange={(v) => setSelected(v ? shown.map((p) => p.id) : [])} />
                    </TableHead>
                    <TableHead>Loja</TableHead><TableHead>Promotores</TableHead><TableHead>Visitas por semana</TableHead><TableHead>Esta semana</TableHead><TableHead>Mix</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell><Checkbox aria-label={`Marcar ${p.name}`} checked={selected.includes(p.id)} onCheckedChange={(v) => setSelected((s) => toggle(s, p.id, !!v))} /></TableCell>
                      <TableCell><p className="font-medium">{p.name}</p><p className="text-xs text-muted-foreground">{[p.client_name, p.city, p.state].filter(Boolean).join(" • ")}</p></TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {p.promoters.map((x) => <Badge key={x.id} variant="secondary">{x.full_name}</Badge>)}
                          {!p.promoters.length && <span className="text-xs text-muted-foreground">Ninguém</span>}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Select value={String(p.visits_per_week)} onValueChange={(v) => { void run(setVisits.mutateAsync({ pdv_ids: [p.id], visits_per_week: Number(v) }), "Visitas por semana atualizadas"); }}>
                          <SelectTrigger className="w-40 h-8" aria-label={`Visitas de ${p.name}`}><SelectValue /></SelectTrigger>
                          <SelectContent>{VISITS.map((n) => <SelectItem key={n} value={String(n)}>{visitsLabel(n)}</SelectItem>)}</SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell>{p.visits_per_week ? `${p.done_this_week} de ${p.visits_per_week}` : p.done_this_week}</TableCell>
                      <TableCell>{p.products ? `${p.products} itens` : <Badge variant="destructive">Sem mix</Badge>}</TableCell>
                    </TableRow>
                  ))}
                  {!shown.length && (
                    <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-8">
                      {isLoading || loadingConfig ? "Carregando..." : error ? "Não foi possível carregar a carteira" : "Nenhuma loja encontrada"}
                    </TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </Card>
            </>}
          </>
        )}
      </div>

      <Dialog open={!!dialog} onOpenChange={(open) => { if (!open) setDialog(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{dialog === "remove" ? "Desvincular promotor" : "Vincular promotor"} ({selected.length} loja(s))</DialogTitle></DialogHeader>
          <Input placeholder="Buscar promotor" aria-label="Buscar promotor" value={peopleSearch} onChange={(e) => setPeopleSearch(e.target.value)} />
          <div className="max-h-72 overflow-y-auto rounded-md border p-2">
            {candidates.map((e: any) => (
              <label key={e.id} className="flex items-center gap-3 rounded px-2 py-2 cursor-pointer hover:bg-muted text-sm">
                <Checkbox checked={people.includes(e.id)} onCheckedChange={(v) => setPeople((s) => toggle(s, e.id, !!v))} /> {e.full_name}
              </label>
            ))}
            {!candidates.length && <p className="py-6 text-center text-sm text-muted-foreground">Nenhum promotor encontrado</p>}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDialog(null)}>Cancelar</Button>
            <Button disabled={!people.length || link.isPending}
              onClick={() => { void run(link.mutateAsync({ pdv_ids: selected, employee_ids: people, remove: dialog === "remove" }), "Carteira atualizada", () => { setDialog(null); setSelected([]); }); }}>
              {dialog === "remove" ? "Desvincular" : "Vincular"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </MainLayout>
  );
}
