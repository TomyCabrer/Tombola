/**
 * TEMP: scripted stand-in for the interview backend, so the UI can be built
 * and demoed before the real intake API exists. It follows the README's
 * block A rules (ask only for what's missing, ≤ ~8 questions a round, end with
 * a playback the founder must confirm) but does no reasoning: each answer is
 * stored verbatim against the field being asked about.
 *
 * Corrections: "Correct something" asks which part to change (the fields are
 * offered as quick replies). Picking one re-asks it, and the answer replaces
 * the old value before a new playback round. A free-text correction that
 * names a field ("the customer is actually SMBs") updates that field directly.
 *
 * Slow steps (reading a website, starting research) report progress through
 * the optional listener, the way a streaming backend would.
 *
 * Delete once a real CopilotClient is wired in client.ts.
 */

import type { CopilotClient, ProgressListener } from "./client";
import { PROFILE_FIELDS, emptyProfile } from "./types";
import type {
  InterviewState,
  Message,
  MessageRole,
  ProfileField,
  ProfileKey,
  Progress,
  ProgressStep,
  StartMode,
} from "./types";

const QUESTIONS: Record<ProfileKey, string> = {
  product: "What does it do, for whom, and what problem does it solve?",
  customer:
    "Who is the first customer: consumers, SMBs, enterprise or developers? Where are they, and what do they use today instead?",
  business_model: "How do you expect to make money? Do you have a price in mind?",
  costs: "What does it cost you to serve one customer, or one unit of usage? Think inference, API calls, hosting.",
  market: "How big do you think the market is, and who do you see as competitors?",
  acquisition: "How will you reach your first customers: communities you're already in, a channel, or partners?",
  goals: "What revenue or return are you aiming for, and by when? How are you funded today?",
  stage: "Where are you today: idea, prototype, live with users, or live with revenue?",
};

/** Quick replies offered with each question; the founder can always type instead. */
const REPLIES: Record<ProfileKey, string[]> = {
  product: [],
  customer: ["Not sure yet"],
  business_model: ["Subscription", "Usage-based", "Not sure yet"],
  costs: ["Mostly LLM inference", "I don't know yet"],
  market: ["I haven't looked yet"],
  acquisition: ["Communities I'm already in", "Not sure yet"],
  goals: ["Bootstrapped", "Raising a pre-seed"],
  stage: ["Idea", "Prototype", "Live with users", "Live with revenue"],
};

/** Words that point at a field in a free-text correction. */
const ALIASES: Record<ProfileKey, string[]> = {
  product: ["product", "idea", "what it does"],
  customer: ["customer", "customers", "audience", "user", "users", "buyer", "buyers"],
  business_model: ["business model", "pricing", "price", "revenue model", "monetisation", "monetization"],
  costs: ["cost", "costs", "margin", "margins"],
  market: ["market", "competitor", "competitors", "competition"],
  acquisition: ["acquisition", "distribution", "first customers", "channel", "channels", "go-to-market"],
  goals: ["goal", "goals", "funding", "funded", "target"],
  stage: ["stage"],
};

const FIELD_LABELS = PROFILE_FIELDS.map((f) => f.label);

export const question = (key: ProfileKey): string => QUESTIONS[key];

let seq = 0;
export const msg = (role: MessageRole, text: string, extra?: Partial<Message>): Message => ({
  id: `m${++seq}`,
  role,
  text,
  ...extra,
});

/** A copilot message asking about one field, with its quick replies. */
export const ask = (key: ProfileKey, lead?: string): Message =>
  msg("copilot", lead ? `${lead}\n\n${question(key)}` : question(key), {
    replies: REPLIES[key].length ? REPLIES[key] : undefined,
  });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const think = () => wait(650 + Math.random() * 600);

const looksLikeUrl = (s: string) => /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(s.trim());
const domainOf = (s: string) =>
  s
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .split("/")[0]
    .toLowerCase();
const nameOf = (domain: string) => {
  const base = domain.split(".")[0].replace(/[-_]+/g, " ");
  return base.replace(/\b\w/g, (c) => c.toUpperCase());
};

function nextMissing(profile: ProfileField[]): ProfileKey | null {
  return profile.find((f) => f.value === null)?.key ?? null;
}

/** Which field a correction is about: an exact label, else the first alias it mentions. */
function fieldIn(text: string): { key: ProfileKey; exact: boolean } | null {
  const t = text.trim().toLowerCase().replace(/[.!?]+$/, "");
  const exact = PROFILE_FIELDS.find((f) => f.label.toLowerCase() === t);
  if (exact) return { key: exact.key, exact: true };
  let best: { key: ProfileKey; at: number } | null = null;
  for (const f of PROFILE_FIELDS) {
    for (const a of ALIASES[f.key]) {
      const at = t.search(new RegExp(`\\b${a}\\b`));
      if (at >= 0 && (!best || at < best.at)) best = { key: f.key, at };
    }
  }
  return best && { key: best.key, exact: false };
}

function withPlaybackOrQuestion(state: InterviewState, lead?: string): InterviewState {
  const asking = nextMissing(state.profile);
  if (asking) {
    return { ...state, asking, correcting: false, messages: [...state.messages, ask(asking, lead)] };
  }
  const playback = {
    round: state.round,
    summary: "Confirm it and I'll start researching the market, or correct anything that's off.",
    fields: state.profile,
  };
  return {
    ...state,
    asking: null,
    correcting: false,
    awaitingConfirmation: true,
    messages: [
      ...state.messages,
      msg("copilot", lead ? `${lead} Here's what I understand now.` : "Here's what I understood.", { playback }),
    ],
  };
}

