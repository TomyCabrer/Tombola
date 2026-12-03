import type { Dimension, EvidenceClass, Grade } from "./contracts";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/**
 * The research runs in stages, each with its own share of the budget and its own turns.
 * - scout: map the landscape. Competitors, substitutes, the category's vocabulary, first market numbers.
 * - validate: test the claims. Prices, who already offers the founder's difference, reviews and complaints, customer counts.
 * - deep: close what is still open. Distribution, regulation, and a second pass on every gap that decides the verdict.
 */
export const STAGES = ["scout", "validate", "deep"] as const;
export type StageName = (typeof STAGES)[number];

/** What "enough" means for a kind of evidence that is counted in recorded facts and the sites they cite. */
export interface EvidenceTarget {
  /** Facts, and independent sites among their sources, from which the class counts as covered ("medium"). */
  covered: { facts: number; independent: number };
  /** From which more of the same would not change anything ("strong"): the research stops proving it. */
  strong: { facts: number; independent: number };
}

/** Every number the team may want to tune (README §9, questions 3–6). */
export interface ResearchConfig {
  /** One model for every LLM step. README open question 3. */
  model: string;
  effort: { plan: Effort; research: Effort; report: Effort; decision: Effort };

  keenable: {
    /** Budget per idea, in units: 1 per search, 1 per page read. README open question 6. */
    budget: number;
    /**
     * How the budget and the turns are split over the stages. A stage that does not use its share leaves
     * the rest to the next one. `programSearches` is the part of a stage's units the program may spend on
     * searches it makes itself, before the model starts: the plan's queries and the per-competitor ones.
     */
    stages: Record<StageName, { share: number; turns: number; programSearches: number }>;
    /**
     * The last stage that runs. "scout" is a quick look (about 5 minutes, $1.50); "deep" is the full research
     * (about 12 minutes, $4). Scout is the default so a run fits the integration's 12-minute limit.
     */
    depth: StageName;
    /** Searches block A queued, paid on top of `budget` (see `withQueuedSearches`). */
    queuedSearches: number;
    /** The competitors the program makes its per-competitor searches for: the closest ones first. */
    fanoutCompetitors: number;
    searchMaxResults: number;
    snippetMaxLength: number;
    /** Characters returned per page when a question is asked of it. */
    answerMaxChars: number;
    /** Characters of a pricing page's own price passages shown to the model per page. */
    pricePassageChars: number;
    maxUrlsPerRead: number;
    maxConcurrent: number;
    /** Searches required before "no direct competitors" is accepted. */
    minSearchesBeforeEmptySpace: number;
    /**
     * The most searches the program itself makes, before the model starts, for products that already offer
     * the founder's stated difference. They are paid from the budget. 0 leaves that search to the model.
     */
    differenceSearches: number;
  };

  /** Cap on LLM turns of one stage when the stage itself sets none. The stages' own caps are in `keenable.stages`. */
  maxResearchTurns: number;

  /**
   * Coverage criteria (README §3 B). The last three are block A's: a documented substitute, a buyer who is
   * not a vendor saying what they pay, and independent publishers using the category's name.
   */
  coverage: {
    minCompetitors: number;
    minCompetitorsWithPricing: number;
    minMarketSizeFigures: number;
    minSubstitutes: number;
    minPaymentObservations: number;
    minCategorySources: number;
  };

  /** How the evidence is graded and when the research stops looking (`evidence.ts`, `yield.ts`). */
  evidence: {
    /** For the kinds of evidence counted in recorded facts and their sources. */
    targets: Record<"customer_pain" | "substitutes" | "willingness_to_pay" | "customer_size" | "distribution" | "regulation" | "category", EvidenceTarget>;
    /**
     * Searches after which a kind of evidence that is still not covered counts as exhausted, when the last
     * `saturationWindow` of them led to no recorded fact. More of the same would not help.
     */
    giveUpAfter: Record<EvidenceClass, number>;
    /** The searches looked at to tell whether a family still yields anything. */
    saturationWindow: number;
    /** Passes of the deep stage: the second one runs only for what the first left open. */
    maxDeepPasses: number;
    /** Team sizes (small, typical, large) used to compare per-user prices when no source states the customer's size. */
    defaultTeamSizes: [number, number, number];
  };

