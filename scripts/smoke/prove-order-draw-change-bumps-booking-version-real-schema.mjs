#!/usr/bin/env node
/**
 * Real-schema proof for 20270319120000_order_draw_change_bumps_booking_version (audit 2026-11-30 on #2645).
 * Builds the production baseline plus every migration before the candidate (Docker, no network), then runs each case
 * before the candidate, after it, and after the rollback text (scripts/smoke/order-draw-change-bumps-booking-version-reverse.sql).
 * Every step is a real RPC signed in through PostgREST's role. A sent booking of 50 at $10.00 (today's price $12.00);
 * a rep draws 30; a second rep opens Partial Order (20 left) and asks for 50 with the extra at today's price
 * (20 + 30 extra); before they send it an admin hands units back to the booking:
 *   cancel     cancel_order on the undelivered 30. Before: 50 booked, no extra. After: QUOTE_STALE_WRITE, nothing ordered.
 *   remainder  10 of the 30 delivered, then cancel_order (Cancel Remaining) frees 20. Before: 40 booked + 10 extra.
 *              After: refused.
 *   void       all 30 delivered, then void_order. Before: 50 booked. After: refused.
 *   control    another rep draws 5 instead: refused in every phase (draw_down_quote already moved the version).
 *   reload     after the cancel refusal the reloaded screen's same 50 orders 50 booked, so the refusal only asks for
 *              a reload.
 *
 * Run: node scripts/smoke/prove-order-draw-change-bumps-booking-version-real-schema.mjs   (needs Docker)
 * Prints ORDER_DRAW_BOOKING_VERSION_PROOF_PASS on success. CRX_PROVER_REUSE=1 with UNDO_PATHS_CONTAINER=<a kept
 * container built without the candidate> skips the build (the container is left as found).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const REUSE = process.env.CRX_PROVER_REUSE === '1';
process.env.UNDO_PATHS_CONTAINER ||= `crx-odv-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, docker, ROOT } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270319120000_order_draw_change_bumps_booking_version.sql';
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'order-draw-change-bumps-booking-version-reverse.sql');
const { admin: ADMIN, rep: REP } = USERS;
const STALE = /QUOTE_STALE_WRITE: this booking changed since you opened it/;
const RUN = Date.now().toString(36);  // unique names when a kept container is reused
const installed = () => scalar("SELECT to_regprocedure('public._quote_draws_bump_booking_version()') IS NOT NULL;");

function applyFile(file) {
  docker(['cp', file, `${NAME}:/tmp/odv-apply-${RUN}.sql`]);
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-1', '-f', `/tmp/odv-apply-${RUN}.sql`], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
// Signed in through PostgREST's role, as the screens call these RPCs; committed.
const as = (uid, sql) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`, { allowFailure: true });
function ok(r, what) { assert.equal(r.status, 0, `${what}:\n${r.stdout}\n${r.stderr}`); return r.stdout; }

let product;
let customer;
function seedFixtures() {
  product = randomUUID();
  customer = randomUUID();
  // Pricing writes go through a governed change set; this disposable container seeds one product directly.
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${product}', '[ODV ${RUN}] Herbicide', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${product}', 'Main Warehouse', 1000, 0, 'Gal');
    INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', '[ODV ${RUN}] Farm');
    COMMIT;`);
}

/** A sent booking the rep made: 50 gal at $10.00. */
function booking(tag) {
  const ids = { q: randomUUID(), s: randomUUID() };
  ok(psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status, is_planned, commission_split, expires_at)
      VALUES ('${ids.q}', 'QODV-${tag}', '${customer}', '${REP}', '${REP}', 'draft', true, '{"splits": []}'::jsonb, CURRENT_DATE + 60);
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order) VALUES ('${ids.s}', '${ids.q}', 'Field A', 0);
    INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, current_cost, total_units_needed, unit_size)
      VALUES ('${ids.q}', '${ids.s}', '${product}', 0, 10.00, 3.00, 50, 'gal');
    COMMIT;`, { allowFailure: true }), 'seed booking');
  ok(as(REP, `SELECT public.create_quote_version('${ids.q}', '${REP}', 'presented', 'odv-send-${tag}',
    (SELECT row_version FROM public.quotes WHERE id = '${ids.q}'));`), 'send booking');
  assert.equal(scalar(`SELECT status FROM public.quotes WHERE id = '${ids.q}';`), 'sent');
  return ids;
}
const version = (q) => scalar(`SELECT row_version FROM public.quotes WHERE id = '${q}';`);
const draw = (ids, qty, v, key, extra = false) => as(REP, `SELECT public.draw_down_quote('${ids.q}',
  '[{"product_id": "${product}", "quantity": ${qty}${extra ? ', "extra_price": "today"' : ''}}]'::jsonb, '${REP}', '${key}', NULL, ${v});`);
/** The rep draws 30 (as the first Partial Order); returns its order id. */
function drawThirty(ids, tag) {
  ok(draw(ids, 30, version(ids.q), `odv-${tag}-d30`), 'draw 30');
  return scalar(`SELECT id FROM public.orders WHERE quote_id = '${ids.q}' AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1;`);
}
/** The office delivers `qty` of the draw order (confirm, then complete with no proof). */
function deliver(order, qty, tag) {
  const d = randomUUID();
  ok(psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by)
      VALUES ('${d}', 'ODV-${tag}', '${order}', '${customer}', CURRENT_DATE, 'scheduled', '${ADMIN}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
      SELECT '${d}', oi.id, oi.product_id, ${qty}, 0, oi.unit_size FROM public.order_items oi WHERE oi.order_id = '${order}';
    COMMIT;`, { allowFailure: true }), 'seed delivery');
  ok(as(ADMIN, `SELECT public.confirm_delivery('${d}', '${ADMIN}', 'odv-conf-${tag}');`), 'confirm delivery');
  ok(as(ADMIN, `SELECT public.complete_delivery(p_delivery_id => '${d}', p_signed_by => 'No proof — recorded by office',
    p_performed_by => '${ADMIN}', p_quantities => NULL, p_idempotency_key => 'odv-done-${tag}', p_evidence => 'no_proof',
    p_evidence_ref => '[ODV] fixture');`), 'complete delivery');
}
/** What the stale Partial Order became: booked units and extra units, or the refusal. */
const orderCount = (ids) => Number(scalar(`SELECT count(*) FROM public.orders WHERE quote_id = '${ids.q}';`));
/** `baseline`: the booking's order count before the send, so `orders` is what the send itself created. */
function outcome(ids, r, baseline) {
  const out = `${r.stdout}\n${r.stderr}`;
  if (STALE.test(out)) return { result: 'QUOTE_STALE_WRITE', orders: orderCount(ids) - baseline };
  const json = JSON.parse(out.split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith('{') && l.includes('"order_id"')) ?? 'null');
  assert.ok(json, `the Partial Order neither went through nor was refused:\n${out}`);
  assert.equal(r.status, 0, out);
  return { result: 'ordered', booked: Number(json.lines?.[0]?.drawn ?? 0), extra: Number(json.extra_lines?.[0]?.quantity ?? 0) };
}

