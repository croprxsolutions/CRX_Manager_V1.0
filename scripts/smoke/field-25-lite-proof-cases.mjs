/**
 * Cases for prove-field-25-lite-real-schema.mjs (run through that file, never alone).
 * Every fixture is invented. Numbers follow docs/plans/2026-12-21-field-25-lite-CONTRACT.md section 4.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export async function prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, afterApply = () => {}, beforeReverse = () => {} }) {
  const { attempt, applyAsOneMessage, docker, id, NAME, psql, scalar, USERS } = H;
  const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
  let seq = 0x5000;
  const nid = () => id((seq++).toString(16));
  const MAIN = 'Main Warehouse';
  const APP = USERS.applicator;
  const ADMIN = USERS.admin;
  const REP = USERS.rep;
  const DAY = '2026-11-20';
  const at = (day = DAY, hour = '09') => `${day}T${hour}:00:00-06:00`;

  function caseResult(number, name, expected, observed, pass) {
    CASES.push({ number, name, expected: String(expected), observed: String(observed), pass: Boolean(pass) });
    say(`CASE ${String(number).padEnd(4)} ${pass ? 'PASS' : 'FAIL'} | ${name} | expected=${expected} | observed=${observed}`);
  }
  const asUser = (statement) => `SET LOCAL ROLE authenticated; ${statement} RESET ROLE;`;
  function rpc(actor, expression, { commit = true } = {}) {
    return attempt(actor, `${asUser(`SELECT ${expression} INTO r;`)} v:=r::text;`, { commit });
  }
  function okJson(raw, label) {
    assert.ok(raw.startsWith('ok|'), `${label}: ${raw}`);
    return JSON.parse(raw.slice(3));
  }
  const call = (actor, expression, label) => okJson(rpc(actor, expression), label);
  const refused = (raw, code) => !raw.startsWith('ok|') && raw.includes(code);
  function attemptAnon(statement) {
    return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], {
      input: `BEGIN; SELECT set_config('request.jwt.claims','{"role":"anon"}',true); SET LOCAL ROLE anon; ${statement}; ROLLBACK;`, allowFailure: true,
    });
  }
  const val = (sql) => scalar(sql);

  // ---------------------------------------------------------------------------------------------------------------
  // Candidate apply (one message, as the live apply sends it).
  // ---------------------------------------------------------------------------------------------------------------
  // Sol r1 LOW: apply the exact text that was hashed, from a private copy, not the file reopened by name.
  const hashedCopy = path.join(mkdtempSync(path.join(tmpdir(), 'f25-')), CANDIDATE);
  writeFileSync(hashedCopy, SQL);
  const applied = applyAsOneMessage(hashedCopy, { allowFailure: true });
  assert.equal(applied.status, 0, `candidate apply failed:\n${applied.stdout}\n${applied.stderr}`);
  say(`CANDIDATE_APPLY_OK ${CANDIDATE} sha256=${HASH}`);
  const reapply = applyAsOneMessage(hashedCopy, { allowFailure: true });
  caseResult('0a', 'a second apply is refused by the preflight and changes nothing',
    'FIELD_25_PREFLIGHT already applied', (reapply.stderr.match(/FIELD_25_PREFLIGHT[^\n]*/) ?? ['applied?'])[0],
    reapply.status !== 0 && reapply.stderr.includes('already applied'));
  afterApply();

  // ---------------------------------------------------------------------------------------------------------------
  // Fixtures.
  // ---------------------------------------------------------------------------------------------------------------
  const CUSTOMER = nid();
  const INACTIVE_ADMIN = nid();
  const DENIED_REP = nid();
  const REP2 = nid();
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
      ('${INACTIVE_ADMIN}','f25-inactive@example.invalid','{"full_name":"[F25] Inactive Admin","role":"admin"}'::jsonb),
      ('${DENIED_REP}','f25-denied@example.invalid','{"full_name":"[F25] Jobs Denied Rep","role":"sales_rep"}'::jsonb),
      ('${REP2}','f25-rep2@example.invalid','{"full_name":"[F25] Rep Two","role":"sales_rep"}'::jsonb);
    BEGIN; SET LOCAL session_replication_role=replica;
      UPDATE public.profiles SET is_active=false WHERE id='${INACTIVE_ADMIN}';
      UPDATE public.profiles SET denied_pages=ARRAY['jobs'] WHERE id='${DENIED_REP}';
      INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${CUSTOMER}','[F25] Proof Farm',true,1);
    COMMIT;
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
  // The one grower-supplied source vendor (a unique index allows only one).
  const VENDOR_CS = val(`SELECT id::text FROM public.vendors WHERE is_customer_source LIMIT 1;`);
  assert.ok(VENDOR_CS, 'the grower-supplied source vendor exists');
  assert.equal(val(`SELECT setting_value FROM public.app_settings WHERE setting_key='field_batch_stock_enabled';`), 'true');

  function mkProduct({ form = 'liquid', inv = 'Gal', rateUnit = 'gal', price = 12.5, max = null, maxUnit = null } = {}) {
    const p = nid();
    psql(`BEGIN; SET LOCAL session_replication_role=replica;
      INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,
        tier3_price,is_active,is_rup,epa_registration,max_label_rate,max_label_rate_unit)
      VALUES ('${p}',${q(`[F25] Product ${p.slice(-4)}`)},'${form}','${inv}','${inv}','${rateUnit}',5,${price},${price},${price},true,false,
        ${q(`EPA-${p.slice(-4)}`)},${max ?? 'NULL'},${maxUnit ? q(maxUnit) : 'NULL'});
      COMMIT;
      INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
        VALUES ('${p}','${MAIN}',1000,0,0) ON CONFLICT(product_id,location) DO UPDATE SET quantity_available=1000;`);
    return p;
  }
  function mkVehicle() {
    const v = nid();
    psql(`INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${v}',${q(`[F25] Rig ${v.slice(-4)}`)},'ground','active');`);
    return v;
  }
  let jobNo = 1;
  // recipe: [{ product, rate, unit='gal', price=1250, cs=false }]
  function mkJob({ fields, recipe, carrier = 10, vehicle, createdBy = ADMIN }) {
    const job = nid();
    const fieldIds = fields.map(() => nid());
    const lines = recipe.map(() => nid());
    psql(`BEGIN; SET LOCAL session_replication_role=replica;
      INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES
        ${fields.map((a, i) => `('${fieldIds[i]}','${CUSTOMER}',${q(`[F25] Field ${fieldIds[i].slice(-4)}`)},${a},true,'IA')`).join(',')};
      COMMIT;
      INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
        VALUES ('${job}',${q(`F25-${String(jobNo++).padStart(3, '0')}`)},'${CUSTOMER}','${DAY}','scheduled','${APP}','${vehicle}',
          ${fields.reduce((s, a) => s + a, 0)},${carrier},'${createdBy}',2026);
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES
        ${fields.map((a, i) => `('${job}','${fieldIds[i]}',${a},${i})`).join(',')};
      ${recipe.length ? `INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,source_vendor_id,
          cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse) VALUES
        ${recipe.map((r, i) => `('${lines[i]}','${job}','${r.product}',1,'${r.unit ?? 'gal'}',${r.rate},'${r.unit ?? 'gal'}',${r.cs ? 'true' : 'false'},
          ${r.cs ? `'${VENDOR_CS}'` : 'NULL'},500,${r.cs ? 'NULL' : (r.price ?? 1250)},${i},'${MAIN}')`).join(',')};` : ''}`);
    assert.equal(val(`SELECT stock_path FROM public.jobs WHERE id='${job}';`), 'batch');
    return { job, fields: fieldIds, lines };
  }
  // inputs: [{ product, amount, unit='gal', job, line }]
  function confirm(load, { vehicle, jobs, inputs, finished, water = 0, leftover = 0, disposition = 'ran_dry', actor = ADMIN }) {
    const body = inputs.map((x) => ({ product_id: x.product, amount: x.amount, unit: x.unit ?? 'gal', job_id: x.job,
      ...(x.line ? { job_chemical_id: x.line } : {}) }));
    return call(actor, `public.confirm_field_load('${load}'::uuid,'${vehicle}'::uuid,'[UNDO] Applicator',${finished},${water},
      ${leftover === null ? 'NULL' : leftover},${disposition === null ? 'NULL' : q(disposition)},ARRAY[${jobs.map((j) => `'${j}'::uuid`).join(',')}],
      ${q(JSON.stringify(body))}::jsonb,${q(`confirm-${load}`)})`, `confirm ${load}`);
  }
  const revision = (load) => val(`SELECT current_revision_id::text FROM public.field_loads WHERE id='${load}';`);
  function payload(field, acres, segments, { day = DAY, hour = '09', notes = null } = {}) {
    return { applicator_id: APP, vehicle_id: val(`SELECT vehicle_id::text FROM public.field_loads WHERE id='${segments[0][0]}';`), start_at: at(day, hour), end_at: at(day, hour), field_id: field, extra_field_note: null,
      applied_acres: acres, notes, crew_member_ids: [], acres_left: null, resume_note: null, rup_values: [], start_weather: null, end_weather: null,
      segments: segments.map(([load, a]) => ({ load_id: load, sprayed_revision_id: revision(load), observed_revision_id: revision(load), applied_acres: a })) };
  }
  const saveExpr = (job, body, key, recordId = null) => `public.save_field_work_pass('${job}'::uuid,${q(JSON.stringify(body))}::jsonb,
    ${recordId ? `'${recordId}'::uuid` : 'NULL'},${recordId ? `(SELECT entry_version FROM public.job_applied_records WHERE id='${recordId}')` : 'NULL'},NULL,${q(key)})`;
  function pass(job, field, acres, segments, opts = {}) {
    const body = payload(field, acres, segments, opts);
    const r = call(opts.actor ?? APP, saveExpr(job, body, `pass-${nid()}`), `pass ${job}`);
    return r.record_id;
  }
  function editPassRaw(actor, job, record, field, acres, segments, opts = {}) {
    const body = payload(field, acres, segments, opts);
    return rpc(actor, saveExpr(job, body, `edit-${nid()}`, record));
  }
  const close = (job, actor = ADMIN) => call(actor, `public.close_field_job('${job}'::uuid,${q(`close-${job}`)})`, `close ${job}`);
  const usage = (job, actor = ADMIN) => call(actor, `public.get_field_job_usage('${job}'::uuid)`, `usage ${job}`);
  const ready = (job, actor = ADMIN) => call(actor, `public.field_job_billing_ready('${job}'::uuid)`, `ready ${job}`);
  const line = (u, product, cs = false) => u.products.find((p) => p.product_id === product && p.customer_supplied === cs);
  const codes = (reasons) => reasons.map((r) => r.code).join(',') || '(ready)';
  const decideExpr = (job, product, choice, state, quantity = null, reason = null, key = `decide-${nid()}`) =>
    `public.decide_field_job_product('${job}'::uuid,'${product}'::uuid,${q(choice)},${state === null ? 'NULL' : q(state)},
      ${quantity === null ? 'NULL' : quantity},${reason === null ? 'NULL' : q(reason)},${q(key)})`;
  const startExpr = (job, reason = 'proof correction', key = `start-${nid()}`) => `public.start_field_job_correction('${job}'::uuid,${q(reason)},${q(key)})`;
  const finishExpr = (job, correction, key = `finish-${nid()}`) => `public.finish_field_job_correction('${job}'::uuid,'${correction}'::uuid,${q(key)})`;
  const correctExpr = (load, inputs, key = `correct-${nid()}`) => `public.correct_field_load('${load}'::uuid,'${revision(load)}'::uuid,'proof tank fix',
    ${q(JSON.stringify(inputs.map((x) => ({ product_id: x.product, amount: x.amount, unit: x.unit ?? 'gal', job_id: x.job, ...(x.line ? { job_chemical_id: x.line } : {}) }))))}::jsonb,${q(key)})`;
  // Corrects a closed job's sprayed tank to no product. With 20270505070000 on top the fix itself is refused, so there the
  // tank is corrected to 1 and that revision emptied as a fixture: Finish keeps its own check.
  function emptyTank(load, input) {
    const raw = rpc(ADMIN, correctExpr(load, [input]));
    if (raw.includes('FIELD_LOAD_CORRECTION_EMPTY')) {
      call(ADMIN, correctExpr(load, [{ ...input, amount: 1 }]), 'tank to 1');
      psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.field_load_inputs SET input_amount=0,stock_amount=0 WHERE revision_id='${revision(load)}'; COMMIT;`);
    } else assert.ok(raw.startsWith('ok|'), `empty tank: ${raw}`);
  }
  const near = (a, b, eps = 1e-12) => a !== null && Math.abs(Number(a) - b) < eps;
  const inv = (product) => val(`SELECT quantity_available::text FROM public.inventory WHERE product_id='${product}' AND location='${MAIN}';`);
  const holds = (job) => val(`SELECT COALESCE(string_agg(product_id::text||':'||quantity::text, ',' ORDER BY product_id),'none')
    FROM public.inventory_holds WHERE source_id='${job}' AND hold_type='job';`);
  const jobState = (job) => val(`SELECT status||'|'||COALESCE(completed_at::text,'-')||'|'||COALESCE(field_ended_unsprayed_at::text,'-') FROM public.jobs WHERE id='${job}';`);
  const record = (pass) => val(`SELECT id::text||'|'||record_number||'|'||total_acres::text FROM public.application_records WHERE job_applied_record_id='${pass}';`);
  function addLot(pass, product, lot) {
    psql(`INSERT INTO public.application_record_lots(application_record_id,product_id,lot_number,quantity_from_lot,unit)
      SELECT ar.id,'${product}',${q(lot)},1,'gal' FROM public.application_records ar WHERE ar.job_applied_record_id='${pass}';`);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 1 + 8. C1: one tank across three fields; per-field actuals add up exactly to the job.
  // ---------------------------------------------------------------------------------------------------------------
  const P1 = mkProduct();
  const V1 = mkVehicle();
  const J1 = mkJob({ fields: [49, 110, 69], recipe: [{ product: P1, rate: 32, unit: 'fl oz', price: 4137 }], vehicle: V1 });
  const L1 = nid();
  confirm(L1, { vehicle: V1, jobs: [J1.job], inputs: [{ product: P1, amount: 58, job: J1.job, line: J1.lines[0] }], finished: 2400 });
  pass(J1.job, J1.fields[0], 49, [[L1, 49]]);
  pass(J1.job, J1.fields[1], 110, [[L1, 110]]);
  pass(J1.job, J1.fields[2], 69, [[L1, 69]]);
  close(J1.job);
  const u1 = usage(J1.job);
  const l1 = line(u1, P1);
  const r1 = ready(J1.job);
  const f1 = u1.fields.filter((f) => f.product_id === P1).map((f) => Number(f.actual).toFixed(4)).sort().join('/');
  caseResult(1, 'C1: one 58 gal tank over 49/110/69 ac, planned 57 (32 fl oz/ac)',
    'planned 57, actual 58, not flagged, billable 57, ready; fields 12.4649/17.5526/27.9825',
    `planned ${l1.planned}, actual ${Number(l1.actual).toFixed(12)}, flagged ${l1.flagged}, billable ${l1.billable}, ${codes(r1.reasons)}; fields ${f1}`,
    Number(l1.planned) === 57 && near(l1.actual, 58) && !l1.flagged && Number(l1.billable) === 57 && r1.ready
      && f1 === '12.4649/17.5526/27.9825');
  const sumExact = val(`SELECT (SELECT sum(actual) FROM public._field_job_usage_detail('${J1.job}'))
    = (SELECT actual FROM public._field_job_usage_lines('${J1.job}') WHERE product_id='${P1}');`);
  caseResult(8, 'C9: per-field actuals add up exactly to the job actual', 't', sumExact, sumExact === 't');

  // ---------------------------------------------------------------------------------------------------------------
  // 2. C2: shared tank split by acres, carried leftover follows to the next tank.
  // ---------------------------------------------------------------------------------------------------------------
  const P2 = mkProduct();
  const V2 = mkVehicle();
  const J2a = mkJob({ fields: [60], recipe: [{ product: P2, rate: 0.25 }], carrier: 15, vehicle: V2 });
  const J2b = mkJob({ fields: [90, 140], recipe: [{ product: P2, rate: 0.25 }], carrier: 15, vehicle: V2 });
  const L2a = nid(); const L2b = nid();
  confirm(L2a, { vehicle: V2, jobs: [J2a.job, J2b.job], inputs: [{ product: P2, amount: 40, job: J2a.job, line: J2a.lines[0] }],
    finished: 2400, leftover: 150, disposition: 'carried' });
  confirm(L2b, { vehicle: V2, jobs: [J2b.job], inputs: [{ product: P2, amount: 35, job: J2b.job, line: J2b.lines[0] }], finished: 2000 });
  pass(J2a.job, J2a.fields[0], 60, [[L2a, 60]]);
  pass(J2b.job, J2b.fields[0], 90, [[L2a, 90]]);
  pass(J2b.job, J2b.fields[1], 140, [[L2b, 140]]);
  close(J2a.job);
  const sharedOpen = usage(J2a.job).flags.some((f) => f.code === 'SHARED_TANK_OPEN');
  close(J2b.job);
  const a2 = line(usage(J2a.job), P2).actual;
  const b2 = line(usage(J2b.job), P2).actual;
  const sharedAfter = usage(J2a.job).flags.some((f) => f.code === 'SHARED_TANK_OPEN');
  caseResult(2, 'C2: 40 gal tank shared 60/90 ac with 150 of 2,400 gal carried; 35 gal second tank job 2 only',
    'job 1 = 15, job 2 = 60 (22.5 + 37.5), total 75; shared-tank flag only while job 2 open',
    `job 1 = ${a2}, job 2 = ${b2}, total ${Number(a2) + Number(b2)}; flag open ${sharedOpen}, after ${sharedAfter}`,
    Number(a2) === 15 && Number(b2) === 60 && sharedOpen && !sharedAfter);

  // ---------------------------------------------------------------------------------------------------------------
  // 3 + 4 + 12 + 22. Over-dump decision, stale on a shared tank, refusals, retries and a concurrent decision.
  // ---------------------------------------------------------------------------------------------------------------
  const P3 = mkProduct();
  const V3 = mkVehicle();
  const J3 = mkJob({ fields: [10], recipe: [{ product: P3, rate: 1 }], vehicle: V3 });
  const J3b = mkJob({ fields: [10], recipe: [{ product: P3, rate: 1 }], vehicle: V3 });
  const L3 = nid();
  confirm(L3, { vehicle: V3, jobs: [J3.job, J3b.job], inputs: [{ product: P3, amount: 11, job: J3.job, line: J3.lines[0] }], finished: 1000 });
  pass(J3.job, J3.fields[0], 10, [[L3, 10]]);
  const openDecide = rpc(REP, decideExpr(J3.job, P3, 'actual', 'x'));
  close(J3.job);
  let u3 = usage(J3.job); let l3 = line(u3, P3);
  const before3 = codes(ready(J3.job).reasons);
  const state3 = l3.state;
  const d3 = call(REP, decideExpr(J3.job, P3, 'actual', state3), 'decide actual');
  u3 = usage(J3.job); l3 = line(u3, P3);
  const after3 = codes(ready(J3.job).reasons);
  const billableDecided = l3.billable;
  pass(J3b.job, J3b.fields[0], 10, [[L3, 10]]);
  u3 = usage(J3.job); l3 = line(u3, P3);
  const stale3 = codes(ready(J3.job).reasons);
  caseResult(3, 'Over-dump 10%: decide actual; a later pass on the shared tank by another job makes it stale',
    'flagged off_plan, DECISION_NEEDED; decided billable 11, ready; after the other job sprays: actual 5.5, decision not current, billable none, DECISION_NEEDED',
    `flag ${l3.flag_reason}; before ${before3}; decided ${d3.choice} ${d3.quantity} -> billable ${billableDecided}, ${after3}; after: actual ${l3.actual}, current ${l3.decision.current}, billable ${l3.billable}, ${stale3}`,
    l3.flag_reason === 'off_plan' && before3 === 'DECISION_NEEDED' && Number(billableDecided) === 11 && after3 === '(ready)'
      && Number(l3.actual) === 5.5 && l3.decision.current === false && l3.billable === null && stale3 === 'DECISION_NEEDED');

  const stateNow = l3.state;
  const r4 = {
    stale: rpc(REP, decideExpr(J3.job, P3, 'actual', state3)),
    typedNoReason: rpc(REP, decideExpr(J3.job, P3, 'typed', stateNow, 7.5)),
    plannedWithQty: rpc(REP, decideExpr(J3.job, P3, 'planned', stateNow, 10)),
    fiveDecimals: rpc(REP, decideExpr(J3.job, P3, 'typed', stateNow, 7.12345, 'too precise')),
    negative: rpc(REP, decideExpr(J3.job, P3, 'typed', stateNow, -1, 'negative')),
    unflagged: rpc(REP, decideExpr(J1.job, P1, 'planned', line(u1, P1).state)),
    openJob: openDecide,
  };
  const r4ok = refused(r4.stale, 'FIELD_USAGE_CHANGED') && refused(r4.typedNoReason, 'FIELD_USAGE_REASON_REQUIRED')
    && refused(r4.plannedWithQty, 'FIELD_USAGE_QUANTITY_INVALID') && refused(r4.fiveDecimals, 'FIELD_USAGE_QUANTITY_INVALID')
    && refused(r4.negative, 'FIELD_USAGE_QUANTITY_INVALID') && refused(r4.unflagged, 'FIELD_USAGE_NOT_FLAGGED')
    && refused(r4.openJob, 'FIELD_USAGE_JOB_NOT_CLOSED');
  caseResult(4, 'Decision refusals: stale state, typed without reason, quantity on planned, 5 decimals, negative, unflagged, open job',
    'CHANGED / REASON_REQUIRED / QUANTITY_INVALID x3 / NOT_FLAGGED / JOB_NOT_CLOSED',
    Object.entries(r4).map(([k, v]) => `${k}:${v.split(':')[0].split('|').at(-1)}`).join(' '), r4ok);

  // 12. Retries: same key same body -> same row; different body -> refused; after the shared receipt is gone too.
  const KEY = `decide-retry-${nid()}`;
  const t1 = call(REP, decideExpr(J3.job, P3, 'typed', stateNow, 7.5, 'agronomist count', KEY), 'typed');
  const t2 = call(REP, decideExpr(J3.job, P3, 'typed', stateNow, 7.5, 'agronomist count', KEY), 'typed retry');
  const tDiff = rpc(REP, decideExpr(J3.job, P3, 'typed', stateNow, 8, 'agronomist count', KEY));
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key=${q(KEY)};`);
  const t3 = call(REP, decideExpr(J3.job, P3, 'typed', stateNow, 7.5, 'agronomist count', KEY), 'typed retry after expiry');
  const tDiffLate = rpc(REP, decideExpr(J3.job, P3, 'typed', line(usage(J3.job), P3).state, 8, 'agronomist count', KEY));
  const rows12 = val(`SELECT count(*) FROM public.field_job_billing_decisions WHERE idempotency_key=${q(KEY)};`);
  const billable12 = line(usage(J3.job), P3).billable;
  caseResult('12a', 'Decision retries: same key returns the first row, before and after the shared receipt expires; a different body is refused',
    'one row, same id x3, different body refused (receipt and kept key), billable 7.5',
    `rows ${rows12}, ids ${new Set([t1.decision_id, t2.decision_id, t3.decision_id]).size} distinct, diff ${tDiff.split(':')[0].split('|').at(-1)} / ${tDiffLate.split(':')[0].split('|').at(-1)}, billable ${billable12}`,
    rows12 === '1' && t1.decision_id === t2.decision_id && t2.decision_id === t3.decision_id && !tDiff.startsWith('ok|')
      && refused(tDiffLate, 'IDEMPOTENCY_KEY_REUSED') && Number(billable12) === 7.5);

  // 22. Two offices decide the same product at once on the same shown state: one wins, the other is told it changed.
  const st22 = line(usage(J3.job), P3).state;
  const race22 = await raceInOrder(
    `SELECT ${decideExpr(J3.job, P3, 'planned', st22)} INTO r;`, REP,
    `SELECT ${decideExpr(J3.job, P3, 'actual', st22)} INTO r;`, ADMIN, 'decide');
  const n22 = raceNotices(race22.results);
  caseResult(22, 'Concurrent decisions on the same shown state', 'first ok, second waited then FIELD_USAGE_CHANGED',
    `${n22[0].slice(0, 40)} / waited ${race22.secondWaitedForLock} / ${n22[1].slice(0, 60)}`,
    n22[0].startsWith('ok|') && race22.secondWaitedForLock && n22[1].includes('FIELD_USAGE_CHANGED'));

  // ---------------------------------------------------------------------------------------------------------------
  // 5. Substitute: recipe X not used, Y used instead -> both flagged.
  // ---------------------------------------------------------------------------------------------------------------
  const P5x = mkProduct(); const P5y = mkProduct();
  const V5 = mkVehicle();
  const J5 = mkJob({ fields: [10], recipe: [{ product: P5x, rate: 1 }], vehicle: V5 });
  const L5 = nid();
  confirm(L5, { vehicle: V5, jobs: [J5.job], inputs: [{ product: P5y, amount: 10, job: J5.job }], finished: 100 });
  pass(J5.job, J5.fields[0], 10, [[L5, 10]]);
  close(J5.job);
  const u5 = usage(J5.job);
  const x5 = line(u5, P5x); const y5 = line(u5, P5y);
  const r5 = codes(ready(J5.job).reasons);
  caseResult(5, 'Substitute: recipe X planned 10 actual 0, Y planned 0 actual 10',
    'X off_plan, Y not_planned, both DECISION_NEEDED',
    `X ${x5.planned}/${x5.actual} ${x5.flag_reason}; Y ${y5.planned}/${y5.actual} ${y5.flag_reason}; ${r5}`,
    x5.flag_reason === 'off_plan' && y5.flag_reason === 'not_planned' && r5 === 'DECISION_NEEDED,DECISION_NEEDED');

  // ---------------------------------------------------------------------------------------------------------------
  // 6. $0 product: blocks billing until confirmed; Customer-supplied never; confirmation bound to the quantity.
  // ---------------------------------------------------------------------------------------------------------------
  // List price $0 as well: from 20270504080000 on, a blank or $0 job price bills the list price.
  // A paid product too: from 20270505030000 on, a job whose whole total is $0 has nothing to bill.
  const P6 = mkProduct({ price: 0 }); const P6cs = mkProduct(); const P6paid = mkProduct();
  const officePrices = val("SELECT to_regclass('public.field_job_billing_choices') IS NOT NULL;") === 't';
  const V6 = mkVehicle();
  const J6 = mkJob({ fields: [10], recipe: [{ product: P6, rate: 1, price: 0 }, { product: P6cs, rate: 0.5, cs: true }, { product: P6paid, rate: 1 }], vehicle: V6 });
  const L6 = nid();
  confirm(L6, { vehicle: V6, jobs: [J6.job], finished: 100, inputs: [
    { product: P6, amount: 10, job: J6.job, line: J6.lines[0] }, { product: P6cs, amount: 5, job: J6.job, line: J6.lines[1] },
    { product: P6paid, amount: 10, job: J6.job, line: J6.lines[2] }] });
  const pass6 = pass(J6.job, J6.fields[0], 10, [[L6, 10]]);
  close(J6.job);
  const before6 = codes(ready(J6.job).reasons);
  const csLine = line(usage(J6.job), P6cs, true);
  const st6 = line(usage(J6.job), P6).state;
  const noReason6 = rpc(REP, `public.confirm_field_job_zero_price('${J6.job}'::uuid,'${P6}'::uuid,${q(st6)},NULL,'z-${nid()}')`);
  const csConfirm = rpc(REP, `public.confirm_field_job_zero_price('${J6.job}'::uuid,'${P6cs}'::uuid,${q(csLine.state)},'grower','z-${nid()}')`);
  const staleZero = rpc(REP, `public.confirm_field_job_zero_price('${J6.job}'::uuid,'${P6}'::uuid,'stale-state','promo','z-${nid()}')`);
  const z6 = call(REP, `public.confirm_field_job_zero_price('${J6.job}'::uuid,'${P6}'::uuid,${q(st6)},'promo product','z6-key')`, 'zero');
  const after6 = codes(ready(J6.job).reasons);
  // 6b. Only the latest confirmation counts: a newer one for another quantity brings the block back (Sol r1).
  // From 20270504080000 on, a confirmed $0 is an office price pick, kept in that migration's own table.
  psql(officePrices
    ? `INSERT INTO public.field_job_billing_choices(job_id,kind,product_id,choice,value_cents,source,customer_id,price_day,stock_unit,quantity,reason,decided_by,idempotency_key,request_fingerprint)
      SELECT job_id,kind,product_id,choice,value_cents,source,customer_id,price_day,stock_unit,20,'newer quantity',decided_by,'z6-newer','fp' FROM public.field_job_billing_choices WHERE id='${z6.decision_id}';`
    : `INSERT INTO public.field_job_billing_decisions(job_id,product_id,kind,quantity,unit,reason,decided_by,idempotency_key,request_fingerprint)
      VALUES ('${J6.job}','${P6}','zero_price',20,'gal','newer quantity','${REP}','z6-newer','fp');`);
  const newer6 = codes(ready(J6.job).reasons);
  call(REP, `public.confirm_field_job_zero_price('${J6.job}'::uuid,'${P6}'::uuid,${q(line(usage(J6.job), P6).state)},'promo product again','z6-again')`, 'zero again');
  const again6 = codes(ready(J6.job).reasons);
  caseResult('6b', 'Zero price: a stale screen is refused; only the latest confirmation counts',
    'FIELD_USAGE_CHANGED; newer 20 -> ZERO_PRICE; reconfirmed 10 -> ready',
    `${staleZero.split(':')[0].split('|').at(-1)}; newer -> ${newer6}; again -> ${again6}`,
    refused(staleZero, 'FIELD_USAGE_CHANGED') && newer6.includes('ZERO_PRICE') && again6 === '(ready)');
  caseResult(6, '$0 product blocks billing until the office confirms; a Customer-supplied product never',
    'ZERO_PRICE; reason required; cs refused; confirmed at 10 -> ready; cs billable 0',
    `${before6}; ${noReason6.split(':')[0].split('|').at(-1)}; cs ${csConfirm.split(':')[0].split('|').at(-1)}; confirmed ${z6.quantity} -> ${after6}; cs billable ${csLine.billable}, flagged ${csLine.flagged}`,
    before6 === 'ZERO_PRICE' && refused(noReason6, 'FIELD_USAGE_REASON_REQUIRED') && refused(csConfirm, 'FIELD_USAGE_PRICE_NOT_ZERO')
      && Number(z6.quantity) === 10 && after6 === '(ready)' && Number(csLine.billable) === 0 && csLine.flagged === false);

  // ---------------------------------------------------------------------------------------------------------------
  // 7. Label maximum per tank segment: a warning with an optional note (Mason, 2026-12-21, option B).
  // ---------------------------------------------------------------------------------------------------------------
  const P7 = mkProduct({ max: 1, maxUnit: 'gal' });
  const P7n = mkProduct({ max: 1, maxUnit: 'lb' });
  const V7 = mkVehicle();
  const J7 = mkJob({ fields: [20], recipe: [{ product: P7, rate: 1 }], vehicle: V7 });
  const L7a = nid(); const L7b = nid();
  confirm(L7a, { vehicle: V7, jobs: [J7.job], finished: 100, inputs: [
    { product: P7, amount: 5, job: J7.job, line: J7.lines[0] }, { product: P7n, amount: 1, job: J7.job }] });
  confirm(L7b, { vehicle: V7, jobs: [J7.job], finished: 100, inputs: [{ product: P7, amount: 15, job: J7.job, line: J7.lines[0] }] });
  pass(J7.job, J7.fields[0], 20, [[L7a, 10], [L7b, 10]]);
  const close7 = rpc(ADMIN, `public.close_field_job('${J7.job}'::uuid,'close7-a')`, { commit: false });
  const noteState = (job, product) => usage(job).label_over.find((x) => x.product_id === product)?.state ?? 'none';
  const state7 = noteState(J7.job, P7);
  const wrongNote = rpc(REP, `public.save_field_job_label_note('${J7.job}'::uuid,'${P7n}'::uuid,'none','not the over product','note7-wrong')`);
  const cov7a = usage(J7.job).label_over.map((x) => String(x.covered)).join(',');
  const note7 = call(REP, `public.save_field_job_label_note('${J7.job}'::uuid,'${P7}'::uuid,'${state7}','agronomist approved high-pressure section','note7')`, 'note');
  const note7again = call(REP, `public.save_field_job_label_note('${J7.job}'::uuid,'${P7}'::uuid,'${state7}','agronomist approved high-pressure section','note7')`, 'note retry');
  const cov7b = usage(J7.job).label_over.map((x) => String(x.covered)).join(',');
  close(J7.job);
  const unchecked7 = usage(J7.job).label_unchecked.map((x) => (x.product_id === P7n ? 'P7n' : '?')).join(',');
  const flags7 = usage(J7.job).flags.filter((f) => f.code.startsWith('LABEL')).map((f) => `${f.code}:${f.product_id === P7 ? 'P7' : 'P7n'}`).sort().join(',');
  const notes7 = val(`SELECT count(*) FROM public.field_job_label_notes WHERE job_id='${J7.job}';`);
  caseResult(7, 'Label (warning only): average 1.0 gal/ac but one tank at 1.5 gal/ac over a 1 gal/ac maximum shows; a note is optional',
    'close without a note would succeed; a note for a product not over refused NOT_OVER; covered false then true after the P7 note (retry adds no row); flags LABEL_RATE_OVER P7, NOT_COMPARABLE P7n; the uncheckable pass listed (P7n)',
    `close ${close7.slice(0, 2)} / ${wrongNote.split(':')[0].split('|').at(-1)} / covered ${cov7a} -> ${cov7b} / note ${note7.label_note_id === note7again.label_note_id ? 'same id' : 'new id'}, ${notes7} notes; ${flags7}`,
    close7.startsWith('ok|') && refused(wrongNote, 'FIELD_LABEL_NOTE_NOT_OVER') && cov7a === 'false' && cov7b === 'true'
      && note7.label_note_id === note7again.label_note_id && notes7 === '1'
      && flags7 === 'LABEL_RATE_NOT_COMPARABLE:P7n,LABEL_RATE_OVER:P7' && unchecked7 === 'P7n');

  // 48. The label maximum is the one the job kept when it was sprayed; a product not on the recipe (nothing kept) uses its own.
  const P48 = mkProduct({ max: 1, maxUnit: 'gal' }); // over when sprayed; the catalog maximum is raised later
  const P48low = mkProduct({ max: 5, maxUnit: 'gal' }); // fine when sprayed; the catalog maximum is lowered later
  const P48none = mkProduct(); // no maximum when sprayed; the catalog gains one later
  const P48sub = mkProduct({ max: 1, maxUnit: 'gal' }); // mixed in without being on the recipe
  const V48 = mkVehicle();
  const J48 = mkJob({ fields: [10], recipe: [P48, P48low, P48none].map((product) => ({ product, rate: 1.5 })), vehicle: V48 });
  const L48 = nid();
  confirm(L48, { vehicle: V48, jobs: [J48.job], finished: 100, inputs: [...[P48, P48low, P48none].map((product, i) => ({ product, amount: 15, job: J48.job, line: J48.lines[i] })),
    { product: P48sub, amount: 15, job: J48.job }] });
  pass(J48.job, J48.fields[0], 10, [[L48, 10]]);
  call(REP, `public.save_field_job_label_note('${J48.job}'::uuid,'${P48}'::uuid,'${noteState(J48.job, P48)}','reviewed','note48')`, 'note 48');
  close(J48.job);
  const names48 = { [P48]: 'raised', [P48low]: 'lowered', [P48none]: 'gained', [P48sub]: 'off-recipe' };
  const over48 = () => usage(J48.job).label_over.map((x) => `${names48[x.product_id]}:max ${Number(x.max_rate)} ${x.max_rate_unit}:${x.covered}`).sort().join(',') || 'none';
  const before48 = over48();
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.products SET max_label_rate=5,max_label_rate_unit='qt' WHERE id='${P48}';
    UPDATE public.products SET max_label_rate=1,max_label_rate_unit='gal' WHERE id IN ('${P48low}','${P48none}');
    UPDATE public.products SET max_label_rate=5 WHERE id='${P48sub}'; COMMIT;`);
  const after48 = over48();
  const cover48 = val(`SELECT (covers->0->>'max_rate')::numeric::float8||' '||(covers->0->>'max_rate_unit') FROM public.field_job_label_notes WHERE job_id='${J48.job}';`);
  caseResult(48, 'Label maximum: product edits after spraying (raised, lowered, newly set) never change a sprayed job\'s warning or its note; a tank product not on the recipe uses its own current maximum',
    'before: off-recipe over, raised over and covered; after: raised still over 1 gal and covered, lowered and gained not over, off-recipe follows the product; note holds 1 gal',
    `before ${before48}; after ${after48}; note ${cover48}`,
    before48 === 'off-recipe:max 1 gal:false,raised:max 1 gal:true' && after48 === 'raised:max 1 gal:true' && cover48 === '1 gal');

  // ---------------------------------------------------------------------------------------------------------------
  // 9 + 15 + 16 + 23 + 11b. Correction on a closed, not invoiced job.
  // ---------------------------------------------------------------------------------------------------------------
  const P9 = mkProduct();
  const V9 = mkVehicle();
  // The rep created this job, so the live pass-editor rule lets them edit its passes.
  const J9 = mkJob({ fields: [10], recipe: [{ product: P9, rate: 1 }], vehicle: V9, createdBy: REP });
  const L9 = nid();
  confirm(L9, { vehicle: V9, jobs: [J9.job], inputs: [{ product: P9, amount: 10, job: J9.job, line: J9.lines[0] }], finished: 200 });
  const pass9 = pass(J9.job, J9.fields[0], 10, [[L9, 10]]);
  close(J9.job);
  addLot(pass9, P9, 'LOT-9');
  const rec9 = record(pass9);
  const job9 = jobState(J9.job);
  const holds9 = holds(J9.job);
  const snap9 = val(`SELECT captured_on::text FROM public.field_job_price_snapshots WHERE job_id='${J9.job}' AND product_id='${P9}';`);
  const inv9 = inv(P9);
  const tankBefore = rpc(ADMIN, correctExpr(L9, [{ product: P9, amount: 12, job: J9.job, line: J9.lines[0] }]));
  const reviewClosed = rpc(REP, `public.review_field_work_pass('${pass9}'::uuid,'removed','no correction',
    (SELECT entry_version FROM public.job_applied_records WHERE id='${pass9}'),'rv-${nid()}')`);
  const start9 = call(REP, startExpr(J9.job, 'tank was 12 gal', 'start9-key'), 'start 9');
  const startAgain = rpc(ADMIN, startExpr(J9.job));
  const crewSave = editPassRaw(APP, J9.job, pass9, J9.fields[0], 8, [[L9, 8]]);
  const closeIn = rpc(ADMIN, `public.close_field_job('${J9.job}'::uuid,'close9-in')`);
  const endIn = rpc(ADMIN, `public.end_field_job_unsprayed('${J9.job}'::uuid,'no','end9-in')`);
  const repTank = rpc(REP, correctExpr(L9, [{ product: P9, amount: 12, job: J9.job, line: J9.lines[0] }]));
  call(ADMIN, correctExpr(L9, [{ product: P9, amount: 12, job: J9.job, line: J9.lines[0] }]), 'admin tank fix');
  const inv9b = inv(P9);
  const actual9 = line(usage(J9.job), P9).actual;
  const edit9 = okJson(editPassRaw(REP, J9.job, pass9, J9.fields[0], 8, [[L9, 8]], { day: '2026-11-18' }), 'rep edit');
  let l9 = line(usage(J9.job), P9);
  const planned9 = l9.planned;
  const readyIn = codes(ready(J9.job).reasons);
  call(REP, decideExpr(J9.job, P9, 'planned', l9.state), 'decide planned in correction');
  const fin9 = call(REP, finishExpr(J9.job, start9.correction_id, 'finish9-key'), 'finish 9');
  const rec9b = record(pass9);
  const hist9 = val(`SELECT action||':'||jsonb_array_length(lots)||':'||(record->>'total_acres') FROM public.application_record_history WHERE correction_id='${start9.correction_id}';`);
  const lots9 = val(`SELECT count(*) FROM public.application_record_lots lot JOIN public.application_records ar ON ar.id=lot.application_record_id WHERE ar.job_applied_record_id='${pass9}';`);
  const snap9b = val(`SELECT captured_on::text FROM public.field_job_price_snapshots WHERE job_id='${J9.job}' AND product_id='${P9}';`);
  l9 = line(usage(J9.job), P9);
  caseResult(16, 'Closed job outside/inside a correction: tank fix and review need one; inside, close, end unsprayed, crew saves and a second start are refused',
    'CORRECTION_NEEDED, JOB_CLOSED; then ALREADY_OPEN, crew refused, JOB_CLOSED x2, rep tank fix admin-only',
    [tankBefore, reviewClosed, startAgain, crewSave, closeIn, endIn, repTank].map((x) => x.split(':')[0].split('|').at(-1)).join(' / '),
    refused(tankBefore, 'FIELD_LOAD_CORRECTION_NEEDED') && refused(reviewClosed, 'FIELD_WORK_JOB_CLOSED')
      && refused(startAgain, 'FIELD_CORRECTION_ALREADY_OPEN') && !crewSave.startsWith('ok|') && refused(closeIn, 'FIELD_WORK_JOB_CLOSED')
      && refused(endIn, 'FIELD_WORK_JOB_CLOSED') && refused(repTank, 'FIELD_LOAD_LINKED_CORRECTION_ADMIN'));
  caseResult(9, 'Correction (not invoiced): admin adds 2 gal to the tank, rep cuts acres 10 -> 8, decides, finishes',
    'stock -2 exactly; actual 12; planned 8; DECISION_NEEDED + CORRECTION_OPEN while open; same record id and number, 8 ac; its lot goes to history and the record is listed tanks_changed (its tank was fixed)',
    `stock ${inv9} -> ${inv9b}; actual ${actual9}; planned ${planned9}; ${readyIn}; record ${rec9} -> ${rec9b}; lots ${lots9}, review ${fin9.lots_to_review.map((x) => x.reason).join(',')}; history ${hist9}; edit ok ${edit9.success}`,
    Number(inv9) - Number(inv9b) === 2 && Number(actual9) === 12 && Number(planned9) === 8
      && readyIn === 'CORRECTION_OPEN,DECISION_NEEDED' && rec9.split('|').slice(0, 2).join('|') === rec9b.split('|').slice(0, 2).join('|')
      && rec9b.endsWith('|8') && lots9 === '0' && hist9 === 'updated:1:10'
      && fin9.lots_to_review.length === 1 && fin9.lots_to_review[0].reason === 'tanks_changed');
  caseResult(15, 'Holds, status and completion time unchanged across the whole correction; usage change recorded',
    `${job9} / ${holds9}; usage_changed true, billable 10 -> 8`,
    `${jobState(J9.job)} / ${holds(J9.job)}; usage_changed ${fin9.usage_changed}, ${fin9.billable_before[0]?.billable} -> ${fin9.billable_after[0]?.billable}`,
    jobState(J9.job) === job9 && holds(J9.job) === holds9 && fin9.usage_changed === true
      && Number(fin9.billable_before[0].billable) === 10 && Number(fin9.billable_after[0].billable) === 8);
  caseResult(23, 'Not invoiced: a correction moving the first spray day reprices to that day',
    `${DAY} -> 2026-11-18`, `${snap9} -> ${snap9b}`, snap9 === DAY && snap9b === '2026-11-18');

  // 12b. Start and finish retries after the shared receipts expire.
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key IN ('start9-key','finish9-key');`);
  const start9r = call(REP, startExpr(J9.job, 'tank was 12 gal', 'start9-key'), 'start retry');
  const fin9r = call(REP, finishExpr(J9.job, start9.correction_id, 'finish9-key'), 'finish retry');
  const finOther = rpc(ADMIN, finishExpr(J9.job, start9.correction_id));
  const corr9 = val(`SELECT count(*) FROM public.field_job_corrections WHERE job_id='${J9.job}';`);
  const hist9n = val(`SELECT count(*) FROM public.application_record_history WHERE job_id='${J9.job}';`);
  caseResult('12b', 'Start and Finish retried after their receipts expired return their own correction; nothing new is opened, closed or filed',
    'same correction id, one correction, one history row; a different Finish key refused NOT_OPEN',
    `start ${start9r.correction_id === start9.correction_id}, finish ${fin9r.correction_id === start9.correction_id}, corrections ${corr9}, history ${hist9n}, other ${finOther.split(':')[0].split('|').at(-1)}`,
    start9r.correction_id === start9.correction_id && fin9r.correction_id === start9.correction_id && corr9 === '1' && hist9n === '1'
      && refused(finOther, 'FIELD_CORRECTION_NOT_OPEN'));

  const c7 = call(ADMIN, startExpr(J7.job, 'tank B held more'), 'start 7b');
  call(ADMIN, correctExpr(L7b, [{ product: P7, amount: 25, job: J7.job, line: J7.lines[0] }]), 'tank B to 25');
  const fin7a = rpc(ADMIN, finishExpr(J7.job, c7.correction_id), { commit: false });
  const over7a = usage(J7.job).label_over.map((x) => `${Number(x.rate)}:${x.covered}`).join(',');
  const staleNote = rpc(REP, `public.save_field_job_label_note('${J7.job}'::uuid,'${P7}'::uuid,'${state7}','written for the old rate','note7-stale')`);
  call(REP, `public.save_field_job_label_note('${J7.job}'::uuid,'${P7}'::uuid,'${noteState(J7.job, P7)}','tank B was mixed at 2.5 gal/ac; agronomist reviewed','note7b')`, 'note 7b');
  const over7b = usage(J7.job).label_over.map((x) => `${Number(x.rate)}:${x.covered}`).join(',');
  const fin7b = rpc(ADMIN, finishExpr(J7.job, c7.correction_id));
  caseResult('7b', 'A label note covers the dose it documented: a correction raising that pass to 2.5 gal/ac shows uncovered until a new note; Finish never waits',
    'Finish without a note would succeed; a note written for the old rate refused USAGE_CHANGED; 2.5:false then 2.5:true; Finish ok',
    `finish-before ${fin7a.slice(0, 2)}; ${over7a} -> ${over7b}; finish ${fin7b.slice(0, 2)}`,
    fin7a.startsWith('ok|') && refused(staleNote, 'FIELD_USAGE_CHANGED') && over7a === '2.5:false' && over7b === '2.5:true' && fin7b.startsWith('ok|'));

  // ---------------------------------------------------------------------------------------------------------------
  // 10. Invoiced job: admin only; prices kept; the difference is shown, the invoice untouched.
  // ---------------------------------------------------------------------------------------------------------------
  const P10 = mkProduct();
  const V10 = mkVehicle();
  const J10 = mkJob({ fields: [10], recipe: [{ product: P10, rate: 1 }], vehicle: V10 });
  const L10 = nid();
  confirm(L10, { vehicle: V10, jobs: [J10.job], inputs: [{ product: P10, amount: 10, job: J10.job, line: J10.lines[0] }], finished: 200 });
  const pass10 = pass(J10.job, J10.fields[0], 10, [[L10, 10]]);
  close(J10.job);
  const INV10 = nid();
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,due_date,total_amount_cents,created_by,posted_at)
      SELECT '${INV10}','F25-INV-10',j.customer_id,'field_application','posted','${DAY}','${DAY}',12500,'${ADMIN}',now() FROM public.jobs j WHERE j.id='${J10.job}';
    UPDATE public.jobs SET status='invoiced', invoice_id='${INV10}' WHERE id='${J10.job}'; COMMIT;`);
  const invoice10 = () => val(`SELECT md5(to_jsonb(i)::text) FROM public.invoices i WHERE i.id='${INV10}';`);
  const inv10a = invoice10();
  const snap10 = val(`SELECT captured_on::text||'|'||COALESCE(unit_price_cents::text,'-') FROM public.field_job_price_snapshots WHERE job_id='${J10.job}' AND product_id='${P10}';`);
  const repStart10 = rpc(REP, startExpr(J10.job));
  const repDecide10 = rpc(REP, decideExpr(J10.job, P10, 'planned', 'x'));
  const start10 = call(ADMIN, startExpr(J10.job, 'acres were 9'), 'admin start 10');
  const repEdit10 = editPassRaw(REP, J10.job, pass10, J10.fields[0], 9, [[L10, 9]]);
  const adminEdit10 = editPassRaw(ADMIN, J10.job, pass10, J10.fields[0], 9.6, [[L10, 9.6]], { day: '2026-11-17' });
  const repFinish10 = rpc(REP, finishExpr(J10.job, start10.correction_id));
  const fin10 = call(ADMIN, finishExpr(J10.job, start10.correction_id), 'admin finish 10');
  const snap10b = val(`SELECT captured_on::text||'|'||COALESCE(unit_price_cents::text,'-') FROM public.field_job_price_snapshots WHERE job_id='${J10.job}' AND product_id='${P10}';`);
  const u10 = usage(J10.job);
  const inv10b = invoice10();
  caseResult(10, 'Invoiced job: rep refused, admin corrects; prices keep the invoiced day; usage change shown; status stays invoiced',
    'rep start/decide/edit/finish INVOICED_ADMIN_ONLY; acres 10 -> 9.6 (actual 10, within 5%): billable 10 -> 9.6 usage_changed; snapshot unchanged; status invoiced; ALREADY_INVOICED; the linked invoice row unchanged and still linked',
    `${[repStart10, repDecide10, repEdit10, repFinish10].map((x) => x.split(':')[0].split('|').at(-1)).join('/')}; admin edit ${adminEdit10.slice(0, 2)}; ${fin10.billable_before[0].billable} -> ${fin10.billable_after[0].billable} changed ${fin10.usage_changed} (shown ${u10.corrections[0].usage_changed}); snapshot ${snap10} -> ${snap10b}; ${u10.status}; ${codes(u10.ready_reasons)}`,
    [repStart10, repDecide10, repEdit10, repFinish10].every((x) => refused(x, 'FIELD_JOB_INVOICED_ADMIN_ONLY')) && adminEdit10.startsWith('ok|')
      && Number(fin10.billable_before[0].billable) === 10 && Number(fin10.billable_after[0].billable) === 9.6 && fin10.usage_changed
      && u10.corrections[0].usage_changed && snap10 === snap10b && u10.status === 'invoiced' && codes(u10.ready_reasons) === 'ALREADY_INVOICED'
      && inv10a !== '' && inv10a === inv10b && val(`SELECT invoice_id::text FROM public.jobs WHERE id='${J10.job}';`) === INV10);

  const outside10 = rpc(ADMIN, decideExpr(J10.job, P10, 'typed', line(usage(J10.job), P10).state, 12, 'recount'), { commit: false });
  caseResult('12f', 'Invoiced job: even an admin changes what it bills only inside a correction', 'FIELD_CORRECTION_REQUIRED',
    outside10.split(':')[0].split('|').at(-1), refused(outside10, 'FIELD_CORRECTION_REQUIRED'));

  // ---------------------------------------------------------------------------------------------------------------
  // 11. Roles on every new RPC.
  // ---------------------------------------------------------------------------------------------------------------
  const exprs = {
    usage: `public.get_field_job_usage('${J1.job}'::uuid)`,
    ready: `public.field_job_billing_ready('${J1.job}'::uuid)`,
    decide: decideExpr(J3.job, P3, 'planned', 'x'),
    zero: `public.confirm_field_job_zero_price('${J6.job}'::uuid,'${P6}'::uuid,${q(line(usage(J6.job), P6).state)},'r','z-role')`,
    note: `public.save_field_job_label_note('${J7.job}'::uuid,'${P7}'::uuid,'x','n','n-role')`,
    start: startExpr(J1.job),
    finish: finishExpr(J9.job, start9.correction_id),
  };
  const roleRows = [];
  let rolesOk = true;
  for (const [who, uid] of [['applicator', APP], ['jobs-denied rep', DENIED_REP], ['inactive admin', INACTIVE_ADMIN], ['driver', USERS.driver]]) {
    for (const [name, e] of Object.entries(exprs)) {
      const raw = rpc(uid, e, { commit: false });
      if (raw.startsWith('ok|')) { rolesOk = false; roleRows.push(`${who}:${name}:ALLOWED`); }
    }
  }
  for (const [name, e] of Object.entries(exprs)) {
    const r = attemptAnon(`SELECT ${e}`);
    if (r.status === 0 || !/permission denied/.test(r.stderr)) { rolesOk = false; roleRows.push(`anon:${name}:${r.status}`); }
  }
  const tableWrite = attempt(REP, asUser(`INSERT INTO public.field_job_label_notes(job_id,product_id,note,created_by,idempotency_key,request_fingerprint)
    VALUES ('${J7.job}','${P7}','direct','${REP}','direct','x');`));
  const repOther = rpc(REP2, `public.get_field_job_usage('${J1.job}'::uuid)`, { commit: false });
  caseResult(11, 'Roles: applicator, Jobs-denied rep, inactive admin, driver and anon refused on all 7 RPCs; no direct table write; any rep may act',
    'all refused; direct insert denied; second rep reads another rep\'s job',
    `${roleRows.join(',') || 'all refused'}; direct ${tableWrite.split('|')[0]}; rep2 ${repOther.slice(0, 2)}`,
    rolesOk && !tableWrite.startsWith('ok|') && repOther.startsWith('ok|'));

  // ---------------------------------------------------------------------------------------------------------------
  // 13. Races: a pass save against Finish and against close, both orders.
  // ---------------------------------------------------------------------------------------------------------------
  const P13 = mkProduct();
  const V13 = mkVehicle();
  const J13 = mkJob({ fields: [10], recipe: [{ product: P13, rate: 1 }], vehicle: V13 });
  const L13 = nid();
  confirm(L13, { vehicle: V13, jobs: [J13.job], inputs: [{ product: P13, amount: 10, job: J13.job, line: J13.lines[0] }], finished: 200 });
  const pass13 = pass(J13.job, J13.fields[0], 10, [[L13, 10]]);
  close(J13.job);
  const editBody = (acres) => { const b = payload(J13.fields[0], acres, [[L13, acres]]); return `SELECT ${saveExpr(J13.job, b, `race-${nid()}`, pass13)} INTO r;`; };
  let c13 = call(ADMIN, startExpr(J13.job), 'start 13');
  const raceA = await raceInOrder(`SELECT ${finishExpr(J13.job, c13.correction_id)} INTO r;`, ADMIN, editBody(9), ADMIN, 'finish-first');
  const nA = raceNotices(raceA.results);
  const recA = record(pass13);
  c13 = call(ADMIN, startExpr(J13.job), 'start 13 again');
  const raceB = await raceInOrder(editBody(7), ADMIN, `SELECT ${finishExpr(J13.job, c13.correction_id)} INTO r;`, ADMIN, 'save-first');
  const nB = raceNotices(raceB.results);
  const recB = record(pass13);
  caseResult('13a', 'Race: Finish holding its locks, then a pass save -> the save waits and is refused; record stays 10 ac',
    'finish ok, save waited, JOB_CLOSED, 10 ac', `${nA[0].slice(0, 20)} / waited ${raceA.secondWaitedForLock} / ${nA[1].slice(0, 70)} / ${recA.split('|')[2]} ac`,
    nA[0].startsWith('ok|') && raceA.secondWaitedForLock && nA[1].includes('FIELD_WORK_JOB_CLOSED') && recA.endsWith('|10'));
  caseResult('13b', 'Race: a pass save holding its locks, then Finish -> Finish waits and files the saved 7 ac',
    'save ok, finish waited, finish ok, 7 ac', `${nB[0].slice(0, 20)} / waited ${raceB.secondWaitedForLock} / ${nB[1].slice(0, 20)} / ${recB.split('|')[2]} ac`,
    nB[0].startsWith('ok|') && raceB.secondWaitedForLock && nB[1].startsWith('ok|') && recB.endsWith('|7'));

  const J13c = mkJob({ fields: [10], recipe: [{ product: P13, rate: 1 }], vehicle: V13 });
  const L13c = nid();
  confirm(L13c, { vehicle: V13, jobs: [J13c.job], inputs: [{ product: P13, amount: 10, job: J13c.job, line: J13c.lines[0] }], finished: 200 });
  const pass13c = pass(J13c.job, J13c.fields[0], 10, [[L13c, 10]]);
  const editC = (acres) => { const b = payload(J13c.fields[0], acres, [[L13c, acres]]); return `SELECT ${saveExpr(J13c.job, b, `race-${nid()}`, pass13c)} INTO r;`; };
  const raceC = await raceInOrder(editC(6), ADMIN, `SELECT public.close_field_job('${J13c.job}'::uuid,'race-close-c') INTO r;`, ADMIN, 'save-then-close');
  const nC = raceNotices(raceC.results);
  const recC = record(pass13c);
  const J13d = mkJob({ fields: [10], recipe: [{ product: P13, rate: 1 }], vehicle: V13 });
  const L13d = nid();
  confirm(L13d, { vehicle: V13, jobs: [J13d.job], inputs: [{ product: P13, amount: 10, job: J13d.job, line: J13d.lines[0] }], finished: 200 });
  const pass13d = pass(J13d.job, J13d.fields[0], 10, [[L13d, 10]]);
  const editD = (acres) => { const b = payload(J13d.fields[0], acres, [[L13d, acres]]); return `SELECT ${saveExpr(J13d.job, b, `race-${nid()}`, pass13d)} INTO r;`; };
  const raceD = await raceInOrder(`SELECT public.close_field_job('${J13d.job}'::uuid,'race-close-d') INTO r;`, ADMIN, editD(6), ADMIN, 'close-then-save');
  const nD = raceNotices(raceD.results);
  const recD = record(pass13d);
  caseResult('13c', 'Race: a pass save holding its locks, then close -> close waits and files the saved 6 ac',
    'save ok, close waited, close ok, 6 ac', `${nC[0].slice(0, 20)} / waited ${raceC.secondWaitedForLock} / ${nC[1].slice(0, 20)} / ${recC.split('|')[2]} ac`,
    nC[0].startsWith('ok|') && raceC.secondWaitedForLock && nC[1].startsWith('ok|') && recC.endsWith('|6'));
  caseResult('13d', 'Race: close holding its locks, then a pass save -> the save waits and is refused; record 10 ac',
    'close ok, save waited, JOB_CLOSED, 10 ac', `${nD[0].slice(0, 20)} / waited ${raceD.secondWaitedForLock} / ${nD[1].slice(0, 70)} / ${recD.split('|')[2]} ac`,
    nD[0].startsWith('ok|') && raceD.secondWaitedForLock && nD[1].includes('FIELD_WORK_JOB_CLOSED') && recD.endsWith('|10'));

  // ---------------------------------------------------------------------------------------------------------------
  // 14. Grams to pounds and back: stock returns exactly.
  // ---------------------------------------------------------------------------------------------------------------
  const P14 = mkProduct({ form: 'dry', inv: 'Lb', rateUnit: 'lb' });
  const V14 = mkVehicle();
  const J14 = mkJob({ fields: [10], recipe: [{ product: P14, rate: 1, unit: 'lb' }], vehicle: V14 });
  const L14 = nid();
  const inv14 = inv(P14);
  confirm(L14, { vehicle: V14, jobs: [J14.job], inputs: [{ product: P14, amount: 500, unit: 'g', job: J14.job, line: J14.lines[0] }], finished: 100 });
  const inv14b = inv(P14);
  call(ADMIN, correctExpr(L14, [{ product: P14, amount: 0, unit: 'g', job: J14.job, line: J14.lines[0] }]), 'grams to zero');
  const inv14c = inv(P14);
  caseResult(14, 'Grams to pounds: confirm 500 g of a pound product, correct to 0 g',
    'stock down 500 g in lb, then back exactly', `${inv14} -> ${inv14b} -> ${inv14c}`,
    Number(inv14c) === Number(inv14) && Number(inv14) - Number(inv14b) > 1.1 && Number(inv14) - Number(inv14b) < 1.11);

  // ---------------------------------------------------------------------------------------------------------------
  // 16b + 26. Carry chain: a closed job that sprayed a tank's carryover must be in correction; no unconvertible units.
  // ---------------------------------------------------------------------------------------------------------------
  const P16 = mkProduct();
  const V16 = mkVehicle();
  const P16cs = mkProduct();
  const J16x = mkJob({ fields: [10], recipe: [{ product: P16, rate: 1 }, { product: P16cs, rate: 0.1, cs: true }], vehicle: V16 });
  const J16a = mkJob({ fields: [10], recipe: [{ product: P16, rate: 1 }], vehicle: V16 });
  const L16a = nid(); const L16b = nid();
  confirm(L16a, { vehicle: V16, jobs: [J16x.job], inputs: [{ product: P16, amount: 10, job: J16x.job, line: J16x.lines[0] }],
    finished: 100, leftover: 50, disposition: 'carried' });
  pass(J16x.job, J16x.fields[0], 5, [[L16a, 5]]);
  confirm(L16b, { vehicle: V16, jobs: [J16a.job], inputs: [{ product: P16, amount: 5, job: J16a.job, line: J16a.lines[0] }], finished: 50 });
  pass(J16a.job, J16a.fields[0], 10, [[L16b, 10]]);
  close(J16a.job);
  const upstream = rpc(ADMIN, correctExpr(L16a, [{ product: P16, amount: 12, job: J16x.job, line: J16x.lines[0] }]));
  const c16 = call(ADMIN, startExpr(J16a.job), 'start 16');
  const badUnit = rpc(ADMIN, correctExpr(L16b, [{ product: P16, amount: 5, unit: 'lb', job: J16a.job, line: J16a.lines[0] }]));
  const badUpstream = rpc(ADMIN, correctExpr(L16a, [{ product: P16, amount: 12, unit: 'lb', job: J16x.job, line: J16x.lines[0] }]), { commit: false });
  const badUpstreamCs = rpc(ADMIN, correctExpr(L16a, [{ product: P16, amount: 12, job: J16x.job, line: J16x.lines[0] },
    { product: P16cs, amount: 1, unit: 'lb', job: J16x.job, line: J16x.lines[1] }]), { commit: false });
  const upstreamOk = rpc(ADMIN, correctExpr(L16a, [{ product: P16, amount: 12, job: J16x.job, line: J16x.lines[0] }]));
  const fin16 = rpc(ADMIN, finishExpr(J16a.job, c16.correction_id));
  const gauge16 = val(`SELECT (leftover_recorded_revision_id=current_revision_id)::text FROM public.field_loads WHERE id='${L16a}';`);
  const closeX = rpc(ADMIN, `public.close_field_job('${J16x.job}'::uuid,'close16x')`, { commit: false });
  caseResult('16c', 'Upstream tank fix: a grower product in an unconvertible unit is refused; the open source job keeps a current gauge and closes',
    'CORRECTION_UNIT; gauge current; close ok', `${badUpstreamCs.split(':')[0].split('|').at(-1)}; gauge ${gauge16}; close ${closeX.slice(0, 60)}`,
    refused(badUpstreamCs, 'FIELD_LOAD_CORRECTION_UNIT') && gauge16 === 'true' && closeX.startsWith('ok|'));
  caseResult('16b', 'Carry chain: a fix to an upstream tank needs a correction on the closed job that sprayed its carryover; unconvertible units refused',
    'CORRECTION_NEEDED naming the job; CORRECTION_UNIT on the tank and on the upstream tank; then allowed and Finish ok',
    `${upstream.split('|').at(-1).slice(0, 90)} / ${badUnit.split(':')[0].split('|').at(-1)} / upstream ${badUpstream.split(':')[0].split('|').at(-1)} / ${upstreamOk.slice(0, 2)} / ${fin16.slice(0, 2)}`,
    refused(upstream, 'FIELD_LOAD_CORRECTION_NEEDED') && upstream.includes(val(`SELECT job_number FROM public.jobs WHERE id='${J16a.job}';`))
      && refused(badUnit, 'FIELD_LOAD_CORRECTION_UNIT') && refused(badUpstream, 'FIELD_LOAD_CORRECTION_UNIT') && upstreamOk.startsWith('ok|') && fin16.startsWith('ok|'));

  // ---------------------------------------------------------------------------------------------------------------
  // 17. One line per product on the legal record.
  // ---------------------------------------------------------------------------------------------------------------
  const P17 = mkProduct({ form: 'dry', inv: 'Lb', rateUnit: 'lb' });
  const V17 = mkVehicle();
  const J17 = mkJob({ fields: [10], recipe: [{ product: P17, rate: 0.5, unit: 'lb' }, { product: P17, rate: 0.5, unit: 'lb', cs: true }], vehicle: V17 });
  const L17 = nid();
  confirm(L17, { vehicle: V17, jobs: [J17.job], finished: 100, inputs: [
    { product: P17, amount: 5, unit: 'lb', job: J17.job, line: J17.lines[0] }, { product: P17, amount: 5, unit: 'lb', job: J17.job, line: J17.lines[1] }] });
  const pass17 = pass(J17.job, J17.fields[0], 10, [[L17, 10]]);
  close(J17.job);
  const pd17 = JSON.parse(val(`SELECT product_data::text FROM public.application_records WHERE job_applied_record_id='${pass17}';`));
  caseResult(17, 'One line per product: 5 lb ours + 5 lb grower\'s on 10 ac',
    'one line, 10 lb, 1 lb/ac, customer_supplied false, mixed_sources true, parts CRX 5 + grower 5',
    `${pd17.length} line(s): ${pd17.map((p) => `${p.quantity} ${p.unit}, ${p.rate_per_acre} ${p.rate_unit}, cs ${p.customer_supplied}, mixed ${p.mixed_sources}, crx ${p.crx_quantity} + grower ${p.customer_quantity}, src ${p.source_vendor_name}`).join('; ')}`,
    pd17.length === 1 && Number(pd17[0].quantity) === 10 && Number(pd17[0].rate_per_acre) === 1 && pd17[0].customer_supplied === false
      && pd17[0].mixed_sources === true && Number(pd17[0].crx_quantity) === 5 && Number(pd17[0].customer_quantity) === 5);

  // ---------------------------------------------------------------------------------------------------------------
  // 20 + 24. Removing a pass deletes its record (history keeps it); a product taken off the tank loses its lot.
  // ---------------------------------------------------------------------------------------------------------------
  const P20 = mkProduct(); const P20y = mkProduct();
  const V20 = mkVehicle();
  const J20 = mkJob({ fields: [10], recipe: [{ product: P20, rate: 1 }, { product: P20y, rate: 0.5 }], vehicle: V20, createdBy: REP });
  const L20 = nid();
  confirm(L20, { vehicle: V20, jobs: [J20.job], finished: 200, inputs: [
    { product: P20, amount: 10, job: J20.job, line: J20.lines[0] }, { product: P20y, amount: 5, job: J20.job, line: J20.lines[1] }] });
  const p20a = pass(J20.job, J20.fields[0], 6, [[L20, 6]], { day: '2026-11-19' });
  const p20b = pass(J20.job, J20.fields[0], 4, [[L20, 4]], { day: '2026-11-20' });
  close(J20.job);
  addLot(p20a, P20, 'LOT-20X'); addLot(p20a, P20y, 'LOT-20Y'); addLot(p20b, P20, 'LOT-20B');
  const rec20b = val(`SELECT id::text FROM public.application_records WHERE job_applied_record_id='${p20b}';`);
  const c20 = call(REP, startExpr(J20.job), 'start 20');
  call(REP, `public.review_field_work_pass('${p20b}'::uuid,'removed','duplicate ticket',(SELECT entry_version FROM public.job_applied_records WHERE id='${p20b}'),'rv20')`, 'remove pass');
  call(ADMIN, correctExpr(L20, [{ product: P20, amount: 10, job: J20.job, line: J20.lines[0] }, { product: P20y, amount: 0, job: J20.job, line: J20.lines[1] }]), 'drop Y');
  const fin20 = call(REP, finishExpr(J20.job, c20.correction_id, 'finish20-key'), 'finish 20');
  const gone20 = val(`SELECT count(*) FROM public.application_records WHERE id='${rec20b}';`);
  const orphan20 = val(`SELECT (SELECT count(*) FROM public.application_record_fields WHERE application_record_id='${rec20b}')
    + (SELECT count(*) FROM public.application_record_lots WHERE application_record_id='${rec20b}');`);
  const hist20 = val(`SELECT string_agg(action||':'||jsonb_array_length(fields)||':'||jsonb_array_length(lots), ',' ORDER BY action)
    FROM public.application_record_history WHERE correction_id='${c20.correction_id}';`);
  const lots20 = val(`SELECT string_agg(lot.lot_number, ',' ORDER BY lot.lot_number) FROM public.application_record_lots lot
    JOIN public.application_records ar ON ar.id=lot.application_record_id WHERE ar.job_applied_record_id='${p20a}';`);
  caseResult(20, 'Correction removes a duplicate pass: its record, field row and lot are deleted; the original stays in history',
    'record gone, no orphans, history deleted:1:1', `gone ${gone20 === '0'}, orphans ${orphan20}, history ${hist20}`,
    gone20 === '0' && orphan20 === '0' && hist20.split(',').includes('deleted:1:1'));
  caseResult(24, 'A product corrected off the tank changes the record\'s amounts: both its lots go to history and the record is listed for lot review',
    'lots none; history updated:1:2; review tanks_changed', `lots ${lots20 || 'none'}; history ${hist20}; review ${fin20.lots_to_review.map((x) => x.reason).join(',')}`,
    !lots20 && hist20.split(',').includes('updated:1:2') && fin20.lots_to_review.length === 1 && fin20.lots_to_review[0].reason === 'tanks_changed');

  // 12c. A Finish key that closed one correction never closes another, even after its receipt expires (Luna r1 #4).
  const c20b = call(REP, startExpr(J20.job, 'second look'), 'start 20b');
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='finish20-key';`);
  const reused = rpc(REP, finishExpr(J20.job, c20b.correction_id, 'finish20-key'));
  const stillOpen = val(`SELECT closed_at IS NULL FROM public.field_job_corrections WHERE id='${c20b.correction_id}';`);
  call(REP, finishExpr(J20.job, c20b.correction_id), 'finish 20b');
  caseResult('12c', 'A Finish key never closes a second correction, even after its receipt expires',
    'IDEMPOTENCY_KEY_REUSED; the second correction stays open', `${reused.split(':')[0].split('|').at(-1)}; open ${stillOpen}`,
    refused(reused, 'IDEMPOTENCY_KEY_REUSED') && stillOpen === 't');

  // 12d. A decision whose reply was lost still replays after the job is invoiced meanwhile (Luna r2).
  const st12d = line(usage(J5.job), P5x).state;
  const d12d = call(REP, decideExpr(J5.job, P5x, 'typed', st12d, 4, 'counted jugs', 'd12d-key'), 'decide 12d');
  psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.jobs SET status='invoiced' WHERE id='${J5.job}'; COMMIT;`);
  const r12d = rpc(REP, decideExpr(J5.job, P5x, 'typed', st12d, 4, 'counted jugs', 'd12d-key'));
  const fresh12d = rpc(REP, decideExpr(J5.job, P5x, 'typed', line(usage(J5.job), P5x).state, 5, 'recount', 'd12d-new'));
  caseResult('12d', 'A rep retrying a decision whose reply was lost gets it back after the job is invoiced; a new rep decision is refused',
    'same decision id; new one INVOICED_ADMIN_ONLY', `${r12d.startsWith('ok|') && JSON.parse(r12d.slice(3)).decision_id === d12d.decision_id ? 'same id' : r12d.slice(0, 80)}; ${fresh12d.split(':')[0].split('|').at(-1)}`,
    r12d.startsWith('ok|') && JSON.parse(r12d.slice(3)).decision_id === d12d.decision_id && refused(fresh12d, 'FIELD_JOB_INVOICED_ADMIN_ONLY'));

  // 15b. Renaming a product during a correction is not a usage change (Luna r2).
  const c15b = call(ADMIN, startExpr(J1.job, 'rename check'), 'start 15b');
  psql(`UPDATE public.products SET product_name='[F25] Renamed Product' WHERE id='${P1}';`);
  const f15b = call(ADMIN, finishExpr(J1.job, c15b.correction_id), 'finish 15b');
  const hist15b = val(`SELECT count(*) FROM public.application_record_history WHERE correction_id='${c15b.correction_id}';`);
  const mixedKey = val(`SELECT count(*) FROM public.application_records ar, jsonb_array_elements(ar.product_data) e
    WHERE ar.source_id='${J1.job}' AND e ? 'mixed_sources';`);
  caseResult('15c', 'An unchanged Finish archives nothing; a single-source line has no mixed_sources key (2.2 shape)',
    'history 0; mixed key 0', `history ${hist15b}; mixed key ${mixedKey}`, hist15b === '0' && mixedKey === '0');
  caseResult('15b', 'A product renamed during a correction is not a usage change', 'usage_changed false, names differ',
    `usage_changed ${f15b.usage_changed}, before ${f15b.billable_before[0].product_name} / after ${f15b.billable_after[0].product_name}`,
    f15b.usage_changed === false && f15b.billable_before[0].product_name !== f15b.billable_after[0].product_name);

  // ---------------------------------------------------------------------------------------------------------------
  // 28. Label maximum of zero, and an excess in the fifth decimal (Luna r1 #2, #3).
  // ---------------------------------------------------------------------------------------------------------------
  const P28z = mkProduct({ max: 0, maxUnit: 'gal' });
  const P28r = mkProduct({ max: 1, maxUnit: 'gal' });
  const P28d = mkProduct({ max: 1, maxUnit: 'fl. oz/acre' });
  const V28 = mkVehicle();
  const J28 = mkJob({ fields: [10], recipe: [{ product: P28r, rate: 1 }], vehicle: V28 });
  const L28 = nid();
  confirm(L28, { vehicle: V28, jobs: [J28.job], finished: 100, inputs: [
    { product: P28r, amount: 10.0001, job: J28.job, line: J28.lines[0] }, { product: P28z, amount: 0.5, job: J28.job },
    { product: P28d, amount: 0.1, job: J28.job }] });
  pass(J28.job, J28.fields[0], 10, [[L28, 10]]);
  const flags28 = usage(J28.job).flags.filter((x) => x.code === 'LABEL_RATE_OVER').map((x) => (x.product_id === P28z ? 'zero-max' : x.product_id === P28d ? 'dotted-floz' : 'fifth-decimal')).sort().join(',');
  const close28 = rpc(ADMIN, `public.close_field_job('${J28.job}'::uuid,'close28')`, { commit: false });
  caseResult(28, 'Label: a zero maximum, a 1.00001 gal/ac dose over 1 gal/ac, and 1.28 fl oz/ac over a 1 "fl. oz/acre" maximum all show as over',
    'LABEL_RATE_OVER for all three; close still allowed (warning only)', `${flags28}; close ${close28.slice(0, 2)}`,
    flags28 === 'dotted-floz,fifth-decimal,zero-max' && close28.startsWith('ok|'));


  // ---------------------------------------------------------------------------------------------------------------
  // 29 + 30 + 12e. Lots follow tanks (Sol r1 HIGH 1, 2); a late Finish retry returns what that Finish filed.
  // ---------------------------------------------------------------------------------------------------------------
  const P29 = mkProduct();
  const V29 = mkVehicle();
  const J29 = mkJob({ fields: [10, 10], recipe: [{ product: P29, rate: 1 }], vehicle: V29 });
  const L29a = nid(); const L29b = nid();
  confirm(L29a, { vehicle: V29, jobs: [J29.job], finished: 300, inputs: [{ product: P29, amount: 30, job: J29.job, line: J29.lines[0] }] });
  confirm(L29b, { vehicle: V29, jobs: [J29.job], finished: 300, inputs: [{ product: P29, amount: 30, job: J29.job, line: J29.lines[0] }] });
  const p29a = pass(J29.job, J29.fields[0], 10, [[L29a, 10]], { hour: '08' });
  const p29b = pass(J29.job, J29.fields[1], 5, [[L29b, 5]], { hour: '10' });
  const p29c = pass(J29.job, J29.fields[1], 5, [[L29b, 5]], { day: '2026-11-21', hour: '10' });
  close(J29.job);
  addLot(p29a, P29, 'LOT-29A'); addLot(p29c, P29, 'LOT-29C');
  const c29 = call(ADMIN, startExpr(J29.job, 'pass A was from tank B'), 'start 29');
  const moved29 = editPassRaw(ADMIN, J29.job, p29a, J29.fields[0], 10, [[L29b, 10]]);
  const fin29 = call(ADMIN, finishExpr(J29.job, c29.correction_id, 'f29-key'), 'finish 29');
  const lotsA = val(`SELECT COALESCE(string_agg(lot.lot_number, ','), 'none') FROM public.application_record_lots lot
    JOIN public.application_records ar ON ar.id=lot.application_record_id WHERE ar.job_applied_record_id='${p29a}';`);
  const lotsB = val(`SELECT COALESCE(string_agg(lot.lot_number, ','), 'none') FROM public.application_record_lots lot
    JOIN public.application_records ar ON ar.id=lot.application_record_id WHERE ar.job_applied_record_id='${p29c}';`);
  const hist29 = val(`SELECT string_agg(action||':'||jsonb_array_length(lots), ',') FROM public.application_record_history WHERE correction_id='${c29.correction_id}';`);
  caseResult(29, 'A pass corrected onto another tank of the same product loses its typed lot (history keeps it) and is listed for lot review',
    'moved ok; A none, C LOT-29C; history updated:1; review tanks_changed for A',
    `moved ${moved29.slice(0, 2)}; A ${lotsA}, C ${lotsB}; history ${hist29}; review ${fin29.lots_to_review.map((x) => x.reason + (x.pass_id === p29a ? ' A' : ' ?')).join(',')}`,
    moved29.startsWith('ok|') && lotsA === 'none' && lotsB === 'LOT-29C' && hist29 === 'updated:1'
      && fin29.lots_to_review.length === 1 && fin29.lots_to_review[0].pass_id === p29a && fin29.lots_to_review[0].reason === 'tanks_changed');
  const c30 = call(ADMIN, startExpr(J29.job, 'pass C was a duplicate'), 'start 30');
  call(ADMIN, `public.review_field_work_pass('${p29c}'::uuid,'removed','duplicate',(SELECT entry_version FROM public.job_applied_records WHERE id='${p29c}'),'rv30')`, 'remove 30');
  call(ADMIN, finishExpr(J29.job, c30.correction_id), 'finish 30');
  const gone30 = val(`SELECT count(*) FROM public.application_records WHERE job_applied_record_id='${p29c}';`);
  const goneTrace30 = call(ADMIN, `(SELECT COALESCE(jsonb_agg(x.lot_cleared||':'||(x.record_number IS NOT NULL)||':'||(x.field_names IS NOT NULL)||':'||(x.customer_name IS NOT NULL)), '[]'::jsonb) FROM public.get_lot_application_trace('LOT-29C') x)`, 'trace 30 gone').join(',');
  const c30b = call(ADMIN, startExpr(J29.job, 'pass C was real after all'), 'start 30b');
  call(ADMIN, `public.review_field_work_pass('${p29c}'::uuid,'clear',NULL,(SELECT entry_version FROM public.job_applied_records WHERE id='${p29c}'),'rv30b')`, 'restore 30');
  const fin30b = call(ADMIN, finishExpr(J29.job, c30b.correction_id), 'finish 30b');
  const back30r = val(`SELECT COALESCE(string_agg(lot.lot_number, ','), 'none') FROM public.application_record_lots lot
    JOIN public.application_records ar ON ar.id=lot.application_record_id WHERE ar.job_applied_record_id='${p29c}';`);
  addLot(p29c, P29, 'LOT-29C2');
  const back30 = val(`SELECT COALESCE(string_agg(lot.lot_number, ','), 'none') FROM public.application_record_lots lot
    JOIN public.application_records ar ON ar.id=lot.application_record_id WHERE ar.job_applied_record_id='${p29c}';`);
  const trace30 = call(ADMIN, `(SELECT COALESCE(jsonb_agg(x.application_record_id), '[]'::jsonb) FROM public.get_lot_application_trace('LOT-29C2') x)`, 'trace 30');
  caseResult(30, 'A removed pass restored by a later correction is listed for lot entry (its old lot stays in history); the re-entered lot traces',
    'record gone, its lot still traced from history (true:true:true:true); restored with no lot; review restored; re-entered LOT-29C2 traces', `gone ${gone30 === '0'}, trace ${goneTrace30}; restored ${back30r}; review ${fin30b.lots_to_review.map((x) => x.reason).join(',')}; then ${back30}, trace ${trace30.length}`,
    gone30 === '0' && goneTrace30 === 'true:true:true:true' && back30r === 'none' && fin30b.lots_to_review.length === 1 && fin30b.lots_to_review[0].reason === 'restored'
      && back30 === 'LOT-29C2' && trace30.length === 1);
  const c29b = call(ADMIN, startExpr(J29.job, 'pass C was 4 acres'), 'start 29b');
  const edit29b = editPassRaw(ADMIN, J29.job, p29c, J29.fields[1], 4, [[L29b, 4]], { day: '2026-11-21', hour: '10' });
  const fin29b = call(ADMIN, finishExpr(J29.job, c29b.correction_id), 'finish 29b');
  const lots29b = val(`SELECT COALESCE(string_agg(lot.lot_number, ','), 'none') FROM public.application_record_lots lot
    JOIN public.application_records ar ON ar.id=lot.application_record_id WHERE ar.job_applied_record_id='${p29c}';`);
  caseResult('29b', 'Same tank, acres 5 -> 4: the typed lot quantity no longer matches, so the lot goes to history and the record is listed',
    'edit ok; lots none; review quantity_changed', `edit ${edit29b.slice(0, 2)}; lots ${lots29b}; review ${fin29b.lots_to_review.map((x) => x.reason).join(',')}`,
    edit29b.startsWith('ok|') && lots29b === 'none' && fin29b.lots_to_review.length === 1 && fin29b.lots_to_review[0].reason === 'quantity_changed');
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='f29-key';`);
  const late29 = call(ADMIN, finishExpr(J29.job, c29.correction_id, 'f29-key'), 'late finish 29');
  caseResult('12e', 'A Finish retried after its receipt expired and two later corrections returns the records that Finish filed',
    'same application_record_ids and lots_to_review', `same ids ${JSON.stringify(late29.application_record_ids) === JSON.stringify(fin29.application_record_ids)}; same review ${JSON.stringify(late29.lots_to_review) === JSON.stringify(fin29.lots_to_review)}`,
    JSON.stringify(late29.application_record_ids) === JSON.stringify(fin29.application_record_ids)
      && JSON.stringify(late29.lots_to_review) === JSON.stringify(fin29.lots_to_review));

  // 31. One product, ours in gallons and the grower's in pounds, on a closed job's tank: refused (Sol r2).
  const P31 = mkProduct();
  const V31 = mkVehicle();
  const J31 = mkJob({ fields: [10], recipe: [{ product: P31, rate: 1 }, { product: P31, rate: 0.1, cs: true }], vehicle: V31 });
  const L31 = nid();
  confirm(L31, { vehicle: V31, jobs: [J31.job], finished: 100, inputs: [
    { product: P31, amount: 10, job: J31.job, line: J31.lines[0] }, { product: P31, amount: 1, job: J31.job, line: J31.lines[1] }] });
  pass(J31.job, J31.fields[0], 10, [[L31, 10]]);
  close(J31.job);
  const c31 = call(ADMIN, startExpr(J31.job, 'grower product unit'), 'start 31');
  const mixed31 = rpc(ADMIN, correctExpr(L31, [{ product: P31, amount: 10, job: J31.job, line: J31.lines[0] },
    { product: P31, amount: 1, unit: 'lb', job: J31.job, line: J31.lines[1] }]), { commit: false });
  caseResult(31, 'Closed job tank: one product with our gallons and the grower\'s pounds cannot be combined into one line, so the fix is refused',
    'FIELD_LOAD_CORRECTION_UNIT (the grower\'s pounds do not convert to the gallon stock unit, Sol r5)', mixed31.split('|').at(-1).slice(0, 90),
    refused(mixed31, 'FIELD_LOAD_CORRECTION_UNIT'));
  call(ADMIN, finishExpr(J31.job, c31.correction_id), 'finish 31');

  // 33. Any tank fix on a tank a pass drew from clears that record's lot, even with the same amounts (a changed source
  //     or warehouse keeps the totals); a pass on another tank keeps its lot. 33b: a notes-only change clears too.
  const P33 = mkProduct();
  const V33 = mkVehicle();
  const J33 = mkJob({ fields: [10, 10], recipe: [{ product: P33, rate: 1 }], vehicle: V33 });
  const L33a = nid(); const L33b = nid();
  confirm(L33a, { vehicle: V33, jobs: [J33.job], finished: 100, inputs: [{ product: P33, amount: 10, job: J33.job, line: J33.lines[0] }] });
  confirm(L33b, { vehicle: V33, jobs: [J33.job], finished: 100, inputs: [{ product: P33, amount: 10, job: J33.job, line: J33.lines[0] }] });
  const p33a = pass(J33.job, J33.fields[0], 10, [[L33a, 10]], { hour: '08' });
  const p33b = pass(J33.job, J33.fields[1], 10, [[L33b, 10]], { hour: '10' });
  close(J33.job);
  addLot(p33a, P33, 'LOT-33A'); addLot(p33b, P33, 'LOT-33B');
  const c33 = call(ADMIN, startExpr(J33.job, 'tank A source re-entered'), 'start 33');
  const fix33 = rpc(ADMIN, correctExpr(L33a, [{ product: P33, amount: 10, job: J33.job, line: J33.lines[0] }]));
  const fin33 = call(ADMIN, finishExpr(J33.job, c33.correction_id), 'finish 33');
  const lots33 = (p) => val(`SELECT COALESCE(string_agg(lot.lot_number, ','), 'none') FROM public.application_record_lots lot
    JOIN public.application_records ar ON ar.id=lot.application_record_id WHERE ar.job_applied_record_id='${p}';`);
  const a33 = lots33(p33a); const b33 = lots33(p33b);
  caseResult(33, 'A tank fix keeping the same amounts still clears the lot of the record that sprayed it; the other tank\'s record keeps its lot',
    'fix ok; A none, B LOT-33B; review tanks_changed for A only',
    `fix ${fix33.split(':')[0].split('|').at(-1).slice(0, 40)}; A ${a33}, B ${b33}; review ${fin33.lots_to_review.map((x) => x.reason + (x.pass_id === p33a ? ' A' : ' ?')).join(',')}`,
    fix33.startsWith('ok|') && a33 === 'none' && b33 === 'LOT-33B' && fin33.lots_to_review.length === 1
      && fin33.lots_to_review[0].pass_id === p33a && fin33.lots_to_review[0].reason === 'tanks_changed');
  const c33b = call(ADMIN, startExpr(J33.job, 'pass B note'), 'start 33b');
  // 37. Every reader of the filed records returns the mark, read on the row itself.
  const readers = {
    table: (uid) => `(SELECT jsonb_agg(ar.being_corrected ORDER BY ar.id) FROM public.application_records ar WHERE ar.source_id='${J33.job}')`,
    field: () => `(SELECT jsonb_agg(x.being_corrected) FROM public.get_logbook_by_field('${J33.fields[1]}','2026-01-01','2027-12-31') x)`,
    customer: () => `(SELECT jsonb_agg(x.being_corrected) FROM public.get_logbook_by_customer((SELECT customer_id FROM public.application_records WHERE job_applied_record_id='${p33b}'),'2026-01-01','2027-12-31') x WHERE x.record_id IN (SELECT id FROM public.application_records WHERE source_id='${J33.job}'))`,
    applicator: () => `(SELECT jsonb_agg(x.being_corrected) FROM public.get_logbook_by_applicator('${APP}','2026-01-01','2027-12-31') x WHERE x.record_id IN (SELECT id FROM public.application_records WHERE source_id='${J33.job}'))`,
    faa: () => `(SELECT COALESCE(jsonb_agg(x.being_corrected),'"no air records"'::jsonb) FROM public.get_logbook_faa('2026-01-01','2027-12-31') x WHERE x.record_id IN (SELECT id FROM public.application_records WHERE source_id='${J33.job}'))`,
    dashboard: () => `(SELECT jsonb_agg(x->'being_corrected') FROM jsonb_array_elements(public.get_field_dashboard('${J33.fields[1]}',(SELECT season FROM public.application_records WHERE job_applied_record_id='${p33b}'))->'application_records') x)`,
    crew: () => `(SELECT jsonb_agg(x->'being_corrected') FROM jsonb_array_elements(public.get_field_spray_record('${J33.job}','${J33.fields[1]}')) x)`,
    trace: () => `(SELECT jsonb_agg(x.being_corrected) FROM public.get_lot_application_trace('LOT-33B') x)`,
  };
  const marks = () => Object.entries(readers).map(([name, e]) => `${name} ${[...new Set(call(ADMIN, e(), name))].join('') || JSON.stringify(call(ADMIN, e(), name))}`).join(', ');
  const crewSees = () => rpc(APP, readers.table(), { commit: false });
  psql(`UPDATE public.vehicles SET vehicle_type='air' WHERE id='${V33}';`);
  const open37 = marks(); const crew37 = crewSees();
  const forge37 = attempt(ADMIN, asUser(`UPDATE public.application_records SET being_corrected=false WHERE source_id='${J33.job}';`));
  const edit33b = editPassRaw(ADMIN, J33.job, p33b, J33.fields[1], 10, [[L33b, 10]], { hour: '10', notes: 'windbreak skipped' });
  const fin33b = call(ADMIN, finishExpr(J33.job, c33b.correction_id), 'finish 33b');
  const b33b = lots33(p33b);
  const after37 = marks().replace(/, trace.*/, ''); const crewAfter37 = crewSees();
  const allMarked = 'table true, field true, customer true, applicator true, faa true, dashboard true, crew true, trace true';
  caseResult(37, 'While a correction is open, the row, four logbooks, field dashboard, crew spray record and Lot Trace all say so; after Finish none do; an admin cannot clear the mark by hand',
    `open: ${allMarked}; after: all false; by hand permission denied`, `open: ${open37}; after: ${after37}; crew ${crew37}/${crewAfter37}; by hand ${forge37.slice(0, 70)}`,
    open37 === allMarked && after37 === allMarked.replaceAll('true', 'false').replace(/, trace.*/, '') && /true/.test(crew37) && !/false/.test(crew37)
      && !/true/.test(crewAfter37) && refused(forge37, 'permission denied'));
  // 38. Recall: a cleared lot is always found, marked; entering one product's lot does not hide another's; typing the same
  // lot again shows it once, as live.
  const trace38 = (lot) => call(ADMIN, `(SELECT COALESCE(jsonb_agg(x.lot_number||':'||x.lot_cleared||':'||(x.customer_name IS NOT NULL)||':'||(x.field_names IS NOT NULL)),'[]'::jsonb) FROM public.get_lot_application_trace(${q(lot)}) x)`, 'trace 38').join(',') || 'none';
  const t38 = [trace38('lot-33b')];
  addLot(p33b, P33, 'LOT-33NEW'); t38.push(trace38('LOT-33B'), trace38('LOT-33NEW'));
  addLot(p33b, P33, 'LOT-33B'); t38.push(trace38('LOT-33B'));
  caseResult(38, 'A lot a correction cleared is always found by Lot Trace, marked; another lot typed since does not hide it; typed again it shows once, live',
    'LOT-33B:true, LOT-33B:true, LOT-33NEW:false, LOT-33B:false (each with customer and field)', t38.join(' | '),
    t38.join('|') === 'LOT-33B:true:true:true|LOT-33B:true:true:true|LOT-33NEW:false:true:true|LOT-33B:false:true:true');
  // 39. No signed-in function reads filed records, directly or through a private helper, without returning the mark, unless
  // it is listed here with a reason. The contract's reader list (section 2.4a) names the same functions.
  const EXEMPT = { _is_my_application_field: 'yes/no access test', _logbook_vehicle_registrations: 'vehicle numbers only',
    get_field_job_work: 'asks only whether a blend ticket is filed',
    close_accounting_period: 'month totals, no record shown', get_monthly_summary: 'month totals, no record shown',
    correct_product_parent_identity: 'asks only whether a blend ticket is filed', preview_product_parent_identity_correction: 'asks only whether a blend ticket is filed',
    reserve_job_inventory: 'ordinary jobs only (job-level record)', restore_quote_version: 'ordinary jobs only (job-level record)', save_quote: 'ordinary jobs only (job-level record)',
    close_field_job: 'writer', complete_job: 'writer, ordinary jobs', create_application_record_from_blend_ticket: 'writer, blend tickets',
    delete_invoices: 'writer', end_field_job_unsprayed: 'writer', reverse_application_record: 'writer, blend tickets',
    reverse_blend_ticket_approval: 'writer, blend tickets', save_field_app_split_invoice: 'writer',
    transfer_invoice_to_job: 'writer', transfer_job_to_invoice: 'writer; refuses batch jobs', void_invoice: 'writer', void_invoice_group: 'writer' };
  // 20270505120000's, when it is applied on top (FIELD25_ON_TOP): they put the invoice's id on the records or take it off, and return none.
  for (const later of ['invoice_field_job', 'return_field_job_invoices']) if (val(`SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname='${later}';`) !== '0') EXEMPT[later] = 'writer';
  const reading = val(`WITH RECURSIVE f AS (SELECT oid, proname::text, prosrc, has_function_privilege('authenticated',oid,'EXECUTE') AS signed_in FROM pg_proc
      WHERE pronamespace='public'::regnamespace AND prorettype<>'trigger'::regtype),
    r AS (SELECT oid, proname, signed_in, prosrc ~ 'being_corrected' AS marked FROM f WHERE prosrc ~ 'application_records'
      UNION SELECT f.oid, f.proname, f.signed_in, f.prosrc ~ 'being_corrected' FROM r JOIN f ON NOT r.signed_in AND f.oid<>r.oid AND f.prosrc ~ ('\\m'||r.proname||'\\s*\\('))
    SELECT jsonb_build_object('unmarked',COALESCE(jsonb_agg(DISTINCT proname) FILTER (WHERE signed_in AND NOT marked),'[]'),'marked',COALESCE(jsonb_agg(DISTINCT proname) FILTER (WHERE signed_in AND marked),'[]')) FROM r;`);
  const readingNow = JSON.parse(reading);
  // 20270505070000's, when it is applied on top: the tank fix joins them once, to ask whether a pass is filed. Any other read, or any other
  // column of the record, is not covered.
  const filedCheck = `regexp_count(prosrc,'application_records')=1 AND regexp_count(prosrc,'\\mar\\.')=3 AND prosrc ~ ${q(String.raw`JOIN public\.application_records ar ON ar\.source_type='job' AND ar\.source_id=c\.job_id\s+JOIN public\.job_applied_records r ON r\.id=ar\.job_applied_record_id `)}`;
  if (val(`SELECT EXISTS (SELECT 1 FROM pg_proc WHERE oid='public.correct_field_load(uuid,uuid,text,jsonb,text)'::regprocedure AND ${filedCheck});`) === 't') EXEMPT.correct_field_load = 'asks only whether a pass is filed';
  const unlisted = readingNow.unmarked.filter((x) => !(x in EXEMPT)); const staleExempt = Object.keys(EXEMPT).filter((x) => !readingNow.unmarked.includes(x));
  caseResult(39, 'Every signed-in database function that reads filed spray records, directly or through a helper, returns the mark or is exempt with a reason',
    'unlisted none; stale exemptions none', `unlisted ${unlisted.join(',') || 'none'}; stale exemptions ${staleExempt.join(',') || 'none'}; marked ${readingNow.marked.join(',')}`,
    unlisted.length === 0 && staleExempt.length === 0 && readingNow.marked.length >= 7);

  // 40. The mark under retries: a retried Start never marks a finished job again; a retried Finish never clears a later correction.
  const mark40 = () => val(`SELECT string_agg(DISTINCT being_corrected::text, ',') FROM public.application_records WHERE source_id='${J33.job}';`);
  const start40 = startExpr(J33.job, 'retry proof', 'start-40');
  const c40 = call(ADMIN, start40, 'start 40'); const c40r = call(ADMIN, start40, 'start 40 retry'); const m40 = [mark40()];
  const finish40 = finishExpr(J33.job, c40.correction_id, 'finish-40');
  call(ADMIN, finish40, 'finish 40'); m40.push(mark40());
  call(ADMIN, start40, 'start 40 late retry'); m40.push(mark40());
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key IN ('start-40','finish-40');`);
  call(ADMIN, start40, 'start 40 retry after the receipt expired'); m40.push(mark40());
  const c40b = call(ADMIN, startExpr(J33.job, 'second correction'), 'start 40b'); m40.push(mark40());
  call(ADMIN, finish40, 'finish 40 late retry'); m40.push(mark40());
  const failed40 = rpc(REP, finishExpr(J33.job, c40.correction_id, 'finish-40-x')); m40.push(mark40());
  call(ADMIN, finishExpr(J33.job, c40b.correction_id), 'finish 40b'); m40.push(mark40());
  caseResult(40, 'The mark under retries: on at Start, off at Finish; a late Start retry (before and after its receipt expires) leaves it off; a late Finish retry or a refused Finish leaves a newer correction marked',
    'true,false,false,false,true,true,true,false; retry same correction; refused Finish', `${m40.join(',')}; same ${c40.correction_id === c40r.correction_id}; ${failed40.slice(0, 40)}`,
    m40.join(',') === 'true,false,false,false,true,true,true,false' && c40.correction_id === c40r.correction_id && !failed40.startsWith('ok|'));
  caseResult('33b', 'A correction that changes only a record\'s notes clears its lot too (any change clears)',
    'edit ok; B none; review record_changed', `edit ${edit33b.slice(0, 2)}; B ${b33b}; review ${fin33b.lots_to_review.map((x) => x.reason).join(',')}`,
    edit33b.startsWith('ok|') && b33b === 'none' && fin33b.lots_to_review.length === 1 && fin33b.lots_to_review[0].reason === 'record_changed');

  // 34. A pass on two tanks, one corrected to water only: Finish refuses (Sol r4 HIGH 2).
  const P34 = mkProduct();
  const V34 = mkVehicle();
  const J34 = mkJob({ fields: [20], recipe: [{ product: P34, rate: 1 }], vehicle: V34 });
  const L34a = nid(); const L34b = nid();
  confirm(L34a, { vehicle: V34, jobs: [J34.job], finished: 100, inputs: [{ product: P34, amount: 10, job: J34.job, line: J34.lines[0] }] });
  confirm(L34b, { vehicle: V34, jobs: [J34.job], finished: 100, inputs: [{ product: P34, amount: 10, job: J34.job, line: J34.lines[0] }] });
  pass(J34.job, J34.fields[0], 20, [[L34a, 10], [L34b, 10]]);
  close(J34.job);
  const c34 = call(ADMIN, startExpr(J34.job, 'tank A was water only'), 'start 34');
  emptyTank(L34a, { product: P34, amount: 0, job: J34.job, line: J34.lines[0] });
  const fin34 = rpc(ADMIN, finishExpr(J34.job, c34.correction_id), { commit: false });
  caseResult(34, 'A pass on two tanks, one corrected to water only: Finish refuses rather than file the other tank\'s product over all its acres',
    'FIELD_JOB_CLOSE_PRODUCTS_EMPTY', fin34.split(':')[0].split('|').at(-1), refused(fin34, 'FIELD_JOB_CLOSE_PRODUCTS_EMPTY'));
  call(ADMIN, correctExpr(L34a, [{ product: P34, amount: 10, job: J34.job, line: J34.lines[0] }]), 'tank A restored');
  call(ADMIN, finishExpr(J34.job, c34.correction_id), 'finish 34');

  // 35. A dry product stocked in pounds with a 16 oz/ac recipe: 10 ac plan 10 lb (Sol r5, 'oz' read as Dry oz).
  const P35 = mkProduct({ form: 'dry', inv: 'Lb', rateUnit: 'lb', max: 8, maxUnit: 'oz/ac' });
  const V35 = mkVehicle();
  const J35 = mkJob({ fields: [10], recipe: [{ product: P35, rate: 16, unit: 'oz' }], vehicle: V35 });
  const L35 = nid();
  confirm(L35, { vehicle: V35, jobs: [J35.job], finished: 100, inputs: [{ product: P35, amount: 10, unit: 'lb', job: J35.job, line: J35.lines[0] }] });
  pass(J35.job, J35.fields[0], 10, [[L35, 10]]);
  close(J35.job);
  const l35 = line(usage(J35.job), P35);
  const over35 = usage(J35.job).label_over;
  caseResult(35, 'A dry product stocked in pounds with a 16 oz/ac recipe plans 10 lb on 10 acres, and 1 lb/ac shows as over its 8 oz/ac label maximum', 'planned 10, actual 10, not flagged; over at 16 dry oz',
    `planned ${l35.planned}, actual ${l35.actual}, flagged ${l35.flagged}; over ${over35.map((x) => x.rate).join(',')}`, over35.length === 1 && Number(over35[0].rate) === 16 && Number(l35.planned) === 10 && Number(l35.actual) === 10 && l35.flagged === false);

  // 36. The grower's product on a closed job's tank must still convert to the product's stock unit (Sol r5).
  const P36 = mkProduct();
  const V36 = mkVehicle();
  const J36 = mkJob({ fields: [10], recipe: [{ product: P36, rate: 1, cs: true }], vehicle: V36 });
  const L36 = nid();
  confirm(L36, { vehicle: V36, jobs: [J36.job], finished: 100, inputs: [{ product: P36, amount: 10, job: J36.job, line: J36.lines[0] }] });
  pass(J36.job, J36.fields[0], 10, [[L36, 10]]);
  close(J36.job);
  const c36 = call(ADMIN, startExpr(J36.job, 'grower product was weighed'), 'start 36');
  const bad36 = rpc(ADMIN, correctExpr(L36, [{ product: P36, amount: 10, unit: 'lb', job: J36.job, line: J36.lines[0] }]), { commit: false });
  caseResult(36, 'A closed job\'s tank fix putting the grower\'s liquid product in pounds is refused', 'FIELD_LOAD_CORRECTION_UNIT',
    bad36.split(':')[0].split('|').at(-1), refused(bad36, 'FIELD_LOAD_CORRECTION_UNIT'));
  call(ADMIN, finishExpr(J36.job, c36.correction_id), 'finish 36');

  // 32. A pass corrected to zero acres does not account for its field (Sol r3).
  const P32 = mkProduct();
  const V32 = mkVehicle();
  const J32 = mkJob({ fields: [10, 10], recipe: [{ product: P32, rate: 1 }], vehicle: V32 });
  const L32 = nid();
  confirm(L32, { vehicle: V32, jobs: [J32.job], finished: 300, inputs: [{ product: P32, amount: 30, job: J32.job, line: J32.lines[0] }] });
  pass(J32.job, J32.fields[0], 10, [[L32, 10]], { hour: '08' });
  const p32b = pass(J32.job, J32.fields[1], 10, [[L32, 10]], { hour: '10' });
  close(J32.job);
  const c32 = call(ADMIN, startExpr(J32.job, 'field B was not sprayed'), 'start 32');
  const zero32 = editPassRaw(ADMIN, J32.job, p32b, J32.fields[1], 0, [[L32, 0]], { hour: '10' });
  // The pass writer refuses a zero-acre tank line, but saves zero acres with no tank line; Finish refuses that one.
  const emptyPass = (actor, job, record, field, load, applicator = APP) => rpc(actor, saveExpr(job,
    { ...payload(field, 0, [[load, 0]], { hour: '10' }), applicator_id: applicator, segments: [] }, `edit-${nid()}`, record));
  const empty32 = emptyPass(ADMIN, J32.job, p32b, J32.fields[1], L32);
  const fin32 = rpc(ADMIN, finishExpr(J32.job, c32.correction_id), { commit: false });
  const back32 = editPassRaw(ADMIN, J32.job, p32b, J32.fields[1], 10, [[L32, 10]], { hour: '10' });
  const done32 = rpc(ADMIN, finishExpr(J32.job, c32.correction_id));
  caseResult(32, 'A filed pass edited to zero acres: a zero-acre tank line is refused; without a tank line it saves but Finish refuses, even for an admin; with its acres back Finish works',
    'edit FIELD_PASS_SEGMENT_INVALID; empty edit ok, Finish FIELD_CORRECTION_ZERO_ACRES; acres back ok, Finish ok',
    `edit ${zero32.split(':')[0].split('|').at(-1).slice(0, 40)}; empty edit ${empty32.slice(0, 2)}, finish ${fin32.split(':')[0].split('|').at(-1).slice(0, 60)}; back ${back32.slice(0, 2)}, finish ${done32.slice(0, 2)}`,
    refused(zero32, 'FIELD_PASS_SEGMENT_INVALID') && empty32.startsWith('ok|') && refused(fin32, 'FIELD_CORRECTION_ZERO_ACRES')
      && back32.startsWith('ok|') && done32.startsWith('ok|'));

  // 46. The pass's named applicator, now in the office, neither created the job nor entered the pass: they can edit it, but not
  // take its spray record out. On a one-field job, so the refusal also holds on the ended-unsprayed path.
  const OTHER_APP = nid();
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
    ('${OTHER_APP}','f25-app2@example.invalid','{"full_name":"[F25] Applicator Two","role":"applicator"}'::jsonb);`);
  const P46 = mkProduct();
  const V46 = mkVehicle();
  const J46 = mkJob({ fields: [10], recipe: [{ product: P46, rate: 1 }], vehicle: V46 });
  const L46 = nid();
  confirm(L46, { vehicle: V46, jobs: [J46.job], finished: 200, inputs: [{ product: P46, amount: 10, job: J46.job, line: J46.lines[0] }] });
  const p46 = pass(J46.job, J46.fields[0], 10, [[L46, 10]], { actor: REP });
  close(J46.job);
  const setRole46 = (role) => psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.profiles SET role='${role}' WHERE id='${APP}'; COMMIT;`);
  const records46 = () => val(`SELECT count(*) FROM public.application_records WHERE job_applied_record_id='${p46}';`);
  const remove46 = (who, key) => rpc(who, `public.review_field_work_pass('${p46}'::uuid,'removed','not sprayed',(SELECT entry_version FROM public.job_applied_records WHERE id='${p46}'),${q(key)})`);
  setRole46('sales_rep');
  const c46 = call(APP, startExpr(J46.job, 'not sprayed'), 'start 46');
  const empty46 = emptyPass(APP, J46.job, p46, J46.fields[0], L46, OTHER_APP);
  const fin46 = rpc(APP, finishExpr(J46.job, c46.correction_id));
  const kept46 = records46();
  const own46 = remove46(APP, 'rv46a');
  setRole46('applicator');
  const admin46 = remove46(ADMIN, 'rv46b');
  const done46 = call(ADMIN, finishExpr(J46.job, c46.correction_id), 'finish 46');
  const audit46 = val(`SELECT string_agg(decision||':'||reason, ',') FROM public.job_applied_record_reviews WHERE application_record_id='${p46}';`);
  caseResult(46, 'The named applicator, now in the office, cannot take out a filed spray record by editing it to zero acres; an admin removes it with a reason',
    'edit ok, Finish FIELD_CORRECTION_ZERO_ACRES, record kept; own Remove FIELD_WORK_REMOVE_ROLE; admin ok, ended unsprayed, 0 records, removed:not sprayed',
    `edit ${empty46.slice(0, 2)}, finish ${fin46.split(':')[0].split('|').at(-1).slice(0, 60)}, records ${kept46}; own ${own46.split(':')[0].split('|').at(-1).slice(0, 60)}; admin ${admin46.slice(0, 2)}, ended ${done46.ended_unsprayed}, records ${records46()}, ${audit46}`,
    empty46.startsWith('ok|') && refused(fin46, 'FIELD_CORRECTION_ZERO_ACRES') && kept46 === '1' && refused(own46, 'FIELD_WORK_REMOVE_ROLE')
      && admin46.startsWith('ok|') && done46.ended_unsprayed === true && records46() === '0' && audit46 === 'removed:not sprayed');

  // ---------------------------------------------------------------------------------------------------------------
  // 21. A correction that removes every sprayed acre ends the job unsprayed (status unchanged, nothing to bill).
  // ---------------------------------------------------------------------------------------------------------------
  const P21 = mkProduct();
  const V21 = mkVehicle();
  const J21 = mkJob({ fields: [10], recipe: [{ product: P21, rate: 1 }], vehicle: V21, createdBy: REP });
  const L21 = nid();
  confirm(L21, { vehicle: V21, jobs: [J21.job], inputs: [{ product: P21, amount: 10, job: J21.job, line: J21.lines[0] }], finished: 200 });
  const p21 = pass(J21.job, J21.fields[0], 10, [[L21, 10]]);
  close(J21.job);
  const holds21 = holds(J21.job);
  const c21 = call(REP, startExpr(J21.job, 'rained out; ticket was wrong'), 'start 21');
  call(REP, `public.review_field_work_pass('${p21}'::uuid,'removed','not sprayed',(SELECT entry_version FROM public.job_applied_records WHERE id='${p21}'),'rv21')`, 'remove 21');
  const fin21 = call(REP, finishExpr(J21.job, c21.correction_id), 'finish 21');
  const u21 = usage(J21.job);
  const recs21 = val(`SELECT count(*) FROM public.application_records WHERE source_type='job' AND source_id='${J21.job}';`);
  // A mistaken Finish can be undone: start again, restore the pass, Finish files it and clears the mark.
  const restart21 = rpc(REP, startExpr(J21.job, 'the pass was real'));
  const c21b = restart21.startsWith('ok|') ? JSON.parse(restart21.slice(3)) : null;
  if (c21b) {
    call(REP, `public.review_field_work_pass('${p21}'::uuid,'clear',NULL,(SELECT entry_version FROM public.job_applied_records WHERE id='${p21}'),'rv21b')`, 'restore 21');
    call(REP, finishExpr(J21.job, c21b.correction_id), 'finish 21b');
  }
  const after21 = val(`SELECT (SELECT count(*) FROM public.application_records WHERE source_type='job' AND source_id='${J21.job}')::text||'|'||(field_ended_unsprayed_at IS NULL)::text||'|'||status FROM public.jobs WHERE id='${J21.job}';`);
  caseResult(21, 'Finish with zero sprayed acres: records retired, job marked ended unsprayed, status and holds unchanged',
    'ended_unsprayed, 0 records, completed, ENDED_UNSPRAYED, holds same; undone: 1 record, mark cleared, completed',
    `ended ${fin21.ended_unsprayed}, records ${recs21}, ${u21.status}, ${codes(u21.ready_reasons)}, holds ${holds(J21.job) === holds21}; undone ${after21}`,
    fin21.ended_unsprayed === true && recs21 === '0' && u21.status === 'completed' && codes(u21.ready_reasons) === 'ENDED_UNSPRAYED'
      && holds(J21.job) === holds21 && after21 === '1|true|completed');

  // ---------------------------------------------------------------------------------------------------------------
  // 25 + 26. Tank fixes on closed jobs: never the crew; only an admin once invoiced (security review H1/H2).
  // ---------------------------------------------------------------------------------------------------------------
  const P25 = mkProduct();
  const V25 = mkVehicle();
  const J25 = mkJob({ fields: [10], recipe: [{ product: P25, rate: 1 }], vehicle: V25 });
  const L25 = nid();
  confirm(L25, { vehicle: V25, jobs: [J25.job], inputs: [{ product: P25, amount: 3, job: J25.job, line: J25.lines[0] }],
    finished: 50, leftover: 50, disposition: 'to_tote', actor: APP });
  call(ADMIN, `public.end_field_job_unsprayed('${J25.job}'::uuid,'rained out','end25')`, 'end 25');
  const crewEnded = rpc(APP, correctExpr(L25, [{ product: P25, amount: 0, job: J25.job, line: J25.lines[0] }]));
  const startEnded = rpc(REP, startExpr(J25.job), { commit: false });
  const repEnded = rpc(REP, correctExpr(L25, [{ product: P25, amount: 2, job: J25.job, line: J25.lines[0] }]), { commit: false });
  caseResult(25, 'Ended unsprayed job: the crew member who mixed an unsprayed tank cannot fix it; the office can',
    'crew FIELD_WORK_JOB_CLOSED; rep ok; no correction on a job ended unsprayed from the field',
    `crew ${crewEnded.split(':')[0].split('|').at(-1)}; rep ${repEnded.slice(0, 2)}; start ${startEnded.split(':')[0].split('|').at(-1)}`,
    refused(crewEnded, 'FIELD_WORK_JOB_CLOSED') && repEnded.startsWith('ok|') && refused(startEnded, 'FIELD_CORRECTION_UNSPRAYED'));

  const P26 = mkProduct();
  const V26a = mkVehicle(); const V26b = mkVehicle();
  const J26 = mkJob({ fields: [10], recipe: [{ product: P26, rate: 1 }], vehicle: V26a });
  const L26a = nid(); const L26b = nid();
  confirm(L26a, { vehicle: V26a, jobs: [J26.job], inputs: [{ product: P26, amount: 10, job: J26.job, line: J26.lines[0] }], finished: 200 });
  confirm(L26b, { vehicle: V26b, jobs: [J26.job], inputs: [{ product: P26, amount: 2, job: J26.job, line: J26.lines[0] }],
    finished: 50, leftover: 50, disposition: 'to_tote', actor: APP });
  pass(J26.job, J26.fields[0], 10, [[L26a, 10]]);
  close(J26.job);
  const c26 = call(REP, startExpr(J26.job), 'start 26');
  const crewInCorrection = rpc(APP, correctExpr(L26b, [{ product: P26, amount: 0, job: J26.job, line: J26.lines[0] }]), { commit: false });
  call(REP, finishExpr(J26.job, c26.correction_id), 'finish 26');
  psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.jobs SET status='invoiced' WHERE id='${J26.job}'; COMMIT;`);
  const c26b = call(ADMIN, startExpr(J26.job), 'admin start 26');
  const repInvoiced = rpc(REP, correctExpr(L26b, [{ product: P26, amount: 1, job: J26.job, line: J26.lines[0] }]), { commit: false });
  const adminInvoiced = rpc(ADMIN, correctExpr(L26b, [{ product: P26, amount: 1, job: J26.job, line: J26.lines[0] }]), { commit: false });
  call(ADMIN, finishExpr(J26.job, c26b.correction_id), 'finish 26b');
  caseResult(26, 'An unsprayed tank on a closed job in correction: crew refused; once invoiced, a rep refused and an admin allowed',
    'crew FIELD_WORK_JOB_CLOSED; rep FIELD_JOB_INVOICED_ADMIN_ONLY; admin ok',
    `crew ${crewInCorrection.split(':')[0].split('|').at(-1)}; rep ${repInvoiced.split(':')[0].split('|').at(-1)}; admin ${adminInvoiced.slice(0, 2)}`,
    refused(crewInCorrection, 'FIELD_WORK_JOB_CLOSED') && refused(repInvoiced, 'FIELD_JOB_INVOICED_ADMIN_ONLY') && adminInvoiced.startsWith('ok|'));

  // ---------------------------------------------------------------------------------------------------------------
  // 41-43. Sol r7: a cleared lot shows the field it was filed with; Lot Trace obeys its page switch; only the people who may
  // remove a pass may put it back on a closed job.
  // ---------------------------------------------------------------------------------------------------------------
  const P41 = mkProduct();
  const V41 = mkVehicle();
  const J41 = mkJob({ fields: [10, 10], recipe: [{ product: P41, rate: 1 }], vehicle: V41 });
  const L41 = nid();
  confirm(L41, { vehicle: V41, jobs: [J41.job], finished: 300, inputs: [{ product: P41, amount: 30, job: J41.job, line: J41.lines[0] }] });
  const p41a = pass(J41.job, J41.fields[0], 5, [[L41, 5]], { hour: '08' });
  pass(J41.job, J41.fields[0], 5, [[L41, 5]], { day: '2026-11-21' });
  const p41c = pass(J41.job, J41.fields[1], 10, [[L41, 10]], { day: '2026-11-22' });
  // An open job keeps the 2.2 rule: any office user may restore a removed pass.
  const reviewExpr = (id, decision, key) => `public.review_field_work_pass('${id}'::uuid,${q(decision)},${decision === 'removed' ? "'wrong ticket'" : 'NULL'},(SELECT entry_version FROM public.job_applied_records WHERE id='${id}'),${q(key)})`;
  call(ADMIN, reviewExpr(p41c, 'removed', 'rv43a'), 'remove 43 open');
  const openRestore43 = rpc(REP2, reviewExpr(p41c, 'clear', 'rv43b'));
  close(J41.job);
  addLot(p41a, P41, 'LOT-41');
  const names41 = J41.fields.map((f) => val(`SELECT field_name FROM public.fields WHERE id='${f}';`));
  const trace41 = () => call(ADMIN, `(SELECT COALESCE(jsonb_agg((CASE x.field_names WHEN ${q(names41[0])} THEN 'A' WHEN ${q(names41[1])} THEN 'B' ELSE '?' END)||':'||x.lot_cleared||':'||x.being_corrected||':'||x.application_date ORDER BY x.lot_cleared DESC),'[]'::jsonb)
    FROM public.get_lot_application_trace('LOT-41') x)`, 'trace 41').join(',') || 'none';
  const c41 = call(ADMIN, startExpr(J41.job, 'that pass was on field B'), 'start 41');
  const lotSave45 = (key) => rpc(ADMIN, `(SELECT public.set_application_record_lots(ar.id,${q(JSON.stringify([{ product_id: P41, lot_number: 'LOT-45', quantity_from_lot: 1, unit: 'gal' }]))}::jsonb,NULL,
    (SELECT COALESCE(jsonb_object_agg(l.id,l.source_receiving_record_id),'{}'::jsonb) FROM public.application_record_lots l WHERE l.application_record_id=ar.id),${q(key)},
    (public.get_application_record_lot_state(ar.id)->>'version'))
    FROM public.application_records ar WHERE ar.job_applied_record_id='${p41c}')`);
  const lotOpen45 = lotSave45('lots45a');
  const move41 = editPassRaw(ADMIN, J41.job, p41a, J41.fields[1], 5, [[L41, 5]], { day: '2026-11-19' });
  call(ADMIN, finishExpr(J41.job, c41.correction_id), 'finish 41');
  const lotDone45 = lotSave45('lots45b');
  caseResult(45, 'Lots cannot be typed while a record is being corrected (they would be archived as the lots it was filed with); after Finish they save',
    'APPLICATION_RECORD_BEING_CORRECTED; then ok', `${lotOpen45.slice(0, 60)}; ${lotDone45.slice(0, 2)}`,
    refused(lotOpen45, 'APPLICATION_RECORD_BEING_CORRECTED') && lotDone45.startsWith('ok|'));
  const t41 = [trace41()];
  addLot(p41a, P41, 'LOT-41'); t41.push(trace41());
  const c41b = call(ADMIN, startExpr(J41.job, 'pass C check'), 'start 41b'); t41.push(trace41());
  caseResult(41, 'A pass moved from field A to field B: its cleared lot traces to field A and the day it was filed, still after the lot is typed again on B; the mark shows on both',
    'A cleared; then A cleared + B live; then both marked', `moved ${move41.slice(0, 2)}; ${t41.join(' | ')}`,
    move41.startsWith('ok|') && t41.join('|') === 'A:true:false:2026-11-20|A:true:false:2026-11-20,B:false:false:2026-11-19|A:true:true:2026-11-20,B:false:true:2026-11-19');
  call(ADMIN, reviewExpr(p41c, 'removed', 'rv43c'), 'remove 43');
  const other43 = ['clear', 'kept'].map((d) => rpc(REP2, reviewExpr(p41c, d, `rv43-${d}`), { commit: false }));
  const admin43 = rpc(ADMIN, reviewExpr(p41c, 'clear', 'rv43d'));
  call(ADMIN, finishExpr(J41.job, c41b.correction_id), 'finish 41b');
  caseResult(43, 'Closed job in correction: a rep who neither created the job nor entered the pass cannot put a removed pass back, by Restore or Keep; an admin can (job creator: case 21); an open job keeps the 2.2 rule',
    'open job: other rep ok; closed: FIELD_WORK_RESTORE_ROLE twice; admin ok', `open ${openRestore43.slice(0, 2)}; ${other43.map((x) => x.split(':')[0].split('|').at(-1)).join(', ')}; admin ${admin43.slice(0, 2)}`,
    openRestore43.startsWith('ok|') && other43.every((x) => refused(x, 'FIELD_WORK_RESTORE_ROLE')) && admin43.startsWith('ok|'));
  const lotRows = (who) => rpc(who, `(SELECT to_jsonb(count(*)) FROM public.get_lot_application_trace('LOT-41') x)`, { commit: false });
  const jobsDenied42 = lotRows(DENIED_REP);
  psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.profiles SET denied_pages=ARRAY['lot-trace'] WHERE id='${REP2}'; COMMIT;`);
  const denied42 = lotRows(REP2);
  psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.profiles SET denied_pages=ARRAY[]::text[] WHERE id='${REP2}'; COMMIT;`);
  const allowed42 = lotRows(REP2);
  caseResult(42, 'Lot Trace obeys its page switch: a rep denied Lot Trace is refused; a rep without that switch gets the rows; the Jobs switch alone does not block a recall search',
    'PAGE_ACCESS_DENIED: lot-trace; ok 2; ok 2', `${denied42.slice(0, 60)}; ${allowed42}; ${jobsDenied42}`,
    refused(denied42, 'PAGE_ACCESS_DENIED: lot-trace') && allowed42 === 'ok|2' && jobsDenied42 === 'ok|2');
  // 47. The archived records hold lot numbers beside fields and customers: nobody signed in reads the table directly (cases 38
  // and 41 show Lot Trace still finds them).
  const history47 = [ADMIN, REP, DENIED_REP, APP].map((who) => rpc(who, `(SELECT to_jsonb(count(*)) FROM public.application_record_history)`, { commit: false }));
  const archived47 = Number(val(`SELECT count(*) FROM public.application_record_history WHERE jsonb_array_length(lots)>0;`));
  caseResult(47, 'The spray record history cannot be read directly by an admin, a rep, a rep denied Jobs or an applicator',
    'permission denied 4 times, with archived lots present', `${history47.map((x) => x.replace(/^error\|/, '').slice(0, 60)).join('; ')}; archived ${archived47 > 0}`,
    history47.every((x) => refused(x, 'permission denied for table application_record_history')) && archived47 > 0);
  // 49. What was filed from the catalog and the staff list stays as filed when a correction re-files the record.
  const P49 = mkProduct();
  const P49sub = mkProduct(); // not on the recipe, so the job keeps no EPA number for it
  const V49 = mkVehicle();
  const J49 = mkJob({ fields: [10], recipe: [{ product: P49, rate: 1 }], vehicle: V49 });
  const L49 = nid();
  confirm(L49, { vehicle: V49, jobs: [J49.job], finished: 200, inputs: [{ product: P49, amount: 10, job: J49.job, line: J49.lines[0] }, { product: P49sub, amount: 5, job: J49.job }] });
  const p49 = pass(J49.job, J49.fields[0], 10, [[L49, 10]]);
  close(J49.job);
  addLot(p49, P49, 'LOT-49');
  const filed49 = () => val(`SELECT (SELECT string_agg((e->>'epa_registration')||'/'||(e->>'is_rup'), ',' ORDER BY e->>'product_id') FROM jsonb_array_elements(ar.product_data) e)
    ||'|'||ar.applicator_name||'|'||COALESCE(ar.applicator_license_number,'-') FROM public.application_records ar WHERE ar.job_applied_record_id='${p49}';`);
  const lots49 = () => val(`SELECT count(*) FROM public.application_record_lots l JOIN public.application_records ar ON ar.id=l.application_record_id WHERE ar.job_applied_record_id='${p49}';`);
  const first49 = filed49();
  const appName49 = val(`SELECT full_name FROM public.profiles WHERE id='${APP}';`);
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.products SET epa_registration='EPA-CHANGED',is_rup=true WHERE id IN ('${P49}','${P49sub}');
    UPDATE public.profiles SET full_name='[F25] Renamed Applicator' WHERE id='${APP}'; COMMIT;`);
  const correct49 = (label, change) => { const c = call(ADMIN, startExpr(J49.job, label), `start 49 ${label}`); const r = change(); call(ADMIN, finishExpr(J49.job, c.correction_id), `finish 49 ${label}`); return r; };
  const review49 = (decision, key) => call(ADMIN, `public.review_field_work_pass('${p49}'::uuid,${q(decision)},${decision === 'removed' ? "'proof'" : 'NULL'},(SELECT entry_version FROM public.job_applied_records WHERE id='${p49}'),${q(key)})`, `${decision} 49`);
  const same49 = correct49('saved again unchanged', () => editPassRaw(ADMIN, J49.job, p49, J49.fields[0], 10, [[L49, 10]]));
  const after49 = [`${filed49() === first49}/${lots49()}`];
  const note49 = correct49('typo in the notes', () => editPassRaw(ADMIN, J49.job, p49, J49.fields[0], 10, [[L49, 10]], { notes: 'typo fixed' }));
  after49.push(`${filed49() === first49}/${lots49()}/${val(`SELECT notes FROM public.application_records WHERE job_applied_record_id='${p49}';`)}`);
  correct49('removed', () => review49('removed', 'rv49a'));
  correct49('restored', () => review49('clear', 'rv49b'));
  after49.push(`${filed49() === first49}`);
  psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.profiles SET full_name=${q(appName49)} WHERE id='${APP}'; COMMIT;`);
  caseResult(49, 'A correction keeps the filed EPA numbers, restricted-use flags and applicator name after the catalog and staff list changed: saved again unchanged (the lot is cleared all the same), notes fixed, and removed then restored',
    'true/0; true/0/typo fixed; true', `${same49.slice(0, 2)} ${note49.slice(0, 2)}: ${after49.join('; ')} (filed ${first49})`,
    same49.startsWith('ok|') && note49.startsWith('ok|') && after49.join('; ') === 'true/0; true/0/typo fixed; true' && first49.includes('/false') && !first49.includes('CHANGED'));

  // 55. Acres moved between the same two tanks (Sol r9): the record reads the same, but the lot amounts no longer fit.
  const P55 = mkProduct();
  const V55 = mkVehicle();
  const J55 = mkJob({ fields: [10], recipe: [{ product: P55, rate: 1 }], vehicle: V55 });
  const [L55a, L55b] = [nid(), nid()];
  for (const load of [L55a, L55b]) confirm(load, { vehicle: V55, jobs: [J55.job], finished: 200, inputs: [{ product: P55, amount: 20, job: J55.job, line: J55.lines[0] }] });
  const p55 = pass(J55.job, J55.fields[0], 10, [[L55a, 5], [L55b, 5]]);
  close(J55.job);
  addLot(p55, P55, 'LOT-55');
  const filed55 = () => val(`SELECT ar.total_acres||'|'||(ar.product_data->0->>'quantity')||'|'||(SELECT count(*) FROM public.application_record_lots l WHERE l.application_record_id=ar.id)
    FROM public.application_records ar WHERE ar.job_applied_record_id='${p55}';`);
  const before55 = filed55();
  const c55 = call(ADMIN, startExpr(J55.job, 'tank split was 8 and 2'), 'start 55');
  const split55 = editPassRaw(ADMIN, J55.job, p55, J55.fields[0], 10, [[L55a, 8], [L55b, 2]]);
  const fin55 = call(ADMIN, finishExpr(J55.job, c55.correction_id), 'finish 55');
  const kept55 = val(`SELECT h.action||':'||(h.lots->0->>'lot_number') FROM public.application_record_history h WHERE h.record->>'job_applied_record_id'='${p55}';`);
  caseResult(55, 'Acres moved between the same two tanks (5 and 5 to 8 and 2): same acres and amount on the record, so the typed lot goes to history and the record is listed',
    'edit ok; same acres and amount; lots 1 -> 0; review 1; history updated:LOT-55',
    `edit ${split55.slice(0, 2)}; ${before55} -> ${filed55()}; review ${fin55.lots_to_review.map((x) => x.reason).join(',')}; history ${kept55}`,
    split55.startsWith('ok|') && before55.endsWith('|1') && filed55() === before55.replace(/1$/, '0') && fin55.lots_to_review.length === 1 && kept55 === 'updated:LOT-55');

  // 56. Acres moved between two fields: the job's product total is the same, but each field may have its own payer.
  const P56 = mkProduct();
  const V56 = mkVehicle();
  const J56 = mkJob({ fields: [10, 10], recipe: [{ product: P56, rate: 1 }], vehicle: V56 });
  const L56 = nid();
  confirm(L56, { vehicle: V56, jobs: [J56.job], finished: 400, inputs: [{ product: P56, amount: 20, job: J56.job, line: J56.lines[0] }] });
  const p56a = pass(J56.job, J56.fields[0], 10, [[L56, 10]], { hour: '08' });
  const p56b = pass(J56.job, J56.fields[1], 9.6, [[L56, 9.6]], { hour: '10' });
  close(J56.job);
  const c56 = call(ADMIN, startExpr(J56.job, 'acres typed on the wrong field'), 'start 56');
  const edits56 = [editPassRaw(ADMIN, J56.job, p56a, J56.fields[0], 9.6, [[L56, 9.6]], { hour: '08' }), editPassRaw(ADMIN, J56.job, p56b, J56.fields[1], 10, [[L56, 10]], { hour: '10' })];
  const fin56 = call(ADMIN, finishExpr(J56.job, c56.correction_id), 'finish 56');
  const c56b = call(ADMIN, startExpr(J56.job, 'opened by mistake'), 'start 56b');
  const fin56b = call(ADMIN, finishExpr(J56.job, c56b.correction_id), 'finish 56b');
  caseResult(56, 'Acres moved between two fields of a job, same total: a usage change; a correction that changes nothing is not',
    'edits ok; billable 19.6 -> 19.6; usage_changed true, then false',
    `edits ${edits56.map((x) => x.slice(0, 2)).join('/')}; billable ${fin56.billable_before[0].billable} -> ${fin56.billable_after[0].billable}; usage_changed ${fin56.usage_changed}, then ${fin56b.usage_changed}`,
    edits56.every((x) => x.startsWith('ok|')) && Number(fin56.billable_before[0].billable) === 19.6 && Number(fin56.billable_after[0].billable) === 19.6
      && fin56.usage_changed === true && fin56b.usage_changed === false);

  // 57. Sol r10 HIGH: a lot editor opened before a correction added a product cannot save over the lot entered since. The
  // editor builds its boxes from the record it read; Save replaces every lot, so the database must see that the record moved.
  const P57 = mkProduct();
  const P57add = mkProduct();
  const V57 = mkVehicle();
  const J57 = mkJob({ fields: [10], recipe: [{ product: P57, rate: 1 }], vehicle: V57 });
  const L57 = nid();
  confirm(L57, { vehicle: V57, jobs: [J57.job], finished: 200, inputs: [{ product: P57, amount: 10, job: J57.job, line: J57.lines[0] }] });
  const p57 = pass(J57.job, J57.fields[0], 10, [[L57, 10]]);
  close(J57.job);
  const rec57 = val(`SELECT id::text FROM public.application_records WHERE job_applied_record_id='${p57}';`);
  const lotState = (rec, actor = ADMIN) => call(actor, `public.get_application_record_lot_state('${rec}'::uuid)`, `lot state ${rec}`);
  // The old editor reads the current lot ids when it saves, so only the record's own version can warn it.
  const lotSaveWith = (rec, lots, version, key, actor = ADMIN) => rpc(actor, `public.set_application_record_lots('${rec}'::uuid,${q(JSON.stringify(lots))}::jsonb,NULL,
    (SELECT COALESCE(jsonb_object_agg(l.id,l.source_receiving_record_id),'{}'::jsonb) FROM public.application_record_lots l WHERE l.application_record_id='${rec}'),${q(key)},
    ${version === null ? 'NULL' : q(version)})`);
  const lotCount57 = () => val(`SELECT count(*) FROM public.application_record_lots WHERE application_record_id='${rec57}';`);
  const open57 = lotState(rec57);
  const c57 = call(ADMIN, startExpr(J57.job, 'a product was left off the tank'), 'start 57');
  const mid57 = lotState(rec57);
  const midSave57 = lotSaveWith(rec57, [], mid57.version, 'lot57-mid');
  call(ADMIN, correctExpr(L57, [{ product: P57, amount: 10, job: J57.job, line: J57.lines[0] }, { product: P57add, amount: 5, job: J57.job }]), 'tank 57');
  call(ADMIN, finishExpr(J57.job, c57.correction_id), 'finish 57');
  const fresh57 = lotState(rec57);
  const added57 = lotSaveWith(rec57, [{ product_id: P57add, lot_number: 'LOT-57B', quantity_from_lot: 1, unit: 'gal' }], fresh57.version, 'lot57-b');
  const old57 = lotSaveWith(rec57, [], open57.version, 'lot57-old');
  const none57 = lotSaveWith(rec57, [{ product_id: P57add, lot_number: 'LOT-57B', quantity_from_lot: 1, unit: 'gal' }], null, 'lot57-none');
  const again57 = lotState(rec57);
  const edit57 = lotSaveWith(rec57, [{ product_id: P57add, lot_number: 'LOT-57B-FIXED', quantity_from_lot: 1, unit: 'gal' }], again57.version, 'lot57-edit');
  caseResult(57, 'A lot editor opened before a correction added a product: its saved version is refused and the lot entered since survives; no version is refused too; the editor read shows the mark and the new product',
    'mark false -> true -> false; product added; fresh save ok; old version STALE; no version STALE; lot kept; same version on a second read; next fresh save ok',
    `mark ${open57.being_corrected} -> ${mid57.being_corrected} -> ${fresh57.being_corrected}; products ${open57.product_data.length} -> ${fresh57.product_data.length}; ${added57.slice(0, 2)}; ${old57.slice(0, 80)}; ${none57.slice(0, 80)}; lots ${lotCount57()}; ${again57.version === fresh57.version}; ${edit57.slice(0, 2)}`,
    open57.being_corrected === false && mid57.being_corrected === true && fresh57.being_corrected === false
      && open57.product_data.length === 1 && fresh57.product_data.some((x) => x.product_id === P57add)
      && refused(midSave57, 'APPLICATION_RECORD_BEING_CORRECTED')
      && open57.version !== fresh57.version && added57.startsWith('ok|') && refused(old57, 'APPLICATION_RECORD_LOTS_STALE')
      && refused(none57, 'APPLICATION_RECORD_LOTS_STALE') && lotCount57() === '1' && again57.version === fresh57.version
      && again57.lots.length === 1 && again57.lots[0].lot_number === 'LOT-57B' && edit57.startsWith('ok|'));

  // 58. The editor read follows the same people as the save, and a record that does not exist is refused.
  const readApplicator58 = rpc(APP, `public.get_application_record_lot_state('${rec57}'::uuid)`, { commit: false });
  const readRep58 = rpc(REP, `public.get_application_record_lot_state('${rec57}'::uuid)`, { commit: false });
  const readMissing58 = rpc(ADMIN, `public.get_application_record_lot_state('${nid()}'::uuid)`, { commit: false });
  const readAnon58 = attemptAnon(`SELECT public.get_application_record_lot_state('${rec57}'::uuid)`);
  caseResult(58, 'The lot editor read is for admin and sales only, and a missing record is refused',
    'applicator INSUFFICIENT_ROLE; rep ok; missing NOT_FOUND; anon refused',
    `${readApplicator58.slice(0, 60)}; ${readRep58.slice(0, 2)}; ${readMissing58.slice(0, 60)}; anon ${readAnon58.status}`,
    refused(readApplicator58, 'INSUFFICIENT_ROLE') && readRep58.startsWith('ok|') && refused(readMissing58, 'APPLICATION_RECORD_NOT_FOUND') && readAnon58.status !== 0);

  // 59. "Usage changed" also sees acres moved between fields on a job that has only grower-supplied products (no billable row).
  const P59 = mkProduct();
  const V59 = mkVehicle();
  const J59 = mkJob({ fields: [10, 10], recipe: [{ product: P59, rate: 1, cs: true }], vehicle: V59 });
  const L59 = nid();
  confirm(L59, { vehicle: V59, jobs: [J59.job], finished: 400, inputs: [{ product: P59, amount: 20, job: J59.job, line: J59.lines[0] }] });
  const p59a = pass(J59.job, J59.fields[0], 10, [[L59, 10]], { hour: '08' });
  const p59b = pass(J59.job, J59.fields[1], 9.6, [[L59, 9.6]], { hour: '10' });
  close(J59.job);
  const c59 = call(ADMIN, startExpr(J59.job, 'acres typed on the wrong field'), 'start 59');
  const edits59 = [editPassRaw(ADMIN, J59.job, p59a, J59.fields[0], 9.6, [[L59, 9.6]], { hour: '08' }), editPassRaw(ADMIN, J59.job, p59b, J59.fields[1], 10, [[L59, 10]], { hour: '10' })];
  const fin59 = call(ADMIN, finishExpr(J59.job, c59.correction_id), 'finish 59');
  const c59b = call(ADMIN, startExpr(J59.job, 'opened by mistake'), 'start 59b');
  const fin59b = call(ADMIN, finishExpr(J59.job, c59b.correction_id), 'finish 59b');
  const shown59 = call(ADMIN, `public.get_field_job_usage('${J59.job}'::uuid)`, 'usage 59').corrections.map((c) => c.usage_changed).join(',');
  caseResult(59, 'Acres moved between two fields of a job with only grower-supplied products: a usage change, though nothing bills by product; an empty correction is not',
    'edits ok; no billable rows; usage_changed true, then false; the job screen read agrees (newest first: false,true)',
    `edits ${edits59.map((x) => x.slice(0, 2)).join('/')}; billable rows ${fin59.billable_before.length}/${fin59.billable_after.length}; usage_changed ${fin59.usage_changed}, then ${fin59b.usage_changed}; job read ${shown59}`,
    edits59.every((x) => x.startsWith('ok|')) && fin59.billable_before.length === 0 && fin59.billable_after.length === 0
      && fin59.usage_changed === true && fin59b.usage_changed === false && shown59 === 'false,true');

  // 60. A second correction that changes nothing on a job a correction already emptied keeps the first one's date, person and reason.
  const P60 = mkProduct();
  const V60 = mkVehicle();
  const J60 = mkJob({ fields: [10], recipe: [{ product: P60, rate: 1 }], vehicle: V60, createdBy: REP });
  const L60 = nid();
  confirm(L60, { vehicle: V60, jobs: [J60.job], inputs: [{ product: P60, amount: 10, job: J60.job, line: J60.lines[0] }], finished: 200 });
  const p60 = pass(J60.job, J60.fields[0], 10, [[L60, 10]]);
  close(J60.job);
  const c60 = call(REP, startExpr(J60.job, 'rained out; ticket was wrong'), 'start 60');
  call(REP, `public.review_field_work_pass('${p60}'::uuid,'removed','not sprayed',(SELECT entry_version FROM public.job_applied_records WHERE id='${p60}'),'rv60')`, 'remove 60');
  call(REP, finishExpr(J60.job, c60.correction_id), 'finish 60');
  const mark60 = () => val(`SELECT field_ended_unsprayed_at::text||'|'||field_ended_unsprayed_by::text||'|'||field_ended_unsprayed_reason FROM public.jobs WHERE id='${J60.job}';`);
  const first60 = mark60();
  const c60b = call(ADMIN, startExpr(J60.job, 'looked again, nothing to change'), 'start 60b');
  const fin60b = call(ADMIN, finishExpr(J60.job, c60b.correction_id), 'finish 60b');
  const second60 = mark60();
  caseResult(60, 'A second correction that changes nothing on a job already ended unsprayed leaves its date, person and reason as they were',
    'still ended unsprayed; mark unchanged (first correction\'s reason)', `ended ${fin60b.ended_unsprayed}; ${first60 === second60 ? 'unchanged' : `${first60} -> ${second60}`}`,
    fin60b.ended_unsprayed === true && first60 === second60 && second60.endsWith('|rained out; ticket was wrong'));

  // 50. A product first priced during a correction uses the tier the job was priced at, not the customer's tier today.
  const P50 = mkProduct();
  const P50add = mkProduct();
  const V50 = mkVehicle();
  const J50 = mkJob({ fields: [10], recipe: [{ product: P50, rate: 1 }], vehicle: V50 });
  const L50 = nid();
  confirm(L50, { vehicle: V50, jobs: [J50.job], finished: 200, inputs: [{ product: P50, amount: 10, job: J50.job, line: J50.lines[0] }] });
  pass(J50.job, J50.fields[0], 10, [[L50, 10]]);
  close(J50.job);
  psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.products SET tier2_price=9 WHERE id='${P50add}';
    UPDATE public.customers SET assigned_tier=2 WHERE id='${CUSTOMER}'; COMMIT;`);
  const c50 = call(ADMIN, startExpr(J50.job, 'a product was left off the tank'), 'start 50');
  call(ADMIN, correctExpr(L50, [{ product: P50, amount: 10, job: J50.job, line: J50.lines[0] }, { product: P50add, amount: 5, job: J50.job }]), 'tank 50');
  const mid50 = val(`SELECT customer_tier FROM public.field_job_price_snapshots WHERE job_id='${J50.job}' AND product_id='${P50add}';`);
  call(ADMIN, finishExpr(J50.job, c50.correction_id), 'finish 50');
  const tiers50 = val(`SELECT string_agg(customer_tier||':'||unit_price_cents, ',' ORDER BY product_id) FROM public.field_job_price_snapshots WHERE job_id='${J50.job}';`);
  psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.customers SET assigned_tier=1 WHERE id='${CUSTOMER}'; COMMIT;`);
  caseResult(50, 'A product added to the tank by a correction after the customer moved to tier 2 is priced at the tier 1 the job was priced at',
    'tank fix wrote tier 2; after Finish both tier 1 at 1250', `tank fix tier ${mid50}; after ${tiers50}`, mid50 === '2' && tiers50 === '1:1250,1:1250');

  // 52. The same when the tank fix began before Start and only went through after it: its clock time is older than the correction.
  const P52 = mkProduct();
  const P52add = mkProduct();
  const V52 = mkVehicle();
  const J52 = mkJob({ fields: [10], recipe: [{ product: P52, rate: 1 }], vehicle: V52 });
  const L52 = nid();
  confirm(L52, { vehicle: V52, jobs: [J52.job], finished: 200, inputs: [{ product: P52, amount: 10, job: J52.job, line: J52.lines[0] }] });
  pass(J52.job, J52.fields[0], 10, [[L52, 10]]);
  close(J52.job);
  psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.products SET tier2_price=9 WHERE id='${P52add}';
    UPDATE public.customers SET assigned_tier=2 WHERE id='${CUSTOMER}'; COMMIT;`);
  const early52 = startSql(prepareConcurrentSql(ADMIN, `SELECT ${correctExpr(L52, [{ product: P52, amount: 10, job: J52.job, line: J52.lines[0] }, { product: P52add, amount: 5, job: J52.job }])} INTO r;`, 'f25-early-fix', { beforeMs: 2500 }));
  assert.ok(await waitForDatabaseEvent('f25-early-fix', "wait_event='PgSleep'"), 'the early tank fix is waiting');
  const c52 = call(ADMIN, startExpr(J52.job, 'a product was left off the tank'), 'start 52');
  const fix52 = raceNotices([await early52])[0];
  const older52 = val(`SELECT sn.created_at<c.opened_at FROM public.field_job_price_snapshots sn, public.field_job_corrections c WHERE sn.job_id='${J52.job}' AND sn.product_id='${P52add}' AND c.id='${c52.correction_id}';`);
  call(ADMIN, finishExpr(J52.job, c52.correction_id), 'finish 52');
  const tiers52 = val(`SELECT string_agg(customer_tier||':'||unit_price_cents, ',' ORDER BY product_id) FROM public.field_job_price_snapshots WHERE job_id='${J52.job}';`);
  psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.customers SET assigned_tier=1 WHERE id='${CUSTOMER}'; COMMIT;`);
  caseResult(52, 'A tank fix that began before Start and saved after it: the product it adds is still priced at the tier the job was priced at',
    'fix ok, price row older than the correction; after Finish both tier 1 at 1250', `fix ${fix52.slice(0, 2)}, older ${older52}; after ${tiers52}`,
    fix52.startsWith('ok') && older52 === 't' && tiers52 === '1:1250,1:1250');

  // 53. The agreed late-pass rule: another job's work on a shared tank is saved after this job was invoiced; the invoice stays.
  const P53 = mkProduct();
  const V53 = mkVehicle();
  const J53 = mkJob({ fields: [10], recipe: [{ product: P53, rate: 1 }], vehicle: V53 });
  const J53b = mkJob({ fields: [10], recipe: [{ product: P53, rate: 1 }], vehicle: V53, createdBy: REP });
  const L53 = nid();
  confirm(L53, { vehicle: V53, jobs: [J53.job, J53b.job], finished: 200, inputs: [{ product: P53, amount: 22, job: J53.job, line: J53.lines[0] }] });
  pass(J53.job, J53.fields[0], 10, [[L53, 10]]);
  const p53b = pass(J53b.job, J53b.fields[0], 10, [[L53, 10]], { hour: '11' });
  close(J53.job);
  call(REP, decideExpr(J53.job, P53, 'actual', line(usage(J53.job), P53).state), 'decide 53');
  const before53 = line(usage(J53.job), P53);
  const INV53 = nid();
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,due_date,total_amount_cents,created_by,posted_at)
      SELECT '${INV53}','F25-INV-53',j.customer_id,'field_application','posted','${DAY}','${DAY}',13750,'${ADMIN}',now() FROM public.jobs j WHERE j.id='${J53.job}';
    UPDATE public.jobs SET status='invoiced', invoice_id='${INV53}' WHERE id='${J53.job}'; COMMIT;`);
  const invoice53 = () => val(`SELECT md5(to_jsonb(i)::text)||(SELECT j.invoice_id::text||j.status FROM public.jobs j WHERE j.id='${J53.job}') FROM public.invoices i WHERE i.id='${INV53}';`);
  const inv53 = invoice53();
  const remove53 = rpc(REP, `public.review_field_work_pass('${p53b}'::uuid,'removed','not sprayed',(SELECT entry_version FROM public.job_applied_records WHERE id='${p53b}'),'rv53')`);
  const after53 = line(usage(J53.job), P53);
  const repDecide53 = rpc(REP, decideExpr(J53.job, P53, 'actual', after53.state));
  const audit53 = val(`SELECT string_agg(decision||':'||reason, ',') FROM public.job_applied_record_reviews WHERE application_record_id='${p53b}';`);
  caseResult(53, 'Another job sharing the tank removes a pass after this job was invoiced: saved and audited there, the invoice unchanged, this job\'s decision no longer current, a rep still refused here',
    'billable 11 -> none, actual 11 -> 22; removal ok (removed:not sprayed); invoice same; rep FIELD_JOB_INVOICED_ADMIN_ONLY',
    `billable ${before53.billable} -> ${after53.billable}, actual ${Number(before53.actual)} -> ${Number(after53.actual)}; removal ${remove53.slice(0, 2)} (${audit53}); invoice ${invoice53() === inv53 ? 'same' : 'changed'}; rep ${repDecide53.split(':')[0].split('|').at(-1)}`,
    Number(before53.billable) === 11 && after53.billable === null && Number(after53.actual) === 22 && remove53.startsWith('ok|') && audit53 === 'removed:not sprayed'
      && invoice53() === inv53 && refused(repDecide53, 'FIELD_JOB_INVOICED_ADMIN_ONLY'));

  // 54. Access taken away during a correction: every write holds the caller's staff record from its access check until it is saved.
  const P54 = mkProduct();
  const V54 = mkVehicle();
  const J54 = mkJob({ fields: [10], recipe: [{ product: P54, rate: 1 }], vehicle: V54 });
  const L54 = nid();
  confirm(L54, { vehicle: V54, jobs: [J54.job], finished: 200, inputs: [{ product: P54, amount: 10, job: J54.job, line: J54.lines[0] }] });
  const p54 = pass(J54.job, J54.fields[0], 10, [[L54, 10]]);
  close(J54.job);
  const INV54 = nid();
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,due_date,total_amount_cents,created_by,posted_at)
      SELECT '${INV54}','F25-INV-54',j.customer_id,'field_application','posted','${DAY}','${DAY}',12500,'${ADMIN}',now() FROM public.jobs j WHERE j.id='${J54.job}';
    UPDATE public.jobs SET status='invoiced', invoice_id='${INV54}' WHERE id='${J54.job}'; COMMIT;`);
  const c54 = call(ADMIN, startExpr(J54.job, 'acres were 9'), 'start 54');
  // Not invoiced, and neither the job nor the pass is the admin's own.
  const J54b = mkJob({ fields: [10], recipe: [{ product: P54, rate: 1 }], vehicle: V54, createdBy: REP2 });
  const L54b = nid();
  confirm(L54b, { vehicle: V54, jobs: [J54b.job], finished: 200, inputs: [{ product: P54, amount: 10, job: J54b.job, line: J54b.lines[0] }] });
  const p54b = pass(J54b.job, J54b.fields[0], 10, [[L54b, 10]]);
  close(J54b.job);
  const c54b = call(ADMIN, startExpr(J54b.job, 'acres were 9'), 'start 54b');
  const setRole54 = (role) => psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.profiles SET role='${role}' WHERE id='${ADMIN}'; COMMIT;`);
  const state54 = () => val(`SELECT md5(string_agg(to_jsonb(r)::text,',' ORDER BY r.id))||(SELECT md5(string_agg(l.current_revision_id::text,',' ORDER BY l.id)) FROM public.field_loads l WHERE l.id IN ('${L54}','${L54b}'))
    ||(SELECT count(*) FROM public.job_applied_record_reviews v WHERE v.application_record_id IN ('${p54}','${p54b}'))||(SELECT sum(i.quantity_available) FROM public.inventory i WHERE i.product_id='${P54}')
    FROM public.job_applied_records r WHERE r.job_id IN ('${J54.job}','${J54b.job}');`);
  // Holds the transaction until the named session waits on a lock (at most 30 seconds), so a slow computer cannot miss it.
  const holdUntilWaiting = (name) => `DO $hold$ BEGIN FOR i IN 1..300 LOOP PERFORM pg_stat_clear_snapshot();
      IF EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='${name}' AND state='active' AND wait_event_type='Lock') THEN RAISE NOTICE 'SEEN_WAITING'; EXIT; END IF;
      PERFORM pg_sleep(0.1); END LOOP; END $hold$;`;
  const holding = (name) => waitForDatabaseEvent(name, "query LIKE 'DO $hold$%'", 30000);
  async function revokedFirst(role, statement, suffix) {
    // The access change has started and is not yet saved when the call checks access: the call waits, then sees it.
    const change = startSql(`BEGIN; SELECT set_config('application_name','f25-${suffix}-role',true); SET LOCAL session_replication_role=replica;
      UPDATE public.profiles SET role='${role}' WHERE id='${ADMIN}'; ${holdUntilWaiting(`f25-${suffix}`)} COMMIT;`);
    try {
      assert.ok(await holding(`f25-${suffix}-role`), `${suffix}: the access change is under way`);
      const results = await Promise.all([change, startSql(prepareConcurrentSql(ADMIN, `SELECT ${statement} INTO r;`, `f25-${suffix}`, { beforeMs: 0 }))]);
      return `${results[0].stderr.includes('SEEN_WAITING') ? '' : 'NO WAIT '}${raceNotices(results)[1]}`;
    } finally { await change; setRole54('admin'); }
  }
  async function revokedDuring(lockSql, statement, suffix) {
    // The call has checked access and waits on someone else's save: the access change waits until the call is saved.
    const holder = startSql(`BEGIN; SELECT set_config('application_name','f25-${suffix}-holder',true); ${lockSql}; ${holdUntilWaiting(`f25-${suffix}-role`)} COMMIT;`);
    assert.ok(await holding(`f25-${suffix}-holder`), `${suffix}: the lock is held`);
    const call54 = startSql(prepareConcurrentSql(ADMIN, `SELECT ${statement} INTO r;`, `f25-${suffix}`, { beforeMs: 0 }));
    const callWaited = await waitForDatabaseEvent(`f25-${suffix}`, "wait_event_type='Lock'", 15000);
    const change = startSql(`BEGIN; SELECT set_config('application_name','f25-${suffix}-role',true); SET LOCAL session_replication_role=replica;
      UPDATE public.profiles SET role='sales_rep' WHERE id='${ADMIN}'; COMMIT;`);
    try {
      const results = await Promise.all([holder, call54, change]);
      const after = val(`SELECT role FROM public.profiles WHERE id='${ADMIN}';`);
      return `${callWaited ? '' : 'CALL NO WAIT '}${results[0].stderr.includes('SEEN_WAITING') ? '' : 'CHANGE NO WAIT '}${raceNotices(results)[1].slice(0, 2)}/${after}`;
    } finally { setRole54('admin'); }
  }
  const ver54 = (id) => `(SELECT entry_version FROM public.job_applied_records WHERE id='${id}')`;
  const lotRec54 = val(`SELECT id FROM public.application_records WHERE source_type='job' AND source_id='${J52.job}' LIMIT 1;`);
  const before54 = state54();
  const got54 = [
    await revokedFirst('sales_rep', saveExpr(J54.job, payload(J54.fields[0], 9, [[L54, 9]]), 'dg-edit', p54), 'dg-edit'),
    await revokedFirst('sales_rep', saveExpr(J54.job, payload(J54.fields[0], 1, [[L54, 1]], { hour: '14' }), 'dg-new'), 'dg-new'),
    await revokedFirst('sales_rep', finishExpr(J54.job, c54.correction_id), 'dg-finish'),
    await revokedFirst('sales_rep', saveExpr(J54b.job, payload(J54b.fields[0], 9, [[L54b, 9]]), 'dg-other', p54b), 'dg-other'),
    await revokedFirst('sales_rep', `public.review_field_work_pass('${p54b}'::uuid,'removed','not sprayed',${ver54(p54b)},'dg-remove')`, 'dg-remove'),
    await revokedFirst('sales_rep', correctExpr(L54b, [{ product: P54, amount: 12, job: J54b.job, line: J54b.lines[0] }]), 'dg-tank'),
    await revokedFirst('applicator', startExpr(J52.job, 'again'), 'dg-start'),
    await revokedFirst('applicator', `public.set_application_record_lots('${lotRec54}'::uuid,'[]'::jsonb,NULL,'{}'::jsonb,'dg-lots','no-version')`, 'dg-lots'),
  ];
  const same54 = state54() === before54;
  const during54 = [
    await revokedDuring(`SELECT 1 FROM public.field_loads WHERE id='${L54b}' FOR UPDATE`, saveExpr(J54b.job, payload(J54b.fields[0], 9, [[L54b, 9]]), 'dd-edit', p54b), 'dd-edit'),
    // Finish waits on a filed spray record someone has open in the lot editor.
    await revokedDuring(`SELECT 1 FROM public.application_records WHERE source_type='job' AND source_id='${J54b.job}' FOR UPDATE`, finishExpr(J54b.job, c54b.correction_id), 'dd-finish'),
  ];
  const good54 = [editPassRaw(ADMIN, J54.job, p54, J54.fields[0], 9, [[L54, 9]]), rpc(ADMIN, finishExpr(J54.job, c54.correction_id))];
  const kept54 = val(`SELECT count(*) FROM public.application_record_history WHERE job_id IN ('${J54.job}','${J54b.job}');`);
  const want54 = ['FIELD_JOB_INVOICED_ADMIN_ONLY', 'FIELD_JOB_INVOICED_ADMIN_ONLY', 'FIELD_JOB_INVOICED_ADMIN_ONLY', 'FIELD_PASS_EDITOR', 'FIELD_WORK_REMOVE_ROLE',
    'FIELD_LOAD_LINKED_CORRECTION_ADMIN', 'FIELD_WORK_OFFICE_ONLY', 'INSUFFICIENT_ROLE'];
  caseResult(54, 'Access taken away during a correction: a change already under way is seen by the pass edit, new pass, Finish, another person\'s pass, the removal, the tank fix, Start and the lot save (all refused, nothing changed); once a save or Finish has checked access, the change waits until it is saved',
    `${want54.join(', ')}; unchanged; during ok/sales_rep twice; 2 ok, 2 originals kept`,
    `${got54.map((x) => x.replace(/^error\|/, '').split(':')[0].slice(0, 60)).join(', ')}; ${same54 ? 'unchanged' : 'CHANGED'}; during ${during54.join(' ')}; ${good54.filter((x) => x.startsWith('ok|')).length} ok, ${kept54} originals kept`,
    got54.every((x, i) => x.startsWith(`error|${want54[i]}`)) && same54 && during54.every((x) => x === 'ok/sales_rep') && good54.every((x) => x.startsWith('ok|')) && kept54 === '2');

  // 51. A finished correction is final and none can be deleted, even by the database owner.
  const owner51 = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: `BEGIN; ${sql}; ROLLBACK;`, allowFailure: true });
  const final51 = [`UPDATE public.field_job_corrections SET reason='changed' WHERE id='${c50.correction_id}'`, `DELETE FROM public.field_job_corrections WHERE id='${c50.correction_id}'`].map((sql) => owner51(sql).stderr.includes('FIELD_25_CORRECTION_FINAL'));
  caseResult(51, 'A finished correction cannot be changed or deleted, even by the owner', 'refused twice', final51.join(','), final51.every(Boolean));

  // 44. A 2.2 record filed with no products (its tank held none) does not keep a correction from finishing; a changed pass on
  // such a tank is still refused (case 27).
  const P44 = mkProduct();
  const V44 = mkVehicle();
  const J44 = mkJob({ fields: [10], recipe: [{ product: P44, rate: 1 }], vehicle: V44 });
  const L44 = nid();
  confirm(L44, { vehicle: V44, jobs: [J44.job], inputs: [{ product: P44, amount: 10, job: J44.job, line: J44.lines[0] }], finished: 100 });
  const p44 = pass(J44.job, J44.fields[0], 10, [[L44, 10]]);
  close(J44.job);
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.field_load_inputs SET input_amount=0,stock_amount=0 WHERE revision_id=(SELECT current_revision_id FROM public.field_loads WHERE id='${L44}');
    UPDATE public.application_records SET product_data='[]'::jsonb WHERE job_applied_record_id='${p44}'; COMMIT;`);
  const c44 = call(ADMIN, startExpr(J44.job, 'opened by mistake'), 'start 44');
  const fin44 = rpc(ADMIN, finishExpr(J44.job, c44.correction_id));
  const rec44 = val(`SELECT ar.product_data::text||'|'||ar.being_corrected||'|'||(SELECT count(*) FROM public.application_record_history h WHERE h.job_id='${J44.job}') FROM public.application_records ar WHERE ar.job_applied_record_id='${p44}';`);
  caseResult(44, 'An unchanged Finish on a record filed in 2.2 with no products finishes, and leaves the record as it was',
    'finish ok; []|false|0', `finish ${fin44.slice(0, 90)}; ${rec44}`, fin44.startsWith('ok|') && rec44 === '[]|false|0');

  // ---------------------------------------------------------------------------------------------------------------
  // 27 + 18. An emptied tank is refused at Finish; the reverse refuses while a correction is open, then restores 2.2.
  // ---------------------------------------------------------------------------------------------------------------
  const P27 = mkProduct();
  const V27 = mkVehicle();
  const J27 = mkJob({ fields: [10], recipe: [{ product: P27, rate: 1 }], vehicle: V27 });
  const L27 = nid();
  confirm(L27, { vehicle: V27, jobs: [J27.job], inputs: [{ product: P27, amount: 10, job: J27.job, line: J27.lines[0] }], finished: 200 });
  pass(J27.job, J27.fields[0], 10, [[L27, 10]]);
  close(J27.job);
  const c27 = call(ADMIN, startExpr(J27.job), 'start 27');
  emptyTank(L27, { product: P27, amount: 0, job: J27.job, line: J27.lines[0] });
  const empty27 = rpc(ADMIN, finishExpr(J27.job, c27.correction_id));
  caseResult(27, 'Finish refuses a sprayed pass whose tank now holds no product', 'FIELD_JOB_CLOSE_PRODUCTS_EMPTY',
    empty27.split(':')[0].split('|').at(-1), refused(empty27, 'FIELD_JOB_CLOSE_PRODUCTS_EMPTY'));

  // A 2.2-style job left open, closed after the reverse with the restored 2.2 close.
  const P18 = mkProduct();
  const V18 = mkVehicle();
  const J18 = mkJob({ fields: [10], recipe: [{ product: P18, rate: 1 }], vehicle: V18 });
  const L18 = nid();
  confirm(L18, { vehicle: V18, jobs: [J18.job], inputs: [{ product: P18, amount: 10, job: J18.job, line: J18.lines[0] }], finished: 200 });
  pass(J18.job, J18.fields[0], 10, [[L18, 10]]);
  const reverseSql = readFileSync(REVERSE, 'utf8').replaceAll('\r\n', '\n');
  const runReverse = () => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: reverseSql, allowFailure: true });
  beforeReverse();
  const rev1 = runReverse();
  const stillThere = val(`SELECT to_regprocedure('public.get_field_job_usage(uuid)') IS NOT NULL;`);
  call(ADMIN, correctExpr(L27, [{ product: P27, amount: 10, job: J27.job, line: J27.lines[0] }]), 'refill tank');
  call(ADMIN, finishExpr(J27.job, c27.correction_id), 'finish 27');
  const rev2 = runReverse();
  const gone = val(`SELECT count(*) FROM pg_proc WHERE proname IN ('get_field_job_usage','finish_field_job_correction','_field_job_usage_lines');`);
  const tablesKept = val(`SELECT count(*) FROM public.field_job_corrections;`);
  const close18 = rpc(ADMIN, `public.close_field_job('${J18.job}'::uuid,'close18-after-reverse')`);
  caseResult(18, 'Reverse: refused while a correction is open; then restores the 2.2 bodies (md5 checked inside), drops the new functions, keeps the rows; 2.2 close works',
    'first refused, functions kept; second ok, 0 functions left, corrections kept, close ok',
    `first ${rev1.status} ${(rev1.stderr.match(/FIELD_25_REVERSE[^\n]*/) ?? [''])[0].slice(0, 60)}, kept ${stillThere}; second ${rev2.status}${rev2.status ? ` ${(rev2.stderr.match(/(ERROR|FIELD_25)[^\n]*/) ?? [''])[0].slice(0, 120)}` : ''}, left ${gone}, corrections ${tablesKept}, close ${close18.slice(0, 2)}`,
    rev1.status !== 0 && rev1.stderr.includes('correction is open') && stillThere === 't' && rev2.status === 0 && gone === '0'
      && Number(tablesKept) > 0 && close18.startsWith('ok|'));

  // ---------------------------------------------------------------------------------------------------------------
  // Race helpers (two real sessions).
  // ---------------------------------------------------------------------------------------------------------------
  function prepareConcurrentSql(uid, statement, name, { beforeMs = 80, holdAfterMs = 0 } = {}) {
    const before = beforeMs > 0 ? `SELECT pg_sleep(${beforeMs / 1000});` : '';
    const holdAfter = holdAfterMs > 0 ? `SELECT pg_sleep(${holdAfterMs / 1000});` : '';
    return `BEGIN;
      SELECT set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}',true);
      SELECT set_config('request.jwt.claim.sub','${uid}',true);
      SELECT set_config('application_name',${q(name)},true);
      ${before}
      DO $race$ DECLARE r jsonb; BEGIN SET LOCAL ROLE authenticated;
        ${statement}
        RESET ROLE; RAISE NOTICE 'RACE_RESULT|ok|%',COALESCE(r::text,'<null>');
      EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'RACE_RESULT|error|%',SQLERRM; END $race$;
      ${holdAfter}
      COMMIT;`;
  }
  function startSql(sql) {
    const args = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (x) => { stdout += x; }); child.stderr.on('data', (x) => { stderr += x; });
    child.stdin.end(sql);
    return new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code) => resolve({ code, stdout, stderr })); });
  }
  async function waitForDatabaseEvent(applicationName, predicate, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    do {
      if (val(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name=${q(applicationName)} AND state='active' AND ${predicate});`) === 't') return true;
      await new Promise((resolve) => setTimeout(resolve, 15));
    } while (Date.now() < deadline);
    return false;
  }
  async function raceInOrder(firstStatement, firstUid, secondStatement, secondUid, suffix) {
    const firstName = `f25-${suffix}-first`;
    const secondName = `f25-${suffix}-second`;
    const first = startSql(prepareConcurrentSql(firstUid, firstStatement, firstName, { beforeMs: 0, holdAfterMs: 4000 }));
    const firstHeld = await waitForDatabaseEvent(firstName, "wait_event='PgSleep'");
    assert.ok(firstHeld, `${suffix}: first call did not reach its hold`);
    const second = startSql(prepareConcurrentSql(secondUid, secondStatement, secondName, { beforeMs: 50 }));
    const secondWaitedForLock = await waitForDatabaseEvent(secondName, "wait_event_type='Lock'");
    const results = await Promise.all([first, second]);
    return { results, secondWaitedForLock };
  }
  function raceNotices(results) {
    return results.map((r) => r.stderr.match(/RACE_RESULT\|([^\r\n]*)/)?.[1] ?? `exit:${r.code} ${r.stderr.slice(0, 200)}`);
  }
}
