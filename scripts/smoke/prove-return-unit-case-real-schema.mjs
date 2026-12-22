#!/usr/bin/env node
/**
 * Real-schema proof for 20270429230200_return_unit_case.sql: the same unit spelled differently on an order line and on
 * its posted invoice line (Gal / gal) is one unit in the return path; a different unit is still refused.
 *
 * Builds the checked-in production baseline in a network-disabled PostgreSQL container, replays every migration before
 * the candidate, seeds invented users, two customers and a product, then:
 *   1. BEFORE: smoke-return-unit-case.sql fails the spelling cases (U1, U2, U4, U6) with their own words, and passes the
 *      guards (U3's over-credit refusals are exercised only once U2 works; U5, a different unit, already holds);
 *   2. APPLY the candidate as one message (its own preflight pins the 14 live bodies, its postflight checks the helper);
 *   3. AFTER: the same chain passes (SMOKE_PASS_ROLLBACK) and the split-payer return chain gives the same result as before;
 *   4. REVERSE: return-unit-case-reverse.sql restores the old bodies, drops the helpers and the ledger row, and the old behavior returns.
 *
 * Run: node scripts/smoke/prove-return-unit-case-real-schema.mjs   (needs Docker)
 * Prints RETURN_UNIT_CASE_PROOF_PASS on success. UNDO_PATHS_CONTAINER=<name> names the container;
 * CRX_PROVER_KEEP_CONTAINER=1 keeps it.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NAME, ROOT, applyAsOneMessage, buildContainer, docker, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';

const CANDIDATE = '20270429230200_return_unit_case.sql';
const SMOKE = path.join(ROOT, 'scripts', 'smoke');
const NEW_CHAIN = 'smoke-return-unit-case.sql';
// The older return chains (A2, tax change, cancel, bill-rest) no longer run to completion on current staging even before this
// change (their fixtures predate later billing rules and CI does not run them), so only the chain that does is compared.
const COVERING = ['smoke-split-payer-return-credit.sql'];
const pid = (s) => `7e000000-0000-4000-8000-${String(s).padStart(12, '0')}`;
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

function seed() {
  if (process.env.CRX_PROVER_REUSE !== '1') seedUsers();
  for (const [user, role] of [[pid('a5'), 'admin'], [pid('a6'), 'sales_rep']]) {
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${user}', '${user}@example.invalid',
      '{"full_name":"[PROVER] ${role} 2","role":"${role}"}'::jsonb) ON CONFLICT (id) DO NOTHING;`);
  }
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, created_at) VALUES
      ('${pid('c1')}', '[PROVER] Unit Farm', true, now() - interval '3 minutes'),
      ('${pid('c2')}', '[PROVER] Unit Landlord', true, now() - interval '2 minutes') ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
      ('${pid('f1')}', '[PROVER] Unit Herbicide', 'UNIT-1', 'liquid', 'gal', 'gal', 'oz', 'gal', 24, 30, 30, 30, 1, true),
      ('${pid('f2')}', '[PROVER] Unit Capital Herbicide', 'UNIT-CAP', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 24, 30, 30, 30, 1, true)
      ON CONFLICT (id) DO NOTHING;
    UPDATE public.products SET created_at = now() + interval '1 hour' WHERE id = '${pid('f2')}';
    UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      SELECT '${pid('f1')}', 'Main Warehouse', 'gal', 100000, 0, 0
       WHERE NOT EXISTS (SELECT 1 FROM public.inventory WHERE product_id = '${pid('f1')}');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      SELECT '${pid('f2')}', 'Main Warehouse', 'Gal', 100000, 0, 0
       WHERE NOT EXISTS (SELECT 1 FROM public.inventory WHERE product_id = '${pid('f2')}');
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

async function main() {
  if (process.env.CRX_PROVER_REUSE !== '1') buildContainer({ stopBefore: CANDIDATE });
  seed();

  // 1. BEFORE
  const before = chain(NEW_CHAIN);
  console.log('BEFORE:', before.pass ? 'PASS (unexpected)' : before.fail);
  assert.ok(!before.pass, 'the chain must fail before the fix');
  assert.match(before.fail, /^SMOKE_FAIL:/, `the chain did not reach its cases: ${before.fail}`);
  assert.doesNotMatch(before.fail, /setup failed/, `a fixture failed, so its case proves nothing: ${before.fail}`);
  for (const label of ['U1', 'U4', 'U6']) assert.match(before.fail, new RegExp(`\\(${label}\\)`), `case ${label} did not fail before the fix`);
  assert.doesNotMatch(before.fail, /\(U5\)/, 'a different unit must already be refused before the fix');
  const covering = Object.fromEntries(COVERING.map((f) => [f, chain(f)]));
  for (const [f, r] of Object.entries(covering)) console.log(`BEFORE covering ${f}: ${r.pass ? 'pass' : `FAIL ${r.fail}`}`);

  // 2. APPLY. Statement by statement (autocommit) the file refuses before it changes anything ...
  const loose = psql(lf(path.join(ROOT, 'supabase', 'migrations', CANDIDATE)), { allowFailure: true });
  assert.notEqual(loose.status, 0, 'the file must refuse to run outside one transaction');
  assert.match(loose.stderr, /RETURN_UNIT_CASE_NOT_IN_TRANSACTION/);
  // ... and applies as one message, as the live apply sends it.
  const applied = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), { allowFailure: true });
  assert.equal(applied.status, 0, `the candidate did not apply:\n${applied.stderr}`);
  assert.equal(scalar("SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '20270429230200_return_unit_case';"), '1');

  // 3. AFTER
  const after = chain(NEW_CHAIN);
  console.log('AFTER:', after.pass ? 'SMOKE_PASS_ROLLBACK' : after.fail);
  assert.ok(after.pass, `the chain must pass after the fix: ${after.fail}`);
  for (const f of COVERING) {
    const r = chain(f);
    console.log(`AFTER covering ${f}: ${r.pass ? 'pass' : `FAIL ${r.fail}`}`);
    const norm = (t) => t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '#').replace(/[0-9a-f]{8}/g, '#');
    assert.equal(norm(r.fail), norm(covering[f].fail), `${f}: result changed (before ${covering[f].pass ? 'pass' : covering[f].fail}, after ${r.pass ? 'pass' : r.fail})`);
  }
  // the helper's grants
  assert.equal(scalar(`SELECT has_function_privilege('anon', 'public._return_unit_same_20261221(text,text)', 'EXECUTE')::text;`), 'false');
  // 4. REVERSE: the recovery script restores the behavior before the fix and removes the helpers and the ledger row
  const reversed = psql(lf(path.join(SMOKE, 'return-unit-case-reverse.sql')), { allowFailure: true });
  assert.equal(reversed.status, 0, `the reverse script failed:\n${reversed.stderr}`);
  assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE proname LIKE '_return_unit_%_20261221';"), '0');
  assert.equal(scalar("SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '20270429230200_return_unit_case';"), '0');
  const reverted = chain(NEW_CHAIN);
  assert.ok(!reverted.pass && /\(U1\)/.test(reverted.fail), `after the reverse the old behavior must return: ${reverted.fail}`);
  console.log('REVERSE: old behavior restored');
  console.log('RETURN_UNIT_CASE_PROOF_PASS');
}

try { await main(); } finally { if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
