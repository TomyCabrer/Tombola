"use client";

import { forwardRef, type CSSProperties, type PointerEventHandler, type RefObject } from "react";
import { BrainObject, type DragMotion } from "./BrainObject";
import styles from "./agent.module.css";

/**
 * The brain's pixel grid. Its canvas is 62 × 45 CSS px; keep --agent-w and
 * --agent-h in agent.module.css in step (see brainObjectSize).
 */
const COLS = 23;
const ROWS = 16;
const CELL = 2.4;

interface ProjectAgentButtonProps {
  open: boolean;
  working: boolean;
  /** A reply arrived while the panel was closed. */
  unread: boolean;
  /** Set once the panel exists. */
  panelId?: string;
  onClick: () => void;
  /** Position once it has been dragged (see useDock). */
  style?: CSSProperties;
  dragging: boolean;
  motion: RefObject<DragMotion>;
  handlers: {
    onPointerDown: PointerEventHandler<HTMLElement>;
    onPointerMove: PointerEventHandler<HTMLElement>;
    onPointerUp: PointerEventHandler<HTMLElement>;
    onPointerCancel: PointerEventHandler<HTMLElement>;
  };
}

/**
 * The collapsed agent: a small pixel brain floating over the page, with
 * neurons firing on it. Click to open; drag to put it anywhere.
 */
export const ProjectAgentButton = forwardRef<HTMLButtonElement, ProjectAgentButtonProps>(function ProjectAgentButton(
  { open, working, unread, panelId, onClick, style, dragging, motion, handlers },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={styles.launcher}
      style={style}
      aria-label={unread ? "Project agent, new reply" : "Project agent"}
      aria-expanded={open}
      aria-controls={panelId}
      data-state={working ? "working" : unread ? "unread" : "idle"}
      onClick={onClick}
      {...handlers}
    >
      <BrainObject className={styles.stage} cols={COLS} rows={ROWS} cell={CELL} working={working} lifted={dragging} motion={motion} />
      {unread && !working && <span className={styles.dot} aria-hidden="true" />}
      <span className={styles.tag} aria-hidden="true">
        {working ? "Thinking" : "Project agent"}
      </span>
    </button>
  );
});
