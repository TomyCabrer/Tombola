/**
 * GlyphField: the hero's renderer.
 *
 * A fixed full-viewport canvas shows a grid of monospaced glyphs. Scroll
 * progress (0..1) is the timeline: the central mark and the SCROLL DOWN box
 * dissolve, a void grows out of the mark until the noise is gone, then the
 * title, message and CTAs decode in place and settle to white.
 *
 * Rendering, per frame:
 *   1. colour field: one pixel per cell (spatial noise → palette, × per-cell
 *      brightness, plus lilac pops)
 *   2. overlay pass: decide which cells the mark / indicator / text own, and
 *      what glyph and colour each shows
 *   3. noise mask: a persistent offscreen layer of white glyph sprites. Only
 *      cells whose glyph or visibility changed are redrawn (about a fifth of
 *      the grid per frame at rest)
 *   4. tint: the mask is copied and the colour field composited `source-in`,
 *      stretched with smoothing, so colour flows smoothly across the grid
 *   5. overlays: the same sprites into their own layer, tinted per cell
 *      without smoothing so text stays crisp against the field
 */

import type { HeroCopy } from "../copy";
import { buildComposition, type Composition, type Group } from "./composition";
import {
  DEFAULT_LOOK,
  FIELD,
  GLITCH,
  GRID,
  INDICATOR,
  LOOKS,
  MARK,
  SCROLL,
  TEXT,
  TIMELINE,
  type HeroLook,
  type LookName,
} from "./config";
import { DENSE_GLYPHS, buildGlyphTable, randomGlyph } from "./glyphs";
import {
  MARK_EXTENT,
  MARK_GLYPHS,
  MARK_PERSPECTIVE,
  advanceMotion,
  brainModel,
  createMotion,
  createRaster,
  poseOf,
  pointsFor,
  rasterizeMark,
  type BrainModel,
  type MarkRaster,
} from "./mark";
import { clamp, easeInOutCubic, hash2, lerp, smoothstep, span } from "./math";
import { computeMetrics, type Metrics } from "./metrics";
import { fbm3 } from "./noise";
import { buildGradientLut, hexToRgb, type Rgb } from "./palette";

export interface CtaRect {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GlyphFieldOptions {
  canvas: HTMLCanvasElement;
  /** CSS font-family list for the grid (the loaded mono font). */
  fontFamily: string;
  copy: HeroCopy;
  reducedMotion: boolean;
  /** Raw scroll progress 0..1, read once per frame. */
  getProgress: () => number;
  /** After every layout: CTA hit rectangles in CSS px. */
  onLayout?: (ctas: CtaRect[]) => void;
  /** When the CTAs become (or stop being) clickable. */
  onCtaActive?: (active: boolean) => void;
  /** Colour look (see LOOKS in config.ts); defaults to DEFAULT_LOOK. */
  look?: LookName;
}

interface Overlay {
  cell: number;
  glyph: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

const BOX = ["┌", "─", "┐", "│", "└", "┘"];
/** Mask alpha is quantised so tiny changes don't force a redraw. */
const ALPHA_STEPS = 24;

export class GlyphField {
  private readonly opts: GlyphFieldOptions;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly maskCanvas: HTMLCanvasElement;
  private readonly maskCtx: CanvasRenderingContext2D;
  private readonly tintCanvas: HTMLCanvasElement;
  private readonly tintCtx: CanvasRenderingContext2D;
  private readonly colorCanvas: HTMLCanvasElement;
  private readonly colorCtx: CanvasRenderingContext2D;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private readonly overlayColorCanvas: HTMLCanvasElement;
  private readonly overlayColorCtx: CanvasRenderingContext2D;
  private readonly atlas: HTMLCanvasElement;
  private readonly look: HeroLook;
  private readonly lut: Uint8ClampedArray;
  /** background colour, used as ink on a hovered CTA */
  private readonly ink: Rgb;
  private readonly popRgb: Rgb;

