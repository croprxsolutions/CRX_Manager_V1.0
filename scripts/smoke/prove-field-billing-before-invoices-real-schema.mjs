#!/usr/bin/env node
/**
 * Disposable real-schema proof for the database items billing PR 2 needs first:
 * supabase/migrations/20270503020000_field_billing_before_invoices.sql.
 * Contract: docs/plans/field-application/CONTRACT-field-billing.md, "Before PR 2".
 *
 * Pass 1 applies the billing preview (20270502150000) and this migration, then runs every case of the preview's own proof
 * on top, this migration's reverse, and the preview's reverse.
 * Pass 2 starts again with the preview alone: each fix is shown failing, every job's whole preview is stored, this migration
 * is applied over that data, and the same steps run again. A case passes only when both halves are as expected.
 *
 *   FIELDBILL_CONTAINER=fbill-proof node scripts/smoke/prove-field-billing-before-invoices-real-schema.mjs
 *
 * The container and its template database are the preview proof's (see there). The container is kept. FIELDBILL_PASS=1 or 2
 * runs one pass. Invented data only.
 *
 * FIELDBILL_ON_TOP=1 runs both passes with 20270503030000_field_job_invoices.sql applied right after this migration, and its undo
 * run before this one's: the later file must change none of these answers.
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

const MINE = '20270503020000_field_billing_before_invoices.sql';
const MINE_PATH = path.join(ROOT, 'supabase', 'migrations', MINE);
const MINE_REVERSE = path.join(ROOT, 'scripts', 'smoke', 'field-billing-before-invoices-reverse.sql');
const SMOKE = path.join(ROOT, 'scripts', 'smoke', 'smoke-job-split-one-writer.sql');
const MINE_HASH = createHash('sha256').update(readFileSync(MINE_PATH, 'utf8').replaceAll('\r\n', '\n'), 'utf8').digest('hex');
const PROOF_DIR = process.env.FIELDBILL_PROOF_DIR || path.join(ROOT, '..', 'field-db-proof', '3.2-before-invoices');
const PASSES = process.env.FIELDBILL_PASS ? [process.env.FIELDBILL_PASS] : ['1', '2'];
if (!PASSES.every((p) => ['1', '2'].includes(p))) throw new Error(`FIELDBILL_PASS is 1 or 2, not ${process.env.FIELDBILL_PASS}`);

const applyMine = () => applyAsOneMessage(MINE_PATH, { allowFailure: true });
const errorOf = (r) => (r.status === 0 ? 'applied' : (r.stderr.match(/FIELD_BILLING_2_\w+[^\n]*/) ?? r.stderr.match(/ERROR[^\n]*/) ?? [r.stderr.slice(0, 200)])[0].trim());
function runFile(file) {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: readFileSync(file, 'utf8').replaceAll('\r\n', '\n'), allowFailure: true });
}
const TOP = '20270503030000_field_job_invoices.sql';
const ON_TOP = process.env.FIELDBILL_ON_TOP === '1';
function applyTop() {
  if (!ON_TOP) return;
  // Its preflight refuses a job already marked invoiced (these cases mark some by hand), so those are set aside meanwhile.
  const marked = scalar("SELECT COALESCE(string_agg(quote_literal(id::text),','),'') FROM public.jobs WHERE stock_path='batch' AND status='invoiced';");
  const mark = (status) => marked && psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.jobs SET status='${status}' WHERE id IN (${marked}); COMMIT;`);
  mark('completed'); const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', TOP), { allowFailure: true }); mark('invoiced');
  assert.equal(r.status, 0, `on-top apply failed:\n${r.stdout}\n${r.stderr}`);
  say(`ON_TOP_APPLY_OK ${TOP} sha256=${createHash('sha256').update(readFileSync(path.join(ROOT, 'supabase', 'migrations', TOP), 'utf8').replaceAll('\r\n', '\n'), 'utf8').digest('hex')}`);
}
function undoTop() {
  if (!ON_TOP) return;
  const r = runFile(path.join(ROOT, 'scripts', 'smoke', 'field-job-invoices-reverse.sql'));
  assert.equal(r.status, 0, `on-top reverse failed:\n${r.stderr}`);
  say('ON_TOP_REVERSE_OK field-job-invoices-reverse.sql');
}
const tag = (from, label) => { for (const c of CASES.slice(from)) c.number = `${label}${c.number}`; };

async function passOne() {
  const from = CASES.length;
  await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn,
    afterApply: () => {
      const r = applyMine();
      assert.equal(r.status, 0, `apply failed:\n${r.stdout}\n${r.stderr}`);
      say(`CANDIDATE_APPLY_OK ${MINE} sha256=${MINE_HASH}`);
      applyTop();
    },
    beforeReverse: () => {
      undoTop();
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
  const { same, call, rpc, code, val, asFixture, nid, q, P1, P2, SOLE, HALF, mkProduct, mkService, mkJob, dropListPrice, tank, pass, close, spray, usageLine, preview, choose, chooseExpr,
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

  // 6. Two products that bill at $0, one of them marked as costing nothing, and the marked one again with no pick of its own:
  // every answer a sales rep can read on them, line by line, with only the product's own id, name and fingerprint left out.
  const markNoCost = (p) => asFixture(`UPDATE public.products SET tier1_price=0,tier2_price=0,tier3_price=0,current_cost=0,no_cost_item=true,no_cost_item_reason='water',no_cost_item_marked_by='${ADMIN}',no_cost_item_marked_at=now() WHERE id='${p}';`);
  const lineOf = (rows, p) => { const l = { ...rows.find((e) => e.product_id === p) }; assert.ok(l.product_id, 'the product is in the list'); for (const k of ['product_id', 'product_name', 'state']) delete l[k];
    if (l.decision) l.decision = { ...l.decision, decided_at: null }; return JSON.stringify(l); };
  const alikeIn = (rows, plain, others) => (others.every((p) => lineOf(rows, p) === lineOf(rows, plain)) ? 'alike' : 'DIFFERENT');
  const savedCorrection = (fix) => JSON.parse(attempt(REP, `SET LOCAL ROLE authenticated; SELECT to_jsonb(c) INTO r FROM public.field_job_corrections c WHERE c.id='${fix}'; RESET ROLE; v:=r::text;`).replace(/^ok\|/, ''));
  const alike = () => {
    const plain = mkProduct(); const marked = mkProduct({ price: 0, cost: 0 }); const unpicked = mkProduct({ price: 0, cost: 0 });
    markNoCost(marked); markNoCost(unpicked);
    const J = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: plain, rate: 1, price: null }, { product: marked, rate: 1, price: null, cost: 0 }, { product: unpicked, rate: 1, price: null, cost: 0 }] });
    dropListPrice(plain); spray(J, [10]);
    for (const p of [plain, marked]) choose(J, 'price', p, '0', 'free sample', REP);
    const fix = call(REP, `public.start_field_job_correction('${J.job}'::uuid,'price check','start-${nid()}')`, 'start').correction_id;
    const finish = call(REP, `public.finish_field_job_correction('${J.job}'::uuid,'${fix}'::uuid,'finish-${nid()}')`, 'finish');
    const use = call(REP, `public.get_field_job_usage('${J.job}'::uuid)`, 'usage'); const list = call(REP, readyExpr(J), 'ready');
    const row = savedCorrection(fix); const compare = (rows) => alikeIn(rows, plain, [marked, unpicked]);
    const button = [plain, marked, unpicked].map((p) => code(rpc(REP, `public.confirm_field_job_zero_price('${J.job}'::uuid,'${p}'::uuid,${q(use.products.find((e) => e.product_id === p).state)},'free','z-${nid()}')`, { commit: false })));
    const reasons = JSON.stringify([use.ready_reasons, list.reasons]);
    const spoken = JSON.stringify([use, list, row, finish]);
    return [`usage ${compare(use.products)}`, `ready list ${compare(list.billable)}`,
      `correction read by the table ${compare(row.billable_before)}/${compare(row.billable_after)}`, `on the job screen ${compare(use.corrections[0].billable_before)}/${compare(use.corrections[0].billable_after)}`,
      `finish ${compare(finish.billable_before)}/${compare(finish.billable_after)}`, `$0 button ${new Set(button).size === 1 ? `alike ${button[0]}` : `DIFFERENT ${button.join('/')}`}`,
      `reasons ${[plain, marked, unpicked].some((p) => reasons.includes(p)) ? 'NAME ONE' : 'name none'}`, `mark ${/no_c(harge|ost)/.test(spoken) ? 'NAMED' : 'not named'}`].join(', ');
  };

  // 6b. The same at a billed quantity of 0: a marked product, an unmarked one with no $0 price saved, and one whose $0 price is
  // saved during a correction. Nothing bills for any of them, so that correction changed nothing.
  const alikeAtNone = () => {
    const plain = mkProduct(); const picked = mkProduct(); const marked = mkProduct({ price: 0, cost: 0 }); markNoCost(marked); const all = [plain, picked, marked];
    const J = mkJob({ fields: [{ acres: 10 }], recipe: all.map((product) => ({ product, rate: 1, price: null, cost: 0 })) });
    dropListPrice(plain); dropListPrice(picked); spray(J, [10], { inputs: all.map((product, i) => ({ product, amount: 20, line: J.lines[i] })) });
    for (const p of all) call(ADMIN, `public.decide_field_job_product('${J.job}'::uuid,'${p}'::uuid,'typed',${q(usageLine(J, p).state)},0,'not billed',${q(`d-${nid()}`)})`, 'typed 0');
    const fix = call(REP, `public.start_field_job_correction('${J.job}'::uuid,'price check','start-${nid()}')`, 'start').correction_id;
    choose(J, 'price', picked, '0', 'free sample', REP);
    const finish = call(REP, `public.finish_field_job_correction('${J.job}'::uuid,'${fix}'::uuid,'finish-${nid()}')`, 'finish');
    const use = call(REP, `public.get_field_job_usage('${J.job}'::uuid)`, 'usage'); const row = savedCorrection(fix); const compare = (rows) => alikeIn(rows, plain, [picked, marked]);
    return { alike: `usage ${compare(use.products)}, ready list ${compare(call(REP, readyExpr(J), 'ready').billable)}, correction ${compare(row.billable_before)}/${compare(row.billable_after)}`, changed: finish.usage_changed };
  };

  // 7. The comparison alone, on invented data the app refuses to make (triggers off): the mark put on or taken off while a
  // correction is open. In the app a product with a job line can never be marked, and a mark can never be taken off.
  const markMoved = () => {
    const free = freeJob(); asFixture(`UPDATE public.jobs SET status='completed' WHERE id='${free.J.job}';`);
    confirmZero(free.J, free.product); const on = startFix(free.J); markNoCost(free.product);
    const added = finishFix(free.J, on);
    // Priced on the job screen, marked after it was sprayed: it bills $0 until the mark comes off.
    const { product, J } = oneProduct(); spray(J, [10]); markNoCost(product);
    const total = () => preview(J).total_cents; const free0 = total(); const off = startFix(J);
    asFixture(`UPDATE public.products SET no_cost_item=false,no_cost_item_reason=NULL,no_cost_item_marked_by=NULL,no_cost_item_marked_at=NULL,current_cost=5 WHERE id='${product}';`);
    return `added to a $0 product ${added}, removed (${free0} to ${total()} cents) ${finishFix(J, off)}`;
  };

  // 8. A picked job split edited until it matches Field Setup, and a different one on a job still in progress: what the preview
  // offers and what the save answers.
  const staleSplit = () => {
    const J = mkJob({ fields: [{ acres: 10, split: HALF }], recipe: [{ product: X, rate: 1, price: 1000 }], shares: [{ field: 0, customer: P1, pct: 100 }] }); spray(J, [10]);
    choose(J, 'split', J.fields[0], 'job_split'); const offered = () => preview(J).splits[0].can_use_job_split;
    const first = offered();
    asFixture(`UPDATE public.job_field_shares SET split_pct=50 WHERE job_id='${J.job}'; INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct) VALUES ('${J.job}','${J.fields[0]}','${P2}',50);`);
    const s = preview(J).splits[0];
    const W = mkJob({ fields: [{ acres: 10, split: HALF }], recipe: [{ product: X, rate: 1, price: 1000 }], shares: [{ field: 0, customer: P1, pct: 100 }] });
    pass(W, W.fields[0], [[tank(W, [{ product: X, amount: 10, line: W.lines[0] }], { acres: 10 }), 10]]); const w = preview(W);
    return { J, W, open: `in progress: offered ${w.splits[0].can_use_job_split}, save ${code(rpc(ADMIN, chooseExpr(W, w.state, 'split', W.fields[0], 'job_split'), { commit: false }))}`, text: `differs: offered ${first}; matches: ${s.using}${s.pick_lapsed ? ' lapsed' : ''}, offered ${s.can_use_job_split}, save ${code(rpc(ADMIN, chooseExpr(J, preview(J).state, 'split', J.fields[0], 'job_split'), { commit: false }))}` };
  };

  // 9. A quantity too large to print on a product that also has a price question.
  const hugeAsking = () => {
    const product = mkProduct();
    const J = mkJob({ fields: [{ acres: 10 }], recipe: [{ product, rate: 1, price: 1000 }, { product, rate: 1, price: 900 }] });
    spray(J, [10], { inputs: [{ product, amount: 40, line: J.lines[0] }] });
    const undecided = codes(preview(J));
    call(ADMIN, `public.decide_field_job_product('${J.job}'::uuid,'${product}'::uuid,'typed',${q(usageLine(J, product).state)},100000000000,'slipped keys',${q(`d-${nid()}`)})`, 'typed');
    return { J, text: `${undecided} | ${codes(preview(J))}` };
  };

  // 10. The same beside a changed stock unit.
  const hugeUnit = () => {
    const { product, J } = oneProduct(); spray(J, [10], { inputs: [{ product, amount: 30, line: J.lines[0] }] });
    asFixture(`UPDATE public.products SET inventory_unit='Qt' WHERE id='${product}';`); const undecided = codes(preview(J));
    call(ADMIN, `public.decide_field_job_product('${J.job}'::uuid,'${product}'::uuid,'typed',${q(usageLine(J, product).state)},100000000000,'slipped keys',${q(`d-${nid()}`)})`, 'typed');
    return { J, text: `${undecided} | ${codes(preview(J))}` };
  };

  // 11. A missing catalog cost on a job whose whole total is $0, and beside a product that bills.
  const freeNoCost = () => {
    const make = (extra) => { const free = mkProduct(); const J = mkJob({ fields: [{ acres: 10 }], recipe: [{ product: free, rate: 1, price: 1000 }, ...extra] }); spray(J, [10]);
      choose(J, 'price', free, '0', 'free sample'); asFixture(`UPDATE public.products SET current_cost=NULL WHERE id='${free}';`); return J; };
    const J = make([]); const paid = make([{ product: X, rate: 1, price: 1000 }]);
    return { J, text: `${codes(preview(J))}, ready list ${ready(J).replace('(named)', '')}, with a paid product ${codes(preview(paid))}` };
  };

  // 12. A price choice retried after its receipt expired, while another action's receipt holds the key.
  const choiceRetry = () => {
    const { product, J } = oneProduct(); spray(J, [10]); const other = oneProduct(); spray(other.J, [10]); const key = `choice-${nid()}`;
    const expr = chooseExpr(J, preview(J).state, 'price', product, '900', 'phone price', key); const first = call(ADMIN, expr, 'choice'); dropReceipt(key);
    const elsewhere = code(rpc(REP, `public.start_field_job_correction('${other.J.job}'::uuid,'price check',${q(key)})`));
    const retry = rpc(ADMIN, expr); const again = retry.startsWith('ok|') ? (JSON.stringify(JSON.parse(retry.slice(3))) === JSON.stringify(first) ? 'first result' : 'OTHER') : code(retry); dropReceipt(key);
    const otherBody = code(rpc(ADMIN, chooseExpr(J, preview(J).state, 'price', product, '800', 'phone price', key))); const otherPerson = code(rpc(REP, expr));
    // A rate and a split choice: the late retry gives the whole first answer.
    const K = mkJob({ fields: [{ acres: 10, split: HALF }], recipe: [{ product: X, rate: 1, price: 1000 }], service: mkService(), shares: [{ field: 0, customer: P1, pct: 100 }] }); spray(K, [10]);
    const late = (kind, target, value, reason) => { const k = `late-${nid()}`; const e = chooseExpr(K, preview(K).state, kind, target, value, reason, k); const saved = call(ADMIN, e, kind); dropReceipt(k);
      const r = rpc(ADMIN, e); return r.startsWith('ok|') ? (JSON.stringify(JSON.parse(r.slice(3))) === JSON.stringify(saved) && saved.kind === kind && saved.target_id === target ? 'first result' : `OTHER ${r}`) : code(r); };
    const kinds = `rate ${late('service_rate', null, '700', 'season deal')}, split ${late('split', K.fields[0], 'job_split', null)}`;
    return `${kinds}, other action ${elsewhere}, retry ${again}, another choice ${otherBody}, another person ${otherPerson}, ${val(`SELECT count(*) FROM public.field_job_billing_choices WHERE job_id='${J.job}';`)} saved`;
  };

  const stage = () => ({ writes: directWrites(), saved: savedThroughSave(), ready: readyList(), split: splitPick(), zero: zeroOnly(), lost: zeroLost(), key: keyCase(),
    alike: alike(), none: alikeAtNone(), mark: markMoved(), stale: staleSplit(), huge: hugeAsking(), unit: hugeUnit(), cost: freeNoCost(), choice: choiceRetry() });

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
  const twinRep = twinExpr('actual', usageLine(twin.J, twin.product).state); const twinSecond = call(REP, twinRep, 'twin rep');
  // The second person's receipt is left alive: it answers the first person's retry with a refusal.
  const twinBefore = code(rpc(ADMIN, twinAdmin));
  // A pick of a matching split made before the apply.
  const matched = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: X, rate: 1, price: 1000 }], shares: [{ field: 0, customer: P1, pct: 100 }] }); spray(matched, [10]);
  choose(matched, 'split', matched.fields[0], 'job_split');

  // A large job still open: every field sprayed, not closed.
  const open = mkJob({ fields: Array.from({ length: 30 }, () => ({ acres: 20, split: HALF })), recipe: Array.from({ length: 12 }, () => ({ product: mkProduct(), rate: 1, price: 1000 })) });
  const openTank = tank(open, open.recipe.map((r, i) => ({ product: r.product, amount: 600, line: open.lines[i] })), { acres: 600 });
  open.fields.forEach((f) => pass(open, f, [[openTank, 20]]));

  const jobs = () => val("SELECT count(*) FROM public.jobs WHERE job_number LIKE 'FB-%';");
  const store = (table) => psql(`CREATE TABLE public.${table} AS SELECT j.id, public._field_job_billing_answer(j.id) AS answer,
      (SELECT jsonb_agg(public._field_job_invoice_lines(j.id, s.field_id) ORDER BY s.field_id) FROM (SELECT DISTINCT field_id FROM public.job_fields WHERE job_id=j.id AND j.id<>'${big.job}') s) AS other_answers,
      public._field_job_ready_reasons(j.id) AS ready
    FROM public.jobs j WHERE j.job_number LIKE 'FB-%';`);
  store('proof_before');
  const overhead = timed(() => val('SELECT 1;'));
  const usageExpr = (J) => `public.get_field_job_usage('${J.job}'::uuid)`;
  const timings = () => ({ preview: timed(() => preview(big)), ready: timed(() => call(ADMIN, readyExpr(big), 'ready big')), usage: timed(() => call(ADMIN, usageExpr(big), 'usage big')),
    openReady: timed(() => call(ADMIN, readyExpr(open), 'ready open')), openUsage: timed(() => call(ADMIN, usageExpr(open), 'usage open')), small: timed(() => call(ADMIN, readyExpr(nothing.J), 'ready small')) });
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
  applyTop();

  // ---- Same bill, same state ----
  store('proof_after');
  // Every offer must be the earlier one, taken back where the split matches or the job is not closed. Reasons may differ on three
  // jobs only: two hold a quantity too large to print, one is free with no catalog cost.
  const offers = `COALESCE((SELECT jsonb_agg(e.s || jsonb_build_object('can_use_job_split',(e.s->>'can_use_job_split')::boolean AND (e.s->>'differs')::boolean AND j.status='completed' AND j.invoice_id IS NULL) ORDER BY e.n)
    FROM jsonb_array_elements(b.answer->'splits') WITH ORDINALITY e(s,n)),'[]'::jsonb)`;
  const offered = `b.id IN ('${before.stale.J.job}','${matched.job}','${before.stale.W.job}')`; const huge = `b.id IN ('${before.huge.J.job}','${before.unit.J.job}')`; const free = `b.id='${before.cost.J.job}'`;
  // With 20270503030000 on top a payer's fields are only those they are billed for (its cases R7, R7b and R7c), so the answers from before are read that way too.
  const answer = (t) => (ON_TOP && t === 'b' ? "(CASE WHEN (b.answer->>'complete')::boolean THEN public._field_job_billed_fields(b.answer, public._field_job_bill_basis(b.id)) ELSE b.answer END)" : `${t}.answer`);
  const bill = (t) => `(${answer(t)} - 'state' - 'splits' - 'reasons')`;
  // With 20270503030000 on top every state is new (its own case I3), so there the rest of the preview is compared.
  const whole = (t) => (ON_TOP ? `(${answer(t)} - 'state')` : `${t}.answer`);
  const compared = val(`SELECT count(*)||' jobs, '||count(*) FILTER (WHERE (${whole('a')} IS DISTINCT FROM ${whole('b')} AND b.answer->'splits' = ${offers} OR a.answer->'reasons' IS DISTINCT FROM b.answer->'reasons') AND NOT (${huge} OR ${free}))||' other previews or states differ, '
      ||count(*) FILTER (WHERE a.answer->'splits' IS DISTINCT FROM ${offers})||' offers wrong, '
      ||count(*) FILTER (WHERE ${bill('a')} IS DISTINCT FROM ${bill('b')})||' bills differ, '||count(*) FILTER (WHERE a.other_answers IS DISTINCT FROM b.other_answers)||' other-split answers differ, '
      ||count(*) FILTER (WHERE a.ready IS DISTINCT FROM a.answer->'reasons')||' ready lists differ from the preview | offer changed '
      ||count(*) FILTER (WHERE ${offered} AND a.answer->'splits' <> b.answer->'splits')
      ||', reason added '||count(*) FILTER (WHERE ${huge} AND jsonb_array_length(a.answer->'reasons') = jsonb_array_length(b.answer->'reasons') + 1)
      ||', new state '||count(*) FILTER (WHERE (${offered} OR ${huge} OR ${free}) AND a.answer->>'state' <> b.answer->>'state')
      ||', nothing to bill '||count(*) FILTER (WHERE ${free} AND a.answer->'reasons' = '[{"code":"NOTHING_TO_BILL"}]'::jsonb)
    FROM public.proof_before b JOIN public.proof_after a USING (id) JOIN public.jobs j USING (id);`);
  say(`jobs whose split offer changed: ${val("SELECT count(*) FROM public.proof_before b JOIN public.proof_after a USING (id) WHERE a.answer->'splits' IS DISTINCT FROM b.answer->'splits';")}`);
  say(`ready lists that differed from the preview before: ${val("SELECT count(*) FROM public.proof_before WHERE ready IS DISTINCT FROM answer->'reasons';")}`);
  same('B3', 'Every job\'s bill and each field\'s other split answer are the same as before; the whole preview and its state too, but where a split that matches or a job in progress is no longer offered, and for the three jobs whose reasons were wrong, and on all six a screen already open must be reviewed again; the ready list gives the preview\'s reasons',
    `${jobs()} jobs, 0 other previews or states differ, 0 offers wrong, 0 bills differ, 0 other-split answers differ, 0 ready lists differ from the preview | offer changed 3, reason added 2, new state 6, nothing to bill 1`, compared);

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
  same('B8', 'A matching split picked before this file stays on show, is not offered again, and can be taken back', 'job_split shown, offered false, back ok, 0 listed',
    `${m[0]?.using} ${m[0]?.pick ? 'shown' : 'HIDDEN'}, offered ${m[0]?.can_use_job_split}, back ${code(rpc(ADMIN, chooseExpr(matched, preview(matched).state, 'split', matched.fields[0], 'auto')))}, ${preview(matched).splits.length} listed`);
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
  const again = (uid, expr, first) => { const r = rpc(uid, expr); return r.startsWith('ok|') ? (JSON.parse(r.slice(3)).decision_id === first.decision_id ? 'own result' : 'OTHER') : code(r); };
  const both = () => `${again(ADMIN, twinAdmin, twinFirst)} ${again(REP, twinRep, twinSecond)}`;
  const twinLive = both(); dropReceipt(twinKey);
  same('B12', 'Two people who kept one key before this file each get their own result, while the second one\'s receipt lives and after it is gone; before, that receipt refused the first', 'IDEMPOTENCY_ACTOR_MISMATCH => own result own result | own result own result | 2 saved',
    `${twinBefore} => ${twinLive} | ${both()} | ${val(`SELECT count(*) FROM public.field_job_billing_decisions WHERE idempotency_key='${twinKey}';`)} saved`);
  const oneAnswer = 'usage alike, ready list alike, correction read by the table alike/alike, on the job screen alike/alike, finish alike/alike, $0 button alike ok, reasons name none, mark not named';
  same('B18', 'As a sales rep: job usage, the ready list, a correction read from its table and on the job screen, its finish result and the $0 button say the same about a marked and an unmarked $0 product, with or without a pick of its own',
    `${oneAnswer.replace('usage alike', 'usage DIFFERENT').replace('button alike ok', 'button DIFFERENT ok/FIELD_USAGE_PRICE_NOT_ZERO/FIELD_USAGE_PRICE_NOT_ZERO')} => ${oneAnswer}`, `${before.alike} => ${after.alike}`);
  same('B18b', 'At a billed quantity of 0 those answers are the same too, for a marked product and an unmarked one with or without a saved $0 price', 'usage DIFFERENT, ready list alike, correction alike/alike => usage alike, ready list alike, correction alike/alike',
    `${before.none.alike} => ${after.none.alike}`);
  same('B18c', 'A correction that only saves a $0 price for a billed quantity of 0 changed nothing', 'false => false', `${before.none.changed} => ${after.none.changed}`);
  same('B19', 'The comparison alone, on invented data the app refuses to make: an always-$0 mark that moved during a correction counts exactly when the bill changed',
    'added to a $0 product false, removed (0 to 10000 cents) false => added to a $0 product false, removed (0 to 10000 cents) true', `${before.mark} => ${after.mark}`);
  same('B20', 'The preview offers the job\'s split only where the save takes it',
    'differs: offered true; matches: field_setup lapsed, offered true, save ok => differs: offered true; matches: field_setup lapsed, offered false, save FIELD_BILLING_SPLIT_SAME', `${before.stale.text} => ${after.stale.text}`);
  same('B20b', 'On a job still in progress the job\'s split is not offered, as the save refuses it',
    'in progress: offered true, save FIELD_USAGE_JOB_NOT_CLOSED => in progress: offered false, save FIELD_USAGE_JOB_NOT_CLOSED', `${before.stale.open} => ${after.stale.open}`);
  same('B21b', 'And together with a changed stock unit', 'UNIT_CHANGED | UNIT_CHANGED => UNIT_CHANGED | UNIT_CHANGED,AMOUNT_NOT_SETTLED', `${before.unit.text} => ${after.unit.text}`);
  same('B23', 'A job whose whole total is $0 says nothing to bill, and asks for no catalog cost; beside a product that bills, the cost is still asked for',
    'COST_MISSING, ready list COST_MISSING, with a paid product COST_MISSING => NOTHING_TO_BILL, ready list NOTHING_TO_BILL, with a paid product COST_MISSING', `${before.cost.text} => ${after.cost.text}`);
  same('B24', 'A price, rate or split choice\'s late retry gets its whole first result, for a price also while another action\'s receipt holds the key; any other use of the key as a choice is refused',
    'rate first result, split first result, other action ok, retry IDEMPOTENCY_CROSS_OP_KEY_REUSE, another choice IDEMPOTENCY_KEY_REUSED, another person IDEMPOTENCY_KEY_REUSED, 1 saved => rate first result, split first result, other action ok, retry first result, another choice IDEMPOTENCY_KEY_REUSED, another person IDEMPOTENCY_KEY_REUSED, 1 saved',
    `${before.choice} => ${after.choice}`);
  same('B21', 'A quantity too large to print is named together with the product\'s price question; an undecided one is still asked once',
    'DECISION_NEEDED,PRICE_PICK_NEEDED[two_job_prices] | PRICE_PICK_NEEDED[two_job_prices] => DECISION_NEEDED,PRICE_PICK_NEEDED[two_job_prices] | PRICE_PICK_NEEDED[two_job_prices],AMOUNT_NOT_SETTLED', `${before.huge.text} => ${after.huge.text}`);
  same('B22', 'The retry key has its own index', 'btree (idempotency_key)', val("SELECT substring(indexdef from 'btree.*') FROM pg_indexes WHERE indexname='field_job_billing_decisions_key_idx';"));
  const helpers = ['_field_job_payer_options(uuid)', '_field_job_bill_basis(uuid)', '_field_job_split_bill(jsonb,uuid)', '_field_job_open_questions(uuid)', '_field_job_total_reasons(jsonb,jsonb)'];
  same('B13', 'No API role may run the new private functions', '0', val(`SELECT count(*) FROM unnest(ARRAY[${helpers.map((h) => `'public.${h}'`).join(',')}]) f(sig), unnest(ARRAY['anon','authenticated','service_role']) r(role)
    WHERE has_function_privilege(r.role, f.sig, 'EXECUTE');`));

  // ---- The smoke chain (container only): not applied yet, then passing ----
  const smokeAfter = smoke();
  same('B16', 'smoke-job-split-one-writer.sql says "not applied" before and passes after, saving nothing', 'SMOKE_PREREQ => SMOKE_PASS_ROLLBACK, 0 rows left',
    `${smokeBefore} => ${smokeAfter}, ${val("SELECT count(*) FROM public.customers WHERE farm_name LIKE '[SMOKE] Split%';")} rows left`);

  // ---- Speed ----
  const timeAfter = timings();
  const show = (t) => `preview ${t.preview}, ready check ${t.ready}, job usage ${t.usage}; the same size still open: ready check ${t.openReady}, job usage ${t.openUsage}; a small job's ready check ${t.small}`;
  say(`TIMING ms, 30 fields, 12 products, 30 differing splits, median of 3, each with ${overhead} of command overhead`);
  say(`TIMING before: ${show(timeBefore)}`); say(`TIMING after: ${show(timeAfter)}`);
  same('B14', 'The 30-split preview is at least twice as fast; the ready check and job usage stay under three seconds, on an open job too', 'true true',
    `${timeAfter.preview * 2 <= timeBefore.preview} ${[timeAfter.ready, timeAfter.usage, timeAfter.openReady, timeAfter.openUsage].every((t) => t < 3000)}`);

  // ---- Undo ----
  return (reversePreview) => {
    undoTop();
    const early = reversePreview();
    // Newest first: the undo waits for any later migration, by its name or by the time it was applied, and for a changed body.
    const undoRefusal = (change, back) => { asFixture(change); const u = runFile(MINE_REVERSE); asFixture(back); return errorOf(u); };
    const chooseDef = Buffer.from(val("SELECT encode(convert_to(pg_get_functiondef('public.choose_field_job_billing(uuid,text,text,uuid,text,text,text,text)'::regprocedure),'UTF8'),'hex');"), 'hex').toString('utf8');
    const waits = [
      ...[['20270504000000', '20270504000000_later'], ['99990101000000', '20270401000000_applied_after']].map(([version, name]) =>
        undoRefusal(`INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('${version}','${name}');`, `DELETE FROM supabase_migrations.schema_migrations WHERE version='${version}';`)),
      undoRefusal(`${chooseDef.replace('Sign in before choosing a price.', 'Sign in first.')};`, `${chooseDef};`),
    ];
    same('B15a', 'The undo is refused while the ledger holds any later migration, by its name or by when it was applied, or when one of these bodies is not the one this file wrote',
      '20270504000000_later | 20270401000000_applied_after | choose_field_job_billing',
      `${waits.slice(0, 2).map((w) => w.match(/later migrations are applied: (\S+)\. Undo/)?.[1] ?? w).join(' | ')} | ${/not the body 20270503020000 wrote: public\.choose_field_job_billing/.test(waits[2]) ? 'choose_field_job_billing' : waits[2]}`);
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
    // Applied again after its undo, then undone once more for the preview's own undo.
    const reapplied = errorOf(applyMine()); const readyNow = `${ready(nothing.J)}`; const undone = errorOf(runFile(MINE_REVERSE));
    same('B17', 'It can be applied again after its undo, and undone again', 'applied NOTHING_TO_BILL applied', `${reapplied} ${readyNow} ${undone}`);
    same('B18', 'With staging\'s 20270502230000 and another branch\'s 20270503010000 in the ledger, this file applies and is undone all the same, and leaves their rows', 'applied applied, 2 rows',
      `${reapplied} ${undone}, ${val(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name IN (${EARLIER.map((name) => `'${name}'`).join(',')});`)} rows`);
  };
}

// Staging's own migration with this file's first number, and one another branch holds: earlier than this file, so in nobody's way.
const EARLIER = ['20270502230000_quote_price_lookup', '20270503010000_on_another_branch'];
const freshDatabase = () => { prepareDatabase(); psql(EARLIER.map((name) => `INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('${name.slice(0, 14)}','${name}');`).join(' ')); };
if (PASSES.includes('1')) { freshDatabase(); await passOne(); }
if (PASSES.includes('2')) { freshDatabase(); await passTwo(); }
assert.ok(CASES.length > 0, 'no case ran');
const failed = CASES.filter((c) => !c.pass);
say(failed.length ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.number).join(', ')}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${MINE_HASH}`);
mkdirSync(PROOF_DIR, { recursive: true });
writeFileSync(path.join(PROOF_DIR, 'cases.json'), `${JSON.stringify({ candidate: MINE, sha256: MINE_HASH, cases: CASES }, null, 2)}\n`);
writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`);
process.exitCode = failed.length ? 1 : 0;
