import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Activity, Copy, Loader2, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import {
  confirmsPunch, countByVersion, deviceLabel, deviceStatus, deviceSystem, NO_VERSION, versionKey,
  type AppDevice, type DeviceStatus,
} from "@/lib/app-device-status";
import type { BuildInfo } from "@/lib/app-update-age";
import { loadAppVersion, publishedBuild } from "@/lib/app-version";
import { cn } from "@/lib/utils";

const STATUS: Record<DeviceStatus, { label: string; hint: string; badge: string; number: string; bar: string }> = {
  updated: { label: "Atualizado", hint: "Nada a atualizar no app", badge: "bg-green-500/10 text-green-700 border-green-300 dark:text-green-300", number: "text-green-600", bar: "bg-green-600" },
  outdated: { label: "Desatualizado", hint: "Falta atualizar", badge: "bg-amber-500/10 text-amber-700 border-amber-300 dark:text-amber-300", number: "text-amber-600", bar: "bg-amber-500" },
  unknown: { label: "Versão antiga", hint: "O app ainda não informa a versão", badge: "bg-red-500/10 text-red-700 border-red-300 dark:text-red-300", number: "text-red-600", bar: "bg-red-600" },
  unused: { label: "Sem uso registrado", hint: "Não abriu o app recentemente", badge: "bg-muted text-muted-foreground", number: "text-muted-foreground", bar: "bg-muted-foreground" },
};
const ORDER: DeviceStatus[] = ["unknown", "outdated", "updated", "unused"];
const VERSIONS_SHOWN = 6;
const NO_FILTERS = { status: "all", version: "all", system: "all", punch: "all" };
type Filters = typeof NO_FILTERS;
const when = (value: string) => format(new Date(value), "dd/MM/yy HH:mm", { locale: ptBR });

interface Props { people?: any[]; isLoading: boolean; onShowLogs: (search: string) => void }

