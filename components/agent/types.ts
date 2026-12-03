/**
 * The project agent: a small, persistent "project brain" that remembers the
 * confirmed idea profile, the research, metrics, watches and reminders.
 *
 * These are UI view-models plus the seam a real backend implements
 * (`AgentClient`). Only the TEMP mock (mockAgent.ts) implements it today.
 */

/** What the panel needs before anyone asks anything. */
export interface AgentSnapshot {
  /** The idea the agent works for. */
  subject: string;
  /** Header status when idle, e.g. "Watching this idea". */
  status: string;
  /** Two or three starter questions, shown under the composer. */
  suggestions: string[];
}

export interface AgentReply {
  text: string;
  /** Optional numbered points under the text. */
  points?: string[];
  /** Which parts of the project memory the answer drew on, by label. */
  used?: string[];
  /** Prompts offered after the answer. */
  followUps?: string[];
}

export interface AgentMessage {
  id: string;
  role: "founder" | "agent";
  text: string;
  /** Agent messages carry the full reply. */
  reply?: AgentReply;
}

/** What the page knows about the project. Optional: without it the agent shows a demo project. */
export interface AgentContext {
  subject?: string;
  profile?: { key: string; label: string; value: string | null }[];
}

/**
 * The seam between the agent UI and whatever answers. Integration: implement
 * this against the real agent API and return it from `getAgentClient()` in
 * client.ts. Nothing else in components/agent needs to change.
 */
export interface AgentClient {
  /** Status and starter questions for the project in context. */
  snapshot(context?: AgentContext): Promise<AgentSnapshot>;
  /** Answers one question, given the thread so far (including the question). */
  ask(question: string, history: AgentMessage[], context?: AgentContext): Promise<AgentReply>;
}
