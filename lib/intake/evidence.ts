import { randomUUID } from 'node:crypto';
import type { EvidenceBundle, EvidenceItem, EvidenceKind, FetchedPage } from '../contracts/intake.ts';
import { nowIso } from '../contracts/profile.ts';
import { normalizeWhitespace } from '../contracts/validation.ts';

const IMPORTANT_META_KEYS = [
  'description',
  'og:title',
  'og:description',
  'og:site_name',
  'twitter:title',
  'twitter:description',
  'application-name',
  'keywords',
];

const KEYWORD_RE = /\b(problem|customer|customers|team|teams|business|businesses|company|companies|developer|developers|pricing|price|billing|revenue|startup|enterprise|small business|users|product|platform|features|solution|workflow|market|payment|payments|checkout|subscription|subscriptions)\b/i;

type CandidateEvidence = {
  page_url: string;
  kind: EvidenceKind;
  label: string;
  snippet: string;
  score: number;
  order: number;
};

export function buildEvidenceBundle(input: {
  rootUrl: string;
  pages: FetchedPage[];
  warnings: string[];
  bytesRead: number;
  maxItems?: number;
  maxEvidenceChars?: number;
}): EvidenceBundle {
  const capturedAt = nowIso();
  const maxItems = input.maxItems ?? 56;
  const maxEvidenceChars = input.maxEvidenceChars ?? 18_000;
  const candidates: CandidateEvidence[] = [];
  const seenSnippets = new Set<string>();
  let order = 0;

  const addCandidate = (candidate: Omit<CandidateEvidence, 'order'>): void => {
    const snippet = normalizeWhitespace(candidate.snippet).slice(0, 800);
    if (!snippet) return;
    const dedupeKey = snippet.toLowerCase();
    if (seenSnippets.has(dedupeKey)) return;
    seenSnippets.add(dedupeKey);
    candidates.push({ ...candidate, snippet, order: order++ });
  };

  for (const page of input.pages) {
    if (page.error) continue;

    if (page.title) {
      addCandidate({
        page_url: page.final_url,
        kind: 'metadata',
        label: 'page title',
        snippet: page.title,
        score: 100,
      });
    }

    for (const key of IMPORTANT_META_KEYS) {
      const value = page.meta[key];
      if (!value) continue;
      addCandidate({
        page_url: page.final_url,
        kind: 'metadata',
        label: `meta ${key}`,
        snippet: value,
        score: metadataScore(key),
      });
    }

    for (const level of ['h1', 'h2', 'h3'] as const) {
      const headings = page.headings[level];
      const limit = level === 'h1' ? 4 : level === 'h2' ? 7 : 5;
      for (const heading of headings.slice(0, limit)) {
        addCandidate({
          page_url: page.final_url,
          kind: 'heading',
          label: `${level} heading`,
          snippet: heading,
          score: level === 'h1' ? 92 : level === 'h2' ? 76 : 58,
        });
      }
    }

    const chunks = chooseTextChunks(page.text_excerpt);
    chunks.forEach((chunk, index) => {
      addCandidate({
        page_url: page.final_url,
        kind: 'text',
        label: 'page text chunk',
        snippet: chunk,
        score: 62 + scoreChunk(chunk) * 2 + (index < 2 ? 8 : 0),
      });
    });

    const importantLinks = page.links
      .filter((link) => link.same_origin && keyLinkScore(link) > 0)
      .sort((a, b) => keyLinkScore(b) - keyLinkScore(a))
      .slice(0, 6);
    for (const link of importantLinks) {
      addCandidate({
        page_url: page.final_url,
        kind: 'link',
        label: `link: ${link.text || link.href}`,
        snippet: `${link.text || 'link'} — ${link.href}`,
        score: 30 + keyLinkScore(link),
      });
    }
  }

  const selected: CandidateEvidence[] = [];
  let evidenceChars = 0;
  for (const candidate of candidates.sort((a, b) => b.score - a.score || a.order - b.order)) {
    if (selected.length >= maxItems) break;
    if (evidenceChars + candidate.snippet.length > maxEvidenceChars) continue;
    selected.push(candidate);
    evidenceChars += candidate.snippet.length;
  }

  const items: EvidenceItem[] = selected.map((candidate, index) => ({
    id: `e${String(index + 1).padStart(3, '0')}`,
    page_url: candidate.page_url,
    kind: candidate.kind,
    label: candidate.label,
    snippet: candidate.snippet,
    captured_at: capturedAt,
  }));

  return {
    schema_version: 'evidence-bundle/v1',
    id: `evidence_${randomUUID()}`,
    root_url: input.rootUrl,
    fetched_at: capturedAt,
    pages: input.pages,
    items,
    warnings: input.warnings,
    stats: {
      pages_attempted: input.pages.length,
      pages_fetched: input.pages.filter((page) => !page.error).length,
      bytes_read: input.bytesRead,
      links_seen: input.pages.reduce((sum, page) => sum + page.links.length, 0),
      evidence_items: items.length,
    },
  };
}

function metadataScore(key: string): number {
  if (key === 'description') return 98;
  if (key === 'og:site_name' || key === 'application-name') return 94;
  if (key === 'og:title' || key === 'twitter:title') return 82;
  if (key === 'og:description' || key === 'twitter:description') return 88;
  if (key === 'keywords') return 36;
  return 40;
}

export function chooseTextChunks(text: string, options: { maxChunks?: number; chunkChars?: number } = {}): string[] {
  const maxChunks = options.maxChunks ?? 8;
  const chunkChars = options.chunkChars ?? 700;
  const chunks = chunkText(text, chunkChars);
  if (chunks.length <= maxChunks) return chunks;

  const first = chunks.slice(0, 2);
  const remainder = chunks.slice(2)
    .map((chunk, index) => ({ chunk, index, score: scoreChunk(chunk) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, maxChunks - first.length)
    .map((entry) => entry.chunk);

  return dedupe([...first, ...remainder]).slice(0, maxChunks);
}

export function chunkText(text: string, chunkChars = 700): string[] {
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  for (const line of lines) {
    if ((current + '\n' + line).trim().length > chunkChars && current) {
      chunks.push(normalizeWhitespace(current));
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) chunks.push(normalizeWhitespace(current));
  return chunks.filter(Boolean);
}

function scoreChunk(chunk: string): number {
  let score = 0;
  const matches = chunk.match(new RegExp(KEYWORD_RE.source, 'gi'));
  if (matches) score += matches.length;
  if (/\$\d+|€\d+|per month|per year|\/month|\/year/i.test(chunk)) score += 4;
  if (/\bfor (teams|businesses|developers|companies|startups|founders)\b/i.test(chunk)) score += 3;
  return score;
}

export function keyLinkScore(link: { text: string; href: string }): number {
  const haystack = `${link.text} ${link.href}`.toLowerCase();
  let score = 0;
  if (/pricing|price|plans|billing/.test(haystack)) score += 10;
  if (/about|company|team|mission/.test(haystack)) score += 6;
  if (/product|platform|features|solution/.test(haystack)) score += 5;
  if (/customers|case-stud|testimonial/.test(haystack)) score += 3;
  if (/docs|developers|api/.test(haystack)) score += 2;
  if (/login|signin|sign-in|careers|jobs|blog|privacy|terms|support|contact/.test(haystack)) score -= 8;
  return score;
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const item of items) {
    if (seen.has(item)) continue;
    seen.add(item);
    output.push(item);
  }
  return output;
}
