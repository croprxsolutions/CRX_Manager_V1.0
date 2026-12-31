#!/usr/bin/env node
/**
 * Proof for 20270504170000_prepay_apply_own_invoices_only (contract cases P1-P8,
 * docs/plans/2026-12-31-prepay-own-invoices-CONTRACT.md).
 *
 * Builds a disposable database (checked-in baseline + every migration before the candidate), shows what the
 * earlier body does, applies the candidate the way the apply script sends it (one message), proves each case as
 * the signed-in `authenticated` caller, then proves the reverse file and a re-apply. Never touches the live
 * project (--network none). Prints PREPAY_APPLY_OWN_PROOF_PASS.
 *
 * While iterating: UNDO_PATHS_CONTAINER=<name> PREPAY_OWN_KEEP=1 leaves the database running, and
 * PREPAY_OWN_REUSE=1 then runs against it (the name must start crx-prepay-own-proof; remove it yourself by name).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import {
  applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, id, NAME, psql, refuse, removeContainer,
  ROOT, scalar, seed, seedUsers, signIn, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270504170000_prepay_apply_own_invoices_only.sql';
const STEM = path.basename(CANDIDATE, '.sql');
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE_PATH = path.join(ROOT, 'scripts', 'smoke', 'prepay-own-invoices-reverse.sql');
const INNER = '_apply_prepay_to_invoice_replay_impl_20261015';
const OLD_MD5 = 'dcf4e049afaefc19d242b28e071478c7'; // also the live body, read 2026-12-31
const reuse = process.env.PREPAY_OWN_REUSE === '1';
const keep = reuse || process.env.PREPAY_OWN_KEEP === '1';

// Reuse undoes and re-applies the migration, so it may only run on a database this proof built.
if (reuse && !NAME.startsWith('crx-prepay-own-proof')) throw new Error('PREPAY_OWN_REUSE needs UNDO_PATHS_CONTAINER=crx-prepay-own-proof…');

const { admin: ADMIN, rep: REP_A, driver: DRIVER, applicator: APPLICATOR } = USERS;
const REP_B = id('b5');
const OFFICE = id('b7');
const REP_OFF = id('b8');
const OFFICE_2 = id('b9');
const CUST = id('4c1');
const CUST_2 = id('4c2');
const CREDIT = id('4d1');
const SMALL_CREDIT = id('4d2');
const INV = {
  own: id('4e1'), other: id('4e2'), soldNotTyped: id('4e3'), typedNotSold: id('4e4'), typedNoRep: id('4e5'),
  adminNoRep: id('4e6'), otherCustomer: id('4e7'), small: id('4e8'), draft: id('4e9'), offRep: id('4ea'),
  raceMove: id('4eb'), raceRole: id('4ec'), raceOff: id('4ed'), raceBatch: id('4ee'), raceKey: id('4ef'), raceExpire: id('4f1'),
};

let checks = 0;
function check(name, observed, expected) {
  assert.equal(observed, expected, name);
  checks += 1;
  console.log(`  PASS  ${name}: ${observed}`);
}

const apply = (inv, cents, key, credit = CREDIT) => `public.apply_prepay_to_invoice('${credit}', '${inv}', ${cents}, auth.uid(), '${key}')`;
const batch = (lines, key) => `public.batch_apply_prepayments('${JSON.stringify(lines.map(([inv, cents]) => ({ prepay_credit_id: CREDIT, invoice_id: inv, amount_cents: cents })))}'::jsonb, auth.uid(), '${key}')`;
const money = (inv) => `(SELECT balance_cents || ',' || prepay_applied_cents || ',' || status FROM public.invoices WHERE id = '${inv}')`;
const ledger = (inv) => `(SELECT count(*) || ',' || COALESCE(sum(applied_amount_cents), 0) FROM public.prepay_applications WHERE invoice_id = '${inv}')`;
const left = `(SELECT c.balance_cents || ',' || k.prepay_balance_cents FROM public.prepay_credits c JOIN public.customers k ON k.id = c.customer_id WHERE c.id = '${CREDIT}')`;
/** Everything a refused call could have changed. */
const everything = `(SELECT md5(string_agg(i::text, '' ORDER BY i.id)) FROM public.invoices i)
  || (SELECT md5(string_agg(c::text, '' ORDER BY c.id)) FROM public.prepay_credits c)
  || (SELECT md5(string_agg(k::text, '' ORDER BY k.id)) FROM public.customers k)
  || (SELECT count(*) FROM public.prepay_applications) || '/' || (SELECT count(*) FROM public.financial_audit_log)
  || '/' || (SELECT count(*) FROM public.idempotency_keys) || '/' || (SELECT count(*) FROM public.activity_feed)`;

