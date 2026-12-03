# Operate · the step after the landing page

Once the product is on sale, a small team of agents keeps running it:

| Agent | Tool | What it does |
|---|---|---|
| `analyst` | Creem | Reads every payment, renewal, refund and cancellation; works out sales per day, MRR, and how each price sold. |
| `scout` | Keenable | Re-reads every competitor's pricing page live, or lets Keenable Monitors watch them; notices price changes, competitors that are gone and new ones; watches the web for news that could move this market (suppliers, costs, rules, demand, new entrants); fills in past prices from Keenable Time Machine. |
| `pricer` | rules in code, then Creem | Decides whether the price should move and proposes it. The founder approves, or it applies on its own inside limits the founder set. |
| `operator` | a model with tools over all of the above | The one the founder talks to. Answers from the shared log, searches the web with Keenable (now or at a past date), can ask the others to check, and can suggest a price. It cannot change one. |

The founder pays for the team with a monthly plan, sold through Creem.

They share one memory: an append-only log per company. Every record says who wrote it, when it was true, and where it came from. The same log is the time machine: any view can be frozen at a past moment.

This is a backend only. It is an HTTP server on port 8788; the interface polls it.

## Run it

```bash
cd research
npm install
npm run operate             # http://127.0.0.1:8788
```

No keys are needed to start: a **demo company** (ShiftSwap, from block B's saved example run) is always served, with two months of history. With `KEENABLE_API_KEY` in `research/.env` the server also takes on real companies.

```bash
curl -s localhost:8788/companies                                   # find the demo company's id
curl -s localhost:8788/companies/demo-shiftswap-1eb32f77           # the snapshot the dashboard polls
curl -s -X POST localhost:8788/companies/demo-shiftswap-1eb32f77/tick -d '{}'   # check now
```

Every response shape is saved in [`examples/operate/`](../examples/operate/) (`npm run operate:examples` rewrites them). The types are in [`src/operate/contracts.ts`](../src/operate/contracts.ts), and [`src/operate/client.ts`](../src/operate/client.ts) is a typed client that runs in a browser:

```ts
import { operateClient } from "../../research/src/operate/client";

const operate = operateClient("http://localhost:8788");
const { companies } = await operate.companies();
const snapshot = await operate.snapshot(companies[0].company_id);          // poll this
const frozen = await operate.snapshot(id, "2026-11-01T00:00:00Z");         // the same view, at a past moment
const { snapshot: after } = await operate.tick(id);                        // check now
await operate.approve(id, after.proposals[0].proposal_id);                 // change the price in Creem
```

Call the server from the interface (CORS allows `http://localhost:3000`; set `OPERATE_ALLOWED_ORIGINS` for others) or proxy to it from a Next route. Do not import the server code into `next dev`: two processes would write the same files.

### What the demo does

The demo company's history is not written by hand. A stand-in Creem (customers who buy less when the price is higher) and a stand-in Keenable (pricing pages with a few past changes) are given two months, and the real checks run over them one day at a time. So the proposals, price versions and reports are what the real code produced.

- Day −60: on sale at 19 EUR. Day −30: the founder raises it to 22. Day −27: sales fell, the pricer proposes 21, the founder approves.
- **The first `POST …/tick` after start finds three competitors cutting prices.** The market median drops and the pricer proposes 21 → 18. Approve it, reject it, or revert it afterwards.
- The second tick finds one competitor raising its price.
- Every later tick finds a customer or two.
- `POST …/tick` with `{"jobs":["discover"]}` finds a new competitor, "RotaPilot", as a candidate. It does not exist: its address ends in `.example`.
- The snapshot's `topics` and `signals` hold a watch list for the demo company and two months of made-up news under it (every address ends in `news.example`). `POST …/tick` with `{"jobs":["signals"]}` finds two more: another SMS fee rise, and RotaPilot's launch, which makes the scout look for new competitors in the same round. `GET …/precedents?topic=<topic_id>` then shows what followed the two earlier fee rises.
- `POST …/settings` with `{"keenable_monitors":true}` switches on stand-in monitors; `POST …/plan/subscribe` then `…/plan/refresh` walks through paying for the plan (the stand-in checkout pays itself).
- With `ANTHROPIC_API_KEY` set, `POST …/ask` answers over the demo's data with the real model.

Everything in the demo carries `source.type: "demo"` and the snapshot says `mode: "demo"`. The competitors' names and today's prices are from the example research run; their past prices and all sales are made up. Show it as a demo.

## The flow for the interface

1. **Take the company on**, once, after block C has published: `POST /companies` with block B's result (`profile`, `report`, `decision`, `trace`), plus `landing` and `creem` from block C when there are any. The answer has `company_id` and the first snapshot. Sending the same company again returns the one there is.
2. **Poll** `GET /companies/:id` and replace the screen's state with it. Nothing else is needed for a dashboard.
3. **Act** with the POST routes below. Each answers with the new snapshot, so the screen can update without waiting for the next poll.

### Routes

GET and POST only. Bodies and answers are JSON. Times are ISO 8601 in UTC. Money is in major units (19 is 19.00) in the company's `currency`.

| Route | Body or query | Answer |
|---|---|---|
| `GET /health` | | `{ ok, modes, companies }` |
| `GET /companies` | | `{ companies: [{ company_id, name, mode, currency, created_at }] }` |
| `POST /companies` | block B's result; optional `landing { id, url }`, `creem { api_key?, store_id, claim_url, tiers[] }`, `settings` | `201 { company_id, created, snapshot }` (200 when it was already there) |
| `GET /companies/:id` | `?at=<ISO time>` freezes the view at that moment | `OperateSnapshot` |
| `POST /companies/:id/settings` | any part of `settings` (below) | snapshot |
| `POST /companies/:id/tick` | `{ jobs?: ["sales","watch","signals","discover","pricing"], wait?: false }` (default: sales, watch, pricing) | `{ tick, snapshot }`; with `wait: false`, `202 { started, snapshot }` and the snapshot's `progress` shows the check running |
| `GET /companies/:id/proposals` | | `{ proposals }` |
| `POST /companies/:id/proposals/:pid/approve` | | `{ proposal, snapshot }`; the price is changed in Creem |
| `POST /companies/:id/proposals/:pid/reject` | | `{ proposal, snapshot }`; the same price is not proposed again for a week |
| `POST /companies/:id/proposals/:pid/revert` | | `{ proposal, snapshot }`; puts back the price an applied proposal replaced |
| `POST /companies/:id/pricing/evaluate` | | `{ proposal, held, detail, snapshot }`; runs the rules now |
| `POST /companies/:id/pricing/set` | `{ price, reason? }` | `{ proposal, snapshot }`; the founder sets the price by hand |
| `GET /companies/:id/timeline` | `?from&to` (default: the last 90 days) | `TimelineSeries`: aligned daily series and markers, for charts. A marker of kind `signal` is market news, with its `url` and `topic_id` |
| `GET /companies/:id/sales` | `?from&to` (default: the last 30 days) | `SalesReport` |
| `GET /companies/:id/impact` | `?window_days=7` | `ImpactReport`: before and after every price move, ours and theirs |
| `POST /companies/:id/topics` | `{ action: "add", query, area?, why? }`, `{ action: "remove" \| "pause" \| "resume", topic_id }` or `{ action: "suggest" }` | snapshot: the list of what the scout watches the web for |
| `GET /companies/:id/signals` | `?topic=<topic_id>&area=&since=&limit=` | `SignalsReport`: `topics[]` and `signals[]`, newest first |
| `GET /companies/:id/precedents` | `?topic=<topic_id>` or `?area=`, `&window_days=14` | `PrecedentReport`: what followed earlier events like this |
| `POST /companies/:id/backfill` | `{ months?: 18, points?: 6, wait?: false }` | `BackfillReport`: past competitor prices from Keenable Time Machine |
| `POST /companies/:id/competitors` | `{ action: "add", name, url, pricing_url?, watched_tier?, overlap? }` or `{ action: "track" \| "untrack", competitor_id }` | snapshot; `track` is also how a candidate the scout found gets watched |
| `POST /companies/:id/ask` | `{ question, history?: [{ role, content }] }` | `{ answer, steps[{ tool, input, result }], stopped_early, snapshot }`: the operator's answer and the tools it used. Takes up to a minute. Keep the turns and send them back as `history` |
| `POST /companies/:id/monitors` | `{ action: "pause" \| "resume" \| "delete" }` | `{ affected, snapshot }`: the company's Keenable monitors |
| `GET /companies/:id/plan` | | `{ plan }`, after asking Creem |
| `POST /companies/:id/plan/subscribe` | | `{ plan, snapshot }`; `plan.checkout_url` is where the founder pays |
| `POST /companies/:id/plan/refresh` | | `{ plan, snapshot }`: asks Creem whether it was paid |
| `POST /webhooks/creem/:id` | Creem's webhook, signed | `{ received, duplicate, event }`; the sales are read at once |
| `GET /companies/:id/memory` | `?kind=sale,note&since&until&limit` | `{ records }`, newest first: the shared log |
| `POST /companies/:id/memory` | `{ text, tags?, agent?, url? }` | `201 { record }`; any block can leave a note |
| `POST /search` | `{ query, site?, published_after?, as_of?, max_results?, read?, question?, company_id? }` | `SearchResponse`; `as_of` searches the web as it stood then; `read: 2` also reads the top two pages for `question`; `company_id` saves the search to that company's log |

Errors always look like `{ "error": { "code": "…", "message": "…" } }`; the message is safe to show. Codes worth handling: `no_such_company` (404), `invalid_request` (400/422), `auto_needs_limits` (422), `proposal_state` (409), `same_price` (409), `no_creem_key` (409), `invalid_topic` (422), `too_many_topics` (422), `no_such_topic` (404), `plan_required` (402), `no_llm` (503), `creem_*` (502), `keenable_gated` (403), `not_built` (501).

### The snapshot

`GET /companies/:id` returns everything a dashboard shows ([example](../examples/operate/snapshot.json)):

| Field | What it holds |
|---|---|
| `mode`, `as_of`, `frozen` | `demo` or `live`; the moment shown; `true` when `?at=` was asked for |
| `products[]` | `tier_name`, `price`, `currency`, `price_since`, `buy_url` (where a customer buys at the current price), `primary` (the one the pricer manages) |
| `market` | `prices { count, min, median, max }` of the competitors' comparable plans, `our_price`, `our_position_pct` (−0.3 = 30% under the median), `floor` (lowest price that keeps the margin after unit cost and Creem's fee), `target` (where the rules want the price) |
| `competitors[]` | `name`, `status` (`tracked`, `candidate`, `gone`, `untracked`), `watched_tier`, `watched_price` (per month, in our currency), `previous_price`, `change_pct`, `changed_at`, `tiers[]` as read, `source { type, url }`, `needs_review`, `monitored` (a Keenable monitor watches its page) |
| `sales` | `today`, `last_7d`, `last_30d` (each `orders`, `renewals`, `gross`, `net_estimate`, `refunds`), `active_subscriptions`, `mrr`, `orders_per_day_7d`, `trend_pct` |
| `proposals[]` | open ones first, then the last five closed: `status`, `current_price`, `proposed_price`, `change_pct`, `rules[] { rule, reason, sources[] }`, `metrics`, `guardrails_applied[]`, `applied`, `error` |
| `events[]` | the last 30 things that happened, newest first: `at`, `agent`, `title`, `detail`, `url` |
| `topics[]` | what the scout watches the web for: `topic_id`, `query` (one plain sentence), `area` (`supply`, `costs`, `competitors`, `demand`, `rules`), `why`, `added_by` (`scout`, `founder`), `status` (`active`, `paused`), `monitored`, `signals` (found so far), `last_signal_at` |
| `signals[]` | the latest 20 things it found, newest first: `at` (when the page was published), `topic_id`, `area`, `title`, `url`, `summary`, `importance` (1 to 5, kept from 4), `source`, `hint` (`check_unit_cost`, `look_at_suppliers`, `recheck_competitors`, `watch_demand`, `check_rules`) |
| `jobs` | for `sales`, `watch`, `signals`, `discover`, `pricing`, `backfill`: `last_run_at`, `last_status`, `detail` |
| `plan` | `offered`, `required`, `status` (`none`, `pending`, `active`, `canceled`), `price`, `currency`, `checkout_url` (while pending), `since` |
| `progress` | while a check runs: `{ title, steps[{ label, state, note? }] }`, the same shape block B's progress has; otherwise `null` |
| `settings` | below |
| `capabilities` | `time_machine` (`ok`, `gated`, `unknown`), `llm` (`ok`, `off`), `page_monitors` (`ok`, `off`, `unsupported`), `webhooks` (`ok`, `off`) |
| `creem` | `env` (`test`, `live`, `demo`), `store_id`, `claim_url`, `own_sandbox` |

