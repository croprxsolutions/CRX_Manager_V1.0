#!/usr/bin/env node
/**
 * Real-schema proof for 20270317100000_bill_rest_whole_order_rounding.sql (audit 2026-11-30 on #2666).
 * Builds the production baseline plus every migration before the candidate (scripts/smoke/undo-paths/harness.mjs,
 * Docker, no network), then runs each case through the real complete_delivery, save_invoice and
 * create_invoice_for_unbilled_delivery as an admin, each in a rolled-back probe. Each case: two or more short
 * deliveries of one order line with fractional pricing, their drafts cancelled, a whole-order invoice (the invoice
 * editor) billing part of the line; then Bill the rest (rest_order) with the cents the screen reads from the view
 * (before: the sum of unbilled_cents; after: the sum of order_rest_cents), from the last delivery and then the first.
 *   audit   2.5 gal for $83.33, delivered 1.0 + 1.5, the whole-order invoice bills 0.5: before the screen asks 6665 and
 *           the server refuses (it drafts 6666) on every try; after both agree on 6666 and the order bills $83.33
 *   three   3 units for $259.33, delivered 1 + 1 + 1, the whole-order invoice bills 1: before 17290 vs 17289; after 17289
 *   even    7 units for $500.01 in 3 + 4, whole-order bills 2 (a control): the same before and after
 * Every existing column keeps its values (unbilled_cents per row is unchanged). A second apply is refused by its
 * preflight; the reverse (scripts/smoke/bill-rest-whole-order-rounding-reverse.sql) restores the view, its grants and
 * the BEFORE results; the candidate re-applies.
 *
 * Run: node scripts/smoke/prove-bill-rest-whole-order-rounding-real-schema.mjs   (needs Docker; never touches live)
 * Reuse a container built up to (not including) the candidate: UNDO_PATHS_CONTAINER=<name> CRX_PROVER_REUSE=1 (left as
 * found: the candidate is reversed again at the end). Prints BILL_REST_ROUNDING_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const REUSE = process.env.CRX_PROVER_REUSE === '1';
process.env.UNDO_PATHS_CONTAINER ||= `crx-brr-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, seed, attempt, asUser, USERS, ROOT, NAME, docker, scalar } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270317100000_bill_rest_whole_order_rounding.sql';
const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
const candidate = lf(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
const reverse = lf(path.join(ROOT, 'scripts', 'smoke', 'bill-rest-whole-order-rounding-reverse.sql'));
const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1'],
  { input: sql, allowFailure: true });
const ADMIN = USERS.admin;
const view = () => scalar(`SELECT md5(pg_get_viewdef('public.delivery_billing_remainders'::regclass)) || ' ' || relacl::text
  FROM pg_class WHERE oid = 'public.delivery_billing_remainders'::regclass;`);

const uid = (n) => `7c7a0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CUST = uid('b2c1'); const PROD = uid('b2d1');
// case -> [order, line, units, total $, unit price $, deliveries [id, units], whole-order units, whole-order unit cents]
const ORDERS = {
  audit: [uid('b2e1'), uid('b2f1'), 2.5, '83.33', '33.33', [[uid('b2b11'), 1.0], [uid('b2b12'), 1.5]], 0.5, 3333],
  three: [uid('b2e2'), uid('b2f2'), 3, '259.33', '86.44', [[uid('b2b21'), 1], [uid('b2b22'), 1], [uid('b2b23'), 1]], 1, 8644],
  even: [uid('b2e3'), uid('b2f3'), 7, '500.01', '71.43', [[uid('b2b31'), 3], [uid('b2b32'), 4]], 2, 7143],
};

function seedAll() {
  seed('brr', `INSERT INTO public.customers (id, farm_name, account_number) VALUES ('${CUST}', '[BRR] Farm', '[BRR]-1');
    INSERT INTO public.products (id, product_name, unit_size, epa_registration, product_form, inventory_unit)
      VALUES ('${PROD}', '[BRR] product', 'Gal', '999999-99992', 'liquid', 'Gal');
    DO $price$ DECLARE v jsonb; BEGIN
      v := public.preview_product_pricing_changes('product_page', NULL,
        jsonb_build_array(jsonb_build_object('product_id', '${PROD}', 'row_version', 1, 'pricing_mode', 'price_driven',
          'new_cost', '20.00', 'tier1_price', '40.00', 'tier2_price', '40.00', 'tier3_price', '40.00')), '${ADMIN}', 'brr-preview');
      PERFORM public.apply_product_pricing_change_set((v->>'change_set_id')::uuid, v->>'request_fingerprint', '${ADMIN}', 'brr-apply');
    END $price$;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${PROD}', 'Main Warehouse', 1000, 0, 'Gal');`);
  for (const [k, [o, l, units, total, ppu, dels]] of Object.entries(ORDERS)) {
    seed(`brr-${k}`, `INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw) VALUES ('${o}', '[BRR] ${k}', '${CUST}', 'confirmed', false);
      INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit,
          total_units_needed, total_price, profit, net_margin, quantity_delivered, quantity_remaining, unit_size)
        VALUES ('${l}', '${o}', '${PROD}', '[BRR] product', ${ppu}, 20, ${units}, ${total}, ${total} - ${units * 20}, 50, 0, ${units}, 'Gal');
      ${dels.map(([d, q], i) => `INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by)
          VALUES ('${d}', '[BRR] ${k}-${i + 1}', '${o}', '${CUST}', CURRENT_DATE, 'scheduled', '${ADMIN}');
        INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
          VALUES ('${d}', '${l}', '${PROD}', ${q}, 0, 'Gal');`).join('\n      ')}`);
  }
}

const complete = (del) => `UPDATE public.deliveries SET status = 'in_progress' WHERE id = '${del}';
  ${asUser(`r := public.complete_delivery(p_delivery_id => '${del}', p_signed_by => 'No proof — recorded by office',
    p_performed_by => '${ADMIN}', p_quantities => NULL, p_idempotency_key => 'brr-c-${del}', p_evidence => 'no_proof',
    p_evidence_ref => '[BRR] fixture');`)}`;
const orderBilled = (o) => `(SELECT COALESCE(sum(ii.extended_cents), 0) || '/' || COALESCE(sum(ii.quantity), 0)::numeric(12,2)
  FROM public.invoice_items ii JOIN public.invoices i ON i.id = ii.invoice_id
  WHERE i.order_id = '${o}' AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled'))`;
// Bill the rest as the screen sends it: the scope it showed and the cents and units it read (n, t2).
const billRest = (del, key) => `BEGIN
    ${asUser(`r := public.create_invoice_for_unbilled_delivery(p_delivery_id => '${del}', p_performed_by => '${ADMIN}',
      p_idempotency_key => 'brr-b-${key}', p_expected_scope => 'rest_order', p_expected_cents => n, p_expected_units => t2::numeric);`)}
    t := 'drafted ' || (r->>'total_cents');
  EXCEPTION WHEN OTHERS THEN t := 'refused: ' || left(SQLERRM, 22); END;`;

/** `col`: the view column the screen sums for a whole-order rest. */
const probe = (k, col) => {
  const [o, l, , , , dels, wq, wc] = ORDERS[k];
  return `${dels.map(([d]) => complete(d)).join('\n')}
    UPDATE public.invoices SET status = 'cancelled' WHERE order_id = '${o}' AND delivery_id IS NOT NULL;
    ${asUser(`u := public.save_invoice(jsonb_build_object('order_id', '${o}', 'customer_id', '${CUST}', 'invoice_type', 'chemical_sale'),
      jsonb_build_array(jsonb_build_object('order_item_id', '${l}', 'product_id', '${PROD}', 'description', '[BRR] product',
        'quantity', ${wq}, 'unit_price_cents', ${wc}, 'extended_cents', round(${wq} * ${wc}), 'cost_cents', 2000, 'unit_size', 'Gal')), 'brr-w-${k}');`)}
    -- What the screen reads (signed in, row policies on): the order's short rows.
    ${asUser(`SELECT sum(${col})::bigint, sum(unbilled_qty)::text, string_agg(unbilled_cents::text, '+' ORDER BY delivery_id)
      INTO n, t2, f0 FROM public.delivery_billing_remainders WHERE order_id = '${o}' AND unbilled_qty > 0;`)}
    v := 'rows=' || f0 || ' screen=' || n;
    ${billRest(dels.at(-1)[0], `${k}-1`)} v := v || ' | last: ' || t;
    ${billRest(dels[0][0], `${k}-2`)} v := v || ' | first: ' || t || ' | billed=' || ${orderBilled(o)};`;
};
const probeAll = (label, col) => {
  console.log(`${label}:`);
  return Object.fromEntries(Object.keys(ORDERS).map((k) => {
    const out = attempt(ADMIN, probe(k, col));
    console.log(`  ${k}: ${out}`);
    return [k, out];
  }));
};

