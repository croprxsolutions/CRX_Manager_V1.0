#!/usr/bin/env node
/**
 * Real-schema proof for 20270410100000_order_edit_keeps_booked_cost (A1; Mason, 2026-11-25: "An edit never re-costs a
 * line, including the edited line. Only a new product line or a product swap takes today's cost"; Taha 2026-11-30:
 * Q1 a kept line is judged against its kept cost and a line saved back unchanged is not re-judged, Q2 price_order
 * unchanged, Q3 no backfill).
 * Builds the production baseline plus every migration before the candidate (Docker, no network), then runs each case
 * before the candidate, after it, and after the rollback text (scripts/smoke/order-edit-keeps-cost-reverse.sql). Every
 * RPC is called signed in through PostgREST's role (authenticated). Each order is a booking converted by the admin:
 * Herbicide 10 gal at $45.00 booked at $36.47 (Adjuvant 20 gal at $8.00, $5.00); Herbicide's catalog cost then rises
 * to $41.47 through the governed pricing path.
 *   1 mason     The admin changes only the Adjuvant quantity (20 -> 25). Herbicide keeps $36.47 / 3647 / $85.30 profit
 *               (before: $41.47 / 4147 / $35.30).
 *   2 edited    The admin edits Herbicide itself to 12 gal at $46.00: keeps $36.47, profit $114.36 (before $41.47).
 *   3 swap      Herbicide swapped to another product ($12.00) and a new line added ($3.00): both today's, every phase.
 *   4 fake      A $1.00 cost sent on the kept line and on a new line: $36.47 / $3.00 (before $41.47 / $3.00).
 *   5 untouched Herbicide booked at $40.00; the rep changes only the Adjuvant: saves (before BELOW_COST_ADMIN_REQUIRED).
 *   6 drop      The rep lowers Herbicide to $35.00: BELOW_COST_ADMIN_REQUIRED, no cost shown, nothing written. The admin
 *               without a reason: BELOW_COST_REASON_REQUIRED listing a locked cost of 3647 (before 4147); with a
 *               reason: saved at $35.00 on the kept cost, the approval logged at 3647.
 *   7 deliver   Edit, then deliver everything: the draft invoice's Herbicide cost is 3647 (before 4147) and a note-only
 *               re-save of the draft keeps it.
 *   8 commission The pending commission after case 1 follows the order profit: $160.30 (before $110.30).
 *   6b          The approved $35.00 line saved back unchanged by the rep (only the Adjuvant changes): saves (before:
 *               BELOW_COST_ADMIN_REQUIRED).
 *  10 no cost   Herbicide's catalog cost becomes NULL; the admin changes only the Adjuvant: saves, $36.47 kept (before:
 *               COST_BASIS_REQUIRED).
 *  11 Q-B      A line with cost_per_unit 0 and a 3647 cents snapshot: an edit of another line keeps 3647 and sets $36.47
 *               (before: $41.47). A rush line still waiting for a price, priced by an edit: today's $41.47, every phase.
 *  12 rush swap A pending $0 rush line swapped with a $0.01 caller cost, then priced $5.00 by the rep: BELOW_COST_ADMIN_REQUIRED
 *               in every phase (desk #2805 MED: A1 kept the $0.01 before the pending guard).
 *   9 guards    price_order on a rush order takes today's $41.47; Cancel Remaining after a partial delivery keeps
 *               $36.47; a line with an old zero cost takes today's $41.47 on an edit. Same in every phase.
 * Plus the A1 smoke chain (fails before, passes after) and every registered chain covering the order-edit and below-cost
 * paths (a chain that passed before must pass after). Re-applying the candidate is refused by its preflight.
 *
 * Run: node scripts/smoke/prove-order-edit-keeps-cost-real-schema.mjs   (needs Docker)
 * Prints ORDER_EDIT_KEEPS_COST_PROOF_PASS on success. CRX_PROVER_REUSE=1 with UNDO_PATHS_CONTAINER=<a kept container
 * built without the candidate> skips the build; fixtures use unique names per run. CRX_A1_RED=1 runs the AFTER checks
 * without applying the candidate (the red run).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const REUSE = process.env.CRX_PROVER_REUSE === '1';
const RED = process.env.CRX_A1_RED === '1';
process.env.UNDO_PATHS_CONTAINER ||= `crx-a1-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, docker, ROOT } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270410100000_order_edit_keeps_booked_cost.sql';
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'order-edit-keeps-cost-reverse.sql');
const OWN_CHAIN = 'smoke-order-edit-keeps-cost.sql';
const OLD_BODY = '0efb1da15a45b26a0d7f11b879744833';
const NEW_BODY = 'b70ee9e9b4f6d3547b2cc8caec12112b';
const { admin: ADMIN, rep: REP } = USERS;
const RUN = Date.now().toString(36);
const SECOND_ADMIN = '7c7a0000-0000-4000-8000-0000000000a6';
const SECOND_REP = '7c7a0000-0000-4000-8000-0000000000a7';

// Every registered chain covering the order-edit, below-cost or order-creation paths, plus the chains the plan names.
const COVERS = new Set(['update_order_items', '_enforce_below_cost_line', 'price_order', 'create_direct_order', 'bulk_import_order']);
const specs = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'smoke', 'smoke-specs.json'), 'utf8')).specs;
const COVERING_CHAINS = [...new Set([
  ...Object.entries(specs).filter(([k, v]) => v.chain && [k, ...(v.covers ?? [])].some((c) => COVERS.has(c))).map(([, v]) => v.chain),
  'smoke-allocated-line-cents.sql', 'smoke-standing-grower-discount.sql',
])].filter((n) => n !== OWN_CHAIN);
// `withCandidate`: the candidate is installed inside the chain's own rolled-back transaction, so a chain runs before and
// after the candidate on the same database (no fixture of this proof in between).
function chain(name, { withCandidate = false } = {}) {
  const file = `/tmp/a1-chain-${RUN}.sql`;
  docker(['cp', path.join(ROOT, 'scripts', 'smoke', name), `${NAME}:${file}`]);
  if (withCandidate) docker(['cp', path.join(ROOT, 'supabase', 'migrations', CANDIDATE), `${NAME}:/tmp/a1-candidate-${RUN}.sql`]);
  const install = withCandidate ? `\\i /tmp/a1-candidate-${RUN}.sql\n` : '';
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: `BEGIN;\n${install}\\i ${file}\nROLLBACK;\n`, allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const errors = [...out.matchAll(/ERROR:\s+([^\n]*)/g)].map((m) => m[1]);
  const pass = /SMOKE_PASS_ROLLBACK/.test(out) && errors.every((e) => e.startsWith('SMOKE_PASS_ROLLBACK'))
    && (r.status === 0 || errors.length > 0);
  return pass ? 'pass' : (/SMOKE_FAIL[^\n]*/.exec(out)?.[0] ?? /ERROR:[^\n]*/.exec(out)?.[0] ?? out.trim().slice(-300));
}
const runCovering = (phase) => Object.fromEntries(COVERING_CHAINS.map((n) => {
  const r = chain(n, { withCandidate: phase === 'AFTER' });
  console.log(`[a1] ${phase} chain ${n}: ${r}`);
  return [n, r];
}));
const body = () => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public._enforce_below_cost_line()'::regprocedure;`);

