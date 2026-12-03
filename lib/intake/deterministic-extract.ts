import type { EvidenceBundle, EvidenceItem, IdeaProfile, TargetCustomer } from '../contracts/intake.ts';
import { createEmptyProfile, createProvenance, refreshUnknowns, setFieldValue, touchProfile } from '../contracts/profile.ts';
import { normalizeWhitespace } from '../contracts/validation.ts';

export function deterministicExtractProfile(bundle: EvidenceBundle): { profile: IdeaProfile; warnings: string[] } {
  const profile = createEmptyProfile(bundle.root_url);
  const warnings: string[] = [];
  const usableItems = bundle.items.filter((item) => item.snippet.trim().length > 0);

  if (usableItems.length === 0) {
    warnings.push('no usable evidence items were extracted from the website');
    refreshUnknowns(profile);
    return { profile, warnings };
  }

  const nameEvidence = chooseNameEvidence(usableItems, bundle.root_url);
  if (nameEvidence) {
    setWebsiteField(profile.fields.name, cleanName(nameEvidence.snippet), nameEvidence, 0.78);
  }

  const oneLinerEvidence = chooseFirstEvidence(usableItems, [
    'meta description',
    'meta og:description',
    'meta twitter:description',
  ]);
  if (oneLinerEvidence) {
    setWebsiteField(profile.fields.one_liner, cleanSentence(oneLinerEvidence.snippet, 360), oneLinerEvidence, 0.82);
  }

  const problemEvidence = findSentenceEvidence(usableItems, /\b(problem|pain|struggle|hard|difficult|frustrat|manual|slow|expensive)\b/i);
  if (problemEvidence) {
    setWebsiteField(profile.fields.problem, relevantSentence(problemEvidence.item.snippet, problemEvidence.pattern, 520), problemEvidence.item, 0.52, true);
  }

  const solutionEvidence = findSentenceEvidence(usableItems, /\b(we help|we make|makes it easy|platform|automate|streamline|simple way|all-in-one|one platform|built to|designed to)\b/i);
  if (solutionEvidence) {
    setWebsiteField(profile.fields.solution, relevantSentence(solutionEvidence.item.snippet, solutionEvidence.pattern, 520), solutionEvidence.item, 0.55, true);
  }

  const customerEvidence = findSentenceEvidence(usableItems, /\b(?:for|built for|designed for|empower(?:s|ing)?|help(?:s|ing)?|serve(?:s|ing)?|target(?:s|ing)?)\s+[^.!?]{0,140}?\b(ai-native companies|ai builders|saas founders|lean teams|small teams|startups?|small businesses?|smes?|developers?|founders?|enterprises?|companies|consumers?|teams?|freelancers?|merchants?|creators?)\b/i);
  if (customerEvidence) {
    const sentence = relevantSentence(customerEvidence.item.snippet, customerEvidence.pattern, 520);
    const targetCustomer: TargetCustomer = {
      segment: inferSegment(sentence),
      geography: [],
      description: sentence,
    };
    setWebsiteField(profile.fields.target_customer, targetCustomer, customerEvidence.item, 0.58, true);
  }

  const pricingEvidence = findPricingEvidence(usableItems);
  if (pricingEvidence) {
    setWebsiteField(profile.fields.pricing_signal, normalizeWhitespace(pricingEvidence.snippet).slice(0, 700), pricingEvidence, 0.72);
  }

  const tractionEvidence = findSentenceEvidence(usableItems, /\b(trusted by\s+\d[\d,.+]*\s+(customers|users|companies|businesses|startups)|used by\s+\d[\d,.+]*\s+(customers|users|companies|businesses|startups)|over\s+\d[\d,.+]*\s+(paying\s+)?(customers|users|companies|businesses)|\d[\d,.+]*\s+(paying customers|active users|companies use|businesses use|customers use|users use))\b/i);
  if (tractionEvidence && !/pricing/i.test(tractionEvidence.item.label)) {
    setWebsiteField(profile.fields.traction_signal, relevantSentence(tractionEvidence.item.snippet, tractionEvidence.pattern, 520), tractionEvidence.item, 0.5, true);
  }

  const differentiationEvidence = findSentenceEvidence(usableItems, /\b(unlike|different|only|first|fastest|easiest|purpose-built|built for)\b/i);
  if (differentiationEvidence) {
    setWebsiteField(profile.fields.differentiation, relevantSentence(differentiationEvidence.item.snippet, differentiationEvidence.pattern, 520), differentiationEvidence.item, 0.45, true);
  }

  profile.status = 'interviewing';
  refreshUnknowns(profile);
  touchProfile(profile);
  return { profile, warnings };
}

function setWebsiteField<T>(
  field: { value: T; status: 'known' | 'unknown' | 'uncertain'; provenance: unknown[] },
  value: T,
  evidence: EvidenceItem,
  confidence: number,
  uncertain = false,
): void {
  setFieldValue({
    field: field as never,
    value,
    provenance: createProvenance({
      source: 'deterministic_fallback',
      evidence_ids: [evidence.id],
      confidence,
      notes: ['deterministic extraction from explicit website text/metadata'],
    }),
    uncertain,
    replace: false,
  });
}

