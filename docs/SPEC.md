# Tombola · product spec

> An AI copilot that takes a founder from **"I have an idea"** to **"I have a validated plan, a pricing strategy and a working checkout"**.

Status: planning · Last updated: 3 Dec 2026 · This spec is the team's shared context. If something here is wrong or a decision changes, update this file.

**What runs today:** block B (research and decision), from the command line or over HTTP. It reads both profile shapes block A produces and can hand a "build" verdict to block C. To run it, call it from the interface and read its output, see [`research/README.md`](../research/README.md).

## Local integration workflow

Use one canonical development server:

```bash
npm run dev:demo
```

That starts two supervised processes with demo research mode:

- the integrated Next.js app at `http://localhost:3400`
- the standalone post-launch Operate backend at `http://127.0.0.1:8788`

Next.js dev mode uses Fast Refresh, so frontend/server-file edits are hot-reloaded; do not run `npm run build` and `npm start` for ordinary iteration. Use production build/start only for final verification. `npm run dev:live` uses the normal auto/live research and Operate selection instead. For an end-to-end demo that deliberately uses the saved ShiftSwap build verdict, run `npm run dev:demo:build`; the interface still labels it as sample research rather than live research on the entered idea.

Browser/frontend code should call Operate through the same-origin proxy:

```text
/api/operate/companies
/api/operate/companies/:company_id
/api/operate/companies/:company_id/ask
```

Do not import `research/src/operate` into Next.js: Operate owns its own files and must remain a separate process. The proxy is enabled in development by default and disabled in production unless `TOMBOLA_OPERATE_PROXY=on`. If `OPERATE_SERVER_TOKEN` is configured, the proxy and Block-C handoff inject it server-side as a bearer token; it is never exposed to browser code. Verify the proxy with `npm run smoke:operate` while the development server is running.

Lovable is the default builder for a new marketing site. Open `http://localhost:3400/lovable/connect` once on the computer running the app and log in; OAuth client/token state stays in the server-side, git-ignored `.landings/accounts` store. Set `LOVABLE_WORKSPACE_ID` only when the account has multiple workspaces, and `LOVABLE_CALLBACK_URL` only for a nonstandard tunnel/proxy. Builds spend workspace credits, so automatic creation never retries an unconfirmed request. `SITE_BUILDER=claude` keeps Claude-generated HTML as the deliberate alternative, while `SITE_BUILDER=template` avoids an automatic credit-spending build; without `SITE_BUILDER`, the legacy `TOMBOLA_BLOCKC_SITE_MODE=claude|template` controls still apply.

To check whether team lanes have new commits to integrate:

```bash
npm run sync:lanes
```

The command fetches GitHub refs and prints exactly which integration/Claude/Block-B/Vlad commits are new, plus any commits on the current branch that are not pushed yet. Exit code `2` means at least one lane is stale; it does not mean the check failed. Vlad's lane is tracked by a manual checkpoint because his work is selectively ported rather than merged wholesale.

To sync your lane with the combined frontend + product-build state, merge or rebase from the shared publication line `origin/agent/sync-frontend-builds`. That lane is operated per [`docs/SYNC-LANE.md`](SYNC-LANE.md) and contains no work that is not pushed.

Port `3000` is not canonical for this project because another local project may already use it.

Useful verification commands:

```bash
npm run typecheck
npm test                    # intake/copilot tests
npm run test:research-planner
npm run test:qa
npm run research:typecheck
npm run research:test
npm run smoke:operate       # requires the dev servers to be running
npm run smoke:az:build      # full sample build-decision run; use dev:demo:build
```

---

## 1. What we're building

A conversational interface that works like a startup consultant:

1. **Asks questions** until it understands the founder's idea well enough to research it.
2. **Researches** the market on the live web with **Keenable** (competitors, market size, competitor pricing).
3. **Decides: do we keep building?** If not, it goes back to the founder with what's missing or what should change, and the loop repeats.
4. **Writes a binding proposition** (an LLM-written plan) covering why the idea is worth building and **how to price it**. Pricing is our main novelty.
5. **Builds the payment layer** with **Creem** once the founder approves the plan: products, checkout and tax compliance, so the idea can take money from day one.

