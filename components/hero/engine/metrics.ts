import { GRID } from "./config";
import { clamp } from "./math";

/** Geometry of the character grid for the current viewport. */
export interface Metrics {
  width: number;
  height: number;
  dpr: number;
  fontFamily: string;
  fontSize: number;
  /** cell width / height in CSS px */
  cw: number;
  ch: number;
  cols: number;
  rows: number;
  /** grid origin; ≤ 0 so the grid overhangs evenly and stays centred */
  ox: number;
  oy: number;
}

export function computeMetrics(
  width: number,
  height: number,
  dpr: number,
  fontFamily: string,
  measure: CanvasRenderingContext2D,
): Metrics {
  const scale = clamp(width / GRID.designWidth, GRID.minScale, GRID.maxScale);
  const fontSize = Math.round(GRID.baseFontPx * scale * 2) / 2;
  measure.font = `${fontSize}px ${fontFamily}`;
  const cw = measure.measureText("M").width || fontSize * 0.6;
  const ch = Math.round(fontSize * GRID.lineHeight);
  const cols = Math.ceil(width / cw);
  const rows = Math.ceil(height / ch);
  return {
    width,
    height,
    dpr,
    fontFamily,
    fontSize,
    cw,
    ch,
    cols,
    rows,
    ox: (width - cols * cw) / 2,
    oy: (height - rows * ch) / 2,
  };
}
