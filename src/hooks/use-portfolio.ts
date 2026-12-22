import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

export type SingleBrandConfig = { enabled: boolean; brand_id: string | null };
export type PortfolioPdv = {
  id: string; name: string; city: string | null; state: string | null; client_name: string | null;
  visits_per_week: number; done_this_week: number; products: number; promoters: Array<{ id: string; full_name: string }>;
};

const BASE = "/api/merch/portfolio";

/** Opção de marca única da empresa. Desligada para quem não configurou. */
export function useSingleBrandConfig(enabled = true) {
  return useQuery({
    queryKey: ["single-brand-config"], enabled, staleTime: 5 * 60_000, retry: false,
    queryFn: () => api<SingleBrandConfig>(`${BASE}/config`),
  });
}

export function usePortfolio(enabled: boolean) {
  return useQuery({ queryKey: ["pdv-portfolio"], enabled, queryFn: () => api<{ week_start: string; pdvs: PortfolioPdv[] }>(BASE) });
}

function usePortfolioMutation<T>(path: string, method: "PUT" | "POST") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: T) => api<any>(`${BASE}${path}`, { method, body: body as any }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pdv-portfolio"] });
      qc.invalidateQueries({ queryKey: ["single-brand-config"] });
    },
  });
}

export const useSaveSingleBrand = () => usePortfolioMutation<SingleBrandConfig>("/config", "PUT");
export const useSetVisits = () => usePortfolioMutation<{ pdv_ids: string[]; visits_per_week: number }>("/visits", "PUT");
export const useLinkPromoters = () => usePortfolioMutation<{ pdv_ids: string[]; employee_ids: string[]; remove?: boolean }>("/links", "POST");
