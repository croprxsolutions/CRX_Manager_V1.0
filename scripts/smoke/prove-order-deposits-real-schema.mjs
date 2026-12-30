#!/usr/bin/env node
/**
 * T1.3 | A check taken against an order before delivery: it is held for that order and nothing else can spend it.
 * This version holds, shows and releases by hand: nothing moves held money by itself. It reaches an invoice when a
 * person releases it and then applies prepay on the existing Prepay path.
 * Real PostgreSQL, every migration replayed, synthetic data only (ZZ Test Farms (fake)); never touches live.
 * Run: node scripts/smoke/prove-order-deposits-real-schema.mjs   (needs Docker)
 * Prints ORDER_DEPOSITS_PROOF_PASS on success.
 *
 * The numbered cases keep the numbers they had while the feature was built; the ones that proved automatic
 * settlement are gone. F1-F7 are the fallback's own: a posting moves nothing; held money is applied only after a
 * release; Office releases and a rep does not; a past day's held figure survives a later void of an invoice and of
 * a payment; a void of an invoice that prepay had paid by hand leaves held at what was moved; a returned check
 * still takes its hold with it; a closed and a cancelled order keep their hold until it is released. F8: an order
 * with any deposit entry keeps its customer, so its hold can always be released and its history is read only by
 * people who may read that customer. F9: a closed order takes no payment, also while its invoice still owes.
 * The races are stepped by what each session is waiting for, not by the clock.
 * Each case uses its own customer and order, so cases do not share money. The closed-month case runs last.
 * The migration is applied the way the live apply sends it (one message), after every earlier migration. Before the
 * cases: the apply changes nothing that already existed, and the reverse script takes all of it away again. After
 * them: the smoke chain passes, a second apply stops at its preflight, and the reverse script refuses.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER = `crx-odep-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, replay, applyAsOneMessage, seedUsers, scalar, psql, docker, claims, USERS, NAME, ROOT } = await import('./undo-paths/harness.mjs');
// Found by name, so a new stamp at merge needs no edit here. Absent on the red run.
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = readdirSync(MIGRATIONS).find((n) => n.endsWith('_order_deposits.sql'));
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'order-deposits-reverse.sql');
const SMOKE = path.join(ROOT, 'scripts', 'smoke', 'smoke-order-deposits.sql');
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const inOneTx = (file) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1'],
  { input: lf(file), allowFailure: true });
/** Every function (body, settings, grants), trigger, table, index, view and policy in public; `mine` counts this change's own. */
const schemaPrint = (mine) => scalar(`SELECT md5(string_agg(s.x, '|' ORDER BY s.x)) FROM (
  SELECT 'f' || p.oid::regprocedure::text || md5(p.prosrc) || COALESCE(p.proconfig::text, '') || COALESCE(p.proacl::text, '') || p.prosecdef::text AS x, p.proname::text AS n
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  UNION ALL SELECT 't' || t.tgrelid::regclass::text || pg_get_triggerdef(t.oid) || t.tgenabled::text, t.tgname::text
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
  UNION ALL SELECT 'r' || c.relname || c.relkind::text || COALESCE(c.relacl::text, '') || c.relrowsecurity::text, c.relname::text
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'i')
  UNION ALL SELECT 'p' || tablename || policyname || COALESCE(qual, '') || COALESCE(with_check, '') || roles::text || cmd, tablename::text
    FROM pg_policies WHERE schemaname = 'public') s
  WHERE ${mine ? 'true' : "s.n !~ 'order_deposit' AND s.n NOT IN ('take_order_payment', 'move_prepay_to_order')"};`);

const RUN = Date.now().toString(36);
const OFFICE = '7c7a0000-0000-4000-8000-0000000000a7';
const INACTIVE = '7c7a0000-0000-4000-8000-0000000000a8';
const REP2 = '7c7a0000-0000-4000-8000-0000000000a9';
const OFFICE2 = '7c7a0000-0000-4000-8000-0000000000aa';
const { admin: ADMIN, rep: REP, driver: DRIVER } = USERS;
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
const PRODUCT = randomUUID();
let keyN = 0;
const key = (t) => `odep-${RUN}-${t}-${(keyN += 1)}`;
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

/** A second session that stays open: each statement runs as it is sent; `done` resolves when the session ends. */
function session() {
  const p = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  return { send: (sql) => p.stdin.write(`${sql}\n`), end: (sql) => p.stdin.end(`${sql}\n`),
    done: new Promise((resolve) => p.on('close', (code) => resolve({ ok: code === 0, out }))) };
}
/** One call as a user, in its own session and transaction, not waited for. */
const rpcSession = (uid, call) => { const s = session(); s.end(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT (${call})::text; COMMIT;`); return s; };
/** A call left open: it has run, and its transaction is not committed until `end('COMMIT;')`. */
const openSession = (uid, call) => { const s = session(); s.send(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated;\nSELECT (${call})::text;`); return s; };
const sessions = (where) => scalar(`SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND ${where};`) !== '0';
const hasRun = (fn) => () => sessions(`state = 'idle in transaction' AND query LIKE '%public.${fn}(%'`);
const isWaiting = (fn) => () => sessions(`wait_event_type = 'Lock' AND query LIKE '%public.${fn}(%'`);
/** `fn` is waiting for a row of `table` that the session running `blocker` holds: blocked by that session's pid,
 *  and queued on a tuple of that table (not merely waiting on some lock). */
const waitsOn = (fn, blocker, table) => () => scalar(`SELECT count(*) FROM pg_stat_activity w
  WHERE w.pid <> pg_backend_pid() AND w.wait_event_type = 'Lock' AND w.query LIKE '%public.${fn}(%'
    AND pg_blocking_pids(w.pid) && ARRAY(SELECT b.pid FROM pg_stat_activity b WHERE b.pid <> pg_backend_pid() AND b.query LIKE '%${blocker}%')
    AND EXISTS (SELECT 1 FROM pg_locks l WHERE l.pid = w.pid AND l.locktype = 'tuple' AND l.relation = '${table}'::regclass);`) !== '0';
async function until(what, test) {
  for (let n = 0; n < 300; n += 1) {
    if (test()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

function seed() {
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${OFFICE}', 'odep-office@example.invalid',
    '{"full_name":"[PROVER] office","role":"office"}'::jsonb) ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'office', is_active = true WHERE id = '${OFFICE}';
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${OFFICE2}', 'odep-office2@example.invalid',
    '{"full_name":"[PROVER] office two","role":"office"}'::jsonb) ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'office', is_active = true WHERE id = '${OFFICE2}';
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${INACTIVE}', 'odep-inactive@example.invalid',
    '{"full_name":"[PROVER] inactive admin","role":"admin"}'::jsonb) ON CONFLICT (id) DO NOTHING;
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${REP2}', 'odep-rep2@example.invalid',
    '{"full_name":"[PROVER] rep two","role":"sales_rep"}'::jsonb) ON CONFLICT (id) DO NOTHING;
    SET session_replication_role = replica;
    UPDATE public.profiles SET role = 'sales_rep', is_active = true WHERE id = '${REP2}';
    UPDATE public.profiles SET role = 'admin', is_active = false WHERE id = '${INACTIVE}';
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  psql(`SET session_replication_role = replica;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PRODUCT}', '[ODEP ${RUN}] Herbicide', 'ODEP-${RUN}', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 24, 30, 30, 30, 1, true);
    UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${PRODUCT}', 'Main Warehouse', 'Gal', 100000, 50000, 0);
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
}

/** A customer the rep owns (a recipient in its commission split), unless another `owner` is named. */
function customer(tag, owner = REP) {
  const id = randomUUID();
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, default_commission_split) VALUES ('${id}', 'ZZ Test Farms (fake) ${tag}', true,
      '{"splits":[{"recipient_user_id":"${owner}","percent":100}]}'::jsonb);
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  return id;
}

/** A confirmed order of `gal` gallons at $30 (160 gal = $4,800.00); 40 gal at $25 is $1,000.00. */
function order(cust, tag, gal = 160, price = 30) {
  const id = randomUUID();
  psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.orders (id, order_number, customer_id, order_date, status, salesman_id)
      VALUES ('${id}', 'ODEP-${RUN}-${tag}', '${cust}', CURRENT_DATE, 'confirmed', '${REP}');
    SELECT set_config('app.crx_below_cost_operation', 'create_direct_order', true);
    INSERT INTO public.order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
      total_units_needed, total_price, quantity_delivered, quantity_remaining)
      VALUES ('${id}', '${PRODUCT}', '[ODEP] Herbicide', 'Gal', ${price}, 24, ${gal}, ${gal * price}, 0, ${gal});
    SELECT set_config('app.crx_below_cost_operation', '', true);
    COMMIT;`);
  return id;
}

