#!/usr/bin/env node
/**
 * Runs every smoke chain that names this file as its "container_prover" in smoke-specs.json.
 * Those chains create orders, quotes or invoices. A rollback does not give a document number back, so against the live
 * database each run would leave a gap in the real numbering; they are container_only and run here instead.
 * Builds the real schema through undo-paths/harness.mjs (production baseline, then this checkout's migrations except the
 * few that file lists as skipped) in a container with no network. Adds invented people and two products, one of them
 * without a stock row, then runs each chain in its own transaction. Removes only the container it made.
 * Run: node scripts/smoke/prove-smoke-chains-real-schema.mjs   (needs Docker). Prints SMOKE_CHAINS_PROOF_PASS.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.UNDO_PATHS_CONTAINER ||= `crx-smoke-chains-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, id, psql, removeContainer, seedUsers } = await import('./undo-paths/harness.mjs');

const SELF = basename(fileURLToPath(import.meta.url));
const { specs } = JSON.parse(readFileSync(new URL('./smoke-specs.json', import.meta.url), 'utf8'));
const chains = [...new Set(Object.values(specs).filter((s) => s.container_prover === SELF).map((s) => s.chain))];
if (chains.length === 0) throw new Error(`no chain in smoke-specs.json names ${SELF}`);

try {
  buildContainer();
  seedUsers();
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active) VALUES
      ('${id('c1')}', '[PROVER] Farm', true), ('${id('c2')}', '[PROVER] Landlord', true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${id('f1')}', '[PROVER] Herbicide', 'PROVER-1', 'liquid', 'Gal', 'gal', 'oz', 'Gal', 6, 10, 10, 10, 1, true),
             ('${id('f2')}', '[PROVER] No Stock Row', 'PROVER-2', 'liquid', 'Gal', 'gal', 'oz', 'Gal', 7, 10, 10, 10, 1, true);
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${id('f1')}', 'Main Warehouse', 'gal', 100000, 0, 0);`, { user: 'supabase_admin' });
  const failed = chains.filter((chain) => {
    const r = psql(readFileSync(new URL(`./${chain}`, import.meta.url), 'utf8'), { allowFailure: true });
    const passed = r.status !== 0 && /^(?:psql:[^\n]*)?ERROR:\s+SMOKE_PASS_ROLLBACK\b/m.test(r.stderr);
    console.log(passed ? `PASS ${chain}` : `FAIL ${chain}\n${r.stderr || r.stdout}`);
    return !passed;
  });
  if (failed.length > 0) throw new Error(`${failed.length} of ${chains.length} chains failed: ${failed.join(', ')}`);
  console.log(`SMOKE_CHAINS_PROOF_PASS ${chains.length} chains`);
} finally {
  removeContainer();
}
