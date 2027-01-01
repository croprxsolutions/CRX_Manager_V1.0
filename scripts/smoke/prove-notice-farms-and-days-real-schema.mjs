#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270506210000_notice_farms_and_days.sql.
 * Contract: docs/plans/2026-12-29-notice-farms-and-days-CONTRACT.md.
 *
 *   node scripts/smoke/prove-notice-farms-and-days-real-schema.mjs
 *
 * Builds the production baseline plus every migration before this one in a container with no network, makes the example jobs through
 * the real functions, asks which farms the notice is recorded for before the apply and after it, then undoes it and applies it again.
 * Every expected farm and day is written out here from the fixture, never read from the function under test. Invented data only.
 * "Recorded" is a line in the notice log, always as failed: this run sends no email and proves nothing about one.
 *
 * Each run has its own container, crx-proof-notice-farms-<process>-<time>, removed at the end; KEEP_CONTAINER=1 keeps it for a look.
 * NOTICE_FARMS_CONTAINER=<name> keeps a container with a template, so a later run with that name starts from it instead of rebuilding.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

delete process.env.FIELDBILL_CONTAINER;
if (process.env.NOTICE_FARMS_CONTAINER) process.env.FIELDBILL_CONTAINER = process.env.NOTICE_FARMS_CONTAINER;
else process.env.UNDO_PATHS_CONTAINER = `crx-proof-notice-farms-${process.pid}-${Date.now().toString(36)}`;
const { H, CASES, OUT, SQL, HASH, CANDIDATE, REVERSE, say, prepareDatabase } = await import('./prove-field-billing-preview-real-schema.mjs');
const { applyAsOneMessage, docker, NAME, psql, removeContainer, replay, ROOT } = H;
const { prove } = await import('./field-billing-preview-proof-cases.mjs');

const MINE = '20270506210000_notice_farms_and_days.sql';
const STEM = path.basename(MINE, '.sql');
const migration = (name) => path.join(ROOT, 'supabase', 'migrations', name);
const smokeFile = (name) => path.join(ROOT, 'scripts', 'smoke', name);
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
// Read once: what is hashed is what every apply runs, whatever happens to the file meanwhile.
const MINE_SQL = lf(migration(MINE));
const MINE_HASH = createHash('sha256').update(MINE_SQL, 'utf8').digest('hex');
const MINE_DIR = mkdtempSync(path.join(tmpdir(), 'nfarms-'));
const PROOF_DIR = process.env.FIELDBILL_PROOF_DIR || path.join(ROOT, '..', 'field-db-proof', 'notice-farms', NAME);

const errorOf = (r) => (r.status === 0 ? 'applied' : (r.stderr.match(/NOTICE_FARMS_\w+: [^\n]*/) ?? r.stderr.match(/ERROR[^\n]*/) ?? [r.stderr.slice(0, 300)])[0].trim().replace(/^NOTICE_FARMS_(PREFLIGHT|POSTFLIGHT|REVERSE): /, ''));
function applyText(sql) {
  const copy = path.join(MINE_DIR, MINE);
  writeFileSync(copy, sql);
  return errorOf(applyAsOneMessage(copy, { allowFailure: true }));
}
const runSql = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql, allowFailure: true });

/** Cases this database cannot run yet. */
const notRun = [];

