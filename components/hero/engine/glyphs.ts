/**
 * Glyph sets. The noise reads as financial / technical data: capitals and
 * digits dominate, with currency, crypto-like and code symbols mixed in.
 * Repeating a run weights it; the atlas only stores each glyph once.
 */

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";
const CURRENCY = "$€£¥¢₩₹";
const CRYPTO = "Ξ₿Ø";
const SYMBOLS = "@#&%*+=<>/\\|~^!?§{}[]";

const WEIGHTED_SOURCE = Array.from(
  UPPER.repeat(2) + DIGITS.repeat(3) + LOWER + CURRENCY.repeat(2) + CRYPTO + SYMBOLS,
);

/** Unique glyphs, in atlas order. */
export const ATLAS_GLYPHS: readonly string[] = Array.from(new Set(WEIGHTED_SOURCE));

/** Weighted pool of atlas indices to draw random glyphs from. */
export const GLYPH_POOL: Uint16Array = Uint16Array.from(
  WEIGHTED_SOURCE.map((g) => ATLAS_GLYPHS.indexOf(g)),
);

export const randomGlyph = (): number => GLYPH_POOL[(Math.random() * GLYPH_POOL.length) | 0];

/**
 * Glyphs the big title settles into. Kept to evenly heavy shapes so the
 * letters read as solid forms rather than as noise.
 */
export const DENSE_GLYPHS: readonly string[] = Array.from("#@&%8$WMB0");

/** Light → dark ramp for the ASCII mark. */
export const MARK_RAMP: readonly string[] = Array.from(" .:-=+*#%@");

/**
 * Every glyph the renderer can draw: the noise glyphs first (so pool indices
 * stay valid), then any extra characters (copy, ramp, box drawing).
 */
export function buildGlyphTable(extra: Iterable<string>): string[] {
  const table = [...ATLAS_GLYPHS];
  const seen = new Set(table);
  for (const g of extra) {
    if (!seen.has(g)) {
      seen.add(g);
      table.push(g);
    }
  }
  return table;
}
