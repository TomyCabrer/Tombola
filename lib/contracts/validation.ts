import type {
  CustomerSegment,
  ExtractedFieldCandidate,
  LLMExtractionPayload,
  ProfileFieldName,
  StartupStage,
  UnitCost,
} from './intake.ts';
import { PROFILE_FIELD_NAMES } from './intake.ts';

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  value?: LLMExtractionPayload;
}

const FIELD_SET = new Set<string>(PROFILE_FIELD_NAMES);
const SEGMENTS = new Set(['consumer', 'smb', 'enterprise', 'developers', 'mixed']);
const STAGES = new Set(['idea', 'prototype', 'live_users', 'live_revenue']);
const STRING_FIELDS = new Set<ProfileFieldName>([
  'name',
  'one_liner',
  'problem',
  'solution',
  'current_alternative',
  'business_model',
  'pricing_signal',
  'market_size_expectation',
  'revenue_goal',
  'funding_status',
  'traction_signal',
  'differentiation',
  'acquisition_strategy',
]);

export function stripReasoningSections(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\[THINK\][\s\S]*?\[\/THINK\]/gi, '')
    .trim();
}

export function extractJsonObject(text: string): unknown | null {
  const cleaned = stripReasoningSections(text)
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first === -1 || last === -1 || last <= first) return null;

  const candidate = cleaned.slice(first, last + 1);
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

export function validateExtractionPayload(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: ['payload must be a JSON object'] };
  }

  const topLevelKeys = Object.keys(input);
  for (const key of topLevelKeys) {
    if (!['fields', 'warnings'].includes(key)) {
      errors.push(`unexpected top-level key '${key}'`);
    }
  }

  if (!isPlainObject(input.fields)) {
    errors.push('payload.fields must be an object');
    return { ok: false, errors };
  }

  const sanitizedFields: Partial<Record<ProfileFieldName, ExtractedFieldCandidate>> = {};
  for (const [fieldName, rawCandidate] of Object.entries(input.fields)) {
    if (!FIELD_SET.has(fieldName)) {
      errors.push(`unknown field '${fieldName}'`);
      continue;
    }
    const typedField = fieldName as ProfileFieldName;
    if (!isPlainObject(rawCandidate)) {
      errors.push(`field '${fieldName}' must be an object`);
      continue;
    }

    const candidateErrors: string[] = [];
    if (!('value' in rawCandidate)) {
      candidateErrors.push('missing value');
    }
    if (typeof rawCandidate.confidence !== 'number' || !Number.isFinite(rawCandidate.confidence)) {
      candidateErrors.push('confidence must be a finite number');
    }
    if (!Array.isArray(rawCandidate.evidence_ids) || rawCandidate.evidence_ids.some((id) => typeof id !== 'string')) {
      candidateErrors.push('evidence_ids must be an array of strings');
    }
    if ('rationale' in rawCandidate && rawCandidate.rationale !== undefined && typeof rawCandidate.rationale !== 'string') {
      candidateErrors.push('rationale must be a string when present');
    }

    const valueError = validateFieldValue(typedField, rawCandidate.value);
    if (valueError) candidateErrors.push(valueError);

    if (candidateErrors.length > 0) {
      errors.push(`field '${fieldName}': ${candidateErrors.join('; ')}`);
      continue;
    }

    sanitizedFields[typedField] = {
      value: sanitizeFieldValue(typedField, rawCandidate.value),
      confidence: Math.max(0, Math.min(1, rawCandidate.confidence as number)),
      evidence_ids: (rawCandidate.evidence_ids as string[]).slice(0, 12),
      rationale: typeof rawCandidate.rationale === 'string' ? rawCandidate.rationale.slice(0, 500) : undefined,
    };
  }

  let warnings: string[] | undefined;
  if ('warnings' in input) {
    if (!Array.isArray(input.warnings) || input.warnings.some((warning) => typeof warning !== 'string')) {
      errors.push('warnings must be an array of strings when present');
    } else {
      warnings = input.warnings.slice(0, 20);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    value: {
      fields: sanitizedFields,
      warnings,
    },
  };
}

