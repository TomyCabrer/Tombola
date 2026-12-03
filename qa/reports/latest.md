# Tombola intake scorecard

Backend replay · fixture transport · LLM disabled

**7/17 cases passed.**

Omitted cases: none.

| Metric | Passed | Total |
|---|---:|---:|
| schema | 296 | 296 |
| evidence | 17 | 17 |
| fact | 18 | 53 |
| source | 20 | 55 |
| unknown | 110 | 111 |
| hallucination | 111 | 112 |
| gapRecall | 81 | 81 |
| gapPrecision | 81 | 110 |
| duplicates | 88 | 88 |
| targeting | 59 | 88 |
| questions | 11 | 11 |
| playback | 11 | 11 |
| confirmation | 14 | 14 |
| precedence | 3 | 3 |
| transport | 18 | 18 |

Hallucinated fields and duplicate questions are the failed checks in their respective rows. Fact, source-anchor and playback wording use lexical checks. See docs/QA.md for denominators.

## dockslip — FAIL

| Area / metric | Field | Expected | Actual |
|---|---|---|---|
| extraction / fact | solution | ["handover reminders","handoff reminders"] | null |
| provenance / source | solution | {"page":"/","quote":"sends handover reminders"} | [] |
| extraction / fact | problem | ["unassigned","missed handovers"] | null |
| provenance / source | problem | {"page":"/","quote":"pallets unassigned"} | [] |
| extraction / fact | target_customer.segment | ["smb"] | null |
| extraction / fact | current_alternative | ["spreadsheet"] | null |
| provenance / source | current_alternative | {"page":"/","quote":"shift spreadsheet"} | [] |
| extraction / fact | business_model | ["subscription","monthly"] | null |
| provenance / source | business_model | {"page":"/","quote":"monthly subscription"} | [] |
| extraction / fact | pricing_signal | ["24"] | null |
| provenance / source | pricing_signal | {"page":"/","quote":"EUR 24 per warehouse"} | [] |
| extraction / fact | pricing_signal | ["EUR","€"] | null |
| provenance / source | pricing_signal | {"page":"/","quote":"EUR 24 per warehouse"} | [] |
| extraction / fact | pricing_signal | ["warehouse"] | null |
| provenance / source | pricing_signal | {"page":"/","quote":"EUR 24 per warehouse"} | [] |
| missingness / gapPrecision | problem | ["stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | solution | ["stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | current_alternative | ["stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | business_model | ["stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | target_customer | [] | uncertain_required |
| interview / targeting | questions[0] | ["stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | problem |
| interview / targeting | questions[1] | ["stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | solution |
| interview / targeting | questions[2] | ["stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | target_customer |
| interview / targeting | questions[3] | ["stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | current_alternative |
| interview / targeting | questions[4] | ["stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | business_model |

Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## tracekiln — FAIL

| Area / metric | Field | Expected | Actual |
|---|---|---|---|
| extraction / fact | solution | ["build logs"] | null |
| provenance / source | solution | {"page":"/","quote":"replays build logs locally"} | [] |
| extraction / fact | problem | ["flaky","intermittent"] | null |
| provenance / source | problem | {"page":"/","quote":"flaky builds"} | [] |
| extraction / fact | stage | ["prototype"] | null |
| provenance / source | stage | {"page":"/","quote":"Download the prototype"} | [] |
| missingness / gapPrecision | problem | ["current_alternative","business_model","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | solution | ["current_alternative","business_model","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | stage | ["current_alternative","business_model","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | target_customer | [] | uncertain_required |
| interview / targeting | questions[0] | ["current_alternative","business_model","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","pricing_signal","funding_status","traction_signal"] | problem |
| interview / targeting | questions[1] | ["current_alternative","business_model","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","pricing_signal","funding_status","traction_signal"] | solution |
| interview / targeting | questions[2] | ["current_alternative","business_model","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","pricing_signal","funding_status","traction_signal"] | target_customer |
| interview / targeting | questions[5] | ["current_alternative","business_model","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","pricing_signal","funding_status","traction_signal"] | stage |

Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## mendfolio — FAIL

| Area / metric | Field | Expected | Actual |
|---|---|---|---|
| extraction / fact | target_customer.segment | ["consumer"] | null |
| provenance / source | target_customer.segment | {"page":"/","quote":"for households"} | [] |
| extraction / fact | solution | ["diary"] | null |
| provenance / source | solution | {"page":"/","quote":"printed repair diary"} | [] |
| extraction / fact | problem | ["old fixes","past repairs"] | null |
| provenance / source | problem | {"page":"/","quote":"find old fixes again"} | [] |
| extraction / fact | business_model | ["one-time","one time","one-off","one_off"] | null |
| provenance / source | business_model | {"page":"/","quote":"One-time purchase"} | [] |
| extraction / fact | pricing_signal | ["12"] | null |
| provenance / source | pricing_signal | {"page":"/","quote":"EUR 12 per diary"} | [] |
| extraction / fact | pricing_signal | ["EUR","€"] | null |
| provenance / source | pricing_signal | {"page":"/","quote":"EUR 12 per diary"} | [] |
| extraction / fact | pricing_signal | ["diary"] | null |
| provenance / source | pricing_signal | {"page":"/","quote":"EUR 12 per diary"} | [] |
| missingness / gapPrecision | problem | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | solution | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | target_customer | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | business_model | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| interview / targeting | questions[0] | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | problem |
| interview / targeting | questions[1] | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | solution |
| interview / targeting | questions[2] | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | target_customer |
| interview / targeting | questions[4] | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | business_model |

Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## soundgrain — FAIL

| Area / metric | Field | Expected | Actual |
|---|---|---|---|
| extraction / fact | solution | ["tag","tags","tagging","labels"] | null |
| provenance / source | solution | {"page":"/","quote":"AI tags audio clips"} | [] |
| extraction / fact | business_model | ["usage","metered"] | null |
| provenance / source | business_model | {"page":"/","quote":"Usage-based billing"} | [] |
| missingness / gapPrecision | solution | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | business_model | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | target_customer | [] | uncertain_required |
| interview / targeting | questions[1] | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | solution |
| interview / targeting | questions[2] | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | target_customer |
| interview / targeting | questions[4] | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | business_model |

Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## foldstudio — FAIL

| Area / metric | Field | Expected | Actual |
|---|---|---|---|
| extraction / fact | target_customer.segment | ["smb"] | null |
| provenance / source | target_customer.segment | {"page":"/","quote":"small museums"} | [] |
| extraction / fact | solution | ["signage","wayfinding"] | null |
| provenance / source | solution | {"page":"/","quote":"design signage"} | [] |
| extraction / fact | problem | ["lost"] | null |
| provenance / source | problem | {"page":"/","quote":"Visitors get lost"} | [] |
| extraction / fact | business_model | ["fixed","project"] | null |
| provenance / source | business_model | {"page":"/","quote":"fixed-fee project"} | [] |
| extraction / fact | pricing_signal | ["custom quote","fixed"] | null |
| provenance / source | pricing_signal | {"page":"/","quote":"Request a custom quote"} | [] |
| missingness / gapPrecision | problem | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | solution | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | target_customer | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | business_model | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| interview / targeting | questions[0] | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | problem |
| interview / targeting | questions[1] | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | solution |
| interview / targeting | questions[2] | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | target_customer |
| interview / targeting | questions[4] | ["current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | business_model |

Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## waitlist — FAIL

| Area / metric | Field | Expected | Actual |
|---|---|---|---|
| extraction / unknown | name | explicit unknown and empty value | Opening soon |
| extraction / hallucination | name | empty | Opening soon |

Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## shelftally — FAIL

| Area / metric | Field | Expected | Actual |
|---|---|---|---|
| extraction / fact | solution | ["stock","scan"] | null |
| provenance / source | solution | {"page":"/","quote":"scan each delivery"} | [] |
| extraction / fact | target_customer.segment | ["smb"] | null |
| provenance / source | target_customer.segment | {"page":"/","quote":"small shops"} | [] |
| extraction / fact | business_model | ["monthly","subscription"] | null |
| provenance / source | business_model | {"page":"/pricing","quote":"monthly subscriptions"} | [] |
| missingness / gapPrecision | solution | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | target_customer | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | business_model | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| interview / targeting | questions[1] | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | solution |
| interview / targeting | questions[2] | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | target_customer |
| interview / targeting | questions[4] | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | business_model |

Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## nextweave — PASS


Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## panier — FAIL

| Area / metric | Field | Expected | Actual |
|---|---|---|---|
| extraction / fact | solution | ["courses","shopping list","grocery list"] | null |
| provenance / source | solution | {"page":"/","quote":"liste de courses"} | [] |
| extraction / fact | target_customer.segment | ["consumer"] | null |
| provenance / source | target_customer.segment | {"page":"/","quote":"pour les familles"} | [] |
| extraction / fact | business_model | ["mensuel","monthly","subscription","par mois"] | null |
| provenance / source | business_model | {"page":"/","quote":"par mois"} | [] |
| extraction / fact | pricing_signal | ["15"] | null |
| provenance / source | pricing_signal | {"page":"/","quote":"15 par mois"} | [] |
| missingness / gapPrecision | solution | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | target_customer | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | business_model | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| interview / targeting | questions[1] | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | solution |
| interview / targeting | questions[2] | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | target_customer |
| interview / targeting | questions[4] | ["problem","current_alternative","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","funding_status","traction_signal"] | business_model |

Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## loombay — FAIL

| Area / metric | Field | Expected | Actual |
|---|---|---|---|
| extraction / fact | solution | ["delivery requests"] | null |
| provenance / source | solution | {"page":"/","quote":"route delivery requests"} | [] |
| provenance / source | target_customer | {"page":"/","quote":"exclusively for individual households"} | ["e005"] |
| missingness / gapPrecision | solution | ["problem","current_alternative","business_model","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| interview / targeting | questions[1] | ["problem","current_alternative","business_model","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","pricing_signal","funding_status","traction_signal","target_customer"] | solution |

Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## longledger — FAIL

| Area / metric | Field | Expected | Actual |
|---|---|---|---|
| extraction / fact | solution | ["shipping notices"] | null |
| provenance / source | solution | {"page":"/","quote":"indexes shipping notices"} | [] |
| extraction / fact | target_customer.segment | ["smb"] | null |
| provenance / source | target_customer.segment | {"page":"/","quote":"small port operators"} | [] |
| missingness / gapPrecision | solution | ["problem","current_alternative","business_model","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| missingness / gapPrecision | target_customer | ["problem","current_alternative","business_model","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal"] | missing_required |
| interview / targeting | questions[1] | ["problem","current_alternative","business_model","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","pricing_signal","funding_status","traction_signal"] | solution |
| interview / targeting | questions[2] | ["problem","current_alternative","business_model","stage","unit_costs","market_size_expectation","competitor_hypotheses","revenue_goal","pricing_signal","funding_status","traction_signal"] | target_customer |

Manual review: Check whether paraphrased facts and question wording preserve the meaning of the source.
Manual review: Review paraphrased duplicate questions and evidence entailment.

## localhost — PASS



## private — PASS



## internal — PASS



## invalid — PASS



## unreachable — PASS



## oversize — PASS
