#!/usr/bin/env node
/**
 * Real-schema proof for 20270502180000_profitability_by_customer_id.sql (#2970).
 * Builds the production baseline plus every migration before the candidate (scripts/smoke/undo-paths/harness.mjs,
 * Docker, no network), seeds same-named customers and calls the real report signed in as an admin.
 *   BEFORE (red):  By Customer shows one "[P] Smith Farms" row adding both accounts together.
 *   APPLY:         a changed function body is refused; the candidate applies; a second apply is refused.
 *   AFTER (green): one row per customer with only its own figures; totals, By Product and By Month are unchanged.
 * It also prints the sweep digest and cost-exposure keys the allowlist needs, and checks the pinned digest.
 *
 * Run: node scripts/smoke/prove-profitability-by-customer-id-real-schema.mjs   (needs Docker; never touches live)
 * Prints PROFITABILITY_BY_CUSTOMER_ID_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-pbc-${process.pid}-${Date.now().toString(36)}`;
const { functionContractSql } = await import('../../.claude/hooks/live-testdata-lib.mjs');
const { ROOT, USERS, applyAsOneMessage, buildContainer, claims, id, psql, removeContainer, scalar, seedUsers } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270502180000_profitability_by_customer_id.sql';
const file = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const read = (...p) => readFileSync(path.join(ROOT, ...p), 'utf8').replaceAll('\r\n', '\n');
const IMPL = 'public._get_profitability_report_cost_impl_20261019(p_group_by text, p_start_date date, p_end_date date)';

const C = { smithA: id(9101), smithB: id(9102), twinA: id(9103), twinB: id(9104), dupA: id(9105), dupB: id(9106), unknown: id(9107), jones: id(9108), clashA: id(9109), clashB: id(9110), clashC: id(9111) };
const CUSTOMERS = [
  [C.smithA, '[P] Smith Farms', 'PA-1'], [C.smithB, '[P] Smith Farms', 'PA-2'],
  [C.twinA, '[P] Twin Acres', null], [C.twinB, '[P] Twin Acres', '  '],
  [C.dupA, '[P] Dup Farm', 'PA-9'], [C.dupB, '[P] Dup Farm', 'PA-9'],
  [C.unknown, 'Unknown', 'PA-7'], [C.jones, '[P] Jones', 'PA-5'],
  // The third farm's real name is exactly the tag the first one would get.
  [C.clashA, '[P] Clash', 'PA-20'], [C.clashB, '[P] Clash', 'PA-21'], [C.clashC, '[P] Clash (#PA-20)', 'PA-22'],
];
const P = { x: id(9201), y: id(9202) };
// [order date, customer, [[product, quantity, total $, unit cost $]...]]. Expected figures below are added up by hand.
const ORDERS = [
  ['2026-10-10', C.smithA, [[P.x, 10, 100, 6], [P.y, 5, 50, 4]]],
  ['2026-11-11', C.smithA, [[P.y, 1, 5.25, 4]]],
  ['2026-11-12', C.smithB, [[P.x, 7, 70, 6]]],
  ['2026-11-13', C.twinA, [[P.x, 1, 10, 6]]],
  ['2026-11-14', C.twinB, [[P.y, 2, 20, 4]]],
  ['2026-11-15', C.dupA, [[P.x, 3, 30, 6]]],
  ['2026-11-16', C.dupB, [[P.x, 4, 40, 6]]],
  ['2026-11-17', C.unknown, [[P.x, 5, 55, 6]]],
  ['2026-11-19', C.jones, [[P.x, 3, 33, 6]]],
  ['2026-11-20', C.clashA, [[P.x, 1, 11, 6]]],
  ['2026-11-21', C.clashB, [[P.x, 1, 12, 6]]],
  ['2026-11-22', C.clashC, [[P.x, 1, 13, 6]]],
];
const lit = (v) => (v === null ? 'NULL' : `'${v}'`);

/** Runs a query as the signed-in user with the browser's role. */
const as = (uid, sql) => scalar(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql}; ROLLBACK;`);
const report = (by, range = '') => JSON.parse(as(USERS.admin, `SELECT coalesce(jsonb_agg(t), '[]') FROM (
  SELECT group_key AS name, total_revenue::float8 AS sales, total_cost::float8 AS cost, total_profit::float8 AS profit,
         margin_pct::float8 AS margin, order_count::int AS orders, units_sold::float8 AS units
    FROM public.get_profitability_report('${by}'${range}) ORDER BY group_key COLLATE "C") t`));
const RANGE = ", DATE '2026-11-01', DATE '2026-11-30'";
const totals = (rows) => Object.fromEntries(['sales', 'cost', 'profit', 'orders', 'units']
  .map((k) => [k, Math.round(rows.reduce((s, r) => s + r[k], 0) * 100) / 100]));
const row = (name, sales, cost, orders, units) =>
  ({ name, sales, cost, profit: Math.round((sales - cost) * 100) / 100, margin: Math.round(((sales - cost) / sales) * 1000) / 10, orders, units });
const byName = (a, b) => (a.name < b.name ? -1 : 1);
const contract = () => scalar(`SELECT contract_md5 FROM (${functionContractSql([IMPL])}) c;`);
const exposure = () => new Set(scalar(`SELECT string_agg(k.violation_key, '~') FROM (${
  read('scripts', 'db-invariant-sweeps', 'predicates', 'cost-exposure-review.sql').replace(/;\s*$/, '')}) k;`).split('~'));
const header = () => scalar(`SELECT concat_ws('|', prosecdef, provolatile, proconfig, proacl, proowner::regrole, proargnames)
  FROM pg_proc WHERE oid = 'public._get_profitability_report_cost_impl_20261019(text,date,date)'::regprocedure;`);
const costSmoke = () => {
  const r = psql(`BEGIN;\n${read('scripts', 'smoke', 'smoke-cost_margin_admin_only_rpc_leaks.sql')}\nROLLBACK;`, { allowFailure: true });
  return /ERROR:\s+(SMOKE_PASS_ROLLBACK\b|[^\n]*)/.exec(r.stderr)?.[1] ?? 'no result';
};

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  // The admin-only cost smoke chain also probes a commission-recipient sign-in.
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data)
    VALUES ('${id(9001)}', 'pbc-recipient@example.invalid', '{"full_name":"[P] Recipient","role":"entity_recipient"}'::jsonb);`);
  // Fixture rows only: triggers are off so the lines hold exactly these amounts (prove-sales-distinct-total does the same).
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, account_number, is_active) VALUES
      ${CUSTOMERS.map(([c, name, acct]) => `('${c}', '${name}', ${lit(acct)}, true)`).join(', ')};
    INSERT INTO public.products (id, product_name, sku, unit_size, product_form, inventory_unit, current_cost, tier1_price, is_active) VALUES
      ('${P.x}', '[P] X', 'PBC-X', 'GL', 'liquid', 'Gal', 6, 10, true), ('${P.y}', '[P] Y', 'PBC-Y', 'GL', 'liquid', 'Gal', 4, 10, true);
    ${ORDERS.map(([date, customer, lines], i) => `
    INSERT INTO public.orders (id, order_number, customer_id, order_date, status, booking_draw)
      VALUES ('${id(9300 + i)}', 'PBC-${i}', ${lit(customer)}, '${date}', 'confirmed', false);
    ${lines.map(([product, qty, total, cost], j) => `
    INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit, total_units_needed,
        total_price, profit, net_margin, quantity_delivered, quantity_remaining)
      VALUES ('${id(9400 + i * 10 + j)}', '${id(9300 + i)}', '${product}', '${product === P.x ? '[P] X' : '[P] Y'}', ${total / qty}, ${cost}, ${qty},
        ${total}, ${total - cost * qty}, 0, 0, ${qty});`).join('')}`).join('')}
    -- Smith A's first line carries a $10.00 standing discount on its invoice.
    INSERT INTO public.invoices (id, invoice_number, customer_id, status, invoice_type, created_by)
      VALUES ('${id(9500)}', 'PBC-INV', '${C.smithA}', 'draft', 'chemical_sale', '${USERS.admin}');
    INSERT INTO public.invoice_items (invoice_id, order_item_id, product_id, quantity, unit_price_cents, extended_cents)
      VALUES ('${id(9500)}', '${id(9400)}', '${P.x}', 10, 1000, 10000);
    INSERT INTO public.invoice_items (invoice_id, description, charge_type, quantity, unit_price_cents, extended_cents)
      VALUES ('${id(9500)}', 'Standing discount', 'standing_discount', 1, -1000, -1000);
    COMMIT;`);

  // BEFORE (red): same-named customers are added together.
  const snap = () => ({ all: report('customer'), nov: report('customer', RANGE), product: report('product'), month: report('month') });
  const before = snap();
  const jones = row('[P] Jones', 33, 18, 1, 3);
  assert.deepEqual(before.all, [
    row('[P] Clash', 23, 12, 2, 2), row('[P] Clash (#PA-20)', 13, 6, 1, 1),
    row('[P] Dup Farm', 70, 42, 2, 7), jones, row('[P] Smith Farms', 215.25, 126, 3, 23),
    row('[P] Twin Acres', 30, 14, 2, 3), row('Unknown', 55, 30, 1, 5)].sort(byName));
  console.log('[before] merged:', JSON.stringify(before.all.find((r) => r.name === '[P] Smith Farms')));
  const preContract = contract();
  const preExposure = exposure();
  const preHeader = header();
  assert.equal(costSmoke(), 'SMOKE_PASS_ROLLBACK', 'admin-only cost smoke chain before');

  // APPLY: refused on a body that is not the reviewed one, applied once, refused again.
  const definition = scalar("SELECT encode(convert_to(pg_get_functiondef('public._get_profitability_report_cost_impl_20261019(text,date,date)'::regprocedure), 'UTF8'), 'hex');");
  const original = Buffer.from(definition, 'hex').toString('utf8');
  psql(`${original.replace('RETURN QUERY', '-- drifted\n  RETURN QUERY')};`);
  const refused = (why) => {
    const r = applyAsOneMessage(file, { allowFailure: true });
    assert.notEqual(r.status, 0, why);
    assert.match(r.stderr, /PROFITABILITY_BY_CUSTOMER_ID_PREFLIGHT/, why);
  };
  refused('a drifted body must be refused');
  psql(`${original};`);
  assert.equal(contract(), preContract);
  applyAsOneMessage(file);
  refused('a second apply must be refused');
  console.log('[apply] drifted body refused, applied once, second apply refused');

  // AFTER (green): one row per customer, each with only its own figures (Smith A is $155.25 less the $10.00 discount).
  const after = snap();
  assert.deepEqual(after.all, [
    row(`[P] Clash (${C.clashA})`, 11, 6, 1, 1), row('[P] Clash (#PA-21)', 12, 6, 1, 1), row(`[P] Clash (#PA-20) (${C.clashC})`, 13, 6, 1, 1),
    row(`[P] Dup Farm (${C.dupA})`, 30, 18, 1, 3), row(`[P] Dup Farm (${C.dupB})`, 40, 24, 1, 4), jones,
    row('[P] Smith Farms (#PA-1)', 145.25, 84, 2, 16), row('[P] Smith Farms (#PA-2)', 70, 42, 1, 7),
    row(`[P] Twin Acres (${C.twinA})`, 10, 6, 1, 1), row(`[P] Twin Acres (${C.twinB})`, 20, 8, 1, 2),
    row('Unknown', 55, 30, 1, 5)].sort(byName));
  assert.equal(new Set(after.all.map((r) => r.name)).size, after.all.length, 'labels are unique');
  assert.deepEqual(after.nov.filter((r) => r.name.startsWith('[P] Smith')),
    [row('[P] Smith Farms (#PA-1)', 5.25, 4, 1, 1), row('[P] Smith Farms (#PA-2)', 70, 42, 1, 7)], 'a date range keeps them apart');
  console.log('[after] one row per customer:');
  for (const r of after.all) console.log('   ', JSON.stringify(r));
  assert.deepEqual(totals(after.all), totals(before.all), 'all-dates totals unchanged');
  assert.deepEqual(totals(after.nov), totals(before.nov), 'date-range totals unchanged');
  assert.deepEqual(after.product, before.product, 'By Product unchanged');
  assert.deepEqual(after.month, before.month, 'By Month unchanged');
  console.log('[totals] before', JSON.stringify(totals(before.all)), 'after', JSON.stringify(totals(after.all)), '; By Product and By Month identical');

  // Who may call it is unchanged.
  assert.equal(header(), preHeader, 'owner, grants, security mode and settings unchanged');
  assert.throws(() => as(USERS.rep, "SELECT count(*) FROM public.get_profitability_report('customer')"), /requires admin role/);
  assert.throws(() => scalar("BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.get_profitability_report('customer'); ROLLBACK;"), /permission denied/);
  assert.equal(costSmoke(), 'SMOKE_PASS_ROLLBACK', 'admin-only cost smoke chain after');
  console.log('[access] rep and signed-out visitor refused; admin-only cost smoke chain passes before and after');

  // Sweep allowlist values.
  const postExposure = exposure();
  console.log(`[sweeps] contract digest before ${preContract}, after ${contract()}`);
  console.log('[sweeps] cost-exposure keys leaving:', [...preExposure].filter((k) => !postExposure.has(k)).join(', '));
  console.log('[sweeps] cost-exposure keys arriving:', [...postExposure].filter((k) => !preExposure.has(k)).join(', '));
  const allowlist = JSON.parse(read('scripts', 'db-invariant-sweeps', 'allowlist.json'));
  const pin = (allowlist.entries ?? allowlist).find((e) => e.reviewed_contracts?.[IMPL]).reviewed_contracts[IMPL];
  assert.equal(pin, contract(), 'the allowlist pins the new body');

  console.log('\nPROFITABILITY_BY_CUSTOMER_ID_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
