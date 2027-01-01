#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270507020000_before_spraying_notice_farms.sql.
 * Contract: docs/plans/2026-12-29-before-spraying-notice-farms-CONTRACT.md.
 *
 *   node scripts/smoke/prove-before-spraying-notice-farms-real-schema.mjs
 *
 * Builds the production baseline plus every migration before this one in a container with no network, makes the example jobs through
 * the real functions, asks who is told before the apply and after it, then undoes it and applies it again. Every expected farm, day
 * and warning is written out here from the fixture, never read from the function under test. Invented data only.
 *
 * Each run has its own container, crx-proof-before-notice-<process>-<time>, removed at the end; KEEP_CONTAINER=1 keeps it for a look.
 * BEFORE_NOTICE_CONTAINER=<name> keeps a container with a template, so a later run with that name starts from it instead of rebuilding.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

delete process.env.FIELDBILL_CONTAINER;
if (process.env.BEFORE_NOTICE_CONTAINER) process.env.FIELDBILL_CONTAINER = process.env.BEFORE_NOTICE_CONTAINER;
else process.env.UNDO_PATHS_CONTAINER = `crx-proof-before-notice-${process.pid}-${Date.now().toString(36)}`;
const { H, CASES, OUT, SQL, HASH, CANDIDATE, REVERSE, say, prepareDatabase } = await import('./prove-field-billing-preview-real-schema.mjs');
const { applyAsOneMessage, docker, NAME, psql, removeContainer, replay, ROOT } = H;
const { prove } = await import('./field-billing-preview-proof-cases.mjs');

const MINE = '20270507020000_before_spraying_notice_farms.sql';
const STEM = path.basename(MINE, '.sql');
const migration = (name) => path.join(ROOT, 'supabase', 'migrations', name);
const smokeFile = (name) => path.join(ROOT, 'scripts', 'smoke', name);
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
// Read once: what is hashed is what every apply runs, whatever happens to the file meanwhile.
const MINE_SQL = lf(migration(MINE));
const MINE_HASH = createHash('sha256').update(MINE_SQL, 'utf8').digest('hex');
const MINE_DIR = mkdtempSync(path.join(tmpdir(), 'bnotice-'));
const PROOF_DIR = process.env.FIELDBILL_PROOF_DIR || path.join(ROOT, '..', 'field-db-proof', 'before-notice', NAME);

const errorOf = (r) => (r.status === 0 ? 'applied' : (r.stderr.match(/BEFORE_NOTICE_\w+: [^\n]*/) ?? r.stderr.match(/ERROR[^\n]*/) ?? [r.stderr.slice(0, 300)])[0].trim().replace(/^BEFORE_NOTICE_(PREFLIGHT|POSTFLIGHT|REVERSE): /, ''));
function applyText(sql) {
  const copy = path.join(MINE_DIR, MINE);
  writeFileSync(copy, sql);
  return errorOf(applyAsOneMessage(copy, { allowFailure: true }));
}
const runSql = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql, allowFailure: true });

