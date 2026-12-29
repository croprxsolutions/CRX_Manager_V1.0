#!/usr/bin/env node
/**
 * Proves 20270502310000_price_mismatch_report on a disposable real-schema PostgreSQL (never production): the quoted
 * price is kept for the order line at its save, in a table no login can read, and the report lists only what was finally invoiced off that price.
 * Every sale goes through the real RPCs (create_direct_order, draw_down_quote, update_order_items, complete_delivery,
 * save_invoice, post_invoice, unpost_invoice, void_invoice), signed in as the screens are.
 *
 * Run: node scripts/smoke/prove-price-mismatch-report-real-schema.mjs (needs Docker). Prints PRICE_MISMATCH_REPORT_PROOF_PASS.
 *   T14_RED=1  skip the apply and report every case (they must fail).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  applyAsOneMessage, buildContainer, claims, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270502310000_price_mismatch_report.sql';
const MIGRATION = `supabase/migrations/${CANDIDATE}`;
const REVERSE = 'scripts/smoke/price-mismatch-report-reverse.sql';
const SMOKE = 'scripts/smoke/smoke-price-mismatch-report.sql';
const RED = process.env.T14_RED === '1';
const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;
const OFFICE = id('e14');
const REP2 = id('e15');
const RUN = Date.now().toString(36);
const PSQL = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
const lf = (file) => readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
const applyFile = (file, flags = []) => docker([...PSQL, ...flags, '-f', '-'], { input: lf(file), allowFailure: true });

// Signed in through PostgREST's role, as the screens call these RPCs; committed unless it fails.
const as = (uid, sql) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`, { allowFailure: true });
function ok(r, what) { assert.equal(r.status, 0, `${what}:\n${r.stdout}\n${r.stderr}`); return r.stdout; }
const err = (r) => (/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '').trim();
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const asAdmin = (sql) => ok(psql(`BEGIN; ${claims(ADMIN)} ${sql} COMMIT;`, { allowFailure: true }), 'fixture');
/** One value read as `uid` (role authenticated): the text after `V=`, or the error. */
function readAs(uid, expr) {
  const r = psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT 'V=' || COALESCE((${expr})::text, '<null>'); ROLLBACK;`, { allowFailure: true });
  return r.status === 0 ? /V=([^\n]*)/.exec(r.stdout)[1] : `ERR ${err(r)}`;
}
/** Sets a product's cost through the governed pricing path, as the product page does. */
function setCost(product, cost, tag) {
  asAdmin(`SELECT public.apply_product_pricing_change_set((r->>'change_set_id')::uuid, r->>'request_fingerprint', '${ADMIN}', 't14-cost-apply-${tag}')
    FROM (SELECT public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', '${product}', 'row_version', (SELECT pricing_version FROM public.products WHERE id = '${product}'),
      'pricing_mode', 'margin_driven', 'new_cost', '${cost}', 'tier1_margin_percent', '20', 'tier2_margin_percent', '25',
      'tier3_margin_percent', '30', 'change_reason', 'T1.4 prover fixture')), '${ADMIN}', 't14-cost-preview-${tag}') AS r) x;`);
}
let customer;
function product(tag, unitSize = 'gal') {
  const p = randomUUID();
  asAdmin(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
      VALUES ('${p}', '[T14 ${RUN}] ${tag}', '${unitSize}', 'liquid', 'Gal');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${p}', 'Main Warehouse', 1000, 0, 'Gal');`);
  setCost(p, '5.00', `${tag}-${RUN}`);
  return p;
}
const version = (q) => scalar(`SELECT row_version FROM public.quotes WHERE id = '${q}';`);
/** A quote for one product, sent to the customer (create_quote_version, 'presented' unless `method`); returns { q, number }. */
function quote(tag, p, price, { unit = 'gal', booking = false, qty = 10, cust = customer, priceUnit = null, method = 'presented' } = {}) {
  const q = randomUUID();
  const s = randomUUID();
  const number = `QT14-${RUN}-${tag}`;
  asAdmin(`INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status, is_planned, commission_split, expires_at)
      VALUES ('${q}', '${number}', '${cust}', '${REP}', '${REP}', 'draft', ${booking},
        jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient', '[UNDO] Rep', 'recipient_user_id', '${REP}', 'percentage', 100))),
        CURRENT_DATE + 60);
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order) VALUES ('${s}', '${q}', 'Field A', 0);
    INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, price_override, current_cost,
        total_units_needed, unit_size, total_price, calc_mode, price_unit)
      VALUES ('${q}', '${s}', '${p}', 0, ${price}, ${price}, 5.00, ${qty}, '${unit}', ${(price * qty).toFixed(2)}, 'units_direct',
        ${priceUnit === null ? 'NULL' : `'${priceUnit}'`});`);
  ok(as(ADMIN, `SELECT public.create_quote_version('${q}', '${ADMIN}', '${method}', 't14-send-${tag}-${RUN}', ${version(q)});`), `send ${tag}`);
  assert.equal(scalar(`SELECT status FROM public.quotes WHERE id = '${q}';`), 'sent');
  return { q, number };
}
/** Re-saves a sent one-line quote through save_quote (the screen's path) at `price`; `confirmed` = "Grower agreed". */
function resave(q, p, price, tag, { confirmed = false, header = {} } = {}) {
  const h = JSON.parse(scalar(`SELECT jsonb_build_object('quote_number', quote_number, 'status', status, 'tier', tier,
    'commission_split', commission_split, 'customer_id', customer_id, 'is_planned', is_planned, 'valid_days', valid_days,
    'row_version_expected', row_version, 'section_ids_v1', true) FROM public.quotes WHERE id = '${q}';`));
  const sec = scalar(`SELECT id FROM public.quote_sections WHERE quote_id = '${q}';`);
  const item = scalar(`SELECT id FROM public.quote_items WHERE quote_id = '${q}';`);
  const sections = [{ id: sec, section_name: 'Field A', sort_order: 0, client_key: 's-a', items: [{ id: item, product_id: p, sort_order: 0,
    client_key: 'a-0', calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal', price_override: price,
    ...(confirmed ? { grower_confirmed: true } : {}) }] }];
  return as(ADMIN, `SELECT public.save_quote('${q}', ${lit({ ...h, ...header })}, ${lit(sections)}, '${ADMIN}', 't14-resave-${tag}-${RUN}');`);
}
/** A New Order direct sale by `uid` of `qty` units at `price` dollars; returns { order, line } or { error }. */
function direct(uid, p, price, tag, unit = 'gal', qty = 2) {
  const items = [{ product_id: p, product_name: `[T14] ${tag}`, quantity: qty, price_per_unit: price, unit_cost: 5, unit_size: unit }];
  const r = as(uid, `SELECT 'ORDER=' || (public.create_direct_order(p_customer_id => '${customer}', p_order_date => CURRENT_DATE,
    p_order_name => '[T14] ${tag}', p_items => ${lit(items)}, p_performed_by => '${uid}', p_idempotency_key => 't14-order-${tag}-${RUN}') ->> 'order_id');`);
  if (r.status !== 0) return { error: err(r), stderr: r.stderr };
  const order = /ORDER=([0-9a-f-]{36})/.exec(r.stdout)[1];
  return { order, line: scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}';`), stderr: r.stderr };
}
/** Delivers an order in full and completes it; returns the delivery's draft invoice. */
function deliver(order, tag) {
  const d = randomUUID();
  const lines = JSON.parse(scalar(`SELECT jsonb_agg(jsonb_build_array(id, product_id, quantity_remaining)) FROM public.order_items WHERE order_id = '${order}';`));
  asAdmin(`INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by, assigned_driver)
      VALUES ('${d}', 'DT14-${RUN}-${tag}', '${order}', '${customer}', CURRENT_DATE, 'scheduled', '${ADMIN}', '${DRIVER}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size) VALUES
      ${lines.map(([line, p, q]) => `('${d}', '${line}', '${p}', ${q}, 0, 'Gal')`).join(', ')};`);
  ok(as(ADMIN, `SELECT public.confirm_delivery('${d}', '${ADMIN}', 't14-start-${tag}-${RUN}');`), 'start load');
  ok(as(ADMIN, `SELECT public.complete_delivery(p_delivery_id => '${d}', p_signed_by => 'No proof — recorded by office',
    p_performed_by => '${ADMIN}', p_quantities => NULL, p_idempotency_key => 't14-done-${tag}-${RUN}', p_evidence => 'no_proof',
    p_evidence_ref => '[T14] fixture');`), 'complete load');
  return scalar(`SELECT id FROM public.invoices WHERE delivery_id = '${d}' AND deleted_at IS NULL AND status = 'draft';`);
}
/** round(cents x quantity) as PostgreSQL's numeric does it (half away from zero), quantity with up to 4 decimals. */
function exactExtended(cents, quantity) {
  const [whole, frac = ''] = String(quantity).split('.');
  const product = BigInt(cents) * BigInt(`${whole}${frac.padEnd(4, '0').slice(0, 4)}`);
  const sign = product < 0n ? -1n : 1n;
  return Number(sign * ((sign * product + 5000n) / 10000n));
}
/** save_invoice as `uid`: every product line as the draft holds it, `patch` applied to each. */
function saveInvoice(uid, inv, key, patch = {}) {
  const items = JSON.parse(scalar(`SELECT COALESCE(jsonb_agg(jsonb_build_object('id', it.id, 'order_item_id', it.order_item_id, 'product_id', it.product_id,
      'description', it.description, 'quantity', it.quantity, 'unit_price_cents', it.unit_price_cents, 'extended_cents', it.extended_cents,
      'cost_cents', it.cost_cents, 'sort_order', it.sort_order, 'unit_size', it.unit_size, 'notes', it.notes,
      'loaded_price_cents', it.unit_price_cents) ORDER BY it.sort_order), '[]')
    FROM public.invoice_items it WHERE it.invoice_id = '${inv}' AND it.charge_type IS NULL;`))
    .map((i) => ({ ...i, ...patch, extended_cents: exactExtended(patch.unit_price_cents ?? i.unit_price_cents, i.quantity) }));
  const hdr = JSON.parse(scalar(`SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type, 'status', i.status,
      'season', i.season, 'salesman_id', i.salesman_id, 'invoice_date', i.invoice_date, 'payment_terms', i.payment_terms,
      'header_notes', i.header_notes, 'footer_notes', i.footer_notes) FROM public.invoices i WHERE i.id = '${inv}';`));
  return as(uid, `SELECT public.save_invoice(${lit(hdr)}, ${lit(items)}, 't14-inv-${key}-${RUN}');`);
}
/** update_order_items as admin: one line's price changed, as the order page saves it. */
const editLine = (order, line, p, price, key, qty = 2, unit = 'gal') => as(ADMIN, `SELECT public.update_order_items('${order}', ${lit([{ id: line,
  product_id: p, product_name: '[T14] edited', unit_size: unit, cost_per_unit: 5, price_per_unit: price, total_units_needed: qty }])},
  '${ADMIN}', 't14-edit-${key}-${RUN}', (SELECT row_version FROM public.orders WHERE id = '${order}'));`);
