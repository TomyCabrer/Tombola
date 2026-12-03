import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyProfile } from '../lib/contracts/profile.ts';
import { handleConfirmationDecisionRequest, handleFounderAnswersRequest, handleWebsiteIntakeRequest } from '../lib/server/api-adapter.ts';

test('website intake adapter rejects malformed requests before fetching', async () => {
  const result = await handleWebsiteIntakeRequest({ url: '' });
  assert.equal(result.status, 400);
  assert.match(String((result.body as { error?: { message?: string } }).error?.message), /url/);
});

test('founder answers adapter merges valid answers', () => {
  const profile = createEmptyProfile('https://example.com');
  const result = handleFounderAnswersRequest({
    profile,
    answers: [{ field: 'problem', answer: 'Founders do not know how to price AI products.' }],
  });
  assert.equal(result.status, 200);
  const body = result.body as { profile: typeof profile };
  assert.equal(body.profile.fields.problem.value, 'Founders do not know how to price AI products.');
});

test('confirmation adapter confirms explicitly', () => {
  const profile = createEmptyProfile('https://example.com');
  const result = handleConfirmationDecisionRequest({
    profile,
    decision: { type: 'confirm' },
  });
  assert.equal(result.status, 200);
  const body = result.body as { profile: typeof profile };
  assert.equal(body.profile.status, 'confirmed');
});