/** Deliver `gal` gallons of the order; returns the delivery's draft invoice id (not posted). */
function deliver(ord, cust, gal, tag) {
  const d = randomUUID();
  psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, status, scheduled_date, created_by)
      VALUES ('${d}', 'ODEP-${RUN}-${tag}', '${ord}', '${cust}', 'scheduled', CURRENT_DATE, '${ADMIN}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
      SELECT '${d}', oi.id, oi.product_id, ${gal}, 'Gal' FROM public.order_items oi WHERE oi.order_id = '${ord}';
    SELECT public.confirm_delivery('${d}', '${ADMIN}', '${key('confirm')}');
    SELECT public.complete_delivery('${d}', 'No proof — recorded by office', '${ADMIN}', NULL, NULL, NULL,
      '${key('complete')}', NULL, 'no_proof', 'Real-schema proof; T1.3');
    COMMIT;`);
  return scalar(`SELECT i.id FROM public.invoices i JOIN public.invoice_items ii ON ii.invoice_id = i.id
    JOIN public.delivery_items di ON di.order_item_id = ii.order_item_id AND di.delivery_id = '${d}'
    WHERE i.order_id = '${ord}' AND i.status = 'draft' LIMIT 1;`);
}
const post = (inv) => must(rpc(ADMIN, `public.post_invoice('${inv}', '${scalar(`SELECT public._invoice_post_version('${inv}');`)}', '${key('post')}')`), 'post');

/** The customer the order has as the call starts: what a screen just opened shows, and sends. */
const shownNow = (ord) => `p_shown_customer_id => (SELECT o.customer_id FROM public.orders o WHERE o.id = '${ord}')`;
const takePayment = (uid, ord, cents, ref, k = key('take'), token = null) => rpc(uid, `public.take_order_payment('${ord}', ${cents},
  'check', ${q(ref)}, ${TODAY}, NULL, '${uid}', '${k}', ${token ? q(token) : 'NULL'}, ${shownNow(ord)})`);
const movePrepay = (uid, ord, cents, k = key('move'), token = null) => rpc(uid, `public.move_prepay_to_order('${ord}', ${cents}, '${uid}', '${k}'${token ? `, ${q(token)}` : ''}, ${shownNow(ord)})`);
/** Take and move as the screen sends them: with the customer it showed. */
const takeShown = (uid, ord, cents, ref, shown, k = key('take')) => rpc(uid, `public.take_order_payment('${ord}', ${cents}, 'check', ${q(ref)}, ${TODAY}, NULL, '${uid}', '${k}', NULL, '${shown}')`);
const moveShown = (uid, ord, cents, shown, k = key('move')) => rpc(uid, `public.move_prepay_to_order('${ord}', ${cents}, '${uid}', '${k}', NULL, '${shown}')`);
const releaseDeposit = (uid, ord, credit, cents, note, k = `'${key('release')}'`, token = null) => rpc(uid, `public.release_order_deposit('${ord}', '${credit}', ${cents},
  ${note === null ? 'NULL' : q(note)}, '${uid}', ${k}${token ? `, ${q(token)}` : ''})`);
/** The confirm token a duplicate refusal carries in its DETAIL (Record Anyway; the same for a move and a release). */
const matchToken = (res) => /"match_token": "([0-9a-f]+)"/.exec(res.out)?.[1];
const voidPayment = (set, k = key('void-pay')) => rpc(ADMIN, `public.void_payment('${set}', 'ZZ proof void', '${ADMIN}', '${k}')`);
const pmPrepay = (cust, ref, cents) => must(rpc(ADMIN, `public.create_prepay_check_splits('${cust}', ${q(ref)}, '[{"label":"A","amount_cents":${cents}}]'::jsonb, '${ADMIN}', '${key('pm')}', ${cents})`), `prepay ${ref}`).credit_ids[0];
/** The hold lines of a summary, as the Release screen reads them: [reason, amount, credit, the credit's original amount, still held]. */
const holdLines = (s) => s.entries.filter((e) => e.kind === 'hold').map((e) => [e.reason, e.amount_cents, e.prepay_credit_id, e.credit_amount_cents, e.still_held_cents]);
/** Every summary: the hold lines' still_held_cents add up to held_cents, and only hold lines carry the two figures. */
function linesAddUp(s, what = 'summary') {
  assert.equal(s.entries.reduce((n, e) => n + (e.kind === 'hold' ? e.still_held_cents : 0), 0), s.held_cents, `${what}: the hold lines do not add up to held_cents`);
  // Held is the one deposit figure; what the order's invoices have been paid by any route is its own figure. What an
  // open order can still hold is the smaller of two readings (contract rule 4, case F20); for an order whose invoices
  // bill its goods at the order's price to its own customer, with no tax or freight, both are total - held - paid on
  // its invoices, which every case that reads a summary through here pins. Every summary: not above total - held.
  for (const gone of ['paid_cents', 'applied_cents']) assert.ok(!(gone in s), `${what}: ${gone} has no meaning without settlement`);
  assert.ok(Number.isInteger(s.paid_other_cents) && s.paid_other_cents >= 0, `${what}: paid_other_cents`);
  assert.ok(s.balance_cents >= 0, `${what}: balance below zero`);
  assert.ok(s.balance_cents <= Math.max(0, s.order_total_cents - s.held_cents), `${what}: balance above order total - held`);
  assert.equal(s.order_open, s.order_state === 'open', `${what}: an order takes a payment exactly while it is open`);
  assert.match(String(s.order_state), /^(open|closed|cancelled|voided|deleted)$/, `${what}: order_state`);
  if (s.order_state === 'open') assert.equal(s.balance_cents, Math.max(0, s.order_total_cents - s.held_cents - s.paid_other_cents), `${what}: balance`);
  if (!s.order_open) assert.equal(s.balance_cents, 0, `${what}: an order that takes no payment can hold no more`);
  for (const e of s.entries) {
    assert.match(String(e.kind), /^(hold|release)$/, `${what}: a line that is neither a hold nor a release`);
    assert.equal(e.source_kind !== null && e.source_kind !== undefined, e.kind === 'hold', `${what}: source_kind is set on hold lines only`);
    if (e.kind === 'hold') assert.equal(e.source_kind, e.reason === 'check_taken' ? 'check' : 'prepay', `${what}: source_kind`);
    assert.match(String(e.prepay_credit_id), /^[0-9a-f-]{36}$/, `${what}: a line without its credit`);
    assert.equal(e.credit_amount_cents !== null && e.still_held_cents !== null, e.kind === 'hold', `${what}: the two hold figures are set on hold lines only`);
    assert.ok('note' in e, `${what}: a line without note`);
    for (const gone of ['invoice_id', 'invoice_number', 'deposit_cents']) assert.ok(!(gone in e), `${what}: a line with ${gone}`);
  }
  return s;
}
/** One payment recorded on the Payments page, all of it on `inv`. */
const pay = (cust, inv, cents, ref) => must(rpc(ADMIN, `public.allocate_payment('${cust}', ${cents}, 'check', ${q(ref)}, ${q(ref)}, ${TODAY}, 'ZZ proof',
  jsonb_build_array(jsonb_build_object('invoice_id', '${inv}', 'amount_cents', ${cents})), '${ADMIN}', '${key('pay')}')`), `pay ${ref}`);
/** Prepay applied by hand on the existing Prepay path. */
const applyPrepay = (uid, credit, inv, cents) => rpc(uid, `public.apply_prepay_to_invoice('${credit}', '${inv}', ${cents}, '${uid}', '${key('apply')}')`);
const voidInvoice = (inv) => rpc(ADMIN, `public.void_invoice('${inv}', 'ZZ proof void', '${key('void-inv')}')`);
const entryRows = (ord) => scalar(`SELECT count(*) FROM public.order_deposit_entries WHERE order_id = '${ord}';`);
const summary = (uid, ord) => linesAddUp(must(rpc(uid, `public.get_order_deposit_summary('${ord}')`), 'summary'));
/** One call as a user with today's month closed; the whole transaction is rolled back. */
function inClosedMonth(uid, call) {
  const r = psql(`BEGIN; INSERT INTO public.accounting_periods (period_start, period_end, status)
      VALUES (date_trunc('month', ${TODAY})::date, (date_trunc('month', ${TODAY}) + interval '1 month - 1 day')::date, 'closed');
    ${claims(uid)} SET LOCAL ROLE authenticated; SELECT (${call})::text; ROLLBACK;`, { allowFailure: true });
  return { ok: r.status === 0, out: `${r.stdout}\n${r.stderr}`, json: null };
}
const heldList = (cust, asOf = 'NULL') => scalar(`SELECT COALESCE(string_agg(held_cents::text, ',' ORDER BY order_number), '')
  FROM public._order_deposits_held('${cust}', ${asOf});`);
/** Rule 2, per credit: what is held for orders on each of the customer's prepay credits is never more than that credit holds. */
const heldWithinBalance = (cust, what) => assert.equal(scalar(`SELECT NOT EXISTS (SELECT 1 FROM public.prepay_credits pc WHERE pc.customer_id = '${cust}'
  AND pc.balance_cents < COALESCE((SELECT sum(public._order_deposit_held_cents(x.oid, pc.id)) FROM (SELECT DISTINCT e.order_id AS oid
    FROM public.order_deposit_entries e WHERE e.prepay_credit_id = pc.id) x), 0));`), 't', `${what}: held is more than a credit's balance`);
const entrySum = (ord, reason) => scalar(`SELECT COALESCE(sum(amount_cents), 0) FROM public.order_deposit_entries WHERE order_id = '${ord}' AND reason = '${reason}';`);
/** A posted $1,000.00 invoice that belongs to no order. */
function otherInvoice(cust, tag) {
  const id = randomUUID();
  psql(`SET session_replication_role = replica;
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, posted_by, posted_at)
      VALUES ('${id}', 'ODEP-${RUN}-${tag}', '${cust}', 'misc_charge', 'posted', DATE '2026-11-05', DATE '2026-11-30', 100000, '${ADMIN}', '${ADMIN}', now());
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  return id;
}
const freePrepay = (cust) => scalar(`SELECT COALESCE(sum(balance_cents), 0) FROM public.prepay_credits WHERE customer_id = '${cust}';`);
const invoiceBalance = (inv) => scalar(`SELECT balance_cents FROM public.invoices WHERE id = '${inv}';`);
const applied = (inv) => scalar(`SELECT prepay_applied_cents FROM public.invoices WHERE id = '${inv}';`);
const receipts = (cust) => scalar(`SELECT count(*) FROM public.prepay_credits WHERE customer_id = '${cust}' AND source_type = 'check';`);

try {
  buildContainer({ stopBefore: CANDIDATE });
  if (CANDIDATE) {
    const before = schemaPrint(true);
    applyAsOneMessage(path.join(MIGRATIONS, CANDIDATE));
    assert.equal(schemaPrint(false), before, 'the apply changed something that already existed');
    // Undo with no deposits recorded: everything this change added is gone. Then it applies again.
    const undo = inOneTx(REVERSE);
    assert.equal(undo.status, 0, `reverse script:\n${undo.stderr}`);
    assert.equal(schemaPrint(true), before, 'the reverse script left something behind');
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${CANDIDATE.slice(0, 14)}';`);
    applyAsOneMessage(path.join(MIGRATIONS, CANDIDATE));
    replay();
    // Another change built on these functions (the statements read _order_deposits_held) has to be undone first.
    const applied = schemaPrint(true);
    psql(`CREATE FUNCTION public.zz_order_deposit_prover(p uuid) RETURNS bigint LANGUAGE plpgsql AS 'BEGIN RETURN (SELECT sum(h.held_cents) FROM public._order_deposits_held(p, NULL) h); END';`);
    const early = inOneTx(REVERSE);
    assert.notEqual(early.status, 0, 'the reverse script removed functions that another function still calls');
    assert.match(early.stderr, /ORDER_DEPOSITS_REVERSE: still used by .*zz_order_deposit_prover/);
    psql('DROP FUNCTION public.zz_order_deposit_prover(uuid);');
    assert.equal(schemaPrint(true), applied, 'the refused reverse changed something');
    console.log('[odep] the apply changes nothing that existed; the reverse script removes all of it; it applies again');
  }
  seed();
  assert.equal(scalar("SELECT to_regclass('public.order_deposit_entries') IS NOT NULL;"), 't',
    'RED: relation order_deposit_entries does not exist (the T1.3 migration is not in place)');

  // 1. $5,000 check on a $4,800 order: one receipt, 4,800 held, 200 free prepay.
  const c1 = customer('c1'); const o1 = order(c1, 'o1');
  const t1 = must(takePayment(OFFICE, o1, 500000, 'ODEP-1001'), 'take $5,000');
  assert.equal(t1.held_cents, 480000); assert.equal(t1.extra_to_prepay_cents, 20000);
  assert.equal(receipts(c1), '1');
  assert.equal(scalar(`SELECT count(*) FROM public.financial_audit_log WHERE operation_type = 'prepay_credit_created' AND entity_id = '${c1}';`), '1');
  const s1 = summary(ADMIN, o1);
  assert.equal(s1.balance_cents, 0); assert.equal(s1.held_cents, 480000);
  // The line the Release screen reads: which credit, the check's own amount, and what is still held on it.
  assert.deepEqual(holdLines(s1), [['check_taken', 480000, t1.receipt_credit_id, 500000, 480000]]);
  assert.deepEqual(holdLines(t1.order_summary), holdLines(s1), 'the write returns the same lines');
  // Where the money came from, as recorded when it was held; and the order is open for payments.
  assert.deepEqual([s1.entries[0].source_kind, s1.entries[0].payment_method, s1.entries[0].reference], ['check', 'check', 'ODEP-1001']);
  assert.deepEqual([s1.order_state, s1.order_open, s1.paid_other_cents], ['open', true, 0]);
  assert.equal(heldList(c1), '480000');
  // As of a day: only what was dated on or before it counts (the statement reads a past month end this way).
  assert.equal(heldList(c1, `${TODAY} - 1`), '', 'nothing was held the day before the hold');
  assert.equal(heldList(c1, TODAY), '480000', 'held as of the day of the hold');
  console.log('[odep] $5,000 on a $4,800 order: one receipt, 4,800 held, 200 free prepay');

  // F1. Posting an invoice of the order moves nothing: no new ledger row, the same held figure, and the invoice
  // owes what it owed. $1,000 order, $1,000 check held, $600 delivered and posted.
  const cf1 = customer('cf1'); const of1 = order(cf1, 'of1', 40, 25);
  const creditF1 = must(takePayment(OFFICE, of1, 100000, 'ODEP-F1001'), 'take cf1').receipt_credit_id;
  const if1 = deliver(of1, cf1, 24, 'df1'); post(if1);
  assert.deepEqual([entryRows(of1), heldList(cf1), applied(if1), invoiceBalance(if1), freePrepay(cf1)],
    ['1', '100000', '0', '60000', '100000'], 'a posting moved held money');
  const sf1 = summary(ADMIN, of1);
  assert.deepEqual([sf1.held_cents, sf1.paid_other_cents, sf1.balance_cents, sf1.order_state, sf1.order_open], [100000, 0, 0, 'open', true]);
  assert.equal(heldList(cf1, TODAY), '100000');
  console.log('[odep] F1 a posting moves nothing: no ledger row, the same held figure, the invoice owes');

  // F7. A closed order and a cancelled order keep their hold, and say so, until someone releases it. The rest of
  // the F1 order is delivered and posted: it is closed, takes no payment, and still holds its $1,000.
  const if1b = deliver(of1, cf1, 16, 'df1b'); post(if1b);
  const sf7 = summary(ADMIN, of1);
  assert.deepEqual([sf7.order_state, sf7.order_open, sf7.held_cents, sf7.balance_cents, heldList(cf1), entryRows(of1)],
    ['closed', false, 100000, 0, '100000', '1'], 'a closed order');
  refused(takePayment(OFFICE, of1, 10000, 'ODEP-F7001'), 'ORDER_NOT_OPEN', 'a check on a closed order that holds what it is owed');
  assert.equal(must(releaseDeposit(OFFICE, of1, creditF1, 100000, 'ZZ order closed'), 'release on a closed order').order_summary.held_cents, 0);
  assert.deepEqual([heldList(cf1), freePrepay(cf1), entrySum(of1, 'staff_released')], ['', '100000', '100000']);
  const cf7 = customer('cf7'); const of7 = order(cf7, 'of7', 40, 25);
  const creditF7 = must(takePayment(OFFICE, of7, 100000, 'ODEP-F7002'), 'take cf7').receipt_credit_id;
  must(rpc(ADMIN, `public.cancel_order('${of7}', '${ADMIN}', '${key('cancel-f7')}')`), 'cancel the order');
  const sf7c = summary(ADMIN, of7);
  assert.deepEqual([sf7c.order_state, sf7c.order_open, sf7c.held_cents, sf7c.balance_cents, heldList(cf7), entryRows(of7)],
    ['cancelled', false, 100000, 0, '100000', '1'], 'a cancelled order');
  refused(applyPrepay(ADMIN, creditF7, otherInvoice(cf7, 'OTHERF7'), 100000), 'ORDER_DEPOSIT_HELD', 'spend what a cancelled order still holds');
  must(releaseDeposit(OFFICE, of7, creditF7, 100000, 'ZZ order cancelled'), 'release on a cancelled order');
  assert.deepEqual([heldList(cf7), freePrepay(cf7), summary(ADMIN, of7).held_cents], ['', '100000', 0]);
  console.log('[odep] F7 a closed order and a cancelled order keep their hold until it is released by hand');

  // F2. Held money reaches an invoice only by hand, the order's own invoice included. $1,200 check on a $1,000
  // order: $1,000 held, $200 free. Its $600 invoice is posted. Applying $600 is refused and names the order; the
  // free $200 applies; Office releases $400 and that applies.
  const cf2 = customer('cf2'); const of2 = order(cf2, 'of2', 40, 25);
  const creditF2 = must(takePayment(OFFICE, of2, 120000, 'ODEP-F2001'), 'take cf2').receipt_credit_id;
  const if2 = deliver(of2, cf2, 24, 'df2'); post(if2);
  const overF2 = applyPrepay(ADMIN, creditF2, if2, 60000);
  refused(overF2, 'ORDER_DEPOSIT_HELD', 'apply held money to the order\'s own invoice');
  assert.match(overF2.out, new RegExp(`held for order ODEP-${RUN}-of2 \\(\\$1,000\\.00 held\\); \\$600\\.00 would be left on the credit`));
  assert.deepEqual([applied(if2), heldList(cf2)], ['0', '100000'], 'a refused apply changed something');
  must(applyPrepay(ADMIN, creditF2, if2, 20000), 'apply the free $200');
  refused(applyPrepay(ADMIN, creditF2, if2, 1), 'ORDER_DEPOSIT_HELD', 'one cent past what is free');
  must(releaseDeposit(OFFICE, of2, creditF2, 40000, 'ZZ pay the invoice'), 'Office releases $400');
  must(applyPrepay(ADMIN, creditF2, if2, 40000), 'apply what was released');
  assert.deepEqual([applied(if2), invoiceBalance(if2), heldList(cf2), freePrepay(cf2)], ['60000', '0', '60000', '60000']);
  const sf2 = summary(ADMIN, of2);
  assert.deepEqual([sf2.held_cents, sf2.paid_other_cents, sf2.balance_cents], [60000, 60000, 0]);
  heldWithinBalance(cf2, 'after release and apply');
  console.log('[odep] F2 held money is not applied, to the order\'s own invoice either, until it is released: the refusal names the order; release then apply works');

  // 5. A held credit can't pay another invoice by any path; the free $200 can.
  const c5 = customer('c5'); const o5 = order(c5, 'o5');
  const t5 = must(takePayment(OFFICE, o5, 500000, 'ODEP-5001'), 'take c5');
  const nov = otherInvoice(c5, 'NOV');
  const credit5 = t5.receipt_credit_id;
  refused(rpc(ADMIN, `public.apply_prepay_to_invoice('${credit5}', '${nov}', 100000, '${ADMIN}', '${key('apply')}')`), 'ORDER_DEPOSIT_HELD', 'apply held onto another invoice');
  refused(rpc(ADMIN, `public.batch_apply_prepayments(jsonb_build_array(jsonb_build_object('prepay_credit_id', '${credit5}',
    'invoice_id', '${nov}', 'amount_cents', 100000)), '${ADMIN}', '${key('batch')}')`), 'ORDER_DEPOSIT_HELD', 'batch apply');
  // A check's amount is locked by the edit itself, before it reaches the balance (PREPAY_CHECK_AMOUNT_LOCKED, as for
  // every Prepayment Manager check). Case 8 edits a credit whose amount can change, and meets ORDER_DEPOSIT_HELD.
  refused(rpc(ADMIN, `public.edit_prepay_credit('${credit5}', 10000, 'ODEP-5001', NULL, NULL, '${ADMIN}', '${key('edit')}')`), 'PREPAY_CHECK_AMOUNT_LOCKED', 'edit below held');
  refused(rpc(ADMIN, `public.delete_prepay_credit('${credit5}', 'ZZ proof', '${ADMIN}', '${key('del')}')`), 'ORDER_DEPOSIT_HELD', 'delete held');
  must(rpc(ADMIN, `public.apply_prepay_to_invoice('${credit5}', '${nov}', 20000, '${ADMIN}', '${key('apply-free')}')`), 'apply the free $200');
  assert.equal(heldList(c5), '480000');
  console.log('[odep] a held credit pays no other invoice (apply, batch, edit, delete); its free $200 does');

  // 6. The same check through Prepayment Manager first, then Take payment: DUPLICATE_CHECK_RECEIPT.
  const c6 = customer('c6'); const o6 = order(c6, 'o6');
  must(rpc(ADMIN, `public.create_prepay_check_splits('${c6}', 'ODEP-6001', '[{"label":"A","amount_cents":480000}]'::jsonb, '${ADMIN}', '${key('pm')}', 480000)`), 'PM check');
  const k6 = key('dup');
  const dup6 = takePayment(OFFICE, o6, 480000, 'ODEP-6001', k6);
  refused(dup6, 'DUPLICATE_CHECK_RECEIPT', 'same check twice');
  assert.equal(heldList(c6), '', 'a refused check holds nothing');
  // Record Anyway: the same request again, with the token the refusal carried in its DETAIL.
  const token6 = /"match_token": "([0-9a-f]+)"/.exec(dup6.out)?.[1];
  assert.ok(token6, `the refusal carries a Record Anyway token\n${dup6.out}`);
  const again6 = must(takePayment(OFFICE, o6, 480000, 'ODEP-6001', k6, token6), 'Record Anyway');
  assert.equal(again6.held_cents, 480000); assert.equal(receipts(c6), '2'); assert.equal(heldList(c6), '480000');
  console.log('[odep] the same check twice is refused; Record Anyway with the refusal\'s token takes it');

  // 7. A retry with the same key writes one receipt and one hold; two sessions at once never hold past the total.
  const c7 = customer('c7'); const o7 = order(c7, 'o7');
  const k7 = key('retry');
  const r7a = must(takePayment(OFFICE, o7, 300000, 'ODEP-7001', k7), 'first');
  const r7b = must(takePayment(OFFICE, o7, 300000, 'ODEP-7001', k7), 'retry');
  assert.equal(r7b.receipt_credit_id, r7a.receipt_credit_id); assert.equal(receipts(c7), '1');
  refused(takePayment(OFFICE, o7, 200000, 'ODEP-7001', k7), 'IDEMPOTENCY_INTENT_MISMATCH', 'the same key with another amount');
  const first7 = openSession(OFFICE, `public.take_order_payment('${o7}', 300000, 'check', 'ODEP-7002', ${TODAY}, NULL, '${OFFICE}', '${key('race-a')}', NULL, ${shownNow(o7)})`);
  await until('the first session\'s payment to run', hasRun('take_order_payment'));
  const second7 = rpcSession(OFFICE, `public.take_order_payment('${o7}', 300000, 'check', 'ODEP-7003', ${TODAY}, NULL, '${OFFICE}', '${key('race-b')}', NULL, ${shownNow(o7)})`);
  await until('the second session to wait for the first', isWaiting('take_order_payment'));
  first7.end('COMMIT;');
  assert.ok((await first7.done).ok, 'first session committed');
  must(await second7.done, 'second session');
  assert.equal(summary(ADMIN, o7).held_cents, 480000, 'never held past the order total');
  console.log('[odep] a retry writes once; two sessions at once hold no more than the order total');

  // 8. Move existing prepay onto an order: no new receipt.
  const c8 = customer('c8'); const o8 = order(c8, 'o8');
  const credit8 = pmPrepay(c8, 'ODEP-8001', 500000);
  const k8 = key('move');
  must(movePrepay(OFFICE, o8, 300000, k8), 'move $3,000');
  must(movePrepay(OFFICE, o8, 300000, k8), 'move $3,000, same key again');
  assert.equal(scalar(`SELECT count(*) FROM public.order_deposit_entries WHERE order_id = '${o8}' AND kind = 'hold';`), '1', 'a retry writes no second hold');
  assert.equal(receipts(c8), '1'); assert.equal(heldList(c8), '300000');
  assert.deepEqual(holdLines(summary(ADMIN, o8)), [['prepay_moved', 300000, credit8, 500000, 300000]]);
  assert.deepEqual([summary(ADMIN, o8).entries[0].source_kind, summary(ADMIN, o8).entries[0].payment_method, summary(ADMIN, o8).entries[0].reference], ['prepay', 'check', 'ODEP-8001']);
  refused(movePrepay(OFFICE, o8, 300000), 'PREPAY_NOT_ENOUGH', 'move more than free prepay');
  refused(movePrepay(OFFICE, o8, 190000), 'ORDER_ALREADY_PAID', 'move more than the order still needs');
  refused(rpc(OFFICE, `public.move_prepay_to_order('${o8}', 10000, '${OFFICE}', NULL, ${shownNow(o8)})`), 'IDEMPOTENCY_KEY_REQUIRED', 'move with no key');
  // An older credit whose amount can still be edited (no check entry behind it): not below what is held.
  const c8b = customer('c8b'); const o8b = order(c8b, 'o8b'); const legacy8 = randomUUID();
  psql(`SET session_replication_role = replica;
    INSERT INTO public.prepay_credits (id, customer_id, season, original_amount_cents, balance_cents, created_by)
      VALUES ('${legacy8}', '${c8b}', public.compute_season(CURRENT_DATE), 500000, 500000, '${ADMIN}');
    UPDATE public.customers SET prepay_balance_cents = 500000 WHERE id = '${c8b}';
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  must(movePrepay(OFFICE, o8b, 300000), 'move $3,000 of an older credit');
  refused(rpc(ADMIN, `public.edit_prepay_credit('${legacy8}', 10000, NULL, NULL, NULL, '${ADMIN}', '${key('edit8')}')`), 'ORDER_DEPOSIT_HELD', 'edit below held');
  must(rpc(ADMIN, `public.edit_prepay_credit('${legacy8}', 300000, NULL, NULL, NULL, '${ADMIN}', '${key('edit8-ok')}')`), 'edit down to what is held');
  assert.equal(heldList(c8b), '300000'); heldWithinBalance(c8b, 'after an edit down to the held amount');
  // The line says what the credit was when the money was held ($5,000, no reference), not what it was edited to.
  assert.deepEqual(holdLines(summary(ADMIN, o8b)), [['prepay_moved', 300000, legacy8, 500000, 300000]]);
  assert.deepEqual([summary(ADMIN, o8b).entries[0].source_kind, summary(ADMIN, o8b).entries[0].reference], ['prepay', null]);
  console.log('[odep] $3,000 of prepay moved onto the order with no new receipt; an edit cannot go below it');

  // 11. Roles: rep and driver can't take a payment; the rep reads its own customer's summary.
  const c11 = customer('c11'); const o11 = order(c11, 'o11');
  refused(takePayment(REP, o11, 10000, 'ODEP-11001'), 'NOT_AUTHORIZED', 'rep');
  refused(takePayment(DRIVER, o11, 10000, 'ODEP-11002'), 'NOT_AUTHORIZED', 'driver');
  must(takePayment(ADMIN, o11, 10000, 'ODEP-11003'), 'admin');
  const take11 = (cents, method, date, k) => rpc(ADMIN, `public.take_order_payment('${o11}', ${cents}, '${method}', 'ODEP-11004', ${date}, NULL, '${ADMIN}', ${k}, NULL, ${shownNow(o11)})`);
  refused(take11(10000, 'check', TODAY, 'NULL'), 'IDEMPOTENCY_KEY_REQUIRED', 'take with no key');
  refused(take11(10000, 'cash', TODAY, q(key('cash'))), 'ORDER_PAYMENT_CHECK_TODAY_ONLY', 'cash on an order');
  refused(take11(10000, 'check', `${TODAY} - 1`, q(key('dated'))), 'ORDER_PAYMENT_CHECK_TODAY_ONLY', 'a check dated yesterday');
  refused(take11(0, 'check', TODAY, q(key('zero'))), 'INVALID_AMOUNT', 'a $0.00 check');
  refused(rpc(ADMIN, `public.take_order_payment('${o11}', 10000, 'check', 'ODEP-11005', ${TODAY}, NULL, '${OFFICE}', '${key('actor')}', NULL, ${shownNow(o11)})`), 'ACTOR_MISMATCH', 'a payment in another user\'s name');
  assert.equal(receipts(c11), '1', 'a refused payment writes no receipt');
  assert.equal(summary(REP, o11).held_cents, 10000);
  refused(rpc(DRIVER, `public.get_order_deposit_summary('${o11}')`), 'NOT_AUTHORIZED', 'driver reads a summary');
  // What is held, as the statement reads it: admin, Office and the customer's own rep; a driver is refused, and so
  // is a call with no signed-in user, as either API role that can run it. Inside another SECURITY DEFINER function the
  // caller is still the signed-in user, so the same people pass and the same are refused.
  const heldAs = (uid, fn = 'public.get_order_deposits_held') => rpc(uid, `(SELECT COALESCE(sum(held_cents), 0) FROM ${fn}('${c11}', NULL))`);
  psql(`CREATE FUNCTION public.zz_odep_probe(p uuid, d date) RETURNS TABLE(order_id uuid, order_number text, held_cents bigint)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
      AS $f$ SELECT h.order_id, h.order_number, h.held_cents FROM public.get_order_deposits_held(p, d) h $f$;
    GRANT EXECUTE ON FUNCTION public.zz_odep_probe(uuid, date) TO authenticated;`);
  for (const fn of ['public.get_order_deposits_held', 'public.zz_odep_probe']) {
    for (const [who, uid] of [['admin', ADMIN], ['office', OFFICE], ['own rep', REP]]) {
      const r = heldAs(uid, fn);
      assert.ok(r.ok && /\b10000\b/.test(r.out), `${who} reads what is held through ${fn}:\n${r.out}`);
    }
    refused(heldAs(DRIVER, fn), 'NOT_AUTHORIZED', `driver reads what is held through ${fn}`);
    refused(heldAs(REP2, fn), 'NOT_AUTHORIZED', `a rep who is not this customer's reads what is held through ${fn}`);
  }
  for (const role of ['authenticated', 'service_role']) {
    const none = psql(`BEGIN; SELECT set_config('request.jwt.claims', '{"role":"${role}"}', true); SET LOCAL ROLE ${role};
      SELECT * FROM public.get_order_deposits_held('${c11}', NULL); ROLLBACK;`, { allowFailure: true });
    refused({ ok: none.status === 0, out: `${none.stdout}\n${none.stderr}` }, 'NOT_AUTHORIZED', `${role} with no signed-in user reads what is held`);
  }
  psql('DROP FUNCTION public.zz_odep_probe(uuid, date);');
  assert.equal(heldList(c11), '10000');
  // The internal read behind it (no role check, for the statement function): no API role can run it, and it
  // returns the same rows as the public read gives an admin; only the public one also names the credits.
  const heldRows = (fn, day = 'NULL') => `(SELECT jsonb_build_object('rows', COALESCE(jsonb_agg(to_jsonb(h) - 'credits' ORDER BY h.order_number), '[]'::jsonb)) FROM ${fn}('${c11}', ${day}) h)`;
  for (const uid of [ADMIN, OFFICE, REP, DRIVER]) refused(rpc(uid, heldRows('public._order_deposits_held')), 'permission denied', 'a signed-in user runs the internal held read');
  assert.equal(scalar("SELECT has_function_privilege('anon', 'public._order_deposits_held(uuid, date)', 'EXECUTE') OR has_function_privilege('service_role', 'public._order_deposits_held(uuid, date)', 'EXECUTE');"), 'f');
  for (const day of ['NULL', TODAY, `${TODAY} - 1`]) {
    assert.deepEqual(JSON.parse(scalar(`SELECT ${heldRows('public._order_deposits_held', day)}::text;`)), must(rpc(ADMIN, heldRows('public.get_order_deposits_held', day)), 'admin reads held'), `the internal read and the public read differ (as of ${day})`);
  }
  assert.equal(JSON.parse(scalar(`SELECT ${heldRows('public._order_deposits_held')}::text;`)).rows[0].held_cents, 10000);
  // The table itself: no role of the app reads or writes it, and a row never changes.
  refused(rpc(ADMIN, '(SELECT count(*) FROM public.order_deposit_entries)'), 'permission denied', 'admin reads the table directly');
  for (const change of ['UPDATE public.order_deposit_entries SET amount_cents = 1', 'DELETE FROM public.order_deposit_entries', 'TRUNCATE public.order_deposit_entries']) {
    const r = psql(`${change};`, { allowFailure: true });
    assert.ok(r.status !== 0 && /ORDER_DEPOSIT_APPEND_ONLY/.test(r.stderr), `${change}: expected ORDER_DEPOSIT_APPEND_ONLY\n${r.stderr}`);
  }
  console.log('[odep] admin and Office take payments; rep and driver refused; rep reads its own customer; entries never change');

  // 15. Void a payment whose leftover prepay was moved onto an order: the void goes through, the hold is released
  // (payment_voided) and the order holds nothing. A deleted check is still refused while held: case 5.
  const c15 = customer('c15'); const o15 = order(c15, 'o15');
  const pay15 = must(rpc(ADMIN, `public.allocate_payment('${c15}', 480000, 'check', 'ODEP-15001', '15001', ${TODAY}, 'ZZ proof',
    '[]'::jsonb, '${ADMIN}', '${key('pay15')}')`), 'all-prepay payment');
  must(movePrepay(OFFICE, o15, 480000), 'move it onto the order');
  must(voidPayment(pay15.allocation_set_id), 'void a held payment');
  assert.equal(heldList(c15), ''); assert.equal(entrySum(o15, 'payment_voided'), '480000'); assert.equal(freePrepay(c15), '0');
  const s15 = summary(ADMIN, o15);
  assert.equal(s15.held_cents, 0); assert.equal(s15.balance_cents, 480000);
  heldWithinBalance(c15, 'after the payment was voided');
  // 15c. A payment that paid an invoice and left prepay, none of it held: voiding it writes no deposit entry.
  const c15c = customer('c15c'); const other15 = otherInvoice(c15c, 'OTHER15');
  const pay15c = must(rpc(ADMIN, `public.allocate_payment('${c15c}', 150000, 'check', 'ODEP-15201', '15201', ${TODAY}, 'ZZ proof',
    jsonb_build_array(jsonb_build_object('invoice_id', '${other15}', 'amount_cents', 100000)), '${ADMIN}', '${key('pay15c')}')`), 'payment with leftover');
  must(voidPayment(pay15c.allocation_set_id), 'void a payment nothing holds');
  assert.equal(scalar(`SELECT count(*) FROM public.order_deposit_entries WHERE customer_id = '${c15c}';`), '0');
  console.log('[odep] a voided payment releases what was held on its prepay');

  // 18. A move and an apply race for the same credit: the move holds all $3,000 of it and stays open; the apply,
  // started meanwhile, waits for the credit; the move commits; the apply is then refused.
  const c18 = customer('c18'); const o18 = order(c18, 'o18');
  const pm18 = must(rpc(ADMIN, `public.create_prepay_check_splits('${c18}', 'ODEP-18001', '[{"label":"A","amount_cents":300000}]'::jsonb, '${ADMIN}', '${key('pm18')}', 300000)`), 'prepay c18');
  const other18 = otherInvoice(c18, 'OTHER18');
  const mover = openSession(OFFICE, `public.move_prepay_to_order('${o18}', 300000, '${OFFICE}', '${key('race-move')}', ${shownNow(o18)})`);
  await until('the move to run', hasRun('move_prepay_to_order'));
  const applier = rpcSession(ADMIN, `public.apply_prepay_to_invoice('${pm18.credit_ids[0]}', '${other18}', 100000, '${ADMIN}', '${key('race-apply')}')`);
  await until('the apply to wait for the credit', isWaiting('apply_prepay_to_invoice'));
  mover.end('COMMIT;');
  assert.ok((await mover.done).ok, 'the move committed');
  refused(await applier.done, 'ORDER_DEPOSIT_HELD', 'apply racing a move');
  assert.equal(heldList(c18), '300000'); assert.equal(applied(other18), '0'); heldWithinBalance(c18, 'after the race');
  console.log('[odep] a move and an apply on one credit: the apply waits, then is refused');

  // F6. A returned check takes its hold with it (the trigger on reversal lines). The whole check is held: all of it
  // is released, dated today, and nothing is held.
  const cf6 = customer('cf6'); const of6 = order(cf6, 'of6');
  const creditF6 = must(takePayment(ADMIN, of6, 480000, 'ODEP-F6001'), 'take cf6').receipt_credit_id;
  const returned = (credit, tag) => rpc(ADMIN, `public.record_returned_check(NULL, ${TODAY}, 'ZZ proof NSF', '${ADMIN}', '${key(tag)}', '${credit}')`);
  must(returned(creditF6, 'nsf-f6'), 'returned check cf6');
  assert.deepEqual([heldList(cf6), freePrepay(cf6), entrySum(of6, 'check_returned'), summary(ADMIN, of6).held_cents], ['', '0', '480000', 0]);
  heldWithinBalance(cf6, 'after a returned check');
  console.log('[odep] F6 a returned check releases the hold on it');
  // F6b. Returned after part of it was released and applied by hand: the invoice owes again and the part still
  // held is released; held never exceeds what the credit holds.
  const cf6b = customer('cf6b'); const of6b = order(cf6b, 'of6b');
  const creditF6b = must(takePayment(ADMIN, of6b, 480000, 'ODEP-F6101'), 'take cf6b').receipt_credit_id;
  const if6b = deliver(of6b, cf6b, 96, 'df6b'); post(if6b);
  must(releaseDeposit(OFFICE, of6b, creditF6b, 288000, 'ZZ pay the invoice'), 'release $2,880');
  must(applyPrepay(ADMIN, creditF6b, if6b, 288000), 'apply $2,880');
  assert.deepEqual([invoiceBalance(if6b), heldList(cf6b)], ['0', '192000']);
  must(returned(creditF6b, 'nsf-f6b'), 'returned check cf6b');
  assert.deepEqual([invoiceBalance(if6b), heldList(cf6b), freePrepay(cf6b), entrySum(of6b, 'check_returned')], ['288000', '', '0', '192000']);
  heldWithinBalance(cf6b, 'after a check returned once part of it was applied');
  console.log('[odep] F6b returned after part was released and applied: the invoice owes again, the rest of the hold is released');

  // F5. Prepay that paid the order's invoice by hand before any hold is not a hold, and a later void of that
  // invoice does not make it one (apply review 2, HIGH 1). $1,500 of prepay, a $1,000 order, its $600 invoice paid
  // from that prepay by hand; then $400 is moved onto the order. The invoice is voided: exactly $400 is held.
  const cf5 = customer('cf5'); const of5 = order(cf5, 'of5', 40, 25);
  const creditF5 = pmPrepay(cf5, 'ODEP-F5001', 150000);
  const if5 = deliver(of5, cf5, 24, 'df5'); post(if5);
  must(applyPrepay(ADMIN, creditF5, if5, 60000), 'prepay applied by hand before any hold');
  refused(movePrepay(OFFICE, of5, 40001), 'ORDER_ALREADY_PAID', 'move more than the order can still hold');
  must(movePrepay(OFFICE, of5, 40000), 'move $400');
  assert.equal(heldList(cf5), '40000');
  must(voidInvoice(if5), 'void the invoice the hand apply paid');
  assert.equal(heldList(cf5), '40000', 'after the void, held is not exactly what was moved');
  assert.deepEqual([entryRows(of5), freePrepay(cf5), summary(ADMIN, of5).free_prepay_cents, summary(ADMIN, of5).held_cents], ['1', '150000', 110000, 40000]);
  heldWithinBalance(cf5, 'after the void');
  console.log('[odep] F5 a void of an invoice that prepay had paid by hand leaves held at exactly what was moved');

  // F4. What was held on a past day does not change afterwards (apply review 2, HIGH 2). $1,000 of a payment's
  // prepay held 9 days ago; 4 days ago $600 of it was released and applied to the order's invoice. Read as of six
  // days; then the invoice is voided, and then the payment: every past day reads the same.
  const cf4 = customer('cf4'); const of4 = order(cf4, 'of4', 40, 25);
  const payF4 = must(rpc(ADMIN, `public.allocate_payment('${cf4}', 100000, 'check', 'ODEP-F4001', 'F4001', ${TODAY}, 'ZZ proof',
    '[]'::jsonb, '${ADMIN}', '${key('payf4')}')`), 'a payment left as prepay');
  must(movePrepay(OFFICE, of4, 100000), 'hold $1,000');
  const creditF4 = scalar(`SELECT id FROM public.prepay_credits WHERE customer_id = '${cf4}';`);
  const if4 = deliver(of4, cf4, 24, 'df4'); post(if4);
  must(releaseDeposit(OFFICE, of4, creditF4, 60000, 'ZZ pay the invoice'), 'release $600');
  must(applyPrepay(ADMIN, creditF4, if4, 60000), 'apply $600');
  psql(`SET session_replication_role = replica;
    UPDATE public.prepay_credits SET created_at = now() - interval '9 days' WHERE customer_id = '${cf4}';
    UPDATE public.order_deposit_entries SET entry_date = ${TODAY} - 9, created_at = now() - interval '9 days' WHERE order_id = '${of4}' AND kind = 'hold';
    UPDATE public.order_deposit_entries SET entry_date = ${TODAY} - 4, created_at = now() - interval '4 days' WHERE order_id = '${of4}' AND kind = 'release';
    UPDATE public.prepay_applications SET applied_at = now() - interval '4 days' WHERE invoice_id = '${if4}';
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  const pastF4 = [`${TODAY} - 10`, `${TODAY} - 9`, `${TODAY} - 5`, `${TODAY} - 4`, `${TODAY} - 1`];
  const asOfF4 = (days) => days.map((day) => heldList(cf4, day)).join('/');
  assert.equal(asOfF4([...pastF4, TODAY]), '/100000/100000/40000/40000/40000');
  must(voidInvoice(if4), 'void the invoice later');
  assert.equal(asOfF4([...pastF4, TODAY]), '/100000/100000/40000/40000/40000', 'a later invoice void changed what was held on an earlier day');
  assert.equal(freePrepay(cf4), '100000');
  must(voidPayment(payF4.allocation_set_id), 'void the payment later');
  assert.equal(asOfF4(pastF4), '/100000/100000/40000/40000', 'a later payment void changed what was held on an earlier day');
  assert.deepEqual([heldList(cf4), entrySum(of4, 'payment_voided'), freePrepay(cf4)], ['', '40000', '0']);
  console.log('[odep] F4 held as of a past day is the same before and after a later invoice void and a later payment void');

  // 21. A check taken on the wrong order. An admin or Office user takes the hold off (F3); a note is required;
  // never more than is held; a retry writes once. The money is free prepay again, the credit unchanged; then the
  // check can be deleted.
  const c21 = customer('c21'); const o21 = order(c21, 'o21'); const o21right = order(c21, 'o21right');
  const t21 = must(takePayment(OFFICE, o21, 480000, 'ODEP-21001'), 'take on the wrong order');
  const credit21 = t21.receipt_credit_id;
  refused(releaseDeposit(DRIVER, o21, credit21, 100000, 'ZZ wrong order'), 'INSUFFICIENT_ROLE', 'a driver releases a hold');
  refused(releaseDeposit(REP, o21, credit21, 100000, 'ZZ wrong order'), 'INSUFFICIENT_ROLE', 'rep releases a hold');
  refused(releaseDeposit(INACTIVE, o21, credit21, 100000, 'ZZ wrong order'), 'INSUFFICIENT_ROLE', 'inactive admin releases a hold');
  refused(releaseDeposit(ADMIN, o21, credit21, 100000, null), 'NOTE_REQUIRED', 'release with no note');
  refused(releaseDeposit(ADMIN, o21, credit21, 100000, '   '), 'NOTE_REQUIRED', 'release with a blank note');
  refused(releaseDeposit(ADMIN, o21, credit21, 0, 'ZZ wrong order'), 'INVALID_AMOUNT', 'release $0.00');
  refused(releaseDeposit(ADMIN, o21, credit21, 480001, 'ZZ wrong order'), 'RELEASE_MORE_THAN_HELD', 'release more than is held');
  refused(releaseDeposit(ADMIN, o21right, credit21, 100000, 'ZZ wrong order'), 'RELEASE_MORE_THAN_HELD', 'release from an order that holds none of it');
  refused(releaseDeposit(ADMIN, o21, credit21, 100000, 'ZZ wrong order', 'NULL'), 'IDEMPOTENCY_KEY_REQUIRED', 'release with no key');
  refused(rpc(ADMIN, `public.release_order_deposit('${o21}', '${credit21}', 100000, 'ZZ wrong order', '${OFFICE}', '${key('actor')}')`), 'ACTOR_MISMATCH', 'a release in another user\'s name');
  // Today's month closed: no release, as no payment (the entry would be dated in a closed month).
  refused(inClosedMonth(ADMIN, `public.release_order_deposit('${o21}', '${credit21}', 100000, 'ZZ wrong order', '${ADMIN}', '${key('closed')}')`), 'falls in closed accounting period', 'release while today\'s month is closed');
  refused(inClosedMonth(OFFICE, `public.take_order_payment('${o21right}', 100000, 'check', 'ODEP-21009', ${TODAY}, NULL, '${OFFICE}', '${key('closed')}', NULL, ${shownNow(o21right)})`), 'falls in closed accounting period', 'take while today\'s month is closed');
  assert.equal(heldList(c21), '480000', 'a refused release changes nothing');
  const k21 = `'${key('release-part')}'`;
  const r21 = must(releaseDeposit(ADMIN, o21, credit21, 100000, 'ZZ wrong amount', k21), 'release $1,000');
  must(releaseDeposit(ADMIN, o21, credit21, 100000, 'ZZ wrong amount', k21), 'release $1,000, same key again');
  refused(releaseDeposit(ADMIN, o21, credit21, 200000, 'ZZ wrong amount', k21), 'IDEMPOTENCY_INTENT_MISMATCH', 'the same key with another amount');
  assert.equal(r21.released_cents, 100000); assert.equal(r21.order_summary.held_cents, 380000); assert.equal(r21.order_summary.free_prepay_cents, 100000);
  assert.deepEqual(r21.order_summary.entries.filter((e) => e.kind === 'release').map((e) => [e.reason, e.amount_cents, e.note, e.prepay_credit_id]), [['staff_released', 100000, 'ZZ wrong amount', credit21]]);
  // After a part release the hold line shows what is left, the figure the next release is capped at.
  assert.deepEqual(holdLines(linesAddUp(r21.order_summary, 'after a part release')), [['check_taken', 480000, credit21, 480000, 380000]]);
  refused(releaseDeposit(ADMIN, o21, credit21, 380001, 'ZZ wrong order'), 'RELEASE_MORE_THAN_HELD', 'one cent more than the line shows as still held');
  assert.equal(scalar(`SELECT count(*) || '|' || min(created_by::text) || '|' || min(note) FROM public.order_deposit_entries WHERE order_id = '${o21}' AND reason = 'staff_released';`),
    `1|${ADMIN}|ZZ wrong amount`, 'one release row, with who and why');
  assert.equal(scalar(`SELECT count(*) || '|' || min(actor_user_id::text) || '|' || min(new_values ->> 'reason') FROM public.financial_audit_log
    WHERE operation_type = 'order_updated' AND entity_type = 'order' AND entity_id = '${o21}' AND new_values ? 'released_cents';`), `1|${ADMIN}|staff_released`);
  assert.equal(heldList(c21), '380000'); assert.equal(freePrepay(c21), '480000', 'the credit is unchanged: the money is the customer\'s prepay');
  must(releaseDeposit(ADMIN, o21, credit21, 380000, 'ZZ wrong order'), 'release the rest');
  assert.equal(heldList(c21), ''); assert.equal(summary(ADMIN, o21).held_cents, 0);
  assert.deepEqual(holdLines(summary(ADMIN, o21)), [['check_taken', 480000, credit21, 480000, 0]], 'released in full: nothing still held on the line');
  must(movePrepay(OFFICE, o21right, 480000), 'use the freed money on the right order');
  assert.equal(heldList(c21), '480000'); heldWithinBalance(c21, 'after a release and a move');
  // The check itself was wrong: held, it cannot be deleted; released, it can.
  const c21b = customer('c21b'); const o21b = order(c21b, 'o21b');
  const t21b = must(takePayment(OFFICE, o21b, 480000, 'ODEP-21101'), 'take a check that should not exist');
  refused(rpc(ADMIN, `public.delete_prepay_credit('${t21b.receipt_credit_id}', 'ZZ proof', '${ADMIN}', '${key('del21')}')`), 'ORDER_DEPOSIT_HELD', 'delete a held check');
  must(releaseDeposit(ADMIN, o21b, t21b.receipt_credit_id, 480000, 'ZZ entered by mistake'), 'release it');
  // A check's amount is never edited, released or not: the way to correct it is release, delete, take again.
  refused(rpc(ADMIN, `public.edit_prepay_credit('${t21b.receipt_credit_id}', 470000, NULL, NULL, NULL, '${ADMIN}', '${key('edit21')}')`), 'PREPAY_CHECK_AMOUNT_LOCKED', 'edit the amount of a released check');
  must(rpc(ADMIN, `public.delete_prepay_credit('${t21b.receipt_credit_id}', 'ZZ proof', '${ADMIN}', '${key('del21-ok')}')`), 'delete the released check');
  assert.equal(heldList(c21b), ''); assert.equal(freePrepay(c21b), '0'); heldWithinBalance(c21b, 'after the released check was deleted');
  const t21c = must(takePayment(OFFICE, o21b, 470000, 'ODEP-21101'), 'take the same check again with the right amount');
  assert.equal(t21c.held_cents, 470000); assert.equal(heldList(c21b), '470000'); heldWithinBalance(c21b, 'after the check was taken again');
  console.log('[odep] a hold is released with a note (driver, rep, inactive, a closed month refused; never past what is held; a retry writes once); then the check can be deleted and taken again');

  // 25. Who is refused on the three writers: a sales rep (on the customer or not), an inactive user; and a rep
  // reads no summary of a customer that is not theirs.
  const c25 = customer('c25', ADMIN); const o25 = order(c25, 'o25');
  const credit25 = pmPrepay(c25, 'ODEP-25001', 480000);
  must(movePrepay(OFFICE, o25, 100000), 'hold $1,000 for the role checks');
  for (const [who, uid] of [['a rep not on the customer', REP], ['an inactive user', INACTIVE]]) {
    refused(takePayment(uid, o25, 10000, 'ODEP-25002'), 'NOT_AUTHORIZED', `${who} takes a payment`);
    refused(movePrepay(uid, o25, 10000), 'NOT_AUTHORIZED', `${who} moves prepay`);
    refused(releaseDeposit(uid, o25, credit25, 10000, 'ZZ proof'), 'INSUFFICIENT_ROLE', `${who} releases a hold`);
  }
  refused(rpc(REP, `public.get_order_deposit_summary('${o25}')`), 'NOT_AUTHORIZED', 'a rep reads another rep\'s customer');
  assert.equal(heldList(c25), '100000'); assert.equal(receipts(c25), '1');
  console.log('[odep] a rep and an inactive user are refused on take, move and release');

  // 30. Money paid on the order's invoices by another route counts (review HIGH 2). A $1,000 order; $600 delivered,
  // invoiced and paid through Record Payment. The order can take $400 more, by a check or by prepay, and no more.
  const c30 = customer('c30'); const o30 = order(c30, 'o30', 40, 25);
  const i30 = deliver(o30, c30, 24, 'd30'); post(i30);
  assert.equal(invoiceBalance(i30), '60000');
  const pay30 = pay(c30, i30, 60000, 'ODEP-30001');
  const s30 = summary(ADMIN, o30);
  assert.deepEqual([s30.order_total_cents, s30.held_cents, s30.paid_other_cents, s30.balance_cents, s30.order_open], [100000, 0, 60000, 40000, true]);
  const t30 = must(takePayment(OFFICE, o30, 100000, 'ODEP-30002'), 'take $1,000 on an order that needs $400');
  assert.deepEqual([t30.held_cents, t30.extra_to_prepay_cents], [40000, 60000]);
  assert.deepEqual([t30.order_summary.held_cents, t30.order_summary.paid_other_cents, t30.order_summary.balance_cents], [40000, 60000, 0]);
  assert.equal(heldList(c30), '40000'); assert.equal(freePrepay(c30), '100000'); heldWithinBalance(c30, 'after a check on a part-paid order');
  // The same order paid from prepay: the move is capped at the same $400.
  const c30m = customer('c30m'); const o30m = order(c30m, 'o30m', 40, 25);
  const i30m = deliver(o30m, c30m, 24, 'd30m'); post(i30m);
  const pay30m = pay(c30m, i30m, 60000, 'ODEP-30101');
  pmPrepay(c30m, 'ODEP-30102', 100000);
  const over30 = movePrepay(OFFICE, o30m, 100000);
  refused(over30, 'ORDER_ALREADY_PAID', 'move $1,000 onto an order that needs $400');
  assert.match(over30.out, /needs only \$400\.00 more/);
  refused(movePrepay(OFFICE, o30m, 40001), 'ORDER_ALREADY_PAID', 'one cent more than the order needs');
  assert.equal(must(movePrepay(OFFICE, o30m, 40000), 'move the $400').order_summary.balance_cents, 0);
  assert.equal(heldList(c30m), '40000');
  // That payment voided: the invoice owes again, so the order can take the $600 again. Then the invoice voided
  // too: it no longer counts either way.
  const c30v = customer('c30v'); const o30v = order(c30v, 'o30v', 40, 25);
  const i30v = deliver(o30v, c30v, 24, 'd30v'); post(i30v);
  const pay30v = pay(c30v, i30v, 60000, 'ODEP-30201');
  assert.equal(summary(ADMIN, o30v).balance_cents, 40000);
  must(voidPayment(pay30v.allocation_set_id), 'void the payment');
  assert.deepEqual([summary(ADMIN, o30v).paid_other_cents, summary(ADMIN, o30v).balance_cents], [0, 100000]);
  must(rpc(ADMIN, `public.void_invoice('${i30v}', 'ZZ proof void', '${key('void30')}')`), 'void the invoice');
  assert.deepEqual([summary(ADMIN, o30v).paid_other_cents, summary(ADMIN, o30v).balance_cents], [0, 100000]);
  assert.equal(must(takePayment(OFFICE, o30v, 100000, 'ODEP-30202'), 'take the whole $1,000').held_cents, 100000);
  assert.ok(pay30.allocation_set_id && pay30m.allocation_set_id);
  console.log('[odep] a payment on the order\'s invoice by another route counts: $1,000 order, $600 paid, $400 held or moved; a voided payment gives the room back');

  // 33. A closed order takes no payment. $700 deposit, $700 delivered and invoiced, Cancel Remaining: nothing
  // more can be billed, and the $700 the invoice owes is held. A $300 check is refused; so is prepay. Released and applied by hand, the invoice is paid and the order still takes nothing.
  const c33 = customer('c33'); const o33 = order(c33, 'o33', 40, 25);
  const credit33 = must(takePayment(OFFICE, o33, 70000, 'ODEP-33001'), 'take $700').receipt_credit_id;
  const i33 = deliver(o33, c33, 28, 'd33'); post(i33);
  must(rpc(ADMIN, `public.cancel_order('${o33}', '${ADMIN}', '${key('cancel-rest33')}')`), 'cancel remaining');
  assert.equal(invoiceBalance(i33), '70000'); assert.equal(heldList(c33), '70000');
  const s33 = summary(ADMIN, o33);
  assert.deepEqual([s33.order_state, s33.order_open, s33.balance_cents, s33.held_cents], ['closed', false, 0, 70000]);
  refused(takePayment(OFFICE, o33, 30000, 'ODEP-33002'), 'ORDER_NOT_OPEN', 'a check on a closed order');
  assert.equal(receipts(c33), '1', 'the refused check wrote no receipt');
  pmPrepay(c33, 'ODEP-33003', 30000);
  refused(movePrepay(OFFICE, o33, 30000), 'ORDER_NOT_OPEN', 'prepay onto a closed order');
  assert.equal(entryRows(o33), '1');
  must(releaseDeposit(OFFICE, o33, credit33, 70000, 'ZZ pay the invoice'), 'release the $700');
  must(applyPrepay(ADMIN, credit33, i33, 70000), 'apply the $700');
  const s33b = summary(ADMIN, o33);
  assert.deepEqual([invoiceBalance(i33), s33b.order_state, s33b.order_open, s33b.balance_cents, s33b.held_cents, s33b.paid_other_cents], ['0', 'closed', false, 0, 0, 70000]);
  refused(movePrepay(OFFICE, o33, 30000), 'ORDER_NOT_OPEN', 'prepay onto a closed and paid order');
  console.log('[odep] a closed order (delivered, invoiced, the rest cancelled) takes no payment, held or paid');

  // 33b. Cancel Remaining with the delivery's invoice still a draft: a delivery still to bill, so the order is open
  // (contract rule 5). $1,000 order, $600 delivered, the draft not posted, the rest cancelled: the order is now $600
  // and holds at most the $600 the draft will bill; $1 more goes to prepay. Posted, it is closed; the $600 is
  // released, applied, and the invoice is paid. A deposit taken before stays held whole, above the new total.
  const c33b = customer('c33b'); const o33b = order(c33b, 'o33b', 40, 25);
  const i33b = deliver(o33b, c33b, 24, 'd33b');
  must(rpc(ADMIN, `public.cancel_order('${o33b}', '${ADMIN}', '${key('cancel-rest33b')}')`), 'cancel remaining, draft not posted');
  const s33d = summary(ADMIN, o33b);
  assert.deepEqual([s33d.order_state, s33d.order_total_cents, s33d.balance_cents], ['open', 60000, 60000]);
  const t33b = must(takePayment(OFFICE, o33b, 60100, 'ODEP-33101'), 'a check for the draft');
  assert.deepEqual([t33b.held_cents, t33b.extra_to_prepay_cents], [60000, 100]);
  post(i33b);
  const s33p = summary(ADMIN, o33b);
  assert.deepEqual([s33p.order_state, s33p.held_cents, invoiceBalance(i33b)], ['closed', 60000, '60000']);
  must(releaseDeposit(OFFICE, o33b, t33b.receipt_credit_id, 60000, 'ZZ pay the invoice'), 'release the $600');
  must(applyPrepay(ADMIN, t33b.receipt_credit_id, i33b, 60000), 'apply the $600');
  assert.equal(invoiceBalance(i33b), '0');
  const c33c = customer('c33c'); const o33c = order(c33c, 'o33c', 40, 25);
  must(takePayment(OFFICE, o33c, 100000, 'ODEP-33102'), 'hold $1,000');
  deliver(o33c, c33c, 24, 'd33c');
  must(rpc(ADMIN, `public.cancel_order('${o33c}', '${ADMIN}', '${key('cancel-rest33c')}')`), 'cancel remaining, $1,000 held');
  const s33c = must(rpc(ADMIN, `public.get_order_deposit_summary('${o33c}')`), 'summary');
  assert.deepEqual([s33c.order_total_cents, s33c.held_cents, s33c.balance_cents], [60000, 100000, 0]);
  assert.equal(must(takePayment(OFFICE, o33c, 10000, 'ODEP-33103'), 'a check on it').held_cents, 0, 'nothing more is held');
  console.log('[odep] 33b Cancel Remaining with a draft still to post: open, holds what the draft bills and pays it; closed once posted');

  // 33d. The customer the screen showed. The order's customer was changed after the window opened: take and move
  // are refused and nothing is written; with the customer the order has now, both save.
  const c33x = customer('c33x', ADMIN); const c33y = customer('c33y', ADMIN); const o33d = order(c33x, 'o33d', 40, 25);
  psql(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated; UPDATE public.orders SET customer_id = '${c33y}' WHERE id = '${o33d}'; COMMIT;`);
  assert.equal(scalar(`SELECT customer_id FROM public.orders WHERE id = '${o33d}';`), c33y);
  pmPrepay(c33y, 'ODEP-33201', 20000);
  refused(takeShown(OFFICE, o33d, 10000, 'ODEP-33202', c33x), 'ORDER_CHANGED', 'a check shown as the old customer\'s');
  refused(moveShown(OFFICE, o33d, 10000, c33x), 'ORDER_CHANGED', 'prepay shown as the old customer\'s');
  assert.deepEqual([receipts(c33x), receipts(c33y), entryRows(o33d)], ['0', '1', '0'], 'a refused save wrote something');
  must(takeShown(OFFICE, o33d, 10000, 'ODEP-33202', c33y), 'the customer the order has');
  must(moveShown(OFFICE, o33d, 20000, c33y), 'prepay of the customer the order has');
  console.log('[odep] 33d a payment is saved only for the customer the screen showed');

  // 34. The clerk's note (review MED 14): kept on the hold line. A check that holds nothing (the order is already
  // paid for) keeps only the receipt's own note: the receipt writer takes none.
  const c34 = customer('c34'); const o34 = order(c34, 'o34', 40, 25);
  const take34 = (cents, ref, note) => must(rpc(OFFICE, `public.take_order_payment('${o34}', ${cents}, 'check', ${q(ref)}, ${TODAY}, ${q(note)}, '${OFFICE}', '${key('take34')}', NULL, ${shownNow(o34)})`), `take ${ref}`);
  take34(100000, 'ODEP-34001', 'ZZ dropped off by the grower');
  assert.equal(summary(ADMIN, o34).entries[0].note, 'ZZ dropped off by the grower');
  const t34 = take34(5000, 'ODEP-34002', 'ZZ second note');
  assert.deepEqual([t34.held_cents, t34.extra_to_prepay_cents], [0, 5000]);
  assert.equal(scalar(`SELECT count(*) FROM public.order_deposit_entries WHERE order_id = '${o34}';`), '1');
  assert.equal(scalar(`SELECT COALESCE(notes, '') LIKE '%ZZ second note%' FROM public.prepay_credits WHERE id = '${t34.receipt_credit_id}';`), 'f');
  console.log('[odep] the clerk\'s note is on the hold line; a check that holds nothing keeps the receipt\'s own note');

  // 36. The same move sent again under a NEW key (review round 2, HIGH 2: the reply was lost and the page was
  // reloaded, so its retry key is gone). Refused with the duplicate warning; the same request with the refusal's
  // token goes through; after 7 days it is no longer a repeat. WHO made the first entry does not matter (as for a
  // check): clerk A's move loses its reply, A asks clerk B to do it, and B gets the same warning.
  const c36 = customer('c36'); const o36 = order(c36, 'o36', 40, 25);
  pmPrepay(c36, 'ODEP-36001', 60000);
  const k36 = key('move36');
  must(movePrepay(OFFICE, o36, 10000, k36), 'move $100');
  must(movePrepay(OFFICE, o36, 10000, k36), 'the same key again: the saved answer');
  assert.equal(heldList(c36), '10000');
  const k36b = key('move36b');
  const dup36 = movePrepay(OFFICE, o36, 10000, k36b);
  refused(dup36, 'ORDER_DEPOSIT_DUPLICATE', 'the same move under a new key');
  assert.match(dup36.out, /"kind": "prepay_moved"/); assert.match(dup36.out, /"match_count": 1/); assert.match(dup36.out, /"total_cents": 10000/);
  const token36 = matchToken(dup36);
  assert.ok(token36, `the refusal carries a confirm token\n${dup36.out}`);
  assert.equal(heldList(c36), '10000', 'a refused move holds nothing');
  refused(movePrepay(OFFICE, o36, 10000, k36b, 'feedface'), 'ORDER_DEPOSIT_DUPLICATE', 'a wrong token');
  refused(movePrepay(OFFICE, o36, 10000, key('move36c'), token36), 'ORDER_DEPOSIT_DUPLICATE', 'the token under another key');
  must(movePrepay(OFFICE, o36, 10000, k36b, token36), 'the same request, confirmed');
  assert.equal(heldList(c36), '20000');
  must(movePrepay(OFFICE, o36, 10000, k36b), 'the confirmed save again: the saved answer');
  assert.equal(heldList(c36), '20000');
  // The first key again after its saved answer expired (the review's item 14): a repeat too.
  psql(`SET session_replication_role = replica;
    UPDATE public.idempotency_keys SET expires_at = now() - interval '1 minute' WHERE idempotency_key = '${k36}';
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  refused(movePrepay(OFFICE, o36, 10000, k36), 'ORDER_DEPOSIT_DUPLICATE', 'the first key after its saved answer expired');
  // Another amount is not a repeat.
  must(movePrepay(OFFICE, o36, 5000), 'another amount');
  assert.equal(heldList(c36), '25000');
  // Another person, the same order and amount: the same warning, and their own token lets it through.
  const k36d = key('move36d');
  const dup36d = movePrepay(OFFICE2, o36, 10000, k36d);
  refused(dup36d, 'ORDER_DEPOSIT_DUPLICATE', 'the same move by another office user');
  assert.match(dup36d.out, /"match_count": 2/);
  assert.equal(heldList(c36), '25000', 'a refused move by another person holds nothing');
  refused(movePrepay(ADMIN, o36, 10000, k36d, matchToken(dup36d)), 'ORDER_DEPOSIT_DUPLICATE', 'one person\'s token in another person\'s hands');
  must(movePrepay(OFFICE2, o36, 10000, k36d, matchToken(dup36d)), 'the same move by another office user, confirmed');
  assert.equal(heldList(c36), '35000');
  // Outside the window: the same entries, written 8 days ago.
  psql(`SET session_replication_role = replica;
    UPDATE public.order_deposit_entries SET created_at = created_at - interval '8 days' WHERE order_id = '${o36}';
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  must(movePrepay(OFFICE, o36, 10000), 'the same move 8 days later');
  assert.equal(heldList(c36), '45000'); heldWithinBalance(c36, 'after repeated moves');
  console.log('[odep] the same move under a new key, by the same person or another, is refused until confirmed with the refusal\'s token; not after 7 days');

  // 37. The same for Release: the same payment, order and amount.
  const c37 = customer('c37'); const o37 = order(c37, 'o37', 40, 25);
  const t37 = must(takePayment(OFFICE, o37, 50000, 'ODEP-37001'), 'take $500');
  const t37b = must(takePayment(OFFICE, o37, 20000, 'ODEP-37002'), 'take $200');
  must(releaseDeposit(ADMIN, o37, t37.receipt_credit_id, 10000, 'ZZ wrong amount'), 'release $100');
  const k37 = `'${key('release37')}'`;
  const dup37 = releaseDeposit(ADMIN, o37, t37.receipt_credit_id, 10000, 'ZZ wrong amount', k37);
  refused(dup37, 'ORDER_DEPOSIT_DUPLICATE', 'the same release under a new key');
  assert.match(dup37.out, /"kind": "staff_released"/);
  assert.equal(heldList(c37), '60000', 'a refused release takes nothing off');
  // The confirm step is for the release that was warned about, its reason included.
  refused(releaseDeposit(ADMIN, o37, t37.receipt_credit_id, 10000, 'ZZ another reason', k37, matchToken(dup37)), 'ORDER_DEPOSIT_DUPLICATE', 'the token with another reason');
  assert.equal(heldList(c37), '60000', 'a release confirmed for another reason takes nothing off');
  must(releaseDeposit(ADMIN, o37, t37.receipt_credit_id, 10000, 'ZZ wrong amount', k37, matchToken(dup37)), 'the same release, confirmed');
  assert.equal(heldList(c37), '50000');
  // The same amount off the order's other payment is not a repeat.
  must(releaseDeposit(ADMIN, o37, t37b.receipt_credit_id, 10000, 'ZZ wrong amount'), 'the other payment of the order');
  assert.equal(heldList(c37), '40000');
  psql(`SET session_replication_role = replica;
    UPDATE public.order_deposit_entries SET created_at = created_at - interval '8 days' WHERE order_id = '${o37}';
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  must(releaseDeposit(ADMIN, o37, t37.receipt_credit_id, 10000, 'ZZ wrong amount'), 'the same release 8 days later');
  assert.equal(heldList(c37), '30000'); assert.equal(entrySum(o37, 'staff_released'), '40000');
  console.log('[odep] the same release under a new key is refused until confirmed; another payment of the order, or 8 days later, is not a repeat');

  // 40. A write-off still saving when a check is taken (review round 2, MED 5). $1,000 order, a posted $600
  // invoice; an admin's write-off of the $600 has run and is not committed. The check waits for it and then holds
  // only the $400 the order can still hold.
  const c40 = customer('c40'); const o40 = order(c40, 'o40', 40, 25);
  const i40 = deliver(o40, c40, 24, 'd40'); post(i40);
  const off40 = openSession(ADMIN, `public.apply_write_off('${i40}', 60000, 'ZZ proof write-off', '${ADMIN}', '${key('wo40')}')`);
  await until('the write-off ran and is open', hasRun('apply_write_off'));
  const taker40 = rpcSession(OFFICE, `public.take_order_payment('${o40}', 100000, 'check', 'ODEP-40001', ${TODAY}, NULL, '${OFFICE}', '${key('take40')}', NULL, ${shownNow(o40)})`);
  await until('the check waits for the invoice the write-off holds', waitsOn('take_order_payment', 'apply_write_off', 'public.invoices'));
  off40.end('COMMIT;'); await off40.done;
  must(await taker40.done, 'the check went through');
  assert.equal(invoiceBalance(i40), '0'); assert.equal(heldList(c40), '40000'); assert.equal(freePrepay(c40), '100000');
  // The same for prepay: the move is capped at the $400 once the write-off is in.
  const c40m = customer('c40m'); const o40m = order(c40m, 'o40m', 40, 25);
  const i40m = deliver(o40m, c40m, 24, 'd40m'); post(i40m);
  pmPrepay(c40m, 'ODEP-40101', 100000);
  const off40m = openSession(ADMIN, `public.apply_write_off('${i40m}', 60000, 'ZZ proof write-off', '${ADMIN}', '${key('wo40m')}')`);
  await until('the second write-off ran and is open', hasRun('apply_write_off'));
  const mover40 = rpcSession(OFFICE, `public.move_prepay_to_order('${o40m}', 100000, '${OFFICE}', '${key('move40')}', ${shownNow(o40m)})`);
  await until('the move waits for the invoice the write-off holds', waitsOn('move_prepay_to_order', 'apply_write_off', 'public.invoices'));
  off40m.end('COMMIT;'); await off40m.done;
  refused(await mover40.done, 'ORDER_ALREADY_PAID', 'the move, once the write-off is counted');
  assert.equal(heldList(c40m), '');
  console.log('[odep] a write-off still saving: the check and the move wait for it, then hold no more than the order still needs');

  // 41. The held refusal names each order with its own amount (review round 2, LOW 21). One $1,000 credit: $700
  // held for one order and $300 for another; spending it is refused, and the sentence lists both.
  const c41 = customer('c41'); const o41a = order(c41, 'o41a', 40, 25); const o41b = order(c41, 'o41b', 40, 25);
  const credit41 = pmPrepay(c41, 'ODEP-41001', 100000);
  must(movePrepay(OFFICE, o41a, 70000), 'hold $700'); must(movePrepay(OFFICE, o41b, 30000), 'hold $300');
  const spend41 = rpc(ADMIN, `public.apply_prepay_to_invoice('${credit41}', '${otherInvoice(c41, 'n41')}', 100000, '${ADMIN}', '${key('apply41')}')`);
  refused(spend41, 'ORDER_DEPOSIT_HELD', 'spend a credit held for two orders');
  assert.match(spend41.out, new RegExp(`held for order ODEP-${RUN}-o41a \\(\\$700\\.00 held\\), order ODEP-${RUN}-o41b \\(\\$300\\.00 held\\); \\$0\\.00 would be left on the credit`));
  console.log('[odep] the held refusal lists each order with its own amount');

  // 42. Release, as of a past day (the reader's gap): $1,000 held 9 days ago, $300 of it released 4 days ago.
  const c42 = customer('c42'); const o42 = order(c42, 'o42', 40, 25);
  const t42 = must(takePayment(OFFICE, o42, 100000, 'ODEP-42001'), 'take c42');
  must(releaseDeposit(ADMIN, o42, t42.receipt_credit_id, 30000, 'ZZ proof'), 'release $300');
  psql(`SET session_replication_role = replica;
    UPDATE public.prepay_credits SET created_at = now() - interval '9 days' WHERE customer_id = '${c42}';
    UPDATE public.order_deposit_entries SET entry_date = ${TODAY} - 9, created_at = now() - interval '9 days' WHERE order_id = '${o42}' AND kind = 'hold';
    UPDATE public.order_deposit_entries SET entry_date = ${TODAY} - 4, created_at = now() - interval '4 days' WHERE order_id = '${o42}' AND kind = 'release';
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  assert.deepEqual([`${TODAY} - 10`, `${TODAY} - 9`, `${TODAY} - 5`, `${TODAY} - 4`, TODAY, 'NULL'].map((day) => heldList(c42, day)), ['', '100000', '100000', '70000', '70000', '70000']);
  console.log('[odep] as of a past day: a release counts from the day it was written');

  // 45. A check number with no letter or digit in it (review round 3, HIGH 4). The one-check-one-receipt rule
  // compares check numbers by their letters and digits; one with neither is refused.
  const c45 = customer('c45'); const o45 = order(c45, 'o45', 40, 25);
  for (const bad of ['#', '\u2014', ' - / ']) {
    const r45 = takePayment(OFFICE, o45, 50000, bad);
    refused(r45, 'CHECK_NUMBER_REQUIRED', `the check number ${JSON.stringify(bad)}`);
    assert.match(r45.out, /letters or digits/);
  }
  assert.equal(receipts(c45), '0'); assert.equal(heldList(c45), '');
  must(takePayment(OFFICE, o45, 50000, '#1042'), 'take check #1042');
  refused(takePayment(OFFICE, o45, 50000, '1042'), 'DUPLICATE_CHECK_RECEIPT', 'the same check as 1042');
  assert.equal(receipts(c45), '1'); assert.equal(heldList(c45), '50000');
  console.log('[odep] a check number with no letter or digit is refused; #1042 and 1042 are still the same check');

  // 53. The same check number on one order at another amount (outside review, HIGH). $600.00 on check 1042 was saved,
  // its answer was lost and the page was reloaded: the screen then fills in the $400.00 still to collect, which the
  // receipt writer's rule (same number AND amount) lets through. It is asked about, and says what is held from it.
  const c53 = customer('c53'); const o53 = order(c53, 'o53', 40, 25); const other53 = order(c53, 'o53b', 40, 25);
  const t53 = must(takePayment(OFFICE, o53, 60000, 'ODEP-1042'), 'the first $600.00');
  const k53 = key('take53');
  const dup53 = takePayment(OFFICE2, o53, 40000, 'odep 1042', k53);
  refused(dup53, 'ORDER_DEPOSIT_DUPLICATE: Check ODEP-1042 is already on this order: \\$600\\.00 on [0-9/]+\\. \\$600\\.00 is held from it now', 'the same check at the amount still to collect');
  assert.deepEqual([receipts(c53), heldList(c53), freePrepay(c53)], ['1', '60000', '60000'], 'a question saves nothing');
  const token53 = matchToken(dup53); assert.ok(token53, `the question carries a token\n${dup53.out}`);
  refused(takePayment(OFFICE2, o53, 30000, 'ODEP-1042', key('take53b'), token53), 'ORDER_DEPOSIT_DUPLICATE', 'the token with another amount and key');
  refused(takePayment(OFFICE, o53, 40000, 'ODEP-1042', key('take53c'), token53), 'ORDER_DEPOSIT_DUPLICATE', 'the token in another person\'s hands');
  // It asks, it does not block. The same key again returns the saved answer.
  const yes53 = must(takePayment(OFFICE2, o53, 40000, 'odep 1042', k53, token53), 'confirmed as a second check');
  assert.equal(yes53.held_cents, 40000);
  assert.equal(must(takePayment(OFFICE2, o53, 40000, 'odep 1042', k53), 'the same key again').receipt_credit_id, yes53.receipt_credit_id);
  assert.equal(receipts(c53), '2');
  // Same number AND amount as one of them: the receipt writer asks, once. Its own confirmation is enough.
  const k53d = key('take53d');
  const both53 = takePayment(OFFICE, o53, 40000, 'ODEP-1042', k53d);
  refused(both53, 'DUPLICATE_CHECK_RECEIPT', 'the same number and amount');
  must(takePayment(OFFICE, o53, 40000, 'ODEP-1042', k53d, matchToken(both53)), 'one confirmation saves it');
  // More than one is there: each amount is named, so the clerk can find the check in hand among them.
  refused(takePayment(OFFICE, o53, 10000, 'ODEP-1042'), '\\$400\\.00 on [0-9/]+, \\$600\\.00 on [0-9/]+\\. \\$1,000\\.00 is held from it now', 'every check with that number is named');
  // Another order of the customer has no such check: not asked (one check can pay two orders, as before).
  must(takePayment(OFFICE, other53, 30000, 'ODEP-1042'), 'the same number on another order');
  // Released, the check is still the customer's money: asked, with nothing held now.
  const c53r = customer('c53r'); const o53r = order(c53r, 'o53r', 40, 25);
  const t53r = must(takePayment(OFFICE, o53r, 60000, 'ODEP-1043'), 'take, then release');
  must(releaseDeposit(ADMIN, o53r, t53r.receipt_credit_id, 60000, 'ZZ wrong order'), 'release it');
  refused(takePayment(OFFICE, o53r, 50000, 'ODEP-1043'), 'ORDER_DEPOSIT_DUPLICATE: .* \\$0\\.00 is held from it now', 'a released check');
  // Returned by the bank: the same check can be taken again, at any amount, without a question (case 21: deleted too).
  const c53b = customer('c53b'); const o53b = order(c53b, 'o53bb', 40, 25);
  const t53b = must(takePayment(OFFICE, o53b, 60000, 'ODEP-1044'), 'a check the bank returns');
  must(rpc(ADMIN, `public.record_returned_check(NULL, ${TODAY}, 'ZZ proof NSF', '${ADMIN}', '${key('nsf53')}', '${t53b.receipt_credit_id}')`), 'returned by the bank');
  must(takePayment(OFFICE, o53b, 50000, 'ODEP-1044'), 'taken again after it was returned');
  // Prepay from a check moved onto the order counts as well.
  const c53m = customer('c53m'); const o53m = order(c53m, 'o53m', 40, 25);
  pmPrepay(c53m, 'ODEP-1045', 60000); must(movePrepay(OFFICE, o53m, 60000), 'its prepay moved onto the order');
  refused(takePayment(OFFICE, o53m, 40000, 'ODEP-1045'), 'ORDER_DEPOSIT_DUPLICATE', 'the check whose prepay is on the order');
  // So does what was left over from a check recorded on the Payments page (its number is on the payment, not on the
  // credit), named at the whole check's amount.
  const c53p = customer('c53p'); const o53pi = order(c53p, 'o53pi', 40, 25); const i53p = deliver(o53pi, c53p, 4, 'd53p'); post(i53p);
  const o53p = order(c53p, 'o53p', 40, 25);
  must(rpc(ADMIN, `public.allocate_payment('${c53p}', 60000, 'check', 'ODEP-1046', NULL, ${TODAY}, 'ZZ proof',
    jsonb_build_array(jsonb_build_object('invoice_id', '${i53p}', 'amount_cents', 10000)), '${ADMIN}', '${key('pay53')}')`), 'a $600.00 check on the Payments page, $500.00 left over');
  must(movePrepay(OFFICE, o53p, 50000), 'the leftover moved onto the order');
  refused(takePayment(OFFICE, o53p, 40000, 'ODEP-1046'), 'ORDER_DEPOSIT_DUPLICATE: Check ODEP-1046 is already on this order: \\$600\\.00 on [0-9/]+\\. \\$500\\.00 is held from it now', 'a check recorded on the Payments page');
  // A number an admin corrected later is still found by the number it was entered with.
  const c53e = customer('c53e'); const o53e = order(c53e, 'o53e', 40, 25);
  const t53e = must(takePayment(OFFICE, o53e, 60000, 'ODEP-1047'), 'take, then correct its number');
  must(rpc(ADMIN, `public.edit_prepay_credit('${t53e.receipt_credit_id}', NULL, 'ODEP-1047 First Bank', NULL, NULL, '${ADMIN}', '${key('edit53')}')`), 'correct the number');
  refused(takePayment(OFFICE, o53e, 40000, 'ODEP-1047'), 'ORDER_DEPOSIT_DUPLICATE', 'the number it was entered with');
  assert.equal(t53.held_cents, 60000);
  console.log('[odep] the same check number on one order at another amount is asked about once, says what is held, and can be confirmed');

  // 54. After the third outside review.
  // 54a. A check split into several credits is one check: the question names its whole amount and all that is held of it.
  const c54 = customer('c54'); const o54 = order(c54, 'o54', 40, 25);
  const split54 = must(rpc(ADMIN, `public.create_prepay_check_splits('${c54}', 'ODEP-1054', '[{"label":"A","amount_cents":40000},{"label":"B","amount_cents":20000}]'::jsonb, '${ADMIN}', '${key('pm54')}', 60000)`), 'one $600.00 check, two credits').credit_ids;
  must(movePrepay(OFFICE, o54, 60000), 'both parts moved onto the order');
  refused(takePayment(OFFICE, o54, 10000, 'ODEP-1054'), 'Check ODEP-1054 is already on this order: \\$600\\.00 on [0-9/]+\\. \\$600\\.00 is held from it now', 'a split check');
  // 54b. What is held names each credit: the parts add up to the order's figure, today and as of an earlier day.
  const credits54 = (day = 'NULL') => must(rpc(OFFICE, `(SELECT jsonb_build_object('rows', COALESCE(jsonb_agg(h.credits), '[]'::jsonb)) FROM public.get_order_deposits_held('${c54}', ${day}) h)`), 'held, by credit').rows;
  assert.deepEqual(credits54()[0].map((c) => [c.credit_id, c.held_cents]).sort(), [[split54[0], 40000], [split54[1], 20000]].sort());
  assert.deepEqual(credits54(`${TODAY} - 1`), []);
  must(releaseDeposit(ADMIN, o54, split54[1], 20000, 'ZZ release one part'), 'one part released');
  assert.deepEqual(credits54()[0], [{ credit_id: split54[0], held_cents: 40000 }], 'a credit with nothing held is left out');
  // 54c. The bank returns the whole check, whichever of its parts it is recorded from.
  must(releaseDeposit(ADMIN, o54, split54[0], 40000, 'ZZ release the other'), 'the other part released');
  must(rpc(ADMIN, `public.record_returned_check(NULL, ${TODAY}, 'ZZ proof NSF', '${ADMIN}', '${key('nsf54')}', '${split54[1]}')`), 'returned, from its second part');
  must(takePayment(OFFICE, o54, 10000, 'ODEP-1054'), 'a returned split check can be taken again');
  // 54f. One part's number was corrected since: it is still one check, and all that is held of it is named. Confirmed,
  // it is a second check.
  const c54f = customer('c54f'); const o54f = order(c54f, 'o54f', 40, 25);
  const split54f = must(rpc(ADMIN, `public.create_prepay_check_splits('${c54f}', 'ODEP-1058', '[{"label":"A","amount_cents":30000},{"label":"B","amount_cents":20000}]'::jsonb, '${ADMIN}', '${key('pm54f')}', 50000)`), 'one $500.00 check, two credits').credit_ids;
  must(movePrepay(OFFICE, o54f, 50000), 'both parts moved onto the order');
  must(rpc(ADMIN, `public.edit_prepay_credit('${split54f[0]}', NULL, 'ODEP-1059', NULL, NULL, '${ADMIN}', '${key('edit54f')}')`), 'correct the number of one part');
  const k54f = key('take54f'); const dup54f = takePayment(OFFICE, o54f, 10000, 'ODEP-1059', k54f);
  refused(dup54f, 'Check ODEP-1059 is already on this order: \\$500\\.00 on [0-9/]+\\. \\$500\\.00 is held from it now', 'a split check, one number corrected');
  assert.equal(must(takePayment(OFFICE, o54f, 10000, 'ODEP-1059', k54f, matchToken(dup54f)), 'confirmed as a second check').held_cents, 10000);
  // 54d. A caller that does not say which customer it showed is refused, and nothing is written.
  const c54d = customer('c54d'); const o54d = order(c54d, 'o54d', 40, 25); pmPrepay(c54d, 'ODEP-1055', 20000);
  refused(rpc(OFFICE, `public.take_order_payment('${o54d}', 10000, 'check', 'ODEP-1056', ${TODAY}, NULL, '${OFFICE}', '${key('take54')}')`), 'ORDER_CHANGED', 'a check with no shown customer');
  refused(rpc(OFFICE, `public.move_prepay_to_order('${o54d}', 10000, '${OFFICE}', '${key('move54')}')`), 'ORDER_CHANGED', 'a move with no shown customer');
  assert.deepEqual([receipts(c54d), entryRows(o54d)], ['1', '0']);
  // A save that is already in is answered first, whatever the resend says about the customer.
  const k54d = key('move54d'); must(movePrepay(OFFICE, o54d, 10000, k54d), 'a move that saves');
  must(rpc(OFFICE, `public.move_prepay_to_order('${o54d}', 10000, '${OFFICE}', '${k54d}')`), 'its resend with no shown customer');
  assert.equal(entryRows(o54d), '1');
  // 54e. What was left over from a recorded payment: its credit carries no method or number, so the order's history
  // takes them from the payment.
  const line54 = summary(ADMIN, o53p).entries.find((e) => e.kind === 'hold');
  assert.deepEqual([line54.payment_method, line54.reference], ['check', 'ODEP-1046']);
  console.log('[odep] a split check is one check; held is known per credit; the shown customer is required; a moved leftover keeps its payment\'s method and number');

  // 46. A write-off being reversed on a PAID invoice when a check is taken (take and move lock the order's posted
  // and overdue invoices, not its paid ones). $1,000 order, a posted $600 invoice written off in full (paid): the
  // order can hold $400. An admin's reversal has run and is not committed. The check waits for it all the same, at
  // the ORDER row: the reversal holds that row (its log row names the order) and take locks it before it reads
  // anything. Then the invoice owes $600 again, nothing of it is paid, and the whole $1,000 check is held.
  const c46 = customer('c46'); const o46 = order(c46, 'o46', 40, 25);
  const i46 = deliver(o46, c46, 24, 'd46'); post(i46);
  must(rpc(ADMIN, `public.apply_write_off('${i46}', 60000, 'ZZ proof write-off', '${ADMIN}', '${key('wo46')}')`), 'write off the $600');
  assert.equal(scalar(`SELECT status FROM public.invoices WHERE id = '${i46}';`), 'paid');
  const wo46 = scalar(`SELECT id FROM public.write_offs WHERE invoice_id = '${i46}';`);
  const back46 = openSession(ADMIN, `public.reverse_write_off('${wo46}', 'ZZ proof reversal', '${ADMIN}', '${key('rwo46')}')`);
  await until('the reversal ran and is open', hasRun('reverse_write_off'));
  const taker46 = rpcSession(OFFICE, `public.take_order_payment('${o46}', 100000, 'check', 'ODEP-46001', ${TODAY}, NULL, '${OFFICE}', '${key('take46')}', NULL, ${shownNow(o46)})`);
  await until('the check waits for the order row the reversal holds', waitsOn('take_order_payment', 'reverse_write_off', 'public.orders'));
  back46.end('COMMIT;'); await back46.done;
  must(await taker46.done, 'the check went through');
  assert.equal(invoiceBalance(i46), '60000'); assert.equal(applied(i46), '0'); assert.equal(heldList(c46), '100000'); assert.equal(freePrepay(c46), '100000');
  // The same for prepay: the move waits, then holds the whole $1,000 the order can hold again.
  const c46m = customer('c46m'); const o46m = order(c46m, 'o46m', 40, 25);
  const i46m = deliver(o46m, c46m, 24, 'd46m'); post(i46m);
  pmPrepay(c46m, 'ODEP-46101', 100000);
  must(rpc(ADMIN, `public.apply_write_off('${i46m}', 60000, 'ZZ proof write-off', '${ADMIN}', '${key('wo46m')}')`), 'write off the second $600');
  const wo46m = scalar(`SELECT id FROM public.write_offs WHERE invoice_id = '${i46m}';`);
  const back46m = openSession(ADMIN, `public.reverse_write_off('${wo46m}', 'ZZ proof reversal', '${ADMIN}', '${key('rwo46m')}')`);
  await until('the second reversal ran and is open', hasRun('reverse_write_off'));
  const mover46 = rpcSession(OFFICE, `public.move_prepay_to_order('${o46m}', 100000, '${OFFICE}', '${key('move46')}', ${shownNow(o46m)})`);
  await until('the move waits for the order row the reversal holds', waitsOn('move_prepay_to_order', 'reverse_write_off', 'public.orders'));
  back46m.end('COMMIT;'); await back46m.done;
  must(await mover46.done, 'the move went through');
  assert.equal(invoiceBalance(i46m), '60000'); assert.equal(heldList(c46m), '100000'); assert.equal(freePrepay(c46m), '100000');
  console.log('[odep] a write-off reversal still saving on a paid invoice: the check and the move wait for it, then hold what the order can hold again');

  // 47. Two moves at once onto DIFFERENT orders against one credit (apply review, HIGH 1). $1,000 of prepay, two
  // $1,000 orders. The first move has run and is not committed; the second waits for it and is then refused:
  // what is held never passes the credit. This is how every app call runs (READ COMMITTED).
  const moveCall = (ord, tag) => `public.move_prepay_to_order('${ord}', 100000, '${OFFICE}', '${key(tag)}', ${shownNow(ord)})`;
  const c47 = customer('c47'); const o47a = order(c47, 'o47a', 40, 25); const o47b = order(c47, 'o47b', 40, 25);
  pmPrepay(c47, 'ODEP-47001', 100000);
  const first47 = openSession(OFFICE, moveCall(o47a, 'move47a'));
  await until('the first move to run', hasRun('move_prepay_to_order'));
  const second47 = rpcSession(OFFICE, moveCall(o47b, 'move47b'));
  await until('the second move to wait for the first', isWaiting('move_prepay_to_order'));
  first47.end('COMMIT;'); assert.ok((await first47.done).ok, 'the first move committed');
  refused(await second47.done, 'PREPAY_NOT_ENOUGH', 'the second move, once the first is counted');
  assert.equal(heldList(c47), '100000'); heldWithinBalance(c47, 'after two moves at once');
  console.log('[odep] two moves at once onto two orders, one credit: the second waits, then is refused; held stays within the credit');

  // 48. The same two moves, the second in a transaction that keeps one view of the data from its start (REPEATABLE
  // READ; no app call runs so). Such a transaction cannot count a hold made meanwhile, so the rule that protects
  // held money refuses to vouch for it: the second move is not saved. A check taken that way is not saved either.
  const frozen = (uid, call) => { const s = session(); s.end(`BEGIN ISOLATION LEVEL REPEATABLE READ; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT (${call})::text; COMMIT;`); return s; };
  const c48 = customer('c48'); const o48a = order(c48, 'o48a', 40, 25); const o48b = order(c48, 'o48b', 40, 25);
  pmPrepay(c48, 'ODEP-48001', 100000);
  const first48 = openSession(OFFICE, moveCall(o48a, 'move48a'));
  await until('the first move to run', hasRun('move_prepay_to_order'));
  const second48 = frozen(OFFICE, moveCall(o48b, 'move48b'));
  await until('the second move to wait for the first', isWaiting('move_prepay_to_order'));
  first48.end('COMMIT;'); assert.ok((await first48.done).ok, 'the first move committed');
  const r48 = await second48.done;
  assert.equal(heldList(c48), '100000', 'two moves hold more than the credit has');
  refused(r48, 'ORDER_DEPOSIT_NEEDS_READ_COMMITTED', 'a move in a REPEATABLE READ transaction');
  heldWithinBalance(c48, 'after a REPEATABLE READ move');
  refused(await frozen(OFFICE, `public.take_order_payment('${o48b}', 100000, 'check', 'ODEP-48002', ${TODAY}, NULL, '${OFFICE}', '${key('take48')}', NULL, ${shownNow(o48b)})`).done,
    'NEEDS_READ_COMMITTED', 'a check taken in a REPEATABLE READ transaction');
  assert.equal(heldList(c48), '100000'); assert.equal(freePrepay(c48), '100000');
  console.log('[odep] a REPEATABLE READ move that could not see the first hold is not saved; held stays within the credit');

  // 49. The other side of the same rule: prepay applied to another invoice in such a transaction, while a hold on
  // that credit is being saved. It could not count the hold either, so the apply is not saved.
  const c49 = customer('c49'); const o49 = order(c49, 'o49', 40, 25);
  const credit49 = pmPrepay(c49, 'ODEP-49001', 100000); const other49 = otherInvoice(c49, 'OTHER49');
  const hold49 = openSession(OFFICE, moveCall(o49, 'move49'));
  await until('the move to run', hasRun('move_prepay_to_order'));
  const apply49 = frozen(ADMIN, `public.apply_prepay_to_invoice('${credit49}', '${other49}', 100000, '${ADMIN}', '${key('apply49')}')`);
  await until('the apply to wait for the credit', isWaiting('apply_prepay_to_invoice'));
  hold49.end('COMMIT;'); assert.ok((await hold49.done).ok, 'the move committed');
  const r49 = await apply49.done;
  assert.equal(`${heldList(c49)}|${freePrepay(c49)}|${applied(other49)}`, '100000|100000|0', 'held money was spent on another invoice');
  refused(r49, 'ORDER_DEPOSIT_NEEDS_READ_COMMITTED', 'an apply in a REPEATABLE READ transaction');
  console.log('[odep] a REPEATABLE READ apply that could not see a new hold is not saved; the held money is still there');

  // 50. The three writers decide from the signed-in user's role and hold that decision: a change of that user's
  // role waits until the save has committed. An Office user's check has run and is not committed.
  const c50 = customer('c50'); const o50 = order(c50, 'o50', 40, 25);
  const taker50 = openSession(OFFICE2, `public.take_order_payment('${o50}', 100000, 'check', 'ODEP-50001', ${TODAY}, NULL, '${OFFICE2}', '${key('take50')}', NULL, ${shownNow(o50)})`);
  await until('the check to run and stay open', hasRun('take_order_payment'));
  const demote50 = session(); let role50 = null;
  demote50.end(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated;\nUPDATE public.profiles SET role = 'sales_rep' WHERE id = '${OFFICE2}';\nCOMMIT;`);
  demote50.done.then(() => { role50 ??= 'ran at once'; });
  await until('the role change to wait or run', () => {
    if (!role50 && sessions(`wait_event_type = 'Lock' AND query LIKE 'UPDATE public.profiles SET role%'`)) role50 = 'waits';
    return role50;
  });
  assert.equal(role50, 'waits', 'a role change while that user\'s check is saving');
  taker50.end('COMMIT;'); assert.ok((await taker50.done).ok, 'the check committed');
  const d50 = await demote50.done;
  assert.ok(d50.ok, `the role change went through once the check had committed:\n${d50.out}`);
  assert.equal(scalar(`SELECT role FROM public.profiles WHERE id = '${OFFICE2}';`), 'sales_rep');
  assert.equal(heldList(c50), '100000');
  psql(`SET session_replication_role = replica; UPDATE public.profiles SET role = 'office' WHERE id = '${OFFICE2}'; SET session_replication_role = origin;`, { user: 'supabase_admin' });
  console.log('[odep] a role change waits for a save that has read that user\'s role');

  // F3 (51). Who releases, and what a release writes: an active admin or Office user; one ledger row and one audit
  // row, by the same person and for the same reason. A sales rep, a driver and an inactive admin are refused, and a
  // refused release writes to neither table.
  const c51 = customer('c51'); const o51 = order(c51, 'o51', 40, 25);
  const credit51 = must(takePayment(OFFICE, o51, 100000, 'ODEP-51001'), 'take c51').receipt_credit_id;
  const rows51 = () => scalar(`SELECT (SELECT count(*) FROM public.order_deposit_entries) || '|' || (SELECT count(*) FROM public.financial_audit_log);`);
  const [ledger51, audit51] = rows51().split('|').map(Number);
  for (const who of [REP, DRIVER, INACTIVE]) {
    refused(releaseDeposit(who, o51, credit51, 40000, 'ZZ wrong order'), 'INSUFFICIENT_ROLE', 'a release by someone who is not an active admin or Office user');
  }
  assert.equal(rows51(), `${ledger51}|${audit51}`, 'a refused release wrote a ledger or an audit row');
  const written51 = (who, note) => [scalar(`SELECT created_by || '|' || reason || '|' || note || '|' || amount_cents FROM public.order_deposit_entries
      WHERE order_id = '${o51}' AND kind = 'release' AND created_by = '${who}';`),
    scalar(`SELECT actor_user_id || '|' || (new_values ->> 'reason') || '|' || (new_values ->> 'note') || '|' || (new_values ->> 'released_cents')
      FROM public.financial_audit_log WHERE entity_type = 'order' AND entity_id = '${o51}' AND new_values ? 'released_cents' AND actor_user_id = '${who}';`)];
  must(releaseDeposit(OFFICE, o51, credit51, 40000, 'ZZ wrong order'), 'Office releases $400');
  assert.equal(rows51(), `${ledger51 + 1}|${audit51 + 1}`, 'a release writes one ledger row and one audit row');
  assert.deepEqual(written51(OFFICE), Array(2).fill(`${OFFICE}|staff_released|ZZ wrong order|40000`), 'Office: the ledger row and the audit row say the same');
  must(releaseDeposit(ADMIN, o51, credit51, 30000, 'ZZ wrong amount'), 'an admin releases $300');
  assert.equal(rows51(), `${ledger51 + 2}|${audit51 + 2}`);
  assert.deepEqual(written51(ADMIN), Array(2).fill(`${ADMIN}|staff_released|ZZ wrong amount|30000`), 'admin: the ledger row and the audit row say the same');
  assert.equal(heldList(c51), '30000');
  console.log('[odep] F3 admin and Office release by hand: one ledger row and one audit row, same person and reason; rep, driver and inactive are refused and write neither');

  // F8. An order with deposit history keeps its customer (security review of the fallback, HIGH 1). cf8a is not
  // the rep's customer, cf8b is. Before any deposit an admin can move the order (and back). Once a check is held,
  // the move is refused and nothing changes; the hold can be released (one ledger row and one audit row: F3); and
  // after everything was released it is still refused: the history stays with its customer. That is the rule.
  const cf8a = customer('cf8a', ADMIN); const cf8b = customer('cf8b');
  const of8 = order(cf8a, 'of8', 40, 25);
  const asUser = (uid, sql) => {
    const r = psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`, { allowFailure: true });
    return { ok: r.status === 0, out: `${r.stdout}\n${r.stderr}` };
  };
  const moveOrder = (ord, cust) => asUser(ADMIN, `UPDATE public.orders SET customer_id = '${cust}' WHERE id = '${ord}';`);
  const orderCustomer = (ord) => scalar(`SELECT customer_id FROM public.orders WHERE id = '${ord}';`);
  const mv8 = moveOrder(of8, cf8b);
  assert.ok(mv8.ok, `an order with no deposit moves to another customer:\n${mv8.out}`); assert.equal(orderCustomer(of8), cf8b);
  assert.ok(moveOrder(of8, cf8a).ok, 'and back'); assert.equal(orderCustomer(of8), cf8a);
  const creditF8 = must(takePayment(OFFICE, of8, 100000, 'ODEP-F8001'), 'take cf8a').receipt_credit_id;
  refused(moveOrder(of8, cf8b), 'ORDER_HAS_DEPOSITS', 'move an order that holds money to another customer');
  assert.deepEqual([orderCustomer(of8), heldList(cf8a), heldList(cf8b), entryRows(of8)], [cf8a, '100000', '', '1'], 'a refused move changed something');
  assert.ok(moveOrder(of8, cf8a).ok, 'an update that does not change the customer is not refused');
  // Who reads the order's payments: people who may read ITS customer. The rep may read cf8b only.
  refused(rpc(REP, `public.get_order_deposit_summary('${of8}')`), 'NOT_AUTHORIZED', 'a rep who cannot read the order\'s customer reads its payments');
  assert.equal(summary(ADMIN, of8).entries[0].reference, 'ODEP-F8001');
  must(releaseDeposit(OFFICE, of8, creditF8, 100000, 'ZZ wrong customer'), 'release the hold on the untouched order');
  assert.deepEqual([heldList(cf8a), freePrepay(cf8a), entrySum(of8, 'staff_released'), entryRows(of8)], ['', '100000', '100000', '2']);
  refused(moveOrder(of8, cf8b), 'ORDER_HAS_DEPOSITS', 'move an order whose hold was fully released');
  assert.equal(orderCustomer(of8), cf8a);
  console.log('[odep] F8 an order with deposit history keeps its customer: moved before any deposit, refused while held and after a full release; the other customer\'s rep reads nothing');
  // F8b. The two neighbours of that question, as they are today. A prepay credit cannot change customer: no app
  // role may write that column. A deleted order does not strand its hold: an order is deleted only once it is
  // cancelled (the existing rule), and cancelled then soft-deleted it still shows what it holds and the hold can
  // be released; the row itself cannot be removed while entries name it.
  assert.equal(scalar("SELECT bool_or(has_column_privilege(r, 'public.prepay_credits', 'customer_id', 'UPDATE')) FROM unnest(ARRAY['anon', 'authenticated']) r;"), 'f');
  const cf8c = customer('cf8c'); const of8c = order(cf8c, 'of8c', 40, 25);
  const creditF8c = must(takePayment(OFFICE, of8c, 100000, 'ODEP-F8101'), 'take cf8c').receipt_credit_id;
  const softDelete8 = () => asUser(ADMIN, `UPDATE public.orders SET deleted_at = now() WHERE id = '${of8c}';`);
  refused(softDelete8(), 'ORDER_MUST_BE_TERMINAL_BEFORE_DELETE', 'soft-delete an order that is not cancelled');
  must(rpc(ADMIN, `public.cancel_order('${of8c}', '${ADMIN}', '${key('cancel-f8c')}')`), 'cancel the order');
  const del8 = softDelete8();
  assert.ok(del8.ok, `soft-delete a cancelled order that holds money:\n${del8.out}`);
  assert.notEqual(scalar(`SELECT deleted_at IS NOT NULL FROM public.orders WHERE id = '${of8c}';`), 'f');
  const sf8c = summary(ADMIN, of8c);
  assert.deepEqual([sf8c.order_state, sf8c.order_open, sf8c.held_cents, heldList(cf8c)], ['deleted', false, 100000, '100000']);
  const hard8 = psql(`DELETE FROM public.orders WHERE id = '${of8c}';`, { allowFailure: true });
  assert.ok(hard8.status !== 0 && /violates foreign key constraint/.test(hard8.stderr), `remove the row of an order with entries: expected a refusal\n${hard8.stderr}`);
  // Whichever table refuses first, the entries' own link to the order refuses too (ON DELETE RESTRICT).
  assert.equal(scalar("SELECT confdeltype FROM pg_constraint WHERE conrelid = 'public.order_deposit_entries'::regclass AND confrelid = 'public.orders'::regclass AND contype = 'f';"), 'r');
  must(releaseDeposit(OFFICE, of8c, creditF8c, 100000, 'ZZ order deleted'), 'release the hold of a deleted order');
  assert.deepEqual([heldList(cf8c), freePrepay(cf8c)], ['', '100000']);
  console.log('[odep] F8b no app role can move a prepay credit to another customer; a cancelled and deleted order still shows its hold and it can be released; its row cannot be removed');

  // F9. A closed order takes no money, also while its posted invoice still owes. $1,000 order, $400 held;
  // all of it delivered and posted: the order is closed and the invoice owes $1,000. A $600 check and a $600 move
  // are refused and nothing is written (the money for a posted invoice is recorded on the invoice); the $400 can
  // still be released. A cancelled order says so in the same refusal.
  const cf9 = customer('cf9'); const of9 = order(cf9, 'of9', 40, 25);
  const creditF9 = must(takePayment(OFFICE, of9, 40000, 'ODEP-F9001'), 'take $400').receipt_credit_id;
  const if9 = deliver(of9, cf9, 40, 'df9'); post(if9);
  pmPrepay(cf9, 'ODEP-F9003', 60000);
  const sf9 = summary(ADMIN, of9);
  assert.deepEqual([sf9.order_state, sf9.order_open, sf9.balance_cents, sf9.held_cents, invoiceBalance(if9)], ['closed', false, 0, 40000, '100000'], 'a closed order whose invoice owes');
  const writtenF9 = () => [entryRows(of9), receipts(cf9), heldList(cf9), freePrepay(cf9)].join('|');
  const beforeF9 = writtenF9();
  const takeF9 = takePayment(OFFICE, of9, 60000, 'ODEP-F9002');
  refused(takeF9, 'ORDER_NOT_OPEN', 'a check on a closed order whose invoice owes');
  assert.match(takeF9.out, new RegExp(`ORDER_NOT_OPEN: order ODEP-${RUN}-of9 is closed and cannot take a payment`));
  const moveF9 = movePrepay(OFFICE, of9, 60000);
  refused(moveF9, 'ORDER_NOT_OPEN', 'prepay onto a closed order whose invoice owes');
  assert.match(moveF9.out, new RegExp(`ORDER_NOT_OPEN: order ODEP-${RUN}-of9 is closed and cannot take a payment`));
  assert.equal(writtenF9(), beforeF9, 'a refused check or move wrote something');
  must(releaseDeposit(OFFICE, of9, creditF9, 40000, 'ZZ pay the invoice'), 'release what a closed order holds');
  assert.deepEqual([heldList(cf9), entrySum(of9, 'staff_released')], ['', '40000']);
  const of9c = order(cf9, 'of9c', 40, 25);
  must(rpc(ADMIN, `public.cancel_order('${of9c}', '${ADMIN}', '${key('cancel-f9')}')`), 'cancel an order');
  const takeF9c = takePayment(OFFICE, of9c, 10000, 'ODEP-F9004');
  refused(takeF9c, 'ORDER_NOT_OPEN', 'a check on a cancelled order');
  assert.match(takeF9c.out, new RegExp(`ORDER_NOT_OPEN: order ODEP-${RUN}-of9c is cancelled and cannot take a payment`));
  refused(movePrepay(OFFICE, of9c, 10000), 'ORDER_NOT_OPEN', 'prepay onto a cancelled order');
  console.log('[odep] F9 a closed order takes no check and no prepay while its invoice owes, and nothing is written; what it holds is still released; a cancelled order the same');
  // F9b. An order with a delivery still to bill is open and takes a payment. All 40 gal delivered; the draft is
  // lowered to 24 gal ($600) and posted, so 16 gal are still to be billed (Bill the rest).
  const cf9p = customer('cf9p'); const of9p = order(cf9p, 'of9p', 40, 25);
  const if9p = deliver(of9p, cf9p, 40, 'df9p');
  const linesF9p = scalar(`SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
    'description', ii.description, 'quantity', 24, 'unit_price_cents', 2500, 'extended_cents', 60000,
    'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))::text FROM public.invoice_items ii WHERE ii.invoice_id = '${if9p}';`);
  must(rpc(ADMIN, `public.save_invoice(jsonb_build_object('id', '${if9p}', 'customer_id', '${cf9p}', 'invoice_type', 'chemical_sale'),
    ${q(linesF9p)}::jsonb, '${key('short-f9p')}')`), 'lower the draft to 24 gal');
  post(if9p);
  const sf9p = summary(ADMIN, of9p);
  assert.deepEqual([sf9p.order_state, sf9p.order_open, sf9p.balance_cents, invoiceBalance(if9p)], ['open', true, 100000, '60000'], 'a delivery with units on no invoice keeps the order open');
  assert.equal(must(takePayment(OFFICE, of9p, 40000, 'ODEP-F9101'), 'a check on an open order with a partly billed delivery').held_cents, 40000);
  assert.equal(heldList(cf9p), '40000');
  console.log('[odep] F9b an order with a delivery still to bill is open and takes a payment');

  // F10. A change of an order's customer in a transaction that keeps one view of the data from its start
  // (REPEATABLE READ; no app call runs so) cannot see a hold made since it began (security review 2 of the
  // fallback, HIGH 1). Such a change is not saved, with deposits or without: the order keeps its customer and
  // its hold. At READ COMMITTED an order with no deposit still moves.
  const cf10a = customer('cf10a', ADMIN); const cf10b = customer('cf10b'); const of10 = order(cf10a, 'of10', 40, 25);
  const changeSql = (ord, cust) => `UPDATE public.orders SET customer_id = '${cust}' WHERE id = '${ord}';`;
  const asAdmin = (level = 'READ COMMITTED') => `BEGIN ISOLATION LEVEL ${level}; ${claims(ADMIN)} SET LOCAL ROLE authenticated;`;
  const frozen10 = session();
  frozen10.send(`${asAdmin('REPEATABLE READ')}\nSELECT 'odep-f10-view', count(*) FROM public.orders WHERE id = '${of10}';`);
  await until('the REPEATABLE READ transaction to take its view', () => sessions("state = 'idle in transaction' AND query LIKE '%odep-f10-view%'"));
  must(takePayment(OFFICE, of10, 100000, 'ODEP-F1001'), 'a check held after that view was taken');
  frozen10.end(`${changeSql(of10, cf10b)}\nCOMMIT;`);
  const r10 = await frozen10.done;
  assert.deepEqual([orderCustomer(of10), heldList(cf10a), heldList(cf10b)], [cf10a, '100000', ''], 'an order that holds money moved to another customer');
  refused(r10, 'ORDER_DEPOSIT_NEEDS_READ_COMMITTED', 'a customer change in a REPEATABLE READ transaction');
  const of10n = order(cf10a, 'of10n', 40, 25);
  for (const level of ['REPEATABLE READ', 'SERIALIZABLE']) {
    const s10 = session(); s10.end(`${asAdmin(level)}\n${changeSql(of10n, cf10b)}\nCOMMIT;`);
    refused(await s10.done, 'ORDER_DEPOSIT_NEEDS_READ_COMMITTED', `a ${level} customer change of an order with no deposit`);
  }
  assert.equal(orderCustomer(of10n), cf10a);
  assert.ok(moveOrder(of10n, cf10b).ok, 'READ COMMITTED: an order with no deposit still moves'); assert.equal(orderCustomer(of10n), cf10b);
  console.log('[odep] F10 a customer change outside READ COMMITTED is not saved, with deposits or without: a REPEATABLE READ change that could not see a new hold leaves the order and its hold with their customer');

  // F11. Two releases of one hold at once, the second in a REPEATABLE READ transaction (HIGH 2). It cannot see the
  // first, so it is not saved: the ledger never releases more than was held, and no audit row is written from the
  // old figure. $1,000 held; $700 is being released; a $600 release arrives.
  const cf11 = customer('cf11'); const of11 = order(cf11, 'of11', 40, 25);
  const creditF11 = must(takePayment(OFFICE, of11, 100000, 'ODEP-F1101'), 'take cf11').receipt_credit_id;
  const releaseCall = (cents, tag) => `public.release_order_deposit('${of11}', '${creditF11}', ${cents}, 'ZZ two at once', '${OFFICE}', '${key(tag)}')`;
  const audit11 = () => scalar(`SELECT count(*) || '|' || COALESCE(string_agg((old_values ->> 'held_cents') || '>' || (new_values ->> 'held_cents'), ',' ORDER BY (new_values ->> 'held_cents')::bigint DESC), '')
    FROM public.financial_audit_log WHERE entity_type = 'order' AND entity_id = '${of11}' AND new_values ? 'released_cents';`);
  const first11 = openSession(OFFICE, releaseCall(70000, 'rel11a'));
  await until('the first release to run', hasRun('release_order_deposit'));
  const second11 = frozen(OFFICE, releaseCall(60000, 'rel11b'));
  await until('the second release to wait for the first', isWaiting('release_order_deposit'));
  first11.end('COMMIT;'); assert.ok((await first11.done).ok, 'the first release committed');
  const r11 = await second11.done;
  assert.deepEqual([entrySum(of11, 'staff_released'), heldList(cf11), audit11()], ['70000', '30000', '1|100000>30000'],
    'two releases took more than was held, or an audit row was written from an old figure');
  refused(r11, 'ORDER_DEPOSIT_NEEDS_READ_COMMITTED', 'a release in a REPEATABLE READ transaction');
  must(releaseDeposit(OFFICE, of11, creditF11, 30000, 'ZZ the rest'), 'READ COMMITTED: the rest is released');
  assert.deepEqual([heldList(cf11), audit11()], ['', '2|100000>30000,30000>0']);
  console.log('[odep] F11 a REPEATABLE READ release that could not see the first is not saved: one ledger row and one audit row, $300 still held');

  // F12. At READ COMMITTED, as the app runs, a hold and a change of the order's customer wait for each other and
  // the later one is refused, in both orders of arrival. First through Use prepay, then with the hold written
  // straight to the ledger by the table's owner (no function around it): the ledger itself keeps the rule.
  const cf12a = customer('cf12a', ADMIN); const cf12b = customer('cf12b');
  const creditF12 = pmPrepay(cf12a, 'ODEP-F1201', 300000);
  const changing = "query LIKE '%UPDATE public.orders SET customer_id%'";
  const writing = "query LIKE '%INSERT INTO public.order_deposit_entries%'";
  const holdSql = (ord) => `INSERT INTO public.order_deposit_entries (customer_id, order_id, prepay_credit_id, kind, reason, amount_cents, entry_date) VALUES ('${cf12a}', '${ord}', '${creditF12}', 'hold', 'prepay_moved', 50000, ${TODAY});`;
  // (i) A hold is being saved; the change arrives, waits for it, then sees it.
  const of12i = order(cf12a, 'of12i', 40, 25);
  const hold12i = openSession(OFFICE, moveCall(of12i, 'move12i'));
  await until('the move to run', hasRun('move_prepay_to_order'));
  const change12i = session(); change12i.end(`${asAdmin()}\n${changeSql(of12i, cf12b)}\nCOMMIT;`);
  await until('the change to wait for the hold', () => sessions(`wait_event_type = 'Lock' AND ${changing}`));
  hold12i.end('COMMIT;'); assert.ok((await hold12i.done).ok, 'the move committed');
  refused(await change12i.done, 'ORDER_HAS_DEPOSITS', 'a customer change that waited for a hold');
  assert.deepEqual([orderCustomer(of12i), heldList(cf12a), heldList(cf12b)], [cf12a, '100000', '']);
  // (ii) The change is being saved; a move arrives, waits for it, then finds the order is another customer's.
  const of12ii = order(cf12a, 'of12ii', 40, 25);
  const change12ii = session(); change12ii.send(`${asAdmin()}\n${changeSql(of12ii, cf12b)}`);
  await until('the change to run', () => sessions(`state = 'idle in transaction' AND ${changing}`));
  const hold12ii = rpcSession(OFFICE, moveCall(of12ii, 'move12ii'));
  await until('the move to wait for the change', waitsOn('move_prepay_to_order', 'UPDATE public.orders SET customer_id', 'public.orders'));
  change12ii.end('COMMIT;'); assert.ok((await change12ii.done).ok, 'the change committed');
  refused(await hold12ii.done, 'ORDER_CHANGED', 'a move that waited for a customer change');
  assert.deepEqual([orderCustomer(of12ii), entryRows(of12ii), heldList(cf12a), heldList(cf12b)], [cf12b, '0', '100000', '']);
  // (iii) The same arrival with the hold written straight to the ledger: it waits, then the ledger's own
  // same-customer check refuses the new customer's order with the old customer's credit.
  const of12iii = order(cf12a, 'of12iii', 40, 25);
  const change12iii = session(); change12iii.send(`${asAdmin()}\n${changeSql(of12iii, cf12b)}`);
  await until('the change to run', () => sessions(`state = 'idle in transaction' AND ${changing}`));
  const hold12iii = session(); hold12iii.end(holdSql(of12iii));
  await until('the ledger hold to wait for the change', () => sessions(`wait_event_type = 'Lock' AND ${writing}`));
  change12iii.end('COMMIT;'); assert.ok((await change12iii.done).ok, 'the change committed');
  refused(await hold12iii.done, 'ORDER_DEPOSIT_CUSTOMER_MISMATCH: the order is not this customer', 'a ledger hold that waited for a customer change');
  assert.deepEqual([orderCustomer(of12iii), entryRows(of12iii)], [cf12b, '0']);
  // (iv) And the first arrival: a ledger hold is being saved; the change waits for it, then sees it.
  const of12iv = order(cf12a, 'of12iv', 40, 25);
  const hold12iv = session(); hold12iv.send(`BEGIN;\n${holdSql(of12iv)}`);
  await until('the ledger hold to run', () => sessions(`state = 'idle in transaction' AND ${writing}`));
  const change12iv = session(); change12iv.end(`${asAdmin()}\n${changeSql(of12iv, cf12b)}\nCOMMIT;`);
  await until('the change to wait for the ledger hold', () => sessions(`wait_event_type = 'Lock' AND ${changing}`));
  hold12iv.end('COMMIT;'); assert.ok((await hold12iv.done).ok, 'the ledger hold committed');
  refused(await change12iv.done, 'ORDER_HAS_DEPOSITS', 'a customer change that waited for a ledger hold');
  assert.deepEqual([orderCustomer(of12iv), heldList(cf12a), heldList(cf12b)], [cf12a, '100000,50000', '']);
  heldWithinBalance(cf12a, 'after the four arrivals');
  console.log('[odep] F12 at READ COMMITTED a hold and a customer change wait for each other and the later one is refused, both ways: ORDER_HAS_DEPOSITS for the change, ORDER_CHANGED (Use prepay) or ORDER_DEPOSIT_CUSTOMER_MISMATCH (the ledger itself) for the hold');

  // F13. The held refusal gives the orders and amounts only to someone who may read that customer's deposits
  // (HIGH 3). Apply Prepay admits any active sales rep. The customer's own rep is told which order and how much;
  // a rep the customer's commission split does not name is refused the same, in one plain sentence; so is a
  // change made with no signed-in user.
  const cf13 = customer('cf13'); const of13 = order(cf13, 'of13', 40, 25);
  const creditF13 = must(takePayment(OFFICE, of13, 100000, 'ODEP-F1301'), 'take cf13').receipt_credit_id;
  const other13 = otherInvoice(cf13, 'OTHERF13');
  const told13 = /ORDER_DEPOSIT_HELD: Some of this prepay is held for orders\. Ask the office\./;
  const leak13 = /of13|held for order |\$\d|ODEP-F1301|would be left/;
  const own13 = applyPrepay(REP, creditF13, other13, 40000);
  refused(own13, 'ORDER_DEPOSIT_HELD', 'the customer\'s own rep spends held prepay');
  assert.match(own13.out, new RegExp(`ORDER_DEPOSIT_HELD: this prepay is held for order ODEP-${RUN}-of13 \\(\\$1,000\\.00 held\\); \\$600\\.00 would be left on the credit`));
  const out13 = applyPrepay(REP2, creditF13, other13, 40000);
  refused(out13, 'ORDER_DEPOSIT_HELD', 'a rep outside the split spends held prepay');
  assert.doesNotMatch(out13.out, leak13, `the refusal told a rep outside the split which order or how much\n${out13.out}`);
  assert.match(out13.out, told13);
  const none13 = psql(`UPDATE public.prepay_credits SET balance_cents = balance_cents - 40000 WHERE id = '${creditF13}';`, { allowFailure: true });
  assert.ok(none13.status !== 0 && told13.test(none13.stderr) && !leak13.test(none13.stderr), `a change with no signed-in user: expected the plain refusal\n${none13.stderr}`);
  assert.deepEqual([heldList(cf13), freePrepay(cf13), applied(other13)], ['100000', '100000', '0']);
  console.log('[odep] F13 the held refusal names the order and amount to the customer\'s own rep; a rep outside the split and a change with no signed-in user get one plain sentence');

  // F14. A refund is a choice, so it is a spend like any other and is refused while the money is held (the
  // reader's run, MED R1). An older $1,000 credit held in full for an order, a newer $1,000 credit free. A $500
  // refund with no credit picked draws oldest first, so it would take held money: refused, nothing changes, and
  // the sentence says what to do. With the free credit picked it passes. Refunding everything is refused. After a
  // release by hand the released part can be refunded. A hold ends without a person only for a returned check
  // (F6, and below for one credit held for two orders: both holds are released) or a voided payment (case 15).
  const cf14 = customer('cf14'); const of14 = order(cf14, 'of14', 40, 25);
  const heldF14 = must(takePayment(OFFICE, of14, 100000, 'ODEP-F1401'), 'take cf14').receipt_credit_id;
  const freeF14 = pmPrepay(cf14, 'ODEP-F1402', 100000);
  const refund14 = (cents, ref, credit = null) => rpc(ADMIN, `public.record_outside_refund('${cf14}', ${cents}, ${TODAY}, ${q(ref)}, 'ZZ proof refund',
    ${credit ? `'${credit}'` : 'NULL'}, '${ADMIN}', '${key('refund')}', false)`);
  const state14 = () => [heldList(cf14), entryRows(of14), scalar(`SELECT string_agg(balance_cents::text, '|' ORDER BY created_at, id) FROM public.prepay_credits WHERE customer_id = '${cf14}';`),
    scalar(`SELECT count(*) FROM public.money_reversals WHERE customer_id = '${cf14}';`)];
  const no14 = refund14(50000, 'ODEP-R1');
  refused(no14, 'ORDER_DEPOSIT_HELD', 'a refund with no credit picked that would take held money');
  assert.match(no14.out, new RegExp(`ORDER_DEPOSIT_HELD: this prepay is held for order ODEP-${RUN}-of14 \\(\\$1,000\\.00 held\\); \\$500\\.00 would be left on the credit\\. Release it on the order first, or pick another credit\\.`));
  assert.deepEqual(state14(), ['100000', '1', '100000|100000', '0'], 'a refused refund changed something');
  must(refund14(50000, 'ODEP-R2', freeF14), 'a refund with the free credit picked');
  assert.deepEqual(state14(), ['100000', '1', '100000|50000', '1']);
  refused(refund14(150000, 'ODEP-R3'), 'ORDER_DEPOSIT_HELD', 'refund everything the customer has, the held credit included');
  refused(refund14(1, 'ODEP-R4', heldF14), 'ORDER_DEPOSIT_HELD', 'refund one cent of the held credit');
  assert.deepEqual(state14(), ['100000', '1', '100000|50000', '1']);
  must(releaseDeposit(OFFICE, of14, heldF14, 40000, 'ZZ refund part'), 'release $400 by hand');
  must(refund14(40000, 'ODEP-R5', heldF14), 'a refund after a release by hand');
  refused(refund14(1, 'ODEP-R6', heldF14), 'ORDER_DEPOSIT_HELD', 'one cent past what was released');
  assert.deepEqual(state14(), ['60000', '2', '60000|50000', '2']); heldWithinBalance(cf14, 'after the refunds');
  // One credit held for two orders, and its check is returned: both holds are released.
  const of14a = order(cf14, 'of14a', 40, 25); const of14b = order(cf14, 'of14b', 40, 25);
  const twoF14 = pmPrepay(cf14, 'ODEP-F1403', 100000);
  must(refund14(50000, 'ODEP-R7', freeF14), 'refund the rest of the free credit');
  must(movePrepay(OFFICE, of14a, 70000), 'hold $700'); must(movePrepay(OFFICE, of14b, 30000), 'hold $300');
  assert.deepEqual([heldList(cf14), freePrepay(cf14)], ['60000,70000,30000', '160000']);
  must(returned(twoF14, 'nsf-f14'), 'returned check on a credit held for two orders');
  assert.deepEqual([heldList(cf14), entrySum(of14a, 'check_returned'), entrySum(of14b, 'check_returned'), entrySum(of14, 'check_returned')], ['60000', '70000', '30000', '0']);
  heldWithinBalance(cf14, 'after the returned check');
  console.log('[odep] F14 a refund that would take held money is refused and changes nothing; with the free credit picked, and after a release by hand, it passes; a returned check on a credit held for two orders releases both');

  // F15. An order billed to more than one payer (Bill Split; the reader's run, MED R2). A $1,000 order of customer
  // A; an invoice of that order bills $400 to payer B. A never owes that part and A's prepay could not pay it, so
  // the order can hold $600 of A's money, whether B has paid or not; B's payment is not shown as paid on A's order.
  // A Bill Split sale, 60 / 40, delivered in full: the delivery drafts A's invoice for $600 and B's for $400. B's
  // invoice is never A's to pay: one reading leaves it out, the other takes its total off the order's value. Both give $600.
  const splitCard = (ord, main, other, pct = 40) => psql(`BEGIN; ${claims(ADMIN)} INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents) SELECT '${ord}', c.id, c.farm_name, CASE WHEN c.id = '${main}' THEN ${100 - pct} ELSE ${pct} END, 0 FROM public.customers c WHERE c.id IN ('${main}', '${other}'); COMMIT;`);
  const otherPayerInvoice = (ord, other) => scalar(`SELECT id || '|' || total_amount_cents FROM public.invoices WHERE order_id = '${ord}' AND customer_id = '${other}' AND deleted_at IS NULL;`).split('|');
  const cf15 = customer('cf15'); const cf15b = customer('cf15b', ADMIN); const of15 = order(cf15, 'of15', 40, 25);
  splitCard(of15, cf15, cf15b); deliver(of15, cf15, 40, 'df15');
  const [splitF15, billedF15] = otherPayerInvoice(of15, cf15b);
  assert.equal(billedF15, '40000', 'the fixture: the other payer is billed $400');
  const figures15 = () => { const s = must(rpc(ADMIN, `public.get_order_deposit_summary('${of15}')`), 'summary of15'); return [s.order_total_cents, s.held_cents, s.paid_other_cents, s.balance_cents]; };
  assert.deepEqual(figures15(), [100000, 0, 0, 60000], 'the order can hold what another payer is billed');
  // B's invoice is marked paid by a fixture: a split's invoices post together (GROUP_POST_REQUIRED), and posting them
  // all would close this fully delivered order. A's stays a draft here, so the order is open.
  psql(`SET session_replication_role = replica; UPDATE public.invoices SET paid_amount_cents = 40000, status = 'paid', posted_at = now(), posted_by = '${ADMIN}' WHERE id = '${splitF15}'; SET session_replication_role = origin;`, { user: 'supabase_admin' });
  assert.equal(invoiceBalance(splitF15), '0');
  assert.deepEqual(figures15(), [100000, 0, 0, 60000], 'another payer\'s payment is shown as paid on this customer\'s order');
  const tf15 = must(takePayment(OFFICE, of15, 100000, 'ODEP-F1502'), 'a $1,000 check on an order that bills $400 to another payer');
  assert.deepEqual([tf15.held_cents, tf15.extra_to_prepay_cents, heldList(cf15), freePrepay(cf15)], [60000, 40000, '60000', '100000']);
  assert.deepEqual(figures15(), [100000, 60000, 0, 0]);
  console.log('[odep] F15 an order that bills $400 to another payer holds $600 of its customer\'s $1,000 check; the other payer\'s payment is not shown on it');

  // F16. A check taken on an order leaves the order's number on no row that people outside the read rule can read.
  // The receipt's label is copied onto the prepay credit, and every sales rep may read every prepay credit, so
  // the label names no order ("Order deposit"). Counted for each table that existed before this change and that
  // take, move or release write to: rows a user can see that carry the order's number, its id or either note. A
  // rep outside the customer's split sees none, before and after; the audit row of the release is the admin's
  // alone; the customer's own rep still reads the order, the check and the note through the summary.
  const cf16 = customer('cf16'); const of16 = order(cf16, 'of16', 40, 25);
  const needle16 = `(ODEP-${RUN}-of16|${of16}|ZZ clerk note|ZZ release note)`;
  const tables16 = ['prepay_credits', 'customers', 'financial_audit_log', 'activity_feed', 'idempotency_keys'];
  const seen16 = (uid) => tables16.map((t) => {
    const r = asUser(uid, `SELECT 'seen=' || count(*) FROM public.${t} x WHERE to_jsonb(x)::text ~ '${needle16}';`);
    return r.ok ? /seen=(\d+)/.exec(r.out)[1] : (/permission denied/.test(r.out) ? 'denied' : r.out);
  }).join('|');
  const before16 = [REP2, REP, ADMIN].map(seen16);
  const creditF16 = must(rpc(OFFICE, `public.take_order_payment('${of16}', 60000, 'check', 'ODEP-F1601', ${TODAY}, 'ZZ clerk note', '${OFFICE}', '${key('take')}', NULL, ${shownNow(of16)})`), 'take cf16').receipt_credit_id;
  pmPrepay(cf16, 'ODEP-F1602', 40000);
  must(movePrepay(OFFICE, of16, 40000), 'move $400'); must(releaseDeposit(OFFICE, of16, creditF16, 10000, 'ZZ release note'), 'release $100');
  const after16 = [REP2, REP, ADMIN].map(seen16);
  assert.equal(after16[0], before16[0], `a rep outside the split can read the order of a deposit on a row (${tables16.join('|')})`);
  assert.equal(after16[1], before16[1], 'the customer\'s own rep reads it on a row instead of through the summary');
  assert.notEqual(after16[2], before16[2], 'the admin reads the release in the audit log');
  assert.equal(scalar(`SELECT bucket_label || '|' || notes FROM public.prepay_credits WHERE id = '${creditF16}';`), 'Order deposit|Check #ODEP-F1601 — Order deposit');
  refused(rpc(REP2, `public.get_order_deposit_summary('${of16}')`), 'NOT_AUTHORIZED', 'a rep outside the split reads the summary');
  const sf16 = summary(REP, of16);
  assert.deepEqual([sf16.order_number, sf16.held_cents, sf16.entries.some((e) => e.reference === 'ODEP-F1601' && e.note === 'ZZ clerk note')], [`ODEP-${RUN}-of16`, 90000, true]);
  console.log('[odep] F16 a check taken on an order names the order on no row a rep outside the split can read; the customer\'s own rep reads it through the summary');

  // F17. The rules of a release live in the table, for every writer, its owner included. A release larger than what
  // the order holds on that payment is refused; a release by hand names a person and a reason, or is refused; and it
  // writes one audit row, the same whether the owner or the app's own release wrote it (never a second one).
  // $500 held: $900 is refused; $500 without a person, by nobody known, without a reason or with a blank one is
  // refused; nothing is written by any of them. $200 by the owner, then $300 by Office on the order page.
  // A returned check still releases its hold, with no person and no reason.
  {
    const cf17 = customer('cf17'); const of17 = order(cf17, 'of17', 40, 25); const of17b = order(cf17, 'of17b', 40, 25);
    const creditF17 = must(takePayment(OFFICE, of17, 50000, 'ODEP-F1701'), 'take cf17').receipt_credit_id;
    const owner17 = (cents, who = `'${OFFICE}'`, why = "' ZZ owner '") => psql(`INSERT INTO public.order_deposit_entries (customer_id, order_id, prepay_credit_id, kind, reason, amount_cents, entry_date, created_by, note) VALUES ('${cf17}', '${of17}', '${creditF17}', 'release', 'staff_released', ${cents}, ${TODAY}, ${who}, ${why});`, { allowFailure: true });
    const audit17 = () => scalar(`SELECT COALESCE(string_agg(concat_ws('|', actor_user_id, old_values ->> 'prepay_credit_id', old_values ->> 'customer_id', old_values ->> 'held_cents', new_values ->> 'held_cents',
      new_values ->> 'released_cents', new_values ->> 'reason', new_values ->> 'note', total_impact_cents, description), ' // ' ORDER BY (old_values ->> 'held_cents')::bigint DESC), '')
      FROM public.financial_audit_log WHERE operation_type = 'order_updated' AND entity_type = 'order' AND entity_id = '${of17}' AND new_values ? 'released_cents';`);
    const over17 = owner17(90000);
    assert.ok(over17.status !== 0 && /RELEASE_MORE_THAN_HELD/.test(over17.stderr), `the owner's release of $900 with $500 held: expected RELEASE_MORE_THAN_HELD\n${over17.stderr}`);
    for (const [what, who, why] of [['no person', 'NULL', "'ZZ owner'"], ['an unknown person', `'${randomUUID()}'`, "'ZZ owner'"], ['no reason', `'${OFFICE}'`, 'NULL'], ['a blank reason', `'${OFFICE}'`, "E' \\n '"]]) {
      const bare17 = owner17(50000, who, why);
      assert.ok(bare17.status !== 0 && /RELEASE_NEEDS_WHO_AND_WHY/.test(bare17.stderr), `the owner's release with ${what}: expected RELEASE_NEEDS_WHO_AND_WHY, got status ${bare17.status}\n${bare17.stderr}`);
    }
    assert.deepEqual([heldList(cf17), entryRows(of17), audit17()], ['50000', '1', ''], 'a refused release was saved');
    const number17 = scalar(`SELECT order_number FROM public.orders WHERE id = '${of17}';`);
    const line17 = (was, cents, why) => `${OFFICE}|${creditF17}|${cf17}|${was}|${was - cents}|${cents}|staff_released|${why}|0|Released $${cents / 100}.00 held for order ${number17} — ${why}`;
    assert.equal(owner17(20000).status, 0, 'the owner\'s release with a person and a reason');
    assert.deepEqual([heldList(cf17), entryRows(of17), audit17()], ['30000', '2', line17(50000, 20000, 'ZZ owner')], 'the owner\'s release: one ledger row and one audit row');
    must(releaseDeposit(OFFICE, of17, creditF17, 30000, ' ZZ by the app '), 'the app\'s release');
    assert.deepEqual([heldList(cf17), entryRows(of17), audit17()], ['', '3', `${line17(50000, 20000, 'ZZ owner')} // ${line17(30000, 30000, 'ZZ by the app')}`], 'the app\'s release: one ledger row and one audit row');
    assert.ok(/RELEASE_MORE_THAN_HELD/.test(owner17(1).stderr), 'one cent with nothing held');
    const creditF17b = must(takePayment(OFFICE, of17b, 40000, 'ODEP-F1702'), 'take of17b').receipt_credit_id;
    must(returned(creditF17b, 'nsf-f17'), 'returned check');
    assert.deepEqual([heldList(cf17), entrySum(of17b, 'check_returned')], ['', '40000']);
    console.log('[odep] F17 the table refuses, for its owner too, a release larger than what is held or by hand without a person and a reason; each release by hand writes one audit row; a returned check\'s release passes');
  }

  // F18. A standing discount lowers the invoice's total, not the order's: the order total is its products before
  // any discount. So what an invoice no longer asks for is what was paid on it AND the discount it carries; both
  // come off what the order can still hold. Each order here is $1,000 (40 gal at $25), customer discount 10%.
  //   (i)   $600 delivered, billed $540 after $60 off, paid in full: $400 of product is left, which will be billed
  //         at $360, so the order can hold $360. A move of $360.01 is refused; a $361 check holds $360 and leaves $1 free.
  //   (ii)  the same with $200 paid: $340 still owed on the invoice + $360 not yet delivered = $700.
  //   (iii) no discount: $600 billed and paid, $400 left; the figures of an order without a discount do not move.
  //   (iv)  all of it delivered, billed $900 after $100 off, paid: the order is closed and holds no more.
  // "Paid on its invoices" (paid_other_cents) stays money paid: a discount is not a payment. Standing discounts
  // are behind the billing switch (off after a fresh replay): on for this case, and put back after it.
  const switchF18 = scalar('SELECT enabled FROM public.billing_m4_switch;');
  psql('UPDATE public.billing_m4_switch SET enabled = true;');
  const discounted = (tag, pct, gal, paid) => {
    const c = customer(tag);
    if (pct) psql(`BEGIN; ${claims(ADMIN)} UPDATE public.customers SET standing_discount_pct = ${pct} WHERE id = '${c}'; COMMIT;`);
    const o = order(c, `o${tag}`, 40, 25);
    const inv = deliver(o, c, gal, `d${tag}`); post(inv);
    const billed = scalar(`SELECT i.total_amount_cents || '|' || COALESCE((SELECT sum(d.extended_cents) FROM public.invoice_items d
      WHERE d.invoice_id = i.id AND d.charge_type = 'standing_discount'), 0) FROM public.invoices i WHERE i.id = '${inv}';`);
    pay(c, inv, paid, `ODEP-${tag}`);
    return { c, o, billed, figures: () => { const s = must(rpc(ADMIN, `public.get_order_deposit_summary('${o}')`), `summary ${tag}`);
      return [s.order_state, s.order_total_cents, s.held_cents, s.paid_other_cents, s.balance_cents]; } };
  };
  const f18a = discounted('f18a', 10, 24, 54000);
  assert.equal(f18a.billed, '54000|-6000', 'the fixture: $600 of product billed $540 after a $60 standing discount');
  assert.deepEqual(f18a.figures(), ['open', 100000, 0, 54000, 36000], 'a standing discount, given or still to come, was left in what the order can still hold');
  pmPrepay(f18a.c, 'ODEP-F1801', 50000);
  refused(movePrepay(OFFICE, f18a.o, 36001), 'ORDER_ALREADY_PAID', 'a move of one cent more than the product left');
  const tf18 = must(takePayment(OFFICE, f18a.o, 36100, 'ODEP-F1802'), 'a $361 check with $360 still to be billed');
  assert.deepEqual([tf18.held_cents, tf18.extra_to_prepay_cents, heldList(f18a.c)], [36000, 100, '36000']);
  assert.deepEqual(f18a.figures(), ['open', 100000, 36000, 54000, 0]);
  const f18b = discounted('f18b', 10, 24, 20000);
  assert.deepEqual([f18b.billed, f18b.figures()], ['54000|-6000', ['open', 100000, 0, 20000, 70000]], 'a part-paid discounted invoice');
  const f18c = discounted('f18c', 0, 24, 60000);
  assert.deepEqual([f18c.billed, f18c.figures()], ['60000|0', ['open', 100000, 0, 60000, 40000]], 'an order with no discount moved');
  const f18d = discounted('f18d', 10, 40, 90000);
  assert.deepEqual([f18d.billed, f18d.figures()], ['90000|-10000', ['closed', 100000, 0, 90000, 0]], 'delivered and paid in full with a discount');
  psql(`UPDATE public.billing_m4_switch SET enabled = '${switchF18}';`);
  console.log('[odep] F18 a standing discount, given or still to come, comes off what the order can still hold: $360 after $600 delivered and paid, $700 part paid; no discount, no change');

  // F19. The same for another payer's invoice of the order (Bill Split, 60 / 40, delivered in full): $400 of product
  // billed to another payer at $360 after that payer's own 10% standing discount. The order's customer can hold
  // $600, not $640: the other payer's invoice and its discount both come off the order's value.
  const switchF19 = scalar('SELECT enabled FROM public.billing_m4_switch;');
  psql('UPDATE public.billing_m4_switch SET enabled = true;');
  const cf18e = customer('f18e'); const cf18eb = customer('f18eb', ADMIN); const of18e = order(cf18e, 'of18e', 40, 25);
  psql(`BEGIN; ${claims(ADMIN)} UPDATE public.customers SET standing_discount_pct = 10 WHERE id = '${cf18eb}'; COMMIT;`);
  splitCard(of18e, cf18e, cf18eb); deliver(of18e, cf18e, 40, 'df18e');
  psql(`UPDATE public.billing_m4_switch SET enabled = '${switchF19}';`);
  assert.equal(otherPayerInvoice(of18e, cf18eb)[1], '36000', 'the fixture: the other payer is billed $360 after a $40 discount');
  const sf18e = must(rpc(ADMIN, `public.get_order_deposit_summary('${of18e}')`), 'summary f18e');
  assert.deepEqual([sf18e.order_total_cents, sf18e.held_cents, sf18e.paid_other_cents, sf18e.balance_cents], [100000, 0, 0, 60000], 'another payer\'s standing discount was left in what the order can still hold');
  console.log('[odep] F19 another payer billed $360 after a $40 standing discount: the order can hold $600 of its customer\'s money');

  // F20. What an order can still hold is the SMALLER of two readings of what is still to collect for it from its
  // own customer, each less what is held, not below zero (contract rule 4):
  //   forward  = the customer's own share of goods on no invoice of theirs, at the order's price less the standing
  //              discount they will get, + the customer's own invoices unless their delivery is cancelled or voided
  //              (drafts at their total, posted and overdue at their balance) − credit memos not yet applied;
  //   backward = order total − held − paid on its own invoices − standing discounts − other payers' invoices.
  // One table. Every order is $1,000 (40 gal at $25). The two "was" columns are what each reading gave when it was
  // the whole rule: forward alone (bd4ae6db4) counted a quick delivery's goods twice; backward alone (8b653f49d)
  // left room that a price cut had taken away.
  // The last column: 'over' = a move of one cent more is refused and a check of one cent more holds only the limit
  // (rule 6: the cent stays free prepay), after which nothing more can be held; 'shut' = the order takes no payment.
  // Every row: the figure is not below zero and not above order total − held.
  const switchF20 = scalar('SELECT enabled FROM public.billing_m4_switch;');
  psql('UPDATE public.billing_m4_switch SET enabled = true;');
  // A quick delivery prices at the product's own price: $25 here, so 40 gal is $1,000 like every other row.
  const quickPrice = (p) => psql(`SET session_replication_role = replica; UPDATE public.products SET tier1_price = ${p}, tier2_price = ${p}, tier3_price = ${p} WHERE id = '${PRODUCT}'; SET session_replication_role = origin;`, { user: 'supabase_admin' });
  quickPrice(25);
  const sale = (tag, gal, before = () => {}) => { const c = customer(tag); const o = order(c, `o${tag}`, 40, 25); before(c, o); return { c, o, inv: gal ? deliver(o, c, gal, `d${tag}`) : null }; };
  /** Save the draft back as the screen does, with `change` on its product lines and `extra` lines added. */
  const resave = (r, change, extra = '[]') => { must(rpc(ADMIN, `public.save_invoice(jsonb_build_object('id', '${r.inv}', 'customer_id', '${r.c}', 'invoice_type', 'chemical_sale'),
    ${q(scalar(`SELECT (jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id, 'description', ii.description,
      'quantity', ii.quantity, 'unit_price_cents', ii.unit_price_cents, 'extended_cents', ii.extended_cents, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size,
      'loaded_price_cents', ii.unit_price_cents) || '${change}'::jsonb) || '${extra}'::jsonb)::text
      FROM public.invoice_items ii WHERE ii.invoice_id = '${r.inv}' AND ii.charge_type IS NULL;`))}::jsonb, '${key('resave')}')`), 'save the draft'); return r; };
  const cut = '{"unit_price_cents": 2400, "extended_cents": 57600, "price_change_reason": "ZZ matched a quote"}';
  const paid = (r, cents, tag) => { post(r.inv); if (cents) pay(r.c, r.inv, cents, `ODEP-F20${tag}`); return r; };
  const taxed = (tag) => resave(sale(tag, 24, (c, o) => must(rpc(ADMIN, `public.set_order_sales_tax('${o}', true, '${key('tax')}')`), 'the sales tax box')),
    '{}', '[{"description": "Freight", "quantity": 1, "unit_price_cents": 5000, "extended_cents": 5000, "cost_cents": 0, "charge_type": "freight"}]');
  /** A quick delivery of 40 gal: one call writes the order, a scheduled delivery and a draft invoice for all of it.
   *  `change` saves that draft again before the goods go out; `complete` delivers them. */
  const quick = (tag, { change, complete } = {}) => {
    const c = customer(tag);
    // A quick delivery checks that the customer's commission split adds up to 100 by its "percentage" key.
    psql(`SET session_replication_role = replica; UPDATE public.customers SET default_commission_split =
      '{"splits":[{"recipient_user_id":"${REP}","percent":100,"percentage":100}]}'::jsonb WHERE id = '${c}'; SET session_replication_role = origin;`, { user: 'supabase_admin' });
    const made = must(rpc(ADMIN, `public.create_quick_delivery('${c}', jsonb_build_array(jsonb_build_object('product_id', '${PRODUCT}', 'quantity', 40)),
      NULL, ${TODAY}, 'ZZ proof quick delivery', '${ADMIN}', '${key('quick')}', false)`), 'quick delivery');
    assert.equal(made.total_cents, 100000, 'the fixture: a $1,000 quick delivery');
    const r = { c, o: made.order_id, inv: made.invoice_id };
    if (change) resave(r, change);
    if (complete) psql(`BEGIN; ${claims(ADMIN)} SELECT public.confirm_delivery('${made.delivery_id}', '${ADMIN}', '${key('confirm')}');
      SELECT public.complete_delivery('${made.delivery_id}', 'No proof — recorded by office', '${ADMIN}', NULL, NULL, NULL,
        '${key('complete')}', NULL, 'no_proof', 'Real-schema proof; T1.3'); COMMIT;`);
    return r;
  };
  /** An admin voids the order's completed delivery: its units go back to "not yet delivered". */
  const voidDelivery = (r) => rpc(ADMIN, `public.void_delivery('${scalar(`SELECT id FROM public.deliveries WHERE order_id = '${r.o}' AND status = 'completed';`)}', 'ZZ proof void', '${ADMIN}', '${key('void-delivery')}')`);
  /** The order's lines get their own shares: `pct`% to the other payer (they win over the card). */
  const lineShare = (o, other, pct) => psql(`BEGIN; ${claims(ADMIN)} INSERT INTO public.order_item_shares (order_item_id, customer_id, split_percentage)
    SELECT oi.id, '${other}', ${pct} FROM public.order_items oi WHERE oi.order_id = '${o}'; COMMIT;`);
  /** Every line of the order is spread over fields: [the field's own customer, acres, [[owner, pct], ...]]. */
  const fieldSplit = (o, fields) => psql(`SET session_replication_role = replica; ${fields.map(([owner, acres, owners]) => { const f = randomUUID();
    return `INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${f}', '${owner}', 'ZZ field ${f.slice(0, 6)}', ${acres});
      ${owners.map(([who, pct]) => `INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct) VALUES ('${f}', '${who}', ${pct});`).join(' ')}
      INSERT INTO public.order_item_field_allocations (order_item_id, field_id, acres) SELECT oi.id, '${f}', ${acres} FROM public.order_items oi WHERE oi.order_id = '${o}' AND oi.notes IS DISTINCT FROM 'ZZ no field';`; }).join('\n')}
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  const tenPct = (c) => psql(`BEGIN; ${claims(ADMIN)} UPDATE public.customers SET standing_discount_pct = 10 WHERE id = '${c}'; COMMIT;`);
  /** `gal` gallons of the order come back and are credited; returns the credit memo's id. */
  const credited = (r, gal) => { psql(`BEGIN; ${claims(ADMIN)} DO $r$ DECLARE v_ret uuid; BEGIN
      v_ret := (public.create_return(jsonb_build_object('customer_id', '${r.c}', 'order_id', '${r.o}', 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', ${gal}, 'condition', 'unopened', 'restock', false)) FROM public.order_items oi WHERE oi.order_id = '${r.o}'), '${key('ret')}') ->> 'return_id')::uuid;
      PERFORM public.approve_return(v_ret, '${ADMIN}', '${key('ret-ap')}'); PERFORM public.receive_return(v_ret, '${ADMIN}', '${key('ret-rc')}');
      PERFORM public.issue_return_credit(v_ret, '${ADMIN}', '${key('ret-ic')}'); END $r$; COMMIT;`);
    const memo = scalar(`SELECT id || '|' || balance_cents FROM public.invoices WHERE order_id = '${r.o}' AND invoice_type = 'credit_memo';`).split('|');
    assert.equal(memo[1], String(-gal * 2500), 'the fixture: the return credit'); return memo[0]; };
  const applyCredit = (memo, inv, cents) => must(rpc(ADMIN, `to_jsonb(public.apply_credit_memo_to_invoice('${memo}', '${inv}', ${cents}, '${ADMIN}', '${key('apply-credit')}'))`), 'apply the credit');
  const tableF20 = [
    // what happened to the order                                              can hold  bd4ae6db4  8b653f49d  check
    ['nothing delivered yet',                                                   100000,   100000,   100000,   '',     () => sale('a', 0)],
    ['24 gal delivered and drafted, not posted',                                100000,   100000,   100000,   '',     () => sale('b', 24)],
    ['the draft saved at $24.00 with a reason ($576.00), not posted',            97600,    97600,   100000,   '',     () => resave(sale('c', 24), cut)],
    ['that invoice posted and paid $576.00: $400.00 of goods left',              40000,    40000,    42400,   'over', () => paid(resave(sale('d', 24), cut), 57600, 'D')],
    ['10% standing discount: $600.00 delivered, billed $540.00, paid',           36000,    40000,    40000,   'over', () => paid(sale('e', 24, (c) => psql(`BEGIN; ${claims(ADMIN)} UPDATE public.customers SET standing_discount_pct = 10 WHERE id = '${c}'; COMMIT;`)), 54000, 'E')],
    ['posted, $200.00 of $600.00 paid: $400.00 owed + $400.00 undelivered',      80000,    80000,    80000,   '',     () => paid(sale('f', 24), 20000, 'F')],
    ['the same invoice overdue',                                                 80000,    80000,    80000,   '',     () => { const r = paid(sale('g', 24), 20000, 'G');
      psql(`SET session_replication_role = replica; UPDATE public.invoices SET status = 'overdue' WHERE id = '${r.inv}'; SET session_replication_role = origin;`, { user: 'supabase_admin' }); return r; }],
    ['all 40 gal delivered, 24 billed and paid, 16 gal on no invoice',           40000,    40000,    40000,   '',     () => paid(resave(sale('h', 40), '{"quantity": 24, "extended_cents": 60000}'), 60000, 'H')],
    ['the posted invoice voided: its goods are on no invoice again',            100000,   100000,   100000,   '',     () => { const r = paid(sale('i', 24), 0); must(voidInvoice(r.inv), 'void the invoice'); return r; }],
    // Tax and freight: the backward reading does not know them. Not paid, the limit stays at the order's value;
    // paid, they count as paid toward the goods, so the limit is $309.37 with $400.00 of goods still to come.
    ['sales tax and freight on the invoice ($690.63), posted, not paid',        100000,   109063,   100000,   '',     () => paid(taxed('j'), 0)],
    ['the same invoice paid in full',                                            30937,    40000,    30937,   '',     () => paid(taxed('k'), 69063, 'K')],
    ['Bill Split 60 / 40, 20 gal delivered: own draft $300.00 + own $300.00 to come', 60000, 80000,  80000,   'over', () => { const b = customer('lb', ADMIN); return sale('l', 20, (c, o) => splitCard(o, c, b)); }],
    ['4 gal returned after the $600.00 invoice was paid',                        40000,    40000,    40000,   '',     () => { const r = paid(sale('m', 24), 60000, 'M');
      psql(`BEGIN; ${claims(ADMIN)} DO $r$ DECLARE v_ret uuid; BEGIN
        v_ret := (public.create_return(jsonb_build_object('customer_id', '${r.c}', 'order_id', '${r.o}', 'reason', 'damaged'),
          (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 4, 'condition', 'unopened', 'restock', false)) FROM public.order_items oi WHERE oi.order_id = '${r.o}'), '${key('ret')}') ->> 'return_id')::uuid;
        PERFORM public.approve_return(v_ret, '${ADMIN}', '${key('ret-ap')}'); PERFORM public.receive_return(v_ret, '${ADMIN}', '${key('ret-rc')}'); END $r$; COMMIT;`); return r; }],
    // An order billed to more than one payer: only the customer's own share of goods on no invoice counts (it was
    // counted in full: $1,000.00 here before anything was billed).
    ['Bill Split 60 / 40, nothing delivered',                                    60000,   100000,   100000,   'over', () => { const b = customer('sa', ADMIN); return sale('sa', 0, (c, o) => splitCard(o, c, b)); }],
    ['Bill Split 60 / 40, all delivered: own draft $600.00',                     60000,    60000,    60000,   'over', () => { const b = customer('sb', ADMIN); return sale('sb', 40, (c, o) => splitCard(o, c, b)); }],
    ['Bill Split 60 / 40, all delivered, every invoice of it voided',            60000,   100000,   100000,   'over', () => { const b = customer('sc', ADMIN); const r = sale('sc', 40, (c, o) => splitCard(o, c, b));
      must(rpc(ADMIN, `public.void_invoice_group('${scalar(`SELECT DISTINCT invoice_group_id FROM public.invoices WHERE order_id = '${r.o}' AND status = 'draft';`)}', 'ZZ proof void', '${key('void-group')}')`), 'void the split'); return r; }],
    ['Bill Split all to another payer: nothing is the customer\'s to pay',           0,   100000,   100000,   'over', () => { const b = customer('se', ADMIN); return sale('se', 0, (c, o) => psql(`BEGIN; ${claims(ADMIN)} INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents) VALUES ('${o}', '${b}', 'ZZ', 100, 0); COMMIT;`)); }],
    ['line shares 25 / 75 on a 60 / 40 card: the line\'s own shares win',        25000,   100000,   100000,   'over', () => { const b = customer('sf', ADMIN); return sale('sf', 0, (c, o) => { splitCard(o, c, b); lineShare(o, b, 75); }); }],
    ['the same, 20 gal delivered: own draft $125.00 + own $125.00 to come',      25000,    62500,    62500,   'over', () => { const b = customer('sg', ADMIN); return sale('sg', 20, (c, o) => { splitCard(o, c, b); lineShare(o, b, 75); }); }],
    ['Bill Split 60 / 40 and the customer\'s 10% standing discount',             54000,   100000,   100000,   'over', () => { const b = customer('sh', ADMIN); return sale('sh', 0, (c, o) => { tenPct(c); splitCard(o, c, b); }); }],
    ['one field owned 60 / 40, nothing delivered',                               60000,   100000,   100000,   'over', () => { const b = customer('fa', ADMIN); return sale('fa', 0, (c, o) => fieldSplit(o, [[c, 80, [[c, 60], [b, 40]]]])); }],
    ['the same, half delivered (a field split bills when all is delivered)',     60000,   100000,   100000,   'over', () => { const b = customer('fb', ADMIN); return sale('fb', 20, (c, o) => fieldSplit(o, [[c, 80, [[c, 60], [b, 40]]]])); }],
    ['two fields: 30 acres 50 / 50, 10 acres all another payer\'s; 20 delivered', 37500,   100000,   100000,   'over', () => { const b = customer('fc', ADMIN); return sale('fc', 20, (c, o) => fieldSplit(o, [[c, 30, [[c, 50], [b, 50]]], [b, 10, []]])); }],
    ['a field that is all the customer\'s own',                                 100000,   100000,   100000,   '',     () => sale('fd', 0, (c, o) => fieldSplit(o, [[c, 80, []]]))],
    // A discount still to come, and a return credit nobody has applied yet.
    ['10% standing discount, nothing delivered',                                 90000,   100000,   100000,   'over', () => sale('ga', 0, (c) => tenPct(c))],
    ['10% standing discount, 24 billed and paid, 16 gal on no invoice',          36000,    40000,    40000,   'over', () => paid(resave(sale('gb', 40, (c) => tenPct(c)), '{"quantity": 24, "extended_cents": 60000}'), 54000, 'GB')],
    ['$600.00 paid, 4 gal credited ($100.00), the credit not applied',           30000,    40000,    40000,   'over', () => { const r = paid(sale('ha', 24), 60000, 'HA'); credited(r, 4); return r; }],
    ['the same credit applied to an invoice of another order',                   40000,    40000,    40000,   '',     () => { const r = paid(sale('hb', 24), 60000, 'HB'); const memo = credited(r, 4);
      const o2 = order(r.c, 'ohb2', 40, 25); const i2 = deliver(o2, r.c, 24, 'dhb2'); post(i2); applyCredit(memo, i2, 10000); return r; }],
    ['$600.00 posted, a $100.00 credit applied to it: $500.00 + $400.00',        90000,    90000,    90000,   '',     () => { const r = paid(sale('hc', 24), 0); applyCredit(credited(r, 4), r.inv, 10000); return r; }],
    // A quick delivery: the draft is written while the goods are still "not yet delivered". Forward alone counted both.
    ['quick delivery, not yet delivered: its draft is for goods still to go out', 100000,  200000,   100000,   '',     () => quick('qa')],
    ['the same quick delivery delivered, its draft not posted',                 100000,   100000,   100000,   '',     () => quick('qb', { complete: true })],
    // A price already changed on the draft is known before the goods go out: the draft counts at its total, and its units
    // are not counted again as goods not yet delivered.
    ['quick delivery, its draft saved at $24.00 ($960.00) before delivery',      96000,   196000,   100000,   'over',     () => quick('qc', { change: '{"unit_price_cents": 2400, "extended_cents": 96000, "price_change_reason": "ZZ matched a quote"}' })],
    // Goods are not "not yet delivered" again beside a live invoice: the void of a billed delivery is refused.
    ['delivery void refused while its invoice is posted; both voided in turn',  100000,   100000,   100000,   '',     () => { const r = paid(sale('va', 24), 0);
      refused(voidDelivery(r), 'DELIVERY_HAS_POSTED_INVOICE', 'voiding a delivery whose invoice is posted');
      must(voidInvoice(r.inv), 'void the invoice first'); must(voidDelivery(r), 'then void the delivery'); return r; }],
    ['delivery void refused: price cut, paid $576.00 ($400.00 of goods left)',   40000,    40000,    42400,   'over', () => { const r = paid(resave(sale('vb', 24), cut), 57600, 'VB');
      refused(voidDelivery(r), 'DELIVERY_HAS_POSTED_INVOICE', 'voiding a delivery whose invoice is paid'); return r; }],
    ['$1,000.00 already held',                                                        0,        0,        0,   'over', () => { const r = sale('n', 0); must(takePayment(OFFICE, r.o, 100000, 'ODEP-F20N'), 'hold the whole order'); return r; }],
    ['cancelled before any delivery',                                                 0,        0,        0,   'shut', () => { const r = sale('o', 0); must(rpc(ADMIN, `public.cancel_order('${r.o}', '${ADMIN}', '${key('cancel')}')`), 'cancel'); return r; }],
    ['delivered and posted in full, not paid (closed)',                               0,        0,        0,   'shut', () => paid(sale('p', 40), 0)],
    ['delivered and paid in full (closed)',                                           0,        0,        0,   'shut', () => paid(sale('pp', 40), 100000, 'PP')],
  ];
  for (const [what, want, , , check, make] of tableF20) {
    const r = make();
    const read = (uid) => must(rpc(uid, `public.get_order_deposit_summary('${r.o}')`), `summary: ${what}`);
    const s = read(ADMIN); const got = s.balance_cents;
    assert.ok(Number.isInteger(got) && got >= 0, `${what}: what an order can still hold is below zero (${got})`);
    assert.ok(got <= Math.max(0, s.order_total_cents - s.held_cents), `${what}: what an order can still hold (${got}) is above order total − held (${s.order_total_cents} − ${s.held_cents})`);
    // The remainders view is read with the reader's own rights elsewhere; inside the summary every permitted reader gets the owner's figure.
    assert.deepEqual([read(OFFICE).balance_cents, read(REP).balance_cents, Number(scalar(`SELECT public._order_deposit_summary('${r.o}') ->> 'balance_cents';`))], [got, got, got], `${what}: Office, the customer's rep and the owner read the same figure`);
    const held = Number(scalar(`SELECT COALESCE(sum(held_cents), 0) FROM public._order_deposits_held('${r.c}');`));
    assert.equal(got, want, `${what}: the order can hold $${(want / 100).toFixed(2)}`);
    if (!check) continue;
    const tag = r.o.slice(0, 6); pmPrepay(r.c, `ODEP-F20P${tag}`, want + 100);
    if (check === 'shut') {
      refused(movePrepay(OFFICE, r.o, 1), 'ORDER_NOT_OPEN', `${what}: a move`);
      refused(takePayment(OFFICE, r.o, 1, `ODEP-F20T${tag}`), 'ORDER_NOT_OPEN', `${what}: a check`);
      continue;
    }
    refused(movePrepay(OFFICE, r.o, want + 1), 'ORDER_ALREADY_PAID', `${what}: a move of one cent more`);
    const over = must(takePayment(OFFICE, r.o, want + 1, `ODEP-F20T${tag}`), `${what}: a check of one cent more`);
    assert.deepEqual([over.held_cents, over.extra_to_prepay_cents, read(ADMIN).balance_cents], [want, 1, 0], `${what}: a check of one cent more holds only what the order can still hold`);
    assert.equal(Number(scalar(`SELECT COALESCE(sum(held_cents), 0) FROM public._order_deposits_held('${r.c}');`)), held + want);
    refused(movePrepay(OFFICE, r.o, 1), 'ORDER_ALREADY_PAID', `${what}: one cent more by a move, at the limit`);
  }
  quickPrice(30);
  psql(`UPDATE public.billing_m4_switch SET enabled = '${switchF20}';`);
  // What the forward reading's order-level invoices stand on: billing's own guard refuses an invoice made from the
  // order for goods not yet delivered, and the order still holds its $1,000 once, not twice.
  const early = sale('q', 0);
  refused(rpc(ADMIN, `public.create_invoice_from_order('${early.o}', NULL, 'chemical_sale', '${key('from-order')}')`), 'ORDER_INVOICE_EXCEEDS_DELIVERED', 'an invoice for goods not yet delivered');
  assert.equal(must(rpc(ADMIN, `public.get_order_deposit_summary('${early.o}')`), 'summary: invoice refused').balance_cents, 100000);
  console.log(`[odep] F20 what an order can still hold is the smaller of two readings of what is still to collect, less what is held: ${tableF20.length} cases (price cut, discount, draft, part paid, overdue, unbilled, void, tax and freight, Bill Split, line shares, field splits, a discount still to come, return, unapplied credit, quick delivery, voided delivery, at the limit, cancelled, closed), each not below zero and not above order total − held`);

  // F21. The customer's own share is the invoice split's own arithmetic, to the cent. Two lines whose cents do not
  // divide evenly, three payers. What the order says it can hold before anything is billed is what the invoices then
  // bill its customer: each split drafts its invoices from complete_delivery (a field split with its last delivery).
  const oddOrder = (tag, bs, how) => {
    const c = customer(tag); const o = order(c, `o${tag}`, 8, 33.37);
    psql(`BEGIN; ${claims(ADMIN)} SELECT set_config('app.crx_below_cost_operation', 'create_direct_order', true);
      INSERT INTO public.order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit, total_units_needed, total_price, quantity_delivered, quantity_remaining, notes)
        VALUES ('${o}', '${PRODUCT}', '[ODEP] Herbicide', 'Gal', 25.01, 24, 3, 75.03, 0, 3, 'ZZ no field');
      SELECT set_config('app.crx_below_cost_operation', '', true); COMMIT;`);
    how(o, c, bs); return { c, o };
  };
  const limitF21 = (o) => must(rpc(ADMIN, `public.get_order_deposit_summary('${o}')`), 'summary F21').balance_cents;
  const billedF21 = (r) => Number(scalar(`SELECT COALESCE(sum(total_amount_cents), 0) FROM public.invoices WHERE order_id = '${r.o}' AND customer_id = '${r.c}' AND status = 'draft' AND deleted_at IS NULL;`));
  const deliverF21 = (r, tag, gal = 'oi.quantity_remaining') => { const d = randomUUID(); psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, status, scheduled_date, created_by) VALUES ('${d}', 'ODEP-${RUN}-${tag}', '${r.o}', '${r.c}', 'scheduled', CURRENT_DATE, '${ADMIN}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size) SELECT '${d}', oi.id, oi.product_id, ${gal}, 'Gal' FROM public.order_items oi WHERE oi.order_id = '${r.o}';
    SELECT public.confirm_delivery('${d}', '${ADMIN}', '${key('confirm')}');
    SELECT public.complete_delivery('${d}', 'No proof — recorded by office', '${ADMIN}', NULL, NULL, NULL, '${key('complete')}', NULL, 'no_proof', 'Real-schema proof; T1.3'); COMMIT;`); };
  const pb = customer('f21b', ADMIN); const pd = customer('f21d', ADMIN);
  const bill21 = oddOrder('f21a', [pb, pd], (o, c) => psql(`BEGIN; ${claims(ADMIN)} INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents)
    SELECT '${o}', x.id, x.farm_name, CASE x.id WHEN '${pb}' THEN 33.33 WHEN '${pd}' THEN 16.67 ELSE 50 END, 0 FROM public.customers x WHERE x.id IN ('${c}', '${pb}', '${pd}'); COMMIT;`));
  const beforeBill21 = limitF21(bill21.o); deliverF21(bill21, 'df21a');
  assert.ok(beforeBill21 > 0 && beforeBill21 < 34199, 'the fixture: part of the order is another payer\'s');
  assert.equal(beforeBill21, billedF21(bill21), 'Bill Split: what the order could hold is not what its customer is then billed');
  assert.equal(limitF21(bill21.o), beforeBill21, 'Bill Split: drafting the invoices moved the limit');
  const field21 = oddOrder('f21c', [pb, pd], (o, c) => fieldSplit(o, [[c, 13, [[c, 41.7], [pb, 33.3], [pd, 25]]], [c, 29, [[c, 50.01], [pb, 50]]], [pd, 7, []]]));
  const beforeField21 = limitF21(field21.o); deliverF21(field21, 'df21c', 1);
  assert.equal(limitF21(field21.o), beforeField21, 'field split: part delivered and not billed yet moved the limit');
  assert.equal(billedF21(field21), 0, 'the fixture: a part delivery of a field split drafts nothing');
  deliverF21(field21, 'df21d');
  assert.ok(beforeField21 > 0 && beforeField21 < 34199, 'the fixture: part of the order is another payer\'s');
  assert.equal(beforeField21, billedF21(field21), 'field split: what the order could hold is not what its customer is then billed');
  assert.equal(limitF21(field21.o), beforeField21, 'field split: drafting the invoices moved the limit');
  console.log(`[odep] F21 the customer's own share of a split order is what the invoices then bill, to the cent: Bill Split $${(beforeBill21 / 100).toFixed(2)}, field split $${(beforeField21 / 100).toFixed(2)} of $341.99`);

  // F22. A standing discount being changed while money is put on the order (pre-staging review, H1). $1,000 orders,
  // nothing delivered, the discount going from 0 to 10%: the order can then hold $900.
  //   (i)   the discount is being saved; Use prepay does not wait for it: it is refused ORDER_DEPOSIT_CUSTOMER_BUSY and
  //         nothing is written, no saved answer either. Sent again with the same key once the discount is saved, it
  //         is saved, once; and it counts the discount: $500 held, $400.01 more is refused.
  //   (ii)  Use prepay is being saved; the discount waits for it. The $1,000 was right when it was written, and stays
  //         until someone releases it.
  //   (iii) the discount is being saved; a $1,000 check waits (its receipt writes the customer's row), then holds $900.
  const over = async (what, s, waiting) => { let ended = false; s.done.then(() => { ended = true; }); await until(what, () => ended || waiting()); return ended; };
  const moveOf = (o, cents, k) => `public.move_prepay_to_order('${o}', ${cents}, '${OFFICE}', '${k}', ${shownNow(o)})`;
  const savedAnswer = (k) => scalar(`SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = '${k}';`);
  {
    const switchF22 = scalar('SELECT enabled FROM public.billing_m4_switch;');
    psql('UPDATE public.billing_m4_switch SET enabled = true;');
    const discountSql = (c) => `BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated;\nUPDATE public.customers SET standing_discount_pct = 10 WHERE id = '${c}';`;
    const saving = "query LIKE '%UPDATE public.customers SET standing_discount_pct%'";
    const fresh = (tag) => { const c = customer(tag); return { c, o: order(c, `o${tag}`, 40, 25) }; };
    const during = async (c, fn, call) => {
      const change = session(); change.send(discountSql(c));
      await until('the discount to be changed', () => sessions(`state = 'idle in transaction' AND ${saving}`));
      const money = rpcSession(OFFICE, call);
      const ended = await over(`${fn} to wait or end`, money, isWaiting(fn));
      change.end('COMMIT;'); assert.ok((await change.done).ok, 'the discount committed');
      return { ended, res: await money.done };
    };
    const a22 = fresh('cf22a'); pmPrepay(a22.c, 'ODEP-F2201', 100000); const k22 = key('move22');
    const i22 = await during(a22.c, 'move_prepay_to_order', moveOf(a22.o, 50000, k22));
    assert.deepEqual([i22.ended, i22.res.ok, heldList(a22.c), entryRows(a22.o), savedAnswer(k22)], [true, false, '', '0', '0'], `Use prepay beside an unsaved discount: expected a refusal at once and nothing written\n${i22.res.out}`);
    refused(i22.res, 'ORDER_DEPOSIT_CUSTOMER_BUSY', 'Use prepay beside an unsaved discount');
    must(rpc(OFFICE, moveOf(a22.o, 50000, k22)), 'the same request again'); must(rpc(OFFICE, moveOf(a22.o, 50000, k22)), 'and once more');
    assert.deepEqual([heldList(a22.c), entryRows(a22.o), savedAnswer(k22)], ['50000', '1', '1'], 'the same request again is saved once');
    refused(movePrepay(OFFICE, a22.o, 40001), 'ORDER_ALREADY_PAID: order .* needs only \\$400.00 more', 'the saved discount counts');
    const b22 = fresh('cf22b'); pmPrepay(b22.c, 'ODEP-F2202', 100000);
    const move22 = openSession(OFFICE, moveOf(b22.o, 100000, key('move22b')));
    await until('the move to run', hasRun('move_prepay_to_order'));
    const change22 = session(); change22.end(`${discountSql(b22.c)}\nCOMMIT;`);
    const ended22 = await over('the discount to wait or end', change22, () => sessions(`wait_event_type = 'Lock' AND ${saving}`));
    move22.end('COMMIT;'); assert.ok((await move22.done).ok, 'the move committed'); assert.ok((await change22.done).ok, 'the discount committed after it');
    assert.deepEqual([ended22, heldList(b22.c), scalar(`SELECT standing_discount_pct::int FROM public.customers WHERE id = '${b22.c}';`)], [false, '100000', '10'], 'the discount did not wait for the hold');
    const c22 = fresh('cf22c');
    const iii22 = await during(c22.c, 'take_order_payment', `public.take_order_payment('${c22.o}', 100000, 'check', 'ODEP-F2203', ${TODAY}, NULL, '${OFFICE}', '${key('take22')}', NULL, '${c22.c}')`);
    assert.ok(iii22.res.ok, `the check:\n${iii22.res.out}`);
    assert.deepEqual([iii22.ended, heldList(c22.c), freePrepay(c22.c)], [false, '90000', '100000'], 'a check held more than the order can hold after the discount');
    psql(`UPDATE public.billing_m4_switch SET enabled = '${switchF22}';`);
    console.log('[odep] F22 a discount being saved: Use prepay is refused at once and writes nothing, the same request again is saved once and counts it; a $1,000 check waits and holds $900; a discount waits for a move being saved');
  }

  // F23. Reversing a credit memo reopens a paid invoice, which locks the customer's row and then goes on to rows a move
  // for the same customer may hold. The move never waits for the customer's row, so the two cannot stop each other:
  // the move is refused ORDER_DEPOSIT_CUSTOMER_BUSY, the other finishes, and the move then saves.
  //   (i)  voiding an invoice paid by a credit memo and prepay: customer, then the prepay credit the move holds.
  //   (ii) unapplying a memo from a paid invoice and then from a posted one of the move's order, which the move holds.
  // The move is stopped between its rows and the customer's by a third session on the last invoice it locks.
  {
    const crossed = async (what, c, o, last, fn, call) => {
      const third = session(); third.send(`BEGIN; SELECT 'zz third session' FROM public.invoices WHERE id = '${last}' FOR UPDATE;`);
      await until('the third session', () => sessions("state = 'idle in transaction' AND query LIKE '%zz third session%'"));
      const k = key('move23'); const move = rpcSession(OFFICE, moveOf(o, 30000, k));
      await until(`${what}: the move to wait on the last invoice`, isWaiting('move_prepay_to_order'));
      const other = rpcSession(ADMIN, call);
      assert.equal(await over(`${what}: ${fn} to wait for the move`, other, isWaiting(fn)), false, `${what}: ${fn} did not reach a row the move holds`);
      third.end('COMMIT;'); await third.done;
      const [moved, done] = [await move.done, await other.done];
      assert.doesNotMatch(moved.out + done.out, /deadlock detected/, `${what}: the two stopped each other`);
      assert.ok(done.ok, `${what}: ${fn}\n${done.out}`);
      refused(moved, 'ORDER_DEPOSIT_CUSTOMER_BUSY', `${what}: the move`);
      assert.deepEqual([heldList(c), entryRows(o), savedAnswer(k)], ['', '0', '0'], `${what}: the refused move wrote something`);
      must(rpc(OFFICE, moveOf(o, 30000, k)), `${what}: the same move again`);
      assert.deepEqual([heldList(c), entryRows(o)], ['30000', '1'], `${what}: the same move again`);
    };
    const sold = (c, tag, gal) => { const o = order(c, `o${tag}`, 40, 25); const inv = deliver(o, c, gal, `d${tag}`); post(inv); return { c, o, inv }; };
    const status = (inv) => scalar(`SELECT status FROM public.invoices WHERE id = '${inv}';`);
    const memoOf = (c, tag, gal) => credited(sold(c, tag, 24), gal);

    const cf23 = customer('cf23'); const memo23 = memoOf(cf23, 'f23m', 4); const paid23 = sold(cf23, 'f23p', 24); const to23 = sold(cf23, 'f23o', 10);
    const credit23 = pmPrepay(cf23, 'ODEP-F2301', 100000);
    applyCredit(memo23, paid23.inv, 10000); must(applyPrepay(ADMIN, credit23, paid23.inv, 50000), 'prepay on the invoice');
    assert.equal(status(paid23.inv), 'paid', 'the fixture: paid by the memo and prepay');
    await crossed('void', cf23, to23.o, to23.inv, 'void_invoice', `public.void_invoice('${paid23.inv}', 'ZZ proof void', '${key('void23')}')`);
    assert.deepEqual([status(paid23.inv), freePrepay(cf23)], ['voided', '100000'], 'the void gave the prepay back');

    const cf24 = customer('cf24'); const memo24 = memoOf(cf24, 'f24m', 8); const paid24 = sold(cf24, 'f24p', 24); const to24 = sold(cf24, 'f24o', 10);
    const second24 = deliver(to24.o, cf24, 10, 'df24o2'); post(second24); pmPrepay(cf24, 'ODEP-F2401', 100000);
    const [first24, last24] = [to24.inv, second24].sort(); // the move locks its order's invoices by id
    pay(cf24, paid24.inv, 50000, 'ODEP-F2402'); applyCredit(memo24, paid24.inv, 10000); applyCredit(memo24, first24, 10000);
    // The memo's applications are reversed by id: the paid invoice's first.
    psql(`SET session_replication_role = replica;
      UPDATE public.credit_memo_applications SET id = ((CASE target_invoice_id WHEN '${paid24.inv}' THEN '00000000' ELSE 'ffffffff' END) || substr(id::text, 9))::uuid WHERE credit_memo_id = '${memo24}';
      SET session_replication_role = origin;`, { user: 'supabase_admin' });
    assert.deepEqual([status(paid24.inv), status(first24)], ['paid', 'posted'], 'the fixture: one paid and one posted invoice');
    await crossed('unapply', cf24, to24.o, last24, 'unapply_credit_memo', `public.unapply_credit_memo('${memo24}', 'ZZ proof unapply', '${ADMIN}', '${key('unapply24')}')`);
    assert.deepEqual([status(paid24.inv) !== 'paid', status(memo24)], [true, 'voided'], 'the memo was unapplied');
    console.log('[odep] F23 a void and an unapplied credit memo that hold the customer\'s row while a move holds what they need next: both finish, the move is refused and then saves');
  }

  // 52. Every release any path wrote in this run stayed within what was held: the two release triggers (a returned
  // check, a voided payment) wrote theirs under the table's limit, and no order holds less than nothing on a credit.
  assert.equal(scalar(`SELECT (count(*) FILTER (WHERE reason = 'check_returned') > 0) || '|' || (count(*) FILTER (WHERE reason = 'payment_voided') > 0) FROM public.order_deposit_entries;`), 'true|true');
  assert.equal(scalar(`SELECT count(*) FROM (SELECT 1 FROM public.order_deposit_entries GROUP BY order_id, prepay_credit_id
    HAVING sum(CASE kind WHEN 'hold' THEN amount_cents ELSE -amount_cents END) < 0) x;`), '0', 'more was released than was held');

  // The smoke chain (rolled back): its own small run of take, refuse, release, cancel.
  const smoke = psql(lf(SMOKE), { allowFailure: true });
  assert.match(smoke.stderr, /SMOKE_PASS_ROLLBACK/, `smoke-order-deposits:\n${smoke.stderr}`);
  console.log('[odep] smoke-order-deposits passes and rolls back');

  // 12 (last; closes a month). Deposit taken in November, November closed, check returned in December:
  // November's rows unchanged; December has the reversal and a check_returned release; nothing held.
  const c12 = customer('c12'); const o12 = order(c12, 'o12');
  const t12 = must(takePayment(ADMIN, o12, 480000, 'ODEP-12001'), 'take c12');
  psql(`SET session_replication_role = replica;
    UPDATE public.prepay_credits SET created_at = '2026-11-10 15:00Z' WHERE customer_id = '${c12}';
    UPDATE public.order_deposit_entries SET entry_date = DATE '2026-11-10', created_at = '2026-11-10 15:00Z' WHERE order_id = '${o12}';
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  must(rpc(ADMIN, `public.close_accounting_period(DATE '2026-11-30', '${ADMIN}', '${key('close-nov')}',
    public.get_monthly_summary(DATE '2026-11-01', DATE '2026-11-30') ->> 'review_token', true, true)`), 'close November');
  const novSum = (cust = c12, ord = o12) => scalar(`SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (
    SELECT 'c' || id || original_amount_cents || created_at AS x FROM public.prepay_credits WHERE customer_id = '${cust}'
    UNION ALL SELECT 'e' || id || amount_cents || entry_date FROM public.order_deposit_entries WHERE order_id = '${ord}' AND entry_date < DATE '2026-12-01') s;`);
  const before = novSum();
  must(rpc(ADMIN, `public.record_returned_check(NULL, ${TODAY}, 'ZZ proof NSF', '${ADMIN}', '${key('nsf')}', '${t12.receipt_credit_id}')`), 'returned check');
  assert.equal(novSum(), before, 'November unchanged');
  assert.equal(scalar(`SELECT sum(amount_cents) FROM public.order_deposit_entries WHERE order_id = '${o12}' AND reason = 'check_returned' AND entry_date = ${TODAY};`), '480000');
  assert.equal(heldList(c12), ''); heldWithinBalance(c12, 'after the returned check');
  assert.equal(heldList(c12, "DATE '2026-11-30'"), '480000', 'held at the end of November, as the November statement shows it');
  console.log('[odep] returned in December after November closed: November unchanged, hold released today');

  // With deposits recorded: a second apply stops at its preflight, and the reverse script refuses.
  const again = applyAsOneMessage(path.join(MIGRATIONS, CANDIDATE), { allowFailure: true });
  assert.notEqual(again.status, 0, 'a second apply ran');
  assert.match(again.stderr, /ORDER_DEPOSITS_PREFLIGHT: already applied/);
  // The statement change reads the held money, so the undo goes backwards: this one is refused until that one is undone.
  if (readdirSync(MIGRATIONS).some((n) => n.endsWith('_statement_order_deposits.sql'))) {
    const outOfOrder = inOneTx(REVERSE);
    assert.notEqual(outOfOrder.status, 0, 'the reverse script ran under the statement change');
    assert.match(outOfOrder.stderr, /ORDER_DEPOSITS_REVERSE: still used by get_ar_reminder_candidates, get_detailed_statement_data; undo that change first/);
    const statements = inOneTx(path.join(ROOT, 'scripts', 'smoke', 'statement-order-deposits-reverse.sql'));
    assert.equal(statements.status, 0, `the statement change was not undone:\n${statements.stderr}`);
    console.log('[odep] the reverse script refuses under the statement change; that change is undone first');
  }
  const undoLate = inOneTx(REVERSE);
  assert.notEqual(undoLate.status, 0, 'the reverse script ran over recorded deposits');
  assert.match(undoLate.stderr, /ORDER_DEPOSITS_REVERSE: order deposits have been recorded/);
  assert.equal(scalar("SELECT to_regclass('public.order_deposit_entries') IS NOT NULL;"), 't');
  console.log('[odep] a second apply stops at its preflight; the reverse script refuses once deposits exist');

  console.log('ORDER_DEPOSITS_PROOF_PASS');
} finally {
  removeContainer();
}