/** The money and retry rows alone: the waiting cases change an invoice's owner or a profile on purpose. */
const moneyRows = `(SELECT md5(string_agg(concat_ws(',', i.id, i.balance_cents, i.prepay_applied_cents, i.status), '' ORDER BY i.id)) FROM public.invoices i)
  || (SELECT md5(string_agg(c::text, '' ORDER BY c.id)) FROM public.prepay_credits c)
  || (SELECT md5(string_agg(k::text, '' ORDER BY k.id)) FROM public.customers k)
  || (SELECT count(*) FROM public.prepay_applications) || '/' || (SELECT count(*) FROM public.financial_audit_log WHERE operation_type = 'prepay_applied')
  || '/' || (SELECT count(*) FROM public.idempotency_keys) || '/' || (SELECT count(*) FROM public.activity_feed)`;

/** `applied` or the SQL error; rolled back. */
const applied = (uid, call) => attempt(uid, `${asUser(`PERFORM ${call};`)} v := 'applied';`).replace(/^ok\|/, '');
/** The refusal code of a call that must raise, and proof that it changed nothing. */
const refused = (uid, call) => attempt(uid, `f0 := ${everything}; ${refuse(`PERFORM ${call};`)}
  f1 := ${everything}; v := split_part(t, ':', 1) || CASE WHEN f0 = f1 THEN ', nothing changed' ELSE ', CHANGED SOMETHING' END;`).replace(/^ok\|/, '');
const no = (code) => `${code}, nothing changed`;
/** Only a signed-in admin may change a role or deactivate a user (_guard_profile_role_lock). */
const setProfile = (uid, change) => psql(`BEGIN; ${claims(ADMIN)} UPDATE public.profiles SET ${change} WHERE id = '${uid}'; COMMIT;`);

