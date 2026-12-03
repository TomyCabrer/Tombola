"use client";

/**
 * The next step once research is done, offered in the thread as the copilot's
 * own turn.
 *
 * - `BuildProposal` (decision "build"): proposes a commercial test (a landing
 *   page, prices, Creem test-mode checkout and a founder dashboard) and runs
 *   it only when the founder clicks, because it creates Creem resources and
 *   may call Claude. While it runs, the card shows live steps and the time
 *   taken; on failure it keeps the error inline with a retry.
 * - `IterateFirst` (any other decision): a quieter note with no build button.
 *
 * Highlights come only from the research summary the server already sent
 * (counts and coverage), never from anything written here.
 */

import { useEffect, useId, useState } from "react";
import { BrainGlyph } from "./BrainGlyph";
import styles from "./copilot.module.css";
import { ArrowRightIcon } from "./icons";
import { StepList } from "./Thread";
import { TONE, idx } from "./tone";
import type { ProgressStep, ResearchExecutionState } from "./types";

/** One founder's landing + checkout run. CopilotApp keeps it per session, so it survives switching sessions. */
export interface HandoffRun {
  phase: "loading" | "generating" | "opening" | "failed";
  startedAt: number;
  /** The step that failed, when phase is "failed". */
  failedAt?: "research" | "generate";
  error?: string;
  /** False once the store may exist: a retry would create a second one. */
  retryable?: boolean;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** A verdict as words: "not_yet" → "not yet". */
export const verdictText = (verdict: string) => verdict.replaceAll("_", " ");

/** Up to three facts from the research summary. Nothing is shown that the summary doesn't hold. */
function highlightsOf(e: ResearchExecutionState): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  if (typeof e.competitors === "number" && e.competitors > 0) {
    const priced = typeof e.competitorsWithPricing === "number" ? `, ${e.competitorsWithPricing} with public pricing` : "";
    out.push({ label: "Competitors", value: `${e.competitors} found${priced}` });
  }
  if (typeof e.marketSizeFigures === "number" && e.marketSizeFigures > 0) {
    out.push({ label: "Market size", value: `${plural(e.marketSizeFigures, "sourced figure")}` });
  }
  if (e.coverageMet === true) out.push({ label: "Coverage", value: "Research coverage met" });
  if (e.verdict && e.verdict !== "unknown") out.push({ label: "Verdict", value: verdictText(e.verdict) });
  return out.slice(0, 3);
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Milliseconds since `since`, ticking once a second while `running`. */
function useElapsed(since: number | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return since === undefined ? 0 : now - since;
}

const STEP = {
  research: "Load the research result",
  generate: "Write the copy and prices, set up Creem checkout, build the page",
  open: "Open your founder dashboard",
};

function stepsOf(run: HandoffRun, elapsed: number): ProgressStep[] {
  const { phase, failedAt } = run;
  return [
    {
      label: STEP.research,
      state: phase === "loading" ? "active" : phase === "failed" && failedAt === "research" ? "blocked" : "done",
    },
    {
      label: STEP.generate,
      state:
        phase === "generating"
          ? "active"
          : phase === "opening"
            ? "done"
            : phase === "failed" && failedAt === "generate"
              ? "blocked"
              : "pending",
      note: phase === "generating" ? clock(elapsed) : undefined,
    },
    { label: STEP.open, state: phase === "opening" ? "active" : "pending" },
  ];
}

interface BuildProposalProps {
  /** A completed research run whose decision is "build". */
  execution: ResearchExecutionState;
  run?: HandoffRun;
  downloading: boolean;
  onGenerate: () => void;
  onDownload: () => void;
  /** Opens the dashboard again if the redirect didn't happen. */
  onOpen: () => void;
}

export function BuildProposal({ execution, run, downloading, onGenerate, onDownload, onOpen }: BuildProposalProps) {
  const titleId = useId();
  const running = run?.phase === "loading" || run?.phase === "generating";
  const elapsed = useElapsed(run?.startedAt, running);
  const highlights = highlightsOf(execution);
  const failed = run?.phase === "failed";
  const opening = run?.phase === "opening";

  const status = !run ? (
    <span className={styles.status} data-status="open">
      Your go-ahead
    </span>
  ) : running ? (
    <span className={styles.status} data-status="open">
      Generating
    </span>
  ) : opening ? (
    <span className={styles.status} data-status="confirmed">
      Ready
    </span>
  ) : (
    <span className={styles.status}>Not finished</span>
  );

  const note = !run
    ? "Takes 1–3 minutes. It drafts the copy with AI and creates a Creem test store, so it starts only when you click."
    : running
      ? "Usually 1–3 minutes. Keep this tab open: your founder dashboard opens when it's done."
      : opening
        ? "Opening your founder dashboard."
        : run.retryable === false
          ? "Your research is still here."
          : "Your research is still here. Trying again starts a fresh run.";

  const announcement = !run
    ? ""
    : run.phase === "loading"
      ? "Loading the research result."
      : run.phase === "generating"
        ? "Generating the landing page and checkout. This usually takes 1 to 3 minutes."
        : opening
          ? "Done. Opening your founder dashboard."
          : `Generation stopped: ${run.error ?? "something went wrong"}`;

  return (
    <section className={`${styles.sheet} ${styles.proposal}`} aria-labelledby={titleId} aria-busy={running || undefined}>
      <header className={styles.sheetHead}>
        {running && <BrainGlyph cols={12} rows={5} fontPx={5.5} working color={TONE.signal} />}
        <span className={styles.sheetTitle}>Next step · Test it commercially</span>
        {status}
      </header>

      <div className={styles.proposalBody}>
        <h2 id={titleId} className={styles.proposalTitle}>
          This looks strong enough to test commercially.
        </h2>
        <p className={styles.proposalText}>
          Next, I can write a test landing page for it, price it against your costs and the market, and create Creem
          checkout links in test mode, with a dashboard where you watch sales come in.
        </p>
        {execution.sample && (
          <p className={styles.proposalSample}>
            <span className={styles.tag}>Sample</span>
            This is a fixed ShiftSwap handoff sample, not research on your idea. Its saved build verdict is intentionally reused only to exercise the landing/checkout path.
          </p>
        )}
      </div>

      {highlights.length > 0 && (
        <dl className={styles.rows} aria-label="From the research">
          {highlights.map((h, i) => (
            <div key={h.label} className={styles.row}>
              <span className={styles.rowIdx}>{idx(i + 1)}</span>
              <dt className={styles.rowLabel}>{h.label}</dt>
              <dd className={styles.rowValue}>{h.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {run && <StepList steps={stepsOf(run, elapsed)} />}

      {failed && run.error && (
        <div className={styles.proposalError} role="alert">
          {run.error}
        </div>
      )}

      <footer className={styles.sheetFoot}>
        <p className={styles.sheetNote}>{note}</p>
        <div className={styles.actions}>
          <button type="button" className={styles.btn} onClick={onDownload} disabled={downloading}>
            {downloading ? "Preparing…" : "Download research JSON"}
          </button>
          {opening ? (
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={onOpen}>
              Open founder dashboard
            </button>
          ) : failed && run.retryable === false ? null : (
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary} ${styles.btnIcon}`}
              onClick={running ? undefined : onGenerate}
              aria-disabled={running || undefined}
            >
              {running ? "Generating…" : failed ? "Try again" : "Generate landing + checkout"}
              {!running && <ArrowRightIcon size={14} />}
            </button>
          )}
        </div>
      </footer>
      <p className="sr-only" role="status">
        {announcement}
      </p>
    </section>
  );
}

interface IterateFirstProps {
  execution: ResearchExecutionState;
  downloading: boolean;
  onDownload: () => void;
}

/** Research didn't land on "build": no checkout is offered, just where to look next. */
export function IterateFirst({ execution, downloading, onDownload }: IterateFirstProps) {
  const titleId = useId();
  return (
    <section className={`${styles.sheet} ${styles.proposal}`} aria-labelledby={titleId}>
      <header className={styles.sheetHead}>
        <span className={styles.sheetTitle}>Next step · Iterate first</span>
        {execution.verdict && execution.verdict !== "unknown" && (
          <span className={styles.sheetMeta}>Verdict · {verdictText(execution.verdict)}</span>
        )}
      </header>
      <div className={styles.proposalBody}>
        <h2 id={titleId} className={`${styles.proposalTitle} ${styles.proposalQuiet}`}>
          Worth another iteration before a commercial test.
        </h2>
        <p className={styles.proposalText}>
          The research doesn&apos;t support testing it commercially yet, so I won&apos;t set up a landing page or
          checkout. The summary above says why, and the full report is in the research download.
        </p>
        {(execution.confidence || (execution.openEvidenceClasses?.length ?? 0) > 0) && (
          <p className={styles.proposalText}>
            {execution.confidence ? `Confidence: ${execution.confidence}. ` : ""}
            {(execution.openEvidenceClasses?.length ?? 0) > 0
              ? `Open evidence after the ${execution.evidenceStages?.join(" + ") ?? "configured"} stage${(execution.evidenceStages?.length ?? 0) === 1 ? "" : "s"}: ${execution.openEvidenceClasses?.map((name) => name.replaceAll("_", " ")).join(", ")}.`
              : ""}
          </p>
        )}
      </div>
      <footer className={styles.sheetFoot}>
        <div className={styles.actions}>
          <button type="button" className={styles.btn} onClick={onDownload} disabled={downloading}>
            {downloading ? "Preparing…" : "Download research JSON"}
          </button>
        </div>
      </footer>
    </section>
  );
}
