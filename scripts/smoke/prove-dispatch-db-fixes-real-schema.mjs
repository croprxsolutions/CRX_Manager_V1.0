#!/usr/bin/env node
/**
 * Proves 20270430110100_dispatch_page_access_and_license_warning and
 * 20270430110200_staffing_changes_advance_job_version on a disposable real-schema PostgreSQL (never production).
 * Covers cases A1-A6, B1-B5, C1-C9 and R1 of docs/plans/2026-12-21-dispatch-db-fixes-CONTRACT.md.
 * Run: node scripts/smoke/prove-dispatch-db-fixes-real-schema.mjs (needs Docker)
 * UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1 reuses an already built, not yet migrated container and keeps it.
 * Prints DISPATCH_DB_FIXES_PROOF_PASS at the end.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import {
  applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, NAME, psql, removeContainer, ROOT, scalar,
  seedUsers, USERS,
} from './undo-paths/harness.mjs';

const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const ACCESS = 'supabase/migrations/20270430110100_dispatch_page_access_and_license_warning.sql';
const STAFFING = 'supabase/migrations/20270430110200_staffing_changes_advance_job_version.sql';
const ACCESS_REVERSE = 'scripts/smoke/dispatch-page-access-license-reverse.sql';
const STAFFING_REVERSE = 'scripts/smoke/staffing-changes-job-version-reverse.sql';
const psqlArgs = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];

// Invented ids, unique per run so a reused database never mixes two runs.
const RUN = randomBytes(4).toString('hex');
const uid = (n) => `${RUN}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P = {
  admin: uid(1), rep: uid(2), repNoDispatch: uid(3), repNoReports: uid(4), repNoJobs: uid(5), office: uid(6),
  valid: uid(11), untracked: uid(12), expired1: uid(13), expired2: uid(14), sleeper: uid(15),
};
const FARM = uid(20);
const CREW = { a: uid(31), b: uid(32), c: uid(33), d: uid(34), e: uid(35) };
const jobId = (n) => uid(100 + n);
const loc = (n, k) => uid(1000 + n * 10 + k);
const JOBS = 16;
const key = (tag) => `ddf-${RUN}-${tag}`;

function seed() {
  const people = [
    ['admin', 'admin', ['dispatch', 'jobs']], ['rep', 'sales_rep', []], ['repNoDispatch', 'sales_rep', ['dispatch']],
    ['repNoReports', 'sales_rep', ['reports']], ['repNoJobs', 'sales_rep', ['jobs']], ['office', 'office', []],
    ['valid', 'applicator', []], ['untracked', 'applicator', []], ['expired1', 'applicator', []],
    ['expired2', 'applicator', []], ['sleeper', 'applicator', []],
  ];
  const rows = [];
  const fields = [];
  const locations = [];
  for (let n = 1; n <= JOBS; n += 1) {
    rows.push(`('${jobId(n)}', 'DDF-${RUN}-${n}', '${FARM}', CURRENT_DATE, 'scheduled', 20, '${P.admin}')`);
    for (const k of [1, 2]) {
      fields.push(`('${loc(n, k + 5)}', '${FARM}', 'Invented ${n}-${k}', 10)`);
      locations.push(`('${loc(n, k)}', '${jobId(n)}', '${loc(n, k + 5)}', 10)`);
    }
  }
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO auth.users (id, email) VALUES ${people.map(([k]) => `('${P[k]}', '${k}-${RUN}@example.invalid')`).join(',')};
    INSERT INTO public.profiles (id, email, full_name, role, is_active, denied_pages) VALUES
      ${people.map(([k, role, denied]) => `('${P[k]}', '${k}-${RUN}@example.invalid', 'Invented ${k} ${RUN}', '${role}', ${k !== 'sleeper'}, ARRAY[${denied.map((d) => `'${d}'`).join(',')}]::text[])`).join(',')};
    INSERT INTO public.customers (id, farm_name) VALUES ('${FARM}', 'Invented Dispatch Farm ${RUN}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ${fields.join(',')};
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, created_by) VALUES ${rows.join(',')};
    INSERT INTO public.job_fields (id, job_id, field_id, acres_to_treat) VALUES ${locations.join(',')};
    INSERT INTO public.ground_crews (id, name) VALUES ${Object.entries(CREW).map(([k, c]) => `('${c}', 'Invented Crew ${k} ${RUN}')`).join(',')};
    INSERT INTO public.applicator_licenses (profile_id, license_number, license_type, holder_name, state, expiry_date, is_active) VALUES
      ('${P.valid}', 'V-${RUN}', 'commercial', 'Invented', 'IL', CURRENT_DATE + 200, true),
      ('${P.expired1}', 'E1-${RUN}', 'commercial', 'Invented', 'IL', CURRENT_DATE - 10, true),
      ('${P.expired2}', 'E2-${RUN}', 'commercial', 'Invented', 'IL', CURRENT_DATE - 20, true),
      ('${P.expired2}', 'E2old-${RUN}', 'commercial', 'Invented', 'IL', CURRENT_DATE - 400, true);
    COMMIT;`);
}

const person = (l, who) => ({ job_field_id: l, applicator_id: P[who], crew_id: null });
const crew = (l, c) => ({ job_field_id: l, applicator_id: null, crew_id: CREW[c] });
const list = (rows) => `'${JSON.stringify(rows)}'::jsonb`;
const wizard = (rows, k, flag = false, mode = 'wizard') => `public.dispatch_location_with_notices('${mode}', ${list(rows)}, NULL, ${flag}, '${key(k)}')`;
const removal = (l, k) => `public.dispatch_location_with_notices('remove', NULL, ARRAY['${l}']::uuid[], false, '${key(k)}')`;
const oldDispatch = (rows, k, flag = false) => `public.dispatch_job_locations(${list(rows)}, NULL, '${key(k)}', ${flag})`;
const oldRemoval = (l, k) => `public.undispatch_job_locations(ARRAY['${l}']::uuid[], NULL, '${key(k)}')`;
const assign = (job, who, k, flag = false) => `public.assign_job_applicator('${job}', '${P[who]}', ${flag}, NULL, '${key(k)}')`;
/** One committed call as `who`: `ok|<json>` or `<sqlstate>|<message>`. */
const call = (who, sql) => attempt(P[who], asUser(`SELECT ${sql}::text INTO v;`), { commit: true });
const ok = (tag, who, sql) => {
  const r = call(who, sql);
  assert.ok(r.startsWith('ok|'), `${tag}: expected success, got ${r}`);
  return r.slice(3);
};

