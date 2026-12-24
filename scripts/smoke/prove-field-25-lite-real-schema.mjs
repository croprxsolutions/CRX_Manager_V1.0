#!/usr/bin/env node
/**
 * Disposable real-schema proof for Field Application 2.5 (lite):
 * supabase/migrations/20270502010000_field_25_lite_usage_and_corrections.sql.
 * Contract: docs/plans/2026-12-21-field-25-lite-CONTRACT.md (section 4 lists the cases).
 *
 * Builds the production baseline plus every post-baseline migration before the candidate in a container with no
 * network, applies the candidate as one message, then runs each case as the real callers (authenticated role with
 * the caller's JWT claims). Invented data only.
 *
 *   node scripts/smoke/prove-field-25-lite-real-schema.mjs
 *
 * Iterating: FIELD25_CONTAINER=<name> keeps the container and a template database `f25_base` (state just before the
 * candidate); a later run with the same name resets from the template instead of rebuilding. FIELD25_BUILD_ONLY=1
 * stops after the template is made.
 *
 * FIELD25_ON_TOP=<migration file>[,<migration file>] runs the same cases with those later migrations applied, in that order, right
 * after the candidate; their reverses, newest first in FIELD25_ON_TOP_REVERSE=<smoke file>[,...], run before
 * 2.5's own. CONTRACT-field-billing.md, "Before PR 2", has the whole command for 20270503020000.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

if (process.env.FIELD25_CONTAINER) process.env.UNDO_PATHS_CONTAINER = process.env.FIELD25_CONTAINER;
const H = await import('./undo-paths/harness.mjs');
const { attempt, applyAsOneMessage, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } = H;

const CANDIDATE = '20270502010000_field_25_lite_usage_and_corrections.sql';
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'field-25-lite-reverse.sql');
const KEEP = Boolean(process.env.FIELD25_CONTAINER);
// Outside the repository, like the 2.2 proof (C:\CRX_wt\field-db-proof\2.2).
const PROOF_DIR = process.env.FIELD25_PROOF_DIR || 'C:\\CRX_wt\\field-db-proof\\2.5-lite';
const SQL = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const HASH = createHash('sha256').update(SQL, 'utf8').digest('hex');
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
const OUT = [];
const CASES = [];
const onTop = (name, ...dir) => (process.env[name] || '').split(',').filter(Boolean).map((f) => path.join(ROOT, ...dir, f));
const LATER = onTop('FIELD25_ON_TOP', 'supabase', 'migrations');
const LATER_REVERSE = onTop('FIELD25_ON_TOP_REVERSE', 'scripts', 'smoke');

function say(line) { OUT.push(line); console.log(line); }
function adminSql(sql, db = 'template1') {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', db, '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql });
}
function containerExists() {
  return docker(['inspect', NAME], { allowFailure: true }).status === 0;
}
function hasTemplate() {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-A', '-t'],
    { input: "SELECT COALESCE(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname='f25_base';", allowFailure: true })
    .stdout.trim() === BASE_HASH;
}

function prepareDatabase() {
  if (KEEP && containerExists() && hasTemplate()) {
    // Fresh copy of the pre-candidate state for this run.
    adminSql('DROP DATABASE IF EXISTS postgres WITH (FORCE);');
    adminSql('CREATE DATABASE postgres OWNER postgres TEMPLATE f25_base;');
    say(`DATABASE_RESET_FROM_TEMPLATE container=${NAME}`);
    return;
  }
  if (KEEP && containerExists()) {
    // The kept container's template was built from other inputs (or has no stamp). Sol r3: never remove a container
    // this runner may not own unless told to.
    if (process.env.FIELD25_REBUILD !== '1') {
      throw new Error(`container ${NAME} has no matching f25_base stamp; set FIELD25_REBUILD=1 to remove and rebuild it`);
    }
    docker(['rm', '-f', NAME], { allowFailure: true });
    say(`TEMPLATE_STALE_REBUILD container=${NAME}`);
  }
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  if (KEEP) {
    // Background workers (cron, net) hold sessions on postgres; end them right before copying.
    adminSql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='postgres' AND pid<>pg_backend_pid();
      CREATE DATABASE f25_base TEMPLATE postgres;
      COMMENT ON DATABASE f25_base IS '${BASE_HASH}';`);
    say(`TEMPLATE_CREATED container=${NAME}`);
  }
}

const isMain = import.meta.url === `file://${process.argv[1].replaceAll('\\', '/')}` || process.argv[1]?.endsWith('prove-field-25-lite-real-schema.mjs');
if (isMain) {
  try {
    prepareDatabase();
    if (process.env.FIELD25_BUILD_ONLY === '1') { say('BUILD_ONLY_DONE'); process.exit(0); }
    const { prove } = await import('./field-25-lite-proof-cases.mjs');
    await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn,
      afterApply: () => LATER.forEach((file) => {
        const r = applyAsOneMessage(file, { allowFailure: true });
        assert.equal(r.status, 0, `${file} failed:\n${r.stderr}`);
        say(`ON_TOP_APPLY_OK ${path.basename(file)} sha256=${createHash('sha256').update(readFileSync(file, 'utf8').replaceAll('\r\n', '\n'), 'utf8').digest('hex')}`);
      }),
      beforeReverse: () => LATER_REVERSE.forEach((file) => psql(readFileSync(file, 'utf8').replaceAll('\r\n', '\n'))) });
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
