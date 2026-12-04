#!/usr/bin/env node
/**
 * Real-schema proof for 20270417065000_profitability_by_customer_id.sql (#2970) and the Sales Reports Orders card (#2969).
 * Builds the production baseline plus every migration before the candidate (scripts/smoke/undo-paths/harness.mjs,
 * Docker, no network), seeds five customers (two named "[P] Smith Farms" with account numbers, two named
 * "[P] Twin Acres" with none, one "[P] Jones"), two products and six orders (one Smith order has two product lines),
 * then calls the real report RPCs signed in as an admin (role authenticated):
 *   BEFORE (red):  By Customer shows ONE "[P] Smith Farms" row adding both accounts together.
 *   APPLY:         the candidate applies; a second apply is refused by its preflight.
 *   AFTER (green): one row per customer; repeated names carry "(#account)" or the customer id; labels unique; each row's
 *                  revenue and orders are that customer's own; totals, By Product and By Month are unchanged.
 *   #2969:         get_sales_summary_report By Product adds up to 7 orders (the two-line order counted twice) while the
 *                  orders are 6; By Month adds up to 6, equal to the distinct order numbers in get_sales_detail_report,
 *                  which is the count SalesReports.tsx now shows on every tab.
 *
 * Run: node scripts/smoke/prove-profitability-by-customer-id-real-schema.mjs   (needs Docker; never touches live)
 * Prints PROFITABILITY_BY_CUSTOMER_ID_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-pbc-${process.pid}-${Date.now().toString(36)}`;
const { functionContractSql } = await import('../../.claude/hooks/live-testdata-lib.mjs');
const { buildContainer, removeContainer, seedUsers, seed, claims, USERS, ROOT, NAME, docker, scalar } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270417065000_profitability_by_customer_id.sql';
const candidate = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1'],
  { input: sql, allowFailure: true });
const ADMIN = USERS.admin;
const uid = (n) => `7c7a0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const C = { smithA: uid('c1'), smithB: uid('c2'), twinA: uid('c3'), twinB: uid('c4'), jones: uid('c5') };
const P = { x: uid('d1'), y: uid('d2') };
// order key -> [customer, [[product, total $]...]]
const ORDERS = {
  o1: [C.smithA, [[P.x, 100], [P.y, 50]]],
  o2: [C.smithB, [[P.x, 70]]],
  o3: [C.twinA, [[P.x, 10]]],
  o4: [C.twinB, [[P.y, 20]]],
  o5: [C.jones, [[P.x, 30]]],
  o6: [C.smithA, [[P.y, 5]]],
};

/** Rows of a report RPC, called as the signed-in admin with role authenticated, as JSON. */
const asAdmin = (select) => JSON.parse(scalar(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated;
  SELECT coalesce(json_agg(t), '[]') FROM (${select}) t; ROLLBACK;`));
const IMPL = 'public._get_profitability_report_cost_impl_20261019(p_group_by text, p_start_date date, p_end_date date)';
const allowlist = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'db-invariant-sweeps', 'allowlist.json'), 'utf8'));
const pinned = (allowlist.entries ?? allowlist).find((e) => e.violation_key?.startsWith('get_profitability_report(')).reviewed_contracts[IMPL];
/** The sweep's own contract digest of the private report (scripts/db-invariant-sweeps allowlist pin). */
const contract = () => scalar(`SELECT contract_md5 FROM (${functionContractSql([IMPL])}) c;`);
const profit = (by) => asAdmin(`SELECT group_key, total_revenue::float8 AS rev, order_count::int AS orders
  FROM public.get_profitability_report('${by}') ORDER BY group_key`);

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  const pricing = Object.values(P).map((p, i) => `INSERT INTO public.products (id, product_name, unit_size, epa_registration, product_form, inventory_unit)
      VALUES ('${p}', '[P] product ${i}', 'Gal', '999999-9999${i}', 'liquid', 'Gal');
    DO $price$ DECLARE v jsonb; BEGIN
      v := public.preview_product_pricing_changes('product_page', NULL,
        jsonb_build_array(jsonb_build_object('product_id', '${p}', 'row_version', 1, 'pricing_mode', 'price_driven',
          'new_cost', '1.00', 'tier1_price', '200.00', 'tier2_price', '200.00', 'tier3_price', '200.00')), '${ADMIN}', 'pbc-preview-${i}');
      PERFORM public.apply_product_pricing_change_set((v->>'change_set_id')::uuid, v->>'request_fingerprint', '${ADMIN}', 'pbc-apply-${i}');
    END $price$;`).join('\n');
  seed('pbc', `INSERT INTO public.customers (id, farm_name, account_number) VALUES
      ('${C.smithA}', '[P] Smith Farms', 'PA-1'), ('${C.smithB}', '[P] Smith Farms', 'PA-2'),
      ('${C.twinA}', '[P] Twin Acres', NULL), ('${C.twinB}', '[P] Twin Acres', NULL), ('${C.jones}', '[P] Jones', 'PA-5');
    ${pricing}
    ${Object.entries(ORDERS).map(([k, [cust, lines]], oi) => `INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw, order_date)
        VALUES ('${uid(`e${oi + 1}`)}', '[P] ${k}', '${cust}', 'confirmed', false, DATE '2026-11-${10 + oi}');
      ${lines.map(([prod, total], li) => `INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit,
          total_units_needed, total_price, profit, net_margin, quantity_delivered, quantity_remaining, unit_size)
        VALUES ('${uid(`f${oi + 1}${li}`)}', '${uid(`e${oi + 1}`)}', '${prod}', '[P] product ${prod === P.x ? 0 : 1}', ${total}, 1, 1, ${total}, ${total - 1}, 50, 0, 1, 'Gal');`).join('\n')}`).join('\n')}`);

  // BEFORE (red): the two Smith Farms accounts are one row.
  const before = profit('customer');
  const beforeProduct = profit('product');
  const beforeMonth = profit('month');
  const smithBefore = before.filter((r) => r.group_key.startsWith('[P] Smith Farms'));
  assert.equal(smithBefore.length, 1);
  assert.deepEqual(smithBefore[0], { group_key: '[P] Smith Farms', rev: 225, orders: 3 });
  console.log('[before] By Customer merges both Smith Farms accounts into one row:', JSON.stringify(smithBefore[0]));

  // The container's private report is live's reviewed one (same sweep digest as the allowlist's live pin).
  const preContract = contract();
  console.log(`[contract] before: ${preContract} (allowlist live pin ${pinned})`);
  assert.ok(preContract === pinned || process.env.PBC_ALLOW_PIN_MOVED === '1', 'container body differs from the live-pinned one');

  // APPLY, then a second apply is refused.
  const applied = run(candidate);
  assert.equal(applied.status, 0, applied.stderr);
  const again = run(candidate);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /PROFITABILITY_BY_CUSTOMER_ID_PREFLIGHT/);
  console.log('[apply] applied; a second apply is refused by the preflight');
  console.log(`[contract] after: ${contract()} (the allowlist pin this migration needs once applied)`);

  // AFTER (green): one row per customer, unique labels, each customer's own figures.
  const after = profit('customer');
  const mine = after.filter((r) => r.group_key.startsWith('[P]'));
  assert.deepEqual(mine.filter((r) => !r.group_key.startsWith('[P] Twin')), [
    { group_key: '[P] Jones', rev: 30, orders: 1 },
    { group_key: '[P] Smith Farms (#PA-1)', rev: 155, orders: 2 },
    { group_key: '[P] Smith Farms (#PA-2)', rev: 70, orders: 1 },
  ]);
  // No account numbers: the full customer id tells them apart.
  assert.deepEqual(mine.filter((r) => r.group_key.startsWith('[P] Twin')), [
    { group_key: `[P] Twin Acres (${C.twinA})`, rev: 10, orders: 1 },
    { group_key: `[P] Twin Acres (${C.twinB})`, rev: 20, orders: 1 },
  ]);
  assert.equal(new Set(after.map((r) => r.group_key)).size, after.length, 'every group_key is unique');
  console.log('[after] one row per customer:', JSON.stringify(mine));
  const sum = (rows, k) => rows.reduce((s, r) => s + r[k], 0);
  assert.equal(sum(after, 'rev'), sum(before, 'rev'), 'total revenue unchanged');
  assert.deepEqual(profit('product'), beforeProduct, 'By Product unchanged');
  assert.deepEqual(profit('month'), beforeMonth, 'By Month unchanged');
  console.log('[after] total revenue, By Product and By Month are unchanged');

  // #2969: the Orders card. Grouped By Product counts the two-line order twice; By Month and the detail agree on 6.
  const summary = (by) => asAdmin(`SELECT order_count::int AS n FROM public.get_sales_summary_report('${by}', DATE '2026-11-01', DATE '2026-11-30')`);
  const byProduct = sum(summary('product'), 'n');
  const byCustomer = sum(summary('customer'), 'n');
  const byMonth = sum(summary('month'), 'n');
  const detail = asAdmin(`SELECT DISTINCT order_number FROM public.get_sales_detail_report(DATE '2026-11-01', DATE '2026-11-30')`).length;
  assert.equal(detail, 6);
  assert.equal(byProduct, 7, 'By Product adds the two-line order twice (the bug the card had)');
  assert.equal(byMonth, detail, 'By Month adds up to the distinct orders');
  assert.equal(byCustomer, 6);
  console.log(`[#2969] orders: detail distinct=${detail}, sum over By Product=${byProduct} (wrong), By Month=${byMonth} (= detail)`);

  console.log('\nPROFITABILITY_BY_CUSTOMER_ID_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