const version = (job) => scalar(`SELECT updated_at::text FROM public.jobs WHERE id = '${job}';`);
const holder = (l) => scalar(`SELECT COALESCE((SELECT dispatch_status || ':' || COALESCE(applicator_id, crew_id)
  FROM public.job_location_dispatches WHERE job_field_id = '${l}'), 'none');`);
/** Everything a refused call must leave alone, across every invented job. */
const everything = () => scalar(`SELECT md5(jsonb_build_object(
  'jobs', (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM public.jobs j WHERE j.customer_id = '${FARM}'),
  'dispatches', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.job_field_id) FROM public.job_location_dispatches d JOIN public.jobs j ON j.id = d.job_id WHERE j.customer_id = '${FARM}'),
  'history', (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM public.activity_feed a WHERE a.customer_id = '${FARM}'),
  'notices', (SELECT count(*) FROM public.notifications n JOIN public.jobs j ON j.id = n.related_entity_id WHERE j.customer_id = '${FARM}'),
  'receipts', (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.idempotency_key) FROM public.idempotency_keys k WHERE k.idempotency_key LIKE 'ddf-${RUN}-%'))::text);`);
function refused(tag, who, sql, expected) {
  const before = everything();
  const r = call(who, sql);
  assert.match(r, expected, `${tag}: got ${r}`);
  assert.equal(everything(), before, `${tag}: a refused call must change nothing`);
  return r;
}
const warnings = (job) => Number(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${job}'
  AND description LIKE '%with an EXPIRED license (%) after a license warning';`));
const historyCount = (job) => Number(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${job}';`));
const deny = (who, pages) => psql(`BEGIN; SET LOCAL session_replication_role = replica;
  UPDATE public.profiles SET denied_pages = ARRAY[${pages.map((p) => `'${p}'`).join(',')}]::text[] WHERE id = '${P[who]}'; COMMIT;`);
const force = (sql) => psql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);

const SIGS = ['_require_page_access(text)', 'dispatch_location_with_notices(text,jsonb,uuid[],boolean,text)',
  'dispatch_job_locations(jsonb,uuid,text,boolean)', 'undispatch_job_locations(uuid[],uuid,text)',
  '_dispatch_job_locations_replay_impl_20261015(jsonb,uuid,text,boolean)', 'assign_job_applicator(uuid,uuid,boolean,uuid,text)',
  '_assign_job_applicator_replay_impl_20261015(uuid,uuid,boolean,uuid,text)', '_enforce_applicator_license()',
  '_sync_job_location_dispatch_on_applicator_qualify()'];
