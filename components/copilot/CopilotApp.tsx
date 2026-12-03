"use client";

/**
 * Copilot screen: block A of the roadmap (interview → playback → confirm),
 * then research, then the handoff to Block C. Interview data goes through a
 * CopilotClient (client.ts). Once research ends in "build", the thread offers
 * a landing page + checkout (BuildProposal); it runs only on the founder's
 * click (handoff.ts) and ends on the founder dashboard.
 *
 * Layout: a left sidebar (new idea, recent ideas, the idea profile as a spec
 * list), a top bar with the four stages, then a centred empty state or a
 * 720px transcript with a footer composer. Black and white throughout; violet
 * marks only what is live (the copilot working, the field being asked about).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrainGlyph } from "./BrainGlyph";
import { BuildProposal, IterateFirst, verdictText, type HandoffRun } from "./BuildProposal";
import { getCopilotClient, getExampleSessions, type ProgressListener } from "./client";
import { Composer } from "./Composer";
import styles from "./copilot.module.css";
import { blockBPayloadOf, downloadJson, fetchResearchResult, founderPath, generateLanding } from "./handoff";
import { ArrowRightIcon, SidebarIcon } from "./icons";
import { Menu } from "./Menu";
import { Sidebar, type SessionItem } from "./Sidebar";
import { Thread } from "./Thread";
import { TONE, idx } from "./tone";
import { ProjectAgent } from "@/components/agent/ProjectAgent";
import { emptyProfile, type InterviewState, type Progress, type Stage, type StartMode } from "./types";

interface Session {
  id: string;
  mode: StartMode;
  /** null until the founder sends a first message */
  state: InterviewState | null;
  /** shown in the sidebar once set */
  title: string | null;
  example: boolean;
}

const MODES: { mode: StartMode; label: string }[] = [
  { mode: "chat", label: "Describe an idea" },
  { mode: "website", label: "Start from a website" },
];

const HEADING: Record<StartMode, { title: string; lede: string }> = {
  chat: {
    title: "Tell me about your startup.",
    lede: "I'll ask up to six questions to fill in the eight parts of your profile, play back what I understood, and research the market once you confirm it.",
  },
  website: {
    title: "Paste your startup's website.",
    lede: "I'll read what I can from it, then ask only about what's missing.",
  },
};

const STAGES: { stage: Stage; label: string }[] = [
  { stage: "interview", label: "Interview" },
  { stage: "research", label: "Research" },
  { stage: "proposal", label: "Pricing" },
  { stage: "checkout", label: "Checkout" },
];

const isUrl = (s: string) => /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(s.trim());

function titleFrom(text: string): string {
  const t = text.trim();
  if (isUrl(t)) return t.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
  return t.length > 60 ? `${t.slice(0, 58).trimEnd()}…` : t;
}

/** One-line status of a session, shared by the sidebar and the composer. */
function statusOf(st: InterviewState | null, run?: HandoffRun): string {
  if (!st) return "New";
  if (run?.phase === "loading" || run?.phase === "generating") return "Building landing + checkout…";
  if (run?.phase === "opening") return "Checkout ready";
  if (st.confirmed) {
    const execution = st.research?.execution;
    if (execution?.status === "running") return "Research running…";
    if (execution?.status === "completed") return `Research · ${execution.verdict ? verdictText(execution.verdict) : "complete"}`;
    if (execution?.status === "failed") return "Research failed";
    return "Confirmed · research ready";
  }
  if (st.awaitingConfirmation) return `Playback · round ${idx(st.round)}`;
  if (st.correcting || (st.asking && st.profile.every((f) => f.value !== null))) {
    return `Correcting · round ${idx(st.round)}`;
  }
  const done = st.profile.filter((f) => f.value !== null).length;
  return `Interview · ${idx(done)}/${idx(st.profile.length)}`;
}

