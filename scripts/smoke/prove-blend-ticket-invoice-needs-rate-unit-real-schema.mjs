#!/usr/bin/env node
/**
 * Contract docs/plans/2027-01-02-blend-ticket-invoice-needs-rate-unit-CONTRACT.md, D1 to D9.
 * Uses the disposable, network-disabled undo-paths database.
 * Run: node scripts/smoke/prove-blend-ticket-invoice-needs-rate-unit-real-schema.mjs
 * Success token: BLEND_TICKET_INVOICE_NEEDS_RATE_UNIT_PROOF_PASS
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  ROOT, USERS, applyAsOneMessage, asUser, attempt, buildContainer, id, psql, refuse, removeContainer, scalar, seedUsers,
} from './undo-paths/harness.mjs';

const MIGRATION = readdirSync(path.join(ROOT, 'supabase', 'migrations'))
  .find((file) => file.endsWith('_blend_ticket_invoice_needs_rate_unit.sql'));
const REVERSE = 'blend-ticket-invoice-needs-rate-unit-reverse.sql';
const SIGNATURE = 'public.create_invoice_from_blend_ticket(uuid,uuid,text,text,jsonb)';
const SERVICE = id('4350e1');
const [CHEM, CHEM_B] = [id('4350d1'), id('4350d2')];
const [HOME, NORTH] = [id('4350a1'), id('4350a2')];
const FIELDS = { single: id('4350b1'), shared: id('4350b2') };

// name -> [field, has the service, lines as [product, name, rate, rate unit]]. Every ticket covers 10 acres, usual unit fl oz.
const chem = (unit, rate = 2) => [CHEM, '[PROVER] Chem', rate, unit];
const other = (unit) => [CHEM_B, '[PROVER] Other', 1, unit];
const TICKETS = {
  oldBlank: ['single', false, [chem(null)]], // billed on the old body: the guess, reproduced
  ptBefore: ['single', true, [chem('pt'), other('qt')]], ptAfter: ['single', true, [chem('pt'), other('qt')]],
  sharedBefore: ['shared', true, [chem('pt')]], sharedAfter: ['shared', true, [chem('pt')]],
  noLinesBefore: ['single', true, []], noLinesAfter: ['single', true, []],
  noRateBefore: ['single', false, [chem(null, null)]], noRateAfter: ['single', false, [chem(null, null)]],
  blank: ['single', false, [chem(null)]], empty: ['single', false, [chem('')]], spaces: ['single', false, [chem('  ')]],
  tab: ['single', false, [chem('\t')]], unseen: ['single', false, [chem('\u200b')]], onlyPerAcre: ['single', false, [chem('/ac')]], sharedBlank: ['shared', true, [chem(null)]],
  mixed: ['single', false, [[CHEM, '[PROVER] Good', 1, 'pt'], chem(null), other(null)]], noName: ['single', false, [[CHEM, ' ', 2, null]]],
  filed: ['single', false, [chem(null)]], rep: ['single', false, [chem(null)]], driver: ['single', false, [chem(null)]],
  afterUndo: ['single', false, [chem(null)]], afterReapply: ['single', false, [chem(null)]], late: ['single', false, [chem(null)]],
};
const T = Object.fromEntries(Object.keys(TICKETS).map((name, i) => [name, id(`4350c${String(i).padStart(2, '0')}`)]));
const text = (value) => (value === null ? 'NULL' : `E'${value.replaceAll('\t', '\\t').replaceAll('\u200b', '\\u200B')}'`);

function seedFixtures() {
  seedUsers();
  const tickets = Object.entries(TICKETS).map(([name, [field, service, lines]]) => `
    INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, customer_id, status, review_status, payment_status,
        order_link_status, season, ticket_date, total_acres, source, application_service_id)
      VALUES ('${T[name]}', 'BT-4350-${name}', '${USERS.rep}', '${HOME}', 'completed', 'approved', 'unbilled',
        'unlinked', 2026, DATE '2026-09-01', 10, 'manual', ${service ? `'${SERVICE}'` : 'NULL'});
    INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, customer_id, actual_acres)
      VALUES ('${T[name]}', '${FIELDS[field]}', '${HOME}', 10);
    ${lines.map(([product, label, rate, unit], n) => `INSERT INTO public.blend_ticket_products (blend_ticket_id, product_id, product_name,
        quantity, unit, rate_per_acre, rate_per_acre_unit, sequence_order)
      VALUES ('${T[name]}', '${product}', '${label}', 7, 'Gal', ${rate ?? 'NULL'}, ${text(unit)}, ${n + 1});`).join('\n')}`).join('');
  // Older rows are seeded with triggers off: today's line guard refuses a tab as a unit. Everything after runs through the app's calls.
  psql(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier, assigned_sales_rep, is_active) VALUES
      ('${HOME}', '[PROVER] Home', 1, '${USERS.rep}', true), ('${NORTH}', '[PROVER] North', 1, '${USERS.rep}', true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup) VALUES
      ('${CHEM}', '[PROVER] Chem', 'P-4350', 'liquid', 'Gal', 'Gal', 'fl oz', 'Gal', 20, 40, 40, 40, true, false),
      ('${CHEM_B}', '[PROVER] Other', 'P-4351', 'liquid', 'Gal', 'Gal', 'fl oz', 'Gal', 10, 30, 30, 30, true, false);
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${CHEM}', 'Main Warehouse', 100, 0, 0), ('${CHEM_B}', 'Main Warehouse', 100, 0, 0);
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, sort_order,
        created_by) VALUES ('${SERVICE}', '[PROVER] Spraying', 900, 300, true, 0, '${USERS.admin}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES
      ('${FIELDS.single}', '${HOME}', '[PROVER] single', 100, true), ('${FIELDS.shared}', '${HOME}', '[PROVER] shared', 100, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES
      ('${FIELDS.single}', '${HOME}', 100, true), ('${FIELDS.shared}', '${HOME}', 50, true), ('${FIELDS.shared}', '${NORTH}', 50, false);
    ${tickets}
    COMMIT;`, { user: 'supabase_admin' });
}

const call = (name) => `public.create_invoice_from_blend_ticket('${T[name]}', auth.uid(), 'bt-4350-${name}')`;
function bill(name, actor = USERS.admin) {
  const result = attempt(actor, `${asUser(`r := ${call(name)};`)} v := r::text;`, { commit: true });
  assert.match(result, /^ok\|\{/, `invoice ${name}: ${result}`);
  return JSON.parse(result.slice(3)).invoice_ids;
}
const WRITES = `(SELECT jsonb_build_array((SELECT count(*) FROM public.invoices), (SELECT count(*) FROM public.invoice_items),
  (SELECT count(*) FROM public.invoice_shares), (SELECT count(*) FROM public.financial_audit_log), (SELECT count(*) FROM public.activity_feed),
  (SELECT count(*) FROM public.idempotency_keys), (SELECT string_agg(payment_status, ',' ORDER BY id) FROM public.blend_tickets),
  (SELECT md5(string_agg(p::text, ',' ORDER BY p.id)) FROM public.blend_ticket_products p))::text)`;
// A sequence does not roll back, so this shows whether an invoice number was ever drawn.
const numbersDrawn = () => scalar('SELECT last_value || is_called::text FROM public.invoice_number_seq;');
/** The refusal a caller gets, with proof that nothing was written, no number was drawn and no ticket line changed. */
function refusal(name, actor = USERS.admin) {
  const drawn = numbersDrawn();
  const result = attempt(actor, `f0 := ${WRITES}; ${refuse(`PERFORM ${call(name)}; SET CONSTRAINTS ALL IMMEDIATE;`)} v := (f0 = ${WRITES})::text || '|' || t;`);
  assert.match(result, /^ok\|true\|/, `refused ${name}: ${result}`);
  assert.equal(numbersDrawn(), drawn, `refused ${name}: no invoice number drawn`);
  return result.slice('ok|true|'.length);
}
const missing = (names) =>
  `BLEND_TICKET_RATE_UNIT_MISSING: Open the ticket, pick the rate unit (per acre) and save it, then create the invoice. Missing for: ${names}`;

