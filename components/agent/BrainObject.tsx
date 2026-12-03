"use client";

/**
 * The project agent's launcher: a small, cartoonish pixel brain. It is the
 * hero's 3D brain (same model, motion and rasteriser) with the cortex alone,
 * no cerebellum or stem, drawn as a dot matrix in flat tones: a bright
 * outline, a light body in three shades, dark fold lines. Square pixels read
 * differently from the glyphs around it, so it stays legible anywhere over
 * the hero's glyph field; a dark edge around the shape does the rest, with
 * no backdrop.
 *
 * Neurons fire on it. Sparks start at random points on the 3D surface and
 * hop to neighbouring points for a few steps, so they travel and turn with
 * the brain; a pixel flashes white as a spark passes. Idle, about three sparks
 * a second; working, many more, violet, while the brain spins up.
 * Pressing it sets off a small burst. While dragged it leans into the
 * direction of travel.
 *
 * With prefers-reduced-motion the brain holds still (no sway, bob, lean or
 * idle turn) but the neurons keep firing, fewer and over shorter paths:
 * they change light, not position.
 */

import { useEffect, useRef, type RefObject } from "react";
import {
  MARK_EXTENT,
  MARK_PERSPECTIVE,
  advanceMotion,
  brainModel,
  createMotion,
  createRaster,
  pointsFor,
  poseOf,
  rasterizeMark,
  type BrainModel,
} from "@/components/hero/engine/mark";

/** Written by the drag handler, read (and decayed) by the object. */
export interface DragMotion {
  /** Pointer velocity while dragged, px/ms. */
  vx: number;
  vy: number;
  /** Bumped on every press: each bump sets off a burst of sparks. */
  pokes: number;
}

interface BrainObjectProps {
  /** Pixel grid. */
  cols: number;
  rows: number;
  /** Pixel size, CSS px. */
  cell: number;
  working: boolean;
  /** Being dragged: sparks come faster. */
  lifted: boolean;
  motion?: RefObject<DragMotion>;
  className?: string;
}

/** Room around the grid for the dark edge and the bob, CSS px. */
export const BRAIN_PAD = 3;
/** Canvas size in CSS px for a grid. */
export const brainObjectSize = (cols: number, rows: number, cell: number) => ({
  width: Math.ceil(cols * cell) + 2 * BRAIN_PAD,
  height: Math.ceil(rows * cell) + 2 * BRAIN_PAD,
});

const FRAME_MS = 33;

// neurons
const FIRE_DECAY_MS = 420;
/** Delay before a spark jumps to a neighbouring point, ms. */
const HOP_MIN_MS = 45;
const HOP_MAX_MS = 95;
/** Spontaneous sparks per second. */
const RATE_IDLE = 3;
const RATE_LIFTED = 8;
const RATE_WORKING = 16;
const RATE_REDUCED_IDLE = 1;
const RATE_REDUCED_WORKING = 6;
/** How many hops a spark travels. */
const HOPS_IDLE = 4;
const HOPS_WORKING = 5;
const HOPS_REDUCED = 2;
const NEIGHBOURS = 5;
/** Energy kept per hop. */
const HOP_KEEP = 0.84;

type Rgb = [number, number, number];
/** Flat cartoon tones: a bright outline, a mid-grey body in two shades, dark fold lines. */
const TONE_OUTLINE: Rgb = [238, 238, 244];
const TONE_LIT: Rgb = [146, 146, 162];
const TONE_SHADE: Rgb = [108, 108, 124];
const TONE_FOLD: Rgb = [50, 50, 64];
/** Groove depth (0..1) above which a pixel is drawn as a fold line. */
const FOLD_AT = 0.36;
const VIOLET: Rgb = [167, 150, 242];
const SPARK_IDLE: Rgb = [255, 255, 255];
const SPARK_WORKING: Rgb = [206, 194, 255];
/** How much of a spark's light reaches the pixels beside it. */
const GLOW = 0.45;
const EDGE = "rgba(6, 6, 10, 0.94)";

