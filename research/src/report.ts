import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { ResearchConfig } from "./config";
import type {
  AddressableCustomers,
  Competitor,
  Conflict,
  CustomerCount,
  CustomerSize,
  IdeaProfile,
  MarketReport,
  MarketSize,
  OpenQuestion,
  Signal,
} from "./contracts";
import { annotateSignals } from "./evidence";
import { computeCoverage, hasPricing } from "./findings";
import type { EvidenceLedger } from "./ledger";
import { asJson, structuredCall } from "./llm";

/**
 * "Output Keenable": recorded findings become the MarketReport (README §3 B).
 *
 * The model does not rewrite facts. It returns a merge plan (which records are
 * the same company, which are not competitors, which sources disagree) and
 * code applies it, so every price and figure stays exactly as it was recorded
 * against its source.
 */

export const MergePlanSchema = z.object({
  competitor_groups: z
    .array(
      z.object({
        member_ids: z.array(z.number().int()).describe("Ids of the records that are the same product"),
        canonical_name: z.string(),
        positioning: z.string().describe("One line, written only from the members' own positioning"),
        pricing_from_id: z
          .number()
          .int()
          .nullable()
          .describe("Id of the member whose pricing to keep; null when no member has pricing"),
      }),
    )
    .describe("Every competitor id appears in exactly one group or in `excluded`. A record with no duplicate is a group of one."),
  excluded: z
    .array(z.object({ id: z.number().int(), reason: z.string() }))
    .describe("Records that are not competitors or substitutes for this idea, such as a review site"),
  conflicts: z
    .array(z.object({ claim: z.string(), sources: z.array(z.string()) }))
    .describe("Facts where two or more of the given sources disagree, with the URLs that disagree"),
  reasoning_summary: z
    .string()
    .describe("Two to four plain sentences for the founder on what the market looks like, from these records only"),
});
export type MergePlan = z.infer<typeof MergePlanSchema>;

export interface RecordedFindings {
  competitors: Competitor[];
  marketSize: MarketSize[];
  customerCounts?: CustomerCount[];
  customerSizes?: CustomerSize[];
  signals: Signal[];
  unknowns: string[];
  openQuestions?: OpenQuestion[];
  spaceEmptyReason?: string | undefined;
}

const SYSTEM = `You consolidate market research for Founder Copilot, a tool that helps a founder decide whether an idea is worth building and how to price it.

You get the findings a research agent recorded, each already tied to a source. Your job is to organise them, not to add to them:
- Group competitor records that are the same product under different names. Two different products from one company stay separate.
- Exclude records that are not a competitor or substitute for this idea, and say why.
- Flag conflicts: facts where the sources disagree, such as two market-size figures for the same market and year that differ materially, or two different prices for the same plan. Name the URLs that disagree. Figures for different markets, years or metrics are not a conflict.
- Write a short summary of what the market looks like.

Use only what is in the records. Do not add competitors, prices, figures or URLs from your own knowledge: the founder is shown every fact next to its source, and anything without one cannot be shown.`;

const KIND_RANK: Record<CustomerCount["kind"], number> = { official_statistic: 0, industry_body: 1, commercial_directory: 2, estimate: 3 };
const COUNT_METHOD =
  "One count per geography. A count of the target segment is used where there is one: an official statistic before an industry body " +
  "before a commercial directory before an estimate, then the most recent, then the lower count. " +
  "Where every count is of a broader population, the smallest of them is used and the geography is listed as broader.";

/**
 * The bottom-up size of the market in customers: one count per geography,
 * added up. Arithmetic and the choice between counts are done here, by rule,
 * so the total can be traced to its sources. Null when nothing usable was counted.
 */
export function addressableCustomers(counts: CustomerCount[], targetGeographies: string[] = []): AddressableCustomers | null {
  const key = (geography: string) => geography.trim().toLowerCase();
  const exact = new Map<string, CustomerCount>();
  const ceiling = new Map<string, CustomerCount>();
  for (const count of counts) {
    if (!(count.count > 0)) continue;
    const at = key(count.geography);
    if (count.match === "target_segment") {
      const held = exact.get(at);
      const better =
        !held ||
        KIND_RANK[count.kind] < KIND_RANK[held.kind] ||
        (KIND_RANK[count.kind] === KIND_RANK[held.kind] &&
          ((count.year ?? 0) > (held.year ?? 0) || ((count.year ?? 0) === (held.year ?? 0) && count.count < held.count)));
      if (better) exact.set(at, count);
    } else if (count.match === "broader") {
      // Every broader count contains the target segment, so the smallest is the closest to it.
      const held = ceiling.get(at);
      if (!held || count.count < held.count) ceiling.set(at, count);
    }
  }
  // In the order the profile names its geographies, then any others.
  const order = (at: string) => {
    const i = targetGeographies.findIndex((g) => key(g) === at);
    return i === -1 ? targetGeographies.length : i;
  };
  const chosen = new Map([...exact, ...[...ceiling].filter(([at]) => !exact.has(at))].sort(([a], [b]) => order(a) - order(b)));
  if (chosen.size === 0) return null;
  return {
    total: [...chosen.values()].reduce((sum, count) => sum + count.count, 0),
    target_segment_total: [...exact.values()].reduce((sum, count) => sum + count.count, 0),
    by_geography: [...chosen.values()],
    broader_geographies: [...chosen].filter(([at]) => !exact.has(at)).map(([, count]) => count.geography),
    missing_geographies: targetGeographies.filter((g) => g.trim() && !chosen.has(key(g))),
    method: COUNT_METHOD,
  };
}