/** The kept quote price of an order line, in cents; null when no quote answered; undefined when the line has no row. */
const kept = (line) => { const v = scalar(`SELECT COALESCE(quoted_price_cents::text, 'none') FROM public.order_item_quote_prices WHERE order_item_id = '${line}';`);
  if (v === '') return undefined;
  return v === 'none' ? null : Number(v); };
/** Which pricing of the line the kept row is for: a new value at every change of price, product, unit or quote line. */
const pricing = (line) => scalar(`SELECT pricing_id FROM public.order_item_quote_prices WHERE order_item_id = '${line}';`);
const invoiceLine = (inv, p) => scalar(`SELECT id FROM public.invoice_items WHERE invoice_id = '${inv}' AND product_id = '${p}';`);
const post = (inv, key) => as(ADMIN, `SELECT public.post_invoice('${inv}', '${scalar(`SELECT public._invoice_post_version('${inv}');`)}', 't14-post-${key}-${RUN}');`);
/** The report's row for one invoice line, read as `uid`, or null. */
function reportRow(line, uid = ADMIN) {
  const v = readAs(uid, `(SELECT to_jsonb(r) FROM public.get_price_mismatch_report(CURRENT_DATE - 2, CURRENT_DATE + 1) r WHERE r.line_id = '${line}')`);
  if (v.startsWith('ERR')) throw new Error(v);
  return v === '<null>' ? null : JSON.parse(v);
}
const why = (line, reason, charged = 725, quoted = 850) => ({ line_id: line, reason, charged_cents: charged, quoted_cents: quoted });
const reasons = (uid, entries, key) => {
  const r = as(uid, `SELECT 'N=' || public.set_price_mismatch_reasons(${lit(entries)}, '${uid}', 't14-why-${key}-${RUN}');`);
  return r.status === 0 ? Number(/N=(\d+)/.exec(r.stdout)[1]) : `ERR ${err(r)}`;
};

