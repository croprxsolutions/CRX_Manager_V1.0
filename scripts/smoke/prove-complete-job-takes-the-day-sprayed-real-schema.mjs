#!/usr/bin/env node
/**
 * Real-schema proof for 20270503130000_complete_job_takes_the_day_sprayed.sql (#3269; Mason, 2026-12-25). Builds the
 * production baseline plus every later migration before the candidate in a network-disabled PostgreSQL container, then:
 *   BEFORE (red): midday sent for today is stored after the completion; sprayed_on is ignored, so a job started earlier is
 *                 filed under the start day (what a new page would do against an older server).
 *   SAME CALLS:   the phone form, the offline queue with its replay, and an older open page, each run before and after the
 *                 apply in a rolled-back transaction: the answer and every row of every table written are the same.
 *   REFUSALS:     statement by statement, and against a changed complete_job or a changed body behind it, nothing is replaced.
 *   APPLY:        as one message, the way it is applied live; a second apply is refused; grants are unchanged.
 *   DAYS:         started today, started earlier and sprayed today, an earlier day before and after the start, a job with
 *                 recorded passes, bad days, a day still to come, retries.
 *   CLOCK:        the rule for every minute around both daylight-saving changes and a new year; then complete_job itself
 *                 with the clock moved: a page left open past midnight, just after midnight, both daylight-saving days.
 *   REVERSE:      the undo script restores the earlier body; an answer given before it is still returned.
 *
 * Run: UNDO_PATHS_CONTAINER=<name> node scripts/smoke/prove-complete-job-takes-the-day-sprayed-real-schema.mjs   (needs Docker; never touches live)
 * Prints COMPLETE_JOB_DAY_SPRAYED_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyAsOneMessage, asUser, attempt, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } from './undo-paths/harness.mjs';

const CANDIDATE = '20270503130000_complete_job_takes_the_day_sprayed.sql';
const FILE = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const SMOKE = read(path.join(ROOT, 'scripts/smoke/smoke-complete-job-takes-the-day-sprayed.sql'));
const REVERSE = read(path.join(ROOT, 'scripts/smoke/complete-job-takes-the-day-sprayed-reverse.sql'));
const SIG = 'public.complete_job(uuid,jsonb,uuid,text)';
const IMPL = 'public._complete_job_replay_impl_20261015(uuid,jsonb,uuid,text)';
const RULE = 'public._sprayed_day_start_20270503';
const TZ = "AT TIME ZONE 'America/Chicago'";

function applyFile(text, name, { oneTransaction = true } = {}) {
  const host = path.join(tmpdir(), `cds-${process.pid}-${name}`);
  writeFileSync(host, text, 'utf8');
  try { docker(['cp', host, `${NAME}:/tmp/cds-${name}`]); } finally { unlinkSync(host); }
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    ...(oneTransaction ? ['-1'] : []), '-f', `/tmp/cds-${name}`], { allowFailure: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const smoke = () => (/ERROR:\s+([^\n]*)/.exec(docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'],
  { input: SMOKE, allowFailure: true }).stderr)?.[1] ?? '(no error raised)').trim();
const md5 = (sig) => scalar(`SELECT md5(prosrc) FROM pg_proc WHERE oid = '${sig}'::regprocedure;`);
const access = () => scalar(`SELECT string_agg(proname || ' ' || coalesce(proacl::text, 'default') || ' ' || proowner::regrole || ' ' || prosecdef || ' ' || proconfig::text
    || ' ' || pg_get_function_arguments(oid) || ' ' || prorettype::regtype, E' | ' ORDER BY proname)
  FROM pg_proc WHERE oid IN ('${SIG}'::regprocedure, '${IMPL}'::regprocedure);`);

const FARM = id('c1'), FIELD = id('f1'), PROD = id('b1'), OFFICE = id('b7');
let n = 0;
/** A job in progress: 80 planned acres, 20 Gal. `started` is SQL for the stored start, or null for none. */
function job({ started = null, status = 'in_progress', passes = [], planned = 80, product = true, applicator = USERS.applicator, path = 'at_completion' } = {}) {
  n += 1;
  const j = id((0xd000 + n).toString(16));
  psql(`SET session_replication_role = replica;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path, applicator_id)
      VALUES ('${j}', 'CDS-${n}', '${FARM}', current_date - 30, '${status}', '${USERS.admin}', 80, '${path}', ${applicator ? `'${applicator}'` : 'NULL'});
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${j}', '${FIELD}', ${planned}, 0);
    ${product ? `INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied)
      VALUES ('${j}', '${PROD}', 20, 'Gal', 1500, 500, 0, false);` : ''}
    ${started ? `INSERT INTO public.job_applied_info (job_id, actual_start_time) VALUES ('${j}', ${started});` : ''}
    ${passes.map((p) => `INSERT INTO public.job_applied_records (job_id, applicator_id, application_date, applied_acres, start_weather_time, end_weather_time, created_by)
      VALUES ('${j}', '${USERS.applicator}', ${p.day}, ${p.acres}, ${p.start}, ${p.end}, '${USERS.applicator}');`).join('\n')}`);
  return j;
}
const info = (over) => JSON.stringify({ field_acres: [{ field_id: FIELD, acres_applied: '30' }], acres_confirmed: true, ...over }).replaceAll("'", "''");
const call = (j, over, key, uid = USERS.admin) => `r := public.complete_job('${j}', '${info(over)}'::jsonb, '${uid}', '${key}');`;
const settings = (clock) => (clock ? `PERFORM set_config('proof.now', '${clock}', true);` : '');
/** Completes through the API role and commits. Returns the answer, or `refused: <message>`. */
function complete(j, over, key, { uid = USERS.admin, clock } = {}) {
  const raw = attempt(uid, `${settings(clock)} ${asUser(call(j, over, key, uid))} v := r::text;`, { commit: true });
  return raw.startsWith('ok|') ? JSON.parse(raw.slice(3)) : `refused: ${raw.slice(raw.indexOf('|') + 1)}`;
}
const filed = (j) => JSON.parse(scalar(`SELECT json_build_object('status', j.status, 'day', ar.application_date, 'start', jai.actual_start_time ${TZ},
    'end', jai.actual_end_time, 'done', j.completed_at ${TZ}, 'order_ok', jai.actual_start_time <= j.completed_at, 'real_now', jai.actual_start_time = j.completed_at,
    'records', (SELECT count(*) FROM public.application_records x WHERE x.source_type = 'job' AND x.source_id = j.id),
    'gal', (SELECT coalesce(sum(t.quantity), 0)::float8 FROM public.inventory_transactions t WHERE t.job_id = j.id AND t.transaction_type = 'job_applied'))
  FROM public.jobs j LEFT JOIN public.job_applied_info jai ON jai.job_id = j.id
  LEFT JOIN public.application_records ar ON ar.source_type = 'job' AND ar.source_id = j.id WHERE j.id = '${j}';`));
