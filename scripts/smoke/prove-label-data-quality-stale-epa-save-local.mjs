#!/usr/bin/env node
/**
 * Local-only proof for #2952 part 1: the Label Data Quality EPA save matches id,
 * is_active and the exact EPA it read (SQL NULL, stored '', or raw padded text).
 * Env: SUPABASE_URL / SUPABASE_ANON_KEY / LOCAL_TEST_EMAIL / LOCAL_TEST_PASSWORD from the
 * walkthrough lane's local.env, and LOCAL_DB_CONTAINER (a crx-screen-* container of the SAME
 * Limit: pageSave() mirrors the page request (not the page code); LabelDataQuality.test.tsx guards that mirror.
 * lane) to plant legacy '' / padded values and to clean up.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const { SUPABASE_URL, SUPABASE_ANON_KEY, LOCAL_TEST_EMAIL, LOCAL_TEST_PASSWORD, LOCAL_DB_CONTAINER } = process.env;
if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !LOCAL_TEST_EMAIL || !LOCAL_TEST_PASSWORD) throw new Error('Set SUPABASE_URL, SUPABASE_ANON_KEY, LOCAL_TEST_EMAIL, LOCAL_TEST_PASSWORD.');
if (!['localhost', '127.0.0.1'].includes(new URL(SUPABASE_URL).hostname)) throw new Error('Refusing a non-local Supabase host.');
if (JSON.parse(Buffer.from(SUPABASE_ANON_KEY.split('.')[1] ?? '', 'base64url').toString() || '{}').ref) throw new Error('Refusing a hosted project key.');
if (!LOCAL_DB_CONTAINER?.startsWith('crx-screen-')) throw new Error('LOCAL_DB_CONTAINER must name a crx-screen- container.');

const RUN = `${process.pid}`;
const ids = [];
let failures = 0;

function sql(text) {
  return execFileSync('docker', ['exec', '-i', LOCAL_DB_CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tA'], { input: text, encoding: 'utf8' });
}
const lit = (v) => `'${String(v).replaceAll("'", "''")}'`;

async function signIn() {
  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword({ email: LOCAL_TEST_EMAIL, password: LOCAL_TEST_PASSWORD });
  if (error) throw new Error(`Local admin sign-in failed: ${error.message}`);
  return client;
}

// Mirrors updateEpaRegistration() in src/pages/LabelDataQuality.tsx; spelling cleanup sends only the EPA.
function pageSave(client, product, registrationNumber, spellingCleanup = false) {
  const request = client.from('products')
    .update(spellingCleanup ? { epa_registration: registrationNumber } : { epa_registration: registrationNumber, signal_word: null })
    .eq('id', product.id)
    .eq('is_active', true);
  const matched = product.epaRegistrationDb === null ? request.is('epa_registration', null) : request.eq('epa_registration', product.epaRegistrationDb);
  return matched.select('id');
}

async function makeProduct(admin, label, rawEpa) {
  const { data, error } = await admin.from('products').insert({
    product_name: `[2952 local proof] ${label} ${RUN}`, sku: `P2952-${label}-${RUN}`, category: 'Herbicide',
    container_size: 1, unit_size: '1 gal', epa_registration: null, is_rup: false, signal_word: 'Caution',
    product_form: 'liquid', inventory_unit: 'Gal', container_unit: 'Gal', container_type: 'Jug',
  }).select('id').single();
  if (error) throw new Error(`Create ${label}: ${error.message}`);
  ids.push(data.id);
  // Legacy spellings the current format guard would refuse are planted directly, as old rows hold them.
  if (rawEpa !== null) sql(`SET session_replication_role = replica; UPDATE public.products SET epa_registration = ${lit(rawEpa)} WHERE id = ${lit(data.id)};`);
  return data.id;
}

async function read(client, id) {
  const { data, error } = await client.from('products').select('id, epa_registration, signal_word, is_active').eq('id', id).single();
  if (error) throw new Error(error.message);
  return { ...data, epaRegistrationDb: data.epa_registration };
}

async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (e) { failures += 1; console.error(`FAIL ${name}: ${e instanceof Error ? e.message : JSON.stringify(e)}`); }
}

async function main() {
  const a = await signIn();
  const b = await signIn();
  const baselines = [['null', null], ['empty', ''], ['padded', ' 100-1 ']];
  for (const [label, raw] of baselines) {
    await check(`stale save from ${label} baseline matches 0 rows and writes nothing`, async () => {
      const id = await makeProduct(a, `stale-${label}`, raw);
      const loaded = await read(a, id);
      assert.equal(loaded.epaRegistrationDb, raw);
      const other = await b.from('products').update({ epa_registration: '100-77' }).eq('id', id).select('id');
      if (other.error) throw other.error;
      assert.equal(other.data.length, 1, 'other session update');
      const res = await pageSave(a, loaded, '100-88');
      if (res.error) throw res.error;
      assert.equal(res.data.length, 0, 'stale save matched a row');
      assert.equal((await read(a, id)).epa_registration, '100-77');
    });
    await check(`uncontested save from ${label} baseline matches 1 row`, async () => {
      const id = await makeProduct(a, `ok-${label}`, raw);
      const res = await pageSave(a, await read(a, id), '100-88');
      if (res.error) throw res.error;
      assert.equal(res.data.length, 1, 'uncontested save');
      const after = await read(a, id);
      assert.equal(after.epa_registration, '100-88');
      assert.equal(after.signal_word, null);
    });
  }
  await check('spelling cleanup of a padded EPA keeps the signal word', async () => {
    const id = await makeProduct(a, 'cleanup', ' 100-885 ');
    const res = await pageSave(a, await read(a, id), '100-885', true);
    if (res.error) throw res.error;
    assert.equal(res.data.length, 1, 'cleanup save');
    const after = await read(a, id);
    assert.equal(after.epa_registration, '100-885');
    assert.equal(after.signal_word, 'Caution');
  });
  await check('stale spelling cleanup matches 0 rows and writes nothing', async () => {
    const id = await makeProduct(a, 'cleanup-stale', ' 100-885 ');
    const loaded = await read(a, id);
    const other = await b.from('products').update({ epa_registration: '100-77' }).eq('id', id).select('id');
    if (other.error) throw other.error;
    const res = await pageSave(a, loaded, '100-885', true);
    if (res.error) throw res.error;
    assert.equal(res.data.length, 0);
    assert.equal((await read(a, id)).epa_registration, '100-77');
  });
  await check('deactivated product (EPA unchanged) matches 0 rows', async () => {
    const id = await makeProduct(a, 'inactive', null);
    const loaded = await read(a, id);
    // Another admin turns it off the way the Products screen does (preview, then set_product_active).
    const preview = await b.rpc('preview_product_active_change', { p_product_ids: [id], p_active: false });
    if (preview.error) throw preview.error;
    const off = await b.rpc('set_product_active', {
      p_product_ids: [id], p_active: false, p_review_token: preview.data.review_token, p_idempotency_key: `p2952-${RUN}`,
    });
    if (off.error) throw off.error;
    assert.equal((await read(a, id)).is_active, false);
    const res = await pageSave(a, loaded, '100-88');
    if (res.error) throw res.error;
    assert.equal(res.data.length, 0);
    assert.equal((await read(a, id)).epa_registration, null);
  });
}

try { await main(); } catch (e) { failures += 1; console.error(`FAIL setup: ${e instanceof Error ? e.message : JSON.stringify(e)}`); }
if (ids.length) {
  try {
    const list = ids.map(lit).join(', ');
    const out = sql(`SET session_replication_role = replica; DELETE FROM public.product_change_history WHERE product_id IN (${list}); WITH d AS (DELETE FROM public.products WHERE id IN (${list}) RETURNING 1) SELECT 'DELETED=' || count(*) FROM d;`);
    const deleted = Number(/DELETED=(\d+)/.exec(out)?.[1] ?? -1);
    if (deleted !== ids.length) throw new Error(`deleted ${deleted} of ${ids.length}; LOCAL_DB_CONTAINER may not be the lane SUPABASE_URL points at`);
    console.log(`CLEANUP PASS: removed ${deleted} test products.`);
  } catch (e) { failures += 1; console.error(`CLEANUP FAIL: ${e.message}; leftover ids ${ids.join(', ')}`); }
}
if (failures) { console.error(`LABEL_DATA_QUALITY_STALE_EPA_LOCAL_FAIL (${failures})`); process.exitCode = 1; } else console.log('LABEL_DATA_QUALITY_STALE_EPA_LOCAL_PASS');