**Who it's for:** early-stage founders validating an idea. Later, also small live companies that want to check their pricing and positioning.

---

## 2. Roadmap

Original diagram: [`docs/roadmap.jpg`](roadmap.jpg). The same flow is shown below, with the steps where the LLM reasons marked **[LLM]**.

```mermaid
flowchart TD
    subgraph A["A · Founder input"]
        Q["We ask questions [LLM]"] <--> P["Provide data<br/>(founder)"]
    end
    subgraph B["B · Research and decision"]
        T["Treat the data [LLM]"] --> K["Query Keenable [LLM + tool]"]
        K --> O["Output Keenable [LLM]"]
        O --> D{"Do we keep building? [LLM]"}
    end
    Q --> T
    D -- "No: missing data or idea needs changes" --> P
    D -- Yes --> C["C · Binding proposition of building [LLM]<br/>plan + pricing, founder validates"]
    C --> E["D · Build interface + payment wall / compliance<br/>with Creem [tool]"]

    style A fill:#fdecea,stroke:#e74c3c
    style B fill:#eaf7ea,stroke:#2ecc71
```

| Block | Steps | Output | Tools |
|-------|-------|--------|-------|
| **A · Founder input** | We ask questions ↔ Provide data | `IdeaProfile` confirmed by the founder | LLM |
| **B · Research and decision** | Treat the data → Query Keenable → Output Keenable → Do we keep building? | `MarketReport` + `BuildDecision` | LLM + Keenable |
| ↳ *No* | Back to **Provide data** with targeted questions or suggested changes | Updated `IdeaProfile` | LLM |
| **C · Binding proposition** | Plan + pricing options → founder edits and selects | Selected `Proposition` | LLM |
| **D · Build** | Products, checkout, payment wall, tax compliance | Creem store + checkout links | Creem |

---

## 3. Block-by-block spec

### A · We ask questions ↔ Provide data
Open with *"Tell me about your startup."* The LLM then asks follow-ups, only for what's missing:

- **Product:** what it does, for whom, what problem it solves
- **Customer:** segment (consumer / SMB / enterprise / developers), geography, the alternative they use today
- **Business model:** how they expect to make money, any price they have in mind
- **Costs:** main cost per customer or per unit of usage (e.g. inference, API calls, hosting)
- **Market expectations:** how big they think the market is, who they see as competitors
- **Goals:** expected revenue / ROI horizon, funding situation
- **Stage:** idea / prototype / live with users / live with revenue

Rules:
- No more than about 8 questions per round. A round should take under 5 minutes.
- The block ends with a **playback** ("Here's what I understood…"). The founder confirms or corrects it. Nothing goes to block B until the founder confirms.

### B · Research and decision

**Treat the data.** The LLM turns the `IdeaProfile` into a **research plan**: competitor hypotheses, search queries (several phrasings of the problem and the solution), and the facts we need (market size, competitor pricing).

**Query Keenable.** This is an agent loop, not a single call. The LLM runs searches, reads results, fetches the pages that matter and decides on follow-up queries. It stops when the coverage criteria are met or the query budget runs out.

| Job | Keenable feature | What we extract |
|-----|------------------|-----------------|
| Find competitors | `search` | Names, URLs, one-line positioning |
| Competitor deep-dive | `fetch` with `prompt` on competitor sites | Target customer, features, funding if public |
| Competitor pricing | `fetch` with `prompt` on `/pricing` pages | Model (seat / usage / flat), tiers, price points |
| Market size | `search` for market reports and news | TAM/SAM figures with source and year |

Coverage criteria (proposal): at least 5 competitors found (or a clear statement that the space is empty), pricing found for at least 3 of them, and at least 1 sourced market-size figure.