function seedFixtures() {
  const user = (uid, tag, role) => `('${uid}', 'po-${tag}@example.invalid', '{"full_name":"[PO] ${tag}","role":"${role}"}'::jsonb)`;
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${user(REP_B, 'rep-b', 'sales_rep')},
    ${user(OFFICE, 'office', 'office')}, ${user(OFFICE_2, 'office-2', 'office')}, ${user(REP_OFF, 'rep-off', 'sales_rep')} ON CONFLICT DO NOTHING;`);
  const inv = (key, createdBy, salesman, cents = 50000, customer = CUST) => `
    INSERT INTO public.invoices (id, customer_id, invoice_number, invoice_type, status, total_amount_cents, created_by, salesman_id, invoice_date, due_date)
      VALUES ('${INV[key]}', '${customer}', '[PO] ${key}', 'chemical_sale', 'draft', ${cents}, '${createdBy}', ${salesman ? `'${salesman}'` : 'NULL'},
        (now() AT TIME ZONE 'America/Chicago')::date, (now() AT TIME ZONE 'America/Chicago')::date + 30);
    ${key === 'draft' ? '' : `UPDATE public.invoices SET status = 'posted', posted_by = '${ADMIN}', posted_at = now() WHERE id = '${INV[key]}';`}`;
  const credit = (uuid, cents) => `INSERT INTO public.prepay_credits (id, customer_id, season, original_amount_cents, balance_cents, payment_method, created_by, source_type)
    VALUES ('${uuid}', '${CUST}', '2027', ${cents}, ${cents}, 'check', '${ADMIN}', 'check');`;
  seed('prepay-own-name', `INSERT INTO public.customers (id, farm_name, account_number) VALUES
      ('${CUST}', '[PO] Prepay Farm', '[PO]-A1'), ('${CUST_2}', '[PO] Second Farm', '[PO]-A2');
    ${inv('own', REP_A, REP_A)} ${inv('other', REP_B, REP_B)} ${inv('soldNotTyped', ADMIN, REP_A)} ${inv('typedNotSold', REP_A, REP_B)}
    ${inv('typedNoRep', REP_A, null)} ${inv('adminNoRep', ADMIN, null)} ${inv('otherCustomer', REP_A, REP_A, 50000, CUST_2)}
    ${inv('small', REP_A, REP_A, 5000)} ${inv('draft', REP_A, REP_A)} ${inv('offRep', REP_OFF, REP_OFF)}
    ${inv('raceMove', REP_A, REP_A)} ${inv('raceRole', REP_B, REP_B)} ${inv('raceOff', REP_B, REP_B)} ${inv('raceBatch', OFFICE_2, OFFICE_2)}
    ${inv('raceKey', REP_A, REP_A)} ${inv('raceExpire', REP_A, REP_A)}
    ${credit(CREDIT, 100000)} ${credit(SMALL_CREDIT, 1000)}
    UPDATE public.customers SET prepay_balance_cents = 101000 WHERE id = '${CUST}';`);
  setProfile(REP_OFF, 'is_active = false');
  // The fixtures must be what their names say: no trigger may have filled or moved an owner.
  check('fixtures keep the owners they were given', scalar(`SELECT string_agg(COALESCE(right(created_by::text, 2), '-') || COALESCE(right(salesman_id::text, 2), '-'), ' ' ORDER BY id)
    FROM public.invoices WHERE id IN ('${INV.typedNotSold}', '${INV.typedNoRep}', '${INV.adminNoRep}', '${INV.raceBatch}');`), 'a2b5 a2- a1- b9b9');
  check('the salesperson column holds a user id', scalar(`SELECT string_agg(a.attname || '>' || c.confrelid::regclass, ' ' ORDER BY a.attname)
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = 'public.invoices'::regclass AND c.contype = 'f' AND a.attname = 'salesman_id';`), 'salesman_id>profiles');
}

function catalog(label, expectedMd5) {
  const row = scalar(`SELECT concat_ws('|', md5(replace(p.prosrc, chr(13), '')), p.proowner::regrole, p.prosecdef, p.provolatile::text, p.proconfig::text,
      pg_get_function_arguments(p.oid), (SELECT string_agg(g, ',' ORDER BY g) FROM (SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS g
        FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE') x),
      (SELECT count(*) FROM pg_proc WHERE proname = '${INNER}'))
    FROM pg_proc p WHERE p.proname = '${INNER}';`);
  check(label, row.slice(32), '|postgres|t|v|{"search_path=public, pg_temp"}|p_prepay_credit_id uuid, p_invoice_id uuid, p_amount_cents bigint, '
    + 'p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text|postgres|1');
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
  console.log('\n[rule] who may apply prepay to what (each rolled back)');
  check('P1 rep, own invoice: invoice, credit, customer and record move exactly once', attempt(REP_A,
    `${asUser(`u := ${apply(INV.own, 7000, 'po-1')};`)} v := ${money(INV.own)} || ' | ' || ${left} || ' | ' || ${ledger(INV.own)} || ' | '
      || (SELECT string_agg(actor_role || ',' || total_impact_cents, ';') FROM public.financial_audit_log WHERE operation_type = 'prepay_applied' AND entity_id = u);`),
  'ok|43000,7000,posted | 93000,94000 | 1,7000 | sales_rep,7000');
  check('P1 rep pays an own invoice off in full', attempt(REP_A, `${asUser(`PERFORM ${apply(INV.small, 5000, 'po-1')};`)} v := ${money(INV.small)};`), 'ok|0,5000,paid');
  check('P1 rep is the salesperson, someone else typed it', applied(REP_A, apply(INV.soldNotTyped, 100, 'po-1')), 'applied');
  check('P1 rep typed it and it has no salesperson', applied(REP_A, apply(INV.typedNoRep, 100, 'po-1')), 'applied');
  for (const [name, uid, key] of [['another rep\'s invoice', REP_A, 'other'], ['the same for the other rep', REP_B, 'own'],
    ['rep typed it, another rep is the salesperson', REP_A, 'typedNotSold'], ['admin typed it, no salesperson', REP_A, 'adminNoRep']]) {
    check(`P2 ${name}`, refused(uid, apply(INV[key], 100, 'po-2')), no('INVOICE_SCOPE_DENIED'));
  }
  for (const [who, uid] of [['admin', ADMIN], ['Office', OFFICE]]) {
    for (const key of ['own', 'other', 'typedNotSold', 'adminNoRep']) check(`P3 ${who}, one invoice (${key})`, applied(uid, apply(INV[key], 100, 'po-3')), 'applied');
    check(`P3 ${who}, a batch over both reps' invoices`, attempt(uid,
      `${asUser(`PERFORM ${batch([[INV.own, 1000], [INV.other, 2000], [INV.adminNoRep, 3000]], 'po-3b')};`)}
       v := ${ledger(INV.own)} || ' | ' || ${ledger(INV.other)} || ' | ' || ${ledger(INV.adminNoRep)} || ' | ' || ${left};`),
    'ok|1,1000 | 1,2000 | 1,3000 | 94000,95000');
  }
  for (const [who, uid, key] of [['driver', DRIVER, 'own'], ['applicator', APPLICATOR, 'own'], ['a deactivated rep on their own invoice', REP_OFF, 'offRep']]) {
    check(`P4 ${who} stays refused`, refused(uid, apply(INV[key], 100, 'po-4')), no('INSUFFICIENT_ROLE'));
  }
  check('P4 a rep\'s batch stays refused, even on an own invoice', refused(REP_A, batch([[INV.own, 100]], 'po-4b')), no('Admin access required'));
  check('P4 the inner function cannot be called by the app', refused(REP_A, `public.${INNER}('${CREDIT}', '${INV.own}', 100, auth.uid(), 'po-4')`),
    no(`permission denied for function ${INNER}`));
  check('P4 a call without a key stays refused', refused(REP_A, `public.apply_prepay_to_invoice('${CREDIT}', '${INV.own}', 100, auth.uid(), NULL)`), no('IDEMPOTENCY_KEY_REQUIRED'));

  console.log('\n[retry] same request key');
  const first = asUser(`u := ${apply(INV.own, 2500, 'po-5')};`);
  const again = apply(INV.own, 2500, 'po-5');
  const move = `UPDATE public.invoices SET salesman_id = '${REP_B}' WHERE id = '${INV.own}';`;
  check('P5 a retry returns the first result and writes nothing', attempt(REP_A,
    `${first} f0 := ${everything}; ${asUser(`t := ${again}::text;`)} v := (t = u::text) || ' | ' || (f0 = ${everything}) || ' | ' || ${ledger(INV.own)};`), 'ok|true | true | 1,2500');
  check('P5 a retry still works once the prepay has paid the invoice off', attempt(REP_A,
    `${asUser(`u := ${apply(INV.small, 5000, 'po-5')};`)} ${asUser(`t := ${apply(INV.small, 5000, 'po-5')}::text;`)} v := (t = u::text) || ' | ' || ${money(INV.small)};`), 'ok|true | 0,5000,paid');
  check('P5 the key used for another amount', attempt(REP_A,
    `${first} ${refuse(`PERFORM ${apply(INV.own, 2600, 'po-5')};`)} v := (t LIKE 'IDEMPOTENCY%') || ' | ' || ${ledger(INV.own)};`), 'ok|true | 1,2500');
  check('P5 a retry after the invoice went to another rep (the first rep typed it)', attempt(REP_A,
    `${first} ${move} f0 := ${everything}; ${refuse(`PERFORM ${again};`)} v := split_part(t, ':', 1) || ' | ' || (f0 = ${everything}) || ' | ' || ${ledger(INV.own)};`),
  'ok|INVOICE_SCOPE_DENIED | true | 1,2500');
  check('P5 Office retries after the same move: the first result', attempt(OFFICE,
    `${first} ${move} ${asUser(`t := ${again}::text;`)} v := (t = u::text) || ' | ' || ${ledger(INV.own)};`), 'ok|true | 1,2500');
  check('P5 another rep sending the same request gets nothing', attempt(REP_A,
    `${first} ${signIn(REP_B)} ${refuse(`PERFORM ${again};`)} v := split_part(t, ':', 1) || ' | ' || ${ledger(INV.own)};`), 'ok|IDEMPOTENCY_ACTOR_MISMATCH | 1,2500');

  console.log('\n[kept] limits that were already there');
  for (const [name, call, message] of [
    ['more than the credit has left', apply(INV.own, 1001, 'po-7', SMALL_CREDIT), 'Amount exceeds prepay balance ($10.00)'],
    ['more than the invoice owes', apply(INV.small, 5001, 'po-7'), 'Amount exceeds invoice balance ($50.00)'],
    ['another customer', apply(INV.otherCustomer, 100, 'po-7'), 'CUSTOMER_MISMATCH'],
    ['an unposted invoice', apply(INV.draft, 100, 'po-7'), 'Can only apply prepay to posted/overdue invoices (current status'],
    ['nothing', apply(INV.own, 0, 'po-7'), 'Application amount must be positive'],
    ['an unknown invoice', apply(id('dead'), 100, 'po-7'), 'Invoice not found'],
  ]) check(`P7 ${name}`, refused(REP_A, call), no(message));
  check('P8 one bad line in a batch saves none of it', refused(OFFICE, batch([[INV.own, 1000], [INV.small, 5001]], 'po-8')), no('Amount exceeds invoice balance ($50.00)'));
}

