import { newUuid } from "@/lib/new-uuid";
import { useMyPdvs } from "@/components/promotor/MyPdvs";
import { PostponeRouteDialog } from "@/components/promotor/PostponeRouteDialog";
import { useState, useMemo, useCallback, useEffect } from "react";
import { useOfflineSync } from "@/hooks/use-offline-sync";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { PromotorLayout } from "./PromotorLayout";
import { Card, CardContent } from "@/components/ui/card";
import { usePunchGate } from "@/lib/punch-gate";
import { api } from "@/lib/api";
import { db } from "@/lib/offline-db";
import { getPosition, getPositionNear } from "@/lib/get-position";
import { validatePdvLocation as validateRoutePdv } from "@/lib/geofence";
import { persistOfflineAction, recordLocalAction } from "@/lib/offline-actions";
import { type LocalAction } from "@/lib/offline-overlay";
import { waitForUploadedPhoto } from "@/lib/uploaded-photo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CameraCapture, type PhotoQualityConfig } from "@/components/promotor/CameraCapture";
import { FaceVerifyDialog } from "@/components/facial-recognition/FaceVerifyDialog";
import { LocalImage } from "@/components/promotor/LocalImage";
import { PhotoLightbox } from "@/components/merch/PhotoLightbox";
import {
  usePromotorRouteDetail, usePromotorCheckin, usePromotorCheckout,
  usePromotorUpdateExecution, usePromotorReportDamage, usePromotorReportRupture,
  usePromotorAddValidity, usePromotorReportDiscard,
  usePromotorSetPointType, usePromotorCategoryPhoto, usePromotorCategoryAfterPhoto,
  usePromotorRegisterExtraPoint,
} from "@/hooks/use-promotor-routes";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isTerminalCall } from "@/lib/offline-queue-rules";
import { routeProgress, describePending, photoKey, photoWasLost, type LocalEvidence } from "@/lib/route-pending";
import { forgetLocalEvidence, EVIDENCE_EVENT } from "@/lib/route-evidence";
import {
  MapPin, Camera, Check, AlertTriangle, Archive, Clock,
  CheckCircle2, Circle, Calendar as CalendarIcon, Trash2, Store, Info,
  Lock, Unlock, ChevronRight, ChevronDown, ChevronUp, Target, ImagePlus, Plus, ScanFace, Package, X,
} from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { logger } from "@/lib/logger";
import { SyncStatusIndicator } from "@/components/promotor/SyncStatusIndicator";
import { StockCountCard } from "@/components/promotor/StockCountCard";
import { useRouteStockCount } from "@/hooks/use-stock-count";
import { routeSlotKey, visitSlotKey, routeHasCheckin, evaluateCheckinWindow, currentSaoPauloMinutes } from "@/lib/route-slot";

// ===== Photo capture with Approve/Reject preview =====
function PhotoApprovalCapture({
  photos, onPhotosChange, min, isSending, onSubmit,
  cameraProps, label, accentColorClass = 'text-primary',
}: {
  photos: string[];
  onPhotosChange: (next: string[]) => void;
  min: number;
  allowExtras?: boolean; // ignored — kept for backward compatibility
  isSending: boolean;
  onSubmit: (photos: string[]) => void;
  cameraProps: any;
  label: string;
  submitLabel?: string; // ignored — kept for backward compatibility
  accentColorClass?: string;
}) {
  const reachedMin = photos.length >= min;
  const needsMore = photos.length < min;

  const handleCapture = (url: string) => {
    onPhotosChange([...photos, url]);
  };

  const removeAt = (i: number) => {
    onPhotosChange(photos.filter((_, idx) => idx !== i));
  };

  return (
    <div className="space-y-2">
      <Label className={`text-xs font-semibold flex items-center gap-1 ${accentColorClass}`}>
        <Camera className="h-3.5 w-3.5" /> {label}
      </Label>
      {min > 1 && (
        <p className="text-[10px] text-muted-foreground">
          {reachedMin ? `${photos.length}/${min} fotos registradas` : `Tire ${min} foto(s). Faltam ${min - photos.length}.`}
        </p>
      )}

      {/* Thumbnails */}
      {photos.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {photos.map((url, i) => (
            <div key={i} className="relative group">
              <LocalImage src={url} alt={`Foto ${i + 1}`} className="w-full h-20 rounded-lg border-2 border-green-500/40 object-cover" />
              <button
                onClick={() => removeAt(i)}
                className="absolute top-1 right-1 bg-destructive text-destructive-foreground rounded-full w-5 h-5 flex items-center justify-center text-[10px]"
                disabled={isSending}
              >✕</button>
              <div className="absolute bottom-1 left-1 bg-green-600 text-white rounded px-1 text-[9px] font-medium flex items-center gap-0.5">
                <Check className="h-2.5 w-2.5" /> {i + 1}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Camera (only while we still need more) */}
      {needsMore && (
        <CameraCapture
          {...cameraProps}
          onCapture={handleCapture}
          buttonLabel={photos.length === 0 ? 'Tirar foto' : `Tirar foto ${photos.length + 1}`}
        />
      )}

      {/* Confirmação explícita: o mínimo já foi atingido, mas o envio só
          acontece quando o promotor confirma — nada de disparo automático
          invisível que pode nunca completar sem feedback nenhum. */}
      {reachedMin && (
        <Button
          type="button"
          className="w-full h-11 bg-green-600 hover:bg-green-700 text-white"
          onClick={() => onSubmit(photos)}
          disabled={isSending}
        >
          {isSending ? (
            <>Enviando...</>
          ) : (
            <><Check className="h-4 w-4 mr-1.5" /> Confirmar {photos.length > 1 ? `${photos.length} fotos` : 'foto'}</>
          )}
        </Button>
      )}

    </div>
  );
}

const EXEC_STATUS_ICON: Record<string, any> = {
  pending: <Circle className="h-4 w-4 text-muted-foreground" />,
  in_progress: <Clock className="h-4 w-4 text-yellow-500" />,
  completed: <CheckCircle2 className="h-4 w-4 text-green-500" />,
};

type ActionType = 'validity' | 'rupture' | 'damage' | 'discard' | null;

// PDV checkout hook
const usePromotorPdvCheckout = () => {
  const { queueApiCall } = useOfflineSync();
  const checkout = (data: any) => {
    return queueApiCall({
      url: '/api/merch/promotor/pdv-checkout',
      method: 'POST',
      body: data,
      headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` }
    });
  };
  return { checkout };
};

// ===== Category Preparation Component =====
function CategoryPreparation({ category, catId, routeBrandId, categoryName, routeId, pdvName, brandName, promotorName, qualityConfig, minPhotos, photoMode, facialRequired, storedDescriptor, storedPhotoUrl, onUnlocked, onPointTypeSet, onCaptureOptimistic }: {
  category: any; catId: string; routeBrandId?: string; categoryName: string; routeId: string; pdvName: string; brandName: string; promotorName?: string; qualityConfig?: PhotoQualityConfig; minPhotos: number; photoMode?: 'before' | 'after' | 'both'; facialRequired?: boolean; storedDescriptor?: number[]; storedPhotoUrl?: string; onUnlocked: () => void; onPointTypeSet?: () => void; onCaptureOptimistic?: (url: string, type: string) => void;
}) {
  const setPointType = usePromotorSetPointType();
  const setCategoryPhoto = usePromotorCategoryPhoto();
  const [photos, setPhotos] = useState<string[]>([]);
  const [isSending, setIsSending] = useState(false);
  // Estado local: garante que o promotor avance mesmo sem internet / com rede ruim,
  // independentemente do backend confirmar o point_type.
  const [localPointTypeSet, setLocalPointTypeSet] = useState(false);
  const { queueApiCall } = useOfflineSync();
  const [showFaceVerify, setShowFaceVerify] = useState(false);
  const [pendingPointType, setPendingPointType] = useState<string | null>(null);


  // category may be null/undefined if no merch_execution_categories entry exists yet
  const hasPointType = !!category?.point_type || localPointTypeSet;
  const hasPhoto = !!category?.category_before_photo;
  const isUnlocked = !!category?.products_unlocked || (hasPointType && (hasPhoto || photoMode === 'after'));
  const photoCount = photos.length + (hasPhoto ? 1 : 0);
  const min = Math.max(1, minPhotos || 1);

  const handleSetPointType = (type: string, facialVerified = false) => {
    // If it's a 'natural' point type set by the effect, skip facial verification if it's already verified or if the user hasn't interacted yet.
    // However, the request asks that ON CLICKING it opens the camera.
    // Since 'natural' is auto-set, we only trigger facial on manual point type selection OR when entering the category.
    if (facialRequired && storedDescriptor && !facialVerified) {
      setPendingPointType(type);
      setShowFaceVerify(true);
      return;
    }


    logger.info(`Promotor selecionando tipo de ponto (offline-first): ${type}`, { routeId, catId, categoryName });

    // Se o modo for "after" (Somente Depois), já desbloqueamos os produtos imediatamente após escolher o tipo de ponto
    const shouldUnlockImmediately = photoMode === 'after';

    // Offline-first: a chamada SEMPRE vai para a fila (que sincroniza sozinha quando
    // houver rede). Assim, internet ruim ou ausente nunca travam o promotor.
    queueApiCall({
      url: `/api/merch/promotor/routes/${routeId}/categories/${catId}/point-type`,
      method: 'POST',
      body: {
        route_brand_id: routeBrandId,
        point_type: type,
        products_unlocked: shouldUnlockImmediately,
      },
      headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` },
    });

    setLocalPointTypeSet(true);
    if (shouldUnlockImmediately) onUnlocked();
    else onPointTypeSet?.();
  };

  const handleFaceVerifyResult = (result: { match: boolean; score: number; imageDataUrl: string }) => {
    setShowFaceVerify(false);
    if (result.match && pendingPointType) {
      if (pendingPointType === 'CAPTURE_AFTER_FACE') {
        handleUploadPhoto();
      } else {
        handleSetPointType(pendingPointType, true);
      }
      setPendingPointType(null);
    } else {
      toast.error("Reconhecimento facial falhou. Tente novamente.");
    }

  };


  const handleUploadPhoto = async (submittedPhotos?: string[]) => {
    const effective = submittedPhotos && submittedPhotos.length ? submittedPhotos : photos;
    if (effective.length < min) return toast.error(`É necessário enviar pelo menos ${min} foto(s) ANTES.`);
    setIsSending(true);
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 5000 })
      ).catch(() => null);

      const body = {
        route_brand_id: routeBrandId, 
        photo_url: effective[0], 
        photos: effective,
        latitude: pos?.coords.latitude, 
        longitude: pos?.coords.longitude,
      };

      // Estado local da categoria: sair e voltar (ou o app fechar) sem
      // internet não pode pedir a foto ANTES de novo.
      await db.offline_category_states.put({
        key: `category-before:${routeId}:${catId}:${routeBrandId || 'null'}`,
        accountKey: offlineAccountKey(),
        routeId,
        categoryId: catId,
        routeBrandId: routeBrandId || null,
        photoType: 'before',
        photoCount: effective.length,
        status: 'pending',
        updatedAt: Date.now(),
      }).catch(() => { /* a fila abaixo também é evidência */ });

      // Always use background queue for photo-related actions for performance
      await queueApiCall({
        url: `/api/merch/promotor/routes/${routeId}/categories/${catId}/photo`,
        method: 'POST',
        body: { ...body, routeId, catId },
        headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` },
        dependsOnUploadIds: effective.filter(photo => photo?.startsWith('local-file://')).map(photo => photo.replace('local-file://', ''))
      });
      
      await logger.info('category_advanced', {
        event_name: 'category_advanced', route_id: routeId, category_id: catId,
        category_name: categoryName, photo_type: 'category_before',
        local_id: effective[0]?.replace('local-file://', '') || null,
        online: navigator.onLine,
      });
      setPhotos([]);
      setIsSending(false);
      onCaptureOptimistic?.(effective[0], 'category_before');
      onUnlocked();
    } catch (e: any) {
      setIsSending(false);
      setPhotos([]);
      toast.error('Falha ao salvar a foto ANTES. A categoria permanece bloqueada; tente novamente.');
      await logger.error('category_blocked', { event_name: 'category_blocked', reason: e?.message, route_id: routeId, category_id: catId, category_name: categoryName, photo_type: 'category_before', online: navigator.onLine });
      logger.error('[CategoryPreparation] Falha ao enviar foto', { message: e?.message, routeId, catId });
    }
  };

  const handleAddPhoto = (url: string) => {
    setPhotos(prev => [...prev, url]);
  };

  const handleRemovePhoto = (index: number) => {
    setPhotos(prev => prev.filter((_, i) => i !== index));
  };

  // Auto-set point type to 'natural' by default — extra points are added via the dedicated "Registrar Ponto Extra" flow
  useEffect(() => {
    if (!isUnlocked && !hasPointType && !setPointType.isPending) {
      // For auto-setting, we bypass the facial verification state but the backend will still check.
      // However, to satisfy "al clicar ja libere a camera e faça o ponto com a facial",
      // we need the facial to trigger when the user interacts.
      handleSetPointType('natural', true);
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPointType, isUnlocked]);

  if (isUnlocked) return null;

  return (
    <Card className="border-primary/40 bg-primary/5">
      <CardContent className="p-4 space-y-4">
        {/* Tabs Antes / Depois */}
        <div className="grid grid-cols-2 gap-1 p-1 bg-muted rounded-lg">
          <div className="text-center py-1.5 rounded-md bg-primary text-primary-foreground text-xs font-semibold">
            📷 Foto Antes
          </div>
          <div className="text-center py-1.5 rounded-md text-xs font-medium text-muted-foreground/60 cursor-not-allowed flex items-center justify-center gap-1">
            <Lock className="h-3 w-3" /> Foto Depois
          </div>
        </div>

        {/* Bloco 1: Identification */}
        <div className="flex items-center gap-2 text-sm">
          <Target className="h-4 w-4 text-primary" />
          <div>
            <span className="font-bold">{categoryName}</span>
            <span className="text-muted-foreground ml-2">• {pdvName} • {brandName}</span>
          </div>
        </div>

        {/* Step indicator */}
        <div className="flex items-center gap-2 text-[11px] flex-wrap">
          {photoMode !== 'after' && (
            <>
              <div className={`flex items-center gap-1 px-2 py-0.5 rounded-full ${(hasPhoto || photos.length > 0) ? 'bg-green-500/20 text-green-700' : 'bg-yellow-500/20 text-yellow-700'}`}>
                {(hasPhoto || photos.length > 0) ? <CheckCircle2 className="h-3 w-3" /> : <span className="font-bold">1</span>}
                Foto{photoCount > 1 ? `s (${photoCount})` : ''}
              </div>
              <ChevronRight className="h-3 w-3 text-muted-foreground" />
            </>
          )}
          <div className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
            <Lock className="h-3 w-3" />
            Produtos
          </div>
        </div>

        {/* Bloco 3: Photos (multiple) */}
        {!hasPhoto && photoMode !== 'after' && (
          <PhotoApprovalCapture
            photos={photos}
            onPhotosChange={setPhotos}
            min={min}
            allowExtras={min > 1}
            isSending={isSending}
            onSubmit={(submittedPhotos) => {
              if (facialRequired && storedDescriptor) {
                setPendingPointType('CAPTURE_AFTER_FACE'); // Marker
                setShowFaceVerify(true);
                return;
              }
              handleUploadPhoto(submittedPhotos);
            }}
            cameraProps={{
              watermark: { pdvName, brandName, promotorName, categoryName, photoType: 'Categoria (antes)' },
              customTokenGetter: () => localStorage.getItem('promotor_token') || localStorage.getItem('auth_token'),
              qualityConfig,
              allowManualUpload: false,
            }}
            label="Foto da categoria (ANTES da execução)"
            submitLabel="Registrar e liberar produtos"
          />

        )}

        {/* Lock message */}
        <div className="flex items-center gap-2 p-2 rounded bg-destructive/10 text-destructive text-xs">
          <Lock className="h-4 w-4 flex-shrink-0" />
          <span>
            {photoMode === 'after'
              ? 'Liberando produtos...'
              : photos.length === 0 && !hasPhoto
                ? 'É necessário tirar a foto da categoria antes de acessar os produtos.'
                : 'Registre a(s) foto(s) para liberar os produtos.'}
          </span>
        </div>

        {showFaceVerify && storedDescriptor && (
          <FaceVerifyDialog
            open={showFaceVerify}
            onOpenChange={setShowFaceVerify}
            storedDescriptor={storedDescriptor}
            storedPhotoUrl={storedPhotoUrl}
            personName={promotorName}
            onResult={handleFaceVerifyResult}
          />
        )}
      </CardContent>
    </Card>
  );
}

// ===== Extra Point Photo Gate (no point type, only photo) =====
function ExtraPointPhotoGate({ catId, routeBrandId, categoryName, routeId, pdvName, brandName, promotorName, qualityConfig, onPhotoTaken, onCaptureOptimistic }: {
  catId: string; routeBrandId?: string; categoryName: string; routeId: string; pdvName: string; brandName: string; promotorName?: string; qualityConfig?: PhotoQualityConfig; onPhotoTaken: () => void; onCaptureOptimistic?: (url: string, type: string) => void;
}) {
  const [photos, setPhotos] = useState<string[]>([]);
  const [isSending, setIsSending] = useState(false);
  const { queueApiCall } = useOfflineSync();


  const handleUploadPhoto = async (submittedPhotos?: string[]) => {
    const effective = submittedPhotos && submittedPhotos.length ? submittedPhotos : photos;
    if (effective.length === 0) return toast.error('É necessário tirar pelo menos 1 foto do ponto extra.');
    setIsSending(true);
    try {
      const pos = await import('@/lib/photo-perf').then(m => m.getCachedGeolocation({ timeoutMs: 1500 })).catch(() => null);

      const body = {
        photo_type: 'extra_point',
        category_id: catId,
        route_brand_id: routeBrandId,
        exposure_point: 'extra',
        photo_url: effective[0],
        latitude: pos?.lat, longitude: pos?.lng,
      };

      await queueApiCall({
        url: `/api/merch/promotor/routes/${routeId}/photos`,
        method: 'POST',
        body,
        headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` },
        dependsOnUploadIds: effective.filter(photo => photo?.startsWith('local-file://')).map(photo => photo.replace('local-file://', ''))
      });
      
      setPhotos([]);
      setIsSending(false);
      onCaptureOptimistic?.(effective[0], 'extra_point');
      onPhotoTaken();
    } catch (e: any) {
      setIsSending(false);
      setPhotos([]);
      toast.error('Falha ao enviar a foto do ponto extra. Tire a foto novamente.');
      logger.error('[ExtraPointPhotoGate] Falha ao enviar foto', { message: e?.message, routeId, catId });
    }
  };


  return (
    <Card className="border-orange-400/40 bg-orange-50/50">
      <CardContent className="p-4 space-y-4">
        <div className="flex items-center gap-2 text-sm">
          <Target className="h-4 w-4 text-orange-600" />
          <div>
            <span className="font-bold">{categoryName}</span>
            <span className="text-muted-foreground ml-2">• {pdvName} • {brandName}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <div className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-green-500/20 text-green-700">
            <CheckCircle2 className="h-3 w-3" /> Ponto Extra
          </div>
          <ChevronRight className="h-3 w-3 text-muted-foreground" />
          <div className={`flex items-center gap-1 px-2 py-0.5 rounded-full ${photos.length > 0 ? 'bg-green-500/20 text-green-700' : 'bg-yellow-500/20 text-yellow-700'}`}>
            {photos.length > 0 ? <CheckCircle2 className="h-3 w-3" /> : <span className="font-bold">1</span>}
            Foto{photos.length > 1 ? `s (${photos.length})` : ''}
          </div>
          <ChevronRight className="h-3 w-3 text-muted-foreground" />
          <div className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
            <Lock className="h-3 w-3" /> Produtos
          </div>
        </div>

        <PhotoApprovalCapture
          photos={photos}
          onPhotosChange={setPhotos}
          min={1}
          allowExtras={false}
          isSending={isSending}
          onSubmit={handleUploadPhoto}
          cameraProps={{
            watermark: { pdvName, brandName, promotorName, categoryName, photoType: 'Ponto Extra' },
            customTokenGetter: () => localStorage.getItem('promotor_token') || localStorage.getItem('auth_token'),
            qualityConfig,
            allowManualUpload: false,
          }}
          label="Foto do Ponto Extra (obrigatória)"
          submitLabel="Confirmar e liberar produtos"
          accentColorClass="text-orange-700"
        />

        <div className="flex items-center gap-2 p-2 rounded-md bg-orange-100/50 text-orange-800 text-[11px]">
          <Camera className="h-4 w-4 flex-shrink-0" />
          <span>Tire a foto do ponto extra antes de acessar os produtos.</span>
        </div>
      </CardContent>
    </Card>
  );
}

// ===== Category After Photo Gate (required to close/complete category) =====
const newClientId = newUuid;

function offlineAccountKey(): string | null {
  const userId = localStorage.getItem('user_id') || localStorage.getItem('promotor_employee_id') || localStorage.getItem('employee_id');
  const organizationId = localStorage.getItem('organization_id') || localStorage.getItem('org_id') || '';
  const authDomain = localStorage.getItem('auth_type') || 'promotor';
  return userId ? `${authDomain}:${organizationId}:${userId}` : null;
}

