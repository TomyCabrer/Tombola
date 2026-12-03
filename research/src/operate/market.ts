import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { asJson, structuredCall } from "../llm";
import type { SearchHit } from "../session";
import { type Company, type PrecedentEvent, type PrecedentReport, type RecordOf, type TimelineRecord, WATCH_AREAS, type WatchArea, type WatchTopic } from "./contracts";
import type { WatchLike } from "./keenable";
import type { OperateStore } from "./store";
import { competitorChanges, competitorStates, marketOf, ordersBetween, signalsOf } from "./views";

/**
 * The market watch: the scout's third job, after prices and new competitors.
 *
 * Every company has a short list of things outside it that would move its market if they happened: a supplier
 * going under, an input getting dearer, a rule changing, a new entrant. A model writes the list from block B's
 * research, so it is specific to this market; the founder edits it. Each topic is one plain sentence, because
 * that is what Keenable's search monitors take: one monitor per interest.
 *
 * Keenable watches each topic (a search monitor when monitors are on, a dated search otherwise, and a search
 * again whenever a check is asked for by hand). What it finds
 * goes on the company's timeline as a `market_signal`, at the date the page was published and with its URL, so
 * a frozen view shows what was known then and the sales and prices around it.
 *
 * No price ever moves because of a signal. A signal is something to read, with a hint of what to check.
 * `buildPrecedents` answers "what followed the last time something like this happened", in counted figures.
 */

const DAY_MS = 86_400_000;
/** Keenable's own words for 4: "the results a reader wouldn't want to miss". Under it a find is not kept. */
export const MIN_IMPORTANCE = 4;
export const MAX_TOPICS = 8;
const MAX_NEW_PER_TOPIC = 3;
/** How far back the web is searched when a topic is new: a monitor only sees what is published after it is made. */
const LOOK_BACK_DAYS = 90;
/** Without a monitor on it, a topic is searched again at most this often. */
const SEARCH_EVERY_MS = 20 * 3_600_000;
/** Reports this close together on one topic are one event. */
const SAME_EVENT_MS = 3 * DAY_MS;

const round2 = (value: number) => Math.round(value * 100) / 100;
const slug = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
const isArea = (value: unknown): value is WatchArea => (WATCH_AREAS as readonly string[]).includes(value as string);

// ---------------------------------------------------------------------------
// The two model steps: writing the list, and telling news from noise
// ---------------------------------------------------------------------------

export type TopicWriter = (input: { company: Company; existing: string[] }) => Promise<Array<{ query: string; area: string; why: string }>>;

/** Rates search results nobody has rated yet. Keenable's monitors rate their own finds; a plain search does not. */
export type Rater = (input: {
  company: Company;
  items: Array<{ ref: number; topic: string; title: string; snippet: string; url: string }>;
}) => Promise<Array<{ ref: number; importance: number; summary: string }>>;

const TOPICS_SYSTEM =
  "You help a founder watch what happens around their market. You get their product, who buys it, and who they compete with. " +
  "Name four to six things OUTSIDE the company that would change its costs, its supply, its demand, its competition or the rules it works under if they happened. " +
  "Think about this market in particular: what the product is made of or runs on, who supplies it, what its customers' own business depends on, " +
  "which rules apply in the country it sells in. A founder selling drinking glasses cares about a glass producer going bankrupt, the price of natural gas " +
  "for furnaces, freight rates, and a new glassware brand; a founder selling scheduling software cares about other things. " +
  "Write each as a topic a news monitor can watch: one plain sentence, not keywords, narrow, naming the industry and the country or region where it matters. " +
  "One interest per topic. Give its area (supply, costs, competitors, demand or rules) and, in one sentence, why it matters to this company. " +
  "Do not repeat a topic that is already on the list.";

export function llmTopics(client: Anthropic, model: string): TopicWriter {
  return async ({ company, existing }) => {
    const answer = await structuredCall(client, {
      step: "operate",
      model,
      effort: "low",
      system: TOPICS_SYSTEM,
      user: asJson({
        product: company.profile,
        sells_in_currency: company.currency,
        cost_to_serve_one_customer_per_month: company.unit_cost,
        competitors: company.competitors.filter((competitor) => competitor.status !== "untracked").map((competitor) => competitor.name),
        already_on_the_list: existing,
      }),
      schema: z.object({ topics: z.array(z.object({ query: z.string(), area: z.enum(WATCH_AREAS), why: z.string() })) }),
    });
    return answer.topics;
  };
}

