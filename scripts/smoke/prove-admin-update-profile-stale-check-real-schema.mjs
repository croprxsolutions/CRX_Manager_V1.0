#!/usr/bin/env node
/**
 * Replay the baseline and migrations through 20270416235000 in disposable Supabase PostgreSQL.
 * Run: node scripts/smoke/prove-admin-update-profile-stale-check-real-schema.mjs (needs Docker)
 * Prints ADMIN_UPDATE_PROFILE_STALE_CHECK_PROOF_PASS after the forward and reverse checks.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import {
  asUser, attempt, buildContainer, claims, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS,
} from './undo-paths/harness.mjs';

const MIGRATION = '20270416235000_admin_update_profile_stale_check';
const CANDIDATE = `${MIGRATION}.sql`;
const psqlArgs = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const ADMIN = USERS.admin;
const SECOND_ADMIN = id('a5');
const TARGET = USERS.rep;
const MISSING = id('a6');
const OLD_RPC = 'public.admin_update_profile(uuid,text,text,text,boolean,text[],text)';
const NEW_RPC = 'public.admin_update_profile(uuid,text,text,text,boolean,text[],text,timestamptz)';
const IMPL = 'public._admin_update_profile_replay_impl_20261015(uuid,text,text,text,boolean,text[],text)';

const rpc = (key, args = '', target = TARGET) =>
  `public.admin_update_profile(target_user_id => '${target}'::uuid, p_idempotency_key => '${key}'${args})`;
const expected = (stamp) => `, p_expected_updated_at => '${stamp}'::timestamptz`;
const profile = () => JSON.parse(scalar(`SELECT to_jsonb(p) FROM public.profiles p WHERE id = '${TARGET}';`));
const success = { success: true };

function call(expression) {
  const result = attempt(ADMIN, asUser(`SELECT ${expression} INTO v;`), { commit: true });
  assert.match(result, /^ok\|\{/, `RPC must return JSON: ${result}`);
  return JSON.parse(result.slice('ok|'.length));
}

function apply(relativePath, flags = ['-1']) {
  const input = readFileSync(path.join(ROOT, relativePath), 'utf8').replaceAll('\r\n', '\n');
  return docker([...psqlArgs, ...flags, '-f', '-'], { input, allowFailure: true });
}

function definitions() {
  return scalar(`SELECT jsonb_agg(jsonb_build_array(pg_get_functiondef(p.oid), p.proowner::regrole::text, p.proacl)
                         ORDER BY p.proname)
    FROM pg_proc p WHERE p.oid IN (to_regprocedure('${OLD_RPC}'), to_regprocedure('${IMPL}'));`);
}

function session(name, actor) {
  const child = spawn('docker', psqlArgs, { cwd: ROOT, timeout: 35_000 });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.on('error', (error) => { stderr += error.message; });
  child.stdin.on('error', (error) => { stderr += error.message; });
  const done = new Promise((resolve) => child.once('close', (status) => resolve({ status, stdout, stderr })));
  child.stdin.write(`
    SET application_name = '${name}';
    BEGIN ISOLATION LEVEL READ COMMITTED;
    SET LOCAL statement_timeout = '30s';
    SET LOCAL idle_in_transaction_session_timeout = '30s';
    ${claims(actor)}
    SET LOCAL ROLE authenticated;
  `);
  return { child, done };
}

async function waitFor(sql, message) {
  const deadline = Date.now() + 10_000;
  do {
    if (scalar(sql) === 't') return;
    await setTimeout(100);
  } while (Date.now() < deadline);
  throw new Error(message);
}

async function proveConcurrentEdits(opened) {
  const first = session('profile-proof-first', ADMIN);
  let second;
  try {
    first.child.stdin.write(`
      SELECT ${rpc('profile-proof-first', `${expected(opened)}, new_full_name => 'First admin saved'`)};
      SELECT 1 /* profile-proof-first-ready */;
    `);
    await waitFor(`SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity WHERE application_name = 'profile-proof-first'
        AND state = 'idle in transaction' AND query LIKE '%profile-proof-first-ready%'
    );`, 'first admin did not reach the end of the save while holding the row lock');

    second = session('profile-proof-second', SECOND_ADMIN);
    second.child.stdin.end(`
      SELECT ${rpc('profile-proof-second', `${expected(opened)}, new_full_name => 'Second admin saved'`)};
      COMMIT;
    `);
    await waitFor(`SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity first, pg_stat_activity second
      WHERE first.application_name = 'profile-proof-first' AND second.application_name = 'profile-proof-second'
        AND first.pid = ANY (pg_blocking_pids(second.pid))
    );`, 'second admin never waited on the first admin’s transaction');

    first.child.stdin.end('COMMIT;\n');
    const [winner, loser] = await Promise.all([first.done, second.done]);
    const readResult = ({ status, stdout, stderr }) => {
      assert.equal(status, 0, stderr);
      return JSON.parse(stdout.trim().split(/\r?\n/).filter((line) => line.startsWith('{')).at(-1));
    };
    assert.deepEqual(readResult(winner), success);
    assert.equal(readResult(loser).code, 'PROFILE_CHANGED_SINCE_LOADED');
    assert.equal(profile().full_name, 'First admin saved');
    console.log('[case] two admins used the same opened timestamp and the second was refused after waiting for the first');
  } finally {
    first.child.kill();
    second?.child.kill();
    await Promise.all([first.done, second?.done]);
  }
}

async function main() {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES ('${SECOND_ADMIN}', 'profile-proof-admin@example.invalid', '{"full_name":"Second admin","role":"admin"}');
    UPDATE public.profiles SET phone = '555-0101' WHERE id = '${TARGET}';`);
  assert.equal(scalar(`SELECT role || ':' || is_active FROM public.profiles WHERE id = '${SECOND_ADMIN}';`), 'admin:true');

  const before = definitions();
  const oldReplay = rpc('profile-proof-before', ", new_full_name => 'Before migration'");
  assert.deepEqual(call(oldReplay), success);
  const applied = apply(`supabase/migrations/${CANDIDATE}`);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(scalar(`SELECT to_regprocedure('${OLD_RPC}') IS NULL;`), 't');
  assert.equal(scalar(`SELECT has_function_privilege('anon', '${NEW_RPC}', 'EXECUTE');`), 'f');
  const anonymous = psql(`SET ROLE anon; SELECT ${rpc('profile-proof-anon')};`, { allowFailure: true });
  assert.notEqual(anonymous.status, 0);
  assert.match(anonymous.stderr, /permission denied for function admin_update_profile/i);
  assert.deepEqual(call(oldReplay), success, 'a receipt from the old overload still replays');
  assert.deepEqual(call(rpc('profile-proof-legacy', ", new_full_name => 'Legacy save'")), success);
  assert.equal(profile().phone, '555-0101', 'an omitted phone leaves the stored number alone');
  console.log('[case] only the new identity exists, anon cannot execute, and legacy calls and receipts work');

  psql(`BEGIN;
    DO $stamp$
    DECLARE before_stamp timestamptz; first_stamp timestamptz; second_stamp timestamptz;
    BEGIN
      SELECT updated_at INTO STRICT before_stamp FROM public.profiles WHERE id = '${TARGET}';
      UPDATE public.profiles SET updated_at = before_stamp WHERE id = '${TARGET}' RETURNING updated_at INTO first_stamp;
      UPDATE public.profiles SET updated_at = before_stamp WHERE id = '${TARGET}' RETURNING updated_at INTO second_stamp;
      IF NOT (before_stamp < first_stamp AND first_stamp < second_stamp) THEN
        RAISE EXCEPTION 'profile timestamp did not advance on both direct updates';
      END IF;
    END
    $stamp$;
    ROLLBACK;`);
  assert.deepEqual(call(rpc('profile-proof-missing', expected(profile().updated_at), MISSING)), { error: 'User not found' });
  const opened = profile();
  const stale = `, p_expected_updated_at => '${opened.updated_at}'::timestamptz - interval '1 microsecond'`;
  const staleResult = call(rpc('profile-proof-stale', `${stale}, new_phone => ''`));
  assert.equal(staleResult.code, 'PROFILE_CHANGED_SINCE_LOADED');
  assert.deepEqual(profile(), opened, 'a refused save leaves the row untouched');

  assert.deepEqual(call(rpc('profile-proof-null', `${expected(opened.updated_at)}, new_phone => NULL`)), success);
  assert.equal(profile().phone, '555-0101', 'an explicit NULL phone leaves the stored number alone');
  const clear = rpc('profile-proof-clear', `${expected(profile().updated_at)}, new_phone => ''`);
  const saved = call(clear);
  assert.deepEqual(saved, success);
  const cleared = profile();
  assert.equal(cleared.phone, null);
  const untouched = ({ role, is_active, denied_pages, full_name }) => ({ role, is_active, denied_pages, full_name });
  assert.deepEqual(untouched(cleared), untouched(opened), 'a phone-only save leaves role, active flag, pages and name alone');
  assert.deepEqual(call(clear), saved, 'the original successful response wins over the now-stale timestamp');
  assert.deepEqual(profile(), cleared, 'the exact retry leaves the updated row and timestamp untouched');
  console.log('[case] direct writes advance the version, stale and missing rows are distinct, phone clearing and exact retries work');
  await proveConcurrentEdits(cleared.updated_at);

  // An inactive admin cannot call or redeem an earlier receipt.
  // The profile role lock only lets an admin flip is_active, so the second admin does it through the RPC.
  const setAdminActive = (active, key) => {
    const result = attempt(SECOND_ADMIN, asUser(`SELECT ${rpc(key, `, new_is_active => ${active}`, ADMIN)} INTO v;`), { commit: true });
    assert.match(result, /^ok\|\{"success"\s*:\s*true\}/, `second admin must be able to set is_active=${active}: ${result}`);
  };
  // A refusal must name admin access; a missing function or a broken replay lookup is not a refusal.
  const assertRefused = (uid, expression, who) => {
    const before = profile();
    const denied = attempt(uid, asUser(`SELECT ${expression} INTO v;`), { commit: true });
    assert.doesNotMatch(denied, /success|does not exist|^42883/, `${who} must be refused, not fail elsewhere: ${denied}`);
    assert.match(denied, /admin/i, `${who} must be refused for lacking admin access: ${denied}`);
    assert.deepEqual(profile(), before, `${who} must not change the profile`);
  };
  assertRefused(TARGET, rpc('profile-proof-non-admin', ", new_phone => '555-0199'"), 'an active non-admin');
  setAdminActive(false, 'profile-proof-deactivate-admin');
  for (const expression of [oldReplay, rpc('profile-proof-inactive-fresh', ", new_phone => '555-0198'")]) {
    assertRefused(ADMIN, expression, 'an inactive admin');
  }
  setAdminActive(true, 'profile-proof-reactivate-admin');
  assert.deepEqual(call(rpc('profile-proof-refill', ", new_phone => '555-0102'")), success);
  assert.equal(profile().phone, '555-0102', 'the whitespace case starts from a stored number');
  const reappliedPhone = rpc('profile-proof-whitespace', `, new_phone => E' \\t\\n\\r'`);
  assert.deepEqual(call(reappliedPhone), success);
  assert.equal(profile().phone, null);

  const reverse = `scripts/smoke/${MIGRATION}-reverse.sql`;
  assert.match(apply(reverse, []).stderr, /ADMIN_UPDATE_PROFILE_REVERSE: run this file as one transaction/);
  const reversed = apply(reverse);
  assert.equal(reversed.status, 0, reversed.stderr);
  assert.equal(definitions(), before, 'reverse restores both prior definitions, owners and ACLs');
  assert.equal(scalar(`SELECT to_regprocedure('${NEW_RPC}') IS NULL
    AND to_regprocedure('public._stamp_profile_updated_at()') IS NULL
    AND NOT EXISTS (SELECT 1 FROM pg_trigger
      WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'stamp_profile_updated_at');`), 't');
  assert.deepEqual(call(oldReplay), success, 'the pre-migration receipt still works after reversal');
  assert.deepEqual(call(rpc('profile-proof-reversed', ", new_phone => ''")), success);
  assert.equal(profile().phone, '', 'the former phone behavior is restored');
  console.log('[case] reverse restores the original functions and legacy behavior and removes the timestamp trigger');
  const reapplied = apply(`supabase/migrations/${CANDIDATE}`);
  assert.equal(reapplied.status, 0, reapplied.stderr);
  console.log('ADMIN_UPDATE_PROFILE_STALE_CHECK_PROOF_PASS');
}

try {
  await main();
} finally {
  removeContainer();
}