const day = (offset) => scalar(`SELECT (now() ${TZ})::date + ${offset};`);
const say = (f) => `filed ${f.day}, start ${f.start}, completed ${f.done}, ${f.records} record, ${f.gal} Gal`;

/** Every row of every public table the body writes, in a rolled-back transaction, without the ids and times made now. */
const WRITTEN = `v := (SELECT jsonb_build_object('answer', r3, 'tables', '{}'::jsonb))::text;
  FOR t IN SELECT relname FROM pg_stat_xact_user_tables WHERE schemaname = 'public' AND n_tup_ins + n_tup_upd + n_tup_del > 0 ORDER BY relname LOOP
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM public.%I x', t) INTO r2;
    v := jsonb_set(v::jsonb, ARRAY['tables', t], r2)::text;
  END LOOP;`;
function written(uid, body) {
  const raw = attempt(uid, `${body} ${WRITTEN}`);
  assert.ok(raw.startsWith('ok|'), raw);
  const clean = (value) => JSON.stringify(value)
    // A time with a fraction of a second was made from now() here: only its distance in hours can be compared.
    .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d\.\d+(?:[+-]\d\d(?::\d\d)?|Z)/g, (s) => `<now ${Math.round((Date.parse(/[+-]\d\d$/.test(s) ? `${s}:00` : s) - Date.now()) / 3_600_000) + 0}h>`)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (s) => (s.startsWith('7c7a0000') ? s : '<new id>'));
  const all = JSON.parse(raw.slice(3));
  return { answer: clean(all.answer), tables: Object.fromEntries(Object.entries(all.tables).map(([name, rows]) => [name, rows.map(clean).sort()])) };
}

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`SET session_replication_role = replica;
    DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (unit, factor_oz, unit_type, notes) VALUES ('Gal', 128, 'liquid', '1 gallon');
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${FARM}', 'Farm A', 1, true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${FIELD}', '${FARM}', 'A home', 80, true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PROD}', '[PROVER] CDS chem', 'CDS-1', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 5, 15, 15, 15, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${PROD}', 'Main Warehouse', 'Gal', 10000, 0, 0);`);
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${OFFICE}', 'cds-office@example.invalid', '{"full_name":"[PROVER] Office","role":"office"}'::jsonb);`);
  assert.equal(scalar(`SELECT role FROM public.profiles WHERE id = '${OFFICE}';`), 'office');
  const [today, yesterday] = [day(0), day(-1)];

  // ── Before ────────────────────────────────────────────────────────────────
  const oldPage = job({ started: "now() - interval '1 day'" });
  // What midday of today was at 9 in the morning: a time still to come.
  assert.equal(complete(oldPage, { actual_start_time: scalar("SELECT now() + interval '1 minute';") }, 'cds-red-1').success, true);
  assert.equal(filed(oldPage).order_ok, false);
  console.log(`[before] a time still to come, as midday was at 9 am: ${say(filed(oldPage))} (start after completion)`);
  const ignored = job({ started: "now() - interval '1 day'" });
  assert.equal(complete(ignored, { sprayed_on: today }, 'cds-red-2').success, true);
  assert.equal(filed(ignored).day, yesterday);
  console.log(`[before] sprayed_on ${today} against the earlier function (a new page, an older server): ${say(filed(ignored))} (the day is ignored)`);
  assert.match(smoke(), /SMOKE_FAIL/);

  const passes = [
    { day: `'${day(-4)}'`, acres: 20, start: "'06:10'", end: "'07:40'" },
    { day: `'${day(-2)}'`, acres: 10, start: "'06:20'", end: "'07:50'" }];
  // The callers that do not send sprayed_on, each in its own rolled-back transaction.
  const phoneJob = job({ started: "now() - interval '2 days'" });
  const queuedJob = job({ started: "now() - interval '2 days'" });
  const openPage = job({ started: "now() - interval '2 days'" });
  const bare = job();
  const noPlan = job({ started: "now() - interval '2 days'", planned: 0 });
  const passed = job({ started: "now() - interval '1 day'", passes });
  const phoneInfo = { wind_speed: '5', wind_direction: 'NW', temperature: '72.5', humidity: null, actual_gallons_applied: '20', notes: null, field_acres: [{ field_id: FIELD, acres_applied: 30 }] };
  const literal = (value) => `'${JSON.stringify(value)}'::jsonb`;
  const version = (j) => `(SELECT updated_at FROM public.jobs WHERE id = '${j}')`;
  const A = USERS.applicator;
  const callers = {
    'phone form, online': [A, `u := NULL; r := ${literal(phoneInfo)} || jsonb_build_object('expected_job_updated_at', ${version(phoneJob)});
      ${asUser(`r3 := public.complete_job('${phoneJob}', r, '${A}', 'cds-phone');`)}`],
    'phone form, sent twice': [A, `${asUser(`r3 := public.complete_job('${phoneJob}', ${literal(phoneInfo)}, '${A}', 'cds-phone'); r3 := jsonb_build_array(r3, public.complete_job('${phoneJob}', ${literal(phoneInfo)}, '${A}', 'cds-phone'));`)}`],
    'offline queue, stored, processed and both again': [A, `t2 := ${version(queuedJob)}::text;
      ${asUser(`r3 := jsonb_build_array(public.stage_offline_action('${id('a5')}', 'complete_job', '${queuedJob}', 1, '2026-12-03 12:00:00+00', ${literal(phoneInfo)}, 'cds-queue', t2::timestamptz));
      FOR n IN 1..2 LOOP r3 := r3 || public.process_offline_action('${id('a5')}', 'cds-queue'); END LOOP;
      r3 := r3 || public.stage_offline_action('${id('a5')}', 'complete_job', '${queuedJob}', 1, '2026-12-03 12:00:00+00', ${literal(phoneInfo)}, 'cds-queue', t2::timestamptz);`)}`],
    'online first, then the offline copy of it': [A, `t2 := ${version(queuedJob)}::text;
      ${asUser(`r3 := public.complete_job('${queuedJob}', ${literal(phoneInfo)}, '${A}', 'cds-queue');
      r3 := jsonb_build_array(r3, public.stage_offline_action('${id('a5')}', 'complete_job', '${queuedJob}', 1, '2026-12-03 12:00:00+00', ${literal(phoneInfo)}, 'cds-queue', t2::timestamptz));`)}`],
    'older open page, an earlier day at midday': [USERS.admin, `${asUser(call(openPage, { actual_start_time: `${day(-6)}T17:00:00.000Z` }, 'cds-page'))} r3 := r;`],
    'older open page, the start day (no time sent)': [USERS.admin, `${asUser(call(openPage, {}, 'cds-page'))} r3 := r;`],
    'older open page, a job with two recorded passes': [USERS.admin, `${asUser(call(passed, { actual_start_time: `${day(-2)}T17:00:00.000Z` }, 'cds-page'))} r3 := r;`],
    'an empty day, as if none was sent': [USERS.admin, `${asUser(call(openPage, { sprayed_on: null }, 'cds-page'))} r3 := r;`],
    'phone form, a job without planned acres': [A, asUser(`r3 := public.complete_job('${noPlan}', ${literal(phoneInfo)}, '${A}', 'cds-phone');`)],
    'Billing Office, every field confirmed': [OFFICE, `r2 := '${info({})}'::jsonb || jsonb_build_object('expected_job_updated_at', ${version(openPage)});
      ${asUser(`r3 := public.complete_job('${openPage}', r2, '${OFFICE}', 'cds-office');`)}`],
    'no start stored and none sent': [USERS.admin, `${asUser(call(bare, {}, 'cds-page'))} r3 := r;`],
  };
  const runCallers = () => Object.fromEntries(Object.entries(callers).map(([name, [uid, body]]) => [name, written(uid, body)]));
  const callersBefore = runCallers();
  for (const [name, w] of Object.entries(callersBefore)) {
    assert.ok(w.tables.application_records?.length && w.tables.job_applied_info && w.tables.idempotency_keys && w.tables.inventory_transactions, `${name} must complete: ${w.answer}`);
    assert.ok(!('job_applied_records' in w.tables), `${name}: completing must not write a pass`);
  }
  assert.match(callersBefore['offline queue, stored, processed and both again'].answer, /"status":"succeeded"/);

  // ── Refusals and apply ────────────────────────────────────────────────────
  const accessBefore = access(), oldBody = md5(SIG), implBody = md5(IMPL);
  const auto = applyFile(read(FILE), 'auto.sql', { oneTransaction: false });
  assert.notEqual(auto.status, 0);
  assert.match(auto.out, /COMPLETE_JOB_DAY_SPRAYED_NOT_IN_TRANSACTION/);
  // The same file, expecting a body the database does not have: what a changed function looks like to it.
  for (const pin of ['3dee6dec122e07ff0b789abf6f02ac85', 'b96f46e3e15ab6a5955667d1b68f905e', 'f9e738c22176b30f1ec10b041a68768b', '108aefcc7b180226a529a21447d0da8a']) {
    const drift = applyFile(read(FILE).replace(pin, '0'.repeat(32)), 'drift.sql');
    assert.notEqual(drift.status, 0);
    assert.match(drift.out, /COMPLETE_JOB_DAY_SPRAYED_PREFLIGHT/);
  }
  // The check after the change: a body that is not the reviewed one, or a rule that is not marked immutable, undoes everything.
  for (const [from, to] of [['fc29d8a22aa377459ac0dc40802a5ff5', '0'.repeat(32)], ['27c0ca82455be02c7d73d7878c84eaa7', '0'.repeat(32)], ['LANGUAGE sql\nIMMUTABLE', 'LANGUAGE sql\nSTABLE']]) {
    assert.ok(read(FILE).includes(from), from);
    assert.match(applyFile(read(FILE).replace(from, to), 'post.sql').out, /COMPLETE_JOB_DAY_SPRAYED_POSTFLIGHT/);
  }
  assert.equal(md5(SIG), oldBody);
  assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE proname = '_sprayed_day_start_20270503';"), '0');
  console.log('[refusals] statement by statement, a changed complete_job, body behind it, check or request form, and a wrong result after the change are refused; nothing replaced');
  applyAsOneMessage(FILE);
  const newBody = md5(SIG);
  assert.notEqual(newBody, oldBody);
  assert.match(applyFile(read(FILE), 'again.sql').out, /COMPLETE_JOB_DAY_SPRAYED_PREFLIGHT/);
  assert.equal(access(), accessBefore, 'grants, owner, security mode, arguments and return type stay as they were');
  assert.equal(md5(IMPL), implBody);
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(scalar(`SELECT has_function_privilege('${role}', '${RULE}(date,timestamptz,timestamptz)', 'EXECUTE');`), 'f');
  }
  console.log(`[apply] applied as one message; a second apply is refused; access unchanged; body ${newBody}`);

  const callersAfter = runCallers();
  for (const name of Object.keys(callers)) {
    assert.deepEqual(callersAfter[name], callersBefore[name], name);
    const tables = callersAfter[name].tables;
    console.log(`[same calls] ${name}: same answer, ${Object.values(tables).flat().length} rows in ${Object.keys(tables).length} written tables identical`);
  }

  // ── Days, by the real clock ───────────────────────────────────────────────
  const check = (name, options, over, want) => {
    const j = job(options);
    const key = `cds-day-${n}`;
    const passRows = () => scalar(`SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id), '[]'::jsonb) FROM public.job_applied_records p WHERE p.job_id = '${j}';`);
    const passesBefore = passRows();
    const answer = complete(j, over, key);
    assert.equal(answer.success, true, `${name}: ${JSON.stringify(answer)}`);
    const f = filed(j);
    assert.equal(f.day, over.sprayed_on, name);
    assert.ok(f.order_ok, `${name}: start after completion`);
    assert.deepEqual([f.status, f.records, f.gal, f.end], ['completed', 1, 7.5, null], name);
    if (want === 'now') assert.ok(f.real_now, name); else if (want) assert.equal(f.start, want, name);
    assert.equal(passRows(), passesBefore, `${name}: the passes must not change`);
    console.log(`[days] ${name}: ${say(f)}`);
    return { j, key, answer };
  };
  const startOfToday = scalar(`SELECT to_char(greatest(now() - interval '2 hours', date_trunc('day', now() ${TZ}) ${TZ}) ${TZ}, 'YYYY-MM-DD"T"HH24:MI:SS');`);
  check('started today', { started: `'${startOfToday}'::timestamp ${TZ}` }, { sprayed_on: today }, startOfToday);
  check('started 3 days ago, sprayed today', { started: "now() - interval '3 days'" }, { sprayed_on: today }, 'now');
  check('no stored start, sprayed today', {}, { sprayed_on: today }, 'now');
  check('an earlier day before the start', { started: "now() - interval '3 days'" }, { sprayed_on: day(-9) }, `${day(-9)}T12:00:00`);
  check('an earlier day after the start', { started: "now() - interval '9 days'" }, { sprayed_on: day(-2) }, `${day(-2)}T12:00:00`);
  check('the day it was started', { started: `'${day(-3)}T07:15:00'::timestamp ${TZ}` }, { sprayed_on: day(-3) }, `${day(-3)}T07:15:00`);
  check('the first day accepted', { started: "now() - interval '1 day'" }, { sprayed_on: '2020-01-01' }, '2020-01-01T12:00:00');
  check('two recorded passes, the later day confirmed', { started: "now() - interval '1 day'", passes }, { sprayed_on: day(-2) }, `${day(-2)}T12:00:00`);

  // One click on a job never started: start_job stamps the server's now, then the confirmed day decides.
  const oneClick = job({ status: 'scheduled' });
  attempt(USERS.admin, asUser(`r := public.start_job('${oneClick}', '${USERS.admin}', 'cds-start');`), { commit: true });
  assert.equal(complete(oneClick, { sprayed_on: day(-5) }, 'cds-one-click').success, true);
  assert.deepEqual([filed(oneClick).day, filed(oneClick).start], [day(-5), `${day(-5)}T12:00:00`]);
  console.log(`[days] started by the form, sprayed 5 days ago: ${say(filed(oneClick))}`);

  // Bad days and a day still to come.
  const open = job({ started: "now() - interval '1 day'" });
  const state = (j = open) => scalar(`SELECT md5(jsonb_build_array((SELECT to_jsonb(j) FROM public.jobs j WHERE id = '${j}'), (SELECT to_jsonb(a) FROM public.job_applied_info a WHERE job_id = '${j}'),
    (SELECT count(*) FROM public.application_records), (SELECT count(*) FROM public.idempotency_keys), (SELECT count(*) FROM public.inventory_transactions),
    (SELECT quantity_available FROM public.inventory WHERE product_id = '${PROD}'), (SELECT count(*) FROM public.activity_feed))::text);`);
  const untouched = state();
  const bad = ['2019-12-31', '0202-06-01', '0001-01-01', '', 20261225, true, [today], { day: today }, `${today}T09:00:00Z`, `${today} `, ` ${today}`, `${today}\n`, '12/25/2026', '2026-2-3', '2026-02-30', '2026-13-01', '0000-01-01', 'today', 'now', 'infinity'];
  for (const value of bad) assert.match(complete(open, { sprayed_on: value }, 'cds-bad'), /^refused: SPRAYED_ON_INVALID: .*Nothing was completed\.$/, JSON.stringify(value));
  for (const over of [{ actual_start_time: `${yesterday}T17:00:00Z` }, { actual_end_time: `${yesterday}T17:00:00Z` }]) {
    assert.match(complete(open, { sprayed_on: yesterday, ...over }, 'cds-bad'), /^refused: SPRAYED_ON_INVALID/);
  }
  const early = complete(open, { sprayed_on: '0202-06-01' }, 'cds-bad');
  assert.match(early, /is before 2020\. Check the year/);
  console.log(`[days] a mistyped year: ${early}`);
  const future = complete(open, { sprayed_on: day(1) }, 'cds-bad');
  assert.match(future, /^refused: SPRAYED_ON_FUTURE: .*Nothing was completed\.$/);
  assert.match(complete(open, { sprayed_on: '9999-12-31' }, 'cds-bad'), /^refused: SPRAYED_ON_FUTURE/);
  // Someone who may not complete it learns nothing more than before.
  assert.match(complete(open, { sprayed_on: today }, 'cds-bad', { uid: USERS.driver }), /^refused: Not authorized to complete this job$/);
  assert.match(complete(id('dead'), { sprayed_on: today }, 'cds-bad', { uid: USERS.applicator }), /^refused: Not authorized to complete this job$/);
  // Someone who may not complete a job gets the same answer whatever the day, the acres or the kind of job, also for a job that is not there.
  const others = { 'an ordinary job': job({ applicator: null }), 'a batch job': job({ applicator: null, path: 'batch' }), 'a job without planned acres': job({ applicator: null, planned: 0 }), 'no such job': id('dead') };
  const NO = 'Not authorized to complete this job', SELLER = 'This job needs its selling rep or job creator with Jobs access. Ask an admin for help.';
  const answers = {
    'an applicator who is not on it': [USERS.applicator, { 'an ordinary job': NO, 'a batch job': NO, 'a job without planned acres': NO, 'no such job': NO }],
    'a rep who is not its selling rep': [USERS.rep, { 'an ordinary job': SELLER, 'a batch job': 'BATCH_JOB_COMPLETION_FORBIDDEN: batch jobs close through field review', 'a job without planned acres': SELLER, 'no such job': `Job not found: ${id('dead')}` }],
    // Billing Office may complete the other two.
    'Billing Office': [OFFICE, { 'a batch job': NO, 'no such job': NO }],
  };
  const requests = [{}, { sprayed_on: today }, { sprayed_on: day(1) }, { sprayed_on: '0202-06-01' }, { sprayed_on: 'today' }, { sprayed_on: today, field_acres: [] }, { sprayed_on: yesterday, actual_end_time: `${yesterday}T17:00:00Z` }];
  for (const [who, [uid, kinds]] of Object.entries(answers)) {
    for (const [kind, said] of Object.entries(kinds)) {
      for (const over of requests) assert.equal(complete(others[kind], over, 'cds-bad', { uid }), `refused: ${said}`, `${who}, ${kind}: ${JSON.stringify(over)}`);
    }
    console.log(`[not theirs] ${who}: the same refusal without a day and with ${requests.length - 1} kinds of day, for ${Object.keys(kinds).length} kinds of job`);
  }
  // Every field's acres must be sent with a day; without a day a field left out keeps its planned acres, as before.
  for (const field_acres of [undefined, []]) {
    const left = complete(open, { sprayed_on: today, field_acres }, 'cds-bad');
    assert.match(left, /^refused: SPRAYED_ON_NEEDS_ACRES: .*Nothing was completed\.$/);
  }
  console.log(`[every field] ${complete(open, { sprayed_on: today, field_acres: [] }, 'cds-bad')}`);
  const two = job({ started: "now() - interval '1 day'" });
  psql(`SET session_replication_role = replica;
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${id('f2')}', '${FARM}', 'B far', 40, true);
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${two}', '${id('f2')}', 40, 1);`);
  assert.match(complete(two, { sprayed_on: today }, 'cds-bad'), /^refused: SPRAYED_ON_NEEDS_ACRES/, 'one of two fields sent');
  // The offline queue does not take the new item.
  const staged = attempt(USERS.applicator, asUser(`r := public.stage_offline_action('${id('a6')}', 'complete_job', '${open}', 1, now(), '{"sprayed_on":"${today}"}'::jsonb, 'cds-bad-queue', NULL);`));
  assert.match(staged, /PAYLOAD_INVALID: unsupported complete_job field/);
  assert.equal(state(), untouched);
  console.log(`[bad days] ${bad.length + 2} refused as not one plain day; ${future}; job, record, stock, feed and retry receipt unchanged`);
  const planFiled = job({ started: "now() - interval '1 day'" });
  assert.equal(complete(planFiled, { field_acres: [] }, 'cds-no-day-no-acres').success, true);
  assert.equal(filed(planFiled).gal, 20);
  // The same key is still free after a refusal.
  assert.equal(complete(open, { sprayed_on: today }, 'cds-bad').success, true);

  // Product and no planned acres: with a day sent it is refused; stock and the bill would take the full 20 Gal for any acres sprayed.
  const unplanned = state(noPlan);
  const refused = complete(noPlan, { sprayed_on: today }, 'cds-no-plan');
  assert.match(refused, /^refused: SPRAYED_ON_NEEDS_PLAN: .*Nothing was completed\.$/);
  assert.match(complete(noPlan, { sprayed_on: today }, 'cds-no-plan', { uid: USERS.driver }), /^refused: Not authorized to complete this job$/);
  // Nothing sprayed on it either: the answer it always gave.
  assert.match(complete(noPlan, { sprayed_on: today, field_acres: [{ field_id: FIELD, acres_applied: '0' }] }, 'cds-no-plan'), /^refused: NOTHING_SPRAYED/);
  assert.equal(state(noPlan), unplanned);
  const noProduct = job({ started: "now() - interval '1 day'", planned: 0, product: false });
  assert.equal(complete(noProduct, { sprayed_on: today }, 'cds-no-product').success, true);
  assert.deepEqual([filed(noProduct).day, filed(noProduct).gal], [today, 0]);
  psql(`SET session_replication_role = replica; UPDATE public.job_fields SET acres_to_treat = 80 WHERE job_id = '${noPlan}';`);
  const planned = complete(noPlan, { sprayed_on: today }, 'cds-no-plan');
  assert.equal(planned.success, true, JSON.stringify(planned));
  assert.equal(filed(noPlan).gal, 7.5);
  assert.deepEqual(complete(noPlan, { sprayed_on: today }, 'cds-no-plan'), planned);
  console.log(`[no plan] ${refused}; job, record, stock, feed and retry receipt unchanged; a job without product completes; with 80 planned acres entered the same key files 30 of 80 acres, 7.5 Gal`);

  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  console.log('[after] SMOKE_PASS_ROLLBACK');

  // ── Clock ─────────────────────────────────────────────────────────────────
  const sweep = scalar(`WITH nows AS (
      SELECT generate_series(d.day - interval '30 hours', d.day + interval '54 hours', interval '1 minute') AS t
        FROM (VALUES (timestamptz '2027-03-14 00:00 America/Chicago'), ('2026-11-01 00:00 America/Chicago'), ('2027-01-01 00:00 America/Chicago')) d(day)),
    c AS (SELECT t, (t ${TZ})::date AS today, (t ${TZ})::date + o AS day, s.started, ${RULE}((t ${TZ})::date + o, s.started, t) AS got
        FROM nows, generate_series(-3, 1) o,
          LATERAL (VALUES (NULL::timestamptz), (t), (t - interval '1 minute'), (t - interval '61 minutes'), (t - interval '24 hours'), (t - interval '60 hours'), (t + interval '1 second')) s(started))
    SELECT count(*) || ' cases, ' || count(*) FILTER (WHERE
        CASE WHEN day > today THEN got IS NOT NULL
             ELSE got IS NULL OR got > t OR (got ${TZ})::date <> day
               OR ((started ${TZ})::date = day AND started <= t AND got <> started)
               OR (day = today AND NOT coalesce((started ${TZ})::date = day AND started <= t, false) AND got <> t)
               OR (day < today AND NOT coalesce((started ${TZ})::date = day AND started <= t, false) AND (got ${TZ})::time <> '12:00')
        END) || ' wrong' FROM c;`);
  assert.match(sweep, /^\d{5,} cases, 0 wrong$/);
  console.log(`[clock] the rule, every minute of 84 hours around 3/14/2027, 11/1/2026 and 1/1/2027: ${sweep}`);

  // This database only: the functions that read the clock read proof.now instead.
  const CLOCKED = [SIG, IMPL, 'public._start_job_replay_impl_20261015(uuid,uuid,text)', 'public._stamp_job_completed_at()'];
  const originals = CLOCKED.map((sig) => [sig, md5(sig)]);
  psql(`CREATE FUNCTION public.proof_now() RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT current_setting('proof.now')::timestamptz $$;
    CREATE TABLE public.proof_defs AS SELECT oid::regprocedure::text AS sig, pg_get_functiondef(oid) AS def FROM pg_proc WHERE oid IN (${CLOCKED.map((s) => `'${s}'::regprocedure`).join(', ')});
    DO $$ DECLARE d text; BEGIN FOR d IN SELECT def FROM public.proof_defs LOOP EXECUTE regexp_replace(d, '\\mnow\\(\\)', 'public.proof_now()', 'g'); END LOOP; END $$;`);
  const at = (name, { clock, started, day: sprayed, start, startsHere }) => {
    const j = job({ started: started ? `'${started}'` : null, status: startsHere ? 'scheduled' : 'in_progress' });
    const key = `cds-clock-${n}`;
    if (startsHere) attempt(USERS.admin, `${settings(clock)} ${asUser(`r := public.start_job('${j}', '${USERS.admin}', '${key}-start');`)}`, { commit: true });
    const answer = complete(j, { sprayed_on: sprayed }, key, { clock });
    if (!start) { assert.match(String(answer), /^refused: SPRAYED_ON_FUTURE/, name); console.log(`[clock] ${name}: ${answer}`); return { j, key, answer }; }
    assert.equal(answer.success, true, `${name}: ${JSON.stringify(answer)}`);
    const f = filed(j);
    assert.deepEqual([f.day, f.start, f.order_ok], [sprayed, start, true], name);
    console.log(`[clock] ${name}: ${say(f)}`);
    return { j, key, answer };
  };
  at('9 am, started the day before, sprayed today', { clock: '2026-12-25 09:00 America/Chicago', started: '2026-12-24 16:00 America/Chicago', day: '2026-12-25', start: '2026-12-25T09:00:00' });
  at('evening, already the next day in UTC', { clock: '2026-12-25 21:00 America/Chicago', started: '2026-12-24 16:00 America/Chicago', day: '2026-12-25', start: '2026-12-25T21:00:00' });
  at('evening, a computer clock that is a day ahead', { clock: '2026-12-25 21:00 America/Chicago', started: '2026-12-25 16:00 America/Chicago', day: '2026-12-26' });
  at('page left open past midnight, started before it', { clock: '2026-12-26 00:05 America/Chicago', started: '2026-12-25 23:50 America/Chicago', day: '2026-12-25', start: '2026-12-25T23:50:00' });
  at('page left open past midnight, started by the form after it', { clock: '2026-12-26 00:05 America/Chicago', startsHere: true, day: '2026-12-25', start: '2026-12-25T12:00:00' });
  at('one minute past midnight, today', { clock: '2026-12-26 00:01 America/Chicago', started: '2026-12-25 23:50 America/Chicago', day: '2026-12-26', start: '2026-12-26T00:01:00' });
  at('spring change, just after it', { clock: '2027-03-14 03:05 America/Chicago', started: '2027-03-13 22:00 America/Chicago', day: '2027-03-14', start: '2027-03-14T03:05:00' });
  at('spring change, entered the day after', { clock: '2027-03-15 08:00 America/Chicago', started: '2027-03-15 07:00 America/Chicago', day: '2027-03-14', start: '2027-03-14T12:00:00' });
  at('fall change, the second 1:30 am', { clock: '2026-11-01T07:30:00Z', started: '2026-10-31 20:00 America/Chicago', day: '2026-11-01', start: '2026-11-01T01:30:00' });
  at('fall change, started at the first 1:30 am, done at the second', { clock: '2026-11-01T07:30:00Z', started: '2026-11-01T06:30:00Z', day: '2026-11-01', start: '2026-11-01T01:30:00' });
  at('fall change, entered the day after', { clock: '2026-11-02 08:00 America/Chicago', started: '2026-11-02 07:00 America/Chicago', day: '2026-11-01', start: '2026-11-01T12:00:00' });
  const late = at('two minutes before midnight, today', { clock: '2026-12-25 23:58 America/Chicago', started: '2026-12-24 16:00 America/Chicago', day: '2026-12-25', start: '2026-12-25T23:58:00' });
  const lateFiled = filed(late.j);
  assert.deepEqual(complete(late.j, { sprayed_on: '2026-12-25' }, late.key, { clock: '2026-12-26 00:03 America/Chicago' }), late.answer);
  const mismatch = complete(late.j, { sprayed_on: '2026-12-26' }, late.key, { clock: '2026-12-26 00:03 America/Chicago' });
  assert.equal(mismatch, 'refused: IDEMPOTENCY_INTENT_MISMATCH');
  assert.deepEqual(filed(late.j), lateFiled);
  console.log(`[clock] the same request again after midnight: the first answer, nothing new; the same key with another day: ${mismatch}`);
  psql('DO $$ DECLARE d text; BEGIN FOR d IN SELECT def FROM public.proof_defs LOOP EXECUTE d; END LOOP; END $$; DROP TABLE public.proof_defs; DROP FUNCTION public.proof_now();');
  assert.deepEqual(CLOCKED.map((sig) => [sig, md5(sig)]), originals);

  // ── Reverse ───────────────────────────────────────────────────────────────
  const kept = check('answered before the undo', { started: "now() - interval '3 days'" }, { sprayed_on: today }, 'now');
  // PostgreSQL reads an unquoted name in any letter case.
  for (const rule of [RULE, RULE.toUpperCase()]) {
    psql(`CREATE OR REPLACE FUNCTION public.proof_later_caller(d date) RETURNS timestamptz LANGUAGE plpgsql AS $$ BEGIN RETURN ${rule}(d, NULL, now()); END $$;`);
    const used = applyFile(REVERSE, 'reverse-used.sql');
    assert.match(used.out, /REVERSE_PREFLIGHT: still used by (public\.)?proof_later_caller\(date\)/, rule);
    assert.equal(md5(SIG), newBody);
  }
  psql('DROP FUNCTION public.proof_later_caller(date);');
  console.log('[reverse] refused by name while another function calls the rule');
  const rev = applyFile(REVERSE, 'reverse.sql');
  assert.equal(rev.status, 0, rev.out);
  assert.equal(md5(SIG), oldBody);
  assert.equal(access(), accessBefore);
  assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE proname = '_sprayed_day_start_20270503';"), '0');
  assert.deepEqual(complete(kept.j, { sprayed_on: today }, kept.key), kept.answer);
  assert.match(smoke(), /SMOKE_FAIL/);
  assert.match(applyFile(REVERSE, 'reverse-again.sql').out, /REVERSE_PREFLIGHT/);
  console.log('[reverse] the earlier body is back, access unchanged, an answer given before it is still returned; a second reverse is refused');

  console.log('\nCOMPLETE_JOB_DAY_SPRAYED_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