async function cases(x) {
  const { same, call, rpc, code, val, asFixture, nid, q, mkJob, mkProduct, tank, pass, close, saveExpr, preview, choose, attemptAnon,
    ADMIN, REP, REP2, APP, INACTIVE_ADMIN, P1: SMITH, P2: JONES, P3: WEST } = x;
  const { attempt, USERS } = H;
  const TODAY = val("SELECT (now() AT TIME ZONE 'America/Chicago')::date;");
  const EAST1 = nid(); const EAST2 = nid(); const OFFICE = nid();
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES ('${OFFICE}','nf-office@example.invalid','{"full_name":"[NF] Office","role":"office"}'::jsonb);`);
  asFixture(`UPDATE public.profiles SET role='office' WHERE id='${OFFICE}';
    UPDATE public.customers SET farm_name='Smith', email='smith@example.invalid', account_number='7001' WHERE id='${SMITH}';
    UPDATE public.customers SET farm_name='Jones', email=' jones@example.invalid ', account_number='7002' WHERE id='${JONES}';
    UPDATE public.customers SET farm_name='West', email='west@example.invalid', account_number='7003' WHERE id='${WEST}';
    INSERT INTO public.customers(id,farm_name,email,account_number,is_active,assigned_tier) VALUES
      ('${EAST1}','East Side','east-one@example.invalid','1042',true,1),('${EAST2}','EAST   side ',NULL,'2087',true,1);
    UPDATE public.app_settings SET setting_value='2026-01-01' WHERE setting_key='field_billing_start_date';`);
  const NAMED = { [SMITH]: 'Smith', [JONES]: 'Jones', [WEST]: 'West', [EAST1]: 'East-1042', [EAST2]: 'East-2087' };

  // --- Asking which farms ---------------------------------------------------------------------------------------------
  const MON = '2026-11-16'; const TUE = '2026-11-17'; const WED = '2026-11-18';
  const askExpr = (job, key = `nf-${nid()}`, text = 'Neutral text', actor = ADMIN) =>
    `public.record_job_post_notifications('${job}'::uuid,'Spraying notice',${q(text)},'${actor}'::uuid,'${key}')`;
  const refusal = (raw) => raw.replace(/^[^|]*\|/, '').match(/^[A-Z_]+(: none of the growers)?/)?.[0] ?? raw;
  const farmText = (f) => `${NAMED[f.customer_id]}${f.spray_day ? ` ${f.spray_day}` : ''}`;
  const listText = (farms) => farms.map(farmText).sort().join(', ') || 'nobody';
  const ask = (job, key, text, actor) => rpc(actor ?? ADMIN, askExpr(job, key, text, actor));
  const askText = (raw) => (raw.startsWith('ok|') ? listText(JSON.parse(raw.slice(3)).recipients) : refusal(raw));
  const lookRaw = (job, actor = ADMIN) => rpc(actor, `public.preview_job_post_notice('${job}'::uuid)`, { commit: false });
  const lookText = (job) => { const raw = lookRaw(job); return raw.startsWith('ok|') ? listText(JSON.parse(raw.slice(3)).farms) : refusal(raw); };
  const rowsOf = (job) => Number(val(`SELECT count(*) FROM public.job_notifications WHERE job_id='${job}';`));
  /** "Smith[A B] Jones[]": the fields each farm may be shown, by their letter in the fixture; [?] when the record does not say. */
  const fieldText = (raw, fields) => JSON.parse(raw.slice(3)).recipients
    .map((r) => `${NAMED[r.customer_id]}[${r.field_ids === null ? '?' : r.field_ids.map((f) => 'ABCDEFGH'[fields.indexOf(f)] ?? 'X').sort().join('')}]`).sort().join(' ');

  // --- Tank-stock jobs, made and closed through the real functions ------------------------------------------------------
  const since = (shares) => [{ from: '2026-01-01', shares }];
  const PRODUCT = mkProduct();
  const line = { product: PRODUCT, rate: 1, price: 1000 };
  const refresh = (fields) => fields.forEach((f) => psql(`SELECT public._refresh_field_billing_defaults_copy_20270303('${f}');`));
  const tankJob = (opts) => { const J = mkJob({ recipe: [line], ...opts }); refresh(J.fields); return J; };
  const loadFor = (J, acres) => tank(J, [{ product: PRODUCT, amount: acres, line: J.lines[0] }], { acres });
  const leave = (J, f) => call(ADMIN, `public.close_field_remaining_acres('${J.job}'::uuid,'${J.fields[f]}'::uuid,20,'too wet','rest-${nid()}')`, 'close the rest');
  // work: [[field index or id, acres, day]]; unsprayed: the planned fields closed at 0 acres.
  function sprayed(J, work, unsprayed = []) {
    J.load = loadFor(J, work.reduce((s, w) => s + w[1], 0));
    J.passes = work.map(([f, acres, day]) => pass(J, J.fields[f] ?? f, [[J.load, acres]], { day, actor: ADMIN }));
    unsprayed.forEach((f) => leave(J, f));
    close(J);
    return J;
  }
  function field(owner, split) {
    const [f, v] = [nid(), nid()];
    asFixture(`INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${f}','${owner}','[NF] ${f.slice(-4)}',50,true,'IA');
      ${split ? `INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v}','${f}',1,'2026-01-01');
        INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES
        ${Object.entries(split).map(([c, pct]) => `('${v}','${c}',${pct * 1e6},${pct * 1e6})`).join(',')};` : ''}`);
    refresh([f]);
    return f;
  }
  const startFix = (J) => call(ADMIN, `public.start_field_job_correction('${J.job}'::uuid,'proof','start-${nid()}')`, 'start').correction_id;
  const finishFix = (J, fix) => call(ADMIN, `public.finish_field_job_correction('${J.job}'::uuid,'${fix}'::uuid,'finish-${nid()}')`, 'finish');
  const removePass = (record) => call(ADMIN, `public.review_field_work_pass('${record}'::uuid,'removed','not sprayed',(SELECT entry_version FROM public.job_applied_records WHERE id='${record}'),'rm-${nid()}')`, 'remove');

  // --- Ordinary jobs, completed through complete_job --------------------------------------------------------------------
  let no = 0;
  /** fields: [[field id, sprayed acres]]; shares: [[field id, customer, pct]]; product: only for a job that is billed */
  function ordinary({ customer = SMITH, fields, shares = [], day = TUE, product = null }) {
    const job = nid(); no += 1;
    asFixture(`INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,created_by,total_acres,stock_path)
        VALUES ('${job}','NF-${no}','${customer}','${MON}','in_progress','${ADMIN}',${fields.length * 40},'at_completion');
      ${fields.map(([f], i) => `INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${job}','${f}',40,${i});`).join('')}
      ${shares.map(([f, c, pct]) => `INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct) VALUES ('${job}','${f}','${c}',${pct});`).join('')}
      ${product ? `INSERT INTO public.job_chemicals(job_id,product_id,quantity,unit,rate_per_acre,rate_unit,price_per_unit_cents,cost_per_unit_cents,sort_order,customer_supplied)
        VALUES ('${job}','${product}',${fields.length * 40},'gal',1,'gal',1000,500,1,false);` : ''}`);
    const info = { sprayed_on: day, field_acres: fields.map(([f, acres]) => ({ field_id: f, acres_applied: acres })) };
    call(ADMIN, `public.complete_job('${job}'::uuid,${q(JSON.stringify(info))}::jsonb,'${ADMIN}'::uuid,'done-${job}')`, 'complete');
    return { job, fields: fields.map(([f]) => f) };
  }

  // --- The examples: recorded for whom before, and for whom after, on which day, with which fields --------------------
  const examples = [];
  const example = (number, name, J, before, after, fields) => examples.push({ number, name, J, before, after, fields });

  const T1 = sprayed(tankJob({ fields: [{ acres: 20, owner: JONES, split: since({ [JONES]: 100 }) }], shares: [{ field: 0, customer: SMITH, pct: 100 }] }), [[0, 20, TUE]]);
  example('T1', 'Tank-stock: the job was saved under Smith, Field Setup says Jones, the office did not pick the job\'s split', T1, 'Smith', `Jones ${TUE}`, 'Jones[A]');
  const shared = field(SMITH, { [SMITH]: 50, [JONES]: 50 });
  const T2 = tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }] }); T2.fields.push(shared); sprayed(T2, [[0, 20, TUE], [1, 10, TUE]]);
  example('T2', 'Tank-stock: a field shared by Smith and Jones was added in the field', T2, 'Smith', `Jones ${TUE}, Smith ${TUE}`, 'Jones[B] Smith[AB]');
  const twoDays = () => sprayed(tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }, { acres: 20, owner: JONES, split: since({ [JONES]: 100 }) }] }), [[0, 20, MON], [1, 20, WED]]);
  const T3 = twoDays();
  example('T3', 'Tank-stock: Smith sprayed Monday, Jones Wednesday', T3, 'Jones, Smith', `Jones ${WED}, Smith ${MON}`, 'Jones[B] Smith[A]');
  const T4 = sprayed(tankJob({ fields: [{ acres: 20, split: [{ from: '2026-01-01', shares: { [SMITH]: 100 } }, { from: WED, shares: { [JONES]: 100 } }] }], shares: [{ field: 0, customer: SMITH, pct: 100 }] }), [[0, 5, MON], [0, 10, WED]]);
  example('T4', 'Tank-stock: one field, Monday under Smith, Wednesday under Jones; neither may be shown its acres', T4, 'Smith', `Jones ${WED}, Smith ${MON}`, 'Jones[] Smith[]');
  const T5 = sprayed(tankJob({ fields: [{ acres: 20, split: [{ from: '2026-01-01', shares: { [SMITH]: 100 } }, { from: WED, shares: { [SMITH]: 60, [JONES]: 40 } }] }] }), [[0, 5, MON], [0, 10, WED]]);
  example('T5', 'Tank-stock: Jones joins Smith on the field from Wednesday; Smith pays on every pass', T5, 'Jones, Smith', `Jones ${WED}, Smith ${WED}`, 'Jones[] Smith[A]');
  const T6 = sprayed(tankJob({ fields: [{ acres: 20, owner: JONES, split: since({ [JONES]: 100 }) }], shares: [{ field: 0, customer: WEST, pct: 100 }] }), [[0, 20, TUE]]);
  choose(T6, 'split', T6.fields[0], 'job_split');
  example('T6', 'Tank-stock: the office picked the job\'s split', T6, 'West', `West ${TUE}`, 'West[A]');
  const T7 = sprayed(tankJob({ fields: [{ acres: 20, owner: JONES }] }), [[0, 20, TUE]]);
  example('T7', 'Tank-stock: a field of Jones with no split', T7, 'Smith', `Jones ${TUE}`, 'Jones[A]');
  const T8 = tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }, { acres: 20, owner: JONES, split: since({ [JONES]: 100 }) }] }); sprayed(T8, [[0, 20, TUE]], [1]);
  example('T8', 'Tank-stock: the field of Jones was not sprayed', T8, 'Smith', `Smith ${TUE}`, 'Smith[A]');
  const T9 = sprayed(tankJob({ fields: [{ acres: 20, split: [{ from: '2026-01-01', shares: { [SMITH]: [100, 0], [WEST]: [0, 100] } }] }] }), [[0, 20, TUE]]);
  example('T9', 'Tank-stock with no service: West pays only for the spraying, so owes $0, and is still on the list', T9, 'Smith', `Smith ${TUE}, West ${TUE}`, 'Smith[A] West[A]');
  const T10 = tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }] }); loadFor(T10, 20);
  call(ADMIN, `public.end_field_job_unsprayed('${T10.job}'::uuid,'rain','rain-${nid()}')`, 'end unsprayed');
  example('T10', 'Tank-stock: ended unsprayed', T10, 'NO_RECIPIENTS', 'NO_RECIPIENTS');
  // Emptied by a correction, then corrected again: no filed record is left to carry the mark.
  const T11 = sprayed(tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }] }), [[0, 20, TUE]]);
  const emptying = startFix(T11); removePass(T11.passes[0]); finishFix(T11, emptying); startFix(T11);
  example('T11', 'Tank-stock: a correction emptied the job and a new one is open', T11, 'NO_RECIPIENTS', 'APPLICATION_RECORD_BEING_CORRECTED');
  const T13 = tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }] }); T13.fields.push(field(JONES)); sprayed(T13, [[0, 20, TUE], [1, 10, TUE]]);
  asFixture(`UPDATE public.job_applied_record_fields SET extra_added_under_customer_id='${WEST}' WHERE application_record_id='${T13.passes[1]}';`);
  example('T13', 'Tank-stock: a field of Jones with no split was added in the field, under West', T13, 'Smith', `Smith ${TUE}, West ${TUE}`, 'Smith[A] West[B]');
  // Starts written in UTC: Oct 31 11:30 PM (CDT), Nov 1 11:30 PM (CST, after the clocks went back), Mar 8 11:30 PM (CDT, after they went forward).
  const clock = tankJob({ fields: [{ acres: 10, split: since({ [SMITH]: 100 }) }, { acres: 10, owner: JONES, split: since({ [JONES]: 100 }) }, { acres: 10, owner: WEST, split: since({ [WEST]: 100 }) }] });
  clock.load = loadFor(clock, 30);
  [['2026-11-01T04:30:00Z', '2026-11-01T05:10:00Z'], ['2026-11-02T05:30:00Z', '2026-11-02T06:10:00Z'], ['2026-03-09T04:30:00Z', '2026-03-09T05:10:00Z']].forEach(([from, to], i) =>
    call(ADMIN, saveExpr(clock, clock.fields[i], [[clock.load, 10]], { day: TUE }).replace(`${TUE}T09:00:00-06:00`, from).replace(`${TUE}T09:00:00-06:00`, to), 'clock pass'));
  close(clock);
  example('T12', 'Tank-stock: passes over Central midnight and around both clock changes, closed weeks later', clock, 'Jones, Smith, West', 'Jones 2026-11-01, Smith 2026-10-31, West 2026-03-08', 'Jones[B] Smith[A] West[C]');

  const O1 = ordinary({ fields: [[field(JONES), 40], [field(WEST, { [WEST]: 100 }), 40]] });
  example('O1', 'Ordinary job of Smith: Jones owns a sprayed field with no split anywhere', O1, 'Smith, West', `Jones ${TUE}, West ${TUE}`, 'Jones[A] West[B]');
  const O2 = ordinary({ fields: [[field(SMITH, { [SMITH]: 100 }), 40], [field(JONES, { [JONES]: 100 }), 40]] });
  asFixture(`DELETE FROM public.job_fields WHERE job_id='${O2.job}' AND field_id='${O2.fields[1]}';`);
  example('O2', 'Ordinary: the sprayed field of Jones later left the job', O2, 'Smith', `Jones ${TUE}, Smith ${TUE}`, 'Jones[B] Smith[A]');
  const O3 = ordinary({ fields: [[shared, 40]], shares: [] });
  example('O3', 'Ordinary: Field Setup\'s split, two farms on one field', O3, 'Jones, Smith', `Jones ${TUE}, Smith ${TUE}`, 'Jones[A] Smith[A]');
  const o4 = field(SMITH, { [SMITH]: 100 });
  const O4 = ordinary({ fields: [[o4, 40], [field(JONES, { [JONES]: 100 }), 0]], shares: [[o4, WEST, 100]] });
  example('O4', 'Ordinary: a split saved on the job wins, and a field at 0 acres does not count', O4, 'West', `West ${TUE}`, 'West[A]');
  const O5 = ordinary({ fields: [[field(JONES), 40], [field(WEST, { [WEST]: 100 }), 40]] });
  asFixture(`UPDATE public.application_records SET sprayed_revision=NULL WHERE source_id='${O5.job}'; DELETE FROM public.application_record_fields WHERE application_record_id IN (SELECT id FROM public.application_records WHERE source_id='${O5.job}');`);
  example('O5', 'Ordinary: an old record that names no fields, so every field on the job, in the same order', O5, 'Smith, West', `Jones ${TUE}, West ${TUE}`, 'Jones[?] West[?]');
  const O6 = ordinary({ fields: [] });
  example('O6', 'Ordinary: no fields', O6, 'Smith', `Smith ${TUE}`, 'Smith[?]');
  const bare = (fields) => { const J = ordinary({ fields }); asFixture(`DELETE FROM public.application_record_fields WHERE application_record_id IN (SELECT id FROM public.application_records WHERE source_id='${J.job}'); DELETE FROM public.application_records WHERE source_id='${J.job}';`); return J; };
  const O7 = bare([[field(SMITH, { [SMITH]: 100 }), 40]]);
  example('O7', 'Ordinary: fields, but no record was filed', O7, 'NO_RECIPIENTS', 'NO_RECIPIENTS');
  const O8 = bare([]); asFixture(`DELETE FROM public.job_applied_info WHERE job_id='${O8.job}';`);
  example('O8', 'Ordinary: no fields and no record; the job\'s date is used', O8, 'Smith', `Smith ${MON}`, 'Smith[?]');
  const O9 = bare([]); asFixture(`DELETE FROM public.job_applied_info WHERE job_id='${O9.job}'; INSERT INTO public.job_applied_info(job_id,actual_start_time) VALUES ('${O9.job}','2026-11-19T04:30:00Z');`);
  example('O9', 'Ordinary: no fields and no record; the day it was started (10:30 PM Central) is used', O9, 'Smith', `Smith ${WED}`, 'Smith[?]');
  const O10 = ordinary({ fields: [[field(EAST1, { [EAST1]: 100 }), 40], [field(EAST2, { [EAST2]: 100 }), 40], [field(JONES, { [JONES]: 100 }), 40]] });
  example('O10', 'Ordinary: two farms with one name, one of them without an email', O10, 'East-1042, East-2087, Jones', `East-1042 ${TUE}, East-2087 ${TUE}, Jones ${TUE}`, 'East-1042[A] East-2087[B] Jones[C]');
  const O11 = ordinary({ fields: [[field(SMITH, { [SMITH]: 100 }), 40]] }); asFixture(`UPDATE public.jobs SET status='in_progress' WHERE id='${O11.job}';`);
  example('O11', 'A job that is not finished', O11, 'JOB_NOT_POST_NOTIFIABLE', 'JOB_NOT_POST_NOTIFIABLE');
  example('O12', 'A job that does not exist', { job: nid(), fields: [] }, 'JOB_NOT_FOUND', 'JOB_NOT_FOUND');
  const O13 = ordinary({ fields: [[field(SMITH, { [SMITH]: 100 }), 40]] }); asFixture(`UPDATE public.application_records SET being_corrected=true WHERE source_id='${O13.job}';`);
  example('O13', 'The spray record is marked as being corrected', O13, 'APPLICATION_RECORD_BEING_CORRECTED', 'APPLICATION_RECORD_BEING_CORRECTED');

  // --- Before ------------------------------------------------------------------------------------------------------------
  for (const e of examples) same(`${e.number}a`, `Before: ${e.name}`, e.before, askText(ask(e.J.job)));
  // Tries made before the apply, as an old tab would keep them: a farm is added, replaced, or swapped for another by the new rule.
  const added = { job: T2.job, key: 'nf-old-added' }; const replaced = { job: T1.job, key: 'nf-old-replaced' };
  const SW = sprayed(tankJob({ fields: [{ acres: 20, split: since({ [JONES]: 50, [WEST]: 50 }) }], shares: [{ field: 0, customer: SMITH, pct: 50 }, { field: 0, customer: WEST, pct: 50 }] }), [[0, 20, TUE]]);
  const swapped = { job: SW.job, key: 'nf-old-swapped' }; const kept = { job: T8.job, key: 'nf-old-kept' };
  same('R1a', 'Before: four tries an old tab keeps', 'Smith | Smith | Smith, West | Smith', [added, replaced, swapped, kept].map((t) => { t.first = ask(t.job, t.key); return askText(t.first); }).join(' | '));

  // --- The apply -----------------------------------------------------------------------------------------------------------
  const IMPL = 'public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)';
  const state = () => val(`SELECT string_agg(proname||' '||md5(replace(prosrc,chr(13),''))||' '||coalesce(proacl::text,'-')||' '||provolatile::text||prosecdef||proconfig::text||pg_get_function_arguments(oid)||' '||md5(coalesce(obj_description(oid,'pg_proc'),'-')),' | ' ORDER BY proname)
    FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('record_job_post_notifications','_record_job_post_notifications_replay_impl_20261015','confirm_job_notification_sent','record_job_pre_notifications','_job_post_notice_farms','preview_job_post_notice');`);
  const TABLES = ['jobs', 'job_fields', 'job_field_shares', 'job_applied_records', 'job_applied_record_fields', 'application_records', 'application_record_fields', 'field_billing_defaults', 'field_billing_split_versions',
    'field_job_billings', 'invoices', 'invoice_items', 'commissions', 'inventory', 'inventory_transactions', 'job_notifications', 'idempotency_keys', 'activity_feed', 'customers', 'profiles']
    // field_job_billings comes with the migration that makes a tank job's invoices.
    .filter((t) => t !== 'field_job_billings' || val("SELECT to_regclass('public.field_job_billings') IS NOT NULL;") === 't');
  const rows = () => val(`SELECT md5(concat_ws('|',${TABLES.map((t) => `(SELECT md5(coalesce(string_agg(md5(t::text),'' ORDER BY md5(t::text)),'')) FROM public.${t} t)`).join(',')}));`);
  const oldWords = val(`SELECT md5(obj_description('${IMPL}'::regprocedure,'pg_proc'));`); assert.match(oldWords, /^[0-9a-f]{32}$/);
  const stateBefore = state(); const rowsBefore = rows();
  const pins = [...MINE_SQL.slice(0, MINE_SQL.indexOf('$preflight$;')).matchAll(/\('(\w+)', '(public\.[^']+)', '([0-9a-f]{32})'/g)];
  assert.equal(pins.length, 11);
  const drift = pins.map(([, , sig, md5]) => applyText(MINE_SQL.replace(md5, '0'.repeat(32))) === `not as reviewed (body, owner, settings or grants): ${sig}`);
  psql(`GRANT EXECUTE ON FUNCTION ${IMPL} TO authenticated;`); const opened = applyText(MINE_SQL); psql(`REVOKE EXECUTE ON FUNCTION ${IMPL} FROM authenticated;`);
  const post = MINE_SQL.lastIndexOf("'postgres=X/postgres')"); const wrongAfter = applyText(MINE_SQL.slice(0, post) + MINE_SQL.slice(post).replace('postgres=X/postgres', 'nobody'));
  const piecemeal = /ERROR/.test(runSql(MINE_SQL).stderr);
  same('A1', 'Refused over any changed function it reads, an opened grant, a wrong result, or statement by statement; nothing changes',
    `${pins.map(() => 'true').join(' ')} | not as reviewed (body, owner, settings or grants): ${IMPL} | a function has the wrong body, mode, owner, settings or grants | true | same same`,
    `${drift.join(' ')} | ${opened} | ${wrongAfter.split(':')[0]} | ${piecemeal} | ${state() === stateBefore ? 'same' : state()} ${rows() === rowsBefore ? 'same' : 'ROWS CHANGED'}`);
  // As if new functions went to a reporting login by default: the migration takes that grant back, and the state below has no trace of it.
  psql('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO metabase_ro;');
  const applied = applyText(MINE_SQL); const again = applyText(MINE_SQL);
  psql('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM metabase_ro;');
  same('A2', 'Applies once, as one message, also where new functions go to a reporting login by default, and changes no row', 'applied | this migration was already applied | same', `${applied} | ${again} | ${rows() === rowsBefore ? 'same' : 'ROWS CHANGED'}`);
  const stateAfter = state();
  same('A3', 'The public functions beside it are untouched', 'same', ['record_job_post_notifications', 'confirm_job_notification_sent', 'record_job_pre_notifications']
    .every((f) => stateBefore.split(' | ').find((s) => s.startsWith(`${f} `)) === stateAfter.split(' | ').find((s) => s.startsWith(`${f} `))) ? 'same' : 'CHANGED');

  // --- After ---------------------------------------------------------------------------------------------------------------
  for (const e of examples) {
    const nobody = e.after === 'NO_RECIPIENTS';
    same(`${e.number}b`, `After, the preview: ${e.name}`, nobody ? 'nobody' : e.after, lookText(e.J.job));
    const n = rowsOf(e.J.job); const raw = ask(e.J.job);
    same(`${e.number}c`, 'After, recorded: the same farms and days, one log row each, and the fields each may be shown', `${e.after} | ${e.fields ? e.after.split(', ').length : 0} logged | ${e.fields ?? 'none'}`,
      `${askText(raw)} | ${rowsOf(e.J.job) - n} logged | ${raw.startsWith('ok|') ? fieldText(raw, e.J.fields) : 'none'}`);
  }
  const lines = val(`SELECT string_agg(COALESCE(c.farm_name,'none'),', ' ORDER BY a.created_at) FROM public.activity_feed a LEFT JOIN public.customers c ON c.id=a.customer_id
    WHERE a.event_type='job_post_notification_sent' AND a.related_entity_id='${T1.job}';`);
  same('A4', 'The history line names the job\'s customer only when a notice was recorded for that farm (twice before, once after)', 'Smith, Smith, none', lines);

  // --- What the preview gives ------------------------------------------------------------------------------------------------
  const seen = JSON.parse(lookRaw(O10.job).slice(3));
  same('P1', 'The preview names farms and days, tells same names apart by account number (capitals and extra spaces aside), says who has no email and which fields are whose, and gives nothing else',
    'farms,job_id | account_number,customer_id,day_source,farm_name,field_ids,has_email,spray_day | EAST   side  2087 false, East Side 1042 true, Jones null true | no address',
    `${Object.keys(seen).sort()} | ${[...new Set(seen.farms.map((f) => Object.keys(f).sort().join()))]} | ${seen.farms.map((f) => `${f.farm_name} ${f.account_number} ${f.has_email}`).join(', ')} | ${/@|invalid|cents|invoice/i.test(JSON.stringify(seen)) ? 'LEAKS' : 'no address'}`);
  same('P2', 'It says where each day came from', 'spray_record spray_record job_date job_start', [T1, O6, O8, O9].map((J) => JSON.parse(lookRaw(J.job).slice(3)).farms[0].day_source).join(' '));
  same('P3', 'It works in a read-only transaction', 'ok', code(attempt(ADMIN, `SET LOCAL transaction_read_only=on; SET LOCAL ROLE authenticated; SELECT public.preview_job_post_notice('${T3.job}'::uuid) INTO r; v:='read';`)));
  const first = JSON.parse(ask(O10.job, 'nf-shape').slice(3)).recipients;
  same('P4', 'The saved answer keeps every item the old screens read, and gains two', 'customer_id,email,email_idempotency_key,farm_name,field_ids,has_email,is_primary,notification_id,spray_day | jones@example.invalid nf-shape | null null',
    `${Object.keys(first[0]).sort()} | ${first.find((r) => r.customer_id === JONES).email} ${first.find((r) => r.customer_id === JONES).email_idempotency_key.split(':')[0]} | ${first.find((r) => r.customer_id === EAST2).email} ${first.find((r) => r.customer_id === EAST2).email_idempotency_key}`);

  // --- Who may ask -------------------------------------------------------------------------------------------------------------
  const asPages = (who, pages, expression) => { const raw = attempt(who, `SET LOCAL session_replication_role=replica; UPDATE public.profiles SET denied_pages=ARRAY[${pages.map((p) => `'${p}'`).join(',')}]::text[] WHERE id='${who}';
    SET LOCAL session_replication_role=origin; SET LOCAL ROLE authenticated; SELECT ${expression} INTO r; v:=r::text;`); return raw.startsWith('ok|') ? 'yes' : refusal(raw); };
  const PEOPLE = [['admin', ADMIN, []], ['admin, both pages off', ADMIN, ['jobs', 'field-invoices']], ['rep', REP, []], ['rep, only Field Invoices', REP, ['jobs']], ['rep, only Job Schedule', REP, ['field-invoices']],
    ['rep, neither', REP, ['jobs', 'field-invoices']], ['office', OFFICE, []], ['applicator', APP, []], ['driver', USERS.driver, []], ['inactive admin', INACTIVE_ADMIN, []]];
  const may = (expression) => PEOPLE.map(([who, uid, pages]) => `${who}: ${asPages(uid, pages, expression(uid))}`).join('; ');
  const WANT = 'admin: yes; admin, both pages off: yes; rep: yes; rep, only Field Invoices: yes; rep, only Job Schedule: yes; rep, neither: PAGE_ACCESS_DENIED; office: INSUFFICIENT_ROLE; applicator: INSUFFICIENT_ROLE; driver: INSUFFICIENT_ROLE; inactive admin: INSUFFICIENT_ROLE';
  same('W1', 'Who may see the list', WANT, may(() => `public.preview_job_post_notice('${T3.job}'::uuid)`));
  same('W2', 'Who may record: the same people', WANT, may((uid) => askExpr(T3.job, `nf-${nid()}`, 'Neutral text', uid)));
  const forged = rowsOf(T3.job);
  same('W4', 'A rep who names the admin as the sender is refused, and nothing is recorded', 'ACTOR_MISMATCH 0', `${refusal(rpc(REP, askExpr(T3.job, 'nf-forged', 'Neutral text', ADMIN)))} ${rowsOf(T3.job) - forged}`);
  same('W3', 'Nobody signed in, and nobody at all for the private list', 'denied denied denied', [attemptAnon(`SELECT public.preview_job_post_notice('${T3.job}'::uuid)`).stderr, rpc(ADMIN, `to_jsonb((SELECT count(*) FROM public._job_post_notice_farms('${T3.job}'::uuid)))`),
    rpc(REP, `to_jsonb((SELECT count(*) FROM public._job_post_notice_farms('${T3.job}'::uuid)))`)].map((r) => (/permission denied for function/.test(r) ? 'denied' : r)).join(' '));

  // --- Retries --------------------------------------------------------------------------------------------------------------------
  const quiet = (t, run) => { const n = rowsOf(t.job); const r = run(); return `${askText(r)} (${rowsOf(t.job) - n} logged)`; };
  same('R1b', 'After: an old tab finishing its old try gets the farms of that try that still qualify, never a new one, and logs nothing; a new try is recorded for the right farms',
    `Smith (0 logged) then Jones ${TUE}, Smith ${TUE} | NO_RECIPIENTS: none of the growers (0 logged) then Jones ${TUE} | West (0 logged) then Jones ${TUE}, West ${TUE} | Smith (0 logged) then Smith ${TUE}`,
    [added, replaced, swapped, kept].map((t) => `${quiet(t, () => ask(t.job, t.key))} then ${askText(t.next = ask(t.job, `${t.key}-new`))}`).join(' | '));
  same('R1c', 'An old try whose farms did not change comes back exactly as it was stored', 'same', JSON.stringify(JSON.parse(ask(kept.job, kept.key).slice(3))) === JSON.stringify(JSON.parse(kept.first.slice(3))) ? 'same' : 'CHANGED');
  const firstTry = ask(T3.job, 'nf-retry', 'Ref aaaa1111'); const n3 = rowsOf(T3.job);
  same('R2', 'The same request again gives the same answer; another ref, or another person, on that key is refused; nothing is logged', 'same IDEMPOTENCY_INTENT_MISMATCH IDEMPOTENCY_ACTOR_MISMATCH 0',
    `${ask(T3.job, 'nf-retry', 'Ref aaaa1111') === firstTry ? 'same' : 'CHANGED'} ${refusal(ask(T3.job, 'nf-retry', 'Ref bbbb2222'))} ${refusal(ask(T3.job, 'nf-retry', 'Ref aaaa1111', REP))} ${rowsOf(T3.job) - n3}`);
  asFixture("UPDATE public.idempotency_keys SET expires_at=now()-interval '1 minute' WHERE idempotency_key='nf-retry';");
  same('R3', 'A key the server has forgotten starts a new try, as today: the screen drops it before that', '2 logged', `${(ask(T3.job, 'nf-retry', 'Ref aaaa1111'), rowsOf(T3.job) - n3)} logged`);
  // Somebody else records while the first person's request is still on its way: the log shows rows that are neither old nor theirs.
  const logIds = (job) => val(`SELECT string_agg(id::text,',') FROM public.job_notifications WHERE job_id='${job}';`).split(',');
  const confirmed = logIds(T3.job); const other = JSON.parse(ask(T3.job, 'nf-other', 'Ref aaaa1111', REP2).slice(3)); const late = JSON.parse(ask(T3.job, 'nf-late', 'Ref aaaa1111').slice(3));
  const mine = late.recipients.map((r) => r.notification_id); const foreign = logIds(T3.job).filter((r) => !confirmed.includes(r) && !mine.includes(r));
  same('R4', 'After a late first request the log shows exactly the other person\'s rows as new', other.recipients.map((r) => r.notification_id).sort().join(), foreign.sort().join());
  const row = late.recipients[0].notification_id;
  call(ADMIN, `public.confirm_job_notification_sent('${row}'::uuid,NULL,NULL,'${ADMIN}'::uuid,'nf-mark')`, 'mark');
  same('R5', 'A line marked sent without new text keeps the neutral text', 'sent Ref aaaa1111', val(`SELECT status||' '||message FROM public.job_notifications WHERE id='${row}';`));

  // --- Corrections ------------------------------------------------------------------------------------------------------------------
  const both = (J) => { const [a, b] = [lookText(J.job), askText(ask(J.job))]; return a === b || (a === 'nobody' && b === 'NO_RECIPIENTS') ? a : `preview ${a}, recorded ${b}`; };
  const C1 = twoDays(); const c1 = []; let fix = startFix(C1); c1.push(both(C1)); removePass(C1.passes[1]); leave(C1, 1); finishFix(C1, fix); c1.push(both(C1));
  same('C1', 'Nobody while a correction is open; the latest pass removed: its farm is off the list and the other keeps its day', `APPLICATION_RECORD_BEING_CORRECTED | Smith ${MON}`, c1.join(' | '));
  const C2 = sprayed(tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }] }), [[0, 10, MON], [0, 10, WED]]); const c2 = [both(C2)];
  fix = startFix(C2); removePass(C2.passes[1]); finishFix(C2, fix); c2.push(both(C2));
  same('C2', 'The last of two passes removed: the same farm sees the earlier day', `Smith ${WED} | Smith ${MON}`, c2.join(' | '));
  const C3 = tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }, { acres: 20, owner: JONES, split: since({ [JONES]: 100 }) }] }); sprayed(C3, [[0, 10, MON], [0, 10, WED], [1, 20, TUE]]);
  fix = startFix(C3); call(ADMIN, saveExpr(C3, C3.fields[1], [[C3.load, 10]], { day: WED, record: C3.passes[1] }), 'move'); finishFix(C3, fix);
  same('C3', 'A pass moved to another field counts for that field\'s farm', `Jones ${WED}, Smith ${MON}`, both(C3));

  // What a retry gives back: the days as stored, and the stored fields the farm still pays for.
  const retry = (J, key) => { const n = rowsOf(J.job); const raw = ask(J.job, key); const { recipients } = JSON.parse(raw.slice(3));
    return { text: `${askText(raw)}; ${fieldText(raw, J.fields)}; ${rowsOf(J.job) - n} logged`, rest: JSON.stringify(recipients.map(({ field_ids, ...rest }) => [rest, Array.isArray(field_ids)])) }; };
  const fromWed = [{ from: '2026-01-01', shares: { [SMITH]: 100 } }, { from: WED, shares: { [JONES]: 100 } }];
  const C5 = sprayed(tankJob({ fields: [{ acres: 20, split: fromWed }, { acres: 20, split: since({ [SMITH]: 100 }) }, { acres: 20, owner: JONES, split: since({ [JONES]: 100 }) }],
    shares: [{ field: 0, customer: SMITH, pct: 100 }] }), [[0, 20, TUE], [1, 20, WED], [2, 20, WED]]);
  const c5 = [lookText(C5.job)]; const c5First = retry(C5, 'nf-moved'); c5.push(c5First.text);
  fix = startFix(C5); call(ADMIN, saveExpr(C5, C5.fields[0], [[C5.load, 20]], { day: WED, record: C5.passes[0] }), 'day'); finishFix(C5, fix);
  const c5Again = retry(C5, 'nf-moved'); c5.push(lookText(C5.job), c5Again.text, c5Again.rest === c5First.rest ? 'rest as stored' : 'REST CHANGED');
  same('C5', 'A field moves from Smith to Jones between two tries, and no farm or day changes: the retry no longer gives it to Smith, and does not add it for Jones',
    `Jones ${WED}, Smith ${WED} | Jones ${WED}, Smith ${WED}; Jones[C] Smith[AB]; 2 logged | Jones ${WED}, Smith ${WED} | Jones ${WED}, Smith ${WED}; Jones[C] Smith[B]; 0 logged | rest as stored`, c5.join(' | '));
  const C6 = sprayed(tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }] }), [[0, 20, WED]]); const c6 = [retry(C6, 'nf-day').text];
  fix = startFix(C6); call(ADMIN, saveExpr(C6, C6.fields[0], [[C6.load, 20]], { day: MON, record: C6.passes[0] }), 'day'); finishFix(C6, fix); c6.push(lookText(C6.job), retry(C6, 'nf-day').text);
  same('C6', 'The day is corrected between two tries: the preview has the new day, the retry the day that was recorded', `Smith ${WED}; Smith[A]; 1 logged | Smith ${MON} | Smith ${WED}; Smith[A]; 0 logged`, c6.join(' | '));
  const C7 = sprayed(tankJob({ fields: [{ acres: 20, owner: EAST1, split: [{ from: '2026-01-01', shares: { [EAST1]: 100 } }, { from: WED, shares: { [EAST2]: 100 } }] }] }), [[0, 20, MON]]);
  const c7 = [lookText(C7.job), askText(ask(C7.job, 'nf-east'))]; fix = startFix(C7); call(ADMIN, saveExpr(C7, C7.fields[0], [[C7.load, 20]], { day: WED, record: C7.passes[0] }), 'day'); finishFix(C7, fix);
  c7.push(both(C7), quiet(C7, () => ask(C7.job, 'nf-east')));
  same('C7', 'One of two farms with one name takes the place of the other: the list names the new one, and the old try gives nobody', `East-1042 ${MON} | East-1042 ${MON} | East-2087 ${WED} | NO_RECIPIENTS: none of the growers (0 logged)`, c7.join(' | '));

  const THU = '2026-11-19';
  const C8 = sprayed(tankJob({ fields: [{ acres: 20, split: fromWed }, { acres: 20, split: since({ [SMITH]: 100 }) }, { acres: 20, owner: JONES, split: since({ [JONES]: 100 }) }] }), [[0, 20, TUE], [1, 20, WED], [2, 20, WED]]);
  const c8 = [retry(C8, 'nf-other-day').text]; fix = startFix(C8); call(ADMIN, saveExpr(C8, C8.fields[0], [[C8.load, 20]], { day: THU, record: C8.passes[0] }), 'day'); finishFix(C8, fix);
  c8.push(lookText(C8.job), retry(C8, 'nf-other-day').text, fieldText(ask(C8.job, 'nf-other-day-new'), C8.fields));
  same('C8', 'A field moves to Jones and was sprayed on another day than the one stored for Jones: the retry does not put it under that day; a new try gives it with the new day',
    `Jones ${WED}, Smith ${WED}; Jones[C] Smith[AB]; 2 logged | Jones ${THU}, Smith ${WED} | Jones ${WED}, Smith ${WED}; Jones[C] Smith[B]; 0 logged | Jones[AC] Smith[B]`, c8.join(' | '));
  const C9 = ordinary({ fields: [[field(SMITH, { [SMITH]: 100 }), 40]] }); const c9 = [retry(C9, 'nf-named').text];
  const filed = `application_record_id IN (SELECT id FROM public.application_records WHERE source_id='${C9.job}')`;
  asFixture(`CREATE TABLE public.nf_kept AS SELECT * FROM public.application_record_fields WHERE ${filed}; UPDATE public.application_records SET sprayed_revision=NULL WHERE source_id='${C9.job}'; DELETE FROM public.application_record_fields WHERE ${filed};`);
  c9.push(retry(C9, 'nf-named').text, retry(C9, 'nf-silent').text);
  asFixture('INSERT INTO public.application_record_fields SELECT * FROM public.nf_kept; DROP TABLE public.nf_kept;');
  c9.push(retry(C9, 'nf-silent').text, retry(C9, 'nf-named').text);
  same('C9', 'The record names its fields at one try and not at the other: the retry says the fields are unknown, whichever came first',
    ['Smith[A]; 1', 'Smith[?]; 0', 'Smith[?]; 1', 'Smith[?]; 0', 'Smith[A]; 0'].map((t) => `Smith ${TUE}; ${t} logged`).join(' | '), c9.join(' | '));

  // --- Bills never change the list ------------------------------------------------------------------------------------------------------
  // These cases make a tank job's invoices, which comes with its own migration. Without it they cannot run, and the last line says so.
  const BILLS = val("SELECT to_regprocedure('public.invoice_field_job(uuid,text,text,text)') IS NOT NULL;") === 't';
  if (!BILLS) notRun.push('B1', 'B2', 'C4', 'L1', 'L1b', 'L2b');
  const live = (J) => val(`SELECT COALESCE(string_agg(c.farm_name,', ' ORDER BY c.farm_name),'none') FROM public.invoices i JOIN public.customers c ON c.id=i.customer_id WHERE i.job_id='${J.job}' AND i.status NOT IN ('voided','cancelled') AND i.deleted_at IS NULL;`);
  const make = (J) => call(ADMIN, `public.invoice_field_job('${J.job}'::uuid,'${preview(J).state}',NULL,'make-${nid()}')`, 'bill');
  const look = (J) => call(ADMIN, `public.get_field_job_invoices('${J.job}'::uuid)`, 'look');
  const step = (J) => `${live(J)}: ${both(J)}`;
  const sendBack = (J) => { const s = look(J).set; call(ADMIN, `public.return_field_job_invoices('${J.job}'::uuid,'${s.invoice_group_id}'::uuid,${q(s.group_state)},'wrong price','back-${nid()}')`, 'send back'); };
  const versions = (J) => val(`SELECT jsonb_object_agg(id,public._invoice_post_version(id)) FROM public.invoices WHERE job_id='${J.job}' AND status NOT IN ('voided','cancelled') AND deleted_at IS NULL;`);
  const voidFor = (J, customer) => { const inv = val(`SELECT id FROM public.invoices WHERE job_id='${J.job}' AND customer_id='${customer}' AND status NOT IN ('voided','cancelled');`);
    const r = attempt(ADMIN, `SET LOCAL ROLE authenticated; PERFORM public.void_invoice('${inv}'::uuid,'proof void','void-${nid()}'); v:='voided';`, { commit: true }); assert.equal(r, 'ok|voided'); };
  if (BILLS) {
  const B1 = twoDays(); const LIST = `Jones ${WED}, Smith ${MON}`; const b1 = [step(B1)];
  make(B1); b1.push(step(B1)); sendBack(B1); b1.push(step(B1)); make(B1); b1.push(step(B1));
  call(ADMIN, `public.post_invoice_group('${look(B1).set.invoice_group_id}'::uuid,'${ADMIN}'::uuid,${q(versions(B1))}::jsonb,'post-${nid()}')`, 'post');
  voidFor(B1, JONES); b1.push(step(B1)); voidFor(B1, SMITH); b1.push(step(B1));
  same('B1', 'Not billed, billed, sent back, billed again, one invoice voided, all voided: the same farms and days', ['none', 'Jones, Smith', 'none', 'Jones, Smith', 'Smith', 'none'].map((who) => `${who}: ${LIST}`).join(' | '), b1.join(' | '));
  make(T1); make(T2); make(T9);
  same('B2', 'The farms on the list are the farms billed; one that owes $0 is on it and gets no invoice', `Jones: Jones ${TUE} | Jones, Smith: Jones ${TUE}, Smith ${TUE} | Smith: Smith ${TUE}, West ${TUE}`, [T1, T2, T9].map(step).join(' | '));
  // A corrected later pass goes to another farm; the first day stays.
  const C4 = sprayed(tankJob({ fields: [{ acres: 20, split: [{ from: '2026-01-01', shares: { [SMITH]: 100 } }, { from: WED, shares: { [JONES]: 100 } }] }] }), [[0, 5, MON], [0, 10, WED]]);
  make(C4); const c4 = [both(C4)]; fix = startFix(C4); call(ADMIN, saveExpr(C4, C4.fields[0], [[C4.load, 10]], { day: TUE, record: C4.passes[1] }), 'day'); finishFix(C4, fix); c4.push(both(C4));
  same('C4', 'Billed, then the later pass is corrected to a day before the new split: the notice follows the corrected day', `Jones ${WED}, Smith ${MON} | Smith ${TUE}`, c4.join(' | '));
  }

  // --- Owners and splits that change later ----------------------------------------------------------------------------------------------------
  const setSplit = (f, customer) => call(ADMIN, `public.set_field_billing_split('${f}'::uuid,'${TODAY}'::date,'[{"customer_id":"${customer}","product_share_micro_pct":100000000,"application_share_micro_pct":100000000}]'::jsonb,NULL,'proof','split-${nid()}')`, 'split');
  if (BILLS) {
  const L1 = sprayed(tankJob({ fields: [{ acres: 20, owner: JONES }] }), [[0, 20, TUE]]); make(L1); const l1 = [step(L1)];
  asFixture(`UPDATE public.fields SET customer_id='${WEST}' WHERE id='${L1.fields[0]}';`); l1.push(step(L1), val(`SELECT DISTINCT c.farm_name FROM public.field_job_billings b, jsonb_array_elements(b.basis->'passes') e JOIN public.customers c ON c.id=(e->>'customer_id')::uuid WHERE b.job_id='${L1.job}';`));
  same('L1', 'Accepted: a field with no split changes owner after billing, and the notice names the new owner; the bill keeps the old one', `Jones: Jones ${TUE} | Jones: West ${TUE} | Jones`, l1.join(' | '));
  const L1b = sprayed(tankJob({ fields: [{ acres: 20, owner: JONES }] }), [[0, 20, TUE]]); const l1b = [step(L1b)];
  asFixture(`UPDATE public.fields SET customer_id='${WEST}' WHERE id='${L1b.fields[0]}';`); l1b.push(step(L1b)); make(L1b); l1b.push(step(L1b));
  same('L1b', 'The same change before billing: the bill and the notice both name the new owner', `none: Jones ${TUE} | none: West ${TUE} | West: West ${TUE}`, l1b.join(' | '));
  }
  const L2 = sprayed(tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }, { acres: 20, owner: JONES }] }), [[0, 20, TUE], [1, 20, TUE]]); setSplit(L2.fields[0], WEST); setSplit(L2.fields[1], WEST);
  same('L2', 'Tank-stock: Field Setup changed after spraying, or first saved then, does not move the notice', `Jones ${TUE}, Smith ${TUE}`, both(L2));
  if (BILLS) {
  const L2b = sprayed(tankJob({ fields: [{ acres: 20, split: since({ [SMITH]: 100 }) }, { acres: 20, owner: JONES }] }), [[0, 20, TUE], [1, 20, TUE]]); make(L2b); const l2b = [step(L2b)];
  setSplit(L2b.fields[0], WEST); setSplit(L2b.fields[1], WEST); l2b.push(step(L2b));
  same('L2b', 'The same changes after billing: the bill and the notice stay as they were', `Jones, Smith: Jones ${TUE}, Smith ${TUE} | Jones, Smith: Jones ${TUE}, Smith ${TUE}`, l2b.join(' | '));
  }
  const L3 = ordinary({ fields: [[field(SMITH, { [SMITH]: 100 }), 40], [field(JONES), 40]] }); const l3 = [both(L3)]; setSplit(L3.fields[0], WEST); setSplit(L3.fields[1], WEST); l3.push(both(L3));
  same('L3', 'Ordinary: Field Setup changed after spraying, or first saved then, moves the notice as it moves the bill', `Jones ${TUE}, Smith ${TUE} | West ${TUE}`, l3.join(' | '));
  const L5 = ordinary({ fields: [[field(SMITH, { [SMITH]: 100 }), 40], [field(JONES, { [JONES]: 100 }), 40]], product: PRODUCT });
  call(ADMIN, `public.transfer_job_to_invoice('${L5.job}'::uuid,'${ADMIN}'::uuid,'bill-${nid()}')`, 'bill the ordinary job'); const l5 = [step(L5)]; setSplit(L5.fields[1], WEST); l5.push(step(L5));
  same('L5', 'Accepted: ordinary, Field Setup changed after billing, moves the notice, as today; the bill stays', `Jones, Smith: Jones ${TUE}, Smith ${TUE} | Jones, Smith: Smith ${TUE}, West ${TUE}`, l5.join(' | '));
  const splitBilling = (J, fields) => JSON.parse(rpc(ADMIN, `public.resolve_line_split_vector(ARRAY[${fields.map((f) => `'${f}'::uuid`).join(',')}],'${J.job}'::uuid,${q(JSON.stringify(Object.fromEntries(fields.map((f) => [f, 40]))))}::jsonb)`, { commit: false }).slice(3))
    .map((r) => NAMED[r.customer_id]).sort().join(', ');
  same('L4', 'Ordinary: Split Billing names the same payers for the sprayed fields', 'Jones, West | Jones, Smith | Jones, Smith | West | East-1042, East-2087, Jones | West',
    [[O1, O1.fields], [O2, O2.fields], [O3, O3.fields], [O4, [O4.fields[0]]], [O10, O10.fields], [L3, L3.fields]].map(([J, f]) => splitBilling(J, f)).join(' | '));

  // --- Smoke chains -----------------------------------------------------------------------------------------------------------------------------
  const smoke = (name, before = '') => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'], { input: `${before}${lf(smokeFile(name))}`, allowFailure: true }); return /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '(no error raised)'; };
  const beforeSmoke = rows();
  same('K1', 'The smoke chain passes and saves nothing; the chains of the two earlier notice migrations still pass', 'SMOKE_PASS_ROLLBACK SMOKE_PASS_ROLLBACK SMOKE_PASS_ROLLBACK same',
    `${smoke('smoke-notice-farms-and-days.sql')} ${smoke('smoke-post-notice-only-sprayed-growers.sql')} ${smoke('smoke-field-page-locks.sql')} ${rows() === beforeSmoke ? 'same' : 'ROWS CHANGED'}`);

  const KEYS = [...Object.keys(seen), ...Object.keys(seen.farms[0])].sort();
  const renamed = (key) => `BEGIN; DO $r$ BEGIN EXECUTE replace(pg_get_functiondef('public.preview_job_post_notice(uuid)'::regprocedure), '''${key}'',', '''gone'','); END $r$;\n`;
  same('K2', 'The smoke chain fails when any one item of the preview is missing', KEYS.map((k) => `${k} SMOKE_FAIL`).join(', '), KEYS.map((k) => `${k} ${smoke('smoke-notice-farms-and-days.sql', renamed(k)).split(':')[0]}`).join(', '));

  // --- The undo ------------------------------------------------------------------------------------------------------------------------------------
  const REVERSE_SQL = lf(smokeFile('notice-farms-and-days-reverse.sql'));
  const undo = () => errorOf(runSql(REVERSE_SQL));
  const ledger = 'supabase_migrations.schema_migrations';
  psql(`INSERT INTO ${ledger}(version,name) VALUES ('20990101000000','20990101000000_later');`); const later = undo(); psql(`DELETE FROM ${ledger} WHERE version='20990101000000';`);
  psql(`GRANT EXECUTE ON FUNCTION ${IMPL} TO authenticated;`); const changed = undo(); psql(`REVOKE EXECUTE ON FUNCTION ${IMPL} FROM authenticated;`);
  // The runner writes the stamp as the version; elsewhere the version can be the time it was applied, or the name can lack the stamp.
  const own = val(`SELECT version FROM ${ledger} WHERE name='${STEM}';`);
  const asRow = (version, name) => { psql(`UPDATE ${ledger} SET version='${version}', name='${name}' WHERE name='${STEM}';`); const r = errorOf(runSql(`${REVERSE_SQL.replace(/COMMIT;\s*$/, '')}DO $l$ BEGIN RAISE EXCEPTION 'NOTICE_FARMS_REVERSE: undone, % left', (SELECT count(*) FROM ${ledger} WHERE version='${version}' OR name='${name}'); END $l$;`));
    psql(`UPDATE ${ledger} SET version='${own}', name='${STEM}' WHERE version='${version}';`); return r; };
  same('U5', 'The undo finds its own ledger row by its version or by its name, and takes it out', 'undone, 0 left | undone, 0 left | same',
    `${asRow('20270506210000', 'notice_farms_and_days')} | ${asRow('20980101000000', STEM)} | ${state() === stateAfter ? 'same' : 'CHANGED'}`);
  const rowsUndo = rows(); const undone = undo();
  same('U0', 'The replaced body has its own comment, and the undo gives the earlier one back', 'other', stateAfter.includes(oldWords) ? 'SAME' : 'other');
  same('U1', 'The undo waits for a later migration, refuses a changed function, then puts everything back and changes no row; it does not run twice',
    `later migrations are applied: 20990101000000_later. Undo them first, newest first. | a function is not as 20270506210000 wrote it. Find out what changed it first. | applied | same same | 20270506210000 is not in the ledger, so what came later is unknown`,
    `${later} | ${changed} | ${undone} | ${state() === stateBefore ? 'same' : state()} ${rows() === rowsUndo ? 'same' : 'ROWS CHANGED'} | ${undo()}`);
  same('U2', 'After the undo the examples answer as before', examples.map((e) => `${e.number} ${e.before}`).join(' | '), examples.map((e) => `${e.number} ${askText(ask(e.J.job)).replace(/^JOB_NOT_FOUND.*/, 'JOB_NOT_FOUND')}`).join(' | '));
  same('U3', 'After the undo a try made meanwhile gets its own farms that still qualify, never a new one, and logs nothing', `Smith ${TUE} (0 logged) | NO_RECIPIENTS: none of the growers (0 logged) | West ${TUE} (0 logged) | Smith ${TUE} (0 logged)`,
    [added, replaced, swapped, kept].map((t) => quiet(t, () => ask(t.job, `${t.key}-new`))).join(' | '));
  same('U4', 'It applies again', `applied | same | Jones ${TUE}`, `${applyText(MINE_SQL)} | ${state() === stateAfter ? 'same' : 'CHANGED'} | ${both(T1)}`);
  assert.equal(val(`SELECT count(*) FROM ${ledger} WHERE name='${STEM}';`), '1');
  return 'stop';
}

try {
  prepareDatabase();
  await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, fixturesOnly: true, afterApply: () => replay({ stopBefore: MINE }), extra: cases });
  const failed = CASES.filter((c) => !c.pass);
  say(failed.length || CASES.length === 0 ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.number).join(', ')}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${MINE_HASH}`);
  if (notRun.length > 0) say(`NOT_RUN ${notRun.join(', ')}: this database has no invoice_field_job yet`);
  mkdirSync(PROOF_DIR, { recursive: true });
  writeFileSync(path.join(PROOF_DIR, 'cases.json'), `${JSON.stringify({ candidate: MINE, sha256: MINE_HASH, notRun, cases: CASES }, null, 2)}\n`);
  writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`);
  say(`PROOF_OUTPUT ${PROOF_DIR}`);
  process.exitCode = failed.length || CASES.length === 0 ? 1 : 0;
} finally {
  rmSync(MINE_DIR, { recursive: true, force: true });
  // Only this run's own container: removeContainer does nothing unless this process created it.
  if (process.env.KEEP_CONTAINER !== '1' && !process.env.NOTICE_FARMS_CONTAINER) removeContainer();
  else say(`CONTAINER_KEPT ${NAME}`);
}
