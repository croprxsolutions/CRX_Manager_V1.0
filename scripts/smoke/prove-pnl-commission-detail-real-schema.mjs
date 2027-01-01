#!/usr/bin/env node
/**
 * Real-schema proof for 20270509130000_pnl_commission_detail.sql (the entries behind the P&L's Commissions line).
 * Contract: docs/plans/2027-01-01-pnl-commission-detail-CONTRACT.md, section 5.
 *
 * Replays every migration before the candidate in a network-disabled PostgreSQL container, seeds invented users, customers
 * and products, applies the candidate, then sells, delivers, bills, returns, credits and voids through the real functions.
 * After every step three answers for the same dates must agree to the cent: the P&L a signed-in admin reads, the detail,
 * and a second calculation written here in JavaScript from the contract and the raw rows (entry by entry). The dollar
 * amounts in the cases are worked out by hand from the business rule.
 *
 *   1 APPLY: absent before; grants exactly the P&L's even where default privileges name another login; no other function changes; a second apply refused.
 *   2 NO ACTIVITY, a missing date, a range ending before it starts: zeros.
 *   3 OLD RETURN: billed last month, returned today: last month earned $400.00, this month -$80.00 with nothing earned; the
 *     credit voided: $0.00 with all four entries still listed.
 *   4 CENTS: $185.40 earned; $2.38 and $12.00 taken back: $171.02; $17.36 more: $153.66; the $12.00 credit voided: $165.66.
 *   5 PARTS: two payers and two reps, 30% billed one day and 70% another.
 *   6 FIX DELIVERY and a paid row.
 *   7 ODD ROWS (written directly): a field job's commission, a downward adjustment, over-billing, fees and charges, draft,
 *     voided and deleted invoices, credit memos, a zero booked total, replaced and deleted rows.
 *   8 RANDOM: every return case of smoke-commission-follows-returns.sql, and 2 x 60 random sales of random-commission-returns.sql,
 *     read through the detail as well; 300 random ranges over everything committed, each split in two at a random day.
 *   9 ACCESS: signed out, sales rep, driver, applicator, office and a deactivated admin refused.
 *  9b LIVE CHAIN: smoke-pnl-commission-detail.sql, the read-only chain a live apply runs, passes here.
 *  10 DRIFT: the P&L's rule changed by a cent: the detail refuses to answer.
 *  11 READ ONLY: it runs in a read-only transaction, and no table changes.
 *  12 SIZE: 4,000 sales, 8,000 commission rows, 12,000 invoices: a year's range answers inside the API's 8 seconds.
 *  13 ROLLBACK: the reverse script drops it and the candidate applies again.
 *
 * Run: node scripts/smoke/prove-pnl-commission-detail-real-schema.mjs   (needs Docker; never touches live)
 * Prints PNL_COMMISSION_DETAIL_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NAME, ROOT, USERS, applyAsOneMessage, buildContainer, claims, docker, id, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';

const CANDIDATE = '20270509130000_pnl_commission_detail.sql';
const CAND_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const RETURNS_MIGRATION = path.join(ROOT, 'supabase', 'migrations', '20270508150000_commission_follows_credited_returns.sql');
const SMOKE = path.join(ROOT, 'scripts', 'smoke');
const FN = 'public.get_pnl_commission_detail(date,date)';
const RUN = Date.now().toString(36);
const ADMIN = USERS.admin;
const REP = USERS.rep;
const REP2 = id('b2');
const ADMIN2 = id('b5');
const OFFICE = id('b7');
const CUST = id('c1');
const PAYER2 = id('c2');
const PROD6 = id('f1');      // cost $6.00
const PROD696 = id('f3');    // cost $6.96
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const step = 'SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;';
const say = (text) => console.log(`[case] ${text}`);
const superuser = (sql) => psql(sql, { user: 'supabase_admin' });
const tx = (body) => psql(`BEGIN;\n${claims(ADMIN)}\n${body}\nCOMMIT;`);
const json = (sql) => JSON.parse(scalar(sql));

function seed() {
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${REP2}', 'pd-rep2@example.invalid', '{"full_name":"[PROVER] Rep 2","role":"sales_rep"}'::jsonb),
      ('${ADMIN2}', 'pd-admin2@example.invalid', '{"full_name":"[PROVER] Former admin","role":"admin"}'::jsonb),
      ('${OFFICE}', 'pd-office@example.invalid', '{"full_name":"[PROVER] Office","role":"office"}'::jsonb);`);
  superuser(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, created_at) VALUES
      ('${CUST}', '[PROVER] Detail Farm', true, now() - interval '3 minutes'),
      ('${PAYER2}', '[PROVER] Detail Landlord', true, now() - interval '2 minutes');
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active, created_at) VALUES
      ('${PROD6}', '[PROVER] Detail Herbicide', 'PD-1', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 6, 10, 10, 10, 1, true, now()),
      ('${PROD696}', '[PROVER] Detail Season Herbicide', 'PD-3', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 6.96, 7.91, 7.91, 7.91, 1, true, now());
    UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      SELECT p.id, 'Main Warehouse', p.inventory_unit, 100000, 0, 0 FROM public.products p WHERE p.id IN ('${PROD6}', '${PROD696}');
    UPDATE public.profiles SET is_active = false WHERE id = '${ADMIN2}';`);
}

// ---- the three answers ------------------------------------------------------------------------------------------
const lit = (d) => (d === null ? 'NULL' : `'${d}'`);
/** The call as the app makes it: the API role, signed in, in a read-only transaction. */
const asRole = (uid, sql) => `BEGIN READ ONLY; ${claims(uid)} SET LOCAL ROLE authenticated;\n${sql}\nCOMMIT;`;
const detail = (start, end) => json(asRole(ADMIN, `SELECT public.get_pnl_commission_detail(${lit(start)}, ${lit(end)});`));
const pnl = (start, end) => json(asRole(ADMIN, `SELECT jsonb_agg(to_jsonb(r)) FROM public.get_bottom_line_pnl(${lit(start)}, ${lit(end)}) r;`));