function chooseNameEvidence(items: EvidenceItem[], rootUrl: string): EvidenceItem | null {
  const preferred = chooseFirstEvidence(items, ['meta og:site_name', 'meta application-name']);
  if (preferred) return preferred;
  const ogTitle = chooseFirstEvidence(items, ['meta og:title']);
  if (ogTitle) return ogTitle;
  const title = items.find((item) => item.kind === 'metadata' && item.label === 'page title');
  if (title) return title;

  try {
    const host = new URL(rootUrl).hostname.replace(/^www\./, '');
    const synthetic = host.split('.')[0];
    return items[0] ? { ...items[0], snippet: synthetic } : null;
  } catch {
    return null;
  }
}

function chooseFirstEvidence(items: EvidenceItem[], labels: string[]): EvidenceItem | null {
  for (const label of labels) {
    const exact = items.find((item) => item.kind === 'metadata' && item.label === label && item.snippet.trim());
    if (exact) return exact;
  }
  return null;
}

function findSentenceEvidence(items: EvidenceItem[], pattern: RegExp): { item: EvidenceItem; pattern: RegExp } | null {
  const item = items.find((candidate) => (candidate.kind === 'text' || candidate.kind === 'heading') && pattern.test(candidate.snippet));
  return item ? { item, pattern } : null;
}

function findPricingEvidence(items: EvidenceItem[]): EvidenceItem | null {
  const candidates = items.filter((item) =>
    (item.kind === 'text' || item.kind === 'metadata' || item.kind === 'heading') &&
    (/pricing|price|plans|billing/i.test(item.label) || /pricing|price|plans|billing|\$\d+|€\d+|per month|per year/i.test(item.snippet))
  );
  if (candidates.length === 0) return null;
  return candidates
    .map((item) => ({ item, score: pricingEvidenceScore(item) }))
    .sort((a, b) => b.score - a.score)[0].item;
}

function pricingEvidenceScore(item: EvidenceItem): number {
  let score = 0;
  if (/\$\d+|€\d+|(?:USD|EUR)\s*\d+/i.test(item.snippet)) score += 10;
  if (/per month|per year|\/month|\/year|monthly|yearly/i.test(item.snippet)) score += 5;
  if (/pricing|price|plans|billing/i.test(item.label)) score += 2;
  if (/pricing|price|plans|billing/i.test(item.snippet)) score += 2;
  return score;
}

function relevantSentence(text: string, pattern: RegExp, maxChars: number): string {
  const normalized = normalizeWhitespace(text);
  const match = pattern.exec(normalized);
  if (!match || match.index === undefined) return cleanSentence(normalized, maxChars);

  const matchStart = match.index;
  const matchEnd = match.index + match[0].length;
  const boundaries = ['. ', '! ', '? ']
    .map((delimiter) => normalized.lastIndexOf(delimiter, Math.max(0, matchStart - 1)))
    .filter((index) => index >= 0);
  const sentenceStart = boundaries.length > 0 ? Math.max(...boundaries) + 2 : 0;
  const nextStop = normalized.slice(matchEnd).search(/[.!?]\s/);
  const sentenceEnd = nextStop === -1 ? normalized.length : matchEnd + nextStop + 1;
  const sentence = normalized.slice(sentenceStart, sentenceEnd).trim();
  if (sentence.length >= 24 && sentence.length <= maxChars) return sentence;

  const contextBefore = Math.floor(maxChars * 0.35);
  const start = Math.max(0, matchStart - contextBefore);
  const end = Math.min(normalized.length, matchStart + (maxChars - Math.min(contextBefore, matchStart)));
  const prefix = start > 0 ? '…' : '';
  const suffix = end < normalized.length ? '…' : '';
  return cleanSentence(`${prefix}${normalized.slice(start, end).trim()}${suffix}`, maxChars + 2);
}

function cleanSentence(text: string, maxChars: number): string {
  const normalized = normalizeWhitespace(text).replace(/^[-–—\s]+/, '');
  return normalized.length > maxChars ? `${normalized.slice(0, maxChars - 1)}…` : normalized;
}

function cleanName(text: string): string {
  const firstPart = normalizeWhitespace(text)
    .split(/\s+[|·]\s+|\s+[—–]\s+|\s+-\s+|\s+:\s+/)
    .map((part) => part.trim())
    .filter(Boolean)[0] ?? text;
  return firstPart.slice(0, 120);
}

function inferSegment(text: string): TargetCustomer['segment'] {
  const lower = text.toLowerCase();
  const matches = new Set<string>();
  if (/ai-native compan|ai builder|saas founder|small team|lean team/.test(lower)) matches.add('smb');
  if (/developers?|engineers?|api\b/.test(lower)) matches.add('developers');
  if (/small business|smb|startup|founder|merchant|creator/.test(lower)) matches.add('smb');
  if (/enterprise|large compan|organization/.test(lower)) matches.add('enterprise');
  if (/consumer|individual|people|everyone/.test(lower)) matches.add('consumer');
  if (matches.size > 1) return 'mixed';
  const first = Array.from(matches)[0];
  return (first ?? null) as TargetCustomer['segment'];
}