/** Every function, trigger, grant and policy in public, for an exact before/after comparison. */
const catalog = () => scalar(`SELECT md5(concat_ws('|',
  (SELECT string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) || COALESCE(p.proacl::text, ''), ',' ORDER BY p.oid::regprocedure::text)
     FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'),
  (SELECT string_agg(pg_get_triggerdef(t.oid), ',' ORDER BY pg_get_triggerdef(t.oid)) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal),
  (SELECT string_agg(c.relname || COALESCE(c.relacl::text, ''), ',' ORDER BY c.relname) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace),
  (SELECT string_agg(a.attrelid::regclass::text || a.attname || COALESCE(a.attacl::text, ''), ',' ORDER BY a.attrelid::regclass::text, a.attname) FROM pg_attribute a
    WHERE a.attrelid = 'public.order_items'::regclass AND NOT a.attisdropped AND a.attnum > 0),
  (SELECT string_agg(c.conrelid::regclass::text || c.conname || pg_get_constraintdef(c.oid), ',' ORDER BY c.conrelid::regclass::text, c.conname) FROM pg_constraint c
    WHERE c.connamespace = 'public'::regnamespace),
  (SELECT string_agg(c.relname, ',' ORDER BY c.relname) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relrowsecurity),
  (SELECT string_agg(pol.polname || pol.polrelid::regclass::text || COALESCE(pg_get_expr(pol.polqual, pol.polrelid), ''), ',' ORDER BY pol.polname, pol.polrelid::regclass::text) FROM pg_policy pol)));`);

let failures = 0;
function check(label, fn) {
  try { fn(); console.log(`PASS ${label}`); } catch (e) {
    if (!RED) throw e;
    failures += 1;
    console.log(`FAIL ${label}: ${String(e.message).split('\n').slice(0, 2).join(' | ')}`);
  }
}

function seed() {
  if (scalar(`SELECT count(*) FROM public.profiles WHERE id = '${ADMIN}';`) === '0') seedUsers();
  if (scalar(`SELECT count(*) FROM public.profiles WHERE id = '${OFFICE}' AND role = 'office';`) === '0') {
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${OFFICE}', 't14-office@example.invalid', '{"full_name":"[T14] Office","role":"driver"}'::jsonb) ON CONFLICT (id) DO NOTHING;`);
    ok(as(ADMIN, `SELECT public.admin_update_profile('${OFFICE}', 'office', NULL, NULL, NULL, NULL, 't14-office-${RUN}');`), 'make Office');
  }
  if (scalar(`SELECT count(*) FROM public.profiles WHERE id = '${REP2}' AND role = 'sales_rep';`) === '0') {
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${REP2}', 't14-rep2@example.invalid', '{"full_name":"[T14] Rep 2","role":"sales_rep"}'::jsonb) ON CONFLICT (id) DO NOTHING;`);
    assert.equal(scalar(`SELECT role FROM public.profiles WHERE id = '${REP2}';`), 'sales_rep');
  }
  customer = randomUUID();
  asAdmin(`INSERT INTO public.customers (id, farm_name, assigned_sales_rep) VALUES ('${customer}', 'ZZ Test Farms (fake) ${RUN}', '${REP}');`);
}

