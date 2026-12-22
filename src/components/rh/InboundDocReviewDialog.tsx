import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { CheckCircle, ExternalLink, Stethoscope, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api";
import { resolveMediaUrl } from "@/lib/media";

export const INBOUND_STATUS: Record<string, { label: string; className: string }> = {
  recebido: { label: "Aguardando análise", className: "bg-yellow-500/10 text-yellow-700" },
  lido: { label: "Lido", className: "bg-blue-500/10 text-blue-700" },
  em_analise: { label: "Em análise", className: "bg-blue-500/10 text-blue-700" },
  aprovado: { label: "Aceito", className: "bg-green-500/10 text-green-700" },
  recusado: { label: "Recusado", className: "bg-red-500/10 text-red-700" },
  concluido: { label: "Arquivado", className: "bg-muted text-muted-foreground" },
};

/** Mesmos tipos que o colaborador escolhe no app ("geral" é o envio do supervisor). */
export const INBOUND_TYPES: Record<string, string> = {
  atestado: "Atestado Médico", comprovante: "Comprovante", documento_pessoal: "Documento Pessoal", recibo: "Recibo",
  relatorio: "Relatório", solicitacao: "Solicitação", outro: "Outro", geral: "Geral",
};

export const isInboundDone = (status?: string) => ["aprovado", "recusado", "concluido"].includes(status || "");

// Fica aqui, e não em use-promotor.ts: aquele arquivo faz parte do app do
// promotor, e mexer nele geraria aviso de atualização sem necessidade.
export function useProcessInboundDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; status: "aprovado" | "recusado" | "concluido"; process_notes?: string }) =>
      api<any>(`/api/promotor/rh/inbound-documents/${id}`, { method: "PUT", body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["rh-inbound-docs"] }),
  });
}

function useChangeInboundType() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, category }: { id: string; category: string }) =>
      api<any>(`/api/promotor/rh/inbound-documents/${id}/category`, { method: "PUT", body: { category } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["rh-inbound-docs"] }),
  });
}

export function InboundDocReviewDialog({ doc, onClose }: { doc: any | null; onClose: () => void }) {
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState("");
  // Tipo corrigido pelo RH nesta janela; o documento recebido ainda traz o antigo.
  const [newType, setNewType] = useState<string | null>(null);
  const process = useProcessInboundDocument();
  const changeType = useChangeInboundType();
  const navigate = useNavigate();
  const { toast } = useToast();
  // O lançamento fica no Dashboard RH, que tem permissão própria.
  const { pagePermissions } = useAuth();
  const canRegister = !pagePermissions || pagePermissions.rh_dashboard === true;

  const type: string = newType ?? doc?.category ?? "";

  const close = () => { setRefusing(false); setReason(""); setNewType(null); onClose(); };

  const handleType = async (category: string) => {
    if (!doc || category === type) return;
    try {
      await changeType.mutateAsync({ id: doc.id, category });
      setNewType(category);
      toast({
        title: `Tipo alterado para ${INBOUND_TYPES[category]}`,
        description: category === "atestado" ? "O documento foi para os atestados pendentes." : undefined,
      });
    } catch (err: any) {
      toast({ title: "Não foi possível trocar o tipo", description: err?.message, variant: "destructive" });
    }
  };

  const finish = async (status: "aprovado" | "recusado" | "concluido", message: string) => {
    if (!doc) return;
    try {
      await process.mutateAsync({ id: doc.id, status, process_notes: status === "recusado" ? reason.trim() : undefined });
      toast({ title: message });
      close();
    } catch (err: any) {
      toast({ title: "Não foi possível salvar", description: err?.message, variant: "destructive" });
    }
  };

  const url = resolveMediaUrl(doc?.file_url);
  const isImage = !!url && /\.(png|jpe?g|webp|gif|avif|bmp)([?#].*)?$/i.test(url);
  const isCertificate = type === "atestado";
  const done = isInboundDone(doc?.status);

  return (
    <Dialog open={!!doc} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{done ? "Documento recebido" : isCertificate ? "Atestado aguardando aceite" : "Analisar documento"}</DialogTitle></DialogHeader>
        {doc && (
          <div className="space-y-4">
            <div className="text-sm space-y-1">
              <p><strong>Colaborador:</strong> {doc.employee_name}</p>
              <p><strong>Documento:</strong> {doc.title || doc.category}</p>
              {doc.observation && <p className="whitespace-pre-wrap"><strong>Observação:</strong> {doc.observation}</p>}
              {doc.process_notes && <p className="whitespace-pre-wrap"><strong>Motivo da recusa:</strong> {doc.process_notes}</p>}
            </div>

            <div>
              <Label>Tipo do documento</Label>
              {done ? <p className="text-sm">{INBOUND_TYPES[type] || type}</p> : (
                <Select value={type} onValueChange={handleType} disabled={changeType.isPending || process.isPending}>
                  <SelectTrigger aria-label="Tipo do documento"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(INBOUND_TYPES).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
            </div>

            {isImage && (
              <a href={url!} target="_blank" rel="noreferrer" className="block">
                <img src={url!} alt="Documento enviado" className="w-full max-h-80 object-contain rounded border bg-muted/30" />
              </a>
            )}
            {url ? (
              <Button variant="outline" className="w-full gap-2" asChild>
                <a href={url} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4" /> Abrir arquivo</a>
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">O colaborador não anexou arquivo.</p>
            )}

            {!done && !refusing && (
              <div className="space-y-2">
                {isCertificate && (
                  <>
                    <Button className="w-full gap-2" disabled={!canRegister || changeType.isPending}
                      onClick={() => { const id = doc.id; close(); navigate(`/rh/dashboard?documento=${id}`); }}>
                      <Stethoscope className="h-4 w-4" /> Aceitar atestado
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      {canRegister
                        ? 'Confira as datas na próxima tela e toque em "Registrar e abonar" para liberar o ponto.'
                        : "Seu perfil não tem acesso ao Dashboard RH, onde o atestado é lançado."}
                    </p>
                  </>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="outline" className="gap-2 text-destructive" onClick={() => setRefusing(true)} disabled={process.isPending}>
                    <XCircle className="h-4 w-4" /> Recusar
                  </Button>
                  {isCertificate ? (
                    <Button variant="outline" onClick={() => finish("concluido", "Documento arquivado")} disabled={process.isPending}
                      title="Use quando o mesmo atestado chegou mais de uma vez">
                      Arquivar repetido
                    </Button>
                  ) : (
                    <Button className="gap-2" onClick={() => finish("aprovado", "Documento aceito")} disabled={process.isPending}>
                      <CheckCircle className="h-4 w-4" /> Aceitar
                    </Button>
                  )}
                </div>
              </div>
            )}

            {!done && refusing && (
              <div className="space-y-2">
                <Label htmlFor="inbound-reason">Motivo da recusa (o colaborador vai ver)</Label>
                <Textarea id="inbound-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex: foto ilegível, envie novamente" />
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setRefusing(false)}>Voltar</Button>
                  <Button variant="destructive" disabled={!reason.trim() || process.isPending} onClick={() => finish("recusado", "Documento recusado")}>Confirmar recusa</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