function CategoryAfterPhotoGate({ catId, routeBrandId, categoryName, routeId, pdvName, brandName, promotorName, qualityConfig, minPhotos, beforePhotoUrl, afterOnly, onCompleted, onCaptureOptimistic }: {
  catId: string; routeBrandId?: string; categoryName: string; routeId: string; pdvName: string; brandName: string; promotorName?: string; qualityConfig?: PhotoQualityConfig; minPhotos: number; beforePhotoUrl?: string | null; afterOnly?: boolean; onCompleted: () => void; onCaptureOptimistic?: (url: string, type: string) => void;
}) {
  const setCategoryAfterPhoto = usePromotorCategoryAfterPhoto();
  const [photos, setPhotos] = useState<string[]>([]);
  const [isSending, setIsSending] = useState(false);
  const { isOnline, queueApiCall } = useOfflineSync();

  const min = Math.max(1, minPhotos || 1);

  const handleUpload = async (submittedPhotos?: string[]) => {
    const effective = submittedPhotos && submittedPhotos.length ? submittedPhotos : photos;
    if (effective.length < min) return toast.error(`É necessário enviar pelo menos ${min} foto(s) DEPOIS.`);
    setIsSending(true);
    try {
      const pos = await import('@/lib/photo-perf').then(m => m.getCachedGeolocation({ timeoutMs: 1500 })).catch(() => null);

      const body = {
        routeId, catId, route_brand_id: routeBrandId, photo_url: effective[0], photos: effective,
        latitude: pos?.lat, longitude: pos?.lng,
      };

      // A categoria é uma operação local única: registre o estado antes da
      // chamada da API. Assim reload, troca de tela e reconexão não fazem o
      // promotor fotografar novamente enquanto o upload aguarda a fila.
      const accountKey = (() => {
        const userId = localStorage.getItem('user_id') || localStorage.getItem('promotor_employee_id') || localStorage.getItem('employee_id');
        const organizationId = localStorage.getItem('organization_id') || localStorage.getItem('org_id') || '';
        const authDomain = localStorage.getItem('auth_type') || 'promotor';
        return userId ? `${authDomain}:${organizationId}:${userId}` : null;
      })();
      const stateKey = `category:${routeId}:${catId}:${routeBrandId || 'null'}`;
      await db.offline_category_states.put({
        key: stateKey,
        accountKey,
        routeId,
        categoryId: catId,
        routeBrandId: routeBrandId || null,
        photoType: 'after',
        photoCount: effective.length,
        status: 'pending',
        updatedAt: Date.now(),
      });

      await queueApiCall({
        url: `/api/merch/promotor/routes/${routeId}/categories/${catId}/after-photo`,
        method: 'POST',
        body,
        headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` },
        dependsOnUploadIds: effective.filter(photo => photo?.startsWith('local-file://')).map(photo => photo.replace('local-file://', ''))
      });

      await logger.info('category_advanced', {
        event_name: 'category_advanced', route_id: routeId, category_id: catId,
        category_name: categoryName, photo_type: 'category_after',
        local_id: effective[0]?.replace('local-file://', '') || null,
        online: navigator.onLine,
      });
      setPhotos([]);
      setIsSending(false);
      // Persiste a confirmação local: o upload e o POST podem estar aguardando
      // a sincronização offline mesmo depois que a tela for recarregada.
      try {
        const key = `promotor-after-photo:${routeId}:${catId}:${routeBrandId || 'null'}`;
        localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), count: effective.length }));
      } catch { /* armazenamento local indisponível */ }
      onCaptureOptimistic?.(effective[0], 'category_after');
      onCompleted();
    } catch (e: any) {
      setIsSending(false);
      setPhotos([]);
      toast.error('Falha ao salvar a foto DEPOIS. A categoria permanece bloqueada; tente novamente.');
      await logger.error('category_blocked', { event_name: 'category_blocked', reason: e?.message, route_id: routeId, category_id: catId, category_name: categoryName, photo_type: 'category_after', online: navigator.onLine });
      logger.error('[CategoryAfterPhotoGate] Falha ao enviar foto', { message: e?.message, routeId, catId });
    }
  };



  return (
    <Card className="border-green-500/40 bg-green-50/50 mt-2">
      <CardContent className="p-4 space-y-3">
        {/* Tabs Antes / Depois */}
        <div className={`grid ${afterOnly ? 'grid-cols-1' : 'grid-cols-2'} gap-1 p-1 bg-muted rounded-lg`}>
          {!afterOnly && (
            <div className="text-center py-1.5 rounded-md text-xs font-medium text-green-700 flex items-center justify-center gap-1">
              <CheckCircle2 className="h-3 w-3" /> Foto Antes
            </div>
          )}
          <div className="text-center py-1.5 rounded-md bg-green-600 text-white text-xs font-semibold">
            📷 Foto Depois
          </div>
        </div>

        <div className="flex items-center gap-2 text-sm">
          <Camera className="h-4 w-4 text-green-600" />
          <div>
            <span className="font-bold">{categoryName}</span>
            <Badge variant="secondary" className="ml-2 text-[9px] bg-green-100 text-green-700">Foto DEPOIS</Badge>
          </div>
        </div>

        {beforePhotoUrl && (
          <div className="space-y-1">
            <Label className="text-xs font-semibold text-primary">Foto ANTES já registrada</Label>
            <LocalImage
              src={beforePhotoUrl}
              alt="Foto antes da categoria"
              className="w-full h-24 rounded-lg border-2 border-primary/40 object-cover"
            />
          </div>
        )}

        <PhotoApprovalCapture
          photos={photos}
          onPhotosChange={setPhotos}
          min={min}
          allowExtras={min > 1}
          isSending={isSending || setCategoryAfterPhoto.isPending}
          onSubmit={handleUpload}
          cameraProps={{
            watermark: { pdvName, brandName, promotorName, categoryName, photoType: 'Categoria (depois)' },
            customTokenGetter: () => localStorage.getItem('promotor_token') || localStorage.getItem('auth_token'),
            qualityConfig,
            allowManualUpload: false,
          }}
          label="Foto da categoria DEPOIS da execução"
          submitLabel="Registrar fotos e concluir categoria"
          accentColorClass="text-green-700"
        />

        <div className="flex items-center gap-2 p-2 rounded-md bg-green-100/50 text-green-800 text-[11px]">
          <Camera className="h-4 w-4 flex-shrink-0" />
          <span>Foto DEPOIS obrigatória para concluir esta categoria.</span>
        </div>
      </CardContent>
    </Card>
  );
}

// ===== Painel de fotos extras da categoria (visualizar + adicionar mais) =====
function CategoryExtraPhotosPanel({
  routeId, catId, routeBrandId, photos, hasAnyAfter, hasAnyBefore, completed,
  unlockBeforeUrl, unlockAfterUrl,
  pdvName, brandName, promotorName, qualityConfig, onUploaded, photoMode = 'both',
}: {
  routeId: string; catId: string; routeBrandId?: string;
  /** Modo de fotos do checklist: "after" não oferece ANTES, "before" não oferece DEPOIS. */
  photoMode?: 'before' | 'after' | 'both';
  photos: any[]; hasAnyAfter: boolean; hasAnyBefore: boolean; completed: boolean;
  unlockBeforeUrl?: string | null; unlockAfterUrl?: string | null;
  pdvName: string; brandName: string; promotorName?: string;
  qualityConfig?: PhotoQualityConfig;
  onUploaded: (url?: string, type?: 'category_before' | 'category_after') => void;
}) {
  const { queueApiCall } = useOfflineSync();
  const [mode, setMode] = useState<'before' | 'after' | null>(null);
  const [newPhotos, setNewPhotos] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  // Índice da foto em visualização ampliada (lightbox). null = fechado.
  const [viewIdx, setViewIdx] = useState<number | null>(null);

  // Dedupe photos by photo_url (offline retries podem ter gerado duplicatas
  // no passado; aqui garantimos que a mesma URL nunca renderize duas vezes).
  const dedupeByUrl = (list: any[]) => {
    const seen = new Set<string>();
    const out: any[] = [];
    for (const p of list) {
      const key = p?.photo_url;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
    return out;
  };
  const beforePhotosRaw = dedupeByUrl(photos.filter((p: any) => p.photo_type === 'category_before'));
  const afterPhotosRaw = dedupeByUrl(photos.filter((p: any) => p.photo_type === 'category_after'));

  // Separa a foto de "desbloqueio" da categoria (a primeira, exibida como
  // "Foto da Categoria") das fotos ANTES/DEPOIS adicionais.
  const beforePrimary =
    beforePhotosRaw.find((p: any) => p.photo_url === unlockBeforeUrl) ||
    beforePhotosRaw[0] || null;
  const afterPrimary =
    afterPhotosRaw.find((p: any) => p.photo_url === unlockAfterUrl) ||
    afterPhotosRaw[0] || null;
  const beforePhotos = beforePhotosRaw.filter((p) => p !== beforePrimary);
  const afterPhotos = afterPhotosRaw.filter((p) => p !== afterPrimary);

  // Regra: só pode adicionar mais ANTES se o checklist pede ANTES e ainda NÃO começou fotos DEPOIS
  const canAddBefore = photoMode !== 'after' && !hasAnyAfter;
  // Adicionar mais DEPOIS: permitido, exceto em checklist "Somente Antes"
  const canAddAfter = photoMode !== 'before';

  const handleRemove = (i: number) => setNewPhotos((prev) => prev.filter((_, idx) => idx !== i));

  const handleCapture = (url: string) => {
    if (!mode) return;
    // Guard contra duplicidade se o CameraCapture disparar onCapture duas vezes.
    setNewPhotos((prev) => (prev.includes(url) ? prev : [...prev, url]));
    // Enfileira em background — NÃO bloqueia a UI. O promotor pode continuar
    // tirando fotos imediatamente; o upload segue pelo useOfflineSync.
    (async () => {
      try {
        const pos = await import('@/lib/photo-perf').then(m => m.getCachedGeolocation({ timeoutMs: 1500 })).catch(() => null);
        const lat = pos?.lat;
        const lng = pos?.lng;
        const type = mode === 'before' ? 'category_before' : 'category_after';
        const endpoint = mode === 'before' ? 'photo' : 'after-photo';
        
        await queueApiCall({
          url: `/api/merch/promotor/routes/${routeId}/categories/${catId}/${endpoint}`,
          method: 'POST',
          body: {
            route_brand_id: routeBrandId,
            photo_url: url,
            photos: [url],
            latitude: lat,
            longitude: lng,
            routeId, catId,
          },
          headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` },
          dependsOnUploadId: url.startsWith('local-file://') ? url.replace('local-file://', '') : undefined
        });
        toast.success('Foto adicionada');
        onUploaded(url, type);
      } catch {
        toast.error('Erro ao enviar foto');
      }
    })();
  };


  // Mescla otimista com URLs do servidor, sem duplicar.
  const serverBeforeUrls = new Set(beforePhotosRaw.map((p: any) => p.photo_url));
  const serverAfterUrls = new Set(afterPhotosRaw.map((p: any) => p.photo_url));
  const optimisticBefore = mode === 'before' ? newPhotos.filter((u) => !serverBeforeUrls.has(u)) : [];
  const optimisticAfter = mode === 'after' ? newPhotos.filter((u) => !serverAfterUrls.has(u)) : [];
  const totalBefore = beforePhotos.length + optimisticBefore.length;
  const totalAfter = afterPhotos.length + optimisticAfter.length;

  // Lista unificada de todas as fotos visualizáveis (Antes + Depois, incluindo
  // as primárias de desbloqueio/conclusão e as otimistas). Usada para o lightbox
  // com navegação anterior/próximo, permitindo ao promotor conferir o que há
  // em ANTES e DEPOIS.
  const allViewable: any[] = [
    ...(beforePrimary ? [beforePrimary] : []),
    ...beforePhotos,
    ...optimisticBefore.map((u) => ({ photo_url: u, photo_type: 'category_before' })),
    ...(afterPrimary ? [afterPrimary] : []),
    ...afterPhotos,
    ...optimisticAfter.map((u) => ({ photo_url: u, photo_type: 'category_after' })),
  ];
  const findViewIdx = (url: string) => allViewable.findIndex((p) => p.photo_url === url);

  return (
    <div className="mt-2 p-3 rounded-lg border border-dashed border-muted-foreground/30 bg-muted/20 space-y-3">
      <div className="space-y-2">
        {beforePrimary && (
          <div>
            <div className="text-[10px] font-semibold uppercase text-primary mb-1">🏷️ Foto da Categoria (Antes)</div>
            <div className="grid grid-cols-4 gap-1.5">
              <LocalImage src={beforePrimary.photo_url} alt="Foto da categoria" className="w-full h-16 rounded border-2 border-primary/50 object-cover cursor-pointer hover:opacity-80" onClick={() => setViewIdx(findViewIdx(beforePrimary.photo_url))} />
            </div>
          </div>
        )}
        {totalBefore > 0 && (
          <div>
            <div className="text-[10px] font-semibold uppercase text-muted-foreground mb-1">📷 Antes ({totalBefore})</div>
            <div className="grid grid-cols-4 gap-1.5">
              {beforePhotos.map((p: any, i: number) => (
                <LocalImage key={p.id || `b-${p.photo_url}`} src={p.photo_url} alt={`Antes ${i+1}`} className="w-full h-16 rounded border object-cover cursor-pointer hover:opacity-80" onClick={() => setViewIdx(findViewIdx(p.photo_url))} />
              ))}
              {optimisticBefore.map((u, i) => (
                <LocalImage key={`ob-${u}`} src={u} alt={`Antes nova ${i+1}`} className="w-full h-16 rounded border border-primary/40 object-cover ring-1 ring-primary/30 cursor-pointer hover:opacity-80" onClick={() => setViewIdx(findViewIdx(u))} />
              ))}
            </div>
          </div>
        )}
        {afterPrimary && (
          <div>
            <div className="text-[10px] font-semibold uppercase text-green-700 mb-1">🏁 Foto Final da Categoria (Depois)</div>
            <div className="grid grid-cols-4 gap-1.5">
              <LocalImage src={afterPrimary.photo_url} alt="Foto final da categoria" className="w-full h-16 rounded border-2 border-green-500/60 object-cover cursor-pointer hover:opacity-80" onClick={() => setViewIdx(findViewIdx(afterPrimary.photo_url))} />
            </div>
          </div>
        )}
        {totalAfter > 0 && (
          <div>
            <div className="text-[10px] font-semibold uppercase text-green-700 mb-1">✅ Depois ({totalAfter})</div>
            <div className="grid grid-cols-4 gap-1.5">
              {afterPhotos.map((p: any, i: number) => (
                <LocalImage key={p.id || `a-${p.photo_url}`} src={p.photo_url} alt={`Depois ${i+1}`} className="w-full h-16 rounded border border-green-500/40 object-cover cursor-pointer hover:opacity-80" onClick={() => setViewIdx(findViewIdx(p.photo_url))} />
              ))}
              {optimisticAfter.map((u, i) => (
                <LocalImage key={`oa-${u}`} src={u} alt={`Depois nova ${i+1}`} className="w-full h-16 rounded border border-green-500/60 object-cover ring-1 ring-green-500/40 cursor-pointer hover:opacity-80" onClick={() => setViewIdx(findViewIdx(u))} />
              ))}
            </div>
          </div>
        )}
        {!beforePrimary && !afterPrimary && totalBefore === 0 && totalAfter === 0 && (
          <p className="text-xs text-muted-foreground text-center">Nenhuma foto registrada ainda.</p>
        )}
      </div>

      {mode === null ? (
        <div className="flex flex-col gap-1.5">
          {canAddBefore && (
            <Button size="sm" variant="outline" onClick={() => setMode('before')} className="justify-start h-8">
              <ImagePlus className="h-3.5 w-3.5 mr-1.5" /> Adicionar mais fotos ANTES
            </Button>
          )}
          {canAddAfter && (
            <Button size="sm" variant="outline" onClick={() => setMode('after')} className="justify-start h-8 border-green-500/40 text-green-700 hover:bg-green-50">
              <ImagePlus className="h-3.5 w-3.5 mr-1.5" /> Adicionar mais fotos DEPOIS
            </Button>
          )}
          {!canAddBefore && hasAnyAfter && photoMode !== 'after' && (
            <p className="text-[10px] text-muted-foreground flex items-center gap-1">
              <Lock className="h-3 w-3" /> Não é possível adicionar fotos ANTES após iniciar as fotos DEPOIS.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label className="text-xs font-semibold">
              Adicionando {mode === 'before' ? 'ANTES' : 'DEPOIS'}
            </Label>
            <Button size="sm" variant="ghost" onClick={() => { setMode(null); setNewPhotos([]); }} disabled={sending} className="h-7 text-[11px]">Concluir</Button>
          </div>
          <CameraCapture
            watermark={{ pdvName, brandName, promotorName, photoType: mode === 'before' ? 'Categoria (antes - extra)' : 'Categoria (depois - extra)' }}
            customTokenGetter={() => localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}
            qualityConfig={qualityConfig}
            allowManualUpload={false}
            autoOpen={newPhotos.length === 0}
            onCapture={handleCapture}
            disabled={sending}
            buttonLabel={sending ? 'Enviando...' : (newPhotos.length === 0 ? 'Tirar foto' : `Tirar outra foto`)}
          />
        </div>

      )}

      {/* Visualização ampliada: clique em qualquer foto para conferir ANTES/DEPOIS */}
      {viewIdx !== null && allViewable[viewIdx] && (
        <PhotoLightbox
          photo={{ ...allViewable[viewIdx], pdv_name: pdvName, brand_name: brandName, promoter_name: promotorName }}
          onClose={() => setViewIdx(null)}
          onPrev={viewIdx > 0 ? () => setViewIdx((i) => (i! - 1)) : undefined}
          onNext={viewIdx < allViewable.length - 1 ? () => setViewIdx((i) => (i! + 1)) : undefined}
          typeLabels={{ category_before: 'Foto Antes', category_after: 'Foto Depois' }}
        />
      )}
    </div>
  );
}

export default function PromotorRota() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const { data: route, isLoading, refetch, error: routeError } = usePromotorRouteDetail(id);
  const checkin = usePromotorCheckin();
  const punchGate = usePunchGate();
  const checkout = usePromotorCheckout();
  const updateExec = usePromotorUpdateExecution();
  const { isOnline, isSyncing, queueApiCall } = useOfflineSync();
  const reportDamage = usePromotorReportDamage();
  const reportRupture = usePromotorReportRupture();
  const addValidity = usePromotorAddValidity();
  const reportDiscard = usePromotorReportDiscard();
  const pdvCheckout = usePromotorPdvCheckout();
  const registerExtraPoint = usePromotorRegisterExtraPoint();
  const [photoQualityConfig, setPhotoQualityConfig] = useState<PhotoQualityConfig | undefined>();
  const [activeBrandId, setActiveBrandId] = useState<string | null>(null);

  const [activeAction, setActiveAction] = useState<ActionType>(null);
  const [selectedExec, setSelectedExec] = useState<any>(null);
  const [actionForm, setActionForm] = useState<any>({});
  const [showCompleteRoute, setShowCompleteRoute] = useState(false);
  const [showPdvCheckout, setShowPdvCheckout] = useState(false);
  const [pdvCheckoutPhoto, setPdvCheckoutPhoto] = useState('');
  const [checkinPhotoUrl, setCheckinPhotoUrl] = useState('');
  const [checkinSubmitted, setCheckinSubmitted] = useState(false);
  const [checkinGeoError, setCheckinGeoError] = useState<{ title: string; message: string; details: any } | null>(null);
  const [punchOnCheckinOpen, setPunchOnCheckinOpen] = useState(false);

  // Vindo da Home logo após um check-in com entrada automática: exibe o aviso
  // de jornada iniciada uma vez e limpa o sinal da navegação.
  useEffect(() => {
    if ((location.state as any)?.punchOnCheckin === true) {
      setPunchOnCheckinOpen(true);
      navigate(location.pathname, { replace: true, state: {} });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  // Load photo quality config
  useEffect(() => {
    api<any>('/api/merch/photo-quality-config')
      .then(d => { if (d?.config) setPhotoQualityConfig(d.config); })
      .catch(() => { /* use defaults */ });
  }, []);

  const [routeCompletionResult, setRouteCompletionResult] = useState<any>(null);
  const [currentTime, setCurrentTime] = useState(new Date());
  const { data: myPdvs } = useMyPdvs();
  const [postponing, setPostponing] = useState(false);
  const [showExtraPointDialog, setShowExtraPointDialog] = useState<{ catId: string; categoryName: string } | null>(null);
  const [selectedExtraProducts, setSelectedExtraProducts] = useState<string[]>([]);
  const [showExtraPointCategoryPicker, setShowExtraPointCategoryPicker] = useState(false);
  const [extraGroupPhotos, setExtraGroupPhotos] = useState<Record<string, boolean>>({});
  const [optimisticBeforeUnlock, setOptimisticBeforeUnlock] = useState<Record<string, boolean>>({});
  const [optimisticAfterPhoto, setOptimisticAfterPhoto] = useState<Record<string, boolean>>({});
  const [optimisticPhotos, setOptimisticPhotos] = useState<any[]>([]);
  // IDs de execuções concluídas localmente que ainda estão na fila offline.
  const [offlineCompletedExecs, setOfflineCompletedExecs] = useState<Record<string, boolean>>({});

  const [expandedCategories, setExpandedCategories] = useState<Record<string, boolean>>({});
  const [extraPhotosOpen, setExtraPhotosOpen] = useState<Record<string, boolean>>({});
  const [showFaceVerify, setShowFaceVerify] = useState(false);
  const [faceVerifyAction, setFaceVerifyAction] = useState<'checkin' | 'checkout' | 'pdv_checkout' | null>(null);

  // Facial config
  const promotorToken = localStorage.getItem('promotor_token') || localStorage.getItem('auth_token');
  const { data: facialConfig } = useQuery({
    queryKey: ['promotor-facial-config'],
    queryFn: async () => {
      try {
        return await api<any>('/api/promotor/facial-config');
      } catch (err: any) {
        // Queda de rede não pode apagar a exigência de facial já salva.
        if (typeof err?.status !== 'number') throw err;
        return null;
      }
    },
    retry: false,
    staleTime: 300000,
  });

  const { data: faceEnrollment } = useQuery({
    queryKey: ['promotor-face-enrollment'],
    queryFn: async () => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const token = localStorage.getItem('promotor_token') || localStorage.getItem('auth_token');
      if (token) headers['Authorization'] = `Bearer ${token}`;
      const url = `${(import.meta.env.VITE_API_URL || '').replace(/\/$/, '')}/api/promotor/face-enrollment`;
      const res = await fetch(url, { headers });
      if (!res.ok) return null;
      return res.json();
    },
    staleTime: 300000,
  });

  const facialRequired = !!(facialConfig?.enabled && facialConfig?.use_for_attendance);
  const storedDescriptor = faceEnrollment?.descriptor;
  const storedPhotoUrl = faceEnrollment?.face_photo_url;
  const isFacialActiveCheckin = facialConfig?.enabled && 
    facialConfig?.use_for_checkin && 
    facialConfig?.has_enrollment && 
    facialConfig?.verification_enabled !== false;

  // Multi-brand support
  const isMultiBrand = route?.is_multi_brand && route?.route_brands?.length > 1;
  const routeBrands = route?.route_brands || [];
  // Rota de uma marca só: produto, foto e status gravados sem marca são dessa marca (igual ao servidor).
  const soloBrandId: string | null = routeBrands.length === 1 ? routeBrands[0].id : null;
  const currentBrand = useMemo(() => routeBrands.find((rb: any) => rb.brand_id === activeBrandId), [routeBrands, activeBrandId]);

  useEffect(() => {
    // Sem internet a atualização falha, mas a rota salva continua utilizável.
    if (routeError && !route) {
      logger.error('Erro ao carregar rota', { routeId: id, error: routeError });
      toast.error('Rota não encontrada ou erro ao carregar.');
      navigate('/promotor/home');
    }
  }, [routeError, route, id, navigate]);

  useEffect(() => {
    if (route && !isMultiBrand && !activeBrandId) {
      setActiveBrandId(route.brand_id);
    }
  }, [route, isMultiBrand, activeBrandId]);

  // Evita ciclo "volta para tela de check-in" ao abrir uma rota recém-check-inada
  // pela Home do promotor:
  //   1) se backend já retornou checkin_at / status=in_progress, marca submitted
  //   2) se tem pdv_visit com checkin_at na promotor-home c/ mesmo pdv, marca submitted
  //   3) senão apaga o cache stale de 30min e refaz fetch fresco do servidor
  useEffect(() => {
    if (!route || !id) return;
    if (route.checkin_at || route.status === 'in_progress' || route.status === 'completed') {
      setCheckinSubmitted(true);
      return;
    }
    try {
      const home = (qc.getQueryData(['promotor-home']) as any) || null;
      // A chave do payload é `pdv_visits` (snake_case) — ler `pdvVisits` nunca
      // encontrava nada e o gate de check-in ficava sempre falso.
      const homeVisits = Array.isArray(home?.pdv_visits) ? home.pdv_visits : [];
      // O check-in vale por SLOT: a visita das 07:00 não é a das 13:00, mesmo
      // no mesmo PDV.
      const homeRoutes = Array.isArray(home?.today_routes) ? home.today_routes : [];
      const homeCopy = homeRoutes.find((r: any) => String(r.id) === String(route.id));
      const alreadyCheckedInAtHome = routeHasCheckin(homeCopy || route, homeVisits, homeRoutes);
      if (alreadyCheckedInAtHome && route.pdv_id) {
        setCheckinSubmitted(true);
        return;
      }
    } catch {}
    // Atualiza sem apagar: offline, a rota salva é a única cópia.
    refetch().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (!id) return;
    const handleOfflineSyncFinished = () => {
      qc.invalidateQueries({ queryKey: ['promotor-route', id] });
      refetch().catch(() => {});
    };
    window.addEventListener('offline-sync-finished', handleOfflineSyncFinished);
    return () => window.removeEventListener('offline-sync-finished', handleOfflineSyncFinished);
  }, [id, qc, refetch]);

  // Timer to keep current time updated for min duration check
  useEffect(() => {
    if (route?.status === 'in_progress') {
      const timer = setInterval(() => setCurrentTime(new Date()), 10000);
      return () => clearInterval(timer);
    }
  }, [route?.status]);

  // Build category status map - filter by active brand if multi-brand
  const categoryStatusMap = useMemo(() => {
    const map: Record<string, any> = {};
    (route?.category_statuses || []).forEach((cs: any) => {
      // Create keys for both specific (with brand) and general category access
      const normalized = {
        ...cs,
        category_before_photo: cs.category_before_photo || cs.before_photo || null,
        category_after_photo: cs.category_after_photo || cs.after_photo || null,
      };
      const key = cs.route_brand_id ? `${cs.category_id}_${cs.route_brand_id}` : cs.category_id;
      map[key] = normalized;
    });
    return map;
  }, [route?.category_statuses]);

  const checklistType = useMemo(() => (isMultiBrand ? currentBrand?.checklist_type : route?.checklist_type) || 'standard', [isMultiBrand, currentBrand, route]);
  const isCheckinOnlyMode = checklistType === 'checkin_only';
  // Uma marca só de presença não dispensa as outras marcas da rota.
  const allCheckinOnly = isMultiBrand ? routeBrands.every((b: any) => b.checklist_type === 'checkin_only') : isCheckinOnlyMode;

  const requireStockCountRaw = useMemo(() => (isMultiBrand ? currentBrand?.require_stock_count : route?.require_stock_count) ?? false, [isMultiBrand, currentBrand, route]);
  const requireValidityCheckRaw = useMemo(() => (isMultiBrand ? currentBrand?.require_validity_check : route?.require_validity_check) ?? false, [isMultiBrand, currentBrand, route]);

  const requireStockCount = isCheckinOnlyMode ? false : requireStockCountRaw;
  const requireValidityCheck = isCheckinOnlyMode ? false : requireValidityCheckRaw;
  const canQuickCheck = !requireStockCount && !requireValidityCheck;

  // Stock count executions (Contagem de Saldo) for this route
  const { data: stockCountExecs = [] } = useRouteStockCount(id);
  const stockCountBlocking = useMemo(() => {
    if (allCheckinOnly) return [];
    return (stockCountExecs as any[]).filter((e: any) => {
      const resolved = e.status === 'completed' || e.status === 'justified' || e.status === 'postponed';
      return !resolved;
    });
  }, [stockCountExecs, allCheckinOnly]);




  // Filter executions by active brand
  const filteredExecs = useMemo(() => {
    if (!route?.executions) return [];
    if (!isMultiBrand || !activeBrandId) return route.executions;
    return route.executions.filter((e: any) => {
      if (e.route_brand_id) {
        const rb = routeBrands.find((b: any) => b.id === e.route_brand_id);
        return rb?.brand_id === activeBrandId;
      }
      return e.brand_id === activeBrandId;
    });
  }, [route?.executions, isMultiBrand, activeBrandId, routeBrands]);

  const groupedExecs = useMemo(() => {
    const groups: Record<string, { catId: string; execs: any[]; isExtraGroup?: boolean }> = {};
    // Cada cartão é uma categoria de uma marca, como o servidor confere. Duas
    // categorias com o mesmo nome (cadastro repetido, ou produto sem marca ao
    // lado de produto com marca) viravam um cartão só: a foto ia para uma e a
    // outra ficava cobrando foto para sempre. Agora a segunda vira "Nome (2)".
    const labelOf = new Map<string, string>();
    const usedLabels = new Set<string>();
    filteredExecs.forEach((e: any) => {
      // Na lista de marcas (nenhuma aberta) a marca entra na chave: sem isto,
      // duas marcas com a mesma categoria viravam um grupo só e a foto de uma
      // concluía os produtos da outra.
      const name = (e.category_name || 'Sem Categoria') + (isMultiBrand && !activeBrandId ? ` #${e.route_brand_id}` : '');
      const id = `${e.category_id ?? 'null'}_${e.route_brand_id || soloBrandId || 'null'}`;
      if (!labelOf.has(id)) {
        let label = name;
        for (let n = 2; usedLabels.has(label); n++) label = `${name} (${n})`;
        labelOf.set(id, label);
        usedLabels.add(label);
      }
      const baseCat = labelOf.get(id)!;
      if (e.exposure_point === 'extra') {
        const extraKey = `${baseCat} (Ponto Extra)`;
        if (!groups[extraKey]) groups[extraKey] = { catId: e.category_id, execs: [], isExtraGroup: true };
        groups[extraKey].execs.push(e);
      } else {
        if (!groups[baseCat]) groups[baseCat] = { catId: e.category_id, execs: [] };
        groups[baseCat].execs.push(e);
      }
    });
    return groups;
  }, [filteredExecs, isMultiBrand, activeBrandId, soloBrandId]);

  useEffect(() => {
    let cancelled = false;
    const restoreFromQueue = async () => {
      if (!id) return;
      const accountKey = (() => {
        const userId = localStorage.getItem('user_id') || localStorage.getItem('promotor_employee_id') || localStorage.getItem('employee_id');
        const organizationId = localStorage.getItem('organization_id') || localStorage.getItem('org_id') || '';
        const authDomain = localStorage.getItem('auth_type') || 'promotor';
        return userId ? `${authDomain}:${organizationId}:${userId}` : null;
      })();
      // Chamada recusada de vez não conta: a foto/produto não chegou ao servidor.
      const queuedCalls = (await db.pending_api_calls.toArray()).filter((c) => !isTerminalCall(c));
      const localExecs: Record<string, boolean> = {};
      for (const call of queuedCalls) {
        if (cancelled || call.accountKey !== accountKey) continue;
        const m = call.url.match(/\/promotor\/executions\/([^/]+)$/);
        if (!m || call.method !== 'PUT') continue;
        const body: any = call.body || {};
        if (body.status === 'completed' || body.checked === true) localExecs[m[1]] = true;
      }
      if (Object.keys(localExecs).length) {
        setOfflineCompletedExecs(prev => ({ ...localExecs, ...prev }));
      }
      const localStates = await db.offline_category_states
        .where('routeId').equals(id)
        .toArray();
      // Nada mais na fila desta categoria e o servidor, consultado depois do
      // envio, não tem a foto: ela se perdeu. Não finge que foi tirada.
      const lost = (kind: 'before' | 'after', catId: any, rbId: any, savedAt: number) => photoWasLost({
        savedAt,
        fetchedAt: route?._fetched_at,
        queued: queuedCalls.some((c) => c.accountKey === accountKey && c.url.endsWith(`/promotor/routes/${id}/categories/${catId}/${kind === 'after' ? 'after-photo' : 'photo'}`) &&
          ((c.body as any)?.route_brand_id || null) === (rbId || null)),
      });
      const restored: Record<string, boolean> = {};
      const restoredBefore: Record<string, boolean> = {};
      for (const state of localStates) {
        if (cancelled || state.accountKey !== accountKey || state.status === 'failed') continue;
        if (lost(state.photoType === 'before' ? 'before' : 'after', state.categoryId, state.routeBrandId, state.updatedAt)) continue;
        if (state.photoType === 'before') {
          restoredBefore[`${state.categoryId}_${state.routeBrandId || 'null'}`] = true;
          continue;
        }
        if (state.photoType !== 'after') continue;
        const key = `${state.categoryId}_${state.routeBrandId || 'null'}`;
        restored[key] = true;
        const group = Object.values(groupedExecs).find((item: any) =>
          item.catId === state.categoryId && (!state.routeBrandId || item.execs[0]?.route_brand_id === state.routeBrandId)
        );
        if (group) {
          const groupName = Object.keys(groupedExecs).find(name => groupedExecs[name] === group);
          if (groupName) restored[groupName] = true;
        }
      }
      const queuedPhotos: any[] = [];
      for (const call of queuedCalls) {
        if (cancelled || call.accountKey !== accountKey || !call.url.includes(`/promotor/routes/${id}/categories/`)) continue;
        const match = call.url.match(/\/categories\/([^/]+)\/(photo|after-photo)$/);
        if (!match) continue;
        const body: any = call.body || {};
        const photoType = match[2] === 'photo' ? 'category_before' : 'category_after';
        const urls: string[] = Array.isArray(body.photos) && body.photos.length ? body.photos : (body.photo_url ? [body.photo_url] : []);
        for (const url of urls) {
          if (url) queuedPhotos.push({ photo_url: url, photo_type: photoType, category_id: match[1], route_brand_id: body.route_brand_id || null });
        }
        if (match[2] === 'photo') {
          // Foto ANTES na fila: libera os produtos, não conta como DEPOIS.
          restoredBefore[`${match[1]}_${body.route_brand_id || 'null'}`] = true;
          continue;
        }
        const key = `${body.route_brand_id ? match[1] + '_' + body.route_brand_id : match[1]}`;
        restored[key] = true;
        // Também restaura a chave pelo nome do grupo visual, quando existir.
        const group = Object.values(groupedExecs).find((item: any) => item.catId === match[1] && (!body.route_brand_id || item.execs[0]?.route_brand_id === body.route_brand_id));
        if (group) {
          const groupName = Object.keys(groupedExecs).find(name => groupedExecs[name] === group);
          if (groupName) restored[groupName] = true;
        }
      }
    Object.keys(groupedExecs).forEach((key) => {
      const group = groupedExecs[key];
      const groupBrandId = group.execs[0]?.route_brand_id || 'null';
      const storageKey = `promotor-after-photo:${id}:${group.catId}:${groupBrandId}`;
      try {
        const marker = localStorage.getItem(storageKey);
        // O envio renova a hora em offline_category_states, não neste marcador.
        const sentAt = localStates.find((s) => s.key === `category:${id}:${group.catId}:${groupBrandId}`)?.updatedAt || 0;
        if (marker && !lost('after', group.catId, group.execs[0]?.route_brand_id, Math.max(sentAt, Number(JSON.parse(marker)?.savedAt) || 0))) {
          // O agrupamento visual usa o nome da categoria, enquanto as regras
          // globais usam categoryId_routeBrandId. Restaurar os dois formatos
          // evita que a foto local desapareça ao sair e reabrir a rota.
          restored[key] = true;
          restored[`${group.catId}_${groupBrandId}`] = true;
        }
      } catch { /* armazenamento local indisponível */ }
    });
      if (cancelled) return;
      if (Object.keys(restored).length) setOptimisticAfterPhoto(prev => ({ ...restored, ...prev }));
      if (Object.keys(restoredBefore).length) setOptimisticBeforeUnlock(prev => ({ ...restoredBefore, ...prev }));
      if (queuedPhotos.length) {
        setOptimisticPhotos(prev => {
          const seen = new Set(prev.map((p: any) => `${p.photo_type}|${p.photo_url}`));
          const add = queuedPhotos.filter((p) => !seen.has(`${p.photo_type}|${p.photo_url}`));
          return add.length ? [...prev, ...add] : prev;
        });
      }
    };
    void restoreFromQueue();
    return () => { cancelled = true; };
  }, [groupedExecs, id, isOnline, route?._fetched_at]);

  const productsWithExtraPoint = useMemo(() => {
    const set = new Set<string>();
    route?.executions?.forEach((e: any) => {
      if (e.exposure_point === 'extra') {
        set.add(`${e.category_id}_${e.product_id}`);
      }
    });
    return set;
  }, [route?.executions]);

  const persistedExtraPointPhotoKeys = useMemo(() => {
    const set = new Set<string>();
    route?.photos?.forEach((photo: any) => {
      const isExtraPointPhoto = photo.photo_type === 'extra_point' || photo.exposure_point === 'extra';
      if (!isExtraPointPhoto) return;
      set.add(`extra_${photo.category_id || 'null'}_${photo.route_brand_id || 'null'}`);
    });
    return set;
  }, [route?.photos]);

  // Photo-only mode: auto-complete pending products ONLY after the required
  // category photos (before/after according to checklist) have been registered.
  // This keeps progress tied to actual photos taken.
  useEffect(() => {
    if (!route?.executions?.length) return;
    Object.values(groupedExecs).forEach(({ catId, execs, isExtraGroup }) => {
      const routeBrandId = execs[0]?.route_brand_id;
      const categoryKey = `${catId}_${routeBrandId || 'null'}`;
      const catStatus = categoryStatusMap[categoryKey] || categoryStatusMap[catId];
      const rbConfig = routeBrands.find((b: any) => b.id === routeBrandId) || null;
      const source = rbConfig || (route as any);
      // Per-brand (ou rota): se contagem OU validade são exigidas, NÃO auto-completa.
      // Progresso tem que ser produto a produto via formulário do produto.
      const brandRequiresStock = !!source?.require_stock_count;
      const brandRequiresValidity = !!source?.require_validity_check;
      // Extra-point groups don't collect stock/validity — they are photo-only,
      // so the stock/validity guard should NOT block their auto-completion
      // (otherwise the route can never be concluded when a ponto extra is registered).
      if (!isExtraGroup && (brandRequiresStock || brandRequiresValidity)) return;

      const requireCategoryPhotos = source?.require_category_photos !== false;
      const photoMode = source?.category_photo_mode || 'both';

      let photosSatisfied = false;
      if (isExtraGroup) {
        const extraKey = `extra_${catId || 'null'}_${execs[0]?.route_brand_id || 'null'}`;
        photosSatisfied = !!extraGroupPhotos[extraKey] || persistedExtraPointPhotoKeys.has(extraKey);
      } else if (!requireCategoryPhotos) {
        photosSatisfied = true;
      } else {
        const hasBefore = !!catStatus?.category_before_photo;
        // O backend marca `completed` somente quando o mínimo configurado foi atingido.
        const minAfter = Math.max(1, parseInt(source?.min_category_photos_after, 10) || 1);
        const hasAfter = !!catStatus?.completed || (minAfter === 1 && !!catStatus?.category_after_photo) || !!optimisticAfterPhoto[categoryKey];
        if (photoMode === 'before') photosSatisfied = hasBefore;
        else if (photoMode === 'after') photosSatisfied = hasAfter;
        else photosSatisfied = hasBefore && hasAfter;
      }
      if (!photosSatisfied) return;

      execs.forEach((exec: any) => {
        if (exec.status !== 'completed' && !exec.has_rupture && !exec.has_damage) {
          saveExecution({ id: exec.id, status: 'completed', checked: true, qty_store: 0, qty_stock: 0 });
        }
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupedExecs, categoryStatusMap, extraGroupPhotos, persistedExtraPointPhotoKeys, optimisticAfterPhoto, isMultiBrand, routeBrands, route]);

  // Offline a marcação vai para a fila; antes ficava só na memória e sumia
  // quando o iOS encerrava o app.
  const saveExecution = ({ id: execId, ...body }: any) => {
    // Item de ponto extra criado no aparelho: o servidor ainda não o conhece,
    // então a atualização segue a fila, depois da criação.
    const localExtra = (route?.executions || []).some((e: any) => e.id === execId && e._pending_extra);
    if (isOnline && !localExtra) {
      updateExec.mutate({ id: execId, ...body }, { onError: (err: any) => toast.error(err.message) });
      return;
    }
    void queueApiCall({
      url: `/api/merch/promotor/executions/${execId}`,
      method: 'PUT',
      body,
      headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` },
    });
    qc.setQueryData(['promotor-route', id], (old: any) => old ? {
      ...old,
      executions: (old.executions || []).map((e: any) => e.id === execId ? { ...e, ...body } : e),
    } : old);
  };

  const handleCheckin = useCallback(async (photoOverride?: string) => {
    const effectivePhotoUrl = photoOverride || checkinPhotoUrl;
    if (!id) return;
    
    // Guarda contra múltiplos cliques (queueApiCall não expõe isPending)
    if ((handleCheckin as any)._running || checkinSubmitted) {
      logger.warn('[handleCheckin] Check-in já em andamento, ignorando duplicado');
      return;
    }
    (handleCheckin as any)._running = true;
    
    // Check if route is already in progress or completed
    if (route?.status === 'in_progress' || route?.status === 'completed') {
      (handleCheckin as any)._running = false;
      logger.warn('[handleCheckin] Rota já em andamento ou concluída, ignorando check-in duplicado', { 
        status: route?.status, 
        routeId: id 
      });
      return;
    }

    if ((route as any)?.require_checkin_photo !== false && !effectivePhotoUrl) {
      (handleCheckin as any)._running = false;
      toast.error('Esta rota exige foto obrigatória no check-in');
      return;
    }

    // Barreira de horário ANTES de qualquer foto/envio: se o promotor chegou
    // cedo demais, avisamos em português e não gastamos a foto.
    const windowEval = evaluateCheckinWindow(route, currentSaoPauloMinutes());
    if (windowEval.tooEarly && windowEval.message) {
      (handleCheckin as any)._running = false;
      logger.warn('[handleCheckin] Check-in bloqueado por janela de horário', { routeId: id });
      toast.error(windowEval.message, { duration: 10000 });
      return;
    }

    setCheckinGeoError(null);

    // 1) OBTÉM GPS E VALIDA GEODEFENCE ANTES MESMO DE PEDIR FACIAL —
    //    usuário não deve perder tempo com biometria se está longe do PDV/Sede.
    let pos: GeolocationPosition;
    try {
      // Leitura rápida sem internet costuma vir imprecisa e cair fora do raio:
      // se cair, o GPS é acompanhado mais um pouco antes de recusar.
      const rr = (route as any) || {};
      pos = await getPositionNear(
        (p) => validateRoutePdv({
          userLat: p.coords.latitude, userLng: p.coords.longitude,
          pdvLat: rr.pdv_lat, pdvLng: rr.pdv_lng, radiusMeters: rr.pdv_radius,
          polygon: rr.pdv_geofence_polygon || null,
        }).status !== 'outside',
        () => toast.info('Confirmando sua localização. Aguarde alguns segundos enquanto o GPS melhora a precisão.', { duration: 8000 }),
      );
    } catch (err: any) {
      // Sem GPS não há como provar a presença (o servidor recusaria depois).
      // Libera o botão e explica, em vez de travar o check-in em silêncio.
      (handleCheckin as any)._running = false;
      logger.error('[handleCheckin] Erro de GPS no check-in', { message: err?.message, routeId: id });
      toast.error(err.message, { duration: 10000 });
      return;
    }

    logger.info('[handleCheckin] Localização obtida para check-in', {
      routeId: id,
      lat: pos?.coords.latitude,
      lng: pos?.coords.longitude,
      accuracy: pos?.coords.accuracy,
    });

    if (pos) {
      try {
        const { validatePdvLocation, formatDistanceMeters } = await import('@/lib/geofence');
        const r = route as any || {};
        const preCheck = validatePdvLocation({
          userLat: pos.coords.latitude,
          userLng: pos.coords.longitude,
          pdvLat: r.pdv_lat,
          pdvLng: r.pdv_lng,
          radiusMeters: r.pdv_radius,
          polygon: r.pdv_geofence_polygon || null,
        });
        if (preCheck.status === 'outside') {
          const pdvType = r.pdv_type;
          const placeType = pdvType === 'sede' ? 'Sede' : (r.pdv_name || 'PDV');
          const distFormatted = formatDistanceMeters(preCheck.distance);
          const isPolygon = preCheck.mode === 'polygon';
          const modeLabel = isPolygon
            ? 'polígono geográfico (perímetro)'
            : (r.pdv_radius != null ? `raio de ${Number(r.pdv_radius)} m` : 'raio de alcance');
          const distText = distFormatted.label ? ` — você está a ${distFormatted.label}` : '';
          const msg = `Você precisa estar ${pdvType === 'sede' ? 'na Sede cadastrada' : `no PDV de destino da rota${r.pdv_name ? ` (${r.pdv_name})` : ''}`} dentro da área permitida para fazer o check-in.${distText}`;
          const hint = isPolygon
            ? 'Você está fora do perímetro (polígono geográfico) cadastrado para este local. Aproxime-se para concluir o check-in.'
            : `Você está fora do raio de alcance (em metros) cadastrado para este local. Verificação: ${modeLabel}. Aproxime-se do local para habilitar o check-in. Caso esteja impossibilitado, envie justificativa.`;
          setCheckinGeoError({
            title: '📍 Fora da área permitida',
            message: msg,
            details: {
              place_type: pdvType || 'pdv',
              place_name: r.pdv_name || null,
              mode: preCheck.mode,
              mode_hint: isPolygon ? 'Você está fora do perímetro (polígono geográfico) cadastrado para este local.' : 'Você está fora do raio de alcance (em metros) cadastrado para este local.',
              distance_meters: preCheck.distance,
              radius_meters: r.pdv_radius != null ? Number(r.pdv_radius) : null,
              user_coords: { latitude: pos.coords.latitude, longitude: pos.coords.longitude },
              accept_justification: true,
              hint,
              placeType,
            },
          });
          logger.warn('[handleCheckin] Pré-validação geo local reprovou ANTES de facial', { routeId: id, preCheck });
          toast.error(msg, { duration: 10000 });
          toast.error(hint, { duration: 10000 });
          (handleCheckin as any)._running = false;
          return;
        }
      } catch (e: any) {
        // não bloqueia por erro da importação; segue para validação do backend
        logger.warn('[handleCheckin] Pré-validação geo local falhou, seguindo para validação backend', { message: e?.message });
      }
    }

    // 2) Geolocalização OK (ou sem GPS para validar em modo offline):
    //    SÓ pede facial SE e SOMENTE SE passou pela etapa de GPS.
    if (isFacialActiveCheckin && faceVerifyAction !== 'checkin') {
      (handleCheckin as any)._running = false;
      setFaceVerifyAction('checkin');
      setShowFaceVerify(true);
      return;
    }
    setFaceVerifyAction(null);
    try {
      logger.info('[handleCheckin] Iniciando check-in da rota (após validação GPS OK)', { routeId: id, pdvName: route?.pdv_name });

      const body = {
        id,
        latitude: pos?.coords.latitude,
        longitude: pos?.coords.longitude,
        device: navigator.userAgent || 'Unknown Device',
        photo_url: effectivePhotoUrl || undefined,
        facial_verified: isFacialActiveCheckin || undefined,
      };
      const queueCheckin = async () => {
        const at = new Date().toISOString();
        await queueApiCall({
          url: `/api/merch/promotor/routes/${id}/checkin`,
          method: 'POST',
          body: { ...body, pdv_id: route?.pdv_id, offline_at: at },
          headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` },
          dependsOnUploadId: effectivePhotoUrl?.startsWith('local-file://') ? effectivePhotoUrl.replace('local-file://', '') : undefined
        });
        const action: LocalAction = { type: 'checkin', routeId: id, pdvId: route?.pdv_id, slotKey: routeSlotKey(route), timestamp: at, payload: { photoUrl: effectivePhotoUrl } };
        await recordLocalAction(qc, action);
        toast.success('Check-in salvo no aparelho. Será enviado quando houver internet.');
      };

      if (isOnline) {
        // Recusa do servidor NÃO pode cair na fila: a chamada morreria em
        // silêncio e o estado otimista marcaria a rota como iniciada sem
        // check-in gravado — travando o checkout com "faça o check-in".
        // Só a queda de rede (fetch lançou antes de qualquer resposta) usa
        // a fila offline.
        try {
          // A foto vai primeiro: o servidor não pode receber um endereço local.
          const uploadedPhoto = effectivePhotoUrl ? await waitForUploadedPhoto(effectivePhotoUrl) : undefined;
          if (uploadedPhoto === null) throw new Error('Foto ainda não enviada');
          const token = localStorage.getItem('promotor_token') || localStorage.getItem('auth_token') || '';
          const baseUrl = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
          const url = `${baseUrl}/api/merch/promotor/routes/${id}/checkin`;
          const response = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ ...body, photo_url: uploadedPhoto }),
          });
          let result: any = {};
          // 200 sem JSON não veio da API (portal de Wi-Fi): vai para a fila.
          try { result = await response.json(); } catch (parseError) { if (response.ok) throw parseError; }
          const errorCode = result?.error_code || result?.error || '';
          const details = result?.details || {};
          const isGeoError =
            result?.error === 'outside_geofence' ||
            errorCode === 'GEO_OUT_OF_RANGE' ||
            (typeof result?.error === 'string' && result.error.includes('área permitida'));

          // Falha de validação de localização: sem GPS (ou com a área do PDV
          // indisponível) não dá para confirmar a presença no local.
          if (!response.ok && (result?.error === 'location_required' || errorCode === 'LOCATION_REQUIRED')) {
            const msg = result?.message || 'Não foi possível validar sua localização para o check-in. Ative o GPS e tente novamente.';
            setCheckinGeoError({
              title: '📍 Localização indisponível',
              message: msg,
              details: { ...details, hint: 'Ative a localização do navegador e tente novamente.' },
            });
            toast.error(msg, { duration: 10000 });
            (handleCheckin as any)._running = false;
            return;
          }
          if (!response.ok && (result?.error === 'geofence_unavailable' || errorCode === 'GEO_VALIDATION_FAILED')) {
            const msg = result?.message || 'Não foi possível validar sua localização agora. Tente novamente em instantes.';
            toast.error(msg, { duration: 10000 });
            (handleCheckin as any)._running = false;
            return;
          }

          if (!response.ok && isGeoError) {
            const placeType = details.place_type === 'sede' ? 'Sede' : (details.place_name || 'PDV');
            const modeLabel = details.mode === 'polygon'
              ? 'polígono geográfico (perímetro)'
              : (details.radius_meters != null ? `raio de ${Number(details.radius_meters)} m` : 'raio de alcance');
            const distText = details.distance_meters != null
              ? ` — você está a ~${details.distance_meters >= 1000
                  ? `${(details.distance_meters/1000).toFixed(1).replace('.',',')} km`
                  : `${details.distance_meters} m`} do local`
              : '';
            const fullMsg = result?.message || `Você precisa estar no ${placeType} para fazer check-in.${distText}`;
            const hintMsg = details.mode_hint
              ? `${details.mode_hint} Aproxime-se para concluir o check-in.`
              : `Verificação: ${modeLabel}. Aproxime-se do local para habilitar o check-in.${details.accept_justification ? ' Caso esteja impossibilitado, envie justificativa.' : ''}`;
            setCheckinGeoError({ title: '📍 Fora da área permitida', message: fullMsg, details: { ...details, hint: hintMsg, placeType } });
            logger.warn('[handleCheckin] Check-in bloqueado por geofence', { routeId: id, details });
            toast.error(fullMsg, { duration: 10000 });
            toast.error(hintMsg, { duration: 10000 });
            (handleCheckin as any)._running = false;
            return;
          }
          if (!response.ok && (errorCode === 'OUTSIDE_TIME_WINDOW' || result?.error === 'outside_time_window')) {
            // Check-in feito cedo demais para o horário agendado da rota.
            const win = details || {};
            const fullMsg = result?.message || 'Fora do horário da rota. O check-in fica disponível a partir do horário agendado.';
            const withWindow = win.opens_at
              ? `${fullMsg} (janela: ${String(win.opens_at).slice(0, 5)} — ${String(win.closes_at || '').slice(0, 5)})`
              : fullMsg;
            logger.warn('[handleCheckin] Check-in bloqueado por janela de horário', { routeId: id, details: win });
            toast.error(withWindow, { duration: 10000 });
            const explicit = new Error(withWindow);
            (explicit as any)._geoHandled = true;
            (explicit as any)._serverRejected = true;
            throw explicit;
          }
          // Sucesso: se o tenant tem controle de ponto pelo check-in, exibe o
          // popup confirmando a batida de entrada (jornada iniciada).
          if (response.ok && result?.auto_punch?.type === 'entrada') {
            setPunchOnCheckinOpen(true);
          }

          if (!response.ok) {
            // Qualquer outra recusa do servidor (rota em status inválido,
            // justificativa pendente, etc.): mostra a mensagem do servidor e
            // NÃO marca a rota como iniciada.
            const serverMsg = result?.message
              || (result?.error === 'pending_justifications'
                ? 'Existem rotas anteriores em aberto. Justifique antes de iniciar uma nova.'
                : null)
              || `Não foi possível fazer o check-in (${response.status}).`;
            logger.warn('[handleCheckin] Check-in recusado pelo servidor', { routeId: id, status: response.status, result });
            toast.error(serverMsg, { duration: 10000 });
            const explicit = new Error(serverMsg);
            (explicit as any)._geoHandled = true;
            (explicit as any)._serverRejected = true;
            throw explicit;
          }
        } catch (e: any) {
          if (e?._serverRejected) {
            // Recusa do servidor: nada foi gravado. Não enfileira e não aplica
            // o estado otimista — o promotor precisa ver o motivo e refazer.
            throw e;
          }
          if (e?.message && (
            e.message.includes('área permitida') ||
            e.message.includes('GEO_OUT_OF_RANGE') ||
            e.message.includes('outside_geofence')
          )) {
            throw e;
          }
          // Queda de rede de verdade (o fetch lançou antes de responder): aí
          // sim a chamada vai para a fila. Qualquer resposta do servidor
          // (response.ok ou não) já foi tratada acima e nunca chega aqui.
          logger.warn('[handleCheckin] Chamada síncrona falhou, caindo para queueApiCall', { error: e?.message });
          await queueCheckin();
        }
      } else {
        await queueCheckin();
      }
      // Removed toast per user request

      // Otimista offline: marcar rota como in_progress no cache para UI funcionar sem rede
      const nowIso = new Date().toISOString();
      const lat = pos?.coords.latitude ?? null;
      const lng = pos?.coords.longitude ?? null;
      qc.setQueryData(['promotor-route', id], (old: any) => old ? {
        ...old,
        status: 'in_progress',
        checkin_at: nowIso,
        checkin_latitude: lat,
        checkin_longitude: lng,
        checkin_device: navigator.userAgent || 'Unknown Device',
        checkin_photo_url: effectivePhotoUrl || old.checkin_photo_url,
      } : old);

      // Otimista: atualizar today_routes e pdv_visits na Home
      qc.setQueryData(['promotor-home'], (old: any) => {
        if (!old) return old;
        const todayRoutes = (old.today_routes || []).map((r: any) =>
          r.id === id ? { ...r, status: 'in_progress', checkin_at: nowIso } : r
        );
        const pdvVisits = [...(old.pdv_visits || [])];
        const visitIdx = pdvVisits.findIndex((v: any) => v.pdv_id === route?.pdv_id && !v.checkin_at);
        if (visitIdx >= 0) {
          pdvVisits[visitIdx] = {
            ...pdvVisits[visitIdx],
            checkin_at: nowIso,
            checkin_latitude: lat,
            checkin_longitude: lng,
            status: 'active',
          };
        }
        return { ...old, today_routes: todayRoutes, pdv_visits: pdvVisits };
      });

      // Otimista: atualizar agenda
      qc.setQueryData(['promotor-agenda'], (old: any) => {
        if (!Array.isArray(old)) return old;
        return old.map((r: any) =>
          r.id === id ? { ...r, status: 'in_progress', checkin_at: nowIso } : r
        );
      });

      // Otimista: libera a UI imediatamente para o promotor seguir o trabalho
      // sem esperar o refetch (a chamada de check-in é processada em background).
      setCheckinSubmitted(true);
      // We still want to refetch the route data to show updated status,
      // but we do it immediately without waiting for the checkin call to finish.
      // The backend check-in usually takes care of the status.
      setTimeout(() => refetch(), 1000);
    } catch (err: any) {
      (handleCheckin as any)._running = false;
      // Recusa do servidor já avisou o motivo acima (toast específico com a
      // explicação): não repetir a mensagem genérica em cima.
      if (err?._serverRejected) return;
      logger.error('[handleCheckin] Erro fatal no check-in', { message: err.message, routeId: id }, err);
      toast.error(err.message || 'Não foi possível realizar o check-in');
    }
  }, [id, checkin, route, checkinPhotoUrl, isFacialActiveCheckin, faceVerifyAction, isOnline, queueApiCall, refetch, checkinSubmitted, qc]);

  // O que falta na rota, com a mesma regra do servidor, somando o que já foi
  // feito no aparelho e ainda está na fila.
  const localEvidence = useMemo<LocalEvidence>(() => ({
    completedExecs: offlineCompletedExecs,
    beforeUnlocked: optimisticBeforeUnlock,
    afterDone: optimisticAfterPhoto,
    extraPhotos: extraGroupPhotos,
    photos: optimisticPhotos,
  }), [offlineCompletedExecs, optimisticBeforeUnlock, optimisticAfterPhoto, extraGroupPhotos, optimisticPhotos]);
  const progress = useMemo(() => routeProgress(route, localEvidence), [route, localEvidence]);

  /** Mostra o que falta e abre a marca. Devolve true quando há pendência. */
  const warnPending = (list: typeof progress.pending) => {
    if (!list.length) return false;
    toast.error(`Ainda falta concluir: ${describePending(list)}.`, { duration: 10000 });
    setShowCompleteRoute(false);
    const rb = isMultiBrand && routeBrands.find((b: any) => b.id === list[0].route_brand_id);
    if (rb) setActiveBrandId(rb.brand_id);
    return true;
  };

  // O servidor recusou uma foto ou a conclusão: apaga o "já fiz" deste aparelho
  // para a categoria voltar a pedir a foto.
  useEffect(() => {
    const onForget = (ev: Event) => {
      const { routeId, pending } = (ev as CustomEvent).detail || {};
      if (String(routeId) !== String(id) || !Array.isArray(pending)) return;
      const keys = (kind: string) => new Set(pending.filter((p: any) => p.kind === kind).map((p: any) => photoKey(p.category_id, p.route_brand_id)));
      const before = keys('before'), after = keys('after'), extra = keys('extra');
      const without = (drop: Set<string>, prefix = '') => (prev: Record<string, boolean>) =>
        Object.fromEntries(Object.entries(prev).filter(([k]) => !drop.has(prefix && k.startsWith(prefix) ? k.slice(prefix.length) : k)));
      setOptimisticBeforeUnlock(without(before));
      setOptimisticAfterPhoto(without(after));
      setExtraGroupPhotos(without(extra, 'extra_'));
      setOptimisticPhotos((prev) => prev.filter((p: any) => {
        const k = photoKey(p.category_id, p.route_brand_id);
        return !((p.photo_type === 'category_before' && before.has(k)) || (p.photo_type === 'category_after' && after.has(k)));
      }));
      if (pending.some((p: any) => p.kind === 'products' || p.kind === 'extra')) setOfflineCompletedExecs({});
      void refetch();
    };
    window.addEventListener(EVIDENCE_EVENT, onForget);
    return () => window.removeEventListener(EVIDENCE_EVENT, onForget);
  }, [id, refetch]);

  const handleCompleteRoute = useCallback(async () => {
    if (!id) return;
    // Toda conclusão passa por aqui, com ou sem internet.
    if (warnPending(progress.pending)) return;
    if (stockCountBlocking.length > 0) {
      toast.error(`Contagem de estoque obrigatória pendente em ${stockCountBlocking.length} marca(s).`, { duration: 10000 });
      setShowCompleteRoute(false);
      return;
    }
    if (isFacialActiveCheckin && faceVerifyAction !== 'checkout') {
      setFaceVerifyAction('checkout');
      setShowFaceVerify(true);
      return;
    }
    setFaceVerifyAction(null);

    // O checkout responde se o checkout DA LOJA já está liberado neste horário
    // (can_checkout_pdv / remaining_routes_at_pdv / pdv_checkout_message).
    // Offline a chamada vai para a fila e não há resposta para ler — aí o
    // promotor só descobre o estado ao voltar para a Home.
    let slotCheckout: { canCheckout: boolean; remaining: number; message?: string } | null = null;
    let checkoutRejected: string | null = null;
    // Recusa por check-in ausente: a tela precisa oferecer o botão de refazer.
    let needsCheckinRecovery = false;

    let savedOffline = false;
    const queueCheckout = () => { savedOffline = true; return queueApiCall({
      url: `/api/merch/promotor/routes/${id}/checkout`,
      method: 'POST',
      body: { notes: actionForm.notes, pdv_id: route?.pdv_id, offline_at: new Date().toISOString() },
      headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` }
    }); };

    // Com check-in ou fotos desta rota ainda na fila, o checkout entra atrás.
    const hasQueued = (await db.pending_api_calls.toArray())
      .some(c => !isTerminalCall(c) && (c.url.includes(`/promotor/routes/${id}/`) || c.url.includes('/promotor/executions/')));

    if (isOnline && !hasQueued) {
      try {
        const token = localStorage.getItem('promotor_token') || localStorage.getItem('auth_token') || '';
        const baseUrl = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
        const response = await fetch(`${baseUrl}/api/merch/promotor/routes/${id}/checkout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ notes: actionForm.notes }),
        });
        let result: any = {};
        // 200 sem JSON não veio da API (portal de Wi-Fi): vai para a fila.
          try { result = await response.json(); } catch (parseError) { if (response.ok) throw parseError; }
        if (!response.ok) {
          // A chamada direta não passa pela fila: se o servidor recusou, o
          // checkout NÃO aconteceu (ex.: contagem de estoque pendente) e o
          // promotor precisa saber — antes a fila marcava a operação como
          // falha sem ninguém ver.
          const isMissingCheckin =
            result?.error === 'checkin_required' ||
            (result?.error_code || '') === 'CHECKIN_REQUIRED';
          const baseMsg = result?.message || result?.error || `Erro na requisição (${response.status})`;
          // check-in ausente: dito em linguagem de ação, com o botão que
          // resolve (o promotor completa o check-in e conclui de novo).
          checkoutRejected = isMissingCheckin
            ? `${baseMsg} Toque em "Refazer check-in" abaixo para registrar sua presença e concluir a rota.`
            : baseMsg;
          needsCheckinRecovery = isMissingCheckin;
          if (Array.isArray(result?.pending) && result.pending.length) {
            await forgetLocalEvidence(id, result.pending);
            warnPending(result.pending);
            checkoutRejected = '';
          }
          logger.warn('[handleCompleteRoute] Checkout recusado pelo servidor', { routeId: id, status: response.status, result });
        } else if (typeof result?.can_checkout_pdv === 'boolean') {
          slotCheckout = {
            canCheckout: !!result.can_checkout_pdv,
            remaining: Number(result.remaining_routes_at_pdv || 0),
            message: result.pdv_checkout_message,
          };
        }
      } catch (e: any) {
        // Rede caiu no meio da chamada: não dá para saber se passou — mantém o
        // comportamento antigo de mandar para a fila (que mostra a falha).
        logger.warn('[handleCompleteRoute] Checkout síncrono falhou, caindo para a fila', { error: e?.message });
        await queueCheckout();
      }
    } else {
      await queueCheckout();
    }

    if (checkoutRejected !== null) {
      // Recusa do servidor: nada foi concluído, então não marca otimista nem
      // navega — o promotor corrige o pendente e tenta de novo.
      if (checkoutRejected) toast.error(checkoutRejected, { duration: 10000 });
      if (needsCheckinRecovery) {
        // Abre a tela de check-in de volta para o promotor refazer a
        // presença (com GPS) e concluir a rota em seguida.
        setCheckinSubmitted(false);
        (handleCheckin as any)._running = false;
        qc.setQueryData(['promotor-route', id], (old: any) => old ? {
          ...old,
          status: 'scheduled',
          checkin_at: null,
        } : old);
        await refetch().catch(() => {});
      }
      return;
    }

    // Concluir a ROTA não é o mesmo que fazer o CHECKOUT DA LOJA.
    // O checkout da loja tem foto obrigatória e é feito em handlePdvCheckout.
    // Marcar checkout_at aqui fazia a rota sumir como "aguardando checkout"
    // e fechava a visita sem a foto de checkout.
    const nowIso = new Date().toISOString();
    if (savedOffline) {
      await persistOfflineAction({
        type: 'route_completed',
        routeId: id,
        pdvId: route?.pdv_id || null,
        slotKey: routeSlotKey(route),
        timestamp: nowIso,
        payload: { notes: actionForm.notes || null },
      }).catch((e) => logger.warn('[handleCompleteRoute] Falha ao persistir conclusão offline', { error: e?.message }));
    }
    qc.setQueryData(['promotor-route', id], (old: any) => old ? {
      ...old,
      status: 'completed',
      checkout_at: old.checkout_at || null,
      completed_at: nowIso,
      progress_pct: 100,
      completion_notes: actionForm.notes || old.completion_notes,
    } : old);

    qc.setQueryData(['promotor-home'], (old: any) => {
      if (!old) return old;
      const todayRoutes = (old.today_routes || []).map((r: any) =>
        r.id === id ? { ...r, status: 'completed', checkout_at: r.checkout_at || null, progress_pct: 100, executed_by_other: false } : r
      );
      // Não fecha pdv_visits: ainda falta o checkout da loja (com foto).
      return { ...old, todayRoutes, today_routes: todayRoutes };
    });

    qc.setQueryData(['promotor-agenda'], (old: any) => {
      if (!Array.isArray(old)) return old;
      return old.map((r: any) =>
        r.id === id ? { ...r, status: 'completed', checkout_at: r.checkout_at || null, progress_pct: 100 } : r
      );
    });

    // Optimistically update UI and redirect immediately
    setShowCompleteRoute(false);
    navigate('/promotor/home');

    // Avisa o promotor se ainda faltam rotas NESTE horário neste PDV — o
    // checkout da loja fica travado até a última rota do slot ser concluída.
    if (slotCheckout) {
      if (slotCheckout.canCheckout) {
        toast.success('Rota concluída. Agora faça o checkout da loja (foto de checkout).', { duration: 8000 });
      } else {
        toast.error(
          slotCheckout.message ||
            `Ainda existem ${slotCheckout.remaining} rota(s) neste horário neste PDV. O checkout da loja será liberado após a última.`,
          { duration: 9000 }
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, actionForm.notes, navigate, isFacialActiveCheckin, faceVerifyAction, isOnline, queueApiCall, qc, route?.pdv_id, progress, stockCountBlocking, isMultiBrand, routeBrands]);

  const handlePdvCheckout = useCallback(async () => {
    if (!route?.pdv_id) return;
    if (isFacialActiveCheckin && faceVerifyAction !== 'pdv_checkout') {
      setFaceVerifyAction('pdv_checkout');
      setShowFaceVerify(true);
      return;
    }
    setFaceVerifyAction(null);
    try {
      const pos = await getPosition().catch(() => null);
      const checkoutAt = new Date().toISOString();

      // A foto do checkout normalmente ainda é uma referência local (o
      // upload real ainda não terminou) neste momento — antes, o checkout
      // inteiro ficava preso na fila esperando o upload, então o PDV só
      // aparecia como finalizado no sistema depois que a foto terminasse de
      // subir. Agora o checkout é enviado na hora (com photo_url vazio se a
      // foto ainda não subiu) e a foto é anexada depois, separadamente,
      // assim que o upload terminar — sem travar o promotor.
      const hasPendingPhoto = !!pdvCheckoutPhoto?.startsWith('local-file://');

      const authHeaders = { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` };

      // O checkout encerra UM slot: com rotas das 07:00 e das 13:00 no mesmo
      // PDV, cada horário fecha a sua própria visita.
      const slotKey = routeSlotKey(route);

      await queueApiCall({
        url: '/api/merch/promotor/pdv-checkout',
        method: 'POST',
        body: {
          pdv_id: route.pdv_id,
          slot_time: slotKey,
          route_id: route.id,
          latitude: pos?.coords.latitude,
          longitude: pos?.coords.longitude,
          photo_url: hasPendingPhoto ? undefined : (pdvCheckoutPhoto || undefined),
          notes: actionForm.pdv_notes,
          offline_at: checkoutAt,
        },
        headers: authHeaders,
      });

      if (hasPendingPhoto) {
        await queueApiCall({
          url: '/api/merch/promotor/pdv-checkout/photo',
          method: 'POST',
          body: { pdv_id: route.pdv_id, slot_time: slotKey, photo_url: pdvCheckoutPhoto, offline_at: checkoutAt },
          headers: authHeaders,
          dependsOnUploadId: pdvCheckoutPhoto!.replace('local-file://', ''),
        });
      }

      // Otimista offline: fechar PDV no cache para Home não mostrar mais como ativo
      const nowIso = new Date().toISOString();
      qc.setQueryData(['promotor-home'], (old: any) => {
        if (!old) return old;
        const pdvVisits = (old.pdv_visits || []).map((v: any) =>
          (v.pdv_id === route.pdv_id && visitSlotKey(v) === slotKey)
            ? { ...v, checkout_at: nowIso, status: 'completed' }
            : v
        );
        // Loja aberta por um colega: aqui só existe o checkout.
        if (!pdvVisits.some((v: any) => v.pdv_id === route.pdv_id && visitSlotKey(v) === slotKey)) {
          pdvVisits.push({ id: `local-checkout-${route.pdv_id}`, pdv_id: route.pdv_id, slot_time: slotKey, slot_key: slotKey, checkin_at: null, checkout_at: nowIso, status: 'completed' });
        }
        return { ...old, pdv_visits: pdvVisits };
      });
      await persistOfflineAction({
          type: 'pdv_checkout',
          routeId: route.id,
          pdvId: route.pdv_id,
          slotKey,
          timestamp: nowIso,
          payload: { photoUrl: pdvCheckoutPhoto || null },
        }).catch((e) => logger.warn('[handlePdvCheckout] Falha ao persistir checkout offline', { error: e?.message }));
      if (!isOnline) {
        toast.success('Checkout registrado offline. Aguardando sinal para sincronizar.', { duration: 6000 });
      }

      setShowPdvCheckout(false);
      navigate('/promotor/home');
    } catch (err: any) {
      toast.error(err.message || 'Erro no checkout do PDV');
    }
  }, [route?.pdv_id, pdvCheckout, pdvCheckoutPhoto, actionForm, navigate, isOnline, queueApiCall, qc]);

  const handleOpenProduct = useCallback((exec: any) => {
    const routeBrandId = exec.route_brand_id;
    const categoryKey = `${exec.category_id}_${routeBrandId || 'null'}`;
    const catStatus = categoryStatusMap[categoryKey] || categoryStatusMap[exec.category_id];
    
    // Check checklist settings for this brand
    const rb = routeBrands.find((b: any) => b.id === routeBrandId) || null;
    const requireCategoryPhotos = (rb || route as any)?.require_category_photos !== false;
    const photoMode = (rb || route as any)?.category_photo_mode || 'both';
    const hasCategoryAccess = !!catStatus?.products_unlocked || !!catStatus?.category_before_photo || !!optimisticBeforeUnlock[categoryKey] || (photoMode === 'after' && !!catStatus?.point_type);
    
    if (requireCategoryPhotos && !hasCategoryAccess) {
      toast.error('Finalize a etapa de preparação da categoria antes de executar produtos.');
      return;
    }
    setSelectedExec(exec);
    setActionForm({
      qty_store: exec.qty_store || 0,
      qty_stock: exec.qty_stock || 0,
      expiry_date: exec.nearest_expiry_date ? String(exec.nearest_expiry_date).slice(0, 10) : '',
      val_qty_store: exec.nearest_expiry_qty_store ?? 0,
      val_qty_stock: exec.nearest_expiry_qty_stock ?? 0,
      product_observation: exec.observation ?? '',
      discard_photo_url: '',
    });
    setActiveAction(null);
  }, [categoryStatusMap, optimisticBeforeUnlock]);

  // 3 fontes de verdade para needsCheckin (evita "volta para tela de check-in"):
  //   (1) status do backend (scheduled/confirmed → candidata a precisa)
  //   (2) checkin_at populado na própria rota → já check-inou
  //   (3) submitted otimista OU pdv_visit em promotor-home com checkin_at → já check-inou
  const needsCheckin = useMemo(() => {
    if (!route) return false;
    const statusNeeds = route.status === 'scheduled' || route.status === 'confirmed';
    if (!statusNeeds) return false;
    if (route.checkin_at) return false;
    if (checkinSubmitted) return false;
    try {
      const home = (qc.getQueryData(['promotor-home']) as any) || null;
      // `pdv_visits` (snake_case) é a chave real do payload; `pdvVisits` nunca
      // existiu. E a visita precisa ser do MESMO SLOT da rota.
      const homeVisits = Array.isArray(home?.pdv_visits) ? home.pdv_visits : [];
      const homeRoutes = Array.isArray(home?.today_routes) ? home.today_routes : [];
      const homeCopy = homeRoutes.find((r: any) => String(r.id) === String(route.id));
      if (routeHasCheckin(homeCopy || route, homeVisits, homeRoutes)) return false;
    } catch {}
    return true;
  }, [route, checkinSubmitted, qc]);

  // Janela de horário da rota — usada para BLOQUEAR o check-in (e esconder a
  // foto) antes que o promotor gaste a foto à toa.
  const checkinWindowEval = useMemo(
    () => (route ? evaluateCheckinWindow(route, currentSaoPauloMinutes()) : null),
    [route]
  );
  const checkinBlockedByTime = !!checkinWindowEval?.tooEarly;

  // O progresso do backend permanece em 0% enquanto a foto e a chamada da
  // categoria aguardam a internet. O hook precisa ficar antes dos retornos
  // condicionais para preservar a ordem de hooks do React.
  const brandLocalProgress = useMemo(() => {
    const result: Record<string, number> = {};
    for (const rb of routeBrands) {
      const local = progress.brands[rb.id];
      // Conta produtos e fotos. Antes contava só produtos, e a marca aparecia
      // em 100% (liberando a conclusão) com foto faltando.
      result[rb.id || rb.brand_id] = Math.max(Math.floor(Number(rb.progress_pct || 0)), local?.pct ?? 0);
    }
    return result;
  }, [routeBrands, progress]);

  const localProgress = Math.max(Math.floor(Number(route?.progress_pct || 0)), progress.pct);

  if (isLoading) return <PromotorLayout><div className="flex items-center justify-center h-64"><div className="animate-spin h-8 w-8 border-2 border-primary border-t-transparent rounded-full" /></div></PromotorLayout>;
  if (!route) return <PromotorLayout><div className="text-center py-12 text-muted-foreground">Rota não encontrada</div></PromotorLayout>;

  const isActive = route.status === 'in_progress' || route.status === 'completed' || !!route.checkin_at || !needsCheckin;
  const isCompleted = route.status === 'completed';
  // Adiar a rota inteira: só antes de ter produto feito.
  const canPostpone = !!myPdvs?.enabled && ['scheduled', 'confirmed', 'changed', 'in_progress'].includes(route.status)
    && !(route.executions || []).some((e: any) => e.status === 'completed' || offlineCompletedExecs[e.id]);
  // Foto de check-in: padrão do checklist é obrigatória. Só liberamos sem foto quando o flag vier explicitamente false.
  const requireCheckinPhoto = (route as any)?.require_checkin_photo !== false;

  // Multi-brand: show brand selection screen after check-in
  const showBrandSelector = isMultiBrand && isActive && !activeBrandId;

  const categoriesBlock = (isActive && (!isMultiBrand || activeBrandId)) ? (
          <div className="space-y-4">
            {isCheckinOnlyMode ? (
              <Card className="border-emerald-300/60 bg-emerald-50/60">
                <CardContent className="p-5 text-center space-y-3">
                  <div className="w-14 h-14 rounded-full bg-emerald-100 mx-auto flex items-center justify-center">
                    <CheckCircle2 className="h-8 w-8 text-emerald-600" />
                  </div>
                  <div>
                    <h3 className="font-bold text-emerald-900">
                      {isMultiBrand && currentBrand?.brand_name ? `${currentBrand.brand_name} · ` : ''}
                      Checklist de Presença
                    </h3>
                    <p className="text-sm text-emerald-800 mt-1">
                      Este checklist é apenas para confirmar sua presença no PDV.
                      Não são necessários produtos, estoque, validade ou fotos de categorias.
                    </p>
                  </div>
                  <div className="flex flex-col items-center gap-1 text-[11px] text-emerald-700 pt-1">
                    <p className="flex items-center gap-1">
                      <CheckCircle2 className="h-3 w-3" /> Check-in realizado
                    </p>
                    <p className="text-muted-foreground text-[10px]">
                      Ao finalizar a rota abaixo, sua visita será registrada.
                    </p>
                  </div>
                </CardContent>
              </Card>
            ) : (
            <>
            {(() => {
              const stockBrandId = isMultiBrand ? activeBrandId : route?.brand_id;
              const stockBrandName = isMultiBrand ? (currentBrand?.brand_name || route.brand_name) : route?.brand_name;
              return stockBrandId && route?.pdv_id ? (
                <StockCountCard
                  routeId={id!}
                  brandId={stockBrandId}
                  brandName={stockBrandName}
                  pdvId={route.pdv_id}
                  promoterId={route.promoter_id || route.promotor_id || route.employee_id || ''}
                />
              ) : null;
            })()}
            {Object.entries(groupedExecs).map(([category, { catId, execs, isExtraGroup }]) => {
              const routeBrandId = execs[0]?.route_brand_id;
              const categoryKey = `${catId}_${routeBrandId || 'null'}`;
              const catStatus = categoryStatusMap[categoryKey] || categoryStatusMap[catId];
              
              // Use checklist settings if available
              const rb = routeBrands.find((b: any) => b.id === routeBrandId) || (isMultiBrand ? routeBrands.find((b: any) => b.brand_id === activeBrandId) : null) || null;
              const photoMode = (rb || route as any)?.category_photo_mode || 'both';
              const requireCategoryPhotos = (rb || route as any)?.require_category_photos !== false;
              
              const extraPhotoKey = `extra_${catId || 'null'}_${routeBrandId || 'null'}`;
              const hasExtraPhoto = !!extraGroupPhotos[extraPhotoKey] || persistedExtraPointPhotoKeys.has(extraPhotoKey);
              
              // Unlocked depends on photoMode:
              // if 'after', products_unlocked comes from point-type selection
              // if 'before' or 'both', products_unlocked comes from before-photo upload
              const anyExecDone = execs.some((e: any) => e.status !== 'pending');
              const hasBeforeUnlock = !!catStatus?.products_unlocked || !!catStatus?.category_before_photo || !!optimisticBeforeUnlock[categoryKey];
              const isLocked = requireCategoryPhotos 
                ? (isExtraGroup ? (!hasExtraPhoto && !anyExecDone) : !hasBeforeUnlock) 
                : false;
                
              // Se o modo for "Só Depois" e já tiver selecionado o tipo de ponto, liberamos os produtos mesmo se o backend ainda não marcou products_unlocked
              const effectivelyLocked = isLocked && !(photoMode === 'after' && catStatus?.point_type);
                
              const doneCount = execs.filter((e: any) => e.status === 'completed').length;
              const allProductsDone = doneCount === execs.length && execs.length > 0;
              const afterPhotoKey = `${catId}_${routeBrandId || 'null'}`;
              const minAfterPhotos = Math.max(1, parseInt((rb || route as any)?.min_category_photos_after, 10) || 1);
              const afterPhotoCount = new Set(
                [...(route?.photos || []), ...optimisticPhotos]
                  .filter((p: any) =>
                    (p.category_id || null) === (catId || null) &&
                    (p.route_brand_id || soloBrandId || null) === (routeBrandId || soloBrandId || null) &&
                    p.photo_type === 'category_after'
                  )
                  .map((p: any) => p.photo_url)
                  .filter(Boolean)
              ).size;
              const hasAfterPhoto = !!catStatus?.completed || (minAfterPhotos === 1 && !!catStatus?.category_after_photo) || !!optimisticAfterPhoto[afterPhotoKey] || afterPhotoCount >= minAfterPhotos;
              const accordionKey = categoryKey;
              const isCompletedCategory = hasAfterPhoto;
              
              const photoOnlyMode = !requireStockCount && !requireValidityCheck;
              const readyForAfterPhoto =
                allProductsDone ||
                execs.length === 0 ||
                (photoOnlyMode && !effectivelyLocked) ||
                (photoMode === 'after' && !effectivelyLocked);

              // Show after photo gate when products are done OR photo-only checklist asks only after-photo
              const needsAfterPhoto = requireCategoryPhotos && 
                readyForAfterPhoto && 
                !effectivelyLocked && 
                !hasAfterPhoto && 
                (photoMode === 'both' || photoMode === 'after');


              // Visual state: active = unlocked & not completed; locked = needs photo; done = after photo taken
              const isActiveCategory = !effectivelyLocked && !isCompletedCategory && (isExtraGroup ? hasExtraPhoto : hasBeforeUnlock);
              const wrapperClass = isCompletedCategory
                ? 'border-green-500/30 bg-green-500/5'
                : isActiveCategory
                  ? 'border-primary ring-2 ring-primary/40 bg-primary/5 shadow-md shadow-primary/10'
                  : effectivelyLocked
                    ? 'border-dashed border-muted-foreground/30 bg-muted/30 opacity-70'
                    : 'border-border bg-card';

              return (

                <div key={category} className={`rounded-xl border p-3 transition-all ${wrapperClass}`}>
                  {isActiveCategory && (
                    <div className="flex items-center gap-1.5 mb-2 text-[10px] font-bold uppercase tracking-wider text-primary">
                      <span className="inline-block h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
                      Categoria em andamento
                    </div>
                  )}
                  {/* Category preparation for normal groups */}
                  {effectivelyLocked && !isExtraGroup && (
                    <CategoryPreparation
                      category={catStatus}
                      catId={catId}
                      routeBrandId={routeBrandId}
                      categoryName={category}
                      routeId={id!}
                      pdvName={route.pdv_name}
                      brandName={currentBrand?.brand_name || route.brand_name}
                      promotorName={route.promoter_name}
                      qualityConfig={photoQualityConfig}
                      photoMode={photoMode}
                      minPhotos={Math.max(1, parseInt((rb || route as any)?.min_category_photos_before, 10) || 1)}
                      onUnlocked={() => {
                        setOptimisticBeforeUnlock(prev => ({ ...prev, [categoryKey]: true }));
                        // O card já reage ao estado otimista acima; o refetch atrasado
                        // serve só para atualizar campos que só existem no servidor
                        // (ex.: progress_pct da rota/marca), sem sobrescrever a UI
                        // otimista antes da chamada enfileirada ter chance de processar.
                        setTimeout(() => refetch(), 1000);
                      }}
                      onPointTypeSet={() => { /* offline-first state handled in component */ }}
                      facialRequired={facialRequired}
                      storedDescriptor={storedDescriptor}
                      storedPhotoUrl={storedPhotoUrl}
                      onCaptureOptimistic={(url, type) => setOptimisticPhotos(prev => [...prev, { photo_url: url, photo_type: type, category_id: catId, route_brand_id: routeBrandId }])}

                    />
                  )}

                  {/* Extra group: only needs photo, no point type */}
                  {isExtraGroup && !hasExtraPhoto && (
                    <ExtraPointPhotoGate
                      catId={catId}
                      routeBrandId={routeBrandId}
                      categoryName={category}
                      routeId={id!}
                      pdvName={route.pdv_name}
                      brandName={currentBrand?.brand_name || route.brand_name}
                      promotorName={route.promoter_name}
                      qualityConfig={photoQualityConfig}
                      onPhotoTaken={() => {
                        setExtraGroupPhotos(prev => ({ ...prev, [extraPhotoKey]: true }));
                        setTimeout(() => refetch(), 1000);
                      }}
                      onCaptureOptimistic={(url, type) => setOptimisticPhotos(prev => [...prev, { photo_url: url, photo_type: type, category_id: catId, route_brand_id: routeBrandId }])}
                    />
                  )}

                  {/* Category header */}
                  <div
                    className={`flex items-center justify-between mb-2 rounded-md px-2 py-1.5 transition-colors ${isCompletedCategory ? 'cursor-pointer' : ''}`}
                    onClick={isCompletedCategory ? () => setExpandedCategories(prev => ({ ...prev, [accordionKey]: !prev[accordionKey] })) : undefined}
                  >
                    <div className="flex items-center gap-2">
                      {hasAfterPhoto ? <CheckCircle2 className="h-4 w-4 text-green-600" /> : isExtraGroup ? <Target className="h-4 w-4 text-orange-600" /> : (requireCategoryPhotos && effectivelyLocked) ? <Lock className="h-4 w-4 text-muted-foreground" /> : <Unlock className="h-4 w-4 text-primary" />}
                      <h3 className={`text-sm font-bold ${isActiveCategory ? 'text-primary' : ''}`}>{category}</h3>
                      {hasAfterPhoto && (
                        <Badge variant="secondary" className="text-[9px] bg-green-100 text-green-700">✅ OK</Badge>
                      )}
                      {isExtraGroup && !hasAfterPhoto ? (
                        <Badge variant="secondary" className="text-[9px] bg-orange-100 text-orange-700 border-orange-300">🎯 Extra</Badge>
                      ) : !hasAfterPhoto && catStatus?.point_type && (
                        <Badge variant="outline" className="text-[9px]">
                          {catStatus.point_type === 'natural' ? '📍 Natural' : '🎯 Extra'}
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {!isExtraGroup && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-[10px]"
                          onClick={(e) => { e.stopPropagation(); setExtraPhotosOpen(prev => ({ ...prev, [accordionKey]: !prev[accordionKey] })); }}
                          title="Ver fotos / adicionar mais"
                        >
                          <Camera className="h-3.5 w-3.5 mr-1" />
                          Fotos
                        </Button>
                      )}
                      {!photoOnlyMode && (
                        <Badge variant={isActiveCategory ? 'default' : 'outline'} className="text-[10px]">{doneCount}/{execs.length}</Badge>
                      )}
                      {isCompletedCategory && (expandedCategories[accordionKey] ? <ChevronUp className="h-4 w-4 text-green-700" /> : <ChevronDown className="h-4 w-4 text-green-700" />)}
                    </div>
                  </div>

                  {/* Painel de fotos extras da categoria */}
                  {extraPhotosOpen[accordionKey] && !isExtraGroup && (
                    <CategoryExtraPhotosPanel
                      routeId={id!}
                      catId={catId}
                      routeBrandId={routeBrandId}
                      photos={[...(route?.photos || []), ...optimisticPhotos].filter((p: any) =>
                        (p.category_id || null) === (catId || null) &&
                        (p.route_brand_id || soloBrandId || null) === (routeBrandId || soloBrandId || null) &&
                        (p.photo_type === 'category_before' || p.photo_type === 'category_after')
                      )}
                      hasAnyBefore={
                        !!catStatus?.category_before_photo ||
                        [...(route?.photos || []), ...optimisticPhotos].some((p: any) =>
                          (p.category_id || null) === (catId || null) &&
                          (p.route_brand_id || soloBrandId || null) === (routeBrandId || soloBrandId || null) &&
                          p.photo_type === 'category_before'
                        )
                      }
                      hasAnyAfter={
                        !!catStatus?.category_after_photo ||
                        [...(route?.photos || []), ...optimisticPhotos].some((p: any) =>
                          (p.category_id || null) === (catId || null) &&
                          (p.route_brand_id || soloBrandId || null) === (routeBrandId || soloBrandId || null) &&
                          p.photo_type === 'category_after'
                        )
                      }
                      completed={isCompletedCategory}
                      unlockBeforeUrl={catStatus?.category_before_photo || null}
                      unlockAfterUrl={catStatus?.category_after_photo || null}
                      photoMode={photoMode as 'before' | 'after' | 'both'}
                      pdvName={route.pdv_name}
                      brandName={currentBrand?.brand_name || route.brand_name}
                      promotorName={route.promoter_name}
                      categoryName={category}
                      qualityConfig={photoQualityConfig}
                      onUploaded={(url, type) => {
                        if (url && type) {
                          // Não marcamos a categoria como concluída aqui incondicionalmente:
                          // adicionar à lista otimista já faz `afterPhotoCount` (e portanto
                          // `hasAfterPhoto`) recalcular corretamente contra o mínimo exigido
                          // pelo checklist — uma única foto extra não deve pular esse mínimo.
                          setOptimisticPhotos(prev => [...prev, { photo_url: url, photo_type: type, category_id: catId, route_brand_id: routeBrandId }]);
                        }
                        refetch();
                      }}
                    />
                  )}

                  {/* Photo-only mode: collapse products into accordion (only matters when stock/validity counting is OFF) */}
                  {(() => {
                    const photoOnlyMode = !requireStockCount && !requireValidityCheck;
                    const isExpanded = isCompletedCategory ? !!expandedCategories[accordionKey] : photoOnlyMode ? !!expandedCategories[accordionKey] : true;
                    const showProducts = isCompletedCategory ? isExpanded : (!photoOnlyMode || isExpanded);
                    return (
                      <>
                        {photoOnlyMode && !isCompletedCategory && !effectivelyLocked && (
                          <button
                            type="button"
                            onClick={() => setExpandedCategories(prev => ({ ...prev, [accordionKey]: !prev[accordionKey] }))}
                            className="w-full flex items-center justify-between gap-2 text-[11px] text-muted-foreground py-1.5 px-2 rounded hover:bg-muted/50 border border-dashed border-muted-foreground/20 mb-1.5"
                          >
                            <span className="flex items-center gap-1.5">
                              <Package className="h-3 w-3" />
                              {isExpanded ? 'Ocultar produtos' : `Ver ${execs.length} produto(s) para registrar avaria/ruptura/validade`}
                            </span>
                            {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                          </button>
                        )}

                        {showProducts && (
                          <div className={`space-y-1.5 ${effectivelyLocked ? 'opacity-40 pointer-events-none select-none' : ''}`}>
                            {execs.map((exec: any) => (
                              <Card key={exec.id} className={`transition-colors hover:border-primary/40 ${exec.status === 'completed' ? 'border-green-500/30 bg-green-500/5' : ''}`}>
                                <CardContent className="p-3">
                                  <div className="flex items-center gap-3">
                                    <div className="flex-shrink-0 cursor-pointer" onClick={() => {
                                      if (canQuickCheck) {
                                        saveExecution({
                                          id: exec.id,
                                          status: exec.status === 'completed' ? 'pending' : 'completed',
                                          checked: exec.status !== 'completed',
                                          qty_store: 0,
                                          qty_stock: 0
                                        });
                                      } else {
                                        handleOpenProduct(exec);
                                      }
                                    }}>
                                      {EXEC_STATUS_ICON[exec.status] || EXEC_STATUS_ICON.pending}
                                    </div>
                                    <div className="flex-1 min-w-0 cursor-pointer" onClick={() => handleOpenProduct(exec)}>
                                      <div className="text-sm font-medium truncate">{exec.product_name}</div>
                                      {exec.exposure_point !== 'natural' && <Badge variant="secondary" className="text-[9px] mt-0.5">{exec.exposure_point}</Badge>}
                                      {requireStockCount && (exec.qty_store > 0 || exec.qty_stock > 0) && (
                                        <div className="text-[10px] text-muted-foreground mt-0.5">
                                          Loja: {exec.qty_store} | Estoque: {exec.qty_stock} | Total: {exec.qty_total}
                                        </div>
                                      )}
                                      {requireValidityCheck && exec.nearest_expiry_date && (
                                        <div className="text-[10px] text-blue-600 mt-0.5 flex items-center gap-1">
                                          <CalendarIcon className="h-2.5 w-2.5" /> Val: {new Date(exec.nearest_expiry_date).toLocaleDateString('pt-BR')}
                                        </div>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1.5 cursor-pointer" onClick={() => handleOpenProduct(exec)}>
                                      {exec.has_rupture && <AlertTriangle className="h-3.5 w-3.5 text-red-500" />}
                                      {exec.has_damage && <Archive className="h-3.5 w-3.5 text-orange-500" />}
                                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                                    </div>
                                  </div>
                                </CardContent>
                              </Card>
                            ))}
                          </div>
                        )}
                      </>
                    );
                  })()}

                  {/* After Photo Gate - shown when all products done but category not yet completed */}
                  {needsAfterPhoto && (
                    <CategoryAfterPhotoGate
                      catId={catId}
                      routeBrandId={routeBrandId}
                      categoryName={category}
                      routeId={id!}
                      pdvName={route.pdv_name}
                      brandName={currentBrand?.brand_name || route.brand_name}
                      promotorName={route.promoter_name}
                      qualityConfig={photoQualityConfig}
                      minPhotos={minAfterPhotos}
                      afterOnly={photoMode === 'after'}
                      beforePhotoUrl={
                        catStatus?.category_before_photo ||
                        ([...(route?.photos || []), ...optimisticPhotos].find((p: any) =>
                          (p.category_id || null) === (catId || null) &&
                          (p.route_brand_id || soloBrandId || null) === (routeBrandId || soloBrandId || null) &&
                          p.photo_type === 'category_before'
                        )?.photo_url ?? null)
                      }
                      onCompleted={() => {
                        setOptimisticAfterPhoto(p => ({ ...p, [afterPhotoKey]: true }));
                        // O card fica verde na hora pelo estado otimista acima; o refetch
                        // atrasado atualiza a barra de progresso (route.progress_pct), que
                        // só é recalculada no servidor após a chamada enfileirada processar.
                        setTimeout(() => refetch(), 1000);
                      }}
                      onCaptureOptimistic={(url, type) => setOptimisticPhotos(prev => [...prev, { photo_url: url, photo_type: type, category_id: catId, route_brand_id: routeBrandId }])}
                    />
                  )}
                </div>
              );
            })}
            </>
            )}

            {/* Complete Route button */}
            {(() => {
              // Para rotas multi-marcas, a conclusão global deve checar TODOS os produtos de TODAS as marcas
              // Só o que aparece na tela: sem marcas de presença e sem produto órfão.
              const isCheckinOnlyMode = allCheckinOnly;
              const allExecutions = (route?.executions || []).filter((e: any) => {
                if (!isMultiBrand) return true;
                const rb = routeBrands.find((b: any) => b.id === e.route_brand_id);
                return !!rb && rb.checklist_type !== 'checkin_only';
              });
              const productIsRequired = (exec: any) => {
                const rbConfig = routeBrands.find((b: any) => b.id === exec.route_brand_id) || null;
                const source = rbConfig || (route as any);
                const photoOnlyAfter = source?.require_category_photos !== false &&
                  (source?.category_photo_mode || 'both') === 'after' &&
                  !source?.require_stock_count && !source?.require_validity_check;
                return !photoOnlyAfter;
              };
              // Em checklist "Somente Depois" sem estoque/validade, os produtos são
              // opcionais: a categoria é concluída exclusivamente pelo mínimo de fotos.
              const requiredProductExecutions = allExecutions.filter(productIsRequired);
              const totalExecsGlobalRaw = requiredProductExecutions.length;
              const completedExecsGlobalRaw = requiredProductExecutions.filter((e: any) =>
                e.status === 'completed' || !!offlineCompletedExecs[e.id]
              ).length;

              // MODO CHECKIN_ONLY: zera as exigências de produtos/fotos de categoria
              const totalExecsGlobal = isCheckinOnlyMode ? 0 : totalExecsGlobalRaw;
              const completedExecsGlobal = isCheckinOnlyMode ? 0 : completedExecsGlobalRaw;
               const allProductsDoneGlobal = isCheckinOnlyMode ? true : (totalExecsGlobal === 0 || completedExecsGlobal === totalExecsGlobal);
              
              // Verificação global de fotos de categoria (DEPOIS) em todas as marcas/categorias
              const allExecutionsGroupedGlobal = allExecutions.reduce((acc: any, e: any) => {
                const key = e.route_brand_id ? `${e.category_id}_${e.route_brand_id}` : e.category_id;
                if (!acc[key]) acc[key] = { catId: e.category_id, routeBrandId: e.route_brand_id, execs: [] };
                acc[key].execs.push(e);
                return acc;
              }, {});

              const globalMissingBeforePhotos = isCheckinOnlyMode ? [] : Object.entries(allExecutionsGroupedGlobal).filter(([key, data]: [string, any]) => {
                const { catId, routeBrandId, execs } = data;
                const catStatus = categoryStatusMap[key] || categoryStatusMap[catId];
                const rbConfig = routeBrands.find((b: any) => b.id === routeBrandId) || null;
                const reqPhotos = (rbConfig || route as any)?.require_category_photos !== false;
                const pMode = (rbConfig || route as any)?.category_photo_mode || 'both';
                const needsBefore = reqPhotos && (pMode === 'both' || pMode === 'before');
                if (!needsBefore) return false;
                // Pontos extras seguem o mesmo checklist da marca (antes/depois obrigatórios conforme configuração)
                const hasBeforePhotoInRoute = (route?.photos || []).some((p: any) => (p.category_id || null) === (catId || null) && (!routeBrandId || (p.route_brand_id || null) === routeBrandId) && p.photo_type === 'category_before');
                const hasBefore = !!catStatus?.category_before_photo || !!catStatus?.products_unlocked || hasBeforePhotoInRoute || !!optimisticBeforeUnlock[`${catId}_${routeBrandId || 'null'}`];
                return !hasBefore;
              });

              const globalMissingAfterPhotos = isCheckinOnlyMode ? [] : Object.entries(allExecutionsGroupedGlobal).filter(([key, data]: [string, any]) => {
                const { catId, routeBrandId, execs } = data;
                const catStatus = categoryStatusMap[key] || categoryStatusMap[catId];
                 const allDone = execs.every((e: any) => e.status === 'completed');
                
                // Busca as configurações da marca para esta categoria
                const rbConfig = routeBrands.find((b: any) => b.id === routeBrandId) || null;
                const reqPhotos = (rbConfig || route as any)?.require_category_photos !== false;
                const pMode = (rbConfig || route as any)?.category_photo_mode || 'both';
                
                 const needsAfter = reqPhotos && (pMode === 'both' || pMode === 'after');
                 const minAfterPhotos = Math.max(1, parseInt((rbConfig || route as any)?.min_category_photos_after, 10) || 1);
                 const afterPhotoCount = new Set(
                   [...(route?.photos || []), ...optimisticPhotos]
                     .filter((p: any) =>
                       (p.category_id || null) === (catId || null) &&
                       (p.route_brand_id || soloBrandId || null) === (routeBrandId || soloBrandId || null) &&
                       p.photo_type === 'category_after'
                     )
                     .map((p: any) => p.photo_url)
                     .filter(Boolean)
                 ).size;
                 // Mesma definição de "foto do depois concluída" usada no card da categoria (hasAfterPhoto):
                 // category_after_photo OU completed (backend já aceitou a foto) OU foto na rota OU estado offline.
                 // Sem o fallback `completed`, uma categoria marcada como concluída no backend mas sem
                 // category_after_photo no status retornado ficava verde mas bloqueava a conclusão da rota.
                  const hasAfter = !!catStatus?.completed ||
                    (minAfterPhotos === 1 && !!catStatus?.category_after_photo) ||
                    !!optimisticAfterPhoto[`${catId}_${routeBrandId || 'null'}`] ||
                    afterPhotoCount >= minAfterPhotos;
                 
                  const photoOnlyAfter = pMode === 'after' &&
                    !(rbConfig || route as any)?.require_stock_count &&
                    !(rbConfig || route as any)?.require_validity_check;
                  // No modo somente foto depois, produtos não bloqueiam a categoria.
                  return (allDone || photoOnlyAfter) && needsAfter && !hasAfter;
              });

              const allBeforePhotosDone = globalMissingBeforePhotos.length === 0;
              const allAfterPhotosDone = globalMissingAfterPhotos.length === 0;
              
              // Também checamos se todas as marcas estão concluídas (para garantir que o checklist foi processado)
              const allBrandsCompleted = isMultiBrand
                ? routeBrands.every((rb: any) => {
                    if (rb.status === 'completed' || (rb.progress_pct || 0) >= 100) return true;
                    // Em modo offline, o backend ainda pode exibir 0% até a
                    // fila chegar. Se todas as categorias obrigatórias desta
                    // marca já foram resolvidas localmente, a marca também é
                    // considerada concluída para o checkout local.
                    const brandExecs = allExecutions.filter((exec: any) => exec.route_brand_id === rb.id);
                    const brandRequired = brandExecs.filter(productIsRequired);
                    const brandProductsDone = brandRequired.every((exec: any) => exec.status === 'completed');
                    const brandCategories = new Set(brandExecs.map((exec: any) => `${exec.category_id}_${exec.route_brand_id || 'null'}`));
                    const brandPhotosDone = [...brandCategories].every(key => !!optimisticAfterPhoto[key] || !!categoryStatusMap[key]?.completed || !!categoryStatusMap[key]?.category_after_photo);
                    return (brandProductsDone && brandPhotosDone) || !progress.pending.some((p) => p.route_brand_id === rb.id);
                  })
                : true;
              
              const minDuration = parseInt(route?.min_duration_minutes || "0", 10);
              const checkinAt = route?.checkin_at ? new Date(route.checkin_at) : null;
              const elapsedMinutes = checkinAt ? Math.floor((currentTime.getTime() - checkinAt.getTime()) / 60000) : 0;
              const hasMinDurationMet = minDuration === 0 || elapsedMinutes >= minDuration;
              const minutesLeft = Math.max(1, minDuration - elapsedMinutes);
              
              // A rota só pode ser concluída se TODOS os produtos, TODAS as fotos (antes+depois) e tempo mínimo forem respeitados
              const stockCountPending = stockCountBlocking.length;
              const canCompleteRoute = allProductsDoneGlobal && allBrandsCompleted && allBeforePhotosDone && allAfterPhotosDone && hasMinDurationMet && stockCountPending === 0;
              
              return (
                <>
                  <Button className="w-full h-12" onClick={() => {
                    // Helpers para nomear categoria/marca no toast
                    const nameFor = (catId: string, routeBrandId?: string) => {
                      const ex = allExecutions.find((e: any) => (e.category_id || null) === (catId || null) && (!routeBrandId || (e.route_brand_id || null) === routeBrandId));
                      const cat = ex?.category_name || 'Categoria';
                      const rb = routeBrandId ? routeBrands.find((b: any) => b.id === routeBrandId) : null;
                      return rb?.brand_name ? `${rb.brand_name} › ${cat}` : cat;
                    };
                    if (!allProductsDoneGlobal) {
                       const pendingList = requiredProductExecutions.filter((e: any) => e.status !== 'completed' && !offlineCompletedExecs[e.id]);
                      const pendingExtra = pendingList.filter((e: any) => e.exposure_point === 'extra').length;
                      const sample = pendingList.slice(0, 3).map((e: any) => {
                        const rb = e.route_brand_id ? routeBrands.find((b: any) => b.id === e.route_brand_id) : null;
                        return `${rb?.brand_name ? rb.brand_name + ' › ' : ''}${e.category_name || 'Categoria'} › ${e.product_name || 'Produto'}`;
                      }).join('\n');
                      toast.error(
                        (pendingExtra > 0 ? `${pendingExtra} produto(s) de PONTO EXTRA pendentes. ` : '') +
                        `Faltam ${totalExecsGlobal - completedExecsGlobal} produto(s):\n${sample}${pendingList.length > 3 ? `\n… e mais ${pendingList.length - 3}` : ''}`,
                        { duration: 8000 }
                      );
                      return;
                    }
                    if (!allBeforePhotosDone) {
                      const names = globalMissingBeforePhotos.slice(0, 4).map(([, d]: [string, any]) => nameFor(d.catId, d.routeBrandId)).join('\n');
                      toast.error(`Fotos ANTES pendentes:\n${names}${globalMissingBeforePhotos.length > 4 ? `\n… e mais ${globalMissingBeforePhotos.length - 4}` : ''}`, { duration: 8000 });
                      return;
                    }
                    if (!allAfterPhotosDone) {
                      const names = globalMissingAfterPhotos.slice(0, 4).map(([, d]: [string, any]) => nameFor(d.catId, d.routeBrandId)).join('\n');
                      toast.error(`Fotos DEPOIS pendentes:\n${names}${globalMissingAfterPhotos.length > 4 ? `\n… e mais ${globalMissingAfterPhotos.length - 4}` : ''}`, { duration: 8000 });
                      return;
                    }
                    if (!allBrandsCompleted) {
                      const pendingBrands = routeBrands.filter((rb: any) => !(rb.status === 'completed' || (rb.progress_pct || 0) >= 100)).map((rb: any) => `${rb.brand_name} (${Math.round(rb.progress_pct || 0)}%)`).join('\n');
                      toast.error(`Marcas ainda não concluídas:\n${pendingBrands}`, { duration: 8000 });
                      return;
                    }
                    if (stockCountPending > 0) {
                      toast.error(`Contagem de estoque obrigatória pendente em ${stockCountPending} marca(s).`);
                      return;
                    }
                    if (!hasMinDurationMet) {
                      toast.error(`Tempo mínimo de permanência não atingido. Faltam ${minutesLeft} minuto(s).`);
                      return;
                    }
                    if (!isOnline) {
                      // Se offline, fazemos o checkout lógico na fila para liberar o promotor
                      handleCompleteRoute();
                    } else {
                    // Se estiver offline ou para melhor UX, chama handleCompleteRoute direto
                    // O diálogo só é estritamente necessário se quisermos forçar nota (opcional aqui)
                    handleCompleteRoute();
                    }
                  }} disabled={checkout.isPending} variant={canCompleteRoute ? 'default' : 'secondary'}>
                    <Check className="h-5 w-5 mr-2" /> {isCheckinOnlyMode ? 'Concluir Presença' : `Concluir Rota (${completedExecsGlobal}/${totalExecsGlobal})`}
                  </Button>
                  {!canCompleteRoute && (
                    <div className="space-y-1">
                      <p className="text-[10px] text-center text-destructive">
                        ⚠️ {isCheckinOnlyMode
                          ? (stockCountPending > 0
                              ? `Contagem de estoque obrigatória pendente em ${stockCountPending} marca(s).`
                              : !hasMinDurationMet
                                ? `Tempo mínimo: faltam ${minutesLeft} min.`
                                : !allBrandsCompleted
                                  ? 'Conclua o checklist de todas as marcas antes de finalizar a rota.'
                                  : 'Aguarde o check-in ser processado.')
                          : !allProductsDoneGlobal 
                            ? 'Todos os produtos de TODAS as marcas devem estar executados (100%) para concluir a rota.'
                            : !allBeforePhotosDone
                              ? 'Tire as fotos obrigatórias (ANTES) de todas as categorias.'
                              : !allAfterPhotosDone
                                ? 'Tire as fotos obrigatórias (DEPOIS) de todas as categorias concluídas.'
                                : !allBrandsCompleted 
                                  ? 'Conclua o checklist de todas as marcas antes de finalizar a rota.'
                                  : stockCountPending > 0
                                    ? `Contagem de estoque obrigatória pendente em ${stockCountPending} marca(s).`
                                    : `Tempo mínimo: faltam ${minutesLeft} min.`}
                      </p>
                      {(isCheckinOnlyMode ? hasMinDurationMet : allProductsDoneGlobal && allBrandsCompleted && allAfterPhotosDone) && !hasMinDurationMet && (
                        <p className="text-[10px] text-center text-muted-foreground flex items-center justify-center gap-1">
                          <Clock className="h-3 w-3" /> Tempo mínimo de permanência: {minDuration} min
                        </p>
                      )}
                    </div>
                  )}
                </>
              );
            })()}



            {/* Extra Point button */}
            {!isCheckinOnlyMode && (
            <>
              <Button variant="outline" className="w-full h-10 border-dashed border-orange-400/50 text-orange-600 hover:bg-orange-50"
              onClick={() => {
                const cats = Object.entries(groupedExecs).filter(([, v]) => !v.isExtraGroup);
                if (cats.length === 1) {
                  setShowExtraPointDialog({ catId: cats[0][1].catId, categoryName: cats[0][0] });
                  setSelectedExtraProducts([]);
                } else {
                  setShowExtraPointCategoryPicker(true);
                }
              }}>
              <Target className="h-4 w-4 mr-2" /> Registrar Ponto Extra
            </Button>

            <p className="text-[10px] text-center text-muted-foreground">
              <Info className="h-3 w-3 inline mr-1" />
              {isMultiBrand
                ? 'Concluir a rota finaliza todas as marcas. O checkout da loja só será feito na última rota do PDV.'
                : 'Concluir a rota finaliza o checklist desta marca. O checkout da loja só será feito na última rota do PDV.'}
            </p>
            </>
            )}
          </div>
  ) : null;

  return (
    <PromotorLayout>
      <div className="max-w-lg mx-auto p-4 space-y-4">
        <div className="flex justify-end">
          <SyncStatusIndicator />
        </div>
        {/* Route header card */}
        <Card>
          <CardContent className="p-4">
            <div className="flex items-start justify-between mb-2">
              <div>
                <h2 className="font-bold text-lg">{route.pdv_name}</h2>
                {isMultiBrand ? (
                  <div className="flex items-center gap-2 mt-1">
                    <Badge className="bg-primary/20 text-primary text-[10px]">🏷️ Multi-marca</Badge>
                    <span className="text-xs text-muted-foreground">{routeBrands.length} marcas</span>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">{route.brand_name}</p>
                )}
                {!isMultiBrand && route.checklist_name && <p className="text-xs text-muted-foreground mt-1">Checklist: {route.checklist_name}</p>}
              </div>
              <Badge className={route.status === 'in_progress' ? 'bg-orange-500/20 text-orange-700' : route.status === 'completed' ? 'bg-green-500/20 text-green-700' : 'bg-blue-500/20 text-blue-700'}>
                {route.status === 'in_progress' ? 'Em Andamento' : route.status === 'completed' ? 'Concluída' : route.status === 'postponed' ? 'Adiada' : 'Agendada'}
              </Badge>
              {isCheckinOnlyMode && (
                <Badge className="bg-emerald-500/15 text-emerald-700 border-0">
                  📍 Apenas Presença
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="flex items-center gap-1"><MapPin className="h-3 w-3" />{route.pdv_address || route.pdv_city}</span>
              <span className="flex items-center gap-1"><Clock className="h-3 w-3" />{route.scheduled_time?.slice(0, 5)}</span>
              {canPostpone && <Button size="sm" variant="outline" className="h-8 ml-auto" onClick={() => setPostponing(true)}>Adiar rota</Button>}
              <PostponeRouteDialog route={postponing ? route : null} onClose={() => setPostponing(false)} onDone={() => navigate('/promotor/home', { replace: true })} />
            </div>
            {isActive && (
              <div className="mt-3">
                <div className="flex justify-between text-xs mb-1">
                  <span>Progresso Geral</span>
                  <span className="font-mono font-bold">{localProgress}%</span>
                </div>
                <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
                  <div className="h-full bg-primary rounded-full transition-all" style={{ width: `${localProgress}%` }} />
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Multi-brand: list of brands (drill-down) */}
        {isMultiBrand && isActive && !activeBrandId && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground px-1">
              Toque numa marca para abrir suas categorias.
            </p>
            {routeBrands.map((rb: any) => {
              const brandProgress = brandLocalProgress[rb.id || rb.brand_id] ?? Number(rb.progress_pct || 0);
              const isDone = rb.status === 'completed' || brandProgress >= 100;
              const isInProgress = rb.status === 'in_progress' || (brandProgress > 0 && !isDone);
              const cardCls = isDone
                ? 'border-green-500/60 bg-green-500/10 hover:bg-green-500/15'
                : isInProgress
                  ? 'border-yellow-500/60 bg-yellow-500/10 hover:bg-yellow-500/15'
                  : 'hover:border-primary/40';
              const barCls = isDone ? 'bg-green-500' : isInProgress ? 'bg-yellow-500' : 'bg-primary';
              return (
                <Card key={rb.brand_id}
                  className={`cursor-pointer transition-all ${cardCls}`}
                  onClick={() => setActiveBrandId(rb.brand_id)}>
                  <CardContent className="p-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        {isDone ? (
                          <CheckCircle2 className="h-5 w-5 text-green-600" />
                        ) : isInProgress ? (
                          <Clock className="h-5 w-5 text-yellow-600" />
                        ) : (
                          <Circle className="h-5 w-5 text-muted-foreground" />
                        )}
                        <div>
                          <div className="text-sm font-semibold">{rb.brand_name}</div>
                          <div className="text-[10px] text-muted-foreground">
                            {isDone ? 'Concluída' : isInProgress ? 'Em andamento' : 'Pendente'}
                            {rb.checklist_name ? ` • ${rb.checklist_name}` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`text-sm font-mono font-bold ${isDone ? 'text-green-700' : isInProgress ? 'text-yellow-700' : ''}`}>
                          {Math.round(brandProgress)}%
                        </span>
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      </div>
                    </div>
                    <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden mt-2">
                      <div className={`h-full rounded-full transition-all ${barCls}`}
                        style={{ width: `${brandProgress}%` }} />
                    </div>
                  </CardContent>
                </Card>
              );
            })}

            {(() => {
              // O botão aparece quando não falta nada, contando o que está na fila.
              if (!routeBrands.length || progress.pending.length) return null;
              const minDuration = parseInt(route?.min_duration_minutes || "0", 10);
              const checkinAt = route?.checkin_at ? new Date(route.checkin_at) : null;
              const elapsedMinutes = checkinAt ? Math.floor((currentTime.getTime() - checkinAt.getTime()) / 60000) : 0;
              const hasMinDurationMet = minDuration === 0 || elapsedMinutes >= minDuration;
              const minutesLeft = Math.max(1, minDuration - elapsedMinutes);
              return (
                <div className="pt-2 space-y-1">
                  <Button
                    className="w-full h-12"
                    onClick={async () => {
                      if (!hasMinDurationMet) {
                        toast.error(`Tempo mínimo de permanência não atingido. Faltam ${minutesLeft} minuto(s).`);
                        return;
                      }
                      if (isOnline) {
                        // Confere com o servidor antes de concluir.
                        const fresh = (await refetch()).data as any;
                        if (fresh && warnPending(routeProgress(fresh, localEvidence).pending)) return;
                      }
                      setShowCompleteRoute(true);
                    }}
                    disabled={checkout.isPending}
                    variant={hasMinDurationMet ? 'default' : 'secondary'}
                  >
                    <Check className="h-5 w-5 mr-2" /> Concluir Rota
                  </Button>
                  {!hasMinDurationMet && (
                    <p className="text-[10px] text-center text-muted-foreground flex items-center justify-center gap-1">
                      <Clock className="h-3 w-3" /> Tempo mínimo: faltam {minutesLeft} min
                    </p>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* Multi-brand: selected brand detail (only this brand's categories) */}
        {isMultiBrand && isActive && activeBrandId && (
          <div className="space-y-3">
            <Button variant="ghost" size="sm" className="h-8 -ml-2" onClick={() => setActiveBrandId(null)}>
              <ChevronRight className="h-4 w-4 rotate-180 mr-1" />
              Voltar para marcas
            </Button>
            <Card className="border-primary/40 bg-primary/5">
              <CardContent className="p-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Package className="h-5 w-5 text-primary" />
                    <div>
                      <div className="text-sm font-semibold">{currentBrand?.brand_name || 'Marca'}</div>
                      {currentBrand?.checklist_name && (
                        <div className="text-[10px] text-muted-foreground">{currentBrand.checklist_name}</div>
                      )}
                    </div>
                  </div>
                  <span className="text-sm font-mono font-bold">{Math.round(brandLocalProgress[currentBrand?.id || currentBrand?.brand_id] || currentBrand?.progress_pct || 0)}%</span>
                </div>
                <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden mt-2">
                  <div className={`h-full rounded-full transition-all ${currentBrand?.status === 'completed' ? 'bg-green-500' : 'bg-primary'}`}
                    style={{ width: `${brandLocalProgress[currentBrand?.id || currentBrand?.brand_id] || currentBrand?.progress_pct || 0}%` }} />
                </div>
              </CardContent>
            </Card>
            {categoriesBlock}
          </div>
        )}

        {/* Alerta explícito quando check-in falha por GPS */}
        {needsCheckin && checkinGeoError && (
          <Card className="border-destructive/60 bg-destructive/5 shadow-md">
            <CardContent className="p-4 space-y-3">
              <div className="flex items-start gap-3">
                <div className="shrink-0 w-10 h-10 rounded-full bg-destructive/15 flex items-center justify-center">
                  <AlertTriangle className="h-5 w-5 text-destructive" />
                </div>
                <div className="flex-1 space-y-1">
                  <h3 className="text-sm font-bold text-destructive flex items-center gap-2">
                    {checkinGeoError.title}
                  </h3>
                  <p className="text-sm font-medium leading-relaxed">
                    {checkinGeoError.message}
                  </p>
                  <p className="text-[13px] text-destructive/90 leading-relaxed">
                    {checkinGeoError.details?.hint ||
                      `Você precisa estar dentro da área permitida (polígono ou raio) da ${checkinGeoError.details?.placeType || 'Sede/PDV'} para fazer o check-in.`}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0 -mt-1 -mr-1 h-8 w-8 p-0 text-muted-foreground hover:text-foreground hover:bg-muted"
                  onClick={() => setCheckinGeoError(null)}
                  aria-label="Fechar aviso"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>

              {!!checkinGeoError.details?.distance_meters && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div className="rounded-lg border border-destructive/20 bg-background/60 p-2.5">
                    <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Distância do local</p>
                    <p className="text-sm font-bold mt-0.5">
                      {checkinGeoError.details.distance_meters >= 1000
                        ? `${(checkinGeoError.details.distance_meters / 1000).toFixed(1).replace('.',',')} km`
                        : `${checkinGeoError.details.distance_meters} m`}
                    </p>
                  </div>
                  <div className="rounded-lg border border-destructive/20 bg-background/60 p-2.5">
                    <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Tipo de verificação</p>
                    <p className="text-sm font-bold mt-0.5">
                      {checkinGeoError.details?.mode === 'polygon' ? 'Polígono (perímetro)' : `Raio (${checkinGeoError.details?.radius_meters != null ? `${Number(checkinGeoError.details.radius_meters)} m` : 'configurado'})`}
                    </p>
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2 pt-1">
                <Button
                  variant="destructive"
                  size="sm"
                  className="flex-1 h-9"
                  onClick={() => {
                    setCheckinGeoError(null);
                    if (navigator.geolocation) {
                      navigator.geolocation.getCurrentPosition(() => {}, () => {}, { enableHighAccuracy: true, timeout: 5000 });
                    }
                    if (route.require_checkin_photo) {
                      setCheckinPhotoUrl('');
                    }
                  }}
                >
                  <MapPin className="h-4 w-4 mr-1.5" /> Tentar novamente
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Check-in photo requirement */}
        {needsCheckin && checkinBlockedByTime && (
          <Card className="border-amber-300 bg-amber-50">
            <CardContent className="p-4 space-y-2">
              <div className="flex items-center gap-2 text-sm font-medium text-amber-800">
                <Clock className="h-4 w-4" />
                Fora do horário da rota
              </div>
              <p className="text-sm text-amber-900">
                {checkinWindowEval?.message}
              </p>
              <p className="text-xs text-muted-foreground">
                O check-in e a foto ficam disponíveis a partir do horário da rota.
              </p>
            </CardContent>
          </Card>
        )}

        {needsCheckin && !checkinBlockedByTime && punchGate.blocked && !checkinPhotoUrl && (
          <Card className="border-destructive/40 bg-destructive/5">
            <CardContent className="p-4 space-y-1">
              <p className="text-sm font-semibold text-destructive flex items-center gap-2"><Clock className="h-4 w-4" /> {punchGate.title}</p>
              <p className="text-xs text-muted-foreground">{punchGate.message}</p>
            </CardContent>
          </Card>
        )}

        {needsCheckin && !checkinBlockedByTime && !punchGate.blocked && requireCheckinPhoto && !checkinPhotoUrl && (
          <Card className="border-primary/30">
            <CardContent className="p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Camera className="h-4 w-4 text-primary" />
                Foto obrigatória para check-in
              </div>
              <CameraCapture
                onCapture={(url) => {
                  setCheckinPhotoUrl(url);
                  // Auto-submit check-in assim que a foto for validada
                  setTimeout(() => { void handleCheckin(url); }, 0);
                }}
                watermark={{ pdvName: route.pdv_name, brandName: route.brand_name || route.route_brands?.[0]?.brand_name, photoType: 'Check-in' }}
                customTokenGetter={() => localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}
                buttonLabel="Tirar foto de check-in"
                qualityConfig={photoQualityConfig}
                allowManualUpload={false}
              />
            </CardContent>
          </Card>
        )}

        {needsCheckin && !checkinBlockedByTime && requireCheckinPhoto && checkinPhotoUrl && (
          <Card className="border-primary/30">
            <CardContent className="p-4 space-y-2">
              <LocalImage src={checkinPhotoUrl} alt="Check-in" className="w-full rounded-lg border max-h-64 object-cover" />
              <p className="text-xs text-muted-foreground text-center">
                {checkin.isPending || checkinSubmitted ? 'Realizando check-in...' : 'Foto registrada. Concluindo check-in...'}
              </p>
            </CardContent>
          </Card>
        )}

        {needsCheckin && isFacialActiveCheckin && (
          <div className="flex items-center gap-2 px-3 py-2 bg-primary/10 rounded-lg text-xs text-primary">
            <ScanFace className="h-4 w-4" />
            <span className="font-medium">Verificação facial obrigatória para check-in</span>
          </div>
        )}

        {/* Botão de check-in padrão (sem foto obrigatória) */}
        {needsCheckin && !checkinBlockedByTime && !punchGate.blocked && !requireCheckinPhoto && (
          <Button className="w-full h-14 text-lg" onClick={() => handleCheckin()} disabled={checkin.isPending}>
            {isFacialActiveCheckin ? <ScanFace className="h-5 w-5 mr-2" /> : <MapPin className="h-5 w-5 mr-2" />}
            {checkin.isPending ? 'Realizando check-in...' : 'Fazer Check-in'}
          </Button>
        )}


        {isActive && filteredExecs.length === 0 && activeBrandId && (
          <Card>
            <CardContent className="p-6 text-center text-sm text-muted-foreground">
              Nenhum produto foi carregado para esta {isMultiBrand ? 'marca' : 'rota'}.
            </CardContent>
          </Card>
        )}

        {/* Active route: categories with step-by-step flow */}
        {!isMultiBrand && categoriesBlock}

        {isCompleted && (
          <div className="text-center py-6">
            <CheckCircle2 className="h-12 w-12 mx-auto text-green-500 mb-2" />
            <p className="text-sm font-medium text-green-700">Rota concluída</p>
            <p className="text-xs text-muted-foreground">
              {route.checkin_at && `Check-in: ${new Date(route.checkin_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`}
              {route.checkout_at && ` • Checkout: ${new Date(route.checkout_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`}
            </p>
            {(!route.checkout_at) && (
              <Button className="w-full mt-4 bg-yellow-500 hover:bg-yellow-600 text-yellow-950 font-bold" onClick={() => setShowPdvCheckout(true)}>
                <Store className="h-4 w-4 mr-2" /> Fazer Checkout da Loja (Pendente)
              </Button>
            )}
            <Button variant="outline" size="sm" className="mt-3" onClick={() => navigate('/promotor/home')}>
              Voltar para Início
            </Button>
          </div>
        )}

        {/* Product Detail Modal */}
        <Dialog open={!!selectedExec && !activeAction} onOpenChange={() => setSelectedExec(null)}>
          <DialogContent className="max-w-sm max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                <div className="text-sm flex items-center gap-2">
                  {EXEC_STATUS_ICON[selectedExec?.status] || EXEC_STATUS_ICON.pending}
                  {selectedExec?.product_name}
                </div>
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Badge variant={selectedExec?.status === 'completed' ? 'default' : 'secondary'} className="text-[10px]">
                  {selectedExec?.status === 'completed' ? 'Executado' : selectedExec?.status === 'in_progress' ? 'Em andamento' : 'Pendente'}
                </Badge>
                {selectedExec?.exposure_point && selectedExec.exposure_point !== 'natural' && (
                  <Badge variant="outline" className="text-[10px]">{selectedExec.exposure_point}</Badge>
                )}
              </div>

              {/* Counting */}
              {requireStockCount && (

                <div className="space-y-2">
                  <Label className="text-xs font-semibold flex items-center gap-1">
                    <Store className="h-3.5 w-3.5" /> Contagem
                  </Label>
                  <div className="grid grid-cols-2 gap-2">
                    {(() => {
                      const storeVal = Number(actionForm.qty_store ?? selectedExec?.qty_store ?? 0) || 0;
                      const stockVal = Number(actionForm.qty_stock ?? selectedExec?.qty_stock ?? 0) || 0;
                      return <>
                        <div>
                          <Label className="text-[10px] text-muted-foreground">Qtd Loja</Label>
                          <Input type="number" min="0" inputMode="numeric" placeholder="0"
                            value={storeVal === 0 ? '' : storeVal}
                            onChange={e => {
                              const v = e.target.value.replace(/^0+(?=\d)/, '');
                              setActionForm({ ...actionForm, qty_store: v === '' ? 0 : parseInt(v) || 0 });
                            }} />
                        </div>
                        <div>
                          <Label className="text-[10px] text-muted-foreground">Qtd Estoque</Label>
                          <Input type="number" min="0" inputMode="numeric" placeholder="0"
                            value={stockVal === 0 ? '' : stockVal}
                            onChange={e => {
                              const v = e.target.value.replace(/^0+(?=\d)/, '');
                              setActionForm({ ...actionForm, qty_stock: v === '' ? 0 : parseInt(v) || 0 });
                            }} />
                        </div>
                      </>;
                    })()}
                  </div>
                  <div className="text-[10px] text-muted-foreground text-right">
                    Total: {(Number(actionForm.qty_store ?? selectedExec?.qty_store ?? 0) || 0) + (Number(actionForm.qty_stock ?? selectedExec?.qty_stock ?? 0) || 0)}
                  </div>
                </div>
              )}

              {/* Inline Validity (when checklist requires it) */}
              {requireValidityCheck && (
                <div className="space-y-2">
                  <Label className="text-xs font-semibold flex items-center gap-1">
                    <CalendarIcon className="h-3.5 w-3.5 text-blue-600" /> Validade mais próxima
                  </Label>
                  <Input
                    type="date"
                    value={actionForm.expiry_date ?? ''}
                    onChange={e => setActionForm({ ...actionForm, expiry_date: e.target.value })}
                  />
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {(() => {
                      const storeVal = Number(actionForm.val_qty_store ?? 0) || 0;
                      const stockVal = Number(actionForm.val_qty_stock ?? 0) || 0;
                      return <>
                        <div>
                          <Label className="text-[10px] text-muted-foreground">Qtd na Loja (desta validade)</Label>
                          <Input type="number" min="0" inputMode="numeric" placeholder="0"
                            value={storeVal === 0 ? '' : storeVal}
                            onChange={e => {
                              const v = e.target.value.replace(/^0+(?=\d)/, '');
                              setActionForm({ ...actionForm, val_qty_store: v === '' ? 0 : parseInt(v) || 0 });
                            }} />
                        </div>
                        <div>
                          <Label className="text-[10px] text-muted-foreground">Qtd no Estoque (desta validade)</Label>
                          <Input type="number" min="0" inputMode="numeric" placeholder="0"
                            value={stockVal === 0 ? '' : stockVal}
                            onChange={e => {
                              const v = e.target.value.replace(/^0+(?=\d)/, '');
                              setActionForm({ ...actionForm, val_qty_stock: v === '' ? 0 : parseInt(v) || 0 });
                            }} />
                        </div>
                      </>;
                    })()}
                  </div>
                  <div className="text-[10px] text-muted-foreground text-right">
                    Total desta validade: {(Number(actionForm.val_qty_store ?? 0) || 0) + (Number(actionForm.val_qty_stock ?? 0) || 0)}
                  </div>
                  <p className="text-[10px] text-muted-foreground">
                    Informe a data de vencimento mais próxima encontrada na loja/estoque.
                  </p>
                </div>
              )}


              {/* Observation */}
              <div>
                <Label className="text-[10px] text-muted-foreground">Observação</Label>
                <Textarea rows={2} placeholder="Observação do produto..."
                  value={actionForm.product_observation ?? selectedExec?.observation ?? ''}
                  onChange={e => setActionForm({ ...actionForm, product_observation: e.target.value })} />
              </div>

              {/* Action buttons */}
              <div className="space-y-2">
                <Label className="text-xs font-semibold">Registrar ocorrência</Label>
                <div className="grid grid-cols-4 gap-2">
                  {[
                    { key: 'validity', label: 'Validade', icon: CalendarIcon, color: 'text-blue-600', show: !requireValidityCheck },
                    { key: 'rupture', label: 'Ruptura', icon: AlertTriangle, color: 'text-red-600', show: true },
                    { key: 'damage', label: 'Avaria', icon: Archive, color: 'text-orange-600', show: true },
                    { key: 'discard', label: 'Descarte', icon: Trash2, color: 'text-purple-600', show: true },
                  ].filter(a => a.show).map(a => (
                    <Button key={a.key} variant="outline" className="h-12 flex-col gap-0.5 text-[10px]"
                      onClick={() => setActiveAction(a.key as ActionType)}>
                      <a.icon className={`h-4 w-4 ${a.color}`} />
                      <span>{a.label}</span>
                    </Button>
                  ))}
                </div>
              </div>

            </div>
            <DialogFooter className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setSelectedExec(null)}>Fechar</Button>
              <Button size="sm" onClick={() => {
                if (!selectedExec) return;
                const qtyStore = actionForm.qty_store ?? selectedExec.qty_store ?? 0;
                const qtyStock = actionForm.qty_stock ?? selectedExec.qty_stock ?? 0;
                const observation = actionForm.product_observation ?? selectedExec.observation;
                const expiryDate = actionForm.expiry_date || null;

                // REMOVIDO: A obrigatoriedade de validade/fotos agora é apenas no checkout da ROTA,
                // permitindo que o promotor salve o progresso parcial do produto sem travar.


                const body = {
                  id: selectedExec.id,
                  qty_store: qtyStore,
                  qty_stock: qtyStock,
                  observation,
                  status: 'completed', checked: true,
                };

                // Sem internet, ou item de ponto extra ainda não enviado: vai pela fila.
                const useQueue = !isOnline || !!selectedExec._pending_extra;

                // Save validity inline when checklist requires it
                const saveValidityIfNeeded = async () => {
                  if (!requireValidityCheck || !expiryDate) return;
                  const valStore = Number(actionForm.val_qty_store ?? 0) || 0;
                  const valStock = Number(actionForm.val_qty_stock ?? 0) || 0;
                  const validityBody = {
                    expiry_date: expiryDate,
                    qty_store: valStore,
                    qty_stock: valStock,
                    replace: true,
                  };
                  if (useQueue) {
                    queueApiCall({
                      url: `/api/merch/promotor/executions/${selectedExec.id}/validity`,
                      method: 'POST',
                      body: validityBody,
                      headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` }
                    });
                  } else {
                    await addValidity.mutateAsync({ executionId: selectedExec.id, ...validityBody }).catch((e: any) => {
                      toast.error('Erro ao salvar validade: ' + (e?.message || ''));
                      throw e;
                    });
                  }
                };

                if (useQueue) {
                  queueApiCall({
                    url: `/api/merch/promotor/executions/${selectedExec.id}`,
                    method: 'PUT',
                    body: { qty_store: qtyStore, qty_stock: qtyStock, observation, status: 'completed', checked: true },
                    headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` }
                  });
                  // Mostra o produto concluído já, sem esperar a internet.
                  qc.setQueryData(['promotor-route', id], (old: any) => old ? {
                    ...old,
                    executions: (old.executions || []).map((e: any) => e.id === selectedExec.id
                      ? { ...e, qty_store: qtyStore, qty_stock: qtyStock, observation, status: 'completed', checked: true }
                      : e),
                  } : old);
                  saveValidityIfNeeded();
                  setSelectedExec(null);
                  return;
                }

                (async () => {
                  try {
                    await saveValidityIfNeeded();
                    await updateExec.mutateAsync(body);
                    setSelectedExec(null);
                  } catch (err: any) {
                    if (err?.message) toast.error(err.message);
                  }
                })();
              }} disabled={updateExec.isPending || addValidity.isPending}>
                <Check className="h-4 w-4 mr-1" />
                {(updateExec.isPending || addValidity.isPending) ? 'Salvando...' : 'Salvar e Concluir'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Action detail dialog */}
        <Dialog open={!!activeAction} onOpenChange={() => setActiveAction(null)}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>
                <span className="text-sm">
                  {activeAction === 'validity' ? 'Registrar Validade' : activeAction === 'rupture' ? 'Registrar Ruptura' : activeAction === 'damage' ? 'Registrar Avaria' : 'Registrar Descarte'}
                  {selectedExec && <span className="block text-xs font-normal text-muted-foreground mt-1">{selectedExec.product_name}</span>}
                </span>
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              {activeAction === 'validity' && (
                <>
                  <div><Label className="text-xs">Data de Validade</Label><Input type="date" value={actionForm.expiry_date || ''} onChange={e => setActionForm({ ...actionForm, expiry_date: e.target.value })} /></div>
                  <div className="grid grid-cols-2 gap-2">
                    <div><Label className="text-xs">Qtd Loja</Label><Input type="number" placeholder="0" value={actionForm.val_qty_store ?? ''} onChange={e => setActionForm({ ...actionForm, val_qty_store: parseInt(e.target.value) || 0 })} /></div>
                    <div><Label className="text-xs">Qtd Estoque</Label><Input type="number" placeholder="0" value={actionForm.val_qty_stock ?? ''} onChange={e => setActionForm({ ...actionForm, val_qty_stock: parseInt(e.target.value) || 0 })} /></div>
                  </div>
                </>
              )}
              {(activeAction === 'rupture' || activeAction === 'damage' || activeAction === 'discard') && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div><Label className="text-xs">Qtd Loja</Label><Input type="number" placeholder="0" value={actionForm.occ_qty_store ?? ''} onChange={e => setActionForm({ ...actionForm, occ_qty_store: parseInt(e.target.value) || 0 })} /></div>
                    <div><Label className="text-xs">Qtd Estoque</Label><Input type="number" placeholder="0" value={actionForm.occ_qty_stock ?? ''} onChange={e => setActionForm({ ...actionForm, occ_qty_stock: parseInt(e.target.value) || 0 })} /></div>
                  </div>
                  <div><Label className="text-xs">Motivo</Label><Input placeholder="Motivo" value={actionForm.reason ?? ''} onChange={e => setActionForm({ ...actionForm, reason: e.target.value })} /></div>
                  <div><Label className="text-xs">Observação</Label><Textarea rows={2} placeholder="Observação" value={actionForm.observation ?? ''} onChange={e => setActionForm({ ...actionForm, observation: e.target.value, description: e.target.value })} /></div>
                  {activeAction === 'discard' && (
                    <div className="space-y-2 rounded-md border border-purple-500/30 p-2">
                      <Label className="text-xs flex items-center gap-1"><Camera className="h-3.5 w-3.5" /> Foto do descarte (obrigatória)</Label>
                      {actionForm.discard_photo_url ? (
                        <div className="space-y-2">
                          <LocalImage src={actionForm.discard_photo_url} alt="Foto do descarte" className="h-32 w-full rounded object-cover" />
                          <Button type="button" variant="outline" size="sm" className="w-full" onClick={() => setActionForm({ ...actionForm, discard_photo_url: '' })}>Tirar outra foto</Button>
                        </div>
                      ) : (
                        <CameraCapture
                          onCapture={(url) => setActionForm((prev: any) => ({ ...prev, discard_photo_url: url }))}
                          watermark={{ pdvName: route?.pdv_name, brandName: route?.brand_name || currentBrand?.brand_name, promotorName: route?.promotor_name, productName: selectedExec?.product_name, photoType: 'Descarte' } as any}
                          customTokenGetter={() => localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}
                          buttonLabel="Adicionar foto do descarte"
                          qualityConfig={photoQualityConfig}
                          allowManualUpload={false}
                        />
                      )}
                    </div>
                  )}
                  {activeAction === 'damage' && (
                    <div>
                      <Label className="text-xs">Local</Label>
                      <Select value={actionForm.location} onValueChange={v => setActionForm({ ...actionForm, location: v })}>
                        <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="store">Loja</SelectItem>
                          <SelectItem value="stock">Estoque</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setActiveAction(null)}>Cancelar</Button>
              <Button onClick={() => {
                if (!selectedExec || !activeAction) return;
                const execId = selectedExec.id;
                if (activeAction === 'discard' && !actionForm.discard_photo_url) {
                  toast.error('Adicione uma foto para registrar o descarte.');
                  return;
                }
                const onDone = () => { setActiveAction(null); };
                const onErr = (err: any) => toast.error(err.message);
                
                const body: any = { executionId: execId };
                let url = '';
                
                if (activeAction === 'validity') {
                  url = `/api/merch/promotor/executions/${execId}/validity`;
                  body.expiry_date = actionForm.expiry_date;
                  body.qty_store = actionForm.val_qty_store || 0;
                  body.qty_stock = actionForm.val_qty_stock || 0;
                } else if (activeAction === 'rupture') {
                  url = `/api/merch/promotor/executions/${execId}/rupture`;
                  body.qty_store = actionForm.occ_qty_store || 0;
                  body.qty_stock = actionForm.occ_qty_stock || 0;
                  body.reason = actionForm.reason;
                  body.observation = actionForm.observation;
                } else if (activeAction === 'damage') {
                  url = `/api/merch/promotor/executions/${execId}/damage`;
                  body.qty_store = actionForm.occ_qty_store || 0;
                  body.qty_stock = actionForm.occ_qty_stock || 0;
                  body.reason = actionForm.reason;
                  body.observation = actionForm.observation;
                  body.description = actionForm.observation;
                  body.location = actionForm.location;
                } else if (activeAction === 'discard') {
                  url = `/api/merch/promotor/executions/${execId}/discard`;
                  body.qty_store = actionForm.occ_qty_store || 0;
                  body.qty_stock = actionForm.occ_qty_stock || 0;
                  body.reason = actionForm.reason;
                  body.observation = actionForm.observation;
                  body.photo_url = actionForm.discard_photo_url;
                }

                if (activeAction === 'damage' || activeAction === 'discard') {
                  body._display = {
                    kind: activeAction,
                    product_name: selectedExec.product_name,
                    pdv_name: route?.pdv_name,
                    brand_name: currentBrand?.brand_name || route?.brand_name,
                  };
                }
                const flag = activeAction === 'rupture' ? 'has_rupture' : (activeAction === 'damage' || activeAction === 'discard') ? 'has_damage' : null;
                if (flag) {
                  qc.setQueryData(['promotor-route', id], (old: any) => old ? {
                    ...old,
                    executions: (old.executions || []).map((e: any) => e.id === execId ? { ...e, [flag]: true } : e),
                  } : old);
                }
                toast.success(isOnline ? 'Registrado.' : 'Registrado no aparelho. Será enviado quando a internet voltar.');

                queueApiCall({
                  url,
                  method: 'POST',
                  body,
                  headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` },
                  dependsOnUploadId: activeAction === 'discard' && actionForm.discard_photo_url?.startsWith('local-file://')
                    ? actionForm.discard_photo_url.replace('local-file://', '') : undefined
                });
                onDone();

              }}>Salvar</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Complete Route Dialog */}
        <Dialog open={showCompleteRoute} onOpenChange={setShowCompleteRoute}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>Concluir Rota</DialogTitle>
            </DialogHeader>
            <p className="text-xs text-muted-foreground">
              Ao concluir esta rota, o checklist de <b>{currentBrand?.brand_name || route.brand_name}</b> será finalizado.
              Se houver mais rotas neste PDV, o checkout da loja será feito depois.
            </p>
            <div>
              <Label className="text-xs">Observação de encerramento</Label>
              <Textarea rows={3} placeholder="Observações finais..." onChange={e => setActionForm({ ...actionForm, notes: e.target.value })} />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowCompleteRoute(false)}>Cancelar</Button>
              <Button onClick={handleCompleteRoute} disabled={checkout.isPending}>
                {checkout.isPending ? 'Concluindo...' : 'Confirmar Conclusão'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* PDV Checkout Dialog */}
        <Dialog open={showPdvCheckout} onOpenChange={setShowPdvCheckout}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Store className="h-5 w-5 text-primary" /> Checkout da Loja
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <Card className="border-green-500/30 bg-green-500/5">
                <CardContent className="p-3">
                  <p className="text-sm font-medium text-green-700">✅ Última rota concluída!</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Esta era a última rota neste PDV. Faça o checkout da loja para encerrar a visita.
                  </p>
                </CardContent>
              </Card>

              {route.require_checkout_photo && (
                <div className="space-y-2">
                  <Label className="text-xs">Foto final da loja (obrigatória)</Label>
                  {pdvCheckoutPhoto ? (
                    <div className="space-y-2">
                      <LocalImage src={pdvCheckoutPhoto} alt="Checkout" className="w-full rounded-lg border max-h-48 object-cover" />
                      <Button variant="outline" size="sm" onClick={() => setPdvCheckoutPhoto('')}>Tirar outra foto</Button>
                    </div>
                  ) : (
                    <CameraCapture
                      onCapture={setPdvCheckoutPhoto}
                      watermark={{ pdvName: route.pdv_name, brandName: route.brand_name || route.route_brands?.[0]?.brand_name, photoType: 'Checkout PDV' }}
                      customTokenGetter={() => localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}
                      buttonLabel="Tirar foto de saída da loja"
                      qualityConfig={photoQualityConfig}
                      allowManualUpload={false}
                    />
                  )}
                </div>
              )}


              <div>
                <Label className="text-xs">Observação</Label>
                <Textarea rows={2} placeholder="Observações sobre a visita..." onChange={e => setActionForm({ ...actionForm, pdv_notes: e.target.value })} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { setShowPdvCheckout(false); navigate('/promotor/home'); }}>
                Pular
              </Button>
              <Button onClick={handlePdvCheckout} disabled={route.require_checkout_photo && !pdvCheckoutPhoto}>
                Fazer Checkout
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Ponto automático: confirmação da batida de entrada pelo check-in */}
        <Dialog open={punchOnCheckinOpen} onOpenChange={setPunchOnCheckinOpen}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Clock className="h-5 w-5 text-green-600" /> Ponto registrado!
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <Card className="border-green-500/30 bg-green-500/5">
                <CardContent className="p-3">
                  <p className="text-sm font-medium text-green-700">✅ Confirmando seu batimento de ponto</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Sua jornada foi iniciada com o check-in na loja. A entrada do ponto foi registrada automaticamente.
                  </p>
                </CardContent>
              </Card>
              <p className="text-xs text-muted-foreground">
                O almoço (saída e retorno) e a saída continuam no botão do relógio de ponto, como de costume.
              </p>
            </div>
            <DialogFooter>
              <Button onClick={() => setPunchOnCheckinOpen(false)}>Entendi</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Extra Point Category Picker Dialog */}
        <Dialog open={showExtraPointCategoryPicker} onOpenChange={setShowExtraPointCategoryPicker}>
          <DialogContent className="max-w-sm">
            <DialogHeader><DialogTitle className="text-sm">Selecione a Categoria</DialogTitle></DialogHeader>
            <div className="space-y-2">
              {Object.entries(groupedExecs).filter(([, v]) => !v.isExtraGroup).map(([category, { catId }]) => (
                <Button key={catId} variant="outline" className="w-full justify-start" onClick={() => {
                  setShowExtraPointCategoryPicker(false);
                  setShowExtraPointDialog({ catId, categoryName: category });
                  setSelectedExtraProducts([]);
                }}>
                  <Target className="h-4 w-4 mr-2 text-orange-600" /> {category}
                </Button>
              ))}
            </div>
          </DialogContent>
        </Dialog>

        {/* Extra Point Product Selection Dialog */}
        <Dialog open={!!showExtraPointDialog} onOpenChange={() => setShowExtraPointDialog(null)}>
          <DialogContent className="max-w-sm max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="text-sm flex items-center gap-2">
                <Target className="h-4 w-4 text-orange-600" /> Ponto Extra
              </DialogTitle>
              <p className="text-xs text-muted-foreground">
                Selecione os produtos de <b>{showExtraPointDialog?.categoryName}</b> que estão neste ponto extra.
              </p>
            </DialogHeader>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {showExtraPointDialog && (groupedExecs[showExtraPointDialog.categoryName]?.execs || [])
                .filter((e: any) => e.exposure_point !== 'extra' && !productsWithExtraPoint.has(`${e.category_id}_${e.product_id}`))
                .map((exec: any) => (
                  <label key={exec.id} className="flex items-center gap-3 p-2 rounded-lg border cursor-pointer hover:bg-accent/50">
                    <Checkbox
                      checked={selectedExtraProducts.includes(exec.product_id)}
                      onCheckedChange={(checked) => {
                        setSelectedExtraProducts(prev =>
                          checked ? [...prev, exec.product_id] : prev.filter(id => id !== exec.product_id)
                        );
                      }}
                    />
                    <div className="flex-1 min-w-0">
                      <span className="text-sm font-medium">{exec.product_name}</span>
                      {exec.sku && <span className="text-[10px] text-muted-foreground ml-2">SKU: {exec.sku}</span>}
                    </div>
                  </label>
                ))}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowExtraPointDialog(null)}>Cancelar</Button>
              <Button disabled={selectedExtraProducts.length === 0 || registerExtraPoint.isPending}
                onClick={() => {
                  if (!showExtraPointDialog) return;
                  // Offline-first: os itens do ponto extra nascem no aparelho com
                  // ids próprios e a chamada vai para a fila (o servidor usa os
                  // mesmos ids). Assim funciona sem internet e o promotor já
                  // executa os produtos.
                  const naturals = groupedExecs[showExtraPointDialog.categoryName]?.execs || [];
                  const localExecs = selectedExtraProducts.map((productId) => {
                    const src: any = naturals.find((e: any) => e.product_id === productId) || {};
                    return {
                      ...src,
                      id: newClientId(),
                      product_id: productId,
                      category_id: showExtraPointDialog.catId,
                      exposure_point: 'extra',
                      status: 'pending',
                      _pending_extra: true,
                      checked: false,
                      qty_store: null,
                      qty_stock: null,
                      has_rupture: false,
                      has_damage: false,
                      completed_at: null,
                    };
                  });
                  void queueApiCall({
                    url: `/api/merch/promotor/routes/${id}/categories/${showExtraPointDialog.catId}/extra-point`,
                    method: 'POST',
                    body: {
                      product_ids: selectedExtraProducts,
                      executions: localExecs.map((e) => ({ id: e.id, product_id: e.product_id })),
                      _local_execs: localExecs,
                    },
                    headers: { 'Authorization': `Bearer ${localStorage.getItem('promotor_token') || localStorage.getItem('auth_token')}` },
                  });
                  qc.setQueryData(['promotor-route', id], (old: any) => old ? {
                    ...old,
                    executions: [...(old.executions || []), ...localExecs],
                  } : old);
                  setShowExtraPointDialog(null);
                  setSelectedExtraProducts([]);
                }}>
                <Plus className="h-4 w-4 mr-1" />
                {registerExtraPoint.isPending ? 'Registrando...' : `Registrar ${selectedExtraProducts.length} produto(s)`}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {/* Facial Verification Dialog */}
        <FaceVerifyDialog
          open={showFaceVerify}
          onOpenChange={(open) => { if (!open) { setShowFaceVerify(false); setFaceVerifyAction(null); } }}
          storedDescriptor={facialConfig?.descriptor || []}
          storedPhotoUrl={facialConfig?.photo_url}
          personName={route?.promoter_name}
          threshold={facialConfig?.min_confidence || 70}
          onResult={(result) => {
            setShowFaceVerify(false);
            if (result.match) {
              toast.success(`Identidade confirmada (${result.score.toFixed(1)}%)`);
              const action = faceVerifyAction;
              setTimeout(() => {
                if (action === 'checkin') handleCheckin();
                else if (action === 'checkout') handleCompleteRoute();
                else if (action === 'pdv_checkout') handlePdvCheckout();
              }, 300);
            } else {
              toast.error(`Identidade não confirmada (${result.score.toFixed(1)}%). Ação bloqueada.`);
              setFaceVerifyAction(null);
            }
          }}
        />
      </div>
    </PromotorLayout>
  );
}
