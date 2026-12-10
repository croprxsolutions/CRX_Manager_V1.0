#!/usr/bin/env node
/**
 * Local-only Product Detail stale-save proof.
 * Set SUPABASE_URL and SUPABASE_ANON_KEY from the walkthrough lane's
 * scripts/local-app/.state/local.env (LOCAL_API_URL and LOCAL_ANON_KEY), and
 * LOCAL_TEST_EMAIL/LOCAL_TEST_PASSWORD from that same file. LOCAL_DB_CONTAINER
 * must name the lane's `crx-screen-` container to plant the legacy SKU and clean
 * product_change_history; without it, case (e) is skipped and test product IDs remain.
 */
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundleNodeEsm } from './bundle-node-esm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SUPABASE_URL = process.env.SUPABASE_URL;
const ANON_KEY = process.env.SUPABASE_ANON_KEY;
const LOCAL_DB_CONTAINER = process.env.LOCAL_DB_CONTAINER;
const PRODUCT_SELECT = [
  'id', 'product_name', 'sku', 'category', 'vendor', 'manufacturer', 'container_size', 'unit_size',
  'epa_registration', 'is_rup', 'signal_word', 'rei_hours', 'phi_days', 'rei_not_applicable', 'phi_not_applicable',
  'product_form', 'inventory_unit', 'container_unit', 'container_type', 'notes', 'internal_notes', 'quoting_notes',
  'max_label_rate', 'max_label_rate_unit', 'use_timings', 'pricing_version',
].join(',');
const productIds = [];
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
  if (!ANON_KEY || !process.env.LOCAL_TEST_EMAIL || !process.env.LOCAL_TEST_PASSWORD) {
    throw new Error('Set SUPABASE_ANON_KEY and LOCAL_TEST_EMAIL/LOCAL_TEST_PASSWORD from scripts/local-app/.state/local.env.');
  }
}

function validateDbContainer() {
  if (LOCAL_DB_CONTAINER && !LOCAL_DB_CONTAINER.startsWith('crx-screen-')) {
    throw new Error('Refusing LOCAL_DB_CONTAINER unless its name starts with crx-screen-.');
  }
}

