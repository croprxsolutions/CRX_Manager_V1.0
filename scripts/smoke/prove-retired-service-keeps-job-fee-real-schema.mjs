#!/usr/bin/env node
/**
 * #2908, contract P1/P2/P3/P6. Uses the disposable, network-disabled undo-paths database.
 * Run: node scripts/smoke/prove-retired-service-keeps-job-fee-real-schema.mjs
 * Success token: RETIRED_SERVICE_KEEPS_JOB_FEE_PROOF_PASS
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ROOT, USERS, applyAsOneMessage, asUser, attempt, buildContainer, id, psql, refuse, removeContainer, scalar, seedUsers,
} from './undo-paths/harness.mjs';

const MIGRATION = '20270507050000_retired_service_keeps_job_fee.sql';
const REVERSE = 'retired-service-keeps-job-fee-reverse.sql';
const SERVICE = id('2908e');
const PRODUCT = id('2908d');
const OFFICE = id('2908f1');
const INACTIVE_REP = id('2908f2');
const OVERRIDE_CUSTOMER = id('2908a1');
const DEFAULT_CUSTOMER = id('2908a2');
const ZERO_CUSTOMER = id('2908a3');
const SINGLE_FIELD = id('2908b1');
const SPLIT_FIELD = id('2908b2');
const ZERO_SPLIT_FIELD = id('2908b3');
const SEASON = 2026;
const SERVICE_NAME = '[PROVER] Per-acre service';
const FEE_SIGNATURE = 'public.compute_application_service_fee(uuid,uuid,numeric,integer)';

const jobs = {
  singleActive: id('2908c01'), singleRetired: id('2908c02'),
  splitActive: id('2908c03'), splitRetired: id('2908c04'),
  zeroActive: id('2908c05'), zeroRetired: id('2908c06'),
  beforeForward: id('2908c07'), afterReverse: id('2908c08'), afterReapply: id('2908c09'),
  rep: id('2908c0a'), driver: id('2908c0b'), office: id('2908c0c'),
  inactiveRep: id('2908c0d'), signedOut: id('2908c0e'),
};
const MADE_AFTER_SWITCH_OFF = id('2908c0f');

const insertJobs = (rows) => `
    CREATE TEMP TABLE fee_job_fixtures ON COMMIT DROP AS
      SELECT * FROM (VALUES ${rows}) AS f(id, job_number, customer_id, field_id);
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, season, total_acres,
        total_cost_cents, total_price_cents, application_service_id, created_by, commission_split)
      SELECT id, job_number, customer_id, 'completed', DATE '2026-09-01', ${SEASON}, 10.50,
        1200, 2000, '${SERVICE}', '${USERS.rep}',
        '{"splits":[{"recipient_user_id":"${USERS.rep}","percentage":100}]}'::jsonb
      FROM fee_job_fixtures;
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat)
      SELECT id, field_id, 10.50 FROM fee_job_fixtures;
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit,
        price_per_unit_cents, cost_per_unit_cents, customer_supplied)
      SELECT id, '${PRODUCT}', 2, 'Gal', 1, 'Gal', 1000, 600, false FROM fee_job_fixtures;`;

function apply(directory, file) {
  const sql = readFileSync(path.join(ROOT, directory, file), 'utf8').replaceAll('\r\n', '\n');
  psql(`BEGIN;\n${sql}\nCOMMIT;`);
}

function seedFixtures() {
  seedUsers();
  const jobRows = Object.entries(jobs).map(([name, job]) => {
    const customer = name.startsWith('zero') ? ZERO_CUSTOMER : OVERRIDE_CUSTOMER;
    const field = name.startsWith('zero') ? ZERO_SPLIT_FIELD : name.startsWith('split') ? SPLIT_FIELD : SINGLE_FIELD;
    return `('${job}'::uuid, 'FEE-2908-${name}', '${customer}'::uuid, '${field}'::uuid)`;
  }).join(',\n');

  // Seed completed jobs, profiles and governed catalog prices before any RPC probe. The
  // isolated seed session owns the trigger bypass. Transfer and retirement use normal triggers.
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO auth.users (id, email) VALUES
      ('${OFFICE}', 'fee-office@example.invalid'), ('${INACTIVE_REP}', 'fee-inactive@example.invalid');
    INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES
      ('${OFFICE}', 'fee-office@example.invalid', '[PROVER] Office', 'office', true),
      ('${INACTIVE_REP}', 'fee-inactive@example.invalid', '[PROVER] Inactive Rep', 'sales_rep', false);
    INSERT INTO public.customers (id, farm_name, assigned_tier, assigned_sales_rep, is_active) VALUES
      ('${OVERRIDE_CUSTOMER}', '[PROVER] Override', 1, '${USERS.rep}', true),
      ('${DEFAULT_CUSTOMER}', '[PROVER] Default', 1, '${USERS.rep}', true),
      ('${ZERO_CUSTOMER}', '[PROVER] Zero', 1, '${USERS.rep}', true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup) VALUES
      ('${PRODUCT}', '[PROVER] Fee Chemical', 'FEE-2908', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 6, 10, 10, 10, true, false);
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents,
        is_active, sort_order, created_by) VALUES ('${SERVICE}', '${SERVICE_NAME}', 1001, 301, true, 0, '${USERS.admin}');
    INSERT INTO public.customer_application_rates (customer_id, application_service_id, season, rate_per_acre_cents) VALUES
      ('${OVERRIDE_CUSTOMER}', '${SERVICE}', ${SEASON}, 801), ('${ZERO_CUSTOMER}', '${SERVICE}', ${SEASON}, 0);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES
      ('${SINGLE_FIELD}', '${OVERRIDE_CUSTOMER}', '[PROVER] Single field', 100, true),
      ('${SPLIT_FIELD}', '${OVERRIDE_CUSTOMER}', '[PROVER] Shared field', 100, true),
      ('${ZERO_SPLIT_FIELD}', '${ZERO_CUSTOMER}', '[PROVER] Shared field with free service', 100, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES
      ('${SINGLE_FIELD}', '${OVERRIDE_CUSTOMER}', 100, true),
      ('${SPLIT_FIELD}', '${OVERRIDE_CUSTOMER}', 50, true), ('${SPLIT_FIELD}', '${DEFAULT_CUSTOMER}', 50, false),
      ('${ZERO_SPLIT_FIELD}', '${ZERO_CUSTOMER}', 50, true), ('${ZERO_SPLIT_FIELD}', '${DEFAULT_CUSTOMER}', 50, false);
    ${insertJobs(jobRows)}
    COMMIT;`, { user: 'supabase_admin' });
}

function serviceState() {
  return JSON.parse(scalar(`SELECT jsonb_build_object(
    'active', s.is_active, 'rate', s.default_rate_per_acre_cents, 'cost', s.cost_per_acre_cents,
    'overrides', (SELECT jsonb_object_agg(c.customer_id, c.rate_per_acre_cents)
      FROM public.customer_application_rates c WHERE c.application_service_id = s.id AND c.season = ${SEASON}),
    'jobServices', (SELECT jsonb_object_agg(j.id, j.application_service_id) FROM public.jobs j
      WHERE j.id IN ('${Object.values(jobs).join("','")}'))
  ) FROM public.application_services s WHERE s.id = '${SERVICE}';`));
}

const transferCall = (job, actor) => `public.transfer_job_to_invoice('${job}', ${actor}, 'fee-2908-${job}')`;

function transfer(job, actor = USERS.admin) {
  assert.equal(attempt(actor, `
    ${asUser(`r := ${transferCall(job, 'auth.uid()')};`)}
    v := (r->>'success') || '|' || (r->>'job_id');
  `, { commit: true }), `ok|true|${job}`, `transfer ${job} as ${actor}`);
}

// Preserve every invoice, line, share, commission and creation audit field in issued snapshots.
// For matched jobs, normalize the independently generated row identities and write timestamps.
function invoiceSnapshot(job, { matched = false } = {}) {
  const header = matched
    ? `to_jsonb(i) - ARRAY['id','invoice_number','job_id','invoice_group_id','created_at','updated_at']`
    : 'to_jsonb(i)';
  const line = matched ? `to_jsonb(x) - ARRAY['id','invoice_id','created_at','updated_at']` : 'to_jsonb(x)';
  const share = matched ? `to_jsonb(s) - ARRAY['id','invoice_id','created_at']` : 'to_jsonb(s)';
  const commission = matched ? `to_jsonb(c) - ARRAY['id','invoice_id','job_id','created_at']` : 'to_jsonb(c)';
  const audit = matched ? `(to_jsonb(a) - ARRAY['id','entity_id','created_at']) || jsonb_build_object(
    'new_values', a.new_values - ARRAY['job_id','invoice_number','invoice_group_id'],
    'description', replace(replace(a.description, i.invoice_number, '<invoice>'), j.job_number, '<job>'))` : 'to_jsonb(a)';
  return JSON.parse(scalar(`SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'header', ${header}, 'anchor', j.invoice_id = i.id, 'grouped', i.invoice_group_id IS NOT NULL,
    'lines', COALESCE((SELECT jsonb_agg(${line} ORDER BY x.sort_order, x.id)
      FROM public.invoice_items x WHERE x.invoice_id = i.id), '[]'::jsonb),
    'shares', COALESCE((SELECT jsonb_agg(${share} ORDER BY s.sort_order, s.id)
      FROM public.invoice_shares s WHERE s.invoice_id = i.id), '[]'::jsonb),
    'commissions', COALESCE((SELECT jsonb_agg(${commission} ORDER BY c.recipient_user_id, c.id)
      FROM public.commissions c WHERE c.invoice_id = i.id), '[]'::jsonb),
    'audits', COALESCE((SELECT jsonb_agg(${audit} ORDER BY a.id)
      FROM public.financial_audit_log a WHERE a.entity_type = 'invoice' AND a.entity_id = i.id
        AND a.operation_type = 'invoice_created'), '[]'::jsonb)
    ) ORDER BY i.customer_id), '[]'::jsonb)
    FROM public.invoices i JOIN public.jobs j ON j.id = i.job_id WHERE i.job_id = '${job}';`));
}

function checkInvoice(snapshot, customer, fee, { split = false } = {}) {
  const invoice = snapshot.find(({ header }) => header.customer_id === customer);
  assert.ok(invoice, `missing invoice for ${customer}`);
  const { header, lines, shares, commissions, audits } = invoice;
  const productCents = split ? 1000 : 2000;
  const productCostCents = split ? 600 : 1200;
  const acres = split ? 5.25 : 10.50;
  const total = productCents + (fee?.extended ?? 0);
  assert.equal(invoice.grouped, split);
  assert.equal(header.status, 'unposted');
  assert.equal(header.application_service_id, SERVICE);
  assert.equal(header.total_acres, acres);
  assert.equal(header.total_amount_cents, total);
  assert.equal(header.total_cost_cents, productCostCents + (fee?.cost ?? 0));
  assert.equal(lines.length, fee ? 2 : 1);
  assert.deepEqual(lines.filter((line) => line.is_application_fee).map((line) => ({
    name: line.description, acres: line.acres, quantity: line.quantity, rate: line.rate_per_acre,
    unitPrice: line.unit_price_cents, extended: line.extended_cents, cost: line.cost_cents,
  })), fee ? [{ name: SERVICE_NAME, acres, quantity: acres, unitPrice: fee.rate, ...fee }] : []);
  assert.deepEqual(shares.map((share) => [share.customer_id, share.acres, share.split_percentage, share.amount_cents]),
    [[customer, acres, 100, total]]);
  assert.deepEqual(commissions.map((row) => [row.recipient_user_id, row.order_profit, row.commission_amount]),
    [[USERS.rep, (productCents - productCostCents) / 100, (productCents - productCostCents) / 100]]);
  assert.deepEqual(audits.map((row) => [row.new_values.total_cents, row.total_impact_cents]), [[total, total]]);
}

function denyTransfer(job, actor, message) {
  const counts = `(SELECT jsonb_build_array(
    (SELECT count(*) FROM public.invoices), (SELECT count(*) FROM public.invoice_items),
    (SELECT count(*) FROM public.financial_audit_log), (SELECT count(*) FROM public.activity_feed))::text)`;
  const call = `PERFORM ${transferCall(job, actor ? 'auth.uid()' : 'NULL')};`;
  const run = actor ? refuse(call) : `
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    BEGIN
      SET LOCAL ROLE anon;
      ${call}
      RESET ROLE;
      t := 'NOT REFUSED';
    EXCEPTION WHEN OTHERS THEN t := SQLERRM;
    END;`;
  assert.equal(attempt(actor ?? USERS.admin, `
    f0 := ${counts};
    ${run}
    v := t || '|' || (f0 = ${counts})::text || '|' ||
      (SELECT (j.status = 'completed' AND j.invoice_id IS NULL)::text FROM public.jobs j WHERE j.id = '${job}');
  `), `ok|${message}|true|true`, `denied transfer ${job}`);
}

const singleFee = { rate: 801, extended: 8411, cost: 3161 };
const splitOverrideFee = { rate: 801, extended: 4205, cost: 1580 };
const splitDefaultFee = { rate: 1001, extended: 5255, cost: 1580 };
const matchedSnapshot = (job) => invoiceSnapshot(job, { matched: true });
const helperAcl = () => scalar(`SELECT proacl::text FROM pg_proc WHERE oid = '${FEE_SIGNATURE}'::regprocedure;`);

function assertIssuedInvoices(issued, phase) {
  for (const [job, saved] of issued) {
    assert.deepEqual(invoiceSnapshot(job), saved, `P6 issued invoice ${job} after ${phase}`);
  }
}

try {
  buildContainer({ stopBefore: MIGRATION });
  seedFixtures();
  const originalAcl = helperAcl();
  assert.ok(originalAcl, 'the helper has an explicit ACL before migration');
  const beforeRetirement = serviceState();
  assert.deepEqual(beforeRetirement, {
    active: true, rate: 1001, cost: 301, overrides: { [OVERRIDE_CUSTOMER]: 801, [ZERO_CUSTOMER]: 0 },
    jobServices: Object.fromEntries(Object.values(jobs).map((job) => [job, SERVICE])),
  });

  transfer(jobs.singleActive);
  transfer(jobs.splitActive);
  transfer(jobs.zeroActive);
  const activeSingle = matchedSnapshot(jobs.singleActive);
  const activeSplit = matchedSnapshot(jobs.splitActive);
  const activeZero = matchedSnapshot(jobs.zeroActive);
  assert.deepEqual([activeSingle.length, activeSplit.length, activeZero.length], [1, 2, 2]);
  checkInvoice(activeSingle, OVERRIDE_CUSTOMER, singleFee);
  checkInvoice(activeSplit, OVERRIDE_CUSTOMER, splitOverrideFee, { split: true });
  checkInvoice(activeSplit, DEFAULT_CUSTOMER, splitDefaultFee, { split: true });
  checkInvoice(activeZero, ZERO_CUSTOMER, null, { split: true });
  checkInvoice(activeZero, DEFAULT_CUSTOMER, splitDefaultFee, { split: true });

  assert.equal(attempt(USERS.admin, `
    ${asUser(`r := public.admin_save_application_service(p_service_id => '${SERVICE}', p_name => '${SERVICE_NAME}',
      p_default_rate_per_acre_cents => 1001, p_vehicle_id => NULL, p_is_active => false, p_sort_order => 0,
      p_cost_per_acre_cents => NULL, p_idempotency_key => 'fee-2908-retire');`)}
    v := (r->>'success') || '|' || (r->>'service_id');
  `, { commit: true }), `ok|true|${SERVICE}`, 'retire through the admin RPC');
  assert.deepEqual(serviceState(), { ...beforeRetirement, active: false }, 'retirement changes only active status');

  transfer(jobs.beforeForward);
  const beforeForward = matchedSnapshot(jobs.beforeForward);
  assert.equal(beforeForward.length, 1);
  checkInvoice(beforeForward, OVERRIDE_CUSTOMER, null);
  const issued = new Map([jobs.singleActive, jobs.splitActive, jobs.zeroActive, jobs.beforeForward]
    .map((job) => [job, invoiceSnapshot(job)]));

  applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', MIGRATION)); // as the live apply sends it
  assert.equal(helperAcl(), originalAcl);
  assertIssuedInvoices(issued, 'first apply');
  transfer(jobs.singleRetired);
  transfer(jobs.splitRetired);
  transfer(jobs.zeroRetired);
  assert.deepEqual(matchedSnapshot(jobs.singleRetired), activeSingle, 'P1 single-owner active vs retired');
  assert.deepEqual(matchedSnapshot(jobs.splitRetired), activeSplit, 'P2 split with a positive season override');
  assert.deepEqual(matchedSnapshot(jobs.zeroRetired), activeZero, 'P2 split with a zero season override');

  // P7 (Mason, 2027-01-01): a job made while its service was already switched off is charged too.
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    ${insertJobs(`('${MADE_AFTER_SWITCH_OFF}'::uuid, 'FEE-2908-madeAfterSwitchOff', '${OVERRIDE_CUSTOMER}'::uuid, '${SINGLE_FIELD}'::uuid)`)}
    COMMIT;`, { user: 'supabase_admin' });
  transfer(MADE_AFTER_SWITCH_OFF);
  assert.deepEqual(matchedSnapshot(MADE_AFTER_SWITCH_OFF), activeSingle, 'P7 made after the switch-off');

  transfer(jobs.rep, USERS.rep);
  const repInvoice = matchedSnapshot(jobs.rep);
  assert.equal(repInvoice.length, 1);
  assert.equal(repInvoice[0].header.created_by, USERS.rep);
  checkInvoice(repInvoice, OVERRIDE_CUSTOMER, singleFee);
  denyTransfer(jobs.driver, USERS.driver, 'INSUFFICIENT_ROLE');
  denyTransfer(jobs.office, OFFICE, 'INSUFFICIENT_ROLE');
  denyTransfer(jobs.inactiveRep, INACTIVE_REP, 'INSUFFICIENT_ROLE');
  denyTransfer(jobs.signedOut, null, 'permission denied for function transfer_job_to_invoice');
  assert.equal(scalar(`SELECT has_function_privilege('authenticated', '${FEE_SIGNATURE}', 'EXECUTE');`), 'f');

  for (const job of [jobs.singleRetired, jobs.splitRetired, jobs.zeroRetired, jobs.rep, MADE_AFTER_SWITCH_OFF]) {
    issued.set(job, invoiceSnapshot(job));
  }
  apply('scripts/smoke', REVERSE);
  const ledgerRow = `FROM supabase_migrations.schema_migrations WHERE name = '${path.basename(MIGRATION, '.sql')}'`;
  assert.equal(scalar(`SELECT count(*) ${ledgerRow};`), '1', 'the undo script leaves the migration history alone');
  psql(`DELETE ${ledgerRow};`); // this throwaway database only, so the same file can be applied again below
  assert.equal(helperAcl(), originalAcl);
  transfer(jobs.afterReverse);
  assert.deepEqual(matchedSnapshot(jobs.afterReverse), beforeForward, 'P6 reverse restores the fail-first invoice');
  issued.set(jobs.afterReverse, invoiceSnapshot(jobs.afterReverse));
  assertIssuedInvoices(issued, 'reverse');

  applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', MIGRATION)); // refused if the ledger row were still there
  assert.equal(helperAcl(), originalAcl);
  transfer(jobs.afterReapply);
  assert.deepEqual(matchedSnapshot(jobs.afterReapply), activeSingle, 'P6 reapply restores the fee');
  assertIssuedInvoices(issued, 'reapply');
  console.log('RETIRED_SERVICE_KEEPS_JOB_FEE_PROOF_PASS');
} finally {
  removeContainer();
}
