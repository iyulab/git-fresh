'use strict';

const path = require('node:path');
const { runGit } = require('./git');

/** True if the worktree has staged or unstaged changes to tracked files. */
function isDirty(cwd) {
  const { stdout } = runGit(['status', '--porcelain', '--untracked-files=no'], { cwd });
  return stdout.length > 0;
}

/** Human-readable dirty status, for error reporting. */
function getDirtyStatus(cwd) {
  return runGit(['status', '--short'], { cwd }).stdout;
}

/**
 * This repo's direct submodule paths, read from its own `.gitmodules` — mirrors
 * `submodules.js#listSubmoduleEntries`'s path extraction (kept separate rather than shared, since
 * that function also resolves each entry's target branch, which `classifyDirtyEntries` has no use
 * for).
 */
function listSubmodulePaths(cwd) {
  const result = runGit(
    ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'],
    { cwd, allowFailure: true },
  );
  if (!result.ok || !result.stdout) return [];
  return result.stdout.split('\n').filter(Boolean).map((line) => {
    const match = line.match(/^submodule\..+\.path (.+)$/);
    return match ? match[1] : null;
  }).filter(Boolean);
}

/**
 * Splits `isDirty`'s raw evidence into two fundamentally different states `git status` reports
 * with the identical `M path` line: **pointer drift** (a submodule's checked-out commit differs
 * from what this repo's index records, but the submodule's own working tree has no uncommitted
 * changes of its own — recoverable by updating the pointer, nothing to lose) and **real** changes
 * (an ordinary file edit, or a submodule that itself has uncommitted content — never safe to wave
 * through). Only `pointerDrift` entries are ever candidates for `wouldResolveDrift` below; `real`
 * entries always mean a genuine stop.
 */
function classifyDirtyEntries(cwd) {
  const status = runGit(['status', '--porcelain', '--untracked-files=no'], { cwd }).stdout;
  if (!status) return { pointerDrift: [], real: [] };

  const submodulePaths = new Set(listSubmodulePaths(cwd));
  const pointerDrift = [];
  const real = [];

  for (const line of status.split('\n').filter(Boolean)) {
    const entryPath = line.slice(3);
    if (submodulePaths.has(entryPath) && !isDirty(path.join(cwd, entryPath))) {
      pointerDrift.push(entryPath);
    } else {
      real.push(entryPath);
    }
  }
  return { pointerDrift, real };
}

/**
 * True if merging `upstream` into `HEAD` at `cwd` would record, for every path in
 * `pointerDriftPaths`, exactly the commit that submodule already has checked out — i.e.
 * proceeding would resolve that drift rather than trade it for another. Compares against
 * `upstream`'s own tree rather than simulating the merge: callers only reach this once
 * `assessBranchSafety` has already confirmed nothing is unpushed, so a fast-forward's resulting
 * tree *is* upstream's tree (the case this exists for). A real, non-fast-forward merge could in
 * principle land on something else — that just means the affected submodule reports pointer drift
 * again on the next run, not lost work, since callers never bypass an unresolved `real` entry.
 */
function wouldResolveDrift(cwd, upstream, pointerDriftPaths) {
  if (!upstream) return false;
  return pointerDriftPaths.every((submodulePath) => {
    const recorded = runGit(['rev-parse', `${upstream}:${submodulePath}`], { cwd, allowFailure: true });
    if (!recorded.ok || !recorded.stdout) return false;
    const checkedOut = runGit(['rev-parse', 'HEAD'], { cwd: path.join(cwd, submodulePath), allowFailure: true });
    return checkedOut.ok && checkedOut.stdout === recorded.stdout;
  });
}

/** Current branch name, or null when HEAD is detached. */
function getCurrentBranch(cwd) {
  const result = runGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd, allowFailure: true });
  return result.ok && result.stdout ? result.stdout : null;
}

/**
 * `ref`'s configured upstream (e.g. "origin/main"), or null if unset. `ref` defaults to `HEAD`
 * (the currently checked-out branch); passing a branch name checks *that* branch's upstream
 * without checking it out, which `assessLocalBranchSafety` uses to preview a branch git-fresh
 * hasn't switched onto (yet, or at all, under `--dry-run`).
 */