  /** All drawable glyphs; noise glyphs first so pool indices line up. */
  private readonly glyphs: string[];
  private readonly glyphIndex: Map<string, number>;
  /** atlas index per MARK_GLYPHS entry */
  private readonly markIdx: Uint16Array;
  private readonly denseIdx: Uint16Array;

  private m: Metrics | null = null;
  private comp: Composition | null = null;
  private colorImage: ImageData | null = null;
  private overlayColorImage: ImageData | null = null;
  private spriteW = 0;
  private spriteH = 0;

  // grid lines in device px (cells differ by ±1px because cw is fractional)
  private colX = new Int32Array(0);
  private colW = new Int32Array(0);
  private rowY = new Int32Array(0);
  private rowH = new Int32Array(0);

  // per-cell state
  private n = 0;
  private glyph = new Uint16Array(0);
  private nextAt = new Float64Array(0);
  private pop = new Float32Array(0);
  private bright = new Float32Array(0);
  private brightTarget = new Float32Array(0);
  private rEdge = new Float32Array(0);
  private rThin = new Float32Array(0);
  private rAmb = new Float32Array(0);
  private rDis = new Float32Array(0);
  private cNorm = new Float32Array(0);
  private inBlock = new Uint8Array(0);
  private occupied = new Uint8Array(0);
  private indicatorAt = new Uint8Array(0);
  /** cell → glyph index, for the indicator box */
  private indicatorGlyph = new Map<number, number>();
  private indicatorLabelRow = -1;
  /** What the mask currently holds per cell: glyph index (-1 none), alpha step. */
  private drawnGlyph = new Int32Array(0);
  private drawnAlpha = new Uint8Array(0);

  // per-text-cell state
  private tGlyph = new Uint16Array(0);
  private tNext = new Float64Array(0);
  private tSettled = new Uint16Array(0);
  /** final glyph index per text cell; -1 for spaces */
  private tFinal = new Int32Array(0);

  // mark geometry
  private markX = 0;
  private markY = 0;
  private markR = 0;
  /** void radius before scrolling (the look's ring), normalised */
  private cRest = 0;
  /** void radius once the brain has dissolved, normalised */
  private cDisc = 0;
  private markModel: BrainModel | null = null;
  private markRaster: MarkRaster = createRaster(0, 0);
  private markCol0 = 0;
  private markRow0 = 0;
  private readonly motion = createMotion();
  private workingOverride = false;
  private lastProgress = 0;

  private overlays: Overlay[] = [];
  private overlayCount = 0;

  private progress = 0;
  private hover = -1;
  private ctaActive = false;
  private raf = 0;
  private last = 0;
  private readonly t0 = performance.now();
  private needsLayout = true;

  constructor(opts: GlyphFieldOptions) {
    this.opts = opts;
    this.look = LOOKS[opts.look ?? DEFAULT_LOOK];
    this.lut = buildGradientLut(this.look.gradient);
    this.ink = hexToRgb(this.look.bg);
    this.popRgb = hexToRgb(this.look.pop);
    this.ctx = get2d(opts.canvas);
    [this.maskCanvas, this.maskCtx] = offscreen();
    [this.tintCanvas, this.tintCtx] = offscreen();
    [this.colorCanvas, this.colorCtx] = offscreen();
    [this.overlayCanvas, this.overlayCtx] = offscreen();
    [this.overlayColorCanvas, this.overlayColorCtx] = offscreen();
    this.atlas = document.createElement("canvas");

    const { copy } = opts;
    const copyChars = Array.from(
      copy.title + copy.primary + copy.support + copy.ctas.map((c) => `[ ${c.label} ]`).join(""),
    );
    this.glyphs = buildGlyphTable([...MARK_GLYPHS, ...DENSE_GLYPHS, ...BOX, ...INDICATOR.label, ...copyChars]);
    this.glyphIndex = new Map(this.glyphs.map((g, i) => [g, i]));
    this.markIdx = Uint16Array.from(MARK_GLYPHS.map((g) => this.idx(g)));
    this.denseIdx = Uint16Array.from(DENSE_GLYPHS.map((g) => this.idx(g)));

    this.progress = clamp(opts.getProgress());
  }

