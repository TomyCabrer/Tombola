/**
 * Lays the hero copy out on the glyph grid: a large title rasterised into
 * cells, the primary and supporting lines as plain grid text, and the CTAs.
 */

import type { HeroCopy } from "../copy";
import { TEXT } from "./config";
import { clamp, hash2 } from "./math";
import type { Metrics } from "./metrics";

export type Group = "title" | "primary" | "support" | "cta";

export interface TextCell {
  col: number;
  row: number;
  /** Final character; "" for title cells (they settle into dense glyphs). */
  char: string;
  group: Group;
  /** 0..1 reveal order within the group. */
  order: number;
  /** Title cells: how much of the cell the letter covers (0..1). Else 1. */
  coverage: number;
  /** CTA index, or -1. */
  cta: number;
}

export interface CtaSlot {
  index: number;
  col: number;
  row: number;
  len: number;
}

export interface Composition {
  cells: TextCell[];
  ctas: CtaSlot[];
  /** Bounding box of all text, in cells (inclusive). */
  block: { c0: number; r0: number; c1: number; r1: number };
}

/** Greedy wrap. */
function wrapGreedy(text: string, max: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/)) {
    if (!cur) cur = word;
    else if (cur.length + 1 + word.length <= max) cur += ` ${word}`;
    else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Balanced wrap: same line count as greedy, but lines of even length. */
function wrapBalanced(text: string, max: number): string[] {
  const greedy = wrapGreedy(text, max);
  if (greedy.length < 2) return greedy;
  for (let w = Math.ceil(text.length / greedy.length); w < max; w++) {
    const lines = wrapGreedy(text, w);
    if (lines.length === greedy.length) return lines;
  }
  return greedy;
}

interface TitleRaster {
  cols: number;
  rows: number;
  coverage: Float32Array;
}

/**
 * Draws the title in bold mono on an offscreen canvas sized to the grid, then
 * samples each cell's coverage. Shrinks the title until it fits; returns null
 * when even the minimum height is too wide (narrow phones).
 */
function rasterizeTitle(text: string, m: Metrics, maxCols: number, targetRows: number): TitleRaster | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  const font = (px: number) => `700 ${px}px ${m.fontFamily}`;
  ctx.font = font(200);
  const capPerPx = (ctx.measureText(text).actualBoundingBoxAscent || 140) / 200;
  const chars = Array.from(text);

  for (let rows = targetRows; rows >= TEXT.titleMinRows; rows--) {
    const fontPx = (rows * m.ch) / capPerPx;
    ctx.font = font(fontPx);
    const tracking = fontPx * TEXT.titleTracking;
    const widths = chars.map((c) => ctx.measureText(c).width);
    const textPx = widths.reduce((a, b) => a + b, 0) + tracking * (chars.length - 1);
    const cols = Math.ceil(textPx / m.cw) + 1;
    if (cols > maxCols) continue;

    const wPx = Math.ceil(cols * m.cw);
    const hPx = Math.ceil(rows * m.ch);
    canvas.width = wPx;
    canvas.height = hPx;
    ctx.font = font(fontPx);
    ctx.fillStyle = "#fff";
    ctx.textBaseline = "alphabetic";
    let x = (wPx - textPx) / 2;
    chars.forEach((c, k) => {
      ctx.fillText(c, x, hPx);
      x += widths[k] + tracking;
    });

    const img = ctx.getImageData(0, 0, wPx, hPx).data;
    const coverage = new Float32Array(cols * rows);
    const SX = 4;
    const SY = 6;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let sum = 0;
        for (let sy = 0; sy < SY; sy++) {
          const py = Math.min(hPx - 1, Math.floor((r + (sy + 0.5) / SY) * m.ch));
          for (let sx = 0; sx < SX; sx++) {
            const px = Math.min(wPx - 1, Math.floor((c + (sx + 0.5) / SX) * m.cw));
            sum += img[(py * wPx + px) * 4 + 3];
          }
        }
        coverage[r * cols + c] = sum / (SX * SY * 255);
      }
    }
    return { cols, rows, coverage };
  }
  return null;
}