const inSigs = `(${SIGS.map((s) => `to_regprocedure('public.${s}')`).join(',')})`;
const bodies = () => scalar(`SELECT string_agg(md5(replace(prosrc, chr(13), '')), ',' ORDER BY oid::regprocedure::text) FROM pg_proc WHERE oid IN ${inSigs};`);
/** Owner, mode, search_path, signature, defaults, grants and overload count: none may change. */
const settings = () => scalar(`SELECT string_agg(concat_ws('|', p.oid::regprocedure::text, p.proowner::regrole, p.prosecdef, p.provolatile,
    p.proconfig::text, pg_get_function_arguments(p.oid), pg_get_function_result(p.oid), p.proacl::text,
    (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = p.pronamespace AND o.proname = p.proname)), E'\\n' ORDER BY p.oid::regprocedure::text)
  FROM pg_proc p WHERE p.oid IN ${inSigs};`);
const historyPolicy = () => scalar(`SELECT pg_get_expr(polwithcheck, polrelid) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert';`);
const crewTrigger = () => scalar(`SELECT count(*) || ':' || (to_regprocedure('public._advance_jobs_on_crew_delete()') IS NOT NULL)
  FROM pg_trigger WHERE tgname = 'trg_advance_jobs_on_crew_delete';`);

function applyFile(relativePath) {
  const input = readFileSync(path.join(ROOT, relativePath), 'utf8').replaceAll('\r\n', '\n');
  return docker([...psqlArgs, '-1', '-f', '-'], { input, allowFailure: true });
}
function applyOk(relativePath) {
  const r = applyFile(relativePath);
  assert.equal(r.status, 0, `${relativePath}: ${r.stderr}`);
}

function pageAccessCases() {
  const l = loc(1, 1);
  ok('A setup', 'rep', wizard([person(l, 'valid')], 'a-setup'));
  const denied = /^42501\|PAGE_ACCESS_DENIED: dispatch$/;
  for (const [tag, sql] of [
    ['wizard', wizard([person(loc(1, 2), 'untracked')], 'a1-w')], ['reassign', wizard([person(l, 'untracked')], 'a1-r', false, 'reassign')],
    ['remove', removal(l, 'a1-x')], ['older dispatch', oldDispatch([person(l, 'untracked')], 'a1-o')],
    ['older remove', oldRemoval(l, 'a1-u')], ['confirmed license', wizard([person(l, 'expired1')], 'a1-l', true)],
  ]) refused(`A1 ${tag}`, 'repNoDispatch', sql, denied);
  assert.equal(holder(l), `dispatched:${P.valid}`);
  console.log('[A1] rep without the Dispatch Board: every dispatch route refused, nothing changed');

  ok('A2 rep', 'rep', wizard([person(loc(2, 1), 'valid')], 'a2-1'));
  ok('A2 other page hidden', 'repNoReports', wizard([person(loc(2, 2), 'valid')], 'a2-2'));
  ok('A2 jobs hidden', 'repNoJobs', wizard([person(loc(2, 2), 'untracked')], 'a2-3', false, 'reassign'));
  ok('A2 admin', 'admin', removal(loc(2, 2), 'a2-4'));
  refused('A2 applicator', 'valid', wizard([person(loc(2, 2), 'valid')], 'a2-5'), /INSUFFICIENT_ROLE/);
  refused('A2 office', 'office', oldDispatch([person(loc(2, 2), 'valid')], 'a2-6'), /INSUFFICIENT_ROLE/);
  console.log('[A2] permitted reps and an admin succeed; other roles still refused');

  const again = wizard([person(loc(3, 1), 'valid')], 'a3');
  const first = ok('A3', 'rep', again);
  const settled = everything();
  assert.equal(ok('A3 retry', 'rep', again), first);
  assert.equal(everything(), settled, 'A3: an exact retry adds nothing');
  deny('rep', ['dispatch']);
  refused('A3 page removed', 'rep', again, denied);
  deny('rep', []);
  console.log('[A3] exact retry returns the saved result; after the page is removed the same retry is refused');

  const gate = (who, page) => attempt(P[who], `${asUser(`PERFORM public._require_page_access('${page}');`)} v := 'passed';`);
  assert.equal(gate('office', 'customers'), 'ok|passed');
  assert.match(gate('office', 'reports'), /PAGE_ACCESS_DENIED: reports/);
  assert.match(gate('office', 'dispatch'), /PAGE_ACCESS_DENIED: dispatch/);
  assert.match(gate('repNoReports', 'reports'), /PAGE_ACCESS_DENIED: reports/);
  assert.match(gate('admin', 'nonsense'), /PAGE_ACCESS_UNKNOWN_PAGE/);
  console.log('[A4] the other pages answer as before');

  for (const flag of [false, true]) refused('A5', 'repNoJobs', assign(jobId(4), 'valid', `a5-${flag}`, flag), /^42501\|PAGE_ACCESS_DENIED: jobs$/);
  ok('A5 dispatch hidden only', 'repNoDispatch', assign(jobId(4), 'valid', 'a5-ok'));
  assert.equal(holder(loc(4, 1)), `dispatched:${P.valid}`);
  console.log('[A5] whole-job applicator follows the Job Schedule page');
}

