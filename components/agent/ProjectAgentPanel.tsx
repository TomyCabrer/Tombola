"use client";

import { useEffect, useRef, useState } from "react";
import { BrainGlyph } from "@/components/copilot/BrainGlyph";
import { ArrowUpIcon, CloseIcon } from "@/components/copilot/icons";
import { TONE, idx } from "@/components/copilot/tone";
import styles from "./agent.module.css";
import type { AgentMessage, AgentSnapshot } from "./types";

interface ProjectAgentPanelProps {
  id: string;
  open: boolean;
  snapshot: AgentSnapshot | null;
  messages: AgentMessage[];
  thinking: boolean;
  error: string | null;
  onAsk: (text: string) => void;
  onClose: () => void;
}

/**
 * The open agent: a slim header, the thread (only once there is one), an
 * "ask anything" box and two or three suggested questions under it. Before
 * the first question the suggestions are the starters; after a reply they
 * are that reply's follow-ups.
 */
export function ProjectAgentPanel({ id, open, snapshot, messages, thinking, error, onAsk, onClose }: ProjectAgentPanelProps) {
  const titleId = `${id}-title`;
  const inputId = `${id}-input`;
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);

  // focus the composer when the panel opens
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(t);
  }, [open]);

  // keep the newest message in view
  useEffect(() => {
    const el = threadRef.current;
    if (el && (messages.length > 0 || thinking)) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages.length, thinking]);

  // grow the composer with its content
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  const send = (text: string) => {
    const t = text.trim();
    if (!t || thinking) return;
    onAsk(t);
    setDraft("");
  };

  const last = messages.at(-1);
  const suggestions = thinking
    ? []
    : messages.length === 0
      ? (snapshot?.suggestions ?? [])
      : last?.role === "agent"
        ? (last.reply?.followUps ?? [])
        : [];
  const status = thinking ? "Thinking" : (snapshot?.status ?? "Loading");

  return (
    <section
      id={id}
      className={styles.panel}
      data-open={open || undefined}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      inert={!open}
    >
      <header className={styles.head}>
        <BrainGlyph cols={11} rows={5} fontPx={5} working={thinking} color={thinking ? TONE.signal : TONE.text} />
        <div className={styles.headText}>
          <h2 id={titleId} className={styles.title}>
            Project agent
          </h2>
          <p className={styles.status} data-thinking={thinking || undefined}>
            <span>{status}</span>
            {snapshot && !thinking && <span className={styles.subject}>{snapshot.subject}</span>}
          </p>
        </div>
        <button type="button" className={styles.iconBtn} onClick={onClose}>
          <CloseIcon size={13} />
          <span className="sr-only">Close project agent</span>
        </button>
      </header>

      {/* always in the DOM so screen readers hear new replies; empty until the first question */}
      <div ref={threadRef} role="log" aria-live="polite" aria-relevant="additions" className={styles.thread}>
        {messages.map((m) => (
          <div key={m.id} className={styles.msg} data-role={m.role}>
            <div className={styles.who}>{m.role === "founder" ? "You" : "Agent"}</div>
            <p className={styles.msgText}>{m.text}</p>
            {m.reply?.points && m.reply.points.length > 0 && (
              <ol className={styles.points}>
                {m.reply.points.map((p, i) => (
                  <li key={i}>
                    <span className={styles.pointIdx}>{idx(i + 1)}</span>
                    <span>{p}</span>
                  </li>
                ))}
              </ol>
            )}
            {m.reply?.used && m.reply.used.length > 0 && (
              <p className={styles.used}>From memory · {m.reply.used.join(" · ")}</p>
            )}
          </div>
        ))}
        {thinking && (
          <div className={styles.msg} data-role="agent">
            <div className={styles.thinking} aria-label="The agent is thinking">
              <BrainGlyph cols={14} rows={6} fontPx={5.5} working color={TONE.signal} />
              <span>Reading memory</span>
              <span className={styles.caret} aria-hidden="true" />
            </div>
          </div>
        )}
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </div>

      <form
        className={styles.composer}
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <label htmlFor={inputId} className="sr-only">
          Ask the project agent
        </label>
        <textarea
          id={inputId}
          ref={inputRef}
          className={styles.input}
          rows={1}
          value={draft}
          placeholder="Ask anything about this idea…"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(draft);
            }
          }}
        />
        <button type="submit" className={styles.send} disabled={thinking || !draft.trim()} title="Send (Enter)">
          <ArrowUpIcon size={14} />
          <span className="sr-only">Send</span>
        </button>
      </form>

      {suggestions.length > 0 && (
        <div className={styles.suggestions} role="group" aria-label="Suggested questions">
          {suggestions.map((s) => (
            <button key={s} type="button" className={styles.chip} onClick={() => send(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