  start(): void {
    if (!this.raf) this.raf = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Rebuild the grid on the next frame (resize, fonts loaded, DPR change). */
  invalidate(): void {
    this.needsLayout = true;
  }

  setHover(index: number): void {
    this.hover = index;
  }

  /**
   * Working state for the mark: it spins clearly faster until switched off.
   * Scrolling also spins it up on its own.
   */
  setWorking(on: boolean): void {
    this.workingOverride = on;
  }

  private idx(g: string): number {
    return this.glyphIndex.get(g) ?? 0;
  }

  private randomDense(): number {
    return this.denseIdx[(Math.random() * this.denseIdx.length) | 0];
  }

  // ---------------------------------------------------------------- loop

  private frame = (now: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    if (this.needsLayout) this.layout(now);
    if (!this.m || !this.comp || !this.colorImage) return;

    const dt = Math.min(64, this.last ? now - this.last : 16);
    this.last = now;

    const target = clamp(this.opts.getProgress());
    if (this.opts.reducedMotion) this.progress = target;
    else {
      this.progress += (target - this.progress) * (1 - Math.exp(-dt / SCROLL.smoothingMs));
      if (Math.abs(target - this.progress) < 1e-4) this.progress = target;
    }

    // the mark spins up while the page is moving (or while told it's working)
    const speed = Math.abs(this.progress - this.lastProgress) / (dt / 1000);
    this.lastProgress = this.progress;
    const work = this.workingOverride ? 1 : speed / MARK.workScrollSpeed;
    advanceMotion(this.motion, dt, work, this.opts.reducedMotion);

    this.step(now, dt);
    this.draw(now);
  };

  /** Glyph churn, pops and brightness easing. */
  private step(now: number, dt: number): void {
    const reduced = this.opts.reducedMotion;
    const slow = reduced ? GLITCH.reducedMotionSlowdown : 1;
    const range = GLITCH.maxMs - GLITCH.minMs;
    const popDecay = Math.exp(-dt / GLITCH.popDecayMs);
    const kb = 1 - Math.exp(-dt / GLITCH.brightnessLerpMs);
    const { glyph, nextAt, pop, bright, brightTarget } = this;

    for (let i = 0; i < this.n; i++) {
      if (now >= nextAt[i]) {
        glyph[i] = randomGlyph();
        nextAt[i] = now + (GLITCH.minMs + Math.random() * range) * slow;
        brightTarget[i] = 0.42 + Math.random() * 0.58;
        if (!reduced && Math.random() < GLITCH.popChance) pop[i] = 1;
      }
      if (pop[i] > 0.002) pop[i] *= popDecay;
      else pop[i] = 0;
      bright[i] += (brightTarget[i] - bright[i]) * kb;
    }

    const cells = this.comp!.cells;
    for (let j = 0; j < cells.length; j++) {
      if (now < this.tNext[j]) continue;
      this.tGlyph[j] = randomGlyph();
      this.tNext[j] = now + (GLITCH.minMs + Math.random() * range) * slow;
      if (cells[j].char === "" && Math.random() < GLITCH.settledSwapChance) {
        this.tSettled[j] = this.randomDense();
      }
    }
  }

  // -------------------------------------------------------------- layout

  private layout(now: number): void {
    this.needsLayout = false;
    const { canvas } = this.opts;
    const W = Math.max(1, canvas.clientWidth || window.innerWidth);
    const H = Math.max(1, canvas.clientHeight || window.innerHeight);
    const dpr = Math.min(GRID.maxDpr, window.devicePixelRatio || 1);

    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    for (const c of [this.maskCanvas, this.tintCanvas, this.overlayCanvas]) {
      c.width = canvas.width;
      c.height = canvas.height;
    }

    const m = computeMetrics(W, H, dpr, this.opts.fontFamily, this.ctx);
    this.m = m;
    this.buildAtlas(m);

    const { cols, rows, cw, ch, ox, oy } = m;
    const n = cols * rows;
    this.n = n;
    this.colorCanvas.width = this.overlayColorCanvas.width = cols;
    this.colorCanvas.height = this.overlayColorCanvas.height = rows;
    this.colorImage = this.colorCtx.createImageData(cols, rows);
    this.overlayColorImage = this.overlayColorCtx.createImageData(cols, rows);

    this.colX = new Int32Array(cols);
    this.colW = new Int32Array(cols);
    for (let c = 0; c < cols; c++) {
      this.colX[c] = Math.round((ox + c * cw) * dpr);
      this.colW[c] = Math.round((ox + (c + 1) * cw) * dpr) - this.colX[c];
    }
    this.rowY = new Int32Array(rows);
    this.rowH = new Int32Array(rows);
    for (let r = 0; r < rows; r++) {
      this.rowY[r] = Math.round((oy + r * ch) * dpr);
      this.rowH[r] = Math.round((oy + (r + 1) * ch) * dpr) - this.rowY[r];
    }

    this.glyph = new Uint16Array(n);
    this.nextAt = new Float64Array(n);
    this.pop = new Float32Array(n);
    this.bright = new Float32Array(n);
    this.brightTarget = new Float32Array(n);
    this.rEdge = new Float32Array(n);
    this.rThin = new Float32Array(n);
    this.rAmb = new Float32Array(n);
    this.rDis = new Float32Array(n);
    this.cNorm = new Float32Array(n);
    this.inBlock = new Uint8Array(n);
    this.occupied = new Uint8Array(n);
    this.indicatorAt = new Uint8Array(n);
    this.drawnGlyph = new Int32Array(n).fill(-1);
    this.drawnAlpha = new Uint8Array(n);

    // mark + void geometry
    this.markX = W / 2;
    this.markY = H / 2 + MARK.centerYOffset * H;
    this.markR = Math.min(W * MARK.radiusOfWidth, H * MARK.radiusOfHeight);
    const dMax = Math.hypot(Math.max(this.markX, W - this.markX), Math.max(this.markY, H - this.markY));
    this.cRest = (this.markR * this.look.restMoat) / dMax;
    this.cDisc = (this.markR * MARK.moat) / dMax;
    // raster covering the brain at any rotation
    const scale = this.markR * MARK.scale;
    const reach = scale * MARK_EXTENT * MARK_PERSPECTIVE;
    this.markCol0 = Math.max(0, Math.floor((this.markX - reach - ox) / cw));
    this.markRow0 = Math.max(0, Math.floor((this.markY - reach - oy) / ch));
    const col1 = Math.min(cols - 1, Math.ceil((this.markX + reach - ox) / cw));
    const row1 = Math.min(rows - 1, Math.ceil((this.markY + reach - oy) / ch));
    this.markRaster = createRaster(col1 - this.markCol0 + 1, row1 - this.markRow0 + 1);
    this.markModel = brainModel(pointsFor(scale, Math.min(cw, ch)));

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = row * cols + col;
        const x = ox + (col + 0.5) * cw;
        const y = oy + (row + 0.5) * ch;
        this.cNorm[i] = Math.hypot(x - this.markX, y - this.markY) / dMax;
        this.rEdge[i] = hash2(col, row, 1);
        this.rThin[i] = hash2(col, row, 2);
        this.rAmb[i] = hash2(col, row, 3);
        this.rDis[i] = hash2(col, row, 4);
        this.glyph[i] = randomGlyph();
        this.nextAt[i] = now + Math.random() * GLITCH.maxMs;
        this.bright[i] = this.brightTarget[i] = 0.42 + Math.random() * 0.58;
      }
    }

