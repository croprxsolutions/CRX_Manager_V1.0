#!/usr/bin/env node
// #2957: compare the real RPC before and after replacing its signature in a disposable database.
// Run: node scripts/smoke/prove-reconcile-negative-inventory-real-schema.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { buildContainer, psql, removeContainer, seedUsers } from './undo-paths/harness.mjs';

const migrations = new URL('../../supabase/migrations/', import.meta.url);
const candidates = readdirSync(migrations).filter((file) => file.endsWith('_reconcile_negative_inventory_expected_quantity.sql'));
assert.equal(candidates.length, 1, 'Expected one reconciliation migration');
const [candidate] = candidates;
const migration = readFileSync(new URL(candidate, migrations), 'utf8');
const after = readFileSync(new URL('./smoke-reconcile-negative-inventory.sql', import.meta.url), 'utf8');
const marker = '  -- AFTER probes (the before/after runner reuses the setup above).';
assert.equal(after.split(marker).length, 2, 'Expected one shared fixture boundary');
const before = after.split(marker)[0] + `
  SET LOCAL ROLE authenticated;
  PERFORM public.adjust_inventory(v_gal_row, 4, '[SMOKE] Stock moved after the screen opened', v_admin, v_key || '-adjust');
  v_result := public.reconcile_negative_inventory(v_gal_row, 0, '[SMOKE] Counted', v_admin, v_key || '-stale');
  PERFORM public.reconcile_negative_inventory(v_each_row, 2.5, '[SMOKE] Counted', v_admin, v_key || '-fraction');
  RESET ROLE;
  ASSERT v_result @> '{"success":true,"old_quantity":-6,"new_quantity":0,"delta":6}'::jsonb,
    'Expected the old signature to accept a stale save';
  ASSERT (SELECT quantity_available FROM public.inventory WHERE id = v_gal_row) = 0, 'Old stale save did not overwrite stock';
  ASSERT (SELECT quantity_available FROM public.inventory WHERE id = v_each_row) = 2.5, 'Old Ea save did not allow a fraction';
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: reproduced stale overwrite and fractional Ea reconciliation';
END;
$smoke$;`;

function prove(label, sql, expected) {
  const result = psql(sql, { allowFailure: true });
  assert.notEqual(result.status, 0, `${label}: expected the smoke chain to roll back`);
  assert.ok(result.stderr.includes(`SMOKE_PASS_ROLLBACK: ${expected}`), `${label}: ${result.stderr}`);
  console.log(`${label}: ${expected}`);
}

try {
  buildContainer({ stopBefore: candidate });
  seedUsers();
  prove('BEFORE', before, 'reproduced stale overwrite and fractional Ea reconciliation');
  const applied = psql(`BEGIN;\n${migration}\nCOMMIT;`);
  assert.match(applied.stderr, /POSTFLIGHT_OK: reconciliation requires the displayed balance/);
  prove('AFTER', after, 'stale/whole-item refusals, matching and gallon saves, receipt replay, old signatures gone');
  console.log('RECONCILE_EXPECTED_QUANTITY_PROOF_PASS');
} finally {
  removeContainer();
}
