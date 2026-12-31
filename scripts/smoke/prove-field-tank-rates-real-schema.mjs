#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270504220000_field_tank_rates.sql.
 * Contract: docs/plans/2026-12-26-field-tank-rates-CONTRACT.md.
 *
 * Builds the production baseline plus every earlier migration in a container with no network, runs each case as the real
 * callers (authenticated role with the caller's JWT claims) before the candidate and again after it, compares every spray
 * record, bill, hold and stock row, then runs the undo file. Invented data only.
 *
 *   node scripts/smoke/prove-field-tank-rates-real-schema.mjs
 *
 * TANK_RATES_FROM=<another checkout's folder> builds the earlier migrations from that checkout (read only), to prove the candidate
 * on top of field work this branch does not have. The candidate, the undo and the smoke are always this checkout's.
 * TANK_RATES_CONTAINER=<name> keeps the container and a template `tr_base` (the state just before the candidate); a later run
 * with the same name starts again from it, and stops if an earlier migration, the baseline or the harness changed since.
 * TANK_RATES_BUILD_ONLY=1, with a container name, stops after the template is made. TANK_RATES_LOG=<file> also writes the output there.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FROM = path.resolve(process.env.TANK_RATES_FROM || HERE);
const KEEP = process.env.TANK_RATES_CONTAINER;
if (KEEP) process.env.UNDO_PATHS_CONTAINER = KEEP;
const H = await import(pathToFileURL(path.join(FROM, 'scripts', 'smoke', 'undo-paths', 'harness.mjs')).href);
const { buildContainer, docker, NAME, removeContainer, seedUsers } = H;

const CANDIDATE = '20270504220000_field_tank_rates.sql';
const OUT = [];
const CASES = [];
const say = (line) => { OUT.push(line); console.log(line); };
const adminSql = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: sql });
const earlier = readdirSync(path.join(FROM, 'supabase', 'migrations')).filter((f) => f.endsWith('.sql') && f < CANDIDATE).sort();

/** What the template was built from: every earlier migration, the baseline and the harness, as that checkout has them. */
function fingerprint() {
  const hash = createHash('sha256');
  const add = (...parts) => hash.update(parts.at(-1)).update(readFileSync(path.join(FROM, ...parts)));
  earlier.forEach((f) => add('supabase', 'migrations', f));
  readdirSync(path.join(FROM, 'supabase', 'baselines')).filter((f) => !f.startsWith('.')).sort().forEach((f) => add('supabase', 'baselines', f));
  add('scripts', 'smoke', 'undo-paths', 'harness.mjs');
  ['list-post-baseline-migrations.mjs', 'decompress-schema-baseline.mjs'].forEach((f) => add('scripts', f));
  return `tank-rates ${hash.digest('hex')}`;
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
  if (KEEP && docker(['inspect', NAME], { allowFailure: true }).status === 0) {
    assert.equal(adminSql("SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname='tr_base';").stdout.trim(), fingerprint(),
      `${NAME} has no tr_base template built from this checkout, so nothing in it was touched. Remove it if it is yours, or use another name`);
    adminSql('DROP DATABASE IF EXISTS postgres WITH (FORCE);');
    adminSql('CREATE DATABASE postgres OWNER postgres TEMPLATE tr_base;');
    settle();
    say(`DATABASE_RESET_FROM_TEMPLATE container=${NAME}`);
    return;
  }
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  if (KEEP) {
    adminSql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='postgres' AND pid<>pg_backend_pid();
      CREATE DATABASE tr_base TEMPLATE postgres; COMMENT ON DATABASE tr_base IS '${fingerprint()}';`);
    say(`TEMPLATE_CREATED container=${NAME}`);
  }
}

try {
  prepareDatabase();
  say(`EARLIER_MIGRATIONS ${earlier.length}, newest ${earlier.at(-1)}`);
  if (process.env.TANK_RATES_BUILD_ONLY === '1') say('BUILD_ONLY_DONE');
  else {
    const { prove } = await import('./field-tank-rates-proof-cases.mjs');
    prove({ H, HERE, say, CASES, CANDIDATE });
    const failed = CASES.filter((c) => !c.pass);
    say(failed.length ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.number).join(', ')}` : `PROOF_PASS ${CASES.length} cases`);
    process.exitCode = failed.length ? 1 : 0;
  }
} finally {
  if (!KEEP) removeContainer();
  if (process.env.TANK_RATES_LOG) writeFileSync(process.env.TANK_RATES_LOG, `${OUT.join('\n')}\n`);
}
