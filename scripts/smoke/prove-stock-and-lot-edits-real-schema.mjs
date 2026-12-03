#!/usr/bin/env node
/**
 * Proves #2950, #2954, #2957 and #2951 on the checked-in baseline and migrations.
 * The harness starts a fresh, network-disabled Docker database. Only synthetic
 * fixtures are changed. Run: node scripts/smoke/prove-stock-and-lot-edits-real-schema.mjs
 */
import assert from 'node:assert/strict';
import {
  asUser, attempt, buildContainer, id, psql, refuse, removeContainer, replay, seedUsers, USERS,
} from './undo-paths/harness.mjs';

const FIRST_CANDIDATE = '20270415120000_manual_inventory_add_admin_only.sql';
const [manualProduct, retiredProduct, liveProduct, bulkProduct, wholeProduct, legacyProduct, freshProduct] =
  ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'].map(id);
const [retiredStock, liveStock, bulkStock, wholeStock, legacyStock] = ['d1', 'd2', 'd3', 'd4', 'd5'].map(id);
const [countId, retiredLine, liveLine, customerId, recordId, jobId] = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'].map(id);
const exact = '-0.66666666666666666667';
const oldAdminKey = 'stock-lots-proof-old-admin-add';
const oldReconcileKey = 'stock-lots-proof-old-reconcile';
const oldLotsKey = 'stock-lots-proof-old-lots';

const add = (key, actor = USERS.admin, product = manualProduct) => `public.manual_inventory_add(
  p_product_id => '${product}', p_location => 'Main Warehouse', p_quantity => 2,
  p_performed_by => '${actor}', p_idempotency_key => '${key}')`;
const retire = (key) => `public.retire_inventory_item('${retiredStock}', '${USERS.admin}', '${key}')`;
const reconcile = (stockId, quantity, key, expected) => `public.reconcile_negative_inventory(
  p_inventory_id => '${stockId}', p_new_quantity => ${quantity}, p_reason => 'Synthetic count',
  p_performed_by => '${USERS.admin}', p_idempotency_key => '${key}'${expected === undefined
    ? '' : `, p_expected_current_quantity => ${expected}`})`;
const lots = (lotNumber, key, version) => `public.set_application_record_lots(
  p_application_record_id => '${recordId}',
  p_lots => jsonb_build_array(jsonb_build_object('product_id', '${bulkProduct}', 'lot_number', '${lotNumber}')),
  p_performed_by => '${USERS.admin}', p_idempotency_key => '${key}'${version === undefined
    ? '' : `, p_expected_lots_version => ${version}`})`;
const onHand = (stockId) => `(SELECT quantity_available FROM public.inventory WHERE id = '${stockId}')`;
const lotVersion = `(SELECT jsonb_agg(jsonb_build_array(id, source_receiving_record_id) ORDER BY id)
  FROM public.application_record_lots WHERE application_record_id = '${recordId}')`;
const lotRows = `(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id)::text
  FROM public.application_record_lots l WHERE application_record_id = '${recordId}')`;
const receipt = (key) => `(SELECT result FROM public.idempotency_keys WHERE idempotency_key = '${key}')`;
const verify = (predicate, message) => `IF (${predicate}) IS NOT TRUE THEN RAISE EXCEPTION '${message}'; END IF;`;

function prove(label, actor, body, options) {
  assert.equal(attempt(actor, `${body}\nv := 'pass';`, options), 'ok|pass', label);
  console.log(`[stock and lots] ${label}`);
}

