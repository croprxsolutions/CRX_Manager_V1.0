import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkoutRevision } from './checkout-revision.mjs';
import { runWalkthroughCommand } from './lane-lock.mjs';

function scratch(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'crx-walk-proof-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('walkthrough proof changes with staged, unstaged, and untracked content', (t) => {
  const root = scratch(t);
  const git = (args) => execFileSync('git', args, { cwd: root });
  const write = (file, value) => writeFileSync(path.join(root, file), value);
  git(['init', '--quiet']);
  git(['config', 'core.autocrlf', 'false']);
  write('tracked', 'original\n');
  git(['add', 'tracked']);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'Fixture']);
  assert.equal(checkoutRevision(root, git).uncommittedChanges, false);
  write('tracked', 'staged\n');
  git(['add', 'tracked']);
  write('tracked', 'working\n');
  write('new file', 'untracked\n');
  let snapshot = checkoutRevision(root, git);
  for (const change of [
    () => write('new file', 'changed untracked\n'),
    () => write('tracked', 'changed working\n'),
    () => {
      write('tracked', 'changed staged\n');
      git(['add', 'tracked']);
      write('tracked', 'changed working\n');
    },
  ]) {
    change();
    const after = checkoutRevision(root, git);
    assert.equal(after.commit, snapshot.commit);
    assert.ok(after.uncommittedChanges);
    assert.notEqual(after.workingTreeFingerprint, snapshot.workingTreeFingerprint);
    snapshot = after;
  }
  assert.deepEqual(checkoutRevision(root, git), snapshot);
  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    git(['update-index', `--${flag}`, 'tracked']);
    assert.throws(() => checkoutRevision(root, git), /without assume-unchanged or skip-worktree/);
    git(['update-index', `--no-${flag}`, 'tracked']);
  }
});

test('manual reservation persists until a successful stop and blocks lane mutations', async (t) => {
  const marker = path.join(scratch(t), 'manual-walkthrough');
  const fail = async () => { throw new Error('command failed'); };
  const pass = async () => {};
  await assert.rejects(runWalkthroughCommand(marker, 'start', fail), /command failed/);
  assert.equal(existsSync(marker), false);
  await runWalkthroughCommand(marker, 'start', pass);
  for (const name of ['test', 'seed', 'rebuild']) {
    await assert.rejects(runWalkthroughCommand(marker, name, fail), /manual walkthrough has this lane reserved/);
  }
  await runWalkthroughCommand(marker, 'status', pass);
  await assert.rejects(runWalkthroughCommand(marker, 'stop', fail), /command failed/);
  assert.equal(existsSync(marker), true);
  await runWalkthroughCommand(marker, 'stop', pass);
  assert.equal(existsSync(marker), false);
  await runWalkthroughCommand(marker, 'test', pass);
});