    // text
    const comp = buildComposition(m, this.opts.copy);
    this.comp = comp;
    const tn = comp.cells.length;
    this.tGlyph = new Uint16Array(tn);
    this.tNext = new Float64Array(tn);
    this.tSettled = new Uint16Array(tn);
    this.tFinal = new Int32Array(tn);
    for (let j = 0; j < tn; j++) {
      const char = comp.cells[j].char;
      this.tGlyph[j] = randomGlyph();
      this.tNext[j] = now + Math.random() * GLITCH.maxMs;
      this.tSettled[j] = this.randomDense();
      this.tFinal[j] = char === " " || char === "" ? -1 : this.idx(char);
    }
    const { c0, r0, c1, r1 } = comp.block;
    for (let row = Math.max(0, r0 - 2); row <= Math.min(rows - 1, r1 + 2); row++) {
      for (let col = Math.max(0, c0 - 3); col <= Math.min(cols - 1, c1 + 3); col++) {
        this.inBlock[row * cols + col] = 1;
      }
    }

    this.buildIndicator(m);

    this.ctaActive = false;
    this.opts.onCtaActive?.(false);
    this.opts.onLayout?.(
      comp.ctas.map((c) => ({
        index: c.index,
        x: ox + c.col * cw,
        y: oy + c.row * ch - 2,
        width: c.len * cw,
        height: ch + 4,
      })),
    );
  }