function runLocalSql(sql) {
  if (!LOCAL_DB_CONTAINER) throw new Error('LOCAL_DB_CONTAINER is required for this local PostgreSQL operation.');
  return execFileSync('docker', [
    'exec', '-i', LOCAL_DB_CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1',
  ], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function newProofEpa(...excluded) {
  let epa;
  do { epa = `2953-${Math.floor(Math.random() * 9000 + 1000)}`; } while (excluded.includes(epa));
  return epa;
}

function checkResult(result, action) {
  if (result.error) throw new Error(`${action}: ${result.error.message}`);
  return result.data;
}

async function makeHelpers() {
  const entry = path.join(tmpdir(), `crx-product-2953-entry-${process.pid}.mjs`);
  // Inside the checkout so the bundle's package imports (supabase-js) resolve from node_modules.
  const bundleDir = path.join(ROOT, 'node_modules', '.cache', 'crx-proofs');
  mkdirSync(bundleDir, { recursive: true });
  const bundle = path.join(bundleDir, `crx-product-2953-helpers-${process.pid}.mjs`);
  writeFileSync(entry, `export {
  nonpricingProductPayload,
  normalizedProductSetup,
  updateNonpricingProductDetails,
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

function createUserClient() {
  return createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}

async function createAdminLogin(suffix) {
  // Three independent sign-ins use the walkthrough lane's seeded admin: setup and two open tabs.
  const client = createUserClient();
  const signedIn = checkResult(await client.auth.signInWithPassword({
    email: process.env.LOCAL_TEST_EMAIL, password: process.env.LOCAL_TEST_PASSWORD,
  }), `Sign in local admin ${suffix}`);
  if (!signedIn.session) throw new Error(`Local admin ${suffix} did not receive a session.`);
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
    epa_registration: newProofEpa(),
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
  const payload = helpers.nonpricingProductPayload(normalized, loaded);
  if (Object.keys(payload).length === 0) return { status: 'empty', payload };
  try {
    await helpers.updateNonpricingProductDetails(payload, loaded, client);
    return { status: 'saved', payload };
  } catch (error) {
    if (error instanceof Error && error.message === 'Product details changed after this page loaded. Reload before saving.') {
      return { status: 'stale', payload };
    }
    throw error;
  }
}

async function plantLegacySku(id) {
  runLocalSql([
    'SET session_replication_role = replica;',
    `UPDATE products SET sku = ' LEGACY-2953 ' WHERE id = ${sqlLiteral(id)};`,
  ].join('\n'));
}

const SKIP = Symbol('skip');
// Per-run suffix: earlier runs that failed before cleanup must not collide on products_sku_unique.
const RUN = String(process.pid);

async function runCase(name, action) {
  try {
    if (await action() === SKIP) {
      failures += 1;
      console.log(`SKIPPED ${name}: LOCAL_DB_CONTAINER is not set.`);
      return;
    }
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : JSON.stringify(error)}`);
  }
}

async function prove(admin, sessionA, sessionB, helpers) {
  await runCase('(a) SKU-only save preserves another admin manufacturer change', async () => {
    const id = await createTestProduct(admin, 'a');
    const loaded = await readProduct(sessionA, id);
    await updateAsOtherAdmin(sessionB, id, { manufacturer: 'Maker B' });
    const saved = await saveLikeProductDetail(sessionA, loaded, { ...loaded, sku: `SKU-A-${RUN}` }, helpers);
    assert.equal(saved.status, 'saved');
    assert.equal('manufacturer' in saved.payload, false);
    const final = await readProduct(admin, id);
    assert.equal(final.sku, `SKU-A-${RUN}`);
    assert.equal(final.manufacturer, 'Maker B');
  });

  await runCase('(b) same-field SKU conflict returns zero rows', async () => {
    const id = await createTestProduct(admin, 'b');
    const loaded = await readProduct(sessionA, id);
    await updateAsOtherAdmin(sessionB, id, { sku: `SKU-B-${RUN}` });
    const saved = await saveLikeProductDetail(sessionA, loaded, { ...loaded, sku: `SKU-A-${RUN}` }, helpers);
    assert.equal(saved.status, 'stale');
    assert.equal((await readProduct(admin, id)).sku, `SKU-B-${RUN}`);
  });

  await runCase('(c1) same timing set written in a different order does not block another edit', async () => {
    const id = await createTestProduct(admin, 'c-reordered');
    const loaded = await readProduct(sessionA, id);
    await updateAsOtherAdmin(sessionB, id, { use_timings: [...loaded.use_timings].reverse() });
    const afterB = await readProduct(sessionB, id);
    assert.deepEqual([...afterB.use_timings].sort(), [...loaded.use_timings].sort());
    const saved = await saveLikeProductDetail(sessionA, loaded, {
      ...loaded, sku: `SKU-C-${RUN}`,
    }, helpers);
    assert.equal(saved.status, 'saved');
    assert.equal('use_timings' in saved.payload, false);
  });

  await runCase('(c2) timing-set edit saves over unchanged stored timings', async () => {
    const id = await createTestProduct(admin, 'c-save');
    const loaded = await readProduct(sessionA, id);
    const timings = ['pre_emerge_soybean'];
    const saved = await saveLikeProductDetail(sessionA, loaded, { ...loaded, use_timings: timings }, helpers);
    assert.equal(saved.status, 'saved');
    assert.deepEqual((await readProduct(admin, id)).use_timings, timings);
  });

  await runCase('(c3) changed stale timing set is refused', async () => {
    const conflictId = await createTestProduct(admin, 'c-conflict');
    const conflictLoaded = await readProduct(sessionA, conflictId);
    await updateAsOtherAdmin(sessionB, conflictId, { use_timings: ['pre_emerge_soybean'] });
    const conflict = await saveLikeProductDetail(sessionA, conflictLoaded, {
      ...conflictLoaded, use_timings: ['pre_emerge_corn'],
    }, helpers);
    assert.equal(conflict.status, 'stale');
    assert.deepEqual((await readProduct(admin, conflictId)).use_timings, ['pre_emerge_soybean']);
  });

  await runCase('(d1) stale EPA-only edit is refused after the EPA changes', async () => {
    const id = await createTestProduct(admin, 'd-epa-stale');
    const loaded = await readProduct(sessionA, id);
    const latestEpa = newProofEpa(loaded.epa_registration);
    await updateAsOtherAdmin(sessionB, id, { epa_registration: latestEpa });
    const saved = await saveLikeProductDetail(sessionA, loaded, {
      ...loaded, epa_registration: newProofEpa(loaded.epa_registration, latestEpa),
    }, helpers);
    assert.equal(saved.status, 'stale');
    assert.equal((await readProduct(admin, id)).epa_registration, latestEpa);
  });

  await runCase('(d2) EPA edit saves while the stored EPA still matches the loaded value', async () => {
    const id = await createTestProduct(admin, 'd-epa-current');
    const loaded = await readProduct(sessionA, id);
    const nextEpa = newProofEpa(loaded.epa_registration);
    const saved = await saveLikeProductDetail(sessionA, loaded, { ...loaded, epa_registration: nextEpa }, helpers);
    assert.equal(saved.status, 'saved');
    assert.equal((await readProduct(admin, id)).epa_registration, nextEpa);
  });

  await runCase('(d3) signal-word edit saves with unchanged EPA', async () => {
    const id = await createTestProduct(admin, 'd-signal-save');
    const loaded = await readProduct(sessionA, id);
    const saved = await saveLikeProductDetail(sessionA, loaded, { ...loaded, signal_word: 'Warning' }, helpers);
    assert.equal(saved.status, 'saved');
    const final = await readProduct(admin, id);
    assert.equal(final.signal_word, 'Warning');
    assert.equal(final.epa_registration, loaded.epa_registration);
  });

  await runCase('(d4) REI edit saves with unchanged EPA', async () => {
    const id = await createTestProduct(admin, 'd-rei-save');
    const loaded = await readProduct(sessionA, id);
    const saved = await saveLikeProductDetail(sessionA, loaded, { ...loaded, rei_hours: 24 }, helpers);
    assert.equal(saved.status, 'saved');
    const final = await readProduct(admin, id);
    assert.equal(final.rei_hours, 24);
    assert.equal(final.epa_registration, loaded.epa_registration);
  });

  await runCase('(d5) stale REI and signal-word edits are refused after the EPA number changes', async () => {
    const reiId = await createTestProduct(admin, 'd-rei-stale');
    const reiLoaded = await readProduct(sessionA, reiId);
    const reiLatestEpa = newProofEpa(reiLoaded.epa_registration);
    await updateAsOtherAdmin(sessionB, reiId, { epa_registration: reiLatestEpa });
    const reiSave = await saveLikeProductDetail(sessionA, reiLoaded, { ...reiLoaded, rei_hours: 24 }, helpers);
    assert.equal(reiSave.status, 'stale');

    const signalId = await createTestProduct(admin, 'd-signal');
    const signalLoaded = await readProduct(sessionA, signalId);
    const signalLatestEpa = newProofEpa(signalLoaded.epa_registration);
    await updateAsOtherAdmin(sessionB, signalId, { epa_registration: signalLatestEpa });
    const signalSave = await saveLikeProductDetail(sessionA, signalLoaded, { ...signalLoaded, signal_word: 'Warning' }, helpers);
    assert.equal(signalSave.status, 'stale');
  });

  await runCase('(e) legacy SKU edge spaces can be matched and corrected', async () => {
    if (!LOCAL_DB_CONTAINER) return SKIP;
    const id = await createTestProduct(admin, 'e', { sku: 'LEGACY-2953' });
    await plantLegacySku(id);
    const loaded = await readProduct(sessionA, id);
    assert.equal(loaded.sku, ' LEGACY-2953 ');
    const saved = await saveLikeProductDetail(sessionA, loaded, { ...loaded, sku: 'LEGACY-2953' }, helpers);
    assert.equal(saved.status, 'saved');
    assert.equal((await readProduct(admin, id)).sku, 'LEGACY-2953');
  });

  await runCase('(f) consecutive saves re-read current values; whitespace-only edit sends nothing', async () => {
    const id = await createTestProduct(admin, 'f');
    const firstRead = await readProduct(sessionA, id);
    assert.equal((await saveLikeProductDetail(sessionA, firstRead, { ...firstRead, sku: `SKU-F1-${RUN}` }, helpers)).status, 'saved');
    const secondRead = await readProduct(sessionA, id);
    assert.equal((await saveLikeProductDetail(sessionA, secondRead, { ...secondRead, sku: `SKU-F2-${RUN}` }, helpers)).status, 'saved');
    const thirdRead = await readProduct(sessionA, id);
    const whitespace = await saveLikeProductDetail(sessionA, thirdRead, { ...thirdRead, sku: `  ${thirdRead.sku}  ` }, helpers);
    assert.equal(whitespace.status, 'empty');
    assert.equal((await readProduct(admin, id)).sku, `SKU-F2-${RUN}`);
  });
}

async function cleanup(bundleFiles = []) {
  if (productIds.length > 0) {
    if (!LOCAL_DB_CONTAINER) {
      failures += 1;
      console.error(`CLEANUP SKIPPED: LOCAL_DB_CONTAINER is not set; leftover product ids: ${productIds.join(', ')}`);
    } else {
      const ids = productIds.map(sqlLiteral).join(', ');
      try {
        const out = runLocalSql([
          'SET session_replication_role = replica;',
          `DELETE FROM public.product_change_history WHERE product_id IN (${ids});`,
          `WITH d AS (DELETE FROM public.products WHERE id IN (${ids}) RETURNING 1) SELECT 'DELETED=' || count(*) FROM d;`,
        ].join('\n'));
        const deleted = Number(/DELETED=(\d+)/.exec(out)?.[1] ?? -1);
        // A container from another lane than SUPABASE_URL deletes nothing, so a short count means leftovers elsewhere.
        if (deleted !== productIds.length) {
          throw new Error(`deleted ${deleted} of ${productIds.length} products; LOCAL_DB_CONTAINER may not be the lane SUPABASE_URL points at`);
        }
        console.log(`CLEANUP PASS: removed ${productIds.length} local test products and their history rows.`);
      } catch (error) {
        failures += 1;
        console.error(`CLEANUP FAIL products: ${error instanceof Error ? error.message : String(error)}`);
        console.error(`CLEANUP LEFTOVER PRODUCT IDS: ${productIds.join(', ')}`);
      }
    }
  }
  for (const file of bundleFiles) {
    try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') { failures += 1; console.error(`CLEANUP FAIL temporary bundle: ${error.message}`); } }
  }
}

async function main() {
  try {
    assertLocalUrl(SUPABASE_URL);
    validateDbContainer();
    requireCredentials();
  } catch (error) {
    failSetup(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  let helpers;
  try {
    helpers = await makeHelpers();
    // service_role has no product INSERT/UPDATE grant; use independent seeded-admin sessions for setup and both tabs.
    const setupAdmin = await createAdminLogin('setup');
    const sessionA = await createAdminLogin('a');
    const sessionB = await createAdminLogin('b');
    await prove(setupAdmin, sessionA, sessionB, helpers);
  } catch (error) {
    failSetup(error instanceof Error ? error.message : String(error));
  } finally {
    await cleanup(helpers?.files ?? []);
  }

  if (failures > 0) process.exitCode = 1;
  else console.log('PRODUCT_DETAIL_STALE_SAVE_LOCAL_PROOF_PASS');
}

await main();
