import { useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { decodePromotorToken, getPromotorSessionPath } from "@/lib/promotor-session";
import { clearOfflineCache, restoreOfflineCache } from "@/lib/offline-cache";
import { claimOrphanQueue } from "@/lib/offline-owner";
import { saveOfflineLogin, tryOfflineLogin, isNetworkFailure } from "@/lib/offline-login";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Smartphone, MapPin } from "lucide-react";
import { useBranding } from "@/hooks/use-branding";

export default function PromotorLogin() {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();
  const navigate = useNavigate();
  const { branding } = useBranding() as any;
  const qc = useQueryClient();
  // Avaliado uma vez, ao abrir: sessão salva não pede senha de novo.
  const [sessionPath] = useState(() => getPromotorSessionPath());

  // Grava a sessão e abre o app (com internet ou pela cópia offline).
  const enterWith = async (token: string, employee: any) => {
    // Outro colaborador no mesmo aparelho não pode ver os dados do anterior.
    // "Sair" apaga o perfil, então o último colaborador fica guardado à parte:
    // sem isso, entrar de novo (offline) apagava as rotas baixadas e o ponto.
    let previous: string | null = localStorage.getItem('promotor_last_employee_id');
    if (!previous) {
      try { previous = JSON.parse(localStorage.getItem('promotor_employee') || '{}')?.id || null; } catch { previous = null; }
    }
    const next = decodePromotorToken(token)?.employeeId || employee?.id || null;
    // Itens gravados com a sessão vencida por uma versão antiga do app não dizem
    // de quem são: pertencem a quem usava o aparelho antes deste login.
    if (previous) await claimOrphanQueue(String(previous));
    if (previous && next && previous !== next) await clearOfflineCache(qc);
    localStorage.setItem('promotor_token', token);
    localStorage.setItem('promotor_employee', JSON.stringify(employee));
    if (next) localStorage.setItem('promotor_last_employee_id', String(next));
    // Rotas, agenda e ponto do dia salvos no aparelho (o app pode ter sido
    // aberto já sem sessão, e aí nada foi carregado na abertura). Se o cache
    // for de outro colaborador, ele é apagado aqui.
    await restoreOfflineCache(qc);
  };

  // Sem internet no PDV: entra com a sessão guardada no último login com rede.
  const loginOffline = async (): Promise<boolean> => {
    const result = await tryOfflineLogin(login, password);
    if (result.ok === false) {
      const description = result.reason === 'wrong_password'
        ? 'Senha incorreta.'
        : result.reason === 'unsupported'
          ? 'Este aparelho não permite entrar sem internet. Conecte-se para entrar.'
          : 'Para entrar sem internet, faça um login com internet neste aparelho pelo menos uma vez.';
      toast({ title: 'Sem internet', description, variant: 'destructive' });
      return false;
    }
    const { token, employee } = result.session;
    await enterWith(token, employee);
    navigate(employee?.agency?.uses_merchandising === false || employee?.is_access_only ? '/acesso/promotor/home' : '/promotor/home');
    toast({ title: 'Entrou sem internet', description: 'Tudo que você fizer fica no aparelho e é enviado quando a internet voltar.' });
    return true;
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      if (!navigator.onLine) {
        await loginOffline();
        return;
      }
      const apiUrl = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
      let res: Response;
      try {
        res = await fetch(`${apiUrl}/api/promotor/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ login, password }),
        });
      } catch (netErr) {
        // iPhone diz "online" mesmo sem sinal: a falha de rede cai no login offline.
        if (isNetworkFailure(netErr)) { await loginOffline(); return; }
        throw netErr;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro no login');

      await enterWith(data.token, data.employee);
      // Cópia criptografada para entrar sem internet nos próximos acessos.
      if (!data.employee?.force_password_change) {
        await saveOfflineLogin(login, password, { token: data.token, employee: data.employee }).catch(() => {});
      }

      if (data.employee.force_password_change) {
        navigate('/promotor/trocar-senha');
      } else if (data.employee?.agency?.uses_merchandising === false || data.employee?.is_access_only) {
        navigate('/acesso/promotor/home');
      } else {
        navigate('/promotor/home');
      }
      toast({ title: 'Login realizado!' });
    } catch (err: any) {
      toast({ title: 'Erro', description: err.message, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  if (sessionPath) return <Navigate to={sessionPath} replace />;

  return (
    <div className="min-h-screen bg-gradient-to-br from-primary/10 via-background to-accent/10 flex items-center justify-center p-4">
      <Card className="w-full max-w-sm shadow-xl">
        <CardHeader className="text-center space-y-3">
          {branding.logo && (
            <img src={branding.logo} alt="Logo" className="h-12 mx-auto object-contain" />
          )}
          <CardTitle className="text-xl font-bold">App do Colaborador</CardTitle>
          <p className="text-sm text-muted-foreground">Acesse com CPF ou e-mail</p>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleLogin} className="space-y-4">
            <div className="space-y-2">
              <Label>CPF ou E-mail</Label>
              <Input
                value={login}
                onChange={e => setLogin(e.target.value)}
                placeholder="000.000.000-00 ou email@email.com"
                required
                autoComplete="username"
              />
            </div>
            <div className="space-y-2">
              <Label>Senha</Label>
              <Input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                autoComplete="current-password"
              />
            </div>
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Smartphone className="h-4 w-4 mr-2" />}
              Entrar
            </Button>
          </form>
          <div className="mt-4 flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <MapPin className="h-3 w-3" />
            <span>Necessário GPS ativo para registro de ponto</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
