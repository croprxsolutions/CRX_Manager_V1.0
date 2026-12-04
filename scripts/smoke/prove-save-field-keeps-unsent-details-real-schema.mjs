#!/usr/bin/env node
/**
 * Real-schema proof for 20270417075000_save_field_writes_only_changed_details.sql (#2930: a save from an older Field
 * Setup tab could undo another user's change of field owner).
 *
 * Builds the production baseline plus every migration before the candidate in a network-disabled PostgreSQL container
 * (scripts/smoke/undo-paths/harness.mjs), then:
 *   0. BEFORE the candidate: the two-tab bug happens (a stale notes-only save puts the old owner back), and the new
 *      screen's extra "changed_columns" key is ignored without wiping anything (either deploy order is safe);
 *   1. applies the candidate (one transaction); grants and SECURITY DEFINER/search_path unchanged;
 *   2. the same two tabs: the other user's owner change stays and this user's note is saved;
 *   3. a waiting save keeps the other session's details and ranks the committed owner as main payer;
 *   4. omitted and empty lists behave as documented on edits (including activity), and a create writes every detail;
 *   5. malformed changed_columns, a listed detail missing from the payload, a non-object payload, and a missing field are refused;
 *   6. a lost-reply retry returns the stored result without writing again, and a changed retry is refused.
 *
 * Run: node scripts/smoke/prove-save-field-keeps-unsent-details-real-schema.mjs   (needs Docker; never touches live)
 * Prints SAVE_FIELD_KEEPS_UNSENT_DETAILS_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, scalar, psql, attempt, asUser, claims, refuse, id, USERS, ROOT, NAME, docker } from './undo-paths/harness.mjs';

const CANDIDATE = '20270417075000_save_field_writes_only_changed_details.sql';
const candidate = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const PSQL = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];

const [A, B] = ['c1', 'c2'].map(id);
const F1 = id('f1');
const DETAILS = { field_name: 'North 80', legal_description: null, county: 'Cook', state: 'IL', total_acres: 80, fsa_farm_number: null,
  fsa_tract_number: null, fsa_field_number: null, crop_type: 'corn', soil_type: null, irrigation: false, notes: 'first', is_active: true };
const payload = (over) => `'${JSON.stringify({ ...DETAILS, customer_id: A, ...over })}'::jsonb`;
const call = (field, body, key) => `u := public.save_field(${field ? `'${field}'` : 'NULL'}, ${body}, NULL, NULL, '${key}'); v := u::text;`;
const save = (uid, field, body, key) => attempt(uid, asUser(call(field, body, key)), { commit: true });
const refused = (uid, field, body, key) => attempt(uid, `${refuse(call(field, body, key))} v := t;`);
const row = (field) => scalar(`SELECT customer_id || '|' || field_name || '|' || coalesce(county, '-') || '|' || coalesce(notes, '-') FROM public.fields WHERE id = '${field}';`);
const reset = () => psql(`UPDATE public.fields SET customer_id = '${A}', field_name = 'North 80', county = 'Cook', notes = 'first' WHERE id = '${F1}';`);
const fieldActivity = (field) => `FROM public.activity_feed WHERE event_type = 'field_saved' AND related_entity_id = '${field}'`;

function startSaveSession(tag, uid, body, billing = 'NULL') {
  const client = spawn('docker', [...PSQL, '-A', '-t'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  client.stdout.on('data', (data) => { output += data; });
  client.stderr.on('data', (data) => { output += data; });
  client.on('error', (error) => { output += error.message; });
  client.stdin.on('error', (error) => { output += error.message; });
  const done = new Promise((resolve) => client.on('close', resolve));
  client.stdin.write(`SET application_name = '${tag}';
    SET statement_timeout = '30s'; SET idle_in_transaction_session_timeout = '30s';
    BEGIN; ${claims(uid)}
    SET LOCAL ROLE authenticated;
    SELECT public.save_field('${F1}', ${body}, ${billing}, NULL, '${tag}');\n`);
  return { done, output: () => output, commit: () => client.stdin.end('COMMIT;\n') };
}

async function waitForSession(query, failure) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (scalar(query) === 't') return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(failure());
}

// The two tabs: both loaded the field while A owned it. Tab 1 (rep) changes the owner to B; tab 2 (admin) then edits
// only the note, still showing owner A, and sends what the new screen sends.
const twoTabs = (tag) => {
  assert.match(save(USERS.rep, F1, payload({ customer_id: B, changed_columns: ['customer_id'] }), `${tag}-tab1`), /^ok\|/, 'tab 1 saves the new owner');
  assert.equal(row(F1), `${B}|North 80|Cook|first`, 'owner is B after tab 1');
  assert.match(save(USERS.admin, F1, payload({ notes: 'second', changed_columns: ['notes'] }), `${tag}-tab2`), /^ok\|/, 'tab 2 saves its note');
  return row(F1);
};

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${A}', 'Alpha Farms'), ('${B}', 'Bravo Farms');
    INSERT INTO public.fields (id, customer_id, field_name, county, crop_type, total_acres, notes)
      VALUES ('${F1}', '${A}', 'North 80', 'Cook', 'corn', 80, 'first');`);

  // 0. The bug, before the candidate.
  assert.equal(twoTabs('pre'), `${A}|North 80|Cook|second`, 'BEFORE: the stale tab put the old owner back (the bug)');
  console.log('[before] a stale notes-only save undid the other user\'s owner change (bug reproduced); nothing else was wiped');
  reset();

  // 1. Apply and check shape.
  const applied = docker([...PSQL, '-1'], { input: candidate, allowFailure: true });
  assert.equal(applied.status, 0, `apply failed: ${applied.stderr}`);
  console.log('[apply] candidate applied in one transaction');
  const impl = 'public._save_field_replay_impl_20261015(uuid,jsonb,jsonb,uuid,text)';
  assert.equal(scalar(`SELECT prosecdef::text || ':' || coalesce(array_to_string(proconfig, ','), '') FROM pg_proc WHERE oid = '${impl}'::regprocedure;`),
    'true:search_path=public, pg_temp', 'SECURITY DEFINER with a fixed search path');
  const pub = 'public.save_field(uuid,jsonb,jsonb,uuid,text)';
  assert.equal(scalar(`SELECT has_function_privilege('authenticated', '${pub}', 'EXECUTE')::text || has_function_privilege('anon', '${pub}', 'EXECUTE')::text;`),
    'truefalse', 'save_field: authenticated yes, anon no');
  assert.equal(scalar(`SELECT has_function_privilege('authenticated', '${impl}', 'EXECUTE')::text || has_function_privilege('anon', '${impl}', 'EXECUTE')::text;`),
    'falsefalse', 'the implementation stays uncallable directly');
  assert.equal(scalar(`SELECT count(*) FROM pg_proc WHERE proname = '_save_field_replay_impl_20261015';`), '1', 'one overload only');

  // 2. The same two tabs, after.
  assert.equal(twoTabs('post'), `${B}|North 80|Cook|second`, 'AFTER: the other user\'s owner stays and this user\'s note is saved');
  console.log('[after] the stale notes-only save kept the other user\'s owner (B) and saved its own note');

  // 3. Tab 2 must wait before it ranks the saved owner as main payer, even though A has the larger share.
  reset();
  psql(`UPDATE public.fields SET irrigation = NULL, legal_description = '' WHERE id = '${F1}';`);
  const first = startSaveSession('race-1', USERS.rep, payload({ customer_id: B, field_name: 'New North', total_acres: 96, is_active: false,
    changed_columns: ['customer_id', 'field_name', 'total_acres', 'is_active'] }));
  await waitForSession(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'race-1'
    AND state = 'idle in transaction' AND query LIKE '%SELECT public.save_field(%');`,
    () => `tab 1 did not finish its save and hold the row lock: ${first.output()}`);
  const billing = `'${JSON.stringify([{ customer_id: A, split_pct: 70 }, { customer_id: B, split_pct: 30, is_primary: true }])}'::jsonb`;
  const second = startSaveSession('race-2', USERS.admin, payload({ notes: 'raced', changed_columns: ['notes'] }), billing);
  await waitForSession(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity waiting JOIN pg_stat_activity blocking
    ON blocking.pid = ANY(pg_blocking_pids(waiting.pid)) WHERE waiting.application_name = 'race-2'
    AND waiting.wait_event_type = 'Lock' AND blocking.application_name = 'race-1');`,
    () => `tab 2 did not wait on tab 1's lock: ${second.output()}`);
  first.commit();
  assert.equal(await first.done, 0, first.output());
  second.commit();
  assert.equal(await second.done, 0, second.output());
  assert.equal(row(F1), `${B}|New North|Cook|raced`, 'the waiting save kept the owner and name committed meanwhile');
  assert.equal(scalar(`SELECT total_acres::integer || '|' || is_active::text || '|' || (irrigation IS NULL)::text || '|' || (legal_description = '')::text
    FROM public.fields WHERE id = '${F1}';`), '96|false|true|true', 'untouched acres, active status, NULL and blank retained');
  assert.equal(scalar(`SELECT customer_id FROM public.field_billing_defaults WHERE field_id = '${F1}' AND is_primary;`), B, 'the saved owner is the main payer');
  assert.equal(scalar(`SELECT description ${fieldActivity(F1)} AND performed_by = '${USERS.admin}' AND description = 'Field saved: New North';`),
    'Field saved: New North', 'activity uses the saved name even when the caller sends a stale name');
  console.log('[race] confirmed tab 2 waited on tab 1; kept the newer owner, name, acres and status and ranked the saved owner as main payer');
  console.log('[activity] notes-only activity used the saved field name; untouched NULL and blank values were kept');

  // 4. Callers without changed_columns write every detail, as before; a create writes every detail.
  reset();
  assert.match(save(USERS.admin, F1, payload({ county: null, notes: 'all' }), 'all-1'), /^ok\|/);
  assert.equal(row(F1), `${A}|North 80|-|all`, 'no changed_columns: every detail written (bulk import, old tabs)');
  const beforeEmpty = scalar(`SELECT to_jsonb(f) FROM public.fields f WHERE id = '${F1}';`);
  const activityBeforeEmpty = Number(scalar(`SELECT count(*) ${fieldActivity(F1)};`));
  assert.equal(save(USERS.admin, F1, payload({ customer_id: B, field_name: 'Ignored', notes: 'ignored', changed_columns: [] }), 'empty-1'), `ok|${F1}`);
  assert.equal(scalar(`SELECT to_jsonb(f) FROM public.fields f WHERE id = '${F1}';`), beforeEmpty, 'empty changed_columns keeps the field row unchanged');
  assert.equal(Number(scalar(`SELECT count(*) ${fieldActivity(F1)};`)), activityBeforeEmpty + 1, 'empty changed_columns logs one field_saved activity');
  const created = save(USERS.admin, null, payload({ customer_id: B, field_name: 'New One', changed_columns: [] }), 'create-1');
  assert.match(created, /^ok\|/, `create: ${created}`);
  assert.equal(row(created.split('|')[1]), `${B}|New One|Cook|first`, 'a create writes every detail even with an empty changed_columns');
  assert.equal(scalar(`SELECT description ${fieldActivity(created.split('|')[1])};`), 'Field saved: New One', 'create activity uses the inserted name');
  console.log('[compat] no list writes every detail; an empty list keeps existing details and logs one activity; a create writes every detail');

  // 5. Malformed input is refused and writes nothing.
  const before = scalar(`SELECT to_jsonb(f) FROM public.fields f WHERE id = '${F1}';`);
  const activityBeforeRefusals = scalar(`SELECT count(*) ${fieldActivity(F1)};`);
  for (const [label, body] of [
    ['a string list', payload({ changed_columns: 'notes' })],
    ['a null list', payload({ changed_columns: null })],
    ['an unknown column', payload({ changed_columns: ['id'] })],
    ['a non-string entry', payload({ changed_columns: [1] })],
    ['a listed column without a payload key', payload({ notes: undefined, changed_columns: ['notes'] })],
    ['a payload that is not an object', `'"customer_id"'::jsonb`],
  ]) {
    const r = save(USERS.admin, F1, body, `bad-${label}`);
    assert.match(r, /^22023\|FIELD_PAYLOAD_INVALID/, `${label} refused: ${r}`);
  }
  assert.match(refused(USERS.admin, id('ff'), payload({ changed_columns: ['notes'] }), 'missing-field'), /FIELD_NOT_FOUND/,
    'a missing field is refused even when customer_id is absent from changed_columns');
  assert.equal(scalar(`SELECT to_jsonb(f) FROM public.fields f WHERE id = '${F1}';`), before, 'refusals left the field row unchanged');
  assert.equal(scalar(`SELECT count(*) ${fieldActivity(F1)};`), activityBeforeRefusals, 'refusals logged no save activity');
  console.log('[refuse] malformed changed_columns, missing payload keys, a non-object payload, and a missing field are refused');

  // 6. Lost-reply retry: same key, same request returns the stored id.
  const retryPayload = payload({ notes: 'retry', changed_columns: ['notes'] });
  assert.equal(save(USERS.admin, F1, retryPayload, 'retry-1'), `ok|${F1}`);
  assert.equal(row(F1), `${A}|North 80|-|retry`, 'the first save writes its note');
  psql(`UPDATE public.fields SET notes = 'newer note' WHERE id = '${F1}';`);
  const activityCount = scalar(`SELECT count(*) ${fieldActivity(F1)};`);
  assert.equal(save(USERS.admin, F1, retryPayload, 'retry-1'), `ok|${F1}`, 'the replay returns the stored field id');
  assert.match(save(USERS.admin, F1, payload({ notes: 'different intent', changed_columns: ['notes'] }), 'retry-1'), /IDEMPOTENCY_INTENT_MISMATCH/);
  assert.equal(row(F1), `${A}|North 80|-|newer note`, 'retries left the newer note in place');
  assert.equal(scalar(`SELECT count(*) ${fieldActivity(F1)};`), activityCount, 'retries did not log duplicate saves');
  console.log('[retry] same key and payload returned the stored result without rewriting the note or logging activity; a different payload was refused');

  console.log('SAVE_FIELD_KEEPS_UNSENT_DETAILS_PROOF_PASS');
} finally {
  removeContainer();
}
