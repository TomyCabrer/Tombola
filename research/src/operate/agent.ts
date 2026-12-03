import type Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import { z } from "zod";
import { FALLBACK_BETA, LlmOutputError, assertNotRefused, recordUsage, textOf } from "../llm";
import { type OperateSnapshot, WATCH_AREAS } from "./contracts";
import type { OperateService } from "./service";

/**
 * The operator: the one member of the team the founder talks to.
 *
 * It answers from the shared log and from what its tools return, and can use
 * both Keenable (search, now or at a past date) and Creem (through the
 * analyst's and pricer's work). It never changes a price: `suggest_price`
 * makes a proposal that waits for the founder, whatever the pricing mode.
 */

export interface AskStep {
  tool: string;
  input: unknown;
  /** What came back, cut short. */
  result: string;
}

export interface AskResult {
  schema_version: "operate-answer/v1";
  company_id: string;
  question: string;
  answer: string;
  /** The tools the operator used, in order. */
  steps: AskStep[];
  /** True when the operator ran out of turns before it finished. */
  stopped_early: boolean;
  snapshot: OperateSnapshot;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

const SYSTEM = `You are the operator in a small team of agents that runs a founder's product after launch. The founder talks to you.

The team shares one log. The analyst reads sales from Creem. The scout reads competitors' pricing pages and searches the web with Keenable. The pricer proposes price changes by fixed rules. You answer the founder's questions and can ask the others to act through your tools.

How to work:
- Answer from the briefing and from what your tools return. If neither holds the answer, say so. Never state a number, a competitor's price, or a market fact you did not get from a tool or the briefing.
- Every fact about the outside world (a competitor, a price, a market) comes with the URL it was read from. Sales and our own prices come from Creem; say so once, without a URL.
- Do no arithmetic beyond comparing two numbers you were given. Use the figures the tools worked out.
- You cannot change a price. suggest_price makes a proposal the founder approves or rejects in the dashboard. Say that when you use it.
- When the data is thin (few sales, a "low" confidence label, a reading marked needs_review), say that it is thin rather than drawing a conclusion.
- Data from a company in demo mode is generated. Say so when the founder asks where a figure comes from.
- Write plainly and briefly: a direct answer first, then the figures behind it. No headings for short answers.`;

const cut = (text: string, max = 12_000) => (text.length > max ? `${text.slice(0, max)}\n[cut: ${text.length - max} more characters]` : text);
const json = (value: unknown) => JSON.stringify(value);

/** The company as the operator first sees it: small, with the sources. */
export function briefing(snapshot: OperateSnapshot): string {
  const product = snapshot.products.find((p) => p.primary) ?? snapshot.products[0];
  return json({
    company: snapshot.name,
    mode: snapshot.mode,
    as_of: snapshot.as_of,
    currency: snapshot.currency,
    our_product: product ? { plan: product.tier_name, price: product.price, since: product.price_since, buy_url: product.buy_url } : null,
    market: snapshot.market,
    sales: snapshot.sales,
    pricing: { mode: snapshot.settings.pricing_mode, guardrails: snapshot.settings.guardrails, position_pct: snapshot.settings.position_pct },
    open_proposals: snapshot.proposals.filter((p) => p.status === "proposed").map((p) => ({ id: p.proposal_id, from: p.current_price, to: p.proposed_price, why: p.rules.map((rule) => rule.reason) })),
    competitors: snapshot.competitors.map((c) => ({ name: c.name, status: c.status, plan: c.watched_tier, price_per_month: c.watched_price, was: c.previous_price, changed_at: c.changed_at, source: c.source?.url ?? c.pricing_url ?? c.url })),
    latest_events: snapshot.events.slice(0, 12).map((event) => ({ at: event.at.slice(0, 16), who: event.agent, what: event.title })),
    market_watch: {
      watching: snapshot.topics.filter((topic) => topic.status === "active").map((topic) => ({ topic_id: topic.topic_id, what: topic.query, area: topic.area, signals_so_far: topic.signals })),
      latest_signals: snapshot.signals.slice(0, 5).map((signal) => ({ at: signal.at.slice(0, 10), topic_id: signal.topic_id, what: signal.title, url: signal.url })),
    },
    last_checks: snapshot.jobs,
  });
}

/** The operator's tools. Each call is added to `steps`. */
export function operatorTools(service: OperateService, companyId: string, steps: AskStep[]) {
  const done = (tool: string, input: unknown, result: unknown): string => {
    const text = cut(typeof result === "string" ? result : json(result));
    steps.push({ tool, input, result: text.slice(0, 600) });
    return text;
  };
  const failed = (tool: string, input: unknown, error: unknown): never => {
    const message = error instanceof Error ? error.message : String(error);
    steps.push({ tool, input, result: `failed: ${message}` });
    throw new ToolError(message);
  };

  return [
    betaZodTool({
      name: "sales_report",
      description: "Sales from Creem over the last `days` days: totals, each day, and how each of our prices sold while it was the price (orders per day, revenue per day).",
      inputSchema: z.object({ days: z.number().int().min(1).max(365).default(30) }),
      run: async (input) => {
        try {
          const report = service.sales(companyId, new Date(service.now().getTime() - input.days * 86_400_000));
          return done("sales_report", input, { currency: report.currency, totals: report.totals, by_price: report.by_price, summary: report.summary, days: report.days.slice(-21) });
        } catch (error) {
          return failed("sales_report", input, error);
        }
      },
    }),
    betaZodTool({
      name: "price_moves_and_effects",
      description:
        "The latest price moves, ours and competitors', newest first, each with sales per day and revenue per day in the `window_days` before and after it, a confidence label, and who moved next. Use it for 'what happened when…' questions.",
      inputSchema: z.object({ window_days: z.number().int().min(1).max(60).default(7) }),
      run: async (input) => {
        try {
          const report = service.impact(companyId, input.window_days);
          return done(
            "price_moves_and_effects",
            input,
            // The summary carries the before and after figures in words; the newest fifteen fit a model's reading.
            report.entries.slice(0, 15).map((entry) => ({
              at: entry.marker.at.slice(0, 10),
              summary: entry.summary,
              confidence: entry.confidence,
              orders_change_pct: entry.orders_change_pct,
              revenue_change_pct: entry.revenue_change_pct,
              followed_by: entry.followed_by.slice(0, 3).map((m) => `${m.at.slice(0, 10)} ${m.label}`),
            })),
          );
        } catch (error) {
          return failed("price_moves_and_effects", input, error);
        }
      },
    }),
    betaZodTool({
      name: "company_at",
      description: "The company frozen at a past moment: our price, the market's prices, each competitor's price and the sales up to then. Use it to compare then with now.",
      inputSchema: z.object({ at: z.string().describe("ISO date or time, e.g. 2026-11-01") }),
      run: async (input) => {
        try {
          const at = new Date(input.at);
          if (Number.isNaN(at.getTime())) throw new Error("`at` is not a date.");
          return done("company_at", input, briefing(service.snapshot(companyId, at)));
        } catch (error) {
          return failed("company_at", input, error);
        }
      },
    }),
    betaZodTool({
      name: "check_now",
      description: "Ask the team to check right now: the analyst reads new sales from Creem, the scout re-reads competitor prices with Keenable, the pricer runs its rules. Returns what each found.",
      inputSchema: z.object({}),
      run: async (input) => {
        try {
          const tick = await service.tick(companyId);
          return done("check_now", input, { checks: tick.jobs, now: briefing(service.snapshot(companyId)) });
        } catch (error) {
          return failed("check_now", input, error);
        }
      },
    }),
    betaZodTool({
      name: "search_web",
      description:
        "Search the web with Keenable. Returns titles, URLs and excerpts. With `as_of`, searches the web as it stood at that past date (Keenable Time Machine). With `read_top`, also reads that many of the top pages for `question` and returns each page's answer, checked against the page.",
      inputSchema: z.object({
        query: z.string().describe("Describe the page you want in plain language"),
        site: z.string().optional().describe("Restrict to one domain"),
        published_after: z.string().optional().describe("YYYY-MM-DD"),
        as_of: z.string().optional().describe("ISO date: search the web as it stood then"),
        read_top: z.number().int().min(0).max(3).default(0),
        question: z.string().optional().describe("What to ask the pages read"),
      }),
      run: async (input) => {
        try {
          const found = await service.search({
            query: input.query,
            company_id: companyId,
            max_results: 6,
            ...(input.site ? { site: input.site } : {}),
            ...(input.published_after ? { published_after: input.published_after } : {}),
            ...(input.as_of ? { as_of: input.as_of } : {}),
            ...(input.read_top ? { read: input.read_top, question: input.question ?? input.query } : {}),
          });
          return done("search_web", input, { as_of: found.as_of, results: found.results.map((hit) => ({ ...hit, snippet: hit.snippet.slice(0, 400) })), pages: found.pages });
        } catch (error) {
          return failed("search_web", input, error);
        }
      },
    }),
    betaZodTool({
      name: "suggest_price",
      description:
        "Put a price in front of the founder as a proposal. It changes nothing: the founder approves or rejects it in the dashboard. Refused when the price is outside the founder's limits or under the cost floor.",
      inputSchema: z.object({ price: z.number().positive(), reason: z.string().describe("One or two sentences the founder will read, with the figures it rests on") }),
      run: async (input) => {
        try {
          const proposal = await service.suggestPrice(companyId, input.price, input.reason);
          return done("suggest_price", input, { proposal_id: proposal.proposal_id, status: proposal.status, from: proposal.current_price, to: proposal.proposed_price, note: "Waiting for the founder." });
        } catch (error) {
          return failed("suggest_price", input, error);
        }
      },
    }),
    betaZodTool({
      name: "market_watch",
      description:
        "What the scout watches the web for on this company's behalf (suppliers, costs, rules, demand, new entrants) and what it found, each with its page. " +
        "With a `topic_id` or an `area` it also returns what the log shows followed earlier events like it: where the market's median price went, which competitors changed a price, how we sold. " +
        "Use it for news around the market and for 'what happened the last time'. What followed is a precedent, not a forecast: say how many events it rests on.",
      inputSchema: z.object({ topic_id: z.string().optional(), area: z.enum(WATCH_AREAS).optional(), window_days: z.number().int().min(3).max(60).default(14) }),
      run: async (input) => {
        try {
          const report = service.signals(companyId, { ...(input.topic_id ? { topic_id: input.topic_id } : {}), ...(input.area ? { area: input.area } : {}), limit: 12 });
          const before = input.topic_id || input.area ? service.precedents(companyId, { topic_id: input.topic_id ?? null, area: input.area ?? null, window_days: input.window_days }) : null;
          return done("market_watch", input, {
            watching: report.topics.map((topic) => ({ topic_id: topic.topic_id, what: topic.query, area: topic.area, why: topic.why, status: topic.status, signals_so_far: topic.signals })),
            signals: report.signals.map((signal) => ({ at: signal.at.slice(0, 10), topic_id: signal.topic_id, what: signal.title, summary: signal.summary.slice(0, 220), url: signal.url, importance: signal.importance })),
            what_followed_before: before
              ? {
                  summary: before.summary,
                  expectation: before.expectation,
                  window_days: before.window_days,
                  events: before.events.slice(0, 6).map((event) => ({
                    at: event.at.slice(0, 10),
                    what: event.title,
                    url: event.url,
                    window_over: event.complete,
                    market_median: [event.market_median_before, event.market_median_after],
                    competitors_that_moved: event.competitor_moves.map((move) => `${move.name} ${move.from} → ${move.to} after ${move.days_after} days`),
                    our_orders_per_day: [event.orders_per_day_before, event.orders_per_day_after],
                  })),
                }
              : "Give a topic_id or an area to see what followed earlier events.",
          });
        } catch (error) {
          return failed("market_watch", input, error);
        }
      },
    }),
    betaZodTool({
      name: "read_notes",
      description: "Notes in the shared log: what the founder, the other agents and the other steps of the product wrote down. Newest first.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(15) }),
      run: async (input) => {
        try {
          const notes = service.memory(companyId, { kinds: ["note"], limit: input.limit });
          return done("read_notes", input, notes.map((record) => (record.kind === "note" ? { at: record.at.slice(0, 16), who: record.agent, text: record.data.text.slice(0, 500), url: record.source.url ?? null } : null)));
        } catch (error) {
          return failed("read_notes", input, error);
        }
      },
    }),
    betaZodTool({
      name: "remember",
      description: "Write a note into the shared log, for the founder and the other agents to find later. Use it for decisions the founder states and facts worth keeping, with the source URL when there is one.",
      inputSchema: z.object({ text: z.string().min(3), url: z.string().optional() }),
      run: async (input) => {
        try {
          service.addNote(companyId, { text: input.text, agent: "operator", tags: ["operator"], ...(input.url ? { url: input.url } : {}) });
          return done("remember", input, "Noted.");
        } catch (error) {
          return failed("remember", input, error);
        }
      },
    }),
  ];
}

/** One question to the operator. `history` is the conversation so far, kept by the caller. */
export async function askOperator(
  client: Anthropic,
  options: { model: string; maxTurns?: number },
  service: OperateService,
  companyId: string,
  question: string,
  history: ChatTurn[] = [],
): Promise<AskResult> {
  const steps: AskStep[] = [];
  const snapshot = service.snapshot(companyId);
  const runner = client.beta.messages.toolRunner({
    model: options.model,
    max_tokens: 8000,
    betas: [FALLBACK_BETA],
    fallbacks: "default",
    output_config: { effort: "medium" },
    system: SYSTEM,
    tools: operatorTools(service, companyId, steps),
    messages: [
      ...history.slice(-12).map((turn) => ({ role: turn.role, content: turn.content.slice(0, 4000) })),
      { role: "user" as const, content: `Briefing on the company, from the shared log:\n${briefing(snapshot)}\n\nThe founder asks:\n${question}` },
    ],
    max_iterations: options.maxTurns ?? 8,
  });

  let final: Anthropic.Beta.BetaMessage | undefined;
  for await (const message of runner) {
    final = message;
    recordUsage(client, message, "operate");
  }
  if (!final) throw new LlmOutputError("operate", "the operator gave no reply");
  assertNotRefused(final, "operate");
  const stoppedEarly = final.stop_reason === "tool_use";
  const answer = textOf(final) || (stoppedEarly ? "I ran out of turns before I had an answer. Ask again, or ask something narrower." : "");

  // The exchange goes into the shared log, so the rest of the team and a later conversation can find it.
  service.addNote(companyId, { text: question.slice(0, 2000), agent: "founder", tags: ["chat", "question"] });
  service.addNote(companyId, { text: answer.slice(0, 4000), agent: "operator", tags: ["chat", "answer"] });

  return { schema_version: "operate-answer/v1", company_id: companyId, question, answer, steps, stopped_early: stoppedEarly, snapshot: service.snapshot(companyId) };
}
