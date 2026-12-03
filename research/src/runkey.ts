import { createHash } from "node:crypto";
import type { IdeaProfile, MarketReport } from "./contracts";

/**
 * What a run is found again by: the confirmed profile, block A's plan if it
 * supplied one, and the earlier round's report. The same inputs give the same
 * key, whatever the order of their JSON keys.
 */

function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => [key, ordered(record[key])]),
    );
  }
  return value;
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(ordered(value))).digest("hex");

export function runKey(profile: IdeaProfile, intakePlanId: string | null = null, previous?: MarketReport): string {
  return digest({ profile, plan: intakePlanId, previous: previous ? digest(previous) : null }).slice(0, 32);
}
