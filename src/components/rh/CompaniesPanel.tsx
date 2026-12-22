import { useState } from "react";
import { Building2, Edit, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCompanyCnpj, useCompanies, useCurrentCompanies, useDeleteCompany, useSaveCompany, type Company } from "@/hooks/use-companies";
import { useToast } from "@/hooks/use-toast";

const EMPTY = { legal_name: "", trade_name: "", cnpj: "", address: "", city: "", state: "" };

export function CompaniesPanel() {
  const { data: companies = [], isLoading, error } = useCompanies();
  const { data: current = {} } = useCurrentCompanies();
  const save = useSaveCompany();
  const remove = useDeleteCompany();
  const { toast } = useToast();
  const [form, setForm] = useState<Partial<Company> | null>(null);
  const set = (key: keyof Company, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const people = (id: string) => Object.values(current).filter((c) => c === id).length;

  const submit = async () => {
    if (!form) return;
    try {
      await save.mutateAsync(form);
      toast({ title: form.id ? "Empresa atualizada" : "Empresa cadastrada" });
      setForm(null);
    } catch (err: any) {
      toast({ title: "Não foi possível salvar", description: err?.message, variant: "destructive" });
    }
  };

  const handleRemove = async (c: Company) => {
    if (!window.confirm(`Excluir a empresa ${c.legal_name}?`)) return;
    try { await remove.mutateAsync(c.id); toast({ title: "Empresa excluída" }); }
    catch (err: any) { toast({ title: "Não foi possível excluir", description: err?.message, variant: "destructive" }); }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div>
          <CardTitle className="text-base flex items-center gap-2"><Building2 className="h-4 w-4 text-primary" /> Empresas (CNPJs)</CardTitle>
          <CardDescription>A razão social e o CNPJ da empresa de cada colaborador saem no cartão de ponto, no AFD e no eSocial. Para ligar as pessoas, abra a ficha em Colaboradores ou selecione várias e toque em "Definir empresa".</CardDescription>
        </div>
        <Button size="sm" className="gap-1 shrink-0" onClick={() => setForm({ ...EMPTY })}><Plus className="h-4 w-4" /> Nova empresa</Button>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader><TableRow><TableHead>Razão social</TableHead><TableHead>CNPJ</TableHead><TableHead>Colaboradores</TableHead><TableHead className="w-24">Ações</TableHead></TableRow></TableHeader>
          <TableBody>
            {companies.map((c) => (
              <TableRow key={c.id}>
                <TableCell><p className="font-medium">{c.legal_name}</p>{c.trade_name && <p className="text-xs text-muted-foreground">{c.trade_name}</p>}</TableCell>
                <TableCell className="whitespace-nowrap">{formatCompanyCnpj(c.cnpj)}</TableCell>
                <TableCell>{people(c.id)}</TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon" title="Editar" onClick={() => setForm(c)}><Edit className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="icon" title="Excluir" onClick={() => handleRemove(c)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {companies.length === 0 && (
              <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground py-8">
                {isLoading ? "Carregando..." : error ? "Não foi possível carregar as empresas" : "Nenhuma empresa cadastrada"}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>

      <Dialog open={!!form} onOpenChange={(open) => { if (!open) setForm(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{form?.id ? "Editar empresa" : "Nova empresa"}</DialogTitle></DialogHeader>
          {form && (
            <div className="grid grid-cols-6 gap-3">
              <div className="col-span-6"><Label htmlFor="company-legal">Razão social *</Label><Input id="company-legal" value={form.legal_name || ""} onChange={(e) => set("legal_name", e.target.value)} /></div>
              <div className="col-span-3"><Label htmlFor="company-cnpj">CNPJ *</Label><Input id="company-cnpj" value={formatCompanyCnpj(form.cnpj)} onChange={(e) => set("cnpj", e.target.value)} placeholder="00.000.000/0000-00" /></div>
              <div className="col-span-3"><Label htmlFor="company-trade">Nome fantasia</Label><Input id="company-trade" value={form.trade_name || ""} onChange={(e) => set("trade_name", e.target.value)} /></div>
              <div className="col-span-6"><Label htmlFor="company-address">Endereço</Label><Input id="company-address" value={form.address || ""} onChange={(e) => set("address", e.target.value)} /></div>
              <div className="col-span-5"><Label htmlFor="company-city">Cidade</Label><Input id="company-city" value={form.city || ""} onChange={(e) => set("city", e.target.value)} /></div>
              <div className="col-span-1"><Label htmlFor="company-state">UF</Label><Input id="company-state" maxLength={2} value={form.state || ""} onChange={(e) => set("state", e.target.value.toUpperCase())} /></div>
              <div className="col-span-6 flex justify-end gap-2">
                <Button variant="outline" onClick={() => setForm(null)}>Cancelar</Button>
                <Button onClick={submit} disabled={save.isPending || !form.legal_name?.trim() || !form.cnpj}>Salvar</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
