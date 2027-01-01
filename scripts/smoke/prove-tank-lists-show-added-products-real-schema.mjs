#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270507000000_tank_lists_show_added_products.
 * Contract: docs/plans/2027-01-01-tank-list-products-CONTRACT.md.
 *
 *   node scripts/smoke/prove-tank-lists-show-added-products-real-schema.mjs
 *
 * Builds the production baseline and every earlier migration in its own network-disabled container, mixes and corrects invented tanks with
 * the app's own functions, and reads the applicator phone's tank list and the mixer's job list before the apply, after it, after the undo
 * and after applying it again. Then who may read them, what the apply and the undo refuse, and how long both reads take beside the earlier
 * bodies. The field stock switch is turned on inside the container only. KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-tank-lists-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const STEM = '20270507000000_tank_lists_show_added_products';
const LOADS = 'public.get_job_field_loads(uuid)', JOBS = 'public.get_mixable_jobs()';
const { admin: ADMIN, applicator: APP, rep: REP, driver: DRIVER } = USERS;
const TAG = randomUUID().slice(0, 8);
const say = (text) => console.log(text);
const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
/** Fixtures, written past the triggers. */
const seedSql = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const tail = (r) => (/ADDED_PRODUCTS_(?:PREFLIGHT|POSTFLIGHT|REVERSE): ([^\n]*)/.exec(r.stderr)?.[1] ?? /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => { const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }); return r.status === 0 ? 'applied' : tail(r); };
const runFile = (name) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n'), allowFailure: true }); return r.status === 0 ? 'done' : tail(r); };
const undo = () => runFile('tank-lists-show-added-products-reverse.sql');
const smoke = () => runFile('smoke-tank-lists-show-added-products.sql');
/** Body, mode, settings, owner, grants, arguments and columns of both functions. */
const functions = () => scalar(`SELECT string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proconfig, p.proowner::regrole, (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a),
    pg_get_function_arguments(p.oid), md5(pg_get_function_result(p.oid))), ' / ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('get_job_field_loads', 'get_mixable_jobs');`);
const TABLES = ['jobs', 'job_fields', 'job_chemicals', 'field_loads', 'field_load_revisions', 'field_load_inputs', 'job_applied_records', 'field_job_acre_closures', 'invoices', 'invoice_items', 'inventory', 'inventory_transactions'];
const data = () => TABLES.map((t) => scalar(`SELECT md5(COALESCE(string_agg(x::text, ',' ORDER BY x.id), '')) FROM public.${t} x;`)).join(' ');
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const ask = (uid, expression, commit = false) => attempt(uid, `${asUser(`r := to_jsonb(${expression});`)} v := r::text;`, { commit });
const call = (uid, expression) => JSON.parse(ok(ask(uid, expression, true)));
const jobsOf = (uid) => JSON.parse(ok(attempt(uid, `${asUser("SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]'::jsonb) INTO r FROM public.get_mixable_jobs() x;")} v := r::text;`)));

