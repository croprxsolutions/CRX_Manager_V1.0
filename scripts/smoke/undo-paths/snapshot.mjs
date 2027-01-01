/**
 * The file side of the replayed-database snapshot that harness.mjs keeps between proof runs: what names a
 * snapshot, and storing, checking and pruning the archive files. Nothing here talks to Docker.
 *
 * A snapshot is used only when every input that shapes the starting database is unchanged (fingerprint) and
 * the archive still hashes to the value in its own file name (readSnapshot). Anything else is a full rebuild.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const KEEP = 5;
// Only files this code names are ever read or deleted.
const ARCHIVE = /^crx-proof-([0-9a-f]{64})\.([0-9a-f]{64})\.tar$/;
const PARTIAL = /^crx-proof-[0-9a-f]{64}\.[0-9a-f-]{36}\.partial$/;
const STALE_PARTIAL_MS = 60 * 60 * 1000;

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export function snapshotDir(env = process.env) {
  return env.CRX_PROOF_SNAPSHOT_DIR || path.join(tmpdir(), 'crx-proof-snapshots');
}

/** CRX_PROOF_FRESH=1 forces a full rebuild; CI always builds fresh. Neither reads nor writes a snapshot. */
export function snapshotsEnabled(env = process.env) {
  return env.CRX_PROOF_FRESH !== '1' && !env.CI;
}

/**
 * Everything that shapes the database before the checks start: the builder's own sources, the baseline files,
 * every migration file below `stopBefore` (committed or not), the image, the builder's settings, and the
 * date, because replayed migrations may store or compare today's date.
 */
export function fingerprint({ root, stopBefore, cpuLimit, imageId, now = new Date() }) {
  const hash = createHash('sha256');
  const field = (name, value) => {
    const data = Buffer.from(value);
    hash.update(`${name.length}:${name}${data.length}:`).update(data);
  };
  const file = (relative) => field(relative, readFileSync(path.join(root, relative)));
  const files = (folder, wanted) => {
    for (const entry of readdirSync(path.join(root, folder), { withFileTypes: true })
      .filter((d) => !d.isDirectory() && wanted(d.name)).map((d) => d.name).sort()) file(`${folder}/${entry}`);
  };
  field('image', imageId);
  field('stopBefore', JSON.stringify(stopBefore ?? null));
  field('cpuLimit', JSON.stringify(cpuLimit ?? null));
  field('utc-day', now.toISOString().slice(0, 10));
  field('central-day', new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(now));
  for (const source of ['scripts/smoke/undo-paths/harness.mjs', 'scripts/smoke/undo-paths/snapshot.mjs',
    'scripts/list-post-baseline-migrations.mjs', 'scripts/decompress-schema-baseline.mjs']) file(source);
  files('supabase/baselines', () => true);
  files('supabase/migrations', (name) => name.endsWith('.sql') && !(stopBefore && name >= stopBefore));
  return hash.digest('hex');
}

function remove(file) {
  try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

/** The archive for this fingerprint, verified against its own name, or null. A damaged one is deleted. */
export function readSnapshot(dir, key) {
  let names;
  try { names = readdirSync(dir); } catch { return null; }
  for (const name of names) {
    const match = ARCHIVE.exec(name);
    if (!match || match[1] !== key) continue;
    const file = path.join(dir, name);
    let data;
    try { data = readFileSync(file); } catch { continue; }   // pruned by another run
    if (sha256(data) !== match[2]) { dropSnapshot(file); continue; }
    try { utimesSync(file, new Date(), new Date()); } catch { /* recency only */ }
    return { file, data };
  }
  return null;
}

/**
 * `produce(fd)` writes the archive into a private partial file; it appears under its final name in one rename,
 * so a half-written or interrupted one is never read, and two builders of the same key cannot collide.
 */
export function writeSnapshot(dir, key, produce) {
  mkdirSync(dir, { recursive: true });
  const partial = path.join(dir, `crx-proof-${key}.${randomUUID()}.partial`);
  try {
    const fd = openSync(partial, 'wx');
    try { produce(fd, writeSync); } finally { closeSync(fd); }
    const data = readFileSync(partial);
    if (!data.length) throw new Error('empty snapshot');
    const file = path.join(dir, `crx-proof-${key}.${sha256(data)}.tar`);
    try { renameSync(partial, file); } catch (error) {
      // Another builder published the identical bytes first and is being read right now.
      if (!statSync(file, { throwIfNoEntry: false })) throw error;
    }
    return file;
  } finally { remove(partial); }
}

/** Best effort: a damaged archive that cannot be deleted is still never used. */
export function dropSnapshot(file) {
  try { remove(file); } catch { /* left for the next run to try */ }
}

/** Keeps one archive for each of the `keep` most recently used keys and clears partials left by killed runs. */
export function pruneSnapshots(dir, { keep = KEEP, now = Date.now() } = {}) {
  let names;
  try { names = readdirSync(dir); } catch { return; }
  const age = (name) => statSync(path.join(dir, name), { throwIfNoEntry: false })?.mtimeMs;
  const archives = names.filter((n) => ARCHIVE.test(n)).map((n) => [n, age(n) ?? 0]).sort((a, b) => b[1] - a[1]);
  const kept = new Set();   // two builders of one key can each leave an archive: the newer one stays
  for (const [name] of archives) {
    const key = ARCHIVE.exec(name)[1];
    if (!kept.has(key) && kept.size < keep) kept.add(key);
    else remove(path.join(dir, name));
  }
  for (const name of names.filter((n) => PARTIAL.test(n))) {
    const mtime = age(name);
    if (mtime !== undefined && now - mtime > STALE_PARTIAL_MS) remove(path.join(dir, name));
  }
}
