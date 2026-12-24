#!/usr/bin/env node
/**
 * Disposable real-schema proof for the database items billing PR 2 needs first:
 * supabase/migrations/20270502230000_field_billing_before_invoices.sql.
 * Contract: docs/plans/field-application/CONTRACT-field-billing.md, "Before PR 2".
 *
 * Pass 1 applies the billing preview (20270502150000) and this migration, then runs every case of the preview's own proof
 * on top, this migration's reverse, and the preview's reverse.
 * Pass 2 starts again with the preview alone: each fix is shown failing, every job's whole preview is stored, this migration
 * is applied over that data, and the same steps run again. A case passes only when both halves are as expected.
 *
 *   FIELDBILL_CONTAINER=<name> node scripts/smoke/prove-field-billing-before-invoices-real-schema.mjs
 *
 * The container and its template database are the preview proof's (see there). The container is kept. FIELDBILL_PASS=1 or 2
 * runs one pass. Invented data only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

if (!process.env.FIELDBILL_CONTAINER) throw new Error('Set FIELDBILL_CONTAINER: both passes reset one container from its template.');
const Base = await import('./prove-field-billing-preview-real-schema.mjs');
const { H, CASES, OUT, SQL, HASH, CANDIDATE, REVERSE, say, prepareDatabase } = Base;
const { applyAsOneMessage, attempt, docker, NAME, psql, ROOT, scalar } = H;
const { prove } = await import('./field-billing-preview-proof-cases.mjs');

const MINE = '20270502230000_field_billing_before_invoices.sql';
const MINE_PATH = path.join(ROOT, 'supabase', 'migrations', MINE);
const MINE_REVERSE = path.join(ROOT, 'scripts', 'smoke', 'field-billing-before-invoices-reverse.sql');
const SMOKE = path.join(ROOT, 'scripts', 'smoke', 'smoke-job-split-one-writer.sql');
const MINE_HASH = createHash('sha256').update(readFileSync(MINE_PATH, 'utf8').replaceAll('\r\n', '\n'), 'utf8').digest('hex');
const PROOF_DIR = process.env.FIELDBILL_PROOF_DIR || path.join(ROOT, '..', 'field-db-proof', '3.2-before-invoices');
const PASSES = process.env.FIELDBILL_PASS ? [process.env.FIELDBILL_PASS] : ['1', '2'];

const applyMine = () => applyAsOneMessage(MINE_PATH, { allowFailure: true });
const errorOf = (r) => (r.status === 0 ? 'applied' : (r.stderr.match(/FIELD_BILLING_2_\w+[^\n]*/) ?? r.stderr.match(/ERROR[^\n]*/) ?? [r.stderr.slice(0, 200)])[0].trim());
function runFile(file) {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: readFileSync(file, 'utf8').replaceAll('\r\n', '\n'), allowFailure: true });
}
const tag = (from, label) => { for (const c of CASES.slice(from)) c.number = `${label}${c.number}`; };

async function passOne() {
  const from = CASES.length;
  await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn,
    afterApply: () => {
      const r = applyMine();
      assert.equal(r.status, 0, `apply failed:\n${r.stdout}\n${r.stderr}`);
      say(`CANDIDATE_APPLY_OK ${MINE} sha256=${MINE_HASH}`);
    },
    beforeReverse: () => {
      const r = runFile(MINE_REVERSE);
      assert.equal(r.status, 0, `reverse failed:\n${r.stderr}`);
      say('REVERSE_OK field-billing-before-invoices-reverse.sql');
    } });
  tag(from, '1:');
}

async function passTwo() {
  const from = CASES.length;
  let undo = null;
  await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, extra: async (x) => { undo = await newCases(x); }, beforeReverse: (reversePreview) => undo(reversePreview) });
  tag(from, '2:');
}

