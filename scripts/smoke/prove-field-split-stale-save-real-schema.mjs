#!/usr/bin/env node
/**
 * Real-schema proof for 20270413170000_field_split_refuses_stale_save_once.sql (Field Setup #2558 known issue, MED:
 * a who-pays save is refused once when someone saved after the user's screen loaded).
 * Contract: docs/plans/2026-12-01-field-split-stale-save-CONTRACT.md.
 *
 * Builds the production baseline plus every migration before the candidate (FP-1 and later) in a network-disabled
 * PostgreSQL container (scripts/smoke/undo-paths/harness.mjs), applies the candidate (one transaction), then checks:
 *   1. one overload only; authenticated may call it, anon and service_role may not; unchanged for other roles;
 *   2. a save whose seen version is the newest saves; a stale seen version is refused once and writes nothing (version,
 *      payers, activity and retry key all untouched); the same key resent with the newer baseline then saves;
 *   3. a lost-reply retry of an earlier save returns its stored result even though its baseline is stale now; the same
 *      key with a different baseline is refused as a different request;
 *   4. no p_seen = no check (old tabs); a malformed p_seen is refused;
 *   5. notes: a note changed by someone else (differing from what the screen saw and from what is being saved) is refused
 *      and kept; a note equal to the one being saved, a cleared note, a legacy note with a trailing newline all behave;
 *      a notes-only save ignores version movement; a stale note in a split-plus-note save writes nothing at all;
 *   6. a stale save that waits on another session's field lock is refused after that session commits (the race).
 *
 * Run: node scripts/smoke/prove-field-split-stale-save-real-schema.mjs   (needs Docker; never touches live)
 * Prints FIELD_SPLIT_STALE_SAVE_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, scalar, psql, attempt, asUser, refuse, id, USERS, ROOT, NAME, docker } from './undo-paths/harness.mjs';

const CANDIDATE = '20270413170000_field_split_refuses_stale_save_once.sql';
const candidate = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const PSQL = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];

const [A, B, C] = ['c1', 'c2', 'c3'].map(id);
const [F1, F2] = ['f1', 'f2'].map(id);
const M = 100000000;
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
const payers = (rows) => `'${JSON.stringify(rows.map(([c, p]) => ({ customer_id: c, product_share_micro_pct: p, application_share_micro_pct: p })))}'::jsonb`;
const seenSql = (versionId, notes = []) => `'${JSON.stringify({ version_id: versionId, notes })}'::jsonb`;
const notesSql = (rows) => `'${JSON.stringify(rows.map(([c, n]) => ({ customer_id: c, notes: n })))}'::jsonb`;
const call = (field, rows, notes, key, seen = 'NULL') =>
  `r := public.set_field_billing_split('${field}', ${TODAY}, ${rows}, ${notes}, 'proof', '${key}', ${seen});`;
const save = (uid, field, rows, notes, key, seen) => attempt(uid, `${asUser(call(field, rows, notes, key, seen))} v := r::text;`, { commit: true });
const refused = (uid, field, rows, notes, key, seen) => attempt(uid, `${refuse(call(field, rows, notes, key, seen))} v := t;`);
const versions = (field) => scalar(`SELECT count(*) FROM public.field_billing_split_versions WHERE field_id = '${field}';`);
const newest = (field) => scalar(`SELECT id FROM public.field_billing_split_versions WHERE field_id = '${field}' ORDER BY version_number DESC LIMIT 1;`);
const note = (field, cust) => scalar(`SELECT coalesce((SELECT notes FROM public.field_payer_notes WHERE field_id = '${field}' AND customer_id = '${cust}'), '-');`);
const activity = (field) => scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${field}' AND event_type = 'field_split_saved';`);
const NONE = 'NULL';

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${A}', 'Alpha Farms'), ('${B}', 'Bravo Farms'), ('${C}', 'Charlie Farms');
    INSERT INTO public.fields (id, customer_id, field_name) VALUES ('${F1}', '${A}', 'One'), ('${F2}', '${A}', 'Two');`);
  const applied = docker([...PSQL, '-1'], { input: candidate, allowFailure: true });
  assert.equal(applied.status, 0, `apply failed: ${applied.stderr}`);
  console.log('[apply] candidate applied in one transaction');

  // 1. Shape and grants.
  assert.equal(scalar(`SELECT count(*) FROM pg_proc WHERE proname = 'set_field_billing_split' AND pronamespace = 'public'::regnamespace;`), '1', 'one overload only');
  const sig = 'public.set_field_billing_split(uuid,date,jsonb,jsonb,text,text,jsonb)';
  assert.equal(scalar(`SELECT has_function_privilege('authenticated', '${sig}', 'EXECUTE')::text || has_function_privilege('anon', '${sig}', 'EXECUTE')::text
    || has_function_privilege('service_role', '${sig}', 'EXECUTE')::text;`), 'truefalsefalse', 'authenticated yes, anon and service_role no');
  assert.equal(scalar(`SELECT prosecdef::text || ':' || coalesce(array_to_string(proconfig, ','), '') FROM pg_proc WHERE oid = '${sig}'::regprocedure;`),
    'true:search_path=public, pg_temp', 'SECURITY DEFINER with a fixed search path');

  // 2. Stale split: refused once, nothing written; the same key then saves with the newer baseline.
  assert.match(save(USERS.admin, F1, payers([[A, M]]), NONE, 'k1'), /^ok\|.*"wrote_version": true/, 'first save (no p_seen) saves');
  const V1 = newest(F1);
  assert.match(save(USERS.admin, F1, payers([[A, 50000000], [B, 50000000]]), NONE, 'k2', seenSql(V1)), /^ok\|.*"wrote_version": true/, 'seen = newest: saves');
  const V2 = newest(F1);
  assert.notEqual(V1, V2);
  const before = { versions: versions(F1), activity: activity(F1) };
  let r = refused(USERS.admin, F1, payers([[A, 50000000], [C, 50000000]]), NONE, 'k3', seenSql(V1));
  assert.match(r, /FIELD_SPLIT_CHANGED_SINCE_LOADED/, `stale split refused: ${r}`);
  assert.deepEqual({ versions: versions(F1), activity: activity(F1) }, before, 'a refusal writes no version and no activity');
  assert.equal(newest(F1), V2, 'newest version unchanged');
  assert.match(save(USERS.admin, F1, payers([[A, 50000000], [C, 50000000]]), NONE, 'k3', seenSql(V2)), /^ok\|.*"wrote_version": true/,
    'the same key with the newer baseline saves (the refusal stored no key)');
  const V3 = newest(F1);
  console.log('[stale split] refused once with nothing written; resent from the newer baseline it saves');

  // 3. Replay and payload conflict.
  const replay = save(USERS.admin, F1, payers([[A, 50000000], [B, 50000000]]), NONE, 'k2', seenSql(V1));
  assert.match(replay, /^ok\|.*"version_number": 2/, `a lost-reply retry returns the stored result although its baseline is stale now: ${replay}`);
  assert.equal(versions(F1), '3', 'the replay wrote nothing');
  r = refused(USERS.admin, F1, payers([[A, 50000000], [B, 50000000]]), NONE, 'k2', seenSql(V3));
  assert.match(r, /idempotency|IDEMPOTENCY/i, `the same key with a different baseline is a different request: ${r}`);
  console.log('[retry] a lost-reply retry returns its stored result; a changed baseline under the same key is refused');

  // 4. No p_seen, malformed p_seen.
  assert.match(save(USERS.admin, F1, payers([[A, M]]), NONE, 'k4'), /^ok\|.*"wrote_version": true/, 'no p_seen: no check, as before');
  for (const [label, seen] of [['a string', `'"x"'::jsonb`], ['a bad version id', `'{"version_id":"nope"}'::jsonb`],
    ['no version_id', `'{"notes":[]}'::jsonb`],
    ['a note row with no notes', `'{"version_id":null,"notes":[{"customer_id":"${A}"}]}'::jsonb`],
    ['a customer listed twice', `'{"version_id":null,"notes":[{"customer_id":"${A}","notes":"x"},{"customer_id":"${A}","notes":"y"}]}'::jsonb`], ['bad note row', `'{"version_id":null,"notes":[{"customer_id":"x","notes":"y"}]}'::jsonb`]]) {
    r = refused(USERS.admin, F1, payers([[A, M]]), NONE, `k-bad-${label}`, seen);
    assert.match(r, /FIELD_SPLIT_SEEN_INVALID/, `${label} refused: ${r}`);
  }
  console.log('[p_seen] omitted = unchecked; malformed refused');

  // 5. Notes.
  const V4 = newest(F1);
  assert.match(save(USERS.admin, F1, NONE, notesSql([[A, 'theirs']]), 'n1'), /^ok\|/, 'seed a note (no p_seen)');
  assert.match(save(USERS.admin, F1, NONE, notesSql([[A, 'mine']]), 'n2', seenSql(V1, [{ customer_id: A, notes: 'theirs' }])), /^ok\|.*"notes_changed": 1/,
    'a notes-only save ignores version movement; the note matches what the screen saw');
  r = refused(USERS.admin, F1, NONE, notesSql([[A, 'x']]), 'n3', seenSql(V4, [{ customer_id: A, notes: 'old' }]));
  assert.match(r, /FIELD_PAYER_NOTE_CHANGED_SINCE_LOADED/, `a note changed by someone else is refused: ${r}`);
  assert.equal(note(F1, A), 'mine', 'the other person\'s note is kept');
  r = refused(USERS.admin, F1, NONE, notesSql([[A, 'z']]), 'n4', seenSql(V4, []));
  assert.match(r, /FIELD_PAYER_NOTE_CHANGED_SINCE_LOADED/, 'a saved note the screen never saw (blank) is refused');
  assert.match(save(USERS.admin, F1, NONE, notesSql([[A, ' mine ']]), 'n5', seenSql(V4, [{ customer_id: A, notes: 'old' }])), /^ok\|/,
    'a saved note equal to the one being saved is not a conflict');
  assert.match(save(USERS.admin, F1, NONE, notesSql([[A, null]]), 'n6', seenSql(V4, [{ customer_id: A, notes: 'mine' }])), /^ok\|.*"notes_changed": 1/, 'clearing the note the screen saw');
  assert.equal(note(F1, A), '-', 'cleared');
  psql(`UPDATE public.field_payer_notes SET notes = E'legacy\\n' WHERE field_id = '${F1}' AND customer_id = '${A}';`);
  assert.match(save(USERS.admin, F1, NONE, notesSql([[A, 'fresh']]), 'n7', seenSql(V4, [{ customer_id: A, notes: 'legacy' }])), /^ok\|/,
    'whitespace around a legacy note is not a conflict');
  // Split fresh, note stale: the whole request is refused and nothing is written.
  const V5 = newest(F1);
  const mixedBefore = { versions: versions(F1), activity: activity(F1), note: note(F1, A) };
  r = refused(USERS.admin, F1, payers([[A, 60000000], [B, 40000000]]), notesSql([[A, 'mixed']]), 'n8', seenSql(V5, [{ customer_id: A, notes: 'stale' }]));
  assert.match(r, /FIELD_PAYER_NOTE_CHANGED_SINCE_LOADED/, `mixed save with a stale note refused: ${r}`);
  assert.deepEqual({ versions: versions(F1), activity: activity(F1), note: note(F1, A) }, mixedBefore, 'a refused mixed save writes nothing');
  console.log('[notes] conflicts refused and kept; equal, cleared and whitespace cases save; mixed refusal writes nothing');

  // Access: other roles are still refused before any comparison.
  for (const [label, uid] of [['driver', USERS.driver], ['applicator', USERS.applicator]]) {
    r = refused(uid, F1, payers([[A, M]]), NONE, `k-role-${label}`, seenSql(V5));
    assert.doesNotMatch(r, /NOT REFUSED|CHANGED_SINCE_LOADED/, `${label} is refused by role: ${r}`);
  }
  console.log('[access] driver and applicator are refused by role, before any comparison');

  // 6. The race: a stale save waits on the field lock, then is refused after the other save commits.
  const seenBefore = null; // F2 had no version when the second screen loaded
  const session = (rows, key, tag, seen, sleep) => {
    const p = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=0'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.stdin.end(`BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${USERS.admin}","role":"authenticated"}', true);
      SET LOCAL ROLE authenticated; SELECT public.set_field_billing_split('${F2}', ${TODAY}, ${rows}, NULL, 'race', '${key}', ${seen});
      SELECT '${tag}'; ${sleep ? `SELECT pg_sleep(${sleep});` : ''} COMMIT;`);
    return { done: new Promise((resolve) => p.on('close', resolve)), out: () => out };
  };
  const first = session(payers([[A, M]]), 'k-race-1', 'RACE_1_HELD', seenSql(seenBefore), 4);
  for (let i = 0; i < 100 && !first.out().includes('RACE_1_HELD'); i += 1) await new Promise((res) => setTimeout(res, 100));
  assert.ok(first.out().includes('RACE_1_HELD'), `the first save holds the field: ${first.out()}`);
  const second = session(payers([[B, M]]), 'k-race-2', 'RACE_2_HELD', seenSql(seenBefore), 0);
  await new Promise((res) => setTimeout(res, 1000));
  assert.ok(!second.out().includes('FIELD_SPLIT_CHANGED_SINCE_LOADED'), 'the second save is still waiting on the lock');
  await first.done;
  await second.done;
  assert.match(second.out(), /FIELD_SPLIT_CHANGED_SINCE_LOADED/, `the waiting save is refused once the first commits: ${second.out()}`);
  assert.equal(versions(F2), '1', 'only the first save wrote');
  assert.equal(scalar(`SELECT customer_id FROM public.field_billing_split_payers WHERE version_id = '${newest(F2)}';`), A, 'and it is the first save\'s payer');
  console.log('[race] a stale save that waited on the field lock is refused after the other save commits; nothing of it written');

  console.log('FIELD_SPLIT_STALE_SAVE_PROOF_PASS');
} finally {
  removeContainer();
}