function applyFile(file) {
  docker(['cp', file, `${NAME}:/tmp/a1-apply-${RUN}.sql`]);
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-1', '-f', `/tmp/a1-apply-${RUN}.sql`], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
// Signed in through PostgREST's role, as the screens call these RPCs; committed unless it fails (a deferred
// below-cost refusal fails at COMMIT).
const as = (uid, sql) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`, { allowFailure: true });
function ok(r, what) { assert.equal(r.status, 0, `${what}:\n${r.stdout}\n${r.stderr}`); return r.stdout; }
const err = (r) => (/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '').trim();
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const asAdmin = (sql) => ok(psql(`BEGIN; ${claims(ADMIN)} ${sql} COMMIT;`, { allowFailure: true }), 'fixture');

/** Sets a product's cost through the governed pricing path, as the product page does. */
function setCost(product, cost, tag) {
  asAdmin(`SELECT public.apply_product_pricing_change_set((r->>'change_set_id')::uuid, r->>'request_fingerprint', '${ADMIN}', 'a1-cost-apply-${tag}')
    FROM (SELECT public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', '${product}', 'row_version', (SELECT pricing_version FROM public.products WHERE id = '${product}'),
      'pricing_mode', 'margin_driven', 'new_cost', '${cost}', 'tier1_margin_percent', '20', 'tier2_margin_percent', '25',
      'tier3_margin_percent', '30', 'change_reason', 'A1 prover fixture')), '${ADMIN}', 'a1-cost-preview-${tag}') AS r) x;`);
}
let P;
let customer;
/** One phase's products: Herbicide $36.47 (rises to $41.47 after the bookings), Adjuvant $5.00, Swap $12.00, New $3.00. */
function seedProducts(phase) {
  P = { herb: randomUUID(), adj: randomUUID(), swap: randomUUID(), fresh: randomUUID() };
  customer ||= randomUUID();
  // One INSERT per transaction: a pricing apply leaves its pricing mode set for the rest of its transaction.
  for (const [k, id] of Object.entries(P)) {
    asAdmin(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
      VALUES ('${id}', '[A1 ${RUN} ${phase}] ${k}', 'gal', 'liquid', 'Gal');
      INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${id}', 'Main Warehouse', 1000, 0, 'Gal');`);
  }
  for (const [k, cost] of [['herb', '36.47'], ['adj', '5.00'], ['swap', '12.00'], ['fresh', '3.00']]) setCost(P[k], cost, `${phase}-${k}-${RUN}`);
  if (scalar(`SELECT count(*) FROM public.customers WHERE id = '${customer}';`) === '0') {
    asAdmin(`INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', '[A1 ${RUN}] Farm');`);
  }
}

