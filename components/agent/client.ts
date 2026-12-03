import { mockAgent } from "./mockAgent";
import { operateAgent } from "./operateAgent";
import type { AgentClient } from "./types";

/**
 * Use Operate when its local backend/proxy is reachable. The scripted mock
 * remains the offline fallback so the launcher still works before the backend
 * is started, but real Operate/operator errors are surfaced rather than hidden.
 */
function unavailable(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 404 || status === 503 || error instanceof TypeError;
}

function withMockFallback(real: AgentClient): AgentClient {
  return {
    async snapshot(context) {
      try {
        return await real.snapshot(context);
      } catch (error) {
        if (!unavailable(error)) throw error;
        return mockAgent.snapshot(context);
      }
    },
    async ask(question, history, context) {
      try {
        return await real.ask(question, history, context);
      } catch (error) {
        if (!unavailable(error)) throw error;
        return mockAgent.ask(question, history, context);
      }
    },
  };
}

export function getAgentClient(): AgentClient {
  return withMockFallback(operateAgent);
}
