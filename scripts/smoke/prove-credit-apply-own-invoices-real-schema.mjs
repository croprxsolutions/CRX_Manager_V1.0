#!/usr/bin/env node
/**
 * Proof for 20270430010200_credit_apply_own_invoices_only (contract cases P1-P12,
 * docs/plans/2026-12-21-credit-apply-own-invoices-CONTRACT.md).
 *
 * Builds a disposable database (checked-in baseline + every migration before the candidate), records what the
 * previous body does with the control call, applies the candidate the way the apply script sends it (one
 * message), proves each case as the signed-in `authenticated` caller, then proves the reverse file and a
 * re-apply. Never touches the live project (--network none). Prints CREDIT_APPLY_OWN_PROOF_PASS.
 *
 * While iterating: UNDO_PATHS_CONTAINER=<name> CREDIT_OWN_KEEP=1 leaves the database running, and
 * CREDIT_OWN_REUSE=1 then runs against it (remove it yourself by name).
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import {
  applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, id, NAME, psql, refuse, removeContainer,
  ROOT, scalar, seed, seedUsers, signIn, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270430010200_credit_apply_own_invoices_only.sql';
const STEM = path.basename(CANDIDATE, '.sql');
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE_PATH = path.join(ROOT, 'scripts', 'smoke', 'credit-apply-own-invoices-reverse.sql');
const OLD_MD5 = '9814b487791dc8425fe7d10c1a278394';
const reuse = process.env.CREDIT_OWN_REUSE === '1';
const keep = reuse || process.env.CREDIT_OWN_KEEP === '1';

const { admin: ADMIN, rep: REP_A, driver: DRIVER, applicator: APPLICATOR } = USERS;
const REP_B = id('a5');
const ADMIN_2 = id('a6');
const OFFICE = id('a7');
const REP_OFF = id('a8');
const CUST = id('3c1');
const CUST_2 = id('3c2');
const INV = {
  own: id('3e1'), other: id('3e2'), soldNotTyped: id('3e3'), typedNotSold: id('3e4'), typedNoRep: id('3e5'),
  adminNoRep: id('3e6'), otherCustomer: id('3e7'), small: id('3e8'), raceMove: id('3e9'), raceRole: id('3ea'),
  raceKey: id('3eb'), offRep: id('3ec'), raceMemo: id('3ed'), raceOff: id('3ee'), raceExpire: id('3ef'),
};
const MEMO = {
  own: id('3f1'), other: id('3f2'), noRep: id('3f3'), typedNotSold: id('3f4'), typedNoRep: id('3f5'),
  race: id('3f6'), offRep: id('3f7'), raceMove: id('3f8'),
  sortsFirst: id('3d1'), // every other credit id sorts after every invoice id, so this one takes the other lock order
};

let checks = 0;
function check(name, observed, expected) {
  assert.equal(observed, expected, name);
  checks += 1;
  console.log(`  PASS  ${name}: ${observed}`);
}

const apply = (memo, target, cents, key) => `public.apply_credit_memo_to_invoice('${memo}', '${target}', ${cents}, auth.uid(), ${key ? `'${key}'` : 'NULL'})`;
const money = (inv) => `(SELECT balance_cents || ',' || credit_applied_cents || ',' || status FROM public.invoices WHERE id = '${inv}')`;
const ledger = (target) => `(SELECT count(*) || ',' || COALESCE(sum(amount_cents), 0) FROM public.credit_memo_applications WHERE target_invoice_id = '${target}')`;
/** Everything a refused call could have changed. */
const everything = `(SELECT md5(string_agg(i::text, '' ORDER BY i.id)) FROM public.invoices i)
  || (SELECT count(*) FROM public.credit_memo_applications) || '/' || (SELECT count(*) FROM public.financial_audit_log)
  || '/' || (SELECT count(*) FROM public.idempotency_keys)`;

/** `applied` or the SQL error; rolled back. */
function applied(uid, memo, target, cents = 1000) {
  return attempt(uid, `${asUser(`PERFORM ${apply(memo, target, cents, null)};`)} v := 'applied';`).replace(/^ok\|/, '');
}
/** The refusal code of a call that must raise, and proof that it changed nothing. */
function refused(uid, memo, target, cents = 1000) {
  const r = attempt(uid, `f0 := ${everything}; ${refuse(`PERFORM ${apply(memo, target, cents, 'co-refused')};`)}
    f1 := ${everything}; v := split_part(t, ':', 1) || CASE WHEN f0 = f1 THEN ', nothing changed' ELSE ', CHANGED SOMETHING' END;`);
  return r.replace(/^ok\|/, '');
}
const no = (code) => `${code}, nothing changed`;

