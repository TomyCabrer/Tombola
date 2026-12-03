import { BrainGlyph } from "./BrainGlyph";
import styles from "./copilot.module.css";
import { CheckIcon } from "./icons";
import { TONE, idx } from "./tone";
import type { Extraction, Message, MessageRole, Playback, Progress, ProgressStep, StepState } from "./types";

interface ThreadProps {
  messages: Message[];
  /** Founder text sent but not yet answered (shown straight away). */
  pending: string | null;
  busy: boolean;
  /** Live progress of the call in flight, if the client reports any. */
  progress: Progress | null;
  /** The latest playback is open for confirm / correct. */
  awaitingConfirmation: boolean;
  confirmed: boolean;
  error: string | null;
  onConfirm: () => void;
  onCorrect: () => void;
  /** A card the copilot offers after the messages, e.g. the next step once research is done. */
  next?: React.ReactNode;
}

const WHO: Record<MessageRole, string> = { founder: "You", copilot: "Tombola", system: "Note" };

/**
 * The conversation as a transcript: a mono gutter names who is speaking (only
 * when the speaker changes), the text runs in one column, and structured
 * output (progress, extraction, playback) sits in that column as spec sheets.
 */
export function Thread({
  messages,
  pending,
  busy,
  progress,
  awaitingConfirmation,
  confirmed,
  error,
  onConfirm,
  onCorrect,
  next,
}: ThreadProps) {
  const lastPlaybackId = [...messages].reverse().find((m) => m.playback)?.id;
  const lastRole = messages.at(-1)?.role;

  return (
    <div className={styles.thread} role="log" aria-live="polite" aria-relevant="additions">
      {messages.map((m, i) => {
        const first = messages[i - 1]?.role !== m.role;
        const latest = m.id === lastPlaybackId;
        return (
          <Turn key={m.id} role={m.role} first={first}>
            {m.text && <p className={m.role === "founder" ? styles.founderText : styles.copilotText}>{m.text}</p>}
            {m.progress && <ProgressCard progress={m.progress} />}
            {m.extraction && <ExtractionCard extraction={m.extraction} />}
            {m.playback && (
              <PlaybackCard
                playback={m.playback}
                status={latest ? (awaitingConfirmation ? "open" : confirmed ? "confirmed" : "superseded") : "superseded"}
                busy={busy}
                onConfirm={onConfirm}
                onCorrect={onCorrect}
              />
            )}
          </Turn>
        );
      })}

      {next && (
        <Turn role="copilot" first={lastRole !== "copilot"}>
          {next}
        </Turn>
      )}

      {pending && (
        <Turn role="founder" first={lastRole !== "founder"}>
          <p className={styles.founderText}>{pending}</p>
        </Turn>
      )}

      {busy && (
        <Turn role="copilot" first={Boolean(pending) || lastRole !== "copilot"}>
          {progress ? <ProgressCard progress={progress} live /> : <Thinking />}
        </Turn>
      )}

      {error && (
        <Turn role="system" first>
          <div className={styles.errorCard} role="alert">
            {error}
          </div>
        </Turn>
      )}
    </div>
  );
}

function Turn({ role, first, children }: { role: MessageRole; first: boolean; children: React.ReactNode }) {
  return (
    <div className={styles.turn} data-role={role} data-first={first || undefined}>
      <div className={styles.who} aria-hidden={!first || undefined}>
        {first ? WHO[role] : ""}
      </div>
      <div className={styles.turnBody}>{children}</div>
    </div>
  );
}

function Thinking() {
  return (
    <div className={styles.thinking} aria-label="The copilot is thinking">
      <BrainGlyph cols={16} rows={7} fontPx={6.5} working color={TONE.signal} />
      <span>Thinking</span>
      <span className={styles.caret} aria-hidden="true" />
    </div>
  );
}

const STEP_MARK: Record<StepState, React.ReactNode> = {
  done: <CheckIcon size={12} />,
  active: <span className={styles.caret} />,
  pending: <span className={styles.stepDot} />,
  blocked: <span className={styles.stepDash} />,
};

