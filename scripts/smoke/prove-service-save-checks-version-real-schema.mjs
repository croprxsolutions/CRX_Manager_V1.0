#!/usr/bin/env node
/**
 * #2914: a service save from an older tab can no longer put back an old rate. Uses the disposable, network-disabled
 * undo-paths database, as far as the migration, then the migration, its undo script and the migration again.
 * Run: node scripts/smoke/prove-service-save-checks-version-real-schema.mjs
 * Success token: SERVICE_SAVE_CHECKS_VERSION_PROOF_PASS
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  NAME, ROOT, USERS, asUser, attempt, buildContainer, id, psql, refuse, removeContainer, scalar, seedUsers,
} from './undo-paths/harness.mjs';

const MIGRATION = '20270506170000_service_save_checks_version.sql';
const REVERSE = 'application-service-save-version-reverse.sql';
const SERVICE = id('2914');
const VENDOR = id('2914b');

function apply(directory, file) {
  const sql = readFileSync(path.join(ROOT, directory, file), 'utf8').replaceAll('\r\n', '\n');
  psql(`BEGIN;\n${sql}\nCOMMIT;`);
}

const fixture = `
  INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, sort_order, updated_at)
  VALUES ('${SERVICE}', '[PROVER] Service', 1000, 300, true, 0, '2020-01-01T00:00:00.123456+00');`;
const row = (service = SERVICE) => `(SELECT concat_ws('/', name, default_rate_per_acre_cents, cost_per_acre_cents, is_active::int, outside_vendor_id)
  FROM public.application_services WHERE id = '${service}')`;
const keySaved = (key) => `EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key = '${key}')::text`;
/** Sent as the screen sends it: named arguments, and the version as the text the browser read. */
function save({ name, rate, key, version, active = true, cost = 'NULL', service = `'${SERVICE}'`, extra = '' }) {
  return `public.admin_save_application_service(p_service_id => ${service}, p_name => '${name}', p_default_rate_per_acre_cents => ${rate},
    p_cost_per_acre_cents => ${cost}, p_is_active => ${active}, p_sort_order => 0, p_vehicle_id => NULL, p_idempotency_key => '${key}'${extra}${
    version ? `, p_expected_updated_at => ${version}` : ''})`;
}

/** One admin raises the rate, another renames the service in a tab opened before that. */
function oldTab(versioned) {
  const version = versioned ? 'f0::timestamptz' : undefined;
  return attempt(USERS.admin, `
    ${fixture}
    f0 := (SELECT to_jsonb(updated_at) #>> '{}' FROM public.application_services WHERE id = '${SERVICE}');
    ${asUser(`r := ${save({ name: 'Service', rate: 1200, cost: 400, key: 'svc-newer', version })};`)}
    ${refuse(`PERFORM ${save({ name: 'Renamed', rate: 1000, cost: 300, key: 'svc-old-tab', version })};`)}
    v := split_part(t, ':', 1) || '|' || ${row()} || '|' || ${keySaved('svc-old-tab')};`);
}

/** The reply's version is good for the next save; an exact retry returns the same reply, also after somebody else's save. */
function nextSaves() {
  const first = save({ name: 'One', rate: 1100, key: 'svc-one', version: 'f0::timestamptz' });
  return attempt(USERS.admin, `
    ${fixture}
    f0 := '2020-01-01T00:00:00.123456+00:00';
    ${asUser(`r := ${first}; r2 := ${first};`)}
    IF r2 IS DISTINCT FROM r THEN RAISE EXCEPTION 'the exact retry did not return the saved reply'; END IF;
    IF (r ->> 'updated_at')::timestamptz IS DISTINCT FROM (SELECT updated_at FROM public.application_services WHERE id = '${SERVICE}') THEN
      RAISE EXCEPTION 'the reply does not carry the saved version'; END IF;
    f1 := r ->> 'updated_at';
    ${asUser(`r3 := ${save({ name: 'Two', rate: 1300, key: 'svc-two', version: 'f1::timestamptz' })}; r2 := ${first};`)}
    v := (r2 = r)::text || '|' || ${row()};`);
}

/** A save whose reply was lost: a changed form or a re-read service never gets the old success back under the same key. */
function lostReply() {
  const rename = (name, rate, key, version) => `${refuse(`PERFORM ${save({ name, rate, key, version })};`)}
    v := coalesce(v || '|', '') || split_part(t, ':', 1);`;
  return attempt(USERS.admin, `
    ${fixture}
    f0 := '2020-01-01T00:00:00.123456+00:00';
    ${asUser(`r := ${save({ name: 'Lost', rate: 1200, key: 'svc-lost', version: 'f0::timestamptz' })};
      f1 := r ->> 'updated_at';
      r2 := ${save({ name: 'Newer', rate: 1500, key: 'svc-somebody', version: 'f1::timestamptz' })};
      f1 := r2 ->> 'updated_at';`)}
    ${rename('Changed form', 1300, 'svc-lost', 'f0::timestamptz')}
    ${rename('Changed form', 1300, 'svc-fresh', 'f0::timestamptz')}
    ${rename('Lost', 1200, 'svc-lost', 'f1::timestamptz')}
    v := v || '|' || ${row()};`);
}

