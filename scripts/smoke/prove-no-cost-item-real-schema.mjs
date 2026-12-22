#!/usr/bin/env node
/**
 * Real-schema proof for 20270429180000_no_cost_item_products (contract:
 * docs/plans/2026-12-20-zero-cost-products-and-quote-line-release-CONTRACT.md, Mason 2026-12-21 M1-M5).
 * Builds the production baseline plus every migration before the candidate (Docker, no network), runs the red case,
 * applies the candidate, then runs every case signed in through PostgREST's role (authenticated).
 *   red      Before: a quote line of a $0-cost product is refused COST_BASIS_REQUIRED (the 2026-12-20 incident).
 *   mark     A rep cannot mark; an admin cannot mark a $5 product, cannot mark without a reason, cannot mark a
 *            product with history; an admin marks Water ($0, no history); the same key replays; the browser cannot
 *            read or write the mark; a new product cannot start marked; the mark cannot be removed; the cost cannot
 *            move off $0 through the governed pricing path.
 *   quote    A rep saves a quote with Water at $0 and a $10 product: Water's line records 0 cost and 0 profit.
 *            Water at $0.50 is refused PRICE_FIXED_AT_ZERO; an unmarked $0 product is still refused.
 *   copy     duplicate_quote copies the Water line at 0 cost.
 *   version  A saved version restores with the Water line at 0 cost.
 *   convert  The booking converts: the Water order line has price 0, cost 0, profit 0; the commission row's profit is
 *            the $10 product's profit only.
 *   draw     A planned booking with Water draws down: the drawn Water line has cost 0.
 *   order    An order edit setting Water to $0.50 is refused; an invoice line for Water at $0.50 is refused.
 * Run: node scripts/smoke/prove-no-cost-item-real-schema.mjs   (needs Docker). Prints NO_COST_ITEM_PROOF_PASS.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-nocost-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, ROOT, applyAsOneMessage, docker, NAME } =
  await import('./undo-paths/harness.mjs');
import { readFileSync } from 'node:fs';

const CANDIDATE = '20270429180000_no_cost_item_products.sql';
const { admin: ADMIN, rep: REP } = USERS;
const RUN = Date.now().toString(36);
const lit = (v) => (v === null ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
const j = (v) => `${lit(JSON.stringify(v))}::jsonb`;
const as = (uid, sql) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`, { allowFailure: true });
const asOwner = (sql) => psql(`BEGIN; ${claims(ADMIN)} ${sql} COMMIT;`, { allowFailure: true });
const err = (r) => (/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '').trim();
function ok(r, what) { assert.equal(r.status, 0, `${what}:\n${r.stdout}\n${r.stderr}`); return r.stdout; }
function refused(r, code, what) {
  assert.notEqual(r.status, 0, `${what}: expected ${code}, but it succeeded`);
  assert.match(err(r), new RegExp(code), `${what}: expected ${code}, got: ${err(r)}`);
}
const step = (s) => console.log(`[no-cost] ${s}`);

// Every registered smoke chain covering a function this candidate re-emits or reaches: a chain that passed before the
// candidate must pass after it (each runs in its own rolled-back transaction).
const COVERS = new Set(['save_quote', 'convert_quote_to_order', 'draw_down_quote', 'duplicate_quote', 'restore_quote_version',
  '_enforce_below_cost_line', 'transfer_job_to_invoice', 'get_admin_cost_fields', 'create_invoice_from_blend_ticket',
  'update_order_items', 'save_invoice', 'price_order']);
const SPECS = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'smoke', 'smoke-specs.json'), 'utf8')).specs;
const CHAINS = [...new Set(Object.entries(SPECS).filter(([k, v]) => v.chain && [k, ...(v.covers ?? [])].some((c) => COVERS.has(c)))
  .map(([, v]) => v.chain))];
// `withCandidate`: the candidate is installed inside the chain's own rolled-back transaction, so each chain runs
// without and with the candidate on the same seeded database.
function chain(name, withCandidate) {
  const file = `/tmp/nc-chain-${RUN}.sql`;
  docker(['cp', path.join(ROOT, 'scripts', 'smoke', name), `${NAME}:${file}`]);
  if (withCandidate) docker(['cp', path.join(ROOT, 'supabase', 'migrations', CANDIDATE), `${NAME}:/tmp/nc-candidate-${RUN}.sql`]);
  const install = withCandidate ? `\\i /tmp/nc-candidate-${RUN}.sql\n` : '';
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: `BEGIN;\n${install}\\i ${file}\nROLLBACK;\n`, allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const errors = [...out.matchAll(/ERROR:\s+([^\n]*)/g)].map((m) => m[1]);
  const pass = /SMOKE_PASS_ROLLBACK/.test(out) && errors.every((e) => e.startsWith('SMOKE_PASS_ROLLBACK'));
  return pass ? 'pass' : (/SMOKE_FAIL[^\n]*/.exec(out)?.[0] ?? /ERROR:[^\n]*/.exec(out)?.[0] ?? out.trim().slice(-200));
}

