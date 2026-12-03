import type { AgentClient, AgentContext, AgentMessage, AgentReply, AgentSnapshot } from "./types";

const API = "/api/operate";
const SUGGESTIONS = ["How are sales doing?", "What changed this week?", "Should we change the price?"];

type CompanyRow = { company_id: string; name: string; mode?: string };
type OperateCompanySnapshot = {
  name?: string;
  mode?: "demo" | "live";
  sales?: { mrr?: number };
  currency?: string;
};
type OperateAnswer = {
  answer?: string;
  stopped_early?: boolean;
  steps?: { tool?: string }[];
};

let cachedCompany: { at: number; company: CompanyRow } | null = null;

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    cache: "no-store",
    ...init,
    ...(init?.body ? { headers: { "content-type": "application/json" } } : {}),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.error?.message ?? `Operate answered HTTP ${response.status}`;
    const error = new Error(message) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return body as T;
}

function historyForOperate(history: AgentMessage[]) {
  return history.slice(-12).map((message) => ({
    role: message.role === "founder" ? "user" : "assistant",
    content: message.text,
  }));
}

function chooseCompany(companies: CompanyRow[], context?: AgentContext): CompanyRow | null {
  if (companies.length === 0) return null;
  const subject = context?.subject?.trim().toLowerCase();
  if (!subject) return companies[0];
  return companies.find((company) => company.name.trim().toLowerCase() === subject) ?? companies[0];
}

async function companyFor(context?: AgentContext): Promise<CompanyRow> {
  if (cachedCompany && Date.now() - cachedCompany.at < 15_000) return cachedCompany.company;
  const { companies } = await json<{ companies?: CompanyRow[] }>("/companies");
  const company = chooseCompany(companies ?? [], context);
  if (!company) throw new Error("Operate has no companies yet");
  cachedCompany = { at: Date.now(), company };
  return company;
}

function resetCachedCompany() {
  cachedCompany = null;
}

function pointsFromAnswer(answer: OperateAnswer): string[] | undefined {
  if (!answer.stopped_early) return undefined;
  return ["The operator ran out of reasoning turns before finishing, so treat this as a partial answer."];
}

function usedFromAnswer(answer: OperateAnswer): string[] | undefined {
  const used = [...new Set((answer.steps ?? []).map((step) => step.tool).filter((tool): tool is string => Boolean(tool)))];
  return used.length > 0 ? used : undefined;
}

function humanOperateError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/usage limits|specified API usage/i.test(message)) {
    return new Error("Operate is connected, but the Anthropic usage limit is currently reached.");
  }
  return error instanceof Error ? error : new Error(message);
}

/** The real Operate-backed client. It deliberately contains no visual concerns. */
export const operateAgent: AgentClient = {
  async snapshot(context): Promise<AgentSnapshot> {
    const company = await companyFor(context);
    const snapshot = await json<OperateCompanySnapshot>(`/companies/${encodeURIComponent(company.company_id)}`);
    return {
      subject: snapshot.name ?? company.name,
      status: snapshot.mode === "demo" ? "Operating the demo company" : "Operating this company",
      suggestions: SUGGESTIONS,
    };
  },

  async ask(question, history, context): Promise<AgentReply> {
    try {
      const company = await companyFor(context);
      const answer = await json<OperateAnswer>(`/companies/${encodeURIComponent(company.company_id)}/ask`, {
        method: "POST",
        body: JSON.stringify({ question, history: historyForOperate(history) }),
      });
      if (!answer.answer?.trim()) throw new Error("Operate returned an empty answer");
      return {
        text: answer.answer,
        ...(pointsFromAnswer(answer) ? { points: pointsFromAnswer(answer) } : {}),
        ...(usedFromAnswer(answer) ? { used: usedFromAnswer(answer) } : {}),
        followUps: SUGGESTIONS,
      };
    } catch (error) {
      if ((error as { status?: number }).status === 404) resetCachedCompany();
      throw humanOperateError(error);
    }
  },
};
