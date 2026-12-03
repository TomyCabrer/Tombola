import type {
  EvidenceBundle,
  IdeaProfile,
  LLMExtractionPayload,
  LLMProviderMode,
  LLMRunMetadata,
  ProfileFieldName,
} from '../contracts/intake.ts';
import { refreshUnknowns, touchProfile } from '../contracts/profile.ts';
import { extractJsonObject, validateExtractionPayload } from '../contracts/validation.ts';
import { deterministicExtractProfile } from '../intake/deterministic-extract.ts';
import { applyExtractionPayloadToProfile } from '../intake/merge-extraction.ts';
import type { LLMMessage, LLMProvider } from './provider.ts';

export interface ProfileExtractionResult {
  profile: IdeaProfile;
  llm: LLMRunMetadata;
  warnings: string[];
}

const MAX_PROMPT_EVIDENCE_CHARS = 14_000;

export async function extractProfileUsingProvider(
  bundle: EvidenceBundle,
  provider: LLMProvider,
): Promise<ProfileExtractionResult> {
  const deterministic = deterministicExtractProfile(bundle);
  const profile = deterministic.profile;
  const warnings = [...deterministic.warnings, ...bundle.warnings];
  const mode: LLMProviderMode = provider.mode;

  if (mode === 'disabled') {
    refreshUnknowns(profile);
    return {
      profile,
      warnings: [...warnings, 'LLM extraction disabled; deterministic partial extraction returned'],
      llm: {
        mode,
        status: 'disabled',
        warnings: ['LLM extraction disabled'],
      },
    };
  }

  const messages = buildExtractionMessages(bundle);
  let rawText: string;
  let model: string | undefined;
  try {
    const completion = await provider.complete({
      messages,
      temperature: 0,
      maxTokens: 1800,
      json: true,
      evidence: bundle,
    });
    rawText = completion.text;
    model = completion.model;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    refreshUnknowns(profile);
    touchProfile(profile);
    return {
      profile,
      warnings: [...warnings, `LLM extraction unavailable; deterministic partial extraction returned. ${message}`],
      llm: {
        mode,
        status: 'unavailable',
        model,
        warnings: [message],
      },
    };
  }

  let validation = parseAndValidate(rawText);
  let firstValidationErrors: string[] = [];
  if (!validation.ok) {
    const firstErrors = validation.errors;
    firstValidationErrors = firstErrors;
    try {
      const retry = await provider.complete({
        messages: buildCorrectionMessages(messages, rawText, firstErrors),
        temperature: 0,
        maxTokens: 1800,
        json: true,
        evidence: bundle,
      });
      rawText = retry.text;
      model = retry.model ?? model;
      validation = parseAndValidate(rawText);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      validation = {
        ok: false,
        errors: [...firstErrors, `correction retry failed: ${message}`],
      };
    }
  }

  if (!validation.ok || !validation.value) {
    const initial = firstValidationErrors.length > 0 ? ` Initial errors: ${firstValidationErrors.join('; ')}.` : '';
    const message = `LLM output failed validation after one correction retry.${initial} Final errors: ${validation.errors.join('; ')}`;
    refreshUnknowns(profile);
    touchProfile(profile);
    return {
      profile,
      warnings: [...warnings, `${message}; deterministic partial extraction returned`],
      llm: {
        mode,
        status: 'invalid_output',
        model,
        warnings: [message],
      },
    };
  }

  const disciplined = enforceEvidenceDiscipline(validation.value, bundle);
  warnings.push(...disciplined.warnings);
  if (Array.isArray(disciplined.payload.warnings)) {
    warnings.push(...disciplined.payload.warnings.map((warning) => `LLM warning: ${warning}`));
  }

  const applied = applyExtractionPayloadToProfile(profile, disciplined.payload, {
    source: 'website_evidence',
    evidenceBundle: bundle,
    minimumConfidenceToReplace: 0.72,
  });
  warnings.push(...applied.warnings);

  if (applied.applied_fields.length === 0) {
    warnings.push('LLM extraction was valid but did not apply any fields; deterministic partial extraction retained');
  }

  profile.status = 'interviewing';
  refreshUnknowns(profile);
  touchProfile(profile);
  return {
    profile,
    warnings,
    llm: {
      mode,
      status: applied.applied_fields.length > 0 ? 'used' : 'fallback',
      model,
      warnings: [],
    },
  };
}

