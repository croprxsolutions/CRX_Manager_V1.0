#!/usr/bin/env node
/**
 * #2976 / #2971 before/after permission regression test on the real migration chain.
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
const oldPrimary = id('ac13');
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

function probe(uid, statement, { keep = false, setup = '' } = {}) {
  return run(`BEGIN;\n${claims(uid)}\n${setup}\nSET LOCAL ROLE authenticated;\n${statement}\n${keep ? 'COMMIT;' : 'ROLLBACK;'}`);
}

function save(actor, { edit = false, key = null, patch = {}, addresses } = {}) {
  const target = edit ? `'${farm}'` : 'NULL';
  const payload = edit
    ? `(SELECT jsonb_build_object('row_version_expected', row_version, 'assigned_sales_rep', assigned_sales_rep,
      'assigned_tier', assigned_tier, 'credit_limit_cents', credit_limit_cents)
      FROM public.customers WHERE id = '${farm}') || '${JSON.stringify({ farm_name: '[PAGE] Edited', ...patch })}'::jsonb`
    : `'${JSON.stringify({ farm_name: '[PAGE] New farm', assigned_sales_rep: actor, assigned_tier: 1, ...patch })}'::jsonb`;
  const addressPayload = addresses ?? (edit ? [{ id: address, label: 'Proof address' }] : [{ label: 'Proof address' }]);
  return `SELECT public.save_customer(${target}, ${payload}, '${JSON.stringify(addressPayload)}', '${actor}', ${key ? `'${key}'` : 'NULL'});`;
}

const countWrite = (write) => `WITH written AS (${write} RETURNING 1) SELECT count(*) FROM written;`;
const insertFarm = (assigned) => countWrite(`INSERT INTO public.customers (farm_name, assigned_sales_rep) VALUES ('[PAGE] Direct farm', '${assigned}')`);
const changeFarm = (set) => countWrite(`UPDATE public.customers SET ${set} WHERE id = '${farm}'`);
const updateFarm = changeFarm("notes = '[PAGE] Direct edit'");
const insertContact = countWrite(`INSERT INTO public.customer_contacts (customer_id, name) VALUES ('${farm}', '[PAGE] New contact')`);
const updateContact = countWrite(`UPDATE public.customer_contacts SET name = '[PAGE] Edited contact' WHERE id = '${contact}'`);
const promoteContact = `SELECT public.set_primary_customer_contact('${farm}', '${contact}');`;
const insertAddress = countWrite(`INSERT INTO public.customer_addresses (customer_id, label) VALUES ('${farm}', 'Direct address')`);
const updateAddress = countWrite(`UPDATE public.customer_addresses SET label = 'Direct edit' WHERE id = '${address}'`);
const deleteAddress = countWrite(`DELETE FROM public.customer_addresses WHERE id = '${address}'`);

function saved(actor, options, probeOptions) {
  const result = probe(actor, save(actor, options), probeOptions);
  assert.equal(result.error, undefined, JSON.stringify(result));
  const receipt = JSON.parse(result.value);
  assert.equal(receipt.status, 'saved');
  assert.match(receipt.customer_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(Object.keys(receipt).sort(), ['_request_fingerprint', 'customer_id', 'default_commission_split', 'row_version', 'status']);
  if (options?.edit) assert.equal(receipt.customer_id, farm);
  return receipt;
}

function refused(actor, statement, pattern, probeOptions) {
  const result = probe(actor, statement, probeOptions);
  assert.match(result.error ?? '', pattern, `${statement}\n${JSON.stringify(result)}`);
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
// Exercise the address row policies with the minimum temporary grants. Every probe rolls back.
const addressGrants = { setup: 'GRANT INSERT, UPDATE, DELETE ON public.customer_addresses TO authenticated;' };
const balance = `SELECT prepay_balance_cents FROM public.customers WHERE id = '${farm}';`;
const recordPrepay = `SELECT public.create_prepay_check_splits('${farm}', 'PAGE-CHK',
  '[{"label":"A","amount_cents":12345}]'::jsonb, '${office}', 'page-office-prepay');
  ${balance}`;

try {
  buildContainer({ stopBefore: candidate });
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${deniedRep}', 'page-denied@example.invalid', '{"full_name":"[PAGE] Denied rep","role":"sales_rep"}'),
    ('${office}', 'page-office@example.invalid', '{"full_name":"[PAGE] Office","role":"office"}');
    BEGIN;
    ${claims(admin)}
    UPDATE public.profiles SET is_active = true, denied_pages = ARRAY['customers']
      WHERE id IN ('${deniedRep}', '${admin}', '${applicator}');
    UPDATE public.profiles SET is_active = true, denied_pages = ARRAY[]::text[] WHERE id = '${office}';
    UPDATE public.profiles SET is_active = true, denied_pages = ARRAY['reports','sales-reports','inventory']
      WHERE id = '${rep}';
    INSERT INTO public.customers (id, farm_name, assigned_sales_rep) VALUES ('${farm}', '[PAGE] Existing farm', '${rep}');
    INSERT INTO public.customer_addresses (id, customer_id, label) VALUES ('${address}', '${farm}', 'Proof address');
    INSERT INTO public.customer_contacts (id, customer_id, name, is_primary) VALUES
      ('${contact}', '${farm}', '[PAGE] Contact', false), ('${oldPrimary}', '${farm}', '[PAGE] Old primary', true);
    COMMIT;`);
  assert.equal(scalar(`SELECT role FROM public.profiles WHERE id = '${office}';`), 'office');

  saved(deniedRep);
  saved(deniedRep, { edit: true });
  assert.deepEqual(probe(deniedRep, readFarm), { value: '1' });
  assert.deepEqual(probe(deniedRep, insertFarm(deniedRep)), { value: '1' });
  assert.deepEqual(probe(deniedRep, updateFarm), { value: '1' });
  assert.deepEqual(probe(deniedRep, insertContact), { value: '1' });
  assert.deepEqual(probe(deniedRep, updateContact), { value: '1' });
  const legacyApplicator = actorResults(applicator);
  assert.deepEqual(legacyApplicator.slice(0, 2), [{ error: 'INSUFFICIENT_ROLE' }, { error: 'INSUFFICIENT_ROLE' }]);
  for (const statement of [save(office), save(office, { edit: true })]) refused(office, statement, /^INSUFFICIENT_ROLE$/);
  for (const statement of [insertFarm(office), insertContact]) refused(office, statement, rlsDenied);
  for (const statement of [updateFarm, updateContact]) assert.deepEqual(probe(office, statement), { value: '0' });
  refused(office, promoteContact, /^CONTACT_NOT_FOUND$/);
  for (const statement of [readFarm, readContact]) assert.deepEqual(probe(office, statement), { value: '1' });
  assert.deepEqual(probe(office, recordPrepay), { value: '12345' });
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
  refused(rep, save(rep, { patch: { assigned_sales_rep: deniedRep } }), /^REP_MUST_SELF_ASSIGN$/);
  assert.deepEqual(actorResults(applicator), legacyApplicator);
  for (const [i, page] of reportPages.entries()) {
    assert.deepEqual([admin, rep, deniedRep, office, applicator].map((actor) => probe(actor, checkPage(page))), reportResults[i]);
  }
  console.log('[after] Allowed rep and admin writes, applicator outcomes and existing page checks passed');

  assert.deepEqual(probe(office, checkPage('customers')), { value: 'ok' });
  const officeRetry = { key: 'page-access-office-proof' };
  const officeReceipt = saved(office, officeRetry, { keep: true });
  const officeBulkReceipt = saved(office, { addresses: [], patch: { farm_name: '[PAGE] Bulk farm', is_active: true } }, { keep: true });
  const unassignedReceipts = [null, undefined].map((assignment) => saved(office, {
    patch: { assigned_sales_rep: assignment },
  }, { keep: true }));
  for (const receipt of [officeReceipt, officeBulkReceipt, ...unassignedReceipts]) {
    assert.deepEqual(probe(office, `SELECT assigned_sales_rep IS NULL FROM public.customers
      WHERE id = '${receipt.customer_id}';`), { value: 't' });
  }
  assert.deepEqual(saved(office, officeRetry), officeReceipt);
  refused(office, save(office, { ...officeRetry, patch: { assigned_sales_rep: null } }), /^IDEMPOTENCY_PAYLOAD_CONFLICT$/);
  refused(office, save(office, { patch: { assigned_sales_rep: rep } }), /^OFFICE_CANNOT_ASSIGN_REP$/);
  saved(office, { edit: true }, { keep: true });
  assert.deepEqual(probe(office, `SELECT farm_name FROM public.customers WHERE id = '${farm}';`), { value: '[PAGE] Edited' });
  refused(office, insertFarm(office), rlsDenied);
  for (const statement of [updateFarm, insertContact, updateContact]) {
    assert.deepEqual(probe(office, statement), { value: '1' });
  }
  assert.deepEqual(probe(office, `${promoteContact}
    SELECT cc.is_primary AND c.contact_name = cc.name AND NOT (SELECT is_primary FROM public.customer_contacts WHERE id = '${oldPrimary}')
    FROM public.customer_contacts cc JOIN public.customers c ON c.id = cc.customer_id WHERE cc.id = '${contact}';`), { value: 't' });
  assert.deepEqual(probe(office, `UPDATE public.customers SET contact_name = '[PAGE] Mirrored' WHERE id = '${farm}';
    SELECT name FROM public.customer_contacts WHERE customer_id = '${farm}' AND is_primary;`), { value: '[PAGE] Mirrored' });
  for (const statement of [insertAddress, updateAddress]) {
    refused(office, statement, addressPermission);
    assert.deepEqual(probe(office, statement, addressGrants), { value: '1' });
  }
  assert.deepEqual(probe(office, deleteAddress, addressGrants), { value: '0' });

  const split = { splits: [{ recipient_user_id: rep, percentage: 100 }] };
  for (const [patch, sqlChange, error] of [
    [{ assigned_sales_rep: office }, `assigned_sales_rep = '${office}'`, /^REP_CANNOT_REASSIGN$/],
    [{ default_commission_split: split }, `default_commission_split = '${JSON.stringify(split)}'`, /^COMMISSION_SPLIT_ADMIN_ONLY:/],
    [{ assigned_tier: 2 }, 'assigned_tier = 2', /^TIER_ADMIN_ONLY:/],
    [{ credit_limit_cents: 500 }, 'credit_limit_cents = 500', /^CREDIT_LIMIT_ADMIN_ONLY:/],
  ]) {
    refused(office, save(office, { edit: true, patch }), error);
    refused(office, changeFarm(sqlChange), error);
    // An Office create ignores a sent tier and stores the Settings Default Tier (checked below).
    if (!('assigned_sales_rep' in patch) && !('assigned_tier' in patch)) refused(office, save(office, { patch }), error);
  }
  // Office cannot read Settings, so its screens send tier 1; the create stores the configured default.
  const defaultTier2 = `INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('default_tier', '2')
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;`;
  // Two statements: a row inserted by save_customer is not visible to the statement that called it.
  const storedTier = (sql) => `SELECT set_config('proof.created', (${sql.slice('SELECT '.length, -1)})->>'customer_id', true);
    SELECT assigned_tier FROM public.customers WHERE id = current_setting('proof.created')::uuid;`;
  assert.deepEqual(probe(office, storedTier(save(office, { patch: { assigned_tier: 1 } })), { setup: defaultTier2 }), { value: '2' });
  assert.deepEqual(probe(office, storedTier(save(office, { patch: { assigned_tier: 3 } })), { setup: defaultTier2 }), { value: '2' });
  assert.deepEqual(probe(office, storedTier(save(office))), { value: '1' });
  // A negative grace period or rate would make the finance-charge run bill current invoices.
  const negativeFinance = /^FINANCE_CHARGE_NEGATIVE:/;
  refused(office, save(office, { edit: true, patch: { finance_charge_grace_days: -10 } }), negativeFinance);
  refused(office, save(office, { patch: { finance_charge_rate: -1 } }), negativeFinance);
  refused(admin, save(admin, { edit: true, patch: { finance_charge_grace_days: -1 } }), negativeFinance);
  saved(office, { edit: true, patch: { finance_charge_grace_days: 0, finance_charge_rate: 1.5 } });
  refused(office, changeFarm('finance_charge_grace_days = -5'), negativeFinance);
  refused(office, changeFarm('finance_charge_rate = -0.5'), negativeFinance);
  refused(office, changeFarm("finance_charge_rate = 'NaN'"), negativeFinance);
  refused(office, changeFarm("finance_charge_rate = 'Infinity'"), negativeFinance);
  // A stored legacy negative value does not block an unrelated edit that resends it unchanged.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.customers SET finance_charge_grace_days = -3, finance_charge_enabled = false WHERE id = '${farm}';
    COMMIT;`, { user: 'supabase_admin' });
  saved(office, { edit: true, patch: { finance_charge_grace_days: -3, notes: '[PAGE] Legacy grace kept' } }, { keep: true });
  assert.deepEqual(probe(office, `SELECT finance_charge_grace_days || ':' || notes FROM public.customers WHERE id = '${farm}';`),
    { value: '-3:[PAGE] Legacy grace kept' });
  // Turning finance charges on cannot put a legacy negative value back into use.
  refused(office, save(office, { edit: true, patch: { finance_charge_grace_days: -3, finance_charge_enabled: true } }), negativeFinance);
  refused(office, changeFarm('finance_charge_enabled = true'), negativeFinance);
  // The finance-charge run treats NULL as on.
  refused(office, changeFarm('finance_charge_enabled = NULL'), negativeFinance);
  saved(office, { edit: true, patch: { finance_charge_grace_days: 0 } }, { keep: true });
  refused(office, changeFarm('prepay_balance_cents = 12345'), /^PREPAY_BALANCE_SERVER_ONLY:/);
  assert.deepEqual(probe(office, recordPrepay), { value: '12345' });
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.invoices (invoice_number, customer_id, status, posted_at, created_by)
      VALUES ('PAGE-POSTED', '${farm}', 'posted', now(), '${admin}');
    COMMIT;`, { user: 'supabase_admin' });
  refused(office, changeFarm('is_active = false'), /^CUSTOMER_HAS_OPEN_INVOICES:/);
  refused(office, save(office, { edit: true, patch: { is_active: false } }), /^CUSTOMER_HAS_OPEN_INVOICES:/);
  console.log('[after] Allowed Office writes and contact mirrors, unassigned creates on the Settings Default Tier, admin-only field refusals, negative finance-charge refusals (screen and direct), legacy negative values not blocking other edits but refused when finance charges are turned on, non-finite rates refused, and prepay passed');

  const retry = { key: 'page-access-customers-proof' };
  const receipt = saved(rep, retry, { keep: true });
  assert.deepEqual(probe(rep, `SELECT count(*) FROM public.customer_addresses
    WHERE customer_id = '${receipt.customer_id}' AND label = 'Proof address';`), { value: '1' });
  assert.deepEqual(saved(rep, retry), receipt, 'Control: same request returns the stored receipt while allowed');
  psql(`BEGIN;\n${claims(admin)}\nUPDATE public.profiles SET denied_pages = array_append(denied_pages, 'customers')
    WHERE id IN ('${rep}', '${office}');\nCOMMIT;`);
  refused(rep, save(rep, retry), pageDenied);
  for (const statement of [checkPage('customers'), save(office), save(office, { edit: true }), save(office, officeRetry)]) {
    refused(office, statement, pageDenied);
  }
  for (const statement of [insertFarm(office), insertContact]) refused(office, statement, rlsDenied);
  for (const statement of [updateFarm, updateContact]) assert.deepEqual(probe(office, statement), { value: '0' });
  refused(office, promoteContact, /^CONTACT_NOT_FOUND$/);
  for (const statement of [insertAddress, updateAddress, deleteAddress]) refused(office, statement, addressPermission);
  refused(office, insertAddress, rlsDenied, addressGrants);
  assert.deepEqual(probe(office, updateAddress, addressGrants), { value: '0' });
  for (const statement of [readFarm, readContact]) assert.deepEqual(probe(office, statement), { value: '1' });
  assert.deepEqual(probe(office, recordPrepay), { value: '12345' });
  psql(`BEGIN;\n${claims(admin)}\nUPDATE public.profiles SET is_active = false, denied_pages = ARRAY[]::text[] WHERE id = '${office}';\nCOMMIT;`);
  refused(office, checkPage('customers'), pageDenied);
  refused(office, save(office), /^INSUFFICIENT_ROLE$/);
  assert.deepEqual(probe(office, 'SELECT public.is_office();'), { value: 'f' });
  console.log('[after] Revoked Office access blocks customer writes and receipts, and billing retains its own authorization');
  console.log('PAGE_ACCESS_CUSTOMERS_PROOF_PASS');
} finally {
  removeContainer();
}
