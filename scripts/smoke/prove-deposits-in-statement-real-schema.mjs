#!/usr/bin/env node
/**
 * T2.4 | A customer statement does not subtract money held for an order (rule D14): a deposit is never netted from
 * what the customer owes and never pays other invoices. Each held order prints on its own line; only free prepayment
 * is netted.
 * Real PostgreSQL, every migration replayed (staging + T1.3's order deposits), synthetic data only (ZZ Test Farms
 * (fake)); deposits are made through T1.3's own functions. Never touches live.
 * Run: node scripts/smoke/prove-deposits-in-statement-real-schema.mjs   (needs Docker)
 * Also: only free prepayment pauses a past-due reminder (Mason, 25 Dec 2026). No email is sent.
 * Prints STATEMENT_DEPOSITS_PROOF_PASS on success. Without the candidate migration (the red run) it lists every
 * case that fails and exits 1.
 *
 * T1.3 is the fallback (hold, show, release by hand): nothing moves held money by itself, so the cases release by
 * hand (admin or Office) and apply prepay on the existing Prepay path where a case needs money applied.
 * Cases: a $1,000.00 invoice and a $4,800.00 deposit; a $5,000.00 check on a $4,800.00 order; two orders; the order's
 * own invoice posted (stays open, deposit held; released; applied); a cancelled order keeps its hold until released;
 * a deposit taken after the order's invoice is posted; past dates (taken day 8; held day 1 and released day 10, with
 * and without an earlier invoice); true past dates (today day 21: released and applied day 10, released day 10, a
 * release dated after and on the statement date), the America/Chicago day boundary, an open credit memo with a held
 * deposit, a staff release, a refund refused while held and allowed after a hand release; held more than the prepay on file (forced); roles; a customer with no
 * deposits gets the base payload plus the two new keys. Then: a wrong base body is refused, a second apply is
 * refused, the smoke chains pass, and the reverse script refuses a changed function and restores the base body
 * byte for byte.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

process.env.UNDO_PATHS_CONTAINER = `crx-stdep-${process.pid}-${Date.now().toString(36)}`;
const { reminderCoveredByCredit } = await import('../../src/lib/statementBalance.ts');
const { buildContainer, removeContainer, applyAsOneMessage, seedUsers, scalar, psql, docker, claims, USERS, NAME, ROOT } = await import('./undo-paths/harness.mjs');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
// Found by name, so a new stamp at merge needs no edit here. Absent on the red run.
const CANDIDATE = readdirSync(MIGRATIONS).find((n) => n.endsWith('_statement_order_deposits.sql'));
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'statement-order-deposits-reverse.sql');
const SMOKE_DIR = path.join(ROOT, 'scripts', 'smoke');
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
// The base body's own pin expression (20270502140000's preflight): body, settings, owner, arguments and grants.
const BASE = lf(path.join(MIGRATIONS, '20270502140000_statement_activity_rows.sql'));
const PIN_EXPR = /IF \((SELECT md5\(replace[\s\S]*?\(uuid,date,text\)'\))\)\s+IS DISTINCT FROM/.exec(BASE)[1];
const pin = () => scalar(`${PIN_EXPR};`);
const remindSrc = () => scalar("SELECT md5(prosrc) || COALESCE(proacl::text, '') FROM pg_proc WHERE oid = to_regprocedure('public.get_ar_reminder_candidates()');");
const prosrc = () => scalar("SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.get_detailed_statement_data(uuid,date,text)');");
const inOneTx = (file) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1'],
  { input: lf(file), allowFailure: true });
const chain = (name) => {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'], { input: lf(path.join(SMOKE_DIR, name)), allowFailure: true });
  return (/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '(no error raised)').trim();
};

const RUN = Date.now().toString(36);
const OFFICE = '7c7a0000-0000-4000-8000-0000000000b7';
const INACTIVE = '7c7a0000-0000-4000-8000-0000000000b8';
const { admin: ADMIN, rep: REP, driver: DRIVER } = USERS;
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
const PRODUCT = randomUUID();
let keyN = 0;
const key = (t) => `stdep-${RUN}-${t}-${(keyN += 1)}`;
const q = (s) => `'${String(s).replaceAll("'", "''")}'`;

function rpc(uid, call) {
  const r = psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT (${call})::text; COMMIT;`, { allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const row = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1);
  return { ok: r.status === 0, out, json: r.status === 0 && row ? JSON.parse(row) : null };
}
const must = (res, what) => { assert.ok(res.ok, `${what} failed:\n${res.out}`); return res.json; };
function refused(res, code, what) {
  assert.ok(!res.ok, `${what}: expected ${code}, but it ran`);
  assert.match(res.out, new RegExp(code), `${what}: expected ${code}\n${res.out}`);
}
/** The first error line of a refusal, '' when it ran. */
const errorOf = (res) => (res.ok ? '' : (/ERROR:\s+([^\n]*)/.exec(res.out)?.[1] ?? res.out).trim());

