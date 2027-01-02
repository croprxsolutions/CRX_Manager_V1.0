#!/usr/bin/env node
/**
 * Real-schema proof for 20270510150000_hand_made_bill_warning.sql.
 * Contract: docs/plans/2027-01-02-hand-made-field-invoice-warning-CONTRACT.md, database proof cases.
 *
 * Restores the baseline and replays the migrations after it, up to the candidate (not the parked or ledger-only ones), in a network-disabled PostgreSQL container, saves hand-made invoices and bills jobs
 * through the real functions, and asks both lookups as the signed-in API role in a read-only transaction. Invented data only.
 *
 * Run: node scripts/smoke/prove-hand-made-bill-warning-real-schema.mjs   (needs Docker; never touches live)
 * Prints HAND_MADE_BILL_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, USERS, applyAsOneMessage, buildContainer, claims, docker, id, NAME, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';

const CANDIDATE = '20270510150000_hand_made_bill_warning.sql';
const FILE = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const SMOKE = path.join(ROOT, 'scripts', 'smoke');
const { admin: ADMIN, rep: REP } = USERS;
const [REP2, GONE, OFFICE, OFF_REP, HALF_REP] = ['b2', 'b3', 'b4', 'b5', 'b6'].map(id);
const [FARM_A, FARM_B] = ['c1', 'c2'].map(id);
const [NORTH, SOUTH, SHARED, OTHER] = ['d1', 'd2', 'd3', 'd4'].map(id);
const [MIX, OIL] = ['e1', 'e2'].map(id);
const say = (text) => console.log(`[case] ${text}`);
/** An invoice state as SQL; the states after posting need a posted day. */
const state = (s) => `status = '${s}'${['draft', 'unposted', 'cancelled'].includes(s) ? '' : ', posted_at = now()'}`;
const root = (sql) => psql(sql, { user: 'supabase_admin' });
const fixture = (sql) => root(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
const today = () => scalar("SELECT (now() AT TIME ZONE 'America/Chicago')::date;");
let DAY; let SEASON;
const day = (n) => `(DATE '${DAY}' + (${n}))`;

function seed() {
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${[[REP2, 'sales_rep'], [GONE, 'admin'], [OFFICE, 'office'], [OFF_REP, 'sales_rep'], [HALF_REP, 'sales_rep']]
    .map(([u, role], i) => `('${u}', 'hm-${i}@example.invalid', '{"full_name":"[PROVER] ${i}","role":"${role}"}'::jsonb)`).join(',')};`);
  fixture(`
    UPDATE public.profiles SET is_active = false WHERE id = '${GONE}';
    UPDATE public.profiles SET denied_pages = ARRAY['jobs','field-invoices'] WHERE id = '${OFF_REP}';
    UPDATE public.profiles SET denied_pages = ARRAY['jobs'] WHERE id = '${HALF_REP}';
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';
    INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES ('${FARM_A}', '[PROVER] Farm A', 1), ('${FARM_B}', '[PROVER] Farm B', 1);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES
      ('${NORTH}', '${FARM_A}', 'North', 40, true, 'IA'), ('${SOUTH}', '${FARM_B}', 'South', 40, true, 'IA'),
      ('${SHARED}', '${FARM_A}', 'Shared', 40, true, 'IA'), ('${OTHER}', '${FARM_A}', 'Other', 40, true, 'IA');
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES
      ('${NORTH}', '${FARM_A}', 100, true), ('${SOUTH}', '${FARM_B}', 100, true), ('${OTHER}', '${FARM_A}', 100, true),
      ('${SHARED}', '${FARM_A}', 50, true), ('${SHARED}', '${FARM_B}', 50, false);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
      ('${MIX}', '[PROVER] Mix', 'liquid', 'Gal', 'Gal', 'gal', 5, 30, 27, 24, 1, true), ('${OIL}', '[PROVER] Oil', 'liquid', 'Gal', 'Gal', 'gal', 2, 10, 9, 8, 1, true);`);
}
let serial = 0;
/** A job written straight in, as the schedule leaves it. `done` is days from today; `changes` is extra SQL on the row. */
function job(fields, { products = [MIX], planned = 0, status = 'completed', supplied = false, changes = '' } = {}) {
  const J = id(`f${String(++serial).padStart(4, '0')}`);
  fixture(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, carrier_rate_gpa, season, stock_path)
      VALUES ('${J}', 'PROVER-${serial}', '${FARM_A}', ${day(planned)}, '${status}', '${ADMIN}', 40, 10, ${SEASON}, 'at_completion');
    ${fields.map((f, i) => `INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${J}', '${f}', 40, ${i});`).join('\n')}
    ${products.map((p, i) => `INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied)
      VALUES ('${J}', '${p}', 5, 'gal', 0.125, 'gal', 3000, 500, ${i}, ${supplied});`).join('\n')}
    ${changes ? `UPDATE public.jobs SET ${changes} WHERE id = '${J}';` : ''}`);
  return J;
}
/** A hand-made invoice saved by the function its page calls. Returns its invoices, one per payer. */
function bill(fields, { products = [MIX], on = 0, by = ADMIN, changes = '' } = {}) {
  const locations = JSON.stringify(fields.map((f, i) => ({ field_id: f, map_number: i + 1, total_acres: 40, planted_acres: 40, applied_acres: 40, sort_order: i })));
  const lines = JSON.stringify(products.map((p, i) => ({ description: p ? 'Catalog line' : 'Typed by name', product_id: p, rate_per_acre: 0.125, rate_unit: 'gal', unit_size: 'Gal', sort_order: i,
    ...(p ? { manual_override: false } : { manual_override: true, unit_price_cents: 1000 }) })));
  const out = JSON.parse(scalar(`BEGIN; ${claims(by)} SELECT public.save_field_app_invoice(NULL, jsonb_build_object('invoice_date', ${day(on)}, 'salesman_id', '${by}'),
    '${locations}', '${lines}', '${by}', NULL, 'prover-bill-${++serial}'); COMMIT;`));
  if (changes) fixture(`UPDATE public.invoices SET ${changes} WHERE id = ANY ('{${out.invoice_ids.join(',')}}');`);
  return out.invoice_ids;
}
/** A Split Billing save with no job, by the function its page calls. Returns its invoices. */
function split(fields) {
  const out = JSON.parse(scalar(`BEGIN; ${claims(ADMIN)} SELECT public.save_field_app_split_invoice(NULL, NULL, jsonb_build_object('invoice_date', ${day(0)}),
    '${JSON.stringify(fields.map((field_id) => ({ field_id, applied_acres: 40 })))}', '${JSON.stringify([
    { line_kind: 'chemical', product_id: MIX, description: 'Mix', source_quantity: 7, rate_unit: 'gal', manual_override: true, source_unit_price_cents: 1501 }])}', '${ADMIN}', NULL, 'prover-split-${++serial}'); COMMIT;`));
  return JSON.parse(scalar(`SELECT jsonb_agg(id) FROM public.invoices WHERE invoice_group_id = '${out.invoice_group_id ?? out.group_id}';`));
}
const ask = (uid, call) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: `BEGIN READ ONLY; ${uid ? claims(uid) : ''} SET LOCAL ROLE ${uid ? 'authenticated' : 'anon'};\nSELECT 'ANSWER' || (${call})::text;\nCOMMIT;`, allowFailure: true });
function answer(uid, call) {
  const r = ask(uid, call);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(/ANSWER(.*)/.exec(r.stdout)[1]);
}
const refusal = (uid, call) => { const r = ask(uid, call); return r.status === 0 ? 'answered' : /ERROR:\s+([^\n]*)/.exec(r.stderr)[1]; };
const billsCall = (J) => `public.get_hand_made_bills_for_job('${J}')`;
const jobsCall = (fields, products, on = 0) => `public.get_jobs_like_hand_made_invoice('{${fields.join(',')}}', '{${products.join(',')}}', ${on === null ? 'NULL' : day(on)})`;
const numbers = (ids) => ids.length ? JSON.parse(scalar(`SELECT jsonb_agg(invoice_number ORDER BY invoice_number) FROM public.invoices WHERE id = ANY ('{${ids.join(',')}}');`)) : [];
const named = (J, uid = ADMIN) => answer(uid, billsCall(J)).map((b) => b.invoice_number).sort();
const jobsNamed = (...a) => answer(ADMIN, jobsCall(...a)).map((j) => j.job_id).sort();
/** Takes every job and invoice away, so each case stands alone. */
const clear = () => fixture(`DELETE FROM public.job_applied_record_fields; DELETE FROM public.job_applied_records; DELETE FROM public.field_app_location_shares; DELETE FROM public.field_app_locations; DELETE FROM public.invoice_shares; DELETE FROM public.invoice_items;
  DELETE FROM public.invoices; DELETE FROM public.job_chemicals; DELETE FROM public.job_fields; DELETE FROM public.blend_tickets; DELETE FROM public.jobs;`);