### Settings

```json
{
  "pricing_mode": "approve",
  "guardrails": { "min_price": 14.94, "max_price": null, "max_step_pct": 0.15, "cooldown_hours": 24 },
  "position_pct": -0.29,
  "target_margin": 0.7,
  "watch_interval_minutes": 60,
  "sales_interval_minutes": 2,
  "keenable_monitors": false
}
```

- `pricing_mode`: `approve` (a change waits for the founder) or `auto` (applied at once). `auto` is refused with `auto_needs_limits` until both `min_price` and `max_price` are set.
- `position_pct`: where the price should stand against the market median. It starts where the founder's price stood at onboarding and moves when the founder sets a price by hand.
- `keenable_monitors`: let Keenable Monitors do the watching between checks (below). Off until switched on.
- Send only what changes; the rest stays.

## How prices move

No model picks a price. `evaluatePrice` in [`pricing.ts`](../src/operate/pricing.ts) is rules over numbers from the log:

| Rule | Fires when | Asks for |
|---|---|---|
| `floor` | the price is under the cost floor | the floor, at once |
| `demand_drop_after_raise` | new customers per day fell 30% or more since our last raise | half the raise back |
| `market_moved` | the price is 5% or more away from `median × (1 + position_pct)` | that target |
| `undercut` | a direct competitor's watched plan fell under our price | half a step down |
| `demand_strong` | new customers per day rose 30% or more and the price is under target | half a step up |
| `manual` | the founder set a price | that price |

