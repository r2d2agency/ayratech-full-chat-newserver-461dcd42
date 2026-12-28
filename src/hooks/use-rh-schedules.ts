import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

// A escala muda o cálculo do ponto: as telas do RH precisam reler os dados. A lista
// de colaboradores fica de fora para não mexer no cadastro aberto.
const refreshRh = (qc: ReturnType<typeof useQueryClient>) =>
  qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('rh-') && q.queryKey[0] !== 'rh-employees' });

export interface PersonSchedule {
  id: string; full_name: string; position: string | null; schedule_id: string | null; schedule_name: string | null;
}
export function useSchedulesOnDate(date: string, enabled: boolean) {
  return useQuery({
    queryKey: ['rh-schedules-on-date', date],
    queryFn: () => api<PersonSchedule[]>(`/api/rh/employee-schedules/on-date?date=${date}`),
    enabled: enabled && !!date,
  });
}
export function useApplySchedulePeriod() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { schedule_id: string; start_date: string; end_date: string | null; employee_ids: string[] }) =>
      api<{ applied_count: number; skipped_closed: string[] }>('/api/rh/employee-schedules/period', { method: 'POST', body }),
    onSuccess: () => refreshRh(qc),
  });
}

export function useSchedules() {
  return useQuery({ queryKey: ['rh-schedules'], queryFn: () => api<any[]>('/api/rh/schedules') });
}
export function useSaveSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: any) =>
      id ? api(`/api/rh/schedules/${id}`, { method: 'PUT', body })
         : api('/api/rh/schedules', { method: 'POST', body }),
    onSuccess: () => refreshRh(qc),
  });
}
export function useDeleteSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/rh/schedules/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-schedules'] }),
  });
}
export function useScheduleAssignments(scheduleId?: string) {
  return useQuery({
    queryKey: ['rh-schedule-assignments', scheduleId],
    queryFn: () => api<any[]>(`/api/rh/schedules/${scheduleId}/assignments`),
    enabled: !!scheduleId,
  });
}
export function useAssignSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: any) => api<any>('/api/rh/employee-schedules', { method: 'POST', body }),
    onSuccess: () => refreshRh(qc),
  });
}
export function useRemoveAssignment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/rh/employee-schedules/${id}`, { method: 'DELETE' }),
    onSuccess: () => refreshRh(qc),
  });
}

export function useNovemberScheduleCorrectionPreview(enabled: boolean) {
  return useQuery({
    queryKey: ['rh-november-2026-schedule-correction-preview'],
    queryFn: () => api<Array<{
      assignment_id: string;
      employee_id: string;
      full_name: string;
      schedule_name: string;
      start_date: string;
      corrected_start_date: string;
    }>>('/api/rh/employee-schedules/november-2026-correction-preview'),
    enabled,
  });
}

export function useCorrectNovemberSchedules() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ ok: boolean; corrected_count: number }>(
      '/api/rh/employee-schedules/november-2026-correction',
      { method: 'POST', body: {} },
    ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['rh-schedules'] });
      qc.invalidateQueries({ queryKey: ['rh-schedule-assignments'] });
      qc.invalidateQueries({ queryKey: ['rh-employee-schedule'] });
      qc.invalidateQueries({ queryKey: ['rh-cartao-ponto'] });
      qc.invalidateQueries({ queryKey: ['rh-consolidated-timesheet'] });
      qc.invalidateQueries({ queryKey: ['rh-november-2026-schedule-correction-preview'] });
    },
  });
}

export function useEmployeeSchedule(employeeId?: string) {
  return useQuery({
    queryKey: ['rh-employee-schedule', employeeId],
    queryFn: () => api<any>(`/api/rh/employees/${employeeId}/schedule`),
    enabled: !!employeeId,
  });
}

export function useTotemDevices() {
  return useQuery({ queryKey: ['rh-totem-devices'], queryFn: () => api<any[]>('/api/rh/totem-devices') });
}
export function useCreateTotemDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: any) => api('/api/rh/totem-devices', { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-totem-devices'] }),
  });
}
export function useDeleteTotemDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/rh/totem-devices/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-totem-devices'] }),
  });
}
