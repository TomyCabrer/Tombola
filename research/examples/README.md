# Block B example output: ShiftSwap

Three real runs of block B on one sample idea: ShiftSwap, shift scheduling for independent cafes in Finland, Sweden and Germany. All were run on 3 Dec 2026 with `claude-opus-5-5`.

| Run | Input | Verdict | Files |
|-----|-------|---------|-------|
| Round 1 | [`../fixtures/idea-profile.json`](../fixtures/idea-profile.json), the flat profile | Not yet, 3 of 6 checks | [`shiftswap.json`](shiftswap.json), [`shiftswap.log`](shiftswap.log) |
| Round 1, from block A | [`../fixtures/idea-profile-v1.json`](../fixtures/idea-profile-v1.json) with the searches queued in [`../fixtures/keenable-input.json`](../fixtures/keenable-input.json) | No, 3 of 6 checks | [`shiftswap-v1.json`](shiftswap-v1.json), [`shiftswap-v1.log`](shiftswap-v1.log) |
| Round 2 | [`../fixtures/idea-profile-round2.json`](../fixtures/idea-profile-round2.json), repositioned, with round 1 as the earlier result | No, 4 of 6 checks | [`shiftswap-round2.json`](shiftswap-round2.json), [`shiftswap-round2.log`](shiftswap-round2.log) |

Each `.json` is everything block B returns. Each `.log` is the progress log of the same run: every search, page read and finding.

The server offers these three as saved runs: post the same input to `npm run serve` and the run is replayed in a few seconds, at no cost. For round 2 that is the profile with round 1's `report` and `decision` as `previous`.

How to run it yourself and what each field means: [`../README.md`](../README.md).

## The staged research

| Run | Input | Verdict | Files |
|-----|-------|---------|-------|
| Round 1, scout depth (the default) | [`../fixtures/idea-profile.json`](../fixtures/idea-profile.json), the flat profile | No, 3 of 6 checks, confidence medium. 4 min 46 s, 23 Keenable units, about $1.46 | [`staged/shiftswap-scout.json`](staged/shiftswap-scout.json), [`staged/shiftswap-scout.log`](staged/shiftswap-scout.log) |
| Round 1, validate depth (`--depth validate`) | [`../fixtures/idea-profile.json`](../fixtures/idea-profile.json), the flat profile | No, 3 of 6 checks, confidence high. Every kind of evidence covered by the end of the second stage. 8 min 45 s, 60 Keenable units (11 page reads), about $2.88 | [`staged/shiftswap-validate.json`](staged/shiftswap-validate.json), [`staged/shiftswap-validate.log`](staged/shiftswap-validate.log) |
| Round 2, scout depth | [`../fixtures/idea-profile-round2.json`](../fixtures/idea-profile-round2.json), with the scout run above as the earlier result | No, 4 of 6 checks, confidence high. 5 min 29 s, 21 Keenable units, about $1.68 | [`staged/shiftswap-round2-scout.json`](staged/shiftswap-round2-scout.json), [`staged/shiftswap-round2-scout.log`](staged/shiftswap-round2-scout.log) |
| Round 1 from block A, scout depth | `profile.json` with `--plan keenable-input.json`, from `artifacts/qwen-shiftswap-keenable/` on `agent/integration-block-a` (plan `1eb39e2f63fc15b2`) | No, 3 of 6 checks, confidence medium, coverage not met. 5 min 00 s, 32 of 109 Keenable units, about $1.53 | [`staged/shiftswap-qwen-plan-scout.json`](staged/shiftswap-qwen-plan-scout.json), [`staged/shiftswap-qwen-plan-scout.log`](staged/shiftswap-qwen-plan-scout.log) |

Round 2: the founder's new difference, one flat price per location that never goes up, is sold in full by one competitor (SavorCrew) and in part by 19 more, so differentiation fails. Founder fit passes now that the profile says who the founder is. With round 1's report carried over, every kind of evidence was covered within the scout stage.

From block A: all nine of the plan's queries ran first, as searches 1 to 9 (q07 moved up to fifth), and each led to at least one recorded fact. Their ids are on `plan.queries`; a row of `trace.search_yield` is matched to its query by the query text. Two of the plan's six coverage criteria were not met by the scout stage alone: accounts of a buyer paying, and independent sources using the category's name.

These runs have everything the current code returns: `report.evidence_coverage`, `report.claims`, `decision.confidence`, `decision.gaps`. They sit in `staged/` because the round 1 run has the same input as round 1 above, and the server offers the files directly in this folder: it would otherwise have two saved runs for one input. A full-depth run of round 1 on the same day gave the same verdict and the same six check results with confidence high, in 12 min 21 s for about $3.94.

