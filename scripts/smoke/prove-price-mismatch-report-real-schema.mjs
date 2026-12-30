#!/usr/bin/env node
/**
 * Proves 20270502310000_price_mismatch_report on a disposable real-schema PostgreSQL (never production): the quoted
 * price is kept for the order line at its save, in a table no login can read, and the report lists only what was finally invoiced off that price.
 * Every sale goes through the real RPCs (create_direct_order, draw_down_quote, update_order_items, complete_delivery,
 * save_invoice, post_invoice, unpost_invoice, void_invoice), signed in as the screens are.
 *
 * Run: node scripts/smoke/prove-price-mismatch-report-real-schema.mjs (needs Docker). Prints PRICE_MISMATCH_REPORT_PROOF_PASS.
 *   T14_RED=1  skip the apply and report every case (they must fail).
 *   T14_SOFT=1 apply, and report every case instead of stopping at the first failure.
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
const SOFT = RED || process.env.T14_SOFT === '1';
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
function direct(uid, p, price, tag, unit = 'gal', qty = 2, rep = null) {
  const items = [{ product_id: p, product_name: `[T14] ${tag}`, quantity: qty, price_per_unit: price, unit_cost: 5, unit_size: unit }];
  const r = as(uid, `SELECT 'ORDER=' || (public.create_direct_order(p_customer_id => '${customer}', p_order_date => CURRENT_DATE,
    p_order_name => '[T14] ${tag}', p_items => ${lit(items)}, p_performed_by => '${uid}', p_idempotency_key => 't14-order-${tag}-${RUN}'${rep ? `, p_salesman_id => '${rep}'` : ''}) ->> 'order_id');`);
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
/** update_order_items as `uid`: one line's price changed, as the order page saves it. */
const editLine = (order, line, p, price, key, qty = 2, unit = 'gal', uid = ADMIN) => as(uid, `SELECT public.update_order_items('${order}', ${lit([{ id: line,
  product_id: p, product_name: '[T14] edited', unit_size: unit, cost_per_unit: 5, price_per_unit: price, total_units_needed: qty }])},
  '${uid}', 't14-edit-${key}-${RUN}', (SELECT row_version FROM public.orders WHERE id = '${order}'));`);
/** The kept quote price of an order line, in cents; null when no quote answered; undefined when the line has no row. */
const kept = (line) => { const v = scalar(`SELECT COALESCE(quoted_price_cents::text, 'none') FROM public.order_item_quote_prices WHERE order_item_id = '${line}';`);
  if (v === '') return undefined;
  return v === 'none' ? null : Number(v); };
/** Which pricing of the line the kept row is for: a new value at every change of price, product, unit or quote line. */
const pricing = (line) => scalar(`SELECT pricing_id FROM public.order_item_quote_prices WHERE order_item_id = '${line}';`);
/** 't' when nobody was asked for a reason at this pricing of the line. */
const notAsked = (line) => scalar(`SELECT reason_not_asked FROM public.order_item_quote_prices WHERE order_item_id = '${line}';`);
const invoiceLine = (inv, p) => scalar(`SELECT id FROM public.invoice_items WHERE invoice_id = '${inv}' AND product_id = '${p}';`);
const post = (inv, key) => as(ADMIN, `SELECT public.post_invoice('${inv}', '${scalar(`SELECT public._invoice_post_version('${inv}');`)}', 't14-post-${key}-${RUN}');`);
/** The report's row for one invoice line, read as `uid`, or null. */
function reportRow(line, uid = ADMIN) {
  const v = readAs(uid, `(SELECT to_jsonb(r) FROM public.get_price_mismatch_report(CURRENT_DATE - 2, CURRENT_DATE + 1) r WHERE r.line_id = '${line}')`);
  if (v.startsWith('ERR')) throw new Error(v);
  return v === '<null>' ? null : JSON.parse(v);
}
const why = (line, reason, charged = 725, quoted = 850) => ({ line_id: line, reason, charged_cents: charged, quoted_cents: quoted });
const orderVersion = (order) => Number(scalar(`SELECT row_version FROM public.orders WHERE id = '${order}';`));
/** An entry as New Order sends it: that save answers no version. */
const asNew = (entry) => ({ ...entry, order_version: undefined });
/** `entries` as order edit sends them, at the order's version now, unless they say otherwise. */
const atVersion = (entries) => entries.map((e) => ('order_version' in e ? e : { ...e,
  order_version: Number(scalar(`SELECT o.row_version FROM public.order_items i JOIN public.orders o ON o.id = i.order_id WHERE i.id = '${e.line_id}';`)) }));
