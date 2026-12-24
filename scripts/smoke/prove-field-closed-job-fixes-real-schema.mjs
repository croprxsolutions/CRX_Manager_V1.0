#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270503070000_admin_reads_invoiced_tank.sql and for the pass edits
 * the job page now sends on a closed job. Contract: docs/plans/2026-12-24-field-closed-job-fixes-CONTRACT.md.
 *
 * Builds the production baseline plus every earlier migration in a container with no network, shows the refusal before the
 * candidate, applies it as one message, then runs each case as the real callers (authenticated role with the caller's JWT
 * claims). Invented data only.
 *
 *   node scripts/smoke/prove-field-closed-job-fixes-real-schema.mjs
 *
 * CLOSED_JOB_CONTAINER=<name> keeps the container and a template `cjf_base` (the state just before the candidate); a later
 * run with the same name starts again from it. CLOSED_JOB_LOG=<file> also writes the whole output there.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const KEEP = process.env.CLOSED_JOB_CONTAINER;
if (KEEP) process.env.UNDO_PATHS_CONTAINER = KEEP;
const H = await import('./undo-paths/harness.mjs');
const { attempt, applyAsOneMessage, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } = H;

const CANDIDATE = '20270503070000_admin_reads_invoiced_tank.sql';
const FILE = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const HASH = createHash('sha256').update(readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n')).digest('hex');
const OUT = [];
const CASES = [];
const say = (line) => { OUT.push(line); console.log(line); };
const adminSql = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: sql });

