#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270508180000_field_owner_locks_at_start.sql.
 * Contract: docs/plans/2026-12-29-field-owner-locks-at-start-CONTRACT.md.
 *
 *   node scripts/smoke/prove-field-owner-lock-real-schema.mjs
 *
 * Builds the production baseline plus every migration before this one in a container with no network, then works whole jobs through the
 * real functions: saved, sold (the field changes owner), started, sprayed, closed, billed. Each is asked who is billed, who is told
 * before and after spraying, and whose proof shows the field: once before the apply and once after it. Every expected farm is written
 * out here, never read from the function under test. Then the undo, and the apply again. Invented data only.
 *
 * Each run has its own container, crx-proof-owner-lock-<process>-<time>, removed at the end; KEEP_CONTAINER=1 keeps it for a look.
 * OWNER_LOCK_CONTAINER=<name> keeps a container with a template, so a later run with that name starts from it instead of rebuilding.
 * OWNER_LOCK_BREAK=<file.sql> runs that file after the apply: with a protection taken out, a case must fail.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

delete process.env.FIELDBILL_CONTAINER;
if (process.env.OWNER_LOCK_CONTAINER) process.env.FIELDBILL_CONTAINER = process.env.OWNER_LOCK_CONTAINER;
else process.env.UNDO_PATHS_CONTAINER = `crx-proof-owner-lock-${process.pid}-${Date.now().toString(36)}`;
const { H, CASES, OUT, SQL, HASH, CANDIDATE, REVERSE, say, prepareDatabase } = await import('./prove-field-billing-preview-real-schema.mjs');
const { applyAsOneMessage, docker, NAME, psql, removeContainer, replay, ROOT } = H;
const { prove } = await import('./field-billing-preview-proof-cases.mjs');

const MINE = '20270508180000_field_owner_locks_at_start.sql';
const STEM = path.basename(MINE, '.sql');
const BREAK = process.env.OWNER_LOCK_BREAK;
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const smokeFile = (name) => path.join(ROOT, 'scripts', 'smoke', name);
// Read once: what is hashed is what every apply runs, whatever happens to the file meanwhile.
const MINE_SQL = lf(path.join(ROOT, 'supabase', 'migrations', MINE));
const MINE_HASH = createHash('sha256').update(MINE_SQL, 'utf8').digest('hex');
const MINE_DIR = mkdtempSync(path.join(tmpdir(), 'ownerlock-'));
const PROOF_DIR = process.env.FIELDBILL_PROOF_DIR || path.join(ROOT, '..', 'field-db-proof', 'owner-lock', NAME);

const errorOf = (r) => (r.status === 0 ? 'applied' : (r.stderr.match(/OWNER_LOCK_\w+: [^\n]*/) ?? r.stderr.match(/ERROR[^\n]*/) ?? [r.stderr.slice(0, 300)])[0].trim().replace(/^OWNER_LOCK_(PREFLIGHT|POSTFLIGHT|REVERSE): /, ''));
function applyText(sql) {
  const copy = path.join(MINE_DIR, MINE);
  writeFileSync(copy, sql);
  return errorOf(applyAsOneMessage(copy, { allowFailure: true }));
}
const runSql = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql, allowFailure: true });

