import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { keepWhileSearching } from '@/lib/keep-search-results';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

// ===== EMPLOYEES =====
export function useEmployees(filters?: { status?: string; search?: string; department_id?: string; branch_id?: string; brand_id?: string }) {
  const search = useDebouncedValue(filters?.search);
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.department_id) params.set('department_id', filters.department_id);
  if (filters?.branch_id) params.set('branch_id', filters.branch_id);
  if (filters?.brand_id) params.set('brand_id', filters.brand_id);
  const filtersKey = params.toString();
  if (search) params.set('search', search);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-employees', qs, filtersKey],
    placeholderData: keepWhileSearching(filtersKey),
    queryFn: () => api<any[]>(`/api/rh/employees${qs ? `?${qs}` : ''}`),
  });
}

export function useEmployee(id?: string) {
  return useQuery({
    queryKey: ['rh-employee', id],
    queryFn: () => api<any>(`/api/rh/employees/${id}`),
    enabled: !!id,
  });
}

export function useCreateEmployee() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/employees', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-employees'] }),
  });
}

export function useUpdateEmployee() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: any) => api<any>(`/api/rh/employees/${id}`, { method: 'PUT', body: data }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['rh-employees'] });
      qc.invalidateQueries({ queryKey: ['rh-employee'] });
    },
  });
}

export function useSyncEmployeeSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, schedule_id }: { id: string; schedule_id: string }) =>
      api<any>(`/api/rh/employees/${id}/sync-schedule`, { method: 'POST', body: { schedule_id } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['rh-employees'] });
      qc.invalidateQueries({ queryKey: ['rh-employee'] });
    },
  });
}

export function useFacialAlerts() {
  return useQuery({
    queryKey: ['rh-facial-alerts'],
    queryFn: () => api<any[]>('/api/rh/facial-recognition/disabled-alerts'),
  });
}

export function useDeleteEmployee() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: string | { id: string; hard?: boolean }) => {
      const id = typeof input === 'string' ? input : input.id;
      const hard = typeof input === 'string' ? false : !!input.hard;
      const url = `/api/rh/employees/${id}${hard ? '?hard=true' : ''}`;
      return api<any>(url, { method: 'DELETE' });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-employees'] }),
  });
}

// ===== TIME RECORDS =====
export function useTimeRecords(filters?: { employee_id?: string; start_date?: string; end_date?: string }) {
  const params = new URLSearchParams();
  if (filters?.employee_id) params.set('employee_id', filters.employee_id);
  if (filters?.start_date) params.set('start_date', filters.start_date);
  if (filters?.end_date) params.set('end_date', filters.end_date);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-time-records', qs],
    queryFn: () => api<any[]>(`/api/rh/time-records${qs ? `?${qs}` : ''}`),
  });
}

export function useSaveTimeRecord() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/time-records', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-time-records'] }),
  });
}

// ===== PAYSLIPS =====
export function usePayslips(filters?: { employee_id?: string; reference_month?: string }) {
  const params = new URLSearchParams();
  if (filters?.employee_id) params.set('employee_id', filters.employee_id);
  if (filters?.reference_month) params.set('reference_month', filters.reference_month);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-payslips', qs],
    queryFn: () => api<any[]>(`/api/rh/payslips${qs ? `?${qs}` : ''}`),
  });
}

export function useCreatePayslip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/payslips', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-payslips'] }),
  });
}

export function useUpdatePayslip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: any) => api<any>(`/api/rh/payslips/${id}`, { method: 'PUT', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-payslips'] }),
  });
}

export function useImportPayslip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/payslips/import', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-payslips'] }),
  });
}

export function useBulkMatchPayslips() {
  return useMutation({
    mutationFn: (data: { filenames: string[] }) =>
      api<any>('/api/rh/payslips/bulk-match', { method: 'POST', body: data }),
  });
}

export function useBulkImportPayslips() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      reference_month: string;
      payment_type?: string;
      send_for_signature?: boolean;
      items: Array<{ employee_id: string; pdf_url: string; filename?: string; notes?: string }>;
    }) => api<any>('/api/rh/payslips/bulk-import', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-payslips'] }),
  });
}

