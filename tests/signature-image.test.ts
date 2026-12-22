import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { isBlankSignature } from '../backend/src/lib/signature-image.js';

function chunk(type: string, data: Buffer) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  return Buffer.concat([size, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

/** PNG RGBA como o canvas do app gera; `filter` é o byte de filtro de cada linha. */
function png(width: number, height: number, filter: number, ink = false) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 6;
  const row = width * 4 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) raw[y * row] = filter;
  if (ink) raw[row * 2 + 8] = 255;
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

test('quadro intocado ou sem imagem é assinatura em branco', () => {
  for (const empty of [undefined, null, '', 'data:image/png;base64,', 'data:,']) assert.equal(isBlankSignature(empty), true);
  assert.equal(isBlankSignature(png(320, 120, 0)), true);
  assert.equal(isBlankSignature(png(320, 120, 2)), true);
});

test('quadro com traço é assinatura', () => {
  assert.equal(isBlankSignature(png(320, 120, 0, true)), false);
});

test('formato desconhecido ou arquivo cortado não bloqueia', () => {
  assert.equal(isBlankSignature('data:image/jpeg;base64,/9j/4AAQSkZJRg=='), false);
  assert.equal(isBlankSignature(png(320, 120, 0).slice(0, 90)), false);
});