**Output Keenable.** The LLM structures the raw results into a `MarketReport`: it removes duplicate competitors, flags sources that contradict each other, and attaches a source URL to every fact. If a fact can't be sourced, it's marked "unknown". We never invent figures.

**Do we keep building?** The decision is made by a program, not by the LLM, so the same evidence always gives the same verdict and every result names the rule and the facts behind it.

1. **The LLM fills in a fact sheet** from the `IdeaProfile` and the `MarketReport`: categories and pointers into the report, no scores and no arithmetic. For example: which competitors are direct, whether the evidence shows an unserved gap, which plan of each competitor is comparable, how many units of each cost one customer uses per month. Anything the evidence doesn't settle is "unknown".
2. **Code computes the numbers**: cost per customer per month, price floor (cost ÷ (1 − target margin)), the median and highest comparable competitor price, the share of the market the revenue goal needs, and counts of direct, funded, paid and free-only competitors.
3. **Code runs six checks**, one per dimension. Each check **passes**, is **weak**, **fails** or is **unknown**. Every check that doesn't pass says why (with the numbers and sources) and gives advice.

| Check | Weak when | Fails, but the founder can fix it, when | Fails when |
|-------|-----------|------------------------------------------|------------|
| Market | Demand is shrinking | Revenue goal needs more than 2% of TAM / 10% of SAM → lower the goal to a stated ceiling or widen the segment | n/a |
| Competition | ≥ 5 direct competitors, or ≥ 2 established or funded ones, and no clear gap | n/a | n/a |
| Differentiation | The difference is incremental and can be copied | Same offer as competitors, but the evidence shows a gap → reposition onto that gap | Same offer and no gap |
| Unit economics | The price floor is above the median competitor price (needs a premium price) | Price in mind is below the floor → charge at least the floor; or the floor is above every competitor price → cut cost to a stated target | Cost is at or above the highest competitor price |
| Willingness to pay | Sourced demand, but nobody shown to pay | n/a | Three or more free-only alternatives and no sign of anyone paying |
| Founder fit | The profile shows no edge | n/a | n/a |

A check is **unknown** when the evidence can't settle it. Unknown is never counted as evidence against the idea: it becomes a question for the founder.

4. **The checks give the verdict.** The score is the number of checks passed, out of 6.

| Verdict | When | What the founder gets | Next |
|---------|------|-----------------------|------|
| **Yes** (`yes`) | No check fails and at least 3 pass | The score and the weak points, weakest first, each with a reason and advice | → block C; the weak points go into the proposition's risks |
| **Not yet** (`not_yet`) | Nothing rules the idea out, but it isn't a yes: a check fails on something the founder can fix, or fewer than 3 checks pass | "Passed 2 of 6 checks, a yes takes 3, because …" and what would get it there: the target for each fixable fail, the advice for each weak point | Founder changes it (or disputes it) → profile updated → decision runs again |
| **No** (`no`) | Only when a check fails with nothing to change it to. Weak points and unknowns never give a "no" | Which check fails and why, advice per check, and 2–3 pivots | Back to the founder |
| **Can't tell yet** (`cannot_tell`) | More than 2 checks are unknown; or fewer than 3 pass and the unknown ones could change that | Targeted questions | Founder answers → decision runs again |

- The loop is capped (proposal: 3 rounds). On the last round nothing more can be asked, so "can't tell yet" is no longer possible and the verdict is final.
- "Founder fit" doesn't count toward the unknown limit while `IdeaProfile` has no field for it.
- Block B returns the fact sheet it decided from. When the founder only changes a number (a price, a goal), the rules can be run again on that fact sheet: no new research and no LLM call.

### C · Binding proposition of building (LLM)
The plan the founder approves. It contains:

1. **Verdict summary:** why this is worth building, top 3 risks, with sources.
2. **Pricing (core novelty):** 2–3 options (e.g. *penetration*, *market-rate*, *premium*). Each has:
   - pricing model (subscription / usage / seat / one-off / credit packs) and **value metric** (what the customer pays per unit of)
   - tiers, price points, billing period, trial or free tier
   - rationale with sources, expected gross margin, main risk