const readRows = () => json(`SELECT jsonb_build_object(
  'orders', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'number', order_number, 'total', total_price::text)), '[]') FROM public.orders),
  'jobs', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'number', job_number)), '[]') FROM public.jobs),
  'invoices', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'number', invoice_number, 'order', order_id, 'type', invoice_type,
      'status', status, 'gone', deleted_at IS NOT NULL, 'date', invoice_date)), '[]') FROM public.invoices),
  'lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object('invoice', invoice_id, 'cents', extended_cents, 'charge', charge_type, 'fee', is_application_fee, 'product', product_id)), '[]') FROM public.invoice_items),
  'commissions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'rep', recipient, 'order', order_id, 'job', job_id, 'invoice', invoice_id,
      'amount', commission_amount::text, 'returned', returned_cents, 'status', status, 'gone', deleted_at IS NOT NULL, 'replaces', replaces_commission_id)), '[]') FROM public.commissions),
  'takebacks', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'commission', commission_id, 'order', order_id, 'date', recognized_on, 'cents', cents)), '[]') FROM public.commission_return_takebacks));`);

/** Dollar text to whole cents; null for anything that is not a plain amount. */
function toCents(text) {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text ?? '');
  if (!m) return null;
  const frac = (m[3] ?? '').padEnd(3, '0');
  const cents = BigInt(m[2]) * 100n + BigInt(frac.slice(0, 2)) + (frac[2] >= '5' ? 1n : 0n);
  return m[1] ? -cents : cents;
}
const COUNTED = new Set(['posted', 'overdue', 'paid']);
/** The contract's rule, entry by entry, from the raw rows. Shares no code with the migration. */
function expected(rows, start, end) {
  const inRange = (d) => start !== null && end !== null && d >= start && d <= end;
  const invoice = new Map(rows.invoices.map((i) => [i.id, i]));
  const orders = new Map(rows.orders.map((o) => [o.id, o]));
  const jobs = new Map(rows.jobs.map((j) => [j.id, j.number]));
  const reps = new Map(rows.commissions.map((c) => [c.id, c.rep]));
  const product = new Map();
  for (const l of rows.lines) if (l.charge === null && l.fee !== true && l.product !== null) product.set(l.invoice, (product.get(l.invoice) ?? 0n) + BigInt(l.cents));
  const sales = new Map();   // order -> day -> { cents, invoices }
  for (const [inv, cents] of product) {
    const i = invoice.get(inv);
    if (!i.order || i.gone || !COUNTED.has(i.status) || !['chemical_sale', 'misc_charge'].includes(i.type)) continue;
    const days = sales.get(i.order) ?? new Map();
    const day = days.get(i.date) ?? { cents: 0n, invoices: [] };
    day.cents += cents; day.invoices.push(i.number); days.set(i.date, day); sales.set(i.order, days);
  }
  const replaced = new Set(rows.commissions.map((c) => c.replaces).filter(Boolean));
  const out = [];
  const add = (...fields) => out.push(fields.map((f) => f ?? '').join('|'));
  for (const c of rows.commissions) {
    if (c.gone || (c.status === 'cancelled' && replaced.has(c.id))) continue;
    const order = orders.get(c.order);
    if (c.invoice) {
      const i = invoice.get(c.invoice);
      const cents = toCents(c.amount);
      if (i && !i.gone && COUNTED.has(i.status) && inRange(i.date) && cents !== 0n) add(i.date, 'earned', c.rep, order?.number, jobs.get(c.job), i.number, cents);
      continue;
    }
    const whole = toCents(c.amount) + BigInt(c.returned);
    const booked = toCents(order?.total);
    let running = 0n; let most = null; let before = 0n;
    for (const [date, day] of [...(sales.get(c.order) ?? new Map())].sort(([a], [b]) => (a < b ? -1 : 1))) {
      running += day.cents;
      if (most === null || running > most) most = running;
      // half a cent rounds up
      const part = most <= 0n ? 0n : booked === null || booked <= 0n ? whole : (2n * whole * (most < booked ? most : booked) + booked) / (2n * booked);
      if (inRange(date) && part !== before) add(date, 'earned', c.rep, order?.number, '', day.invoices.sort().join(','), part - before);
      before = part;
    }
  }
  for (const t of rows.takebacks) if (inRange(t.date)) add(t.date, 'return', reps.get(t.commission), orders.get(t.order)?.number, '', '', -BigInt(t.cents));
  return out.sort();
}
const flat = (d) => d.entries.map((e) => [e.date, e.kind, e.rep, e.order_number, e.job_number, e.invoices.map((i) => i.number).sort().join(','), e.amount_cents]
  .map((f) => f ?? '').join('|')).sort();
const total = (d, kind) => d.entries.filter((e) => e.kind === kind).reduce((s, e) => s + e.amount_cents, 0);

/** All three answers for a range, compared; returns the detail. */
function agree(label, start, end, rows = readRows()) {
  const d = detail(start, end);
  assert.deepEqual(flat(d), expected(rows, start, end), `${label}: the entries differ from the second calculation`);
  assert.equal(d.earned_cents, total(d, 'earned'), `${label}: earned`);
  assert.equal(d.adjustment_cents, total(d, 'return'), `${label}: adjustments`);
  assert.equal(d.net_cents, d.earned_cents + d.adjustment_cents, `${label}: net`);
  const report = pnl(start, end);
  assert.deepEqual(d.pnl, report, `${label}: the P&L that comes with it`);
  assert.equal(d.net_cents, Math.round(report.find((r) => r.line_item === 'Commissions').amount * 100), `${label}: the P&L's Commissions line`);
  assert.deepEqual([d.start_date, d.end_date], [start, end], `${label}: the dates come back`);
  assert.equal(new Set(d.entries.map((e) => e.kind + e.id)).size, d.entries.length, `${label}: an entry id repeats`);
  return d;
}
const figures = (d) => [d.earned_cents, d.adjustment_cents, d.net_cents];