Then the limits: one change moves the price at most `max_step_pct`; never under the floor or `min_price`, never over `max_price`; whole prices; no change under 2%; no change within `cooldown_hours` of the last (the floor ignores that). A proposal lists the rules that fired, the pages its market figures rest on, and the limits that changed it.

Applying a proposal in Creem: read the product, check its price is still the one the proposal started from, dry run, then `PATCH` with `If-Match`. Creem makes a new price version: new buyers pay it, running subscriptions keep theirs. `revert` does the same back.

The two tools drive each other:

- **Keenable → Creem**: the scout reads a competitor's new price → the market median moves → the pricer proposes → a new Creem price version.
- **Creem → Keenable**: the analyst sees a new customer or a cancellation → the scout re-reads the competitors' prices before the price is looked at again.

## Watching competitors

**Reading.** On every check the scout reads each tracked competitor's pricing page live with Keenable's typed fetch: the plans come back as JSON next to the page's text, and a price is kept only when its figure is in that text. A competitor is `gone` after three reads in a row fail.

**Keenable Monitors** (`settings.keenable_monitors: true`). The scout makes one Keenable page monitor per pricing page, running at `watch_interval_minutes`, and one search monitor for each thing on the market watch's list (below), running every six hours. On the server's own scheduled checks a page is then read again only when its monitor reports that it changed; what the monitor says changed goes into the log in Keenable's words (`market_signal`), and the figures still come from the checked read. A check asked for by hand (`POST …/tick`) reads every page. Monitors are standing jobs on the Keenable account: switching the setting off, untracking a competitor or a plan ending pauses them, and `POST …/monitors { "action": "delete" }` removes them.

