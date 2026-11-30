#!/usr/bin/env node
/**
 * Real-schema proof for 20270322110000_full_cancel_refuses_load_out (A3 follow-up).
 * Builds the production baseline plus every migration before the candidate (A3 included; Docker, no network), then
 * runs each case before the candidate, after it, and after the rollback text
 * (scripts/smoke/full-cancel-load-out-reverse.sql). Real RPCs signed in through PostgREST's role. A booking of 10 gal
 * drawn in full; nothing delivered:
 *   out        load 1 (6 gal) Started. Before: the full cancel cancels it and releases all 10. After: ORDER_LOAD_OUT naming
 *              the load and its driver, nothing written, through cancel_order and cancel_order_with_notice.
 *   deleted    load 1 Started, then soft-deleted: the full cancel still cancels it, so it refuses too.
 *   scheduled  load 1 scheduled, not Started: the full cancel still cancels it, every phase.
 *
 * Run: node scripts/smoke/prove-full-cancel-load-out-real-schema.mjs   (needs Docker)
 * Prints FULL_CANCEL_LOAD_OUT_PROOF_PASS on success. CRX_A3_RED=1 runs the AFTER checks without the candidate.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const RED = process.env.CRX_A3_RED === '1';
process.env.UNDO_PATHS_CONTAINER ||= `crx-fclo-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, docker, ROOT } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270322110000_full_cancel_refuses_load_out.sql';
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'full-cancel-load-out-reverse.sql');
const { admin: ADMIN, rep: REP, driver: DRIVER } = USERS;
const RUN = Date.now().toString(36);
const installed = () => scalar(`SELECT md5(replace(prosrc, chr(13), '')) = '4cbebb0ac9d9d6dee7532bef68f60b8d' FROM pg_proc
  WHERE oid = 'public._cancel_order_idem_impl_20260721(uuid,uuid,text)'::regprocedure;`);

function applyFile(file) {
  docker(['cp', file, `${NAME}:/tmp/fclo-apply-${RUN}.sql`]);
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-1', '-f', `/tmp/fclo-apply-${RUN}.sql`], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
const as = (uid, sql) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`, { allowFailure: true });
function ok(r, what) { assert.equal(r.status, 0, `${what}:\n${r.stdout}\n${r.stderr}`); return r.stdout; }
const json = (out) => JSON.parse(out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1) ?? 'null');
const err = (r) => (/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '').trim();

let product;
let customer;
function seedFixtures() {
  product = randomUUID();
  customer = randomUUID();
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${product}', '[FCLO ${RUN}] Herbicide', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${product}', 'Main Warehouse', 1000, 0, 'Gal');
    INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', '[FCLO ${RUN}] Farm');
    COMMIT;`);
}
/** A sent booking of 10 gal at $10, drawn in full by the rep, with load 1 (6 gal) for the driver. */
function drawnOrderWithLoad(tag, start) {
  const q = randomUUID();
  const s = randomUUID();
  const d = randomUUID();
  ok(psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status, is_planned, commission_split, expires_at)
      VALUES ('${q}', 'QFCLO-${tag}', '${customer}', '${REP}', '${REP}', 'draft', true,
        jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient', '[UNDO] Rep', 'recipient_user_id', '${REP}', 'percentage', 100))),
        CURRENT_DATE + 60);
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order) VALUES ('${s}', '${q}', 'Field A', 0);
    INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, current_cost, total_units_needed, unit_size)
      VALUES ('${q}', '${s}', '${product}', 0, 10.00, 3.00, 10, 'gal');
    COMMIT;`, { allowFailure: true }), 'seed booking');
  ok(as(REP, `SELECT public.create_quote_version('${q}', '${REP}', 'presented', 'fclo-send-${tag}',
    (SELECT row_version FROM public.quotes WHERE id = '${q}'));`), 'send booking');
  ok(as(REP, `SELECT public.draw_down_quote('${q}', '[{"product_id": "${product}", "quantity": 10}]'::jsonb, '${REP}',
    'fclo-draw-${tag}', NULL, (SELECT row_version FROM public.quotes WHERE id = '${q}'));`), 'draw 10');
  const order = scalar(`SELECT id FROM public.orders WHERE quote_id = '${q}' AND deleted_at IS NULL;`);
  ok(psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by, assigned_driver)
      VALUES ('${d}', 'FCLO-${tag}', '${order}', '${customer}', CURRENT_DATE, 'scheduled', '${ADMIN}', '${DRIVER}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
      SELECT '${d}', id, product_id, 6, 0, 'Gal' FROM public.order_items WHERE order_id = '${order}';
    COMMIT;`, { allowFailure: true }), 'seed load');
  if (start) ok(as(ADMIN, `SELECT public.confirm_delivery('${d}', '${ADMIN}', 'fclo-start-${tag}');`), 'start load');
  return { q, order };
}
const state = (b) => JSON.parse(scalar(`SELECT jsonb_build_object(
  'status', (SELECT status FROM public.orders WHERE id = '${b.order}'),
  'loads', (SELECT jsonb_agg(status ORDER BY delivery_number) FROM public.deliveries WHERE order_id = '${b.order}'),
  'prebooked', (SELECT quantity_prebooked FROM public.inventory WHERE product_id = '${product}' AND location = 'Main Warehouse'),
  'drawn', (SELECT quantity_drawn FROM public.quote_product_draws WHERE quote_id = '${b.q}'),
  'commissions', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM public.commissions c WHERE c.order_id = '${b.order}'),
  'feed', (SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${b.order}'),
  'notices', (SELECT count(*) FROM public.notifications WHERE related_entity_id = '${b.order}'))::text;`));
