#!/usr/bin/env node
/**
 * Real-schema proof for 20270316140000_m7_closed_month_lock.sql (M7: Close Month locked in the database, chemical
 * sales, field application invoices and payments; gap 21: Month-End lists unbilled deliveries for review). Written first: on staging's schema
 * every "refused" case below is saved (or the close goes through), which this script asserts before applying M7.
 *
 * Builds the production baseline plus every post-baseline migration before M7 in a network-disabled PostgreSQL
 * container (scripts/smoke/undo-paths/harness.mjs). Setup (committed): an admin and a rep; a $500.00 misc charge dated
 * 2026-10-05 part-paid by a $200.00 Record Payment dated 2026-10-15 (allocate_payment); a $300.00 one dated 2026-10-06
 * already past due; a field application invoice dated 2026-10-07; a $300.00 Prepayment Manager check and a $100.00
 * manual credit entered in October; a draft dated today; a $50.00 credit memo today; October 2026 closed through the
 * real close (reviewed token). Every case runs in its own rolled-back transaction.
 *   P1 a new draft dated in October (admin, rep) and a draft re-dated into October                    refused (B12b)
 *   P2 direct SQL on the October invoice: total, date, void, delete; direct INSERTs dated October of an invoice,
 *      a legacy payment and an M9 reversal entry                                                     refused (B13)
 *   P3 the October payment: direct amount, date, deactivate; Record Payment dated October; void      refused
 *   P4 the October credits: manual amount edit, check amount edit, direct amount change, delete      refused (B13b)
 *   P5 today-dated work on October rows: pay, pay then void that payment, apply prepay, write-off,
 *      credit memo, mark overdue, returned check (bank date October), outside refund, notes edit     saved, and
 *      October's Month-End figures (review token) unchanged
 *   P6 gap 21 is a warning (Mason, 28 Nov): get_month_end_unbilled lists September's unbilled delivery and short
 *      bill (not the one billed outside CRX, the fully billed one or October's) and the rush order waiting for a
 *      price; a rep is refused; the close still goes through. A direct close or a moved closed period over a draft:
 *      refused (the close's draft rule, now on the table too)
 *   P7 reopen October (admin, reason), edit, close again: locked again. Two sessions: a draft dated
 *      October saved while October is being closed: the close waits and is refused (no draft lands in a closed month)
 *   P8 field application invoices (Mason, Q3: locked too): a direct change and a save dated October are refused;
 *      the field screen's save in the open month is unchanged
 *   P9 apply: autocommit refused; refused while a draft sits in a closed month; a second apply refused; the reverse
 *      (scripts/smoke/m7-closed-month-lock-reverse.sql) restores every BEFORE result; M7 re-applies.
 *
 * Run: node scripts/smoke/prove-m7-closed-month-lock-real-schema.mjs   (needs Docker; never touches live)
 * Reuse a container built up to (not including) M7: UNDO_PATHS_CONTAINER=<name> M7LOCK_PROOF_REUSE=1 (M7 is reversed
 * again at the end; the committed setup stays). Prints M7_CLOSED_MONTH_LOCK_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, USERS, ROOT, NAME, docker, scalar } from './undo-paths/harness.mjs';

const CANDIDATE = '20270316140000_m7_closed_month_lock.sql';
const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
const candidate = lf(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
const reverse = lf(path.join(ROOT, 'scripts', 'smoke', 'm7-closed-month-lock-reverse.sql'));
const reuse = process.env.M7LOCK_PROOF_REUSE === '1';
if (reuse && !/^(crx-undo-paths|m7lock)-/.test(process.env.UNDO_PATHS_CONTAINER || '')) {
  throw new Error('M7LOCK_PROOF_REUSE needs UNDO_PATHS_CONTAINER naming a throwaway proof container (crx-undo-paths-* or m7lock-*)');
}
const ADMIN = USERS.admin; const REP = USERS.rep;
const uid = (n) => `7c7a0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CA = uid('b7c1'); const CS = uid('b7c2'); const CM = uid('b7c3'); const MANUAL = uid('b7a1');
const INV_OCT = uid('b7e1'); const INV_OCT2 = uid('b7e2'); const INV_FIELD = uid('b7e3'); const MEMO = uid('b7e4');
const PROD = uid('b7d1'); const PFIELD = uid('b7d2'); const GF = uid('b7b1');
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
const PAY_OCT = `(SELECT id FROM public.allocation_sets WHERE customer_id = '${CA}' AND check_number = '7001')`;
const CHECK_OCT = `(SELECT id FROM public.prepay_credits WHERE customer_id = '${CA}' AND source_type = 'check')`;
const MANUAL_OCT = `'${MANUAL}'::uuid`;
let DRAFT_NOV = null;  // read after setup (the probe's app calls cannot read the proof schema)
const OCT_PERIOD = "(SELECT id FROM public.accounting_periods WHERE period_end = DATE '2026-10-31')";

// psql as supabase_admin, so a fixture can be written with triggers off (replica) inside the same transaction.
const PSQL = ['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
const run = (sql, flags = []) => docker([...PSQL, ...flags], { input: sql, allowFailure: true });
const runAs = (user, sql, flags = []) => docker(['exec', '-i', NAME, 'psql', '-U', user, '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags], { input: sql, allowFailure: true });
/** Like run, but without blocking the event loop (two sessions at once). Resolves to stdout + stderr. */
function runAsync(sql) {
  return new Promise((resolve) => {
    const p = spawn('docker', PSQL, { cwd: ROOT });
    let out = '';
    p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { out += c; });
    p.on('close', () => resolve(out));
    p.stdin.end(sql);
  });
}
const raw = (sql) => `SET LOCAL session_replication_role = replica; ${sql} SET LOCAL session_replication_role = origin;`;
const claims = (u) => `PERFORM set_config('request.jwt.claims', '{"sub":"${u}","role":"authenticated"}', true);
  PERFORM set_config('request.jwt.claim.sub', '${u}', true);`;
