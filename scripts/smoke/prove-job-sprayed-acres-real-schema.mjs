#!/usr/bin/env node
/**
 * Real-schema proof for 20270419184700_job_bills_sprayed_acres (KI-185, #2176; contract
 * docs/plans/2026-11-22-job-bills-sprayed-acres-CONTRACT.md). Replays every post-baseline migration up to the candidate
 * (shared harness), then completes and invoices jobs through the real complete_job and transfer_job_to_invoice as a
 * signed-in admin. Fixture: grower A's field FA, grower B's field FB, one chemical at 1 Gal/acre, $15/Gal ($5 cost),
 * 1000 Gal in stock; an application service at $5/acre.
 *   BEFORE: a job planned 60 + 40 and sprayed 30 + 40 bills 100 acres and takes 100 Gal (the bug).
 *   AFTER:  it bills A 30 ac / 30 Gal / $450 + fee, B 40 ac / 40 Gal / $600 + fee and takes 70 Gal, through manual
 *           Transfer and office auto-draft; one grower planned 100 sprayed 80 bills 80 and takes 80; sprayed 110 bills 110;
 *           sprayed = planned bills exactly as before (business rows compared); a grower with 0 sprayed gets no invoice;
 *           bad acres, unknown or repeated fields and an all-zero job are refused; a job completed before the
 *           migration still bills its plan; a chemical
 *           edited after completion stops the invoice; nobody can write the spray record tables directly.
 * Run: node scripts/smoke/prove-job-sprayed-acres-real-schema.mjs   (needs Docker)
 * Prints JOB_SPRAYED_ACRES_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildContainer, removeContainer, docker, psql, scalar, seedUsers, id, USERS, ROOT, NAME } from './undo-paths/harness.mjs';

const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const CANDIDATE = path.join(ROOT, 'supabase', 'migrations', '20270419184700_job_bills_sprayed_acres.sql');
const CUST_A = id('c1'), CUST_B = id('c2'), FA = id('f1'), FB = id('f2'), FS = id('f3'), FN = id('f4'), PROD = id('b1'), SVC = id('5e1');

const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, allowFailure: true });
const out = (r) => `${r.stdout}${r.stderr}`;
const signedIn = (uid) => `SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', false);
  SELECT set_config('request.jwt.claim.sub', '${uid}', false); SET ROLE authenticated;`;
const as = (uid, sql) => `${signedIn(uid)} BEGIN; ${sql} COMMIT;`;
const ok = (uid, sql) => { const r = run(as(uid, sql)); assert.equal(r.status, 0, out(r)); return r.stdout.trim(); };
const refused = (uid, sql, re) => { const r = run(as(uid, sql)); assert.notEqual(r.status, 0, `expected a refusal: ${sql}`); assert.match(out(r), re); };
const seed = (sql) => psql(`SET session_replication_role = replica; ${sql}`);
let k = 0;
const key = () => `ki185-${(k += 1)}`;
let jn = 0;

/** A started job: fields [[fieldId, plannedAcres]], one line at 1 Gal/acre of the planned total. Returns { job, jf: [ids] }. */
function job(fields, { service = false, supplied = false, qty, quote = null } = {}) {
  jn += 1;
  const j = id(`d${jn.toString(16).padStart(3, '0')}`);
  const planned = qty ?? fields.reduce((s, [, a]) => s + a, 0);
  const jf = fields.map((_, i) => id(`e${jn.toString(16).padStart(3, '0')}${i}`));
  seed(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, total_price_cents, total_cost_cents, application_service_id, stock_path, quote_id)
      VALUES ('${j}', 'KI185-J${jn}', '${CUST_A}', current_date, 'in_progress', '${USERS.admin}', ${planned}, ${planned * 1500}, ${planned * 500},
              ${service ? `'${SVC}'` : 'NULL'}, 'at_completion', ${quote ? `'${quote}'` : 'NULL'});
    ${fields.map(([f, a], i) => `INSERT INTO public.job_fields (id, job_id, field_id, acres_to_treat, sort_order) VALUES ('${jf[i]}', '${j}', '${f}', ${a}, ${i + 1});`).join('\n')}
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied)
      VALUES ('${j}', '${PROD}', ${planned}, 'Gal', 1, 'Gal', ${supplied ? 0 : 1500}, ${supplied ? 0 : 500}, 1, ${supplied});`);
  return { job: j, jf };
}
const completeSql = (j, fieldAcres, k = key()) => `SELECT public.complete_job('${j}', ${fieldAcres === undefined ? "'{}'::jsonb"
  : `jsonb_build_object('field_acres', '${JSON.stringify(fieldAcres)}'::jsonb)`}, '${USERS.admin}', '${k}');`;
const complete = (j, fieldAcres) => ok(USERS.admin, completeSql(j, fieldAcres));
const transfer = (j) => ok(USERS.admin, `SELECT public.transfer_job_to_invoice('${j}', '${USERS.admin}', '${key()}');`);
const stockOut = () => Number(scalar(`SELECT 1000 - quantity_available FROM public.inventory WHERE product_id = '${PROD}' AND location = 'Main Warehouse';`));
const taken = (j) => Number(scalar(`SELECT coalesce(sum(quantity), 0) FROM public.inventory_transactions WHERE job_id = '${j}' AND transaction_type = 'job_applied';`));
/** Each live invoice of the job: grower | header acres | chemical qty | chemical cents | fee acres | fee cents | share acres | total. */
const bills = (j) => scalar(`SELECT coalesce(string_agg(format('%s|%s|%s|%s|%s|%s|%s|%s', right(c.farm_name, 1), i.total_acres::numeric::float8,
      (SELECT coalesce(sum(x.quantity), 0)::numeric::float8 FROM public.invoice_items x WHERE x.invoice_id = i.id AND NOT x.is_application_fee),
      (SELECT coalesce(sum(x.extended_cents), 0) FROM public.invoice_items x WHERE x.invoice_id = i.id AND NOT x.is_application_fee),
      (SELECT coalesce(sum(x.quantity), 0)::numeric::float8 FROM public.invoice_items x WHERE x.invoice_id = i.id AND x.is_application_fee),
      (SELECT coalesce(sum(x.extended_cents), 0) FROM public.invoice_items x WHERE x.invoice_id = i.id AND x.is_application_fee),
      (SELECT coalesce(sum(s.acres), 0)::numeric::float8 FROM public.invoice_shares s WHERE s.invoice_id = i.id),
      i.total_amount_cents), ' ; ' ORDER BY c.farm_name), 'none')
    FROM public.invoices i JOIN public.customers c ON c.id = i.customer_id
   WHERE i.job_id = '${j}' AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled');`);
