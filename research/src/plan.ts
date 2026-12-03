import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { ResearchConfig } from "./config";
import { DIMENSIONS, EVIDENCE_CLASSES, type EvidenceClass, type IdeaProfile, type MarketReport } from "./contracts";
import type { PlannedClaim } from "./evidence";
import type { IntakePlan } from "./intake";
import { asJson, structuredCall } from "./llm";

/**
 * "Treat the data": the confirmed profile becomes a research plan (README §3 B).
 *
 * The plan starts from an evidence matrix: the claims the idea rests on, each
 * with the evidence that would settle it. The searches follow from the claims,
 * so every search has something to prove or disprove, and the result can say
 * what was looked for, what was found and what is still missing.
 */

export const QUERY_INTENTS = ["discover", "confirm", "falsify"] as const;

const PURPOSES = ["competitors", "pricing", "market_size", "willingness_to_pay"] as const;
type Purpose = (typeof PURPOSES)[number];

/** The four purposes block A's planner and earlier results know, for each kind of evidence. */
export const PURPOSE_OF_CLASS: Record<EvidenceClass, Purpose> = {
  competitors: "competitors",
  differentiation: "competitors",
  substitutes: "competitors",
  category: "competitors",
  pricing: "pricing",
  customer_size: "pricing",
  market_size: "market_size",
  customer_pain: "willingness_to_pay",
  willingness_to_pay: "willingness_to_pay",
  distribution: "willingness_to_pay",
  regulation: "willingness_to_pay",
};

export const ResearchPlanSchema = z.object({
  claims: z
    .array(
      z.object({
        id: z.string().describe('"C1", "C2", and so on'),
        claim: z
          .string()
          .describe("One statement the idea depends on, specific enough that a web page could support it or contradict it. State it so that true is good for the idea."),
        decision_check: z.enum(DIMENSIONS).describe("The check of the build decision it bears on"),
        required_evidence: z.array(z.string()).describe("The kinds of evidence that would settle it, such as \"competitor minimum pricing\" or \"complaints from small businesses\""),
        evidence_classes: z.array(z.enum(EVIDENCE_CLASSES)).describe("The search families that can find that evidence"),
        minimum_sources: z.number().int().describe("Pages needed before it counts as supported: 2 to 4"),
        independent_sources_required: z
          .number()
          .int()
          .describe(
            "How many of them must come from someone other than a vendor. 0 when the claim is about what vendors sell or charge, since a vendor's own page is the source for that. " +
              "1 or 2 when it is about what customers suffer, want or pay.",
          ),
        searchable: z
          .boolean()
          .describe("false when no web page could settle it, such as whether these customers would buy from this founder. It is then listed for the founder to test with customers."),
      }),
    )
    .describe("The evidence matrix: four to eight claims this idea rests on"),
  competitor_hypotheses: z
    .array(z.object({ name: z.string(), why: z.string() }))
    .describe("Companies or product categories likely to compete, including any the founder named"),
  queries: z
    .array(
      z.object({
        evidence_class: z.enum(EVIDENCE_CLASSES).describe("The kind of evidence the search is for"),
        query: z.string(),
        language: z.string().describe('ISO 639-1 code of the language the query is written in: "en", "fi", "sv", "de"'),
        intent: z
          .enum(QUERY_INTENTS)
          .describe("discover: map what exists. confirm: find evidence for a claim. falsify: find evidence against a claim"),
        claim_ids: z.array(z.string()).describe("The claims it tests; empty for a search that only maps the landscape"),
      }),
    )
    .describe("Search queries, in natural language, the most decisive first within each kind of evidence. Thirty at most."),
  competitor_queries: z
    .array(
      z.object({
        evidence_class: z.enum(["pricing", "differentiation", "customer_pain"]),
        template: z.string().describe('A search with {competitor} where the name goes, such as "{competitor} reviews small business too expensive"'),
        language: z.string().describe("ISO 639-1 code of the language the template is written in"),
      }),
    )
    .describe(
      "Searches the program makes for each of the closest competitors once they are found: its prices and minimum seats, whether it offers the founder's difference, " +
        "and what its customers complain about. Six at most.",
    ),
  facts_needed: z.array(z.string()).describe("The specific facts the decision and the pricing step need"),
  stated_difference: z
    .string()
    .nullable()
    .describe(
      "What the profile says this product does that the alternatives do not, in the founder's own words. null when the profile states none; do not infer one. " +
        "The research checks which competitors already offer it.",
    ),
  difference_queries: z
    .array(z.string())
    .describe(
      "Searches that would find a product already offering the stated difference to this customer. The program runs them before anything else, " +
        "so that \"no competitor offers it\" is never said without having looked. Word each one the way such a vendor would advertise it on its own site, " +
        "naming the difference itself and the customer, not the founder's problem and not a known competitor. " +
        "One in English and one in the main language of each target geography where another language is spoken, then one for whoever offers it cheaper " +
        "or to the same customer. Six at most. Empty when stated_difference is null.",
    ),
  reasoning_summary: z.string().describe("Two or three sentences for the founder: what will be researched and why"),
});
type ModelPlan = z.infer<typeof ResearchPlanSchema>;