3. **Next steps** to launch.

How prices are set:
- **Floor:** unit cost ÷ (1 − target margin). Target gross margin is ≥ 70% for SaaS; lower is acceptable for AI products with high compute costs, but must be stated.
- **Anchor:** competitor price points and structures from the `MarketReport`.
- **Ceiling:** value delivered to the customer and the cost of their current alternative.

The founder sees everything side by side, edits any field and **selects one option**. The selected proposition is saved and versioned.

**Design constraint:** every pricing option must map one-to-one to Creem objects, so block D is a direct translation rather than a manual rebuild. Creem currently prices in **USD and EUR** only.

### D · Build the interface + payment wall / compliance with Creem
- Creem is the **merchant of record**: it is the legal seller and handles payments, global sales tax / VAT, invoicing and compliance. That covers the "legislation" part of the roadmap.
- MVP uses **Creem's sandbox**. An agent can create a test store and a `creem_test_` key without the founder having a Creem account, and the founder then claims the store at `creem.io/claim`.
- We create one Creem product per tier (billing type and period), discount codes if the plan has any, and checkout links. The founder gets a claimed store, working test checkout links and a pricing-table snippet for their site.
- **Going live is the founder's step:** live payments need a Creem account review, which includes a **website on its own custom domain**. We tell users this up front.

### Later (not on the roadmap yet)
- **Keenable Monitors** on competitor sites and pricing pages: alerts when a competitor changes prices or a new one appears.
- **Creem webhooks** (payments, cancellations) feed real conversion and churn data back into the pricing step.
- **Existing-company mode:** start from the company's URL + Creem store, run blocks B–C, output "here's how your pricing compares and what to change".

---

## 4. LLM reasoning layer

The LLM is the reasoning engine at every step except the API calls themselves. **The rule: the LLM reasons, explains and writes; code does arithmetic, validation, thresholds and API calls.** That keeps decisions reproducible and stops the LLM from making up numbers.

| Step | What the LLM reasons about | What code does instead |
|------|---------------------------|------------------------|
| We ask questions | Which information is missing; what to ask next; when the profile is complete; writing the playback summary | Validates `IdeaProfile` against the schema |
| Treat the data | Turns the profile into a research plan: competitor hypotheses, queries, facts needed | — |
| Query Keenable | Reads results, decides which pages to fetch and which follow-up queries to run, decides when coverage is enough | Makes the API calls; rate limits, caching, query budget |
| Output Keenable | Extracts structured facts, removes duplicates, flags contradicting sources | Checks every source URL actually exists in the retrieved results |
| Do we keep building? | Fills in the fact sheet: classifies competitors, gap, differentiation and evidence of payment; writes questions and pivots | Computes costs, price floor and market prices; runs the six checks; counts the score and picks the verdict; caps loop rounds |
| Binding proposition | Chooses pricing model and value metric; writes tiers and rationale in plain language | Computes price floor, margins and competitor medians; validates the plan maps to Creem |
| Build with Creem | Translates the selected plan into Creem tool calls | Executes the calls; sandbox-vs-live guard; no duplicate products |

Every LLM step also saves a short **reasoning summary** ("why we concluded this"), which is shown to the founder and logged for debugging.

---

## 5. Data contracts (draft)

These are the hand-offs between steps. Keep them stable so people can work on blocks in parallel.

