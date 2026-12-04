#!/usr/bin/env node
// #2950: replay the checked-in schema in disposable, network-disabled PostgreSQL.
// Run: node scripts/smoke/prove-manual-add-admin-only-real-schema.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ROOT, USERS, asUser, attempt, buildContainer, id, psql, removeContainer, scalar, seedUsers,
} from './undo-paths/harness.mjs';

const candidate = '20270417035000_manual_inventory_add_admin_only.sql';
const product = { legacy: id('295001'), rep: id('295002'), inactive: id('295003'), admin: id('295004') };
const key = { legacy: 'manual-add-legacy-rep', rep: 'manual-add-new-rep', inactive: 'manual-add-inactive-admin', admin: 'manual-add-admin' };
const refusal = 'P0001|INSUFFICIENT_ROLE: Only active admins can adjust inventory';
const success = 'ok|{"success": true}';

function add(actor, productId, receiptKey, { quantity = 5, location = 'Main Warehouse', commit = false } = {}) {
  const call = asUser(`r := public.manual_inventory_add(
    '${productId}', '${location}', ${quantity}, 'Ea', '${actor}', NULL, NULL, '${receiptKey}', 3, 2);`);
  return attempt(actor, `${call} v := r::text;`, { commit });
}

function effects(productId, receiptKey) {
  const result = scalar(`SELECT jsonb_build_object(
    'stock', (SELECT count(*) FROM public.inventory WHERE product_id = '${productId}'),
    'ledger', (SELECT count(*) FROM public.inventory_transactions WHERE product_id = '${productId}'),
    'receipts', (SELECT count(*) FROM public.idempotency_keys
                 WHERE operation = 'manual_inventory_add' AND idempotency_key = '${receiptKey}'));`);
  return JSON.parse(result);
}

function seed() {
  seedUsers();
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET role = 'admin', is_active = false WHERE id = '${USERS.driver}';
    COMMIT;
    -- An empty replay has no count units; live has Ea (factor 1, both) allowed for 'each'.
    INSERT INTO public.unit_conversions (unit, factor_oz, unit_type) SELECT 'Ea', 1, 'both'
    WHERE NOT EXISTS (SELECT 1 FROM public.unit_conversions WHERE unit = 'Ea');
    INSERT INTO public.product_form_units (product_form, unit) VALUES ('each', 'Ea') ON CONFLICT DO NOTHING;
    -- Whole-item products ('each') make the fractional-quantity refusal reachable.
    INSERT INTO public.products (id, product_name, product_form, inventory_unit)
    VALUES ${Object.entries(product).map(([label, pid]) =>
      `('${pid}', '[PROVER] Manual Add ${label}', 'each', 'Ea')`).join(',\n')};`);
  assert.equal(scalar(`SELECT count(*) FROM public.profiles WHERE
       (id = '${USERS.driver}' AND role = 'admin' AND NOT is_active)
    OR (id = '${USERS.rep}' AND role = 'sales_rep' AND is_active)
    OR (id = '${USERS.admin}' AND role = 'admin' AND is_active);`), '3', 'fixture roles and activity');
}

try {
  buildContainer({ stopBefore: candidate });
  seed();
  assert.equal(add(USERS.rep, product.legacy, key.legacy, { commit: true }), success, 'rep adds before migration');
  const once = { stock: 1, ledger: 1, receipts: 1 };
  assert.deepEqual(effects(product.legacy, key.legacy), once);
  assert.equal(add(USERS.rep, product.legacy, key.legacy), success, 'rep receipt replays before migration');
  // Control for the after-check below: before the change this mismatching retry reaches the receipt lookup.
  assert.match(add(USERS.rep, product.legacy, key.legacy, { quantity: 6 }), /IDEMPOTENCY_INTENT_MISMATCH/, 'mismatch reaches lookup before migration');
  console.log('[before] The active sales rep added stock once and received a replayable receipt.');

  const sql = readFileSync(path.join(ROOT, 'supabase', 'migrations', candidate), 'utf8').replaceAll('\r\n', '\n');
  psql(`BEGIN;\n${sql}\nCOMMIT;`);
  psql(`BEGIN;\n${sql}\nCOMMIT;`);
  console.log('[migration] The catalog checks passed on apply and re-apply.');

  assert.equal(add(USERS.rep, product.rep, key.rep), refusal, 'active rep with a fresh key');
  assert.equal(add(USERS.rep, product.legacy, key.legacy), refusal, 'active rep with an exact old receipt');
  // A mismatching request would fail inside the receipt lookup if it ran before the public role check.
  assert.equal(add(USERS.rep, product.legacy, key.legacy, { quantity: 6 }), refusal, 'role check precedes lookup');
  assert.equal(add(USERS.driver, product.inactive, key.inactive), refusal, 'inactive admin');
  assert.deepEqual(effects(product.legacy, key.legacy), once, 'the old stock and receipt stay in place');
  const none = { stock: 0, ledger: 0, receipts: 0 };
  assert.deepEqual(effects(product.rep, key.rep), none);
  assert.deepEqual(effects(product.inactive, key.inactive), none);
  console.log('[after] The rep and inactive admin were refused, without a new stock row, ledger entry or receipt.');

  assert.match(add(USERS.admin, product.admin, key.admin, { quantity: 1.5 }), /^23514\|WHOLE_ITEMS_ONLY:/);
  assert.match(add(USERS.admin, product.admin, key.admin, { location: 'Other Warehouse' }), /^P0001\|UNKNOWN_STORAGE_LOCATION:/);
  assert.deepEqual(effects(product.admin, key.admin), none);
  const first = add(USERS.admin, product.admin, key.admin, { commit: true });
  assert.equal(first, success, 'active admin with a fresh key');
  assert.equal(add(USERS.admin, product.admin, key.admin, { commit: true }), first, 'admin exact retry');
  assert.deepEqual(effects(product.admin, key.admin), once, 'retry has no extra effects');
  assert.equal(scalar(`SELECT count(*) FROM public.inventory WHERE product_id = '${product.admin}'
     AND location = 'Main Warehouse' AND quantity_available = 5 AND reorder_point = 3 AND min_stock_level = 2;`), '1');
  assert.equal(scalar(`SELECT count(*) FROM public.idempotency_keys WHERE operation = 'manual_inventory_add'
     AND idempotency_key = '${key.admin}' AND request_actor_id = '${USERS.admin}'
     AND request_fingerprint ~ '^[0-9a-f]{64}$' AND result = '{"success": true}'::jsonb;`), '1');
  console.log('[after] The admin added once and the exact retry returned the same result. Warehouse and whole-item checks passed.');
  console.log('MANUAL_ADD_ADMIN_ONLY_PROOF_PASS');
} finally {
  removeContainer();
}
