/**
 * What names a replayed-database snapshot, and when a stored one is refused. No Docker needed.
 * Run: node scripts/smoke/undo-paths/snapshot.selftest.mjs  (prints SNAPSHOT_SELFTEST_PASS)
 */
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fingerprint, pruneSnapshots, readSnapshot, snapshotsEnabled, writeSnapshot } from './snapshot.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'crx-snapshot-selftest-'));
try {
  const put = (relative, text) => {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), text);
  };
  const inputs = ['scripts/smoke/undo-paths/harness.mjs', 'scripts/smoke/undo-paths/snapshot.mjs',
    'scripts/list-post-baseline-migrations.mjs', 'scripts/decompress-schema-baseline.mjs',
    'supabase/baselines/manifest.json', 'supabase/migrations/20260101000000_a.sql', 'supabase/migrations/20260102000000_b.sql'];
  for (const relative of inputs) put(relative, 'one\n');
  const options = { root, stopBefore: '20260103000000_c.sql', imageId: 'sha256:a', now: new Date('2026-03-01T18:00:00Z') };
  const key = (more) => fingerprint({ ...options, ...more });
  const first = key();
  assert.equal(key(), first, 'the same inputs name the same snapshot');

  // Anything that shapes the starting database is noticed.
  for (const relative of inputs) {
    put(relative, 'two\n');
    assert.notEqual(key(), first, `a changed ${relative} is noticed`);
    put(relative, 'one\r\n');
    assert.notEqual(key(), first, `changed line endings in ${relative} are noticed`);
    put(relative, 'one\n');
  }
  for (const [what, more] of [['image', { imageId: 'sha256:b' }], ['cpu limit', { cpuLimit: 0.5 }],
    ['stopBefore', { stopBefore: '20260104000000_d.sql' }], ['no stopBefore', { stopBefore: undefined }],
    ['the day', { now: new Date('2026-03-02T18:00:00Z') }]]) assert.notEqual(key(more), first, `a different ${what} is noticed`);
  put('supabase/migrations/20260101000001_new.sql', 'x');
  assert.notEqual(key(), first, 'an added (uncommitted) earlier migration is noticed');
  rmSync(path.join(root, 'supabase/migrations/20260101000001_new.sql'));
  put('supabase/baselines/extra.sql', 'x');
  assert.notEqual(key(), first, 'an added baseline file is noticed');
  rmSync(path.join(root, 'supabase/baselines/extra.sql'));
  // The candidate and later files are not part of the starting database: editing the candidate reuses it.
  put('supabase/migrations/20260103000000_c.sql', 'candidate');
  assert.equal(key(), first, 'the file named by stopBefore is left to the proof');

  // Stored archives.
  const dir = path.join(root, 'store');
  const save = (name, text) => writeSnapshot(dir, name, (fd, write) => write(fd, text));
  assert.equal(readSnapshot(dir, first), null, 'no store yet');
  const file = save(first, 'database bytes');
  assert.equal(readSnapshot(dir, first).data.toString(), 'database bytes');
  assert.equal(readSnapshot(dir, key({ imageId: 'sha256:b' })), null, 'another key is not served this one');
  appendFileSync(file, '!');
  assert.equal(readSnapshot(dir, first), null, 'a damaged archive is refused');
  assert.deepEqual(readdirSync(dir), [], 'and deleted');
  assert.throws(() => writeSnapshot(dir, first, (fd, write) => { write(fd, 'half'); throw new Error('killed'); }), /killed/);
  assert.deepEqual(readdirSync(dir), [], 'an interrupted write leaves nothing');
  assert.throws(() => writeSnapshot(dir, first, () => {}), /empty/);
  writeFileSync(path.join(dir, `crx-proof-${first}.00000000-0000-0000-0000-000000000000.partial`), 'half');
  assert.equal(readSnapshot(dir, first), null, 'a partial file is never read');
  assert.equal(save(first, 'database bytes'), save(first, 'database bytes'), 'two builders of one key do not collide');

  // Pruning keeps the most recently used and never touches files it did not name.
  writeFileSync(path.join(dir, 'someone-else.tar'), 'keep me');
  const keys = [1, 2, 3].map((n) => String(n).repeat(64));
  for (const [i, k] of keys.entries()) utimesSync(save(k, k), new Date(2000 + i, 0, 1), new Date(2000 + i, 0, 1));
  pruneSnapshots(dir, { keep: 2, now: Date.now() + 2 * 60 * 60 * 1000 });
  assert.deepEqual(readdirSync(dir).map((n) => n.slice(0, 16)).sort(),
    [`crx-proof-${first.slice(0, 6)}`, `crx-proof-333333`, 'someone-else.tar'].sort(), 'newest two, plus the foreign file');

  // Two builders of one key leave one archive behind after pruning.
  const twice = path.join(root, 'twice');
  const [older, newer] = ['first build', 'second build'].map((text) => writeSnapshot(twice, first, (fd, write) => write(fd, text)));
  utimesSync(older, new Date(2000, 0, 1), new Date(2000, 0, 1));
  pruneSnapshots(twice);
  assert.deepEqual(readdirSync(twice), [path.basename(newer)]);

  assert.equal(snapshotsEnabled({}), true);
  assert.equal(snapshotsEnabled({ CRX_PROOF_FRESH: '1' }), false);
  assert.equal(snapshotsEnabled({ CI: 'true' }), false);
  console.log('SNAPSHOT_SELFTEST_PASS');
} finally {
  rmSync(root, { recursive: true, force: true });
}