// ===== ABSENCES =====
export function useAbsences(employeeId?: string) {
  const params = employeeId ? `?employee_id=${employeeId}` : '';
  return useQuery({
    queryKey: ['rh-absences', employeeId],
    queryFn: () => api<any[]>(`/api/rh/absences${params}`),
  });
}

export function useCreateAbsence() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/absences', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-absences'] }),
  });
}

// ===== SUPPORT TABLES =====
export function useBranches() {
  return useQuery({ queryKey: ['rh-branches'], queryFn: () => api<any[]>('/api/rh/branches') });
}
export function useCreateBranch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/branches', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-branches'] }),
  });
}

export function useRhDepartments() {
  return useQuery({ queryKey: ['rh-departments'], queryFn: () => api<any[]>('/api/rh/rh-departments') });
}
export function useCreateRhDepartment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/rh-departments', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-departments'] }),
  });
}
export function useDeleteRhDepartment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<any>(`/api/rh/rh-departments/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-departments'] }),
  });
}

// ===== POSITIONS (CARGOS) =====
export function useRhPositions() {
  return useQuery({ queryKey: ['rh-positions'], queryFn: () => api<any[]>('/api/rh/positions') });
}
export function useCreateRhPosition() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/positions', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-positions'] }),
  });
}
export function useDeleteRhPosition() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<any>(`/api/rh/positions/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-positions'] }),
  });
}

export function useDeleteBranch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<any>(`/api/rh/branches/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-branches'] }),
  });
}

// ===== WORKER PROFILES (PERFIS FUNCIONAIS) =====
export function useWorkerProfiles() {
  return useQuery({ queryKey: ['rh-worker-profiles'], queryFn: () => api<any[]>('/api/rh/worker-profiles') });
}
export function useCreateWorkerProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/worker-profiles', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-worker-profiles'] }),
  });
}
export function useDeleteWorkerProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<any>(`/api/rh/worker-profiles/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-worker-profiles'] }),
  });
}

export function useCostCenters() {
  return useQuery({ queryKey: ['rh-cost-centers'], queryFn: () => api<any[]>('/api/rh/cost-centers') });
}
export function useCreateCostCenter() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/cost-centers', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-cost-centers'] }),
  });
}

// ===== APP PUNCHES (from promotor app) =====
export function useAppPunches(filters?: { employee_id?: string; start_date?: string; end_date?: string }) {
  const params = new URLSearchParams();
  if (filters?.employee_id) params.set('employee_id', filters.employee_id);
  if (filters?.start_date) params.set('start_date', filters.start_date);
  if (filters?.end_date) params.set('end_date', filters.end_date);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-app-punches', qs],
    queryFn: () => api<any[]>(`/api/rh/app-punches${qs ? `?${qs}` : ''}`),
  });
}



function invalidatePunches(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['rh-app-punches'] });
  qc.invalidateQueries({ queryKey: ['rh-consolidated-timesheet'] });
  qc.invalidateQueries({ queryKey: ['rh-punch-divergences'] });
}

export function useCreatePunch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/app-punches', { method: 'POST', body: data }),
    onSuccess: () => invalidatePunches(qc),
  });
}

export function useUpdatePunch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: any) => api<any>(`/api/rh/app-punches/${id}`, { method: 'PATCH', body: data }),
    onSuccess: () => invalidatePunches(qc),
  });
}

export function useDeletePunch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api<any>(`/api/rh/app-punches/${id}?reason=${encodeURIComponent(reason)}`, { method: 'DELETE' }),
    onSuccess: () => invalidatePunches(qc),
  });
}


// ===== SYNC DIAGNOSTICS =====
export function useSyncDiagnostics() {
  return useQuery({
    queryKey: ['rh-sync-diagnostics'],
    queryFn: () => api<any>('/api/rh/sync-diagnostics'),
    refetchInterval: 15000,
  });
}