const reasons = (uid, list, key) => {
  const entries = atVersion(list);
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

/** `sql` in a database session of its own, beside this one: `waits()` is true once it waits for a lock, false when it ended; `end()` is its output. */
let sessions = 0;
function session(sql) {
  const name = `t14s${sessions += 1}`;
  docker(['exec', '-i', NAME, 'sh', '-c', `cat > /tmp/${name}.sql`], { input: `SET application_name = '${name}';\n${sql}\n` });
  docker(['exec', '-d', NAME, 'sh', '-c', `psql -U postgres -d postgres -X -q -A -t -v ON_ERROR_STOP=1 -f /tmp/${name}.sql > /tmp/${name}.out 2>&1; echo SESSION_END >> /tmp/${name}.out`]);
  const out = () => docker(['exec', NAME, 'sh', '-c', `cat /tmp/${name}.out 2>/dev/null || true`]).stdout;
  const until = (test, what) => { for (let i = 0; i < 100; i += 1) { const v = test(); if (v !== undefined) return v; scalar('SELECT pg_sleep(0.1);'); } throw new Error(`${name} never ${what}: ${out()}`); };
  const state = (where) => scalar(`SELECT count(*) FROM pg_stat_activity WHERE application_name = '${name}' AND ${where};`) === '1';
  return {
    waits: () => until(() => (out().includes('SESSION_END') ? false : state(`wait_event_type = 'Lock'`) ? true : undefined), 'waited or ended'),
    sleeps: () => assert.equal(until(() => (out().includes('SESSION_END') ? false : state(`wait_event = 'PgSleep'`) ? true : undefined), 'reached its pause'), true, `${name} ended before its pause: ${out()}`),
    wake: () => scalar(`SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE application_name = '${name}' AND wait_event = 'PgSleep';`),
    stop: () => scalar(`SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE application_name = '${name}';`),
    end: () => until(() => (out().includes('SESSION_END') ? out() : undefined), 'ended'),
  };
}
// A pause another session ends with wake(): cancelled inside its own block, so the transaction and its locks go on.
const PAUSE = `DO $p$ BEGIN PERFORM pg_sleep(60); EXCEPTION WHEN query_canceled THEN NULL; END $p$;`;
const signedIn = (uid, sql) => `BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`;
const reasonSql = (uid, entries, key) => `SELECT 'N=' || public.set_price_mismatch_reasons(${lit(atVersion(entries))}, '${uid}', 't14-why-${key}-${RUN}');`;
const setActive = (uid, active, key) => `SELECT 'DONE=' || (public.admin_update_profile(target_user_id => '${uid}', new_is_active => ${active}, p_idempotency_key => 't14-active-${key}-${RUN}') ->> 'success');`;

let failures = 0;
function check(label, fn) {
  try { fn(); console.log(`PASS ${label}`); } catch (e) {
    if (!SOFT) throw e;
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
    assert.equal(reasons(REP2, [why(o1.line, 'Guess')], 'other'), 0, 'another rep: not the order\'s own rep');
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
    assert.deepEqual([kept(line), notAsked(line)], [850, 't'], 'a draw asks nobody');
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
    assert.deepEqual([kept(line), notAsked(line)], [850, 't'], 'converting asks nobody');
    ok(editLine(order, line, P10, 8, 'p10', 10), 'price edit');
    assert.deepEqual([kept(line), by(line), notAsked(line)], [850, ADMIN, 'f']);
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
  check('11b the order went to another rep: the earlier rep cannot give the reason, not even the first one; the order\'s own rep can', () => {
    const p = product('p11c');
    quote('q11c', p, 8.5);
    const o = direct(REP, p, 7.25, 'p11c');
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.orders SET salesman_id = '${REP2}' WHERE id = '${o.order}'; COMMIT;`);
    assert.equal(reasons(REP, [why(o.line, 'Not my order now')], 'p11c-earlier-rep'), 0);
    assert.equal(reasonRows(o.line), '0');
    assert.equal(reasons(REP2, [why(o.line, 'Volume deal')], 'p11c-own-rep'), 1);
  });
  check('11c Office enters the order, for a named rep or with no rep: it saves without a warning and is listed as not asked; Office gives none', () => {
    for (const rep of [REP2, null]) {
      const tag = rep ? 'p11d-rep' : 'p11d-none';
      const p = product(tag);
      quote(`q-${tag}`, p, 8.5);
      const o = direct(OFFICE, p, 7.25, tag, 'gal', 2, rep);
      assert.equal(o.error, undefined);
      assert.doesNotMatch(o.stderr, /WARNING/);
      assert.equal(scalar(`SELECT COALESCE(salesman_id::text, 'none') FROM public.orders WHERE id = '${o.order}';`), rep ?? 'none');
      assert.equal(kept(o.line), 850);
      const inv = deliver(o.order, tag);
      ok(post(inv, tag), 'post');
      const r = reportRow(invoiceLine(inv, p));
      assert.deepEqual([r.difference_cents, r.actor_user_id, r.reason, r.reason_not_asked], [-125, OFFICE, null, true]);
      assert.match(String(reasons(OFFICE, [why(o.line, 'x')], `${tag}-office`)), /^ERR NOT_AUTHORIZED/);
      assert.equal(reasons(REP, [why(o.line, 'x')], `${tag}-other`), 0);
      assert.equal(reasons(rep ?? ADMIN, [why(o.line, 'Volume deal')], `${tag}-given`), 1);
      assert.equal(reportRow(invoiceLine(inv, p)).reason, 'Volume deal');
    }
  });
  check('11d "not asked" is set when the price is saved: an admin and the order\'s own rep are asked, another rep is not; each new price sets it again, nothing else does', () => {
    const p = product('p11e');
    quote('q11e', p, 8.5);
    const o = direct(REP, p, 7.25, 'p11e');
    assert.equal(notAsked(o.line), 'f', 'the own rep');
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.orders SET salesman_id = '${REP2}' WHERE id = '${o.order}'; COMMIT;`);
    ok(editLine(o.order, o.line, p, 7.25, 'p11e-qty', 3), 'quantity edit');
    assert.equal(notAsked(o.line), 'f', 'the order went to another rep later: the rep was asked');
    ok(editLine(o.order, o.line, p, 7, 'p11e-other', 3, 'gal', REP), 'price edit by a rep who is not the order\'s own');
    assert.equal(notAsked(o.line), 't');
    ok(editLine(o.order, o.line, p, 7, 'p11e-qty2', 2), 'quantity edit by an admin');
    assert.equal(notAsked(o.line), 't', 'the price is still the one nobody was asked about');
    ok(editLine(o.order, o.line, p, 7.5, 'p11e-own', 2, 'gal', REP2), 'price edit by the own rep');
    assert.equal(notAsked(o.line), 'f');
    ok(editLine(o.order, o.line, p, 7.25, 'p11e-admin', 2), 'price edit by an admin');
    assert.equal(notAsked(o.line), 'f');
    const inv = deliver(o.order, 'p11e');
    ok(post(inv, 'p11e'), 'post');
    const r = reportRow(invoiceLine(inv, p));
    assert.deepEqual([r.reason, r.reason_not_asked], [null, false], 'asked and left empty');
  });
  check('11e Office entered the order, then an admin changes the price on the bill: the bill\'s reason counts, not "not asked"', () => {
    const p = product('p11f');
    quote('q11f', p, 8.5);
    const o = direct(OFFICE, p, 7.25, 'p11f', 'gal', 2, REP2);
    const inv = deliver(o.order, 'p11f');
    ok(saveInvoice(ADMIN, inv, 'p11f', { unit_price_cents: 800, price_change_reason: 'Agreed on the bill' }), 'draft price change');
    ok(post(inv, 'p11f'), 'post');
    const r = reportRow(invoiceLine(inv, p));
    assert.deepEqual([r.charged_price_cents, r.reason, r.actor_user_id, r.reason_not_asked], [800, 'Agreed on the bill', ADMIN, false]);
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
  check('14 rush order: no kept price while pricing is pending; Finalize Pricing keeps the quote in force then, at $0 too, and asks nobody for a reason', () => {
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
    assert.deepEqual([notAsked(normal.line), notAsked(free.line)], ['t', 't']);
    ok(editLine(normal.order, normal.line, p, 8, 'p14-later'), 'a later price edit by an admin');
    assert.equal(notAsked(normal.line), 'f');
  });

  // 15-19. A price is certain only when the quote was marked as presented, or emailed once by the person who saved that
  // version. In any other case the answer is every price the customer could have, never a guess.
  // An email_log row as send-email writes it; one from before send_lock_key names only the PDF.
  const emailed = (q, status, { legacy = false, by: sender = ADMIN } = {}) => psql(`INSERT INTO public.email_log (customer_id, recipient_email, email_type, subject,
      attachment_name, status, idempotency_key, send_lock_key, created_by)
    SELECT customer_id, 'zz-test@example.invalid', 'quote', '[T14] quote', 'Quote-' || quote_number || '.pdf', '${status}', gen_random_uuid()::text,
           ${legacy ? 'NULL' : "'quote:quote:' || id || ':' || customer_id"}, '${sender}' FROM public.quotes WHERE id = '${q}';`);
  const sendVersion = (q, method, key, rowVersion = version(q)) => as(ADMIN, `SELECT 'R=' || public.create_quote_version('${q}', '${ADMIN}', '${method}', 't14-v-${key}-${RUN}', ${rowVersion})::text;`);
  /** Saves a version for email at `dollars`, then logs what became of its email ('sent', 'failed', 'pending' or null: nothing logged). */
  const mail = (q, dollars, status, key, o) => {
    if (dollars !== null) psql(`UPDATE public.quote_items SET price_per_unit = ${dollars}, price_override = ${dollars}, total_price = ${dollars * 10} WHERE quote_id = '${q}';`);
    ok(sendVersion(q, 'emailed', key), `version ${key}`);
    if (status) emailed(q, status, o);
  };
  /** A quote whose first version was emailed (or not) at `price`. */
  const mailed = (tag, p, price, status, o) => { const x = quote(tag, p, price, { method: 'emailed' }); if (status) emailed(x.q, status, o); return x; };
  const answer = (p, item = null) => { const v = readAs(REP, `public.get_quote_price_for_line('${customer}', '${p}', 'gal'${item ? `, '${item}'` : ''})`);
    if (v.startsWith('ERR')) throw new Error(v); return v === '<null>' ? null : JSON.parse(v); };
  const itemOf = (q) => scalar(`SELECT id FROM public.quote_items WHERE quote_id = '${q}' ORDER BY sort_order LIMIT 1;`);
  const keptList = (line) => { const v = scalar(`SELECT COALESCE(possible_prices::text, 'none') FROM public.order_item_quote_prices WHERE order_item_id = '${line}';`);
    return v === 'none' || v === '' ? null : JSON.parse(v); };
  /** "1200 email_failed", with the quote's tag when `tags`; a price in another unit carries it. */
  const words = (list, tags = false) => list.map((x) => `${tags ? `${x.quote_number.replace(`QT14-${RUN}-`, '')}: ` : ''}${x.price_cents}${x.same_unit ? '' : `/${x.unit_size}`} ${x.words}`);
  const billed = (o, p, key) => { const inv = deliver(o.order, key); ok(post(inv, key), 'post'); return reportRow(invoiceLine(inv, p)); };
  const NOT_COUNTED = [null, null, null, null, null];
  const uncounted = (r) => [r.quote_id, r.quote_number, r.quote_price_cents, r.difference_cents, r.line_difference_cents];
  /** The note, a new order line at `dollars` and its posted bill all say "Can't tell" with `expected`; `listed: false`: no report row. */
  const cantTell = (p, dollars, key, expected, { tags = false, listed = true } = {}) => {
    const a = answer(p);
    assert.equal(a?.not_comparable_reason, 'cant_tell', `${key}: ${JSON.stringify(a)}`);
    assert.deepEqual([a.comparable, a.price_cents, a.quote_id, a.quote_number], [false, null, null, null], key);
    assert.deepEqual(words(a.possible_prices, tags), expected, key);
    const o = direct(REP, p, dollars, key);
    assert.deepEqual([kept(o.line), keptList(o.line)], [null, a.possible_prices], `${key}: order line`);
    const r = billed(o, p, key);
    if (!listed) { assert.equal(r, null, `${key}: every possible price is the one charged`); return { ...o, a }; }
    assert.deepEqual([uncounted(r), r.charged_price_cents, r.possible_prices], [NOT_COUNTED, dollars * 100, a.possible_prices], `${key}: report`);
    return { ...o, a, row: r };
  };
  /** All three give one number, `cents` on quote `number`; no report row when the line is at that price. */
  const oneNumber = (p, dollars, key, cents, number) => {
    const a = answer(p);
    assert.deepEqual([a?.comparable, a?.price_cents, a?.quote_number], [true, cents, number], `${key}: ${JSON.stringify(a)}`);
    const o = direct(REP, p, dollars, key);
    assert.deepEqual([kept(o.line), keptList(o.line)], [cents, null], `${key}: order line`);
    const r = billed(o, p, key);
    if (dollars * 100 === cents) assert.equal(r, null, `${key}: no report row`);
    else assert.deepEqual([r.quote_price_cents, r.quote_number, r.difference_cents, r.possible_prices], [cents, number, dollars * 100 - cents, null], `${key}: report`);
    return o;
  };

  check('15 $10 sent, then $12 whose email failed: can\'t tell, both prices, for a line at $12 and at $10; sent again as a new version, or presented: $12', () => {
    const p = product('p15');
    const q = mailed('q15', p, 10, 'sent');
    oneNumber(p, 12, 'p15-0', 1000, q.number);
    mail(q.q, 12, 'failed', 'p15');
    const list = ['1000 sent', '1200 email_failed'];
    const at12 = cantTell(p, 12, 'p15-a', list);
    cantTell(p, 10, 'p15-b', list);
    assert.deepEqual(at12.a.possible_prices.map((x) => [x.quote_id, x.quote_number, x.unit_size, x.on_date]),
      [1, 2].map(() => [q.q, q.number, at12.a.possible_prices[0].unit_size, scalar("SELECT (now() AT TIME ZONE 'America/Chicago')::date;")]));
    mail(q.q, null, 'sent', 'p15-again');
    oneNumber(p, 13, 'p15-c', 1200, q.number);
    assert.deepEqual(words(keptList(at12.line)), list, 'the older line keeps its list');
    mail(q.q, 14, 'failed', 'p15-14');
    ok(sendVersion(q.q, 'presented', 'p15-presented'), 'mark as presented');
    oneNumber(p, 13, 'p15-d', 1400, q.number);
  });
  check('15b one price only: $10 sent, then emailed again at $10 and failed: the number, whatever date the first one had', () => {
    const p = product('p15b');
    const q = mailed('q15b', p, 10, 'sent');
    psql(`UPDATE public.quote_versions SET snapshot_data = jsonb_set(snapshot_data, '{quote,expires_at}', to_jsonb((CURRENT_DATE - 5)::text)) WHERE quote_id = '${q.q}';`);
    mail(q.q, null, 'failed', 'p15b');
    oneNumber(p, 12, 'p15b-a', 1000, q.number);
    oneNumber(p, 10, 'p15b-b', 1000, q.number);
  });
  check('15c the only version\'s email failed: a line at that price is not listed; at another price, can\'t tell', () => {
    const p = product('p15c');
    mailed('q15c', p, 12, 'failed');
    const same = cantTell(p, 12, 'p15c-a', ['1200 email_failed'], { listed: false });
    cantTell(p, 13, 'p15c-b', ['1200 email_failed']);
    // C2: the bill's price is checked, not the order line's.
    const o = direct(REP, p, 12, 'p15c-c');
    const inv = deliver(o.order, 'p15c-c');
    ok(saveInvoice(ADMIN, inv, 'p15c-c', { unit_price_cents: 1300, price_change_reason: 'Freight' }), 'save');
    ok(post(inv, 'p15c-c'), 'post');
    const r = reportRow(invoiceLine(inv, p));
    assert.deepEqual([uncounted(r), r.charged_price_cents, r.reason, r.actor_user_id, words(r.possible_prices)], [NOT_COUNTED, 1300, 'Freight', ADMIN, ['1200 email_failed']]);
    // C7: no reason is taken for a line with no quoted price.
    assert.equal(reasons(REP, [why(same.line, 'x', 1200, 1200)], 'p15c-same'), 0);
    assert.equal(reasons(REP, [why(same.line, 'x', 1200, 1000)], 'p15c-other'), 0);
  });
  check('15d $12 failed, then the same version was sent: can\'t tell; three versions: every price, oldest first', () => {
    const p = product('p15d');
    const q = mailed('q15d', p, 10, 'sent');
    mail(q.q, 12, 'failed', 'p15d');
    emailed(q.q, 'sent');
    cantTell(p, 12, 'p15d-a', ['1000 sent', '1200 email_failed_then_sent']);
    mail(q.q, 14, 'failed', 'p15d-14');
    cantTell(p, 12, 'p15d-b', ['1000 sent', '1200 email_failed_then_sent', '1400 email_failed']);
  });
  check('15e quote A failed, quote B sent, then A sent again: can\'t tell, both quotes', () => {
    const p = product('p15e');
    const a = mailed('q15e-a', p, 9, 'failed');
    mailed('q15e-b', p, 10, 'sent');
    emailed(a.q, 'sent');
    cantTell(p, 10, 'p15e', ['q15e-a: 900 email_failed_then_sent', 'q15e-b: 1000 sent'], { tags: true });
  });
  check('15f another person\'s email, no answer from the email, or no email on record: not confirmed', () => {
    for (const [key, log] of [['other', (q) => emailed(q, 'sent', { by: REP })], ['other-after-failed', (q) => { emailed(q, 'failed'); emailed(q, 'sent', { by: REP }); }],
      ['pending', (q) => emailed(q, 'pending')], ['none', () => {}]]) {
      const p = product(`p15f-${key}`);
      const q = mailed(`q15f-${key}`, p, 10, 'sent');
      mail(q.q, 12, null, `p15f-${key}`);
      log(q.q);
      cantTell(p, 12, `p15f-${key}`, ['1000 sent', '1200 email_not_confirmed']);
    }
  });
  check('15g a price saved after the failed email, agreed or a cut, is in the list with the others', () => {
    for (const [key, dollars, confirmed] of [['up', 13, true], ['down', 8, false]]) {
      const p = product(`p15g-${key}`);
      const q = mailed(`q15g-${key}`, p, 10, 'sent');
      mail(q.q, 12, 'failed', `p15g-${key}`);
      ok(resave(q.q, p, dollars, `p15g-${key}`, { confirmed }), key);
      cantTell(p, dollars, `p15g-${key}`, ['1000 sent', '1200 email_failed', `${dollars * 100} saved_not_sent`]);
    }
  });
  check('15h two quotes that are both certain: the newest, as before; a certain and a failed one at the same price: that number', () => {
    const p = product('p15h');
    mailed('q15h-a', p, 9, 'sent');
    const b = mailed('q15h-b', p, 10, 'sent');
    oneNumber(p, 12, 'p15h-a', 1000, b.number);
    const p2 = product('p15h2');
    const sure = mailed('q15h2-a', p2, 10, 'sent');
    mailed('q15h2-b', p2, 10, 'failed');
    oneNumber(p2, 12, 'p15h-b', 1000, sure.number);
  });
  check('15i the failed version dropped the product, or has it in another unit, or at two prices: can\'t tell', () => {
    const swap = (q, set) => psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.quote_items SET ${set} WHERE quote_id = '${q}'; COMMIT;`);
    const p = product('p15i');
    const q = mailed('q15i', p, 10, 'sent');
    swap(q.q, `product_id = '${product('p15i-other')}'`);
    mail(q.q, null, 'failed', 'p15i');
    cantTell(p, 12, 'p15i-a', ['1000 sent']);
    cantTell(p, 10, 'p15i-b', ['1000 sent'], { listed: false });
    const p2 = product('p15i2');
    const q2 = mailed('q15i2', p2, 10, 'sent');
    swap(q2.q, "price_unit = 'qt'");
    mail(q2.q, null, 'failed', 'p15i2');
    const r = cantTell(p2, 10, 'p15i-c', ['1000 sent', '1000/qt email_failed']);
    assert.ok(r.row, 'the same figure in another unit is another price');
    const p3 = product('p15i3');
    const q3 = mailed('q15i3', p3, 10, 'sent');
    psql(`BEGIN; SET LOCAL session_replication_role = replica; INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, price_override, current_cost,
        total_units_needed, unit_size, total_price, calc_mode)
      SELECT quote_id, section_id, product_id, 1, 11, 11, 5, 10, unit_size, 110, calc_mode FROM public.quote_items WHERE quote_id = '${q3.q}'; COMMIT;`);
    mail(q3.q, null, 'failed', 'p15i3');
    cantTell(p3, 10, 'p15i-d', ['1000 sent', '1100 email_failed']);
  });
  check('15j a quote moved to another customer gives no price until a version is saved for this one again; then only this customer\'s versions', () => {
    const p = product('p15j');
    const q = mailed('q15j', p, 10, 'sent');
    const other = randomUUID();
    asAdmin(`INSERT INTO public.customers (id, farm_name, assigned_sales_rep) VALUES ('${other}', 'ZZ Test Move (fake) ${RUN}', '${REP}');`);
    const move = (to) => psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.quotes SET customer_id = '${to}' WHERE id = '${q.q}'; COMMIT;`);
    move(other);
    assert.equal(answer(p), null);
    mail(q.q, 11, 'sent', 'p15j-other');
    move(customer);
    assert.equal(answer(p), null);
    mail(q.q, 12, 'failed', 'p15j');
    cantTell(p, 12, 'p15j', ['1000 sent', '1200 email_failed']);
  });
  check('15k the quote is rewound to an earlier version: the line\'s price now is in the list', () => {
    const p = product('p15k');
    const q = mailed('q15k', p, 10, 'sent');
    mail(q.q, 12, 'failed', 'p15k-12');
    mail(q.q, 14, 'failed', 'p15k-14');
    const v2 = scalar(`SELECT id FROM public.quote_versions WHERE quote_id = '${q.q}' ORDER BY version_number OFFSET 1 LIMIT 1;`);
    ok(as(ADMIN, `SELECT public.restore_quote_version('${q.q}', '${v2}', '${ADMIN}', 't14-rewind-${RUN}', ${version(q.q)}, NULL);`), 'rewind');
    console.log(`   [15k] after the rewind: status ${scalar(`SELECT status FROM public.quotes WHERE id = '${q.q}';`)}, price ${scalar(`SELECT price_per_unit FROM public.quote_items WHERE quote_id = '${q.q}';`)}`);
    psql(`UPDATE public.quotes SET status = 'sent' WHERE id = '${q.q}' AND status NOT IN ('sent', 'revised');`);
    cantTell(p, 12, 'p15k', ['1000 sent', '1200 email_failed', '1400 email_failed']);
  });
  check('15l log rows from before the send key, found by the PDF\'s name: the same answers; another quote\'s email does not count', () => {
    const p = product('p15l');
    const q = mailed('q15l', p, 10, 'sent', { legacy: true });
    oneNumber(p, 12, 'p15l-a', 1000, q.number);
    mail(q.q, 12, 'failed', 'p15l', { legacy: true });
    cantTell(p, 12, 'p15l-b', ['1000 sent', '1200 email_failed']);
    const p2 = product('p15l2');
    mailed('q15l2', p2, 10, null);
    mailed('q15l2-other', product('p15l3'), 10, 'sent');
    cantTell(p2, 12, 'p15l-c', ['1000 email_not_confirmed']);
  });
  check('15m a certain quote with a later cut, or a raise the grower agreed to: that price, as before', () => {
    for (const [key, dollars, confirmed] of [['up', 12, true], ['down', 8, false]]) {
      const p = product(`p15m-${key}`);
      const q = mailed(`q15m-${key}`, p, 10, 'sent');
      ok(resave(q.q, p, dollars, `p15m-${key}`, { confirmed }), key);
      oneNumber(p, 11, `p15m-${key}`, dollars * 100, q.number);
    }
  });

  /** Rewrites a quote's versions so far to an older copy format: 'noIds' (before 20261027040000), 'first' (before 20260316200000: the header at the top, no units). */
  const oldCopy = (q, format) => psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.quote_versions v SET snapshot_data = (CASE WHEN ${format === 'first'} THEN (v.snapshot_data - 'quote') || (v.snapshot_data -> 'quote') ELSE v.snapshot_data END)
      || jsonb_build_object('sections', (SELECT jsonb_agg(sec || jsonb_build_object('items',
           (SELECT jsonb_agg(i - 'quote_item_id'${format === 'first' ? " - 'unit_size' - 'price_unit'" : ''}) FROM jsonb_array_elements(sec -> 'items') i))) FROM jsonb_array_elements(v.snapshot_data -> 'sections') sec))
     WHERE v.quote_id = '${q}'; COMMIT;`);
  for (const format of ['noIds', 'first']) check(`15n a price from an old copy without line ids (${format}), then a failed email: both prices, on a line made from the quote too`, () => {
    const p = product(`p15n-${format}`);
    const q = quote(`q15n-${format}`, p, 10);
    oldCopy(q.q, format);
    mail(q.q, 12, 'failed', `p15n-${format}`);
    const list = ['1000 presented', '1200 email_failed'];
    cantTell(p, 12, `p15n-${format}`, list);
    const own = answer(p, itemOf(q.q));
    assert.equal(own?.not_comparable_reason, 'cant_tell', JSON.stringify(own));
    assert.deepEqual(words(own.possible_prices), list, 'a line made from the quote');
  });
  for (const format of ['noIds', 'first']) check(`15o an old-only quote (${format}) answers as before; next to a failed quote at the same price it is still in doubt`, () => {
    const p = product(`p15o-${format}`);
    const old = quote(`q15o-old-${format}`, p, 10);
    oldCopy(old.q, format);
    assert.deepEqual([answer(p), answer(p, itemOf(old.q))], [null, null], 'no answer until it is sent again');
    mailed(`q15o-b-${format}`, p, 10, 'failed');
    const list = [`q15o-old-${format}: 1000 presented`, `q15o-b-${format}: 1000 email_failed`];
    cantTell(p, 12, `p15o-a-${format}`, list, { tags: true });
    cantTell(p, 10, `p15o-b-${format}`, list, { tags: true, listed: false });
    const p2 = product(`p15o2-${format}`);
    oldCopy(quote(`q15o2-old-${format}`, p2, 10).q, format);
    const b = mailed(`q15o2-b-${format}`, p2, 12, 'sent');
    oneNumber(p2, 13, `p15o-c-${format}`, 1200, b.number);
  });
  check('15p rewound to a price from before the last certain version: the price now is in the list, and stays in it once changed again', () => {
    const p = product('p15p');
    const q = mailed('q15p', p, 10, 'sent');
    mail(q.q, 12, 'sent', 'p15p-12');
    mail(q.q, 14, 'failed', 'p15p-14');
    const v1 = scalar(`SELECT id FROM public.quote_versions WHERE quote_id = '${q.q}' ORDER BY version_number LIMIT 1;`);
    ok(as(ADMIN, `SELECT public.restore_quote_version('${q.q}', '${v1}', '${ADMIN}', 't14-rewind-p15p-${RUN}', ${version(q.q)}, NULL);`), 'rewind');
    cantTell(p, 12, 'p15p-a', ['1200 sent', '1400 email_failed', '1000 saved_not_sent']);
    ok(resave(q.q, p, 11, 'p15p', { confirmed: true }), 'change it again');
    mail(q.q, null, 'failed', 'p15p-11');
    cantTell(p, 12, 'p15p-b', ['1200 sent', '1400 email_failed', '1000 saved_not_sent', '1100 email_failed']);
  });

  // 16. An older tab repeats its save: no second version, so no late email for it.
  check('16 a repeated save is refused once a newer version exists; before that it returns the same version', () => {
    const p = product('p16');
    const q = mailed('q16', p, 10, 'sent');
    const at = version(q.q);
    ok(sendVersion(q.q, 'emailed', 'p16', at), 'version 2');
    emailed(q.q, 'failed');
    const again = JSON.parse(/R=(.*)/.exec(ok(sendVersion(q.q, 'emailed', 'p16', at), 'the same save again'))[1]);
    const count = () => scalar(`SELECT count(*) FROM public.quote_versions WHERE quote_id = '${q.q}';`);
    assert.deepEqual([again.status, count()], ['duplicate', '2']);
    mail(q.q, 12, 'failed', 'p16-3');
    assert.match(err(sendVersion(q.q, 'emailed', 'p16', at)), /IDEMPOTENCY_PAYLOAD_CONFLICT/);
    assert.equal(count(), '3');
  });

  // 17. Order lines and the report.
  check('17 a can\'t-tell line billed at $10 and at $12: both listed with the same list', () => {
    const p = product('p17');
    const q = mailed('q17', p, 10, 'sent');
    mail(q.q, 12, 'failed', 'p17');
    const rows = [1000, 1200].map((cents) => {
      const inv = deliver(direct(REP, p, 12, `p17-${cents}`).order, `p17-${cents}`);
      if (cents !== 1200) ok(saveInvoice(ADMIN, inv, `p17-${cents}`, { unit_price_cents: cents, price_change_reason: 'Asked the grower' }), 'save');
      ok(post(inv, `p17-${cents}`), 'post');
      return reportRow(invoiceLine(inv, p));
    });
    assert.deepEqual(rows.map((r) => [uncounted(r), r.charged_price_cents, words(r.possible_prices)]), [1000, 1200].map((c) => [NOT_COUNTED, c, ['1000 sent', '1200 email_failed']]));
  });
  check('17b a line made from a quote reads only that quote; made from the quote in doubt, only its list', () => {
    const p = product('p17b');
    const sure = mailed('q17b-sure', p, 10, 'sent');
    const doubt = mailed('q17b-doubt', p, 11, 'sent');
    mail(doubt.q, 12, 'failed', 'p17b');
    assert.equal(answer(p).not_comparable_reason, 'cant_tell');
    assert.deepEqual([answer(p, itemOf(sure.q)).price_cents, answer(p, itemOf(sure.q)).quote_number], [1000, sure.number]);
    assert.deepEqual(words(answer(p, itemOf(doubt.q)).possible_prices), ['1100 sent', '1200 email_failed']);
    const converted = ({ q }, key) => {
      ok(as(ADMIN, `SELECT public.convert_quote_to_order('${q}', '${ADMIN}', 't14-convert-${key}-${RUN}', ${version(q)}, NULL);`), 'convert');
      return scalar(`SELECT oi.id FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id WHERE o.quote_id = '${q}';`);
    };
    const [a, b] = [converted(sure, 'p17b-sure'), converted(doubt, 'p17b-doubt')];
    assert.deepEqual([kept(a), keptList(a), kept(b), words(keptList(b))], [1000, null, null, ['1100 sent', '1200 email_failed']]);
  });
  check('17c re-priced while in doubt: the list replaces the kept price; a quantity edit changes nothing; re-priced once certain: the number', () => {
    const p = product('p17c');
    const q = mailed('q17c', p, 10, 'sent');
    const o = direct(REP, p, 9, 'p17c');
    assert.equal(kept(o.line), 1000);
    mail(q.q, 12, 'failed', 'p17c');
    ok(editLine(o.order, o.line, p, 9.5, 'p17c-doubt'), 'price edit');
    const before17 = [kept(o.line), words(keptList(o.line)), pricing(o.line)];
    assert.deepEqual(before17.slice(0, 2), [null, ['1000 sent', '1200 email_failed']]);
    ok(editLine(o.order, o.line, p, 9.5, 'p17c-qty', 3), 'quantity edit');
    assert.deepEqual([kept(o.line), words(keptList(o.line)), pricing(o.line)], before17);
    mail(q.q, null, 'sent', 'p17c-again');
    ok(editLine(o.order, o.line, p, 9, 'p17c-sure', 3), 'price edit');
    assert.deepEqual([kept(o.line), keptList(o.line)], [1200, null]);
  });
  check('17d the quote is removed later: the report still shows its number and prices', () => {
    const p = product('p17d');
    const q = mailed('q17d', p, 10, 'sent');
    mail(q.q, 12, 'failed', 'p17d');
    const o = direct(REP, p, 12, 'p17d');
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.quotes SET deleted_at = now() WHERE id = '${q.q}'; COMMIT;`);
    assert.deepEqual(words(billed(o, p, 'p17d').possible_prices, true), ['q17d: 1000 sent', 'q17d: 1200 email_failed']);
  });
  /** A Quick Delivery of 10 with its default draft bill, at the product's price; quoted at `quoted` cents less; `edit` cents off on the order; `cut` cents off on the draft bill; `delivered` of the 10. */
  const partial = (tag, edit, delivered, quoted = 0, cut = 0) => {
    const p = product(tag);
    const price = Math.round(Number(scalar(`SELECT tier1_price * 100 FROM public.products WHERE id = '${p}';`)));
    quote(`q-${tag}`, p, (price - quoted) / 100);
    const r = as(ADMIN, `SELECT 'D=' || (public.create_quick_delivery('${customer}', ${lit([{ product_id: p, quantity: 10, unit_size: 'Gal' }])}, '${DRIVER}',
      CURRENT_DATE, NULL, '${ADMIN}', 't14-qd-${tag}-${RUN}') ->> 'delivery_id');`);
    const d = /D=([0-9a-f-]{36})/.exec(ok(r, 'quick delivery'))[1];
    const order = scalar(`SELECT order_id FROM public.deliveries WHERE id = '${d}';`);
    const line = scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}';`);
    if (edit) ok(editLine(order, line, p, (price - edit) / 100, tag, 10, 'Gal'), 'order price edit');
    const inv = scalar(`SELECT id FROM public.invoices WHERE delivery_id = '${d}' AND status = 'draft';`);
    if (cut) ok(saveInvoice(ADMIN, inv, tag, { unit_price_cents: price - cut, price_change_reason: 'Agreed on the bill' }), 'draft price change');
    ok(as(ADMIN, `SELECT public.confirm_delivery('${d}', '${ADMIN}', 't14-qd-start-${tag}-${RUN}');`), 'start load');
    const item = scalar(`SELECT id FROM public.delivery_items WHERE delivery_id = '${d}';`);
    ok(as(ADMIN, `SELECT public.complete_delivery(p_delivery_id => '${d}', p_signed_by => 'No proof — recorded by office', p_performed_by => '${ADMIN}',
      p_quantities => ${lit({ [item]: delivered })}, p_idempotency_key => 't14-qd-done-${tag}-${RUN}', p_evidence => 'no_proof', p_evidence_ref => '[T14] fixture');`), 'partial completion');
    const bill = JSON.parse(scalar(`SELECT jsonb_build_array(unit_price_cents, quantity, extended_cents) FROM public.invoice_items WHERE invoice_id = '${inv}';`));
    ok(post(inv, tag), 'post');
    return { price, line, bill, billLine: invoiceLine(inv, p), row: reportRow(invoiceLine(inv, p)) };
  };
  check('19 a partly delivered Quick Delivery re-priced on the order: the bill keeps the old unit price, so the amount billed decides', () => {
    const x = partial('p19', 100, 5);
    assert.deepEqual(x.bill, [x.price, 5, (x.price - 100) * 5], 'the draft still names the quoted unit price, at the new amount');
    assert.ok(x.row, 'listed');
    assert.deepEqual([x.row.quote_price_cents, x.row.charged_price_cents, x.row.difference_cents, x.row.line_difference_cents, x.row.actor_user_id],
      [x.price, x.price - 100, -100, -500, ADMIN]);
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.invoice_items SET quantity = 0, extended_cents = 0, unit_price_cents = ${x.price - 100} WHERE id = '${x.billLine}'; COMMIT;`);
    assert.equal(reportRow(x.billLine), null, 'a line that bills nothing is not listed');
  });
  check('19g Quick Delivery and a bulk import ask nobody, not even an admin: not asked', () => {
    const x = partial('p19q', 0, 5, 100);
    assert.deepEqual([x.row.difference_cents, x.row.actor_user_id, x.row.reason, x.row.reason_not_asked], [100, ADMIN, null, true]);
    const p = product('p19i');
    quote('q-p19i', p, 8.5);
    const r = as(ADMIN, `SELECT 'ORDER=' || (public.bulk_import_order(p_order_number => 'OT14-${RUN}', p_customer_id => '${customer}', p_status => 'confirmed',
      p_total_price => 14.5, p_total_cost => 10, p_total_profit => 4.5, p_total_margin_pct => 31.03, p_order_date => CURRENT_DATE,
      p_items => ${lit([{ product_id: p, product_name: '[T14] import', unit_size: 'gal', price_per_unit: 7.25, cost_per_unit: 5, total_units_needed: 2, quantity_remaining: 2,
        quantity_delivered: 0, total_price: 14.5, profit: 4.5, net_margin: 31.03, sort_order: 0 }])}, p_idempotency_key => 't14-import-${RUN}') ->> 'order_id');`);
    const order = /ORDER=([0-9a-f-]{36})/.exec(ok(r, 'bulk import'))[1];
    const line = scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}';`);
    assert.deepEqual([kept(line), by(line), notAsked(line)], [850, ADMIN, 't']);
  });
  check('19b the same at the quoted price, 5 and 1.35 of the 10 delivered: not listed, whole-cent rounding included', () => {
    assert.equal(partial('p19b', 0, 5).row, null);
    assert.equal(partial('p19c', 0, 1.35).row, null);
    const x = partial('p19e', 100, 0.5, 100);
    assert.deepEqual([x.bill[0], x.row], [x.price, null], 'corrected to the quoted price on the order, half a unit delivered');
  });
  check('19c a typed line re-priced while the newest quote has two prices for the product: the old quoted price does not stay', () => {
    const p = product('p19d');
    quote('q19d', p, 10);
    const o = direct(REP, p, 9, 'p19d');
    assert.equal(kept(o.line), 1000);
    const q2 = quote('q19e', p, 12);
    psql(`BEGIN; SET LOCAL session_replication_role = replica; INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, price_override, current_cost,
        total_units_needed, unit_size, total_price, calc_mode)
      SELECT quote_id, section_id, product_id, 1, 13, 13, 5, 10, unit_size, 130, calc_mode FROM public.quote_items WHERE quote_id = '${q2.q}'; COMMIT;`);
    ok(sendVersion(q2.q, 'presented', 'p19d'), 'present two prices');
    assert.equal(answer(p).not_comparable_reason, 'conflicting_prices');
    ok(editLine(o.order, o.line, p, 12, 'p19d'), 'price edit');
    assert.deepEqual([kept(o.line), keptList(o.line)], [null, null]);
    assert.equal(billed(o, p, 'p19d'), null, 'nothing to compare with');
    const pu = product('p19u');
    quote('q19u', pu, 10);
    const ou = direct(REP, pu, 9, 'p19u');
    quote('q19v', pu, 6, { unit: 'qt' });
    assert.equal(answer(pu).not_comparable_reason, 'different_unit');
    ok(editLine(ou.order, ou.line, pu, 12, 'p19u'), 'price edit');
    assert.equal(kept(ou.line), null, 'the same when it is in another unit');
  });
  check('19e a price changed on the draft bill only, then half delivered: the amount goes back to the order\'s price, and the amount decides', () => {
    const x = partial('p19w', 0, 5, 100, 100);
    assert.deepEqual(x.bill, [x.price - 100, 5, x.price * 5], 'the bill names the changed price, at the order\'s amount');
    assert.deepEqual([x.row.quote_price_cents, x.row.charged_price_cents, x.row.line_difference_cents, x.row.actor_user_id], [x.price - 100, x.price, 500, ADMIN]);
    assert.equal(partial('p19x', 0, 5, 0, 100).row, null, 'billed in full at the quoted price');
  });
  check('19f less than one unit: a whole-cent amount that fits the bill\'s own unit price is billed at that price', () => {
    // The rep's order price, a delivery in full, then a new unit price from the admin on the draft bill.
    const small = (tag, quoted, price, bill, qty) => {
      const p = product(tag);
      quote(`q-${tag}`, p, quoted);
      const o = direct(REP, p, price, tag, 'gal', qty);
      const inv = deliver(o.order, tag);
      ok(saveInvoice(ADMIN, inv, tag, { unit_price_cents: Math.round(bill * 100), price_change_reason: 'Agreed on the bill' }), 'draft price change');
      ok(post(inv, tag), 'post');
      return reportRow(invoiceLine(inv, p));
    };
    assert.equal(small('p19f', 9.9, 10, 9.9, 0.05), null, 'corrected to the quoted price: 50 cents also fits $10.00');
    const row = small('p19g', 8.5, 8.5, 8.49, 0.5);
    assert.ok(row, 'a changed price is listed, though 425 cents also fits $8.50');
    assert.deepEqual([row.charged_price_cents, row.difference_cents, row.actor_user_id, row.reason], [849, -1, ADMIN, 'Agreed on the bill']);
  });
  check('19d a real Bill Split, 33.33% to another payer, 5 units: the order customer\'s uneven share is compared at the order\'s price', () => {
    const share = (tag, price) => {
      const p = product(tag);
      quote(`q-${tag}`, p, 8.5);
      const o = direct(REP, p, price, tag, 'gal', 5);
      const payer = randomUUID();
      asAdmin(`INSERT INTO public.customers (id, farm_name, assigned_sales_rep) VALUES ('${payer}', 'ZZ Test Payer (fake) ${RUN} ${tag}', '${REP}');`);
      psql(`BEGIN; SET LOCAL session_replication_role = replica; INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents)
        VALUES ('${o.order}', '${payer}', 'ZZ Test Payer (fake)', 33.33, ${Math.round(price * 500 * 0.3333)}); COMMIT;`);
      deliver(o.order, tag);
      const inv = scalar(`SELECT i.id FROM public.invoices i JOIN public.invoice_items ii ON ii.invoice_id = i.id WHERE ii.order_item_id = '${o.line}' AND i.customer_id = '${customer}' AND i.status = 'draft';`);
      const [unit, qty, cents] = JSON.parse(scalar(`SELECT jsonb_build_array(unit_price_cents, quantity, extended_cents) FROM public.invoice_items WHERE id = '${invoiceLine(inv, p)}';`));
      assert.ok(Math.abs(cents - unit * qty) > 2.5, `the share is uneven: ${unit} x ${qty} is not ${cents}`);
      const group = scalar(`SELECT invoice_group_id FROM public.invoices WHERE id = '${inv}';`);
      const versions = scalar(`SELECT jsonb_object_agg(id, public._invoice_post_version(id)) FROM public.invoices WHERE invoice_group_id = '${group}' AND deleted_at IS NULL;`);
      ok(as(ADMIN, `SELECT public.post_invoice_group('${group}', '${ADMIN}', ${lit(JSON.parse(versions))}, 't14-post-${tag}-${RUN}');`), 'post the split');
      return reportRow(invoiceLine(inv, p));
    };
    assert.equal(share('p19s', 8.5), null, 'at the quoted price');
    const row = share('p19t', 7.25);
    assert.deepEqual([row.charged_price_cents, row.difference_cents, row.actor_user_id], [725, -125, REP]);
  });
  check('18 Office, a driver, an applicator and a signed-out caller get no possible prices', () => {
    const call = `public.get_quote_price_for_line('${customer}', '${P1}', 'gal')`;
    for (const uid of [OFFICE, DRIVER, APPLICATOR]) assert.match(readAs(uid, call), /^ERR NOT_AUTHORIZED/);
    assert.match(psql(`BEGIN; SET LOCAL ROLE anon; SELECT ${call}; ROLLBACK;`, { allowFailure: true }).stderr, /permission denied/);
    const helpers = scalar(`SELECT count(*) FROM pg_proc p, unnest(ARRAY['anon', 'authenticated', 'service_role', 'metabase_ro']) r
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('_quote_version_proof_20270502', '_quote_possible_prices_20270502') AND has_function_privilege(r, p.oid, 'EXECUTE');`);
    assert.equal(helpers, '0');
  });
  // 20-22. A reason stays with the pricing it was typed for, from someone who may give it at that moment.
  const off = (key) => { const p = product(key); quote(`q${key}`, p, 8.5); return { p, ...direct(REP2, p, 7.25, key) }; };
  check('20 order edit: a late reason for $7.25 does not go to a later $7.25; the reason sent with the version of its own save does', () => {
    const o = off('p20');
    ok(editLine(o.order, o.line, o.p, 7, 'p20-a'), 'to $7.00');
    const saved = orderVersion(o.order);
    ok(editLine(o.order, o.line, o.p, 8, 'p20-b'), 'to $8.00');
    ok(editLine(o.order, o.line, o.p, 7, 'p20-c'), 'back to $7.00');
    assert.equal(reasons(ADMIN, [{ ...why(o.line, 'The first $7.00', 700), order_version: saved }], 'p20-late'), 0);
    assert.equal(reasonRows(o.line), '0');
    assert.equal(reasons(ADMIN, [why(o.line, 'The second $7.00', 700)], 'p20-own'), 1);
    for (const v of [0, -1, 1.5, '7', true]) assert.match(String(reasons(ADMIN, [{ ...why(o.line, 'x', 700), order_version: v }], `p20-${v}`)), /PRICE_MISMATCH_REASONS_INVALID/, `version ${v}`);
  });
  check('20b New Order sends no version: kept while the order is as it was created, not once anything on it changed', () => {
    const o = off('p20n');
    ok(editLine(o.order, o.line, o.p, 8, 'p20n-a'), 'to $8.00');
    ok(editLine(o.order, o.line, o.p, 7.25, 'p20n-b'), 'back to $7.25');
    assert.equal(reasons(REP2, [asNew(why(o.line, 'The first $7.25'))], 'p20n-late'), 0);
    assert.equal(reasonRows(o.line), '0');
    const fresh = off('p20f');
    assert.equal(reasons(REP2, [asNew(why(fresh.line, 'Just created'))], 'p20f'), 1);
    // The page's own calls: the create it uses, then its credit notice, then the reason.
    const page = off('p20p');
    const r = ok(as(REP2, `SELECT 'ORDER=' || (public.create_direct_order_with_credit_notice(p_customer_id => '${customer}', p_order_date => CURRENT_DATE,
      p_items => ${lit([{ product_id: page.p, product_name: '[T14] page', quantity: 2, price_per_unit: 7.25, unit_cost: 5, unit_size: 'gal' }])},
      p_performed_by => '${REP2}', p_idempotency_key => 't14-page-${RUN}') ->> 'order_id');`), 'create as the page does');
    const pageLine = scalar(`SELECT id FROM public.order_items WHERE order_id = '${/ORDER=([0-9a-f-]{36})/.exec(r)[1]}';`);
    ok(as(REP2, `SELECT public.send_direct_order_credit_notice('t14-page-${RUN}');`), 'credit notice');
    assert.equal(reasons(REP2, [asNew(why(pageLine, 'After the page\'s own calls'))], 'p20p'), 1);
    const forRep = off('p20r');
    const named = direct(ADMIN, forRep.p, 7.25, 'p20r-named', 'gal', 2, REP2);
    assert.equal(reasons(REP2, [asNew(why(named.line, 'Created for me'))], 'p20r'), 1, 'the rep is set in the same save');
  });
  check('21 Repeatable Read and Serializable are refused: a second first reason could not be seen there', () => {
    const o = off('p21');
    for (const level of ['REPEATABLE READ', 'SERIALIZABLE']) {
      const r = psql(`BEGIN ISOLATION LEVEL ${level}; ${claims(REP2)} SET LOCAL ROLE authenticated; ${reasonSql(REP2, [asNew(why(o.line, level))], `p21-${level[0]}`)} COMMIT;`, { allowFailure: true });
      assert.match(err(r), /PRICE_MISMATCH_REASONS_READ_COMMITTED_REQUIRED/);
    }
    assert.equal(reasonRows(o.line), '0');
  });
  check('21b two people at once: one reason stays, and it is the first', () => {
    const o = off('p21b');
    const first = session(signedIn(REP2, `${reasonSql(REP2, [why(o.line, 'First')], 'p21b-1')} RESET ROLE; ${PAUSE}`));
    try {
      first.sleeps();
      const second = session(signedIn(ADMIN, reasonSql(ADMIN, [why(o.line, 'Second')], 'p21b-2')));
      assert.equal(second.waits(), true);
      first.wake();
      assert.match(first.end(), /N=1/);
      assert.match(second.end(), /N=0/);
    } finally { first.stop(); }
    assert.equal(scalar(`SELECT string_agg(new_values ->> 'reason', ',') FROM public.financial_audit_log WHERE new_values ->> 'order_item_id' = '${o.line}' AND new_values ->> 'kind' = 'quote_price_reason';`), 'First');
  });
  check('22 switched off while the reason waits its turn: switching off waits for the reason, so none is saved after it', () => {
    const o = off('p22');
    const turn = session(`BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('set_price_mismatch_reasons', 0)); ${PAUSE} COMMIT;`);
    try {
      turn.sleeps();
      const reason = session(signedIn(REP2, reasonSql(REP2, [why(o.line, 'In time')], 'p22')));
      assert.equal(reason.waits(), true);
      const switchOff = session(signedIn(ADMIN, setActive(REP2, false, 'p22-off')));
      assert.equal(switchOff.waits(), true, 'switched off while the reason was still being saved');
      turn.wake();
      assert.match(reason.end(), /N=1/);
      assert.match(switchOff.end(), /DONE=true/);
    } finally { turn.stop(); ok(as(ADMIN, setActive(REP2, true, 'p22-on')), 'switch on again'); }
  });
  check('22b switched off, or the order given to another rep, a moment before: the reason waits for it and is not saved', () => {
    const o = off('p22b');
    const switchOff = session(signedIn(ADMIN, `${setActive(REP2, false, 'p22b-off')} RESET ROLE; ${PAUSE}`));
    try {
      switchOff.sleeps();
      const reason = session(signedIn(REP2, reasonSql(REP2, [why(o.line, 'Too late')], 'p22b')));
      assert.equal(reason.waits(), true);
      switchOff.wake();
      assert.match(reason.end(), /NOT_AUTHORIZED/);
    } finally { switchOff.stop(); ok(as(ADMIN, setActive(REP2, true, 'p22b-on')), 'switch on again'); }
    const moved = session(signedIn(ADMIN, `SELECT public.set_order_salesman('${o.order}', '${REP}', ${orderVersion(o.order)}, 't14-move-p22b-${RUN}'); RESET ROLE; ${PAUSE}`));
    try {
      moved.sleeps();
      const reason = session(signedIn(REP2, reasonSql(REP2, [why(o.line, 'Not mine now')], 'p22b-moved')));
      assert.equal(reason.waits(), true);
      moved.wake();
      assert.match(reason.end(), /N=0/);
    } finally { moved.stop(); }
    assert.equal(reasonRows(o.line), '0');
  });
  check('22c order edit holds the order, a reason waits for it, switching off waits for the reason: all three finish, no deadlock', () => {
    const o = off('p22c');
    const v = orderVersion(o.order);
    // The edit's first lock, held as update_order_items holds it, then the person's profile (the most any save takes there),
    // while someone waits to change it, then the edit itself.
    const edit = session(`BEGIN; SELECT 1 FROM public.orders WHERE id = '${o.order}' FOR UPDATE; ${PAUSE}
      SELECT 1 FROM public.profiles WHERE id = '${REP2}' FOR SHARE; ${claims(REP2)} SET LOCAL ROLE authenticated;
      SELECT 'SAVED=' || (public.update_order_items('${o.order}', ${lit([{ id: o.line, product_id: o.p, product_name: '[T14] edited', unit_size: 'gal', cost_per_unit: 5, price_per_unit: 8, total_units_needed: 2 }])},
        '${REP2}', 't14-edit-p22c-${RUN}', ${v}) ->> 'success'); COMMIT;`);
    try {
      edit.sleeps();
      const reason = session(signedIn(REP2, reasonSql(REP2, [why(o.line, 'For $7.25')], 'p22c')));
      assert.equal(reason.waits(), true);
      const switchOff = session(signedIn(ADMIN, setActive(REP2, false, 'p22c-off')));
      assert.equal(switchOff.waits(), true);
      edit.wake();
      assert.match(edit.end(), /SAVED=true/);
      assert.match(reason.end(), /N=0/, 'the price it was typed for is gone');
      assert.match(switchOff.end(), /DONE=true/);
    } finally { edit.stop(); ok(as(ADMIN, setActive(REP2, true, 'p22c-on')), 'switch on again'); }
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

  if (!RED) for (const [t, key, keeps] of [['order_item_quote_prices', 'p9b', undefined], ['email_log', 'p9b2', null]]) check(`9b ${t} locked by another session: the order saves at once with a warning`, () => {
    const p = product(key);
    quote(`q${key}`, p, 8.5);
    docker(['exec', '-d', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-c',
      `BEGIN; LOCK TABLE public.${t} IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(60); COMMIT;`]);
    const holder = `FROM pg_locks WHERE relation = 'public.${t}'::regclass AND mode = 'AccessExclusiveLock' AND granted`;
    for (let i = 0; scalar(`SELECT count(*) ${holder};`) === '0'; i += 1) { assert.ok(i < 50, 'the lock was never taken'); scalar('SELECT pg_sleep(0.1);'); }
    const o = direct(REP, p, 7.25, key);
    assert.equal(scalar(`SELECT count(*) ${holder};`), '1', 'the lock was still held when the order saved');
    scalar(`SELECT pg_terminate_backend(pid) ${holder};`);
    assert.ok(o.order, `the sale must save: ${o.error}`);
    assert.match(o.stderr, /WARNING:\s+QUOTE_PRICE_NOT_KEPT/);
    assert.equal(kept(o.line), keeps);
  });

  if (!RED) check('9d a failing lookup when a typed line is re-priced: the kept price stays, under the person who re-priced it', () => {
    const p = product('p9d');
    quote('q9d', p, 8.5);
    const o = direct(REP, p, 7.25, 'p9d');
    const r = psql(`BEGIN; ${claims(ADMIN)} ALTER FUNCTION public._quote_price_for_line_20270502(uuid, uuid, text, uuid) RENAME TO t14_lookup_gone;
      UPDATE public.order_items SET price_per_unit = 7 WHERE id = '${o.line}';
      SELECT 'KEPT=' || quoted_price_cents || ' BY=' || priced_by FROM public.order_item_quote_prices WHERE order_item_id = '${o.line}'; ROLLBACK;`, { allowFailure: true });
    assert.match(r.stderr, /WARNING:\s+QUOTE_PRICE_NOT_KEPT/);
    assert.ok(r.stdout.includes(`KEPT=850 BY=${ADMIN}`), `${r.stdout}\n${r.stderr}`);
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

  if (SOFT && (RED || failures > 0)) { console.log(`RED: ${failures} case(s) failing`); process.exitCode = 1; return; }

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
