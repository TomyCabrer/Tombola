import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { defaultConfig } from "../src/config";
import { NotConfirmedError, parseIdeaProfile } from "../src/contracts";
import { Findings } from "../src/findings";
import { prepareProfile, withQueuedSearches } from "../src/index";
import { IntakePlanError, fromIdeaProfileV1, readKeenableInput } from "../src/intake";
import { EvidenceLedger } from "../src/ledger";
import { withIntakeQueries } from "../src/plan";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));
const flat = () => load("idea-profile.json");
const v1 = () => load("idea-profile-v1.json");
const bundle = () => load("keenable-input.json");

const known = (value: unknown) => ({ status: "known", value, provenance: [{ source: "founder_answer", evidence_ids: [], confidence: 1 }] });
const unknown = (value: unknown = null) => ({ status: "unknown", value, provenance: [] });

/** The smallest confirmed idea-profile/v1, in the shape of the input branch's examples. */
const minimalV1 = (fields: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  schema_version: "idea-profile/v1",
  id: "crate-signal",
  status: "confirmed",
  website_url: null,
  fields,
  confirmation: { confirmed_by_user: true, confirmed_at: "2026-12-03T10:00:00Z", playback: "Warehouse handover software.", corrections: [] },
  ...over,
});

test("an idea-profile/v1 reads into the same profile as the flat shape", () => {
  const fromV1 = parseIdeaProfile(v1());
  const fromFlat = parseIdeaProfile(flat());
  for (const key of ["name", "one_liner", "problem", "current_alternative", "business_model_guess", "stage"] as const) {
    assert.equal(fromV1[key], fromFlat[key], key);
  }
  assert.deepEqual(fromV1.unit_costs, fromFlat.unit_costs);
  assert.deepEqual(fromV1.founder_expectations, fromFlat.founder_expectations);
  assert.equal(fromV1.target_customer.segment, "smb");
  assert.deepEqual(fromV1.target_customer.geography, ["Finland", "Sweden", "Germany"]);
  assert.equal(fromV1.confirmed_by_user, true);
  assert.equal(fromV1.round, 1);
});

test("what the flat shape has no field for is kept under its own name", () => {
  const profile = parseIdeaProfile(v1());
  assert.match(String(profile.differentiation), /owner only approves/);
  assert.match(String(profile.solution), /swap shifts/);
  assert.equal(profile.target_customer.description, "Owners of independent cafes");
  assert.equal(profile.profile_id, "shiftswap");
  assert.equal(profile.source_schema, "idea-profile/v1");
  assert.match(String(profile.confirmed_playback), /ShiftSwap/);
});

test("only known fields are facts; unknown ones are left out", () => {
  const profile = parseIdeaProfile(v1());
  assert.equal("pricing_signal" in profile, false);
  assert.equal("funding_status" in profile, false);
  assert.equal("uncertain_fields" in profile, false);
});

test("a field that is neither known nor unknown is shown as uncertain, never used as a fact", () => {
  const profile = parseIdeaProfile(
    minimalV1({
      solution: known("warehouse handover software"),
      revenue_goal: { status: "uncertain", value: "GBP 5k a month", provenance: [] },
      target_customer: { status: "uncertain", value: { segment: "enterprise", geography: ["United Kingdom"] }, provenance: [] },
    }),
  );
  assert.equal(profile.founder_expectations.revenue_goal, "");
  assert.equal(profile.target_customer.segment, "");
  assert.deepEqual(profile.target_customer.geography, []);
  assert.deepEqual(profile.uncertain_fields, {
    revenue_goal: "GBP 5k a month",
    target_customer: { segment: "enterprise", geography: ["United Kingdom"] },
  });
});

test("without a one-liner the solution says what the product is", () => {
  const profile = parseIdeaProfile(
    minimalV1({ name: known("Crate Signal"), solution: known("warehouse handover software"), one_liner: unknown(), business_model: known("per-site subscription") }),
  );
  assert.equal(profile.one_liner, "warehouse handover software");
  assert.equal("solution" in profile, false);
  assert.equal(profile.business_model_guess, "per-site subscription");
  assert.deepEqual(profile.unit_costs, []);
});

test("an idea-profile/v1 that is not confirmed is refused", () => {
  const fields = { solution: known("warehouse handover software") };
  assert.throws(() => parseIdeaProfile(minimalV1(fields, { status: "interviewing" })), NotConfirmedError);
  assert.throws(
    () => parseIdeaProfile(minimalV1(fields, { confirmation: { confirmed_by_user: false, confirmed_at: null } })),
    NotConfirmedError,
  );
});

test("a unit cost block B cannot compute with becomes a note, not a number", () => {
  const raw = fromIdeaProfileV1(
    minimalV1({
      solution: known("x"),
      unit_costs: known([{ driver: "inference", cost_per_unit: 0.002, unit: "request" }, "about 3 euros of SMS per location", { driver: "hosting" }]),
    }),
  );
  assert.deepEqual(raw.unit_costs, [{ driver: "inference", cost_per_unit: 0.002, unit: "request", currency: "USD" }]);
  assert.deepEqual(raw.unit_cost_notes, ["about 3 euros of SMS per location", '{"driver":"hosting"}']);
});

test("the round of a profile that states none follows the previous result, or the option", () => {
  assert.equal(prepareProfile(v1()).round, 1);
  assert.equal(prepareProfile(v1(), { round: 3 }).round, 3);
  assert.equal(prepareProfile(v1(), { previous: { report: {} as never, decision: { round: 1 } } }).round, 2);
  // A profile that states its round keeps it.
  assert.equal(prepareProfile({ ...flat(), round: 2 }, { round: 3 }).round, 2);
  assert.equal(prepareProfile({ ...v1(), round: 2 }).round, 2);
});