/** One reversal: draw 30, deliver some, the second rep's screen loads, the admin reverses, the stale 50 is sent. */
function reversal(phase, kind) {
  const tag = `${phase}-${kind}-${RUN}`;
  const ids = booking(tag);
  const order = drawThirty(ids, tag);
  if (kind === 'remainder') deliver(order, 10, tag);
  if (kind === 'void') deliver(order, 30, tag);
  const seen = version(ids.q);  // Partial Order opens: 20 left
  if (kind === 'void') ok(as(ADMIN, `SELECT public.void_order('${order}', '${ADMIN}', '[ODV] void', 'odv-void-${tag}');`), 'void');
  else if (kind === 'control') ok(draw(ids, 5, seen, `odv-${tag}-d5`), 'another rep draws 5');
  else ok(as(ADMIN, `SELECT public.cancel_order('${order}', NULL, 'odv-cancel-${tag}');`), `${kind}`);
  const drawn = scalar(`SELECT trim_scale(quantity_drawn) FROM public.quote_product_draws WHERE quote_id = '${ids.q}';`);
  const baseline = orderCount(ids);
  return { ids, seen, moved: version(ids.q) !== seen, drawn, ...outcome(ids, draw(ids, 50, seen, `odv-${tag}-stale`, true), baseline) };
}
const runAll = (phase) => Object.fromEntries(['cancel', 'remainder', 'void', 'control'].map((k) => [k, reversal(phase, k)]));
const show = (label, r) => { for (const [k, v] of Object.entries(r)) console.log(`[odv] ${label} ${k}: drawn after the reversal ${v.drawn}, version moved ${v.moved}, stale 50 -> ${v.result}${v.result === 'ordered' ? ` (${v.booked} booked + ${v.extra} extra)` : ''}`); };
function assertBroken(r, when) {
  assert.deepEqual([r.cancel.drawn, r.cancel.moved, r.cancel.result, r.cancel.booked, r.cancel.extra], ['0', false, 'ordered', 50, 0],
    `${when}: cancel should reproduce (50 booked, no extra)`);
  assert.deepEqual([r.remainder.drawn, r.remainder.moved, r.remainder.result, r.remainder.booked, r.remainder.extra], ['10', false, 'ordered', 40, 10],
    `${when}: Cancel Remaining should reproduce (40 booked + 10 extra)`);
  assert.deepEqual([r.void.drawn, r.void.moved, r.void.result, r.void.booked, r.void.extra], ['0', false, 'ordered', 50, 0],
    `${when}: void should reproduce (50 booked)`);
  assertControl(r, when);
}
function assertControl(r, when) {
  assert.deepEqual([r.control.drawn, r.control.moved, r.control.result, r.control.orders], ['35', true, 'QUOTE_STALE_WRITE', 0],
    `${when}: another rep's draw must still refuse the stale screen`);
}

