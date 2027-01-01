#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270506180000_lot_trace_marks_zero_fields.
 * Contract: docs/plans/2027-01-01-lot-trace-fields-CONTRACT.md.
 *
 *   node scripts/smoke/prove-lot-trace-marks-zero-fields-real-schema.mjs
 *
 * Builds the production baseline and every earlier migration in its own network-disabled container, finishes invented jobs with the app's
 * own functions, and reads Lot Trace before the apply, after it, after the undo and after applying it again. Then who may read it, what the
 * apply and the undo refuse, and how long a search takes beside the earlier body. KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-lot-trace-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const STEM = '20270506180000_lot_trace_marks_zero_fields';
const TRACE = 'public.get_lot_application_trace(text)';
const { admin: ADMIN, applicator: APP, rep: REP, driver: DRIVER } = USERS;
const TAG = randomUUID().slice(0, 8);
const say = (text) => console.log(text);
const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
/** Fixtures, written past the triggers. */
const seedSql = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const tail = (r) => (/LOT_TRACE_FIELDS_(?:PREFLIGHT|POSTFLIGHT|REVERSE): ([^\n]*)/.exec(r.stderr)?.[1] ?? /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => { const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }); return r.status === 0 ? 'applied' : tail(r); };
const runFile = (name) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n'), allowFailure: true }); return r.status === 0 ? 'done' : tail(r); };
const undo = () => runFile('lot-trace-marks-zero-fields-reverse.sql');
const smoke = () => runFile('smoke-lot-trace-marks-zero-fields.sql');
/** Body, mode, settings, owner, grants, arguments and columns of Lot Trace and the helper it calls. */
const functions = () => scalar(`SELECT string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proconfig, p.proowner::regrole, (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a),
    pg_get_function_arguments(p.oid), md5(pg_get_function_result(p.oid))), ' / ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('get_lot_application_trace', '_field_trace_name');`);
const TABLES = ['application_records', 'application_record_fields', 'application_record_lots', 'application_record_history', 'fields', 'customers', 'jobs', 'job_fields', 'invoices', 'invoice_items', 'inventory', 'inventory_transactions'];
const data = () => TABLES.map((t) => scalar(`SELECT md5(COALESCE(string_agg(x::text, ',' ORDER BY x.id), '')) FROM public.${t} x;`)).join(' ');
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const call = (uid, expression) => JSON.parse(ok(attempt(uid, `${asUser(`r := to_jsonb(${expression});`)} v := r::text;`, { commit: true })));
const rows = (uid, from) => JSON.parse(ok(attempt(uid, `${asUser(`SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) INTO r FROM ${from} x;`)} v := r::text;`)));
const ago = (days) => scalar(`SELECT (now() AT TIME ZONE 'America/Chicago')::date - ${days};`);

const PRODUCT = randomUUID();
const farm = (name) => { const id = randomUUID(); seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${id}', ${q(name)}, 1, true);`); return id; };
const field = (owner, name, acres = 80) => { const id = randomUUID(); seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ('${id}', '${owner}', ${q(name)}, ${acres}, true, 'IA');`); return id; };
let made = 0;
/** The record Complete Job files for an ordinary job. list: [field, acres sprayed]; null = its planned acres were left blank (saved as 0), and the job is finished without typing any acres. */
function filed(customer, list) {
  made += 1;
  const id = randomUUID();
  seedSql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path) VALUES ('${id}', 'LTF-${TAG}-${made}', '${customer}', '${ago(90)}', 'in_progress', '${ADMIN}', ${list.length * 80}, 'at_completion');
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${list.map(([f, acres], i) => `('${id}', '${f}', ${acres === null ? 0 : 80}, ${i})`).join(', ')};
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied) VALUES ('${id}', '${PRODUCT}', 1, 'Gal', 1501, 503, 0, false);`);
  const typed = list.every(([, a]) => a !== null);
  const acres = JSON.stringify(list.map(([field_id, a]) => ({ field_id, acres_applied: String(a) })));
  call(ADMIN, `public.complete_job('${id}', ${typed ? `jsonb_build_object('sprayed_on', '${ago(90)}', 'field_acres', '${acres}'::jsonb)` : "'{}'::jsonb"}, '${ADMIN}', 'ltf-c-${id}')`);
  return scalar(`SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id = '${id}';`);
}

