'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  mkTempDir, initMainWithSubmodule, initMainWithNestedSubmodule, commitFile, git, cleanup,
} = require('./fixtures/setup');

const checks = require('../src/checks');
const mainRepo = require('../src/main-repo');
const submodules = require('../src/submodules');
const { run } = require('../src/run');

// `03-TEST-SCENARIOS.md` scenarios A-E, ported to exercise `main-repo.js` + `submodules.js`
// end-to-end instead of the bash reference implementation they were originally verified against.
// (Scenario F — fast-forward-impossible-but-conflict-free-merge — is already covered at the unit
// level by `merge.test.js`; its conflict variant stays parked pending D-01, per the doc's note.)

test('scenario A: clean workspace fast-forwards the submodule to a new remote commit', (t) => {
  const base = mkTempDir('git-fresh-orch-a-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  commitFile(fixture.subSeedDir, 'new.txt', 'remote advances\n', 'sub remote advances');
  git(fixture.subSeedDir, ['push', '--quiet', 'origin', 'main']);
  const newSubHead = git(fixture.subSeedDir, ['rev-parse', '--short', 'HEAD']);

  const mainResult = mainRepo.processMainRepo(fixture.workspaceDir);
  assert.equal(mainResult.ok, true);

  submodules.initSubmodules(fixture.workspaceDir);
  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir);

  assert.equal(subResults.length, 1);
  assert.equal(subResults[0].label, 'sub');
  assert.equal(subResults[0].ok, true);
  assert.equal(subResults[0].strategy, 'fast-forward');
  assert.equal(subResults[0].head, newSubHead);
});

