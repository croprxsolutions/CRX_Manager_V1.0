#!/usr/bin/env node
/**
 * Real-schema proof for 20270405130000_m8_office_role.sql (M8: the Office role for billing staff; billing scenarios
 * B18 and B19). Written first: on staging's schema the office role does not exist (the role list and Settings refuse
 * it), which this script asserts before applying M8.
 *
 * Builds the production baseline plus every post-baseline migration before M8 in a network-disabled PostgreSQL
 * container (scripts/smoke/undo-paths/harness.mjs) and seeds one user per role plus a fifth user (a driver until
 * Mason makes them office). Fixtures (committed): a farm sold by the rep; a product priced through the governed path
 * at a cost of $431.79 and $987.00 a unit, with stock; a posted $987.00 charge; a $500.00 prepay check; a draft
 * chemical invoice; an order of 2 units on one delivery. Every case runs signed in, in its own rolled-back
 * transaction, as admin, sales rep and driver BEFORE M8, and as those three plus office AFTER:
 *   B18 (office allowed): New Order, Quick Delivery, a draft, Bill the rest, post (one, batch, and the group post's
 *       role gate: office gets the admin's answer), Record Payment, apply a
 *       prepay (one, batch), enter a prepay check, a statement, A/R aging, the detailed statement, the transaction
 *       review, and the reads the opened screens make; office reads every row an admin reads on the billing tables.
 *   B19 (office refused, by a role check): edit a posted invoice, void (one, batch), delete drafts, void a payment,
 *       write off and reverse it, finance charges (run, preview), close and reopen a month, Month-End figures and
 *       batch statements, edit or delete a prepay, unpost (one, group), return credit, outside refund, returned
 *       check, commission payment, vendor bill, cost fields, season comparison (Profit row), change a user's role;
 *       a below-cost line needs an admin (as for a rep) and its message carries no cost.
 *   Cost: no office result or refusal carries the product's cost, its profit or margin (any of 431.79 / 43179 /
 *       555.21 / 55521 and the 2-unit totals); every cost, margin and profit column stays unreadable by the API
 *       role; office's draft stores the server's cost, never one it sends.
 *   No other cell moves: admin, rep and driver get the same outcome before and after.
 *   Rollback: the reverse refuses while a profile has the office role; with none it restores every body and row
 *       rule byte-identical, office is refused again by the role list, and every BEFORE outcome comes back; M8
 *       re-applies; a second apply and an autocommit apply are refused.
 *
 * Run: node scripts/smoke/prove-m8-office-role-real-schema.mjs   (needs Docker; never touches live)
 * Prints M8_OFFICE_ROLE_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, seed, attempt, asUser, signIn, id, USERS, ROOT, NAME, docker, psql, scalar } from './undo-paths/harness.mjs';

const CANDIDATE = '20270405130000_m8_office_role.sql';
const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
const candidate = lf(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
const reverse = lf(path.join(ROOT, 'scripts', 'smoke', 'm8-office-role-reverse.sql'));
const runAdmin = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql, allowFailure: true });
const run = (sql, flags = []) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags], { input: sql, allowFailure: true });

const { admin: ADMIN, rep: REP, driver: DRIVER } = USERS;
const OFFICE = id('a5');
const C = id('b8c1'); const P = id('b8d1'); const IP = id('b8e1'); const ORD = id('b8f1'); const OI = id('b8f2'); const DEL = id('b8f3');
const ORD2 = id('b8f4'); const OI2 = id('b8f5'); const DEL2 = id('b8f6'); const FD = id('b8e2');
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
// Ids an RPC chose for a fixture, read once after the seed (the signed-in role cannot read the proof schema).
const IDS = {};
const ref = (n) => { assert.ok(IDS[n], `fixture id ${n} not read`); return `'${IDS[n]}'::uuid`; };
// The cost and what it gives away: cost per unit, profit per unit (987.00 - 431.79), and both for 2 units.
// ... and the margin the fixture order line stores (56.25 %) and the tier margin the governed price gives (0.5625...).
const LEAKS = ['431.79', '43179', '555.21', '55521', '863.58', '86358', '1110.42', '111042', '56.25', '0.5625'];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// Any JSON field named for cost, margin or profit (whatever the value's spelling).
const COST_KEY = /"[a-z_]*(cost|margin|profit)[a-z_]*"\s*:/i;
const leaks = (text) => LEAKS.filter((x) => text.replace(UUID, '').includes(x));
const ROLE_REFUSAL = /INSUFFICIENT_ROLE|NOT_AUTHORIZED|Permission denied|Access denied|Admin access required|admin|not authorized|requires|only active|role/i;

function seedAll() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'undo-office@example.invalid', '{"full_name":"[UNDO] Office","role":"driver"}'::jsonb) ON CONFLICT DO NOTHING;`);
  seed('m8-base', `INSERT INTO public.customers (id, farm_name, account_number, assigned_tier, is_active, assigned_sales_rep)
      VALUES ('${C}', '[M8] Farm', '[M8]-1', 1, true, '${REP}');
    INSERT INTO public.products (id, product_name, sku, unit_size, product_form, inventory_unit, is_active)
      VALUES ('${P}', '[M8] product', 'M8-1', 'Gal', 'liquid', 'Gal', true);`);
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents,
        created_by, salesman_id, posted_by, posted_at)
      VALUES ('${IP}', 'M8-POSTED', '${C}', 'misc_charge', 'posted', ${TODAY} - 5, ${TODAY} + 30, 98700, '${ADMIN}', '${REP}', '${ADMIN}', now())
      ON CONFLICT DO NOTHING;
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by, salesman_id)
      VALUES ('${FD}', 'M8-FIELD', '${C}', 'field_application', 'draft', ${TODAY}, 5000, '${ADMIN}', '${REP}') ON CONFLICT DO NOTHING;
    INSERT INTO public.accounting_periods (period_start, period_end, status)
      SELECT DATE '2025-01-01', DATE '2025-01-31', 'open' WHERE NOT EXISTS (SELECT 1 FROM public.accounting_periods WHERE period_end = DATE '2025-01-31');
    COMMIT;`, { user: 'supabase_admin' });
  seed('m8', `DO $price$ DECLARE v jsonb; BEGIN
      v := public.preview_product_pricing_changes('product_page', NULL,
        jsonb_build_array(jsonb_build_object('product_id', '${P}', 'row_version', 1, 'pricing_mode', 'price_driven',
          'new_cost', '431.79', 'tier1_price', '987.00', 'tier2_price', '987.00', 'tier3_price', '987.00')), '${ADMIN}', 'm8-preview');
      PERFORM public.apply_product_pricing_change_set((v->>'change_set_id')::uuid, v->>'request_fingerprint', '${ADMIN}', 'm8-apply');
    END $price$;
    INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw) VALUES ('${ORD}', '[M8] order', '${C}', 'confirmed', false);
    INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit, total_units_needed, total_price,
        profit, net_margin, quantity_delivered, quantity_remaining, unit_size)
      VALUES ('${OI}', '${ORD}', '${P}', '[M8] product', 987.00, 431.79, 2, 1974.00, 1110.42, 56.25, 0, 2, 'Gal');
    INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw) VALUES ('${ORD2}', '[M8] order 2', '${C}', 'confirmed', false);
    INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit, total_units_needed, total_price,
        profit, net_margin, quantity_delivered, quantity_remaining, unit_size)
      VALUES ('${OI2}', '${ORD2}', '${P}', '[M8] product', 987.00, 431.79, 2, 1974.00, 1110.42, 56.25, 0, 2, 'Gal');
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by)
      VALUES ('${DEL}', '[M8] delivery', '${ORD}', '${C}', CURRENT_DATE, 'scheduled', '${ADMIN}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
      VALUES ('${DEL}', '${OI}', '${P}', 2, 0, 'Gal');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${P}', 'Main Warehouse', 1000, 0, 'Gal');
    SELECT 1;`);
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by, completed_at)
      VALUES ('${DEL2}', '[M8] delivery 2', '${ORD2}', '${C}', CURRENT_DATE, 'completed', '${ADMIN}', now()) ON CONFLICT DO NOTHING;
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
      SELECT '${DEL2}', '${OI2}', '${P}', 2, 2, 'Gal' WHERE NOT EXISTS (SELECT 1 FROM public.delivery_items WHERE delivery_id = '${DEL2}');
    UPDATE public.order_items SET quantity_delivered = 2, quantity_remaining = 0 WHERE id = '${OI2}';
    COMMIT;`, { user: 'supabase_admin' });
  seed('m8-money', `DO $s$ DECLARE r jsonb; u uuid; BEGIN
      r := public.create_prepay_check_splits('${C}', 'M8-CHK', '[{"label":"A","amount_cents":50000}]'::jsonb, '${ADMIN}', 'm8-seed-check');
      INSERT INTO undo_paths.ids VALUES ('credit', (SELECT id FROM public.prepay_credits WHERE customer_id = '${C}' AND source_type = 'check'));
      u := public.save_invoice(jsonb_build_object('customer_id', '${C}', 'invoice_type', 'chemical_sale', 'order_id', '${ORD2}', 'salesman_id', '${REP}'),
        jsonb_build_array(jsonb_build_object('product_id', '${P}', 'order_item_id', '${OI2}', 'description', '[M8] product', 'quantity', 1,
          'unit_price_cents', 98700, 'extended_cents', 98700, 'unit_size', 'Gal')), 'm8-seed-draft');
      INSERT INTO undo_paths.ids VALUES ('draft', u);
    END $s$;`);
  for (const n of ['credit', 'draft']) IDS[n] = scalar(`SELECT id FROM undo_paths.ids WHERE name = '${n}';`);
  assert.equal(scalar(`SELECT current_cost::numeric(12,2) FROM public.products WHERE id = '${P}';`), '431.79', 'fixture: the governed price set the cost');
}

// --- the cases: each body ends with v set; `t` holds a setup value --------------------------------------------------
// A call as the signed-in actor: 'allowed <result>' or 'refused <message>'.
const as = (actor, stmt) => `${signIn(actor)}
  BEGIN ${asUser(`t2 := (${stmt})::text;`)} v := 'allowed ' || COALESCE(t2, '');
  EXCEPTION WHEN OTHERS THEN v := 'refused ' || SQLERRM; END;`;
const asRows = (actor, query) => as(actor, `SELECT COALESCE(json_agg(x)::text, '[]') FROM (${query}) x`);
const setupAdmin = (sql) => `${signIn(ADMIN)} ${sql}`;
const ver = (inv) => `public._invoice_post_version(${inv})`;
const key = (actor, k) => `'m8-${k}-' || '${actor.slice(-2)}'`;
const ITEM = (price = 987.00) => `jsonb_build_array(jsonb_build_object('product_id', '${P}', 'product_name', '[M8] product', 'quantity', 1,
  'price_per_unit', ${price}, 'unit_cost', 0, 'unit_size', 'Gal'))`;
const allocate = (actor, k) => `public.allocate_payment('${C}', 10000, 'check', 'M8-REF', '${k}', ${TODAY}, 'm8',
  jsonb_build_array(jsonb_build_object('invoice_id', '${IP}', 'amount_cents', 10000)), '${actor}', ${key(actor, k)})`;
const complete = `UPDATE public.deliveries SET status = 'in_progress' WHERE id = '${DEL}';
  ${asUser(`r := public.complete_delivery(p_delivery_id => '${DEL}', p_signed_by => 'No proof — recorded by office', p_performed_by => '${ADMIN}',
    p_quantities => NULL, p_idempotency_key => 'm8-complete', p_evidence => 'no_proof', p_evidence_ref => '[M8] fixture');`)}
  u := (SELECT id FROM public.invoices WHERE delivery_id = '${DEL}' AND status NOT IN ('voided', 'cancelled'));
  r3 := (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
     'description', ii.description, 'quantity', 1, 'unit_price_cents', ii.unit_price_cents, 'extended_cents', ii.unit_price_cents,
     'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size)) FROM public.invoice_items ii WHERE ii.invoice_id = u);
  ${asUser(`u := public.save_invoice(jsonb_build_object('id', u, 'customer_id', '${C}', 'invoice_type', 'chemical_sale'), r3, 'm8-short');`)}`;
const START = `${TODAY} - 120`;

// [name, kind, body(actor)]: 'can' and 'read' office allowed; 'cannot' refused by a role check; 'rule' refused by the
// business rule in RULES; 'gate' office gets the admin's answer.
const CASES = [
  // B18
  ['new_order', 'can', (a) => `${as(a, `public.create_direct_order('${C}', ${TODAY}, '[M8] new order', NULL, ${ITEM()}, '${a}', ${key(a, 'order')})`)}
    IF v LIKE 'allowed %' THEN v := v || ' stored_cost=' || (SELECT round(cost_per_unit * 100)::bigint FROM public.order_items
      WHERE order_id = (substr(v, 9)::jsonb ->> 'order_id')::uuid); END IF;`],
  ['quick_delivery', 'can', (a) => as(a, `public.create_quick_delivery('${C}', jsonb_build_array(jsonb_build_object('product_id', '${P}', 'quantity', 1)),
    '${a === DRIVER ? DRIVER : DRIVER}', ${TODAY}, '[M8] quick', '${a}', ${key(a, 'quick')})`)],
  ['draft', 'can', (a) => `${as(a, `public.save_invoice(jsonb_build_object('customer_id', '${C}', 'invoice_type', 'chemical_sale', 'order_id', '${ORD2}', 'salesman_id', '${REP}'),
    jsonb_build_array(jsonb_build_object('product_id', '${P}', 'order_item_id', '${OI2}', 'description', '[M8] line', 'quantity', 1, 'unit_price_cents', 98700,
      'extended_cents', 98700, 'cost_cents', 1, 'unit_size', 'Gal')), ${key(a, 'draft')})`)}
    IF v LIKE 'allowed %' THEN v := v || ' stored_cost=' || (SELECT cost_cents FROM public.invoice_items WHERE invoice_id = substr(v, 9)::uuid); END IF;`],
  ['bill_rest', 'can', (a) => `${setupAdmin(complete)}
    ${as(a, `public.create_invoice_for_unbilled_delivery('${DEL}', '${a}', ${key(a, 'rest')}, 'rest_delivery')`)}`],
  ['post', 'can', (a) => `t := ${ver(ref('draft'))}; ${as(a, `public.post_invoice(${ref('draft')}, t, ${key(a, 'post')})`)}
    IF v LIKE 'allowed%' THEN v := v || ' status=' || (SELECT status FROM public.invoices WHERE id = ${ref('draft')}); END IF;`],
  ['batch_post', 'can', (a) => `t := ${ver(ref('draft'))}; ${as(a, `public.batch_post_invoices(jsonb_build_array(jsonb_build_object('invoice_id', ${ref('draft')},
    'expected_version', t)), ${key(a, 'bpost')})`)} v := v || ' status=' || (SELECT status FROM public.invoices WHERE id = ${ref('draft')});`],
  // A group post's role gate (two bodies): with no group the caller passes the gate and gets the not-found answer an
  // admin gets; a refused role gets the role refusal first.
  ['post_group_gate', 'gate', (a) => as(a, `public.post_invoice_group('${id('b8fa')}', '${a}', '{}'::jsonb, ${key(a, 'pgroup')})`)],
  ['record_payment', 'can', (a) => as(a, allocate(a, 'pay'))],
  ['apply_prepay', 'can', (a) => as(a, `public.apply_prepay_to_invoice(${ref('credit')}, '${IP}', 10000, '${a}', ${key(a, 'prepay')})`)],
  ['batch_apply_prepay', 'can', (a) => as(a, `public.batch_apply_prepayments(jsonb_build_array(jsonb_build_object('prepay_credit_id', ${ref('credit')},
    'invoice_id', '${IP}', 'amount_cents', 10000)), '${a}', ${key(a, 'bprepay')})`)],
  ['prepay_check', 'can', (a) => as(a, `public.create_prepay_check_splits('${C}', 'M8-CHK2', '[{"label":"B","amount_cents":20000}]'::jsonb, '${a}', ${key(a, 'check')})`)],
  ['statement', 'read', (a) => asRows(a, `SELECT * FROM public.get_customer_statement('${C}', ${START}, ${TODAY})`)],
  ['ar_aging', 'read', (a) => as(a, `public.get_ar_aging(${TODAY})`)],
  ['detailed_statement', 'read', (a) => as(a, `public.get_detailed_statement_data('${C}', ${TODAY}, 'detailed')`)],
  ['transaction_review', 'read', (a) => asRows(a, `SELECT * FROM public.get_customer_transaction_review('${C}', ${START}, ${TODAY})`)],
  ['customer_aging', 'read', (a) => as(a, `public.get_customer_ar_aging('${C}')`)],
  ['customer_summary', 'read', (a) => as(a, `public.get_customer_summary('${C}')`)],
  ['credit_exposure', 'read', (a) => as(a, `public.customer_credit_exposure('${C}')`)],
  ['credit_limit', 'read', (a) => as(a, `public.check_customer_credit_limit('${C}')`)],
  ['inventory_position', 'read', (a) => as(a, `(SELECT jsonb_agg(e) FROM jsonb_array_elements(public.get_inventory_position()) e WHERE e->>'product_id' = '${P}')`)],
  ['bill_split_payers', 'read', (a) => asRows(a, `SELECT * FROM public.get_bill_split_payers('${IP}')`)],
  ['rows', 'read', (a) => as(a, `(SELECT format('inv=%s items=%s pay=%s credits=%s orders=%s oitems=%s del=%s cust=%s stock=%s periods=%s',
    (SELECT count(*) FROM public.invoices WHERE customer_id = '${C}'), (SELECT count(*) FROM public.invoice_items ii JOIN public.invoices i ON i.id = ii.invoice_id WHERE i.customer_id = '${C}'),
    (SELECT count(*) FROM public.allocation_sets WHERE customer_id = '${C}'), (SELECT count(*) FROM public.prepay_credits WHERE customer_id = '${C}'),
    (SELECT count(*) FROM public.orders WHERE customer_id = '${C}'), (SELECT count(*) FROM public.order_items WHERE order_id = '${ORD}'),
    (SELECT count(*) FROM public.deliveries WHERE customer_id = '${C}'), (SELECT count(*) FROM public.customers WHERE id = '${C}'),
    (SELECT count(*) FROM public.inventory WHERE product_id = '${P}'), (SELECT count(*) FROM public.accounting_periods)))`)],
  // B19
  ['edit_posted', 'cannot', (a) => `${as(a, `public.save_invoice(jsonb_build_object('id', '${IP}', 'customer_id', '${C}', 'invoice_type', 'misc_charge'),
    jsonb_build_array(jsonb_build_object('description', '[M8] added', 'quantity', 1, 'unit_price_cents', 100, 'extended_cents', 100, 'charge_type', 'other')), ${key(a, 'editp')})`)}
    -- A save to a posted invoice returns its id and changes nothing (the editor's no-op); unchanged counts as refused.
    IF v LIKE 'allowed%' AND NOT EXISTS (SELECT 1 FROM public.invoice_items WHERE invoice_id = '${IP}')
       AND (SELECT total_amount_cents FROM public.invoices WHERE id = '${IP}') = 98700 THEN
      v := 'refused no-op: the posted invoice is unchanged';
    END IF;`],
  // Office bills chemical sales and charges only: a field application invoice is saved and posted by an admin or rep.
  ['field_save', 'rule', (a) => as(a, `public.save_invoice(jsonb_build_object('id', '${FD}', 'customer_id', '${C}', 'invoice_type', 'field_application'), '[]'::jsonb, ${key(a, 'fsave')})`)],
  ['field_post', 'rule', (a) => `t := ${ver(`'${FD}'::uuid`)}; ${as(a, `public.post_invoice('${FD}', t, ${key(a, 'fpost')})`)}`],
  // A quick delivery's draft cannot be posted before the delivery is completed (Sol r1: held for office too).
  ['quick_post_early', 'rule', (a) => `${signIn(a)} BEGIN ${asUser(`r := public.create_quick_delivery('${C}', jsonb_build_array(jsonb_build_object('product_id', '${P}', 'quantity', 2)),
      '${DRIVER}', ${TODAY}, '[M8] early', '${a}', ${key(a, 'qearly')});`)} EXCEPTION WHEN OTHERS THEN r := NULL; END;
    IF r IS NULL THEN v := 'refused setup'; ELSE
      t := ${ver(`(r->>'invoice_id')::uuid`)}; ${as(a, `public.post_invoice((r->>'invoice_id')::uuid, t, ${key(a, 'qpost')})`)}
    END IF;`],
  // A delivery marked billed outside CRX is never invoiced again (Sol r1: held for office too).
  ['billed_outside', 'rule', (a) => `${setupAdmin(`UPDATE public.deliveries SET status = 'in_progress' WHERE id = '${DEL}';
    ${asUser(`r := public.complete_delivery(p_delivery_id => '${DEL}', p_signed_by => 'No proof — recorded by office', p_performed_by => '${ADMIN}',
      p_quantities => NULL, p_idempotency_key => 'm8-complete-out', p_evidence => 'no_proof', p_evidence_ref => '[M8] fixture');`)}
    UPDATE public.invoices SET status = 'cancelled' WHERE delivery_id = '${DEL}';
    INSERT INTO public.delivery_external_billings (delivery_id, reason, recorded_by) VALUES ('${DEL}', '[M8] billed in Chem Man', '${ADMIN}');`)}
    ${as(a, `public.create_invoice_for_unbilled_delivery('${DEL}', '${a}', ${key(a, 'out')}, 'new')`)}`],
  ['void_invoice', 'cannot', (a) => as(a, `public.void_invoice('${IP}', 'm8', ${key(a, 'void')})`)],
  ['batch_void', 'cannot', (a) => as(a, `public.batch_void_invoices(ARRAY['${IP}'::uuid], 'm8', '${a}', ${key(a, 'bvoid')})`)],
  ['delete_drafts', 'cannot', (a) => as(a, `public.delete_invoices(ARRAY[${ref('draft')}], '${a}', ${key(a, 'del')})`)],
  ['void_payment', 'cannot', (a) => `${setupAdmin(`${asUser(`r := ${allocate(ADMIN, 'vp')};`)}`)}
    ${as(a, `public.void_payment((SELECT id FROM public.allocation_sets WHERE check_number = 'vp'), 'm8', '${a}', ${key(a, 'vpay')})`)}`],
  ['write_off', 'cannot', (a) => as(a, `public.apply_write_off('${IP}', 100, 'm8', '${a}', ${key(a, 'wo')})`)],
  ['reverse_write_off', 'cannot', (a) => `${setupAdmin(`${asUser(`t := (public.apply_write_off('${IP}', 100, 'm8', '${ADMIN}', 'm8-wo-setup'))::text;`)}`)}
    ${as(a, `public.reverse_write_off((SELECT id FROM public.write_offs WHERE invoice_id = '${IP}' ORDER BY created_at DESC LIMIT 1), 'm8', '${a}', ${key(a, 'rwo')})`)}`],
  ['finance_charges', 'cannot', (a) => as(a, `public.generate_finance_charges(${TODAY}, '${a}', ARRAY['${C}'::uuid], ${key(a, 'fin')})`)],
  ['preview_finance', 'cannot', (a) => as(a, `public.preview_finance_charges(${TODAY})`)],
  ['close_month', 'cannot', (a) => as(a, `public.close_accounting_period((date_trunc('month', ${TODAY}) - interval '1 day')::date, '${a}', ${key(a, 'close')})`)],
  ['reopen_month', 'cannot', (a) => as(a, `public.reopen_accounting_period('${id('b8ff')}', 'm8', '${a}', ${key(a, 'reopen')})`)],
  ['month_figures', 'cannot', (a) => as(a, `public.get_monthly_summary(date_trunc('month', ${TODAY})::date, ${TODAY})`)],
  ['batch_statements', 'cannot', (a) => as(a, `public.generate_batch_statements(${TODAY}, '${a}', 'summary', ${key(a, 'bstmt')})`)],
  ['edit_prepay', 'cannot', (a) => as(a, `public.edit_prepay_credit(${ref('credit')}, 100, NULL, NULL, NULL, '${a}', ${key(a, 'eprepay')})`)],
  ['delete_prepay', 'cannot', (a) => as(a, `public.delete_prepay_credit(${ref('credit')}, 'm8', '${a}', ${key(a, 'dprepay')})`)],
  ['unpost', 'cannot', (a) => as(a, `public.unpost_invoice('${IP}', '${a}', ${key(a, 'unpost')})`)],
  ['unpost_group', 'cannot', (a) => as(a, `public.unpost_invoice_group('${id('b8fe')}', '${a}', ${key(a, 'unpostg')})`)],
  ['return_credit', 'cannot', (a) => as(a, `public.issue_return_credit('${id('b8fd')}', '${a}', ${key(a, 'rc')})`)],
  ['outside_refund', 'cannot', (a) => as(a, `public.record_outside_refund('${C}', 100, ${TODAY}, 'M8-RF', 'm8', ${ref('credit')}, '${a}', ${key(a, 'refund')})`)],
  ['returned_check', 'cannot', (a) => `${setupAdmin(`${asUser(`r := ${allocate(ADMIN, 'rc')};`)}`)}
    ${as(a, `public.record_returned_check((SELECT id FROM public.allocation_sets WHERE check_number = 'rc'), ${TODAY}, 'm8', '${a}', ${key(a, 'rchk')})`)}`],
  ['commission_payment', 'cannot', (a) => as(a, `public.create_commission_payment(ARRAY['${id('b8fc')}'::uuid], 'check', 'M8', ${TODAY}, NULL, '${a}', ${key(a, 'comm')})`)],
  ['vendor_bill', 'cannot', (a) => as(a, `public.create_vendor_bill('${id('b8fb')}', NULL, 'M8-B', ${TODAY}, NULL, NULL, 100, 0, NULL, NULL, false, ${key(a, 'bill')})`)],
  ['cost_fields', 'cannot', (a) => as(a, `public.get_admin_cost_fields('products', ARRAY['${P}'::uuid])`)],
  ['season_profit', 'cannot', (a) => as(a, `(SELECT json_agg(x) FROM public.get_season_comparison(2026, 2025) x)`)],
  ['change_role', 'cannot', (a) => as(a, `public.admin_update_profile('${REP}', 'admin', NULL, NULL, NULL, NULL, ${key(a, 'role')})`)],
  ['below_cost_order', 'cannot', (a) => `${as(a, `public.create_direct_order('${C}', ${TODAY}, '[M8] below cost', NULL, ${ITEM(1.00)}, '${a}', ${key(a, 'bco')})`)}
    IF v LIKE 'allowed%' THEN BEGIN SET CONSTRAINTS ALL IMMEDIATE; EXCEPTION WHEN OTHERS THEN v := 'refused at commit ' || SQLERRM; END; END IF;`],
  ['cost_columns', 'cannot', (a) => as(a, `(SELECT count(*) FROM (SELECT cost_cents FROM public.invoice_items LIMIT 1) x)`)],
  ['cost_columns_order', 'cannot', (a) => as(a, `(SELECT count(*) FROM (SELECT total_cost, total_profit FROM public.orders LIMIT 1) x)`)],
  ['cost_columns_product', 'cannot', (a) => as(a, `(SELECT count(*) FROM (SELECT current_cost FROM public.products LIMIT 1) x)`)],
];
// What office gets after M8: every 'can' and 'read' allowed, every 'cannot' refused.
const OFFICE_ALLOWED = new Set(CASES.filter(([, k]) => k === 'can' || k === 'read').map(([n]) => n));
// What a business-rule refusal must say for office.
const RULES = { field_save: /OFFICE_FIELD_INVOICE_REFUSED/, field_post: /OFFICE_FIELD_INVOICE_REFUSED/,
  quick_post_early: /DELIVERY_INVOICE_EXCEEDS_DELIVERED/, billed_outside: /DELIVERY_BILLED_OUTSIDE_CRX/ };
const ROLE_REFUSAL_GATE = /INSUFFICIENT_ROLE|Not authorized|Permission denied/i;

function probeAll(label, actors) {
  const out = {};
  for (const [name, , body] of CASES) {
    for (const [who, uid] of actors) {
      const res = attempt(uid, `${body(uid)}`);
      assert.match(res, /^ok\|/, `${label} ${name}/${who}: probe itself failed: ${res}`);
      out[`${name}/${who}`] = res.slice(3);
    }
  }
  console.log(`[${label}]`);
  for (const [k, v] of Object.entries(out)) console.log(`  ${k.padEnd(32)} ${v.slice(0, 150).replace(/\s+/g, ' ')}`);
  return out;
}
const cls = (v) => (v.startsWith('allowed') ? 'allowed' : 'refused');
const classes = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, cls(v)]));
const BASE = [['admin', ADMIN], ['rep', REP], ['driver', DRIVER]];
// Every public function body, by signature (to see exactly what M8 changed).
const bodies = () => Object.fromEntries(scalar(`SELECT string_agg(p.oid::regprocedure::text || '=' || md5(replace(p.prosrc, chr(13), '')), ';;' ORDER BY 1)
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace;`).split(';;').filter(Boolean).map((l) => [l.slice(0, l.lastIndexOf('=')), l.slice(l.lastIndexOf('=') + 1)]));
// A body that mixes cost with a sales-rep branch: Office must never pass its gate unless it was reviewed here.
const REP_COST = `prosrc ~* '(cost|margin|profit)' AND prosrc ~ $re$(=|IS NOT DISTINCT FROM)\\s*'sales_rep'|is_sales_rep\\(\\)$re$`;
const REVIEWED_REP_COST = new Set(['_save_invoice_below_cost_impl_20260810', '_save_invoice_lineage_unaware_impl_20260827']);
// Settings -> Users -> Role, as the signed-in `by`: the fifth user gets `role`.
const RUN = Date.now().toString(36);
const setRole = (by, role, k, commit = false) => attempt(by,
  `${asUser(`v := public.admin_update_profile('${OFFICE}', '${role}', NULL, NULL, NULL, NULL, '${k}-${RUN}')::text;`)}`, { commit });
// Committed role changes need a fresh retry key on a reused container (a used key replays its first answer).

// Reuse a container built up to (not including) M8: UNDO_PATHS_CONTAINER=<name> M8_PROOF_REUSE=1 (M8 is reversed
// again at the end; the committed fixtures stay).
const reuse = process.env.M8_PROOF_REUSE === '1';
if (reuse && !/^(crx-undo-paths|m8office)-/.test(process.env.UNDO_PATHS_CONTAINER || '')) {
  throw new Error('M8_PROOF_REUSE needs UNDO_PATHS_CONTAINER naming a throwaway proof container (crx-undo-paths-* or m8office-*)');
}

function main() {
  if (!reuse) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  seedAll();
  // ---------- BEFORE ----------
  assert.match(setRole(ADMIN, 'office', 'm8-before-role'), /^ok\|.*"error" ?: ?"Invalid role/, 'before M8: Settings refuses the office role');
  // Past every trigger (the role-lock guard answers first otherwise): the constraint itself refuses the value.
  assert.match(docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { allowFailure: true,
    input: `BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.profiles SET role = 'office' WHERE id = '${OFFICE}'; ROLLBACK;` }).stderr,
  /profiles_role_check/, 'before M8: the role list refuses office');
  const before = probeAll('Before M8', BASE);
  const bodiesBefore = bodies();

  // ---------- APPLY ----------
  assert.match(run(candidate).stderr, /M8_OFFICE_PREFLIGHT: run this file as one transaction/, 'autocommit apply must refuse');
  const applied = run(candidate, ['-1']);
  assert.equal(applied.status, 0, `M8 must apply:\n${applied.stderr}`);
  assert.match(run(candidate, ['-1']).stderr, /M8_OFFICE_PREFLIGHT: not the reviewed body/, 'a second apply must refuse');
  // Exactly the 39 reviewed bodies changed and four helpers were added; nothing else moved.
  const bodiesAfter = bodies();
  const changed = Object.keys(bodiesAfter).filter((k) => bodiesBefore[k] !== bodiesAfter[k]).sort();
  const pinned = [...candidate.matchAll(/^\s+\('(public\.[^']+)', '[0-9a-f]{32}'\)/gm)].map((m) => m[1].replace(/^public\./, ''));
  const UNCHANGED_PIN = '_get_ar_aging_impl_20270316(date,uuid)';  // pinned, not replaced (the aging wrappers read it)
  const expected = [...new Set(pinned)].filter((sig) => sig !== UNCHANGED_PIN).concat(['is_billing_staff()', 'is_office()', 'require_admin_sales_rep_or_office()', 'require_billing_staff()']).sort();
  assert.deepEqual(changed, expected, 'M8 changes exactly the pinned bodies and adds the four helpers');
  assert.equal(new Set(pinned).size, 40, 'the preflight pins 39 replaced bodies and one relied-on body');
  const repCost = new Set(scalar(`SELECT COALESCE(string_agg(DISTINCT proname, ',' ORDER BY proname), '') FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND ${REP_COST}`).split(',').filter(Boolean));
  const repCostChanged = changed.map((sig) => sig.slice(0, sig.indexOf('('))).filter((n) => repCost.has(n));
  for (const f of repCostChanged) assert.ok(REVIEWED_REP_COST.has(f), `${f} mixes cost with a rep branch and now lets office in: review it`);
  console.log(`[bodies] ${changed.length} changed (${new Set(pinned).size - 1} re-created + 4 helpers); rep+cost bodies office now passes: ${repCostChanged.join(', ') || 'none'}`);
  // Mason assigns the role in Settings (admin_update_profile, as the signed-in admin); nobody else can.
  assert.match(setRole(OFFICE, 'office', 'm8-self-role'), /^P0001\|Permission denied/, 'a driver cannot make themselves office');
  assert.match(setRole(ADMIN, 'office', 'm8-role', true), /^ok\|.*"success" ?: ?true/, 'the admin assigns the office role');
  assert.equal(scalar(`SELECT role || ':' || is_active FROM public.profiles WHERE id = '${OFFICE}';`), 'office:true');

  // ---------- AFTER ----------
  const after = probeAll('After M8', [...BASE, ['office', OFFICE]]);
  const failures = [];
  // No other cell moved.
  for (const [k, v] of Object.entries(classes(before))) if (cls(after[k]) !== v) failures.push(`${k}: ${v} before, ${cls(after[k])} after (${after[k].slice(0, 120)})`);
  for (const [name, kind] of CASES) {
    const v = after[`${name}/office`];
    if (kind === 'rule' && !RULES[name].test(v)) failures.push(`${name}/office: expected ${RULES[name]}, got ${v.slice(0, 160)}`);
    if (kind !== 'gate' && OFFICE_ALLOWED.has(name) !== (cls(v) === 'allowed')) failures.push(`${name}/office: expected ${OFFICE_ALLOWED.has(name) ? 'allowed' : 'refused'}, got ${v.slice(0, 160)}`);
    if (kind === 'cannot' && cls(v) === 'refused' && !/^refused (at commit )?.*/.test(v)) failures.push(`${name}/office: odd refusal ${v}`);
    if (kind === 'cannot' && !name.startsWith('cost_columns') && name !== 'edit_posted' && name !== 'below_cost_order' && !ROLE_REFUSAL.test(v)) {
      failures.push(`${name}/office: refused, but not by a role check: ${v.slice(0, 160)}`);
    }
    // The prover's own stored_cost note (read as postgres) is not part of what office got back.
    const leaked = leaks(v.replace(/ stored_cost=\d+$/, ''));
    const keyed = name === 'detailed_statement' ? v.replaceAll('"total_cost_cents"', '"total_billed_cents"') : v;
    if (cls(v) === 'allowed' && COST_KEY.test(keyed)) failures.push(`${name}/office: a cost, margin or profit field: ${v.slice(0, 200)}`);
    if (leaked.length) failures.push(`${name}/office: shows cost or profit (${leaked.join(', ')}): ${v.slice(0, 200)}`);
  }
  // The group post's gate lets office through to the same answer an admin gets.
  if (after['post_group_gate/office'] !== after['post_group_gate/admin'] || ROLE_REFUSAL_GATE.test(after['post_group_gate/office'])) {
    failures.push(`post_group_gate: office ${after['post_group_gate/office']} vs admin ${after['post_group_gate/admin']}`);
  }
  // Office reads every billing row an admin reads.
  if (after['rows/office'] !== after['rows/admin']) failures.push(`rows: office ${after['rows/office']} vs admin ${after['rows/admin']}`);
  // Office reads exactly what an admin reads (same rows, same figures), except the stock read, which strips cost.
  for (const [name, kind] of CASES) {
    if (kind === 'read' && name !== 'inventory_position' && after[`${name}/office`] !== after[`${name}/admin`]) {
      failures.push(`${name}: office ${after[`${name}/office`].slice(0, 120)} vs admin ${after[`${name}/admin`].slice(0, 120)}`);
    }
  }
  // The stock read gives office the product's row, with no cost field in it.
  if (!after['customer_aging/office'].includes(C)) failures.push(`customer_aging/office has no row for the customer: ${after['customer_aging/office'].slice(0, 160)}`);
  if (!new RegExp(`"product_id":\\s*"${P}"`).test(after['inventory_position/office']) || COST_KEY.test(after['inventory_position/office'])) {
    failures.push(`inventory_position/office: ${after['inventory_position/office'].slice(0, 200)}`);
  }
  if (!/ status=posted$/.test(after['batch_post/office'])) failures.push(`batch_post/office: ${after['batch_post/office']}`);
  if (!/ status=posted$/.test(after['post/office'])) failures.push(`post/office: ${after['post/office']}`);
  if (!/stored_cost=43179$/.test(after['new_order/office'])) failures.push(`new_order/office stored cost: ${after['new_order/office']}`);
  // Office's draft stores the server's cost, never the 1 cent it sent.
  if (!/stored_cost=43179$/.test(after['draft/office'])) failures.push(`draft/office stored cost: ${after['draft/office']}`);
  // A below-cost line needs an admin, as for a rep (Q2), without the cost in the message.
  if (!/BELOW_COST_ADMIN_REQUIRED/.test(after['below_cost_order/office'])) failures.push(`below_cost_order/office: ${after['below_cost_order/office']}`);
  // A posted invoice refuses a save for everyone.
  if (!/posted invoice is unchanged/.test(after['edit_posted/office'])) failures.push(`edit_posted/office: ${after['edit_posted/office']}`);
  assert.deepEqual(failures, [], `M8 proof failures:\n  ${failures.join('\n  ')}`);

  // ---------- ROLLBACK ----------
  assert.match(run(reverse, ['-1']).stderr, /M8_OFFICE_REVERSE: a profile still has the office role/, 'reverse refuses while office is assigned');
  assert.match(run(reverse).stderr, /M8_OFFICE_REVERSE: run this file as one transaction/, 'autocommit reverse must refuse');
  assert.match(setRole(ADMIN, 'driver', 'm8-unrole', true), /^ok\|.*"success" ?: ?true/);
  // Sol delta HIGH 4 (red first): a later change to a pinned body's security mode, or to an M8 helper, stops the
  // rollback, so it never puts back an older definition over a newer one.
  assert.equal(run('ALTER FUNCTION public.get_ar_aging(date) SECURITY INVOKER;').status, 0);
  assert.match(run(reverse, ['-1']).stderr, /M8_OFFICE_REVERSE: not the M8 body/, 'reverse refuses a pinned body made SECURITY INVOKER after M8');
  assert.equal(run('ALTER FUNCTION public.get_ar_aging(date) SECURITY DEFINER;').status, 0);
  assert.equal(run("ALTER FUNCTION public.is_billing_staff() SET work_mem = '64kB';").status, 0);
  assert.match(run(reverse, ['-1']).stderr, /M8_OFFICE_REVERSE: an M8 helper changed since M8/, 'reverse refuses a helper changed after M8');
  assert.equal(run('ALTER FUNCTION public.is_billing_staff() RESET work_mem;').status, 0);
  // Red first (Sol delta round 3, HIGH 6 and 7): a pinned body given another owner, or a grant made WITH GRANT OPTION,
  // after M8 stops the rollback too.
  assert.equal(runAdmin(`DO $o$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'm8_probe_owner') THEN CREATE ROLE m8_probe_owner; END IF; END $o$;
    GRANT CREATE ON SCHEMA public TO m8_probe_owner; ALTER FUNCTION public.get_ar_aging(date) OWNER TO m8_probe_owner;`).status, 0);
  assert.match(run(reverse, ['-1']).stderr, /M8_OFFICE_REVERSE: not the M8 body/, 'reverse refuses a pinned body whose owner changed after M8');
  assert.equal(runAdmin('ALTER FUNCTION public.get_ar_aging(date) OWNER TO postgres; REVOKE CREATE ON SCHEMA public FROM m8_probe_owner;').status, 0);
  assert.equal(run('GRANT EXECUTE ON FUNCTION public.get_ar_aging(date) TO authenticated WITH GRANT OPTION;').status, 0);
  assert.match(run(reverse, ['-1']).stderr, /M8_OFFICE_REVERSE: not the M8 body/, 'reverse refuses a grant made WITH GRANT OPTION after M8');
  assert.equal(run('REVOKE GRANT OPTION FOR EXECUTE ON FUNCTION public.get_ar_aging(date) FROM authenticated;').status, 0);
  // Grant order is not a change: the same EXECUTE grants re-issued in another order still match.
  assert.equal(run(`REVOKE ALL ON FUNCTION public.get_ar_aging(date) FROM authenticated, service_role;
    GRANT EXECUTE ON FUNCTION public.get_ar_aging(date) TO service_role; GRANT EXECUTE ON FUNCTION public.get_ar_aging(date) TO authenticated;`).status, 0);
  const back = run(reverse, ['-1']);
  assert.equal(back.status, 0, `reverse must apply:\n${back.stderr}`);
  assert.match(setRole(ADMIN, 'office', 'm8-after-reverse'), /^ok\|.*"error" ?: ?"Invalid role/, 'after the reverse Settings refuses office again');
  const reversed = probeAll('After the reverse', BASE);
  assert.deepEqual(classes(reversed), classes(before), 'the reverse gives every BEFORE outcome back');
  assert.match(run(reverse, ['-1']).stderr, /M8_OFFICE_REVERSE: not the M8 body/, 'reverse refuses when M8 is not installed');
  const again = run(candidate, ['-1']);
  assert.equal(again.status, 0, `M8 must re-apply after the reverse:\n${again.stderr}`);
  if (reuse) assert.equal(run(reverse, ['-1']).status, 0, 'leave a reused container as found');
  console.log('M8_OFFICE_ROLE_PROOF_PASS');
}

try { main(); } finally { if (!reuse && process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
