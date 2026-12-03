# Business: costs, prices, profit and market

Draft of 3 December 2026. Every number below is one of three kinds:

- **Measured**: from a real run of our code, with the log it comes from.
- **Estimate**: worked out from the code's settings and published prices, not yet measured.
- **Decided**: a choice the team has made.

Exchange rate used: 1 EUR = 1.10 USD, the rate the research code uses.

## What we sell

| Product | What the founder gets | How it is charged |
|---|---|---|
| **Validate** | The interview (block A), sourced market research with up to 3 rounds of questions (block B), a build verdict, a pricing plan and a Creem store with working checkout links (block C) | Once per idea |
| **Operate** | After launch, four agents keep running the product: one reads every Creem sale, one watches competitors' prices and market news with Keenable, one proposes price changes the founder approves, one answers the founder's questions | Monthly subscription, sold through Creem |

Validate brings founders in. Operate is the recurring revenue.

## What each part costs us

### Validate, per idea

| Part | What runs | Cost | Kind |
|---|---|---|---|
| A · Interview | Claude, a few short turns | Not measured yet | |
| B · Research, one round (scout stage, the default, about 5 minutes) | Claude Opus 5.5 + 20 to 49 Keenable requests | **$1.33 to $1.68** of Claude + $0.08 to $0.20 of Keenable | Measured, 4 runs: `research/examples/staged/*.log`, `research/out/founder-copilot-scout.log` |
| B · Research, deeper (validate stage) | Same, more searching | $2.88 + 110 requests ($0.44) | Measured, 1 run: `research/examples/staged/shiftswap-validate.log` |
| B · Research, full (all three stages, about 12 minutes) | Same | $3.94 + 105 requests ($0.42) | Measured, 1 run |
| C · Landing page copy | Claude Opus 5.5 at low effort | Not measured yet | |
| C · Creem store and checkout links | Creem sandbox | Free | Creem docs |

At about **$1.62 per round** (Claude plus Keenable at the paid rate), one idea costs us:

| Rounds | Cost |
|---|---|
| 1 | $1.62 (EUR 1.47) |
| 2 | $3.24 (EUR 2.95) |
| 3, the most the loop allows | $4.86 (EUR 4.42) |