const recordAcres = (j) => scalar(`SELECT string_agg(arf.acres::numeric::float8::text, '/' ORDER BY arf.sort_order) || ' total ' || ar.total_acres::numeric::float8
    FROM public.application_records ar JOIN public.application_record_fields arf ON arf.application_record_id = ar.id
   WHERE ar.source_type = 'job' AND ar.source_id = '${j}' GROUP BY ar.total_acres;`);

function seedFixtures() {
  seedUsers();
  seed(`DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (unit, factor_oz, unit_type, notes) VALUES ('Gal', 128, 'liquid', '1 gallon'), ('Pt', 16, 'liquid', '1 pint'), ('fl oz', 1, 'liquid', '1 fl oz');
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${CUST_A}', '[PROVER] KI185 Farm A', 1, true), ('${CUST_B}', '[PROVER] KI185 Farm B', 1, true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES
      ('${FA}', '${CUST_A}', '[PROVER] KI185 field A', 100, true), ('${FB}', '${CUST_B}', '[PROVER] KI185 field B', 100, true),
      ('${FS}', '${CUST_A}', '[PROVER] KI185 shared field', 100, true), ('${FN}', '${CUST_A}', '[PROVER] KI185 no-payer field', 100, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES
      ('${FA}', '${CUST_A}', 100, true), ('${FB}', '${CUST_B}', 100, true),
      ('${FS}', '${CUST_A}', 60, true), ('${FS}', '${CUST_B}', 40, false);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
      ('${PROD}', '[PROVER] KI185 chem', 'KI185-1', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 5, 15, 15, 15, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${PROD}', 'Main Warehouse', 'Gal', 1000, 0, 0);
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active)
      VALUES ('${SVC}', '[PROVER] KI185 spraying', 500, 200, true);`);
}
function autoDraft(on) {
  seed(`INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('auto_draft_invoice_on_job_completion', '${on}')
    ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;`);
}
/** Runs one scenario: completes (and transfers unless auto-draft did) and returns the business rows. */
function scenario(fields, acres, opts = {}) {
  const { job: j, jf } = job(fields, opts);
  const before = stockOut();
  complete(j, typeof acres === 'function' ? acres(jf) : acres);
  if (!opts.autoDraft) transfer(j);
  return { j, jf, bills: bills(j), stock: Number((stockOut() - before).toFixed(6)), record: recordAcres(j) };
}

