import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { useOfflineSync } from "@/hooks/use-offline-sync";
import { api } from "@/lib/api";
import { recordLocalAction } from "@/lib/offline-actions";
import { applyActionsToHome, type LocalAction } from "@/lib/offline-overlay";
import { routeSlotKey } from "@/lib/route-slot";

const REASONS = ["Caminhão não descarregou", "Loja fechada", "Loja não liberou a entrada", "Outro motivo"];

const NO_REASON = "Só tirar do plano, sem motivo";

interface Props {
  route: any | null; onClose: () => void; onDone?: () => void;
  /** Loja do plano que ainda não tem rota: devolve o motivo (vazio se só desmarcou). */
  onSkip?: (reason: string, note: string | null) => Promise<void>;
}

/** Adia a rota inteira: a loja fica pendente até alguém voltar nela. */
export function PostponeRouteDialog({ route, onClose, onDone, onSkip }: Props) {
  const qc = useQueryClient();
  const { isOnline, queueApiCall } = useOfflineSync();
  const [reason, setReason] = useState(REASONS[0]);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const open = !!route;
  useEffect(() => { if (open) { setReason(REASONS[0]); setNote(""); } }, [open]);
  const needsNote = reason === "Outro motivo" && !note.trim();

  const save = async () => {
    if (!route || saving || needsNote) return;
    setSaving(true);
    if (onSkip) {
      try { await onSkip(reason === NO_REASON ? "" : reason, note.trim() || null); onClose(); }
      catch (e: any) { toast.error(e?.message || "Não foi possível mudar o plano"); }
      finally { setSaving(false); }
      return;
    }
    const url = `/api/merch/promotor/routes/${route.id}/postpone`;
    const body = { reason, note: note.trim() || null };
    const at = new Date().toISOString();
    const action: LocalAction = { type: "postponed", routeId: route.id, pdvId: route.pdv_id, slotKey: routeSlotKey(route), timestamp: at, payload: { reason } };
    try {
      let sent = false;
      if (isOnline) {
        try {
          await api(url, { method: "POST", body });
          sent = true;
        } catch (e: any) {
          // Recusa do servidor aparece na hora; só a queda de rede usa a fila.
          if (typeof e?.status === "number" && e.status < 500) throw e;
        }
      }
      if (sent) {
        qc.setQueryData(["promotor-home"], (old: any) => applyActionsToHome(old, [action]));
        qc.invalidateQueries({ queryKey: ["promotor-home"] });
        qc.invalidateQueries({ queryKey: ["promotor-my-pdvs"] });
        toast.success("Rota adiada");
      } else {
        await queueApiCall({
          url, method: "POST", body: { ...body, offline_at: at },
          headers: { Authorization: `Bearer ${localStorage.getItem("promotor_token") || localStorage.getItem("auth_token")}` },
        });
        await recordLocalAction(qc, action);
        toast.success("Rota adiada no aparelho. Será enviada quando houver internet.");
      }
      qc.setQueryData(["promotor-route", route.id], (old: any) => (old ? { ...old, status: "postponed" } : old));
      onClose();
      onDone?.();
    } catch (e: any) {
      toast.error(e?.message || "Não foi possível adiar a rota");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!route} onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{onSkip ? "Não vou fazer hoje" : "Adiar rota"}</DialogTitle>
          <DialogDescription>
            {onSkip ? `${route?.pdv_name}. A loja sai do plano de hoje e volta para "Meus PDVs".` : `${route?.pdv_name}. A loja continua pendente e pode ser retomada em "Meus PDVs".`}
          </DialogDescription>
        </DialogHeader>
        <RadioGroup value={reason} onValueChange={setReason} className="gap-1">
          {(onSkip ? [...REASONS, NO_REASON] : REASONS).map((r) => (
            <Label key={r} className="flex items-center gap-3 rounded-md border p-3 text-sm font-normal cursor-pointer">
              <RadioGroupItem value={r} /> {r}
            </Label>
          ))}
        </RadioGroup>
        {reason !== NO_REASON && <Textarea aria-label="Observação" placeholder={reason === "Outro motivo" ? "Conte o motivo" : "Observação (opcional)"} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button onClick={() => { void save(); }} disabled={saving || needsNote}>{saving ? "Salvando..." : onSkip ? "Confirmar" : "Confirmar adiamento"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
