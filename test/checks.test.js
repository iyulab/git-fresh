'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  mkTempDir, initRepo, initBareAndClone, initMainWithSubmodule, commitFile, git, cleanup,
} = require('./fixtures/setup');

const checks = require('../src/checks');

test('isDirty: clean repo reports not dirty', (t) => {
  const base = mkTempDir('git-fresh-dirty-clean-');
  t.after(() => cleanup(base));
  const repo = initRepo(path.join(base, 'repo'));
  commitFile(repo, 'a.txt', 'hello\n', 'root commit');

  assert.equal(checks.isDirty(repo), false);
});

test('isDirty: modified tracked file reports dirty', (t) => {
  const base = mkTempDir('git-fresh-dirty-mod-');
  t.after(() => cleanup(base));
  const repo = initRepo(path.join(base, 'repo'));
  commitFile(repo, 'a.txt', 'hello\n', 'root commit');

  fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');

  assert.equal(checks.isDirty(repo), true);
  assert.match(checks.getDirtyStatus(repo), /a\.txt/);
});

test('getCurrentBranch: named branch vs. detached HEAD', (t) => {
  const base = mkTempDir('git-fresh-branch-');
  t.after(() => cleanup(base));
  const repo = initRepo(path.join(base, 'repo'));
  commitFile(repo, 'a.txt', 'hello\n', 'root commit');

  assert.equal(checks.getCurrentBranch(repo), 'main');

  const head = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['checkout', '--quiet', head]);

  assert.equal(checks.getCurrentBranch(repo), null);
});

test('assessBranchSafety: detached HEAD is safe (fresh --recurse-submodules clone case)', (t) => {
  const base = mkTempDir('git-fresh-safety-detached-');
  t.after(() => cleanup(base));
  const { cloneDir } = initBareAndClone(base);

  const head = git(cloneDir, ['rev-parse', 'HEAD']);
  git(cloneDir, ['checkout', '--quiet', head]);

  const result = checks.assessBranchSafety(cloneDir);
  assert.deepEqual(result, {
    branch: null, detached: true, upstream: null, ahead: null, safe: true, reason: null,
  });
});

test('assessBranchSafety: named branch without upstream is unsafe', (t) => {
  const base = mkTempDir('git-fresh-safety-noupstream-');
  t.after(() => cleanup(base));
  const repo = initRepo(path.join(base, 'repo'));
  commitFile(repo, 'a.txt', 'hello\n', 'root commit');
  git(repo, ['checkout', '--quiet', '-b', 'local-only']);

  const result = checks.assessBranchSafety(repo);
  assert.equal(result.safe, false);
  assert.equal(result.reason, 'no-upstream');
  assert.equal(result.branch, 'local-only');
});

test('assessBranchSafety: branch tracking upstream with nothing ahead is safe', (t) => {
  const base = mkTempDir('git-fresh-safety-safe-');
  t.after(() => cleanup(base));
  const { cloneDir } = initBareAndClone(base);

  const result = checks.assessBranchSafety(cloneDir);
  assert.equal(result.safe, true);
  assert.equal(result.reason, null);
  assert.equal(result.ahead, 0);
});

test('assessBranchSafety: unpushed commits on a tracked branch are unsafe', (t) => {
  const base = mkTempDir('git-fresh-safety-unpushed-');
  t.after(() => cleanup(base));
  const { cloneDir } = initBareAndClone(base);
  commitFile(cloneDir, 'b.txt', 'new\n', 'local only commit');

  const result = checks.assessBranchSafety(cloneDir);
  assert.equal(result.safe, false);
  assert.equal(result.reason, 'unpushed');
  assert.equal(result.ahead, 1);

  const unpushed = checks.getUnpushedCommits(cloneDir, result.upstream);
  assert.equal(unpushed.length, 1);
  assert.match(unpushed[0], /local only commit/);
});

