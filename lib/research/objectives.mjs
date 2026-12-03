// The first pass takes one search per objective in this order.
// Phrasings are question intents. Their strings never assert a research finding.
export const objectives = [
  {
    family: 'direct', purpose: 'Identify vendors that solve the same job for the intended buyer.',
    extraction: 'Open the vendor product page. Record vendor, canonical URL, customer, job and wording supporting the overlap. Exclude the founder’s own product.',
    intents: ['competing products', 'comparable providers', 'vendors for the same problem'],
    metric: 'distinct_verified_competitors', minimum: 5, distinct_by: 'canonical_vendor',
    qualifies: 'Count direct or indirect competitors once across both discovery families. Require a vendor page showing a comparable job or a documented substitute.'
  },
  {
    family: 'pricing', purpose: 'Find observable prices and billing units for comparable offerings.',
    extraction: 'Open the official price or booking page. Capture tier, amount, stated currency, billing period, unit and restrictions. Record quote-only separately. Preserve missing currency as unknown.',
    intents: ['official pricing', 'plans and fees', 'cost per unit'],
    metric: 'competitors_with_observed_price', minimum: 3, distinct_by: 'canonical_vendor',
    qualifies: 'Count a verified competitor with an explicit numerical price on its own page. Retain the source wording for currency, tiers and billing unit.'
  },
  {
    family: 'indirect', purpose: 'Identify workarounds and substitutes a customer can choose today.',
    extraction: 'Find a customer account or documented workflow. Quote how it serves the same job, what it replaces and who uses it. Label this relationship as indirect.',
    intents: ['alternative workflows', 'substitutes and workarounds', 'manual alternatives'],
    metric: 'documented_substitutes', minimum: 1, distinct_by: 'substitute',
    qualifies: 'A source identifies a substitute and explains how customers use it for the same job.'
  },
  {
    family: 'market', purpose: 'Bound the addressable market using a published estimate with a matching scope.',
    extraction: 'Find the original publication. Extract metric, value, units, currency if monetary, reference year, geography, category, methodology and publisher. Flag broader proxy categories.',
    intents: ['market size methodology', 'industry statistics market value', 'market estimate reference year'],
    metric: 'scoped_market_estimates', minimum: 1, distinct_by: 'original_study',
    qualifies: 'An original source gives a figure, units, reference year and population or geography consistent with the planned scope. Record wider proxies separately.'
  },
  {
    family: 'demand', purpose: 'Find buyer-side evidence of spending or stated willingness to pay for this job.',
    extraction: 'Extract who paid or was surveyed, for what job, how much if disclosed, date and context. Distinguish transactions, stated willingness and vendor list prices.',
    intents: ['customer spending case study', 'buyer willingness to pay survey', 'procurement contract award'],
    metric: 'buyer_payment_observations', minimum: 1, distinct_by: 'buyer_or_study',
    qualifies: 'A buyer account, contract or original survey documents payment or stated willingness to pay. A vendor list price alone is insufficient.'
  },
  {
    family: 'category', purpose: 'Learn the vocabulary buyers and suppliers actually use for the category.',
    extraction: 'Quote the exact category phrase, identify the speaker and audience, and record its URL. Keep conflicting descriptions separately.',
    intents: ['category terminology', 'industry terminology', 'buyer guide categories'],
    metric: 'independent_category_sources', minimum: 2, distinct_by: 'publisher',
    qualifies: 'Independent publishers or buyers use the category term for the same job. Count syndicated copies once.'
  }
];

export const sourceRule = 'For every external claim return its URL, exact supporting excerpt, publisher and access date. Record missing facts as unknown and preserve conflicting sources separately.';
