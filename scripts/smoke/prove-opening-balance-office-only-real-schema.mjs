#!/usr/bin/env node
/**
 * Real-schema proof for 20270504090000_opening_balance_office_only.sql (Mason, 2026-12-08, question 9).
 * Contract: docs/plans/2026-12-30-opening-balance-office-only-CONTRACT.md, section 4.
 *
 * undo-paths/harness.mjs replays every earlier migration into a disposable database (network none). Each case signs in
 * as one user, calls the real function as `authenticated`, and is rolled back. The rep's cases must succeed before the
 * apply and be refused, with nothing changed, after it; every other case must give the same result both times.
 *
 * Run: node scripts/smoke/prove-opening-balance-office-only-real-schema.mjs   (needs Docker)
 * Faster rerun: UNDO_PATHS_CONTAINER=<a harness container built up to this file> OBO_REUSE=1 (the container is kept).
 * Prints OPENING_BALANCE_OFFICE_ONLY_PROOF_PASS, or each failing case and exits 1.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { applyAsOneMessage, asUser, attempt, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } from './undo-paths/harness.mjs';

const STEM = '20270504090000_opening_balance_office_only';
const FILE = path.join(ROOT, 'supabase/migrations', `${STEM}.sql`);
// Reads the normal invoice's paid amount too: 'saved <opening balance> / <normal invoice paid>'.
const REVERSE = path.join(ROOT, 'scripts/smoke/opening-balance-office-only-reverse.sql');
const REUSE = process.env.OBO_REUSE === '1';
const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;
const OFFICE = id('0b01'), REP_B = id('0b02');
const CUST = id('0b10'), OTHER = id('0b11'), INV = id('0b20'), MEMO = id('0b21'), PREPAY = id('0b22');
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
const OB = `(SELECT id FROM public.invoices WHERE customer_id = '${CUST}' AND invoice_type = 'opening_balance')`;
const OPEN = `(SELECT jsonb_agg(jsonb_build_object('invoice_id', id, 'balance_cents', balance_cents)) FROM public.invoices
  WHERE customer_id = '${CUST}' AND status IN ('posted', 'overdue') AND balance_cents > 0 AND deleted_at IS NULL)`;
const alloc = (...pairs) => `jsonb_build_array(${pairs.map(([inv, c]) => `jsonb_build_object('invoice_id', ${inv}, 'amount_cents', ${c})`).join(', ')})`;
const pay = (uid, total, allocations, key) => `r := public.allocate_payment('${CUST}', ${total}, 'check', '${key}', '${key}', ${TODAY}, NULL, ${allocations}, '${uid}', '${key}', ${OPEN});`;
const prepay = (uid) => `PERFORM public.apply_prepay_to_invoice('${PREPAY}', ${OB}, 1000, '${uid}', 'obo-prepay');`;
const credit = (uid) => `PERFORM public.apply_credit_memo_to_invoice('${MEMO}', ${OB}, 1000, '${uid}', 'obo-credit');`;
// Every row of every table a payment, prepay or credit writes, by content.
const everything = ['invoices', 'allocation_sets', 'invoice_line_allocations', 'payments', 'prepay_applications', 'prepay_credits',
  'credit_memo_applications', 'financial_audit_log', 'idempotency_keys', 'activity_feed', 'customers']
  .map((t) => `coalesce((SELECT md5(string_agg(x::text, '' ORDER BY x::text)) FROM public.${t} x), '-')`).join(' || ');
const settled = `(SELECT concat_ws(',', paid_amount_cents, prepay_applied_cents, credit_applied_cents, write_off_cents, balance_cents) FROM public.invoices WHERE id = ${OB})`;
const normalPaid = `(SELECT paid_amount_cents FROM public.invoices WHERE id = '${INV}')`;

/** The four settled amounts and the balance, then the normal invoice's paid amount, after the call; or the refusal code and whether anything changed. */
const run = (uid, stmt) => attempt(uid, `f0 := ${everything};
  BEGIN ${asUser(stmt)} SET CONSTRAINTS ALL IMMEDIATE; v := 'saved ' || ${settled} || ' / ' || ${normalPaid};
  EXCEPTION WHEN OTHERS THEN v := split_part(SQLERRM, ':', 1) || CASE WHEN f0 = ${everything} THEN ', nothing changed' ELSE ', CHANGED' END; END;`).replace(/^ok\|/, '');

