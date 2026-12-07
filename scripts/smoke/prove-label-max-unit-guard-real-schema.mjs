#!/usr/bin/env node
/**
 * #3211: Product Setup refuses a size label maximum in a unit the rate check cannot read; existing rows stay editable.
 * Runs as a signed-in admin against the checked-in migration chain in a disposable, network-disabled database.
 * Run: node scripts/smoke/prove-label-max-unit-guard-real-schema.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER = `crx-lmu-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, attempt, asUser, USERS, ROOT, NAME, docker } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270419150000_label_max_unit_guard.sql';
const candidate = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const ADMIN = USERS.admin;
const quote = (value) => value == null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`;
const json = (value) => `${quote(JSON.stringify(value))}::jsonb`;
const raw = (sql) => psql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`, { user: 'supabase_admin' });
const call = (rpc, { commit = false } = {}) => attempt(ADMIN, `${asUser(`r := ${rpc};`)} v := r::text;`, { commit });
const asAdmin = (sql, { commit = false } = {}) => attempt(ADMIN, `${asUser(sql)} v := 'done';`, { commit });
const ok = (result) => { assert.match(result, /^ok\|/, result); return result.slice(3); };
const refusedUnit = (result, unit) => {
  assert.doesNotMatch(result, /^ok\|/, result);
  assert.match(result, /PRODUCT_LABEL_MAX_UNIT_UNREADABLE: The maximum label rate unit ".*" cannot be read/, result);
  assert.ok(result.includes(`"${unit}"`), result);
};

function newSize(name) {
  const created = JSON.parse(ok(call(`public.create_product_with_parent(${json({ name: `[LMU] ${name}`, product_form: 'liquid' })},
    ${json({ product_name: `[LMU] ${name} 1 Gal`, sku: `LMU-${name}`, inventory_unit: 'Gal' })}, ${quote(`lmu-${name}`)})`, { commit: true })));
  return created.product_id;
}
const setMax = (id, max, unit) =>
  asAdmin(`UPDATE public.products SET max_label_rate = ${quote(max)}, max_label_rate_unit = ${quote(unit)} WHERE id = ${quote(id)};`);
const current = (id) => scalar(`SELECT max_label_rate::text || ' ' || COALESCE(max_label_rate_unit, '<null>') FROM public.products WHERE id = ${quote(id)};`);

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  const legacy = newSize('Legacy');
  raw(`UPDATE public.products SET max_label_rate = 1, max_label_rate_unit = 'L/acre' WHERE id = ${quote(legacy)};`);
  const legacyBefore = current(legacy);

  const applied = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1'],
    { input: candidate, allowFailure: true });
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(current(legacy), legacyBefore, 'the migration changed an existing row');

  const size = newSize('Guarded');
  for (const unit of ['L/acre', 'fl oz/hectare', 'ton/acre', 'flozz/acre', '', null, 'fl oz/', 'L/100 gal']) {
    refusedUnit(setMax(size, '32', unit), unit ?? '');
  }
  for (const unit of ['fl oz/acre', 'floz/acre', 'Fluid Ounces per acre', 'fl​oz/acre', 'pt/acre', 'qt/acre', 'gal/acre',
    'oz/acre', 'lb/acre', 'dry oz/acre', 'g/acre', 'fl oz/100 gal', 'qt/100 gal', 'each/unit']) {
    ok(setMax(size, '32', unit));
  }
  // No maximum, or a zero one, needs no unit.
  ok(setMax(size, null, null));
  ok(setMax(size, '0', 'nonsense'));

  // The guard runs on the RPC paths too, not only on a direct update.
  // Count inside the same transaction, before it rolls back (Sol LOW).
  const viaRpc = attempt(ADMIN, `${asUser(`r := public.create_product_with_parent(${json({ name: '[LMU] Rpc', product_form: 'liquid' })},
    ${json({ product_name: '[LMU] Rpc 1 Gal', sku: 'LMU-Rpc', inventory_unit: 'Gal', max_label_rate: 2, max_label_rate_unit: 'L/acre' })}, 'lmu-rpc');`)}
    v := (SELECT count(*) FROM public.products WHERE sku = 'LMU-Rpc' AND max_label_rate_unit = 'L/acre')::text;`);
  if (!/^ok\|/.test(viaRpc)) refusedUnit(viaRpc, 'L/acre');
  else assert.equal(viaRpc, 'ok|0', 'create_product_with_parent stored an unreadable label maximum unit');

  // A size that already holds an unreadable unit stays editable on other fields, and can be fixed.
  ok(asAdmin(`UPDATE public.products SET notes = 'edited', max_label_rate = max_label_rate, max_label_rate_unit = max_label_rate_unit
    WHERE id = ${quote(legacy)};`, { commit: true }));
  assert.equal(current(legacy), legacyBefore);
  refusedUnit(setMax(legacy, '2', 'L/acre'), 'L/acre');
  ok(setMax(legacy, '32', 'fl oz/acre'));

  // Helper functions are not callable by app roles.
  for (const fn of ['public._product_label_max_unit_readable(text)', 'public._products_label_max_unit_guard()']) {
    assert.equal(scalar(`SELECT has_function_privilege('authenticated', ${quote(fn)}, 'EXECUTE')::text;`), 'false', fn);
    assert.equal(scalar(`SELECT has_function_privilege('anon', ${quote(fn)}, 'EXECUTE')::text;`), 'false', fn);
  }
  console.log('LABEL_MAX_UNIT_GUARD_PROOF_PASS');
} finally {
  if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer();
}
