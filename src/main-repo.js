'use strict';

const { fetchAll } = require('./git');
const checks = require('./checks');
const merge = require('./merge');

/**
 * Processes the top-level repo per SPEC 처리 순서 1–3 + 5. Unlike a submodule, the main repo
 * never does step 4 (branch switch) — it updates whatever branch it's currently on.
 *
 * A detached HEAD at the top level is an edge case (a user-initiated state, not the normal
 * baseline a submodule clone leaves you in) with no branch to check push status of or merge
 * against; mirrors the bash reference's behavior of warning and proceeding as-is rather than
 * treating it as an error.
 *
 * `isDirty` alone can't tell apart two states `git status` reports identically: an ordinary
 * uncommitted edit, and a submodule whose checked-out commit merely differs from what this repo's
 * index records (itself otherwise clean) — the latter is exactly what a normal fast-forward
 * against `upstream` is about to update anyway, so stopping on it needlessly hands back "commit or
 * stash" advice that doesn't apply. This is safe only when *nothing* else is dirty and the branch
 * is itself safe to update: `dirtyEntries.real` catches the former, `safety.safe` the latter
 * (`assessBranchSafety` doesn't mutate anything, so computing it before the dirty gate costs
 * nothing).
 */
function processMainRepo(cwd, { dryRun = false } = {}) {
  fetchAll(cwd);

  const dirtyEntries = checks.classifyDirtyEntries(cwd);
  const safety = checks.assessBranchSafety(cwd);

  if (dirtyEntries.pointerDrift.length > 0 || dirtyEntries.real.length > 0) {
    const bypassable = dirtyEntries.real.length === 0
      && safety.safe
      && checks.wouldResolveDrift(cwd, safety.upstream, dirtyEntries.pointerDrift);

    if (!bypassable) {
      return { ok: false, reason: 'dirty', detail: checks.getDirtyStatus(cwd) };
    }
  }

  if (safety.detached) {
    return { ok: true, detached: true, head: checks.getHeadCommit(cwd) };
  }

  if (!safety.safe) {
    return checks.describeUnsafeBranch(cwd, safety);
  }

  return { branch: safety.branch, ...merge.mergeOntoUpstream(cwd, safety.upstream, { dryRun }) };
}

module.exports = { processMainRepo };
