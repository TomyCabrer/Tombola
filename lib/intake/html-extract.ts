import { normalizeWhitespace } from '../contracts/validation.ts';
import type { PageLink } from '../contracts/intake.ts';

export interface ParsedHtmlPage {
  title: string | null;
  meta: Record<string, string>;
  headings: {
    h1: string[];
    h2: string[];
    h3: string[];
  };
  links: PageLink[];
  text: string;
}

const HTML_TAG_RE = /<[^>]+>/g;

export function parseHtmlPage(html: string, pageUrl: string, options: { maxTextChars?: number } = {}): ParsedHtmlPage {
  const maxTextChars = options.maxTextChars ?? 30_000;
  const title = extractTitle(html);
  const meta = extractMeta(html);
  const headings = extractHeadings(html);
  const links = extractLinks(html, pageUrl);
  let text = htmlToText(html);
  if (text.length > maxTextChars) {
    text = `${text.slice(0, maxTextChars)}…`;
  }

  return {
    title,
    meta,
    headings,
    links,
    text,
  };
}

export function extractTitle(html: string): string | null {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return null;
  const title = normalizeWhitespace(decodeEntities(stripTags(match[1])));
  return title || null;
}

export function extractMeta(html: string): Record<string, string> {
  const meta: Record<string, string> = {};
  const tagRe = /<meta\b[^>]*>/gi;
  for (const match of html.matchAll(tagRe)) {
    const attrs = parseAttributes(match[0]);
    const key = (attrs.name ?? attrs.property ?? attrs['http-equiv'] ?? '').toLowerCase();
    const content = attrs.content;
    if (!key || !content) continue;
    meta[key] = normalizeWhitespace(decodeEntities(content)).slice(0, 1200);
  }
  return meta;
}

export function extractHeadings(html: string): { h1: string[]; h2: string[]; h3: string[] } {
  const headings = {
    h1: [] as string[],
    h2: [] as string[],
    h3: [] as string[],
  };

  const headingRe = /<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  for (const match of html.matchAll(headingRe)) {
    const level = `h${match[1]}` as 'h1' | 'h2' | 'h3';
    const text = normalizeWhitespace(decodeEntities(stripTags(match[2])));
    if (text && headings[level].length < 30 && !headings[level].includes(text)) {
      headings[level].push(text.slice(0, 300));
    }
  }
  return headings;
}

export function extractLinks(html: string, pageUrl: string): PageLink[] {
  const links: PageLink[] = [];
  const seen = new Set<string>();
  let base: URL;
  try {
    base = new URL(pageUrl);
  } catch {
    return links;
  }

  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(anchorRe)) {
    const attrs = parseAttributes(`<a ${match[1]}>`);
    const rawHref = attrs.href;
    if (!rawHref || rawHref.startsWith('#')) continue;
    if (/^(javascript|data|mailto|tel):/i.test(rawHref.trim())) continue;

    let resolved: URL;
    try {
      resolved = new URL(rawHref, base);
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(resolved.protocol)) continue;
    resolved.hash = '';
    const href = resolved.toString();
    if (seen.has(href)) continue;
    seen.add(href);

    const text = normalizeWhitespace(decodeEntities(stripTags(match[2]))).slice(0, 240);
    links.push({
      text,
      href,
      same_origin: resolved.origin === base.origin,
    });
    if (links.length >= 250) break;
  }
  return links;
}

export function htmlToText(html: string): string {
  const withoutNoise = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const withLineBreaks = withoutNoise
    .replace(/<\/(?:p|div|section|article|header|footer|main|aside|li|ul|ol|h[1-6]|tr|table|blockquote|br)>/gi, '\n')
    .replace(/<br\b[^>]*\/?>/gi, '\n');

  return decodeEntities(stripTags(withLineBreaks))
    .replace(/\r/g, '\n')
    .replace(/[\t ]+/g, ' ')
    .replace(/\n[\t ]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

export function stripTags(input: string): string {
  return input.replace(HTML_TAG_RE, ' ');
}

export function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_:][A-Za-z0-9_:.:-]*)\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+)/g;
  for (const match of tag.matchAll(attrRe)) {
    const key = match[1].toLowerCase();
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    attrs[key] = decodeEntities(value);
  }
  return attrs;
}

export function decodeEntities(input: string): string {
  return input
    .replace(/&(#x?[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]+);/g, (whole, entity) => {
      const lower = String(entity).toLowerCase();
      if (lower.startsWith('#x')) {
        const code = Number.parseInt(lower.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      if (lower.startsWith('#')) {
        const code = Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      const named: Record<string, string> = {
        amp: '&',
        lt: '<',
        gt: '>',
        quot: '"',
        apos: "'",
        nbsp: ' ',
        ndash: '–',
        mdash: '—',
        lsquo: '‘',
        rsquo: '’',
        ldquo: '“',
        rdquo: '”',
        hellip: '…',
        copy: '©',
        reg: '®',
        trade: '™',
      };
      return named[lower] ?? whole;
    });
}
