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
 *   3. the race: a notes-only save waiting on another session's owner change keeps that owner after it commits;
 *   4. no changed_columns (bulk import, old tabs) writes every detail, as before; a create writes every detail;
 *   5. malformed changed_columns or a non-object payload is refused and writes nothing;
 *   6. a lost-reply retry with the same key returns the stored field id.
 *
 * Run: node scripts/smoke/prove-save-field-keeps-unsent-details-real-schema.mjs   (needs Docker; never touches live)
 * Prints SAVE_FIELD_KEEPS_UNSENT_DETAILS_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, scalar, psql, attempt, asUser, refuse, id, USERS, ROOT, NAME, docker } from './undo-paths/harness.mjs';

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

  // 3. The race: tab 2 waits on tab 1's uncommitted owner change, then keeps it.
  reset();
  const session = (uid, body, key, tag, sleep) => {
    const p = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=0'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.stdin.end(`BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);
      SET LOCAL ROLE authenticated; SELECT public.save_field('${F1}', ${body}, NULL, NULL, '${key}');
      SELECT '${tag}'; ${sleep ? `SELECT pg_sleep(${sleep});` : ''} COMMIT;`);
    return { done: new Promise((resolve) => p.on('close', resolve)), out: () => out };
  };
  const first = session(USERS.rep, payload({ customer_id: B, changed_columns: ['customer_id'] }), 'race-1', 'RACE_1_HELD', 3);
  for (let i = 0; i < 100 && !first.out().includes('RACE_1_HELD'); i += 1) await new Promise((res) => setTimeout(res, 100));
  assert.ok(first.out().includes('RACE_1_HELD'), `tab 1 holds the field row: ${first.out()}`);
  const second = session(USERS.admin, payload({ notes: 'raced', changed_columns: ['notes'] }), 'race-2', 'RACE_2_DONE', 0);
  await new Promise((res) => setTimeout(res, 1000));
  assert.ok(!second.out().includes('RACE_2_DONE'), 'tab 2 is waiting on the row lock');
  await first.done;
  await second.done;
  assert.ok(second.out().includes('RACE_2_DONE'), `tab 2 saved after tab 1 committed: ${second.out()}`);
  assert.equal(row(F1), `${B}|North 80|Cook|raced`, 'the waiting save kept the owner committed meanwhile');
  console.log('[race] a notes-only save that waited on another session\'s owner change kept that owner');

  // 4. Callers without changed_columns write every detail, as before; a create writes every detail.
  reset();
  assert.match(save(USERS.admin, F1, payload({ county: null, notes: 'all' }), 'all-1'), /^ok\|/);
  assert.equal(row(F1), `${A}|North 80|-|all`, 'no changed_columns: every detail written (bulk import, old tabs)');
  const created = save(USERS.admin, null, payload({ customer_id: B, field_name: 'New One', changed_columns: [] }), 'create-1');
  assert.match(created, /^ok\|/, `create: ${created}`);
  assert.equal(row(created.split('|')[1]), `${B}|New One|Cook|first`, 'a create writes every detail even with an empty changed_columns');
  console.log('[compat] no changed_columns writes every detail; a create always writes every detail');

  // 5. Malformed input is refused and writes nothing.
  const before = row(F1);
  for (const [label, body] of [
    ['a string list', payload({ changed_columns: 'notes' })],
    ['an unknown column', payload({ changed_columns: ['id'] })],
    ['a non-string entry', payload({ changed_columns: [1] })],
    ['a payload that is not an object', `'"customer_id"'::jsonb`],
  ]) {
    const r = refused(USERS.admin, F1, body, `bad-${label}`);
    assert.match(r, /FIELD_PAYLOAD_INVALID/, `${label} refused: ${r}`);
  }
  assert.equal(row(F1), before, 'refusals wrote nothing');
  console.log('[refuse] malformed changed_columns and a non-object payload are refused; nothing written');

  // 6. Lost-reply retry: same key, same request returns the stored id.
  const k = save(USERS.admin, F1, payload({ notes: 'retry', changed_columns: ['notes'] }), 'retry-1');
  assert.equal(save(USERS.admin, F1, payload({ notes: 'retry', changed_columns: ['notes'] }), 'retry-1'), k, 'the replay returns the stored field id');
  console.log('[retry] a lost-reply retry returns the stored result');

  console.log('SAVE_FIELD_KEEPS_UNSENT_DETAILS_PROOF_PASS');
} finally {
  removeContainer();
}