/** stmt runs as the signed-in user u (role authenticated); the outcome lands in t. */
const call = (u, stmt) => `BEGIN ${claims(u)} SET LOCAL ROLE authenticated; ${stmt}; RESET ROLE; t := 'saved';
  EXCEPTION WHEN OTHERS THEN t := 'refused: ' || left(SQLERRM, 160); END;`;
/** stmt runs as postgres directly (a write that skips every function). */
const direct = (stmt) => `BEGIN SET LOCAL ROLE postgres; ${stmt}; RESET ROLE; t := 'saved';
  EXCEPTION WHEN OTHERS THEN t := 'refused: ' || left(SQLERRM, 160); END;`;
/** stmt runs as service_role directly (a server job's table write, Sol r3 HIGH 3). */
const asService = (stmt) => `BEGIN SET LOCAL ROLE service_role; ${stmt}; RESET ROLE; t := 'saved';
  EXCEPTION WHEN OTHERS THEN t := 'refused: ' || left(SQLERRM, 160); END;`;
const token = (start, end) => `(SELECT public.get_monthly_summary(DATE '${start}', DATE '${end}') ->> 'review_token')`;
const octToken = `${claims(ADMIN)} SET LOCAL ROLE authenticated; t2 := ${token('2026-10-01', '2026-10-31')}; RESET ROLE;`;

function probe(body, pre = '') {
  const sql = `BEGIN;
${pre}
DO $probe$
DECLARE v text := ''; t text; t2 text; t3 text; r jsonb; u uuid;
BEGIN
  ${body}
  RAISE NOTICE 'RESULT|%', v;
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'RESULT|ERROR %', SQLERRM;
END
$probe$;
ROLLBACK;`;
  const res = run(sql);
  assert.equal(res.status, 0, `probe failed to run:\n${res.stderr}`);
  const m = /RESULT\|([^\n]*)/.exec(res.stderr);
  assert.ok(m, `probe printed no RESULT:\n${res.stderr}`);
  return m[1].trimEnd();
}
const one = (u, stmt) => probe(`${call(u, stmt)} v := t;`);
const raw1 = (stmt) => probe(`${direct(stmt)} v := t;`);
/** A today-dated action on October rows: its outcome, and whether October's figures stayed the same. */
const kept = (setup) => probe(`${octToken} t3 := t2; ${setup}
  v := t; ${octToken} v := v || CASE WHEN t2 = t3 THEN ' | october same' ELSE ' | OCTOBER CHANGED' END;`);

// ---------------------------------------------------------------------------------------------------------------
function setup() {
  const s = run(`BEGIN;
    CREATE SCHEMA IF NOT EXISTS m7_proof; CREATE TABLE IF NOT EXISTS m7_proof.ids (name text PRIMARY KEY, id uuid NOT NULL);
    ${raw(`INSERT INTO public.customers (id, farm_name, account_number) VALUES ('${CA}', '[M7] Farm A', '[M7]-A'), ('${CS}', '[M7] Farm S', '[M7]-S'), ('${CM}', '[M7] Farm M', '[M7]-M') ON CONFLICT DO NOTHING;
      -- A legacy credit (no source type: no current writer makes one; edit_prepay_credit still edits its amount), own customer.
      INSERT INTO public.prepay_credits (id, customer_id, season, original_amount_cents, balance_cents, payment_method, reference_number, notes, created_by, created_at)
        VALUES ('${MANUAL}', '${CM}', 2026, 10000, 10000, 'cash', 'M7-MAN', 'legacy credit', '${ADMIN}', '2026-10-11 15:00Z') ON CONFLICT DO NOTHING;
      UPDATE public.customers SET prepay_balance_cents = 10000 WHERE id = '${CM}';
      INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit) VALUES ('${PROD}', '[M7] product', 'Gal', 'liquid', 'Gal') ON CONFLICT DO NOTHING;
      -- Field application fixtures (Q3: field invoices are locked too), as prove-field-app-save-refuses-other-editors.
      INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
          current_cost, tier1_price, tier2_price, tier3_price, is_active)
        VALUES ('${PFIELD}', '[M7] field chem', 'M7-F1', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 5, 30, 30, 30, true) ON CONFLICT DO NOTHING;
      INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${GF}', '${CA}', '[M7] field', 100, true) ON CONFLICT DO NOTHING;
      INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary, price_override_cents)
        SELECT '${GF}', '${CA}', 100, true, NULL WHERE NOT EXISTS (SELECT 1 FROM public.field_billing_defaults WHERE field_id = '${GF}');
      INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, posted_by, posted_at) VALUES
        ('${INV_OCT}', 'M7-OCT', '${CA}', 'misc_charge', 'posted', DATE '2026-10-05', DATE '2027-01-31', 50000, '${ADMIN}', '${ADMIN}', '2026-10-05 15:00Z'),
        ('${INV_OCT2}', 'M7-OCT2', '${CA}', 'misc_charge', 'posted', DATE '2026-10-06', DATE '2026-11-01', 30000, '${ADMIN}', '${ADMIN}', '2026-10-06 15:00Z'),
        ('${INV_FIELD}', 'M7-FIELD', '${CA}', 'field_application', 'posted', DATE '2026-10-07', DATE '2027-01-31', 20000, '${ADMIN}', '${ADMIN}', '2026-10-07 15:00Z'),
        ('${MEMO}', 'M7-MEMO', '${CA}', 'credit_memo', 'posted', ${TODAY}, NULL, -5000, '${ADMIN}', '${ADMIN}', now()) ON CONFLICT DO NOTHING;`)}
    COMMIT;`);
  assert.equal(s.status, 0, s.stderr);
  const steps = [
    ['payment', `r := public.allocate_payment('${CA}', 20000, 'check', 'M7-PAY', '7001', DATE '2026-10-15', 'm7',
      jsonb_build_array(jsonb_build_object('invoice_id', '${INV_OCT}', 'amount_cents', 20000)), '${ADMIN}', 'm7-setup-pay')`],
    ['check', `r := public.create_prepay_check_splits('${CA}', 'M7-CHK', '[{"label":"A","amount_cents":30000}]'::jsonb, '${ADMIN}', 'm7-setup-check')`],
    ['draft', `u := public.save_invoice(jsonb_build_object('customer_id', '${CA}', 'invoice_type', 'misc_charge'), '[]'::jsonb, 'm7-setup-draft'); RESET ROLE;
      INSERT INTO m7_proof.ids VALUES ('draft_nov', u) ON CONFLICT (name) DO UPDATE SET id = EXCLUDED.id`],
  ];
  for (const [label, stmt] of steps) {
    const r = run(`BEGIN; DO $s$ DECLARE r jsonb; u uuid; BEGIN ${claims(ADMIN)} SET LOCAL ROLE authenticated; ${stmt}; RESET ROLE; END $s$; COMMIT;`);
    assert.equal(r.status, 0, `setup ${label}: ${r.stderr}`);
  }
  // The two credits were entered in October (as M9's prover does: real writer, then the entry day moved back).
  const back = run(`BEGIN; ${raw(`UPDATE public.prepay_credits SET created_at = '2026-10-10 15:00Z' WHERE customer_id = '${CA}';`)} COMMIT;`);
  assert.equal(back.status, 0, back.stderr);
  const close = run(`BEGIN; DO $s$ DECLARE r jsonb; BEGIN ${claims(ADMIN)} SET LOCAL ROLE authenticated;
    r := public.close_accounting_period(DATE '2026-10-31', '${ADMIN}', 'm7-setup-close-oct', ${token('2026-10-01', '2026-10-31')}, true, true);
    RESET ROLE; END $s$; COMMIT;`);
  assert.equal(close.status, 0, `setup close October: ${close.stderr}`);
  assert.equal(run("BEGIN; INSERT INTO m7_proof.ids VALUES ('setup_done', gen_random_uuid()); COMMIT;").status, 0);
  const state = scalar(`SELECT (SELECT status FROM public.accounting_periods WHERE period_end = DATE '2026-10-31') || ' '
    || (SELECT status || ':' || balance_cents FROM public.invoices WHERE id = '${INV_OCT}') || ' '
    || (SELECT string_agg(source_type || ':' || balance_cents, ',' ORDER BY source_type) FROM public.prepay_credits WHERE customer_id = '${CA}');`);
  assert.match(state, /^closed posted:30000 /, `setup state: ${state}`);
  console.log(`[setup] October closed; October invoice $500 with $200 paid on Oct 15; credits ${state.split(' ')[2]}`);
}

