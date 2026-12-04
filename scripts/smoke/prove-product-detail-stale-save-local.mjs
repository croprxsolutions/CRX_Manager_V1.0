#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundleNodeEsm } from './bundle-node-esm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SUPABASE_URL = process.env.SUPABASE_URL;
const ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const PRODUCT_SELECT = [
  'id', 'product_name', 'sku', 'category', 'vendor', 'manufacturer', 'container_size', 'unit_size',
  'epa_registration', 'is_rup', 'signal_word', 'rei_hours', 'phi_days', 'rei_not_applicable', 'phi_not_applicable',
  'product_form', 'inventory_unit', 'container_unit', 'container_type', 'notes', 'internal_notes', 'quoting_notes',
  'max_label_rate', 'max_label_rate_unit', 'use_timings', 'pricing_version',
].join(',');
const productIds = [];
const userIds = [];
let failures = 0;

function failSetup(message) {
  console.error(`SETUP FAIL: ${message}`);
  failures += 1;
}

function assertLocalUrl(value) {
  if (!value) throw new Error('SUPABASE_URL is required.');
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('SUPABASE_URL must be an absolute URL.'); }
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname.toLowerCase())) {
    throw new Error(`Refusing non-local Supabase host: ${parsed.hostname}`);
  }
}

function requireCredentials() {
  if (!ANON_KEY || !SERVICE_ROLE_KEY) {
    throw new Error('Set SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY for the local Supabase project.');
  }
}

function checkResult(result, action) {
  if (result.error) throw new Error(`${action}: ${result.error.message}`);
  return result.data;
}

async function makeHelpers() {
  const entry = path.join(tmpdir(), `crx-product-2953-entry-${process.pid}.mjs`);
  const bundle = path.join(tmpdir(), `crx-product-2953-helpers-${process.pid}.mjs`);
  writeFileSync(entry, `export {
  matchReadProductSetup,
  normalizedProductSetup,
  normalizedProductSetupDiff,
} from ${JSON.stringify(path.join(ROOT, 'src', 'lib', 'productSetup.ts'))};\n`, 'utf8');
  try {
    await bundleNodeEsm(entry, bundle, {
      'import.meta.env': JSON.stringify({ VITE_SUPABASE_URL: SUPABASE_URL, VITE_SUPABASE_ANON_KEY: ANON_KEY }),
      window: 'globalThis',
    });
    if (!globalThis.localStorage) {
      const values = new Map();
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: (key) => values.delete(key),
        clear: () => values.clear(),
      } });
    }
    const helpers = await import(pathToFileURL(bundle).href);
    return { ...helpers, files: [entry, bundle] };
  } catch (error) {
    for (const file of [entry, bundle]) {
      try { unlinkSync(file); } catch (cleanupError) { if (cleanupError.code !== 'ENOENT') console.error(`Temporary bundle cleanup failed: ${cleanupError.message}`); }
    }
    throw error;
  }
}

