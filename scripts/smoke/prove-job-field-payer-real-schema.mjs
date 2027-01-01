#!/usr/bin/env node
/**
 * Real-schema proof for "a job field with no split is paid by its owner"
 * (contract docs/plans/2026-12-29-job-field-payer-CONTRACT.md). Screens-only change: this shows what the payer the job
 * page saves does to the bills. The payloads are the ones src/pages/JobDetail.fieldPayer.test.tsx sees the page send.
 *
 * Fixture (invented): Smith (price tier 1, 5.00 an acre to apply) has a job on Jones's (tier 2, 6.13) 40-acre field and
 * a 33-acre field split 50/50. One chemical at 1 Gal/acre, tier 1 $15.00, tier 2 $12.34, cost $5.00.
 * Every bill is made by the app's own save_job, complete_job, transfer_job_to_invoice (Create Invoice) and
 * save_field_app_split_invoice (Split Billing), signed in as an admin.
 *   OLD payload: Smith 100% is stored and both paths bill Smith for Jones's field, or for the whole 50/50 field.
 *   NEW payload: both bill Jones, or both owners by half; every line, fee and total to the cent.
 *   Also: the page's one read gives an admin and a sales rep each field's owner, payers and percentages, by name (as SQL,
 *   not through PostgREST; the browser walk job-field-payer.spec.ts does that); a save from a second tab
 *   is refused; a payer linked to a crop program keeps the link after a date-only save, and cannot be taken off.
 *   A saved payer who is inactive: both office roles read the name, and a date-only save keeps the split.
 * Not here: the tank-stock case; its billing has its own proofs (prove-field-billing-*).
 *
 * Run: node scripts/smoke/prove-job-field-payer-real-schema.mjs   (needs Docker)
 * Prints JOB_FIELD_PAYER_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildContainer, removeContainer, docker, psql, scalar, seedUsers, id, USERS, NAME, ROOT } from './undo-paths/harness.mjs';

const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const SMITH = id('c1'), JONES = id('c2'), OLD = id('c3'), NORTH = id('f1'), HALF = id('f2'), PROD = id('b1'), SVC = id('5e1');
const QUOTE = id('91'), PLAN = id('92');

const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, allowFailure: true });
const out = (r) => `${r.stdout}${r.stderr}`;
const as = (uid, sql) => `SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', false);
  SELECT set_config('request.jwt.claim.sub', '${uid}', false); SET ROLE authenticated; BEGIN; ${sql} COMMIT;`;
const ok = (sql, uid = USERS.admin) => { const r = run(as(uid, sql)); assert.equal(r.status, 0, out(r)); return r.stdout.trim().split(/\r?\n/).at(-1); };
const refused = (sql, re) => { const r = run(as(USERS.admin, sql)); assert.notEqual(r.status, 0, 'expected a refusal'); assert.match(out(r), re); };
const seed = (sql) => psql(`SET session_replication_role = replica; ${sql}`);
let n = 0;
const key = () => `job-payer-${(n += 1)}`;
const show = (label, value) => { console.log(`[job-payer] ${label}: ${value}`); return value; };

const ACRES = { [NORTH]: 40, [HALF]: 33 };
const all = (field, customer) => [{ field_id: field, customer_id: customer, split_pct: 100, is_primary: true }];
const half = [{ field_id: HALF, customer_id: SMITH, split_pct: 50, is_primary: false }, { field_id: HALF, customer_id: JONES, split_pct: 50, is_primary: true }];

/** save_job as the page sends it. `shares` is what the page filled in. */
function saveSql(job, field, shares, { date = '2027-04-01', version = null } = {}) {
  const acres = ACRES[field];
  const payload = { customer_id: SMITH, status: 'scheduled', job_date: date, total_acres: acres, application_service_id: SVC, field_shares: shares };
  const chem = { product_id: PROD, quantity: acres, unit: 'Gal', rate_per_acre: 1, rate_unit: 'Gal', price_per_unit_cents: 1500,
    cost_per_unit_cents: 500, sort_order: 0, customer_supplied: false };
  return `SELECT public.save_job(${job ? `'${job}'` : 'NULL'}, '${JSON.stringify(payload)}'::jsonb${version ? ` || jsonb_build_object('expected_version', '${version}'::jsonb)` : ''},
    '${JSON.stringify([{ field_id: field, acres_to_treat: acres, sort_order: 0 }])}'::jsonb, '${JSON.stringify([chem])}'::jsonb, '${USERS.admin}', '${key()}') ->> 'job_id';`;
}
const version = (job) => ok(`SELECT public.job_edit_version('${job}');`);
const stored = (job) => scalar(`SELECT coalesce(string_agg(right(c.farm_name, 5) || ' ' || s.split_pct::float8, ', ' ORDER BY c.farm_name DESC), 'none')
  FROM public.job_field_shares s JOIN public.customers c ON c.id = s.customer_id WHERE s.job_id = '${job}';`);