/** Applies a merge plan. Records the plan forgets are kept as they are, never dropped. */
export function applyMergePlan(
  findings: RecordedFindings,
  plan: MergePlan,
  ledger: EvidenceLedger,
  criteria: ResearchConfig["coverage"],
  targetGeographies: string[] = [],
): MarketReport {
  const records = findings.competitors;
  const placed = new Set<number>();
  const take = (ids: number[]) => {
    const fresh = ids.filter((id) => Number.isInteger(id) && id >= 0 && id < records.length && !placed.has(id));
    fresh.forEach((id) => placed.add(id));
    return [...new Set(fresh)];
  };

  const competitors: Competitor[] = [];
  for (const group of plan.competitor_groups) {
    const ids = take(group.member_ids);
    if (ids.length === 0) continue;
    const members = ids.map((id) => records[id]!);
    const first = members[0]!;
    const chosen = group.pricing_from_id !== null && ids.includes(group.pricing_from_id) ? records[group.pricing_from_id]! : undefined;
    const priced = chosen && hasPricing(chosen) ? chosen : (members.find(hasPricing) ?? first);
    const answered = (answer: "yes" | "partly") => members.find((m) => m.offers_difference?.answer === answer)?.offers_difference;
    const offered = answered("yes") ?? answered("partly") ?? members.find((m) => m.offers_difference)?.offers_difference;
    competitors.push({
      name: group.canonical_name.trim() || first.name,
      url: (members.find((m) => ledger.hasHost(m.url)) ?? first).url,
      positioning: group.positioning.trim() || first.positioning,
      target_customer: members.find((m) => m.target_customer)?.target_customer ?? null,
      pricing: priced.pricing,
      sources: [...new Set(members.flatMap((m) => m.sources))],
      // A "yes" or a "partly" has a quote behind it, so it wins over a "no" from another record of the same product.
      ...(offered ? { offers_difference: offered } : {}),
      ...(members.every((m) => m.role === "substitute") ? { role: "substitute" as const } : {}),
    });
  }
  take(plan.excluded.map((e) => e.id));
  records.forEach((record, id) => {
    if (!placed.has(id)) competitors.push(record);
  });

  const conflicts: Conflict[] = [];
  for (const conflict of plan.conflicts) {
    const { valid } = ledger.partition(conflict.sources);
    if (valid.length >= 2) conflicts.push({ claim: conflict.claim, sources: valid });
  }

  // Who published each signal's page is settled here, against the competitors as merged: a page on one of their sites is a vendor's.
  const signals = annotateSignals(findings.signals, competitors);
  const coverage = computeCoverage(competitors, findings.marketSize, findings.spaceEmptyReason !== undefined, criteria, signals);
  const unknowns = [...findings.unknowns];
  if (findings.spaceEmptyReason) unknowns.push(`No direct competitors found: ${findings.spaceEmptyReason}`);

  return {
    competitors,
    market_size: findings.marketSize,
    signals,
    conflicts,
    coverage_met: coverage.met,
    coverage,
    unknowns,
    reasoning_summary: plan.reasoning_summary,
    customer_counts: findings.customerCounts ?? [],
    addressable_customers: addressableCustomers(findings.customerCounts ?? [], targetGeographies),
    ...(findings.customerSizes?.length ? { customer_sizes: findings.customerSizes } : {}),
    ...(findings.openQuestions?.length ? { open_questions: findings.openQuestions } : {}),
  };
}

export async function buildReport(
  client: Anthropic,
  config: ResearchConfig,
  profile: IdeaProfile,
  findings: RecordedFindings,
  ledger: EvidenceLedger,
): Promise<MarketReport> {
  const geographies = profile.target_customer.geography;
  const nothingRecorded =
    findings.competitors.length === 0 && findings.marketSize.length === 0 && findings.signals.length === 0;
  if (nothingRecorded) {
    const empty: MergePlan = {
      competitor_groups: [],
      excluded: [],
      conflicts: [],
      reasoning_summary: "The research recorded no sourced findings, so nothing can be said about this market yet.",
    };
    return applyMergePlan(findings, empty, ledger, config.coverage, geographies);
  }

  const plan = await structuredCall(client, {
    step: "report",
    model: config.model,
    effort: config.effort.report,
    system: SYSTEM,
    schema: MergePlanSchema,
    user: [
      `The idea: ${profile.one_liner || profile.problem}`,
      `Competitor records:\n${asJson(findings.competitors.map((c, id) => ({ id, ...c })))}`,
      `Market-size figures:\n${asJson(findings.marketSize)}`,
      `Counts of potential customers:\n${asJson(findings.customerCounts ?? [])}`,
      `Sizes of a typical customer:\n${asJson(findings.customerSizes ?? [])}`,
      `Signals:\n${asJson(findings.signals)}`,
    ].join("\n\n"),
  });
  return applyMergePlan(findings, plan, ledger, config.coverage, geographies);
}