function licenseCases() {
  ok('C setup', 'rep', wizard([person(loc(5, 1), 'valid')], 'c-setup'));
  const both = [person(loc(5, 1), 'expired1'), person(loc(5, 2), 'expired2')];
  const message = refused('C1 wizard', 'rep', wizard(both, 'c1'), /^P0001\|LICENSE_EXPIRED: /);
  assert.match(message, /Invented expired1 \w+ \(expired \d{4}-\d\d-\d\d\); Invented expired2 \w+ \(expired \d{4}-\d\d-\d\d\)$/);
  refused('C1 older', 'rep', oldDispatch(both, 'c1-o'), /LICENSE_EXPIRED: /);
  refused('C1 admin', 'admin', wizard(both, 'c1-a'), /LICENSE_EXPIRED: /);
  assert.equal(holder(loc(5, 1)), `dispatched:${P.valid}`, 'C1: the saved assignment stays');
  const go = wizard(both, 'c1-go', true);
  const first = ok('C1 confirmed', 'rep', go);
  assert.deepEqual(JSON.parse(first), { dispatched: 2, license_overrides: 2 });
  assert.equal(warnings(jobId(5)), 2);
  const settled = everything();
  assert.equal(ok('C1 retry', 'rep', go), first);
  assert.equal(everything(), settled, 'C1: an exact retry adds no history, notice or receipt');
  refused('C1 changed retry', 'rep', wizard(both, 'c1-go', false), /IDEMPOTENCY/);
  console.log(`[C1] ${message.slice(6)} -> confirmed by a rep: two warnings recorded, retry adds nothing`);

  refused('C2', 'rep', assign(jobId(6), 'expired1', 'c2'), /LICENSE_EXPIRED: /);
  const assigned = assign(jobId(6), 'expired1', 'c2-go', true);
  const saved = ok('C2 confirmed', 'rep', assigned);
  assert.equal(scalar(`SELECT applicator_id FROM public.jobs WHERE id = '${jobId(6)}';`), P.expired1);
  assert.equal(warnings(jobId(6)), 1);
  const after = everything();
  assert.equal(ok('C2 retry', 'rep', assigned), saved);
  assert.equal(everything(), after);
  console.log('[C2] whole-job assignment: refused, then confirmed by a rep and recorded once');

  force(`UPDATE public.jobs SET deleted_at = now() WHERE id = '${jobId(6)}';`);
  for (const flag of [false, true]) refused('C6', 'rep', assign(jobId(6), 'expired2', `c6-${flag}`, flag), /JOB_NOT_FOUND/);
  refused('C6 admin', 'admin', assign(jobId(6), 'valid', 'c6-a'), /JOB_NOT_FOUND/);
  force(`UPDATE public.jobs SET deleted_at = NULL WHERE id = '${jobId(6)}';`);
  console.log('[C6] a deleted job cannot be staffed, with or without a confirmation');

  ok('C3 valid', 'rep', wizard([person(loc(7, 1), 'valid')], 'c3-1'));
  ok('C3 untracked', 'rep', wizard([person(loc(7, 2), 'untracked')], 'c3-2', true));
  ok('C3 whole job', 'rep', assign(jobId(7), 'valid', 'c3-3', true));
  ok('C3 crew', 'rep', wizard([crew(loc(7, 1), 'd')], 'c3-4', true, 'reassign'));
  assert.equal(warnings(jobId(7)), 0);
  assert.ok(historyCount(jobId(7)) >= 4);
  console.log('[C3] valid, untracked and crew assignments pass and record no warning');

  // A license edit that lands between the start of the call and the check: a trigger that runs first stands in for it.
  const edited = attempt(P.rep, `EXECUTE $q$CREATE FUNCTION public._ddf_edit_license() RETURNS trigger LANGUAGE plpgsql AS $b$ BEGIN
      UPDATE public.applicator_licenses SET expiry_date = CURRENT_DATE - 3 WHERE profile_id = NEW.applicator_id; RETURN NEW; END $b$ $q$;
    EXECUTE $q$CREATE TRIGGER a_ddf_edit_license BEFORE UPDATE OF applicator_id ON public.jobs FOR EACH ROW EXECUTE FUNCTION public._ddf_edit_license()$q$;
    ${asUser(`PERFORM ${assign(jobId(8), 'valid', 'c7', true)};`)}
    SELECT string_agg(description, ';') INTO v FROM public.activity_feed WHERE related_entity_id = '${jobId(8)}';`);
  assert.match(edited, /^ok\|Job assigned to .* with an EXPIRED license \(\d{4}-\d\d-\d\d\) after a license warning$/, `C7: ${edited}`);
  console.log('[C7] a license edit during the call: history matches the license the check saw');

  const line = (type) => attempt(P.rep, asUser(`INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id)
    VALUES ('${type}', 'Invented line', '${P.rep}', 'job', '${jobId(8)}');`));
  for (const type of ['job_assigned', 'job_location_dispatched', 'job_location_undispatched']) assert.match(line(type), /^42501\|/, `C8 ${type}`);
  assert.match(line('job_note'), /^ok\|/, 'C8: other history lines still save');
  console.log('[C8] assignment history lines come only from the database functions');

  const leak = attempt(P.rep, `${asUser(`PERFORM ${assign(jobId(8), 'expired1', 'c4', true)};`)}
    v := COALESCE(current_setting('app.license_warning_confirmed', true), 'unset') || ':' || COALESCE(current_setting('app.admin_override', true), 'unset');
    BEGIN UPDATE public.jobs SET applicator_id = '${P.expired2}' WHERE id = '${jobId(8)}'; v := v || ':leaked';
    EXCEPTION WHEN OTHERS THEN v := v || ':' || SQLERRM; END;`);
  assert.match(leak, /^ok\|false:(unset|):LICENSE_EXPIRED/, `C4: ${leak}`);
  force(`UPDATE public.jobs SET status = 'invoiced' WHERE id = '${jobId(9)}';`);
  refused('C4 billed job', 'rep', assign(jobId(9), 'expired1', 'c4-b', true), /billed|immutable|invoiced/i);
  console.log('[C4] the confirmation ends with its own update and never unlocks a billed job');

  refused('C5 dispatch', 'rep', oldDispatch(both.map((b, i) => ({ ...b, job_field_id: loc(8, i + 1) })), 'c5-1', null), /LICENSE_EXPIRED: /);
  refused('C5 assign', 'rep', assign(jobId(8), 'expired1', 'c5-2', null), /LICENSE_EXPIRED: /);
  refused('C5 wizard', 'rep', wizard(both, 'c5-3', null), /INVALID_LICENSE_OVERRIDE/);
  console.log('[C5] a missing confirmation counts as no');
}

