// Empresas (CNPJs) de uma mesma organização e a empresa de cada colaborador ao
// longo do tempo. O histórico existe para um cartão de ponto antigo continuar
// saindo com o CNPJ da época depois de uma transferência.
import { query } from '../db.js';
import { linksInPeriod } from './company-rules.js';

export { cleanCnpj, isValidCnpj, linkOn, linksInPeriod } from './company-rules.js';

let schemaReady = null;
export function ensureCompanySchema() {
  schemaReady ||= query(`
    CREATE TABLE IF NOT EXISTS rh_companies (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL,
      legal_name VARCHAR(255) NOT NULL,
      trade_name VARCHAR(255),
      cnpj VARCHAR(14) NOT NULL,
      address TEXT,
      city VARCHAR(100),
      state VARCHAR(2),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (organization_id, cnpj)
    );
    CREATE TABLE IF NOT EXISTS employee_company_links (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL,
      employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      company_id UUID NOT NULL REFERENCES rh_companies(id) ON DELETE RESTRICT,
      start_date DATE NOT NULL,
      created_by UUID,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (employee_id, start_date)
    );
    CREATE INDEX IF NOT EXISTS idx_employee_company_links_org ON employee_company_links(organization_id);
  `).catch((err) => { schemaReady = null; throw err; });
  return schemaReady;
}

/** Map employee_id -> vínculos. Sem `employeeId`, da organização toda. */
export async function loadLinks(orgId, employeeId = null) {
  await ensureCompanySchema();
  const { rows } = await query(
    `SELECT employee_id, company_id, to_char(start_date, 'YYYY-MM-DD') AS start_date
       FROM employee_company_links
      WHERE organization_id = $1 AND ($2::uuid IS NULL OR employee_id = $2::uuid)`,
    [orgId, employeeId]
  );
  const map = new Map();
  for (const row of rows) map.set(row.employee_id, [...(map.get(row.employee_id) || []), row]);
  return map;
}

/** Empregador(es) a imprimir num documento do período. [] = sem empresa definida. */
export async function employersInPeriod(orgId, employeeId, start, end) {
  const links = (await loadLinks(orgId, employeeId)).get(employeeId) || [];
  if (!links.length) return [];
  const { rows } = await query(`SELECT id, legal_name, cnpj FROM rh_companies WHERE organization_id = $1`, [orgId]);
  const byId = new Map(rows.map((c) => [c.id, c]));
  return linksInPeriod(links, start, end).map(({ company_id, from, to }) => ({
    legal_name: byId.get(company_id)?.legal_name, cnpj: byId.get(company_id)?.cnpj, from, to,
  }));
}