/** Only a signed-in admin may change a role or deactivate a user (_guard_profile_role_lock). */
const setProfile = (uid, change) => psql(`BEGIN; ${claims(ADMIN)} UPDATE public.profiles SET ${change} WHERE id = '${uid}'; COMMIT;`);

function seedFixtures() {
  const user = (uid, tag, role) => `('${uid}', 'co-${tag}@example.invalid', '{"full_name":"[CO] ${tag}","role":"${role}"}'::jsonb)`;
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${user(REP_B, 'rep-b', 'sales_rep')},
    ${user(ADMIN_2, 'admin-2', 'admin')}, ${user(OFFICE, 'office', 'office')}, ${user(REP_OFF, 'rep-off', 'sales_rep')} ON CONFLICT DO NOTHING;`);
  const row = (uuid, number, type, cents, createdBy, salesman, customer = CUST) => `
    INSERT INTO public.invoices (id, customer_id, invoice_number, invoice_type, status, total_amount_cents, created_by, salesman_id, invoice_date, due_date)
      VALUES ('${uuid}', '${customer}', '[CO] ${number}', '${type}', 'draft', ${cents}, '${createdBy}', ${salesman ? `'${salesman}'` : 'NULL'},
        (now() AT TIME ZONE 'America/Chicago')::date, (now() AT TIME ZONE 'America/Chicago')::date + 30);
    UPDATE public.invoices SET status = 'posted', posted_by = '${ADMIN}', posted_at = now() WHERE id = '${uuid}';`;
  const inv = (key, createdBy, salesman, cents = 50000, customer = CUST) => row(INV[key], `INV-${key}`, 'chemical_sale', cents, createdBy, salesman, customer);
  const memo = (key, createdBy, salesman) => row(MEMO[key], `CM-${key}`, 'credit_memo', -20000, createdBy, salesman);
  seed('credit-own-name', `INSERT INTO public.customers (id, farm_name, account_number) VALUES
      ('${CUST}', '[CO] Credit Farm', '[CO]-A1'), ('${CUST_2}', '[CO] Second Farm', '[CO]-A2');
    ${inv('own', REP_A, REP_A)} ${inv('other', REP_B, REP_B)} ${inv('soldNotTyped', ADMIN, REP_A)}
    ${inv('typedNotSold', REP_A, REP_B)} ${inv('typedNoRep', REP_A, null)} ${inv('adminNoRep', ADMIN, null)}
    ${inv('otherCustomer', REP_A, REP_A, 50000, CUST_2)} ${inv('small', REP_A, REP_A, 5000)}
    ${inv('raceMove', REP_A, REP_A)} ${inv('raceRole', REP_B, REP_B)} ${inv('raceKey', REP_A, REP_A)} ${inv('offRep', REP_OFF, REP_OFF)}
    ${inv('raceMemo', REP_A, REP_A)} ${inv('raceOff', REP_B, REP_B)} ${inv('raceExpire', REP_A, REP_A)}
    ${memo('own', ADMIN, REP_A)} ${memo('other', ADMIN, REP_B)} ${memo('noRep', ADMIN, null)}
    ${memo('typedNotSold', REP_A, REP_B)} ${memo('typedNoRep', REP_A, null)} ${memo('race', ADMIN, REP_A)} ${memo('offRep', ADMIN, REP_OFF)}
    ${memo('raceMove', ADMIN, REP_A)} ${memo('sortsFirst', ADMIN, REP_A)}`);
  setProfile(REP_OFF, 'is_active = false');
  // The fixtures must be what their names say: no trigger may have filled or moved an owner.
  check('fixtures keep the owners they were given', scalar(`SELECT string_agg(COALESCE(right(created_by::text, 2), '-') || COALESCE(right(salesman_id::text, 2), '-'), ' ' ORDER BY id)
    FROM public.invoices WHERE id IN ('${INV.typedNotSold}', '${INV.typedNoRep}', '${INV.adminNoRep}', '${MEMO.own}', '${MEMO.noRep}');`), 'a2a5 a2- a1- a1a2 a1-');
}

function catalog(label, expectedMd5) {
  const row = scalar(`SELECT concat_ws('|', md5(replace(p.prosrc, chr(13), '')), p.proowner::regrole, p.prosecdef, p.provolatile::text, p.proconfig::text,
      pg_get_function_arguments(p.oid), (SELECT string_agg(g, ',' ORDER BY g) FROM (SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS g
        FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE') x),
      (SELECT count(*) FROM pg_proc WHERE proname = 'apply_credit_memo_to_invoice'))
    FROM pg_proc p WHERE p.proname = 'apply_credit_memo_to_invoice';`);
  check(label, row.slice(32), '|postgres|t|v|{"search_path=public, pg_temp"}|p_credit_memo_id uuid, p_target_invoice_id uuid, p_amount_cents bigint, '
    + 'p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text|authenticated,postgres,service_role|1');
  if (expectedMd5) assert.equal(row.slice(0, 32), expectedMd5, `${label}: body`);
  else assert.notEqual(row.slice(0, 32), OLD_MD5, `${label}: the body must have changed`);
}

function applyCandidate() {
  const r = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.equal(r.status, 0, `candidate failed to apply:\n${r.stdout}\n${r.stderr}`);
}
function runReverse(flags) {
  docker(['cp', REVERSE_PATH, `${NAME}:/tmp/reverse.sql`]);
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags, '-f', '/tmp/reverse.sql'], { allowFailure: true });
}
function reverseCandidate() {
  const r = runReverse(['-1']);
  assert.equal(r.status, 0, `reverse failed:\n${r.stdout}\n${r.stderr}`);
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`);
}

function proveRule() {
  console.log('\n[rule] who may apply what (each rolled back)');
  check('P1 rep, own invoice and credit: balances move exactly, one ledger row', attempt(REP_A,
    `${asUser(`PERFORM ${apply(MEMO.own, INV.own, 7000)};`)} v := ${money(INV.own)} || ' | ' || ${money(MEMO.own)} || ' | ' || ${ledger(INV.own)};`),
  'ok|43000,7000,posted | -13000,7000,posted | 1,7000');
  check('P1 rep pays an own invoice off in full', attempt(REP_A,
    `${asUser(`PERFORM ${apply(MEMO.own, INV.small, 5000)};`)} v := ${money(INV.small)};`), 'ok|0,5000,paid');
  check('P2 rep is the salesperson, someone else typed it', applied(REP_A, MEMO.own, INV.soldNotTyped), 'applied');
  check('P2 rep typed it and it has no salesperson', applied(REP_A, MEMO.own, INV.typedNoRep), 'applied');
  check('P1 the same with a credit whose id sorts before the invoice\'s (the other lock order)', applied(REP_A, MEMO.sortsFirst, INV.own), 'applied');
  check('P3 the other lock order refuses too', refused(REP_A, MEMO.sortsFirst, INV.other), no('INVOICE_SCOPE_DENIED'));
  check('P2 credit memo the rep typed with no salesperson', applied(REP_A, MEMO.typedNoRep, INV.own), 'applied');
  check('P3 another rep\'s invoice', refused(REP_A, MEMO.own, INV.other), no('INVOICE_SCOPE_DENIED'));
  check('P3 same rule for the other rep', refused(REP_B, MEMO.other, INV.own), no('INVOICE_SCOPE_DENIED'));
  check('P3 rep typed it, another rep is the salesperson', refused(REP_A, MEMO.own, INV.typedNotSold), no('INVOICE_SCOPE_DENIED'));
  check('P3 admin typed it, no salesperson', refused(REP_A, MEMO.own, INV.adminNoRep), no('INVOICE_SCOPE_DENIED'));
  check('P4 another rep\'s credit memo', refused(REP_A, MEMO.other, INV.own), no('CREDIT_MEMO_SCOPE_DENIED'));
  check('P4 credit memo the rep typed, another rep is the salesperson', refused(REP_A, MEMO.typedNotSold, INV.own), no('CREDIT_MEMO_SCOPE_DENIED'));
  check('P4 admin\'s credit memo with no salesperson', refused(REP_A, MEMO.noRep, INV.own), no('CREDIT_MEMO_SCOPE_DENIED'));
  for (const [m, i] of [['own', 'own'], ['other', 'other'], ['own', 'other'], ['noRep', 'adminNoRep'], ['typedNotSold', 'typedNotSold']]) {
    check(`P5 admin: credit "${m}" on invoice "${i}"`, applied(ADMIN, MEMO[m], INV[i]), 'applied');
  }
  for (const [who, uid] of [['office', OFFICE], ['driver', DRIVER], ['applicator', APPLICATOR]]) {
    check(`P6 ${who} stays refused`, refused(uid, MEMO.own, INV.own), no('INSUFFICIENT_ROLE'));
  }
  check('P6 a deactivated rep stays refused on their own records', refused(REP_OFF, MEMO.offRep, INV.offRep), no('INSUFFICIENT_ROLE'));

  console.log('\n[kept] limits that were already there');
  check('P7 more than the credit has left', refused(REP_A, MEMO.own, INV.own, 20001), no('AMOUNT_EXCEEDS_CREDIT'));
  check('P7 more than the invoice owes', refused(REP_A, MEMO.own, INV.small, 5001), no('AMOUNT_EXCEEDS_BALANCE'));
  check('P7 a different customer', refused(REP_A, MEMO.own, INV.otherCustomer), no('CUSTOMER_MISMATCH'));
  check('P7 a credit onto a credit', refused(REP_A, MEMO.own, MEMO.typedNoRep), no('TARGET_IS_CREDIT_MEMO'));
  check('P7 an unknown invoice', refused(REP_A, MEMO.own, id('dead')), no('TARGET_INVOICE_NOT_FOUND'));
  check('P7 an unknown credit memo', refused(REP_A, id('dead'), INV.own), no('CREDIT_MEMO_NOT_FOUND'));

  console.log('\n[retry] same request key');
  const first = `${asUser(`u := ${apply(MEMO.own, INV.own, 2500, 'co-retry')};`)}`;
  const move = `UPDATE public.invoices SET salesman_id = '${REP_B}' WHERE id = '${INV.own}';`;
  check('P8 a retry returns the first result and writes once', attempt(REP_A,
    `${first} f0 := ${everything}; ${asUser(`t := ${apply(MEMO.own, INV.own, 2500, 'co-retry')}::text;`)}
     v := (t = u::text) || ' | ' || (f0 = ${everything}) || ' | ' || ${ledger(INV.own)}
       || ' | ' || (SELECT count(*) FROM public.financial_audit_log WHERE operation_type = 'credit_memo_applied' AND entity_id = u);`),
  'ok|true | true | 1,2500 | 1');
  check('P8 a retry still returns the first result once the credit has paid the invoice off', attempt(REP_A,
    `${asUser(`u := ${apply(MEMO.own, INV.small, 5000, 'co-retry')};`)} ${asUser(`t := ${apply(MEMO.own, INV.small, 5000, 'co-retry')}::text;`)}
     v := (t = u::text) || ' | ' || ${money(INV.small)};`), 'ok|true | 0,5000,paid');
  check('P9 the key reused for another amount', attempt(REP_A,
    `${first} ${refuse(`PERFORM ${apply(MEMO.own, INV.own, 2600, 'co-retry')};`)} v := split_part(t, ':', 1) || ' | ' || ${ledger(INV.own)};`),
  'ok|IDEMPOTENCY_ARGUMENT_MISMATCH | 1,2500');
  check('P9 a retry after the invoice went to another rep (the first rep typed it)', attempt(REP_A,
    `${first} ${move} ${refuse(`PERFORM ${apply(MEMO.own, INV.own, 2500, 'co-retry')};`)} v := split_part(t, ':', 1) || ' | ' || ${ledger(INV.own)};`),
  'ok|INVOICE_SCOPE_DENIED | 1,2500');
  check('P9 an admin\'s retry after the same move returns the first result', attempt(ADMIN,
    `${first} ${move} ${asUser(`t := ${apply(MEMO.own, INV.own, 2500, 'co-retry')}::text;`)} v := (t = u::text) || ' | ' || ${ledger(INV.own)};`),
  'ok|true | 1,2500');
  check('P9 a retry after only the credit memo went to another rep', attempt(REP_A,
    `${first} UPDATE public.invoices SET salesman_id = '${REP_B}' WHERE id = '${MEMO.own}';
     ${refuse(`PERFORM ${apply(MEMO.own, INV.own, 2500, 'co-retry')};`)} v := split_part(t, ':', 1) || ' | ' || ${ledger(INV.own)};`),
  'ok|CREDIT_MEMO_SCOPE_DENIED | 1,2500');
  check('P9 a retry by someone who was an admin and is now a sales rep', attempt(ADMIN_2,
    `${asUser(`u := ${apply(MEMO.other, INV.other, 2500, 'co-retry')};`)} ${signIn(ADMIN)}
     UPDATE public.profiles SET role = 'sales_rep' WHERE id = '${ADMIN_2}'; ${signIn(ADMIN_2)}
     ${refuse(`PERFORM ${apply(MEMO.other, INV.other, 2500, 'co-retry')};`)} v := split_part(t, ':', 1) || ' | ' || ${ledger(INV.other)};`),
  'ok|INVOICE_SCOPE_DENIED | 1,2500');
  check('P9 another rep sending the same request', attempt(REP_A,
    `${first} ${signIn(REP_B)} ${refuse(`PERFORM ${apply(MEMO.own, INV.own, 2500, 'co-retry')};`)} v := split_part(t, ':', 1);`), 'ok|INVOICE_SCOPE_DENIED');
}

// ---- two real connections ----
function session(name, uid) {
  const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { cwd: ROOT, timeout: 45_000 });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (c) => { stdout += c; });
  child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c; });
  child.stdin.on('error', (e) => { stderr += e.message; });
  const done = new Promise((resolve) => child.once('close', (status) => resolve({ status, stdout, stderr })));
  child.stdin.write(`SET application_name = '${name}';\nBEGIN;\nSET LOCAL statement_timeout = '30s';\n${uid ? `${claims(uid)}\nSET LOCAL ROLE authenticated;\n` : ''}`);
  return { child, done };
}
async function until(sql, message) {
  for (const deadline = Date.now() + 20_000; Date.now() < deadline; await setTimeout(100)) if (scalar(sql) === 't') return;
  throw new Error(message);
}
const idle = (name) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${name}' AND state = 'idle in transaction' AND query LIKE '%co-ready%');`;
const waiting = (holder, waiter) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity a, pg_stat_activity b WHERE a.application_name = '${holder}'
  AND b.application_name = '${waiter}' AND b.wait_event_type = 'Lock' AND a.pid = ANY (pg_blocking_pids(b.pid)));`;
const uuidIn = (text) => /RESULT=([0-9a-f-]{36})/.exec(text)?.[1];

/** `holder` runs `held` and stays open; `caller` sends `call` and is SEEN waiting on it; `between` runs; the holder commits. */
async function race(tag, { holder = null, held, caller, call, between }) {
  const a = session(`${tag}-a`, holder);
  let b;
  try {
    a.child.stdin.write(`${held}\nSELECT 1 /* co-ready */;\n`);
    await until(idle(`${tag}-a`), `${tag}: the first connection never got ready`);
    b = session(`${tag}-b`, caller);
    b.child.stdin.end(`SELECT 'RESULT=' || ${call};\nCOMMIT;\n`);
    await until(waiting(`${tag}-a`, `${tag}-b`), `${tag}: the second connection never waited on the first`);
    between?.();
    a.child.stdin.end('COMMIT;\n');
    const [first, second] = await Promise.all([a.done, b.done]);
    assert.equal(first.status, 0, first.stderr);
    return { first: uuidIn(first.stdout), second: second.status === 0 ? uuidIn(second.stdout) : /ERROR:\s+([A-Z_]+)/.exec(second.stderr)?.[1] };
  } finally {
    a.child.kill();
    b?.child.kill();
  }
}

async function proveRaces() {
  console.log('\n[race] two real connections, the second seen waiting on the first');
  const lockRow = (inv) => `SELECT 1 FROM public.invoices WHERE id = '${inv}' FOR UPDATE;`;
  psql(`UPDATE public.invoices SET salesman_id = '${REP_A}' WHERE id = '${INV.raceMove}';
    UPDATE public.invoices SET salesman_id = '${REP_A}' WHERE id = '${MEMO.raceMove}';`);
  setProfile(ADMIN_2, `role = 'admin'`);
  setProfile(REP_B, 'is_active = true');
  const moved = await race('co-move', {
    held: `UPDATE public.invoices SET salesman_id = '${REP_B}' WHERE id = '${INV.raceMove}';`,
    caller: REP_A, call: apply(MEMO.race, INV.raceMove, 100),
  });
  check('P10 the invoice goes to another rep while the credit waits', `${moved.second} | ${scalar(`SELECT ${ledger(INV.raceMove)};`)}`, 'INVOICE_SCOPE_DENIED | 0,0');
  const demoted = await race('co-role', {
    held: lockRow(INV.raceRole), caller: ADMIN_2, call: apply(MEMO.race, INV.raceRole, 100),
    between: () => {
      setProfile(ADMIN_2, `role = 'sales_rep'`);
      assert.equal(scalar(`SELECT role FROM public.profiles WHERE id = '${ADMIN_2}';`), 'sales_rep', 'the role change committed');
    },
  });
  check('P11 an admin becomes a sales rep while the credit waits', `${demoted.second} | ${scalar(`SELECT ${ledger(INV.raceRole)};`)}`, 'INVOICE_SCOPE_DENIED | 0,0');
  const memoMoved = await race('co-memo', {
    held: `UPDATE public.invoices SET salesman_id = '${REP_B}' WHERE id = '${MEMO.raceMove}';`,
    caller: REP_A, call: apply(MEMO.raceMove, INV.raceMemo, 100),
  });
  check('P10 the credit memo goes to another rep while the credit waits', `${memoMoved.second} | ${scalar(`SELECT ${ledger(INV.raceMemo)};`)}`, 'CREDIT_MEMO_SCOPE_DENIED | 0,0');
  const deactivated = await race('co-off', {
    held: lockRow(INV.raceOff), caller: REP_B, call: apply(MEMO.other, INV.raceOff, 100),
    between: () => setProfile(REP_B, 'is_active = false'),
  });
  setProfile(REP_B, 'is_active = true');
  check('P11 a rep is deactivated while their credit waits', `${deactivated.second} | ${scalar(`SELECT ${ledger(INV.raceOff)};`)}`, 'INSUFFICIENT_ROLE | 0,0');
  // The saved result is found, then purged by another connection as expired while the retry waits on the invoice.
  const expiring = `co-expire-${Date.now()}`;
  const expiringCall = apply(MEMO.race, INV.raceExpire, 100, expiring);
  const original = attempt(REP_A, asUser(`v := ${expiringCall}::text;`), { commit: true }).replace(/^ok\|/, '');
  const expireBefore = scalar(`SELECT ${ledger(INV.raceExpire)};`);
  const expired = await race('co-expire', {
    held: lockRow(INV.raceExpire), caller: REP_A, call: expiringCall,
    between: () => psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key = '${expiring}';`),
  });
  check('P12 a retry whose key is purged during the wait still returns the first result',
    `${expired.second === original} | ${scalar(`SELECT ${ledger(INV.raceExpire)};`) === expireBefore}`, 'true | true');
  const before = scalar(`SELECT ${ledger(INV.raceKey)};`);
  const key = `co-double-${Date.now()}`;
  const call = apply(MEMO.race, INV.raceKey, 100, key);
  const twice = await race('co-double', { holder: REP_A, held: `SELECT 'RESULT=' || ${call};`, caller: REP_A, call });
  assert.ok(twice.first, 'the first submit must return an id');
  const [n0, c0] = before.split(',').map(Number);
  check('P12 a double submit gives both the same result and one ledger row', `${twice.first === twice.second} | ${scalar(`SELECT ${ledger(INV.raceKey)};`)}`, `true | ${n0 + 1},${c0 + 100}`);
}