// ===== CONSOLIDATED TIMESHEET =====
export function useConsolidatedTimesheet(filters?: { employee_id?: string; start_date?: string; end_date?: string }) {
  const params = new URLSearchParams();
  if (filters?.employee_id) params.set('employee_id', filters.employee_id);
  if (filters?.start_date) params.set('start_date', filters.start_date);
  if (filters?.end_date) params.set('end_date', filters.end_date);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-consolidated-timesheet', qs],
    queryFn: () => api<any[]>(`/api/rh/consolidated-timesheet${qs ? `?${qs}` : ''}`),
  });
}

// ===== CARTAO DE PONTO =====

export type CartaoPunch = {
  id: string;
  punch_type: string;
  punched_at: string;
  time: string | null;
  source: string;
  adjustment_reason: string | null;
};

export type CartaoDay = {
  date: string;                 // sempre 'YYYY-MM-DD', nunca Date
  isoDow: number | null;        // 1 = segunda ... 7 = domingo
  dayType: 'util' | 'folga' | 'feriado' | 'ausencia' | 'atestado';
  holidayName: string | null;
  absenceType: string | null;
  medicalCid?: string | null;
  medicalHours?: string | null;
  medicalPartial?: boolean;
  medicalPending?: boolean;     // há atestado lançado que o RH ainda não aprovou
  abono?: string | null;        // horas abonadas num dia que também teve batida
  schedule: { entry: string; exit: string; name: string | null };
  expected: string;
  punches: CartaoPunch[];
  workedMinutes: number;
  creditMinutes: number;
  debitMinutes: number;
  worked: string;               // '--' quando não há batida
  credit: string;
  debit: string;
  closed: boolean;
};

export type CartaoPonto = {
  employee: {
    id: string;
    full_name: string;
    cpf?: string;
    position?: string;
    work_schedule?: string;
    termination_date?: string | null; // só quando o status é desligado
  };
  /** Empregador no período; mais de um quando houve transferência. Vazio = sem empresa definida. */
  employers?: Array<{ legal_name: string; cnpj: string; from: string; to: string }>;
  period: { start: string; end: string };
  days: CartaoDay[];
  totals: {
    workedMinutes: number;
    expectedMinutes: number;
    creditMinutes: number;
    debitMinutes: number;
    balanceMinutes: number;
    saldoMinutes: number;
    daysWorked: number;
    daysAbsent: number;
    worked: string;
    expected: string;
    credit: string;
    debit: string;
  };
  // Saldo broken down by reference month. A period can straddle two months and
  // the legal figure is monthly, so the manager reads one line per month.
  monthBank: Array<{
    reference_month: string;
    workedMinutes: number;
    expectedMinutes: number;
    worked: string;
    expected: string;
    creditMinutes: number;
    debitMinutes: number;
    daysWorked: number;
    daysAbsent: number;
    saldoMinutes: number;
    saldo: string;
    status: 'banco' | 'deficit' | 'nivel';
  }>;
  yearToDate: {
    from: string;
    to: string;
    creditMinutes: number;
    debitMinutes: number;
    workedMinutes: number;
    expectedMinutes: number;
    balanceMinutes: number;
    saldoMinutes: number;
    credit: string;
    debit: string;
    worked: string;
    expected: string;
    balance: string;
    saldo: string;
  };
  warning?: string;
};

export function useCartaoPonto(filters?: { employee_id?: string; start?: string; end?: string }) {
  // Sem colaborador a tabela não carrega: a ficha é de UMA pessoa, não da empresa.
  return useQuery({
    queryKey: ['rh-cartao-ponto', filters?.employee_id || '', filters?.start || '', filters?.end || ''],
    queryFn: () => {
      const params = new URLSearchParams();
      if (filters?.employee_id) params.set('employee_id', filters.employee_id);
      if (filters?.start) params.set('start', filters.start);
      if (filters?.end) params.set('end', filters.end);
      return api<CartaoPonto>(`/api/rh/ponto/cartao?${params.toString()}`);
    },
    enabled: Boolean(filters?.employee_id && filters?.start && filters?.end),
  });
}

