#!/usr/bin/env node
/**
 * Self-test for harness.applyAsOneMessage (R10). Needs Docker, uses a bare throwaway database (no
 * migrations replayed, no network, never live). Proves the helper catches the #3150 bug:
 *   - OLD guard (transaction_timestamp() = statement_timestamp()) must be REFUSED when sent as one message;
 *   - the ON COMMIT DROP marker guard #3150 adopted must PASS as one message and be REFUSED under autocommit.
 * Run: node scripts/smoke/undo-paths/apply-as-one-message.selftest.mjs   Prints APPLY_AS_ONE_MESSAGE_SELFTEST_PASS.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER = `crx-one-message-selftest-${process.pid}`;
const h = await import('./harness.mjs');
const dir = mkdtempSync(path.join(tmpdir(), 'one-message-'));
const files = [];
const mig = (name, guard) => {
  const file = path.join(dir, name);
  writeFileSync(file, `${guard}\nCREATE TABLE public.t_${name.slice(0, 14)} (x int);\n`, 'utf8');
  files.push(file);
  return file;
};
// The old pattern: refuses when the two clocks are equal (true under autocommit AND, wrongly, for one message).
const OLD = `DO $g$ BEGIN
  IF transaction_timestamp() = statement_timestamp() THEN RAISE EXCEPTION 'ONE_TRANSACTION_REFUSED'; END IF;
END $g$;`;
// The pattern #3150 adopted: a marker that only survives inside the transaction that created it.
const MARKER = `CREATE TEMP TABLE selftest_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;
DO $g$ BEGIN
  IF to_regclass('pg_temp.selftest_tx') IS NULL THEN RAISE EXCEPTION 'ONE_TRANSACTION_REFUSED'; END IF;
  IF (SELECT transaction_id FROM pg_temp.selftest_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN RAISE EXCEPTION 'ONE_TRANSACTION_REFUSED'; END IF;
END $g$;`;
try {
  h.docker(['run', '-d', '--name', h.NAME, '--network', 'none', '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=256m', '-e', 'POSTGRES_PASSWORD=postgres', 'public.ecr.aws/supabase/postgres:17.6.1.143']);
  for (let i = 0; i < 120 && h.docker(['exec', h.NAME, 'pg_isready', '-U', 'postgres'], { allowFailure: true }).status !== 0; i += 1) await new Promise((r) => setTimeout(r, 500));
  await new Promise((r) => setTimeout(r, 1500));
  h.psql('CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text NOT NULL, statements text[]);');

  const old = h.applyAsOneMessage(mig('20990101000001_old_guard.sql', OLD), { allowFailure: true });
  assert.notEqual(old.status, 0, 'old timestamp guard must FAIL when applied as one message');
  assert.match(old.stderr, /ONE_TRANSACTION_REFUSED/);
  assert.equal(h.scalar('SELECT count(*) FROM supabase_migrations.schema_migrations;'), '0', 'a refused apply leaves no ledger row');

  h.applyAsOneMessage(mig('20990101000002_marker_guard.sql', MARKER));
  assert.equal(h.scalar("SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '20990101000002_marker_guard';"), '1');

  // A 400 KB file (past the per-argument limit that broke the first `psql -c "$(cat ...)"` version).
  h.applyAsOneMessage(mig('20990101000003_big_file.sql', `${MARKER.replace(/selftest_tx/g, 'selftest_tx3')}
-- ${'x'.repeat(400000)}`));
  assert.equal(h.scalar("SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '20990101000003_big_file';"), '1');

  const alone = h.psql(`${MARKER}\nSELECT 1;`, { allowFailure: true });
  assert.match(alone.stderr, /ONE_TRANSACTION_REFUSED/, 'marker guard must still refuse under autocommit');
  console.log('APPLY_AS_ONE_MESSAGE_SELFTEST_PASS');
} finally {
  h.docker(['rm', '-f', h.NAME], { allowFailure: true });
  for (const f of files) unlinkSync(f);
  rmdirSync(dir);
}
