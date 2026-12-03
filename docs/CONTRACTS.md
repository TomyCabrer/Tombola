# Tombola Intake Contracts

Version: `tombola-intake/v1` · Last updated: 2026-12-03

These contracts are the backend lane's stable handoff objects. They are implemented in `lib/contracts/intake.ts`.

## 1. Evidence bundle

An `EvidenceBundle` is the deterministic input to extraction. It contains only information fetched or derived from public pages.

Important properties:

- `root_url`: user-submitted URL
- `pages[]`: fetched pages with final URL, metadata, headings, links, text excerpt, and fetch status
- `items[]`: evidence snippets with stable IDs such as `e001`
- `warnings[]`: fetch/parser/budget warnings
- `stats`: page, byte, link, and evidence counts

Every `EvidenceItem` has:

```jsonc
{
  "id": "e001",
  "page_url": "https://example.com/pricing",
  "kind": "metadata|heading|text|link",
  "label": "short label",
  "snippet": "bounded evidence text",
  "captured_at": "ISO timestamp"
}
```

## 2. Field provenance

Every profile field is wrapped in `ProfileField<T>`:

```jsonc
{
  "value": null,
  "status": "known|unknown|uncertain",
  "provenance": [
    {
      "source": "website_evidence|deterministic_fallback|founder_answer|founder_correction",
      "evidence_ids": ["e001"],
      "source_ref": "optional answer/correction ID",
      "confidence": 0.0,
      "extracted_at": "ISO timestamp",
      "notes": ["optional caveat"]
    }
  ]
}
```

`status: "unknown"` is explicit. Missing data must not silently disappear.

## 3. IdeaProfile

`IdeaProfile` is the confirmed output of Block A and the handoff into Keenable research, competitor search, pricing analysis, and Creem object generation.

Top-level state:

- `schema_version`: `idea-profile/v1`
- `id`: stable profile ID
- `status`: `draft|interviewing|playback_ready|confirmed`
- `website_url`: submitted website URL, when present
- `fields`: normalized evidence/provenance-bearing fields
- `unknowns`: field names currently unknown or uncertain
- `confirmation`: playback text, confirmation state, corrections, timestamps
- `created_at` / `updated_at`

Normalized fields:

```jsonc
{
  "name": "string|null",
  "one_liner": "string|null",
  "problem": "string|null",
  "solution": "string|null",
  "target_customer": {
    "segment": "consumer|smb|enterprise|developers|mixed|null",
    "geography": ["..."],
    "description": "string|null"
  },
  "current_alternative": "string|null",
  "business_model": "string|null",
  "pricing_signal": "string|null",
  "unit_costs": [
    { "driver": "inference", "cost_per_unit": 0.002, "unit": "request", "currency": "USD|EUR|unknown", "notes": "optional" }
  ],
  "market_size_expectation": "string|null",
  "competitor_hypotheses": ["..."],
  "revenue_goal": "string|null",
  "funding_status": "string|null",
  "traction_signal": "string|null",
  "stage": "idea|prototype|live_users|live_revenue|null",
  "differentiation": "string|null"
}
```

Important rule: `pricing_signal`, `traction_signal`, and `market_size_expectation` must not be inferred by the LLM. They are populated only when explicit evidence or a founder answer supports them.

## 4. LLM extraction payload

The LLM is asked to return only JSON of this shape:

```jsonc
{
  "fields": {
    "name": {
      "value": "string|null",
      "confidence": 0.0,
      "evidence_ids": ["e001"],
      "rationale": "short evidence-bound explanation"
    }
  },
  "warnings": []
}
```

Complex fields use their normalized value shapes. Validation is performed in code. On validation failure, the pipeline retries once with the validation errors. A second failure returns deterministic partial extraction plus warnings.

## 5. Gap analysis and interview plan

`analyzeGaps(profile)` returns deterministic field gaps:

```jsonc
{
  "missing_required": [{ "field": "problem", "priority": 95, "reason": "..." }],
  "uncertain_required": [],
  "ready_for_playback": false,
  "completion_ratio": 0.42
}
```

`createInterviewPlan(profile, gaps)` returns at most eight questions per round:

```jsonc
{
  "round": 1,
  "questions": [
    {
      "id": "q001-problem",
      "field": "problem",
      "priority": 95,
      "question": "What problem are you solving, and who feels it most strongly?",
      "why": "Required for competitor search and market research.",
      "answer_hint": "One or two plain-language sentences."
    }
  ],
  "budget": { "max_questions": 8, "estimated_minutes": 4 }
}
```

## 6. Founder answers, playback, and confirmation

Founder answers use:

```jsonc
[{ "question_id": "q001-problem", "field": "problem", "answer": "..." }]
```

`incorporateFounderAnswers` normalizes obvious enum-like answers where possible, but preserves the founder's text. Corrections use the same merge path with source `founder_correction`.

`createPlayback(profile)` creates the founder-facing summary. Nothing becomes `confirmed` unless `applyConfirmationDecision(profile, { type: "confirm" })` is called. A correction decision leaves the profile unconfirmed and incorporates the correction.

## 7. Intake result

`runWebsiteIntake(url, options)` returns:

```jsonc
{
  "evidence": "EvidenceBundle",
  "profile": "partial IdeaProfile",
  "gaps": "GapAnalysis",
  "interview_plan": "InterviewPlan",
  "playback": "string",
  "llm": { "mode": "mock|lmstudio|disabled", "status": "used|fallback|disabled|unavailable", "warnings": [] },
  "warnings": []
}
```

This object is serializable as JSON and is the immediate integration boundary for the frontend chat shell.

## 8. Framework-independent server adapter

`lib/server/api-adapter.ts` exposes serializable request/response helpers for the eventual route layer:

- `handleWebsiteIntakeRequest({ url, providerMode })`
- `handleFounderAnswersRequest({ profile, answers })`
- `handleConfirmationDecisionRequest({ profile, decision })`

Each helper returns `{ status, body }`. A Next.js or other server route should serialize `body` directly and must not treat adapter output as an ORM/database model. Persistence is intentionally outside Block A.

## 9. Copilot session transport

The integrated UI uses one JSON transport endpoint, `POST /api/copilot`. It is an application adapter, not a public stable API.

Accepted actions:

```jsonc
{ "action": "start", "mode": "chat|website" }
{ "action": "message", "sessionId": "copilot_...", "text": "founder text" }
{ "action": "confirm", "sessionId": "copilot_..." }
{ "action": "correct", "sessionId": "copilot_..." }
```

The response is a serializable copilot snapshot:

```jsonc
{
  "sessionId": "copilot_...",
  "stage": "interview|research|proposal|checkout",
  "round": 1,
  "messages": [{ "id": "msg_...", "role": "copilot|founder|system", "text": "...", "playback": null }],
  "profile": [{ "key": "product|customer|business_model|costs|market|goals|stage", "label": "Product", "value": "string|null" }],
  "asking": "product|customer|business_model|costs|market|goals|stage|null",
  "awaitingConfirmation": false,
  "confirmed": false
}
```

The seven profile keys are display buckets only. The canonical handoff remains the sixteen-field `IdeaProfile` with provenance. Sessions are currently in-memory and ephemeral.