  /** White glyph sprites, one cell each, at device resolution. */
  private buildAtlas(m: Metrics): void {
    this.spriteW = Math.ceil(m.cw * m.dpr) + 1;
    this.spriteH = Math.ceil(m.ch * m.dpr) + 1;
    this.atlas.width = this.spriteW * this.glyphs.length;
    this.atlas.height = this.spriteH;
    const a = get2d(this.atlas);
    a.clearRect(0, 0, this.atlas.width, this.atlas.height);
    a.font = `${m.fontSize * m.dpr}px ${m.fontFamily}`;
    a.textAlign = "center";
    a.textBaseline = "middle";
    a.fillStyle = "#ffffff";
    const cx = (m.cw * m.dpr) / 2;
    const cy = (m.ch * m.dpr) / 2;
    this.glyphs.forEach((g, k) => a.fillText(g, k * this.spriteW + cx, cy));
  }

  /** Boxed SCROLL DOWN near the bottom, with a one-cell black moat. */
  private buildIndicator(m: Metrics): void {
    this.indicatorGlyph.clear();
    const inner = `  ${INDICATOR.label}  `;
    const lines = [
      `┌${"─".repeat(inner.length)}┐`,
      `│${inner}│`,
      `└${"─".repeat(inner.length)}┘`,
    ];
    const w = inner.length + 2;
    const c0 = Math.round(m.cols / 2 - w / 2);
    const r0 = m.rows - INDICATOR.bottomRows - lines.length;
    this.indicatorLabelRow = r0 + 1;

    for (let row = r0 - 1; row <= r0 + lines.length; row++) {
      for (let col = c0 - 2; col <= c0 + w + 1; col++) {
        if (row >= 0 && row < m.rows && col >= 0 && col < m.cols) this.indicatorAt[row * m.cols + col] = 1;
      }
    }
    lines.forEach((line, dr) => {
      Array.from(line).forEach((char, dc) => {
        const row = r0 + dr;
        const col = c0 + dc;
        if (row < 0 || row >= m.rows || col < 0 || col >= m.cols || char === " ") return;
        const i = row * m.cols + col;
        this.indicatorAt[i] = 2;
        this.indicatorGlyph.set(i, this.idx(char));
      });
    });
  }

  // ---------------------------------------------------------------- draw

