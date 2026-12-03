/**
 * The seam between the copilot UI and whatever runs the interview.
 *
 * The UI only talks to a `CopilotClient`. This integration returns the real
 * intake API client. The scripted mock remains only as a reference/test fallback.
 */

import { liveClient } from "./liveClient";
import { exampleSessions, type ExampleSession } from "./mockSessions";
import type { InterviewState, Progress, StartMode } from "./types";

/** Called as a slow call moves through its steps; the UI shows a live progress card. */
export type ProgressListener = (progress: Progress) => void;

export interface CopilotClient {
  /** Opens a session. Messages may be empty: the UI shows its own prompt until the founder writes. */
  start(mode: StartMode): Promise<InterviewState>;
  /** Sends one founder message; resolves with the copilot's reply applied. */
  send(state: InterviewState, text: string, onProgress?: ProgressListener): Promise<InterviewState>;
  /** Founder accepts the playback ("Here's what I understood…"). */
  confirm(state: InterviewState, onProgress?: ProgressListener): Promise<InterviewState>;
  /** Founder wants to correct the playback; the interview resumes. */
  requestCorrection(state: InterviewState): Promise<InterviewState>;
  /** Polls server-side background work such as market research without sending a founder message. */
  refresh?(state: InterviewState): Promise<InterviewState>;
  /** Downloads the authoritative confirmed idea-profile/v1 JSON for research handoff. */
  exportProfile?(state: InterviewState): Promise<unknown>;
}

export function getCopilotClient(): CopilotClient {
  return liveClient;
}

/**
 * TEMP: example sessions shown in the sidebar under "Examples". Return [] (or
 * the founder's real sessions) once a backend exists.
 */
export function getExampleSessions(): ExampleSession[] {
  return exampleSessions();
}