const NO = 'OPENING_BALANCE_OFFICE_ONLY, nothing changed';
/** [label, result before, result after] */
function cases() {
  const x = [];
  const add = (label, uid, stmt, before, after = before) => x.push([label, run(uid, stmt), before, after]);
  add('1 own rep pays the opening balance', REP, pay(REP, 5000, alloc([OB, 5000]), 'obo-1'), 'saved 5000,0,0,0,25000 / 0', NO);
  add('2 own rep splits one check with a normal invoice', REP, pay(REP, 9000, alloc([`'${INV}'`, 4000], [OB, 5000]), 'obo-2'), 'saved 5000,0,0,0,25000 / 4000', NO);
  add('2 own rep pays the normal invoice alone, full open list sent', REP, pay(REP, 4000, alloc([`'${INV}'`, 4000]), 'obo-2b'), 'saved 0,0,0,0,30000 / 4000');
  // The same check and retry key: refused with the opening balance on it, then saved without it.
  x.push(['2 own rep retries the refused check without the opening balance', attempt(REP, `
    BEGIN ${asUser(pay(REP, 9000, alloc([`'${INV}'`, 4000], [OB, 5000]), 'obo-2c'))} v := 'first saved'; RAISE EXCEPTION 'undo first';
    EXCEPTION WHEN OTHERS THEN v := split_part(SQLERRM, ':', 1); END;
    ${asUser(pay(REP, 9000, alloc([`'${INV}'`, 9000]), 'obo-2c'))} v := v || ', then ' || ${settled} || ' / ' || ${normalPaid};`).replace(/^ok\|/, ''),
  'undo first, then 0,0,0,0,30000 / 9000', 'OPENING_BALANCE_OFFICE_ONLY, then 0,0,0,0,30000 / 9000']);
  add('3 own rep applies prepay', REP, prepay(REP), 'saved 0,1000,0,0,29000 / 0', NO);
  add('3 own rep applies a credit memo', REP, credit(REP), 'saved 0,0,1000,0,29000 / 0', NO);
  add('4 Office pays', OFFICE, pay(OFFICE, 5000, alloc([OB, 5000]), 'obo-4a'), 'saved 5000,0,0,0,25000 / 0');
  add('4 admin pays in full', ADMIN, pay(ADMIN, 30000, alloc([OB, 30000]), 'obo-4b'), 'saved 30000,0,0,0,0 / 0');
  add('4 admin applies prepay', ADMIN, prepay(ADMIN), 'saved 0,1000,0,0,29000 / 0');
  add('4 Office applies prepay', OFFICE, prepay(OFFICE), 'saved 0,1000,0,0,29000 / 0');
  add('4 admin applies a credit memo', ADMIN, credit(ADMIN), 'saved 0,0,1000,0,29000 / 0');
  add('4 admin writes off', ADMIN, `PERFORM public.apply_write_off(${OB}, 1000, 'obo proof', '${ADMIN}', 'obo-wo');`, 'saved 0,0,0,1000,29000 / 0');
  add('4 admin pays, then voids the payment', ADMIN, `${pay(ADMIN, 5000, alloc([OB, 5000]), 'obo-4c')}
    PERFORM public.void_payment((r ->> 'allocation_set_id')::uuid, 'obo proof', '${ADMIN}', 'obo-4d');`, 'saved 0,0,0,0,30000 / 0');
  // A credit that came from an opening balance still pays a normal invoice, by the own rep.
  x.push(['4 own rep applies an opening credit to a normal invoice', attempt(REP, `SET LOCAL session_replication_role = replica;
    UPDATE public.prepay_credits SET source_type = 'opening_balance' WHERE id = '${PREPAY}'; SET LOCAL session_replication_role = origin;
    BEGIN ${asUser(`PERFORM public.apply_prepay_to_invoice('${PREPAY}', '${INV}', 1000, '${REP}', 'obo-open-credit');`)}
    v := 'saved ' || (SELECT prepay_applied_cents FROM public.invoices WHERE id = '${INV}') || ' / ' || ${settled}; EXCEPTION WHEN OTHERS THEN v := SQLERRM; END;`).replace(/^ok\|/, ''),
  'saved 1000 / 0,0,0,0,30000', 'saved 1000 / 0,0,0,0,30000']);
  for (const [who, uid] of [['driver', DRIVER], ['applicator', APPLICATOR]]) {
    add(`5 ${who} pays`, uid, `r := public.allocate_payment('${CUST}', 5000, 'check', 'x', 'x', ${TODAY}, NULL, '[]'::jsonb, '${uid}', 'obo-5');`, 'Not authorized to allocate payments, nothing changed');
  }
  // Taking a credit back: applied by admin first, then undone by the own rep in the same rolled-back transaction.
  const undo = (uid) => attempt(ADMIN, `${asUser(`u := public.apply_credit_memo_to_invoice('${MEMO}', ${OB}, 1000, '${ADMIN}', 'obo-u1');`)}
    PERFORM set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true); PERFORM set_config('request.jwt.claim.sub', '${uid}', true);
    BEGIN ${asUser(`PERFORM public.reverse_credit_memo_application(u, 'obo proof', '${uid}', 'obo-u2');`)} v := 'undone ' || ${settled};
    EXCEPTION WHEN OTHERS THEN v := split_part(SQLERRM, ':', 1) || ' ' || ${settled}; END;`).replace(/^ok\|/, '');
  x.push(['3 own rep takes a credit back', undo(REP), 'undone 0,0,0,0,30000', 'OPENING_BALANCE_OFFICE_ONLY 0,0,1000,0,29000']);
  x.push(['4 admin takes a credit back', undo(ADMIN), 'undone 0,0,0,0,30000', 'undone 0,0,0,0,30000']);
  const reads = (uid) => attempt(uid, asUser(`v := (SELECT count(*) FROM public.invoices WHERE id = ${OB})::text;
    BEGIN v := v || ',' || (SELECT count(*) > 0 FROM public.get_customer_statement('${CUST}', ${TODAY} - 90, ${TODAY})); EXCEPTION WHEN OTHERS THEN v := v || ',' || SQLERRM; END;
    BEGIN v := v || ',' || (SELECT count(*) >= 0 FROM public.get_customer_statement('${OTHER}', ${TODAY} - 90, ${TODAY})); EXCEPTION WHEN OTHERS THEN v := v || ',' || SQLERRM; END;`)).replace(/^ok\|/, '');
  x.push(['6 own rep still opens the invoice and an own statement, not another customer\'s', reads(REP), '1,true,CUSTOMER_SCOPE_DENIED', '1,true,CUSTOMER_SCOPE_DENIED']);
  x.push(['6 another rep opens neither', reads(REP_B), '0,CUSTOMER_SCOPE_DENIED,CUSTOMER_SCOPE_DENIED', '0,CUSTOMER_SCOPE_DENIED,CUSTOMER_SCOPE_DENIED']);
  x.push(['6 Office opens all', reads(OFFICE), '1,true,true', '1,true,true']);
  return x;
}
function check(stage) {
  const bad = [];
  const all = cases();
  for (const [label, got, before, after] of all) {
    const want = stage === 'after' ? after : before;
    if (got !== want) bad.push(`${label}\n    expected: ${want}\n    got:      ${got}`);
    else console.log(`  ok  ${label}: ${got}`);
  }
  if (bad.length) throw new Error(`${stage}: ${bad.length} of ${all.length} cases wrong:\n  ${bad.join('\n  ')}`);
  console.log(`${stage.toUpperCase()}: all ${all.length} cases as expected`);
}

