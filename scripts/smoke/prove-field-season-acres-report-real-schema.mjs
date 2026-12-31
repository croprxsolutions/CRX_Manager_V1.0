#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270504180000_field_season_acres_counts_settled_work (#3231).
 * Contract: docs/plans/2026-12-23-season-acres-report-CONTRACT.md (Proof cases).
 *
 * Builds the schema from the checked-in baseline plus every earlier migration (no remote database, no network), seeds
 * invented fixtures, runs every case BEFORE the candidate (each rule must fail there, the regression cases must pass),
 * applies the candidate as one message, and runs every case again (all must pass). Expected acres are worked by hand
 * from the contract and written beside each case. Then the undo (field-season-acres-reverse.sql): it refuses, changing
 * nothing, while a body was changed or a later migration is listed; it puts back the state from before and runs once; and
 * the candidate applies again.
 *
 *   node scripts/smoke/prove-field-season-acres-report-real-schema.mjs
 *
 * SEASON_ACRES_KEEP=1 keeps the container and a template of the state before the candidate, for a quick second run. A kept
 * container is reused only when its template carries this checkout's fingerprint; any other container is left untouched.
 * One run at a time: two runs would share the container.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= 'crx-f-season';
const {
  applyAsOneMessage, asUser, attempt, buildContainer, docker, id, NAME, psql, refuse, removeContainer, ROOT, scalar, seedUsers, signIn, USERS,
} = await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270504180000_field_season_acres_counts_settled_work.sql';
const KEEP = process.env.SEASON_ACRES_KEEP === '1';

let next = 0x6000;
const ids = {};
/** A stable id for a name used in the fixtures. */
const u = (name) => (ids[name] ??= id((next++).toString(16)));
const EXTRA_USERS = { office: id('a5'), inactiveAdmin: id('a6'), deniedRep: id('a7') };

const day = (d) => `2027-04-${String(d).padStart(2, '0')}`;
const sql = [];
const customer = (name) => sql.push(`INSERT INTO public.customers (id, farm_name) VALUES ('${u(name)}', '${name}');`);
const field = (name, owner) => sql.push(`INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${u(name)}', '${u(owner)}', '${name}', 100);`);
/** Field Setup's split of today, which Create Invoice reads. */
const setup = (name, payers) => payers.forEach(([who, pct], i) => sql.push(
  `INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ('${u(name)}', '${u(who)}', ${pct}, ${i === 0});`));
