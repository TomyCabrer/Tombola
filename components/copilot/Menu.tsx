"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import styles from "./copilot.module.css";

interface MenuProps {
  onNew: () => void;
  /** Offered after the profile has been explicitly confirmed. */
  onExport?: () => void;
}

/** The landing + checkout handoff lives in the thread (BuildProposal); /demo stays a developer harness. */
export function Menu({ onNew, onExport }: MenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <div className={styles.menu} ref={root}>
      <button
        type="button"
        className={styles.menuBtn}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        ···<span className="sr-only">Menu</span>
      </button>
      {open && (
        <div className={styles.menuDrop} role="menu">
          <div className={styles.menuTitle}>Tombola</div>
          <button type="button" role="menuitem" className={styles.menuItem} onClick={pick(onNew)}>
            New idea
          </button>
          {onExport && (
            <button type="button" role="menuitem" className={styles.menuItem} onClick={pick(onExport)}>
              Download profile JSON
            </button>
          )}
          <Link href="/" role="menuitem" className={styles.menuItem}>
            Replay the intro
          </Link>
          <div className={styles.menuSep} />
          <p className={styles.menuNote}>
            Local demo: the confirmed profile and research can be downloaded as JSON.
          </p>
        </div>
      )}
    </div>
  );
}