/**
 * A search to start from. `purpose` is one of the four the earlier results and block A's planner know;
 * `evidence_class` is the kind of evidence it is for. One queued by block A's planner keeps the planner's
 * id and family. A query of a plan saved before the evidence matrix has only `purpose` and `query`.
 */
export interface PlannedQuery {
  purpose: Purpose;
  query: string;
  evidence_class?: EvidenceClass;
  language?: string;
  intent?: (typeof QUERY_INTENTS)[number];
  claim_ids?: string[];
  id?: string;
  family?: string;
  looking_for?: string;
}

export type CompetitorQuery = ModelPlan["competitor_queries"][number];

export interface ResearchPlan {
  /** The evidence matrix. Absent in plans saved before it was planned. */
  claims?: PlannedClaim[];
  competitor_hypotheses: ModelPlan["competitor_hypotheses"];
  queries: PlannedQuery[];
  /** Searches made for each of the closest competitors, with {competitor} where the name goes. */
  competitor_queries?: CompetitorQuery[];
  facts_needed: string[];
  stated_difference: string | null;
  /** Absent in plans saved before the program searched for the difference itself. */
  difference_queries?: string[];
  reasoning_summary: string;
  /** Set when block A's planner supplied a `keenable-input/v1` bundle: what block B took from it. */
  intake?: {
    plan_id: string;
    profile_id: string | null;
    /** How many of `queries` came from the bundle. They are listed first. */
    queries_queued: number;
    /** Coverage criteria of the bundle that block B does not count, so they are not part of `coverage_met`. */
    criteria_not_counted: IntakePlan["criteria_not_counted"];
    /** The planner's request allowances, for reference. The run is limited by block B's own budget setting. */
    budget: IntakePlan["budget"];
  };
}

const SYSTEM = `You plan the market research for Founder Copilot, a tool that helps an early-stage founder decide whether an idea is worth building and how to price it.

You get the founder's confirmed idea profile. A research agent then works your plan on the live web, in three stages: a scout stage that maps the landscape, a validation stage that tests the claims on the competitors it found, and a deep stage that closes the gaps that decide the verdict. Everything in the result has to come from a page: nothing is filled in from general knowledge, and what cannot be found stays unknown. So the plan decides what gets looked for. If something can be searched, plan the search.

Start with the claims. An idea rests on a handful of claims that must hold, and research that only collects facts about a market never tests them. Write the four to eight claims this idea rests on. They usually include: the customer has this problem often enough to care; the existing products do not already solve it for this customer; the customer turns the existing products down for a reason this idea removes, such as price or complexity; what the founder names as the difference is something this customer would switch or pay for; there are enough of these customers in the target geographies; there is a practical way to reach them. Make each one specific to this idea, name the evidence that would settle it, and say how many sources it needs. Evidence about what customers suffer, want or pay has to come from someone other than a vendor: a vendor's page is the source for what it sells and charges, and marketing for everything else.

Then write the searches that test the claims, and plan to disprove each claim as hard as to support it. For every claim there is a search for what would sink it: who already offers this, who offers it cheaper, who offers it to this very customer, who tried and gave up. The kinds of evidence, and what a good search for each looks like:
- competitors: search by the exact capability the idea is about, not only by the category name, and several different ways, because founders and incumbents rarely use the same words.
- differentiation: who already offers what the founder names as the difference. A founder often believes nobody does because the products that do are small, local and advertised in the local language: aim at those, since the well-known competitors are checked anyway. One search for a similar product that failed or gave up on this customer.
- substitutes: what the customer does today without such a product, such as a group chat, a spreadsheet template or paper. The free workaround is often the real competitor, and the idea has to be enough better than it that someone pays.
- pricing: what small customers actually pay, and how vendors charge: per user, per location, minimum seats, add-ons.
- customer_pain: what the target customers say about the problem and about the existing products, on review sites, forums and owner communities: too expensive, too complex, features they do not use.
- willingness_to_pay: someone other than a vendor saying what a customer pays or would pay; then customer numbers, revenue and funding of the products that solve this.
- market_size: how many businesses or people of the target customer type exist in each target geography, from a statistics office, a business register or a trade body. One query per geography, plus one for how the target type splits into the part that could buy, such as independent or single-site businesses with employees.
- customer_size: how big a typical target customer is, such as employees per business, so that a price per user can be set next to a price per location.
- distribution: how these customers find and buy this kind of product: the marketplaces of the systems they already use, resellers, trade associations, comparison sites.
- regulation: rules in each target country that bear on what the product does.
- category: what buyers and publishers call this kind of product.

Search in the customer's language. For every target geography where the main language is not English, write the competitors, differentiation, substitutes, market_size and regulation queries in that language as well, worded the way a local would search, because local vendors, local prices, local statistics and local law are not found in English. Tag each query with the language it is written in.

Each query describes the page being looked for, in plain language. A query that only names a known competitor belongs in competitor_queries instead: those are made for each of the closest competitors once the scout stage has found them.

Name competitor hypotheses: the companies the founder listed, plus the ones you would expect in this space and the substitutes customers use today. These are guesses to verify, not findings. List the facts needed, concretely: for example "monthly price per location of the three closest competitors", not "pricing information".

Stay within what the profile says. If the profile is vague about the customer or the business model, plan the research around the most likely reading and say so in the summary.`;

