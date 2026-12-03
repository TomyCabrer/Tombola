import type {
  FieldSource,
  FounderAnswer,
  IdeaProfile,
  ProfileFieldName,
  StartupStage,
  TargetCustomer,
  UnitCost,
} from '../contracts/intake.ts';
import {
  cloneProfile,
  createProvenance,
  refreshUnknowns,
  setFieldValue,
  touchProfile,
} from '../contracts/profile.ts';
import { isProfileFieldName } from '../contracts/profile.ts';
import { normalizeWhitespace } from '../contracts/validation.ts';

export interface MergeAnswersResult {
  profile: IdeaProfile;
  warnings: string[];
}

export function incorporateFounderAnswers(
  inputProfile: IdeaProfile,
  answers: FounderAnswer[],
  options: { source?: Extract<FieldSource, 'founder_answer' | 'founder_correction'> } = {},
): MergeAnswersResult {
  const profile = cloneProfile(inputProfile);
  const source = options.source ?? 'founder_answer';
  const warnings: string[] = [];

  answers.forEach((answer, index) => {
    if (!isProfileFieldName(answer.field)) {
      warnings.push(`ignored answer ${index + 1}: unknown field '${answer.field}'`);
      return;
    }
    const text = normalizeWhitespace(answer.answer ?? '');
    if (!text) {
      warnings.push(`ignored answer ${index + 1}: empty answer`);
      return;
    }

    const normalized = normalizeAnswer(answer.field, text, profile);
    const provenance = createProvenance({
      source,
      evidence_ids: [],
      source_ref: answer.question_id ?? `answer-${index + 1}`,
      confidence: normalized.uncertain ? 0.55 : 0.9,
      notes: normalized.notes,
    });

    setFieldValue({
      field: profile.fields[answer.field] as never,
      value: normalized.value,
      provenance,
      uncertain: normalized.uncertain,
      replace: source === 'founder_correction',
    });
  });

  if (answers.length > 0) {
    profile.status = 'interviewing';
    profile.confirmation.confirmed_by_user = false;
    profile.confirmation.confirmed_at = null;
  }
  refreshUnknowns(profile);
  touchProfile(profile);
  return { profile, warnings };
}

interface NormalizedAnswer {
  value: unknown;
  uncertain: boolean;
  notes?: string[];
}