function prepareDatabase() {
  if (KEEP && docker(['inspect', NAME], { allowFailure: true }).status === 0) {
    assert.equal(adminSql("SELECT count(*) FROM pg_database WHERE datname='cjf_base';").stdout.trim(), '1', `${NAME} has no cjf_base template`);
    adminSql('DROP DATABASE IF EXISTS postgres WITH (FORCE);');
    adminSql('CREATE DATABASE postgres OWNER postgres TEMPLATE cjf_base;');
    say(`DATABASE_RESET_FROM_TEMPLATE container=${NAME}`);
    return;
  }
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  if (KEEP) {
    adminSql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='postgres' AND pid<>pg_backend_pid();
      CREATE DATABASE cjf_base TEMPLATE postgres;`);
    say(`TEMPLATE_CREATED container=${NAME}`);
  }
}

const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
let seq = 0x9000;
const nid = () => id((seq++).toString(16));
const MAIN = 'Main Warehouse';
const { admin: ADMIN, rep: REP, applicator: APP, driver: DRIVER } = USERS;
const INACTIVE_ADMIN = nid();
const DENIED_REP = nid();
const CUSTOMER = nid();
const DAY = '2026-11-20';

function check(number, name, expected, observed) {
  const pass = String(expected) === String(observed);
  CASES.push({ number, pass });
  say(`CASE ${String(number).padEnd(3)} ${pass ? 'PASS' : 'FAIL'} | ${name} | expected=${expected} | observed=${observed}`);
}
/** One signed-in call as the app makes it; 'ok|<json>' or the refusal. */
const rpc = (actor, expression, { commit = true } = {}) =>
  attempt(actor, `SET LOCAL ROLE authenticated; SELECT ${expression} INTO r; RESET ROLE; v:=r::text;`, { commit });
function call(actor, expression, label) {
  const raw = rpc(actor, expression);
  assert.ok(raw.startsWith('ok|'), `${label}: ${raw}`);
  return JSON.parse(raw.slice(3));
}
const code = (raw) => (raw.startsWith('ok|') ? 'ok' : (/[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+/.exec(raw) ?? [raw])[0]);
const val = scalar;

function mkProduct() {
  const p = nid();
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup,epa_registration)
      VALUES ('${p}','[CJF] Product ${p.slice(-4)}','liquid','Gal','Gal','gal',5,12.5,12.5,12.5,true,false,'EPA-${p.slice(-4)}'); COMMIT;
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order) VALUES ('${p}','${MAIN}',1000,0,0)
      ON CONFLICT(product_id,location) DO UPDATE SET quantity_available=1000;`);
  return p;
}
function mkVehicle() {
  const v = nid();
  psql(`INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${v}','[CJF] Rig ${v.slice(-4)}','ground','active');`);
  return v;
}
function mkJob({ acres, product, vehicle, createdBy = ADMIN }) {
  const job = nid(); const line = nid(); const fields = acres.map(() => nid());
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES
      ${fields.map((f, i) => `('${f}','${CUSTOMER}','[CJF] Field ${f.slice(-4)}',${acres[i]},true,'IA')`).join(',')}; COMMIT;
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
      VALUES ('${job}','CJF-${job.slice(-4)}','${CUSTOMER}','${DAY}','scheduled','${APP}','${vehicle}',${acres.reduce((s, a) => s + a, 0)},10,'${createdBy}',2026);
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ${fields.map((f, i) => `('${job}','${f}',${acres[i]},${i})`).join(',')};
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
      VALUES ('${line}','${job}','${product}',1,'gal',1,'gal',false,500,1250,0,'${MAIN}');`);
  assert.equal(val(`SELECT stock_path FROM public.jobs WHERE id='${job}';`), 'batch');
  return { job, fields, line, product };
}
const input = (j, amount) => q(JSON.stringify([{ product_id: j.product, amount, unit: 'gal', job_id: j.job, job_chemical_id: j.line }]));
function mix(load, { job, vehicle, amount, finished = 200, leftover = 0, disposition = 'ran_dry', actor = ADMIN }) {
  call(actor, `public.confirm_field_load('${load}'::uuid,'${vehicle}'::uuid,'[UNDO] Applicator',${finished},0,${leftover},'${disposition}',
    ARRAY['${job.job}'::uuid],${input(job, amount)}::jsonb,'mix-${load}')`, `mix ${load}`);
}
const revision = (load) => val(`SELECT current_revision_id::text FROM public.field_loads WHERE id='${load}';`);
const at = (day, hour) => `${day}T${hour}:00:00-06:00`;
function passBody(load, vehicle, field, acres, { day = DAY, rate = 10, extra = {} } = {}) {
  return { applicator_id: APP, vehicle_id: vehicle, field_id: field, start_at: at(day, '09'), end_at: at(day, '10'), carrier_rate_gpa: String(rate), crew_member_ids: [],
    rup_values: [], segments: [{ load_id: load, sprayed_revision_id: revision(load), observed_revision_id: revision(load), applied_acres: String(acres) }], ...extra };
}
const saveExpr = (job, body, key, record = null, version = null) => `public.save_field_work_pass('${job}'::uuid,${q(JSON.stringify(body))}::jsonb,
  ${record ? `'${record}'::uuid` : 'NULL'},${version ?? 'NULL'},NULL,${q(key)})`;
const correctExpr = (load, rev, job, amount, key) => `public.correct_field_load('${load}'::uuid,'${rev}'::uuid,'scale ticket',${input(job, amount)}::jsonb,${q(key)})`;
const readExpr = (load) => `public.get_field_load('${load}'::uuid)`;
const start = (actor, job) => call(actor, `public.start_field_job_correction('${job}'::uuid,'proof','start-${nid()}')`, 'start').correction_id;
const finish = (actor, job, correction) => call(actor, `public.finish_field_job_correction('${job}'::uuid,'${correction}'::uuid,'finish-${nid()}')`, 'finish');
const closeJob = (job) => call(ADMIN, `public.close_field_job('${job}'::uuid,'close-${job}')`, 'close');
const stock = (product) => Number(val(`SELECT quantity_available FROM public.inventory WHERE product_id='${product}' AND location='${MAIN}';`));
const ledger = (product) => val(`SELECT count(*)||' rows, net '||trim_scale(COALESCE(sum(quantity),0)) FROM public.inventory_transactions WHERE product_id='${product}';`);
/** Everything on the invoice and its link, as one mark. */
const invoiceMark = (job, invoice) => val(`SELECT md5((SELECT to_jsonb(i)::text FROM public.invoices i WHERE i.id='${invoice}')
  ||(SELECT COALESCE(string_agg(to_jsonb(it)::text,'|' ORDER BY it.id),'none') FROM public.invoice_items it WHERE it.invoice_id='${invoice}')
  ||(SELECT j.status||j.invoice_id::text FROM public.jobs j WHERE j.id='${job}'));`);
const priceMark = (job) => val(`SELECT md5(string_agg(to_jsonb(sn)::text,'|' ORDER BY sn.product_id)) FROM public.field_job_price_snapshots sn WHERE sn.job_id='${job}';`);
const priceDay = (job) => val(`SELECT captured_on::text FROM public.field_job_price_snapshots WHERE job_id='${job}';`);
const record = (pass) => JSON.parse(val(`SELECT jsonb_build_object('id',ar.id,'number',ar.record_number,'day',ar.application_date,'acres',ar.total_acres,'volume',ar.total_volume,
  'marked',ar.being_corrected,'product',ar.product_data->0->'quantity') FROM public.application_records ar WHERE ar.job_applied_record_id='${pass}';`) || 'null');

function markInvoiced(j) {
  const invoice = nid();
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,due_date,total_amount_cents,created_by,posted_at)
      VALUES ('${invoice}','CJF-INV-${invoice.slice(-4)}','${CUSTOMER}','field_application','posted','${DAY}','${DAY}',12500,'${ADMIN}',now());
    INSERT INTO public.invoice_items(invoice_id,product_id,description,quantity,unit_price_cents,extended_cents)
      VALUES ('${invoice}','${j.product}','proof line',10,1250,12500);
    UPDATE public.jobs SET status='invoiced', invoice_id='${invoice}' WHERE id='${j.job}'; COMMIT;`);
  return invoice;
}