function getUpstream(cwd, ref = 'HEAD') {
  const result = runGit(
    ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${ref}@{u}`],
    { cwd, allowFailure: true },
  );
  return result.ok && result.stdout ? result.stdout : null;
}

/** Count of `ref`'s local commits not present on `upstream`. `ref` defaults to `HEAD`. */
function getAheadCount(cwd, upstream, ref = 'HEAD') {
  const result = runGit(['rev-list', '--count', `${upstream}..${ref}`], { cwd, allowFailure: true });
  if (!result.ok || !result.stdout) return 0;
  const n = Number.parseInt(result.stdout, 10);
  return Number.isNaN(n) ? 0 : n;
}

/** One-line summaries of `ref`'s local commits not present on `upstream`. `ref` defaults to `HEAD`. */
function getUnpushedCommits(cwd, upstream, ref = 'HEAD') {
  const result = runGit(['log', '--oneline', `${upstream}..${ref}`], { cwd, allowFailure: true });
  if (!result.ok || !result.stdout) return [];
  return result.stdout.split('\n').filter(Boolean);
}

/** True if `branch` exists as a local branch, whether or not it's currently checked out. */
function branchExistsLocally(cwd, branch) {
  return runGit(
    ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
    { cwd, allowFailure: true },
  ).ok;
}

/** Short hash of the current HEAD commit. */
function getHeadCommit(cwd) {
  return runGit(['rev-parse', '--short', 'HEAD'], { cwd }).stdout;
}

/**
 * Judges whether it is safe to move this repo (leave it, or switch it to a
 * target branch) without risking loss of local work. Does not check for
 * dirty state — callers are expected to have already aborted on `isDirty`.
 *
 * Detached HEAD is treated as safe on its own: it has no branch name to lose
 * push-status of, and is the normal state a fresh `--recurse-submodules`
 * clone leaves a submodule in (SPEC's "no upstream => unsafe" rule targets
 * named local-only branches, not this baseline case).
 */
function assessBranchSafety(cwd) {
  const branch = getCurrentBranch(cwd);

  if (branch === null) {
    return {
      branch: null, detached: true, upstream: null, ahead: null, safe: true, reason: null,
    };
  }

  const upstream = getUpstream(cwd);
  if (upstream === null) {
    return {
      branch, detached: false, upstream: null, ahead: null, safe: false, reason: 'no-upstream',
    };
  }

  const ahead = getAheadCount(cwd, upstream);
  if (ahead > 0) {
    return {
      branch, detached: false, upstream, ahead, safe: false, reason: 'unpushed',
    };
  }

  return {
    branch, detached: false, upstream, ahead: 0, safe: true, reason: null,
  };
}

/**
 * Non-mutating counterpart to `assessBranchSafety`, for judging a *different* local branch than
 * the one currently checked out — the case `assessBranchSafety` can't cover, since it only ever
 * reads `HEAD`. Used to preview a submodule's target branch under `--dry-run` without checking it
 * out: a branch that already exists locally can carry its own unpushed commits regardless of
 * whether anything is currently checked out onto it.
 *
 * Returns `null` if `branch` doesn't exist locally at all — nothing to judge, since a real switch
 * would create it fresh, tracking a remote branch, with nothing local yet to have gone unpushed.
 */
function assessLocalBranchSafety(cwd, branch) {
  if (!branchExistsLocally(cwd, branch)) return null;

  const upstream = getUpstream(cwd, branch);
  if (upstream === null) {
    return {
      branch, upstream: null, ahead: null, safe: false, reason: 'no-upstream',
    };
  }

  const ahead = getAheadCount(cwd, upstream, branch);
  if (ahead > 0) {
    return {
      branch, upstream, ahead, safe: false, reason: 'unpushed',
    };
  }

  return {
    branch, upstream, ahead: 0, safe: true, reason: null,
  };
}

/**
 * Shapes an unsafe `assessBranchSafety`/`assessLocalBranchSafety` result into the
 * `{ ok: false, reason, branch, detail }` failure `main-repo.js`/`submodules.js` return — pulling
 * the unpushed-commit evidence (against `safety.branch`, not always `HEAD` — the two composites
 * above agree on that field either way) only when the reason calls for it. Callers must have
 * already checked `!safety.safe`.
 */
function describeUnsafeBranch(cwd, safety) {
  return {
    ok: false,
    reason: safety.reason,
    branch: safety.branch,
    detail: safety.reason === 'unpushed' ? getUnpushedCommits(cwd, safety.upstream, safety.branch) : null,
  };
}

module.exports = {
  isDirty,
  getDirtyStatus,
  listSubmodulePaths,
  classifyDirtyEntries,
  wouldResolveDrift,
  getCurrentBranch,
  getUpstream,
  getAheadCount,
  getUnpushedCommits,
  getHeadCommit,
  branchExistsLocally,
  assessBranchSafety,
  assessLocalBranchSafety,
  describeUnsafeBranch,
};