export function AppVersionsPanel({ people = [], isLoading, onShowLogs }: Props) {
  const { toast } = useToast();
  const [published, setPublished] = useState<BuildInfo>({ ms: null });
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [allVersions, setAllVersions] = useState(false);
  const [search, setSearch] = useState("");

  // Publicação que só mexe no painel não deixa o aparelho desatualizado.
  useEffect(() => { void loadAppVersion().then((v) => { if (v) setPublished(publishedBuild(v)); }); }, []);

  const rows = useMemo(() => people
    .map((person) => {
      const devices: AppDevice[] = person.devices || [];
      return { person, devices, status: deviceStatus(devices[0], published) };
    })
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)
      || String(a.person.employee_name).localeCompare(String(b.person.employee_name), "pt-BR")),
  [people, published]);

  const term = search.trim().toLowerCase();
  // Cada resumo ignora o próprio filtro, para continuar mostrando as outras opções.
  const matching = (ignore?: keyof Filters) => rows.filter(({ person, devices: [device], status }) => {
    const on = (key: keyof Filters) => key !== ignore && filters[key] !== "all";
    return (!on("status") || status === filters.status)
      && (!on("version") || (!!device && versionKey(device) === filters.version))
      && (!on("system") || (!!device && deviceSystem(device.user_agent) === filters.system))
      && (!on("punch") || (!!device && confirmsPunch(device) === (filters.punch === "yes")))
      && (!term || String(person.employee_name || "").toLowerCase().includes(term));
  });
  const set = (key: keyof Filters, value: string) => setFilters((f) => ({ ...f, [key]: f[key] === value ? "all" : value }));
  const pick = (key: keyof Filters, value: string) => setFilters((f) => ({ ...f, [key]: value }));
  const filtered = !!term || Object.values(filters).some((v) => v !== "all");

  const visible = matching();
  const byStatus = matching("status");
  const count = (s: DeviceStatus) => byStatus.filter((r) => r.status === s).length;

  const inUse = matching("version").flatMap((r) => r.devices.slice(0, 1));
  const versions = countByVersion(inUse, published);
  const biggest = Math.max(1, ...versions.map((v) => v.count));
  const updated = inUse.filter((d) => deviceStatus(d, published) === "updated").length;
  const extra = rows.reduce((n, r) => n + Math.max(0, r.devices.length - 1), 0);
  const versionName = (key: string) => (key === NO_VERSION ? "Não informa a versão" : when(key));
  const shown = allVersions ? versions : versions.filter((v, i) => i < VERSIONS_SHOWN || v.key === NO_VERSION || v.key === filters.version);

  const copyNames = async () => {
    try {
      await navigator.clipboard.writeText(visible.map((r) => r.person.employee_name).join("\n"));
      toast({ title: `${visible.length} nome(s) copiado(s)` });
    } catch {
      toast({ title: "Não foi possível copiar", variant: "destructive" });
    }
  };

  if (isLoading) return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Última publicação: <strong className="text-foreground">{published.ms ? when(new Date(published.ms).toISOString()) : "não identificada"}</strong>.
        {" "}Só conta como desatualizado quando mudou algo no app do promotor.
        {" "}Toque em um quadro ou em uma versão para filtrar.
      </p>

      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nome..." className="pl-9" />
        </div>
        <Select value={filters.system} onValueChange={(v) => pick("system", v)}>
          <SelectTrigger className="w-[180px]" aria-label="Filtrar por aparelho"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos os aparelhos</SelectItem>
            <SelectItem value="android">Android</SelectItem>
            <SelectItem value="ios">iPhone/iPad</SelectItem>
            <SelectItem value="other">Computador e outros</SelectItem>
          </SelectContent>
        </Select>
        <Select value={filters.punch} onValueChange={(v) => pick("punch", v)}>
          <SelectTrigger className="w-[240px]" aria-label="Filtrar pela confirmação do ponto"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Confirmação do ponto: todos</SelectItem>
            <SelectItem value="yes">Confirma antes do ponto</SelectItem>
            <SelectItem value="no">Confirmação não garantida</SelectItem>
          </SelectContent>
        </Select>
        {filtered && (
          <Button variant="ghost" className="gap-2" onClick={() => { setFilters(NO_FILTERS); setSearch(""); }}>
            <X className="h-4 w-4" /> Limpar filtros
          </Button>
        )}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {ORDER.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={filters.status === s}
            onClick={() => set("status", s)}
            className={cn("rounded-lg border bg-card p-4 text-left transition-colors hover:border-primary/50", filters.status === s && "border-primary ring-1 ring-primary")}
          >
            <p className={cn("text-2xl font-bold", STATUS[s].number)}>{count(s)}</p>
            <p className="text-sm font-medium">{STATUS[s].label}</p>
            <p className="text-xs text-muted-foreground">{STATUS[s].hint}</p>
          </button>
        ))}
      </div>

      <Card>
        <CardHeader className="p-4 pb-2">
          <CardTitle className="text-base">Aparelhos por versão</CardTitle>
          <p className="text-sm text-muted-foreground">
            {inUse.length ? `${updated} de ${inUse.length} aparelho(s) com o app em dia (${Math.round((updated / inUse.length) * 100)}%).` : "Nenhum aparelho com uso registrado neste filtro."}
            {" "}Conta o último aparelho usado por cada colaborador{extra > 0 ? `; há mais ${extra} aparelho(s) secundário(s), fora da conta` : ""}.
          </p>
        </CardHeader>
        <CardContent className="p-2 pt-0">
          {shown.map((v) => (
            <button
              key={v.key}
              type="button"
              aria-pressed={filters.version === v.key}
              onClick={() => set("version", v.key)}
              title={`${versionName(v.key)}: ${v.count} aparelho(s), ${Math.round((v.count / inUse.length) * 100)}% do total. ${STATUS[v.status].label}.`}
              className={cn("grid w-full grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 rounded-md px-2 py-2 text-left text-sm transition-colors hover:bg-muted/50 sm:grid-cols-[170px_120px_1fr_48px]", filters.version === v.key && "bg-muted ring-1 ring-primary")}
            >
              <span className="font-medium">{versionName(v.key)}</span>
              <span className="text-xs text-muted-foreground">{STATUS[v.status].label}</span>
              <span className="h-3"><span className={cn("block h-full rounded-r", STATUS[v.status].bar)} style={{ width: `${Math.max(1, (v.count / biggest) * 100)}%` }} /></span>
              <span className="text-right font-semibold tabular-nums">{v.count}</span>
            </button>
          ))}
          {(shown.length < versions.length || (allVersions && versions.length > VERSIONS_SHOWN)) && (
            <Button variant="ghost" size="sm" onClick={() => setAllVersions(!allVersions)}>
              {allVersions ? "Mostrar menos" : `Mostrar todas as ${versions.length} versões`}
            </Button>
          )}
        </CardContent>
      </Card>

      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{visible.length} de {rows.length} colaborador(es)</p>
        <Button variant="outline" size="sm" className="gap-2" disabled={!visible.length} onClick={() => void copyNames()}>
          <Copy className="h-4 w-4" /> Copiar nomes ({visible.length})
        </Button>
      </div>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Colaborador</TableHead>
                <TableHead>Situação</TableHead>
                <TableHead>Versão no aparelho</TableHead>
                <TableHead>Confirma antes do ponto?</TableHead>
                <TableHead>Aparelho</TableHead>
                <TableHead>Último uso</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map(({ person, devices, status }) => {
                const device = devices[0];
                return (
                  <TableRow key={person.employee_id}>
                    <TableCell className="font-medium">{person.employee_name}</TableCell>
                    <TableCell><Badge variant="outline" className={cn("whitespace-nowrap", STATUS[status].badge)}>{STATUS[status].label}</Badge></TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{device?.build_time ? when(device.build_time) : "—"}</TableCell>
                    <TableCell className="text-sm">{!device ? "—" : confirmsPunch(device) ? "Sim" : "Não garantido"}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {device ? deviceLabel(device.user_agent) : "—"}
                      {devices.length > 1 && (
                        <span className="block text-xs" title={devices.slice(1).map((d) => `${deviceLabel(d.user_agent)}: ${d.build_time ? `versão ${when(d.build_time)}` : "versão antiga"}, usado em ${when(d.last_seen)}`).join("\n")}>
                          + {devices.length - 1} outro(s) aparelho(s)
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                      {device ? when(device.last_seen) : person.last_seen ? `login em ${when(person.last_seen)}` : "nunca entrou"}
                    </TableCell>
                    <TableCell>
                      <Button variant="ghost" size="icon" title="Ver logs" aria-label={`Ver logs de ${person.employee_name}`} onClick={() => onShowLogs(person.employee_email || person.employee_name || "")}>
                        <Activity className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
              {!visible.length && (
                <TableRow><TableCell colSpan={7} className="py-10 text-center text-muted-foreground">Ninguém com esses filtros.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
