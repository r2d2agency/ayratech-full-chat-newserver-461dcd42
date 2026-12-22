import zlib from 'zlib';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * Diz se a assinatura veio vazia: sem imagem ou com o quadro do app intocado
 * (PNG todo transparente). Versões antigas do app mandam o quadro vazio como se
 * fosse assinatura. Formato que não sabemos ler passa: na dúvida, não bloqueia.
 */
export function isBlankSignature(dataUrl) {
  const base64 = String(dataUrl || '').replace(/^data:[^,]*,/, '').trim();
  if (!base64) return true;
  const buf = Buffer.from(base64, 'base64');
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_MAGIC)) return false;
  try {
    const width = buf.readUInt32BE(16);
    const bitDepth = buf[24];
    const channels = CHANNELS[buf[25]];
    if (!channels || buf[28] !== 0) return false;
    const parts = [];
    for (let at = 8; at + 8 <= buf.length;) {
      const size = buf.readUInt32BE(at);
      if (buf.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(buf.subarray(at + 8, at + 8 + size));
      at += size + 12;
    }
    const raw = zlib.inflateSync(Buffer.concat(parts), { maxOutputLength: 32 * 1024 * 1024 });
    const row = Math.ceil((width * channels * bitDepth) / 8) + 1;
    // O primeiro byte de cada linha é só o filtro do PNG; o resto são os pontos.
    for (let i = 0; i < raw.length; i++) if (i % row !== 0 && raw[i] !== 0) return false;
    return true;
  } catch {
    return false;
  }
}
