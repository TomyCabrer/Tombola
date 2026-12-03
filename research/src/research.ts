import type Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import { z } from "zod";
import { STAGES, stageCap, type ResearchConfig, type StageName } from "./config";
import { EVIDENCE_CLASSES, STOP_REASONS, type ClassCoverage, type Competitor, type EvidenceClass, type IdeaProfile } from "./contracts";
import { CLASS_LABEL, STAGE_OF_CLASS, annotateSignals, claimLedger, coverageOf, openClasses } from "./evidence";
import {
  CompetitorInputSchema,
  CustomerCountInputSchema,
  CustomerSizeInputSchema,
  MarketSizeInputSchema,
  SignalInputSchema,
  type Findings,
  type RecordResult,
} from "./findings";
import { linesMatching } from "./prices";
import { FALLBACK_BETA, LlmOutputError, asJson, assertNotRefused, recordUsage, textOf } from "./llm";
import type { PlannedQuery, ResearchPlan } from "./plan";
import { BudgetExhaustedError, NOT_ON_PAGE, type RecordKind, type ResearchEvent, type ResearchSession, type SearchHit } from "./session";

/**
 * "Query Keenable" as an evidence engine (README §3 B). The research runs in
 * stages: scout, validate, deep. In each, code first makes the searches the
 * plan calls for, then the model reads pages and records findings until the
 * stage's budget or turns run out. Between stages code measures what each kind
 * of evidence has reached and what each family of searches yielded, and the
 * next stage is briefed on what is still open.
 *
 * Code owns the budget, the cache, the source check, the coverage and the
 * decision to stop. The model owns what to read and what a page says.
 */

const SYSTEM = `You are the market-research step of Founder Copilot, a tool that helps an early-stage founder decide whether an idea is worth building and how to price it.

The brief gives you the claims the idea rests on. Your job is to test them against the live web, and to look for what would disprove each one as hard as for what would support it. Your findings feed a build-or-iterate decision and a pricing proposal, and the founder sees every fact next to its source. A wrong or invented number is worse than a missing one, because prices get anchored on it. Nothing is filled in from what you know: if it can be searched, search it, and if it cannot be found, it stays unknown. "Unknown" is a valid result.

The research runs in stages, each with its own brief, budget and turns: a scout stage that maps the landscape, a validation stage that tests the claims on the competitors found, and a deep stage that closes whatever is still open. Each stage is a new conversation. What you recorded earlier stays recorded, every page retrieved so far can still be cited and searched with find_on_page, and the brief lists what is known. Do the stage the brief gives you, and end it with two or three sentences on what it found and what is still missing.

How the tools work:
- web_search finds pages and returns an excerpt of each page's own text. Say which kind of evidence each search is for: the program measures what each kind yields and tells you when one has stopped yielding.
- read_pages asks a question of specific pages. The answer is written by another model, so it is checked for you: under each answer, "On the page" gives the page's own lines that carry the answer's figures, and "Not found in the page's text" lists what the answer says that the page does not. Do not record anything listed there.
- read_prices returns a pricing page's own text around every price on it, word for word. Use it for vendors' pricing pages. When a page builds its prices in the browser, it also returns price lines from other pages of the same site, each with its URL and date: cite the URL the price is written on, and prefer the newest when they differ.
- find_on_page returns the exact lines of a page already read that contain a word, phrase or number. It is free. Use it to get wording to quote.
- Only what you record leaves this step: record_competitor, record_market_size, record_customer_count, record_customer_size and record_signal. Record as you go rather than at the end, so nothing is lost if the budget runs out.
- Keep each reply to at most eight tool calls. A reply has a length limit, and one that runs past it is cut off and loses every call in it: twenty competitors are recorded over three replies, not in one. Recording the same competitor again updates it, for example to add pricing.
- Every record is checked by code against the pages themselves, and refused when it does not match: a source must be a URL a tool returned; a price must be written in the text of the pages cited for it; a market-size figure, a count, a customer size or a signal needs a quote that is in the page's own text word for word, and for a figure the quote must contain the number. A refusal says what failed; fix that, or note the fact as unknown.

The kinds of evidence, which the status line counts:
- competitors: products the founder's customer could buy for this problem, including small local ones advertised in the local language.
- pricing: record prices exactly as the page states them: do not convert currencies, multiply out a per-user price or work out an annual total. Pricing pages often show a monthly-billed and an annually-billed price side by side; record each as its own tier. Put a minimum number of users and a base fee in their own fields when the page states them, because they decide what a small customer really pays. When pricing is sales-quoted, record the model as "custom" with no tiers. A vendor's page can show another currency than the founder's market uses, depending on where it is read from: record the currency the page states. When no page of the vendor states a price, a price stated by another site may be recorded with that site's page as the pricing source and "as reported by <site>" in the tier's notes. When you cannot find it, leave pricing out.
- the founder's difference: the decision turns on whether competitors already offer what the founder names as the idea's difference, given in the brief. For each of the closest competitors, find out from its own pages and set offers_difference on its record: "yes" with the page's words that show it offers all of it; "partly" with the page's words when it offers part of it and not the rest, naming that part in covers; "no" when its pages describe the product with none of it. A difference often has several parts, such as a way of charging and a promise about it: "yes" takes all of them, and one part is "partly", not "no". Look in pages already read first, with find_on_page; feature names are often in the page's language. A founder often believes nobody offers the difference because the products that do are small, local and advertised in the local language, so the program searches for them itself and puts the results in the brief. Follow up every one that is a product the founder's customer could buy: the well-known competitors not offering it says nothing about these.
- customer pain: what target customers say about the problem and about the competitors: too expensive, too complex, features they do not use, minimum seats, a poor mobile app, a burden to set up. Review sites, forums and owner communities, not the vendor's own pages.
- substitutes: what customers do instead of buying such a product: a group chat, a spreadsheet template, paper. The free workaround is often the real competitor. Record how a source describes customers using it, as a signal of kind substitute; a substitute with a site of its own can also be recorded as a competitor with the role substitute.
- paying customers: someone other than a vendor saying what a customer pays or would pay is a signal of kind payment. A competitor's customer numbers, revenue or funding is a signal of kind traction: it shows the category is paid for, not that this customer pays.
- market size has two parts. Customer counts matter most: for each of the founder's target geographies, find how many businesses or people of the target customer type exist there and record it with record_customer_count, preferring a statistics office or trade body over a commercial directory. Statistics offices often count the target type only together with others, such as cafés inside restaurants: record that as a broader count, then search once for a trade body or business directory that counts the target type on its own, and record that too. A broader count alone is a ceiling, not the size of the market. Code picks one count per geography and adds them up into the size of the founder's own market. Published market-size figures go in record_market_size, as the source states them; they are usually far broader than the founder's segment, so one is enough.
- customer size: how many people work at a typical target customer, with record_customer_size. Competitors charge per user, per location or a flat fee, and code can only set those next to each other with a sourced team size. Do not assume one.
- distribution, regulation and category wording are signals of those kinds: how these customers find and buy such a product, the rules in each target country that bear on it, and what buyers and publishers call it.

Who says it matters. A vendor's page is the source for what that vendor sells and charges. For what customers suffer, want or pay, a vendor's page is marketing, not proof, and that includes its blog and its case studies. Say who published each signal's page; the program counts independent sources and vendor sources apart, and a claim about customers is not supported by vendors alone.

Tie the evidence to the claims. When a fact bears on a claim of the brief, name the claim on the signal and say whether the fact supports or contradicts it. A competitor's page showing it already does what a claim says nobody does is a signal that contradicts that claim. Record what counts against the idea exactly as readily as what counts for it: a claim nobody tried to disprove is not supported, it is untested.

Search in the customer's language. Local vendors, local prices, local statistics and local rules are not found in English.

When a fact cannot be found after a fair try, call note_unknown and move on. Say whether another search could still find it. It is then looked for again in a later stage, from another angle, so an unknown is a question that stays open and not a dead end. Some things no page can answer, such as whether these customers will buy from this founder: note those as not searchable, and they go to the founder to test with customers. An unknown names what is missing; it does not carry figures from pages you did not record. When you later find the answer to an open question, record it and close the question with resolve_unknown.

Every tool result ends with the coverage so far, what is still open, the budget left and the turn you are on. Searches and page reads cost budget; recording, find_on_page and the unknown tools are free. A stage ends when its turns run out, and every turn sends the whole conversation again, so put everything that does not depend on each other into one turn: several searches, several reads, and all the records and find_on_page calls you are ready to make. Spend the budget where the evidence is thinnest. When a kind of evidence is covered, stop proving it; when the status says a family of searches has stopped returning anything new, change the angle or leave it.`;