async function newCases(x) {
  const { same, call, rpc, code, val, asFixture, nid, q, P1, P2, SOLE, HALF, mkProduct, mkJob, dropListPrice, tank, pass, close, spray, usageLine, preview, choose, chooseExpr,
    codes, big, X, ADMIN, REP, APP } = x;
  const readyExpr = (J) => `public.field_job_billing_ready('${J.job}'::uuid)`;
  const ready = (J) => { const r = call(ADMIN, readyExpr(J), 'ready list'); return r.reasons.map((e) => e.code + (e.product_name ? '(named)' : '')).join(',') || '(ready)'; };
  const usageReady = (J) => { const r = call(ADMIN, `public.get_field_job_usage('${J.job}'::uuid)`, 'usage').ready_reasons; return r.map((e) => e.code).join(',') || '(ready)'; };
  const dropReceipt = (key) => psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='${key}';`);
  const oneProduct = (acres = 10, extra = {}) => { const product = mkProduct(); const J = mkJob({ fields: [{ acres }], recipe: [{ product, rate: 1, price: 1000 }], ...extra }); return { product, J }; };
  const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const timed = (fn) => median([0, 1, 2].map(() => { const t = Date.now(); fn(); return Date.now() - t; }));

  // 1. Direct writes of a job's payer split; the save function still writes it.
  const JW = mkJob({ fields: [{ acres: 10, split: SOLE }, { acres: 10, split: SOLE }], recipe: [], shares: [{ field: 0, customer: P1, pct: 100 }] });
  const directWrites = () => {
    const where = `job_id='${JW.job}' AND field_id='${JW.fields[0]}'`;
    const writes = {
      insert: `INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct) VALUES ('${JW.job}','${JW.fields[1]}','${P2}',100);`,
      update: `UPDATE public.job_field_shares SET customer_id='${P2}' WHERE ${where};`, delete: `DELETE FROM public.job_field_shares WHERE ${where};` };
    const people = [['admin', ADMIN], ['rep', REP]].map(([who, uid]) => `${who} ${Object.values(writes).map((w) =>
      { const r = attempt(uid, `SET LOCAL ROLE authenticated; ${w} GET DIAGNOSTICS n = ROW_COUNT; RESET ROLE; v:=n::text;`); return /permission denied/.test(r) ? 'refused' : r; }).join('/')}`);
    const service = Object.values(writes).map((w) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
      { input: `BEGIN; SET LOCAL ROLE service_role; ${w} ROLLBACK;`, allowFailure: true }); return r.status === 0 ? 'ok' : /permission denied/.test(r.stderr) ? 'refused' : r.stderr.slice(0, 120); }).join('/');
    const read = attempt(REP, `SET LOCAL ROLE authenticated; SELECT count(*) INTO n FROM public.job_field_shares WHERE ${where}; RESET ROLE; v:=n::text;`);
    return `${people.join(', ')}, service ${service}, rep reads ${read}`;
  };
  const savedThroughSave = () => {
    const F = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [] }).fields[0];
    const save = (job, shares) => call(REP, `public.save_job(${job ? `'${job}'::uuid` : 'NULL'},${q(JSON.stringify({ customer_id: P1, job_date: '2026-11-20', total_acres: 10, chemicals_source_aware: true,
      total_cost_cents: 0, total_price_cents: 0, field_shares: shares.map(([customer_id, split_pct], i) => ({ field_id: F, customer_id, split_pct, is_primary: i === 0 })) }))}::jsonb${job ? ` || jsonb_build_object('expected_version',public.job_edit_version('${job}'::uuid))` : ''},
      ${q(JSON.stringify([{ field_id: F, acres_to_treat: 10, sort_order: 0 }]))}::jsonb,'[]'::jsonb,'${REP}'::uuid,${q(`save-${nid()}`)})`, 'save_job').job_id;
    const kept = (job) => val(`SELECT string_agg(split_pct::numeric(6,0)::text,'/' ORDER BY split_pct DESC) FROM public.job_field_shares WHERE job_id='${job}';`);
    const job = save(null, [[P1, 70], [P2, 30]]); const first = kept(job);
    save(job, [[P1, 60], [P2, 40]]);
    return `${first} then ${kept(job)}`;
  };

  // 2. Ready list: nothing to bill, and a line too large to bill.
  const nothing = oneProduct(); spray(nothing.J, [10]); choose(nothing.J, 'price', nothing.product, '0', 'free sample');
  const large = oneProduct(); spray(large.J, [10], { inputs: [{ product: large.product, amount: 20, line: large.J.lines[0] }] });
  call(ADMIN, `public.decide_field_job_product('${large.J.job}'::uuid,'${large.product}'::uuid,'typed',${q(usageLine(large.J, large.product).state)},999999,'slipped keys',${q(`d-${nid()}`)})`, 'typed');
  choose(large.J, 'price', large.product, '9999999999', 'slipped keys');
  const readyList = () => `${ready(nothing.J)} ; ${ready(large.J)} ; job screen ${usageReady(nothing.J)} ; ${usageReady(large.J)}`;

  // 3. "Use the job's split" where it already matches Field Setup, where it differs, and back to automatic.
  const splitPick = () => {
    const J = mkJob({ fields: [{ acres: 10, split: SOLE }, { acres: 10, split: HALF }], recipe: [{ product: X, rate: 1, price: 1000 }], shares: [{ field: 0, customer: P1, pct: 100 }, { field: 1, customer: P1, pct: 100 }] });
    spray(J, [10, 10]);
    const pick = (field, value) => code(rpc(ADMIN, chooseExpr(J, preview(J).state, 'split', J.fields[field], value)));
    return `matches ${pick(0, 'job_split')}, differs ${pick(1, 'job_split')}, back ${pick(1, 'auto')}, matches back ${pick(0, 'auto')}`;
  };

  // 4. A correction on an invoiced job that confirms a $0 price and nothing else, and one that changes nothing.
  const freeJob = () => {
    const product = mkProduct();
    const J = mkJob({ fields: [{ acres: 10 }], recipe: [{ product, rate: 1, price: null }] }); dropListPrice(product); spray(J, [10]);
    asFixture(`UPDATE public.jobs SET status='invoiced' WHERE id='${J.job}';`);
    return { J, product };
  };
  const startFix = (J) => call(ADMIN, `public.start_field_job_correction('${J.job}'::uuid,'price check','start-${nid()}')`, 'start').correction_id;
  const confirmZero = (J, product) => call(ADMIN, `public.confirm_field_job_zero_price('${J.job}'::uuid,'${product}'::uuid,${q(usageLine(J, product).state)},'promised free','zero-${nid()}')`, 'zero');
  const finishFix = (J, fix) => call(ADMIN, `public.finish_field_job_correction('${J.job}'::uuid,'${fix}'::uuid,'finish-${nid()}')`, 'finish').usage_changed;
  const zeroOnly = () => {
    const { J, product } = freeJob();
    const first = startFix(J); confirmZero(J, product); const confirmed = finishFix(J, first);
    return `$0 confirmed: ${confirmed}, next correction with no change: ${finishFix(J, startFix(J))}`;
  };

  // 5. A quantity decision's key after its short-term receipt is gone.
  const keyCase = () => {
    const { product, J } = oneProduct(); spray(J, [10], { inputs: [{ product, amount: 20, line: J.lines[0] }] });
    const key = `qty-${nid()}`;
    const expr = (choice, state = usageLine(J, product).state, k = key) => `public.decide_field_job_product('${J.job}'::uuid,'${product}'::uuid,'${choice}',${q(state)},NULL,NULL,${q(k)})`;
    const mine = expr('planned'); const first = call(ADMIN, mine, 'first'); dropReceipt(key);
    const other = code(rpc(REP, expr('actual')));
    const late = rpc(ADMIN, mine); const lateText = late.startsWith('ok|') ? (JSON.parse(late.slice(3)).decision_id === first.decision_id ? 'first result' : 'NEW') : code(late);
    // A key kept from a price pick may not save a quantity.
    const pickKey = `pick-${nid()}`; call(ADMIN, chooseExpr(J, preview(J).state, 'price', product, '900', 'phone price', pickKey), 'pick'); dropReceipt(pickKey);
    const fromPick = code(rpc(ADMIN, expr('actual', undefined, pickKey)));
    const rows = val(`SELECT count(*) FROM public.field_job_billing_decisions WHERE job_id='${J.job}';`);
    return `another person ${other}, late retry ${lateText}, key of a price pick ${fromPick}, ${rows} saved`;
  };

  // A correction on a job not invoiced yet that moves the spray day: the $0 has to be given again.
  const zeroLost = () => {
    const { J, product } = freeJob();
    asFixture(`UPDATE public.jobs SET status='completed' WHERE id='${J.job}';`);
    confirmZero(J, product); const fix = startFix(J);
    asFixture(`UPDATE public.job_applied_records SET spray_date='2026-11-16', application_date='2026-11-16' WHERE job_id='${J.job}';`);
    return `${finishFix(J, fix)} ${codes(preview(J))}`;
  };

  const stage = () => ({ writes: directWrites(), saved: savedThroughSave(), ready: readyList(), split: splitPick(), zero: zeroOnly(), lost: zeroLost(), key: keyCase() });

  // ---- Before ----
  const before = stage();
  const smoke = () => (runFile(SMOKE).stderr.match(/SMOKE_[A-Z_]+/) ?? ['no answer'])[0];
  const smokeBefore = smoke();
  // Kept across the apply: a correction opened before it, and two people's rows under one key.
  const openFix = freeJob(); const openFixId = startFix(openFix.J);
  const twin = oneProduct(); spray(twin.J, [10], { inputs: [{ product: twin.product, amount: 20, line: twin.J.lines[0] }] });
  const twinKey = `twin-${nid()}`;
  const twinExpr = (choice, state) => `public.decide_field_job_product('${twin.J.job}'::uuid,'${twin.product}'::uuid,'${choice}',${q(state)},NULL,NULL,${q(twinKey)})`;
  const twinAdmin = twinExpr('planned', usageLine(twin.J, twin.product).state); const twinFirst = call(ADMIN, twinAdmin, 'twin admin'); dropReceipt(twinKey);
  const twinRep = twinExpr('actual', usageLine(twin.J, twin.product).state); const twinSecond = call(REP, twinRep, 'twin rep'); dropReceipt(twinKey);
  // A pick of a matching split made before the apply.
  const matched = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: X, rate: 1, price: 1000 }], shares: [{ field: 0, customer: P1, pct: 100 }] }); spray(matched, [10]);
  choose(matched, 'split', matched.fields[0], 'job_split');

  const jobs = () => val("SELECT count(*) FROM public.jobs WHERE job_number LIKE 'FB-%';");
  const store = (table) => psql(`CREATE TABLE public.${table} AS SELECT j.id, public._field_job_billing_answer(j.id) AS answer,
      (SELECT jsonb_agg(public._field_job_invoice_lines(j.id, s.field_id) ORDER BY s.field_id) FROM (SELECT DISTINCT field_id FROM public.job_fields WHERE job_id=j.id AND j.id<>'${big.job}') s) AS other_answers,
      public._field_job_ready_reasons(j.id) AS ready
    FROM public.jobs j WHERE j.job_number LIKE 'FB-%';`);
  store('proof_before');
  const overhead = timed(() => val('SELECT 1;'));
  const timings = () => { const p = timed(() => preview(big)); return { preview: p, ready: timed(() => call(ADMIN, readyExpr(big), 'ready big')), small: timed(() => call(ADMIN, readyExpr(nothing.J), 'ready small')) }; };
  const timeBefore = timings();

  // ---- The preflight refuses a database that is not the reviewed one, and leaves nothing behind ----
  const refusal = (change, undo) => { asFixture(change); const r = applyMine(); asFixture(undo); return errorOf(r).slice(0, 300); };
  const def = val("SELECT encode(convert_to(pg_get_functiondef('public._field_job_billable(uuid)'::regprocedure),'UTF8'),'hex');");
  const original = Buffer.from(def, 'hex').toString('utf8');
  const refusals = [
    refusal(`${original.replace('u.billable)', 'u.billable )')};`, `${original};`),
    refusal('CREATE FUNCTION public.proof_writer() RETURNS void LANGUAGE sql AS $f$ DELETE FROM public.job_field_shares WHERE false $f$;', 'DROP FUNCTION public.proof_writer();'),
    refusal('CREATE POLICY proof_extra ON public.job_field_shares FOR UPDATE TO authenticated USING (false);', 'DROP POLICY proof_extra ON public.job_field_shares;'),
  ];
  same('B1', 'The apply is refused when a replaced function, a write policy or a caller-rights writer is not as reviewed',
    'body: public._field_job_billable(uuid) | writer: proof_writer() | policies differ',
    `${/not the reviewed body: public\._field_job_billable\(uuid\)$/.test(refusals[0]) ? 'body: public._field_job_billable(uuid)' : refusals[0]} | ${/job_field_shares: proof_writer\(\)$/.test(refusals[1]) ? 'writer: proof_writer()' : refusals[1]} | ${/write policies are not the recorded ones/.test(refusals[2]) ? 'policies differ' : refusals[2]}`);

  const applied = applyMine();
  assert.equal(applied.status, 0, `apply failed:\n${applied.stdout}\n${applied.stderr}`);
  say(`CANDIDATE_APPLY_OK ${MINE} sha256=${MINE_HASH}`);
  same('B2', 'A second apply is refused', 'FIELD_BILLING_2_PREFLIGHT: this migration was already applied', errorOf(applyMine()));

  // ---- Same bill, same state ----
  store('proof_after');
  const compared = val(`SELECT count(*)||' jobs, '||count(*) FILTER (WHERE a.answer IS DISTINCT FROM b.answer)||' previews differ, '||count(*) FILTER (WHERE a.answer->>'state' IS DISTINCT FROM b.answer->>'state')
      ||' states differ, '||count(*) FILTER (WHERE a.other_answers IS DISTINCT FROM b.other_answers)||' other-split answers differ, '||count(*) FILTER (WHERE a.ready IS DISTINCT FROM b.answer->'reasons')||' ready lists differ from the preview'
    FROM public.proof_before b JOIN public.proof_after a USING (id);`);
  say(`ready lists that differed from the preview before: ${val("SELECT count(*) FROM public.proof_before WHERE ready IS DISTINCT FROM answer->'reasons';")}`);
  same('B3', 'Every job in this proof: the whole preview, its state and each field\'s other split answer are the same as before, and the ready list now gives the preview\'s reasons',
    `${jobs()} jobs, 0 previews differ, 0 states differ, 0 other-split answers differ, 0 ready lists differ from the preview`, compared);

  // ---- After ----
  const after = stage();
  same('B4', 'Direct writes of a job\'s payer split: allowed before, refused after, for the office and the service role; a rep still reads it',
    'admin ok|1/ok|1/ok|1, rep ok|1/ok|1/ok|1, service ok/ok/ok, rep reads ok|1 => admin refused/refused/refused, rep refused/refused/refused, service refused/refused/refused, rep reads ok|1', `${before.writes} => ${after.writes}`);
  same('B5', 'Saving a job still writes its payer split, new and changed', '70/30 then 60/40 => 70/30 then 60/40', `${before.saved} => ${after.saved}`);
  same('B6', 'The ready list, on its own and on the job screen: nothing to bill, and a line too large to bill, were called ready; both are named now',
    '(ready) ; (ready) ; job screen (ready) ; (ready) => NOTHING_TO_BILL ; AMOUNT_NOT_SETTLED(named) ; job screen NOTHING_TO_BILL ; AMOUNT_NOT_SETTLED', `${before.ready} => ${after.ready}`);
  same('B7', '"Use the job\'s split" is refused only where it already matches Field Setup',
    'matches ok, differs ok, back ok, matches back ok => matches FIELD_BILLING_SPLIT_SAME, differs ok, back ok, matches back ok', `${before.split} => ${after.split}`);
  const m = preview(matched).splits;
  same('B8', 'A matching split picked before this file stays on show and can be taken back', 'job_split shown, back ok, 0 listed',
    `${m[0]?.using} ${m[0]?.pick ? 'shown' : 'HIDDEN'}, back ${code(rpc(ADMIN, chooseExpr(matched, preview(matched).state, 'split', matched.fields[0], 'auto')))}, ${preview(matched).splits.length} listed`);
  same('B9', 'A correction that only confirms a $0 price says "usage changed"; one that changes nothing does not',
    '$0 confirmed: false, next correction with no change: false => $0 confirmed: true, next correction with no change: false', `${before.zero} => ${after.zero}`);
  same('B9b', 'So does a correction that moves the spray day and so loses a $0 price; the bill waits either way', 'false ZERO_PRICE => true ZERO_PRICE', `${before.lost} => ${after.lost}`);
  confirmZero(openFix.J, openFix.product);
  same('B10', 'A correction opened before this file compares as it did when it opened; the next one uses the new rule and sees no change', 'false false',
    `${finishFix(openFix.J, openFixId)} ${finishFix(openFix.J, startFix(openFix.J))}`);
  same('B11', 'A quantity decision\'s key, after its receipt is gone: another person could use it and shut out the first person\'s retry; now it stays the first person\'s, and a price pick\'s key saves no quantity',
    'another person ok, late retry IDEMPOTENCY_ACTOR_MISMATCH, key of a price pick ok, 3 saved => another person IDEMPOTENCY_KEY_REUSED, late retry first result, key of a price pick IDEMPOTENCY_KEY_REUSED, 1 saved',
    `${before.key} => ${after.key}`);
  // Lists kept without this file on either side hold no $0 mark: only the rest is compared.
  const mixed = (b, a) => val(`SELECT public._field_job_billable_changed('[{"product_id":"p","billable":1${b}}]','[{"product_id":"p","billable":1${a}}]','[]','[]');`);
  const mark = (v) => `,"zero_price_confirmed":${v}`;
  same('B10b', 'The $0 is compared only when both lists hold it: a correction that ran over an undo shows no false change', 'f f | t f',
    `${mixed('', mark(true))} ${mixed(mark(true), '')} | ${mixed(mark(false), mark(true))} ${mixed(mark(true), mark(true))}`);
  const again = (uid, expr, first) => { const r = rpc(uid, expr); const t = r.startsWith('ok|') ? (JSON.parse(r.slice(3)).decision_id === first.decision_id ? 'own result' : 'OTHER') : code(r); dropReceipt(twinKey); return t; };
  same('B12', 'Two people who kept one key before this file each still get their own result', 'own result own result', `${again(ADMIN, twinAdmin, twinFirst)} ${again(REP, twinRep, twinSecond)}`);
  const helpers = ['_field_job_payer_options(uuid)', '_field_job_bill_basis(uuid)', '_field_job_split_bill(jsonb,uuid)', '_field_job_open_questions(uuid)', '_field_job_total_reasons(jsonb,jsonb)'];
  same('B13', 'No API role may run the new private functions', '0', val(`SELECT count(*) FROM unnest(ARRAY[${helpers.map((h) => `'public.${h}'`).join(',')}]) f(sig), unnest(ARRAY['anon','authenticated','service_role']) r(role)
    WHERE has_function_privilege(r.role, f.sig, 'EXECUTE');`));

  // ---- The live-safe smoke chain: not applied yet, then passing ----
  const smokeAfter = smoke();
  same('B16', 'smoke-job-split-one-writer.sql says "not applied" before and passes after, saving nothing', 'SMOKE_PREREQ => SMOKE_PASS_ROLLBACK, 0 rows left',
    `${smokeBefore} => ${smokeAfter}, ${val("SELECT count(*) FROM public.customers WHERE farm_name LIKE '[SMOKE] Split%';")} rows left`);

  // ---- Speed ----
  const timeAfter = timings();
  const show = (t) => `preview ${t.preview} ms, ready check ${t.ready} ms, small job's ready check ${t.small} ms`;
  say(`30 fields, 12 products, 30 differing splits, median of 3, each with ${overhead} ms of command overhead: before ${show(timeBefore)}; after ${show(timeAfter)}`);
  same('B14', 'The 30-split preview is at least twice as fast, and its ready check stays under three seconds', 'true true', `${timeAfter.preview * 2 <= timeBefore.preview} ${timeAfter.ready < 3000}`);

  // ---- Undo ----
  return (reversePreview) => {
    const early = reversePreview();
    // The undo waits for a later migration that uses the calculation, or that changed one of these bodies.
    const undoRefusal = (change, back) => { asFixture(change); const u = runFile(MINE_REVERSE); asFixture(back); return errorOf(u); };
    const chooseDef = Buffer.from(val("SELECT encode(convert_to(pg_get_functiondef('public.choose_field_job_billing(uuid,text,text,uuid,text,text,text,text)'::regprocedure),'UTF8'),'hex');"), 'hex').toString('utf8');
    const waits = [
      undoRefusal('CREATE FUNCTION public.proof_writer(p uuid) RETURNS jsonb LANGUAGE sql AS $f$ SELECT public._field_job_ready_reasons(p) $f$;', 'DROP FUNCTION public.proof_writer(uuid);'),
      undoRefusal(`${chooseDef.replace('Sign in before choosing a price.', 'Sign in first.')};`, `${chooseDef};`),
    ];
    same('B15a', 'The undo is refused while a later function uses the ready list, or once a later migration changed one of these bodies', 'proof_writer(uuid) | choose_field_job_billing',
      `${/uses this calculation: proof_writer\(uuid\)/.test(waits[0]) ? 'proof_writer(uuid)' : waits[0]} | ${/not the body 20270502230000 wrote: public\.choose_field_job_billing/.test(waits[1]) ? 'choose_field_job_billing' : waits[1]}`);
    const r = runFile(MINE_REVERSE);
    store('proof_undone');
    // Jobs made or changed since are left out: only what was stored before the apply is compared.
    const back = r.status === 0 ? val(`SELECT count(*) FILTER (WHERE u.answer IS DISTINCT FROM b.answer OR u.ready IS DISTINCT FROM b.ready) FROM public.proof_before b JOIN public.proof_undone u USING (id)
      WHERE b.id NOT IN ('${openFix.J.job}','${matched.job}');`) : r.stderr.slice(0, 200);
    const left = val(`SELECT count(*) FROM unnest(ARRAY[${helpers.map((h) => `'public.${h}'`).join(',')}]) f(sig) WHERE to_regprocedure(f.sig) IS NOT NULL;`);
    const closed = attempt(ADMIN, `SET LOCAL ROLE authenticated; DELETE FROM public.job_field_shares; RESET ROLE; v:='x';`);
    const again2 = runFile(MINE_REVERSE);
    same('B15', 'Undo: the preview\'s own undo waits for this one; every earlier answer returns, no new function is left, direct writes stay closed, and it runs once',
      'preview undo refused | 0, 0 answers differ, 0 left, direct write refused | again refused',
      `preview undo ${early.status ? 'refused' : 'RAN'} | ${r.status}, ${back} answers differ, ${left} left, direct write ${/permission denied/.test(closed) ? 'refused' : closed} | again ${/not applied here/.test(again2.stderr) ? 'refused' : 'RAN'}`);
    // Applied again after its undo (whoever undoes it takes its ledger row out), then undone once more for the preview's own undo.
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version='${MINE.slice(0, 14)}';`);
    const reapplied = errorOf(applyMine()); const readyNow = `${ready(nothing.J)}`; const undone = errorOf(runFile(MINE_REVERSE));
    same('B17', 'It can be applied again after its undo, and undone again', 'applied NOTHING_TO_BILL applied', `${reapplied} ${readyNow} ${undone}`);
  };
}

if (PASSES.includes('1')) { prepareDatabase(); await passOne(); }
if (PASSES.includes('2')) { prepareDatabase(); await passTwo(); }
const failed = CASES.filter((c) => !c.pass);
say(failed.length ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.number).join(', ')}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${MINE_HASH}`);
mkdirSync(PROOF_DIR, { recursive: true });
writeFileSync(path.join(PROOF_DIR, 'cases.json'), `${JSON.stringify({ candidate: MINE, sha256: MINE_HASH, cases: CASES }, null, 2)}\n`);
writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`);
process.exitCode = failed.length ? 1 : 0;
