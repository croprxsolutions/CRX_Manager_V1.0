#!/usr/bin/env node
/**
 * Contract docs/plans/2027-01-02-blend-ticket-fee-and-rate-unit-CONTRACT.md, D1 to D9.
 * Uses the disposable, network-disabled undo-paths database.
 * Run: node scripts/smoke/prove-blend-ticket-retired-service-fee-real-schema.mjs
 * Success token: BLEND_TICKET_RETIRED_SERVICE_FEE_PROOF_PASS
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ROOT, USERS, applyAsOneMessage, asUser, attempt, buildContainer, id, psql, refuse, removeContainer, scalar, seedUsers,
} from './undo-paths/harness.mjs';

const MIGRATION = '20270510140000_blend_ticket_retired_service_keeps_fee.sql';
const REVERSE = 'blend-ticket-retired-service-keeps-fee-reverse.sql';
const SIGNATURE = 'public.create_invoice_from_blend_ticket(uuid,uuid,text,text,jsonb)';
const SERVICE = id('4784e1');
const SERVICE_NAME = '[PROVER] Spraying';
const PRODUCT = id('4784d1');
const OWN_RATE = id('4784a1'); // farm with a season rate of its own
const DEFAULT = id('4784a2'); // farm on the service's default rate
const ZERO = id('4784a3'); // farm with a season rate of zero
const LOW = id('4784a4'); // farm with a season rate under the service's cost
const FIELDS = { single: id('4784b1'), shared: id('4784b2'), zero: id('4784b3'), low: id('4784b4') };
const OWNER = { single: OWN_RATE, shared: OWN_RATE, zero: ZERO, low: LOW };

// name -> [field, has the service]. Each ticket covers 10.5 acres of 2 pt/ac.
const TICKETS = {
  singleActive: ['single', true], sharedActive: ['shared', true], zeroActive: ['zero', true],
  noServiceBefore: ['single', false], beforeForward: ['single', true],
  singleRetired: ['single', true], sharedRetired: ['shared', true], zeroRetired: ['zero', true],
  noServiceAfter: ['single', false], rep: ['single', true], driver: ['single', true], signedOut: ['single', true],
  low: ['low', true], afterReverse: ['single', true], afterReapply: ['single', true],
};
const T = Object.fromEntries(Object.keys(TICKETS).map((name, i) => [name, id(`4784c${String(i).padStart(2, '0')}`)]));
const CREATED = { pt: id('4784f1'), 'fl oz': id('4784f2') };

function apply(directory, file) {
  const sql = readFileSync(path.join(ROOT, directory, file), 'utf8').replaceAll('\r\n', '\n');
  psql(`BEGIN;\n${sql}\nCOMMIT;`);
}

function seedFixtures() {
  seedUsers();
  const tickets = Object.entries(TICKETS).map(([name, [field, service]]) => `
    INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, customer_id, status, review_status, payment_status,
        order_link_status, season, ticket_date, total_acres, source, application_service_id)
      VALUES ('${T[name]}', 'BT-4784-${name}', '${USERS.rep}', '${OWNER[field]}', 'completed', 'approved', 'unbilled',
        'unlinked', 2026, DATE '2026-09-01', 10.5, 'manual', ${service ? `'${SERVICE}'` : 'NULL'});
    INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, customer_id, actual_acres)
      VALUES ('${T[name]}', '${FIELDS[field]}', '${OWNER[field]}', 10.5);
    INSERT INTO public.blend_ticket_products (blend_ticket_id, product_id, product_name, quantity, unit, rate_per_acre,
        rate_per_acre_unit, sequence_order) VALUES ('${T[name]}', '${PRODUCT}', '[PROVER] Chem', 21, 'pt', 2, 'pt', 1);`).join('');
  // The isolated seed session owns the trigger bypass; the switch-off and every invoice run through the app's own calls.
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier, assigned_sales_rep, is_active) VALUES
      ('${OWN_RATE}', '[PROVER] Own rate', 1, '${USERS.rep}', true), ('${DEFAULT}', '[PROVER] Default rate', 1, '${USERS.rep}', true),
      ('${ZERO}', '[PROVER] Zero rate', 1, '${USERS.rep}', true), ('${LOW}', '[PROVER] Rate under cost', 1, '${USERS.rep}', true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup) VALUES
      ('${PRODUCT}', '[PROVER] Chem', 'P-4784', 'liquid', 'Gal', 'Gal', 'fl oz', 'Gal', 20, 40, 40, 40, true, false);
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, sort_order,
        created_by) VALUES ('${SERVICE}', '${SERVICE_NAME}', 1001, 301, true, 0, '${USERS.admin}');
    INSERT INTO public.customer_application_rates (customer_id, application_service_id, season, rate_per_acre_cents) VALUES
      ('${OWN_RATE}', '${SERVICE}', 2026, 801), ('${ZERO}', '${SERVICE}', 2026, 0), ('${LOW}', '${SERVICE}', 2026, 100);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES
      ${Object.entries(FIELDS).map(([name, field]) => `('${field}', '${OWNER[name]}', '[PROVER] ${name}', 100, true)`).join(', ')};
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES
      ('${FIELDS.single}', '${OWN_RATE}', 100, true), ('${FIELDS.low}', '${LOW}', 100, true),
      ('${FIELDS.shared}', '${OWN_RATE}', 50, true), ('${FIELDS.shared}', '${DEFAULT}', 50, false),
      ('${FIELDS.zero}', '${ZERO}', 50, true), ('${FIELDS.zero}', '${DEFAULT}', 50, false);
    ${tickets}
    COMMIT;`, { user: 'supabase_admin' });
}

const call = (ticket, actor = 'auth.uid()') => `public.create_invoice_from_blend_ticket('${ticket}', ${actor}, 'bt-4784-${ticket}')`;

function bill(ticket, actor = USERS.admin) {
  const result = attempt(actor, `${asUser(`r := ${call(ticket)};`)} v := r::text;`, { commit: true });
  assert.match(result, /^ok\|\{/, `invoice ${ticket}: ${result}`);
  return result;
}

// Everything the call writes for a ticket; `matched` drops only generated ids, numbers and write times.
function snapshot(ticket, { matched = false } = {}) {
  const row = (alias, keys) => (matched ? `to_jsonb(${alias}) - ARRAY[${keys.map((k) => `'${k}'`).join(',')}]` : `to_jsonb(${alias})`);
  return JSON.parse(scalar(`SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'header', ${row('i', ['id', 'invoice_number', 'blend_ticket_id', 'invoice_group_id', 'created_at', 'updated_at'])},
    'grouped', i.invoice_group_id IS NOT NULL,
    'lines', COALESCE((SELECT jsonb_agg(${row('x', ['id', 'invoice_id', 'created_at', 'updated_at'])} ORDER BY x.sort_order, x.id)
      FROM public.invoice_items x WHERE x.invoice_id = i.id), '[]'::jsonb),
    'shares', COALESCE((SELECT jsonb_agg(${row('s', ['id', 'invoice_id', 'created_at'])} ORDER BY s.sort_order, s.id)
      FROM public.invoice_shares s WHERE s.invoice_id = i.id), '[]'::jsonb),
    'audits', COALESCE((SELECT jsonb_agg(jsonb_build_array(a.total_impact_cents, a.new_values->>'total_cents') ORDER BY a.id)
      FROM public.financial_audit_log a WHERE a.entity_type = 'invoice' AND a.entity_id = i.id
        AND a.operation_type = 'invoice_created'), '[]'::jsonb)
    ) ORDER BY i.customer_id), '[]'::jsonb) FROM public.invoices i WHERE i.blend_ticket_id = '${ticket}';`));
}
const matched = (ticket) => snapshot(ticket, { matched: true });

/** Absolute numbers, so two equally wrong invoices cannot agree. 2 pt/ac over the acres, at $40.00 a gallon. */
function check(invoices, customer, acres, fee) {
  const { header, lines, shares, audits } = invoices.find((entry) => entry.header.customer_id === customer);
  const chem = acres * 1000;
  const total = chem + (fee?.extended_cents ?? 0);
  assert.equal(header.total_amount_cents, total);
  assert.equal(header.total_cost_cents, acres * 500 + (fee?.cost_cents ?? 0));
  assert.deepEqual(lines.filter((line) => !line.is_application_fee).map((line) => [line.quantity, line.unit_price_cents, line.extended_cents]),
    [[acres / 4, 4000, chem]]);
  assert.deepEqual(lines.filter((line) => line.is_application_fee).map(({ description, acres: a, quantity, unit_price_cents, extended_cents, cost_cents }) =>
    ({ description, acres: a, quantity, unit_price_cents, extended_cents, cost_cents })),
  fee ? [{ description: SERVICE_NAME, acres, quantity: acres, ...fee }] : []);
  assert.deepEqual(shares.map((share) => [share.customer_id, share.acres, share.amount_cents]), [[customer, acres, total]]);
  assert.deepEqual(audits, [[total, String(total)]]);
}
const SINGLE_FEE = { unit_price_cents: 801, extended_cents: 8411, cost_cents: 3161 }; // 10.5 ac
const HALF_OWN = { unit_price_cents: 801, extended_cents: 4205, cost_cents: 1580 }; // 5.25 ac
const HALF_DEFAULT = { unit_price_cents: 1001, extended_cents: 5255, cost_cents: 1580 };

