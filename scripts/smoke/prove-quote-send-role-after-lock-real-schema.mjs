#!/usr/bin/env node
/**
 * Proves 20270429180100_quote_send_role_after_lock on a disposable real-schema PostgreSQL (never production):
 * a quote send reads the sender's role again once it holds the quote's lock, and holds the profile row
 * to commit. Covers P1-P13 of docs/plans/2026-12-20-quote-send-role-after-lock-CONTRACT.md.
 * Run: node scripts/smoke/prove-quote-send-role-after-lock-real-schema.mjs (needs Docker)
 * Prints QUOTE_SEND_ROLE_AFTER_LOCK_PROOF_PASS at the end.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import {
  applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, id, NAME, psql, removeContainer, ROOT, scalar,
  seedUsers, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270429180100_quote_send_role_after_lock.sql';
const MIGRATION = `supabase/migrations/${CANDIDATE}`;
const REVERSE = 'scripts/smoke/quote-send-role-after-lock-reverse.sql';
const OLD_MD5 = 'a9531a8c816f69cee9e597efd3e8efa2';
const NEW_MD5 = '8fbcf91c63dbc4b49a9e11dd9d99e363';
const SIG = 'public.create_quote_version(uuid,uuid,text,text,bigint)';
const psqlArgs = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];

const ADMIN = USERS.admin; // changes profiles (C)
const REP = USERS.rep; // P1, P2, P9, P10
const OWNER = id('b9'); // a rep who owns the "someone else's" quotes
const SENDERS = {
  admin3: ['b3', 'admin'], rep4: ['b4', 'sales_rep'], rep5: ['b5', 'sales_rep'], admin6: ['b6', 'admin'],
  admin7: ['b7', 'admin'], rep8: ['b8', 'sales_rep'], rep11: ['bb', 'sales_rep'], admin11: ['bc', 'admin'],
  rep11hold: ['bd', 'sales_rep'],
};
const U = Object.fromEntries(Object.entries(SENDERS).map(([k, [n]]) => [k, id(n)]));
const CUSTOMER = id('c1');
const Q = Object.fromEntries(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p11', 'p11admin', 'p11hold']
  .map((k, i) => [k, id(`d${i + 1}`)]));
const QUOTE_OWNER = {
  p1: REP, p2: OWNER, p3: OWNER, p4: U.rep4, p5: U.rep5, p6: OWNER, p7: U.admin7, p8: U.rep8, p11: U.rep11,
  p11admin: OWNER, p11hold: U.rep11hold,
};

const bodyMd5 = () => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('${SIG}');`);
const rowVersion = (q) => scalar(`SELECT row_version FROM public.quotes WHERE id = '${q}';`);
const profileOf = (uid) => scalar(`SELECT role || ':' || is_active FROM public.profiles WHERE id = '${uid}';`);
const sendSql = (q, key, rv) => `public.create_quote_version('${q}'::uuid, NULL, 'presented', '${key}', ${rv})`;
/** Everything a refused send must leave alone: status, row version, versions with their trust marks, the receipt. */
const state = (q, key) => scalar(`SELECT jsonb_build_object(
    'status', q.status, 'row_version', q.row_version, 'sent_at', q.sent_at, 'expires_at', q.expires_at,
    'versions', (SELECT jsonb_agg(jsonb_build_array(v.id, v.version_number, v.restore_trusted_at) ORDER BY v.version_number)
                   FROM public.quote_versions v WHERE v.quote_id = q.id),
    'receipt', (SELECT to_jsonb(k) FROM public.idempotency_keys k WHERE k.idempotency_key = '${key}'))::text
  FROM public.quotes q WHERE q.id = '${q}';`);
const versions = (q) => Number(scalar(`SELECT count(*) FROM public.quote_versions WHERE quote_id = '${q}';`));

/** One committed send as `uid`: the JSON result, or the error message. */
function send(uid, q, key, rv) {
  const r = attempt(uid, asUser(`SELECT ${sendSql(q, key, rv)}::text INTO v;`), { commit: true });
  return r.startsWith('ok|') ? JSON.parse(r.slice(3)) : r;
}

