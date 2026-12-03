import type { GapAnalysis, GapField, IdeaProfile, ProfileFieldName } from '../contracts/intake.ts';
import { ensureProfileFields } from '../contracts/profile.ts';

interface FieldRule {
  priority: number;
  required: boolean;
  reason: string;
}

const FIELD_RULES: Record<ProfileFieldName, FieldRule> = {
  problem: { priority: 100, required: true, reason: 'Required to understand the pain and formulate research queries.' },
  solution: { priority: 97, required: true, reason: 'Required to understand what is being built and compare alternatives.' },
  target_customer: { priority: 95, required: true, reason: 'Required for competitor search, market sizing, and pricing analysis.' },
  current_alternative: { priority: 91, required: true, reason: 'Required to understand customer switching cost and willingness to pay.' },
  business_model: { priority: 89, required: true, reason: 'Required before pricing analysis or Creem object generation.' },
  stage: { priority: 86, required: true, reason: 'Required to calibrate research, pricing, and launch recommendations.' },
  unit_costs: { priority: 82, required: true, reason: 'Required to calculate pricing floor and expected gross margin.' },
  market_size_expectation: { priority: 78, required: true, reason: 'Required to compare founder expectations with researched market evidence.' },
  competitor_hypotheses: { priority: 76, required: true, reason: 'Required as seed hypotheses for competitor search.' },
  revenue_goal: { priority: 72, required: true, reason: 'Required to align pricing and launch strategy with founder goals.' },
  funding_status: { priority: 62, required: false, reason: 'Useful context for runway and launch urgency.' },
  pricing_signal: { priority: 58, required: false, reason: 'Useful explicit pricing evidence when available.' },
  traction_signal: { priority: 56, required: false, reason: 'Useful explicit traction evidence when available.' },
  differentiation: { priority: 52, required: false, reason: 'Useful for positioning and competitor comparison.' },
  acquisition_strategy: { priority: 68, required: true, reason: 'Important for judging whether the founder can reach the first customers.' },
  one_liner: { priority: 45, required: false, reason: 'Useful concise product summary.' },
  name: { priority: 35, required: false, reason: 'Useful label for reports and downstream objects.' },
};

export function analyzeGaps(profile: IdeaProfile): GapAnalysis {
  ensureProfileFields(profile);
  const missingRequired: GapField[] = [];
  const uncertainRequired: GapField[] = [];
  const optionalGaps: GapField[] = [];
  let totalRequiredWeight = 0;
  let satisfiedRequiredWeight = 0;

  for (const [field, rule] of Object.entries(FIELD_RULES) as [ProfileFieldName, FieldRule][]) {
    const value = profile.fields[field];
    const gap: GapField = {
      field,
      priority: rule.priority,
      reason: rule.reason,
      required: rule.required,
    };

    if (rule.required) {
      totalRequiredWeight += rule.priority;
    }

    if (value.status === 'unknown') {
      if (rule.required) missingRequired.push(gap);
      else optionalGaps.push(gap);
      continue;
    }

    if (value.status === 'uncertain') {
      if (rule.required) uncertainRequired.push(gap);
      else optionalGaps.push({ ...gap, reason: `${rule.reason} Current value is uncertain.` });
      if (rule.required) satisfiedRequiredWeight += rule.priority * 0.55;
      continue;
    }

    if (rule.required) satisfiedRequiredWeight += rule.priority;
  }

  const byPriority = (a: GapField, b: GapField) => b.priority - a.priority;
  missingRequired.sort(byPriority);
  uncertainRequired.sort(byPriority);
  optionalGaps.sort(byPriority);

  return {
    missing_required: missingRequired,
    uncertain_required: uncertainRequired,
    optional_gaps: optionalGaps,
    ready_for_playback: missingRequired.length === 0,
    completion_ratio: totalRequiredWeight === 0 ? 1 : satisfiedRequiredWeight / totalRequiredWeight,
  };
}

export function fieldRule(field: ProfileFieldName): FieldRule {
  return FIELD_RULES[field];
}
