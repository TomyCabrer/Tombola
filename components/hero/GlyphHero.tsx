"use client";

/**
 * Scroll-driven glyph hero. A fixed canvas draws everything; a tall hidden
 * track gives the document its scroll length, and scroll progress drives the
 * animation. The copy also lives in the DOM (visually hidden) for screen
 * readers, and the CTAs are real links laid exactly over their glyph cells.
 */

import Link from "next/link";
import { useEffect, useRef } from "react";
import { HERO_COPY } from "./copy";
import { DEFAULT_LOOK, SCROLL, isLookName, type LookName } from "./engine/config";
import { GlyphField, type CtaRect } from "./engine/GlyphField";

const FALLBACK_MONO = '"IBM Plex Mono", ui-monospace, Menlo, monospace';

function readMonoFamily(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim();
  return v ? `${v}, ui-monospace, Menlo, monospace` : FALLBACK_MONO;
}

/** `/?look=classic` shows the previous colour look, for comparison. */
function readLook(): LookName {
  const q = new URLSearchParams(window.location.search).get("look");
  return isLookName(q) ? q : DEFAULT_LOOK;
}

function maxScroll(): number {
  return Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
}

function scrollProgress(): number {
  const max = maxScroll();
  return max > 0 ? window.scrollY / max : 0;
}

export default function GlyphHero() {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctaRefs = useRef<(HTMLAnchorElement | null)[]>([]);
  const fieldRef = useRef<GlyphField | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;

    const placeCtas = (rects: CtaRect[]) => {
      for (const r of rects) {
        const el = ctaRefs.current[r.index];
        if (!el) continue;
        el.style.transform = `translate(${r.x}px, ${r.y}px)`;
        el.style.width = `${r.width}px`;
        el.style.height = `${r.height}px`;
      }
    };

    const family = readMonoFamily();
    const look = readLook();
    root.dataset.look = look;
    const field = new GlyphField({
      canvas,
      fontFamily: family,
      copy: HERO_COPY,
      reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      getProgress: scrollProgress,
      look,
      onLayout: placeCtas,
      onCtaActive: (active) => {
        root.dataset.cta = active ? "on" : "off";
      },
    });
    fieldRef.current = field;
    field.start();

    // Glyph metrics and the title raster depend on the web font: re-lay out
    // once it is actually available.
    let cancelled = false;
    Promise.all([document.fonts.load(`16px ${family}`), document.fonts.load(`700 64px ${family}`)])
      .catch(() => undefined)
      .then(() => {
        if (!cancelled) field.invalidate();
      });

    const ro = new ResizeObserver(() => field.invalidate());
    ro.observe(canvas);

    return () => {
      cancelled = true;
      ro.disconnect();
      field.destroy();
      fieldRef.current = null;
    };
  }, []);

  const hover = (index: number) => fieldRef.current?.setHover(index);

  // Tabbing onto a CTA before it is revealed jumps to the end of the timeline.
  const revealCtas = () => {
    const max = maxScroll();
    if (window.scrollY < max - 2) window.scrollTo(0, max);
  };

  return (
    <div ref={rootRef} className="tb-hero" data-cta="off" data-look={DEFAULT_LOOK}>
      <Link href="/copilot" className="tb-hero__skip">
        skip intro
      </Link>

      <canvas ref={canvasRef} className="tb-hero__canvas" aria-hidden="true" />
      <div className="tb-hero__track" style={{ height: `${SCROLL.trackVh}vh` }} aria-hidden="true" />

      <div className="sr-only">
        <h1>Tombola</h1>
        <p>{HERO_COPY.primary}</p>
        <p>{HERO_COPY.support}</p>
      </div>

      <nav aria-label="Get started">
        {HERO_COPY.ctas.map((cta, i) => (
          <Link
            key={cta.href}
            href={cta.href}
            ref={(el) => {
              ctaRefs.current[i] = el;
            }}
            className="tb-hero__cta"
            onMouseEnter={() => hover(i)}
            onMouseLeave={() => hover(-1)}
            onFocus={() => {
              revealCtas();
              hover(i);
            }}
            onBlur={() => hover(-1)}
          >
            {`[ ${cta.label} ]`}
          </Link>
        ))}
      </nav>
    </div>
  );
}
