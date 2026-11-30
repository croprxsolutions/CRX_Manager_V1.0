#!/usr/bin/env node
/**
 * Real-schema proof for 20270407110000_cancel_remaining_releases_undelivered_only (A3).
 * Builds the production baseline plus every migration before the candidate (Docker, no network), then runs each case
 * before the candidate, after it, and after the rollback text (scripts/smoke/cancel-remaining-a3-reverse.sql).
 * Every step is a real RPC signed in through PostgREST's role (booking, Partial Order, Start = confirm_delivery,
 * complete_delivery, post_invoice, the return chain, cancel_order / cancel_order_with_notice). Each case is a booking
 * of 10 gal at $10 (cost $3, rep 100%) drawn in full; load 1 delivers 6.
 *   mason      Mason's proof: 2 of the 6 returned and credited, load 2 (3 gal) Started, 1 gal unscheduled.
 *              Before: ORDER_HAS_RECEIVED_RETURN. After: ORDER_LOAD_OUT naming load 2 and its driver, nothing written,
 *              both callers. Then the driver completes load 2 (9 delivered) and Cancel Remaining releases 1 gal only:
 *              prebooked -1, booking draw -1, booking version moves, 9 delivered kept, return and memo unchanged to the
 *              cent, order fulfilled, the pending commission on the delivered profit; the same key replays.
 *   loadout    No return, load 2 Started. Before: load 2 cancelled with the rest (4 released). After: refused, kept.
 *   cancelled  Review #16: the only commission row is cancelled. Before: ORDER_COMMISSION_STATE_UNSAFE. After: closed,
 *              the cancelled row untouched.
 *   replaced   A cancelled row plus its pending replacement. After: the pending row re-split on the delivered profit,
 *              the cancelled row untouched.
 *   guards     Paid row, a real whole-order invoice, a sales rep, pending shares that add to 60%: still refused with
 *              nothing written (the split refusal now in plain words).
 *   received   A received return not yet credited. After: closed, then the credit still issues.
 *   open       An approved (not received) return: allowed in every phase.
 *   full       Full cancel of a confirmed order: unchanged in every phase.
 *
 * Run: node scripts/smoke/prove-cancel-remaining-a3-real-schema.mjs   (needs Docker)
 * Prints CANCEL_REMAINING_A3_PROOF_PASS on success. CRX_PROVER_REUSE=1 with UNDO_PATHS_CONTAINER=<a kept container
 * built without the candidate> skips the build; the function bodies are left as found, the committed fixtures (unique
 * names per run) stay. CRX_A3_RED=1 runs the AFTER checks
 * without applying the candidate (the red run).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const REUSE = process.env.CRX_PROVER_REUSE === '1';
const RED = process.env.CRX_A3_RED === '1';
process.env.UNDO_PATHS_CONTAINER ||= `crx-a3-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, docker, ROOT } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270407110000_cancel_remaining_releases_undelivered_only.sql';
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'cancel-remaining-a3-reverse.sql');
const { admin: ADMIN, rep: REP, driver: DRIVER } = USERS;
const SECOND_ADMIN = '7c7a0000-0000-4000-8000-0000000000a5';
const RUN = Date.now().toString(36);
// Every registered chain whose `covers` names cancel_order, cancel_order_with_notice or the remainder close, plus the
// booking close guard (it waits for the booking's open orders, which Cancel Remaining closes).
const COVERING_CHAINS = [
  'smoke-money-lifecycle-idempotency-required.sql', 'smoke-govern-invoice-order-money-lifecycle.sql',
  'smoke-cancel-order-with-notice.sql', 'smoke-revert-quote-escape-hatch.sql', 'smoke-forbid-restore-cancelled-order.sql',
  'smoke-draw-ledger-reversal.sql', 'smoke-return-credit-chain.sql', 'smoke-allocated-line-cents.sql',
  'smoke-cancel-return-chain.sql', 'smoke-booking-close-guard.sql',
];
const RUNNABLE_CHAINS = ['smoke-money-lifecycle-idempotency-required.sql', 'smoke-cancel-order-with-notice.sql',
  'smoke-forbid-restore-cancelled-order.sql', 'smoke-booking-close-guard.sql'];
// The money-lifecycle chain rebuilds legacy history only as a superuser, which the image's postgres role is not.
const SUPERUSER_CHAINS = new Set(['smoke-govern-invoice-order-money-lifecycle.sql']);
function chain(name) {
  const file = `/tmp/a3-chain-${RUN}.sql`;
  docker(['cp', path.join(ROOT, 'scripts', 'smoke', name), `${NAME}:${file}`]);
  const r = docker(['exec', '-i', NAME, 'psql', '-U', SUPERUSER_CHAINS.has(name) ? 'supabase_admin' : 'postgres', '-d', 'postgres', '-X', '-q',
    '-v', 'ON_ERROR_STOP=1'], { input: `BEGIN;\n\\i ${file}\nROLLBACK;\n`, allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  // A chain passes by printing SMOKE_PASS_ROLLBACK or by raising it to roll back; any other error is a failure.
  const errors = [...out.matchAll(/ERROR:\s+([^\n]*)/g)].map((m) => m[1]);
  const pass = /SMOKE_PASS_ROLLBACK/.test(out) && errors.every((e) => e.startsWith('SMOKE_PASS_ROLLBACK'))
    && (r.status === 0 || errors.length > 0);
  return pass ? 'pass' : (/SMOKE_FAIL[^\n]*/.exec(out)?.[0] ?? /ERROR:[^\n]*/.exec(out)?.[0] ?? out.trim().slice(-300));
}
const runCovering = (phase) => Object.fromEntries(COVERING_CHAINS.map((n) => {
  const r = chain(n);
  console.log(`[a3] ${phase} chain ${n}: ${r}`);
  return [n, r];
}));
const installed = () => scalar(`SELECT md5(replace(prosrc, chr(13), '')) = 'ee679591bf2babd1b5da62c09f95f100' FROM pg_proc
  WHERE oid = 'public._close_undelivered_order_remainder_20260718(uuid,uuid)'::regprocedure;`);

