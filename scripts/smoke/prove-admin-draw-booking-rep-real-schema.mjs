#!/usr/bin/env node
/**
 * Mason, 2026-12-10: an admin's draw on a booking takes the booking's rep, so the rep sees the sale. End to end on the
 * real schema in a disposable container (never live), before and after 20270430160000_booking_rep_from_split:
 *   assigned / named   the farm's assigned rep, or the rep the admin named: the sale is that rep's (already so before).
 *   splitOnly          nobody named, one rep on the commission split: nobody before, that rep after; a convert too.
 *   twoReps / adminOnly / empty   two reps, an admin, or nobody on the split: the sale names nobody.
 *   rollback           the old answer is back; a second apply and a second rollback are refused; re-apply.
 * Prints ADMIN_DRAW_BOOKING_REP_PROOF_PASS.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-admindraw-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, ROOT, applyAsOneMessage } = await import('./undo-paths/harness.mjs');
const { rep: REP, admin: ADMIN } = USERS;
const REP2 = '7c7a0000-0000-4000-8000-0000000000b2';
const CANDIDATE = '20270430160000_booking_rep_from_split.sql';
const FORWARD = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'booking-rep-from-split-reverse.sql');
const RUN = Date.now().toString(36);
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
let n = 0;
const key = (t) => `admindraw-${RUN}-${t}-${(n += 1)}`;
const as = (uid, sql) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`).stdout;
const rpc = (uid, call) => JSON.parse(as(uid, `SELECT ${call};`).split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1));

/** An admin books 100 for a farm, sends it and draws 40: the sale's rep, the rep's view of it, and its split. */
function adminDraw(tag, { assigned = null, quote = {}, convert = false } = {}) {
  tag = `${tag}-${(n += 1)}`;
  const [product, farm] = [randomUUID(), randomUUID()];
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${product}', '[AD ${RUN}] ${tag}', 'gal', 3.00, 10, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${product}', 'Main Warehouse', 1000, 0, 'Gal');
    INSERT INTO public.customers (id, farm_name, assigned_tier, assigned_sales_rep)
      VALUES ('${farm}', '[AD ${RUN}] ${tag} Farm', 1, ${assigned ? `'${assigned}'` : 'NULL'}); COMMIT;`);
  const q = rpc(ADMIN, `public.save_quote(NULL, ${lit({ quote_number: `QAD-${RUN}-${tag}`, status: 'draft', tier: 1,
    commission_split: { splits: [] }, customer_id: farm, is_planned: true, ...quote })},
    ${lit([{ section_name: 'S1', sort_order: 0, items: [{ product_id: product, sort_order: 0, calc_mode: 'units_direct', total_units_needed: 100, unit_size: 'gal' }] }])},
    '${ADMIN}', '${key('save')}')`).quote_id;
  const version = () => scalar(`SELECT row_version FROM public.quotes WHERE id = '${q}';`);
  rpc(ADMIN, `public.create_quote_version('${q}', '${ADMIN}', 'emailed', '${key('send')}', ${version()})`);
  if (convert) rpc(ADMIN, `public.convert_quote_to_order('${q}', '${ADMIN}', '${key('convert')}', ${version()})`);
  else rpc(ADMIN, `public.draw_down_quote('${q}', ${lit([{ product_id: product, quantity: 40 }])}, '${ADMIN}', '${key('draw')}', NULL, ${version()})`);
  const order = scalar(`SELECT id FROM public.orders WHERE quote_id = '${q}';`);
  assert.ok(order, `${tag}: the draw made a sale`);
  return {
    quoteRep: scalar(`SELECT COALESCE(salesman_id::text, 'nobody') FROM public.quotes WHERE id = '${q}';`),
    orderRep: scalar(`SELECT COALESCE(salesman_id::text, 'nobody') FROM public.orders WHERE id = '${order}';`),
    repSees: as(REP, `SELECT 'sees=' || count(*) FROM public.orders WHERE id = '${order}' AND salesman_id = auth.uid();`).match(/sees=(\d+)/)?.[1],
  };
}

const NAMES = { [REP]: '[UNDO] Rep', [REP2]: '[UNDO] Rep 2', [ADMIN]: '[UNDO] Admin' };
const on = (...ids) => ({ quote: { commission_split: { splits: ids.map((id) => ({ recipient_user_id: id, recipient: NAMES[id], percentage: 100 / ids.length })) } } });
const story = () => ({
  assigned: adminDraw('assigned', { assigned: REP }),
  named: adminDraw('named', { quote: { salesman_id: REP } }),
  namedWins: adminDraw('named-wins', { quote: { salesman_id: REP, ...on(REP2).quote } }),
  splitOnly: adminDraw('split-only', on(REP)),
  splitConvert: adminDraw('split-convert', { ...on(REP), convert: true }),
  twoReps: adminDraw('two-reps', on(REP, REP2)),
  adminOnly: adminDraw('admin-only', on(ADMIN)),
  empty: adminDraw('empty'),
});
function check(o, splitRep) {
  for (const k of ['assigned', 'named', 'namedWins']) assert.deepEqual(o[k], { quoteRep: REP, orderRep: REP, repSees: '1' }, `${k}: the booking's rep gets the sale`);
  for (const k of ['splitOnly', 'splitConvert']) {
    assert.deepEqual(o[k], { quoteRep: 'nobody', orderRep: splitRep, repSees: splitRep === REP ? '1' : '0' }, `${k}: the sale's rep`);
  }
  for (const k of ['twoReps', 'adminOnly', 'empty']) assert.equal(o[k].orderRep, 'nobody', `${k}: nobody`);
}
/** The harness logs each apply; clear that row so a repeat is refused by the file itself, not by the log's key. */
function apply(file, opts) {
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${path.basename(file).slice(0, 14)}';`);
  return applyAsOneMessage(file, opts);
}
const refused = (file, why) => { const r = apply(file, { allowFailure: true }); assert.notEqual(r.status, 0); assert.match(r.stderr, why); };

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${REP2}', 'undo-rep2@example.invalid', '{"full_name":"[UNDO] Rep 2","role":"sales_rep"}'::jsonb);`);
  assert.equal(scalar(`SELECT role || is_active FROM public.profiles WHERE id = '${REP2}';`), 'sales_reptrue', 'second rep seeded');
  check(story(), 'nobody');
  apply(FORWARD);
  check(story(), REP);
  refused(FORWARD, /BOOKING_REP_FROM_SPLIT_PREFLIGHT: _quote_rep_20270125 is not the one/);
  apply(REVERSE);
  check(story(), 'nobody');
  refused(REVERSE, /BOOKING_REP_FROM_SPLIT_REVERSE: the installed body is not the one/);
  apply(FORWARD);
  console.log('ADMIN_DRAW_BOOKING_REP_PROOF_PASS');
} finally {
  removeContainer();
}
