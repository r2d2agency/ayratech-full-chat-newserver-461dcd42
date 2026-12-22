import { useCallback, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

export type Company = {
  id: string; legal_name: string; trade_name: string | null; cnpj: string;
  address: string | null; city: string | null; state: string | null;
};

export const companyName = (c: Pick<Company, "legal_name" | "trade_name">) => c.trade_name || c.legal_name;

/** 11.222.333/0001-81. Desde 2026 o CNPJ pode ter letras, por isso não filtra só dígitos. */
export const formatCompanyCnpj = (value?: string | null) => {
  const c = String(value ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 14);
  return [c.slice(0, 2), c.slice(2, 5) && `.${c.slice(2, 5)}`, c.slice(5, 8) && `.${c.slice(5, 8)}`,
    c.slice(8, 12) && `/${c.slice(8, 12)}`, c.slice(12) && `-${c.slice(12)}`].join("");
};

export function useCompanies() {
  return useQuery({ queryKey: ["rh-companies"], queryFn: () => api<Company[]>("/api/rh/companies"), staleTime: 60000 });
}

/** Empresa atual de cada colaborador. */
export function useCurrentCompanies() {
  return useQuery({
    queryKey: ["rh-companies", "current"],
    queryFn: () => api<Record<string, string>>("/api/rh/companies/current"),
    staleTime: 60000,
  });
}

function useCompanyMutation<T>(mutationFn: (data: T) => Promise<any>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["rh-companies"] });
      qc.invalidateQueries({ queryKey: ["rh-cartao-ponto"] });
    },
  });
}

export const useSaveCompany = () => useCompanyMutation(({ id, ...body }: Partial<Company>) =>
  api<Company>(id ? `/api/rh/companies/${id}` : "/api/rh/companies", { method: id ? "PUT" : "POST", body }));

export const useDeleteCompany = () => useCompanyMutation((id: string) => api(`/api/rh/companies/${id}`, { method: "DELETE" }));

export const useAssignCompany = () => useCompanyMutation(
  (body: { company_id: string; employee_ids: string[]; start_date?: string; whole_history?: boolean; only_missing?: boolean }) =>
    api<{ count: number; kept: number }>("/api/rh/companies/assign", { method: "POST", body }));

export const ALL_COMPANIES = "all";
export const NO_COMPANY = "none";

/** Filtro por empresa de uma tela. Sem empresas cadastradas, não filtra nada. */
export function useCompanyFilter(initial = ALL_COMPANIES) {
  const { data: companies = [] } = useCompanies();
  const { data: current = {} } = useCurrentCompanies();
  const [value, setValue] = useState(initial);
  const active = companies.length > 0 && value !== ALL_COMPANIES;
  const matches = useCallback((employeeId?: string | null) => {
    if (!active) return true;
    const company = employeeId ? current[employeeId] : undefined;
    return value === NO_COMPANY ? !company : company === value;
  }, [active, value, current]);
  const nameOf = useCallback((employeeId: string) => {
    const company = companies.find((c) => c.id === current[employeeId]);
    return company ? companyName(company) : null;
  }, [companies, current]);
  const selected = companies.find((c) => c.id === value);
  const label = !active ? null : selected ? companyName(selected) : "Sem empresa";
  return { companies, value, setValue, active, matches, nameOf, label };
}
