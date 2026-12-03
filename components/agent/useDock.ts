"use client";

/**
 * Lets the founder put the agent anywhere on the screen: drag it and it stays
 * where it is dropped. The spot is remembered (localStorage, per placement)
 * as a fraction of the room the window leaves, so it keeps its place
 * proportionally when the window is resized. A press that moves less than a
 * few pixels stays a click.
 *
 * Until it has been moved, the launcher keeps its CSS default spot (bottom
 * right), so the server render and the first paint need no measuring.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from "react";
import type { DragMotion } from "./BrainObject";

export type DockSide = "left" | "right";

/** Where it was dropped: 0..1 across the room left and right of it, and above and below. */
interface Spot {
  fx: number;
  fy: number;
}

interface Viewport {
  vw: number;
  vh: number;
  /** The launcher's size, px. */
  w: number;
  h: number;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Movement before a press becomes a drag, px. */
const SLOP = 5;
/** It stays at least this far inside the window, px. */
const INSET = 4;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

function readSpot(key: string): Spot | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    return v && Number.isFinite(v.fx) && Number.isFinite(v.fy) ? { fx: clamp(v.fx, 0, 1), fy: clamp(v.fy, 0, 1) } : null;
  } catch {
    return null;
  }
}

function place(s: Spot, v: Viewport): { x: number; y: number } {
  return {
    x: INSET + s.fx * Math.max(0, v.vw - v.w - 2 * INSET),
    y: INSET + s.fy * Math.max(0, v.vh - v.h - 2 * INSET),
  };
}

export function useDock(target: RefObject<HTMLElement | null>, storageKey: string) {
  const [spot, setSpot] = useState<Spot | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [view, setView] = useState<Viewport | null>(null);
  const press = useRef<{ id: number; px: number; py: number; left: number; top: number; moved: boolean } | null>(null);
  const last = useRef({ x: 0, y: 0, t: 0 });
  const motion = useRef<DragMotion>({ vx: 0, vy: 0, pokes: 0 });
  const swallowClick = useRef(false);

  // the window and the launcher, measured on mount and on resize
  useEffect(() => {
    const measure = () => {
      const node = target.current;
      if (!node) return;
      setView({ vw: document.documentElement.clientWidth, vh: window.innerHeight, w: node.offsetWidth, h: node.offsetHeight });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [target]);

  useEffect(() => {
    setSpot(readSpot(storageKey));
  }, [storageKey]);

  const at = drag ?? (spot && view ? place(spot, view) : null);
  const ax = at?.x ?? null;
  const ay = at?.y ?? null;

  /** Where the launcher is, for anchoring the panel. */
  const rect = useCallback((): Rect | null => {
    if (ax !== null && ay !== null && view) return { left: ax, top: ay, width: view.w, height: view.h };
    const r = target.current?.getBoundingClientRect();
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
  }, [ax, ay, view, target]);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    const r = rect();
    if (!r) return;
    swallowClick.current = false;
    motion.current.pokes++;
    press.current = { id: e.pointerId, px: e.clientX, py: e.clientY, left: r.left, top: r.top, moved: false };
    last.current = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId || !view) return;
    const dx = e.clientX - p.px;
    const dy = e.clientY - p.py;
    if (!p.moved && Math.hypot(dx, dy) < SLOP) return;
    p.moved = true;
    const dt = Math.max(8, e.timeStamp - last.current.t);
    const m = motion.current;
    m.vx = 0.5 * m.vx + (0.5 * (e.clientX - last.current.x)) / dt;
    m.vy = 0.5 * m.vy + (0.5 * (e.clientY - last.current.y)) / dt;
    last.current = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    setDrag({
      x: clamp(p.left + dx, INSET, view.vw - view.w - INSET),
      y: clamp(p.top + dy, INSET, view.vh - view.h - INSET),
    });
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const p = press.current;
    press.current = null;
    if (!p || p.id !== e.pointerId || !p.moved || !view) return;
    swallowClick.current = true;
    const x = clamp(p.left + e.clientX - p.px, INSET, view.vw - view.w - INSET);
    const y = clamp(p.top + e.clientY - p.py, INSET, view.vh - view.h - INSET);
    const roomX = view.vw - view.w - 2 * INSET;
    const roomY = view.vh - view.h - 2 * INSET;
    const next: Spot = { fx: roomX > 0 ? (x - INSET) / roomX : 1, fy: roomY > 0 ? (y - INSET) / roomY : 1 };
    setDrag(null);
    setSpot(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // private mode or storage full: the spot just isn't remembered
    }
  };

  /** True once for the click that ends a drag, so the drag doesn't also toggle the panel. */
  const takeDragClick = () => {
    const was = swallowClick.current;
    swallowClick.current = false;
    return was;
  };

  const style: CSSProperties | undefined = at ? { left: at.x, top: at.y, right: "auto", bottom: "auto" } : undefined;
  const side: DockSide = at && view && at.x + view.w / 2 < view.vw / 2 ? "left" : "right";

  return {
    style,
    side,
    dragging: drag !== null,
    motion,
    rect,
    takeDragClick,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
  };
}