/**
 * The founder is correcting the playback: either naming the part to change,
 * or saying what changed in one go.
 */
function correct(state: InterviewState, text: string): InterviewState {
  // the first message after an open playback starts a new round
  const s: InterviewState = state.awaitingConfirmation
    ? { ...state, round: state.round + 1, awaitingConfirmation: false }
    : state;
  const hit = fieldIn(text);
  if (!hit) {
    return {
      ...s,
      correcting: true,
      asking: null,
      messages: [
        ...s.messages,
        msg("copilot", "I couldn't tell which part that changes. Pick one and I'll ask about it again.", {
          replies: FIELD_LABELS,
        }),
      ],
    };
  }
  const field = s.profile.find((f) => f.key === hit.key)!;
  if (hit.exact) {
    const lead = field.value ? `Sure. Right now I have: “${field.value}”` : "Sure.";
    return { ...s, correcting: false, asking: hit.key, messages: [...s.messages, ask(hit.key, lead)] };
  }
  const value = text.trim().replace(/^correction:\s*/i, "");
  return withPlaybackOrQuestion(
    { ...s, profile: s.profile.map((f) => (f.key === hit.key ? { ...f, value } : f)) },
    `Updated ${field.label.toLowerCase()}.`,
  );
}

/** Walk a list of step labels, reporting each as active then done. */
async function runSteps(title: string, labels: string[], onProgress: ProgressListener | undefined, ms: number[]) {
  const steps: ProgressStep[] = labels.map((label) => ({ label, state: "pending" }));
  for (let i = 0; i < steps.length; i++) {
    steps[i] = { ...steps[i], state: "active" };
    onProgress?.({ title, steps: [...steps] });
    await wait(ms[i] ?? 700);
    steps[i] = { ...steps[i], state: "done" };
  }
  return steps;
}

export const mockClient: CopilotClient = {
  async start(_mode: StartMode) {
    await wait(150);
    return {
      stage: "interview",
      round: 1,
      messages: [],
      profile: emptyProfile(),
      asking: "product",
      awaitingConfirmation: false,
      confirmed: false,
      correcting: false,
    };
  },

  async send(state, text, onProgress) {
    const founder = msg("founder", text);
    let next: InterviewState = { ...state, messages: [...state.messages, founder] };
    const firstMessage = !state.messages.some((m) => m.role === "founder");

    // A website first: the real flow reads it (Keenable) before asking anything.
    if (firstMessage && looksLikeUrl(text)) {
      const domain = domainOf(text);
      const steps = await runSteps(
        `Reading ${domain}`,
        [`Fetching ${domain}`, "Reading the pages", "Pulling out product, customers and pricing"],
        onProgress,
        [700, 1100, 1000],
      );
      const progress: Progress = { title: `Read ${domain}`, steps };
      const extraction = {
        source: domain,
        found: [
          { label: "Name", value: nameOf(domain) },
          { label: "Website", value: domain },
        ],
        missing: next.profile.filter((f) => f.value === null).map((f) => f.label),
      };
      next = {
        ...next,
        messages: [
          ...next.messages,
          msg("copilot", "", { progress }),
          msg(
            "copilot",
            `Here's what I could take from ${domain}. The site reader isn't connected in this preview, so the rest comes from you.`,
            { extraction },
          ),
        ],
      };
      return withPlaybackOrQuestion(next);
    }

    await think();
    if (state.awaitingConfirmation || state.correcting) return correct(next, text);
    if (state.asking) {
      next = {
        ...next,
        profile: next.profile.map((f) => (f.key === state.asking ? { ...f, value: text.trim() } : f)),
      };
    }
    return withPlaybackOrQuestion(next);
  },

  async confirm(state, onProgress) {
    const steps = await runSteps("Locking in your profile", ["Saving the confirmed profile", "Starting market research"], onProgress, [600, 1200]);
    const progress: Progress = {
      title: "Next: market research",
      steps: [
        { ...steps[0], label: "Profile confirmed" },
        { label: "Research competitors, their prices and the market size", state: "blocked", note: "not connected in this preview" },
        { label: "Propose pricing for your review", state: "pending" },
        { label: "Set up checkout", state: "pending" },
      ],
    };
    return {
      ...state,
      confirmed: true,
      awaitingConfirmation: false,
      correcting: false,
      stage: "research",
      messages: [
        ...state.messages,
        msg("founder", "Confirmed."),
        msg(
          "copilot",
          "Thanks, that's locked in. Next I research the market: competitors, their prices and the market size, with a source for every figure.",
          { progress },
        ),
      ],
    };
  },

  async requestCorrection(state) {
    await wait(200);
    return {
      ...state,
      round: state.round + 1,
      awaitingConfirmation: false,
      correcting: true,
      asking: null,
      messages: [
        ...state.messages,
        msg("founder", "Let me correct something."),
        msg("copilot", "Which part should I change? Pick one, or just tell me what's different.", {
          replies: FIELD_LABELS,
        }),
      ],
    };
  },
};