const bodies = () => scalar(`SELECT md5(string_agg(p.oid::regprocedure::text || md5(p.prosrc) || COALESCE(p.proacl::text, ''), ',' ORDER BY p.oid::regprocedure::text)) FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname NOT IN ('_jobs_like_field_bill', 'get_hand_made_bills_for_job', 'get_jobs_like_hand_made_invoice');`);

function main() {
  buildContainer({ stopBefore: CANDIDATE });
  seed(); DAY = today(); SEASON = Number(scalar('SELECT public.current_season();'));
  const before = bodies();
  applyAsOneMessage(FILE);
  assert.match(applyAsOneMessage(FILE, { allowFailure: true }).stderr, /already applied/);
  assert.equal(bodies(), before);
  say('APPLY: applies once, a second apply is refused, and no other function changes');

  {
    const J = job([NORTH]); const I = bill([NORTH]);
    assert.deepEqual(answer(ADMIN, billsCall(J)), [{ invoice_id: I[0], invoice_number: numbers(I)[0], invoice_date: DAY, status: 'draft' }]);
    const [found] = answer(ADMIN, jobsCall([NORTH], [MIX]));
    assert.deepEqual([found.job_id, found.status, found.billed], [J, 'completed', false]);
    const made = JSON.parse(scalar(`BEGIN; ${claims(ADMIN)} SELECT public.transfer_job_to_invoice('${J}', '${ADMIN}', 'prover-transfer'); COMMIT;`));
    assert.equal(made.success, true);
    assert.deepEqual(named(J), numbers(I), 'the job invoice itself is never named');
    const [after] = answer(ADMIN, jobsCall([NORTH], [MIX]));
    assert.deepEqual([after.status, after.billed], ['invoiced', true]);
    fixture(`UPDATE public.invoices SET ${state('voided')} WHERE id = '${made.invoice_id}';`);
    assert.equal(answer(ADMIN, jobsCall([NORTH], [MIX]))[0].billed, false, 'a voided bill is no bill');
    clear();
    say('1 BOTH WAYS: the job names the invoice and the invoice names the job; the job still bills; billed follows the live bill, not the status');
  }
  {
    const onNorth = job([NORTH]); const onSouth = job([SOUTH]); const onShared = job([SHARED]);
    const ids = bill([NORTH, SOUTH]); const shared = bill([SHARED]);
    const of = (list, farm) => JSON.parse(scalar(`SELECT jsonb_agg(invoice_number) FROM public.invoices WHERE id = ANY ('{${list.join(',')}}') AND customer_id = '${farm}';`));
    assert.equal(ids.length, 2); assert.equal(shared.length, 2);
    assert.deepEqual(named(onNorth), of(ids, FARM_A)); assert.deepEqual(named(onSouth), of(ids, FARM_B)); assert.deepEqual(named(onShared), numbers(shared));
    fixture(`UPDATE public.invoices SET deleted_at = now() WHERE id = ANY ('{${shared.join(',')}}') AND customer_id = '${FARM_B}';`);
    assert.deepEqual(named(onShared), of(shared, FARM_A));
    fixture(`UPDATE public.field_app_location_shares SET acres = NULL WHERE customer_id = '${FARM_A}';`);
    assert.deepEqual(named(onNorth), of(ids, FARM_A), 'blank share acres still count');
    fixture('DELETE FROM public.field_app_location_shares;');
    assert.deepEqual(named(onNorth), numbers(ids), 'a location without shares cannot say who pays');
    clear();
    say('2 SEVERAL PAYERS: each job names only the payers of its own field, and no deleted one');
    const [n, s, both] = [job([NORTH]), job([SOUTH]), job([SHARED])]; const own = split([NORTH, SOUTH]); const halves = split([SHARED]);
    assert.deepEqual([own.length, halves.length, scalar('SELECT count(*) FROM public.field_app_location_shares;')], [2, 2, '0']);
    assert.deepEqual([named(n), named(s), named(both)], [of(own, FARM_A), of(own, FARM_B), numbers(halves)]);
    fixture(`UPDATE public.fields SET field_name = 'North renamed' WHERE id = '${NORTH}';`);
    assert.deepEqual([named(n), named(s)], [of(own, FARM_A), numbers(own).filter((x) => of(own, FARM_B).includes(x) || of(own, FARM_A).includes(x))], 'a renamed field leans to warning');
    fixture(`UPDATE public.fields SET field_name = 'North' WHERE id = '${NORTH}';`);
    clear();
    say('2b SPLIT BILLING WITH NO JOB: each job names only the farm that pays for its field; after a field is renamed it still warns');
  }
  {
    const J = job([NORTH]);
    for (const changes of [state('voided'), state('cancelled'), 'deleted_at = now()', `job_id = '${J}'`, `blend_ticket_id = '${id('99')}'`, "invoice_type = 'chemical_sale'"]) bill([NORTH], { changes });
    const empty = bill([NORTH]); fixture(`DELETE FROM public.invoice_items WHERE invoice_id = '${empty[0]}';`);
    assert.deepEqual(named(J), []);
    const live = ['draft', 'unposted', 'posted', 'paid', 'overdue'].flatMap((s) => bill([NORTH], { changes: state(s) }));
    assert.deepEqual(named(J), numbers(live));
    clear();
    say('3 WHICH INVOICES: voided, cancelled, deleted, job-made, blend-ticket, other kinds and empty drafts are left out; every live state is in');
  }
  {
    const J = job([NORTH]);
    bill([OTHER]); assert.deepEqual(named(J), []); assert.deepEqual(jobsNamed([OTHER], [MIX]), []);
    clear();
    for (const [products, edges] of [[[MIX], [-15, -14, 180, 181]], [[OIL], [-15, -14, 60, 61]], [[null], [-15, -14, 60, 61]]]) {
      const K = job([NORTH]); const I = edges.map((on) => bill([NORTH], { products, on })[0]);
      assert.deepEqual(named(K), numbers([I[1], I[2]]), `${products} ${edges}`);
      assert.deepEqual(edges.map((on) => jobsNamed([NORTH], products.filter(Boolean), on).length), [0, 1, 1, 0]);
      clear();
    }
    const added = job([NORTH]); const onAdded = bill([OTHER]); const rec = id('96');
    assert.deepEqual([named(added), jobsNamed([OTHER], [MIX])], [[], []]);
    fixture(`INSERT INTO public.job_applied_records (id, job_id, application_date) VALUES ('${rec}', '${added}', ${day(0)});
      INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres, extra_field) VALUES ('${rec}', '${OTHER}', 12, true);`);
    assert.deepEqual([named(added), jobsNamed([OTHER], [MIX])], [numbers(onAdded), [added]], 'a field the crew added is matched both ways');
    for (const [off, on] of [[`public.job_applied_records SET review_decision = 'removed', review_by = '${ADMIN}', review_at = now()`, 'public.job_applied_records SET review_decision = NULL, review_by = NULL, review_at = NULL'], ['public.job_applied_record_fields SET applied_acres = 0', 'public.job_applied_record_fields SET applied_acres = 12']]) {
      fixture(`UPDATE ${off};`); assert.deepEqual([named(added), jobsNamed([OTHER], [MIX])], [[], []], off); fixture(`UPDATE ${on};`);
    }
    clear();
    const own = job([NORTH], { supplied: true });
    assert.deepEqual([jobsNamed([NORTH], [MIX], 60), jobsNamed([NORTH], [MIX], 61)], [[own], []], "the customer's own product is not billed by the job");
    clear();
    say('4 FIELD AND DATES: another field never; one the crew added counts, unless removed in review or with no acres; 14 days before to 60 after, 180 with a shared product; first and last day in, the next out');
  }
  {
    const late = job([NORTH], { planned: -100, changes: `completed_at = (${day(0)} + time '12:00') AT TIME ZONE 'America/Chicago'` });
    assert.deepEqual([-115, -114, 60, 61].map((on) => jobsNamed([NORTH], [], on).length), [0, 1, 1, 0]);
    fixture(`UPDATE public.jobs SET field_work_done_at = (${day(-90)} + time '23:30') AT TIME ZONE 'America/Chicago' WHERE id = '${late}';`);
    assert.deepEqual([-30, -29].map((on) => jobsNamed([NORTH], [], on).length), [1, 0]);
    clear();
    job([NORTH], { planned: -200, status: 'in_progress' }); assert.equal(jobsNamed([NORTH], [], 0).length, 1, 'work still going counts up to today'); clear();
    const waiting = job([NORTH], { planned: -100, status: 'in_progress', changes: `field_work_done_at = (${day(-90)} + time '12:00') AT TIME ZONE 'America/Chicago'` });
    assert.deepEqual([jobsNamed([NORTH], [], 0), jobsNamed([NORTH], [], 61)], [[waiting], []], 'marked done but not reviewed still counts up to today'); clear();
    for (const [status, seen] of [['scheduled', 0], ['in_progress', 1], ['completed', 1], ['cancelled', 0], ['invoiced', 1]]) { job([NORTH], { status }); assert.equal(jobsNamed([NORTH], [MIX]).length, seen, status); clear(); }
    for (const changes of ['deleted_at = now()', 'field_ended_unsprayed_at = now()']) { const J = job([NORTH], { changes }); bill([NORTH]); assert.deepEqual([named(J), jobsNamed([NORTH], [MIX])], [[], []]); clear(); }
    say('5 WHICH JOBS: the dates run from the planned day to the day finished, Central time; planned, cancelled, deleted and never-sprayed jobs are left out');
  }
  {
    const J = job([NORTH]); const mine = bill([NORTH], { by: REP }); const theirs = bill([NORTH], { by: REP2 });
    const hidden = { invoice_id: null, invoice_number: null, invoice_date: null, status: null };
    const look = (uid) => answer(uid, billsCall(J)).map((b) => (b.invoice_id ? [b.invoice_number, b.invoice_id] : b));
    const [m, t] = [numbers(mine)[0], numbers(theirs)[0]];
    assert.deepEqual(look(REP), [[m, mine[0]], hidden]); assert.deepEqual(look(REP2), [[t, theirs[0]], hidden]); assert.deepEqual(look(ADMIN), [[m, mine[0]], [t, theirs[0]]]);
    fixture(`UPDATE public.invoices SET salesman_id = '${REP}' WHERE id = '${theirs[0]}';`);
    assert.deepEqual(look(REP), [[m, mine[0]], [t, theirs[0]]]);
    for (const uid of [REP, REP2]) {
      const reads = scalar(`BEGIN READ ONLY; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT 'n' || count(*) FROM public.invoices WHERE id = ANY ('{${[...mine, ...theirs].join(',')}}'); COMMIT;`);
      assert.equal(reads, `n${look(uid).filter(Array.isArray).length}`, 'an invoice is named exactly when its row can be read');
    }
    say("6 ANOTHER REP'S INVOICE: the rep learns only that there is one, unless they are its salesman; the same answer the row rules give");
    {
      const K = job([OTHER], { status: 'in_progress' }); bill([OTHER], { by: REP2 }); bill([OTHER], { by: REP2 }); bill([OTHER], { by: ADMIN });
      const told = [];
      for (const planned of [-400, -75, -15, 0, 14, 15, 60, 61, 181, 400]) for (const product of [MIX, OIL]) for (const status of ['in_progress', 'completed']) {
        fixture(`UPDATE public.jobs SET job_date = ${day(planned)}, status = '${status}', completed_at = CASE WHEN '${status}' = 'completed' THEN ${day(planned)}::timestamptz END WHERE id = '${K}';
          UPDATE public.job_chemicals SET product_id = '${product}' WHERE job_id = '${K}';`);
        told.push(answer(REP, billsCall(K)));
      }
      for (const t2 of told) assert.deepEqual(t2, [hidden], 'three hidden invoices are one entry');
      assert.deepEqual(named(K), [], 'the admin, who may open it, still gets the date rule');
      fixture(`UPDATE public.jobs SET season = ${SEASON - 1} WHERE id = '${K}';`); assert.deepEqual(answer(REP, billsCall(K)), [], 'another season never');
      fixture(`UPDATE public.jobs SET season = NULL, job_date = ${day(0)} WHERE id = '${K}';`); assert.deepEqual(answer(REP, billsCall(K)), [hidden], 'no stored season: the season of its date');
      fixture(`UPDATE public.jobs SET job_date = (${day(0)} - interval '1 year')::date WHERE id = '${K}';`); assert.deepEqual(answer(REP, billsCall(K)), []);
      say(`6b NOTHING TO WORK OUT: ${told.length} changes of a job's dates, state and product never change what the rep is told of three hidden invoices, which is only that there is one; another season names none`);
    }
    for (const call of [billsCall(J), jobsCall([NORTH], [MIX])]) {
      for (const uid of [ADMIN, REP, HALF_REP]) assert.equal(refusal(uid, call), 'answered');
      for (const uid of [USERS.driver, USERS.applicator, OFFICE, GONE, id('77')]) assert.match(refusal(uid, call), /Permission denied/);
      assert.match(refusal(OFF_REP, call), /PAGE_ACCESS_DENIED/);
      assert.match(refusal(null, call), /permission denied for function/);
    }
    assert.match(refusal(ADMIN, `(SELECT count(*) FROM public._jobs_like_field_bill('{${NORTH}}', '{}', ${day(0)}))`), /permission denied for function/);
    assert.equal(scalar("SELECT has_function_privilege('service_role','public.get_hand_made_bills_for_job(uuid)','EXECUTE') OR has_function_privilege('service_role','public.get_jobs_like_hand_made_invoice(uuid[],uuid[],date)','EXECUTE');"), 'f');
    say('7 ACCESS: admin, and a rep with either page; refused for driver, applicator, office, deactivated, unknown, a rep with both pages off, and signed out');
    assert.deepEqual([answer(ADMIN, 'public.get_hand_made_bills_for_job(NULL)'), answer(ADMIN, billsCall(id('98'))), answer(ADMIN, 'public.get_jobs_like_hand_made_invoice(NULL,NULL,NULL)'), answer(ADMIN, jobsCall([], [MIX]))], [[], [], [], []]);
    assert.deepEqual(jobsNamed([NORTH, NORTH], [MIX, MIX], null), [J], 'no date means today, and a repeat counts once');
    assert.match(refusal(ADMIN, jobsCall(Array(5001).fill(NORTH), [MIX])), /HAND_MADE_BILL_TOO_MANY/); assert.equal(refusal(ADMIN, jobsCall(Array(5000).fill(NORTH), [MIX])), 'answered');
    clear();
  }
  {
    const J = job([NORTH]); const T = id('97');
    fixture(`INSERT INTO public.blend_tickets (id, ticket_number, customer_id, job_id, ticket_date, uploaded_by) VALUES ('${T}', 'PROVER-BT', '${FARM_A}', '${J}', ${day(0)}, '${ADMIN}');`);
    assert.equal(answer(ADMIN, jobsCall([NORTH], [MIX]))[0].billed, false);
    bill([NORTH], { changes: `blend_ticket_id = '${T}'` });
    assert.equal(answer(ADMIN, jobsCall([NORTH], [MIX]))[0].billed, true);
    const both = job([NORTH, OTHER], { products: [MIX, OIL] }); const I = bill([NORTH, OTHER], { products: [MIX, OIL] });
    assert.deepEqual(named(both), numbers(I)); assert.equal(jobsNamed([NORTH, OTHER], [MIX, OIL]).filter((x) => x === both).length, 1);
    clear();
    say('8 BLEND TICKET AND REPEATS: a job its blend ticket billed says so; several shared fields and products name an invoice or job once');
  }
  {
    // 4,000 jobs and 4,000 hand-made invoices, a busy 200 of each on one field.
    fixture(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, season, stock_path)
        SELECT ('7c7b0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'BIG-' || n, '${FARM_A}', ${day(0)} - (n % 300), 'completed', '${ADMIN}', ${SEASON}, 'at_completion' FROM generate_series(1, 4000) n;
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) SELECT ('7c7b0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, CASE WHEN n % 20 = 0 THEN '${NORTH}' ELSE '${OTHER}' END::uuid, 40 FROM generate_series(1, 4000) n;
      INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, season, created_by)
        SELECT ('7c7d0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'BIGINV-' || n, '${FARM_A}', 'field_application', 'draft', ${day(0)} - (n % 300), ${SEASON}, '${ADMIN}' FROM generate_series(1, 4000) n;
      INSERT INTO public.invoice_items (invoice_id, product_id, description, quantity, unit_price_cents, extended_cents)
        SELECT ('7c7d0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '${MIX}', 'x', 1, 1, 1 FROM generate_series(1, 4000) n;
      INSERT INTO public.field_app_locations (invoice_id, field_id) SELECT ('7c7d0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, CASE WHEN n % 20 = 0 THEN '${NORTH}' ELSE '${OTHER}' END::uuid FROM generate_series(1, 4000) n;`);
    root('ANALYZE public.jobs, public.job_fields, public.invoices, public.invoice_items, public.field_app_locations;');
    const t0 = Date.now(); const a = answer(ADMIN, billsCall('7c7b0000-0000-4000-8000-000000000020')); const t1 = Date.now(); const b = answer(ADMIN, jobsCall([NORTH], [MIX])); const t2 = Date.now();
    const c = answer(REP, billsCall('7c7b0000-0000-4000-8000-000000000020')); const t3 = Date.now();
    assert.ok(c.length > 0 && t3 - t2 < 3000, `rep ${t3 - t2} ms`);
    const crowded = [[ADMIN, billsCall('7c7b0000-0000-4000-8000-000000000001')], [REP, billsCall('7c7b0000-0000-4000-8000-000000000001')], [ADMIN, jobsCall([OTHER], [MIX])]].map(([uid, call]) => {
      const from = Date.now(); assert.ok(answer(uid, call).length > 0); const ms = Date.now() - from; assert.ok(ms < 3000, `crowded field: ${ms} ms`); return ms;
    });
    assert.ok(a.length > 0 && b.length > 0);
    assert.ok(t1 - t0 < 3000 && t2 - t1 < 3000, `${t1 - t0} ms, ${t2 - t1} ms`);
    clear();
    say(`9 SIZE: with 4,000 jobs and 4,000 invoices the answers took ${t1 - t0} ms, ${t2 - t1} ms and, for a rep who may open none, ${t3 - t2} ms; on a field with 3,800 of each, ${crowded.join(', ')} ms, starting psql included`);
  }
  {
    const live = readFileSync(path.join(SMOKE, 'smoke-hand-made-bill-warning.sql'), 'utf8');
    assert.match(psql(live, { allowFailure: true }).stderr, /SMOKE_PASS_ROLLBACK: ACCESS ONLY/);
    job([NORTH]); bill([NORTH]);
    assert.match(psql(live, { allowFailure: true }).stderr, /SMOKE_PASS_ROLLBACK: 1 job\(s\) and 1 named/);
    psql(`BEGIN; ${readFileSync(path.join(SMOKE, 'hand-made-bill-warning-reverse.sql'), 'utf8')} COMMIT;`);
    assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE proname IN ('_jobs_like_field_bill','get_hand_made_bills_for_job','get_jobs_like_hand_made_invoice');"), '0');
    assert.equal(bodies(), before);
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${CANDIDATE.replace('.sql', '')}';`);
    applyAsOneMessage(FILE);
    say('10 LIVE CHAIN AND UNDO: the read-only chain passes; the undo drops all three and nothing else, and the migration applies again');
  }
  console.log('HAND_MADE_BILL_PROOF_PASS');
}
try { main(); } finally { if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