function normalizeAnswer(field: ProfileFieldName, answer: string, profile: IdeaProfile): NormalizedAnswer {
  const explicitlyUnknown = /^(unknown|not sure|unsure|don't know|do not know|none|n\/a|no idea)[.!?]?$/i.test(answer);

  if (field === 'target_customer') {
    return {
      value: normalizeTargetCustomer(answer, profile.fields.target_customer.value),
      uncertain: explicitlyUnknown,
      notes: explicitlyUnknown ? ['founder explicitly said this is uncertain/unknown'] : undefined,
    };
  }

  if (field === 'unit_costs') {
    return {
      value: parseUnitCosts(answer),
      uncertain: explicitlyUnknown || !/(\$|€|\bUSD\b|\bEUR\b|\d)/i.test(answer),
      notes: explicitlyUnknown ? ['founder explicitly said costs are uncertain/unknown'] : ['cost normalization is deterministic; review before financial calculations'],
    };
  }

  if (field === 'competitor_hypotheses') {
    const competitors = explicitlyUnknown ? [] : splitList(answer);
    return {
      value: competitors,
      uncertain: explicitlyUnknown || competitors.length === 0,
      notes: explicitlyUnknown ? ['founder did not know competitor hypotheses'] : undefined,
    };
  }

  if (field === 'stage') {
    const stage = normalizeStage(answer);
    return {
      value: stage,
      uncertain: stage === null || explicitlyUnknown,
      notes: stage === null ? ['stage could not be normalized; ask a follow-up or correct manually'] : undefined,
    };
  }

  return {
    value: answer.slice(0, 1200),
    uncertain: explicitlyUnknown,
    notes: explicitlyUnknown ? ['founder explicitly said this is uncertain/unknown'] : undefined,
  };
}

function normalizeTargetCustomer(answer: string, existing: TargetCustomer): TargetCustomer {
  return {
    segment: inferSegment(answer) ?? existing.segment ?? null,
    geography: mergeUnique(existing.geography ?? [], extractGeography(answer)),
    description: answer.slice(0, 800),
  };
}

function inferSegment(text: string): TargetCustomer['segment'] {
  const lower = text.toLowerCase();
  const matches = new Set<string>();
  if (/developers?|engineers?|technical teams?|api\b/.test(lower)) matches.add('developers');
  if (/small business|smb|startup|founder|merchant|creator|freelancer/.test(lower)) matches.add('smb');
  if (/enterprise|large compan|organization|corporate/.test(lower)) matches.add('enterprise');
  if (/consumer|individual|people|everyone|household/.test(lower)) matches.add('consumer');
  if (matches.size > 1) return 'mixed';
  return ((Array.from(matches)[0] ?? null) as TargetCustomer['segment']);
}

function extractGeography(text: string): string[] {
  const lower = text.toLowerCase();
  const geographies: string[] = [];
  const patterns: [RegExp, string][] = [
    [/\b(global|worldwide|international)\b/, 'global'],
    [/\b(europe|european|eu)\b/, 'Europe'],
    [/\b(us|usa|united states|america)\b/, 'United States'],
    [/\buk|united kingdom|britain\b/, 'United Kingdom'],
    [/\bgermany\b/, 'Germany'],
    [/\bfrance\b/, 'France'],
    [/\bspain\b/, 'Spain'],
    [/\bportugal\b/, 'Portugal'],
    [/\bnetherlands\b/, 'Netherlands'],
    [/\bnordics?\b/, 'Nordics'],
    [/\basia\b/, 'Asia'],
    [/\bafrica\b/, 'Africa'],
    [/\blatin america\b/, 'Latin America'],
    [/\bnorth america\b/, 'North America'],
  ];
  for (const [pattern, label] of patterns) {
    if (pattern.test(lower)) geographies.push(label);
  }
  return geographies;
}

function mergeUnique(left: string[], right: string[]): string[] {
  return Array.from(new Set([...left, ...right])).slice(0, 12);
}

function parseUnitCosts(answer: string): UnitCost[] {
  const amountMatch = answer.match(/(\$|€|\bUSD\b|\bEUR\b)?\s*(\d+(?:[.,]\d+)?)\s*(?:per|\/)\s*([A-Za-z][A-Za-z0-9 _-]{1,40})/i);
  if (!amountMatch) {
    return [{
      driver: answer.slice(0, 160),
      cost_per_unit: null,
      unit: null,
      currency: 'unknown',
      notes: 'unparsed founder answer; numeric cost/unit not detected',
    }];
  }

  const currencyToken = amountMatch[1]?.toUpperCase() ?? 'unknown';
  const currency = currencyToken === '$' || currencyToken === 'USD'
    ? 'USD'
    : currencyToken === '€' || currencyToken === 'EUR'
      ? 'EUR'
      : 'unknown';
  const unit = normalizeWhitespace(amountMatch[3]).replace(/[.!?]$/, '');
  return [{
    driver: inferCostDriver(answer, unit),
    cost_per_unit: Number(amountMatch[2].replace(',', '.')),
    unit,
    currency,
    notes: 'deterministically parsed from founder answer',
  }];
}

function inferCostDriver(answer: string, unit: string): string {
  const lower = answer.toLowerCase();
  if (/inference|llm|ai|model|token/.test(lower)) return 'inference';
  if (/hosting|server|compute/.test(lower)) return 'hosting';
  if (/api\b/.test(lower)) return 'api';
  return unit || 'unknown';
}

function splitList(answer: string): string[] {
  return answer
    .split(/,|;|\n|\band\b/i)
    .map((item) => normalizeWhitespace(item))
    .filter((item) => item && !/^(none|unknown|not sure|n\/a)$/i.test(item))
    .slice(0, 20);
}

function normalizeStage(answer: string): StartupStage {
  const lower = answer.toLowerCase();
  if (/revenue|paying customer|sales|mrr|arr/.test(lower)) return 'live_revenue';
  if (/live with users|launched|active users|beta users|users already/.test(lower)) return 'live_users';
  if (/prototype|mvp|demo|pilot|proof of concept|poc/.test(lower)) return 'prototype';
  if (/idea|concept|thinking|brainstorm/.test(lower)) return 'idea';
  return null;
}
