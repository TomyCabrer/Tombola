import type { CopilotClient, ProgressListener } from "./client";
import type { InterviewState, StartMode } from "./types";

async function postCopilot<T>(payload: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/copilot", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!response.ok) {
    throw new Error(data?.error?.message ?? `Copilot request failed with HTTP ${response.status}`);
  }
  return data as T;
}

const looksLikeUrl = (value: string) => /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(value.trim());
const domainOf = (value: string) =>
  value.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0].toLowerCase();

function reportWebsiteProgress(state: InterviewState, text: string, onProgress?: ProgressListener): void {
  const firstMessage = !state.messages.some((message) => message.role === "founder");
  if (!firstMessage || !looksLikeUrl(text)) return;
  const domain = domainOf(text);
  onProgress?.({
    title: `Reading ${domain}`,
    steps: [
      { label: `Fetching ${domain}`, state: "active" },
      { label: "Reading the public pages", state: "pending" },
      { label: "Pulling out product, customers and pricing", state: "pending" },
    ],
  });
}

export const liveClient: CopilotClient = {
  start(mode: StartMode) {
    return postCopilot<InterviewState>({ action: "start", mode });
  },
  send(state: InterviewState, text: string, onProgress?: ProgressListener) {
    reportWebsiteProgress(state, text, onProgress);
    return postCopilot<InterviewState>({ action: "message", sessionId: state.sessionId, text });
  },
  confirm(state: InterviewState, onProgress?: ProgressListener) {
    onProgress?.({
      title: "Locking in your profile",
      steps: [
        { label: "Saving the confirmed profile", state: "active" },
        { label: "Starting market research", state: "pending" },
      ],
    });
    return postCopilot<InterviewState>({ action: "confirm", sessionId: state.sessionId });
  },
  requestCorrection(state: InterviewState) {
    return postCopilot<InterviewState>({ action: "correct", sessionId: state.sessionId });
  },
  refresh(state: InterviewState) {
    return postCopilot<InterviewState>({ action: "refresh", sessionId: state.sessionId });
  },
  exportProfile(state: InterviewState) {
    return postCopilot<unknown>({ action: "export", sessionId: state.sessionId });
  },
};
