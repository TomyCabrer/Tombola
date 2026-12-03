# Returning Keenable evidence

Save the delivered `keenable-input.json` with the run. The offline assembler turns a capture into one JSON file with three sections. `evidence` contains source-linked observations and review issues. `coverage` measures each criterion against the delivered thresholds. `market_report` contains the draft competitors, pricing, market figures, signals and conflicts for the decision teammate. The draft can be inspected with partial coverage.

## Run locally

From the repository root, initialize the executor’s return using the exact bundle that was searched.

```sh
node scripts/research-report.mjs lib/research/examples/b2b-saas/keenable-input.json --init /tmp/return.json
```

Record searches, fetched passages and reviewed observations in that return. The following example uses a complete synthetic capture and writes the result to a separate file.

```sh
node scripts/research-report.mjs lib/research/examples/b2b-saas/keenable-input.json lib/research/examples/b2b-saas/synthetic-return.json /tmp/warehouse-report.json
node --test lib/research/*.test.mjs
```

Code integrations can import `emptyReturn(bundle)` from `lib/research/returns.mjs` and `buildMarketReport(bundle, capture)` from `lib/research/market-report.mjs`. Both are offline functions. The CLI writes to the named output path. For each run, keep the input files and output at separate paths.

## What the executor returns

The `keenable-return/v1` envelope contains `plan_id` and a SHA-256 digest of the complete bundle. The initializer supplies both. This matters when two model expansions share a plan ID and reuse a query ID for different search text. JSON object key order and file formatting do not change the digest.

| Array | One record per | Required information |
|---|---|---|
| searches | Search attempt, including a retry or failed search | Delivered query ID, family and verbatim query, plus absolute HTTP(S) result URLs. Use an empty results array for a failed or empty search. For a follow-up, provide a new query ID, parent query ID and the triggering result URL from that earlier search. |
| fetches | Attempted page fetch | Query ID, URL and status (`ok` or `failed`). A successful fetch also supplies source text, publisher and access timestamp. Supply a bounded passage of original page text as `text`. For linked pages, record absolute URLs in the parent's `links` and the child's `parent_url`; list successful parents before children. |
| observations | Reviewed finding or knowledge gap | Unique `id`, executed `query_id`, matching `family` and `status`. A `verified` row supplies `source_url`, an excerpt from the successful fetch and the family-specific `data` below. An `unknown` row records the gap without asserting a fact. Optional publisher and access time must match the captured page. |

Use the original page URL and passage even when a model helped select the passage. Keep publisher names consistent across pages. Use a fetched page from the same query for each verified observation. A normalized citation carries the verified excerpt, publisher, access time, query IDs and observation IDs. A summary supplied in `claim` is never copied into report facts.

### Typed observation data

String-valued factual attributes must appear in the excerpt. Numbers must match a whole numeric token. Supply the figure in the source’s displayed units, using JSON numbers and explicit unit text. For example, a source reporting GBP 12 million is represented by value 12, unit “million” and currency “GBP”. The numeric matcher supports decimal points and comma thousands grouping.

| Family | Data fields | What qualifies |
|---|---|---|
| direct | vendor, vendor_url, positioning | Same-host official product page with quoted name and comparable job. |
| indirect | substitute, workflow; optional vendor and vendor_url together | A documented workaround counts once per substitute. A named offering on its official host can also count as a competitor. Omit vendor fields for a buyer-described manual workflow. |
| pricing | vendor, vendor_url, amount, optional tier, currency, period, unit | Explicit amount on an official page for a separately identified competitor. Use null amount for undisclosed or quote-only pricing. Missing currency stays null. |
| market | study, metric, value, year, geography, category, methodology, unit, optional currency, original (boolean), scope (matched or proxy) | An original, scoped estimate. When a geography is specified by intake, the source geography must match a planned geography. Proxies remain available for review. |
| demand | buyer_or_study, basis (transaction, survey or list_price) | Distinct buyers or original studies reporting payment or stated willingness to pay. Vendor asking prices are ineligible. |
| category | term | Independent publishers using the same category term. Shared hosts, publisher names or identical excerpts collapse into one source for that term. |

The executor reviews relevance, ownership of official pages, study originality, matching category, buyer evidence and source independence. Code checks whether source text and data are present and linked. It cannot establish that the submitted snapshot faithfully reproduces a live page, or that a number in a passage refers to the claimed tier. Alias matching across vendor domains, geographic translations and semantic contradictions in prose require human review.

## How to read the result

- Invalid bundle identity, query lineage, impossible budgets or duplicate observation IDs invalidate the capture. The CLI exits with an error. For an individual unsupported claim, other rows are still evaluated. Inspect `evidence.issues` for the observation ID and rejection reason.
- Duplicate observations of the same captured evidence retain their contributing IDs. Competitors and priced competitors count once per canonical host. An official pricing page alone establishes no competitor relationship. A founder name or origin supplied in the plan is excluded from vendor observations.
- Comparable prices with different amounts and conflicting estimates for the same study, year and scope are retained as evidence and listed under `market_report.conflicts`. The unresolved numbers are withheld from the corresponding tiers, estimates and coverage counts. Effective dates, currency conversions and comparable units should be reviewed before resolving them.
- Coverage includes the count, target and actual distinct keys for each criterion. `coverage_met` requires all six thresholds. If evidence is insufficient, the status is `incomplete`, or `budget_exhausted` when both numerical allowances reach zero. The assembler assesses the supplied snapshot; a teammate may end research earlier when no useful action remains.
- A downstream reader can resolve every report evidence ID in `evidence.items`. Treat a null currency, empty tier list or absent estimate as missing information. No conversion, extrapolation or build decision is applied.

The warehouse fixture uses fictional publishers and figures. It reaches the six thresholds with six synthetic searches and twelve captured pages. Replaying it tests the handoff contract and arithmetic.