/** A job saved with no split (as made from a quote), then opened and saved with only the date changed. */
function savedJob(field, shares) {
  const job = ok(saveSql(null, field, []));
  assert.equal(stored(job), 'none');
  ok(saveSql(job, field, shares, { date: '2027-04-09', version: version(job) }));
  return job;
}
function complete(job, field) {
  psql(`UPDATE public.jobs SET status = 'in_progress' WHERE id = '${job}';`);
  ok(`SELECT public.complete_job('${job}', '${JSON.stringify({ field_acres: [{ field_id: field, acres_applied: ACRES[field] }] })}'::jsonb, '${USERS.admin}', '${key()}');`);
}
/** payer | gallons | cents per gallon | chemical cents | fee cents | invoice total cents */
const bills = (job, extra) => scalar(`SELECT coalesce(string_agg(format('%s|%s|%s|%s|%s|%s', right(c.farm_name, 5),
    (SELECT sum(x.quantity)::float8 FROM public.invoice_items x WHERE x.invoice_id = i.id AND x.product_id IS NOT NULL),
    (SELECT max(x.unit_price_cents) FROM public.invoice_items x WHERE x.invoice_id = i.id AND x.product_id IS NOT NULL),
    (SELECT sum(x.extended_cents) FROM public.invoice_items x WHERE x.invoice_id = i.id AND x.product_id IS NOT NULL),
    (SELECT sum(x.extended_cents) FROM public.invoice_items x WHERE x.invoice_id = i.id AND x.product_id IS NULL),
    i.total_amount_cents), ' ; ' ORDER BY c.farm_name DESC), 'none')
  FROM public.invoices i JOIN public.customers c ON c.id = i.customer_id WHERE i.deleted_at IS NULL AND ${extra ?? `i.job_id = '${job}'`};`);
function createInvoice(field, shares) {
  const job = savedJob(field, shares);
  complete(job, field);
  ok(`SELECT public.transfer_job_to_invoice('${job}', '${USERS.admin}', '${key()}');`);
  return bills(job);
}
function splitBilling(field, shares) {
  const job = savedJob(field, shares);
  complete(job, field);
  const acres = ACRES[field];
  const lines = [{ line_kind: 'service', application_service_id: SVC, description: 'Spraying', source_acres: acres },
    { line_kind: 'chemical', product_id: PROD, description: 'Chemical', source_quantity: acres, rate_unit: 'Gal' }];
  const set = ok(`SELECT public.save_field_app_split_invoice(NULL, '${job}', '{"invoice_date":"2027-04-10"}'::jsonb,
    '${JSON.stringify([{ field_id: field, applied_acres: acres }])}'::jsonb, '${JSON.stringify(lines)}'::jsonb, '${USERS.admin}', NULL, '${key()}') ->> 'billing_set_id';`);
  return bills(job, `i.field_app_billing_set_id = '${set}'`);
}

function seedFixtures() {
  seedUsers();
  seed(`DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (unit, factor_oz, unit_type, notes) VALUES ('Gal', 128, 'liquid', '1 gallon'), ('fl oz', 1, 'liquid', '1 fl oz');
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${SMITH}', '[PROVER] Smith', 1, true), ('${JONES}', '[PROVER] Jones', 2, true), ('${OLD}', '[PROVER] Olden', 1, true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES
      ('${NORTH}', '${JONES}', '[PROVER] North 40', 40, true), ('${HALF}', '${JONES}', '[PROVER] Half and half', 33, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ('${HALF}', '${SMITH}', 50, false), ('${HALF}', '${JONES}', 50, true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
      ('${PROD}', '[PROVER] payer chem', 'JOBPAYER-1', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 5, 15, 12.34, 15, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${PROD}', 'Main Warehouse', 'Gal', 1000, 0, 0);
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active) VALUES ('${SVC}', '[PROVER] spraying', 500, 200, true);
    INSERT INTO public.customer_application_rates (customer_id, application_service_id, season, rate_per_acre_cents)
      SELECT '${JONES}', '${SVC}', public.compute_season('2027-04-09'::date), 613;
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true')
      ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';`);
}

/**
 * The page's read (readFieldPayers in src/lib/jobFieldPayers.ts) as PostgREST runs it, under the caller's own row security:
 * each field, its owner's name, and its split with each payer's name. The two names come through the foreign keys the page
 * names in that read, so the read is taken from the page's own code and those keys are looked up in this database.
 */