export function useCartaoPontoUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { employee_id: string; date: string; times: string[]; types?: string[]; reason: string }) =>
      api<{ ok: boolean; date: string; times: string[]; previous: number }>('/api/rh/ponto/cartao', {
        method: 'PUT',
        body: payload,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['rh-cartao-ponto'] });
      qc.invalidateQueries({ queryKey: ['rh-cartao-ponto-audit'] });
      qc.invalidateQueries({ queryKey: ['rh-consolidated-timesheet'] });
      qc.invalidateQueries({ queryKey: ['rh-punch-divergences'] });
    },
  });
}

export type CartaoAuditEntry = {
  id: string;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  action: string;
  created_at: string;
  editor_name: string | null;
};

export function useCartaoPontoAudit(filters?: { employee_id?: string; date?: string }) {
  return useQuery({
    queryKey: ['rh-cartao-ponto-audit', filters?.employee_id || '', filters?.date || ''],
    queryFn: () => {
      const params = new URLSearchParams();
      if (filters?.employee_id) params.set('employee_id', filters.employee_id);
      if (filters?.date) params.set('date', filters.date);
      return api<CartaoAuditEntry[]>(`/api/rh/ponto/cartao/audit?${params.toString()}`);
    },
    enabled: Boolean(filters?.employee_id && filters?.date),
  });
}

export function usePeriodClose() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { employee_id: string; start: string; end: string; closed: boolean }) =>
      api<{ ok: boolean; closed: boolean; months: string[] }>('/api/rh/ponto/cartao/period-close', {
        method: 'POST',
        body: payload,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['rh-cartao-ponto'] });
      qc.invalidateQueries({ queryKey: ['rh-cartao-ponto-active-closure'] });
      qc.invalidateQueries({ queryKey: ['rh-period-closed'] });
    },
  });
}

export function usePeriodCloseActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { reference_month: string; employee_ids?: string[] }) =>
      api<{ ok: boolean; reference_month: string; closed_count: number }>('/api/rh/ponto/cartao/period-close-active', {
        method: 'POST',
        body: payload,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['rh-cartao-ponto'] });
      qc.invalidateQueries({ queryKey: ['rh-cartao-ponto-active-closure'] });
      qc.invalidateQueries({ queryKey: ['rh-period-closed'] });
    },
  });
}

export type ClosedPeriod = { id: string; full_name: string; status: string | null; start: string; end: string; partial: boolean };

/** Pontos fechados no mês (inteiros ou parciais), incluindo desligados. */
export function useClosedPeriods(referenceMonth: string, enabled = true) {
  return useQuery({
    queryKey: ['rh-period-closed', referenceMonth],
    queryFn: () => api<ClosedPeriod[]>(`/api/rh/ponto/cartao/period-closed?reference_month=${encodeURIComponent(referenceMonth)}`),
    enabled: enabled && /^\d{4}-(0[1-9]|1[0-2])$/.test(referenceMonth),
  });
}

export function usePeriodCloseActiveStatus(referenceMonth: string, enabled = true) {
  return useQuery({
    queryKey: ['rh-cartao-ponto-active-closure', referenceMonth],
    queryFn: () => api<Array<{ id: string; full_name: string; closed: boolean }>>(
      `/api/rh/ponto/cartao/period-close-active?reference_month=${encodeURIComponent(referenceMonth)}`
    ),
    enabled: enabled && /^\d{4}-(0[1-9]|1[0-2])$/.test(referenceMonth),
  });
}

// ===== PUNCH DIVERGENCES =====
export function usePunchDivergences(filters?: { start_date?: string; end_date?: string }) {
  const params = new URLSearchParams();
  if (filters?.start_date) params.set('start_date', filters.start_date);
  if (filters?.end_date) params.set('end_date', filters.end_date);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-punch-divergences', qs],
    queryFn: () => api<any[]>(`/api/rh/punch-divergences${qs ? `?${qs}` : ''}`),
  });
}

// ===== AUDIT =====