function seed() {
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${OFFICE}', 'stdep-office@example.invalid',
    '{"full_name":"[PROVER] office","role":"office"}'::jsonb) ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'office', is_active = true WHERE id = '${OFFICE}';
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${INACTIVE}', 'stdep-inactive@example.invalid',
    '{"full_name":"[PROVER] inactive admin","role":"admin"}'::jsonb) ON CONFLICT (id) DO NOTHING;
    SET session_replication_role = replica;
    UPDATE public.profiles SET role = 'admin', is_active = false WHERE id = '${INACTIVE}';
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  psql(`SET session_replication_role = replica;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PRODUCT}', '[STDEP ${RUN}] Herbicide', 'STDEP-${RUN}', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 24, 30, 30, 30, 1, true);
    UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${PRODUCT}', 'Main Warehouse', 'Gal', 100000, 50000, 0);
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
}

/** A customer the rep owns (a recipient in its commission split). */
function customer(tag) {
  const id = randomUUID();
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, default_commission_split) VALUES ('${id}', 'ZZ Test Farms (fake) ${tag}', true,
      '{"splits":[{"recipient_user_id":"${REP}","percent":100}]}'::jsonb);
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  return id;
}
const orderNumber = (tag) => `ORD-ZZ${RUN}-${tag}`;
/** A confirmed order of `gal` gallons at $30 (160 gal = $4,800.00); 40 gal at $25 is $1,000.00. */
function order(cust, tag, gal = 160, price = 30) {
  const id = randomUUID();
  psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.orders (id, order_number, customer_id, order_date, status, salesman_id)
      VALUES ('${id}', '${orderNumber(tag)}', '${cust}', CURRENT_DATE, 'confirmed', '${REP}');
    SELECT set_config('app.crx_below_cost_operation', 'create_direct_order', true);
    INSERT INTO public.order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
      total_units_needed, total_price, quantity_delivered, quantity_remaining)
      VALUES ('${id}', '${PRODUCT}', '[STDEP] Herbicide', 'Gal', ${price}, 24, ${gal}, ${gal * price}, 0, ${gal});
    SELECT set_config('app.crx_below_cost_operation', '', true);
    COMMIT;`);
  return id;
}
/** Deliver `gal` gallons of the order; returns the delivery's draft invoice id (not posted). */
function deliver(ord, cust, gal, tag) {
  const d = randomUUID();
  psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, status, scheduled_date, created_by)
      VALUES ('${d}', 'STDEP-${RUN}-${tag}', '${ord}', '${cust}', 'scheduled', CURRENT_DATE, '${ADMIN}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
      SELECT '${d}', oi.id, oi.product_id, ${gal}, 'Gal' FROM public.order_items oi WHERE oi.order_id = '${ord}';
    SELECT public.confirm_delivery('${d}', '${ADMIN}', '${key('confirm')}');
    SELECT public.complete_delivery('${d}', 'No proof — recorded by office', '${ADMIN}', NULL, NULL, NULL,
      '${key('complete')}', NULL, 'no_proof', 'Real-schema proof; T2.4');
    COMMIT;`);
  return scalar(`SELECT i.id FROM public.invoices i JOIN public.invoice_items ii ON ii.invoice_id = i.id
    JOIN public.delivery_items di ON di.order_item_id = ii.order_item_id AND di.delivery_id = '${d}'
    WHERE i.order_id = '${ord}' AND i.status = 'draft' LIMIT 1;`);
}
const post = (inv) => must(rpc(ADMIN, `public.post_invoice('${inv}', '${scalar(`SELECT public._invoice_post_version('${inv}');`)}', '${key('post')}')`), 'post');
const take = (ord, cents, ref) => must(rpc(OFFICE, `public.take_order_payment('${ord}', ${cents}, 'check', ${q(ref)}, ${TODAY}, NULL,
  '${OFFICE}', '${key('take')}', NULL, p_shown_customer_id => (SELECT o.customer_id FROM public.orders o WHERE o.id = '${ord}'))`), `take ${ref}`);
const pmPrepay = (cust, ref, cents) => must(rpc(ADMIN, `public.create_prepay_check_splits('${cust}', ${q(ref)}, '[{"label":"A","amount_cents":${cents}}]'::jsonb, '${ADMIN}', '${key('pm')}', ${cents})`), `prepay ${ref}`);
const cancel = (ord) => must(rpc(ADMIN, `public.cancel_order('${ord}', '${ADMIN}', '${key('cancel')}')`), 'cancel');
/** A posted invoice that belongs to no order, dated and posted `daysAgo` days ago ($1,000.00 by default). */
function otherInvoice(cust, tag, daysAgo = 0, cents = 100000) {
  const id = randomUUID();
  psql(`SET session_replication_role = replica;
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, posted_by, posted_at)
      VALUES ('${id}', 'STDEP-${RUN}-${tag}', '${cust}', 'misc_charge', 'posted', ${TODAY} - ${daysAgo}, ${TODAY} - ${daysAgo} + 30, ${cents}, '${ADMIN}', '${ADMIN}', now() - interval '${daysAgo} days');
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  return id;
}
/** The customer's prepay credits and order-deposit entries as if written `daysAgo` days ago (as T1.3's prover does). */
function backdate(cust, daysAgo) {
  psql(`SET session_replication_role = replica;
    UPDATE public.prepay_credits SET created_at = now() - interval '${daysAgo} days', updated_at = now() - interval '${daysAgo} days' WHERE customer_id = '${cust}';
    UPDATE public.order_deposit_entries SET entry_date = ${TODAY} - ${daysAgo}, created_at = now() - interval '${daysAgo} days' WHERE customer_id = '${cust}';
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
}
const statementCall = (cust, asOf = TODAY, mode = 'summary') => `public.get_detailed_statement_data('${cust}', ${asOf}, '${mode}')`;
const statement = (cust, asOf, mode, uid = ADMIN) => rpc(uid, statementCall(cust, asOf, mode));
const stmt = (cust, asOf, mode) => must(statement(cust, asOf, mode), 'statement');
const onFile = (cust) => Number(scalar(`SELECT COALESCE(sum(balance_cents), 0) FROM public.prepay_credits WHERE customer_id = '${cust}';`));

/** The figures a statement prints, and the invariants every statement keeps. */
function figures(s, what) {
  assert.ok(Array.isArray(s.held_for_orders), `${what}: held_for_orders is missing (got ${JSON.stringify(s.held_for_orders)})`);
  assert.equal(s.held_for_orders_cents, s.held_for_orders.reduce((n, r) => n + r.held_cents, 0), `${what}: held_for_orders_cents is not the sum of the rows`);
  assert.ok(s.held_for_orders.every((r) => r.held_cents > 0 && typeof r.order_number === 'string'), `${what}: a held row with nothing held`);
  assert.deepEqual(s.held_for_orders.map((r) => r.order_number), [...s.held_for_orders.map((r) => r.order_number)].sort(), `${what}: rows not in order-number order`);
  assert.ok(s.prepay_available_cents >= 0, `${what}: free prepayment below zero`);
  assert.equal(s.amount_due_cents, s.outstanding_balance_cents - s.open_credit_cents - s.prepay_available_cents, `${what}: due is not gross - credits - free prepayment`);
  for (const t of s.transactions) {
    assert.equal(t.total_amount_cents + t.activity.reduce((n, a) => n + a.amount_cents, 0), t.balance_cents, `${what}: ${t.invoice_number} activity does not add up`);
  }
  return { due: s.amount_due_cents, available: s.prepay_available_cents, held: s.held_for_orders.map((r) => [r.order_number, r.held_cents]), heldTotal: s.held_for_orders_cents, open: s.outstanding_balance_cents };
}

const failures = [];
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (e) { failures.push(`${name}: ${e.message.split('\n')[0]}`); console.log(`FAIL ${name}: ${e.message.split('\n').slice(0, 3).join(' | ')}`); }
}

let exitCode = 0;
try {
  buildContainer({ stopBefore: CANDIDATE });
  seed();
  assert.equal(scalar("SELECT to_regprocedure('public._order_deposits_held(uuid,date)') IS NOT NULL;"), 't', 'T1.3 order deposits are not in place');
  const basePin = pin();
  const baseSrc = prosrc();
  const baseRemind = remindSrc();
  // The replayed base is the body the candidate's preflight pins (20270502140000's composite md5).
  assert.equal(basePin, '3179fddd9cfce4a6f5490f30a9192ad8', 'the replayed base is not the reviewed 20270502140000 body');

  // Before the apply: a customer with no deposits (a $1,000.00 invoice, $500.00 prepay), and who may read it.
  const cn = customer('none'); otherInvoice(cn, 'none'); pmPrepay(cn, 'STDEP-N1', 50000);
  const baseNone = { summary: stmt(cn, TODAY, 'summary'), detailed: stmt(cn, TODAY, 'detailed') };
  const roles = { admin: ADMIN, office: OFFICE, rep: REP, driver: DRIVER, inactive: INACTIVE };
  const rolesBefore = Object.fromEntries(Object.entries(roles).map(([n, uid]) => [n, errorOf(statement(cn, TODAY, 'summary', uid))]));
  console.log(`[stdep] base pin ${basePin}; before the apply: ${JSON.stringify(rolesBefore)}`);

  if (CANDIDATE) {
    // A different base body (one setting changed) is refused; the function is left as it was.
    psql("ALTER FUNCTION public.get_detailed_statement_data(uuid, date, text) SET work_mem = '8MB';");
    const wrong = applyAsOneMessage(path.join(MIGRATIONS, CANDIDATE), { allowFailure: true });
    psql('ALTER FUNCTION public.get_detailed_statement_data(uuid, date, text) RESET work_mem;');
    assert.notEqual(wrong.status, 0, 'applied over a different base body');
    assert.match(wrong.stderr, /STATEMENT_DEPOSITS_PREFLIGHT: get_detailed_statement_data drifted/);
    assert.equal(pin(), basePin, 'the refused apply changed the function');
    // The same for the reminder list.
    psql("ALTER FUNCTION public.get_ar_reminder_candidates() SET work_mem = '8MB';");
    const wrongRemind = applyAsOneMessage(path.join(MIGRATIONS, CANDIDATE), { allowFailure: true });
    psql('ALTER FUNCTION public.get_ar_reminder_candidates() RESET work_mem;');
    assert.notEqual(wrongRemind.status, 0, 'applied over a different reminder list');
    assert.match(wrongRemind.stderr, /STATEMENT_DEPOSITS_PREFLIGHT: get_ar_reminder_candidates drifted/);
    assert.deepEqual([pin(), remindSrc()], [basePin, baseRemind], 'the refused apply changed a function');
    const first = applyAsOneMessage(path.join(MIGRATIONS, CANDIDATE), { allowFailure: true });
    assert.equal(first.status, 0, `apply failed:\n${first.stderr}`);
    const again = applyAsOneMessage(path.join(MIGRATIONS, CANDIDATE), { allowFailure: true });
    assert.notEqual(again.status, 0, 'a second apply ran');
    assert.match(again.stderr, /STATEMENT_DEPOSITS_PREFLIGHT: get_detailed_statement_data drifted/);
    console.log(`PASS a wrong base body is refused; applied (pin ${basePin} -> ${pin()}, md5(prosrc) ${prosrc()}); a second apply is refused`);
  } else {
    console.log('[stdep] RED run: no *_statement_order_deposits.sql migration; the cases below run on the base body');
  }

  await check('1. $1,000.00 invoice + $4,800.00 deposit held: due $1,000.00, available $0.00, one held row $4,800.00', () => {
    const c = customer('c1'); otherInvoice(c, 'c1'); take(order(c, 'c1'), 480000, 'STDEP-1001');
    assert.equal(onFile(c), 480000);
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c1'), { due: 100000, available: 0, held: [[orderNumber('c1'), 480000]], heldTotal: 480000, open: 100000 });
    assert.deepEqual(figures(stmt(c, TODAY, 'detailed'), 'c1 detailed').held, [[orderNumber('c1'), 480000]]);
  });

  // The outside review's exact case: the only prepayment is a $1,000.00 check held for a $1,000.00 order, and the
  // $1,000.00 open invoice belongs to no order (otherInvoice). Netting the deposit would print $0.00 due.
  await check('1b. only prepayment a $1,000.00 check held for a $1,000.00 order + $1,000.00 invoice on no order: due $1,000.00, available $0.00', () => {
    const c = customer('c1b'); otherInvoice(c, 'c1b'); take(order(c, 'c1b', 40, 25), 100000, 'STDEP-1101');
    assert.equal(onFile(c), 100000);
    const want = { due: 100000, available: 0, held: [[orderNumber('c1b'), 100000]], heldTotal: 100000, open: 100000 };
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c1b'), want);
    assert.deepEqual(figures(stmt(c, TODAY, 'detailed'), 'c1b detailed'), want);
  });

  await check('2. $5,000.00 check on a $4,800.00 order: available $200.00, due $800.00, held $4,800.00', () => {
    const c = customer('c2'); otherInvoice(c, 'c2'); take(order(c, 'c2'), 500000, 'STDEP-2001');
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c2'), { due: 80000, available: 20000, held: [[orderNumber('c2'), 480000]], heldTotal: 480000, open: 100000 });
  });

  await check('3. two orders with deposits: two rows in order-number order, the sum right', () => {
    const c = customer('c3'); otherInvoice(c, 'c3');
    take(order(c, 'c3b', 40, 25), 100000, 'STDEP-3002'); take(order(c, 'c3a'), 480000, 'STDEP-3001');
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c3'), { due: 100000, available: 0, held: [[orderNumber('c3a'), 480000], [orderNumber('c3b'), 100000]], heldTotal: 580000, open: 100000 });
  });

  // T1.3 (fallback): nothing moves held money by itself. Posting the order's invoice, cancelling or finishing the
  // order leaves the hold; a person releases it (admin or Office) and may then apply prepay on the Prepay path.
  const release = (ord, credit, cents, uid = ADMIN) => must(rpc(uid, `public.release_order_deposit('${ord}', '${credit}', ${cents}, 'ZZ proof release', '${uid}', '${key('release')}')`), 'release');
  const applyPrepay = (credit, inv, cents) => must(rpc(ADMIN, `public.apply_prepay_to_invoice('${credit}', '${inv}', ${cents}, '${ADMIN}', '${key('apply')}')`), 'apply prepay');

  await check('4. the order\'s own invoice posted: it stays open and the deposit stays held (nothing netted); released by hand it is free; applied, it pays the invoice once', () => {
    // $3,000.00 deposit, 120 gal ($3,600.00) delivered and posted.
    const c = customer('c4'); const o = order(c, 'c4'); const t = take(o, 300000, 'STDEP-4001');
    const inv = deliver(o, c, 120, 'c4'); post(inv);
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c4 posted'), { due: 360000, available: 0, held: [[orderNumber('c4'), 300000]], heldTotal: 300000, open: 360000 });
    release(o, t.receipt_credit_id, 300000, OFFICE);
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c4 released'), { due: 60000, available: 300000, held: [], heldTotal: 0, open: 360000 });
    applyPrepay(t.receipt_credit_id, inv, 300000);
    const s = stmt(c, TODAY, 'summary');
    assert.deepEqual(figures(s, 'c4 applied'), { due: 60000, available: 0, held: [], heldTotal: 0, open: 60000 });
    const row = s.transactions.find((x) => x.balance_cents === 60000);
    assert.deepEqual(row.activity.map((a) => [a.kind, a.amount_cents]), [['prepay', -300000]], 'the prepayment applied appears once');
  });

  await check('5. order cancelled: the hold stays until released by hand; then the $4,800.00 is free prepayment and is netted', () => {
    const c = customer('c5'); otherInvoice(c, 'c5'); const o = order(c, 'c5'); const t = take(o, 480000, 'STDEP-5001'); cancel(o);
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c5 cancelled'), { due: 100000, available: 0, held: [[orderNumber('c5'), 480000]], heldTotal: 480000, open: 100000 });
    release(o, t.receipt_credit_id, 480000);
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c5 released'), { due: -380000, available: 480000, held: [], heldTotal: 0, open: 100000 });
  });

  await check('6. a deposit taken after the order\'s invoice is posted: the invoice stays open, the deposit is held, nothing netted', () => {
    const c = customer('c6'); const o = order(c, 'c6', 40, 25); post(deliver(o, c, 24, 'c6'));
    take(o, 100000, 'STDEP-6001');
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c6'), { due: 60000, available: 0, held: [[orderNumber('c6'), 100000]], heldTotal: 100000, open: 60000 });
  });

  // Past dates. Day 10 is today; day 1 is 9 days ago, day 5 is 5 days ago, day 8 is 2 days ago.
  const HIST = 'HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE';
  await check('7c. taken day 8: as of day 5 refused (no earlier invoice: the base past-date prepay rule; with one: the later-prepay guard)', () => {
    const c = customer('c7c'); take(order(c, 'c7c'), 480000, 'STDEP-7201'); backdate(c, 2);
    refused(statement(c, `${TODAY} - 5`, 'summary'), `${HIST}: prepayment on file cannot be shown for a past statement date`, 'c7c as of day 5');
    const cb = customer('c7cb'); otherInvoice(cb, 'c7cb', 8); take(order(cb, 'c7cb'), 480000, 'STDEP-7202'); backdate(cb, 2);
    refused(statement(cb, `${TODAY} - 5`, 'summary'), `${HIST}: later payment, prepay, or write-off activity`, 'c7cb as of day 5');
    assert.deepEqual(figures(stmt(cb, TODAY, 'summary'), 'c7cb today').held, [[orderNumber('c7cb'), 480000]]);
  });
  await check('7d. held day 1, order cancelled and released by hand day 10, a $1,000.00 invoice posted day 2: as of day 5 right (held then); as of day 10 netted', () => {
    const c = customer('c7d'); otherInvoice(c, 'c7d', 8); const o = order(c, 'c7d'); const t = take(o, 480000, 'STDEP-7301'); backdate(c, 9);
    cancel(o); release(o, t.receipt_credit_id, 480000);
    assert.deepEqual(figures(stmt(c, `${TODAY} - 5`, 'summary'), 'c7d day 5'), { due: 100000, available: 0, held: [[orderNumber('c7d'), 480000]], heldTotal: 480000, open: 100000 });
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c7d day 10'), { due: -380000, available: 480000, held: [], heldTotal: 0, open: 100000 });
  });
  await check('7e. held day 1, order cancelled and released by hand day 10, no earlier invoice: as of day 5 refused (the base past-date prepay rule); today netted', () => {
    const c = customer('c7e'); const o = order(c, 'c7e'); const t = take(o, 480000, 'STDEP-7401'); backdate(c, 9);
    cancel(o); release(o, t.receipt_credit_id, 480000);
    refused(statement(c, `${TODAY} - 5`, 'summary'), `${HIST}: prepayment on file cannot be shown for a past statement date`, 'c7e as of day 5');
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c7e today'), { due: -480000, available: 480000, held: [], heldTotal: 0, open: 0 });
  });

  // TRUE past dates: today is day 21, so day 5, day 10 and day 12 are all in the past. The app stamps Chicago today
  // on every write, so the fixtures re-date rows as the table owner (triggers off), the way T1.3's prover does.
  const dayDate = (n) => `(${TODAY} - ${21 - n})`;
  const dayAt = (n, hhmm = '12:00') => `((${dayDate(n)} + time '${hhmm}') AT TIME ZONE 'America/Chicago')`;
  const asOwner = (sql) => psql(`SET session_replication_role = replica; ${sql} SET session_replication_role = origin;`, { user: 'supabase_admin' });
  /** The customer's credits created and its holds dated day `holdDay`, its releases dated day `relDay`; the credits
   *  last changed at `at` (a timestamptz expression) or on day `creditDay`; invoice `inv`, its posting and its prepay
   *  applications dated `at` on Chicago day `invDay`. */
  function redate(cust, { holdDay, relDay, creditDay, inv, invDay, at }) {
    asOwner(`UPDATE public.prepay_credits SET created_at = ${dayAt(holdDay)}, updated_at = ${at ?? dayAt(creditDay)} WHERE customer_id = '${cust}';
      UPDATE public.order_deposit_entries SET entry_date = ${dayDate(holdDay)}, created_at = ${dayAt(holdDay)} WHERE customer_id = '${cust}' AND kind = 'hold';
      ${relDay ? `UPDATE public.order_deposit_entries SET entry_date = ${dayDate(relDay)}, created_at = ${at ?? dayAt(relDay)} WHERE customer_id = '${cust}' AND kind = 'release';` : ''}
      ${inv ? `UPDATE public.invoices SET invoice_date = ${dayDate(invDay)}, due_date = ${dayDate(invDay)} + 30, posted_at = ${at} WHERE id = '${inv}';
      UPDATE public.financial_audit_log SET created_at = ${at} WHERE entity_type = 'invoice' AND entity_id = '${inv}';
      UPDATE public.prepay_applications SET applied_at = ${at} WHERE invoice_id = '${inv}';` : ''}`);
  }
  const heldAt = (cust, asOf) => Number(scalar(`SELECT COALESCE(sum(held_cents), 0) FROM public._order_deposits_held('${cust}', ${asOf});`));
  /** Hold day 1; on day `day` the order's `gal` gallons are posted, that much is released by hand and applied to it. */
  function releaseAndApply(c, tag, gal, ref) {
    const o = order(c, tag); const t = take(o, 480000, ref);
    const inv = deliver(o, c, gal, tag); post(inv);
    release(o, t.receipt_credit_id, gal * 3000); applyPrepay(t.receipt_credit_id, inv, gal * 3000);
    return inv;
  }

  await check('12a. true past date: held day 1, released by hand and applied in full day 10, no earlier invoice, today day 21: day 5 refused (held then > prepay on file today); day 12 and today right', () => {
    const c = customer('c12a'); const inv = releaseAndApply(c, 'c12a', 160, 'STDEP-12001');
    redate(c, { holdDay: 1, relDay: 10, inv, invDay: 10, at: dayAt(10) });
    assert.deepEqual([heldAt(c, dayDate(5)), heldAt(c, dayDate(12)), onFile(c)], [480000, 0, 0]);
    refused(statement(c, dayDate(5), 'summary'), `${HIST}: prepayment held for orders at this date`, 'c12a as of day 5');
    assert.deepEqual(figures(stmt(c, dayDate(12), 'summary'), 'c12a day 12'), { due: 0, available: 0, held: [], heldTotal: 0, open: 0 });
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c12a today'), { due: 0, available: 0, held: [], heldTotal: 0, open: 0 });
  });
  await check('12b. true past date: held day 1, $1,920.00 released by hand and applied day 10, a $1,000.00 invoice posted day 2: day 5 refused (later-prepay guard); day 12 due $1,000.00, $2,880.00 held, nothing netted', () => {
    const c = customer('c12b'); otherInvoice(c, 'c12b', 19); const inv = releaseAndApply(c, 'c12b', 64, 'STDEP-12101');
    redate(c, { holdDay: 1, relDay: 10, inv, invDay: 10, at: dayAt(10) });
    assert.deepEqual([heldAt(c, dayDate(5)), heldAt(c, dayDate(12)), onFile(c)], [480000, 288000, 288000]);
    refused(statement(c, dayDate(5), 'summary'), `${HIST}: later payment, prepay, or write-off activity`, 'c12b as of day 5');
    assert.deepEqual(figures(stmt(c, dayDate(12), 'summary'), 'c12b day 12'), { due: 100000, available: 0, held: [[orderNumber('c12b'), 288000]], heldTotal: 288000, open: 100000 });
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c12b today'), { due: 100000, available: 0, held: [[orderNumber('c12b'), 288000]], heldTotal: 288000, open: 100000 });
  });

  await check('13. Chicago day: a release and apply at 23:30 Chicago on day 10 (day 11 in UTC) count as of day 10; at 00:30 Chicago on day 11 they do not', () => {
    // a: late evening. The ledger, the later-prepay guard and the statement all count it on day 10.
    const c = customer('c13a'); otherInvoice(c, 'c13a', 19); const inv = releaseAndApply(c, 'c13a', 64, 'STDEP-13001');
    const late = dayAt(10, '23:30');
    redate(c, { holdDay: 1, relDay: 10, inv, invDay: 10, at: late });
    assert.equal(scalar(`SELECT ((${late}) AT TIME ZONE 'UTC')::date = ${dayDate(11)};`), 't', 'the late-evening stamp is the next day in UTC');
    assert.equal(heldAt(c, dayDate(10)), 288000);
    assert.deepEqual(figures(stmt(c, dayDate(10), 'summary'), 'c13a day 10'), { due: 100000, available: 0, held: [[orderNumber('c13a'), 288000]], heldTotal: 288000, open: 100000 });
    // b: just after Chicago midnight. Not counted on day 10 (still all held then); the statement for day 10 is refused.
    const cb = customer('c13b'); otherInvoice(cb, 'c13b', 19); const invb = releaseAndApply(cb, 'c13b', 64, 'STDEP-13101');
    redate(cb, { holdDay: 1, relDay: 11, inv: invb, invDay: 11, at: dayAt(11, '00:30') });
    assert.deepEqual([heldAt(cb, dayDate(10)), heldAt(cb, dayDate(11))], [480000, 288000]);
    refused(statement(cb, dayDate(10), 'summary'), `${HIST}: later payment, prepay, or write-off activity`, 'c13b as of day 10');
    assert.deepEqual(figures(stmt(cb, dayDate(11), 'summary'), 'c13b day 11'), { due: 100000, available: 0, held: [[orderNumber('c13b'), 288000]], heldTotal: 288000, open: 100000 });
  });

  await check('14. true past date after a staff release: held day 1, released day 10, a $1,000.00 invoice posted day 1: day 5 held $4,800.00 (due $1,000.00); day 12 and today free (due -$3,800.00)', () => {
    const c = customer('c14'); otherInvoice(c, 'c14', 20); const o = order(c, 'c14');
    const t = take(o, 480000, 'STDEP-14001'); release(o, t.receipt_credit_id, 480000);
    redate(c, { holdDay: 1, relDay: 10, creditDay: 1 });
    assert.deepEqual([heldAt(c, dayDate(5)), heldAt(c, dayDate(12)), onFile(c)], [480000, 0, 480000]);
    assert.deepEqual(figures(stmt(c, dayDate(5), 'summary'), 'c14 day 5'), { due: 100000, available: 0, held: [[orderNumber('c14'), 480000]], heldTotal: 480000, open: 100000 });
    assert.deepEqual(figures(stmt(c, dayDate(12), 'summary'), 'c14 day 12'), { due: -380000, available: 480000, held: [], heldTotal: 0, open: 100000 });
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c14 today'), { due: -380000, available: 480000, held: [], heldTotal: 0, open: 100000 });
  });

  await check('17. a hand release dated after the statement date still shows as held on that date; one dated on the date does not (released day 5: as of day 4 held, as of day 5 free)', () => {
    const c = customer('c17'); otherInvoice(c, 'c17', 20); const o = order(c, 'c17');
    const t = take(o, 480000, 'STDEP-17001'); release(o, t.receipt_credit_id, 480000, OFFICE);
    redate(c, { holdDay: 1, relDay: 5, creditDay: 1 });
    assert.deepEqual(figures(stmt(c, dayDate(4), 'summary'), 'c17 day 4'), { due: 100000, available: 0, held: [[orderNumber('c17'), 480000]], heldTotal: 480000, open: 100000 });
    assert.deepEqual(figures(stmt(c, dayDate(5), 'summary'), 'c17 day 5'), { due: -380000, available: 480000, held: [], heldTotal: 0, open: 100000 });
  });

  await check('15. an open $25.00 credit memo and a $4,800.00 deposit held from a $5,000.00 check: due = $1,000.00 - $25.00 - $200.00 free = $775.00', () => {
    const c = customer('c15'); otherInvoice(c, 'c15');
    asOwner(`INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, posted_at, total_amount_cents, credit_applied_cents, created_by)
      VALUES ('STDEP-${RUN}-c15-CM', '${c}', 'credit_memo', 'posted', ${TODAY}, now(), -2500, 0, '${ADMIN}');`);
    take(order(c, 'c15'), 500000, 'STDEP-15001');
    const s = stmt(c, TODAY, 'summary');
    assert.equal(s.open_credit_cents, 2500);
    assert.deepEqual(figures(s, 'c15'), { due: 77500, available: 20000, held: [[orderNumber('c15'), 480000]], heldTotal: 480000, open: 100000 });
  });

  await check('16. a staff release drops the held line; a refund from a held credit is refused (ORDER_DEPOSIT_HELD) and the hold still prints; after a hand release the refund goes through and the free prepayment is right', () => {
    const c = customer('c16'); otherInvoice(c, 'c16'); const o = order(c, 'c16'); const t = take(o, 480000, 'STDEP-16001');
    release(o, t.receipt_credit_id, 480000);
    assert.deepEqual(figures(stmt(c, TODAY, 'summary'), 'c16 staff release'), { due: -380000, available: 480000, held: [], heldTotal: 0, open: 100000 });
    const cr = customer('c16r'); otherInvoice(cr, 'c16r'); const or = order(cr, 'c16r'); const tr = take(or, 480000, 'STDEP-16101');
    const refund = (cents, ref) => rpc(ADMIN, `public.record_outside_refund('${cr}', ${cents}, ${TODAY}, ${q(ref)}, 'ZZ proof refund',
      '${tr.receipt_credit_id}', '${ADMIN}', '${key('refund')}', false)`);
    refused(refund(100000, 'STDEP-R1'), 'ORDER_DEPOSIT_HELD', 'refund from a held credit');
    assert.deepEqual([onFile(cr), heldAt(cr, 'NULL')], [480000, 480000], 'the refused refund changed nothing');
    assert.deepEqual(figures(stmt(cr, TODAY, 'summary'), 'c16 refund refused'), { due: 100000, available: 0, held: [[orderNumber('c16r'), 480000]], heldTotal: 480000, open: 100000 });
    release(or, tr.receipt_credit_id, 480000);
    must(refund(100000, 'STDEP-R2'), 'refund $1,000 after the release');
    assert.deepEqual(figures(stmt(cr, TODAY, 'summary'), 'c16 refund after release'), { due: -280000, available: 380000, held: [], heldTotal: 0, open: 100000 });
  });
  await check('18. past-due reminders: free prepay that covers pauses; prepay held for an order does not; a mix goes by its free part', () => {
    const past = (tag, onFileCents, heldCents) => {
      const c = customer(tag); otherInvoice(c, tag, 90);
      psql(`UPDATE public.customers SET email = 'zz-${tag}@example.invalid' WHERE id = '${c}';`);
      if (heldCents) take(order(c, tag), heldCents, `STDEP-18-${tag}`);
      if (onFileCents > heldCents) pmPrepay(c, `STDEP-18-${tag}-free`, onFileCents - heldCents);
      assert.equal(onFile(c), onFileCents, `${tag}: prepay on file`);
      return c;
    };
    const ids = { free: past('c18f', 100000, 0), held: past('c18h', 100000, 100000), mixCovers: past('c18m', 150000, 50000), mixShort: past('c18s', 149999, 50000), none: past('c18n', 0, 0) };
    const r = psql(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated; SELECT 'ROWS=' || public.get_ar_reminder_candidates()::text; COMMIT;`, { allowFailure: true });
    assert.equal(r.status, 0, r.stderr);
    const rows = JSON.parse(/ROWS=(.*)/.exec(r.stdout)[1]);
    // The Aging page's own rule decides, on the row the database sent.
    const seen = Object.fromEntries(Object.entries(ids).map(([k, c]) => {
      const row = rows.find((x) => x.customer_id === c);
      return [k, [row.prepay_balance_cents, reminderCoveredByCredit(row.invoices.reduce((n, i) => n + i.balance_cents, 0), row.open_credit_cents, row.prepay_balance_cents) ? 'paused' : 'sent']];
    }));
    assert.deepEqual(seen, { free: [100000, 'paused'], held: [0, 'sent'], mixCovers: [100000, 'paused'], mixShort: [99999, 'sent'], none: [0, 'sent'] });
    for (const uid of [OFFICE, REP, DRIVER, INACTIVE]) refused(rpc(uid, 'public.get_ar_reminder_candidates()'), 'permission denied', 'reminder list');
  });
  await check('8. held more than the prepay on file (forced as table owner): today refuses PREPAY_HELD_FOR_ORDERS_DRIFT', () => {
    const c = customer('c8'); otherInvoice(c, 'c8'); take(order(c, 'c8'), 480000, 'STDEP-8001');
    psql(`SET session_replication_role = replica;
      UPDATE public.prepay_credits SET balance_cents = 100000 WHERE customer_id = '${c}';
      UPDATE public.customers SET prepay_balance_cents = 100000 WHERE id = '${c}';
      SET session_replication_role = origin;`, { user: 'supabase_admin' });
    refused(statement(c, TODAY, 'summary'), 'PREPAY_HELD_FOR_ORDERS_DRIFT', 'held above prepay');
  });

  await check('9. roles unchanged: admin and Office read; sales rep, driver and an inactive admin refused as before', () => {
    const after = Object.fromEntries(Object.entries(roles).map(([n, uid]) => [n, errorOf(statement(cn, TODAY, 'summary', uid))]));
    assert.deepEqual(after, rolesBefore);
    assert.deepEqual([after.admin, after.office], ['', '']);
    assert.ok(after.rep && after.driver && after.inactive, 'rep, driver and inactive admin are refused');
  });

  await check('10. a customer with no deposits: exactly the base payload plus held_for_orders [] and held_for_orders_cents 0', () => {
    for (const mode of ['summary', 'detailed']) {
      assert.deepEqual(stmt(cn, TODAY, mode), { ...baseNone[mode], held_for_orders: [], held_for_orders_cents: 0 }, mode);
    }
  });

  await check('11. smoke chains pass: smoke-statement-order-deposits, balance disclosure, activity rows, opening balance', () => {
    for (const name of ['smoke-statement-order-deposits.sql', 'smoke-detailed-statement-balance-disclosure.sql', 'smoke-statement-activity.sql', 'smoke-statement-opening-balance.sql']) {
      const got = chain(name);
      assert.match(got, /^SMOKE_PASS_ROLLBACK\b/, `${name}: ${got}`);
    }
  });

  if (failures.length) throw new Error(`RED: ${failures.length} case(s) failed:\n  ${failures.join('\n  ')}`);

  // The reverse script refuses a function changed after the apply (one setting), and leaves it as it was.
  psql("ALTER FUNCTION public.get_detailed_statement_data(uuid, date, text) SET work_mem = '8MB';");
  const changed = inOneTx(REVERSE);
  psql('ALTER FUNCTION public.get_detailed_statement_data(uuid, date, text) RESET work_mem;');
  assert.notEqual(changed.status, 0, 'the reverse ran over a changed function');
  assert.match(changed.stderr, /STATEMENT_DEPOSITS_REVERSE: not applied, already rolled back, or changed since/);
  const appliedRemind = remindSrc();
  psql("ALTER FUNCTION public.get_ar_reminder_candidates() SET work_mem = '8MB';");
  const changedRemind = inOneTx(REVERSE);
  psql('ALTER FUNCTION public.get_ar_reminder_candidates() RESET work_mem;');
  assert.notEqual(changedRemind.status, 0, 'the reverse ran over a changed reminder list');
  assert.match(changedRemind.stderr, /STATEMENT_DEPOSITS_REVERSE: get_ar_reminder_candidates changed since/);
  assert.equal(remindSrc(), appliedRemind, 'the refused reverse changed the reminder list');
  assert.equal(scalar(`SELECT prosrc LIKE '%''held_for_orders''%' FROM pg_proc WHERE oid = to_regprocedure('public.get_detailed_statement_data(uuid,date,text)');`), 't');
  console.log('PASS the reverse script refuses a function changed after the apply');
  // The reverse script restores the base body byte for byte; run again it refuses.
  const undo = inOneTx(REVERSE);
  assert.equal(undo.status, 0, `reverse script:\n${undo.stderr}`);
  assert.deepEqual([pin(), prosrc(), remindSrc()], [basePin, baseSrc, baseRemind], 'the reverse script did not restore the base bodies');
  for (const mode of ['summary', 'detailed']) assert.deepEqual(stmt(cn, TODAY, mode), baseNone[mode], `base payload after the reverse (${mode})`);
  const undoAgain = inOneTx(REVERSE);
  assert.notEqual(undoAgain.status, 0); assert.match(undoAgain.stderr, /STATEMENT_DEPOSITS_REVERSE: not applied/);
  console.log('PASS the reverse script restores both base bodies byte for byte (pin and md5(prosrc)); run again it refuses');

  console.log('STATEMENT_DEPOSITS_PROOF_PASS');
} catch (e) {
  console.error(e.message); exitCode = 1;
} finally {
  removeContainer();
}
process.exit(exitCode);