function seedFixtures() {
  if (scalar(`SELECT count(*) FROM public.customers WHERE id = '${CUST}';`) === '1') {
    assert.equal(scalar(`SELECT count(*) FROM public.invoices WHERE customer_id = '${CUST}' AND invoice_type = 'opening_balance';`), '1',
      'an earlier run stopped while seeding: remove this container and build a new one');
    return;
  }
  psql(`BEGIN; INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'obo-office@example.invalid', '{"full_name":"[OBO] Office","role":"office"}'::jsonb),
    ('${REP_B}', 'obo-rep-b@example.invalid', '{"full_name":"[OBO] Rep B","role":"sales_rep"}'::jsonb);
    INSERT INTO public.customers (id, farm_name, is_active, credit_limit_cents, assigned_sales_rep, prepay_balance_cents) VALUES
      ('${CUST}', '[OBO] Own Farm', true, 9000000, '${REP}', 0), ('${OTHER}', '[OBO] Other Farm', true, 9000000, NULL, 0);
    UPDATE public.customers SET default_commission_split = jsonb_build_object('splits', jsonb_build_array(
      jsonb_build_object('recipient_user_id', '${REP}', 'percentage', 100))) WHERE id = '${CUST}'; COMMIT;`);
  const row = (uuid, number, type, cents) => `INSERT INTO public.invoices (id, customer_id, invoice_number, invoice_type, status, total_amount_cents, created_by, salesman_id, invoice_date, due_date)
      VALUES ('${uuid}', '${CUST}', '[OBO] ${number}', '${type}', 'draft', ${cents}, '${ADMIN}', '${REP}', ${TODAY}, ${TODAY} + 30);
    UPDATE public.invoices SET status = 'posted', posted_by = '${ADMIN}', posted_at = now() WHERE id = '${uuid}';`;
  const made = attempt(ADMIN, `${row(INV, 'INV', 'chemical_sale', 50000)} ${row(MEMO, 'CM', 'credit_memo', -20000)}
    INSERT INTO public.prepay_credits (id, customer_id, season, original_amount_cents, balance_cents, source_type, created_by)
      VALUES ('${PREPAY}', '${CUST}', 2027, 10000, 10000, 'manual', '${ADMIN}');
    UPDATE public.customers SET prepay_balance_cents = 10000 WHERE id = '${CUST}';
    ${asUser(`r := public.record_opening_balance('${CUST}', 'owed', 30000, ${TODAY}, NULL, NULL, 'obo-seed');`)}
    v := (SELECT salesman_id::text FROM public.invoices WHERE id = (r ->> 'invoice_id')::uuid);`, { commit: true });
  assert.equal(made, `ok|${REP}`, 'the opening balance carries the own rep');
}

