#!/usr/bin/env node
/**
 * Real-schema proof for supabase/migrations/20270503140000_logbook_multi_field_records.sql (#3807).
 * Contract: docs/plans/2026-12-25-logbook-multi-field-CONTRACT.md.
 *
 * Replays the production baseline and every earlier migration in a container with no network, files invented spray
 * records through the real complete_job, then reads the four logbooks and the Field Dashboard as the real roles:
 * before the migration (the bug), after it, and after its reverse. Invented data only.
 *
 *   node scripts/smoke/prove-logbook-multi-field-real-schema.mjs   (needs Docker; prints LOGBOOK_MULTI_FIELD_PROOF_PASS)
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { applyAsOneMessage, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } from './undo-paths/harness.mjs';

const CANDIDATE = '20270503140000_logbook_multi_field_records.sql';
const MIGRATION = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'logbook-multi-field-reverse.sql');

const FARM = id('c1'), FARM_ONE = id('c2'), PROD = id('b1'), PROD2 = id('b2'), PLANE = id('e1');
// Three fields of one job; three fields that each belong to one-field or old records only.
const [NORTH, SOUTH, WEST] = [id('f1'), id('f2'), id('f3')];
const [ONE, TICKET, OLD] = [id('f4'), id('f5'), id('f6')];
const NAMES = { [NORTH]: 'North', [SOUTH]: 'South', [WEST]: 'West' };
const DAY = '2027-03-10', ONE_DAY = '2027-03-11', ZERO_DAY = '2027-03-12', UNKNOWN_DAY = '2027-03-13', BLANK_DAY = '2027-03-14', TICKET_DAY = '2027-03-15';
const SEASON = 2027;

const SMOKE = readFileSync(path.join(ROOT, 'scripts', 'smoke', 'smoke-logbook-multi-field.sql'), 'utf8');

const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, allowFailure: true });
const seed = (sql) => psql(`SET session_replication_role = replica; ${sql}`);
const as = (uid, sql) => run(`BEGIN; DO $c$ BEGIN PERFORM set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);
  PERFORM set_config('request.jwt.claim.sub', '${uid}', true); END $c$; SET LOCAL ROLE authenticated; ${sql} COMMIT;`);
function read(uid, sql) {
  const r = as(uid, sql);
  assert.equal(r.status, 0, `${sql}\n${r.stderr}`);
  return JSON.parse(r.stdout.trim());
}
const rows = (uid, call) => read(uid, `SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM ${call} x;`);
const byField = (f, from = DAY, to = from, uid = USERS.admin) => rows(uid, `public.get_logbook_by_field('${f}', '${from}', '${to}')`);
const byCustomer = (c, from = DAY, to = from, uid = USERS.admin) => rows(uid, `public.get_logbook_by_customer('${c}', '${from}', '${to}')`);
const byApplicator = (a, from = DAY, to = from, uid = USERS.admin) => rows(uid, `public.get_logbook_by_applicator('${a}', '${from}', '${to}')`);
const faa = (from = DAY, to = from, uid = USERS.admin) => rows(uid, `public.get_logbook_faa('${from}', '${to}')`);
const dashboard = (f, uid = USERS.admin) => read(uid, `SELECT public.get_field_dashboard('${f}', ${SEASON});`);
const summary = (d) => [d.season_summary.total_applications, d.season_summary.total_acres_treated, d.season_summary.distinct_products];

let n = 0;
/**
 * Files one application record through the real complete_job. `fields`: [[field, acres sprayed, acres planned]]. With
 * `office`, no sprayed acres are sent, as the job page's Complete button does. Returns the record id.
 */
