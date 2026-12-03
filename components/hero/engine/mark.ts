/**
 * The central mark: an abstract brain, turning slowly in 3D.
 *
 * It is real 3D, not a 2D approximation. The brain is a point cloud on a
 * folded surface: sampled once per density, then cached. Every frame the
 * points are rotated and projected, then splatted into glyph cells through a
 * depth buffer, so each cell keeps its nearest point. That point's normal,
 * lit by a fixed light, picks the glyph from the ramp (the donut.c
 * technique). The projection works in pixels, so the brain keeps its
 * proportions even though the cells are about twice as tall as they are wide.
 *
 * It has two moods. Idle turns slowly with a slight tumble; working spins
 * clearly faster and tumbles more. `advanceMotion` eases between them.
 *
 * Shared by the hero (GlyphField) and the copilot's loading spinner
 * (components/copilot/BrainGlyph.tsx).
 */

import { clamp, lerp, smoothstep } from "./math";
import { fbm3 } from "./noise";

/** Object-space radius that holds the brain at any rotation (perspective excluded). */
export const MARK_EXTENT = 1.02;
/** Perspective factor at the nearest point, for sizing rasters. */
export const MARK_PERSPECTIVE = 1.12;

const CAMERA_DIST = 10; // object units; mild perspective
const AMBIENT = 0.16;
const FOLD_FREQ = 2.9;
const FOLD_WIDTH = 0.05;
const CAVITY = 0.78; // how much a groove darkens

const gauss = (x: number, w: number): number => Math.exp(-(x / w) * (x / w));

/**
 * How deep in a groove the last evaluated direction sits (0..1). The radial
 * functions set it as a side effect, which keeps them allocation-free. It is
 * baked per point as a cavity term: grooves are drawn darker however they
 * are lit, which keeps the folds legible at glyph resolution.
 */
let groove = 0;

// ------------------------------------------------------------------ surface

/**
 * Cortex as a radial function of a unit direction (x lateral, y up, z
 * forward). Each feature is a gentle multiplier, so the surface stays
 * star-shaped and smooth enough to light.
 */
function cortex(x: number, y: number, z: number): number {
  const b = y > 0 ? 0.62 : 0.42;
  const c = z > 0 ? 0.86 : 0.95;
  let r = 1 / Math.sqrt((x / 0.68) ** 2 + (y / b) ** 2 + (z / c) ** 2);
  const ax = Math.abs(x);
  // temporal lobes: the lower sides bulge
  r *= 1 + 0.1 * smoothstep(0.25, 0.7, ax) * gauss(y + 0.34, 0.26) * gauss(z - 0.08, 0.45);
  // the fissure between the hemispheres, deep enough to notch the outline
  const fissure = gauss(x, 0.075) * smoothstep(-0.2, 0.2, y);
  r *= 1 - 0.22 * fissure;
  // lateral sulcus: a diagonal groove that sets off the temporal lobe
  const sulcus = gauss(y + 0.1 + 0.36 * z, 0.07) * smoothstep(0.3, 0.6, ax) * gauss(z - 0.15, 0.55);
  r *= 1 - 0.12 * sulcus;
  // folds: the zero-isolines of smooth noise meander like gyri
  const n = fbm3(x * FOLD_FREQ + 11.3, y * FOLD_FREQ - 3.7, z * FOLD_FREQ + 5.1) - 0.5;
  const fold = gauss(n, FOLD_WIDTH);
  r *= 1 - 0.075 * fold;
  groove = Math.max(fissure, sulcus * 0.9, fold * 0.85);
  return r;
}

/** A small, finely ridged lobe tucked under the back. */
function cerebellum(x: number, y: number, z: number): number {
  let r = 1 / Math.sqrt((x / 0.42) ** 2 + (y / 0.2) ** 2 + (z / 0.27) ** 2);
  const folia = gauss(Math.sin(y * 24), 0.35);
  r *= 1 - 0.05 * folia;
  r *= 1 - 0.1 * gauss(x, 0.1);
  groove = folia * 0.7;
  return r;
}

type Radial = (x: number, y: number, z: number) => number;

