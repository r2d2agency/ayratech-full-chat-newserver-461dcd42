import { useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { DayPanel } from '@/lib/day-plan';
import type { WeekPanel } from '@/lib/week-panel';

const supervisorApi = async <T>(endpoint: string, options: any = {}): Promise<T> => {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = localStorage.getItem('supervisor_token');
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const url = `${(import.meta.env.VITE_API_URL || '').replace(/\/$/, '')}${endpoint}`;
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error || 'Erro');
  return data as T;
};

export { supervisorApi };

/** Plano do dia da equipe (só empresas com escolha de loja ligada). */
export function useSupervisorDay(date = '') {
  return useQuery({
    queryKey: ['supervisor-day-plans', date],
    queryFn: () => supervisorApi<DayPanel>(`/api/supervisor/day-plans${date ? `?date=${date}` : ''}`),
    placeholderData: (old) => old,
    refetchInterval: 60_000,
  });
}

/** Semana das lojas da equipe (só empresas com escolha de loja ligada). */
export function useSupervisorWeek(start = '') {
  return useQuery({
    queryKey: ['supervisor-week', start],
    queryFn: () => supervisorApi<WeekPanel>(`/api/supervisor/week${start ? `?start=${start}` : ''}`),
    placeholderData: (old) => old,
  });
}

export function useSupervisorMe() {
  return useQuery({
    queryKey: ['supervisor-me'],
    queryFn: () => supervisorApi<any>('/api/supervisor/me'),
  });
}

export function useSupervisorRoutes(filters?: { promoter_id?: string; date_from?: string; date_to?: string }) {
  const params = new URLSearchParams();
  if (filters?.promoter_id) params.set('promoter_id', filters.promoter_id);
  if (filters?.date_from) params.set('date_from', filters.date_from);
  if (filters?.date_to) params.set('date_to', filters.date_to);
  const qs = params.toString();
  return useQuery({
    queryKey: ['supervisor-routes', qs],
    queryFn: () => supervisorApi<any[]>(`/api/supervisor/routes${qs ? `?${qs}` : ''}`),
  });
}

export function useSupervisorUpdateRoute() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: any) => supervisorApi<any>(`/api/supervisor/routes/${id}`, { method: 'PUT', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['supervisor-routes'] }),
  });
}

export function useSupervisorAddSupport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ routeId, employee_id }: any) => supervisorApi<any>(`/api/supervisor/routes/${routeId}/support`, { method: 'POST', body: { employee_id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['supervisor-routes'] }),
  });
}

export function useSupervisorRouteExecutions(routeId?: string) {
  return useQuery({
    queryKey: ['supervisor-route-executions', routeId],
    enabled: !!routeId,
    queryFn: () => supervisorApi<any[]>(`/api/supervisor/routes/${routeId}/executions`),
  });
}

export function useSupervisorTeam() {
  return useQuery({
    queryKey: ['supervisor-team'],
    queryFn: () => supervisorApi<any[]>('/api/supervisor/team'),
  });
}

export function useSupervisorTeamPunches(filters?: { employee_id?: string; date?: string; days?: number }) {
  const params = new URLSearchParams();
  if (filters?.employee_id) params.set('employee_id', filters.employee_id);
  if (filters?.date) params.set('date', filters.date);
  if (filters?.days) params.set('days', String(filters.days));
  const qs = params.toString();
  return useQuery({
    queryKey: ['supervisor-team-punches', qs],
    queryFn: () => supervisorApi<any[]>(`/api/supervisor/team/punches${qs ? `?${qs}` : ''}`),
  });
}

export function useSupervisorRoutePhotos(routeId?: string) {
  return useQuery({
    queryKey: ['supervisor-route-photos', routeId],
    enabled: !!routeId,
    queryFn: () => supervisorApi<any[]>(`/api/supervisor/routes/${routeId}/photos`),
  });
}
