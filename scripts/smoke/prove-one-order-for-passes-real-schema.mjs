#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270507040000_one_order_for_passes.
 * Contract: docs/plans/2027-01-01-one-order-for-passes-CONTRACT.md.
 *
 *   node scripts/smoke/prove-one-order-for-passes-real-schema.mjs
 *
 * Builds the production baseline and every earlier migration in its own network-disabled container, enters invented passes with the app's
 * own functions (two on one field that start in the same minute, in ten combinations), and asks all six functions in each of them (the
 * mixer's list on a second job with the same two passes, written straight to the tables): before the apply, after it, after the undo and after applying it again. Then who may ask, what the apply and the undo
 * refuse, and how long the reads take beside the earlier bodies. The field stock switch is turned on inside the container only.
 * KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-pass-order-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const STEM = '20270507040000_one_order_for_passes';
const CHECKS = 'public._field_job_close_checks(uuid)', CLOSE = 'public.close_field_remaining_acres(uuid,uuid,numeric,text,text)', WORK = 'public.get_field_job_work(uuid)',
  MIXABLE = 'public.get_mixable_jobs()', NOTICE = 'public._job_pre_notice_fields(uuid)', RECORD = 'public.get_field_spray_record(uuid,uuid)';
const { admin: ADMIN, applicator: APP, rep: REP, driver: DRIVER } = USERS;
const TAG = randomUUID().slice(0, 8);
const say = (text) => console.log(text);
const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
/** Fixtures, written past the triggers. */
const seedSql = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const tail = (r) => (/PASS_ORDER_(?:PREFLIGHT|POSTFLIGHT|REVERSE): ([^\n]*)/.exec(r.stderr)?.[1] ?? /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => { const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }); return r.status === 0 ? 'applied' : tail(r); };
const runFile = (name) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n'), allowFailure: true }); return r.status === 0 ? 'done' : tail(r); };
const undo = () => runFile('one-order-for-passes-reverse.sql');
const smoke = () => runFile('smoke-one-order-for-passes.sql');
/** The mixer's list keeps what 20270507000000 gave it: products added at the tank. */
const addedStillListed = () => assert.equal(runFile('smoke-tank-lists-show-added-products.sql'), 'SMOKE_PASS_ROLLBACK');
const NAMES = ['_field_job_close_checks', 'close_field_remaining_acres', 'get_field_job_work', 'get_mixable_jobs', '_job_pre_notice_fields', 'get_field_spray_record', '_field_job_file_records', 'get_job_field_loads'];
/** Body, mode, settings, owner, grants, arguments and columns of the six, and of the two beside them that stay. */
const functions = () => scalar(`SELECT string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.proisstrict, p.proparallel, p.provolatile, p.proconfig, p.proowner::regrole, (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a),
    pg_get_function_arguments(p.oid), md5(pg_get_function_result(p.oid))), ' / ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('${NAMES.join("','")}');`);