// The rollback text, inside one rolled-back transaction: installed then reversed, every replaced function is back to
// its exact pre-candidate body and the new objects are gone; once a product is marked it refuses.
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'no-cost-item-reverse.sql');
const BODIES = `SELECT string_agg(p.proname || '=' || md5(replace(p.prosrc, chr(13), '')), ',' ORDER BY p.proname) FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('_snapshot_quote_item_cost',
  '_enforce_below_cost_line', '_convert_quote_to_order_owner_impl', '_draw_down_quote_below_cost_impl_20260810',
  '_duplicate_quote_below_cost_impl_20260810', '_restore_quote_version_owner_impl', '_job_transfer_line_price_20270207',
  'get_admin_cost_fields', 'mark_product_no_cost_item', '_is_no_cost_item', '_guard_product_no_cost_item',
  '_enforce_no_cost_item_line')`;
function reverseRun(installFirst) {
  docker(['cp', REVERSE, `${NAME}:/tmp/nc-reverse-${RUN}.sql`]);
  docker(['cp', path.join(ROOT, 'supabase', 'migrations', CANDIDATE), `${NAME}:/tmp/nc-candidate-${RUN}.sql`]);
  const install = installFirst ? `\\i /tmp/nc-candidate-${RUN}.sql\n` : '';
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
    { input: `BEGIN;\n${install}\\i /tmp/nc-reverse-${RUN}.sql\n${BODIES};\nSELECT count(*) FROM information_schema.columns WHERE table_name = 'products' AND column_name LIKE 'no_cost_item%';\nROLLBACK;\n`, allowFailure: true });
}
const runChains = (phase) => Object.fromEntries(CHAINS.map((n) => { const r = chain(n, phase === 'AFTER'); console.log(`[no-cost] ${phase} chain ${n}: ${r}`); return [n, r]; }));

function priceProduct(product, cost, price, tag) {
  ok(asOwner(`SELECT public.apply_product_pricing_change_set((r->>'change_set_id')::uuid, r->>'request_fingerprint', '${ADMIN}', 'nc-apply-${tag}')
    FROM (SELECT public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', '${product}', 'row_version', (SELECT pricing_version FROM public.products WHERE id = '${product}'),
      'pricing_mode', 'price_driven', 'new_cost', '${cost}', 'tier1_price', '${price}', 'tier2_price', '${price}',
      'tier3_price', '${price}', 'change_reason', 'no-cost prover fixture')), '${ADMIN}', 'nc-preview-${tag}') AS r) x;`), `price ${tag}`);
}
function pricing(product, cost, price, tag) {
  return asOwner(`SELECT public.apply_product_pricing_change_set((r->>'change_set_id')::uuid, r->>'request_fingerprint', '${ADMIN}', 'nc-apply-${tag}')
    FROM (SELECT public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', '${product}', 'row_version', (SELECT pricing_version FROM public.products WHERE id = '${product}'),
      'pricing_mode', 'price_driven', 'new_cost', '${cost}', 'tier1_price', '${price}', 'tier2_price', '${price}',
      'tier3_price', '${price}', 'change_reason', 'no-cost prover fixture')), '${ADMIN}', 'nc-preview-${tag}') AS r) x;`);
}