try {
  buildContainer({ stopBefore: `${STEM}.sql` });
  seedUsers();
  const wasFunctions = functions();
  seedSql("INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');");
  const WAREHOUSE = scalar("SELECT id FROM public.warehouses WHERE name = 'Main Warehouse';");
  psql("UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'field_batch_stock_enabled';");
  const DAY = scalar("SELECT (now() AT TIME ZONE 'America/Chicago')::date - 3;");
  const farm = (name) => { const id = randomUUID(); seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${id}', ${q(name)}, 1, true);`); return id; };
  const product = (name) => { const id = randomUUID(); seedSql(`INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active, epa_registration)
      VALUES ('${id}', '${name} ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', 5, 15, 15, 15, 1, true, 'EPA-${name}');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${id}', 'Main Warehouse', 'Gal', 1000, 0, 0);`); return id; };
  const [MILLER, OLSON] = ['Miller Farm', 'Olson Farm'].map(farm);
  const [ALPHA, BETA, GAMMA, DELTA] = ['Alpha', 'Beta', 'Gamma', 'Delta'].map(product);
  const rig = () => { const id = randomUUID(); psql(`INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${id}', 'Rig ${id.slice(0, 8)}', 'ground', 'active');`); return id; };
  let made = 0;
  /** A tank job with one planned product, and its row for the tank. */
  const planned = (owner, plannedProduct, rigId, rate = 0.25) => {
    const unit = rate === null ? null : 'gal/ac';
    made += 1;
    const job = randomUUID(), line = randomUUID(), spot = randomUUID();
    seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ('${spot}', '${owner}', 'Field ${made}', 10, true, 'IA');`);
    psql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, vehicle_id, total_acres, carrier_rate_gpa, created_by, season)
        VALUES ('${job}', 'TLP-${TAG}-${made}', '${owner}', '${DAY}', 'scheduled', '${APP}', '${rigId}', 10, 10, '${ADMIN}', 2026);
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${spot}', 10, 0);`);
    seedSql(`INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
      VALUES ('${line}', '${job}', '${plannedProduct}', 1, 'gal', ${rate ?? 'NULL'}, ${unit ? q(unit) : 'NULL'}, false, 500, 1250, 0, 'Main Warehouse');`);
    return { job, row: { product_id: plannedProduct, amount: 2.5, unit: 'gal', warehouse_id: WAREHOUSE, job_id: job, job_chemical_id: line, rate_per_acre: rate, rate_unit: unit } };
  };
  const added = (amount, id = GAMMA) => ({ product_id: id, amount, unit: 'gal', warehouse_id: WAREHOUSE });
  const json = (list) => `${q(JSON.stringify(list))}::jsonb`;
  const mix = (rigId, jobs, inputs) => { const load = randomUUID();
    call(ADMIN, `public.confirm_field_load('${load}'::uuid, '${rigId}'::uuid, '[UNDO] Applicator', 200, 100, NULL, NULL, ARRAY[${jobs.map((j) => `'${j.job}'::uuid`).join(', ')}], ${json(inputs)}, 'tlp-mix-${load}')`); return load; };
  const revision = (load) => scalar(`SELECT current_revision_id FROM public.field_loads WHERE id = '${load}';`);

  // One tank for two jobs with an added product; a tank where a correction added it; a tank with planned products only; one for two jobs
  // that plan the same product; and one where the product added by hand is one that the other job plans.
  const [sharedRig, laterRig, plainRig, sameRig, alsoRig] = [rig(), rig(), rig(), rig(), rig()];
  const [one, other, later, plain] = [planned(MILLER, ALPHA, sharedRig), planned(OLSON, BETA, sharedRig), planned(MILLER, ALPHA, laterRig), planned(MILLER, DELTA, plainRig, null)]; // the last one's line has no rate
  const [same1, same2, also1, also2] = [planned(MILLER, ALPHA, sameRig), planned(OLSON, ALPHA, sameRig), planned(MILLER, ALPHA, alsoRig), planned(OLSON, BETA, alsoRig)];
  const ALL = [one, other, later, plain, same1, same2, also1, also2];
  same2.row.amount = 4; // each job's own part of the product both plan
  const sharedTank = mix(sharedRig, [one, other], [one.row, other.row, added(1)]);
  const laterTank = mix(laterRig, [later], [later.row]);
  // A mixed tank takes no more product; one that was forgotten goes in by a correction.
  const first = JSON.parse(ok(ask(ADMIN, `public.get_field_load('${laterTank}'::uuid)`))).revisions.at(-1).inputs[0].input_id;
  call(ADMIN, `public.correct_field_load('${laterTank}'::uuid, '${revision(laterTank)}'::uuid, 'forgotten', ${json([{ ...later.row, saved_input_id: first }, { ...added(2), saved_input_id: null }])}, 'tlp-add-${laterTank}')`);
  mix(plainRig, [plain], [plain.row]);
  mix(sameRig, [same1, same2], [same1.row, same2.row, added(1)]);
  const alsoTank = mix(alsoRig, [also1, also2], [also1.row, also2.row, added(3, BETA)]);

  const names = (inputs) => inputs.map((i) => `${i.product_name.split(' ')[0]} ${Number(i.amount)}`).sort().join('+') || 'nothing';
  /** What the applicator phone lists for each mix of the job's tank, and the mixer's last mix. */
  const lists = (uid = APP) => ALL.map(({ job }) => {
    const [tank] = JSON.parse(ok(ask(uid, `public.get_job_field_loads('${job}'::uuid)`)));
    return `${tank.revisions.map((r) => names(r.inputs)).join(' then ')} | last mix ${names(jobsOf(uid).find((r) => r.job_id === job).latest_mix)}`;
  });
  const PLANNED_ONLY = ['Alpha 2.5 | last mix Alpha 2.5', 'Beta 2.5 | last mix Beta 2.5', 'Alpha 2.5 then Alpha 2.5 | last mix Alpha 2.5', 'Delta 2.5 | last mix Delta 2.5',
    'Alpha 2.5 | last mix Alpha 2.5', 'Alpha 4 | last mix Alpha 4', 'Alpha 2.5 | last mix Alpha 2.5', 'Beta 2.5 | last mix Beta 2.5'];
  const WITH_ADDED = ['Alpha 2.5+Gamma 1 | last mix Alpha 2.5+Gamma 1', 'Beta 2.5+Gamma 1 | last mix Beta 2.5+Gamma 1', 'Alpha 2.5 then Alpha 2.5+Gamma 2 | last mix Alpha 2.5+Gamma 2', PLANNED_ONLY[3],
    'Alpha 2.5+Gamma 1 | last mix Alpha 2.5+Gamma 1', 'Alpha 4+Gamma 1 | last mix Alpha 4+Gamma 1', 'Alpha 2.5+Beta 3 | last mix Alpha 2.5+Beta 3', 'Beta 2.5+Beta 3 | last mix Beta 2.5+Beta 3'];
  /** Everything else both reads say, and the whole of each planned product's entry. */
  const isAdded = (i) => i.rate_per_acre === null && !i.product_name.startsWith('Delta'); // Delta is planned without a rate
  const elsewhere = () => JSON.stringify([ALL.map(({ job }) => JSON.parse(ok(ask(ADMIN, `public.get_job_field_loads('${job}'::uuid)`)))
    .map((l) => ({ ...l, revisions: l.revisions.map((r) => ({ ...r, inputs: r.inputs.filter((i) => !isAdded(i)) })) }))),
  jobsOf(ADMIN).map((r) => ({ ...r, latest_mix: r.latest_mix.filter((i) => !isAdded(i)) }))]);

  // ── A busy day on file, for the time both reads take ────────────────────────────────────────────────────────────
  // 200 open tank jobs of two fields, three tanks each, two mixes per tank with four planned products and one added; and one job with 40 tanks.
  const BIG = randomUUID();
  seedSql(`CREATE TEMP TABLE bigj AS SELECT CASE WHEN n = 0 THEN '${BIG}'::uuid ELSE gen_random_uuid() END AS id, n FROM generate_series(0, 199) n;
    CREATE TEMP TABLE bigf AS SELECT gen_random_uuid() AS id, j.id AS job_id, k FROM bigj j, generate_series(0, 1) k;
    CREATE TEMP TABLE bigl AS SELECT gen_random_uuid() AS id, gen_random_uuid() AS r1, gen_random_uuid() AS r2, j.id AS job_id, t FROM bigj j, generate_series(1, 40) t WHERE t <= 3 OR j.n = 0;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, vehicle_id, created_by, stock_path) SELECT id, 'TLB-${TAG}-' || n, '${OLSON}'::uuid, '${DAY}'::date, 'scheduled', '${plainRig}'::uuid, '${ADMIN}'::uuid, 'batch' FROM bigj;
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) SELECT id, '${OLSON}'::uuid, 'Big ' || id, 80 FROM bigf;
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) SELECT job_id, id, 80 FROM bigf;
    INSERT INTO public.field_loads (id, vehicle_id, mixed_by_name, confirmed_by, confirmed_at, finished_gallons, current_revision_id, confirmation_fingerprint)
      SELECT id, '${plainRig}'::uuid, 'Invented', '${ADMIN}'::uuid, now() - interval '30 days' + t * interval '1 hour', 100, r2, id::text FROM bigl;
    INSERT INTO public.field_load_jobs (load_id, job_id) SELECT id, job_id FROM bigl;
    INSERT INTO public.field_load_revisions (id, load_id, revision_number, kind, performed_by) SELECT r1, id, 1, 'confirm', '${ADMIN}'::uuid FROM bigl UNION ALL SELECT r2, id, 2, 'add', '${ADMIN}'::uuid FROM bigl;
    INSERT INTO public.field_load_inputs (load_id, revision_id, product_id, product_name, input_amount, input_unit, conversion_missing, originating_job_id, rate_per_acre)
      SELECT l.id, r.id, gen_random_uuid(), 'Product ' || p, 1, 'Gal', true, CASE WHEN p < 5 THEN l.job_id END, CASE WHEN p < 5 THEN 0.25 END FROM bigl l, LATERAL (VALUES (l.r1), (l.r2)) r(id), generate_series(1, 5) p;`);
  psql('ANALYZE;');
  /** The middle of five reads, in milliseconds, timed inside the database. */
  const timed = (from) => Number(ok(attempt(ADMIN, `SET LOCAL ROLE authenticated; r := '[]';
      FOR i IN 1..6 LOOP t := clock_timestamp()::text; PERFORM * FROM ${from}; IF i > 1 THEN r := r || to_jsonb(extract(epoch FROM clock_timestamp() - t::timestamptz) * 1000); END IF; END LOOP;
      SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ms::numeric))::text INTO v FROM jsonb_array_elements_text(r) ms; RESET ROLE;`)));
  const READS = { "the mixer's list of 208 open jobs": 'public.get_mixable_jobs()', "the phone's list of a job with 40 tanks": `public.get_job_field_loads('${BIG}')` };
  const times = () => Object.values(READS).map(timed);

  // ── Before, apply, after ────────────────────────────────────────────────────────────────────────────────────────
  assert.match(smoke(), /SMOKE_FAIL: the lists say Alpha, Alpha, Beta, Beta/);
  assert.match(undo(), /is not in the ledger/);
  assert.deepEqual(lists(), PLANNED_ONLY);
  assert.equal(jobsOf(ADMIN).length, 208);
  const rest = elsewhere(), timesBefore = times(), settled = data();
  say(`[before] ${PLANNED_ONLY.join(' / ')}`);

  /** Each thing the apply and the undo pin, changed one at a time on either function and put back: both must refuse and change nothing. */
  const super_ = { user: 'supabase_admin' };
  const pins = (fn) => ({
    'another body': [`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('${fn}'::regprocedure), 'INSUFFICIENT_ROLE', 'INSUFFICIENT__ROLE'); END $x$;`, `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('${fn}'::regprocedure), 'INSUFFICIENT__ROLE', 'INSUFFICIENT_ROLE'); END $x$;`],
    'run as the caller': [`ALTER FUNCTION ${fn} SECURITY INVOKER;`, `ALTER FUNCTION ${fn} SECURITY DEFINER;`],
    'another volatility': [`ALTER FUNCTION ${fn} VOLATILE;`, `ALTER FUNCTION ${fn} STABLE;`],
    'another setting': [`ALTER FUNCTION ${fn} SET statement_timeout = '9s';`, `ALTER FUNCTION ${fn} RESET statement_timeout;`],
    'a grant more': [`GRANT EXECUTE ON FUNCTION ${fn} TO anon;`, `REVOKE EXECUTE ON FUNCTION ${fn} FROM anon;`],
    'a grant less': [`REVOKE EXECUTE ON FUNCTION ${fn} FROM authenticated;`, `GRANT EXECUTE ON FUNCTION ${fn} TO authenticated;`],
    'another owner': [`ALTER FUNCTION ${fn} OWNER TO supabase_admin;`, `ALTER FUNCTION ${fn} OWNER TO postgres;`],
  });
  const refusesEach = (run, words) => { const was = functions();
    for (const fn of [LOADS, JOBS]) for (const [name, [change, back]] of Object.entries(pins(fn))) {
      psql(change, super_); const changed = functions(); assert.notEqual(changed, was, `${fn}: ${name}`);
      assert.match(run(), words, `${fn}: ${name}`); assert.equal(functions(), changed, `${fn}: ${name}`);
      psql(back, super_); assert.equal(functions(), was, `${fn}: ${name}`);
    } };
  refusesEach(apply, /a function is not the body, mode, owner, setting or grants/);

  assert.equal(apply(), 'applied');
  const nowFunctions = functions();
  assert.match(apply(), /a function is not the body/);
  for (const uid of [APP, ADMIN, REP]) assert.deepEqual(lists(uid), WITH_ADDED);
  assert.equal(elsewhere(), rest);
  const timesAfter = times();
  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  say(`[after] ${WITH_ADDED.join(' / ')}`);
  say('[after] every planned product\'s entry and everything else both reads say, for all 208 jobs, as before');
  const perRead = Object.keys(READS).map((name, i) => `${name} ${timesBefore[i]} and ${timesAfter[i]}`);
  say(`[time] in ms before and after: ${perRead.join('; ')}`);
  timesAfter.forEach((ms, i) => assert.ok(ms <= 2 * timesBefore[i] + 100, perRead[i]));

  // ── Who may read them ───────────────────────────────────────────────────────────────────────────────────────────
  const tryLoads = (uid) => ask(uid, `public.get_job_field_loads('${one.job}'::uuid)`), tryJobs = (uid) => attempt(uid, asUser('PERFORM * FROM public.get_mixable_jobs();'));
  for (const read of [tryLoads, tryJobs]) {
    assert.match(read(DRIVER), /INSUFFICIENT_ROLE/);
    seedSql(`UPDATE public.profiles SET denied_pages = ARRAY['jobs'] WHERE id = '${REP}';`);
    assert.match(read(REP), /INSUFFICIENT_ROLE/);
    seedSql(`UPDATE public.profiles SET denied_pages = '{}' WHERE id = '${REP}';`);
  }
  assert.match(ask(APP, `public.get_job_field_loads('${BIG}'::uuid)`), /INSUFFICIENT_ROLE/);
  for (const fn of [`public.get_job_field_loads('${one.job}'::uuid)`, 'public.get_mixable_jobs()']) {
    assert.match(attempt(ADMIN, `PERFORM set_config('request.jwt.claims', '{}', true); PERFORM set_config('request.jwt.claim.sub', '', true); ${asUser(`PERFORM * FROM ${fn};`)}`), /AUTH_REQUIRED/);
    assert.match(attempt(ADMIN, `SET LOCAL ROLE anon; PERFORM * FROM ${fn};`), /^42501\|permission denied/);
  }
  say('[who] an admin, a sales rep and the job\'s applicator read the same; a driver, a rep without Job Schedule, a caller who is not signed in, and on the phone\'s list an applicator of another job, are refused');
  // One job of the shared tank billed: the tank as a whole is closed to its applicator, the open job's two lists still name what was added.
  const wasStatus = scalar(`SELECT status FROM public.jobs WHERE id = '${other.job}';`);
  seedSql(`UPDATE public.jobs SET status = 'invoiced' WHERE id = '${other.job}';`);
  assert.match(ask(APP, `public.get_field_load('${sharedTank}'::uuid)`), /FIELD_LOAD_ALREADY_INVOICED/);
  assert.match(JSON.stringify(JSON.parse(ok(tryLoads(APP)))), /Gamma/);
  const open = jobsOf(APP);
  assert.match(names(open.find((r) => r.job_id === one.job).latest_mix), /Gamma 1/);
  assert.ok(!open.some((r) => r.job_id === other.job));
  seedSql(`UPDATE public.jobs SET status = '${wasStatus}' WHERE id = '${other.job}';`);
  say('[who] with one job of a shared tank billed, its applicator cannot open the whole tank, and the open job still lists the added product');

  // ── The undo ────────────────────────────────────────────────────────────────────────────────────────────────────
  refusesEach(undo, /a function is not as 20270507000000 left it/);
  for (const [version, name] of [['29990101000000', '29990101000000_later'], ['20260101000001', '29990101000000_later'], ['29990101000000', '20260101000000_older_file']]) {
    psql(`INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ('${version}', '${name}', ARRAY[]::text[]);`);
    assert.equal(undo(), `later migrations are applied: ${name}. Undo them first, newest first.`);
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${version}';`);
  }
  assert.equal(functions(), nowFunctions);
  say(`[refused] the apply and the undo, each time with either function changed: ${Object.keys(pins(LOADS)).join(', ')}; the undo while a later migration is in the ledger, by its name or by when it was applied`);
  assert.equal(undo(), 'done');
  assert.equal(functions(), wasFunctions);
  assert.equal(scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`), '0');
  assert.deepEqual(lists(), PLANNED_ONLY);
  assert.equal(elsewhere(), rest);
  assert.match(undo(), /is not in the ledger/);
  assert.equal(apply(), 'applied');
  assert.equal(functions(), nowFunctions);
  assert.deepEqual(lists(), WITH_ADDED);
  assert.equal(data(), settled);
  say('[undo] both earlier bodies are back byte for byte with their owner, settings and grants, its ledger row is gone, and it applies again; no row of jobs, tanks, invoices or stock changed');

  // ── A correction that takes the added product out again ─────────────────────────────────────────────────────────
  const held = JSON.parse(ok(ask(ADMIN, `public.get_field_load('${sharedTank}'::uuid)`))).revisions.at(-1).inputs;
  const rowOf = (id) => ({ saved_input_id: held.find((i) => i.product_id === id).input_id });
  call(ADMIN, `public.correct_field_load('${sharedTank}'::uuid, '${revision(sharedTank)}'::uuid, 'not used', ${json([{ ...one.row, ...rowOf(ALPHA) }, { ...other.row, ...rowOf(BETA) }, { ...added(0), ...rowOf(GAMMA) }])}, 'tlp-out-${sharedTank}')`);
  const TAKEN_OUT = ['Alpha 2.5+Gamma 1 then Alpha 2.5 | last mix Alpha 2.5', 'Beta 2.5+Gamma 1 then Beta 2.5 | last mix Beta 2.5'];
  assert.deepEqual(lists().slice(0, 2), TAKEN_OUT);
  say(`[after] taken out again by a correction: ${TAKEN_OUT.join(' / ')}`);
  // A planned product corrected to 0 stays listed, with 0, as before this change.
  const also = JSON.parse(ok(ask(ADMIN, `public.get_field_load('${alsoTank}'::uuid)`))).revisions.at(-1).inputs;
  const saved = (job, id) => ({ saved_input_id: also.find((i) => i.product_id === id && i.originating_job_id === job).input_id });
  call(ADMIN, `public.correct_field_load('${alsoTank}'::uuid, '${revision(alsoTank)}'::uuid, 'not used', ${json([{ ...also1.row, amount: 0, ...saved(also1.job, ALPHA) }, { ...also2.row, ...saved(also2.job, BETA) }, { ...added(3, BETA), ...saved(null, BETA) }])}, 'tlp-zero-${alsoTank}')`);
  assert.equal(lists()[6], 'Alpha 2.5+Beta 3 then Alpha 0+Beta 3 | last mix Alpha 0+Beta 3');
  say(`[after] a planned product corrected to 0: ${lists()[6]}`);
  say('\nTANK_LISTS_SHOW_ADDED_PRODUCTS_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