const pageRead = readFileSync(path.join(ROOT, 'src/lib/jobFieldPayers.ts'), 'utf8').match(/\.select\('([^']+)'/)[1];
const PAGE_READ = 'id, customer_id, owner:customers!fields_customer_id_fkey(farm_name), billing_defaults:field_billing_defaults(customer_id, split_pct, is_primary, payer:customers!field_billing_defaults_customer_id_fkey(farm_name))';
const FKEYS = `SELECT string_agg(k.conname || ': ' || k.conrelid::regclass || '.' || a.attname || ' to ' || k.confrelid::regclass, '; ' ORDER BY k.conname)
  FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND k.conkey = ARRAY[a.attnum]
 WHERE k.contype = 'f' AND k.conname IN ('job_field_shares_customer_id_fkey', 'fields_customer_id_fkey', 'field_billing_defaults_customer_id_fkey', 'field_billing_defaults_field_id_fkey');`;
/** The office's job read brings each saved payer's name, for the payer box. An inactive payer is on no list of the page. */
const JOB_READ_PAYER = 'job_field_shares(*, payer:customers!job_field_shares_customer_id_fkey(farm_name, is_active))';
const SAVED_PAYERS = (job) => `SELECT jsonb_agg(jsonb_build_object('customer_id', s.customer_id, 'split_pct', s.split_pct, 'is_primary', s.is_primary,
    'payer', (SELECT jsonb_build_object('farm_name', c.farm_name, 'is_active', c.is_active) FROM public.customers c WHERE c.id = s.customer_id)) ORDER BY s.split_pct)
  FROM public.job_field_shares s WHERE s.job_id = '${job}';`;
const READ = (ids) => `SELECT coalesce(jsonb_agg(r ORDER BY r.id), '[]') FROM (SELECT f.id, f.customer_id,
    (SELECT jsonb_build_object('farm_name', c.farm_name) FROM public.customers c WHERE c.id = f.customer_id) AS owner,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('customer_id', d.customer_id, 'split_pct', d.split_pct, 'is_primary', d.is_primary,
        'payer', (SELECT jsonb_build_object('farm_name', c.farm_name) FROM public.customers c WHERE c.id = d.customer_id)) ORDER BY d.is_primary), '[]')
       FROM public.field_billing_defaults d WHERE d.field_id = f.id) AS billing_defaults
  FROM public.fields f WHERE f.id = ANY ('{${ids}}'::uuid[])) r;`;

