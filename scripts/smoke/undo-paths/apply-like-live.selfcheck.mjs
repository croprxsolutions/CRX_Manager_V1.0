#!/usr/bin/env node
/**
 * Self-check for harness.applyLikeLive (needs Docker; plain disposable PostgreSQL, no network, ~10s).
 * The #3150 bug: a "one transaction" guard comparing statement_timestamp() with transaction_timestamp()
 * passed under `psql -1 -f` but refused the real one-message apply. applyLikeLive must reproduce that
 * refusal, and must accept the transaction-id marker guard that replaced it.
 * Prints APPLY_LIKE_LIVE_SELFCHECK_PASS.
 */
import assert from 'node:assert/strict';
process.env.UNDO_PATHS_CONTAINER ||= `crx-apply-like-live-${process.pid}`;
const { docker, applyLikeLive, NAME } = await import('./harness.mjs');

const TIMESTAMP_GUARD = `DO $g$ BEGIN
  IF statement_timestamp() = transaction_timestamp() THEN RAISE EXCEPTION 'TIMESTAMP_GUARD_REFUSED'; END IF;
END $g$;
CREATE TABLE ts_guard_applied (id int);`;
const MARKER_GUARD = `CREATE TEMP TABLE marker_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;
DO $g$ BEGIN
  IF to_regclass('pg_temp.marker_tx') IS NULL THEN RAISE EXCEPTION 'MARKER_GUARD_REFUSED'; END IF;
  IF (SELECT transaction_id FROM pg_temp.marker_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'MARKER_GUARD_REFUSED'; END IF;
END $g$;
CREATE TABLE marker_guard_applied (id int);`;

function psqlOneFile(sql) {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1'],
    { input: sql, allowFailure: true });
}

docker(['run', '-d', '--name', NAME, '--network', 'none', '-e', 'POSTGRES_PASSWORD=postgres', 'public.ecr.aws/supabase/postgres:17.6.1.143']);
try {
  // The image restarts PostgreSQL once after its first start, so wait for a query to succeed, pause, and wait again.
  const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const up = () => docker(['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-c', 'SELECT 1;'], { allowFailure: true }).status === 0;
  for (const settle of [3000, 0]) {
    let i = 0; while (!up()) { assert.ok((i += 1) < 120, 'disposable PostgreSQL did not become ready'); pause(500); }
    pause(settle);
  }
  // Old harness shape (-1, statement by statement) lets the timestamp guard through: the gap.
  const gap = psqlOneFile(TIMESTAMP_GUARD);
  assert.equal(gap.status, 0, `psql -1 should pass the timestamp guard (the gap this helper closes):\n${gap.stderr}`);
  docker(['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-c', 'DROP TABLE ts_guard_applied;']);
  // Live shape refuses it, as the real apply would.
  const refused = applyLikeLive(TIMESTAMP_GUARD, { allowFailure: true });
  assert.notEqual(refused.status, 0, 'applyLikeLive must refuse the timestamp guard like the live apply');
  assert.match(refused.stderr, /TIMESTAMP_GUARD_REFUSED/);
  // And accepts the marker guard, committing its work.
  assert.equal(applyLikeLive(MARKER_GUARD, { allowFailure: true }).status, 0, 'applyLikeLive must accept the marker guard');
  const made = docker(['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-A', '-t', '-c', "SELECT to_regclass('public.marker_guard_applied') IS NOT NULL;"]);
  assert.equal(made.stdout.trim(), 't', 'the marker-guarded apply must commit');
  // Too big for one psql -c argument: refused by name, never a confusing shell error.
  assert.throws(() => applyLikeLive(`SELECT 1;\n${'-- pad\n'.repeat(20_000)}`), /128 KiB argument limit/);
  console.log('APPLY_LIKE_LIVE_SELFCHECK_PASS');
} finally {
  docker(['rm', '-f', NAME], { allowFailure: true });
}
