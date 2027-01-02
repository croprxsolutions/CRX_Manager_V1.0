/**
 * Local Docker integration test. Run: node scripts/smoke/undo-paths/snapshot.integration.mjs
 * Compare the same starting database before and after restoration, including ownership,
 * grants, rows and sequences. Never print or write the logical dumps.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildContainer, docker, NAME, removeContainer } from './harness.mjs';
import { snapshotsEnabled } from './snapshot.mjs';

function digest(command) {
  const dump = docker(['exec', NAME, ...command]).stdout;
  assert.ok(dump.includes('PostgreSQL database') && dump.includes('dump complete'), 'incomplete database dump');
  // PostgreSQL generates a different psql restriction token for every dump.
  const stable = dump.replace(/^\\(?:un)?restrict [a-zA-Z0-9]+$/gm, '');
  return createHash('sha256').update(stable).digest('hex');
}

function measure(dir, expected) {
  const log = execFileSync(process.execPath, [import.meta.filename, '--measure'], {
    encoding: 'utf8',
    env: { ...process.env, CRX_PROOF_SNAPSHOT_DIR: dir, UNDO_PATHS_CONTAINER: '' },
  });
  assert.ok(log.includes(expected), `expected ${expected}, a fallback rebuild is not a restore`);
  return JSON.parse(log.trim().split('\n').at(-1));
}

assert.ok(snapshotsEnabled(), 'run locally without CI or CRX_PROOF_FRESH=1');
if (process.argv[2] === '--measure') {
  assert.ok(process.env.CRX_PROOF_SNAPSHOT_DIR && !process.env.UNDO_PATHS_CONTAINER, 'use the test runner');
  try {
    buildContainer();
    console.log(JSON.stringify({
      roles: digest(['pg_dumpall', '-U', 'supabase_admin', '--globals-only', '--no-role-passwords']),
      database: digest(['pg_dump', '-U', 'supabase_admin', '--create', 'postgres']),
    }));
  } finally {
    removeContainer();
  }
} else {
  const dir = mkdtempSync(path.join(tmpdir(), 'crx-restore-test-'));
  try {
    const fresh = measure(dir, 'saved replayed snapshot');
    const restored = measure(dir, 'from replayed snapshot');
    assert.deepEqual(restored, fresh, 'restored proof database differs from the fresh build');
    console.log('SNAPSHOT_RESTORE_PASS');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