## Before the staged research

The three runs at the top were made before the research became staged and counted its evidence by kind. They have no `report.evidence_coverage`, `report.claims` or `decision.confidence`, their signals have no `kind`, and their `coverage_met` counts three criteria where a run today counts six. Everything they do have is unchanged, and a run today has all of it.

## What's in a file

| Key | Contract | What it is |
|-----|----------|------------|
| `profile` | `IdeaProfile` | The input, as the flat profile |
| `plan` | research plan | Competitor guesses, search queries, facts needed, the founder's stated difference and, in runs from round 2 on, the searches for products that already offer it |
| `report` | `MarketReport` | Competitors with prices, customer counts, market size, signals, unknowns. Every fact has a source URL |
| `decision` | `BuildDecision` | Verdict, the six checks, score, flags with reasons and advice, metrics, questions for the founder, suggested changes |
| `trace` | not a contract | The fact sheet the decision was made from (`assessment`), the text each source returned (`evidence`), what the checks refused (`checks`), Keenable and LLM usage per step, and the config the run used |

Blocks A and C only need `profile`, `report` and `decision`.

## Round 1: not yet

[`shiftswap.json`](shiftswap.json). 44 Keenable requests (24 of the 40 budget units), 14 LLM requests, about $0.94. Coverage was met. The checks accepted 25 records and refused none. The report has 6 competitors, all with pricing, 7 customer counts, 1 market-size figure, 6 signals and 3 unknowns.

**Not yet (`not_yet`), 3 of 6 checks passed → back to the founder.**

| Check | Result | Why |
|-------|--------|-----|
| Market | pass | 20,951 cafés counted: 11,614 in Germany (trade body), 6,675 in Sweden and 2,662 in Finland (directories). At the median competitor price of €40.90 a month that is €10.3M a year, and the €120k a year goal needs 1.2% of it |
| Competition | weak | 6 direct competitors, 2 of them established (7shifts, Caspeco), and no clear gap |
| Differentiation | fail, fixable | The stated difference, staff swapping shifts with the owner approving, is already offered by 7shifts, Deputy, Planday, Papershift, Caspeco and Shiftbase, each with a quote from its own page. Small venues complain about price rises and per-user costs → reposition onto that |
| Unit economics | pass | Cost €3.50 a location a month gives a price floor of €11.67, well under the 3 comparable plans (€30 to €64, median €40.90) |
| Willingness to pay | pass | 7shifts says 55,000+ restaurants use it; Caspeco reports over 6,500 customers |
| Founder fit | unknown | The profile says nothing about the founder's edge |

The question it sends back to the founder:

> Do you have experience working in or running cafés, or direct access to café owners in Finland, Sweden or Germany who could become early customers?

The change it suggests:

> Reposition onto the gap: Small venues complain that existing tools keep raising prices, charge for features they do not use, and add per-user costs as teams grow.

What to notice:

- **Prices come from the vendors' own pages.** All 18 recorded prices are in the text of a page on the vendor's own site, saved under `trace.evidence`.
- **Planday shows one plan, in US dollars.** Its pricing page builds prices in the browser and sets the currency by the visitor's country, so only the Starter plan was found, on its German order page.
- **No official count of cafés alone exists for Sweden or Finland.** Their statistics offices count cafés together with restaurants or bars, so those two counts come from directories. `report.unknowns` says so.
- **Two more runs on the same input gave the same verdict and the same six check results**, with 7 and 9 competitors.

## Round 1 from block A's formats: no

[`shiftswap-v1.json`](shiftswap-v1.json). The same idea, given as block A gives it: an `idea-profile/v1` and a `keenable-input/v1` bundle with 9 queued searches. The plan has 28 queries, the 9 queued ones first. 54 Keenable requests (34 of the 40 budget units), 13 LLM requests, about $1.13. The checks accepted 28 records and refused none. The report has 10 competitors, 8 with pricing, 5 customer counts, 1 market-size figure, 3 signals and 3 unknowns.

**No (`no`), 3 of 6 checks passed → back to the founder, with pivots.**

| Check | Result | Why |
|-------|--------|-----|
| Market | pass | 28,573 businesses counted, of which only Germany's 11,614 are cafés alone; the counts for Finland and Sweden are of a broader group. The goal needs 2.1% of the market at the median price |
| Competition | weak | 10 direct competitors, 1 of them established (7shifts), and no clear gap |
| Differentiation | fail | The stated difference is already offered by Sutja, Kelomo, Fiest, ShiftBuzz and 4 more, and the evidence shows no gap to move into |
| Unit economics | pass | Price floor €11.67 against 5 comparable plans, €18 to €86.40, median €40.90 |
| Willingness to pay | pass | 7shifts says 55,000+ restaurants use it; a small café owner reports paying about $30 a month for When I Work |
| Founder fit | unknown | The profile says nothing about the founder's edge |