/** An admin's committed profile change, read back from the table afterwards. */
function changeProfile(uid, change, key) {
  const args = [change.role ? `new_role => '${change.role}'` : null,
    change.active === undefined ? null : `new_is_active => ${change.active}`].filter(Boolean).join(', ');
  const r = attempt(ADMIN, asUser(`SELECT public.admin_update_profile(target_user_id => '${uid}', ${args},
    p_idempotency_key => '${key}')::text INTO v;`), { commit: true });
  assert.match(r, /^ok\|\{"success"\s*:\s*true\}/, `admin must change ${uid}: ${r}`);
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
    ${actor ? `${claims(actor)}\n    SET LOCAL ROLE authenticated;` : ''}
  `);
  return { child, done };
}

async function waitFor(sql, message) {
  const deadline = Date.now() + 15_000;
  do {
    if (scalar(sql) === 't') return;
    await setTimeout(100);
  } while (Date.now() < deadline);
  throw new Error(message);
}

const blocks = (blocker, waiter) => `SELECT EXISTS (
  SELECT 1 FROM pg_stat_activity a, pg_stat_activity b
   WHERE a.application_name = '${blocker}' AND b.application_name = '${waiter}'
     AND b.wait_event_type = 'Lock' AND a.pid = ANY (pg_blocking_pids(b.pid)));`;
const idleReady = (name, tag) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${name}'
  AND state = 'idle in transaction' AND query LIKE '%${tag}%');`;
/** The JSON a session's RPC printed, or its error line. */
function outcome({ status, stdout, stderr }) {
  if (status === 0) return JSON.parse(stdout.trim().split(/\r?\n/).filter((l) => l.startsWith('{')).at(-1));
  const m = /ERROR:\s+([^\n]*)/.exec(stderr);
  assert.ok(m, `session failed without an error line: ${stderr}`);
  return m[1].trim();
}

/**
 * A holds the quote row lock; B (the sender) calls create_quote_version and is seen waiting on A;
 * C (an admin) changes B's profile and commits; its values are read back; then A commits.
 */
async function race(tag, sender, q, change, expectedProfile) {
  const key = `qrl-${tag}`;
  const rv = rowVersion(q);
  const a = session(`qrl-${tag}-a`, null);
  let b;
  try {
    a.child.stdin.write(`SELECT 1 FROM public.quotes WHERE id = '${q}' FOR UPDATE; SELECT 1 /* qrl-${tag}-a-ready */;\n`);
    await waitFor(idleReady(`qrl-${tag}-a`, `qrl-${tag}-a-ready`), `${tag}: A never held the quote lock`);
    b = session(`qrl-${tag}-b`, sender);
    b.child.stdin.end(`SELECT ${sendSql(q, key, rv)};\nCOMMIT;\n`);
    await waitFor(blocks(`qrl-${tag}-a`, `qrl-${tag}-b`), `${tag}: the sender never waited on the quote lock`);
    const before = state(q, key);
    changeProfile(sender, change, `qrl-${tag}-change`);
    assert.equal(profileOf(sender), expectedProfile, `${tag}: the profile change committed`);
    a.child.stdin.end('COMMIT;\n');
    const [held, sent] = await Promise.all([a.done, b.done]);
    assert.equal(held.status, 0, held.stderr);
    return { result: outcome(sent), before, after: state(q, key) };
  } finally {
    a.child.kill();
    b?.child.kill();
    await Promise.all([a.done, b?.done]);
  }
}

/**
 * B sends and stays open in its transaction; C (an admin) deactivates B. With the profile row held (new body)
 * C waits for B's commit; without it (old body) C commits first and B's send still commits after it.
 */
async function holdThenDeactivate(tag, sender, q, { waits }) {
  const b = session(`qrl-${tag}-b`, sender);
  let c;
  try {
    b.child.stdin.write(`SELECT ${sendSql(q, `qrl-${tag}`, rowVersion(q))}; SELECT 1 /* qrl-${tag}-b-ready */;\n`);
    await waitFor(idleReady(`qrl-${tag}-b`, `qrl-${tag}-b-ready`), `${tag}: the send never finished inside its transaction`);
    c = session(`qrl-${tag}-c`, ADMIN);
    c.child.stdin.end(`SELECT public.admin_update_profile(target_user_id => '${sender}', new_is_active => false,
      p_idempotency_key => 'qrl-${tag}-change');\nCOMMIT;\n`);
    if (waits) {
      await waitFor(blocks(`qrl-${tag}-b`, `qrl-${tag}-c`), `${tag}: the profile change did not wait for the send`);
      assert.equal(profileOf(sender), 'sales_rep:true', `${tag}: the change has not applied while the send is open`);
    } else {
      assert.deepEqual(outcome(await c.done), { success: true });
      assert.equal(profileOf(sender), 'sales_rep:false', `${tag}: the change committed while the send was still open`);
    }
    b.child.stdin.end('COMMIT;\n');
    const [sent, changed] = await Promise.all([b.done, c.done]);
    assert.equal(outcome(sent).status, 'created');
    assert.deepEqual(outcome(changed), { success: true });
    assert.equal(profileOf(sender), 'sales_rep:false', `${tag}: the change applied`);
    assert.equal(versions(q), 1);
  } finally {
    b.child.kill();
    c?.child.kill();
    await Promise.all([b.done, c?.done]);
  }
}

function assertRefused(tag, r, code) {
  assert.equal(r.result, code, `${tag}: expected ${code}, got ${JSON.stringify(r.result)}`);
  assert.equal(r.after, r.before, `${tag}: a refused send changes nothing`);
}
function assertCreated(tag, r, q) {
  assert.equal(r.result.status, 'created', `${tag}: expected created, got ${JSON.stringify(r.result)}`);
  assert.equal(versions(q), 1, `${tag}: one version row`);
  assert.equal(scalar(`SELECT status FROM public.quotes WHERE id = '${q}';`), 'sent');
}

function settings() {
  return scalar(`SELECT jsonb_build_object('owner', p.proowner::regrole::text, 'secdef', p.prosecdef, 'config', p.proconfig,
      'args', pg_get_function_arguments(p.oid), 'result', pg_get_function_result(p.oid),
      'acl', (SELECT jsonb_agg(x ORDER BY x) FROM (SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                || ':' || a.privilege_type AS x FROM aclexplode(p.proacl) a) s),
      'anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      'service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'),
      'overloads', (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'create_quote_version'))::text
    FROM pg_proc p WHERE p.oid = to_regprocedure('${SIG}');`);
}

function applyFile(relativePath, flags) {
  const input = readFileSync(path.join(ROOT, relativePath), 'utf8').replaceAll('\r\n', '\n');
  return docker([...psqlArgs, ...flags, '-f', '-'], { input, allowFailure: true });
}

async function main() {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  const extra = [[OWNER, 'sales_rep'], ...Object.values(SENDERS).map(([n, role]) => [id(n), role])];
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ${extra.map(([uid, role], i) => `('${uid}', 'qrl-${i}@example.invalid', '{"full_name":"[PROVER] QRL ${i}","role":"${role}"}'::jsonb)`).join(',\n    ')};
    INSERT INTO public.customers (id, farm_name) VALUES ('${CUSTOMER}', '[PROVER] QRL Farm');
    INSERT INTO public.quotes (id, quote_number, customer_id, status, tier, created_by) VALUES
    ${Object.entries(Q).map(([k, q]) => `('${q}', '[PROVER] QRL-${k}', '${CUSTOMER}', 'draft', 1, '${QUOTE_OWNER[k]}')`).join(',\n    ')};`);
  for (const [uid, role] of extra) assert.equal(profileOf(uid), `${role}:true`);

  // P11: the old body. The contract expected P4's arrangement to send here; it does not, because the owner
  // impl (20270428100000) re-reads is_active/role in a later statement. The race that does exist on the old
  // body: an admin demoted while waiting still sends someone else's quote, and nothing holds the profile row.
  assert.equal(bodyMd5(), OLD_MD5, 'the replayed wrapper is not the 20260826220000 body');
  assertRefused('P11 (P4 arrangement)', await race('p11', U.rep11, Q.p11, { active: false }, 'sales_rep:false'),
    'INSUFFICIENT_ROLE');
  console.log('[P11] old body, P4 arrangement: already INSUFFICIENT_ROLE (the owner impl re-checks the active role after the wait)');
  assertCreated('P11 (P6 arrangement)', await race('p11admin', U.admin11, Q.p11admin, { role: 'sales_rep' }, 'sales_rep:true'),
    Q.p11admin);
  console.log('[P11] old body, P6 arrangement: an admin demoted to sales rep during the wait still sent someone else\'s quote (race exists)');
  await holdThenDeactivate('p11hold', U.rep11hold, Q.p11hold, { waits: false });
  console.log('[P11] old body, P8 arrangement: the deactivation committed without waiting, then the open send committed (race exists)');

  // P12 (before), then apply as one message, the way the live apply sends it.
  const before = settings();
  const autocommit = applyFile(MIGRATION, []);
  // Outside one transaction the marker is already dropped, so the preflight errors on it before any change.
  assert.notEqual(autocommit.status, 0);
  assert.match(autocommit.stderr, /quote_send_role_after_lock_tx/, 'outside one transaction the file refuses');
  assert.equal(bodyMd5(), OLD_MD5, 'the refused run changed nothing');
  const applied = applyAsOneMessage(path.join(ROOT, MIGRATION), { allowFailure: true });
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(bodyMd5(), NEW_MD5);
  const after = settings();
  assert.equal(after, before, 'P12: owner, mode, search_path, signature, defaults and grants are unchanged');
  const s = JSON.parse(after);
  assert.deepEqual([s.anon, s.authenticated, s.service_role, s.overloads], [false, true, true, 1]);
  console.log(`[P12] settings identical before and after: ${after}`);

  // P1, P9: an active rep sends their own draft; the exact retry replays.
  const rv1 = rowVersion(Q.p1);
  const p1 = send(REP, Q.p1, 'qrl-p1', rv1);
  assert.equal(p1.status, 'created', `P1: ${JSON.stringify(p1)}`);
  assert.equal(scalar(`SELECT status FROM public.quotes WHERE id = '${Q.p1}';`), 'sent');
  assert.equal(scalar(`SELECT restore_trusted_at IS NOT NULL FROM public.quote_versions WHERE quote_id = '${Q.p1}';`), 't');
  console.log('[P1] active rep, own draft: created, quote sent, version trusted');
  const p1State = state(Q.p1, 'qrl-p1');
  const p9 = send(REP, Q.p1, 'qrl-p1', rv1);
  assert.equal(p9.status, 'duplicate', `P9: ${JSON.stringify(p9)}`);
  assert.equal(p9.version_id, p1.version_id);
  assert.equal(state(Q.p1, 'qrl-p1'), p1State, 'P9: the retry changes nothing');
  console.log('[P9] exact retry: duplicate, same version, nothing changed');

  // P2, P3: ownership rule, unchanged.
  const p2Before = state(Q.p2, 'qrl-p2');
  assert.equal(send(REP, Q.p2, 'qrl-p2', rowVersion(Q.p2)), 'P0001|NOT_QUOTE_OWNER');
  assert.equal(state(Q.p2, 'qrl-p2'), p2Before);
  console.log('[P2] rep, someone else\'s quote: NOT_QUOTE_OWNER, nothing changed');
  assert.equal(send(U.admin3, Q.p3, 'qrl-p3', rowVersion(Q.p3)).status, 'created');
  assert.equal(versions(Q.p3), 1);
  console.log('[P3] admin, someone else\'s quote: created');

  // P4-P7: the profile changes while the sender waits for the quote lock.
  assertRefused('P4', await race('p4', U.rep4, Q.p4, { active: false }, 'sales_rep:false'), 'INSUFFICIENT_ROLE');
  console.log('[P4] rep deactivated while waiting: INSUFFICIENT_ROLE, nothing changed');
  assertRefused('P5', await race('p5', U.rep5, Q.p5, { role: 'office' }, 'office:true'), 'INSUFFICIENT_ROLE');
  console.log('[P5] rep moved to office while waiting: INSUFFICIENT_ROLE, nothing changed');
  assertRefused('P6', await race('p6', U.admin6, Q.p6, { role: 'sales_rep' }, 'sales_rep:true'), 'NOT_QUOTE_OWNER');
  console.log('[P6] admin moved to sales rep while waiting, someone else\'s quote: NOT_QUOTE_OWNER, nothing changed');
  assertCreated('P7', await race('p7', U.admin7, Q.p7, { role: 'sales_rep' }, 'sales_rep:true'), Q.p7);
  console.log('[P7] admin moved to sales rep while waiting, own quote: created');

  // P8: once the send holds the profile row, an admin's change waits for it to commit.
  await holdThenDeactivate('p8', U.rep8, Q.p8, { waits: true });
  console.log('[P8] profile change after the send held the profile row: waited, then applied; the send created a version');

  // P10: the committed P1 send retried by its sender after deactivation.
  changeProfile(REP, { active: false }, 'qrl-p10-change');
  assert.equal(profileOf(REP), 'sales_rep:false');
  assert.equal(send(REP, Q.p1, 'qrl-p1', rv1), 'P0001|INSUFFICIENT_ROLE');
  assert.equal(state(Q.p1, 'qrl-p1'), p1State, 'P10: the original version and receipt are kept');
  console.log('[P10] retry by a since-deactivated sender: INSUFFICIENT_ROLE, original version kept');

  // P13: reverse restores the old body; forward re-applies cleanly.
  assert.match(applyFile(REVERSE, []).stderr, /quote_send_role_after_lock_reverse_tx/, 'outside one transaction the reverse refuses');
  assert.equal(bodyMd5(), NEW_MD5);
  const reversed = applyFile(REVERSE, ['-1']);
  assert.equal(reversed.status, 0, reversed.stderr);
  assert.equal(bodyMd5(), OLD_MD5, 'P13: reverse restores the 20260826220000 body');
  assert.equal(settings(), before, 'P13: reverse keeps the settings');
  assert.match(applyFile(REVERSE, ['-1']).stderr, /the migration's body is not in place/, 'a second reverse refuses');
  const reapplied = applyFile(MIGRATION, ['-1']);
  assert.equal(reapplied.status, 0, reapplied.stderr);
  assert.equal(bodyMd5(), NEW_MD5, 'P13: forward re-applies');
  assert.equal(settings(), before);
  console.log(`[P13] reverse -> ${OLD_MD5}, forward again -> ${NEW_MD5}`);
  console.log('QUOTE_SEND_ROLE_AFTER_LOCK_PROOF_PASS');
}

try {
  await main();
} finally {
  removeContainer();
}