// --- gap 21 fixtures (inside a probe, triggers off) ------------------------------------------------------------
let fx = 0;
/** An order with one $40 line of `units`, a delivery completed on `day` delivering them, and an invoice billing `billed`. */
function delivery(day, units, billed, { outside = false } = {}) {
  fx += 1;
  const o = uid(`b7f${fx}0`); const l = uid(`b7f${fx}1`); const d = uid(`b7f${fx}2`); const inv = uid(`b7f${fx}3`);
  return raw(`
    INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw) VALUES ('${o}', '[M7] o${fx}', '${CS}', 'confirmed', false);
    INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit, total_units_needed, total_price, profit, net_margin, quantity_delivered, quantity_remaining, unit_size)
      VALUES ('${l}', '${o}', '${PROD}', '[M7] product', 40, 20, ${units}, ${units * 40}, ${units * 20}, 50, ${units}, 0, 'Gal');
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, completed_at, created_by)
      VALUES ('${d}', '[M7] d${fx}', '${o}', '${CS}', DATE '${day}', 'completed', TIMESTAMPTZ '${day} 18:00Z', '${ADMIN}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size) VALUES ('${d}', '${l}', '${PROD}', ${units}, ${units}, 'Gal');
    ${billed > 0 ? `INSERT INTO public.invoices (id, invoice_number, order_id, delivery_id, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by)
        VALUES ('${inv}', 'M7-D${fx}', '${o}', '${d}', '${CS}', 'chemical_sale', 'draft', ${TODAY}, ${billed * 4000}, '${ADMIN}');
      INSERT INTO public.invoice_items (invoice_id, order_item_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, unit_size)
        VALUES ('${inv}', '${l}', '${PROD}', '[M7] product', ${billed}, 4000, ${billed * 4000}, 2000, 'Gal');` : ''}
    ${outside ? `INSERT INTO public.delivery_external_billings (delivery_id, reason, recorded_by) VALUES ('${d}', 'billed in Chem Man', '${ADMIN}');` : ''}`);
}
const septDraft = () => raw(`INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by)
  VALUES ('M7-SEP', '${CS}', 'misc_charge', 'draft', DATE '2026-09-15', 0, '${ADMIN}');`);
const fieldSave = (day, key) => `PERFORM public.save_field_app_invoice(NULL, jsonb_build_object('invoice_date', ${day}, 'salesman_id', '${ADMIN}'),
  jsonb_build_array(jsonb_build_object('field_id', '${GF}', 'map_number', 1, 'total_acres', 100, 'planted_acres', 100, 'applied_acres', 10, 'sort_order', 1)),
  jsonb_build_array(jsonb_build_object('description', 'M7 field chem', 'rate_per_acre', 128, 'rate_unit', 'oz', 'unit_size', 'Gal',
    'cost_cents', 500, 'sort_order', 0, 'manual_override', false, 'product_id', '${PFIELD}')), '${ADMIN}', NULL, '${key}')`;
