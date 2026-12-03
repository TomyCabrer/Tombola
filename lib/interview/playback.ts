import type { IdeaProfile, ProfileField, ProfileFieldName, TargetCustomer, UnitCost } from '../contracts/intake.ts';
import { ensureProfileFields } from '../contracts/profile.ts';

const LABELS: Record<ProfileFieldName, string> = {
  name: 'Name',
  one_liner: 'One-liner',
  problem: 'Problem',
  solution: 'Solution',
  target_customer: 'Target customer',
  current_alternative: 'Current alternative',
  business_model: 'Business model',
  pricing_signal: 'Pricing evidence',
  unit_costs: 'Unit costs',
  market_size_expectation: 'Market expectation',
  competitor_hypotheses: 'Competitor hypotheses',
  revenue_goal: 'Revenue/validation goal',
  funding_status: 'Funding status',
  traction_signal: 'Traction evidence',
  stage: 'Stage',
  differentiation: 'Differentiation',
  acquisition_strategy: 'Acquisition strategy',
};

export function createPlayback(profile: IdeaProfile): string {
  ensureProfileFields(profile);
  const lines: string[] = [
    'Here is what I understood so far:',
    '',
  ];

  const orderedFields: ProfileFieldName[] = [
    'name',
    'one_liner',
    'problem',
    'solution',
    'target_customer',
    'current_alternative',
    'business_model',
    'pricing_signal',
    'unit_costs',
    'market_size_expectation',
    'competitor_hypotheses',
    'revenue_goal',
    'funding_status',
    'traction_signal',
    'stage',
    'differentiation',
    'acquisition_strategy',
  ];

  let knownCount = 0;
  for (const fieldName of orderedFields) {
    const field = profile.fields[fieldName] as ProfileField<unknown>;
    if (field.status === 'unknown') continue;
    const formatted = formatFieldValue(fieldName, field.value);
    if (!formatted) continue;
    knownCount += 1;
    lines.push(`- ${LABELS[fieldName]}: ${formatted}${field.status === 'uncertain' ? ' (uncertain)' : ''}`);
  }

  if (knownCount === 0) {
    lines.push('- I do not have enough reliable information yet.');
  }

  if (profile.unknowns.length > 0) {
    lines.push('', `Still missing or uncertain: ${profile.unknowns.map((field) => LABELS[field]).join(', ')}.`);
  }

  lines.push('', 'Please confirm this summary or correct any field before it is used for market research, competitor analysis, pricing, or checkout generation.');
  return lines.join('\n');
}

function formatFieldValue(fieldName: ProfileFieldName, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.trim() || null;
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    if (fieldName === 'unit_costs') {
      return (value as UnitCost[]).map((cost) => {
        if (cost.cost_per_unit === null) return cost.driver;
        const currency = cost.currency === 'unknown' ? '' : cost.currency === 'USD' ? '$' : '€';
        return `${cost.driver}: ${currency}${cost.cost_per_unit}${cost.unit ? ` per ${cost.unit}` : ''}`;
      }).join('; ');
    }
    return value.map((item) => String(item)).filter(Boolean).join(', ') || null;
  }
  if (fieldName === 'target_customer' && typeof value === 'object') {
    const customer = value as TargetCustomer;
    const parts = [
      customer.segment ? `segment: ${customer.segment}` : null,
      customer.geography.length > 0 ? `geography: ${customer.geography.join(', ')}` : null,
      customer.description,
    ].filter(Boolean);
    return parts.join(' — ') || null;
  }
  return String(value);
}