const REFUSED = 'refused: UNBILLED_SCOPE_CHANGED';
const BEFORE = {
  audit: `ok|rows=1666+4999 screen=6665 | last: ${REFUSED} | first: ${REFUSED} | billed=1667/0.50`,
  // Delivery 1's unit is the one the whole-order invoice billed, so it has no rest of its own to offer.
  three: `ok|rows=8645+8645 screen=17290 | last: ${REFUSED} | first: refused: This delivery already  | billed=8644/1.00`,
  even: 'ok|rows=7143+28572 screen=35715 | last: drafted 35715 | first: refused: This delivery already  | billed=50001/7.00',
};
const AFTER = {
  audit: 'ok|rows=1666+4999 screen=6666 | last: drafted 6666 | first: refused: This delivery already  | billed=8333/2.50',
  three: 'ok|rows=8645+8645 screen=17289 | last: drafted 17289 | first: refused: This delivery already  | billed=25933/3.00',
  even: BEFORE.even,
};

let appliedHere = false;  // reverse in `finally` only what this run installed
try {
  if (!REUSE) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  seedAll();
  const oldView = view();
  assert.match(oldView, /^948017ba81ca71028d29b7d0883ec8f8 /, 'the database must start without the candidate');

  // Staging's screens sum unbilled_cents (the only cents column).
  const before = probeAll('BEFORE (screen sums unbilled_cents)', 'unbilled_cents');
  assert.deepEqual(before, BEFORE, 'BEFORE: the rounding cent must refuse Bill the rest on every try');

  const once = run(candidate);
  assert.equal(once.status, 0, `${once.stdout}${once.stderr}`);
  appliedHere = true;
  assert.match(once.stderr, /BILL_REST_ROUNDING_POSTFLIGHT_OK/);
  assert.match(run(candidate).stderr, /BILL_REST_ROUNDING_PREFLIGHT/, 'a second apply must be refused');
  const newView = view();
  assert.equal(newView.split(' ')[1], oldView.split(' ')[1], 'grants unchanged');
  console.log('[brr] candidate applied; a second apply is refused by its preflight');

  const after = probeAll('AFTER (screen sums order_rest_cents)', 'order_rest_cents');
  assert.deepEqual(after, AFTER, 'AFTER: the screen and the server must agree, and the order bills to the cent');
  // A per-delivery rest still reads unbilled_cents, unchanged row for row (the rows= part above), and an old screen
  // summing unbilled_cents is still refused rather than billed wrong.
  assert.deepEqual(probeAll('AFTER (old screen still sums unbilled_cents)', 'unbilled_cents'), BEFORE);

  const back = run(reverse);
  assert.equal(back.status, 0, `${back.stdout}${back.stderr}`);
  assert.match(back.stderr, /BILL_REST_ROUNDING_REVERSE_OK/);
  appliedHere = false;
  assert.equal(view(), oldView, 'the reverse restores the 20270311010000 view and its grants');
  assert.match(run(reverse).stderr, /BILL_REST_ROUNDING_REVERSE_DRIFT/, 'the reverse refuses when the candidate is not installed');
  assert.deepEqual(probeAll('ROLLBACK', 'unbilled_cents'), BEFORE);
  const again = run(candidate);
  assert.match(again.stderr, /BILL_REST_ROUNDING_POSTFLIGHT_OK/, 'the candidate re-applies after the reverse');
  appliedHere = true;
  assert.equal(view(), newView);
  if (REUSE) { assert.equal(run(reverse).status, 0, 'leave a reused container as found'); appliedHere = false; }
  console.log('BILL_REST_ROUNDING_PROOF_PASS');
} finally {
  // A failed run must not leave a kept container on the candidate.
  if (REUSE && appliedHere) {
    const undo = run(reverse);
    if (undo.status !== 0) console.error(`[brr] cleanup could not reverse the candidate:\n${undo.stdout}${undo.stderr}`);
  }
  if (!REUSE) removeContainer();
}