/** A dated Field Setup split, in micro-percent. importedAt: the split found there when history began, with no known start. */
const split = (name, number, from, payers, importedAt = null) => {
  sql.push(`INSERT INTO public.field_billing_split_versions (id, field_id, version_number, effective_from, history_known, created_at)
    VALUES ('${u(`${name} v${number}`)}', '${u(name)}', ${number}, '${from}', ${!importedAt}, ${importedAt ? `'${importedAt}'` : 'now()'});`);
  payers.forEach(([who, share]) => sql.push(`INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct)
    VALUES ('${u(`${name} v${number}`)}', '${u(who)}', ${share}, ${share});`));
};
const job = (name, { who = 'Grower A', status = 'completed', path: stock = 'at_completion', service = 'svc', vendor = null, season = 2027, fields = [], shares = [] } = {}) => {
  sql.push(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, season, status, stock_path, application_service_id, application_service_vendor_id, application_service_bills_customer, carrier_rate_gpa)
    VALUES ('${u(name)}', '${name}', '${u(who)}', '${day(10)}', ${season}, '${status}', '${stock}', ${service ? `'${u(service)}'` : 'NULL'}, ${vendor ? `'${u(vendor)}'` : 'NULL'}, true, 10);`);
  fields.forEach((f) => sql.push(`INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES ('${u(name)}', '${u(f)}', 100);`));
  shares.forEach(([f, who2, pct], i) => sql.push(`INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary)
    VALUES ('${u(name)}', '${u(f)}', '${u(who2)}', ${pct}, ${i === 0});`));
};
/** A crew entry. field null: acres on the entry only (older), or a note when `note` is given. */
const pass = (name, jobName, f, acres, { on = 10, decision = null, extra = false, note = null } = {}) => {
  const review = decision ? `'${decision}', '${USERS.admin}', now()` : 'NULL, NULL, NULL';
  sql.push(`INSERT INTO public.job_applied_records (id, job_id, application_date, spray_date, applied_acres, review_decision, review_by, review_at, created_by)
    VALUES ('${u(name)}', '${u(jobName)}', '${day(on)}', '${day(on)}', ${acres}, ${review}, '${USERS.admin}');`);
  if (f || note) sql.push(`INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres, extra_field, extra_field_note)
    VALUES ('${u(name)}', ${f ? `'${u(f)}'` : 'NULL'}, ${acres}, ${extra}, ${note ? `'${note}'` : 'NULL'});`);
};
/** A spray record with no crew entry behind it: Complete Job, or a filed blend ticket. */
const record = (name, type, source, lines, { who = 'Grower A', on = 11 } = {}) => {
  sql.push(`INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, application_date, total_acres, season)
    VALUES ('${u(name)}', '${name}', '${type}', '${u(source)}', '${u(who)}', '${day(on)}', ${lines.reduce((sum, [, acres]) => sum + acres, 0)}, 2027);`);
  lines.forEach(([f, acres], i) => f && sql.push(`INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES ('${u(name)}', '${u(f)}', ${acres}, ${i});`));
};
const ticket = (name, jobName, service) => sql.push(`INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, customer_id, ticket_date, job_id, application_service_id)
  VALUES ('${u(name)}', '${name}', '${USERS.admin}', '${u('Grower A')}', '${day(12)}', ${jobName ? `'${u(jobName)}'` : 'NULL'}, ${service ? `'${u(service)}'` : 'NULL'});`);
/** A confirmed load: [product, amount, unit, saved product name, { vendor, vendorName, carried }]. */
const load = (name, jobs, inputs, on) => {
  sql.push(`INSERT INTO public.field_loads (id, vehicle_id, mixed_by_name, confirmed_by, confirmed_at, finished_gallons, water_gallons, confirmation_fingerprint)
      VALUES ('${u(name)}', '${u('rig')}', 'Mixer', '${USERS.admin}', '${day(on)} 15:00+00', 100, 50, '${name}');
    INSERT INTO public.field_load_revisions (id, load_id, revision_number, kind, performed_by) VALUES ('${u(`${name} rev`)}', '${u(name)}', 1, 'confirm', '${USERS.admin}');
    UPDATE public.field_loads SET current_revision_id = '${u(`${name} rev`)}' WHERE id = '${u(name)}';`);
  jobs.forEach((j) => sql.push(`INSERT INTO public.field_load_jobs (load_id, job_id) VALUES ('${u(name)}', '${u(j)}');`));
  inputs.forEach(([product, amount, unit, saved, { vendor, vendorName, carried = false } = {}]) => sql.push(`INSERT INTO public.field_load_inputs
    (load_id, revision_id, product_id, product_name, input_amount, input_unit, stock_amount, source_vendor_id, source_vendor_name, is_carried_in)
    VALUES ('${u(name)}', '${u(`${name} rev`)}', '${u(product)}', '${saved}', ${amount}, '${unit}', ${amount}, ${vendor ? `'${u(vendor)}', '${vendorName}'` : 'NULL, NULL'}, ${carried});`));
};

function fixtures() {
  ['Grower A', 'Grower B', 'Grower C'].forEach(customer);
  sql.push(`INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, bills_customer) VALUES ('${u('svc')}', 'Ground', 800, true), ('${u('svc air')}', 'Air', 900, true);
    INSERT INTO public.vendors (id, name) VALUES ('${u('flyer one')}', 'Flyer One'), ('${u('flyer two')}', 'Flyer Two');
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, bills_customer, outside_vendor_id) VALUES ('${u('svc hired')}', 'Hired', 900, false, '${u('flyer two')}');
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${u('rig')}', 'Rig', 'ground', 'active');
    INSERT INTO public.vendors (id, name) VALUES ('${u('vendor')}', 'Acme Supply');
    INSERT INTO public.products (id, product_name, product_form, inventory_unit) VALUES ('${u('renamed')}', 'Alpha New', 'liquid', 'Gal'), ('${u('dry')}', 'Dry Mix', 'dry', 'Oz');`);

  // Open work.
  field('Open 40', 'Grower A');
  job('J-OPEN', { status: 'in_progress', fields: ['Open 40'] });
  pass('open pass', 'J-OPEN', 'Open 40', 40);

  // Possible repeats, on finished older jobs (their finish never checks for one).
  ['Twice', 'Kept', 'Covered'].forEach((f) => field(f, 'Grower A'));
  job('J-TWICE', { fields: ['Twice'] });
  pass('twice 1', 'J-TWICE', 'Twice', 30);
  pass('twice 2', 'J-TWICE', 'Twice', 30);
  job('J-KEPT', { path: 'batch', fields: ['Kept'] });
  pass('kept 1', 'J-KEPT', 'Kept', 30, { decision: 'kept' });
  pass('kept 2', 'J-KEPT', 'Kept', 25);
  pass('kept removed', 'J-KEPT', 'Kept', 99, { decision: 'removed' });
  job('J-COVERED', { fields: ['Covered'] });
  pass('covered 1', 'J-COVERED', 'Covered', 40);
  pass('covered 2', 'J-COVERED', 'Covered', 40);
  pass('covered later', 'J-COVERED', 'Covered', 20, { on: 14 });
  record('R-COVERED', 'job', 'J-COVERED', [['Covered', 80]]);

  // A closed tank-stock job, for the correction case.
  field('Correct me', 'Grower A');
  job('J-CORRECT', { path: 'batch', fields: ['Correct me'] });
  pass('correct pass', 'J-CORRECT', 'Correct me', 50);

  // Sol r2 #1: a closed job's filed pass is removed during a correction; its filed ticket for the same field must then show.
  field('Removed later', 'Grower A');
  job('J-REMOVED', { path: 'batch', fields: ['Removed later'] });
  pass('removed later', 'J-REMOVED', 'Removed later', 3);
  record('R-REMOVED', 'job', 'J-REMOVED', [['Removed later', 3]]);
  sql.push(`UPDATE public.application_records SET job_applied_record_id = '${u('removed later')}' WHERE id = '${u('R-REMOVED')}';`);
  ticket('T-REMOVED', 'J-REMOVED');
  record('B-REMOVED', 'blend_ticket', 'T-REMOVED', [['Removed later', 3]]);
  // Sol r2 #9: 40 acres, and an undecided entry too small to survive rounding, on one field and day.
  field('Tiny twice', 'Grower A');
  job('J-TINY', { fields: ['Tiny twice'] });
  pass('tiny 1', 'J-TINY', 'Tiny twice', 40);
  pass('tiny 2', 'J-TINY', 'Tiny twice', 0.0000004);

  // Complete Job, field by field.
  ['None logged', 'Part logged', 'All logged', 'Sprayed twice'].forEach((f) => field(f, 'Grower A'));
  job('J-DONE', { status: 'invoiced', fields: ['None logged', 'Part logged', 'All logged', 'Sprayed twice'] });
  pass('part', 'J-DONE', 'Part logged', 10);
  pass('all', 'J-DONE', 'All logged', 15);
  pass('first time', 'J-DONE', 'Sprayed twice', 50, { on: 10 });
  pass('second time', 'J-DONE', 'Sprayed twice', 50, { on: 20 });
  record('R-DONE', 'job', 'J-DONE', [['None logged', 25], ['Part logged', 30], ['All logged', 15], ['Sprayed twice', 50]]);
  field('Unnamed 40', 'Grower A');
  job('J-NOFIELD', { fields: ['Unnamed 40'] });
  pass('no field', 'J-NOFIELD', null, 40);
  record('R-NOFIELD', 'job', 'J-NOFIELD', [['Unnamed 40', 40]]);

  // Complete Job acres the crew's counted passes already used up: the 100 of day 10, then 100 twice on day 24.
  field('Used up', 'Grower A');
  job('J-USED', { fields: ['Used up'] });
  pass('used 1', 'J-USED', 'Used up', 100);
  pass('used 2', 'J-USED', 'Used up', 100, { on: 24 });
  pass('used 3', 'J-USED', 'Used up', 100, { on: 24 });
  record('R-USED', 'job', 'J-USED', [['Used up', 100]]);
  // The same for an entry with no field: 60 logged on the only field with Complete Job acres, 35 with no field.
  field('Used 60', 'Grower A');
  job('J-UNNAMED', { fields: ['Used 60'] });
  pass('unnamed 60', 'J-UNNAMED', 'Used 60', 60);
  pass('unnamed 35', 'J-UNNAMED', null, 35);
  record('R-UNNAMED', 'job', 'J-UNNAMED', [['Used 60', 60]]);
  // Two rigs, no field named, no Complete Job record: the close check never calls these repeats.
  job('J-RIGS', { fields: ['Used 60'] });
  pass('rig 1', 'J-RIGS', null, 11);
  pass('rig 2', 'J-RIGS', null, 11);
  // A job with no fields: Complete Job saved one total (33) and the crew's entry names no field.
  job('J-NOFIELDS');
  pass('no fields', 'J-NOFIELDS', null, 14);
  record('R-NOFIELDS', 'job', 'J-NOFIELDS', [[null, 33]]);
  // The same, but the crew named fields: 14 on one, and two entries of 5 on another that may be repeats.
  field('Named', 'Grower A'); field('Named twice', 'Grower A');
  job('J-NAMED');
  pass('named', 'J-NAMED', 'Named', 14);
  pass('named 1', 'J-NAMED', 'Named twice', 5);
  pass('named 2', 'J-NAMED', 'Named twice', 5);
  record('R-NAMED', 'job', 'J-NAMED', [[null, 33]]);
  // Sol r1 #1: an entry with no field beside two repeats on another field. 40 Complete Job acres are left on one field.
  field('Mixed south', 'Grower A'); field('Mixed north', 'Grower A');
  job('J-MIXED', { fields: ['Mixed south', 'Mixed north'] });
  pass('mixed none', 'J-MIXED', null, 40);
  pass('mixed 1', 'J-MIXED', 'Mixed north', 15);
  pass('mixed 2', 'J-MIXED', 'Mixed north', 15);
  record('R-MIXED', 'job', 'J-MIXED', [['Mixed south', 40], ['Mixed north', 0]]);

  // The office finished fields with fewer acres than the crew logged (Mason, 2026-12-31: the office's acres count).
  ['Office less', 'Office zero', 'Two days less', 'Office more', 'Office same', 'Less beside repeat', 'Not on record', 'Hair over'].forEach((f) => field(f, 'Grower A'));
  job('J-LESS', { service: null, fields: ['Office less', 'Office zero', 'Two days less', 'Office more', 'Office same', 'Less beside repeat', 'Not on record', 'Hair over'] });
  pass('hair', 'J-LESS', 'Hair over', '8.0000001');
  pass('less', 'J-LESS', 'Office less', 40);
  pass('zero', 'J-LESS', 'Office zero', 41);
  pass('days 1', 'J-LESS', 'Two days less', 42);
  pass('days 2', 'J-LESS', 'Two days less', 43, { on: 14 });
  pass('more', 'J-LESS', 'Office more', 10);
  pass('same', 'J-LESS', 'Office same', '33.3333333333');
  pass('beside 1', 'J-LESS', 'Less beside repeat', 20);
  pass('beside 2', 'J-LESS', 'Less beside repeat', 21);
  pass('beside 3', 'J-LESS', 'Less beside repeat', 22, { on: 14 });
  pass('off record', 'J-LESS', 'Not on record', 7);
  record('R-LESS', 'job', 'J-LESS', [['Office less', 30], ['Office zero', 0], ['Two days less', 50], ['Office more', 25], ['Office same', 33.3333333333], ['Less beside repeat', 5], ['Hair over', 8]]);
  sql.push(`UPDATE public.application_records SET sprayed_revision = 1, planned_acres = total_acres WHERE id = '${u('R-LESS')}';`);

  // Who pays. Grower A's job; "Planned" is on it, the others the crew added, "Left the job" was taken off it.
  ['Planned', 'Added split', 'Added none', 'Left the job'].forEach((f) => field(f, 'Grower B'));
  setup('Planned', [['Grower B', 100]]);
  split('Added split', 1, '2027-01-01', [['Grower B', 60000000], ['Grower C', 40000000]]);
  split('Added split', 2, day(20), [['Grower A', 100000000]]); // starts after the spray day, so it must not be used
  setup('Added split', [['Grower A', 100]]);
  job('J-ADDED', { path: 'batch', fields: ['Planned'] });
  pass('planned', 'J-ADDED', 'Planned', 12);
  pass('added split', 'J-ADDED', 'Added split', 50, { extra: true });
  pass('added none', 'J-ADDED', 'Added none', 17, { extra: true });
  pass('left', 'J-ADDED', 'Left the job', 5);
  pass('note only', 'J-ADDED', null, 0, { note: 'Ditch by the road' });

  // Sol r2 #5: a split imported on day 5 says who paid on that day. A crew-added field sprayed on day 5 is not known; day 6 is.
  field('Imported split', 'Grower B');
  split('Imported split', 1, '1900-01-01', [['Grower B', 100000000]], `${day(5)} 18:00+00`);
  job('J-IMPORTED', { path: 'batch' });
  pass('import day', 'J-IMPORTED', 'Imported split', 4, { extra: true, on: 5 });
  pass('day after', 'J-IMPORTED', 'Imported split', 6, { extra: true, on: 6 });
  // 01:00 UTC on day 5 is still day 4 in Chicago, so day 5 is already the day after.
  field('Imported at night', 'Grower B');
  split('Imported at night', 1, '1900-01-01', [['Grower B', 100000000]], `${day(5)} 01:00+00`);
  pass('night import day', 'J-IMPORTED', 'Imported at night', 2, { extra: true, on: 4 });
  pass('night day after', 'J-IMPORTED', 'Imported at night', 1, { extra: true, on: 5 });

  // Exact shares: 100 in Field Setup micro-percent thirds, 10 in 33.33 / 33.33 / 33.33 (totals 99.99), 20.5 at 60/40.
  ['Thirds micro', 'Thirds rough', 'Sixty forty'].forEach((f) => field(f, 'Grower A'));
  split('Thirds micro', 1, '2027-01-01', [['Grower A', 33333334], ['Grower B', 33333333], ['Grower C', 33333333]]);
  job('J-SHARES', { path: 'batch', fields: ['Thirds rough', 'Sixty forty'], shares: [
    ['Thirds rough', 'Grower A', 33.33], ['Thirds rough', 'Grower B', 33.33], ['Thirds rough', 'Grower C', 33.33]] });
  sql.push(`UPDATE public.job_field_shares SET is_primary = (customer_id = '${u('Grower A')}') WHERE job_id = '${u('J-SHARES')}';`);
  setup('Sixty forty', [['Grower A', 60], ['Grower B', 40]]);
  pass('thirds micro', 'J-SHARES', 'Thirds micro', 100, { extra: true });
  pass('thirds rough', 'J-SHARES', 'Thirds rough', 10);
  pass('sixty forty', 'J-SHARES', 'Sixty forty', 20.5);

  // Acres with no field and no Complete Job record: one payer on the job is known, two are not.
  field('Solo B', 'Grower B'); field('Shared AB', 'Grower A');
  setup('Solo B', [['Grower B', 100]]);
  setup('Shared AB', [['Grower A', 50], ['Grower B', 50]]);
  job('J-SOLO', { service: 'svc air', fields: ['Solo B'] });
  pass('solo', 'J-SOLO', null, 8);
  job('J-SHARED', { service: 'svc air', fields: ['Shared AB'] });
  pass('shared', 'J-SHARED', null, 9);

  // One service, two outside companies: it was flown by one, then the service was moved to the other. Each job keeps its own.
  // The second job also has a field the crew added with nobody known to pay for it, and acres typed to seven decimals.
  ['Hired A', 'Hired B', 'Hired added'].forEach((f) => field(f, 'Grower A'));
  setup('Hired B', [['Grower B', 100]]);
  job('J-FLY1', { service: 'svc hired', vendor: 'flyer one', path: 'batch', fields: ['Hired A'] });
  pass('fly one', 'J-FLY1', 'Hired A', 33);
  job('J-FLY2', { service: 'svc hired', vendor: 'flyer two', path: 'batch', fields: ['Hired B'] });
  pass('fly two', 'J-FLY2', 'Hired B', 21.0000004);
  pass('fly added', 'J-FLY2', 'Hired added', 10, { extra: true });
  ticket('T-HIRED', null, 'svc hired');
  record('B-HIRED', 'blend_ticket', 'T-HIRED', [['Hired A', 7]]);

  // Filed blend tickets: no job; a job that already has the field's acres; a job whose crew entry is waiting.
  field('Ticket only', 'Grower A');
  ticket('T-ALONE', null);
  record('B-ALONE', 'blend_ticket', 'T-ALONE', [['Ticket only', 22]]);
  ticket('T-DONE', 'J-DONE');
  record('B-DONE', 'blend_ticket', 'T-DONE', [['None logged', 25], ['Ticket only', 6]]);
  ticket('T-OPEN', 'J-OPEN');
  record('B-OPEN', 'blend_ticket', 'T-OPEN', [['Open 40', 40]]);

  // ... a job with one entry that names no field; field rows of zero under a total of 80; a cancelled job's filed ticket.
  field('Beside unnamed', 'Grower A'); field('Zero row', 'Grower A');
  job('J-BESIDE', { status: 'in_progress', fields: ['Beside unnamed'] });
  pass('beside', 'J-BESIDE', null, 40);
  ticket('T-BESIDE', 'J-BESIDE');
  record('B-BESIDE', 'blend_ticket', 'T-BESIDE', [['Beside unnamed', 60]]);
  ticket('T-ZERO', null);
  record('B-ZERO', 'blend_ticket', 'T-ZERO', [['Zero row', 0]]);
  sql.push(`UPDATE public.application_records SET total_acres = 80 WHERE id = '${u('B-ZERO')}';`);
  // Two fields listed at 0 under a total of 80: nothing says which. On a job that logged one of them, and on no job.
  field('Listed north', 'Grower A'); field('Listed south', 'Grower A');
  job('J-LISTED', { fields: ['Listed south'] });
  pass('listed south', 'J-LISTED', 'Listed south', 80);
  ['T-LISTED', 'T-LOOSE'].forEach((name) => {
    ticket(name, name === 'T-LISTED' ? 'J-LISTED' : null);
    record(name.replace('T-', 'B-'), 'blend_ticket', name, [['Listed north', 0], ['Listed south', 0]]);
    sql.push(`UPDATE public.application_records SET total_acres = 80, field_id = '${u('Listed north')}' WHERE id = '${u(name.replace('T-', 'B-'))}';`);
  });
  // Beside 22 counted acres that name no field: these 9 may be some of them. (On J-BESIDE the 40 are only waiting.)
  ticket('T-RIGS', 'J-RIGS');
  record('B-RIGS', 'blend_ticket', 'T-RIGS', [['Used 60', 9]]);
  // A ticket for a flown service, on a job where nobody picked a service.
  job('J-NOSVC', { service: null });
  ticket('T-NOSVC', 'J-NOSVC', 'svc hired');
  record('B-NOSVC', 'blend_ticket', 'T-NOSVC', [['Ticket only', 5]]);
  ticket('T-GONE', 'J-CANCELLED');
  record('B-GONE', 'blend_ticket', 'T-GONE', [['Twice', 13]]);

  // Left out whatever their work: a cancelled job and another season.
  job('J-CANCELLED', { status: 'cancelled', fields: ['Twice'] });
  pass('cancelled', 'J-CANCELLED', 'Twice', 500);
  job('J-OTHER', { season: 2026, fields: ['Twice'] });
  pass('other season', 'J-OTHER', 'Twice', 600);

  // Loads. Two unit spellings and two saved names; everything corrected to zero; one zero line beside a real one; only a carry.
  load('LOAD-NAMES', ['J-OPEN'], [
    ['renamed', 5, 'Gal', 'Zeta Old'], ['renamed', 3, 'gal', 'Alpha New'],
    ['dry', 4, 'LB', 'Dry Mix', { vendor: 'vendor', vendorName: 'Zed Supply (old)' }], ['dry', 2, 'lb', 'Dry Mix', { vendor: 'vendor', vendorName: 'Acme Supply' }]], 1);
  load('LOAD-ZERO', ['J-OPEN'], [['renamed', 0, 'gal', 'Zeta Old']], 2);
  load('LOAD-MIXED', ['J-OPEN'], [['renamed', 7, 'gal', 'Alpha New'], ['dry', 0, 'lb', 'Dry Mix']], 3);
  load('LOAD-CARRIED-ZERO', ['J-OPEN'], [['renamed', 0, 'gal', 'Alpha New']], 5);
  const carry = (name, from) => sql.push(`UPDATE public.field_loads SET carried_in_gallons = 30, carried_in_from_load_id = '${u(from)}' WHERE id = '${u(name)}';`);
  carry('LOAD-CARRIED-ZERO', 'LOAD-MIXED');
  // Sol r2 #2: every product was corrected to zero on both tanks, so the carry was water. Then product carried through two tanks.
  load('LOAD-WATER', ['J-OPEN'], [['dry', 0, 'lb', 'Dry Mix']], 6);
  carry('LOAD-WATER', 'LOAD-ZERO');
  load('LOAD-SECOND-CARRY', ['J-OPEN'], [['renamed', 0, 'gal', 'Alpha New']], 7);
  carry('LOAD-SECOND-CARRY', 'LOAD-CARRIED-ZERO');
  load('LOAD-CARRIED', ['J-OPEN'], [['renamed', 2, 'gal', 'Alpha New', { carried: true }]], 4);
}

function seedFixtures() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${EXTRA_USERS.office}', 'sa-office@example.invalid', '{"full_name":"[SA] Office","role":"office"}'::jsonb),
    ('${EXTRA_USERS.inactiveAdmin}', 'sa-inactive@example.invalid', '{"full_name":"[SA] Inactive","role":"admin"}'::jsonb),
    ('${EXTRA_USERS.deniedRep}', 'sa-denied@example.invalid', '{"full_name":"[SA] No Jobs","role":"sales_rep"}'::jsonb);
    BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET role = 'office' WHERE id = '${EXTRA_USERS.office}';
    UPDATE public.profiles SET role = 'admin', is_active = false WHERE id = '${EXTRA_USERS.inactiveAdmin}';
    UPDATE public.profiles SET role = 'sales_rep', denied_pages = ARRAY['jobs'] WHERE id = '${EXTRA_USERS.deniedRep}';
    COMMIT;`);
  fixtures();
  // Triggers off: the writers have their own provers. Cases that need one call the real function.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;\n${sql.join('\n')}\nCOMMIT;`);
}

