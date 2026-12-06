#!/usr/bin/env node
/**
 * Issue #2598 against the checked-in production schema and replayed migrations.
 * Run: node scripts/smoke/prove-price-history-cost-units-real-schema.mjs
 * Requires Docker. The harness starts a disposable database with networking disabled.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { asUser, attempt, buildContainer, id, psql, removeContainer, ROOT, scalar, seedUsers, USERS } from './undo-paths/harness.mjs';

const MIGRATION = '20270414020000_check_price_history_cost_units.sql';
const COUNT_PRODUCT = id('259801');
const DRY_PRODUCT = id('259802');
const ORDER = id('259803');
const CHANGE_SET = id('259804');
const LEGACY = id('259805');
const CLOSED_MANUAL = id('259806');
const OPEN_MANUAL = id('259807');
const LIQUID_PRODUCT = id('259808');
const SUPPLIER_PRODUCT = id('259809');
const VENDOR = id('259840');
const SUPPLIER_LINK = id('259841');
const SUPPLIER_IMPORT = id('259842');
const SUPPLIER_BASES = [
  { raw: 4200, plotted: null, from: '2026-07-04', to: "'2026-07-06 00:00+00'" },
  { raw: 4400, plotted: 4400, from: '2026-07-06', to: 'NULL' },
].map((row, i) => ({ ...row, basis: id(259843 + i), observation: id(259845 + i), importRow: id(259847 + i) }));
const PRODUCTS = [COUNT_PRODUCT, DRY_PRODUCT, LIQUID_PRODUCT, SUPPLIER_PRODUCT];
const PURCHASES = [
  // The PO snapshot has the unit the selected amount was already normalized to.
  { product: COUNT_PRODUCT, unit: 'Lb', cost: '32.00', raw: 3200, plotted: null },
  { product: COUNT_PRODUCT, unit: 'Ea', cost: '23.00', raw: 2300, plotted: 2300 },
  { product: COUNT_PRODUCT, unit: 'Ea', cost: '24.00', raw: 2400, plotted: null, late: true },
  { product: DRY_PRODUCT, unit: 'Lb', cost: '16.00', raw: 1600, plotted: 100 },
  { product: DRY_PRODUCT, unit: 'Lb', cost: '16.07', raw: 1607, plotted: 100 },
  { product: DRY_PRODUCT, unit: 'Lb', cost: '16.08', raw: 1608, plotted: 101 },
  { product: DRY_PRODUCT, unit: 'MG', cost: '4000000000.00', raw: 400_000_000_000, plotted: null },
  { product: COUNT_PRODUCT, unit: 'Unit', cost: '21.00', raw: 2100, plotted: null },
  { product: DRY_PRODUCT, unit: 'MG', cost: '0.01', raw: 1, plotted: 28350 },
  { product: LIQUID_PRODUCT, unit: 'Gal', cost: '36.00', raw: 3600, plotted: 900 },
  { product: LIQUID_PRODUCT, unit: 'Gal', cost: '7.00', raw: 700, plotted: 700, late: true, open: true },
  { product: SUPPLIER_PRODUCT, unit: 'Gal', cost: '38.00', raw: 3800, plotted: null },
].map((row, i) => ({ ...row, line: id(259810 + i), basis: id(259860 + i) }));

function supplierHistorySql() {
  return `
    INSERT INTO public.vendors (id, name) VALUES ('${VENDOR}', '[PROVER] Price History Supplier');
    INSERT INTO public.product_supplier_links
      (id, product_id, vendor_id, supplier_sku, supplier_product_name, supplier_uom, supplier_pack_description,
       inventory_units_per_supplier_unit, conversion_unit, comparison_status, link_status,
       confirmed_by, confirmed_at, created_by)
    VALUES ('${SUPPLIER_LINK}', '${SUPPLIER_PRODUCT}', '${VENDOR}', 'PROVER-2598', '[PROVER] Pounds today',
            'Lb', '1 Lb', 1, 'Lb', 'comparable', 'confirmed', '${USERS.admin}', now(), '${USERS.admin}');
    INSERT INTO public.supplier_price_imports
      (id, vendor_id, document_date, ingestion_method, format_version, status, request_fingerprint, idempotency_key,
       created_by, approved_by, approved_at, row_count, eligible_row_count, approved_observation_count)
    VALUES ('${SUPPLIER_IMPORT}', '${VENDOR}', '2026-07-03', 'quick_quote', 'v1', 'approved',
            'price-history-supplier', 'price-history-supplier', '${USERS.admin}', '${USERS.admin}', now(), 2, 2, 2);
    INSERT INTO public.supplier_price_import_rows
      (id, import_id, row_number, submitted_row, product_id, vendor_id, product_supplier_link_id,
       price_unit, package_quantity, cost_cents, row_status, observation_id, reviewed_by, reviewed_at)
    VALUES ${SUPPLIER_BASES.map(({ importRow, raw, observation }, i) =>
      `('${importRow}', '${SUPPLIER_IMPORT}', ${i + 1}, '{}', '${SUPPLIER_PRODUCT}', '${VENDOR}', '${SUPPLIER_LINK}',
        'Lb', 1, ${raw}, 'approved', '${observation}', '${USERS.admin}', now())`).join(',\n')};
    INSERT INTO public.supplier_price_observations
      (id, import_id, import_row_id, product_id, vendor_id, product_supplier_link_id,
       price_kind, price_unit, cost_cents, effective_from, created_by)
    VALUES ${SUPPLIER_BASES.map(({ observation, importRow, raw, from }) =>
      `('${observation}', '${SUPPLIER_IMPORT}', '${importRow}', '${SUPPLIER_PRODUCT}', '${VENDOR}', '${SUPPLIER_LINK}',
        'quote', 'Lb', ${raw}, '${from}', '${USERS.admin}')`).join(',\n')};
    INSERT INTO public.product_cost_basis
      (id, product_id, basis_type, cost_cents, supplier_price_observation_id, pricing_change_set_id,
       selection_source, reason, selected_by, selected_at, effective_from, effective_to)
    VALUES ${SUPPLIER_BASES.map(({ basis, raw, observation, from, to }) =>
      `('${basis}', '${SUPPLIER_PRODUCT}', 'selected_supplier_price', ${raw}, '${observation}', '${CHANGE_SET}',
        'product_page', 'Supplier selection', '${USERS.admin}', '${from} 00:00+00', '${from} 00:00+00', ${to})`).join(',\n')};`;
}

function seedHistory() {
  // Seed historical rows directly. Today's PO write rules prevent recording these
  // old PO units against products that already use a different inventory unit.
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size) VALUES
      ('${COUNT_PRODUCT}', '[PROVER] Eaches today', 'each', 'Ea', 'Ea'),
      ('${DRY_PRODUCT}', '[PROVER] Dry ounces today', 'dry', 'Dry oz', 'Dry oz'),
      ('${LIQUID_PRODUCT}', '[PROVER] Quarts today', 'liquid', 'Qt', 'Qt'),
      ('${SUPPLIER_PRODUCT}', '[PROVER] Pounds today', 'dry', 'Lb', 'Lb');
    INSERT INTO public.purchase_orders (id, po_number, vendor, status, created_by)
    VALUES ('${ORDER}', 'PROVER-2598', '[PROVER] Supplier', 'fully_received', '${USERS.admin}');
    INSERT INTO public.pricing_change_sets
      (id, created_by, source, request_fingerprint, preview_idempotency_key, submitted_row_count)
    VALUES ('${CHANGE_SET}', '${USERS.admin}', 'product_page', 'price-history-units', 'price-history-units', 1);
    INSERT INTO public.purchase_order_items
      (id, purchase_order_id, product_id, quantity_ordered, quantity_received, unit_cost, unit_size,
       inventory_units_per_supplier_unit_snapshot, inventory_unit_snapshot, cost_provenance, cost_snapshot_at)
    VALUES ${PURCHASES.map(({ line, product, unit, cost, late }) =>
      `('${line}', '${ORDER}', '${product}', 1, 1, ${cost}, '${unit}', 1, '${unit}', 'manual',
        '${late ? '2026-07-05' : '2026-07-03'} 00:00+00')`).join(',\n')};
    INSERT INTO public.product_cost_basis
      (id, product_id, basis_type, cost_cents, purchase_order_item_id, pricing_change_set_id,
       selection_source, reason, selected_by, selected_at, effective_from, effective_to)
    VALUES ${PURCHASES.map(({ basis, product, line, raw, open }) =>
      `('${basis}', '${product}', 'actual_purchase', ${raw}, '${line}', '${CHANGE_SET}', 'product_page',
        'Historical PO selection', '${USERS.admin}', '2026-07-04 00:00+00',
        '2026-07-04 00:00+00', ${open ? 'NULL' : "'2026-07-06 00:00+00'"})`).join(',\n')};
    INSERT INTO public.product_cost_basis
      (id, product_id, basis_type, cost_cents, selection_source, reason, effective_from, effective_to)
    VALUES ('${CLOSED_MANUAL}', '${COUNT_PRODUCT}', 'manual_override', 2800, 'migration_baseline',
            'Older basis with no unit snapshot', '2026-07-01 00:00+00', '2026-07-03 00:00+00'),
           ('${OPEN_MANUAL}', '${COUNT_PRODUCT}', 'manual_override', 2500, 'migration_baseline',
            'Open basis for current product unit', '2026-07-06 00:00+00', NULL);
    INSERT INTO public.cost_history (id, product_id, changed_by, change_source, change_reason, new_cost, changed_at)
    VALUES ('${LEGACY}', '${COUNT_PRODUCT}', '${USERS.admin}', 'legacy_frontend', 'Legacy amount', 27.00, '2026-06-01 00:00+00');
    ${supplierHistorySql()}
    COMMIT;`);
}

const RPC = 'public.get_product_price_history(uuid)';
const report = (product) => `public.get_product_price_history('${product}')`;
const readHistory = (product) => {
  const result = attempt(USERS.admin, asUser(`v := ${report(product)}::text;`));
  assert.match(result, /^ok\|/, 'admin must be able to read price history');
  return JSON.parse(result.slice('ok|'.length));
};
const api = () => scalar(`SELECT jsonb_build_object(
    'oid', oid, 'owner', proowner, 'acl', proacl, 'settings', proconfig,
    'definer', prosecdef, 'result', pg_get_function_result(oid), 'args', pg_get_function_arguments(oid),
    'authenticated', has_function_privilege('authenticated', oid, 'EXECUTE'),
    'anon', has_function_privilege('anon', oid, 'EXECUTE'),
    'service_role', has_function_privilege('service_role', oid, 'EXECUTE'))
    FROM pg_proc WHERE oid = '${RPC}'::regprocedure;`);

function checkAccess() {
  assert.equal(attempt(USERS.rep, asUser(`v := ${report(COUNT_PRODUCT)}::text;`)), 'P0001|ADMIN_REQUIRED');
  const anon = psql(`BEGIN; SET LOCAL ROLE anon; SELECT ${report(COUNT_PRODUCT)}; ROLLBACK;`, { allowFailure: true });
  assert.notEqual(anon.status, 0);
  assert.match(anon.stderr, /permission denied for function get_product_price_history/);
  const noClaims = psql(`BEGIN; SET LOCAL ROLE authenticated; SELECT ${report(COUNT_PRODUCT)}; ROLLBACK;`, { allowFailure: true });
  assert.notEqual(noClaims.status, 0);
  assert.match(noClaims.stderr, /AUTH_REQUIRED/);
}

function checkMissingProductUnit() {
  for (const inventoryUnit of ['NULL', "'   '"]) {
    // The schema now rejects missing inventory units. Relax those constraints only
    // in this rolled-back fixture to exercise the report's legacy fallback.
    const result = attempt(USERS.admin, `
      ALTER TABLE public.products
        ALTER COLUMN inventory_unit DROP NOT NULL,
        DROP CONSTRAINT products_inventory_unit_has_alnum;
      SET LOCAL session_replication_role = replica;
      UPDATE public.products SET inventory_unit = ${inventoryUnit} WHERE id = '${COUNT_PRODUCT}';
      ${asUser(`r := ${report(COUNT_PRODUCT)};`)}
      UPDATE public.products SET unit_size = '   ' WHERE id = '${COUNT_PRODUCT}';
      ${asUser(`r2 := ${report(COUNT_PRODUCT)};`)}
      v := jsonb_build_array(
        (SELECT p->'normalized_cost_cents' FROM jsonb_array_elements(r->'points') p WHERE p->>'source_id' = '${OPEN_MANUAL}'),
        (SELECT p->'normalized_cost_cents' FROM jsonb_array_elements(r2->'points') p WHERE p->>'source_id' = '${OPEN_MANUAL}')
      )::text;
    `);
    assert.equal(result, 'ok|[2500, null]', `product inventory_unit = ${inventoryUnit}`);
  }
}

const productIds = PRODUCTS.map((product) => `'${product}'`).join(', ');
const stored = () => scalar(`SELECT jsonb_build_object(
    'products', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.products p
      WHERE p.id IN (${productIds})),
    'basis', (SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM public.product_cost_basis b
      WHERE b.product_id IN (${productIds})),
    'purchase', (SELECT jsonb_agg(to_jsonb(poi) ORDER BY poi.id) FROM public.purchase_order_items poi
      WHERE poi.purchase_order_id = '${ORDER}'),
    'legacy', (SELECT to_jsonb(h) FROM public.cost_history h WHERE h.id = '${LEGACY}'));`);

try {
  buildContainer({ stopBefore: MIGRATION });
  seedUsers();
  seedHistory();
  const startingApi = api();
  const { authenticated, anon, service_role, definer, settings } = JSON.parse(startingApi);
  assert.deepEqual(
    { authenticated, anon, service_role, definer, settings },
    { authenticated: true, anon: false, service_role: false, definer: true, settings: ['search_path=public, pg_temp'] },
  );
  checkAccess();
  const startingRows = stored();
  const before = PRODUCTS.map(readHistory);
  const legacyCases = [
    { basis: LEGACY, raw: 2700, plotted: null },
    { basis: CLOSED_MANUAL, raw: 2800, plotted: null },
    { basis: OPEN_MANUAL, raw: 2500, plotted: 2500 },
  ];
  const cases = [...PURCHASES, ...SUPPLIER_BASES, ...legacyCases];
  const beforeById = new Map(before.flatMap(({ points }) => points.map((point) => [point.source_id, point])));
  for (const { basis, raw } of cases) {
    assert.equal(beforeById.get(basis)?.normalized_cost_cents, raw, `previous chart value for ${basis}`);
  }

  const migration = readFileSync(path.join(ROOT, 'supabase', 'migrations', MIGRATION), 'utf8').replaceAll('\r\n', '\n');
  psql(`BEGIN;\n${migration}\nCOMMIT;`);
  const reapplied = psql(`BEGIN;\n${migration}\nROLLBACK;`, { allowFailure: true });
  assert.notEqual(reapplied.status, 0);
  assert.match(reapplied.stderr, /PRICE_HISTORY_COST_UNITS_PREFLIGHT/);

  assert.equal(api(), startingApi, 'function signature, settings, ACL and owner');
  checkAccess();
  checkMissingProductUnit();
  assert.equal(stored(), startingRows, 'reporting migration leaves stored product, basis, PO and legacy amounts alone');
  const expected = new Map(cases.map(({ basis, plotted }) => [basis, plotted]));
  const after = PRODUCTS.map(readHistory);
  assert.deepEqual(after, before.map((report) => ({
    ...report,
    points: report.points.map((point) => expected.has(point.source_id)
      ? { ...point, normalized_cost_cents: expected.get(point.source_id) }
      : point),
  })), 'only the expected selected-basis chart amounts change');
  console.log('PRICE_HISTORY_COST_UNITS_PROOF_PASS');
} finally {
  removeContainer();
}
