import { lazy, Suspense, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams, useNavigate } from "react-router-dom";
import { ArrowLeft, CalendarPlus, ChevronRight, MapPin, Navigation, Play, Search, Store } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { DayPlan } from "@/components/promotor/DayPlan";
import { useSaveDayPlan } from "@/hooks/use-day-plan";
import { googleMapsUrl, nextItems, planOf, planRows, pointOf, withQueuedPlan, type PlanRow } from "@/lib/day-plan";
import { getPendingActions } from "@/lib/offline-actions";
import { currentPromotorId } from "@/lib/promotor-session";
import { pdvRows, type MyPdvs as MyPdvsData, type PdvRow } from "@/lib/my-pdvs";
import { saoPauloDate } from "@/lib/offline-overlay";

const DayMapDialog = lazy(() => import("@/components/merch/DayMapDialog"));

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

const matches = (row: PdvRow, search: string) => [row.pdv.name, row.pdv.client_name, row.pdv.neighborhood, row.pdv.city].filter(Boolean).join(" ").toLowerCase().includes(search.trim().toLowerCase());
const visitsText = (row: PdvRow) => (row.goal ? `${row.done} de ${row.goal} na semana` : row.done ? `${row.done} na semana` : null);

/** Avisos da loja: pendência, colega atendendo e plano de outro promotor. */
function Notices({ row, today }: { row: PdvRow; today: boolean }) {
  return (
    <>
      {row.postponed && (
        <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
          Pendente desde {row.postponed.date.slice(8, 10)}/{row.postponed.date.slice(5, 7)}{row.postponed.by ? ` por ${row.postponed.by}` : ""}: {row.postponed.reason}
        </p>
      )}
      {!row.teammate && !!row.pdv.planned_by?.length && today && (
        <p className="text-xs text-muted-foreground mt-0.5">No plano de hoje de {row.pdv.planned_by.join(", ")}</p>
      )}
      {row.teammate && (
        <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
          {row.teammate.status === "in_progress" ? `${row.teammate.name} está atendendo agora` : `Atendida hoje por ${row.teammate.name}`}
        </p>
      )}
    </>
  );
}

interface Props { data: MyPdvsData; todayRoutes: any[]; busyId: string | null; onChoose: (row: PdvRow) => void; onPostpone: (route: any) => void }

/** Na Home ficam só o plano de hoje e o botão; a carteira inteira abre em tela própria. */
export function MyPdvs({ data, todayRoutes, busyId, onChoose, onPostpone }: Props) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const rows = useMemo(() => pdvRows(data, todayRoutes, saoPauloDate()), [data, todayRoutes]);
  const plan = useMemo(() => (data.plan === undefined ? [] : planRows(data, rows, todayRoutes, saoPauloDate())), [data, rows, todayRoutes]);
  const missing = rows.filter((r) => r.goal > r.done).length;
  const pending = rows.filter((r) => r.state === "postponed").length;
  // A tela aberta fica no endereço: o botão voltar do celular volta um passo em vez de sair do app.
  const screen = params.get("pdvs");
  const detail = screen ? rows.find((r) => r.pdv.id === screen) || null : null;
  const back = (steps: number) => new Promise<void>((done) => {
    window.addEventListener("popstate", () => done(), { once: true });
    navigate(-steps);
  });
  const opening = busyId && !plan.some((p) => p.row.pdv.id === busyId) ? rows.find((r) => r.pdv.id === busyId) : null;

  return (
    <>
      {data.plan !== undefined && <DayPlan data={data} plan={plan} rows={rows} busyId={busyId} onChoose={onChoose} onPostpone={onPostpone} />}
      {rows.length === 0
        ? <p className="text-sm text-muted-foreground text-center py-4">Nenhuma loja na sua carteira. Fale com o supervisor.</p>
        : (
          <Button variant="outline" className="w-full h-auto justify-start gap-3 p-3 text-left" disabled={!!opening} onClick={() => setParams({ pdvs: "lista" })}>
            <Store className="h-5 w-5 text-primary shrink-0" />
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-semibold">Meus PDVs ({rows.length})</span>
              <span className="block text-xs font-normal text-muted-foreground truncate">
                {opening ? `Confirmando local: ${opening.pdv.name}`
                  : [missing ? `${missing} faltando na semana` : "Nada faltando na semana", pending ? `${pending} pendente${pending > 1 ? "s" : ""}` : null].filter(Boolean).join(" • ")}
              </span>
            </span>
            <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
          </Button>
        )}
      {screen && rows.length > 0 && (
        <PdvsDialog data={data} rows={rows} plan={plan} detail={detail}
          onOpen={(id) => setParams({ pdvs: id })} onBack={() => { void back(1); }} onClose={() => { void back(detail ? 2 : 1); }}
          onStart={async (row) => { await back(2); onChoose(row); }} />
      )}
    </>
  );
}

interface DialogProps {
  data: MyPdvsData; rows: PdvRow[]; plan: PlanRow[]; detail: PdvRow | null;
  onOpen: (id: string) => void; onBack: () => void; onClose: () => void; onStart: (row: PdvRow) => void;
}