/** A job with no fields and a flat 10 Gal line, completed with no acres: bills and stock, or the refusal. */
function fieldlessRun() {
  const { job: j } = job([], { qty: 10, service: true });
  const before = stockOut();
  const c = run(as(USERS.admin, completeSql(j)));
  if (c.status !== 0) return `complete refused: ${out(c).match(/ERROR:[^\n]*/)?.[0]}`;
  const t = run(as(USERS.admin, `SELECT public.transfer_job_to_invoice('${j}', '${USERS.admin}', '${key()}');`));
  const moved = Number((stockOut() - before).toFixed(6));
  if (t.status !== 0) return `transfer refused: ${out(t).match(/ERROR:[^\n]*/)?.[0]}; stock ${moved}`;
  return `${bills(j)}; stock ${moved}`;
}
/** Adds a chemical line to a started job. */
const addLine = (j, { qty, unit = 'Gal', rate = null, supplied = false, sort }) => seed(`INSERT INTO public.job_chemicals
    (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied)
  VALUES ('${j}', '${PROD}', ${qty}, '${unit}', ${rate ?? 'NULL'}, '${unit}', ${supplied ? 0 : 1500}, ${supplied ? 0 : 500}, ${sort}, ${supplied});`);
const lineQty = (j) => scalar(`SELECT string_agg(format('%s %s (%s) %sc', x.quantity::numeric::float8, x.unit_size,
      coalesce(x.total_applied::numeric::float8 || ' ' || x.total_applied_unit, '-'), x.extended_cents), ', ' ORDER BY x.quantity)
    FROM public.invoice_items x JOIN public.invoices i ON i.id = x.invoice_id WHERE i.job_id = '${j}' AND NOT x.is_application_fee;`);

let qn = 0;
/** A sent booking for customer A: 100 Gal of the product, firm. */
function booking() {
  qn += 1;
  const q = id(`9a${qn}`), sec = id(`9b${qn}`);
  seed(`INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status, is_planned, commission_split, expires_at)
      VALUES ('${q}', 'KI185-Q${qn}', '${CUST_A}', '${USERS.admin}', '${USERS.admin}', 'sent', true, '{"splits": []}'::jsonb, current_date + 60);
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order, confidence) VALUES ('${sec}', '${q}', 'Field A', 0, 'firm');
    INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, current_cost, total_units_needed, unit_size)
      VALUES ('${q}', '${sec}', '${PROD}', 0, 15, 5, 100, 'Gal');`);
  return q;
}
/** A booking-backed job planned at 100 acres (100 Gal), sprayed 80: what it drew from the booking and what the booking still holds. */
function bookingRun() {
  const q = booking();
  const { job: j } = job([[FA, 100]], { quote: q });
  complete(j, [{ field_id: FA, acres_applied: 80 }]);
  const drawn = scalar(`SELECT coalesce(sum(quantity_drawn), 0)::numeric::float8 FROM public.job_product_draws WHERE job_id = '${j}';`);
  const held = scalar(`SELECT coalesce(sum(quantity), 0)::numeric::float8 FROM public.inventory_holds WHERE source_id = '${q}' AND hold_type = 'crop_program' AND is_active;`);
  return `drawn ${drawn}, booking still holds ${held}, stock ${taken(j)}`;
}

function stageAndApply() {
  const staged = path.join(tmpdir(), `${NAME}-candidate.sql`);
  writeFileSync(staged, readFileSync(CANDIDATE, 'utf8').replaceAll('\r\n', '\n'), 'utf8');
  try { docker(['cp', staged, `${NAME}:/tmp/candidate.sql`]); } finally { unlinkSync(staged); }
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/candidate.sql'], { allowFailure: true });
}

