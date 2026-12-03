#!/usr/bin/env node
/* Generate a Keenable input bundle with Qwen/LM Studio query expansion. */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buildResearchInput } from '../lib/research/planner.mjs';
import { renderBrief } from '../lib/research/brief.mjs';
import { LMStudioLLMProvider, checkLMStudioAvailability } from '../lib/llm/provider.ts';
import { extractJsonObject } from '../lib/contracts/validation.ts';

const [profilePath, outputDir] = process.argv.slice(2);
if (!profilePath || !outputDir) {
  console.error('Usage: node scripts/qwen-keenable-input.mjs PROFILE.json OUTPUT_DIR');
  process.exit(2);
}

const availability = await checkLMStudioAvailability();
if (!availability.available) {
  throw new Error(`Qwen/LM Studio is not available: ${availability.error ?? 'unknown error'}`);
}
if (!availability.models.includes('qwen3.5-9b-mlx')) {
  console.warn(`Warning: qwen3.5-9b-mlx is not listed by LM Studio. Available models: ${availability.models.join(', ')}`);
}

const provider = new LMStudioLLMProvider({ model: 'qwen3.5-9b-mlx' });
const profile = JSON.parse(await readFile(profilePath, 'utf8'));


function augmentedRequest(request) {
  const [system, ...rest] = request.messages;
  return {
    ...request,
    messages: [
      {
        ...system,
        content: system.content + ' Hard anchor rules: candidate_* anchors may only be used for direct or pricing. Every suggestion without a candidate_* anchor must include at least one of solution, one_liner, problem, or current_alternative. Never invent anchor IDs. Return at most one useful suggestion per family unless alternatives are clearly complementary.',
      },
      ...rest,
    ],
  };
}

