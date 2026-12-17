import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { useCartaoPonto, usePeriodClose } from "@/hooks/use-rh";

const br = (date: string) => date.split("-").reverse().join("/");

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employeeId: string;
  employeeName: string;
  terminationDate?: string | null;
  initialStart: string;
  initialEnd: string;
  /** Recebe o período fechado, para a ficha mostrar exatamente o que foi fechado. */
  onClosed: (start: string, end: string) => void;
}

/** Fecha o ponto de um colaborador entre duas datas, mostrando antes o que entra na conta. */
export function PeriodCloseDialog({ open, onOpenChange, employeeId, employeeName, terminationDate, initialStart, initialEnd, onClosed }: Props) {
  const { toast } = useToast();
  const closeMut = usePeriodClose();
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);

  useEffect(() => {
    if (!open) return;
    setStart(initialStart);
    setEnd(initialEnd);
  }, [open, initialStart, initialEnd]);

  const valid = !!start && !!end && start <= end;
  const { data, isFetching, error } = useCartaoPonto({
    employee_id: open && valid ? employeeId : undefined, start, end,
  });
  const preview = valid && !isFetching && !error ? data : undefined;

  const confirm = () => closeMut.mutate(
    { employee_id: employeeId, start, end, closed: true },
    {
      onSuccess: () => {
        toast({ title: `Ponto de ${employeeName} fechado`, description: `De ${br(start)} a ${br(end)}` });
        onOpenChange(false);
        onClosed(start, end);
      },
      onError: (e: any) => toast({ title: "Não foi possível fechar", description: e?.message, variant: "destructive" }),
    },
  );

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!closeMut.isPending) onOpenChange(value); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Fechar ponto por período</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <p className="text-sm font-medium">{employeeName}</p>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="period-close-start">Data inicial</Label>
              <Input id="period-close-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="period-close-end">Data final</Label>
              <Input id="period-close-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
            </div>
          </div>
          {terminationDate && <p className="text-xs text-muted-foreground">Desligado em {br(terminationDate)}. Os dias seguintes não contam como falta.</p>}
          <div className="rounded-md border p-3 text-sm">
            {!valid ? <p className="text-destructive">Informe as duas datas, com a inicial antes da final.</p>
              : error ? <p className="text-destructive">Não foi possível calcular o período.</p>
              : !preview ? <p className="text-muted-foreground">Calculando...</p>
              : (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
                  <dt className="text-muted-foreground">Dias trabalhados</dt><dd className="text-right font-medium">{preview.totals.daysWorked}</dd>
                  <dt className="text-muted-foreground">Dias úteis sem trabalho</dt><dd className="text-right font-medium">{preview.totals.daysAbsent}</dd>
                  <dt className="text-muted-foreground">Horas trabalhadas</dt><dd className="text-right font-medium">{preview.totals.worked}</dd>
                  <dt className="text-muted-foreground">Horas previstas</dt><dd className="text-right font-medium">{preview.totals.expected}</dd>
                  <dt className="text-muted-foreground">Débito</dt><dd className="text-right font-medium">{preview.totals.debit}</dd>
                </dl>
              )}
          </div>
          <p className="text-xs text-muted-foreground">Só esses dias entram na conta e ficam bloqueados para correção na ficha. Dá para reabrir depois.</p>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={closeMut.isPending}>Cancelar</Button>
          <Button onClick={confirm} disabled={!preview || closeMut.isPending}>{closeMut.isPending ? "Fechando..." : "Fechar período"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
