import type Anthropic from "@anthropic-ai/sdk";
import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadConfig, type ResearchConfigOverrides } from "../src/config";
import { parseIdeaProfile, type EvidenceClass } from "../src/contracts";
import { Findings } from "../src/findings";
import { withQueuedSearches } from "../src/index";
import { readKeenableInput } from "../src/intake";
import { toResearchPlan, withIntakeQueries, type ResearchPlan } from "../src/plan";
import { buildTools, closestCompetitors, currentCoverage, programQueue, runResearch } from "../src/research";
import { BudgetExhaustedError, ResearchSession, type ResearchEvent } from "../src/session";
import { FakeKeenable, hit } from "./helpers";

/**
 * The staged research engine, run without a network and without a model: Keenable is a stand-in that
 * serves canned results, and the model is a script that is handed each stage's brief and tools.
 */

const flatProfile = () => parseIdeaProfile(JSON.parse(readFileSync(new URL("../fixtures/idea-profile.json", import.meta.url), "utf8")));

const query = (evidence_class: EvidenceClass, text: string, language = "en", intent: "discover" | "confirm" | "falsify" = "discover") => ({
  evidence_class,
  query: text,
  language,
  intent,
  claim_ids: [],
});

const plan = (): ResearchPlan =>
  toResearchPlan({
    claims: [
      {
        id: "C1",
        claim: "Small cafés find the existing scheduling tools too expensive",
        decision_check: "differentiation",
        required_evidence: ["complaints from small businesses", "competitor minimum pricing"],
        evidence_classes: ["customer_pain", "pricing"],
        minimum_sources: 2,
        independent_sources_required: 1,
        searchable: true,
      },
      {
        id: "C2",
        claim: "No scheduling tool sold to cafés charges one flat price per location",
        decision_check: "differentiation",
        required_evidence: ["competitor pricing pages"],
        evidence_classes: ["differentiation", "pricing"],
        minimum_sources: 2,
        independent_sources_required: 0,
        searchable: true,
      },
      {
        id: "C3",
        claim: "Café owners would buy from a vendor they have not heard of",
        decision_check: "willingness_to_pay",
        required_evidence: ["customer conversations"],
        evidence_classes: ["willingness_to_pay"],
        minimum_sources: 2,
        independent_sources_required: 2,
        searchable: false,
      },
    ],
    competitor_hypotheses: [{ name: "Beta", why: "named by the founder" }],
    queries: [
      query("competitors", "rota software for cafes"),
      query("competitors", "työvuorosuunnittelu kahvila", "fi"),
      query("competitors", "schemaläggning café", "sv"),
      query("substitutes", "cafe rota whatsapp group"),
      query("market_size", "number of cafes in Finland"),
      query("category", "what cafe owners call rota software"),
      query("pricing", "rota software cost for a small cafe"),
      query("customer_pain", "cafe owners complain about rota software", "en", "confirm"),
      query("customer_size", "average employees per cafe Finland"),
      query("distribution", "how cafes buy software"),
      query("regulation", "Finland shift schedule notice rules"),
    ],
    competitor_queries: [
      { evidence_class: "pricing", template: "{competitor} pricing minimum users", language: "en" },
      { evidence_class: "customer_pain", template: "{competitor} reviews too expensive", language: "en" },
      { evidence_class: "differentiation", template: "{competitor} flat price per location", language: "en" },
      { evidence_class: "pricing", template: "no placeholder here", language: "en" },
    ],
    facts_needed: [],
    stated_difference: "One flat price per location",
    difference_queries: ["rota software flat price per location", "työvuorosuunnittelu kiinteä hinta toimipaikka"],
    reasoning_summary: "",
  });

/** What the stand-in web returns for each search. */
function web(search: string) {
  if (search === "rota software for cafes") return [hit("https://alpha.com", "Alpha", "Alpha: rotas for restaurants"), hit("https://beta.com", "Beta", "Beta: staff scheduling")];
  if (search === "työvuorosuunnittelu kahvila") return [hit("https://gamma.fi", "Gamma", "Gamma: työvuorot kahviloille")];
  if (search.startsWith("työvuorosuunnittelu kiinteä hinta")) return [hit("https://delta.fi/hinnat", "Delta", "Kiinteä hinta 29 € / toimipaikka, ei käyttäjäkohtaisia maksuja")];
  if (search === "number of cafes in Finland") return [hit("https://stat.fi/cafes", "Statistics Finland", "There were 2,662 cafés in Finland in 2025.")];
  if (search.endsWith("reviews too expensive")) {
    const name = search.split(" ")[0]!;
    return [hit(`https://www.reddit.com/r/cafe/${name.toLowerCase()}`, `${name} pricing thread`, `We left ${name}: too expensive for a team of six.`)];
  }
  return [];
}