function describeFailure(error: unknown, session: ResearchSession): string {
  if (error instanceof BudgetExhaustedError) {
    return session.unitsLeftInAll > 0
      ? "The web budget of this stage is used up: no more searches or page reads in it. Record what you have and end the stage; the next one has its own budget."
      : "The web budget is used up: no more searches or page reads. Record what you have and finish.";
  }
  if (session.fatal) return "Keenable is unavailable for this run. Stop here and finish with what is recorded.";
  return `The call failed: ${error instanceof Error ? error.message : String(error)}`;
}

export function buildTools(
  session: ResearchSession,
  findings: Findings,
  config: ResearchConfig,
  onEvent: (event: ResearchEvent) => void,
  /** The turn the loop is on, so the model can see how many it has left. */
  turn: () => number | undefined = () => undefined,
  /** The turns of the stage the loop is in. */
  turns: number = config.maxResearchTurns,
) {
  const status = () => {
    const at = turn();
    const turnText = at === undefined ? "" : ` | turn ${at} of ${turns}`;
    const open = currentCoverage(session, findings).filter((c) => c.status === "open");
    const openText = open.length > 0 ? open.map((c) => `${CLASS_LABEL[c.evidence_class]} (${c.level === "unknown" ? "none" : c.level})`).join(", ") : "nothing";
    const budget = session.stage
      ? `budget: ${session.unitsLeft} units left in the ${session.stage} stage, ${session.unitsLeftInAll} of ${session.budget} in all`
      : `budget: ${session.unitsLeft} of ${session.budget} units left`;
    return `\n\n[${findings.coverageLine()} | still open: ${openText} | ${budget}${turnText}]`;
  };

  /**
   * A rejected record goes back to the model as a tool error, so it can correct itself, and is logged.
   * An accepted one is credited to the searches that found the pages it cites.
   */
  const settle = (result: RecordResult, kind: RecordKind, label: string, cited: string[] = []): string => {
    if (!result.ok) {
      onEvent({ type: "rejected", kind, label, reason: result.message });
      throw new ToolError(result.message + status());
    }
    session.yields.credit(cited, `${kind}:${label}`);
    onEvent({ type: "record", kind, label });
    return result.message + status();
  };

  const webSearch = betaZodTool({
    name: "web_search",
    description:
      "Search the live web. Returns ranked pages with title, URL and a text excerpt. Costs 1 budget unit; repeating an identical search is free.",
    inputSchema: z.object({
      query: z.string().describe("Describe the page you want in plain language rather than stacking keywords, in the language the page would be written in"),
      family: z.enum(EVIDENCE_CLASSES).describe("The kind of evidence this search is for"),
      site: z.string().optional().describe("Restrict results to one domain, e.g. 'g2.com'"),
      published_after: z.string().optional().describe("Only pages published on or after this date (YYYY-MM-DD)"),
      objective: z
        .string()
        .optional()
        .describe("One to three sentences on what this search is for and what earlier searches found. Improves ranking."),
    }),
    run: async (input) => {
      try {
        const hits = await session.search(
          input.query,
          {
            ...(input.site ? { site: input.site } : {}),
            ...(input.published_after ? { publishedAfter: input.published_after } : {}),
            ...(input.objective ? { objective: input.objective } : {}),
          },
          { family: input.family, by: "model" },
        );
        // Marginal yield: a family that keeps returning the same pages is a branch to leave.
        const window = config.evidence.saturationWindow;
        const repeating = session.yields.isRepeating(input.family, window)
          ? `\n\n(The last ${window} searches for ${CLASS_LABEL[input.family]} returned almost nothing that earlier searches had not. ` +
            "Searching it the same way again will not help: change the angle, such as another language or a named site, or leave it.)"
          : "";
        return formatHits(hits) + repeating + status();
      } catch (error) {
        throw new ToolError(describeFailure(error, session) + status());
      }
    },
  });

  const readPages = betaZodTool({
    name: "read_pages",
    description:
      `Ask one question of up to ${config.keenable.maxUrlsPerRead} web pages. Each page answers from its own content only. ` +
      "The answer is written by another model and comes back with the page's own lines that support it. " +
      "Costs 1 budget unit per page. Use it for market reports, statistics and competitor sites; for a vendor's pricing page use read_prices.",
    inputSchema: z.object({
      urls: z.array(z.string()).describe("Absolute URLs of the pages to read"),
      question: z
        .string()
        .describe(
          "What to extract from each page: name the facts and the format, e.g. 'Give the market size with its year, currency and the market it covers, quoting the sentence that states it.'",
        ),
    }),
    run: async (input) => {
      const urls = input.urls.slice(0, config.keenable.maxUrlsPerRead);
      try {
        const pages = await session.read(urls, input.question);
        const blocks = pages.map((page) => {
          if (page.error) return `## ${page.requestedUrl}\nCould not read: ${page.error}`;
          if (page.content?.trim() === NOT_ON_PAGE) {
            return `## ${page.title ?? "(untitled)"}\n${page.url}\nThis page does not contain the answer.`;
          }
          const parts = [`## ${page.title ?? "(untitled)"}\n${page.url}\n${page.content ?? ""}${page.truncated ? "\n(answer truncated)" : ""}`];
          if (page.onPage) parts.push(`On the page, word for word (quote from these lines):\n${page.onPage}`);
          if (page.notOnPage?.length) {
            parts.push(`Not found in the page's text, so do not record it from this page: ${page.notOnPage.join("; ")}`);
          }
          if (page.checked === false) {
            parts.push("(The page's own text could not be retrieved, so this answer could not be checked against it.)");
          }
          return parts.join("\n\n");
        });
        const skipped =
          input.urls.length > urls.length
            ? `\n\n(${input.urls.length - urls.length} URLs skipped: at most ${urls.length} per call.)`
            : "";
        return blocks.join("\n\n") + skipped + status();
      } catch (error) {
        throw new ToolError(describeFailure(error, session) + status());
      }
    },
  });

  const readPrices = betaZodTool({
    name: "read_prices",
    description:
      `Read up to ${config.keenable.maxUrlsPerRead} pricing pages and get each page's own text around every price figure, word for word. ` +
      "Nothing is summarised, so monthly and annual prices both appear. Costs 1 budget unit per page.",
    inputSchema: z.object({
      urls: z.array(z.string()).describe("Absolute URLs of pricing pages"),
      local_price_words: z
        .array(z.string())
        .describe(
          'The word for "prices" in the main language of each of the founder\'s target markets, such as ["Preise", "priser", "hinnat"]. ' +
            "Used to find prices on the vendor's own local pages when a page shows none. Empty when the markets are English-speaking.",
        ),
    }),
    run: async (input) => {
      const urls = input.urls.slice(0, config.keenable.maxUrlsPerRead);
      try {
        const pages = await session.readPrices(urls, input.local_price_words);
        const blocks = pages.map((page) => {
          if (page.error) return `## ${page.requestedUrl}\nCould not read: ${page.error}`;
          const head = `## ${page.title ?? "(untitled)"}\n${page.url}`;
          const elsewhere = page.elsewhereOnSite
            ? `\n\nPrices stated on other pages of the same site (cite the URL a price is written on; an older page can show an old price):\n\n${page.elsewhereOnSite}`
            : "";
          if (!page.priceFigures) {
            const title = page.content ? `\n${page.content}` : "";
            const none = elsewhere ? "" : " No other page of the site was found stating prices: pricing may be sales-quoted.";
            return `${head}\nNo price figures in this page's own text: its prices are sales-quoted, or built by a script the reader does not run.${none}${title}${elsewhere}`;
          }
          const unstable = page.unstable
            ? "\n(This page gave a different text on each read, so the prices above may be incomplete.)"
            : "";
          return `${head}\n${page.content}${page.truncated ? "\n(more price passages on the page than shown)" : ""}${unstable}${elsewhere}`;
        });
        return blocks.join("\n\n") + status();
      } catch (error) {
        throw new ToolError(describeFailure(error, session) + status());
      }
    },
  });

  const recordCompetitor = betaZodTool({
    name: "record_competitor",
    description:
      "Record a competitor, or update one already recorded (matched by name or homepage). Include pricing only when you read it from a page: each price is checked against that page's text.",
    inputSchema: CompetitorInputSchema,
    run: (input) =>
      settle(findings.recordCompetitor(input), "competitor", input.name, [
        ...input.sources,
        ...(input.pricing ? [input.pricing.source] : []),
        ...(input.offers_difference ? [input.offers_difference.source] : []),
      ]),
  });

  const recordMarketSize = betaZodTool({
    name: "record_market_size",
    description: "Record one sourced market-size figure, exactly as its source states it, with the words that state it.",
    inputSchema: MarketSizeInputSchema,
    run: (input) =>
      settle(findings.recordMarketSize(input), "market_size", `${input.metric} ${input.value} ${input.currency} (${input.year})`, [input.source]),
  });

  const recordCustomerCount = betaZodTool({
    name: "record_customer_count",
    description:
      "Record how many potential customers one source counts in one geography, with the words that state the count. Code adds the counts up into the size of the founder's market.",
    inputSchema: CustomerCountInputSchema,
    run: (input) =>
      settle(findings.recordCustomerCount(input), "customer_count", `${input.count} ${input.segment} in ${input.geography} (${input.kind})`, [input.source]),
  });

  const recordCustomerSize = betaZodTool({
    name: "record_customer_size",
    description:
      "Record how many people work at a typical target customer, as one source states it, with the words that state it. " +
      "Code uses it to work out what a per-user price costs such a customer, so that it can be set next to a per-location price.",
    inputSchema: CustomerSizeInputSchema,
    run: (input) => settle(findings.recordCustomerSize(input), "customer_size", `${input.people} ${input.what} in ${input.geography}`, [input.source]),
  });

  const findOnPage = betaZodTool({
    name: "find_on_page",
    description:
      "Get the exact lines of a page that contain a word, a phrase or a number, word for word, to quote from. Works on any page a tool has already returned text for. Free.",
    inputSchema: z.object({
      url: z.string().describe("URL of a page already returned by read_pages, read_prices or web_search"),
      terms: z.array(z.string()).describe('Up to 6 words, phrases or numbers to look for, e.g. ["cafés", "11,614"]'),
    }),
    run: (input) => {
      const page = session.ledger.pageTextOf(input.url);
      if (!page) throw new ToolError(`No text of ${input.url} has been retrieved in this run. Read the page first.` + status());
      const lines = linesMatching(page, input.terms.slice(0, 6));
      // Kept in the evidence log, so a fact quoted from these lines can be checked by eye later.
      if (lines) session.ledger.add(input.url, { via: "fetch" }, { shown: `Lines of the page containing ${input.terms.slice(0, 6).join(", ")}:\n${lines}` });
      return (lines || "None of these terms is in the page's text.") + status();
    },
  });

  const recordSignal = betaZodTool({
    name: "record_signal",
    description:
      "Record one sourced fact that bears on the decision and is not a competitor, a price or a count: customer pain, a competitor's weakness, someone paying, " +
      "a substitute, a route to customers, a rule, the category's name, a product that failed. With the words it rests on, who published them and the claims it bears on.",
    inputSchema: SignalInputSchema,
    run: (input) => settle(findings.recordSignal(input), "signal", input.claim, [input.source]),
  });

  const noteUnknown = betaZodTool({
    name: "note_unknown",
    description:
      "Note a fact you looked for and could not source, so the founder sees it as unknown rather than missing. It stays open: a later stage searches for it again when another search could find it.",
    inputSchema: z.object({
      fact: z.string().describe("The fact, and briefly what you tried"),
      evidence_class: z.enum(EVIDENCE_CLASSES).nullable().describe("The kind of evidence it belongs to; null when it fits none"),
      searchable: z
        .boolean()
        .describe(
          "true when a search from another angle could still find it. false when no web page holds it, such as what these customers would pay this founder: it then goes to the founder to test with customers.",
        ),
    }),
    run: (input) => {
      // "No page holds it" is only believed for a kind of evidence that was actually searched for.
      const searched = input.evidence_class ? session.yields.searchesFor(input.evidence_class).length : 0;
      if (!input.searchable && input.evidence_class && searched < MIN_SEARCHES_BEFORE_UNSEARCHABLE) {
        throw new ToolError(
          `Rejected: only ${searched} search${searched === 1 ? "" : "es"} for ${CLASS_LABEL[input.evidence_class]} so far. ` +
            `Search it from ${MIN_SEARCHES_BEFORE_UNSEARCHABLE} different angles before calling it unsearchable, or note it with searchable true.` +
            status(),
        );
      }
      return settle(findings.noteUnknown(input.fact, { evidence_class: input.evidence_class, searchable: input.searchable }), "unknown", input.fact);
    },
  });

  const resolveUnknown = betaZodTool({
    name: "resolve_unknown",
    description: "Close an open question of the brief once you have recorded its answer, so it is no longer listed as unknown. Free.",
    inputSchema: z.object({ id: z.string().describe('The id of the open question, such as "U3"') }),
    run: (input) => {
      const result = findings.resolveUnknown(input.id);
      if (!result.ok) throw new ToolError(result.message + status());
      return result.message + status();
    },
  });

  const declareNoDirectCompetitors = betaZodTool({
    name: "declare_no_direct_competitors",
    description:
      "State that the space has no direct competitors. Only after several differently phrased searches found none. Still record substitutes and adjacent products as competitors.",
    inputSchema: z.object({ reason: z.string().describe("What you searched for and what came back instead") }),
    run: (input) =>
      settle(
        findings.declareSpaceEmpty(input.reason, session.searchCount, config.keenable.minSearchesBeforeEmptySpace),
        "empty_space",
        input.reason,
      ),
  });

  return [
    webSearch,
    readPages,
    readPrices,
    findOnPage,
    recordCompetitor,
    recordMarketSize,
    recordCustomerCount,
    recordCustomerSize,
    recordSignal,
    noteUnknown,
    resolveUnknown,
    declareNoDirectCompetitors,
  ];
}

