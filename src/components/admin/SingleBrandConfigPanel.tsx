import { useEffect, useState } from "react";
import { Save, Store } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useBrands } from "@/hooks/use-merchandising";
import { useSaveSingleBrand, useSingleBrandConfig } from "@/hooks/use-portfolio";

/** Empresa que atende uma marca só: o promotor escolhe a loja do dia no app. */
export function SingleBrandConfigPanel() {
  const { data, isLoading } = useSingleBrandConfig();
  const { data: brands = [] } = useBrands();
  const save = useSaveSingleBrand();
  const [enabled, setEnabled] = useState(false);
  const [brandId, setBrandId] = useState("");

  useEffect(() => { if (data) { setEnabled(data.enabled); setBrandId(data.brand_id || ""); } }, [data]);

  const submit = async () => {
    try {
      await save.mutateAsync({ enabled, brand_id: brandId || null });
      toast.success("Configuração de marca única salva!");
    } catch (e: any) { toast.error(e?.message || "Erro ao salvar configuração"); }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2"><Store className="h-4 w-4 text-primary" /> Marca única e escolha de loja</CardTitle>
        <CardDescription>Para empresas com promotores próprios que atendem uma marca só. Agências com várias marcas devem deixar desligado.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
          <div className="space-y-1">
            <Label htmlFor="single-brand-enabled" className="text-sm font-medium">Promotor escolhe a loja do dia</Label>
            <p className="text-xs text-muted-foreground">
              {enabled
                ? "Ativado: o app mostra \"Meus PDVs\" e cria a rota no check-in. A carteira de cada promotor fica em Merchandising > Carteira de PDVs."
                : "Desativado: o promotor só atende rotas criadas pelo escritório, como hoje."}
            </p>
          </div>
          <Switch id="single-brand-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={isLoading} />
        </div>
        <div>
          <Label>Marca</Label>
          <Select value={brandId} onValueChange={setBrandId}>
            <SelectTrigger aria-label="Marca única"><SelectValue placeholder="Selecione a marca" /></SelectTrigger>
            <SelectContent>{brands.map((b: any) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="flex justify-end">
          <Button size="sm" className="gap-1" onClick={submit} disabled={isLoading || save.isPending || (enabled && !brandId)}><Save className="h-3 w-3" /> Salvar</Button>
        </div>
      </CardContent>
    </Card>
  );
}
