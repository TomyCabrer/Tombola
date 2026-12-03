import type { FetchedPage, PageLink, EvidenceBundle } from '../contracts/intake.ts';
import { nowIso } from '../contracts/profile.ts';
import { parseHtmlPage } from './html-extract.ts';
import { fetchPublicPage } from './safe-fetch.ts';
import { buildEvidenceBundle, keyLinkScore } from './evidence.ts';

export interface FetchWebsiteOptions {
  maxPages?: number;
  maxBytesPerPage?: number;
  timeoutMs?: number;
  includeKeyPages?: boolean;
}

export async function fetchWebsiteEvidence(rootUrl: string, options: FetchWebsiteOptions = {}): Promise<EvidenceBundle> {
  const maxPages = Math.max(1, Math.min(options.maxPages ?? 3, 5));
  const includeKeyPages = options.includeKeyPages ?? true;
  const pages: FetchedPage[] = [];
  const warnings: string[] = [];
  let bytesRead = 0;

  const root = await fetchOnePage(rootUrl, rootUrl, options);
  pages.push(root.page);
  bytesRead += root.bytesRead;
  if (root.error) warnings.push(`root page fetch failed: ${root.error}`);

  if (!root.error && includeKeyPages && maxPages > 1) {
    const keyLinks = selectKeyPageLinks(root.page.links, root.page.final_url, maxPages - 1);
    for (const link of keyLinks) {
      const result = await fetchOnePage(link.href, link.href, options);
      pages.push(result.page);
      bytesRead += result.bytesRead;
      if (result.error) warnings.push(`key page fetch failed for ${link.href}: ${result.error}`);
    }
  }

  return buildEvidenceBundle({
    rootUrl,
    pages,
    warnings,
    bytesRead,
  });
}

async function fetchOnePage(
  requestedUrl: string,
  evidenceUrl: string,
  options: FetchWebsiteOptions,
): Promise<{ page: FetchedPage; bytesRead: number; error?: string }> {
  try {
    const result = await fetchPublicPage(requestedUrl, {
      timeoutMs: options.timeoutMs ?? 12_000,
      maxBytes: options.maxBytesPerPage ?? 1_200_000,
      maxRedirects: 5,
    });
    const parsed = parseHtmlPage(result.body, result.final_url, { maxTextChars: 30_000 });
    return {
      bytesRead: result.bytes_read,
      page: {
        requested_url: requestedUrl,
        final_url: result.final_url,
        status: result.status,
        content_type: result.content_type,
        title: parsed.title,
        meta: parsed.meta,
        headings: parsed.headings,
        links: parsed.links,
        text_excerpt: parsed.text.slice(0, 20_000),
        text_length: parsed.text.length,
        fetched_at: nowIso(),
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      bytesRead: 0,
      error: message,
      page: errorPage(requestedUrl, evidenceUrl, message),
    };
  }
}

export function selectKeyPageLinks(links: PageLink[], rootFinalUrl: string, limit: number): PageLink[] {
  let root: URL;
  try {
    root = new URL(rootFinalUrl);
  } catch {
    return [];
  }

  const rootKey = normalizedUrlKey(root.toString());
  const seen = new Set<string>();
  if (rootKey) seen.add(rootKey);
  return links
    .filter((link) => link.same_origin)
    .map((link) => ({ link, score: keyLinkScore(link) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.link.href.localeCompare(b.link.href))
    .filter((entry) => {
      const key = normalizedUrlKey(entry.link.href);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, Math.max(0, limit))
    .map((entry) => entry.link);
}

function normalizedUrlKey(url: string): string | null {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    const path = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.origin.toLowerCase()}${path}${parsed.search}`;
  } catch {
    return null;
  }
}

function errorPage(requestedUrl: string, finalUrl: string, message: string): FetchedPage {
  return {
    requested_url: requestedUrl,
    final_url: finalUrl,
    status: 0,
    content_type: '',
    title: null,
    meta: {},
    headings: { h1: [], h2: [], h3: [] },
    links: [],
    text_excerpt: '',
    text_length: 0,
    fetched_at: nowIso(),
    error: message,
  };
}