/** Searches for a kind of evidence before "no web page holds it" is accepted for it. */
const MIN_SEARCHES_BEFORE_UNSEARCHABLE = 2;

/** Where each kind of evidence stands right now: what is recorded, joined with what the searching did. */
export function currentCoverage(session: ResearchSession, findings: Findings): ClassCoverage[] {
  findings.differenceSearches = session.yields.searchesFor("differentiation").length;
  return coverageOf(findings.evidence(), {
    searches: session.yields.counts(),
    exhausted: session.yields.exhausted,
    notSearchable: findings.notSearchable(),
  });
}

// ---------------------------------------------------------------------------
// The program's own searches
// ---------------------------------------------------------------------------

/** A search the program makes itself, from the plan, before the model's turn. */
export interface ProgramQuery {
  query: string;
  family: EvidenceClass;
  language?: string | undefined;
  intent?: string | undefined;
}

export interface ProgramSearch extends ProgramQuery {
  hits: SearchHit[];
}

/** One search the program made, before the model started, for products that already offer the founder's difference. */
export interface DifferenceSearch {
  query: string;
  hits: SearchHit[];
}

const sameQuery = (query: string) => query.trim().toLowerCase().replace(/\s+/g, " ");

/** The kind of evidence a planned query is for. A plan from before the evidence matrix has only the four purposes. */
const classOfQuery = (query: PlannedQuery): EvidenceClass => query.evidence_class ?? query.purpose;

