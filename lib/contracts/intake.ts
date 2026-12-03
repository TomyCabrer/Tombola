export type ISODateTime = string;

export type EvidenceKind = 'metadata' | 'heading' | 'text' | 'link';

export interface EvidenceItem {
  id: string;
  page_url: string;
  kind: EvidenceKind;
  label: string;
  snippet: string;
  captured_at: ISODateTime;
}

export interface PageLink {
  text: string;
  href: string;
  same_origin: boolean;
}

export interface FetchedPage {
  requested_url: string;
  final_url: string;
  status: number;
  content_type: string;
  title: string | null;
  meta: Record<string, string>;
  headings: {
    h1: string[];
    h2: string[];
    h3: string[];
  };
  links: PageLink[];
  text_excerpt: string;
  text_length: number;
  fetched_at: ISODateTime;
  error?: string;
}

export interface EvidenceBundle {
  schema_version: 'evidence-bundle/v1';
  id: string;
  root_url: string;
  fetched_at: ISODateTime;
  pages: FetchedPage[];
  items: EvidenceItem[];
  warnings: string[];
  stats: {
    pages_attempted: number;
    pages_fetched: number;
    bytes_read: number;
    links_seen: number;
    evidence_items: number;
  };
}

export type FieldStatus = 'known' | 'unknown' | 'uncertain';

export type FieldSource =
  | 'website_evidence'
  | 'deterministic_fallback'
  | 'founder_answer'
  | 'founder_correction';

export interface FieldProvenance {
  source: FieldSource;
  evidence_ids: string[];
  source_ref?: string;
  confidence: number;
  extracted_at: ISODateTime;
  notes?: string[];
}

export interface ProfileField<T> {
  value: T;
  status: FieldStatus;
  provenance: FieldProvenance[];
}

export type CustomerSegment = 'consumer' | 'smb' | 'enterprise' | 'developers' | 'mixed' | null;

export interface TargetCustomer {
  segment: CustomerSegment;
  geography: string[];
  description: string | null;
}

export type CurrencyCode = 'USD' | 'EUR' | 'unknown';

export interface UnitCost {
  driver: string;
  cost_per_unit: number | null;
  unit: string | null;
  currency: CurrencyCode;
  notes?: string;
}

export type StartupStage = 'idea' | 'prototype' | 'live_users' | 'live_revenue' | null;

export interface IdeaProfileFields {
  name: ProfileField<string | null>;
  one_liner: ProfileField<string | null>;
  problem: ProfileField<string | null>;
  solution: ProfileField<string | null>;
  target_customer: ProfileField<TargetCustomer>;
  current_alternative: ProfileField<string | null>;
  business_model: ProfileField<string | null>;
  pricing_signal: ProfileField<string | null>;
  unit_costs: ProfileField<UnitCost[]>;
  market_size_expectation: ProfileField<string | null>;
  competitor_hypotheses: ProfileField<string[]>;
  revenue_goal: ProfileField<string | null>;
  funding_status: ProfileField<string | null>;
  traction_signal: ProfileField<string | null>;
  stage: ProfileField<StartupStage>;
  differentiation: ProfileField<string | null>;
  acquisition_strategy: ProfileField<string | null>;
}

export type ProfileFieldName = keyof IdeaProfileFields;

export const PROFILE_FIELD_NAMES: ProfileFieldName[] = [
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

export interface ProfileCorrection {
  id: string;
  field: ProfileFieldName | 'general';
  text: string;
  created_at: ISODateTime;
}

export interface ProfileConfirmation {
  confirmed_by_user: boolean;
  confirmed_at: ISODateTime | null;
  playback: string | null;
  corrections: ProfileCorrection[];
}

export interface IdeaProfile {
  schema_version: 'idea-profile/v1';
  id: string;
  status: 'draft' | 'interviewing' | 'playback_ready' | 'confirmed';
  website_url: string | null;
  fields: IdeaProfileFields;
  unknowns: ProfileFieldName[];
  confirmation: ProfileConfirmation;
  created_at: ISODateTime;
  updated_at: ISODateTime;
}

export interface ExtractedFieldCandidate {
  value: unknown;
  confidence: number;
  evidence_ids: string[];
  rationale?: string;
}

export interface LLMExtractionPayload {
  fields: Partial<Record<ProfileFieldName, ExtractedFieldCandidate>>;
  warnings?: string[];
}

export interface GapField {
  field: ProfileFieldName;
  priority: number;
  reason: string;
  required: boolean;
}

export interface GapAnalysis {
  missing_required: GapField[];
  uncertain_required: GapField[];
  optional_gaps: GapField[];
  ready_for_playback: boolean;
  completion_ratio: number;
}

export interface InterviewQuestion {
  id: string;
  field: ProfileFieldName;
  priority: number;
  question: string;
  fields?: ProfileFieldName[];
  why: string;
  answer_hint: string;
}

export interface InterviewPlan {
  schema_version: 'interview-plan/v1';
  round: number;
  questions: InterviewQuestion[];
  budget: {
    max_questions: number;
    estimated_minutes: number;
  };
}

export interface FounderAnswer {
  question_id?: string;
  field: ProfileFieldName;
  answer: string;
}

export type ConfirmationDecision =
  | { type: 'confirm' }
  | { type: 'correct'; field: ProfileFieldName | 'general'; correction: string };

export type LLMProviderMode = 'mock' | 'lmstudio' | 'anthropic' | 'disabled';

export interface LLMRunMetadata {
  mode: LLMProviderMode;
  status: 'used' | 'fallback' | 'disabled' | 'unavailable' | 'invalid_output';
  model?: string;
  warnings: string[];
}

export interface IntakeRunResult {
  schema_version: 'intake-run/v1';
  evidence: EvidenceBundle;
  profile: IdeaProfile;
  gaps: GapAnalysis;
  interview_plan: InterviewPlan;
  playback: string;
  llm: LLMRunMetadata;
  warnings: string[];
}