export function buildExtractionMessages(bundle: EvidenceBundle): LLMMessage[] {
  return [
    {
      role: 'system',
      content: [
        'You are a structured extraction component inside a deterministic startup-intake pipeline.',
        'You are not a chatbot and you must not answer conversationally.',
        'Use only the supplied evidence items. Do not use outside knowledge.',
        'Return valid JSON only. No markdown, no commentary, no reasoning trace.',
        'Use null for any field not explicitly supported by evidence.',
        'Every non-null field must cite at least one supporting evidence ID.',
        'Do not infer market size, revenue, pricing, traction, funding, or customer numbers unless explicitly stated in evidence.',
        'Explicit founder access to a customer community, association, partnership, audience, or channel is acquisition_strategy evidence.',
        'If evidence is ambiguous, use null or lower confidence rather than guessing.',
        'Keep every rationale under 18 words.',
      ].join(' '),
    },
    {
      role: 'user',
      content: [
        `Extract a partial startup IdeaProfile from the following website evidence for ${bundle.root_url}.`,
        '',
        'Return exactly this JSON shape:',
        '{',
        '  "fields": {',
        '    "name": {"value": string|null, "confidence": 0.0, "evidence_ids": ["e001"], "rationale": "short"},',
        '    "one_liner": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "problem": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "solution": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "target_customer": {"value": {"segment":"consumer|smb|enterprise|developers|mixed|null","geography":[],"description":string|null}|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "current_alternative": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "business_model": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "pricing_signal": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "unit_costs": {"value": [{"driver":"string","cost_per_unit":number|null,"unit":"string|null","currency":"USD|EUR|unknown","notes":"optional"}]|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "market_size_expectation": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "competitor_hypotheses": {"value": ["string"]|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "revenue_goal": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "funding_status": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "traction_signal": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "stage": {"value": "idea|prototype|live_users|live_revenue|null", "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "differentiation": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"},',
        '    "acquisition_strategy": {"value": string|null, "confidence": 0.0, "evidence_ids": [], "rationale": "short"}',
        '  },',
        '  "warnings": ["optional extraction warnings"]',
        '}',
        '',
        'The empty evidence_ids arrays in the schema examples are placeholders; every non-null value needs at least one valid cited evidence ID.',
        '',
        'Evidence items:',
        formatEvidenceForPrompt(bundle),
      ].join('\n'),
    },
  ];
}

export function formatEvidenceForPrompt(bundle: EvidenceBundle): string {
  const lines: string[] = [];
  let chars = 0;
  for (const item of bundle.items) {
    const line = `[${item.id}] ${item.kind} ${item.label} @ ${item.page_url}: ${item.snippet.replace(/\s+/g, ' ').trim()}`;
    if (chars + line.length > MAX_PROMPT_EVIDENCE_CHARS) {
      lines.push('[budget] additional evidence omitted due to deterministic prompt budget');
      break;
    }
    chars += line.length;
    lines.push(line);
  }
  return lines.join('\n') || '[no evidence available]';
}

function buildCorrectionMessages(originalMessages: LLMMessage[], invalidOutput: string, errors: string[]): LLMMessage[] {
  return [
    ...originalMessages,
    {
      role: 'assistant',
      content: invalidOutput.slice(0, 4_000),
    },
    {
      role: 'user',
      content: [
        'The previous output failed validation. Return a corrected valid JSON object only.',
        'Validation errors:',
        ...errors.slice(0, 12).map((error) => `- ${error}`),
        'Remember: use only supplied evidence, null for unsupported fields, and evidence IDs for every non-null field.',
      ].join('\n'),
    },
  ];
}

function parseAndValidate(rawText: string): ReturnType<typeof validateExtractionPayload> {
  const parsed = extractJsonObject(rawText);
  if (parsed === null) {
    return { ok: false, errors: ['output did not contain a parseable JSON object'] };
  }
  return validateExtractionPayload(parsed);
}