  private draw(now: number): void {
    const m = this.m!;
    const comp = this.comp!;
    const P = this.progress;
    const t = (now - this.t0) / 1000;
    const { cols, rows, cw, ch, ox, oy, dpr } = m;

    this.computeColorField(t, P);
    const field = this.colorImage!.data;

    this.occupied.fill(0);
    this.overlayCount = 0;

    // ---- text
    const gp: Record<Group, number> = {
      title: span(P, TIMELINE.title),
      primary: span(P, TIMELINE.primary),
      support: span(P, TIMELINE.support),
      cta: span(P, TIMELINE.cta),
    };
    const white = easeInOutCubic(span(P, TIMELINE.white));
    const lead = TEXT.revealLead;
    const cells = comp.cells;
    const ctaLive = gp.cta > 0.8;

    for (let j = 0; j < cells.length; j++) {
      const cell = cells[j];
      const g = gp[cell.group];
      const s0 = cell.order * (1 - lead);
      if (g <= s0) continue;
      const { col, row } = cell;
      if (col < 0 || col >= cols || row < 0 || row >= rows) continue;
      const i = row * cols + col;
      this.occupied[i] = 1;
      const o = i * 4;
      const fr = field[o];
      const fg = field[o + 1];
      const fb = field[o + 2];

      if (g < s0 + lead) {
        // decoding: a live glyph in the field's colour
        const appear = smoothstep(s0, s0 + 0.06, g);
        const a = appear * (cell.group === "title" ? 0.55 + 0.45 * cell.coverage : 1);
        this.emit(i, this.tGlyph[j], fr, fg, fb, a);
        continue;
      }

      // raster title cells (no char of their own) settle into dense glyphs
      const raster = cell.char === "";
      const gi = raster ? this.tSettled[j] : this.tFinal[j];
      if (gi < 0) continue;
      const k = 0.4 + 0.6 * white;
      let a = 1;
      if (raster) a = 0.3 + 0.7 * smoothstep(TEXT.titleMinCoverage, 0.72, cell.coverage);
      else if (cell.group === "support") a = lerp(0.95, TEXT.supportAlpha, white);

      if (cell.cta >= 0) {
        if (cell.cta === this.hover && ctaLive) {
          this.emit(i, gi, this.ink[0], this.ink[1], this.ink[2], 1);
          continue;
        }
        if (cell.char === "[" || cell.char === "]") a *= 0.55;
      }
      this.emit(i, gi, lerp(fr, 255, k), lerp(fg, 255, k), lerp(fb, 255, k), a);
    }

    // ---- central mark: a 3D brain, rasterised into cells (see mark.ts)
    const mk = 1 - span(P, TIMELINE.markOut);
    if (mk > 0 && this.markModel) {
      const raster = this.markRaster;
      const reduced = this.opts.reducedMotion;
      rasterizeMark(this.markModel, poseOf(this.motion, reduced, P * MARK.scrollYaw), {
        scale: this.markR * MARK.scale,
        cw,
        ch,
        originX: ox + this.markCol0 * cw - this.markX,
        originY: oy + this.markRow0 * ch - this.markY,
      }, raster);
      const { value, glyph: markGlyph } = raster;
      const { markWhite, markAlpha } = this.look;
      for (let r = 0; r < raster.rows; r++) {
        const row = this.markRow0 + r;
        for (let c = 0; c < raster.cols; c++) {
          const mg = markGlyph[r * raster.cols + c];
          if (mg === 0) continue;
          const v = value[r * raster.cols + c];
          const i = row * cols + this.markCol0 + c;
          if (this.occupied[i]) continue;
          const dis = this.rDis[i];
          if (dis >= mk) continue;
          this.occupied[i] = 1;
          // cells about to dissolve flicker as noise first; pops flicker at rest
          const scrambling = (mk < 1 && dis > mk - 0.12) || this.pop[i] > 0.6;
          const gi = scrambling ? this.glyph[i] : this.markIdx[mg];
          const o = i * 4;
          const k = lerp(markWhite[0], markWhite[1], v);
          const a = lerp(markAlpha[0], markAlpha[1], v);
          this.emit(i, gi, lerp(field[o], 255, k), lerp(field[o + 1], 255, k), lerp(field[o + 2], 255, k), a);
        }
      }
    }

    // ---- SCROLL DOWN indicator
    const ind = 1 - span(P, TIMELINE.indicatorOut);
    if (ind > 0) {
      const pulse = this.opts.reducedMotion ? 1 : 0.78 + 0.22 * Math.sin(t * 3.2);
      const labelRow = this.indicatorLabelRow;
      const boxSide = this.idx("│");
      this.indicatorGlyph.forEach((gi, i) => {
        if (this.occupied[i] || this.rDis[i] >= ind) return;
        this.occupied[i] = 1;
        const scrambling = ind < 1 && this.rDis[i] > ind - 0.15;
        const isLabel = ((i / cols) | 0) === labelRow && gi !== boxSide;
        this.emit(i, scrambling ? this.glyph[i] : gi, 232, 232, 234, isLabel ? 0.95 * pulse : 0.55);
      });
    }

    // ---- noise mask: redraw only cells that changed
    this.updateMask(P, ind);

    // ---- tint the mask with the colour field
    const gx = ox * dpr;
    const gy = oy * dpr;
    const gw = cols * cw * dpr;
    const gh = rows * ch * dpr;
    const tctx = this.tintCtx;
    tctx.globalAlpha = 1;
    tctx.globalCompositeOperation = "copy";
    tctx.drawImage(this.maskCanvas, 0, 0);
    tctx.globalCompositeOperation = "source-in";
    tctx.imageSmoothingEnabled = true;
    tctx.drawImage(this.colorCanvas, 0, 0, cols, rows, gx, gy, gw, gh);
    tctx.globalCompositeOperation = "source-over";

    // ---- overlays: sprites into their own layer, tinted per cell
    const octx = this.overlayCtx;
    const ocol = this.overlayColorImage!.data;
    octx.globalCompositeOperation = "source-over";
    octx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
    const sw = this.spriteW;
    const sh = this.spriteH;
    for (let k = 0; k < this.overlayCount; k++) {
      const ov = this.overlays[k];
      const row = (ov.cell / cols) | 0;
      const col = ov.cell - row * cols;
      const w = Math.min(this.colW[col], sw);
      const h = Math.min(this.rowH[row], sh);
      octx.globalAlpha = ov.a;
      octx.drawImage(this.atlas, ov.glyph * sw, 0, w, h, this.colX[col], this.rowY[row], w, h);
      const o = ov.cell * 4;
      ocol[o] = ov.r;
      ocol[o + 1] = ov.g;
      ocol[o + 2] = ov.b;
      ocol[o + 3] = 255;
    }
    if (this.overlayCount) {
      this.overlayColorCtx.putImageData(this.overlayColorImage!, 0, 0);
      octx.globalAlpha = 1;
      octx.globalCompositeOperation = "source-in";
      octx.imageSmoothingEnabled = false;
      octx.drawImage(this.overlayColorCanvas, 0, 0, cols, rows, gx, gy, gw, gh);
      octx.globalCompositeOperation = "source-over";
    }

    // ---- compose
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = this.look.bg;
    ctx.fillRect(0, 0, this.opts.canvas.width, this.opts.canvas.height);
    ctx.drawImage(this.tintCanvas, 0, 0);
    if (this.hover >= 0 && ctaLive) {
      const slot = comp.ctas[this.hover];
      if (slot) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(gx + slot.col * cw * dpr, gy + slot.row * ch * dpr, slot.len * cw * dpr, ch * dpr);
      }
    }
    if (this.overlayCount) ctx.drawImage(this.overlayCanvas, 0, 0);