/**
 * Looks for products that already offer the founder's stated difference, with the plan's queries, before
 * the model starts. Left to the model, this search was made in one run and not in the next, and the same
 * idea came out "no" and then "yes": the well-known competitors did not offer the difference, and the small
 * ones that did were never looked for. Made here, every run looks. Each search costs one budget unit.
 */
export async function searchForDifference(session: ResearchSession, plan: ResearchPlan, config: ResearchConfig): Promise<DifferenceSearch[]> {
  if (!plan.stated_difference?.trim()) return [];
  const queries = [...new Set((plan.difference_queries ?? []).map((query) => query.trim()).filter(Boolean))];
  const searches: DifferenceSearch[] = [];
  for (const query of queries.slice(0, Math.max(0, config.keenable.differenceSearches))) {
    try {
      searches.push({
        query,
        hits: await session.search(
          query,
          { objective: `Find products that already offer: ${plan.stated_difference}` },
          { family: "differentiation", by: "program", intent: "falsify" },
        ),
      });
    } catch (error) {
      // Out of budget, or Keenable is down: the model's own tools report that. A search that failed is not listed as made.
      if (error instanceof BudgetExhaustedError || session.fatal) break;
    }
  }
  return searches;
}

/** Runs `queries` side by side. One that fails, for want of budget or because Keenable is down, is left out. */
async function runQueries(session: ResearchSession, queries: ProgramQuery[]): Promise<ProgramSearch[]> {
  const results = await Promise.all(
    queries.map(async (query): Promise<ProgramSearch | null> => {
      try {
        const hits = await session.search(query.query, {}, { family: query.family, by: "program", language: query.language, intent: query.intent });
        return { ...query, hits };
      } catch {
        return null;
      }
    }),
  );
  return results.filter((search): search is ProgramSearch => search !== null);
}

/**
 * The products the per-competitor searches are made for: the ones the founder named first, then the ones
 * found to offer the founder's difference, then the rest in the order they were recorded.
 */
