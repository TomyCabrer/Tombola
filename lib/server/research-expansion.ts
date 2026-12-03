import Anthropic from '@anthropic-ai/sdk';
import { extractJsonObject } from '../contracts/validation.ts';

/**
 * LLM expansion of research queries through the planner's existing `complete`
 * seam. The model may only choose approved family/intent combinations and
 * confirmed anchor IDs; the planner performs the authoritative validation and
 * deterministic queries always remain as the baseline.
 */

export interface ExpansionRequest {
  messages: { role: string; content: string }[];
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
}

export type ExpansionCompletion = (request: ExpansionRequest) => Promise<{ text: string }>;

const DEFAULT_EXPANSION_MODEL = 'claude-sonnet-5-5';

// Same hardening the offline Qwen experiment needed: candidate names are
// hypotheses for direct/pricing searches only, everything else must anchor to
// a confirmed core fact.
function augmentedRequest(request: ExpansionRequest): ExpansionRequest {
  const [system, ...rest] = request.messages;
  return {
    ...request,
    messages: [
      {
        ...system,
        content: system.content + ' Hard anchor rules: candidate_* anchors may only be used for direct or pricing. Every suggestion without a candidate_* anchor must include at least one of solution, one_liner, problem, or current_alternative. Never invent anchor IDs. Return at most one useful suggestion per family unless alternatives are clearly complementary.',
      },
      ...rest,
    ],
  };
}

interface ExpansionSuggestion {
  family?: unknown;
  intent?: unknown;
  anchor_ids?: unknown;
}

// Best-effort cleanup before the planner's authoritative validation: drop
// invented anchors, invalid intents and unsupported combinations rather than
// letting one bad suggestion fail the whole expansion.
function sanitizeExpansion(payload: unknown, request: ExpansionRequest): { suggestions: unknown[] } {
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { suggestions?: unknown }).suggestions)) {
    return { suggestions: [] };
  }
  let requestData: { intents?: Record<string, string[]>; anchors?: { id: string }[] } = { intents: {}, anchors: [] };
  try {
    requestData = JSON.parse(request.messages[request.messages.length - 1].content);
  } catch {
    // The planner will perform the authoritative validation; this is only a best-effort sanitizer.
  }
  const validAnchors = new Set((requestData.anchors ?? []).map((anchor) => anchor.id));
  const coreFallback = ['solution', 'one_liner', 'problem', 'current_alternative'].find((id) => validAnchors.has(id));
  const seen = new Set<string>();
  const suggestions: unknown[] = [];

  for (const raw of ((payload as { suggestions: unknown[] }).suggestions).slice(0, 12)) {
    const suggestion = raw as ExpansionSuggestion;
    if (!suggestion || typeof suggestion !== 'object') continue;
    const family = suggestion.family;
    const intent = suggestion.intent;
    if (typeof family !== 'string' || typeof intent !== 'string') continue;
    if (!Array.isArray(requestData.intents?.[family]) || !requestData.intents[family].includes(intent)) continue;
    if (!Array.isArray(suggestion.anchor_ids)) continue;

    let ids = [...new Set(suggestion.anchor_ids.filter((id): id is string => typeof id === 'string' && validAnchors.has(id)))].slice(0, 3);
    if (ids.length === 0) continue;
    const usesCandidate = ids.some((id) => id.startsWith('candidate_'));
    if (usesCandidate && family !== 'direct' && family !== 'pricing') continue;
    if (!usesCandidate && coreFallback && !ids.some((id) => ['solution', 'one_liner', 'problem', 'current_alternative'].includes(id))) {
      ids = [coreFallback, ...ids].slice(0, 3);
    }
    const key = `${family}|${intent}|${ids.join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    suggestions.push({ family, intent, anchor_ids: ids });
  }
  return { suggestions };
}

/**
 * Returns a completion callback backed by Claude, or null when no Anthropic
 * key is configured. Any failure throws; the planner catches it and falls
 * back to deterministic-only queries with expansion_status 'fallback'.
 */
export function createAnthropicExpansionCompletion(options: {
  env?: NodeJS.ProcessEnv;
  client?: Pick<Anthropic, 'messages'>;
} = {}): ExpansionCompletion | null {
  const env = options.env ?? process.env;
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return null;
  const model = env.TOMBOLA_EXPANSION_MODEL?.trim() || DEFAULT_EXPANSION_MODEL;
  const client = options.client ?? new Anthropic({ apiKey });

  return async (originalRequest) => {
    const request = augmentedRequest(originalRequest);
    const [system, ...rest] = request.messages;
    const response = await client.messages.create({
      model,
      max_tokens: request.maxTokens ?? 900,
      system: system.content,
      messages: rest.map((message) => ({
        role: message.role === 'assistant' ? 'assistant' as const : 'user' as const,
        content: message.content,
      })),
    });
    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('');
    let parsed = extractJsonObject(text);
    if (Array.isArray(parsed)) parsed = { suggestions: parsed };
    if (!parsed) throw new Error('query expansion model did not return a parseable JSON object');
    const normalized = sanitizeExpansion(parsed, request);
    if (!normalized.suggestions.length) throw new Error('query expansion model returned no anchor-valid research suggestions');
    return { text: JSON.stringify(normalized) };
  };
}
