#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270504230000_tank_leftover_is_current.sql.
 * Contract: docs/plans/2026-12-28-tank-leftover-current-CONTRACT.md.
 *
 * Builds the production baseline plus every earlier migration in a container with no network, walks each tank before and after the
 * candidate as the real callers (authenticated role with the caller's JWT claims), then the undo file. Each answer stands beside
 * what closing the job says about the leftover, so the two cannot drift apart. Invented data only.
 *
 *   node scripts/smoke/prove-field-tank-leftover-current-real-schema.mjs
 *
 * TANK_LEFTOVER_CONTAINER=<name> keeps the container and a template `tlc_base` (the state just before the candidate); a later run
 * with the same name starts again from it, and stops if an earlier migration, the baseline or the harness changed since.
 * TANK_LEFTOVER_LOG=<file> also writes the whole output there.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const KEEP = process.env.TANK_LEFTOVER_CONTAINER;
if (KEEP) process.env.UNDO_PATHS_CONTAINER = KEEP;
const { applyAsOneMessage, attempt, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar: val, seedUsers, USERS } = await import('./undo-paths/harness.mjs');

const STEM = '20270504230000_tank_leftover_is_current';
const FILE = path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'field-tank-leftover-current-reverse.sql');
const SMOKE = path.join(ROOT, 'scripts', 'smoke', 'smoke-tank-leftover-current.sql');
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const OUT = []; const CASES = [];
const say = (line) => { OUT.push(line); console.log(line); };
const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
let seq = 0xa000;
const nid = () => id((seq++).toString(16));
const { admin: ADMIN, applicator: APP } = USERS;
const [CUSTOMER, PRODUCT] = [nid(), nid()];
const DAY = '2026-11-20';
let mainId;

function check(key, name, expected, observed) {
  const pass = String(expected) === String(observed);
  CASES.push(pass);
  say(`CASE ${key.padEnd(4)} ${pass ? 'PASS' : 'FAIL'} | ${name} | expected=${expected} | observed=${observed}`);
}
const rpc = (actor, expression, commit = true) =>
  attempt(actor, `SET LOCAL ROLE authenticated; SELECT ${expression} INTO r; RESET ROLE; v:=r::text;`, { commit });
