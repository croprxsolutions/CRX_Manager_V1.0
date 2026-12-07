#!/usr/bin/env node
/**
 * #2179 and #2273, on the real schema in a disposable, network-disabled Docker container.
 * Run: node scripts/smoke/prove-followup-delivery-remainders-real-schema.mjs
 * Scenarios roll back their writes except for the shared setup and the two-session fixture.
 * The script prints FOLLOWUP_DELIVERY_REMAINDERS_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

// The shared harness reads the name on import. Always create a fresh container.
process.env.UNDO_PATHS_CONTAINER = `crx-followup-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, psql, scalar, asUser, attempt, refuse, USERS, ROOT, NAME } =
  await import('./undo-paths/harness.mjs');
const CANDIDATE = '20270419120000_restore_followup_delivery_remainders.sql';
const { admin: ADMIN, driver: DRIVER } = USERS;
const CUSTOMER = randomUUID();
const PRODUCT = randomUUID();
const OLD_PRODUCT = randomUUID();
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
const followupId = "(r->>'delivery_id')::uuid";
const replacementId = "(r2->>'delivery_id')::uuid";

function seedProduct() {
  psql(`BEGIN;
    ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${PRODUCT}', '[PROVER] Follow-up product', 'Gal', 3, 10, 'Gal', 'liquid'),
             ('${OLD_PRODUCT}', '[PROVER] Former product', 'Gal', 3, 10, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.customers (id, farm_name) VALUES ('${CUSTOMER}', '[PROVER] Follow-up farm');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${PRODUCT}', 'Main Warehouse', 200, 100, 'Gal');
    COMMIT;`);
}

function fixture(tag, lineCount = 1, ordered = 10, loadQuantity = ordered) {
  const order = randomUUID();
  const origin = randomUUID();
  const lines = Array.from({ length: lineCount }, () => randomUUID());
  const seed = `
    INSERT INTO public.orders (id, order_number, customer_id, status)
      VALUES ('${order}', 'PROOF-FU-${tag}', '${CUSTOMER}', 'confirmed');
    INSERT INTO public.order_items (id, order_id, product_id, product_name, unit_size,
      total_units_needed, quantity_delivered, quantity_remaining, price_per_unit, cost_per_unit)
      VALUES ${lines.map((id) => `('${id}', '${order}', '${PRODUCT}', '[PROVER] Follow-up product', 'Gal', ${ordered}, 0, ${ordered}, 10, 3)`).join(', ')};
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, status,
      scheduled_date, assigned_driver, created_by, is_quick_delivery)
      VALUES ('${origin}', 'PROOF-FU-ORIGIN-${tag}', '${order}', '${CUSTOMER}', 'scheduled', ${TODAY}, '${DRIVER}', '${ADMIN}', false);
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
      VALUES ${lines.map((id) => `('${origin}', '${id}', '${PRODUCT}', ${loadQuantity}, 'Gal')`).join(', ')};`;
  return { order, origin: `'${origin}'::uuid`, lines, seed };
}

const createFollowup = (origin, key) => `public.create_followup_delivery(${origin}, ${TODAY}, '${ADMIN}', '${key}')`;
const loadItem = (line, quantity) =>
  `jsonb_build_object('order_item_id', '${line}', 'product_id', '${PRODUCT}', 'quantity', ${quantity}, 'unit_size', 'Gal')`;
const createLoad = (order, line, quantity, key) => `public.create_delivery_with_items('${order}', '${CUSTOMER}', ${TODAY},
  jsonb_build_array(${loadItem(line, quantity)}), NULL, '${DRIVER}', NULL, NULL, '${key}')`;
const cancel = (delivery, key) => asUser(`r3 := public.cancel_delivery(${delivery}, 'Prover cancellation', '${ADMIN}', '${key}');`);
const voidDelivery = (delivery, key) => asUser(`r3 := public.void_delivery(${delivery}, 'Prover reversal', '${ADMIN}', '${key}');`);
const editLoad = (delivery, line, quantity, key) => asUser(`r3 := public.edit_delivery(
  p_delivery_id => ${delivery}, p_items => jsonb_build_array(${loadItem(line, quantity)}),
  p_performed_by => '${ADMIN}', p_idempotency_key => '${key}');`);

function complete(delivery, quantity, key) {
  let quantities = 'NULL';
  if (quantity !== null) {
    const figure = typeof quantity === 'number' ? quantity :
      `CASE order_item_id ${Object.entries(quantity).map(([line, n]) => `WHEN '${line}'::uuid THEN ${n}`).join(' ')} ELSE quantity END`;
    quantities = `(SELECT jsonb_object_agg(id::text, ${figure}) FROM public.delivery_items WHERE delivery_id = ${delivery})`;
  }
  return asUser(`r3 := public.start_and_complete_delivery(
    p_delivery_id => ${delivery}, p_signed_by => 'No proof — recorded by office', p_delivered_on => ${TODAY},
    p_performed_by => '${ADMIN}', p_quantities => ${quantities}, p_idempotency_key => '${key}',
    p_evidence => 'no_proof', p_evidence_ref => '[PROVER] Follow-up remainders');`);
}

function expect(condition, message) {
  return `IF (${condition}) IS NOT TRUE THEN RAISE EXCEPTION '${message}'; END IF;`;
}

function pending(order, source, count, quantity) {
  // The Delivery Remainders page reads this same table as an authenticated user.
  return `
    ${asUser(`SELECT count(*) = ${count} AND COALESCE(sum(quantity_remaining), 0) = ${quantity}
      INTO v FROM public.delivery_remainders WHERE status = 'pending' AND order_id = '${order}'
        ${source ? `AND original_delivery_id = ${source}` : ''};`)}
    ${expect("v = 'true'", `expected ${count} pending queue rows totaling ${quantity}`)}`;
}

function remainderStatus(source, line, status, link = 'NULL') {
  return expect(`(SELECT count(*) = 1 FROM public.delivery_remainders
    WHERE original_delivery_id = ${source} AND order_item_id = '${line}'
      AND status = '${status}' AND followup_delivery_id IS NOT DISTINCT FROM ${link})`,
  `expected one ${status} remainder with the expected link`);
}

// Two pending rows on one line can both feed one load (row order follows random ids), so check the total.
function scheduledTotal(source, line, link, quantity) {
  return expect(`(SELECT count(*) >= 1 AND sum(quantity_remaining) = ${quantity} FROM public.delivery_remainders
    WHERE original_delivery_id = ${source} AND order_item_id = '${line}'
      AND status = 'scheduled' AND followup_delivery_id = ${link})`,
  `expected ${quantity} scheduled on the replacement for this line`);
}

function items(delivery, count, line, quantity) {
  return expect(`(SELECT count(*) = ${count}
      AND COALESCE(sum(quantity) FILTER (WHERE order_item_id = '${line}'), 0) = ${quantity}
    FROM public.delivery_items WHERE delivery_id = ${delivery})`,
  `expected ${count} load items with ${quantity} on chosen order line`);
}

function replacement({ order, origin, lines }, quantity, key, left = [0, 0]) {
  const call = createFollowup(origin, key);
  return `
    ${asUser(`r2 := ${call};`)}
    ${expect(`${replacementId} <> ${followupId}`, 'replacement reused the reversed delivery')}
    ${items(replacementId, 1, lines[0], quantity)}
    ${asUser(`r3 := ${call};`)}
    ${expect('r2 = r3', 'same-key replacement did not replay the original receipt')}
    ${refuse(`r3 := ${createFollowup(origin, key + '-second')};`)}
    ${expect("t = 'NO_PENDING_REMAINDERS'", 'second request could schedule a duplicate replacement')}
    ${expect(`(SELECT count(*) = 1 FROM public.deliveries
      WHERE order_id = '${order}' AND status IN ('scheduled', 'in_progress'))`, 'expected exactly one active replacement')}
    ${pending(order, null, ...left)}`;
}

let keepGoingFailures = 0;
function check(name, sql) {
  const result = attempt(ADMIN, `${sql}\nv := 'pass';`);
  // Diagnosis only: list every failing case, then still fail before the pass line.
  if (process.env.PROVER_KEEP_GOING && result !== 'ok|pass') { console.log(`[followup] FAIL ${name}: ${result}`); keepGoingFailures += 1; return; }
  assert.equal(result, 'ok|pass', `${name}: ${result}`);
  console.log(`[followup] PASS ${name}`);
}

function scheduledCancel(before = false) {
  const data = fixture(before ? 'red-cancel' : 'cancel');
  const { order, origin, lines, seed } = data;
  check(before ? 'baseline leaves the cancelled follow-up scheduled in the queue' : 'cancel reopens exactly 4 and allows one replacement', `
    ${seed}
    ${complete(origin, 6, 'cancel-original')}
    ${asUser(`r := ${createFollowup(origin, 'cancel-followup')};`)}
    ${cancel(followupId, 'cancel-reverse')}
    ${expect(`(SELECT status = 'cancelled' FROM public.deliveries WHERE id = ${followupId})`, 'follow-up was not cancelled')}
    ${expect(`(SELECT quantity_remaining = 4 FROM public.order_items WHERE id = '${lines[0]}')`, 'cancel changed what the order owes')}
    ${before ? expect(`(SELECT status = 'scheduled' AND followup_delivery_id = ${followupId}
      FROM public.delivery_remainders WHERE original_delivery_id = ${origin})`, 'baseline cancellation gap did not reproduce')
      : `
        ${pending(order, origin, 1, 4)}
        f0 := r3::text;
        ${replacement(data, 4, 'cancel-replacement')}
        ${cancel(followupId, 'cancel-reverse')}
        ${expect('r3::text = f0', 'same-key cancel did not replay the original receipt')}
        ${pending(order, null, 0, 0)}
        ${remainderStatus(origin, lines[0], 'scheduled', replacementId)}
      `}`);
}

function completedVoid({ before = false, partial = false, successorScheduled = false } = {}) {
  const scenario = successorScheduled ? 'scheduled-successor' : partial ? 'pending-successor' : 'void';
  const tag = before ? 'red-' + scenario : scenario;
  const data = fixture(tag);
  const { order, origin, lines, seed } = data;
  check(tag, `
    ${seed}
    ${complete(origin, 6, tag + '-original')}
    ${asUser(`r := ${createFollowup(origin, tag + '-followup')};`)}
    ${complete(followupId, partial ? 2 : null, tag + '-complete')}
    ${pending(order, followupId, partial ? 1 : 0, partial ? 2 : 0)}
    ${successorScheduled ? asUser(`u := (${createFollowup(followupId, tag + '-successor')}->>'delivery_id')::uuid;`) : ''}
    ${!before && successorScheduled ? `
      ${refuse(`r3 := public.void_delivery(${followupId}, 'Prover reversal', '${ADMIN}', '${tag}-reverse');`)}
      ${expect("t LIKE 'FOLLOWUP_STILL_OPEN%'", 'voided an older trip while a newer follow-up was live')}
      ${expect(`(SELECT status = 'completed' FROM public.deliveries WHERE id = ${followupId})`, 'refused void changed the delivery')}
    ` : `
      ${voidDelivery(followupId, tag + '-reverse')}
      ${expect(`(SELECT status = 'voided' FROM public.deliveries WHERE id = ${followupId})`, 'follow-up was not voided')}
      ${expect(`(SELECT quantity_remaining = 4 FROM public.order_items WHERE id = '${lines[0]}')`, 'void did not restore the order quantity')}
    `}
    ${before ? `
      ${remainderStatus(origin, lines[0], 'fulfilled', followupId)}
      ${pending(order, null, 0, 0)}
      ${partial ? expect(`NOT EXISTS (SELECT 1 FROM public.delivery_remainders
        WHERE original_delivery_id = ${followupId})`, 'baseline did not delete the partial shortfall or successor link') : ''}
      ${successorScheduled ? `
        ${items('u', 1, lines[0], 2)}
        ${cancel('u', tag + '-cancel-successor')}
        ${pending(order, null, 0, 0)}
      ` : ''}
    ` : successorScheduled ? '' : partial ? pending(order, null, 2, 6) : pending(order, null, 1, 4)}
    ${!before && !successorScheduled ? `
      f0 := r3::text;
      ${replacement(data, 4, tag + '-replacement', partial ? [1, 2] : [0, 0])}
      ${voidDelivery(followupId, tag + '-reverse')}
      ${expect('r3::text = f0', 'same-key void did not replay the original receipt')}
      ${expect(`(SELECT quantity_remaining = 4 FROM public.order_items WHERE id = '${lines[0]}')`,
        'same-key void changed the order quantity twice')}
      ${partial ? pending(order, null, 1, 2) : pending(order, null, 0, 0)}
      ${partial ? scheduledTotal(origin, lines[0], replacementId, 4) : remainderStatus(origin, lines[0], 'scheduled', replacementId)}
    ` : ''}
    ${!before && successorScheduled ? `
      ${items('u', 1, lines[0], 2)}
      ${expect(`(SELECT status = 'scheduled' FROM public.deliveries WHERE id = u)`, 'newer successor was touched')}
      ${cancel('u', tag + '-cancel-successor')}
      ${pending(order, followupId, 1, 2)}
      ${voidDelivery(followupId, tag + '-reverse-after-successor')}
      ${expect(`(SELECT quantity_remaining = 4 FROM public.order_items WHERE id = '${lines[0]}')`, 'void did not restore the order quantity')}
      ${pending(order, origin, 2, 6)}
      ${pending(order, null, 2, 6)}
    ` : ''}`);
}

function zeroOwed(isVoid, before = false) {
  const tag = `${before ? 'red-' : ''}zero-${isVoid ? 'void' : 'cancel'}`;
  const { order, origin, lines: [lineA, lineB], seed } = fixture(tag, 2);
  check(tag, `
    ${seed}
    ${complete(origin, 6, tag + '-original')}
    ${asUser(`r := ${createFollowup(origin, tag + '-followup')};`)}
    ${isVoid ? `
      ${complete(followupId, { [lineA]: 0, [lineB]: 2 }, tag + '-complete')}
      ${asUser(`r2 := public.cancel_order_with_notice('${order}', '${ADMIN}', '${tag}-close');`)}
      ${expect(`(SELECT quantity_remaining = 0 FROM public.order_items WHERE id = '${lineA}')`,
        'Cancel Remaining did not close the undelivered line')}
      ${voidDelivery(followupId, tag + '-reverse')}
    ` : `
      ${editLoad(followupId, lineB, 4, tag + '-edit')}
      ${asUser(`u := (${createLoad(order, lineA, 4, tag + '-other')}->>'delivery_id')::uuid;`)}
      ${complete('u', null, tag + '-other-complete')}
      ${cancel(followupId, tag + '-reverse')}
    `}
    ${expect(`(SELECT quantity_remaining = 0 FROM public.order_items WHERE id = '${lineA}')`, 'order line still owed something in zero-owed fixture')}
    ${before ? `
      ${remainderStatus(origin, lineA, isVoid ? 'fulfilled' : 'scheduled', followupId)}
      ${remainderStatus(origin, lineB, isVoid ? 'fulfilled' : 'scheduled', followupId)}
      ${pending(order, null, 0, 0)}
    ` : `
      ${remainderStatus(origin, lineA, 'pending')}
      ${pending(order, null, 2, 8)}
      ${asUser(`r2 := ${createFollowup(origin, tag + '-replacement')};`)}
      ${items(replacementId, 1, lineB, isVoid ? 2 : 4)}
      ${pending(order, origin, isVoid ? 2 : 1, isVoid ? 6 : 4)}
    `}`);
}

function differentLine({ before = false, covered = 4 } = {}) {
  const tag = before ? 'red-stale' : `stale-${covered}`;
  const { order, origin, lines, seed } = fixture(tag, 2);
  const [lineA, lineB] = lines;
  check(tag, `
    ${seed}
    ${complete(origin, 6, tag + '-original')}
    ${pending(order, origin, 2, 8)}
    ${asUser(`u := (${createLoad(order, lineA, covered, tag + '-cover')}->>'delivery_id')::uuid;`)}
    ${before ? `
      ${refuse(`r := ${createFollowup(origin, tag + '-followup')};`)}
      ${expect("t LIKE 'DELIVERY_OVER_ORDER:%'", 'baseline F05 refusal did not reproduce')}
    ` : `
      ${asUser(`r := ${createFollowup(origin, tag + '-followup')};`)}
      ${items(followupId, covered === 4 ? 1 : 2, lineB, 4)}
      ${items(followupId, covered === 4 ? 1 : 2, lineA, 4 - covered)}
      ${items('u', 1, lineA, covered)}
      ${pending(order, origin, 1, covered)}
      ${refuse(`r2 := ${createLoad(order, lineA, 1, tag + '-overage')};`)}
      ${expect("t LIKE 'ITEM_OVER_REMAINING_INCL_ACTIVE:%' OR t LIKE 'DELIVERY_OVER_ORDER:%'", 'the real same-line F05 overage was accepted')}
      ${expect(`(SELECT count(*) = 2 FROM public.deliveries WHERE order_id = '${order}' AND status = 'scheduled')`, 'refused overage created a delivery')}
      ${cancel('u', tag + '-cancel-cover')}
      ${pending(order, origin, 1, covered)}
      ${asUser(`r2 := ${createFollowup(origin, tag + '-after-cover')};`)}
      ${items(replacementId, 1, lineA, covered)}
      ${pending(order, null, 0, 0)}
    `}`);
}

function staleEarlierRemainder(before = false) {
  const { order, origin, lines: [line], seed } = fixture(before ? 'red-stale-earlier' : 'stale-earlier', 1, 100);
  check(before ? 'baseline leaves the stale 40 pending and the still-owed 20 stuck' : 'cancel restores 20 on D2 and leaves the 40 on D1 listed', `
    ${seed}
    ${complete(origin, 60, 'earlier-first-completion')}
    ${pending(order, origin, 1, 40)}
    ${asUser(`u := (${createLoad(order, line, 40, 'earlier-ordinary-load')}->>'delivery_id')::uuid;`)}
    ${complete('u', 20, 'earlier-second-completion')}
    ${pending(order, origin, 1, 40)}
    ${pending(order, 'u', 1, 20)}
    ${asUser(`r := ${createFollowup('u', 'earlier-followup')};`)}
    ${items(followupId, 1, line, 20)}
    ${cancel(followupId, 'earlier-cancel')}
    ${expect(`(SELECT quantity_remaining = 20 FROM public.order_items WHERE id = '${line}')`, 'expected 20 still owed')}
    ${before ? `
      ${pending(order, null, 1, 40)}
      ${remainderStatus('u', line, 'scheduled', followupId)}
      ${refuse(`r2 := ${createFollowup(origin, 'earlier-stale-replacement')};`)}
      ${expect("t LIKE 'DELIVERY_OVER_ORDER:%'", 'baseline stale 40 did not hit F05')}
    ` : `
      ${pending(order, null, 2, 60)}
      ${pending(order, 'u', 1, 20)}
      ${remainderStatus(origin, line, 'pending')}
      ${asUser(`r2 := ${createFollowup('u', 'earlier-replacement')};`)}
      ${items(replacementId, 1, line, 20)}
      ${pending(order, origin, 1, 40)}
    `}
  `);
}

function repeatedLine(before = false) {
  const { order, origin, lines: [line], seed } = fixture(before ? 'red-repeated-line' : 'repeated-line');
  const followup = createFollowup(origin, 'repeated-followup');
  check(before ? 'baseline tries to insert a second load item for the same line' : 'two remainder rows share one load item and both reopen after cancellation', `
    ${seed}
    ${complete(origin, 6, 'repeated-original')}
    -- Model historical duplicates. Both rows point to the same real order line.
    UPDATE public.delivery_remainders SET quantity_remaining = 3 WHERE original_delivery_id = ${origin};
    INSERT INTO public.delivery_remainders
      (original_delivery_id, order_id, order_item_id, customer_id, product_id, quantity_remaining, unit_size)
    VALUES (${origin}, '${order}', '${line}', '${CUSTOMER}', '${PRODUCT}', 3, 'Gal');
    ${before ? `
      ${refuse(`r := ${followup};`)}
      ${expect("t LIKE 'DELIVERY_LINE_DUPLICATE:%'", 'baseline duplicate rows did not hit the one-item-per-line guard')}
      ${pending(order, origin, 2, 6)}
    ` : `
      ${asUser(`r := ${followup};`)}
      ${items(followupId, 1, line, 4)}
      ${expect(`(r->>'item_count')::int = 1`, 'receipt counted remainder rows instead of delivery items')}
      ${expect(`(SELECT array_agg(quantity_remaining ORDER BY quantity_remaining) = ARRAY[1, 3]::numeric[]
        FROM public.delivery_remainders WHERE followup_delivery_id = ${followupId} AND status = 'scheduled')`,
        'scheduled rows did not share the available capacity')}
      ${editLoad(followupId, line, 1, 'repeated-edit')}
      ${asUser(`u := (${createLoad(order, line, 3, 'repeated-cover')}->>'delivery_id')::uuid;`)}
      ${cancel(followupId, 'repeated-cancel')}
      ${pending(order, origin, 3, 6)}
      ${expect(`(SELECT count(*) = 3 FROM public.delivery_remainders
        WHERE original_delivery_id = ${origin} AND status = 'pending' AND followup_delivery_id IS NULL)`,
        'cancel left a follow-up link on a reopened row')}
    `}
  `);
}

function temporarilyCoveredRemainder(before = false) {
  const tag = before ? 'red-temporary-cover' : 'temporary-cover';
  const { order, origin, lines: [line], seed } = fixture(tag, 1, 10, 5);
  const afterCancel = before ? `
    ${remainderStatus(origin, line, 'scheduled', followupId)}
    ${pending(order, null, 1, 2)}
  ` : `
    ${pending(order, origin, 1, 2)}
    ${pending(order, 'u', 1, 2)}
    ${pending(order, null, 2, 4)}
  `;
  check(before ? 'baseline loses half the queue after both loads are cancelled' : 'both shortfalls survive cancellation while an ordinary load covers one', `
    ${seed}
    ${complete(origin, 3, tag + '-first-completion')}
    ${asUser(`u := (${createLoad(order, line, 5, tag + '-second-load')}->>'delivery_id')::uuid;`)}
    ${complete('u', 3, tag + '-second-completion')}
    ${pending(order, origin, 1, 2)}
    ${pending(order, 'u', 1, 2)}
    ${asUser(`r := ${createFollowup(origin, tag + '-followup')};`)}
    ${items(followupId, 1, line, 2)}
    ${asUser(`r2 := ${createLoad(order, line, 2, tag + '-cover')};`)}
    ${cancel(followupId, tag + '-cancel-followup')}
    ${afterCancel}
    ${cancel(replacementId, tag + '-cancel-cover')}
    ${expect(`(SELECT quantity_remaining = 4 FROM public.order_items WHERE id = '${line}')`, 'expected 4 still owed')}
    ${afterCancel}
  `);
}

function oldestPendingFirst() {
  const { order, origin, lines: [line], seed } = fixture('oldest-pending');
  const [older, newer] = [randomUUID(), randomUUID()].sort().reverse();
  check('cancelling a follow-up never shrinks or cancels other pending rows on the line', `
    ${seed}
    ${complete(origin, 6, 'oldest-original')}
    UPDATE public.delivery_remainders SET quantity_remaining = 2 WHERE original_delivery_id = ${origin};
    ${asUser(`r := ${createFollowup(origin, 'oldest-followup')};`)}
    INSERT INTO public.delivery_remainders
      (id, original_delivery_id, order_id, order_item_id, customer_id, product_id, quantity_remaining, unit_size, created_at)
    VALUES ('${newer}', ${origin}, '${order}', '${line}', '${CUSTOMER}', '${PRODUCT}', 2, 'Gal', now()),
           ('${older}', ${origin}, '${order}', '${line}', '${CUSTOMER}', '${PRODUCT}', 2, 'Gal', now() - interval '1 day');
    ${cancel(followupId, 'oldest-cancel')}
    ${pending(order, origin, 3, 6)}
    ${expect(`(SELECT count(*) = 2 FROM public.delivery_remainders
      WHERE id IN ('${older}', '${newer}') AND status = 'pending' AND quantity_remaining = 2)`,
      'reversal shrank or cancelled another pending row')}
  `);
}

function allUnavailable() {
  const { order, origin, lines: [lineA, lineB], seed } = fixture('all-unavailable', 2);
  check('all unavailable rows refuse without creating a load or committing queue changes', `
    ${seed}
    ${complete(origin, 6, 'all-original')}
    ${asUser(`u := (${createLoad(order, lineA, 4, 'all-supply')}->>'delivery_id')::uuid;`)}
    ${complete('u', null, 'all-supply-complete')}
    ${asUser(`u := (${createLoad(order, lineB, 4, 'all-cover')}->>'delivery_id')::uuid;`)}
    ${refuse(`r := ${createFollowup(origin, 'all-followup')};`)}
    ${expect("t = 'NO_PENDING_REMAINDERS'", 'all unavailable rows failed with the wrong error')}
    ${pending(order, origin, 2, 8)}
    ${expect(`(SELECT count(*) = 3 FROM public.deliveries WHERE order_id = '${order}')`, 'failed schedule wrote a delivery')}
    ${complete('u', null, 'all-cover-complete')}
    ${refuse(`r := ${createFollowup(origin, 'all-stale-followup')};`)}
    ${expect("t = 'NO_PENDING_REMAINDERS'", 'all stale rows failed with the wrong error')}
    ${pending(order, origin, 2, 8)}
    ${expect(`(SELECT count(*) = 3 FROM public.deliveries WHERE order_id = '${order}')`, 'all-stale schedule wrote a delivery')}
  `);
}

function changedProduct(before = false) {
  const { order, origin, lines: [lineA, lineB, lineC], seed } = fixture(before ? 'red-changed-product' : 'changed-product', 3);
  const followup = createFollowup(origin, 'product-followup');
  check(before ? 'baseline product mismatch blocks the whole follow-up' : 'product mismatch is cancelled by a successful schedule and by reversal', `
    ${seed}
    ${complete(origin, 6, 'product-original')}
    -- Model a historical remainder whose product no longer matches the line.
    UPDATE public.delivery_remainders SET product_id = '${OLD_PRODUCT}'
      WHERE original_delivery_id = ${origin} AND order_item_id = '${lineA}';
    ${before ? `
      ${refuse(`r := ${followup};`)}
      ${expect("t LIKE 'DELIVERY_LINE_PRODUCT_MISMATCH:%'", 'baseline did not refuse the mismatched product')}
      ${pending(order, origin, 3, 12)}
    ` : `
      ${asUser(`r := ${followup};`)}
      ${items(followupId, 2, lineA, 0)}
      ${remainderStatus(origin, lineA, 'cancelled')}
      UPDATE public.delivery_remainders SET product_id = '${OLD_PRODUCT}'
        WHERE followup_delivery_id = ${followupId} AND order_item_id = '${lineB}';
      ${cancel(followupId, 'product-cancel')}
      ${remainderStatus(origin, lineB, 'cancelled', followupId)}
      ${remainderStatus(origin, lineC, 'pending')}
      ${pending(order, null, 1, 4)}
    `}
  `);
}

function tinyAvailable(before = false) {
  const { order, origin, lines: [lineA, lineB], seed } = fixture(before ? 'red-tiny-available' : 'tiny-available', 2);
  const followup = createFollowup(origin, 'tiny-followup');
  check(before ? 'baseline tries to schedule the full row when only 0.005 is available' : 'capacity below 0.01 creates no load item, and a cancelled follow-up stays listed when unsure', `
    ${seed}
    ${complete(origin, 6, 'tiny-original')}
    ${asUser(`u := (${createLoad(order, lineA, 3.995, 'tiny-cover')}->>'delivery_id')::uuid;`)}
    ${before ? `
      ${refuse(`r := ${followup};`)}
      ${expect("t LIKE 'DELIVERY_OVER_ORDER:%'", 'baseline tiny capacity did not hit F05')}
      ${pending(order, origin, 2, 8)}
    ` : `
      ${asUser(`r := ${followup};`)}
      ${items(followupId, 1, lineB, 4)}
      ${pending(order, origin, 1, 4)}
      ${cancel('u', 'tiny-uncover')}
      ${asUser(`r2 := ${createFollowup(origin, 'tiny-second-followup')};`)}
      ${items(replacementId, 1, lineA, 4)}
      ${editLoad(replacementId, lineA, 0.005, 'tiny-edit')}
      ${asUser(`u := (${createLoad(order, lineA, 3.995, 'tiny-ordinary-load')}->>'delivery_id')::uuid;`)}
      ${complete('u', null, 'tiny-ordinary-complete')}
      ${expect(`(SELECT quantity_remaining = 0.005 FROM public.order_items WHERE id = '${lineA}')`, 'expected 0.005 still owed')}
      ${cancel(replacementId, 'tiny-cancel')}
      ${remainderStatus(origin, lineA, 'pending')}
      ${pending(order, null, 1, 4)}
    `}
  `);
}

function editedFollowupVoid() {
  const { order, origin, lines: [line], seed } = fixture('edited-followup', 1, 10, 5);
  check('voiding a follow-up raised by Edit Delivery puts its whole planned amount back (7, not the first 2)', `
    ${seed}
    ${complete(origin, 3, 'edited-original')}
    ${asUser(`r := ${createFollowup(origin, 'edited-followup')};`)}
    ${items(followupId, 1, line, 2)}
    ${editLoad(followupId, line, 7, 'edited-raise')}
    ${complete(followupId, 3, 'edited-complete')}
    ${pending(order, followupId, 1, 4)}
    ${voidDelivery(followupId, 'edited-void')}
    ${expect(`(SELECT quantity_remaining = 7 FROM public.order_items WHERE id = '${line}')`, 'expected 7 owed after the void')}
    ${pending(order, origin, 2, 11)}
    ${asUser(`r2 := ${createFollowup(origin, 'edited-replacement')};`)}
    ${items(replacementId, 1, line, 7)}`);
}

function addedLineVoid() {
  const { order, origin, lines: [lineA, lineB], seed } = fixture('added-line', 2, 10, 5);
  check('voiding a follow-up lists the whole planned amount of a line Edit Delivery added (5 of B, not lost)', `
    ${seed}
    ${complete(origin, { [lineA]: 3, [lineB]: 5 }, 'added-original')}
    ${pending(order, origin, 1, 2)}
    ${asUser(`r := ${createFollowup(origin, 'added-followup')};`)}
    ${asUser(`r3 := public.edit_delivery(p_delivery_id => ${followupId},
      p_items => jsonb_build_array(${loadItem(lineA, 2)}, ${loadItem(lineB, 5)}),
      p_performed_by => '${ADMIN}', p_idempotency_key => 'added-edit');`)}
    ${complete(followupId, { [lineA]: 2, [lineB]: 2 }, 'added-complete')}
    ${pending(order, followupId, 1, 3)}
    ${voidDelivery(followupId, 'added-void')}
    ${expect(`(SELECT quantity_remaining = 5 FROM public.order_items WHERE id = '${lineB}')`, 'expected 5 of B owed after the void')}
    ${pending(order, origin, 3, 10)}
    ${asUser(`r2 := ${createFollowup(origin, 'added-replacement')};`)}
    ${items(replacementId, 2, lineB, 5)}
    ${items(replacementId, 2, lineA, 2)}`);
}

function newerTripAddedLineVoid() {
  const { order, origin, lines: [lineA, lineB], seed } = fixture('newer-added-line', 2, 10, 5);
  check('voiding an older follow-up keeps a line a cancelled newer trip added (5 of B stays listed)', `
    ${seed}
    ${complete(origin, { [lineA]: 3, [lineB]: 5 }, 'newer-original')}
    ${asUser(`r := ${createFollowup(origin, 'newer-followup')};`)}
    ${items(followupId, 1, lineA, 2)}
    ${complete(followupId, 1, 'newer-complete')}
    ${pending(order, followupId, 1, 1)}
    ${asUser(`r2 := ${createFollowup(followupId, 'newer-second')};`)}
    ${asUser(`r3 := public.edit_delivery(p_delivery_id => ${replacementId},
      p_items => jsonb_build_array(${loadItem(lineA, 1)}, ${loadItem(lineB, 5)}),
      p_performed_by => '${ADMIN}', p_idempotency_key => 'newer-edit');`)}
    ${cancel(replacementId, 'newer-cancel')}
    ${pending(order, followupId, 2, 6)}
    ${voidDelivery(followupId, 'newer-void')}
    ${pending(order, origin, 3, 8)}
    ${pending(order, null, 3, 8)}`);
}

function firstTripVoidWarns() {
  const { order, origin, lines: [lineA, lineB], seed } = fixture('first-trip-warn', 2, 10, 5);
  check('voiding a first trip clears its list and warns that the order still owes those items (Mason option A)', `
    ${seed}
    ${complete(origin, { [lineA]: 3, [lineB]: 5 }, 'warn-original')}
    ${asUser(`r := ${createFollowup(origin, 'warn-followup')};`)}
    ${asUser(`r3 := public.edit_delivery(p_delivery_id => ${followupId},
      p_items => jsonb_build_array(${loadItem(lineA, 2)}, ${loadItem(lineB, 5)}),
      p_performed_by => '${ADMIN}', p_idempotency_key => 'warn-edit');`)}
    ${cancel(followupId, 'warn-cancel')}
    ${pending(order, origin, 2, 7)}
    ${voidDelivery(origin, 'warn-void')}
    ${pending(order, null, 0, 0)}
    ${expect(`(SELECT quantity_remaining = 10 FROM public.order_items WHERE id = '${lineB}')`, 'expected all 10 of B owed after voiding the first trip')}
    ${expect(`EXISTS (SELECT 1 FROM public.activity_feed WHERE related_entity_id = ${origin} AND event_type = 'delivery_voided'
      AND description LIKE '%2 item(s) left Delivery Remainders; the order still owes them%')`, 'void did not warn about removed items')}`);
}

function cancelRemainingThenVoid() {
  const { order, origin, lines, seed } = fixture('cancel-remaining');
  check('Cancel Remaining then void keeps the 6 listed (Mason: keep when unsure) and schedules only the 4 owed', `
    ${seed}
    ${complete(origin, 4, 'cr-original')}
    ${asUser(`r := ${createFollowup(origin, 'cr-followup')};`)}
    ${items(followupId, 1, lines[0], 6)}
    ${complete(followupId, 4, 'cr-complete')}
    ${pending(order, followupId, 1, 2)}
    ${asUser(`r2 := public.cancel_order('${order}', '${ADMIN}', 'cr-cancel-remaining');`)}
    ${expect(`(SELECT quantity_remaining = 0 FROM public.order_items WHERE id = '${lines[0]}')`, 'Cancel Remaining left an amount owed')}
    ${pending(order, null, 0, 0)}
    ${voidDelivery(followupId, 'cr-void')}
    ${expect(`(SELECT quantity_remaining = 4 FROM public.order_items WHERE id = '${lines[0]}')`, 'void did not give back the 4 delivered')}
    ${pending(order, null, 1, 6)}
    ${asUser(`r2 := ${createFollowup(origin, 'cr-replacement')};`)}
    ${items(replacementId, 1, lines[0], 4)}
    ${pending(order, origin, 1, 2)}`);
}

function codexGuards() {
  const { order, origin, lines, seed } = fixture('codex-guards');
  const softDelete = (id, on) => `UPDATE public.deliveries SET deleted_at = ${on ? 'now()' : 'NULL'} WHERE id = ${id};`;
  check('soft-deleted deliveries are never reversed, completed ones cannot be soft-deleted, and a missing stock row refuses the void', `
    ${seed}
    ${complete(origin, 6, 'guards-original')}
    -- An existing trigger keeps a completed delivery (the only kind void or follow-up scheduling reads) from being soft-deleted.
    BEGIN ${softDelete(origin, true)} t := 'NOT REFUSED'; EXCEPTION WHEN OTHERS THEN t := SQLERRM; END;
    ${expect("t LIKE 'DELIVERY_COMPLETED_SOURCE_IMMUTABLE%'", 'a completed delivery could be soft-deleted')}
    ${asUser(`r := ${createFollowup(origin, 'guards-followup')};`)}
    ${refuse(`r3 := public.void_delivery(${origin}, 'Prover reversal', '${ADMIN}', 'guards-void-older');`)}
    ${expect("t LIKE 'FOLLOWUP_STILL_OPEN%'", 'voided the original trip while its follow-up was live')}
    ${expect(`(SELECT status = 'completed' FROM public.deliveries WHERE id = ${origin})`, 'refused void changed the original')}
    ${softDelete(followupId, true)}
    ${refuse(`r3 := public.cancel_delivery(${followupId}, 'Prover cancellation', '${ADMIN}', 'guards-cancel-deleted');`)}
    ${expect("t LIKE '%not found%'", 'cancel reversed a soft-deleted follow-up')}
    ${expect(`(SELECT status = 'scheduled' FROM public.deliveries WHERE id = ${followupId})`, 'refused cancel changed the delivery')}
    ${softDelete(followupId, false)}
    ${complete(followupId, null, 'guards-complete')}
    DELETE FROM public.inventory WHERE product_id = '${PRODUCT}' AND location = 'Main Warehouse';
    ${refuse(`r3 := public.void_delivery(${followupId}, 'Prover reversal', '${ADMIN}', 'guards-void-no-stock');`)}
    ${expect("t LIKE 'INVENTORY_ROW_MISSING%'", 'void recorded a stock restore with no stock row')}
    ${expect(`(SELECT status = 'completed' FROM public.deliveries WHERE id = ${followupId})`, 'refused void changed the delivery')}
    ${expect(`(SELECT quantity_remaining = 0 FROM public.order_items WHERE id = '${lines[0]}')`, 'refused void changed what the order owes')}
    ${expect(`NOT EXISTS (SELECT 1 FROM public.inventory_transactions WHERE delivery_id = ${followupId}
      AND transaction_type = 'void_delivery_reversal')`, 'refused void left a stock ledger row')}
    ${pending(order, null, 0, 0)}`);
}

async function busyOrderLine() {
  const { order, origin, lines: [line], seed } = fixture('busy-order-line');
  assert.equal(attempt(ADMIN, `
    ${seed}
    ${complete(origin, 6, 'busy-original')}
    v := 'seeded';`, { commit: true }), 'ok|seeded');

  // Keep a second psql connection open and wait for its lock query to return.
  const holder = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres',
    '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  const output = createInterface({ input: holder.stdout });
  const exit = once(holder, 'close');
  let stderr = '';
  holder.stderr.on('data', (chunk) => { stderr += chunk; });
  holder.stdin.on('error', (error) => { stderr += error.message; });
  const locked = Promise.race([
    once(output, 'line', { signal: AbortSignal.timeout(15_000) }).then(([value]) => value),
    exit.then(([status]) => { throw new Error(`lock connection exited before locking (${status}): ${stderr}`); }),
  ]);
  holder.stdin.write(`BEGIN;
    SET LOCAL idle_in_transaction_session_timeout = '20s';
    SELECT id FROM public.order_items WHERE id = '${line}' FOR UPDATE;\n`);
  const followup = createFollowup(origin, 'busy-followup');
  try {
    assert.equal(await locked, line, 'second connection did not lock the intended order line');
    check('locked order line returns DELIVERY_ORDER_BUSY_RETRY without changing the queue', `
      ${refuse(`r := ${followup};`)}
      ${expect("t = 'DELIVERY_ORDER_BUSY_RETRY'", 'locked order line returned the wrong error')}
      ${pending(order, origin, 1, 4)}
      ${expect(`(SELECT count(*) = 1 FROM public.deliveries WHERE order_id = '${order}')`, 'busy schedule wrote a delivery')}
    `);
  } finally {
    holder.stdin.end('ROLLBACK;\n');
    const [status] = await exit;
    assert.equal(status, 0, `lock connection did not exit cleanly: ${stderr}`);
    output.close();
  }
  assert.equal(attempt(ADMIN, `
    ${asUser(`r := ${followup};`)}
    ${items(followupId, 1, line, 4)}
    v := 'scheduled';`), 'ok|scheduled', 'same-key retry did not schedule after lock release');
}

const oldBodies = [
  '_cancel_delivery_replay_impl_20261015(uuid,text,uuid,text)',
  '_void_delivery_replay_impl_20261015(uuid,text,uuid,text)',
  '_create_followup_delivery_replay_impl_20261015(uuid,date,uuid,text)',
];
const security = () => scalar(`SELECT jsonb_agg(jsonb_build_array(oid::regprocedure::text,
    proowner::regrole::text, prosecdef, proconfig, proacl::text, pg_get_function_arguments(oid)) ORDER BY oid)
  FROM pg_proc WHERE oid IN (${oldBodies.map((s) => `'public.${s}'::regprocedure`).join(', ')});`);

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  seedProduct();
  const beforeSecurity = security();
  scheduledCancel(true);
  completedVoid({ before: true });
  completedVoid({ before: true, partial: true });
  completedVoid({ before: true, partial: true, successorScheduled: true });
  differentLine({ before: true });
  staleEarlierRemainder(true);
  repeatedLine(true);
  temporarilyCoveredRemainder(true);
  changedProduct(true);
  tinyAvailable(true);
  zeroOwed(false, true);
  zeroOwed(true, true);

  const migration = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8');
  const drift = psql(`BEGIN;
    DO $drift$
    BEGIN
      EXECUTE replace(pg_get_functiondef('public.${oldBodies[0]}'::regprocedure),
        'v_prebooked_before numeric;', 'v_prebooked_before numeric; -- prover body drift');
    END;
    $drift$;
    ${migration}
    COMMIT;`, { allowFailure: true });
  assert.notEqual(drift.status, 0, 'preflight accepted a changed prior body');
  assert.match(drift.stderr, /FOLLOWUP_REMAINDERS_PREFLIGHT: public\._cancel_delivery_replay_impl_20261015/);
  const lostOrder = randomUUID();
  const brokenChain = psql(`BEGIN;
    INSERT INTO public.orders (id, order_number, customer_id, status)
      VALUES ('${lostOrder}', 'PROOF-FU-BROKEN-ORDER', '${CUSTOMER}', 'confirmed');
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, status, scheduled_date, created_by, delivery_notes)
      VALUES (gen_random_uuid(), 'PROOF-FU-LOST', '${lostOrder}', '${CUSTOMER}', 'voided', ${TODAY}, '${ADMIN}', NULL),
             (gen_random_uuid(), 'PROOF-FU-NOTE', '${lostOrder}', '${CUSTOMER}', 'scheduled', ${TODAY}, '${ADMIN}', 'Follow-up for PROOF-FU-LOST'),
             (gen_random_uuid(), 'PROOF-FU-BROKEN', '${lostOrder}', '${CUSTOMER}', 'scheduled', ${TODAY}, '${ADMIN}', 'Follow-up for PROOF-FU-LOST');
    -- Only the scheduler's creation entry marks a follow-up; a dispatch note naming another trip does not.
    INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
      SELECT 'delivery_created', 'Follow-up delivery PROOF-FU-BROKEN created from PROOF-FU-LOST remainders (1 items)',
        '${ADMIN}', 'delivery', id, '${CUSTOMER}' FROM public.deliveries WHERE delivery_number = 'PROOF-FU-BROKEN';
    ${migration}
    COMMIT;`, { allowFailure: true });
  assert.notEqual(brokenChain.status, 0, 'preflight accepted a live follow-up with no remainder link');
  assert.match(brokenChain.stderr, /FOLLOWUP_REMAINDERS_BROKEN_CHAIN: live follow-up deliveries with no remainder link: PROOF-FU-BROKEN;/);
  assert.doesNotMatch(brokenChain.stderr, /PROOF-FU-NOTE/, 'an ordinary load with a Follow-up note counted as a follow-up');
  console.log('[followup] PASS preflight refuses a live follow-up that lost its remainder link');
  psql(`BEGIN;\n${migration}\nCOMMIT;`);
  assert.equal(security(), beforeSecurity, 'modified function signatures, security settings or grants');
  assert.equal(scalar(`SELECT count(*) FROM pg_proc
    WHERE oid = 'public._followup_reversal_quantities(uuid,uuid,text)'::regprocedure
      AND NOT has_function_privilege('authenticated', oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', oid, 'EXECUTE')
      AND NOT has_function_privilege('service_role', oid, 'EXECUTE');`), '1', 'reversal helper is externally callable');
  const repeatedApply = psql(`BEGIN;\n${migration}\nCOMMIT;`, { allowFailure: true });
  assert.notEqual(repeatedApply.status, 0, 'preflight accepted already-installed bodies');
  assert.match(repeatedApply.stderr, /FOLLOWUP_REMAINDERS_PREFLIGHT/);

  scheduledCancel();
  completedVoid();
  completedVoid({ partial: true });
  completedVoid({ partial: true, successorScheduled: true });
  zeroOwed(false);
  zeroOwed(true);
  differentLine();
  differentLine({ covered: 3 });
  staleEarlierRemainder();
  repeatedLine();
  temporarilyCoveredRemainder();
  oldestPendingFirst();
  allUnavailable();
  changedProduct();
  tinyAvailable();
  codexGuards();
  cancelRemainingThenVoid();
  editedFollowupVoid();
  addedLineVoid();
  newerTripAddedLineVoid();
  firstTripVoidWarns();
  await busyOrderLine();

  const reverse = readFileSync(path.join(ROOT, 'scripts', 'smoke', 'followup-delivery-remainders-reverse.sql'), 'utf8');
  psql(reverse);
  assert.equal(security(), beforeSecurity, 'rollback changed the prior functions’ security contracts');
  scheduledCancel(true);
  differentLine({ before: true });
  if (keepGoingFailures) throw new Error(`${keepGoingFailures} case(s) failed`);
  console.log('FOLLOWUP_DELIVERY_REMAINDERS_PROOF_PASS (12 baseline cases, 22 corrected cases incl. newest-first, 5 migration checks, 3 rollback checks)');
} finally {
  removeContainer();
}