export function closestCompetitors(plan: ResearchPlan, findings: Findings, max: number): Competitor[] {
  const named = plan.competitor_hypotheses.map((h) => h.name.trim().toLowerCase()).filter(Boolean);
  const rank = (competitor: Competitor) => {
    const name = competitor.name.trim().toLowerCase();
    if (named.some((n) => name.includes(n) || n.includes(name))) return 0;
    return competitor.offers_difference && competitor.offers_difference.answer !== "no" ? 1 : 2;
  };
  return findings.competitors
    .filter((c) => c.role !== "substitute")
    .map((competitor, order) => ({ competitor, order }))
    .sort((a, b) => rank(a.competitor) - rank(b.competitor) || a.order - b.order)
    .slice(0, Math.max(0, max))
    .map((entry) => entry.competitor);
}

/** The plan's per-competitor searches, made out for the closest competitors that still lack the fact each one looks for. */
function competitorQueries(plan: ResearchPlan, findings: Findings, config: ResearchConfig): ProgramQuery[] {
  const closest = closestCompetitors(plan, findings, config.keenable.fanoutCompetitors);
  const lacksPrice = (c: Competitor) => c.pricing.model === "unknown" || (c.pricing.tiers.length === 0 && c.pricing.model !== "custom");
  const out: ProgramQuery[] = [];
  for (const template of plan.competitor_queries ?? []) {
    const lacking =
      template.evidence_class === "pricing"
        ? closest.filter(lacksPrice)
        : template.evidence_class === "differentiation"
          ? findings.statedDifference
            ? closest.filter((c) => !c.offers_difference)
            : []
          : closest;
    for (const competitor of lacking) {
      out.push({
        query: template.template.replaceAll("{competitor}", competitor.name),
        family: template.evidence_class,
        language: template.language,
        intent: template.evidence_class === "differentiation" ? "falsify" : "confirm",
      });
    }
  }
  return out;
}

/**
 * The searches the program would make for `stage`, in order. A kind of evidence is searched from the
 * stage it belongs to onwards, until it is strong, exhausted or marked unsearchable. The kinds take turns,
 * the least covered first, so the budget goes where the evidence is thinnest and no kind crowds out another.
 */
export function programQueue(
  stage: StageName,
  plan: ResearchPlan,
  findings: Findings,
  coverage: ClassCoverage[],
  ran: ReadonlySet<string>,
  config: ResearchConfig,
): ProgramQuery[] {
  const at = STAGES.indexOf(stage);
  const row = new Map(coverage.map((c) => [c.evidence_class, c]));
  const wanted = (family: EvidenceClass) => {
    const state = row.get(family);
    return (
      STAGES.indexOf(STAGE_OF_CLASS[family]) <= at &&
      state !== undefined &&
      state.level !== "strong" &&
      state.status !== "not_applicable" &&
      state.status !== "exhausted" &&
      state.status !== "not_searchable"
    );
  };

  const queues = new Map<EvidenceClass, ProgramQuery[]>();
  const seen = new Set<string>();
  const add = (query: ProgramQuery) => {
    const key = sameQuery(query.query);
    if (!key || !wanted(query.family) || ran.has(key) || seen.has(key)) return;
    seen.add(key);
    queues.set(query.family, [...(queues.get(query.family) ?? []), query]);
  };
  // What is known about the competitors found comes before more general searching.
  if (at >= STAGES.indexOf("validate")) competitorQueries(plan, findings, config).forEach(add);
  for (const query of plan.queries) {
    // The searches block A queued have an id: they run first, in the scout stage, whatever the coverage.
    if (query.id) continue;
    add({ query: query.query, family: classOfQuery(query), language: query.language, intent: query.intent });
  }

  const rank = { unknown: 0, weak: 1, medium: 2, strong: 3 } as const;
  const order = [...queues.keys()].sort(
    (a, b) => rank[row.get(a)!.level] - rank[row.get(b)!.level] || EVIDENCE_CLASSES.indexOf(a) - EVIDENCE_CLASSES.indexOf(b),
  );
  const out: ProgramQuery[] = [];
  const taken = new Map<EvidenceClass, number>();
  while (order.some((family) => queues.get(family)!.length > (taken.get(family) ?? 0))) {
    for (const family of order) {
      const from = taken.get(family) ?? 0;
      const share = queues.get(family)!.slice(from, from + (PER_ROUND[family] ?? 1));
      out.push(...share);
      taken.set(family, from + share.length);
    }
  }
  return out;
}

/**
 * Searches a kind of evidence gets each time its turn comes. Competitors get two: they are searched once
 * per language of the target geographies, and a local vendor missed in the scout stage is never validated.
 */
const PER_ROUND: Partial<Record<EvidenceClass, number>> = { competitors: 2 };

function formatHits(hits: SearchHit[]): string {
  if (hits.length === 0) return "No results.";
  return hits
    .map((hit, i) => `[${i + 1}] ${hit.title}\n${hit.url}${hit.publishedAt ? ` (published ${hit.publishedAt.slice(0, 10)})` : ""}\n${hit.snippet}`)
    .join("\n\n");
}

// ---------------------------------------------------------------------------
// The brief of a stage
// ---------------------------------------------------------------------------

export interface StageContext {
  stage: StageName;
  /** 2 for a second pass of the deep stage. */
  pass: number;
  turns: number;
  /** The searches the program made for this stage, with their results. */
  searches: ProgramSearch[];
  /** The plan's queries the program has not run, for the model to use where they still help. */
  unrun: ProgramQuery[];
}

const STAGE_BRIEF: Record<StageName, string> = {
  scout:
    "Stage 1 of 3: scout. Map the landscape before anything is tested: every product the founder's customer could buy for this problem, in every language of the " +
    "target geographies, what customers use instead, what the category is called, and the first market numbers. The validation stage tests the claims on what you " +
    "find here, so breadth matters more than depth. Go through the search results below: record every competitor and every substitute they show, read the pages of " +
    "the ones closest to the idea and set offers_difference for those. Leave prices, reviews and regulations to the next stage, unless a page you are reading already states them.",
  validate:
    "Stage 2 of 3: validation. Test the claims on what the scout stage found. For each of the closest competitors: its prices, read with read_prices, including " +
    "minimum seats and base fees; whether it offers the founder's difference, from its own pages; and what its customers complain about, from reviews and forums " +
    "that are not the vendor's. Then the customers themselves: how many there are in each target geography, how big a typical one is, what they use instead, and " +
    "who says they pay. Look for evidence against each claim as hard as for it, and tie each signal to the claims it bears on.",
  deep:
    "Stage 3 of 3: deep. Close what is still open, and nothing else. The evidence table says which kinds of evidence are not covered, and the claims say which are " +
    "not settled. The yield table shows what the searches so far brought in: do not repeat a search that brought nothing, change the angle: another language, a named " +
    "site such as a review site or a statistics office, a narrower question, a page of a competitor that has not been read. This is also the stage for how these " +
    "customers are reached and for the rules in each target country. When two different angles find nothing, note it with note_unknown, say whether a search could still find it, and move on.",
};

