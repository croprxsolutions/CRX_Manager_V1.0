#!/usr/bin/env node
/**
 * Real-schema proof for 20270315170000_return_credit_invoice_line.sql: A2 (a return credits the exact posted invoice
 * line it reverses) and decision 17 (a damaged line doesn't go back to stock by default).
 *
 * Builds the checked-in production baseline in a network-disabled PostgreSQL container, replays every migration before
 * the candidate (#2066 included), seeds invented users, two customers and a product, then:
 *   1. BEFORE: smoke-return-credit-invoice-line.sql fails each A2 case (1, 2, 2b, 3, 4, 5, 8, 9, 11) with its own words,
 *      none because its fixture failed; the guards (6, 7, 10) pass; the covering chains are recorded;
 *   2. AUTOCOMMIT: run statement by statement the file stops at its preflight and changes nothing;
 *   3. APPLY (committed): POSTFLIGHT_OK;
 *   4. AFTER: the new chain passes (all 11 cases); every covering chain that passed before still passes; #2066's chain
 *      differs only where A2 changes the rule on purpose (see A2_CHANGES_2066);
 *   5. RE-APPLY: refused by the preflight;
 *   6. ROLLBACK: re-emitting the four pinned bodies and dropping what A2 added restores the BEFORE behaviour.
 *
 * Run: node scripts/smoke/prove-return-credit-invoice-line-real-schema.mjs   (needs Docker)
 * Prints RETURN_CREDIT_INVOICE_LINE_PROOF_PASS on success. UNDO_PATHS_CONTAINER=<name> names the container.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NAME, ROOT, buildContainer, docker, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';

const CANDIDATE = '20270315170000_return_credit_invoice_line.sql';
const SMOKE = path.join(ROOT, 'scripts', 'smoke');
const NEW_CHAIN = 'smoke-return-credit-invoice-line.sql';
const TAX_CHAIN = 'smoke-return-tax-change.sql';
const COVERING = ['smoke-split-payer-return-credit.sql', 'smoke-credit-tax-ledger.sql', 'smoke-sales-tax.sql',
  'smoke-standing-grower-discount.sql', 'smoke-billing-m4-switch.sql', 'smoke-return-credit-chain.sql',
  'smoke-cancel-return-chain.sql', 'smoke-supplier-pricing-phase3-return-policy.sql'];
const FUNCTIONS = [
  'public._create_return_intent_impl_20260812(jsonb,jsonb,text)',
  'public._receive_return_intent_impl_20260812(uuid,uuid,text)',
  'public._issue_return_credit_intent_impl_20260812(uuid,uuid,text)',
  'public._issue_return_credit_impl(uuid,uuid,text)',
];
const HELPERS = [
  'public.get_return_line_sources(uuid, uuid)',
  'public._return_price_from_invoice_lines_20270315(uuid, text)',
  'public._return_store_lot_allocation_20270315(uuid, uuid)',
  'public._return_line_lot_allocation_20270315(uuid, uuid, uuid, uuid, numeric, uuid)',
  'public._return_lot_part_cents_20270315(numeric, bigint, numeric, bigint, numeric)',
  'public._return_lot_use_20270315(uuid, uuid)',
  'public._return_line_lots_20270315(uuid, uuid, uuid)',
];
const pid = (s) => `7e000000-0000-4000-8000-${String(s).padStart(12, '0')}`;
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const pgArgs = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t'];

// Each A2 case and the words its BEFORE failure must carry.
const RED = [
  ['1', /\(1\) a return of 2 billed at \$46\.80 credited 9760 cents, want 9360/, 'order $48.80, billed $46.80: credits the order price'],
  ['2', /\(2\) (a return of 2 picked from lot B credited|the return of 2 picked from lot B failed)/, 'staff pick of lot B is ignored'],
  ['2b', /\(2b\) (a return of 6 picked from a line billed for 5 was accepted|the over-pick refusal is not)/, 'picking more than a line billed is not refused'],
  ['3', /\(3\) (a return of 4 across two invoices credited|the return across two invoices failed)/, 'partial across two invoices: not priced per line'],
  ['4', /\(4\) (after a \$100 lot was credited, one unit of the \$110 lot credited|one unit of the \$110 lot after a credited \$100 lot failed)/, 'Sol $100/$110'],
  ['5', /\(5\) (after a \$100 lot was credited, one unit of the \$50 lot credited|one unit of the \$50 lot after a credited \$100 lot failed)/, 'Sol $100/$50'],
  ['8', /\(8\) credited more than paid/, 'never more than paid'],
  ['9', /\(9\) (a return of 8 with 3 of them on an untaxed draft was accepted|the draft refusal is not)/, 'units on an untaxed draft are not held'],
  ['11', /\(11\) (an order-price return on a line billed at \$100 and \$110 credited|the order-price return on a line billed at two prices failed: RETURN_REPRICE_MIXED_RATES)/, '#2066 refuses an order-price line billed at two prices'],
];
const GUARDS = [['6', 'split payer credited on its own line'], ['7', 'one taxed lot credits its share'], ['10', 'decision 17: damaged without the tick does not restock; re-ticked does']];

// #2066's chain after A2: every case that made a return of units still on a draft now waits at create (A2: units on a
// draft wait, with or without tax; Mason 26 Nov); H credits the 4 units from the first, untaxed lot they came from
// (oldest first, not a pool of both lots); N: units on no invoice get no credit (Taha, 27 Nov), so the return is no
// longer refused; T: the mixed-unit line is refused at create (same code, earlier, before anything is restocked).
// U flips to pass (A2-aware). Nothing else may differ.
const A2_CHANGES_2066 = {
  A: /^setup failed: RETURN_UNITS_ON_DRAFT/, B: /^setup failed: RETURN_UNITS_ON_DRAFT/, D: /^setup failed: RETURN_UNITS_ON_DRAFT/,
  E: /^setup failed: RETURN_UNITS_ON_DRAFT/, 'F/G': /^failed: RETURN_UNITS_ON_DRAFT/, J: /^setup failed: RETURN_UNITS_ON_DRAFT/,
  L: /^setup failed: RETURN_UNITS_ON_DRAFT/, M: /^setup failed: RETURN_UNITS_ON_DRAFT/, O: /^setup failed: RETURN_UNITS_ON_DRAFT/,
  'R 10': /^setup failed: RETURN_UNITS_ON_DRAFT/, 'R -1': /^setup failed: RETURN_UNITS_ON_DRAFT/,
  I: /^crediting units on a taxed draft failed: RETURN_UNITS_ON_DRAFT/, K: /^crediting units on a taxed draft failed: RETURN_UNITS_ON_DRAFT/,
  Q: /^the rep's refusal is not RETURN_SPLIT_INVOICE_NOT_VISIBLE: RETURN_UNITS_ON_DRAFT/,
  H: /^the credit is \d+ cents, want 4\/10 of both posted invoices \d+$/,
  N: /^a return of an uninvoiced line was received on a sale with a discounted invoice$/,
  T: /^setup failed: RETURN_CREDIT_UNIT_MISMATCH$/,
};

function seed() {
  seedUsers();
  // A second admin and rep, so the covering chains have what they need.
  for (const [user, role] of [[pid('a5'), 'admin'], [pid('a6'), 'sales_rep']]) {
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${user}', '${user}@example.invalid',
      '{"full_name":"[PROVER] ${role} 2","role":"${role}"}'::jsonb) ON CONFLICT (id) DO NOTHING;`);
  }
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, created_at) VALUES
      ('${pid('c1')}', '[PROVER] A2 Farm', true, now() - interval '3 minutes'),
      ('${pid('c2')}', '[PROVER] A2 Landlord', true, now() - interval '2 minutes') ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
      ('${pid('f1')}', '[PROVER] A2 Herbicide', 'A2-1', 'liquid', 'gal', 'gal', 'oz', 'gal', 24, 30, 30, 30, 1, true)
      ON CONFLICT (id) DO NOTHING;
    UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      SELECT '${pid('f1')}', 'Main Warehouse', 'gal', 100000, 0, 0
       WHERE NOT EXISTS (SELECT 1 FROM public.inventory WHERE product_id = '${pid('f1')}');
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
}

/** Run a chain file in a rolled-back transaction. */
function chain(file) {
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/chain.sql'], { input: lf(path.join(SMOKE, file)) });
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'],
    { input: 'BEGIN;\n\\i /tmp/chain.sql\nROLLBACK;\n', allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const errors = out.split(/\r?\n/).filter((l) => /ERROR:/.test(l));
  const pass = errors.length > 0 && /ERROR:\s+SMOKE_PASS_ROLLBACK\b/.test(errors.at(-1));
  return { pass, fail: pass ? '' : (/SMOKE_FAIL[^\n]*/.exec(out)?.[0] ?? /ERROR:[^\n]*/.exec(out)?.[0] ?? out.slice(-600)) };
}

function expectBefore(phase) {
  const r = chain(NEW_CHAIN);
  assert.ok(!r.pass, `${phase}: the new chain must fail before A2`);
  assert.match(r.fail, /^SMOKE_FAIL:/, `${phase}: the chain did not reach its cases: ${r.fail}`);
  const broken = [...r.fail.matchAll(/\((\d+b?)\) setup failed: [^;]*/g)].map((m) => m[0]);
  assert.deepEqual(broken, [], `${phase}: a fixture failed, so its case proves nothing: ${broken.join(' | ')}`);
  for (const [label, words, what] of RED) {
    assert.ok(words.test(r.fail), `${phase}: case ${label} (${what}) did not fail as expected: ${r.fail}`);
    const detail = new RegExp(`\\(${label}\\) [^;]*`).exec(r.fail)?.[0];
    console.log(`[case] ${phase} ${label} RED as expected (${what}): ${detail}`);
  }
  for (const [label, what] of GUARDS) {
    assert.ok(!new RegExp(`\\(${label}\\) `).test(r.fail), `${phase}: guard ${label} (${what}) must already pass: ${r.fail}`);
    console.log(`[case] ${phase} ${label} guard passes (${what})`);
  }
}

function covering(phase, required) {
  const passed = new Set();
  for (const name of COVERING) {
    const r = chain(name);
    if (r.pass) passed.add(name);
    else if (required?.has(name)) assert.fail(`${phase}: ${name} passed before the candidate and fails after it: ${r.fail}`);
    else console.log(`[prover] ${phase}: ${name} does not pass in this database (not required): ${r.fail.slice(0, 200)}`);
  }
  console.log(`[prover] ${phase}: ${passed.size}/${COVERING.length} covering chains pass: ${[...passed].join(', ')}`);
  return passed;
}

/** #2066's chain after A2: only the documented A2 changes, every one of them. */
function expectTaxChainAfter() {
  const r = chain(TAX_CHAIN);
  assert.ok(!r.pass, 'AFTER: #2066\'s chain is expected to show the A2 changes');
  const entries = r.fail.replace(/^SMOKE_FAIL return tax change:\s*/, '').split(/;\s*/).filter(Boolean)
    .map((e) => /^\(([^)]+)\)\s+(.*)$/.exec(e.trim())).filter(Boolean);
  const seen = new Set();
  for (const [, label, text] of entries) {
    const want = A2_CHANGES_2066[label];
    assert.ok(want, `AFTER: #2066 case ${label} changed in a way A2 does not intend: ${text}`);
    assert.match(text, want, `AFTER: #2066 case ${label}: ${text}`);
    seen.add(label);
  }
  assert.deepEqual([...seen].sort(), Object.keys(A2_CHANGES_2066).sort(), `AFTER: #2066's chain: expected exactly the A2 changes: ${r.fail}`);
  console.log(`[case] 4c AFTER #2066 chain: only the intended A2 changes (${seen.size}): returns of units on a draft wait; H from its own lot; N no credit for units on no invoice; T refused at create; U flipped`);
}