function ProgressCard({ progress, live = false }: { progress: Progress; live?: boolean }) {
  const working = live && progress.steps.some((s) => s.state === "active");
  const done = progress.steps.filter((s) => s.state === "done").length;
  return (
    <section className={styles.sheet} aria-label={progress.title} aria-busy={working}>
      <header className={styles.sheetHead}>
        {live && <BrainGlyph cols={12} rows={5} fontPx={5.5} working={working} color={working ? TONE.signal : TONE.idle} />}
        <span className={styles.sheetTitle}>{progress.title}</span>
        <span className={styles.sheetMeta}>
          {idx(done)}/{idx(progress.steps.length)}
        </span>
      </header>
      <StepList steps={progress.steps} />
    </section>
  );
}

/** A spec sheet's numbered steps: done, active (blinking caret), pending or blocked. */
export function StepList({ steps }: { steps: ProgressStep[] }) {
  return (
    <ol className={styles.steps}>
      {steps.map((s) => (
        <li key={s.label} className={styles.step} data-state={s.state}>
          <span className={styles.stepMark} aria-hidden="true">
            {STEP_MARK[s.state]}
          </span>
          <span className={styles.stepLabel}>{s.label}</span>
          {s.note && <span className={styles.tag}>{s.note}</span>}
          <span className="sr-only">({s.state})</span>
        </li>
      ))}
    </ol>
  );
}

function ExtractionCard({ extraction }: { extraction: Extraction }) {
  return (
    <section className={styles.sheet} aria-label={`From ${extraction.source}`}>
      <header className={styles.sheetHead}>
        <span className={styles.sheetTitle}>From {extraction.source}</span>
        <span className={styles.sheetMeta}>{idx(extraction.found.length)} found</span>
      </header>
      <dl className={styles.rows}>
        {extraction.found.map((f, i) => (
          <div key={f.label} className={styles.row}>
            <span className={styles.rowIdx}>{idx(i + 1)}</span>
            <dt className={styles.rowLabel}>{f.label}</dt>
            <dd className={styles.rowValue}>{f.value}</dd>
          </div>
        ))}
      </dl>
      {extraction.missing.length > 0 && (
        <footer className={styles.sheetFoot}>
          <p className={styles.sheetNote}>Still to ask: {extraction.missing.join(", ").toLowerCase()}.</p>
        </footer>
      )}
    </section>
  );
}

const STATUS = {
  open: "Awaiting confirmation",
  confirmed: "Confirmed",
  superseded: "Superseded",
} as const;

function PlaybackCard({
  playback,
  status,
  busy,
  onConfirm,
  onCorrect,
}: {
  playback: Playback;
  status: keyof typeof STATUS;
  busy: boolean;
  onConfirm: () => void;
  onCorrect: () => void;
}) {
  return (
    <section
      className={styles.sheet}
      data-status={status}
      aria-label={`What I understood, round ${playback.round}`}
    >
      <header className={styles.sheetHead}>
        <span className={styles.sheetTitle}>Playback · round {idx(playback.round)}</span>
        <span className={styles.status} data-status={status}>
          {status === "confirmed" && <CheckIcon size={12} />}
          {STATUS[status]}
        </span>
      </header>
      <dl className={styles.rows}>
        {playback.fields.map((f, i) => (
          <div key={f.key} className={styles.row}>
            <span className={styles.rowIdx}>{idx(i + 1)}</span>
            <dt className={styles.rowLabel}>{f.label}</dt>
            <dd className={styles.rowValue} data-empty={f.value === null || undefined}>
              {f.value ?? "—"}
            </dd>
          </div>
        ))}
      </dl>
      {status === "open" && (
        <footer className={styles.sheetFoot}>
          <p className={styles.sheetNote}>{playback.summary}</p>
          <div className={styles.actions}>
            <button type="button" className={styles.btn} onClick={onCorrect} disabled={busy}>
              Correct something
            </button>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={onConfirm} disabled={busy}>
              Confirm
            </button>
          </div>
        </footer>
      )}
    </section>
  );
}
