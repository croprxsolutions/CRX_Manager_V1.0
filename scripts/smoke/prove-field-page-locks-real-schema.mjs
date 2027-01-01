#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270505160000_page_off_locks_job_extras.sql.
 * Contract: docs/plans/2026-12-29-page-off-means-off-CONTRACT.md.
 *
 * Builds the production baseline plus every earlier migration in a container with no network, runs each case as the real
 * callers (authenticated role with the caller's JWT claims) before the candidate, applies it as one message, runs the same
 * cases again, undoes it, checks the database is the one it started from, and applies it once more. Invented data only.
 *
 *   node scripts/smoke/prove-field-page-locks-real-schema.mjs
 *
 * Each run makes its own container, crx-proof-page-locks-<process>-<time>, and removes that one only, at the end.
 * PAGE_LOCKS_KEEP=1 leaves it, with a template `pl_base` (the state just before the candidate). PAGE_LOCKS_CONTAINER=<that name>
 * starts again from the template, and stops if an earlier migration, the baseline or the harness changed since; a container this
 * run did not make is never removed. PAGE_LOCKS_BUILD_ONLY=1 stops once the database is made. PAGE_LOCKS_LOG=<file> also
 * writes the whole output there.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const KEEP = process.env.PAGE_LOCKS_KEEP === '1';
process.env.UNDO_PATHS_CONTAINER = process.env.PAGE_LOCKS_CONTAINER || `crx-proof-page-locks-${process.pid}-${Date.now().toString(36)}`;
const H = await import('./undo-paths/harness.mjs');
const { buildContainer, docker, NAME, removeContainer, ROOT, seedUsers } = H;

const CANDIDATE = '20270505160000_page_off_locks_job_extras.sql';
const OUT = [];
const CASES = [];
const say = (line) => { OUT.push(line); console.log(line); };
const adminSql = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: sql });

/** What the template was built from: every earlier migration, the baseline and the harness, as this checkout has them. */
function fingerprint() {
  const hash = createHash('sha256');
  const add = (...parts) => hash.update(parts.at(-1)).update(readFileSync(path.join(ROOT, ...parts)));
  const files = (...dir) => readdirSync(path.join(ROOT, ...dir)).filter((f) => !f.startsWith('.')).sort();
  files('supabase', 'migrations').filter((f) => f.endsWith('.sql') && f < CANDIDATE).forEach((f) => add('supabase', 'migrations', f));
  files('supabase', 'baselines').forEach((f) => add('supabase', 'baselines', f));
  add('scripts', 'smoke', 'undo-paths', 'harness.mjs');
  return `page-locks ${hash.digest('hex')}`;
}

/** Go on only when both background workers have stayed up on the new database for three seconds (one can crash once). */
function settle() {
  let steady = 0;
  for (let i = 0; i < 240 && steady < 6; i += 1) {
    const up = docker(['exec', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-A', '-t', '-c',
      "SELECT count(DISTINCT backend_type) FROM pg_stat_activity WHERE datname = 'postgres' AND backend_type ~ '^pg_(cron|net)'"], { allowFailure: true });
    steady = up.status === 0 && up.stdout.trim() === '2' ? steady + 1 : 0;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
  assert.ok(steady >= 6, `container ${NAME} did not settle after the reset`);
}

function prepareDatabase() {
  if (docker(['inspect', NAME], { allowFailure: true }).status === 0) {
    assert.equal(adminSql("SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname='pl_base';").stdout.trim(), fingerprint(),
      `${NAME} has no pl_base template built from this checkout, so nothing in it was touched. Remove it if it is yours`);
    adminSql('DROP DATABASE IF EXISTS postgres WITH (FORCE);');
    adminSql('CREATE DATABASE postgres OWNER postgres TEMPLATE pl_base;');
    settle();
    say(`DATABASE_RESET_FROM_TEMPLATE container=${NAME}`);
    return;
  }
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  if (KEEP) {
    adminSql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='postgres' AND pid<>pg_backend_pid();
      CREATE DATABASE pl_base TEMPLATE postgres; COMMENT ON DATABASE pl_base IS '${fingerprint()}';`);
    say(`TEMPLATE_CREATED container=${NAME}`);
  }
}

async function runCases() {
  const { prove } = await import('./field-page-locks-proof-cases.mjs');
  await prove({ H, say, CASES, CANDIDATE });
  const failed = CASES.filter((c) => !c.pass);
  say(failed.length ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.name).join('; ')}` : `PROOF_PASS ${CASES.length} cases`);
  process.exitCode = failed.length ? 1 : 0;
}

try {
  prepareDatabase();
  if (process.env.PAGE_LOCKS_BUILD_ONLY === '1') say('BUILD_ONLY_DONE');
  else await runCases();
} finally {
  if (process.env.PAGE_LOCKS_LOG) writeFileSync(process.env.PAGE_LOCKS_LOG, `${OUT.join('\n')}\n`);
  // The harness removes it only when this run's own `docker run` made it, so a lost race or a named container stays.
  if (!KEEP) removeContainer();
}
