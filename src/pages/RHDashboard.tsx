import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { CompanySummary } from "@/components/rh/CompanySummary";
import { Cake } from "lucide-react";
import { MainLayout } from "@/components/layout/MainLayout";
import { useRhDashboard, useEmployees, useCreateVacation, useCreateMedicalCertificate, useValidateMedicalCertificate, useUpdateMedicalCertificate, useMedicalCertificateHistory, useMedicalCertificates, useVacations, useFacialAlerts } from "@/hooks/use-rh";
import { api } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { useUpload } from "@/hooks/use-upload";
import { useInboundDocumentsRH } from "@/hooks/use-promotor";
import { InboundDocReviewDialog, useProcessInboundDocument, isInboundDone } from "@/components/rh/InboundDocReviewDialog";
import { InboundDocList, usePendingInboundDocs } from "@/components/rh/InboundDocsBell";
import { resolveMediaUrl } from "@/lib/media";
import {
  LayoutDashboard, AlertTriangle, Clock, UserX, Palmtree, FileText,
  Plus, CheckCircle, XCircle, Pencil, Stethoscope, CalendarDays, Users, Timer,
  ShieldAlert, FileCheck, Upload, Loader2, FileUp, Paperclip, Sparkles, Search, ShieldCheck, ShieldX, ShieldQuestion, ScanFace
} from "lucide-react";
import { OvertimeRequestsPanel, useOvertimePendingCount } from "@/components/rh/OvertimeRequestsPanel";
import { format } from "date-fns";

