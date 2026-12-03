import test from 'node:test';
import assert from 'node:assert/strict';
import { deterministicExtractProfile } from '../lib/intake/deterministic-extract.ts';
import { loadFixtureBundle } from './fixture-utils.ts';

test('deterministic extraction produces a partial evidence-backed profile', async () => {
  const bundle = await loadFixtureBundle();
  const { profile } = deterministicExtractProfile(bundle);

  assert.equal(profile.fields.name.value, 'LedgerLens');
  assert.equal(profile.fields.name.status, 'known');
  assert.ok(profile.fields.name.provenance[0].evidence_ids.length > 0);
  assert.match(profile.fields.one_liner.value ?? '', /cloud and AI spend/);
  assert.match(profile.fields.problem.value ?? '', /struggle to understand/);
  assert.equal(profile.fields.problem.status, 'uncertain');
  assert.equal(profile.fields.target_customer.value.segment, 'smb');
  assert.match(profile.fields.pricing_signal.value ?? '', /\$49 per month/);
  assert.ok(profile.unknowns.includes('unit_costs'));
  assert.ok(profile.unknowns.includes('market_size_expectation'));
});
