/** Canvas colours for the brain glyph. They mirror styles/tokens.css. */
export const TONE = {
  /** idle logo and finished work */
  idle: "#9a9aa6",
  /** large landing mark */
  text: "#ededf0",
  /** working: the one place the copilot uses colour */
  signal: "#a796f2",
} as const;

/** Two-digit index for spec lists: 1 → "01". */
export const idx = (n: number) => String(n).padStart(2, "0");
