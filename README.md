<div align="center">

# 🎟️ Tombola

**Every startup idea is a tombola ticket. Tombola tells you if yours is a winner before you spend a year on it, then sets the price, opens the checkout and keeps watching the market for you.**

[![Keenable](https://img.shields.io/badge/research-Keenable-2b59c3)](https://docs.keenable.ai)
[![Creem](https://img.shields.io/badge/payments-Creem-111111)](https://docs.creem.io)
[![Claude Opus 5.5](https://img.shields.io/badge/LLM-Claude%20Opus%205.5-d97757)](https://www.anthropic.com)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-Node%2020-3178c6)](research/package.json)
[![Tests](https://img.shields.io/badge/tests-340%20passing-2ecc71)](#-run-it-in-2-minutes)

Built for the **Creem × Keenable hackathon** · Helsinki · December 2026

[How it works](#-how-it-works) · [Run it](#-run-it-in-2-minutes) · [Keenable + Creem](#-how-keenable-and-creem-are-used) · [Business model](#-business-model) · [Team](#-team)

</div>

---

## 💡 The problem

Most founders build first and check later. They guess the market size, they don't know which competitors already sell their "unique" feature, and they pick a price by gut feeling. The tools that exist either give a one-off AI report with no sources or a payment page with nothing behind the price.

## ✨ What Tombola does

A founder types *"Tell me about your startup."* From there, Tombola runs in three steps:

| | Step | What happens | Powered by |
|---|---|---|---|
| **1** | **Evaluate the idea** | An autonomous research agent maps the market on the live web: competitors in every language, their real prices, market size, customer pain. Code then runs six checks and gives a verdict: **yes**, **not yet**, **no** or **can't tell yet**. Every fact has a source URL. | **Keenable** Search + Fetch, Claude Opus 5.5 |
| **2** | **Price it and open the checkout** | From the founder's costs and the competitors' real plans, code sets a price floor and three pricing options. The founder picks one and Tombola creates the store, the products and working checkout links. | **Creem** sandbox, Products, Checkout, Discounts |
| **3** | **Keep running the pricing** | Four agents keep watching: one reads every Creem sale, one watches competitors' pricing pages and the market news, one proposes price changes, and one answers the founder's questions. Everything sits on one timeline the founder can rewind. | **Creem** Transactions + Subscriptions + Webhooks, **Keenable** Monitors + Time Machine |

The founder stays in control at three checkpoints: confirm what we understood, pick the plan, set the limits the price may move within.

<p align="center">
  <img src="docs/block-b-flow.gif" alt="Animated flow of the research and decision step: plan, research agent with Keenable, four gates, market report, fact sheet, six checks, verdict" width="900">
</p>

## 🧠 How it works

**The rule: the model reads and reasons, code counts and decides.** The LLM never scores the idea and never sees the verdict, so the same evidence always gives the same answer and no number is made up.

```mermaid
flowchart LR
    A["Founder interview<br/>[LLM]"] --> P["Research plan<br/>[LLM]"]
    P --> R["Research agent<br/>[LLM + Keenable]"]
    R --> G{"Four gates<br/>[code]"}
    G -- "unsourced fact:<br/>rejected with reason" --> R
    G --> F["Fact sheet<br/>[LLM labels only]"]
    F --> C["Six checks + verdict<br/>[code]"]
    C -- "not yet / no / can't tell:<br/>questions, fixes, pivots" --> A
    C -- yes --> PR["Price floor + 3 options<br/>[code] → founder picks"]
    PR --> S["Store + checkout<br/>[Creem]"]
    S --> O["Operate agents<br/>[Creem × Keenable]"]
```

1. **Plan.** The model writes down the 4 to 8 claims the idea rests on and the searches that would prove or disprove each one, in the languages of the target countries.
2. **Research.** Three stages (scout, validate, deep), each with its own share of a Keenable budget. Code runs the planned searches in parallel, the model follows up and reads competitors' pricing pages through Keenable Fetch.
3. **Four gates.** Code checks every fact before it is kept: the source URL must have come from Keenable in this run, a price must appear in the cited page, a quote must be in the page's own text, and "nobody offers this" is only accepted after it was searched for.
4. **Six checks.** Market, competition, differentiation, unit economics, willingness to pay, founder fit. Each passes, is weak, fails or is unknown. Unknown is never held against the idea: it becomes a question for the founder.
5. **Verdict.** **Yes** when nothing fails and at least 3 checks pass. Otherwise the founder gets the reason, the number to hit and up to 3 rounds to fix it.

Full spec: [`docs/SPEC.md`](docs/SPEC.md) · Research engine: [`research/README.md`](research/README.md) · Operate agents: [`research/docs/OPERATE.md`](research/docs/OPERATE.md)

## 🔌 How Keenable and Creem are used

Neither tool is a bolt-on. Remove Keenable and there is no evidence to decide on; remove Creem and there is nothing to sell and no sales to learn from. Keenable's evidence sets the Creem prices, and Creem's sales tell the pricer how each price sold against the competitors Keenable keeps watching.

| Tool | Feature | What Tombola does with it | Code |
|---|---|---|---|
| Keenable | `search` | Finds competitors, substitutes, market size and demand signals, in several languages | [`research/src/session.ts`](research/src/session.ts) |
| Keenable | `fetch` with `prompt` | Reads each competitor's pricing page and returns only the plans and prices | [`research/src/session.ts`](research/src/session.ts) |
| Keenable | Monitors | Watches every competitor's pricing page and flags changes | [`research/src/operate/keenable.ts`](research/src/operate/keenable.ts) |
| Keenable | Time Machine | Rebuilds each competitor's price history from past copies of its pricing page | [`research/src/operate/keenable.ts`](research/src/operate/keenable.ts) |
| Creem | Sandbox | Makes a test store with no account; the founder claims it later | [`app/lib/creem.ts`](app/lib/creem.ts) |
| Creem | Products + Checkouts + License keys | One product per pricing tier, working checkout links on the founder's page | [`app/lib/creem.ts`](app/lib/creem.ts) |
| Creem | Discounts + Customer portal | Launch discount codes; buyers manage their own subscription | [`app/founder/[id]/discount`](app/founder/%5Bid%5D/discount), [`app/l/[id]/portal`](app/l/%5Bid%5D/portal) |
| Creem | Transactions + Subscriptions | Sales per day, MRR, how each price sold | [`research/src/operate/sales.ts`](research/src/operate/sales.ts) |
| Creem | Webhooks | Signed webhooks make sales count the moment they happen | [`research/src/operate/server.ts`](research/src/operate/server.ts) |
| Creem | Merchant of record | VAT, invoices and compliance handled for the founder | |
| Lovable | MCP `create_project` → `deploy_project` | Builds and publishes the founder's landing page with the Creem checkout in it | [`app/lib/lovable-build.ts`](app/lib/lovable-build.ts) |

## 🚀 Run it in 2 minutes

Needs Node 20.12 or newer.

```bash
git clone https://github.com/TomyCabrer/Tombola.git
cd Tombola
npm install
npm run research:setup      # installs the research engine in research/
npm run dev:demo            # app on http://localhost:3400, Operate on http://127.0.0.1:8788
```

`dev:demo` uses saved real research runs and a simulated Operate company in place of live research. Open `http://localhost:3400/copilot` to start the interview, and `http://localhost:3400/demo` for the sample result. `npm run dev:demo:build` replays a research run that ends on "build", so you can click through to the landing page and the Creem checkout.

For the live interview, research and landing copy, put `ANTHROPIC_API_KEY` in `.env.local` and in `research/.env` (`KEENABLE_API_KEY` is optional). Then run `npm run dev:live`.

**Tests** (340, no network, no keys):

```bash
npm test                        # interview, copilot, pricing proposals, Lovable lifecycle (67)
npm run test:research-planner   # research planner (22)
npm run test:qa                 # intake QA harness (7)
npm run research:test           # research agent, gates, checks, verdict, Operate (244)
```

**Operate on its own.** The Operate server ships with a demo company (two months of simulated sales and competitor price changes):

```bash
npm run operate             # http://127.0.0.1:8788
curl -s localhost:8788/companies
curl -s -X POST localhost:8788/companies/demo-shiftswap-1eb32f77/tick -d '{}'   # three competitors cut prices → the pricer proposes 21 € → 18 €
```

**Run a real research on an idea** (about 5 minutes and $1.50 of Claude usage):

```bash
cd research
cp .env.example .env        # add ANTHROPIC_API_KEY; KEENABLE_API_KEY is optional
npm run research -- fixtures/idea-profile.json --out out/run1.json
```

Example output, from a real full-depth run (`--depth deep`, about 12 minutes) on a shift-swapping app for cafés:

```
Verdict: no, passed 3 of 6 checks -> iterate (weak_idea) | confidence high | coverage met | Keenable 81/100 units (105 requests)
 | checks: 96 records accepted, 0 rejected, 3 reader answers not matching their page
 | LLM 30 requests, 2617k in / 87k out, about $3.94 (plan $0.17, research $3.30, report $0.17, decision $0.31)
```

All full real outputs are in [`research/examples/`](research/examples/README.md).

## 💶 Business model

We priced Tombola the way Tombola prices a founder's product: floor from our cost, anchor from competitors, ceiling from the founder's alternative.

| Product | Price | Our cost | Margin |
|---|---|---|---|
| **Validate**: interview, sourced research with up to 3 rounds, verdict, pricing plan, Creem store with checkout | **€29 per idea** | €4.42 worst case (3 rounds, measured) | 79% |
| **Operate**: the four-agent team watching sales, competitors and the market | **€19 per month** | €3.35 (competitors checked daily, estimated) | 76% |

Comparable tools charge $9 to $59 for a one-off idea report and $12 to $25 a month for monitoring. None of them includes a pricing plan and a working checkout. Costs, sources and profit scenarios: [`BUSINESS.md`](BUSINESS.md).

## 🛠️ Tech stack

- **Next.js 16 + React 19** for the copilot and founder dashboard
- **TypeScript** on Node 20, Zod for every contract between steps
- **Claude Opus 5.5** (Anthropic SDK): research planning, fact sheet, landing copy, operator chat
- **Qwen 3.5 9B** running locally in LM Studio: optional intake that reads the founder's website
- **Keenable**: Search, Fetch, Monitors, Time Machine
- **Creem**: sandbox stores, products, checkouts, discounts, transactions, subscriptions, webhooks
- **Lovable** (MCP): builds and publishes the founder's landing page

## 📁 Repository layout

```
app/                   Next.js app: copilot interview, founder dashboard, landing pages, Creem checkout, Lovable build
components/            UI components
lib/                   interview, intake, pricing proposals, research client, server sessions
research/              research agent, build verdict and the Operate agents (TypeScript)
  src/                 plan, research, gates, report, checks and verdict
  src/operate/         analyst, scout, pricer and operator agents; Creem and Keenable clients
  test/                244 offline tests
  examples/            full outputs of real runs
  docs/OPERATE.md      Operate routes and how prices move
tests/, qa/            app tests and the intake QA harness
scripts/               dev servers, smoke tests
fixtures/, artifacts/  sample profiles and saved model runs
docs/
  SPEC.md              full product spec and data contracts
  CONTRACTS.md, PRICING.md, RESEARCH-INPUT.md, RESEARCH-OUTPUT.md   hand-offs between steps
  DECISIONS.md, TRACKER.md, QA.md   team decisions, progress, QA
  block-b-flow.*       animated flow of the research step (html, gif, mp4, png)
presentation/          demo video tooling: storyboard, video lab, render scripts
BUSINESS.md            costs, prices, profit
```

## 📍 Status

| Part | State |
|---|---|
| Evaluate: research agent, four gates, six checks, verdict, loop back to the founder | ✅ Working, CLI and HTTP, in this repo |
| Operate: analyst, scout, pricer, operator, time machine | ✅ Working backend with a demo company, in this repo |
| Web app: founder interview, copilot interface, pricing proposals, Lovable landing page, Creem store, checkout and founder dashboard | ✅ Working, in this repo (`npm run dev:demo`) |
| Store adapted to the product type (software, download, service): tax category, license keys, file delivery | 🔧 Built by @01nietzsch, being ported into the app |

**Known limits.** Two research runs never read exactly the same pages, so a verdict can move between runs. No idea run so far has come out "yes". Checkout runs in Creem **test mode**: going live needs Creem's account review and a website on its own domain. The Operate demo uses simulated sales; its numbers are marked `demo`. More in [`research/README.md`](research/README.md#known-limits).

> Tombola gives decision support, not financial or legal advice.

## 👥 Team

| | Worked on |
|---|---|
| [@TomyCabrer](https://github.com/TomyCabrer) | Research agent and verdict (step 1), Operate agents (step 3) |
| [@Vvgit22](https://github.com/Vvgit22) | Founder interview, copilot interface, pricing proposals |
| [@01nietzsch](https://github.com/01nietzsch) | Landing pages with Lovable, Creem store, checkout and dashboard (step 2) |
| [@b00833537-maker](https://github.com/b00833537-maker) | Helped everyone across all three steps, wherever the team needed a hand |

## 🗓️ Hackathon notes

This repository is a clean snapshot of our team's working repository, where development started on 2 December 2026, so its commit history starts at the snapshot.