const deleteCrew = (c) => `DELETE FROM public.ground_crews WHERE id = '${CREW[c]}'`;
function crewDelete(who, c) {
  const r = attempt(P[who], asUser(`${deleteCrew(c)}; GET DIAGNOSTICS n = ROW_COUNT; v := n::text;`), { commit: true });
  assert.equal(r, 'ok|1', `deleting crew ${c}: ${r}`);
}
const shape = (n) => scalar(`SELECT jsonb_build_object('job', to_jsonb(j) - 'updated_at',
  'dispatches', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.job_field_id) FROM public.job_location_dispatches d WHERE d.job_id = j.id AND d.crew_id IS DISTINCT FROM '${CREW.a}'),
  'stock', (SELECT jsonb_agg(to_jsonb(h) ORDER BY h.id) FROM public.inventory_holds h WHERE h.source_id = j.id))::text FROM public.jobs j WHERE j.id = '${jobId(n)}';`);

function staffingCases({ fixed }) {
  // Job 10: whole-job applicator plus one location moved to crew A. Job 11: unrelated. Job 12: a cancelled crew A row.
  // Job 13: finished, with a crew A row left dispatched.
  ok('B setup', 'rep', assign(jobId(10), 'valid', `b-10-${fixed}`));
  ok('B setup', 'rep', wizard([crew(loc(10, 1), 'a'), crew(loc(11, 1), 'b'), crew(loc(12, 1), 'a')], `b-crew-${fixed}`));
  ok('B setup', 'rep', removal(loc(12, 1), `b-12-${fixed}`));
  force(`UPDATE public.jobs SET status = 'in_progress' WHERE id = '${jobId(10)}';
    INSERT INTO public.job_location_dispatches (job_field_id, job_id, crew_id, dispatched_at, dispatch_status, dispatched_by)
      VALUES ('${loc(13, 1)}', '${jobId(13)}', '${CREW.a}', now(), 'dispatched', '${P.admin}');
    UPDATE public.jobs SET status = 'completed' WHERE id = '${jobId(13)}';`);
  const before = Object.fromEntries([10, 11, 12, 13].map((n) => [n, version(jobId(n))]));
  const kept = shape(10);
  crewDelete('rep', 'a');
  assert.equal(holder(loc(10, 1)), 'none', 'the crew row cascades away');
  if (!fixed) {
    assert.equal(version(jobId(10)), before[10]);
    console.log('[B1 before] on the old code a crew delete leaves the job version unchanged (defect exists)');
  } else {
    assert.notEqual(version(jobId(10)), before[10], 'B1: the affected job advances');
    for (const n of [11, 12, 13]) assert.equal(version(jobId(n)), before[n], `B1: job ${n} must not advance`);
    assert.equal(shape(10), kept, 'B4: only updated_at changed');
    const complete = `public.complete_job('${jobId(10)}', '${JSON.stringify({ expected_job_updated_at: before[10], field_acres: [] })}'::jsonb, '${P.valid}', '${key('b1-complete')}')`;
    refused('B1 stale form', 'valid', complete, /JOB_CHANGED_SINCE_LOADED/);
    console.log('[B1/B4] crew delete advances only the affected open job; the stale completion form is refused; nothing else changed');
  }

  // Job 14 gains rows when the applicator is activated; job 15 already has all of its rows.
  force(`UPDATE public.jobs SET applicator_id = '${P.sleeper}' WHERE id IN ('${jobId(14)}', '${jobId(15)}');
    INSERT INTO public.job_location_dispatches (job_field_id, job_id, applicator_id, dispatched_at, dispatch_status, dispatched_by)
      SELECT l, '${jobId(15)}', '${P.sleeper}', now(), 'dispatched', '${P.admin}' FROM unnest(ARRAY['${loc(15, 1)}', '${loc(15, 2)}']::uuid[]) l;`);
  const v14 = version(jobId(14));
  const v15 = version(jobId(15));
  const on = attempt(P.admin, asUser(`SELECT public.admin_update_profile(target_user_id => '${P.sleeper}', new_is_active => true,
    p_idempotency_key => '${key(`b2-${fixed}`)}')::text INTO v;`), { commit: true });
  assert.match(on, /^ok\|/, on);
  assert.equal(holder(loc(14, 1)), `dispatched:${P.sleeper}`);
  assert.equal(holder(loc(14, 2)), `dispatched:${P.sleeper}`);
  assert.equal(version(jobId(15)), v15, 'B2: a job that gained nothing keeps its version');
  if (!fixed) assert.equal(version(jobId(14)), v14);
  else assert.notEqual(version(jobId(14)), v14, 'B2: the job that gained rows advances');
  console.log(fixed ? '[B2] activation advances only the job that gained locations' : '[B2 before] on the old code activation leaves the job version unchanged (defect exists)');
}