const P = { water: randomUUID(), fert: randomUUID(), zero: randomUUID(), used: randomUUID(), basis: randomUUID() };
const CUSTOMER = randomUUID();
function addProduct(k, id) {
  ok(asOwner(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
    VALUES ('${id}', '[NC ${RUN}] ${k} ${id.slice(0, 4)}', 'gal', 'liquid', 'Gal');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
    VALUES ('${id}', 'Main Warehouse', 5000, 0, 'Gal');`), `product ${k}`);
}
function seedFixtures() {
  for (const [k, id] of Object.entries(P)) addProduct(k, id);
  priceProduct(P.water, '0.00', '0.00', `water-${RUN}`);
  priceProduct(P.fert, '6.00', '10.00', `fert-${RUN}`);
  priceProduct(P.zero, '0.00', '0.00', `zero-${RUN}`);
  priceProduct(P.used, '4.00', '9.00', `used-${RUN}`);
  ok(asOwner(`INSERT INTO public.customers (id, farm_name) VALUES ('${CUSTOMER}', '[NC ${RUN}] Farm'),
    ('${randomUUID()}', '[NC ${RUN}] Farm 2'), ('${randomUUID()}', '[NC ${RUN}] Farm 3');`), 'customers');
  // More people, so the covering chains that need a second admin or rep, or an office user, can run.
  ok(psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('7c7a0000-0000-4000-8000-0000000000b1', 'nc-admin2@example.invalid', '{"full_name":"[NC] Admin 2","role":"admin"}'::jsonb),
    ('7c7a0000-0000-4000-8000-0000000000b2', 'nc-rep2@example.invalid', '{"full_name":"[NC] Rep 2","role":"sales_rep"}'::jsonb),
    ('7c7a0000-0000-4000-8000-0000000000b3', 'nc-office@example.invalid', '{"full_name":"[NC] Office","role":"office"}'::jsonb);`,
    { allowFailure: true }), 'extra users');
}

const line = (product, price, qty, sort) => ({ product_id: product, sort_order: sort, calc_mode: 'units_direct',
  total_units_needed: qty, price_per_unit: price, current_cost: 0, unit_size: 'Gal', acres: 0 });
