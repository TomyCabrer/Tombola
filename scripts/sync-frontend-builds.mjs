#!/usr/bin/env node
/* Operator helper for the agent/sync-frontend-builds lane. See docs/SYNC-LANE.md.

   node scripts/sync-frontend-builds.mjs            drift report (same data as npm run sync:lanes)
   node scripts/sync-frontend-builds.mjs --apply    merge the input lanes that have new commits
   node scripts/sync-frontend-builds.mjs --verify   run the lane verification suite
   Flags: --no-fetch skips the git fetch, --skip-build skips next build in --verify.

   The script never pushes. Pushing is the operator's explicit final step. */

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const APPLY = process.argv.includes('--apply');
const VERIFY = process.argv.includes('--verify');
const SKIP_BUILD = process.argv.includes('--skip-build');
const NO_FETCH = process.argv.includes('--no-fetch');

/* Merge order matters: the integration line usually already contains the other
   lanes, so merging it first turns the rest into no-ops. Vlad is never merged
   here: his branch is selectively ported, see docs/SYNC-LANE.md. */
const MERGE_ORDER = ['agent/integration-block-a', 'agent/claude-frontend-motion', 'block-b-research'];

const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const run = (cmd, args) => {
  console.log(`\n$ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { stdio: 'inherit' });
};
const refExists = (ref) => {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', ref], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
};
const isAncestor = (a, b) => {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
};
const resolveRef = (branch) => {
  const remote = `origin/${branch}`;
  if (refExists(branch) && refExists(remote)) {
    if (isAncestor(branch, remote)) return remote;
    return branch;
  }
  return refExists(branch) ? branch : remote;
};
const missingCount = (ref) => Number(git(['rev-list', '--count', `HEAD..${ref}`]));

if (!NO_FETCH) {
  execFileSync('git', ['fetch', 'origin', '--prune'], { stdio: 'pipe' });
}

const branch = git(['branch', '--show-current']);
if (branch !== 'agent/sync-frontend-builds') {
  console.log(`note: running on ${branch}, not agent/sync-frontend-builds — the procedure is the same either way`);
}

if (!APPLY && !VERIFY) {
  /* sync-lanes exits 2 when lanes are stale; that is information, not a failure. */
  spawnSync('node', ['scripts/sync-lanes.mjs', ...(NO_FETCH ? ['--no-fetch'] : [])], { stdio: 'inherit' });
  console.log('\nnext steps: --apply merges input lanes, then port Vlad selectively (docs/SYNC-LANE.md), then --verify, then push');
  process.exit(0);
}

if (APPLY) {
  if (git(['status', '--porcelain'])) {
    console.error('working tree is not clean — commit or stash before merging lanes');
    process.exit(1);
  }
  for (const laneBranch of MERGE_ORDER) {
    const ref = resolveRef(laneBranch);
    const count = missingCount(ref);
    if (count === 0) {
      console.log(`${laneBranch}: nothing to merge`);
      continue;
    }
    console.log(`${laneBranch}: merging ${count} commit${count === 1 ? '' : 's'} from ${ref}`);
    try {
      run('git', ['merge', '--no-edit', ref]);
    } catch {
      console.error(`\nmerge of ${ref} stopped with conflicts. Resolve them, then:`);
      console.error('  git add -A && git commit --no-edit');
      console.error('  node scripts/sync-frontend-builds.mjs --apply --no-fetch   # continue with the remaining lanes');
      process.exit(1);
    }
  }
  /* The checkpoint lives in scripts/sync-lanes.mjs as the single source of truth. */
  const lanesSource = readFileSync('scripts/sync-lanes.mjs', 'utf8');
  const checkpointMatch = lanesSource.match(/checkpoint:\s*'([0-9a-f]{40})'/);
  if (!checkpointMatch) {
    console.error('could not find the Vlad checkpoint in scripts/sync-lanes.mjs — keeping it in one place is the point');
    process.exit(1);
  }
  const vladRef = resolveRef('vlad');
  const vladPending = git(['log', '--oneline', checkpointMatch[1] + '..' + vladRef]);
  if (vladPending) {
    console.log(`\nVlad Block C: commits past the port checkpoint — port them selectively, do not merge:`);
    console.log(vladPending.split('\n').map((line) => `  ${line}`).join('\n'));
    console.log('  procedure: docs/SYNC-LANE.md, then move the checkpoint in scripts/sync-lanes.mjs');
  }
  console.log('\nmerges done. Run: node scripts/sync-frontend-builds.mjs --verify');
}

if (VERIFY) {
  if (!existsSync('node_modules')) {
    console.error('node_modules missing in this worktree. Bootstrap once with:');
    console.error('  npm ci && npm run research:setup');
    process.exit(1);
  }
  const steps = [
    ['npm', ['run', 'typecheck']],
    ['node', ['--test', 'tests/*.test.ts']],
    ['node', ['--test', 'lib/research/*.test.mjs']],
    ['node', ['--test', 'qa/harness.test.mjs']],
  ];
  if (existsSync('research/node_modules')) {
    steps.push(['npm', ['run', 'research:typecheck']], ['npm', ['run', 'research:test']]);
  } else {
    console.log('research/node_modules missing — skipping Block B checks, run npm run research:setup');
  }
  if (!SKIP_BUILD) steps.push(['npm', ['run', 'build']]);
  for (const [cmd, args] of steps) {
    try {
      run(cmd, args);
    } catch {
      console.error(`\nverification failed at: ${cmd} ${args.join(' ')} — do not push until this passes`);
      process.exit(1);
    }
  }
  console.log('\nverification passed. If the lane is ready to share:');
  console.log('  git push -u origin agent/sync-frontend-builds');
}