function session(name, actor, asRole = true) {
  const child = spawn('docker', psqlArgs, { cwd: ROOT, timeout: 40_000 });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.stdin.on('error', (error) => { stderr += error.message; });
  const done = new Promise((resolve) => child.once('close', (status) => resolve({ status, stdout, stderr })));
  child.stdin.write(`SET application_name = '${name}'; BEGIN; SET LOCAL statement_timeout = '30s';\n${claims(actor)}\n${asRole ? 'SET LOCAL ROLE authenticated;' : ''}\n`);
  return { child, done };
}
async function waitFor(sql, message) {
  const deadline = Date.now() + 20_000;
  do { if (scalar(sql) === 't') return; await setTimeout(100); } while (Date.now() < deadline);
  throw new Error(message);
}
const idle = (name, tag) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${name}' AND state = 'idle in transaction' AND query LIKE '%${tag}%');`;
const waiting = (name) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${name}' AND wait_event_type = 'Lock');`;

/** `first` runs and stays open; `second` is seen waiting on it; then both finish. */
async function race(tag, first, second, { aAdmin = false, bAdmin = false } = {}) {
  const a = session(`ddf-${tag}-a`, aAdmin ? P.admin : P.rep, !aAdmin);
  const b = session(`ddf-${tag}-b`, bAdmin ? P.admin : P.rep, !bAdmin);
  try {
    a.child.stdin.write(`${first}; SELECT 1 /* ${tag}-ready */;\n`);
    await waitFor(idle(`ddf-${tag}-a`, `${tag}-ready`), `${tag}: the first change never finished`);
    b.child.stdin.end(`${second};\nCOMMIT;\n`);
    await waitFor(waiting(`ddf-${tag}-b`), `${tag}: the second change never waited`);
    a.child.stdin.end('COMMIT;\n');
    return await Promise.all([a.done, b.done]);
  } finally {
    a.child.kill();
    b.child.kill();
  }
}