/** Every invoice of a ticket without generated ids, numbers and write times. */
const invoices = (name) => JSON.parse(scalar(`SELECT COALESCE(jsonb_agg(jsonb_build_object(
  'header', to_jsonb(i) - ARRAY['id','invoice_number','blend_ticket_id','invoice_group_id','created_at','updated_at'],
  'lines', COALESCE((SELECT jsonb_agg(to_jsonb(x) - ARRAY['id','invoice_id','created_at','updated_at'] ORDER BY x.sort_order, x.id)
    FROM public.invoice_items x WHERE x.invoice_id = i.id), '[]'::jsonb),
  'shares', COALESCE((SELECT jsonb_agg(to_jsonb(s) - ARRAY['id','invoice_id','created_at'] ORDER BY s.sort_order, s.id)
    FROM public.invoice_shares s WHERE s.invoice_id = i.id), '[]'::jsonb)) ORDER BY i.customer_id), '[]'::jsonb)
  FROM public.invoices i WHERE i.blend_ticket_id = '${T[name]}';`));
const chemLines = (name) => invoices(name).flatMap(({ lines }) =>
  lines.filter((line) => !line.is_application_fee).map((line) => [line.quantity, line.extended_cents]));

/** The ticket page's own save, with the unit picked on every line. */
function saveUnit(name, unit, key, actor = USERS.admin) {
  return attempt(actor, `
    SELECT to_jsonb(b) INTO r FROM public.blend_tickets b WHERE b.id = '${T[name]}';
    SELECT jsonb_agg(jsonb_build_object('id', p.id, 'product_id', p.product_id, 'product_name', p.product_name, 'quantity', p.quantity,
      'unit', p.unit, 'lot_number', p.lot_number, 'rate_per_acre', p.rate_per_acre, 'rate_per_acre_unit', '${unit}',
      'sequence_order', p.sequence_order) ORDER BY p.sequence_order)::text INTO f0 FROM public.blend_ticket_products p WHERE p.blend_ticket_id = '${T[name]}';
    BEGIN ${asUser(`PERFORM public.save_blend_ticket('${T[name]}', jsonb_build_object('_expected_updated_at', r->'updated_at',
      'customer_id', r->'customer_id', 'ticket_date', r->'ticket_date', 'total_acres', r->'total_acres'), f0::jsonb, auth.uid(), 'bt-4350-save-${key}');`)}
      t := 'saved'; EXCEPTION WHEN OTHERS THEN t := SQLERRM; END; v := t;`, { commit: true });
}

