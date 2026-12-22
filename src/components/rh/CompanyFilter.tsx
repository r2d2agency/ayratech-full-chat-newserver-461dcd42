import { Building2 } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ALL_COMPANIES, NO_COMPANY, companyName, type Company } from "@/hooks/use-companies";

/** Não aparece para quem não cadastrou empresas. */
export function CompanyFilter({ companies, value, onChange }: { companies: Company[]; value: string; onChange: (value: string) => void }) {
  if (!companies.length) return null;
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-52 [&>span]:flex-1 [&>span]:text-left" aria-label="Filtrar por empresa">
        <Building2 className="h-4 w-4 mr-2 shrink-0 text-muted-foreground" /><SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_COMPANIES}>Todas as empresas</SelectItem>
        {companies.map((c) => <SelectItem key={c.id} value={c.id}>{companyName(c)}</SelectItem>)}
        <SelectItem value={NO_COMPANY}>Sem empresa</SelectItem>
      </SelectContent>
    </Select>
  );
}