test('scenario B: uncommitted changes inside the submodule stop processing at the main-repo check', (t) => {
  const base = mkTempDir('git-fresh-orch-b-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  fs.writeFileSync(path.join(fixture.subDir, 'README.md'), 'uncommitted local edit\n');

  const mainResult = mainRepo.processMainRepo(fixture.workspaceDir);

  assert.equal(mainResult.ok, false);
  assert.equal(mainResult.reason, 'dirty');
  assert.match(mainResult.detail, /sub/);
});

test('scenario C: an unpushed commit on a new submodule branch stops at the main-repo check, preserving it', (t) => {
  const base = mkTempDir('git-fresh-orch-c-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  git(fixture.subDir, ['checkout', '--quiet', '-b', 'feature/wip']);
  commitFile(fixture.subDir, 'wip.txt', 'work in progress\n', 'wip commit');
  const wipHead = git(fixture.subDir, ['rev-parse', 'HEAD']);

  const mainResult = mainRepo.processMainRepo(fixture.workspaceDir);

  assert.equal(mainResult.ok, false);
  assert.equal(mainResult.reason, 'dirty');

  // Nothing about the submodule's own state was touched — the failure happened before
  // git-fresh ever looked at it.
  assert.equal(git(fixture.subDir, ['branch', '--show-current']), 'feature/wip');
  assert.equal(git(fixture.subDir, ['rev-parse', 'HEAD']), wipHead);
});

test('scenario D: same-commit submodule branch with no upstream is conservatively unsafe', (t) => {
  const base = mkTempDir('git-fresh-orch-d-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  // Detach at the pinned commit's own SHA first (as a fresh --recurse-submodules clone leaves
  // it), then give that exact commit a branch name with no upstream.
  git(fixture.subDir, ['switch', '--quiet', '-c', 'local-alias']);

  const mainResult = mainRepo.processMainRepo(fixture.workspaceDir);
  assert.equal(mainResult.ok, true); // same commit as recorded => no pointer change => clean

  submodules.initSubmodules(fixture.workspaceDir);
  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir);

  assert.equal(subResults.length, 1);
  assert.equal(subResults[0].ok, false);
  assert.equal(subResults[0].reason, 'no-upstream');
  assert.equal(subResults[0].branch, 'local-alias');
});

test('scenario E: a different but fully-pushed submodule branch is safe to switch off of', (t) => {
  const base = mkTempDir('git-fresh-orch-e-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  git(fixture.subDir, ['checkout', '--quiet', '-b', 'release']);
  git(fixture.subDir, ['push', '--quiet', '-u', 'origin', 'release']);

  const mainResult = mainRepo.processMainRepo(fixture.workspaceDir);
  assert.equal(mainResult.ok, true);

  submodules.initSubmodules(fixture.workspaceDir);
  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir);

  assert.equal(subResults.length, 1);
  assert.equal(subResults[0].ok, true);
  assert.equal(subResults[0].branch, 'main');
  assert.equal(subResults[0].strategy, 'fast-forward');
  assert.equal(checks.isDirty(fixture.workspaceDir), false);
});

test('scenario G: submodule pointer drift that a pending fast-forward would resolve does not block the main repo', (t) => {
  const base = mkTempDir('git-fresh-orch-g-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  // The submodule's remote advances...
  commitFile(fixture.subSeedDir, 'new.txt', 'remote advances\n', 'sub remote advances');
  git(fixture.subSeedDir, ['push', '--quiet', 'origin', 'main']);
  const newSubHead = git(fixture.subSeedDir, ['rev-parse', 'HEAD']);

  // ...and the main repo's own remote already recorded that bump in a commit this workspace
  // hasn't pulled yet (e.g. a teammate ran `git submodule update --remote && git commit && git
  // push` before this workspace's next fetch).
  const mainSub = path.join(fixture.mainSeedDir, 'sub');
  git(mainSub, ['fetch', '--quiet', 'origin']);
  git(mainSub, ['checkout', '--quiet', newSubHead]);
  git(fixture.mainSeedDir, ['add', 'sub']);
  git(fixture.mainSeedDir, ['commit', '--quiet', '-m', 'bump sub pointer']);
  git(fixture.mainSeedDir, ['push', '--quiet', 'origin', 'main']);

  // This workspace independently already has the submodule checked out at that same commit
  // (e.g. a previous `git submodule update --remote`), but its own main branch hasn't pulled the
  // pointer-bump commit yet — so the top-level status shows "sub" as dirty purely from pointer
  // drift, with no real file changes anywhere.
  git(fixture.subDir, ['fetch', '--quiet', 'origin']);
  git(fixture.subDir, ['checkout', '--quiet', newSubHead]);
  assert.deepEqual(checks.classifyDirtyEntries(fixture.workspaceDir), { pointerDrift: ['sub'], real: [] });

  const mainResult = mainRepo.processMainRepo(fixture.workspaceDir);

  assert.equal(mainResult.ok, true);
  assert.equal(mainResult.strategy, 'fast-forward');
  assert.equal(checks.isDirty(fixture.workspaceDir), false);
  assert.equal(git(fixture.subDir, ['rev-parse', 'HEAD']), newSubHead);
});

test('scenario H: submodule pointer drift that the pending fast-forward would NOT resolve still stops as dirty', (t) => {
  const base = mkTempDir('git-fresh-orch-h-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  // The submodule's remote advances, and this workspace's submodule checkout follows it...
  commitFile(fixture.subSeedDir, 'new.txt', 'remote advances\n', 'sub remote advances');
  git(fixture.subSeedDir, ['push', '--quiet', 'origin', 'main']);
  git(fixture.subDir, ['fetch', '--quiet', 'origin']);
  git(fixture.subDir, ['checkout', '--quiet', 'origin/main']);

  // ...but nobody has committed that bump into the main repo yet — origin/main still records the
  // old pinned commit, so proceeding would silently discard evidence of the drift instead of
  // resolving it.
  const mainResult = mainRepo.processMainRepo(fixture.workspaceDir);

  assert.equal(mainResult.ok, false);
  assert.equal(mainResult.reason, 'dirty');
  assert.match(mainResult.detail, /sub/);
});

test('processSubmodule: nested pointer drift that a pending fast-forward would resolve does not block a submodule that still needs to switch onto its target branch (the common post-clone case)', (t) => {
  const base = mkTempDir('git-fresh-orch-i-');
  t.after(() => cleanup(base));
  const fixture = initMainWithNestedSubmodule(base);

  // "nested"'s remote advances...
  commitFile(fixture.nestedSeedDir, 'new.txt', 'nested remote advances\n', 'nested remote advances');
  git(fixture.nestedSeedDir, ['push', '--quiet', 'origin', 'main']);
  const newNestedHead = git(fixture.nestedSeedDir, ['rev-parse', 'HEAD']);

  // ...and "sub"'s own remote already recorded that bump in a commit this workspace's "sub"
  // checkout (still detached at its originally-pinned commit, as a fresh --recurse-submodules
  // clone leaves it) hasn't pulled yet.
  const subSeedNested = path.join(fixture.subSeedDir, 'nested');
  git(subSeedNested, ['fetch', '--quiet', 'origin']);
  git(subSeedNested, ['checkout', '--quiet', newNestedHead]);
  git(fixture.subSeedDir, ['add', 'nested']);
  git(fixture.subSeedDir, ['commit', '--quiet', '-m', 'bump nested pointer']);
  git(fixture.subSeedDir, ['push', '--quiet', 'origin', 'main']);

  // The workspace's "nested" checkout already has that same commit (e.g. a previous
  // `git submodule update --remote`), so "sub" shows "nested" as dirty purely from pointer
  // drift, with no real file changes anywhere in "sub".
  git(fixture.nestedDir, ['fetch', '--quiet', 'origin']);
  git(fixture.nestedDir, ['checkout', '--quiet', newNestedHead]);
  assert.deepEqual(checks.classifyDirtyEntries(fixture.subDir), { pointerDrift: ['nested'], real: [] });

  const subResult = submodules.processSubmodule(fixture.subDir, 'main');

  assert.equal(subResult.ok, true);
  assert.equal(subResult.strategy, 'fast-forward');
  assert.equal(checks.isDirty(fixture.subDir), false);
  assert.equal(git(fixture.nestedDir, ['rev-parse', 'HEAD']), newNestedHead);
});

test('processSubmodule: nested pointer drift that a pending fast-forward would resolve does not block a submodule already on its target branch', (t) => {
  const base = mkTempDir('git-fresh-orch-j-');
  t.after(() => cleanup(base));
  const fixture = initMainWithNestedSubmodule(base);

  git(fixture.subDir, ['switch', '--quiet', 'main']);

  commitFile(fixture.nestedSeedDir, 'new.txt', 'nested remote advances\n', 'nested remote advances');
  git(fixture.nestedSeedDir, ['push', '--quiet', 'origin', 'main']);
  const newNestedHead = git(fixture.nestedSeedDir, ['rev-parse', 'HEAD']);

  const subSeedNested = path.join(fixture.subSeedDir, 'nested');
  git(subSeedNested, ['fetch', '--quiet', 'origin']);
  git(subSeedNested, ['checkout', '--quiet', newNestedHead]);
  git(fixture.subSeedDir, ['add', 'nested']);
  git(fixture.subSeedDir, ['commit', '--quiet', '-m', 'bump nested pointer']);
  git(fixture.subSeedDir, ['push', '--quiet', 'origin', 'main']);

  git(fixture.nestedDir, ['fetch', '--quiet', 'origin']);
  git(fixture.nestedDir, ['checkout', '--quiet', newNestedHead]);

  const subResult = submodules.processSubmodule(fixture.subDir, 'main');

  assert.equal(subResult.ok, true);
  assert.equal(subResult.strategy, 'fast-forward');
  assert.equal(checks.isDirty(fixture.subDir), false);
});

test('processSubmodule: nested pointer drift that the pending fast-forward would NOT resolve still stops as dirty', (t) => {
  const base = mkTempDir('git-fresh-orch-k-');
  t.after(() => cleanup(base));
  const fixture = initMainWithNestedSubmodule(base);

  // "nested"'s remote advances and the workspace's "nested" checkout follows it...
  commitFile(fixture.nestedSeedDir, 'new.txt', 'nested remote advances\n', 'nested remote advances');
  git(fixture.nestedSeedDir, ['push', '--quiet', 'origin', 'main']);
  git(fixture.nestedDir, ['fetch', '--quiet', 'origin']);
  git(fixture.nestedDir, ['checkout', '--quiet', 'origin/main']);

  // ...but nobody has committed that bump into "sub" yet.
  const subResult = submodules.processSubmodule(fixture.subDir, 'main');

  assert.equal(subResult.ok, false);
  assert.equal(subResult.reason, 'dirty');
  assert.match(subResult.detail, /nested/);
});

test('run(): onEntry fires for the main repo and each submodule as soon as its result is known, not just once at the end', (t) => {
  const base = mkTempDir('git-fresh-run-onentry-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  const seen = [];
  const result = run(fixture.workspaceDir, { onEntry: (entry) => seen.push(entry) });

  assert.equal(result.ok, true);
  // Streamed in processing order: main first, then each submodule as it's walked — the same
  // entries the final returned object carries, not a separate or re-derived set.
  assert.equal(seen.length, 2);
  assert.equal(seen[0].label, 'main');
  assert.equal(seen[0].ok, result.main.ok);
  assert.equal(seen[1].label, 'sub');
  assert.deepEqual(seen[1], { label: 'sub', ...result.submodules[0] });
});

test('run(): onEntry still fires for the main repo when it fails, even though no submodule is ever reached', (t) => {
  const base = mkTempDir('git-fresh-run-onentry-mainfail-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);
  fs.writeFileSync(path.join(fixture.workspaceDir, 'README.md'), 'uncommitted local edit\n');

  const seen = [];
  const result = run(fixture.workspaceDir, { onEntry: (entry) => seen.push(entry) });

  assert.equal(result.ok, false);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].label, 'main');
  assert.equal(seen[0].reason, 'dirty');
});

test('--dry-run: previews the submodule fast-forward without mutating anything', (t) => {
  const base = mkTempDir('git-fresh-orch-dryrun-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  commitFile(fixture.subSeedDir, 'new.txt', 'remote advances\n', 'sub remote advances');
  git(fixture.subSeedDir, ['push', '--quiet', 'origin', 'main']);

  const mainHeadBefore = git(fixture.workspaceDir, ['rev-parse', 'HEAD']);
  const subHeadBefore = git(fixture.subDir, ['rev-parse', 'HEAD']);

  const mainResult = mainRepo.processMainRepo(fixture.workspaceDir, { dryRun: true });
  assert.equal(mainResult.ok, true);
  assert.equal(mainResult.dryRun, true);

  submodules.initSubmodules(fixture.workspaceDir);
  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir, { dryRun: true });

  assert.equal(subResults.length, 1);
  assert.equal(subResults[0].ok, true);
  assert.equal(subResults[0].dryRun, true);
  assert.equal(subResults[0].strategy, 'fast-forward');
  assert.equal(subResults[0].wouldSwitch, true); // still detached before any real switch

  assert.equal(git(fixture.workspaceDir, ['rev-parse', 'HEAD']), mainHeadBefore);
  assert.equal(git(fixture.subDir, ['rev-parse', 'HEAD']), subHeadBefore);
  assert.equal(checks.isDirty(fixture.workspaceDir), false);
});

test('--dry-run: a target branch that already exists locally with its own unpushed commit is caught, not previewed as safe', (t) => {
  const base = mkTempDir('git-fresh-orch-dryrun-unpushed-target-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  git(fixture.subDir, ['switch', '--quiet', '-c', 'release']);
  git(fixture.subDir, ['push', '--quiet', '-u', 'origin', 'release']);
  commitFile(fixture.subDir, 'local-only.txt', 'never pushed\n', 'unpushed local commit on release');
  const unpushedHead = git(fixture.subDir, ['rev-parse', 'HEAD']);
  git(fixture.subDir, ['switch', '--quiet', 'main']);

  git(fixture.workspaceDir, ['config', '-f', '.gitmodules', 'submodule.sub.branch', 'release']);

  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir, { dryRun: true });

  assert.equal(subResults.length, 1);
  assert.equal(subResults[0].ok, false);
  assert.equal(subResults[0].dryRun, true);
  assert.equal(subResults[0].wouldSwitch, true);
  assert.equal(subResults[0].reason, 'unpushed');
  assert.equal(subResults[0].branch, 'release');

  // Confirms it's a genuine preview: still on 'main', 'release' untouched, nothing mutated in
  // the submodule itself (the workspace's own .gitmodules is deliberately left dirty by this
  // test's own setup above, so that's not a meaningful thing to assert on here).
  assert.equal(git(fixture.subDir, ['branch', '--show-current']), 'main');
  assert.equal(git(fixture.subDir, ['rev-parse', 'release']), unpushedHead);
  assert.equal(checks.isDirty(fixture.subDir), false);
});

test('--dry-run: a target branch that already exists locally and is fully pushed previews its real upstream, not the origin/<branch> guess', (t) => {
  const base = mkTempDir('git-fresh-orch-dryrun-existing-safe-target-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  git(fixture.subDir, ['switch', '--quiet', '-c', 'release']);
  git(fixture.subDir, ['push', '--quiet', '-u', 'origin', 'release']);
  git(fixture.subDir, ['switch', '--quiet', 'main']);

  git(fixture.workspaceDir, ['config', '-f', '.gitmodules', 'submodule.sub.branch', 'release']);

  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir, { dryRun: true });

  assert.equal(subResults.length, 1);
  assert.equal(subResults[0].ok, true);
  assert.equal(subResults[0].dryRun, true);
  assert.equal(subResults[0].wouldSwitch, true);
  assert.equal(subResults[0].upstream, 'origin/release');
  assert.equal(git(fixture.subDir, ['branch', '--show-current']), 'main');
});

test('--branch override forces every submodule onto the given branch, ignoring .gitmodules', (t) => {
  const base = mkTempDir('git-fresh-orch-branchoverride-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  git(fixture.subDir, ['checkout', '--quiet', '-b', 'release']);
  git(fixture.subDir, ['push', '--quiet', '-u', 'origin', 'release']);

  submodules.initSubmodules(fixture.workspaceDir);
  const subResults = submodules.processSubmodulesRecursive(
    fixture.workspaceDir,
    { branchOverride: 'release' },
  );

  assert.equal(subResults.length, 1);
  assert.equal(subResults[0].ok, true);
  assert.equal(subResults[0].branch, 'release');
});

test('recursion: a submodule-of-a-submodule is actually walked, not just one level deep', (t) => {
  const base = mkTempDir('git-fresh-orch-nested-');
  t.after(() => cleanup(base));
  const fixture = initMainWithNestedSubmodule(base);

  commitFile(fixture.nestedSeedDir, 'new.txt', 'nested remote advances\n', 'nested remote advances');
  git(fixture.nestedSeedDir, ['push', '--quiet', 'origin', 'main']);
  const newNestedHead = git(fixture.nestedSeedDir, ['rev-parse', '--short', 'HEAD']);

  submodules.initSubmodules(fixture.workspaceDir);
  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir);

  assert.equal(subResults.length, 2);
  assert.equal(subResults[0].label, 'sub');
  assert.equal(subResults[0].ok, true);
  assert.equal(subResults[1].label, 'sub/nested');
  assert.equal(subResults[1].ok, true);
  assert.equal(subResults[1].strategy, 'fast-forward');
  assert.equal(subResults[1].head, newNestedHead);
});

test('recursion: a failure at the nested level stops without corrupting the outer level\'s result', (t) => {
  const base = mkTempDir('git-fresh-orch-nested-fail-');
  t.after(() => cleanup(base));
  const fixture = initMainWithNestedSubmodule(base);

  git(fixture.nestedDir, ['checkout', '--quiet', '-b', 'local-only']);

  submodules.initSubmodules(fixture.workspaceDir);
  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir);

  assert.equal(subResults.length, 2);
  assert.equal(subResults[0].label, 'sub');
  assert.equal(subResults[0].ok, true);
  assert.equal(subResults[1].label, 'sub/nested');
  assert.equal(subResults[1].ok, false);
  assert.equal(subResults[1].reason, 'no-upstream');
});

test('a target branch that already exists locally with its own unpushed commit stops the switch, not just a branch that never existed', (t) => {
  const base = mkTempDir('git-fresh-orch-switchtarget-unpushed-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  // Give the submodule's *target* branch ('release') local, unpushed work — created directly in
  // the workspace clone, the way stray local work left over from a previous session would exist.
  // The submodule is currently on 'main' (from initSubmodules), so `assessBranchSafety`'s one
  // pre-switch check sees 'main' (safe), not 'release'.
  git(fixture.subDir, ['switch', '--quiet', '-c', 'release']);
  git(fixture.subDir, ['push', '--quiet', '-u', 'origin', 'release']);
  commitFile(fixture.subDir, 'local-only.txt', 'never pushed\n', 'unpushed local commit on release');
  const unpushedHead = git(fixture.subDir, ['rev-parse', 'HEAD']);
  git(fixture.subDir, ['switch', '--quiet', 'main']);

  git(fixture.workspaceDir, ['config', '-f', '.gitmodules', 'submodule.sub.branch', 'release']);

  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir);

  assert.equal(subResults.length, 1);
  assert.equal(subResults[0].ok, false);
  assert.equal(subResults[0].reason, 'unpushed');
  assert.equal(subResults[0].branch, 'release');
  // Confirms the switch actually happened before the re-check caught it (that's the point of the
  // fix — it must inspect the branch it switched *onto*, not the one it switched *from*), and
  // that the unpushed commit was left alone, not silently merged past.
  assert.equal(git(fixture.subDir, ['branch', '--show-current']), 'release');
  assert.equal(git(fixture.subDir, ['rev-parse', 'HEAD']), unpushedHead);
});

test('a .gitmodules branch that no longer exists anywhere fails the switch, with the git error attached', (t) => {
  const base = mkTempDir('git-fresh-orch-branchswitchfail-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  git(fixture.workspaceDir, ['config', '-f', '.gitmodules', 'submodule.sub.branch', 'does-not-exist']);

  submodules.initSubmodules(fixture.workspaceDir);
  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir);

  assert.equal(subResults.length, 1);
  assert.equal(subResults[0].ok, false);
  assert.equal(subResults[0].reason, 'branch-switch-failed');
  assert.equal(subResults[0].branch, 'does-not-exist');
  assert.match(subResults[0].detail, /does-not-exist/);
});

test('security: a .gitmodules path that escapes the repo is rejected, not followed', (t) => {
  const base = mkTempDir('git-fresh-orch-traversal-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  git(fixture.workspaceDir, ['config', '-f', '.gitmodules', 'submodule.sub.path', '../escaped']);

  const subResults = submodules.processSubmodulesRecursive(fixture.workspaceDir);

  assert.equal(subResults.length, 1);
  assert.equal(subResults[0].ok, false);
  assert.equal(subResults[0].reason, 'unsafe-path');
  assert.match(subResults[0].detail, /escapes the repo/);
});