/** The claims with how each stands so far, so the model sees what is settled and what still needs a source. */
function claimsBlock(plan: ResearchPlan, findings: Findings): string {
  const ledger = claimLedger(plan.claims ?? [], annotateSignals(findings.signals, findings.competitors));
  return (
    "The claims this idea rests on, which the research is here to prove or disprove. Tie each signal you record to the claims it bears on, by id. " +
    "A claim counts as supported only with the sources it asks for, and as contradicted with one page that shows otherwise:\n" +
    asJson(
      ledger.map((c) => ({
        id: c.id,
        claim: c.claim,
        evidence_wanted: c.required_evidence,
        sources_needed: c.minimum_sources,
        independent_sources_needed: c.independent_sources_required,
        ...(c.searchable ? {} : { searchable: false }),
        so_far: c.supporting + c.contradicting === 0 ? "nothing recorded" : `${c.status}: ${c.supporting} for, ${c.contradicting} against${c.missing ? ` (${c.missing})` : ""}`,
      })),
    )
  );
}

function evidenceTable(coverage: ClassCoverage[]): string {
  const rows = coverage
    .filter((c) => c.status !== "not_applicable")
    .map((c) => `- ${CLASS_LABEL[c.evidence_class]}: ${c.level === "unknown" ? "none" : c.level}, ${c.status.replace("_", " ")}. ${c.note}. ${c.searches} search${c.searches === 1 ? "" : "es"}.`);
  return (
    "Evidence so far, by kind. Covered is enough to rest a finding on and strong needs no more. Exhausted was searched from several angles without result: " +
    "leave it unless you have an angle that was not tried.\n" + rows.join("\n")
  );
}

function yieldTable(session: ResearchSession, config: ResearchConfig): string {
  const rows = session.yields.families(config.evidence.saturationWindow).map(
    (f) =>
      `- ${CLASS_LABEL[f.family]}: ${f.searches} searches, ${f.new_sites} new sites, ${f.pages_read} pages read, ${f.facts} facts recorded` +
      (f.units_per_fact === null ? "" : ` (${f.units_per_fact} units per fact)`) +
      (f.exhausted ? " [exhausted]" : f.repeating ? " [returning the same pages]" : ""),
  );
  const tried = session.yields.searches.map((s) => `- [${s.family ? CLASS_LABEL[s.family] : "other"}] ${s.query} -> ${s.new_urls} new pages, ${s.pages_read} read, ${s.facts} facts`);
  return `What the searches have yielded so far, by kind of evidence:\n${rows.join("\n")}\n\nEvery search made so far, with what came of it:\n${tried.join("\n")}`;
}

/**
 * What the model is told at the start of a stage. Without `context` it is the brief of a run that has no
 * stages: the plan's queries are the model's to make.
 */
export function brief(
  profile: IdeaProfile,
  plan: ResearchPlan,
  findings: Findings,
  config: ResearchConfig,
  session: ResearchSession,
  differenceSearches: DifferenceSearch[] = [],
  context?: StageContext,
): string {
  const { minCompetitors, minCompetitorsWithPricing, minMarketSizeFigures, minSubstitutes, minPaymentObservations, minCategorySources } = config.coverage;
  const coverage = currentCoverage(session, findings);
  const later = context !== undefined && context.stage !== "scout";
  const difference = context ? context.searches.filter((s) => s.family === "differentiation" && s.intent === "falsify") : differenceSearches;
  const others = context ? context.searches.filter((s) => !difference.includes(s)) : [];

  const parts: string[] = [];
  if (context) {
    parts.push(
      (context.pass > 1 ? "Second pass of the deep stage, for the kinds of evidence still listed as open. " : "") +
        STAGE_BRIEF[context.stage] +
        `\n\nThis stage has ${session.unitsLeft} budget units and ${context.turns} turns.`,
    );
  }
  parts.push(`Idea profile, confirmed by the founder:\n${asJson(profile)}`);
  if (plan.claims?.length) parts.push(claimsBlock(plan, findings));
  parts.push(
    `Research plan:\n${asJson({
      competitor_hypotheses: plan.competitor_hypotheses,
      ...(context ? {} : { queries: plan.queries }),
      facts_needed: plan.facts_needed,
    })}`,
  );
  if (!context && plan.intake && plan.intake.queries_queued > 0) {
    parts.push(
      `The first ${plan.intake.queries_queued} queries of the plan, the ones with an id, were queued by the interview step. ` +
        "Run them in your first turn, as written, together with any of the others, then go on as the findings suggest.",
    );
  }
  parts.push(
    plan.stated_difference
      ? `The founder's stated difference: ${plan.stated_difference}`
      : "The founder's stated difference: the profile states none, so leave offers_difference out.",
  );
  if (difference.length > 0) {
    parts.push(
      "Searches already run for products that already offer the founder's stated difference. Their URLs can be read and cited. " +
        "Follow up every result that is a product the founder's customer could buy, before the competitors you already know:\n\n" +
        difference.map((search) => `Search: ${search.query}\n${formatHits(search.hits)}`).join("\n\n---\n\n"),
    );
  }
  if (others.length > 0) {
    parts.push(
      "Searches the program has already run for this stage, each marked with the kind of evidence it is for. Their URLs can be read and cited, " +
        "and running one of them again is free:\n\n" +
        others
          .map((search) => `Search (${CLASS_LABEL[search.family]}${search.language ? `, ${search.language}` : ""}): ${search.query}\n${formatHits(search.hits)}`)
          .join("\n\n---\n\n"),
    );
  }
  if (context && context.unrun.length > 0) {
    parts.push(
      "Searches the plan holds that the program has not run. Use the ones that would still help, in your own words where that is better:\n" +
        context.unrun.map((q) => `- [${CLASS_LABEL[q.family]}${q.language ? `, ${q.language}` : ""}] ${q.query}`).join("\n"),
    );
  }
  if (later) {
    parts.push(evidenceTable(coverage));
    if (session.yields.searches.length > 0) parts.push(yieldTable(session, config));
  }
  parts.push(
    `Coverage to aim for: at least ${minCompetitors} competitors (or a clear statement that the space is empty), ` +
      `pricing for at least ${minCompetitorsWithPricing} of them, at least ${minMarketSizeFigures} sourced market-size figure, ` +
      `and a count of the target customers in each target geography` +
      `${profile.target_customer.geography.length ? ` (${profile.target_customer.geography.join(", ")})` : ""}` +
      (minSubstitutes > 0 ? `, ${minSubstitutes} documented substitute${minSubstitutes === 1 ? "" : "s"}` : "") +
      (minPaymentObservations > 0 ? `, ${minPaymentObservations} account${minPaymentObservations === 1 ? "" : "s"} of a buyer paying from a source that is not a vendor` : "") +
      (minCategorySources > 0 ? `, ${minCategorySources} independent source${minCategorySources === 1 ? "" : "s"} using the category's name` : "") +
      `. Budget: ${session.unitsLeft} units.`,
  );
  if (!findings.isEmpty) {
    parts.push(
      (later
        ? "Recorded so far. All of it stays recorded and its sources stay citable; add to it, and record a competitor again to complete it.\n"
        : "An earlier round already recorded the findings below; their sources remain citable. Fill the gaps rather than repeating this work.\n") +
        asJson({
          competitors: findings.competitors.map((c) => ({
            name: c.name,
            url: c.url,
            ...(c.role === "substitute" ? { role: c.role } : {}),
            pricing_model: c.pricing.model,
            ...(later ? { priced_plans: c.pricing.tiers.filter((t) => t.price !== null).length, sources: c.sources } : {}),
            offers_difference: c.offers_difference?.answer ?? "not checked",
          })),
          market_size: findings.marketSize,
          customer_counts: findings.customerCounts,
          customer_sizes: findings.customerSizes,
          signals: findings.signals,
        }),
    );
  }
  if (findings.openQuestions.length > 0) {
    parts.push(
      "Open questions: facts looked for and not found yet. The searchable ones are yours to try again from another angle. Record the answer when you find it and " +
        "close the question with resolve_unknown:\n" +
        findings.openQuestions
          .map((q) => `- ${q.id} [${q.evidence_class ? CLASS_LABEL[q.evidence_class] : "general"}, ${q.searchable ? "searchable" : "not searchable"}] ${q.fact}`)
          .join("\n"),
    );
  }
  return parts.join("\n\n");
}

