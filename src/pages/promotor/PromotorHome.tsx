import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { usePromotorHome, usePromotorPunch, usePromotorOvertimeRequest } from "@/hooks/use-promotor";
import { usePromotorPendingJustifications, usePromotorJustifyRoute } from "@/hooks/use-promotor-routes";
import { useOfflineSync } from "@/hooks/use-offline-sync";
import { CameraCapture } from "@/components/promotor/CameraCapture";
import { FaceVerifyDialog } from "@/components/facial-recognition/FaceVerifyDialog";
import { LocalImage } from "@/components/promotor/LocalImage";
import { PromotorLayout } from "./PromotorLayout";
import {
  Clock, FileText, Bell, MapPin, Wifi, WifiOff, Navigation, AlertTriangle, CheckCircle2,
  Loader2, ShieldAlert, Timer, ChevronRight, PlayCircle, Package, Store, ScanFace,
  Download, Check, QrCode, Camera, X, RefreshCw
} from "lucide-react";
import { format } from "date-fns";
import { formatCalendarDate } from '@/lib/date-utils';
import { ptBR } from "date-fns/locale";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { logger } from "@/lib/logger";
import { api } from "@/lib/api";
import { db } from "@/lib/offline-db";
import { useLiveQuery } from "dexie-react-hooks";
import { getPosition, getPositionNear } from "@/lib/get-position";
import { AppUpdateNotice } from "@/components/promotor/AppUpdateNotice";
import { recordLocalAction } from "@/lib/offline-actions";
import { applyActionsToRoute, saoPauloDate, type LocalAction } from "@/lib/offline-overlay";
import { preloadPromotorRoutes } from "@/lib/offline-preload";
import { MyPdvs, useMyPdvs } from "@/components/promotor/MyPdvs";
import { PostponeRouteDialog } from "@/components/promotor/PostponeRouteDialog";
import { buildChosenRoute, type ChosenRoute, type PdvRow } from "@/lib/my-pdvs";
import { newUuid } from "@/lib/new-uuid";
import { waitForUploadedPhoto } from "@/lib/uploaded-photo";
import { cn } from "@/lib/utils";
import { evaluatePunchGate, usePunchCheckinConfig } from "@/lib/punch-gate";
import { isTerminalCall } from "@/lib/offline-queue-rules";
import { SyncStatusIndicator } from "@/components/promotor/SyncStatusIndicator";
import { pickActiveRoute, routeSlotKey, routeHasCheckin, hasCheckoutForSlot, visitSlotKey, hhmmToMinutes, evaluateCheckinWindow, currentSaoPauloMinutes } from "@/lib/route-slot";
import { routeDisplayStatus } from "@/lib/route-status";


const STATUS_COLORS: Record<string, string> = {
  scheduled: 'bg-blue-500/20 text-blue-700',
  confirmed: 'bg-cyan-500/20 text-cyan-700',
  in_progress: 'bg-orange-500/20 text-orange-700',
  completed: 'bg-green-500/20 text-green-700',
  auto_closed: 'bg-amber-400/30 text-amber-800 dark:text-amber-300', not_done: 'bg-red-500/20 text-red-700',
  cancelled: 'bg-muted text-muted-foreground',
  awaiting_checkout: 'bg-yellow-500/20 text-yellow-700', postponed: 'bg-amber-400/30 text-amber-800 dark:text-amber-300',
};

const STATUS_LABELS: Record<string, string> = {
  scheduled: 'Agendada', confirmed: 'Confirmada', in_progress: 'Em Andamento',
  completed: 'Concluída', auto_closed: 'Finalizada pelo sistema', not_done: 'Não Realizada', cancelled: 'Cancelada',
  awaiting_checkout: 'Aguardando Checkout', postponed: 'Adiada',
};