```jsonc
// IdeaProfile (block A output). Block B also reads the intake branch's `idea-profile/v1`
// and maps it onto this shape: see research/README.md, "The input".
{
  "name": "string",
  "one_liner": "string",
  "problem": "string",
  "target_customer": { "segment": "smb|enterprise|consumer|developers", "geography": ["..."] },
  "current_alternative": "string",
  "business_model_guess": "string",
  "unit_costs": [{ "driver": "inference", "cost_per_unit": 0.002, "unit": "request", "currency": "USD" }],
  "founder_expectations": { "market_size": "string", "competitors": ["..."], "revenue_goal": "string" },
  "stage": "idea|prototype|live_users|live_revenue",
  "round": 1,
  "confirmed_by_user": true
}

// MarketReport (Output Keenable)
{
  "competitors": [{ "name": "", "url": "", "positioning": "", "pricing": { "model": "", "tiers": [] }, "sources": ["url"] }],
  "market_size": [{ "metric": "TAM", "value": 0, "currency": "USD", "year": 2026, "source": "url" }],
  "signals": [{ "claim": "", "source": "url" }],
  "conflicts": [{ "claim": "", "sources": ["url", "url"] }],
  "coverage_met": true
}

// BuildDecision (Do we keep building?)
{
  "level": "yes|not_yet|no|cannot_tell",
  "checks": { "market": "pass|weak|fail|unknown", "competition": "weak", "differentiation": "fail",
              "unit_economics": "pass", "willingness_to_pay": "pass", "founder_fit": "unknown" },
  "score": { "passed": 3, "weak": 1, "failed": 1, "unknown": 1, "total": 6, "needed": 3 },
  // Why each check that didn't pass didn't, with advice. Weakest first.
  "flags": [{ "dimension": "differentiation", "kind": "fail|weak|unknown", "fixable": true,
              "rule": "differentiation.reposition", "reason": "", "advice": "", "sources": ["url"] }],
  "metrics": { "currency": "EUR", "unit_cost": 3.5, "price_floor": 11.67,
               "market_prices": { "count": 3, "min": 24, "median": 45, "max": 72.27 }, "founder_price": null,
               "direct_competitors": 8, "strong_direct_competitors": 2, "paid_competitors": 7, "free_only_competitors": 1,
               "goal_share_of_market": 0.0002 },
  "decision": "build|iterate",                     // build = yes (go to block C)
  "iterate_reason": "missing_data|weak_idea|null", // missing_data = cannot_tell; weak_idea = not_yet or no
  "scores": { "market": 0, "competition": 0, "differentiation": 0, "unit_economics": 0, "willingness_to_pay": 0, "founder_fit": 0 },  // derived from checks: 5 pass, 3 weak or unknown, 2 fixable fail, 1 fail
  "justifications": [{ "dimension": "market", "text": "", "sources": ["url"] }],
  "questions_for_founder": ["..."],
  "suggested_changes": ["..."],                    // not_yet: what would get it to a yes; no: the pivots
  "reasoning_summary": "string",
  "insufficient_evidence": ["founder_fit"],
  "round": 1,
  "final_recommendation": false
}

// Proposition pricing option (block C) -> maps to Creem products
{
  "label": "market-rate",
  "model": "subscription|usage|seat|one_time|credits",
  "value_metric": "per seat / per 1k requests / ...",
  "currency": "USD|EUR",
  "tiers": [{ "name": "Pro", "price": 29, "billing_period": "monthly|yearly|one_time", "includes": ["..."], "trial_days": 14 }],
  "discounts": [{ "code": "LAUNCH20", "type": "percentage|fixed", "amount": 20 }],
  "price_floor": 12.5,
  "expected_gross_margin": 0.75,
  "rationale": [{ "text": "", "sources": ["url"] }],
  "risks": ["..."]
}
```

---

## 6. Proposed architecture

To be decided as a team (see section 9). Proposal:

- **Frontend:** Next.js chat UI + a proposition-review screen
- **Orchestrator:** one LLM agent (model TBD) that runs the blocks in order and calls tools
- **Research:** Keenable API (or its MCP server)
- **Payments:** Creem API / TypeScript SDK (or its hosted MCP server)
- **Storage:** Postgres for profiles, reports, decisions, propositions and their versions
- **Secrets:** API keys server-side only, never in the client or in prompts

---

## 7. External services: quick reference

