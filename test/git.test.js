'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { mkTempDir, initRepo, cleanup } = require('./fixtures/setup');

const gitWrapper = require('../src/git');

function captureStderr(fn) {
  let err = '';
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => { err += chunk; return true; };
  try {
    fn();
    return err;
  } finally {
    process.stderr.write = orig;
  }
}

test('fetchAll: disables submodule auto-recursion on every fetch', (t) => {
  const base = mkTempDir('git-fresh-git-fetchall-');
  t.after(() => {
    gitWrapper.setVerbose(false);
    cleanup(base);
  });
  const dir = initRepo(base);

  gitWrapper.setVerbose(true);
  const stderr = captureStderr(() => gitWrapper.fetchAll(dir));

  assert.match(stderr, /\+ git fetch --all --prune --quiet --recurse-submodules=no/);
});
