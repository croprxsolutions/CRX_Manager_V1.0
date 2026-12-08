import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
if (!supabaseUrl || !anonKey) throw new Error('Set SUPABASE_URL and SUPABASE_ANON_KEY for the local proof.');

let localUrl;
try {
  localUrl = new URL(supabaseUrl);
} catch {
  throw new Error('SUPABASE_URL must be a valid local URL.');
}
if (!['localhost', '127.0.0.1'].includes(localUrl.hostname.toLowerCase())) {
  throw new Error(`Refusing non-local Supabase host: ${localUrl.hostname}`);
}

const payloadSegment = anonKey.split('.')[1];
if (!payloadSegment) throw new Error('SUPABASE_ANON_KEY must be a local JWT without a hosted project ref claim.');
let anonKeyPayload;
try {
  anonKeyPayload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'));
} catch {
  throw new Error('SUPABASE_ANON_KEY could not be decoded as a local JWT; refusing proof.');
}
if (!anonKeyPayload || typeof anonKeyPayload !== 'object' || Array.isArray(anonKeyPayload)) {
  throw new Error('SUPABASE_ANON_KEY must have a valid local JWT payload.');
}
if (Object.prototype.hasOwnProperty.call(anonKeyPayload, 'ref')) {
  throw new Error('Refusing a Supabase anon key with a hosted project ref claim.');
}

const adminEmail = process.env.LOCAL_TEST_EMAIL;
const adminPassword = process.env.LOCAL_TEST_PASSWORD;
if (!adminEmail || !adminPassword) throw new Error('Set LOCAL_TEST_EMAIL and LOCAL_TEST_PASSWORD for a seeded local admin.');

const customerId = randomUUID();
const attemptedContactIds = new Set();
const missingRoles = [];
let expectedSavedContactCount = 0;
let admin = null;
let failure = null;

function createLocalClient() {
  return createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function signIn(email, password, label) {
  const client = createLocalClient();
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`${label} local sign-in failed: ${error.message}`);
  return client;
}

// The probes only prove role behavior if each account really holds the role it is labelled with.
async function assertRole(client, expected, label) {
  const { data: { user } } = await client.auth.getUser();
  const { data, error } = await client.from('profiles').select('role').eq('id', user?.id ?? '').single();
  if (error) throw new Error(`${label} role read failed: ${error.message}`);
  assert.equal(data.role, expected, `${label} account has role ${data.role}, expected ${expected}`);
}

function exactError(error) {
  return { code: error.code, message: error.message, details: error.details };
}

async function probeDuplicateRetry(client, label) {
  const id = randomUUID();
  attemptedContactIds.add(id);
  const payload = {
    id,
    customer_id: customerId,
    name: `Local contact retry ${label} ${id.slice(0, 8)}`,
    is_primary: false,
  };

  const first = await client.from('customer_contacts').insert(payload).select('id, customer_id').single();
  assert.equal(first.error, null, `${label}: first client-id insert failed`);
  assert.equal(first.data?.id, id, `${label}: server did not preserve the client id`);
  assert.equal(first.data?.customer_id, customerId, `${label}: server changed the customer scope`);
  expectedSavedContactCount += 1;

  const retry = await client.from('customer_contacts').insert(payload).select('id, customer_id').single();
  assert(retry.error, `${label}: duplicate insert unexpectedly succeeded`);
  const observed = exactError(retry.error);
  console.log(`${label} retry error the screen sees: ${JSON.stringify(observed)}`);
  assert.equal(observed.code, '23505', `${label}: retry was not refused as a unique violation`);
  const constraintNames = [observed.message, observed.details].filter((value) => typeof value === 'string').join(' ');
  assert.match(constraintNames, /customer_contacts_(?:pkey|customer_id_id_key)/, `${label}: retry did not name a contact id constraint`);
  assert.doesNotMatch(constraintNames, /customer_contacts_one_primary_per_customer_idx|customer_contacts_customer_id_is_primary/, `${label}: retry named a primary-contact constraint`);

  const scoped = await client.from('customer_contacts').select('id, customer_id')
    .eq('id', id).eq('customer_id', customerId);
  assert.equal(scoped.error, null, `${label}: scoped recovery read failed`);
  assert.deepEqual(scoped.data, [{ id, customer_id: customerId }], `${label}: scoped read did not return exactly its contact`);

  const otherCustomer = await client.from('customer_contacts').select('id, customer_id')
    .eq('id', id).eq('customer_id', randomUUID());
  assert.equal(otherCustomer.error, null, `${label}: decoy scoped read failed`);
  assert.deepEqual(otherCustomer.data, [], `${label}: another customer unexpectedly saw the contact`);

  const count = await client.from('customer_contacts').select('id', { count: 'exact' })
    .eq('customer_id', customerId);
  assert.equal(count.error, null, `${label}: row count read failed`);
  assert.equal(count.count, expectedSavedContactCount, `${label}: expected exactly one saved contact per successful probe`);
}

