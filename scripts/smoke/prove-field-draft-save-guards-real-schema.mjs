#!/usr/bin/env node
/**
 * Runs the field draft, chemical rate, and application service regressions on the
 * disposable production-schema replay. Probes use the browser role and roll back.
 * Baseline and reverse runs must reproduce the two overwrites and the dropped lines.
 *
 * Run: node scripts/smoke/prove-field-draft-save-guards-real-schema.mjs
 * Success token: FIELD_DRAFT_SAVE_GUARDS_PROOF_PASS
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, USERS, asUser, attempt, buildContainer, id, psql, refuse, removeContainer, seedUsers } from './undo-paths/harness.mjs';

const DRAFT_MIGRATION = '20270415180000_field_app_draft_save_guards.sql';
const SERVICE_MIGRATION = '20270415180100_application_service_save_version.sql';
const ADMIN = USERS.admin;
const A = id('2906a');
const B = id('2906b');
const FIELD_A = id('2906fa');
const FIELD_B = id('2906fb');
const PRODUCT = id('2907');
const SERVICE = id('2914');

function apply(directory, name) {
  const sql = readFileSync(path.join(ROOT, directory, name), 'utf8').replaceAll('\r\n', '\n');
  psql(`BEGIN;\n${sql}\nCOMMIT;`);
}

const fieldFixture = `
  INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES
    ('${A}', '[PROVER] Draft Farm A', 1, true),
    ('${B}', '[PROVER] Draft Farm B', 1, true);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES
    ('${FIELD_A}', '${A}', '[PROVER] Draft Field A', 100, true),
    ('${FIELD_B}', '${B}', '[PROVER] Draft Field B', 100, true);
  INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES
    ('${FIELD_A}', '${A}', 100, true),
    ('${FIELD_B}', '${B}', 100, true);
  -- Fixture only: catalog cost and tier prices set directly (the governed pricing path is not under test here).
  SET session_replication_role = replica;
  INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
    current_cost, tier1_price, tier2_price, tier3_price, is_active)
  VALUES ('${PRODUCT}', '[PROVER] Draft Chemical', 'DRAFT-2907', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 5, 30, 30, 30, true);
  SET session_replication_role = origin;
`;

function chemicalLines(rate, extra = '') {
  return `jsonb_build_array(jsonb_build_object(
    'description', 'Draft Chemical', 'rate_per_acre', ${rate}, 'rate_unit', 'oz', 'unit_size', 'Gal',
    'cost_cents', 500, 'sort_order', 0, 'manual_override', false, 'product_id', '${PRODUCT}')${extra})`;
}

function draftSave({ key, invoice = 'NULL', version, grouped = false, rate = 128, extra = '' }) {
  const fields = grouped ? `'${FIELD_A}'::uuid, '${FIELD_B}'::uuid` : `'${FIELD_A}'::uuid`;
  const expected = version ? `, 'expected_location_ids', ${version}` : '';
  return `public.save_field_app_invoice(${invoice},
    jsonb_build_object('invoice_date', (now() AT TIME ZONE 'America/Chicago')::date, 'salesman_id', auth.uid()${expected}),
    (SELECT jsonb_agg(jsonb_build_object('field_id', f, 'map_number', o, 'total_acres', 100, 'planted_acres', 100,
      'applied_acres', 10, 'sort_order', o) ORDER BY o) FROM unnest(ARRAY[${fields}]) WITH ORDINALITY u(f, o)),
    ${chemicalLines(rate, extra)}, auth.uid(), NULL, '${key}')`;
}

const firstInvoice = "(r -> 'invoice_ids' ->> 0)::uuid";
const locationIds = `(SELECT jsonb_agg(l.id ORDER BY l.id) FROM public.field_app_locations l
   WHERE l.invoice_id = u OR l.invoice_group_id = (r ->> 'invoice_group_id')::uuid)`;
const savedRates = `(SELECT string_agg(i.rate_per_acre::int::text, ',' ORDER BY i.id)
  FROM public.invoice_items i JOIN public.invoices h ON h.id = i.invoice_id
  WHERE i.product_id = '${PRODUCT}' AND (h.id = u OR h.invoice_group_id = (r ->> 'invoice_group_id')::uuid))`;

function staleDraft(grouped) {
  const newerInvoice = grouped ? "(r -> 'invoice_ids' ->> 1)::uuid" : 'u';
  const newer = draftSave({ key: 'draft-2906-newer', invoice: newerInvoice, grouped, version: 'r3', rate: 256 });
  const stale = draftSave({ key: 'draft-2906-stale', invoice: 'u', grouped, version: 'r3' });
  return attempt(ADMIN, `
    ${fieldFixture}
    ${asUser(`r := ${draftSave({ key: 'draft-2906-create', grouped })};`)}
    u := ${firstInvoice};
    r3 := ${locationIds};
    ${asUser(`r2 := ${newer};`)}
    ${refuse(`PERFORM ${stale};`)}
    v := split_part(t, ':', 1) || '|' || ${savedRates} || '|' ||
      EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key = 'draft-2906-stale')::text;
  `);
}

function badChemicalRate(rate) {
  const extra = `, jsonb_build_object('description', 'Missing-rate chemical', 'rate_per_acre', ${rate},
    'unit_price_cents', 250, 'cost_cents', 0, 'rate_unit', 'oz', 'unit_size', 'oz', 'sort_order', 1)`;
  const edit = draftSave({ key: 'draft-2907-invalid', invoice: 'u', rate: 256, extra });
  return attempt(ADMIN, `
    ${fieldFixture}
    ${asUser(`r := ${draftSave({ key: 'draft-2907-create' })};`)}
    u := ${firstInvoice};
    ${refuse(`PERFORM ${edit};`)}
    v := t || '|' || ${savedRates} || '|' ||
      (SELECT count(*) FROM public.invoice_items WHERE invoice_id = u AND is_application_fee IS NOT TRUE) || '|' ||
      EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key = 'draft-2907-invalid')::text;
  `);
}

function draftReceipts() {
  const create = draftSave({ key: 'draft-2906-receipt-create' });
  const update = draftSave({ key: 'draft-2906-receipt-update', invoice: 'u', version: "r -> 'saved_location_ids'", rate: 256 });
  const secondUpdate = draftSave({ key: 'draft-2906-receipt-second', invoice: 'u', version: "r2 -> 'saved_location_ids'", rate: 384 });
  const legacyUpdate = draftSave({ key: 'draft-2906-receipt-legacy', invoice: 'u', rate: 512 });
  return attempt(ADMIN, `
    ${fieldFixture}
    ${asUser(`r := ${create}; r2 := ${create};`)}
    u := ${firstInvoice};
    IF r2 IS DISTINCT FROM r OR (r -> 'saved_location_ids') IS DISTINCT FROM ${locationIds} THEN
      RAISE EXCEPTION 'The create receipt did not preserve its version';
    END IF;
    ${asUser(`r2 := ${update}; r3 := ${update};`)}
    IF r3 IS DISTINCT FROM r2 OR (r2 -> 'saved_location_ids') IS DISTINCT FROM ${locationIds}
       OR (r2 -> 'saved_location_ids') = (r -> 'saved_location_ids') THEN
      RAISE EXCEPTION 'The update did not advance and preserve its version';
    END IF;
    ${asUser(`r3 := ${secondUpdate};`)}
    IF (r3 -> 'saved_location_ids') IS DISTINCT FROM ${locationIds}
       OR (r3 -> 'saved_location_ids') = (r2 -> 'saved_location_ids') THEN
      RAISE EXCEPTION 'The second update did not advance the returned version';
    END IF;
    f0 := ${savedRates};
    ${asUser(`r3 := ${legacyUpdate};`)}
    IF (r3 -> 'saved_location_ids') IS DISTINCT FROM ${locationIds} THEN
      RAISE EXCEPTION 'The unversioned update did not return the saved version';
    END IF;
    ${asUser(`r3 := ${create};`)}
    v := (r3 = r || '{"draft_superseded": true}'::jsonb)::text || '|' || f0 || '|' || ${savedRates};
  `);
}

const serviceFixture = `
  INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active,
    sort_order, updated_at)
  VALUES ('${SERVICE}', '[PROVER] Service', 1000, 300, true, 0, '2020-01-01T00:00:00+00');
`;
function serviceSave({ name, rate, key, version, service = `'${SERVICE}'` }) {
  return `public.admin_save_application_service(${service}, '${name}', ${rate}, NULL, true, 0, NULL, '${key}'${version ? ', ' + version : ''})`;
}

function staleService(versioned) {
  const version = versioned ? 'f0::timestamptz' : undefined;
  const changeRate = serviceSave({ name: 'Service', rate: 1200, key: 'service-2914-newer', version });
  const rename = serviceSave({ name: 'Renamed service', rate: 1000, key: 'service-2914-stale', version });
  const freshRename = serviceSave({ name: 'Renamed service', rate: 1200, key: 'service-2914-fresh', version: "(r ->> 'updated_at')::timestamptz" });
  const secondFreshEdit = serviceSave({ name: 'Renamed service', rate: 1300, key: 'service-2914-second', version: "(r2 ->> 'updated_at')::timestamptz" });
  return attempt(ADMIN, `
    ${serviceFixture}
    f0 := (SELECT updated_at::text FROM public.application_services WHERE id = '${SERVICE}');
    ${asUser(`r := ${changeRate}; r2 := ${changeRate};`)}
    IF r2 IS DISTINCT FROM r THEN RAISE EXCEPTION 'The exact service retry did not return the saved receipt'; END IF;
    ${refuse(`PERFORM ${rename};`)}
    v := split_part(t, ':', 1) || '|' || (SELECT name || '/' || default_rate_per_acre_cents || '/' || cost_per_acre_cents
      FROM public.application_services WHERE id = '${SERVICE}') || '|' ||
      EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key = 'service-2914-stale')::text;
    ${versioned ? `
      ${asUser(`r2 := ${freshRename};`)}
      v := v || '|' || (SELECT name || '/' || default_rate_per_acre_cents || '/' || cost_per_acre_cents
        FROM public.application_services WHERE id = '${SERVICE}');
      IF (r2 ->> 'updated_at')::timestamptz IS DISTINCT FROM
        (SELECT updated_at FROM public.application_services WHERE id = '${SERVICE}') THEN
        RAISE EXCEPTION 'The service edit did not return the saved timestamp';
      END IF;
      ${asUser(`r3 := ${secondFreshEdit};`)}
      v := v || '|' || (SELECT name || '/' || default_rate_per_acre_cents || '/' || cost_per_acre_cents
        FROM public.application_services WHERE id = '${SERVICE}');` : ''}
  `);
}

function serviceCreateReplay() {
  const create = serviceSave({ name: 'Initial service', rate: 500, key: 'service-2914-create', service: 'NULL' });
  const retry = serviceSave({ name: 'Corrected service', rate: 800, key: 'service-2914-create', service: 'NULL' });
  return attempt(ADMIN, `
    ${asUser(`r := ${create}; r2 := ${retry};`)}
    v := (r = r2 AND r ? 'updated_at')::text || '|' ||
      (SELECT count(*) FROM public.application_services WHERE name IN ('Initial service', 'Corrected service'));
  `);
}

function before() {
  assert.equal(staleDraft(false), 'ok|NOT REFUSED|128|true', 'an older tab overwrites the single draft');
  assert.equal(staleDraft(true), 'ok|NOT REFUSED|128,128|true', 'an older tab overwrites another draft group member');
  for (const rate of ['NULL', '0']) {
    assert.equal(badChemicalRate(rate), 'ok|NOT REFUSED|256|1|true', 'the missing-rate chemical disappears');
  }
  assert.equal(staleService(false), 'ok|NOT REFUSED|Renamed service/1000/300|true', 'the stale service name edit restores the old rate');
}

try {
  buildContainer({ stopBefore: DRAFT_MIGRATION });
  seedUsers();
  before();
  apply('supabase/migrations', DRAFT_MIGRATION);
  apply('supabase/migrations', SERVICE_MIGRATION);

  assert.equal(staleDraft(false), 'ok|FIELD_APP_DRAFT_CHANGED|256|false');
  assert.equal(staleDraft(true), 'ok|FIELD_APP_DRAFT_CHANGED|256,256|false');
  for (const rate of ['NULL', '0', '-1', "'NaN'", "'not a rate'", "''", String.raw`E' \t\n'`]) {
    assert.equal(badChemicalRate(rate),
      'ok|FIELD_APP_CHEMICAL_RATE_REQUIRED: Enter a rate greater than 0 for "Missing-rate chemical", or remove it.|128|1|false');
  }
  assert.equal(draftReceipts(), 'ok|true|384|512');
  assert.equal(staleService(true), 'ok|APPLICATION_SERVICE_CHANGED|Service/1200/300|false|Renamed service/1200/300|Renamed service/1300/300');
  assert.equal(staleService(false), 'ok|NOT REFUSED|Renamed service/1000/300|true', 'unversioned service edits still save during rollout');
  assert.equal(serviceCreateReplay(), 'ok|true|1');
  assert.match(attempt(USERS.rep, `${refuse(`PERFORM ${serviceSave({ name: 'Rep service', rate: 500, key: 'service-2914-rep', service: 'NULL' })};`)} v := t;`),
    /^ok\|INSUFFICIENT_ROLE:/);

  apply('scripts/smoke', 'application-service-save-version-reverse.sql');
  apply('scripts/smoke', 'field-app-draft-save-guards-reverse.sql');
  before();
  console.log('FIELD_DRAFT_SAVE_GUARDS_PROOF_PASS');
} finally {
  removeContainer();
}