const REPORT = 'public.get_field_season_acres_report(2027)';
const read = (into = 'r', call = REPORT) => asUser(`${into} := ${call};`);
const expect = (want) => `IF v IS DISTINCT FROM '${want}' THEN RAISE EXCEPTION 'CASE_FAILED: got % ; want %', v, '${want}'; END IF;`;
/** Counted lines of a job: field|grower|acres, in field then grower order. */
const counted = (jobs, from = 'r') => `SELECT string_agg(COALESCE(e->>'field_name', 'no field') || '|' || (e->>'grower_name') || '|' || (e->>'acres'), ', '
    ORDER BY e->>'field_name' COLLATE "C", e->>'grower_name' COLLATE "C", e->>'source') INTO v FROM jsonb_array_elements(${from}->'rows') e WHERE e->>'job_number' IN ('${[jobs].flat().join("','")}');`;
/** Adds the held passes of a job to v: field|acres|reason, then + and the Complete Job acres in the totals for it. */
const held = (jobName, from = 'r') => `SELECT concat_ws(' ', v, 'HELD', string_agg(COALESCE(e->>'field_name', 'no field') || '|' || (e->>'acres') || '|' || (e->>'reason')
    || CASE WHEN (e->>'completed_acres_in_totals')::numeric > 0 THEN '+' || (e->>'completed_acres_in_totals') ELSE '' END, ', ' ORDER BY (e->>'acres')::numeric, e->>'application_date')) INTO v
    FROM jsonb_array_elements(${from}->'held') e WHERE e->>'job_number' = '${jobName}';`;