function applyFile(file) {
  docker(['cp', file, `${NAME}:/tmp/a3-apply-${RUN}.sql`]);
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-1', '-f', `/tmp/a3-apply-${RUN}.sql`], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
// Signed in through PostgREST's role, as the screens call these RPCs; committed unless it fails. `setup` runs first as
// postgres (signed in) in the same transaction (a fixture change a refusal rolls back with it).
const as = (uid, sql, setup = '') => psql(`BEGIN; ${claims(uid)} ${setup} SET LOCAL ROLE authenticated; ${sql} COMMIT;`, { allowFailure: true });
function ok(r, what) { assert.equal(r.status, 0, `${what}:\n${r.stdout}\n${r.stderr}`); return r.stdout; }
// The call's own result is the last JSON line (the sign-in's set_config prints the claims first).
const json = (out) => JSON.parse(out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1) ?? 'null');
const err = (r) => (/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '').trim();

let product;
let customer;
function seedFixtures() {
  product = randomUUID();
  customer = randomUUID();
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${product}', '[A3 ${RUN}] Herbicide', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${product}', 'Main Warehouse', 1000, 0, 'Gal');
    INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', '[A3 ${RUN}] Farm');
    COMMIT;`);
  // smoke-return-credit-chain proves actor binding with a second active admin.
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${SECOND_ADMIN}', 'a3-admin2@example.invalid',
    '{"full_name":"[A3] Second Admin","role":"admin"}'::jsonb) ON CONFLICT (id) DO NOTHING;`);
}

