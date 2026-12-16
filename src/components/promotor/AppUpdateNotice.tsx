import { useCallback, useEffect, useState } from "react";
import { Download, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { db } from "@/lib/offline-db";
import { daysSince, needsAppUpdate, updateAge } from "@/lib/app-update-age";
import { fetchPublishedVersion, publishedBuild, runningBuild } from "@/lib/app-version";
import { forceAppUpdate } from "@/lib/force-app-update";
import { useToast } from "@/hooks/use-toast";

// Aviso na tela inicial do promotor quando há versão nova do app DELE publicada
// (publicação que só mexe no painel não avisa). A pessoa
// escolhe quando atualizar; a cor mostra há quanto tempo a versão está
// esperando: verde (de hoje), amarela (1 a 2 dias), vermelha (3 dias ou mais).

const WAITING_KEY = "promotor_update_waiting";

// Desde quando esta versão do app espera. Uma publicação do painel feita depois
// não pode "renovar" a data e devolver o aviso ao verde.
function waitingSince(hash: string | null | undefined, publishedMs: number): number {
  if (!hash) return publishedMs;
  try {
    const saved = JSON.parse(localStorage.getItem(WAITING_KEY) || "null");
    if (saved?.hash === hash && Number.isFinite(saved.since)) return Math.min(saved.since, publishedMs);
    localStorage.setItem(WAITING_KEY, JSON.stringify({ hash, since: publishedMs }));
  } catch { /* sem armazenamento: usa a data da publicação */ }
  return publishedMs;
}

const STYLES = {
  today: "border-green-400 bg-green-50 text-green-900 dark:border-green-700 dark:bg-green-950 dark:text-green-50",
  recent: "border-amber-400 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-50",
  old: "border-red-400 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-50",
} as const;

const BUTTONS = {
  today: "bg-green-600 hover:bg-green-700 text-white",
  recent: "bg-amber-600 hover:bg-amber-700 text-white",
  old: "bg-red-600 hover:bg-red-700 text-white",
} as const;

export function AppUpdateNotice() {
  const { toast } = useToast();
  const [publishedMs, setPublishedMs] = useState<number | null>(null);
  const [updating, setUpdating] = useState(false);

  const check = useCallback(async () => {
    if (!navigator.onLine) return;
    const version = await fetchPublishedVersion();
    if (!version) return; // sem rede: confere de novo depois
    const published = publishedBuild(version);
    setPublishedMs(needsAppUpdate(runningBuild, published) ? waitingSince(published.promoterHash, published.ms!) : null);
  }, []);

  useEffect(() => {
    void check();
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", check);
    const timer = setInterval(check, 15 * 60 * 1000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", check);
      clearInterval(timer);
    };
  }, [check]);

  if (!publishedMs) return null;

  const age = updateAge(publishedMs);
  const days = daysSince(publishedMs);
  const when = days === 0 ? "publicada hoje" : days === 1 ? "publicada ontem" : `publicada há ${days} dias`;

  const install = async () => {
    const pending = await Promise.all([db.pending_uploads.count(), db.pending_api_calls.count()])
      .then(([u, c]) => u + c)
      .catch(() => 0);
    if (pending > 0 && !window.confirm(
      `Há ${pending} item(ns) ainda não enviados. Eles continuam guardados no aparelho e são enviados depois da atualização. Atualizar agora?`,
    )) return;
    setUpdating(true);
    try {
      await forceAppUpdate();
    } catch (err: any) {
      setUpdating(false);
      toast({ title: "Não foi possível atualizar", description: err?.message, variant: "destructive" });
    }
  };

  return (
    <div className={cn("rounded-xl border-2 p-3", STYLES[age])}>
      <div className="flex items-start gap-3">
        <Sparkles className="h-5 w-5 mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Nova atualização disponível</p>
          <p className="text-xs opacity-80">
            Versão {when}.{age === "old" ? " Atualize assim que puder." : " Atualize quando for um bom momento."}
          </p>
        </div>
      </div>
      <Button size="sm" className={cn("w-full mt-3 gap-2", BUTTONS[age])} disabled={updating} onClick={() => void install()}>
        {updating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
        {updating ? "Atualizando..." : "Atualizar agora"}
      </Button>
    </div>
  );
}
