import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Activity, Copy, Loader2, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { confirmsPunch, deviceLabel, deviceStatus, type AppDevice, type DeviceStatus } from "@/lib/app-device-status";
import { loadAppVersion } from "@/lib/app-version";
import { cn } from "@/lib/utils";

const STATUS: Record<DeviceStatus, { label: string; hint: string; badge: string; number: string }> = {
  updated: { label: "Atualizado", hint: "Na versão publicada", badge: "bg-green-500/10 text-green-700 border-green-300 dark:text-green-300", number: "text-green-600" },
  outdated: { label: "Desatualizado", hint: "Falta atualizar", badge: "bg-amber-500/10 text-amber-700 border-amber-300 dark:text-amber-300", number: "text-amber-600" },
  unknown: { label: "Versão antiga", hint: "O app ainda não informa a versão", badge: "bg-red-500/10 text-red-700 border-red-300 dark:text-red-300", number: "text-red-600" },
  unused: { label: "Sem uso registrado", hint: "Não abriu o app recentemente", badge: "bg-muted text-muted-foreground", number: "text-muted-foreground" },
};
const ORDER: DeviceStatus[] = ["unknown", "outdated", "updated", "unused"];
const when = (value: string) => format(new Date(value), "dd/MM/yy HH:mm", { locale: ptBR });

interface Props { people?: any[]; isLoading: boolean; onShowLogs: (search: string) => void }

export function AppVersionsPanel({ people = [], isLoading, onShowLogs }: Props) {
  const { toast } = useToast();
  const [published, setPublished] = useState<string | null>(null);
  const [filter, setFilter] = useState<DeviceStatus | null>(null);
  const [search, setSearch] = useState("");

  // O painel e o app saem da mesma publicação: a versão do servidor vale para os dois.
  useEffect(() => { void loadAppVersion().then((v) => setPublished(v?.buildTime || null)); }, []);
  const publishedMs = published ? Date.parse(published) : null;

  const rows = useMemo(() => people
    .map((person) => {
      const devices: AppDevice[] = person.devices || [];
      return { person, devices, status: deviceStatus(devices[0], publishedMs) };
    })
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)
      || String(a.person.employee_name).localeCompare(String(b.person.employee_name), "pt-BR")),
  [people, publishedMs]);

  const term = search.trim().toLowerCase();
  const visible = rows.filter((r) => (!filter || r.status === filter)
    && (!term || String(r.person.employee_name || "").toLowerCase().includes(term)));
  const count = (s: DeviceStatus) => rows.filter((r) => r.status === s).length;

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
        Versão publicada: <strong className="text-foreground">{published ? when(published) : "não identificada"}</strong>.
        {" "}Toque em um quadro para filtrar.
      </p>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {ORDER.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={filter === s}
            onClick={() => setFilter(filter === s ? null : s)}
            className={cn("rounded-lg border bg-card p-4 text-left transition-colors hover:border-primary/50", filter === s && "border-primary ring-1 ring-primary")}
          >
            <p className={cn("text-2xl font-bold", STATUS[s].number)}>{count(s)}</p>
            <p className="text-sm font-medium">{STATUS[s].label}</p>
            <p className="text-xs text-muted-foreground">{STATUS[s].hint}</p>
          </button>
        ))}
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nome..." className="pl-9" />
        </div>
        <Button variant="outline" className="gap-2" disabled={!visible.length} onClick={() => void copyNames()}>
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
                <TableRow><TableCell colSpan={7} className="py-10 text-center text-muted-foreground">Ninguém nesta situação.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