const definition = () => scalar(`SELECT md5(prosrc) || '|' || prosecdef || '|' || proconfig::text || '|' || proacl::text || '|' ||
  pg_get_function_identity_arguments(oid) || '|' || proowner::regrole FROM pg_proc WHERE oid = '${SIGNATURE}'::regprocedure;`);
const shape = (value) => value.slice(value.indexOf('|'));
const applyMigration = () => applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', MIGRATION));

try {
  buildContainer({ stopBefore: MIGRATION });
  seedFixtures();
  const original = definition();

  // The old body: a blank unit bills the product's usual unit, 2 fl oz an acre instead of the 2 pt that were sprayed.
  const oldInvoice = bill('oldBlank');
  assert.deepEqual(chemLines('oldBlank'), [[0.1563, 625]], 'D1 reproduced');
  console.log('old body, no rate unit: bills $6.25 (reproduced)');
  for (const name of ['ptBefore', 'sharedBefore']) bill(name);
  assert.deepEqual(chemLines('ptBefore'), [[2.5, 10000], [2.5, 7500]]);
  bill('noLinesBefore');
  const noRate = refusal('noRateBefore');
  assert.match(noRate, /^BLEND_TICKET_ZERO_RATE/);

  applyMigration();
  const changed = definition();
  assert.notEqual(changed, original);
  assert.equal(shape(changed), shape(original), 'D9 arguments, owner, settings and grants');

  for (const name of ['blank', 'empty', 'spaces', 'tab', 'unseen', 'onlyPerAcre', 'sharedBlank']) assert.equal(refusal(name), missing('[PROVER] Chem'), `D1 ${name}`);
  assert.equal(refusal('mixed'), missing('[PROVER] Chem, [PROVER] Other'), 'D4');
  assert.equal(refusal('noName'), missing('(unnamed product)'), 'D4 a line with a blank name');

  assert.equal(saveUnit('blank', 'pt', 'blank'), 'ok|saved', 'D2 save');
  bill('blank');
  assert.deepEqual(chemLines('blank'), [[2.5, 10000]], 'D2');

  bill('ptAfter');
  bill('sharedAfter');
  assert.deepEqual(invoices('ptAfter'), invoices('ptBefore'), 'D3 one farm, two lines and a fee');
  assert.deepEqual(invoices('sharedAfter'), invoices('sharedBefore'), 'D3 two farms and a fee');
  assert.equal(invoices('sharedAfter').length, 2);

  bill('noLinesAfter');
  assert.deepEqual(invoices('noLinesAfter'), invoices('noLinesBefore'), 'D5 no product lines, only the fee');
  assert.equal(refusal('noRateAfter'), noRate, 'D5 no rate');

  // D6: filed first. The lines are locked until an admin undoes the filing, as the page says.
  const stock = () => scalar(`SELECT quantity_available FROM public.inventory WHERE product_id = '${CHEM}' AND location = 'Main Warehouse';`);
  const file = (key, name = 'filed') => assert.match(attempt(USERS.admin, `${asUser(`r := to_jsonb(public.create_application_record_from_blend_ticket('${T[name]}', auth.uid(), '${key}'));`)} v := r::text;`, { commit: true }), /^ok\|/, `D6 ${key}`);
  const undoFiling = (key, name = 'filed') => assert.match(attempt(USERS.admin, `SELECT a.id INTO u FROM public.application_records a WHERE a.source_type = 'blend_ticket' AND a.source_id = '${T[name]}';
    ${asUser(`r := to_jsonb(public.reverse_application_record(u, '${key}'));`)} v := r::text;`, { commit: true }), /^ok\|/, `D6 ${key}`);
  const stockBefore = stock();
  file('bt-4350-file');
  const stockFiled = stock();
  assert.notEqual(stockFiled, stockBefore, 'D6 filing takes stock');
  assert.equal(refusal('filed'), missing('[PROVER] Chem'), 'D6 refused');
  assert.match(saveUnit('filed', 'pt', 'locked'), /BLEND_TICKET_DOWNSTREAM_CONTENT_LOCKED/, 'D6 locked');
  undoFiling('bt-4350-undo');
  assert.equal(stock(), stockBefore, 'D6 undo puts the stock back');
  assert.equal(saveUnit('filed', 'pt', 'filed'), 'ok|saved', 'D6 save after undo');
  file('bt-4350-file-again');
  assert.equal(stock(), stockFiled, 'D6 one filing counted');
  assert.equal(scalar(`SELECT count(*) FROM public.application_records WHERE source_type = 'blend_ticket' AND source_id = '${T.filed}';`), '1', 'D6 one record');
  bill('filed');
  assert.deepEqual(chemLines('filed'), [[2.5, 10000]], 'D6');

  // D10: billed after Undo Filing and before filing again, as the app has always allowed. Filing still works, and stock counts it once.
  const beforeLate = stock();
  file('bt-4350-late-first', 'late');
  const filedLate = stock();
  assert.notEqual(filedLate, beforeLate, 'D10 filing takes stock');
  undoFiling('bt-4350-late-undo', 'late');
  assert.equal(saveUnit('late', 'pt', 'late'), 'ok|saved', 'D10 save');
  bill('late');
  assert.equal(stock(), beforeLate, 'D10 billing takes no stock');
  file('bt-4350-late-again', 'late');
  assert.equal(stock(), filedLate, 'D10 one filing counted');
  assert.equal(scalar(`SELECT count(*) FROM public.application_records WHERE source_type = 'blend_ticket' AND source_id = '${T.late}';`), '1', 'D10 one record');
  assert.deepEqual(chemLines('late'), [[2.5, 10000]], 'D10');

  assert.deepEqual(bill('oldBlank'), oldInvoice, 'D7 retry of an invoice made before the update');
  assert.equal(scalar(`SELECT count(*) FROM public.invoices WHERE blend_ticket_id = '${T.oldBlank}';`), '1', 'D7');
  assert.deepEqual(chemLines('oldBlank'), [[0.1563, 625]], 'D7 amounts kept');

  assert.equal(refusal('rep', USERS.rep), missing('[PROVER] Chem'), 'D8 rep');
  assert.equal(saveUnit('rep', 'pt', 'rep', USERS.rep), 'ok|saved', 'D8 rep saves');
  bill('rep', USERS.rep);
  assert.deepEqual(chemLines('rep'), [[2.5, 10000]], 'D8 rep bills');
  assert.match(refusal('driver', USERS.driver), /^Not authorized: admin or sales role required/, 'D8 driver');

  const reverse = readFileSync(path.join(ROOT, 'scripts', 'smoke', REVERSE), 'utf8').replaceAll('\r\n', '\n');
  psql(`BEGIN;\n${reverse}\nCOMMIT;`);
  assert.equal(definition(), original, 'D9 the undo restores the old function exactly');
  bill('afterUndo');
  assert.deepEqual(chemLines('afterUndo'), [[0.1563, 625]], 'D9 undo');
  // This throwaway database only, so the same file can be applied again.
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${path.basename(MIGRATION, '.sql')}';`);
  applyMigration();
  assert.equal(definition(), changed, 'D9 apply again');
  assert.equal(refusal('afterReapply'), missing('[PROVER] Chem'), 'D9 refused again');
  console.log('BLEND_TICKET_INVOICE_NEEDS_RATE_UNIT_PROOF_PASS');
} finally {
  removeContainer();
}