**New competitors** (`jobs: ["discover"]`, and once a day on its own when a model is available). Keenable searches for alternatives to the two closest known competitors and for recent pages about the product itself. A model names the products in the results that compete with ours; it sees titles, snippets and URLs only, and a name counts only when the result it points at carries it. One more search looks for each product's own site, which must carry its name. A find is added as a `candidate` with the page it was found on; `POST …/competitors { "action": "track", … }` has it watched.

## The market watch

Things happen outside the company that move its market: a supplier goes bankrupt, an input gets dearer, a rule changes, a newcomer launches. The scout watches the web for them, with a list written for this company.

**The list** (`topics[]`). On the first market check a model reads block B's profile, the competitors and the cost to serve a customer, and writes four to six topics for this market: each one plain sentence naming the industry and the country, with its area and why it matters here. A founder selling drinking glasses gets glass producers closing plants, the price of gas for furnaces and freight rates; a founder selling scheduling software gets other things. New entrants are always on the list. The founder edits it with `POST …/topics`: add a topic in their own words, pause or remove one, or `suggest` to have the model propose more. At most eight are active.

**Finding** (`jobs: ["signals"]`; every six hours on its own). Each topic is one interest, as Keenable's search monitors want it:

- With `keenable_monitors` on, each topic gets a Keenable search monitor. Keenable rates what it finds from 1 to 5 and merges reports of one story; finds rated 4 and up are kept.
- A monitor only sees what is published after it is made. So a new topic is also searched once for the last 90 days, and a topic no monitor watches is searched again once a day, or whenever a check is asked for by hand. A model rates those results the same way, from the title and snippet alone, and the ones under 4 are dropped. Without a model the search's own top results are kept, marked unrated.
- A page from before the window, from the future, or (looking back) with no date is not kept: it could not be put on the timeline.

