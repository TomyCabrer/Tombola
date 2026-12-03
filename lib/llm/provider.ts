import Anthropic from '@anthropic-ai/sdk';
import type { EvidenceBundle, LLMProviderMode } from '../contracts/intake.ts';

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMCompletionRequest {
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  evidence?: EvidenceBundle;
}

export interface LLMCompletionResult {
  text: string;
  provider: LLMProviderMode;
  model?: string;
}

export interface LLMProvider {
  mode: LLMProviderMode;
  complete(request: LLMCompletionRequest): Promise<LLMCompletionResult>;
}

export class DisabledLLMProvider implements LLMProvider {
  mode = 'disabled' as const;

  async complete(): Promise<LLMCompletionResult> {
    throw new Error('LLM provider is disabled; deterministic extraction fallback should be used');
  }
}

export function createLLMProvider(mode: LLMProviderMode, options: { lmStudio?: LMStudioProviderOptions; anthropic?: AnthropicProviderOptions; mockResponder?: MockResponder } = {}): LLMProvider {
  if (mode === 'disabled') return new DisabledLLMProvider();
  if (mode === 'mock') return new MockLLMProvider(options.mockResponder);
  if (mode === 'anthropic') return new AnthropicLLMProvider(options.anthropic);
  return new LMStudioLLMProvider(options.lmStudio);
}

/** Claude when a key is configured, local LM Studio otherwise. Extraction falls back deterministically either way. */
export function defaultLLMProviderMode(env: NodeJS.ProcessEnv = process.env): LLMProviderMode {
  return env.ANTHROPIC_API_KEY?.trim() ? 'anthropic' : 'lmstudio';
}

export interface AnthropicProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  maxRetries?: number;
  client?: Pick<Anthropic, 'messages'>;
}

export class AnthropicLLMProvider implements LLMProvider {
  mode = 'anthropic' as const;
  model: string;
  private readonly client: Pick<Anthropic, 'messages'> | null;

  constructor(options: AnthropicProviderOptions = {}) {
    this.model = options.model ?? process.env.TOMBOLA_INTAKE_MODEL ?? 'claude-sonnet-5-5';
    if (options.client) {
      this.client = options.client;
    } else {
      const apiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY?.trim();
      this.client = apiKey
        ? new Anthropic({
            apiKey,
            ...(options.baseUrl ?? process.env.ANTHROPIC_BASE_URL ? { baseURL: options.baseUrl ?? process.env.ANTHROPIC_BASE_URL } : {}),
            maxRetries: options.maxRetries ?? 1,
          })
        : null;
    }
  }

  async complete(request: LLMCompletionRequest): Promise<LLMCompletionResult> {
    if (!this.client) {
      throw new Error('ANTHROPIC_API_KEY is not configured; deterministic extraction fallback should be used');
    }
    const system = request.messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n');
    const turns = request.messages.filter((message) => message.role !== 'system');
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: request.maxTokens ?? 1800,
      ...(system ? { system } : {}),
      messages: turns.map((message) => ({ role: message.role as 'user' | 'assistant', content: message.content })),
    });
    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('');
    if (!text.trim()) throw new Error('Anthropic returned an empty completion');
    return { text, provider: 'anthropic', model: response.model ?? this.model };
  }
}

export type MockResponder = (request: LLMCompletionRequest) => string | Promise<string>;

export class MockLLMProvider implements LLMProvider {
  mode = 'mock' as const;
  responder?: MockResponder;

  constructor(responder?: MockResponder) {
    this.responder = responder;
  }

  async complete(request: LLMCompletionRequest): Promise<LLMCompletionResult> {
    if (this.responder) {
      return {
        text: await this.responder(request),
        provider: 'mock',
        model: 'mock-deterministic',
      };
    }

    return {
      text: defaultMockExtraction(request),
      provider: 'mock',
      model: 'mock-deterministic',
    };
  }
}

function defaultMockExtraction(request: LLMCompletionRequest): string {
  const prompt = request.messages.map((message) => message.content).join('\n');
  const name = matchEvidenceLine(prompt, 'meta og:site_name') ??
    matchEvidenceLine(prompt, 'meta application-name') ??
    matchEvidenceLine(prompt, 'page title')?.split(/\s+[|—–-]\s+/)[0] ??
    null;
  const oneLiner = matchEvidenceLine(prompt, 'meta description') ??
    matchEvidenceLine(prompt, 'meta og:description') ??
    matchEvidenceLine(prompt, 'meta twitter:description') ??
    null;

  return JSON.stringify({
    fields: {
      name: nullableCandidate(name, firstEvidenceId(prompt, 'meta og:site_name') ?? firstEvidenceId(prompt, 'page title')),
      one_liner: nullableCandidate(oneLiner, firstEvidenceId(prompt, 'meta description') ?? firstEvidenceId(prompt, 'meta og:description')),
      problem: nullableCandidate(null, null),
      solution: nullableCandidate(null, null),
      target_customer: nullableCandidate(null, null),
      current_alternative: nullableCandidate(null, null),
      business_model: nullableCandidate(null, null),
      pricing_signal: nullableCandidate(null, null),
      unit_costs: nullableCandidate(null, null),
      market_size_expectation: nullableCandidate(null, null),
      competitor_hypotheses: nullableCandidate(null, null),
      revenue_goal: nullableCandidate(null, null),
      funding_status: nullableCandidate(null, null),
      traction_signal: nullableCandidate(null, null),
      stage: nullableCandidate(null, null),
      differentiation: nullableCandidate(null, null),
      acquisition_strategy: nullableCandidate(null, null),
    },
    warnings: ['mock provider used deterministic fixture output'],
  });
}