// ===== DASHBOARD =====
export function useRhDashboard() {
  return useQuery({
    queryKey: ['rh-dashboard'],
    queryFn: () => api<any>('/api/rh/dashboard-stats'),
    refetchInterval: 60000,
  });
}

// ===== VACATIONS =====
export function useVacations(filters?: { employee_id?: string; status?: string }) {
  const params = new URLSearchParams();
  if (filters?.employee_id) params.set('employee_id', filters.employee_id);
  if (filters?.status) params.set('status', filters.status);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-vacations', qs],
    queryFn: () => api<any[]>(`/api/rh/vacations${qs ? `?${qs}` : ''}`),
  });
}

export function useCreateVacation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/vacations', { method: 'POST', body: data }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['rh-vacations'] }); qc.invalidateQueries({ queryKey: ['rh-employees'] }); qc.invalidateQueries({ queryKey: ['rh-cartao-ponto'] }); qc.invalidateQueries({ queryKey: ['rh-punch-divergences'] }); qc.invalidateQueries({ queryKey: ['rh-dashboard'] }); },
  });
}

export function useUpdateVacation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: any) => api<any>(`/api/rh/vacations/${id}`, { method: 'PUT', body: data }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['rh-vacations'] }); qc.invalidateQueries({ queryKey: ['rh-dashboard'] }); },
  });
}

// ===== MEDICAL CERTIFICATES =====
export function useMedicalCertificates(filters?: { employee_id?: string; validated?: string }) {
  const params = new URLSearchParams();
  if (filters?.employee_id) params.set('employee_id', filters.employee_id);
  if (filters?.validated !== undefined) params.set('validated', filters.validated);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-medical-certs', qs],
    queryFn: () => api<any[]>(`/api/rh/medical-certificates${qs ? `?${qs}` : ''}`),
  });
}

export function useCreateMedicalCertificate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/medical-certificates', { method: 'POST', body: data }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['rh-medical-certs'] }); qc.invalidateQueries({ queryKey: ['rh-dashboard'] }); qc.invalidateQueries({ queryKey: ['rh-cartao-ponto'] }); qc.invalidateQueries({ queryKey: ['rh-time-records'] }); },
  });
}

export function useUpdateMedicalCertificate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: any) => api<any>(`/api/rh/medical-certificates/${id}`, { method: 'PUT', body: data }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['rh-medical-certs'] }); qc.invalidateQueries({ queryKey: ['rh-medical-history'] }); qc.invalidateQueries({ queryKey: ['rh-dashboard'] }); qc.invalidateQueries({ queryKey: ['rh-cartao-ponto'] }); qc.invalidateQueries({ queryKey: ['rh-time-records'] }); },
  });
}

export function useMedicalCertificateHistory(id?: string) {
  return useQuery({
    queryKey: ['rh-medical-history', id],
    queryFn: () => api<any[]>(`/api/rh/medical-certificates/${id}/history`),
    enabled: !!id,
  });
}

export function useValidateMedicalCertificate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: any) => api<any>(`/api/rh/medical-certificates/${id}/validate`, { method: 'PUT', body: data }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['rh-medical-certs'] }); qc.invalidateQueries({ queryKey: ['rh-dashboard'] }); qc.invalidateQueries({ queryKey: ['rh-cartao-ponto'] }); qc.invalidateQueries({ queryKey: ['rh-time-records'] }); },
  });
}

// ===== DOCUMENTS =====
export function useRhDocuments(filters?: { employee_id?: string; doc_type?: string }) {
  const params = new URLSearchParams();
  if (filters?.employee_id) params.set('employee_id', filters.employee_id);
  if (filters?.doc_type) params.set('doc_type', filters.doc_type);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-documents', qs],
    queryFn: () => api<any[]>(`/api/rh/documents${qs ? `?${qs}` : ''}`),
  });
}

export function useCreateRhDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/documents', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-documents'] }),
  });
}

export function useValidateRhDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: any) => api<any>(`/api/rh/documents/${id}/validate`, { method: 'PUT', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-documents'] }),
  });
}