**On the timeline.** Each find is a `market_signal` in the shared log at the date its page was published, with the page's URL. It shows in the snapshot's `signals`, in `events`, and as a `signal` marker in `GET …/timeline`, so a frozen view (`?at=`) shows what was known then next to the prices and sales of then.

**No price moves because of news.** A signal carries a `hint` of what to check, set by its area in code: `check_unit_cost` for costs (when the founder confirms a new cost to serve, the floor moves and the pricing rules run as always), `recheck_competitors`, `look_at_suppliers`, `watch_demand`, `check_rules`. News of a newcomer makes the scout look for new competitors in the same round.

### What followed last time

`GET …/precedents?topic=<topic_id>` (or `?area=costs`) answers "what happened the last time something like this happened". For each earlier event on the topic it reads from the log, for the `window_days` after it (14 unless asked): the market's median price before and after, each competitor that changed a price and by how much, and our orders per day before and after. Reports within three days of each other count as one event.

`expectation` sums that up in counted figures: `direction` and `market_change_pct` for the median, `competitor_direction`, `competitors_moved` and `competitor_change_pct` for the competitors' own moves (the median can stand still while several of them move), `based_on` (how many events were counted) and `confidence` (`none`, `low` for one or two events, `medium` for three or more that agree). An event still inside its window is listed and not counted. `summary` says it in a sentence, and always says how few events it rests on.

This is a precedent, not a forecast. It shows what followed, never that the event caused it, and it only knows the prices the scout has read since the company was taken on.

## The operator

`POST /companies/:id/ask` puts a question to the operator. It gets a briefing from the log and has these tools: `sales_report`, `price_moves_and_effects`, `market_watch` (what is watched, what was found, what followed earlier events), `company_at` (the company at a past moment), `check_now`, `search_web` (with `as_of` for the past and `read_top` to read pages), `suggest_price`, `read_notes`, `remember`.