/** A short stem under the middle, so the silhouette reads as a brain from the side. */
function stem(x: number, y: number, z: number): number {
  groove = 0;
  return 1 / Math.sqrt((x / 0.11) ** 2 + (y / 0.24) ** 2 + (z / 0.11) ** 2);
}

const PARTS: { fn: Radial; cx: number; cy: number; cz: number; share: number }[] = [
  { fn: cortex, cx: 0, cy: 0.06, cz: 0.02, share: 0.84 },
  { fn: cerebellum, cx: 0, cy: -0.28, cz: -0.5, share: 0.12 },
  { fn: stem, cx: 0, cy: -0.42, cz: -0.2, share: 0.04 },
];

export interface BrainModel {
  count: number;
  /** The first `cortex` points are the cortex (cerebellum and stem follow), for callers that draw it alone. */
  cortex: number;
  /** xyz interleaved, object space */
  pos: Float32Array;
  /** unit normals, xyz interleaved */
  nrm: Float32Array;
  /** 0..1 per point: how deep in a groove it sits */
  cav: Float32Array;
}

/**
 * Fibonacci-sphere directions mapped onto a radial surface. Normals come from
 * finite differences along two tangents, so every fold is lit correctly.
 */
function sample(
  part: (typeof PARTS)[number],
  count: number,
  pos: Float32Array,
  nrm: Float32Array,
  cav: Float32Array,
  at: number,
) {
  const golden = Math.PI * (3 - Math.sqrt(5));
  const e = 0.004;
  const { fn, cx, cy, cz } = part;
  for (let i = 0; i < count; i++) {
    const uy = 1 - (2 * (i + 0.5)) / count;
    const rad = Math.sqrt(1 - uy * uy);
    const th = i * golden;
    const ux = Math.cos(th) * rad;
    const uz = Math.sin(th) * rad;

    const r0 = fn(ux, uy, uz);
    cav[at + i] = groove;
    const px = ux * r0;
    const py = uy * r0;
    const pz = uz * r0;

    // tangent frame: t1 = u × axis, t2 = u × t1
    let t1x: number, t1y: number, t1z: number;
    if (Math.abs(uy) < 0.9) [t1x, t1y, t1z] = [-uz, 0, ux];
    else [t1x, t1y, t1z] = [0, uz, -uy];
    const tl = Math.hypot(t1x, t1y, t1z);
    t1x /= tl;
    t1y /= tl;
    t1z /= tl;
    const t2x = uy * t1z - uz * t1y;
    const t2y = uz * t1x - ux * t1z;
    const t2z = ux * t1y - uy * t1x;

    const p1 = surfacePoint(fn, ux + e * t1x, uy + e * t1y, uz + e * t1z);
    const p2 = surfacePoint(fn, ux + e * t2x, uy + e * t2y, uz + e * t2z);
    const ax = p1[0] - px;
    const ay = p1[1] - py;
    const az = p1[2] - pz;
    const bx = p2[0] - px;
    const by = p2[1] - py;
    const bz = p2[2] - pz;
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    const out = nx * ux + ny * uy + nz * uz < 0 ? -1 : 1;
    nx = (nx / nl) * out;
    ny = (ny / nl) * out;
    nz = (nz / nl) * out;

    const o = (at + i) * 3;
    pos[o] = px + cx;
    pos[o + 1] = py + cy;
    pos[o + 2] = pz + cz;
    nrm[o] = nx;
    nrm[o + 1] = ny;
    nrm[o + 2] = nz;
  }
}

function surfacePoint(fn: Radial, x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z);
  const ux = x / l;
  const uy = y / l;
  const uz = z / l;
  const r = fn(ux, uy, uz);
  return [ux * r, uy * r, uz * r];
}

const models = new Map<number, BrainModel>();

/** The brain sampled with about `count` points (rounded so models are reused). */
export function brainModel(count: number): BrainModel {
  const n = Math.max(500, Math.round(count / 500) * 500);
  const hit = models.get(n);
  if (hit) return hit;
  const pos = new Float32Array(n * 3);
  const nrm = new Float32Array(n * 3);
  const cav = new Float32Array(n);
  let at = 0;
  let cortexCount = 0;
  PARTS.forEach((part, k) => {
    const c = k === PARTS.length - 1 ? n - at : Math.round(n * part.share);
    sample(part, c, pos, nrm, cav, at);
    if (part.fn === cortex) cortexCount = c;
    at += c;
  });
  const model = { count: n, cortex: cortexCount, pos, nrm, cav };
  models.set(n, model);
  return model;
}