const settle = (statement) => `SET LOCAL session_replication_role = replica; ${statement} SET LOCAL session_replication_role = origin;`;
const blendLoads = `SELECT string_agg(x.line, ' / ' ORDER BY x.day, x.line COLLATE "C") INTO v FROM (SELECT e->>'load_date' AS day,
    right(e->>'load_date', 2) || ' ' || (e->>'product_name') || ' ' || (e->>'amount') || ' ' || (e->>'unit') || ' ' || (e->>'sourced_from') AS line
    FROM jsonb_array_elements(public.get_field_blend_report(2027)->'rows') e) x;`;

const CASES = [
  { name: '1 two undecided passes on one job, field and day: neither counts, both are listed (0 in; 30 + 30 held)',
    body: `${read()} ${counted('J-TWICE')} ${held('J-TWICE')} ${expect('HELD Twice|30|possible_repeat, Twice|30|possible_repeat')}` },
  { name: '2 the office kept one: it counts (30), the undecided one waits (25), a removed pass is nowhere',
    body: `${read()} ${counted('J-KEPT')} ${held('J-KEPT')} ${expect('Kept|Grower A|30 HELD Kept|25|possible_repeat')}` },
  { name: '3 the older job has 80 Complete Job acres: 20 later crew acres + 60 = 80 counted once, and the repeats say so',
    body: `${read()} ${counted('J-COVERED')} ${held('J-COVERED')} ${expect('Covered|Grower A|60, Covered|Grower A|20 HELD Covered|40|possible_repeat+60, Covered|40|possible_repeat+60')}` },
  { name: '4a an open job\'s 40 acres wait, and count once it is finished', body: `${read()} ${counted('J-OPEN')} ${held('J-OPEN')} t := v;
    ${settle(`UPDATE public.jobs SET status = 'completed' WHERE id = '${u('J-OPEN')}';`)}
    ${read()} ${counted('J-OPEN')} ${held('J-OPEN')} v := t || ' THEN ' || v; ${expect('HELD Open 40|40|job_open THEN Open 40|Grower A|40 HELD')}` },
  { name: '4b a real correction holds a closed job\'s 50 acres; a finished one puts them back', body: `${read()} ${counted('J-CORRECT')} t := v;
    ${asUser(`PERFORM public.start_field_job_correction('${u('J-CORRECT')}', 'Wrong acres', 'sa-correct');`)}
    ${read()} ${counted('J-CORRECT')} ${held('J-CORRECT')} t := t || ' THEN ' || v;
    ${settle(`UPDATE public.field_job_corrections SET closed_at = now(), closed_by = '${USERS.admin}', billable_after = billable_before,
      field_acres_after = field_acres_before, finish_key = 'sa-finish',
      filed_record_ids = '[]', lots_to_review = '[]' WHERE job_id = '${u('J-CORRECT')}';`)}
    ${read()} ${counted('J-CORRECT')} ${held('J-CORRECT')} v := t || ' THEN ' || v;
    ${expect('Correct me|Grower A|50 THEN HELD Correct me|50|being_corrected THEN Correct me|Grower A|50 HELD')}` },
  { name: '4c a pass removed in an open correction leaves the lists, and its filed ticket for that field shows (3 acres)', body: `${read()} ${counted('J-REMOVED')} t := v;
    ${asUser(`PERFORM public.start_field_job_correction('${u('J-REMOVED')}', 'Wrong field', 'sa-removed');`)}
    ${settle(`UPDATE public.job_applied_records SET review_decision = 'removed', review_by = '${USERS.admin}', review_at = now() WHERE id = '${u('removed later')}';`)}
    ${read()} ${counted('J-REMOVED')} ${held('J-REMOVED')}
    SELECT t || ' THEN ' || v || ' TICKET ' || COALESCE(string_agg((e->>'field_name') || '|' || (e->>'acres') || '|' || (e->>'reason'), ', '), 'hidden') INTO v
      FROM jsonb_array_elements(r->'blend_only') e WHERE e->>'record_number' = 'B-REMOVED';
    ${expect('Removed later|Grower A|3 THEN HELD TICKET Removed later|3|ticket_only')}` },
  { name: '4d a held pass carries its Record Book number', body: `${asUser(`PERFORM public.start_field_job_correction('${u('J-REMOVED')}', 'Wrong field', 'sa-held-number');`)}
    ${read()} SELECT string_agg(COALESCE(e->>'record_number', 'none') || '|' || (e->>'reason'), ', ') INTO v
      FROM jsonb_array_elements(r->'held') e WHERE e->>'job_number' = 'J-REMOVED'; ${expect('R-REMOVED|being_corrected')}` },
  { name: '1b an undecided entry of 0.0000004 acres still makes its field and day a possible repeat, as the close check says',
    body: `${read()} ${counted('J-TINY')} ${held('J-TINY')} ${expect('HELD Tiny twice|0|possible_repeat, Tiny twice|40|possible_repeat')}` },
  { name: '5c each line carries the record number the Record Book shows: Complete Job and a closed job\'s pass; an unfiled pass has none', body: `${read()}
    SELECT string_agg(DISTINCT (e->>'source') || ' ' || COALESCE(e->>'record_number', 'none'), ', ' ORDER BY (e->>'source') || ' ' || COALESCE(e->>'record_number', 'none')) INTO v
      FROM jsonb_array_elements(r->'rows') e WHERE e->>'job_number' IN ('J-DONE', 'J-REMOVED'); ${expect('complete_job R-DONE, crew none, crew R-REMOVED')}` },
  { name: '5a Complete Job field by field: none logged 25, part logged 10 + 20, all logged 15, two real passes 50 + 50',
    body: `${read()} ${counted('J-DONE')} ${held('J-DONE')}
    ${expect('All logged|Grower A|15, None logged|Grower A|25, Part logged|Grower A|20, Part logged|Grower A|10, Sprayed twice|Grower A|50, Sprayed twice|Grower A|50 HELD')}` },
  { name: '5b the real Complete Job (33 of 100 planned acres) counts 33', uid: USERS.admin, body: `
    ${settle(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, season, status, stock_path, total_acres) VALUES ('${id('7001')}', 'J-REAL', '${u('Grower A')}', '${day(10)}', 2027, 'scheduled', 'at_completion', 100);
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES ('${id('7001')}', '${u('Open 40')}', 100);`)}
    ${asUser(`PERFORM public.start_job('${id('7001')}', '${USERS.admin}', 'sa-start');
      PERFORM public.complete_job('${id('7001')}', '{"field_acres":[{"field_id":"${u('Open 40')}","acres_applied":33}]}'::jsonb, '${USERS.admin}', 'sa-complete');`)}
    ${read()} ${counted('J-REAL')} ${expect('Open 40|Grower A|33')}` },
  { name: '5d the office filed fewer acres than the crew logged: its 30, 0 and 50 count, and the crew entries are listed; more (25) and the same count as before; repeats stay repeats; a field not on the record keeps its crew acres',
    body: `${read()} ${counted('J-LESS')} ${held('J-LESS')} ${expect('Hair over|Grower A|8, Less beside repeat|Grower A|5, Not on record|Grower A|7, Office less|Grower A|30, Office more|Grower A|15, Office more|Grower A|10, Office same|Grower A|33.333333, Two days less|Grower A|50 HELD Less beside repeat|20|possible_repeat+5, Less beside repeat|21|possible_repeat+5, Less beside repeat|22|office_filed_less+5, Office less|40|office_filed_less+30, Office zero|41|office_filed_less, Two days less|42|office_filed_less+50, Two days less|43|office_filed_less+50')}` },
  { name: '5e the real Complete Job, crew logged 40 on day 10, finished with 30 sprayed on day 12: 30 on day 12, filed under its record', uid: USERS.admin, body: `
    ${settle(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, season, status, stock_path, total_acres) VALUES ('${id('7002')}', 'J-REAL-LESS', '${u('Grower A')}', '2026-10-10', 2027, 'scheduled', 'at_completion', 100);
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES ('${id('7002')}', '${u('Open 40')}', 100);
      INSERT INTO public.job_applied_records (id, job_id, application_date, applied_acres, created_by) VALUES ('${id('7003')}', '${id('7002')}', '2026-10-10', 40, '${USERS.admin}');
      INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) VALUES ('${id('7003')}', '${u('Open 40')}', 40);`)}
    ${asUser(`PERFORM public.start_job('${id('7002')}', '${USERS.admin}', 'sa-start-less');
      PERFORM public.complete_job('${id('7002')}', '{"sprayed_on":"2026-10-12","field_acres":[{"field_id":"${u('Open 40')}","acres_applied":30}]}'::jsonb, '${USERS.admin}', 'sa-complete-less');`)}
    ${read()} ${counted('J-REAL-LESS')} ${held('J-REAL-LESS')}
    SELECT v || ' ON ' || (e->>'application_date') || CASE WHEN e->>'record_number' IS NULL THEN ' unfiled' ELSE ' filed' END INTO v FROM jsonb_array_elements(r->'rows') e WHERE e->>'job_number' = 'J-REAL-LESS';
    ${expect('Open 40|Grower A|30 HELD Open 40|40|office_filed_less+30 ON 2026-10-12 filed')}` },
  { name: '6 an entry with no field is held when Complete Job counts the job (40 once, not 80)',
    body: `${read()} ${counted('J-NOFIELD')} ${held('J-NOFIELD')} ${expect('Unnamed 40|Grower A|40 HELD no field|40|no_field+40')}` },
  { name: '6b Complete Job acres the crew already used up are not offered for the rest: 100 + 100 and 35 are held with none',
    body: `${read()} ${counted('J-USED')} ${held('J-USED')} t := v; ${counted('J-UNNAMED')} ${held('J-UNNAMED')} v := t || ' AND ' || v;
    ${expect('Used up|Grower A|100 HELD Used up|100|possible_repeat, Used up|100|possible_repeat AND Used 60|Grower A|60 HELD no field|35|no_field')}` },
  { name: '6c two entries that name no field are not repeats of each other (11 + 11 count)', regression: true,
    body: `${read()} ${counted('J-RIGS')} ${expect('no field|Grower A|11, no field|Grower A|11')}` },
  { name: '6d a job with no fields: its 33 Complete Job acres count once, and the 14 with no field wait beside them',
    body: `${read()} ${counted('J-NOFIELDS')} ${held('J-NOFIELDS')} ${expect('no field|Grower A|33 HELD no field|14|no_field+33')}` },
  { name: '6f the same job when the crew named a field: its 14 are part of the 33, not on top of them; the repeats wait beside the 19 left',
    body: `${read()} SELECT (SELECT sum((e->>'acres')::numeric) FROM jsonb_array_elements(r->'rows') e WHERE e->>'job_number' = 'J-NAMED')::text INTO v; ${held('J-NAMED')} ${expect('33 HELD Named twice|5|possible_repeat+19, Named twice|5|possible_repeat+19')}` },
  { name: '6e repeats on one field do not change what is said of an entry with no field: 40 in the totals for it, none for the repeats',
    body: `${read()} ${counted('J-MIXED')} ${held('J-MIXED')} ${expect('Mixed south|Grower A|40 HELD Mixed north|15|possible_repeat, Mixed north|15|possible_repeat, no field|40|no_field+40')}` },
  { name: '7a who pays: planned 12 to B; the added field by its own spray-day split 30 B + 20 C; no split 17 and off the job 5 to nobody',
    body: `${read()} ${counted('J-ADDED')} ${expect('Added none|Crew-added field: check who pays|17, Added split|Grower B|30, Added split|Grower C|20, Left the job|Field not on the job: check who pays|5, Planned|Grower B|12, no field|Grower B|0')}` },
  { name: '7c a split imported on day 5 does not prove who paid that day (4 to nobody), only from the next day (6 to B); the day is Chicago\'s: imported at 01:00 UTC on day 5, day 4 is not known (2) and day 5 is (1)',
    body: `${read()} ${counted('J-IMPORTED')} ${expect('Imported at night|Crew-added field: check who pays|2, Imported at night|Grower B|1, Imported split|Crew-added field: check who pays|4, Imported split|Grower B|6')}` },
  { name: '7b acres with no field: 8 to the one grower who pays for the job, 9 to nobody when two do',
    body: `${read()} ${counted(['J-SOLO', 'J-SHARED'])} ${expect('no field|Grower B|8, no field|No field recorded: check who pays|9')}` },
  { name: '8a 100 acres in thirds: 33.333334 + 33.333333 + 33.333333; 10 acres at 33.33 each: 3.333334 + 3.333333 + 3.333333',
    body: `${read()} ${counted('J-SHARES')} ${expect('Sixty forty|Grower A|12.3, Sixty forty|Grower B|8.2, Thirds micro|Grower A|33.333334, Thirds micro|Grower B|33.333333, Thirds micro|Grower C|33.333333, Thirds rough|Grower A|3.333334, Thirds rough|Grower B|3.333333, Thirds rough|Grower C|3.333333')}` },
  { name: '8b every counted field\'s shares add up to its pass exactly', body: `${read()}
    SELECT string_agg(x.f || '=' || x.acres, ', ' ORDER BY x.f COLLATE "C") INTO v FROM (SELECT e->>'field_name' AS f, sum((e->>'acres')::numeric) AS acres
      FROM jsonb_array_elements(r->'rows') e WHERE e->>'job_number' = 'J-SHARES' GROUP BY 1) x;
    ${expect('Sixty forty=20.5, Thirds micro=100.000000, Thirds rough=10.000000')}` },
  { name: '9 blend tickets on their own: 22 with no job, 6 on a field the job never sprayed, 60 beside an entry with no field that only waits, 9 beside counted acres with no field (they may be the same), 80 over fields at zero on no field (one of them on a job with acres), 13 from a cancelled job, 7 on a service with an outside company; not the 25 or the open 40', body: `${read()}
    SELECT string_agg((e->>'record_number') || '|' || COALESCE(e->>'field_name', 'no field') || '|' || (e->>'acres') || CASE e->>'reason' WHEN 'ticket_only' THEN '' ELSE '|' || (e->>'reason') END, ', ' ORDER BY e->>'record_number') INTO v FROM jsonb_array_elements(r->'blend_only') e;
    ${expect('B-ALONE|Ticket only|22, B-BESIDE|Beside unnamed|60, B-DONE|Ticket only|6, B-GONE|Twice|13, B-HIRED|Hired A|7, B-LISTED|no field|80|may_be_job_acres, B-LOOSE|no field|80, B-NOSVC|Ticket only|5, B-RIGS|Used 60|9|may_be_job_acres, B-ZERO|no field|80')}` },
  // By hand. Ground: kept 30 + covered 80 + correct 50 + removed later 3 + done 15 + 25 + 30 + 100 + no field 40 + used up 100 + unnamed 60 + rigs 22
  // + no fields 33 + named 14 + 19 + mixed 40 + listed 80 + added 12 + 50 + 17 + 5 + imported 4 + 6 + 2 + 1 + shares 130.5 = 968.5. Air: 8 + 9 = 17. Hired: 33 by Flyer One, 21 + 10 by Flyer Two.
  // A: 30 + 80 + 50 + 3 + 170 + 40 + 100 + 60 + 22 + 33 + 19 + 40 + 80 + 33.333334 + 3.333334 + 12.3 + 33 = 808.966668. B: 12 + 30 + 6 + 1 + 33.333333
  // + 3.333333 + 8.2 + 8 + 21 = 122.866666. C: 20 + 33.333333 + 3.333333 = 56.666666. Nobody: 17 + 5 + 4 + 2 + 14 + 9 + 10 = 61.
  // All four: 1049.5 = 968.5 + 17 + 33 + 31. J-LESS has no service: 5 + 7 + 8 + 30 + 25 + 33.333333 + 50 = 158.333333 more for A (967.300001) and in all (1207.833333).
  { name: '10 totals: services = every counted line; growers + check-who-pays = the same number', body: `${read()}
    SELECT string_agg(COALESCE(e->>'application_service_name', 'None') || COALESCE(' by ' || (e->>'outside_vendor_name'), '') || '=' || trim_scale((e->>'acres')::numeric), ', ' ORDER BY e->>'application_service_name', e->>'outside_vendor_name') INTO v FROM jsonb_array_elements(r->'totals_by_service') e;
    SELECT v || ' GROWERS ' || string_agg((e->>'grower_name') || '=' || trim_scale((e->>'acres')::numeric), ', ' ORDER BY e->>'grower_name') INTO v FROM jsonb_array_elements(r->'totals_by_grower') e;
    SELECT v || ' NOBODY ' || sum((e->>'acres')::numeric) || ' LINES ' || (SELECT trim_scale(sum((l->>'acres')::numeric)) FROM jsonb_array_elements(r->'rows') l) INTO v
      FROM jsonb_array_elements(r->'rows') e WHERE e->>'grower_id' IS NULL;
    ${expect('Air=17, Ground=968.5, Hired by Flyer One=33, Hired by Flyer Two=31, None=158.333333 GROWERS Grower A=967.300001, Grower B=122.866666, Grower C=56.666666 NOBODY 61 LINES 1207.833333')}` },
  { name: '10b one service, two outside companies: each has its own total and its own growers, 33 to A and 21 to B', body: `${read()}
    SELECT string_agg((e->>'outside_vendor_name') || ' ' || (e->>'acres') || ' = ' || COALESCE((SELECT string_agg((g->>'grower_name') || ' ' || (g->>'acres'), ' + ')
        FROM jsonb_array_elements(e->'totals_by_grower') g), 'none') || ' + unknown ' || COALESCE((SELECT string_agg(k->>'acres', ',') FROM jsonb_array_elements(e->'payer_not_known') k), '0'), ', '
        ORDER BY e->>'outside_vendor_name') INTO v FROM jsonb_array_elements(r->'totals_by_service') e WHERE e->>'application_service_name' = 'Hired';
    SELECT v || ' TICKET ' || (e->>'outside_vendor_name') INTO v FROM jsonb_array_elements(r->'blend_only') e WHERE e->>'record_number' = 'B-HIRED';
    ${expect('Flyer One 33 = Grower A 33 + unknown 0, Flyer Two 31 = Grower B 21 + unknown 10 TICKET Flyer Two')}` },
  { name: '9b a ticket follows its live job: no service picked there, so none here, whatever the ticket says', body: `${read()}
    SELECT (e->>'job_number') || ' ' || COALESCE(e->>'application_service_name', 'no service') || ' ' || COALESCE(e->>'outside_vendor_name', 'no company') INTO v
      FROM jsonb_array_elements(r->'blend_only') e WHERE e->>'record_number' = 'B-NOSVC'; ${expect('J-NOSVC no service no company')}` },
  { name: '10c a crew-added field nobody is known to pay for is in the report total and its own list, in no grower total', body: `${read()}
    SELECT string_agg((e->>'reason') || ' ' || (e->>'acres'), ', ' ORDER BY e->>'reason') || ' OF ' || (r->>'acres') INTO v FROM jsonb_array_elements(r->'payer_not_known') e;
    SELECT v || ' GROWERS WITHOUT ID ' || count(*) FILTER (WHERE e->>'grower_id' IS NULL OR e->>'grower_name' LIKE '%check who pays%') INTO v FROM jsonb_array_elements(r->'totals_by_grower') e;
    ${expect('Crew-added field: check who pays 33, Field not on the job: check who pays 19, No field recorded: check who pays 9 OF 1207.833333 GROWERS WITHOUT ID 0')}` },
  { name: '10d adding up the lines sent back gives every total sent back, for each service, outside company and payer', body: `${read()}
    WITH line AS (SELECT e->>'application_service_id' AS s, e->>'outside_vendor_id' AS o, e->>'grower_id' AS g, CASE WHEN e->>'grower_id' IS NULL THEN e->>'grower_name' END AS why, (e->>'acres')::numeric AS acres
        FROM jsonb_array_elements(r->'rows') e),
      line_total AS (SELECT s, o, g, why, sum(acres) AS acres FROM line GROUP BY 1, 2, 3, 4),
      sent AS (SELECT svc->>'application_service_id' AS s, svc->>'outside_vendor_id' AS o, x->>'grower_id' AS g, x->>'reason' AS why, (x->>'acres')::numeric AS acres
        FROM jsonb_array_elements(r->'totals_by_service') svc, jsonb_array_elements((svc->'totals_by_grower') || (svc->'payer_not_known')) x),
      sent_all AS (SELECT x->>'grower_id' AS g, x->>'reason' AS why, (x->>'acres')::numeric AS acres FROM jsonb_array_elements((r->'totals_by_grower') || (r->'payer_not_known')) x)
    SELECT concat_ws(' ', (SELECT count(*) FROM (SELECT * FROM line_total EXCEPT SELECT * FROM sent) a), (SELECT count(*) FROM (SELECT * FROM sent EXCEPT SELECT * FROM line_total) b),
      (SELECT count(*) FROM (SELECT g, why, sum(acres) FROM line GROUP BY 1, 2 EXCEPT SELECT * FROM sent_all) c), (SELECT count(*) FROM (SELECT * FROM sent_all EXCEPT SELECT g, why, sum(acres) FROM line GROUP BY 1, 2) d),
      (SELECT count(*) FROM jsonb_array_elements(r->'totals_by_service') svc WHERE (svc->>'acres')::numeric IS DISTINCT FROM (SELECT sum(l.acres) FROM line l
         WHERE l.s IS NOT DISTINCT FROM svc->>'application_service_id' AND l.o IS NOT DISTINCT FROM svc->>'outside_vendor_id')),
      (r->>'acres')::numeric = (SELECT sum(acres) FROM line)) INTO v;
    ${expect('0 0 0 0 0 t')}` },
  { name: '11a the service filter answers for that service alone, held and blend lines too', body: `${read('r', `public.get_field_season_acres_report(2027, '${u('svc air')}')`)}
    SELECT string_agg(DISTINCT e->>'job_number', ',' ORDER BY e->>'job_number') || '|' || jsonb_array_length(r->'held') || '|' || jsonb_array_length(r->'blend_only') INTO v FROM jsonb_array_elements(r->'rows') e;
    ${expect('J-SHARED,J-SOLO|0|0')}` },
  { name: '11b admin and sales rep get the same answer', uid: USERS.admin, body: `${read('r2')} ${signIn(USERS.rep)} ${read()}
    v := CASE WHEN r = r2 AND jsonb_array_length(r->'held') > 0 THEN 'same' ELSE 'different' END; ${expect('same')}` },
  { name: '11c office, driver, applicator, a rep with Jobs off and an inactive admin are refused both reports', regression: true, body: `v := '';
    ${[EXTRA_USERS.office, USERS.driver, USERS.applicator, EXTRA_USERS.deniedRep, EXTRA_USERS.inactiveAdmin].flatMap((who) => [REPORT, 'public.get_field_blend_report(2027)']
      .map((call) => `${signIn(who)} ${refuse(`r := ${call};`)} v := v || t || ' ';`)).join('\n')}
    v := btrim(v); ${expect(Array(10).fill('INSUFFICIENT_ROLE').join(' '))}` },
  { name: '11d a signed-out visitor and the service key cannot call either report; no signed-in user and no season are refused', regression: true, body: `
    ${refuse('r := public.get_field_season_acres_report(NULL);')} v := t;
    PERFORM set_config('request.jwt.claims', '', true); PERFORM set_config('request.jwt.claim.sub', '', true);
    ${refuse(`r := ${REPORT};`)} v := v || ' ' || t;
    SELECT v || ' ' || string_agg(has_function_privilege(who, f, 'EXECUTE')::text, ',') INTO v
      FROM unnest(ARRAY['anon', 'service_role']) who, unnest(ARRAY['public.get_field_season_acres_report(integer, uuid)', 'public.get_field_blend_report(integer, date, date)']) f;
    ${expect('SEASON_REQUIRED AUTH_REQUIRED false,false,false,false')}` },
  { name: '11e no key anywhere names a cost, price or margin', regression: true, body: `${read()} ${read('r2', 'public.get_field_blend_report(2027)')}
    WITH RECURSIVE walk(k, x) AS (SELECT ''::text, y FROM (VALUES (r), (r2)) s(y)
      UNION ALL SELECT n.k, n.x FROM walk w CROSS JOIN LATERAL (
        SELECT o.key AS k, o.value AS x FROM jsonb_each(CASE WHEN jsonb_typeof(w.x) = 'object' THEN w.x ELSE '{}' END) o
        UNION ALL SELECT '', a FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.x) = 'array' THEN w.x ELSE '[]' END) a) n)
    SELECT count(*)::text INTO v FROM walk WHERE k ~* '(cost|price|margin|profit|commission|cents)'; ${expect('0')}` },
  { name: '11f a cancelled job, a removed pass and another season stay out', regression: true, body: `${read()}
    SELECT count(*)::text INTO v FROM jsonb_array_elements((r->'rows') || COALESCE(r->'held', '[]'::jsonb)) e
     WHERE e->>'job_number' IN ('J-CANCELLED', 'J-OTHER') OR (e->>'acres')::numeric IN (99, 500, 600); ${expect('0')}` },
  { name: '12 blend report: Gal and gal are one line (8 Gal), one product and one vendor name, a zeroed-only load stays at 0, also when it carried in only water; a load holding carried-in product does not, even through two tanks', body: `
    ${asUser(blendLoads)} ${expect('01 Alpha New 8 Gal CRX stock / 01 Dry Mix 6 lb Acme Supply / 02 Alpha New 0 Gal CRX stock / 03 Alpha New 7 Gal CRX stock / 06 Dry Mix 0 lb CRX stock')}` },
];

