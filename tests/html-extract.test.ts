import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseHtmlPage } from '../lib/intake/html-extract.ts';

test('parseHtmlPage extracts metadata, headings, links, and visible text', async () => {
  const html = await readFile(new URL('../fixtures/founder-site.html', import.meta.url), 'utf8');
  const parsed = parseHtmlPage(html, 'https://ledgerlens.test');

  assert.equal(parsed.title, 'LedgerLens — Spend intelligence for seed-stage startups');
  assert.equal(parsed.meta.description, 'LedgerLens helps seed-stage startups understand cloud and AI spend before runway is wasted.');
  assert.equal(parsed.meta['og:site_name'], 'LedgerLens');
  assert.ok(parsed.headings.h1.includes('Spend intelligence for seed-stage startups'));
  assert.ok(parsed.headings.h2.includes('Pricing'));
  assert.ok(parsed.links.some((link) => link.href === 'https://ledgerlens.test/pricing' && link.same_origin));
  assert.ok(parsed.links.some((link) => link.href === 'https://external.example/partner' && !link.same_origin));
  assert.match(parsed.text, /struggle to understand/);
  assert.doesNotMatch(parsed.text, /window\.tracking/);
});
