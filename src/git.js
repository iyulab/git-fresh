'use strict';

const { execFileSync } = require('node:child_process');

// Module-level rather than threaded through every call site: `--verbose` is a cross-cutting
// concern (every `runGit` call everywhere should honor it), and every git-fresh invocation is a
// single fresh process, so there's no cross-run leakage to worry about outside of tests (which
// reset it explicitly where it matters).
let verbose = false;

/** Enables or disables command-echoing for every subsequent `runGit` call (CLI `--verbose`). */
function setVerbose(value) {
  verbose = Boolean(value);
}

/**
 * Run a git command via execFile (never a shell) so arguments can never be
 * reinterpreted by a shell. `allowFailure` turns a non-zero exit into a
 * structured `{ ok: false }` result instead of a thrown error, for the many
 * git queries (e.g. `@{u}` on a branch with no upstream) whose failure is an
 * expected, meaningful outcome rather than an exceptional one.
 *
 * Trims only the trailing newline `execFileSync` always leaves, not leading whitespace: some git
 * output is column-based and starts with a meaningful space (`git status --porcelain`'s first
 * character is the index-status column, blank when only the worktree differs — e.g. " M path").
 * A plain `.trim()` here silently ate that column off the first line only (every other line stays
 * intact, since trimming only ever touches the very start/end of the whole stdout blob), which
 * broke any caller parsing porcelain output by fixed column offsets.
 */
function runGit(args, { cwd, allowFailure = false, env } = {}) {
  if (verbose) {
    process.stderr.write(`+ git ${args.join(' ')}${cwd ? ` (in ${cwd})` : ''}\n`);
  }
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return {
      ok: true, stdout: stdout.trimEnd(), stderr: '', status: 0,
    };
  } catch (err) {
    if (!allowFailure) throw err;
    return {
      ok: false,
      stdout: (err.stdout || '').toString().trimEnd(),
      stderr: (err.stderr || '').toString().trimEnd(),
      status: typeof err.status === 'number' ? err.status : null,
    };
  }
}

/**
 * Fetches every remote and prunes stale refs, with git's own submodule auto-recursion
 * (`fetch.recurseSubmodules`, "on-demand" by default) explicitly disabled. Every caller of this
 * function already does its own explicit, per-submodule fetch immediately afterward, so the
 * auto-recursion is redundant — and it walks every newly-fetched commit's gitlink, not just the
 * tip, so a submodule whose upstream branch was ever rebased can make an otherwise-healthy fetch
 * fail outright over a pin that only an intermediate (non-tip) commit still references.
 */
function fetchAll(cwd) {
  runGit(['fetch', '--all', '--prune', '--quiet', '--recurse-submodules=no'], { cwd });
}

module.exports = { runGit, setVerbose, fetchAll };
