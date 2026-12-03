#!/usr/bin/env node
/**
 * Regression proof for #2582 on the current schema. Fix Delivery voids the original;
 * New Delivery creates a scheduled replacement, and #2562 normalizes its completion.
 * Run: node scripts/smoke/prove-fix-delivery-tiny-delivered-real-schema.mjs (needs Docker).
 */
import assert from 'node:assert/strict';
import { attempt, asUser, buildContainer, id, removeContainer, seed, seedUsers, USERS } from './undo-paths/harness.mjs';

const { admin } = USERS;
const [customer, product, order, realLine, secondLine] = ['c1', 'b1', 'e1', 'e11', 'e12'].map(id);
const today = "(now() AT TIME ZONE 'America/Chicago')::date";

// Mirror New Delivery's p_items. Only the completion RPC receives actual quantities.
const create = (orderId, key, secondQuantity = 1) => `public.create_delivery_with_items(
    p_order_id => ${orderId}, p_customer_id => '${customer}', p_scheduled_date => ${today},
    p_items => '${JSON.stringify([[realLine, 1], [secondLine, secondQuantity]].map(([line, quantity]) => ({
      order_item_id: line, product_id: product, quantity, unit_size: 'Gal', tote_number: null, notes: null,
    })))}'::jsonb, p_idempotency_key => '${key}')`;
const start = (delivery, key) => `PERFORM public.confirm_delivery(${delivery}, p_idempotency_key => '${key}');`;
const complete = (delivery, key, figures) => `PERFORM public.complete_delivery(
    p_delivery_id => ${delivery}, p_signed_by => 'No proof — recorded by office', p_performed_by => '${admin}',
    p_quantities => ${figures}, p_idempotency_key => '${key}', p_evidence => 'no_proof',
    p_evidence_ref => '[PROVER] office correction', p_record_completion_notice => true);`;

function seedOrder() {
  seed('fix-delivery-tiny-delivered', `
    INSERT INTO public.customers (id, farm_name, account_number)
      VALUES ('${customer}', '[PROVER] Fix Delivery Farm', 'PROVER-FIX-TINY');
    INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
      VALUES ('${product}', '[PROVER] Liquid product', 'Gal', 'liquid', 'Gal');
    DO $price$
    DECLARE pricing jsonb;
    BEGIN
      pricing := public.preview_product_pricing_changes('product_page', NULL,
        jsonb_build_array(jsonb_build_object('product_id', '${product}', 'row_version', 1, 'pricing_mode', 'price_driven',
          'new_cost', '6.00', 'tier1_price', '10.00', 'tier2_price', '10.00', 'tier3_price', '10.00')),
        '${admin}', 'fix-tiny-price-preview');
      PERFORM public.apply_product_pricing_change_set((pricing->>'change_set_id')::uuid,
        pricing->>'request_fingerprint', '${admin}', 'fix-tiny-price-apply');
    END
    $price$;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${product}', 'Main Warehouse', 50, 20, 'Gal');
    INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw)
      VALUES ('${order}', 'PROVER-FIX-TINY-ORDER', '${customer}', 'confirmed', false);
    INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit,
        total_units_needed, total_price, profit, net_margin, quantity_delivered, quantity_remaining, unit_size)
      VALUES ('${realLine}', '${order}', '${product}', '[PROVER] Real line', 10, 6, 2, 20, 8, 40, 0, 2, 'Gal'),
             ('${secondLine}', '${order}', '${product}', '[PROVER] Second line', 10, 6, 2, 20, 8, 40, 0, 2, 'Gal');
  `);
}

function completeOriginal() {
  const result = attempt(admin, `
    ${asUser(`r := ${create(`'${order}'`, 'fix-tiny-original-create')};`)}
    u := (r->>'delivery_id')::uuid;
    ${asUser(start('u', 'fix-tiny-original-start'))}
    ${asUser(complete('u', 'fix-tiny-original-complete', 'NULL'))}
    IF NOT EXISTS (SELECT 1 FROM public.deliveries WHERE id = u AND status = 'completed')
      OR (SELECT count(*) FROM public.invoices WHERE delivery_id = u) <> 1 THEN
      RAISE EXCEPTION 'original delivery was not completed and invoiced';
    END IF;
    v := u::text;
  `, { commit: true });
  assert.match(result, /^ok\|[0-9a-f-]{36}$/, result);
  return result.slice(3);
}