function PendingJustificationsGate() {
  const { data: allPending = [], isLoading } = usePromotorPendingJustifications();
  // Rota feita offline e ainda na fila não precisa de justificativa.
  const queued = useLiveQuery(() => db.pending_api_calls.toArray().then(calls => calls.filter(c => !isTerminalCall(c)).map(c => c.url)));
  const pending = allPending.filter((r: any) => !(queued || []).some(url => url.includes(`/routes/${r.id}/`)));
  const justify = usePromotorJustifyRoute();
  const { toast } = useToast();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  // Sem internet não há como enviar a justificativa: não travar o app.
  if (isLoading || !queued || !pending.length || !navigator.onLine) return null;

  const submit = async (r: any) => {
    const reason = (reasons[r.id] || '').trim();
    if (reason.length < 5) {
      toast({ title: 'Motivo obrigatório', description: 'Descreva com pelo menos 5 caracteres.', variant: 'destructive' });
      return;
    }
    setSubmittingId(r.id);
    try {
      await justify.mutateAsync({ id: r.id, reason });
      toast({ title: 'Rota justificada', description: `${r.pdv_name} • ${r.brand_name}` });
    } catch (e: any) {
      toast({ title: 'Erro ao justificar', description: e?.message || 'Tente novamente', variant: 'destructive' });
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <Dialog open={true} onOpenChange={() => { /* blocking */ }}>
      <DialogContent
        className="max-w-lg max-h-[90vh] overflow-y-auto"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-600">
            <AlertTriangle className="h-5 w-5" />
            Rotas anteriores em aberto
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Você tem {pending.length} rota(s) de dias anteriores que não foram finalizadas.
            Justifique o motivo para poder iniciar novas rotas hoje.
          </p>
          {pending.map((r: any) => (
            <Card key={r.id} className={r.executed ? "border-amber-500/40 bg-amber-500/5" : "border-red-500/30 bg-red-500/5"}>
              <CardContent className="p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{r.pdv_name}</div>
                    <div className="text-xs text-muted-foreground">{r.brand_name}</div>
                  </div>
                  <Badge variant="destructive" className="text-[10px]">
                    {r.visit_date ? formatCalendarDate(r.visit_date, "dd/MM/yyyy") : ''}
                  </Badge>
                </div>
                {r.executed && (
                  <p className="text-xs text-amber-700 dark:text-amber-300">
                    Check-in feito, mas sem checkout. A loja ficará como realizada (finalizada pelo sistema).
                  </p>
                )}
                <Textarea
                  placeholder={r.executed ? "Por que não fez o checkout?" : "Motivo da não execução..."}
                  value={reasons[r.id] || ''}
                  onChange={(e) => setReasons(prev => ({ ...prev, [r.id]: e.target.value }))}
                  rows={2}
                  className="text-sm"
                />
                <Button
                  size="sm"
                  className="w-full"
                  onClick={() => submit(r)}
                  disabled={submittingId === r.id}
                >
                  {submittingId === r.id ? <Loader2 className="h-3 w-3 animate-spin mr-2" /> : null}
                  {r.executed ? 'Justificar e finalizar' : 'Justificar e fechar'}
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}


export default function PromotorHome() {
  const { data, isLoading } = usePromotorHome();
  const { data: punchCheckinConfig } = usePunchCheckinConfig();
  const punchGate = evaluatePunchGate(data, punchCheckinConfig);
  const punch = usePromotorPunch();
  // Uma batida por vez. Toques repetidos ou a biometria confirmando mais de
  // uma vez disparavam várias batidas iguais antes de a tela atualizar.
  const punchInFlightRef = useRef(false);
  const lastPunchRef = useRef<{ type: string; at: number } | null>(null);
  const overtimeReq = usePromotorOvertimeRequest();
  const { toast } = useToast();
  const navigate = useNavigate();
  const { isOnline, isSyncing, queueApiCall } = useOfflineSync();
  // checking = procurando sinal (GPS ligado mas sem leitura ainda, comum dentro de lojas);
  // off = aparelho informou posição indisponível; denied = permissão negada.
  const [gpsStatus, setGpsStatus] = useState<'checking' | 'active' | 'denied' | 'off'>('checking');
  const [gpsRetrying, setGpsRetrying] = useState(false);
  const [currentPos, setCurrentPos] = useState<{ lat: number; lng: number; accuracy: number } | null>(null);
  const [punchLoading, setPunchLoading] = useState(false);
  const [overtimeDialog, setOvertimeDialog] = useState(false);
  const [otForm, setOtForm] = useState({ reason: '', requested_start: '', requested_end: '' });
  const [showPdvCheckout, setShowPdvCheckout] = useState(false);
  const [pdvCheckoutPhoto, setPdvCheckoutPhoto] = useState('');
  const [pdvCheckoutNotes, setPdvCheckoutNotes] = useState('');
  const [pdvCheckoutLoading, setPdvCheckoutLoading] = useState(false);
  const [showPdvCheckin, setShowPdvCheckin] = useState(false);
  const [pdvCheckinPhoto, setPdvCheckinPhoto] = useState('');
  const [pdvCheckinLoading, setPdvCheckinLoading] = useState(false);
  const [actionPdv, setActionPdv] = useState<{ pdv_id: string; pdv_name: string; route_id?: string; slot_key?: string } | null>(null);
  const [showFaceVerify, setShowFaceVerify] = useState(false);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);
  const [isPreloading, setIsPreloading] = useState(false);
  const [preloadProgress, setPreloadProgress] = useState(0);
  const [punchGeoError, setPunchGeoError] = useState<{ title: string; message: string; details: any } | null>(null);
  const [pdvCheckinGeoError, setPdvCheckinGeoError] = useState<{ title: string; message: string; details: any } | null>(null);
  const pdvCheckinRunningRef = useRef(false);
  // Loja escolhida em "Meus PDVs" que ainda não virou rota (só vira no check-in).
  const chosenRef = useRef<ChosenRoute | null>(null);
  const [postponing, setPostponing] = useState<any | null>(null);
  const [openingPdv, setOpeningPdv] = useState<string | null>(null);
  const { data: myPdvs } = useMyPdvs();
  const queryClient = useQueryClient();

  // Fetch facial config for this promotor
  const promotorToken = localStorage.getItem('promotor_token');
  const { data: facialConfig, isLoading: isLoadingFacial } = useQuery({
    queryKey: ['promotor-facial-config'],
    queryFn: async () => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (promotorToken) headers['Authorization'] = `Bearer ${promotorToken}`;
      const url = `${(import.meta.env.VITE_API_URL || '').replace(/\/$/, '')}/api/promotor/facial-config`;
      const res = await fetch(url, { headers });
      if (!res.ok) return null;
      return res.json();
    },
    retry: false,
    staleTime: 300000,
  });

  const isFacialActive = !!(facialConfig?.enabled && 
    facialConfig?.use_for_attendance && 
    facialConfig?.has_enrollment);

  const isFacialBlockingApp = !!(facialConfig?.enabled && 
    facialConfig?.use_for_attendance && 
    !facialConfig?.has_enrollment &&
    facialConfig?.allow_manual_fallback === false);

  const employee = data?.employee;
  const todayPunches = data?.today_punches || [];
  const pendingDocs = data?.pending_docs_count || 0;
  const notifications = data?.notifications || [];
  const dailyAssignment = data?.daily_assignment;
  const availablePdvs = data?.available_pdvs || [];
  const scheduleStatus = data?.schedule_status;
  const employmentType = String(employee?.employment_type || 'clt').trim().toLowerCase();
  const isPunchEligible = !['pj', 'freelance', 'freelancer'].includes(employmentType);
  const todayRoutes = (data?.today_routes || []) as any[];
  // O backend pode continuar devolvendo a rota como in_progress enquanto a
  // fila offline não sincroniza. Usa today_routes (já corrigido com ações
  // locais em usePromotorHome) como fonte da verdade para a tela.
  const activeRoute = (() => {
    const serverActive = data?.active_route;
    if (!serverActive) return null;
    const local = todayRoutes.find((r: any) => r.id === serverActive.id);
    const merged = local ? { ...serverActive, ...local } : serverActive;
    // Dados salvos antes da correção podem trazer a rota aberta por um colega.
    return merged.executed_by_other ? pickActiveRoute(todayRoutes, data?.employee?.id) : merged;
  })();
  const nextRoute = data?.next_route
    || (!activeRoute && todayRoutes.find((r: any) => ['scheduled', 'confirmed'].includes(r.status))) || null;
  const hasRoutesToday = data?.has_routes_today || false;
  const completedRoutesCount = data?.completed_routes_count || 0;
  const pendingRoutesCount = data?.pending_routes_count || 0;
  const pdvVisits = data?.pdv_visits || [];

  // Bloqueio de horário ANTES da foto: o promotor não deve bater a foto e só
  // depois receber o aviso. Devolve `true` quando o check-in está bloqueado.
  const checkWindowBeforeCheckin = useCallback((route: any): boolean => {
    if (!route) return false;
    const evalResult = evaluateCheckinWindow(route, currentSaoPauloMinutes());
    if (evalResult.tooEarly && evalResult.message) {
      toast({
        title: '⏰ Fora do horário da rota',
        description: evalResult.message,
        variant: 'destructive',
        duration: 9000,
      });
      return true;
    }
    if (evalResult.late && evalResult.message) {
      toast({
        title: '⏰ Check-in fora do horário da rota',
        description: evalResult.message,
        duration: 9000,
      });
    }
    return false;
  }, [toast]);

  // Auto-preload data whenever we have routes and are online
  useEffect(() => {
    // Baixa hoje e amanhã em segundo plano; só busca o que está desatualizado.
    if (isOnline && data) void preloadPromotorRoutes(queryClient, todayRoutes).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnline, !!data, todayRoutes.length, queryClient]);

  // PDVs (por SLOT) onde todas as rotas daquele horário foram concluídas mas o
  // checkout da visita ainda não foi feito.
  //
  // Agrupa por PDV **e** horário: com rotas das 07:00 e das 13:00 no mesmo
  // PDV, cada horário é uma visita separada e cada uma tem seu próprio
  // checkout pendente.
  const pdvsNeedingCheckout = useMemo(() => {
    if (!todayRoutes.length) return [];
    const pdvMap: Record<string, { pdv_id: string; pdv_name: string; slot_key: string; route_id?: string; routes: any[] }> = {};
    todayRoutes.forEach((r: any) => {
      // Rota aberta por outra pessoa (apoio/titular): o checkout é dela.
      if (r.executed_by_other) return;
      const slot = routeSlotKey(r);
      const key = `${r.pdv_id}::${slot}`;
      if (!pdvMap[key]) pdvMap[key] = { pdv_id: r.pdv_id, pdv_name: r.pdv_name, slot_key: slot, routes: [] };
      pdvMap[key].routes.push(r);
    });
    return Object.values(pdvMap).filter(p => {
      const allCompleted = p.routes.length > 0 && p.routes.every((r: any) => r.status === 'completed');
      const hasCheckout = pdvVisits.some((v: any) => v.checkout_at && visitSlotKey(v) === p.slot_key && v.pdv_id === p.pdv_id);
      return allCompleted && !hasCheckout;
    }).map(p => ({ ...p, route_id: p.routes[0]?.id }));
  }, [todayRoutes, pdvVisits]);

  // Fire-and-forget: the promoter is already being refused, so a failure here
  // must not change what they see. It exists only to leave a trace for the RH.
  const reportBlockedAttempt = useCallback((payload: {
    lat: number; lng: number; accuracy?: number | null;
    pdv_id?: string | null; pdv_name?: string | null;
    mode?: string; distance_meters?: number | null; radius_meters?: number | null;
    action?: string;
  }) => {
    try {
      const token = localStorage.getItem('promoter_app_token');
      if (!token) return;
      const body = JSON.stringify({ ...payload, action: payload.action || 'checkin' });
      // keepalive lets the request outlive the error handler that follows.
      // sendBeacon is not an option here: it cannot carry the Authorization
      // header, so the route would answer 401 and the attempt would be lost.
      void fetch('/api/promoter-app/geo-attempt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body,
        keepalive: true,
      }).catch(() => {});
    } catch (_) { /* diagnostics only */ }
  }, []);

  // Posição que passou na validação da área ao tocar na rota: o check-in usa
  // a mesma, em vez de pedir outra leitura ao GPS (que podia cair fora).
  const validatedPosRef = useRef<{ pdvId: string; pos: GeolocationPosition; at: number } | null>(null);

  const preValidateGeoForPdv = useCallback(async (pdvId: string, pdvName: string | undefined, mode: 'pdv_checkin' | 'punch') => {
    const { validatePdvLocation, formatDistanceMeters } = await import('@/lib/geofence');
    const target: any = (mode === 'punch' ? (dailyAssignment || availablePdvs[0]) : null) || null;
    let pdv: any = null;
    if (target && (target.id === pdvId || !pdvId || mode === 'punch')) {
      pdv = target;
    }
    if (!pdv) {
      const found = [...todayRoutes, ...(chosenRef.current ? [chosenRef.current.summary] : [])].find((r: any) => r.pdv_id === pdvId) as any;
      if (found?.pdv_lat != null) {
        pdv = {
          id: found.pdv_id,
          name: found.pdv_name,
          latitude: found.pdv_lat,
          longitude: found.pdv_lng,
          radius_meters: found.pdv_radius,
          geofence_polygon: found.pdv_geofence_polygon,
        };
      }
    }
    if (!pdv) {
      const listPdv = availablePdvs.find((p: any) => p.id === pdvId);
      if (listPdv) pdv = listPdv;
    }

    const isInside = (lat: number, lng: number) => validatePdvLocation({
      userLat: lat, userLng: lng,
      pdvLat: pdv?.latitude, pdvLng: pdv?.longitude,
      radiusMeters: pdv?.radius_meters, polygon: pdv?.geofence_polygon || null,
    }).status !== 'outside';
    let userPos: { lat: number; lng: number; accuracy?: number } | null = null;
    if (mode === 'punch' && currentPos && isInside(currentPos.lat, currentPos.lng)) {
      userPos = currentPos;
    } else {
      try {
        // Leitura rápida sem internet costuma vir imprecisa e cair fora do
        // raio: se cair, o GPS é acompanhado mais um pouco antes de recusar.
        const p = await getPositionNear(
          (pp) => isInside(pp.coords.latitude, pp.coords.longitude),
          () => toast({ title: 'Confirmando sua localização', description: 'Aguarde alguns segundos enquanto o GPS melhora a precisão.', duration: 8000 }),
        );
        userPos = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy };
        if (mode === 'pdv_checkin') validatedPosRef.current = { pdvId, pos: p, at: Date.now() };
      } catch (e: any) {
        if (e?.code === 1) throw new Error('Permissão de GPS negada. Por favor, autorize a localização.');
        if (e?.code === 2) throw new Error('Posição indisponível. Verifique se o GPS está ativado.');
        if (e?.code === 3) throw new Error('Tempo limite do GPS esgotado. Tente novamente em local aberto.');
        throw new Error(e?.message || 'Não foi possível obter sua localização para validar a área permitida.');
      }
    }

    const preCheck = validatePdvLocation({
      userLat: userPos.lat, userLng: userPos.lng,
      pdvLat: pdv?.latitude, pdvLng: pdv?.longitude,
      radiusMeters: pdv?.radius_meters, polygon: pdv?.geofence_polygon || null,
    });

    if (preCheck.status === 'outside') {
      const isPolygon = preCheck.mode === 'polygon';
      const distFormatted = formatDistanceMeters(preCheck.distance);
      const placeType = pdv?.type === 'sede' ? 'na Sede cadastrada' : (pdv?.name ? `no PDV (${pdv.name})` : 'no PDV selecionado');
      const modeLabel = isPolygon
        ? 'polígono geográfico (perímetro)'
        : (pdv?.radius_meters != null ? `raio de ${Number(pdv.radius_meters)} m` : 'raio de alcance');
      const distText = distFormatted.label ? ` — você está a ${distFormatted.label}` : '';
      const actionLabel = mode === 'punch' ? 'para bater o ponto' : 'para fazer o check-in';
      const msg = `Você precisa estar ${placeType} dentro da área permitida ${actionLabel}.${distText}`;
      const hint = isPolygon
        ? 'Fora do perímetro (polígono geográfico) cadastrado. Aproxime-se do local.'
        : `Fora do raio de alcance (em metros) cadastrado. Verificação: ${modeLabel}. Aproxime-se do local para habilitar. Caso impossibilitado, envie justificativa.`;
      // Report the refusal before blocking. The check-in endpoint logs refused
      // attempts, but the browser stops this one long before that call, so
      // without this the tracking journal never sees the attempt at all.
      reportBlockedAttempt({
        lat: userPos.lat,
        lng: userPos.lng,
        accuracy: userPos.accuracy ?? null,
        pdv_id: pdv?.id || pdvId || null,
        pdv_name: pdv?.name || pdvName || null,
        mode: preCheck.mode,
        distance_meters: preCheck.distance,
        radius_meters: pdv?.radius_meters != null ? Number(pdv.radius_meters) : null,
        action: mode === 'punch' ? 'punch' : 'checkin',
      });
      const explicit: any = new Error(msg);
      explicit._geoPreBlocked = true;
      explicit.details = {
        place_name: pdv?.name || pdvName || null,
        place_type: pdv?.type || 'pdv',
        mode: preCheck.mode,
        distance_meters: preCheck.distance,
        radius_meters: pdv?.radius_meters != null ? Number(pdv.radius_meters) : null,
        hint,
      };
      throw explicit;
    }

    return userPos;
  }, [todayRoutes, availablePdvs, dailyAssignment, currentPos, reportBlockedAttempt, toast]);

  /** Valida horário e local e abre a foto do check-in de uma rota. */
  const openCheckin = async (r: any) => {
    if (checkWindowBeforeCheckin(r)) return;
    try {
      await preValidateGeoForPdv(r.pdv_id, r.pdv_name, 'pdv_checkin');
    } catch (e: any) {
      if (e?._geoPreBlocked) setPdvCheckinGeoError({ title: '📍 Fora da área permitida', message: e.message, details: e.details || {} });
      toast({ title: e?._geoPreBlocked ? '📍 Fora da área permitida' : 'Aviso de localização', description: e?.message || 'Não foi possível validar sua área permitida.', variant: 'destructive', duration: 9000 });
      return;
    }
    setActionPdv({ pdv_id: r.pdv_id, pdv_name: r.pdv_name, route_id: r.id, slot_key: routeSlotKey(r) });
    if (isFacialActive && facialConfig?.descriptor) setShowFaceVerify(true);
    else setShowPdvCheckin(true);
  };

  const choosePdv = async (row: PdvRow) => {
    // Já existe rota hoje nesta loja (criada pelo escritório ou aberta antes): é ela.
    if (row.route) {
      if (row.route.checkin_at || row.route.status === 'completed' || routeHasCheckin(row.route, pdvVisits, todayRoutes)) navigate(`/promotor/rota/${row.route.id}`);
      else await openCheckin(row.route);
      return;
    }
    if (!myPdvs) return;
    if (!row.pdv.product_ids.length) {
      toast({ title: 'Loja sem produtos', description: 'O mix desta loja ainda não foi cadastrado. Fale com o supervisor.', variant: 'destructive' });
      return;
    }
    chosenRef.current = buildChosenRoute(myPdvs, row.pdv, saoPauloDate(), employee?.id || null, newUuid);
    await openCheckin(chosenRef.current.summary);
  };

  // PDV Check-in handler
  const handlePdvCheckin = useCallback(async (pdvId: string, photoOverride?: string, preferredRouteId?: string) => {
    const effectivePhoto = photoOverride || pdvCheckinPhoto;
    if (pdvCheckinRunningRef.current) return;
    if (!effectivePhoto) {
      toast({ title: 'Foto obrigatória', description: 'Tire uma foto da fachada da loja para o check-in.', variant: 'destructive' });
      return;
    }
    pdvCheckinRunningRef.current = true;
    setPdvCheckinLoading(true);
    setPdvCheckinGeoError(null);
    try {
      logger.info('[handlePdvCheckin] Iniciando check-in da loja', { pdvId });
      
      const validated = validatedPosRef.current;
      const pos = validated && validated.pdvId === pdvId && Date.now() - validated.at < 5 * 60_000
        ? validated.pos
        : await getPosition().catch(err => {
            logger.error('[handlePdvCheckin] Erro de GPS', { err, pdvId });
            throw err;
          });

      const baseUrl = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
      
      // Buscamos a rota do PDV para usar o id correto.
      //
      // O PDV pode ter MAIS DE UMA rota hoje (07:00 e 13:00). Cada horário é
      // um slot com check-in próprio, então escolhemos a rota do slot
      // "agora" — a que já abriu a janela e ainda não foi concluída. Se
      // nenhuma estiver na janela, usamos a primeira pendente do PDV e deixamos
      // o servidor explicar o motivo (resposta 409 outside_time_window).
      const routesForPdv = [...todayRoutes, ...(chosenRef.current ? [chosenRef.current.summary] : [])].filter((r: any) => r.pdv_id === pdvId);
      // O backend só aceita check-in em scheduled/confirmed, ou em in_progress
      // órfão (sem checkin_at). Escolher completed/not_done/cancelled aqui
      // gerava o erro genérico "status não permite check-in".
      const eligibleForPdv = routesForPdv.filter((r: any) =>
        r.status === 'scheduled' ||
        r.status === 'confirmed' ||
        (r.status === 'in_progress' && !r.checkin_at)
      );
      const nowMinutes = currentSaoPauloMinutes();
      const inWindow = (r: any) => {
        const w = r.time_window;
        const opensAt = hhmmToMinutes(w?.opens_at);
        const closesAt = hhmmToMinutes(w?.closes_at);
        if (opensAt === null || closesAt === null) return true;
        return nowMinutes >= opensAt && nowMinutes <= closesAt;
      };
      // A rota que o promotor tocou vem primeiro: com a loja repetida no
      // mesmo horário, o check-in vale só para ela.
      const routeForPdv =
        (preferredRouteId ? eligibleForPdv.find((r: any) => String(r.id) === String(preferredRouteId)) : undefined) ||
        eligibleForPdv.find(inWindow) ||
        eligibleForPdv[0];
      if (!routeForPdv?.id) {
        const summary = routesForPdv.map((r: any) => ({
          id: r.id,
          status: r.status,
          checkin_at: r.checkin_at || null,
          scheduled_time: r.scheduled_time || null,
        }));
        logger.warn('[handlePdvCheckin] Nenhuma rota elegível para check-in neste PDV', { pdvId, routes: summary });
        const concluded = routesForPdv.length > 0 && routesForPdv.every((r: any) =>
          r.status === 'completed' || r.status === 'not_done' || r.status === 'justified' || r.status === 'cancelled' || !!r.checkin_at
        );
        throw new Error(concluded
          ? 'Todas as rotas deste PDV já foram iniciadas ou encerradas. Verifique se existe outra rota pendente para este horário.'
          : 'Nenhuma rota elegível encontrada para este PDV. Fale com o supervisor para liberar uma rota.');
      }

      logger.info('[handlePdvCheckin] Rota selecionada para check-in', {
        pdvId,
        routeId: routeForPdv.id,
        status: routeForPdv.status,
        visit_date: routeForPdv.visit_date,
        scheduled_time: routeForPdv.scheduled_time,
        eligibleRoutes: eligibleForPdv.length,
      });

      // Segunda barreira: se a rota escolhida estiver fora da janela, não
      // tentamos o check-in (o servidor devolveria 409). A mensagem é em
      // português.
      const windowEval = evaluateCheckinWindow(routeForPdv, nowMinutes);
      if (windowEval.tooEarly && windowEval.message) {
        logger.warn('[handlePdvCheckin] Check-in bloqueado por janela de horário', { pdvId, routeId: routeForPdv.id });
        toast({
          title: '⏰ Fora do horário da rota',
          description: windowEval.message,
          variant: 'destructive',
          duration: 9000,
        });
        throw new Error(windowEval.message);
      }

      const url = `${baseUrl}/api/merch/promotor/routes/${routeForPdv.id}/checkin`;

      logger.info('[handlePdvCheckin] Chamando API', { url, pdvId, routeId: routeForPdv.id });

      const chosen = chosenRef.current?.summary.id === routeForPdv.id ? chosenRef.current : null;
      const body = {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        photo_url: effectivePhoto,
        // Loja escolhida pelo promotor: o servidor cria a rota junto com o check-in.
        ...(chosen ? { chosen_pdv: chosen.request } : {}),
      };

      // Otimista: marca APENAS as rotas do mesmo slot do check-in. Rotas de
      // outro horário no mesmo PDV (07:00 x 13:00) continuam pendentes.
      const slot = routeSlotKey(routeForPdv);
      const markPdvRoutesCheckedIn = () => {
        todayRoutes
          .filter((r: any) => r.pdv_id === pdvId && r.status !== 'completed' && routeSlotKey(r) === slot)
          .forEach((r: any) => {
            queryClient.setQueryData(['promotor-route', r.id], (old: any) => old ? {
              ...old,
              status: 'in_progress',
              checkin_at: old.checkin_at || new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }),
              checkin_photo_url: old.checkin_photo_url || effectivePhoto,
            } : old);
          });
        queryClient.invalidateQueries({ queryKey: ['promotor-route'] });
        queryClient.invalidateQueries({ queryKey: ['promotor-home'] });
      };

      // Grava na fila do aparelho e libera a rota na hora.
      const checkinOffline = async () => {
        const at = new Date().toISOString();
        await queueApiCall({
          url: `/api/merch/promotor/routes/${routeForPdv.id}/checkin`,
          method: 'POST',
          body: { ...body, pdv_id: pdvId, offline_at: at },
          headers: {
            'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}`
          },
          dependsOnUploadId: effectivePhoto.startsWith('local-file://') ? effectivePhoto.replace('local-file://', '') : undefined
        });
        if (chosen) {
          queryClient.setQueryData(['promotor-route', chosen.detail.id], chosen.detail);
          queryClient.setQueryData(['stock-count-route', chosen.detail.id], []);
          chosenRef.current = null;
        }
        const action: LocalAction = { type: 'checkin', routeId: routeForPdv.id, pdvId, slotKey: slot, timestamp: at, payload: { photoUrl: effectivePhoto, ...(chosen ? { localRoute: chosen.summary } : {}) } };
        await recordLocalAction(queryClient, action);
        queryClient.setQueryData(['promotor-route', routeForPdv.id], (old: any) => applyActionsToRoute(old, [action]));
        toast({ title: 'Check-in salvo no aparelho', description: 'Será enviado quando houver internet.' });
        setShowPdvCheckin(false);
        setPdvCheckinPhoto('');
        navigate(`/promotor/rota/${routeForPdv.id}`, { replace: true });
      };

      // A foto vai primeiro: o servidor não pode receber um endereço local.
      const photoUrl = isOnline ? await waitForUploadedPhoto(effectivePhoto) : null;
      if (!photoUrl) return await checkinOffline();

      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(localStorage.getItem('promotor_token') || localStorage.getItem('auth_token') 
                ? { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` } 
                : {})
          },
          body: JSON.stringify({ ...body, photo_url: photoUrl }),
        });
      } catch (networkError: any) {
        logger.warn('[handlePdvCheckin] Sem resposta do servidor, usando a fila', { error: networkError?.message });
        return await checkinOffline();
      }

      let result;
      const rawResponse = await response.text();
      try {
        result = rawResponse ? JSON.parse(rawResponse) : {};
      } catch (e) {
        logger.error('[handlePdvCheckin] Erro ao processar JSON da API', { e, pdvId, status: response.status, raw: rawResponse.slice(0, 500) });
        throw new Error(`Erro na resposta do servidor (${response.status})`);
      }

      if (!response.ok) {
        logger.warn('[handlePdvCheckin] API retornou erro', { result, pdvId, status: response.status });
        const errorCode = result?.error_code || result?.error || '';
        const details = result?.details || {};
        if (errorCode === 'ROUTE_STATUS_NOT_ALLOWED') {
          const routeInfo = [
            details.route_id ? `rota ${String(details.route_id).slice(0, 8)}` : null,
            details.status ? `status ${details.status}` : null,
            details.scheduled_time ? `horário ${String(details.scheduled_time).slice(0, 5)}` : null,
          ].filter(Boolean).join(' • ');
          const msg = result?.message || 'Esta rota não aceita mais check-in.';
          logger.error('[handlePdvCheckin] Status da rota não permite check-in', { pdvId, details, result });
          toast({ title: 'Check-in não disponível', description: routeInfo ? `${msg} (${routeInfo})` : msg, variant: 'destructive', duration: 12000 });
          const explicit = new Error(routeInfo ? `${msg} (${routeInfo})` : msg);
          (explicit as any)._geoHandled = true;
          throw explicit;
        }
        if (result?.error === 'location_required' || errorCode === 'LOCATION_REQUIRED') {
          // Sem coordenadas não dá para confirmar a presença no PDV.
          const msg = result?.message || 'Não foi possível validar sua localização para o check-in. Ative o GPS e tente novamente.';
          setPdvCheckinGeoError({
            title: '📍 Localização indisponível',
            message: msg,
            details: { ...details, hint: 'Ative a localização do navegador e tente novamente.' },
          });
          toast({ title: '📍 Localização indisponível', description: msg, variant: 'destructive', duration: 9000 });
          const explicit = new Error(msg);
          (explicit as any)._geoHandled = true;
          throw explicit;
        }
        if (result?.error === 'geofence_unavailable' || errorCode === 'GEO_VALIDATION_FAILED') {
          const msg = result?.message || 'Não foi possível validar sua localização agora. Tente novamente em instantes.';
          toast({ title: '📍 Localização indisponível', description: msg, variant: 'destructive', duration: 9000 });
          const explicit = new Error(msg);
          (explicit as any)._geoHandled = true;
          throw explicit;
        }
        if (result?.error === 'outside_geofence' || errorCode === 'GEO_OUT_OF_RANGE') {
          const placeType = details.place_type === 'sede' ? 'Sede' : (details.place_name || 'PDV');
          const modeLabel = details.mode === 'polygon' ? 'polígono geográfico (perímetro)' : `raio de ${details.radius_meters != null ? `${Number(details.radius_meters)} m` : 'alcance'}`;
          const distText = details.distance_meters != null
            ? ` — você está a ~${details.distance_meters >= 1000
                ? `${(details.distance_meters/1000).toFixed(1).replace('.',',')} km`
                : `${details.distance_meters} m`} do local`
            : '';
          const fullMsg = `${result?.message || `Você precisa estar no ${placeType} para fazer check-in.`}${distText}`;
          const hintMsg = details.mode_hint
            ? `${details.mode_hint} Aproxime-se para concluir o check-in.`
            : `Verificação: ${modeLabel}. Aproxime-se do local para habilitar o check-in.${details.accept_justification ? ' Caso esteja impossibilitado, envie uma justificativa.' : ''}`;
          setPdvCheckinGeoError({ title: '📍 Fora da área permitida', message: fullMsg, details: { ...details, hint: hintMsg, placeType } });
          toast({
            title: `📍 Fora da área permitida`,
            description: fullMsg,
            variant: 'destructive',
            duration: 9000,
          });
          toast({
            title: `Área permitida: ${placeType}`,
            description: hintMsg,
            variant: 'destructive',
            duration: 9000,
          });
          const explicit = new Error(fullMsg);
          (explicit as any)._geoHandled = true;
          throw explicit;
        }
        if (errorCode === 'OUTSIDE_TIME_WINDOW' || result?.error === 'outside_time_window') {
          // Check-in feito cedo demais para o horário da rota.
          const msg = result?.message || 'Fora do horário da rota. O check-in fica disponível a partir do horário agendado.';
          const win = result?.details || {};
          const fullMsg = win.opens_at
            ? `${msg} (janela: ${String(win.opens_at).slice(0, 5)} — ${String(win.closes_at || '').slice(0, 5)})`
            : msg;
          const explicit = new Error(fullMsg);
          (explicit as any)._geoHandled = true;
          toast({
            title: '⏰ Fora do horário da rota',
            description: fullMsg,
            variant: 'destructive',
            duration: 9000,
          });
          throw explicit;
        }
        // Qualquer outra recusa do servidor (rota em status inválido,
        // justificativa pendente, etc.): mostra a mensagem dele e NÃO navega
        // para a rota — a Home navegaria para uma rota sem check-in gravado,
        // que depois travaria no checkout com "faça o check-in".
        {
          const serverMsg = result?.message
            || (result?.error === 'pending_justifications'
              ? 'Existem rotas anteriores em aberto. Justifique antes de iniciar uma nova.'
              : null)
            || result?.error
            || 'Erro ao realizar check-in';
          logger.warn('[handlePdvCheckin] Check-in recusado pelo servidor', { result, pdvId, status: response.status });
          const explicit = new Error(serverMsg);
          (explicit as any)._geoHandled = true;
          toast({ title: 'Erro no check-in', description: serverMsg, variant: 'destructive', duration: 10000 });
          throw explicit;
        }
      }

      logger.info('[handlePdvCheckin] Check-in realizado com sucesso', { pdvId, routeId: routeForPdv.id });
      toast({ title: 'Check-in da loja realizado!' });
      if (chosen) {
        chosenRef.current = null;
        queryClient.invalidateQueries({ queryKey: ['promotor-my-pdvs'] });
      }

      // Ponto automático: com a opção ativa no tenant, a entrada já foi batida
      // pelo check-in — navega para a rota com o sinal para exibir o aviso de
      // jornada iniciada.
      const autoPunch = result?.auto_punch?.type === 'entrada';
      // Limpa estados e navega
      markPdvRoutesCheckedIn();
      setShowPdvCheckin(false);
      setPdvCheckinPhoto('');

      // Garante que o React Query vai pegar a rota ATUALIZADA do servidor
      // (status=in_progress, checkin_at preenchido) quando a tela do detalhe da rota
      // abrir — evita o bug de "baixa a rota e volta pra tela de check-in".
      queryClient.removeQueries({ queryKey: ['promotor-route', routeForPdv.id] });
      queryClient.refetchQueries({ queryKey: ['promotor-route', routeForPdv.id] }).catch(() => {});
      queryClient.removeQueries({ queryKey: ['promotor-agenda'] });
      queryClient.refetchQueries({ queryKey: ['promotor-agenda'] }).catch(() => {});
      queryClient.removeQueries({ queryKey: ['promotor-home'] });
      queryClient.refetchQueries({ queryKey: ['promotor-home'] }).catch(() => {});

      // Delay curto para o backend gravar + invalidar cache antes da navegação
      const delayMs = 350;
      setTimeout(() => {
        navigate(`/promotor/rota/${routeForPdv.id}`, { replace: true, state: { punchOnCheckin: autoPunch } });
      }, delayMs);
      
    } catch (err: any) {
      logger.error('[handlePdvCheckin] Erro fatal no check-in', { message: err.message, pdvId }, err);
      if (!err?._geoHandled) {
        toast({ 
          title: 'Erro no check-in', 
          description: err.message || 'Erro desconhecido', 
          variant: 'destructive' 
        });
      }
    } finally {
      setPdvCheckinLoading(false);
      pdvCheckinRunningRef.current = false;
    }
  }, [pdvCheckinPhoto, todayRoutes, navigate, toast, isOnline, queueApiCall, queryClient, setPdvCheckinGeoError]);

  const handlePdvCheckout = useCallback(async (pdvId: string, slotKey?: string, routeId?: string) => {
    setPdvCheckoutLoading(true);
    try {
      // Offline o GPS pode demorar/falhar; a fila guarda as coordenadas que
      // existirem e o checkout não pode travar por isso.
      const pos = await getPosition().catch(() => null);
      const token = localStorage.getItem('promotor_token') || localStorage.getItem('auth_token') || '';
      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
      const url = `${(import.meta.env.VITE_API_URL || '').replace(/\/$/, '')}/api/merch/promotor/pdv-checkout`;
      const body = {
        pdv_id: pdvId,
        // O checkout encerra UM slot: com rotas das 07:00 e das 13:00 no mesmo
        // PDV, cada horário fecha a sua própria visita.
        slot_time: slotKey || undefined,
        route_id: routeId || undefined,
        latitude: pos?.coords.latitude,
        longitude: pos?.coords.longitude,
        photo_url: pdvCheckoutPhoto || undefined,
        notes: pdvCheckoutNotes || undefined,
        status_override: !pdvCheckoutPhoto ? 'awaiting_photo' : 'completed'
      };

      const checkoutOffline = async () => {
        const at = new Date().toISOString();
        await queueApiCall({
          url: '/api/merch/promotor/pdv-checkout',
          method: 'POST',
          body: { ...body, offline_at: at },
          headers: token ? { 'Authorization': `Bearer ${token}` } : {},
          dependsOnUploadId: pdvCheckoutPhoto.startsWith('local-file://') ? pdvCheckoutPhoto.replace('local-file://', '') : undefined
        });
        const action: LocalAction = { type: 'pdv_checkout', routeId, pdvId, slotKey, timestamp: at };
        await recordLocalAction(queryClient, action);
        toast({ title: 'Checkout salvo no aparelho', description: 'Será enviado quando houver internet.' });
        setShowPdvCheckout(false);
        setPdvCheckoutPhoto('');
        setPdvCheckoutNotes('');
      };

      // Conclusões da rota ainda na fila precisam chegar antes do checkout.
      const hasQueued = (await db.pending_api_calls.toArray()).some(c => !isTerminalCall(c));
      const photoUrl = isOnline && !hasQueued && pdvCheckoutPhoto ? await waitForUploadedPhoto(pdvCheckoutPhoto) : null;
      if (!isOnline || hasQueued || (pdvCheckoutPhoto && !photoUrl)) return await checkoutOffline();

      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST', headers,
          body: JSON.stringify({ ...body, photo_url: photoUrl || undefined }),
        });
      } catch {
        return await checkoutOffline();
      }
      const result = await response.json();
      if (!response.ok) throw new Error(result?.error || 'Erro');
      toast({ title: 'Checkout do PDV realizado!' });
      setShowPdvCheckout(false);
      setPdvCheckoutPhoto('');
      setPdvCheckoutNotes('');
    } catch (err: any) {
      toast({ title: 'Erro no checkout', description: err.message, variant: 'destructive' });
    } finally {
      setPdvCheckoutLoading(false);
    }
  }, [pdvCheckoutPhoto, pdvCheckoutNotes, toast, isOnline, queueApiCall, queryClient]);

  const handleQrScan = async (scannedId: string) => {
    setQrLoading(true);
    try {
      logger.info('[handleQrScan] Processando scan de QR Code', { scannedId });
      const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 10000 })
      );
      
      const res = await api<any>('/api/access-control/qr-scan', {
        method: 'POST',
        body: {
          unit_id: scannedId,
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude
        }
      });
      
      toast({ title: 'Solicitação enviada!', description: 'Aguarde a liberação do supermercado.' });
      setShowQrScanner(false);
      // Invalida o home para ver se alguma nova rota apareceu ou se o status mudou
      queryClient.invalidateQueries({ queryKey: ['promotor-home'] });
    } catch (err: any) {
      toast({ title: 'Erro no scan', description: err.message, variant: 'destructive' });
    } finally {
      setQrLoading(false);
    }
  };

  // Offline handling is now centralized in useOfflineSync hook
  /*
  useEffect(() => {
    const onOn = () => setIsOnline(true);
    const onOff = () => setIsOnline(false);
    window.addEventListener('online', onOn);
    window.addEventListener('offline', onOff);
    return () => { window.removeEventListener('online', onOn); window.removeEventListener('offline', onOff); };
  }, []);
  */

  // Antes o GPS era verificado uma única vez ao abrir a tela: se o primeiro sinal
  // demorasse (comum dentro da loja), ficava "GPS Desligado" até reabrir o app,
  // mesmo com a localização ligada. Agora tenta de novo sozinho, ao voltar para o
  // app e pelo botão "Tentar novamente".
  const gpsCheckingRef = useRef(false);
  const checkGps = useCallback(async () => {
    if (gpsCheckingRef.current) return;
    gpsCheckingRef.current = true;
    setGpsRetrying(true);
    try {
      const pos = await getPosition();
      setCurrentPos({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy });
      setGpsStatus('active');
    } catch (err: any) {
      console.warn('[GPS] Background check failed:', err);
      const msg = String(err?.message || '');
      if (/Permissão/.test(msg)) setGpsStatus('denied');
      else if (/indisponível|não suportado/i.test(msg)) setGpsStatus('off');
      else setGpsStatus('checking'); // só demorou: segue procurando sinal
    } finally {
      gpsCheckingRef.current = false;
      setGpsRetrying(false);
    }
  }, []);

  useEffect(() => { checkGps(); }, [checkGps]);

  useEffect(() => {
    if (gpsStatus === 'active') return;
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') checkGps();
    }, 15_000);
    const onVisible = () => { if (document.visibilityState === 'visible') checkGps(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [gpsStatus, checkGps]);

  const getNextPunchType = () => {
    // Definimos os tipos padrão
    const standardTypes = ['entrada', 'saida_intervalo', 'retorno_intervalo', 'saida'];
    
    // Verificamos se o turno atual do colaborador tem intervalo
    // Se não tiver, pulamos os tipos de intervalo e vamos direto para a saída
    const ws = employee?.work_schedule || scheduleStatus?.work_schedule_config;
    let hasInterval = true;
    
    if (ws) {
      try {
        const parsed = typeof ws === 'object' ? ws : JSON.parse(ws);
        const nowBR = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
        const dowMap = { 0: 'dom', 1: 'seg', 2: 'ter', 3: 'qua', 4: 'qui', 5: 'sex', 6: 'sab' };
        const dayOfWeek = dowMap[nowBR.getDay()];
        
        if (parsed.useIndividualDays && parsed.dayConfig && parsed.dayConfig[dayOfWeek]) {
          const config = parsed.dayConfig[dayOfWeek];
          if (!config.lunch_start || !config.lunch_end) {
            hasInterval = false;
          }
        } else if (parsed.lunch_start === "" || !parsed.lunch_start) {
          hasInterval = false;
        }
      } catch (e) {
        // Fallback para string legada "HH:mm-HH:mm" que geralmente não tem intervalo explícito no JSON
        if (typeof ws === 'string' && ws.includes('-') && !ws.includes('{')) {
          hasInterval = false;
        }
      }
    }

    if (!hasInterval) {
      // Se não tem intervalo: 1º entrada, 2º saída
      if (todayPunches.length === 0) return 'entrada';
      if (todayPunches.length === 1) return 'saida';
      return 'extraordinaria';
    }

    return standardTypes[todayPunches.length] || 'extraordinaria';
  };

  const PUNCH_LABELS: Record<string, string> = {
    entrada: '🟢 Entrada', saida_intervalo: '🟡 Saída Intervalo', retorno_intervalo: '🔵 Retorno Intervalo', saida: '🔴 Saída', extraordinaria: '⚪ Extra'
  };

  const canPunch = isPunchEligible && (!isOnline || scheduleStatus?.is_within_schedule || scheduleStatus?.has_overtime_approval);
  // Offline a jornada salva pode estar desatualizada: registra a batida e o
  // servidor valida pela hora em que ela foi feita.
  const isOutsideSchedule = isOnline && scheduleStatus && !scheduleStatus.is_within_schedule;

  // Confirmação antes de bater o ponto, para evitar batida por engano.
  const [confirmPunch, setConfirmPunch] = useState<{ type: string; at: Date } | null>(null);
  const requestPunch = () => {
    if (punchLoading) return;
    setConfirmPunch({ type: getNextPunchType(), at: new Date() });
  };

  const handlePunch = async (facialVerified = false) => {
    if (gpsStatus !== 'active' || !currentPos) {
      toast({ title: 'GPS necessário', description: 'Ative a localização para bater o ponto', variant: 'destructive' });
      return;
    }

    // PRÉ-VALIDAÇÃO DE GEODEFENCE ANTES DA FACIAL: usuário não deve perder tempo com biometria
    // se já está longe do PDV/Sede de destino do ponto.
    const pdvId = dailyAssignment?.pdv_id || availablePdvs[0]?.id;
    if (!facialVerified && isOnline) {
      try {
        await preValidateGeoForPdv(pdvId, dailyAssignment?.pdv_name || availablePdvs[0]?.name, 'punch');
      } catch (e: any) {
        if (e?._geoPreBlocked) {
          const details = e.details || {};
          setPunchGeoError({
            title: '📍 Fora da área permitida',
            message: e.message,
            details,
          });
          toast({ title: '📍 Fora da área permitida', description: e.message, variant: 'destructive', duration: 11000 });
          toast({ title: 'Área permitida', description: details.hint, variant: 'destructive', duration: 11000 });
          return;
        }
        toast({ title: 'Aviso de localização', description: e?.message || 'Não foi possível validar sua área permitida.', variant: 'destructive' });
        return;
      }
    }

    // If facial is active, require verification first (SÓ após geo aprovado)
    if (isFacialActive && !facialVerified) {
      setShowFaceVerify(true);
      return;
    }
    if (punchInFlightRef.current) return;
    const punchType = getNextPunchType();
    const last = lastPunchRef.current;
    if (last && last.type === punchType && Date.now() - last.at < 2 * 60_000) {
      toast({ title: 'Ponto já registrado', description: `${PUNCH_LABELS[punchType] || punchType} registrado há instantes.` });
      return;
    }
    punchInFlightRef.current = true;
    setPunchLoading(true);
    setPunchGeoError(null);
    try {
      const pdvId = dailyAssignment?.pdv_id || availablePdvs[0]?.id;
      const punchedAt = new Date().toISOString();
      // Posição do momento da batida; a da abertura da tela pode ser antiga.
      const fresh = await getPosition().catch(() => null);
      const position = fresh ? { lat: fresh.coords.latitude, lng: fresh.coords.longitude, accuracy: fresh.coords.accuracy } : currentPos;
      const body = {
        punch_type: punchType,
        latitude: position.lat,
        longitude: position.lng,
        accuracy_meters: position.accuracy,
        pdv_id: pdvId,
        facial_verified: facialVerified || undefined,
      };

      const punchOffline = async () => {
        const localId = `punch_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        await queueApiCall({
          url: '/api/promotor/punch',
          method: 'POST',
          body: { ...body, is_offline: true, offline_local_time: punchedAt, local_id: localId },
          headers: {
            'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}`
          }
        });
        await recordLocalAction(queryClient, { type: 'punch', slotKey: localId, timestamp: punchedAt, payload: { punch_type: punchType } });

        lastPunchRef.current = { type: punchType, at: Date.now() };
        toast({ title: 'Ponto salvo no aparelho', description: `${PUNCH_LABELS[punchType]} às ${format(new Date(punchedAt), 'HH:mm')}. Será enviado quando houver internet.` });
      };

      // Há ponto ou check-in na fila: este entra atrás, para manter a ordem.
      const hasQueued = (await db.pending_api_calls.toArray())
        .some(c => !isTerminalCall(c) && (c.url.endsWith('/api/promotor/punch') || c.url.endsWith('/checkin')));
      if (!isOnline || hasQueued) return await punchOffline();

      try {
        await punch.mutateAsync(body);
      } catch (err: any) {
        // Sem resposta do servidor = sem internet de verdade. Recusa segue abaixo.
        if (typeof err?.status === 'number') throw err;
        return await punchOffline();
      }
      lastPunchRef.current = { type: punchType, at: Date.now() };
      toast({ title: 'Ponto registrado!', description: PUNCH_LABELS[punchType] });
    } catch (err: any) {
      const resp = (err as any)?.response || null;
      const errorCode = (err as any)?.status
        ? (resp as any)?.error_code || (resp as any)?.details?.error_code
        : (err?.message?.includes('GEO_OUT_OF_RANGE') || err?.message?.includes('fora da área permitida') || resp?.error_code === 'GEO_OUT_OF_RANGE' || resp?.error === 'outside_geofence')
          ? 'GEO_OUT_OF_RANGE'
          : ((resp as any)?.error_code || (resp as any)?.code || '');
      const details = resp?.details || {};
      if (errorCode === 'GEO_OUT_OF_RANGE' || resp?.error === 'outside_geofence') {
        const placeType = details.place_type === 'sede' ? 'Sede cadastrada' : (details.place_name
          ? `PDV (${details.place_name})`
          : 'PDV ou Sede selecionada');
        const modeLabel = details.mode === 'polygon'
          ? 'polígono geográfico (perímetro)'
          : (details.radius_meters != null ? `raio de ${Number(details.radius_meters)} m` : 'raio de alcance');
        const distText = details.distance_meters != null
          ? ` — você está a ~${details.distance_meters >= 1000
              ? `${(details.distance_meters/1000).toFixed(1).replace('.',',')} km`
              : `${details.distance_meters} m`} do local`
          : '';
        const title = resp?.title || `📍 Fora da área permitida`;
        const primaryMsg = resp?.message || err?.message || `Você precisa estar no ${placeType} dentro da área permitida para bater o ponto.`;
        const msgWithDist = distText && !primaryMsg.includes('você está a ~')
          ? `${primaryMsg}${distText}`
          : primaryMsg;
        const hintMsg = details.mode_hint
          ? `${details.mode_hint} Aproxime-se para registrar.`
          : `Verificação: ${modeLabel}. Aproxime-se do local para habilitar o registro.${details.accept_justification ? ' Caso esteja impossibilitado, envie justificativa.' : ''}`;
        setPunchGeoError({ title, message: msgWithDist, details: { ...details, hint: hintMsg, placeType } });
        toast({
          title: title,
          description: msgWithDist,
          variant: 'destructive',
          duration: 11000,
        });
        toast({
          title: `Área permitida: ${placeType}`,
          description: hintMsg,
          variant: 'destructive',
          duration: 11000,
        });
        return;
      }
      if (errorCode === 'MINIMUM_BREAK_NOT_REACHED') {
        toast({
          title: '⏱️ Intervalo de almoço ainda não cumprido',
          description: err.message || 'Aguarde o tempo mínimo de almoço antes de bater o retorno.',
          variant: 'destructive',
          duration: 12000,
        });
        return;
      }
      if (err.message?.includes('horário de trabalho') || err.message?.includes('OUTSIDE_SCHEDULE') || errorCode === 'OUTSIDE_SCHEDULE') {
        setOvertimeDialog(true);
      }
      toast({ title: 'Erro ao registrar ponto', description: err.message, variant: 'destructive' });
    } finally {
      setPunchLoading(false);
      punchInFlightRef.current = false;
    }
  };

  const handleFaceVerifyResult = (result: { match: boolean; score: number; imageDataUrl: string }) => {
    setShowFaceVerify(false);
    if (result.match) {
      toast({ title: '✅ Identidade confirmada', description: `Similaridade: ${result.score.toFixed(1)}%` });
      // Trigger punch after successful facial
      setTimeout(() => {
        handlePunch(true);
      }, 300);
    } else {
      toast({ title: '❌ Identidade não confirmada', description: `Similaridade: ${result.score.toFixed(1)}%. Ponto bloqueado.`, variant: 'destructive' });
    }
  };

  const handleOvertimeRequest = async () => {
    if (!otForm.reason.trim()) {
      toast({ title: 'Informe o motivo', variant: 'destructive' });
      return;
    }
    try {
      await overtimeReq.mutateAsync({
        reason: otForm.reason,
        requested_start: otForm.requested_start || undefined,
        requested_end: otForm.requested_end || undefined,
      });
      toast({ title: 'Solicitação enviada!', description: 'Aguarde a aprovação do supervisor' });
      setOvertimeDialog(false);
      setOtForm({ reason: '', requested_start: '', requested_end: '' });
    } catch (err: any) {
      toast({ title: 'Erro', description: err.message, variant: 'destructive' });
    }
  };

  const handlePreloadData = async () => {
    if (!isOnline) {
      toast({ title: 'Sem internet', description: 'O download precisa de conexão. Baixe as rotas com internet antes de ir para o PDV.', variant: 'destructive' });
      return;
    }
    if (!todayRoutes.length) {
      toast({ title: 'Sem rotas', description: 'Não há rotas para baixar hoje.' });
      return;
    }
    
    setIsPreloading(true);
    setPreloadProgress(0);
    logger.info('[Preload] Iniciando download de dados para uso offline', { routeCount: todayRoutes.length });
    
    try {
      const { total, failed } = await preloadPromotorRoutes(queryClient, todayRoutes, { force: true, onProgress: setPreloadProgress });
      if (failed) throw new Error(`${failed} rota(s) não foram baixadas`);

      toast({ 
        title: 'Dados baixados!', 
        description: `${total} rotas e checklists preparados para uso offline.`,
        // Cor do texto explícita: o fundo claro fixo com o texto do tema
        // deixava o aviso branco no branco.
        className: "bg-green-50 border-green-300 text-green-900 dark:bg-green-950 dark:border-green-800 dark:text-green-50"
      });
    } catch (err: any) {
      logger.error('[Preload] Erro ao baixar dados', { error: err.message });
      toast({ title: 'Erro no download', description: 'Não foi possível baixar todos os dados. Tente novamente.', variant: 'destructive' });
    } finally {
      setIsPreloading(false);
    }
  };

  if (isLoading || isLoadingFacial) return <PromotorLayout><div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div></PromotorLayout>;

  return (
    <PromotorLayout>
      <PendingJustificationsGate />

      <Dialog open={isFacialBlockingApp} onOpenChange={() => {}}>
        <DialogContent 
          className="max-w-md"
          onEscapeKeyDown={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600">
              <ShieldAlert className="h-6 w-6" />
              Acesso Bloqueado
            </DialogTitle>
          </DialogHeader>
          <div className="py-4 space-y-4">
            <div className="flex justify-center">
              <div className="bg-red-100 p-4 rounded-full">
                <ScanFace className="h-12 w-12 text-red-600" />
              </div>
            </div>
            <div className="text-center space-y-2">
              <h3 className="font-bold text-lg">Cadastro Facial Obrigatório</h3>
              <p className="text-muted-foreground text-sm">
                Sua empresa exige validação facial para uso do aplicativo, mas você ainda não possui uma face cadastrada.
              </p>
              <div className="bg-muted p-3 rounded-md text-left text-xs space-y-2">
                <p className="font-semibold flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3 text-amber-500" /> Como liberar seu acesso:
                </p>
                <ol className="list-decimal list-inside space-y-1">
                  <li>Procure seu supervisor ou o RH</li>
                  <li>Solicite o cadastro da sua biometria facial</li>
                  <li>Após o cadastro, reinicie o aplicativo</li>
                </ol>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button 
              variant="outline" 
              className="w-full" 
              onClick={() => {
                localStorage.clear();
                window.location.href = '/promotor/login';
              }}
            >
              Sair da conta
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <div className="space-y-4 p-4 max-w-lg mx-auto">
        <AppUpdateNotice />
        {/* Status bar */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <SyncStatusIndicator />
            {gpsStatus === 'active' ? (
              <Badge variant="outline" className="text-green-600 border-green-300 py-1 px-2 h-7">
                <Navigation className="h-3 w-3 mr-1" />GPS
              </Badge>
            ) : gpsStatus === 'checking' ? (
              <Badge variant="outline" className="text-amber-600 border-amber-300 py-1 px-2 h-7">
                <Loader2 className="h-3 w-3 mr-1 animate-spin" />Buscando GPS
              </Badge>
            ) : (
              <Badge variant="destructive" className="py-1 px-2 h-7">
                <AlertTriangle className="h-3 w-3 mr-1" />GPS {gpsStatus === 'denied' ? 'Negado' : 'Desligado'}
              </Badge>
            )}
          </div>
          <span className="text-muted-foreground">{format(new Date(), "EEEE, dd 'de' MMMM", { locale: ptBR })}</span>
        </div>

        {/* GPS Warning */}
        {gpsStatus !== 'active' && (
          <Card className="border-destructive bg-destructive/5">
            <CardContent className="p-3 flex items-center gap-3">
              <AlertTriangle className="h-5 w-5 text-destructive flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-destructive">
                  {gpsStatus === 'denied'
                    ? 'Permissão de localização negada'
                    : gpsStatus === 'off'
                      ? 'GPS está desligado'
                      : 'Procurando sinal de GPS…'}
                </p>
                <p className="text-xs text-muted-foreground">
                  {gpsStatus === 'denied'
                    ? 'Autorize a localização para este app nas configurações do celular'
                    : gpsStatus === 'off'
                      ? 'Ative a localização para registrar o ponto'
                      : 'Dentro da loja pode demorar. Chegue perto da porta ou de uma janela.'}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="flex-shrink-0"
                onClick={() => checkGps()}
                disabled={gpsRetrying}
              >
                {gpsRetrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                <span className="ml-1">Tentar novamente</span>
              </Button>
            </CardContent>
          </Card>
        )}

        {/* Offline Warning */}
        {!isOnline && (
          <Card className="border-yellow-300 bg-yellow-50 dark:bg-yellow-950/20">
            <CardContent className="p-3 flex items-center gap-3">
              <WifiOff className="h-5 w-5 text-yellow-600 flex-shrink-0" />
              <div>
                <p className="text-sm font-medium">Você está sem internet</p>
                <p className="text-xs text-muted-foreground">Os dados serão salvos e enviados quando a conexão voltar</p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Welcome */}
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-lg font-bold">Olá, {employee?.full_name?.split(' ')[0]}! 👋</h1>
            <p className="text-sm text-muted-foreground">{employee?.position || employee?.worker_profile}</p>
          </div>
          {isOnline && (
            <div className="flex gap-2">
              <Button 
                variant="outline" 
                size="sm" 
                className="h-8 text-[10px] gap-1.5 border-primary/30 text-primary"
                onClick={() => setShowQrScanner(true)}
              >
                <QrCode className="h-3 w-3" />
                Escanear QR
              </Button>
              {hasRoutesToday && (
                <Button 
                  variant="outline" 
                  size="sm" 
                  className={cn(
                    "h-8 text-[10px] gap-1.5",
                    isPreloading && "border-primary text-primary"
                  )}
                  onClick={handlePreloadData}
                  disabled={isPreloading}
                >
                  {isPreloading ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      {preloadProgress}%
                    </>
                  ) : (
                    <>
                      <Download className="h-3 w-3" />
                      Baixar Offline
                    </>
                  )}
                </Button>
              )}
            </div>
          )}
        </div>

        {data && myPdvs?.enabled && <MyPdvs data={myPdvs} todayRoutes={todayRoutes} busyId={openingPdv}
          onChoose={(row) => { setOpeningPdv(row.pdv.id); void choosePdv(row).finally(() => setOpeningPdv(null)); }} />}

        {/* ======= SCENARIO 1: HAS ROUTES TODAY ======= */}
        {hasRoutesToday && (
          <>
            {/* Route summary */}
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="text-xs">
                📋 {todayRoutes.length} rota{todayRoutes.length > 1 ? 's' : ''} hoje
              </Badge>
              {completedRoutesCount > 0 && (
                <Badge className="bg-green-500/20 text-green-700 text-xs">
                  ✅ {completedRoutesCount} concluída{completedRoutesCount > 1 ? 's' : ''}
                </Badge>
              )}
              {pendingRoutesCount > 0 && (
                <Badge className="bg-blue-500/20 text-blue-700 text-xs">
                  ⏳ {pendingRoutesCount} pendente{pendingRoutesCount > 1 ? 's' : ''}
                </Badge>
              )}
            </div>

            {/* Active route - primary focus */}
            {activeRoute && (
              <Card className="border-orange-400/50 bg-orange-50/50 dark:bg-orange-950/10 cursor-pointer active:scale-[0.98]"
                onClick={() => {
                  if (activeRoute.status === 'completed') {
                    setActionPdv({
                      pdv_id: activeRoute.pdv_id,
                      pdv_name: activeRoute.pdv_name,
                      route_id: activeRoute.id,
                      slot_key: routeSlotKey(activeRoute),
                    });
                    setPdvCheckoutPhoto('');
                    setPdvCheckoutNotes('');
                    setShowPdvCheckout(true);
                    return;
                  }
                  navigate(`/promotor/rota/${activeRoute.id}`);
                }}>
                <CardContent className="p-4">
                  <div className="flex items-center justify-between mb-2">
                    <Badge className={activeRoute.status === 'completed'
                      ? 'bg-yellow-500/20 text-yellow-700 text-[10px]'
                      : 'bg-orange-500/20 text-orange-700 text-[10px]'}>
                      {activeRoute.status === 'completed' ? '⏳ AGUARDANDO CHECKOUT' : '🔥 EM ANDAMENTO'}
                    </Badge>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <h3 className="font-bold text-base">{activeRoute.pdv_name}</h3>
                  <p className="text-sm text-muted-foreground">{activeRoute.brand_name}</p>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground mt-2">
                    <span className="flex items-center gap-1"><MapPin className="h-3 w-3" />{activeRoute.pdv_city || activeRoute.pdv_address?.slice(0, 30)}</span>
                    <span className="flex items-center gap-1"><Package className="h-3 w-3" />{activeRoute.products_done || 0}/{activeRoute.product_count || 0} itens</span>
                  </div>
                  {(activeRoute.progress_pct > 0) && (
                    <div className="mt-2">
                      <div className="flex justify-between text-xs mb-0.5">
                        <span>Progresso</span>
                        <span className="font-mono font-bold">{Math.round(activeRoute.progress_pct || 0)}%</span>
                      </div>
                      <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
                        <div className="h-full bg-primary rounded-full transition-all" style={{ width: `${activeRoute.progress_pct || 0}%` }} />
                      </div>
                    </div>
                  )}
                  <Button className="w-full mt-3" size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (activeRoute.status === 'completed') {
                        setActionPdv({
                          pdv_id: activeRoute.pdv_id,
                          pdv_name: activeRoute.pdv_name,
                          route_id: activeRoute.id,
                          slot_key: routeSlotKey(activeRoute),
                        });
                        setPdvCheckoutPhoto('');
                        setPdvCheckoutNotes('');
                        setShowPdvCheckout(true);
                      } else {
                        navigate(`/promotor/rota/${activeRoute.id}`);
                      }
                    }}>
                    <PlayCircle className="h-4 w-4 mr-2" />
                    {activeRoute.status === 'completed' ? 'Fazer Checkout da Loja' : 'Continuar Execução'}
                  </Button>
                </CardContent>
              </Card>
            )}

            {/* Next route */}
            {!activeRoute && nextRoute && (
              <Card className="border-primary/30 bg-primary/5 cursor-pointer active:scale-[0.98]"
                onClick={async () => {
                  const hasCheckin = routeHasCheckin(nextRoute, pdvVisits, todayRoutes);
                  if (!hasCheckin) {
                    if (checkWindowBeforeCheckin(nextRoute)) return;
                    try {
                      await preValidateGeoForPdv(nextRoute.pdv_id, nextRoute.pdv_name, 'pdv_checkin');
                    } catch (e: any) {
                      if (e?._geoPreBlocked) {
                        const details = e.details || {};
                        setPdvCheckinGeoError({
                          title: '📍 Fora da área permitida',
                          message: e.message,
                          details,
                        });
                        toast({ title: '📍 Fora da área permitida', description: e.message, variant: 'destructive', duration: 9000 });
                        toast({ title: 'Área permitida', description: details.hint, variant: 'destructive', duration: 9000 });
                        return;
                      }
                      toast({ title: 'Aviso de localização', description: e?.message || 'Não foi possível validar sua área permitida.', variant: 'destructive' });
                      return;
                    }
                    setActionPdv({ pdv_id: nextRoute.pdv_id, pdv_name: nextRoute.pdv_name });
                    if (isFacialActive && facialConfig?.descriptor) {
                      setShowFaceVerify(true);
                    } else {
                      setShowPdvCheckin(true);
                    }
                  } else {
                    navigate(`/promotor/rota/${nextRoute.id}`);
                  }
                }}>


                <CardContent className="p-4">
                  <div className="flex items-center justify-between mb-2">
                    <Badge className="bg-blue-500/20 text-blue-700 text-[10px]">📍 PRÓXIMA ROTA</Badge>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <h3 className="font-bold text-base">{nextRoute.pdv_name}</h3>
                  <p className="text-sm text-muted-foreground">{nextRoute.brand_name}</p>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground mt-2">
                    <span className="flex items-center gap-1"><Clock className="h-3 w-3" />{nextRoute.scheduled_time?.slice(0, 5) || '--:--'}</span>
                    <span className="flex items-center gap-1"><MapPin className="h-3 w-3" />{nextRoute.pdv_city || nextRoute.pdv_address?.slice(0, 30)}</span>
                    <span className="flex items-center gap-1"><Package className="h-3 w-3" />{nextRoute.product_count || 0} itens</span>
                  </div>
                  <Button className="w-full mt-3" size="sm" variant="outline">
                    {routeHasCheckin(nextRoute, pdvVisits, todayRoutes) ? (
                      <><PlayCircle className="h-4 w-4 mr-2" /> Iniciar Rota</>
                    ) : (
                      <><MapPin className="h-4 w-4 mr-2" /> Fazer Check-in na Loja</>
                    )}
                  </Button>
                </CardContent>
              </Card>
            )}

            {/* All today's routes */}
            <div>
              <h3 className="text-sm font-semibold mb-2">Rotas do Dia</h3>
              <div className="space-y-2">
                {todayRoutes.map((r: any) => {
                  // "Aguardando checkout" é por SLOT: a visita das 07:00 não
                  // encerra a das 13:00, mesmo no mesmo PDV.
                  const isAwaitingCheckout = r.status === 'completed' && !r.executed_by_other && !hasCheckoutForSlot(pdvVisits, r);
                  const displayStatus = isAwaitingCheckout ? 'awaiting_checkout' : routeDisplayStatus(r);
                  
                  return (
                    <Card key={r.id}
                      className={`cursor-pointer active:scale-[0.98] transition-all ${
                        r.id === activeRoute?.id ? 'border-orange-400/50' :
                        r.status === 'completed' && !isAwaitingCheckout ? 'opacity-60' : 'hover:border-primary/30'
                      }`}
                      onClick={async () => {
                        if (r.status === 'cancelled' || r.status === 'not_done') return;
                        if (r.status === 'postponed') {
                          toast({ title: 'Rota adiada', description: 'Para atender agora, escolha a loja em "Meus PDVs".' });
                          return;
                        }
                        
                        const hasCheckin = routeHasCheckin(r, pdvVisits, todayRoutes);
                        if (!hasCheckin) {
                          if (checkWindowBeforeCheckin(r)) return;
                          try {
                            await preValidateGeoForPdv(r.pdv_id, r.pdv_name, 'pdv_checkin');
                          } catch (e: any) {
                            if (e?._geoPreBlocked) {
                              const details = e.details || {};
                              setPdvCheckinGeoError({
                                title: '📍 Fora da área permitida',
                                message: e.message,
                                details,
                              });
                              toast({ title: '📍 Fora da área permitida', description: e.message, variant: 'destructive', duration: 9000 });
                              toast({ title: 'Área permitida', description: details.hint, variant: 'destructive', duration: 9000 });
                              return;
                            }
                            toast({ title: 'Aviso de localização', description: e?.message || 'Não foi possível validar sua área permitida.', variant: 'destructive' });
                            return;
                          }
                          setActionPdv({ pdv_id: r.pdv_id, pdv_name: r.pdv_name, route_id: r.id, slot_key: routeSlotKey(r) });
                          if (isFacialActive && facialConfig?.descriptor) {
                            setShowFaceVerify(true);
                          } else {
                            setShowPdvCheckin(true);
                          }
                        } else {
                          navigate(`/promotor/rota/${r.id}`);
                        }
                      }}>


                    <CardContent className="p-3">
                      <div className="flex items-center justify-between">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium truncate">{r.pdv_name}</span>
                            <Badge className={`${STATUS_COLORS[displayStatus] || 'bg-muted'} text-[9px]`}>
                              {displayStatus === 'in_progress' && r.executed_by_other ? 'Aberta por colega' : STATUS_LABELS[displayStatus] || displayStatus}
                            </Badge>
                          </div>
                          <div className="flex items-center gap-3 text-xs text-muted-foreground mt-0.5">
                            {r.promoter_role === 'apoio' && <Badge variant="outline" className="text-[9px]">Apoio</Badge>}
                            <span>{r.brand_name}</span>
                            <span>{r.scheduled_time?.slice(0, 5) || '--:--'}</span>
                            <span>{r.product_count || 0} itens</span>
                          </div>
                        </div>
                        {myPdvs?.enabled && !r.executed_by_other && ['scheduled', 'confirmed', 'changed'].includes(r.status) && (
                          <Button size="sm" variant="outline" className="h-8 mr-1" aria-label={`Adiar ${r.pdv_name}`}
                            onClick={(e) => { e.stopPropagation(); setPostponing(r); }}>Adiar</Button>
                        )}
                        <ChevronRight className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                      </div>
                    </CardContent>
                  </Card>
                ); })}
              </div>
            </div>
          </>
        )}

        {/* ======= SCENARIO 2: NO ROUTES TODAY ======= */}
        {!hasRoutesToday && (
          <>
            {/* Schedule Status */}
            {scheduleStatus && (
              <Card className={isOutsideSchedule && !scheduleStatus.has_overtime_approval ? 'border-destructive/50 bg-destructive/5' : 'border-primary/20 bg-primary/5'}>
                <CardContent className="p-3 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Timer className={`h-5 w-5 ${isOutsideSchedule && !scheduleStatus.has_overtime_approval ? 'text-destructive' : 'text-primary'}`} />
                    <div>
                      <p className="text-sm font-medium">
                        Horário: {(() => {
                          const start = scheduleStatus.schedule_start;
                          const end = scheduleStatus.schedule_end;
                          try {
                            const parsed = typeof start === 'string' && start.startsWith('{') ? JSON.parse(start) : null;
                            if (parsed?.entry) return `${parsed.entry} - ${parsed.exit || end}`;
                          } catch {}
                          return `${String(start || '08:00').slice(0, 5)} - ${String(end || '17:00').slice(0, 5)}`;
                        })()}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {scheduleStatus.is_within_schedule
                          ? '✅ Dentro do horário de trabalho'
                          : scheduleStatus.has_overtime_approval
                            ? '✅ Hora extra autorizada'
                            : '🚫 Fora do horário de trabalho'}
                      </p>
                    </div>
                  </div>
                  {isOutsideSchedule && !scheduleStatus.has_overtime_approval && (
                    <Button size="sm" variant="outline" onClick={() => setOvertimeDialog(true)} className="text-xs gap-1">
                      <ShieldAlert className="h-3.5 w-3.5" /> HE
                    </Button>
                  )}
                </CardContent>
              </Card>
            )}

            {/* No routes message */}
            {!myPdvs?.enabled && <Card className="border-dashed">
              <CardContent className="p-6 text-center">
                <Clock className="h-10 w-10 mx-auto text-muted-foreground/30 mb-2" />
                <p className="text-sm font-medium">Sem rotas para hoje</p>
                <p className="text-xs text-muted-foreground mt-1">Verifique sua agenda para os próximos dias</p>
                <Button variant="outline" size="sm" className="mt-3" onClick={() => navigate('/promotor/agenda')}>
                  Ver Agenda
                </Button>
              </CardContent>
            </Card>}

            {/* PUNCH BUTTON - prominent when no routes */}
            <Card className="overflow-hidden">
              <CardContent className="p-0">
                {punchGeoError && (
                  <div className="border-b border-destructive/30 bg-destructive/8 p-4 space-y-2">
                    <div className="flex items-start gap-3">
                      <div className="shrink-0 w-10 h-10 rounded-full bg-destructive/15 flex items-center justify-center">
                        <AlertTriangle className="h-5 w-5 text-destructive" />
                      </div>
                      <div className="flex-1 space-y-1">
                        <h4 className="text-sm font-bold text-destructive leading-tight">
                          {punchGeoError.title}
                        </h4>
                        <p className="text-[13px] font-medium leading-relaxed">
                          {punchGeoError.message}
                        </p>
                        <p className="text-[12px] text-destructive/90 leading-relaxed">
                          {punchGeoError.details?.hint}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="shrink-0 -mt-1 -mr-1 h-8 w-8 p-0 text-muted-foreground hover:text-foreground hover:bg-muted"
                        onClick={() => setPunchGeoError(null)}
                        aria-label="Fechar aviso"
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                    {!!punchGeoError.details?.distance_meters && (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <div className="rounded-lg border border-destructive/20 bg-background/70 p-2">
                          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Distância do local</p>
                          <p className="text-sm font-bold mt-0.5">
                            {punchGeoError.details.distance_meters >= 1000
                              ? `${(punchGeoError.details.distance_meters / 1000).toFixed(1).replace('.',',')} km`
                              : `${punchGeoError.details.distance_meters} m`}
                          </p>
                        </div>
                        <div className="rounded-lg border border-destructive/20 bg-background/70 p-2">
                          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Tipo de verificação</p>
                          <p className="text-sm font-bold mt-0.5">
                            {punchGeoError.details?.mode === 'polygon' ? 'Polígono (perímetro)' : `Raio (${punchGeoError.details?.radius_meters != null ? `${Number(punchGeoError.details.radius_meters)} m` : 'configurado'})`}
                          </p>
                        </div>
                      </div>
                    )}
                    <Button
                      variant="destructive"
                      size="sm"
                      className="w-full h-9 mt-1"
                      onClick={() => {
                        if (navigator.geolocation) {
                          navigator.geolocation.getCurrentPosition(
                            (p) => setCurrentPos({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
                            () => {},
                            { enableHighAccuracy: true, timeout: 6000 }
                          );
                        }
                        setPunchGeoError(null);
                        requestPunch();
                      }}
                    >
                      <MapPin className="h-4 w-4 mr-1.5" /> Aproxime-se e tentar novamente
                    </Button>
                  </div>
                )}
                <Button
                  onClick={requestPunch}
                  disabled={!isPunchEligible || punchLoading || gpsStatus !== 'active' || (!canPunch && isOutsideSchedule)}
                  className={`w-full h-24 rounded-none text-lg font-bold ${
                    !canPunch && isOutsideSchedule
                      ? 'bg-muted text-muted-foreground cursor-not-allowed'
                      : 'bg-gradient-to-r from-primary to-primary/80 hover:from-primary/90 hover:to-primary/70'
                  }`}
                >
                  {punchLoading ? <Loader2 className="h-6 w-6 animate-spin mr-2" /> : <Clock className="h-6 w-6 mr-2" />}
                  {!isPunchEligible
                    ? '🔒 Ponto indisponível para este contrato'
                    : !canPunch && isOutsideSchedule
                      ? '🔒 Fora do Horário'
                      : PUNCH_LABELS[getNextPunchType()] || 'Bater Ponto'}
                </Button>
                {!canPunch && isOutsideSchedule && (
                  <div className="p-3 border-t bg-destructive/5 text-center">
                    <p className="text-xs text-destructive font-medium">Ponto bloqueado fora do horário</p>
                    <Button variant="link" size="sm" className="text-xs h-6 p-0" onClick={() => setOvertimeDialog(true)}>
                      Solicitar hora extra ao supervisor →
                    </Button>
                  </div>
                )}
                {todayPunches.length > 0 && (
                  <div className="p-3 border-t space-y-1">
                    <p className="text-xs font-medium text-muted-foreground">Registros de hoje:</p>
                    {todayPunches.map((p: any) => (
                      <div key={p.id} className="flex items-center justify-between text-xs">
                        <span>{PUNCH_LABELS[p.punch_type] || p.punch_type}</span>
                        <span className="text-muted-foreground">
                          {format(new Date(p.punched_at), 'HH:mm')}
                          {p._local && <span className="ml-1 text-amber-600 dark:text-amber-400">• aguardando envio</span>}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}

        {/* PDV Checkout Pending */}
        {pdvsNeedingCheckout.length > 0 && (
          <div className="space-y-2">
            {pdvsNeedingCheckout.map(pdv => (
              <Card key={`${pdv.pdv_id}::${pdv.slot_key}`} className="border-primary/40 bg-primary/5">
                <CardContent className="p-3 flex items-center gap-3">
                  <Store className="h-6 w-6 text-primary flex-shrink-0" />
                  <div className="flex-1">
                    <p className="text-sm font-medium">{pdv.pdv_name}</p>
                    <p className="text-[10px] text-muted-foreground">Todas as rotas concluídas — checkout pendente ({pdv.slot_key})</p>
                  </div>
                  <Button size="sm" onClick={() => { setShowPdvCheckout(true); setActionPdv({ pdv_id: pdv.pdv_id, pdv_name: pdv.pdv_name, slot_key: pdv.slot_key, route_id: pdv.route_id }); }}>
                    Checkout
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {/* Quick actions */}
        <div className="grid grid-cols-2 gap-3">
          <Card className="cursor-pointer hover:bg-muted/50 transition-colors" onClick={() => navigate('/promotor/documentos')}>
            <CardContent className="p-4 text-center">
              <FileText className="h-6 w-6 mx-auto mb-1 text-primary" />
              <p className="text-sm font-medium">Documentos</p>
              {pendingDocs > 0 && <Badge variant="destructive" className="mt-1">{pendingDocs} pendentes</Badge>}
            </CardContent>
          </Card>
          <Card className="cursor-pointer hover:bg-muted/50 transition-colors" onClick={() => navigate('/promotor/agenda')}>
            <CardContent className="p-4 text-center">
              <Clock className="h-6 w-6 mx-auto mb-1 text-primary" />
              <p className="text-sm font-medium">Agenda</p>
              <p className="text-xs text-muted-foreground">{todayRoutes.length} rotas hoje</p>
            </CardContent>
          </Card>
        </div>

        {/* Punch button - only when has routes (no-routes scenario already has its own) */}
        {hasRoutesToday && (
        <Card className="overflow-hidden">
          <CardContent className="p-0">
            {punchGeoError && (
              <div className="border-b border-destructive/30 bg-destructive/8 p-4 space-y-2">
                <div className="flex items-start gap-3">
                  <div className="shrink-0 w-10 h-10 rounded-full bg-destructive/15 flex items-center justify-center">
                    <AlertTriangle className="h-5 w-5 text-destructive" />
                  </div>
                  <div className="flex-1 space-y-1">
                    <h4 className="text-sm font-bold text-destructive leading-tight">
                      {punchGeoError.title}
                    </h4>
                    <p className="text-[13px] font-medium leading-relaxed">
                      {punchGeoError.message}
                    </p>
                    <p className="text-[12px] text-destructive/90 leading-relaxed">
                      {punchGeoError.details?.hint}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0 -mt-1 -mr-1 h-8 w-8 p-0 text-muted-foreground hover:text-foreground hover:bg-muted"
                    onClick={() => setPunchGeoError(null)}
                    aria-label="Fechar aviso"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
                {!!punchGeoError.details?.distance_meters && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div className="rounded-lg border border-destructive/20 bg-background/70 p-2">
                      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Distância do local</p>
                      <p className="text-sm font-bold mt-0.5">
                        {punchGeoError.details.distance_meters >= 1000
                          ? `${(punchGeoError.details.distance_meters / 1000).toFixed(1).replace('.',',')} km`
                          : `${punchGeoError.details.distance_meters} m`}
                      </p>
                    </div>
                    <div className="rounded-lg border border-destructive/20 bg-background/70 p-2">
                      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Tipo de verificação</p>
                      <p className="text-sm font-bold mt-0.5">
                        {punchGeoError.details?.mode === 'polygon' ? 'Polígono (perímetro)' : `Raio (${punchGeoError.details?.radius_meters != null ? `${Number(punchGeoError.details.radius_meters)} m` : 'configurado'})`}
                      </p>
                    </div>
                  </div>
                )}
                <Button
                  variant="destructive"
                  size="sm"
                  className="w-full h-9 mt-1"
                  onClick={() => {
                    if (navigator.geolocation) {
                      navigator.geolocation.getCurrentPosition(
                        (p) => setCurrentPos({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
                        () => {},
                        { enableHighAccuracy: true, timeout: 6000 }
                      );
                    }
                    setPunchGeoError(null);
                    requestPunch();
                  }}
                >
                  <MapPin className="h-4 w-4 mr-1.5" /> Aproxime-se e tentar novamente
                </Button>
              </div>
            )}
            {isFacialActive && (
              <div className="flex items-center gap-2 px-3 py-2 bg-primary/10 border-b text-xs text-primary">
                <ScanFace className="h-4 w-4" />
                <span className="font-medium">Verificação facial ativa para ponto</span>
              </div>
            )}
            <Button
              onClick={requestPunch}
              disabled={!isPunchEligible || punchLoading || gpsStatus !== 'active' || (!canPunch && isOutsideSchedule)}
              className={`w-full h-20 rounded-none text-lg font-bold ${
                !canPunch && isOutsideSchedule
                  ? 'bg-muted text-muted-foreground cursor-not-allowed'
                  : 'bg-gradient-to-r from-primary to-primary/80 hover:from-primary/90 hover:to-primary/70'
              }`}
            >
              {punchLoading ? <Loader2 className="h-6 w-6 animate-spin mr-2" /> : isFacialActive ? <ScanFace className="h-6 w-6 mr-2" /> : <Clock className="h-6 w-6 mr-2" />}
              {!isPunchEligible
                ? '🔒 Ponto indisponível para este contrato'
                : !canPunch && isOutsideSchedule
                  ? '🔒 Fora do Horário'
                  : PUNCH_LABELS[getNextPunchType()] || 'Bater Ponto'}
            </Button>
            {!canPunch && isOutsideSchedule && (
              <div className="p-3 border-t bg-destructive/5 text-center">
                <p className="text-xs text-destructive font-medium">Ponto bloqueado fora do horário</p>
                <Button variant="link" size="sm" className="text-xs h-6 p-0" onClick={() => setOvertimeDialog(true)}>
                  Solicitar hora extra ao supervisor →
                </Button>
              </div>
            )}
            {todayPunches.length > 0 && (
              <div className="p-3 border-t space-y-1">
                <p className="text-xs font-medium text-muted-foreground">Registros de hoje:</p>
                {todayPunches.map((p: any) => (
                  <div key={p.id} className="flex items-center justify-between text-xs">
                    <span>{PUNCH_LABELS[p.punch_type] || p.punch_type}</span>
                    <span className="text-muted-foreground">
                      {format(new Date(p.punched_at), 'HH:mm')}
                      {p._local && <span className="ml-1 text-amber-600 dark:text-amber-400">• aguardando envio</span>}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
        )}

        {/* Notifications */}
        {notifications.length > 0 && (
          <Card>
            <CardHeader className="p-3 pb-2">
              <CardTitle className="text-sm flex items-center gap-2"><Bell className="h-4 w-4" /> Notificações</CardTitle>
            </CardHeader>
            <CardContent className="p-3 pt-0 space-y-2">
              {notifications.slice(0, 3).map((n: any) => (
                <div key={n.id} className="flex items-start gap-2 text-xs p-2 bg-muted/50 rounded-lg">
                  <CheckCircle2 className="h-3 w-3 text-primary mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="font-medium">{n.title}</p>
                    <p className="text-muted-foreground">{n.message}</p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Overtime Request Dialog */}
      <Dialog open={overtimeDialog} onOpenChange={setOvertimeDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-primary" /> Solicitar Hora Extra
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Seu horário de trabalho é <b>{scheduleStatus?.schedule_start || '--:--'} - {scheduleStatus?.schedule_end || '--:--'}</b>
              {scheduleStatus?.schedule_source && <span> ({scheduleStatus.schedule_source === 'JORNADA_GLOBAL' ? 'jornada global' : scheduleStatus.schedule_source.toLowerCase().replaceAll('_', ' ')})</span>}.
              Para registrar ponto fora desse horário, solicite autorização.
            </p>
            <div>
              <Label>Motivo *</Label>
              <Textarea
                value={otForm.reason}
                onChange={e => setOtForm(f => ({ ...f, reason: e.target.value }))}
                placeholder="Ex: Finalizar relatório urgente..."
                rows={3}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>Início previsto</Label>
                <Input type="time" value={otForm.requested_start} onChange={e => setOtForm(f => ({ ...f, requested_start: e.target.value }))} />
              </div>
              <div>
                <Label>Fim previsto</Label>
                <Input type="time" value={otForm.requested_end} onChange={e => setOtForm(f => ({ ...f, requested_end: e.target.value }))} />
              </div>
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-3">
            <Button variant="outline" onClick={() => setOvertimeDialog(false)}>Cancelar</Button>
            <Button onClick={handleOvertimeRequest} disabled={overtimeReq.isPending}>
              {overtimeReq.isPending ? 'Enviando...' : 'Enviar Solicitação'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* PDV Check-in Dialog */}
      <PostponeRouteDialog route={postponing} onClose={() => setPostponing(null)} />
      <Dialog open={showPdvCheckin} onOpenChange={(open) => { if (!open) { setShowPdvCheckin(false); setActionPdv(null); setPdvCheckinGeoError(null); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Store className="h-5 w-5 text-primary" /> Check-in da Loja
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Card className="border-primary/30 bg-primary/5">
              <CardContent className="p-3">
                <p className="text-sm font-medium">{actionPdv?.pdv_name}</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Tire uma foto da fachada da loja para iniciar seu trabalho neste PDV.
                </p>
              </CardContent>
            </Card>

            {pdvCheckinGeoError && (
              <Card className="border-destructive/60 bg-destructive/5 shadow-sm">
                <CardContent className="p-3 space-y-2">
                  <div className="flex items-start gap-2.5">
                    <div className="shrink-0 w-9 h-9 rounded-full bg-destructive/15 flex items-center justify-center">
                      <AlertTriangle className="h-4.5 w-4.5 text-destructive" />
                    </div>
                    <div className="flex-1 space-y-0.5">
                      <h5 className="text-sm font-bold text-destructive leading-tight">
                        {pdvCheckinGeoError.title}
                      </h5>
                      <p className="text-[13px] font-medium leading-relaxed">
                        {pdvCheckinGeoError.message}
                      </p>
                      <p className="text-[12px] text-destructive/90 leading-relaxed">
                        {pdvCheckinGeoError.details?.hint}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="shrink-0 -mt-1 -mr-1 h-7 w-7 p-0 text-muted-foreground hover:text-foreground hover:bg-muted"
                      onClick={() => setPdvCheckinGeoError(null)}
                      aria-label="Fechar aviso"
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  {!!pdvCheckinGeoError.details?.distance_meters && (
                    <div className="grid grid-cols-2 gap-2 pt-0.5">
                      <div className="rounded-md border border-destructive/20 bg-background/70 p-1.5">
                        <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Distância</p>
                        <p className="text-xs font-bold mt-0.5">
                          {pdvCheckinGeoError.details.distance_meters >= 1000
                            ? `${(pdvCheckinGeoError.details.distance_meters / 1000).toFixed(1).replace('.',',')} km`
                            : `${pdvCheckinGeoError.details.distance_meters} m`}
                        </p>
                      </div>
                      <div className="rounded-md border border-destructive/20 bg-background/70 p-1.5">
                        <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Verificação</p>
                        <p className="text-xs font-bold mt-0.5">
                          {pdvCheckinGeoError.details?.mode === 'polygon' ? 'Polígono' : `Raio (${pdvCheckinGeoError.details?.radius_meters != null ? `${Number(pdvCheckinGeoError.details.radius_meters)} m` : 'config'})`}
                        </p>
                      </div>
                    </div>
                  )}
                  <Button
                    variant="destructive"
                    size="sm"
                    className="w-full h-8 mt-0.5 text-xs"
                    onClick={() => {
                      setPdvCheckinGeoError(null);
                      setPdvCheckinPhoto('');
                    }}
                  >
                    <MapPin className="h-3.5 w-3.5 mr-1.5" /> Aproxime-se e tente novamente
                  </Button>
                </CardContent>
              </Card>
            )}

            <div className="space-y-2">
              <Label className="text-xs">Foto da Fachada (obrigatória)</Label>
              {pdvCheckinPhoto ? (
                <div className="space-y-2">
                  <LocalImage src={pdvCheckinPhoto} alt="Check-in" className="w-full rounded-lg border max-h-48 object-cover" />
                  <p className="text-xs text-muted-foreground text-center">
                    {pdvCheckinLoading ? 'Registrando check-in...' : 'Foto registrada. Enviando...'}
                  </p>
                </div>
              ) : punchGate.blocked ? (
                <Card className="border-destructive/40 bg-destructive/5">
                  <CardContent className="p-4 space-y-1">
                    <p className="text-sm font-semibold text-destructive flex items-center gap-2"><Clock className="h-4 w-4" /> {punchGate.title}</p>
                    <p className="text-xs text-muted-foreground">{punchGate.message}</p>
                  </CardContent>
                </Card>
              ) : (
                <CameraCapture
                  onCapture={(url) => {
                    setPdvCheckinPhoto(url);
                    if (actionPdv?.pdv_id) setTimeout(() => { void handlePdvCheckin(actionPdv.pdv_id, url, actionPdv.route_id); }, 0);
                  }}
                  watermark={{ pdvName: actionPdv?.pdv_name || '', brandName: '', promotorName: employee?.full_name, photoType: 'Check-in PDV' }}
                  customTokenGetter={() => localStorage.getItem('promotor_token')}
                  buttonLabel="Tirar foto da fachada da loja"
                  disabled={pdvCheckinLoading}
                />
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setShowPdvCheckin(false); setActionPdv(null); setPdvCheckinGeoError(null); }} disabled={pdvCheckinLoading}>Cancelar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* PDV Checkout Dialog */}
      <Dialog open={showPdvCheckout} onOpenChange={(open) => { if (!open) { setShowPdvCheckout(false); setActionPdv(null); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Store className="h-5 w-5 text-primary" /> Checkout da Loja
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Card className="border-primary/30 bg-primary/5">
              <CardContent className="p-3">
                <p className="text-sm font-medium">{actionPdv?.pdv_name}</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Todas as rotas foram concluídas. Faça o checkout para encerrar a visita.
                </p>
              </CardContent>
            </Card>

            <div className="space-y-2">
              <Label className="text-xs">Foto de saída (opcional)</Label>
              {pdvCheckoutPhoto ? (
                <div className="space-y-2">
                  <LocalImage src={pdvCheckoutPhoto} alt="Checkout" className="w-full rounded-lg border max-h-48 object-cover" />
                  <Button variant="outline" size="sm" onClick={() => setPdvCheckoutPhoto('')}>Tirar outra foto</Button>
                </div>
              ) : (
                <CameraCapture
                  onCapture={setPdvCheckoutPhoto}
                  watermark={{ pdvName: actionPdv?.pdv_name || '', brandName: '', promotorName: employee?.full_name, photoType: 'Checkout PDV' }}
                  customTokenGetter={() => localStorage.getItem('promotor_token')}
                  buttonLabel="Tirar foto de saída da loja"
                />
              )}
            </div>

            <div>
              <Label className="text-xs">Observação</Label>
              <Textarea rows={2} placeholder="Observações sobre a visita..." value={pdvCheckoutNotes} onChange={e => setPdvCheckoutNotes(e.target.value)} />
            </div>
          </div>
          <DialogFooter className="flex gap-2">
            <Button variant="outline" onClick={() => {
              if (actionPdv) handlePdvCheckout(actionPdv.pdv_id, actionPdv.slot_key, actionPdv.route_id);
            }} disabled={pdvCheckoutLoading}>
              Pular Foto
            </Button>
            <Button onClick={() => actionPdv && handlePdvCheckout(actionPdv.pdv_id, actionPdv.slot_key, actionPdv.route_id)} disabled={pdvCheckoutLoading || !pdvCheckoutPhoto}>
              {pdvCheckoutLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Finalizar Checkout
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Facial Verification Dialog for Punch & Check-in */}
      <FaceVerifyDialog
        open={showFaceVerify}
        onOpenChange={setShowFaceVerify}
        storedDescriptor={facialConfig?.descriptor || []}
        storedPhotoUrl={facialConfig?.photo_url}
        personName={employee?.full_name}
        threshold={facialConfig?.min_confidence || 70}
        onResult={(result) => {
          if (!actionPdv?.pdv_id) {
            handleFaceVerifyResult(result);
          } else {
            setShowFaceVerify(false);
            if (result.match) {
              setShowPdvCheckin(true);
            } else {
              toast({ title: 'Falha na verificação', description: 'Biometria facial não confere.', variant: 'destructive' });
            }
          }
        }}

      />

      <Dialog open={showQrScanner} onOpenChange={setShowQrScanner}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Escanear QR Code da Loja</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col items-center gap-4 py-4">
            <div className="w-full aspect-square bg-slate-900 rounded-2xl flex flex-col items-center justify-center relative overflow-hidden">
              {!qrLoading ? (
                <div className="text-center p-6 space-y-4">
                  <QrCode className="h-16 w-16 text-primary mx-auto opacity-50" />
                  <div className="space-y-2">
                    <p className="text-sm font-medium text-white">Posicione o código QR da loja</p>
                    <p className="text-xs text-slate-400">Aponte sua câmera para o código QR afixado na entrada do supermercado.</p>
                  </div>
                  <div className="pt-4">
                    <Button size="sm" onClick={() => handleQrScan('simulated-unit-id')}>
                      <Camera className="h-4 w-4 mr-2" /> Simular Leitura
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3">
                  <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  <p className="text-sm text-slate-300">Processando acesso...</p>
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" className="w-full" onClick={() => setShowQrScanner(false)} disabled={qrLoading}>
              Cancelar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!confirmPunch} onOpenChange={(o) => { if (!o) setConfirmPunch(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Confirmar ponto?</DialogTitle>
          </DialogHeader>
          {confirmPunch && (
            <div className="space-y-3 text-center">
              <p className="text-2xl font-bold">{PUNCH_LABELS[confirmPunch.type] || confirmPunch.type}</p>
              <p className="text-4xl font-bold tabular-nums">{format(confirmPunch.at, 'HH:mm')}</p>
              {(dailyAssignment?.pdv_name || availablePdvs[0]?.name) && (
                <p className="text-sm text-muted-foreground flex items-center justify-center gap-1">
                  <MapPin className="h-4 w-4" /> {dailyAssignment?.pdv_name || availablePdvs[0]?.name}
                </p>
              )}
              {todayPunches.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Última batida hoje: {PUNCH_LABELS[todayPunches[todayPunches.length - 1]?.punch_type] || todayPunches[todayPunches.length - 1]?.punch_type}
                  {todayPunches[todayPunches.length - 1]?.punched_at ? ` às ${format(new Date(todayPunches[todayPunches.length - 1].punched_at), 'HH:mm')}` : ''}
                </p>
              )}
              <p className="text-sm">Confira antes de confirmar. Depois de registrado, só o RH pode ajustar.</p>
            </div>
          )}
          <DialogFooter className="flex-row gap-2">
            <Button variant="outline" className="flex-1 h-12" onClick={() => setConfirmPunch(null)}>
              Cancelar
            </Button>
            <Button
              className="flex-1 h-12 font-bold"
              disabled={punchLoading}
              onClick={() => { setConfirmPunch(null); void handlePunch(); }}
            >
              Confirmar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PromotorLayout>
  );
}