test('branchExistsLocally: true for a local branch, false for one that was never created', (t) => {
  const base = mkTempDir('git-fresh-branchexists-');
  t.after(() => cleanup(base));
  const repo = initRepo(path.join(base, 'repo'));
  commitFile(repo, 'a.txt', 'hello\n', 'root commit');
  git(repo, ['branch', 'release']);

  assert.equal(checks.branchExistsLocally(repo, 'release'), true);
  assert.equal(checks.branchExistsLocally(repo, 'does-not-exist'), false);
});

test('assessLocalBranchSafety: null when the branch does not exist locally', (t) => {
  const base = mkTempDir('git-fresh-localsafety-missing-');
  t.after(() => cleanup(base));
  const repo = initRepo(path.join(base, 'repo'));
  commitFile(repo, 'a.txt', 'hello\n', 'root commit');

  assert.equal(checks.assessLocalBranchSafety(repo, 'does-not-exist'), null);
});

test('assessLocalBranchSafety: no-upstream for a local branch that was never pushed', (t) => {
  const base = mkTempDir('git-fresh-localsafety-noupstream-');
  t.after(() => cleanup(base));
  const repo = initRepo(path.join(base, 'repo'));
  commitFile(repo, 'a.txt', 'hello\n', 'root commit');
  git(repo, ['branch', 'local-only']);

  const result = checks.assessLocalBranchSafety(repo, 'local-only');
  assert.equal(result.safe, false);
  assert.equal(result.reason, 'no-upstream');
  assert.equal(result.branch, 'local-only');

  // Judged without ever checking it out.
  assert.equal(checks.getCurrentBranch(repo), 'main');
});

test('assessLocalBranchSafety: safe for a local branch that is fully pushed, judged without checking it out', (t) => {
  const base = mkTempDir('git-fresh-localsafety-safe-');
  t.after(() => cleanup(base));
  const { cloneDir } = initBareAndClone(base);

  git(cloneDir, ['checkout', '--quiet', '-b', 'release']);
  git(cloneDir, ['push', '--quiet', '-u', 'origin', 'release']);
  git(cloneDir, ['checkout', '--quiet', 'main']);

  const result = checks.assessLocalBranchSafety(cloneDir, 'release');
  assert.equal(result.safe, true);
  assert.equal(result.reason, null);
  assert.equal(result.upstream, 'origin/release');
  assert.equal(result.ahead, 0);
  assert.equal(checks.getCurrentBranch(cloneDir), 'main');
});

test('assessLocalBranchSafety: unpushed for a local branch with a commit its upstream does not have, judged without checking it out', (t) => {
  const base = mkTempDir('git-fresh-localsafety-unpushed-');
  t.after(() => cleanup(base));
  const { cloneDir } = initBareAndClone(base);

  git(cloneDir, ['checkout', '--quiet', '-b', 'release']);
  git(cloneDir, ['push', '--quiet', '-u', 'origin', 'release']);
  commitFile(cloneDir, 'unpushed.txt', 'never pushed\n', 'unpushed commit on release');
  git(cloneDir, ['checkout', '--quiet', 'main']);

  const result = checks.assessLocalBranchSafety(cloneDir, 'release');
  assert.equal(result.safe, false);
  assert.equal(result.reason, 'unpushed');
  assert.equal(result.ahead, 1);
  assert.equal(checks.getCurrentBranch(cloneDir), 'main');

  const unpushed = checks.getUnpushedCommits(cloneDir, result.upstream, 'release');
  assert.equal(unpushed.length, 1);
  assert.match(unpushed[0], /unpushed commit on release/);
});

test('classifyDirtyEntries: clean repo has neither pointer drift nor real changes', (t) => {
  const base = mkTempDir('git-fresh-classify-clean-');
  t.after(() => cleanup(base));
  const repo = initRepo(path.join(base, 'repo'));
  commitFile(repo, 'a.txt', 'hello\n', 'root commit');

  assert.deepEqual(checks.classifyDirtyEntries(repo), { pointerDrift: [], real: [] });
});

test('classifyDirtyEntries: a modified tracked file is real, not pointer drift', (t) => {
  const base = mkTempDir('git-fresh-classify-realfile-');
  t.after(() => cleanup(base));
  const repo = initRepo(path.join(base, 'repo'));
  commitFile(repo, 'a.txt', 'hello\n', 'root commit');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');

  const result = checks.classifyDirtyEntries(repo);
  assert.deepEqual(result.pointerDrift, []);
  assert.deepEqual(result.real, ['a.txt']);
});

