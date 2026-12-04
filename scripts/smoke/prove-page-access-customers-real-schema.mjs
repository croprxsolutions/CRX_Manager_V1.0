#!/usr/bin/env node
/**
 * #2976 before/after permission regression test on the real migration chain.
 * Uses synthetic records in a disposable, network-disabled PostgreSQL container.
 * Run: node scripts/smoke/prove-page-access-customers-real-schema.mjs
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { buildContainer, claims, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } from './undo-paths/harness.mjs';

const migrations = path.join(ROOT, 'supabase', 'migrations');
const candidates = readdirSync(migrations).filter((name) => /^\d{14}_page_access_customers\.sql$/.test(name));
assert.equal(candidates.length, 1, 'Expected one Customers Page Access candidate');
const [candidate] = candidates;
const sql = readFileSync(path.join(migrations, candidate), 'utf8').replaceAll('\r', '');
const deniedRep = id('ac01');
const office = id('ac02');
const farm = id('ac10');
const address = id('ac11');
const contact = id('ac12');
const { admin, rep, applicator } = USERS;
const readFarm = `SELECT count(*) FROM public.customers WHERE id = '${farm}';`;
const readContact = `SELECT count(*) FROM public.customer_contacts WHERE id = '${contact}';`;

function run(input) {
  const result = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt',
    '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-f', '-'], { input, allowFailure: true });
  return result.status === 0
    ? { value: result.stdout.trim().split(/\r?\n/).at(-1) }
    : { error: result.stderr.match(/ERROR:\s+\w{5}:\s+([^\r\n]+)/)?.[1] ?? result.stderr.trim() };
}

function probe(uid, statement, { keep = false } = {}) {
  return run(`BEGIN;\n${claims(uid)}\nSET LOCAL ROLE authenticated;\n${statement}\n${keep ? 'COMMIT;' : 'ROLLBACK;'}`);
}

function save(actor, { edit = false, key = null } = {}) {
  const target = edit ? `'${farm}'` : 'NULL';
  const payload = edit
    ? `(SELECT jsonb_build_object('row_version_expected', row_version, 'farm_name', '[PAGE] Edited') FROM public.customers WHERE id = '${farm}')`
    : `jsonb_build_object('farm_name', '[PAGE] New farm', 'assigned_sales_rep', '${actor}')`;
  const addresses = edit ? `'[{"id":"${address}","label":"Proof address"}]'` : `'[{"label":"Proof address"}]'`;
  return `SELECT public.save_customer(${target}, ${payload}, ${addresses}, '${actor}', ${key ? `'${key}'` : 'NULL'});`;
}

const countWrite = (write) => `WITH written AS (${write} RETURNING 1) SELECT count(*) FROM written;`;
const insertFarm = (assigned) => countWrite(`INSERT INTO public.customers (farm_name, assigned_sales_rep) VALUES ('[PAGE] Direct farm', '${assigned}')`);
const updateFarm = countWrite(`UPDATE public.customers SET notes = '[PAGE] Direct edit' WHERE id = '${farm}'`);
const insertContact = countWrite(`INSERT INTO public.customer_contacts (customer_id, name) VALUES ('${farm}', '[PAGE] New contact')`);
const updateContact = countWrite(`UPDATE public.customer_contacts SET name = '[PAGE] Edited contact' WHERE id = '${contact}'`);
const insertAddress = countWrite(`INSERT INTO public.customer_addresses (customer_id, label) VALUES ('${farm}', 'Direct address')`);
const updateAddress = countWrite(`UPDATE public.customer_addresses SET label = 'Direct edit' WHERE id = '${address}'`);
const deleteAddress = countWrite(`DELETE FROM public.customer_addresses WHERE id = '${address}'`);

function saved(actor, options, probeOptions) {
  const result = probe(actor, save(actor, options), probeOptions);
  assert.equal(result.error, undefined, JSON.stringify(result));
  const receipt = JSON.parse(result.value);
  assert.equal(receipt.status, 'saved');
  assert.match(receipt.customer_id, /^[0-9a-f-]{36}$/);
  if (options?.edit) assert.equal(receipt.customer_id, farm);
  return receipt;
}

function refused(actor, statement, pattern) {
  const { error } = probe(actor, statement);
  assert.match(error ?? '', pattern);
}

function actorResults(actor) {
  return [save(actor), save(actor, { edit: true }), insertFarm(actor), updateFarm, readFarm]
    .map((statement) => probe(actor, statement));
}

const pageDenied = /^PAGE_ACCESS_DENIED: customers$/;
const rlsDenied = /^new row violates row-level security policy/;
const addressPermission = /^permission denied for table customer_addresses$/;
const reportPages = ['reports', 'sales-reports', 'inventory'];
const checkPage = (page) => `SELECT 'ok' FROM public._require_page_access('${page}');`;

try {
  buildContainer({ stopBefore: candidate });
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${deniedRep}', 'page-denied@example.invalid', '{"full_name":"[PAGE] Denied rep","role":"sales_rep"}'),
    ('${office}', 'page-office@example.invalid', '{"full_name":"[PAGE] Office","role":"office"}');
    BEGIN;
    ${claims(admin)}
    UPDATE public.profiles SET is_active = true, denied_pages = ARRAY['customers']
      WHERE id IN ('${deniedRep}', '${admin}', '${office}', '${applicator}');
    UPDATE public.profiles SET is_active = true, denied_pages = ARRAY['reports','sales-reports','inventory']
      WHERE id = '${rep}';
    INSERT INTO public.customers (id, farm_name, assigned_sales_rep) VALUES ('${farm}', '[PAGE] Existing farm', '${rep}');
    INSERT INTO public.customer_addresses (id, customer_id, label) VALUES ('${address}', '${farm}', 'Proof address');
    INSERT INTO public.customer_contacts (id, customer_id, name) VALUES ('${contact}', '${farm}', '[PAGE] Contact');
    COMMIT;`);
  assert.equal(scalar(`SELECT role FROM public.profiles WHERE id = '${office}';`), 'office');

  saved(deniedRep);
  saved(deniedRep, { edit: true });
  assert.deepEqual(probe(deniedRep, readFarm), { value: '1' });
  assert.deepEqual(probe(deniedRep, insertFarm(deniedRep)), { value: '1' });
  assert.deepEqual(probe(deniedRep, updateFarm), { value: '1' });
  assert.deepEqual(probe(deniedRep, insertContact), { value: '1' });
  assert.deepEqual(probe(deniedRep, updateContact), { value: '1' });
  const legacy = new Map([office, applicator].map((actor) => [actor, actorResults(actor)]));
  for (const result of legacy.values()) {
    assert.deepEqual(result.slice(0, 2), [{ error: 'INSUFFICIENT_ROLE' }, { error: 'INSUFFICIENT_ROLE' }]);
  }
  assert.deepEqual(probe(office, readFarm), { value: '1' });
  const reportResults = reportPages.map((page) => [admin, rep, deniedRep, office, applicator]
    .map((actor) => probe(actor, checkPage(page))));
  for (const statement of [insertAddress, updateAddress, deleteAddress]) refused(deniedRep, statement, addressPermission);
  console.log('[before] Legacy customer write, read and permission expectations passed');

  const migrationTransaction = `BEGIN;\n${sql}\nCOMMIT;`;
  assert.deepEqual(run(migrationTransaction), { value: '' });
  assert.match(run(migrationTransaction).error ?? '', /^PREFLIGHT_PAGE_ACCESS_HELPER_DRIFT/);
  refused(deniedRep, save(deniedRep), pageDenied);
  refused(deniedRep, save(deniedRep, { edit: true }), pageDenied);
  refused(deniedRep, insertFarm(deniedRep), rlsDenied);
  assert.deepEqual(probe(deniedRep, updateFarm), { value: '0' });
  assert.deepEqual(probe(deniedRep, readFarm), { value: '1' });
  refused(deniedRep, insertContact, rlsDenied);
  assert.deepEqual(probe(deniedRep, updateContact), { value: '0' });
  assert.deepEqual(probe(deniedRep, readContact), { value: '1' });
  for (const statement of [insertAddress, updateAddress, deleteAddress]) refused(deniedRep, statement, addressPermission);
  console.log('[after] Denied rep can read and cannot create or change customer records');

  for (const actor of [rep, admin]) {
    saved(actor);
    saved(actor, { edit: true });
    assert.deepEqual(probe(actor, insertFarm(actor)), { value: '1' });
    assert.deepEqual(probe(actor, updateFarm), { value: '1' });
    assert.deepEqual(probe(actor, insertContact), { value: '1' });
    assert.deepEqual(probe(actor, updateContact), { value: '1' });
  }
  refused(rep, insertFarm(deniedRep), rlsDenied);
  for (const [actor, baseline] of legacy) assert.deepEqual(actorResults(actor), baseline);
  for (const [i, page] of reportPages.entries()) {
    assert.deepEqual([admin, rep, deniedRep, office, applicator].map((actor) => probe(actor, checkPage(page))), reportResults[i]);
  }
  console.log('[after] Allowed rep and admin writes, Office/applicator outcomes and existing page checks passed');

  const retry = { key: 'page-access-customers-proof' };
  const receipt = saved(rep, retry, { keep: true });
  assert.deepEqual(probe(rep, `SELECT count(*) FROM public.customer_addresses
    WHERE customer_id = '${receipt.customer_id}' AND label = 'Proof address';`), { value: '1' });
  assert.deepEqual(saved(rep, retry), receipt, 'Control: same request returns the stored receipt while allowed');
  psql(`BEGIN;\n${claims(admin)}\nUPDATE public.profiles SET denied_pages = array_append(denied_pages, 'customers') WHERE id = '${rep}';\nCOMMIT;`);
  refused(rep, save(rep, retry), pageDenied);
  console.log('[after] Retrying a committed save after access is revoked is refused');
  console.log('PAGE_ACCESS_CUSTOMERS_PROOF_PASS');
} finally {
  removeContainer();
}