function prove() {
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
      ('${INACTIVE_ADMIN}','cjf-inactive@example.invalid','{"full_name":"[CJF] Inactive Admin","role":"admin"}'::jsonb),
      ('${DENIED_REP}','cjf-denied@example.invalid','{"full_name":"[CJF] Jobs Denied Rep","role":"sales_rep"}'::jsonb);
    BEGIN; SET LOCAL session_replication_role=replica;
      UPDATE public.profiles SET is_active=false WHERE id='${INACTIVE_ADMIN}';
      UPDATE public.profiles SET denied_pages=ARRAY['jobs'] WHERE id='${DENIED_REP}';
      INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${CUSTOMER}','[CJF] Proof Farm',true,1); COMMIT;
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);

  // An invoiced job whose tank left 50 of 200 gallons to the next tank, on another job that is still open.
  const P1 = mkProduct(); const V1 = mkVehicle();
  const J1 = mkJob({ acres: [10], product: P1, vehicle: V1 });
  const J2 = mkJob({ acres: [10], product: P1, vehicle: V1 });
  const L1 = nid(); const L2 = nid();
  mix(L1, { job: J1, vehicle: V1, amount: 10, leftover: 50, disposition: 'carried', actor: APP });
  mix(L2, { job: J2, vehicle: V1, amount: 5, finished: 100 });
  const pass1 = call(APP, saveExpr(J1.job, passBody(L1, V1, J1.fields[0], 10), `pass-${nid()}`), 'pass 1').record_id;
  // A closed job that is not invoiced: one field sprayed, the other closed as skipped although it was sprayed too.
  const P3 = mkProduct(); const V3 = mkVehicle();
  const J3 = mkJob({ acres: [10, 12], product: P3, vehicle: V3, createdBy: REP });
  const L3 = nid();
  mix(L3, { job: J3, vehicle: V3, amount: 20, finished: 220 });
  const pass3 = call(APP, saveExpr(J3.job, passBody(L3, V3, J3.fields[0], 10, { extra: { notes: 'windy corner', beginning_tach: '101.5', end_tach: '103',
    start_weather: { time: '09:00', temp_f: '61', wind_direction: 'NW', wind_mph: '7', humidity_pct: '55', source: 'manual' },
    end_weather: { time: '10:00', temp_f: '64', wind_direction: 'W', wind_mph: '9', humidity_pct: '50', source: 'manual' } } }), `pass-${nid()}`), 'pass 3').record_id;
  call(ADMIN, `public.close_field_remaining_acres('${J3.job}'::uuid,'${J3.fields[1]}'::uuid,12,'thought it was skipped','acres-${nid()}')`, 'close acres');
  closeJob(J1.job); closeJob(J3.job);
  const invoice1 = markInvoiced(J1);
  const correction1 = start(ADMIN, J1.job);

  const readers = { admin: ADMIN, rep: REP, 'rep without Jobs': DENIED_REP, 'crew who mixed it': APP, driver: DRIVER, 'inactive admin': INACTIVE_ADMIN };
  const readAs = (load) => Object.fromEntries(Object.entries(readers).map(([who, uid]) => [who, rpc(uid, readExpr(load), { commit: false })]));
  const codes = (reads) => Object.entries(reads).map(([who, raw]) => `${who}:${code(raw)}`).join(', ');
  const REFUSED = 'rep:FIELD_LOAD_ALREADY_INVOICED, rep without Jobs:INSUFFICIENT_ROLE, crew who mixed it:FIELD_LOAD_ALREADY_INVOICED, driver:INSUFFICIENT_ROLE, inactive admin:INSUFFICIENT_ROLE';

  say('--- BEFORE the migration ---');
  check('R1', 'the invoiced tank opens for nobody, an admin included', `admin:FIELD_LOAD_ALREADY_INVOICED, ${REFUSED}`, codes(readAs(L1)));
  check('R2', 'yet the database already accepts the admin correcting it (rolled back)', 'ok',
    code(rpc(ADMIN, correctExpr(L1, revision(L1), J1, 12, 'r2'), { commit: false })));
  const before = JSON.stringify({ open: readAs(L2), closed: readAs(L3) });
  assert.ok(JSON.parse(before).open.admin.startsWith('ok|') && JSON.parse(before).closed.rep.startsWith('ok|'), 'the unchanged reads really return a tank');

  const applied = applyAsOneMessage(FILE, { allowFailure: true });
  assert.equal(applied.status, 0, `candidate apply failed:\n${applied.stdout}\n${applied.stderr}`);
  say(`CANDIDATE_APPLY_OK ${CANDIDATE} sha256=${HASH}`);
  say('--- AFTER the migration ---');
  const again = applyAsOneMessage(FILE, { allowFailure: true });
  check('A0', 'a second apply is refused and changes nothing', true, again.status !== 0 && again.stderr.includes('INVOICED_TANK_READ_PREFLIGHT'));

  const after = readAs(L1);
  check('A1', 'the invoiced tank opens for an admin only', `admin:ok, ${REFUSED}`, codes(after));
  const anon = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'],
    { input: `BEGIN; SET LOCAL ROLE anon; SELECT ${readExpr(L1)}; ROLLBACK;`, allowFailure: true });
  check('A2', 'a caller who is not signed in cannot run it', 'permission denied', (/permission denied/.exec(anon.stderr) ?? ['ran'])[0]);
  check('A3', 'an unknown tank is still "not found"', 'FIELD_LOAD_NOT_FOUND', code(rpc(ADMIN, readExpr(nid()))));
  const unchanged = JSON.stringify({ open: readAs(L2), closed: readAs(L3) }) === before;
  check('A4', 'a tank on an open job and one on a closed job read exactly as before, for all six logins', true, unchanged);

  // ---- An admin corrects the invoiced tank from what the read returned: 10 gal in, really 12. ----
  const tank = JSON.parse(after.admin.slice(3));
  const mark1 = `${invoiceMark(J1.job, invoice1)} ${priceMark(J1.job)}`;
  const carried = () => Number(call(ADMIN, readExpr(L2), 'read 2').carried_in_mix[0].amount);
  const carriedBefore = carried();
  const record1 = record(pass1);
  const [stock1, ledger1] = [stock(P1), ledger(P1)];
  const fix = correctExpr(L1, tank.current_revision_id, J1, 12, 'fix-1');
  check('B1', 'rep and crew still cannot correct it', 'FIELD_LOAD_LINKED_CORRECTION_ADMIN/FIELD_LOAD_LINKED_CORRECTION_ADMIN',
    [REP, APP].map((who) => code(rpc(who, correctExpr(L1, tank.current_revision_id, J1, 12, `no-${who}`)))).join('/'));
  const first = call(ADMIN, fix, 'fix 1');
  const [stock2, ledger2] = [stock(P1), ledger(P1)];
  check('B2', 'stock falls by exactly the 2 gal added', stock1 - 2, stock2);
  say(`     stock ledger ${ledger1} -> ${ledger2}`);
  const replay = call(ADMIN, fix, 'fix 1 sent again');
  check('B3', 'the same request sent again (lost reply, double tap) returns the first result and moves no stock',
    `true, ${stock2}, ${ledger2}`, `${replay.current_revision_id === first.current_revision_id}, ${stock(P1)}, ${ledger(P1)}`);
  const stale = rpc(ADMIN, correctExpr(L1, tank.current_revision_id, J1, 15, 'fix-stale'));
  check('B4', 'a second correction made from the old tank screen is refused, stock unchanged', `refused, ${stock2}`, `${stale.startsWith('ok|') ? 'saved' : 'refused'}, ${stock(P1)}`);
  check('B5', 'the 50 of 200 gal carried into the next tank follows: 10 x 50/200, then 12 x 50/200', '2.5 -> 3', `${carriedBefore} -> ${carried()}`);
  check('B6', 'the recorded leftover moves to the corrected mix, unchanged', '50|carried|true',
    val(`SELECT trim_scale(leftover_gallons)||'|'||leftover_disposition||'|'||(leftover_recorded_revision_id=current_revision_id)::text FROM public.field_loads WHERE id='${L1}';`));
  const finished1 = finish(ADMIN, J1.job, correction1);
  const record1b = record(pass1);
  check('B7', 'the spray record is filed again under its own number with the corrected amount (10 ac x 10 gal/ac is half the tank)',
    `${record1.number}, 5 -> 6, unmarked`, `${record1b.number}, ${Number(record1.product)} -> ${Number(record1b.product)}, ${record1b.marked ? 'marked' : 'unmarked'}`);
  check('B8', 'the first record is kept in history', '5',
    val(`SELECT trim_scale((record->'product_data'->0->>'quantity')::numeric) FROM public.application_record_history WHERE correction_id='${correction1}';`));
  check('B9', 'the invoice, its line and link, and the job\'s captured prices did not change', mark1, `${invoiceMark(J1.job, invoice1)} ${priceMark(J1.job)}`);
  check('B10', 'with no correction open the tank still opens for the admin, but cannot be changed', 'ok, FIELD_LOAD_CORRECTION_NEEDED',
    `${code(rpc(ADMIN, readExpr(L1)))}, ${code(rpc(ADMIN, correctExpr(L1, revision(L1), J1, 10, 'after-finish')))}`);
  say(`     finish: usage_changed=${finished1.usage_changed}, billable ${JSON.stringify(finished1.billable_before)} -> ${JSON.stringify(finished1.billable_after)}`);

  // ---- The office changes a pass and adds one that was missed, on a closed job. No tank changes, so no stock may move. ----
  const correction3 = start(REP, J3.job);
  const [stock3, ledger3] = [stock(P3), ledger(P3)];
  const kept = () => val(`SELECT jsonb_build_array(r.applicator_id,r.vehicle_id,r.notes,r.beginning_tach,r.end_tach,r.start_temp_f,r.start_wind_direction,r.start_wind_mph,
      r.start_humidity_pct,r.start_weather_time,r.end_temp_f,r.end_wind_mph,r.end_weather_time,r.entry_source,r.created_by,f.field_id,f.extra_field,f.rup_values,s.load_id,s.sprayed_revision_id)
    FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
    JOIN public.job_applied_record_segments s ON s.record_field_id=f.id WHERE r.id='${pass3}';`);
  const kept3 = kept();
  const saved = call(REP, `public.get_field_job_work('${J3.job}'::uuid)`, 'work 3').passes.find((p) => p.record_id === pass3);
  // What the job page sends: everything read, with new acres, gallons per acre and day.
  const edit = { ...passBody(L3, V3, J3.fields[0], 8, { day: '2026-11-18', rate: 12 }), notes: saved.notes, beginning_tach: saved.beginning_tach, end_tach: saved.end_tach,
    start_weather: saved.start_weather, end_weather: saved.end_weather, crew_member_ids: saved.crew_member_ids, rup_values: saved.field.rup_values };
  const record3 = record(pass3);
  check('C1', 'crew cannot change a pass on a closed job', 'FIELD_WORK_JOB_CLOSED', code(rpc(APP, saveExpr(J3.job, edit, 'crew', pass3, saved.entry_version))));
  const edited = call(REP, saveExpr(J3.job, edit, 'edit-3', pass3, saved.entry_version), 'edit 3');
  const editedAgain = call(REP, saveExpr(J3.job, edit, 'edit-3', pass3, saved.entry_version), 'edit 3 sent again');
  check('C2', 'the pass saves once: the same edit sent again returns the first result', saved.entry_version + 1,
    editedAgain.entry_version === edited.entry_version ? val(`SELECT entry_version FROM public.job_applied_records WHERE id='${pass3}';`) : 'two saves');
  check('C3', 'an edit made from the old version is refused', 'FIELD_PASS_CHANGED', code(rpc(REP, saveExpr(J3.job, { ...edit, notes: 'late' }, 'edit-3b', pass3, saved.entry_version))));
  check('C4', 'everything the edit did not name is as it was', kept3, kept());
  const added = passBody(L3, V3, J3.fields[1], 12, { day: '2026-11-19' });
  const add = call(REP, saveExpr(J3.job, added, 'add-3'), 'add 3');
  const addAgain = call(REP, saveExpr(J3.job, added, 'add-3'), 'add 3 sent again');
  const changedAdd = rpc(REP, saveExpr(J3.job, { ...added, notes: 'typed again' }, 'add-3'));
  check('C5', 'a missed pass is added once; the same key with other numbers is refused', 'same pass, IDEMPOTENCY_INTENT_MISMATCH, 2 passes',
    `${addAgain.record_id === add.record_id ? 'same' : 'another'} pass, ${code(changedAdd)}, ${val(`SELECT count(*) FROM public.job_applied_records WHERE job_id='${J3.job}';`)} passes`);
  finish(REP, J3.job, correction3);
  const show = (r) => (r ? `${r.day} ${Number(r.acres)} ac ${Number(r.volume)} gal, product ${Number(Number(r.product).toFixed(4))}` : 'none');
  const record3b = record(pass3);
  check('C6', 'the changed pass is filed again under its own number: 8 ac x 12 gal/ac of a 220 gal tank holding 20',
    `${record3.number}: 2026-11-20 10 ac 100 gal, product 9.0909 -> 2026-11-18 8 ac 96 gal, product 8.7273`, `${record3b.number}: ${show(record3)} -> ${show(record3b)}`);
  check('C7', 'the missed pass has its own new record', '2026-11-19 12 ac 120 gal, product 10.9091', show(record(add.record_id)));
  check('C8', 'passes moved no stock', `${stock3}, ${ledger3}`, `${stock(P3)}, ${ledger(P3)}`);
  check('C9', 'the job\'s sprayed acres follow', '20', val(`SELECT trim_scale(applied_acres) FROM public.jobs WHERE id='${J3.job}';`));
  check('C10', 'before an invoice the price day follows the first spray day', '2026-11-18', priceDay(J3.job));

  // ---- The same on an invoiced job: admin only, and the invoice and its prices stay. ----
  const invoice3 = markInvoiced(J3);
  const mark3 = invoiceMark(J3.job, invoice3);
  const repStart = rpc(REP, `public.start_field_job_correction('${J3.job}'::uuid,'rep','rep-start')`);
  const correction3b = start(ADMIN, J3.job);
  const version = val(`SELECT entry_version FROM public.job_applied_records WHERE id='${pass3}';`);
  const last = { ...edit, start_at: at('2026-11-16', '09'), end_at: at('2026-11-16', '10') };
  const repSave = rpc(REP, saveExpr(J3.job, last, 'rep-inv', pass3, version));
  const repAdd = rpc(REP, saveExpr(J3.job, passBody(L3, V3, J3.fields[1], 1), 'rep-inv-add'));
  call(ADMIN, saveExpr(J3.job, last, 'admin-inv', pass3, version), 'admin edit on the invoiced job');
  finish(ADMIN, J3.job, correction3b);
  check('D1', 'on an invoiced job a rep can neither start, edit nor add', Array(3).fill('FIELD_JOB_INVOICED_ADMIN_ONLY').join('/'), [repStart, repSave, repAdd].map(code).join('/'));
  check('D2', 'an admin\'s edit is filed; the invoice and the captured price day stay', `2026-11-16, ${mark3}, 2026-11-18`,
    `${record(pass3).day}, ${invoiceMark(J3.job, invoice3)}, ${priceDay(J3.job)}`);
}

try {
  prepareDatabase();
  if (process.env.CLOSED_JOB_BUILD_ONLY !== '1') {
    prove();
    const failed = CASES.filter((c) => !c.pass);
    say(failed.length ? `PROOF_FAIL ${failed.length} of ${CASES.length}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${HASH}`);
    process.exitCode = failed.length ? 1 : 0;
  }
} finally {
  if (process.env.CLOSED_JOB_LOG) writeFileSync(process.env.CLOSED_JOB_LOG, `${OUT.join('\n')}\n`);
  if (!KEEP) removeContainer();
}
