"use client";

/**
 * A small version of the hero's brain mark, drawn in glyphs: the copilot's
 * loading spinner and its logo. It uses the same 3D model and rasteriser as
 * the hero (components/hero/engine/mark.ts), so the two read as one object.
 *
 * `working` spins it clearly faster. With prefers-reduced-motion it stays
 * still when idle and turns slowly when working.
 */

import { useEffect, useRef } from "react";
import {
  MARK_EXTENT,
  MARK_GLYPHS,
  MARK_PERSPECTIVE,
  advanceMotion,
  brainModel,
  createMotion,
  createRaster,
  pointsFor,
  poseOf,
  rasterizeMark,
} from "@/components/hero/engine/mark";

/** Redraw at most this often: a glyph spinner looks right a little stepped. */
const FRAME_MS = 45;
/** Idle marks (logo, finished cards) only drift, so they redraw less. */
const IDLE_FRAME_MS = 110;

interface BrainGlyphProps {
  /** Grid size in glyph cells. */
  cols?: number;
  rows?: number;
  /** Glyph size in CSS px. */
  fontPx?: number;
  working?: boolean;
  /** CSS colour for the brightest glyphs; dimmer ones fade towards transparent. */
  color?: string;
  className?: string;
  label?: string;
}

function monoFamily(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim();
  return `${v ? `${v}, ` : ""}"IBM Plex Mono", ui-monospace, Menlo, monospace`;
}

export function BrainGlyph({
  cols = 22,
  rows = 9,
  fontPx = 8,
  working = false,
  color = "#e8e8ea",
  className,
  label,
}: BrainGlyphProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // read by the running loop, so changing them never restarts the animation
  const workingRef = useRef(working);
  const colorRef = useRef(color);
  useEffect(() => {
    workingRef.current = working;
    colorRef.current = color;
  }, [working, color]);

  const cw = fontPx * 0.6;
  const ch = fontPx * 1.05;
  const width = Math.ceil(cols * cw);
  const height = Math.ceil(rows * ch);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `600 ${fontPx}px ${monoFamily()}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // fit the brain at any rotation inside the grid
    const reach = MARK_EXTENT * MARK_PERSPECTIVE;
    const scale = Math.min(width / (2 * reach), height / (1.3 * reach));
    const model = brainModel(pointsFor(scale, Math.min(cw, ch)));
    const raster = createRaster(cols, rows);
    const motion = createMotion();
    // start each instance at its own angle so stacked spinners don't march in step
    motion.spin = Math.random() * Math.PI * 2;
    motion.work = workingRef.current ? 1 : 0;
    const view = { scale, cw, ch, originX: -width / 2, originY: -height / 2 };

    let raf = 0;
    let last = 0;
    let drawn = -1;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const dt = last ? Math.min(100, now - last) : FRAME_MS;
      const every = motion.work > 0.05 ? FRAME_MS : IDLE_FRAME_MS;
      if (drawn >= 0 && now - drawn < every) return;
      last = now;
      drawn = now;
      advanceMotion(motion, dt, workingRef.current ? 1 : 0, reduced);
      rasterizeMark(model, poseOf(motion, reduced), view, raster);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = colorRef.current;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const g = raster.glyph[r * cols + c];
          if (g === 0) continue;
          ctx.globalAlpha = 0.25 + 0.75 * raster.value[r * cols + c];
          ctx.fillText(MARK_GLYPHS[g], (c + 0.5) * cw, (r + 0.5) * ch);
        }
      }
      ctx.globalAlpha = 1;
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [cols, rows, fontPx, width, height, cw, ch]);

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={{ width, height, display: "block" }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}