    if (ctaLive !== this.ctaActive) {
      this.ctaActive = ctaLive;
      this.opts.onCtaActive?.(ctaLive);
    }
  }

  /**
   * Brings the persistent glyph mask up to date. A cell's mask alpha is its
   * visibility (void, thinning, ambient sprinkle); its brightness and colour
   * come from the colour field, so at rest only glyph swaps cause redraws.
   */
  private updateMask(P: number, ind: number): void {
    // the ring at rest opens out to the full void while the brain dissolves
    const rho0 = lerp(this.cRest, this.cDisc, span(P, TIMELINE.markOut));
    const rho = lerp(rho0, FIELD.voidEndRadius, Math.pow(span(P, TIMELINE.voidGrow), FIELD.voidGrowCurve));
    const jitter = lerp(FIELD.voidStartJitter, FIELD.voidEndJitter, span(P, TIMELINE.edgeRough));
    const thinCut = FIELD.thinMax * span(P, TIMELINE.thin);
    const amb = FIELD.ambientDensity * span(P, TIMELINE.ambientIn);
    const ambQ = Math.round(FIELD.ambientAlpha * ALPHA_STEPS);
    const { glyph, occupied, indicatorAt, rDis, cNorm, rEdge, rThin, rAmb, inBlock, drawnGlyph, drawnAlpha } = this;
    const { colX, colW, rowY, rowH } = this;
    const cols = this.m!.cols;
    const sw = this.spriteW;
    const sh = this.spriteH;
    const mctx = this.maskCtx;
    mctx.globalCompositeOperation = "source-over";

    for (let i = 0; i < this.n; i++) {
      let q = 0;
      if (!occupied[i] && !(indicatorAt[i] && rDis[i] < ind)) {
        const e = cNorm[i] - rho - jitter * (rEdge[i] - 0.5);
        let vis = e <= 0 ? 0 : smoothstep(0, FIELD.voidEdgeSoftness, e);
        if (vis > 0 && rThin[i] < thinCut) vis = 0;
        if (vis > 0.02) q = Math.max(1, Math.round(vis * ALPHA_STEPS));
        else if (amb > 0 && rAmb[i] < amb && !inBlock[i]) q = ambQ;
      }
      const g = q ? glyph[i] : -1;
      if (q === drawnAlpha[i] && g === drawnGlyph[i]) continue;

      const row = (i / cols) | 0;
      const col = i - row * cols;
      const x = colX[col];
      const y = rowY[row];
      const w = colW[col];
      const h = rowH[row];
      mctx.clearRect(x, y, w, h);
      if (q) {
        mctx.globalAlpha = q / ALPHA_STEPS;
        mctx.drawImage(this.atlas, g * sw, 0, Math.min(w, sw), Math.min(h, sh), x, y, Math.min(w, sw), Math.min(h, sh));
      }
      drawnAlpha[i] = q;
      drawnGlyph[i] = g;
    }
    mctx.globalAlpha = 1;
  }

