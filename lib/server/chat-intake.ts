import { randomUUID } from 'node:crypto';
import type { EvidenceBundle, LLMProviderMode } from '../contracts/intake.ts';
import { extractProfileUsingProvider, type ProfileExtractionResult } from '../llm/extract-profile.ts';
import { createLLMProvider, defaultLLMProviderMode, type LMStudioProviderOptions, type MockResponder } from '../llm/provider.ts';

export interface ChatIntakeOptions {
  providerMode?: LLMProviderMode;
  lmStudio?: LMStudioProviderOptions;
  mockResponder?: MockResponder;
}

export type ChatIntakeRunner = (text: string) => Promise<ProfileExtractionResult>;

export function createChatIntakeRunner(options: ChatIntakeOptions = {}): ChatIntakeRunner {
  return async (text) => {
    const provider = createLLMProvider(options.providerMode ?? defaultLLMProviderMode(), {
      lmStudio: options.lmStudio,
      mockResponder: options.mockResponder,
    });
    const result = await extractProfileUsingProvider(chatEvidenceBundle(text), provider);
    dropArtifactName(result);
    return result;
  };
}

// The chat evidence lives at chat://founder-brief; models sometimes mistake that
// internal label for the startup's name. A name is only real when the founder states one.
function dropArtifactName(result: ProfileExtractionResult): void {
  const name = result.profile.fields.name;
  if (name.status === 'known' && typeof name.value === 'string' && /^founder[\s_-]*brief$/i.test(name.value.trim())) {
    name.status = 'unknown';
    name.value = null;
  }
}

export function chatEvidenceBundle(text: string): EvidenceBundle {
  const now = new Date().toISOString();
  const url = 'chat://founder-brief';
  const snippets = evidenceSnippets(text);
  return {
    schema_version: 'evidence-bundle/v1',
    id: `chat_${randomUUID()}`,
    root_url: url,
    fetched_at: now,
    pages: [
      {
        requested_url: url,
        final_url: url,
        status: 200,
        content_type: 'text/plain',
        title: 'Founder brief',
        meta: {},
        headings: { h1: [], h2: [], h3: [] },
        links: [],
        text_excerpt: text.slice(0, 12_000),
        text_length: text.length,
        fetched_at: now,
      },
    ],
    items: snippets.map((snippet, index) => ({
      id: `e${String(index + 1).padStart(3, '0')}`,
      page_url: url,
      kind: 'text',
      label: `founder brief ${index + 1}`,
      snippet,
      captured_at: now,
    })),
    warnings: [],
    stats: {
      pages_attempted: 1,
      pages_fetched: 1,
      bytes_read: text.length,
      links_seen: 0,
      evidence_items: snippets.length,
    },
  };
}

function evidenceSnippets(text: string): string[] {
  const normalized = text.trim();
  const sentences: string[] = [];
  let sentenceStart = 0;
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    if (char !== '.' && char !== '!' && char !== '?') continue;
    const next = normalized[index + 1];
    const endsSentence = next === undefined || /\s/.test(next);
    if (!endsSentence) continue;
    const sentence = normalized.slice(sentenceStart, index + 1).trim();
    if (sentence) sentences.push(sentence);
    sentenceStart = index + 1;
  }
  const remainder = normalized.slice(sentenceStart).trim();
  if (remainder) sentences.push(remainder);
  if (sentences.length === 0) sentences.push(normalized);

  const chunks: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (current && `${current} ${sentence}`.length > 700) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks.slice(0, 12);
}
