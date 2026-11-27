#!/usr/bin/env node
/**
 * Real-schema proof for A2 (a return credits the exact posted invoice line it reverses) and decision 17 (a damaged
 * line doesn't go back to stock by default).
 *
 * RED-FIRST SKELETON (27 Nov): the A2 migration does not exist yet. This builds the checked-in production baseline in
 * a network-disabled PostgreSQL container, replays every migration on this branch (#2066 included), seeds invented
 * users, two customers and a product, then runs smoke-return-credit-invoice-line.sql and checks the BEFORE picture:
 *   - every A2 case (1, 2, 2b, 3, 4, 5, 8, 9) fails with its own label, none of them because its fixture failed;
 *   - the guards (6: split payer on its own line; 7: one taxed lot; 10: decision 17) already pass.
 * The build adds, in #2066's prover pattern: AUTOCOMMIT stops at the preflight, APPLY (POSTFLIGHT_OK), AFTER (the chain
 * passes; the covering return chains still pass), RE-APPLY refused, ROLLBACK restores BEFORE; and a two-session race
 * for the last units of one lot.
 *
 * Run: node scripts/smoke/prove-return-credit-invoice-line-real-schema.mjs   (needs Docker)
 * Prints A2_RED_PROOF_OK on success. UNDO_PATHS_CONTAINER=<name> names the container.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NAME, ROOT, USERS, buildContainer, docker, psql, removeContainer, seedUsers } from './undo-paths/harness.mjs';

const SMOKE = path.join(ROOT, 'scripts', 'smoke');
const NEW_CHAIN = 'smoke-return-credit-invoice-line.sql';
const pid = (s) => `7e000000-0000-4000-8000-${String(s).padStart(12, '0')}`;
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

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
];
const GUARDS = [['6', 'split payer credited on its own line'], ['7', 'one taxed lot credits its share'], ['10', 'decision 17: damaged without the tick does not restock; re-ticked does']];

function seed() {
  seedUsers();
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
  const setup = /\((\d+b?)\) setup failed: [^;]*/g;
  const broken = [...r.fail.matchAll(setup)].map((m) => m[0]);
  assert.deepEqual(broken, [], `${phase}: a fixture failed, so its case proves nothing: ${broken.join(' | ')}`);
  for (const [label, words, what] of RED) {
    const m = words.exec(r.fail);
    assert.ok(m, `${phase}: case ${label} (${what}) did not fail as expected: ${r.fail}`);
    const detail = new RegExp(`\\(${label}\\) [^;]*`).exec(r.fail)?.[0] ?? m[0];
    console.log(`[case] ${label} RED as expected (${what}): ${detail}`);
  }
  for (const [label, what] of GUARDS) {
    assert.ok(!new RegExp(`\\(${label}\\) `).test(r.fail), `${phase}: guard ${label} (${what}) must already pass: ${r.fail}`);
    console.log(`[case] ${label} guard passes (${what})`);
  }
  return r.fail;
}

async function main() {
  assert.ok(USERS.admin, 'harness users');
  buildContainer();
  seed();
  expectBefore('BEFORE');
  console.log(`A2_RED_PROOF_OK: ${RED.length} A2 cases fail as expected, ${GUARDS.length} guards pass (no A2 migration yet)`);
}

try { await main(); } finally { if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
