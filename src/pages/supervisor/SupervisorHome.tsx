import { useNavigate } from 'react-router-dom';
import { SupervisorLayout } from './SupervisorLayout';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Route, Calendar, CalendarCheck, Users, Clock, MapPin, FileText, Store,
} from 'lucide-react';
import { useSupervisorDay, useSupervisorWeek } from '@/hooks/use-supervisor';

const tiles = [
  { label: 'Rotas', icon: Route, path: '/supervisor/rotas', desc: 'Supervisionar e ajustar rotas' },
  { label: 'Agenda', icon: Calendar, path: '/supervisor/agenda', desc: 'Agenda dos liderados' },
  { label: 'Mapa PDVs', icon: MapPin, path: '/supervisor/mapa', desc: 'PDVs das rotas atribuídas' },
  { label: 'Equipe', icon: Users, path: '/supervisor/equipe', desc: 'Minha equipe' },
  { label: 'Ponto', icon: Clock, path: '/supervisor/ponto', desc: 'Ponto dos liderados' },
];

export default function SupervisorHome() {
  const navigate = useNavigate();
  const { data: week } = useSupervisorWeek();
  const { data: day } = useSupervisorDay();
  const sum = (key: 'left' | 'in_progress') => (day?.promoters || []).reduce((n, p) => n + p[key], 0);
  const missing = week?.pdvs?.filter((p) => p.missing > 0).length || 0;
  const postponed = week?.pdvs?.filter((p) => p.postponed).length || 0;
  const shown = week?.enabled
    ? [{ label: 'Plano do dia', icon: CalendarCheck, path: '/supervisor/plano-do-dia', desc: `${sum('in_progress')} em execução • ${sum('left')} faltando` },
      { label: 'Semana das lojas', icon: Store, path: '/supervisor/semana', desc: `${missing} faltando • ${postponed} adiada(s)` }, ...tiles]
    : tiles;
  return (
    <SupervisorLayout>
      <div className="p-4 max-w-lg mx-auto space-y-4">
        <h1 className="text-lg font-bold">Painel de Supervisão</h1>
        <p className="text-sm text-muted-foreground">Administração de merchandising dos liderados</p>
        <div className="grid grid-cols-2 gap-3">
          {shown.map((t) => (
            <Card key={t.path} className="cursor-pointer hover:border-primary/40" onClick={() => navigate(t.path)}>
              <CardContent className="p-4 flex flex-col gap-2">
                <t.icon className="h-6 w-6 text-primary" />
                <span className="font-medium text-sm">{t.label}</span>
                <span className="text-xs text-muted-foreground">{t.desc}</span>
              </CardContent>
            </Card>
          ))}
        </div>
        <Button variant="outline" className="w-full" onClick={() => navigate('/supervisor/equipe')}>
          <Users className="h-4 w-4 mr-2" /> Ver equipe detalhada
        </Button>
      </div>
    </SupervisorLayout>
  );
}