const counts = `(SELECT jsonb_build_array((SELECT count(*) FROM public.invoices), (SELECT count(*) FROM public.invoice_items),
  (SELECT count(*) FROM public.financial_audit_log), (SELECT count(*) FROM public.activity_feed),
  (SELECT count(*) FROM public.idempotency_keys))::text)`;
/** The refusal a caller gets, with proof that nothing was written. The below-cost check runs at commit, so it is run here. */
function refusal(ticket, actor) {
  const run = actor ? refuse(`PERFORM ${call(ticket)}; SET CONSTRAINTS ALL IMMEDIATE;`) : `
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
    BEGIN SET LOCAL ROLE anon; PERFORM ${call(ticket, 'NULL')}; RESET ROLE; t := 'NOT REFUSED';
    EXCEPTION WHEN OTHERS THEN t := SQLERRM; END;`;
  const result = attempt(actor ?? USERS.admin, `f0 := ${counts}; ${run} v := (f0 = ${counts})::text || '|' || t;`);
  assert.match(result, /^ok\|true\|/, `refused ${ticket}: ${result}`);
  return result.slice('ok|true|'.length).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32}/g, '<id>');
}

const definition = () => scalar(`SELECT md5(prosrc) || '|' || prosecdef || '|' || proconfig::text || '|' || proacl::text || '|' ||
  pg_get_function_identity_arguments(oid) || '|' || proowner::regrole FROM pg_proc WHERE oid = '${SIGNATURE}'::regprocedure;`);
