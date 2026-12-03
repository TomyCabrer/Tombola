import type { BuildDecision } from "./contracts";
import type { ResearchEvent } from "./session";

/**
 * A run's progress as a short list of steps, for a chat UI to show while
 * block B works. The shape is the one the copilot screen already renders for
 * slow calls: a title and steps that are done, active, pending or blocked.
 */

export type StepState = "done" | "active" | "pending" | "blocked";

export interface ProgressView {
  title: string;
  steps: Array<{ label: string; state: StepState; note?: string }>;
}

const STEPS = ["plan", "research", "report", "decision"] as const;
type Step = (typeof STEPS)[number];

const LABELS: Record<Step, string> = {
  plan: "Plan the research",
  research: "Search and read the web",
  report: "Write the market report",
  decision: "Decide: do we keep building?",
};

const LEVEL_TEXT: Record<BuildDecision["level"], string> = {
  yes: "Yes",
  not_yet: "Not yet",
  no: "No",
  cannot_tell: "Can't tell yet",
};

/** The stages of the research, as the founder reads them. */
const STAGE_TEXT = { scout: "Mapping the market", validate: "Checking the claims", deep: "Looking for what is still missing" } as const;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** Folds a run's events into a `ProgressView`. One per run. */
export class ProgressTracker {
  private current: Step | null = null;
  private ended: "done" | "failed" | null = null;
  private searches = 0;
  private pages = 0;
  private records = 0;
  /** The stage the research is in, shown while that step is the active one. */
  private stage: string | undefined;
  private verdict: string | undefined;
  private failure: string | undefined;
  /** The hand-off to block C, shown as a fifth step once it starts. */
  private handoff: { state: StepState; note?: string } | undefined;

  constructor(private readonly title = "Researching your market") {}

  apply(event: ResearchEvent): ProgressView {
    switch (event.type) {
      case "step":
        this.current = event.step;
        break;
      case "stage":
        this.stage = STAGE_TEXT[event.stage];
        break;
      case "search":
        if (!event.cached) this.searches++;
        break;
      case "read":
        this.pages += event.urls.length;
        break;
      case "record":
        // Notes on what was not found are not findings.
        if (event.kind !== "unknown" && event.kind !== "empty_space") this.records++;
        break;
      case "handoff":
        this.handoff =
          event.state === "started"
            ? { state: "active" }
            : { state: event.state === "done" ? "done" : "blocked", ...(event.detail ? { note: event.detail } : {}) };
        break;
      default:
        break;
    }
    return this.view();
  }

  /** @param totals The run's own counts (`trace.keenable`), which replace the ones counted from events. */
  finish(decision: BuildDecision, totals?: { searches: number; pages_read: number }): ProgressView {
    this.ended = "done";
    if (totals) {
      this.searches = totals.searches;
      this.pages = totals.pages_read;
    }
    this.verdict = `${LEVEL_TEXT[decision.level]}: passed ${decision.score.passed} of ${decision.score.total} checks`;
    return this.view();
  }

  fail(message: string): ProgressView {
    this.ended = "failed";
    this.failure = message;
    return this.view();
  }

  view(): ProgressView {
    const at = this.current === null ? -1 : STEPS.indexOf(this.current);
    const handoff = this.handoff ? [{ label: "Build the landing page and checkout", ...this.handoff }] : [];
    return {
      title: this.title,
      steps: [...this.researchSteps(at), ...handoff],
    };
  }

  private researchSteps(at: number): ProgressView["steps"] {
    return STEPS.map((step, index) => {
      const note = this.noteFor(step, index, at);
      const state: StepState =
        this.ended === "done" || index < at ? "done" : index > at ? "pending" : this.ended === "failed" ? "blocked" : "active";
      return { label: LABELS[step], state, ...(note ? { note } : {}) };
    });
  }

  private noteFor(step: Step, index: number, at: number): string | undefined {
    if (this.ended === "failed" && index === at) return this.failure;
    if (step === "research" && index <= at && this.searches + this.pages + this.records > 0) {
      const counts = [plural(this.searches, "search", "searches"), `${plural(this.pages, "page")} read`, `${plural(this.records, "finding")} recorded`].join(", ");
      return this.stage && index === at && this.ended === null ? `${this.stage}: ${counts}` : counts;
    }
    if (step === "decision" && this.ended === "done") return this.verdict;
    return undefined;
  }
}
