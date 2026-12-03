import type { ConfirmationDecision, FounderAnswer, IdeaProfile, LLMProviderMode } from '../contracts/intake.ts';
import { isPlainObject } from '../contracts/validation.ts';
import { runWebsiteIntake, submitConfirmationDecision, submitFounderAnswers } from './intake-service.ts';

export interface ApiJsonResponse {
  status: number;
  body: unknown;
}

export async function handleWebsiteIntakeRequest(request: unknown): Promise<ApiJsonResponse> {
  if (!isPlainObject(request) || typeof request.url !== 'string' || request.url.trim().length === 0) {
    return apiError(400, 'bad_request', 'request.url must be a non-empty public http(s) URL string');
  }

  const providerMode = parseProviderMode(request.providerMode ?? request.provider_mode ?? 'lmstudio');
  if (!providerMode) {
    return apiError(400, 'bad_request', 'provider mode must be mock, lmstudio, anthropic, or disabled');
  }

  try {
    const result = await runWebsiteIntake(request.url, { providerMode });
    return { status: 200, body: result };
  } catch (error) {
    return apiError(502, 'intake_failed', errorMessage(error));
  }
}

export function handleFounderAnswersRequest(request: unknown): ApiJsonResponse {
  if (!isPlainObject(request) || !isIdeaProfile(request.profile) || !Array.isArray(request.answers)) {
    return apiError(400, 'bad_request', 'request must include an IdeaProfile-shaped profile and an answers array');
  }
  const answers = request.answers.filter(isFounderAnswer);
  if (answers.length !== request.answers.length) {
    return apiError(400, 'bad_request', 'each answer must include a valid field and string answer');
  }

  const result = submitFounderAnswers(request.profile, answers);
  return { status: 200, body: result };
}

export function handleConfirmationDecisionRequest(request: unknown): ApiJsonResponse {
  if (!isPlainObject(request) || !isIdeaProfile(request.profile) || !isConfirmationDecision(request.decision)) {
    return apiError(400, 'bad_request', 'request must include an IdeaProfile-shaped profile and a valid confirmation decision');
  }

  const result = submitConfirmationDecision(request.profile, request.decision);
  return { status: 200, body: result };
}

function parseProviderMode(value: unknown): LLMProviderMode | null {
  return value === 'mock' || value === 'lmstudio' || value === 'anthropic' || value === 'disabled' ? value : null;
}

function isIdeaProfile(value: unknown): value is IdeaProfile {
  return isPlainObject(value) &&
    value.schema_version === 'idea-profile/v1' &&
    isPlainObject(value.fields) &&
    isPlainObject(value.confirmation);
}

function isFounderAnswer(value: unknown): value is FounderAnswer {
  return isPlainObject(value) &&
    typeof value.field === 'string' &&
    typeof value.answer === 'string';
}

function isConfirmationDecision(value: unknown): value is ConfirmationDecision {
  if (!isPlainObject(value)) return false;
  if (value.type === 'confirm') return true;
  return value.type === 'correct' &&
    typeof value.field === 'string' &&
    typeof value.correction === 'string';
}

function apiError(status: number, code: string, message: string): ApiJsonResponse {
  return {
    status,
    body: {
      error: {
        code,
        message,
      },
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