function saveQuote(uid, tag, items, { planned = false } = {}) {
  return as(uid, `SELECT public.save_quote(NULL::uuid, ${j({ quote_number: `QNC-${RUN}-${tag}`, customer_id: CUSTOMER,
    status: 'draft', tier: 1, is_planned: planned, created_by: uid, salesman_id: REP,
    commission_split: { splits: [{ recipient: '[UNDO] Rep', recipient_user_id: REP, percentage: 100 }] } })},
    ${j([{ section_name: 'North', sort_order: 0, items }])}, ${lit(uid)}::uuid, 'nc-save-${RUN}-${tag}');`);
}
const quoteId = (tag) => scalar(`SELECT id FROM public.quotes WHERE quote_number = 'QNC-${RUN}-${tag}';`);
const waterLine = (quote) => scalar(`SELECT cost_at_quote_cents || '|' || round(price_per_unit, 2) || '|' || round(COALESCE(profit, 0), 2)
  FROM public.quote_items WHERE quote_id = '${quote}' AND product_id = '${P.water}';`);

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  seedFixtures();
  const before = runChains('BEFORE');
  const after = runChains('AFTER');
  const broken = CHAINS.filter((n) => before[n] === 'pass' && after[n] !== 'pass');
  assert.deepEqual(broken, [], `chains that passed before and fail after: ${broken.map((n) => `${n}: ${after[n]}`).join('; ')}`);
  assert.equal(after['smoke-no-cost-item.sql'], 'pass', 'the no-cost item smoke chain passes with the candidate');
  const original = scalar(`${BODIES};`);
  const reversed = reverseRun(true);
  assert.equal(reversed.status, 0, `rollback text:\n${reversed.stdout}\n${reversed.stderr}`);
  const [bodiesAfter, columnsAfter] = reversed.stdout.trim().split(/\r?\n/).filter(Boolean).slice(-2);
  assert.equal(bodiesAfter, original, 'the rollback restores every replaced function exactly and drops the new ones');
  assert.equal(columnsAfter, '0', 'the rollback drops the no-cost item columns');
  step('rollback: installed then reversed, every replaced function is back byte-for-byte and the new objects are gone');
  step(`regression: ${CHAINS.filter((n) => before[n] === 'pass').length} of ${CHAINS.length} covering chains pass without the candidate; every one still passes with it (same database)`);

  // red: the incident, before the candidate.
  refused(saveQuote(REP, 'red', [line(P.water, 0, 100, 0)]), 'COST_BASIS_REQUIRED', 'red: $0-cost quote line before');
  step('red: before the candidate a $0-cost product cannot be quoted (COST_BASIS_REQUIRED)');

  const apply = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), { allowFailure: true });
  assert.equal(apply.status, 0, `candidate apply:\n${apply.stdout}\n${apply.stderr}`);
  step('candidate applied (preflight and postflight passed)');

  // Only products added after the change can become no-cost items: the fixtures above are older, so the ones the
  // mark cases need are added again now.
  const mark = (uid, product, reason, key) => as(uid, `SELECT public.mark_product_no_cost_item('${product}', ${lit(reason)}, '${key}');`);
  const OLD_WATER = P.water;
  refused(mark(ADMIN, OLD_WATER, 'free', `nc-m0-${RUN}`), 'NO_COST_ITEM_NOT_NEW', 'a $0 product that existed before the change');
  refused(asOwner(`UPDATE public.products SET no_cost_eligible = true WHERE id = '${OLD_WATER}';`), 'NO_COST_ITEM_ELIGIBILITY_PERMANENT', 'make an old product eligible');
  for (const k of ['water', 'zero', 'used', 'basis']) { P[k] = randomUUID(); addProduct(k, P[k]); }
  priceProduct(P.water, '0.00', '0.00', `water-new-${RUN}`);
  priceProduct(P.zero, '0.00', '0.00', `zero-new-${RUN}`);
  priceProduct(P.used, '4.00', '9.00', `used-new-${RUN}`);
  assert.equal(scalar(`SELECT string_agg(no_cost_eligible::text, ',' ORDER BY product_name) FROM public.products WHERE id IN ('${P.water}', '${P.used}');`)
    .split(',').sort().join(','), 'false,true', 'a new $0 product is eligible; a new priced one is not');

  // mark
  refused(mark(REP, P.water, 'free', `nc-m1-${RUN}`), 'NOT_AUTHORIZED', 'rep marks');
  refused(mark(ADMIN, P.fert, 'free', `nc-m2-${RUN}`), 'NO_COST_ITEM_COST_NOT_ZERO', '$6 product');
  refused(mark(ADMIN, P.water, ' \t\n ', `nc-m3-${RUN}`), 'NO_COST_ITEM_REASON_REQUIRED', 'whitespace-only reason');
  ok(saveQuote(REP, 'used', [line(P.used, 9, 10, 0)]), 'history fixture');
  priceProduct(P.used, '0.00', '0.00', `used0-${RUN}`);
  refused(mark(ADMIN, P.used, 'free', `nc-m4-${RUN}`), 'NO_COST_ITEM_NOT_NEW', 'product once priced and sold');
  priceProduct(P.zero, '0.00', '1.00', `zero1-${RUN}`);
  refused(mark(ADMIN, P.zero, 'free', `nc-m6-${RUN}`), 'NO_COST_ITEM_NOT_NEW', '$0 cost but $1 tier prices');
  priceProduct(P.zero, '0.00', '0.00', `zero0-${RUN}`);
  refused(mark(ADMIN, P.zero, 'free', `nc-m7-${RUN}`), 'NO_COST_ITEM_NOT_NEW', '$0 now but once priced $1');
  priceProduct(P.basis, '2.50', '3.00', `basis1-${RUN}`);
  priceProduct(P.basis, '0.00', '0.00', `basis0-${RUN}`);
  refused(mark(ADMIN, P.basis, 'free', `nc-m8-${RUN}`), 'NO_COST_ITEM_NOT_NEW', 'product that once had a cost');
  // A new $0 product that was on a spray job line, since deleted, is no longer eligible.
  const GONE = randomUUID(); addProduct('gone', GONE); priceProduct(GONE, '0.00', '0.00', `gone-${RUN}`);
  const GJOB = randomUUID();
  ok(asOwner(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, created_by)
    VALUES ('${GJOB}', 'NCG-${RUN}', '${CUSTOMER}', CURRENT_DATE, 'scheduled', 10, '${ADMIN}');
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, diluent_rate,
      customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
    VALUES ('${GJOB}', '${GONE}', 10, 'Gal', 1, 'Gal', 15, false, 0, 0, 0, '');
    DELETE FROM public.job_chemicals WHERE job_id = '${GJOB}';`), 'transient job line');
  assert.equal(scalar(`SELECT no_cost_eligible::text FROM public.products WHERE id = '${GONE}';`), 'false', 'a deleted job line still ends eligibility');
  refused(mark(ADMIN, GONE, 'free', `nc-m10-${RUN}`), 'NO_COST_ITEM_NOT_NEW', 'product once on a since-deleted job line');
  // A new, never-priced $0 product whose only trace is a kept purchase-cost record is refused.
  const POCOST = randomUUID(); addProduct('pocost', POCOST); priceProduct(POCOST, '0.00', '0.00', `pocost-${RUN}`);
  ok(asOwner(`SET LOCAL session_replication_role = replica;
    INSERT INTO public.purchase_order_item_cost_changes (purchase_order_id, purchase_order_item_id, product_id,
      old_unit_cost_cents, new_unit_cost_cents, quantity_received_at_change, source, reason, changed_by)
    VALUES ('${randomUUID()}', '${randomUUID()}', '${POCOST}', NULL, 450, 0, 'entered', 'removed draft line', '${ADMIN}');`), 'kept purchase cost');
  refused(mark(ADMIN, POCOST, 'free', `nc-m9-${RUN}`), 'purchase costs', 'product with a kept purchase cost');
  const first = ok(mark(ADMIN, P.water, 'Water is free to customers', `nc-m5-${RUN}`), 'admin marks water');
  const again = ok(mark(ADMIN, P.water, 'Water is free to customers', `nc-m5-${RUN}`), 'replay');
  assert.equal(again.trim(), first.trim(), 'the same key replays the same result');
  assert.equal(scalar(`SELECT no_cost_item || '|' || no_cost_item_reason || '|' || (no_cost_item_marked_by = '${ADMIN}') FROM public.products WHERE id = '${P.water}';`),
    'true|Water is free to customers|true');
  refused(as(REP, `SELECT no_cost_item FROM public.products WHERE id = '${P.water}';`), 'permission denied', 'rep reads mark');
  refused(as(ADMIN, `UPDATE public.products SET no_cost_item = false WHERE id = '${P.water}';`), 'permission denied', 'admin writes mark directly');
  refused(as(REP, `SELECT public._is_no_cost_item('${P.water}');`), 'permission denied', 'rep calls helper');
  refused(asOwner(`UPDATE public.products SET no_cost_item = false WHERE id = '${P.water}';`), 'NO_COST_ITEM_PERMANENT', 'unmark');
  refused(asOwner(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit, no_cost_item)
    VALUES ('${randomUUID()}', '[NC ${RUN}] born marked', 'gal', 'liquid', 'Gal', true);`), 'NO_COST_ITEM_RPC_REQUIRED', 'insert marked');
  refused(asOwner(`UPDATE public.products SET no_cost_item = true WHERE id = '${P.zero}';`), 'NO_COST_ITEM_RPC_REQUIRED', 'mark without RPC');
  refused(pricing(P.water, '1.00', '1.00', `water1-${RUN}`), 'NO_COST_ITEM_COST_LOCKED', 'cost off $0');
  refused(pricing(P.water, '0.00', '1.00', `water2-${RUN}`), 'NO_COST_ITEM_PRICE_LOCKED', 'tier price off $0');
  refused(asOwner(`UPDATE public.products SET tier1_price_per_acre = 2 WHERE id = '${P.water}';`), 'NO_COST_ITEM_PRICE_LOCKED', 'per-acre price off $0');
  const adminView = ok(as(ADMIN, `SELECT public.get_admin_cost_fields('products', ARRAY['${P.water}']::uuid[]) -> '${P.water}' ->> 'no_cost_item';`), 'admin view');
  assert.match(adminView, /true/);
  step('mark: only a product added after the change and never priced above $0; admin-only, needs $0 cost and $0 prices, a reason; replays; permanent; cost and prices locked; hidden from the browser');

  // quote
  ok(saveQuote(REP, 'q1', [line(P.water, 0, 100, 0), line(P.fert, 10, 10, 1)]), 'rep quotes water at $0');
  const Q1 = quoteId('q1');
  assert.equal(waterLine(Q1), '0|0.00|0.00');
  refused(saveQuote(REP, 'q2', [line(P.water, 0.5, 100, 0)]), 'PRICE_FIXED_AT_ZERO', 'water at $0.50');
  refused(saveQuote(REP, 'q3', [line(P.zero, 0, 100, 0)]), 'COST_BASIS_REQUIRED', 'unmarked $0 product');
  step('quote: Water at $0 saves with 0 cost and 0 profit; $0.50 refused; an unmarked $0 product still refused');

  // copy
  ok(as(REP, `SELECT public.duplicate_quote('${Q1}', '${REP}', 'nc-dup-${RUN}', NULL);`), 'duplicate');
  const copy = scalar(`SELECT q.id FROM public.quotes q WHERE q.id <> '${Q1}' AND EXISTS (SELECT 1 FROM public.quote_items qi
    WHERE qi.quote_id = q.id AND qi.product_id = '${P.water}') ORDER BY q.created_at DESC LIMIT 1;`);
  assert.equal(waterLine(copy), '0|0.00|0.00');
  step('copy: duplicate_quote copies the Water line at 0 cost');

  // version
  ok(as(ADMIN, `SELECT public.create_quote_version('${Q1}', '${ADMIN}', 'manual', 'nc-ver-${RUN}', (SELECT row_version FROM public.quotes WHERE id = '${Q1}'));`), 'version');
  const V = scalar(`SELECT id FROM public.quote_versions WHERE quote_id = '${Q1}' ORDER BY version_number DESC LIMIT 1;`);
  ok(as(ADMIN, `SELECT public.restore_quote_version('${Q1}', '${V}', '${ADMIN}', 'nc-restore-${RUN}', (SELECT row_version FROM public.quotes WHERE id = '${Q1}'), NULL);`), 'restore');
  assert.equal(waterLine(Q1), '0|0.00|0.00');
  step('version: a saved version restores with the Water line at 0 cost');

  // convert
  ok(asOwner(`UPDATE public.quotes SET status = 'sent' WHERE id = '${Q1}';`), 'send fixture');
  ok(as(ADMIN, `SELECT public.convert_quote_to_order('${Q1}', '${ADMIN}', 'nc-conv-${RUN}', (SELECT row_version FROM public.quotes WHERE id = '${Q1}'), NULL);`), 'convert');
  const ORDER = scalar(`SELECT id FROM public.orders WHERE quote_id = '${Q1}' ORDER BY created_at DESC LIMIT 1;`);
  assert.equal(scalar(`SELECT round(price_per_unit, 2) || '|' || round(cost_per_unit, 2) || '|' || cost_at_time_cents || '|' || round(profit, 2) FROM public.order_items
    WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`), '0.00|0.00|0|0.00');
  const fertProfit = scalar(`SELECT round(profit, 2) FROM public.order_items WHERE order_id = '${ORDER}' AND product_id = '${P.fert}';`);
  assert.equal(scalar(`SELECT round(total_profit, 2) FROM public.orders WHERE id = '${ORDER}';`), fertProfit);
  assert.equal(scalar(`SELECT string_agg(DISTINCT round(order_profit, 2)::text, ',') FROM public.commissions WHERE order_id = '${ORDER}';`), fertProfit);
  step(`convert: Water order line price 0, cost 0, profit 0; commission profit is the $10 product's only (${fertProfit})`);

  // order / invoice: a positive price is refused on every write path.
  refused(asOwner(`SELECT set_config('app.crx_below_cost_operation', 'update_order_items', true);
    UPDATE public.order_items SET price_per_unit = 0.50 WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`),
    'PRICE_FIXED_AT_ZERO', 'order line at $0.50');
  refused(asOwner(`SELECT set_config('app.crx_below_cost_operation', 'save_invoice', true);
    INSERT INTO public.invoices (id, invoice_number, customer_id, status, invoice_type) VALUES ('${randomUUID()}', 'INC-${RUN}', '${CUSTOMER}', 'draft', 'misc_charge');
    INSERT INTO public.invoice_items (invoice_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, sort_order)
    VALUES ((SELECT id FROM public.invoices WHERE invoice_number = 'INC-${RUN}'), '${P.water}', 'water', 10, 50, 500, 0, 0);`),
    'PRICE_FIXED_AT_ZERO', 'invoice line at $0.50');
  // Writes that touch only totals or cost fields (outside the below-cost trigger's column list) are held too.
  refused(asOwner(`UPDATE public.order_items SET total_price = 5 WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`),
    'PRICE_FIXED_AT_ZERO', 'order line total only');
  // A per-acre price never lands on a Water line: a units line clears it, a rate line is refused.
  ok(asOwner(`UPDATE public.quote_items SET price_per_acre = 2 WHERE quote_id = '${Q1}' AND product_id = '${P.water}';`), 'units line per-acre');
  assert.equal(scalar(`SELECT COALESCE(price_per_acre, 0)::text FROM public.quote_items WHERE quote_id = '${Q1}' AND product_id = '${P.water}';`), '0',
    'a units Water line stores no per-acre price');
  refused(asOwner(`UPDATE public.quote_items SET calc_mode = 'rate_acres', price_per_acre = 2 WHERE quote_id = '${Q1}' AND product_id = '${P.water}';`),
    'PRICE_FIXED_AT_ZERO', 'rate line per-acre price');
  refused(asOwner(`UPDATE public.order_items SET suggested_price = 1 WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`),
    'PRICE_FIXED_AT_ZERO', 'order line suggested price only');
  ok(asOwner(`UPDATE public.order_items SET cost_per_unit = 3, profit = -30 WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`), 'order line cost only');
  assert.equal(scalar(`SELECT round(cost_per_unit, 2) || '|' || round(profit, 2) FROM public.order_items
    WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`), '0.00|0.00', 'a cost-only write is put back to $0');
  const repRefusal = saveQuote(REP, 'q4', [line(P.water, 0.5, 100, 0)]);
  assert.doesNotMatch(`${repRefusal.stdout}${repRefusal.stderr}`, /NO_COST|no-cost|cost is/i, 'the rep refusal names only the price rule');
  // Spray job: a priced Water chemical line is refused when the job is saved; at $0 it saves with a $0 cost.
  const JOB = randomUUID();
  ok(asOwner(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, created_by)
    VALUES ('${JOB}', 'NCJ-${RUN}', '${CUSTOMER}', CURRENT_DATE, 'scheduled', 10, '${ADMIN}');`), 'job fixture');
  const jobLine = (price) => asOwner(`INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit,
      diluent_rate, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
    VALUES ('${JOB}', '${P.water}', 10, 'Gal', 1, 'Gal', 15, false, 0, ${price}, 0, '');`);
  refused(jobLine(50), 'PRICE_FIXED_AT_ZERO', 'job chemical line at $0.50');
  refused(asOwner(`INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit,
      diluent_rate, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
    VALUES ('${JOB}', '${P.water}', 10, 'Gal', 1, 'Gal', 15, false, 40, 0, 0, '');`), 'NO_COST_ITEM_COST_LOCKED', 'job chemical line with a manual cost');
  ok(jobLine(0), 'job chemical line at $0');
  assert.equal(scalar(`SELECT price_per_unit_cents || '|' || cost_per_unit_cents FROM public.job_chemicals WHERE job_id = '${JOB}';`), '0|0');
  step('order/invoice/job: a Water line at $0.50 is refused (order edit, invoice line, total-only edit, spray job line); a cost-only edit is put back to $0; the rep sees only the price rule');

  // draw
  ok(saveQuote(REP, 'book', [line(P.water, 0, 200, 0), line(P.fert, 10, 20, 1)], { planned: true }), 'booking');
  const BOOK = quoteId('book');
  ok(as(ADMIN, `SELECT public.create_quote_version('${BOOK}', '${ADMIN}', 'manual', 'nc-bver-${RUN}', (SELECT row_version FROM public.quotes WHERE id = '${BOOK}'));`), 'booking version');
  ok(asOwner(`UPDATE public.quotes SET status = 'sent' WHERE id = '${BOOK}';`), 'send booking');
  ok(as(ADMIN, `SELECT public.draw_down_quote('${BOOK}', ${j([{ product_id: P.water, quantity: 50 }, { product_id: P.fert, quantity: 5 }])},
    '${ADMIN}', 'nc-draw-${RUN}', NULL, (SELECT row_version FROM public.quotes WHERE id = '${BOOK}'));`), 'draw');
  assert.equal(scalar(`SELECT round(oi.price_per_unit, 2) || '|' || oi.cost_at_time_cents FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id
    WHERE o.quote_id = '${BOOK}' AND oi.product_id = '${P.water}' ORDER BY o.created_at DESC LIMIT 1;`), '0.00|0');
  step('draw: a booking with Water draws down at price 0, cost 0');

  const late = reverseRun(false);
  assert.notEqual(late.status, 0, 'the rollback must refuse once a product is marked');
  assert.match(`${late.stdout}${late.stderr}`, /NO_COST_ITEM_ROLLBACK_REFUSED/);
  step('rollback: refused once a product is marked (forward-only from the first mark)');

  console.log('NO_COST_ITEM_PROOF_PASS');
} finally {
  if (process.env.CRX_PROVER_KEEP !== '1') removeContainer();
}
