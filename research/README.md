# Block B · Research and decision

Takes a founder's confirmed idea and returns a sourced market report and a verdict on whether to keep building.

- **In:** the confirmed idea profile from block A, as a JSON file or over HTTP. Both of block A's shapes are read: the flat profile of the project README and `idea-profile/v1`.
- **Out:** one JSON with the market report, the verdict and the evidence behind both. A "build" verdict can be handed straight to block C.
- **One run:** by default the scout stage only: about 5 minutes, about $1.50 of Claude usage and about 25 Keenable requests. The full research (`--depth deep` or `RESEARCH_DEPTH=deep`) runs three stages: about 12 minutes, about $4 and about 100 requests, which is at the integration branch's 12-minute limit. A saved run is replayed in seconds for nothing.

The spec is in the [product spec, §3 B](../docs/SPEC.md). Full real outputs are in [`examples/`](examples/README.md).

| You are working on | Read |
|--------------------|------|
| Block A, the interview | [The input](#the-input) and [The next round](#the-next-round) |
| The interface | [Use it from the interface](#use-it-from-the-interface) |
| Block C, pricing and checkout | [The output](#the-output) and [Hand a build verdict to block C](#hand-a-build-verdict-to-block-c) |

## Run it

You need Node 20.12 or newer and an Anthropic API key.

```bash
cd research
npm install
cp .env.example .env        # then put your ANTHROPIC_API_KEY in .env
npm run research -- fixtures/idea-profile.json --out out/run1.json
```

Run it from the `research/` folder: the key is read from `research/.env`. That file is git-ignored. Never commit a key or paste one in chat.

`KEENABLE_API_KEY` is optional. Without it the run uses Keenable's keyless endpoints, limited to 1,000 requests an hour for everyone on the same network.

Progress is printed while it runs: each stage, each search with the kind of evidence it is for, each fact recorded. At the end come the evidence by kind, the claims, the six checks, and one line with the verdict and what the run cost:

```
Evidence, by kind:
  competitors          strong  covered        25 recorded, 5 asked for
  customer pain        strong  covered        8 facts from 4 independent sites and 1 vendor site
  market size          medium  covered        target customers counted in 2 of 3 geographies, only a broader count in Sweden, 1 published market figure
  ...
  research stopped: covered (stages: scout, validate, deep)

Claims:
  C1 supported        Owners of independent cafes in Finland, Sweden and Germany lose meaningful time every week to ...
  C2 contradicted     No affordable product already offers self-service staff shift swapping with owner-only approval ...
  C8 not_searchable   Independent cafe owners would buy this product from this founder and switch away from their WhatsApp group.

Verdict: no, passed 3 of 6 checks -> iterate (weak_idea) | confidence high | coverage met | Keenable 81/100 units (105 requests)
 | checks: 96 records accepted, 0 rejected, 3 reader answers not matching their page
 | LLM 30 requests, 2617k in / 87k out, about $3.94 (plan $0.17, research $3.30, report $0.17, decision $0.31)
```

To check your setup without spending on Claude: `npm run smoke:keenable` (one search and one page read) and `npm test` (over 200 tests, no network).

Without a key you can still work against block B: `npm run serve` answers the sample profiles from the saved runs in `examples/`. See [Use it from the interface](#use-it-from-the-interface).

## The input

Block B takes the profile in either shape block A produces. It tells them apart by `schema_version`.

### The flat profile

The shape in the project README, §5. [`fixtures/idea-profile.json`](fixtures/idea-profile.json) is a working example.

```jsonc
{
  "name": "ShiftSwap",
  "one_liner": "Shift scheduling for independent cafes where staff swap shifts among themselves and the owner only approves.",
  "problem": "Owners of small cafes build the weekly rota in spreadsheets and group chats...",
  "target_customer": { "segment": "smb", "geography": ["Finland", "Sweden", "Germany"] },
  "current_alternative": "Spreadsheets and WhatsApp groups",
  "business_model_guess": "Monthly subscription per location",
  "unit_costs": [{ "driver": "hosting and SMS notifications", "cost_per_unit": 3.5, "unit": "location per month", "currency": "EUR" }],
  "founder_expectations": { "market_size": "...", "competitors": ["7shifts", "Deputy"], "revenue_goal": "EUR 10k monthly recurring revenue within 12 months" },
  "stage": "prototype",
  "round": 1,
  "confirmed_by_user": true
}
```

- `confirmed_by_user` must be `true`, and `one_liner` or `problem` must be filled. Otherwise the run stops with a message.
- Every other field is optional. A missing field is not an error: the check that needs it comes out "unknown" and becomes a question for the founder.
- Fields block B does not know are kept and shown to the model. A `founder_background` field, for example, is what lets the "founder fit" check come out as anything but unknown.
- What matters most for the verdict: what the product does that the alternatives do not (say it in `one_liner`), the target geographies, `unit_costs` and the revenue goal.

### `idea-profile/v1`

The profile the intake branch confirms, where every field is a wrapper with a `status`, a `value` and its `provenance`. [`fixtures/idea-profile-v1.json`](fixtures/idea-profile-v1.json) is the same sample idea in this shape. Pass it exactly as block A confirmed it:

```bash
npm run research -- fixtures/idea-profile-v1.json --out out/run1.json
```

It is read into the flat profile, which is what the result carries under `profile` and what block C receives:

| `idea-profile/v1` | Flat profile | Note |
|-------------------|--------------|------|
| `status: "confirmed"` and `confirmation.confirmed_by_user` | `confirmed_by_user` | Both are needed. Anything else is refused as not confirmed |
| `fields.one_liner`, else `fields.solution` | `one_liner` | When both are known, `solution` is kept next to it |
| `fields.name`, `problem`, `current_alternative`, `stage` | same names | |
| `fields.business_model` | `business_model_guess` | |
| `fields.target_customer` | `target_customer` | `segment`, `geography` and `description` |
| `fields.unit_costs` | `unit_costs` | An item needs `driver` and a numeric `cost_per_unit`. Anything else goes to `unit_cost_notes`, which is shown to the model but never used as a number |
| `fields.market_size_expectation`, `competitor_hypotheses`, `revenue_goal` | `founder_expectations.market_size`, `.competitors`, `.revenue_goal` | |
| `fields.differentiation`, `pricing_signal`, `funding_status`, `traction_signal` | same names | The flat shape has no field for these. They are kept, so the plan, the research and the decision all read them |
| `id`, `website_url`, `confirmation.playback` | `profile_id`, `website_url`, `confirmed_playback` | The website is never recorded as a competitor |

- Only a field whose `status` is `"known"` is taken as the founder's fact. An `"unknown"` field is left out. A field with any other status and a value is listed under `uncertain_fields`, where the model sees it but no rule reads it.
- `idea-profile/v1` has no round. Round 1 is assumed. For a later round pass `--previous` (the round is then the one after it) or `--round N`.

### Block A's queued searches (`keenable-input/v1`)

When block A's planner has written a `keenable-input.json` for the profile (`node scripts/research-plan.mjs` on the input branch), pass it too:

```bash
npm run research -- fixtures/idea-profile-v1.json --plan fixtures/keenable-input.json --out out/run1.json
```

What block B takes from the bundle:

- **Its searches run first**, as written, in the planner's order. Block B's own plan then adds only what they do not cover. In the result they are the first entries of `plan.queries`, each with the planner's `id` and `family`, and `plan.intake` says how many there were.
- **Its subject is never a competitor.** A record under the founder's product name or on the founder's website is refused.
- **Its coverage minimums apply**, all six: competitors, competitors with a price, market-size figures, documented substitutes, accounts of a buyer paying, and independent sources that use the category's name. `coverage_met` is true only when all six are met.
- **Each search is filed under the kind of evidence it is for** (`evidence_class`), so what it brought in is counted with block B's own searches for that kind.
- **Its searches are paid on top of block B's budget**, one unit each, so they do not take from the page reads that follow.

What it does not do yet:

- The bundle's request allowance (12 searches, 12 page reads) does not limit the run. Block B's research needs more than that to count customers per country and to check each competitor for the founder's difference. The allowance is echoed in `plan.intake.budget`.
- Block B does not write a `keenable-return/v1` file. Its facts are checked against the page text by its own code and returned as the `MarketReport` below. See [Known limits](#known-limits).

## The output

One JSON object with five keys.

| Key | What it is | Who reads it |
|-----|------------|--------------|
| `profile` | The input as the flat profile | Block C |
| `plan` | The research plan: the claims the idea rests on (`claims`), search queries filed by kind of evidence, per-competitor search templates, the founder's stated difference and the searches for products that already offer it | |
| `report` | The `MarketReport`: competitors with prices, customer counts, market size, signals, unknowns, and how well each kind of evidence was covered. Every fact has a source URL | Block C, the interface |
| `decision` | The `BuildDecision`: verdict, six checks, reasons, advice, numbers | Block A (the loop), block C |
| `trace` | Evidence and bookkeeping: the text each source returned, what the checks rejected, what each stage and each search brought in (`stages`, `search_yield`), cost per step | Debugging, the "why" view |

### `decision`: what to do next

| Field | Meaning |
|-------|---------|
| `level` | `yes`, `not_yet`, `no` or `cannot_tell` |
| `decision` | `build` only when `level` is `yes`. Everything else is `iterate`: back to the founder |
| `checks` | Each of the six checks: `pass`, `weak`, `fail` or `unknown` |
| `flags` | Why each check that did not pass did not: `reason`, `advice`, `sources`, and `fixable` for a fail the founder can change |
| `questions_for_founder` | What to ask next. Each answer settles a check that is still unknown |
| `suggested_changes` | For `not_yet`, what would get it to a yes. For `no`, two or three pivots |
| `metrics` | The numbers the rules used: unit cost, price floor, competitor price range, customers counted, share of the market the revenue goal needs. `prices_not_compared` lists any competitor plan left out of the price range, with the reason. `price_scenarios` is each competitor's entry plan as one customer's monthly bill, for a small, a typical and a large team |
| `confidence` | `high`, `medium` or `low`: how well the research covered the evidence the checks rest on. It changes no check |
| `evidence` | For each check, the level of the evidence behind it (`strong`, `medium`, `weak`, `unknown`) and what that level rests on |
| `assumptions_to_test` | The claims no page settled: not searchable, not enough sources, or sources that disagree. Each says why. These are for customer conversations |
| `gaps` | Every fact a check needed and did not get, and what was done about each: estimated, searched again, asked, or left open. See [Unknown facts](#unknown-facts-what-happens-to-each) |
| `estimated_checks` | The checks whose result rests on an estimate. They count like any other, and the estimate's assumption is the first thing to verify |
| `reasoning_summary` | The verdict in one paragraph |

Block A's loop: show `flags` and ask `questions_for_founder`, update the profile and run again with the earlier result.
Block C: anchor prices on `metrics.price_floor` and `metrics.market_prices`, and take the tiers from `report.competitors[].pricing`. When the founder named no price, `metrics.suggested_price` is a price to start from: the higher of the floor and the market median, rounded up.

### Unknown facts: what happens to each

A fact a check needed and did not get is never a dead end and never a silent guess. Code, with no model call, takes each one through the same steps ([`src/unknowns.ts`](src/unknowns.ts)) and lists the outcome in `decision.gaps`.

Each gap gets one route:

| `route` | When | What happens |
|---------|------|--------------|
| `derive` | Code can compute the value from facts the research already checked | An estimate is made |
| `search` | That kind of evidence is still `open` in `report.evidence_coverage` | It stays in the research queue for the next round |
| `assume` | It can be computed only with a default nobody sourced | The range is shown. No rule uses it |
| `ask_founder` | Only the founder knows or decides it | A question, with a suggested value where one can be computed |
| `test_with_customers` | No web page can settle it | Left to customer conversations, like `assumptions_to_test` |
| `open` | None of these | Stays unknown |

Three estimates exist today:

| Gap | Estimate |
|-----|----------|
| `market_price`: too few competitors charge the founder's way | The median of each competitor's plan priced for a typical customer's team (`metrics.price_scenarios`) |
| `target_customers:<geography>`: only a broader population was counted there | That count times the share the target segment has of the broader count in a geography where both were counted |
| `founder_price`: the profile names no price | A suggestion only: the higher of the price floor and the market median, rounded up |

What only the founder knows (their price, their costs, their edge, the idea's difference) is asked and never estimated.

Every estimate carries a `grade`, set by where its inputs come from, and the grade decides how the value is treated:

| Kind of value | What it is | The rules | Shown as |
|---------------|------------|-----------|----------|
| Fact | On a page, checked by code | Use it | The value and its source |
| Founder's | Stated in the confirmed profile | Use it | The founder's |
| Estimate, `derived` | Computed from checked facts about the same scope, such as a price per user times a sourced team size | Use it. The check is listed in `estimated_checks` | The value, its `formula`, `inputs` and `assumption` |
| Estimate, `proxy` | One input is borrowed from another scope, such as another country's share | Use it. The check is listed in `estimated_checks`, and `confidence` drops a step | The value, a range where there is one, and the `assumption` |
| Estimate, `assumed` | An input has no source, such as a default team size | Never | The range, marked as assumed |
| Suggestion | Our proposal for a value only the founder sets | Never | Inside the founder's question, and `metrics.suggested_price` |
| Unknown | Nothing | The check stays `unknown` | Unknown |

Three rules hold throughout:

- An estimate only fills a gap. Where the fact exists, the fact is used and no estimate is made.
- Each estimate says what it rests on (`assumption`) and how to replace it with a fact (`verify`). When a check rests on one, that line is added to `questions_for_founder`.
- Estimates are computed again on every run. When a later round finds the fact, or the founder answers, the estimate is gone.

One exception to the report staying untouched: when a `derived` market price is used, it is what `metrics.market_prices` holds, and `metrics.price_scenarios.basis` is `sourced`. The `market_price` entry of `gaps` says so.

Which grades count is the setting `rubric.estimates.count` in [`src/config.ts`](src/config.ts): `["derived", "proxy"]` by default. An empty list shows every estimate and uses none.

### `report`: what the research found

- `competitors`: name, URL, positioning, pricing tiers exactly as the vendor's page states them, and `offers_difference`: whether this competitor already offers what the founder names as the idea's difference. The answer is `yes` (all of it), `partly` (part of it, named in `covers`) or `no`. A `yes` and a `partly` carry the page's own words.
- `stated_difference` and `difference_searches`: the difference the competitors were checked for, and the searches the run made for products that already offer it, each with its number of results.
- `customer_counts` and `addressable_customers`: how many target customers exist in each of the founder's geographies, one sourced count per geography, added up by code.
- `market_size`: published market figures, as the source states them. Usually much broader than the founder's segment.
- `customer_sizes`: how many people a typical customer has, with the source. Used to set a price per user next to a flat price.
- `signals`: sourced facts about demand and willingness to pay, such as customer numbers and complaints. Each has a `kind` (pain, competitor weakness, payment, substitute, and so on), the `claims` it supports or contradicts, and who published it. `independent` is false for a vendor's own page: code decides that from the address, whatever the model called it.
- `claims`: the evidence matrix. Each claim the idea rests on, with the sources for and against it and a status counted by code: `supported`, `contradicted`, `mixed`, `under_evidenced`, `no_evidence` or `not_searchable`.
- `evidence_coverage`: for each of eleven kinds of evidence, its level, how many facts and independent sources it has, how many searches were made for it, and whether it is `covered`, still `open`, `exhausted` (searched from several angles without result) or `not_searchable`. `stop_reason` says why the research ended.
- `unknowns`: what was looked for and not found. Shown to the founder as unknown, never guessed. `open_questions` is the same list as a queue: the ones marked `searchable` are searched again in the next round.
- `coverage_met`: true when at least 5 competitors, 3 with pricing, 1 market-size figure, 1 documented substitute, 1 account of a buyer paying from a source that is not a vendor, and 2 independent sources using the category's name were found.

## The next round

When the founder has answered and the profile is updated, pass the earlier result so the research only fills the gaps:

```bash
npm run research -- fixtures/idea-profile-round2.json --previous examples/shiftswap.json --out out/run2.json
```

The round comes from the profile's `round`. A profile without one, such as `idea-profile/v1`, is taken as the round after the earlier result. After round 3 the verdict is final and no more questions are asked.

What carries over from the earlier round: the competitors with their prices, the customer counts, the market figures and the signals. What does not:

- **The founder's difference.** The report records the difference its competitors were checked for (`report.stated_difference`). If the founder now names another one, every "this competitor already offers it" answer is dropped and the competitors are checked again for the new difference. The searches for products that already offer the difference are made again in every round.
- **A new target customer or geography.** The earlier customer counts were matched to the old target. When the founder changes who the product is for or where, run without `--previous`.

When the founder only changed a number, such as the price or the revenue goal, no research and no model call is needed. The rules run again on the saved fact sheet:

```ts
import { decide, loadConfig, parseIdeaProfile, toBuildDecision } from "./research/src/index";

const decision = toBuildDecision(decide(parseIdeaProfile(newProfile), saved.report, saved.trace.assessment, loadConfig()));
```

Over HTTP that is `POST /decide`, below.

## Use it from the interface

Block B has its own small HTTP server, so the interface does not need its dependencies or an API key in the browser.

```bash
cd research
npm run serve          # http://127.0.0.1:8787
```

| Call | Body | Answer |
|------|------|--------|
| `POST /research` | `{ "profile": …, "research_input"?: …, "previous"?: { "report", "decision" }, "round"?: 2, "fresh"?: true, "stream"?: false }` | Progress as it happens, then the result |
| `POST /decide` | `{ "profile": …, "report": …, "assessment": … }` | `{ "decision" }`. The rules only: instant and free |
| `GET /health` | | The model, whether the keys are set, how many runs are saved |

`profile` is either shape from [The input](#the-input). `research_input` is block A's `keenable-input.json`. `previous` is the earlier round's result; its `report` and `decision` are enough.

**The answer of `POST /research`** is one JSON message per line (`application/x-ndjson`). The last line is the result or an error:

```jsonc
{ "type": "event", "event": { "type": "search", "query": "…", "results": 8, "cached": false },
  "progress": { "title": "Researching your market", "steps": [
    { "label": "Plan the research", "state": "done" },
    { "label": "Search and read the web", "state": "active", "note": "3 searches, 0 pages read, 0 findings recorded" },
    { "label": "Write the market report", "state": "pending" },
    { "label": "Decide: do we keep building?", "state": "pending" } ] } }
…
{ "type": "result", "result": { "profile": …, "plan": …, "report": …, "decision": …, "trace": … },
  "progress": { … "Not yet: passed 3 of 6 checks" … }, "cached": false }
```

`progress` has the shape the copilot screen already draws for slow calls (`Progress` in `components/copilot/types.ts`): pass it to `onProgress` as it is. With `"stream": false` the server waits and answers with one object: `{ "result", "cached" }`.

**A client is included.** [`src/client.ts`](src/client.ts) has no Node dependency, so the interface can import it:

```ts
import { requestResearch } from "../research/src/client";

const { result, cached } = await requestResearch("/api/research", { profile: confirmedProfile }, (progress) => onProgress(progress));
result.decision.level; // "yes" | "not_yet" | "no" | "cannot_tell"
```

From a Next.js app, forward to the server from a route of your own, so the browser never calls block B directly:

```ts
// app/api/research/route.ts
export async function POST(request: Request) {
  const upstream = await fetch(process.env.RESEARCH_URL ?? "http://127.0.0.1:8787/research", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: await request.text(),
  });
  return new Response(upstream.body, { status: upstream.status, headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" } });
}
```

**Saved runs.** A finished run is saved under `out/cache/`, and the runs in `examples/` are offered as well. Asking again for the same idea (same profile, same queued searches, same earlier report) replays the saved run in about four seconds, with `"cached": true` and `cached_from` in the result. Each result records the key it is found by in `trace.run_key`. That is what makes a live demo possible, and it lets you build the interface without a key: post [`fixtures/idea-profile.json`](fixtures/idea-profile.json), or [`fixtures/idea-profile-v1.json`](fixtures/idea-profile-v1.json) with [`fixtures/keenable-input.json`](fixtures/keenable-input.json), and the result comes from `examples/`. Send `"fresh": true` to research again. A second request for an idea that is being researched joins that run instead of starting another.

**Errors** come as `{ "error": { "code", "message" } }`, with the message written for the founder's screen:

| Code | Status | Meaning |
|------|--------|---------|
| `not_confirmed` | 409 | The founder has not confirmed the profile |
| `empty_idea` | 422 | The profile says neither what the product is nor the problem |
| `invalid_profile`, `invalid_research_input`, `invalid_request` | 422, 400 | The body does not match the contract. The message names the field |
| `busy` | 429 | Two runs are already in progress |
| `origin_not_allowed`, `unauthorized` | 403, 401 | See the settings below |
| `llm_credentials`, `llm_rate_limit`, `llm`, `internal` | 502, 503, 500 | The run failed. In a stream this is the last line |

Server settings, all optional, in `research/.env`:

| Setting | Default | |
|---------|---------|---|
| `PORT`, `HOST` | `8787`, `127.0.0.1` | The server listens on this machine only unless `HOST` says otherwise |
| `RESEARCH_ALLOWED_ORIGINS` | `http://localhost:3000` | Browser origins allowed to call it, comma-separated. A page from any other origin is refused, so a website open in your browser cannot spend the key. Calls from a server or `curl` send no origin and are let through |
| `RESEARCH_SERVER_TOKEN` | none | When set, calls must send `Authorization: Bearer <token>`. Set it before putting the server on a network |
| `RESEARCH_CACHE`, `RESEARCH_CACHE_DIR`, `RESEARCH_REPLAY_MS` | on, `out/cache`, `4000` | `RESEARCH_CACHE=off` researches every time |
| `BLOCK_C_URL` | none | See the next section |

## Hand a build verdict to block C

Block C takes `{ profile, report, decision }` on `POST /api/generate-landing` when the verdict is "build", and answers with the id of the landing page it made, served at `/l/<id>`. Block B can send it for you:

```bash
# from the command line
npm run research -- fixtures/idea-profile.json --out out/run1.json --handoff http://localhost:3000/api/generate-landing

# from the server: set this in research/.env, then npm run serve
BLOCK_C_URL=http://localhost:3000/api/generate-landing
```

With `BLOCK_C_URL` set, a run that ends on "build" is posted to block C before the result is sent. The result then carries where the page is, and the progress gets a fifth step:

```jsonc
{ "type": "result", "result": { … }, "cached": false,
  "handoff": { "id": "abc123", "landing_url": "http://localhost:3000/l/abc123", "claim_url": "https://creem.io/claim?token=…", "response": { … } } }
```

- The interface redirects the founder to `handoff.landing_url`.
- If block C fails, the research is still delivered and `handoff` is `{ "error": "…" }`.
- A verdict of `not_yet`, `no` or `cannot_tell` is never sent: it goes back to the founder.
- Without `BLOCK_C_URL` nothing is sent, and the caller posts `toBlockCPayload(result)` itself (`src/client.ts`).

To send a result you already have, without researching again:

```bash
npm run handoff -- out/run1.json http://localhost:3000/api/generate-landing
```

It prints where the landing page is. It sends only a "build" result and says so otherwise.

All three ways were run against block C as it is on the `agent/integration-block-a` branch, with a real block B result that ended on "build": block C answered with a landing page that loads, two checkout links and the link to claim the Creem store. That result is kept in [`examples/superseded/`](examples/README.md#a-build-payload-for-trying-block-c) for trying block C; its verdict no longer stands.

## Calling it from code

```ts
import { runBlockB } from "./research/src/index";

const result = await runBlockB(ideaProfile, {
  onEvent: (event) => console.log(event),   // progress: step, search, read, record, rejected
  researchInput: keenableInputBundle,        // optional: block A's keenable-input/v1
  previous: { report: earlier.report, decision: earlier.decision }, // optional: the last round
  config: { keenable: { budget: 25 } },      // optional: override any setting
});

result.decision.level;      // "yes" | "not_yet" | "no" | "cannot_tell"
result.report.competitors;  // sourced competitors with prices
```

It reads `ANTHROPIC_API_KEY` and `KEENABLE_API_KEY` from the environment. Loading `.env` is done by the command-line tool and the server only, so other code has to set them itself. All the shapes are zod schemas in [`src/contracts.ts`](src/contracts.ts), which is the one place they are defined. Block A's two formats are read in [`src/intake.ts`](src/intake.ts) and nowhere else, so a change to them is a change to that file.

## Settings

| Setting | Where | Default |
|---------|-------|---------|
| Model | `RESEARCH_MODEL` in `.env` | `claude-opus-5-5` |
| Keenable budget per idea (1 unit per search or page read) | `KEENABLE_BUDGET` in `.env` | 100, plus 1 for each search block A queued |
| How far the research goes: `scout`, `validate` or `deep` | `--depth` on the command line, or `RESEARCH_DEPTH` in `.env` | `scout`: 4 min 46 s and $1.46 in one run. `deep` took 12 min 21 s and $3.94. `validate` took 8 min 45 s and $2.88, covered every kind of evidence and gave the same verdict as `deep` with confidence high. It fits the integration's 12-minute limit with about 3 minutes to spare, `scout` with about 7 |
| Coverage criteria, evidence levels, stage budgets, verdict thresholds, target gross margin, round cap, exchange rates, searches for the founder's difference | [`src/config.ts`](src/config.ts) | 5 competitors, 3 with pricing, 70% margin, 3 rounds, up to 6 searches |

All model calls go through [`src/llm.ts`](src/llm.ts) and the tool loop in [`src/research.ts`](src/research.ts). Using another model provider means changing those two files.

## How it works

Four steps. The model reads and reasons. Code does the arithmetic, the checking and the verdict.

1. **Plan** (`plan.ts`). The model first writes down the four to eight claims the idea rests on, each with the evidence that would prove or disprove it and how many independent sources it needs. Then it writes the searches, each filed under one of eleven kinds of evidence (competitors, pricing, the founder's difference, customer pain, substitutes, paying customers, market size, customer size, distribution, regulation, category wording), in the languages of the target countries, and per-competitor templates such as `{competitor} pricing minimum users`. Searches queued by block A go first.
2. **Research** (`research.ts`, `session.ts`, `evidence.ts`, `yield.ts`). Three stages, each a fresh conversation with its own share of the budget:
   - **Scout** maps the market: competitors in every language, substitutes, market size, what buyers call the category.
   - **Validation** tests the claims on what scout found: each close competitor's prices, whether it offers the founder's difference, and what its customers complain about; how many customers there are and how big one is.
   - **Deep** runs only for what is still open: thin kinds of evidence, unsettled claims, and unknowns marked searchable.

   In each stage code first runs the planned searches itself, in parallel, the least covered kind of evidence first, and hands the results to the model. The searches for the founder's difference always run, so "no competitor offers it" is never said without having looked. The model then searches further, reads pages through Keenable and records what it finds. Code checks every record before keeping it:
   - a source must be a URL Keenable returned in this run;
   - a price must be written in the text of the page cited for it;
   - a market figure, a customer count, a customer size, a signal, or a "this competitor already offers it", in full or in part, needs a quote that is in the page's own text;
   - the founder's own product is not a competitor.

   A refused record goes back to the model with the reason. Refusals are logged in `trace.checks`.

   Code also keeps the score the model searches against:
   - **Evidence levels.** Each kind of evidence is graded from what is recorded: how many facts, from how many sites, and how many of those are not a vendor's. A vendor's page is the right source for what it sells and charges. For what customers suffer or pay, it is marketing, and counts as weak.
   - **Yield.** Every search is logged with what it was for, how many new pages it returned and how many recorded facts came from them. A kind of evidence searched several times without a fact is marked exhausted and not searched the same way again.
   - **Unknowns.** A fact not found is noted as a question, searchable or not. "No page holds this" is accepted only after it was searched for. Searchable ones are tried again in the deep stage and in the next round.

   The research stops when every kind of evidence is covered, or what is left is exhausted or not searchable, or the budget is spent. `report.evidence_coverage.stop_reason` says which.
3. **Report** (`report.ts`). The model says which records are the same company and which sources disagree. Code merges them, so no price or figure is rewritten.
4. **Decision** (`decision.ts`, `verdict.ts`, `normalize.ts`). The model fills in a fact sheet: which competitors are direct, which plan is comparable, which competitors already offer the founder's difference. Code computes the numbers and runs six checks: market, competition, differentiation, unit economics, willingness to pay and founder fit. The verdict follows from the checks, so the same fact sheet always gives the same verdict.

   The checks are the same as before. What is new is said next to them: `confidence`, the evidence level behind each check, and the claims left to test with customers. Prices per user are worked out for a small, a typical and a large customer. When too few plans are charged the founder's way, those worked-out prices are used as the market price, but only when a source states the customer's size. An assumed size is shown and decides nothing.

   On the difference, one direct competitor that offers all of it takes it away: the check fails, or asks for a repositioning when the evidence shows an opening. Competitors that offer part of it leave only the rest as a difference. With one or two of them that is a weak point. From three direct competitors offering the same part, it is what the market already sells: the check fails, fixable, and the advice is to lead with the part none of them offers.

## After the landing page: Operate

Once the product is on sale, a second server keeps running it with a small team of agents: it reads sales from Creem, watches competitors' prices with Keenable (live reads, Monitors, Time Machine), finds new competitors, watches the web for news that could move this market, keeps a time machine of all of it, moves the price inside limits the founder sets, and answers the founder's questions.

```bash
npm run operate        # http://127.0.0.1:8788, with a demo company that needs no keys
```

The routes, the snapshot the dashboard polls, and how prices move are in [docs/OPERATE.md](docs/OPERATE.md). It shares nothing with the research run but its output: block B's CLI, `/research` and `/decide` are unchanged.

## Known limits

- **No two runs find exactly the same pages, and the verdict can move with them.** How far, on the sample idea ([`examples/`](examples/README.md)):
  - Round 1, flat profile: three runs gave the same verdict and the same six check results.
  - Round 1 with block A's queued searches: the same check failed, but the run found no gap to reposition onto, so the verdict was "no" instead of "not yet".
  - Round 2, before the program searched for the founder's difference itself: one run came out "no" and the next "yes". The second had checked ten competitors and never looked for the small vendors that already sell a flat price.
  - Round 2 since then: two runs, the same six check results, 14 and 15 direct competitors found selling the flat price. One came out "no" and one "not yet", because one of them found a direct competitor offering all of the difference and the other did not. Neither is a "build".
  - Round 1 with the staged research (one run so far): "no" instead of "not yet", with the same six check results. It found 25 competitors and 41 signals where the saved round 1 run has 6 and 6. Of the 25, 15 already offer the whole difference, and the fact sheet saw no gap among them.
- **The saved examples are from before the staged research.** They have no evidence coverage, claims or confidence, and `coverage_met` counts three criteria in them and six in a run today. One scout-depth run of round 1 is saved in [`examples/staged/`](examples/staged/).
- **A run costs about four times what it did.** The research searches in every language of the target countries, checks every competitor for the founder's difference and reads reviews, regulations and statistics offices. This is why the default stops after the scout stage; `--depth deep` runs it all.
- **A scout run is less sure.** It stops with some kinds of evidence still open (distribution and regulation are never searched), so its confidence is lower and an idea is more likely to come out "not yet" than after a full run. In the one round 1 comparison both gave the same verdict and the same six check results.
- **An evidence level is a count, not a judgement.** "Strong" means enough recorded facts from enough sites that are not a vendor's. Every fact is checked against its page, but whether a forum post speaks for the whole market is for the reader. `confidence` is built from these levels and nothing else.
- **A typical customer's size is rarely published for the exact segment.** The run takes what sources state, such as employees per restaurant business, and says which. With no source at all, team sizes of 4, 8 and 12 are assumed, marked as assumed, and used by no rule.
- **No run on a sound footing has ended on "yes".** The one "build" result there is, in [`examples/superseded/`](examples/README.md#a-build-payload-for-trying-block-c), is the round 2 run that did not search. It is kept as a payload for trying block C. An idea that passes has yet to be run.
- **Two designs for the same step.** The input branch plans the searches in code and checks a returned `keenable-return/v1` file. Block B plans with the model, runs the searches itself and checks every fact against the page. Block B reads the input branch's profile and queued searches, but does not produce its return file: that format ties every page read to the search that found it and allows 12 searches, which block B's research does not fit. The team has to pick one path for the demo.
- **Customer counts depend on what is published.** Where no source counts the target customers on their own, a broader count is used and marked as a ceiling. The revenue goal is judged against the cautious number.
- **Prices built in the browser.** Some pricing pages only show prices after a script runs, and Keenable does not run scripts. The research then looks for the prices on the vendor's other pages, including local-language ones. A vendor that sets its currency by the visitor's country is recorded in the currency Keenable was shown.
- **Exchange rates are fixed and approximate.** They are used only to set prices next to each other. A price in a currency without a rate is left out and listed in `metrics.prices_not_compared`.
- **"Founder fit" is unknown unless the profile says something about the founder.** Neither profile shape has a field for it. Any extra field works, such as `founder_background`.
- **The server keeps saved runs as files** and has no accounts. It is for one machine or a trusted network.
- **Keenable Time Machine is not used.** It is switched off for our Keenable organisation.
