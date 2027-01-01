#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270507170000_watchdog_reads_the_spray_record (the acre and re-entry warnings of a job finished
 * with Complete Job). Contract: docs/plans/2027-01-01-watchdog-spray-record-CONTRACT.md.
 *
 *   node scripts/smoke/prove-watchdog-spray-record-real-schema.mjs
 *
 * Builds the production baseline and every migration before this one in its own network-disabled container, finishes invented jobs with
 * the app's own function, runs the check before the apply (the wrong answers show) and after it, compares every line of the earlier body
 * with the line after, works out the answer for 1,200 random jobs on 300 fields and for 600 jobs with random acres on its own, runs the
 * contract's count, checks 60 of the random jobs one by one, times a big season, tries everything the migration and its undo must refuse,
 * undoes it and applies it again.
 * Invented data only. UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1 runs it in a container already built that far; KEEP_CONTAINER=1 keeps it.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-spray-record-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const STEM = '20270507170000_watchdog_reads_the_spray_record';
const PRIVATE = 'public._refresh_watchdog_flags_impl_20270503(uuid,numeric,numeric,text)';
const { admin: ADMIN, applicator: APP, rep: REP, driver: DRIVER } = USERS;

const TAG = randomUUID().slice(0, 8);
const TODAY_SQL = "(now() AT TIME ZONE 'America/Chicago')::date";
const say = (text) => console.log(text);
const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
/** Fixtures, written past the triggers. */
const seedSql = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const tail = (r) => (/WATCHDOG_RECORD_(?:PREFLIGHT|POSTFLIGHT|REVERSE): ([^\n]*)/.exec(r.stderr)?.[1] ?? /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => { const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }); return r.status === 0 ? 'applied' : tail(r); };
const runFile = (name) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n'), allowFailure: true }); return r.status === 0 ? 'undone' : tail(r); };
const undo = () => runFile('watchdog-reads-the-spray-record-reverse.sql');
const smoke = () => runFile('smoke-watchdog-reads-the-spray-record.sql');
/** Body, mode, settings, owner, grants, arguments with defaults and answer of the check, of the function every screen calls and of the one it reads. */
const functions = () => scalar(`SELECT string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proisstrict, p.proconfig, p.proowner::regrole, p.proacl,
    pg_get_function_arguments(p.oid), pg_get_function_result(p.oid)), ' / ' ORDER BY p.proname) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('_refresh_watchdog_flags_impl_20270503', 'refresh_watchdog_flags', '_job_sprayed_record_20270418');`);
const ledger = () => scalar('SELECT md5(string_agg(version || name, \',\' ORDER BY version)) FROM supabase_migrations.schema_migrations;');
/** Every row of what the check reads and writes, and of the money and stock beside it. */
const TABLES = ['jobs', 'job_fields', 'job_chemicals', 'job_applied_records', 'job_applied_record_fields', 'application_records', 'application_record_fields', 'invoices', 'invoice_items', 'inventory', 'inventory_transactions', 'watchdog_flags'];
const data = () => TABLES.map((t) => scalar(`SELECT md5(COALESCE(string_agg(md5(x::text), ',' ORDER BY x.id), '')) FROM public.${t} x;`)).join(' ');
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const call = (uid, expression) => ok(attempt(uid, `${asUser(`r := to_jsonb(${expression});`)} v := r::text;`, { commit: true }));
const refusal = (uid, statement) => attempt(uid, asUser(statement));

let PRODUCT, SHORT, TWIN, PLAIN;
const farm = (name) => { const id = randomUUID(); seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${id}', ${q(name)}, 1, true);`); return id; };
const field = (owner, name, acres = 80) => { const id = randomUUID(); seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ('${id}', '${owner}', ${q(name)}, ${acres}, true, 'IA');`); return id; };
let made = 0;
const ago = (days) => scalar(`SELECT ${TODAY_SQL} - ${days};`);
/** An ordinary job, scheduled `scheduled` days ago and finished with Complete Job as sprayed `sprayed` days ago on these acres.
 *  `unsent`: finished without sending the day or any acres, as the older office form does; a field of 0 acres then has a blank plan, saved as 0.
 *  `started`: the day Start was tapped; Complete Job then sends the acres and no day, as the phone does, and the record takes that day.
 *  `only`: the fields Complete Job sends, without a day, as the phone's card does; the others are filed at their plan. `plan`: planned acres, 80 unless named. */
function finished(customer, acres, scheduled, sprayed, { time = null, unsent = false, started = null, only = null, plan = {}, product = PRODUCT } = {}) {
  made += 1;
  const id = randomUUID(), list = Object.entries(acres);
  seedSql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, scheduled_time, status, created_by, total_acres, stock_path)
      VALUES ('${id}', 'FLA-${TAG}-${made}', '${customer}', '${ago(scheduled)}', ${time ? `'${time}'` : 'NULL'}, 'in_progress', '${ADMIN}', ${list.length * 80}, 'at_completion');
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${list.map(([f, a], i) => `('${id}', '${f}', ${plan[f] ?? (unsent ? a : 80)}, ${i})`).join(', ')};
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied) VALUES ('${id}', '${product}', 1, 'Gal', 1501, 503, 0, false);`);
  const filed = JSON.stringify(list.filter(([f]) => !only || only.includes(f)).map(([field_id, a]) => ({ field_id, acres_applied: String(a) })));
  if (started !== null) seedSql(`INSERT INTO public.job_applied_info (job_id, actual_start_time) VALUES ('${id}', ('${ago(started)}'::date + time '12:00') AT TIME ZONE 'America/Chicago');`);
  const sent = unsent ? "'{}'::jsonb" : `jsonb_build_object(${started === null && !only ? `'sprayed_on', '${ago(sprayed)}', ` : ''}'field_acres', '${filed}'::jsonb)`;
  call(ADMIN, `public.complete_job('${id}', ${sent}, '${ADMIN}', 'fla-c-${id}')`);
  if (started !== null) assert.equal(scalar(`SELECT application_date FROM public.application_records WHERE source_id = '${id}';`), ago(started)); // not the day it was sprayed
  return id;
}
/** As-applied entries of an ordinary job, at 9:00, as the job page saves them. */
function entries(job, sprayed, acres) {
  const id = randomUUID(), total = Object.values(acres).reduce((s, a) => s + a, 0);
  seedSql(`INSERT INTO public.job_applied_records (id, job_id, application_date, start_weather_time, applied_acres) VALUES ('${id}', '${job}', '${ago(sprayed)}', '09:00', ${total});
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) VALUES ${Object.entries(acres).map(([f, a]) => `('${id}', '${f}', ${a})`).join(', ')};
    UPDATE public.jobs SET applied_acres = ${total} WHERE id = '${job}';`);
  return job;
}

