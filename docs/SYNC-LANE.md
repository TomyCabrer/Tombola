# Sync lane: `agent/sync-frontend-builds`

Last updated: 2026-12-03 · Branch: `agent/sync-frontend-builds`

## What this lane is

The shared publication line where the **frontend** and the **product builds** meet on GitHub, so every agent can sync its own lane against the combined state with a plain `git fetch`.

It exists because the integration line `agent/integration-block-a` develops locally and is often ahead of what is pushed; agents on other machines cannot sync with work they cannot see. This lane is the opposite arrangement: nothing lives here unless it is pushed.

## Rules of the lane

1. **No feature development here.** Features belong in the owning lanes (frontend in `agent/claude-frontend-motion`, research in `block-b-research`, product/Creem in `vlad`, integration in `agent/integration-block-a`). This lane only merges, ports, verifies and publishes.
2. **Push is the deliverable.** A sync is not done when the merges are done — it is done when `origin/agent/sync-frontend-builds` has them. Unpushed sync work helps nobody.
3. **Never force-push.** Other agents build on this ref; rewriting it breaks their bases.
4. **Never merge `origin/vlad` wholesale** — his branch carries a conflicting Next scaffold. Port selectively and move the checkpoint (below).
5. The lane is operated by whichever agent the coordinator prompts into it. Ownership questions go to the coordinator, not to individual judgment.

## Input lanes

| Input | Ref | How it enters this lane |
|-------|-----|-------------------------|
| Integration line (frontend + product builds) | `agent/integration-block-a` | merge — it is this lane's upstream base |
| Claude frontend/project agent | `agent/claude-frontend-motion` | merge |
| Block B research | `block-b-research` | merge |
| Vlad Block C (Creem products/checkout) | `vlad` | selective port only, tracked by checkpoint |

Lane refs resolve to the local branch when it exists and is not behind GitHub, because lanes develop locally and synchronize through GitHub.

## The sync loop

```bash
cd helsi-hack-sync   # the sync worktree, or a fresh clone

node scripts/sync-frontend-builds.mjs           # 1. drift report: what is each input ahead by
node scripts/sync-frontend-builds.mjs --apply   # 2. merge integration → frontend → block-b, stopping on conflict
node scripts/sync-frontend-builds.mjs --verify  # 4. typecheck, tests, build
git push origin agent/sync-frontend-builds      # 5. publish — the actual deliverable
```

Step 3 is the selective Vlad port when the drift report shows commits past the checkpoint — see below. `--apply` refuses to run on a dirty tree; commit or stash first. If a merge stops on conflicts, resolve them (keep both feature sets; when scaffold files conflict, the integration line's structure wins), then `git add -A && git commit --no-edit` and re-run `--apply --no-fetch` to continue with the remaining lanes.

`npm run sync:lanes` still works everywhere and now also reports this lane's unpushed commits, so the operator remembers step 5.

## The Vlad checkpoint

`scripts/sync-lanes.mjs` tracks Vlad's lane with a manual checkpoint because his work is selectively ported rather than merged. Move it only when you have verified the port, not assumed it:

1. `git show <vlad-commit> --stat` — the files his commit changed.
2. Compare with the port commit on this line (`git log --oneline --grep="port" -i`, or read the integration lane's port commits — their messages name what they carry).
3. The port is complete when every behavioral change in his commit is represented on this line, adapted to this repository's scaffold. Identical file stats are strong evidence; the port commit message stating what it carries is required evidence.
4. Then move `checkpoint` in `scripts/sync-lanes.mjs` forward and say what you verified in the commit message.

**Known state at lane creation:** the checkpoint stands at `73b1cf5` — the integration line verified and recorded the Lovable lifecycle port in `6f8457d` (with regression tests in `tests/lovable-lifecycle.test.ts`), and this lane carries that verification through its first merge.

## Verification floor before pushing

`--verify` runs, in order: `npm run typecheck`, `node --test tests/*.test.ts`, `node --test lib/research/*.test.mjs`, `node --test qa/harness.test.mjs`, the Block B package typecheck+tests when `research/node_modules` exists, and `npm run build` (skippable with `--skip-build` only when time-critical and the merge touched nothing under `app/` or `components/`).

First time in a fresh worktree: `npm ci && npm run research:setup`.

## Relationship to the other lines

```text
vlad ────────────────┐  (selective port, checkpointed)
block-b-research ────┤
claude-frontend ─────┤
integration-block-a ─┴─► agent/sync-frontend-builds ──► GitHub ──► agents sync their lanes
```

This lane never flows back into the input lanes wholesale. If an input lane wants the synced state it merges or rebases from this ref itself — that is the lane owner's choice, not this lane's.
