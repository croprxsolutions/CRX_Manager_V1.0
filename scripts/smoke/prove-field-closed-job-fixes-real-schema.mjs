#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270504200000_admin_reads_invoiced_tank.sql and for the pass edits
 * the job page now sends on a closed job. Contract: docs/plans/2026-12-24-field-closed-job-fixes-CONTRACT.md.
 *
 * Builds the production baseline plus every earlier migration in a container with no network, shows the refusal before the
 * candidate, applies it as one message, then runs each case as the real callers (authenticated role with the caller's JWT
 * claims). Invented data only.
 *
 *   node scripts/smoke/prove-field-closed-job-fixes-real-schema.mjs
 *
 * CLOSED_JOB_CONTAINER=<name> keeps the container and a template `cjf_base` (the state just before the candidate); a later
 * run with the same name starts again from it, and stops if an earlier migration, the baseline or the harness changed since. CLOSED_JOB_LOG=<file> also writes the whole output there.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const KEEP = process.env.CLOSED_JOB_CONTAINER;
if (KEEP) process.env.UNDO_PATHS_CONTAINER = KEEP;
const H = await import('./undo-paths/harness.mjs');
const { attempt, applyAsOneMessage, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } = H;

const CANDIDATE = '20270504200000_admin_reads_invoiced_tank.sql';
const FILE = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'field-closed-job-fixes-reverse.sql');
const HASH = createHash('sha256').update(readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n')).digest('hex');
const OUT = [];
const CASES = [];
const say = (line) => { OUT.push(line); console.log(line); };
const adminSql = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: sql });

/** What the template was built from: every earlier migration, the baseline and the harness, as this checkout has them. */
function fingerprint() {
  const hash = createHash('sha256');
  const add = (...parts) => hash.update(parts.at(-1)).update(readFileSync(path.join(ROOT, ...parts)));
  const files = (...dir) => readdirSync(path.join(ROOT, ...dir)).filter((f) => !f.startsWith('.')).sort();
  files('supabase', 'migrations').filter((f) => f.endsWith('.sql') && f < CANDIDATE).forEach((f) => add('supabase', 'migrations', f));
  files('supabase', 'baselines').forEach((f) => add('supabase', 'baselines', f));
  add('scripts', 'smoke', 'undo-paths', 'harness.mjs');
  return `closed-job ${hash.digest('hex')}`;
}