const safeDate = (v: any): Date | null => {
  if (!v) return null;
  const raw = String(v).trim();
  // Datas SQL DATE são calendários, não instantes UTC. Fixar ao meio-dia
  // local evita que o navegador recue um dia em fusos negativos.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? new Date(`${raw}T12:00:00`)
    : new Date(typeof v === 'string' && !v.includes('T') ? `${raw}T12:00:00` : v);
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

const safeFormat = (v: any, fmt: string, fallback = "—"): string => {
  const d = safeDate(v);
  return d ? format(d, fmt) : fallback;
};

const DOW_PT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
function formatWorkSchedule(v: any): string {
  if (!v) return "—";
  let s = v;
  if (typeof s === "string") {
    const t = s.trim();
    if (!t.startsWith("{") && !t.startsWith("[")) return t;
    try { s = JSON.parse(t); } catch { return t; }
  }
  if (!s || typeof s !== "object") return String(v);
  const dowIdx = new Date().getDay();
  const dow = DOW_PT[dowIdx];
  const dc = s.dayConfig?.[dow] || s.dayConfig?.[String(dowIdx)] || s.dayConfig?.[String(dowIdx === 0 ? 7 : dowIdx)] || null;
  const entry = dc?.entry || dc?.start || s.entry || s.start || "—";
  const exit = dc?.exit || dc?.end || s.exit || s.end || "—";
  if (entry === "—" && exit === "—") return "—";
  return `${entry} - ${exit}`;
}

const VACATION_STATUS_LABEL: Record<string, string> = {
  agendada: "Agendada", em_andamento: "Em andamento", concluida: "Concluída", cancelada: "Cancelada",
};

const VACATION_EMPTY = {
  employee_id: "", vacation_type: "completa", start_date: "", end_date: "",
  days_total: 30, days_taken: 0, abono_pecuniario: false, abono_days: 0,
  acquisition_start: "", acquisition_end: "", notes: "",
};

const CERT_EMPTY = {
  employee_id: "", doctor_name: "", doctor_crm: "", cid_code: "",
  healthcare_unit: "", absence_start: "", absence_end: "", absence_days: 0,
  absence_hours: "", is_partial: false, document_url: "", notes: "",
  id: "", employee_name: "", validated: false, // preenchidos ao corrigir um atestado já lançado
  inbound_id: "", // documento enviado pelo colaborador que deu origem ao atestado
};

export default function RHDashboard() {
  const [vacDialog, setVacDialog] = useState(false);
  const [certDialog, setCertDialog] = useState(false);
  const [certValidateDialog, setCertValidateDialog] = useState<any>(null);
  const [vacForm, setVacForm] = useState<any>({ ...VACATION_EMPTY });
  const [certForm, setCertForm] = useState<any>({ ...CERT_EMPTY });
  const [activeTab, setActiveTab] = useState("dashboard");
  const [empSearchVac, setEmpSearchVac] = useState("");
  const [empSearchCert, setEmpSearchCert] = useState("");
  const [certFilterEmp, setCertFilterEmp] = useState("all");
  const [certFilterStart, setCertFilterStart] = useState("");
  const [certFilterEnd, setCertFilterEnd] = useState("");
  const [certFilterStatus, setCertFilterStatus] = useState("all");
  const [dragOver, setDragOver] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [crmValidation, setCrmValidation] = useState<any>(null);
  const [isValidatingCrm, setIsValidatingCrm] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();
  const { uploadFile, isUploading, progress } = useUpload();

  const { data: dashboard, isLoading } = useRhDashboard();
  const { data: employees = [] } = useEmployees({ status: "ativo" });
  const { data: allCerts = [] } = useMedicalCertificates({});
  const { data: allVacations = [] } = useVacations({});
  const createVacation = useCreateVacation();
  const createCert = useCreateMedicalCertificate();
  const validateCert = useValidateMedicalCertificate();
  const updateCert = useUpdateMedicalCertificate();
  const { data: certHistory = [] } = useMedicalCertificateHistory(certValidateDialog?.id);
  const { data: inboundDocs = [], isFetched: inboundFetched } = useInboundDocumentsRH();
  const pendingDocs = usePendingInboundDocs();
  // Quem enviou já marcou "Atestado": vai direto para os atestados pendentes.
  const pendingCertDocs = pendingDocs.filter((d: any) => d.category === "atestado");
  const otherPendingDocs = pendingDocs.filter((d: any) => d.category !== "atestado");
  const [reviewDoc, setReviewDoc] = useState<any>(null);
  const processInbound = useProcessInboundDocument();
  const [searchParams, setSearchParams] = useSearchParams();
  const [savingCert, setSavingCert] = useState(false);
  const { data: facialAlerts = [] } = useFacialAlerts();

  const filteredEmpVac = useMemo(() => {
    if (!empSearchVac) return employees;
    const s = empSearchVac.toLowerCase();
    return employees.filter((e: any) => e.full_name?.toLowerCase().includes(s));
  }, [employees, empSearchVac]);

  const filteredEmpCert = useMemo(() => {
    if (!empSearchCert) return employees;
    const s = empSearchCert.toLowerCase();
    return employees.filter((e: any) => e.full_name?.toLowerCase().includes(s));
  }, [employees, empSearchCert]);

  // Docs sent by the selected employee (for cert dialog)
  const employeeInboundDocs = useMemo(() => {
    if (!certForm.employee_id) return [];
    return inboundDocs.filter((d: any) => d.employee_id === certForm.employee_id);
  }, [inboundDocs, certForm.employee_id]);

  // Atestados filtrados por colaborador, período (sobrepõe o período do
  // atestado) e status de validação
  const filteredCerts = useMemo(() => {
    return (allCerts as any[]).filter((c: any) => {
      if (certFilterEmp !== "all" && c.employee_id !== certFilterEmp) return false;
      if (certFilterStatus === "validado" && !c.validated) return false;
      if (certFilterStatus === "reprovado" && (c.validated || !c.rejection_reason)) return false;
      if (certFilterStatus === "pendente" && (c.validated || c.rejection_reason)) return false;
      const s = String(c.absence_start || "").slice(0, 10);
      const e = String(c.absence_end || "").slice(0, 10);
      if (certFilterStart && e < certFilterStart) return false;
      if (certFilterEnd && s > certFilterEnd) return false;
      return true;
    });
  }, [allCerts, certFilterEmp, certFilterStart, certFilterEnd, certFilterStatus]);

  const analyzeWithAI = useCallback(async (docUrl: string) => {
    setIsAnalyzing(true);
    try {
      const result = await api<any>('/api/rh/analyze-certificate', { method: 'POST', body: { document_url: docUrl } });
      if (result?.data) {
        setCertForm((p: any) => ({
          ...p,
          doctor_name: result.data.doctor_name || p.doctor_name,
          doctor_crm: result.data.doctor_crm || p.doctor_crm,
          cid_code: result.data.cid_code || p.cid_code,
          healthcare_unit: result.data.healthcare_unit || p.healthcare_unit,
          absence_start: result.data.absence_start || p.absence_start,
          absence_end: result.data.absence_end || p.absence_end,
          absence_days: result.data.absence_days || p.absence_days,
          absence_hours: result.data.absence_hours || p.absence_hours,
          is_partial: result.data.is_partial ?? p.is_partial,
          notes: result.data.notes || p.notes,
        }));
        toast({ title: "✨ Dados extraídos com IA!", description: "Verifique os campos preenchidos automaticamente." });
        // Auto-validate CRM if extracted
        if (result.data.doctor_crm) {
          const crmParts = result.data.doctor_crm.match(/(\d+)\/?(\w{2})?/);
          if (crmParts) {
            validateCrmNumber(crmParts[1], crmParts[2] || '');
          }
        }
      }
    } catch (err: any) {
      toast({ title: "Não foi possível analisar", description: err.message || "Tente uma imagem mais nítida", variant: "destructive" });
    } finally {
      setIsAnalyzing(false);
    }
  }, [toast]);

  const handleFileDrop = useCallback(async (file: File) => {
    try {
      const url = await uploadFile(file);
      if (url) {
        setCertForm((p: any) => ({ ...p, document_url: url }));
        // Na correção, a leitura automática trocaria o que o RH já conferiu.
        if (!certForm.id) analyzeWithAI(url);
      }
    } catch (err: any) {
      toast({ title: "Erro no upload", description: err.message, variant: "destructive" });
    }
  }, [uploadFile, toast, analyzeWithAI, certForm.id]);

  const handleFileInput = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFileDrop(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [handleFileDrop]);

  const validateCrmNumber = useCallback(async (crm: string, uf: string) => {
    if (!crm) return;
    setIsValidatingCrm(true);
    setCrmValidation(null);
    try {
      const result = await api<any>('/api/rh/validate-crm', { method: 'POST', body: { crm, uf: uf || 'SP' } });
      setCrmValidation(result);
      if (result.valid === true && result.doctor_name) {
        setCertForm((p: any) => ({ ...p, doctor_name: result.doctor_name || p.doctor_name }));
      }
    } catch {
      setCrmValidation({ valid: null, message: 'Erro na consulta' });
    } finally {
      setIsValidatingCrm(false);
    }
  }, []);

  const handleSelectInboundDoc = useCallback((docUrl: string, docId: string) => {
    setCertForm((p: any) => ({ ...p, document_url: docUrl, inbound_id: docId }));
    if (!certForm.id) analyzeWithAI(docUrl);
  }, [analyzeWithAI, certForm.id]);

  // Veio de Documentos > Recebidos: abre o lançamento com a pessoa e o arquivo.
  const inboundParam = searchParams.get("documento");
  useEffect(() => {
    if (!inboundParam || !inboundFetched) return;
    setSearchParams({}, { replace: true });
    // Um documento recém-chegado pode estar só na lista de pendentes.
    const doc = [...(inboundDocs as any[]), ...pendingDocs].find((d) => d.id === inboundParam);
    if (!doc || isInboundDone(doc.status)) {
      toast({ title: doc ? "Este documento já foi tratado" : "Documento não encontrado", variant: "destructive" });
      return;
    }
    setActiveTab("certificates");
    setCrmValidation(null);
    setCertForm({ ...CERT_EMPTY, employee_id: doc.employee_id, document_url: doc.file_url || "", notes: doc.observation || "", inbound_id: doc.id });
    setCertDialog(true);
    if (doc.file_url) analyzeWithAI(doc.file_url);
  }, [inboundParam, inboundFetched, inboundDocs, pendingDocs, setSearchParams, analyzeWithAI, toast]);

  // O mesmo atestado pode ter sido enviado mais de uma vez.
  const overlappingCert = (allCerts as any[]).find((c) => certForm.employee_id && c.id !== certForm.id && c.employee_id === certForm.employee_id
    && !c.rejection_reason && certForm.absence_start && certForm.absence_end
    && String(c.absence_start).slice(0, 10) <= certForm.absence_end && String(c.absence_end).slice(0, 10) >= certForm.absence_start);

  const overtimePendingCount = useOvertimePendingCount();
  const navigate = useNavigate();
  const summary = dashboard?.summary || {};
  const lateArrivals = dashboard?.late_arrivals || [];
  const absencesToday = dashboard?.absences_today || [];
  const vacExpiring = dashboard?.vacations_expiring || [];
  const pendingCerts = dashboard?.pending_certificates || [];
  const activeVacations = dashboard?.active_vacations || [];

  // ===== BIRTHDAY CALCULATIONS =====
  const birthdays = useMemo(() => {
    if (!employees.length) return { today: [], week: [], month: [] };
    const now = new Date();
    const todayM = now.getMonth();
    const todayD = now.getDate();
    const todayDow = now.getDay(); // 0=Sun
    // Week range: Mon-Sun of current week
    const mondayOffset = todayDow === 0 ? -6 : 1 - todayDow;
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() + mondayOffset);
    weekStart.setHours(0, 0, 0, 0);
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    weekEnd.setHours(23, 59, 59, 999);

    const today: any[] = [];
    const week: any[] = [];
    const month: any[] = [];

    employees.forEach((e: any) => {
      if (!e.birth_date) return;
      const bd = safeDate(e.birth_date);
      if (!bd) return;
      const bMonth = bd.getMonth();
      const bDay = bd.getDate();
      const bThisYear = new Date(now.getFullYear(), bMonth, bDay);
      const isToday = bMonth === todayM && bDay === todayD;
      const isThisWeek = bThisYear >= weekStart && bThisYear <= weekEnd;
      const isThisMonth = bMonth === todayM;
      const age = now.getFullYear() - bd.getFullYear();
      const entry = { ...e, birthday_date: safeFormat(e.birth_date, "dd/MM"), age };
      if (isToday) today.push(entry);
      if (isThisWeek && !isToday) week.push(entry);
      if (isThisMonth && !isToday && !isThisWeek) month.push(entry);
    });

    return { today, week, month };
  }, [employees]);

  const setVacField = (k: string, v: any) => setVacForm((p: any) => {
    const next = { ...p, [k]: v };
    if (k === "days_total" || k === "days_taken") {
      next.days_remaining = (parseInt(next.days_total) || 30) - (parseInt(next.days_taken) || 0);
    }
    return next;
  });
  const setCertField = (k: string, v: any) => setCertForm((p: any) => {
    const next = { ...p, [k]: v };
    if ((k === "absence_start" || k === "absence_end") && next.absence_start && next.absence_end) {
      const start = safeDate(next.absence_start);
      const end = safeDate(next.absence_end);
      if (start && end) {
        const d = Math.ceil((end.getTime() - start.getTime()) / 86400000) + 1;
        next.absence_days = Math.max(1, d);
      }
    }
    return next;
  });

  const handleSaveVacation = async () => {
    if (!vacForm.employee_id || !vacForm.start_date || !vacForm.end_date) {
      toast({ title: "Preencha colaborador e datas", variant: "destructive" }); return;
    }
    if (vacForm.end_date < vacForm.start_date) {
      toast({ title: "A data de fim não pode ser anterior à de início", variant: "destructive" }); return;
    }
    try {
      await createVacation.mutateAsync(vacForm);
      toast({ title: "Férias registradas!" });
      setVacDialog(false);
      setVacForm({ ...VACATION_EMPTY });
    } catch (err: any) { toast({ title: "Erro ao registrar férias", description: err?.message, variant: "destructive" }); }
  };

  const handleSaveCert = async (approve: boolean) => {
    if (!certForm.employee_id || !certForm.absence_start || !certForm.absence_end) {
      toast({ title: "Preencha colaborador e datas", variant: "destructive" }); return;
    }
    if (certForm.absence_end < certForm.absence_start) {
      toast({ title: "O fim do afastamento é antes do início", variant: "destructive" }); return;
    }
    const { inbound_id, id: _id, employee_name: _name, validated: _validated, ...payload } = certForm;
    setSavingCert(true);
    try {
      let cert: any;
      try { cert = await createCert.mutateAsync(payload); }
      catch { toast({ title: "Erro ao registrar atestado", variant: "destructive" }); return; }
      // Daqui em diante o atestado existe: fechar evita registrar de novo.
      setCertDialog(false);
      setCertForm({ ...CERT_EMPTY });
      let approved = false;
      if (approve) {
        try { await validateCert.mutateAsync({ id: cert.id, validated: true, rejection_reason: null }); approved = true; } catch { /* avisado abaixo */ }
      }
      let docOk = true;
      if (inbound_id) {
        try { await processInbound.mutateAsync({ id: inbound_id, status: "aprovado" }); } catch { docOk = false; }
      }
      toast({
        title: approved ? "Atestado registrado e ponto abonado!" : "Atestado registrado!",
        description: [
          !approved && "Falta aprovar: abra o atestado na lista e toque em Aprovar para abonar o ponto.",
          !docOk && "O documento recebido continua como pendente: arquive em Documentos > Recebidos.",
        ].filter(Boolean).join(" ") || undefined,
        variant: approve && !approved ? "destructive" : undefined,
      });
    } finally { setSavingCert(false); }
  };

  const openCertEdit = (c: any) => {
    const text = (v: any) => (v == null ? "" : String(v));
    setCertValidateDialog(null);
    setCrmValidation(null);
    setEmpSearchCert("");
    setCertForm({
      ...CERT_EMPTY, id: c.id, employee_id: c.employee_id, employee_name: c.employee_name || c.full_name || "", validated: !!c.validated,
      doctor_name: text(c.doctor_name), doctor_crm: text(c.doctor_crm), cid_code: text(c.cid_code), healthcare_unit: text(c.healthcare_unit),
      absence_start: text(c.absence_start).slice(0, 10), absence_end: text(c.absence_end).slice(0, 10), absence_days: c.absence_days || 0,
      absence_hours: text(c.absence_hours), is_partial: !!c.is_partial, document_url: text(c.document_url), notes: text(c.notes),
    });
    setCertDialog(true);
  };

  const handleUpdateCert = async () => {
    if (!certForm.employee_id || !certForm.absence_start || !certForm.absence_end) {
      toast({ title: "Preencha colaborador e datas", variant: "destructive" }); return;
    }
    if (certForm.absence_end < certForm.absence_start) {
      toast({ title: "O fim do afastamento é antes do início", variant: "destructive" }); return;
    }
    const { inbound_id, employee_name: _name, validated, ...payload } = certForm;
    setSavingCert(true);
    try {
      const saved = await updateCert.mutateAsync(payload);
      setCertDialog(false);
      setCertForm({ ...CERT_EMPTY });
      let docOk = true;
      if (inbound_id) {
        try { await processInbound.mutateAsync({ id: inbound_id, status: "aprovado" }); } catch { docOk = false; }
      }
      toast({
        title: saved?.changed ? "Atestado corrigido!" : "Nada foi alterado",
        description: [
          saved?.changed && validated && "O cartão de ponto já considera a correção.",
          !docOk && "O documento recebido continua como pendente: arquive em Documentos > Recebidos.",
        ].filter(Boolean).join(" ") || undefined,
      });
    } catch (err: any) {
      toast({ title: "Não foi possível corrigir o atestado", description: err?.message, variant: "destructive", duration: 12000 });
    } finally { setSavingCert(false); }
  };

  const handleValidateCert = async (approved: boolean) => {
    if (!certValidateDialog) return;
    try {
      await validateCert.mutateAsync({ id: certValidateDialog.id, validated: approved, rejection_reason: approved ? null : "Reprovado pelo RH" });
      toast({ title: approved ? "Atestado validado!" : "Atestado reprovado" });
      setCertValidateDialog(null);
    } catch { toast({ title: "Erro", variant: "destructive" }); }
  };

  return (
    <MainLayout>
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <LayoutDashboard className="h-6 w-6 text-primary" /> Dashboard RH
            </h1>
            <p className="text-sm text-muted-foreground">Visão geral de pessoas, ponto, férias e documentos</p>
          </div>
          <div className="flex gap-2">
            <Button onClick={() => { setVacForm({ ...VACATION_EMPTY }); setVacDialog(true); }} className="gap-2" variant="outline">
              <Palmtree className="h-4 w-4" /> Lançar Férias
            </Button>
            <Button onClick={() => { setCertForm({ ...CERT_EMPTY }); setCrmValidation(null); setIsAnalyzing(false); setCertDialog(true); }} className="gap-2">
              <Stethoscope className="h-4 w-4" /> Registrar Atestado
            </Button>
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3">
          {[
            { label: "Ativos", value: summary.total_active || 0, icon: Users, color: "text-green-600" },
            { label: "Em Férias", value: summary.on_vacation || 0, icon: Palmtree, color: "text-blue-600" },
            { label: "Afastados", value: summary.on_leave || 0, icon: ShieldAlert, color: "text-yellow-600" },
            { label: "Atrasados Hoje", value: lateArrivals.length, icon: Clock, color: "text-orange-600" },
            { label: "Ausentes Hoje", value: absencesToday.length, icon: UserX, color: "text-red-600" },
            { label: "HE Pendentes", value: overtimePendingCount, icon: ShieldAlert, color: "text-purple-600" },
            { label: "Docs Recebidos", value: pendingDocs.length, icon: FileText, color: "text-blue-600" },
          ].map(s => (
            <Card key={s.label}>
              <CardContent className="p-4 flex items-center gap-3">
                <s.icon className={`h-8 w-8 ${s.color} opacity-70`} />
                <div>
                  <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
                  <p className="text-xs text-muted-foreground">{s.label}</p>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        <CompanySummary onOpen={(id, status) => navigate(`/rh/colaboradores?empresa=${id}&status=${status}`)} />

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList>
            <TabsTrigger value="dashboard">Alertas</TabsTrigger>
            <TabsTrigger value="overtime" className="gap-1">
              HE {overtimePendingCount > 0 && <Badge variant="destructive" className="text-[10px] px-1.5 py-0 h-4 min-w-4">{overtimePendingCount}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="vacations">Férias</TabsTrigger>
            <TabsTrigger value="certificates" className="gap-1">
              Atestados {pendingCertDocs.length > 0 && <Badge variant="destructive" className="text-[10px] px-1.5 py-0 h-4 min-w-4">{pendingCertDocs.length}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="documents">Documentos</TabsTrigger>
          </TabsList>

          {/* OVERTIME TAB */}
          <TabsContent value="overtime" className="space-y-4 mt-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-purple-600" /> Solicitações de Hora Extra
                </CardTitle>
              </CardHeader>
              <CardContent>
                <OvertimeRequestsPanel statusFilter="all" />
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="dashboard" className="space-y-4 mt-4">
            <div className="grid md:grid-cols-2 gap-4">
              {/* Late Arrivals */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Clock className="h-4 w-4 text-orange-500" /> Entradas Atrasadas Hoje
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {lateArrivals.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-4 text-center">Nenhum atraso registrado</p>
                  ) : (
                    <div className="space-y-2 max-h-48 overflow-y-auto">
                      {lateArrivals.map((r: any) => (
                        <div key={r.id} className="flex items-center justify-between p-2 rounded bg-orange-50 dark:bg-orange-950/20">
                          <div>
                            <p className="text-sm font-medium">{r.full_name}</p>
                            <p className="text-xs text-muted-foreground">Jornada: {formatWorkSchedule(r.work_schedule)}</p>
                          </div>
                          <Badge variant="outline" className="text-orange-600 border-orange-300">{r.entry1}</Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Absences Today */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <UserX className="h-4 w-4 text-red-500" /> Ausentes Hoje
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {absencesToday.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-4 text-center">Todos presentes</p>
                  ) : (
                    <div className="space-y-2 max-h-48 overflow-y-auto">
                      {absencesToday.map((e: any) => (
                        <div key={e.id} className="flex items-center justify-between p-2 rounded bg-red-50 dark:bg-red-950/20">
                          <div>
                            <p className="text-sm font-medium">{e.full_name}</p>
                            <p className="text-xs text-muted-foreground">{e.position || "—"} • {e.department_name || "Sem depto"}</p>
                          </div>
                          <Badge variant="destructive" className="text-xs">Ausente</Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Vacations Expiring */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-yellow-500" /> Férias a Vencer (30 dias)
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {vacExpiring.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-4 text-center">Nenhuma férias próxima ao vencimento</p>
                  ) : (
                    <div className="space-y-2 max-h-48 overflow-y-auto">
                      {vacExpiring.map((e: any) => (
                        <div key={e.id} className="flex items-center justify-between p-2 rounded bg-yellow-50 dark:bg-yellow-950/20">
                          <div>
                            <p className="text-sm font-medium">{e.full_name}</p>
                            <p className="text-xs text-muted-foreground">Admissão: {safeFormat(e.admission_date, "dd/MM/yyyy")}</p>
                          </div>
                          <Badge variant="outline" className="text-yellow-600 border-yellow-300">Vencendo</Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Documentos enviados pelos colaboradores */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <FileText className="h-4 w-4 text-blue-600" /> Outros Documentos Recebidos
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {otherPendingDocs.length === 0
                    ? <p className="text-sm text-muted-foreground py-4 text-center">Nenhum documento aguardando</p>
                    : <div className="max-h-48 overflow-y-auto"><InboundDocList docs={otherPendingDocs} onSelect={setReviewDoc} /></div>}
                </CardContent>
              </Card>

              {/* Pending Certificates */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <FileCheck className="h-4 w-4 text-blue-500" /> Atestados Pendentes de Validação
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {pendingCertDocs.length > 0 && (
                    <div className="mb-2 max-h-48 overflow-y-auto"><InboundDocList docs={pendingCertDocs} onSelect={setReviewDoc} /></div>
                  )}
                  {pendingCerts.length === 0 && pendingCertDocs.length > 0 ? null : pendingCerts.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-4 text-center">Nenhum atestado pendente</p>
                  ) : (
                    <div className="space-y-2 max-h-48 overflow-y-auto">
                      {pendingCerts.map((c: any) => (
                        <div key={c.id} className="flex items-center justify-between p-2 rounded bg-blue-50 dark:bg-blue-950/20 cursor-pointer hover:bg-blue-100 dark:hover:bg-blue-950/40"
                          onClick={() => setCertValidateDialog(c)}>
                          <div>
                            <p className="text-sm font-medium">{c.full_name}</p>
                            <p className="text-xs text-muted-foreground">CID: {c.cid_code || "N/I"} • Dr. {c.doctor_name || "N/I"}</p>
                            <p className="text-xs text-muted-foreground">{c.absence_start} a {c.absence_end} ({c.absence_days} dias)</p>
                          </div>
                          <Badge variant="outline" className="text-blue-600 border-blue-300">Validar</Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Facial Alerts */}
            {facialAlerts.length > 0 && (
              <Card className="border-amber-500/50 bg-amber-500/5">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2 text-amber-700">
                    <ScanFace className="h-4 w-4" /> Colaboradores com Facial Desativada
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {facialAlerts.map((a: any) => (
                      <div key={a.id} className="flex items-center justify-between p-2 rounded bg-white dark:bg-background border border-amber-200">
                        <div>
                          <p className="text-sm font-medium">{a.full_name}</p>
                          <p className="text-[10px] text-muted-foreground">{a.position || "—"} • Desativado em {safeFormat(a.updated_at, "dd/MM")}</p>
                        </div>
                        <Badge variant="outline" className="text-amber-600 border-amber-300 bg-amber-50">Manual</Badge>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Active Vacations */}
            {activeVacations.length > 0 && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Palmtree className="h-4 w-4 text-green-500" /> Férias Ativas / Agendadas
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Colaborador</TableHead>
                        <TableHead>Tipo</TableHead>
                        <TableHead>Início</TableHead>
                        <TableHead>Fim</TableHead>
                        <TableHead>Dias</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {activeVacations.map((v: any) => (
                        <TableRow key={v.id}>
                          <TableCell className="font-medium">{v.full_name}</TableCell>
                          <TableCell><Badge variant="outline">{v.vacation_type === 'parcial' ? 'Parcial' : 'Completa'}</Badge></TableCell>
                          <TableCell>{safeFormat(v.start_date, "dd/MM/yyyy")}</TableCell>
                          <TableCell>{safeFormat(v.end_date, "dd/MM/yyyy")}</TableCell>
                          <TableCell>{v.days_total}</TableCell>
                          <TableCell>
                            <Badge className={v.status === 'em_andamento' ? "bg-green-500/10 text-green-700" : "bg-blue-500/10 text-blue-700"}>
                              {v.status === 'em_andamento' ? 'Em andamento' : 'Agendada'}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )}
            {/* Birthdays */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Cake className="h-4 w-4 text-pink-500" /> Aniversariantes
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {/* Today */}
                {birthdays.today.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold text-pink-600 mb-1">🎂 Hoje</p>
                    <div className="space-y-1">
                      {birthdays.today.map((e: any) => (
                        <div key={e.id} className="flex items-center justify-between p-2 rounded bg-pink-50 dark:bg-pink-950/20">
                          <div>
                            <p className="text-sm font-medium">{e.full_name}</p>
                            <p className="text-xs text-muted-foreground">{e.position || "—"}</p>
                          </div>
                          <Badge className="bg-pink-500/10 text-pink-700 border-pink-200">{e.age} anos</Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {/* This week */}
                {birthdays.week.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold text-purple-600 mb-1">📅 Esta semana</p>
                    <div className="space-y-1">
                      {birthdays.week.map((e: any) => (
                        <div key={e.id} className="flex items-center justify-between p-2 rounded bg-purple-50 dark:bg-purple-950/20">
                          <div>
                            <p className="text-sm font-medium">{e.full_name}</p>
                            <p className="text-xs text-muted-foreground">{e.birthday_date} • {e.position || "—"}</p>
                          </div>
                          <Badge variant="outline" className="text-purple-600 border-purple-300">{e.age} anos</Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {/* This month */}
                {birthdays.month.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold text-blue-600 mb-1">📆 Este mês</p>
                    <div className="space-y-1">
                      {birthdays.month.map((e: any) => (
                        <div key={e.id} className="flex items-center justify-between p-2 rounded bg-blue-50 dark:bg-blue-950/20">
                          <div>
                            <p className="text-sm font-medium">{e.full_name}</p>
                            <p className="text-xs text-muted-foreground">{e.birthday_date} • {e.position || "—"}</p>
                          </div>
                          <Badge variant="outline" className="text-blue-600 border-blue-300">{e.age} anos</Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {birthdays.today.length === 0 && birthdays.week.length === 0 && birthdays.month.length === 0 && (
                  <p className="text-sm text-muted-foreground py-4 text-center">Nenhum aniversariante neste mês</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* VACATIONS TAB */}
          <TabsContent value="vacations" className="space-y-4 mt-4">
            <div className="flex justify-end">
              <Button onClick={() => { setVacForm({ ...VACATION_EMPTY }); setVacDialog(true); }} className="gap-2">
                <Plus className="h-4 w-4" /> Lançar Férias
              </Button>
            </div>
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Colaborador</TableHead>
                      <TableHead>Tipo</TableHead>
                      <TableHead>Início</TableHead>
                      <TableHead>Fim</TableHead>
                      <TableHead>Dias</TableHead>
                      <TableHead className="hidden md:table-cell">Abono</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {allVacations.length === 0 ? (
                      <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">Nenhuma férias registrada</TableCell></TableRow>
                    ) : allVacations.map((v: any) => (
                      <TableRow key={v.id}>
                        <TableCell className="font-medium">{v.employee_name}</TableCell>
                        <TableCell><Badge variant="outline">{v.vacation_type === 'parcial' ? 'Parcial' : 'Completa'}</Badge></TableCell>
                        <TableCell>{safeFormat(v.start_date, "dd/MM/yyyy")}</TableCell>
                        <TableCell>{safeFormat(v.end_date, "dd/MM/yyyy")}</TableCell>
                        <TableCell>{v.days_total}</TableCell>
                        <TableCell className="hidden md:table-cell">{v.abono_pecuniario ? `${v.abono_days}d` : "Não"}</TableCell>
                        <TableCell>
                          <Badge className={
                            v.status === 'concluida' ? "bg-green-500/10 text-green-700" :
                            v.status === 'em_andamento' ? "bg-blue-500/10 text-blue-700" :
                            v.status === 'cancelada' ? "bg-red-500/10 text-red-700" :
                            "bg-yellow-500/10 text-yellow-700"
                          }>{VACATION_STATUS_LABEL[v.status] || v.status}</Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* CERTIFICATES TAB */}
          <TabsContent value="certificates" className="space-y-4 mt-4">
            {pendingCertDocs.length > 0 && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Stethoscope className="h-4 w-4 text-blue-600" /> Enviados pelos colaboradores, aguardando aceite
                  </CardTitle>
                </CardHeader>
                <CardContent><div className="max-h-64 overflow-y-auto"><InboundDocList docs={pendingCertDocs} onSelect={setReviewDoc} /></div></CardContent>
              </Card>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-44 flex-1">
                <Label>Colaborador</Label>
                <Select value={certFilterEmp} onValueChange={setCertFilterEmp}>
                  <SelectTrigger><SelectValue placeholder="Todos" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos</SelectItem>
                    {employees.map((e: any) => (
                      <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>De</Label>
                <Input type="date" value={certFilterStart} onChange={e => setCertFilterStart(e.target.value)} />
              </div>
              <div>
                <Label>Até</Label>
                <Input type="date" value={certFilterEnd} onChange={e => setCertFilterEnd(e.target.value)} />
              </div>
              <div className="min-w-32">
                <Label>Status</Label>
                <Select value={certFilterStatus} onValueChange={setCertFilterStatus}>
                  <SelectTrigger><SelectValue placeholder="Todos" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos</SelectItem>
                    <SelectItem value="pendente">Pendente</SelectItem>
                    <SelectItem value="validado">Validado</SelectItem>
                    <SelectItem value="reprovado">Reprovado</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {(certFilterEmp !== "all" || certFilterStart || certFilterEnd || certFilterStatus !== "all") && (
                <Button variant="ghost" onClick={() => { setCertFilterEmp("all"); setCertFilterStart(""); setCertFilterEnd(""); setCertFilterStatus("all"); }}>
                  Limpar
                </Button>
              )}
              <div className="ml-auto">
                <Button onClick={() => { setCertForm({ ...CERT_EMPTY }); setCertDialog(true); }} className="gap-2">
                  <Plus className="h-4 w-4" /> Registrar Atestado
                </Button>
              </div>
            </div>
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Colaborador</TableHead>
                      <TableHead>CID</TableHead>
                      <TableHead>Médico</TableHead>
                      <TableHead className="hidden md:table-cell">CRM</TableHead>
                      <TableHead className="hidden md:table-cell">Local</TableHead>
                      <TableHead>Período</TableHead>
                      <TableHead>Dias</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredCerts.length === 0 ? (
                      <TableRow><TableCell colSpan={8} className="text-center py-8 text-muted-foreground">Nenhum atestado encontrado</TableCell></TableRow>
                    ) : filteredCerts.map((c: any) => (
                      <TableRow key={c.id} className="cursor-pointer hover:bg-muted/50" onClick={() => setCertValidateDialog(c)}>
                        <TableCell className="font-medium">{c.employee_name}</TableCell>
                        <TableCell><Badge variant="outline">{c.cid_code || "N/I"}</Badge></TableCell>
                        <TableCell>{c.doctor_name || "N/I"}</TableCell>
                        <TableCell className="hidden md:table-cell">{c.doctor_crm || "N/I"}</TableCell>
                        <TableCell className="hidden md:table-cell">{c.healthcare_unit || "N/I"}</TableCell>
                        <TableCell className="text-xs">
                          {safeFormat(c.absence_start, "dd/MM/yyyy", "")} - {safeFormat(c.absence_end, "dd/MM/yyyy", "")}
                        </TableCell>
                        <TableCell>{c.absence_days || "—"}</TableCell>
                        <TableCell>
                          {c.validated ? (
                            <Badge className="bg-green-500/10 text-green-700">Validado</Badge>
                          ) : c.rejection_reason ? (
                            <Badge variant="destructive">Reprovado</Badge>
                          ) : (
                            <Badge className="bg-yellow-500/10 text-yellow-700">Pendente</Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* DOCUMENTS TAB */}
          <TabsContent value="documents" className="space-y-4 mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-sm flex items-center gap-2">
                  <FileText className="h-4 w-4" /> Central de Documentos
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground text-center py-8">
                  A central de documentos permite receber e validar documentos dos colaboradores.<br />
                  Use a aba "Atestados" para registrar atestados médicos com justificativa automática de ponto.
                </p>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      {/* VACATION DIALOG */}
      <Dialog open={vacDialog} onOpenChange={setVacDialog}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Lançar Férias</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Colaborador *</Label>
              <Select value={vacForm.employee_id} onValueChange={v => setVacField("employee_id", v)}>
                <SelectTrigger><SelectValue placeholder="Selecionar colaborador" /></SelectTrigger>
                <SelectContent>
                  <div className="p-2 sticky top-0 bg-popover">
                    <Input placeholder="Buscar colaborador..." value={empSearchVac} onChange={e => setEmpSearchVac(e.target.value)} className="h-8 text-sm" />
                  </div>
                  {filteredEmpVac.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
                  {filteredEmpVac.length === 0 && <p className="text-xs text-muted-foreground text-center py-2">Nenhum encontrado</p>}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Tipo de Férias</Label>
              <Select value={vacForm.vacation_type} onValueChange={v => setVacField("vacation_type", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="completa">Completa (30 dias)</SelectItem>
                  <SelectItem value="parcial">Parcial</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Data Início *</Label><Input type="date" value={vacForm.start_date} onChange={e => setVacField("start_date", e.target.value)} /></div>
              <div><Label>Data Fim *</Label><Input type="date" value={vacForm.end_date} onChange={e => setVacField("end_date", e.target.value)} /></div>
            </div>
            {vacForm.end_date && vacForm.end_date < format(new Date(), "yyyy-MM-dd") && (
              <p className="text-xs text-muted-foreground">Férias já encerradas: ficam só no histórico, e a situação atual do colaborador não muda.</p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Dias Totais</Label><Input type="number" value={vacForm.days_total} onChange={e => setVacField("days_total", parseInt(e.target.value) || 0)} /></div>
              <div><Label>Dias Já Gozados</Label><Input type="number" value={vacForm.days_taken} onChange={e => setVacField("days_taken", parseInt(e.target.value) || 0)} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Início Per. Aquisitivo</Label><Input type="date" value={vacForm.acquisition_start} onChange={e => setVacField("acquisition_start", e.target.value)} /></div>
              <div><Label>Fim Per. Aquisitivo</Label><Input type="date" value={vacForm.acquisition_end} onChange={e => setVacField("acquisition_end", e.target.value)} /></div>
            </div>
            <div className="flex items-center gap-3 p-3 bg-muted rounded-lg">
              <Switch checked={vacForm.abono_pecuniario} onCheckedChange={v => setVacField("abono_pecuniario", v)} />
              <Label>Abono Pecuniário (vender dias)</Label>
              {vacForm.abono_pecuniario && (
                <Input type="number" className="w-20" value={vacForm.abono_days} onChange={e => setVacField("abono_days", parseInt(e.target.value) || 0)} placeholder="Dias" />
              )}
            </div>
            <div><Label>Observações</Label><Textarea value={vacForm.notes} onChange={e => setVacField("notes", e.target.value)} rows={2} /></div>
          </div>
          <div className="flex justify-end gap-2 mt-4">
            <Button variant="outline" onClick={() => setVacDialog(false)}>Cancelar</Button>
            <Button onClick={handleSaveVacation} disabled={createVacation.isPending}>
              {createVacation.isPending ? "Salvando..." : "Salvar"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <InboundDocReviewDialog doc={reviewDoc} onClose={() => setReviewDoc(null)} />

      {/* MEDICAL CERTIFICATE DIALOG */}
      <Dialog open={certDialog} onOpenChange={setCertDialog}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{certForm.id ? "Corrigir Atestado" : "Registrar Atestado Médico"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Colaborador *</Label>
              <Select value={certForm.employee_id} onValueChange={v => setCertField("employee_id", v)}>
                <SelectTrigger><SelectValue placeholder="Selecionar colaborador" /></SelectTrigger>
                <SelectContent>
                  <div className="p-2 sticky top-0 bg-popover">
                    <Input placeholder="Buscar colaborador..." value={empSearchCert} onChange={e => setEmpSearchCert(e.target.value)} className="h-8 text-sm" />
                  </div>
                  {/* Colaborador desligado não vem na lista de ativos */}
                  {certForm.id && certForm.employee_name && !employees.some((e: any) => e.id === certForm.employee_id) && (
                    <SelectItem value={certForm.employee_id}>{certForm.employee_name}</SelectItem>
                  )}
                  {filteredEmpCert.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
                  {filteredEmpCert.length === 0 && <p className="text-xs text-muted-foreground text-center py-2">Nenhum encontrado</p>}
                </SelectContent>
              </Select>
            </div>
            {isAnalyzing && (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-primary/5 border border-primary/20">
                <Sparkles className="h-4 w-4 text-primary animate-pulse" />
                <span className="text-sm text-primary font-medium">IA analisando atestado...</span>
                <Loader2 className="h-4 w-4 animate-spin text-primary ml-auto" />
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Nome do Médico</Label><Input value={certForm.doctor_name} onChange={e => setCertField("doctor_name", e.target.value)} /></div>
              <div>
                <Label>CRM</Label>
                <div className="flex gap-1">
                  <Input value={certForm.doctor_crm} onChange={e => { setCertField("doctor_crm", e.target.value); setCrmValidation(null); }} className="flex-1" />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="shrink-0"
                    disabled={!certForm.doctor_crm || isValidatingCrm}
                    onClick={() => {
                      const parts = certForm.doctor_crm.match(/(\d+)\/?(\w{2})?/);
                      if (parts) validateCrmNumber(parts[1], parts[2] || '');
                    }}
                    title="Verificar CRM"
                  >
                    {isValidatingCrm ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                  </Button>
                </div>
                {crmValidation && (
                  <div className={`mt-1 flex items-center gap-1 text-xs ${crmValidation.valid === true ? 'text-green-600' : crmValidation.valid === false ? 'text-red-600' : 'text-yellow-600'}`}>
                    {crmValidation.valid === true ? <ShieldCheck className="h-3 w-3" /> : crmValidation.valid === false ? <ShieldX className="h-3 w-3" /> : <ShieldQuestion className="h-3 w-3" />}
                    <span>{crmValidation.valid === true ? `Ativo — ${crmValidation.doctor_name}` : crmValidation.valid === false ? 'CRM não encontrado/inativo' : crmValidation.message}</span>
                  </div>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>CID</Label><Input value={certForm.cid_code} onChange={e => setCertField("cid_code", e.target.value)} placeholder="Ex: J11" /></div>
              <div><Label>Unidade / Local</Label><Input value={certForm.healthcare_unit} onChange={e => setCertField("healthcare_unit", e.target.value)} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Início Afastamento *</Label><Input type="date" value={certForm.absence_start} onChange={e => setCertField("absence_start", e.target.value)} /></div>
              <div><Label>Fim Afastamento *</Label><Input type="date" value={certForm.absence_end} onChange={e => setCertField("absence_end", e.target.value)} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Dias de Afastamento</Label><Input type="number" value={certForm.absence_days} onChange={e => setCertField("absence_days", parseInt(e.target.value) || 0)} /></div>
              <div><Label>Horários (parcial)</Label><Input value={certForm.absence_hours} onChange={e => setCertField("absence_hours", e.target.value)} placeholder="Ex: 13:00-17:00" /></div>
            </div>
            <div className="flex items-center gap-3">
              <Switch checked={certForm.is_partial} onCheckedChange={v => setCertField("is_partial", v)} />
              <Label>Atestado Parcial (horas)</Label>
            </div>

            {/* FILE UPLOAD - Drag & Drop + Select from employee docs */}
            <div>
              <Label>Documento do Atestado</Label>
              <input ref={fileInputRef} type="file" accept="image/*,.pdf,.doc,.docx" className="hidden" onChange={handleFileInput} />

              {certForm.document_url ? (
                <div className="mt-1 flex items-center gap-2 p-3 border rounded-lg bg-muted/30">
                  <FileText className="h-5 w-5 text-primary shrink-0" />
                  <span className="text-sm truncate flex-1">{certForm.document_url.split('/').pop()}</span>
                  <Button variant="ghost" size="sm" onClick={() => setCertForm((p: any) => ({ ...p, document_url: "", inbound_id: "" }))} className="text-muted-foreground hover:text-destructive h-7 px-2">
                    <XCircle className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <div
                  className={`mt-1 border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors ${dragOver ? 'border-primary bg-primary/5' : 'border-muted-foreground/25 hover:border-primary/50'}`}
                  onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={e => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files[0]; if (f) handleFileDrop(f); }}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {isUploading ? (
                    <div className="flex flex-col items-center gap-2">
                      <Loader2 className="h-8 w-8 animate-spin text-primary" />
                      <p className="text-sm text-muted-foreground">Enviando... {progress}%</p>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-2">
                      <Upload className="h-8 w-8 text-muted-foreground/50" />
                      <p className="text-sm text-muted-foreground">Arraste o arquivo aqui ou <span className="text-primary font-medium">clique para selecionar</span></p>
                      <p className="text-xs text-muted-foreground">PDF, imagens ou documentos</p>
                    </div>
                  )}
                </div>
              )}

              {/* Select from employee's inbound documents */}
              {certForm.employee_id && employeeInboundDocs.length > 0 && !certForm.document_url && (
                <div className="mt-2">
                  <p className="text-xs font-medium text-muted-foreground mb-1 flex items-center gap-1"><Paperclip className="h-3 w-3" /> Documentos enviados pelo colaborador:</p>
                  <div className="space-y-1 max-h-32 overflow-y-auto">
                    {employeeInboundDocs.map((doc: any) => (
                      <button
                        key={doc.id}
                        type="button"
                        className="w-full flex items-center gap-2 p-2 rounded-md border text-left text-sm hover:bg-muted/50 transition-colors"
                        onClick={() => doc.file_url && handleSelectInboundDoc(doc.file_url, isInboundDone(doc.status) ? "" : doc.id)}
                      >
                        <FileUp className="h-4 w-4 text-primary shrink-0" />
                        <span className="truncate flex-1">{doc.title || doc.category}</span>
                        <span className="text-xs text-muted-foreground shrink-0">{safeFormat(doc.created_at, 'dd/MM')}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div><Label>Observações</Label><Textarea value={certForm.notes} onChange={e => setCertField("notes", e.target.value)} rows={2} /></div>
            <div className="p-3 bg-blue-50 dark:bg-blue-950/20 rounded-lg text-xs text-blue-700 dark:text-blue-300">
              {certForm.id ? (
                <>{certForm.validated
                  ? "O atestado continua validado e o cartão de ponto é recalculado com a correção: os dias retirados deixam de ser abonados e os incluídos passam a ser."
                  : "O atestado continua pendente até ser aprovado."} O que mudou, quem mudou e quando ficam registrados no histórico.</>
              ) : (
                <><strong>"Registrar e abonar"</strong> já libera o ponto. <strong>"Só registrar"</strong> deixa o atestado pendente, para aprovar depois na lista. Se a pessoa bateu ponto no dia, as horas trabalhadas continuam valendo e o restante da jornada é abonado.</>
              )}
            </div>
          </div>
          {overlappingCert && (
            <div className="mt-3 flex items-start gap-2 p-3 rounded-lg border border-yellow-500/40 bg-yellow-500/10 text-xs">
              <AlertTriangle className="h-4 w-4 shrink-0 text-yellow-600" />
              <span>Já existe um atestado desta pessoa de {safeFormat(overlappingCert.absence_start, "dd/MM/yyyy")} a {safeFormat(overlappingCert.absence_end, "dd/MM/yyyy")}. Confira se não é o mesmo.</span>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2 mt-4">
            <Button variant="ghost" onClick={() => setCertDialog(false)}>Cancelar</Button>
            {certForm.id ? (
              <Button onClick={handleUpdateCert} disabled={savingCert || isUploading}>{savingCert ? "Salvando..." : "Salvar correção"}</Button>
            ) : (
              <>
                <Button variant="outline" onClick={() => handleSaveCert(false)} disabled={savingCert || isAnalyzing}>Só registrar</Button>
                <Button onClick={() => handleSaveCert(true)} disabled={savingCert || isAnalyzing}>
                  {savingCert ? "Salvando..." : "Registrar e abonar"}
                </Button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* CERTIFICATE DETAILS / VALIDATE DIALOG */}
      <Dialog open={!!certValidateDialog} onOpenChange={() => setCertValidateDialog(null)}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Detalhes do Atestado</DialogTitle></DialogHeader>
          {certValidateDialog && (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                {certValidateDialog.validated ? (
                  <Badge className="bg-green-500/10 text-green-700">Validado</Badge>
                ) : certValidateDialog.rejection_reason ? (
                  <Badge variant="destructive">Reprovado</Badge>
                ) : (
                  <Badge className="bg-yellow-500/10 text-yellow-700">Pendente</Badge>
                )}
                {certValidateDialog.is_partial && (
                  <Badge variant="outline">Parcial{certValidateDialog.absence_hours ? ` • ${certValidateDialog.absence_hours}` : ""}</Badge>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div><strong>Colaborador:</strong> {certValidateDialog.full_name || certValidateDialog.employee_name}</div>
                <div><strong>CID:</strong> {certValidateDialog.cid_code || "N/I"}</div>
                <div><strong>Médico:</strong> {certValidateDialog.doctor_name || "N/I"}</div>
                <div><strong>CRM:</strong> {certValidateDialog.doctor_crm || "N/I"}</div>
                <div><strong>Local:</strong> {certValidateDialog.healthcare_unit || "N/I"}</div>
                <div><strong>Dias:</strong> {certValidateDialog.absence_days || "N/I"}</div>
                <div className="col-span-2">
                  <strong>Período no ponto:</strong>{" "}
                  {safeFormat(certValidateDialog.absence_start, "dd/MM/yyyy", "")} a {safeFormat(certValidateDialog.absence_end, "dd/MM/yyyy", "")}
                </div>
                {certValidateDialog.absence_hours && (
                  <div><strong>Horário parcial:</strong> {certValidateDialog.absence_hours}</div>
                )}
                {certValidateDialog.rejection_reason && (
                  <div className="col-span-2"><strong>Motivo da reprovação:</strong> {certValidateDialog.rejection_reason}</div>
                )}
                {certValidateDialog.notes && (
                  <div className="col-span-2"><strong>Observações:</strong> {certValidateDialog.notes}</div>
                )}
                {certValidateDialog.validated_at && (
                  <div className="col-span-2 text-xs text-muted-foreground">
                    Validado em {safeFormat(certValidateDialog.validated_at, "dd/MM/yyyy HH:mm", "")}
                  </div>
                )}
              </div>
              {certValidateDialog.document_url && (
                <a href={resolveMediaUrl(certValidateDialog.document_url) || certValidateDialog.document_url} target="_blank" rel="noreferrer" className="text-sm text-primary underline">Ver documento</a>
              )}
              {certHistory.length > 0 && (
                <div className="rounded-lg border p-3">
                  <p className="text-xs font-semibold mb-2">Correções</p>
                  <div className="space-y-2 max-h-40 overflow-y-auto">
                    {certHistory.map((h: any) => (
                      <div key={h.id} className="text-xs">
                        <p><strong>{h.field_name}:</strong> {h.field_name === "Documento" ? "arquivo trocado" : `de ${h.old_value || "vazio"} para ${h.new_value || "vazio"}`}</p>
                        <p className="text-muted-foreground">{h.changed_by_name || "Usuário"}, {safeFormat(h.changed_at, "dd/MM/yyyy HH:mm", "")}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {(certValidateDialog.validated || !certValidateDialog.rejection_reason) && (
                <div className="flex flex-wrap justify-end gap-2 mt-4">
                  <Button variant="outline" onClick={() => openCertEdit(certValidateDialog)}>
                    <Pencil className="h-4 w-4 mr-1" /> Editar
                  </Button>
                  {!certValidateDialog.validated && (
                    <>
                      <Button variant="destructive" onClick={() => handleValidateCert(false)} disabled={validateCert.isPending}>
                        <XCircle className="h-4 w-4 mr-1" /> Reprovar
                      </Button>
                      <Button onClick={() => handleValidateCert(true)} disabled={validateCert.isPending}>
                        <CheckCircle className="h-4 w-4 mr-1" /> Aprovar
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </MainLayout>
  );
}