try {
  buildContainer({ stopBefore: `${STEM}.sql` });
  seedUsers();
  const wasFunctions = functions();
  seedSql(`INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active, epa_registration)
      VALUES ('${PRODUCT}', 'Invented product ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', 5, 15, 15, 15, 1, true, 'EPA-LTF');
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${PRODUCT}', 'Main Warehouse', 'Gal', 100000, 0, 0);`);
  const [MILLER, OLSON] = ['Miller Farm', 'Olson Farm'].map(farm);

  // ── The records, all with one lot ───────────────────────────────────────────────────────────────────────────────
  const LOT = `LOT-${TAG}`;
  const traced = {};
  const trace = (name, record, before, after = before) => {
    seedSql(`INSERT INTO public.application_record_lots (application_record_id, product_id, lot_number, quantity_from_lot, unit) VALUES ('${record}', '${PRODUCT}', '${LOT}', 1, 'Gal');`);
    traced[record] = { name, before, after };
  };
  const [E1, E2, WEST, SOUTH] = [field(MILLER, 'North Eighty'), field(OLSON, 'north eighty '), field(MILLER, 'West'), field(MILLER, 'South Forty')];
  trace('a field filed at 0 acres', filed(MILLER, [[SOUTH, 0], [WEST, 25]]), 'South Forty, West', 'South Forty (0 ac), West');
  trace('a field whose acres were left blank', filed(MILLER, [[WEST, 25], [SOUTH, null]]), 'West, South Forty', 'West, South Forty (0 ac)');
  trace('two farms, one name', filed(MILLER, [[E1, 30], [E2, 20], [WEST, 10]]), 'North Eighty, north eighty , West', 'North Eighty (Miller Farm), north eighty (Olson Farm), West');
  trace('two farms, one name, one of them at 0', filed(MILLER, [[E1, 0], [E2, 25]]), 'North Eighty, north eighty ', 'North Eighty (Miller Farm) (0 ac), north eighty (Olson Farm)');
  trace('one field', filed(MILLER, [[WEST, 25]]), 'West');
  trace("one field of a name another farm's field has too", filed(MILLER, [[E1, 25]]), 'North Eighty');
  const [T1, T2] = [field(MILLER, 'Home'), field(MILLER, 'Home')];
  seedSql(`UPDATE public.fields SET created_at = now() - interval '2 days' WHERE id = '${T1}';`);
  // Alike in every detail: it says so, and gives no number that a later job could move.
  const HOME1 = 'Home (IA, 80 ac field, another field has the same name and details)', HOME2 = HOME1;
  trace('two of one farm', filed(MILLER, [[T1, 30], [T2, 20]]), 'Home, Home', `${HOME1}, ${HOME2}`);
  trace('one field whose owner has another of its name', filed(MILLER, [[T1, 30]]), 'Home', HOME1);
  trace('two of one farm, one of them at 0', filed(MILLER, [[T1, 30], [T2, 0]]), 'Home, Home', `${HOME1}, ${HOME2} (0 ac)`);
  // Every detail Field Setup can hold, in the order and words of a tank job's record; and a twin that holds fewer.
  const [POND1, POND2] = [field(MILLER, 'Pond', 40), field(MILLER, ' pond', 42)];
  seedSql(`UPDATE public.fields SET legal_description = 'NE 1/4 Sec 9', fsa_farm_number = '12', fsa_tract_number = '3', fsa_field_number = '4', county = 'Lake' WHERE id = '${POND1}';`);
  const PONDS = [POND1, POND2].map((f) => scalar(`SELECT public._field_trace_name('${f}', NULL, '${MILLER}');`));
  assert.deepEqual(PONDS, ['Pond (NE 1/4 Sec 9, FSA farm 12, tract 3, field 4, Lake County, IA, 40 ac field)', 'pond (IA, 42 ac field)']);
  trace('two of one farm with other details', filed(MILLER, [[POND1, 30], [POND2, 20]]), 'Pond,  pond', PONDS.join(', '));
  // A blend ticket's record, filed by the app's own function; its third field has 0 typed as its acres.
  const plane = randomUUID(), ticket = randomUUID();
  seedSql(`INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, category, status, registration) VALUES ('${plane}', 'Plane ${TAG}', 'air', 'spray', 'active', 'N1LTF');
    INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, ticket_date, status, review_status, customer_id, applicator_id, vehicle_id, total_acres, source)
      VALUES ('${ticket}', 'LTF-T-${TAG}', '${ADMIN}', '${ago(60)}', 'completed', 'approved', '${MILLER}', '${APP}', '${plane}', 50, 'manual');
    INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, planned_acres, actual_acres, sort_order)
      VALUES ('${ticket}', '${E1}', 30, 30, 1), ('${ticket}', '${E2}', 20, 20, 2), ('${ticket}', '${SOUTH}', 80, 0, 3);`);
  call(ADMIN, `public.create_application_record_from_blend_ticket('${ticket}', '${ADMIN}', 'ltf-t-${ticket}')`);
  trace('a blend ticket', scalar(`SELECT id FROM public.application_records WHERE source_type = 'blend_ticket' AND source_id = '${ticket}';`),
    'North Eighty, north eighty , South Forty', 'North Eighty (Miller Farm), north eighty (Olson Farm), South Forty (0 ac)');
  const old = (list) => { const id = randomUUID(); seedSql(`INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, application_date, total_acres)
      VALUES ('${id}', 'LTF-${id.slice(0, 8)}', 'job', gen_random_uuid(), '${MILLER}', '${SOUTH}', '${ago(300)}', 0);
    ${list.length ? `INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES ${list.map((f, i) => `('${id}', '${f}', 0, ${i})`).join(', ')};` : ''}`); return id; };
  trace('an older record, every field at 0', old([SOUTH, WEST]), 'South Forty, West', 'South Forty (0 ac), West (0 ac)');
  // Both fields in the same place of the record's order, the later name written first.
  const tied = old([WEST, SOUTH]);
  seedSql(`UPDATE public.application_record_fields SET sort_order = 0, acres = 5 WHERE application_record_id = '${tied}';`);
  trace('two fields with the same place in the order', tied, null, 'South Forty, West');
  trace('a record of one field, at 0', old([SOUTH]), 'South Forty');
  trace('an older record with no list of fields', old([]), 'South Forty');
  // A closed tank job's record, and a lot a correction cleared from one: both by the rule they had.
  const tankTwin = [field(MILLER, 'Creek', 10), field(MILLER, 'Creek', 12)];
  const tankRecord = randomUUID(), archived = randomUUID();
  seedSql(`INSERT INTO public.application_records (id, record_number, source_type, source_id, job_applied_record_id, customer_id, field_id, application_date, total_acres)
      VALUES ('${tankRecord}', 'LTF-${tankRecord.slice(0, 8)}', 'job', gen_random_uuid(), gen_random_uuid(), '${MILLER}', '${tankTwin[0]}', '${ago(3)}', 10);
    INSERT INTO public.application_record_fields (application_record_id, field_id, acres) VALUES ('${tankRecord}', '${tankTwin[0]}', 10);
    INSERT INTO public.application_record_history (application_record_id, job_id, correction_id, action, record, fields, lots, archived_by)
      SELECT '${archived}', gen_random_uuid(), gen_random_uuid(), 'updated', to_jsonb(ar) || jsonb_build_object('id', '${archived}', 'job_applied_record_id', gen_random_uuid()),
        jsonb_build_array(jsonb_build_object('field_id', '${tankTwin[1]}', 'field_name', 'Creek', 'sort_order', 0)), jsonb_build_array(jsonb_build_object('product_id', '${PRODUCT}', 'lot_number', '${LOT}')), '${ADMIN}'
        FROM public.application_records ar WHERE ar.id = '${tankRecord}';`);
  trace('a tank job', tankRecord, 'Creek (IA, 10 ac field)');
  traced[archived] = { name: 'a lot a correction cleared', before: 'Creek (IA, 12 ac field)', after: 'Creek (IA, 12 ac field)' };
  const found = (uid = ADMIN) => rows(uid, `public.get_lot_application_trace(${q(LOT.toLowerCase())})`);
  const check = (at) => { const list = found(); assert.equal(list.length, Object.keys(traced).length);
    for (const r of list) { const t = traced[r.application_record_id]; // null: either order before
      if (t[at] === null) assert.ok(['South Forty, West', 'West, South Forty'].includes(r.field_names), r.field_names); else assert.equal(r.field_names, t[at], `${at}: ${t.name}`); }
    return list; };
  const besides = (list) => list.map(({ field_names: _, ...rest }) => rest);

  // ── A season on file, for the time a search takes ───────────────────────────────────────────────────────────────
  // 300 farms with ten fields each, 4,000 ordinary records of three fields (every tenth field at 0) and 400 tank records of one.
  // 4,000 corrections on file, one per ordinary record: telling same-named fields apart reads that history.
  // Three lots: 400 records of fields whose names do not repeat, 400 where a farm has two fields of the name, and 400 tank records.
  seedSql(`CREATE TEMP TABLE bigc AS SELECT gen_random_uuid() AS id, n FROM generate_series(0, 299) n;
    CREATE TEMP TABLE bigf AS SELECT gen_random_uuid() AS id, c.id AS customer_id, c.n, k FROM bigc c, generate_series(0, 9) k;
    CREATE TEMP TABLE bigr AS SELECT gen_random_uuid() AS id, c.id AS customer_id, s.n, s.n % 300 AS farm FROM generate_series(0, 4399) s(n) JOIN bigc c ON c.n = s.n % 300;
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) SELECT id, 'Big farm ' || n, 1, true FROM bigc;
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, state) SELECT id, customer_id, CASE WHEN k < 2 THEN 'Home' ELSE 'Field ' || k END, 80, 'IA' FROM bigf;
    INSERT INTO public.application_records (id, record_number, source_type, source_id, job_applied_record_id, customer_id, application_date, total_acres)
      SELECT id, 'LTB-${TAG}-' || n, 'job', gen_random_uuid(), CASE WHEN n >= 4000 THEN gen_random_uuid() END, customer_id, date '2026-03-01' + n % 200, 240 FROM bigr;
    INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order)
      SELECT r.id, f.id, CASE WHEN (r.n + f.k) % 10 = 0 THEN 0 ELSE 80 END, f.k FROM bigr r JOIN bigf f ON f.customer_id = r.customer_id
       AND CASE WHEN r.n >= 4000 THEN f.k = 0 WHEN r.n % 10 = 0 THEN f.k IN (0, 1, 2) ELSE f.k IN (3, 4, 5) END;
    INSERT INTO public.application_record_lots (application_record_id, product_id, lot_number)
      SELECT id, '${PRODUCT}'::uuid, '${LOT}-' || CASE WHEN n >= 4000 THEN 'tank' WHEN n % 10 = 0 THEN 'twins' WHEN n % 10 = 1 THEN 'plain' ELSE 'other' || n END FROM bigr;
    INSERT INTO public.application_record_history (application_record_id, job_id, correction_id, action, record, fields, lots, archived_by)
      SELECT r.id, gen_random_uuid(), gen_random_uuid(), 'updated', to_jsonb(ar), (SELECT jsonb_agg(jsonb_build_object('field_id', f.field_id, 'field_name', 'Field', 'acres', f.acres, 'sort_order', f.sort_order)) FROM public.application_record_fields f WHERE f.application_record_id = r.id),
        jsonb_build_array(jsonb_build_object('product_id', '${PRODUCT}', 'lot_number', 'corrected ' || r.n)), '${ADMIN}'
        FROM bigr r JOIN public.application_records ar ON ar.id = r.id WHERE r.n < 4000;`);
  psql('ANALYZE;');
  /** The middle of five searches, in milliseconds, timed inside the database as a signed-in admin. */
  const timed = (lot) => Number(ok(attempt(ADMIN, `SET LOCAL ROLE authenticated;
      r := '[]';
      FOR i IN 1..6 LOOP t := clock_timestamp()::text; SELECT count(*) INTO n FROM public.get_lot_application_trace('${LOT}-${lot}');
        IF n <> 400 THEN RAISE EXCEPTION 'found %', n; END IF;
        IF i > 1 THEN r := r || to_jsonb(extract(epoch FROM clock_timestamp() - t::timestamptz) * 1000); END IF; END LOOP;
      SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ms::numeric))::text INTO v FROM jsonb_array_elements_text(r) ms; RESET ROLE;`)));
  const LOTS = { plain: 'names that do not repeat', twins: 'a farm with two fields of the name', tank: 'tank records' };
  const times = () => Object.fromEntries(Object.keys(LOTS).map((lot) => [lot, timed(lot)]));

  // ── Before, apply, after ────────────────────────────────────────────────────────────────────────────────────────
  assert.match(smoke(), /SMOKE_FAIL: the fields read Shared, Shared, Skipped/);
  assert.match(undo(), /is not in the ledger/);
  const listBefore = check('before'), timesBefore = times();
  say(`[before] ${Object.values(traced).filter((t) => t.before !== t.after).map((t) => `${t.name}: "${t.before ?? 'either order'}"`).join('; ')}`);
  const settled = data();

  /** Each thing the apply and the undo pin, changed one at a time and put back: both must refuse and change nothing. */
  const super_ = { user: 'supabase_admin' };
  const PINS = {
    'another body': [`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('${TRACE}'::regprocedure), 'RETURN QUERY', 'RETURN  QUERY'); END $x$;`, `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('${TRACE}'::regprocedure), 'RETURN  QUERY', 'RETURN QUERY'); END $x$;`],
    'run as the caller': [`ALTER FUNCTION ${TRACE} SECURITY INVOKER;`, `ALTER FUNCTION ${TRACE} SECURITY DEFINER;`],
    'another volatility': [`ALTER FUNCTION ${TRACE} VOLATILE;`, `ALTER FUNCTION ${TRACE} STABLE;`],
    'another setting': [`ALTER FUNCTION ${TRACE} SET statement_timeout = '9s';`, `ALTER FUNCTION ${TRACE} RESET statement_timeout;`],
    'a grant more': [`GRANT EXECUTE ON FUNCTION ${TRACE} TO anon;`, `REVOKE EXECUTE ON FUNCTION ${TRACE} FROM anon;`],
    'a grant less': [`REVOKE EXECUTE ON FUNCTION ${TRACE} FROM service_role;`, `GRANT EXECUTE ON FUNCTION ${TRACE} TO service_role;`],
    'another owner': [`ALTER FUNCTION ${TRACE} OWNER TO supabase_admin;`, `ALTER FUNCTION ${TRACE} OWNER TO postgres;`],
  };
  const refusesEach = (run, words) => { const was = functions();
    for (const [name, [change, back]] of Object.entries(PINS)) {
      psql(change, super_); const changed = functions(); assert.notEqual(changed, was, name);
      assert.match(run(), words, name); assert.equal(functions(), changed, name);
      psql(back, super_); assert.equal(functions(), was, name);
    } };
  refusesEach(apply, /Lot Trace is not the body, mode, owner, setting or grants/);

  assert.equal(apply(), 'applied');
  const nowFunctions = functions();
  assert.match(apply(), /Lot Trace is not the body/);
  const listAfter = check('after'), timesAfter = times();
  assert.deepEqual(besides(listAfter), besides(listBefore));
  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  say(`[after] ${Object.values(traced).map((t) => `${t.name}: "${t.after}"${t.before === t.after ? ' (unchanged)' : ''}`).join('; ')}`);
  say('[after] the same rows in the same order, every other column as before');
  say(`[time] 400 records of 4,400 found with 4,000 corrections on file, in ms before and after: ${Object.entries(LOTS).map(([lot, name]) => `${name} ${timesBefore[lot]} and ${timesAfter[lot]}`).join('; ')}`);
  for (const lot of Object.keys(LOTS)) assert.ok(timesAfter[lot] <= 3 * timesBefore[lot] + 100, `${LOTS[lot]}: ${timesBefore[lot]} ms before, ${timesAfter[lot]} ms after`);

  // ── Who may read it ─────────────────────────────────────────────────────────────────────────────────────────────
  const tryAs = (uid) => attempt(uid, asUser(`PERFORM * FROM public.get_lot_application_trace('${LOT}');`));
  assert.deepEqual(found(REP), listAfter);
  for (const uid of [APP, DRIVER]) assert.match(tryAs(uid), /INSUFFICIENT_ROLE/);
  seedSql(`UPDATE public.profiles SET denied_pages = ARRAY['lot-trace'] WHERE id = '${REP}';`);
  assert.match(tryAs(REP), /PAGE_ACCESS_DENIED/);
  seedSql(`UPDATE public.profiles SET denied_pages = '{}' WHERE id = '${REP}';`);
  assert.match(attempt(ADMIN, `PERFORM set_config('request.jwt.claims', '{}', true); PERFORM set_config('request.jwt.claim.sub', '', true); ${asUser(`PERFORM * FROM public.get_lot_application_trace('${LOT}');`)}`), /AUTH_REQUIRED/);
  assert.match(attempt(ADMIN, `SET LOCAL ROLE anon; PERFORM * FROM public.get_lot_application_trace('${LOT}');`), /^42501\|permission denied/);
  say('[who] an admin and a sales rep read the same; an applicator, a driver, a rep with the page off and a caller who is not signed in are refused');

  // ── The undo ────────────────────────────────────────────────────────────────────────────────────────────────────
  refusesEach(undo, /Lot Trace is not the body, mode, owner, setting or grants/);
  for (const [version, name] of [['29990101000000', '29990101000000_later'], ['20260101000001', '29990101000000_later'], ['29990101000000', '20260101000000_older_file']]) {
    psql(`INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ('${version}', '${name}', ARRAY[]::text[]);`);
    assert.equal(undo(), `later migrations are applied: ${name}. Undo them first, newest first.`);
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${version}';`);
  }
  assert.equal(functions(), nowFunctions);
  say(`[refused] the apply and the undo, each time with ${Object.keys(PINS).join(', ')}; the undo while a later migration is in the ledger, by its name or by when it was applied`);
  assert.equal(undo(), 'done');
  assert.equal(functions(), wasFunctions);
  assert.equal(scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`), '0');
  assert.deepEqual(check('before'), listBefore);
  assert.match(undo(), /is not in the ledger/);
  assert.equal(apply(), 'applied');
  assert.equal(functions(), nowFunctions);
  assert.deepEqual(check('after'), listAfter);
  assert.equal(data(), settled);
  say('[undo] the earlier body is back byte for byte with its owner, settings and grants, its ledger row is gone, and it applies again; no row of records, fields, jobs, invoices or stock changed');
  say('\nLOT_TRACE_MARKS_ZERO_FIELDS_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