const CALLERS = {
  cancel_order: (o, key) => `SELECT public.cancel_order('${o}', NULL, '${key}');`,
  notice: (o, key) => `SELECT public.cancel_order_with_notice('${o}', NULL, '${key}');`,
};
function cancel(b, key, caller) {
  const r = as(ADMIN, CALLERS[caller](b.order, key));
  return r.status === 0 ? { ok: true, result: json(r.stdout) } : { ok: false, error: err(r) };
}

function runAll(phase) {
  const t = (k) => `${phase}-${k}-${RUN}`;
  const out = {};
  for (const caller of Object.keys(CALLERS)) {
    const b = drawnOrderWithLoad(t(`out-${caller}`), true);
    const s0 = state(b);
    out[`out_${caller}`] = { s0, r: cancel(b, `fclo-${t(`out-${caller}`)}`, caller), s1: state(b) };
  }
  // Sol r1: a Started load soft-deleted by an old correction is still cancelled by the full cancel, so it counts.
  const del = drawnOrderWithLoad(t('deleted'), true);
  ok(psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.deliveries SET deleted_at = now() WHERE order_id = '${del.order}'; COMMIT;`, { allowFailure: true }), 'soft-delete load');
  const d0 = state(del);
  out.deleted_out = { s0: d0, r: cancel(del, `fclo-${t('deleted')}`, 'cancel_order'), s1: state(del) };
  const b = drawnOrderWithLoad(t('scheduled'), false);
  out.scheduled = { r: cancel(b, `fclo-${t('scheduled')}`, 'cancel_order'), s1: state(b) };
  return out;
}
const brief = (c) => (c.ok ? `ok ${c.result?.mode} loads cancelled ${c.result?.deliveries_cancelled}` : `refused ${c.error}`);
function show(label, r) {
  for (const [k, v] of Object.entries(r)) console.log(`[fclo] ${label} ${k}: ${brief(v.r)}`);
}
function assertBroken(r, when) {
  for (const k of ['out_cancel_order', 'out_notice']) {
    assert.deepEqual(r[k].s0.loads, ['in_progress'], `${when} ${k}: the load was Started`);
    assert.deepEqual([r[k].r.ok, r[k].r.result?.mode, r[k].s1.status, r[k].s1.loads], [true, 'full_cancel', 'cancelled', ['cancelled']],
      `${when} ${k}: the Started load is cancelled with the order`);
    assert.deepEqual([Number(r[k].s0.drawn), Number(r[k].s1.drawn)], [10, 0], `${when} ${k}: all 10 handed back to the booking`);
    assert.equal(Number(r[k].s0.prebooked) - Number(r[k].s1.prebooked), 10, `${when} ${k}: all 10 released from prebooked`);
  }
  assert.deepEqual([r.deleted_out.r.ok, r.deleted_out.s1.loads], [true, ['cancelled']], `${when}: the deleted Started load is cancelled`);
  assertScheduled(r, when);
}
function assertScheduled(r, when) {
  assert.deepEqual([r.scheduled.r.ok, r.scheduled.r.result?.mode, r.scheduled.s1.status, r.scheduled.s1.loads],
    [true, 'full_cancel', 'cancelled', ['cancelled']], `${when}: a scheduled load is still cancelled with the order`);
}
function assertFixed(r) {
  for (const k of ['out_cancel_order', 'out_notice']) {
    assert.equal(r[k].r.ok, false, `${k} must refuse`);
    assert.match(r[k].r.error, new RegExp(`^ORDER_LOAD_OUT: delivery FCLO-after-out-${k.slice(4)}-${RUN} with \\[UNDO\\] Driver is out\\. Complete it or cancel it, then cancel the order$`));
    assert.deepEqual(r[k].s1, r[k].s0, `${k}: nothing written, the load still Started`);
    assert.deepEqual(r[k].s0.loads, ['in_progress']);
  }
  assert.match(r.deleted_out.r.error ?? '', /^ORDER_LOAD_OUT: delivery FCLO-after-deleted-/);
  assert.deepEqual(r.deleted_out.s1, r.deleted_out.s0, 'deleted Started load: nothing written');
  assertScheduled(r, 'AFTER');
}

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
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

  const applied = applyFile(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
  assert.equal(applied.status, 0, applied.output);
  assert.match(applied.output, /FULL_CANCEL_LOAD_OUT_POSTFLIGHT_OK/);
  assert.match(applyFile(path.join(ROOT, 'supabase', 'migrations', CANDIDATE)).output, /FULL_CANCEL_LOAD_OUT_PREFLIGHT/);
  console.log('[fclo] candidate applied; a second apply is refused by its preflight');

  const after = runAll('after');
  show('AFTER', after);
  assertFixed(after);

  const reversed = applyFile(REVERSE);
  assert.equal(reversed.status, 0, reversed.output);
  assert.match(reversed.output, /FULL_CANCEL_LOAD_OUT_REVERSE_OK/);
  assert.equal(installed(), 'f');
  assert.match(applyFile(REVERSE).output, /FULL_CANCEL_LOAD_OUT_REVERSE_DRIFT/);
  const rolled = runAll('rollback');
  show('ROLLBACK', rolled);
  assertBroken(rolled, 'ROLLBACK');
  console.log('FULL_CANCEL_LOAD_OUT_PROOF_PASS');
} finally {
  removeContainer();
}
