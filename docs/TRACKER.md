# Tombola Implementation Tracker

Last updated: 2026-12-03 · Lane: integrated demo/research pipeline · Branch: `agent/integration-block-a`

> **Note for this branch:** you are on `agent/sync-frontend-builds`, the shared sync publication line — its rules and operating loop live in [`docs/SYNC-LANE.md`](SYNC-LANE.md). The tracker below documents the upstream integration line this lane publishes.

## Active lane ownership

Devin owns this lane:

- `docs/TRACKER.md`, `docs/DECISIONS.md`, `docs/CONTRACTS.md`
- `lib/contracts/**`, `lib/intake/**`, `lib/interview/**`, `lib/llm/**`, `lib/server/**`
- `tests/**`, `fixtures/**`, `scripts/backend-*`
- `app/api/**` only after the frontend scaffold exists in the integration tree and ownership is explicit

Claude owns the frontend/visual lane, including frontend scaffold files and package/lock files. Devin must not edit package manifests or lockfiles unless the coordinator explicitly reassigns that ownership.

## Current implementation status

- [x] Separate backend worktree created
- [x] Coordination and contract documentation initialized
- [x] Dependency-free TypeScript intake pipeline implemented
- [x] Mock/disabled/LM Studio provider modes implemented
- [x] Interview gap analysis and playback/confirmation logic implemented
- [x] Real LM Studio extraction verified with runtime model key `qwen3.5-9b-mlx`
- [x] Real public website ingestion verified against `https://creem.io`
- [x] Framework-independent API adapter prepared
- [ ] Frontend/API adapter integration completed in the unified frontend tree

## Package/lockfile status

No package manifest or lockfile is intentionally modified in this lane. The implementation uses Node built-ins only: `fetch`, `node:test`, `node:assert`, `node:crypto`, `node:dns`, and TypeScript type-stripping available in Node v26.

## Integration notes for Claude

The frontend should treat `lib/server/intake-service.ts` as the main integration boundary:

1. Call `runWebsiteIntake(url, options)` when the founder submits a website URL.
2. Render `result.playback` and `result.interview_plan.questions` in the chat.
3. Collect answers as `{ field, answer, questionId? }[]`.
4. Call `submitFounderAnswers(profile, answers)` and render the returned next plan/playback.
5. Call `submitConfirmationDecision(profile, decision)` for explicit confirmation or correction.

For a Next.js route, use the framework-independent adapter in `lib/server/api-adapter.ts`:

- `handleWebsiteIntakeRequest({ url, providerMode })`
- `handleFounderAnswersRequest({ profile, answers })`
- `handleConfirmationDecisionRequest({ profile, decision })`

These functions return `{ status, body }`; the route adapter only needs to serialize `body` with the returned HTTP status. Final `app/api` wiring remains pending integration with Claude's scaffold. Devin has not rewritten frontend components.

## Verification snapshot

- `node --test tests/*.test.ts`: 15 passed, 0 failed.
- `node scripts/backend-ingest.ts --url https://creem.io --provider lmstudio --max-pages 3`: completed successfully using `qwen3.5-9b-mlx`.
- `node scripts/backend-ingest.ts --url https://creem.io --provider disabled --max-pages 3`: completed deterministic fallback successfully with the expected availability warning.

## Open integration questions

- Where the server should persist in-progress intake sessions. The current library returns serializable objects and leaves persistence to the app.
- Whether production deployment will use Node v26+ or require a TypeScript compile step. For the hackathon, Node v26 type stripping is sufficient.
- Whether LM Studio should be required in the demo path or only optional behind the deterministic fallback.

## Integration lane update

Integration branch/worktree:

- branch: `agent/integration-block-a`
- worktree: a local clone of the integration branch
- purpose: consolidated hackathon demo pipeline, isolated from continuing parallel pushes

Frozen input lanes currently merged here:

- `origin/main` at `87a2ed7` — main after the third Block B research PR; its merge topology is now contained here
- `origin/agent/claude-frontend-motion` at `f8ba0b6` — copilot frontend, project agent, and the in-thread research-to-landing/checkout handoff
- `origin/agent/codex-keenable-input` at `f9fd79c` — deterministic research input and offline output assembler
- `origin/agent/codex-intake-qa` at `84fa393` — intake QA harness and fixtures
- `agent/devin-intake-backend` at `fd7dae6` — website intake/interview backend
- `origin/block-b-research` at `be979ef` — staged evidence engine, unknowns pipeline, scout/validate/deep timing measurements, deterministic verdict updates, live scout-run examples (including block A's Qwen plan), and the Operate post-launch agent backend introduced earlier at `a58bc9c`
- `origin/vlad` selectively ported through `f5b5ee3` — Block C/Creem lifecycle and founder dashboard; the branch is not merged wholesale because it contains a conflicting Next scaffold

## Integrated pipeline now implemented

The demo pipeline is:

```txt
website/chat input
  → intake evidence extraction
  → interview answers/corrections
  → explicit playback confirmation
  → deterministic grounded Keenable input bundle
  → background Block B research execution
  → market report/build decision summary in the copilot thread
```

Implemented integration pieces:

- `app/api/copilot/route.ts`: thin Next.js route handler for copilot session, research export, research result, and refresh actions
- `lib/server/copilot-session.ts`: in-memory session/interview orchestration plus research-job state
- `lib/server/research-planning.ts`: server-side adapter into Codex's deterministic research planner
- `lib/server/research-execution.ts`: demo/live execution selector, native rich-profile + `keenable-input` CLI handoff, flat-profile compatibility adapter, and result summarizer
- `components/copilot/liveClient.ts`: browser `CopilotClient` implementation against `/api/copilot`
- `components/copilot/CopilotApp.tsx`: minimal polling while server-side research is running; no visual redesign
- `scripts/smoke-research-integration.mjs`: repeatable HTTP smoke for the whole pipeline

Session actions currently accepted by the API:

```jsonc
{ "action": "start", "mode": "chat|website" }
{ "action": "message", "sessionId": "...", "text": "..." }
{ "action": "confirm", "sessionId": "..." }
{ "action": "correct", "sessionId": "..." }
{ "action": "refresh", "sessionId": "..." }
{ "action": "export", "sessionId": "..." }
{ "action": "export-latest" }
{ "action": "research-export", "sessionId": "..." }
{ "action": "research-result", "sessionId": "..." }
```

## Research execution modes

`TOMBOLA_RESEARCH_MODE` may be `auto`, `live`, `demo`, or `off`. The default is `auto`.

- `auto`: use live Block B when `ANTHROPIC_API_KEY` is present in the environment or `research/.env`; otherwise use the bundled ShiftSwap example
- `live`: always run `research` through the Block B CLI; fails clearly if credentials/dependencies are missing
- `demo`: always load `research/examples/staged/shiftswap-qwen-plan-scout.json`
- `off`: research execution is disabled

Demo mode is explicitly labelled in the copilot thread as a sample and not live research on the founder's startup. The default sample is Block B's current scout-depth ShiftSwap run from block A's Qwen research plan. It has the current evidence/claims/confidence shape and does not end in `build`. For a deliberate end-to-end commercial handoff demo, `npm run dev:demo:build` sets `TOMBOLA_RESEARCH_DEMO_RESULT=research/examples/superseded/shiftswap-round2-build.json`; that fixture is a real saved build-verdict payload kept upstream specifically for exercising Block C, not Block B's current assessment of ShiftSwap.

Live Block B is pinned to scout depth by default: about 5 minutes, roughly $1.50 of Claude usage, and about 25 Keenable requests according to `research/README.md`. The integration passes the depth explicitly so `research/.env` cannot silently change runtime behavior; `TOMBOLA_RESEARCH_DEPTH` (or inherited `RESEARCH_DEPTH`) may intentionally select `scout`, `validate`, or `deep`. Measured validate depth is 8 min 45 s and about $2.88; full depth is about 12 minutes and $4. The child-process budgets are 8/11/15 minutes respectively. Scout remains the default because it leaves the largest safety margin; run deeper research only intentionally.

Block B dependencies are separate from the root app. Setup once with:

```bash
npm ci
npm run research:setup
```

Useful commands:

```bash
npm run typecheck
npm run build
node --test tests/*.test.ts
node --test lib/research/*.test.mjs
node --test qa/harness.test.mjs
npm run research:typecheck
npm run research:test
```

HTTP smoke from the repository root after starting the app:

```bash
npm run dev:demo
node scripts/smoke-research-integration.mjs http://localhost:3400
```

For the deliberate build-verdict handoff path:

```bash
npm run dev:demo:build
npm run smoke:az:build
```

## Verification snapshot for this freeze

- `npm run typecheck`: passes
- `npm run build`: passes; `/api/copilot` and `/copilot` are present
- `node --test tests/*.test.ts`: 27 passed, 0 failed
- `node --test lib/research/*.test.mjs`: 22 passed, 0 failed
- `node --test qa/harness.test.mjs`: 7 passed, 0 failed
- Block B package typecheck: passes
- Block B package tests: 244 passed, 0 failed
- HTTP smoke with `TOMBOLA_RESEARCH_MODE=demo`: website intake → interview answers → playback → confirmation → 9-query research input bundle → sample research result passed
- `npm run smoke:az:build`: end-to-end copilot → sample build verdict → landing/Creem generation → founder dashboard key exchange → Operate onboarding passed; artifact contained `verdict: "yes"`, `decision: "build"`, two checkout tiers, and `operate.status: "onboarded"`



## Operate backend integration

`origin/block-b-research@a58bc9c` added the post-launch Operate backend under `research/src/operate`. It is integrated as a separate supervised process, not imported into the Next.js server, because Operate owns append-only company files and two writers must never share them.

Integrated pieces:

- `scripts/dev-integration.mjs`: runs Next.js on `3400` and Operate on `127.0.0.1:8788` together; `npm run dev:demo` uses demo modes, while `npm run dev:live` uses auto/live modes
- `app/api/operate/[...path]/route.ts`: same-origin proxy at `/api/operate/*`, so browser code does not need CORS or direct access to port `8788`
- the proxy is enabled in development by default, can be controlled with `TOMBOLA_OPERATE_PROXY=on|off`, and is off in production unless explicitly enabled because Operate endpoints can change prices and spend LLM/search budget
- if `OPERATE_SERVER_TOKEN` is configured, the proxy injects it as `Authorization: Bearer ...` server-side; browser code never sees it
- `app/api/generate-landing/route.ts`: after Block C creates a landing/store, a full Block B result (`profile`, `report`, `decision`, optional `trace`) is onboarded into Operate with landing metadata, tier/product IDs, the Creem key, and webhook secret
- that handoff is server-to-server, non-fatal to landing generation, and represented in the response/stored landing only as safe metadata (`operate.status`, `company_id`, and mode); Creem secrets are not written to public landing records
- `scripts/smoke-operate-integration.mjs` / `npm run smoke:operate`: verifies health, company listing, snapshot reads, and a demo tick write through the website proxy

Frontend contract for the project-agent lane:

```txt
GET  /api/operate/companies
GET  /api/operate/companies/:company_id
POST /api/operate/companies/:company_id/ask
POST /api/operate/companies/:company_id/tick
```

The demo company is currently `demo-shiftswap-1eb32f77`. `components/agent/client.ts` now returns a real Operate-backed `AgentClient` through these endpoints; it falls back to the scripted mock only when Operate is unavailable (404/503/network), while real operator errors are shown to the founder. No visual project-agent components were changed.

Operate verification on this branch:

- research typecheck passed
- research tests: 244 passed, 0 failed
- proxy smoke passed in demo mode with one ShiftSwap company, one product, ten competitors, and `tick-accepted`
- Block C → Operate handoff smoke passed using the saved build-decision example: response included `operate.status: "onboarded"`, `company_id: "demo-shiftswap-1eb32f77"`, and `mode: "demo"`
- the stored public landing record contained Operate metadata but neither `api_key` nor `webhook_secret`
- the operator route was reached through the website proxy; the live answer could not complete because the configured Anthropic account reported its usage limit. This is environmental, and the project agent now surfaces that state instead of silently inventing an answer

- `npm run dev:demo:build` selects the saved refined ShiftSwap result whose verdict is `build`; `npm run smoke:az:build` then exercises interview → confirmation → research-result export → landing/Creem generation → founder key exchange → Operate onboarding. On 2026-12-03 this passed with verdict `yes`, decision `build`, two checkout tiers, a Claude-generated custom site, a Creem buy redirect, and Operate company `demo-shiftswap-1eb32f77`

## Block C follow-on integration

Vlad's Block C lane is selectively ported into this branch rather than merged wholesale. The wholesale branch is not merged because it contains a separate/conflicting Next scaffold; the integration keeps the current frontend shell intact. The port now includes the landing/design work through `d70e6bf`, the Creem lifecycle/founder dashboard at `f5b5ee3`, and the Lovable MCP build/Creem pop-up lifecycle at `73b1cf5`, adapted for this repository.

Integrated Block C pieces:

- `app/api/generate-landing/route.ts`: Block B payload → landing copy → Creem sandbox/products/checkouts → optional custom generated site → persisted landing
- `app/lib/llm.ts`: Vlad's Anthropic structured-output/free-text client, used when `ANTHROPIC_API_KEY` is configured
- `app/lib/lovable.ts`: structured design-brief prompt, founder style wishes, Creem pop-up instructions, and Lovable handoff construction
- `app/lib/brief.ts` and `app/lib/design.ts`: design-token readability/contrast checking, habit/repetition avoidance, and one correction pass
- `app/lib/lovable-mcp.ts` and `app/lib/lovable-build.ts`: local OAuth connection, credit-conscious project creation, status refresh, Creem-link verification, and founder-triggered publish
- `app/lovable/connect` and `app/lovable/callback`: localhost-only OAuth flow; the callback follows the actual local origin (canonical port 3400, or `TOMBOLA_PORT`) and `LOVABLE_CALLBACK_URL` remains the explicit override
- `app/lib/site.ts`: Claude-generated self-contained landing-site prompt, placeholder substitution, checkout-link validation, and sandbox CSP
- `app/types.ts`: Block C payload/landing/Creem/design-brief/Lovable contracts
- `app/lib/landing-store.ts`: disk persistence under `.landings/`, including optional generated HTML and site errors
- `app/l/[id]/site/route.ts`: serves generated HTML in a sandboxed iframe origin with restrictive headers
- `app/components/GeneratedLanding.tsx` and `styles/landing.css`: template rendering in the repository's own styling; Creem-claim/Lovable guidance now lives in the protected founder dashboard
- `app/demo/page.tsx`: manual Block C demo; when opened as `/demo?sessionId=...`, it loads the completed copilot research result for explicit founder review before generating checkout resources
- `components/copilot/BuildProposal.tsx`: after a completed research execution whose decision is `build`, exposes the in-thread **Generate landing + checkout** proposal; `/demo` remains the developer harness
- `scripts/smoke-block-c.mjs`: repeatable HTTP smoke
- Vlad's `f5b5ee3` Creem lifecycle is also ported: server-side sandbox keys, richer product catalog, per-click checkout creation, signed purchase verification, customer portal handoff, discount creation, webhook-backed live sales feed, and a cookie-protected founder dashboard
- `app/founder/[id]`: integrated-shell founder dashboard with numbered website/Creem/go-live steps, Lovable build/publish controls, pop-up based Creem claim flow, launch discount, live sales/totals feed, embeddable pricing snippet for existing sites, and pre-live checklist
- `app/founder/[id]/build`: cookie-protected, origin-checked Lovable status/start/retry/publish endpoint
- `app/l/[id]/buy/[tier]`, `thanks`, and `portal`: fresh checkout per click, signed thank-you page with license keys, and buyer billing-portal redirect
- `app/lib/creem.ts`, `pricing.ts`, `purchase.ts`, `feed.ts`, and `founder.ts`: Creem test-mode client, pricing-floor checks, signature verification, webhook synchronization, and founder authentication
- `styles/founder.css`: small utility layer for the dashboard/thanks pages without importing Vlad's scaffold or Tailwind setup

Copy/site generation cascade:

1. If `ANTHROPIC_API_KEY` is present, Claude is preferred for copy and the structured design brief.
2. If Claude is absent or fails, local Ollama is tried for copy (`OLLAMA_BASE_URL`, default `http://localhost:11434`; `OLLAMA_MODEL`, default `qwen2.5:7b`).
3. If Ollama is unavailable, deterministic fallback copy keeps the demo runnable.
4. Lovable is the default site builder for a new site. After the landing is saved, the server starts one MCP build; project creation is not retried automatically because retries can spend credits twice. The local template still renders the same copy and protected checkout fallback.
5. `SITE_BUILDER=claude` deliberately uses Claude HTML instead; `SITE_BUILDER=template` deliberately avoids an automatic credit-spending build. `SITE_BUILDER=lovable` is the explicit form of the default.
6. The legacy integration controls still work when `SITE_BUILDER` is absent: `TOMBOLA_BLOCKC_COPY_MODE=claude|ollama` makes that copy mode fail closed; `TOMBOLA_BLOCKC_SITE_MODE=template` disables automatic custom-site generation, while `claude` selects Claude HTML and makes it fail closed.
7. The browser-fragment Lovable handoff remains in the API for compatibility, but the founder dashboard no longer depends on it or hides behind `LOVABLE_ENABLED`; the MCP lifecycle is the primary path.
8. Creem product payment links are static, keyless URLs suitable for the published Lovable site and pop-up checkout. The app's `/l/[id]/buy/[tier]` route remains the local fallback because it creates a fresh signed checkout with success redirect, units and discount handling.

Block C verification on this integration branch:

- production build includes `/api/generate-landing`, `/demo`, `/l/[id]`, and `/l/[id]/site`
- real HTTP smoke passed against Creem sandbox
- returned `copy_mode: "fallback"` and `site_mode: "template"` in the credential-free local path
- Lovable handoff URL was present in the API response
- created 2 catalog products and fresh checkout redirects
- returned a founder dashboard link while keeping the Creem API key/claim token server-side
- founder-open cookie exchange, dashboard, discount creation, live feed endpoint, per-click buy redirect, and persisted landing all returned successful smoke results
- `finishSite` placeholder substitution was smoke-tested directly with a real checkout URL

The copilot deliberately disables Block B's upstream automatic `BLOCK_C_URL` handoff for app-spawned live research. Even when research decides `build`, landing/Creem resources are created only after the founder explicitly approves the in-thread proposal. Standalone CLI use can still use upstream automatic handoff, but the embedded copilot path cannot inherit that behavior accidentally.

## Hackathon limitations and boundaries

- Sessions and research jobs are in-memory only. Restarting the server ends interviews and loses job state. This is intentional for the local hackathon demo, not production persistence.
- Background execution is designed for a long-lived local Node server. It is not a serverless/edge job architecture.
- The UI displays seven aggregate buckets while the backend stores sixteen provenance-bearing fields; mapping lives in `lib/server/copilot-session.ts`.
- Questions are asked one at a time and skipped only once to avoid infinite uncertainty loops; nuanced follow-up dialogue is future work.
- Offline deterministic extraction is conservative and still misses simple facts in several synthetic QA fixtures.
- The deterministic Codex research planner and Block B's LLM research planner are intentionally kept as separate layers in this freeze: Codex provides the grounded handoff/audit bundle; Block B executes live research and produces the build decision. The latest integrated Block B commit can consume both artifacts natively; do not merge those architectures casually mid-demo.
- The default demo research result currently ends in `no`/`iterate`, so the in-thread Block C button intentionally does not appear in ordinary `dev:demo`. Use `dev:demo:build` only when the demo must exercise the commercial handoff; do not present that superseded build fixture as Block B's current assessment.
- Scout-depth output is now surfaced with its confidence, stopping reason, and open evidence classes rather than being described as complete deep research. Post-research iteration is still not implemented: the app can report the next founder question in the result, but it cannot yet collect an answer and rerun Block B with `--previous`/round 2. That is explicit future scope, not a hidden working loop.
- The credential-free Block C copy fallback remains ShiftSwap-shaped demo copy; use Claude/Ollama or fixture demos for non-ShiftSwap products rather than treating that fallback as generic generation.
- Operate now receives the research trace through the real copilot handoff. It still does not fully consume Block B's newer normalized `price_scenarios`, `minimum_units`, `base_fee`, or competitor-role metadata; improving market-medians/watch quality is follow-up work rather than a schema break.
- Parallel branches may continue advancing. Treat `agent/integration-block-a` as the stable integration line; merge new lane commits only after running the full verification set above.