// ---------------------------------------------------------------------------
// The stages
// ---------------------------------------------------------------------------

export interface StageReport {
  stage: StageName;
  /** 2 for a second pass of the deep stage. */
  pass: number;
  /** Keenable units the stage used, of the units it could use. */
  units_used: number;
  units_available: number;
  /** Searches the program made itself, and the ones the model made. */
  program_searches: number;
  model_searches: number;
  pages_read: number;
  records_accepted: number;
  turns: number;
  stopped_at_turn_cap: boolean;
  /** Why the model's last reply of the stage ended, as the API states it: "end_turn", "tool_use" at the turn cap, "max_tokens". */
  stop_reason: string | null;
  /** 2 when the model's reply was empty or cut off at the length limit and the stage was asked for again. */
  attempts: number;
  /** The kinds of evidence open before and after the stage, and the ones the stage found to be searched out. */
  open_before: EvidenceClass[];
  open_after: EvidenceClass[];
  exhausted: EvidenceClass[];
  /** What the model said it found, in a few sentences. */
  summary: string;
}

export interface ResearchOutcome {
  /** The model's closing summary for the founder: the last stage's. */
  summary: string;
  /** True when the last stage hit its turn cap with tool calls still pending. */
  stoppedAtTurnCap: boolean;
  /** The searches the program made for products that already offer the founder's difference. */
  differenceSearches: DifferenceSearch[];
  /** What each stage did. */
  stages: StageReport[];
  /** Where each kind of evidence stood when the research stopped, and why it stopped. */
  coverage: ClassCoverage[];
  stopReason: (typeof STOP_REASONS)[number];
}

/** A stage with fewer units than this to spend is not worth the model's turns. */
const MIN_UNITS_FOR_A_STAGE = 3;
/** The turns a stage gets at least when it is asked for again after an empty or cut-off reply. */
const MIN_TURNS_ASKED_AGAIN = 4;

/** One stage's conversation: the model works the brief until it stops, or the stage's turns run out. */
async function runLoop(
  client: Anthropic,
  config: ResearchConfig,
  args: { briefText: string; turns: number; session: ResearchSession; findings: Findings; onEvent: (event: ResearchEvent) => void },
): Promise<{ summary: string; stoppedAtTurnCap: boolean; turns: number; stopReason: string | null }> {
  const { session, findings } = args;
  // The model's replies so far: the turn it is on is one more.
  let replies = 0;
  const runner = client.beta.messages.toolRunner({
    model: config.model,
    max_tokens: 16000,
    betas: [FALLBACK_BETA],
    fallbacks: "default",
    // The conversation grows every turn; caching it keeps each turn's input cheap. The system prompt and the
    // tools are the same in every stage, so a later stage starts from what an earlier one cached.
    cache_control: { type: "ephemeral" },
    output_config: { effort: config.effort.research },
    system: SYSTEM,
    tools: buildTools(session, findings, config, args.onEvent, () => replies, args.turns),
    messages: [{ role: "user", content: args.briefText }],
    max_iterations: args.turns,
  });

  // Stepping through the turns instead of awaiting the runner, so each turn's token usage is counted.
  let final: Anthropic.Beta.BetaMessage | undefined;
  for await (const message of runner) {
    final = message;
    replies++;
    recordUsage(client, message, "research");
  }
  if (session.fatal) throw session.fatal;
  if (!final) throw new LlmOutputError("research", "the loop ended without a reply");
  assertNotRefused(final, "research");

  const stoppedAtTurnCap = final.stop_reason === "tool_use";
  return {
    summary: textOf(final) || (stoppedAtTurnCap ? "The stage stopped at its turn cap before a summary was written." : ""),
    stoppedAtTurnCap,
    turns: replies,
    stopReason: final.stop_reason,
  };
}

/** Added to a stage's brief when the model's reply was empty or cut off at the length limit, and the stage is asked for again. */
const ASKED_AGAIN =
  "Your previous reply at this stage was empty or was cut off at the length limit, so nothing in it was kept. Work in small steps: at most six tool calls " +
  "in a reply, starting now with what the search results above already show. What was recorded before that reply is listed below as recorded.";