// ---- two real connections ----
function session(name, uid) {
  const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { cwd: ROOT, timeout: 45_000 });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (c) => { stdout += c; });
  child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c; });
  child.stdin.on('error', (e) => { stderr += e.message; });
  const done = new Promise((resolve) => { child.once('close', (status) => resolve({ status, stdout, stderr })); });
  child.stdin.write(`SET application_name = '${name}';\nBEGIN;\nSET LOCAL statement_timeout = '30s';\n${uid ? `${claims(uid)}\nSET LOCAL ROLE authenticated;\n` : ''}`);
  return { child, done };
}
async function until(sql, message) {
  for (const deadline = Date.now() + 20_000; Date.now() < deadline; await setTimeout(100)) if (scalar(sql) === 't') return;
  throw new Error(message);
}
const idle = (name) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${name}' AND state = 'idle in transaction' AND query LIKE '%po-ready%');`;
const waiting = (holder, waiter) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity a, pg_stat_activity b WHERE a.application_name = '${holder}'
  AND b.application_name = '${waiter}' AND b.wait_event_type = 'Lock' AND a.pid = ANY (pg_blocking_pids(b.pid)));`;
const resultIn = (text) => /RESULT=(.+)/.exec(text)?.[1].trim();

/** `holder` runs `held` and stays open; `caller` sends `call` and is SEEN waiting on it; `between` runs; the holder commits. */
async function race(tag, { holder = null, held, caller, call, between }) {
  const a = session(`${tag}-a`, holder);
  let b;
  try {
    a.child.stdin.write(`${held}\nSELECT 1 /* po-ready */;\n`);
    await until(idle(`${tag}-a`), `${tag}: the first connection never got ready`);
    b = session(`${tag}-b`, caller);
    b.child.stdin.end(`SELECT 'RESULT=' || ${call}::text;\nCOMMIT;\n`);
    await until(waiting(`${tag}-a`, `${tag}-b`), `${tag}: the second connection never waited on the first`);
    between?.();
    a.child.stdin.end('COMMIT;\n');
    const [first, second] = await Promise.all([a.done, b.done]);
    assert.equal(first.status, 0, first.stderr);
    return { first: resultIn(first.stdout), second: second.status === 0 ? resultIn(second.stdout) : /ERROR:\s+([A-Z_]+)/.exec(second.stderr)?.[1] };
  } finally {
    a.child.kill();
    b?.child.kill();
  }
}

async function proveRaces() {
  console.log('\n[race] two real connections, the second seen waiting on the first');
  const lockRow = (inv) => `SELECT 1 FROM public.invoices WHERE id = '${inv}' FOR UPDATE;`;
  const tag = Date.now().toString(36);
  const becomes = (uid, change, expected) => () => {
    setProfile(uid, change);
    assert.equal(scalar(`SELECT role || ',' || is_active FROM public.profiles WHERE id = '${uid}';`), expected, 'the profile change committed during the wait');
  };
  setProfile(OFFICE_2, `role = 'office', is_active = true`);
  setProfile(REP_B, 'is_active = true');
  psql(`UPDATE public.invoices SET salesman_id = '${REP_A}' WHERE id = '${INV.raceMove}';`);

  const moved0 = scalar(`SELECT ${moneyRows};`);
  const moved = await race('po-move', {
    held: `UPDATE public.invoices SET salesman_id = '${REP_B}' WHERE id = '${INV.raceMove}';`, caller: REP_A, call: apply(INV.raceMove, 100, `po-move-${tag}`),
  });
  check('P6 the invoice goes to another rep during the wait', `${moved.second}, ${scalar(`SELECT ${moneyRows};`) === moved0 ? 'nothing changed' : 'CHANGED SOMETHING'}`, no('INVOICE_SCOPE_DENIED'));
  const demoted0 = scalar(`SELECT ${moneyRows};`);
  const demoted = await race('po-role', {
    held: lockRow(INV.raceRole), caller: OFFICE_2, call: apply(INV.raceRole, 100, `po-role-${tag}`), between: becomes(OFFICE_2, `role = 'sales_rep'`, 'sales_rep,true'),
  });
  check('P6 an Office user becomes a sales rep during the wait', `${demoted.second}, ${scalar(`SELECT ${moneyRows};`) === demoted0 ? 'nothing changed' : 'CHANGED SOMETHING'}`, no('INVOICE_SCOPE_DENIED'));
  setProfile(OFFICE_2, `role = 'office'`);
  const batched0 = scalar(`SELECT ${moneyRows};`);
  const batched = await race('po-batch', {
    held: lockRow(INV.raceBatch), caller: OFFICE_2, call: batch([[INV.raceBatch, 100]], `po-batch-${tag}`), between: becomes(OFFICE_2, `role = 'sales_rep'`, 'sales_rep,true'),
  });
  check('P6 the same during a batch on an invoice under their own name', `${batched.second}, ${scalar(`SELECT ${moneyRows};`) === batched0 ? 'nothing changed' : 'CHANGED SOMETHING'}`, no('INSUFFICIENT_ROLE'));
  setProfile(OFFICE_2, `role = 'office'`);
  // The first line of a batch is done and the second waits: a role change now has to wait for the batch.
  const [own0, other0] = [INV.raceMove, INV.raceBatch].map((inv) => Number(scalar(`SELECT ${ledger(inv)};`).split(',')[0]));
  const second = await race('po-line2', {
    held: lockRow(INV.raceBatch), caller: OFFICE_2, call: batch([[INV.raceMove, 100], [INV.raceBatch, 100]], `po-line2-${tag}`),
    between: () => {
      const r = psql(`BEGIN; ${claims(ADMIN)} SET LOCAL lock_timeout = '1s'; UPDATE public.profiles SET role = 'sales_rep' WHERE id = '${OFFICE_2}'; COMMIT;`, { allowFailure: true });
      assert.match(r.stderr, /lock timeout/, 'the role change must wait for the batch');
    },
  });
  check('P6 a role change during the second line of a batch waits, and both lines are saved', `${JSON.parse(second.second).applied_count} | ${
    Number(scalar(`SELECT ${ledger(INV.raceMove)};`).split(',')[0]) - own0},${Number(scalar(`SELECT ${ledger(INV.raceBatch)};`).split(',')[0]) - other0}`, '2 | 1,1');
  const off0 = scalar(`SELECT ${moneyRows};`);
  const off = await race('po-off', {
    held: lockRow(INV.raceOff), caller: REP_B, call: apply(INV.raceOff, 100, `po-off-${tag}`), between: becomes(REP_B, 'is_active = false', 'sales_rep,false'),
  });
  setProfile(REP_B, 'is_active = true');
  check('P6 a rep is deactivated during the wait', `${off.second}, ${scalar(`SELECT ${moneyRows};`) === off0 ? 'nothing changed' : 'CHANGED SOMETHING'}`, no('INSUFFICIENT_ROLE'));

  // The saved result is found, then purged by another connection while the retry waits on the invoice.
  const expiring = apply(INV.raceExpire, 100, `po-expire-${tag}`);
  const original = attempt(REP_A, asUser(`v := ${expiring}::text;`), { commit: true }).replace(/^ok\|/, '');
  const expireBefore = scalar(`SELECT ${ledger(INV.raceExpire)};`);
  const expired = await race('po-expire', {
    held: lockRow(INV.raceExpire), caller: REP_A, call: expiring, between: () => psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key = 'po-expire-${tag}';`),
  });
  check('P5 a retry whose key is purged during the wait returns the first result',
    `${expired.second === original} | ${scalar(`SELECT ${ledger(INV.raceExpire)};`) === expireBefore}`, 'true | true');
  const [n0, c0] = scalar(`SELECT ${ledger(INV.raceKey)};`).split(',').map(Number);
  const call = apply(INV.raceKey, 100, `po-double-${tag}`);
  const twice = await race('po-double', { holder: REP_A, held: `SELECT 'RESULT=' || ${call};`, caller: REP_A, call });
  assert.ok(twice.first, 'the first submit must return an id');
  check('P5 a double submit gives both the same result and one record', `${twice.first === twice.second} | ${scalar(`SELECT ${ledger(INV.raceKey)};`)}`, `true | ${n0 + 1},${c0 + 100}`);
}