export function useDeleteRhDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<any>(`/api/rh/documents/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-documents'] }),
  });
}

export function useRhAuditLog(entityType?: string, entityId?: string) {
  const params = new URLSearchParams();
  if (entityType) params.set('entity_type', entityType);
  if (entityId) params.set('entity_id', entityId);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-audit', qs],
    queryFn: () => api<any[]>(`/api/rh/audit-log${qs ? `?${qs}` : ''}`),
  });
}

// ===== HOLIDAYS =====
export function useHolidays(filters?: { year?: string; type?: string }) {
  const params = new URLSearchParams();
  if (filters?.year) params.set('year', filters.year);
  if (filters?.type) params.set('type', filters.type);
  const qs = params.toString();
  return useQuery({
    queryKey: ['rh-holidays', qs],
    queryFn: () => api<any[]>(`/api/rh/holidays${qs ? `?${qs}` : ''}`),
  });
}

export function useCreateHoliday() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/holidays', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-holidays'] }),
  });
}

export function useUpdateHoliday() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api<any>(`/api/rh/holidays/${id}`, { method: 'PUT', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-holidays'] }),
  });
}

export function useBulkImportHolidays() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (holidays: any[]) => api<any>('/api/rh/holidays/bulk', { method: 'POST', body: { holidays } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-holidays'] }),
  });
}

export function useDeleteHoliday() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<any>(`/api/rh/holidays/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-holidays'] }),
  });
}

// ===== SERVICE REGIONS =====
export function useServiceRegions() {
  return useQuery({
    queryKey: ['rh-regions'],
    queryFn: () => api<any[]>('/api/rh/regions'),
  });
}

export function useCreateRegion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: any) => api<any>('/api/rh/regions', { method: 'POST', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-regions'] }),
  });
}

export function useUpdateRegion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: any) => api<any>(`/api/rh/regions/${id}`, { method: 'PUT', body: data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-regions'] }),
  });
}

export function useDeleteRegion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<any>(`/api/rh/regions/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-regions'] }),
  });
}

export function useLinkPDVsToRegion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ regionId, pdv_ids }: { regionId: string; pdv_ids: string[] }) =>
      api<any>(`/api/rh/regions/${regionId}/pdvs`, { method: 'POST', body: { pdv_ids } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rh-regions'] }),
  });
}

export function useRegionPDVs(regionId?: string) {
  return useQuery({
    queryKey: ['rh-region-pdvs', regionId],
    queryFn: () => api<any[]>(`/api/rh/regions/${regionId}/pdvs`),
    enabled: !!regionId,
  });
}

// ===== GEOCODING =====
export function useGeocode() {
  return useMutation({
    mutationFn: (data: { address?: string; address_number?: string; complement?: string; neighborhood?: string; city?: string; state?: string; zip_code?: string }) =>
      api<any>('/api/rh/geocode', { method: 'POST', body: data }),
  });
}

// ===== MAP DATA =====
export function useRhMapData() {
  return useQuery({
    queryKey: ['rh-map-data'],
    queryFn: () => api<any>('/api/rh/map-data'),
  });
}

// ===== MONITORING & LOGS =====
export function useRhRuntimeLogs(filters: { level?: string; limit?: number; event_prefix?: string } = {}) {
  const queryParams = new URLSearchParams();
  if (filters.level && filters.level !== 'all') queryParams.append('level', filters.level);
  if (filters.limit) queryParams.append('limit', filters.limit.toString());
  if (filters.event_prefix) queryParams.append('event_prefix', filters.event_prefix);

  return useQuery({
    queryKey: ['rh-runtime-logs', filters],
    queryFn: () => api<any[]>(`/api/rh/runtime-logs?${queryParams.toString()}`),
    refetchInterval: 5000,
  });
}

export function useRhConnectedDevices() {
  return useQuery({
    queryKey: ['rh-connected-devices'],
    queryFn: () => api<any[]>('/api/rh/connected-devices'),
    refetchInterval: 30000,
  });
}
