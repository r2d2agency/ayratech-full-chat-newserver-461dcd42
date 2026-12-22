/** Menos que isso é um toque sem querer, não uma assinatura. */
const MIN_INK_PIXELS = 80;

/** Diz se a pessoa desenhou algo no quadro de assinatura. */
export function hasInk(canvas: HTMLCanvasElement | null | undefined): boolean {
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return false;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let ink = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0 && ++ink >= MIN_INK_PIXELS) return true;
  return false;
}