export async function makePlan(
  client: Anthropic,
  config: ResearchConfig,
  profile: IdeaProfile,
  previous?: MarketReport,
  intake?: IntakePlan,
): Promise<ResearchPlan> {
  const parts = [`Idea profile (round ${profile.round}), confirmed by the founder:\n${asJson(profile)}`];
  if (intake && intake.queries.length > 0) {
    parts.push(
      "The searches below are already queued and run first. Add only queries for what they do not cover, phrased in your own way, " +
        "such as the pricing pages of the competitors you expect and how many target customers exist in each target geography. Do not repeat them.\n" +
        asJson(intake.queries.map(({ purpose, query }) => ({ purpose, query }))),
    );
  }
  if (previous) {
    parts.push(
      "An earlier round already researched this idea. The founder has since updated the profile. " +
        "Plan only what is still missing or what the changes make newly relevant.\n" +
        `Already known:\n${asJson({
          competitors: previous.competitors.map((c) => ({ name: c.name, pricing_model: c.pricing.model })),
          market_size: previous.market_size.map((m) => ({ metric: m.metric, scope: m.scope, year: m.year })),
          gaps: previous.coverage.gaps,
          unknowns: previous.unknowns,
          ...(previous.evidence_coverage
            ? { evidence: previous.evidence_coverage.classes.map((c) => ({ kind: c.evidence_class, level: c.level, status: c.status, note: c.note })) }
            : {}),
        })}`,
    );
    if (previous.claims?.length) {
      parts.push(
        "The claims the earlier round tested, with how each stood. Keep the id of a claim that still holds for the updated profile, so the evidence recorded for it carries over, " +
          "and give a new id to a claim the changes add. Plan searches for the ones that are not settled.\n" +
          asJson(previous.claims.map((c) => ({ id: c.id, claim: c.claim, status: c.status, missing: c.missing }))),
      );
    }
    if (previous.stated_difference) {
      parts.push(
        `In the earlier round the founder's stated difference was: "${previous.stated_difference}"\n` +
          "If the profile still states that same difference, give it again word for word, so the competitors already checked for it are not checked twice. " +
          "If the founder has changed it, give the new one: every competitor is then checked again.",
      );
    }
  }
  const plan = await structuredCall(client, {
    step: "plan",
    model: config.model,
    effort: config.effort.plan,
    system: SYSTEM,
    user: parts.join("\n\n"),
    schema: ResearchPlanSchema,
  });
  const planned = toResearchPlan(plan);
  return intake ? withIntakeQueries(planned, intake) : planned;
}

/** The model's plan as the rest of block B reads it: every query with its purpose, every claim with a usable id and counts. */
export function toResearchPlan(plan: ModelPlan): ResearchPlan {
  const seen = new Set<string>();
  const claims = plan.claims.flatMap((claim) => {
    const id = claim.id.trim();
    if (!id || seen.has(id) || !claim.claim.trim()) return [];
    seen.add(id);
    return [
      {
        ...claim,
        id,
        minimum_sources: Math.min(6, Math.max(1, claim.minimum_sources)),
        independent_sources_required: Math.min(4, Math.max(0, claim.independent_sources_required)),
      },
    ];
  });
  return {
    ...plan,
    claims,
    queries: plan.queries
      .filter((q) => q.query.trim())
      .map((q) => ({ purpose: PURPOSE_OF_CLASS[q.evidence_class], ...q, claim_ids: q.claim_ids.filter((id) => seen.has(id.trim())) })),
    competitor_queries: plan.competitor_queries.filter((q) => q.template.includes("{competitor}")),
  };
}

/** Puts the searches block A's planner queued ahead of the model's own, dropping any the model repeated. */
export function withIntakeQueries(plan: Omit<ResearchPlan, "intake">, intake: IntakePlan): ResearchPlan {
  const same = (query: string) => query.trim().toLowerCase().replace(/\s+/g, " ");
  const queued = new Set(intake.queries.map((q) => same(q.query)));
  return {
    ...plan,
    queries: [
      ...intake.queries.map(({ id, family, purpose, evidence_class, query, looking_for }) => ({
        purpose,
        query,
        evidence_class,
        id,
        family,
        ...(looking_for ? { looking_for } : {}),
      })),
      ...plan.queries.filter((q) => !queued.has(same(q.query))),
    ],
    intake: {
      plan_id: intake.plan_id,
      profile_id: intake.profile_id,
      queries_queued: intake.queries.length,
      criteria_not_counted: intake.criteria_not_counted,
      budget: intake.budget,
    },
  };
}