const closeSep = (fixture) => probe(`${call(ADMIN, `r := public.close_accounting_period(DATE '2026-09-30', '${ADMIN}', 'm7-close-sep-${fx}',
    ${token('2026-09-01', '2026-09-30')}, true, true)`)} v := t;`, fixture);

const CASES = {
  // P1 (B12b)
  p1_new_draft: () => one(ADMIN, `PERFORM public.save_invoice(jsonb_build_object('customer_id', '${CA}', 'invoice_type', 'misc_charge', 'invoice_date', '2026-10-20'), '[]'::jsonb, 'm7-p1a')`),
  p1_new_draft_rep: () => one(REP, `PERFORM public.save_invoice(jsonb_build_object('customer_id', '${CA}', 'invoice_type', 'misc_charge', 'invoice_date', '2026-10-20'), '[]'::jsonb, 'm7-p1b')`),
  p1_redate: () => one(ADMIN, `PERFORM public.save_invoice(jsonb_build_object('id', ${DRAFT_NOV}, 'customer_id', '${CA}', 'invoice_type', 'misc_charge', 'invoice_date', '2026-10-20'), '[]'::jsonb, 'm7-p1c')`),
  // P2 (B13)
  p2_total: () => raw1(`UPDATE public.invoices SET total_amount_cents = total_amount_cents + 100 WHERE id = '${INV_OCT}'`),
  p2_redate: () => raw1(`UPDATE public.invoices SET invoice_date = DATE '2026-11-02' WHERE id = '${INV_OCT}'`),
  p2_void: () => raw1(`UPDATE public.invoices SET status = 'voided', voided_at = now(), voided_by = '${ADMIN}', void_reason = 'm7' WHERE id = '${INV_OCT}'`),
  p2_soft_delete: () => raw1(`UPDATE public.invoices SET deleted_at = now() WHERE id = '${INV_OCT2}'`),
  p2_insert: () => raw1(`INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by)
    VALUES ('M7-INS', '${CA}', 'misc_charge', 'draft', DATE '2026-10-21', 0, '${ADMIN}')`),
  // Sol r1 H5 (refuted by proof): a closed-month posted invoice's lines are already frozen by
  // trg_refuse_posted_invoice_child_write (posting locks lines), so M7 adds no invoice_items trigger.
  p2_line: () => probe(`${direct(`UPDATE public.invoice_items SET description = 'changed' WHERE invoice_id = '${INV_OCT}'`)} v := t;`,
    raw(`INSERT INTO public.invoice_items (invoice_id, description, quantity, unit_price_cents, extended_cents, cost_cents, charge_type)
      VALUES ('${INV_OCT}', '[M7] freight', 1, 50000, 50000, 0, 'freight');`)),
  // P2b: the legacy payments table and M9's reversal entries (Month-End counts both by their own date)
  p2_legacy_payment: () => raw1(`INSERT INTO public.payments (customer_id, payment_date, amount, payment_method, recorded_by)
    VALUES ('${CA}', DATE '2026-10-22', 10, 'check', '${ADMIN}')`),
  p2_reversal_entry: () => raw1(`INSERT INTO public.money_reversals (kind, customer_id, entry_date, amount_cents, reference, reason, performed_by)
    VALUES ('outside_refund', '${CA}', DATE '2026-10-22', 100, 'm7', 'm7 direct entry', '${ADMIN}')`),
  // P3
  p3_amount: () => raw1(`UPDATE public.allocation_sets SET total_payment_cents = total_payment_cents + 100 WHERE id = ${PAY_OCT}`),
  p3_date: () => raw1(`UPDATE public.allocation_sets SET payment_date = DATE '2026-11-02' WHERE id = ${PAY_OCT}`),
  p3_deactivate: () => raw1(`UPDATE public.allocation_sets SET is_active = false WHERE id = ${PAY_OCT}`),
  p3_pay_october: () => one(ADMIN, `PERFORM public.allocate_payment('${CA}', 1000, 'check', 'M7-P3', '7003', DATE '2026-10-20', 'm7', '[]'::jsonb, '${ADMIN}', 'm7-p3')`),
  p3_void: () => one(ADMIN, `PERFORM public.void_payment(${PAY_OCT}, 'm7', '${ADMIN}', 'm7-p3v')`),
  // P4 (B13b)
  p4_manual_amount: () => one(ADMIN, `PERFORM public.edit_prepay_credit(${MANUAL_OCT}, 5000, NULL, NULL, NULL, '${ADMIN}', 'm7-p4a')`),
  p4_check_amount: () => one(ADMIN, `PERFORM public.edit_prepay_credit(${CHECK_OCT}, 20000, NULL, NULL, NULL, '${ADMIN}', 'm7-p4b')`),
  p4_direct_amount: () => raw1(`UPDATE public.prepay_credits SET original_amount_cents = original_amount_cents + 100 WHERE id = ${MANUAL_OCT}`),
  p4_direct_delete: () => raw1(`DELETE FROM public.prepay_credits WHERE id = ${MANUAL_OCT}`),
  p4_delete: () => one(ADMIN, `PERFORM public.delete_prepay_credit(${MANUAL_OCT}, 'm7', '${ADMIN}', 'm7-p4d')`),
  // P5: today-dated work on October rows
  p5_pay: () => kept(`${call(ADMIN, `PERFORM public.allocate_payment('${CA}', 30000, 'check', 'M7-P5', '7005', ${TODAY}, 'm7',
      jsonb_build_array(jsonb_build_object('invoice_id', '${INV_OCT}', 'amount_cents', 30000)), '${ADMIN}', 'm7-p5a')`)}
    t := t || ' ' || (SELECT status || ':' || balance_cents FROM public.invoices WHERE id = '${INV_OCT}');`),
  p5_pay_void: () => kept(`${call(ADMIN, `PERFORM public.allocate_payment('${CA}', 30000, 'check', 'M7-P5V', '7006', ${TODAY}, 'm7',
      jsonb_build_array(jsonb_build_object('invoice_id', '${INV_OCT}', 'amount_cents', 30000)), '${ADMIN}', 'm7-p5b');
    PERFORM public.void_payment((SELECT id FROM public.allocation_sets WHERE check_number = '7006'), 'm7', '${ADMIN}', 'm7-p5bv')`)}
    t := t || ' ' || (SELECT status || ':' || balance_cents FROM public.invoices WHERE id = '${INV_OCT}');`),
  p5_apply_prepay: () => kept(`${call(ADMIN, `PERFORM public.apply_prepay_to_invoice(${CHECK_OCT}, '${INV_OCT}', 10000, '${ADMIN}', 'm7-p5c')`)}
    t := t || ' ' || (SELECT balance_cents FROM public.invoices WHERE id = '${INV_OCT}');`),
  p5_write_off: () => kept(`${call(ADMIN, `PERFORM public.apply_write_off('${INV_OCT}', 5000, 'm7 small balance', '${ADMIN}', 'm7-p5d')`)}
    t := t || ' ' || (SELECT balance_cents FROM public.invoices WHERE id = '${INV_OCT}');`),
  p5_credit_memo: () => kept(`${call(ADMIN, `PERFORM public.apply_credit_memo_to_invoice('${MEMO}', '${INV_OCT}', 5000, '${ADMIN}', 'm7-p5e')`)}
    t := t || ' ' || (SELECT balance_cents FROM public.invoices WHERE id = '${INV_OCT}');`),
  p5_overdue: () => kept(`${direct('PERFORM public.mark_overdue_invoices()')}
    t := t || ' ' || (SELECT status FROM public.invoices WHERE id = '${INV_OCT2}');`),
  p5_returned_check: () => kept(`${call(ADMIN, `PERFORM public.record_returned_check(${PAY_OCT}, DATE '2026-10-20', 'NSF: returned by the bank', '${ADMIN}', 'm7-p5f')`)}
    t := t || ' ' || (SELECT status || ':' || balance_cents FROM public.invoices WHERE id = '${INV_OCT}');`),
  p5_refund: () => kept(`${call(ADMIN, `PERFORM public.record_outside_refund('${CA}', 5000, ${TODAY}, 'QuickBooks check 1042', 'm7 refund', ${CHECK_OCT}, '${ADMIN}', 'm7-p5g')`)}
    t := t || ' ' || (SELECT balance_cents FROM public.prepay_credits WHERE id = ${CHECK_OCT});`),
  p5_notes: () => kept(`${call(ADMIN, `PERFORM public.edit_prepay_credit(${CHECK_OCT}, NULL, NULL, NULL, 'm7 note', '${ADMIN}', 'm7-p5h')`)}`),
  // P6 gap 21 (closing September)
  // P6 gap 21 is a warning (Mason, Q4): Month-End lists unbilled deliveries and rush orders waiting for pricing;
  // the close still goes through. One probe: five deliveries and a rush order, then the list (admin, rep), then close.
  p6_review: () => probe(`${call(ADMIN, `r := public.get_month_end_unbilled(DATE '2026-09-01', DATE '2026-09-30')`)}
    v := 'list ' || t || ' ' || COALESCE((SELECT string_agg((e->>'delivery_number') || ':' || CASE WHEN (e->>'nothing_billed')::boolean THEN 'none' ELSE 'short' END
        || ':' || (e->>'unbilled_qty')::numeric::int || COALESCE(e->>'unit', '') || ':' || COALESCE(e->>'unbilled_cents', '?'), ',' ORDER BY e->>'delivery_number') FROM jsonb_array_elements(r->'deliveries') e), '-')
      || ' rush=' || COALESCE((SELECT string_agg(e->>'order_number', ',') FROM jsonb_array_elements(r->'rush_orders') e), '-');
    ${call(REP, `r := public.get_month_end_unbilled(DATE '2026-09-01', DATE '2026-09-30')`)} v := v || ' | rep ' || left(t, 40);
    ${call(ADMIN, `PERFORM public.close_accounting_period(DATE '2026-09-30', '${ADMIN}', 'm7-close-sep', ${token('2026-09-01', '2026-09-30')}, true, true)`)}
    v := v || ' | close ' || t;`,
    [delivery('2026-09-10', 10, 0), delivery('2026-09-11', 10, 6), delivery('2026-09-12', 10, 0, { outside: true }),
      delivery('2026-09-13', 10, 10), delivery('2026-10-14', 10, 0),
      raw(`INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw, pricing_status, order_date)
        VALUES ('${uid('b7f99')}', '[M7] rush', '${CS}', 'confirmed', false, 'needs_pricing', DATE '2026-09-20');`)].join('\n')),
  // Sol r1 H2: a direct INSERT of a closed September row with a September draft: refused (the close's draft rule, now
  // also on a direct write). Sol r2 HIGH 1: moving the closed October row onto September: refused whatever September
  // holds (a closed period keeps its dates).
  p6_direct_close: () => probe(`${direct(`INSERT INTO public.accounting_periods (period_start, period_end, status, closed_at)
    VALUES (DATE '2026-09-01', DATE '2026-09-30', 'closed', now())`)} v := t;`, septDraft()),
  p6_widen: () => probe(`${direct(`UPDATE public.accounting_periods SET period_start = DATE '2026-09-01', period_end = DATE '2026-09-30' WHERE id = ${OCT_PERIOD}`)} v := t;`,
    septDraft()),
  // Sol r2 HIGH 2: a closed period's row cannot be deleted; a direct flip back to open stays possible (accepted, H4 class).
  p6_delete: () => raw1(`DELETE FROM public.accounting_periods WHERE id = ${OCT_PERIOD}`),
  p6_open_flip: () => raw1(`UPDATE public.accounting_periods SET status = 'open' WHERE id = ${OCT_PERIOD}`),
  // P7 reopen, edit, close again
  p7_reopen: () => probe(`${call(ADMIN, `PERFORM public.reopen_accounting_period(${OCT_PERIOD}, 'm7: fix the manual credit', '${ADMIN}', 'm7-p7-reopen')`)} v := 'reopen ' || t;
    ${call(ADMIN, `PERFORM public.edit_prepay_credit(${MANUAL_OCT}, 9000, NULL, NULL, NULL, '${ADMIN}', 'm7-p7-edit')`)} v := v || ' | edit ' || t;
    ${call(ADMIN, `PERFORM public.close_accounting_period(DATE '2026-10-31', '${ADMIN}', 'm7-p7-close', ${token('2026-10-01', '2026-10-31')}, true, true)`)} v := v || ' | close ' || t;
    ${call(ADMIN, `PERFORM public.edit_prepay_credit(${MANUAL_OCT}, 8000, NULL, NULL, NULL, '${ADMIN}', 'm7-p7-edit2')`)} v := v || ' | edit again ' || t;`),
  // P8 (Q3 default)
  // P8 field application invoices are locked too (Mason, Q3); the field screen's save still works in the open month.
  p8_field: () => raw1(`UPDATE public.invoices SET total_amount_cents = total_amount_cents + 100 WHERE id = '${INV_FIELD}'`),
  p8_field_save_today: () => probe(`${call(ADMIN, fieldSave(`${TODAY}::text`, 'm7-p8-today'))}
    v := t || ' ' || COALESCE((SELECT status || ':' || total_amount_cents FROM public.invoices WHERE invoice_type = 'field_application' AND customer_id = '${CA}' AND invoice_date = ${TODAY} AND deleted_at IS NULL LIMIT 1), 'none');`),
  p8_field_save_october: () => one(ADMIN, fieldSave("'2026-10-20'", 'm7-p8-oct')),
  // P9 (Sol r3 HIGH 3, Taha 30 Nov "a"): TRUNCATE skips row triggers. accounting_periods had no TRUNCATE guard, so a
  // service_role job could wipe every closed period. prepay_credits was only refused indirectly (service_role: no
  // TRUNCATE on the money_reversals it cascades into; postgres: money_reversals' own guard). Both now refuse TRUNCATE
  // themselves, as invoices, allocation_sets and payments do.
  p9_truncate_periods: () => probe(`${asService('TRUNCATE public.accounting_periods')} v := t;`),
  p9_truncate_prepay: () => probe(`${direct('TRUNCATE public.prepay_credits CASCADE')} v := t;`),
};
const short = (s) => s.replace(/Date 2026-\d\d-\d\d falls in closed accounting period \(2026-10-01 to 2026-10-31\)/, 'CLOSED OCTOBER');
function probeAll(label) {
  console.log(`${label}:`);
  const out = {};
  fx = 0;
  for (const [name, fn] of Object.entries(CASES)) { out[name] = short(fn()); console.log(`  ${name.padEnd(20)} ${out[name]}`); }
  return out;
}

