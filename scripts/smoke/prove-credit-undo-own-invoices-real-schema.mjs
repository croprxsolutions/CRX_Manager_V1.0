#!/usr/bin/env node
/**
 * Proof for 20270430150000_credit_undo_own_invoices_only (contract cases P1-P14,
 * docs/plans/2026-12-22-credit-undo-own-invoices-CONTRACT.md).
 *
 * Builds a disposable database (checked-in baseline + every migration before the candidate), records what the
 * previous body does with the control call, applies the candidate the way the apply script sends it (one
 * message), proves each case as the signed-in `authenticated` caller, then proves the reverse file and a
 * re-apply. Never touches the live project (--network none). Prints CREDIT_UNDO_OWN_PROOF_PASS.
 *
 * While iterating: UNDO_PATHS_CONTAINER=<name> CREDIT_UNDO_KEEP=1 leaves the database running, and
 * CREDIT_UNDO_REUSE=1 then runs against it (remove it yourself by name).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import {
  applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, id, NAME, psql, refuse, removeContainer,
  ROOT, scalar, seed, seedUsers, signIn, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270430150000_credit_undo_own_invoices_only.sql';
const STEM = path.basename(CANDIDATE, '.sql');
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE_PATH = path.join(ROOT, 'scripts', 'smoke', 'credit-undo-own-invoices-reverse.sql');
const FN = 'reverse_credit_memo_application';
const OLD_MD5 = 'a0719c71b5570459bf5aba94cdf5c3f5';
const reuse = process.env.CREDIT_UNDO_REUSE === '1';
const keep = reuse || process.env.CREDIT_UNDO_KEEP === '1';

const { admin: ADMIN, rep: REP_A, driver: DRIVER, applicator: APPLICATOR } = USERS;
const REP_B = id('a5');
const ADMIN_2 = id('a6');
const OFFICE = id('a7');
const REP_OFF = id('a8');
const CUST = id('4c1');
const INV = {
  own: id('4e1'), other: id('4e2'), soldNotTyped: id('4e3'), typedNotSold: id('4e4'), typedNoRep: id('4e5'),
  adminNoRep: id('4e6'), small: id('4e7'), pastDue: id('4e8'), offRep: id('4e9'), raceMove: id('4ea'),
  raceMemo: id('4eb'), raceRole: id('4ec'), raceOff: id('4ed'), raceKey: id('4ee'), raceTwoKeys: id('4ef'),
  raceExpire: id('4e0'), raceVoid: id('4d2'), raceVoidAfter: id('4d3'), raceBlock: id('4d4'),
};
const MEMO = {
  own: id('4f1'), other: id('4f2'), noRep: id('4f3'), typedNotSold: id('4f4'), typedNoRep: id('4f5'),
  race: id('4f6'), offRep: id('4f7'), raceMove: id('4f8'),
  sortsFirst: id('4d1'), // every other credit id sorts after every invoice id, so this one takes the other lock order
};

let checks = 0;
function check(name, observed, expected) {
  assert.equal(observed, expected, name);
  checks += 1;
  console.log(`  PASS  ${name}: ${observed}`);
}

const applyCall = (memo, target, cents) => `public.apply_credit_memo_to_invoice('${memo}', '${target}', ${cents}, auth.uid(), NULL)`;
/** `app` is SQL for the application id; inside a probe that is the variable `u`, set by `given`. */
const undo = (app = 'u', key = null, reason = 'proof') => `public.${FN}(${app}, '${reason}', auth.uid(), ${key ? `'${key}'` : 'NULL'})`;
/** An admin applies the credit (unless `by` says who), then `uid` is the signed-in user. */
const given = (uid, memo, target, cents = 1000, by = ADMIN) => `${signIn(by)} ${asUser(`u := ${applyCall(memo, target, cents)};`)} ${signIn(uid)}`;
const money = (inv) => `(SELECT balance_cents || ',' || credit_applied_cents || ',' || status FROM public.invoices WHERE id = '${inv}')`;
const undone = (app = 'u') => `(SELECT (a.reversed_at IS NOT NULL) || ',' || (SELECT count(*) FROM public.financial_audit_log f
  WHERE f.operation_type = 'credit_memo_unapplied' AND f.entity_id = a.id) FROM public.credit_memo_applications a WHERE a.id = ${app})`;