const RATER_SYSTEM =
  "You sort web search results for a founder who watches their market. Each result was found under one topic. " +
  "Rate how much each matters to this company for its topic, from 1 to 5. " +
  "5: something happened that changes costs, supply, demand, competition or rules for this company now. " +
  "4: a real event on the topic that the founder would not want to miss. 3: on the topic, but minor or general. " +
  "1 or 2: off the topic, an explainer, a listicle, an advertisement, or a page with no event in it. " +
  "Use only the title and snippet given. For each, say in one sentence what happened, stating only what the result states.";

export function llmRater(client: Anthropic, model: string): Rater {
  return async ({ company, items }) => {
    const answer = await structuredCall(client, {
      step: "operate",
      model,
      effort: "low",
      system: RATER_SYSTEM,
      user: asJson({
        company: { name: company.name, one_liner: company.profile.one_liner, customer: company.profile.target_customer },
        results: items.map((item) => ({ ...item, snippet: item.snippet.slice(0, 500) })),
      }),
      schema: z.object({ ratings: z.array(z.object({ ref: z.number().int(), importance: z.number().int().min(1).max(5), summary: z.string() })) }),
    });
    return answer.ratings;
  };
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

/** A topic for the list, or null when it is empty or already there. */
export function newTopic(company: Company, input: { query: unknown; area?: unknown; why?: unknown }, by: WatchTopic["added_by"], now: Date): WatchTopic | null {
  const query = typeof input.query === "string" ? input.query.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  if (query.length < 8) return null;
  const taken = new Set((company.topics ?? []).map((topic) => topic.topic_id));
  const base = slug(query) || "topic";
  if (taken.has(base)) return null;
  return {
    topic_id: base,
    query,
    area: isArea(input.area) ? input.area : "demand",
    why: typeof input.why === "string" ? input.why.replace(/\s+/g, " ").trim().slice(0, 300) : "",
    added_by: by,
    added_at: now.toISOString(),
    status: "active",
    monitor_id: null,
    searched_at: null,
  };
}

/** New entrants are always watched for: the search for new competitors reads what this topic finds. */
function entrantsTopic(company: Company): { query: string; area: WatchArea; why: string } {
  return {
    query: `A new product or company launching that competes with ${company.name}: ${company.profile.one_liner.slice(0, 160)}`,
    area: "competitors",
    why: "A newcomer is a competitor the research could not know about.",
  };
}

/** Adds what the model proposes to the list, up to its cap. Returns how many were added. */
export async function suggestTopics(ctx: { company: Company; write: TopicWriter | null; now: Date }): Promise<number> {
  const { company, write, now } = ctx;
  company.topics ??= [];
  const proposed = write ? await write({ company, existing: company.topics.map((topic) => topic.query) }) : [];
  const wanted = company.topics.some((topic) => topic.area === "competitors") || proposed.some((topic) => topic.area === "competitors") ? proposed : [...proposed, entrantsTopic(company)];
  let added = 0;
  for (const entry of wanted) {
    if (company.topics.length >= MAX_TOPICS) break;
    const topic = newTopic(company, entry, "scout", now);
    if (!topic) continue;
    company.topics.push(topic);
    added += 1;
  }
  return added;
}

// ---------------------------------------------------------------------------
// One check
// ---------------------------------------------------------------------------

export interface MarketWatchOutcome {
  topics: number;
  monitored: number;
  searches: number;
  /** Topics put on the list by this check. */
  listed: number;
  found: Array<{ topic_id: string; title: string; url: string }>;
  detail: string;
}

interface Found {
  topic: WatchTopic;
  title: string;
  url: string;
  summary: string;
  importance: number | null;
  at: string;
  source: "keenable_monitor" | "keenable_search";
  ref?: string;
}

/**
 * One check of the market watch. Writes the list when there is none, has Keenable look at every topic, and puts
 * what matters on the timeline. Saves the company.
 */
export async function watchMarket(ctx: {
  company: Company;
  store: OperateStore;
  watch: WatchLike;
  now: Date;
  write: TopicWriter | null;
  rate: Rater | null;
  /** A check someone asked for searches every topic again, whenever it was last searched. */
  force?: boolean;
}): Promise<MarketWatchOutcome> {
  const { company, store, watch, now, write, rate } = ctx;
  const outcome: MarketWatchOutcome = { topics: 0, monitored: 0, searches: 0, listed: 0, found: [], detail: "" };
  const nowIso = now.toISOString();
  const problems: string[] = [];

  if (!company.topics_listed_at) {
    company.topics ??= [];
    if (write) {
      try {
        outcome.listed = await suggestTopics({ company, write, now });
        company.topics_listed_at = nowIso;
      } catch (error) {
        // No list from the model this time: the next check asks again.
        problems.push(`The list of what to watch could not be written: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else if (company.topics.length === 0) {
      // No model to write the list: new entrants are watched for, and the founder adds the rest.
      outcome.listed = await suggestTopics({ company, write: null, now });
    }
  }
  const topics = (company.topics ?? []).filter((topic) => topic.status === "active");
  outcome.topics = topics.length;
  const monitors = company.settings.keenable_monitors && company.capabilities.page_monitors !== "unsupported" ? watch.monitors : undefined;

  const found: Found[] = [];
  const unrated: Array<{ topic: WatchTopic; hit: SearchHit; at: string }> = [];
  for (const topic of topics) {
    if (monitors) {
      if (!topic.monitor_id) {
        const made = await monitors.ensureSearch(topic.query, {
          key: `operate:${company.company_id}:topic:${topic.topic_id}`.slice(0, 200),
          name: `${company.name}: ${topic.query}`,
          everyMinutes: 6 * 60,
          metadata: { app: "operate", company_id: company.company_id, topic_id: topic.topic_id },
        });
        if (made.ok) topic.monitor_id = made.value.id;
        else problems.push(`A monitor could not be made: ${made.message}`);
      }
      if (topic.monitor_id) {
        outcome.monitored += 1;
        const results = await monitors.results(topic.monitor_id, MIN_IMPORTANCE);
        for (const result of results.ok ? results.value : []) {
          found.push({
            topic,
            title: result.title,
            url: result.url,
            summary: result.summary ?? "",
            importance: result.importance ?? null,
            at: result.published_at && result.published_at <= nowIso ? result.published_at : nowIso,
            source: "keenable_monitor",
            ref: result.id,
          });
        }
      }
    }
    // A monitor only sees what is published after it is made, so a new topic is also searched once for the last
    // three months. A topic no monitor watches is searched again on each check, a day apart.
    const lookBack = !topic.searched_at;
    const due = lookBack || ctx.force === true || (!topic.monitor_id && now.getTime() - Date.parse(topic.searched_at!) >= SEARCH_EVERY_MS);
    if (!due) continue;
    const since = lookBack ? new Date(now.getTime() - LOOK_BACK_DAYS * DAY_MS) : new Date(Date.parse(topic.searched_at!) - DAY_MS);
    const hits = await watch.search(topic.query, { maxResults: 6, publishedAfter: since.toISOString().slice(0, 10) });
    outcome.searches += 1;
    if (!hits.ok) {
      problems.push(`A search failed: ${hits.message}`);
      continue;
    }
    topic.searched_at = nowIso;
    for (const hit of hits.value) {
      const published = hit.publishedAt && !Number.isNaN(Date.parse(hit.publishedAt)) ? new Date(hit.publishedAt).toISOString() : null;
      // The search asks for pages since a date; a page that says it is older, or from the future, is not believed.
      if (published && (published < since.toISOString() || published > nowIso)) continue;
      // Looking back, a page with no date cannot be put on the timeline. On a later check it was published since the last one.
      if (!published && lookBack) continue;
      if (store.has(company.company_id, `sig:${topic.topic_id}:${hit.url}`)) continue;
      unrated.push({ topic, hit, at: published ?? nowIso });
    }
  }

  if (unrated.length > 0) {
    let ratings: Awaited<ReturnType<Rater>> | null = null;
    if (rate) {
      try {
        ratings = await rate({ company, items: unrated.map((entry, ref) => ({ ref, topic: entry.topic.query, title: entry.hit.title, snippet: entry.hit.snippet, url: entry.hit.url })) });
      } catch (error) {
        problems.push(`The search results could not be rated: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    unrated.forEach((entry, ref) => {
      const rating = ratings?.find((candidate) => candidate.ref === ref);
      // Rated: only what matters is kept. Not rated (no model): the search's own order is all there is to go on.
      if (ratings && (!rating || rating.importance < MIN_IMPORTANCE)) return;
      found.push({
        topic: entry.topic,
        title: entry.hit.title,
        url: entry.hit.url,
        summary: (rating?.summary || entry.hit.snippet).replace(/\s+/g, " ").trim().slice(0, 400),
        importance: rating?.importance ?? null,
        at: entry.at,
        source: "keenable_search",
      });
    });
  }

  const kept = new Map<string, number>();
  for (const signal of found.sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0))) {
    const count = kept.get(signal.topic.topic_id) ?? 0;
    if (count >= MAX_NEW_PER_TOPIC) continue;
    const stored = store.append(company.company_id, {
      kind: "market_signal",
      at: signal.at,
      agent: "scout",
      source: { type: company.mode === "demo" ? "demo" : signal.source, url: signal.url, ...(signal.ref ? { ref: signal.ref } : {}) },
      dedupe_key: `sig:${signal.topic.topic_id}:${signal.url}`,
      data: { title: signal.title, url: signal.url, summary: signal.summary, topic_id: signal.topic.topic_id, area: signal.topic.area, importance: signal.importance },
    });
    if (!stored) continue;
    kept.set(signal.topic.topic_id, count + 1);
    outcome.found.push({ topic_id: signal.topic.topic_id, title: signal.title, url: signal.url });
  }
  store.saveCompany(company);

  const watching =
    outcome.topics === 0
      ? "Nothing is on the list of what to watch."
      : `Watching ${outcome.topics} thing${outcome.topics === 1 ? "" : "s"} that could move this market` +
        (outcome.listed ? ` (${outcome.listed} new on the list)` : "") +
        (outcome.monitored ? `, ${outcome.monitored} with a Keenable monitor` : "") +
        ".";
  const news =
    outcome.found.length > 0
      ? ` ${outcome.found.length} new signal${outcome.found.length === 1 ? "" : "s"}: ${outcome.found
          .slice(0, 3)
          .map((signal) => signal.title)
          .join("; ")}.`
      : outcome.topics > 0
        ? " Nothing new."
        : "";
  outcome.detail = watching + news + (problems.length > 0 ? ` ${[...new Set(problems)].slice(0, 2).join(" ")}` : "");
  return outcome;
}

// ---------------------------------------------------------------------------
// What followed last time
// ---------------------------------------------------------------------------

const pct = (value: number) => `${value > 0 ? "+" : ""}${Math.round(value * 1000) / 10}%`;

/**
 * What the log shows in the days after each earlier event on a topic (or in an area): where the market's median
 * price went, which competitors changed a price, and how we sold. The expectation at the end is a count of what
 * happened before, with thresholds set here: it says how few events it rests on and never that one caused the other.
 */
export function buildPrecedents(
  company: Company,
  records: TimelineRecord[],
  now: Date,
  filter: { topic_id?: string | null; area?: WatchArea | null; windowDays: number },
  options: { minPricePoints: number },
): PrecedentReport {
  const span = filter.windowDays * DAY_MS;
  const primary = company.creem.products.find((product) => product.primary) ?? company.creem.products[0] ?? null;
  const signals = signalsOf(records)
    .filter((record) => (filter.topic_id ? record.data.topic_id === filter.topic_id : filter.area ? record.data.area === filter.area : true))
    .sort((a, b) => a.at.localeCompare(b.at));

  // Several pages reporting one thing are one event: the first report dates it.
  const groups: Array<{ first: RecordOf<"market_signal">; reports: number }> = [];
  for (const signal of signals) {
    const last = groups.at(-1);
    if (last && signal.data.topic_id === last.first.data.topic_id && Date.parse(signal.at) - Date.parse(last.first.at) <= SAME_EVENT_MS) last.reports += 1;
    else groups.push({ first: signal, reports: 0 });
  }

  const medianAt = (at: number): number | null => {
    const until = new Date(at).toISOString();
    return marketOf(company, competitorStates(records.filter((record) => record.at <= until)), options)?.median ?? null;
  };
  const moves = competitorChanges(company, records);
  const firstRecord = records[0] ? Date.parse(records[0].at) : now.getTime();
  const perDay = (from: number, to: number): number | null => {
    const days = (to - from) / DAY_MS;
    return days >= 1 ? round2(ordersBetween(records, primary?.product_id ?? null, from, to).orders / days) : null;
  };

  const events: PrecedentEvent[] = groups.map(({ first, reports }) => {
    const t0 = Date.parse(first.at);
    const end = Math.min(t0 + span, now.getTime());
    const before = medianAt(t0);
    const after = medianAt(end);
    return {
      at: first.at,
      title: first.data.title,
      url: first.data.url,
      reports,
      complete: t0 + span <= now.getTime(),
      market_median_before: before,
      market_median_after: after,
      market_change_pct: before !== null && after !== null && before > 0 ? round2((after - before) / before) : null,
      competitor_moves: moves
        .filter((move) => Date.parse(move.at) > t0 && Date.parse(move.at) <= end)
        .map((move) => ({
          competitor_id: move.competitor_id,
          name: company.competitors.find((competitor) => competitor.competitor_id === move.competitor_id)?.name ?? move.label,
          from: move.from,
          to: move.to,
          change_pct: move.from !== null && move.to !== null && move.from > 0 ? round2((move.to - move.from) / move.from) : null,
          days_after: Math.round((Date.parse(move.at) - t0) / DAY_MS),
        })),
      orders_per_day_before: perDay(Math.max(t0 - span, firstRecord), t0),
      orders_per_day_after: perDay(t0, end),
    };
  });

  // Only an event with its whole window behind it, and a market price on both sides, counts toward what to expect.
  const counted = events.filter((event) => event.complete && event.market_change_pct !== null);
  const changes = counted.map((event) => event.market_change_pct!);
  const average = changes.length > 0 ? round2(changes.reduce((sum, value) => sum + value, 0) / changes.length) : null;
  const FLAT = 0.02;
  const ups = changes.filter((value) => value > FLAT).length;
  const downs = changes.filter((value) => value < -FLAT).length;
  const direction: PrecedentReport["expectation"]["direction"] =
    changes.length === 0 ? "unknown" : ups > 0 && downs > 0 ? "mixed" : ups === changes.length ? "up" : downs === changes.length ? "down" : ups + downs === 0 ? "flat" : "mixed";
  // (confidence is set below, once the competitors' own moves are counted)
  const moved = counted.length > 0 ? round2(counted.reduce((sum, event) => sum + new Set(event.competitor_moves.map((move) => move.name)).size, 0) / counted.length) : null;
  // The median is the middle price: it can stand still while several competitors move, so their moves are counted too.
  const sizes = counted.flatMap((event) => event.competitor_moves.flatMap((move) => (move.change_pct === null ? [] : [move.change_pct])));
  const moveSize = sizes.length > 0 ? round2(sizes.reduce((sum, value) => sum + value, 0) / sizes.length) : null;
  const competitorDirection: PrecedentReport["expectation"]["competitor_direction"] =
    sizes.length === 0 ? "none" : sizes.every((value) => value > 0) ? "up" : sizes.every((value) => value < 0) ? "down" : "mixed";

  const agree = direction !== "mixed" && competitorDirection !== "mixed";
  const confidence: PrecedentReport["expectation"]["confidence"] = changes.length === 0 ? "none" : changes.length >= 3 && agree ? "medium" : "low";
  const pending = events.filter((event) => !event.complete).length;
  let summary: string;
  if (events.length === 0) summary = "Nothing has been found on this yet, so there is no earlier event to compare with.";
  else if (counted.length === 0) {
    summary = `No earlier event here has ${filter.windowDays} days behind it and a market price on both sides, so there is nothing to compare with yet.${pending ? ` ${pending} ${pending === 1 ? "is" : "are"} still inside the window.` : ""}`;
  } else {
    const names = [...new Set(counted.flatMap((event) => event.competitor_moves.map((move) => move.name)))];
    const range = changes.length > 1 && Math.min(...changes) !== Math.max(...changes) ? ` (from ${pct(Math.min(...changes))} to ${pct(Math.max(...changes))})` : "";
    const verb = { up: "raised a price", down: "cut a price", mixed: "changed a price", none: "" }[competitorDirection];
    summary =
      `In the ${filter.windowDays} days after ${counted.length} earlier event${counted.length === 1 ? "" : "s"} like this, ` +
      (direction === "flat" ? "the market's median price did not move" : `the market's median price moved ${pct(average!)} on average${range}`) +
      (names.length > 0
        ? `, and ${names.length} competitor${names.length === 1 ? "" : "s"} ${verb}${moveSize !== null ? `, by ${pct(moveSize)} on average` : ""}: ${names.join(", ")}.`
        : ", and no competitor changed a price.") +
      (confidence === "medium" ? " The events agree, which is a pattern, not a promise." : ` ${counted.length === 1 ? "One event is" : `${counted.length} events are`} too few to expect the same again.`) +
      " What followed an event was not necessarily caused by it.";
  }

  return {
    schema_version: "operate-precedents/v1",
    company_id: company.company_id,
    currency: company.currency,
    topic_id: filter.topic_id ?? null,
    area: filter.topic_id ? (company.topics?.find((topic) => topic.topic_id === filter.topic_id)?.area ?? null) : (filter.area ?? null),
    window_days: filter.windowDays,
    events: events.reverse(),
    expectation: { direction, market_change_pct: average, competitors_moved: moved, competitor_direction: competitorDirection, competitor_change_pct: moveSize, based_on: counted.length, confidence },
    summary,
  };
}