async function cases(x) {
  const { same, call, rpc, code, val, asFixture, nid, q, mkJob, mkProduct, tank, revision, attemptAnon, V,
    ADMIN, REP, APP, INACTIVE_ADMIN, P1: SMITH, P2: JONES, P3: WEST } = x;
  const { attempt, USERS } = H;
  const TODAY = val("SELECT (now() AT TIME ZONE 'America/Chicago')::date;");
  const dayFrom = (days) => val(`SELECT date '${TODAY}' + ${days};`);
  const [YESTERDAY, SOON, LATER] = [dayFrom(-1), dayFrom(10), dayFrom(40)];
  const TUE = '2026-11-17'; const WED = '2026-11-18';
  const EAST1 = nid(); const EAST2 = nid(); const OFFICE = nid();
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES ('${OFFICE}','bn-office@example.invalid','{"full_name":"[BN] Office","role":"office"}'::jsonb);`);
  asFixture(`UPDATE public.profiles SET role='office' WHERE id='${OFFICE}';
    UPDATE public.customers SET farm_name='Smith', email='smith@example.invalid', account_number='7001' WHERE id='${SMITH}';
    UPDATE public.customers SET farm_name='Jones', email=' jones@example.invalid ', account_number='7002' WHERE id='${JONES}';
    UPDATE public.customers SET farm_name='West', email='west@example.invalid', account_number='7003' WHERE id='${WEST}';
    INSERT INTO public.customers(id,farm_name,email,account_number,is_active,assigned_tier) VALUES
      ('${EAST1}','East Side','east-one@example.invalid','1042',true,1),('${EAST2}','EAST   side ',NULL,'2087',false,1);
    UPDATE public.app_settings SET setting_value='2026-01-01' WHERE setting_key='field_billing_start_date';`);
  const NAMED = { [SMITH]: 'Smith', [JONES]: 'Jones', [WEST]: 'West', [EAST1]: 'East-1042', [EAST2]: 'East-2087' };
  /** Every farm as often as it is listed, so a farm listed twice shows. */
  const listed = (ids) => ids.map((c) => NAMED[c] ?? 'UNKNOWN').sort().join(', ') || 'nobody';
  const names = (ids) => listed([...new Set(ids)]);

  // --- Asking who is told ---------------------------------------------------------------------------------------------
  const askExpr = (job, key = `bn-${nid()}`, text = 'Neutral text', actor = ADMIN) =>
    `public.record_job_pre_notifications('${job}'::uuid,'Spraying notice',${q(text)},'${actor}'::uuid,'${key}')`;
  const refusal = (raw) => raw.replace(/^[^|]*\|/, '').match(/^[A-Z_]+/)?.[0] ?? raw;
  const words = (raw) => raw.replace(/^[^|]*\|/, '');
  const ask = (job, key, text, actor) => rpc(actor ?? ADMIN, askExpr(job, key, text, actor));
  const answer = (raw) => JSON.parse(raw.slice(3));
  const askText = (raw) => (raw.startsWith('ok|') ? listed(answer(raw).recipients.map((r) => r.customer_id)) : refusal(raw));
  const lookRaw = (job, actor = ADMIN) => rpc(actor, `public.preview_job_pre_notice('${job}'::uuid)`, { commit: false });
  const listOf = (raw) => listed(answer(raw).farms.map((f) => f.customer_id));
  /** The list, then everything the window warns about: "Jones [split only West] [double B] [spot 25] [no fields] [done]". */
  function lookText(job) {
    const raw = lookRaw(job);
    if (!raw.startsWith('ok|')) return refusal(raw);
    const p = answer(raw);
    return [listOf(raw), ...(p.split_only_farms.length ? [`[split only ${listed(p.split_only_farms.map((f) => f.customer_id))}]`] : []),
      ...(p.double_entry_fields.length ? [`[double ${p.double_entry_fields.map((n) => n.split(' ')[2]).join('')}]`] : []),
      ...(p.unlinked_acres ? [`[spot ${p.unlinked_acres}]`] : []), ...(p.no_fields ? ['[no fields]'] : []), ...(p.marked_done ? ['[done]'] : [])].join(' ');
  }
  const rowsOf = (job) => Number(val(`SELECT count(*) FROM public.job_notifications WHERE job_id='${job}';`));

  // --- Tank-stock jobs, worked through the real functions ---------------------------------------------------------------
  const PRODUCT = mkProduct();
  const line = { product: PRODUCT, rate: 1, price: 1000 };
  const versions = (...list) => list.map(([from, shares]) => ({ from, shares: typeof shares === 'string' ? { [shares]: 100 } : shares }));
  const own = (customer, acres = 20) => ({ acres, owner: customer, split: versions(['2026-01-01', customer]) });
  const refresh = (fields) => fields.forEach((f) => psql(`SELECT public._refresh_field_billing_defaults_copy_20270303('${f}');`));
  const tankJob = (opts) => { const J = mkJob({ recipe: [line], ...opts }); refresh(J.fields); return J; };
  const setDate = (J, day) => { asFixture(`UPDATE public.jobs SET job_date='${day}' WHERE id='${J.job}';`); return J; };
  function field(owner, list = null, acres = 40) {
    const f = nid();
    asFixture(`INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${f}','${owner}','[BN] Extra X ${f.slice(-4)}',${acres},true,'IA');
      ${(list ?? []).map((v, i) => { const id = nid(); return `INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${id}','${f}',${i + 1},'${v.from}');
        INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES
        ${Object.entries(v.shares).map(([c, s]) => `('${id}','${c}',${[s].flat()[0] * 1e6},${[s].flat().at(-1) * 1e6})`).join(',')};`; }).join('\n')}`);
    refresh([f]);
    return f;
  }
  const version = (record) => `(SELECT entry_version FROM public.job_applied_records WHERE id='${record}')`;
  /** One pass, saved by the office for the crew. f: the field's place on the job, a field id, or null for a spot with only a note. */
  function entry(J, f, acres, { left = null, day = TUE, hour = '09', record = null, start = `${day}T${hour}:00:00-06:00` } = {}) {
    if (acres > 0) J.load ??= tank(J, [{ product: PRODUCT, amount: 400, line: J.lines[0] }], { acres: 400 });
    const r = acres > 0 ? revision(J.load) : null;
    const body = { applicator_id: APP, vehicle_id: V, start_at: start, end_at: start, field_id: f === null ? null : (J.fields[f] ?? f), extra_field_note: f === null ? 'the corner by the creek' : null,
      applied_acres: acres, notes: null, crew_member_ids: [], acres_left: left, resume_note: null, rup_values: [], start_weather: null, end_weather: null,
      segments: acres > 0 ? [{ load_id: J.load, sprayed_revision_id: r, observed_revision_id: r, applied_acres: acres }] : [] };
    return call(ADMIN, `public.save_field_work_pass('${J.job}'::uuid,${q(JSON.stringify(body))}::jsonb,${record ? `'${record}'::uuid` : 'NULL'},${record ? version(record) : 'NULL'},NULL,'entry-${nid()}')`, 'entry').record_id;
  }
  const leave = (J, f, acres) => call(ADMIN, `public.close_field_remaining_acres('${J.job}'::uuid,'${J.fields[f] ?? f}'::uuid,${acres},'too wet','rest-${nid()}')`, 'close the rest');
  const review = (record, decision) => call(ADMIN, `public.review_field_work_pass('${record}'::uuid,'${decision}','checked',${version(record)},'review-${nid()}')`, 'review');
  const link = (record, f) => call(ADMIN, `public.link_field_work_pass_field('${record}'::uuid,'${f}'::uuid,${version(record)},'link-${nid()}')`, 'link');
  const plan = (J, f, acres) => asFixture(`INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${J.job}','${f}',${acres},9);`);
  const unplan = (J, f) => asFixture(`DELETE FROM public.job_fields WHERE job_id='${J.job}' AND field_id='${f}';`);
  /** Smith's field A is not started, so Smith is always told; Jones's field B is the one in question. */
  const pair = (acres = 100, work = () => {}) => { const J = tankJob({ fields: [own(SMITH), own(JONES, acres)] }); work(J); return J; };

  // --- Ordinary jobs ------------------------------------------------------------------------------------------------------
  let no = 0;
  function ordinary({ customer = SMITH, fields, shares = [], status = 'scheduled' }) {
    const job = nid(); no += 1;
    asFixture(`INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,created_by,total_acres,stock_path)
        VALUES ('${job}','BN-${no}','${customer}','${TUE}','${status}','${ADMIN}',${fields.length * 40},'at_completion');
      ${fields.map((f, i) => `INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${job}','${f}',40,${i});`).join('')}
      ${shares.map(([f, c, pct]) => `INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct) VALUES ('${job}','${f}','${c}',${pct});`).join('')}`);
    return { job, fields };
  }

  // --- The examples: who was told before, and who must be told after, with the warnings the window must show ---------------
  const examples = [];
  const example = (number, name, J, before, after, warns = '') => { examples.push({ number, name, J, before, after, warns }); return J; };

  const T1 = example('T1', 'Tank-stock: the job was saved under Smith, Field Setup now says Jones',
    tankJob({ fields: [own(JONES)], shares: [{ field: 0, customer: SMITH, pct: 100 }] }), 'Smith', 'Jones', ' [split only Smith]');
  example('T2', 'Tank-stock: Smith\'s job made from a quote, on a field of Jones with no split', tankJob({ fields: [{ acres: 20, owner: JONES }] }), 'Smith', 'Jones');
  const T3 = example('T3', 'Tank-stock: Smith\'s field is finished, Jones\'s is not', tankJob({ fields: [own(SMITH), own(JONES)] }), 'Jones, Smith', 'Jones');
  entry(T3, 0, 20);
  const T4 = example('T4', 'Tank-stock: the crew added West\'s field and reported 25 acres left', tankJob({ fields: [own(SMITH)] }), 'Smith', 'Smith, West');
  const west4 = field(WEST, versions(['2026-01-01', WEST])); entry(T4, west4, 10, { left: 25 });
  const T5 = example('T5', '100 planned, 100 sprayed, 5 reported left: still expected', pair(100, (J) => entry(J, 1, 100, { left: 5 })), 'Jones, Smith', 'Jones, Smith');
  example('T6', '80 sprayed and 20 closed: finished', pair(100, (J) => { entry(J, 1, 80); leave(J, 1, 20); }), 'Jones, Smith', 'Smith');
  example('T7', '80 sprayed and 20 closed, then the pass is saved again with 20 acres left: expected again',
    pair(100, (J) => { const p = entry(J, 1, 80); leave(J, 1, 20); entry(J, 1, 80, { left: 20, record: p }); }), 'Jones, Smith', 'Jones, Smith');
  example('T8', '100 sprayed, 5 reported left, then those 5 closed: finished', pair(100, (J) => { entry(J, 1, 100, { left: 5 }); leave(J, 1, 5); }), 'Jones, Smith', 'Smith');
  example('T9', 'The same, then a later pass reports 3 acres left: expected again',
    pair(100, (J) => { entry(J, 1, 100, { left: 5 }); leave(J, 1, 5); entry(J, 1, 0, { left: 3, day: WED }); }), 'Jones, Smith', 'Jones, Smith');
  const T10 = example('T10', 'A field of West the crew added and finished', tankJob({ fields: [own(SMITH)] }), 'Smith', 'Smith');
  entry(T10, field(WEST, versions(['2026-01-01', WEST])), 10);
  const T11 = example('T11', 'The same, then planned at 40 acres: 30 left', tankJob({ fields: [own(SMITH)] }), 'Smith, West', 'Smith, West');
  const west11 = field(WEST, versions(['2026-01-01', WEST])); entry(T11, west11, 10); plan(T11, west11, 40);
  const T12 = example('T12', 'Sprayed, but planned at 0 acres (Jones) or with no acres anywhere (West): unknown, so expected; East has the field\'s 40 acres, all sprayed',
    tankJob({ fields: [own(JONES), own(WEST), own(EAST1, 40)] }), 'East-1042, Jones, West', 'Jones, West');
  [10, 10, 40].forEach((acres, i) => entry(T12, i, acres));
  asFixture(`UPDATE public.job_fields SET acres_to_treat=0 WHERE job_id='${T12.job}' AND field_id='${T12.fields[0]}'; UPDATE public.job_fields SET acres_to_treat=NULL WHERE job_id='${T12.job}' AND field_id<>'${T12.fields[0]}';
    UPDATE public.fields SET total_acres=NULL WHERE id='${T12.fields[1]}';`);
  example('T13', 'Jones\'s field, 20 of 100 sprayed, taken off the job', pair(100, (J) => { entry(J, 1, 20); unplan(J, J.fields[1]); }), 'Smith', 'Smith');
  example('T14', 'The same, put back on the job', pair(100, (J) => { entry(J, 1, 20); unplan(J, J.fields[1]); plan(J, J.fields[1], 100); }), 'Jones, Smith', 'Jones, Smith');
  const twice = (days, settle = () => {}) => pair(100, (J) => { J.passes = days.map((day, i) => entry(J, 1, 50, { day, hour: `0${8 + i}` })); settle(J); });
  example('T15', 'Two entries of 50 on 100 planned on one day may be the same pass: still expected, with a warning', twice([TUE, TUE]), 'Jones, Smith', 'Jones, Smith', ' [double B]');
  example('T16', 'One of them removed: 50 acres left', twice([TUE, TUE], (J) => review(J.passes[1], 'removed')), 'Jones, Smith', 'Jones, Smith');
  example('T17', 'Both kept: finished', twice([TUE, TUE], (J) => J.passes.forEach((p) => review(p, 'kept'))), 'Jones, Smith', 'Smith');
  example('T18', 'Two entries of 50 on different days: finished', twice([TUE, WED]), 'Jones, Smith', 'Smith');
  const spotJob = (work) => { const J = tankJob({ fields: [own(SMITH)] }); entry(J, 0, 20); work(J); return J; };
  const T19 = example('T19', 'Every field finished; 25 acres left on a spot with no field linked', spotJob((J) => { J.spot = entry(J, null, 0, { left: 25 }); }), 'Smith', 'NO_RECIPIENTS', ' [spot 25]');
  const T20 = tankJob({ fields: [own(SMITH), own(JONES)] }); entry(T20, 0, 20); entry(T20, null, 0, { left: 25 });
  example('T20', 'The same spot, while Jones\'s field is not finished', T20, 'Jones, Smith', 'Jones', ' [spot 25]');
  example('T21', 'The spot linked to a field of Jones', spotJob((J) => link(entry(J, null, 0, { left: 25 }), field(JONES, versions(['2026-01-01', JONES])))), 'Smith', 'Jones');
  const T22 = example('T22', 'Tank-stock: every field finished', spotJob(() => {}), 'Smith', 'NO_RECIPIENTS');
  const bare = () => { const J = tankJob({ fields: [own(SMITH)] }); unplan(J, J.fields[0]); return J; };
  example('T23', 'Tank-stock: no fields at all', bare(), 'Smith', 'Smith', ' [no fields]');
  const T24 = example('T24', 'Tank-stock: no fields, and a spot with 25 acres left', bare(), 'Smith', 'Smith', ' [spot 25] [no fields]'); entry(T24, null, 0, { left: 25 });
  example('T25', 'West pays only for the spraying', tankJob({ fields: [{ acres: 20, split: versions(['2026-01-01', { [SMITH]: [100, 0], [WEST]: [0, 100] }]) }] }), 'Smith', 'Smith, West');
  example('T26', 'A row with no share at all does not count', tankJob({ fields: [{ acres: 20, split: versions(['2026-01-01', { [JONES]: 100, [EAST1]: [0, 0] }]) }] }), 'Jones', 'Jones');
  example('T27', 'Planned 30 days ahead: the split in force that day', setDate(tankJob({ fields: [{ acres: 20, split: versions(['2026-01-01', SMITH], [SOON, JONES], [LATER, WEST]) }] }), dayFrom(30)), 'Smith', 'Jones');
  example('T28', 'The job\'s date has passed: today\'s split, not that day\'s, yesterday\'s or tomorrow\'s',
    tankJob({ fields: [{ acres: 20, split: versions(['2026-01-01', SMITH], [YESTERDAY, JONES], [TODAY, WEST], [dayFrom(1), EAST1]) }] }), 'West', 'West');
  example('T29', 'A farm that is inactive and has no email is told', tankJob({ fields: [own(EAST2)] }), 'East-2087', 'East-2087');
  example('T30', 'The crew marked the job done', (() => { const J = tankJob({ fields: [own(SMITH), own(JONES)] }); entry(J, 0, 20); call(ADMIN, `public.set_field_job_done('${J.job}'::uuid,true,'done-${J.job}')`, 'done'); return J; })(), 'Jones, Smith', 'Jones', ' [done]');
  const T31 = example('T31', 'West is only on the job\'s own split of Jones\'s open field; East only on that of a finished field',
    tankJob({ fields: [own(JONES), own(SMITH)], shares: [{ field: 0, customer: JONES, pct: 50 }, { field: 0, customer: WEST, pct: 50 }, { field: 1, customer: EAST1, pct: 100 }] }), 'East-1042, Jones, West', 'Jones', ' [split only West]');
  entry(T31, 1, 20);
  const T32 = example('T32', 'Two farms with one name, one of them only on the job\'s own split',
    tankJob({ fields: [own(EAST1)], shares: [{ field: 0, customer: EAST2, pct: 100 }] }), 'East-2087', 'East-1042', ' [split only East-2087]');
  const GONE = 'JOB_NOT_PRE_NOTIFIABLE';
  const closed = tankJob({ fields: [own(SMITH)] }); closed.load = tank(closed, [{ product: PRODUCT, amount: 20, line: closed.lines[0] }], { acres: 20 }); entry(closed, 0, 20);
  call(ADMIN, `public.close_field_job('${closed.job}'::uuid,'close-${closed.job}')`, 'close');
  example('T33', 'Closed', closed, GONE, GONE);
  const fixing = tankJob({ fields: [own(SMITH)] }); fixing.load = tank(fixing, [{ product: PRODUCT, amount: 20, line: fixing.lines[0] }], { acres: 20 }); entry(fixing, 0, 20);
  call(ADMIN, `public.close_field_job('${fixing.job}'::uuid,'close-${fixing.job}')`, 'close');
  call(ADMIN, `public.start_field_job_correction('${fixing.job}'::uuid,'proof','start-${fixing.job}')`, 'start');
  example('T34', 'Being corrected', fixing, GONE, GONE);
  const ended = tankJob({ fields: [own(SMITH)] }); tank(ended, [{ product: PRODUCT, amount: 20, line: ended.lines[0] }], { acres: 20 }); call(ADMIN, `public.end_field_job_unsprayed('${ended.job}'::uuid,'rain','rain-${ended.job}')`, 'end unsprayed');
  example('T35', 'Ended unsprayed', ended, GONE, GONE);
  const cancelled = tankJob({ fields: [own(SMITH)] }); asFixture(`UPDATE public.jobs SET status='cancelled' WHERE id='${cancelled.job}';`);
  example('T36', 'Cancelled', cancelled, GONE, GONE);
  const deleted = tankJob({ fields: [own(SMITH)] }); asFixture(`UPDATE public.jobs SET deleted_at=now() WHERE id='${deleted.job}';`);
  example('T37', 'Deleted', deleted, 'JOB_NOT_FOUND', 'JOB_NOT_FOUND');
  example('T38', 'A job that does not exist', { job: nid(), fields: [] }, 'JOB_NOT_FOUND', 'JOB_NOT_FOUND');

  const T39 = example('T39', 'A finished field of West the crew added, with two entries on one day: they may be the same pass, so it stays, with a warning', tankJob({ fields: [own(SMITH)] }), 'Smith', 'Smith, West', ' [double X]');
  const west39 = field(WEST, versions(['2026-01-01', WEST])); ['08', '09'].forEach((hour) => entry(T39, west39, 10, { hour }));

  const O1 = example('O1', 'Ordinary job of Smith on a field of Jones with no split anywhere', ordinary({ fields: [field(JONES)] }), 'Smith', 'Jones');
  const o2 = field(SMITH, versions(['2026-01-01', SMITH]));
  const O2 = example('O2', 'Ordinary: the split saved on the job wins over Field Setup', ordinary({ fields: [o2], shares: [[o2, WEST, 100]] }), 'West', 'West');
  const O3 = example('O3', 'Ordinary: Field Setup\'s split, two farms on one field', ordinary({ fields: [field(SMITH, versions(['2026-01-01', { [SMITH]: 50, [JONES]: 50 }]))] }), 'Jones, Smith', 'Jones, Smith');
  const O4 = example('O4', 'Ordinary: every acre is typed in before completion, which never says a field is finished', ordinary({ fields: [field(JONES, versions(['2026-01-01', JONES]))], status: 'in_progress' }), 'Jones', 'Jones');
  const typed = nid(); asFixture(`INSERT INTO public.job_applied_records(id,job_id,applied_acres,application_date,spray_date) VALUES ('${typed}','${O4.job}',40,'${TUE}','${TUE}');
    INSERT INTO public.job_applied_record_fields(application_record_id,field_id,applied_acres) VALUES ('${typed}','${O4.fields[0]}',40);`);
  example('O5', 'Ordinary: no fields', ordinary({ fields: [] }), 'Smith', 'Smith', ' [no fields]');
  const O6 = example('O6', 'Ordinary: two farms with one name, one of them without an email',
    ordinary({ fields: [EAST1, EAST2, JONES].map((c) => field(c, versions(['2026-01-01', c]))) }), 'East-1042, East-2087, Jones', 'East-1042, East-2087, Jones');
  const O7 = example('O7', 'Ordinary: a field of Jones with no split beside a field West pays for', ordinary({ fields: [field(JONES), field(WEST, versions(['2026-01-01', WEST]))] }), 'Smith, West', 'Jones, West');

  // --- Before ------------------------------------------------------------------------------------------------------------
  for (const e of examples) same(`${e.number}a`, `Before: ${e.name}`, e.before, askText(ask(e.J.job)));
  // Tries made before the apply, as an old tab would keep them: a farm is added, replaced or removed by the new rule.
  const added = { job: T4.job, key: 'bn-old-added' }; const replaced = { job: T1.job, key: 'bn-old-replaced' };
  const removed = { job: T3.job, key: 'bn-old-removed' }; const kept = { job: T5.job, key: 'bn-old-kept' };
  same('R1a', 'Before: four tries an old tab keeps', 'Smith | Smith | Jones, Smith | Jones, Smith', [added, replaced, removed, kept].map((t) => { t.first = ask(t.job, t.key); return askText(t.first); }).join(' | '));
  const afterNotice = () => rpc(ADMIN, `public.preview_job_post_notice('${closed.job}'::uuid)`, { commit: false });
  const afterNoticeFirst = afterNotice(); assert.ok(afterNoticeFirst.startsWith('ok|'), afterNoticeFirst);

  // --- The apply -----------------------------------------------------------------------------------------------------------
  const IMPL = 'public._record_job_pre_notifications_replay_impl_20261015(uuid,text,text,uuid,text)';
  const BESIDE = ['record_job_pre_notifications', 'record_job_post_notifications', '_record_job_post_notifications_replay_impl_20261015', '_job_post_notice_farms', 'preview_job_post_notice', 'confirm_job_notification_sent'];
  const state = (list = [...BESIDE, '_record_job_pre_notifications_replay_impl_20261015', '_job_pre_notice_fields', '_job_pre_notice_farms', 'preview_job_pre_notice']) =>
    val(`SELECT string_agg(proname||' '||md5(replace(prosrc,chr(13),''))||' '||coalesce(proacl::text,'-')||' '||provolatile::text||prosecdef||proconfig::text||pg_get_function_arguments(oid)||' '||md5(coalesce(obj_description(oid,'pg_proc'),'-')),' | ' ORDER BY proname)
    FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (${list.map((f) => `'${f}'`).join(',')});`);
  const TABLES = ['jobs', 'job_fields', 'job_field_shares', 'job_applied_records', 'job_applied_record_fields', 'field_job_acre_closures', 'application_records', 'application_record_fields', 'field_billing_defaults',
    'field_billing_split_versions', 'field_billing_split_payers', 'field_job_billings', 'invoices', 'invoice_items', 'commissions', 'inventory', 'inventory_transactions', 'job_notifications', 'idempotency_keys', 'activity_feed', 'customers', 'profiles']
    // field_job_billings comes with the migration that makes a tank job's invoices.
    .filter((t) => t !== 'field_job_billings' || val("SELECT to_regclass('public.field_job_billings') IS NOT NULL;") === 't');
  const rows = () => val(`SELECT md5(concat_ws('|',${TABLES.map((t) => `(SELECT md5(coalesce(string_agg(md5(t::text),'' ORDER BY md5(t::text)),'')) FROM public.${t} t)`).join(',')}));`);
  const oldWords = val(`SELECT md5(obj_description('${IMPL}'::regprocedure,'pg_proc'));`); assert.match(oldWords, /^[0-9a-f]{32}$/);
  const stateBefore = state(); const besideBefore = state(BESIDE); const rowsBefore = rows();
  const pins = [...MINE_SQL.slice(0, MINE_SQL.indexOf('$preflight$;')).matchAll(/\('(\w+)', '(public\.[^']+)', '([0-9a-f]{32})'/g)];
  assert.equal(pins.length, 7);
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
  same('A3', 'The public function behind the button, and the notice after spraying, are untouched', 'same same', `${state(BESIDE) === besideBefore ? 'same' : 'CHANGED'} ${afterNotice() === afterNoticeFirst ? 'same' : 'CHANGED'}`);

  // --- After ---------------------------------------------------------------------------------------------------------------
  for (const e of examples) {
    const nobody = e.after === 'NO_RECIPIENTS'; const refused = /^[A-Z_]+$/.test(e.after);
    const saved = refused && !nobody ? 'none' : val(`SELECT job_date FROM public.jobs WHERE id='${e.J.job}';`); const seenRaw = lookRaw(e.J.job);
    same(`${e.number}b`, `After, before sending, with the job's date: ${e.name}`, `${nobody ? 'nobody' : e.after}${e.warns} | ${saved}`, `${lookText(e.J.job)} | ${seenRaw.startsWith('ok|') ? answer(seenRaw).job_date : 'none'}`);
    const n = rowsOf(e.J.job); const raw = ask(e.J.job); const day = refused ? 'none' : saved;
    same(`${e.number}c`, 'After, sent: the same farms, one log row each, and the job\'s date', `${e.after} | ${refused ? 0 : e.after.split(', ').length} logged | ${day}`,
      `${askText(raw)} | ${rowsOf(e.J.job) - n} logged | ${raw.startsWith('ok|') ? answer(raw).job_date : 'none'}`);
  }
  const spots = spotJob((J) => { entry(J, null, 0, { left: 10 }); entry(J, null, 0, { left: 25, hour: '10' }); });
  const unlinked = (acres) => `NO_RECIPIENTS: The crew reported ${acres} acres left, added over all entries on spots with no field linked. Link the fields in Field work review to tell their farms. Nothing was sent.`;
  same('A4', 'With nobody to tell, the reason is given, and unlinked spots instead, their acres added over all entries',
    `NO_RECIPIENTS: No field on this job has acres left to spray. Nothing was sent. | ${unlinked(25)} | ${unlinked(35)} | nobody [spot 35]`,
    `${words(ask(T22.job))} | ${words(ask(T19.job))} | ${words(ask(spots.job))} | ${lookText(spots.job)}`);
  const lines = val(`SELECT string_agg(COALESCE(c.farm_name,'none'),', ' ORDER BY a.created_at) FROM public.activity_feed a LEFT JOIN public.customers c ON c.id=a.customer_id
    WHERE a.event_type='job_pre_notification_sent' AND a.related_entity_id='${T1.job}';`);
  same('A5', 'The history line names the job\'s customer only when that farm was told (twice before, once after)', 'Smith, Smith, none', lines);

  // --- What the preview and the saved answer give ----------------------------------------------------------------------------
  const seen = answer(lookRaw(O6.job)); const mixed = answer(lookRaw(T32.job)); const plain = answer(lookRaw(T31.job));
  same('P1', 'The preview gives the farms, the job\'s date and the warnings, and nothing else',
    'double_entry_fields,farms,job_date,job_id,marked_done,no_fields,split_only_farms,unlinked_acres | account_number,customer_id,farm_name,has_email | account_number,customer_id,farm_name | no address',
    `${Object.keys(seen).sort()} | ${[...new Set(seen.farms.map((f) => Object.keys(f).sort().join()))]} | ${[...new Set(plain.split_only_farms.map((f) => Object.keys(f).sort().join()))]} | ${/@|invalid|cents|pct|share|invoice/i.test(JSON.stringify([seen, mixed, plain])) ? 'LEAKS' : 'no address'}`);
  const farms = (list) => list.map((f) => `${f.farm_name.trim()} ${f.account_number}${'has_email' in f ? ` ${f.has_email}` : ''}`).join(', ');
  same('P2', 'Same names are told apart by account number (capitals and extra spaces aside), on either list; other farms show none; no email is said', 'EAST   side 2087 false, East Side 1042 true, Jones null true | East Side 1042 true + EAST   side 2087 | Jones null true + West null',
    `${farms(seen.farms)} | ${farms(mixed.farms)} + ${farms(mixed.split_only_farms)} | ${farms(plain.farms)} + ${farms(plain.split_only_farms)}`);
  same('P3', 'It works in a read-only transaction', 'ok', code(attempt(ADMIN, `SET LOCAL transaction_read_only=on; SET LOCAL ROLE authenticated; SELECT public.preview_job_pre_notice('${T3.job}'::uuid) INTO r; v:='read';`)));
  const shape = answer(ask(O6.job, 'bn-shape')); const byFarm = (c) => shape.recipients.find((r) => r.customer_id === c);
  same('P4', 'The saved answer keeps every item the old screens read, and gains the job\'s date',
    'job_date,recipients,recipients_with_email,recipients_without_email,success | 2 1 | customer_id,email,email_idempotency_key,farm_name,has_email,is_primary,notification_id | jones@example.invalid bn-shape | null null',
    `${Object.keys(shape).sort()} | ${shape.recipients_with_email} ${shape.recipients_without_email} | ${Object.keys(shape.recipients[0]).sort()} | ${byFarm(JONES).email} ${byFarm(JONES).email_idempotency_key.split(':')[0]} | ${byFarm(EAST2).email} ${byFarm(EAST2).email_idempotency_key}`);

  const N = tankJob({ fields: [own(SMITH, 100), own(JONES, 100)] }); const doubles = () => answer(lookRaw(N.job)).double_entry_fields.join(', ') || 'none';
  const nameFields = (...list) => asFixture(list.map((name, i) => `UPDATE public.fields SET field_name='${name}' WHERE id='${N.fields[i]}';`).join(' '));
  nameFields('North', 'NORTH  '); const p5 = [doubles()]; ['08', '09'].forEach((hour) => entry(N, 1, 10, { hour })); p5.push(doubles());
  ['08', '09'].forEach((hour) => entry(N, 0, 10, { hour, day: WED })); nameFields('North', 'North'); p5.push(doubles()); nameFields('North', 'South'); p5.push(doubles());
  same('P5', 'A possible double entry names its field, and the farm too where two fields on the job share the name', 'none | NORTH   (Jones) | North (Jones), North (Smith) | North, South', p5.join(' | '));

  // --- The day -----------------------------------------------------------------------------------------------------------------
  // The real "today" function, with only its clock replaced, inside a transaction that is rolled back.
  const DAYS = setDate(tankJob({ fields: [{ acres: 20, split: versions(['2026-10-01', SMITH], ['2026-10-31', JONES], ['2026-11-01', WEST], ['2026-11-02', JONES], ['2027-01-01', EAST1], ['2027-03-14', SMITH], ['2027-03-15', JONES]) }] }), '2026-10-01');
  const atInstant = (instant) => { const raw = attempt(ADMIN, `EXECUTE replace(pg_get_functiondef('public._field_split_today_20270303()'::regprocedure),'now()','timestamptz ''${instant}''');
    SET LOCAL ROLE authenticated; SELECT public.preview_job_pre_notice('${DAYS.job}'::uuid) INTO r; RESET ROLE; v:=r::text;`); return listOf(raw); };
  const clock = [['2026-10-31T04:59:59Z', 'Smith'], ['2026-10-31T05:00:00Z', 'Jones'], ['2026-11-01T04:59:59Z', 'Jones'], ['2026-11-01T05:00:00Z', 'West'], ['2026-11-02T05:59:59Z', 'West'], ['2026-11-02T06:00:00Z', 'Jones'],
    ['2027-01-01T05:59:59Z', 'Jones'], ['2027-01-01T06:00:00Z', 'East-1042'], ['2027-03-14T05:59:59Z', 'East-1042'], ['2027-03-14T06:00:00Z', 'Smith'], ['2027-03-15T04:59:59Z', 'Smith'], ['2027-03-15T05:00:00Z', 'Jones']];
  same('D1', 'The split changes at Central midnight: in October, over both clock changes and on January 1', clock.map(([, who]) => who).join(' '), clock.map(([at]) => atInstant(at)).join(' '));
  setDate(DAYS, '2027-01-05');
  same('D2', 'A job date still ahead decides, whatever today is', 'East-1042 East-1042', [atInstant('2026-11-01T05:00:00Z'), atInstant('2027-01-05T05:59:59Z')].join(' '));

  // --- The farms told are the farms billing holds responsible once the expected work is sprayed ---------------------------------
  const DAY_AGO = val("SELECT to_char((now() - interval '1 day') AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"');"); const NOWISH = val("SELECT to_char((now() - interval '1 minute') AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"');");
  const M1 = setDate(tankJob({ fields: [{ acres: 50, split: versions(['2026-01-01', EAST1], [YESTERDAY, { [SMITH]: [100, 0], [WEST]: [0, 100] }]) }, { acres: 20, owner: JONES }, own(EAST2)],
    shares: [{ field: 0, customer: EAST1, pct: 100 }] }), TODAY);
  const extra = field(EAST1, versions(['2026-01-01', EAST1])); entry(M1, 0, 10); entry(M1, 2, 20); entry(M1, extra, 10, { left: 5, start: DAY_AGO });
  const expectedList = lookText(M1.job); const next = [entry(M1, 0, 40, { start: NOWISH }), entry(M1, 1, 20, { start: NOWISH }), entry(M1, extra, 5, { left: 0, start: NOWISH })];
  const responsible = val(`SELECT string_agg(DISTINCT p.customer_id::text,',') FROM public._field_job_pass_payers('${M1.job}'::uuid) p JOIN public.job_applied_record_fields f ON f.id=p.record_field_id
    WHERE f.application_record_id IN (${next.map((r) => `'${r}'`).join(',')});`).split(',');
  same('M1', 'Tank-stock: the expected passes are then sprayed, and billing names the same farms for them, also one that owes $0; afterwards nobody is left to tell',
    'East-1042, Jones, Smith, West | East-1042, Jones, Smith, West | nobody', `${expectedList.replace(/ \[split only.*/, '')} | ${names(responsible)} | ${lookText(M1.job)}`);
  const splitBilling = (J) => JSON.parse(rpc(ADMIN, `public.resolve_line_split_vector(ARRAY[${J.fields.map((f) => `'${f}'::uuid`).join(',')}],'${J.job}'::uuid,${q(JSON.stringify(Object.fromEntries(J.fields.map((f) => [f, 40]))))}::jsonb)`, { commit: false }).slice(3));
  same('M2', 'Ordinary: Split Billing names the same payers', 'Jones | West | Jones, Smith | East-1042, East-2087, Jones | Jones, West', [O1, O2, O3, O6, O7].map((J) => names(splitBilling(J).map((r) => r.customer_id))).join(' | '));
  const done = ordinary({ fields: [field(JONES)], status: 'in_progress' });
  call(ADMIN, `public.complete_job('${done.job}'::uuid,${q(JSON.stringify({ sprayed_on: TUE, field_acres: [{ field_id: done.fields[0], acres_applied: 40 }] }))}::jsonb,'${ADMIN}'::uuid,'done-${done.job}')`, 'complete');
  same('M3', 'Ordinary with no split anywhere: Create Invoice bills nobody until somebody sets who pays', 'JOB_FIELD_NO_BILLING_SPLIT', refusal(rpc(ADMIN, `public.transfer_job_to_invoice('${done.job}'::uuid,'${ADMIN}'::uuid,'bill-${done.job}')`, { commit: false })));

  // --- Who may ask -------------------------------------------------------------------------------------------------------------
  const asPages = (who, pages, expression) => { const raw = attempt(who, `SET LOCAL session_replication_role=replica; UPDATE public.profiles SET denied_pages=ARRAY[${pages.map((p) => `'${p}'`).join(',')}]::text[] WHERE id='${who}';
    SET LOCAL session_replication_role=origin; SET LOCAL ROLE authenticated; SELECT ${expression} INTO r; v:=r::text;`); return raw.startsWith('ok|') ? 'yes' : refusal(raw); };
  const PEOPLE = [['admin', ADMIN, []], ['rep', REP, []], ['rep, only Job Schedule', REP, ['fields', 'field-invoices']], ['rep, Fields & Maps off', REP, ['fields']], ['rep, only Field Invoices', REP, ['jobs', 'fields']],
    ['office', OFFICE, []], ['applicator', APP, []], ['driver', USERS.driver, []], ['inactive admin', INACTIVE_ADMIN, []]];
  const may = (expression) => PEOPLE.map(([who, uid, pages]) => `${who}: ${asPages(uid, pages, expression(uid))}`).join('; ');
  const WANT = 'admin: yes; rep: yes; rep, only Job Schedule: yes; rep, Fields & Maps off: yes; rep, only Field Invoices: PAGE_ACCESS_DENIED; office: INSUFFICIENT_ROLE; applicator: INSUFFICIENT_ROLE; driver: INSUFFICIENT_ROLE; inactive admin: INSUFFICIENT_ROLE';
  same('W1', 'Who may see the list', WANT, may(() => `public.preview_job_pre_notice('${T3.job}'::uuid)`));
  same('W2', 'Who may send: the same people', WANT, may((uid) => askExpr(T3.job, `bn-${nid()}`, 'Neutral text', uid)));
  const direct = [`to_jsonb((SELECT count(*) FROM public._job_pre_notice_fields('${T3.job}'::uuid)))`, `to_jsonb((SELECT count(*) FROM public._job_pre_notice_farms('${T3.job}'::uuid)))`,
    `public._record_job_pre_notifications_replay_impl_20261015('${T3.job}'::uuid,'s','m',NULL,'bn-direct')`];
  const forged = rowsOf(T3.job);
  same('W4', 'A rep who names the admin as the sender is refused, and nothing is recorded', 'ACTOR_MISMATCH 0', `${refusal(rpc(REP, askExpr(T3.job, 'bn-forged', 'Neutral text', ADMIN)))} ${rowsOf(T3.job) - forged}`);
  same('W3', 'Nobody signed in, and nobody at all for the private functions', 'denied '.repeat(8).trim(), [attemptAnon(`SELECT public.preview_job_pre_notice('${T3.job}'::uuid)`).stderr, attemptAnon(`SELECT ${askExpr(T3.job)}`).stderr,
    ...[ADMIN, REP].flatMap((who) => direct.map((d) => rpc(who, d, { commit: false })))].map((r) => (/permission denied for function/.test(r) ? 'denied' : r)).join(' '));

  // --- Retries --------------------------------------------------------------------------------------------------------------------
  const quiet = (t, run) => { const n = rowsOf(t.job); const r = run(); return `${askText(r)} (${rowsOf(t.job) - n} logged)`; };
  same('R1b', 'After: an old tab finishing its old try gets the farms of that try that still qualify, never a new one, and logs nothing; a new try tells the right farms',
    'Smith (0 logged) then Smith, West | NO_RECIPIENTS_LEFT (0 logged) then Jones | Jones (0 logged) then Jones | Jones, Smith (0 logged) then Jones, Smith',
    [added, replaced, removed, kept].map((t) => `${quiet(t, () => ask(t.job, t.key))} then ${askText(t.next = ask(t.job, `${t.key}-new`))}`).join(' | '));
  same('R1c', 'An old try whose farms did not change comes back exactly as it was stored, without a date', 'same none', `${JSON.stringify(answer(ask(kept.job, kept.key))) === JSON.stringify(answer(kept.first)) ? 'same' : 'CHANGED'} ${answer(ask(kept.job, kept.key)).job_date ?? 'none'}`);
  const R = tankJob({ fields: [own(SMITH), own(JONES)] }); const firstTry = ask(R.job, 'bn-retry', 'Ref aaaa1111'); const n = rowsOf(R.job);
  same('R2', 'The same request again gives the same answer; other words, or another person, on that key are refused; nothing is logged', 'same IDEMPOTENCY_INTENT_MISMATCH IDEMPOTENCY_ACTOR_MISMATCH 0',
    `${ask(R.job, 'bn-retry', 'Ref aaaa1111') === firstTry ? 'same' : 'CHANGED'} ${refusal(ask(R.job, 'bn-retry', 'Ref bbbb2222'))} ${refusal(ask(R.job, 'bn-retry', 'Ref aaaa1111', REP))} ${rowsOf(R.job) - n}`);
  const steps = []; const step = () => { const raw = ask(R.job, 'bn-retry', 'Ref aaaa1111'); steps.push(raw.startsWith('ok|') ? `${askText(raw)} ${answer(raw).job_date} ${answer(raw).recipients_with_email}` : refusal(raw)); };
  setDate(R, SOON); step(); entry(R, 0, 20); step();
  const west = field(WEST, versions(['2026-01-01', WEST])); entry(R, west, 10, { left: 5 }); step(); leave(R, 1, 20); step();
  same('R3', 'That try after the date moved, Smith\'s field was finished, West\'s was added and Jones\'s was closed: the first day, only its own farms, then refused; a fresh try tells West the new day',
    `Jones, Smith ${TUE} 2 | Jones ${TUE} 1 | Jones ${TUE} 1 | NO_RECIPIENTS_LEFT | 0 | West ${SOON}`, `${steps.join(' | ')} | ${rowsOf(R.job) - n} | ${(() => { const raw = ask(R.job); return `${askText(raw)} ${answer(raw).job_date}`; })()}`);
  asFixture(`UPDATE public.jobs SET status='completed' WHERE id='${R.job}';`);
  same('R4', 'A try finished after the job is closed is refused', GONE, refusal(ask(R.job, 'bn-retry', 'Ref aaaa1111')));

  // --- Smoke chains -----------------------------------------------------------------------------------------------------------------------------
  const smoke = (name, before = '') => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'], { input: `${before}${lf(smokeFile(name))}`, allowFailure: true }); return /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '(no error raised)'; };
  const beforeSmoke = rows();
  same('K1', 'The smoke chain passes and saves nothing; the chains of the page rule and of the notice after spraying still pass', 'SMOKE_PASS_ROLLBACK SMOKE_PASS_ROLLBACK SMOKE_PASS_ROLLBACK same',
    `${smoke('smoke-before-spraying-notice-farms.sql')} ${smoke('smoke-field-page-locks.sql')} ${smoke('smoke-notice-farms-and-days.sql')} ${rows() === beforeSmoke ? 'same' : 'ROWS CHANGED'}`);

  const KEYS = Object.keys(seen).sort();
  const renamed = (key) => `BEGIN; DO $r$ BEGIN EXECUTE replace(pg_get_functiondef('public.preview_job_pre_notice(uuid)'::regprocedure), '''${key}'',', '''gone'','); END $r$;\n`;
  same('K2', 'The smoke chain fails when any one item of the preview is missing', KEYS.map((k) => `${k} SMOKE_FAIL`).join(', '), KEYS.map((k) => `${k} ${smoke('smoke-before-spraying-notice-farms.sql', renamed(k)).split(':')[0]}`).join(', '));

  // --- The undo ------------------------------------------------------------------------------------------------------------------------------------
  const REVERSE_SQL = lf(smokeFile('before-spraying-notice-farms-reverse.sql'));
  const undo = () => errorOf(runSql(REVERSE_SQL));
  const ledger = 'supabase_migrations.schema_migrations';
  psql(`INSERT INTO ${ledger}(version,name) VALUES ('20990101000000','20990101000000_later');`); const later = undo(); psql(`DELETE FROM ${ledger} WHERE version='20990101000000';`);
  psql(`GRANT EXECUTE ON FUNCTION ${IMPL} TO authenticated;`); const changed = undo(); psql(`REVOKE EXECUTE ON FUNCTION ${IMPL} FROM authenticated;`);
  same('U0', 'The replaced body has its own comment', 'other', stateAfter.includes(oldWords) ? 'SAME' : 'other');
  // The runner writes the stamp as the version; elsewhere the version can be the time it was applied, or the name can lack the stamp.
  const row = val(`SELECT version FROM ${ledger} WHERE name='${STEM}';`);
  const asRow = (version, name) => { psql(`UPDATE ${ledger} SET version='${version}', name='${name}' WHERE name='${STEM}';`); const r = errorOf(runSql(`${REVERSE_SQL.replace(/COMMIT;\s*$/, '')}DO $l$ BEGIN RAISE EXCEPTION 'BEFORE_NOTICE_REVERSE: undone, % left', (SELECT count(*) FROM ${ledger} WHERE version='${version}' OR name='${name}'); END $l$;`));
    psql(`UPDATE ${ledger} SET version='${row}', name='${STEM}' WHERE version='${version}';`); return r; };
  same('U5', 'The undo finds its own ledger row by its version or by its name, and takes it out', 'undone, 0 left | undone, 0 left | same',
    `${asRow('20270507020000', 'before_spraying_notice_farms')} | ${asRow('20980101000000', STEM)} | ${state() === stateAfter ? 'same' : 'CHANGED'}`);
  const rowsUndo = rows(); const undone = undo();
  same('U1', 'The undo waits for a later migration, refuses a changed function, then puts everything back and changes no row; it does not run twice',
    `later migrations are applied: 20990101000000_later. Undo them first, newest first. | a function is not as 20270507020000 wrote it. Find out what changed it first. | applied | same same same | 20270507020000 is not in the ledger, so what came later is unknown`,
    `${later} | ${changed} | ${undone} | ${state() === stateBefore ? 'same' : state()} ${rows() === rowsUndo ? 'same' : 'ROWS CHANGED'} ${afterNotice() === afterNoticeFirst ? 'same' : 'CHANGED'} | ${undo()}`);
  same('U2', 'After the undo the examples answer as before', examples.map((e) => `${e.number} ${e.before}`).join(' | '), examples.map((e) => `${e.number} ${askText(ask(e.J.job))}`).join(' | '));
  same('U3', 'After the undo a try made meanwhile comes back as it was stored, and logs nothing', 'Smith, West (0 logged) same | Jones (0 logged) same | Jones (0 logged) same | Jones, Smith (0 logged) same',
    [added, replaced, removed, kept].map((t) => `${quiet(t, () => ask(t.job, `${t.key}-new`))} ${ask(t.job, `${t.key}-new`) === t.next ? 'same' : 'CHANGED'}`).join(' | '));
  same('U4', 'It applies again', 'applied | same | Jones [split only Smith]', `${applyText(MINE_SQL)} | ${state() === stateAfter ? 'same' : 'CHANGED'} | ${lookText(T1.job)}`);
  assert.equal(val(`SELECT count(*) FROM ${ledger} WHERE name='${STEM}';`), '1');
  return 'stop';
}

try {
  prepareDatabase();
  await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, fixturesOnly: true, afterApply: () => replay({ stopBefore: MINE }), extra: cases });
  const failed = CASES.filter((c) => !c.pass);
  say(failed.length || CASES.length === 0 ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.number).join(', ')}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${MINE_HASH}`);
  mkdirSync(PROOF_DIR, { recursive: true });
  writeFileSync(path.join(PROOF_DIR, 'cases.json'), `${JSON.stringify({ candidate: MINE, sha256: MINE_HASH, cases: CASES }, null, 2)}\n`);
  writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`);
  say(`PROOF_OUTPUT ${PROOF_DIR}`);
  process.exitCode = failed.length || CASES.length === 0 ? 1 : 0;
} finally {
  rmSync(MINE_DIR, { recursive: true, force: true });
  // Only this run's own container: removeContainer does nothing unless this process created it.
  if (process.env.KEEP_CONTAINER !== '1' && !process.env.BEFORE_NOTICE_CONTAINER) removeContainer();
  else say(`CONTAINER_KEPT ${NAME}`);
}
