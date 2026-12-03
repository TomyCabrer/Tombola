#!/usr/bin/env node
/* Fetch and report which upstream team lanes have commits not yet integrated.
   Lane refs resolve to the local branch when it exists and is not behind the
   GitHub ref, because lanes develop locally and synchronize through GitHub. */

import { execFileSync } from 'node:child_process';

const LANES = [
  { name: 'Integration line (frontend + product builds)', branch: 'agent/integration-block-a' },
  { name: 'Claude frontend/project agent', branch: 'agent/claude-frontend-motion' },
  { name: 'Block B research', branch: 'block-b-research' },
  {
    name: 'Vlad Block C',
    branch: 'vlad',
    // Vlad is selectively ported rather than merged because his branch carries a
    // conflicting scaffold. Move this checkpoint forward after each selective port.
    checkpoint: '73b1cf52a9caefe7923040687b597300ff2975a0',
  },
];

const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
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

/* Prefer the local lane branch when it is ahead of (or diverged from) GitHub;
   otherwise use the GitHub ref so machines without local lane branches work. */
const resolveRef = (branch) => {
  const remote = `origin/${branch}`;
  if (refExists(branch) && refExists(remote)) {
    if (isAncestor(branch, remote)) return remote;
    return branch;
  }
  return refExists(branch) ? branch : remote;
};

if (!process.argv.includes('--no-fetch')) {
  execFileSync('git', ['fetch', 'origin', '--prune'], { stdio: 'pipe' });
}

const head = git(['rev-parse', '--short', 'HEAD']);
const branch = git(['branch', '--show-current']);
console.log(`integration: ${branch} @ ${head}\n`);

let stale = 0;
for (const lane of LANES) {
  const ref = resolveRef(lane.branch);
  const range = lane.checkpoint ? `${lane.checkpoint}..${ref}` : `HEAD..${ref}`;
  const count = Number(git(['rev-list', '--count', range]));
  const latest = git(['log', '-1', '--format=%h %ci %s', ref]);
  console.log(`${lane.name}: ${count === 0 ? 'up to date' : `${count} new commit${count === 1 ? '' : 's'}`}`);
  console.log(`  latest: ${latest} (${ref})`);
  if (count > 0) {
    stale += count;
    const commits = git(['log', '--oneline', '--max-count=8', range]);
    console.log(commits.split('\n').map((line) => `  ${line}`).join('\n'));
  }
}

const upstream = `origin/${branch}`;
if (refExists(upstream)) {
  const unpushed = Number(git(['rev-list', '--count', `${upstream}..HEAD`]));
  if (unpushed > 0) {
    console.log(`\nthis branch: ${unpushed} unpushed commit${unpushed === 1 ? '' : 's'} — agents cannot sync with them until you push`);
  }
} else {
  console.log(`\nthis branch: not on GitHub yet — push it so agents can sync with it`);
}

if (stale) process.exitCode = 2;