function main() {
  buildContainer({ stopBefore: CANDIDATE });
  seed();
  const P0 = product('p0');
  quote('q0', P0, 8.5);
  const early = direct(REP, P0, 7.25, 'p0');
  const PQ = product('pq');
  const qEarly = quote('q-early', PQ, 8.5);
  ok(as(ADMIN, `SELECT public.convert_quote_to_order('${qEarly.q}', '${ADMIN}', 't14-early-${RUN}', ${version(qEarly.q)}, NULL);`), 'convert before the apply');
  const before = catalog();
  let after = before;
  if (!RED) {
    assert.match(applyFile(MIGRATION).stderr, /PRICE_MISMATCH_REPORT_NOT_IN_TRANSACTION/, 'outside one transaction the file refuses');
    assert.equal(catalog(), before, 'the refused run changed nothing');
    const applied = applyAsOneMessage(path.join(ROOT, MIGRATION), { allowFailure: true });
    assert.equal(applied.status, 0, applied.stderr);
    after = catalog();
    assert.notEqual(after, before);
    console.log('[apply] refused in autocommit, applied as one message');
  }

  // 1-2. Ordered and invoiced below the quote: listed once posted, off again when un-posted or voided.
  const P1 = product('p1');
  const q1 = quote('q1', P1, 8.5);
  const o1 = direct(REP, P1, 7.25, 'p1');
  const inv1 = deliver(o1.order, 'p1');
  const line1 = invoiceLine(inv1, P1);
  const reasonRows = (line) => scalar(`SELECT count(*) FROM public.financial_audit_log WHERE new_values ->> 'order_item_id' = '${line}' AND new_values ->> 'kind' = 'quote_price_reason';`);
  check('1 the order line keeps the $8.50 quote; the rep gives a reason and it stays', () => {
    assert.equal(kept(o1.line), 850);
    assert.equal(reasons(REP2, [why(o1.line, 'Guess')], 'other'), 0, 'another rep: not the pricer, not the order\'s rep');
    assert.equal(reasons(REP, [why(o1.line, 'Asked against $9.00', 725, 900)], 'quoted'), 0, 'the screen showed another quoted price than the one kept');
    assert.match(err(as(REP, `SELECT public.set_price_mismatch_reasons('[]'::jsonb, '${REP}', NULL);`)), /IDEMPOTENCY_KEY_REQUIRED/);
    assert.match(String(reasons(REP, [{ line_id: o1.line, reason: 'x', charged_cents: 725 }], 'shape')), /PRICE_MISMATCH_REASONS_INVALID/, 'no quoted price sent');
    assert.equal(reasons(REP, [why(o1.line, 'Matched a competitor')], 'own'), 1);
    assert.equal(reasons(REP, [why(o1.line, 'Matched a competitor')], 'own'), 1, 'a retry returns its first answer');
    assert.equal(reasons(REP, [why(o1.line, 'Another story')], 'own-2'), 0, 'the first reason stays');
    assert.equal(reasons(ADMIN, [why(o1.line, 'Admin says')], 'admin-2'), 0, 'for an admin too');
    assert.equal(reasonRows(o1.line), '1');
  });
  check('2 draft: not listed; posted: listed; un-posted: not; posted again and voided: not', () => {
    assert.equal(reportRow(line1), null);
    ok(post(inv1, 'p1'), 'post');
    const r = reportRow(line1);
    assert.deepEqual([r.quote_id, r.quote_number, r.quote_price_cents, r.charged_price_cents, r.difference_cents, Number(r.quantity), r.line_difference_cents, r.actor_user_id, r.reason, r.invoice_id],
      [q1.q, q1.number, 850, 725, -125, 2, -250, REP, 'Matched a competitor', inv1]);
    ok(as(ADMIN, `SELECT public.unpost_invoice(p_invoice_id => '${inv1}', p_performed_by => '${ADMIN}', p_idempotency_key => 't14-unpost-${RUN}');`), 'un-post');
    assert.equal(reportRow(line1), null);
    ok(post(inv1, 'p1b'), 'post again');
    assert.notEqual(reportRow(line1), null);
    ok(as(ADMIN, `SELECT public.void_invoice(p_invoice_id => '${inv1}', p_void_reason => '[T14] void', p_idempotency_key => 't14-void-${RUN}');`), 'void');
    assert.equal(reportRow(line1), null);
  });

  // 3-4. Mason's rule 8: only the invoice counts.
  const P3 = product('p3');
  quote('q3', P3, 8.5);
  const o3 = direct(REP, P3, 7.25, 'p3');
  const inv3 = deliver(o3.order, 'p3');
  check('3 ordered at $7.25, invoiced at the quoted $8.50: not listed', () => {
    ok(saveInvoice(REP, inv3, 'p3', { unit_price_cents: 850, price_change_reason: 'Back to the quote' }), 'save');
    ok(post(inv3, 'p3'), 'post');
    assert.equal(reportRow(invoiceLine(inv3, P3)), null);
  });
  const P4 = product('p4');
  quote('q4', P4, 8.5);
  const o4 = direct(REP, P4, 8.5, 'p4');
  const inv4 = deliver(o4.order, 'p4');
  check('4 ordered at the quote, invoiced at $8.00: listed with the invoice reason and who changed it', () => {
    ok(saveInvoice(ADMIN, inv4, 'p4', { unit_price_cents: 800, price_change_reason: 'Damaged jugs' }), 'save');
    ok(post(inv4, 'p4'), 'post');
    const r = reportRow(invoiceLine(inv4, P4));
    assert.deepEqual([r.quote_price_cents, r.charged_price_cents, r.reason, r.actor_user_id], [850, 800, 'Damaged jugs', ADMIN]);
  });

  // 5. Mason's rule 9: an invoice to a customer other than the order's is not compared, even with a quote of its own.
  const P5 = product('p5');
  quote('q5', P5, 8.5);
  const o5 = direct(REP, P5, 7.25, 'p5');
  const inv5 = deliver(o5.order, 'p5');
  check('5 split bill: the order customer is listed, another payer is not', () => {
    ok(post(inv5, 'p5'), 'post');
    const line = invoiceLine(inv5, P5);
    assert.notEqual(reportRow(line), null);
    const payer = randomUUID();
    asAdmin(`INSERT INTO public.customers (id, farm_name, assigned_sales_rep) VALUES ('${payer}', 'ZZ Test Payer (fake) ${RUN}', '${REP}');`);
    quote('q5-payer', P5, 12, { cust: payer });
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.invoices SET customer_id = '${payer}' WHERE id = '${inv5}'; COMMIT;`);
    assert.equal(reportRow(line), null);
  });

  // 6. The order-edit rule.
  const P6 = product('p6');
  const q6 = quote('q6', P6, 8.5);
  const o6 = direct(REP, P6, 7.25, 'p6');
  const by = (line) => scalar(`SELECT priced_by FROM public.order_item_quote_prices WHERE order_item_id = '${line}';`);
  check('6 quantity edit keeps the kept price and who; a price edit takes the quote in force; after expiry the kept price stays', () => {
    const newer = quote('q6-newer', P6, 9);
    const first = pricing(o6.line);
    ok(editLine(o6.order, o6.line, P6, 7.25, 'p6-qty', 3), 'quantity edit');
    assert.deepEqual([kept(o6.line), by(o6.line), pricing(o6.line)], [850, REP, first]);
    ok(editLine(o6.order, o6.line, P6, 8.75, 'p6-price', 3), 'price edit');
    assert.deepEqual([kept(o6.line), by(o6.line)], [900, ADMIN]);
    assert.notEqual(pricing(o6.line), first);
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.quotes SET expires_at = CURRENT_DATE - 5 WHERE id IN ('${q6.q}', '${newer.q}'); COMMIT;`);
    ok(editLine(o6.order, o6.line, P6, 7, 'p6-late', 3), 'price edit after expiry');
    assert.equal(kept(o6.line), 900);
  });
  check('6b another product on the line: the old quoted price does not stay', () => {
    const other = product('p6-other');
    ok(editLine(o6.order, o6.line, other, 7, 'p6-swap', 3), 'swap');
    assert.equal(kept(o6.line), null);
  });
  check('6c no login, signed-out caller or service key can read or write the kept prices; the order line does not carry them', () => {
    const T = 'public.order_item_quote_prices';
    const tries = [`SELECT * FROM ${T}`, `INSERT INTO ${T} (order_item_id) VALUES ('${o4.line}')`, `UPDATE ${T} SET quoted_price_cents = 1`, `DELETE FROM ${T}`];
    for (const [role, uid] of [...[ADMIN, OFFICE, REP, DRIVER, APPLICATOR].map((u) => ['authenticated', u]), ['anon', null], ['service_role', null]]) {
      for (const sql of tries) {
        const r = psql(`BEGIN; ${uid ? claims(uid) : ''} SET LOCAL ROLE ${role}; ${sql}; ROLLBACK;`, { allowFailure: true });
        assert.match(r.stderr, /permission denied for table order_item_quote_prices/, `${role} ${uid}: ${sql}`);
      }
    }
    assert.equal(scalar(`SELECT has_table_privilege('metabase_ro', '${T}', 'SELECT, INSERT, UPDATE, DELETE') OR has_any_column_privilege('metabase_ro', '${T}', 'SELECT, INSERT, UPDATE');`), 'f', 'the reporting login');
    assert.deepEqual([kept(o4.line), by(o4.line)], [850, REP]);
    assert.equal(scalar(`SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.order_items'::regclass AND NOT attisdropped
      AND attname IN ('quoted_price_cents', 'quoted_quote_id', 'priced_by');`), '0');
    // Row security is the second lock: with a read granted by mistake, still only an admin sees a row.
    for (const [uid, sees] of [[ADMIN, true], [OFFICE, false], [REP, false], [DRIVER, false], [APPLICATOR, false]]) {
      const out = scalar(`BEGIN; GRANT SELECT ON ${T} TO authenticated; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT 'SEES=' || (count(*) > 0) FROM ${T}; ROLLBACK;`);
      assert.match(out, new RegExp(`SEES=${sees}`), `row security for ${uid}`);
    }
  });
  check('6d a removed line takes its kept price with it', () => {
    const p = product('p6-gone');
    quote('q6-gone', p, 8.5);
    const o = direct(REP, p, 7.25, 'p6-gone');
    assert.equal(kept(o.line), 850);
    // The order page sends the lines it keeps; the one left out is deleted.
    ok(editLine(o.order, null, p, 7.25, 'p6-gone'), 'replace the line');
    assert.equal(scalar(`SELECT (SELECT count(*) FROM public.order_items WHERE id = '${o.line}') + (SELECT count(*) FROM public.order_item_quote_prices WHERE order_item_id = '${o.line}');`), '0');
  });

  // 7. A booking draw keeps the version it was drawn from, not a price sent later.
  const P7 = product('p7');
  const booking = quote('q7', P7, 8.5, { booking: true });
  const draw = as(REP, `SELECT public.draw_down_quote('${booking.q}', '[{"product_id": "${P7}", "quantity": 4}]'::jsonb, '${REP}',
    't14-draw-${RUN}', NULL, ${version(booking.q)});`);
  check('7 draw: kept at the version drawn from; at the booked price not listed; cut on the invoice, listed against it', () => {
    ok(draw, 'draw');
    const order = scalar(`SELECT id FROM public.orders WHERE quote_id = '${booking.q}' AND booking_draw;`);
    const line = scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}';`);
    assert.equal(kept(line), 850);
    ok(resave(booking.q, P7, 9, 'q7', { confirmed: true }), 're-price the booking');
    ok(as(ADMIN, `SELECT public.create_quote_version('${booking.q}', '${ADMIN}', 'presented', 't14-resend-${RUN}', ${version(booking.q)});`), 're-send');
    const inv = deliver(order, 'p7');
    ok(saveInvoice(ADMIN, inv, 'p7', { unit_price_cents: 800, price_change_reason: 'Cut' }), 'save');
    ok(post(inv, 'p7'), 'post');
    const r = reportRow(invoiceLine(inv, P7));
    assert.deepEqual([kept(line), r.quote_price_cents, r.charged_price_cents, r.quote_id], [850, 850, 800, booking.q]);
  });

  // 7b. A converted quote: the line is made by convert_quote_to_order, then cut on the order.
  const P10 = product('p10');
  const q10 = quote('q10', P10, 8.5);
  check('7b converted quote: kept at the quoted price; at that price not listed; cut on the order, listed', () => {
    ok(as(ADMIN, `SELECT public.convert_quote_to_order('${q10.q}', '${ADMIN}', 't14-convert-${RUN}', ${version(q10.q)}, NULL);`), 'convert');
    const order = scalar(`SELECT id FROM public.orders WHERE quote_id = '${q10.q}';`);
    const line = scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}';`);
    assert.equal(kept(line), 850);
    ok(editLine(order, line, P10, 8, 'p10', 10), 'price edit');
    assert.deepEqual([kept(line), by(line)], [850, ADMIN]);
    const inv = deliver(order, 'p10');
    ok(post(inv, 'p10'), 'post');
    const r = reportRow(invoiceLine(inv, P10));
    assert.deepEqual([r.quote_price_cents, r.charged_price_cents, r.quote_id, r.actor_user_id, r.reason], [850, 800, q10.q, ADMIN, null]);
  });

  // 8. Billed after the quote expired.
  const P8 = product('p8');
  const q8 = quote('q8', P8, 8.5);
  const o8 = direct(REP, P8, 7.25, 'p8');
  psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.quotes SET expires_at = CURRENT_DATE - 5 WHERE id = '${q8.q}'; COMMIT;`);
  const inv8 = deliver(o8.order, 'p8');
  check('8 invoiced after the quote expired: still compared; Office, a rep, a driver and an applicator are refused the report', () => {
    ok(post(inv8, 'p8'), 'post');
    const line = invoiceLine(inv8, P8);
    assert.equal(reportRow(line).difference_cents, -125);
    for (const uid of [OFFICE, REP, DRIVER, APPLICATOR]) assert.throws(() => reportRow(line, uid), /NOT_AUTHORIZED/);
    for (const uid of [OFFICE, DRIVER, APPLICATOR]) assert.match(String(reasons(uid, [why(o8.line, 'x')], `p8-${uid}`)), /^ERR NOT_AUTHORIZED/);
    assert.match(readAs(DRIVER, `(SELECT count(*) FROM public.order_items)`), /^0$/, 'a driver reads no order line');
  });

  // A line saved before the apply has no row until it is priced again.
  if (!RED) check('8b a line saved before the apply: a quantity edit adds nothing, a price edit keeps the quote in force', () => {
    assert.equal(kept(early.line), undefined);
    ok(editLine(early.order, early.line, P0, 7.25, 'p0-qty', 3), 'quantity edit');
    assert.equal(kept(early.line), undefined);
    ok(editLine(early.order, early.line, P0, 7, 'p0-price', 3), 'price edit');
    assert.deepEqual([kept(early.line), by(early.line)], [850, ADMIN]);
  });

  if (!RED) check('8c an order made from a quote before the apply: its first price edit keeps the quoted price and takes a reason; a later one keeps that quoted price', () => {
    const order = scalar(`SELECT id FROM public.orders WHERE quote_id = '${qEarly.q}';`);
    const line = scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}' AND quote_item_id IS NOT NULL;`);
    assert.ok(line, 'the line names its quote line');
    assert.equal(kept(line), undefined);
    ok(editLine(order, line, PQ, 7.25, 'pq-1', 10), 'price edit');
    assert.deepEqual([kept(line), by(line)], [850, ADMIN]);
    assert.equal(reasons(ADMIN, [why(line, 'Old order')], 'pq'), 1);
    ok(resave(qEarly.q, PQ, 9, 'q-early', { confirmed: true }), 're-price the quote');
    ok(as(ADMIN, `SELECT public.create_quote_version('${qEarly.q}', '${ADMIN}', 'presented', 't14-resend-early-${RUN}', ${version(qEarly.q)});`), 're-send');
    ok(editLine(order, line, PQ, 7, 'pq-2', 10), 'second price edit');
    assert.equal(kept(line), 850, 'once kept, the version the line was made from stays');
  });

  // 10-13. Whose reason, for which pricing.
  const P11 = product('p11');
  quote('q11', P11, 8.5);
  const o11 = direct(REP, P11, 7.25, 'p11');
  const inv11 = deliver(o11.order, 'p11');
  check('10 the order goes to another rep: that rep gives the first reason; the rep who set the price cannot replace it, billed or not', () => {
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.orders SET salesman_id = '${REP2}' WHERE id = '${o11.order}'; COMMIT;`);
    assert.equal(reasons(REP2, [why(o11.line, 'Volume deal')], 'p11-new-rep'), 1);
    assert.equal(reasons(REP, [why(o11.line, 'Replaced')], 'p11-old-rep'), 0);
    ok(post(inv11, 'p11'), 'post');
    assert.equal(reasons(REP, [why(o11.line, 'Replaced')], 'p11-old-rep-2'), 0);
    const r = reportRow(invoiceLine(inv11, P11));
    assert.deepEqual([r.reason, r.actor_user_id], ['Volume deal', REP]);
  });
  check('11 an admin gives the first reason on a line someone else priced', () => {
    const p = product('p11b');
    quote('q11b', p, 8.5);
    const o = direct(REP, p, 7.25, 'p11b');
    assert.equal(reasons(ADMIN, [why(o.line, 'Agreed by phone')], 'p11b-admin'), 1);
    assert.equal(reasons(REP, [why(o.line, 'Late')], 'p11b-rep'), 0);
  });
  check('12 $7.25 with a reason, then $8.00, then $7.25 left blank: the old reason does not come back; the new pricing takes its own', () => {
    const p = product('p12');
    quote('q12', p, 8.5);
    const o = direct(ADMIN, p, 7.25, 'p12');
    assert.equal(reasons(ADMIN, [why(o.line, 'First deal')], 'p12-first'), 1);
    ok(editLine(o.order, o.line, p, 8, 'p12-up'), 'to $8.00');
    ok(editLine(o.order, o.line, p, 7.25, 'p12-back'), 'back to $7.25');
    const inv = deliver(o.order, 'p12');
    ok(post(inv, 'p12'), 'post');
    assert.equal(reportRow(invoiceLine(inv, p)).reason, null);
    assert.equal(reasons(ADMIN, [why(o.line, 'Second deal')], 'p12-second'), 1);
    assert.equal(reportRow(invoiceLine(inv, p)).reason, 'Second deal');
  });
  check('13 the difference on the line is the bill\'s own amount less the quoted price for that quantity', () => {
    const p = product('p13');
    quote('q13', p, 10.02);
    const o = direct(REP, p, 10.01, 'p13', 'gal', 0.5);
    const inv = deliver(o.order, 'p13');
    ok(post(inv, 'p13'), 'post');
    const line = invoiceLine(inv, p);
    const r = reportRow(line);
    // Half a gallon: billed $5.01 (500.5 cents), and $5.01 at the quote. The bill is the same, though the price is a cent lower.
    assert.equal(scalar(`SELECT extended_cents FROM public.invoice_items WHERE id = '${line}';`), '501');
    assert.deepEqual([r.difference_cents, r.line_difference_cents], [-1, 0]);
  });

  // 14. A rush order: nothing is kept until its price is set.
  check('14 rush order: no kept price while pricing is pending; Finalize Pricing keeps the quote in force then, at $0 too', () => {
    const p = product('p14');
    const q = quote('q14', p, 8.5);
    const rush = (tag) => {
      const r = as(REP, `SELECT 'ORDER=' || (public.create_rush_order(p_customer_id => '${customer}', p_items => ${lit([{ product_id: p, qty: 2 }])},
        p_performed_by => '${REP}', p_idempotency_key => 't14-rush-${tag}-${RUN}') ->> 'order_id');`);
      const order = /ORDER=([0-9a-f-]{36})/.exec(ok(r, 'rush order'))[1];
      return { order, line: scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}' AND pricing_pending;`) };
    };
    const finalize = (o, price, tag) => ok(as(ADMIN, `SELECT public.price_order('${o.order}', ${lit([{ order_item_id: o.line, price,
      ...(price < 5 ? { below_cost_reason: '[T14] sample' } : {}) }])}, '${ADMIN}', 't14-price-${tag}-${RUN}');`), 'finalize pricing');
    const normal = rush('normal');
    const free = rush('free');
    assert.deepEqual([kept(normal.line), kept(free.line)], [undefined, undefined]);
    ok(resave(q.q, p, 9, 'q14', { confirmed: true }), 're-price the quote');
    ok(as(ADMIN, `SELECT public.create_quote_version('${q.q}', '${ADMIN}', 'presented', 't14-resend14-${RUN}', ${version(q.q)});`), 're-send');
    finalize(normal, 8.75, 'normal');
    finalize(free, 0, 'free');
    assert.deepEqual([kept(normal.line), by(normal.line), kept(free.line), by(free.line)], [900, ADMIN, 900, ADMIN]);
  });

  // 15. Only a version that reached the customer: the quote screen saves the version, then emails it.
  // An email_log row as send-email writes it; one from before send_lock_key names only the PDF.
  const emailed = (q, status, { legacy = false } = {}) => psql(`INSERT INTO public.email_log (customer_id, recipient_email, email_type, subject,
      attachment_name, status, idempotency_key, send_lock_key)
    SELECT customer_id, 'zz-test@example.invalid', 'quote', '[T14] quote', 'Quote-' || quote_number || '.pdf', '${status}', gen_random_uuid()::text,
           ${legacy ? 'NULL' : "'quote:quote:' || id || ':' || customer_id"} FROM public.quotes WHERE id = '${q}';`);
  const freeze = (q, key) => ok(as(ADMIN, `SELECT public.create_quote_version('${q}', '${ADMIN}', 'emailed', 't14-mail-${key}-${RUN}', ${version(q)});`), `freeze ${key}`);
  const revise = (q, dollars) => psql(`UPDATE public.quote_items SET price_per_unit = ${dollars}, price_override = ${dollars}, total_price = ${dollars * 10} WHERE quote_id = '${q}';`);
  const note = (p) => { const v = readAs(REP, `public.get_quote_price_for_line('${customer}', '${p}', 'gal')`); return v === '<null>' ? null : JSON.parse(v).price_cents; };
  const now = (p, key) => [note(p), kept(direct(REP, p, 12, key).line)];
  check('15 $10 emailed; $12 saved but its email fails: note, order line and report still use $10, until an email of it goes', () => {
    const p = product('p15');
    const q = quote('q15', p, 10, { method: 'emailed' });
    emailed(q.q, 'sent');
    assert.deepEqual(now(p, 'p15-a'), [1000, 1000]);
    revise(q.q, 12);
    freeze(q.q, 'p15');
    assert.deepEqual(now(p, 'p15-b'), [1000, 1000], 'saved, no email yet');
    emailed(q.q, 'failed');
    const o = direct(REP, p, 12, 'p15-c');
    assert.deepEqual([note(p), kept(o.line)], [1000, 1000], 'the email failed');
    const at10 = direct(REP, p, 10, 'p15-d');
    const invs = [deliver(o.order, 'p15-c'), deliver(at10.order, 'p15-d')];
    invs.forEach((inv, i) => ok(post(inv, `p15-${i}`), 'post'));
    const [r, none] = invs.map((inv) => reportRow(invoiceLine(inv, p)));
    assert.deepEqual([r.quote_price_cents, r.charged_price_cents, r.line_difference_cents, none], [1000, 1200, 400, null]);
    emailed(q.q, 'pending');
    assert.deepEqual(now(p, 'p15-e'), [1000, 1000], 'no answer from the email yet');
    psql(`UPDATE public.email_log SET status = 'failed' WHERE status = 'pending' AND send_lock_key LIKE 'quote:quote:${q.q}:%';`);
    emailed(q.q, 'sent');
    assert.deepEqual(now(p, 'p15-f'), [1200, 1200], 'sent again from the same version');
  });
  check('15b a quote never emailed successfully is no quote; another quote\'s email does not count; an old log row without the send key does', () => {
    const p = product('p15b');
    const q = quote('q15b', p, 10, { method: 'emailed' });
    emailed(q.q, 'failed');
    const other = quote('q15b-other', product('p15b-other'), 10, { method: 'emailed' });
    emailed(other.q, 'sent');
    assert.deepEqual(now(p, 'p15b-a'), [null, null]);
    emailed(q.q, 'sent', { legacy: true });
    assert.deepEqual(now(p, 'p15b-b'), [1000, 1000]);
  });
  check('15c the version that reached the customer has expired: a failed later email does not bring it back', () => {
    const p = product('p15c');
    const q = quote('q15c', p, 10);
    psql(`UPDATE public.quote_versions SET snapshot_data = jsonb_set(snapshot_data, '{quote,expires_at}', to_jsonb((CURRENT_DATE - 5)::text)) WHERE quote_id = '${q.q}';`);
    assert.equal(note(p), 1000, 'the latest version follows the quote\'s own date');
    freeze(q.q, 'p15c');
    emailed(q.q, 'failed');
    assert.deepEqual(now(p, 'p15c'), [null, null]);
  });
  check('15d a line made from a quote compares with the version that reached the customer; a raise the grower agreed to still counts', () => {
    const p = product('p15d');
    const q = quote('q15d', p, 10);
    revise(q.q, 12);
    freeze(q.q, 'p15d');
    emailed(q.q, 'failed');
    const item = scalar(`SELECT id FROM public.quote_items WHERE quote_id = '${q.q}';`);
    assert.equal(JSON.parse(readAs(REP, `public.get_quote_price_for_line('${customer}', '${p}', 'gal', '${item}')`)).price_cents, 1000);
    const p2 = product('p15d2');
    const q2 = quote('q15d2', p2, 10);
    ok(resave(q2.q, p2, 12, 'p15d2', { confirmed: true }), 'the grower agreed to $12');
    freeze(q2.q, 'p15d2');
    emailed(q2.q, 'failed');
    assert.deepEqual(now(p2, 'p15d2'), [1200, 1200]);
  });
  check('15e a price saved AFTER a version whose email failed still counts: a raise the grower agreed to, and a lower price', () => {
    for (const [key, dollars, confirmed] of [['up', 12, true], ['down', 8, false]]) {
      const p = product(`p15e-${key}`);
      const q = quote(`q15e-${key}`, p, 10);
      freeze(q.q, `p15e-${key}`);
      emailed(q.q, 'failed');
      ok(resave(q.q, p, dollars, `p15e-${key}`, { confirmed }), key);
      assert.deepEqual(now(p, `p15e-${key}`), [dollars * 100, dollars * 100], key);
    }
  });
  check('15f lowered to $9, a version whose email fails, lowered again to $8: $8, never back to $10', () => {
    const p = product('p15f');
    const q = quote('q15f', p, 10);
    ok(resave(q.q, p, 9, 'p15f-a'), 'first cut');
    freeze(q.q, 'p15f');
    emailed(q.q, 'failed');
    ok(resave(q.q, p, 8, 'p15f-b'), 'second cut');
    assert.deepEqual(now(p, 'p15f'), [800, 800]);
  });
  check('15g the failed version holds a raise nobody agreed to, then a small cut: still the $10 that reached the customer', () => {
    const p = product('p15g');
    const q = quote('q15g', p, 10);
    revise(q.q, 12);
    freeze(q.q, 'p15g');
    emailed(q.q, 'failed');
    ok(resave(q.q, p, 11, 'p15g'), 'cut from $12 to $11');
    assert.deepEqual(now(p, 'p15g'), [1000, 1000]);
  });

  // 9. Never blocks a sale.
  const P9 = product('p9');
  quote('q9', P9, 8.5);
  const FN = 'public._quote_price_for_line_20270502(uuid,uuid,text,uuid)';
  psql(`ALTER FUNCTION ${FN} RENAME TO t14_gone;`);
  const blocked = direct(REP, P9, 7.25, 'p9');
  psql('ALTER FUNCTION public.t14_gone(uuid,uuid,text,uuid) RENAME TO _quote_price_for_line_20270502;');
  check('9 a failing lookup: the order saves with a warning and no kept price', () => {
    assert.ok(blocked.order, `the sale must save: ${blocked.error}`);
    assert.match(blocked.stderr, /WARNING:\s+QUOTE_PRICE_NOT_KEPT/);
    assert.equal(kept(blocked.line), null);
  });

  if (!RED) check('9b the kept-price table locked by another session: the order saves at once with a warning', () => {
    const p = product('p9b');
    quote('q9b', p, 8.5);
    docker(['exec', '-d', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-c',
      'BEGIN; LOCK TABLE public.order_item_quote_prices IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(60); COMMIT;']);
    const holder = `FROM pg_locks WHERE relation = 'public.order_item_quote_prices'::regclass AND mode = 'AccessExclusiveLock' AND granted`;
    for (let i = 0; scalar(`SELECT count(*) ${holder};`) === '0'; i += 1) { assert.ok(i < 50, 'the lock was never taken'); scalar('SELECT pg_sleep(0.1);'); }
    const o = direct(REP, p, 7.25, 'p9b');
    assert.equal(scalar(`SELECT count(*) ${holder};`), '1', 'the lock was still held when the order saved');
    scalar(`SELECT pg_terminate_backend(pid) ${holder};`);
    assert.ok(o.order, `the sale must save: ${o.error}`);
    assert.match(o.stderr, /WARNING:\s+QUOTE_PRICE_NOT_KEPT/);
    assert.equal(kept(o.line), undefined);
  });

  if (!RED) check('9c a failing unit comparison: the line still saves, with a warning', () => {
    const p = product('p9c');
    quote('q9c', p, 8.5);
    const o = direct(REP, p, 7.25, 'p9c');
    // The stock-unit trigger respells units first, so it is off here to let a spelling change through. All rolled back.
    const r = psql(`BEGIN; ${claims(ADMIN)} ALTER FUNCTION public._quote_units_same_20270502(text, text) RENAME TO t14_units_gone;
      ALTER TABLE public.order_items DISABLE TRIGGER a1_line_unit_is_stock_unit;
      UPDATE public.order_items SET unit_size = 'gal' WHERE id = '${o.line}'; SELECT 'SAVED=' || unit_size FROM public.order_items WHERE id = '${o.line}'; ROLLBACK;`, { allowFailure: true });
    assert.match(r.stdout, /SAVED=gal/, r.stderr);
    assert.match(r.stderr, /WARNING:\s+QUOTE_PRICE_NOT_KEPT/);
  });

  if (RED) { console.log(`RED: ${failures} case(s) failing`); process.exitCode = 1; return; }

  assert.match(applyFile(SMOKE).stderr, /SMOKE_PASS_ROLLBACK/);
  console.log('[smoke] smoke-price-mismatch-report.sql passes and rolls back');
  assert.match(applyFile(MIGRATION, ['-1']).stderr, /PRICE_MISMATCH_REPORT_PREFLIGHT: already applied/);
  assert.match(applyFile(REVERSE).stderr, /PRICE_MISMATCH_REPORT_REVERSE: run this file as one transaction/);
  const reversed = applyFile(REVERSE, ['-1']);
  assert.equal(reversed.status, 0, reversed.stderr);
  assert.equal(catalog(), before, 'the reverse restores the exact catalog');
  assert.match(applyFile(REVERSE, ['-1']).stderr, /PRICE_MISMATCH_REPORT_REVERSE: not applied/);
  const forward = applyFile(MIGRATION, ['-1']);
  assert.equal(forward.status, 0, forward.stderr);
  assert.equal(catalog(), after, 'forward again gives the same catalog');
  console.log('[apply] second apply refused; the reverse restores the catalog and refuses twice; applies again');
  console.log('PRICE_MISMATCH_REPORT_PROOF_PASS');
}

try {
  main();
} finally {
  removeContainer();
}