/** A booking (Herbicide at `herbPrice`, Adjuvant 20 at $8.00, rep 100%) sent and converted by the admin. */
function booking(tag, herbPrice = 45) {
  const q = randomUUID();
  const s = randomUUID();
  asAdmin(`INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status, is_planned, commission_split, expires_at)
      VALUES ('${q}', 'QA1-${tag}', '${customer}', '${REP}', '${REP}', 'draft', true,
        jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient', '[UNDO] Rep', 'recipient_user_id', '${REP}', 'percentage', 100))),
        CURRENT_DATE + 60);
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order) VALUES ('${s}', '${q}', 'Field A', 0);
    INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, current_cost, total_units_needed, unit_size, total_price)
      VALUES ('${q}', '${s}', '${P.herb}', 0, ${herbPrice}, 36.47, 10, 'gal', ${herbPrice} * 10),
             ('${q}', '${s}', '${P.adj}', 1, 8.00, 5.00, 20, 'gal', 160);`);
  const v = () => scalar(`SELECT row_version FROM public.quotes WHERE id = '${q}';`);
  ok(as(ADMIN, `SELECT public.create_quote_version('${q}', '${ADMIN}', 'presented', 'a1-send-${tag}', ${v()});`), 'send booking');
  ok(as(ADMIN, `SELECT public.convert_quote_to_order('${q}', '${ADMIN}', 'a1-convert-${tag}', ${v()});`), 'convert booking');
  const order = scalar(`SELECT id FROM public.orders WHERE quote_id = '${q}' AND deleted_at IS NULL;`);
  return { order, herb: scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}' AND product_id = '${P.herb}';`),
    adj: scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}' AND product_id = '${P.adj}';`) };
}
/** The order's lines as the screen sends them back (every line). */
const sent = (order) => JSON.parse(scalar(`SELECT jsonb_agg(jsonb_build_object('id', id, 'product_id', product_id,
  'product_name', product_name, 'unit_size', unit_size, 'cost_per_unit', cost_per_unit, 'price_per_unit', price_per_unit,
  'total_units_needed', total_units_needed) ORDER BY id) FROM public.order_items WHERE order_id = '${order}';`));
const line = (id) => JSON.parse(scalar(`SELECT jsonb_build_object('cost', cost_per_unit::numeric(12,2)::text, 'cents', cost_at_time_cents,
  'price', price_per_unit, 'qty', trim_scale(total_units_needed), 'profit', profit) FROM public.order_items WHERE id = '${id}';`));
const lineOf = (order, product) => line(scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}' AND product_id = '${product}';`));
/** update_order_items as `uid`, with `change(items)` applied to what the screen sends; { ok, error }. */
function edit(uid, b, tag, change) {
  const items = change(sent(b.order));
  const version = scalar(`SELECT row_version FROM public.orders WHERE id = '${b.order}';`);
  const r = as(uid, `SELECT public.update_order_items('${b.order}', ${lit(items)}, '${uid}', 'a1-edit-${tag}', ${version});`);
  return r.status === 0 ? { ok: true } : { ok: false, error: err(r) };
}
const setLine = (id, patch) => (items) => items.map((i) => (i.id === id ? { ...i, ...patch } : i));
const orderState = (order) => JSON.parse(scalar(`SELECT jsonb_build_object(
  'total_profit', (SELECT total_profit FROM public.orders WHERE id = '${order}'),
  'commission', (SELECT order_profit FROM public.commissions WHERE order_id = '${order}' AND status = 'pending' AND deleted_at IS NULL LIMIT 1),
  'commission_amount', (SELECT commission_amount FROM public.commissions WHERE order_id = '${order}' AND status = 'pending' AND deleted_at IS NULL LIMIT 1),
  'lines', (SELECT jsonb_agg(jsonb_build_array(product_id, cost_per_unit::numeric(12,2), price_per_unit, trim_scale(total_units_needed)) ORDER BY id)
    FROM public.order_items WHERE order_id = '${order}'),
  'approvals', (SELECT count(*) FROM public.below_cost_approvals WHERE entity_id = '${order}'))::text;`));

/** Deliver `qty` per order line (all remaining when omitted) and complete it; returns the delivery id. */
function deliver(b, tag, qty = {}) {
  const d = randomUUID();
  const lines = JSON.parse(scalar(`SELECT jsonb_agg(jsonb_build_array(id, product_id, quantity_remaining)) FROM public.order_items WHERE order_id = '${b.order}' AND quantity_remaining > 0;`))
    .map(([id, product, rem]) => [id, product, qty[id] ?? (Object.keys(qty).length ? 0 : rem)]).filter(([, , q]) => Number(q) > 0);
  asAdmin(`INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by, assigned_driver)
      VALUES ('${d}', 'A1-${tag}', '${b.order}', '${customer}', CURRENT_DATE, 'scheduled', '${ADMIN}', '${USERS.driver}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size) VALUES
      ${lines.map(([id, product, q]) => `('${d}', '${id}', '${product}', ${q}, 0, 'Gal')`).join(', ')};`);
  ok(as(ADMIN, `SELECT public.confirm_delivery('${d}', '${ADMIN}', 'a1-start-${tag}');`), 'start load');
  ok(as(ADMIN, `SELECT public.complete_delivery(p_delivery_id => '${d}', p_signed_by => 'No proof — recorded by office',
    p_performed_by => '${ADMIN}', p_quantities => NULL, p_idempotency_key => 'a1-done-${tag}', p_evidence => 'no_proof',
    p_evidence_ref => '[A1] fixture');`), 'complete load');
  return d;
}
const draftOf = (d) => scalar(`SELECT id FROM public.invoices WHERE delivery_id = '${d}' AND deleted_at IS NULL AND status = 'draft';`);
const invoiceCost = (inv) => Number(scalar(`SELECT cost_cents FROM public.invoice_items WHERE invoice_id = '${inv}' AND product_id = '${P.herb}';`));

