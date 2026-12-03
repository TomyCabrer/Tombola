/**
 * TEMP: UI view-models for the copilot screen.
 *
 * These are NOT the shared data contracts. They exist so the frontend can be
 * built before docs/CONTRACTS.md lands, and they only loosely follow the
 * README §5 `IdeaProfile` draft. When the real contracts exist, map them onto
 * these types in the client adapter (see client.ts), or replace these types.
 */

export type Stage = "interview" | "research" | "proposal" | "checkout";

export type StartMode = "chat" | "website";

/**
 * The facts block A collects (README §3 · A): the server's eight profile
 * buckets, in its order, so the empty profile matches the one it sends.
 */
export type ProfileKey =
  | "product"
  | "customer"
  | "business_model"
  | "costs"
  | "market"
  | "acquisition"
  | "goals"
  | "stage";

export const PROFILE_FIELDS: { key: ProfileKey; label: string }[] = [
  { key: "product", label: "Product" },
  { key: "customer", label: "Customer" },
  { key: "business_model", label: "Business model" },
  { key: "costs", label: "Costs" },
  { key: "market", label: "Market" },
  { key: "acquisition", label: "Acquisition" },
  { key: "goals", label: "Goals" },
  { key: "stage", label: "Stage" },
];

export const emptyProfile = (): ProfileField[] => PROFILE_FIELDS.map((f) => ({ ...f, value: null }));

export interface ProfileField {
  key: ProfileKey;
  label: string;
  /** null until the founder has told us. */
  value: string | null;
}

export type MessageRole = "copilot" | "founder" | "system";

export interface Message {
  id: string;
  role: MessageRole;
  text: string;
  /** A copilot message can carry a playback card… */
  playback?: Playback;
  /** …what was read from the founder's website… */
  extraction?: Extraction;
  /** …or the finished steps of a longer piece of work. */
  progress?: Progress;
  /**
   * Quick replies offered with this message (e.g. "Subscription", or the
   * profile fields to pick from during a correction). The UI shows them only
   * while this is the latest message; typing a free answer is always allowed.
   */
  replies?: string[];
}

export type StepState = "done" | "active" | "pending" | "blocked";

export interface ProgressStep {
  label: string;
  state: StepState;
  /** Short status note, e.g. "not connected in this preview". */
  note?: string;
}

/** Live progress of a slow call (website reading, research). */
export interface Progress {
  title: string;
  steps: ProgressStep[];
}

/** Facts pulled from the founder's website before the interview asks anything. */
export interface Extraction {
  /** The page that was read, e.g. "acme.com". */
  source: string;
  found: { label: string; value: string }[];
  /** Profile labels still to ask about. */
  missing: string[];
}

/** "Here's what I understood…" — the founder confirms or corrects it. */
export interface Playback {
  round: number;
  summary: string;
  fields: ProfileField[];
}

export interface ResearchExecutionState {
  status: "running" | "completed" | "failed";
  mode?: "live" | "demo";
  verdict?: string;
  decision?: string;
  coverageMet?: boolean | null;
  competitors?: number;
  competitorsWithPricing?: number | null;
  marketSizeFigures?: number;
  sample?: boolean;
  confidence?: string | null;
  evidenceStages?: string[];
  evidenceStopReason?: string | null;
  openEvidenceClasses?: string[];
  gapCount?: number;
  openQuestionCount?: number;
  error?: string;
}

export interface ResearchSummary {
  status: "ready" | "failed";
  planId?: string;
  queryCount?: number;
  objectiveCount?: number;
  error?: string;
  execution?: ResearchExecutionState;
}

export interface InterviewState {
  /** Server-side intake session. Absent only in the temporary mock. */
  sessionId?: string;
  stage: Stage;
  round: number;
  messages: Message[];
  profile: ProfileField[];
  /** The field the copilot is currently asking about, if any. */
  asking: ProfileKey | null;
  /** The latest playback is waiting for the founder to confirm or correct. */
  awaitingConfirmation: boolean;
  /** The founder confirmed the playback; block A is done. */
  confirmed: boolean;
  /** Server-side research planning/execution state once the profile is confirmed. */
  research?: ResearchSummary;
  /**
   * The founder asked to correct the playback and the copilot is waiting to
   * hear which part. Once a field is picked it is re-asked through `asking`.
   */
  correcting?: boolean;
}