function enforceEvidenceDiscipline(payload: LLMExtractionPayload, bundle: EvidenceBundle): {
  payload: LLMExtractionPayload;
  warnings: string[];
} {
  const validIds = new Set(bundle.items.map((item) => item.id));
  const evidenceById = new Map(bundle.items.map((item) => [item.id, item]));
  const cloned = structuredClone(payload) as LLMExtractionPayload;
  const warnings: string[] = [];

  for (const [fieldName, candidate] of Object.entries(cloned.fields) as [ProfileFieldName, { value: unknown; evidence_ids: string[] }][]) {
    if (!candidate || candidate.value === null || candidate.value === undefined) continue;
    const before = candidate.evidence_ids.length;
    candidate.evidence_ids = candidate.evidence_ids.filter((id) => validIds.has(id));
    if (before > 0 && candidate.evidence_ids.length === 0) {
      warnings.push(`field '${fieldName}' removed because all cited evidence IDs were invalid`);
      delete cloned.fields[fieldName];
      continue;
    }
    if (candidate.evidence_ids.length === 0) {
      warnings.push(`field '${fieldName}' removed because it had no supporting evidence IDs`);
      delete cloned.fields[fieldName];
      continue;
    }

    const citedEvidence = candidate.evidence_ids
      .map((id) => evidenceById.get(id)?.snippet ?? '')
      .join('\n');
    const supportProblem = sensitiveSupportProblem(fieldName, candidate.value, citedEvidence);
    if (supportProblem) {
      warnings.push(`field '${fieldName}' removed because cited evidence did not directly support it: ${supportProblem}`);
      delete cloned.fields[fieldName];
    }
  }

  return { payload: cloned, warnings };
}

function sensitiveSupportProblem(fieldName: ProfileFieldName, value: unknown, evidenceText: string): string | null {
  const evidence = evidenceText.toLowerCase();
  const valueText = typeof value === 'string' ? value.toLowerCase() : JSON.stringify(value).toLowerCase();

  if (fieldName === 'pricing_signal') {
    return /pricing|price|\$\d|€\d|\d%|per month|per year|transaction|billing/.test(evidence)
      ? null
      : 'pricing fields require explicit price, fee, billing, or transaction evidence';
  }

  if (fieldName === 'funding_status') {
    return /raised|funding|investment|investor|seed round|series\s+[a-z]|grant|bootstrapped/.test(evidence)
      ? null
      : 'funding fields require explicit funding or investment evidence';
  }

  if (fieldName === 'traction_signal') {
    return /trusted by\s+\d[\d,.+]*\s+(customers|users|companies|businesses|startups)|used by\s+\d[\d,.+]*\s+(customers|users|companies|businesses|startups)|powering\s+\d|serving\s+\d|over\s+\d[\d,.+]*\s+(paying\s+)?(customers|users|companies|businesses)|\d[\d,.+]*\s+(paying customers|active users|companies use|businesses use|customers use|users use)/.test(evidence)
      ? null
      : 'traction fields require explicit usage/customer/traction evidence, not coverage or marketing claims';
  }

  if (fieldName === 'market_size_expectation') {
    return /market size|tam|sam|som|\$\d+(?:\.\d+)?\s*(billion|million)|€\d+(?:\.\d+)?\s*(billion|million)|market of|(?:tens|hundreds|thousands|millions)\s+of\s+/.test(evidence)
      ? null
      : 'market size fields require explicit market-size evidence';
  }

  if (fieldName === 'competitor_hypotheses' && Array.isArray(value)) {
    const missing = value.filter((competitor) => !evidence.includes(String(competitor).toLowerCase()));
    return missing.length === 0 ? null : `competitor names not present in cited evidence: ${missing.join(', ')}`;
  }

  if (fieldName === 'stage' && typeof value === 'string') {
    if (value === 'live_revenue') {
      return /paying customers|live revenue|generating revenue|\bmrr\b|\barr\b|revenue from customers/.test(evidence)
        ? null
        : 'live_revenue requires explicit paying-customer or revenue evidence';
    }
    if (value === 'live_users') {
      return /live users|active users|launched|in production|beta users|customers use|users use/.test(evidence)
        ? null
        : 'live_users requires explicit live-user evidence';
    }
    if (value === 'prototype') {
      return /prototype|mvp|pilot|proof of concept|\bbeta\b/.test(evidence)
        ? null
        : 'prototype requires explicit prototype/MVP/beta evidence';
    }
    if (value === 'idea') {
      return /\bidea\b|concept|brainstorm/.test(evidence)
        ? null
        : 'idea stage requires explicit idea/concept evidence';
    }
  }

  if ((fieldName === 'problem' || fieldName === 'solution' || fieldName === 'target_customer' || fieldName === 'differentiation') && valueText.length > 0) {
    return evidence.trim().length > 0 ? null : 'field requires non-empty cited evidence';
  }

  return null;
}