try {
  buildContainer();
  seedFixtures();

  assert.equal(pageRead, PAGE_READ, "the page's read changed: bring READ in line with it");
  assert.equal(show('foreign keys the read uses', scalar(FKEYS)), 'field_billing_defaults_customer_id_fkey: field_billing_defaults.customer_id to customers; '
    + 'field_billing_defaults_field_id_fkey: field_billing_defaults.field_id to fields; fields_customer_id_fkey: fields.customer_id to customers; job_field_shares_customer_id_fkey: job_field_shares.customer_id to customers');
  const smith = { farm_name: '[PROVER] Smith' }, jones = { farm_name: '[PROVER] Jones' };
  for (const [role, uid] of [['admin', USERS.admin], ['sales rep', USERS.rep]]) {
    assert.deepEqual(JSON.parse(ok(READ([NORTH, HALF]), uid)), [
      { id: NORTH, customer_id: JONES, owner: jones, billing_defaults: [] },
      { id: HALF, customer_id: JONES, owner: jones, billing_defaults: [
        { customer_id: SMITH, split_pct: 50, is_primary: false, payer: smith }, { customer_id: JONES, split_pct: 50, is_primary: true, payer: jones }] },
    ]);
    show(`the page's read as ${role}`, 'both fields, the owner by name, and Smith 50 / Jones 50 by name');
  }

  // 40 acres. Create Invoice bills the job's $15.00; Split Billing bills the payer's own tier. The fee is the payer's rate.
  assert.equal(show("Jones's field, OLD payload, Create Invoice", createInvoice(NORTH, all(NORTH, SMITH))), 'Smith|40|1500|60000|20000|80000');
  assert.equal(show("Jones's field, OLD payload, Split Billing", splitBilling(NORTH, all(NORTH, SMITH))), 'Smith|40|1500|60000|20000|80000');
  assert.equal(show("Jones's field, NEW payload, Create Invoice", createInvoice(NORTH, all(NORTH, JONES))), 'Jones|40|1500|60000|24520|84520');
  assert.equal(show("Jones's field, NEW payload, Split Billing", splitBilling(NORTH, all(NORTH, JONES))), 'Jones|40|1234|49360|24520|73880');

  // 33 acres, half each (16.5): what a failed read used to store, then the real split. Jones's fee is 10,114.5 cents.
  assert.equal(show('50/50 field, OLD payload, Create Invoice', createInvoice(HALF, all(HALF, SMITH))), 'Smith|33|1500|49500|16500|66000');
  assert.equal(show('50/50 field, OLD payload, Split Billing', splitBilling(HALF, all(HALF, SMITH))), 'Smith|33|1500|49500|16500|66000');
  assert.equal(show('50/50 field, NEW payload, Create Invoice', createInvoice(HALF, half)), 'Smith|16.5|1500|24750|8250|33000 ; Jones|16.5|1500|24750|10115|34865');
  assert.equal(show('50/50 field, NEW payload, Split Billing', splitBilling(HALF, half)), 'Smith|16.5|1500|24750|8250|33000 ; Jones|16.5|1234|20361|10115|30476');

  // Two tabs: the second one still holds the version from before the first one's save.
  const tabs = ok(saveSql(null, NORTH, all(NORTH, JONES)));
  const opened = version(tabs);
  ok(saveSql(tabs, NORTH, all(NORTH, SMITH), { version: opened }));
  refused(saveSql(tabs, NORTH, all(NORTH, JONES), { date: '2027-04-09', version: opened }), /JOB_CHANGED_SINCE_LOADED/);
  assert.equal(show('two tabs, stored split after the refusal', stored(tabs)), 'Smith 100');

  // A payer linked to a crop program: a date-only save sends the same payer, so the link stays.
  seed(`INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status, is_planned, commission_split, expires_at, season)
      SELECT '${QUOTE}', 'JOBPAYER-Q1', '${JONES}', '${USERS.admin}', '${USERS.admin}', 'sent', true, '{"splits": []}'::jsonb, '2027-12-31', public.compute_season('2027-04-09'::date);
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order, confidence) VALUES ('${PLAN}', '${QUOTE}', 'Jones plan', 0, 'firm');`);
  const linked = savedJob(NORTH, all(NORTH, JONES));
  ok(`SELECT public.set_job_payer_program_link('${linked}', '${NORTH}', '${JONES}', '${PLAN}', NULL, '${key()}');`);
  ok(saveSql(linked, NORTH, all(NORTH, JONES), { date: '2027-04-15', version: version(linked) }));
  assert.equal(show('program link after a date-only save',
    scalar(`SELECT count(*) || ' link, job date ' || (SELECT job_date FROM public.jobs WHERE id = '${linked}') FROM public.job_payer_program_links WHERE job_id = '${linked}' AND payer_id = '${JONES}' AND section_id = '${PLAN}';`)),
    '1 link, job date 2027-04-15');

  // Taking that payer off the field, by hand or with "Use the field's split", is refused while the link stands.
  refused(saveSql(linked, NORTH, all(NORTH, SMITH), { version: version(linked) }), /job_payer_program_links_saved_split_fk/);
  assert.equal(show('linked payer removed, stored split after the refusal', stored(linked)), 'Jones 100');

  // An inactive payer: both office roles read the name, and a date-only save keeps the split.
  assert.ok(readFileSync(path.join(ROOT, 'src/pages/JobDetail.tsx'), 'utf8').includes(JOB_READ_PAYER), "the page's job read changed: bring SAVED_PAYERS in line with it");
  const kept = [{ field_id: NORTH, customer_id: SMITH, split_pct: 30, is_primary: false }, { field_id: NORTH, customer_id: OLD, split_pct: 70, is_primary: true }];
  const withOld = savedJob(NORTH, kept);
  seed(`UPDATE public.customers SET is_active = false WHERE id = '${OLD}';`);
  for (const [role, uid] of [['admin', USERS.admin], ['sales rep', USERS.rep]]) {
    assert.deepEqual(JSON.parse(ok(SAVED_PAYERS(withOld), uid)), [
      { customer_id: SMITH, split_pct: 30, is_primary: false, payer: { farm_name: '[PROVER] Smith', is_active: true } },
      { customer_id: OLD, split_pct: 70, is_primary: true, payer: { farm_name: '[PROVER] Olden', is_active: false } }]);
    show(`saved payers as ${role}`, 'Smith 30 and the inactive payer 70, by name');
  }
  ok(saveSql(withOld, NORTH, kept, { date: '2027-04-16', version: version(withOld) }));
  assert.equal(show('inactive payer after a date-only save', stored(withOld)), 'Smith 30, Olden 70');

  console.log('JOB_FIELD_PAYER_PROOF_PASS');
} finally {
  if (KEEP) console.log(`kept container ${NAME}`); else removeContainer();
}