let appliedHere = false;  // reverse in `finally` only what this run installed
try {
  if (!REUSE) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  assert.equal(installed(), 'f', 'the database must start without the candidate');
  seedFixtures();

  const before = runAll('before');
  show('BEFORE', before);
  assertBroken(before, 'BEFORE');

  const applied = applyFile(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
  assert.equal(applied.status, 0, applied.output);
  appliedHere = true;
  assert.match(applied.output, /ORDER_DRAW_VERSION_POSTFLIGHT_OK/);
  const again = applyFile(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
  assert.notEqual(again.status, 0);
  assert.match(again.output, /ORDER_DRAW_VERSION_PREFLIGHT/);
  console.log('[odv] candidate applied; a second apply is refused by its preflight');

  const after = runAll('after');
  show('AFTER', after);
  for (const k of ['cancel', 'remainder', 'void']) {
    // The stale send ordered nothing.
    assert.deepEqual([after[k].moved, after[k].result, after[k].orders], [true, 'QUOTE_STALE_WRITE', 0],
      `AFTER ${k}: the stale Partial Order must be refused with nothing ordered`);
  }
  assert.deepEqual([after.cancel.drawn, after.remainder.drawn, after.void.drawn], ['0', '10', '0'], 'AFTER: the reversals still hand the units back');
  assertControl(after, 'AFTER');
  // The reload: the screen reads the booking again (50 left) and the same request now orders what it shows.
  const { ids } = after.cancel;
  const reloaded = outcome(ids, draw(ids, 50, version(ids.q), `odv-after-${RUN}-reload`, true), orderCount(ids));
  assert.deepEqual([reloaded.result, reloaded.booked, reloaded.extra], ['ordered', 50, 0]);
  console.log('[odv] AFTER reload: the same 50 from the reloaded screen orders 50 booked');

  const reversed = applyFile(REVERSE);
  assert.equal(reversed.status, 0, reversed.output);
  assert.match(reversed.output, /ORDER_DRAW_VERSION_REVERSE_OK/);
  appliedHere = false;
  assert.equal(installed(), 'f');
  assert.match(applyFile(REVERSE).output, /ORDER_DRAW_VERSION_REVERSE_DRIFT/, 'the reverse refuses when the candidate is not installed');
  assertBroken(runAll('rollback'), 'ROLLBACK');
  console.log('[odv] ROLLBACK: trigger and function gone; all three stale splits reproduce again');
  console.log('ORDER_DRAW_BOOKING_VERSION_PROOF_PASS');
} finally {
  // A failed run must not leave a kept container on the candidate.
  if (REUSE && appliedHere) {
    const undo = applyFile(REVERSE);
    if (undo.status !== 0) console.error(`[odv] cleanup could not reverse the candidate:\n${undo.output}`);
  }
  if (!REUSE) removeContainer();
}
