"use client";

/**
 * The project agent: a small 3D brain floating in the corner (drag it
 * anywhere; it docks to the nearer side) that opens a compact panel beside
 * it. It stands for the project's persistent memory (confirmed profile,
 * research, watches, reminders). Everything goes through an
 * AgentClient (client.ts); today that is a TEMP mock, and state is local.
 *
 *   <ProjectAgent />                                  demo project (intro page)
 *   <ProjectAgent context={…} placement="copilot" introduce />
 */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import styles from "./agent.module.css";
import { getAgentClient } from "./client";
import { ProjectAgentButton } from "./ProjectAgentButton";
import { ProjectAgentPanel } from "./ProjectAgentPanel";
import type { AgentClient, AgentContext, AgentMessage, AgentSnapshot } from "./types";
import { useDock } from "./useDock";

export interface ProjectAgentProps {
  /** The project the agent works for. Without it the agent shows a demo project. */
  context?: AgentContext;
  /** "copilot" lifts the launcher clear of the copilot's composer on narrower screens. */
  placement?: "page" | "copilot";
  /** Show a "Project agent" label beside the launcher for a few seconds after it appears. */
  introduce?: boolean;
  /** Defaults to getAgentClient(). */
  client?: AgentClient;
}

const INTRO_MS = 5000;
/** Space between the brain and the panel, and the least room kept at the window's edge, px. */
const PANEL_GAP = 10;
const PANEL_EDGE = 12;

let seq = 0;
const nextId = () => `agent-msg-${++seq}`;

export function ProjectAgent({ context, placement = "page", introduce = false, client: given }: ProjectAgentProps) {
  const client = useMemo(() => given ?? getAgentClient(), [given]);
  const panelId = useId();
  const [open, setOpen] = useState(false);
  // the panel is mounted on first open and kept, so the thread and draft survive closing
  const [mounted, setMounted] = useState(false);
  const [snapshot, setSnapshot] = useState<AgentSnapshot | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [thinking, setThinking] = useState(false);
  const [unread, setUnread] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [intro, setIntro] = useState(introduce);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dock = useDock(buttonRef, `tombola.agent.${placement}`);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  // pages pass a fresh context object each render; only its content matters
  const contextKey = JSON.stringify(context ?? null);
  const readContext = useCallback((): AgentContext | undefined => JSON.parse(contextKey) ?? undefined, [contextKey]);

  useEffect(() => {
    let cancelled = false;
    client
      .snapshot(readContext())
      .then((s) => !cancelled && setSnapshot(s))
      .catch(() => !cancelled && setError("Couldn't load the project memory."));
    return () => {
      cancelled = true;
    };
  }, [client, readContext]);

  useEffect(() => {
    if (!intro) return;
    const t = window.setTimeout(() => setIntro(false), INTRO_MS);
    return () => window.clearTimeout(t);
  }, [intro]);

  const show = () => {
    setMounted(true);
    setOpen(true);
    setUnread(false);
    setIntro(false);
  };

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  // close on Escape (from inside the agent, or with nothing else focused) and on a click elsewhere
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const active = document.activeElement;
      if (rootRef.current?.contains(active) || active === document.body) close(true);
    };
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open, close]);

  // open the panel beside the brain, on whichever side and above or below it has room
  const { rect } = dock;
  useLayoutEffect(() => {
    const root = rootRef.current;
    const r = rect();
    if (!open || !root || !r) return;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const alignRight = r.left + r.width / 2 > vw / 2;
    const below = r.top + r.height / 2 < vh / 2;
    const room = below ? vh - (r.top + r.height) - PANEL_GAP - PANEL_EDGE : r.top - PANEL_GAP - PANEL_EDGE;
    const set = (k: string, v: string) => root.style.setProperty(k, v);
    set("--panel-left", alignRight ? "auto" : `${r.left}px`);
    set("--panel-right", alignRight ? `${vw - r.left - r.width}px` : "auto");
    set("--panel-top", below ? `${r.top + r.height + PANEL_GAP}px` : "auto");
    set("--panel-bottom", below ? "auto" : `${vh - r.top + PANEL_GAP}px`);
    set("--panel-max", `${Math.max(180, room)}px`);
    set("--panel-origin", `${below ? "top" : "bottom"} ${alignRight ? "right" : "left"}`);
    set("--panel-shift", below ? "-8px" : "8px");
  }, [open, rect]);

  const ask = async (text: string) => {
    if (thinking) return;
    const question: AgentMessage = { id: nextId(), role: "founder", text };
    const history = [...messages, question];
    setMessages(history);
    setThinking(true);
    setError(null);
    try {
      const reply = await client.ask(text, history, readContext());
      setMessages((ms) => [...ms, { id: nextId(), role: "agent", text: reply.text, reply }]);
      if (!openRef.current) setUnread(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The agent couldn't answer. Try again.");
    } finally {
      setThinking(false);
    }
  };

  return (
    <div
      ref={rootRef}
      className={styles.root}
      data-placement={placement}
      data-side={dock.side}
      data-open={open || undefined}
      data-intro={intro || undefined}
      data-dragging={dock.dragging || undefined}
    >
      {mounted && (
        <ProjectAgentPanel
          id={panelId}
          open={open}
          snapshot={snapshot}
          messages={messages}
          thinking={thinking}
          error={error}
          onAsk={ask}
          onClose={() => close(true)}
        />
      )}
      <ProjectAgentButton
        ref={buttonRef}
        open={open}
        working={thinking}
        unread={unread}
        panelId={mounted ? panelId : undefined}
        onClick={() => {
          if (dock.takeDragClick()) return;
          if (open) close(false);
          else show();
        }}
        style={dock.style}
        dragging={dock.dragging}
        motion={dock.motion}
        handlers={dock.handlers}
      />
    </div>
  );
}
