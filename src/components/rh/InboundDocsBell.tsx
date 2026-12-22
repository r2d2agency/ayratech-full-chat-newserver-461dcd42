import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { FileText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api";
import { InboundDocReviewDialog, INBOUND_TYPES } from "./InboundDocReviewDialog";

/** Quem vê "RH > Documentos" no menu. Atestado é dado de saúde: os demais não recebem o aviso. */
export function useCanSeeInboundDocs() {
  const { user, modulesEnabled, pagePermissions } = useAuth();
  if (!user || user.brand_id || !modulesEnabled?.rh) return false;
  return pagePermissions ? pagePermissions.rh_documentos === true : true;
}

/** Documentos enviados pelos colaboradores que o RH ainda não analisou. */
export function usePendingInboundDocs() {
  const enabled = useCanSeeInboundDocs();
  const { data = [] } = useQuery({
    queryKey: ["rh-inbound-docs", "pending"],
    queryFn: () => api<any[]>("/api/promotor/rh/inbound-documents?status=recebido"),
    enabled,
    refetchInterval: 60000,
  });
  return enabled ? data : [];
}

export function InboundDocList({ docs, onSelect }: { docs: any[]; onSelect: (doc: any) => void }) {
  return (
    <div className="space-y-2">
      {docs.map((d) => (
        <button key={d.id} type="button" onClick={() => onSelect(d)}
          className="w-full flex items-center justify-between gap-2 p-2 rounded border text-left hover:bg-muted/50">
          <span className="min-w-0">
            <span className="block text-sm font-medium truncate">{d.employee_name}</span>
            <span className="block text-xs text-muted-foreground truncate">
              {INBOUND_TYPES[d.category] || d.category}{d.title && ` • ${d.title}`} • {format(new Date(d.created_at), "dd/MM HH:mm")}
            </span>
          </span>
          <Badge variant="outline" className="shrink-0">Analisar</Badge>
        </button>
      ))}
    </div>
  );
}

export function InboundDocsBell() {
  const docs = usePendingInboundDocs();
  const [open, setOpen] = useState(false);
  const [doc, setDoc] = useState<any>(null);
  const navigate = useNavigate();

  return (
    <>
      {docs.length > 0 && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" className="relative" title="Documentos recebidos" aria-label={`Documentos recebidos: ${docs.length}`}>
              <FileText className="h-5 w-5 text-blue-600" />
              <Badge variant="destructive" className="absolute -top-1 -right-1 text-[10px] px-1 py-0 h-4 min-w-4 flex items-center justify-center">
                {docs.length > 99 ? "99+" : docs.length}
              </Badge>
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-80 max-h-96 overflow-y-auto" align="end">
            <h4 className="text-sm font-semibold mb-2">Documentos recebidos</h4>
            <InboundDocList docs={docs.slice(0, 10)} onSelect={(d) => { setOpen(false); setDoc(d); }} />
            <Button variant="link" size="sm" className="w-full mt-1" onClick={() => { setOpen(false); navigate("/rh/documentos?aba=recebidos"); }}>
              Ver todos
            </Button>
          </PopoverContent>
        </Popover>
      )}
      <InboundDocReviewDialog doc={doc} onClose={() => setDoc(null)} />
    </>
  );
}