async function concurrencyCases() {
  const hide = `UPDATE public.profiles SET denied_pages = ARRAY['dispatch'] WHERE id = '${P.rep}'`;
  // The dispatch is open first: hiding the page waits for it, and the dispatch is kept.
  let [p, q] = await race('a6d', `SELECT ${wizard([person(loc(3, 2), 'valid')], 'a6-1')}`, hide, { bAdmin: true });
  assert.equal(p.status, 0, p.stderr);
  assert.equal(q.status, 0, q.stderr);
  assert.equal(holder(loc(3, 2)), `dispatched:${P.valid}`);
  deny('rep', []);
  // The page is being hidden first: the dispatch waits, then is refused.
  [p, q] = await race('a6h', hide, `SELECT ${wizard([person(loc(3, 2), 'untracked')], 'a6-2', false, 'reassign')}`, { aAdmin: true });
  assert.equal(p.status, 0, p.stderr);
  assert.match(q.stderr, /PAGE_ACCESS_DENIED: dispatch/);
  assert.equal(holder(loc(3, 2)), `dispatched:${P.valid}`);
  deny('rep', []);
  console.log('[A6] a page change and a dispatch at the same moment settle in order, both ways');

  // Crew delete first: the waiting reassign lands on its own person afterwards and the version moves on.
  ok('B3 setup', 'rep', wizard([crew(loc(16, 1), 'b'), crew(loc(16, 2), 'c')], 'b3-setup'));
  let old = version(jobId(16));
  let [x, y] = await race('b3d', deleteCrew('b'), `SELECT ${wizard([person(loc(16, 1), 'valid')], 'b3-1', false, 'reassign')}`);
  assert.equal(x.status, 0, x.stderr);
  assert.equal(y.status, 0, y.stderr);
  assert.equal(holder(loc(16, 1)), `dispatched:${P.valid}`);
  assert.notEqual(version(jobId(16)), old);
  // Reassign away from the crew first: the waiting delete finds no row left on the job and still completes.
  old = version(jobId(16));
  [x, y] = await race('b3r', `SELECT ${wizard([person(loc(16, 2), 'untracked')], 'b3-2', false, 'reassign')}`, deleteCrew('c'));
  assert.equal(x.status, 0, x.stderr);
  assert.equal(y.status, 0, y.stderr);
  assert.equal(holder(loc(16, 2)), `dispatched:${P.untracked}`, 'B3: the new assignment survives the crew delete');
  assert.equal(scalar(`SELECT count(*) FROM public.ground_crews WHERE id = '${CREW.c}';`), '0');
  assert.notEqual(version(jobId(16)), old);
  // Assigning TO the crew while it is being deleted: refused whole, nothing half-written.
  const history = historyCount(jobId(16));
  [x, y] = await race('b3t', deleteCrew('d'), `SELECT ${wizard([crew(loc(16, 1), 'd')], 'b3-3', false, 'reassign')}`);
  assert.equal(x.status, 0, x.stderr);
  assert.notEqual(y.status, 0);
  assert.match(y.stderr, /INVALID_CREW|foreign key/);
  assert.equal(holder(loc(16, 1)), `dispatched:${P.valid}`);
  assert.equal(historyCount(jobId(16)), history);
  assert.equal(scalar(`SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = '${key('b3-3')}';`), '0');
  const expire = (days) => `UPDATE public.applicator_licenses SET expiry_date = CURRENT_DATE + (${days}) WHERE profile_id = '${P.valid}'`;
  for (const [tag, n, save] of [['c9d', 16, wizard([person(loc(16, 2), 'valid')], 'c9-1', false, 'reassign')], ['c9j', 11, assign(jobId(11), 'valid', 'c9-2')]]) {
    [x, y] = await race(tag, `SELECT ${save}`, expire(-3), { bAdmin: true });
    assert.equal(x.status, 0, x.stderr);
    assert.equal(y.status, 0, y.stderr);
    assert.equal(warnings(jobId(n)), 0, 'C9: it was saved while the license was current');
    force(`${expire(200)};`);
  }
  for (const [tag, save] of [['c9e', wizard([person(loc(4, 2), 'valid')], 'c9-3')], ['c9k', assign(jobId(2), 'valid', 'c9-4')]]) {
    [x, y] = await race(tag, expire(-3), `SELECT ${save}`, { aAdmin: true });
    assert.equal(x.status, 0, x.stderr);
    assert.match(y.stderr, /LICENSE_EXPIRED/, `C9: the second call sees the edit: ${y.stderr}`);
    force(`${expire(200)};`);
  }
  console.log('[C9] a license edit and an assignment take turns, both ways, on both routes');

  // A cancelled row re-dispatched to its own crew on the older route: the delete waits, then advances the job again.
  ok('B5 setup', 'rep', wizard([crew(loc(16, 2), 'e')], 'b5-setup', false, 'reassign'));
  ok('B5 setup', 'rep', removal(loc(16, 2), 'b5-off'));
  [x, y] = await race('b5', `SELECT ${oldDispatch([crew(loc(16, 2), 'e')], 'b5-on')}; SELECT 'v=' || updated_at FROM public.jobs WHERE id = '${jobId(16)}'`, deleteCrew('e'));
  assert.equal(x.status, 0, x.stderr);
  assert.equal(y.status, 0, y.stderr);
  const dispatched = x.stdout.match(/v=(.*)/)[1].trim();
  assert.equal(holder(loc(16, 2)), 'none');
  assert.notEqual(version(jobId(16)), dispatched, 'B5: a form opened after the dispatch is stale once the crew is gone');
  console.log('[B5] crew delete during a re-dispatch to that crew: the delete waits and the job version advances again');
  console.log('[B3] crew delete against reassign, both orders, and against a dispatch to that crew: every change is whole');
}