const TABLES = ['jobs', 'job_fields', 'job_applied_records', 'job_applied_record_fields', 'field_job_acre_closures', 'application_records', 'application_record_fields', 'field_loads', 'field_load_inputs', 'invoices', 'invoice_items', 'inventory', 'inventory_transactions'];
const data = () => TABLES.map((t) => scalar(`SELECT md5(COALESCE(string_agg(x::text, ',' ORDER BY x.id), '')) FROM public.${t} x;`)).join(' ');
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const ask = (uid, expression, commit = false) => attempt(uid, `${asUser(`r := to_jsonb(${expression});`)} v := r::text;`, { commit });
const call = (uid, expression) => JSON.parse(ok(ask(uid, expression, true)));
const jobsOf = (uid) => JSON.parse(ok(attempt(uid, `${asUser("SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) INTO r FROM public.get_mixable_jobs() x;")} v := r::text;`)));
const code = (raw) => (raw.startsWith('ok|') ? 'closes' : (/[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+/.exec(raw) ?? [raw])[0]);

try {
  buildContainer({ stopBefore: `${STEM}.sql` });
  seedUsers();
  const wasFunctions = functions();
  const PRODUCT = randomUUID(), MILLER = randomUUID();
  seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${MILLER}', 'Miller Farm', 1, true);
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active, epa_registration)
      VALUES ('${PRODUCT}', 'Invented product ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', 5, 15, 15, 15, 1, true, 'EPA-POR');
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${PRODUCT}', 'Main Warehouse', 'Gal', 100000, 0, 0);`);
  const WAREHOUSE = scalar("SELECT id FROM public.warehouses WHERE name = 'Main Warehouse';");
  psql("UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'field_batch_stock_enabled';");
  const DAY = scalar("SELECT (now() AT TIME ZONE 'America/Chicago')::date - 3;");
  const revision = (load) => scalar(`SELECT current_revision_id FROM public.field_loads WHERE id = '${load}';`);

  // ── Tank jobs: two passes on one field, both started at 9:00 ─────────────────────────────────────────────────────
  let made = 0, twins = 0;
  const at = (hour) => `${DAY}T${hour}:00-06:00`;
  /** passes: [acres, acres left, end or null, start, when first saved (now when not given)]; higher: which of the two gets the higher id (ids are random: tried until it is so). */
  function tankJob(passes, higher) {
    for (;;) {
      made += 1;
      const [job, rig, load, spot] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ('${spot}', '${MILLER}', 'Tank ${made}', 10, true, 'IA');`);
      psql(`INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${rig}', 'Rig ${rig.slice(0, 8)}', 'ground', 'active');
        INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, carrier_rate_gpa, created_by, season)
          VALUES ('${job}', 'POR-${TAG}-${made}', '${MILLER}', '${DAY}', 'scheduled', '${APP}', '${rig}', 10, 10, '${ADMIN}', 2026);
        INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${spot}', 10, 0);`);
      seedSql(`INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
        VALUES ('${job}', '${PRODUCT}', 1, 'gal', 0.25, 'gal/ac', false, 500, 1250, 0, 'Main Warehouse');`);
      call(ADMIN, `public.confirm_field_load('${load}'::uuid, '${rig}'::uuid, '[UNDO] Applicator', 200, 100, 100, 'to_tote', ARRAY['${job}'::uuid],
        ${q(JSON.stringify([{ product_id: PRODUCT, amount: 5, unit: 'gal', warehouse_id: WAREHOUSE }]))}::jsonb, 'por-mix-${load}')`);
      const ids = passes.map(([acres, left, end, start = '09:00']) => call(APP, `public.save_field_work_pass('${job}'::uuid, ${q(JSON.stringify({ applicator_id: APP, vehicle_id: rig, field_id: spot, start_at: at(start), end_at: end && at(end),
        carrier_rate_gpa: '10', crew_member_ids: [], rup_values: [], acres_left: left, resume_note: left ? 'the rest later' : null,
        segments: [{ load_id: load, sprayed_revision_id: revision(load), observed_revision_id: revision(load), applied_acres: String(acres) }] }))}::jsonb, NULL, NULL, NULL, 'por-pass-${randomUUID()}')`).record_id);
      if ((ids[0] > ids[1] ? 0 : 1) !== higher) continue;
      for (const id of ids) call(ADMIN, `public.review_field_work_pass('${id}'::uuid, 'kept', 'checked', (SELECT entry_version FROM public.job_applied_records WHERE id = '${id}'), 'por-review-${id}')`);
      passes.forEach(([, , , , saved], i) => saved && seedSql(`UPDATE public.job_applied_records SET created_at = '${at(saved)}' WHERE id = '${ids[i]}';`));
      return { job, spot, ids, twin: twin(passes, higher) };
    }
  }
  /** For the mixer's list: a job with the same two passes, an acre each, and 8 of its 10 acres closed the day before. That closure counts as
   *  long as the latest pass reports no acres left. */
  function twin(passes, higher) {
    twins += 1;
    const [job, spot] = [randomUUID(), randomUUID()], ids = [randomUUID(), randomUUID()].sort();
    if (higher === 0) ids.reverse();
    seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ('${spot}', '${MILLER}', 'Twin ${twins}', 10, true, 'IA');
      INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, total_acres, created_by, stock_path) VALUES ('${job}', 'POT-${TAG}-${twins}', '${MILLER}', '${DAY}', 'scheduled', '${APP}', 10, '${ADMIN}', 'batch');
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${spot}', 10, 0);
      INSERT INTO public.field_job_acre_closures (job_id, field_id, acres_closed, reason, closed_by, closed_at) VALUES ('${job}', '${spot}', 8, 'too wet', '${ADMIN}', '${at('09:00')}'::timestamptz - interval '1 day');
      ${passes.map(([, left, end, start = '09:00', saved], i) => `INSERT INTO public.job_applied_records (id, job_id, application_date, spray_date, start_at, end_at, applied_acres, created_at)
        VALUES ('${ids[i]}', '${job}', '${DAY}', '${DAY}', '${at(start)}', ${end ? `'${at(end)}'` : 'NULL'}, 1, '${at(saved ?? `20:0${i}`)}');
      INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres, acres_left) VALUES ('${ids[i]}', '${spot}', 1, ${left});`).join('\n')}`);
    return job;
  }
  /** What each function says: acres reported left, the job page's own list of what stops it, closing it (rolled back), the notice, the acres left to mix
   *  on its twin, and the passes in order. */
  function says({ job, spot, ids, twin: double }, toMix) {
    const work = JSON.parse(ok(ask(ADMIN, `public.get_field_job_work('${job}'::uuid)`)));
    const listed = JSON.parse(ok(ask(ADMIN, `public.get_field_spray_record('${job}'::uuid, '${spot}'::uuid)`))).map((p) => p.record_id);
    const order = (list) => list.map((id) => ids.indexOf(id) + 1).join('');
    // The most that may still be closed as not sprayed: more than the acres left is refused.
    const mayClose = [4, 0.01].find((acres) => {
      const said = ask(ADMIN, `public.close_field_remaining_acres('${job}'::uuid, '${spot}'::uuid, ${acres}, 'too wet', 'por-try-${randomUUID()}')`);
      if (!said.startsWith('ok|')) assert.match(said, /FIELD_WORK_CLOSURE_TOO_LARGE/);
      return said.startsWith('ok|');
    }) ?? 0;
    return [`${Number(work.fields[0].reported_acres_left)} left`, work.close_blockers.includes('Reported acres remain open.') ? 'told acres remain' : 'told nothing remains', code(ask(ADMIN, `public.close_field_job('${job}'::uuid, 'por-close-${job}')`)),
      `${mayClose} may be closed`, scalar(`SELECT CASE WHEN bool_or(expected) THEN 'still expected' ELSE 'not expected' END FROM public._job_pre_notice_fields('${job}');`), `${toMix[double]} to mix`, `passes ${order(work.passes.map((p) => p.record_id))} ${order(listed)}`].join(', ');
  }
  const DONE = '0 left, told nothing remains, closes, 0 may be closed, not expected, 0 to mix, passes 12 12';
  const OPEN = '4 left, told acres remain, FIELD_JOB_CLOSE_ACRES_LEFT, 4 may be closed, still expected, 8 to mix, passes 12 12';
  const swapped = (text) => text.replace('12 12', '21 21');
  const [LEFT, REST] = [[6, 4], [4, null]];
  const tanks = {
    // [the job, before, after]: the order of the ids decided before; when it happened to be right, nothing changes.
    'the last to finish left none, wrong by id': [tankJob([[...LEFT, '09:30'], [...REST, '10:00']], 0), swapped(OPEN), DONE],
    'the last to finish left none, right by id': [tankJob([[...LEFT, '09:30'], [...REST, '10:00']], 1), DONE, DONE],
    'the last to finish left 4, wrong by id': [tankJob([[...REST, '09:30'], [...LEFT, '10:00']], 0), swapped(DONE), OPEN],
    'the last to finish was saved first': [tankJob([[...REST, '10:00'], [...LEFT, '09:30']], 1), OPEN, swapped(DONE)],
    'no finish times: the last one saved': [tankJob([[...LEFT, null], [...REST, null]], 0), swapped(OPEN), DONE],
    'the same finish time: the last one saved': [tankJob([[...LEFT, '10:00'], [...REST, '10:00']], 0), swapped(OPEN), DONE],
    'one without a finish, saved after the other finished': [tankJob([[...REST, '10:00'], [...LEFT, null]], 0), swapped(DONE), OPEN],
    'one without a finish, saved before the other finished': [tankJob([[...LEFT, null, '09:00', '09:15'], [...REST, '10:00']], 0), swapped(OPEN), DONE],
    'the same start, finish and first save: the id': [tankJob([[...LEFT, '10:00', '09:00', '10:05'], [...REST, '10:00', '09:00', '10:05']], 0), swapped(OPEN), swapped(OPEN)],
    'started at different times': [tankJob([[...LEFT, '10:00', '09:00'], [...REST, '09:30', '09:01']], 0), DONE, DONE],
  };
  const mixer = tanks['the last to finish left none, wrong by id'][0];
  const toMix = (uid) => Object.fromEntries(jobsOf(uid).map((r) => [r.job_id, Number(r.acres_left)]));
  const check = (at) => { const left = toMix(ADMIN); for (const [name, c] of Object.entries(tanks)) assert.equal(says(c[0], left), c[at], `${at === 1 ? 'before' : 'after'}: ${name}`); };
  /** Word for word, the reads of the jobs whose order stays, and the mixer's list of every job but the twins whose order changes. */
  const same = Object.values(tanks).filter((c) => c[1] === c[2]).map((c) => c[0]), moved = Object.values(tanks).filter((c) => c[1] !== c[2]).map((c) => c[0].twin);
  const unchanged = () => JSON.stringify([same.map(({ job, spot }) => [ok(ask(ADMIN, `public.get_field_job_work('${job}'::uuid)`)), ok(ask(ADMIN, `public.get_field_spray_record('${job}'::uuid, '${spot}'::uuid)`)),
    scalar(`SELECT string_agg(x::text, ' ') FROM public._job_pre_notice_fields('${job}') x;`)]), jobsOf(ADMIN).filter((r) => !moved.includes(r.job_id))]);
  const OPEN_JOBS = 200 + made + twins;

  // ── A busy season on file, for the time the reads take ──────────────────────────────────────────────────────────
  // 200 open tank jobs of two fields with three passes each, half of them starting together; and one job of 20 fields with ten passes each.
  const BIG = randomUUID();
  seedSql(`CREATE TEMP TABLE bigj AS SELECT CASE WHEN n = 0 THEN '${BIG}'::uuid ELSE gen_random_uuid() END AS id, n FROM generate_series(0, 199) n;
    CREATE TEMP TABLE bigf AS SELECT gen_random_uuid() AS id, j.id AS job_id, j.n, k FROM bigj j, generate_series(1, 20) k WHERE k <= 2 OR j.n = 0;
    CREATE TEMP TABLE bigp AS SELECT gen_random_uuid() AS id, f.id AS field_id, f.job_id, p FROM bigf f, generate_series(1, 10) p WHERE p <= 3 OR f.n = 0;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, stock_path) SELECT id, 'POB-${TAG}-' || n, '${MILLER}'::uuid, '${DAY}'::date, 'in_progress', '${ADMIN}'::uuid, 'batch' FROM bigj;
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) SELECT id, '${MILLER}'::uuid, 'Big ' || id, 80 FROM bigf;
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) SELECT job_id, id, 80 FROM bigf;
    INSERT INTO public.job_applied_records (id, job_id, application_date, spray_date, start_at, end_at, applied_acres)
      SELECT id, job_id, '${DAY}'::date, '${DAY}'::date, '${DAY}'::date + time '15:00' + (p / 2) * interval '1 hour', '${DAY}'::date + time '16:00' + (p / 2) * interval '1 hour' + p * interval '10 minutes', 5 FROM bigp;
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres, acres_left) SELECT id, field_id, 5, CASE WHEN p % 2 = 0 THEN 3 END FROM bigp;
    INSERT INTO public.field_job_acre_closures (job_id, field_id, acres_closed, reason, closed_by, closed_at) SELECT job_id, id, 10, 'too wet', '${ADMIN}'::uuid, now() FROM bigf;`);
  psql('ANALYZE;');
  const BIGFIELD = scalar(`SELECT field_id FROM public.job_fields WHERE job_id = '${BIG}' ORDER BY field_id LIMIT 1;`);
  /** The middle of five reads, in milliseconds, timed inside the database as a signed-in admin; the private one as the owner. */
  const timed = ([from, role]) => Number(ok(attempt(ADMIN, `${role === 'owner' ? '' : 'SET LOCAL ROLE authenticated;'} r := '[]';
      FOR i IN 1..6 LOOP t := clock_timestamp()::text; PERFORM * FROM ${from}; IF i > 1 THEN r := r || to_jsonb(extract(epoch FROM clock_timestamp() - t::timestamptz) * 1000); END IF; END LOOP;
      SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY ms::numeric))::numeric, 1)::text INTO v FROM jsonb_array_elements_text(r) ms; RESET ROLE;`)));
  const READS = { "the job page, 20 fields and 200 passes": [`public.get_field_job_work('${BIG}')`], [`the mixer's list, ${OPEN_JOBS} open jobs`]: ['public.get_mixable_jobs()'],
    'the notice, 20 fields and 200 passes': [`public._job_pre_notice_fields('${BIG}')`, 'owner'], 'the spray record of a field with ten passes': [`public.get_field_spray_record('${BIG}', '${BIGFIELD}')`] };
  const times = () => Object.values(READS).map(timed);

  // ── Before, apply, after ────────────────────────────────────────────────────────────────────────────────────────
  assert.match(smoke(), /SMOKE_FAIL: acres reported left/);
  assert.match(undo(), /is not in the ledger/);
  addedStillListed();
  check(1);
  assert.equal(jobsOf(ADMIN).length, OPEN_JOBS);
  const rest = unchanged(), timesBefore = times(), settled = data();
  say(`[before] ${Object.entries(tanks).filter(([, c]) => c[1] !== c[2]).map(([name, c]) => `${name}: ${c[1]}`).join('; ')}`);

  /** Each thing the apply and the undo pin, changed one at a time and put back: both must refuse and change nothing. All of them on one
   *  function the app calls and on one private one; another body on each of the other four. */
  const super_ = { user: 'supabase_admin' };
  const body = (fn) => [`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('${fn}'::regprocedure), 'IS DISTINCT FROM ''removed''', 'IS  DISTINCT FROM ''removed'''); END $x$;`,
    `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('${fn}'::regprocedure), 'IS  DISTINCT FROM ''removed''', 'IS DISTINCT FROM ''removed'''); END $x$;`];
  const pins = (fn, more) => ({
    'another body': body(fn),
    'run as the caller': [`ALTER FUNCTION ${fn} SECURITY INVOKER;`, `ALTER FUNCTION ${fn} SECURITY DEFINER;`],
    'another volatility': [`ALTER FUNCTION ${fn} IMMUTABLE;`, `ALTER FUNCTION ${fn} ${fn === CLOSE ? 'VOLATILE' : 'STABLE'};`],
    'allowed to run in parallel': [`ALTER FUNCTION ${fn} PARALLEL SAFE;`, `ALTER FUNCTION ${fn} PARALLEL UNSAFE;`],
    'no answer to a missing argument': [`ALTER FUNCTION ${fn} STRICT;`, `ALTER FUNCTION ${fn} CALLED ON NULL INPUT;`],
    'another setting': [`ALTER FUNCTION ${fn} SET statement_timeout = '9s';`, `ALTER FUNCTION ${fn} RESET statement_timeout;`],
    'a grant more': [`GRANT EXECUTE ON FUNCTION ${fn} TO ${more};`, `REVOKE EXECUTE ON FUNCTION ${fn} FROM ${more};`],
    ...(fn === CLOSE ? { 'a grant less': [`REVOKE EXECUTE ON FUNCTION ${fn} FROM authenticated;`, `GRANT EXECUTE ON FUNCTION ${fn} TO authenticated;`] } : {}),
    'another owner': [`ALTER FUNCTION ${fn} OWNER TO supabase_admin;`, `ALTER FUNCTION ${fn} OWNER TO postgres;`],
  });
  const CHANGES = [...Object.entries(pins(CLOSE, 'anon')), ...Object.entries(pins(NOTICE, 'authenticated')), ...[CHECKS, WORK, MIXABLE, RECORD].map((fn) => [`another body of ${fn}`, body(fn)])];
  const refusesEach = (run, words) => { const was = functions();
    for (const [name, [change, back]] of CHANGES) {
      psql(change, super_); const changed = functions(); assert.notEqual(changed, was, name);
      assert.match(run(), words, name); assert.equal(functions(), changed, name);
      psql(back, super_); assert.equal(functions(), was, name);
    } };
  refusesEach(apply, /a function is not the body, mode, owner, setting or grants/);

  assert.equal(apply(), 'applied');
  const nowFunctions = functions();
  assert.match(apply(), /a function is not the body/);
  check(2);
  assert.equal(unchanged(), rest);
  const timesAfter = times();
  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  addedStillListed();
  say(`[after] ${Object.entries(tanks).map(([name, c]) => `${name}: ${c[2]}${c[1] === c[2] ? ' (unchanged)' : ''}`).join('; ')}`);
  say("[after] the mixer's list still names products added at the tank; every job in it whose order stays, and the other reads of such jobs, word for word as before");
  const perRead = Object.keys(READS).map((name, i) => `${name} ${timesBefore[i]} and ${timesAfter[i]}`);
  say(`[time] in ms before and after: ${perRead.join('; ')}`);
  timesAfter.forEach((ms, i) => assert.ok(ms <= 2 * timesBefore[i] + 20, perRead[i]));

  // ── Who may ask ─────────────────────────────────────────────────────────────────────────────────────────────────
  for (const uid of [REP, APP]) assert.equal(JSON.parse(ok(ask(uid, `public.get_field_job_work('${mixer.job}'::uuid)`))).fields[0].reported_acres_left ?? 0, 0);
  for (const uid of [REP, APP]) assert.equal(toMix(uid)[mixer.twin], 0);
  for (const expression of [`public.get_field_job_work('${mixer.job}'::uuid)`, `public.get_field_spray_record('${mixer.job}'::uuid, '${mixer.spot}'::uuid)`]) assert.ok(!ask(DRIVER, expression).startsWith('ok|'), expression);
  assert.match(attempt(DRIVER, asUser('PERFORM * FROM public.get_mixable_jobs();')), /INSUFFICIENT_ROLE/);
  assert.match(ask(APP, `public.close_field_remaining_acres('${mixer.job}'::uuid, '${mixer.spot}'::uuid, 1, 'x', 'por-no-${TAG}')`), /FIELD_WORK_OFFICE_ONLY/);
  for (const name of ['_field_job_close_checks', '_job_pre_notice_fields']) assert.match(attempt(ADMIN, `SET LOCAL ROLE authenticated; PERFORM public.${name}('${mixer.job}');`), /^42501\|permission denied/);
  for (const fn of [`get_field_job_work('${mixer.job}')`, 'get_mixable_jobs()', `get_field_spray_record('${mixer.job}', '${mixer.spot}')`, `close_field_remaining_acres('${mixer.job}', '${mixer.spot}', 1, 'x', 'por-anon')`]) {
    assert.match(attempt(ADMIN, `SET LOCAL ROLE anon; PERFORM * FROM public.${fn};`), /^42501\|permission denied/, fn);
  }
  say("[who] an admin, a sales rep and the job's applicator read it; a driver and a caller who is not signed in are refused; only the office closes acres; the two private functions answer no login");

  // ── The undo ────────────────────────────────────────────────────────────────────────────────────────────────────
  refusesEach(undo, /a function is not as 20270507040000 left it/);
  for (const [version, name] of [['29990101000000', '29990101000000_later'], ['20260101000001', '29990101000000_later'], ['29990101000000', '20260101000000_older_file']]) {
    psql(`INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ('${version}', '${name}', ARRAY[]::text[]);`);
    assert.equal(undo(), `later migrations are applied: ${name}. Undo them first, newest first.`);
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${version}';`);
  }
  assert.equal(functions(), nowFunctions);
  say(`[refused] the apply and the undo, each time with one function changed: ${Object.keys(pins(CLOSE, 'anon')).join(', ')}, and another body of each of the six; the undo while a later migration is in the ledger, by its name or by when it was applied`);
  assert.equal(undo(), 'done');
  assert.equal(functions(), wasFunctions);
  assert.equal(scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`), '0');
  check(1);
  assert.equal(unchanged(), rest);
  addedStillListed();
  assert.match(undo(), /is not in the ledger/);
  assert.equal(apply(), 'applied');
  assert.equal(functions(), nowFunctions);
  check(2);
  assert.equal(data(), settled);
  say('[undo] the six earlier bodies are back byte for byte with their owner, settings and grants, its ledger row is gone, and it applies again; no row of jobs, passes, closures, records, tanks, invoices or stock changed');
  say('\nONE_ORDER_FOR_PASSES_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