const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const css = (c: Rgb) => `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The k nearest cortex points to each cortex point, cached per model. */
const neighbourCache = new WeakMap<BrainModel, Int32Array>();
function neighboursOf(model: BrainModel): Int32Array {
  const hit = neighbourCache.get(model);
  if (hit) return hit;
  const n = model.cortex;
  const { pos } = model;
  const out = new Int32Array(n * NEIGHBOURS).fill(-1);
  const best = new Float32Array(NEIGHBOURS);
  for (let i = 0; i < n; i++) {
    best.fill(Infinity);
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const dx = pos[i * 3] - pos[j * 3];
      const dy = pos[i * 3 + 1] - pos[j * 3 + 1];
      const dz = pos[i * 3 + 2] - pos[j * 3 + 2];
      const d = dx * dx + dy * dy + dz * dz;
      if (d >= best[NEIGHBOURS - 1]) continue;
      let k = NEIGHBOURS - 1;
      while (k > 0 && best[k - 1] > d) {
        best[k] = best[k - 1];
        out[i * NEIGHBOURS + k] = out[i * NEIGHBOURS + k - 1];
        k--;
      }
      best[k] = d;
      out[i * NEIGHBOURS + k] = j;
    }
  }
  neighbourCache.set(model, out);
  return out;
}

/**
 * A pixel's flat tone. The rasteriser marks the silhouette as line work at
 * full value; inside it, the groove depth draws the folds as continuous
 * lines, and the light splits the rest into two shades.
 */
function toneOf(glyph: number, value: number, groove: number): Rgb {
  const body = glyph >= 1 && glyph <= 5;
  if (!body && value >= 0.999) return TONE_OUTLINE;
  if (groove > FOLD_AT) return TONE_FOLD;
  if (!body) return TONE_FOLD; // a fold crest the rasteriser drew as line work
  return (value - 0.22) / 0.38 > 0.45 ? TONE_LIT : TONE_SHADE; // body values run 0.22..0.6
}

export function BrainObject({ cols, rows, cell, working, lifted, motion, className }: BrainObjectProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // read by the running loop, so changing them never restarts it
  const live = useRef({ working, lifted });
  useEffect(() => {
    live.current = { working, lifted };
  }, [working, lifted]);

  const { width, height } = brainObjectSize(cols, rows, cell);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const gridW = cols * cell;
    const gridH = rows * cell;
    const reach = MARK_EXTENT * MARK_PERSPECTIVE;
    // the cortex alone is a little smaller than the whole mark, so it may fill more of the grid
    const scale = Math.min(gridW / (1.8 * reach), gridH / (1.22 * reach));
    const full = brainModel(pointsFor(scale, cell));
    // the cortex alone: its points come first, so a shorter count draws just it
    const model: BrainModel = { ...full, count: full.cortex };
    const n = model.count;
    const near = neighboursOf(full);
    const raster = createRaster(cols, rows);
    const view = { scale, cw: cell, ch: cell, originX: -gridW / 2, originY: -gridH / 2 };

    const state = createMotion();
    state.work = live.current.working ? 1 : 0;
    const energy = new Float32Array(n);
    const facing = new Float32Array(n);
    const cellFire = new Float32Array(cols * rows);
    const cellGlow = new Float32Array(cols * rows);
    const queue: { i: number; at: number; s: number; hops: number }[] = [];
    let pokes = motion?.current.pokes ?? 0;
    let due = 0; // sparks owed, fractional
    let leanX = 0;
    let leanY = 0;
    let t = 0;

    const fire = (i: number, s: number, hops: number, now: number) => {
      if (s > energy[i]) energy[i] = s;
      if (hops <= 0 || queue.length > 240) return;
      const branches = Math.random() < 0.35 ? 2 : 1;
      for (let b = 0; b < branches; b++) {
        const j = near[i * NEIGHBOURS + Math.floor(Math.random() * NEIGHBOURS)];
        if (j >= 0) queue.push({ i: j, at: now + HOP_MIN_MS + Math.random() * (HOP_MAX_MS - HOP_MIN_MS), s: s * HOP_KEEP, hops: hops - 1 });
      }
    };
    /** A random point on the side facing the viewer, or -1. */
    const pick = () => {
      for (let k = 0; k < 8; k++) {
        const i = Math.floor(Math.random() * n);
        if (facing[i] > 0.15) return i;
      }
      return -1;
    };

    let raf = 0;
    let last = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (last && now - last < FRAME_MS) return;
      const dt = last ? Math.min(100, now - last) : FRAME_MS;
      last = now;
      const { working: isWorking, lifted: isLifted } = live.current;

      advanceMotion(state, dt, isWorking ? 1 : 0, reduced);
      const drag = motion?.current;
      if (drag && !reduced) {
        const k = 1 - Math.exp(-dt / 90);
        leanX += (clamp(drag.vx * 0.45, -0.5, 0.5) - leanX) * k;
        leanY += (clamp(drag.vy * 0.3, -0.35, 0.35) - leanY) * k;
        drag.vx *= Math.exp(-dt / 70);
        drag.vy *= Math.exp(-dt / 70);
      }
      if (!reduced) t += dt / 1000;

      const pose = poseOf(state, reduced);
      pose.yaw += leanX * 0.6;
      pose.pitch += leanY;
      pose.roll -= leanX * 0.55;
      rasterizeMark(model, pose, view, raster);

      // which way each point faces (camera z of its normal), to keep sparks on the visible side
      const cY = Math.cos(pose.yaw);
      const sY = Math.sin(pose.yaw);
      const cP = Math.cos(pose.pitch);
      const sP = Math.sin(pose.pitch);
      const m20 = -cP * sY;
      const m21 = sP;
      const m22 = cP * cY;
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        facing[i] = m20 * model.nrm[o] + m21 * model.nrm[o + 1] + m22 * model.nrm[o + 2];
      }

      // neurons: spontaneous sparks, bursts on a press, and sparks hopping on
      const rate = reduced
        ? isWorking
          ? RATE_REDUCED_WORKING
          : RATE_REDUCED_IDLE
        : isWorking
          ? RATE_WORKING
          : isLifted
            ? RATE_LIFTED
            : RATE_IDLE;
      const hops = reduced ? HOPS_REDUCED : isWorking ? HOPS_WORKING : HOPS_IDLE;
      due += (rate * dt) / 1000;
      while (due >= 1 || (due > 0 && Math.random() < due)) {
        due = Math.max(0, due - 1);
        const i = pick();
        if (i >= 0) fire(i, 0.85 + Math.random() * 0.15, hops, now);
      }
      if (drag && drag.pokes !== pokes) {
        pokes = drag.pokes;
        for (let b = 0; b < 5; b++) {
          const i = pick();
          if (i >= 0) fire(i, 1, reduced ? HOPS_REDUCED : 4, now);
        }
      }
      for (let q = queue.length - 1; q >= 0; q--) {
        const item = queue[q];
        if (item.at > now) continue;
        queue.splice(q, 1);
        fire(item.i, item.s, item.hops, now);
      }
      const decay = Math.exp(-dt / FIRE_DECAY_MS);
      cellFire.fill(0);
      for (let i = 0; i < n; i++) {
        if (energy[i] < 0.02) {
          energy[i] = 0;
          continue;
        }
        const j = raster.cellOf[i];
        if (j >= 0 && facing[i] > 0 && raster.glyph[j] !== 0 && energy[i] > cellFire[j]) cellFire[j] = energy[i];
        energy[i] *= decay;
      }

      // each spark lights the pixels beside it a little, so it reads as a small flash
      cellGlow.set(cellFire);
      for (let j = 0; j < cellFire.length; j++) {
        const f = cellFire[j] * GLOW;
        if (f < 0.1) continue;
        const c = j % cols;
        if (c > 0 && raster.glyph[j - 1] && cellGlow[j - 1] < f) cellGlow[j - 1] = f;
        if (c < cols - 1 && raster.glyph[j + 1] && cellGlow[j + 1] < f) cellGlow[j + 1] = f;
        if (j >= cols && raster.glyph[j - cols] && cellGlow[j - cols] < f) cellGlow[j - cols] = f;
        if (j + cols < cellFire.length && raster.glyph[j + cols] && cellGlow[j + cols] < f) cellGlow[j + cols] = f;
      }

      // draw: a dark edge under the whole shape first, then the pixels
      // pixel edges snap to device pixels, so neighbours meet without seams
      const snap = (v: number) => Math.round(v * dpr) / dpr;
      const bob = reduced ? 0 : snap(Math.sin(t * 1.8) * 0.8);
      const work = state.work;
      const spark = work > 0.5 ? SPARK_WORKING : SPARK_IDLE;
      const edge = Math.max(1, cell * 0.55);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = EDGE;
      for (let j = 0; j < raster.glyph.length; j++) {
        if (raster.glyph[j] === 0) continue;
        const x = BRAIN_PAD + (j % cols) * cell;
        const y = BRAIN_PAD + Math.floor(j / cols) * cell + bob;
        ctx.fillRect(x - edge, y - edge, cell + 2 * edge, cell + 2 * edge);
      }
      for (let j = 0; j < raster.glyph.length; j++) {
        const g = raster.glyph[j];
        if (g === 0) continue;
        let tone = toneOf(g, raster.value[j], raster.cav[j]);
        // folds take less of the violet, so they still read while it thinks
        if (work > 0.01) tone = mixRgb(tone, VIOLET, (tone === TONE_FOLD ? 0.2 : 0.45) * work);
        const f = cellGlow[j];
        if (f > 0.06) tone = mixRgb(tone, spark, Math.min(1, f * 1.6));
        const c = j % cols;
        const r = Math.floor(j / cols);
        const x0 = snap(BRAIN_PAD + c * cell);
        const y0 = snap(BRAIN_PAD + r * cell) + bob;
        ctx.fillStyle = css(tone);
        ctx.fillRect(x0, y0, snap(BRAIN_PAD + (c + 1) * cell) - x0, snap(BRAIN_PAD + (r + 1) * cell) + bob - y0);
      }
      ctx.globalAlpha = 1;
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [cols, rows, cell, width, height, motion]);

  return <canvas ref={canvasRef} className={className} style={{ width, height, display: "block" }} aria-hidden="true" />;
}