Keenable gives an organization **100,000 requests a month free**, then charges $4 per 1,000 ([Keenable docs](https://docs.keenable.ai/credits)). Below that allowance the Keenable part costs nothing; the table counts it at the paid rate to be safe.

### Operate, per customer per month

Estimates from the code's settings, for a founder with 6 competitors and 5 market topics.

| Agent and job | How often | Keenable requests a month | Cost |
|---|---|---|---|
| Scout: read each competitor's pricing page | Every hour (the code's default today) | 4,320 | $17.28 |
| | Every 6 hours | 720 | $2.88 |
| | Once a day | 180 | $0.72 |
| Scout: search market news, 5 topics | Once a day | 150 | $0.60 |
| Scout: look for new competitors | Once a day | about 90 | $0.36 |
| Scout: past prices from Keenable Time Machine | Once, when the company joins | 36 reads at $0.004 | $0.14, once |
| Operator: answer the founder's questions | Assumed 10 questions a month at about $0.20 each | | about $2.00 (not measured) |
| Pricer (rules in code) and analyst (Creem API) | | | Free |

| Watching pricing pages | Total per customer per month | Customers the free Keenable allowance covers |
|---|---|---|
| Every hour | **$20.24 (EUR 18.40)** | 21 |
| Every 6 hours | $5.84 (EUR 5.31) | 104 |
| Once a day | **$3.68 (EUR 3.35)** | 238 |

**The watch interval decides whether Operate makes money.** At the code's default of every hour, a EUR 19 subscription loses about EUR 0.50 a month per customer once Keenable is paid for. Competitors rarely change prices more than once a week, so once a day should be the default. Hourly watching can be a paid upgrade, or come from Keenable Monitors, whose price we have not checked yet.

### Fees on our own sales

Creem, as merchant of record, takes **3.9% + 40 cents per transaction** and handles VAT and invoicing ([Creem pricing](https://creem.io/pricing)). Reviews report extra fees: 2% on split payments and affiliate sales, 5% on revenue recovered from abandoned carts, and a fee per dispute (about $25). Check [Creem's docs](https://docs.creem.io/merchant-of-record/finance/payouts) before relying on totals.

### Not counted yet

Hosting, our own time, refunds and disputes, and any change in Claude, Keenable or Creem prices. Claude Opus 5.5 costs $4 per million input tokens and $20 per million output tokens. Running the research on Claude Sonnet 5.5 ($2 / $10) would roughly halve the Claude part, but we have not tested whether the research stays as good.

## What we charge

**Validate costs EUR 29 per idea. Operate costs EUR 19 a month.** Both are sold through Creem.

We priced our own product the way it prices the founder's:

- **Floor:** our cost ÷ (1 − 70% margin), plus Creem's fee.
- **Anchor:** what competitors charge.
- **Ceiling:** what the founder's alternative costs them.

What competitors charge (from our own research run, below):

- **Monthly tools:** $12 to $25 a month, median $19.
  - Visualping $14
  - AI Cofounders from $19
  - VentiMap from $20
  - doany Pro from $25
  - OwlHound price tracker $12 to $29
- **One-off idea reports:**
  - DimeADozen $9
  - startupconcept.ai $19.99
  - Preuve AI $59 (packs $89 to $349)
- **Price objections:**
  - On r/roastmystartup, $14.99 for an AI idea report is called too expensive unless it shows hard data.
  - On r/vibecoding, a $3 to $5 validation offer gets "I can do it myself".

### Operate (monthly)

The floor at daily watching is **EUR 14.35**.

| Option | Price | Creem fee | Our cost | Profit per customer | Margin |
|---|---|---|---|---|---|
| Penetration | EUR 12 | EUR 0.87 | EUR 3.35 | EUR 7.79 | 65%, below our 70% target |
| **Market rate (chosen)** | **EUR 19** | EUR 1.14 | EUR 3.35 | **EUR 14.51** | **76%** |
| Premium (the code's default today) | EUR 29 | EUR 1.53 | EUR 3.35 | EUR 24.12 | 83% |

EUR 19 sits at the median of what founders already pay for monthly tools. EUR 29 is above every comparable price our research found. Our own research run flagged that, so a premium price would need proof that founders pay for the extras: sales analysis and price changes applied in Creem.

### Validate (per idea, one-off)

Cost is counted at the worst case, 3 rounds: EUR 4.42.

| Option | Price | Creem fee | Profit | Margin |
|---|---|---|---|---|
| Low | EUR 19 | EUR 1.14 | EUR 13.44 | 71% |
| **Chosen** | **EUR 29** | EUR 1.53 | **EUR 23.05** | **79%** |
| Deep research (all three stages each round) | EUR 49 | EUR 2.31 | EUR 42.27 (before the extra research cost, about EUR 8 more for 3 rounds) | about 70% |

EUR 29 is above the cheap reports ($9 to $20) and half of Preuve AI's $59. It includes what none of them include together: up to three rounds, a pricing plan and a working checkout. The risk: founders already object to $14.99 for a report.

## Profit: scenarios

These are illustrations, not forecasts: nobody has paid us yet. Assumptions:

- Validate at EUR 29, with 2 research rounds per idea on average.
- Operate at EUR 19, watching once a day.
- Gross profit is before hosting and our time.

| Validations a month | Operate subscribers | Revenue a month | Our costs and fees | Gross profit a month |
|---|---|---|---|---|
| 20 | 10 | EUR 770 | EUR 134 | EUR 636 (83%) |
| 50 | 30 | EUR 2,020 | EUR 358 | EUR 1,662 (82%) |
| 200 | 150 | EUR 8,650 | EUR 1,568 | EUR 7,082 (82%) |
| 500 | 526 | EUR 24,494 | EUR 4,598 | EUR 19,896 (81%) |

The last row is about EUR 10,000 a month from Operate alone: 526 subscribers × EUR 19 = EUR 9,994.

## Market

**Who buys:**
- Early-stage founders and indie makers validating and launching a product.
- Later, small live software companies checking their price.
- A typical micro-SaaS business is 1 to 3 people ([indiemakerlist](https://indiemakerlist.com/indie-hackers)).

**How many:**

| Figure | Value | Source | How far to trust it |
|---|---|---|---|
| Active micro-SaaS businesses worldwide, 2025 | about 20,500 | [quickmarketpitch](https://quickmarketpitch.com/blogs/news/micro-saas-how-big) | Low: a blog estimate |
| Startups incorporated through Stripe Atlas in 2025 | about 23,000 | [Stripe](https://stripe.com/resources/more/startup-statistics-you-should-know) | Medium: one channel only |
| Atlas formations, growth | up 41% in 2025; 20% charged a first customer within 30 days, up from 8% in 2020 | [Stripe annual letter 2025](https://assets.stripeassets.com/fzn2n1nzq965/3LlGw839Q6kUwxZlLZDtH6/75ddcbada4aa7743dd8ec7d0f9ca497e/Stripe-annual-letter-2025-desktop.pdf) | Good |
| Startups with verified revenue that earn $0 a month | 58.4% of 13,774 | [BigIdeasDB](https://bigideasdb.com/is-micro-saas-worth-it) | Medium |

**Bottom-up market for Operate:**
- Micro-SaaS alone: 20,500 businesses × EUR 19 × 12 = **about EUR 4.7 million a year**.
- EUR 10,000 a month needs 2.6% of them.
- Founders validating new ideas come on top. Nobody has counted them, but the Atlas numbers show the flow grows each year.

**Not used:** a "$243 billion micro-SaaS market". That is the revenue of those businesses, not what they would spend on a tool like ours.

**What the $0 figure means:**
- More than half of small software products have no sales to optimise.
- Validate is for them. Operate is for the minority already selling.
- Operate's market is smaller than the founder count suggests.

## Research: what our own product said about us

We ran Founder Copilot on itself: block B's scout stage, 3 December 2026, $1.33 of Claude and 20 Keenable requests. Files: `research/out/founder-copilot-profile.json` and `research/out/founder-copilot-scout.json`.

**Verdict: not yet, 2 of 6 checks passed (a yes takes 3).**

| Check | Result | Why |
|---|---|---|
| Market | pass | About 20,500 micro-SaaS businesses at the $19 median price |
| Competition | weak | 21 direct competitors, none established or funded, and no clear gap between them |
| Differentiation | fail, fixable | No competitor sells the whole package, but every part of it is sold by at least 3 |
| Unit economics | unknown | We did not say how many research runs one customer uses a month |
| Willingness to pay | pass | Passed on weak evidence: no source independent of vendors shows a founder paying |
| Founder fit | unknown | The profile said nothing about our team |

The tool's own message says "15 competitors already offer a working checkout". That overstates it, a wording bug in block B: 15 competitors each offer *one part* of our difference, and 3 of them set up a checkout. The finding itself holds.

**Who sells each part already:**

| Part of our offer | Competitors |
|---|---|
| Sourced idea research and a verdict | Preuve AI ($59 report), startupconcept.ai ($19.99), IdeaOne, RawKit, PricingOS, AI Cofounders ($19/month) |
| Watching competitors' prices | SignalDart, PriceGazer, PriceSignal, Monity AI, SaaStrack, OwlHound ($12 to $29/month), Visualping ($14/month) |
| Proposing and applying price changes | Luska, SaaS Factory, Leverprice (already connects to Creem) |
| An agent that builds the product and checkout | VentiMap ($20/month), Locus Founder, Cofounder, Crevio, doany ($25/month) |

**What founders say:**
- **They set prices once and rarely revisit them.** Founders on [r/SaaS](https://reddit.com/r/SaaS/comments/1relrwy/your_pricing_was_probably_set_by_your_first_5) and [r/Entrepreneurs](https://reddit.com/r/Entrepreneurs/comments/1thy05f/most_founders_i_analyze_are_underpricing_by_3040) say so. One founder now [checks competitors' pricing pages by hand every 3 months](https://reddit.com/r/SaaS/comments/1qwdols/how_much_mrr_are_you_losing_because_you_never). Another commenter says every founder they know [repriced within three months](https://reddit.com/r/SaaS/comments/1tvq932/how_should_i_price_my_saas).
- **Asking ChatGPT or Claude to validate an idea "yields a polite yes with no real research behind it"** ([r/vibecoding](https://reddit.com/r/vibecoding/comments/1v9fxo2/would_you_pay_35_once_for_a_real_ai_validation)). This is the gap sourced research fills. The same thread shows the objection, though: "I can do it myself".
- **Distribution:** Creem's docs list third-party tools built on Creem ([docs.creem.io](https://docs.creem.io/llms.txt)), a channel straight to founders who already sell with Creem.

**What it asked us:**
1. How many research runs does one paying Operate customer use a month?
2. What edge do we have in reaching early-stage founders?

## Risks and what to check next

| Risk | What we know | Next step |
|---|---|---|
| Crowded market | Every part of the offer is sold by at least 3 products; only the whole loop is new | Lead with the loop: idea → research → verdict → price → checkout → price kept up to date. Start with one narrow group: founders who sell through Creem |
| Founders may not pay | No source independent of vendors shows founders paying for this; price objections at $3 to $15 per report | Pre-sell to 10 founders before building more; offer Validate with the first Operate month included |
| Churn after launch | Not searched yet; 58% of small products earn $0, and those have nothing for Operate to optimise | Sell Operate only to founders with sales; measure churn from Creem webhooks |
| Operate costs | Hourly watching costs more than a EUR 19 plan earns | Watch once a day by default; price Keenable Monitors |
| Costs not measured | Block A interview, block C landing copy, operator answers | Measure them on the next demo run |