// ---- sales through the real functions ---------------------------------------------------------------------------
const splits = (list) => `jsonb_build_object('splits', jsonb_build_array(${list.map(([who, pct]) => `jsonb_build_object('recipient',
  (SELECT full_name FROM public.profiles WHERE id = '${who}'), 'recipient_user_id', '${who}', 'percentage', ${pct})`).join(', ')}))`;
function sale(tag, { product = PROD6, quantity = 100, price = 10, cost = 6, reps = [[REP, 100]], twoPayers = false } = {}) {
  const order = scalar(`BEGIN; ${claims(ADMIN)}
    UPDATE public.customers SET standing_discount_pct = 0, default_commission_split = ${splits(reps)} WHERE id = '${CUST}';
    CREATE TEMP TABLE made ON COMMIT DROP AS SELECT (public.create_direct_order('${CUST}', (now() AT TIME ZONE 'America/Chicago')::date, '[PROVER] ${tag}', NULL,
      jsonb_build_array(jsonb_build_object('product_id', '${product}', 'product_name', '[PROVER] Detail', 'quantity', ${quantity},
        'price_per_unit', ${price}, 'unit_cost', ${cost}, 'unit_size', 'Gal')), '${ADMIN}', 'pd-order-${tag}-${RUN}') ->> 'order_id')::uuid AS id;
    ${twoPayers ? `INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents, is_primary, sort_order)
      SELECT id, '${CUST}'::uuid, '[PROVER] main', 50, 0, true, 1 FROM made UNION ALL SELECT id, '${PAYER2}'::uuid, '[PROVER] payer 2', 50, 0, false, 2 FROM made;` : ''}
    SELECT id FROM made; COMMIT;`);
  assert.match(order, /^[0-9a-f-]{36}$/, `fixture ${tag}: no sale (${order})`);
  return order;
}
/** Delivers and posts `quantity`, billed on `day` (null: today). */
function bill(order, quantity, tag, day = null) {
  tx(`DO $s$
    DECLARE v_d uuid; v_inv uuid; v_group uuid;
    BEGIN
      INSERT INTO public.deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        SELECT 'PD-${tag}-${RUN}', o.id, o.customer_id, 'scheduled', (now() AT TIME ZONE 'America/Chicago')::date, '${ADMIN}'
          FROM public.orders o WHERE o.id = '${order}' RETURNING id INTO v_d;
      INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_d, oi.id, oi.product_id, ${quantity}, 'Gal' FROM public.order_items oi WHERE oi.order_id = '${order}';
      PERFORM public.confirm_delivery(v_d, '${ADMIN}', 'pd-confirm-${tag}-${RUN}');
      PERFORM public.complete_delivery(v_d, 'No proof — recorded by office', '${ADMIN}', NULL, NULL, NULL,
        'pd-complete-${tag}-${RUN}', NULL, 'no_proof', 'Real-schema proof; P&L commission detail');
      ${step}
      IF NOT EXISTS (SELECT 1 FROM public.invoices WHERE delivery_id = v_d AND invoice_type <> 'credit_memo') THEN
        PERFORM public.create_invoice_for_unbilled_delivery(v_d, '${ADMIN}', 'pd-invoice-${tag}-${RUN}');
        ${step}
      END IF;
      -- fixture: the day the office puts on the draft (a split payer's: below)
      ${day ? `UPDATE public.invoices SET invoice_date = '${day}', due_date = DATE '${day}' + 30 WHERE delivery_id = v_d AND status = 'draft' AND invoice_group_id IS NULL;` : ''}
      SELECT id, invoice_group_id INTO v_inv, v_group FROM public.invoices WHERE delivery_id = v_d AND status = 'draft' ORDER BY id LIMIT 1;
      IF v_group IS NULL THEN
        PERFORM public.post_invoice(v_inv, public._invoice_post_version(v_inv), 'pd-post-${tag}-${RUN}');
      ELSE
        PERFORM public.post_invoice_group(v_group, '${ADMIN}', (SELECT jsonb_object_agg(i.id, public._invoice_post_version(i.id))
          FROM public.invoices i WHERE i.invoice_group_id = v_group AND i.deleted_at IS NULL), 'pd-post-${tag}-${RUN}');
      END IF;
      ${step}
    END $s$;`);
  // A split payer's invoice is locked to its sale, so its day is written past the lock (only this throwaway database).
  if (day) superuser(`SET session_replication_role = replica; UPDATE public.invoices SET invoice_date = '${day}' WHERE invoice_group_id IS NOT NULL
    AND delivery_id = (SELECT id FROM public.deliveries WHERE delivery_number = 'PD-${tag}-${RUN}');`);
}
/** Returns and credits `quantity`; gives the credit memo. */
function credit(order, quantity, tag) {
  tx(`DO $s$
    DECLARE v_r uuid;
    BEGIN
      v_r := (public.create_return(jsonb_build_object('customer_id', '${CUST}', 'order_id', '${order}', 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', ${quantity}, 'condition', 'unopened', 'restock', false))
           FROM public.order_items oi WHERE oi.order_id = '${order}'), 'pd-ret-${tag}-${RUN}') ->> 'return_id')::uuid;
      ${step}
      PERFORM public.approve_return(v_r, '${ADMIN}', 'pd-ap-${tag}-${RUN}'); ${step}
      PERFORM public.receive_return(v_r, '${ADMIN}', 'pd-rc-${tag}-${RUN}'); ${step}
      PERFORM public.issue_return_credit(v_r, '${ADMIN}', 'pd-ic-${tag}-${RUN}'); ${step}
    END $s$;`);
  return scalar(`SELECT credit_invoice_id FROM public.returns WHERE order_id = '${order}' ORDER BY created_at DESC, id LIMIT 1;`);
}
const voidCredit = (memo, tag) => tx(`SELECT public.void_invoice('${memo}', 'Real-schema proof: credited in error', 'pd-void-${tag}-${RUN}'); ${step}`);