/**
 * Points needed so that, on screen, neighbouring samples sit about half a
 * cell apart: `scale` is px per object unit, `cell` the smaller cell side.
 */
export function pointsFor(scale: number, cell: number): number {
  const area = 5.2 * scale * scale; // brain surface ≈ 5.2 unit²
  const spacing = 0.5 * cell;
  return clamp(area / (spacing * spacing), 800, 36000);
}

// ------------------------------------------------------------------- motion

export interface MarkMotion {
  /** Accumulated yaw from working spins (rad). */
  spin: number;
  /** 0 = idle … 1 = working, eased. */
  work: number;
  /** Seconds of motion so far (drives the sway and tumble). */
  time: number;
}

export interface MarkPose {
  yaw: number;
  pitch: number;
  roll: number;
}

export const createMotion = (): MarkMotion => ({ spin: 0, work: 0, time: 0 });

const MOTION = {
  /** Idle: sway this far either side of the three-quarter profile (rad)… */
  idleSway: 0.55,
  /** …at this rate (rad/s of the sway's phase). */
  swayRate: 0.32,
  /** Working: a full, visible spin. */
  workSpin: 3.2, // rad/s
  idleTumble: 0.06, // rad of pitch / roll wobble
  workTumble: 0.16,
  easeMs: 380,
  /** After working, the spin eases back to the profile with this time constant. */
  settleMs: 900,
  // prefers-reduced-motion: idle is still; working turns slowly
  reducedWorkSpin: 0.45,
};

const TAU = Math.PI * 2;

/** Advance the motion by dt ms towards `workTarget` (0..1). */
export function advanceMotion(m: MarkMotion, dt: number, workTarget: number, reduced: boolean): void {
  m.work += (clamp(workTarget) - m.work) * (1 - Math.exp(-dt / MOTION.easeMs));
  const s = dt / 1000;
  const spinRate = reduced ? MOTION.reducedWorkSpin : MOTION.workSpin;
  m.spin += s * spinRate * m.work;
  // once the work winds down, glide back to the nearest full turn (the profile)
  if (m.work < 0.5) {
    const home = Math.round(m.spin / TAU) * TAU;
    m.spin += (home - m.spin) * (1 - Math.exp(-dt / MOTION.settleMs)) * (1 - 2 * m.work);
  }
  if (!reduced) m.time += s * (1 + 1.4 * m.work);
}

/** Pose for the current motion. `yawOffset` adds external rotation (e.g. scroll). */
export function poseOf(m: MarkMotion, reduced: boolean, yawOffset = 0): MarkPose {
  const idle = 1 - m.work;
  const amp = reduced ? 0 : lerp(MOTION.idleTumble, MOTION.workTumble, m.work);
  const sway = reduced ? 0 : MOTION.idleSway * idle * Math.sin(m.time * MOTION.swayRate);
  return {
    // a three-quarter profile, front to the right: the most readable view
    yaw: 1.25 + sway + m.spin + yawOffset,
    pitch: 0.14 + amp * Math.sin(m.time * 0.9),
    roll: 0.04 + amp * 0.7 * Math.sin(m.time * 0.63 + 1.3),
  };
}

// ------------------------------------------------------------------- raster

/**
 * Every glyph the mark draws. The raster picks them; callers only colour.
 * - 1–5: body shading, dim to bright (dots, so the line work leads)
 * - 6–10: outline strokes: horizontal, rising, vertical, falling, underside
 * - 11–13: fold strokes: horizontal, and left / right bows for steep folds
 */
export const MARK_GLYPHS: readonly string[] = [" ", ".", ":", ";", "+", "*", "-", "/", "|", "\\", "_", "~", "(", ")"];
const BODY_FIRST = 1;
const BODY_LEVELS = 5;
const OUTLINE = [6, 7, 8, 9]; // by direction
const UNDERSIDE = 10;
const FOLD = [11, 7, 12, 9]; // by direction; steep folds bow ( or ) by side
const FOLD_BOW_RIGHT = 13;

