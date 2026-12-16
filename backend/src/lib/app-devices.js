// Quais aparelhos usam o app do colaborador e em que versão cada um está.
//
// O app informa a versão que está rodando (POST /api/promotor/app-device). Apps
// antigos não sabem informar: deles só se sabe que o aparelho foi usado, pelas
// requisições que chegam, e é isso que denuncia uma versão antiga.

import crypto from 'crypto';
import { query } from '../db.js';
import { logWarn } from '../logger.js';
import { once } from './once.js';

const SEEN_EVERY_MS = 30 * 60 * 1000;
const NO_VERSION = 'sem-versao:';

export const ensureAppDevicesTable = once(async () => {
  await query(`CREATE TABLE IF NOT EXISTS collaborator_app_devices (
    employee_id UUID NOT NULL,
    device_id VARCHAR(80) NOT NULL,
    organization_id UUID,
    build_time TIMESTAMPTZ,
    installed BOOLEAN,
    user_agent TEXT,
    first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (employee_id, device_id)
  )`);
  await query(`ALTER TABLE collaborator_app_devices ADD COLUMN IF NOT EXISTS app_hash VARCHAR(64)`);
  await query(`CREATE INDEX IF NOT EXISTS idx_app_devices_org ON collaborator_app_devices(organization_id)`);
});

/** Valida o que o app mandou; null quando não dá para confiar. */
export function parseDeviceReport(body, now = Date.now()) {
  const deviceId = String(body?.device_id || '');
  const built = Date.parse(body?.build_time);
  if (!/^[A-Za-z0-9-]{8,64}$/.test(deviceId)) return null;
  if (!Number.isFinite(built) || built > now + 24 * 60 * 60 * 1000) return null;
  const appHash = /^[a-f0-9]{8,64}$/.test(body?.app_hash || '') ? body.app_hash : null;
  return { deviceId, buildTime: new Date(built).toISOString(), appHash, installed: body?.installed === true };
}

async function saveDevice({ employeeId, organizationId, deviceId, buildTime = null, appHash = null, installed = null, userAgent }) {
  await ensureAppDevicesTable();
  await query(
    `INSERT INTO collaborator_app_devices (employee_id, device_id, organization_id, build_time, installed, user_agent, app_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (employee_id, device_id) DO UPDATE
       SET organization_id = EXCLUDED.organization_id, build_time = EXCLUDED.build_time,
           app_hash = EXCLUDED.app_hash, installed = EXCLUDED.installed, user_agent = EXCLUDED.user_agent, last_seen = NOW()`,
    [employeeId, deviceId, organizationId, buildTime, installed, String(userAgent || '').slice(0, 500), appHash]
  );
}

export const saveDeviceReport = (who, report) => saveDevice({ ...who, ...report });

const lastSeen = new Map();

/** Anota que o aparelho foi usado (no máximo a cada 30 min; nunca atrasa nem derruba a requisição). */
export function noteDeviceSeen({ employeeId, organizationId, userAgent }, now = Date.now()) {
  if (!employeeId) return;
  const ua = String(userAgent || '');
  const deviceId = NO_VERSION + crypto.createHash('md5').update(ua).digest('hex');
  const key = `${employeeId}:${deviceId}`;
  if (now - (lastSeen.get(key) || 0) < SEEN_EVERY_MS) return;
  if (lastSeen.size > 5000) lastSeen.clear();
  lastSeen.set(key, now);
  saveDevice({ employeeId, organizationId, deviceId, userAgent: ua })
    .catch((err) => logWarn('app-devices.seen_failed', { error: err?.message }));
}

/**
 * Aparelhos de uma pessoa, do usado por último ao mais antigo. A anotação "sem
 * versão" só conta quando o aparelho não informou a versão: some se o mesmo
 * navegador informou, ou se outro registro com versão é mais recente.
 */
export function mergeDevices(rows) {
  const at = (d) => new Date(d.last_seen).getTime();
  const reported = rows.filter((d) => d.build_time);
  return rows
    .filter((d) => d.build_time || !reported.some((r) => r.user_agent === d.user_agent || at(r) >= at(d)))
    .sort((a, b) => at(b) - at(a))
    .map(({ build_time, app_hash, installed, user_agent, last_seen }) => ({ build_time, app_hash: app_hash || null, installed, user_agent, last_seen }));
}

export async function listAppDevices(organizationId) {
  await ensureAppDevicesTable();
  const { rows } = await query(
    `SELECT employee_id, build_time, app_hash, installed, user_agent, last_seen
       FROM collaborator_app_devices
      WHERE organization_id = $1 AND last_seen > NOW() - INTERVAL '60 days'`,
    [organizationId]
  );
  const byEmployee = new Map();
  for (const row of rows) byEmployee.set(row.employee_id, [...(byEmployee.get(row.employee_id) || []), row]);
  for (const [id, list] of byEmployee) byEmployee.set(id, mergeDevices(list));
  return byEmployee;
}
