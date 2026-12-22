import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { companyName, formatCompanyCnpj, useAssignCompany, useCompanies, useCurrentCompanies } from "@/hooks/use-companies";
import { useToast } from "@/hooks/use-toast";

export function AssignCompanyDialog({ employeeIds, open, onClose, onDone }: {
  employeeIds: string[]; open: boolean; onClose: () => void; onDone: () => void;
}) {
  const { data: companies = [] } = useCompanies();
  const { data: current = {} } = useCurrentCompanies();
  const assign = useAssignCompany();
  const { toast } = useToast();
  const navigate = useNavigate();
  const today = format(new Date(), "yyyy-MM-dd");
  const [companyId, setCompanyId] = useState("");
  const [mode, setMode] = useState<"transfer" | "fix">("transfer");
  const [startDate, setStartDate] = useState(today);

  useEffect(() => {
    if (open) { setCompanyId(""); setMode("transfer"); setStartDate(format(new Date(), "yyyy-MM-dd")); }
  }, [open]);

  // Só quem já tem empresa precisa dizer se é transferência ou correção.
  const alreadyLinked = employeeIds.filter((id) => current[id]).length;

  const save = async () => {
    try {
      await assign.mutateAsync({
        company_id: companyId, employee_ids: employeeIds,
        ...(alreadyLinked && mode === "transfer" ? { start_date: startDate } : { whole_history: !alreadyLinked || mode === "fix" }),
      });
      toast({ title: `Empresa definida para ${employeeIds.length} colaborador(es)` });
      onDone();
    } catch (err: any) {
      toast({ title: "Não foi possível definir a empresa", description: err?.message, variant: "destructive" });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!value) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Definir empresa ({employeeIds.length})</DialogTitle></DialogHeader>
        {companies.length === 0 ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Cadastre as empresas primeiro, em Configurações de RH.</p>
            <Button className="w-full" onClick={() => navigate("/rh/configuracoes?aba=empresas")}>Cadastrar empresas</Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <Label>Empresa</Label>
              <Select value={companyId} onValueChange={setCompanyId}>
                <SelectTrigger aria-label="Empresa"><SelectValue placeholder="Selecione a empresa" /></SelectTrigger>
                <SelectContent>
                  {companies.map((c) => <SelectItem key={c.id} value={c.id}>{companyName(c)} • {formatCompanyCnpj(c.cnpj)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            {alreadyLinked > 0 && (
              <div className="space-y-2">
                <p className="text-sm">{alreadyLinked} já {alreadyLinked === 1 ? "tem" : "têm"} empresa. O que está acontecendo?</p>
                <RadioGroup value={mode} onValueChange={(v) => setMode(v as "transfer" | "fix")} className="space-y-2">
                  <Label htmlFor="company-transfer" className="flex items-start gap-2 rounded-md border p-3 cursor-pointer">
                    <RadioGroupItem id="company-transfer" value="transfer" className="mt-0.5" />
                    <span><span className="block font-medium">Mudou de empresa</span>
                      <span className="text-xs text-muted-foreground">Documentos de antes da data continuam com o CNPJ antigo</span></span>
                  </Label>
                  <Label htmlFor="company-fix" className="flex items-start gap-2 rounded-md border p-3 cursor-pointer">
                    <RadioGroupItem id="company-fix" value="fix" className="mt-0.5" />
                    <span><span className="block font-medium">O cadastro estava errado</span>
                      <span className="text-xs text-muted-foreground">Vale também para o passado e apaga o histórico de empresas</span></span>
                  </Label>
                </RadioGroup>
                {mode === "transfer" && (
                  <div>
                    <Label htmlFor="company-start">Primeiro dia na nova empresa</Label>
                    <Input id="company-start" type="date" max={today} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
                  </div>
                )}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose}>Cancelar</Button>
              <Button onClick={save} disabled={!companyId || assign.isPending || (alreadyLinked > 0 && mode === "transfer" && !startDate)}>Salvar</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