test('classifyDirtyEntries: a submodule whose checked-out commit differs from the index, but is itself clean, is pointer drift', (t) => {
  const base = mkTempDir('git-fresh-classify-drift-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  commitFile(fixture.subSeedDir, 'new.txt', 'remote advances\n', 'sub remote advances');
  git(fixture.subSeedDir, ['push', '--quiet', 'origin', 'main']);
  git(fixture.subDir, ['fetch', '--quiet', 'origin']);
  git(fixture.subDir, ['checkout', '--quiet', 'origin/main']);

  const result = checks.classifyDirtyEntries(fixture.workspaceDir);
  assert.deepEqual(result.pointerDrift, ['sub']);
  assert.deepEqual(result.real, []);
});

test('classifyDirtyEntries: a submodule with its own uncommitted change is real, not pointer drift', (t) => {
  const base = mkTempDir('git-fresh-classify-subdirty-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  fs.writeFileSync(path.join(fixture.subDir, 'README.md'), 'uncommitted local edit\n');

  const result = checks.classifyDirtyEntries(fixture.workspaceDir);
  assert.deepEqual(result.pointerDrift, []);
  assert.deepEqual(result.real, ['sub']);
});

test("wouldResolveDrift: true when upstream already records the submodule's checked-out commit", (t) => {
  const base = mkTempDir('git-fresh-wouldresolve-true-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  commitFile(fixture.subSeedDir, 'new.txt', 'remote advances\n', 'sub remote advances');
  git(fixture.subSeedDir, ['push', '--quiet', 'origin', 'main']);
  const newSubHead = git(fixture.subSeedDir, ['rev-parse', 'HEAD']);

  // Locally advance the submodule ahead of what the workspace's main branch has pinned...
  git(fixture.subDir, ['fetch', '--quiet', 'origin']);
  git(fixture.subDir, ['checkout', '--quiet', newSubHead]);

  // ...and have the main repo's own remote already record that same bump (e.g. a teammate ran
  // `git submodule update --remote && git commit && git push` before this workspace pulled).
  const mainSub = path.join(fixture.mainSeedDir, 'sub');
  git(mainSub, ['fetch', '--quiet', 'origin']);
  git(mainSub, ['checkout', '--quiet', newSubHead]);
  git(fixture.mainSeedDir, ['add', 'sub']);
  git(fixture.mainSeedDir, ['commit', '--quiet', '-m', 'bump sub pointer']);
  git(fixture.mainSeedDir, ['push', '--quiet', 'origin', 'main']);
  git(fixture.workspaceDir, ['fetch', '--quiet', 'origin']);

  assert.equal(checks.wouldResolveDrift(fixture.workspaceDir, 'origin/main', ['sub']), true);
});

test('wouldResolveDrift: false when upstream has not recorded the submodule\'s checked-out commit', (t) => {
  const base = mkTempDir('git-fresh-wouldresolve-false-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  commitFile(fixture.subSeedDir, 'new.txt', 'remote advances\n', 'sub remote advances');
  git(fixture.subSeedDir, ['push', '--quiet', 'origin', 'main']);
  git(fixture.subDir, ['fetch', '--quiet', 'origin']);
  git(fixture.subDir, ['checkout', '--quiet', 'origin/main']);

  git(fixture.workspaceDir, ['fetch', '--quiet', 'origin']);

  assert.equal(checks.wouldResolveDrift(fixture.workspaceDir, 'origin/main', ['sub']), false);
});

test('wouldResolveDrift: false with no upstream (detached HEAD case)', (t) => {
  const base = mkTempDir('git-fresh-wouldresolve-noupstream-');
  t.after(() => cleanup(base));
  const fixture = initMainWithSubmodule(base);

  assert.equal(checks.wouldResolveDrift(fixture.workspaceDir, null, ['sub']), false);
});