function PdvsDialog({ data, rows, plan, detail, onOpen, onBack, onClose, onStart }: DialogProps) {
  const [search, setSearch] = useState("");
  const shown = rows.filter((r) => matches(r, search));
  const today = data.today === saoPauloDate();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md h-[92vh] flex flex-col gap-3" onOpenAutoFocus={(e) => e.preventDefault()}>
        <DialogHeader className={detail ? "hidden" : "text-left"}>
          <DialogTitle>{detail ? detail.pdv.name : "Meus PDVs"}</DialogTitle>
          <DialogDescription>{rows.length} loja{rows.length > 1 ? "s" : ""} na sua carteira. Toque em uma para ver os detalhes.</DialogDescription>
        </DialogHeader>
        {/* A lista continua montada atrás do detalhe: na volta, a busca e a rolagem estão como antes. */}
        <div className={detail ? "hidden" : "flex-1 min-h-0 flex flex-col gap-2"}>
          {rows.length > 8 && (
            <div className="relative p-0.5">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9" placeholder="Buscar por loja, bairro ou cidade" aria-label="Buscar loja" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          )}
          <div data-testid="pdv-list" className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1">
            {!shown.length && <p className="text-sm text-muted-foreground text-center py-4">Nenhuma loja encontrada.</p>}
            {shown.map((row) => (
              <button key={row.pdv.id} type="button" aria-label={`Ver ${row.pdv.name}`} onClick={() => onOpen(row.pdv.id)}
                className="w-full rounded-lg border p-3 flex items-center gap-2 text-left active:bg-muted">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium truncate">{row.pdv.name}</span>
                    <Badge className={`${BADGE[row.state].className} text-[10px] shrink-0`}>{BADGE[row.state].label}</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5 truncate">
                    {[plan.some((p) => p.row.pdv.id === row.pdv.id) ? "No plano de hoje" : null, visitsText(row), row.pdv.neighborhood, row.pdv.city].filter(Boolean).join(" • ")}
                  </p>
                  <Notices row={row} today={today} />
                </div>
                <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
              </button>
            ))}
          </div>
        </div>
        {detail && <PdvDetail key={detail.pdv.id} data={data} row={detail} plan={plan} today={today} onBack={onBack} onStart={() => onStart(detail)} />}
      </DialogContent>
    </Dialog>
  );
}

function PdvDetail({ data, row, plan, today, onBack, onStart }: { data: MyPdvsData; row: PdvRow; plan: PlanRow[]; today: boolean; onBack: () => void; onStart: () => void }) {
  const save = useSaveDayPlan();
  const [map, setMap] = useState(false);
  const [saving, setSaving] = useState(false);
  const { pdv } = row;
  const stops = useMemo(() => [{ ...pdv, status: "planned" }], [pdv]);
  const located = !!pointOf(pdv);
  const route = located || pdv.address ? googleMapsUrl(stops) : null;
  const inPlan = plan.some((p) => p.row.pdv.id === pdv.id);
  const place = [pdv.neighborhood, [pdv.city, pdv.state].filter(Boolean).join("/")].filter(Boolean).join(", ");
  const info: [string, string | null | undefined][] = [
    ["Cliente", pdv.client_name], ["Endereço", pdv.address], ["Bairro e cidade", place], ["CEP", pdv.zip_code],
    ["Visitas", visitsText(row) || "Sem meta por semana"],
    ["Produtos", pdv.product_ids.length ? `${pdv.product_ids.length} no mix` : "Nenhum cadastrado. Fale com o supervisor."],
  ];
  const addToPlan = async () => {
    setSaving(true);
    try {
      const ids = plan.filter((p) => p.planned || p.office).map((p) => p.row.pdv.id);
      const how = await save(nextItems(planOf(data, saoPauloDate()), [...ids, pdv.id]));
      toast.success(how === "sent" ? "Loja no plano de hoje" : "Loja no plano de hoje. Será enviado quando houver internet.");
    } catch (e: any) { toast.error(e?.message || "Não foi possível salvar o plano"); }
    finally { setSaving(false); }
  };

  return (
    <div data-testid="pdv-detail" className="flex-1 min-h-0 flex flex-col gap-3">
      <Button variant="ghost" size="sm" className="self-start -ml-2" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" /> Meus PDVs</Button>
      <div className="flex-1 min-h-0 overflow-y-auto space-y-4">
        <div>
          <h2 className="text-lg font-semibold leading-tight">{pdv.name}</h2>
          <Badge className={`${BADGE[row.state].className} mt-1`}>{BADGE[row.state].label}</Badge>
          <Notices row={row} today={today} />
        </div>
        <dl className="space-y-3">
          {info.filter(([, value]) => value).map(([label, value]) => (
            <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-sm">{value}</dd></div>
          ))}
        </dl>
        <div className="flex gap-2">
          {located && <Button variant="outline" className="flex-1" onClick={() => setMap(true)}><MapPin className="h-4 w-4 mr-1" /> Ver no mapa</Button>}
          {route && <Button asChild variant="outline" className="flex-1"><a href={route} target="_blank" rel="noopener noreferrer"><Navigation className="h-4 w-4 mr-1" /> Como chegar</a></Button>}
        </div>
        {!located && <p className="text-xs text-muted-foreground">Esta loja ainda não tem localização no mapa.</p>}
      </div>
      <div className="space-y-2">
        {data.plan !== undefined && !inPlan && row.state !== "done_today" && pdv.product_ids.length > 0 && (
          <Button variant="outline" className="w-full" disabled={saving} onClick={() => { void addToPlan(); }}><CalendarPlus className="h-4 w-4 mr-1" /> {saving ? "Salvando..." : "Colocar no plano de hoje"}</Button>
        )}
        <Button className="w-full" disabled={!row.route && !pdv.product_ids.length} onClick={onStart}><Play className="h-4 w-4 mr-1" /> {row.state === "done_today" ? "Ver atendimento" : row.state === "open" && row.route?.checkin_at ? "Continuar atendimento" : "Iniciar atendimento"}</Button>
      </div>
      {map && <Suspense fallback={null}><DayMapDialog title={pdv.name} stops={stops} onClose={() => setMap(false)} /></Suspense>}
    </div>
  );
}
