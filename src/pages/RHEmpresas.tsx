import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Building2 } from "lucide-react";
import { MainLayout } from "@/components/layout/MainLayout";
import { AssignCompanyDialog } from "@/components/rh/AssignCompanyDialog";
import { CompaniesPanel } from "@/components/rh/CompaniesPanel";
import { CompanySummary } from "@/components/rh/CompanySummary";

export default function RHEmpresas() {
  const navigate = useNavigate();
  const [assigning, setAssigning] = useState<string[]>([]);
  return (
    <MainLayout>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2"><Building2 className="h-6 w-6 text-primary" /> Empresas</h1>
          <p className="text-sm text-muted-foreground">Colaboradores de cada CNPJ. Toque em um número para ver a lista.</p>
        </div>
        <CompanySummary onOpen={(id, status) => navigate(`/rh/colaboradores?empresa=${id}&status=${status}`)} onAssignMissing={setAssigning} />
        <CompaniesPanel />
        <AssignCompanyDialog employeeIds={assigning} open={assigning.length > 0} onClose={() => setAssigning([])} onDone={() => setAssigning([])} />
      </div>
    </MainLayout>
  );
}