function runCases(phase) {
  return CASES.map((c) => {
    const out = attempt(c.uid ?? USERS.rep, c.body);
    const passed = out.startsWith('ok|');
    console.log(`[${phase}] ${passed ? 'PASS' : 'FAIL'} ${c.name}${passed && phase === 'before' ? '' : `\n         ${out}`}`);
    return { passed, out };
  });
}

/** Runs SQL as the superuser on another database, to copy or restore the template. */
const onTemplate = (statement) => docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], { input: statement });

/** What the template was built from: every earlier migration, the baseline and the harness, as this checkout has them. */
const fingerprint = () => {
  const hash = createHash('sha256');
  const add = (...parts) => hash.update(parts.at(-1)).update(readFileSync(path.join(ROOT, ...parts)));
  const files = (...dir) => readdirSync(path.join(ROOT, ...dir)).filter((f) => !f.startsWith('.')).sort();
  files('supabase', 'migrations').filter((f) => f.endsWith('.sql') && f < CANDIDATE).forEach((f) => add('supabase', 'migrations', f));
  files('supabase', 'baselines').forEach((f) => add('supabase', 'baselines', f));
  add('scripts', 'smoke', 'undo-paths', 'harness.mjs');
  return `season-acres ${hash.digest('hex')}`;
};