- It states only what a tool or the briefing gave it, with the page's URL for anything about the outside world.
- `suggest_price` makes a proposal that waits for the founder, in `auto` mode too. The chat never changes a price.
- The question and the answer are written to the shared log, so a later conversation, or another block, can find them.
- It needs `ANTHROPIC_API_KEY`; without it the route answers `503 no_llm`.

## The plan

The founder pays for the team monthly through Creem. The snapshot's `plan` says where that stands.

1. `POST …/plan/subscribe` makes a Creem checkout for the plan (in the platform's own Creem store, not the founder's) and returns its link in `plan.checkout_url`. Send the founder there.
2. After paying, `POST …/plan/refresh` (or the server's next pass) asks Creem: a paid checkout makes the plan `active`; a subscription that ended makes it `canceled`.
3. With `OPERATE_REQUIRE_PLAN=1`, checks, the operator and the backfill answer `402 plan_required` until the plan is active, and the scheduler skips the company. Reading (snapshot, timeline, sales) stays open. Without it the plan is shown and sold, and nothing depends on it.

The plan is sold when `OPERATE_PLAN=on` or `OPERATE_PLAN_CREEM_KEY` is set. With no key, the server makes a Creem test store for it once and keeps it in `out/operate/_plan.json`.

## Webhooks

`POST /webhooks/creem/<company_id>` takes Creem's webhooks. The body must carry a valid `creem-signature` for the secret given at onboarding (`creem.webhook_secret`) or in `CREEM_WEBHOOK_SECRET`. A webhook is a signal, not a source: it makes the analyst read the sales from Creem's API right away, so nothing enters the log that Creem's API does not confirm. The same event twice is answered and ignored. It needs a public address for the server; without one, sales are found by polling every `sales_interval_minutes`.

## The time machine

- **From now on**: every reading, sale and price change is in the log with the time it was true. `?at=` on the snapshot, and `from`/`to` on the timeline and sales, read the log up to that moment.
- **Before the company was taken on**: `POST …/backfill` asks Keenable Time Machine for past copies of each competitor's pricing page, reads the plans out of each copy with one short model call, checks every price against the copy's own text, and files it under the date the copy was taken. A copy is read once.
- `GET …/impact` puts new customers per day, and what they paid per day, before and after every price move side by side, ours and theirs, with who moved next. A side never reaches across one of our own price changes, so it measures one price. Renewals are left out: they follow the size of the customer base, not the day's price. Under eight sales in the two windows it says `confidence: "low"` instead of claiming an effect.

## Taking on a real company

```bash
npm run operate:onboard -- examples/superseded/shiftswap-round2-build.json [--landing block-c-response.json]
```

or `POST /companies` with the same JSON.

Operate needs the Creem API key of the store the landing page sells through, to read its sales and change its prices. It looks for it in this order:

1. `creem.api_key` in the onboarding body. **Block C makes the sandbox store and currently drops its key**; when it passes the key on here (server to server, never through the browser), Operate runs that very store.
2. `CREEM_API_KEY` in `research/.env`.
3. Otherwise Operate makes a keyless Creem test store of its own with the same plans, and its products' `buy_url`s are the ones that sell. The snapshot says `creem.own_sandbox: true` and gives the `claim_url`.

Keys are kept in `out/operate/<company_id>/secrets.json` (owner-only) and are never returned by any route. A live Creem key is only read from unless `OPERATE_ALLOW_LIVE_CREEM=1`.

A competitor is watched when block B's research gave it a pricing page on its own site and a plan comparable to ours. Others are listed and can be given a `pricing_url` by adding them again by hand.

## Settings of the server

All optional, in `research/.env` or the environment:

| Variable | Default | |
|---|---|---|
| `OPERATE_MODE` | `auto` | `live`, `demo`, or `auto` (live when `KEENABLE_API_KEY` is set) |
| `OPERATE_DEMO` | on | `off` stops serving the demo company next to the live ones |
| `OPERATE_PORT`, `OPERATE_HOST` | `8788`, `127.0.0.1` | |
| `OPERATE_DATA_DIR` | `out/operate` | where live companies are kept |
| `OPERATE_ALLOWED_ORIGINS` | `http://localhost:3000` | browser origins allowed to call, comma-separated |
| `OPERATE_SERVER_TOKEN` | none | when set, calls must send `Authorization: Bearer <token>` |
| `OPERATE_TICK_SECONDS` | `60` | how often due checks are started for live companies |
| `OPERATE_TM_MAX_FETCHES` | `40` | past copies one backfill may read (each costs a Time Machine read) |
| `OPERATE_MODEL` | block B's model | reads plans out of past copies |
| `OPERATE_ALLOW_LIVE_CREEM` | off | `1` lets Operate change prices in a live store |
| `CREEM_API_KEY` | none | the store to run when onboarding brings no key |
| `CREEM_WEBHOOK_SECRET` | none | the signing secret of the webhook registered in Creem |
| `OPERATE_KEENABLE_MONITORS` | off | `on`: new companies start with Keenable Monitors switched on |
| `OPERATE_PLAN` | off | `on`: sell the plan for the agent team |
| `OPERATE_PLAN_CREEM_KEY` | none | the platform's Creem key for the plan; without it a test store is made |
| `OPERATE_PLAN_PRICE`, `OPERATE_PLAN_CURRENCY` | `29`, `EUR` | per month |
| `OPERATE_PLAN_PRODUCT_ID`, `OPERATE_PLAN_SUCCESS_URL` | none | an existing plan product; where Creem sends the founder after paying |
| `OPERATE_REQUIRE_PLAN` | off | `1`: the team works only for companies with an active plan |

`npm run smoke:operate` runs the whole thing once against the real Creem test API and Keenable on a throwaway company.

## Known limits

- **Past copies often hold no prices.** Many pricing pages build their numbers in the browser, and Keenable Time Machine's copies of those pages have the plan names but not the figures. The backfill reports them as gaps; it never guesses. On the example's competitors it found copies for every page and usable prices in none. History from the day a company is taken on is complete.
- **One reader's number is not another's.** Block B and the scout read a page differently (block B may work a plan's price out for a team size). The scout's first reading of a page is therefore a baseline, and a difference from block B's number is not shown as a price change.
- **A jump of more than 40%** in a watched price is set aside (`needs_review`) and kept out of the market figures until a later reading, at least an hour on, shows the same price.
- **A typed read can come back empty** for a page that had plans a minute ago. The reading is skipped and the last one stands; three failed reads in a row mark the competitor `gone`.
- **Currencies** are compared with block B's fixed rates (`config.rubric.usdPer`). Creem sells in EUR and USD.
- **A watch topic is the model's reading of the market.** It can pick something that turns out not to matter; the founder removes it. In a live run on the example it wrote six topics and the look back found five dated reports under them.
- **Precedents start empty.** What followed an event can only be read from prices the scout has itself recorded, so a company taken on today has news from the last 90 days and no price history to set against it. The reports fill in as the company runs.
- **A new competitor is a candidate, not a fact.** The model that names it sees search results, not the product. Its own site is taken only when the address carries its name; a product whose site does not is reported as named but not found.
- **Keenable Monitors are off until switched on.** Keenable's docs say monitors are free for now, with at most 100 active per organisation (page and search together) and 10 new ones a minute; a company with eight competitors and six topics takes fourteen. Seven page monitors were made, read and deleted in a live test. A search monitor only returns pages published after it was made: it does not look back.
- **The plan was tested live up to the checkout link.** Paying it with Creem's test card (`4111 1111 1111 1111`) and seeing `active` was tested against the stand-in only.
- **Webhooks from Keenable** (`POST /webhooks/keenable`) answer `501 not_built`: monitor runs are read on each check instead.
- **The operator's answers are not streamed**: the route answers when it is done.
- One server process per data folder.