/** A sent booking of 10 gal at $10, rep 100%, drawn in full by the rep; returns { q, order, line }. */
function drawnBooking(tag) {
  const q = randomUUID();
  const s = randomUUID();
  ok(psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status, is_planned, commission_split, expires_at)
      VALUES ('${q}', 'QA3-${tag}', '${customer}', '${REP}', '${REP}', 'draft', true,
        jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient', '[UNDO] Rep', 'recipient_user_id', '${REP}', 'percentage', 100))),
        CURRENT_DATE + 60);
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order) VALUES ('${s}', '${q}', 'Field A', 0);
    INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, current_cost, total_units_needed, unit_size)
      VALUES ('${q}', '${s}', '${product}', 0, 10.00, 3.00, 10, 'gal');
    COMMIT;`, { allowFailure: true }), 'seed booking');
  ok(as(REP, `SELECT public.create_quote_version('${q}', '${REP}', 'presented', 'a3-send-${tag}',
    (SELECT row_version FROM public.quotes WHERE id = '${q}'));`), 'send booking');
  ok(as(REP, `SELECT public.draw_down_quote('${q}', '[{"product_id": "${product}", "quantity": 10}]'::jsonb, '${REP}',
    'a3-draw-${tag}', NULL, (SELECT row_version FROM public.quotes WHERE id = '${q}'));`), 'draw 10');
  const order = scalar(`SELECT id FROM public.orders WHERE quote_id = '${q}' AND deleted_at IS NULL;`);
  const line = scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}';`);
  return { q, order, line };
}
/** A load of `qty` for the driver, Started (confirm_delivery, as Dispatch does) unless `start` is false; returns its id. */
function startLoad(b, qty, tag, { start = true } = {}) {
  const d = randomUUID();
  ok(psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by, assigned_driver)
      VALUES ('${d}', 'A3-${tag}', '${b.order}', '${customer}', CURRENT_DATE, 'scheduled', '${ADMIN}', '${DRIVER}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
      VALUES ('${d}', '${b.line}', '${product}', ${qty}, 0, 'Gal');
    COMMIT;`, { allowFailure: true }), 'seed load');
  if (start) ok(as(ADMIN, `SELECT public.confirm_delivery('${d}', '${ADMIN}', 'a3-start-${tag}');`), 'start load');
  return d;
}
/** The driver's load is completed (no proof) and its auto-drafted invoice posted. */
function completeLoad(d, tag, { post = true } = {}) {
  ok(as(ADMIN, `SELECT public.complete_delivery(p_delivery_id => '${d}', p_signed_by => 'No proof — recorded by office',
    p_performed_by => '${ADMIN}', p_quantities => NULL, p_idempotency_key => 'a3-done-${tag}', p_evidence => 'no_proof',
    p_evidence_ref => '[A3] fixture');`), 'complete load');
  if (!post) return;
  const inv = scalar(`SELECT id FROM public.invoices WHERE delivery_id = '${d}' AND deleted_at IS NULL AND status = 'draft';`);
  assert.ok(inv, 'completion drafts the delivery invoice');
  ok(as(ADMIN, `SELECT public.post_invoice('${inv}', '${scalar(`SELECT public._invoice_post_version('${inv}');`)}', 'a3-post-${tag}');`), 'post invoice');
}
/** `qty` of the delivered units come back, as far as `upto` (approved, received or credited). */
function returnUnits(b, qty, tag, upto) {
  const r = json(ok(as(ADMIN, `SELECT public.create_return(
      jsonb_build_object('customer_id', '${customer}', 'order_id', '${b.order}', 'reason', 'overstock'),
      jsonb_build_array(jsonb_build_object('order_item_id', '${b.line}', 'quantity', ${qty}, 'condition', 'unopened', 'restock', true, 'sort_order', 0)),
      'a3-ret-${tag}');`), 'create return')).return_id;
  ok(as(ADMIN, `SELECT public.approve_return('${r}', '${ADMIN}', 'a3-ret-approve-${tag}');`), 'approve return');
  if (upto === 'approved') return r;
  ok(as(ADMIN, `SELECT public.receive_return('${r}', '${ADMIN}', 'a3-ret-receive-${tag}');`), 'receive return');
  if (upto === 'credited') ok(as(ADMIN, `SELECT public.issue_return_credit('${r}', '${ADMIN}', 'a3-ret-credit-${tag}');`), 'credit return');
  return r;
}
const CALLERS = {
  cancel_order: (o, key) => `SELECT public.cancel_order('${o}', NULL, '${key}');`,
  notice: (o, key) => `SELECT public.cancel_order_with_notice('${o}', NULL, '${key}');`,
};
function cancel(b, key, { caller = 'cancel_order', uid = ADMIN, setup = '' } = {}) {
  const r = as(uid, CALLERS[caller](b.order, key), setup);
  return r.status === 0 ? { ok: true, result: json(r.stdout) } : { ok: false, error: err(r) };
}

/** A real (non-memo) whole-order invoice on the order, written past its creation guards. */
const WHOLE_ORDER_INVOICE = (b) => `SET LOCAL session_replication_role = replica;
  INSERT INTO public.invoices (customer_id, order_id, invoice_type, status, created_by) VALUES ('${customer}', '${b.order}', 'chemical_sale', 'draft', '${ADMIN}');
  SET LOCAL session_replication_role = origin;`;

/** Everything Cancel Remaining could write for the booking's order, as one comparable value. */
const state = (b) => JSON.parse(scalar(`SELECT jsonb_build_object(
  'status', (SELECT status FROM public.orders WHERE id = '${b.order}'),
  'lines', (SELECT jsonb_agg(jsonb_build_array(trim_scale(total_units_needed), trim_scale(quantity_delivered), trim_scale(quantity_remaining), total_price, profit) ORDER BY id) FROM public.order_items WHERE order_id = '${b.order}'),
  'loads', (SELECT jsonb_agg(jsonb_build_array(delivery_number, status) ORDER BY delivery_number) FROM public.deliveries WHERE order_id = '${b.order}' AND deleted_at IS NULL),
  'prebooked', (SELECT trim_scale(quantity_prebooked) FROM public.inventory WHERE product_id = '${product}' AND location = 'Main Warehouse'),
  'available', (SELECT trim_scale(quantity_available) FROM public.inventory WHERE product_id = '${product}' AND location = 'Main Warehouse'),
  'drawn', (SELECT trim_scale(quantity_drawn) FROM public.quote_product_draws WHERE quote_id = '${b.q}'),
  'version', (SELECT row_version FROM public.quotes WHERE id = '${b.q}'),
  'commissions', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM public.commissions c WHERE c.order_id = '${b.order}' AND c.deleted_at IS NULL),
  'invoices', (SELECT jsonb_agg(jsonb_build_array(invoice_type, status, total_amount_cents) ORDER BY invoice_number) FROM public.invoices WHERE order_id = '${b.order}' AND deleted_at IS NULL),
  'returns', (SELECT jsonb_agg(jsonb_build_array(status, total_credit_cents) ORDER BY id) FROM public.returns WHERE order_id = '${b.order}' AND deleted_at IS NULL),
  'moves', (SELECT count(*) FROM public.inventory_transactions WHERE order_id = '${b.order}'),
  'feed', (SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${b.order}'),
  'notices', (SELECT count(*) FROM public.notifications WHERE related_entity_id = '${b.order}'),
  'total_profit', (SELECT total_profit FROM public.orders WHERE id = '${b.order}'))::text;`));
const pending = (s) => (s.commissions ?? []).filter((c) => c.status === 'pending');
const cancelledRows = (s) => (s.commissions ?? []).filter((c) => c.status === 'cancelled');

/** One phase: build every case's fixture fresh, run Cancel Remaining, report what happened. */
function runAll(phase) {
  const t = (k) => `${phase}-${k}-${RUN}`;
  const out = {};

  // mason: 6 delivered and posted, 2 returned and credited, load 2 (3) Started, 1 unscheduled.
  {
    const b = drawnBooking(t('mason'));
    completeLoad(startLoad(b, 6, `${t('mason')}-1`), `${t('mason')}-1`);
    returnUnits(b, 2, t('mason'), 'credited');
    const load2 = startLoad(b, 3, `${t('mason')}-2`);
    const s0 = state(b);
    const viaNotice = cancel(b, `a3-${t('mason')}-out-n`, { caller: 'notice' });
    const viaCancel = cancel(b, `a3-${t('mason')}-out-c`);
    const s1 = state(b);
    completeLoad(load2, `${t('mason')}-2`, { post: false });  // the driver comes back: 9 delivered
    const s2 = state(b);
    const close = cancel(b, `a3-${t('mason')}-close`, { caller: 'notice' });
    const s3 = state(b);
    const replay = close.ok ? cancel(b, `a3-${t('mason')}-close`, { caller: 'notice' }) : null;
    out.mason = { s0, viaNotice, viaCancel, unchanged: JSON.stringify(s0) === JSON.stringify(s1), s2, close, s3, replay,
      replayUnchanged: replay ? JSON.stringify(s3) === JSON.stringify(state(b)) : null };
  }
  // loadout: no return, load 2 (3) Started.
  {
    const b = drawnBooking(t('loadout'));
    completeLoad(startLoad(b, 6, `${t('loadout')}-1`), `${t('loadout')}-1`);
    startLoad(b, 3, `${t('loadout')}-2`);
    const s0 = state(b);
    const r = cancel(b, `a3-${t('loadout')}`);
    const withInvoice = cancel(b, `a3-${t('loadout')}-inv`, { setup: WHOLE_ORDER_INVOICE(b) });
    out.loadout = { s0, r, withInvoice, s1: state(b) };
  }
  // cancelled: the only commission row is cancelled (as a void and re-bill or Fix Delivery leave it).
  {
    const b = drawnBooking(t('cancelled'));
    completeLoad(startLoad(b, 6, `${t('cancelled')}-1`), `${t('cancelled')}-1`);
    ok(psql(`UPDATE public.commissions SET status = 'cancelled', cancelled_at = now() WHERE order_id = '${b.order}' AND deleted_at IS NULL;`, { allowFailure: true }), 'cancel commission row');
    const s0 = state(b);
    const r = cancel(b, `a3-${t('cancelled')}`);
    out.cancelled = { s0, r, s1: state(b) };
  }
  // replaced: a cancelled row and its pending replacement (100%); load 2 (2 gal) scheduled for the driver, not Started.
  {
    const b = drawnBooking(t('replaced'));
    completeLoad(startLoad(b, 6, `${t('replaced')}-1`), `${t('replaced')}-1`);
    startLoad(b, 2, `${t('replaced')}-2`, { start: false });
    ok(psql(`BEGIN;
      INSERT INTO public.commissions (order_id, customer_id, recipient, recipient_user_id, split_percentage, commission_amount, order_profit, status, order_date, order_number)
        SELECT order_id, customer_id, recipient, recipient_user_id, split_percentage, commission_amount, order_profit, 'pending', order_date, order_number
          FROM public.commissions WHERE order_id = '${b.order}' AND deleted_at IS NULL;
      UPDATE public.commissions SET status = 'cancelled', cancelled_at = now()
       WHERE id = (SELECT id FROM public.commissions WHERE order_id = '${b.order}' AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1);
      COMMIT;`, { allowFailure: true }), 'replace commission row');
    const s0 = state(b);
    const r = cancel(b, `a3-${t('replaced')}`);
    out.replaced = { s0, r, s1: state(b) };
  }
  // guards: each refusal on the same partly delivered order, its fixture change rolled back with the refusal.
  {
    const b = drawnBooking(t('guards'));
    completeLoad(startLoad(b, 6, `${t('guards')}-1`), `${t('guards')}-1`);
    const s0 = state(b);
    const commission = `(SELECT id FROM public.commissions WHERE order_id = '${b.order}' AND deleted_at IS NULL LIMIT 1)`;
    out.guards = {
      s0,
      paid: cancel(b, `a3-${t('guards')}-paid`, { setup: `UPDATE public.commissions SET status = 'paid' WHERE id = ${commission};` }),
      invoice: cancel(b, `a3-${t('guards')}-inv`, { setup: WHOLE_ORDER_INVOICE(b) }),
      // A cancelled row still on a live payout batch (fixture written past the M16 payout switch).
      batchedCancelled: cancel(b, `a3-${t('guards')}-batch`, { setup: `UPDATE public.commissions SET status = 'cancelled', cancelled_at = now() WHERE id = ${commission};
        SET LOCAL session_replication_role = replica;
        WITH p AS (INSERT INTO public.commission_payments (payment_number, recipient_id, status, created_by)
          VALUES ('CP-A3-${t('guards')}', '${REP}', 'posted', '${ADMIN}') RETURNING id)
        INSERT INTO public.commission_payment_items (commission_payment_id, commission_id, amount) SELECT p.id, ${commission}, 1 FROM p;
        SET LOCAL session_replication_role = origin;` }),
      deleted: cancel(b, `a3-${t('guards')}-del`, { setup: `SET LOCAL session_replication_role = replica;
        UPDATE public.orders SET deleted_at = now() WHERE id = '${b.order}';
        SET LOCAL session_replication_role = origin;` }),
      rep: cancel(b, `a3-${t('guards')}-rep`, { uid: REP }),
      split: cancel(b, `a3-${t('guards')}-split`, { setup: `UPDATE public.commissions SET split_percentage = 60 WHERE id = ${commission};` }),
    };
    out.guards.s1 = state(b);
  }
  // received: a return received, not yet credited; after the close, the credit still issues.
  {
    const b = drawnBooking(t('received'));
    completeLoad(startLoad(b, 6, `${t('received')}-1`), `${t('received')}-1`);
    const ret = returnUnits(b, 2, t('received'), 'received');
    const s0 = state(b);
    const r = cancel(b, `a3-${t('received')}`);
    const credit = r.ok ? as(ADMIN, `SELECT public.issue_return_credit('${ret}', '${ADMIN}', 'a3-ret-credit-after-${t('received')}');`) : null;
    out.received = { s0, r, s1: state(b), credit: credit ? (credit.status === 0 ? 'issued' : err(credit)) : null };
  }
  // open: an approved return, not received.
  {
    const b = drawnBooking(t('open'));
    completeLoad(startLoad(b, 6, `${t('open')}-1`), `${t('open')}-1`);
    returnUnits(b, 2, t('open'), 'approved');
    const s0 = state(b);
    out.open = { s0, r: cancel(b, `a3-${t('open')}`), s1: state(b) };
  }
  // full: nothing delivered, whole cancel.
  {
    const b = drawnBooking(t('full'));
    out.full = { r: cancel(b, `a3-${t('full')}`), s1: state(b) };
  }
  return out;
}

function show(label, r) {
  const brief = (c) => (c?.ok ? `ok ${c.result?.mode} released ${c.result?.released_quantity ?? '-'} loads cancelled ${c.result?.deliveries_cancelled ?? '-'}` : `refused ${c?.error}`);
  console.log(`[a3] ${label} mason: started load -> notice ${brief(r.mason.viaNotice)} | cancel_order ${brief(r.mason.viaCancel)}; after load 2 completes -> ${brief(r.mason.close)}`);
  for (const k of ['loadout', 'cancelled', 'replaced', 'received', 'open', 'full']) console.log(`[a3] ${label} ${k}: ${brief(r[k].r)}`);
  console.log(`[a3] ${label} guards: paid ${brief(r.guards.paid)} | invoice ${brief(r.guards.invoice)} | rep ${brief(r.guards.rep)} | split ${brief(r.guards.split)}`);
  console.log(`[a3] ${label} guards: batched cancelled row ${brief(r.guards.batchedCancelled)} | deleted order ${brief(r.guards.deleted)} | load out + whole-order invoice ${brief(r.loadout.withInvoice)}`);
}

/** Pre-A3 behaviour (BEFORE and ROLLBACK). */
function assertBroken(r, when) {
  assert.match(r.mason.viaNotice.error ?? '', /^ORDER_HAS_RECEIVED_RETURN/, `${when}: mason refused for the return`);
  assert.match(r.mason.close.error ?? '', /^ORDER_HAS_RECEIVED_RETURN/, `${when}: mason still refused after load 2`);
  assert.equal(r.loadout.r.ok, true, `${when}: loadout closed`);
  assert.deepEqual([r.loadout.r.result.deliveries_cancelled, Number(r.loadout.r.result.released_quantity)], [1, 4],
    `${when}: the Started load is cancelled with the rest`);
  assert.deepEqual(r.loadout.s1.loads.map((l) => l[1]), ['completed', 'cancelled'], `${when}: load 2 cancelled`);
  assert.match(r.cancelled.r.error ?? '', /^ORDER_COMMISSION_STATE_UNSAFE/, `${when}: cancelled row refuses`);
  assert.match(r.replaced.r.error ?? '', /^ORDER_COMMISSION_STATE_UNSAFE/, `${when}: replaced row refuses`);
  assert.match(r.received.r.error ?? '', /^ORDER_HAS_RECEIVED_RETURN/, `${when}: received return refuses`);
  assert.match(r.guards.split.error ?? '', /^COMMISSION_SPLIT_INVALID: percentages must be nonnegative/, `${when}: old split text`);
  assert.match(r.guards.batchedCancelled.error ?? '', /^ORDER_COMMISSION_STATE_UNSAFE/, `${when}: any non-pending row refused`);
  assertSame(r, when);
}
/** What every phase shares. */
function assertSame(r, when) {
  assert.match(r.guards.paid.error ?? '', /^ORDER_COMMISSIONS_PAID_VOID_BATCH_FIRST/, `${when}: paid refuses`);
  assert.match(r.guards.invoice.error ?? '', /^ORDER_LEVEL_INVOICE_ACTIVE/, `${when}: a real whole-order invoice refuses`);
  assert.match(r.guards.rep.error ?? '', /^INSUFFICIENT_ROLE/, `${when}: a sales rep is refused`);
  assert.deepEqual(r.guards.s1, r.guards.s0, `${when}: the guards wrote nothing`);
  assert.equal(r.open.r.ok, true, `${when}: an open return does not block`);
  assert.equal(r.open.s1.status, 'fulfilled');
  assert.deepEqual([r.full.r.ok, r.full.r.result?.mode, r.full.s1.status, Number(r.full.s1.drawn)], [true, 'full_cancel', 'cancelled', 0],
    `${when}: full cancel unchanged`);
}
function assertFixed(r) {
  const m = r.mason;
  // The load is out: both callers refuse, naming it and its driver; nothing written.
  for (const c of [m.viaNotice, m.viaCancel]) {
    assert.equal(c.ok, false);
    assert.match(c.error, new RegExp(`^ORDER_LOAD_OUT: delivery A3-after-mason-${RUN}-2 with \\[UNDO\\] Driver is out\\. Complete it or cancel it, then Cancel Remaining`));
  }
  assert.equal(m.unchanged, true, 'ORDER_LOAD_OUT wrote nothing');
  assert.deepEqual(m.s0.loads.map((l) => l[1]), ['completed', 'in_progress'], 'load 2 still Started');
  // After the driver completes load 2: only the 1 undelivered gal is released.
  assert.equal(m.close.ok, true, `close after load 2: ${m.close.error}`);
  assert.deepEqual([m.close.result.mode, Number(m.close.result.released_quantity), m.close.result.deliveries_cancelled], ['remainder_closed', 1, 0]);
  assert.equal(Number(m.s3.prebooked), Number(m.s2.prebooked) - 1, 'prebooked -1');
  assert.deepEqual([Number(m.s2.drawn), Number(m.s3.drawn)], [10, 9], 'booking draw -1');
  assert.notEqual(m.s3.version, m.s2.version, 'the booking version moves (20270319120000 trigger)');
  assert.deepEqual(m.s3.lines.map((l) => [Number(l[0]), Number(l[1]), Number(l[2])]), [[9, 9, 0]], '9 delivered kept, nothing remaining');
  assert.deepEqual([m.s3.returns, m.s3.invoices], [m.s2.returns, m.s2.invoices], 'return, memo and invoices unchanged to the cent');
  assert.ok(m.s3.invoices.some((i) => i[0] === 'credit_memo'), 'the credited return left a credit memo');
  assert.equal(m.s3.status, 'fulfilled');
  assert.equal(m.s3.available, m.s2.available, 'on-hand stock unchanged');
  const [p] = pending(m.s3);
  assert.equal(pending(m.s3).length, 1);
  assert.deepEqual([Number(p.order_profit), Number(p.commission_amount)], [Number(m.s3.total_profit), Number(m.s3.total_profit)],
    'the pending commission is on the delivered profit');
  assert.equal(Number(m.s3.total_profit), 63, '9 gal x ($10 - $3)');
  assert.deepEqual(m.replay?.result, m.close.result, 'the same key returns the original response');
  assert.equal(m.replayUnchanged, true);
  // No return, load out: refused, load kept.
  assert.match(r.loadout.r.error ?? '', /^ORDER_LOAD_OUT: delivery A3-after-loadout-/);
  assert.deepEqual(r.loadout.s1, r.loadout.s0, 'nothing written, load 2 still Started');
  // Review #16: cancelled row untouched, nothing re-split.
  assert.equal(r.cancelled.r.ok, true, `cancelled: ${r.cancelled.r.error}`);
  assert.deepEqual([Number(r.cancelled.r.result.released_quantity), r.cancelled.r.result.commissions_recomputed, r.cancelled.s1.status], [4, 0, 'fulfilled']);
  assert.deepEqual(cancelledRows(r.cancelled.s1), cancelledRows(r.cancelled.s0), 'the cancelled row is untouched');
  assert.equal(Number(r.cancelled.s0.prebooked) - Number(r.cancelled.s1.prebooked), 4);
  // A cancelled row and its pending replacement.
  assert.equal(r.replaced.r.ok, true, `replaced: ${r.replaced.r.error}`);
  assert.deepEqual(cancelledRows(r.replaced.s1), cancelledRows(r.replaced.s0), 'the cancelled row is untouched');
  assert.deepEqual(pending(r.replaced.s1).map((c) => [Number(c.order_profit), Number(c.commission_amount)]), [[42, 42]],
    'the pending row on 6 gal x ($10 - $3)');
  assert.deepEqual([r.replaced.r.result.deliveries_cancelled, r.replaced.r.result.cancelled_deliveries], [1, [`A3-after-replaced-${RUN}-2`]],
    'a scheduled (not Started) load is still cancelled, and the result names it');
  assert.deepEqual(r.replaced.s1.loads.map((l) => l[1]), ['completed', 'cancelled']);
  // Plain words for a split that doesn't add up.
  assert.match(r.guards.split.error ?? '', /^COMMISSION_SPLIT_INVALID: the open commission shares on order \S+ add up to 60%, not 100%\. Fix the commission split, then Cancel Remaining$/);
  // Sol r1: a cancelled row on a live payout batch still refuses; a deleted order is not closed.
  assert.match(r.guards.batchedCancelled.error ?? '', /^ORDER_HAS_BATCHED_COMMISSIONS/);
  assert.match(r.guards.deleted.error ?? '', /^ORDER_NOT_FOUND/);
  assert.match(r.loadout.withInvoice.error ?? '', /^ORDER_LEVEL_INVOICE_ACTIVE/, 'the invoice refusal still comes first (Sol r2: the load check runs after every load is locked)');
  // A received return not yet credited: closed, then the credit still issues.
  assert.equal(r.received.r.ok, true, `received: ${r.received.r.error}`);
  assert.equal(r.received.credit, 'issued');
  assertSame(r, 'AFTER');
}

let appliedHere = false;
try {
  if (!REUSE) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  assert.equal(installed(), 'f', 'the database must start without the candidate');
  seedFixtures();

  if (RED) {
    const red = runAll('after');
    show('RED (candidate not applied)', red);
    assertFixed(red);
    throw new Error('RED run passed without the candidate');
  }

  const before = runAll('before');
  show('BEFORE', before);
  assertBroken(before, 'BEFORE');
  const chainsBefore = runCovering('BEFORE');

  const applied = applyFile(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
  assert.equal(applied.status, 0, applied.output);
  appliedHere = true;
  assert.match(applied.output, /CANCEL_REMAINING_A3_POSTFLIGHT_OK/);
  const again = applyFile(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
  assert.notEqual(again.status, 0);
  assert.match(again.output, /CANCEL_REMAINING_A3_PREFLIGHT/);
  console.log('[a3] candidate applied; a second apply is refused by its preflight');

  const after = runAll('after');
  show('AFTER', after);
  assertFixed(after);
  const chainsAfter = runCovering('AFTER');
  // These run in this container today; the others stop in their own setup on staging as it is (reported, not blamed).
  for (const n of RUNNABLE_CHAINS) assert.equal(chainsBefore[n], 'pass', `BEFORE: ${n} should run in this container`);
  for (const [n, r] of Object.entries(chainsAfter)) {
    // A chain that already fails without the candidate is reported, not blamed on it.
    if (chainsBefore[n] === 'pass') assert.equal(r, 'pass', `AFTER: ${n} passed before the candidate and fails after it`);
  }

  const reversed = applyFile(REVERSE);
  assert.equal(reversed.status, 0, reversed.output);
  assert.match(reversed.output, /CANCEL_REMAINING_A3_REVERSE_OK/);
  appliedHere = false;
  assert.equal(installed(), 'f');
  assert.match(applyFile(REVERSE).output, /CANCEL_REMAINING_A3_REVERSE_DRIFT/, 'the reverse refuses when A3 is not installed');
  const rolled = runAll('rollback');
  show('ROLLBACK', rolled);
  assertBroken(rolled, 'ROLLBACK');
  console.log('[a3] ROLLBACK: both bodies restored; the pre-A3 behaviour reproduces');
  console.log('CANCEL_REMAINING_A3_PROOF_PASS');
} finally {
  if (REUSE && appliedHere) {
    const undo = applyFile(REVERSE);
    if (undo.status !== 0) console.error(`[a3] cleanup could not reverse the candidate:\n${undo.output}`);
  }
  if (!REUSE) removeContainer();
}