function validateFieldValue(field: ProfileFieldName, value: unknown): string | null {
  if (value === null) return null;

  if (STRING_FIELDS.has(field)) {
    return typeof value === 'string' ? null : 'value must be a string or null';
  }

  if (field === 'stage') {
    return typeof value === 'string' && STAGES.has(value)
      ? null
      : `value must be one of ${Array.from(STAGES).join(', ')} or null`;
  }

  if (field === 'competitor_hypotheses') {
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
      ? null
      : 'value must be an array of strings or null';
  }

  if (field === 'target_customer') {
    if (!isPlainObject(value)) return 'value must be an object or null';
    if (value.segment !== null && value.segment !== undefined && (typeof value.segment !== 'string' || !SEGMENTS.has(value.segment))) {
      return 'target_customer.segment must be consumer, smb, enterprise, developers, mixed, or null';
    }
    if (!Array.isArray(value.geography) || value.geography.some((item) => typeof item !== 'string')) {
      return 'target_customer.geography must be an array of strings';
    }
    if (value.description !== null && value.description !== undefined && typeof value.description !== 'string') {
      return 'target_customer.description must be a string or null';
    }
    return null;
  }

  if (field === 'unit_costs') {
    if (!Array.isArray(value)) return 'value must be an array or null';
    for (const [index, item] of value.entries()) {
      if (!isPlainObject(item)) return `unit_costs[${index}] must be an object`;
      if (typeof item.driver !== 'string') return `unit_costs[${index}].driver must be a string`;
      if (item.cost_per_unit !== null && item.cost_per_unit !== undefined && typeof item.cost_per_unit !== 'number') {
        return `unit_costs[${index}].cost_per_unit must be a number or null`;
      }
      if (item.unit !== null && item.unit !== undefined && typeof item.unit !== 'string') {
        return `unit_costs[${index}].unit must be a string or null`;
      }
      if (!['USD', 'EUR', 'unknown', undefined].includes(item.currency as string | undefined)) {
        return `unit_costs[${index}].currency must be USD, EUR, or unknown`;
      }
    }
    return null;
  }

  return null;
}

function sanitizeFieldValue(field: ProfileFieldName, value: unknown): unknown {
  if (value === null) return null;
  if (STRING_FIELDS.has(field) && typeof value === 'string') return normalizeWhitespace(value).slice(0, 1200);
  if (field === 'stage' && typeof value === 'string') return value as StartupStage;
  if (field === 'competitor_hypotheses' && Array.isArray(value)) {
    return value.map((item) => normalizeWhitespace(item).slice(0, 240)).filter(Boolean).slice(0, 20);
  }
  if (field === 'target_customer' && isPlainObject(value)) {
    return {
      segment: typeof value.segment === 'string' ? value.segment as CustomerSegment : null,
      geography: Array.isArray(value.geography)
        ? value.geography.map((item) => normalizeWhitespace(String(item)).slice(0, 120)).filter(Boolean).slice(0, 12)
        : [],
      description: typeof value.description === 'string' ? normalizeWhitespace(value.description).slice(0, 800) : null,
    };
  }
  if (field === 'unit_costs' && Array.isArray(value)) {
    return value.slice(0, 20).map((item): UnitCost => {
      const record = item as Record<string, unknown>;
      return {
        driver: normalizeWhitespace(String(record.driver ?? 'unknown')).slice(0, 160) || 'unknown',
        cost_per_unit: typeof record.cost_per_unit === 'number' ? record.cost_per_unit : null,
        unit: typeof record.unit === 'string' ? normalizeWhitespace(record.unit).slice(0, 120) : null,
        currency: record.currency === 'USD' || record.currency === 'EUR' ? record.currency : 'unknown',
        notes: typeof record.notes === 'string' ? normalizeWhitespace(record.notes).slice(0, 400) : undefined,
      };
    });
  }
  return value;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
