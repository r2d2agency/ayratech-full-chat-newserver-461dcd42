import { useState } from "react";
import { AssignCompanyDialog } from "@/components/rh/AssignCompanyDialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NO_COMPANY, companyName, formatCompanyCnpj, useCompanies, useCurrentCompanies } from "@/hooks/use-companies";

/**
 * Empresa na ficha. No cadastro novo é uma escolha simples, gravada ao salvar;
 * em quem já existe, a troca pergunta se é transferência ou correção.
 */
export function EmployeeCompanyField({ employeeId, value, onChange }: { employeeId: string | null; value: string; onChange: (id: string) => void }) {
  const { data: companies = [] } = useCompanies();
  const { data: current = {} } = useCurrentCompanies();
  const [changing, setChanging] = useState(false);
  if (!companies.length) return null;
  const company = companies.find((c) => c.id === (employeeId ? current[employeeId] : ""));

  return (
    <div className="rounded-lg border p-3">
      <Label>Empresa (CNPJ)</Label>
      {employeeId ? (
        <div className="flex items-center justify-between gap-3 mt-1">
          <p className="text-sm">{company ? `${companyName(company)} • ${formatCompanyCnpj(company.cnpj)}` : "Sem empresa definida"}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => setChanging(true)}>{company ? "Trocar empresa" : "Definir empresa"}</Button>
          <AssignCompanyDialog employeeIds={[employeeId]} open={changing} onClose={() => setChanging(false)} onDone={() => setChanging(false)} />
        </div>
      ) : (
        <CompanySelect value={value} onChange={onChange} />
      )}
    </div>
  );
}

export function CompanySelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { data: companies = [] } = useCompanies();
  return (
    <Select value={value || NO_COMPANY} onValueChange={(v) => onChange(v === NO_COMPANY ? "" : v)}>
      <SelectTrigger aria-label="Empresa do colaborador"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_COMPANY}>— Definir depois —</SelectItem>
        {companies.map((c) => <SelectItem key={c.id} value={c.id}>{companyName(c)} • {formatCompanyCnpj(c.cnpj)}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
