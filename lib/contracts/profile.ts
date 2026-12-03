import { randomUUID } from 'node:crypto';
import type {
  FieldProvenance,
  FieldSource,
  IdeaProfile,
  IdeaProfileFields,
  ProfileField,
  ProfileFieldName,
  TargetCustomer,
} from './intake.ts';
import { PROFILE_FIELD_NAMES } from './intake.ts';

export function nowIso(): string {
  return new Date().toISOString();
}

export function emptyField<T>(defaultValue: T): ProfileField<T> {
  return {
    value: defaultValue,
    status: 'unknown',
    provenance: [],
  };
}

export function emptyTargetCustomer(): TargetCustomer {
  return {
    segment: null,
    geography: [],
    description: null,
  };
}

export function createProvenance(input: {
  source: FieldSource;
  evidence_ids?: string[];
  source_ref?: string;
  confidence?: number;
  notes?: string[];
}): FieldProvenance {
  return {
    source: input.source,
    evidence_ids: input.evidence_ids ?? [],
    source_ref: input.source_ref,
    confidence: clampConfidence(input.confidence ?? 0.5),
    extracted_at: nowIso(),
    notes: input.notes,
  };
}

export function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

export function createEmptyProfile(websiteUrl: string | null = null): IdeaProfile {
  const timestamp = nowIso();
  const fields: IdeaProfileFields = {
    name: emptyField<string | null>(null),
    one_liner: emptyField<string | null>(null),
    problem: emptyField<string | null>(null),
    solution: emptyField<string | null>(null),
    target_customer: emptyField<TargetCustomer>(emptyTargetCustomer()),
    current_alternative: emptyField<string | null>(null),
    business_model: emptyField<string | null>(null),
    pricing_signal: emptyField<string | null>(null),
    unit_costs: emptyField([]),
    market_size_expectation: emptyField<string | null>(null),
    competitor_hypotheses: emptyField([]),
    revenue_goal: emptyField<string | null>(null),
    funding_status: emptyField<string | null>(null),
    traction_signal: emptyField<string | null>(null),
    stage: emptyField(null),
    differentiation: emptyField<string | null>(null),
    acquisition_strategy: emptyField<string | null>(null),
  };

  const profile: IdeaProfile = {
    schema_version: 'idea-profile/v1',
    id: `idea_${randomUUID()}`,
    status: 'draft',
    website_url: websiteUrl,
    fields,
    unknowns: [],
    confirmation: {
      confirmed_by_user: false,
      confirmed_at: null,
      playback: null,
      corrections: [],
    },
    created_at: timestamp,
    updated_at: timestamp,
  };
  refreshUnknowns(profile);
  return profile;
}


function emptyValueForField(fieldName: ProfileFieldName): unknown {
  if (fieldName === 'target_customer') return emptyTargetCustomer();
  if (fieldName === 'unit_costs' || fieldName === 'competitor_hypotheses') return [];
  return null;
}

export function ensureProfileFields(profile: IdeaProfile): void {
  for (const fieldName of PROFILE_FIELD_NAMES) {
    if (!profile.fields[fieldName]) {
      (profile.fields as unknown as Record<ProfileFieldName, ProfileField<unknown>>)[fieldName] = emptyField(emptyValueForField(fieldName));
    }
  }
}

export function cloneProfile(profile: IdeaProfile): IdeaProfile {
  return structuredClone(profile);
}

export function touchProfile(profile: IdeaProfile): void {
  profile.updated_at = nowIso();
}

export function isEffectivelyEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if ('segment' in record && 'geography' in record && 'description' in record) {
      return !record.segment &&
        Array.isArray(record.geography) &&
        record.geography.length === 0 &&
        (!record.description || String(record.description).trim().length === 0);
    }
    return Object.keys(record).length === 0;
  }
  return false;
}

export function refreshUnknowns(profile: IdeaProfile): void {
  ensureProfileFields(profile);
  const unknowns: ProfileFieldName[] = [];
  for (const fieldName of PROFILE_FIELD_NAMES) {
    const field = profile.fields[fieldName] as ProfileField<unknown> | undefined;
    if (!field || field.status !== 'known' || isEffectivelyEmpty(field.value)) {
      unknowns.push(fieldName);
    }
  }
  profile.unknowns = unknowns;
}

export function setFieldValue<T>(input: {
  field: ProfileField<T>;
  value: T;
  provenance: FieldProvenance;
  uncertain?: boolean;
  replace?: boolean;
}): void {
  const valueChanged = Boolean(input.replace) || !valuesEqual(input.field.value, input.value);
  input.field.value = input.value;
  input.field.status = input.uncertain ? 'uncertain' : 'known';
  input.field.provenance = valueChanged
    ? [input.provenance]
    : [...input.field.provenance, input.provenance].slice(-8);
}

export function valuesEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function isProfileFieldName(value: string): value is ProfileFieldName {
  return (PROFILE_FIELD_NAMES as string[]).includes(value);
}
