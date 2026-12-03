import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BlockBResult } from "./index";
import { runKey } from "./runkey";
import type { ResearchEvent } from "./session";

export { runKey } from "./runkey";

/**
 * Saved runs, so the same idea is not researched twice. A run takes minutes
 * and costs about a dollar; a saved one is replayed in seconds for nothing,
 * which is what makes a live demo and frontend work possible without a key.
 *
 * A run is found again by what went into it: the confirmed profile, block A's
 * plan if it supplied one, and the earlier round's report.
 */

/**
 * The key a saved result is found under: the one the run recorded, or, for a result saved before runs
 * recorded it, the key of a first round. Such a result of a later round cannot say which report it started
 * from, so it is not found again.
 */
export function keyOfResult(result: BlockBResult): string | null {
  if (typeof result.trace?.run_key === "string") return result.trace.run_key;
  return result.decision?.round === 1 ? runKey(result.profile, result.plan.intake?.plan_id ?? null) : null;
}

export interface SavedRun {
  result: BlockBResult;
  /** Where the run was read from, for telling the founder it is a replay. */
  from: string;
}

export class RunCache {
  private readonly runs = new Map<string, SavedRun>();

  /**
   * @param dir Where new runs are saved and found again. null keeps them in memory only.
   * @param seeds Folders of results to offer as well, such as `examples/`. Never written to.
   */
  constructor(
    private readonly dir: string | null,
    seeds: string[] = [],
  ) {
    for (const folder of [...seeds, ...(dir ? [dir] : [])]) this.load(folder);
  }

  private load(folder: string): void {
    let names: string[];
    try {
      names = readdirSync(folder).filter((name) => name.endsWith(".json"));
    } catch {
      return;
    }
    for (const name of names) {
      try {
        const result = JSON.parse(readFileSync(join(folder, name), "utf8")) as BlockBResult;
        const key = result?.profile && result.plan && result.report && result.decision ? keyOfResult(result) : null;
        if (key) this.runs.set(key, { result, from: join(folder, name) });
      } catch {
        // Not a result file: skip it.
      }
    }
  }

  get(key: string): SavedRun | undefined {
    return this.runs.get(key);
  }

  put(key: string, result: BlockBResult): void {
    let from = "this session";
    if (this.dir) {
      try {
        mkdirSync(this.dir, { recursive: true });
        from = join(this.dir, `${key}.json`);
        writeFileSync(from, JSON.stringify(result, null, 2));
      } catch {
        from = "this session";
      }
    }
    this.runs.set(key, { result, from });
  }

  get size(): number {
    return this.runs.size;
  }
}

/**
 * The events a saved run can be replayed with. They are rebuilt from the
 * result, so they show what the run found in the order of its steps, not the
 * order things happened in, and only the searches and pages the result names.
 * The run's true totals are in `trace.keenable`.
 */
export function eventsFromResult(result: BlockBResult): ResearchEvent[] {
  const { plan, report, trace } = result;
  const events: ResearchEvent[] = [{ type: "step", step: "plan" }, { type: "step", step: "research" }];
  for (const query of plan.queries.slice(0, trace.keenable.searches || plan.queries.length)) {
    events.push({ type: "search", query: query.query, results: 0, cached: false });
  }
  const read = trace.evidence.filter((entry) => entry.via === "fetch").map((entry) => entry.url);
  for (let at = 0; at < read.length; at += 3) events.push({ type: "read", urls: read.slice(at, at + 3), question: "" });
  for (const competitor of report.competitors) events.push({ type: "record", kind: "competitor", label: competitor.name });
  for (const count of report.customer_counts ?? []) {
    events.push({ type: "record", kind: "customer_count", label: `${count.count} ${count.segment} in ${count.geography}` });
  }
  for (const figure of report.market_size) {
    events.push({ type: "record", kind: "market_size", label: `${figure.metric} ${figure.value} ${figure.currency} (${figure.year})` });
  }
  for (const signal of report.signals) events.push({ type: "record", kind: "signal", label: signal.claim });
  events.push({ type: "step", step: "report" }, { type: "step", step: "decision" });
  return events;
}
