# Keenable research input

The teammate running research receives `keenable-input.json`. It includes the confirmed profile reference, subject to exclude from competitor counts, grounded inputs, six objectives, an ordered search queue, page extraction prompts, coverage thresholds and request allowances. The accompanying `brief.md` presents the same work in reading order. Neither artifact contains research findings.

## Generate a handoff

From the repository root, run these commands with Node 22.18+.

```sh
node scripts/research-plan.mjs lib/research/examples/b2b-saas/profile.json /tmp/tombola-research
node --test lib/research/research.test.mjs
```

The first command writes `research-plan.json`, `keenable-input.json` and `brief.md` to the chosen directory. Use a separate output directory for each profile revision. A third CLI argument accepts recorded model JSON as a file. The examples directory contains complete handoffs for warehouse software, an inference-cost SDK and a mobile bicycle repair service. The SDK example replays a synthetic model proposal from `model-suggestions.json`.

## Integrate with intake and the local model

Pass the confirmed `profile` returned by Devin's confirmation service. The adapter checks the v1 discriminator, profile ID, status, explicit confirmation flag and timestamp. It reads known topic, problem, audience, geography, alternative and competitor-candidate fields. For each value it records a current founder answer/correction reference or website evidence ID. When a founder provenance entry omits its optional source_ref, the anchor references that entry by JSON Pointer within the retained confirmed profile. A profile containing only a name or unsupported inputs needs more intake. The earlier, flat README sketch needs to be normalized upstream.

```js
import { buildResearchInput } from './lib/research/planner.mjs';
import { renderBrief } from './lib/research/brief.mjs';

const { plan, bundle } = await buildResearchInput(confirmedProfile, {
  complete: request => localProvider.complete(request),
  budget: { max_searches: 12, reserved_followups: 3, max_fetches: 12, results_per_search: 5 }
});
const markdown = renderBrief(bundle);
```

Omit `complete` for deterministic planning. The optional callback matches Devin’s completion request and response shape. It receives short instructions, the permitted family intents, anchor IDs and their profile text. It returns an object with a JSON string in `text`. Model suggestions can change the phrasing, ordering of terms, and which grounded hypotheses to pursue. Each proposal chooses a family-specific intent and up to three anchor IDs. The planner supplies the actual profile terms, purpose and extraction instructions. This constrained vocabulary makes novel company names, figures, locations and instructions in model output rejectable by code. Extending the reviewed intent vocabulary is a code change.

The six base searches have priority over expansion. Valid suggestions are ordered by family in rounds, deduplicated against the base searches and capped before deterministic second phrasings fill remaining planned slots. Invalid JSON, unsupported combinations, extra keys or a provider failure discard the proposal batch and preserve the deterministic queue. The bundle records disabled, validated or fallback status. A validated proposal can still yield zero extra searches after deduplication or budget limits.

## Contracts

`lib/research/contracts.schema.json` is a JSON Schema draft 2020-12 document. Its root validates a complete bundle. Individual contracts are available at `#/$defs/<name>`. Use `assertContract(name, value)` for shape checks and `validateBundle(bundle)` for budget, ordering, uniqueness, cross-references and search-text reconstruction.

| Contract | Meaning |
|---|---|
| ResearchPlan | Confirmed profile identity, source-bearing anchors, objectives, budget, coverage, execution and sourcing rules |
| KeenableInputBundle | Self-contained plan and ordered queries, with a plan revision identifier and expansion status |
| KeenableQuery | Stable ID within the bundle, execution priority, family, origin, anchor IDs, purpose, search arguments and fetch prompt |
| ResearchObjective | Family, first-pass priority, reason to investigate and evidence to extract |
| CoverageCriteria | All required criteria, each with a metric, numeric minimum, distinct counting key and qualifying evidence |
| QueryBudget | Total search attempts, reserved follow-ups, total page fetches and results per search |

A plan ID identifies the deterministic plan inputs and policy. Multiple expansion variants may share it. Retain the delivered bundle with results so local query IDs resolve to the exact searches used. An anchor traces a request to founder context or website evidence held by intake. Candidate names remain hypotheses until the executor finds independent support. The planner omits private financial expectations from search construction. It forms search phrases from the first fourteen usable words of each selected field and uses the first stated geography for initial market scope. Additional geographies and candidates are available in the plan for follow-ups. When geography is absent, extract and report the scope used by the source.

## Execute and return evidence

1. Start with the lowest numeric query priority. Pass `query.search` as search arguments. Select relevant public result URLs and use `query.fetch_prompt` as the page extraction instruction. Keep the query ID with every observation.
2. Count distinct qualified observations under each criterion. Under the proposed defaults, seek five competitors across direct and substitute discovery, prices for three competitors, one substitute, one scoped market estimate, one buyer payment or survey observation, and two independent sources for category language. These planning defaults extend the README's proposed competitor, pricing and market thresholds.
3. Stop early when all criteria are satisfied. Every attempted search, including retries, consumes a search slot. Each fetched URL consumes one fetch slot, including URLs in batch requests. Nine queued searches and three reserved follow-ups share the default twelve-search limit. The twelve-page fetch limit is separate. Use follow-ups for unanswered criteria and record the triggering evidence.
4. Return observed facts, unresolved questions and conflicting sources. A price list supports an asking price. A buyer transaction or survey supports a willingness-to-pay observation. When the evidence is sparse, return the attempted searches and outstanding criteria. Budget exhaustion alone never meets coverage.

Use the offline return initializer and the typed observation format in [Returning Keenable evidence](RESEARCH-OUTPUT.md). The assembler checks each cited passage against the captured fetch, computes the six coverage counts and writes a draft MarketReport.