export interface MarkRaster {
  cols: number;
  rows: number;
  /** Intensity 0..1 per cell; 0 = nothing there. */
  value: Float32Array;
  /** Glyph per cell (index into MARK_GLYPHS); 0 = nothing there. */
  glyph: Uint8Array;
  depth: Float32Array;
  /** scratch: mean groove depth per cell */
  cav: Float32Array;
  /** scratch: per-cell sample count for the averaging pass */
  hits: Uint16Array;
  /** scratch: projected cell per point (-1 = off raster) */
  cellOf: Int32Array;
}

export function createRaster(cols: number, rows: number): MarkRaster {
  const n = Math.max(0, cols * rows);
  return {
    cols,
    rows,
    value: new Float32Array(n),
    glyph: new Uint8Array(n),
    depth: new Float32Array(n),
    cav: new Float32Array(n),
    hits: new Uint16Array(n),
    cellOf: new Int32Array(0),
  };
}

export interface MarkView {
  /** px per object unit */
  scale: number;
  /** cell size, px */
  cw: number;
  ch: number;
  /** raster's top-left corner, px from the mark's centre */
  originX: number;
  originY: number;
}

let zScratch = new Float32Array(0);
function scratchZ(n: number): Float32Array {
  if (zScratch.length < n) zScratch = new Float32Array(n);
  return zScratch;
}

// light in camera space: upper left, in front
const LX = -0.38;
const LY = 0.48;
const LZ = 0.79;

const OUTLINE_VALUE = 1;
const FOLD_VALUE = 0.8;
/** A cell is drawn as a fold line once its mean groove depth passes this. */
const FOLD_LINE_AT = 0.25;
/** Brightness range of the body shading, under the line work. */
const BODY_MIN = 0.22;
const BODY_MAX = 0.6;

/** Direction (rad, y up) → line glyph index. */
function lineFor(angle: number): number {
  let a = angle % Math.PI;
  if (a < 0) a += Math.PI;
  return Math.round(a / (Math.PI / 4)) % 4;
}