export function CopilotApp({ mode }: { mode: StartMode }) {
  const client = useMemo(() => getCopilotClient(), []);
  const drafts = useRef(1);
  const [sessions, setSessions] = useState<Session[]>(() => [
    { id: "draft-1", mode, state: null, title: null, example: false },
    ...getExampleSessions().map((e) => ({ id: e.id, mode: "chat" as const, state: e.state, title: e.title, example: true })),
  ]);
  const [activeId, setActiveId] = useState("draft-1");
  const [busy, setBusy] = useState<{ id: string; pending: string | null } | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [prefill, setPrefill] = useState<{ text: string; nonce: number } | null>(null);
  const [drawer, setDrawer] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Block C runs, by server session id. The lock is a ref so a double click
  // (or a remount) can never start a second run: each run creates Creem resources.
  const [handoffs, setHandoffs] = useState<Record<string, HandoffRun>>({});
  const handoffLock = useRef(new Set<string>());
  // founder dashboard paths carry the founder key: kept here, never rendered
  const founderPaths = useRef(new Map<string, string>());
  const [downloading, setDownloading] = useState<string | null>(null);

  const active = sessions.find((s) => s.id === activeId) ?? sessions[0];
  const state = active.state;
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const busyHere = busy?.id === active.id;
  const messages = state?.messages ?? [];
  const landing = messages.length === 0 && !busyHere;

  const patch = useCallback((id: string, fn: (s: Session) => Session) => {
    setSessions((ss) => ss.map((s) => (s.id === id ? fn(s) : s)));
  }, []);

  // Every client call goes through here: one at a time, progress and errors surfaced.
  const run = useCallback(
    async (id: string, call: (onProgress: ProgressListener) => Promise<InterviewState>, pending: string | null = null) => {
      setBusy({ id, pending });
      setProgress(null);
      setErrors(({ [id]: _drop, ...rest }) => rest);
      try {
        const next = await call(setProgress);
        patch(id, (s) => ({ ...s, state: next }));
        return true;
      } catch (e) {
        setErrors((es) => ({ ...es, [id]: e instanceof Error ? e.message : "Something went wrong. Try again." }));
        return false;
      } finally {
        setBusy(null);
        setProgress(null);
      }
    },
    [patch],
  );

  // keep the newest turn in view (a Block C run grows its card as it goes)
  const handoffPhase = state?.sessionId ? handoffs[state.sessionId]?.phase : undefined;
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages.length, busyHere, progress, activeId, handoffPhase]);

  // Market research runs server-side in the background; poll only while it is active.
  const researchExecutionStatus = state?.research?.execution?.status;
  const researchSessionId = state?.sessionId;
  useEffect(() => {
    if (!researchSessionId || researchExecutionStatus !== "running" || !client.refresh) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      const current = stateRef.current;
      if (!current) return;
      try {
        const next = await client.refresh!(current);
        if (!cancelled) patch(active.id, (s) => ({ ...s, state: next }));
      } catch {
        // Keep the existing thread if a transient poll fails; the next interval retries.
      }
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active.id, client, patch, researchExecutionStatus, researchSessionId]);

  // close the drawer with Escape
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawer]);

  const send = (text: string) => {
    if (busy) return;
    const s = active;
    if (!s.title) patch(s.id, (x) => ({ ...x, title: titleFrom(text) }));
    const current = s.state;
    void run(
      s.id,
      async (onProgress) => client.send(current ?? (await client.start(s.mode)), text, onProgress),
      text,
    );
  };

  const confirm = () => {
    if (busy || !state) return;
    void run(active.id, (onProgress) => client.confirm(state, onProgress), "Confirmed.");
  };

  const correct = () => {
    if (busy || !state) return;
    void run(active.id, () => client.requestCorrection(state), "Let me correct something.");
  };

  const exportProfile = async () => {
    if (!state || !client.exportProfile) return;
    try {
      const profile = await client.exportProfile(state);
      downloadJson(profile, `tombola-idea-profile-${state.sessionId ?? "confirmed"}.json`);
    } catch (e) {
      setErrors((es) => ({ ...es, [active.id]: e instanceof Error ? e.message : "Could not export the confirmed profile." }));
    }
  };

  const researchExecution = state?.research?.execution;
  const researchDone = researchExecution?.status === "completed";
  const buildReady = researchDone && researchExecution?.decision === "build";
  const handoff = state?.sessionId ? handoffs[state.sessionId] : undefined;

  const downloadResearch = async () => {
    const sessionId = state?.sessionId;
    if (!sessionId || downloading) return;
    setDownloading(sessionId);
    try {
      downloadJson(await fetchResearchResult(sessionId), `tombola-research-${sessionId}.json`);
    } catch (e) {
      setErrors((es) => ({ ...es, [active.id]: e instanceof Error ? e.message : "Could not download the research." }));
    } finally {
      setDownloading(null);
    }
  };

  // The founder's explicit go-ahead: research result → /api/generate-landing → founder dashboard.
  const generate = async () => {
    const sessionId = state?.sessionId;
    if (!sessionId || !buildReady || handoffLock.current.has(sessionId)) return;
    handoffLock.current.add(sessionId);
    const startedAt = Date.now();
    const set = (run: HandoffRun) => setHandoffs((h) => ({ ...h, [sessionId]: run }));
    let step: "research" | "generate" = "research";
    let created = false;
    set({ phase: "loading", startedAt });
    try {
      const payload = blockBPayloadOf(await fetchResearchResult(sessionId));
      step = "generate";
      set({ phase: "generating", startedAt });
      const result = await generateLanding(payload, "new");
      created = true;
      const path = founderPath(result.founder_url);
      founderPaths.current.set(sessionId, path);
      set({ phase: "opening", startedAt });
      window.location.assign(path);
    } catch (e) {
      // the store exists once generation answered: keep the lock so a retry can't make a second one
      if (!created) handoffLock.current.delete(sessionId);
      const error = e instanceof Error ? e.message : "Something went wrong while generating. Try again.";
      set({ phase: "failed", startedAt, failedAt: step, error, retryable: !created });
    }
  };

  const openDashboard = () => {
    const path = state?.sessionId ? founderPaths.current.get(state.sessionId) : undefined;
    if (path) window.location.assign(path);
  };

  const newIdea = () => {
    setDrawer(false);
    const blank = sessions.find((s) => !s.example && !s.state && !s.title);
    if (blank) {
      patch(blank.id, (s) => ({ ...s, mode: "chat" }));
      setActiveId(blank.id);
    } else {
      const id = `draft-${++drafts.current}`;
      setSessions((ss) => [{ id, mode: "chat", state: null, title: null, example: false }, ...ss]);
      setActiveId(id);
    }
    setPrefill({ text: "", nonce: Date.now() });
  };

  const setMode = (m: StartMode) => {
    patch(active.id, (s) => ({ ...s, mode: m }));
    setPrefill({ text: "", nonce: Date.now() });
  };

  const select = (id: string) => {
    setActiveId(id);
    setDrawer(false);
  };

  const items: SessionItem[] = sessions
    .filter((s) => s.title !== null)
    .map((s) => ({
      id: s.id,
      title: s.title!,
      meta: busy?.id === s.id ? "Working…" : statusOf(s.state, s.state?.sessionId ? handoffs[s.state.sessionId] : undefined),
      example: s.example,
    }));
  const examples = items.filter((s) => s.example);

  const profile = state?.profile ?? emptyProfile();
  // a build decision moves the founder on to pricing; a finished run to checkout
  const shownStage: Stage = handoff?.phase === "opening" ? "checkout" : buildReady ? "proposal" : (state?.stage ?? "interview");
  const stage = STAGES.findIndex((s) => s.stage === shownStage);

  const placeholder = landing
    ? active.mode === "website"
      ? "https://your-startup.com"
      : "Describe your idea in a sentence or two"
    : state?.confirmed
      ? "Ask about the research, or export the confirmed profile"
      : state?.awaitingConfirmation
        ? "Confirm above, or tell me what to change"
        : "Reply to the copilot";

  // quick replies come with the copilot's latest message
  const last = messages.at(-1);
  const replies = !busy && !state?.confirmed && last?.role === "copilot" ? (last.replies ?? []) : [];

  return (
    <div className={styles.app}>
      <Sidebar
        sessions={items}
        activeId={active.id}
        onSelect={select}
        onNew={newIdea}
        profile={profile}
        asking={busy ? null : (state?.asking ?? null)}
        working={busy !== null}
        open={drawer}
        onClose={() => setDrawer(false)}
      />
      {drawer && <div className={styles.scrim} onClick={() => setDrawer(false)} aria-hidden="true" />}

      <main className={styles.main}>
        <header className={styles.topbar}>
          <button type="button" className={styles.drawerBtn} onClick={() => setDrawer(true)} aria-expanded={drawer}>
            <SidebarIcon />
            <span className="sr-only">Show ideas and profile</span>
          </button>
          <div className={styles.crumb}>
            <span className={styles.crumbRoot}>Ideas</span>
            <span className={styles.crumbSep} aria-hidden="true">
              /
            </span>
            <span className={styles.crumbTitle}>{active.title ?? "New idea"}</span>
          </div>
          <ol className={styles.stages} aria-label="Stages">
            {STAGES.map((s, i) => (
              <li
                key={s.stage}
                className={styles.stageItem}
                data-state={i < stage ? "done" : i === stage ? "current" : "next"}
                aria-current={i === stage ? "step" : undefined}
              >
                <span className={styles.stageIdx}>{idx(i + 1)}</span>
                {s.label}
              </li>
            ))}
          </ol>
          <Menu onNew={newIdea} onExport={state?.confirmed ? exportProfile : undefined} />
        </header>

        {landing ? (
          <div className={styles.landing}>
            <div className={styles.landingInner}>
              <BrainGlyph cols={40} rows={15} fontPx={7.5} color={TONE.text} className={styles.landingMark} />
              <h1 className={styles.heading}>{HEADING[active.mode].title}</h1>
              <p className={styles.lede}>{HEADING[active.mode].lede}</p>

              <div className={styles.modes} role="tablist" aria-label="How to start">
                {MODES.map((m) => (
                  <button
                    key={m.mode}
                    type="button"
                    role="tab"
                    aria-selected={active.mode === m.mode}
                    className={styles.mode}
                    onClick={() => setMode(m.mode)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <Composer disabled={busy !== null} placeholder={placeholder} prefill={prefill} onSend={send} large />

              {examples.length > 0 && (
                <div className={styles.examples}>
                  <div className={styles.label}>Or open an example</div>
                  <ul className={styles.exampleList}>
                    {examples.map((e) => (
                      <li key={e.id}>
                        <button type="button" className={styles.example} onClick={() => select(e.id)}>
                          <span className={styles.exampleTitle}>{e.title}</span>
                          <span className={styles.exampleMeta}>{e.meta}</span>
                          <ArrowRightIcon size={14} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className={styles.disclaimer}>Local demo · connected to the intake API · confirmed profiles can be exported</p>
            </div>
          </div>
        ) : (
          <div className={styles.case}>
            <div ref={scrollRef} className={styles.caseScroll}>
              <Thread
                messages={messages}
                pending={busyHere ? (busy?.pending ?? null) : null}
                busy={busyHere}
                progress={busyHere ? progress : null}
                awaitingConfirmation={Boolean(state?.awaitingConfirmation)}
                confirmed={Boolean(state?.confirmed)}
                error={errors[active.id] ?? null}
                onConfirm={confirm}
                onCorrect={correct}
                next={
                  researchDone && state?.sessionId && researchExecution ? (
                    buildReady ? (
                      <BuildProposal
                        execution={researchExecution}
                        run={handoff}
                        downloading={downloading === state.sessionId}
                        onGenerate={generate}
                        onDownload={downloadResearch}
                        onOpen={openDashboard}
                      />
                    ) : (
                      <IterateFirst
                        execution={researchExecution}
                        downloading={downloading === state.sessionId}
                        onDownload={downloadResearch}
                      />
                    )
                  ) : null
                }
              />
            </div>
            <div className={styles.caseFooter}>
              <div className={styles.footerInner}>
                {replies.length > 0 && (
                  <div className={styles.replies} aria-label="Quick replies">
                    {replies.map((r) => (
                      <button key={r} type="button" className={styles.reply} onClick={() => send(r)}>
                        {r}
                      </button>
                    ))}
                  </div>
                )}
                <Composer
                  disabled={busy !== null || Boolean(state?.confirmed)}
                  placeholder={placeholder}
                  prefill={prefill}
                  onSend={send}
                  status={busyHere ? "Working…" : statusOf(state, handoff)}
                />
              </div>
            </div>
          </div>
        )}
      </main>
      {/* the project agent appears once the founder has confirmed the profile */}
      {state?.confirmed && (
        <ProjectAgent
          key={active.id}
          context={{ subject: active.title ?? undefined, profile: state.profile }}
          placement="copilot"
          introduce
        />
      )}
    </div>
  );
}
