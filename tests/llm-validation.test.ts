import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJsonObject, validateExtractionPayload } from '../lib/contracts/validation.ts';
import { extractProfileUsingProvider } from '../lib/llm/extract-profile.ts';
import { MockLLMProvider, renderQwenChatML } from '../lib/llm/provider.ts';
import { loadFixtureBundle } from './fixture-utils.ts';

test('extractJsonObject strips reasoning sections and parses embedded JSON', () => {
  const parsed = extractJsonObject('<think>hidden reasoning</think>```json\n{"fields":{},"warnings":[]}\n```') as { fields?: unknown };
  assert.ok(parsed);
  assert.deepEqual(parsed.fields, {});
});

test('validateExtractionPayload accepts valid field candidates', () => {
  const result = validateExtractionPayload({
    fields: {
      name: { value: 'LedgerLens', confidence: 0.9, evidence_ids: ['e001'], rationale: 'title evidence' },
      stage: { value: 'prototype', confidence: 0.8, evidence_ids: ['e002'] },
      target_customer: {
        value: { segment: 'smb', geography: ['Europe'], description: 'startup finance teams' },
        confidence: 0.7,
        evidence_ids: ['e003'],
      },
    },
    warnings: [],
  });
  assert.equal(result.ok, true, result.errors.join('; '));
});

test('validateExtractionPayload rejects malformed candidates', () => {
  const result = validateExtractionPayload({
    fields: {
      name: { value: 'LedgerLens', confidence: 'high', evidence_ids: 'e001' },
      unknown_field: { value: null, confidence: 0, evidence_ids: [] },
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes("unknown field")));
  assert.ok(result.errors.some((error) => error.includes("confidence")));
});

test('LLM extraction retries once after invalid output then applies valid evidence-cited fields', async () => {
  const bundle = await loadFixtureBundle();
  let calls = 0;
  const provider = new MockLLMProvider(() => {
    calls += 1;
    if (calls === 1) return 'not json at all';
    return JSON.stringify({
      fields: {
        name: {
          value: 'LedgerLens',
          confidence: 0.95,
          evidence_ids: ['e001'],
          rationale: 'page title and site metadata identify LedgerLens',
        },
        solution: {
          value: 'Connects billing exports and attributes cloud and AI spend to teams, products, and model usage.',
          confidence: 0.86,
          evidence_ids: ['e010'],
          rationale: 'explicit solution text in supplied evidence',
        },
      },
      warnings: [],
    });
  });

  const result = await extractProfileUsingProvider(bundle, provider);
  assert.equal(calls, 2);
  assert.equal(result.llm.status, 'used');
  assert.equal(result.profile.fields.name.value, 'LedgerLens');
  assert.equal(result.profile.fields.name.provenance.at(-1)?.source, 'website_evidence');
});

test('uncited LLM fields are removed instead of trusted', async () => {
  const bundle = await loadFixtureBundle();
  const provider = new MockLLMProvider(() => JSON.stringify({
    fields: {
      market_size_expectation: {
        value: '$10B market',
        confidence: 0.99,
        evidence_ids: [],
        rationale: 'unsupported hallucinated market figure',
      },
    },
    warnings: [],
  }));

  const result = await extractProfileUsingProvider(bundle, provider);
  assert.equal(result.profile.fields.market_size_expectation.value, null);
  assert.ok(result.warnings.some((warning) => warning.includes('no supporting evidence IDs')));
});



test('explicit customer-count quantities can support market size expectations', async () => {
  const bundle = await loadFixtureBundle();
  bundle.items[0]!.snippet += ' There are tens of thousands of independent cafes in the target geography.';
  const provider = new MockLLMProvider(() => JSON.stringify({
    fields: {
      market_size_expectation: {
        value: 'Tens of thousands of independent cafes in the target geography',
        confidence: 0.9,
        evidence_ids: ['e001'],
        rationale: 'explicit founder market-size expectation',
      },
    },
    warnings: [],
  }));

  const result = await extractProfileUsingProvider(bundle, provider);
  assert.equal(result.profile.fields.market_size_expectation.value, 'Tens of thousands of independent cafes in the target geography');
});

test('sensitive inferred fields are removed when citations do not directly support them', async () => {
  const bundle = await loadFixtureBundle();
  const provider = new MockLLMProvider(() => JSON.stringify({
    fields: {
      stage: {
        value: 'live_revenue',
        confidence: 1,
        evidence_ids: ['e001'],
        rationale: 'inferred revenue from the mere existence of pricing',
      },
    },
    warnings: [],
  }));

  const result = await extractProfileUsingProvider(bundle, provider);
  assert.equal(result.profile.fields.stage.value, null);
  assert.ok(result.warnings.some((warning) => warning.includes('live_revenue requires explicit paying-customer or revenue evidence')));
});

test('renderQwenChatML emits an empty thinking block for direct structured output', () => {
  const rendered = renderQwenChatML([
    { role: 'system', content: 'system instruction' },
    { role: 'user', content: 'extract json' },
  ]);
  assert.match(rendered, /<\|im_start\|>system\nsystem instruction<\|im_end\|>/);
  assert.match(rendered, /<\|im_start\|>user\nextract json<\|im_end\|>/);
  assert.ok(rendered.endsWith('<|im_start|>assistant\n<think>\n\n</think>\n\n'));
});

test('anthropic provider maps system messages and extracts text blocks', async () => {
  const { AnthropicLLMProvider } = await import('../lib/llm/provider.ts');
  const calls: { model: string; system?: string; messages: { role: string; content: string }[] }[] = [];
  const provider = new AnthropicLLMProvider({
    client: {
      messages: {
        create: async (params: { model: string; system?: string; messages: { role: string; content: string }[] }) => {
          calls.push(params);
          return { content: [{ type: 'text', text: '{"fields":{}}' }], model: params.model };
        },
      },
    } as never,
  });
  const result = await provider.complete({
    messages: [
      { role: 'system', content: 'extract json' },
      { role: 'user', content: 'the founder brief' },
    ],
    maxTokens: 500,
  });
  assert.equal(result.text, '{"fields":{}}');
  assert.equal(result.provider, 'anthropic');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].system, 'extract json');
  assert.equal(calls[0].messages.length, 1);
  assert.equal(calls[0].messages[0].role, 'user');
  assert.equal(calls[0].model, 'claude-sonnet-5-5');
});