// --- P7b: two sessions. October reopened (committed); A saves a draft dated October and holds; B closes October. ---
/** Polls until the SQL condition is true (pg_stat_activity), so the two sessions are ordered by evidence, not timers. */
async function until(label, cond) {
  for (let i = 0; i < 200; i += 1) {
    if (scalar(`SELECT (${cond})::text;`) === 'true') return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`race: timed out waiting for ${label}`);
}
const waiting = (tag) => `EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%${tag}%' AND query NOT LIKE '%pg_stat_activity%'
  AND wait_event_type = 'Lock' AND wait_event = 'advisory')`;
/**
 * October reopened (committed). A saves a draft dated October and holds its transaction open (pg_sleep); once A is
 * sleeping, B closes October, through the close RPC or (direct) a plain UPDATE of the period row. Reports whether B
 * waited on the month lock, how B ended, and whether a draft landed in a closed October.
 */
async function race(direct = false) {
  const ok = run(`BEGIN; DO $s$ DECLARE r jsonb; BEGIN ${claims(ADMIN)} SET LOCAL ROLE authenticated;
    r := public.reopen_accounting_period(${OCT_PERIOD}, 'm7 race', '${ADMIN}', 'm7-race-reopen-${Date.now()}'); RESET ROLE; END $s$; COMMIT;`);
  assert.equal(ok.status, 0, ok.stderr);
  const tag = `m7race${Date.now()}`;
  const a = runAsync(`BEGIN;
    DO $a$ DECLARE u uuid; BEGIN ${claims(ADMIN)} SET LOCAL ROLE authenticated;
      u := public.save_invoice(jsonb_build_object('customer_id', '${CA}', 'invoice_type', 'misc_charge', 'invoice_date', '2026-10-22', 'header_notes', 'M7-RACE'), '[]'::jsonb, '${tag}-a');
      RESET ROLE; END $a$;
    SELECT 'A_SAVED', pg_sleep(4) /* ${tag}-sleep */;
    COMMIT;`);
  await until('A to hold its draft', `EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE '%${tag}-sleep%' AND query NOT LIKE '%pg_stat_activity%' AND state = 'active')`);
  const call = direct
    ? `SET LOCAL ROLE postgres; UPDATE public.accounting_periods SET status = 'closed', closed_at = now() WHERE id = ${OCT_PERIOD}; RESET ROLE;`
    : `${claims(ADMIN)} SET LOCAL ROLE authenticated;
      r := public.close_accounting_period(DATE '2026-10-31', '${ADMIN}', '${tag}-b', ${token('2026-10-01', '2026-10-31')}, true, true); RESET ROLE;`;
  const b = runAsync(`BEGIN; DO $b$ DECLARE r jsonb; BEGIN /* ${tag}-b */ ${call}
    RAISE NOTICE 'B|closed'; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'B|refused: %', left(SQLERRM, 70); END $b$; COMMIT;`);
  let bWaited = 'no';
  for (let i = 0; i < 30 && bWaited === 'no'; i += 1) {
    if (scalar(`SELECT (${waiting(`${tag}-b`)})::text;`) === 'true') bWaited = 'yes';
    else await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const [aOut, bRes] = await Promise.all([a, b]);
  const bOut = /B\|([^\n]*)/.exec(bRes)?.[1] ?? bRes;
  const landed = scalar(`SELECT count(*) || ' race draft(s) in October, October ' || (SELECT status FROM public.accounting_periods WHERE period_end = DATE '2026-10-31')
    FROM public.invoices WHERE header_notes = 'M7-RACE' AND deleted_at IS NULL;`);
  // Leave the setup as it was: remove the race draft and close October again (triggers off for the cleanup only).
  const clean = run(`BEGIN; ${raw(`DELETE FROM public.invoices WHERE header_notes = 'M7-RACE';
    UPDATE public.accounting_periods SET status = 'closed', closed_at = now() WHERE period_end = DATE '2026-10-31';`)} COMMIT;`);
  assert.equal(clean.status, 0, clean.stderr);
  const result = `A ${/A_SAVED/.test(aOut) ? 'saved' : `refused (${aOut.trim().slice(0, 60)})`} | B waited ${bWaited} | B ${bOut} | ${landed}`;
  console.log(`  race${direct ? ' (direct)' : ''}${' '.repeat(direct ? 8 : 17)}${result}`);
  return result;
}

const installed = () => scalar("SELECT to_regprocedure('public._m7_refuse_closed_month_write()') IS NOT NULL;") === 't';

try {
  if (!reuse) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  // Resumable: each setup write is keyed or ON CONFLICT, so a setup that stopped part way can run again.
  if (scalar("SELECT to_regclass('m7_proof.ids') IS NULL;") === 't'
      || scalar("SELECT count(*) FROM m7_proof.ids WHERE name = 'setup_done';") === '0') setup();
  assert.equal(scalar("SELECT count(*) FROM m7_proof.ids WHERE name = 'setup_done';"), '1', 'a reused container must hold a finished setup (rebuild it)');
  assert.equal(scalar("SELECT to_regprocedure('public._m7_refuse_closed_month_write()') IS NULL;"), 't', 'start without M7');
  DRAFT_NOV = `'${scalar("SELECT id FROM m7_proof.ids WHERE name = 'draft_nov';")}'::uuid`;

  const before = probeAll('Before M7');
  const raceBefore = await race();
  const raceDirectBefore = await race(true);
  // Staging today: the gaps M7 closes (each saved), and what is already refused.
  for (const k of ['p1_new_draft', 'p1_redate', 'p2_total', 'p2_redate', 'p2_void', 'p2_soft_delete', 'p2_insert', 'p2_legacy_payment', 'p2_reversal_entry',
    'p3_amount', 'p3_date', 'p3_deactivate', 'p4_manual_amount', 'p4_direct_amount', 'p4_direct_delete', 'p4_delete',
    'p6_direct_close', 'p6_widen', 'p6_delete', 'p8_field', 'p8_field_save_october']) {
    assert.match(before[k], /^saved/, `${k} must reproduce on staging's schema`);
  }
  assert.match(raceBefore, /A saved \| B waited no \| B closed \| 1 race draft\(s\) in October, October closed/, 'the race must land a draft in closed October on staging');
  assert.match(raceDirectBefore, /B closed \| 1 race draft\(s\) in October, October closed/, 'a direct close lands it too on staging');

  console.log('Apply:');
  const auto = run(candidate);
  assert.match(auto.stderr, /M7_LOCK_PREFLIGHT: apply this file as one transaction/, 'autocommit apply must refuse');
  const stuck = run(`${raw(`INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by)
    VALUES ('M7-STUCK', '${CA}', 'misc_charge', 'draft', DATE '2026-10-23', 0, '${ADMIN}');`)}\n${candidate}`, ['-1']);
  assert.match(stuck.stderr, /M7_LOCK_PREFLIGHT: 1 draft or unposted invoice\(s\) are dated in a closed month/, 'a stuck draft must stop the apply');
  assert.equal(scalar("SELECT count(*) FROM public.invoices WHERE invoice_number = 'M7-STUCK';"), '0', 'the refused apply rolled back');
  // Sol r4 MED: the TRUNCATE guards are only as good as the shared helper, so its body is pinned.
  const drift = run(`CREATE OR REPLACE FUNCTION public._refuse_financial_truncate() RETURNS trigger LANGUAGE plpgsql
    SET search_path = public, pg_temp AS $fn$ BEGIN RETURN NULL; END $fn$;\n${candidate}`, ['-1']);
  assert.match(drift.stderr, /M7_LOCK_PREFLIGHT: _refuse_financial_truncate body drift/, 'a drifted TRUNCATE helper must stop the apply');
  assert.equal(scalar("SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public._refuse_financial_truncate()'::regprocedure;"), '53f9dd80910655c97c2b85fcef6d3075', 'the refused apply rolled back');
  const once = runAs('postgres', candidate, ['-1']);
  assert.equal(once.status, 0, once.stderr);
  assert.match(once.stderr, /M7_LOCK_POSTFLIGHT_OK/);
  assert.match(runAs('postgres', candidate, ['-1']).stderr, /M7_LOCK_PREFLIGHT: already applied/, 're-apply must refuse');

  const after = probeAll('After M7');
  const raceAfter = await race();
  const raceDirectAfter = await race(true);
  const CLOSED = /^refused: CLOSED OCTOBER/;
  for (const k of ['p1_new_draft', 'p1_new_draft_rep', 'p1_redate', 'p2_total', 'p2_redate', 'p2_void', 'p2_soft_delete', 'p2_insert', 'p2_legacy_payment', 'p2_reversal_entry',
    'p3_amount', 'p3_date', 'p3_deactivate', 'p3_pay_october', 'p3_void', 'p4_manual_amount', 'p4_direct_amount', 'p4_direct_delete', 'p4_delete']) {
    assert.match(after[k], CLOSED, `${k} must be refused as a closed-month write`);
  }
  assert.match(after.p4_check_amount, /^refused: (PREPAY_CHECK_AMOUNT_LOCKED|CLOSED OCTOBER)/, 'a check amount stays locked');
  for (const k of Object.keys(CASES).filter((n) => n.startsWith('p5_'))) {
    assert.match(after[k], /^saved.*\| october same$/, `${k}: today-dated work on October rows must save and leave October's figures`);
    assert.equal(after[k], before[k], `${k}: same result as on staging`);
  }
  assert.match(after.p5_pay, /saved paid:0/);
  assert.match(after.p5_overdue, /saved overdue/);
  // Gap 21 warning: the September list names the unbilled delivery (all 10, $400.00) and the short one (4, $160.00),
  // not the one billed outside CRX, the fully billed one or October's; the rush order; a rep is refused; the close goes through.
  assert.match(before.p6_review, /^list refused: .*get_month_end_unbilled.* \| close saved$/, 'staging has no list');
  assert.match(after.p6_review, /^list saved \[M7\] d1:none:10Gal:40000,\[M7\] d2:short:4Gal:16000 rush=\[M7\] rush \| rep refused: .* \| close saved$/);
  assert.match(after.p6_direct_close, /^refused: Cannot close period: 1 unposted invoice\(s\) exist between 2026-09-01/);
  assert.match(after.p6_widen, /^refused: PERIOD_CLOSED_LOCKED: October 2026 is closed and its dates cannot change; reopen it first/);
  assert.match(after.p6_delete, /^refused: PERIOD_CLOSED_LOCKED: October 2026 is closed and cannot be deleted; reopen it first/);
  assert.equal(after.p6_open_flip, 'saved', 'known limit (Taha, 28 Nov): a direct table writer can still reopen without a reason');
  assert.equal(before.p6_open_flip, 'saved');
  assert.equal(before.p9_truncate_periods, 'saved', 'staging: a service_role TRUNCATE wipes every accounting period');
  assert.match(before.p9_truncate_prepay, /^refused: MONEY_REVERSAL_IMMUTABLE/, 'staging: prepay_credits is refused only by the cascade into money_reversals');
  assert.match(after.p9_truncate_periods, /^refused: FINANCIAL_TRUNCATE_REFUSED: TRUNCATE of accounting_periods/);
  assert.match(after.p9_truncate_prepay, /^refused: FINANCIAL_TRUNCATE_REFUSED: TRUNCATE of prepay_credits/);
  assert.match(before.p2_line, /^refused: INVOICE_POSTED_LOCKED/, 'posted lines are already frozen on staging');
  assert.equal(after.p2_line, before.p2_line);
  assert.match(after.p7_reopen, /^reopen saved \| edit saved \| close saved \| edit again refused: CLOSED OCTOBER/);
  assert.match(after.p8_field, CLOSED, 'field application invoices are locked too (Q3)');
  assert.match(after.p8_field_save_october, CLOSED, 'a field invoice dated in a closed month is refused (Q3)');
  assert.match(after.p8_field_save_today, /^saved draft:\d+$/, 'the field screen saves in the open month');
  assert.equal(after.p8_field_save_today, before.p8_field_save_today, 'field billing in the open month is unchanged');
  assert.match(raceAfter, /^A saved \| B waited yes \| B refused: Cannot close period: 1 unposted invoice\(s\) exist/, 'the close waits for the write and sees its draft');
  assert.match(raceDirectAfter, /^A saved \| B waited yes \| B refused: Cannot close period: 1 unposted invoice\(s\) exist/, 'a direct close waits too (Sol r1 H2)');
  assert.match(raceDirectAfter, /1 race draft\(s\) in October, October open/);
  assert.match(raceAfter, /1 race draft\(s\) in October, October open/, 'October stays open: no draft lands in a closed month');

  console.log('Reverse:');
  assert.match(runAs('postgres', reverse).stderr, /M7_LOCK_REVERSE: run this file as one transaction/, 'autocommit reverse must refuse');
  const back = runAs('postgres', reverse, ['-1']);
  assert.equal(back.status, 0, back.stderr);
  assert.match(back.stderr, /M7_LOCK_REVERSE_OK/);
  assert.match(runAs('postgres', reverse, ['-1']).stderr, /M7_LOCK_REVERSE: M7 is not installed/);
  const reversed = probeAll('After the reverse');
  assert.deepEqual(reversed, before, 'the reverse must give every BEFORE result back');
  const again = runAs('postgres', candidate, ['-1']);
  assert.match(again.stderr, /M7_LOCK_POSTFLIGHT_OK/, 'M7 must re-apply after the reverse');

  console.log('M7_CLOSED_MONTH_LOCK_PROOF_PASS');
} finally {
  // A reused container is left as found (without M7), whatever happened.
  if (reuse && installed()) assert.equal(runAs('postgres', reverse, ['-1']).status, 0, 'leave a reused container as found');
  if (!reuse && process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer();
}