async function main() {
  buildContainer({ stopBefore: path.basename(CANDIDATE) });
  seedFixtures();
  autoDraft('false');
  const byField = (a, b) => [{ field_id: FA, acres_applied: a }, { field_id: FB, acres_applied: b }];

  // BEFORE: the bug, and the "nothing changed" baselines to compare with after.
  const bug = scenario([[FA, 60], [FB, 40]], [{ field_id: FA, acres_applied: 30 }, { field_id: FB, acres_applied: 40 }], { service: true });
  console.log(`[before] planned 60+40, sprayed 30+40: record ${bug.record}; bills ${bug.bills}; stock ${bug.stock}`);
  assert.equal(bug.stock, 100, 'before: stock is taken for the plan');
  assert.match(bug.bills, /^A\|60\|60\|90000\|/, 'before: grower A is billed the planned 60 acres');
  const sameTwo = scenario([[FA, 60], [FB, 40]], [{ field_id: FA, acres_applied: 60 }, { field_id: FB, acres_applied: 40 }], { service: true });
  const sameNone = scenario([[FA, 100]], undefined, { service: true });
  // A job completed by the old body, invoiced after the migration: still billed from its plan.
  const legacy = job([[FA, 100]]);
  complete(legacy.job, [{ field_id: FA, acres_applied: 80 }]);
  const legacyStock = taken(legacy.job);
  const fieldlessBefore = fieldlessRun();
  const bookingBefore = bookingRun();
  console.log(`[before] booking of 100, job sprayed 80 of 100: ${bookingBefore}`);
  console.log(`[before] job with no fields: ${fieldlessBefore}`);

  const applied = stageAndApply();
  assert.equal(applied.status, 0, out(applied));
  const again = stageAndApply();
  assert.notEqual(again.status, 0, 'a second apply must refuse');
  assert.match(out(again), /SPRAYED_ACRES_PREFLIGHT/);
  console.log('[apply] candidate applied (preflight, postflight); a second apply refuses');

  // 1. Nothing changed: the business rows match the old body exactly.
  const sameTwoAfter = scenario([[FA, 60], [FB, 40]], [{ field_id: FA, acres_applied: 60 }, { field_id: FB, acres_applied: 40 }], { service: true });
  assert.equal(sameTwoAfter.bills, sameTwo.bills, 'two growers, sprayed = planned: same bills as before');
  assert.equal(sameTwoAfter.stock, sameTwo.stock, 'two growers, sprayed = planned: same stock as before');
  const sameNoneAfter = scenario([[FA, 100]], undefined, { service: true });
  assert.equal(sameNoneAfter.bills, sameNone.bills, 'no acres sent: same bill as before');
  assert.equal(sameNoneAfter.stock, sameNone.stock, 'no acres sent: same stock as before');
  console.log(`[case 1] sprayed = planned bills and takes exactly as before: ${sameTwoAfter.bills} / ${sameTwoAfter.stock} Gal; no acres sent: ${sameNoneAfter.bills}`);

  // 2. Two growers, uneven shortfall, manual Transfer; the phone's string payload shape.
  const two = scenario([[FA, 60], [FB, 40]], [{ field_id: FA, acres_applied: '30' }, { field_id: FB, acres_applied: 40 }], { service: true });
  assert.equal(two.record, '30/40 total 70');
  assert.equal(two.bills, 'A|30|30|45000|30|15000|30|60000 ; B|40|40|60000|40|20000|40|80000', two.bills);
  assert.equal(two.stock, 70);
  console.log(`[case 2] planned 60+40, sprayed 30+40, Transfer: ${two.bills}; stock ${two.stock} Gal`);
  // 3. Same through office auto-draft.
  autoDraft('true');
  const auto = scenario([[FA, 60], [FB, 40]], byField(30, 40), { service: true, autoDraft: true });
  autoDraft('false');
  assert.equal(auto.bills, two.bills, 'auto-draft bills the same as manual Transfer');
  assert.equal(auto.stock, 70);
  console.log(`[case 3] office auto-draft: ${auto.bills}; stock ${auto.stock} Gal`);
  // 4. One grower, planned 100 sprayed 80.
  const one = scenario([[FA, 100]], [{ field_id: FA, acres_applied: 80 }], { service: true });
  assert.equal(one.bills, 'A|80|80|120000|80|40000|80|160000', one.bills);
  assert.equal(one.stock, 80);
  const pd = scalar(`SELECT (e->>'quantity')::numeric::float8 || '/' || (e->>'planned_quantity') || '/' || ar.planned_acres || '/' || ar.sprayed_revision
      || '/' || (e ?| ARRAY['stock_claim', 'stock_deducted', 'stock_unit'])
    FROM public.application_records ar, jsonb_array_elements(ar.product_data) e WHERE ar.source_type = 'job' AND ar.source_id = '${one.j}';`);
  // The Record Book is applicator-readable: it keeps sprayed and planned quantities, never stock movements.
  assert.equal(pd, '80/100/100/1/false', 'the record keeps the sprayed and planned quantities and no stock figures');
  console.log(`[case 4] planned 100 sprayed 80: ${one.bills}; stock ${one.stock}; record line ${pd}`);
  // 5. Over the plan.
  // 5. Over the plan, up to the field's size (field A has 100 acres; planned 90, sprayed 100).
  const over = scenario([[FA, 90]], [{ field_id: FA, acres_applied: 100 }]);
  assert.equal(over.bills, 'A|100|100|150000|0|0|100|150000', over.bills);
  assert.equal(over.stock, 100);
  console.log(`[case 5] sprayed 100 of 90 planned on a 100-acre field: ${over.bills}; stock ${over.stock}`);
  // 6. A grower with 0 sprayed acres gets no invoice.
  const zeroA = scenario([[FA, 60], [FB, 40]], byField(0, 40));
  assert.equal(zeroA.bills, 'B|40|40|60000|0|0|40|60000', zeroA.bills);
  assert.equal(zeroA.stock, 40);
  console.log(`[case 6] grower A sprayed 0: ${zeroA.bills}; stock ${zeroA.stock}`);
  // 8. Refusals at completion: nothing changes.
  for (const [what, fields, acres, re] of [
    ['negative acres', [[FA, 100]], () => [{ field_id: FA, acres_applied: -5 }], /FIELD_ACRES_INVALID/],
    ['text acres', [[FA, 100]], () => [{ field_id: FA, acres_applied: 'abc' }], /FIELD_ACRES_INVALID/],
    ['missing acres', [[FA, 100]], () => [{ field_id: FA }], /FIELD_ACRES_INVALID/],
    ['not a list', [[FA, 100]], () => ({ field_id: FA, acres_applied: 1 }), /FIELD_ACRES_INVALID/],
    ['unknown field', [[FA, 100]], () => [{ field_id: FB, acres_applied: 10 }], /FIELD_ACRES_UNKNOWN_FIELD/],
    ['more acres than the field has (a typo)', [[FA, 100]], () => [{ field_id: FA, acres_applied: 800 }], /FIELD_ACRES_TOO_LARGE/],
    ['repeated field', [[FA, 100]], () => [{ field_id: FA, acres_applied: 10 }, { field_id: FA, acres_applied: '10' }], /FIELD_ACRES_DUPLICATE/],
    ['all zero', [[FA, 60], [FB, 40]], () => [{ field_id: FA, acres_applied: 0 }, { field_id: FB, acres_applied: '0' }], /NOTHING_SPRAYED/],
  ]) {
    const { job: j, jf } = job(fields);
    const before = stockOut();
    refused(USERS.admin, completeSql(j, acres(jf)), re);
    assert.equal(scalar(`SELECT status || '/' || (SELECT count(*) FROM public.application_records WHERE source_id = '${j}') FROM public.jobs WHERE id = '${j}';`), 'in_progress/0', `${what}: nothing written`);
    assert.equal(stockOut(), before, `${what}: no stock moved`);
  }
  console.log('[case 8] refused at completion with nothing written: negative, text, missing acres; not a list; unknown field; more acres than the field has; repeated; all zero');

  // 9. A job completed before the migration bills its plan, as its stock was taken.
  transfer(legacy.job);
  assert.equal(bills(legacy.job), 'A|100|100|150000|0|0|100|150000');
  assert.equal(legacyStock, 100);
  console.log(`[case 9] completed before the migration (record 80, stock 100): bills ${bills(legacy.job)}`);

  // 10. A chemical changed after completion stops the invoice; putting it back lets it through.
  const { job: chg } = job([[FA, 100]]);
  complete(chg, [{ field_id: FA, acres_applied: 80 }]);
  seed(`UPDATE public.job_chemicals SET quantity = 90 WHERE job_id = '${chg}';`);
  refused(USERS.admin, `SELECT public.transfer_job_to_invoice('${chg}', '${USERS.admin}', '${key()}');`, /JOB_CHANGED_AFTER_COMPLETION/);
  seed(`UPDATE public.job_chemicals SET quantity = 100 WHERE job_id = '${chg}';`);
  transfer(chg);
  assert.equal(bills(chg), 'A|80|80|120000|0|0|80|120000');
  console.log('[case 10] a chemical edited after completion stops Transfer; restored, it bills the sprayed 80');

  // 11. Nobody writes the spray record tables directly (admin and rep; stored rows checked).
  const rec = scalar(`SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id = '${one.j}';`);
  const arf = scalar(`SELECT id FROM public.application_record_fields WHERE application_record_id = '${rec}';`);
  for (const uid of [USERS.admin, USERS.rep]) {
    refused(uid, `UPDATE public.application_record_fields SET acres = 999 WHERE id = '${arf}';`, /permission denied/);
    refused(uid, `INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES ('${rec}', '${FB}', 5, 9);`, /permission denied/);
    refused(uid, `DELETE FROM public.application_record_fields WHERE id = '${arf}';`, /permission denied/);
    refused(uid, `UPDATE public.application_records SET planned_acres = 1 WHERE id = '${rec}';`, /permission denied/);
    refused(uid, `DELETE FROM public.application_records WHERE id = '${rec}';`, /permission denied/);
  }
  assert.equal(scalar(`SELECT count(*) || '/' || sum(acres)::numeric::float8 FROM public.application_record_fields WHERE application_record_id = '${rec}';`), '1/80');
  assert.equal(scalar(`SELECT planned_acres::numeric::float8 FROM public.application_records WHERE id = '${rec}';`), '100');
  // Reads still work for the office.
  assert.equal(ok(USERS.rep, `SELECT count(*) FROM public.application_record_fields WHERE application_record_id = '${rec}';`).split(/\r?\n/).at(-1), '1');
  console.log('[case 11] admin and rep direct INSERT/UPDATE/DELETE on the spray record tables refused; rows unchanged; reads unchanged');

  // 12. Other line kinds on 80 of 100 acres: a flat line with no rate, a grower-supplied line, a line in pints.
  const mix = job([[FA, 100]]);
  addLine(mix.job, { qty: 12, sort: 2 });
  addLine(mix.job, { qty: 10, supplied: true, rate: 0.1, sort: 3 });
  addLine(mix.job, { qty: 8, unit: 'Pt', rate: 0.08, sort: 4 });
  const mixBefore = stockOut();
  complete(mix.job, [{ field_id: FA, acres_applied: 80 }]);
  transfer(mix.job);
  const mixStock = Number((stockOut() - mixBefore).toFixed(6));
  const mixLines = lineQty(mix.job);
  console.log(`[case 12] 80 of 100 with flat, grower-supplied and pint lines: lines ${mixLines}; stock ${mixStock} Gal`);
  assert.equal(mixStock, 90.4, 'stock: 80 + 9.6 flat + 0.8 Gal of pints; nothing for the grower-supplied line');
  // invoice line: billed qty, unit (applied amount) extended cents; the pint line bills 6.4 Pt as 0.8 Gal.
  assert.equal(mixLines, '0.8 Gal (6.4 Pt) 9600c, 8 Gal (8 Gal) 0c, 9.6 Gal (-) 14400c, 80 Gal (80 Gal) 120000c', mixLines);
  // 13. A shared field (A 60% / B 40%), 50 of 100 sprayed: each share is of the sprayed acres.
  const shared = scenario([[FS, 100]], [{ field_id: FS, acres_applied: 50 }], { service: true });
  assert.equal(shared.bills, 'A|30|30|45000|30|15000|30|60000 ; B|20|20|30000|20|10000|20|40000', shared.bills);
  assert.equal(shared.stock, 50);
  console.log(`[case 13] shared field 60/40, sprayed 50 of 100: ${shared.bills}; stock ${shared.stock}`);
  // 14. A job with no fields completes and bills exactly as before.
  const fieldlessAfter = fieldlessRun();
  assert.equal(fieldlessAfter, fieldlessBefore, 'a job with no fields: same result as before');
  console.log(`[case 14] job with no fields, after: ${fieldlessAfter}`);
  // 15. A field sprayed 0 needs no payer: the no-payer field is skipped, A is billed.
  const noPayer = scenario([[FA, 60], [FN, 40]], [{ field_id: FA, acres_applied: 60 }, { field_id: FN, acres_applied: 0 }]);
  assert.equal(noPayer.bills, 'A|60|60|90000|0|0|60|90000', noPayer.bills);
  assert.equal(noPayer.stock, 60);
  console.log(`[case 15] field with no payer sprayed 0: ${noPayer.bills}; stock ${noPayer.stock}`);
  // 16. The same completion key with different acres is refused; the same acres replays.
  const rp = job([[FA, 100]]);
  ok(USERS.admin, completeSql(rp.job, [{ field_id: FA, acres_applied: 80 }], 'ki185-replay'));
  refused(USERS.admin, completeSql(rp.job, [{ field_id: FA, acres_applied: 70 }], 'ki185-replay'), /IDEMPOTENCY/);
  ok(USERS.admin, completeSql(rp.job, [{ field_id: FA, acres_applied: 80 }], 'ki185-replay'));
  assert.equal(recordAcres(rp.job), '80 total 80');
  assert.equal(taken(rp.job), 80);
  console.log('[case 16] same key with different acres refused; same acres replays; one record of 80, stock 80');

  // 17. The phone's whole-job card sends [] and a partial card lists only its fields: unlisted fields keep the plan.
  const empty = scenario([[FA, 60], [FB, 40]], [], { service: true });
  assert.equal(empty.bills, sameTwo.bills, 'an empty list bills the plan, as before');
  assert.equal(empty.stock, 100);
  const partial = scenario([[FA, 60], [FB, 40]], [{ field_id: FA, acres_applied: 30 }], { service: true });
  assert.equal(partial.record, '30/40 total 70');
  assert.equal(partial.bills, two.bills, 'a field left out keeps its planned 40');
  assert.equal(partial.stock, 70);
  console.log(`[case 17] empty list: ${empty.bills}; one field listed (30), other planned 40: ${partial.bills}; stock ${partial.stock}`);

  // 18. A booking-backed job sprayed 80 of 100 draws 80; the unused 20 stay on the customer's booking.
  const bookingAfter = bookingRun();
  assert.equal(bookingAfter, 'drawn 80, booking still holds 20, stock 80', bookingAfter);
  console.log(`[case 18] booking of 100, job sprayed 80 of 100: ${bookingAfter} (before: ${bookingBefore})`);

  // 19. A spray record missing a job field's row, or a second sprayed record, stops Transfer (nothing billed).
  const gap = job([[FA, 60], [FB, 40]]);
  complete(gap.job, byField(30, 40));
  seed(`DELETE FROM public.application_record_fields WHERE field_id = '${FB}' AND application_record_id =
    (SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id = '${gap.job}');`);
  refused(USERS.admin, `SELECT public.transfer_job_to_invoice('${gap.job}', '${USERS.admin}', '${key()}');`, /JOB_CHANGED_AFTER_COMPLETION/);
  const twice = job([[FA, 100]]);
  complete(twice.job, [{ field_id: FA, acres_applied: 80 }]);
  seed(`INSERT INTO public.application_records SELECT (jsonb_populate_record(NULL::public.application_records,
      to_jsonb(ar) || jsonb_build_object('id', gen_random_uuid(), 'created_at', now(), 'record_number', ar.record_number || '-2'))).*
    FROM public.application_records ar WHERE ar.source_type = 'job' AND ar.source_id = '${twice.job}';`);
  refused(USERS.admin, `SELECT public.transfer_job_to_invoice('${twice.job}', '${USERS.admin}', '${key()}');`, /JOB_CHANGED_AFTER_COMPLETION/);
  assert.equal(bills(gap.job) + ' / ' + bills(twice.job), 'none / none');
  console.log('[case 19] a record missing a field row, or a second sprayed record, stops Transfer; nothing billed');
  // 20. A single payer's per-acre fee is priced on the acres sprayed as entered (79.125), not a 2-decimal copy.
  const fine = scenario([[FA, 100]], [{ field_id: FA, acres_applied: '79.125' }], { service: true });
  const feeNow = scalar(`SELECT coalesce(sum(x.extended_cents), 0) FROM public.invoice_items x JOIN public.invoices i ON i.id = x.invoice_id
     WHERE i.job_id = '${fine.j}' AND x.is_application_fee;`);
  // The fee function is owner-only; ask it as the database owner with the admin's sign-in set.
  const feeExact = scalar(`SELECT set_config('request.jwt.claims', '{"sub":"${USERS.admin}","role":"authenticated"}', false);
    SELECT set_config('request.jwt.claim.sub', '${USERS.admin}', false); SELECT public.compute_application_service_fee('${SVC}', '${CUST_A}', 79.125, j.season)->>'total_fee_cents'
     FROM public.jobs j WHERE j.id = '${fine.j}';`).split(/\r?\n/).at(-1);
  assert.equal(feeNow, feeExact, `fee ${feeNow} is not the fee on 79.125 acres (${feeExact})`);
  console.log(`[case 20] one payer, 79.125 acres sprayed: fee ${feeNow} cents = the fee on 79.125 acres; ${fine.bills}`);

  // 21. A whole-item (Ea) line bills and takes the exact share sprayed, no rounding (Mason, 2026-12-06).
  const EA = id('ea1');
  seed(`INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
      ('${EA}', '[PROVER] KI185 jug', 'KI185-EA', 'dry', 'Ea', 'Ea', 'Ea', 'Ea', NULL, 5, 15, 15, 15, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${EA}', 'Main Warehouse', 'Ea', 10, 0, 0);`);
  const { job: ej } = job([[FA, 80]]);
  seed(`UPDATE public.job_chemicals SET product_id = '${EA}', quantity = 2, unit = 'Ea', rate_per_acre = NULL, rate_unit = 'Ea' WHERE job_id = '${ej}';`);
  complete(ej, [{ field_id: FA, acres_applied: 60 }]);
  transfer(ej);
  const eaLine = lineQty(ej);
  const eaLeft = scalar(`SELECT quantity_available::numeric::float8 FROM public.inventory WHERE product_id = '${EA}' AND location = 'Main Warehouse';`);
  assert.equal(`${eaLine}; left ${eaLeft}`, '1.5 Ea (-) 2250c; left 8.5', 'a whole-item line bills and takes exactly 1.5 of 2 at 60 of 80 acres');
  console.log(`[case 21] 2 Ea planned over 80 acres, 60 sprayed: billed ${eaLine}; stock left ${eaLeft} of 10 (no rounding)`);

  // 22. The size check uses the largest size the app knows: a field recorded at 80 with a 90-acre office override completes at 90.
  seed(`UPDATE public.fields SET total_acres = 80, override_acres = 90 WHERE id = '${FB}';`);
  const big = scenario([[FB, 90]], [{ field_id: FB, acres_applied: 90 }]);
  assert.equal(big.stock, 90, 'the override-sized field completes at 90');
  refused(USERS.admin, completeSql(job([[FB, 90]]).job, [{ field_id: FB, acres_applied: 900 }]), /FIELD_ACRES_TOO_LARGE/);
  seed(`UPDATE public.fields SET total_acres = 100, override_acres = NULL WHERE id = '${FB}';`);
  console.log(`[case 22] field recorded 80 with a 90-acre override: 90 sprayed completes (${big.bills}); 900 refused`);

  // 23. A job planned at blank (0) acres completes from the office (no acres sent) and from a whole-job card ([]),
  // billing and taking its planned 5 Gal as today (Taha, 2026-12-07).
  const blankOffice = scenario([[FA, 0]], undefined, { qty: 5 });
  const blankCard = scenario([[FA, 0]], [], { qty: 5 });
  for (const b of [blankOffice, blankCard]) {
    assert.equal(b.stock, 5, `a blank-acre job takes its planned 5 Gal: ${b.bills}`);
    assert.equal(b.bills.split('|')[2], '5', `a blank-acre job bills its planned 5 Gal: ${b.bills}`);
  }
  console.log(`[case 23] planned at blank acres, 5 Gal line: office Complete ${blankOffice.bills}; whole-job card ${blankCard.bills}; stock 5 each`);

  console.log('JOB_SPRAYED_ACRES_PROOF_PASS');
}

try { await main(); }
finally { if (!KEEP) removeContainer(); }