try {
  buildContainer({ stopBefore: FIRST_CANDIDATE });
  seedUsers();
  psql(`
    INSERT INTO public.warehouses (name, is_active) VALUES ('Main Warehouse', true)
      ON CONFLICT (name) DO NOTHING;
    INSERT INTO public.products (id, product_name, is_active, product_form, inventory_unit) VALUES
      ('${manualProduct}', '[PROOF] Manual stock', true, 'liquid', 'Gal'),
      ('${retiredProduct}', '[PROOF] Retired stock', true, 'liquid', 'Gal'),
      ('${liveProduct}', '[PROOF] Surviving stock', true, 'liquid', 'Gal'),
      ('${bulkProduct}', '[PROOF] Bulk stock', true, 'liquid', 'Gal'),
      ('${wholeProduct}', '[PROOF] Whole stock', true, 'dry', 'Ea'),
      ('${legacyProduct}', '[PROOF] Legacy stock', true, 'liquid', 'Gal'),
      ('${freshProduct}', '[PROOF] Fresh stock', true, 'liquid', 'Gal');
    -- A product insert can create its own stock row; start from only the rows below.
    DELETE FROM public.inventory WHERE product_id IN ('${manualProduct}', '${retiredProduct}', '${liveProduct}',
      '${bulkProduct}', '${wholeProduct}', '${legacyProduct}', '${freshProduct}');
    INSERT INTO public.inventory (id, product_id, location, quantity_available) VALUES
      ('${retiredStock}', '${retiredProduct}', 'Main Warehouse', 10),
      ('${liveStock}', '${liveProduct}', 'Main Warehouse', 20),
      ('${bulkStock}', '${bulkProduct}', 'Main Warehouse', ${exact}),
      ('${wholeStock}', '${wholeProduct}', 'Main Warehouse', -2),
      ('${legacyStock}', '${legacyProduct}', 'Main Warehouse', -3);
    INSERT INTO public.customers (id, farm_name, is_active)
      VALUES ('${customerId}', '[PROOF] Stock and lots farm', true);
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status)
      VALUES ('${jobId}', 'PROOF-STOCK-LOTS-JOB', '${customerId}', current_date, 'scheduled');
    INSERT INTO public.application_records
      (id, record_number, source_type, source_id, customer_id, application_date, product_data, created_by)
    VALUES ('${recordId}', 'PROOF-STOCK-LOTS-AR', 'job', '${jobId}', '${customerId}', current_date,
      jsonb_build_array(jsonb_build_object('product_id', '${bulkProduct}')), '${USERS.admin}');
  `);

  // Create and commit real receipts using the pre-migration RPC definitions.
  prove('created old manual add, reconciliation and lot receipts', USERS.admin, `
    ${asUser(`r := ${add(oldAdminKey)};
      r2 := ${reconcile(legacyStock, 0, oldReconcileKey)};
      r3 := ${lots('OLD-LOT', oldLotsKey)};`)}
    ${verify("r->>'success' = 'true' AND r2->>'success' = 'true' AND r3->>'count' = '1'", 'old writes failed')}
  `, { commit: true });

  replay();

  prove('sales rep refused on both a fresh key and an admin receipt key', USERS.rep, `
    ${refuse(`r := ${add('stock-lots-proof-rep', USERS.rep)};`)}
    ${verify("t = 'INSUFFICIENT_ROLE'", 'rep new write was not refused')}
    ${refuse(`r := ${add(oldAdminKey, USERS.rep)};`)}
    ${verify("t = 'INSUFFICIENT_ROLE'", 'rep reached receipt lookup before authorization')}
    ${verify(`${receipt('stock-lots-proof-rep')} IS NULL`, 'refused rep saved a receipt')}
  `);
  prove('active admin can add stock and replay a pre-change receipt', USERS.admin, `
    ${asUser(`r := ${add(oldAdminKey)}; r2 := ${add('stock-lots-proof-new-admin-add', USERS.admin, freshProduct)};`)}
    ${verify(`r = ${receipt(oldAdminKey)} AND r2->>'success' = 'true'`, 'admin add or replay failed')}
    ${verify(`(SELECT quantity_available FROM public.inventory
      WHERE product_id = '${manualProduct}' AND location = 'Main Warehouse') = 2`, 'admin replay double-added')}
    ${verify(`(SELECT quantity_available FROM public.inventory
      WHERE product_id = '${freshProduct}' AND location = 'Main Warehouse') = 2`, 'admin fresh add failed')}
  `);

  prove('open count blocks retirement, closed count keeps the line, reversal leaves all stock alone', USERS.admin, `
    INSERT INTO public.cycle_counts (id, count_number, warehouse, initiated_by)
      VALUES ('${countId}', 'PROOF-STOCK-LOTS-COUNT', 'Main Warehouse', '${USERS.admin}');
    INSERT INTO public.cycle_count_items (id, cycle_count_id, product_id, inventory_id, expected_qty) VALUES
      ('${retiredLine}', '${countId}', '${retiredProduct}', '${retiredStock}', 10),
      ('${liveLine}', '${countId}', '${liveProduct}', '${liveStock}', 20);
    ${refuse(`r := ${retire('stock-lots-proof-open-retire')};`)}
    ${verify(`t LIKE 'This stock row is on an open cycle count.%' AND ${onHand(retiredStock)} = 10
      AND EXISTS (SELECT 1 FROM public.cycle_count_items WHERE id = '${retiredLine}' AND inventory_id = '${retiredStock}')`,
      'open count lost its stock row or retirement was refused for another reason')}

    ${asUser(`PERFORM public.update_cycle_count_item('${retiredLine}', 12, NULL, '${USERS.admin}', 'stock-lots-proof-count-retired');
      PERFORM public.update_cycle_count_item('${liveLine}', 24, NULL, '${USERS.admin}', 'stock-lots-proof-count-live');`)}
    SELECT item_revision INTO n FROM public.cycle_counts WHERE id = '${countId}';
    ${asUser(`PERFORM public.complete_cycle_count('${countId}', '${USERS.admin}', 'stock-lots-proof-complete', n);`)}
    ${asUser(`r := ${retire('stock-lots-proof-closed-retire')};`)}
    ${verify(`r->>'success' = 'true' AND ${onHand(retiredStock)} IS NULL
      AND EXISTS (SELECT 1 FROM public.cycle_count_items WHERE id = '${retiredLine}'
        AND cycle_count_id = '${countId}' AND product_id = '${retiredProduct}'
        AND inventory_id IS NULL AND retired_inventory_id = '${retiredStock}'
        AND is_counted AND expected_qty = 10 AND counted_qty = 12 AND variance = 2)`, 'closed count line or figures were lost')}

    SELECT count(*) INTO n FROM public.inventory_transactions WHERE product_id IN ('${retiredProduct}', '${liveProduct}');
    ${refuse(`PERFORM public.reverse_completed_cycle_count('${countId}', '${USERS.admin}', 'stock-lots-proof-reverse');`)}
    ${verify(`t = 'This count includes an adjustment whose stock row is gone. The count cannot be reversed.'
      AND ${onHand(liveStock)} = 24 AND ${onHand(retiredStock)} IS NULL
      AND (SELECT status FROM public.cycle_counts WHERE id = '${countId}') = 'completed'
      AND (SELECT count(*) FROM public.inventory_transactions WHERE product_id IN ('${retiredProduct}', '${liveProduct}')) = n
      AND ${receipt('stock-lots-proof-reverse')} IS NULL`, 'reversal was not stopped whole')}
  `);

  prove('reconcile rejects stale and missing versions, accepts the exact text and rejects whole-item fractions', USERS.admin, `
    ${refuse(`r := ${reconcile(bulkStock, 0.5, 'stock-lots-proof-stale', "'-0.66666666666666666666'")};`)}
    ${verify(`t LIKE 'STOCK_CHANGED:%' AND ${onHand(bulkStock)} = ${exact}
      AND ${receipt('stock-lots-proof-stale')} IS NULL`, 'stale stock correction changed the balance or saved a receipt')}
    ${refuse(`r := ${reconcile(bulkStock, 0.5, 'stock-lots-proof-stock-version-required')};`)}
    ${verify("t LIKE 'STOCK_VERSION_REQUIRED:%'", 'old screen must reload for a new reconciliation')}
    ${asUser(`SELECT quantity_available::text INTO f0 FROM public.inventory WHERE id = '${bulkStock}';
      r := ${reconcile(bulkStock, 0.5, 'stock-lots-proof-exact', 'f0')};`)}
    ${verify(`f0 = '${exact}' AND (r->>'old_quantity')::numeric = ${exact}
      AND ${onHand(bulkStock)} = 0.5`, 'the exact long-decimal balance did not reconcile')}
    ${refuse(`r := ${reconcile(wholeStock, 0.5, 'stock-lots-proof-fraction', "'-2'")};`)}
    ${verify(`t LIKE 'WHOLE_ITEMS_ONLY:%' AND ${onHand(wholeStock)} = -2
      AND ${receipt('stock-lots-proof-fraction')} IS NULL`, 'fraction on a whole-item product was not refused')}
    ${asUser(`r2 := ${reconcile(legacyStock, 0, oldReconcileKey)};`)}
    ${verify(`r2 = ${receipt(oldReconcileKey)} AND ${onHand(legacyStock)} = 0`, 'pre-change reconciliation receipt did not replay')}
  `);

  prove('stale lot save stops before replacement, and an old receipt still replays', USERS.admin, `
    ${asUser(`SELECT ${lotVersion} INTO r3;
      r := ${lots('LATEST-LOT', 'stock-lots-proof-new-lots', 'r3')};`)}
    ${verify(`r->>'count' = '1' AND ${lotVersion} IS DISTINCT FROM r3
      AND EXISTS (SELECT 1 FROM public.application_record_lots WHERE application_record_id = '${recordId}'
        AND lot_number = 'LATEST-LOT')`, 'the current lot save did not replace the old lot')}
    f0 := ${lotRows};

    -- Refusal must come before DELETE, even if a later error would have rolled back that DELETE.
    CREATE FUNCTION pg_temp.reject_lot_replacement() RETURNS trigger LANGUAGE plpgsql AS $guard$
    BEGIN
      RAISE EXCEPTION 'lot replacement was attempted before the version check';
    END;
    $guard$;
    CREATE TRIGGER prove_no_lot_replacement BEFORE DELETE ON public.application_record_lots
      FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.reject_lot_replacement();

    ${refuse(`r := ${lots('STALE-LOT', 'stock-lots-proof-stale-lots', 'r3')};`)}
    ${verify(`t LIKE 'LOTS_CHANGED:%' AND f0 = ${lotRows}
      AND ${receipt('stock-lots-proof-stale-lots')} IS NULL`, 'stale save reached replacement or saved a receipt')}
    ${refuse(`r := ${lots('STALE-LOT', 'stock-lots-proof-lots-version-required')};`)}
    ${verify("t LIKE 'LOTS_VERSION_REQUIRED:%'", 'old screen must reload for a new lot save')}
    ${asUser(`r2 := ${lots('OLD-LOT', oldLotsKey)};`)}
    ${verify(`r2 = ${receipt(oldLotsKey)} AND f0 = ${lotRows}`, 'pre-change lot receipt did not replay cleanly')}
  `);

  console.log('STOCK_AND_LOT_EDITS_REAL_SCHEMA_PASS');
} finally {
  removeContainer();
}
