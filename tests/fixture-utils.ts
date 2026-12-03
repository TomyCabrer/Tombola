import { readFile } from 'node:fs/promises';
import type { EvidenceBundle, FetchedPage } from '../lib/contracts/intake.ts';
import { nowIso } from '../lib/contracts/profile.ts';
import { parseHtmlPage } from '../lib/intake/html-extract.ts';
import { buildEvidenceBundle } from '../lib/intake/evidence.ts';

export async function loadFixtureBundle(): Promise<EvidenceBundle> {
  const html = await readFile(new URL('../fixtures/founder-site.html', import.meta.url), 'utf8');
  return bundleFromHtml(html, 'https://ledgerlens.test');
}

export function bundleFromHtml(html: string, url: string): EvidenceBundle {
  const parsed = parseHtmlPage(html, url);
  const page: FetchedPage = {
    requested_url: url,
    final_url: url,
    status: 200,
    content_type: 'text/html; charset=utf-8',
    title: parsed.title,
    meta: parsed.meta,
    headings: parsed.headings,
    links: parsed.links,
    text_excerpt: parsed.text,
    text_length: parsed.text.length,
    fetched_at: nowIso(),
  };
  return buildEvidenceBundle({
    rootUrl: url,
    pages: [page],
    warnings: [],
    bytesRead: new TextEncoder().encode(html).byteLength,
  });
}