// ---- 7: rows no screen can make today, written directly ---------------------------------------------------------
function oddRows(month) {
  const day = (n) => `${month}-${String(n).padStart(2, '0')}`;
  const O = (n) => id(`e${String(n).padStart(3, '0')}`);
  const P = (cents) => `(NULL, '${PROD6}', ${cents}, false)`;
  const orders = [[1, '1000.00'], [2, '1000.00'], [3, '1000.00'], [4, '0.00'], [5, '50.00'], [6, '1000.00'], [7, '1000.00'], [8, '1400.00'], [9, '1000.00']];
  const invoices = [
    // O1 half billed, lowered by $200, then the rest: $200.00, nothing, then $100.00 as the total passes its old high
    [1, 'chemical_sale', 'posted', day(3), [P(50000)]], [1, 'misc_charge', 'posted', day(4), [P(-20000)]], [1, 'chemical_sale', 'paid', day(6), [P(45000)]],
    // O2 billed 150% over two days: never more than the whole commission
    [2, 'chemical_sale', 'overdue', day(3), [P(80000)]], [2, 'chemical_sale', 'posted', day(9), [P(70000)]],
    // O3 only what does not count: draft, voided, deleted, a credit memo, freight, a fee, an untyped charge
    [3, 'chemical_sale', 'draft', day(3), [P(100000)]], [3, 'chemical_sale', 'voided', day(3), [P(100000)]], [3, 'chemical_sale', 'posted', day(3), [P(100000)], true],
    [3, 'credit_memo', 'posted', day(5), [P(-50000)]],
    [3, 'chemical_sale', 'posted', day(7), ["('freight', NULL, 5000, false)", `(NULL, '${PROD6}', 7000, true)`, '(NULL, NULL, 9000, false)']],
    [4, 'chemical_sale', 'posted', day(8), [P(100)]], [5, 'chemical_sale', 'posted', day(8), [P(100)]],
    [6, 'chemical_sale', 'posted', day(10), [P(100000)]], [7, 'chemical_sale', 'posted', day(11), [P(100000)]],
    // O8 $7.07 on $100.00 of $1,400.00: exactly 50.5 cents
    [8, 'chemical_sale', 'posted', day(12), [P(10000)]],
    // O9 starts below nothing
    [9, 'chemical_sale', 'posted', day(13), [P(-3000)]], [9, 'chemical_sale', 'posted', day(14), [P(103000)]],
    [null, 'field_application', 'posted', day(15), ["(NULL, NULL, 50000, true)"]], [null, 'field_application', 'draft', day(15), ["(NULL, NULL, 50000, true)"]],
  ];
  const inv = (n) => id(`e1${String(n).padStart(3, '0')}`);
  const job = id('e900');
  const c = (n, order, amount, status, extra = {}) => `('${id(`e2${String(n).padStart(3, '0')}`)}', '${CUST}', ${order ? `'${O(order)}'` : 'NULL'}, ${extra.invoice ? `'${job}', '${extra.invoice}'` : 'NULL, NULL'},
    '[PROVER] odd ${n}', ${amount}, '${status}', DATE '${day(1)}', ${extra.replaces ? `'${id(`e2${String(extra.replaces).padStart(3, '0')}`)}'` : 'NULL'}, ${extra.gone ? 'now()' : 'NULL'})`;
  superuser(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.orders (id, order_number, customer_id, total_price, status, order_date) VALUES ${orders.map(([n, t]) => `('${O(n)}', 'PD-ODD-${n}', '${CUST}', ${t}, 'fulfilled', DATE '${day(1)}')`).join(', ')};
    INSERT INTO public.jobs (id, job_number, job_date, customer_id, created_by) VALUES ('${job}', 'PD-JOB-1', DATE '${day(1)}', '${CUST}', '${ADMIN}');
    INSERT INTO public.invoices (id, invoice_number, customer_id, order_id, invoice_type, status, invoice_date, total_amount_cents, created_by, deleted_at, posted_at) VALUES
      ${invoices.map(([o, type, status, date, , gone], k) => `('${inv(k)}', 'PD-ODD-INV-${k}', '${CUST}', ${o ? `'${O(o)}'` : 'NULL'}, '${type}', '${status}', DATE '${date}', 0, '${ADMIN}', ${gone ? 'now()' : 'NULL'}, ${status === 'draft' ? 'NULL' : 'now()'})`).join(', ')};
    ${invoices.map(([, , , , lines], k) => `INSERT INTO public.invoice_items (invoice_id, description, quantity, unit_price_cents, cost_cents, charge_type, product_id, extended_cents, is_application_fee)
      SELECT '${inv(k)}', '[PROVER] odd', 1, l.cents, 0, l.charge, l.product::uuid, l.cents, l.fee FROM (VALUES ${lines.join(', ')}) AS l(charge, product, cents, fee);`).join('\n    ')}
    INSERT INTO public.commissions (id, customer_id, order_id, job_id, invoice_id, recipient, commission_amount, status, order_date, replaces_commission_id, deleted_at) VALUES
      ${[c(1, 1, 400, 'pending'), c(2, 2, 400, 'paid'), c(3, 3, 400, 'pending'), c(4, 4, 25, 'pending'), c(5, 5, 35, 'pending'),
    // O6 replaced twice, the middle copy deleted: only the last counts. O7 cancelled and not replaced: counts; its deleted neighbour does not.
    c(6, 6, 100, 'cancelled'), c(7, 6, 100, 'cancelled', { replaces: 6, gone: true }), c(8, 6, 100, 'pending', { replaces: 7 }),
    c(9, 7, 60, 'cancelled'), c(10, 7, 40, 'pending', { gone: true }), c(11, 8, 7.07, 'pending'), c(12, 9, 400, 'pending'),
    c(13, null, 30, 'pending', { invoice: inv(invoices.length - 2) }), c(14, null, 20, 'pending', { invoice: inv(invoices.length - 1) }),
  ].join(',\n      ')};
    COMMIT;`);
  const d = agree('ODD ROWS', day(1), day(28));
  const by = (rep) => d.entries.filter((e) => e.rep === `[PROVER] odd ${rep}`).map((e) => `${e.date.slice(-2)}:${e.amount_cents}`).join(' ');
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map(by),
    ['03:20000 06:10000', '03:32000 09:8000', '', '08:2500', '08:70', '', '', '10:10000', '11:6000', '', '12:51', '14:40000', '15:3000', ''], 'ODD ROWS: by hand');
  const field = d.entries.find((e) => e.rep === '[PROVER] odd 13');
  assert.deepEqual([field.job_number, field.job_id, field.order_id, field.order_number, field.invoices.length], ['PD-JOB-1', job, null, null, 1], 'ODD ROWS: the field job');
  say('7 ODD ROWS: a lowered bill, over-billing, fees, charges, drafts, voids, credits, replaced rows, a zero booked total and a field job, each as worked out by hand');
}

// ---- 8: the return change's own cases and random sales, read through the detail ----------------------------------
// The detail for a range must add up (the function refuses otherwise), and its return entries must be the ledger's.
const CHECKED = `
  CREATE FUNCTION pg_temp.checked_detail(p_start date, p_end date) RETURNS bigint LANGUAGE plpgsql AS $c$
  DECLARE d jsonb := public.get_pnl_commission_detail(p_start, p_end); v_cut date;
  BEGIN
    IF (d ->> 'net_cents')::bigint IS DISTINCT FROM (SELECT earned_cents FROM public._report_commission_cents_20270203(p_start, p_end))
       OR (d ->> 'net_cents')::bigint IS DISTINCT FROM (SELECT (amount * 100)::bigint FROM public.get_bottom_line_pnl(p_start, p_end) WHERE line_item = 'Commissions')
       OR (d ->> 'adjustment_cents')::bigint IS DISTINCT FROM (SELECT COALESCE(-sum(cents), 0) FROM public.commission_return_takebacks WHERE recognized_on BETWEEN p_start AND p_end)
       OR (d ->> 'net_cents')::bigint IS DISTINCT FROM (SELECT COALESCE(sum((e ->> 'amount_cents')::bigint), 0) FROM jsonb_array_elements(d -> 'entries') e)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(d -> 'entries') e WHERE e ->> 'kind' = 'earned' AND (e ->> 'amount_cents')::bigint < 0) THEN
      RAISE EXCEPTION 'DETAIL_WRONG: % to %: %', p_start, p_end, d;
    END IF;
    v_cut := p_start + floor(random() * (p_end - p_start + 1))::int;
    IF (d ->> 'earned_cents')::bigint IS DISTINCT FROM (public.get_pnl_commission_detail(p_start, v_cut) ->> 'earned_cents')::bigint
         + (public.get_pnl_commission_detail(v_cut + 1, p_end) ->> 'earned_cents')::bigint THEN
      RAISE EXCEPTION 'DETAIL_WRONG: % to % cut at % does not add up', p_start, p_end, v_cut;
    END IF;
    RETURN (d ->> 'net_cents')::bigint;
  END $c$;`;
const only = (sql, a, b, what) => { assert.equal(sql.split(a).length, 2, `RANDOM: cannot place ${what}`); return sql.replace(a, () => b); };
function returnCases() {
  const read = 'SELECT earned_cents FROM public._report_commission_cents_20270203(p_month, (p_month + interval \'1 month - 1 day\')::date) $b$;';
  const chain = only(lf(path.join(SMOKE, 'smoke-commission-follows-returns.sql')), read,
    'SELECT pg_temp.checked_detail(p_month, (p_month + interval \'1 month - 1 day\')::date) $b$;', 'the detail in the return cases');
  const r = psql(`BEGIN;\n${CHECKED}\n${chain}\nROLLBACK;`, { allowFailure: true });
  assert.match(r.stderr, /SMOKE_PASS_ROLLBACK: commission follows credited returns \(A-AK\)/, `RETURN CASES: ${r.stderr.slice(0, 1500)}`);
  say('8a RETURN CASES: all 37 cases of the credited-return change pass when their figures are read through the detail');
}
async function randomSales() {
  const returns = lf(RETURNS_MIGRATION);
  const from = returns.indexOf('CREATE FUNCTION public._commission_return_ledger_20270420(');
  const ledger = returns.slice(from, returns.indexOf('$function$;', from) + 11).replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
    .replaceAll('clock_timestamp()', "current_setting('crt.now')::timestamptz");
  const body = only(lf(path.join(SMOKE, 'random-commission-returns.sql')), 'v_checks := v_checks + 1;',
    "v_checks := v_checks + 1; PERFORM pg_temp.checked_detail(v_day - floor(random() * 90)::int, v_day);", 'the detail in the random sales');
  // The clock the random sales set is put in once, and taken out after; four connections at the same time, all rolled back.
  const was = otherFunctions();
  const real = scalar("SELECT replace(encode(convert_to(pg_get_functiondef(oid), 'UTF8'), 'base64'), E'\\n', '') FROM pg_proc WHERE proname = '_commission_return_ledger_20270420';");
  superuser(ledger);
  assert.notEqual(otherFunctions(), was, 'RANDOM: the clock was not put in');
  const run = (seedValue) => new Promise((resolve) => {
    const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { cwd: ROOT });
    let out = '';
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', () => resolve(out));
    child.stdin.end(`BEGIN; ${claims(ADMIN)} ${CHECKED}\nSET LOCAL crt.seed = '${seedValue}'; SET LOCAL crt.trials = '30';\n${body}`);
  });
  const outs = await Promise.all(['0.37', '-0.81', '0.64', '-0.15'].map(run));
  superuser(Buffer.from(real, 'base64').toString('utf8'));
  assert.equal(otherFunctions(), was, 'RANDOM: the real clock was not put back');
  for (const out of outs) {
    assert.match(out, /FUZZ_PASS: 30 sales/, `RANDOM: ${out.slice(0, 1500)}`);
    say(`8b RANDOM: ${/FUZZ_PASS: ([^\n]*)/.exec(out)[1]}, each read through the detail over a random range cut at a random day`);
  }
}
function randomRanges(today) {
  const rows = readRows();
  let state = 20270101;
  const rnd = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
  const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const ranges = Array.from({ length: 300 }, () => { const a = shift(today, -rnd(160)); const b = shift(a, rnd(rnd(3) ? 20 : 170)); return [a, shift(a, rnd(1 + (Date.parse(b) - Date.parse(a)) / 86400000)), b]; });
  const call = (a, b) => `public.get_pnl_commission_detail('${a}', '${b}')`;
  const answers = json(asRole(ADMIN, `SELECT jsonb_build_array(${Array.from({ length: 6 }, (_, k) => `jsonb_build_array(${ranges.slice(k * 50, k * 50 + 50)
    .map(([a, cut, b]) => `jsonb_build_array(${call(a, b)}, ${call(a, cut)}, ${call(shift(cut, 1), b)}, (SELECT (amount * 100)::bigint FROM public.get_bottom_line_pnl('${a}', '${b}') WHERE line_item = 'Commissions'))`).join(', ')})`).join(', ')});`)).flat();
  let busy = 0;
  for (const [k, [whole, first, second, line]] of answers.entries()) {
    const [a, , b] = ranges[k];
    assert.deepEqual(flat(whole), expected(rows, a, b), `RANGES ${a} to ${b}: the entries differ from the second calculation`);
    assert.equal(whole.net_cents, line, `RANGES ${a} to ${b}: the P&L`);
    assert.deepEqual([...flat(first), ...flat(second)].sort(), flat(whole), `RANGES ${a} to ${b}: the two parts are not the whole`);
    if (whole.entries.length) busy += 1;
  }
  assert.ok(busy > 150, `RANGES: only ${busy} ranges held anything`);
  say(`8c RANGES: 300 random ranges (${busy} with activity): entries, P&L line and both parts of each cut agree`);
}

// ---------------------------------------------------------------------------------------------------------------
const otherFunctions = () => scalar(`SELECT md5(string_agg(p.oid::regprocedure::text || md5(p.prosrc) || COALESCE(p.proacl::text, ''), ',' ORDER BY p.oid::regprocedure::text))
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname <> 'get_pnl_commission_detail';`);
const grants = (fn) => scalar(`SELECT string_agg(a.grantee::regrole || '=' || a.privilege_type, ',' ORDER BY a.grantee::regrole::text) FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a WHERE p.oid = '${fn}'::regprocedure;`);
const tableCounts = () => scalar(`SELECT md5(string_agg(t.relname || ':' || (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) || md5(COALESCE(string_agg(x::text, '','' ORDER BY x::text), '''')) AS n FROM public.%I x', t.relname), false, true, '')))[1]::text, ',' ORDER BY t.relname))
  FROM pg_class t WHERE t.relnamespace = 'public'::regnamespace AND t.relkind = 'r' AND t.relname IN ('orders', 'order_items', 'invoices', 'invoice_items', 'commissions', 'commission_return_takebacks', 'commission_payments', 'returns', 'activity_log', 'idempotency_keys');`);

async function main() {
  buildContainer({ stopBefore: CANDIDATE });
  seed();
  const today = scalar("SELECT (now() AT TIME ZONE 'America/Chicago')::date;");
  const monthStart = `${today.slice(0, 7)}-01`;
  const back = (n) => scalar(`SELECT to_char(DATE '${monthStart}' - interval '${n} months', 'YYYY-MM');`);
  const last = (ym) => scalar(`SELECT (DATE '${ym}-01' + interval '1 month - 1 day')::date;`);

  // 1. APPLY
  assert.equal(scalar(`SELECT to_regprocedure('${FN}') IS NULL;`), 't', 'APPLY: the function exists before the candidate');
  superuser(`CREATE ROLE pd_other_login; ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO pd_other_login;`);
  const before = otherFunctions();
  const applied = applyAsOneMessage(CAND_PATH);
  assert.match(applied.stderr, /POSTFLIGHT_OK/);
  assert.equal(otherFunctions(), before, 'APPLY: another function changed');
  assert.equal(grants(FN), grants('public.get_bottom_line_pnl(date,date)'), 'APPLY: the grants are not the P&L\'s');
  assert.equal(grants(FN), 'authenticated=EXECUTE,postgres=EXECUTE,service_role=EXECUTE');
  assert.match(applyAsOneMessage(CAND_PATH, { allowFailure: true }).stderr, /PNL_COMMISSION_DETAIL_PREFLIGHT: already applied/);
  superuser(`ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM pd_other_login;`);
  say('1 APPLY: new, with exactly the P&L\'s grants; no other function changed; a second apply is refused');

  // 2. NO ACTIVITY
  for (const [a, b] of [[monthStart, today], [null, today], [monthStart, null], [null, null], [today, '2020-01-01']]) {
    const d = agree(`NO ACTIVITY ${a} to ${b}`, a, b);
    assert.deepEqual([...figures(d), d.entries.length], [0, 0, 0, 0]);
  }
  say('2 NO ACTIVITY: zeros, and zeros for a missing date or a range that ends before it starts');

  // 3. OLD RETURN
  const lastMonth = back(1);
  const old = sale('old', { reps: [[REP, 60], [REP2, 40]] });
  bill(old, 100, 'old', `${lastMonth}-05`);
  const oldMemo = credit(old, 20, 'old');
  assert.deepEqual(figures(agree('OLD RETURN, last month', `${lastMonth}-01`, last(lastMonth))), [40000, 0, 40000]);
  let d = agree('OLD RETURN, this month', monthStart, today);
  assert.deepEqual(figures(d), [0, -8000, -8000]);
  assert.deepEqual(d.entries.map((e) => [e.kind, e.date, e.order_id, e.invoices.length]), [['return', today, old, 0], ['return', today, old, 0]]);
  assert.deepEqual(figures(agree('OLD RETURN, both months', `${lastMonth}-01`, today)), [40000, -8000, 32000]);
  voidCredit(oldMemo, 'old');
  d = agree('OLD RETURN, voided', monthStart, today);
  assert.deepEqual([...figures(d), d.entries.map((e) => e.amount_cents).sort((x, y) => x - y)], [0, 0, 0, [-4800, -3200, 3200, 4800]]);
  assert.deepEqual(figures(agree('OLD RETURN, last month after the void', `${lastMonth}-01`, last(lastMonth))), [40000, 0, 40000]);
  say('3 OLD RETURN: last month $400.00 throughout; this month -$80.00 with nothing earned, then $0.00 with all four entries after the void');

  // 4. CENTS
  const a = sale('cents-a', { product: PROD696, quantity: 20, price: 7.91, cost: 6.96 });
  const b = sale('cents-b', { product: PROD696, quantity: 83.2, price: 8.96, cost: 6.96 });
  bill(a, 20, 'cents-a'); bill(b, 83.2, 'cents-b');
  const mine = (x) => x.entries.filter((e) => [a, b].includes(e.order_id)).map((e) => e.amount_cents).sort((x1, x2) => x1 - x2);
  d = agree('CENTS, billed', monthStart, today);
  assert.deepEqual([figures(d), mine(d)], [[18540, 0, 18540], [1900, 16640]]);
  credit(a, 2.5, 'cents-1');
  const second = credit(b, 6, 'cents-2');
  d = agree('CENTS, two returns', monthStart, today);
  assert.deepEqual([figures(d), mine(d)], [[18540, -1438, 17102], [-1200, -238, 1900, 16640]]);
  credit(b, 8.68, 'cents-3');
  d = agree('CENTS, a third return', monthStart, today);
  assert.deepEqual([figures(d), mine(d)], [[18540, -3174, 15366], [-1736, -1200, -238, 1900, 16640]]);
  voidCredit(second, 'cents-2');
  d = agree('CENTS, one voided', monthStart, today);
  assert.deepEqual([figures(d), mine(d)], [[18540, -1974, 16566], [-1736, -1200, -238, 1200, 1900, 16640]]);
  say('4 CENTS: $185.40; less $2.38 and $12.00, $171.02; less $17.36, $153.66; the $12.00 credit voided, $165.66');

  // 5. PARTS
  const partsMonth = back(3);
  const parts = sale('parts', { reps: [[REP, 60], [REP2, 40]], twoPayers: true });
  bill(parts, 30, 'parts-1', `${partsMonth}-10`);
  bill(parts, 70, 'parts-2', `${partsMonth}-20`);
  d = agree('PARTS', `${partsMonth}-01`, last(partsMonth));
  assert.deepEqual(d.entries.map((e) => `${e.date.slice(-2)} ${e.amount_cents} ${e.invoices.length}`).sort(), ['10 4800 2', '10 7200 2', '20 11200 2', '20 16800 2']);
  assert.deepEqual(figures(agree('PARTS, the first day', `${partsMonth}-10`, `${partsMonth}-10`)), [12000, 0, 12000]);
  assert.deepEqual(figures(agree('PARTS, after the first day', `${partsMonth}-11`, last(partsMonth))), [28000, 0, 28000]);
  say('5 PARTS: 30% then 70% billed to two payers for two reps: $72.00 and $48.00, then $168.00 and $112.00, each naming that day\'s two invoices');

  // 6. FIX DELIVERY, and a paid row
  const fixMonth = back(2);
  const fix = sale('fix');
  bill(fix, 100, 'fix', `${fixMonth}-12`);
  superuser(`SET session_replication_role = replica; UPDATE public.commissions SET status = 'paid' WHERE order_id = '${fix}';`);
  assert.deepEqual(figures(agree('PAID', `${fixMonth}-01`, last(fixMonth))), [40000, 0, 40000]);
  superuser(`SET session_replication_role = replica; UPDATE public.commissions SET status = 'pending' WHERE order_id = '${fix}';`);
  const delivery = scalar(`SELECT id FROM public.deliveries WHERE delivery_number = 'PD-fix-${RUN}';`);
  const fixed = psql(`BEGIN; ${claims(ADMIN)} SELECT public.fix_delivery('${delivery}', 'Real-schema proof: wrong quantity', public.preview_fix_delivery('${delivery}') ->> 'plan_token', 'pd-fix-${RUN}'); COMMIT;`, { allowFailure: true });
  assert.equal(fixed.status, 0, `FIX DELIVERY: ${fixed.stderr}`);
  assert.ok(Number(scalar('SELECT count(*) FROM public.commissions WHERE replaces_commission_id IS NOT NULL;')) > 0, 'FIX DELIVERY: no row was replaced');
  assert.deepEqual(figures(agree('FIX DELIVERY, unbilled', `${fixMonth}-01`, last(fixMonth))), [0, 0, 0]);
  say('6 A paid commission still counts; after Fix Delivery takes the bill back nothing is earned, and the replaced row is not counted twice');

  // 7 and 8
  oddRows(back(4));
  returnCases();
  await randomSales();
  randomRanges(today);

  // 9. ACCESS
  const callAs = (uid) => psql(asRole(uid, `SELECT public.get_pnl_commission_detail('${monthStart}', '${today}');`), { allowFailure: true });
  for (const [who, uid] of [['sales rep', REP], ['driver', USERS.driver], ['applicator', USERS.applicator], ['office', OFFICE], ['deactivated admin', ADMIN2], ['unknown person', id('99')]]) {
    const r = callAs(uid);
    assert.notEqual(r.status, 0, `ACCESS: ${who} was answered`);
    assert.match(r.stderr, /Permission denied: requires admin role/, `ACCESS: ${who}: ${r.stderr}`);
    assert.ok(!/net_cents/.test(r.stdout), `ACCESS: ${who} saw figures`);
  }
  assert.match(psql(`BEGIN; SET LOCAL ROLE anon; SELECT public.get_pnl_commission_detail('${monthStart}', '${today}');`, { allowFailure: true }).stderr, /permission denied for function get_pnl_commission_detail/);
  const nobody = psql(`BEGIN; SET LOCAL ROLE authenticated; SELECT public.get_pnl_commission_detail('${monthStart}', '${today}');`, { allowFailure: true });
  assert.notEqual(nobody.status, 0, 'ACCESS: a caller with no sign-in was answered');
  say('9 ACCESS: signed out, sales rep, driver, applicator, office, a deactivated admin and an unknown person are refused');

  const live = psql(`BEGIN;\n${lf(path.join(SMOKE, 'smoke-pnl-commission-detail.sql'))}\nROLLBACK;`, { allowFailure: true });
  assert.match(live.stderr, /SMOKE_PASS_ROLLBACK: P&L commission detail \(28 ranges, two-year net not zero\)/, `LIVE CHAIN: ${live.stderr.slice(0, 800)}`);
  say('9b LIVE CHAIN: the read-only chain for the live run passes here');

  // 10. DRIFT
  const report = scalar("SELECT replace(encode(convert_to(pg_get_functiondef('public._report_commission_cents_20270203(date,date)'::regprocedure), 'UTF8'), 'base64'), E'\\n', '');");
  const planted = only(Buffer.from(report, 'base64').toString('utf8'), 'sum(x.billed - x.taken)', 'sum(x.billed - x.taken) + 1', 'a cent too much');
  const drift = psql(`BEGIN; ${planted}; ${claims(ADMIN)} SET LOCAL ROLE authenticated; SELECT public.get_pnl_commission_detail('${monthStart}', '${today}');`, { allowFailure: true });
  assert.match(drift.stderr, /PNL_COMMISSION_DETAIL_MISMATCH/);
  assert.ok(!/net_cents/.test(drift.stdout), 'DRIFT: figures were shown');
  say('10 DRIFT: with the P&L a cent off its entries the detail refuses to answer');

  // 11. READ ONLY (every call above already ran in a read-only transaction)
  const was = tableCounts();
  agree('READ ONLY', `${back(4)}-01`, today);
  assert.equal(tableCounts(), was, 'READ ONLY: a table changed');
  say('11 READ ONLY: answers in a read-only transaction; orders, invoices, commissions, take-backs, returns, activity and keys are the same after it');

  // 12. SIZE (rolled back)
  const timed = psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.orders (id, order_number, customer_id, total_price, status, order_date)
      SELECT md5('pd-o' || n)::uuid, 'PD-BIG-' || n, '${CUST}', 1000, 'fulfilled', DATE '${today}' - 300 FROM generate_series(1, 4000) n;
    INSERT INTO public.invoices (id, invoice_number, customer_id, order_id, invoice_type, status, invoice_date, total_amount_cents, created_by, posted_at)
      SELECT md5('pd-i' || n || '-' || k)::uuid, 'PD-BIG-' || n || '-' || k, '${CUST}', md5('pd-o' || n)::uuid, 'chemical_sale', 'posted', DATE '${today}' - (n + k * 50) % 300, 33333, '${ADMIN}', now()
        FROM generate_series(1, 4000) n, generate_series(1, 3) k;
    INSERT INTO public.invoice_items (invoice_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, is_application_fee)
      SELECT md5('pd-i' || n || '-' || k)::uuid, '${PROD6}', '[PROVER] big', 1, 11111, 11111, 0, false FROM generate_series(1, 4000) n, generate_series(1, 3) k, generate_series(1, 3) l;
    INSERT INTO public.commissions (customer_id, order_id, recipient, commission_amount, status, order_date)
      SELECT '${CUST}', md5('pd-o' || n)::uuid, '[PROVER] big ' || k, 77.77, 'pending', DATE '${today}' - 300 FROM generate_series(1, 4000) n, generate_series(1, 2) k;
    ANALYZE public.orders, public.invoices, public.invoice_items, public.commissions; -- as a database in use has; the seeding's own can date from when every invoice was a draft
    ${claims(ADMIN)} SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '8s';
    \\timing on
    SELECT jsonb_array_length(public.get_pnl_commission_detail(DATE '${today}' - 365, '${today}') -> 'entries');`, { allowFailure: true });
  assert.equal(timed.status, 0, `SIZE: ${timed.stderr}`);
  const entries = Number(/^\s*(2\d{4})\s*$/m.exec(timed.stdout)?.[1]);
  assert.ok(entries >= 24000, `SIZE: ${timed.stdout.slice(-300)}`);
  say(`12 SIZE: ${entries} entries for a year, ${/Time: ([^\n]*)/.exec(timed.stdout)?.[1]}`);

  // 13. ROLLBACK
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/rev.sql'], { input: lf(path.join(SMOKE, 'pnl-commission-detail-reverse.sql')) });
  docker(['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-1', '-v', 'ON_ERROR_STOP=1', '-f', '/tmp/rev.sql']);
  assert.equal(scalar(`SELECT to_regprocedure('${FN}') IS NULL;`), 't', 'ROLLBACK: the function is left');
  assert.equal(otherFunctions(), before, 'ROLLBACK: another function changed');
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/cand.sql'], { input: lf(CAND_PATH) });
  docker(['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-1', '-v', 'ON_ERROR_STOP=1', '-f', '/tmp/cand.sql']);
  agree('AGAIN', monthStart, today);
  say('13 ROLLBACK: the reverse drops only this function; the candidate applies again and answers the same');
  console.log('PNL_COMMISSION_DETAIL_PROOF_PASS');
}

try { await main(); } finally { if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