  /** Thresholds of the "Do we keep building?" rules (`verdict.ts`). README open question 4. */
  rubric: {
    /** Gross margin the price floor is computed for: floor = unit cost / (1 - margin). README §3 C. */
    targetGrossMargin: number;
    /** Comparable competitor prices needed before the cost is compared with the market. */
    minPricePoints: number;
    /** Direct competitors from which the space counts as crowded. */
    crowdedAt: number;
    /** Established or funded direct competitors from which the space counts as crowded. */
    strongRivalsAt: number;
    /** Free-only alternatives from which "nobody pays for this" is evidence against, when nothing paid was found. */
    freeOnlyAt: number;
    /**
     * Direct competitors offering the same part of the founder's difference from which that part counts as
     * what the market already sells, so that it no longer sets the idea apart.
     */
    commonDifferenceAt: number;
    /** Largest share of a sourced market figure a revenue goal may need, per kind of figure. */
    maxGoalShare: Record<"TAM" | "SAM" | "SOM", number>;
    /** Checks, out of the six, that must pass for a "yes". Fewer, with nothing failing outright, is "not yet", never "no". */
    minPassedChecks: number;
    /** More unknown checks than this means "cannot_tell": ask the founder first. */
    maxUnknownDimensions: number;
    /** Dimensions whose "unknown" does not count toward `maxUnknownDimensions`. */
    optionalDimensions: Dimension[];
    /**
     * Approximate US dollars per unit of currency, used only to compare a cost in
     * one currency with prices in another. Figures shown as facts are never converted.
     */
    usdPer: Record<string, number>;
    /** What the decision does with a value code estimated for a fact the research did not find (`unknowns.ts`). */
    estimates: {
      /**
       * The grades of estimate a check may rest on. "derived": computed from checked facts. "proxy": one
       * input is borrowed from another scope, such as another country. An estimate with an unsourced input
       * ("assumed") is never read, whatever is listed here. An empty list shows every estimate and uses none.
       */
      count: Grade[];
    };
  };

  /** Founder ↔ research rounds before a final recommendation. README open question 5. */
  maxRounds: number;
}