/** One phase: every case's fixture fresh; report what happened. */
function runAll(phase) {
  const t = (k) => `${phase}-${k}-${RUN}`;
  seedProducts(phase);
  const b = Object.fromEntries(['mason', 'edited', 'swap', 'fake', 'drop', 'deliver', 'cancel', 'zero', 'nocost']
    .map((k) => [k, booking(t(k))]));
  b.untouched = booking(t('untouched'), 40);
  b.zerorep = booking(t('zerorep'), 40);
  b.snapshot = booking(t('snapshot'));
  // Q-B: a rush line still waiting for a price, made while Herbicide costs $36.47 (its snapshot is 3647).
  const rushEarly = JSON.parse(ok(as(ADMIN, `SELECT public.create_rush_order('${customer}', ${lit([{ product_id: P.herb, qty: 4 }])},
    '[A1] rush early', NULL, '${ADMIN}', 'a1-rush-early-${t('rush')}');`), 'early rush order').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1));
  const out = { converted: line(b.mason.herb) };
  setCost(P.herb, '41.47', t('rise'));

  // 1 + 8: only the Adjuvant quantity changes.
  out.mason = { before: orderState(b.mason.order), r: edit(ADMIN, b.mason, t('mason'), setLine(b.mason.adj, { total_units_needed: 25 })) };
  out.mason.herb = line(b.mason.herb);
  out.mason.after = orderState(b.mason.order);
  // 2: the edited line itself.
  out.edited = { r: edit(ADMIN, b.edited, t('edited'), setLine(b.edited.herb, { total_units_needed: 12, price_per_unit: 46 })) };
  out.edited.herb = line(b.edited.herb);
  // 3: swap plus a new line.
  out.swap = { r: edit(ADMIN, b.swap, t('swap'), (items) => [...setLine(b.swap.herb, { product_id: P.swap })(items),
    { product_id: P.fresh, product_name: 'New', unit_size: 'gal', cost_per_unit: 36.47, price_per_unit: 6, total_units_needed: 5 }]) };
  out.swap.swapped = line(b.swap.herb);
  out.swap.fresh = lineOf(b.swap.order, P.fresh);
  // 4: a fake $1.00 cost on the kept line and on a new line.
  out.fake = { r: edit(ADMIN, b.fake, t('fake'), (items) => [...setLine(b.fake.herb, { cost_per_unit: 1 })(items),
    { product_id: P.fresh, product_name: 'New', unit_size: 'gal', cost_per_unit: 1, price_per_unit: 6, total_units_needed: 5 }]) };
  out.fake.herb = line(b.fake.herb);
  out.fake.fresh = lineOf(b.fake.order, P.fresh);
  // 5: Herbicide at $40.00 (kept $36.47, today $41.47); the rep changes only the Adjuvant.
  out.untouched = { r: edit(REP, b.untouched, t('untouched'), setLine(b.untouched.adj, { total_units_needed: 25 })) };
  out.untouched.herb = line(b.untouched.herb);
  // 6: the rep, then the admin without and with a reason, lower Herbicide to $35.00.
  {
    const s0 = orderState(b.drop.order);
    const rep = edit(REP, b.drop, t('drop-rep'), setLine(b.drop.herb, { price_per_unit: 35 }));
    const s1 = orderState(b.drop.order);
    const noReason = edit(ADMIN, b.drop, t('drop-admin'), setLine(b.drop.herb, { price_per_unit: 35 }));
    const s2 = orderState(b.drop.order);
    const reason = edit(ADMIN, b.drop, t('drop-reason'), (items) => setLine(b.drop.herb, { price_per_unit: 35 })(items)
      .map((i, n) => (n === 0 ? { ...i, below_cost_reason: 'A1 prover: matching a competitor' } : i)));
    const approval = JSON.parse(scalar(`SELECT coalesce(jsonb_agg(jsonb_build_array(locked_unit_cost_cents, unit_price_cents)), '[]')
      FROM public.below_cost_approvals WHERE entity_id = '${b.drop.order}' AND line_id = '${b.drop.herb}';`));
    // Sol r1: the approved $35.00 line, saved back unchanged by the rep while only the Adjuvant changes (Q1).
    const resave = edit(REP, b.drop, t('drop-resave'), setLine(b.drop.adj, { total_units_needed: 25 }));
    out.drop = { s0, rep, s1, noReason, s2, reason, approval, resave, herb: line(b.drop.herb) };
  }
  // 7: edit, deliver everything, re-save the draft with a note.
  {
    const r = edit(ADMIN, b.deliver, t('deliver'), setLine(b.deliver.adj, { total_units_needed: 25 }));
    const inv = draftOf(deliver(b.deliver, t('deliver')));
    const invoiced = invoiceCost(inv);
    const items = scalar(`SELECT jsonb_agg(jsonb_build_object('id', it.id, 'order_item_id', it.order_item_id, 'product_id', it.product_id,
      'description', it.description, 'quantity', it.quantity, 'unit_price_cents', it.unit_price_cents, 'extended_cents', it.extended_cents,
      'cost_cents', it.cost_cents, 'sort_order', it.sort_order, 'unit_size', it.unit_size, 'notes', it.notes) ORDER BY it.sort_order)
      FROM public.invoice_items it WHERE it.invoice_id = '${inv}';`);
    const hdr = scalar(`SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type, 'status', i.status,
      'season', i.season, 'salesman_id', i.salesman_id, 'invoice_date', i.invoice_date, 'payment_terms', i.payment_terms,
      'header_notes', 'A1 note', 'footer_notes', i.footer_notes) FROM public.invoices i WHERE i.id = '${inv}';`);
    const resave = as(ADMIN, `SELECT public.save_invoice(${lit(JSON.parse(hdr))}, ${lit(JSON.parse(items))}, 'a1-resave-${t('deliver')}');`);
    out.deliver = { r, invoiced, resave: resave.status === 0 ? 'saved' : err(resave), resaved: invoiceCost(inv) };
  }
  // 9: price_order on a rush order; Cancel Remaining after a partial delivery; an old zero-cost line.
  {
    const rush = JSON.parse(ok(as(ADMIN, `SELECT public.create_rush_order('${customer}', ${lit([{ product_id: P.herb, qty: 4 }])},
      '[A1] rush', NULL, '${ADMIN}', 'a1-rush-${t('rush')}');`), 'rush order').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1));
    const rushLine = scalar(`SELECT id FROM public.order_items WHERE order_id = '${rush.order_id}';`);
    const priced = as(ADMIN, `SELECT public.price_order('${rush.order_id}', ${lit([{ order_item_id: rushLine, price: 50 }])}, '${ADMIN}', 'a1-price-${t('rush')}');`);
    const d = deliver(b.cancel, t('cancel'), { [b.cancel.herb]: 4 });
    const inv = draftOf(d);
    ok(as(ADMIN, `SELECT public.post_invoice('${inv}', '${scalar(`SELECT public._invoice_post_version('${inv}');`)}', 'a1-post-${t('cancel')}');`), 'post invoice');
    const cancel = as(ADMIN, `SELECT public.cancel_order('${b.cancel.order}', NULL, 'a1-cancel-${t('cancel')}');`);
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.order_items SET cost_per_unit = 0, cost_at_time_cents = NULL WHERE id = '${b.zero.herb}'; COMMIT;`);
    const zero = edit(ADMIN, b.zero, t('zero'), setLine(b.zero.adj, { total_units_needed: 25 }));
    // Sol r2: an old zero-cost line at $40.00 (today $41.47) is judged once its cost is filled, even saved back unchanged.
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.order_items SET cost_per_unit = 0, cost_at_time_cents = NULL WHERE id = '${b.zerorep.herb}'; COMMIT;`);
    const zeroRep = edit(REP, b.zerorep, t('zerorep'), setLine(b.zerorep.adj, { total_units_needed: 25 }));
    // Q-B (Taha, 1 Dec): a line with no dollar cost but a valid cents snapshot keeps the snapshot on an edit...
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.order_items SET cost_per_unit = 0 WHERE id = '${b.snapshot.herb}'; COMMIT;`);
    const snapshot = edit(ADMIN, b.snapshot, t('snapshot'), setLine(b.snapshot.adj, { total_units_needed: 25 }));
    // ...except a rush line still waiting for a price: priced on an edit, it takes today's cost.
    const rushPendingLine = scalar(`SELECT id FROM public.order_items WHERE order_id = '${rushEarly.order_id}';`);
    const rushPending = edit(ADMIN, { order: rushEarly.order_id }, t('rush-pending'), setLine(rushPendingLine, { price_per_unit: 50 }));
    // Desk #2805 MED: a pending $0 rush line swapped to the Swap product with a caller cost of $0.01 keeps that cost
    // (the trigger returns before stamping a pending $0 line); the rep then prices it at $5.00, under today's $12.00.
    const rushSwap = JSON.parse(ok(as(ADMIN, `SELECT public.create_rush_order('${customer}', ${lit([{ product_id: P.herb, qty: 4 }])},
      '[A1] rush swap', NULL, '${ADMIN}', 'a1-rush-swap-${t('rush')}');`), 'rush swap order').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1));
    const rushSwapLine = scalar(`SELECT id FROM public.order_items WHERE order_id = '${rushSwap.order_id}';`);
    const rushSwapped = edit(ADMIN, { order: rushSwap.order_id }, t('rush-swap'),
      setLine(rushSwapLine, { product_id: P.swap, cost_per_unit: 0.01, price_per_unit: 0 }));
    const rushSwappedLine = line(rushSwapLine);
    const rushSwapPriced = edit(REP, { order: rushSwap.order_id }, t('rush-swap-price'), setLine(rushSwapLine, { price_per_unit: 5 }));
    out.guards = { priced: priced.status === 0 ? 'priced' : err(priced), rush: line(rushLine),
      cancel: cancel.status === 0 ? 'closed' : err(cancel), cancelled: line(b.cancel.herb), zero, zeroLine: line(b.zero.herb), zeroRep,
      snapshot, snapshotLine: line(b.snapshot.herb), rushPending, rushPendingLine: line(rushPendingLine),
      rushSwapped, rushSwappedLine, rushSwapPriced, rushSwapFinal: line(rushSwapLine),
      closedOrder: scalar(`SELECT status || '/' || (SELECT trim_scale(sum(quantity_remaining)) FROM public.order_items WHERE order_id = '${b.cancel.order}')
        FROM public.orders WHERE id = '${b.cancel.order}';`) };
  }
  // Sol r1: Herbicide's catalog cost becomes unusable (NULL, as old data can be); an edit of the Adjuvant only. Last in
  // the phase: the catalog cost is put back after.
  {
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.products SET current_cost = NULL WHERE id = '${P.herb}'; COMMIT;`);
    const r = edit(ADMIN, b.nocost, t('nocost'), setLine(b.nocost.adj, { total_units_needed: 25 }));
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.products SET current_cost = 41.47 WHERE id = '${P.herb}'; COMMIT;`);
    out.nocost = { r, herb: line(b.nocost.herb) };
  }
  return out;
}

function show(label, r) {
  const e = (x) => (x.ok ? 'saved' : `refused ${x.error.slice(0, 60)}`);
  console.log(`[a1] ${label} 1 mason: ${e(r.mason.r)}; Herbicide $${r.mason.herb.cost} (${r.mason.herb.cents}) profit $${r.mason.herb.profit}; order profit $${r.mason.after.total_profit} (was $${r.mason.before.total_profit})`);
  console.log(`[a1] ${label} 2 edited: ${e(r.edited.r)}; Herbicide $${r.edited.herb.cost} profit $${r.edited.herb.profit}`);
  console.log(`[a1] ${label} 3 swap: ${e(r.swap.r)}; swapped $${r.swap.swapped.cost}, new $${r.swap.fresh.cost}`);
  console.log(`[a1] ${label} 4 fake $1.00: ${e(r.fake.r)}; kept $${r.fake.herb.cost}, new $${r.fake.fresh.cost}`);
  console.log(`[a1] ${label} 5 untouched (rep): ${e(r.untouched.r)}; Herbicide $${r.untouched.herb.cost}`);
  console.log(`[a1] ${label} 6 drop: rep ${e(r.drop.rep)} | admin no reason ${e(r.drop.noReason)} | admin reason ${e(r.drop.reason)}; approvals ${JSON.stringify(r.drop.approval)}; Herbicide $${r.drop.herb.cost} at $${r.drop.herb.price}`);
  console.log(`[a1] ${label} 6b approved line saved back unchanged (rep): ${e(r.drop.resave)}`);
  console.log(`[a1] ${label} 10 no catalog cost: ${e(r.nocost.r)}; Herbicide $${r.nocost.herb.cost}`);
  console.log(`[a1] ${label} 7 deliver: ${e(r.deliver.r)}; invoice cost ${r.deliver.invoiced}; re-save ${r.deliver.resave} -> ${r.deliver.resaved}`);
  console.log(`[a1] ${label} 8 commission: $${r.mason.after.commission} (was $${r.mason.before.commission})`);
  console.log(`[a1] ${label} 9 guards: price_order ${r.guards.priced} at $${r.guards.rush.cost}; Cancel Remaining ${r.guards.cancel}, Herbicide $${r.guards.cancelled.cost}; zero-cost line ${e(r.guards.zero)} -> $${r.guards.zeroLine.cost}; zero-cost $40.00 line (rep) ${e(r.guards.zeroRep)}`);
  console.log(`[a1] ${label} 12 pending rush swap: swap at $0 with a $0.01 cost ${e(r.guards.rushSwapped)} (stored $${r.guards.rushSwappedLine.cost}); rep prices it $5.00 ${e(r.guards.rushSwapPriced)} -> $${r.guards.rushSwapFinal.cost} at $${r.guards.rushSwapFinal.price}`);
  console.log(`[a1] ${label} 11 Q-B: $0 line with a 3647 snapshot ${e(r.guards.snapshot)} -> $${r.guards.snapshotLine.cost} (${r.guards.snapshotLine.cents}); pending rush line priced on an edit ${e(r.guards.rushPending)} -> $${r.guards.rushPendingLine.cost} (${r.guards.rushPendingLine.cents})`);
}

/** What every phase shares (new lines, swaps, price_order, bookkeeping, the rep's refusal). */
function assertSame(r, when) {
  assert.deepEqual([r.converted.cost, r.converted.cents], ['36.47', 3647], `${when}: the booking converts at $36.47`);
  assert.equal(r.swap.r.ok, true, `${when}: swap ${r.swap.r.error}`);
  assert.deepEqual([r.swap.swapped.cost, r.swap.swapped.cents, r.swap.fresh.cost, r.swap.fresh.cents], ['12.00', 1200, '3.00', 300],
    `${when}: a swap and a new line take today's cost`);
  assert.equal(r.fake.fresh.cost, '3.00', `${when}: a cost sent for a new line is ignored`);
  assert.match(r.drop.rep.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: the rep's $35.00 needs an admin`);
  assert.doesNotMatch(r.drop.rep.error, /locked_unit_cost_cents/, `${when}: the rep sees no cost`);
  assert.deepEqual(r.drop.s1, r.drop.s0, `${when}: the rep's refusal wrote nothing`);
  assert.deepEqual(r.drop.s2, r.drop.s0, `${when}: the admin's refusal wrote nothing`);
  assert.equal(r.drop.reason.ok, true, `${when}: the admin saves $35.00 with a reason: ${r.drop.reason.error}`);
  assert.equal(r.deliver.resave, 'saved', `${when}: the draft re-saves`);
  assert.equal(r.deliver.resaved, r.deliver.invoiced, `${when}: a note-only re-save keeps the invoiced cost`);
  assert.deepEqual([r.guards.priced, r.guards.rush.cost, r.guards.rush.cents], ['priced', '41.47', 4147], `${when}: price_order takes today's cost (Q2)`);
  assert.deepEqual([r.guards.cancel, r.guards.cancelled.cost, r.guards.cancelled.cents], ['closed', '36.47', 3647], `${when}: Cancel Remaining keeps the cost`);
  assert.equal(r.guards.snapshot.ok, true, `${when}: snapshot edit ${r.guards.snapshot.error}`);
  assert.equal(r.guards.rushSwapped.ok, true, `${when}: the pending $0 swap saves: ${r.guards.rushSwapped.error}`);
  assert.equal(r.guards.rushSwappedLine.cost, '0.01', `${when}: setup - the pending $0 line keeps the caller's $0.01 cost`);
  assert.match(r.guards.rushSwapPriced.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/,
    `${when}: a rep pricing a pending rush line below today's cost needs an admin (desk #2805 MED)`);
  assert.equal(Number(r.guards.rushSwapFinal.price), 0, `${when}: the refused pricing wrote nothing`);
  assert.equal(r.guards.rushPending.ok, true, `${when}: pending rush edit ${r.guards.rushPending.error}`);
  assert.deepEqual([r.guards.rushPendingLine.cost, r.guards.rushPendingLine.cents], ['41.47', 4147],
    `${when}: a rush line waiting for a price takes today's cost when an edit prices it (Q-B exception)`);
  assert.match(r.guards.zeroRep.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: an old zero-cost line filled with today's cost is judged`);
  assert.equal(r.guards.closedOrder, 'fulfilled/0', `${when}: Cancel Remaining closed the order with nothing remaining`);
  assert.deepEqual([r.mason.after.commission_amount, r.mason.after.commission], [r.mason.after.total_profit, r.mason.after.total_profit],
    `${when}: the pending commission (rep 100%) is paid on the order profit`);
  assert.equal(r.guards.zero.ok, true, `${when}: zero-cost edit ${r.guards.zero.error}`);
  assert.deepEqual([r.guards.zeroLine.cost, r.guards.zeroLine.cents], ['41.47', 4147], `${when}: an old zero-cost line takes today's cost`);
}
/** Before A1 (BEFORE and ROLLBACK): every edited line is re-costed to today's $41.47. */
function assertBroken(r, when) {
  assert.equal(r.mason.r.ok, true, `${when}: mason ${r.mason.r.error}`);
  assert.deepEqual([r.mason.herb.cost, r.mason.herb.cents, r.mason.herb.profit], ['41.47', 4147, 35.3], `${when}: the untouched line is re-costed`);
  assert.deepEqual([r.mason.after.total_profit, r.mason.after.commission], [110.3, 110.3], `${when}: profit and commission drop`);
  assert.deepEqual([r.edited.herb.cost, r.edited.herb.profit], ['41.47', 54.36], `${when}: the edited line is re-costed`);
  assert.equal(r.fake.herb.cost, '41.47', `${when}: the kept line is re-costed`);
  assert.match(r.untouched.r.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: the rep's untouched $40.00 line asks for an admin`);
  assert.match(r.drop.noReason.error ?? '', /^BELOW_COST_REASON_REQUIRED:.*"locked_unit_cost_cents": 4147/, `${when}: judged against today's cost`);
  assert.deepEqual(r.drop.approval, [[4147, 3500]], `${when}: approval logged against today's cost`);
  assert.equal(r.deliver.invoiced, 4147, `${when}: the invoice bills the re-costed line`);
  assert.match(r.drop.resave.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: the approved line is judged again on the rep's save`);
  assert.match(r.nocost.r.error ?? '', /^COST_BASIS_REQUIRED:/, `${when}: an unusable catalog cost stops every edit`);
  assert.deepEqual([r.guards.snapshotLine.cost, r.guards.snapshotLine.cents], ['41.47', 4147], `${when}: a $0 line is re-costed despite its snapshot`);
  assertSame(r, when);
}
function assertFixed(r) {
  assert.equal(r.mason.r.ok, true, `mason: ${r.mason.r.error}`);
  assert.deepEqual([r.mason.herb.cost, r.mason.herb.cents, r.mason.herb.profit], ['36.47', 3647, 85.3], 'Mason: the untouched line stays at $36.47');
  assert.deepEqual([r.mason.before.total_profit, r.mason.after.total_profit], [145.3, 160.3], 'order profit: kept line + 25 x $3.00');
  assert.deepEqual([r.mason.before.commission, r.mason.after.commission], [145.3, 160.3], 'the pending commission follows the kept profit');
  assert.equal(r.edited.r.ok, true, `edited: ${r.edited.r.error}`);
  assert.deepEqual([r.edited.herb.cost, r.edited.herb.cents, r.edited.herb.profit, Number(r.edited.herb.price), Number(r.edited.herb.qty)],
    ['36.47', 3647, 114.36, 46, 12], 'the edited line keeps $36.47');
  assert.equal(r.fake.r.ok, true, `fake: ${r.fake.r.error}`);
  assert.deepEqual([r.fake.herb.cost, r.fake.herb.cents], ['36.47', 3647], 'a $1.00 cost sent for a kept line is ignored');
  assert.equal(r.untouched.r.ok, true, `untouched: ${r.untouched.r.error}`);
  assert.equal(r.untouched.herb.cost, '36.47');
  assert.match(r.drop.noReason.error ?? '', /^BELOW_COST_REASON_REQUIRED:.*"locked_unit_cost_cents": 3647/, 'judged against the kept $36.47');
  assert.deepEqual(r.drop.approval, [[3647, 3500]], 'the approval is logged against the kept cost');
  assert.deepEqual([r.drop.herb.cost, Number(r.drop.herb.price)], ['36.47', 35], 'saved at $35.00 on the kept cost');
  assert.equal(r.deliver.invoiced, 3647, 'the invoice line carries the kept $36.47');
  assert.equal(r.drop.resave.ok, true, `an approved line saved back unchanged is not re-judged: ${r.drop.resave.error}`);
  assert.equal(r.nocost.r.ok, true, `a kept line needs no catalog cost: ${r.nocost.r.error}`);
  assert.deepEqual([r.nocost.herb.cost, r.nocost.herb.cents], ['36.47', 3647]);
  assert.deepEqual([r.guards.snapshotLine.cost, r.guards.snapshotLine.cents], ['36.47', 3647],
    'Q-B: a $0 line with a valid 3647 snapshot keeps it, and its dollar cost is set from it');
  assertSame(r, 'AFTER');
}

let appliedHere = false;
try {
  if (!REUSE) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  assert.equal(body(), OLD_BODY, 'the database must start with the 20270315073100 body');
  // The covering chains look for what a staging copy has: a second admin and rep, customers, priced products.
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${SECOND_ADMIN}', 'a1-admin2@example.invalid', '{"full_name":"[A1] Second Admin","role":"admin"}'::jsonb),
    ('${SECOND_REP}', 'a1-rep2@example.invalid', '{"full_name":"[A1] Second Rep","role":"sales_rep"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;`);
  if (scalar(`SELECT count(*) FROM public.products WHERE product_name LIKE '[A1 base]%';`) === '0') {
    asAdmin(`INSERT INTO public.customers (farm_name) VALUES ('[A1 base] Farm 1'), ('[A1 base] Farm 2'), ('[A1 base] Farm 3');`);
    for (const k of ['1', '2']) {
      const id = randomUUID();
      asAdmin(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
          VALUES ('${id}', '[A1 base] Product ${k}', 'gal', 'liquid', 'Gal');
        INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
          VALUES ('${id}', 'Main Warehouse', 1000, 0, 'Gal');`);
      setCost(id, '6.00', `base-${k}-${RUN}`);
    }
  }

  if (RED) {
    const red = runAll('after');
    show('RED (candidate not applied)', red);
    console.log(`[a1] RED chain ${OWN_CHAIN}: ${chain(OWN_CHAIN)}`);
    assertFixed(red);
    throw new Error('RED run passed without the candidate');
  }

  // The registered chains first, on the database as built: without, then with, the candidate.
  const ownBefore = chain(OWN_CHAIN);
  console.log(`[a1] BEFORE chain ${OWN_CHAIN}: ${ownBefore}`);
  assert.match(ownBefore, /SMOKE_FAIL.*\(A\) the untouched line was re-costed/, 'the A1 chain fails before the candidate');
  assert.equal(chain(OWN_CHAIN, { withCandidate: true }), 'pass', 'the A1 chain passes with the candidate');
  const chainsBefore = runCovering('BEFORE');
  const chainsAfter = runCovering('AFTER');
  for (const [n, r] of Object.entries(chainsAfter)) {
    // A chain that already fails without the candidate is reported, not blamed on it.
    if (chainsBefore[n] === 'pass') assert.equal(r, 'pass', `AFTER: ${n} passed before the candidate and fails after it`);
  }

  const before = runAll('before');
  show('BEFORE', before);
  assertBroken(before, 'BEFORE');

  const applied = applyFile(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
  assert.equal(applied.status, 0, applied.output);
  appliedHere = true;
  assert.match(applied.output, /ORDER_EDIT_KEEPS_COST_POSTFLIGHT_OK/);
  assert.equal(body(), NEW_BODY);
  const again = applyFile(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
  assert.notEqual(again.status, 0);
  assert.match(again.output, /ORDER_EDIT_KEEPS_COST_PREFLIGHT/);
  console.log('[a1] candidate applied; a second apply is refused by its preflight');

  const after = runAll('after');
  show('AFTER', after);
  assertFixed(after);
  assert.equal(chain(OWN_CHAIN), 'pass', 'the A1 chain passes after the candidate');
  console.log(`[a1] AFTER chain ${OWN_CHAIN}: pass`);

  const reversed = applyFile(REVERSE);
  assert.equal(reversed.status, 0, reversed.output);
  assert.match(reversed.output, /ORDER_EDIT_KEEPS_COST_REVERSE_OK/);
  appliedHere = false;
  assert.equal(body(), OLD_BODY);
  assert.match(applyFile(REVERSE).output, /ORDER_EDIT_KEEPS_COST_REVERSE_DRIFT/, 'the reverse refuses when A1 is not installed');
  const rolled = runAll('rollback');
  show('ROLLBACK', rolled);
  assertBroken(rolled, 'ROLLBACK');
  assert.match(chain(OWN_CHAIN), /SMOKE_FAIL/, 'the A1 chain fails again after the rollback');
  console.log('[a1] ROLLBACK: the 20270315073100 body is restored; the pre-A1 behaviour reproduces');
  console.log('ORDER_EDIT_KEEPS_COST_PROOF_PASS');
} finally {
  if (REUSE && appliedHere) {
    const undo = applyFile(REVERSE);
    if (undo.status !== 0) console.error(`[a1] cleanup could not reverse the candidate:\n${undo.output}`);
  }
  if (!REUSE) removeContainer();
}