### Keenable (web search for AI agents)
| | |
|---|---|
| Search | `POST https://api.keenable.ai/v1/search`, `X-API-Key` header. Params: `query`, `max_results`, `snippet_max_length` |
| Fetch | `POST https://api.keenable.ai/v1/fetch`. Params: `urls`, optional `prompt` (returns an answer instead of the full page), `max_chars` |
| Keyless | `/v1/search/public`, `/v1/fetch/public`, need an `X-Keenable-Title` header. 1,000 req/hour, 10 req/s, shared per IP. Fine for prototyping. |
| Free key | 100,000 requests/month, then $4 per 1,000 |
| Also | Monitors (needs key), SELECT (needs account), Time Machine (Early Access) |
| MCP | `https://api.keenable.ai/mcp` |
| Docs | https://docs.keenable.ai |

### Creem (merchant of record + payments)
| | |
|---|---|
| What it does | Legal seller of record. Handles payments, global sales tax / VAT, subscriptions, compliance |
| API | `https://api.creem.io` (live), `https://test-api.creem.io` (sandbox), `x-api-key` header |
| Supports | One-time payments, subscriptions, seat-based billing, trials, discounts (percentage / fixed), revenue splits, affiliates, license keys, webhooks, customer portal |
| To verify | Usage-based / metered billing and credit packs (marketed for AI products, not yet checked in the docs) |
| Agent tooling | Hosted MCP `https://mcp.creem.io/mcp` (OAuth), TypeScript SDK, Next.js adapter, CLI |
| Fee | 3.9% + 40¢ per transaction |
| Going live | Account review + website on its own custom domain |
| Docs | https://docs.creem.io |

---

## 8. Scope

**MVP (demo-ready)**
- [ ] Block A: question loop + playback/confirmation → `IdeaProfile`
- [x] Block B: research plan + Keenable agent loop → `MarketReport` with sources
- [x] Block B: "Do we keep building?" with rubric, and the loop back to the founder (the interface still has to show the verdict and ask the questions)
- [ ] Block C: proposition with 2–3 pricing options + review/select screen
- [ ] Block D: Creem **sandbox** store with products + working test checkout

**Later**
- [ ] Monitors + alerts on competitor and pricing changes
- [ ] Creem webhook data feeding back into pricing
- [ ] Existing-company mode
- [ ] Exportable plan (PDF / deck)

---

## 9. Open questions

1. **Name** of the product.
2. **Pricing on the roadmap:** pricing is our main novelty but has no box of its own in the diagram (it currently sits inside "Binding proposition"). Should it get its own step?
3. **LLM model** and whether one model runs every step or a cheaper one handles research.
4. **Decision thresholds** for "Do we keep building?" (`rubric` in `research/src/config.ts`): target margin 70%, crowded at 5 direct competitors, goal share caps, and how many of the 6 checks must pass for a "yes" (3).
5. **Loop cap:** how many founder ↔ research rounds before a final recommendation (proposal: 3).
6. **Keenable budget:** max queries per idea (affects cost and latency).
7. **Creem ownership:** sandbox-then-claim flow (proposed), or founders connect their own Creem account from the start?
8. **Usage-based pricing:** confirm what Creem supports before the pricing step recommends it.
9. **Disclaimer wording:** outputs are decision support, not financial or legal advice.
10. **Owners:** who takes which block.

| Area | Owner |
|------|-------|
| A · Founder input + UI | TBD |
| B · Research (Keenable) + decision | Tomy (`TomyCabrer`), in [`research/`](../research/README.md) |
| C · Proposition + pricing | TBD |
| D · Payments (Creem) | TBD |
| LLM prompts + reasoning layer | TBD |

---

## 10. Ground rules for the agent

- Cite a source for every external fact. Say "unknown" rather than guess.
- Never move past a confirmation point without the founder: the playback in block A and plan selection in block C.
- Explain every decision in plain language a non-technical founder can follow.
- Keep the founder in control: every recommendation is editable.
