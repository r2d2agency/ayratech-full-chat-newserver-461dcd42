import { db } from './offline-db';

/**
 * Espera a foto local terminar de subir e devolve o endereço no servidor;
 * null se não der tempo (aí o registro vai para a fila junto com a foto).
 */
export async function waitForUploadedPhoto(ref: string, timeoutMs = 12000): Promise<string | null> {
  if (!ref.startsWith('local-file://')) return ref;
  const localId = ref.replace('local-file://', '');
  const deadline = Date.now() + timeoutMs;
  while (navigator.onLine && Date.now() < deadline) {
    const mapping = await db.upload_mappings.get(localId).catch(() => undefined);
    if (mapping) return mapping.serverUrl;
    await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}
