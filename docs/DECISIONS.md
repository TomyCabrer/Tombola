# Tombola Implementation Decisions

Last updated: 2026-12-03

## D1. The LLM is embedded in a deterministic pipeline

Decision: website extraction is not a generic chatbot interaction. Code fetches pages, bounds input size, extracts deterministic facts, builds evidence, validates structured output, calculates missingness, chooses interview questions, and controls confirmation. The LLM only converts supplied evidence into candidate structured fields.

Rationale: reproducibility, safety, and a clean handoff to Keenable/pricing/Creem blocks.

## D2. Local-first LLM provider with deterministic fallback

Decision: the preferred local model is the already-downloaded Qwen3.5 9B MLX 4-bit model through LM Studio's OpenAI-compatible server. On this machine the download directory is `lmstudio-community/Qwen3.5-9B-MLX-4bit`, while the LM Studio runtime/API identifier is `qwen3.5-9b-mlx`. `MockLLMProvider` is used in tests. If LM Studio or the model is unavailable, deterministic extraction still returns a partial profile with warnings.

Rationale: local operation for the hackathon without making the demo depend entirely on a local server state.

## D3. Evidence-bound extraction only

Decision: prompts instruct the LLM to use only supplied evidence, use `null` for unsupported fields, cite evidence IDs, and avoid inferring market size, revenue, pricing, or traction. Invalid structured output is retried once with validation errors and then falls back to deterministic partial extraction.

Rationale: reduce hallucination and make uncertainty explicit.

## D4. Flattened founder-expectation fields

Decision: the initial README draft nested market expectations under `founder_expectations`. The implemented v1 profile flattens those values into `market_size_expectation`, `competitor_hypotheses`, `revenue_goal`, and `funding_status` so that every field can carry independent provenance, confidence, unknown state, and correction history.

Rationale: provenance and gap analysis are materially simpler and more accurate.

## D5. Dependency-free Node/TypeScript implementation

Decision: no runtime or test dependencies are added in the backend lane. The code uses TypeScript syntax that Node v26 can execute directly through type stripping. External API compatibility is plain HTTP/fetch.

Rationale: avoid conflicts with Claude's package/lockfile ownership and keep the hackathon integration lightweight.

## D6. Public-page fetching is conservative

Decision: fetching is limited to public HTTP/HTTPS pages, blocks obvious local/private network targets, caps redirects, response bytes, page count, and extraction input size. The first implementation fetches the submitted page plus a small number of same-origin key pages such as pricing/about/product pages.

Rationale: enough evidence for useful extraction without turning the intake into a crawler.

## D7. Persistence is outside this lane for now

Decision: intake state is represented as serializable objects. Files in `lib/server` expose application-facing functions but do not choose a database.

Rationale: the frontend/backend scaffold and deployment shape are still being integrated.

## D8. Qwen hybrid-reasoning output mode

Decision: for LM Studio, the provider renders Qwen ChatML manually and includes an empty thinking block after the assistant generation tag before calling the OpenAI-compatible legacy completions endpoint. This prevents Qwen 3.5 from spending the output budget in hidden reasoning content and makes direct JSON generation reliable for this extraction task.

Rationale: the normal chat-completions path repeatedly exhausted tokens as reasoning content. This workaround was verified locally with the already-downloaded model and is covered by a regression test.

## D9. Integrated copilot session boundary

Decision: the integrated frontend talks to one thin `/api/copilot` route. The route delegates to a framework-independent `CopilotSessionService` that owns in-memory interview sessions, question selection, corrections, confirmation, and mapping from the sixteen-field backend profile to the frontend's seven display buckets.

Rationale: this keeps Next.js wiring thin, makes the interview behavior testable with `node:test`, avoids exposing backend internals to the browser, and preserves the frontend's existing `CopilotClient` seam. In-memory state is a deliberate hackathon simplification, not a production persistence decision.

## D10. Explicit TypeScript extension imports in the unified app

Decision: the unified Next.js tree enables `allowImportingTsExtensions` so the backend modules can keep explicit `.ts` relative imports. These imports are required for direct Node v26 type-stripping execution of scripts and tests.

Rationale: one source tree now serves both the Next.js app and dependency-free Node test/scripts. A strict nullability issue in key-page selection was fixed instead of weakening TypeScript configuration.