const shape = (text) => text.slice(text.indexOf('|'));

function setService(active, key) {
  assert.equal(attempt(USERS.admin, `${asUser(`r := public.admin_save_application_service(p_service_id => '${SERVICE}',
      p_name => '${SERVICE_NAME}', p_default_rate_per_acre_cents => 1001, p_vehicle_id => NULL, p_is_active => ${active},
      p_sort_order => 0, p_cost_per_acre_cents => NULL, p_idempotency_key => 'bt-4784-${key}');`)}
    v := r->>'success';`, { commit: true }), 'ok|true', key);
}
const serviceState = () => JSON.parse(scalar(`SELECT jsonb_build_array(s.default_rate_per_acre_cents, s.cost_per_acre_cents,
  (SELECT jsonb_object_agg(c.customer_id, c.rate_per_acre_cents) FROM public.customer_application_rates c WHERE c.application_service_id = s.id),
  (SELECT count(*) FROM public.blend_tickets b WHERE b.application_service_id = s.id))
  FROM public.application_services s WHERE s.id = '${SERVICE}';`));

try {
  buildContainer({ stopBefore: MIGRATION });
  seedFixtures();
  const original = definition();
  const issued = new Map();
  const keep = (...names) => names.forEach((name) => issued.set(T[name], snapshot(T[name])));
  const unchanged = (phase) => issued.forEach((saved, ticket) => assert.deepEqual(snapshot(ticket), saved, `D6 ${ticket} after ${phase}`));

  // The service is on: these are the invoices a switched-off service has to match.
  for (const name of ['singleActive', 'sharedActive', 'zeroActive', 'noServiceBefore']) bill(T[name]);
  const active = Object.fromEntries(['single', 'shared', 'zero'].map((name) => [name, matched(T[`${name}Active`])]));
  assert.deepEqual([active.single.length, active.shared.length, active.zero.length], [1, 2, 2]);
  check(active.single, OWN_RATE, 10.5, SINGLE_FEE);
  check(active.shared, OWN_RATE, 5.25, HALF_OWN);
  check(active.shared, DEFAULT, 5.25, HALF_DEFAULT);
  check(active.zero, ZERO, 5.25, null);
  check(active.zero, DEFAULT, 5.25, HALF_DEFAULT);
  check(matched(T.noServiceBefore), OWN_RATE, 10.5, null);
  const lowActive = { admin: refusal(T.low, USERS.admin), rep: refusal(T.low, USERS.rep) };

  assert.match(lowActive.admin, /^BELOW_COST_REASON_REQUIRED/);
  assert.match(lowActive.rep, /^BELOW_COST_ADMIN_REQUIRED/);

  const before = serviceState();
  setService(false, 'retire');
  assert.deepEqual(serviceState(), before, 'the switch-off changes no rate, cost or ticket');

  // Fails first: on the old body the fee is dropped.
  bill(T.beforeForward);
  const dropped = matched(T.beforeForward);
  check(dropped, OWN_RATE, 10.5, null);
  keep('singleActive', 'sharedActive', 'zeroActive', 'noServiceBefore', 'beforeForward');
  console.log('old body, service switched off: fee missing (reproduced)');

  applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', MIGRATION));
  const changed = definition();
  assert.notEqual(changed, original);
  assert.equal(shape(changed), shape(original), 'D6 arguments, owner, settings and grants');
  unchanged('apply');

  for (const name of ['singleRetired', 'sharedRetired', 'zeroRetired', 'noServiceAfter']) bill(T[name]);
  assert.deepEqual(matched(T.singleRetired), active.single, 'D1');
  assert.deepEqual(matched(T.sharedRetired), active.shared, 'D2 shared field');
  assert.deepEqual(matched(T.zeroRetired), active.zero, 'D2 zero season rate');
  assert.deepEqual(matched(T.noServiceAfter), matched(T.noServiceBefore), 'D3');

  bill(T.rep, USERS.rep);
  check(matched(T.rep), OWN_RATE, 10.5, SINGLE_FEE); // D4
  assert.match(refusal(T.driver, USERS.driver), /^Not authorized: admin or sales role required/);
  assert.match(refusal(T.signedOut, null), /permission denied for function/);
  // D8: a fee under its cost asks for the same approval as it does while the service is on.
  assert.deepEqual({ admin: refusal(T.low, USERS.admin), rep: refusal(T.low, USERS.rep) }, lowActive, 'D8');

  // D7: the same key after the switch-off returns the same invoice, including one made before the update.
  for (const name of ['beforeForward', 'singleActive', 'singleRetired']) {
    const invoice = scalar(`SELECT id FROM public.invoices WHERE blend_ticket_id = '${T[name]}';`);
    assert.equal(JSON.parse(bill(T[name]).slice(3)).invoice_ids[0], invoice);
    assert.equal(scalar(`SELECT count(*) FROM public.invoices WHERE blend_ticket_id = '${T[name]}';`), '1');
  }
  keep('singleRetired', 'sharedRetired', 'zeroRetired', 'noServiceAfter', 'rep');

  // D5: the invoice with the switched-off service's fee posts, as the app posts it.
  const posted = attempt(USERS.admin, `
    SELECT id INTO u FROM public.invoices WHERE blend_ticket_id = '${T.singleRetired}';
    ${asUser(`SELECT to_jsonb(public.post_invoice(p.id, public.invoice_postable_version(p), 'bt-4784-post')) INTO r
      FROM public.invoices_postable p WHERE p.id = u;`)}
    SET CONSTRAINTS ALL IMMEDIATE;
    SELECT status || '|' || total_amount_cents INTO v FROM public.invoices WHERE id = u;`);
  assert.equal(posted, 'ok|posted|18911', 'D5');

  // D9: the unit picked on the form is the unit billed (issue 4784's example, 10 acres of 2 a acre).
  const billed = Object.entries(CREATED).map(([unit, ticket]) => attempt(USERS.admin, `
    ${asUser(`r := public.create_blend_ticket('${ticket}', jsonb_build_object('customer_id', '${OWN_RATE}', 'ticket_date', '2026-09-01',
      'total_acres', 10), jsonb_build_array(jsonb_build_object('product_id', '${PRODUCT}', 'product_name', '[PROVER] Chem', 'quantity', 20,
      'unit', 'pt', 'rate_per_acre', 2, 'rate_per_acre_unit', '${unit}', 'sequence_order', 1)), '[]'::jsonb, false, auth.uid(), 'bt-4784-new-${ticket}');`)}
    UPDATE public.blend_tickets SET review_status = 'approved' WHERE id = '${ticket}';
    INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, customer_id, actual_acres)
      VALUES ('${ticket}', '${FIELDS.single}', '${OWN_RATE}', 10);
    ${asUser(`r := ${call(ticket)};`)}
    SELECT x.quantity || ' ' || x.extended_cents INTO v FROM public.invoice_items x JOIN public.invoices i ON i.id = x.invoice_id
      WHERE i.blend_ticket_id = '${ticket}';
    SET CONSTRAINTS ALL IMMEDIATE;`));
  assert.deepEqual(billed.map((line) => line.replace(/^ok\|/, '').split(' ').map(Number)), [[2.5, 10000], [0.1563, 625]], 'D9');

  apply('scripts/smoke', REVERSE);
  assert.equal(definition(), original, 'the undo restores the old function exactly');
  const ledgerRow = `FROM supabase_migrations.schema_migrations WHERE name = '${path.basename(MIGRATION, '.sql')}'`;
  assert.equal(scalar(`SELECT count(*) ${ledgerRow};`), '1', 'the undo script leaves the migration history alone');
  psql(`DELETE ${ledgerRow};`); // this throwaway database only, so the same file can be applied again below
  bill(T.afterReverse);
  assert.deepEqual(matched(T.afterReverse), dropped, 'D6 undo');
  keep('afterReverse');
  unchanged('undo');

  applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', MIGRATION));
  assert.equal(definition(), changed);
  bill(T.afterReapply);
  assert.deepEqual(matched(T.afterReapply), active.single, 'D6 apply again');
  unchanged('second apply');
  console.log('BLEND_TICKET_RETIRED_SERVICE_FEE_PROOF_PASS');
} finally {
  removeContainer();
}