let installed = false;
function undoChange() {
  docker(['cp', REVERSE, `${NAME}:/tmp/obo-reverse.sql`]);
  // One transaction, so the ledger row never outlives the trigger.
  docker(['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/obo-reverse.sql',
    '-c', `DELETE FROM supabase_migrations.schema_migrations WHERE name = '${STEM}'`]);
  installed = false;
}

let code = 0;
try {
  // A kept container must be one the harness built: those have no network.
  if (REUSE) assert.equal(docker(['inspect', NAME, '--format', '{{.HostConfig.NetworkMode}}']).stdout.trim(), 'none', `${NAME} is not a proof container`);
  if (!REUSE) { buildContainer({ stopBefore: `${STEM}.sql` }); seedUsers(); }
  seedFixtures();
  check('before');
  const loose = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: readFileSync(FILE, 'utf8'), allowFailure: true });
  assert.match(loose.stderr, /apply this file as one transaction/);
  const first = applyAsOneMessage(FILE, { allowFailure: true });
  assert.equal(first.status, 0, `apply failed:\n${first.stderr}`);
  installed = true;
  const again = applyAsOneMessage(FILE, { allowFailure: true });
  assert.notEqual(again.status, 0); assert.match(again.stderr, /already applied/);
  console.log('PASS a second apply is refused');
  check('after');
  undoChange();
  check('undone');
  console.log('OPENING_BALANCE_OFFICE_ONLY_PROOF_PASS');
} catch (e) { console.error(e.message); code = 1; } finally {
  // A kept container goes back to the state before this file, so a rerun starts clean.
  if (!REUSE) removeContainer(); else if (installed) undoChange();
}
process.exit(code);