function completeJob(day, customer, fields, { products = [PROD], office = false } = {}) {
  n += 1;
  const job = id(`d${n}`);
  seed(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, applicator_id, vehicle_id, season, total_acres, stock_path)
      VALUES ('${job}', 'LOGBOOK-J${n}', '${customer}', '${day}', 'in_progress', '${USERS.admin}', '${USERS.applicator}', '${PLANE}', ${SEASON}, ${fields.length * 50}, 'at_completion');
    ${fields.map(([f, , planned = 50], i) => `INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${f}', ${planned}, ${i + 1});`).join('\n')}
    ${products.map((p, i) => `INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order)
      VALUES ('${job}', '${p}', ${fields.length * 50}, 'Gal', 1, 'Gal', 1500, 500, ${i + 1});`).join('\n')}`);
  const info = JSON.stringify({
    actual_start_time: `${day}T12:00:00-06:00`, actual_gallons_applied: 750, wind_speed: 5, wind_direction: 'N', temperature: 60, humidity: 50,
    ...(office ? {} : { field_acres: fields.map(([field_id, acres_applied]) => ({ field_id, acres_applied })) }),
  });
  const r = as(USERS.admin, `SELECT public.complete_job('${job}', '${info}'::jsonb, '${USERS.admin}', 'logbook-${n}');`);
  assert.equal(r.status, 0, r.stderr);
  return scalar(`SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id = '${job}';`);
}

/** A stored record as an earlier writer left it: one header and its field rows ([] for a record from before field rows). */
function storedRecord(day, customer, field, total, fieldRows) {
  n += 1;
  const rec = id(`a${n}0`);
  seed(`INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, applicator_id, vehicle_id,
        application_date, product_data, total_acres, total_volume, total_volume_unit, season, created_by)
      VALUES ('${rec}', 'LOGBOOK-R${n}', 'blend_ticket', gen_random_uuid(), '${customer}', '${field}', '${USERS.applicator}', '${PLANE}', '${day}',
        '[{"product_name":"[PROVER] Alpha","quantity":10,"unit":"Gal"}]', ${total}, 500, 'gal', ${SEASON}, '${USERS.admin}');
    ${fieldRows.map(([f, a], i) => `INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES ('${rec}', '${f}', ${a}, ${i + 1});`).join('\n')}`);
  return rec;
}

/**
 * Files one application record from an approved blend ticket through the real function. `fields`: [[field, planned acres or
 * null, actual acres or null]]. Returns the record id and the ticket id.
 */
function fileTicket(day, customer, total, fields) {
  n += 1;
  const ticket = id(`b${n}0`);
  seed(`INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, ticket_date, status, review_status, customer_id, applicator_id, vehicle_id, total_acres, source)
      VALUES ('${ticket}', 'LOGBOOK-T${n}', '${USERS.admin}', '${day}', 'completed', 'approved', '${customer}', '${USERS.applicator}', '${PLANE}', ${total}, 'manual');
    ${fields.map(([f, planned, actual = null], i) => `INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, planned_acres, actual_acres, sort_order) VALUES ('${ticket}', '${f}', ${planned}, ${actual}, ${i + 1});`).join('\n')}`);
  const r = as(USERS.admin, `SELECT public.create_application_record_from_blend_ticket('${ticket}', '${USERS.admin}', 'logbook-t${n}');`);
  assert.equal(r.status, 0, r.stderr);
  return [scalar(`SELECT id FROM public.application_records WHERE source_type = 'blend_ticket' AND source_id = '${ticket}';`), ticket];
}

/** Definition, settings, owner and grants of the five functions, as stored. */
const functions = () => scalar(`SELECT jsonb_object_agg(p.oid::regprocedure::text, jsonb_build_array(md5(replace(p.prosrc, chr(13), '')), p.prosecdef,
      p.provolatile, p.proconfig, pg_get_function_result(p.oid), p.proowner::regrole::text, p.proacl::text,
      p.procost, p.prorows, p.proparallel, p.proisstrict, p.proleakproof))::text
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('get_logbook_by_field', 'get_logbook_by_customer', 'get_logbook_by_applicator', 'get_logbook_faa', 'get_field_dashboard');`);
/** The same without the body, so before and after must match exactly. */
const contracts = () => Object.fromEntries(Object.entries(JSON.parse(functions())).map(([k, v]) => [k, v.slice(1)]));

/** Every answer that must not change: one-field records, the unknown-total record and the old record. */
const unchanged = () => ({
  fields: [ONE, TICKET, OLD].map((f) => [byField(f, ONE_DAY), dashboard(f)]),
  customer: byCustomer(FARM_ONE, ONE_DAY),
  applicator: byApplicator(USERS.applicator, ONE_DAY),
  faa: faa(ONE_DAY),
});

const CALLS = {
  field: `SELECT count(*) FROM public.get_logbook_by_field('${SOUTH}', '${DAY}', '${DAY}');`,
  customer: `SELECT count(*) FROM public.get_logbook_by_customer('${FARM}', '${DAY}', '${DAY}');`,
  applicator: `SELECT count(*) FROM public.get_logbook_by_applicator('${USERS.applicator}', '${DAY}', '${DAY}');`,
  faa: `SELECT count(*) FROM public.get_logbook_faa('${DAY}', '${DAY}');`,
  dashboard: `SELECT public.get_field_dashboard('${SOUTH}', ${SEASON}) IS NOT NULL;`,
};
/** What each kind of caller gets from each function: "ok" or the refusal. */
function access() {
  const answer = (r) => (r.status === 0 ? 'ok' : /ERROR:\s*([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr);
  const out = {};
  for (const [name, sql] of Object.entries(CALLS)) {
    for (const role of ['admin', 'rep', 'driver', 'applicator']) out[`${name}/${role}`] = answer(as(USERS[role], sql));
    out[`${name}/signed out`] = answer(run(`BEGIN; SET LOCAL ROLE anon; ${sql} COMMIT;`));
    seed(`UPDATE public.profiles SET denied_pages = ARRAY['reports'] WHERE id = '${USERS.rep}';`);
    out[`${name}/rep with Reports hidden`] = answer(as(USERS.rep, sql));
    seed(`UPDATE public.profiles SET denied_pages = '{}', role = 'office' WHERE id = '${USERS.rep}';`);
    out[`${name}/office`] = answer(as(USERS.rep, sql));
    seed(`UPDATE public.profiles SET role = 'sales_rep', is_active = false WHERE id = '${USERS.rep}';`);
    out[`${name}/inactive rep`] = answer(as(USERS.rep, sql));
    seed(`UPDATE public.profiles SET is_active = true WHERE id = '${USERS.rep}';`);
  }
  return out;
}

export function prove() {
  seed(`DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (unit, factor_oz, unit_type, notes) VALUES ('Gal', 128, 'liquid', '1 gallon');
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${FARM}', '[PROVER] Logbook Farm', 1, true), ('${FARM_ONE}', '[PROVER] One-field Farm', 1, true);
    INSERT INTO public.fields (id, customer_id, field_name, legal_description, county, state, total_acres, is_active) VALUES
      ('${NORTH}', '${FARM}', 'North', 'NE 1/4 Sec 4', 'Adams', 'IN', 100, true), ('${SOUTH}', '${FARM}', 'South', NULL, 'Wells', 'IN', 100, true),
      ('${WEST}', '${FARM}', 'West', 'SW 1/4 Sec 9', 'Adams', 'IN', 100, true), ('${ONE}', '${FARM_ONE}', 'Lone', 'SE 1/4 Sec 1', 'Adams', 'IN', 100, true),
      ('${TICKET}', '${FARM_ONE}', 'Ticketed', NULL, NULL, NULL, 160, true), ('${OLD}', '${FARM_ONE}', 'Olden', 'NW 1/4 Sec 2', 'Wells', 'IN', 100, true);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, category, status, registration) VALUES ('${PLANE}', '[PROVER] Plane', 'air', 'spray', 'active', 'N1PROVE');
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit, rate_per_acre,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
      ('${PROD}', '[PROVER] Alpha', 'LB-1', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 5, 15, 15, 15, 1, true),
      ('${PROD2}', '[PROVER] Beta', 'LB-2', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 5, 15, 15, 15, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${PROD}', 'Main Warehouse', 'Gal', 9000, 0, 0), ('${PROD2}', 'Main Warehouse', 'Gal', 9000, 0, 0);
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('auto_draft_invoice_on_job_completion', 'false')
      ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;`);

  // One job, three fields, 40 + 25.5 + 10 acres; and one whose FIRST field got nothing.
  const three = completeJob(DAY, FARM, [[NORTH, 40], [SOUTH, 25.5], [WEST, 10]], { products: [PROD, PROD2] });
  const firstSkipped = completeJob(ZERO_DAY, FARM, [[NORTH, 0], [SOUTH, 20], [WEST, 15]]);
  // A blend ticket whose second field's acres were never known (stored as 0).
  const unknownAcres = storedRecord(UNKNOWN_DAY, FARM, SOUTH, 12, [[SOUTH, 12], [WEST, 0]]);
  // A job saved with North's acres left blank (stored as 0) and completed from the job page: North was sprayed too.
  const blankPlan = completeJob(BLANK_DAY, FARM, [[NORTH, null, 0], [SOUTH, null, 50]], { office: true });
  // An 80-acre ticket: 80 entered for North, nothing for South, whose whole 100 acres are filed.
  const [halfTicket, halfTicketId] = fileTicket(TICKET_DAY, FARM, 80, [[NORTH, 80], [SOUTH, null]]);
  assert.equal(scalar(`SELECT string_agg(acres::float8::text, ',' ORDER BY sort_order) FROM public.application_record_fields WHERE application_record_id = '${halfTicket}';`), '80,100');
  // One-field records: a completed job, a ticket of 80 acres whose row fell back to the 160-acre field, and one with no rows.
  const moved = completeJob(ONE_DAY, FARM_ONE, [[ONE, 33]]);
  storedRecord(ONE_DAY, FARM_ONE, TICKET, 80, [[TICKET, 160]]);
  storedRecord(ONE_DAY, FARM_ONE, OLD, 22, []);

  const brief = (list) => list.map((r) => [r.record_id ?? r.id, r.total_acres]);

  // BEFORE: the bug.
  assert.deepEqual(brief(byField(NORTH)), [[three, 75.5]], 'before: the first field shows the whole job');
  assert.deepEqual([byField(SOUTH), byField(WEST)], [[], []], 'before: the other fields show nothing');
  assert.deepEqual(summary(dashboard(WEST)), [0, 0, 0], 'before: the third field looks untreated');
  assert.equal(byCustomer(FARM)[0].field_name, 'North', 'before: only the first field is named');
  assert.deepEqual(brief(byField(NORTH, ZERO_DAY)), [[firstSkipped, 35]], 'before: a field recorded with 0 acres shows 35');
  console.log('[before] 3 fields sprayed 40 / 25.5 / 10: North shows 75.5 acres, South and West show nothing (the bug)');
  assert.match(run(SMOKE).stderr, /SMOKE_FAIL: \(a\) By Field, field 1/, 'the smoke chain fails before the migration');
  const [original, contractsBefore, accessBefore, unchangedBefore] = [functions(), contracts(), access(), unchanged()];
  const wholeBefore = byCustomer(FARM)[0];

  // The migration refuses over a changed body and outside a transaction, and changes nothing.
  psql(`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.get_logbook_faa(date,date)'::regprocedure), 'KI-119', 'KI-119 edited'); END $x$;`);
  const edited = functions();
  const drift = applyAsOneMessage(MIGRATION, { allowFailure: true });
  assert.match(drift.stderr, /LOGBOOK_MULTI_FIELD_PREFLIGHT: .*get_logbook_faa/);
  assert.equal(functions(), edited, 'a refused run changes nothing');
  psql(`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.get_logbook_faa(date,date)'::regprocedure), 'KI-119 edited', 'KI-119'); END $x$;`);
  assert.equal(functions(), original);
  const loose = run(readFileSync(MIGRATION, 'utf8').replaceAll('\r\n', '\n'));
  assert.match(loose.stderr, /LOGBOOK_MULTI_FIELD_NOT_IN_TRANSACTION/);
  assert.equal(functions(), original);

  applyAsOneMessage(MIGRATION);
  assert.deepEqual(contracts(), contractsBefore, 'inputs, columns, security mode, search_path, owner and grants are as they were');
  assert.match(run(`BEGIN;\n${readFileSync(MIGRATION, 'utf8')}\nCOMMIT;`).stderr, /LOGBOOK_MULTI_FIELD_PREFLIGHT/, 'a second run refuses');

  // AFTER: every sprayed field shows the job once, with its own acres.
  for (const [field, acres] of [[NORTH, 40], [SOUTH, 25.5], [WEST, 10]]) {
    for (const uid of [USERS.admin, USERS.rep]) {
      const list = byField(field, DAY, DAY, uid);
      assert.deepEqual(brief(list), [[three, acres]]);
      const { field_name, field_legal_description, total_acres, ...rest } = list[0];
      assert.equal(field_name, NAMES[field]);
      assert.equal(field_legal_description, { [NORTH]: 'NE 1/4 Sec 4', [SOUTH]: null, [WEST]: 'SW 1/4 Sec 9' }[field]);
      const { field_name: a, field_legal_description: b, total_acres: c, ...restBefore } = wholeBefore;
      assert.deepEqual(rest, restBefore, `everything but the field and its acres is the record as filed (was ${a} ${b} ${c})`);
    }
  }
  console.log('[after] North 40, South 25.5, West 10 acres, one row each (admin and rep)');

  // The dashboard lists the same records with the same acres, and its season figures add up to them.
  const expected = {
    [NORTH]: [[halfTicket, 80], [blankPlan, 0], [firstSkipped, 0], [three, 40]],
    [SOUTH]: [[halfTicket, null], [blankPlan, 50], [unknownAcres, 12], [firstSkipped, 20], [three, 25.5]],
    [WEST]: [[unknownAcres, 0], [firstSkipped, 15], [three, 10]],
  };
  for (const [field, list] of Object.entries(expected)) {
    const d = dashboard(field);
    assert.deepEqual(brief(d.application_records), list);
    assert.deepEqual(brief(byField(field, DAY, TICKET_DAY)), list, 'the logbook and the dashboard agree');
    assert.deepEqual(summary(d), [list.length, list.reduce((s, [, a]) => s + a, 0), 2]);
  }
  console.log('[after] dashboards match the logbooks; a field recorded with 0 acres shows 0, never the whole job');

  assert.match(as(USERS.admin, `UPDATE public.blend_ticket_fields SET planned_acres = 30 WHERE blend_ticket_id = '${halfTicketId}' AND field_id = '${SOUTH}';`).stderr,
    /BLEND_TICKET_DOWNSTREAM_FIELDS_LOCKED/, 'a filed ticket keeps the acres it was filed with');
  assert.equal(byCustomer(FARM, TICKET_DAY)[0].total_acres, 80);
  console.log('[after] a ticket field nobody entered acres for shows no acres, not its whole 100; the ticket field list is locked once filed');

  // The other logbooks: one row, the whole total, every sprayed field named.
  for (const list of [byCustomer(FARM), byApplicator(USERS.applicator), faa(), byCustomer(FARM, DAY, DAY, USERS.rep)]) {
    assert.deepEqual(brief(list), [[three, 75.5]]);
    assert.equal(list[0].field_name, 'North, South, West');
    assert.equal(list[0].field_legal_description, 'North: NE 1/4 Sec 4; West: SW 1/4 Sec 9');
  }
  assert.deepEqual([faa()[0].field_county, faa()[0].field_state], ['Adams IN, Wells IN', null], 'several counties: each carries its state');
  seed(`UPDATE public.fields SET county = 'Paulding', state = 'OH' WHERE id = '${WEST}';`);
  assert.deepEqual([faa()[0].field_county, faa()[0].field_state], ['Adams IN, Paulding OH, Wells IN', null], 'two states: each county carries its own');
  seed(`UPDATE public.fields SET state = ' ' WHERE id = '${WEST}';`);
  assert.deepEqual([faa()[0].field_county, faa()[0].field_state], ['Adams IN, Paulding, Wells IN', null], 'a field with no state is not given another field\'s');
  seed(`UPDATE public.fields SET county = NULL, state = 'OH' WHERE id = '${WEST}';`);
  assert.deepEqual([faa()[0].field_county, faa()[0].field_state], ['Adams IN, OH, Wells IN', null], 'a state with no county is still listed');
  seed(`UPDATE public.fields SET county = NULL, state = 'IL' WHERE id IN ('${NORTH}', '${SOUTH}', '${WEST}');`);
  assert.deepEqual([faa()[0].field_county, faa()[0].field_state], ['IL', null], 'no county anywhere: the state still shows');
  seed(`UPDATE public.fields SET county = 'Adams', state = 'IN' WHERE id IN ('${NORTH}', '${SOUTH}', '${WEST}');`);
  assert.deepEqual([faa()[0].field_county, faa()[0].field_state], ['Adams', 'IN'], 'one county and state: two columns, as before');
  seed(`UPDATE public.fields SET county = 'Wells' WHERE id = '${SOUTH}';`);
  seed(`UPDATE public.fields SET county = 'Adams', state = 'IN' WHERE id = '${WEST}';`);
  assert.equal(byCustomer(FARM, ZERO_DAY)[0].field_name, 'North (0 acres), South, West');
  assert.equal(byCustomer(FARM, UNKNOWN_DAY)[0].field_name, 'South, West (0 acres)');
  assert.equal(byCustomer(FARM, BLANK_DAY)[0].field_name, 'North (0 acres), South');
  assert.equal(byCustomer(FARM, DAY, BLANK_DAY).length, 4, 'one row per record');
  console.log('[after] customer, applicator and FAA logbooks: one row, 75.5 acres, "North, South, West"');

  assert.deepEqual(unchanged(), unchangedBefore, 'one-field and old records read exactly as before');
  assert.deepEqual(unchangedBefore.fields.map(([l]) => l.map((r) => r.total_acres)), [[33], [80], [22]]);
  console.log('[after] one-field job 33, ticket total 80, old record with no field rows 22: identical before and after');

  assert.deepEqual(access(), accessBefore, 'every caller gets the same answer or refusal as before');
  assert.deepEqual(Object.entries(accessBefore).filter(([, v]) => v === 'ok').map(([k]) => k).sort(), [
    ...Object.keys(CALLS).flatMap((c) => [`${c}/admin`, `${c}/rep`]), 'dashboard/rep with Reports hidden'].sort());
  console.log('[access] admin and rep read; a rep with Reports hidden (logbooks), office, inactive, driver, applicator and signed out are refused as before');

  assert.match(run(SMOKE).stderr, /SMOKE_PASS_ROLLBACK/);
  console.log('[smoke] smoke-logbook-multi-field.sql: failed before, passes after');

  // A record under correction carries the mark on every field.
  seed(`UPDATE public.application_records SET being_corrected = true WHERE id = '${three}';`);
  for (const f of [NORTH, SOUTH, WEST]) {
    assert.equal(byField(f)[0].being_corrected, true);
    assert.equal(dashboard(f).application_records.find((r) => r.id === three).being_corrected, true);
  }
  seed(`UPDATE public.application_records SET being_corrected = false WHERE id = '${three}';`);

  // A correction that moves a one-field record to another field; then an admin reverses the two-field ticket.
  seed(`UPDATE public.application_records SET field_id = '${NORTH}' WHERE id = '${moved}';
    UPDATE public.application_record_fields SET field_id = '${NORTH}' WHERE application_record_id = '${moved}';`);
  assert.deepEqual([byField(ONE, ONE_DAY), brief(byField(NORTH, ONE_DAY))], [[], [[moved, 33]]]);
  seed(`UPDATE public.application_records SET field_id = '${ONE}' WHERE id = '${moved}';
    UPDATE public.application_record_fields SET field_id = '${ONE}' WHERE application_record_id = '${moved}';`);
  const reversed = as(USERS.admin, `SELECT public.reverse_application_record('${unknownAcres}', 'logbook-reverse');`);
  assert.equal(reversed.status, 0, reversed.stderr);
  for (const f of [SOUTH, WEST]) assert.deepEqual(byField(f, UNKNOWN_DAY), []);
  assert.deepEqual(summary(dashboard(WEST)), [2, 25, 2]);
  console.log('[after] a moved record follows its field; a reversed record leaves every field');

  // Undo: the five functions are exactly the originals again, and the reverse refuses a second run.
  const reverse = readFileSync(REVERSE, 'utf8');
  psql(`ALTER FUNCTION public.get_field_dashboard(uuid, integer) SECURITY INVOKER;`);
  const hardened = functions();
  assert.match(run(reverse).stderr, /LOGBOOK_MULTI_FIELD_REVERSE: .*get_field_dashboard.* has settings changed since/);
  assert.equal(functions(), hardened, 'a refused undo changes nothing');
  psql(`ALTER FUNCTION public.get_field_dashboard(uuid, integer) SECURITY DEFINER;`);
  const undone = run(reverse);
  assert.equal(undone.status, 0, undone.stderr);
  assert.equal(functions(), original, 'bodies, settings, owner and grants are the originals');
  assert.deepEqual(brief(byField(NORTH)), [[three, 75.5]]);
  assert.match(run(reverse).stderr, /LOGBOOK_MULTI_FIELD_REVERSE: .* is not the 20270503140000 body/);
  console.log('[undo] the reverse restores all five functions exactly');
  console.log('LOGBOOK_MULTI_FIELD_PROOF_PASS');
}

if (process.argv[1]?.endsWith('prove-logbook-multi-field-real-schema.mjs')) {
  try {
    buildContainer({ stopBefore: CANDIDATE });
    seedUsers();
    prove();
  } finally {
    removeContainer();
  }
}