function prepareDatabase() {
  if (KEEP && docker(['inspect', NAME], { allowFailure: true }).status === 0) {
    assert.equal(adminSql("SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname='cjf_base';").stdout.trim(), fingerprint(),
      `${NAME} has no cjf_base template built from this checkout, so nothing in it was touched. Remove it if it is yours, or use another name`);
    adminSql('DROP DATABASE IF EXISTS postgres WITH (FORCE);');
    adminSql('CREATE DATABASE postgres OWNER postgres TEMPLATE cjf_base;');
    say(`DATABASE_RESET_FROM_TEMPLATE container=${NAME}`);
    return;
  }
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  if (KEEP) {
    adminSql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='postgres' AND pid<>pg_backend_pid();
      CREATE DATABASE cjf_base TEMPLATE postgres; COMMENT ON DATABASE cjf_base IS '${fingerprint()}';`);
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

/** The job page's edit of a saved pass: what was read, new numbers, and "keep" for the crew and the restricted-use answers. */
function pageEdit(saved, load, vehicle, acres, { extra = {}, ...options } = {}) {
  return { ...passBody(load, vehicle, saved.field.field_id, acres, options), crew_member_ids: 'keep', rup_values: 'keep',
    acres_left: saved.field.acres_left, resume_note: saved.field.resume_note, notes: saved.notes, extra_field_note: saved.field.extra_field_note, beginning_tach: saved.beginning_tach, end_tach: saved.end_tach,
    start_weather: saved.start_weather, end_weather: saved.end_weather, ...extra };
}
const readPass = (actor, job, pass) => call(actor, `public.get_field_job_work('${job}'::uuid)`, 'work').passes.find((p) => p.record_id === pass);
function mkCrew() {
  const crew = nid(); const member = nid(); const prompt = nid();
  psql(`INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${crew}','[CJF] Crew ${crew.slice(-4)}','${ADMIN}');
    INSERT INTO public.ground_crew_members(id,crew_id,name,is_active) VALUES ('${member}','${crew}','Member ${member.slice(-4)}',true);
    INSERT INTO public.restricted_use_state_prompts(id,state,field_key,label) VALUES ('${prompt}','IA','cjf_${prompt.slice(-4)}','Question ${prompt.slice(-4)}');`);
  return { crew, member, prompt };
}

// What can happen to today's lists after a pass was sprayed and filed.
const LATER = {
  'crew and member renamed': (c) => `UPDATE public.ground_crews SET name=name||' (new)' WHERE id='${c.crew}'; UPDATE public.ground_crew_members SET name='Renamed' WHERE id='${c.member}';`,
  // The database refuses to remove a member a batch pass names (R5), so this one is forced.
  'member removed': (c) => `BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.job_applied_record_crew SET member_id=NULL WHERE member_id='${c.member}';
    DELETE FROM public.ground_crew_members WHERE id='${c.member}'; COMMIT;`,
  'question reworded': (c) => `UPDATE public.restricted_use_state_prompts SET label='Reworded' WHERE id='${c.prompt}';`,
  'question retired': (c) => `UPDATE public.restricted_use_state_prompts SET is_active=false WHERE id='${c.prompt}';`,
};
/** A filed pass, then a change to the lists, then an acres-only edit and Finish: is the filed crew and answer as it was?
 *  `how` the edit sends them: 'keep' (the job page), 'back' (as read), 'omit' (not at all), 'crew' (keep for the crew only). */
function acresOnlyEdit(later, how) {
  const product = mkProduct(); const vehicle = mkVehicle(); const load = nid(); const c = mkCrew();
  const j = mkJob({ acres: [10], product, vehicle });
  mix(load, { job: j, vehicle, amount: 10 });
  const pass = call(APP, saveExpr(j.job, passBody(load, vehicle, j.fields[0], 10, { extra: { crew_member_ids: [c.member], rup_values: [{ prompt_id: c.prompt, value: 'A-1' }] } }),
    `pass-${nid()}`), 'history pass').record_id;
  closeJob(j.job);
  // The member's id goes away with the member; the names are the record.
  const filed = () => JSON.parse(val(`SELECT jsonb_build_object('acres',total_acres,'answers',rup_values,
      'crew',(SELECT jsonb_agg(m-'member_id') FROM jsonb_array_elements(crew_members) m)) FROM public.application_records WHERE job_applied_record_id='${pass}';`));
  const was = filed();
  assert.ok(was.crew?.length === 1 && was.answers.length === 1, 'the first record names the crew member and the answer');
  psql(LATER[later](c));
  const correction = start(ADMIN, j.job);
  const saved = readPass(ADMIN, j.job, pass);
  const extra = { keep: {}, back: { crew_member_ids: saved.crew_member_ids, rup_values: saved.field.rup_values },
    omit: { crew_member_ids: undefined, rup_values: undefined }, crew: { rup_values: saved.field.rup_values } }[how];
  const save = rpc(ADMIN, saveExpr(j.job, pageEdit(saved, load, vehicle, 9, { extra }), `edit-${nid()}`, pass, saved.entry_version));
  if (!save.startsWith('ok|')) {
    const untouched = JSON.stringify(readPass(ADMIN, j.job, pass)) === JSON.stringify(saved) && JSON.stringify(filed()) === JSON.stringify(was);
    return `${code(save)}, ${untouched ? 'nothing changed' : 'PASS CHANGED'}`;
  }
  finish(ADMIN, j.job, correction);
  const now = filed();
  const same = (key) => (JSON.stringify(now[key]) === JSON.stringify(was[key]) ? `${key} same` : now[key]?.length ? `${key} CHANGED` : `${key} LOST`);
  return `${Number(now.acres)} ac, ${same('crew')}, ${same('answers')}`;
}
const editsAfter = (how) => Object.keys(LATER).map((later) => `${later}: ${acresOnlyEdit(later, how)}`).join(' | ');

/** Two passes on one field and day, both kept because one ran at 9 and the other at 11; then the second one is edited. */
function keptPair() {
  const product = mkProduct(); const vehicle = mkVehicle(); const load = nid();
  const j = mkJob({ acres: [10], product, vehicle });
  mix(load, { job: j, vehicle, amount: 10 });
  const add = (hours) => call(ADMIN, saveExpr(j.job, passBody(load, vehicle, j.fields[0], 5, { extra: hours }), `pair-${nid()}`), 'pair').record_id;
  const nine = { start_at: at(DAY, '09'), end_at: at(DAY, '10') };
  const eleven = { start_at: at(DAY, '11'), end_at: at(DAY, '12') };
  const [first, second] = [add(nine), add(eleven)];
  [first, second].forEach((pass) => call(ADMIN, `public.review_field_work_pass('${pass}'::uuid,'kept',NULL,1,'keep-${pass}')`, 'keep'));
  const editTo = (extra) => {
    const now = readPass(ADMIN, j.job, second);
    call(ADMIN, saveExpr(j.job, pageEdit(now, load, vehicle, 5, { extra: { crew_member_ids: [], rup_values: [], ...extra } }), `pair-${nid()}`, second, now.entry_version), 'pair edit');
    return readPass(ADMIN, j.job, second).review_decision ?? 'asked again';
  };
  const [note, time] = [editTo({ ...eleven, notes: 'typed later' }), editTo(nine)];
  return `a note: ${note}, the first one's times: ${time}, close: ${code(rpc(ADMIN, `public.close_field_job('${j.job}'::uuid,'close-${j.job}')`))}`;
}

/** Two applicators move to another role: `person` after a pass of theirs was filed, `other` without any pass (someone to give a
 *  pass to). The job's second pass is by APP, still an applicator. What may still name the two? */
function formerApplicator() {
  const product = mkProduct(); const vehicle = mkVehicle(); const load = nid(); const [person, other] = [nid(), nid()];
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
    ${[person, other].map((p) => `('${p}','cjf-${p.slice(-4)}@example.invalid','{"full_name":"[CJF] Former ${p.slice(-4)}","role":"applicator"}'::jsonb)`).join(',')};`);
  const j = mkJob({ acres: [5, 5], product, vehicle });
  const elsewhere = mkJob({ acres: [10], product, vehicle });
  mix(load, { job: j, vehicle, amount: 10 });
  const add = (applicator, field) => call(ADMIN, saveExpr(j.job, passBody(load, vehicle, j.fields[field], 5, { extra: { applicator_id: applicator } }), `former-${nid()}`), 'former pass').record_id;
  const [theirs, crews] = [add(person, 0), add(APP, 1)];
  closeJob(j.job);
  psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.profiles SET role='driver' WHERE id IN ('${person}','${other}'); COMMIT;`);
  const correction = start(ADMIN, j.job);
  const filed = () => val(`SELECT ar.record_number||' '||trim_scale(ar.total_acres)||' ac by '||COALESCE(ar.applicator_id::text,'nobody')||' '||COALESCE(ar.applicator_name,'no name') FROM public.application_records ar WHERE ar.job_applied_record_id='${theirs}';`);
  const was = filed();
  const [number] = was.split(' ');
  // The person and the name on the filed record itself.
  const filedAs = (acres) => `${number} ${acres} ac by ${person} [CJF] Former ${person.slice(-4)}`;
  assert.equal(was, filedAs(5), 'the first record names the applicator');
  const tryEdit = (actor, pass, applicator, { job = j.job, commit = false } = {}) => {
    const now = readPass(ADMIN, j.job, pass);
    const body = pageEdit(now, load, vehicle, 4, { extra: { applicator_id: applicator, crew_member_ids: [], rup_values: [] } });
    return code(rpc(actor, saveExpr(job, body, `former-${nid()}`, pass, now.entry_version), { commit }));
  };
  const refusals = {
    'a new pass': code(rpc(ADMIN, saveExpr(j.job, passBody(load, vehicle, j.fields[0], 1, { extra: { applicator_id: person } }), `former-${nid()}`), { commit: false })),
    'their pass given to another former applicator': tryEdit(ADMIN, theirs, other),
    "another's pass given to them": tryEdit(ADMIN, crews, person),
    'their pass sent for another job': tryEdit(ADMIN, theirs, person, { job: elsewhere.job }),
    'a crew login': tryEdit(APP, theirs, person),
  };
  const role = (to) => psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.profiles SET role='${to}' WHERE id='${person}'; COMMIT;`);
  role('sales_rep');
  const asRep = tryEdit(person, theirs, person);
  const asRepToCrew = tryEdit(person, theirs, APP);
  // The same pass as if they had entered it themselves.
  const enteredBy = (who) => psql(`BEGIN; SET LOCAL session_replication_role=replica; UPDATE public.job_applied_records SET created_by='${who}' WHERE id='${theirs}'; COMMIT;`);
  enteredBy(person);
  const asRepOwn = tryEdit(person, theirs, person);
  enteredBy(ADMIN);
  role('driver');
  const toCrew = tryEdit(ADMIN, theirs, APP);
  const edit = tryEdit(ADMIN, theirs, person, { commit: true });
  finish(ADMIN, j.job, correction);
  const acres = edit === 'ok' ? 4 : 5;
  return { asRep, asRepToCrew, asRepOwn, edit: `${edit}, ${filed() === filedAs(acres) ? `filed ${acres} ac under the same number, person and name` : `FILED ${was} -> ${filed()}`}`,
    refusals: Object.entries({ ...refusals, 'their pass given to a crew applicator': toCrew }).map(([what, answer]) => `${what}: ${answer}`).join(' | ') };
}
const FORMER_REFUSALS = 'a new pass: FIELD_PASS_APPLICATOR_INVALID | their pass given to another former applicator: FIELD_PASS_APPLICATOR_INVALID'
  + " | another's pass given to them: FIELD_PASS_APPLICATOR_INVALID | their pass sent for another job: FIELD_PASS_APPLICATOR_INVALID | a crew login: FIELD_PASS_APPLICATOR_SCOPE | their pass given to a crew applicator: ok";

const PINNED = "('public.get_field_load(uuid)'::regprocedure,'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)'::regprocedure)";
/** Both functions whole (text, owner, access, comment), and the ledger: what the undo must put back exactly. */
const functionState = () => val(`SELECT (SELECT md5(string_agg(concat_ws('|',pg_get_functiondef(p.oid),p.proowner,p.proacl::text,obj_description(p.oid,'pg_proc')),'#' ORDER BY p.oid))
    FROM pg_proc p WHERE p.oid IN ${PINNED})||' '||(SELECT md5(string_agg(version||name,'#' ORDER BY version)) FROM supabase_migrations.schema_migrations);`);
/** Every pass, its parts and receipts, every filed record and correction. */
const dataState = () => val(`SELECT md5(${['job_applied_records', 'job_applied_record_fields', 'job_applied_record_segments', 'job_applied_record_crew', 'field_work_pass_receipts',
  'field_loads', 'application_records', 'application_record_history', 'field_job_corrections'].map((t) => `COALESCE((SELECT string_agg(md5(to_jsonb(x)::text),'' ORDER BY md5(to_jsonb(x)::text)) FROM public.${t} x),'none')`).join('||')});`);
const undo = () => {
  const run = psql(readFileSync(REVERSE, 'utf8').replaceAll('\r\n', '\n'), { allowFailure: true });
  return run.status === 0 ? 'undone' : (/CLOSED_JOB_FIXES_REVERSE: [^\n]*/.exec(run.stderr) ?? [run.stderr])[0].replace('CLOSED_JOB_FIXES_REVERSE: ', '').trim();
};

/** The undo file: what it refuses, that it puts everything back, and that the migration goes on again. */
function proveUndo({ stateBefore, readTank, readBefore, readAfter }) {
  say('--- UNDO ---');
  const stateAfter = functionState();
  const refused = (setup, cleanup) => {
    psql(setup);
    const [was, answer] = [functionState(), undo()];
    const same = functionState() === was;
    psql(cleanup);
    return `${answer}${same ? '' : ' BUT SOMETHING CHANGED'}`;
  };
  const row = (version, name) => [`INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES ('${version}','${name}',ARRAY[]::text[]);`,
    `DELETE FROM supabase_migrations.schema_migrations WHERE version='${version}';`];
  const later = (name) => `later migrations are applied: ${name}. Undo them first, newest first.`;
  check('U1', 'the undo is refused while a later migration is in the ledger, by its stamp or, as on production, by the time it was applied',
    `${later('29990101000000_later')} | ${later('29990101000000_later')} | ${later('20260101000000_older_file')}`,
    [refused(...row('29990101000000', '29990101000000_later')), refused(...row('20261201000000', '29990101000000_later')), refused(...row('20270601000000', '20260101000000_older_file'))].join(' | '));
  const early = functionState();
  const older = psql(readFileSync(path.join(ROOT, 'scripts', 'smoke', 'field-25-lite-reverse.sql'), 'utf8').replaceAll('\r\n', '\n'), { allowFailure: true });
  check('U0', 'the older undo of field 2.5 is refused while this migration is on: the pass save uses what it drops', 'Run field-closed-job-fixes-reverse.sql first, nothing changed',
    `${older.status === 0 ? 'IT RAN' : (/Run field-closed-job-fixes-reverse\.sql first/.exec(older.stderr) ?? [older.stderr])[0]}, ${functionState() === early ? 'nothing changed' : 'SOMETHING CHANGED'}`);
  const drift = (sig, from) => refused(`CREATE SCHEMA cjf_undo; CREATE TABLE cjf_undo.def AS SELECT pg_get_functiondef('${sig}'::regprocedure) AS def;
      DO $drift$ BEGIN EXECUTE (SELECT replace(def,'${from}','${from}_X') FROM cjf_undo.def); END $drift$;`,
    'DO $drift$ BEGIN EXECUTE (SELECT def FROM cjf_undo.def); END $drift$; DROP SCHEMA cjf_undo CASCADE;');
  const [LOAD, SAVE] = ['public.get_field_load(uuid)', 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)'];
  check('U2', 'and when either body is not the one the migration wrote', [LOAD, SAVE].map((sig) => `a function is not the body 20270504200000 wrote: ${sig}`).join(' | '),
    [drift(LOAD, 'AUTH_REQUIRED'), drift(SAVE, 'FIELD_PASS_CHANGED')].join(' | '));
  assert.equal(functionState(), stateAfter, 'the refusals left the migration as it was');

  const data = dataState();
  const answer = undo();
  check('U3', 'the undo puts back both functions whole, their access and comments, and the ledger; no pass, record or receipt changes', 'undone, as before the migration, data same',
    `${answer}, ${functionState() === stateBefore ? 'as before the migration' : 'NOT AS BEFORE'}, data ${dataState() === data ? 'same' : 'CHANGED'}`);
  check('U4', 'a second undo is refused', '20270504200000 is not in the ledger, so it is not applied here or what came later is unknown', undo());
  const old = formerApplicator();
  check('U5', "the old behavior is back: nobody opens the invoiced tank, the page's edit is refused, a changed role is refused, a moved pass stays kept",
    `${readBefore} || FIELD_PASS_RUP_INVALID, nothing changed || FIELD_PASS_APPLICATOR_INVALID, filed 5 ac under the same number, person and name || a note: kept, the first one's times: kept, close: ok`,
    [readTank(), acresOnlyEdit('question reworded', 'keep'), old.edit, keptPair()].join(' || '));

  const again = applyAsOneMessage(FILE, { allowFailure: true });
  check('U6', 'the migration goes on again as the first time, and works', `applied, same || ${readAfter} || 9 ac, crew same, answers same || ok, filed 4 ac under the same number, person and name`,
    [again.status === 0 ? `applied, ${functionState() === stateAfter ? 'same' : 'DIFFERENT'}` : again.stderr.trim(), readTank(), acresOnlyEdit('question reworded', 'keep'), formerApplicator().edit].join(' || '));
}

