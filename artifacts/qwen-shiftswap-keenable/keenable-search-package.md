# Keenable search package — ShiftSwap

Plan: `1eb39e2f63fc15b2` · Profile: `shiftswap` · Expansion: `validated`

## What this is

This is a ready-to-run market-research package generated from a confirmed founder profile. Qwen selected additional valid query combinations, but every search remains anchored to founder-provided facts; unsupported model claims must not be added.

## Research subject

- **solution**: Shift scheduling where staff swap shifts among themselves
- **one_liner**: Shift scheduling for independent cafes where staff swap shifts among themselves and the owner only approves.
- **problem**: Owners of small cafes build the weekly rota in spreadsheets and group chats, and lose hours every week to last-minute swap requests.
- **current_alternative**: Spreadsheets and WhatsApp groups
- **audience**: Owners of independent cafes
- **geo_0**: Finland
- **geo_1**: Sweden
- **geo_2**: Germany
- **candidate_0**: 7shifts
- **candidate_1**: Deputy

Exclude the founder's own product from competitor counts.

## Budget and evidence rules

- Run at most **12 searches**.
- Keep **3 searches in reserve** for follow-ups.
- Review up to **5 results per search**.
- Fetch at most **12 pages** total.
- For every claim, capture URL, publisher, exact supporting excerpt, and access date.
- If a fact is missing, write `unknown`; do not infer it.
- Preserve conflicting evidence separately instead of averaging or choosing silently.

## Copy/paste search tasks

### q01 — Shift scheduling where staff swap shifts among themselves Owners of independent cafes competing products

- Family: **direct**
- Origin: **deterministic**
- Purpose: Identify vendors that solve the same job for the intended buyer.
- Extract: Open the vendor product page. Record vendor, canonical URL, customer, job and wording supporting the overlap. Exclude the founder’s own product.
- Anchors: solution, audience

### q02 — 7shifts official pricing

- Family: **pricing**
- Origin: **deterministic**
- Purpose: Find observable prices and billing units for comparable offerings.
- Extract: Open the official price or booking page. Capture tier, amount, stated currency, billing period, unit and restrictions. Record quote-only separately. Preserve missing currency as unknown.
- Anchors: candidate_0

### q03 — Owners of small cafes build the weekly rota in spreadsheets and group chats and Spreadsheets and WhatsApp groups alternative workflows

- Family: **indirect**
- Origin: **deterministic**
- Purpose: Identify workarounds and substitutes a customer can choose today.
- Extract: Find a customer account or documented workflow. Quote how it serves the same job, what it replaces and who uses it. Label this relationship as indirect.
- Anchors: problem, current_alternative

### q04 — Shift scheduling where staff swap shifts among themselves Finland market size methodology

- Family: **market**
- Origin: **deterministic**
- Purpose: Bound the addressable market using a published estimate with a matching scope.
- Extract: Find the original publication. Extract metric, value, units, currency if monetary, reference year, geography, category, methodology and publisher. Flag broader proxy categories.
- Anchors: solution, geo_0

### q05 — Owners of small cafes build the weekly rota in spreadsheets and group chats and Owners of independent cafes customer spending case study

- Family: **demand**
- Origin: **deterministic**
- Purpose: Find buyer-side evidence of spending or stated willingness to pay for this job.
- Extract: Extract who paid or was surveyed, for what job, how much if disclosed, date and context. Distinguish transactions, stated willingness and vendor list prices.
- Anchors: problem, audience

### q06 — Shift scheduling where staff swap shifts among themselves Owners of independent cafes category terminology

- Family: **category**
- Origin: **deterministic**
- Purpose: Learn the vocabulary buyers and suppliers actually use for the category.
- Extract: Quote the exact category phrase, identify the speaker and audience, and record its URL. Keep conflicting descriptions separately.
- Anchors: solution, audience

### q07 — Shift scheduling where staff swap shifts among themselves 7shifts comparable providers

- Family: **direct**
- Origin: **llm_expansion**
- Purpose: Identify vendors that solve the same job for the intended buyer.
- Extract: Open the vendor product page. Record vendor, canonical URL, customer, job and wording supporting the overlap. Exclude the founder’s own product.
- Anchors: solution, candidate_0

### q08 — Owners of small cafes build the weekly rota in spreadsheets and group chats and Sweden cost per unit

- Family: **pricing**
- Origin: **llm_expansion**
- Purpose: Find observable prices and billing units for comparable offerings.
- Extract: Open the official price or booking page. Capture tier, amount, stated currency, billing period, unit and restrictions. Record quote-only separately. Preserve missing currency as unknown.
- Anchors: problem, geo_1

### q09 — Shift scheduling for independent cafes where staff swap shifts among themselves and the owner Germany alternative workflows

- Family: **indirect**
- Origin: **llm_expansion**
- Purpose: Identify workarounds and substitutes a customer can choose today.
- Extract: Find a customer account or documented workflow. Quote how it serves the same job, what it replaces and who uses it. Label this relationship as indirect.
- Anchors: one_liner, geo_2

## Coverage checklist

- [ ] **5 × canonical vendor** — Count direct or indirect competitors once across both discovery families. Require a vendor page showing a comparable job or a documented substitute.
- [ ] **3 × canonical vendor** — Count a verified competitor with an explicit numerical price on its own page. Retain the source wording for currency, tiers and billing unit.
- [ ] **1 × substitute** — A source identifies a substitute and explains how customers use it for the same job.
- [ ] **1 × original study** — An original source gives a figure, units, reference year and population or geography consistent with the planned scope. Record wider proxies separately.
- [ ] **1 × buyer or study** — A buyer account, contract or original survey documents payment or stated willingness to pay. A vendor list price alone is insufficient.
- [ ] **2 × publisher** — Independent publishers or buyers use the category term for the same job. Count syndicated copies once.

## Evidence capture format

Return evidence in this structure, either as a table or JSON:

```json
{
  "query_id": "q01",
  "family": "direct",
  "claim": "exact factual claim supported by the page",
  "source_url": "https://example.com/pricing",
  "publisher": "site or publisher name",
  "excerpt": "exact copied supporting text",
  "accessed_at": "YYYY-MM-DD",
  "status": "verified|unknown|rejected",
  "notes": "conflict, duplication, quote-only pricing, or scope caveat"
}
```

## Follow-up policy

Use reserved searches for uncovered criteria. Start with verified vendor names and official price pages. Use a sourced category phrase for any market follow-up. Record its parent query and source URL.

Count every search attempt and every fetched URL, including retries. On a depleted allowance, continue only with allowed actions. On exit, list unmet criteria, attempts and missing evidence; a sparse market requires a documented search trail.

## Machine-readable file

Use `keenable-input.json` when importing into tooling. Keep the query IDs unchanged so evidence can be joined back to the plan.