function call(actor, expression, label) {
  const raw = rpc(actor, expression);
  assert.ok(raw.startsWith('ok|'), `${label}: ${raw}`);
  return JSON.parse(raw.slice(3));
}
const code = (raw) => (raw.startsWith('ok|') ? 'ok' : (/[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+/.exec(raw) ?? [raw])[0]);

const adminSql = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: sql });
/** What the template was built from: every earlier migration, the baseline and the harness, as this checkout has them. */
function fingerprint() {
  const hash = createHash('sha256');
  const add = (...parts) => hash.update(parts.at(-1)).update(readFileSync(path.join(ROOT, ...parts)));
  const files = (...dir) => readdirSync(path.join(ROOT, ...dir)).filter((name) => !name.startsWith('.')).sort();
  files('supabase', 'migrations').filter((name) => name.endsWith('.sql') && name < STEM).forEach((name) => add('supabase', 'migrations', name));
  files('supabase', 'baselines').forEach((name) => add('supabase', 'baselines', name));
  add('scripts', 'smoke', 'undo-paths', 'harness.mjs');
  return `tank-leftover ${hash.digest('hex')}`;
}
function prepareDatabase() {
  if (KEEP && docker(['inspect', NAME], { allowFailure: true }).status === 0) {
    assert.equal(adminSql("SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname='tlc_base';").stdout.trim(), fingerprint(),
      `${NAME} has no tlc_base template built from this checkout, so nothing in it was touched. Remove it if it is yours, or use another name`);
    adminSql('DROP DATABASE IF EXISTS postgres WITH (FORCE);');
    adminSql('CREATE DATABASE postgres OWNER postgres TEMPLATE tlc_base;');
    return;
  }
  buildContainer({ stopBefore: `${STEM}.sql` });
  seedUsers();
  if (KEEP) {
    adminSql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='postgres' AND pid<>pg_backend_pid();
      CREATE DATABASE tlc_base TEMPLATE postgres; COMMENT ON DATABASE tlc_base IS '${fingerprint()}';`);
  }
}

/** A rig of its own per case, so one case's tank is never another's last tank. */
function mkRig() {
  const rig = nid();
  psql(`INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${rig}','[TLC] Rig ${rig.slice(-4)}','ground','active');`);
  return rig;
}
function mkJob(rig) {
  const [job, field, line] = [nid(), nid(), nid()];
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${field}','${CUSTOMER}','[TLC] Field ${field.slice(-4)}',10,true,'IA'); COMMIT;
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
      VALUES ('${job}','TLC-${job.slice(-4)}','${CUSTOMER}','${DAY}','scheduled','${APP}','${rig}',10,10,'${ADMIN}',2026);
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${job}','${field}',10,0);
    BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
      VALUES ('${line}','${job}','${PRODUCT}',1,'gal',0.25,'gal/ac',false,500,1250,0,'Main Warehouse'); COMMIT;`);
  return { job, field, rig };
}
/** 200 gallons, so a 10 acre pass at 10 gal/ac leaves half. leftover: [gallons, what became of it] or null for not recorded. */
function mix(jobs, leftover) {
  const load = nid();
  const reply = call(ADMIN, `public.confirm_field_load('${load}'::uuid,'${jobs[0].rig}'::uuid,'[UNDO] Applicator',200,100,${leftover ? `${leftover[0]},${q(leftover[1])}` : 'NULL,NULL'},
    ARRAY[${jobs.map((j) => `'${j.job}'::uuid`).join(',')}],${q(JSON.stringify([{ product_id: PRODUCT, amount: 5, unit: 'gal', warehouse_id: mainId }]))}::jsonb,'mix-${load}')`, 'mix');
  return Object.assign(new String(load), { reply });
}
const read = (load) => call(ADMIN, `public.get_field_load('${load}'::uuid)`, 'read');
const revision = (load) => val(`SELECT current_revision_id::text FROM public.field_loads WHERE id='${load}';`);
function correct(load, amount) {
  const tank = read(load);
  const [row] = tank.revisions.at(-1).inputs;
  return call(ADMIN, `public.correct_field_load('${load}'::uuid,'${tank.current_revision_id}'::uuid,'scale ticket',${q(JSON.stringify([{ product_id: PRODUCT, amount, unit: 'gal', warehouse_id: mainId,
    ...(row.input_id ? { saved_input_id: row.input_id } : {}) }]))}::jsonb,'fix-${nid()}')`, 'correct');
}
const record = (load, gallons, what) => rpc(ADMIN, `public.record_field_load_leftover('${load}'::uuid,'${revision(load)}'::uuid,${gallons},${q(what)},'left-${nid()}')`);
function spray(j, load) {
  call(APP, `public.save_field_work_pass('${j.job}'::uuid,${q(JSON.stringify({ applicator_id: APP, vehicle_id: j.rig, field_id: j.field, start_at: `${DAY}T09:00:00-06:00`, end_at: `${DAY}T10:00:00-06:00`,
    carrier_rate_gpa: '10', crew_member_ids: [], rup_values: [], segments: [{ load_id: String(load), sprayed_revision_id: revision(load), observed_revision_id: revision(load), applied_acres: '10' }] }))}::jsonb,NULL,NULL,NULL,'pass-${nid()}')`, 'pass');
}
const closeExpr = (j) => `public.close_field_job('${j.job}'::uuid,'close-${j.job}')`;
/** What the tank says, and whether the job could close now (tried, then rolled back). */
const said = (load) => { const tank = read(load); return 'leftover_is_current' in tank ? String(tank.leftover_is_current) : 'not said'; };
const now = (load, j) => `${said(load)}, close ${code(rpc(ADMIN, closeExpr(j), false))}`;
const REQUIRED = 'FIELD_JOB_CLOSE_LEFTOVER_REQUIRED';

/** Each tank walked step by step: what closing says never changes, and before the migration nobody is told. */
const WALKS = {
  A: ['none recorded, then recorded, then corrected, then recorded again', () => {
    const j = mkJob(mkRig()); const load = mix([j], null); spray(j, load);
    const steps = [now(load, j)];
    assert.equal(code(record(load, 100, 'to_tote')), 'ok'); steps.push(now(load, j));
    correct(load, 6); steps.push(now(load, j));
    assert.equal(code(record(load, 100, 'to_tote')), 'ok'); steps.push(now(load, j));
    return steps;
  }, ['false', 'true', 'false', 'true'], [REQUIRED, 'ok', REQUIRED, 'ok']],
  B: ['recorded with the new tank, then corrected', () => {
    const j = mkJob(mkRig()); const load = mix([j], [100, 'to_tote']); spray(j, load);
    const steps = [now(load, j)]; correct(load, 6); steps.push(now(load, j));
    return steps;
  }, ['true', 'false'], ['ok', REQUIRED]],
  C: ['corrected after its leftover was carried into the next tank: the leftover follows', () => {
    const j = mkJob(mkRig()); const load = mix([j], [100, 'carried']); spray(j, load);
    const next = mix([mkJob(j.rig)], [0, 'ran_dry']);
    assert.equal(Number(read(next).carried_in_gallons), 100, 'the next tank took it');
    const steps = [now(load, j)]; correct(load, 6); steps.push(now(load, j));
    assert.equal(val(`SELECT string_agg(trim_scale(CASE WHEN l.id='${load}' THEN l.leftover_gallons ELSE l.carried_in_gallons END)::text,' ') FROM public.field_loads l WHERE l.id IN ('${load}','${next}');`), '100 100', 'neither the leftover nor what the next tank took moved');
    return steps;
  }, ['true', 'true'], ['ok', 'ok']],
  D: ['two jobs on one tank, corrected, then one ended unsprayed: the open one still needs it, and it can be recorded', () => {
    const rig = mkRig(); const [open, ended] = [mkJob(rig), mkJob(rig)]; const load = mix([open, ended], [100, 'to_tote']); spray(open, load);
    correct(load, 6);
    call(ADMIN, `public.end_field_job_unsprayed('${ended.job}'::uuid,'not needed','end-${ended.job}')`, 'end unsprayed');
    const steps = [now(load, open)];
    assert.equal(code(record(load, 100, 'to_tote')), 'ok'); steps.push(now(load, open));
    return steps;
  }, ['false', 'true'], [REQUIRED, 'ok']],
  E: ['corrected on a closed job with a correction open: the leftover follows', () => {
    const j = mkJob(mkRig()); const load = mix([j], [100, 'to_tote']); spray(j, load);
    call(ADMIN, closeExpr(j), 'close');
    call(ADMIN, `public.start_field_job_correction('${j.job}'::uuid,'proof','start-${j.job}')`, 'start correction');
    const steps = [`${said(load)}, closed`]; correct(load, 6); steps.push(`${said(load)}, closed`);
    return steps;
  }, ['true', 'true'], null],
  F: ['one job on the tank completed and one open, corrected: the leftover follows, so the open one needs nothing', () => {
    const rig = mkRig(); const [open, done] = [mkJob(rig), mkJob(rig)]; const load = mix([open, done], [0, 'ran_dry']);
    spray(open, load); spray(done, load);
    call(ADMIN, closeExpr(done), 'close');
    call(ADMIN, `public.start_field_job_correction('${done.job}'::uuid,'proof','start-${done.job}')`, 'start correction');
    correct(load, 6);
    return [now(load, open)];
  }, ['true'], ['ok']],
  G: ['corrected first, and then its leftover was carried into the next tank: the same amount can be recorded again', () => {
    const j = mkJob(mkRig()); const load = mix([j], [100, 'carried']); spray(j, load);
    correct(load, 6);
    const next = mix([mkJob(j.rig)], [0, 'ran_dry']);
    /** Both tanks and the stock, without the stamp and the time of the change. */
    const amounts = () => val(`SELECT md5((SELECT string_agg((to_jsonb(l) - 'leftover_recorded_revision_id' - 'updated_at')::text,'#' ORDER BY l.id) FROM public.field_loads l WHERE l.id IN ('${load}','${next}'))
      || (SELECT string_agg(to_jsonb(i)::text,'#' ORDER BY i.id) FROM public.inventory i WHERE i.product_id='${PRODUCT}') || (SELECT count(*) FROM public.inventory_transactions));`);
    const was = amounts();
    const steps = [now(load, j)];
    carriedAnswers = [record(load, 90, 'carried'), record(load, 100, 'to_tote'), record(load, 100, 'carried')].map(code).join(', ');
    carriedAnswers += amounts() === was ? ', amounts and stock same' : ', SOMETHING ELSE CHANGED';
    steps.push(now(load, j));
    return steps;
  }, ['false', 'true'], [REQUIRED, 'ok'], [REQUIRED, REQUIRED]],
  H: ['corrected, nothing carried from it, and a later tank on the rig: it still cannot be marked carried, and can be recorded otherwise', () => {
    const j = mkJob(mkRig()); const load = mix([j], [0, 'ran_dry']); spray(j, load);
    correct(load, 6);
    mix([mkJob(j.rig)], [0, 'ran_dry']);
    assert.equal(code(record(load, 100, 'carried')), 'FIELD_LOAD_CARRY_REQUIRES_LAST');
    const steps = [now(load, j)];
    assert.equal(code(record(load, 100, 'to_tote')), 'ok'); steps.push(now(load, j));
    return steps;
  }, ['false', 'true'], [REQUIRED, 'ok']],
};
let carriedAnswers = '';
function walk(when) {
  for (const [key, [name, run, values, closingAfter, closingBefore = closingAfter]] of Object.entries(WALKS)) {
    const closing = when === 'before' ? closingBefore : closingAfter;
    const expected = values.map((value, i) => `${when === 'before' ? 'not said' : value}, ${closing ? `close ${closing[i]}` : 'closed'}`).join(' > ');
    check(`${key}${when === 'before' ? 'a' : 'b'}`, name, expected, run().join(' > '));
  }
  check(when === 'before' ? 'G2a' : 'G2b', 'recording the taken leftover of G: 90 gallons carried, 100 to a tote, then 100 carried as saved',
    `FIELD_LOAD_CARRY_ALREADY_TAKEN, FIELD_LOAD_CARRY_ALREADY_TAKEN, ${when === 'before' ? 'FIELD_LOAD_CARRY_REQUIRES_LAST' : 'ok'}, amounts and stock same`, carriedAnswers);
}

const functionState = () => val(`SELECT (SELECT md5(string_agg(concat_ws('|',pg_get_functiondef(p.oid),p.proowner,p.proacl::text,obj_description(p.oid,'pg_proc')),'#' ORDER BY p.oid)) FROM pg_proc p
    WHERE p.oid IN ('public._field_load_public_json(uuid)'::regprocedure,'public.record_field_load_leftover(uuid,uuid,numeric,text,text)'::regprocedure))||' '||
  (SELECT md5(string_agg(version||name,'#' ORDER BY version)) FROM supabase_migrations.schema_migrations);`);
const dataState = () => val(`SELECT md5(${['field_loads', 'field_load_revisions', 'field_load_inputs', 'inventory', 'inventory_transactions', 'application_records', 'idempotency_keys']
  .map((t) => `COALESCE((SELECT string_agg(md5(to_jsonb(x)::text),'' ORDER BY md5(to_jsonb(x)::text)) FROM public.${t} x),'none')`).join('||')});`);
/** Every tank as the function answers it, the new key left out. */
const answers = () => val("SELECT md5(string_agg((public._field_load_public_json(l.id) - 'leftover_is_current')::text,'#' ORDER BY l.id)) FROM public.field_loads l;");
const smoke = (text = lf(SMOKE)) => (/SMOKE_[A-Z]+[^\n]*/.exec(psql(text, { allowFailure: true }).stderr) ?? ['no answer'])[0].trim();
const undo = () => { const run = psql(lf(REVERSE), { allowFailure: true }); return run.status === 0 ? 'undone' : (/TANK_LEFTOVER_CURRENT_REVERSE: [^\n]*/.exec(run.stderr) ?? [run.stderr])[0].trim(); };

/** The smoke against a copy of the function that answers wrong, both rolled back. */
const RIGHT = 'l.leftover_disposition IS NOT NULL AND l.leftover_recorded_revision_id IS NOT DISTINCT FROM l.current_revision_id';
function smokeOnWrong(wrong) {
  const text = lf(FILE);
  const from = text.indexOf('CREATE OR REPLACE FUNCTION');
  const made = text.slice(from, text.indexOf('$function$;', from) + 11);
  assert.equal(made.split(RIGHT).length, 2, 'the text to break is there once');
  const broken = made.replace(RIGHT, () => wrong);
  const body = (sql) => createHash('md5').update(sql.slice(sql.indexOf('$function$') + 10, sql.lastIndexOf('$function$'))).digest('hex');
  assert.ok(lf(SMOKE).includes(body(made)), 'the smoke pins the reviewed body');
  return smoke(`BEGIN;\n${broken}\n${lf(SMOKE).replace(body(made), body(broken))}`).startsWith('SMOKE_FAIL') ? 'caught' : 'NOT CAUGHT';
}

function prove() {
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
      INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${CUSTOMER}','[TLC] Proof Farm',true,1);
      INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup,epa_registration)
        VALUES ('${PRODUCT}','[TLC] Product','liquid','Gal','Gal','gal',5,12.5,12.5,12.5,true,false,'EPA-TLC'); COMMIT;
    INSERT INTO public.warehouses(name,is_active) SELECT 'Main Warehouse',true WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name='Main Warehouse');
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order) VALUES ('${PRODUCT}','Main Warehouse',1000,0,0)
      ON CONFLICT(product_id,location) DO UPDATE SET quantity_available=1000;
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
  mainId = val("SELECT id::text FROM public.warehouses WHERE name='Main Warehouse';");

  say('--- BEFORE the migration ---');
  walk('before');
  const [stateBefore, data, tanks] = [functionState(), dataState(), answers()];
  check('M1', 'the smoke says the migration is not applied', 'SMOKE_PREREQ', smoke().slice(0, 12));
  const apart = psql(lf(FILE), { allowFailure: true });
  check('M2', 'run one statement at a time it is refused and changes nothing', 'refused, same', `${apart.status === 0 ? 'APPLIED' : 'refused'}, ${functionState() === stateBefore ? 'same' : 'CHANGED'}`);
  applyAsOneMessage(FILE);
  const stateAfter = functionState();
  check('M3', 'applying it changes no row, and every tank reads as before but for the new key', 'same, same', `${dataState() === data ? 'same' : 'CHANGED'}, ${answers() === tanks ? 'same' : 'CHANGED'}`);
  const twice = applyAsOneMessage(FILE, { allowFailure: true });
  check('M4', 'applying it twice is refused', 'TANK_LEFTOVER_CURRENT_PREFLIGHT', (/TANK_LEFTOVER_CURRENT_PREFLIGHT/.exec(twice.stderr) ?? ['ran'])[0]);

  say('--- AFTER the migration ---');
  walk('after');
  const j = mkJob(mkRig());
  const fresh = mix([j], [0, 'ran_dry']);
  check('R1', 'the reply of a new tank saved with its leftover says false, on a tank with one revision; reading it says true', 'false, 1 revision, then true',
    `${fresh.reply.leftover_is_current}, ${fresh.reply.revisions.length} revision, then ${said(fresh)}`);
  const list = call(ADMIN, "(SELECT jsonb_object_agg(x.job_id, x.rig_last_load->'leftover_is_current') FROM public.get_mixable_jobs() x)", 'job list');
  check('R2', 'the job list says it of the latest tank too', 'true', String(list[j.job]));
  check('R3', 'no login can call the private function, and only a signed-in one can record a leftover', 'false false false, false true false', val(`SELECT string_agg(has_function_privilege(who,'public._field_load_public_json(uuid)','EXECUTE')::text,' ' ORDER BY who)
    ||', '||string_agg(has_function_privilege(who,'public.record_field_load_leftover(uuid,uuid,numeric,text,text)','EXECUTE')::text,' ' ORDER BY who) FROM unnest(ARRAY['anon','authenticated','service_role']) who;`));
  const later = dataState();
  check('R4', 'the rolled-back smoke passes and writes nothing', 'SMOKE_PASS_ROLLBACK, same', `${smoke().split(' ')[0]}, ${dataState() === later ? 'same' : 'CHANGED'}`);
  check('R5', 'the smoke catches a wrong answer: always true, always false, only that one is recorded', 'caught, caught, caught',
    ['true', 'false', 'l.leftover_disposition IS NOT NULL'].map(smokeOnWrong).join(', '));

  say('--- UNDO ---');
  psql("INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES ('20270601000000','20270601000000_later',ARRAY[]::text[]);");
  check('U1', 'the undo is refused while a later migration is in the ledger', 'TANK_LEFTOVER_CURRENT_REVERSE: later migrations are applied: 20270601000000_later. Undo them first, newest first.', undo());
  psql("DELETE FROM supabase_migrations.schema_migrations WHERE version='20270601000000';");
  assert.equal(functionState(), stateAfter, 'the refusal left the migration as it was');
  const kept = dataState();
  check('U2', 'the undo puts back both functions and the ledger exactly, and changes no row', 'undone, as before, same',
    `${undo()}, ${functionState() === stateBefore ? 'as before' : 'NOT AS BEFORE'}, ${dataState() === kept ? 'same' : 'CHANGED'}`);
  check('U3', 'a second undo is refused', 'TANK_LEFTOVER_CURRENT_REVERSE: 20270504230000 is not in the ledger, so it is not applied here or what came later is unknown', undo());
  applyAsOneMessage(FILE);
  check('U4', 'the migration goes on again as the first time', 'same, true', `${functionState() === stateAfter ? 'same' : 'DIFFERENT'}, ${said(fresh)}`);
}

try {
  prepareDatabase();
  prove();
  const failed = CASES.filter((pass) => !pass).length;
  say(failed ? `PROOF_FAIL ${failed} of ${CASES.length}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${createHash('sha256').update(lf(FILE)).digest('hex')}`);
  process.exitCode = failed ? 1 : 0;
} finally {
  if (!KEEP) removeContainer();
  if (process.env.TANK_LEFTOVER_LOG) writeFileSync(process.env.TANK_LEFTOVER_LOG, `${OUT.join('\n')}\n`);
}