  /** One pixel per cell: palette colour × brightness, plus lilac pops. */
  private computeColorField(t: number, P: number): void {
    const m = this.m!;
    const data = this.colorImage!.data;
    const lut = this.lut;
    const s = 1 / FIELD.colorScalePx;
    const z = t * FIELD.colorDriftPerSec + P * FIELD.colorDriftPerScroll;
    const { cols, rows, cw, ch } = m;
    const { pop, bright } = this;
    const POP = this.popRgb;

    for (let row = 0; row < rows; row++) {
      const y = (row + 0.5) * ch * s;
      for (let col = 0; col < cols; col++) {
        const i = row * cols + col;
        const v = clamp((fbm3((col + 0.5) * cw * s, y, z) - 0.24) / 0.52);
        const li = ((v * 255) | 0) * 3;
        const b = bright[i];
        let r = lut[li] * b;
        let g = lut[li + 1] * b;
        let bl = lut[li + 2] * b;
        const p = pop[i];
        if (p > 0) {
          r += (POP[0] - r) * p;
          g += (POP[1] - g) * p;
          bl += (POP[2] - bl) * p;
        }
        const o = i * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = bl;
        data[o + 3] = 255;
      }
    }
    this.colorCtx.putImageData(this.colorImage!, 0, 0);
  }

  private emit(cell: number, glyph: number, r: number, g: number, b: number, a: number): void {
    let o = this.overlays[this.overlayCount];
    if (!o) {
      o = { cell: 0, glyph: 0, r: 0, g: 0, b: 0, a: 0 };
      this.overlays.push(o);
    }
    o.cell = cell;
    o.glyph = glyph;
    o.r = r;
    o.g = g;
    o.b = b;
    o.a = a;
    this.overlayCount++;
  }
}

function get2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas unavailable");
  return ctx;
}

function offscreen(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  return [c, get2d(c)];
}