function prepare() {
  if (KEEP && docker(['inspect', NAME], { allowFailure: true }).status === 0) {
    const template = onTemplate("SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = 'season_base';").stdout.trim();
    assert.equal(template, fingerprint(), `${NAME} has no template this checkout built, so nothing in it was touched. Remove it if it is yours, or use another name`);
    onTemplate('DROP DATABASE IF EXISTS postgres WITH (FORCE); CREATE DATABASE postgres OWNER postgres TEMPLATE season_base;');
    return;
  }
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  if (KEEP) onTemplate(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'postgres'; CREATE DATABASE season_base TEMPLATE postgres; COMMENT ON DATABASE season_base IS '${fingerprint()}';`);
}

/** Both reports as stored (body, settings, owner, exact grants), the ledger, and every row count and content hash of the tables they read. */
const state = () => JSON.parse(scalar(`SELECT jsonb_build_object(
  'functions', (SELECT jsonb_object_agg(p.oid::regprocedure::text, jsonb_build_array(md5(p.prosrc), md5(pg_get_functiondef(p.oid)), p.proowner::regrole::text,
      (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a), obj_description(p.oid, 'pg_proc')))
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('get_field_season_acres_report', 'get_field_blend_report')),
  'ledger', (SELECT md5(string_agg(m::text, '|' ORDER BY m.version, m.name)) FROM supabase_migrations.schema_migrations m),
  'data', jsonb_build_object(${['jobs', 'job_fields', 'job_field_shares', 'job_applied_records', 'job_applied_record_fields', 'job_applied_record_segments', 'application_records',
    'application_record_fields', 'blend_tickets', 'field_loads', 'field_load_jobs', 'field_load_inputs', 'products', 'vendors', 'customers', 'fields']
    .map((table) => `'${table}', (SELECT count(*) || ' ' || COALESCE(md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))), '') FROM public.${table} x)`).join(', ')}));`));

function proveUndo(file, earlier) {
  const text = readFileSync(path.join(ROOT, 'scripts', 'smoke', 'field-season-acres-reverse.sql'), 'utf8').replaceAll('\r\n', '\n');
  const undo = () => psql(text, { allowFailure: true });
  const refused = (why, setup, back, message) => {
    psql(setup);
    const held = state(); const out = undo();
    assert.ok(out.status !== 0 && out.stderr.includes(message), `the undo must refuse ${why}: ${out.status} ${out.stderr.slice(0, 400)}`);
    assert.deepEqual(state(), held, `a refused undo must change nothing (${why})`);
    psql(back);
    console.log(`[undo] PASS refuses ${why}, nothing changed`);
  };
  const applied = state();
  assert.notDeepEqual(applied.functions, earlier.functions);
  for (const [name, args] of [['get_field_season_acres_report', 'integer, uuid'], ['get_field_blend_report', 'integer, date, date']]) {
    const body = scalar(`SELECT encode(convert_to(pg_get_functiondef('public.${name}(${args})'::regprocedure), 'UTF8'), 'hex');`);
    const now = Buffer.from(body, 'hex').toString('utf8');
    refused(`a changed ${name}`, `${now.replace("RAISE EXCEPTION 'SEASON_REQUIRED'", "RAISE EXCEPTION 'SEASON_NEEDED'")};`, `${now};`, `a function is not the body 20270504180000 wrote: public.${name}`);
  }
  const later = '29990101000000_a_later_migration';
  refused('while a later migration is listed', `INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('29990101000000', '${later}');`,
    `DELETE FROM supabase_migrations.schema_migrations WHERE name = '${later}';`, `later migrations are applied: ${later}`);
  assert.deepEqual(state(), applied, 'the refusal cases must leave the applied state');
  const done = undo();
  assert.equal(done.status, 0, `the undo failed: ${done.stderr.slice(0, 600)}`);
  assert.deepEqual(state(), earlier, 'the undo must put back both functions, their grants and the ledger, and touch no data');
  console.log(`[undo] PASS both reports, their grants, the ledger and the data are as before the migration: ${JSON.stringify(earlier.functions)}`);
  const twice = undo();
  assert.ok(twice.status !== 0 && twice.stderr.includes('20270504180000 is not in the ledger'), `a second undo must be refused: ${twice.stderr.slice(0, 300)}`);
  assert.deepEqual(state(), earlier, 'a refused second undo must change nothing');
  console.log('[undo] PASS a second undo is refused, nothing changed');
  applyAsOneMessage(file);
  assert.deepEqual({ ...state(), ledger: null }, { ...applied, ledger: null }, 'applying again must give the same functions and grants');
  runCases('applied again').forEach((r, i) => assert.ok(r.passed, `${CASES[i].name} must pass after applying again: ${r.out}`));
}

try {
  prepare();
  assert.equal(scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${path.basename(CANDIDATE, '.sql')}';`), '0', 'the candidate must not be applied yet');
  seedFixtures();
  const before = runCases('before');
  const earlier = state();
  const file = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
  applyAsOneMessage(file);
  const after = runCases('after');
  CASES.forEach((c, i) => {
    assert.ok(after[i].passed, `${c.name} must pass after the migration: ${after[i].out}`);
    assert.ok(c.regression ? before[i].passed : before[i].out.includes('CASE_FAILED'), `${c.name} must ${c.regression ? 'pass' : 'fail on its own figures'} before the migration: ${before[i].out}`);
  });
  const again = applyAsOneMessage(file, { allowFailure: true });
  assert.ok(again.status !== 0 && again.stderr.includes('SEASON_ACRES_SETTLED_PREFLIGHT'), 'a second apply must stop at the preflight');
  proveUndo(file, earlier);
  console.log(`FIELD_SEASON_ACRES_REPORT_PROOF_PASS (${CASES.length} cases, fail-before for ${CASES.filter((c) => !c.regression).length}; a second apply is refused; undone, the same as before, applied again)`);
} finally {
  if (!KEEP) removeContainer();
}