/** Everything a refused call could have changed. */
const everything = `(SELECT md5(string_agg(i::text, '' ORDER BY i.id)) FROM public.invoices i)
  || COALESCE((SELECT md5(string_agg(a::text, '' ORDER BY a.id)) FROM public.credit_memo_applications a), '-')
  || (SELECT count(*) FROM public.financial_audit_log) || '/' || (SELECT count(*) FROM public.idempotency_keys)`;
const clean = (r) => r.replace(/^ok\|/, '');
const no = (code) => `${code}, nothing changed`;

/** `undone` or the SQL error; rolled back. */
const undid = (uid, memo, target, by) => clean(attempt(uid, `${given(uid, memo, target, 1000, by)} ${asUser(`PERFORM ${undo()};`)}
  v := CASE WHEN ${undone()} = 'true,1' THEN 'undone' ELSE ${undone()} END;`));
/** The refusal code of an undo that must raise, and proof that it changed nothing. */
const refused = (uid, memo, target, { by, call = undo('u', 'cu-refused'), before = '' } = {}) => clean(attempt(uid, `${given(uid, memo, target, 1000, by)} ${before}
  f0 := ${everything}; ${refuse(`PERFORM ${call};`)} f1 := ${everything};
  v := split_part(t, ':', 1) || CASE WHEN f0 = f1 THEN ', nothing changed' ELSE ', CHANGED SOMETHING' END;`));

const CLOSE_MONTH = `INSERT INTO public.accounting_periods (period_start, period_end, status, closed_by, closed_at)
  SELECT date_trunc('month', d)::date, (date_trunc('month', d) + interval '1 month - 1 day')::date, 'closed', '${ADMIN}', now()
    FROM (SELECT now() AT TIME ZONE 'America/Chicago' AS d) x;`;

/** Only a signed-in admin may change a role or deactivate a user (_guard_profile_role_lock). */
const setProfile = (uid, change) => psql(`BEGIN; ${claims(ADMIN)} UPDATE public.profiles SET ${change} WHERE id = '${uid}'; COMMIT;`);
const moveTo = (inv, uid) => `UPDATE public.invoices SET salesman_id = '${uid}' WHERE id = '${inv}';`;