function sanitizeExpansion(payload, request) {
  if (!payload || !Array.isArray(payload.suggestions)) return { suggestions: [] };
  let requestData = { intents: {}, anchors: [] };
  try {
    requestData = JSON.parse(request.messages[request.messages.length - 1].content);
  } catch {
    // The planner will perform the authoritative validation; this is only a best-effort sanitizer.
  }
  const validAnchors = new Set((requestData.anchors ?? []).map((anchor) => anchor.id));
  const coreFallback = ['solution', 'one_liner', 'problem', 'current_alternative'].find((id) => validAnchors.has(id));
  const seen = new Set();
  const suggestions = [];

  for (const suggestion of payload.suggestions.slice(0, 12)) {
    if (!suggestion || typeof suggestion !== 'object') continue;
    const family = suggestion.family;
    const intent = suggestion.intent;
    if (!Array.isArray(requestData.intents?.[family]) || !requestData.intents[family].includes(intent)) continue;
    if (!Array.isArray(suggestion.anchor_ids)) continue;

    let ids = [...new Set(suggestion.anchor_ids.filter((id) => validAnchors.has(id)))].slice(0, 3);
    if (ids.length === 0) continue;
    const usesCandidate = ids.some((id) => id.startsWith('candidate_'));
    if (usesCandidate && !['direct', 'pricing'].includes(family)) continue;
    if (!usesCandidate && !ids.some((id) => ['solution', 'one_liner', 'problem', 'current_alternative'].includes(id))) {
      if (!coreFallback) continue;
      if (ids.length >= 3) continue;
      ids = [coreFallback, ...ids];
    }

    const key = `${family}\0${intent}\0${ids.join('\0')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    suggestions.push({ family, intent, anchor_ids: ids });
  }
  return { suggestions };
}

let rawQwenOutput = '';
let normalizedExpansion = null;
let qwenError = null;

async function qwenComplete(request) {
  try {
    const constrainedRequest = augmentedRequest(request);
    const result = await provider.complete(constrainedRequest);
    rawQwenOutput = result.text;
    let parsed = extractJsonObject(result.text);
    if (Array.isArray(parsed)) parsed = { suggestions: parsed };
    if (!parsed) throw new Error('Qwen did not return a parseable JSON object');
    normalizedExpansion = sanitizeExpansion(parsed, constrainedRequest);
    if (!normalizedExpansion.suggestions.length) throw new Error('Qwen returned no anchor-valid research suggestions');
    return { ...result, text: JSON.stringify(normalizedExpansion) };
  } catch (error) {
    qwenError = error instanceof Error ? error.message : String(error);
    throw error;
  }
}


function renderOperatorPackage(bundle) {
  const { plan, queries } = bundle;
  const subject = plan.subject.name?.text ?? plan.profile_id;
  const lines = [
    `# Keenable search package — ${subject}`,
    '',
    `Plan: \`${bundle.plan_id}\` · Profile: \`${plan.profile_id}\` · Expansion: \`${bundle.expansion_status}\``,
    '',
    '## What this is',
    '',
    'This is a ready-to-run market-research package generated from a confirmed founder profile. Qwen selected additional valid query combinations, but every search remains anchored to founder-provided facts; unsupported model claims must not be added.',
    '',
    '## Research subject',
    '',
  ];
  for (const anchor of plan.anchors) {
    lines.push(`- **${anchor.id}**: ${anchor.text}`);
  }
  lines.push(
    '',
    'Exclude the founder\'s own product from competitor counts.',
    '',
    '## Budget and evidence rules',
    '',
    `- Run at most **${plan.budget.max_searches} searches**.`,
    `- Keep **${plan.budget.reserved_followups} searches in reserve** for follow-ups.`,
    `- Review up to **${plan.budget.results_per_search} results per search**.`,
    `- Fetch at most **${plan.budget.max_fetches} pages** total.`,
    '- For every claim, capture URL, publisher, exact supporting excerpt, and access date.',
    '- If a fact is missing, write `unknown`; do not infer it.',
    '- Preserve conflicting evidence separately instead of averaging or choosing silently.',
    '',
    '## Copy/paste search tasks',
    ''
  );
  for (const query of queries) {
    const objective = plan.objectives.find((item) => item.family === query.family);
    lines.push(
      `### ${query.id} — ${query.search.query}`,
      '',
      `- Family: **${query.family}**`,
      `- Origin: **${query.origin}**`,
      `- Purpose: ${query.purpose}`,
      `- Extract: ${objective?.extraction ?? query.fetch_prompt}`,
      `- Anchors: ${query.anchor_ids.join(', ')}`,
      ''
    );
  }
  lines.push(
    '## Coverage checklist',
    ''
  );
  for (const criterion of plan.coverage.criteria) {
    lines.push(`- [ ] **${criterion.minimum} × ${criterion.distinct_by.replaceAll('_', ' ')}** — ${criterion.qualifies}`);
  }
  lines.push(
    '',
    '## Evidence capture format',
    '',
    'Return evidence in this structure, either as a table or JSON:',
    '',
    '```json',
    '{',
    '  "query_id": "q01",',
    '  "family": "direct",',
    '  "claim": "exact factual claim supported by the page",',
    '  "source_url": "https://example.com/pricing",',
    '  "publisher": "site or publisher name",',
    '  "excerpt": "exact copied supporting text",',
    '  "accessed_at": "YYYY-MM-DD",',
    '  "status": "verified|unknown|rejected",',
    '  "notes": "conflict, duplication, quote-only pricing, or scope caveat"',
    '}',
    '```',
    '',
    '## Follow-up policy',
    '',
    plan.execution.followup_policy,
    '',
    plan.execution.exhaustion_policy,
    '',
    '## Machine-readable file',
    '',
    'Use `keenable-input.json` when importing into tooling. Keep the query IDs unchanged so evidence can be joined back to the plan.',
    ''
  );
  return lines.join('\n');
}

const { plan, bundle } = await buildResearchInput(profile, { complete: qwenComplete });
const out = resolve(outputDir);
await mkdir(out, { recursive: true });

await writeFile(join(out, 'profile.json'), JSON.stringify(profile, null, 2) + '\n');
await writeFile(join(out, 'research-plan.json'), JSON.stringify(plan, null, 2) + '\n');
await writeFile(join(out, 'keenable-input.json'), JSON.stringify(bundle, null, 2) + '\n');
await writeFile(join(out, 'brief.md'), renderBrief(bundle));
await writeFile(join(out, 'keenable-search-package.md'), renderOperatorPackage(bundle));
await writeFile(join(out, 'qwen-raw-output.txt'), rawQwenOutput);
await writeFile(join(out, 'qwen-suggestions.json'), JSON.stringify(normalizedExpansion, null, 2) + '\n');
await writeFile(join(out, 'qwen-run.json'), JSON.stringify({
  generated_at: new Date().toISOString(),
  provider: 'lmstudio',
  model: 'qwen3.5-9b-mlx',
  profile: resolve(profilePath),
  expansion_status: bundle.expansion_status,
  qwen_error: qwenError,
  query_count: bundle.queries.length,
  llm_expansion_queries: bundle.queries.filter((query) => query.origin === 'llm_expansion').length,
}, null, 2) + '\n');

console.log(JSON.stringify({
  output_dir: out,
  expansion_status: bundle.expansion_status,
  query_count: bundle.queries.length,
  llm_expansion_queries: bundle.queries.filter((query) => query.origin === 'llm_expansion').length,
  plan_id: bundle.plan_id,
  qwen_error: qwenError,
}, null, 2));
