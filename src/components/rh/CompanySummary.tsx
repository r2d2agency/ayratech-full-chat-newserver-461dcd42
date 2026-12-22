import { useMemo } from "react";
import { Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { NO_COMPANY, companyName, formatCompanyCnpj, useCompanies, useCurrentCompanies } from "@/hooks/use-companies";
import { useEmployees } from "@/hooks/use-rh";

const STATUS = [
  { key: "all", label: "Total", className: "text-foreground" },
  { key: "ativo", label: "Ativos", className: "text-green-600" },
  { key: "afastado", label: "Afastados", className: "text-yellow-600" },
  { key: "ferias", label: "Férias", className: "text-blue-600" },
  { key: "desligado", label: "Desligados", className: "text-red-600" },
];

/** Colaboradores de cada empresa, por situação. Não aparece sem empresa cadastrada. */
export function CompanySummary({ onOpen, onAssignMissing, selected }: {
  onOpen: (companyId: string, status: string) => void;
  /** Define a empresa de todos que ainda não têm uma. */
  onAssignMissing?: (employeeIds: string[]) => void;
  selected?: string;
}) {
  const { data: companies = [] } = useCompanies();
  const { data: current } = useCurrentCompanies();
  const { data: employees } = useEmployees({});
  const groups = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const e of (employees || []) as any[]) {
      const key = current?.[e.id] || NO_COMPANY;
      map.set(key, [...(map.get(key) || []), e]);
    }
    return map;
  }, [employees, current]);
  if (!companies.length || !employees || !current) return null;

  const missing = groups.get(NO_COMPANY) || [];
  const cards = [
    ...companies.map((c) => ({ id: c.id, title: companyName(c), detail: formatCompanyCnpj(c.cnpj), people: groups.get(c.id) || [] })),
    ...(missing.length ? [{ id: NO_COMPANY, title: "Sem empresa", detail: "Ainda não vinculados", people: missing }] : []),
  ];
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {cards.map((c) => (
        <Card key={c.id} data-testid="company-card" className={`p-4 space-y-3 ${selected === c.id ? "border-primary" : ""}`}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-medium flex items-center gap-2"><Building2 className="h-4 w-4 shrink-0 text-primary" /><span className="truncate">{c.title}</span></p>
              <p className="text-xs text-muted-foreground">{c.detail}</p>
            </div>
            {c.id === NO_COMPANY && onAssignMissing && (
              <Button size="sm" variant="outline" onClick={() => onAssignMissing(c.people.map((e) => e.id))}>Aplicar empresa a todos</Button>
            )}
          </div>
          <div className="grid grid-cols-5 gap-1 text-center">
            {STATUS.map((s) => {
              const n = s.key === "all" ? c.people.length : c.people.filter((e) => e.status === s.key).length;
              return (
                <button key={s.key} type="button" aria-label={`${c.title}: ${n} ${s.label}`} className="rounded-md py-1 hover:bg-muted" onClick={() => onOpen(c.id, s.key)}>
                  <span className={`block text-lg font-bold ${s.className}`}>{n}</span>
                  <span className="block text-[10px] text-muted-foreground">{s.label}</span>
                </button>
              );
            })}
          </div>
        </Card>
      ))}
    </div>
  );
}
