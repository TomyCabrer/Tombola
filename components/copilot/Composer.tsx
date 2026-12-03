"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./copilot.module.css";
import { ArrowUpIcon } from "./icons";

interface ComposerProps {
  disabled: boolean;
  placeholder: string;
  /** Text to put in the box (e.g. "Correction: "); changes when the nonce changes. */
  prefill: { text: string; nonce: number } | null;
  onSend: (text: string) => void;
  /** Quiet status text in the toolbar, e.g. "Interview · 03/07". */
  status?: string;
  /** Larger box for the empty state. */
  large?: boolean;
}

export function Composer({ disabled, placeholder, prefill, onSend, status, large }: ComposerProps) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  // grow with content, up to the CSS max-height
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  // apply each prefill once; one that predates this composer (e.g. from the
  // landing screen) is not replayed when it mounts
  const seen = useRef(prefill?.nonce);
  useEffect(() => {
    if (!prefill || prefill.nonce === seen.current) return;
    seen.current = prefill.nonce;
    setValue(prefill.text);
    const el = ref.current;
    if (el) {
      el.focus();
      el.setSelectionRange(prefill.text.length, prefill.text.length);
    }
  }, [prefill]);

  useEffect(() => {
    if (!disabled) ref.current?.focus();
  }, [disabled]);

  const submit = () => {
    const t = value.trim();
    if (!t || disabled) return;
    onSend(t);
    setValue("");
  };

  return (
    <form
      className={styles.composer}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className={styles.composerBox} data-large={large || undefined}>
        <label htmlFor="composer" className="sr-only">
          Message the copilot
        </label>
        <textarea
          id="composer"
          ref={ref}
          className={styles.input}
          rows={1}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className={styles.composerRow}>
          {status && <span className={styles.composerStatus}>{status}</span>}
          <span className={styles.spacer} />
          <span className={styles.hint} aria-hidden="true">
            ↵ send · ⇧↵ new line
          </span>
          <button type="submit" className={styles.sendBtn} disabled={disabled || !value.trim()} title="Send (Enter)">
            <ArrowUpIcon />
            <span className="sr-only">Send</span>
          </button>
        </div>
      </div>
    </form>
  );
}