try {
  if (!reuse) {
    buildContainer({ stopBefore: CANDIDATE });
    seedUsers();
  } else if (scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`) === '1') {
    reverseCandidate();
  }
  seedFixtures();

  console.log('\n[control] the earlier body');
  catalog('earlier body, attributes and grants', OLD_MD5);
  for (const key of ['other', 'typedNotSold', 'adminNoRep']) check(`P2 before the change (${key})`, applied(REP_A, apply(INV[key], 100, 'po-0')), 'applied');

  console.log('\n[apply] candidate as one message');
  const auto = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: readFileSync(CANDIDATE_PATH, 'utf8'), allowFailure: true });
  assert.match(auto.stderr, /PREPAY_APPLY_OWN_NOT_IN_TRANSACTION/, `statement by statement must be refused:\n${auto.stderr}`);
  catalog('refused statement by statement, nothing changed', OLD_MD5);
  applyCandidate();
  catalog('new body, same attributes and grants');

  proveRule();
  await proveRaces();

  console.log('\n[reverse]');
  const before = scalar(`SELECT ${everything};`);
  reverseCandidate();
  catalog('the reverse file restores the earlier body', OLD_MD5);
  assert.notEqual(runReverse(['-1']).status, 0, 'a second reverse must be refused');
  applyCandidate();
  catalog('the candidate applies again');
  check('recorded applications and balances are untouched by reverse and re-apply', String(before === scalar(`SELECT ${everything};`)), 'true');
  check('the rule is back', refused(REP_A, apply(INV.other, 100, 'po-9')), no('INVOICE_SCOPE_DENIED'));

  console.log(`\nPREPAY_APPLY_OWN_PROOF_PASS (${checks} checks)`);
} finally {
  if (!keep) removeContainer();
  else console.log(`[prepay-own] left ${NAME} running`);
}