export function buildComposition(m: Metrics, copy: HeroCopy): Composition {
  const usable = m.cols - TEXT.sideMarginCols * 2;
  const maxLen = Math.max(16, Math.min(TEXT.bodyWrap, usable));
  const primary = wrapBalanced(copy.primary, maxLen);
  const support = wrapBalanced(copy.support, maxLen);

  const ctaLabels = copy.ctas.map((c) => `[ ${c.label} ]`);
  const ctaInlineLen = ctaLabels.reduce((s, l) => s + l.length, 0) + TEXT.ctaGapCols * (ctaLabels.length - 1);
  const ctaInline = ctaInlineLen <= maxLen;
  const ctaRows = ctaInline ? 1 : ctaLabels.length * 2 - 1;

  const targetRows = clamp(Math.round(m.rows * TEXT.titleRowsOfViewport), TEXT.titleMinRows, TEXT.titleMaxRows);
  const raster = TEXT.titleStyle === "raster" ? rasterizeTitle(copy.title, m, usable, targetRows) : null;
  const titleRows = raster ? raster.rows : 1;

  const gapTitle = 2;
  const gapPrimary = 1;
  const gapCta = 3;
  const total = titleRows + gapTitle + primary.length + gapPrimary + support.length + gapCta + ctaRows;
  let row = Math.max(1, Math.floor((m.rows - total) / 2));

  const startCol = (len: number) => Math.round(m.cols / 2 - len / 2);
  const cells: TextCell[] = [];
  const ctas: CtaSlot[] = [];

  // title
  if (raster) {
    const c0 = startCol(raster.cols);
    for (let r = 0; r < raster.rows; r++) {
      for (let c = 0; c < raster.cols; c++) {
        const cov = raster.coverage[r * raster.cols + c];
        if (cov < TEXT.titleMinCoverage) continue;
        const col = c0 + c;
        cells.push({
          col,
          row: row + r,
          char: "",
          group: "title",
          order: 0.82 * (c / raster.cols) + 0.18 * hash2(col, row + r, 11),
          coverage: cov,
          cta: -1,
        });
      }
    }
  } else {
    // Too narrow for the big title: letter-spaced grid text instead.
    pushLine(cells, Array.from(copy.title).join(" "), startCol, row, "title", 0, 1);
  }
  row += titleRows + gapTitle;

  primary.forEach((line, i) => pushLine(cells, line, startCol, row + i, "primary", i, primary.length));
  row += primary.length + gapPrimary;

  support.forEach((line, i) => pushLine(cells, line, startCol, row + i, "support", i, support.length));
  row += support.length + gapCta;

  // CTAs
  if (ctaInline) {
    let col = startCol(ctaInlineLen);
    ctaLabels.forEach((label, i) => {
      pushLine(cells, label, () => col, row, "cta", 0, 1, i);
      ctas.push({ index: i, col, row, len: label.length });
      col += label.length + TEXT.ctaGapCols;
    });
  } else {
    ctaLabels.forEach((label, i) => {
      const r = row + i * 2;
      const col = startCol(label.length);
      pushLine(cells, label, () => col, r, "cta", 0, 1, i);
      ctas.push({ index: i, col, row: r, len: label.length });
    });
  }

  let c0 = Infinity;
  let r0 = Infinity;
  let c1 = -Infinity;
  let r1 = -Infinity;
  for (const cell of cells) {
    if (cell.col < c0) c0 = cell.col;
    if (cell.col > c1) c1 = cell.col;
    if (cell.row < r0) r0 = cell.row;
    if (cell.row > r1) r1 = cell.row;
  }
  return { cells, ctas, block: { c0, r0, c1, r1 } };
}

function pushLine(
  cells: TextCell[],
  text: string,
  startCol: (len: number) => number,
  row: number,
  group: Group,
  lineIndex: number,
  lineCount: number,
  cta = -1,
): void {
  const chars = Array.from(text);
  const c0 = startCol(chars.length);
  chars.forEach((char, k) => {
    const col = c0 + k;
    const along = (lineIndex + k / Math.max(1, chars.length)) / lineCount;
    cells.push({
      col,
      row,
      char,
      group,
      order: 0.85 * along + 0.15 * hash2(col, row, 23),
      coverage: 1,
      cta,
    });
  });
}