async function cases(x) {
  const { same, call, rpc, val, asFixture, nid, q, mkProduct, tank, revision, preview, codes, choose, attemptAnon, raceInOrder, V, ADMIN, REP, APP, P1: SMITH, P2: JONES, P3: WEST } = x;
  const EAST = nid(); const DAY = '2026-11-17';
  asFixture(`UPDATE public.customers SET farm_name='Smith', email='smith@example.invalid' WHERE id='${SMITH}';
    UPDATE public.customers SET farm_name='Jones', email='jones@example.invalid' WHERE id='${JONES}';
    UPDATE public.customers SET farm_name='West', email='west@example.invalid' WHERE id='${WEST}';
    INSERT INTO public.customers(id,farm_name,email,is_active,assigned_tier) VALUES ('${EAST}','East','east@example.invalid',true,1);
    UPDATE public.app_settings SET setting_value='2026-01-01' WHERE setting_key='field_billing_start_date';`);
  const FARMS = { [SMITH]: 'Smith', [JONES]: 'Jones', [WEST]: 'West', [EAST]: 'East' };
  const names = (ids) => [...new Set(ids)].map((c) => FARMS[c] ?? 'UNKNOWN').sort().join('+') || 'nobody';
  const refusal = (raw) => raw.replace(/^[^|]*\|/, '').match(/^[A-Z_]+/)?.[0] ?? raw;

  // --- Making and working jobs, through the real functions ------------------------------------------------------------------
  // At every level what the jobs themselves say, $10: these cases are about who pays. Each farm's own price has cases of its own (M1 to M7).
  const PRODUCT = mkProduct({ price: 10 });
  const batchSwitch = (on) => psql(`UPDATE public.app_settings SET setting_value='${on}' WHERE setting_key='field_batch_stock_enabled';`);
  let no = 0;
  function field(owner, split = null, acres = 20) {
    const f = nid(); const v = nid();
    asFixture(`INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${f}','${owner}','[OL] Field ${f.slice(-4)}',${acres},true,'IA');
      ${split ? `INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v}','${f}',1,'2026-01-01');
        INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES
        ${Object.entries(split).map(([c, pct]) => `('${v}','${c}',${pct * 1e6},${pct * 1e6})`).join(',')};` : ''}`);
    if (split) psql(`SELECT public._refresh_field_billing_defaults_copy_20270303('${f}');`);
    return f;
  }
  /** A split added in Field Setup to a field that has none, from a day on. */
  function addSplit(f, split, from) {
    const v = nid();
    asFixture(`INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v}','${f}',1,${from}); INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES
      ${Object.entries(split).map(([c, pct]) => `('${v}','${c}',${pct * 1e6},${pct * 1e6})`).join(',')};`);
    psql(`SELECT public._refresh_field_billing_defaults_copy_20270303('${f}');`);
  }
  /** Smith's scheduled job with nothing saved about who pays, as a job made from a quote has it. Written directly: no quote is made here. */
  function quoted(kind, fields, product = PRODUCT) {
    const job = nid(); const line = nid(); no += 1;
    batchSwitch(kind === 'tank');
    psql(`INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,created_by,total_acres,carrier_rate_gpa,season) VALUES ('${job}','OL-${no}','${SMITH}','${DAY}','scheduled','${APP}','${V}','${ADMIN}',${fields.length * 20},10,public.compute_season('${DAY}'));
      ${fields.map((f, i) => `INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${job}','${f}',20,${i});`).join('')}
      INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse,customer_supplied) VALUES ('${line}','${job}','${product}',${fields.length * 20},'gal',1,'gal',500,1000,0,'Main Warehouse',false);`);
    batchSwitch(true);
    assert.equal(val(`SELECT stock_path FROM public.jobs WHERE id='${job}';`), kind === 'tank' ? 'batch' : 'at_completion');
    return { job, kind, fields, lines: [line], product };
  }
  const rows = (job, table, cols) => JSON.parse(val(`SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT ${cols} FROM public.${table} WHERE job_id='${job}' ORDER BY id) x;`));
  /** What the page's own read says the job takes for each field, as "field farm"; or why it does not say. */
  const askPage = (J, uid = ADMIN) => { const raw = rpc(uid, `public.get_job_page_payers('${J.job}'::uuid)`, { commit: false }); return raw.startsWith('ok|') ? JSON.parse(raw.slice(3).replace('<null>', 'null')) : refusal(raw); };
  /**
   * The rows the page has when it opens the job with these fields on it (fetchJobDetailShares and readFieldPayers): the saved splits, but
   * on a planned job not one farm for a whole field; for the rest Field Setup's split, else the owner, on a started job the locked one.
   */
  function pageShows(J, fields = J.fields) {
    const kept = rows(J.job, 'job_field_shares', 'field_id,customer_id,split_pct,is_primary'); const now = status(J); const answer = askPage(J);
    assert.equal(answer.started, now !== 'scheduled'); const farm = Object.fromEntries(answer.fields.map((x2) => [x2.field_id, x2.customer_id]));
    return fields.flatMap((f) => {
      const own = kept.filter((s) => s.field_id === f);
      const oneFarm = now === 'scheduled' && own.length === 1 && Math.round(Number(own[0].split_pct) * 100) === 10000;
      if ((own.length && !oneFarm) || !['scheduled', 'in_progress'].includes(now)) return own;
      const setup = JSON.parse(val(`SELECT COALESCE(jsonb_agg(jsonb_build_object('field_id',field_id,'customer_id',customer_id,'split_pct',split_pct,'is_primary',is_primary)),'[]') FROM public.field_billing_defaults WHERE field_id='${f}';`));
      return setup.length ? setup : [{ field_id: f, customer_id: (now === 'in_progress' && farm[f]) || val(`SELECT customer_id FROM public.fields WHERE id='${f}';`), split_pct: 100, is_primary: true }];
    });
  }
  /** The job page's save: the job as it is stored, with the splits the page shows, or those given, and, when asked, other fields. */
  function pageSave(J, shares = null, fields = J.fields, loaded = null) {
    const j = JSON.parse(val(`SELECT to_jsonb(j) FROM public.jobs j WHERE id='${J.job}';`)); const batch = J.kind === 'tank';
    const payload = { customer_id: j.customer_id, job_date: j.job_date, applicator_id: j.applicator_id, vehicle_id: j.vehicle_id, total_acres: fields.length * 20,
      total_cost_cents: j.total_cost_cents, total_price_cents: j.total_price_cents, field_shares: shares ?? pageShows(J, fields), ...(batch ? { chemicals_source_aware: true } : {}) };
    const lines = rows(J.job, 'job_chemicals', `id,product_id,quantity,unit,rate_per_acre,rate_unit,cost_per_unit_cents,price_per_unit_cents,warehouse,customer_supplied,sort_order${batch ? ',source_vendor_id' : ''}`).map((l) => ({ ...l, quantity: fields.length * 20 }));
    call(ADMIN, `public.save_job('${J.job}'::uuid,${q(JSON.stringify(payload))}::jsonb||jsonb_build_object('expected_version',${loaded ? `${q(loaded)}::jsonb` : `public.job_edit_version('${J.job}'::uuid)`}),
      ${q(JSON.stringify(fields.map((f, i) => ({ field_id: f, acres_to_treat: 20, sort_order: i }))))}::jsonb,${q(JSON.stringify(lines))}::jsonb,'${ADMIN}'::uuid,'save-${nid()}')`, 'save');
    J.fields = fields;
    return J;
  }
  const whole = (J, customer, i = 0) => ({ field_id: J.fields[i], customer_id: customer, split_pct: 100, is_primary: true });
  /** Saved from the page, which fills in the owner at 100% where nothing is set. */
  const saved = (kind, fields) => { const J = quoted(kind, fields); return pageSave(J, J.fields.map((f, i) => whole(J, val(`SELECT customer_id FROM public.fields WHERE id='${f}';`), i))); };
  const sell = (f, to, actor = ADMIN) => { const r = rpc(actor, `to_jsonb(public._ol_sell('${f}','${to}'))`); assert.ok(r.startsWith('ok|'), r); };
  // An owner change as the signed-in office person makes it, under their own rights and every rule on the table.
  psql(`CREATE FUNCTION public._ol_sell(f uuid, c uuid, acres numeric DEFAULT NULL) RETURNS text LANGUAGE sql AS $$ UPDATE public.fields SET customer_id=c, total_acres=COALESCE(acres,total_acres) WHERE id=f RETURNING 'sold' $$; GRANT EXECUTE ON FUNCTION public._ol_sell(uuid,uuid,numeric) TO authenticated;`);
  const version = (record) => `(SELECT entry_version FROM public.job_applied_records WHERE id='${record}')`;
  /** A tank with just what these acres take, so the bill has nothing left over to ask about. */
  const mix = (J, acres) => { J.load = tank(J, [{ product: J.product, amount: acres, line: J.lines[0] }], { acres }); J.unsprayed = acres; };
  let minute = 360;
  function entry(J, f, acres, { left = null, by = ADMIN, edit = null } = {}) {
    if (acres > 0) { if (!(J.unsprayed >= acres)) mix(J, acres); J.unsprayed -= acres; }
    const r = acres > 0 ? revision(J.load) : null; minute += 1;
    const start = `${DAY}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00-06:00`;
    const body = { applicator_id: APP, vehicle_id: V, start_at: start, end_at: start, field_id: f, extra_field_note: f === null ? 'the corner by the creek' : null, applied_acres: acres, notes: null, crew_member_ids: [], acres_left: left,
      resume_note: null, rup_values: [], start_weather: null, end_weather: null, segments: acres > 0 ? [{ load_id: J.load, sprayed_revision_id: r, observed_revision_id: r, applied_acres: acres }] : [] };
    return call(by, `public.save_field_work_pass('${J.job}'::uuid,${q(JSON.stringify(body))}::jsonb,${edit ? `'${edit}'::uuid,${version(edit)},NULL` : 'NULL,NULL,NULL'},'entry-${nid()}')`, 'entry').record_id;
  }
  const done = (J, on) => call(ADMIN, `public.set_field_job_done('${J.job}'::uuid,${on},'done-${nid()}')`, 'done');
  const startExpr = (J, actor = ADMIN) => `public.start_job('${J.job}'::uuid,'${actor}'::uuid,'start-${nid()}')`;
  const START = {
    'Start button': (J) => call(ADMIN, startExpr(J), 'start'),
    load: (J) => mix(J, J.fields.length * 20),
    pass: (J) => entry(J, J.fields[0], 0, { left: 20 }),
    'Job done': (J) => { done(J, true); done(J, false); },
  };
  const status = (J) => val(`SELECT status FROM public.jobs WHERE id='${J.job}';`);

  // --- Who is billed and told -----------------------------------------------------------------------------------------------
  const farmsOf = (raw) => (raw.startsWith('ok|') ? names(JSON.parse(raw.slice(3)).farms.map((f) => f.customer_id)) : refusal(raw));
  const before = (J) => farmsOf(rpc(ADMIN, `public.preview_job_pre_notice('${J.job}'::uuid)`, { commit: false }));
  const after = (J) => farmsOf(rpc(ADMIN, `public.preview_job_post_notice('${J.job}'::uuid)`, { commit: false }));
  const proof = (J, f = J.fields[0]) => names(Object.keys(FARMS).filter((c) => call(ADMIN, `public.get_job_proof_data('${J.job}'::uuid,'${c}'::uuid)`, 'proof').fields.some((x2) => x2.field_id === f && Number(x2.acres) > 0)));
  const invoices = (J) => val(`SELECT COALESCE(string_agg(c.farm_name||' '||i.total_amount_cents,'+' ORDER BY c.farm_name),'nobody') FROM public.invoices i JOIN public.customers c ON c.id=i.customer_id WHERE i.job_id='${J.job}' AND i.deleted_at IS NULL AND i.status<>'cancelled';`);
  /** Sprays what is planned and closes the job. */
  function finish(J, acres = J.fields.map((f) => [f, 20])) {
    if (J.kind === 'tank') {
      acres.forEach(([f, a]) => entry(J, f, a));
      J.fields.filter((f) => !acres.some(([g]) => g === f)).forEach((f) => call(ADMIN, `public.close_field_remaining_acres('${J.job}'::uuid,'${f}'::uuid,20,'too wet','rest-${nid()}')`, 'rest'));
      call(ADMIN, `public.close_field_job('${J.job}'::uuid,'close-${nid()}')`, 'close');
    } else {
      call(ADMIN, `public.complete_job('${J.job}'::uuid,${q(JSON.stringify({ sprayed_on: DAY, field_acres: J.fields.map((f) => ({ field_id: f, acres_applied: 20 })) }))}::jsonb,'${ADMIN}'::uuid,'done-${nid()}')`, 'complete');
    }
    return J;
  }
  // A tank job's invoices come with their own migration. Until then its bill is read from the billing preview, which has the same farms and cents.
  const BILLS = val("SELECT to_regprocedure('public.invoice_field_job(uuid,text,text,text)') IS NOT NULL;") === 't';
  if (!BILLS) say('NOTE tank bills are read from the billing preview, and a tank job billed before the apply is not run: this database has no invoice_field_job yet');
  /** The bill itself, through the button of that kind of job: farm and cents. */
  function bill(J) {
    if (J.kind === 'tank' && !BILLS) {
      const p = preview(J);
      return p.ready ? p.payers.filter((y) => y.total_cents > 0).map((y) => `${names([y.customer_id])} ${y.total_cents}`).sort().join('+') || 'nobody' : codes(p);
    }
    const raw = rpc(ADMIN, J.kind === 'tank' ? `public.invoice_field_job('${J.job}'::uuid,'${preview(J).state}',NULL,'bill-${nid()}')` : `public.transfer_job_to_invoice('${J.job}'::uuid,'${ADMIN}'::uuid,'bill-${nid()}')`);
    return raw.startsWith('ok|') ? invoices(J) : J.kind === 'tank' ? codes(preview(J)) : refusal(raw);
  }
  /** The office's answer when the amount used is not the amount planned: bill what was used, or what was planned. */
  const amount = (J, choice) => { const line = call(ADMIN, `public.get_field_job_usage('${J.job}'::uuid)`, 'usage').products.find((p) => p.product_id === PRODUCT);
    call(ADMIN, `public.decide_field_job_product('${J.job}'::uuid,'${PRODUCT}'::uuid,'${choice}',${q(line.state)},NULL,NULL,'amount-${nid()}')`, 'amount'); };
  const shares = (J, i = 0) => val(`SELECT COALESCE(string_agg(c.farm_name||' '||trim_scale(s.split_pct),'+' ORDER BY c.farm_name),'none') FROM public.job_field_shares s JOIN public.customers c ON c.id=s.customer_id WHERE s.job_id='${J.job}' AND s.field_id='${J.fields[i]}';`);
  const lock = (J, f = J.fields[0]) => val(`SELECT COALESCE((SELECT c.farm_name FROM public.job_field_owners o JOIN public.customers c ON c.id=o.owner_id WHERE o.job_id='${J.job}' AND o.field_id='${f}'),'none');`);

  // --- The grid: five ways to make and start a job, the field of Jones sold to West before or after the start ------------------
  // `day0`: what the same work gives before the apply, [sold before the start, sold after it].
  const WAYS = [
    ['an ordinary job saved on the page', 'ordinary', saved, 'Start button', ['Jones/Jones | Jones | Jones 20000 | Jones', 'Jones/Jones | Jones | Jones 20000 | Jones']],
    ['an ordinary job made from a quote', 'ordinary', quoted, 'Start button', ['West/West | West | JOB_FIELD_NO_BILLING_SPLIT | Smith', 'Jones/West | West | JOB_FIELD_NO_BILLING_SPLIT | Smith']],
    ['a tank job saved on the page, started by a load', 'tank', saved, 'load', ['West/West | West | West 20000 | Jones', 'Jones/West | West | West 20000 | Jones']],
    ['a tank job made from a quote, started by a pass', 'tank', quoted, 'pass', ['West/West | West | West 20000 | Smith', 'Jones/West | West | West 20000 | Smith']],
    ['a tank job made from a quote, started by Job done', 'tank', quoted, 'Job done', ['West/West | West | West 20000 | Smith', 'Jones/West | West | West 20000 | Smith']],
  ];
  const dayZero = []; // the grid's own jobs from before the apply that nobody could bill
  const dayZeroTank = []; // its tank jobs made from a quote: billed there, where the database can make a tank job's invoices
  /** told before (scheduled/started) | told after | billed | whose proof shows it */
  function season(kind, make, how, soldFirst) {
    const J = make(kind, [field(JONES)]);
    if (soldFirst) sell(J.fields[0], WEST);
    const scheduled = before(J);
    assert.equal(status(J), 'scheduled'); START[how](J); assert.equal(status(J), 'in_progress');
    if (!soldFirst) sell(J.fields[0], WEST);
    const started = before(J);
    finish(J); if (kind === 'ordinary' && make === quoted) dayZero.push(J.job); else if (make === quoted) dayZeroTank.push(J.job);
    return `${scheduled}/${started} | ${after(J)} | ${bill(J)} | ${proof(J)}`;
  }
  const grid = (letter, expected) => WAYS.forEach(([name, kind, make, how, day0], i) => [true, false].forEach((soldFirst, k) =>
    same(`G${i + 1}${soldFirst ? 'x' : 'y'}${letter}`, `${letter === 'a' ? 'Before' : 'After'} the apply: ${name}; the field is sold ${soldFirst ? 'before' : 'after'} the start`, expected(day0, k), season(kind, make, how, soldFirst))));
  const NOW = ['West/West | West | West 20000 | West', 'Jones/Jones | Jones | Jones 20000 | Jones'];
  if (!BREAK) grid('a', (day0, k) => day0[k]);

  /** A quote-made tank job of Jones's field with a split dated tomorrow, or added after the start: told before and after, billed, proof, season report. */
  const HALF = { [JONES]: 50, [SMITH]: 50 }; const TOMORROW = 'public._field_split_today_20270303()+1';
  const seasonOf = (J) => { const report = call(ADMIN, `public.get_field_season_acres_report((SELECT season FROM public.jobs WHERE id='${J.job}'))`, 'season report');
    return report.rows.filter((x2) => JSON.stringify(x2).includes(J.job)).map((x2) => `${x2.grower_name} ${Number(x2.acres)}`).sort().join('+') || 'none'; };
  const lateSplit = (from) => { const J = quoted('tank', [field(JONES)]); if (from === TOMORROW) addSplit(J.fields[0], HALF, from); START.load(J); if (from !== TOMORROW) addSplit(J.fields[0], HALF, from);
    const told1 = before(J); finish(J); return { J, seen: `${told1} | ${after(J)} | ${bill(J)} | ${seasonOf(J)}`, proof: proof(J) }; };
  const lateDay0 = BREAK ? null : [TOMORROW, "'2026-11-01'"].map(lateSplit);

  const remove = (record) => call(ADMIN, `public.review_field_work_pass('${record}'::uuid,'removed','wrong field',${version(record)},'remove-${nid()}')`, 'remove');

  // Jobs that are there when the file is applied.
  const oldPlan = saved('ordinary', [field(JONES)]); const oldPlanSaved = saved('ordinary', [field(JONES)]);
  const oldTank = quoted('tank', [field(JONES)]); START.load(oldTank); const oldTankSaved = quoted('tank', [field(JONES)]); START.load(oldTankSaved);
  const oldTankOpen = quoted('tank', [field(JONES)]); START.load(oldTankOpen);
  const oldClosed = quoted('tank', [field(JONES)]); START.load(oldClosed); finish(oldClosed); // no split saved, not billed
  const oldBilled = quoted('tank', [field(JONES)]); START.load(oldBilled); finish(oldBilled); bill(oldBilled);
  const oldSplit = saved('tank', [field(JONES)]); START.load(oldSplit); addSplit(oldSplit.fields[0], { [JONES]: 50, [SMITH]: 50 }, "'2026-11-01'"); finish(oldSplit);
  const oldHand = saved('ordinary', [field(JONES)]); pageSave(oldHand, [whole(oldHand, EAST)]); const oldSold = saved('ordinary', [field(JONES)]); sell(oldSold.fields[0], WEST);
  const oldTankPlan = saved('tank', [field(JONES)]); pageSave(oldTankPlan, [whole(oldTankPlan, EAST)]);
  // Sprayed and completed, then the field taken off the plan.
  const oldOff = quoted('ordinary', [field(JONES), field(SMITH)]); START['Start button'](oldOff); finish(oldOff); const offField = oldOff.fields[0]; psql(`DELETE FROM public.job_fields WHERE job_id='${oldOff.job}' AND field_id='${offField}';`);
  // A planned field whose only pass the office removed, and which then came off the plan.
  const oldRemoved = saved('tank', [field(SMITH), field(JONES)]); START.load(oldRemoved); const [keptField, goneField] = oldRemoved.fields; remove(entry(oldRemoved, goneField, 5, { left: 15 })); pageSave(oldRemoved, [whole(oldRemoved, SMITH)], [keptField]);
  // What each reader answers for each job: who is told before and after, the bill, who it is billed to, and each farm's proof.
  psql(`CREATE FUNCTION public._ol_answers() RETURNS TABLE(job uuid, what text, said text) LANGUAGE plpgsql AS $$
    DECLARE x uuid; BEGIN
      FOR x IN SELECT j.id FROM public.jobs j LOOP FOREACH what IN ARRAY ARRAY['before','after','bill','billed to','stored under','split billing','proof'] LOOP
        job := x;
        BEGIN
          said := CASE what WHEN 'before' THEN public.preview_job_pre_notice(x)::text WHEN 'after' THEN public.preview_job_post_notice(x)::text WHEN 'bill' THEN public.preview_field_job_invoices(x)::text
            WHEN 'billed to' THEN (SELECT string_agg(b::text,',' ORDER BY b::text) FROM public.get_job_billed_customers(x) b)
            WHEN 'stored under' THEN (SELECT string_agg(COALESCE(public._field_work_extra_payer(x,k.field_id,'${DAY}')::text,'-')||public._field_work_extra_eligible(x,k.field_id,'${DAY}'),',' ORDER BY k.field_id) FROM public.job_fields k WHERE k.job_id=x)
            WHEN 'split billing' THEN (SELECT string_agg(k.field_id||public.resolve_line_split_vector(ARRAY[k.field_id],x,jsonb_build_object(k.field_id::text,20))::text,',' ORDER BY k.field_id) FROM public.job_fields k WHERE k.job_id=x)
            ELSE (SELECT string_agg(c.farm_name||(public.get_job_proof_data(x,c.id)->'fields')::text,',' ORDER BY c.id) FROM public.customers c WHERE c.id IN ('${SMITH}','${JONES}','${WEST}','${EAST}')) END;
        EXCEPTION WHEN OTHERS THEN said := SQLERRM; END;
        RETURN NEXT; END LOOP; END LOOP; END $$;`);
  const answers = () => {
    const r = runSql(`BEGIN; ${H.claims(ADMIN)}
      SELECT 'ANSWERS'||COALESCE(jsonb_object_agg(a.job||' '||a.what, md5(COALESCE(a.said,'-')))::text,'{}') FROM public._ol_answers() a; COMMIT;`);
    assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.match(/ANSWERS(\{.*\})/)[1]);
  };
  const answersBefore = answers();

  // --- The apply ---------------------------------------------------------------------------------------------------------------
  const REPLACED = ['_field_job_setup_payers', '_field_work_extra_payer', '_field_work_extra_eligible', '_job_post_notice_farms', '_job_pre_notice_farms', 'preview_job_pre_notice', 'get_job_proof_data', 'resolve_line_split_vector'];
  const state = () => val(`SELECT md5(string_agg(p.oid::regprocedure||md5(replace(p.prosrc,chr(13),''))||coalesce(p.proacl::text,'-')||p.provolatile::text||p.prosecdef||p.proconfig::text||coalesce(obj_description(p.oid,'pg_proc'),'-'),'|' ORDER BY p.oid::regprocedure::text))
    ||' '||(SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname NOT LIKE '\\_ol\\_%';`);
  const TABLES = ['jobs', 'job_fields', 'job_field_shares', 'job_applied_records', 'job_applied_record_fields', 'fields', 'field_billing_defaults', 'invoices', 'invoice_items', 'job_notifications', 'activity_feed', 'inventory'];
  const data = () => val(`SELECT md5(concat_ws('|',${TABLES.map((t) => `(SELECT md5(coalesce(string_agg(md5(t::text),'' ORDER BY md5(t::text)),'')) FROM public.${t} t)`).join(',')}));`);
  const stateBefore = state(); const dataBefore = data();
  const pins = [...MINE_SQL.slice(0, MINE_SQL.indexOf('$preflight$;')).matchAll(/\('(\w+)', '(public\.[^']+)', '([0-9a-f]{32})'/g)];
  assert.equal(pins.length, 10);
  const drift = pins.map(([, , sig, md5]) => applyText(MINE_SQL.replace(md5, '0'.repeat(32))) === `not as reviewed (body, owner, settings or grants): ${sig}`);
  const post = MINE_SQL.lastIndexOf("'postgres=X/postgres')"); const wrongAfter = applyText(MINE_SQL.slice(0, post) + MINE_SQL.slice(post).replace('postgres=X/postgres', 'nobody'));
  const opened = applyText(MINE_SQL.replace('DO $postflight$', () => 'GRANT SELECT ON public.job_field_owners TO authenticated;\nDO $postflight$'));
  const off = applyText(MINE_SQL.replace('DO $postflight$', () => 'ALTER TABLE public.job_fields DISABLE TRIGGER zz_lock_joining_field_owner;\nDO $postflight$'));
  same('A1', 'Refused over any changed function it needs, a wrong result, an open table, a trigger that is off, or statement by statement; nothing changes',
    `${pins.map(() => 'true').join(' ')} | a function has the wrong body, mode, owner, settings or grants | the table is open | a trigger is missing or off | true | same same`,
    `${drift.join(' ')} | ${wrongAfter.split(':')[0]} | ${opened} | ${off} | ${/ERROR/.test(runSql(MINE_SQL).stderr)} | ${state() === stateBefore ? 'same' : 'CHANGED'} ${data() === dataBefore ? 'same' : 'ROWS CHANGED'}`);
  // As if new functions and tables went to a reporting login by default: the migration takes both grants back, and the state below has no trace of it.
  psql('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO metabase_ro; ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO metabase_ro;');
  const leftOpen = applyText(MINE_SQL.replace(/DO \$strip_grants\$[\s\S]*?\n\$strip_grants\$;\n/, () => ''));
  const applied = applyText(MINE_SQL); const again = applyText(MINE_SQL);
  psql('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM metabase_ro; ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE SELECT ON TABLES FROM metabase_ro;');
  const reads = val("SELECT has_table_privilege('metabase_ro','public.job_field_owners','SELECT');");
  same('A2', 'Applies once, as one message, also where new functions and tables go to a reporting login by default: that login cannot read the table, and the apply refuses if it still could. No row of any other table changes', 'the table is open | f | applied | this migration was already applied | same', `${leftOpen} | ${reads} | ${applied} | ${again} | ${data() === dataBefore ? 'same' : 'ROWS CHANGED'}`);
  const answersAfter = answers(); const OLD = { [oldTank.job]: 'started', [oldTankSaved.job]: 'started too', [oldTankOpen.job]: 'started, kept open', [oldClosed.job]: 'closed', [oldSplit.job]: 'closed, split added later',
    [oldHand.job]: 'planned, East picked', [oldSold.job]: 'planned, sold since',
    [oldTankPlan.job]: 'planned tank, East picked', ...Object.fromEntries(dayZero.map((id) => [id, 'quote job done'])),
    ...(BILLS ? {} : { ...Object.fromEntries(dayZeroTank.map((id) => [id, 'quote tank job, no bill'])), ...(lateDay0 && { [lateDay0[0].J.job]: 'tank job with a split from tomorrow, no bill' }) }) };
  const moved = Object.keys(answersBefore).filter((k) => answersBefore[k] !== answersAfter[k] && (BILLS || !k.startsWith(oldBilled.job))).map((k) => `${OLD[k.slice(0, 36)] ?? k}: ${k.slice(37)}`).sort();
  same('A3', 'Every reader gives every job the answer it gave before the apply; but for the proof of a started job with no split saved and no bill, which moves to the farm that is billed, and the notice before spraying of a planned job with a farm that is not the owner',
    'closed: proof; planned tank, East picked: before; planned, East picked: before; planned, sold since: before; quote job done: proof; quote job done: proof; ' + (BILLS ? '' : `${dayZeroTank.map(() => 'quote tank job, no bill: proof').join('; ')}; `) + 'started too: proof; started, kept open: proof; started: proof' + (BILLS ? '' : '; tank job with a split from tomorrow, no bill: proof') + ' | Jones is billed, Jones has the proof | Jones+Smith are billed, Jones has the proof, as before | billed job: ' + (BILLS ? 'Smith, no lock' : 'not run'),
    `${moved.join('; ')} | ${names(preview(oldClosed).payers.map((p) => p.customer_id))} is billed, ${proof(oldClosed)} has the proof | ${names(preview(oldSplit).payers.map((p) => p.customer_id))} are billed, ${proof(oldSplit)} has the proof, as before | billed job: ${BILLS ? `${proof(oldBilled)}, ${lock(oldBilled) === 'none' ? 'no lock' : 'LOCKED'}` : 'not run'}`);
  same('A4', 'Filled in once: nothing for a planned job, a lock for each field of a started one, also one sprayed and since taken off the plan', 'none none none | Jones Jones Jones', `${lock(oldPlan)} ${lock(oldHand)} ${lock(oldSold)} | ${lock(oldTank)} ${lock(oldClosed)} ${lock(oldOff, offField)}`);
  const stateAfter = state();
  if (BREAK) { const r = runSql(lf(BREAK)); assert.equal(r.status, 0, r.stderr); say(`PROTECTION_TAKEN_OUT ${path.basename(BREAK)}`); }

  // --- The grid again: the new owner when sold before the start, the first owner when sold after it --------------------------------
  grid('b', (_day0, k) => NOW[k]);

  // --- Splits on an ordinary job --------------------------------------------------------------------------------------------------
  const start = START['Start button'];
  const startSold = (J, to = WEST, i = 0) => { sell(J.fields[i], to); start(J); return J; };
  const pair0 = () => { const J = quoted('ordinary', [field(JONES)]); start(J); return J; };
  const handmade = (list, split = null) => { const J = quoted('ordinary', [field(JONES, split)]); return pageSave(J, list.map(([c, pct], i) => ({ field_id: J.fields[0], customer_id: c, split_pct: pct, is_primary: i === 0 }))); };
  same('S1', 'A split between farms, 70/30, stays when the field is sold and the job started; one farm picked by hand for the whole field becomes the owner', 'Jones 70+Smith 30 | West 100', `${shares(startSold(handmade([[JONES, 70], [SMITH, 30]])))} | ${shares(startSold(handmade([[EAST, 100]])))}`);
  const unsaved = quoted('ordinary', [field(JONES, HALF)]); const copied = handmade([[JONES, 50], [SMITH, 50]], HALF); const all = handmade([[JONES, 100]], { [JONES]: 100 });
  sell(all.fields[0], WEST); const allTold = before(all); start(all);
  [unsaved, copied].forEach((J) => startSold(J)); const tankSplit = quoted('tank', [field(JONES, HALF)]); START.load(tankSplit); sell(tankSplit.fields[0], WEST);
  same('S2', 'A field with a split in Field Setup: an ordinary job gets that split when nothing is saved, and a saved one like it stays, also when it is all Jones; on a tank job nothing is written', 'Jones 50+Smith 50 Jones+Smith | Jones 50+Smith 50 Jones+Smith | Jones 100 Jones | Jones before the start | tank none Jones+Smith',
    `${[unsaved, copied, all].map((J) => `${shares(J)} ${before(J)}`).join(' | ')} | ${allTold} before the start | tank ${shares(tankSplit)} ${before(tankSplit)}`);
  const program = (J) => { const quote = nid(); asFixture(`INSERT INTO public.quotes(id,quote_number,customer_id,status,season,created_by) VALUES ('${quote}','OL-Q-${nid().slice(-4)}','${JONES}','draft',2026,'${ADMIN}');
    INSERT INTO public.job_payer_program_links(job_id,field_id,payer_id,quote_id,section_id) VALUES ('${J.job}','${J.fields[0]}','${JONES}','${quote}','${nid()}');`); return J; };
  const links = (J) => val(`SELECT (SELECT count(*) FROM public.job_payer_program_links WHERE job_id='${J.job}')||' link, removed by '||COALESCE((SELECT string_agg(p.role,'+') FROM public.job_payer_program_link_events e JOIN public.profiles p ON p.id=e.performed_by WHERE e.job_id='${J.job}' AND e.section_id IS NULL),'nobody');`);
  const linked = program(saved('ordinary', [field(JONES)])); sell(linked.fields[0], WEST); const linkedTold = before(linked); start(linked);
  const linkStays = program(saved('ordinary', [field(JONES)])); start(linkStays);
  const linkInSplit = program(saved('ordinary', [field(JONES)])); addSplit(linkInSplit.fields[0], HALF, "'2026-11-01'"); start(linkInSplit);
  const linkCrew = program(saved('tank', [field(JONES)])); sell(linkCrew.fields[0], WEST); entry(linkCrew, linkCrew.fields[0], 0, { left: 20, by: APP });
  same('S3', 'A program linked to a farm that no longer pays goes with it at the start, with who started the job in the link\'s history, also when the crew does; one linked to a farm that still pays, alone or in a split, stays',
    'told West, West 100, 0 link, removed by admin | Jones 100, 1 link, removed by nobody | Jones 50+Smith 50, 1 link, removed by nobody | in_progress West 100, 0 link, removed by applicator',
    `told ${linkedTold}, ${shares(linked)}, ${links(linked)} | ${shares(linkStays)}, ${links(linkStays)} | ${shares(linkInSplit)}, ${links(linkInSplit)} | ${status(linkCrew)} ${shares(linkCrew)}, ${links(linkCrew)}`);
  const passing = saved('ordinary', [field(JONES)]); const pf = passing.fields[0]; const pv = nid();
  asFixture(`INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${pv}','${pf}',1,'2026-01-01'); INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES ('${pv}','${EAST}',100000000,100000000);`);
  psql(`SELECT public._refresh_field_billing_defaults_copy_20270303('${pf}');`); sell(pf, WEST);
  asFixture(`DELETE FROM public.field_billing_split_payers WHERE version_id='${pv}'; DELETE FROM public.field_billing_split_versions WHERE id='${pv}'; DELETE FROM public.field_billing_defaults WHERE field_id='${pf}';`); start(passing);
  same('S4', 'Sold while Field Setup had a split, and the split gone again before the start: the owner at the start', 'West 100 | West', `${shares(passing)} | ${lock(passing)}`);
  const resaved = saved('ordinary', [field(JONES)]); sell(resaved.fields[0], WEST); pageSave(resaved, [whole(resaved, JONES)]); const midway = `${shares(resaved)} told ${before(resaved)}`; start(resaved);
  same('S5', 'Saved, sold, saved again by a page left open (it sends Jones back), then started: still the owner at the start', 'Jones 100 told West | West 100', `${midway} | ${shares(resaved)}`);
  const twiceSold = saved('ordinary', [field(JONES)]); sell(twiceSold.fields[0], WEST); pageSave(twiceSold, [whole(twiceSold, WEST)]); startSold(twiceSold, EAST);
  same('S6', 'Sold twice, with the second farm saved in between: the owner at the start', 'East 100', shares(twiceSold));
  const picked = quoted('ordinary', [field(JONES)]); sell(picked.fields[0], WEST); pageSave(picked, [whole(picked, JONES)]); start(picked);
  const odd = quoted('ordinary', [field(JONES)]); psql(`INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct,is_primary) VALUES ('${odd.job}','${odd.fields[0]}','${JONES}',100,true);`);
  asFixture(`INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct,is_primary) VALUES ('${odd.job}','${odd.fields[0]}','${WEST}',5,false);`); startSold(odd);
  same('S8', 'The earlier owner picked by hand after the sale becomes the owner too; a second farm on the field, even in a wrong split, keeps it as it is and the start works', 'West 100 | Jones 100+West 5', `${shares(picked)} | ${shares(odd)}`);
  // What was saved in between makes no difference.
  const middle = (between) => { const J = saved('ordinary', [field(JONES)]); pageSave(J, between(J)); const told = shares(J); sell(J.fields[0], WEST); pageSave(J, [whole(J, JONES)]); start(J); return `${told} then ${shares(J)}`; };
  same('S9', 'Jones as owner, then another split or none, then sold, then Jones by hand: the owner at the start each time', 'Smith 100 then West 100 | Jones 70+Smith 30 then West 100 | none then West 100',
    [(J) => [whole(J, SMITH)], (J) => [{ ...whole(J, JONES), split_pct: 70 }, { ...whole(J, SMITH), split_pct: 30, is_primary: false }], () => []].map(middle).join(' | '));
  const nearly = quoted('ordinary', [field(JONES)]); pageSave(nearly, [{ ...whole(nearly, JONES), split_pct: 99.996 }]); startSold(nearly);
  same('S10', 'A saved 99.996% counts as all, as the save itself counts it', 'West 100', shares(nearly));
  const thirds = saved('ordinary', [field(JONES)]); addSplit(thirds.fields[0], { [JONES]: 33.33, [SMITH]: 33.33, [WEST]: 33.33 }, "'2026-11-01'"); start(thirds); const thirdsWritten = shares(thirds); pageSave(thirds);
  same('S13', 'Field Setup holds three times 33.33%: the start writes a whole 100%, the main payer with the rest, and the page can save the job', 'Jones 33.34+Smith 33.33+West 33.33 | Jones 33.34+Smith 33.33+West 33.33', `${thirdsWritten} | ${shares(thirds)}`);

  // --- A page left open ---------------------------------------------------------------------------------------------------------------
  const tryTo = (work) => { try { work(); return 'saved'; } catch (e) { return String(e.message).match(/JOB_CHANGED_SINCE_LOADED|job_payer_program_links_saved_split_fk/)?.[0] ?? `OTHER ${String(e.message).slice(0, 200)}`; } };
  const stale = saved('ordinary', [field(JONES)]); const staleVersion = JSON.stringify(call(ADMIN, `public.job_edit_version('${stale.job}'::uuid)`, 'version')); const staleRows = pageShows(stale); startSold(stale);
  same('S11', 'A page opened before the sale and the start, saved after them, is refused and changes nothing', 'JOB_CHANGED_SINCE_LOADED | West 100 West', `${tryTo(() => pageSave(stale, staleRows, stale.fields, staleVersion))} | ${shares(stale)} ${lock(stale)}`);
  const lateFill = quoted('ordinary', [field(JONES)]); const lateRows = pageShows(lateFill); sell(lateFill.fields[0], WEST); pageSave(lateFill, lateRows); const lateSaved = shares(lateFill); start(lateFill);
  same('S12', 'Nothing saved, the page opened, the field sold, the page saved for the first time (it sends Jones), then started: the owner at the start', 'Jones 100 | West 100 | Jones', `${lateSaved} | ${shares(lateFill)} | ${names(lateRows.map((x2) => x2.customer_id))}`);

  // --- A split in Field Setup that begins later, or is added after the start ---------------------------------------------------------
  const soon = ['ordinary', 'tank'].map((kind) => { const J = quoted(kind, [field(JONES)]); addSplit(J.fields[0], HALF, TOMORROW); START[kind === 'tank' ? 'load' : 'Start button'](J); sell(J.fields[0], WEST); return J; });
  const soonSaved = saved('ordinary', [field(JONES)]); addSplit(soonSaved.fields[0], HALF, TOMORROW); sell(soonSaved.fields[0], WEST); const soonTold = before(soonSaved); start(soonSaved);
  same('F1', 'A split that begins tomorrow does not count today: an ordinary job gets the owner of today, a tank job nothing, and the owner is locked', 'Jones 100 Jones Jones | none Jones Jones | told West, West 100', `${soon.map((J) => `${shares(J)} ${lock(J)} ${before(J)}`).join(' | ')} | told ${soonTold}, ${shares(soonSaved)}`);
  if (lateDay0) {
    const late = [TOMORROW, "'2026-11-01'"].map(lateSplit);
    same('F2', 'Quote-made tank job, split dated tomorrow, or added after the start: told before and after, billed and in the season report exactly as before the apply; the proof goes to the farms billed',
      `${lateDay0.map((x2) => x2.seen).join(' || ')} || Jones, Jones+Smith`, `${late.map((x2) => x2.seen).join(' || ')} || ${late.map((x2) => x2.proof).join(', ')}`);
    same('F5', 'And that is', 'Jones | Jones | Jones 20000 || Jones+Smith | Jones+Smith | Jones 10000+Smith 10000', late.map((x2) => x2.seen.split(' | ').slice(0, 3).join(' | ')).join(' || '));
    say(`SEASON_REPORT ${late.map((x2) => x2.seen.split(' | ')[3]).join(' || ')}`);
  }
  const pick = saved('tank', [field(JONES)]); START.load(pick); addSplit(pick.fields[0], HALF, "'2026-11-01'"); finish(pick); const unpicked = `${proof(pick)}, ${names(preview(pick).payers.map((p) => p.customer_id))} billed`; choose(pick, 'split', pick.fields[0], 'job_split');
  same('F3', 'Tank job with Jones saved, split added after the start: the proof goes by the saved split, the bill by Field Setup (accepted, as today); the office can pick the saved one for the bill', 'Jones, Jones+Smith billed | Jones | Jones 20000', `${unpicked} | ${proof(pick)} | ${bill(pick)}`);
  const hand = quoted('tank', [field(JONES)]); pageSave(hand, [whole(hand, EAST)]); START.load(hand); finish(hand);
  same('F4', 'Tank job with a farm somebody chose: the owner is billed, and the proof is the owner\'s', 'Jones 20000 | Jones', `${bill(hand)} | ${proof(hand)}`);
  const setUp = (first, split, { sold = null, copy = true, kind = 'ordinary' } = {}) => { const J = pageSave(quoted(kind, [field(JONES)]), null); pageSave(J, [whole(J, first)]); if (sold) sell(J.fields[0], sold); addSplit(J.fields[0], split, "'2026-11-01'");
    if (!copy) asFixture(`DELETE FROM public.field_billing_defaults WHERE field_id='${J.fields[0]}';`); const told1 = copy ? before(J) : 'not asked'; START[kind === 'tank' ? 'load' : 'Start button'](J); return `${told1}, ${shares(J)}, lock ${lock(J)}`; };
  same('F6', 'One farm saved, then a split set in Field Setup: who is told before the start and who pays after it is Field Setup\'s, be it a split, another farm alone, the farm saved already, the new owner\'s split, or one its daily copy does not have yet; the lock is the owner',
    'Jones+Smith, Jones 50+Smith 50, lock Jones | East, East 100, lock Jones | East, East 100, lock Jones | East+West, East 50+West 50, lock West | not asked, Jones 50+Smith 50, lock Jones | East, East 100, lock Jones',
    [setUp(JONES, HALF), setUp(JONES, { [EAST]: 100 }), setUp(EAST, { [EAST]: 100 }), setUp(JONES, { [WEST]: 50, [EAST]: 50 }, { sold: WEST }), setUp(JONES, HALF, { copy: false }), setUp(JONES, { [EAST]: 100 }, { kind: 'tank' })].join(' | '));

  // --- What the job page asks ---------------------------------------------------------------------------------------------------------
  const asked = (J, uid = ADMIN) => { const a = askPage(J, uid); return a === null || typeof a === 'string' ? String(a) : `${a.started ? 'started' : 'planned'} ${a.fields.map((x2) => x2.customer.farm_name).join('+') || 'nothing'}`; };
  const showing = (J) => names(pageShows(J).map((x2) => x2.customer_id));
  const page1 = saved('ordinary', [field(JONES)]); const page1a = `${asked(page1)}, shows ${showing(page1)}`; sell(page1.fields[0], WEST); const page1b = showing(page1); pageSave(page1); const page1c = `${shares(page1)}`;
  const page2 = handmade([[EAST, 100]]); const page3 = quoted('tank', [field(JONES)]); START.load(page3); sell(page3.fields[0], WEST);
  same('J1', 'On a planned job there is no lock to ask for: the page shows the owner of now, also where a farm was picked by hand, and a save stores that. A split between farms shows as it is', 'planned nothing, shows Jones | West | West 100 | Jones | Jones+Smith', `${page1a} | ${page1b} | ${page1c} | ${showing(page2)} | ${showing(handmade([[JONES, 70], [SMITH, 30]]))}`);
  const page4 = quoted('ordinary', [field(JONES)]); start(page4); sell(page4.fields[0], WEST);
  const page5 = saved('ordinary', [field(JONES)]); sell(page5.fields[0], WEST); psql(`BEGIN; ${H.claims(ADMIN)} UPDATE public.jobs SET status='cancelled' WHERE id='${page5.job}'; COMMIT;`);
  const page6 = saved('ordinary', [field(JONES)]); asFixture(`UPDATE public.jobs SET deleted_at=now() WHERE id='${page6.job}';`);
  same('J2', 'On a started job: the locked owner, sold or not. Nothing for a cancelled or a deleted one; a cancelled job reads the owner of now', 'started Jones | started Jones | planned nothing | null | West', `${asked(page3)} | ${asked(page4)} | ${asked(page5)} | ${asked(page6)} | ${val(`SELECT c.farm_name FROM public.customers c WHERE c.id=public._job_field_owner('${page5.job}','${page5.fields[0]}');`)}`);
  const denyPages = (pages) => asFixture(`UPDATE public.profiles SET denied_pages='{${pages}}'::text[] WHERE id='${REP}';`);
  const asRep = asked(page3, REP); denyPages('jobs'); const noJobs = asked(page3, REP); denyPages('');
  same('J3', 'A sales rep with the jobs page may ask; without it, or as crew, nobody', 'started Jones | PAGE_ACCESS_DENIED | INSUFFICIENT_ROLE', `${asRep} | ${noJobs} | ${asked(page3, APP)}`);
  const plan = program(saved('ordinary', [field(JONES)])); const plan0 = tryTo(() => pageSave(plan)); sell(plan.fields[0], WEST); const plan1 = showing(plan); const plan2 = tryTo(() => pageSave(plan)); const plan3 = shares(plan);
  asFixture(`DELETE FROM public.job_payer_program_links WHERE job_id='${plan.job}';`); const plan4 = tryTo(() => pageSave(plan));
  same('J4', 'Jones\'s plan linked on a planned job: saves while Jones owns the field; sold, the page shows West and the save is refused whole until the link is taken off (accepted)', 'saved | West job_payer_program_links_saved_split_fk Jones 100 | saved West 100', `${plan0} | ${plan1} ${plan2} ${plan3} | ${plan4} ${shares(plan)}`);
  const pair = quoted('ordinary', [field(JONES), field(SMITH)]); pageSave(pair, [whole(pair, JONES)]); startSold(pair);
  same('S7', 'Two fields, only one with a split saved: each gets its own owner', 'West 100 | Smith 100', `${shares(pair)} | ${shares(pair, 1)}`);

  // --- After the start -------------------------------------------------------------------------------------------------------------
  const later = saved('ordinary', [field(JONES)]); start(later); sell(later.fields[0], WEST); pageSave(later); const newField = field(JONES);
  pageSave(later, [whole(later, JONES), { field_id: newField, customer_id: JONES, split_pct: 100, is_primary: true }], [later.fields[0], newField]); sell(newField, WEST);
  const laterTold = before(later); finish(later);
  same('L1', 'Ordinary: saved after the sale, and a field added after the start and then sold: all Jones', 'Jones Jones | Jones | Jones | Jones 40000', `${lock(later)} ${lock(later, newField)} | ${laterTold} | ${after(later)} | ${bill(later)}`);
  const tanked = saved('tank', [field(JONES)]); START.load(tanked); sell(tanked.fields[0], WEST); pageSave(tanked); const joined = field(JONES);
  pageSave(tanked, null, [tanked.fields[0], joined]); sell(joined, WEST); pageSave(tanked); const tankTold = before(tanked); finish(tanked);
  same('L2', 'Tank: the same', 'Jones Jones | Jones | Jones | Jones 40000 | Jones Jones', `${lock(tanked)} ${lock(tanked, joined)} | ${tankTold} | ${after(tanked)} | ${bill(tanked)} | ${proof(tanked)} ${proof(tanked, joined)}`);
  // The start leaves a tank job from a quote with no split saved. The page then fills in the locked owner.
  const filled = quoted('tank', [field(JONES)]); START.load(filled); sell(filled.fields[0], WEST); pageSave(filled); const filledTold = before(filled); finish(filled);
  same('L3', 'Tank job from a quote, started, sold, then saved from the page: Jones is on it, told and billed, and has the proof', 'Jones 100 | Jones | Jones | Jones 20000 | Jones', `${shares(filled)} | ${filledTold} | ${after(filled)} | ${bill(filled)} | ${proof(filled)}`);
  const closed = ['ordinary', 'tank'].map((kind) => { const J = quoted(kind, [field(JONES)]); START[kind === 'tank' ? 'load' : 'Start button'](J); sell(J.fields[0], WEST); finish(J); return pageSave(J); });
  same('L4', 'A job from a quote, of either kind, still saves from the page after it is closed', 'completed Jones 100 | completed none', closed.map((J) => `${status(J)} ${shares(J)}`).join(' | '));

  // --- Fields the crew added (tank) ---------------------------------------------------------------------------------------------------
  const added = (J, f) => val(`SELECT string_agg(COALESCE(c.farm_name,'none'),' ' ORDER BY r.start_at) FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id LEFT JOIN public.customers c ON c.id=rf.extra_added_under_customer_id WHERE r.job_id='${J.job}' AND rf.field_id='${f}';`);
  const billed = (J) => names(preview(J).payers.map((p) => p.customer_id));
  const E1 = quoted('tank', [field(SMITH)]); const extra = field(JONES); entry(E1, extra, 0, { left: 20 }); assert.equal(status(E1), 'in_progress');
  sell(extra, WEST); const e1Told = before(E1); entry(E1, extra, 5, { left: 15 }); entry(E1, E1.fields[0], 20); const e1Seen = `${added(E1, extra)} | ${lock(E1, extra)}`; const e1Saved = val(`SELECT count(*) FILTER (WHERE field_id='${extra}')||' of '||count(*) FROM public.job_field_shares WHERE job_id='${E1.job}';`); pageSave(E1);
  call(ADMIN, `public.close_field_remaining_acres('${E1.job}'::uuid,'${extra}'::uuid,15,'too wet','rest-${nid()}')`, 'rest'); call(ADMIN, `public.close_field_job('${E1.job}'::uuid,'close-${nid()}')`, 'close');
  same('X1', 'The first pass is only on a field the crew added; it is sold, and sprayed again: every pass is Jones\'s. No split is saved for a field not on the plan', '0 of 0 | Jones+Smith | Jones Jones | Jones | Jones+Smith | Jones+Smith | Jones', `${e1Saved} | ${e1Told} | ${e1Seen} | ${after(E1)} | ${billed(E1)} | ${proof(E1, extra)}`);
  const E2 = quoted('tank', [field(SMITH)]); const spot = entry(E2, null, 0, { left: 20 }); const noted = val(`SELECT count(*) FROM public.job_field_owners WHERE job_id='${E2.job}';`); const linkedTo = field(JONES);
  call(ADMIN, `public.link_field_work_pass_field('${spot}'::uuid,'${linkedTo}'::uuid,${version(spot)},'link-${nid()}')`, 'link'); sell(linkedTo, WEST); entry(E2, linkedTo, 5, { left: 15 });
  same('X2', 'A note-only pass saves as today; linked to a field after the start, then sold: Jones', '1 | Jones | Jones Jones | Jones+Smith', `${noted} | ${lock(E2, linkedTo)} | ${added(E2, linkedTo)} | ${before(E2)}`);
  const E3 = quoted('tank', [field(SMITH), field(JONES)]); START.load(E3); const leaving = E3.fields[1]; pageSave(E3, null, [E3.fields[0]]); sell(leaving, WEST); entry(E3, leaving, 5, { left: 15 });
  same('X3', 'A field taken off the plan after the start, sold, then sprayed as an extra: its lock never moved, so Jones', 'Jones | Jones | Jones+Smith', `${lock(E3, leaving)} | ${added(E3, leaving)} | ${before(E3)}`);
  const E4 = quoted('tank', [field(SMITH)]); const own = E4.fields[0]; const back = field(JONES);
  pageSave(E4, [{ field_id: back, customer_id: JONES, split_pct: 100, is_primary: true }], [own, back]); pageSave(E4, null, [own]); sell(back, WEST); START.load(E4); pageSave(E4, null, [own, back]);
  same('X4', 'A field saved, taken off and sold before the start, then put back after it: the owner when it came back', 'West | Smith+West', `${lock(E4, back)} | ${before(E4)}`);

  const offAndBack = (passes) => {
    // A planned field with a pass cannot be taken off. One the crew added and sprayed, and the office then planned, can.
    const crews = passes === 'live'; const [stays, goes] = [field(SMITH), field(JONES)]; const J = saved('tank', crews ? [stays] : [stays, goes]); START.load(J);
    if (crews) { entry(J, goes, 5, { left: 15 }); pageSave(J, null, [stays, goes]); } else if (passes === 'removed') remove(entry(J, goes, 5, { left: 15 }));
    pageSave(J, null, [stays]); sell(goes, WEST); const page = pageShows(J, [stays, goes]).filter((s) => s.field_id === goes).map((s) => FARMS[s.customer_id]).join('+'); pageSave(J, null, [stays, goes]);
    const told1 = before(J); if (crews) {
      entry(J, stays, 20); call(ADMIN, `public.close_field_remaining_acres('${J.job}'::uuid,'${goes}'::uuid,15,'too wet','rest-${nid()}')`, 'rest'); call(ADMIN, `public.close_field_job('${J.job}'::uuid,'close-${nid()}')`, 'close');
    } else finish(J);
    if (passes !== 'none') amount(J, crews ? 'actual' : 'planned');
    return `${page} ${lock(J, goes)} | ${told1} | ${after(J)} | ${bill(J)} | ${proof(J, goes)}`;
  };
  // In X7 a whole tank of 20 went on the five acres of Jones, and a tank is billed to the acres it was sprayed on.
  const allJones = 'Jones Jones | Jones+Smith | Jones+Smith | Jones 20000+Smith 20000 | Jones';
  [['X6', 'none', 'with no pass'], ['X7', 'live', 'the crew added and sprayed, then planned'], ['X9', 'removed', 'with a pass the office removed']].forEach(([n, passes, words]) =>
    same(n, `A field ${words}, taken off a started job, sold and put back: the page fills in Jones, and the lock, both notices, the bill and the proof name Jones`, allJones, offAndBack(passes)));
  const E8 = saved('tank', [field(SMITH), field(JONES)]); START.load(E8); const typo = field(JONES); const wrong = entry(E8, typo, 0, { left: 20 }); const typed = lock(E8, typo); entry(E8, E8.fields[1], 0, { left: 20, edit: wrong }); sell(typo, WEST);
  same('X8', 'A pass entered on the wrong field and corrected: a lock never moves, so the wrong field keeps its own', 'Jones then Jones', `${typed} then ${lock(E8, typo)}`);
  // The crew's own login: it may add a field only when its farm already pays on the job.
  const E5 = saved('tank', [field(SMITH), field(JONES)]); const crewExtra = field(JONES); entry(E5, crewExtra, 0, { left: 20, by: APP }); const e5Start = status(E5); sell(crewExtra, WEST); sell(E5.fields[1], WEST); entry(E5, crewExtra, 5, { left: 15, by: APP }); entry(E5, E5.fields[1], 20, { by: APP });
  same('X5', 'As the crew: the first pass on an added field of Jones starts the job; Jones sells both fields; the crew goes on, and every pass is Jones\'s', 'in_progress | Jones Jones | Jones | Jones+Smith', `${e5Start} | ${added(E5, crewExtra)} | ${lock(E5, E5.fields[1])} | ${before(E5)}`);

  // --- The two notices' own fallbacks ----------------------------------------------------------------------------------------------------------
  const N = finish(startSold(saved('ordinary', [field(JONES)]))); sell(N.fields[0], EAST); asFixture(`DELETE FROM public.job_field_shares WHERE job_id='${N.job}';`);
  same('N1', 'An ordinary job that is done, its split gone, the field sold again: the notice after spraying still tells the owner at the start', 'West', after(N));
  const splitOnly = (J) => names(call(ADMIN, `public.preview_job_pre_notice('${J.job}'::uuid)`, 'preview').split_only_farms.map((s) => s.customer_id)) || 'nobody';
  const told = saved('tank', [field(JONES)]); sell(told.fields[0], WEST); const chosen = quoted('tank', [field(JONES)]); pageSave(chosen, [whole(chosen, EAST)]);
  same('N2', 'Planned tank job saved under Jones, sold to West: West is told, and neither Jones nor a farm somebody chose is listed as on the split but not told', 'West nobody | Jones nobody', `${before(told)} ${splitOnly(told)} | ${before(chosen)} ${splitOnly(chosen)}`);
  const dated = saved('ordinary', [field(JONES)]); start(dated); psql(`UPDATE public.job_field_owners SET locked_at='2026-01-01' WHERE job_id='${dated.job}';`); sell(dated.fields[0], WEST); pageSave(dated); pageSave(dated, [whole(dated, WEST)]);
  same('N3', 'A lock is written once: a sale and later saves, also of another farm, leave it as it was; the farm the office saves after the start is billed, as today', 't Jones | West 100', `${val(`SELECT locked_at='2026-01-01' FROM public.job_field_owners WHERE job_id='${dated.job}';`)} ${lock(dated)} | ${shares(dated)}`);

  const vector = (J) => names(call(ADMIN, `public.resolve_line_split_vector(ARRAY['${J.fields[0]}'::uuid],'${J.job}'::uuid,'{"${J.fields[0]}":20}'::jsonb)`, 'vector').map((x2) => x2.customer_id));
  const bare = (J) => { asFixture(`DELETE FROM public.job_field_shares WHERE job_id='${J.job}';`); return J; };
  const sb = saved('ordinary', [field(JONES)]); const sbPlanned = quoted('ordinary', [field(JONES)]); sell(sbPlanned.fields[0], WEST); start(sb); sell(sb.fields[0], WEST); const sbSaved = vector(sb); bare(sb);
  same('N4', 'Split Billing and the proof of an ordinary job: the owner at the start, with the split saved or gone; before the start, and without a job, the owner of now', 'Jones Jones West West | Jones',
    `${sbSaved} ${vector(sb)} ${vector(sbPlanned)} ${names(call(ADMIN, `public.resolve_line_split_vector(ARRAY['${sb.fields[0]}'::uuid],NULL,'{"${sb.fields[0]}":20}'::jsonb)`, 'vector').map((x2) => x2.customer_id))} | ${proof(finish(sb))}`);

  // --- What starts nothing, and a second press ----------------------------------------------------------------------------------------------
  const cancelled = quoted('ordinary', [field(JONES)]); psql(`BEGIN; ${H.claims(ADMIN)} UPDATE public.jobs SET status='cancelled' WHERE id='${cancelled.job}'; COMMIT;`);
  same('C1', 'Cancelling a scheduled job writes nothing', 'cancelled none none', `${status(cancelled)} ${shares(cancelled)} ${lock(cancelled)}`);
  const pressed = quoted('ordinary', [field(JONES)]); start(pressed); sell(pressed.fields[0], WEST); const second = call(ADMIN, startExpr(pressed), 'start again');
  same('C2', 'Start pressed again after the field is sold changes nothing', 'true Jones 100 Jones', `${second.already_started} ${shares(pressed)} ${lock(pressed)}`);
  const idle = saved('tank', [field(JONES)]); const idleLock = lock(idle); sell(idle.fields[0], WEST);
  same('C3', 'A job not started has no lock: a tank job saved under Jones and sold tells West', 'none West', `${idleLock} ${before(idle)}`);

  // --- Jobs from before the apply -------------------------------------------------------------------------------------------------------------------
  sell(oldPlan.fields[0], WEST); start(oldPlan); pageSave(oldPlanSaved); startSold(oldPlanSaved);
  same('O1', 'A plan saved before the apply and sold after it follows the owner at the start, saved once more or not', 'West 100 | West 100', `${shares(oldPlan)} | ${shares(oldPlanSaved)}`);
  sell(oldTank.fields[0], WEST); pageSave(oldTankSaved); sell(oldTankSaved.fields[0], WEST);
  same('O2', 'A tank job started before the apply and sold after it keeps the owner of the apply, saved once more or not', 'Jones Jones | Jones Jones', `${lock(oldTank)} ${before(oldTank)} | ${lock(oldTankSaved)} ${before(oldTankSaved)}`);

  const O3 = `${lock(oldTankOpen)} ${shares(oldTankOpen)}`; sell(oldTankOpen.fields[0], WEST); pageSave(oldTankOpen); const o3Told = before(oldTankOpen); finish(oldTankOpen);
  same('O3', 'A tank job started before the apply with no split saved: applied, sold, opened and saved on the page: Jones everywhere', 'Jones none | Jones 100 | Jones | Jones | Jones 20000 | Jones', `${O3} | ${shares(oldTankOpen)} | ${o3Told} | ${after(oldTankOpen)} | ${bill(oldTankOpen)} | ${proof(oldTankOpen)}`);
  const o4 = lock(oldRemoved, goneField); sell(goneField, WEST); pageSave(oldRemoved, null, [keptField, goneField]);
  same('O4', 'A field whose only pass the office removed, off the plan when the file is applied, then sold and put back: Jones, as it was', 'Jones | Jones Jones+Smith', `${o4} | ${lock(oldRemoved, goneField)} ${before(oldRemoved)}`);

  // --- At the same moment ----------------------------------------------------------------------------------------------------------------------------
  const said = (race) => race.results.map((r) => (/RACE_RESULT\|ok/.test(r.stderr) ? 'ok' : (r.stderr.match(/RACE_RESULT\|([^\r\n]*)/)?.[1] ?? `exit:${r.code} ${r.stderr.slice(0, 200)}`))).concat(race.waited ? 'waited' : 'no wait').join(' ');
  const starting = (J, actor) => `SELECT ${startExpr(J, actor)} INTO r;`; const selling = (J, acres = 'NULL') => `SELECT to_jsonb(public._ol_sell('${J.fields[0]}','${WEST}',${acres})) INTO r;`;
  const outcome = (J) => `${shares(J)} ${lock(J)} ${val(`SELECT c.farm_name FROM public.fields f JOIN public.customers c ON c.id=f.customer_id WHERE f.id='${J.fields[0]}';`)}`;
  const R1 = saved('ordinary', [field(JONES)]); const r1 = await raceInOrder(starting(R1), ADMIN, selling(R1), REP, 'start-sell');
  const R2 = saved('ordinary', [field(JONES)]); const r2 = await raceInOrder(selling(R2), REP, starting(R2), ADMIN, 'sell-start');
  same('R1', 'A sale beside a start, in either order: both go through, and the split and the lock name one farm', 'ok ok no wait Jones 100 Jones West | ok ok no wait Jones 100 Jones West', `${said(r1)} ${outcome(R1)} | ${said(r2)} ${outcome(R2)}`);
  const R3 = saved('ordinary', [field(JONES)]); const r3 = await raceInOrder(starting(R3), ADMIN, selling(R3, 25), REP, 'start-acres');
  const R4 = saved('ordinary', [field(JONES)]); const r4 = await raceInOrder(`RESET ROLE; PERFORM 1 FROM public.jobs WHERE id='${R4.job}' FOR UPDATE; SET LOCAL ROLE authenticated; r:='{}'; PERFORM pg_sleep(3); ${starting(R4)}`, ADMIN, selling(R4, 25), REP, 'both-ways');
  same('R2', 'A sale that also changes the acres (it then updates the job) beside a start: no deadlock, also when it holds the field while the start holds the job', 'ok ok waited Jones 100 Jones West | ok ok waited Jones 100 Jones West', `${said(r3)} ${outcome(R3)} | ${said(r4)} ${outcome(R4)}`);
  // The office's own saves of a field that change its acres hold the field first, then its jobs. A start holds the job first.
  const SAVES = {
    save_field: (f) => `SELECT to_jsonb(public.save_field('${f}'::uuid,'{"total_acres":25,"changed_columns":["total_acres"]}'::jsonb,NULL,'${REP}'::uuid,'acres-${nid()}')) INTO r;`,
    set_field_boundary: (f) => `SELECT public.set_field_boundary('${f}'::uuid,'{"type":"Polygon","coordinates":[[[-93.50,42.00],[-93.495,42.00],[-93.495,42.003],[-93.50,42.003],[-93.50,42.00]]]}','${REP}'::uuid,'shape-${nid()}') INTO r;`,
  };
  const crossed = [];
  for (const [name, save] of Object.entries(SAVES)) {
    const J = saved('ordinary', [field(JONES)]); const f = J.fields[0]; const acres = () => val(`SELECT COALESCE(override_acres,measured_acres,total_acres) FROM public.fields WHERE id='${f}';`); const acresBefore = acres();
    const race = await raceInOrder(`RESET ROLE; PERFORM 1 FROM public.fields WHERE id='${f}' FOR UPDATE; SET LOCAL ROLE authenticated; PERFORM pg_sleep(3); ${save(f)}`, REP, starting(J), ADMIN, `crossed-${name}`);
    const [savedOk, startOk] = race.results.map((r) => /RACE_RESULT\|ok/.test(r.stderr)); const lost = race.results.filter((r) => !/RACE_RESULT\|ok/.test(r.stderr)).every((r) => /deadlock detected/.test(r.stderr));
    // Whoever lost left nothing behind, and trying again works.
    const whole2 = (startOk || (status(J) === 'scheduled' && lock(J) === 'none')) && (savedOk || acres() === acresBefore);
    if (!startOk) start(J); if (!savedOk) { const again2 = rpc(REP, save(f).replace(/^SELECT /, '').replace(/ INTO r;$/, '')); assert.ok(again2.startsWith('ok|'), again2); }
    crossed.push(`${name}: ${savedOk || startOk ? 'one or both went through' : 'BOTH LOST'}, ${lost ? 'no error but a deadlock' : 'OTHER ERROR'}, ${whole2 ? 'nothing half done' : 'HALF DONE'}, then ${status(J)} ${shares(J)} ${lock(J)}, acres ${acres() === acresBefore ? 'NOT SAVED' : 'saved'}`);
    say(`CROSSED ${name}: save ${savedOk ? 'ok' : 'lost'}, start ${startOk ? 'ok' : 'lost'}`);
  }
  same('R4', 'The real acres save and the real boundary save, crossed with a start: at most one is undone, whole, and a retry gives the right owner', Object.keys(SAVES).map((name) => `${name}: one or both went through, no error but a deadlock, nothing half done, then in_progress Jones 100 Jones, acres saved`).join(' | '), crossed.join(' | '));
  const [fa, fb] = [field(JONES), field(SMITH)]; const R5 = quoted('ordinary', [fa, fb]); const R6 = quoted('ordinary', [fb, fa]); const r5 = await raceInOrder(starting(R5), ADMIN, starting(R6, APP), APP, 'two-starts');
  same('R3', 'Two jobs on the same two fields started at once (the second waits for the first, as it did before)', 'ok ok waited | Jones 100 Smith 100 | Smith 100 Jones 100', `${said(r5)} | ${shares(R5)} ${shares(R5, 1)} | ${shares(R6)} ${shares(R6, 1)}`);

  // --- Each farm pays its own price (20270508160000): the price goes with the farm that pays, so the owner at the start pays the owner's ------------
  const [FIRST, BUYER] = [nid(), nid()]; Object.assign(FARMS, { [FIRST]: 'First', [BUYER]: 'Buyer' });
  const LEVELS = mkProduct({ price: 10 });
  asFixture(`INSERT INTO public.customers(id,farm_name,email,is_active,assigned_tier) VALUES ('${FIRST}','First','first@example.invalid',true,2),('${BUYER}','Buyer','buyer@example.invalid',true,3);
    UPDATE public.products SET tier2_price=9,tier3_price=8 WHERE id='${LEVELS}';`);
  /** A quote that was sent, Firm, with one price for one field. */
  function firmQuote(farm, f, product, price) {
    const [quote, section, item] = [nid(), nid(), nid()]; const on = "'2026-11-01T12:00:00-05:00'";
    asFixture(`INSERT INTO public.quotes(id,quote_number,customer_id,created_by,status,season,created_at,sent_at) VALUES ('${quote}','OL-F-${quote.slice(-6)}','${farm}','${ADMIN}','sent',public.compute_season('${DAY}'),${on},${on});
      INSERT INTO public.quote_sections(id,quote_id,section_name,field_id,confidence) VALUES ('${section}','${quote}','S','${f}','firm');
      INSERT INTO public.quote_items(id,quote_id,section_id,product_id,price_per_unit,unit_size,price_unit) VALUES ('${item}','${quote}','${section}','${product}',${price},'Gal','Gal');
      INSERT INTO public.quote_section_confidence_changes(quote_id,section_id,section_name,to_level,changed_at,source) VALUES ('${quote}','${section}','S','firm',${on},'save');
      INSERT INTO public.quote_versions(quote_id,version_number,sent_by,sent_at,restore_trusted_at,snapshot_data) VALUES ('${quote}',1,'${ADMIN}',${on},${on},${q(JSON.stringify({ quote: { customer_id: farm },
        sections: [{ section_name: 'S', field_id: f, items: [{ quote_item_id: item, product_id: product, price_per_unit: price, unit_size: 'Gal', price_unit: 'Gal' }] }] }))}::jsonb);`);
  }
  /** A job of Smith's on First's field: prepared, then sold to Buyer before or after the start, sprayed, closed and billed. */
  function priced(kind, { soldFirst = false, split = null, product = LEVELS, service = null, prepare = () => {} } = {}) {
    const J = quoted(kind, [field(FIRST, split)], product); prepare(J);
    if (service) psql(`UPDATE public.jobs SET application_service_id='${service}' WHERE id='${J.job}';`);
    if (soldFirst) sell(J.fields[0], BUYER);
    START[kind === 'tank' ? 'load' : 'Start button'](J);
    if (!soldFirst) sell(J.fields[0], BUYER);
    return bill(finish(J));
  }
  const KINDS = ['ordinary', 'tank']; const each = (how) => KINDS.map((kind) => priced(kind, how(kind))).join(' | ');
  same('M1', 'Sold after the start: the owner at the start pays its own level, $9, not the buyer\'s $8; sold before the start the buyer pays $8. Ordinary and tank job', 'First 18000 | First 18000 || Buyer 16000 | Buyer 16000',
    `${each(() => ({}))} || ${each(() => ({ soldFirst: true }))}`);
  const withQuotes = (soldFirst) => () => { const product = mkProduct({ price: 10 }); return { soldFirst, product, prepare: (J) => { firmQuote(FIRST, J.fields[0], product, 8.5); firmQuote(BUYER, J.fields[0], product, 7.5); } }; };
  same('M2', 'Both farms have a Firm quote for the field: the one of the farm that pays counts, also once the field is no longer its own', 'First 17000 | First 17000 || Buyer 15000 | Buyer 15000', `${each(withQuotes(false))} || ${each(withQuotes(true))}`);
  same('M3', 'East picked by hand for the whole field before the start, at $10: the owner at the start pays, at its own $9', 'First 18000 | First 18000', each(() => ({ prepare: (J) => pageSave(J, [whole(J, EAST)]) })));
  same('M4', 'Half First and half Smith in Field Setup, sold after the start: each half at its own price, nothing for the buyer', 'First 9000+Smith 10000 | First 9000+Smith 10000', each(() => ({ split: { [FIRST]: 50, [SMITH]: 50 } })));

  // --- ... and its own spray rate (20270508170000), in cents an acre: First 650, Buyer 550, Smith (the job's customer) 600, East 700; standard 1000 ---
  const SPRAYING = nid();
  asFixture(`INSERT INTO public.application_services(id,name,default_rate_per_acre_cents,cost_per_acre_cents,is_active,bills_customer) VALUES ('${SPRAYING}','[OL] Spraying',1000,300,true,true);
    INSERT INTO public.customer_application_rates(customer_id,application_service_id,rate_per_acre_cents,season) VALUES ${[[FIRST, 650], [BUYER, 550], [SMITH, 600], [EAST, 700]].map(([c, rate]) => `('${c}','${SPRAYING}',${rate},public.compute_season('${DAY}'))`).join(',')};`);
  const sprayed = (how = {}) => each(() => ({ service: SPRAYING, ...how }));
  same('M5', 'With spraying, sold after the start: the owner at the start pays its own rate too, 20 acres at $6.50; sold before, the buyer at $5.50. Ordinary and tank job',
    'First 31000 | First 31000 || Buyer 27000 | Buyer 27000', `${sprayed()} || ${sprayed({ soldFirst: true })}`);
  same('M6', 'With spraying, East picked by hand before the start: the owner at the start pays at its own rate, not East\'s $7.00', 'First 31000 | First 31000', sprayed({ prepare: (J) => pageSave(J, [whole(J, EAST)]) }));
  same('M7', 'With spraying, half First and half Smith, sold after the start: each half at its own price and its own rate', 'First 15500+Smith 16000 | First 15500+Smith 16000', sprayed({ split: { [FIRST]: 50, [SMITH]: 50 } }));

  // --- The farms of the office's WPS notice, as the job page is told them --------------------------------------------------------------------------------
  const noticeFarms = (J) => { const a = askPage(J); return `${a.started ? 'started' : 'planned'} owner ${names(a.fields.map((x2) => x2.customer_id))}, sprayed ${names(a.sprayed.map((x2) => x2.customer_id))}`; };
  const NF = quoted('tank', [field(JONES)]); const n0 = noticeFarms(NF); START.load(NF); const n1 = noticeFarms(NF); entry(NF, NF.fields[0], 20); sell(NF.fields[0], WEST); addSplit(NF.fields[0], { [WEST]: 100 }, "(SELECT '2026-11-18'::date)");
  const n2 = noticeFarms(NF); call(ADMIN, `public.close_field_job('${NF.job}'::uuid,'close-${nid()}')`, 'close');
  same('N1', 'Tank job with no split, sprayed for Jones, then sold to West, who gets a split from the next day on: the job page is told that Jones pays, open and closed, as the bill does', 'planned owner nobody, sprayed nobody | started owner Jones, sprayed nobody | started owner Jones, sprayed Jones | started owner Jones, sprayed Jones | Jones 20000',
    `${n0} | ${n1} | ${n2} | ${noticeFarms(NF)} | ${bill(NF)}`);
  const tiny = ['ordinary', 'tank'].map((kind) => { const J = saved(kind, [field(JONES)]); addSplit(J.fields[0], { [JONES]: 0.01, [SMITH]: 50.5, [WEST]: 49.5 }, "'2026-11-01'");
    START[kind === 'tank' ? 'load' : 'Start button'](J); return `${status(J)} ${shares(J)}`; });
  same('N2', 'A Field Setup split of 100.01% in which the owner, the main payer, has only 0.01%: the job starts, and the largest payer gives up the 0.01%', 'in_progress Jones 0.01+Smith 50.49+West 49.5 | in_progress Jones 0.01+Smith 50.49+West 49.5', tiny.join(' | '));

  // --- Deletes, and who may reach the table -------------------------------------------------------------------------------------------------------------
  const D = quoted('tank', [field(SMITH), field(EAST)]); START.load(D); const gone = D.fields[1]; pageSave(D, null, [D.fields[0]]); const NEWFARM = nid(); asFixture(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${NEWFARM}','Newfarm',true,1);`);
  const D2 = quoted('tank', [field(SMITH)]); START.load(D2); const sold = field(NEWFARM); psql(`INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${D2.job}','${sold}',20,1);`); sell(sold, WEST); const lockedTo = lock(D2, sold);
  const deleted = [`DELETE FROM public.fields WHERE id='${gone}';`, `DELETE FROM public.customers WHERE id='${NEWFARM}';`].map((sql) => { const r = runSql(sql); return r.status === 0 ? 'deleted' : r.stderr.match(/ERROR[^\n]*/)[0]; });
  same('D1', 'A field, or a farm that sold its field, that only the lock still names can be deleted as today; the job then reads the owner of now', 'Newfarm locked | deleted deleted | none none Smith+West', `${lockedTo} locked | ${deleted.join(' ')} | ${lock(D, gone)} ${lock(D2, sold)} ${before(D2)}`);
  const TRIES = ['SELECT count(*) FROM public.job_field_owners', `INSERT INTO public.job_field_owners VALUES ('${D.job}','${D.fields[0]}','${WEST}')`, 'UPDATE public.job_field_owners SET owner_id=owner_id', 'DELETE FROM public.job_field_owners',
    `SELECT public._job_field_owner('${D.job}','${D.fields[0]}')`, `SELECT count(*) FROM public._job_one_farm_fields('${D.job}')`, `SELECT public._job_locked_owner('${D.job}','${D.fields[0]}')`,
    'SELECT public._lock_job_field_owners()', 'SELECT public._lock_joining_field_owner()'];
  const asRole = (role, uid, sql) => runSql(`BEGIN; ${uid ? H.claims(uid) : ''} SET LOCAL ROLE ${role}; ${sql}; ROLLBACK;`).stderr;
  const denied = [['authenticated', ADMIN], ['authenticated', REP], ['service_role', null]].flatMap(([role, uid]) => TRIES.map((sql) => asRole(role, uid, sql))).concat(TRIES.map((sql) => attemptAnon(sql).stderr)).map((e) => (/permission denied/.test(e) ? 'denied' : `NOT DENIED ${e.slice(0, 80)}`));
  same('W1', 'Nobody signed in, no admin, no rep and not the service key can read or change the table or run its functions', 'denied x36', `${[...new Set(denied)].join(', ')} x${denied.length}`);

  // --- Smoke chains, then the undo ------------------------------------------------------------------------------------------------------------------------
  const smoke = (name) => /ERROR:\s+([^\n]*)/.exec(docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'], { input: lf(smokeFile(name)), allowFailure: true }).stderr)?.[1] ?? '(no error raised)';
  const dataSmoke = data();
  same('K1', 'The smoke chain passes and saves nothing; those of the two notices still pass', 'SMOKE_PASS_ROLLBACK SMOKE_PASS_ROLLBACK SMOKE_PASS_ROLLBACK same',
    `${['smoke-field-owner-locks-at-start.sql', 'smoke-before-spraying-notice-farms.sql', 'smoke-notice-farms-and-days.sql'].map(smoke).join(' ')} ${data() === dataSmoke ? 'same' : 'ROWS CHANGED'}`);

  const REVERSE_SQL = lf(smokeFile('field-owner-locks-at-start-reverse.sql')); const undo = () => errorOf(runSql(REVERSE_SQL)); const LEDGER = 'supabase_migrations.schema_migrations';
  const kept = quoted('ordinary', [field(JONES)]); start(kept); sell(kept.fields[0], WEST); const open = quoted('tank', [field(JONES)]); START.load(open); sell(open.fields[0], WEST); const openBefore = before(open);
  psql(`INSERT INTO ${LEDGER}(version,name) VALUES ('20990101000000','20990101000000_later');`); const waits = undo(); psql(`DELETE FROM ${LEDGER} WHERE version='20990101000000';`);
  psql('GRANT EXECUTE ON FUNCTION public._job_field_owner(uuid,uuid) TO authenticated;'); const changed = undo(); psql('REVOKE EXECUTE ON FUNCTION public._job_field_owner(uuid,uuid) FROM authenticated;');
  const dataUndo = data(); const undone = undo();
  same('U1', 'The undo waits for a later migration, refuses a changed function, then puts everything back and changes no other row; it does not run twice',
    'later migrations are applied: 20990101000000_later. Undo them first, newest first. | not as 20270508180000 wrote it: public._job_field_owner(uuid,uuid). Find out what changed it first. | applied | same same gone | 20270508180000 is not in the ledger, so what came later is unknown',
    `${waits} | ${changed} | ${undone} | ${state() === stateBefore ? 'same' : 'CHANGED'} ${data() === dataUndo ? 'same' : 'ROWS CHANGED'} ${val("SELECT COALESCE(to_regclass('public.job_field_owners')::text,'gone');")} | ${undo()}`);
  same('U2', 'After the undo the splits written at a start stay; a tank job reads the owner of now again, and jobs still save and start', 'Jones 100 Jones | Jones then West | in_progress none',
    `${shares(kept)} ${before(kept)} | ${openBefore} then ${before(open)} | ${(() => { const J = quoted('ordinary', [field(JONES)]); start(J); return `${status(J)} ${shares(J)}`; })()}`);
  same('U3', 'It applies again', `applied same | ${REPLACED.length}`, `${applyText(MINE_SQL)} ${state() === stateAfter ? 'same' : 'CHANGED'} | ${pins.filter(([, fn]) => REPLACED.includes(fn)).length}`);
  return 'stop';
}

try {
  prepareDatabase();
  await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, fixturesOnly: true, afterApply: () => replay({ stopBefore: MINE }), extra: cases });
  const failed = CASES.filter((c) => !c.pass);
  say(failed.length || CASES.length === 0 ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.number).join(', ')}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${MINE_HASH}`);
  if (!BREAK) {
    mkdirSync(PROOF_DIR, { recursive: true });
    writeFileSync(path.join(PROOF_DIR, 'cases.json'), `${JSON.stringify({ candidate: MINE, sha256: MINE_HASH, cases: CASES }, null, 2)}\n`);
    writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`);
    say(`PROOF_OUTPUT ${PROOF_DIR}`);
  }
  process.exitCode = failed.length || CASES.length === 0 ? 1 : 0;
} finally {
  rmSync(MINE_DIR, { recursive: true, force: true });
  // Only this run's own container: removeContainer does nothing unless this process created it.
  if (process.env.KEEP_CONTAINER !== '1' && !process.env.OWNER_LOCK_CONTAINER) removeContainer();
  else say(`CONTAINER_KEPT ${NAME}`);
}