export const defaultConfig: ResearchConfig = {
  model: "claude-opus-5-5",
  effort: { plan: "medium", research: "medium", report: "medium", decision: "high" },
  keenable: {
    budget: 100,
    stages: {
      scout: { share: 0.25, turns: 8, programSearches: 0.6 },
      validate: { share: 0.4, turns: 14, programSearches: 0.45 },
      deep: { share: 0.35, turns: 12, programSearches: 0.3 },
    },
    depth: "scout",
    queuedSearches: 0,
    fanoutCompetitors: 6,
    searchMaxResults: 8,
    snippetMaxLength: 500,
    answerMaxChars: 1500,
    pricePassageChars: 5000,
    maxUrlsPerRead: 5,
    maxConcurrent: 4,
    minSearchesBeforeEmptySpace: 4,
    differenceSearches: 6,
  },
  maxResearchTurns: 30,
  coverage: {
    minCompetitors: 5,
    minCompetitorsWithPricing: 3,
    minMarketSizeFigures: 1,
    minSubstitutes: 1,
    minPaymentObservations: 1,
    minCategorySources: 2,
  },
  evidence: {
    targets: {
      customer_pain: { covered: { facts: 2, independent: 1 }, strong: { facts: 4, independent: 2 } },
      substitutes: { covered: { facts: 1, independent: 0 }, strong: { facts: 2, independent: 1 } },
      willingness_to_pay: { covered: { facts: 2, independent: 1 }, strong: { facts: 4, independent: 2 } },
      customer_size: { covered: { facts: 1, independent: 1 }, strong: { facts: 2, independent: 2 } },
      distribution: { covered: { facts: 1, independent: 0 }, strong: { facts: 3, independent: 1 } },
      regulation: { covered: { facts: 1, independent: 1 }, strong: { facts: 2, independent: 1 } },
      category: { covered: { facts: 2, independent: 2 }, strong: { facts: 3, independent: 3 } },
    },
    giveUpAfter: {
      competitors: 4,
      pricing: 4,
      differentiation: 4,
      customer_pain: 4,
      substitutes: 3,
      willingness_to_pay: 4,
      market_size: 4,
      customer_size: 2,
      distribution: 3,
      regulation: 2,
      category: 2,
    },
    saturationWindow: 3,
    maxDeepPasses: 2,
    defaultTeamSizes: [4, 8, 12],
  },
  rubric: {
    targetGrossMargin: 0.7,
    minPricePoints: 2,
    crowdedAt: 5,
    strongRivalsAt: 2,
    freeOnlyAt: 3,
    commonDifferenceAt: 3,
    maxGoalShare: { TAM: 0.02, SAM: 0.1, SOM: 1 },
    minPassedChecks: 3,
    maxUnknownDimensions: 2,
    // IdeaProfile has no field for the founder's background yet, so this would be unknown for every idea.
    optionalDimensions: ["founder_fit"],
    // A price in a currency with no rate here is left out of the comparison and listed in `metrics.prices_not_compared`.
    usdPer: {
      USD: 1,
      EUR: 1.1,
      GBP: 1.3,
      SEK: 0.1,
      NOK: 0.095,
      DKK: 0.147,
      CHF: 1.2,
      PLN: 0.27,
      CZK: 0.046,
      CAD: 0.72,
      AUD: 0.65,
      NZD: 0.59,
      SGD: 0.76,
      JPY: 0.0067,
      INR: 0.0115,
      BRL: 0.18,
      MXN: 0.054,
    },
    estimates: { count: ["derived", "proxy"] },
  },
  maxRounds: 3,
};

type DeepPartial<T> = { [K in keyof T]?: T[K] extends unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type ResearchConfigOverrides = DeepPartial<ResearchConfig>;

function merge<T>(base: T, over: DeepPartial<T> | undefined): T {
  if (!over) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) continue;
    const current = out[key];
    out[key] =
      current && typeof current === "object" && !Array.isArray(current) && typeof value === "object"
        ? merge(current, value as DeepPartial<typeof current>)
        : value;
  }
  return out as T;
}

/** Defaults, then `RESEARCH_MODEL` / `KEENABLE_BUDGET` / `RESEARCH_DEPTH` from the environment, then explicit overrides. */
export function loadConfig(overrides?: ResearchConfigOverrides, env: NodeJS.ProcessEnv = process.env): ResearchConfig {
  const fromEnv: ResearchConfigOverrides = {};
  if (env.RESEARCH_MODEL) fromEnv.model = env.RESEARCH_MODEL;
  const budget = Number(env.KEENABLE_BUDGET);
  const depth = STAGES.find((stage) => stage === env.RESEARCH_DEPTH?.trim().toLowerCase());
  if ((Number.isInteger(budget) && budget > 0) || depth) {
    fromEnv.keenable = { ...(Number.isInteger(budget) && budget > 0 ? { budget } : {}), ...(depth ? { depth } : {}) };
  }
  return merge(merge(defaultConfig, fromEnv), overrides);
}

/**
 * The most units the run may have used by the end of `stage`: the stages' shares of the budget, added up.
 * A stage that stops early leaves its rest to the next. Searches block A queued are paid on top, from the scout stage on.
 */
export function stageCap(config: ResearchConfig["keenable"], stage: StageName): number {
  const own = Math.max(0, config.budget - config.queuedSearches);
  const upTo = STAGES.slice(0, STAGES.indexOf(stage) + 1);
  const total = STAGES.reduce((sum, name) => sum + config.stages[name].share, 0) || 1;
  const share = upTo.reduce((sum, name) => sum + config.stages[name].share, 0) / total;
  return stage === "deep" ? config.budget : Math.min(config.budget, Math.round(own * share) + config.queuedSearches);
}