test("a keenable-input bundle gives its searches in order, in block B's terms", () => {
  const plan = readKeenableInput(bundle());
  assert.equal(plan.profile_id, "shiftswap");
  assert.equal(plan.subject.name, "ShiftSwap");
  assert.equal(plan.queries.length, 9);
  assert.deepEqual(
    plan.queries.slice(0, 5).map((q) => [q.id, q.family, q.purpose]),
    [
      ["q01", "direct", "competitors"],
      ["q02", "pricing", "pricing"],
      ["q03", "indirect", "competitors"],
      ["q04", "market", "market_size"],
      ["q05", "demand", "willingness_to_pay"],
    ],
  );
  assert.equal(plan.queries[1]!.query, "7shifts official pricing");
  assert.match(plan.queries[0]!.looking_for, /vendors/i);
  // Each search says which kind of evidence it is for, in block B's own terms.
  assert.deepEqual(plan.queries.slice(0, 6).map((q) => q.evidence_class), ["competitors", "pricing", "substitutes", "market_size", "willingness_to_pay", "category"]);
  // All six of the planner's coverage criteria are counted.
  assert.deepEqual(plan.coverage, {
    minCompetitors: 5,
    minCompetitorsWithPricing: 3,
    minSubstitutes: 1,
    minMarketSizeFigures: 1,
    minPaymentObservations: 1,
    minCategorySources: 2,
  });
  assert.deepEqual(plan.criteria_not_counted, []);
  assert.deepEqual(plan.budget, { max_searches: 12, reserved_followups: 3, max_fetches: 12, results_per_search: 5 });
});

test("a bundle's queries follow priority, and unusable ones are skipped", () => {
  const plan = readKeenableInput({
    schema_version: "keenable-input/v1",
    plan_id: "p1",
    plan: { subject: { name: { text: "Acme" }, website_origin: "https://www.acme.io" }, coverage: { criteria: [{ metric: "distinct_verified_competitors", minimum: 3 }] } },
    queries: [
      { id: "b", priority: 2, family: "pricing", search: { query: "second" } },
      { id: "a", priority: 1, family: "direct", search: { query: "first" } },
      { id: "c", priority: 3, family: "astrology", search: { query: "unknown family" } },
      { id: "d", priority: 4, family: "direct", search: { query: "FIRST" } },
      { id: "e", priority: 5, family: "market" },
    ],
  });
  assert.deepEqual(plan.queries.map((q) => q.id), ["a", "b"]);
  assert.deepEqual(plan.subject, { name: "Acme", website_origin: "https://www.acme.io" });
  assert.deepEqual(plan.coverage, { minCompetitors: 3 });
  assert.equal(plan.budget, null);
});

test("something that is not a keenable-input bundle is refused with a clear message", () => {
  assert.throws(() => readKeenableInput(v1()), IntakePlanError);
  assert.throws(() => readKeenableInput({ schema_version: "keenable-input/v1" }), IntakePlanError);
});

test("queued searches go ahead of the model's own, without repeats", () => {
  const intake = readKeenableInput(bundle());
  const plan = withIntakeQueries(
    {
      competitor_hypotheses: [],
      queries: [
        { purpose: "pricing", query: "7Shifts  official pricing" },
        { purpose: "market_size", query: "number of cafes in Finland" },
      ],
      facts_needed: [],
      stated_difference: null,
      reasoning_summary: "",
    },
    intake,
  );
  assert.equal(plan.queries.length, 10);
  assert.equal(plan.queries[0]!.id, "q01");
  assert.equal(plan.queries[9]!.query, "number of cafes in Finland");
  assert.equal(plan.queries[9]!.id, undefined);
  assert.equal(plan.intake?.queries_queued, 9);
  assert.equal(plan.intake?.plan_id, intake.plan_id);
});

test("the founder's own product is never recorded as a competitor", () => {
  const ledger = new EvidenceLedger();
  for (const url of ["https://app.acme.io/pricing", "https://other.com", "https://acme-tools.com"]) {
    ledger.add(url, { via: "search" }, { shown: "text", page: "text" });
  }
  const findings = new Findings(ledger, defaultConfig.coverage, [], { names: ["Acme"], sites: ["acme.io"] });
  const record = (name: string, url: string) => findings.recordCompetitor({ name, url, positioning: "p", sources: [url] });

  const byName = record("acme", "https://other.com");
  assert.equal(byName.ok, false);
  assert.match(byName.message, /founder's own product/);
  assert.equal(record("Acme App", "https://app.acme.io/pricing").ok, false);
  assert.equal(findings.competitors.length, 0);

  // Another company that shares the name can still be recorded, told apart by its domain.
  assert.equal(record("Acme (acme-tools.com)", "https://acme-tools.com").ok, true);
  assert.equal(record("Other", "https://other.com").ok, true);
  assert.equal(findings.competitors.length, 2);
});

test("block A's queued searches are paid on top of block B's budget", () => {
  const intake = readKeenableInput(bundle());
  assert.equal(withQueuedSearches(defaultConfig, intake).keenable.budget, defaultConfig.keenable.budget + 9);
  assert.equal(withQueuedSearches(defaultConfig, undefined).keenable.budget, defaultConfig.keenable.budget);
  // Never more than the bundle's own search allowance.
  const tight = { ...intake, budget: { max_searches: 4, reserved_followups: 0, max_fetches: 4, results_per_search: 5 } };
  assert.equal(withQueuedSearches(defaultConfig, tight).keenable.budget, defaultConfig.keenable.budget + 4);
  assert.equal(withQueuedSearches(defaultConfig, intake).keenable.queuedSearches, 9);
  assert.equal(defaultConfig.keenable.budget, 100);
});