function seedFixtures() {
  const user = (uid, tag, role) => `('${uid}', 'cu-${tag}@example.invalid', '{"full_name":"[CU] ${tag}","role":"${role}"}'::jsonb)`;
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${user(REP_B, 'rep-b', 'sales_rep')},
    ${user(ADMIN_2, 'admin-2', 'admin')}, ${user(OFFICE, 'office', 'office')}, ${user(REP_OFF, 'rep-off', 'sales_rep')} ON CONFLICT DO NOTHING;`);
  const row = (uuid, number, type, cents, createdBy, salesman, dueIn = 30) => `
    INSERT INTO public.invoices (id, customer_id, invoice_number, invoice_type, status, total_amount_cents, created_by, salesman_id, invoice_date, due_date)
      VALUES ('${uuid}', '${CUST}', '[CU] ${number}', '${type}', 'draft', ${cents}, '${createdBy}', ${salesman ? `'${salesman}'` : 'NULL'},
        (now() AT TIME ZONE 'America/Chicago')::date + LEAST(0, ${dueIn}), (now() AT TIME ZONE 'America/Chicago')::date + ${dueIn});
    UPDATE public.invoices SET status = 'posted', posted_by = '${ADMIN}', posted_at = now() WHERE id = '${uuid}';`;
  const inv = (key, createdBy, salesman, cents = 50000, dueIn = 30) => row(INV[key], `INV-${key}`, 'chemical_sale', cents, createdBy, salesman, dueIn);
  const memo = (key, createdBy, salesman) => row(MEMO[key], `CM-${key}`, 'credit_memo', -20000, createdBy, salesman);
  seed('credit-undo-own-name', `INSERT INTO public.customers (id, farm_name, account_number) VALUES ('${CUST}', '[CU] Undo Farm', '[CU]-A1');
    ${inv('own', REP_A, REP_A)} ${inv('other', REP_B, REP_B)} ${inv('soldNotTyped', ADMIN, REP_A)}
    ${inv('typedNotSold', REP_A, REP_B)} ${inv('typedNoRep', REP_A, null)} ${inv('adminNoRep', ADMIN, null)}
    ${inv('small', REP_A, REP_A, 5000)} ${inv('pastDue', REP_A, REP_A, 5000, -5)} ${inv('offRep', REP_OFF, REP_OFF)}
    ${inv('raceMove', REP_A, REP_A)} ${inv('raceMemo', REP_A, REP_A)} ${inv('raceRole', REP_B, REP_B)} ${inv('raceOff', REP_B, REP_B)}
    ${inv('raceKey', REP_A, REP_A)} ${inv('raceTwoKeys', REP_A, REP_A)} ${inv('raceExpire', REP_A, REP_A)}
    ${inv('raceVoid', REP_A, REP_A)} ${inv('raceVoidAfter', REP_A, REP_A)} ${inv('raceBlock', REP_A, REP_A)}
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
      pg_get_function_arguments(p.oid), pg_get_function_result(p.oid), (SELECT string_agg(g, ',' ORDER BY g) FROM (SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS g
        FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE') x),
      (SELECT count(*) FROM pg_proc WHERE proname = '${FN}'))
    FROM pg_proc p WHERE p.proname = '${FN}';`);
  check(label, row.slice(32), '|postgres|t|v|{"search_path=public, pg_temp"}|p_application_id uuid, p_reason text, '
    + 'p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text|jsonb|authenticated,postgres,service_role|1');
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
  console.log('\n[rule] who may undo what (each rolled back)');
  check('P1 rep, own invoice and credit: balances go back exactly, the undo is recorded', attempt(REP_A,
    `${given(REP_A, MEMO.own, INV.own, 7000)} t2 := ${money(INV.own)} || ' | ' || ${money(MEMO.own)}; ${asUser(`r := ${undo()};`)}
     v := t2 || ' -> ' || ${money(INV.own)} || ' | ' || ${money(MEMO.own)} || ' | ' || ${undone()} || ' | '
       || (SELECT (reversed_by = '${REP_A}') || ',' || (applied_by = '${ADMIN}') || ',' || reversal_reason FROM public.credit_memo_applications WHERE id = u)
       || ' | ' || (r = jsonb_build_object('success', true, 'application_id', u, 'credit_memo_id', '${MEMO.own}', 'target_invoice_id', '${INV.own}', 'amount_cents', 7000));`),
  'ok|43000,7000,posted | -13000,7000,posted -> 50000,0,posted | -20000,0,posted | true,1 | true,true,proof | true');
  check('P1 a paid-off invoice reopens', attempt(REP_A,
    `${given(REP_A, MEMO.own, INV.small, 5000)} t2 := ${money(INV.small)}; ${asUser(`PERFORM ${undo()};`)} v := t2 || ' -> ' || ${money(INV.small)};`), 'ok|0,5000,paid -> 5000,0,posted');
  check('P1 a paid-off invoice that is past due reopens as overdue', attempt(REP_A,
    `${given(REP_A, MEMO.own, INV.pastDue, 5000)} t2 := ${money(INV.pastDue)}; ${asUser(`PERFORM ${undo()};`)} v := t2 || ' -> ' || ${money(INV.pastDue)};`), 'ok|0,5000,paid -> 5000,0,overdue');
  check('P1 another credit on the same invoice stays applied', attempt(REP_A,
    `${given(REP_A, MEMO.typedNoRep, INV.own, 3000)} ${given(REP_A, MEMO.own, INV.own, 7000)} ${asUser(`PERFORM ${undo()};`)}
     v := ${money(INV.own)} || ' | ' || ${money(MEMO.typedNoRep)} || ' | ' || ${money(MEMO.own)};`), 'ok|47000,3000,posted | -17000,3000,posted | -20000,0,posted');
  check('P2 rep undoes a credit they applied themselves', undid(REP_A, MEMO.own, INV.own, REP_A), 'undone');
  check('P2 rep is the salesperson, someone else typed it', undid(REP_A, MEMO.own, INV.soldNotTyped), 'undone');
  check('P2 rep typed it and it has no salesperson', undid(REP_A, MEMO.own, INV.typedNoRep), 'undone');
  check('P2 credit memo the rep typed with no salesperson', undid(REP_A, MEMO.typedNoRep, INV.own), 'undone');
  check('P2 the other lock order', undid(REP_A, MEMO.sortsFirst, INV.own), 'undone');
  check('P3 the other lock order refuses too', refused(REP_A, MEMO.sortsFirst, INV.other), no('INVOICE_SCOPE_DENIED'));
  check('P3 another rep\'s invoice', refused(REP_A, MEMO.own, INV.other), no('INVOICE_SCOPE_DENIED'));
  check('P3 same rule for the other rep', refused(REP_B, MEMO.other, INV.own), no('INVOICE_SCOPE_DENIED'));
  check('P3 rep typed it, another rep is the salesperson', refused(REP_A, MEMO.own, INV.typedNotSold), no('INVOICE_SCOPE_DENIED'));
  check('P3 admin typed it, no salesperson', refused(REP_A, MEMO.own, INV.adminNoRep), no('INVOICE_SCOPE_DENIED'));
  check('P3 rep applied it, then the invoice went to another rep', refused(REP_A, MEMO.own, INV.own, { by: REP_A, before: moveTo(INV.own, REP_B) }), no('INVOICE_SCOPE_DENIED'));
  check('P4 another rep\'s credit memo', refused(REP_A, MEMO.other, INV.own), no('CREDIT_MEMO_SCOPE_DENIED'));
  check('P4 credit memo the rep typed, another rep is the salesperson', refused(REP_A, MEMO.typedNotSold, INV.own), no('CREDIT_MEMO_SCOPE_DENIED'));
  check('P4 admin\'s credit memo with no salesperson', refused(REP_A, MEMO.noRep, INV.own), no('CREDIT_MEMO_SCOPE_DENIED'));
  for (const [m, i] of [['own', 'own'], ['other', 'other'], ['own', 'other'], ['noRep', 'adminNoRep'], ['typedNotSold', 'typedNotSold']]) {
    check(`P5 admin: credit "${m}" on invoice "${i}"`, undid(ADMIN, MEMO[m], INV[i]), 'undone');
  }
  for (const [who, uid] of [['office', OFFICE], ['driver', DRIVER], ['applicator', APPLICATOR]]) {
    check(`P6 ${who} stays refused`, refused(uid, MEMO.own, INV.own), no('INSUFFICIENT_ROLE'));
  }
  check('P6 a deactivated rep stays refused on their own records', refused(REP_OFF, MEMO.offRep, INV.offRep), no('INSUFFICIENT_ROLE'));
  check('P6 a rep who names an admin as the actor', refused(REP_A, MEMO.own, INV.other, { call: `public.${FN}(u, 'proof', '${ADMIN}', NULL)` }), no('ACTOR_MISMATCH'));

  console.log('\n[kept] limits that were already there');
  check('P7 no reason', refused(REP_A, MEMO.own, INV.own, { call: undo('u', null, ' ') }), no('REASON_REQUIRED'));
  check('P7 an unknown application', refused(REP_A, MEMO.own, INV.own, { call: undo(`'${id('dead')}'`) }), no('CREDIT_APPLICATION_NOT_FOUND'));
  check('P7 already undone', refused(REP_A, MEMO.own, INV.own, { before: asUser(`PERFORM ${undo('u', 'cu-first')};`) }), no('CREDIT_APPLICATION_ALREADY_REVERSED'));
  check('P7 the application\'s month is closed', refused(REP_A, MEMO.own, INV.own, {
    before: CLOSE_MONTH,
  }).replace(/^Date .* falls in closed accounting period.*, nothing changed$/, 'closed period, nothing changed'), 'closed period, nothing changed');

  console.log('\n[retry] same request key');
  const setup = (uid, memo = MEMO.own, target = INV.own) => `${given(uid, memo, target, 2500)} ${asUser(`r := ${undo('u', 'cu-retry')};`)}`;
  const again = refuse(`PERFORM ${undo('u', 'cu-retry')};`);
  check('P8 a retry returns the first result and writes once', attempt(REP_A,
    `${setup(REP_A)} f0 := ${everything}; ${asUser(`r2 := ${undo('u', 'cu-retry')};`)}
     v := (r = r2) || ' | ' || (f0 = ${everything}) || ' | ' || ${undone()} || ' | ' || ${money(INV.own)};`), 'ok|true | true | true,1 | 50000,0,posted');
  check('P8 a retry after the month was closed returns the first result', attempt(REP_A,
    `${setup(REP_A)} ${CLOSE_MONTH} ${asUser(`r2 := ${undo('u', 'cu-retry')};`)} v := (r = r2) || ' | ' || ${undone()};`), 'ok|true | true,1');
  check('P9 the key reused for another application', attempt(REP_A,
    `${setup(REP_A)} ${given(REP_A, MEMO.own, INV.soldNotTyped)} ${again} v := split_part(t, ':', 1) || ' | ' || ${undone()};`), 'ok|IDEMPOTENCY_ARGUMENT_MISMATCH | false,0');
  check('P9 a retry after the invoice went to another rep', attempt(REP_A,
    `${setup(REP_A)} ${moveTo(INV.own, REP_B)} ${again} v := split_part(t, ':', 1) || ' | ' || ${undone()};`), 'ok|INVOICE_SCOPE_DENIED | true,1');
  check('P9 a retry after only the credit memo went to another rep', attempt(REP_A,
    `${setup(REP_A)} ${moveTo(MEMO.own, REP_B)} ${again} v := split_part(t, ':', 1) || ' | ' || ${undone()};`), 'ok|CREDIT_MEMO_SCOPE_DENIED | true,1');
  check('P9 an admin\'s retry after the same move returns the first result', attempt(ADMIN,
    `${setup(ADMIN)} ${moveTo(INV.own, REP_B)} ${asUser(`r2 := ${undo('u', 'cu-retry')};`)} v := (r = r2) || ' | ' || ${undone()};`), 'ok|true | true,1');
  check('P9 another rep sending the same request', attempt(REP_A,
    `${setup(REP_A)} ${signIn(REP_B)} ${again} v := split_part(t, ':', 1);`), 'ok|INVOICE_SCOPE_DENIED');
  check('P9 a retry by someone who was an admin and is now a sales rep', attempt(ADMIN_2,
    `${setup(ADMIN_2, MEMO.other, INV.other)} ${signIn(ADMIN)} UPDATE public.profiles SET role = 'sales_rep' WHERE id = '${ADMIN_2}'; ${signIn(ADMIN_2)}
     ${again} v := split_part(t, ':', 1) || ' | ' || ${undone()};`), 'ok|INVOICE_SCOPE_DENIED | true,1');

  console.log('\n[other undo paths] admin only, unchanged');
  check('P13 voiding the invoice still gives the credit back', attempt(ADMIN,
    `${given(ADMIN, MEMO.other, INV.own, 2500)} ${asUser(`PERFORM public.void_invoice('${INV.own}', 'proof', NULL);`)}
     v := ${undone()} || ' | ' || ${money(MEMO.other)} || ' | ' || (SELECT status FROM public.invoices WHERE id = '${INV.own}');`), 'ok|true,1 | -20000,0,posted | voided');
  check('P13 unapplying the credit memo still undoes its application', attempt(ADMIN,
    `${given(ADMIN, MEMO.other, INV.own, 2500)} ${asUser(`PERFORM public.unapply_credit_memo('${MEMO.other}', 'proof', auth.uid(), NULL);`)}
     v := ${undone()} || ' | ' || ${money(INV.own)} || ' | ' || (SELECT status FROM public.invoices WHERE id = '${MEMO.other}');`), 'ok|true,1 | 50000,0,posted | voided');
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
const idle = (name) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${name}' AND state = 'idle in transaction' AND query LIKE '%cu-ready%');`;
const waiting = (holder, waiter) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity a, pg_stat_activity b WHERE a.application_name = '${holder}'
  AND b.application_name = '${waiter}' AND b.wait_event_type = 'Lock' AND a.pid = ANY (pg_blocking_pids(b.pid)));`;
const outcome = (r) => (r.status === 0 ? /RESULT=(.*)/.exec(r.stdout)?.[1] : /ERROR:\s+([A-Z_]+|deadlock detected)/.exec(r.stderr)?.[1]);

/** `holder` runs `held` and stays open; `caller` sends `call` and is SEEN waiting on it; `between` runs; the holder commits. */
async function race(tag, { holder = null, held, caller, call, between }) {
  const a = session(`${tag}-a`, holder);
  let b;
  try {
    a.child.stdin.write(`${held}\nSELECT 1 /* cu-ready */;\n`);
    await until(idle(`${tag}-a`), `${tag}: the first connection never got ready`);
    b = session(`${tag}-b`, caller);
    b.child.stdin.end(`${call};\nCOMMIT;\n`);
    await until(waiting(`${tag}-a`, `${tag}-b`), `${tag}: the second connection never waited on the first`);
    between?.();
    a.child.stdin.end('COMMIT;\n');
    const [first, second] = await Promise.all([a.done, b.done]);
    assert.equal(first.status, 0, first.stderr);
    return { first: outcome(first), second: outcome(second) };
  } finally {
    a.child.kill();
    b?.child.kill();
  }
}

/**
 * A void holds the invoice and wants the credit memo while an undo holds the credit memo (its id sorts first) and
 * wants the invoice. A third connection holds the application until both are seen waiting, so the block is certain.
 */
async function blockEachOther(app, voidCall, undoCall) {
  const gate = session('cu-gate', null);
  const sessions = [];
  try {
    gate.child.stdin.write(`SELECT 1 FROM public.credit_memo_applications WHERE id = ${app} FOR UPDATE;\nSELECT 1 /* cu-ready */;\n`);
    await until(idle('cu-gate'), 'the gate connection never got ready');
    for (const [name, uid, call, blocker] of [['cu-block-void', ADMIN, voidCall, 'cu-gate'], ['cu-block-undo', REP_A, undoCall, 'cu-block-void']]) {
      const s = session(name, uid);
      sessions.push(s);
      s.child.stdin.end(`${call};\nCOMMIT;\n`);
      await until(waiting(blocker, name), `${name} never waited on ${blocker}`);
    }
    gate.child.stdin.end('COMMIT;\n');
    await gate.done;
    return (await Promise.all(sessions.map((s) => s.done))).map(outcome);
  } finally {
    [gate, ...sessions].forEach((s) => s.child.kill());
  }
}

async function proveRaces() {
  console.log('\n[race] two real connections, the second seen waiting on the first');
  const lockRow = (inv) => `SELECT 1 FROM public.invoices WHERE id = '${inv}' FOR UPDATE;`;
  /** A committed application of 100 cents, applied by an admin. */
  const committed = (memo, target) => `'${clean(attempt(ADMIN, asUser(`v := ${applyCall(memo, target, 100)}::text;`), { commit: true }))}'`;
  const result = (app, key) => `SELECT 'RESULT=' || ${undo(app, key)}::text`;
  const state = (app) => scalar(`SELECT ${undone(app)};`);
  psql(`${moveTo(INV.raceMove, REP_A)} ${moveTo(MEMO.raceMove, REP_A)}`);
  setProfile(ADMIN_2, `role = 'admin'`);
  setProfile(REP_B, 'is_active = true');

  let app = committed(MEMO.race, INV.raceMove);
  let r = await race('cu-move', { held: moveTo(INV.raceMove, REP_B), caller: REP_A, call: result(app) });
  check('P10 the invoice goes to another rep while the undo waits', `${r.second} | ${state(app)}`, 'INVOICE_SCOPE_DENIED | false,0');
  app = committed(MEMO.raceMove, INV.raceMemo);
  r = await race('cu-memo', { held: moveTo(MEMO.raceMove, REP_B), caller: REP_A, call: result(app) });
  check('P10 the credit memo goes to another rep while the undo waits', `${r.second} | ${state(app)}`, 'CREDIT_MEMO_SCOPE_DENIED | false,0');
  app = committed(MEMO.race, INV.raceRole);
  r = await race('cu-role', { held: lockRow(INV.raceRole), caller: ADMIN_2, call: result(app), between: () => setProfile(ADMIN_2, `role = 'sales_rep'`) });
  check('P11 an admin becomes a sales rep while the undo waits', `${r.second} | ${state(app)}`, 'INVOICE_SCOPE_DENIED | false,0');
  app = committed(MEMO.other, INV.raceOff);
  r = await race('cu-off', { held: lockRow(INV.raceOff), caller: REP_B, call: result(app), between: () => setProfile(REP_B, 'is_active = false') });
  setProfile(REP_B, 'is_active = true');
  check('P11 a rep is deactivated while their undo waits', `${r.second} | ${state(app)}`, 'INSUFFICIENT_ROLE | false,0');

  const run = Date.now();
  app = committed(MEMO.race, INV.raceKey);
  r = await race('cu-double', { holder: REP_A, held: `${result(app, `cu-double-${run}`)};`, caller: REP_A, call: result(app, `cu-double-${run}`) });
  assert.ok(r.first, 'the first undo must return a result');
  check('P12 a double submit gives both the same result and one undo', `${r.first === r.second} | ${state(app)}`, 'true | true,1');
  app = committed(MEMO.race, INV.raceTwoKeys);
  r = await race('cu-two-keys', { holder: REP_A, held: `${result(app, `cu-key1-${run}`)};`, caller: REP_A, call: result(app, `cu-key2-${run}`) });
  check('P12 two undos with different keys: the second is refused', `${r.second} | ${state(app)}`, 'CREDIT_APPLICATION_ALREADY_REVERSED | true,1');
  // The saved result is found, then purged by another connection as expired while the retry waits on the invoice.
  app = committed(MEMO.race, INV.raceExpire);
  const key = `cu-expire-${run}`;
  const original = clean(attempt(REP_A, asUser(`v := ${undo(app, key)}::text;`), { commit: true }));
  r = await race('cu-expire', { held: lockRow(INV.raceExpire), caller: REP_A, call: result(app, key), between: () => psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key = '${key}';`) });
  check('P12 a retry whose key is purged during the wait still returns the first result', `${r.second === original} | ${state(app)}`, 'true | true,1');

  // Voiding is final, so a reused database (CREDIT_UNDO_REUSE) has already used these invoices.
  if (scalar(`SELECT status FROM public.invoices WHERE id = '${INV.raceVoid}';`) === 'voided') return;
  const voids = (inv) => `SELECT public.void_invoice('${inv}', 'proof', NULL)`;
  app = committed(MEMO.race, INV.raceVoid);
  r = await race('cu-void', { holder: ADMIN, held: `${voids(INV.raceVoid)};`, caller: REP_A, call: result(app) });
  check('P14 an undo that waits for a void is refused as already undone', `${r.second} | ${state(app)}`, 'CREDIT_APPLICATION_ALREADY_REVERSED | true,1');
  app = committed(MEMO.race, INV.raceVoidAfter);
  r = await race('cu-void-after', { holder: REP_A, held: `${result(app)};`, caller: ADMIN, call: `${voids(INV.raceVoidAfter)}; SELECT 'RESULT=voided'` });
  check('P14 a void that waits for an undo does not give the credit back twice', `${r.second} | ${state(app)}`, 'voided | true,1');
  app = committed(MEMO.sortsFirst, INV.raceBlock);
  const both = await blockEachOther(app, `${voids(INV.raceBlock)}; SELECT 'RESULT=voided'`, result(app));
  check('P14 when a void and an undo block each other, one is cancelled whole and the credit goes back once',
    `${both.filter((x) => x === 'deadlock detected').length} cancelled | ${state(app)} | ${scalar(`SELECT ${money(MEMO.sortsFirst)};`)}`, '1 cancelled | true,1 | -20000,0,posted');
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
  assert.equal(undid(REP_A, MEMO.own, INV.other), 'undone', 'control: the P3 call must give a different answer under the previous body');
  assert.equal(undid(REP_A, MEMO.other, INV.own), 'undone', 'control: the P4 call must give a different answer under the previous body');

  console.log('\n[apply] candidate as one message');
  const auto = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: readFileSync(CANDIDATE_PATH, 'utf8'), allowFailure: true });
  assert.match(auto.stderr, /CREDIT_UNDO_OWN_NOT_IN_TRANSACTION/, `statement by statement must be refused:\n${auto.stderr}`);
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

  console.log(`\nCREDIT_UNDO_OWN_PROOF_PASS (${checks} checks)`);
} finally {
  if (!keep) removeContainer();
  else console.log(`[credit-undo] left ${NAME} running`);
}
