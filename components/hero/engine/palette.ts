export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.replace(/./g, (c) => c + c) : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Bakes a multi-stop gradient into a flat RGB lookup table
 * (size × 3 bytes) so the per-cell colour pass is just an index.
 */
export function buildGradientLut(
  stops: readonly { at: number; color: string }[],
  size = 256,
): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(size * 3);
  const rgb = stops.map((s) => ({ at: s.at, c: hexToRgb(s.color) }));
  for (let i = 0; i < size; i++) {
    const t = i / (size - 1);
    let k = 0;
    while (k < rgb.length - 2 && t > rgb[k + 1].at) k++;
    const a = rgb[k];
    const b = rgb[k + 1];
    const f = b.at === a.at ? 0 : Math.min(1, Math.max(0, (t - a.at) / (b.at - a.at)));
    lut[i * 3] = a.c[0] + (b.c[0] - a.c[0]) * f;
    lut[i * 3 + 1] = a.c[1] + (b.c[1] - a.c[1]) * f;
    lut[i * 3 + 2] = a.c[2] + (b.c[2] - a.c[2]) * f;
  }
  return lut;
}