function createAdminClient() {
  return createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

function createUserClient() {
  return createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}

async function createAdminLogin(admin, suffix) {
  const email = `crx-product-2953-${process.pid}-${suffix}@example.invalid`;
  const password = `Local-${crypto.randomUUID()}-aA9!`;
  const created = checkResult(await admin.auth.admin.createUser({
    email, password, email_confirm: true, user_metadata: { full_name: `Product Detail proof ${suffix}` },
  }), `Create local admin login ${suffix}`);
  userIds.push(created.user.id);
  checkResult(await admin.from('profiles').upsert({
    id: created.user.id, email, full_name: `Product Detail proof ${suffix}`, role: 'admin', is_active: true,
  }, { onConflict: 'id' }), `Set local admin profile ${suffix}`);

  const client = createUserClient();
  const signedIn = checkResult(await client.auth.signInWithPassword({ email, password }), `Sign in local admin ${suffix}`);
  if (!signedIn.session || signedIn.user.id !== created.user.id) throw new Error(`Local admin ${suffix} did not receive its own session.`);
  return client;
}

async function createTestProduct(admin, suffix, overrides = {}) {
  const tag = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const row = {
    product_name: `[2953 local proof] ${suffix} ${tag}`,
    sku: `P2953-${suffix}-${tag}`,
    category: 'Herbicide',
    vendor: 'Local proof vendor',
    manufacturer: 'Maker A',
    container_size: 1,
    unit_size: '1 gal',
    epa_registration: `2953-${Math.floor(Math.random() * 9000 + 1000)}`,
    is_rup: false,
    signal_word: 'Caution',
    rei_hours: 12,
    phi_days: 0,
    rei_not_applicable: false,
    phi_not_applicable: false,
    product_form: 'liquid',
    inventory_unit: 'Gal',
    container_unit: 'Gal',
    container_type: 'Jug',
    use_timings: ['post_emergence', 'pre_emerge_corn'],
    ...overrides,
  };
  const data = checkResult(await admin.from('products').insert(row).select('id').single(), `Create test product ${suffix}`);
  productIds.push(data.id);
  return data.id;
}

async function readProduct(client, id) {
  const data = checkResult(await client.from('products').select(PRODUCT_SELECT).eq('id', id).maybeSingle(), `Read test product ${id}`);
  if (!data) throw new Error(`Test product ${id} was not visible to the admin session.`);
  if (!Number.isInteger(data.pricing_version)) throw new Error(`Test product ${id} has no integer pricing_version.`);
  return data;
}

async function updateAsOtherAdmin(client, id, changes) {
  const data = checkResult(await client.from('products').update(changes).eq('id', id).select('id'), `Concurrent admin update ${id}`);
  assert.equal(data.length, 1, `Concurrent admin update affected ${data.length} rows.`);
}

async function saveLikeProductDetail(client, loaded, draft, helpers) {
  const reiDraft = draft.rei_hours == null ? '' : String(draft.rei_hours);
  const phiDraft = draft.phi_days == null ? '' : String(draft.phi_days);
  const normalized = helpers.normalizedProductSetup(draft, reiDraft, phiDraft, loaded);
  const diff = helpers.normalizedProductSetupDiff(normalized, loaded, false);
  if (Object.keys(diff).length === 0) return { status: 'empty', data: [] };

  const payload = { ...diff };
  if ('epa_registration' in diff) {
    delete payload.rei_not_applicable;
    delete payload.phi_not_applicable;
  }
  payload.updated_at = new Date().toISOString();
  const query = client.from('products').update(payload).eq('id', loaded.id).eq('pricing_version', loaded.pricing_version);
  const result = await helpers.matchReadProductSetup(query, payload, loaded).select('id');
  checkResult(result, `Save test product ${loaded.id}`);
  return { status: result.data.length === 0 ? 'stale' : 'saved', data: result.data, payload };
}

async function runCase(name, action) {
  try {
    await action();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function prove(admin, sessionA, sessionB, helpers) {
  await runCase('(a) SKU-only save preserves another admin manufacturer change', async () => {
    const id = await createTestProduct(admin, 'a');
    const loaded = await readProduct(sessionA, id);
    await updateAsOtherAdmin(sessionB, id, { manufacturer: 'Maker B' });
    const saved = await saveLikeProductDetail(sessionA, loaded, { ...loaded, sku: 'SKU-A' }, helpers);
    assert.equal(saved.status, 'saved');
    assert.equal('manufacturer' in saved.payload, false);
    const final = await readProduct(admin, id);
    assert.equal(final.sku, 'SKU-A');
    assert.equal(final.manufacturer, 'Maker B');
  });

  await runCase('(b) same-field SKU conflict returns zero rows', async () => {
    const id = await createTestProduct(admin, 'b');
    const loaded = await readProduct(sessionA, id);
    await updateAsOtherAdmin(sessionB, id, { sku: 'SKU-B' });
    const saved = await saveLikeProductDetail(sessionA, loaded, { ...loaded, sku: 'SKU-A' }, helpers);
    assert.equal(saved.status, 'stale');
    assert.equal((await readProduct(admin, id)).sku, 'SKU-B');
  });

  await runCase('(c) unchanged timing set survives reorder; changed stale timing set is refused', async () => {
    const id = await createTestProduct(admin, 'c-unchanged');
    const loaded = await readProduct(sessionA, id);
    await updateAsOtherAdmin(sessionB, id, { manufacturer: 'Maker B' });
    const saved = await saveLikeProductDetail(sessionA, loaded, {
      ...loaded, sku: 'SKU-C', use_timings: [...loaded.use_timings].reverse(),
    }, helpers);
    assert.equal(saved.status, 'saved');
    assert.equal('use_timings' in saved.payload, false);

    const conflictId = await createTestProduct(admin, 'c-conflict');
    const conflictLoaded = await readProduct(sessionA, conflictId);
    await updateAsOtherAdmin(sessionB, conflictId, { use_timings: ['pre_emerge_soybean'] });
    const conflict = await saveLikeProductDetail(sessionA, conflictLoaded, {
      ...conflictLoaded, use_timings: ['pre_emerge_corn'],
    }, helpers);
    assert.equal(conflict.status, 'stale');
    assert.deepEqual((await readProduct(admin, conflictId)).use_timings, ['pre_emerge_soybean']);
  });

  await runCase('(d) stale REI and signal-word edits are refused after the EPA number changes', async () => {
    const reiId = await createTestProduct(admin, 'd-rei');
    const reiLoaded = await readProduct(sessionA, reiId);
    await updateAsOtherAdmin(sessionB, reiId, { epa_registration: '2953-9999' });
    const reiSave = await saveLikeProductDetail(sessionA, reiLoaded, { ...reiLoaded, rei_hours: 24 }, helpers);
    assert.equal(reiSave.status, 'stale');

    const signalId = await createTestProduct(admin, 'd-signal');
    const signalLoaded = await readProduct(sessionA, signalId);
    await updateAsOtherAdmin(sessionB, signalId, { epa_registration: '2953-9998' });
    const signalSave = await saveLikeProductDetail(sessionA, signalLoaded, { ...signalLoaded, signal_word: 'Warning' }, helpers);
    assert.equal(signalSave.status, 'stale');
  });

  await runCase('(e) legacy SKU edge spaces can be matched and corrected', async () => {
    const id = await createTestProduct(admin, 'e', { sku: ' LEGACY-2953 ' });
    const loaded = await readProduct(sessionA, id);
    assert.equal(loaded.sku, ' LEGACY-2953 ');
    const saved = await saveLikeProductDetail(sessionA, loaded, { ...loaded, sku: 'LEGACY-2953' }, helpers);
    assert.equal(saved.status, 'saved');
    assert.equal((await readProduct(admin, id)).sku, 'LEGACY-2953');
  });

  await runCase('(f) consecutive saves re-read current values; whitespace-only edit sends nothing', async () => {
    const id = await createTestProduct(admin, 'f');
    const firstRead = await readProduct(sessionA, id);
    assert.equal((await saveLikeProductDetail(sessionA, firstRead, { ...firstRead, sku: 'SKU-F1' }, helpers)).status, 'saved');
    const secondRead = await readProduct(sessionA, id);
    assert.equal((await saveLikeProductDetail(sessionA, secondRead, { ...secondRead, manufacturer: 'Maker F' }, helpers)).status, 'saved');
    const thirdRead = await readProduct(sessionA, id);
    const whitespace = await saveLikeProductDetail(sessionA, thirdRead, { ...thirdRead, sku: `  ${thirdRead.sku}  ` }, helpers);
    assert.equal(whitespace.status, 'empty');
    assert.equal((await readProduct(admin, id)).manufacturer, 'Maker F');
  });
}

async function cleanup(admin, bundleFiles = []) {
  if (productIds.length > 0) {
    try { checkResult(await admin.from('products').delete().in('id', productIds), 'Delete local test products'); }
    catch (error) { failures += 1; console.error(`CLEANUP FAIL products: ${error instanceof Error ? error.message : String(error)}`); }
  }
  for (const id of userIds) {
    try { checkResult(await admin.auth.admin.deleteUser(id), `Delete local test login ${id}`); }
    catch (error) { failures += 1; console.error(`CLEANUP FAIL login: ${error instanceof Error ? error.message : String(error)}`); }
  }
  for (const file of bundleFiles) {
    try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') { failures += 1; console.error(`CLEANUP FAIL temporary bundle: ${error.message}`); } }
  }
}

async function main() {
  try {
    assertLocalUrl(SUPABASE_URL);
    requireCredentials();
  } catch (error) {
    failSetup(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  const admin = createAdminClient();
  let helpers;
  try {
    helpers = await makeHelpers();
    const sessionA = await createAdminLogin(admin, 'a');
    const sessionB = await createAdminLogin(admin, 'b');
    await prove(admin, sessionA, sessionB, helpers);
  } catch (error) {
    failSetup(error instanceof Error ? error.message : String(error));
  } finally {
    await cleanup(admin, helpers?.files ?? []);
  }

  if (failures > 0) process.exitCode = 1;
  else console.log('PRODUCT_DETAIL_STALE_SAVE_LOCAL_PROOF_PASS');
}

await main();
