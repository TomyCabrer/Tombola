/**
 * TEMP: scripted stand-in for the project agent, so the launcher and panel
 * can be built and demoed before an agent backend exists. It does no
 * reasoning: it matches the question to one of a few intents and fills
 * templates from the confirmed profile it is given (or a demo project).
 * It never invents market figures, and it says plainly that deep search
 * (Keenable) is not connected: nothing is searched from here.
 *
 * Delete once a real AgentClient is returned from client.ts.
 */

import type { AgentClient, AgentContext, AgentReply, AgentSnapshot } from "./types";

export const STARTERS = ["What's on my watchlist?", "Remind me what changed", "Deep search with Keenable"];

/** The demo project shown when the page has no profile of its own (e.g. the intro page). */
const DEMO: Required<AgentContext> = {
  subject: "Invoice chasing for freelance designers",
  profile: [
    { key: "product", label: "Product", value: "A tool that chases unpaid invoices for freelance designers with polite, escalating reminders." },
    { key: "customer", label: "Customer", value: "Freelance designers in the UK and EU, billing 5 to 30 clients a year." },
    { key: "business_model", label: "Business model", value: "Subscription, around £9 a month." },
    { key: "costs", label: "Costs", value: "Email sending and a small LLM call per reminder, under 20p per customer a month." },
    { key: "market", label: "Market", value: "A few dunning tools and the reminders built into accounting software." },
    { key: "goals", label: "Goals", value: "£10k MRR within 12 months, bootstrapped." },
    { key: "stage", label: "Stage", value: "Prototype" },
  ],
};

const PLANNED_QUERIES = 9;

/** What the agent keeps an eye on between sessions (mock). */
const WATCHES = [
  "Competitor pricing pages: weekly, starting once research has run.",
  "Reminder on Friday: talk to 5 target customers.",
  "Follow-up: re-run research if the profile changes.",
];

const QUERY_PLAN = [
  "3 × who already sells this, and at what price",
  "3 × how big the market is, counted bottom-up",
  "2 × what customers use today instead",
  "1 × who already offers your difference",
];

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function resolve(context?: AgentContext) {
  const demo = !context?.profile?.length;
  const src = demo ? DEMO : context!;
  const facts = (src.profile ?? []).filter((f) => f.value);
  const field = (key: string) => facts.find((f) => f.key === key)?.value ?? null;
  return { demo, subject: src.subject ?? DEMO.subject, facts, field };
}

/** Trim a profile answer for quoting inside a sentence. */
function quote(value: string | null, fallback: string): string {
  if (!value) return fallback;
  const v = value.trim().replace(/[.\s]+$/, "");
  return `“${v.length > 70 ? `${v.slice(0, 68).replace(/[\s,;:]+\S*$/, "")}…` : v}”`;
}

type Intent = "summary" | "deep" | "watchlist" | "validate" | "research" | "changes" | "pricing" | "other";

function intentOf(q: string): Intent {
  const t = q.toLowerCase();
  if (/summar|overview|recap|what is (my|this)/.test(t)) return "summary";
  if (/deep|keenable|\bsearch\b/.test(t)) return "deep";
  if (/watch|monitor|alert|track|reminders/.test(t)) return "watchlist";
  if (/pric|charge|monetis|monetiz|£|\$/.test(t)) return "pricing";
  if (/compet|research|market|rival|alternativ/.test(t)) return "research";
  if (/chang|remind|history|since|update/.test(t)) return "changes";
  if (/validat|next|test|risk|assum/.test(t)) return "validate";
  return "other";
}

function answer(intent: Intent, context?: AgentContext): AgentReply {
  const { demo, subject, facts, field } = resolve(context);
  const own = demo ? "the demo project" : "your project";

  switch (intent) {
    case "summary":
      return {
        text: `${subject}, as confirmed in the idea profile:`,
        points: facts.filter((f) => ["product", "customer", "business_model", "stage"].includes(f.key)).map((f) => `${f.label}: ${f.value}`),
        used: ["Idea profile"],
        followUps: ["What's on my watchlist?", "Deep search with Keenable"],
      };
    case "watchlist":
      return {
        text: `I'm watching ${WATCHES.length} things for ${own}:`,
        points: WATCHES,
        used: ["Watches"],
        followUps: ["Remind me what changed", "Deep search with Keenable"],
      };
    case "deep":
      return {
        text: `Deep search runs on Keenable, which isn't connected in this preview, so nothing has been searched yet. When it is, I'll run these ${PLANNED_QUERIES} queries and cite a source for every figure:`,
        points: QUERY_PLAN,
        used: ["Research plan"],
        followUps: ["What's on my watchlist?", "Help me think through pricing"],
      };
    case "validate":
      return {
        text: `Three things I'd test next for ${own}, riskiest first:`,
        points: [
          `Willingness to pay at ${quote(field("business_model"), "your price")}: ask five target customers to pre-commit, not just say yes.`,
          `Why ${quote(field("customer"), "your first customers")} would switch from what they use today, and what would make them.`,
          `Whether the cost to serve, ${quote(field("costs"), "your estimate")}, still holds at ten times the usage.`,
        ],
        used: ["Idea profile", "Research plan"],
        followUps: ["Deep search with Keenable", "Remind me what changed"],
      };
    case "research":
      return {
        text: `Research hasn't run yet. ${PLANNED_QUERIES} queries are planned, grouped like this:`,
        points: QUERY_PLAN,
        used: ["Research plan"],
        followUps: ["Deep search with Keenable", "What's on my watchlist?"],
      };
    case "changes":
      return {
        text: "Since the profile was confirmed:",
        points: [
          `Idea profile locked with ${facts.length} of 7 facts.`,
          `Research plan drafted: ${PLANNED_QUERIES} queries, not run yet.`,
          "Market report and pricing not started.",
          "Nothing has moved in the market yet: monitoring starts once research runs.",
        ],
        used: ["Idea profile", "Research plan", "Watches"],
        followUps: ["What's on my watchlist?", "Deep search with Keenable"],
      };
    case "pricing":
      return {
        text: "Pricing isn't started. Before research lands, this is how I'd frame it:",
        points: [
          `Start from what you said: ${quote(field("business_model"), "no price yet")}.`,
          `Floor: your cost to serve, ${quote(field("costs"), "still unknown")}.`,
          "Anchor: what customers spend today on the alternative. Research will fill this in with sources.",
          "Test two price points with real customers before picking one.",
        ],
        used: ["Idea profile"],
        followUps: ["Deep search with Keenable", "What's on my watchlist?"],
      };
    default:
      return {
        text: "I can't answer that one yet. Right now I can go through your watchlist, what changed since you confirmed the profile, or the deep search plan.",
        followUps: STARTERS,
      };
  }
}

export const mockAgent: AgentClient = {
  async snapshot(context): Promise<AgentSnapshot> {
    const { subject } = resolve(context);
    return { subject, status: "Watching this idea", suggestions: STARTERS };
  },

  async ask(question, _history, context) {
    await wait(900 + Math.random() * 700);
    return answer(intentOf(question), context);
  },
};
