# Tombola Block A evaluation

Use this harness to decide whether intake can fill an IdeaProfile from website evidence, ask for the remaining information, and preserve the founder's authority over the handoff. Run it from the QA checkout with Node 22.18+ and built-in modules. The maintained scope ends at founder confirmation.

## Reproduce the scorecards

Run the independent controls first. Choose separate output directories to retain both reports.

```sh
node --test qa/harness.test.mjs
node scripts/qa-evaluate.mjs qa/samples/passing.json /tmp/tombola-control-pass
node scripts/qa-evaluate.mjs qa/samples/failing.json /tmp/tombola-control-fail
```

The passing sample is a hand-authored developer-tool extraction. The failing sample invents a USD 4 billion market, cites a nonexistent evidence ID, assigns an invalid segment, misses a gap, repeats a known-stage question nine times and marks the initial playback confirmed. The evaluator writes latest.md and latest.json before exiting 1 for a scored failure. Malformed input, duplicate fixture IDs and incomplete full runs raise errors. A partial run explicitly lists omitted cases.

To run the current backend against every case, point the capture adapter at a checkout containing Devin's intake service. Use a shell variable or substitute the path directly.

```sh
node scripts/qa-capture.mjs ../helsi-hack-devin-intake /tmp/tombola-intake.json
node scripts/qa-evaluate.mjs /tmp/tombola-intake.json qa/reports --full
```

The capture process supplies local DNS answers and in-memory HTTP responses to the backend's normal website intake entry point. It also calls the normal founder-answer and confirmation service functions. The LLM is disabled. Guard cases count calls to the in-memory HTTP transport. All names, prices, inputs and websites are synthetic. A full capture currently covers 11 sites and six transport outcomes. The checked-in report was measured against the in-progress backend worktree on December 3, 2026.

## Fixtures and expectations

Each entry in `qa/fixtures/sites.json` maps a reserved test origin and URL paths to HTML files. Shelftally's price table and Loombay's conflicting audience statement each require following a second page. Longledger's manifest expands a short archive to over 2 MB, then supplies a 65,536-byte snapshot. Its footer price lies outside the available evidence. A separate oversized response exercises the backend byte limit with a full synthetic body. Transport expectations cover localhost, private IP, internal hostname, invalid syntax, an unavailable site and the byte limit.

Each `qa/golden/<id>.json` is a human-authored reference. A fact names a profile field, acceptable fragments, an exact source path and a short source anchor. Multiple facts on a field test separate details such as amount and billing unit. The unknown list requires an explicit unknown wrapper with an empty value. A populated value in that list counts as a hallucinated field, as does a listed forbidden literal such as an invented currency. Missing and uncertain critical fields have separate lists. Loombay has two required conflicting citations. Dockslip has a scripted founder answer, a correction and a confirm action. The script determines the expected state after each action independently of anything the backend claims.

## Capture format and HTTP integration

The evaluator reads a JSON object with a descriptive `label` and a `cases` array. Each site record has a `fixture` ID and its intake `result`, using `profile`, `evidence.items`, `gaps`, `interview_plan.questions` and `playback`. It also accepts `interviewPlan` and profile-level playback. Use the passing sample as a complete example. A transport record carries observed `outcome`, `requests` and `extracted_fields`. For Dockslip, append a `turns` array containing the returned profile after each golden action in order. Never fill observed fields or evidence from the golden.

For an HTTP evaluation once routes are available, send a synthetic fixture through the team's test API with its fixture transport installed, save the actual response body as a case's result, and replay the recorded founder actions through the answer and confirmation routes. Capture backend transport counters for guard cases in isolation. If HTTP envelopes change, unwrap them in the capture adapter. Run the same offline scoring command against that capture. If fixtures are served at different URLs, map those exact fixture URLs to their canonical origins in the capture, preserving paths and leaving unrelated URLs untouched. No public deployment of the fixtures or live HTTP evaluation was performed for this baseline.

## Read the report

Each Markdown row identifies the fixture, area, field, expected result and observed result. The JSON retains complete failure values and the check method. Counts are micro-averaged across applicable checks. A case passes when all its scored checks pass. Small passing transport cases and website cases have different scopes, so report their counts separately.

| Metric | Interpretation |
|---|---|
| schema | Selected v1 structural invariants, including required field wrappers, value types, status, unknown list, evidence IDs, gap lists and question targets. This is a partial schema check. |
| fact | Lexical recall of individually annotated facts. Review plausible paraphrases and values that mention a correct amount alongside a wrong one. |
| hallucination / unknown | Failed hallucination rows count distinct forbidden or populated-unknown fields per site. Unknown also checks explicit status, empty values and conflict uncertainty. Missing wrappers fail schema and unknown checks. |
| evidence / source | Evidence coverage counts populated fields whose cited IDs all resolve to snippets from the stated fixture page. Source checks whether a field cites the expected anchor. These have different denominators. A genuine snippet can still be irrelevant to a claim. |
| gapPrecision / gapRecall | Correct reported critical gaps divided by reported and expected critical gaps respectively. A missing-vs-uncertain mismatch harms both. |
| targeting / questions / duplicates | Relevance checks the annotated field tag against the reference. Unlabelled optional targets go to manual review. Each round permits up to eight questions and needs at least one while critical gaps remain. Failed duplicate rows count repeated normalized question texts after the first. |
| playback / confirmation / precedence | English invitation wording is a lexical proxy. The state checks verify both the boolean and profile status at intake and after each scripted action. Founder-edited values and provenance must persist through confirmation. |
| transport | Outcome, request bound and absence of extracted fields across failed fetches. Counters refer to fixture transport calls. |

## Contract decisions and limits

The README describes the final handoff. The backend draft adds explicit unknown/uncertain wrappers, a free-text pricing signal, and provenance IDs. The harness uses those wrappers and ten critical fields from the current gap rules. Optional field priorities, valid paraphrases and pricing normalization remain open to revision. A bare amount can be retained without inventing currency. Goldens treat mutually exclusive segment statements as uncertain. Market-size and revenue expectations remain unknown until supported by founder input or explicit evidence.

The README's approximate eight-question limit is scored as eight. Playback wording, paraphrased duplicates, whether a question actually asks about its tagged field, and evidence entailment need human review. Timing, public DNS/HTTP behavior, model accuracy, persistence across requests and the Block B handoff need separate integration measurements. Reuse the same source pages and reports for controlled comparisons when a local model and API capture are available.
