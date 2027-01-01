#!/usr/bin/env node
/**
 * Disposable real-schema proof for field job billing, PR 1 (the math and the preview; writes no invoice):
 * supabase/migrations/20270504080000_field_billing_preview.sql.
 * Contract: docs/plans/field-application/CONTRACT-field-billing.md; expected cents: SCENARIOS.md and scenarios-calc.py.
 *
 * Builds the production baseline plus every post-baseline migration before the candidate in a container with no
 * network, applies the candidate as one message, then runs each case as the real callers (authenticated role with
 * the caller's JWT claims). Invented data only.
 *
 *   node scripts/smoke/prove-field-billing-preview-real-schema.mjs
 *
 * Iterating: FIELDBILL_CONTAINER=<name> keeps the container and a template database `fbill_base` (state just before the
 * candidate); a later run with the same name resets from the template instead of rebuilding. FIELDBILL_BUILD_ONLY=1
 * stops after the template is made.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

if (process.env.FIELDBILL_CONTAINER) process.env.UNDO_PATHS_CONTAINER = process.env.FIELDBILL_CONTAINER;
const H = await import('./undo-paths/harness.mjs');
const { attempt, applyAsOneMessage, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } = H;

export const CANDIDATE = '20270504080000_field_billing_preview.sql';
export const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'field-billing-preview-reverse.sql');
const KEEP = Boolean(process.env.FIELDBILL_CONTAINER);
// Beside the checkout, outside the repository, like the 2.2 proof.
const PROOF_DIR = process.env.FIELDBILL_PROOF_DIR || path.join(ROOT, '..', 'field-db-proof', '3.1-preview');
export const SQL = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
export const HASH = createHash('sha256').update(SQL, 'utf8').digest('hex');
// Sol r2 LOW: a reused template is trusted only for the exact earlier migrations it was built from.
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');
const BASE_HASH = (() => {
  const h = createHash('sha256');
  // Sol r3 LOW: the baseline files and the build scripts that replay them are inputs too.
  const inputs = [
    ...readdirSync(MIGRATIONS_DIR).filter((x) => x.endsWith('.sql') && x < CANDIDATE).sort().map((x) => path.join(MIGRATIONS_DIR, x)),
    ...readdirSync(path.join(ROOT, 'supabase', 'baselines')).sort().map((x) => path.join(ROOT, 'supabase', 'baselines', x)),
    path.join(ROOT, 'scripts', 'decompress-schema-baseline.mjs'),
    path.join(ROOT, 'scripts', 'list-post-baseline-migrations.mjs'),
    path.join(ROOT, 'scripts', 'smoke', 'undo-paths', 'harness.mjs'),
  ];
  for (const file of inputs) {
    h.update(path.relative(ROOT, file)).update('\0').update(readFileSync(file)).update('\0');
  }
  return h.digest('hex');
})();
export const OUT = [];
export const CASES = [];

export function say(line) { OUT.push(line); console.log(line); }
function adminSql(sql, db = 'template1') {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', db, '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql });
}
function containerExists() {
  return docker(['inspect', NAME], { allowFailure: true }).status === 0;
}
function hasTemplate() {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-A', '-t'],
    { input: "SELECT COALESCE(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname='fbill_base';", allowFailure: true })
    .stdout.trim() === BASE_HASH;
}

export function prepareDatabase() {
  if (KEEP && containerExists() && hasTemplate()) {
    // Fresh copy of the pre-candidate state for this run.
    adminSql('DROP DATABASE IF EXISTS postgres WITH (FORCE);');
    adminSql('CREATE DATABASE postgres OWNER postgres TEMPLATE fbill_base;');
    // pg_net's worker can crash the server once when its database is swapped; Postgres recovers by itself. Go on only when
    // both background workers have stayed up on the new database for three seconds. Never restart the container: its data
    // lives in memory, so a restart loses the template.
    let steady = 0;
    for (let i = 0; i < 120 && steady < 6; i += 1) {
      const up = docker(['exec', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-A', '-t', '-c',
        "SELECT count(DISTINCT backend_type) FROM pg_stat_activity WHERE datname = 'postgres' AND backend_type ~ '^pg_(cron|net)'"], { allowFailure: true });
      steady = up.status === 0 && up.stdout.trim() === '2' ? steady + 1 : 0;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
    if (steady < 6) throw new Error(`container ${NAME} did not settle after the reset`);
    say(`DATABASE_RESET_FROM_TEMPLATE container=${NAME}`);
    return;
  }
  if (KEEP && containerExists()) {
    // The kept container's template was built from other inputs (or has no stamp). Sol r3: never remove a container
    // this runner may not own unless told to.
    if (process.env.FIELDBILL_REBUILD !== '1') {
      throw new Error(`container ${NAME} has no matching fbill_base stamp; set FIELDBILL_REBUILD=1 to remove and rebuild it`);
    }
    docker(['rm', '-f', NAME], { allowFailure: true });
    say(`TEMPLATE_STALE_REBUILD container=${NAME}`);
  }
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  if (KEEP) {
    // Background workers (cron, net) hold sessions on postgres; end them right before copying.
    adminSql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='postgres' AND pid<>pg_backend_pid();
      CREATE DATABASE fbill_base TEMPLATE postgres;
      COMMENT ON DATABASE fbill_base IS '${BASE_HASH}';`);
    say(`TEMPLATE_CREATED container=${NAME}`);
  }
}

export { H };

const isMain = import.meta.url === `file://${process.argv[1]?.replaceAll('\\', '/')}` || process.argv[1]?.endsWith('prove-field-billing-preview-real-schema.mjs');
if (isMain) {
  try {
    if (process.env.FIELDBILL_BUILD_ONLY === '1' && !KEEP) throw new Error('FIELDBILL_BUILD_ONLY needs FIELDBILL_CONTAINER, or there is no template to keep');
    prepareDatabase();
    if (process.env.FIELDBILL_BUILD_ONLY === '1') { say('BUILD_ONLY_DONE'); process.exit(0); }
    const { prove } = await import('./field-billing-preview-proof-cases.mjs');
    await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn });
    const failed = CASES.filter((c) => !c.pass);
    say(failed.length ? `PROOF_FAIL ${failed.length} of ${CASES.length}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${HASH}`);
    mkdirSync(PROOF_DIR, { recursive: true });
    writeFileSync(path.join(PROOF_DIR, 'cases.json'), `${JSON.stringify({ candidate: CANDIDATE, sha256: HASH, cases: CASES }, null, 2)}\n`);
    writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`);
    process.exitCode = failed.length ? 1 : 0;
  } finally {
    if (!KEEP) removeContainer();
  }
}
