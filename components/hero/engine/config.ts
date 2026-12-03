/**
 * Tunables for the hero glyph field. Everything visual about the hero lives
 * here so it can be tuned without touching the renderer.
 *
 * Scroll progress p ∈ [0, 1] is the animation timeline. Every TIMELINE entry is
 * a [start, end] window on p; the renderer maps p through these windows, so
 * scrolling back plays the sequence in reverse.
 */

export type Range = readonly [number, number];

/**
 * The hero's colour looks. `mono` is the default; open `/?look=classic` to
 * compare with the previous one.
 */
export type LookName = "mono" | "classic";

export interface HeroLook {
  /** Page and canvas background. */
  bg: string;
  /** Spatial colour gradient the noise field samples from (× per-cell brightness). */
  gradient: readonly { at: number; color: string }[];
  /** Colour a glyph flashes to when it "pops". */
  pop: string;
  /**
   * Empty ring around the brain before any scrolling, × the mark radius.
   * 0: the field runs right up to the brain's outline.
   */
  restMoat: number;
  /** How far brain glyphs move from the field colour to white, dimmest → brightest. */
  markWhite: Range;
  /** Brain glyph opacity, dimmest → brightest. */
  markAlpha: Range;
}

export const LOOKS: Record<LookName, HeroLook> = {
  /**
   * Pure black page, a near-black glyph field all the way to a white brain,
   * and only the top of the noise range turning violet (a few streams).
   */
  mono: {
    bg: "#000000",
    gradient: [
      { at: 0.0, color: "#26262b" },
      { at: 0.4, color: "#2f2f35" },
      { at: 0.7, color: "#3b3b42" },
      { at: 0.8, color: "#44444c" },
      { at: 0.9, color: "#5b4ab8" },
      { at: 1.0, color: "#7c63e6" },
    ],
    pop: "#b3a2ff",
    restMoat: 0,
    markWhite: [1, 1],
    markAlpha: [0.45, 1],
  },
  /** Previous look: cool greys up to silver, and a black ring around the brain. */
  classic: {
    bg: "#0b0b0f",
    gradient: [
      { at: 0.0, color: "#24242c" },
      { at: 0.34, color: "#4f4f5c" },
      { at: 0.58, color: "#8e8e9c" },
      { at: 0.72, color: "#c6c6d0" },
      { at: 0.84, color: "#a796f2" },
      { at: 1.0, color: "#7c63e6" },
    ],
    pop: "#b3a2ff",
    restMoat: 1.2,
    markWhite: [0.35, 1],
    markAlpha: [0.35, 1],
  },
};

export const DEFAULT_LOOK: LookName = "mono";

export const isLookName = (v: string | null): v is LookName => v !== null && v in LOOKS;

export const GRID = {
  /** Font size at the design width; cell ≈ 0.6em × 1.25em (≈ 9.6 × 20 px). */
  baseFontPx: 16,
  lineHeight: 1.25,
  designWidth: 1440,
  minScale: 0.75,
  maxScale: 1.3,
  maxDpr: 2,
} as const;

export const GLITCH = {
  /** Each noise cell swaps its glyph every minMs–maxMs. */
  minMs: 50,
  maxMs: 100,
  /** Chance per swap that the cell pops bright lilac. */
  popChance: 0.0035,
  popDecayMs: 280,
  /** Brightness eases toward its new target instead of jumping. */
  brightnessLerpMs: 140,
  /** Resolved title glyphs keep swapping, but only on this share of ticks. */
  settledSwapChance: 0.2,
  /** prefers-reduced-motion: everything churns this many times slower. */
  reducedMotionSlowdown: 8,
} as const;

export const SCROLL = {
  /** Height of the hidden scroll track. */
  trackVh: 1500,
  /** Displayed progress eases toward scroll progress (ms time constant). */
  smoothingMs: 90,
} as const;

export const TIMELINE = {
  /** boxed SCROLL DOWN indicator dissolves */
  indicatorOut: [0.008, 0.04],
  /** central mark dissolves into its own void */
  markOut: [0.045, 0.1],
  /** the void the mark sat in grows until it covers the viewport */
  voidGrow: [0.06, 0.8],
  /** the void's edge goes from crisp (carved) to ragged */
  edgeRough: [0.06, 0.22],
  /** the field outside the void thins out */
  thin: [0.14, 0.72],
  /** a faint sprinkle of glyphs remains once the field is gone */
  ambientIn: [0.62, 0.82],
  title: [0.4, 0.58],
  primary: [0.57, 0.72],
  support: [0.64, 0.84],
  /** resolved text eases to white */
  white: [0.84, 0.94],
  cta: [0.9, 0.975],
} as const satisfies Record<string, Range>;

export const FIELD = {
  /** Size (px) of one colour "blob" in the spatial colour noise. */
  colorScalePx: 360,
  colorDriftPerSec: 0.06,
  /** How far the colour field shifts over the whole scroll. */
  colorDriftPerScroll: 2.2,
  ambientDensity: 0.012,
  ambientAlpha: 0.3,
  /** Fraction of outside-void cells removed by the end of `thin`. */
  thinMax: 0.8,
  /** Void edge jitter, in units of normalised distance. */
  voidStartJitter: 0.025,
  voidEndJitter: 0.32,
  voidEdgeSoftness: 0.07,
  /** Void radius at the end of `voidGrow` (normalised; > 1 clears corners). */
  voidEndRadius: 1.4,
  /** >1 starts the void slowly; the growth is otherwise close to linear. */
  voidGrowCurve: 1.15,
} as const;

export const MARK = {
  /** Mark radius = min(width × a, height × b); the brain and the void scale from it. */
  radiusOfWidth: 0.4,
  radiusOfHeight: 0.3,
  /**
   * Void radius (× mark radius) that opens around the brain while it
   * dissolves on scroll; the void then keeps growing to clear the field.
   * The ring before scrolling is the look's `restMoat`.
   */
  moat: 1.2,
  /** Mark centre, as an offset from the viewport centre (× height). */
  centerYOffset: -0.03,
  /** px per object unit of the 3D brain, × the mark radius. */
  scale: 1.1,
  /** Extra yaw per unit of scroll progress, so the first scroll turns the brain. */
  scrollYaw: 5,
  /**
   * Scroll speed (progress per second) that counts as fully "working". The
   * brain spins up while the page is scrolled, then dissolves.
   */
  workScrollSpeed: 0.05,
} as const;

export const INDICATOR = {
  label: "SCROLL DOWN",
  /** Rows between the box's bottom edge and the viewport bottom. */
  bottomRows: 3,
} as const;

export const TEXT = {
  /** Body copy wraps at this many characters, or less on narrow screens. */
  bodyWrap: 72,
  sideMarginCols: 3,
  /**
   * "raster": the title is drawn large, built out of glyph cells.
   * "plain": letter-spaced grid text, the same size as the body copy.
   * Raster falls back to plain when the screen is too narrow for it.
   */
  titleStyle: "raster" as "raster" | "plain",
  titleRowsOfViewport: 0.2,
  titleMinRows: 5,
  titleMaxRows: 11,
  /** Letter spacing of the raster title, as a fraction of its font size. */
  titleTracking: 0.05,
  /** Cells the letters cover less than this stay empty (cleaner edges). */
  titleMinCoverage: 0.28,
  /** Fraction of a group's window a cell spends scrambling before it locks. */
  revealLead: 0.22,
  /** Final opacity of the supporting line (title/primary/CTAs end at 1). */
  supportAlpha: 0.72,
  ctaGapCols: 4,
} as const;