/** The crew phone's own save (buildWorkPassPayload sends every key, with the tank's gauge), and everything it stored, without ids. */
function phoneSave() {
  const product = mkProduct(); const vehicle = mkVehicle(); const load = nid(); const c = mkCrew();
  const j = mkJob({ acres: [10], product, vehicle });
  call(APP, `public.confirm_field_load('${load}'::uuid,'${vehicle}'::uuid,'[UNDO] Applicator',200,0,NULL,NULL,ARRAY['${j.job}'::uuid],${input(j, 10)}::jsonb,'mix-${load}')`, 'phone mix');
  const body = passBody(load, vehicle, j.fields[0], 6, { extra: { acres_left: '4', resume_note: 'start at the gate', notes: null, crew_member_ids: [c.member],
    rup_values: [{ prompt_id: c.prompt, value: 'A-1' }], start_weather: { time: '09:00', temp_f: '61', wind_direction: 'NW', wind_mph: '7', humidity_pct: '55', source: 'manual' } } });
  const gauge = { load_id: load, observed_revision_id: revision(load), leftover_gallons: '140', disposition: 'carried' };
  const saveIt = `public.save_field_work_pass('${j.job}'::uuid,${q(JSON.stringify(body))}::jsonb,NULL,NULL,${q(JSON.stringify(gauge))}::jsonb,'phone-${load}')`;
  const reply = call(APP, saveIt, 'phone save');
  const again = call(APP, saveIt, 'phone save sent again');
  const pass = reply.record_id;
  const stored = val(`SELECT jsonb_build_object(
      'pass',to_jsonb(r)-ARRAY['id','job_id','vehicle_id','created_at','updated_at'],
      'field',to_jsonb(f)-ARRAY['id','application_record_id','field_id','created_at','updated_at'],
      'crew',(SELECT jsonb_agg(jsonb_build_array(member_name_snapshot,crew_name_snapshot,member_id IS NOT NULL,crew_id_snapshot IS NOT NULL)) FROM public.job_applied_record_crew WHERE application_record_id=r.id),
      'tanks',(SELECT jsonb_agg(applied_acres) FROM public.job_applied_record_segments WHERE record_field_id=f.id),
      'gauge',(SELECT jsonb_build_array(l.leftover_gallons,l.leftover_disposition,l.work_ever_linked_at IS NOT NULL) FROM public.field_loads l WHERE l.id='${load}'),
      'receipts',(SELECT count(*) FROM public.field_work_pass_receipts WHERE record_id=r.id),
      'passes',(SELECT count(*) FROM public.job_applied_records WHERE job_id=r.job_id))
    FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id WHERE r.id='${pass}';`);
  // A phone whose clock runs an hour fast is not refused (rolled back).
  const soon = new Date(Date.now() + 3_600_000).toISOString();
  const fast = code(rpc(APP, saveExpr(j.job, { ...body, start_at: soon, end_at: soon }, `fast-${load}`), { commit: false }));
  const noCrew = code(rpc(APP, saveExpr(j.job, { ...body, crew_member_ids: [nid()] }, `crew-${load}`), { commit: false }));
  const relabel = (text) => [c.crew, c.member, c.prompt].reduce((t, x) => t.replaceAll(x, 'X').replaceAll(x.slice(-4), 'X'), text);
  return relabel(JSON.stringify({ stored, reply: { ...reply, job_id: '', record_id: '' }, again: again.record_id === pass, fast, noCrew }));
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

  // The save function as it was: an acres-only edit cannot leave the crew and the answers alone, whatever it sends.
  const SENT_BACK = 'crew and member renamed: 9 ac, crew CHANGED, answers same | member removed: FIELD_PASS_CREW_INVALID, nothing changed'
    + ' | question reworded: 9 ac, crew same, answers CHANGED | question retired: FIELD_PASS_RUP_INVALID, nothing changed';
  const sentBackBefore = editsAfter('back');
  check('R3', 'an acres-only edit that sends the crew and answers back as read: the filed names change or the edit is refused', SENT_BACK, sentBackBefore);
  const omittedBefore = acresOnlyEdit('question reworded', 'omit');
  check('R4', 'an acres-only edit that leaves them out: the filed record loses them', '9 ac, crew LOST, answers LOST', omittedBefore);
  check('R6', "the job page's edit against this old function: refused every time, and the pass and its record stay as they were",
    Object.keys(LATER).map((later) => `${later}: FIELD_PASS_RUP_INVALID, nothing changed`).join(' | '), editsAfter('keep'));
  check('R7', '"keep" for the crew alone is refused too', 'FIELD_PASS_CREW_INVALID, nothing changed', acresOnlyEdit('crew and member renamed', 'crew'));
  check('R8', 'moving a kept pass onto the times of another leaves the old Keep standing, and both are filed', "a note: kept, the first one's times: kept, close: ok", keptPair());
  const formerBefore = formerApplicator();
  check('R9', "an office edit of a pass whose applicator's role has changed since is refused", 'FIELD_PASS_APPLICATOR_INVALID, filed 5 ac under the same number, person and name', formerBefore.edit);
  check('R10', 'the named applicator, a sales rep now, is refused on a pass and job of others', 'FIELD_PASS_APPLICATOR_INVALID', formerBefore.asRep);
  check('R11', 'but may give that pass to a crew applicator, and may not edit one they entered and are named on', 'ok/FIELD_PASS_APPLICATOR_INVALID', `${formerBefore.asRepToCrew}/${formerBefore.asRepOwn}`);
  const phoneBefore = phoneSave();
  const named = val("SELECT member_id::text FROM public.job_applied_record_crew WHERE member_id IS NOT NULL LIMIT 1;");
  check('R5', 'a crew member named on a pass cannot be removed from the crew list', 'FIELD_WORK_RPC_REQUIRED',
    code(attempt(ADMIN, `SET LOCAL ROLE authenticated; DELETE FROM public.ground_crew_members WHERE id='${named}'; RESET ROLE; v:='removed';`)));

  const stateBefore = functionState();
  const applied = applyAsOneMessage(FILE, { allowFailure: true });
  assert.equal(applied.status, 0, `candidate apply failed:\n${applied.stdout}\n${applied.stderr}`);
  say(`CANDIDATE_APPLY_OK ${CANDIDATE} sha256=${HASH}`);
  say('--- AFTER the migration ---');
  const again = applyAsOneMessage(FILE, { allowFailure: true });
  check('A0', 'a second apply is refused and changes nothing', true, again.status !== 0 && again.stderr.includes('INVOICED_TANK_READ_PREFLIGHT'));

  // ---- An edit changes only what the person changed. ----
  check('E1', "the job page's acres-only edit: the filed record keeps the crew and the answers, word for word",
    Object.keys(LATER).map((later) => `${later}: 9 ac, crew same, answers same`).join(' | '), editsAfter('keep'));
  check('E2', 'a caller that sends lists, or neither, gets exactly what it got before', `${sentBackBefore} || ${omittedBefore}`, `${editsAfter('back')} || ${acresOnlyEdit('question reworded', 'omit')}`);
  const phoneAfter = phoneSave();
  check('E3', "the crew phone's own save stores and answers exactly as before, sent twice, with a fast clock and with an unknown crew member", phoneBefore, phoneAfter);
  assert.ok(phoneBefore.includes('start at the gate') && phoneBefore.includes('"fast":"ok"') && phoneBefore.includes('"noCrew":"FIELD_PASS_CREW_INVALID"'), 'the phone save really stored its report');

  // An open job: 6 of 10 acres sprayed, 4 left, a resume note, one crew member, one answer. The rep who made the job edits.
  const P5 = mkProduct(); const V5 = mkVehicle(); const C5 = mkCrew(); const L5 = nid();
  const J5 = mkJob({ acres: [10, 5], product: P5, vehicle: V5, createdBy: REP });
  mix(L5, { job: J5, vehicle: V5, amount: 10 });
  const answers5 = [{ prompt_id: C5.prompt, value: 'A-1' }];
  const report = { acres_left: '4', resume_note: 'start at the gate', crew_member_ids: [C5.member], rup_values: answers5 };
  const pass5 = call(APP, saveExpr(J5.job, passBody(L5, V5, J5.fields[0], 6, { extra: report }), `pass-${nid()}`), 'pass 5').record_id;
  const look5 = () => val(`SELECT concat_ws(', ',trim_scale(r.applied_acres)||' ac',COALESCE(trim_scale(f.acres_left)::text,'none')||' left',COALESCE(f.resume_note,'no note'),jsonb_array_length(f.rup_values)||' answers',
      (SELECT count(*) FROM public.job_applied_record_crew c WHERE c.application_record_id=r.id)||' crew') FROM public.job_applied_records r
    JOIN public.job_applied_record_fields f ON f.application_record_id=r.id WHERE r.id='${pass5}';`);
  const edit5 = (extra, { field = 0, acres = 5 } = {}) => {
    const now = readPass(REP, J5.job, pass5);
    call(REP, saveExpr(J5.job, { ...pageEdit(now, L5, V5, acres, { extra }), field_id: J5.fields[field] }, `edit-${nid()}`, pass5, now.entry_version), 'edit 5');
    return look5();
  };
  check('E4', 'an acres-only edit: acres left, resume note, answers and crew all stay', '5 ac, 4 left, start at the gate, 1 answers, 1 crew', edit5({}));
  check('E5', 'only the acres left changed, from a number to another, to blank and back', '5 ac, 2 left, start at the gate, 1 answers, 1 crew / 5 ac, none left, start at the gate, 1 answers, 1 crew / 5 ac, 3 left, start at the gate, 1 answers, 1 crew',
    [edit5({ acres_left: '2' }), edit5({ acres_left: null }), edit5({ acres_left: '3' })].join(' / '));
  check('E6', 'sent empty, they are cleared; sent again, they are set', '5 ac, none left, no note, 0 answers, 0 crew / 5 ac, 4 left, start at the gate, 1 answers, 1 crew',
    [edit5({ acres_left: null, resume_note: null, crew_member_ids: [], rup_values: [] }), edit5(report)].join(' / '));
  const now5b = readPass(REP, J5.job, pass5);
  const moved = code(rpc(REP, saveExpr(J5.job, { ...pageEdit(now5b, L5, V5, 5), field_id: J5.fields[1] }, 'moved-5', pass5, now5b.entry_version)));
  const addedKeep = code(rpc(REP, saveExpr(J5.job, passBody(L5, V5, J5.fields[1], 1, { extra: { rup_values: 'keep' } }), 'add-keep')));
  check('E7', '"keep" is refused on another field and on an added pass; with the answers sent again the pass moves', 'FIELD_PASS_RUP_INVALID/FIELD_PASS_RUP_INVALID/5 ac, 4 left, start at the gate, 0 answers, 1 crew',
    [moved, addedKeep, edit5({ rup_values: [] }, { field: 1 })].join('/'));
  check('E8', 'who changed a pass, and to which version, stays on file', `${APP}:1, ${[2, 3, 4, 5, 6, 7, 8].map((v) => `${REP}:${v}`).join(', ')}`,
    val(`SELECT string_agg(actor_id||':'||(result->>'entry_version'),', ' ORDER BY (result->>'entry_version')::int) FROM public.field_work_pass_receipts WHERE record_id='${pass5}';`));
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const soon = new Date(Date.now() + 600_000).toISOString();
  const now5 = readPass(REP, J5.job, pass5);
  check('E9', 'the office cannot save a start or a finish in the future; a clock 10 minutes fast is let through on purpose', 'FIELD_PASS_TIME_INVALID/FIELD_PASS_TIME_INVALID/ok',
    [{ start_at: tomorrow, end_at: null }, { end_at: tomorrow }, { end_at: soon }].map((extra) =>
      code(rpc(REP, saveExpr(J5.job, pageEdit(now5, L5, V5, 5, { extra }), `future-${nid()}`, pass5, now5.entry_version), { commit: false }))).join('/'));

  // A form opened in one correction, sent after another one opened.
  const P6 = mkProduct(); const V6 = mkVehicle(); const L6 = nid();
  const J6 = mkJob({ acres: [10], product: P6, vehicle: V6 });
  mix(L6, { job: J6, vehicle: V6, amount: 10 });
  const pass6 = call(APP, saveExpr(J6.job, passBody(L6, V6, J6.fields[0], 10), `pass-${nid()}`), 'pass 6').record_id;
  closeJob(J6.job);
  const [firstCorrection, now6] = [start(ADMIN, J6.job), readPass(ADMIN, J6.job, pass6)];
  finish(ADMIN, J6.job, firstCorrection);
  const secondCorrection = start(ADMIN, J6.job);
  const edit6 = (correction) => pageEdit(now6, L6, V6, 9, { extra: { correction_id: correction } });
  const stale6 = [saveExpr(J6.job, edit6(firstCorrection), 'stale-edit', pass6, now6.entry_version),
    saveExpr(J6.job, passBody(L6, V6, J6.fields[0], 1, { extra: { correction_id: firstCorrection } }), 'stale-add')].map((sql) => code(rpc(ADMIN, sql)));
  check('E10', 'an edit and an added pass from an earlier correction are refused; so is a blank id; the open one, or none named, is accepted', 'FIELD_PASS_CHANGED/FIELD_PASS_CHANGED/FIELD_PASS_CHANGED/FIELD_PASS_CHANGED/ok/ok',
    [...stale6, ...['', null, secondCorrection, undefined].map((correction) => code(rpc(ADMIN, saveExpr(J6.job, edit6(correction), `open-${nid()}`, pass6, now6.entry_version), { commit: false })))].join('/'));
  const kept6 = saveExpr(J6.job, edit6(secondCorrection), 'kept-6', pass6, now6.entry_version);
  call(ADMIN, kept6, 'edit 6');
  finish(ADMIN, J6.job, secondCorrection);
  check('E11', 'an edit whose reply was lost, sent again after its correction finished, returns the first result', String(now6.entry_version + 1), String(call(ADMIN, kept6, 'edit 6 sent again').entry_version));
  check('E12', 'a blank correction id is refused on an open job too', 'FIELD_PASS_CHANGED',
    code(rpc(REP, saveExpr(J5.job, pageEdit(now5, L5, V5, 5, { extra: { correction_id: '' } }), 'blank-5', pass5, now5.entry_version))));
  check('E13', 'moving a kept pass onto the times of another asks again; a note does not', "a note: kept, the first one's times: asked again, close: FIELD_JOB_CLOSE_DUPLICATE", keptPair());

  const formerAfter = formerApplicator();
  check('E14', "an office edit keeps the pass's own applicator after that person's role changed", 'ok, filed 4 ac under the same number, person and name', formerAfter.edit);
  check('E16', 'and they themselves, a sales rep now, are still refused: an office edit is for an admin, the creator or whoever entered the pass', 'FIELD_PASS_EDITOR', formerAfter.asRep);
  check('E17', 'nor may they give it to a crew applicator; a pass they entered themselves they may edit, as they may remove it', 'FIELD_PASS_EDITOR/ok', `${formerAfter.asRepToCrew}/${formerAfter.asRepOwn}`);
  check('E15', 'and nothing else about them changed: the same answers as before', `${formerBefore.refusals} || ${FORMER_REFUSALS}`, `${formerAfter.refusals} || ${formerAfter.refusals}`);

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
  // What the job page sends: the pass as read with new acres, gallons per acre and day.
  const edit = pageEdit(saved, L3, V3, 8, { day: '2026-11-18', rate: 12, extra: { correction_id: correction3 } });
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
  const last = { ...edit, correction_id: correction3b, start_at: at('2026-11-16', '09'), end_at: at('2026-11-16', '10') };
  const repSave = rpc(REP, saveExpr(J3.job, last, 'rep-inv', pass3, version));
  const repAdd = rpc(REP, saveExpr(J3.job, passBody(L3, V3, J3.fields[1], 1), 'rep-inv-add'));
  call(ADMIN, saveExpr(J3.job, last, 'admin-inv', pass3, version), 'admin edit on the invoiced job');
  finish(ADMIN, J3.job, correction3b);
  check('D1', 'on an invoiced job a rep can neither start, edit nor add', Array(3).fill('FIELD_JOB_INVOICED_ADMIN_ONLY').join('/'), [repStart, repSave, repAdd].map(code).join('/'));
  check('D2', 'an admin\'s edit is filed; the invoice and the captured price day stay', `2026-11-16, ${mark3}, 2026-11-18`,
    `${record(pass3).day}, ${invoiceMark(J3.job, invoice3)}, ${priceDay(J3.job)}`);

  const smoke = psql(readFileSync(path.join(ROOT, 'scripts', 'smoke', 'smoke-invoiced-tank-read.sql'), 'utf8').replaceAll('\r\n', '\n'), { allowFailure: true });
  const said = (/(SMOKE_[^\n]*)/.exec(smoke.stderr) ?? [smoke.stderr])[0];
  check('S', 'the rolled-back smoke passes here, where an invoiced job has a tank and every check has something to test', 'SMOKE_PASS_ROLLBACK, all checked',
    /^SMOKE_PASS_ROLLBACK.*S3 ok, S4 ok\s*$/.test(said) ? 'SMOKE_PASS_ROLLBACK, all checked' : said);
  proveUndo({ stateBefore, readTank: () => codes(readAs(L1)), readBefore: `admin:FIELD_LOAD_ALREADY_INVOICED, ${REFUSED}`, readAfter: `admin:ok, ${REFUSED}` });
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
  if (!KEEP) removeContainer();
  if (process.env.CLOSED_JOB_LOG) writeFileSync(process.env.CLOSED_JOB_LOG, `${OUT.join('\n')}\n`);
}
