#!/usr/bin/env node
// Run with node in a Docker-enabled checkout. The disposable database has no network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildContainer, claims, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } from './undo-paths/harness.mjs';

const candidate = '20270415110000_customer_writes_office_and_page_access.sql';
const migration = readFileSync(path.join(ROOT, 'supabase', 'migrations', candidate), 'utf8').replaceAll('\r\n', '\n');
const office = id('b1');
const deniedOffice = id('b2');
const deniedRep = id('b3');
const inactiveOffice = id('b4');
const farm = id('c1');
const contact = id('c2');
const address = id('c3');
const document = id('c5');
const fact = id('c6');
const identity = id('c7');

function run(sql, flags = []) {
  const result = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags], {
    input: sql, allowFailure: true,
  });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}`.trim() };
}

function probe(actor, sql) {
  return run(`BEGIN;\n${claims(actor)}\nSET LOCAL ROLE authenticated;\n${sql}\nROLLBACK;`, ['-A', '-t']);
}

function succeeds(actor, sql, expected) {
  const result = probe(actor, sql);
  assert.equal(result.status, 0, result.output);
  if (expected !== undefined) assert.equal(result.output.split(/\r?\n/).at(-1), expected, result.output);
}

function refuses(actor, sql, expected) {
  const result = probe(actor, sql);
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, expected);
}

function createSql(actor, tier, name, withAddress = false, extraPayload = "'{}'::jsonb") {
  const addresses = withAddress ? `'[{"label":"Shop","address_line":"100 Test Road"}]'` : "'[]'";
  return `public.save_customer(NULL, jsonb_build_object('farm_name', '${name}', 'assigned_sales_rep', '${actor}',
    'assigned_tier', ${tier}, 'is_active', true) || ${extraPayload}, ${addresses}, '${actor}', '${name}')`;
}

function verifyOfficeWrites(tier) {
  for (const [name, withAddress] of [['proof-office-form', true], ['proof-office-import', false]]) {
    succeeds(office, `DO $check$
      DECLARE receipt jsonb; customer uuid;
      BEGIN
        receipt := ${createSql(office, tier, name, withAddress)};
        customer := (receipt->>'customer_id')::uuid;
        IF NOT EXISTS (SELECT 1 FROM public.customers WHERE id = customer AND farm_name = '${name}'
                       AND assigned_sales_rep IS NULL AND assigned_tier = ${tier} AND is_active) THEN
          RAISE EXCEPTION 'Office customer was not saved with the expected values';
        END IF;
        IF ${withAddress} IS DISTINCT FROM EXISTS (SELECT 1 FROM public.customer_addresses WHERE customer_id = customer AND label = 'Shop') THEN
          RAISE EXCEPTION 'Office customer address did not match the form or import';
        END IF;
        IF ${createSql(office, tier, name, withAddress)} IS DISTINCT FROM receipt THEN
          RAISE EXCEPTION 'Office retry returned a different receipt';
        END IF;
      END; $check$;`);
  }

  succeeds(office, `DO $check$
    DECLARE version bigint; receipt jsonb;
    BEGIN
      SELECT row_version INTO STRICT version FROM public.customers WHERE id = '${farm}';
      receipt := public.save_customer('${farm}', jsonb_build_object('farm_name', 'Office edit',
        'assigned_sales_rep', '${USERS.rep}', 'finance_charge_rate', 8, 'finance_charge_enabled', false,
        'finance_charge_grace_days', 15, 'payment_terms', 'Net 30', 'row_version_expected', version),
        '[{"id":"${address}","label":"Edited address","address_line":"100 Test Road"}]', '${office}', 'proof-office-edit');
      IF receipt->>'status' IS DISTINCT FROM 'saved'
         OR NOT EXISTS (SELECT 1 FROM public.customers WHERE id = '${farm}' AND farm_name = 'Office edit' AND assigned_sales_rep = '${USERS.rep}'
                        -- Mason 2026-12-02: Office may change rates and payment terms.
                        AND finance_charge_rate = 8 AND NOT finance_charge_enabled AND finance_charge_grace_days = 15 AND payment_terms = 'Net 30')
         OR NOT EXISTS (SELECT 1 FROM public.customer_addresses WHERE id = '${address}' AND label = 'Edited address') THEN
        RAISE EXCEPTION 'Office edit did not save the customer, its rates and terms, and address';
      END IF;
    END; $check$;`);

  succeeds(office, `INSERT INTO public.customer_contacts (id, customer_id, name) VALUES ('${id('c4')}', '${farm}', 'Office contact');
    UPDATE public.customer_contacts SET name = 'Updated contact' WHERE id = '${id('c4')}';
    SELECT public.set_primary_customer_contact('${farm}', '${id('c4')}');
    SELECT (SELECT name FROM public.customer_contacts WHERE id = '${id('c4')}' AND is_primary)
      || '/' || (SELECT contact_name FROM public.customers WHERE id = '${farm}');`, 'Updated contact/Updated contact');

  succeeds(office, `DO $check$
    DECLARE start_version bigint;
    BEGIN
      SELECT row_version INTO STRICT start_version FROM public.customers WHERE id = '${farm}';
      UPDATE public.customers SET crops = ARRAY['soybeans'] WHERE id = '${farm}' AND row_version = start_version;
      IF NOT FOUND THEN RAISE EXCEPTION 'Office could not update crops'; END IF;
      UPDATE public.customers SET crops = ARRAY['corn'] WHERE id = '${farm}' AND row_version = start_version;
      IF FOUND THEN RAISE EXCEPTION 'An old crop write overwrote the saved list'; END IF;
      IF (SELECT crops FROM public.customers WHERE id = '${farm}') IS DISTINCT FROM ARRAY['soybeans'] THEN
        RAISE EXCEPTION 'Saved crops were lost';
      END IF;
    END; $check$;`);
}

function verifyDeniedWrites(actor, denial, tier) {
  refuses(actor, `SELECT ${createSql(actor, tier, 'proof-denied')};`, denial);
  refuses(actor, `SELECT public.save_customer('${farm}', '{}'::jsonb, '[]', '${actor}', 'proof-denied-edit');`, denial);
  succeeds(actor, `WITH updated AS (UPDATE public.customers SET crops = ARRAY['corn'] WHERE id = '${farm}' RETURNING id)
    SELECT count(*) FROM updated;`, '0');
  succeeds(actor, `WITH updated AS (UPDATE public.customer_contacts SET name = 'Denied' WHERE id = '${contact}' RETURNING id)
    SELECT count(*) FROM updated;`, '0');
  refuses(actor, `INSERT INTO public.customer_contacts (customer_id, name) VALUES ('${farm}', 'Denied');`, /row-level security/);
  refuses(actor, `SELECT public.set_primary_customer_contact('${farm}', '${contact}');`, /CONTACT_NOT_FOUND/);
}

function verifyRepWrites(tier) {
  succeeds(USERS.rep, `INSERT INTO public.customers (farm_name, assigned_sales_rep, assigned_tier)
    VALUES ('Direct rep create', '${USERS.rep}', ${tier});
    UPDATE public.customers SET crops = ARRAY['corn'], finance_charge_rate = 8, payment_terms = 'Net 30'
      WHERE id = '${farm}';
    UPDATE public.customer_contacts SET name = 'Rep contact' WHERE id = '${contact}';
    INSERT INTO public.customer_contacts (customer_id, name) VALUES ('${farm}', 'New rep contact');
    SELECT concat_ws('/', (SELECT crops[1] FROM public.customers WHERE id = '${farm}' AND finance_charge_rate = 8 AND payment_terms = 'Net 30'),
      (SELECT name FROM public.customer_contacts WHERE id = '${contact}'),
      (SELECT label FROM public.customer_addresses WHERE id = '${address}'),
      (SELECT count(*) FROM public.customer_contacts WHERE customer_id = '${farm}'),
      (SELECT count(*) FROM public.customer_addresses WHERE customer_id = '${farm}'));`, 'corn/Rep contact/Original address/2/1');
  // Addresses change only through save_customer: no role writes customer_addresses directly (20260730235031).
  refuses(USERS.rep, `UPDATE public.customer_addresses SET label = 'Rep address' WHERE id = '${address}';`,
    /permission denied for table customer_addresses/);
  refuses(USERS.rep, `INSERT INTO public.customers (farm_name, assigned_sales_rep, assigned_tier)
    VALUES ('Wrong rep', '${deniedRep}', ${tier});`, /row-level security/);
}

function verifyOfficeRefusals(tier) {
  refuses(office, `INSERT INTO public.customers (farm_name, assigned_tier)
    VALUES ('Office direct create', ${tier});`, /row-level security/);
  refuses(office, `INSERT INTO public.customer_addresses (customer_id, label)
    VALUES ('${farm}', 'Office direct address');`, /permission denied for table customer_addresses/);
  refuses(office, `UPDATE public.customer_addresses SET label = 'Denied' WHERE id = '${address}';`,
    /permission denied for table customer_addresses/);
  assert.equal(scalar(`SELECT label FROM public.customer_addresses WHERE id = '${address}';`), 'Original address');

  const customerSnapshot = `SELECT to_jsonb(c) FROM public.customers c WHERE id = '${farm}';`;
  const before = scalar(customerSnapshot);
  refuses(office, `SELECT ${createSql(office, tier, 'proof-office-inactive-create', false, "'{\"is_active\":false}'::jsonb")};`,
    /CUSTOMER_STATUS_ROLE_REQUIRED/);
  assert.equal(scalar(customerSnapshot), before, 'Refused Office writes changed the customer');
}

function verifyRelatedWrites() {
  const insertDocument = (actor) => `INSERT INTO public.customer_documents
    (customer_id, document_type, storage_path, filename, mime_type, size_bytes, uploaded_by)
    VALUES ('${farm}', 'other', '${farm}/${id('c8')}-new.pdf', 'new.pdf', 'application/pdf', 1, '${actor}');`;
  const insertFact = (actor) => `INSERT INTO public.customer_facts
    (customer_id, category, fact_key, value_text, entered_by)
    VALUES ('${farm}', 'agronomy', 'proof_new_fact', 'New fact', '${actor}');`;
  const insertIdentity = `INSERT INTO public.external_identities (customer_id, provider, external_id)
    VALUES ('${farm}', 'proof', 'new-id');`;
  const removeDocument = `SELECT public.soft_delete_customer_document('${document}', '${farm}', 'proof-delete-document');`;
  const factCalls = [
    `SELECT public.log_customer_fact('${farm}', 'agronomy', 'proof_log_fact', 'New fact', p_idempotency_key => 'proof-log-fact');`,
    `SELECT public.review_customer_fact('${fact}', 'verified', p_idempotency_key => 'proof-review-fact');`,
    `SELECT public.supersede_customer_fact('${fact}', 'Updated fact', NULL, NULL, NULL, 'proof-supersede-fact');`,
  ];
  for (const actor of [USERS.rep, USERS.admin]) {
    succeeds(actor, insertDocument(actor));
    succeeds(actor, insertFact(actor));
    succeeds(actor, insertIdentity);
    succeeds(actor, removeDocument);
    succeeds(actor, factCalls[0]);
    succeeds(actor, factCalls[1]);
  }
  refuses(deniedRep, insertDocument(deniedRep), /row-level security/);
  refuses(deniedRep, insertFact(deniedRep), /row-level security/);
  refuses(deniedRep, insertIdentity, /row-level security/);
  refuses(deniedRep, removeDocument, /PAGE_ACCESS_DENIED: customers/);
  for (const sql of factCalls) refuses(deniedRep, sql, /PAGE_ACCESS_DENIED: customers/);
  for (const [table, record, column, changed, original] of [
    ['customer_documents', document, 'notes', 'Changed', 'Original document'],
    ['external_identities', identity, 'external_id', 'changed-id', 'original-id'],
  ]) {
    const update = `WITH updated AS (UPDATE public.${table} SET ${column} = '${changed}' WHERE id = '${record}' RETURNING id)
      SELECT count(*) FROM updated;`;
    succeeds(USERS.rep, update, '1');
    succeeds(USERS.admin, update, '1');
    succeeds(deniedRep, update, '0');
    succeeds(deniedRep, `SELECT ${column} FROM public.${table} WHERE id = '${record}';`, original);
  }
  succeeds(deniedRep, `SELECT value_text FROM public.customer_facts WHERE id = '${fact}';`, 'Original fact');
}

try {
  buildContainer({ stopBefore: candidate });
  seedUsers();
  const tier = Number(scalar(`SELECT COALESCE((SELECT CASE WHEN setting_value IN ('2', '3')
    THEN setting_value::integer ELSE 1 END FROM public.app_settings WHERE setting_key = 'default_tier'), 1);`));
  assert.ok([1, 2, 3].includes(tier));
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data)
    SELECT uid, label || '@example.invalid', jsonb_build_object('full_name', label, 'role', 'sales_rep')
    FROM (VALUES ('${office}'::uuid, 'customer-office'), ('${deniedOffice}', 'customer-denied-office'),
      ('${deniedRep}', 'customer-denied-rep'), ('${inactiveOffice}', 'customer-inactive-office')) AS people(uid, label);`);
  psql(`SET session_replication_role = replica;
    UPDATE public.profiles SET role = 'office' WHERE id IN ('${office}', '${deniedOffice}', '${inactiveOffice}');
    UPDATE public.profiles SET is_active = false WHERE id = '${inactiveOffice}';
    UPDATE public.profiles SET is_active = true, denied_pages = ARRAY['customers']
      WHERE id IN ('${USERS.admin}', '${deniedOffice}', '${deniedRep}');
    UPDATE public.profiles SET is_active = true, denied_pages = '{}' WHERE id IN ('${office}', '${USERS.rep}');
    INSERT INTO public.customers (id, farm_name, assigned_sales_rep, assigned_tier) VALUES ('${farm}', 'Proof farm', '${USERS.rep}', ${tier});
    INSERT INTO public.customer_contacts (id, customer_id, name, is_primary) VALUES ('${contact}', '${farm}', 'Original primary', true);
    INSERT INTO public.customer_addresses (id, customer_id, label, address_line) VALUES ('${address}', '${farm}', 'Original address', '100 Test Road');
    INSERT INTO public.customer_documents (id, customer_id, document_type, storage_path, filename, mime_type, size_bytes, uploaded_by, notes)
      VALUES ('${document}', '${farm}', 'other', '${farm}/${document}-original.pdf', 'original.pdf', 'application/pdf', 1, '${USERS.rep}', 'Original document');
    INSERT INTO public.customer_facts (id, customer_id, category, fact_key, value_text, entered_by)
      VALUES ('${fact}', '${farm}', 'agronomy', 'proof_original_fact', 'Original fact', '${USERS.rep}');
    INSERT INTO public.external_identities (id, customer_id, provider, external_id)
      VALUES ('${identity}', '${farm}', 'proof', 'original-id');
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  refuses(office, `SELECT ${createSql(office, tier, 'proof-before')};`, /INSUFFICIENT_ROLE/);
  succeeds(deniedRep, `SELECT (${createSql(deniedRep, tier, 'proof-rep-before')})->>'status';`, 'saved');
  const applied = run(migration, ['-1', '-f', '-']);
  assert.equal(applied.status, 0, applied.output);
  const duplicate = run(migration, ['-1', '-f', '-']);
  assert.notEqual(duplicate.status, 0, duplicate.output);
  assert.match(duplicate.output, /CUSTOMER_WRITES_PREFLIGHT/);

  verifyOfficeWrites(tier);
  verifyOfficeRefusals(tier);
  verifyRepWrites(tier);
  verifyRelatedWrites();
  for (const actor of [deniedOffice, deniedRep]) {
    verifyDeniedWrites(actor, /PAGE_ACCESS_DENIED: customers/, tier);
    succeeds(actor, `SELECT count(*) FROM public.customers WHERE id = '${farm}';`, '1');
    succeeds(actor, `SELECT count(*) FROM public.customer_contacts WHERE id = '${contact}';`, '1');
    succeeds(actor, `SELECT count(*) FROM public.customer_addresses WHERE id = '${address}';`, '1');
  }
  verifyDeniedWrites(inactiveOffice, /INSUFFICIENT_ROLE/, tier);
  verifyDeniedWrites(USERS.driver, /INSUFFICIENT_ROLE/, tier);
  verifyDeniedWrites(USERS.applicator, /INSUFFICIENT_ROLE/, tier);
  succeeds(USERS.admin, `SELECT (${createSql(USERS.admin, tier, 'proof-admin')})->>'status';`, 'saved');
  succeeds(USERS.admin, `WITH updated AS (UPDATE public.customers SET crops = ARRAY['corn'] WHERE id = '${farm}' RETURNING id)
    SELECT count(*) FROM updated;`, '1');
  succeeds(USERS.rep, `SELECT (${createSql(USERS.rep, tier, 'proof-rep')})->>'status';`, 'saved');
  refuses(deniedRep, `INSERT INTO public.customers (farm_name, assigned_sales_rep, assigned_tier)
    VALUES ('Denied direct create', '${deniedRep}', ${tier});`, /row-level security/);
  refuses(deniedRep, `UPDATE public.customer_addresses SET label = 'Denied' WHERE id = '${address}';`,
    /permission denied for table customer_addresses/);

  for (const [change, denial] of [
    [`assigned_sales_rep = '${office}'`, /REP_CANNOT_REASSIGN/],
    [`assigned_tier = ${tier === 1 ? 2 : 1}`, /TIER_ADMIN_ONLY/],
    ['credit_limit_cents = 100', /CREDIT_LIMIT_ADMIN_ONLY/],
    ['default_commission_split = \'{"splits":[]}\'', /COMMISSION_SPLIT_ADMIN_ONLY/],
    // Standing discounts are switched off (BILLING_M4_OFF) until commission turns on; either refusal stops Office.
    ['standing_discount_pct = 1', /STANDING_DISCOUNT_ADMIN_ONLY|BILLING_M4_OFF/],
    ['prepay_balance_cents = 100', /PREPAY_BALANCE_SERVER_ONLY/],
    ['is_active = false', /CUSTOMER_STATUS_ROLE_REQUIRED/],
  ]) {
    refuses(office, `UPDATE public.customers SET ${change} WHERE id = '${farm}';`, denial);
  }

  // Create a receipt as the caller and then remove access before making the exact same request.
  const receiptRequest = `SELECT (${createSql(office, tier, 'proof-replay')})->>'status';`;
  psql(`BEGIN;\n${claims(office)}\nSET LOCAL ROLE authenticated;\n${receiptRequest}\nCOMMIT;`);
  psql(`SET session_replication_role = replica; UPDATE public.profiles SET denied_pages = ARRAY['customers'] WHERE id = '${office}';`, { user: 'supabase_admin' });
  refuses(office, receiptRequest, /PAGE_ACCESS_DENIED: customers/);

  for (const page of ['reports', 'sales-reports', 'inventory']) {
    refuses(office, `SELECT public._require_page_access('${page}');`, new RegExp(`PAGE_ACCESS_DENIED: ${page}`));
    succeeds(deniedRep, `SELECT public._require_page_access('${page}');`);
    succeeds(USERS.admin, `SELECT public._require_page_access('${page}');`);
  }
  for (const signature of ['_can_write_customers()', '_require_page_access(text)', 'save_customer(uuid,jsonb,jsonb,uuid,text)']) {
    assert.equal(scalar(`SELECT prosecdef AND proconfig = ARRAY['search_path=public, pg_temp']
      AND has_function_privilege('authenticated', oid, 'EXECUTE') AND NOT has_function_privilege('anon', oid, 'EXECUTE')
      FROM pg_proc WHERE oid = 'public.${signature}'::regprocedure;`), 't', signature);
  }
  console.log('CUSTOMER_WRITES_REAL_SCHEMA_PROOF_PASS');
} finally {
  if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer();
}