What to notice:

- **Same idea, different verdict from the flat run.** This run found six products the flat run had not (Sutja, Kelomo, Fiest and others) and half as many signals. The fact sheet saw no gap to reposition onto, so the failed check was not fixable. Both runs fail the same check; they differ in whether it can be fixed.
- **This run paid for the queued searches out of block B's own budget.** Nine searches were queued, one unit each. Since then they are funded on top of the 40.
- **Three of the bundle's coverage criteria are not counted** by block B, and `plan.intake.criteria_not_counted` lists them.

## Round 2: no, after repositioning

[`shiftswap-round2.json`](shiftswap-round2.json). The founder took round 1's advice: one flat price of €19 per location, no per-user fees, and a price that stays fixed for as long as the café stays. They also said who they are, which round 1 had asked. Round 1's report was passed in as the earlier result, so its competitors and customer counts were kept and its sources stayed citable. 79 Keenable requests (31 of the 40 budget units), 15 LLM requests, about $1.35. The checks accepted 31 records and refused none. The report has 25 competitors, all with pricing, 7 customer counts, 1 market-size figure, 11 signals and 2 unknowns.

**No (`no`), 4 of 6 checks passed → back to the founder, with pivots.**

| Check | Result | Why |
|-------|--------|-----|
| Market | pass | 20,951 cafés. At the median competitor price of €39.90 a month that is €10.0M a year, and the goal needs 1.2% of it |
| Competition | weak | 23 direct competitors, 2 of them established (7shifts, Caspeco), and no clear gap |
| Differentiation | fail | Coyoteshift already offers all of the new difference: its page says "Existing subscribers and founders keep their price". 15 more competitors offer part of it, for most of them the flat price per location, among them Olbrio at the same €19 |
| Unit economics | pass | The €19 price is above the €11.67 floor. 17 comparable plans run from €7.23 to €162.98, median €39.90 |
| Willingness to pay | pass | 7shifts says 55,000+ restaurants use it; Caspeco reports over 6,500 customers; an owner calls about $20 a month worth it |
| Founder fit | pass | Ran a two-location café in Helsinki for four years, and sits on the board of a café owners' association with about 200 members |

The pivots it suggests are specific to what it found: sell in Finland first through the founder's own association, where the only local rival prices by headcount; bundle the rota with the staff ledger and food-safety checks Swedish cafés already buy together; or make a switching offer to small teams leaving tools that raised prices.

What to notice:

- **The program searched for the new difference before the model started.** `report.difference_searches` lists the four searches, in English, German, Swedish and Finnish, each worded the way a vendor would advertise a flat, locked price. This run found the small local vendors that already sell it. The earlier run that made no such searches found none.
- **Answers on the old difference were dropped.** Round 1 recorded six competitors as offering shift swaps. That says nothing about a flat price, so those answers were not carried over. Five of the six were checked again, and Caspeco is left without an answer. `report.stated_difference` holds what they were checked for this time.
- **A competitor can offer part of the difference.** 15 records say `"answer": "partly"`, with the page's words and, in `covers`, which part: "flat price per location, unlimited staff", "price locked for as long as the subscription stays active".
- **A second run of this round came out "not yet" instead of "no", with the same six check results.** It found 28 competitors and 15 direct ones selling the flat price, but the one vendor it found offering all of the difference was not a direct competitor. So no direct competitor offered all of it, and the finding was the fixable one: the flat price is what this market already sells, lead with what is left. Whether one more small vendor turns up moves the verdict between "not yet" and "no". It no longer moves it to "yes".

## A build payload for trying block C

[`superseded/shiftswap-round2-build.json`](superseded/shiftswap-round2-build.json) is an earlier run of round 2 that ended on **"yes", build**. Its verdict does not stand: that run checked ten competitors, found none with a flat price, and never searched for the small vendors that have one. The two later runs searched and found 14 and 15 direct competitors selling it. It is kept for one purpose, as a real `{ profile, report, decision }` with a "build" verdict to try the hand-off to block C with:

```bash
npm run handoff -- examples/superseded/shiftswap-round2-build.json http://localhost:3000/api/generate-landing
```

The server does not offer it as a saved run. Do not show it as block B's reading of the idea.