async function main() {
  if (!REUSE) {
    buildContainer({ stopBefore: path.basename(ACCESS) });
    seedUsers();
  }
  assert.ok(USERS.admin);
  seed();
  const oldBodies = bodies();
  const oldSettings = settings();
  const oldPolicy = historyPolicy();
  assert.equal(crewTrigger(), '0:false');

  // The defects exist on the old code (rolled back or on their own jobs).
  assert.match(attempt(P.repNoDispatch, asUser(`SELECT ${wizard([person(loc(1, 1), 'valid')], 'pre-a')}::text INTO v;`)), /^ok\|/);
  assert.match(attempt(P.rep, asUser(`SELECT ${wizard([person(loc(1, 1), 'expired1')], 'pre-c', true)}::text INTO v;`)), /OVERRIDE_REQUIRES_ADMIN/);
  console.log('[before] on the old code the hidden page does not stop a dispatch, and a rep cannot continue past an expired license');
  staffingCases({ fixed: false });
  // Reset the staffing fixtures for the second pass.
  force(`DELETE FROM public.job_location_dispatches WHERE job_id IN (${[10, 11, 12, 13, 14, 15].map((n) => `'${jobId(n)}'`).join(',')});
    UPDATE public.jobs SET status = 'scheduled', applicator_id = NULL WHERE id IN (${[10, 13, 14, 15].map((n) => `'${jobId(n)}'`).join(',')});
    UPDATE public.profiles SET is_active = false WHERE id = '${P.sleeper}';
    INSERT INTO public.ground_crews (id, name) VALUES ('${CREW.a}', 'Invented Crew a ${RUN}');`);

  // R1: apply the way the live apply sends it, reverse, and apply again.
  const applied = applyAsOneMessage(path.join(ROOT, ACCESS), { allowFailure: true });
  assert.equal(applied.status, 0, applied.stderr);
  const second = applyAsOneMessage(path.join(ROOT, STAFFING), { allowFailure: true });
  assert.equal(second.status, 0, second.stderr);
  const newBodies = bodies();
  assert.notEqual(newBodies, oldBodies);
  assert.equal(settings(), oldSettings, 'R1: owner, mode, search_path, signature, defaults and grants unchanged');
  assert.equal(crewTrigger(), '1:true');
  assert.match(applyFile(ACCESS).stderr, /DISPATCH_ACCESS_LICENSE_PREFLIGHT/, 'a second apply refuses');
  assert.match(applyFile(STAFFING).stderr, /STAFFING_VERSION_PREFLIGHT/, 'a second apply refuses');
  const data = everything();
  applyOk(STAFFING_REVERSE);
  applyOk(ACCESS_REVERSE);
  assert.equal(historyPolicy(), oldPolicy, 'R1: the reverse files restore the history policy');
  assert.equal(bodies(), oldBodies, 'R1: the reverse files restore the previous bodies');
  assert.equal(settings(), oldSettings);
  assert.equal(crewTrigger(), '0:false');
  assert.notEqual(applyFile(ACCESS_REVERSE).status, 0, 'a second reverse refuses');
  assert.notEqual(applyFile(STAFFING_REVERSE).status, 0, 'a second reverse refuses');
  applyOk(ACCESS);
  applyOk(STAFFING);
  assert.equal(bodies(), newBodies);
  assert.equal(settings(), oldSettings);
  assert.equal(everything(), data, 'R1: neither direction changes a row');
  for (const role of ['anon', 'authenticated', 'service_role', 'public']) {
    assert.equal(scalar(`SELECT has_function_privilege('${role}', 'public._advance_jobs_on_crew_delete()', 'EXECUTE');`), 'f');
  }
  console.log('[R1] apply, reverse, apply again: bodies and settings exact, no row changed');

  pageAccessCases();
  licenseCases();
  staffingCases({ fixed: true });
  await concurrencyCases();

  if (REUSE) { applyOk(STAFFING_REVERSE); applyOk(ACCESS_REVERSE); psql("DELETE FROM supabase_migrations.schema_migrations WHERE version IN ('20270430110100', '20270430110200');"); }
  console.log('DISPATCH_DB_FIXES_PROOF_PASS');
}

try {
  await main();
} finally {
  removeContainer();
}