async function probeOfficeRefusal(email, password) {
  const office = await signIn(email, password, 'Office');
  await assertRole(office, 'office', 'Office');
  const id = randomUUID();
  attemptedContactIds.add(id);
  const result = await office.from('customer_contacts').insert({
    id,
    customer_id: customerId,
    name: `Local office refusal ${id.slice(0, 8)}`,
    is_primary: false,
  }).select('id').single();
  assert.equal(result.error?.code, '42501', 'Office insert must be refused with PostgreSQL 42501');
  console.log('Office insert refused with code 42501.');
}

function uuidLiteral(value) {
  assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  return `'${value}'::uuid`;
}

async function cleanupWithLocalDatabase() {
  const container = process.env.LOCAL_DB_CONTAINER;
  if (!container || !container.startsWith('crx-screen-')) {
    throw new Error('API cleanup was refused. Set LOCAL_DB_CONTAINER to the local screen database container (name must start with crx-screen-) for cleanup fallback.');
  }
  const contacts = [...attemptedContactIds].map(uuidLiteral);
  const contactPredicate = contacts.length ? `id IN (${contacts.join(', ')})` : 'false';
  const sql = `SET session_replication_role = replica; DELETE FROM public.customer_contacts WHERE ${contactPredicate}; DELETE FROM public.customers WHERE id = ${uuidLiteral(customerId)};`;
  execFileSync('docker', ['exec', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  const remainingContacts = await admin.from('customer_contacts').select('id').in('id', [...attemptedContactIds]);
  const remainingCustomer = await admin.from('customers').select('id').eq('id', customerId);
  if (remainingContacts.error || remainingContacts.data?.length || remainingCustomer.error || remainingCustomer.data?.length) {
    throw new Error('Local database cleanup fallback left one or more generated test rows behind.');
  }
  console.log('Cleanup completed through the approved local database fallback.');
}

async function cleanup() {
  if (!admin) return;
  let apiCleanupRefused = false;
  const contactIds = [...attemptedContactIds];
  if (contactIds.length) {
    const { error } = await admin.from('customer_contacts').delete().in('id', contactIds);
    if (error) {
      apiCleanupRefused = true;
    } else {
      const remaining = await admin.from('customer_contacts').select('id').in('id', contactIds);
      apiCleanupRefused = Boolean(remaining.error || remaining.data?.length);
    }
  }
  if (!apiCleanupRefused) {
    const { error } = await admin.from('customers').delete().eq('id', customerId);
    if (error) {
      apiCleanupRefused = true;
    } else {
      const remaining = await admin.from('customers').select('id').eq('id', customerId);
      apiCleanupRefused = Boolean(remaining.error || remaining.data?.length);
    }
  }
  if (apiCleanupRefused) {
    console.log('API cleanup was refused; using LOCAL_DB_CONTAINER for these generated test ids only.');
    await cleanupWithLocalDatabase();
  }
}

try {
  admin = await signIn(adminEmail, adminPassword, 'Admin');
  await assertRole(admin, 'admin', 'Admin');
  const customer = await admin.from('customers').insert({
    id: customerId,
    farm_name: `Local contact retry proof ${customerId.slice(0, 8)}`,
  }).select('id').single();
  assert.equal(customer.error, null, 'Could not create the disposable local customer');
  assert.equal(customer.data?.id, customerId, 'The disposable customer id changed');

  await probeDuplicateRetry(admin, 'Admin');

  const repEmail = process.env.LOCAL_REP_EMAIL;
  const repPassword = process.env.LOCAL_REP_PASSWORD;
  if (repEmail && repPassword) {
    const rep = await signIn(repEmail, repPassword, 'Sales rep');
    await assertRole(rep, 'sales_rep', 'Sales rep');
    await probeDuplicateRetry(rep, 'Sales rep');
  } else {
    missingRoles.push('sales rep');
    console.log('SKIPPED sales rep probe: set LOCAL_REP_EMAIL and LOCAL_REP_PASSWORD to include it.');
  }

  const officeEmail = process.env.LOCAL_OFFICE_EMAIL;
  const officePassword = process.env.LOCAL_OFFICE_PASSWORD;
  if (officeEmail && officePassword) {
    await probeOfficeRefusal(officeEmail, officePassword);
  } else {
    missingRoles.push('office');
    console.log('SKIPPED office refusal probe: set LOCAL_OFFICE_EMAIL and LOCAL_OFFICE_PASSWORD to include it.');
  }
} catch (error) {
  failure = error;
} finally {
  try {
    await cleanup();
  } catch (error) {
    failure ??= error;
  }
}

if (failure) {
  console.error(`FAIL - ${failure instanceof Error ? failure.message : String(failure)}`);
  process.exitCode = 1;
} else if (missingRoles.length) {
  console.log('CUSTOMER_CONTACT_ADD_RETRY_LOCAL_PARTIAL');
  console.error(`Skipped role probes: ${missingRoles.join(', ')}.`);
  process.exitCode = 1;
} else {
  console.log('CUSTOMER_CONTACT_ADD_RETRY_LOCAL_PASS');
}