function fixAndReenter(original, figure, secondQuantity = 1) {
  // Each case starts with the same committed original. The probe rolls back the correction
  // after reading its replacement, so the zero control and boundary see identical starting stock.
  const readFigures = figure === null ? '' : `
    SELECT jsonb_object_agg(di.id::text, CASE WHEN di.order_item_id = '${realLine}' THEN 1 ELSE ${figure} END)
      INTO r3 FROM public.delivery_items di WHERE di.delivery_id = u;`;
  const result = attempt(admin, `
    ${asUser(`r := public.preview_fix_delivery('${original}');`)}
    IF r->>'can_fix' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Fix Delivery preview refused the fixture: %', r;
    END IF;
    ${asUser(`r2 := public.fix_delivery('${original}', '[PROVER] wrong amount', r->>'plan_token', 'fix-tiny-undo');`)}
    IF r2->>'order_id' IS DISTINCT FROM '${order}' OR r2->>'success' IS DISTINCT FROM 'true'
      OR NOT EXISTS (SELECT 1 FROM public.deliveries WHERE id = '${original}' AND status = 'voided')
      OR EXISTS (SELECT 1 FROM public.invoices WHERE delivery_id = '${original}' AND deleted_at IS NULL
        AND status NOT IN ('cancelled', 'voided')) THEN
      RAISE EXCEPTION 'Fix Delivery did not void the original and release its invoice for re-entry';
    END IF;

    ${asUser(`r3 := ${create("(r2->>'order_id')::uuid", 'fix-tiny-replacement-create', secondQuantity)};`)}
    u := (r3->>'delivery_id')::uuid;
    IF u = '${original}' OR NOT EXISTS (
      SELECT 1 FROM public.deliveries WHERE id = u AND order_id = '${order}' AND status = 'scheduled'
    ) OR (SELECT count(*) FROM public.delivery_items WHERE delivery_id = u
      AND quantity = CASE WHEN order_item_id = '${realLine}' THEN 1 ELSE ${secondQuantity} END
      AND coalesce(quantity_delivered, 0) = 0) <> 2 THEN
      RAISE EXCEPTION 'New Delivery did not schedule two lines on a fresh delivery for the original order';
    END IF;
    ${asUser(start('u', 'fix-tiny-replacement-start'))}
    ${readFigures}
    ${asUser(complete('u', 'fix-tiny-replacement-complete', figure === null ? 'NULL' : 'r3'))}
    SET CONSTRAINTS ALL IMMEDIATE;

    v := jsonb_build_object(
      'status', (SELECT status FROM public.deliveries WHERE id = u),
      'delivered', (SELECT jsonb_object_agg(order_item_id, quantity_delivered) FROM public.delivery_items WHERE delivery_id = u),
      'remaining', (SELECT jsonb_object_agg(id, quantity_remaining) FROM public.order_items WHERE order_id = '${order}'),
      'remainders', (SELECT jsonb_object_agg(order_item_id, quantity_remaining) FROM public.delivery_remainders
        WHERE original_delivery_id = u AND status = 'pending'),
      'stock', (SELECT jsonb_build_array(quantity_available, quantity_prebooked) FROM public.inventory
        WHERE product_id = '${product}' AND location = 'Main Warehouse'),
      'movements', (SELECT jsonb_agg(jsonb_build_array(transaction_type, quantity) ORDER BY transaction_type, quantity)
        FROM public.inventory_transactions WHERE delivery_id = u),
      'invoiceLines', (SELECT jsonb_agg(jsonb_build_array(ii.order_item_id, ii.quantity, ii.extended_cents) ORDER BY ii.order_item_id)
        FROM public.invoice_items ii JOIN public.invoices i ON i.id = ii.invoice_id WHERE i.delivery_id = u),
      'invoiceTotals', (SELECT jsonb_agg(total_amount_cents ORDER BY total_amount_cents) FROM public.invoices WHERE delivery_id = u)
    )::text;
  `);
  assert.match(result, /^ok\|\{/, `replacement completion with ${figure}: ${result}`);
  return JSON.parse(result.slice(3));
}

try {
  buildContainer();
  seedUsers();
  seedOrder();
  const original = completeOriginal();
  const tiny = fixAndReenter(original, 0.005);
  assert.deepEqual(tiny, {
    status: 'completed',
    delivered: { [realLine]: 1, [secondLine]: 0 },
    remaining: { [realLine]: 1, [secondLine]: 2 },
    remainders: { [secondLine]: 1 },
    stock: [49, 19],
    movements: [['delivered', 1]],
    invoiceLines: [[realLine, 1, 1000]],
    invoiceTotals: [1000],
  });
  assert.deepEqual(fixAndReenter(original, 0), tiny, '0.005 must have the same effects as explicitly entering zero');
  assert.deepEqual(fixAndReenter(original, null, 0.005), { ...tiny, remainders: { [secondLine]: 0.005 } },
    'a replacement scheduled at 0.005 must also deliver zero when completed at its scheduled quantities');
  const boundary = fixAndReenter(original, 0.01);
  assert.equal(boundary.delivered[secondLine], 0.01, 'exactly 0.01 must still count as delivered');
  assert.equal(boundary.remaining[secondLine], 1.99);
  assert.deepEqual(boundary.stock, [48.99, 18.99]);
  assert.deepEqual(boundary.movements, [['delivered', 0.01], ['delivered', 1]]);
  assert.deepEqual(boundary.invoiceLines, [[realLine, 1, 1000], [secondLine, 0.01, 10]]);
  assert.deepEqual(boundary.invoiceTotals, [1010]);
  console.log('FIX_DELIVERY_TINY_DELIVERED_PROOF_PASS (typed 0.005, typed zero, scheduled 0.005, 0.01 boundary)');
} finally {
  removeContainer();
}