test('anthropic provider without a key fails clearly so extraction falls back', async () => {
  const { AnthropicLLMProvider } = await import('../lib/llm/provider.ts');
  const original = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    const provider = new AnthropicLLMProvider({ apiKey: '' });
    await assert.rejects(
      provider.complete({ messages: [{ role: 'user', content: 'x' }] }),
      /ANTHROPIC_API_KEY is not configured/,
    );
  } finally {
    if (original) process.env.ANTHROPIC_API_KEY = original;
  }
});

test('default provider mode prefers anthropic with a key and lmstudio without', async () => {
  const { defaultLLMProviderMode } = await import('../lib/llm/provider.ts');
  assert.equal(defaultLLMProviderMode({ ANTHROPIC_API_KEY: 'sk-ant-x' } as unknown as NodeJS.ProcessEnv), 'anthropic');
  assert.equal(defaultLLMProviderMode({} as unknown as NodeJS.ProcessEnv), 'lmstudio');
});

test('createLLMProvider constructs each mode explicitly', async () => {
  const { createLLMProvider } = await import('../lib/llm/provider.ts');
  assert.equal(createLLMProvider('disabled').mode, 'disabled');
  assert.equal(createLLMProvider('mock').mode, 'mock');
  assert.equal(createLLMProvider('lmstudio').mode, 'lmstudio');
  assert.equal(createLLMProvider('anthropic', { anthropic: { client: { messages: {} } as never } }).mode, 'anthropic');
});