/** Rotate, project, depth-test and draw the mark into `out`. */
export function rasterizeMark(model: BrainModel, pose: MarkPose, view: MarkView, out: MarkRaster): void {
  const { cols, rows, value, glyph, depth, cav: cellCav } = out;
  value.fill(0);
  glyph.fill(0);
  cellCav.fill(0);
  depth.fill(-1e9);
  const { scale, cw, ch, originX, originY } = view;

  // R = Rz(roll) · Rx(pitch) · Ry(yaw)
  const cy = Math.cos(pose.yaw);
  const sy = Math.sin(pose.yaw);
  const cp = Math.cos(pose.pitch);
  const sp = Math.sin(pose.pitch);
  const cr = Math.cos(pose.roll);
  const sr = Math.sin(pose.roll);
  const a10 = sp * sy;
  const a11 = cp;
  const a12 = -sp * cy;
  const m00 = cr * cy - sr * a10;
  const m01 = -sr * a11;
  const m02 = cr * sy - sr * a12;
  const m10 = sr * cy + cr * a10;
  const m11 = cr * a11;
  const m12 = sr * sy + cr * a12;
  const m20 = -cp * sy;
  const m21 = sp;
  const m22 = cp * cy;

  // light into object space (Rᵀ·L), so normals need no rotation
  const ll = Math.hypot(LX, LY, LZ);
  const lx = (m00 * LX + m10 * LY + m20 * LZ) / ll;
  const ly = (m01 * LX + m11 * LY + m21 * LZ) / ll;
  const lz = (m02 * LX + m12 * LY + m22 * LZ) / ll;

  const { pos, nrm, cav, count } = model;
  if (out.cellOf.length < count) out.cellOf = new Int32Array(count);
  const { cellOf, hits } = out;
  const zOf = scratchZ(count);

  // pass 1: project, find each cell's nearest depth
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const x = pos[o];
    const y = pos[o + 1];
    const z = pos[o + 2];
    const Z = m20 * x + m21 * y + m22 * z;
    const k = 1 / (1 - Z / CAMERA_DIST);
    const sx = (m00 * x + m01 * y + m02 * z) * scale * k;
    const syy = -(m10 * x + m11 * y + m12 * z) * scale * k;
    const c = Math.floor((sx - originX) / cw);
    const r = Math.floor((syy - originY) / ch);
    if (c < 0 || r < 0 || c >= cols || r >= rows) {
      cellOf[i] = -1;
      continue;
    }
    const j = r * cols + c;
    cellOf[i] = j;
    zOf[i] = Z;
    if (Z > depth[j]) depth[j] = Z;
  }

  // pass 2: average light and groove depth over each cell's front-most
  // points, so a cell shows the surface it covers, not one arbitrary sample
  hits.fill(0);
  const shell = (Math.max(cw, ch) * 0.9) / scale; // object units
  for (let i = 0; i < count; i++) {
    const j = cellOf[i];
    if (j < 0 || zOf[i] < depth[j] - shell) continue;
    const o = i * 3;
    const lum = nrm[o] * lx + nrm[o + 1] * ly + nrm[o + 2] * lz;
    value[j] += AMBIENT + (1 - AMBIENT) * (lum > 0 ? lum : 0);
    cellCav[j] += cav[i];
    hits[j]++;
  }
  for (let j = 0; j < value.length; j++) {
    if (hits[j] === 0) continue;
    cellCav[j] /= hits[j];
    const shade = (value[j] / hits[j]) * (1 - CAVITY * cellCav[j]);
    glyph[j] = BODY_FIRST + Math.min(BODY_LEVELS - 1, Math.floor(shade * BODY_LEVELS));
    value[j] = BODY_MIN + (BODY_MAX - BODY_MIN) * shade;
  }

  // pass 3: line work. The outline follows the silhouette; folds follow the
  // ridges of the groove map. Each picks a stroke across its gradient.
  const on = (c: number, r: number) => c >= 0 && r >= 0 && c < cols && r < rows && hits[r * cols + c] > 0;
  const cavAt = (c: number, r: number) => (on(c, r) ? cellCav[r * cols + c] : 0);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const j = r * cols + c;
      if (hits[j] === 0) continue;
      const L = on(c - 1, r);
      const R = on(c + 1, r);
      const U = on(c, r - 1);
      const D = on(c, r + 1);
      if (!(L && R && U && D)) {
        // silhouette: the coverage gradient points inside; the stroke runs across it
        const gx = ((R ? 1 : 0) - (L ? 1 : 0)) / cw;
        const gy = ((U ? 1 : 0) - (D ? 1 : 0)) / ch; // y up
        if (gx === 0 && gy === 0) continue;
        const k = lineFor(Math.atan2(gy, gx) + Math.PI / 2);
        glyph[j] = k === 0 && !D ? UNDERSIDE : OUTLINE[k];
        value[j] = OUTLINE_VALUE;
        continue;
      }
      const v = cellCav[j];
      if (v < FOLD_LINE_AT) continue;
      const gx = (cavAt(c + 1, r) - cavAt(c - 1, r)) / (2 * cw);
      const gy = (cavAt(c, r - 1) - cavAt(c, r + 1)) / (2 * ch);
      // only the crest of a groove gets a stroke, so folds stay one cell thin
      const gl = Math.hypot(gx, gy);
      if (gl > 1e-6) {
        const ux = gx / gl;
        const uy = gy / gl;
        const ahead = cavAt(c + Math.round(ux), r - Math.round(uy));
        const behind = cavAt(c - Math.round(ux), r + Math.round(uy));
        if (v < ahead || v < behind) continue;
      }
      const k = lineFor(Math.atan2(gy, gx) + Math.PI / 2);
      // steep folds bow outwards: ( on the left half, ) on the right
      glyph[j] = k === 2 && c > cols / 2 ? FOLD_BOW_RIGHT : FOLD[k];
      value[j] = FOLD_VALUE * (0.75 + 0.25 * Math.min(1, v / 0.6));
    }
  }
}