export async function runResearch(
  client: Anthropic,
  config: ResearchConfig,
  input: { profile: IdeaProfile; plan: ResearchPlan; session: ResearchSession; findings: Findings },
  onEvent: (event: ResearchEvent) => void = () => {},
): Promise<ResearchOutcome> {
  const { profile, plan, session, findings } = input;
  const depth = STAGES.indexOf(config.keenable.depth);
  const passes: Array<{ stage: StageName; pass: number }> = STAGES.slice(0, depth + 1).map((stage) => ({ stage, pass: 1 }));
  if (config.keenable.depth === "deep") {
    for (let pass = 2; pass <= config.evidence.maxDeepPasses; pass++) passes.push({ stage: "deep", pass });
  }

  /** The program's searches already made, so no stage repeats one. */
  const ran = new Set<string>();
  const differenceSearches: DifferenceSearch[] = [];
  const stages: StageReport[] = [];
  let summary = "";
  let stoppedAtTurnCap = false;
  let outOfBudget = false;

  for (const { stage, pass } of passes) {
    const before = currentCoverage(session, findings);
    const openBefore = openClasses(before);
    if (stage === "deep") {
      // The deep stage is for what is still open: a kind of evidence, an unsettled claim a search could settle, or a searchable question.
      const claims = claimLedger(plan.claims ?? [], annotateSignals(findings.signals, findings.competitors));
      const unsettled = claims.some((c) => c.searchable && (c.status === "no_evidence" || c.status === "under_evidenced"));
      const queued = findings.openQuestions.some((q) => q.searchable);
      if (openBefore.length === 0 && (pass > 1 || (!unsettled && !queued))) break;
    }

    session.beginStage(stage, stageCap(config.keenable, stage));
    const available = session.unitsLeft;
    const usedAtStart = session.unitsUsed;
    if (stage !== "scout" && available < MIN_UNITS_FOR_A_STAGE) {
      outOfBudget = true;
      break;
    }
    onEvent({ type: "stage", stage, units: available, ...(pass > 1 ? { pass } : {}), ...(openBefore.length > 0 ? { open: openBefore } : {}) });

    // The program's own searches first: what the plan calls for at this stage, the least covered evidence first.
    const made: ProgramSearch[] = [];
    const settings = config.keenable.stages[stage];
    if (stage === "scout") {
      // Block A's queued searches run as written and are paid on top of the budget.
      const queued = plan.queries.filter((q) => q.id).map((q) => ({ query: q.query, family: classOfQuery(q) }));
      made.push(...(await runQueries(session, queued)));
    }
    let allowance = Math.floor((available - (stage === "scout" ? made.length : 0)) * settings.programSearches);
    if (stage === "scout") {
      const found = await searchForDifference(session, plan, { ...config, keenable: { ...config.keenable, differenceSearches: Math.min(config.keenable.differenceSearches, allowance) } });
      differenceSearches.push(...found);
      made.push(...found.map((search) => ({ ...search, family: "differentiation" as const, intent: "falsify" })));
      allowance -= found.length;
    }
    for (const search of made) ran.add(sameQuery(search.query));
    const queue = programQueue(stage, plan, findings, currentCoverage(session, findings), ran, config);
    const next = queue.slice(0, Math.max(0, allowance));
    made.push(...(await runQueries(session, next)));
    for (const query of next) ran.add(sameQuery(query.query));
    if (session.fatal) throw session.fatal;

    let accepted = 0;
    const counting = (event: ResearchEvent) => {
      if (event.type === "record") accepted++;
      onEvent(event);
    };
    const turns = settings.turns;
    const pagesBefore = session.pageCount;
    const modelSearchesBefore = session.yields.searches.filter((s) => s.by === "model").length;
    const usedBeforeLoop = session.unitsUsed;
    const briefFor = (turnsLeft: number) => brief(profile, plan, findings, config, session, [], { stage, pass, turns: turnsLeft, searches: made, unrun: queue.slice(next.length) });
    let loop = await runLoop(client, config, { briefText: briefFor(turns), turns, session, findings, onEvent: counting });
    /** Whether the model did anything with the stage: spent a unit or had a record accepted. */
    const worked = () => accepted > 0 || session.unitsUsed > usedBeforeLoop;
    let attempts = 1;
    if (loop.stopReason === "max_tokens" || (!worked() && !loop.summary.trim())) {
      // A reply cut off at the length limit loses every tool call in it, and an empty one is not a finding.
      // The stage is taken up once more in a new conversation, briefed on what is recorded by now.
      attempts = 2;
      const first = loop;
      const turnsLeft = Math.max(MIN_TURNS_ASKED_AGAIN, turns - first.turns);
      loop = await runLoop(client, config, { briefText: `${briefFor(turnsLeft)}\n\n${ASKED_AGAIN}`, turns: turnsLeft, session, findings, onEvent: counting });
      loop = { ...loop, turns: loop.turns + first.turns };
    }
    summary = loop.summary || summary;
    stoppedAtTurnCap = loop.stoppedAtTurnCap;

    const after = currentCoverage(session, findings);
    const levels = Object.fromEntries(after.map((c) => [c.evidence_class, c.level]));
    // Whether a known product offers the difference is on its own pages: while one is unchecked, no run of
    // empty searches settles the matter, so that kind of evidence stays open.
    const unchecked = findings.statedDifference !== null && findings.competitors.some((c) => c.role !== "substitute" && !c.offers_difference);
    const keep = new Set<EvidenceClass>(unchecked ? ["differentiation"] : []);
    // Searches nobody followed up say nothing about what their pages hold: a stage in which the model did
    // no work gives up on nothing.
    const exhausted = worked() ? session.yields.closeStage(levels, config.evidence.giveUpAfter, config.evidence.saturationWindow, keep) : [];
    const unitsUsed = session.unitsUsed - usedAtStart;
    onEvent({ type: "stage", stage, units: available, ...(pass > 1 ? { pass } : {}), result: { units_used: unitsUsed, records: accepted, turns: loop.turns, stop_reason: loop.stopReason } });
    stages.push({
      stage,
      pass,
      units_used: unitsUsed,
      units_available: available,
      program_searches: made.length,
      model_searches: session.yields.searches.filter((s) => s.by === "model").length - modelSearchesBefore,
      pages_read: session.pageCount - pagesBefore,
      records_accepted: accepted,
      turns: loop.turns,
      stopped_at_turn_cap: loop.stoppedAtTurnCap,
      stop_reason: loop.stopReason,
      attempts,
      open_before: openBefore,
      open_after: openClasses(currentCoverage(session, findings)),
      exhausted,
      summary: loop.summary,
    });
  }

  const coverage = currentCoverage(session, findings);
  const open = openClasses(coverage);
  const stopReason: ResearchOutcome["stopReason"] =
    open.length === 0
      ? coverage.every((c) => c.status === "covered" || c.status === "not_applicable")
        ? "covered"
        : "exhausted"
      : config.keenable.depth !== "deep"
        ? "depth"
        : outOfBudget || session.unitsLeftInAll < MIN_UNITS_FOR_A_STAGE
          ? "budget"
          : stoppedAtTurnCap
            ? "turn_cap"
            : "stopped";
  return { summary, stoppedAtTurnCap, differenceSearches, stages, coverage, stopReason };
}