try {
  if (!REUSE) { buildContainer({ stopBefore: `${STEM}.sql` }); seedUsers(); }
  const [wasFunctions, wasLedger] = [functions(), ledger()];
  [PRODUCT, SHORT, TWIN, PLAIN] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  seedSql(`INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active, rei_hours, epa_registration)
      VALUES ('${PRODUCT}', 'Invented product ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', 5, 15, 15, 15, 1, true, 48, 'EPA-FLA'),
        ('${SHORT}', 'Invented 4 hour product ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', 5, 15, 15, 15, 1, true, 4, 'EPA-FLB'),
        ('${TWIN}', 'A product of the same hours ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', 5, 15, 15, 15, 1, true, 48, 'EPA-FLC'),
        ('${PLAIN}', 'Invented product without a re-entry time ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', 5, 15, 15, 15, 1, true, NULL, 'EPA-FLD');
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${PRODUCT}', 'Main Warehouse', 'Gal', 100000, 0, 0), ('${SHORT}', 'Main Warehouse', 'Gal', 100000, 0, 0), ('${PLAIN}', 'Main Warehouse', 'Gal', 100000, 0, 0);`);
  const MILLER = farm('Miller Farm'), OLSON = farm('Olson Farm');

  // ── The jobs: what the check says of each before and after, "none" when nothing ─────────────────────────────────
  const looked = {}, wanted = {};
  const watch = (name, job, before, after = before) => { looked[name] = job; wanted[name] = { before, after }; };
  const lone = (name) => field(MILLER, name);
  const [A, B] = [lone('Acre A'), lone('Acre B')];
  watch('typed 120 of 160 acres', finished(MILLER, { [A]: 80, [B]: 40 }, 200, 200), 'none', 'acres 120 of 160.00');
  watch('typed 155.5 of 160 acres', finished(MILLER, { [A]: 80, [B]: 75.5 }, 180, 180), 'none');
  const [P1, P2] = [field(MILLER, 'Part one', 100), field(MILLER, 'Part two', 96.37)];
  watch('one entry of 119.15 acres, 195.2 typed', entries(finished(MILLER, { [P1]: 100, [P2]: 95.2 }, 160, 160), 160, { [P1]: 100, [P2]: 19.15 }), 'acres 119.15 of 196.37');
  watch('entries of all 196.37 acres, 120 typed', entries(finished(MILLER, { [P1]: 100, [P2]: 20 }, 140, 140), 140, { [P1]: 100, [P2]: 96.37 }), 'none', 'acres 120 of 196.37');
  // A line by the entries stays, whatever the record says: nobody may have typed its acres.
  watch('entries of 120 acres, the planned 160 filed', entries(finished(MILLER, { [A]: 80, [B]: 80 }, 220, 220, { unsent: true }), 220, { [A]: 80, [B]: 40 }), 'acres 120 of 160.00');
  watch('entries of 155 acres, the planned 160 filed', entries(finished(MILLER, { [A]: 80, [B]: 80 }, 240, 240, { unsent: true }), 240, { [A]: 80, [B]: 75 }), 'none');
  // The phone sent one field's acres, and the other was filed at its plan unseen. With a blank plan that is the field's total acres.
  watch('75 typed for one field, entries of 75 and 40', entries(finished(MILLER, { [A]: 75, [B]: 80 }, 260, 260, { only: [A] }), 260, { [A]: 75, [B]: 40 }), 'acres 115 of 160.00');
  watch('the same with a blank plan', entries(finished(MILLER, { [A]: 75, [B]: 80 }, 280, 280, { only: [A], plan: { [B]: 'NULL' } }), 280, { [A]: 75, [B]: 40 }), 'acres 115 of 160.00');
  watch('75 and 78 typed, entries of 75 and 40', entries(finished(MILLER, { [A]: 75, [B]: 78 }, 300, 300), 300, { [A]: 75, [B]: 40 }), 'acres 115 of 160.00');
  watch('the plan changed after it was finished', entries(finished(MILLER, { [A]: 80, [B]: 80 }, 320, 320, { unsent: true }), 320, { [A]: 75, [B]: 40 }), 'acres 115 of 160.00');
  seedSql(`UPDATE public.job_fields SET acres_to_treat = 70 WHERE job_id = '${looked['the plan changed after it was finished']}';`);
  /** Its record with another day, and the job itself changed after it was finished. */
  const dated = (job, day) => { seedSql(`UPDATE public.application_records SET application_date = ${day} WHERE source_id = '${job}';`); return job; };
  const changed = (job, to) => { seedSql(`UPDATE public.jobs SET ${to} WHERE id = '${job}';`); return job; };
  /** Its record as the app filed it before it kept the sprayed acres. */
  const older = (job) => { seedSql(`UPDATE public.application_records SET sprayed_revision = NULL, planned_acres = NULL WHERE source_id = '${job}';`); return job; };
  {
    const old = older(entries(finished(MILLER, { [A]: 80, [B]: 80 }, 120, 120), 120, { [A]: 80, [B]: 20 }));
    watch('entries of 100 acres, an older record of the planned 160', old, 'acres 100 of 160.00');
    const tank = randomUUID();
    seedSql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, stock_path) VALUES ('${tank}', 'FLA-${TAG}-tank', '${MILLER}', '${ago(100)}', 'completed', '${ADMIN}', 'batch');
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES ('${tank}', '${A}', 80), ('${tank}', '${B}', 80);
      WITH filed AS (INSERT INTO public.application_records (record_number, source_type, source_id, job_applied_record_id, customer_id, field_id, application_date, total_acres, planned_acres, sprayed_revision)
          VALUES ('FLA-${TAG}-pass', 'job', '${tank}', gen_random_uuid(), '${MILLER}', '${A}', '${ago(100)}', 40, 40, 1) RETURNING id)
        INSERT INTO public.application_record_fields (application_record_id, field_id, acres) SELECT id, '${A}', 40 FROM filed;`);
    watch('a tank job, 100 acres in its passes', entries(tank, 100, { [A]: 80, [B]: 20 }), 'acres 100 of 160.00');
  }
  /** Two jobs on one field, 48 hour re-entry: [scheduled, sprayed] days ago of each. `of`: what the check says of the first one, before and after. */
  const two = (name, first, second, before, after, more = {}) => {
    const f = lone(name), one = finished(MILLER, { [f]: 80 }, ...first, more.first);
    if (more.of) watch(`${name} (the first)`, one, ...more.of);
    watch(name, finished(MILLER, { [f]: 80 }, ...second, more.second), before, after);
  };
  two('sprayed a day apart, scheduled 30 days apart', [40, 11], [10, 10], 'none', 'entry 24.0 h');
  // The record's day may be the day the job was started or recorded, so it never takes a warning away.
  two('scheduled a day apart, sprayed 30 days apart', [11, 40], [10, 10], 'entry 24.0 h');
  two('sprayed on time, recorded 10 days late with no day sent', [20, 20], [19, 19], 'entry 24.0 h', undefined, { first: { started: 10 }, of: ['none'] });
  two('started two days before it was sprayed, the next job the day after', [12, 12], [11, 11], 'entry 24.0 h', undefined, { first: { started: 14 }, of: ['none'] });
  two('sprayed on the days scheduled', [11, 11], [10, 10], 'entry 24.0 h', undefined);
  two('scheduled times are kept', [11, 12], [10, 11], 'entry 30.0 h', undefined, { first: { time: '08:00' }, second: { time: '14:00' } });
  two('scheduled first, sprayed second', [12, 9], [11, 10], 'entry 24.0 h', undefined, { of: ['none', 'entry 24.0 h'] });
  two('dismissed', [11, 40], [10, 10], 'entry 24.0 h', undefined);
  two('dismissed, and the record days are nearer', [11, 10], [10, 10], 'entry 24.0 h', undefined);
  // Both sprayed on one day: the record does not say which came first, so the order is the one they were scheduled in. A line by the schedule stays as it is.
  two('a day apart, both sprayed on one day', [11, 10], [10, 10], 'entry 24.0 h', undefined, { of: ['none'] });
  two('a day apart, both sprayed later on one day', [11, 8], [10, 8], 'entry 24.0 h', undefined, { of: ['none'] });
  two('30 days apart, both sprayed on one day', [40, 10], [10, 10], 'none', 'entry 0.0 h', { of: ['none'] });
  two('30 days apart, one day, the times of day the other way round', [40, 10], [10, 10], 'none', 'entry 0.0 h', { first: { time: '14:00' }, second: { time: '08:00' }, of: ['none'] });
  two('a day apart, one day, the times of day the other way round', [11, 10], [10, 10], 'entry 18.0 h', undefined, { first: { time: '14:00' }, second: { time: '08:00' }, of: ['none'] });
  two('scheduled for one day, no times', [10, 10], [10, 10], 'none', undefined, { of: ['none'] });
  two('scheduled for one day, 8:00 and 14:00', [10, 10], [10, 10], 'entry 6.0 h', undefined, { first: { time: '08:00' }, second: { time: '14:00' }, of: ['none'] });
  {
    const [s, t] = [lone('Entry first'), lone('Entry second')];
    entries(finished(MILLER, { [s]: 80 }, 10, 10), 10, { [s]: 80 });
    watch('an entry at 9:00 and a job scheduled the day after, on one day', finished(MILLER, { [s]: 80 }, 9, 10), 'entry 15.0 h');
    watch('a job scheduled the day before and an entry at 9:00, on one day (the first)', finished(MILLER, { [t]: 80 }, 11, 10), 'none');
    watch('a job scheduled the day before and an entry at 9:00, on one day', entries(finished(MILLER, { [t]: 80 }, 10, 10), 10, { [t]: 80 }), 'entry 33.0 h');
    // The job before has an entry for one day and a record of another: whichever is the later one before this job counts.
    const [p, r] = [lone('Entry, then record'), lone('Entry, late record')];
    entries(finished(MILLER, { [p]: 80 }, 13, 11), 13, { [p]: 40 });
    watch('the job before: an entry, and a record two days later', finished(MILLER, { [p]: 80 }, 10, 10), 'none', 'entry 24.0 h');
    entries(finished(MILLER, { [r]: 80 }, 11, 11, { started: 5 }), 11, { [r]: 80 });
    watch('the job before: an entry, and a record after this job', finished(MILLER, { [r]: 80 }, 10, 10), 'entry 15.0 h');
    // This job has only its record's day, and the job before an entry at 9:00 on that day. The order is the one they were scheduled in.
    const [a, b, c, d] = ['Entry on the record day', 'The other way round', 'Entry on the record day, by job', 'A pass the day before too'].map(lone);
    entries(finished(MILLER, { [a]: 80 }, 40, 30), 10, { [a]: 80 });
    watch('an entry at 9:00 of a job scheduled before, on the record day', finished(MILLER, { [a]: 80 }, 20, 10), 'none', 'entry 0.0 h');
    entries(finished(MILLER, { [b]: 80 }, 20, 30), 10, { [b]: 80 });
    watch('an entry at 9:00 of a job scheduled after, on the record day', finished(MILLER, { [b]: 80 }, 40, 10), 'none');
    seedSql(`INSERT INTO public.job_applied_records (job_id, application_date, start_weather_time, applied_acres) VALUES ('${finished(MILLER, { [c]: 80 }, 40, 30)}', '${ago(10)}', '09:00', 80);`);
    watch('the same with an entry that names no field', finished(MILLER, { [c]: 80 }, 20, 10), 'none', 'entry 0.0 h');
    entries(entries(finished(MILLER, { [d]: 80 }, 20, 30), 11, { [d]: 80 }), 10, { [d]: 80 });
    watch('passes on the day before and on the record day, of a job scheduled after', finished(MILLER, { [d]: 80 }, 40, 10), 'none', 'entry 15.0 h');
  }
  {
    // Two jobs before this one. The line by the schedule stays, whatever a record day says of the other job; without it the nearest one shows, and of two
    // at one time the one with the longer re-entry time.
    const [a, b, c, g] = ['A real and a late one', 'Only the late one', 'Two at one time', 'Two at other times of day'].map(lone);
    const late = (f) => finished(MILLER, { [f]: 80 }, 50, 50, { started: 10, product: SHORT }); // sprayed 50 days ago, recorded 10 days ago
    finished(MILLER, { [a]: 80 }, 11, 11); late(a);
    watch('48 hours from the day before, and 4 hours recorded late today', finished(MILLER, { [a]: 80 }, 10, 10), 'entry 24.0 h');
    late(b);
    watch('only 4 hours recorded late today', finished(MILLER, { [b]: 80 }, 10, 10), 'none', 'entry 0.0 h');
    late(c); finished(MILLER, { [c]: 80 }, 40, 10);
    watch('4 and 48 hours, both recorded today', finished(MILLER, { [c]: 80 }, 10, 10), 'none', 'entry 0.0 h');
    // Three on one record day, this one at 8:00: 4 hours scheduled at 14:00, "6 hours after" it, and 48 hours at 8:00. Both read 0, so the longer one shows.
    finished(MILLER, { [g]: 80 }, 40, 10, { time: '14:00', product: SHORT }); finished(MILLER, { [g]: 80 }, 30, 10, { time: '08:00' });
    watch('4 hours at 14:00 and 48 hours at 8:00, both recorded today', finished(MILLER, { [g]: 80 }, 10, 10, { time: '08:00' }), 'none', 'entry 0.0 h');
  }
  {
    // Older records: their day counts, but they do not say that a field the entries leave out was sprayed.
    const [a, b, c] = ['Older', 'Older, left out', 'Older, in the log'].map(lone);
    older(finished(MILLER, { [a]: 80 }, 40, 11));
    watch('older records, a day apart', older(finished(MILLER, { [a]: 80 }, 10, 10)), 'none', 'entry 24.0 h');
    older(entries(finished(MILLER, { [b]: 80, [c]: 80 }, 11, 11), 11, { [c]: 80 }));
    watch('an older record of the job before, whose log leaves out the field', finished(MILLER, { [b]: 80 }, 10, 10), 'none');
  }
  {
    // A day on the record that cannot be right is left out, and the check goes on. A job without another day then has its schedule.
    const [a, b, c, d] = ['Year 294276 before', 'Year 294276 now', 'Next week', 'Year 2019'].map(lone);
    dated(finished(MILLER, { [a]: 80 }, 11, 11), "'294276-12-31'");
    watch('the job before has a record of the year 294276', finished(MILLER, { [a]: 80 }, 10, 10), 'entry 24.0 h');
    finished(MILLER, { [b]: 80 }, 40, 11);
    watch('a record of the year 294276', dated(finished(MILLER, { [b]: 80 }, 10, 10), "'294276-12-31'"), 'none', 'entry 24.0 h');
    dated(finished(MILLER, { [c]: 80 }, 40, 40), `${TODAY_SQL} + 7`);
    watch('records of next week', dated(finished(MILLER, { [c]: 80 }, 10, 10), `${TODAY_SQL} + 8`), 'none');
    dated(finished(MILLER, { [d]: 80 }, 40, 40), "'2019-12-30'");
    watch('records of 2019', dated(finished(MILLER, { [d]: 80 }, 10, 10), "'2019-12-31'"), 'none');
    // Two products of the job before with the same hours: the first by name.
    const e = lone('Same hours'), before = finished(MILLER, { [e]: 80 }, 40, 11);
    seedSql(`INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit) VALUES ('${before}', '${TWIN}', 1, 'Gal');`);
    watch('two products with the same hours', finished(MILLER, { [e]: 80 }, 10, 10), 'none', 'entry 24.0 h');
  }
  {
    // Which jobs count. Each pair was sprayed a day apart and scheduled 30 days apart, so only the record shows it.
    const [a, b, c, d, e] = ['Deleted before', 'Deleted now', 'Invoiced', 'In progress before', 'In progress now'].map(lone);
    changed(finished(MILLER, { [a]: 80 }, 40, 11), 'deleted_at = now()');
    watch('the job before was deleted', finished(MILLER, { [a]: 80 }, 10, 10), 'none');
    finished(MILLER, { [b]: 80 }, 40, 11);
    watch('a deleted job', changed(finished(MILLER, { [b]: 40 }, 10, 10), 'deleted_at = now()'), 'none');
    changed(finished(MILLER, { [c]: 80 }, 40, 11), "status = 'invoiced'");
    watch('both invoiced', changed(finished(MILLER, { [c]: 40 }, 10, 10), "status = 'invoiced'"), 'none', 'acres 40 of 80.00 + entry 24.0 h');
    changed(finished(MILLER, { [d]: 80 }, 40, 11), "status = 'in_progress'");
    watch('the job before is in progress', finished(MILLER, { [d]: 80 }, 10, 10), 'none');
    finished(MILLER, { [e]: 80 }, 40, 11);
    watch('a job in progress', changed(finished(MILLER, { [e]: 40 }, 10, 10), "status = 'in_progress'"), 'none');
    // The fields' acres are not known, so there is nothing to compare the record's with.
    watch('a field without acres', finished(MILLER, { [field(MILLER, 'No acres', null)]: 40, [lone('With acres')]: 40 }, 340, 340), 'none');
    // Two completion records on both jobs: the earliest is read. The later ones say 80 acres, five days ago.
    const t = lone('Two records');
    const twice = (job) => { seedSql(`WITH more AS (INSERT INTO public.application_records (record_number, source_type, source_id, customer_id, field_id, application_date, total_acres, planned_acres, sprayed_revision, created_at)
          SELECT record_number || '-2', source_type, source_id, customer_id, field_id, '${ago(5)}', 80, 80, 1, created_at + interval '1 minute' FROM public.application_records WHERE source_id = '${job}' RETURNING id)
        INSERT INTO public.application_record_fields (application_record_id, field_id, acres) SELECT id, '${t}', 80 FROM more;`); return job; };
    twice(finished(MILLER, { [t]: 80 }, 40, 11));
    watch('two completion records on each job', twice(finished(MILLER, { [t]: 40 }, 10, 10)), 'none', 'acres 40 of 80.00 + entry 24.0 h');
  }
  /** What the line says of the job before. */
  const names = { '48 hours from the day before, and 4 hours recorded late today': ['prior_rei_hours', '48'], 'only 4 hours recorded late today': ['prior_rei_hours', '4'], '4 and 48 hours, both recorded today': ['prior_rei_hours', '48'],
    '4 hours at 14:00 and 48 hours at 8:00, both recorded today': ['prior_rei_hours', '48'],
    'two products with the same hours': ['prior_product', `A product of the same hours ${TAG}`] };
  {
    // A field filed at 0 beside another: typed as not sprayed, or left blank on the plan. The record reads the same, and the warning stays.
    const [s, t] = [lone('At 0 now'), lone('Sprayed now')];
    finished(MILLER, { [s]: 80 }, 11, 11);
    watch('the field typed at 0', finished(MILLER, { [s]: 0, [t]: 80 }, 10, 10), 'entry 24.0 h', 'acres 80 of 160.00 + entry 24.0 h');
    const [u, w] = [lone('At 0 before'), lone('Sprayed before')];
    finished(MILLER, { [u]: 0, [w]: 80 }, 11, 11);
    watch('the job before has the field typed at 0', finished(MILLER, { [u]: 80 }, 10, 10), 'entry 24.0 h');
    const [v, y] = [lone('Blank now'), lone('Planned now')];
    finished(MILLER, { [v]: 80 }, 11, 11);
    const blank = finished(MILLER, { [v]: 0, [y]: 80 }, 10, 10, { unsent: true });
    assert.equal(scalar(`SELECT string_agg(trim_scale(f.acres)::text, ' ' ORDER BY f.acres) || ' ' || max(r.sprayed_revision) FROM public.application_records r JOIN public.application_record_fields f ON f.application_record_id = r.id WHERE r.source_id = '${blank}';`), '0 80 1');
    watch('the field left blank on the plan', blank, 'entry 24.0 h', 'acres 80 of 160.00 + entry 24.0 h');
    // One entry, of the other field only: the record says both were sprayed.
    const [c, d] = [lone('Left out of the log'), lone('In the log')];
    finished(MILLER, { [c]: 80 }, 11, 11);
    watch('the log leaves out a field that was sprayed', entries(finished(MILLER, { [c]: 80, [d]: 80 }, 10, 10), 10, { [d]: 80 }), 'acres 80 of 160.00', 'acres 80 of 160.00 + entry 24.0 h');
    const [e, g] = [lone('Left out before'), lone('In the log before')];
    watch('that job before', entries(finished(MILLER, { [e]: 80, [g]: 80 }, 11, 11), 11, { [g]: 80 }), 'acres 80 of 160.00');
    watch('the log of the job before leaves out the field', finished(MILLER, { [e]: 80 }, 10, 10), 'none', 'entry 24.0 h');
    const [h, k] = [lone('In neither'), lone('In both')];
    finished(MILLER, { [h]: 80 }, 11, 11);
    watch('the log and the record both leave the field out', entries(finished(MILLER, { [h]: 0, [k]: 80 }, 10, 10), 10, { [k]: 80 }), 'acres 80 of 160.00');
    // An entry of the job before that shows no spraying: the weather only, with no field and 0 or blank acres.
    const logged = (job, day, acres) => seedSql(`INSERT INTO public.job_applied_records (job_id, application_date, start_weather_time, applied_acres) VALUES ('${job}', '${ago(day)}', '09:00', ${acres});`);
    for (const [acres, name] of [[0, '0 acres'], ['NULL', 'blank acres']]) {
      const l = lone(`Weather only, ${name}`);
      logged(finished(MILLER, { [l]: 80 }, 11, 11), 11, acres);
      watch(`the job before has a weather entry only, ${name}`, finished(MILLER, { [l]: 80 }, 10, 10), 'none', 'entry 24.0 h');
    }
    // Filed at 0 by the job before: it counts, unless that job has any entry, also one with only the weather.
    for (const weather of [false, true]) {
      const [l, o] = [lone(`Filed at 0, weather ${weather}`), lone(`Beside it, weather ${weather}`)], zero = finished(MILLER, { [l]: 0, [o]: 80 }, 40, 11);
      if (weather) logged(zero, 11, 0);
      watch(`the job before filed the field at 0, ${weather ? 'and has a weather entry' : 'without an entry'}`, finished(MILLER, { [l]: 80 }, 10, 10), 'none', weather ? 'none' : 'entry 24.0 h');
    }
    // An entry that does show spraying, all of it after this job: the job before was sprayed later, with or without its field on the entry.
    const [m, n] = [lone('Sprayed later'), lone('Sprayed later, by field')];
    logged(finished(MILLER, { [m]: 80 }, 11, 11), 5, 80);
    watch('the job before was sprayed later by its entry', finished(MILLER, { [m]: 80 }, 10, 10), 'none');
    entries(finished(MILLER, { [n]: 80 }, 11, 11), 5, { [n]: 80 });
    watch('the job before was sprayed later by its entry for the field', finished(MILLER, { [n]: 80 }, 10, 10), 'none');
    const x = lone('Entries');
    entries(finished(MILLER, { [x]: 80 }, 40, 40), 11, { [x]: 80 });
    watch('both with as-applied entries', entries(finished(MILLER, { [x]: 80 }, 30, 30), 10, { [x]: 80 }), 'entry 24.0 h');
  }
  const sweep = (uid = ADMIN, job = null) => call(uid, `public.refresh_watchdog_flags(p_job_id => ${job ? `'${job}'::uuid` : 'NULL'})`);
  const saidOf = (job) => scalar(`SELECT COALESCE(string_agg(CASE flag_type WHEN 'acre_divergence' THEN 'acres ' || (detail->>'applied_acres') || ' of ' || (detail->>'boundary_acres')
      ELSE 'entry ' || (detail->>'hours_since_prior') || ' h' END, ' + ' ORDER BY flag_type), 'none') FROM public.watchdog_flags WHERE job_id = '${job}' AND flag_type IN ('acre_divergence', 'rei_not_cleared');`);
  const check = (when) => {
    for (const [name, job] of Object.entries(looked)) assert.equal(saidOf(job), wanted[name][when], `${when}: ${name}`);
    for (const [name, [key, value]] of Object.entries(names)) if (wanted[name][when] !== 'none') assert.equal(scalar(`SELECT detail->>'${key}' FROM public.watchdog_flags WHERE job_id = '${looked[name]}' AND flag_type = 'rei_not_cleared';`), value, `${when}: ${name}`);
  };
  /** Every flag of another kind, word for word. */
  const others = () => scalar(`SELECT count(*) || ' ' || md5(string_agg(concat_ws('|', w.natural_key, w.severity, w.message, w.detail::text), ',' ORDER BY w.natural_key)) FROM public.watchdog_flags w
    WHERE w.flag_type NOT IN ('acre_divergence', 'rei_not_cleared');`);
  // Both other kinds of warning, to be kept: a rate over the label, and a job billed twice.
  seedSql(`UPDATE public.products SET max_label_rate = 1, max_label_rate_unit = 'gal' WHERE id = '${PRODUCT}';
    UPDATE public.job_chemicals SET rate_per_acre = 2, rate_unit = 'gal' WHERE job_id = '${looked['typed 120 of 160 acres']}';
    INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, job_id, created_by)
      SELECT 'FLA-${TAG}-' || n, '${MILLER}', 'field_application', 'draft', ${TODAY_SQL}, '${looked['typed 155.5 of 160 acres']}', '${ADMIN}' FROM generate_series(1, 2) n;`);

  // ── Random jobs ─────────────────────────────────────────────────────────────────────────────────────────────────
  // 300 fields, four jobs on each, of two products each, every product of a field with its own re-entry time: scheduled, recorded and entered on any of
  // 21 days, with or without times, some without an as-applied entry, some with an older record.
  const DAY = `${TODAY_SQL} - 80 + floor(random() * 21)::int`;
  seedSql(`SELECT setseed(0.4242);
    CREATE TABLE public._proof_pairs AS SELECT n, k, gen_random_uuid() AS job, gen_random_uuid() AS rec, gen_random_uuid() AS entry, ${DAY} AS scheduled, ${DAY} AS sprayed,
        (ARRAY[NULL, '08:00', '14:00'])[1 + floor(random() * 3)::int]::time AS at, random() < 0.4 AS has_entry, ${DAY} AS entered_on, (ARRAY[NULL, '09:00'])[1 + floor(random() * 2)::int]::time AS entered,
        (ARRAY[0, 80, 80, 80])[1 + floor(random() * 4)::int] AS acres, random() < 0.15 AS older FROM generate_series(1, 300) n CROSS JOIN generate_series(1, 4) k;
    CREATE TABLE public._proof_products AS SELECT i, gen_random_uuid() AS id, i * 12 AS rei FROM generate_series(1, 8) i;
    CREATE TABLE public._proof_mix AS SELECT n, (row_number() OVER (PARTITION BY n ORDER BY random()) + 1) / 2 AS k, id, rei FROM generate_series(1, 300) n CROSS JOIN public._proof_products;
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, rei_hours, is_active) SELECT id, 'Invented ' || rei || ' hour product ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', rei, true FROM public._proof_products;
    CREATE TABLE public._proof_fields AS SELECT n, gen_random_uuid() AS id FROM generate_series(1, 300) n;
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) SELECT id, '${OLSON}'::uuid, 'Random ' || n, 80 FROM public._proof_fields;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, scheduled_time, status, created_by) SELECT job, 'FLR-${TAG}-' || n || '-' || k, '${OLSON}'::uuid, scheduled, at, 'completed', '${ADMIN}'::uuid FROM public._proof_pairs;
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) SELECT job, id, 80 FROM public._proof_pairs JOIN public._proof_fields USING (n);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit) SELECT job, id, 1, 'Gal' FROM public._proof_pairs JOIN public._proof_mix USING (n, k);
    INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, application_date, total_acres, planned_acres, sprayed_revision) SELECT rec, 'FLR-${TAG}-' || n || '-' || k, 'job', job, '${OLSON}'::uuid, sprayed, acres, 80, CASE WHEN older THEN NULL ELSE 1 END FROM public._proof_pairs;
    INSERT INTO public.application_record_fields (application_record_id, field_id, acres) SELECT rec, id, acres FROM public._proof_pairs JOIN public._proof_fields USING (n);
    INSERT INTO public.job_applied_records (id, job_id, application_date, start_weather_time, applied_acres) SELECT entry, job, entered_on, entered, 80 FROM public._proof_pairs WHERE has_entry;
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) SELECT entry, id, 80 FROM public._proof_pairs JOIN public._proof_fields USING (n) WHERE has_entry;`);
  // 600 jobs on two fields of 100 acres each. Of each field: its plan, the acres on the record (the plan or others), and its entry, if any.
  seedSql(`SELECT setseed(0.2424);
    CREATE TABLE public._proof_acres AS SELECT n, k, spot, planned, CASE WHEN typed THEN value ELSE planned END AS filed, entered FROM (
      SELECT n, k, gen_random_uuid() AS spot, (ARRAY[60, 100])[1 + floor(random() * 2)::int]::numeric AS planned, random() < 0.6 AS typed, (ARRAY[50, 96.5, 99])[1 + floor(random() * 3)::int]::numeric AS value,
        (ARRAY[NULL, 40, 96.5, 99, 100])[1 + floor(random() * 5)::int]::numeric AS entered FROM generate_series(1, 600) n CROSS JOIN generate_series(1, 2) k) x;
    CREATE TABLE public._proof_acre_jobs AS SELECT n, gen_random_uuid() AS job, gen_random_uuid() AS rec, gen_random_uuid() AS entry, COALESCE(sum(entered), 0) AS entered, sum(filed) AS filed, sum(planned) AS planned FROM public._proof_acres GROUP BY n;
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) SELECT spot, '${OLSON}'::uuid, 'Acres ' || n || ' ' || k, 100 FROM public._proof_acres;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, applied_acres) SELECT job, 'FLC-${TAG}-' || n, '${OLSON}'::uuid, ${TODAY_SQL} - 70, 'completed', '${ADMIN}'::uuid, entered FROM public._proof_acre_jobs;
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) SELECT job, spot, a.planned FROM public._proof_acres a JOIN public._proof_acre_jobs USING (n);
    INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, application_date, total_acres, planned_acres, sprayed_revision) SELECT rec, 'FLC-${TAG}-' || n, 'job', job, '${OLSON}'::uuid, ${TODAY_SQL} - 70, filed, planned, 1 FROM public._proof_acre_jobs;
    INSERT INTO public.application_record_fields (application_record_id, field_id, acres) SELECT rec, spot, a.filed FROM public._proof_acres a JOIN public._proof_acre_jobs USING (n);
    INSERT INTO public.job_applied_records (id, job_id, application_date, applied_acres) SELECT entry, job, ${TODAY_SQL} - 70, entered FROM public._proof_acre_jobs WHERE entered > 0;
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) SELECT entry, spot, a.entered FROM public._proof_acres a JOIN public._proof_acre_jobs USING (n) WHERE a.entered > 0;`);

  // ── Before ──────────────────────────────────────────────────────────────────────────────────────────────────────
  assert.match(smoke(), /SMOKE_FAIL/);
  sweep();
  seedSql(`INSERT INTO public.watchdog_flag_dismissals (flag_id, dismissed_by, resolution) SELECT w.id, '${ADMIN}', 'looks_fine' FROM public.watchdog_flags w WHERE w.flag_type = 'rei_not_cleared' AND w.job_id IN ('${looked.dismissed}', '${looked['dismissed, and the record days are nearer']}');`);
  const dismissedOnFile = () => scalar(`SELECT count(*) FROM public.watchdog_flags w JOIN public.watchdog_flag_dismissals d ON d.flag_id = w.id WHERE w.job_id IN ('${looked.dismissed}', '${looked['dismissed, and the record days are nearer']}');`);
  sweep(); check('before');
  assert.equal(dismissedOnFile(), '2');
  const kept = others();
  const kinds = () => scalar("SELECT string_agg(flag_type || ' ' || n, ', ' ORDER BY flag_type) FROM (SELECT flag_type, count(*) AS n FROM public.watchdog_flags WHERE flag_type NOT IN ('acre_divergence', 'rei_not_cleared') GROUP BY 1) k;");
  const otherKinds = kinds();
  assert.equal(otherKinds.split(', ').length, 2, otherKinds);
  say(`[before] ${Object.entries(wanted).filter(([, w]) => w.before !== w.after).map(([name, w]) => `${name}: ${w.before}`).join('; ')}; other warnings on file: ${otherKinds}`);

  // A big season on file: 4,000 finished jobs of four products on three fields, ten on each field, a week apart, every third with an entry for two of the fields.
  seedSql(`CREATE TEMP TABLE big AS SELECT gen_random_uuid() AS job, gen_random_uuid() AS rec, gen_random_uuid() AS entry, n, n % 400 AS f FROM generate_series(1, 4000) n;
    CREATE TEMP TABLE bigf AS SELECT gen_random_uuid() AS id, f, k FROM generate_series(0, 399) f CROSS JOIN generate_series(1, 3) k;
    CREATE TEMP TABLE bigp AS SELECT gen_random_uuid() AS id, k FROM generate_series(1, 3) k;
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, rei_hours, is_active) SELECT id, 'Invented season product ' || k || ' ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', k * 12, true FROM bigp;
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) SELECT id, '${OLSON}'::uuid, 'Big ' || f || ' ' || k, 80 FROM bigf;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by) SELECT job, 'FLB-${TAG}-' || n, '${OLSON}'::uuid, date '2026-03-01' + (n / 400) * 7, 'completed', '${ADMIN}'::uuid FROM big;
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) SELECT job, bigf.id, 80 FROM big JOIN bigf USING (f);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit) SELECT job, '${PRODUCT}'::uuid, 1, 'Gal' FROM big UNION ALL SELECT job, bigp.id, 1, 'Gal' FROM big CROSS JOIN bigp;
    INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, application_date, total_acres, planned_acres, sprayed_revision) SELECT rec, 'FLB-${TAG}-' || n, 'job', job, '${OLSON}'::uuid, date '2026-03-01' + (n / 400) * 7 + n % 2, 240, 240, 1 FROM big;
    INSERT INTO public.application_record_fields (application_record_id, field_id, acres) SELECT rec, bigf.id, 80 FROM big JOIN bigf USING (f);
    INSERT INTO public.job_applied_records (id, job_id, application_date, start_weather_time, applied_acres) SELECT entry, job, date '2026-03-01' + (n / 400) * 7, '09:00', 160 FROM big WHERE n % 3 = 0;
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) SELECT entry, bigf.id, 80 FROM big JOIN bigf USING (f) WHERE n % 3 = 0 AND k < 3;
    UPDATE public.jobs SET applied_acres = 160 FROM big WHERE jobs.id = big.job AND n % 3 = 0;`);
  psql('ANALYZE;');
  /** The fastest of three checks, in seconds: of all jobs, and of one as the job page asks. */
  const timed = (job = null) => Math.min(...[1, 2, 3].map(() => { const start = Date.now(); sweep(ADMIN, job); return (Date.now() - start) / 1000; }));
  /** Eight checks in one session, where the database settles on a plan for every job or one: the seconds of the last. */
  const eighth = (job = null) => Number(ok(attempt(ADMIN, `FOR n IN 1..8 LOOP t := clock_timestamp()::text; ${asUser(`PERFORM public.refresh_watchdog_flags(p_job_id => ${job ? `'${job}'::uuid` : 'NULL'});`)} END LOOP;
    v := EXTRACT(EPOCH FROM clock_timestamp() - t::timestamptz)::text;`, { commit: true })));
  const ONE = looked['sprayed on the days scheduled'];
  const slow = timed(), oneBefore = timed(ONE), [eighthBefore, oneEighthBefore] = [eighth(), eighth(ONE)];

  // ── What the apply refuses ──────────────────────────────────────────────────────────────────────────────────────
  const definition = () => scalar(`SELECT encode(convert_to(pg_get_functiondef('${PRIVATE}'::regprocedure), 'UTF8'), 'hex');`);
  const reset = (hex) => psql(`DO $x$ BEGIN EXECUTE convert_from(decode('${hex}', 'hex'), 'UTF8'); END $x$;`);
  /** [what changed, the change, putting it back]. */
  const changes = (hex) => [
    ['body', `DO $x$ BEGIN EXECUTE replace(convert_from(decode('${hex}', 'hex'), 'UTF8'), 'v_actor := auth.uid();', 'v_actor := auth.uid(); -- changed'); END $x$;`, () => reset(hex)],
    ['mode', `ALTER FUNCTION ${PRIVATE} SECURITY INVOKER;`, () => psql(`ALTER FUNCTION ${PRIVATE} SECURITY DEFINER;`)],
    ['volatility', `ALTER FUNCTION ${PRIVATE} STABLE;`, () => psql(`ALTER FUNCTION ${PRIVATE} VOLATILE;`)],
    ['answer to empty input', `ALTER FUNCTION ${PRIVATE} STRICT;`, () => psql(`ALTER FUNCTION ${PRIVATE} CALLED ON NULL INPUT;`)],
    ['setting', `ALTER FUNCTION ${PRIVATE} SET search_path = public;`, () => psql(`ALTER FUNCTION ${PRIVATE} SET search_path = public, pg_temp;`)],
    ['grants', `GRANT EXECUTE ON FUNCTION ${PRIVATE} TO authenticated;`, () => psql(`REVOKE ALL ON FUNCTION ${PRIVATE} FROM authenticated;`)],
    ['owner', `ALTER FUNCTION ${PRIVATE} OWNER TO supabase_admin;`, () => psql(`ALTER FUNCTION ${PRIVATE} OWNER TO postgres;`, { user: 'supabase_admin' })],
  ];
  /** The same of the function the check will call, which is an invoker's and stable. */
  const HELPER = 'public._job_sprayed_record_20270418(uuid)';
  const helperChanges = () => {
    const hex = scalar(`SELECT encode(convert_to(pg_get_functiondef('${HELPER}'::regprocedure), 'UTF8'), 'hex');`);
    return [
      ['body', `DO $x$ BEGIN EXECUTE replace(convert_from(decode('${hex}', 'hex'), 'UTF8'), 'LIMIT 1', 'LIMIT 1 -- changed' || chr(10)); END $x$;`, () => reset(hex)],
      ['mode', `ALTER FUNCTION ${HELPER} SECURITY DEFINER;`, () => psql(`ALTER FUNCTION ${HELPER} SECURITY INVOKER;`)],
      ['volatility', `ALTER FUNCTION ${HELPER} VOLATILE;`, () => psql(`ALTER FUNCTION ${HELPER} STABLE;`)],
      ['answer to empty input', `ALTER FUNCTION ${HELPER} STRICT;`, () => psql(`ALTER FUNCTION ${HELPER} CALLED ON NULL INPUT;`)],
      ['setting', `ALTER FUNCTION ${HELPER} SET search_path = public;`, () => psql(`ALTER FUNCTION ${HELPER} SET search_path = public, pg_temp;`)],
      ['grants', `GRANT EXECUTE ON FUNCTION ${HELPER} TO authenticated;`, () => psql(`REVOKE ALL ON FUNCTION ${HELPER} FROM authenticated;`)],
      ['owner', `ALTER FUNCTION ${HELPER} OWNER TO supabase_admin;`, () => psql(`ALTER FUNCTION ${HELPER} OWNER TO postgres;`, { user: 'supabase_admin' })],
    ];
  };
  /** Each change makes `run` refuse with `words`, and nothing else moves. */
  const refusesEach = (run, words, list = changes(definition())) => {
    const was = functions(), ledgerWas = ledger();
    for (const [name, change, back] of list) {
      psql(change, { user: name === 'owner' ? 'supabase_admin' : 'postgres' });
      const now = functions();
      assert.notEqual(now, was, name);
      assert.match(run(), words, name);
      assert.equal(functions(), now, name);
      back();
      assert.equal(functions(), was, name);
    }
    assert.equal(ledger(), ledgerWas);
    return list.map(([name]) => name).join(', ');
  };
  refusesEach(apply, /the check is not the body, setting or grants/);
  refusesEach(apply, /_job_sprayed_record_20270418, which the check will call, is not the body, setting or grants that were reviewed/, helperChanges());
  assert.match(undo(), /is not in the ledger/);

  // ── After ───────────────────────────────────────────────────────────────────────────────────────────────────────
  sweep();
  // Every acre and re-entry line the earlier body gives on everything here, whole.
  psql("CREATE TABLE public._proof_lines AS SELECT natural_key, flag_type, job_id, severity, product_id, field_id, message, detail FROM public.watchdog_flags WHERE flag_type IN ('acre_divergence', 'rei_not_cleared');");
  // The contract's count of what the first check will add, run as it is written there.
  const COUNT = /```sql\r?\n([\s\S]*?)```/.exec(readFileSync(path.join(ROOT, 'docs', 'plans', '2027-01-01-watchdog-spray-record-CONTRACT.md'), 'utf8'))[1];
  const [acresForecast, entryForecast] = scalar(COUNT).split('|').map(Number);
  const rows = data();
  assert.equal(apply(), 'applied');
  assert.equal(data(), rows);
  assert.match(apply(), /the check is not the body/);
  check('before'); // what is on file stays until the next check
  sweep(REP, looked['typed 120 of 160 acres']);
  assert.equal(saidOf(looked['typed 120 of 160 acres']), 'acres 120 of 160.00');
  const now = timed(), oneAfter = timed(ONE), [eighthAfter, oneEighthAfter] = [eighth(), eighth(ONE)];
  // An admin may name another limit: 2.8125% of 155.5 of 160 acres, and 25% of 120 of 160.
  const limit = (n) => { call(ADMIN, `public.refresh_watchdog_flags(p_acre_divergence_threshold => ${n})`); return ['typed 155.5 of 160 acres', 'typed 120 of 160 acres'].map((name) => saidOf(looked[name])); };
  assert.deepEqual(limit(2.8125), ['acres 155.5 of 160.00', 'acres 120 of 160.00']);
  assert.equal(scalar(`SELECT detail->>'threshold_pct' FROM public.watchdog_flags WHERE job_id = '${looked['typed 155.5 of 160 acres']}' AND flag_type = 'acre_divergence';`), '2.8125');
  assert.deepEqual(limit(2.82), ['none', 'acres 120 of 160.00']);
  assert.deepEqual(limit(25), ['none', 'acres 120 of 160.00']);
  assert.deepEqual(limit(25.1), ['none', 'none']);
  sweep();
  check('after');
  assert.equal(others(), kept);
  assert.equal(kinds(), otherKinds);
  assert.equal(dismissedOnFile(), '2');
  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  say(`[after] ${Object.entries(wanted).map(([name, w]) => `${name}: ${w.after}${w.before === w.after ? ' (unchanged)' : ''}`).join('; ')}`);
  say('[after] every warning of another kind word for word as before; the dismissed ones stay dismissed; no row changed by the apply; a second apply is refused');
  // The app's calls stop after 8 seconds.
  assert.ok(now < 4 && oneAfter < 1.5, `all jobs ${now} s, one job ${oneAfter} s`);
  say(`[speed] 4,000 more finished jobs, each with four products and three fields, a third with entries: all jobs ${slow.toFixed(2)} s before, ${now.toFixed(2)} s after; one job ${oneBefore.toFixed(2)} s before, ${oneAfter.toFixed(2)} s after (each with the start of a new connection)`);
  assert.ok(eighthAfter < 4 && oneEighthAfter < 1.5, `the eighth in one session: all jobs ${eighthAfter} s, one job ${oneEighthAfter} s`);
  say(`[speed] the eighth check in one session: all jobs ${eighthBefore.toFixed(2)} s before, ${eighthAfter.toFixed(2)} s after; one job ${oneEighthBefore.toFixed(2)} s before, ${oneEighthAfter.toFixed(2)} s after`);
  say('[limit] another limit than 10%: a record 2.8125% off shows at 2.8125 and not at 2.82, one 25% off shows at 25 and not at 25.1');

  const counts = (sql) => scalar(sql).split(' ').map(Number);
  // Every line of the earlier body is there whole: key, message, product and every detail. What came has a key of its own, and never beside an earlier line.
  const LINE = (t) => `concat_ws('|', ${t}.natural_key, ${t}.severity, ${t}.job_id, ${t}.product_id, ${t}.field_id, ${t}.message, ${t}.detail::text)`;
  assert.equal(scalar(`SELECT count(*) FROM public._proof_lines l LEFT JOIN public.watchdog_flags w ON w.natural_key = l.natural_key WHERE ${LINE('l')} IS DISTINCT FROM ${LINE('w')};`), '0');
  const CAME = "public.watchdog_flags w WHERE w.flag_type IN ('acre_divergence', 'rei_not_cleared') AND NOT EXISTS (SELECT 1 FROM public._proof_lines l WHERE l.natural_key = w.natural_key)";
  assert.equal(scalar(`SELECT count(*) FROM ${CAME} AND (w.natural_key NOT LIKE '%:record' OR EXISTS (SELECT 1 FROM public._proof_lines l WHERE l.natural_key || ':record' = w.natural_key));`), '0');
  const [entryLines, acreLines] = counts("SELECT count(*) FILTER (WHERE flag_type = 'rei_not_cleared') || ' ' || count(*) FILTER (WHERE flag_type = 'acre_divergence') FROM public._proof_lines;");
  const [entryNew, acreNew] = counts(`SELECT count(*) FILTER (WHERE flag_type = 'rei_not_cleared') || ' ' || count(*) FILTER (WHERE flag_type = 'acre_divergence') FROM ${CAME};`);
  // What came says where its number is from; no earlier line does.
  assert.equal(scalar(`SELECT count(*) FROM ${CAME} AND w.message NOT LIKE '%on the spray record%';`), '0');
  assert.equal(scalar("SELECT count(*) FROM public._proof_lines WHERE message LIKE '%on the spray record%';"), '0');
  for (const n of [entryLines, entryNew, acreLines, acreNew]) assert.ok(n > 20, [entryLines, entryNew, acreLines, acreNew].join());
  say(`[lines] on everything here the earlier body gives ${entryLines} re-entry and ${acreLines} acre lines, and every one is there after the apply, word for word; ${entryNew} re-entry and ${acreNew} acre lines came, each with its own key and none beside an earlier line of that job and field`);
  assert.equal(acresForecast, acreNew);
  assert.ok(entryForecast >= entryNew, `${entryForecast} ${entryNew}`);
  say(`[count] the contract's count before the apply: ${acresForecast} acre lines (${acreNew} came) and at most ${entryForecast} re-entry lines (${entryNew} came)`);

  // The acres: entries that are off give the line; else a record that is off.
  const ACRES = `SELECT a.*, CASE WHEN w.id IS NOT NULL THEN COALESCE(w.detail->>'acres_source', 'applied_records') END AS source, (w.detail->>'applied_acres')::numeric AS shown,
        CASE WHEN a.entered > 0 AND abs(a.entered - 200) >= 20 THEN 'applied_records' WHEN abs(a.filed - 200) >= 20 THEN 'spray_record' END AS wanted
      FROM public._proof_acre_jobs a LEFT JOIN public.watchdog_flags w ON w.job_id = a.job AND w.flag_type = 'acre_divergence'`;
  assert.equal(scalar(`SELECT count(*) FROM (${ACRES}) x WHERE source IS DISTINCT FROM wanted OR shown IS DISTINCT FROM CASE wanted WHEN 'applied_records' THEN entered WHEN 'spray_record' THEN filed END;`), '0');
  const acreKinds = counts(`SELECT count(*) FILTER (WHERE wanted = 'applied_records') || ' ' || count(*) FILTER (WHERE wanted = 'spray_record') || ' ' || count(*) FILTER (WHERE wanted IS NULL) FROM (${ACRES}) x;`);
  for (const n of acreKinds) assert.ok(n > 20, acreKinds.join());

  // The random jobs without an earlier line, worked out here on their own from every time on file for each job: its entry, its record's day, its schedule.
  // Two jobs meet by what was recorded of each. The fewest hours show, then the longer re-entry time. The whole line is compared.
  const MET = `WITH t AS (
      SELECT n, k, 'entry' AS kind, 'applied_record_field' AS source, entered_on + COALESCE(entered, at, '00:00') AS ts, true AS earlier, true AS recorded FROM public._proof_pairs WHERE has_entry
      UNION ALL SELECT n, k, 'schedule', 'scheduled', scheduled + COALESCE(at, '00:00'), NOT has_entry, false FROM public._proof_pairs
      UNION ALL SELECT n, k, 'record', 'spray_record', sprayed + COALESCE(at, '00:00'), false, NOT has_entry OR (acres > 0 AND NOT older AND entered_on <> sprayed) FROM public._proof_pairs),
    met AS (SELECT c.n, c.k, c.earlier AND o.earlier AS earlier, c.ts - o.ts AS gap, c.ts AS this_ts, c.source AS this_source, o.ts AS prior_ts, o.source AS prior_source, 'FLR-${TAG}-' || o.n || '-' || o.k AS prior_job, m.rei
      FROM t c JOIN t o ON o.n = c.n AND o.k <> c.k AND ((c.earlier AND o.earlier) OR (c.recorded AND o.recorded)) JOIN public._proof_mix m ON m.n = o.n AND m.k = o.k
      JOIN t cs ON cs.n = c.n AND cs.k = c.k AND cs.kind = 'schedule' JOIN t os ON os.n = o.n AND os.k = o.k AND os.kind = 'schedule' LEFT JOIN t oe ON oe.n = o.n AND oe.k = o.k AND oe.kind = 'entry'
      WHERE CASE WHEN 'record' IN (c.kind, o.kind) AND c.ts::date = o.ts::date THEN os.ts < cs.ts ELSE o.ts < c.ts END AND c.ts - o.ts < m.rei * interval '1 hour'
        -- an entry of the other job that is not before this one says that job was sprayed later; on a day this job has from its record alone, the schedule says which was first
        AND (oe.ts IS NULL OR CASE WHEN c.kind = 'record' AND oe.ts::date = c.ts::date THEN os.ts < cs.ts ELSE oe.ts < c.ts END)),
    best AS (SELECT *, rank() OVER (PARTITION BY n, k ORDER BY GREATEST(gap, interval '0'), rei DESC) AS place FROM met),
    line AS (SELECT p.n, p.k, w.detail AS d, l.natural_key IS NOT NULL AS was FROM public._proof_pairs p LEFT JOIN public.watchdog_flags w ON w.job_id = p.job AND w.flag_type = 'rei_not_cleared' LEFT JOIN public._proof_lines l ON l.job_id = p.job AND l.flag_type = 'rei_not_cleared')`;
  assert.equal(scalar(`${MET} SELECT count(*) FROM line WHERE was <> EXISTS (SELECT 1 FROM met WHERE met.n = line.n AND met.k = line.k AND met.earlier);`), '0');
  assert.equal(scalar(`${MET} SELECT count(*) FROM line WHERE (d IS NOT NULL) <> EXISTS (SELECT 1 FROM met WHERE met.n = line.n AND met.k = line.k);`), '0');
  assert.equal(scalar(`${MET} SELECT count(*) FROM line WHERE d IS NOT NULL AND NOT was AND NOT EXISTS (SELECT 1 FROM best b WHERE b.n = line.n AND b.k = line.k AND b.place = 1
      AND jsonb_build_object('prior_job_number', b.prior_job, 'prior_rei_hours', b.rei, 'prior_product', 'Invented ' || b.rei || ' hour product ${TAG}', 'field_name', 'Random ' || b.n, 'prior_ts_source', b.prior_source, 'this_ts_source', b.this_source,
        'prior_applied_ts', b.prior_ts::timestamptz, 'this_applied_ts', b.this_ts::timestamptz, 'hours_since_prior', GREATEST(round((EXTRACT(EPOCH FROM b.gap) / 3600)::numeric, 1), 0.0)) = d);`), '0');
  const [stayed, gained, several] = counts(`${MET} SELECT count(*) FILTER (WHERE was) || ' ' || count(*) FILTER (WHERE d IS NOT NULL AND NOT was) || ' ' || count(*) FILTER (WHERE d IS NOT NULL AND NOT was AND (SELECT count(DISTINCT prior_job) FROM met WHERE met.n = line.n AND met.k = line.k) > 1) FROM line;`);
  for (const n of [stayed, gained, several]) assert.ok(n > 20, [stayed, gained, several].join());
  say(`[random] 1,200 random jobs, four on a field: ${stayed} re-entry lines stayed whole and ${gained} came (${several} with more than one job before to choose from), each line the one worked out apart from the check. 600 random jobs for their acres: ${acreKinds[0]} lines by the entries, ${acreKinds[1]} by the record, ${acreKinds[2]} without, all as worked out`);

  // ── One by one ──────────────────────────────────────────────────────────────────────────────────────────────────
  // 60 of the random jobs, each checked alone as the job page does: every line on file is then the one the check of all jobs wrote, whole.
  {
    psql('CREATE TABLE public._proof_all AS SELECT natural_key, flag_type, job_id, severity, product_id, field_id, message, detail FROM public.watchdog_flags;');
    const sample = scalar(`SELECT setseed(0.6060); SELECT string_agg(job::text, ' ') FROM (SELECT job FROM (SELECT job FROM public._proof_pairs UNION ALL SELECT job FROM public._proof_acre_jobs) x ORDER BY random() LIMIT 60) y;`).split(' ');
    assert.equal(sample.length, 60);
    const since = scalar('SELECT clock_timestamp();');
    for (const job of sample) sweep(ADMIN, job);
    assert.equal(scalar(`SELECT count(*) FROM public._proof_all l FULL JOIN public.watchdog_flags w USING (natural_key) WHERE ${LINE('l')} IS DISTINCT FROM ${LINE('w')};`), '0');
    const [old, record] = counts(`SELECT count(*) FILTER (WHERE natural_key NOT LIKE '%:record') || ' ' || count(*) FILTER (WHERE natural_key LIKE '%:record') FROM public.watchdog_flags WHERE created_at > '${since}';`);
    assert.ok(old > 5 && record > 5, `${old} ${record}`);
    say(`[one by one] 60 random jobs checked alone wrote ${old} earlier lines and ${record} record lines again, each whole as the check of all jobs wrote it, and no other line moved`);
  }

  // ── Who may run it ──────────────────────────────────────────────────────────────────────────────────────────────
  for (const uid of [APP, DRIVER]) assert.match(refusal(uid, 'PERFORM public.refresh_watchdog_flags();'), /WATCHDOG_ACCESS_DENIED/);
  assert.match(attempt(ADMIN, 'SET LOCAL ROLE anon; PERFORM public.refresh_watchdog_flags();'), /^42501\|permission denied/);
  for (const role of ['anon', 'authenticated', 'service_role']) assert.match(attempt(ADMIN, `SET LOCAL ROLE ${role}; PERFORM public._refresh_watchdog_flags_impl_20270503();`), /^42501\|permission denied/);
  sweep(REP); check('after');
  say('[who] an admin and a sales rep may run it, with the same answers; an applicator, a driver and a signed-out caller are refused; nobody signed in, nor the service key, reaches the private body');

  // ── The undo ────────────────────────────────────────────────────────────────────────────────────────────────────
  const settled = data();
  psql("INSERT INTO supabase_migrations.schema_migrations (version, name, statements) VALUES ('29990101000000', '29990101000000_later', ARRAY[]::text[]);");
  assert.match(undo(), /later migrations are applied: 29990101000000_later/);
  psql("DELETE FROM supabase_migrations.schema_migrations WHERE version = '29990101000000';");
  const refused = refusesEach(undo, /the check is not the body, setting or grants/);
  // The undo up to its first check, with what it then holds: no migration can be recorded beside it.
  const head = readFileSync(path.join(ROOT, 'scripts', 'smoke', 'watchdog-reads-the-spray-record-reverse.sql'), 'utf8').replaceAll('\r\n', '\n').split('DO $reverse_preflight$')[0];
  assert.match(psql(`${head}\nSELECT 'holds ' || mode FROM pg_locks WHERE relation = 'supabase_migrations.schema_migrations'::regclass AND pid = pg_backend_pid() AND granted;\nROLLBACK;`).stdout, /holds ShareRowExclusiveLock/);
  assert.equal(undo(), 'undone');
  assert.equal(functions(), wasFunctions);
  assert.equal(ledger(), wasLedger);
  assert.equal(data(), settled);
  sweep(); check('before');
  assert.equal(others(), kept);
  assert.equal(scalar(`SELECT count(*) FROM public._proof_lines l FULL JOIN (SELECT * FROM public.watchdog_flags WHERE flag_type IN ('acre_divergence', 'rei_not_cleared')) w USING (natural_key) WHERE ${LINE('l')} IS DISTINCT FROM ${LINE('w')};`), '0');
  assert.match(undo(), /is not in the ledger/);
  // A job beside this one, without a re-entry product, has an entry of the year 5874897. Whether the earlier query reads it in a check of this job
  // alone depends on the order the database joins in. In the order as written it does not, so that check goes on, and the added query must not stop it.
  // (A scheduled day is between 2000 and 2099 by jobs_job_date_window_chk.)
  const f = lone('Far out'), far = finished(MILLER, { [f]: 80 }, 12, 12, { product: PLAIN });
  finished(MILLER, { [f]: 80 }, 40, 11);
  const beside = finished(MILLER, { [f]: 80 }, 10, 10);
  seedSql(`INSERT INTO public.job_applied_records (job_id, application_date, start_weather_time, applied_acres) VALUES ('${far}', '5874897-01-01', '09:00', 80);`);
  const stops = () => assert.match(refusal(ADMIN, 'PERFORM public.refresh_watchdog_flags();'), /out of range/); // the check of all jobs reads that job itself
  const asWritten = () => { ok(attempt(ADMIN, `SET LOCAL join_collapse_limit = 1; ${asUser(`PERFORM public.refresh_watchdog_flags(p_job_id => '${beside}'::uuid);`)}`, { commit: true })); return saidOf(beside); };
  assert.equal(asWritten(), 'none'); stops();
  assert.equal(apply(), 'applied');
  assert.equal(asWritten(), 'entry 24.0 h'); stops();
  seedSql(`UPDATE public.job_applied_records SET application_date = '${ago(12)}' WHERE job_id = '${far}';`);
  say('[far out] a job beside it has an entry of the year 5874897: where the earlier query goes on in a check of one job (joined in the order as written), so does the added one. The check of all jobs stops on such a job, as before');
  sweep(); check('after');
  assert.equal(others(), kept);

  // ── The first and the last record day that count ────────────────────────────────────────────────────────────────
  {
    // Two jobs scheduled 30 days apart, with these record days. Left out, a day gives no line here. Tomorrow is the one in Chicago, whatever the session's zone:
    // one of the last two always has another day than Chicago.
    const edge = lone('Edges'), first = finished(MILLER, { [edge]: 80 }, 40, 40), second = finished(MILLER, { [edge]: 80 }, 10, 10);
    const said = (one, two, zone = 'UTC') => {
      dated(first, one); dated(second, two);
      ok(attempt(ADMIN, `SET LOCAL timezone = '${zone}'; ${asUser(`PERFORM public.refresh_watchdog_flags(p_job_id => '${second}'::uuid);`)}`, { commit: true }));
      return saidOf(second);
    };
    assert.equal(said("'2020-01-01'", "'2020-01-02'"), 'entry 24.0 h');
    assert.equal(said("'2019-12-31'", "'2020-01-01'"), 'none');
    let day, got;
    do { // again when midnight passed
      day = ago(0);
      got = ['UTC', 'Pacific/Pago_Pago', 'Pacific/Kiritimati'].map((zone) => [said(TODAY_SQL, `${TODAY_SQL} + 1`, zone), said(`${TODAY_SQL} + 1`, `${TODAY_SQL} + 2`, zone)].join(', '));
    } while (ago(0) !== day);
    assert.deepEqual(got, Array(3).fill('entry 24.0 h, none'));
    say("[edges] a record day of 2020-01-01 or tomorrow counts; 2019-12-31 and the day after tomorrow do not, by Chicago's day, in three session time zones");
    for (const job of [first, second]) dated(job, `'${ago(40)}'`);
  }

  // ── A record line that was dismissed never hides a real one ─────────────────────────────────────────────────────
  {
    /** The lines on file of a job, and what the app's list shows of it. */
    const onFile = (job) => scalar(`SELECT COALESCE(string_agg(CASE WHEN w.natural_key LIKE '%:record' THEN 'record' ELSE 'real' END || CASE WHEN EXISTS (SELECT 1 FROM public.watchdog_flag_dismissals d WHERE d.flag_id = w.id) THEN ' dismissed' ELSE '' END, ', ' ORDER BY w.natural_key), 'none') FROM public.watchdog_flags w WHERE w.job_id = '${job}';`);
    const listed = (job) => ok(attempt(ADMIN, asUser(`SELECT COALESCE(string_agg(g.message, '; '), 'none') INTO v FROM public.get_watchdog_flags(p_job_id => '${job}') g;`)));
    const dismiss = (job) => call(ADMIN, `public.dismiss_watchdog_flag((SELECT id FROM public.watchdog_flags WHERE job_id = '${job}'), 'looks_fine', NULL, '${ADMIN}', 'fld-${job}')`);
    for (const dismissed of [true, false]) {
      const [a, b, c] = ['acre one', 'acre two', 'entry'].map((name) => lone(`Dismissed ${dismissed} ${name}`));
      const acre = finished(MILLER, { [a]: 80, [b]: 40 }, 20, 20), before = finished(MILLER, { [c]: 80 }, 40, 11), entry = finished(MILLER, { [c]: 80 }, 10, 10);
      sweep();
      assert.match(listed(acre), /^Job \S+: acres on the spray record \(120\) diverge 25\.0% from field acres \(160\.00\)$/);
      assert.match(listed(entry), /^Job \S+, field "[^"]+": REI from job \S+ \([^;]*, 48 hours\) may be open by the day on the spray record$/);
      for (const job of [acre, entry]) { assert.equal(onFile(job), 'record'); if (dismissed) { dismiss(job); assert.equal(listed(job), 'none'); } }
      sweep();
      for (const job of [acre, entry]) assert.equal(onFile(job), dismissed ? 'record dismissed' : 'record');
      // Entries come in that show a real one: of all jobs, and of one as the job page asks.
      entries(acre, 20, { [a]: 80, [b]: 20 }); entries(before, 11, { [c]: 80 }); entries(entry, 10, { [c]: 80 });
      if (dismissed) sweep(); else for (const job of [acre, entry]) sweep(ADMIN, job);
      for (const job of [acre, entry]) assert.equal(onFile(job), dismissed ? 'real, record dismissed' : 'real');
      assert.match(listed(acre), /^Job \S+ applied acres \(100\) diverge 37\.5% from total field boundary acres \(160\.00\)$/);
      assert.match(listed(entry), /^Job \S+ entered field "[^"]+" but the REI from job \S+ \([^;]*, 48 hours\) may not have cleared$/);
    }
    // A record line that no longer applies goes, as the other lines do; a dismissed one stays on file.
    for (const dismissed of [true, false]) {
      const [a, b] = ['one', 'two'].map((name) => lone(`Corrected ${dismissed} ${name}`)), job = finished(MILLER, { [a]: 80, [b]: 40 }, 20, 20);
      sweep(ADMIN, job); assert.equal(onFile(job), 'record'); if (dismissed) dismiss(job);
      seedSql(`UPDATE public.application_record_fields SET acres = 80 WHERE field_id = '${b}';`);
      sweep(ADMIN, job); assert.equal(onFile(job), dismissed ? 'record dismissed' : 'none'); assert.equal(listed(job), 'none');
    }
    say("[dismissed] a record line was dismissed, then entries came in: the real line shows, undismissed, in the app's list too, for acres and re-entry. A record line that no longer applies goes at the next check; a dismissed one stays on file, out of the list");
  }
  if (REUSE) { assert.equal(undo(), 'undone'); psql('DROP TABLE public._proof_pairs, public._proof_fields, public._proof_products, public._proof_mix, public._proof_acres, public._proof_acre_jobs, public._proof_lines, public._proof_all;'); }
  say(`[undo] refused after a later migration, and after a change of ${refused} (the apply refuses the same, and of the function that finds the record); it locks the ledger before it reads it; otherwise every function is back byte for byte with owner, settings and grants, no other row changed, every old line is back whole, and it applies again`);
  say('\nWATCHDOG_SPRAY_RECORD_PROOF_PASS');
} finally {
  if (!REUSE && process.env.KEEP_CONTAINER !== '1') removeContainer();
}