function setup(overrides: ResearchConfigOverrides = {}, researchPlan = plan()) {
  // The engine is tested at full depth; the product default (scout) is tested in evidence.test.ts.
  const config = loadConfig({ ...overrides, keenable: { budget: 40, depth: "deep", ...overrides.keenable } }, {});
  const events: ResearchEvent[] = [];
  const onEvent = (event: ResearchEvent) => events.push(event);
  const keenable = new FakeKeenable(web);
  const session = new ResearchSession(keenable, config.keenable, onEvent);
  const findings = new Findings(session.ledger, config.coverage, ["Finland"], undefined, config.evidence);
  findings.setStatedDifference(researchPlan.stated_difference);
  findings.setClaims((researchPlan.claims ?? []).map((c) => c.id));
  return { config, events, onEvent, keenable, session, findings, plan: researchPlan };
}

type Tool = { name: string; parse(input: unknown): unknown; run(input: unknown): unknown };
interface Stage {
  /** 1 for the first conversation of the run, 2 for the second, and so on. */
  n: number;
  brief: string;
  /** Calls a tool as the model would. A refusal comes back as text starting with "REFUSED", like the model sees it. */
  call(name: string, input: unknown): Promise<string>;
}

/** A stand-in for the model: each stage's conversation is one call of `script` with that stage's brief and tools. */
function scripted(script: (stage: Stage) => Promise<string | { text: string; stop_reason: string }>) {
  const briefs: string[] = [];
  const client = {
    beta: {
      messages: {
        toolRunner(params: { messages: Array<{ content: string }>; tools: Tool[]; max_iterations: number }) {
          const text = params.messages[0]!.content;
          briefs.push(text);
          const n = briefs.length;
          const call = async (name: string, input: unknown) => {
            const tool = params.tools.find((t) => t.name === name);
            assert.ok(tool, `no tool named ${name}`);
            try {
              return String(await tool.run(tool.parse(input)));
            } catch (error) {
              if (error instanceof ToolError) return `REFUSED: ${String(error.content)}`;
              throw error;
            }
          };
          return {
            async *[Symbol.asyncIterator]() {
              const said = await script({ n, brief: text, call });
              const reply = typeof said === "string" ? { text: said, stop_reason: "end_turn" } : said;
              yield { content: [{ type: "text", text: reply.text }], stop_reason: reply.stop_reason, usage: { input_tokens: 0, output_tokens: 0 } };
            },
          };
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, briefs };
}

const competitor = (name: string, url: string, over: Record<string, unknown> = {}) => ({ name, url, positioning: `${name} does rotas`, sources: [url], ...over });

// --- The program's own searches ------------------------------------------------------------

test("the program searches each stage's kinds of evidence in turn, the least covered first", () => {
  const { session, findings, plan, config } = setup();
  const queue = (stage: "scout" | "validate" | "deep", ran: string[] = []) =>
    programQueue(stage, plan, findings, currentCoverage(session, findings), new Set(ran), config).map((q) => `${q.family}: ${q.query}`);

  // Scout maps the landscape: no prices, reviews or regulations yet. Competitors get two searches a round,
  // so the local-language ones are not crowded out.
  assert.deepEqual(queue("scout"), [
    "competitors: rota software for cafes",
    "competitors: työvuorosuunnittelu kahvila",
    "substitutes: cafe rota whatsapp group",
    "market_size: number of cafes in Finland",
    "category: what cafe owners call rota software",
    "competitors: schemaläggning café",
  ]);
  // A search already made is not made again.
  assert.equal(queue("scout", ["rota software for cafes"]).includes("competitors: rota software for cafes"), false);

  // With competitors found, validation asks about each of them before it searches in general. The one the
  // founder named comes first; a template without {competitor} is dropped.
  findings.recordCompetitor(competitor("Alpha", "https://alpha.com"));
  findings.recordCompetitor(competitor("Beta", "https://beta.com"));
  session.ledger.add("https://alpha.com", { via: "search" });
  session.ledger.add("https://beta.com", { via: "search" });
  findings.recordCompetitor(competitor("Alpha", "https://alpha.com"));
  findings.recordCompetitor(competitor("Beta", "https://beta.com"));
  assert.deepEqual(closestCompetitors(plan, findings, 6).map((c) => c.name), ["Beta", "Alpha"]);
  const validate = queue("validate");
  assert.deepEqual(validate.filter((q) => q.startsWith("pricing")), [
    "pricing: Beta pricing minimum users",
    "pricing: Alpha pricing minimum users",
    "pricing: rota software cost for a small cafe",
  ]);
  assert.ok(validate.includes("differentiation: Alpha flat price per location"));
  assert.ok(validate.includes("customer_pain: Beta reviews too expensive"));
  // What scout left unsearched is taken up; what belongs to the deep stage is not yet.
  assert.ok(validate.includes("competitors: schemaläggning café"));
  assert.equal(validate.some((q) => q.startsWith("distribution") || q.startsWith("regulation")), false);
  assert.ok(queue("deep").includes("regulation: Finland shift schedule notice rules"));

  // A competitor already checked for the difference, or already priced, is not asked about again.
  findings.recordCompetitor(competitor("Alpha", "https://alpha.com", { offers_difference: { answer: "no", quote: null, source: "https://alpha.com" } }));
  assert.equal(queue("validate").includes("differentiation: Alpha flat price per location"), false);
  assert.ok(queue("validate").includes("differentiation: Beta flat price per location"));
});

// --- Stage budgets --------------------------------------------------------------------------

test("a stage can spend its own share of the budget and no more", async () => {
  const { session, findings, config, onEvent } = setup();
  session.beginStage("scout", 3);
  assert.deepEqual([session.unitsLeft, session.unitsLeftInAll, session.stage], [3, 40, "scout"]);
  for (const q of ["a", "b", "c"]) await session.search(q, {}, { family: "competitors" });
  await assert.rejects(session.search("d"), BudgetExhaustedError);

  // The model is told it is the stage that is out of budget, not the run.
  const search = buildTools(session, findings, config, onEvent).find((t) => t.name === "web_search") as unknown as { run(input: unknown): Promise<string> };
  await assert.rejects(search.run({ query: "e", family: "pricing" }), (error: unknown) => {
    assert.ok(error instanceof ToolError);
    assert.match(String(error.content), /budget of this stage is used up.*the next one has its own budget/s);
    assert.match(String(error.content), /budget: 0 units left in the scout stage, 37 of 40 in all/);
    return true;
  });

  // The next stage gets what the first left, on top of its own share.
  session.beginStage("validate", 20);
  assert.equal(session.unitsLeft, 17);
  assert.deepEqual(session.yields.searches.map((s) => s.stage), ["scout", "scout", "scout"]);
});

// --- The unknowns queue ----------------------------------------------------------------------

test("an unknown stays open as a question, and 'no page holds it' is believed only after searching", async () => {
  const { session, findings, config, onEvent } = setup();
  const tools = buildTools(session, findings, config, onEvent) as unknown as Tool[];
  const call = async (name: string, input: unknown) => {
    const tool = tools.find((t) => t.name === name)!;
    try {
      return String(await tool.run(tool.parse(input)));
    } catch (error) {
      return `REFUSED: ${error instanceof ToolError ? String(error.content) : String(error)}`;
    }
  };

  assert.match(await call("note_unknown", { fact: "Notice period for rota changes in Finland", evidence_class: "regulation", searchable: true }), /Noted as unknown \(U1\)/);
  // Not searched yet: it cannot be written off.
  assert.match(
    await call("note_unknown", { fact: "How cafés buy software", evidence_class: "distribution", searchable: false }),
    /^REFUSED: Rejected: only 0 searches for distribution so far\. Search it from 2 different angles/,
  );
  assert.equal(findings.openQuestions.length, 1);

  await call("web_search", { query: "how cafes buy software", family: "distribution" });
  await call("web_search", { query: "pos marketplace scheduling apps", family: "distribution" });
  assert.match(await call("note_unknown", { fact: "How cafés buy software", evidence_class: "distribution", searchable: false }), /Noted as unknown \(U2\)/);
  assert.deepEqual([...findings.notSearchable()], ["distribution"]);
  assert.equal(currentCoverage(session, findings).find((c) => c.evidence_class === "distribution")!.status, "not_searchable");
  // What only a customer can answer needs no search to be noted as such.
  assert.match(await call("note_unknown", { fact: "Whether owners trust a new vendor", evidence_class: null, searchable: false }), /U3/);

  // Found later: the question is closed and no longer listed as unknown.
  assert.match(await call("resolve_unknown", { id: "U1" }), /U1 is no longer open/);
  assert.deepEqual(findings.unknowns, ["How cafés buy software", "Whether owners trust a new vendor"]);
  assert.match(await call("resolve_unknown", { id: "U9" }), /^REFUSED: Rejected: no open question has the id U9\. The open ones are: U2, U3/);
});

// --- The whole run ---------------------------------------------------------------------------

test("the research runs scout, validation and deep, each briefed on what the one before left open", async () => {
  const { config, events, onEvent, keenable, session, findings, plan } = setup();

  const model = scripted(async ({ n, brief, call }) => {
    if (n === 1) {
      assert.match(brief, /^Stage 1 of 3: scout\./);
      assert.match(brief, /This stage has 4 budget units and 8 turns\./);
      // The claims are put before the model with what each needs.
      assert.match(brief, /"id": "C1",\n\s+"claim": "Small cafés find the existing scheduling tools too expensive"/);
      assert.match(brief, /"so_far": "nothing recorded"/);
      // The searches for who already offers the difference, then the scout searches, with what they found.
      assert.match(brief, /Search: työvuorosuunnittelu kiinteä hinta toimipaikka\n\[1\] Delta\nhttps:\/\/delta\.fi\/hinnat/);
      assert.match(brief, /Search \(competitors, fi\): työvuorosuunnittelu kahvila\n\[1\] Gamma/);
      assert.match(brief, /Search \(market size, en\): number of cafes in Finland/);
      // What the program did not get to is left to the model.
      assert.match(brief, /Searches the plan holds that the program has not run.*\n- \[category wording, en\] what cafe owners call rota software/s);
      assert.doesNotMatch(brief, /Evidence so far/);

      await call("record_competitor", competitor("Alpha", "https://alpha.com"));
      await call("record_competitor", competitor("Beta", "https://beta.com"));
      await call("record_competitor", competitor("Gamma", "https://gamma.fi"));
      const delta = await call(
        "record_competitor",
        competitor("Delta", "https://delta.fi", {
          sources: ["https://delta.fi/hinnat"],
          pricing: { model: "subscription", tiers: [{ name: "Perus", price: 29, currency: "EUR", billing_period: "monthly", unit: "per toimipaikka" }], source: "https://delta.fi/hinnat" },
          offers_difference: { answer: "yes", quote: "Kiinteä hinta 29 € / toimipaikka", source: "https://delta.fi/hinnat" },
        }),
      );
      assert.match(delta, /Recorded competitor "Delta"/);
      assert.match(delta, /still open: .*customer pain \(none\).* \| budget: 4 units left in the scout stage, 34 of 40 in all \| turn 0 of 8\]$/);
      return "Scout: four products found, one of which already sells a flat price per location.";
    }

    if (n === 2) {
      assert.match(brief, /^Stage 2 of 3: validation\./);
      // The per-competitor searches, the founder's named competitor first, and only for what each still lacks.
      assert.match(brief, /Search \(pricing, en\): Beta pricing minimum users/);
      assert.match(brief, /Search \(customer pain, en\): Beta reviews too expensive\n\[1\] Beta pricing thread\nhttps:\/\/www\.reddit\.com\/r\/cafe\/beta/);
      // Whether each known product offers the difference is searched too, and filed with the searches for who offers it.
      assert.match(brief, /Searches already run for products that already offer the founder's stated difference.*Search: Alpha flat price per location\nNo results\./s);
      assert.doesNotMatch(brief, /Delta pricing minimum users|Delta flat price per location/);
      // Where the evidence stands and what the searching has yielded.
      assert.match(brief, /- competitors: medium, covered\. 4 recorded, 5 asked for\./);
      assert.match(brief, /- customer pain: none, open\. nothing recorded\./);
      assert.match(brief, /- founder's difference: 4 searches, 1 new sites, 0 pages read, 1 facts recorded \(4 units per fact\) \[returning the same pages\]/);
      assert.match(brief, /"offers_difference": "yes"/);

      // A buyer complaining about price supports C1; a vendor already selling the flat price contradicts C2.
      const complaint = (name: string) =>
        call("record_signal", {
          kind: "competitor_weakness",
          claim: `A café owner left ${name} over its price.`,
          subject: name,
          claims: [{ id: "C1", stance: "supports" }, { id: "C9", stance: "supports" }],
          publisher: "buyer_or_user",
          source: `https://www.reddit.com/r/cafe/${name.toLowerCase()}`,
          quote: `We left ${name}: too expensive for a team of six.`,
        });
      assert.match(await complaint("Beta"), /Recorded signal\. Not tied to C9: no claim of the brief has that id\./);
      // A search the plan holds and the program did not get to: the model makes it.
      assert.match(brief, /- \[customer pain, en\] Alpha reviews too expensive/);
      await call("web_search", { query: "Alpha reviews too expensive", family: "customer_pain" });
      assert.match(await complaint("Alpha"), /Recorded signal/);
      await call("record_signal", {
        kind: "other",
        claim: "Delta already charges one flat price per location.",
        subject: "Delta",
        claims: [{ id: "C2", stance: "contradicts" }],
        publisher: "media",
        source: "https://delta.fi/hinnat",
        quote: "Kiinteä hinta 29 € / toimipaikka",
      });
      await call("record_customer_count", {
        segment: "cafés",
        match: "target_segment",
        geography: "Finland",
        count: 2662,
        year: 2025,
        kind: "official_statistic",
        source: "https://stat.fi/cafes",
        quote: "There were 2,662 cafés in Finland in 2025.",
      });
      await call("note_unknown", { fact: "How many people work at a typical Finnish café", evidence_class: "customer_size", searchable: true });
      return "Validation: buyers complain about price; Delta already sells the flat price.";
    }

    if (n === 3) {
      assert.match(brief, /^Stage 3 of 3: deep\./);
      assert.match(brief, /"id": "C1",[^}]*"so_far": "supported: 2 for, 0 against"/s);
      assert.match(brief, /"id": "C2",[^}]*"so_far": "contradicted: 0 for, 1 against"/s);
      assert.match(brief, /- U1 \[customer size, searchable\] How many people work at a typical Finnish café/);
      assert.match(brief, /Search \(regulation, en\): Finland shift schedule notice rules\nNo results\./);
      // The model looks once more for each of two kinds and finds nothing.
      await call("web_search", { query: "kahvila työntekijöiden määrä keskimäärin", family: "customer_size" });
      await call("web_search", { query: "työvuoroluettelo muutos ilmoitusaika laki", family: "regulation" });
      return "Deep: nothing more found on customer size or regulation.";
    }

    assert.match(brief, /^Second pass of the deep stage, for the kinds of evidence still listed as open\. Stage 3 of 3: deep\./);
    // What the first pass searched out is marked, so it is not tried the same way again.
    assert.match(brief, /- regulation: none, exhausted\./);
    assert.match(brief, /- regulation: 2 searches, .* \[exhausted\]/);
    return "Second pass: nothing to add.";
  });

  const outcome = await runResearch(model.client, config, { profile: flatProfile(), plan, session, findings }, onEvent);

  assert.deepEqual(outcome.stages.map((s) => [s.stage, s.pass]), [["scout", 1], ["validate", 1], ["deep", 1], ["deep", 2]]);
  assert.equal(outcome.summary, "Second pass: nothing to add.");

  // Scout: the two searches for the difference, then four of the scout kinds, within 60% of its ten units.
  const [scout, validate, deep] = outcome.stages;
  assert.deepEqual([scout!.units_available, scout!.program_searches, scout!.units_used, scout!.records_accepted], [10, 6, 6, 4]);
  assert.deepEqual(outcome.differenceSearches.map((s) => s.query), ["rota software flat price per location", "työvuorosuunnittelu kiinteä hinta toimipaikka"]);
  // Validation got its own share plus what scout left, and the program used under half of it on its own searches.
  assert.equal(validate!.units_available, 20);
  assert.equal(validate!.program_searches, 9);
  assert.deepEqual([deep!.model_searches, deep!.exhausted.includes("regulation")], [2, true]);
  assert.ok(session.unitsUsed <= 40);
  assert.equal(new Set(keenable.searchCalls.map((c) => c.query)).size, keenable.searchCalls.length, "no search is made twice");

  // Every search is on record with its stage, who made it, what it was for and what came of it.
  const yields = session.yields.searches;
  assert.deepEqual([...new Set(yields.map((s) => s.stage))], ["scout", "validate", "deep"]);
  const reviews = yields.find((s) => s.query === "Beta reviews too expensive")!;
  assert.deepEqual([reviews.family, reviews.by, reviews.stage, reviews.new_urls, reviews.facts], ["customer_pain", "program", "validate", 1, 1]);

  // Where the evidence stood at the end, and why the research stopped.
  const status = Object.fromEntries(outcome.coverage.map((c) => [c.evidence_class, `${c.level} ${c.status}`]));
  assert.equal(status.customer_pain, "medium covered");
  assert.equal(status.market_size, "strong covered");
  assert.equal(status.regulation, "unknown exhausted");
  assert.equal(status.differentiation, "weak open");
  assert.equal(outcome.stopReason, "stopped");

  // Each stage is announced when it starts, and again with what it did when it ends.
  const announced = events.filter((e) => e.type === "stage");
  assert.deepEqual(announced.filter((e) => !e.result).map((e) => [e.stage, e.pass ?? 1]), [["scout", 1], ["validate", 1], ["deep", 1], ["deep", 2]]);
  assert.deepEqual(announced.filter((e) => e.result).map((e) => [e.stage, e.result!.records, e.result!.stop_reason]), [
    ["scout", 4, "end_turn"],
    ["validate", 5, "end_turn"],
    ["deep", 0, "end_turn"],
    ["deep", 0, "end_turn"],
  ]);
});

test("a run set to stop after the scout stage does only that, and says so", async () => {
  const { config, onEvent, session, findings, plan } = setup({ keenable: { depth: "scout" } });
  const model = scripted(async () => "Scout only.");
  const outcome = await runResearch(model.client, config, { profile: flatProfile(), plan, session, findings }, onEvent);
  assert.deepEqual(outcome.stages.map((s) => s.stage), ["scout"]);
  assert.equal(outcome.stopReason, "depth");
  assert.ok(session.unitsUsed <= 10);
  assert.equal(model.briefs.length, 1);
});

test("the deep stage is skipped when nothing is open", async () => {
  // Every kind of evidence counts as covered with nothing recorded when no minimum is asked: an empty matrix.
  const none = { facts: 0, independent: 0 };
  const targets = Object.fromEntries(
    ["customer_pain", "substitutes", "willingness_to_pay", "customer_size", "distribution", "regulation", "category"].map((k) => [k, { covered: none, strong: none }]),
  );
  const bare: ResearchPlan = { ...plan(), claims: [], stated_difference: null, difference_queries: [] };
  const { config, onEvent, session, findings } = setup(
    { coverage: { minCompetitors: 0, minCompetitorsWithPricing: 0, minMarketSizeFigures: 0 }, evidence: { targets } as ResearchConfigOverrides["evidence"] },
    bare,
  );
  const model = scripted(async ({ call }) => {
    await call("record_customer_count", {
      segment: "cafés",
      match: "target_segment",
      geography: "Finland",
      count: 2662,
      year: 2025,
      kind: "official_statistic",
      source: "https://stat.fi/cafes",
      quote: "There were 2,662 cafés in Finland in 2025.",
    });
    return "Done.";
  });
  const outcome = await runResearch(model.client, config, { profile: flatProfile(), plan: bare, session, findings }, onEvent);
  assert.deepEqual(outcome.stages.map((s) => s.stage), ["scout", "validate"]);
  assert.equal(outcome.stopReason, "covered");
});

test("block A's queued searches run first, as written, and are paid on top of the scout stage's share", async () => {
  const intake = readKeenableInput(JSON.parse(readFileSync(new URL("../fixtures/keenable-input.json", import.meta.url), "utf8")));
  const researchPlan = withIntakeQueries(plan(), intake);
  const config = withQueuedSearches(loadConfig({ keenable: { budget: 40, depth: "scout" } }, {}), intake);
  assert.deepEqual([config.keenable.budget, config.keenable.queuedSearches], [49, 9]);

  const keenable = new FakeKeenable(web);
  const session = new ResearchSession(keenable, config.keenable);
  const findings = new Findings(session.ledger, config.coverage, ["Finland"], undefined, config.evidence);
  findings.setStatedDifference(researchPlan.stated_difference);
  const model = scripted(async ({ brief }) => {
    // Scout's ten units, plus the nine block A queued.
    assert.match(brief, /This stage has 4 budget units and 8 turns\./);
    assert.match(brief, /Search \(pricing\): 7shifts official pricing/);
    return "Scout done.";
  });
  const outcome = await runResearch(model.client, config, { profile: flatProfile(), plan: researchPlan, session, findings });

  // The bundle's nine, in the planner's order, before anything of block B's own.
  assert.deepEqual(keenable.searchCalls.slice(0, 9).map((c) => c.query), intake.queries.map((q) => q.query));
  const [scout] = outcome.stages;
  // Then the two searches for the founder's difference and four from the plan: 60% of scout's own ten units.
  assert.deepEqual([scout!.units_available, scout!.program_searches, scout!.units_used], [19, 15, 15]);
  // Each is filed under the kind of evidence block A's planner meant it for.
  assert.deepEqual(
    session.yields.searches.slice(0, 6).map((s) => [s.family, s.by]),
    [["competitors", "program"], ["pricing", "program"], ["substitutes", "program"], ["market_size", "program"], ["willingness_to_pay", "program"], ["category", "program"]],
  );
});

test("a stage the model ends without a word or a tool call is asked for once more, and gives up on nothing", async () => {
  const { config, onEvent, session, findings, plan } = setup({ keenable: { depth: "scout" } });
  const model = scripted(async ({ n, brief, call }) => {
    if (n === 1) return "";
    assert.match(brief, /Your previous reply at this stage was empty or was cut off at the length limit, so nothing in it was kept\. Work in small steps/);
    await call("record_competitor", competitor("Alpha", "https://alpha.com"));
    return "Scout: one product found.";
  });
  const outcome = await runResearch(model.client, config, { profile: flatProfile(), plan, session, findings }, onEvent);
  const [scout] = outcome.stages;
  assert.deepEqual([scout!.attempts, scout!.turns, scout!.records_accepted, scout!.summary], [2, 2, 1, "Scout: one product found."]);
  assert.equal(model.briefs.length, 2);

  // Empty both times: the stage is recorded as it was, and its unread searches mark nothing as searched out.
  const silent = setup({ keenable: { depth: "scout" }, evidence: { giveUpAfter: { competitors: 1, differentiation: 1, substitutes: 1, market_size: 1, category: 1 } } as ResearchConfigOverrides["evidence"] });
  const mute = scripted(async () => "");
  const nothing = await runResearch(mute.client, silent.config, { profile: flatProfile(), plan: silent.plan, session: silent.session, findings: silent.findings });
  assert.deepEqual([nothing.stages[0]!.attempts, nothing.stages[0]!.records_accepted, nothing.stages[0]!.exhausted], [2, 0, []]);
  assert.equal(nothing.coverage.find((c) => c.evidence_class === "competitors")!.status, "open");
});

test("a stage whose reply is cut off at the length limit is taken up again, briefed on what was recorded before the cut", async () => {
  const { config, onEvent, session, findings, plan } = setup({ keenable: { depth: "scout" } });
  const model = scripted(async ({ n, brief, call }) => {
    if (n === 1) {
      await call("record_competitor", competitor("Alpha", "https://alpha.com"));
      // The next reply tried to record twenty competitors at once and ran out of room.
      return { text: "", stop_reason: "max_tokens" };
    }
    assert.match(brief, /This stage has 4 budget units and 7 turns\./);
    assert.match(brief, /"name": "Alpha"/);
    assert.match(brief, /Work in small steps: at most six tool calls in a reply/);
    await call("record_competitor", competitor("Beta", "https://beta.com"));
    return "Scout: two products found.";
  });
  const outcome = await runResearch(model.client, config, { profile: flatProfile(), plan, session, findings }, onEvent);
  const [scout] = outcome.stages;
  assert.deepEqual([scout!.attempts, scout!.records_accepted, scout!.stop_reason, scout!.summary], [2, 2, "end_turn", "Scout: two products found."]);
  assert.deepEqual(findings.competitors.map((c) => c.name), ["Alpha", "Beta"]);
});
