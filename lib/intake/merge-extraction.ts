import type {
  EvidenceBundle,
  ExtractedFieldCandidate,
  FieldSource,
  IdeaProfile,
  LLMExtractionPayload,
  ProfileField,
  ProfileFieldName,
  TargetCustomer,
  UnitCost,
} from '../contracts/intake.ts';
import { createProvenance, refreshUnknowns, setFieldValue, touchProfile } from '../contracts/profile.ts';
import { normalizeWhitespace } from '../contracts/validation.ts';

export interface ApplyExtractionOptions {
  source: FieldSource;
  evidenceBundle?: EvidenceBundle;
  minimumConfidenceToReplace?: number;
}

export interface ApplyExtractionResult {
  applied_fields: ProfileFieldName[];
  warnings: string[];
}

export function applyExtractionPayloadToProfile(
  profile: IdeaProfile,
  payload: LLMExtractionPayload,
  options: ApplyExtractionOptions,
): ApplyExtractionResult {
  const warnings: string[] = [];
  const applied: ProfileFieldName[] = [];
  const validEvidenceIds = new Set(options.evidenceBundle?.items.map((item) => item.id) ?? []);

  for (const [fieldName, candidate] of Object.entries(payload.fields) as [ProfileFieldName, ExtractedFieldCandidate][]) {
    if (!candidate || candidate.value === null || candidate.value === undefined) continue;
    const normalizedValue = normalizeCandidateValue(fieldName, candidate.value);
    if (normalizedValue === null || normalizedValue === undefined) continue;

    const unknownEvidenceIds = candidate.evidence_ids.filter((id) => validEvidenceIds.size > 0 && !validEvidenceIds.has(id));
    if (unknownEvidenceIds.length > 0) {
      warnings.push(`field '${fieldName}' referenced unknown evidence IDs: ${unknownEvidenceIds.join(', ')}`);
    }
    const evidenceIds = candidate.evidence_ids.filter((id) => validEvidenceIds.size === 0 || validEvidenceIds.has(id));
    const existing = profile.fields[fieldName] as ProfileField<unknown>;
    const existingConfidence = Math.max(0, ...existing.provenance.map((entry) => entry.confidence));
    const replacementThreshold = Math.max(options.minimumConfidenceToReplace ?? 0.72, existingConfidence + 0.05);
    const shouldApply = existing.status === 'unknown' ||
      (existing.status === 'uncertain' && candidate.confidence >= Math.max(0.55, existingConfidence)) ||
      (existing.status === 'known' && candidate.confidence >= replacementThreshold);

    if (!shouldApply) continue;

    const provenance = createProvenance({
      source: options.source,
      evidence_ids: evidenceIds,
      confidence: candidate.confidence,
      notes: candidate.rationale ? [candidate.rationale] : undefined,
    });

    setFieldValue({
      field: existing,
      value: normalizedValue,
      provenance,
      uncertain: candidate.confidence < 0.65,
      replace: false,
    });
    applied.push(fieldName);
  }

  refreshUnknowns(profile);
  touchProfile(profile);
  return {
    applied_fields: applied,
    warnings,
  };
}

export function normalizeCandidateValue(fieldName: ProfileFieldName, value: unknown): unknown {
  if (value === null) return null;

  if (fieldName === 'target_customer') {
    if (typeof value !== 'object' || Array.isArray(value)) return null;
    const input = value as Partial<TargetCustomer>;
    const hasContent = input.segment || (input.geography ?? []).length > 0 || input.description;
    if (!hasContent) return null;
    return {
      segment: input.segment ?? null,
      geography: Array.isArray(input.geography) ? input.geography.filter(Boolean).slice(0, 12) : [],
      description: typeof input.description === 'string' ? normalizeWhitespace(input.description).slice(0, 800) : null,
    } satisfies TargetCustomer;
  }

  if (fieldName === 'unit_costs') {
    if (!Array.isArray(value)) return null;
    return value
      .filter((item) => item && typeof item === 'object' && typeof (item as UnitCost).driver === 'string')
      .slice(0, 20) as UnitCost[];
  }

  if (fieldName === 'competitor_hypotheses') {
    if (!Array.isArray(value)) return null;
    return value.map((item) => normalizeWhitespace(String(item))).filter(Boolean).slice(0, 20);
  }

  if (typeof value === 'string') {
    const normalized = normalizeWhitespace(value);
    return normalized ? normalized.slice(0, 1200) : null;
  }

  return value;
}