try {
  if (!reuse) {
    buildContainer({ stopBefore: CANDIDATE });
    seedUsers();
  } else if (scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`) === '1') {
    reverseCandidate();
  }
  seedFixtures();

  console.log('\n[control] previous body');
  catalog('previous body, attributes and grants', OLD_MD5);
  assert.equal(applied(REP_A, MEMO.own, INV.other), 'applied', 'control: the P3 call must give a different answer under the previous body');

  console.log('\n[apply] candidate as one message');
  const auto = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: (await import('node:fs')).readFileSync(CANDIDATE_PATH, 'utf8'), allowFailure: true });
  assert.match(auto.stderr, /CREDIT_APPLY_OWN_NOT_IN_TRANSACTION/, `statement by statement must be refused:\n${auto.stderr}`);
  catalog('refused statement by statement, nothing changed', OLD_MD5);
  applyCandidate();
  catalog('new body, same attributes and grants');

  proveRule();
  await proveRaces();

  console.log('\n[reverse]');
  const historyBefore = scalar(`SELECT ${everything};`);
  reverseCandidate();
  catalog('the reverse file restores the previous body', OLD_MD5);
  assert.notEqual(runReverse(['-1']).status, 0, 'a second reverse must be refused');
  applyCandidate();
  catalog('the candidate applies again');
  check('recorded applications and balances are untouched by reverse and re-apply', String(historyBefore === scalar(`SELECT ${everything};`)), 'true');
  check('the rule is back', refused(REP_A, MEMO.own, INV.other), no('INVOICE_SCOPE_DENIED'));

  console.log(`\nCREDIT_APPLY_OWN_PROOF_PASS (${checks} checks)`);
} finally {
  if (!keep) removeContainer();
  else console.log(`[credit-own] left ${NAME} running`);
}