/** A retired service cannot be switched on again, and a company cannot be put back, by an old tab. */
function oldTabOtherFields() {
  return attempt(USERS.admin, `
    ${fixture}
    INSERT INTO public.vendors (id, name) VALUES ('${VENDOR}', '[PROVER] Company');
    f0 := '2020-01-01T00:00:00.123456+00:00';
    ${asUser(`r := ${save({ name: 'Service', rate: 1000, active: false, key: 'svc-off', version: 'f0::timestamptz' })};`)}
    ${refuse(`PERFORM ${save({ name: 'Service', rate: 1000, key: 'svc-on', version: 'f0::timestamptz', extra: `, p_outside_vendor_id => '${VENDOR}'` })};`)}
    v := split_part(t, ':', 1) || '|' || ${row()};`);
}

const createTwice = () => attempt(USERS.admin, `
  ${asUser(`r := ${save({ name: 'New one', rate: 500, key: 'svc-create', service: 'NULL' })};
    r2 := ${save({ name: 'New two', rate: 800, key: 'svc-create', service: 'NULL' })};`)}
  v := (r = r2)::text || '|' || (SELECT count(*) FROM public.application_services WHERE name IN ('New one', 'New two'));`);

const refusedFor = (uid) => attempt(uid, `
  ${fixture}
  ${refuse(`PERFORM ${save({ name: 'Taken', rate: 1, key: 'svc-other-role', version: `'2020-01-01T00:00:00.123456+00:00'` })};`)}
  v := split_part(t, ':', 1) || '|' || ${row()};`);

/** Two admins press Save at the same moment: the second waits for the first, then meets the check. */
async function sameMoment() {
  psql(fixture);
  const run = (name, rate, hold) => new Promise((resolve) => {
    const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t']);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', () => resolve(out));
    child.stdin.end(`BEGIN;
      SELECT set_config('request.jwt.claims', '{"sub":"${USERS.admin}","role":"authenticated"}', true), set_config('request.jwt.claim.sub', '${USERS.admin}', true);
      SET LOCAL ROLE authenticated;
      SELECT 'ASKED ' || extract(epoch FROM clock_timestamp());
      SELECT 'SAVED' FROM (SELECT ${save({ name, rate, key: `svc-race-${name}`, version: `'2020-01-01T00:00:00.123456+00:00'` })}) s;
      SELECT pg_sleep(${hold});
      SELECT 'DONE ' || extract(epoch FROM clock_timestamp());
      COMMIT;`);
  });
  const first = run('First', 1400, 8);
  // The second starts only once the first holds the row: seen from a third connection, which is refused the lock.
  for (let n = 0; psql(`SELECT 1 FROM public.application_services WHERE id = '${SERVICE}' FOR UPDATE NOWAIT;`, { allowFailure: true }).status === 0; n += 1) {
    assert.ok(n < 100, 'the first save never took the row');
  }
  const second = run('Second', 900, 0);
  const [a, b] = await Promise.all([first, second]);
  const at = (out, word) => Number(out.match(new RegExp(`${word} ([0-9.]+)`))?.[1]);
  assert.ok(at(b, 'ASKED') < at(a, 'DONE'), 'the second save must ask while the first still holds the row');
  assert.match(a, /SAVED/);
  assert.match(b, /APPLICATION_SERVICE_CHANGED/);
  assert.doesNotMatch(b, /SAVED/);
  assert.equal(scalar(`SELECT ${row()};`), 'First/1400/300/1');
  psql(`DELETE FROM public.application_services WHERE id = '${SERVICE}';`, { user: 'supabase_admin' });
}

const signature = () => scalar(`SELECT string_agg(p.oid::regprocedure::text || ' ' || coalesce(p.proacl::text, ''), ';')
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'admin_save_application_service';`);

function before() {
  assert.equal(oldTab(false), 'ok|NOT REFUSED|Renamed/1000/300/1|true', 'without the check an older tab puts the old rate and cost back');
}

try {
  buildContainer({ stopBefore: MIGRATION });
  seedUsers();
  const original = signature();
  before();

  apply('supabase/migrations', MIGRATION);
  assert.match(signature(), /,timestamp with time zone\) /);
  assert.equal(oldTab(true), 'ok|APPLICATION_SERVICE_CHANGED|Service/1200/400/1|false');
  assert.equal(nextSaves(), 'ok|true|Two/1300/300/1');
  assert.equal(lostReply(), 'ok|IDEMPOTENCY_CROSS_OP_KEY_REUSE|APPLICATION_SERVICE_CHANGED|IDEMPOTENCY_CROSS_OP_KEY_REUSE|Newer/1500/300/1');
  assert.equal(oldTabOtherFields(), 'ok|APPLICATION_SERVICE_CHANGED|Service/1000/300/0');
  assert.equal(createTwice(), 'ok|true|1');
  assert.equal(oldTab(false), 'ok|NOT REFUSED|Renamed/1000/300/1|true', 'an app version from before this change still saves');
  for (const uid of [USERS.rep, USERS.driver]) assert.equal(refusedFor(uid), 'ok|INSUFFICIENT_ROLE|[PROVER] Service/1000/300/1');
  await sameMoment();
  assert.throws(() => apply('supabase/migrations', MIGRATION), /APPLICATION_SERVICE_VERSION_PREFLIGHT/, 'a second apply is refused');

  apply('scripts/smoke', REVERSE);
  assert.equal(signature(), original, 'the undo script gives back the same function and grants');
  before();
  assert.throws(() => apply('scripts/smoke', REVERSE), /APPLICATION_SERVICE_VERSION_REVERSE/, 'a second undo is refused');
  apply('supabase/migrations', MIGRATION);
  assert.equal(oldTab(true), 'ok|APPLICATION_SERVICE_CHANGED|Service/1200/400/1|false');
  console.log('SERVICE_SAVE_CHECKS_VERSION_PROOF_PASS');
} finally {
  removeContainer();
}
