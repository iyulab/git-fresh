# @iyulab/git-fresh

## 0.1.3

### Patch Changes

- ad6eb2c: Add a one-line "what to do next" hint to `dirty`, `unpushed`, `no-upstream`, and `unsafe-path` stop
  output, matching the hint `no-upstream` already had. Previously only the raw evidence (a `git
  status` excerpt, an unpushed commit list) was shown, with no indication of the next action.
- ad6eb2c: Fix a crash during `git fetch` when a submodule's upstream branch was ever rebased. Every fetch now
  passes `--recurse-submodules=no`: git-fresh already fetches and merges each submodule explicitly and
  does not need git's own on-demand submodule recursion, which walks every newly-fetched commit's
  submodule pointer (not just the tip) and can fail the whole fetch if an intermediate, no-longer-tip
  commit still points at a commit the submodule's remote has since made unreachable.

## 0.1.2

### Patch Changes

- 17c5627: Print each repo's result as soon as it's known, instead of buffering the whole report until the
  run finishes. Previously, a run over a tree with many submodules produced no terminal output at
  all until every repo had been processed — indistinguishable from a hang. `--json` output is
  unchanged (still one parseable result printed once the run completes).

## 0.1.1

### Patch Changes

- f098d94: Fix a safety gap in submodule branch switching: when switching a submodule onto its configured
  target branch, git-fresh now re-verifies push safety on the branch it actually switched onto
  (both for a real run and under `--dry-run`), not only the branch it switched from. Previously, a
  target branch that already existed locally with its own unpushed commits could be silently
  fast-forwarded or merged past instead of being reported.
  
  Also enriches stop output for easier diagnosis: `branch-switch-failed` now includes the
  underlying git error, and `conflict`/`would-conflict` results always report which upstream ref
  they ran against.