function nullableCandidate(value: string | null, evidenceId: string | null): unknown {
  return {
    value,
    confidence: value ? 0.9 : 0,
    evidence_ids: value && evidenceId ? [evidenceId] : [],
    rationale: value ? 'mock extraction from supplied evidence' : 'unsupported by supplied evidence',
  };
}

function matchEvidenceLine(prompt: string, label: string): string | null {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = prompt.match(new RegExp(`\\[(e\\d{3})\\][^\\n]*${escaped}[^\\n]*:\\s*([^\\n]+)`, 'i'));
  return match?.[2]?.trim() ?? null;
}

function firstEvidenceId(prompt: string, label: string): string | null {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = prompt.match(new RegExp(`\\[(e\\d{3})\\][^\\n]*${escaped}`, 'i'));
  return match?.[1] ?? null;
}

export interface LMStudioProviderOptions {
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
}

export class LMStudioLLMProvider implements LLMProvider {
  mode = 'lmstudio' as const;
  baseUrl: string;
  model: string;
  timeoutMs: number;

  constructor(options: LMStudioProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? process.env.LM_STUDIO_BASE_URL ?? 'http://127.0.0.1:1234/v1').replace(/\/+$/, '');
    this.model = options.model ?? process.env.LM_STUDIO_MODEL ?? 'qwen3.5-9b-mlx';
    this.timeoutMs = options.timeoutMs ?? 180_000;
  }

  async complete(request: LLMCompletionRequest): Promise<LLMCompletionResult> {
    const body: Record<string, unknown> = {
      model: this.model,
      prompt: renderQwenChatML(request.messages),
      temperature: request.temperature ?? 0,
      max_tokens: request.maxTokens ?? 1800,
      stop: ['<|im_end|>'],
    };

    try {
      return await this.postCompletion(body);
    } catch (error) {
      throw new Error(
        `LM Studio extraction unavailable at ${this.baseUrl} with model '${this.model}'. ` +
        `Start the server and load the already-downloaded model with a bounded context, for example: ` +
        `lms server start && lms load ${this.model} --yes --context-length 8192. ` +
        `Underlying error: ${errorMessage(error)}`
      );
    }
  }

  private async postCompletion(body: Record<string, unknown>): Promise<LLMCompletionResult> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new Error(`could not connect to LM Studio server: ${errorMessage(error)}`);
    } finally {
      clearTimeout(timeout);
    }

    const responseText = await response.text();
    if (!response.ok) {
      throw new Error(`LM Studio HTTP ${response.status}: ${responseText.slice(0, 500)}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(responseText);
    } catch {
      throw new Error(`LM Studio returned non-JSON response: ${responseText.slice(0, 300)}`);
    }

    const record = parsed as {
      model?: string;
      choices?: { text?: string }[];
    };
    const text = record.choices?.[0]?.text;
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new Error('LM Studio returned an empty completion');
    }

    return {
      text,
      provider: 'lmstudio',
      model: record.model ?? this.model,
    };
  }
}

export function renderQwenChatML(messages: LLMMessage[]): string {
  const rendered: string[] = [];
  for (const message of messages) {
    const content = message.content.trim();
    if (!content) continue;
    rendered.push(`<|im_start|>${message.role}\n${content}<|im_end|>\n`);
  }
  rendered.push('<|im_start|>assistant\n<think>\n\n</think>\n\n');
  return rendered.join('');
}

export async function checkLMStudioAvailability(options: LMStudioProviderOptions = {}): Promise<{
  available: boolean;
  models: string[];
  error?: string;
}> {
  const baseUrl = (options.baseUrl ?? process.env.LM_STUDIO_BASE_URL ?? 'http://127.0.0.1:1234/v1').replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 4_000);
  try {
    const response = await fetch(`${baseUrl}/models`, { signal: controller.signal });
    if (!response.ok) {
      return { available: false, models: [], error: `HTTP ${response.status}` };
    }
    const parsed = await response.json() as { data?: { id?: string }[] };
    return {
      available: true,
      models: (parsed.data ?? []).map((entry) => entry.id).filter((id): id is string => typeof id === 'string'),
    };
  } catch (error) {
    return { available: false, models: [], error: errorMessage(error) };
  } finally {
    clearTimeout(timeout);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