async function main() {
  buildContainer({ stopBefore: CANDIDATE });
  seed();
  // 1. BEFORE
  expectBefore('BEFORE');
  const passedBefore = covering('BEFORE');
  for (const name of ['smoke-split-payer-return-credit.sql', 'smoke-credit-tax-ledger.sql', 'smoke-sales-tax.sql']) {
    assert.ok(passedBefore.has(name), `BEFORE: ${name} must pass in this database`);
  }
  assert.ok(chain(TAX_CHAIN).pass, 'BEFORE: #2066\'s chain must pass before A2');
  const md5s = () => FUNCTIONS.map((f) => scalar(`SELECT md5(prosrc) FROM pg_proc WHERE oid = '${f}'::regprocedure;`)).join(',');
  const oldMd5 = md5s();
  const oldBodies = FUNCTIONS.map((f) => docker(pgArgs, { input: `SELECT pg_get_functiondef('${f}'::regprocedure);` }).stdout.trim());
  // 2. AUTOCOMMIT
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/cand.sql'], { input: lf(path.join(ROOT, 'supabase', 'migrations', CANDIDATE)) });
  const auto = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '/tmp/cand.sql'], { allowFailure: true });
  assert.notEqual(auto.status, 0);
  assert.match(`${auto.stdout}\n${auto.stderr}`, /RETURN_CREDIT_INVOICE_LINE_NOT_IN_TRANSACTION|"pg_temp\.return_credit_invoice_line_tx" does not exist/);
  assert.equal(md5s(), oldMd5, 'AUTOCOMMIT: a function changed');
  assert.equal(scalar(`SELECT to_regclass('public.return_item_sources') IS NULL;`), 't', 'AUTOCOMMIT: the table was created');
  console.log('[case] 2 AUTOCOMMIT: run statement by statement, the file stops at its preflight and changes nothing');
  // 3. APPLY
  const applied = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/cand.sql'], { allowFailure: true });
  assert.equal(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);
  assert.match(applied.stderr, /RETURN_CREDIT_INVOICE_LINE_POSTFLIGHT_OK/);
  console.log('[case] 3 APPLY: committed, POSTFLIGHT_OK');
  // 4. AFTER
  const after = chain(NEW_CHAIN);
  assert.ok(after.pass, `AFTER: the new chain fails: ${after.fail}`);
  console.log('[case] 4a AFTER: all 11 cases pass: $46.80 billed credits $93.60; a picked line credits from that line and an over-pick is refused; a return across two invoices credits each line its own rate ($193.20, then $93.60, together what was billed); after a credited $100 lot one unit credits its own $110 (or $50) lot; a split payer credits its own line; one taxed lot; never more than paid; units on a draft wait; damaged without the tick does not restock; an older order-price return on a line billed at two prices is priced from its line at receive');
  covering('AFTER', passedBefore);
  console.log('[case] 4b AFTER: every covering chain that passed before still passes');
  expectTaxChainAfter();
  // 5. RE-APPLY
  const again = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/cand.sql'], { allowFailure: true });
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /RETURN_CREDIT_INVOICE_LINE_PREFLIGHT: already applied/);
  console.log('[case] 5 RE-APPLY: refused by the preflight');
  // 6. ROLLBACK
  psql(`BEGIN;\n${oldBodies.join(';\n')};\n${HELPERS.map((h) => `DROP FUNCTION ${h};`).join('\n')}
    UPDATE public.return_items SET priced_from = 'billed_share' WHERE priced_from = 'invoice_lines';
    ALTER TABLE public.return_items DROP CONSTRAINT return_items_priced_from_check;
    ALTER TABLE public.return_items ADD CONSTRAINT return_items_priced_from_check CHECK (priced_from IN ('order_price', 'billed_share', 'unrecorded'));
    DROP TABLE public.return_item_sources;\nCOMMIT;`);
  assert.equal(md5s(), oldMd5, 'ROLLBACK: the bodies are not the pinned ones');
  expectBefore('ROLLBACK');
  assert.ok(chain(TAX_CHAIN).pass, 'ROLLBACK: #2066\'s chain must pass again');
  console.log('[case] 6 ROLLBACK: re-emitting the pinned bodies and dropping what A2 added restores the BEFORE behaviour');
  console.log('RETURN_CREDIT_INVOICE_LINE_PROOF_PASS');
}

try { await main(); } finally { if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
