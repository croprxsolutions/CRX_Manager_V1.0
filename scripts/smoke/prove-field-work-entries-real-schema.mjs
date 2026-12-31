#!/usr/bin/env node
/**
 * Disposable real-schema proof for field work entries/statuses (2.2).
 * Builds the production baseline plus the ordered origin/staging tail, then applies
 * 2.1 and 2.2 in release order. The container has no network and is removed only
 * when this process created it.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  attempt, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS,
} from './undo-paths/harness.mjs';

const BASE = '20270413210000_field_loads_and_stock.sql';
const CANDIDATE = '20270417120000_field_work_entries.sql';
// Tank-flag follow-up (Mason 2026-12-06): applied after 2.2. PROVE_WITHOUT_TANK_FLAG=1 skips it, to show the new cases fail on 2.2 alone.
const TANK_FLAG = '20270419170000_field_tank_flag_not_refuse.sql';
const WITH_TANK_FLAG = process.env.PROVE_WITHOUT_TANK_FLAG !== '1';
// Field 2.5 lite changes 2.2's correction and close rules on purpose; it has its own proof
// (scripts/smoke/prove-field-25-lite-real-schema.mjs), so this 2.2 proof stops before it, except its last two cases (TU1, TU2).
const FIELD_25 = '20270502010000_field_25_lite_usage_and_corrections.sql';
const STAGING_REF = 'origin/staging';
const PROOF_DIR = 'C:\\CRX_wt\\field-db-proof\\2.2';
const LOG_PATH = path.join(PROOF_DIR, 'full.log');
const SQL = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const HASH = createHash('sha256').update(SQL, 'utf8').digest('hex');
const OUT = [];
const CASES = [];
const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
const u = (n) => id(n);
const X = {
  customer: u('c1'), otherCustomer: u('c2'), thirdCustomer: u('c3'), vehicle: u('c5'), crew: u('c6'), crewMember: u('c7'),
  productX: u('b1'), productY: u('b2'), productDry: u('b3'),
  quote: u('c8'), quoteSprayedSection: u('c9'), quoteUnsprayedSection: u('ca'), quoteDoneSection: u('cb'),
  fieldA: u('e1'), fieldB: u('e2'), fieldC: u('e3'), fieldDup: u('e4'), fieldExtraPlan: u('e5'),
  fieldExtraEligible: u('e6'), fieldExtraIneligible: u('e7'), fieldNoteLink: u('e8'), fieldBlocker: u('e9'),
  fieldClean: u('ea'), fieldClosure: u('eb'), fieldGauge: u('ec'), fieldFlagOff: u('ed'), fieldRace: u('ee'), fieldLeftoverBlocker: u('f12'),
  fieldCorrection: u('f13'), fieldFullClosure: u('f14'), fieldCascade: u('f15'),
  s4b: u('d1'), duplicate: u('d2'), extras: u('d3'), noteLink: u('d4'), blockers: u('d5'),
  clean: u('d6'), closure: u('d7'), unsprayed: u('d8'), done: u('d9'), gauge: u('da'), flagOff: u('db'), leftoverBlocker: u('d1a'),
  oldPath: u('dc'), cancelPlain: u('dd'), cancelLoad: u('de'), cancelAcres: u('df'),
  raceSaveClose: u('d10'), raceCorrect: u('d11'), raceConfirm: u('d12'), raceLeftover: u('d13'),
  raceDone: u('d14'), raceCancel: u('d15'), raceSharedA: u('d16'), raceSharedB: u('d17'), raceLegacy: u('d18'), raceDelete: u('d21'), raceDeleteFirst: u('d22'),
  retry: u('d19'), raceSaveClose2: u('d1b'), raceSaveClose3: u('d1e'), raceCarryA: u('d23'), raceCarryB: u('d24'), raceAddA: u('d25'), raceAddB: u('d26'), raceClosure: u('d27'),
  correction: u('d1c'), cascade: u('d1d'), legacyRollup: u('d20'),
  loadA: u('201'), loadB: u('202'), loadUnsprayed: u('203'), loadGauge: u('204'), loadCancel: u('205'),
  loadRaceCorrect: u('206'), loadRaceLeftover: u('207'), loadRaceDone: u('208'), loadRaceShared: u('209'),
  loadFlagOff: u('20b'), loadDry: u('20c'),
  loadBlocker: u('210'), loadClosure: u('211'), loadJobDone: u('212'), loadClean: u('213'), loadRain: u('214'),
  loadPaper: u('215'), loadS35: u('216'), loadRaceConfirm: u('217'), loadRaceCancel: u('218'),
  loadRaceLegacy: u('219'), loadRetry: u('21a'), loadLeftoverBlocker: u('21b'),
  loadRaceSaveClose2: u('220'), loadRaceSaveClose3: u('221'), loadRaceCarryA: u('222'), loadRaceCarryB: u('223'), loadRaceAddA: u('224'), loadRaceAddB: u('225'),
  loadBooking: u('21c'), loadBookingUnsprayed: u('21d'),
  loadCorrection: u('21e'), loadExtras: u('21f'),
  lineX: u('f1'), lineY: u('f2'), lineDup: u('f3'), linePrice: u('f4'), lineCorrection: u('f6'),
  inactive: u('a5'), entity: u('a6'), applicator2: u('a7'), applicator3: u('a8'), deniedRep: u('a9'), admin2: u('aa'),
};
const MAIN = 'Main Warehouse';
const FIELD_APP = USERS.applicator;
const DATE1 = '2026-11-20T09:00:00-06:00';
const DATE2 = '2026-11-20T10:00:00-06:00';
const c = (product, amount, unit = 'gal', job = null, line = null) => ({
  product_id: product, amount, unit, ...(job ? { job_id: job } : {}), ...(line ? { job_chemical_id: line } : {}),
});
const asUser = (statement) => `SET LOCAL ROLE authenticated; ${statement} RESET ROLE;`;

function say(line) { OUT.push(line); console.log(line); }
function caseResult(number, name, expected, observed, pass = true) {
  CASES.push({ number, name, expected: String(expected), observed: String(observed), pass });
  say(`CASE ${String(number).padStart(2, '0')} ${pass ? 'PASS' : 'FAIL'} | ${name} | expected=${expected} | observed=${observed}`);
  // FW22_KEEP_GOING=1 (fail-before runs only): record a failed case and continue; the run still ends PROOF_FAIL.
  assert.ok(pass || process.env.FW22_KEEP_GOING === '1', `case ${number} failed: ${name}; expected ${expected}; observed ${observed}`);
}
function ok(raw, label) {
  assert.ok(raw.startsWith('ok|'), `${label} failed: ${raw}`);
  return JSON.parse(raw.slice(3));
}
function rpc(actor, expression, { commit = false } = {}) {
  return attempt(actor, `${asUser(`SELECT ${expression} INTO r;`)} v:=r::text;`, { commit });
}
// Historical payer splits cannot be created through the current office RPC until FP4.
// Seed the disposable history through its internal validated writer as postgres with admin claims.
function seedHistoricalSplit(fieldId, effectiveFrom, payers, reason) {
  return attempt(USERS.admin, `r:=public._set_field_billing_split_20270303('${fieldId}'::uuid,'${effectiveFrom}'::date,
    ${q(JSON.stringify(payers))}::jsonb,NULL,${q(reason)},'${USERS.admin}'::uuid,true); v:=r::text;`, { commit: true });
}
function scalarRpc(actor, statement) {
  const raw = attempt(actor, `${asUser(`${statement} INTO v;`)}`);
  assert.ok(raw.startsWith('ok|'), `scalar RPC failed: ${raw}`);
  return raw.slice(3);
}
function refuseRpc(actor, expression, expectedPrefix = '') {
  const raw = rpc(actor, expression);
  assert.ok(!raw.startsWith('ok|'), `expected refusal ${expectedPrefix}, got ${raw}`);
  if (expectedPrefix) assert.ok(raw.includes(expectedPrefix), `expected ${expectedPrefix}, got ${raw}`);
  return raw;
}
function statementProbe(actor, statement, expectedPrefix = '') {
  const raw = attempt(actor, `${asUser(`${statement};`)}`);
  if (expectedPrefix) assert.ok(raw.includes(expectedPrefix), `expected ${expectedPrefix}, got ${raw}`);
  return raw;
}
function attemptAnon(statement) {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], {
    input: `SELECT set_config('request.jwt.claims','{"role":"anon"}',true); SET ROLE anon; ${statement};`, allowFailure: true,
  });
}
function git(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}
function migrationFiles() {
  const r = spawnSync(process.execPath, ['scripts/list-post-baseline-migrations.mjs'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split(/\r?\n/).filter((x) => x.startsWith('supabase/migrations/')).map((x) => path.basename(x));
}
function stagingTailMigrations(stagingHead) {
  const remote = git(['ls-tree', '-r', '--name-only', stagingHead, 'supabase/migrations'])
    .split(/\r?\n/).filter((x) => x.startsWith('supabase/migrations/') && x.endsWith('.sql'));
  const local = new Set(readdirSync(path.join(ROOT, 'supabase', 'migrations')).filter((x) => x.endsWith('.sql')));
  const tail = remote.filter((x) => !local.has(path.basename(x))).sort();
  const localBefore = [...local].filter((x) => x < BASE).sort();
  const latestLocal = localBefore.at(-1);
  const missingPrefix = tail.map((x) => path.basename(x)).filter((x) => x < BASE);
  assert.ok(missingPrefix.every((x) => !latestLocal || x > latestLocal),
    `staging has a missing pre-2.1 migration that cannot follow local prefix: ${missingPrefix.join(', ')}`);
  // While 2.2 itself is branch-only, nothing on staging may sort after it (staging would apply 2.2 last).
  // Once 2.2 is on staging, staging-only migrations after it replay before the branch's own follow-ups (see
  // prove()), so a branch need not merge staging, or restamp, just to run this proof (restamps are the captain's job).
  const afterCandidate = tail.map((x) => path.basename(x)).filter((x) => x > CANDIDATE);
  assert.ok(afterCandidate.length === 0 || remote.some((x) => path.basename(x) === CANDIDATE),
    `origin/staging has migration(s) after ${CANDIDATE}; restamp 2.2 after the current staging tail: ${afterCandidate.join(', ')}`);
  const branchDelta = git(['diff', '--name-status', 'HEAD', stagingHead, '--', 'supabase/migrations'])
    // Branch-only migrations (2.1, 2.2) show as D from HEAD to staging; only staging-side changes must equal the tail.
    .split(/\r?\n/).filter(Boolean).filter((x) => !x.startsWith('D'));
  assert.deepEqual(branchDelta.map((x) => x.slice(1).trim()).sort(), tail.sort(),
    'staging migration changes do not match the replayable staging tail');
  return tail;
}
function applySql(sql, label) {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-1', '-v', 'ON_ERROR_STOP=1'], {
    input: sql, allowFailure: true,
  });
  assert.equal(r.status, 0, `${label} failed:\n${r.stdout}\n${r.stderr}`);
}
// Record an applied migration as live does: a later migration's preflight may look for it by name.
function recordApplied(name) {
  const stem = path.basename(name, '.sql');
  psql(`INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES (${q(stem.slice(0, 14))},${q(stem)},ARRAY[]::text[]) ON CONFLICT (version) DO NOTHING;`);
}

function setupUsersAndData() {
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
    ('${X.inactive}','work-inactive@example.invalid','{"full_name":"[UNDO] Inactive Applicator","role":"applicator"}'::jsonb),
    ('${X.entity}','work-entity@example.invalid','{"full_name":"[UNDO] Entity Recipient","role":"entity_recipient"}'::jsonb),
    ('${X.applicator2}','work-app2@example.invalid','{"full_name":"[UNDO] Applicator 2","role":"applicator"}'::jsonb),
    ('${X.applicator3}','work-app3@example.invalid','{"full_name":"[UNDO] Applicator 3","role":"applicator"}'::jsonb),
    ('${X.deniedRep}','work-denied@example.invalid','{"full_name":"[UNDO] Jobs Denied Rep","role":"sales_rep"}'::jsonb),
    ('${X.admin2}','work-admin2@example.invalid','{"full_name":"[UNDO] Admin 2","role":"admin"}'::jsonb);
    BEGIN; SET LOCAL session_replication_role=replica;
      UPDATE public.profiles SET is_active=false WHERE id='${X.inactive}';
      UPDATE public.profiles SET role='entity_recipient' WHERE id='${X.entity}';
      UPDATE public.profiles SET role='sales_rep',is_active=true,denied_pages=ARRAY['jobs'] WHERE id='${X.deniedRep}';
    COMMIT;
    BEGIN; SET LOCAL session_replication_role=replica;
      INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES
        ('${X.customer}','[UNDO] Work Main Farm',true,2),('${X.otherCustomer}','[UNDO] Work Other Farm',true,1),
        ('${X.thirdCustomer}','[UNDO] Work Third Farm',true,3);
      INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES
        ('${X.fieldA}','${X.customer}','[UNDO] S4b Field A',49,true,'IA'),
        ('${X.fieldB}','${X.customer}','[UNDO] S4b Field B',110,true,'IA'),
        ('${X.fieldC}','${X.customer}','[UNDO] S4b Field C',69,true,'IA'),
        ('${X.fieldDup}','${X.customer}','[UNDO] Duplicate Field',100,true,'IA'),
        ('${X.fieldExtraPlan}','${X.customer}','[UNDO] Extra Plan Field',10,true,'IA'),
        ('${X.fieldExtraEligible}','${X.thirdCustomer}','[UNDO] Eligible Extra Field',12,true,'IA'),
        ('${X.fieldExtraIneligible}','${X.otherCustomer}','[UNDO] Ineligible Extra Field',15,true,'IA'),
        ('${X.fieldNoteLink}','${X.customer}','[UNDO] Note Link Field',10,true,'IA'),
        ('${X.fieldBlocker}','${X.customer}','[UNDO] Blocker Field',20,true,'IA'),
        ('${X.fieldClean}','${X.customer}','[UNDO] Clean Field',10,true,'IA'),
        ('${X.fieldClosure}','${X.customer}','[UNDO] Closure Field',71,true,'IA'),
        ('${X.fieldGauge}','${X.customer}','[UNDO] Gauge Field',10,true,'IA'),
        ('${X.fieldFlagOff}','${X.customer}','[UNDO] Flag Off Field',10,true,'IA'),
        ('${X.fieldRace}','${X.customer}','[UNDO] Race Field',10,true,'IA'),
        ('${u('f10')}','${X.customer}','[UNDO] Dry Load Field',10,true,'IA'),
        ('${u('f11')}','${X.customer}','[UNDO] Retry Field',10,true,'IA'),
        ('${X.fieldLeftoverBlocker}','${X.customer}','[UNDO] Leftover Blocker Field',10,true,'IA'),
        ('${X.fieldCorrection}','${X.customer}','[UNDO] Correction Field',10,true,'IA'),
        ('${X.fieldFullClosure}','${X.customer}','[UNDO] Fully Closed Field',10,true,'IA'),
        ('${X.fieldCascade}','${X.customer}','[UNDO] Cascade Field',1,true,'IA');
      INSERT INTO public.restricted_use_state_prompts(id,state,field_key,label) VALUES
        ('${u('9fc')}','IA','fw22_wind','[UNDO] Wind direction'),('${u('9fd')}','NE','fw22_ne','[UNDO] Nebraska only');
      INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,
          current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup,epa_registration) VALUES
        ('${X.productX}','[UNDO] Work Product X','liquid','Gal','Gal','gal',5,12.34,23.45,34.56,true,false,'EPA-X'),
        ('${X.productY}','[UNDO] Work Product Y','liquid','Gal','Gal','gal',5,10.01,20.02,30.03,true,true,'EPA-Y'),
        ('${X.productDry}','[UNDO] Work Dry Product','dry','oz','oz','oz',5,5.01,6.02,7.03,true,false,'EPA-D');
      -- First use of a product ends its "could be free" mark (20270501100000), and that edit re-checks its units, which
      -- refuses the dry product's 'oz'. These three start with the mark already off, so first use edits nothing.
      UPDATE public.products SET no_cost_eligible=false WHERE id IN ('${X.productX}','${X.productY}','${X.productDry}');
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order) VALUES
      ('${X.productX}','${MAIN}',1000,0,0),('${X.productY}','${MAIN}',1000,0,0),('${X.productDry}','${MAIN}',1000,0,0)
      ON CONFLICT(product_id,location) DO UPDATE SET quantity_available=EXCLUDED.quantity_available,quantity_prebooked=0,quantity_on_order=0;
      INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES
        ('${X.vehicle}','[UNDO] Work Rig','ground','active');
      INSERT INTO public.ground_crews(id,name,created_by) VALUES ('${X.crew}','[UNDO] Work Crew','${USERS.admin}');
      INSERT INTO public.ground_crew_members(id,crew_id,name,profile_id,is_active) VALUES
        ('${X.crewMember}','${X.crew}','[UNDO] Work Crew Member',NULL,true);
    SET LOCAL session_replication_role=origin; COMMIT;
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season) VALUES
      ('${X.s4b}','FW22-001','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',228,1,'${USERS.admin}',2026),
      ('${X.duplicate}','FW22-002','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',100,1,'${USERS.admin}',2026),
      ('${X.extras}','FW22-003','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,0.5,'${USERS.admin}',2026),
      ('${X.noteLink}','FW22-004','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.blockers}','FW22-005','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',20,1,'${USERS.admin}',2026),
      ('${X.clean}','FW22-006','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.closure}','FW22-007','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',71,0.1,'${USERS.admin}',2026),
      ('${X.unsprayed}','FW22-008','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',0,1,'${USERS.admin}',2026),
      ('${X.done}','FW22-009','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.gauge}','FW22-010','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.flagOff}','FW22-011','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.oldPath}','FW22-012','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.cancelPlain}','FW22-013','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',0,1,'${USERS.admin}',2026),
      ('${X.cancelLoad}','FW22-014','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',0,1,'${USERS.admin}',2026),
      ('${X.cancelAcres}','FW22-015','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceSaveClose}','FW22-020','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceCorrect}','FW22-021','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceConfirm}','FW22-022','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceLeftover}','FW22-023','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceDone}','FW22-024','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceCancel}','FW22-025','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceDelete}','FW22-037','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceDeleteFirst}','FW22-038','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceSharedA}','FW22-026','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceSharedB}','FW22-027','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceLegacy}','FW22-028','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',0,1,'${USERS.admin}',2026);
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season) VALUES
      ('${X.retry}','FW22-030','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.leftoverBlocker}','FW22-031','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceSaveClose2}','FW22-032','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.correction}','FW22-033','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceSaveClose3}','FW22-035','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceCarryA}','FW22-039','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceCarryB}','FW22-040','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceAddA}','FW22-041','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceAddB}','FW22-042','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026),
      ('${X.raceClosure}','FW22-043','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026);
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season) VALUES
      ('${X.cascade}','FW22-034','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',0,1,'${USERS.admin}',2026);
    UPDATE public.app_settings SET setting_value='false' WHERE setting_key='field_batch_stock_enabled';
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season,stock_path) VALUES
      ('${u('ef')}','FW22-029','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',0,1,'${USERS.admin}',2026,'at_completion'),
      ('${X.legacyRollup}','FW22-036','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,1,'${USERS.admin}',2026,'at_completion');
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';
    UPDATE public.jobs SET status='in_progress' WHERE id='${u('ef')}';
    UPDATE public.jobs SET carrier_rate_gpa=0 WHERE id='${X.oldPath}';
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES
      ('${X.s4b}','${X.fieldA}',49,0),('${X.s4b}','${X.fieldB}',110,1),('${X.s4b}','${X.fieldC}',69,2),
      ('${X.duplicate}','${X.fieldDup}',100,0),('${X.extras}','${X.fieldExtraPlan}',10,0),
      ('${X.noteLink}','${X.fieldNoteLink}',10,0),('${X.blockers}','${X.fieldBlocker}',20,0),
      ('${X.clean}','${X.fieldClean}',10,0),('${X.closure}','${X.fieldClosure}',71,0),('${X.closure}','${X.fieldFullClosure}',10,1),
      ('${X.done}','${X.fieldClean}',10,0),('${X.gauge}','${X.fieldGauge}',10,0),
      ('${X.flagOff}','${X.fieldFlagOff}',10,0),('${X.cancelAcres}','${X.fieldClean}',10,0),
      ('${X.raceSaveClose}','${X.fieldRace}',10,0),('${X.raceCorrect}','${X.fieldRace}',10,0),
      ('${X.raceConfirm}','${X.fieldRace}',10,0),('${X.raceLeftover}','${X.fieldRace}',10,0),
      ('${X.raceDone}','${X.fieldRace}',10,0),('${X.raceCancel}','${X.fieldRace}',10,0),
      ('${X.raceDelete}','${X.fieldRace}',10,0),
      ('${X.raceDeleteFirst}','${X.fieldRace}',10,0),
      ('${X.raceSharedA}','${X.fieldRace}',10,0),('${X.raceSharedB}','${X.fieldClean}',10,0),
      ('${X.raceLegacy}','${X.fieldRace}',10,0),('${X.oldPath}','${u('f10')}',10,0),('${X.retry}','${u('f11')}',10,0),
      ('${X.leftoverBlocker}','${X.fieldLeftoverBlocker}',10,0),('${X.raceSaveClose2}','${X.fieldRace}',10,0),
      ('${X.correction}','${X.fieldCorrection}',10,0),('${X.cascade}','${X.fieldCascade}',1,0),
      ('${X.raceSaveClose3}','${X.fieldRace}',10,0),('${X.raceCarryA}','${X.fieldRace}',10,0),('${X.raceCarryB}','${X.fieldRace}',10,0),
      ('${X.raceAddA}','${X.fieldRace}',10,0),('${X.raceAddB}','${X.fieldRace}',10,0),('${X.raceClosure}','${X.fieldRace}',10,0);
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,source_vendor_id,
        cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse) VALUES
      ('${X.lineX}','${X.s4b}','${X.productX}',1,'gal',0.25,'gal',false,NULL,500,4137,0,'${MAIN}'),
      ('${X.lineY}','${X.s4b}','${X.productY}',1,'gal',0.1875,'gal',false,NULL,500,2319,1,'${MAIN}'),
      ('${X.lineDup}','${X.duplicate}','${X.productX}',1,'gal',1,'gal',false,NULL,500,1234,0,'${MAIN}'),
      ('${X.linePrice}','${X.clean}','${X.productX}',1,'gal',1,'gal',false,NULL,500,1234,0,'${MAIN}'),
      ('${X.lineCorrection}','${X.correction}','${X.productX}',1,'gal',0.5,'gal',false,NULL,500,1234,0,'${MAIN}'),
      ('${u('f5')}','${X.oldPath}','${X.productDry}',1,'oz',2,'oz',false,NULL,500,601,0,'${MAIN}');
    INSERT INTO public.quotes(id,quote_number,customer_id,created_by,status,is_planned)
      VALUES ('${X.quote}','FW22-BOOKING','${X.customer}','${USERS.admin}','draft',true);
    INSERT INTO public.quote_sections(id,quote_id,section_name,sort_order) VALUES
      ('${X.quoteSprayedSection}','${X.quote}','[UNDO] Sprayed Close Booking',0),
      ('${X.quoteUnsprayedSection}','${X.quote}','[UNDO] Unsprayed Close Booking',1),
      ('${X.quoteDoneSection}','${X.quote}','[UNDO] Job Done Hold',2);
    SET LOCAL session_replication_role=replica;
    INSERT INTO public.quote_items(quote_id,section_id,product_id,sort_order,price_per_unit,current_cost,total_units_needed,
        price_unit,acres,actual_rate,rate_unit) VALUES
      ('${X.quote}','${X.quoteSprayedSection}','${X.productX}',0,23.45,5,5,'gal',10,0.5,'gal'),
      ('${X.quote}','${X.quoteUnsprayedSection}','${X.productX}',0,23.45,5,5,'gal',10,0.5,'gal'),
      ('${X.quote}','${X.quoteDoneSection}','${X.productX}',0,23.45,5,5,'gal',10,0.5,'gal');
    SET LOCAL session_replication_role=origin;`);
  const newBatchFixtures = [X.retry,X.leftoverBlocker,X.raceSaveClose2,X.correction,X.raceSaveClose3,X.cascade,X.raceCarryA,X.raceCarryB,X.raceAddA,X.raceAddB,X.raceClosure];
  assert.equal(scalar(`SELECT count(*) FROM public.jobs WHERE stock_path='batch' AND id IN (${newBatchFixtures.map((x) => `'${x}'`).join(',')});`), String(newBatchFixtures.length));
  assert.equal(scalar(`SELECT stock_path FROM public.jobs WHERE id='${u('ef')}';`), 'at_completion');
  assert.equal(scalar(`SELECT stock_path FROM public.jobs WHERE id='${X.legacyRollup}';`), 'at_completion');
}

function passPayload({ field = X.fieldClean, acres, segments = [], at = DATE1, note = null, crew = [], left = null, resume = null,
  applicator = FIELD_APP, start_weather = null, end_weather = null } = {}) {
  return { applicator_id: applicator, vehicle_id: X.vehicle, start_at: at, end_at: at,
    field_id: field, extra_field_note: field === null ? note : null, applied_acres: acres, notes: null, crew_member_ids: crew, segments,
    acres_left: left, resume_note: resume, rup_values: field === null ? [] : [{ prompt_id: u('9fc'), field_key: 'phone-sent', value: 'north' }], start_weather, end_weather };
}
function savePass(job, payload, key, recordId = null, version = null, gauge = null) {
  return `public.save_field_work_pass('${job}'::uuid,${q(JSON.stringify(payload))}::jsonb,${recordId ? `'${recordId}'::uuid` : 'NULL'},${version ?? 'NULL'},${gauge ? `${q(JSON.stringify(gauge))}::jsonb` : 'NULL'},${q(key)})`;
}
function confirmLoad(job, load, { product = X.productX, amount = 1, unit = 'gal', finished = 10, water = 0, inputJob = job,
  line = null, leftover = 0, disposition = 'ran_dry', actor = USERS.admin, jobs = [job], name = '[UNDO] Applicator' } = {}) {
  const inputs = [c(product, amount, unit, inputJob, line)];
  const expr = `public.confirm_field_load('${load}'::uuid,'${X.vehicle}'::uuid,${q(name)},${finished},${water},${leftover === null ? 'NULL' : leftover},${disposition === null ? 'NULL' : q(disposition)},ARRAY[${jobs.map((j) => `'${j}'::uuid`).join(',')}],${q(JSON.stringify(inputs))}::jsonb,${q(`confirm-${load}`)})`;
  return rpc(actor, expr, { commit: true });
}
function revision(load) {
  return scalar(`SELECT current_revision_id::text FROM public.field_loads WHERE id='${load}';`);
}
function saveSegment(load, acres, sprayed = null) {
  const rev = sprayed ?? revision(load);
  return { load_id: load, sprayed_revision_id: rev, observed_revision_id: revision(load), applied_acres: acres };
}
function createOnePass(job, load, field, acres, key, actor = FIELD_APP, extra = {}, gauge = null) {
  const payload = passPayload({ field, acres, segments: [saveSegment(load, acres)], ...extra });
  const raw = rpc(actor, savePass(job, payload, key, null, null, gauge), { commit: true });
  return { raw, result: raw.startsWith('ok|') ? JSON.parse(raw.slice(3)) : null, payload };
}
function createPass(job, field, acres, segments, key, actor = FIELD_APP, extra = {}, gauge = null) {
  const payload = passPayload({ field, acres, segments, ...extra });
  const raw = rpc(actor, savePass(job, payload, key, null, null, gauge), { commit: true });
  return { raw, result: raw.startsWith('ok|') ? JSON.parse(raw.slice(3)) : null, payload };
}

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
  const child = spawn('docker', args, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (x) => { stdout += x; }); child.stderr.on('data', (x) => { stderr += x; });
  child.stdin.end(sql);
  return new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code) => resolve({ code, stdout, stderr })); });
}
async function race(exprA, exprB, suffix) {
  return Promise.all([
    startSql(prepareConcurrentSql(USERS.admin, exprA, `fw22-${suffix}-a`)),
    startSql(prepareConcurrentSql(USERS.admin, exprB, `fw22-${suffix}-b`)),
  ]);
}
async function waitForDatabaseEvent(applicationName, predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (scalar(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name=${q(applicationName)} AND state='active' AND ${predicate});`) === 't') return true;
    await new Promise((resolve) => setTimeout(resolve, 15));
  } while (Date.now() < deadline);
  return false;
}
async function raceInOrder(firstExpr, secondExpr, suffix) {
  const firstName = `fw22-${suffix}-first`;
  const secondName = `fw22-${suffix}-second`;
  const first = startSql(prepareConcurrentSql(USERS.admin, firstExpr, firstName, { beforeMs: 0, holdAfterMs: 5000 }));
  const firstHeldLocks = await waitForDatabaseEvent(firstName, "wait_event='PgSleep'");
  assert.ok(firstHeldLocks, `${suffix}: first RPC did not reach its post-write hold`);
  const second = startSql(prepareConcurrentSql(USERS.admin, secondExpr, secondName, { beforeMs: 50 }));
  const secondWaitedForLock = await waitForDatabaseEvent(secondName, "wait_event_type='Lock'");
  const results = await Promise.all([first, second]);
  return { results, firstHeldLocks, secondWaitedForLock };
}
function raceNotices(results) {
  return results.map((r) => r.stderr.match(/RACE_RESULT\|([^\r\n]*)/)?.[1] ?? `exit:${r.code}`);
}

async function prove() {
  const stagingHead = git(['rev-parse', STAGING_REF]).trim();
  const chain = migrationFiles();
  const tail = stagingTailMigrations(stagingHead);
  assert.ok(chain.includes(BASE) && chain.includes(CANDIDATE), '2.1 and 2.2 must both be in the release-order migration list');
  const preBase = chain.filter((x) => x < BASE);
  say(`BASELINE_CHAIN staging_ref=${STAGING_REF}@${stagingHead}; baseline + ${preBase.length} local pre-2.1 migrations + ${tail.length} staging-only migrations; then ${BASE} and ${CANDIDATE}`);
  buildContainer({ stopBefore: BASE, cpuLimit: 0.5 });
  for (const file of tail.filter((x) => path.basename(x) < BASE)) {
    applySql(git(['show', `${stagingHead}:${file}`]).replaceAll('\r\n', '\n'), `staging migration ${path.basename(file)}`);
    say(`STAGING_MIGRATION_APPLY_OK ${path.basename(file)}`);
  }
  seedUsers();
  const baseSql = readFileSync(path.join(ROOT, 'supabase', 'migrations', BASE), 'utf8').replaceAll('\r\n', '\n');
  applySql(baseSql, `2.1 migration ${BASE}`);
  say(`BASE_MIGRATION_APPLY_OK ${BASE}`);
  // Sol r12 LOW: replay every migration between 2.1 and 2.2 in order, local ones too, not only staging-only files.
  const between = [
    ...chain.filter((x) => x > BASE && x < CANDIDATE).map((name) => ({ name, local: true })),
    ...tail.filter((x) => path.basename(x) > BASE && path.basename(x) < CANDIDATE).map((file) => ({ name: path.basename(file), file })),
  ].sort((x, y) => (x.name < y.name ? -1 : 1));
  for (const m of between) {
    const sql = m.local ? readFileSync(path.join(ROOT, 'supabase', 'migrations', m.name), 'utf8') : git(['show', `${stagingHead}:${m.file}`]);
    applySql(sql.replaceAll('\r\n', '\n'), `${m.local ? 'local' : 'staging'} migration ${m.name}`);
    recordApplied(m.name);
    say(`${m.local ? 'LOCAL' : 'STAGING'}_MIGRATION_APPLY_OK ${m.name}`);
  }
  applySql(SQL, `2.2 migration ${CANDIDATE}`);
  recordApplied(CANDIDATE);
  say(`CANDIDATE_APPLY_OK ${CANDIDATE} sha256=${HASH}`);
  // After 2.2, in the order staging applies them: every migration already on staging (local copies and
  // staging-only files) in stamp order, then the branch's own new follow-ups, which land after all of those.
  const onStaging = new Set(git(['ls-tree', '--name-only', stagingHead, 'supabase/migrations/']).split(/\r?\n/).map((x) => path.basename(x)));
  const rank = (m) => (m.local && !onStaging.has(m.name) ? 1 : 0);
  const after = [
    // The tank-flag migration is applied last, on its own switch (PROVE_WITHOUT_TANK_FLAG=1 skips it).
    ...chain.filter((x) => x > CANDIDATE && x !== TANK_FLAG && x < FIELD_25).map((name) => ({ name, local: true })),
    ...tail.filter((x) => path.basename(x) > CANDIDATE && path.basename(x) < FIELD_25).map((file) => ({ name: path.basename(file), file })),
  ].sort((x, y) => rank(x) - rank(y) || (x.name < y.name ? -1 : 1));
  // A branch-only follow-up stamped below a staging migration replays in a different order on staging (it lands
  // last) than on a fresh install (stamp order). CI's "Migration stamps" check refuses such a PR until the merge
  // captain restamps it, which makes the two orders agree; until then this run follows staging's order and says so.
  const staleStamps = after.filter((m) => rank(m) === 1 && after.some((s) => rank(s) === 0 && s.name > m.name));
  if (staleStamps.length) say(`FOLLOWUP_ORDER_WARNING staging order used; stamped below a staging migration (captain restamps at merge): ${staleStamps.map((m) => m.name).join(', ')}`);
  for (const m of after) {
    const sql = m.local ? readFileSync(path.join(ROOT, 'supabase', 'migrations', m.name), 'utf8') : git(['show', `${stagingHead}:${m.file}`]);
    applySql(sql.replaceAll('\r\n', '\n'), `2.2 follow-up ${m.local ? 'local' : 'staging'} ${m.name}`);
    recordApplied(m.name);
    say(`FOLLOWUP_APPLY_OK ${m.local ? 'LOCAL' : 'STAGING'} ${m.name}`);
  }
  if (WITH_TANK_FLAG) {
    applySql(readFileSync(path.join(ROOT, 'supabase', 'migrations', TANK_FLAG), 'utf8').replace(/\r\n/g, '\n'), `tank flag migration ${TANK_FLAG}`);
    recordApplied(TANK_FLAG);
    say(`TANK_FLAG_APPLY_OK ${TANK_FLAG}`);
  }
  setupUsersAndData();
  for (const field of [X.fieldA, X.fieldB, X.fieldC]) {
    const singlePayer = [{ customer_id: X.customer, product_share_micro_pct: 100000000, application_share_micro_pct: 100000000 }];
    const split = rpc(USERS.admin,
      `public.set_field_billing_split('${field}'::uuid,((CURRENT_TIMESTAMP AT TIME ZONE 'America/Chicago')::date),${q(JSON.stringify(singlePayer))}::jsonb,NULL,'field-work transfer proof fixture','fw22-transfer-split-${field}')`,
      { commit: true });
    assert.ok(split.startsWith('ok|'), `billing split fixture for ${field}: ${split}`);
  }

  const legacyRecord = u('f19');
  psql(`INSERT INTO public.job_applied_records(id,job_id,applicator_id,application_date,applied_acres,created_by)
      VALUES ('${legacyRecord}','${X.legacyRollup}','${FIELD_APP}',current_date,7,'${USERS.admin}');
    SELECT public.recompute_job_applied_acres('${X.legacyRollup}'::uuid);
    UPDATE public.jobs SET status='cancelled' WHERE id='${X.legacyRollup}';`);
  const legacyBehavior = scalar(`SELECT stock_path||':'||applied_acres||':'||status FROM public.jobs WHERE id='${X.legacyRollup}';`);
  caseResult('LEGACY', 'at_completion rollup and cancel behavior stay unchanged',
    'a legacy manual-only parent still contributes 7 applied acres and can be cancelled without a field load',
    legacyBehavior, legacyBehavior === 'at_completion:7:cancelled');

  // 1. Crew pass, first-spray snapshots, server status, and mixer acreage.
  const a = confirmLoad(X.s4b, X.loadA, { product: X.productX, amount: 22.25, finished: 89, line: X.lineX });
  assert.ok(a.startsWith('ok|'), a);
  const nanSegmentPayload = passPayload({ field: X.fieldA, acres: 49,
    segments: [{ ...saveSegment(X.loadA, 49), applied_acres: 'NaN' }] });
  const nanSegment = refuseRpc(FIELD_APP, savePass(X.s4b, nanSegmentPayload, 'fw22-nan-segment'), 'FIELD_WORK_NUMBER_INVALID');
  const nonNumericSegment = refuseRpc(FIELD_APP,
    savePass(X.s4b, passPayload({ field: X.fieldA, acres: 49,
      segments: [{ ...saveSegment(X.loadA, 49), applied_acres: 'not acres' }] }), 'fw22-nonnumeric-segment'),
    'FIELD_WORK_NUMBER_INVALID');
  const infinitePassAcres = refuseRpc(FIELD_APP,
    savePass(X.s4b, passPayload({ field: X.fieldA, acres: 'Infinity' }), 'fw22-infinite-pass-acres'), 'FIELD_WORK_NUMBER_INVALID');
  const infiniteAcresLeft = refuseRpc(FIELD_APP,
    savePass(X.s4b, passPayload({ field: X.fieldA, acres: 0, left: '-Infinity' }), 'fw22-infinite-acres-left'), 'FIELD_WORK_NUMBER_INVALID');
  const invalidNumberWrites = scalar(`SELECT (SELECT count(*) FROM public.job_applied_records WHERE job_id='${X.s4b}')||':'||
    (SELECT count(*) FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
      JOIN public.job_applied_records r ON r.id=f.application_record_id WHERE r.job_id='${X.s4b}')||':'||
    (SELECT (work_ever_linked_at IS NULL)::text FROM public.field_loads WHERE id='${X.loadA}')||':'||
    (SELECT status FROM public.jobs WHERE id='${X.s4b}');`);
  const passA = createOnePass(X.s4b, X.loadA, X.fieldA, 49, 'fw22-s4b-a', FIELD_APP, { crew: [X.crewMember] });
  const statusA = scalar(`SELECT status FROM public.jobs WHERE id='${X.s4b}';`);
  const sprayedA = scalarRpc(USERS.admin, `SELECT acres_sprayed_to_date FROM public.get_mixable_jobs() WHERE job_id='${X.s4b}'`);
  const snapA = scalar(`SELECT customer_tier||':'||unit_price_cents||':'||source FROM public.field_job_price_snapshots WHERE job_id='${X.s4b}' AND product_id='${X.productX}';`);
  const crewSnapshot = scalar(`SELECT count(*)||':'||max(member_name_snapshot) FROM public.job_applied_record_crew WHERE application_record_id='${passA.result?.record_id}';`);
  caseResult(1, 'finite acreage validation and first crew work pass',
    'NaN and non-numeric segment acres, infinite pass acres, and infinite acres_left refuse with FIELD_WORK_NUMBER_INVALID and leave no pass/segment/load link; the valid pass captures crew, advances status, and snapshots tier 2 price at 2345 cents',
    `nan_segment=${nanSegment}; nonnumeric_segment=${nonNumericSegment}; infinite_pass=${infinitePassAcres}; infinite_left=${infiniteAcresLeft}; invalid_writes=${invalidNumberWrites}; pass=${passA.result?.record_id}; status=${statusA}; sprayed=${sprayedA}; snapshot=${snapA}; crew=${crewSnapshot}`,
    nanSegment.includes('FIELD_WORK_NUMBER_INVALID') && nonNumericSegment.includes('FIELD_WORK_NUMBER_INVALID')
      && infinitePassAcres.includes('FIELD_WORK_NUMBER_INVALID') && infiniteAcresLeft.includes('FIELD_WORK_NUMBER_INVALID')
      && invalidNumberWrites === '0:0:true:in_progress' && !!passA.result && statusA === 'in_progress' && sprayedA === '49' && snapA === '2:2345:first_spray'
      && crewSnapshot === '1:[UNDO] Work Crew Member');

  // 2. Scenario S4b: one field pass aggregates exact product amounts across two loads.
  const b = confirmLoad(X.s4b, X.loadB, { product: X.productY, amount: 26.0625, finished: 139, line: X.lineY });
  assert.ok(b.startsWith('ok|'), b);
  const passB = createPass(X.s4b, X.fieldB, 110, [saveSegment(X.loadA, 40), saveSegment(X.loadB, 70)], 'fw22-s4b-b');
  const passC = createOnePass(X.s4b, X.loadB, X.fieldC, 69, 'fw22-s4b-c');
  const bSegments = scalar(`SELECT count(*)||':'||sum(s.applied_acres) FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id WHERE f.application_record_id='${passB.result.record_id}';`);
  const activeS4b = scalar(`SELECT applied_acres FROM public.jobs WHERE id='${X.s4b}';`);
  // Mason 2026-12-06 ("One price: first spray day"): close re-prices every snapshot from price history at the first spray
  // day, so a catalog change after that day does not reach this job. (Rolled back; the real close follows.)
  const closeRepriced = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.s4b}',true);
    UPDATE public.job_applied_records SET spray_date=spray_date-1,application_date=application_date-1,
      start_at=start_at-interval '1 day',end_at=end_at-interval '1 day' WHERE job_id='${X.s4b}';
    INSERT INTO public.cost_history(product_id,changed_by,change_source,old_tier1_price,new_tier1_price,old_tier2_price,new_tier2_price,
      old_tier3_price,new_tier3_price,changed_at)
      VALUES ('${X.productY}','${USERS.admin}','product_page',11.11,99.99,11.11,99.99,11.11,99.99,now());
    ${asUser(`SELECT public.close_field_job('${X.s4b}'::uuid,'fw22-s4b-reprice') INTO r;`)}
    v:=(SELECT unit_price_cents||'|'||(captured_on=(SELECT min(spray_date) FROM public.job_applied_records WHERE job_id='${X.s4b}'))::text
          FROM public.field_job_price_snapshots WHERE job_id='${X.s4b}' AND product_id='${X.productY}');`);
  assert.ok(closeRepriced === 'ok|1111|true', `close_repriced=${closeRepriced.slice(0, 400)}`);
  const closeS4b = rpc(USERS.admin, `public.close_field_job('${X.s4b}'::uuid,'fw22-s4b-close')`, { commit: true });
  assert.ok(closeS4b.startsWith('ok|'), closeS4b);
  const legalB = scalar(`SELECT jsonb_agg(jsonb_build_object('product_name',x->>'product_name','amount',x->>'quantity') ORDER BY x->>'product_name')::text
    FROM public.application_records ar CROSS JOIN LATERAL jsonb_array_elements(ar.product_data) x
    WHERE ar.job_applied_record_id='${passB.result.record_id}';`);
  const closedS4b = scalar(`SELECT count(*)||':'||(SELECT status FROM public.jobs WHERE id='${X.s4b}') FROM public.application_records WHERE source_id='${X.s4b}' AND source_type='job';`);
  const legalBValues = JSON.parse(legalB ?? '[]').map((row) => [row.product_name, Number(row.amount)]);
  caseResult(2, 'S4b two loads make one 110-acre pass and one legal record',
    '2 segments sum to 110; legal product amounts X=10 and Y=13.125; one legal record per positive pass; job completed',
    `segments=${bSegments}; job_applied=${activeS4b}; legal_B=${legalB}; records_status=${closedS4b}`,
    bSegments === '2:110' && activeS4b === '228'
      && JSON.stringify(legalBValues) === JSON.stringify([['[UNDO] Work Product X',10],['[UNDO] Work Product Y',13.125]])
      && closedS4b === '3:completed');

  // 3. A sprayed revision remains tied to the pass, including after its review removal.
  const correctionLoad = confirmLoad(X.correction, X.loadCorrection,
    { product: X.productX, amount: 5, finished: 10, line: X.lineCorrection });
  assert.ok(correctionLoad.startsWith('ok|'), correctionLoad);
  const correctionPass = createOnePass(X.correction, X.loadCorrection, X.fieldCorrection, 2, 'fw22-correction-pass');
  const correctionR1 = revision(X.loadCorrection);
  const correctionInputs = JSON.stringify([c(X.productX,5,'gal',X.correction,X.lineCorrection)]);
  const appCorrection = refuseRpc(FIELD_APP,
    `public.correct_field_load('${X.loadCorrection}'::uuid,'${correctionR1}'::uuid,'before review removal',${q(correctionInputs)}::jsonb,'fw22-app-correct')`,
    'FIELD_LOAD_LINKED_CORRECTION_ADMIN');
  const adminCorrection = rpc(USERS.admin,
    `public.correct_field_load('${X.loadCorrection}'::uuid,'${correctionR1}'::uuid,'office correction',${q(correctionInputs)}::jsonb,'fw22-admin-correct')`, { commit: true });
  const correctedRevision = revision(X.loadCorrection);
  const correctionSegmentStayed = scalar(`SELECT sprayed_revision_id::text FROM public.job_applied_record_segments s
    JOIN public.job_applied_record_fields f ON f.id=s.record_field_id WHERE f.application_record_id='${correctionPass.result.record_id}';`);
  const removeCorrectionPass = rpc(USERS.admin,
    `public.review_field_work_pass('${correctionPass.result.record_id}'::uuid,'removed','remove before correction retry',1,'fw22-correct-remove-pass')`, { commit: true });
  const appAfterRemoval = refuseRpc(FIELD_APP,
    `public.correct_field_load('${X.loadCorrection}'::uuid,'${correctedRevision}'::uuid,'after review removal',${q(correctionInputs)}::jsonb,'fw22-app-correct-after-remove')`,
    'FIELD_LOAD_LINKED_CORRECTION_ADMIN');
  const adminAfterRemoval = rpc(USERS.admin,
    `public.correct_field_load('${X.loadCorrection}'::uuid,'${correctedRevision}'::uuid,'office correction after removal',${q(correctionInputs)}::jsonb,'fw22-admin-correct-after-remove')`, { commit: true });
  const linkedEver = scalar(`SELECT (work_ever_linked_at IS NOT NULL)::text FROM public.field_loads WHERE id='${X.loadCorrection}';`);
  const sprayedStayed = scalar(`SELECT sprayed_revision_id::text FROM public.job_applied_record_segments s
    JOIN public.job_applied_record_fields f ON f.id=s.record_field_id WHERE f.application_record_id='${correctionPass.result.record_id}';`);
  caseResult(3, 'post-link correction stays admin-only after a pass is removed',
    'applicator correction refuses before and after removal; admin correction succeeds both times; ever-linked remains set and pass keeps r1',
    `load=${correctionLoad}; pass=${correctionPass.raw}; app=${appCorrection}; admin=${adminCorrection.startsWith('ok|')}; remove=${removeCorrectionPass.startsWith('ok|')}; app_after_remove=${appAfterRemoval}; admin_after_remove=${adminAfterRemoval.startsWith('ok|')}; ever_linked=${linkedEver}; segment=${sprayedStayed}; r1=${correctionR1}`,
    correctionPass.raw.startsWith('ok|') && appCorrection.includes('FIELD_LOAD_LINKED_CORRECTION_ADMIN')
      && adminCorrection.startsWith('ok|') && removeCorrectionPass.startsWith('ok|')
      && appAfterRemoval.includes('FIELD_LOAD_LINKED_CORRECTION_ADMIN') && adminAfterRemoval.startsWith('ok|')
      && linkedEver === 'true' && sprayedStayed === correctionR1 && correctionSegmentStayed === correctionR1);

  // 4. A paper pass may cite the sprayed revision only when the observed revision is current.
  const loadPaper = confirmLoad(X.noteLink, X.loadPaper, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(loadPaper.startsWith('ok|'), loadPaper);
  const paperR1 = revision(X.loadPaper);
  // Mason 2026-12-06 ("Block adds after mixing"): adding to a mixed tank is refused; a correction makes r2 instead.
  const paperAdd = refuseRpc(USERS.admin, `public.add_to_field_load('${X.loadPaper}'::uuid,'${paperR1}'::uuid,${q(JSON.stringify([c(X.productY,1,'gal',X.noteLink)]))}::jsonb,'fw22-paper-add')`, 'FIELD_LOAD_ADD_BLOCKED');
  assert.ok(paperAdd.includes('FIELD_LOAD_ADD_BLOCKED'), paperAdd);
  const add = rpc(USERS.admin, `public.correct_field_load('${X.loadPaper}'::uuid,'${paperR1}'::uuid,'paper r2',${q(JSON.stringify([c(X.productX,1,'gal',X.noteLink),c(X.productY,1,'gal',X.noteLink)]))}::jsonb,'fw22-paper-correct')`, { commit: true });
  assert.ok(add.startsWith('ok|'), add);
  const paperR2 = revision(X.loadPaper);
  const paperOk = createPass(X.noteLink, X.fieldNoteLink, 2, [{ load_id: X.loadPaper, sprayed_revision_id: paperR1, observed_revision_id: paperR2, applied_acres: 2 }], 'fw22-paper-current', USERS.admin);
  const paperOld = refuseRpc(USERS.admin,
    savePass(X.noteLink, passPayload({ field: X.fieldNoteLink, acres: 2, segments: [{ load_id: X.loadPaper, sprayed_revision_id: paperR1, observed_revision_id: paperR1, applied_acres: 2 }] }), 'fw22-paper-stale'),
    'FIELD_LOAD_CHANGED');
  caseResult(4, 'paper pass accepts sprayed r1 when observed r2, rejects stale observed r1',
    'current observation saves; old observation returns FIELD_LOAD_CHANGED',
    `current=${paperOk.raw}; stale=${paperOld}; sprayed=${paperR1}; current=${paperR2}`,
    paperOk.raw.startsWith('ok|') && paperOld.includes('FIELD_LOAD_CHANGED'));

  // 5. Key replay and version conflict, including replay after close.
  const retryPayload = passPayload({ field: u('f11'), acres: 9 });
  const firstRetry = rpc(FIELD_APP, savePass(X.retry, retryPayload, 'fw22-retry-pass'), { commit: true });
  const retryResult = ok(firstRetry, 'first keyed pass');
  const replayRetry = rpc(FIELD_APP, savePass(X.retry, retryPayload, 'fw22-retry-pass'));
  const mismatchRetry = refuseRpc(FIELD_APP, savePass(X.retry, passPayload({ field: u('f11'), acres: 8 }), 'fw22-retry-pass'), 'IDEMPOTENCY');
  const nullVersionEdit = refuseRpc(FIELD_APP,
    savePass(X.retry, passPayload({ field: u('f11'), acres: 11 }), 'fw22-edit-null-version', retryResult.record_id, null), 'FIELD_PASS_CHANGED');
  const versionAfterNullEdit = scalar(`SELECT entry_version FROM public.job_applied_records WHERE id='${retryResult.record_id}';`);
  const editV1 = rpc(FIELD_APP, savePass(X.retry, passPayload({ field: u('f11'), acres: 10 }), 'fw22-edit-v2', retryResult.record_id, 1), { commit: true });
  const staleV1 = refuseRpc(FIELD_APP, savePass(X.retry, passPayload({ field: u('f11'), acres: 11 }), 'fw22-edit-stale', retryResult.record_id, 1), 'FIELD_PASS_CHANGED');
  const retryVersion = scalar(`SELECT entry_version FROM public.job_applied_records WHERE id='${retryResult.record_id}';`);
  caseResult(5, 'same-key replay, changed intent refusal, and optimistic version check',
    'same key returns same pass; changed intent refuses; NULL expected version refuses without changing version 1; version 1 edit advances to 2; stale version 1 refuses',
    `same=${replayRetry === firstRetry}; mismatch=${mismatchRetry}; null_version=${nullVersionEdit}; after_null=${versionAfterNullEdit}; edit=${editV1}; stale=${staleV1}; version=${retryVersion}`,
    replayRetry === firstRetry && mismatchRetry.includes('IDEMPOTENCY') && nullVersionEdit.includes('FIELD_PASS_CHANGED')
      && versionAfterNullEdit === '1' && editV1.startsWith('ok|') && staleV1.includes('FIELD_PASS_CHANGED') && retryVersion === '2');

  // 6. S27 duplicate review removes/clears/keeps with immediate stored acreage recompute.
  const d1 = createPass(X.duplicate, X.fieldDup, 49, [], 'fw22-dup-phone', FIELD_APP, { at: DATE1 });
  const d2 = createPass(X.duplicate, X.fieldDup, 49, [], 'fw22-dup-paper', USERS.admin, { at: DATE1 });
  const duplicateFlag = scalarRpc(USERS.admin, `SELECT p->>'duplicate' FROM jsonb_array_elements(public.get_field_job_work('${X.duplicate}'::uuid)->'passes') p WHERE p->>'record_id'='${d2.result.record_id}'`);
  const nullReview = refuseRpc(USERS.admin,
    `public.review_field_work_pass('${d2.result.record_id}'::uuid,'removed','null version',NULL,'fw22-review-null-version')`, 'FIELD_PASS_CHANGED');
  const stateAfterNullReview = scalar(`SELECT entry_version||':'||COALESCE(review_decision,'null') FROM public.job_applied_records WHERE id='${d2.result.record_id}';`);
  const nullDecision = refuseRpc(USERS.admin, `public.review_field_work_pass('${d2.result.record_id}'::uuid,NULL,'no decision',1,'fw22-review-null-decision')`, 'FIELD_WORK_REVIEW_INVALID');
  // Sol r7 finding 1 (Mason "fix it"): a rep who neither created the job nor entered the pass cannot remove it (rolled back).
  const repRemove = rpc(USERS.rep, `public.review_field_work_pass('${d1.result.record_id}'::uuid,'removed','other rep pass',1,'fw22-review-rep-remove')`);
  // Sol r8 HIGH 3 (Mason "Yes, same rule"): the same rep cannot zero that pass through the editor either (rolled back).
  const repEdit = rpc(USERS.rep, savePass(X.duplicate, d1.payload, 'fw22-rep-edit', d1.result.record_id, 1));
  const remove = rpc(USERS.admin, `public.review_field_work_pass('${d2.result.record_id}'::uuid,'removed','duplicate paper ticket',1,'fw22-review-remove')`, { commit: true });
  const removedTotal = scalar(`SELECT applied_acres FROM public.jobs WHERE id='${X.duplicate}';`);
  // Sol r10 HIGH 1: an edit cannot quietly undo the office's removal (rolled back).
  const removedEdit = rpc(USERS.admin, savePass(X.duplicate, d2.payload, 'fw22-removed-edit', d2.result.record_id, 2));
  assert.ok(removedEdit.includes('FIELD_PASS_REMOVED'), `removed_edit=${removedEdit.slice(0, 300)}`);
  const cleared = rpc(USERS.admin, `public.review_field_work_pass('${d2.result.record_id}'::uuid,'clear',NULL,2,'fw22-review-clear')`, { commit: true });
  const clearedTotal = scalar(`SELECT applied_acres FROM public.jobs WHERE id='${X.duplicate}';`);
  const kept = rpc(USERS.admin, `public.review_field_work_pass('${d2.result.record_id}'::uuid,'kept','real second pass',3,'fw22-review-kept')`, { commit: true });
  const keptState = scalar(`SELECT j.applied_acres||':'||r.review_decision||':'||r.entry_version FROM public.jobs j JOIN public.job_applied_records r ON r.job_id=j.id WHERE j.id='${X.duplicate}' AND r.id='${d2.result.record_id}';`);
  const duplicateAfterKeep = scalarRpc(USERS.admin, `SELECT p->>'duplicate' FROM jsonb_array_elements(public.get_field_job_work('${X.duplicate}'::uuid)->'passes') p WHERE p->>'record_id'='${d2.result.record_id}'`);
  const history = scalar(`SELECT count(*) FROM public.job_applied_record_reviews WHERE application_record_id='${d2.result.record_id}';`);
  const historyEdit = statementProbe(USERS.admin, `UPDATE public.job_applied_record_reviews SET reason='edited' WHERE application_record_id='${d2.result.record_id}'`, 'permission denied for table job_applied_record_reviews');
  const historyDelete = statementProbe(USERS.admin, `DELETE FROM public.job_applied_record_reviews WHERE application_record_id='${d2.result.record_id}'`, 'permission denied for table job_applied_record_reviews');
  const historyGuardEdit = attempt(USERS.admin, `UPDATE public.job_applied_record_reviews SET reason='edited' WHERE application_record_id='${d2.result.record_id}';`);
  const historyGuardDelete = attempt(USERS.admin, `DELETE FROM public.job_applied_record_reviews WHERE application_record_id='${d2.result.record_id}';`);
  caseResult(6, 'S27 duplicate remove, clear, keep and append-only history',
    'a rep who neither created the job nor entered the pass cannot remove it; NULL review version refuses with FIELD_PASS_CHANGED and leaves version 1 undecided; phone+paper=98 duplicate flagged; remove=49; clear=98; kept=98 duplicate flag clears; 3 append-only events',
    `null_review=${nullReview}; after_null=${stateAfterNullReview}; flag=${duplicateFlag}; remove=${remove.startsWith('ok|')}; after_remove=${removedTotal}; clear=${cleared.startsWith('ok|')}; after_clear=${clearedTotal}; kept=${keptState}; duplicate_after_keep=${duplicateAfterKeep}; history=${history}; edit=${historyEdit}; delete=${historyDelete}; owner_edit=${historyGuardEdit}; owner_delete=${historyGuardDelete}; null_decision=${nullDecision}; rep_remove=${repRemove}; rep_edit=${repEdit}`,
    repRemove.includes('FIELD_WORK_REMOVE_ROLE') && repEdit.includes('FIELD_PASS_EDITOR') && nullDecision.includes('FIELD_WORK_REVIEW_INVALID') && nullReview.includes('FIELD_PASS_CHANGED') && stateAfterNullReview === '1:null'
      && duplicateFlag === 'true' && removedTotal === '49' && clearedTotal === '98' && keptState === '98:kept:4'
      && duplicateAfterKeep === 'false' && history === '3'
      && historyEdit.includes('permission denied for table job_applied_record_reviews')
      && historyDelete.includes('permission denied for table job_applied_record_reviews')
      && historyGuardEdit.includes('FIELD_WORK_REVIEW_HISTORY_APPEND_ONLY')
      && historyGuardDelete.includes('FIELD_WORK_REVIEW_HISTORY_APPEND_ONLY'));

  // 6b. Mason 2026-12-01 "A: No, review first": a planned field with recorded spraying cannot leave the job plan
  // until its passes are removed in review; a job save that deletes and re-inserts the field list still passes (all rolled back).
  const dupField = `DELETE FROM public.job_fields WHERE job_id='${X.duplicate}' AND field_id='${X.fieldDup}';`;
  const removeWorked = attempt(USERS.admin, `${dupField} SET CONSTRAINTS ALL IMMEDIATE; v:='removed';`);
  const rewriteWorked = attempt(USERS.admin, `${dupField} INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order)
    VALUES ('${X.duplicate}','${X.fieldDup}',100,0); SET CONSTRAINTS ALL IMMEDIATE; v:='rewritten';`);
  // Luna r7: a zero-acre pass is not recorded spraying, so it does not hold the field on the plan (rolled back).
  const removeZeroAcre = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.duplicate}',true);
    UPDATE public.job_applied_record_fields f SET applied_acres=0 FROM public.job_applied_records r
     WHERE r.id=f.application_record_id AND r.job_id='${X.duplicate}';
    ${dupField} SET CONSTRAINTS ALL IMMEDIATE; v:='removed';`);
  const removeAfterReview = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.duplicate}',true);
    UPDATE public.job_applied_records SET review_decision='removed',review_by='${USERS.admin}',review_at=now(),review_reason='wrong field'
     WHERE job_id='${X.duplicate}';
    ${dupField} SET CONSTRAINTS ALL IMMEDIATE;
    ${asUser(`SELECT public.review_field_work_pass('${d2.result.record_id}'::uuid,'clear',NULL,
      (SELECT entry_version FROM public.job_applied_records WHERE id='${d2.result.record_id}'),'fw22-restore-unplanned') INTO r;`)}
    v:='restored';`);
  caseResult('6b', 'a worked planned field cannot leave the job until its passes are removed in review',
    'deleting the worked field refuses FIELD_PLAN_FIELD_HAS_WORK; delete-and-reinsert of the same field passes; after every pass is removed the field can leave, and restoring a pass on the now-unplanned field refuses',
    `remove=${removeWorked}; zero_acre=${removeZeroAcre}; rewrite=${rewriteWorked}; after_review_restore=${removeAfterReview}`,
    removeWorked.includes('FIELD_PLAN_FIELD_HAS_WORK') && removeZeroAcre === 'ok|removed' && rewriteWorked === 'ok|rewritten'
      && removeAfterReview.includes('FIELD_PLAN_FIELD_HAS_WORK') && removeAfterReview.includes('Put this field back'));

  // 10b. Luna r8: a planned field with blank plan acres uses the field's own acreage in the close and closure checks (rolled back).
  const blankPlanAcres = attempt(USERS.admin, `UPDATE public.job_fields SET acres_to_treat=NULL WHERE job_id='${X.duplicate}' AND field_id='${X.fieldDup}';
    v:=public._field_work_planned_acres('${X.duplicate}'::uuid,'${X.fieldDup}'::uuid)::text;`);
  caseResult('10b', 'blank plan acres fall back to the field acreage',
    'a job field with NULL acres_to_treat on a 100-acre field counts 100 planned acres, not 0',
    `planned=${blankPlanAcres}`, Number(blankPlanAcres.slice(3)) === 100 && blankPlanAcres.startsWith('ok|'));

  // 7. Role, scope, and editing rules.
  const attributionReject = refuseRpc(FIELD_APP,
    savePass(X.extras, passPayload({ field: null, acres: 0, note: 'A cannot name B', applicator: X.applicator2 }), 'fw22-attribution-a-names-b'),
    'FIELD_PASS_APPLICATOR_SCOPE');
  const officeTypedB = createPass(X.extras, null, 0, [], 'fw22-office-pass-b', USERS.admin,
    { note: 'office entry assigned to B', at: DATE1, applicator: X.applicator2 });
  psql(`UPDATE public.jobs SET applicator_id='${X.applicator2}' WHERE id='${X.extras}';`);
  const namedEdit = rpc(X.applicator2,
    savePass(X.extras, passPayload({ field: null, acres: 0, note: 'edited by named applicator B', applicator: X.applicator2 }),
      'fw22-named-edit-b', officeTypedB.result.record_id, 1), { commit: true });
  psql(`UPDATE public.jobs SET applicator_id='${FIELD_APP}' WHERE id='${X.extras}';`);
  const existingOffice = createPass(X.extras, null, 0, [], 'fw22-office-pass', USERS.admin, { note: 'paper entry', at: DATE1 });
  const outScope = refuseRpc(X.applicator2, savePass(X.extras, passPayload({ field: X.fieldExtraPlan, acres: 1 }), 'fw22-out-scope'), 'FIELD_WORK_SCOPE');
  const inactive = refuseRpc(X.inactive, savePass(X.extras, passPayload({ field: X.fieldExtraPlan, acres: 1 }), 'fw22-inactive'), 'FIELD_WORK_ACCESS');
  const driver = refuseRpc(USERS.driver, savePass(X.extras, passPayload({ field: X.fieldExtraPlan, acres: 1 }), 'fw22-driver'), 'FIELD_WORK_SCOPE');
  const entity = refuseRpc(X.entity, savePass(X.extras, passPayload({ field: X.fieldExtraPlan, acres: 1 }), 'fw22-entity'), 'FIELD_WORK_SCOPE');
  const deniedRep = refuseRpc(X.deniedRep, savePass(X.extras, passPayload({ field: X.fieldExtraPlan, acres: 1 }), 'fw22-denied-rep'), 'FIELD_WORK_SCOPE');
  psql(`UPDATE public.jobs SET applicator_id='${X.applicator2}' WHERE id='${X.extras}';`);
  const anotherEditor = refuseRpc(X.applicator2,
    savePass(X.extras, passPayload({ field: null, acres: 0, note: 'wrong editor', applicator: X.applicator2 }),
      'fw22-other-editor', existingOffice.result.record_id, 1), 'FIELD_PASS_EDITOR');
  psql(`UPDATE public.jobs SET applicator_id='${FIELD_APP}' WHERE id='${X.extras}';`);
  const done = rpc(FIELD_APP, `public.set_field_job_done('${X.extras}'::uuid,true,'fw22-job-done')`, { commit: true });
  const closedEdit = refuseRpc(FIELD_APP, savePass(X.s4b, passA.payload, 'fw22-closed-edit', passA.result.record_id, 1), 'FIELD_WORK_JOB_CLOSED');
  const anon = attemptAnon(`SELECT public.set_field_job_done('${X.extras}'::uuid,true,'fw22-anon')`);
  const anonDenied = anon.status !== 0;
  caseResult(7, 'role, scope, named-editor, closed-job, and anon boundaries',
    'A cannot name B; office can type B; named B can edit that office pass; out-of-scope/inactive/driver/entity/jobs-denied/other editor/closed/anon refused',
    `a_names_b=${attributionReject}; office_names_b=${officeTypedB.raw}; named_b_edit=${namedEdit}; scope=${outScope}; inactive=${inactive}; driver=${driver}; entity=${entity}; denied=${deniedRep}; editor=${anotherEditor}; done=${done}; closed=${closedEdit}; anon=${anonDenied}`,
    attributionReject.includes('FIELD_PASS_APPLICATOR_SCOPE') && officeTypedB.raw.startsWith('ok|') && namedEdit.startsWith('ok|')
      && outScope.includes('FIELD_WORK_SCOPE') && inactive.includes('FIELD_WORK_ACCESS') && driver.includes('FIELD_WORK_SCOPE')
      && entity.includes('FIELD_WORK_SCOPE') && deniedRep.includes('FIELD_WORK_SCOPE') && anotherEditor.includes('FIELD_PASS_EDITOR')
      && done.startsWith('ok|') && closedEdit.includes('FIELD_WORK_JOB_CLOSED') && anonDenied);

  // A later target split proves the no-split fallback uses the pass spray date, not today's copy.
  const payerGroup = [
    { customer_id: X.customer, product_share_micro_pct: 50000000, application_share_micro_pct: 50000000 },
    { customer_id: X.thirdCustomer, product_share_micro_pct: 50000000, application_share_micro_pct: 50000000 },
  ];
  const plannedPayerSplit = seedHistoricalSplit(X.fieldExtraPlan, '2026-11-20', payerGroup, 'payer-group fixture');
  const laterTargetSplit = seedHistoricalSplit(X.fieldExtraEligible, '2026-11-21', payerGroup, 'later target split fixture');
  assert.ok(plannedPayerSplit.startsWith('ok|'), plannedPayerSplit);
  assert.ok(laterTargetSplit.startsWith('ok|'), laterTargetSplit);

  // 8. Extra fields use the planned-field payer group; note-only links remain office-controlled.
  const extraChoices = ok(rpc(FIELD_APP, `public.get_field_extra_field_choices('${X.extras}'::uuid)`), 'extra-field choices');
  const eligiblePass = createPass(X.extras, X.fieldExtraEligible, 2, [], 'fw22-extra-eligible');
  const eligibleStored = scalar(`SELECT field_id||':'||extra_field||':'||extra_added_under_customer_id FROM public.job_applied_record_fields WHERE application_record_id='${eligiblePass.result.record_id}';`);
  const ineligiblePass = refuseRpc(FIELD_APP, savePass(X.extras, passPayload({ field: X.fieldExtraIneligible, acres: 2 }), 'fw22-extra-ineligible'), 'FIELD_EXTRA_NOT_ELIGIBLE');
  // Luna r22 LOW 7: a crew cannot newly name an archived eligible extra (rolled back; X.extras is still open here).
  const archivedExtra = attempt(FIELD_APP, `UPDATE public.fields SET is_active=false WHERE id='${X.fieldExtraEligible}';
    ${asUser(`SELECT ${savePass(X.extras, passPayload({ field: X.fieldExtraEligible, acres: 1 }), 'fw22-luna22-archived-extra')} INTO r;`)} v:=r::text;`);
  const notePass = createPass(X.noteLink, null, 0, [], 'fw22-note-only', FIELD_APP, { note: 'north corner by paper map' });
  const nullLinkVersion = refuseRpc(USERS.admin,
    `public.link_field_work_pass_field('${notePass.result.record_id}'::uuid,'${X.fieldExtraIneligible}'::uuid,NULL,'fw22-note-link-null-version')`,
    'FIELD_PASS_CHANGED');
  const officeLink = rpc(USERS.admin, `public.link_field_work_pass_field('${notePass.result.record_id}'::uuid,'${X.fieldExtraIneligible}'::uuid,1,'fw22-note-link')`, { commit: true });
  const chainedExtra = refuseRpc(FIELD_APP,
    savePass(X.noteLink, passPayload({ field: X.fieldExtraIneligible, acres: 1 }), 'fw22-chained-extra'), 'FIELD_EXTRA_NOT_ELIGIBLE');
  const linkedExtra = scalar(`SELECT field_id||':'||extra_field||':'||extra_added_under_customer_id FROM public.job_applied_record_fields WHERE application_record_id='${notePass.result.record_id}';`);
  const linkedCustomerProof = ok(rpc(USERS.admin,
    `public.get_job_proof_data('${X.noteLink}'::uuid,'${X.otherCustomer}'::uuid)`), 'office-linked extra proof for field owner');
  const nonPayerProof = ok(rpc(USERS.admin,
    `public.get_job_proof_data('${X.noteLink}'::uuid,'${X.customer}'::uuid)`), 'office-linked extra proof for job customer');
  // Office may link a field whose split in force names no job payer: the stored payer is that split payer, never NULL (rolled back).
  const splitFallbackPayer = attempt(USERS.admin, `r:=public._set_field_billing_split_20270303('${X.fieldExtraIneligible}'::uuid,'2026-01-01'::date,
    ${q(JSON.stringify([{ customer_id: X.thirdCustomer, product_share_micro_pct: 100000000, application_share_micro_pct: 100000000 }]))}::jsonb,NULL,'split fallback probe','${USERS.admin}'::uuid,true);
    v:=COALESCE(public._field_work_extra_payer('${X.noteLink}'::uuid,'${X.fieldExtraIneligible}'::uuid,'2026-06-01'::date)::text,'NULL');`);
  // If the office later plans a field that already has a saved extra, the extra stays on its stored payer's proof (rolled back).
  const laterPlannedProof = attempt(USERS.admin, `INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${X.noteLink}','${X.fieldExtraIneligible}',15,9);
    ${asUser(`SELECT jsonb_build_array(public.get_job_proof_data('${X.noteLink}'::uuid,'${X.otherCustomer}'::uuid),
      public.get_job_proof_data('${X.noteLink}'::uuid,NULL)) INTO r;`)} v:=r::text;`);
  // Codex App P2: the scoped and the unscoped office proof each show that field once, as the sprayed extra (no planned-acre row).
  const laterPlannedRows = laterPlannedProof.startsWith('ok|')
    ? JSON.parse(laterPlannedProof.slice(3)).map((p) => p.fields.filter((f) => f.field_id === X.fieldExtraIneligible).map((f) => f.acres_source).join('+')) : [laterPlannedProof];
  const laterPlannedOk = laterPlannedRows.join('|') === 'applied|applied';
  const laterPlannedEdit = attempt(USERS.admin, `INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${X.noteLink}','${X.fieldExtraIneligible}',15,9);
    ${asUser(`SELECT ${savePass(X.noteLink, passPayload({ field: X.fieldExtraIneligible, acres: 0 }), 'fw22-later-planned-edit', notePass.result.record_id, 2)} INTO r;`)}
    v:=(SELECT extra_field||':'||extra_added_under_customer_id FROM public.job_applied_record_fields WHERE application_record_id='${notePass.result.record_id}');`);
  const extraLoad = confirmLoad(X.extras, X.loadExtras, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(extraLoad.startsWith('ok|'), extraLoad);
  const plannedExtraPass = createOnePass(X.extras, X.loadExtras, X.fieldExtraPlan, 10, 'fw22-extra-planned');
  // 8b. Luna r7: moving a planned-field pass to an eligible extra stores the extra's payer, not the job customer (rolled back).
  const planToExtra = attempt(FIELD_APP, `${asUser(`SELECT ${savePass(X.extras, passPayload({ field: X.fieldExtraEligible, acres: 10, segments: [saveSegment(X.loadExtras, 10)] }),
    'fw22-plan-to-extra', plannedExtraPass.result.record_id, 1)} INTO r;`)}
    v:=(SELECT extra_field||':'||extra_added_under_customer_id FROM public.job_applied_record_fields WHERE application_record_id='${plannedExtraPass.result.record_id}');`);
  // Luna r7: a product another linked job originated still gets a load-add snapshot on a linked job whose recipe lacks it (rolled back).
  const sharedLoadAdd = attempt(USERS.admin, `INSERT INTO public.field_load_jobs(load_id,job_id) VALUES ('${X.loadExtras}','${X.noteLink}') ON CONFLICT DO NOTHING;
    v:=(SELECT p.id::text FROM public.products p WHERE p.id IN ('${X.productX}','${X.productY}','${X.productDry}')
      AND NOT EXISTS (SELECT 1 FROM public.field_job_price_snapshots s WHERE s.job_id='${X.noteLink}' AND s.product_id=p.id)
      AND NOT EXISTS (SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id='${X.noteLink}' AND jc.product_id=p.id) ORDER BY p.id LIMIT 1);
    IF v IS NULL THEN RAISE EXCEPTION 'PROBE_NO_FREE_PRODUCT'; END IF;
    INSERT INTO public.field_load_inputs(load_id,revision_id,product_id,product_name,input_amount,input_unit,stock_amount,stock_unit,originating_job_id,originating_job_chemical_id)
      VALUES ('${X.loadExtras}',(SELECT current_revision_id FROM public.field_loads WHERE id='${X.loadExtras}'),v::uuid,'[UNDO] shared probe',1,'gal',1,'gal',
        '${X.extras}',(SELECT id FROM public.job_chemicals WHERE job_id='${X.extras}' ORDER BY id LIMIT 1));
    v:=COALESCE((SELECT source FROM public.field_job_price_snapshots WHERE job_id='${X.noteLink}' AND product_id=v::uuid),'none');`);
  caseResult('8b', 'plan-to-extra edit keeps the extra payer; shared-load originated product still snapshots other linked jobs',
    'editing a planned pass onto an eligible extra stores payer C (third customer); a shared load input originated by job A creates a load_add snapshot for linked job B whose recipe lacks it',
    `plan_to_extra=${planToExtra}; shared_load_add=${sharedLoadAdd}`,
    planToExtra === `ok|true:${X.thirdCustomer}` && sharedLoadAdd === 'ok|load_add');

  const eligiblePassWithSegment = rpc(FIELD_APP,
    savePass(X.extras, passPayload({ field: X.fieldExtraEligible, acres: 2, segments: [saveSegment(X.loadExtras,2)] }),
      'fw22-extra-eligible-segmented', eligiblePass.result.record_id, 1), { commit: true });
  const extraClose = rpc(USERS.admin, `public.close_field_job('${X.extras}'::uuid,'fw22-extra-close')`, { commit: true });
  const extraCloseWork = ok(rpc(USERS.admin, `public.get_field_job_work('${X.extras}'::uuid)`), 'extra close scope');
  const extraCloseState = extraCloseWork.fields;
  const namedExtraSaved = extraCloseWork.passes.some((p) => p.field.field_id === X.fieldExtraEligible && p.field.extra_field);
  const noShareData = JSON.stringify(extraChoices).includes('customer_id') || JSON.stringify(extraChoices).includes('share') || JSON.stringify(extraChoices).includes('price');
  caseResult(8, 'extra-field payer eligibility, spray-date fallback, note-only and office link',
    'eligible current payer group field attaches; no split on spray date stores field owner B for an office-linked note; a split naming no job payer stores that split payer, never NULL, so customer proof shows it to B and not job customer A; NULL link version refuses; ineligible and chained crew extras refuse',
    `planned_split=${plannedPayerSplit}; later_split=${laterTargetSplit}; choices=${JSON.stringify(extraChoices)}; eligible=${eligiblePass.raw}; eligible_stored=${eligibleStored}; ineligible=${ineligiblePass}; note=${notePass.raw}; null_link_version=${nullLinkVersion}; office_link=${officeLink}; linked=${linkedExtra}; owner_proof=${JSON.stringify(linkedCustomerProof.fields)}; job_customer_proof=${JSON.stringify(nonPayerProof.fields)}; chained=${chainedExtra}; split_fallback_payer=${splitFallbackPayer}; later_planned_owner_proof=${laterPlannedOk ? 'kept' : laterPlannedRows.join('|').slice(0, 300)}; later_planned_edit=${laterPlannedEdit}; load=${extraLoad}; planned=${plannedExtraPass.raw}; segmented_extra=${eligiblePassWithSegment}; close=${extraClose}; closed_fields=${JSON.stringify(extraCloseState)}; private_fields=${noShareData}`,
    eligiblePass.raw.startsWith('ok|') && eligibleStored === `${X.fieldExtraEligible}:true:${X.thirdCustomer}` && ineligiblePass.includes('FIELD_EXTRA_NOT_ELIGIBLE')
      && notePass.raw.startsWith('ok|') && nullLinkVersion.includes('FIELD_PASS_CHANGED') && officeLink.startsWith('ok|') && chainedExtra.includes('FIELD_EXTRA_NOT_ELIGIBLE')
      && linkedExtra === `${X.fieldExtraIneligible}:true:${X.otherCustomer}` && splitFallbackPayer === `ok|${X.thirdCustomer}` && laterPlannedOk && laterPlannedEdit === `ok|true:${X.otherCustomer}`
      && linkedCustomerProof.fields.some((f) => f.field_id === X.fieldExtraIneligible)
      && !nonPayerProof.fields.some((f) => f.field_id === X.fieldExtraIneligible)
      && extraChoices.some((v) => v.field_id === X.fieldExtraEligible) && !extraChoices.some((v) => v.field_id === X.fieldExtraIneligible)
      && extraLoad.startsWith('ok|') && plannedExtraPass.raw.startsWith('ok|') && eligiblePassWithSegment.startsWith('ok|')
      && extraClose.startsWith('ok|') && namedExtraSaved && extraCloseState.some((v) => v.field_id === X.fieldExtraEligible)
      && extraCloseState.some((v) => v.field_id === X.fieldExtraPlan) && !noShareData);

  // 9. Close blockers are separate and readable; a clean close makes one legal row per pass.
  const noPass = refuseRpc(USERS.admin, `public.close_field_job('${X.blockers}'::uuid,'fw22-close-missing')`, 'FIELD_JOB_CLOSE_MISSING_FIELD');
  const noSegmentLoad = confirmLoad(X.blockers, X.loadBlocker, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(noSegmentLoad.startsWith('ok|'), noSegmentLoad);
  const noSegmentPass = createPass(X.blockers, X.fieldBlocker, 1, [], 'fw22-no-segment');
  const segmentBlock = refuseRpc(USERS.admin, `public.close_field_job('${X.blockers}'::uuid,'fw22-close-segment')`, 'FIELD_JOB_CLOSE_SEGMENTS_REQUIRED');
  const missingPassField = refuseRpc(FIELD_APP,
    savePass(X.blockers, passPayload({ field: null, acres: 1, note: 'field missing from ticket' }), 'fw22-no-field'),
    'FIELD_PASS_FIELD_REQUIRED');
  const leftoverLoad = confirmLoad(X.leftoverBlocker, X.loadLeftoverBlocker,
    { product: X.productX, amount: 1, finished: 10, leftover: null, disposition: null });
  assert.ok(leftoverLoad.startsWith('ok|'), leftoverLoad);
  const leftoverPass = createOnePass(X.leftoverBlocker, X.loadLeftoverBlocker, X.fieldLeftoverBlocker, 10, 'fw22-leftover-blocker');
  const leftoverBlock = refuseRpc(USERS.admin, `public.close_field_job('${X.leftoverBlocker}'::uuid,'fw22-close-leftover')`, 'FIELD_JOB_CLOSE_LEFTOVER_REQUIRED');
  const cleanLoad = confirmLoad(X.clean, X.loadClean, { product: X.productX, amount: 1, finished: 10, line: X.linePrice });
  assert.ok(cleanLoad.startsWith('ok|'), cleanLoad);
  const cleanPass = createOnePass(X.clean, X.loadClean, X.fieldClean, 10, 'fw22-clean-pass', FIELD_APP, {
    left: 0, crew: [X.crewMember],
    start_weather: { time: '09:00', temp_f: 68, wind_direction: 'N', wind_mph: 5, humidity_pct: 50, source: 'manual' },
  });
  // The work reader must hand back what an edit replaces (Luna r10 MED): weather and crew round-trip.
  const cleanWorkPass = ok(rpc(USERS.admin, `public.get_field_job_work('${X.clean}'::uuid)`), 'clean work reader')
    .passes.find((p) => p.record_id === cleanPass.result.record_id);
  // Codex App P2: a pass with no carrier rate that sprayed a tank with carried-in mix blocks close instead of omitting that chemical (rolled back).
  const carriedNoRate = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL WHERE id='${cleanPass.result.record_id}';
    UPDATE public.field_loads SET carried_in_from_load_id='${X.loadExtras}',carried_in_gallons=5 WHERE id='${X.loadClean}';
    v:=public.close_field_job('${X.clean}'::uuid,'fw22-carried-no-rate')::text;`);
  // ...and re-saving that pass fills the missing snapshot from the job rate (rolled back).
  const resaveFill = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL WHERE id='${cleanPass.result.record_id}';
    PERFORM ${savePass(X.clean, cleanPass.payload, 'fw22-resave-fill', cleanPass.result.record_id, `(SELECT entry_version FROM public.job_applied_records WHERE id='${cleanPass.result.record_id}')`)};
    v:=(SELECT carrier_rate_gpa::text FROM public.job_applied_records WHERE id='${cleanPass.result.record_id}');`);
  // Codex App P2 and Sol r13: a fresh input with no carrier rate and no recipe rate has no dose; close refuses with the
  // measured-dose blocker instead of filing it blank (rolled back).
  const noDose = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL WHERE id='${cleanPass.result.record_id}';
    UPDATE public.field_load_inputs SET rate_per_acre=NULL WHERE load_id='${X.loadClean}';
    v:=public.close_field_job('${X.clean}'::uuid,'fw22-no-dose')::text;`);
  // Codex App P2: a pass across two loads where one load's dose for the product is unknown leaves the summed dose blank (rolled back).
  const mixedDose = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    INSERT INTO public.job_applied_record_segments(record_field_id,load_id,sprayed_revision_id,applied_acres)
      SELECT f.id,'${X.loadExtras}',(SELECT i.revision_id FROM public.field_load_inputs i WHERE i.load_id='${X.loadExtras}' LIMIT 1),1
        FROM public.job_applied_record_fields f WHERE f.application_record_id='${cleanPass.result.record_id}' LIMIT 1;
    UPDATE public.field_loads SET finished_gallons=0,carried_in_gallons=0 WHERE id='${X.loadExtras}';
    UPDATE public.field_load_inputs i SET rate_per_acre=NULL,product_name=c.product_name,input_unit=c.input_unit,rate_unit=c.rate_unit,
        source_vendor_id=c.source_vendor_id,source_vendor_name=c.source_vendor_name,source_customer_supplied=c.source_customer_supplied
      FROM (SELECT * FROM public.field_load_inputs WHERE load_id='${X.loadClean}' AND product_id='${X.productX}' LIMIT 1) c
     WHERE i.load_id='${X.loadExtras}';
    v:=(SELECT count(*)||':'||COALESCE(max(e->>'quantity'),'NULL') FROM jsonb_array_elements(
      public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)) e WHERE e->>'product_id'='${X.productX}');`);
  // Codex App P2: carried-in mix from a load whose input has no stock-unit conversion blocks close instead of dropping it (rolled back).
  const carriedUnconverted = attempt(USERS.admin, `UPDATE public.field_load_inputs SET stock_amount=NULL,conversion_missing=true WHERE load_id='${X.loadExtras}';
    UPDATE public.field_loads SET carried_in_from_load_id='${X.loadExtras}',carried_in_gallons=5 WHERE id='${X.loadClean}';
    v:=public.close_field_job('${X.clean}'::uuid,'fw22-carried-unconverted')::text;`);
  // Astra r2 #3: a sprayed load's own input with no stock-unit conversion drew no stock, so close refuses (rolled back).
  const freshUnconverted = attempt(USERS.admin, `UPDATE public.field_load_inputs SET stock_amount=NULL,conversion_missing=true WHERE load_id='${X.loadClean}';
    v:=public.close_field_job('${X.clean}'::uuid,'fw22-fresh-unconverted')::text;`);
  // Taha review HIGH 1 and Sol r13 (Mason "Require a real dose"): with no carrier rate there is no recipe-rate guess, so a
  // second input line for the same product (another job sharing the load) leaves the dose unknown, not doubled (rolled back).
  const sharedLineDose = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL WHERE id='${cleanPass.result.record_id}';
    v:=(SELECT COALESCE(round(sum((e->>'quantity')::numeric),6)::text,'NULL') FROM jsonb_array_elements(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)) e WHERE e->>'product_id'='${X.productX}')::text;
    INSERT INTO public.field_load_inputs SELECT (jsonb_populate_record(i,jsonb_build_object('id',gen_random_uuid(),'originating_job_id','${X.extras}'))).*
      FROM public.field_load_inputs i WHERE i.load_id='${X.loadClean}' AND i.product_id='${X.productX}' LIMIT 1;
    v:=v||':'||(SELECT COALESCE(round(sum((e->>'quantity')::numeric),6)::text,'NULL') FROM jsonb_array_elements(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)) e WHERE e->>'product_id'='${X.productX}')::text;`);
  // Pre-approval review H1 and Sol r13: with no carrier rate, the same product split across two vendors has no guessed dose (rolled back).
  const sourceSplitDose = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL WHERE id='${cleanPass.result.record_id}';
    v:=(SELECT COALESCE(round(sum((e->>'quantity')::numeric),6)::text,'NULL') FROM jsonb_array_elements(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)) e WHERE e->>'product_id'='${X.productX}');
    INSERT INTO public.field_load_inputs SELECT (jsonb_populate_record(i,jsonb_build_object('id',gen_random_uuid(),'originating_job_id','${X.extras}','source_vendor_name','FW22 Second Vendor'))).*
      FROM public.field_load_inputs i WHERE i.load_id='${X.loadClean}' AND i.product_id='${X.productX}' LIMIT 1;
    v:=v||':'||(SELECT COALESCE(round(sum((e->>'quantity')::numeric),6)::text,'NULL') FROM jsonb_array_elements(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)) e WHERE e->>'product_id'='${X.productX}')||':'||(SELECT count(*) FROM jsonb_array_elements(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)) e WHERE e->>'product_id'='${X.productX}');`);
  // Pre-approval review H2: a recipe unit that cannot convert to the input unit leaves the dose unknown, not the bare number (rolled back).
  const unconvertedFallback = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL WHERE id='${cleanPass.result.record_id}';
    UPDATE public.field_load_inputs SET rate_unit='lb' WHERE load_id='${X.loadClean}' AND product_id='${X.productX}';
    v:=(SELECT COALESCE(round(sum((e->>'quantity')::numeric),6)::text,'NULL') FROM jsonb_array_elements(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)) e WHERE e->>'product_id'='${X.productX}');`);
  // Codex App P2: after first-spray capture, a recipe product still missing a snapshot (added to the recipe later) is captured
  // when a load input for it is inserted (rolled back).
  const lateRecipePrice = attempt(USERS.admin, `DELETE FROM public.field_job_price_snapshots WHERE job_id='${X.clean}' AND product_id='${X.productX}';
    INSERT INTO public.field_load_inputs SELECT (jsonb_populate_record(i,jsonb_build_object('id',gen_random_uuid()))).*
      FROM public.field_load_inputs i WHERE i.load_id='${X.loadClean}' AND i.product_id='${X.productX}' LIMIT 1;
    v:=(SELECT (j.field_price_captured_on IS NOT NULL)::text FROM public.jobs j WHERE j.id='${X.clean}')||':'||COALESCE((SELECT source
      FROM public.field_job_price_snapshots WHERE job_id='${X.clean}' AND product_id='${X.productX}'),'none');`);
  // Codex App P2: a product that reaches the job only in carried-in mix gets a load-add price snapshot when the pass saves (rolled back).
  const carriedPrice = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.field_load_inputs SET product_id=(SELECT p.id FROM public.products p WHERE NOT EXISTS(
        SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id='${X.clean}' AND jc.product_id=p.id) ORDER BY p.id LIMIT 1)
      WHERE load_id='${X.loadExtras}';
    UPDATE public.field_loads SET carried_in_from_load_id='${X.loadExtras}',carried_in_gallons=5 WHERE id='${X.loadClean}';
    PERFORM ${savePass(X.clean, cleanPass.payload, 'fw22-carried-price', cleanPass.result.record_id, `(SELECT entry_version FROM public.job_applied_records WHERE id='${cleanPass.result.record_id}')`)};
    v:=COALESCE((SELECT string_agg(s.source,',') FROM public.field_job_price_snapshots s
      WHERE s.job_id='${X.clean}' AND s.product_id IN (SELECT product_id FROM public.field_load_inputs WHERE load_id='${X.loadExtras}')),'none');`);
  // Sol r8 HIGH 2: carrying a whole tank forward moves exactly its fresh chemical plus what it carried in, even through two tanks (rolled back).
  const carryChain = attempt(USERS.admin, `UPDATE public.field_loads SET carried_in_from_load_id='${X.loadA}',carried_in_gallons=10 WHERE id='${X.loadExtras}';
    v:=(SELECT round(sum((e->>'amount')::numeric),6) FROM public.field_loads l,
          jsonb_array_elements(public._field_load_carried_mix(l.id,l.finished_gallons+l.carried_in_gallons)) e WHERE l.id='${X.loadExtras}')
      ||':'||(SELECT round((SELECT sum(i.stock_amount) FROM public.field_loads l JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id WHERE l.id='${X.loadExtras}')
        +(SELECT COALESCE(sum((e->>'amount')::numeric),0) FROM jsonb_array_elements(public._field_load_carried_mix('${X.loadA}',10)) e),6));`);
  // Sol r8 HIGH 4 (Mason "Block close until filing undone"): a filed blend ticket blocks close (rolled back).
  const ticketClose = attempt(USERS.admin, `INSERT INTO public.blend_tickets(id,ticket_number,uploaded_by,job_id) VALUES ('${u('9f3')}','FW22-BT-CLOSE','${USERS.admin}','${X.clean}');
    INSERT INTO public.application_records(record_number,source_type,source_id,customer_id,application_date)
      VALUES ('FW22-AR-CLOSE','blend_ticket','${u('9f3')}','${X.customer}',current_date);
    v:=public.close_field_job('${X.clean}'::uuid,'fw22-ticket-close')::text;`);
  // Codex App P2: 2.1's filed-blend-ticket guard survives the 2.2 trigger rewrite (a batch job with no load or pass; rolled back on disconnect).
  const filedTicketCancel = scalar(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,created_by,season,stock_path)
      VALUES ('${u('9f1')}','FW22-FILED','${X.customer}',current_date,'scheduled','${USERS.applicator}','${X.vehicle}',10,'${USERS.admin}',2026,'batch');
    INSERT INTO public.blend_tickets(id,ticket_number,uploaded_by,job_id) VALUES ('${u('9f2')}','FW22-BT-FILED','${USERS.admin}','${u('9f1')}');
    INSERT INTO public.application_records(record_number,source_type,source_id,customer_id,application_date)
      VALUES ('FW22-AR-FILED','blend_ticket','${u('9f2')}','${X.customer}',current_date);
    SET LOCAL session_replication_role=origin;
    CREATE TEMP TABLE fw22_filed(v text);
    DO $$BEGIN UPDATE public.jobs SET status='cancelled' WHERE id='${u('9f1')}'; INSERT INTO fw22_filed VALUES ('NOT REFUSED');
      EXCEPTION WHEN OTHERS THEN INSERT INTO fw22_filed VALUES (SQLERRM); END$$;
    DO $$BEGIN UPDATE public.jobs SET deleted_at=now() WHERE id='${u('9f1')}'; INSERT INTO fw22_filed VALUES ('NOT REFUSED');
      EXCEPTION WHEN OTHERS THEN INSERT INTO fw22_filed VALUES (SQLERRM); END$$;
    SELECT string_agg(left(v,26),'|') FROM fw22_filed;`);
  // Sol r11 HIGH 1 (Mason "Block now"): a load with a mid-tank addition blocks close (rolled back).
  const midTankAdd = attempt(USERS.admin, `INSERT INTO public.field_load_revisions(load_id,revision_number,kind,performed_by)
      SELECT '${X.loadClean}',max(revision_number)+1,'add','${USERS.admin}' FROM public.field_load_revisions WHERE load_id='${X.loadClean}';
    v:=(public.close_field_job('${X.clean}'::uuid,'fw22-mid-tank-close'))::text;`);
  assert.ok(midTankAdd.includes('FIELD_JOB_CLOSE_MID_TANK_ADD'), `mid_tank_add=${midTankAdd.slice(0, 300)}`);
  // Sol r11 HIGH 2 (Mason "Block now"): a substitute line with no carrier rate has no dose, so close refuses it (rolled back).
  const substituteFallback = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL WHERE id='${cleanPass.result.record_id}';
    UPDATE public.field_load_inputs SET substitute_for='${X.linePrice}' WHERE load_id='${X.loadClean}' AND product_id='${X.productX}';
    v:=(SELECT COALESCE(round(sum((e->>'quantity')::numeric),6)::text,'NULL') FROM jsonb_array_elements(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)) e WHERE e->>'product_id'='${X.productX}');`);
  assert.equal(substituteFallback, 'ok|NULL', `substitute_fallback=${substituteFallback.slice(0, 300)}`);
  // Codex App P2: a loaded product the office removed from the recipe before first spray still gets its price frozen (rolled back).
  const removedRecipePrice = scalar(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.jobs SET field_price_captured_on=NULL WHERE id='${X.clean}';
    DELETE FROM public.field_job_price_snapshots WHERE job_id='${X.clean}';
    DELETE FROM public.job_chemicals WHERE job_id='${X.clean}' AND product_id='${X.productX}';
    SET LOCAL session_replication_role=origin;
    DO $$BEGIN PERFORM public._field_work_capture_prices('${X.clean}'::uuid,current_date,'first_spray'); END$$;
    SELECT COALESCE((SELECT source FROM public.field_job_price_snapshots WHERE job_id='${X.clean}' AND product_id='${X.productX}'),'none');`);
  assert.equal(removedRecipePrice, 'first_spray', `removed_recipe_price=${removedRecipePrice.slice(0, 300)}`);
  // Sol r12 HIGH 5 (Mason "Block all 4 now"): a pass cannot name a rig other than the rig of the load it sprayed (rolled back).
  const rigMismatch = attempt(USERS.admin, `INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${u('9f5')}','[UNDO] Other Rig','ground','active');
    PERFORM ${savePass(X.clean, { ...cleanPass.payload, vehicle_id: u('9f5') }, 'fw22-rig-mismatch', cleanPass.result.record_id, `(SELECT entry_version FROM public.job_applied_records WHERE id='${cleanPass.result.record_id}')`)};
    SET CONSTRAINTS ALL IMMEDIATE; v:='saved';`);
  assert.ok(rigMismatch.includes('FIELD_PASS_RIG_MISMATCH'), `rig_mismatch=${rigMismatch.slice(0, 300)}`);
  // Sol r12 HIGH 3 and r13 (Mason "Require a real dose"): a pass with no carrier rate blocks close, shared load or not (rolled back).
  const sharedNoRate = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL WHERE id='${cleanPass.result.record_id}';
    INSERT INTO public.field_load_jobs(load_id,job_id) VALUES ('${X.loadClean}','${X.extras}') ON CONFLICT DO NOTHING;
    v:=(public.close_field_job('${X.clean}'::uuid,'fw22-shared-no-rate'))::text;`);
  assert.ok(sharedNoRate.includes('FIELD_JOB_CLOSE_MEASURED_DOSE_REQUIRED'), `shared_no_rate=${sharedNoRate.slice(0, 300)}`);
  const ownNoRate = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL WHERE id='${cleanPass.result.record_id}';
    v:=(public.close_field_job('${X.clean}'::uuid,'fw22-own-no-rate'))::text;`);
  assert.ok(ownNoRate.includes('FIELD_JOB_CLOSE_MEASURED_DOSE_REQUIRED'), `own_no_rate=${ownNoRate.slice(0, 300)}`);
  // Sol r13 HIGH: a tank with no known gallons blocks close instead of guessing a recipe dose (rolled back).
  const noTankGallons = attempt(USERS.admin, `UPDATE public.field_loads SET finished_gallons=0,carried_in_gallons=0 WHERE id='${X.loadClean}';
    v:=(public.close_field_job('${X.clean}'::uuid,'fw22-no-tank-gallons'))::text;`);
  assert.ok(noTankGallons.includes('FIELD_JOB_CLOSE_MEASURED_DOSE_REQUIRED'), `no_tank_gallons=${noTankGallons.slice(0, 300)}`);
  // Sol r12 HIGH 4 (Mason "Block all 4 now"): a leftover that, with the sprayed gallons, is more than the tank blocks close (rolled back).
  const leftoverTooLarge = attempt(USERS.admin, `UPDATE public.field_loads SET leftover_gallons=finished_gallons+carried_in_gallons WHERE id='${X.loadClean}';
    v:=(public.close_field_job('${X.clean}'::uuid,'fw22-leftover-too-large'))::text;`);
  assert.ok(leftoverTooLarge.includes('FIELD_JOB_CLOSE_LEFTOVER_TOO_LARGE'), `leftover_too_large=${leftoverTooLarge.slice(0, 300)}`);
  // Sol r13 HIGH: a ran-dry tank whose passes sprayed more than it held blocks close (rolled back).
  const ranDryOverdraw = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.field_loads SET leftover_gallons=0 WHERE id='${X.loadClean}';
    UPDATE public.job_applied_records SET carrier_rate_gpa=1000 WHERE id='${cleanPass.result.record_id}';
    v:=(public.close_field_job('${X.clean}'::uuid,'fw22-ran-dry-overdraw'))::text;`);
  assert.ok(ranDryOverdraw.includes('FIELD_JOB_CLOSE_LEFTOVER_TOO_LARGE'), `ran_dry_overdraw=${ranDryOverdraw.slice(0, 300)}`);
  // Sol r13 HIGH: a tank this job carried from, whose leftover is more than it held, blocks close (rolled back).
  const upstreamOverdraw = attempt(USERS.admin, `UPDATE public.field_loads SET carried_in_from_load_id='${X.loadExtras}',carried_in_gallons=5 WHERE id='${X.loadClean}';
    UPDATE public.field_loads SET leftover_gallons=finished_gallons+carried_in_gallons+1 WHERE id='${X.loadExtras}';
    v:=(public.close_field_job('${X.clean}'::uuid,'fw22-upstream-overdraw'))::text;`);
  assert.ok(upstreamOverdraw.includes('FIELD_JOB_CLOSE_LEFTOVER_TOO_LARGE'), `upstream_overdraw=${upstreamOverdraw.slice(0, 300)}`);
  // Tank flag (Mason 2026-12-06): helpers and the close probes run here, while job Clean is still open.
  const tankRow = `(SELECT mismatch::text||':'||round(used_gallons,3)::text||':'||round(sprayed_gallons,3)::text FROM public._field_work_tank_state('${X.clean}'::uuid) WHERE load_id='${X.loadClean}')`;
  const setTank = (rate, left) => `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=${rate} WHERE id='${cleanPass.result.record_id}';
    UPDATE public.field_loads SET leftover_gallons=${left} WHERE id='${X.loadClean}';`;
  const tankProbe = (rate, left) => attempt(USERS.admin, `${setTank(rate, left)} v:=${tankRow};`);
  const hashSql = `SELECT state_hash INTO t FROM public._field_work_tank_state('${X.clean}'::uuid) WHERE load_id='${X.loadClean}';`;
  const acceptSql = (key, hash = 't', load = X.loadClean) => asUser(`SELECT public.accept_field_tank_mismatch('${X.clean}'::uuid,'${load}'::uuid,${hash},'${key}') INTO r;`);
  const overdrawnSql = `public._field_work_load_overdrawn('${X.clean}'::uuid)::text`;
  const tankCloseAfterAccept = attempt(USERS.admin, `${setTank('1000', '0')} ${hashSql} ${acceptSql('fw22-tank-accept-11')}
    ${asUser(`SELECT public.close_field_job('${X.clean}'::uuid,'fw22-tank-close-after-accept') INTO r;`)} v:='closed';`);
  const tankCloseBeforeAccept = attempt(USERS.admin, `${setTank('1000', '0')}
    ${asUser(`SELECT public.close_field_job('${X.clean}'::uuid,'fw22-tank-close-before-accept') INTO r;`)} v:='closed';`);
  assert.ok(!tankCloseAfterAccept.includes('FIELD_JOB_CLOSE_LEFTOVER_TOO_LARGE'), `tank_close_after_accept=${tankCloseAfterAccept.slice(0, 300)}`);
  assert.ok(tankCloseBeforeAccept.includes('FIELD_JOB_CLOSE_LEFTOVER_TOO_LARGE'), `tank_close_before_accept=${tankCloseBeforeAccept.slice(0, 300)}`);

  // Sol r10 HIGH 3: a sprayed extra field is filed under its stored payer, not the job's customer (rolled back).
  const extraPayerRecord = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_record_fields SET extra_field=true,extra_added_under_customer_id='${X.otherCustomer}'
     WHERE application_record_id='${cleanPass.result.record_id}';
    PERFORM public.close_field_job('${X.clean}'::uuid,'fw22-extra-payer-close');
    v:=(SELECT string_agg(customer_id::text,',') FROM public.application_records WHERE source_id='${X.clean}' AND source_type='job');`);
  assert.equal(extraPayerRecord, `ok|${X.otherCustomer}`, `extra_payer_record=${extraPayerRecord.slice(0, 300)}`);
  // Sol r16 HIGH 2: a late paper copy of a kept pass stays flagged, shows a close blocker, and blocks close (rolled back).
  const lateDuplicate = `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET review_decision='kept',review_by='${USERS.admin}',review_at=now()-interval '1 hour',review_reason='phone pass' WHERE id='${cleanPass.result.record_id}';
    ${asUser(`SELECT ${savePass(X.clean, passPayload({ field: X.fieldClean, acres: 0.1, segments: [saveSegment(X.loadClean, 0.1)] }), 'fw22-sol16-late-dup')} INTO r;`)}`;
  const lateDupFlag = attempt(USERS.admin, `${lateDuplicate} ${asUser(`SELECT public.get_field_job_work('${X.clean}'::uuid) INTO r2;`)}
    v:=(SELECT p->>'duplicate' FROM jsonb_array_elements(r2->'passes') p WHERE p->>'record_id'=r->>'record_id')||'|'||
      (r2->'close_blockers' ? 'A pass may duplicate another on the same field and date: keep or remove it first.')::text;`);
  const lateDupClose = attempt(USERS.admin, `${lateDuplicate} v:=(public.close_field_job('${X.clean}'::uuid,'fw22-sol16-dup-close'))::text;`);
  assert.equal(lateDupFlag, 'ok|true|true', `late_dup_flag=${lateDupFlag.slice(0, 300)}`);
  assert.ok(lateDupClose.includes('FIELD_JOB_CLOSE_DUPLICATE'), `late_dup_close=${lateDupClose.slice(0, 300)}`);
  const cleanClose = rpc(USERS.admin, `public.close_field_job('${X.clean}'::uuid,'fw22-clean-close')`, { commit: true });
  // Taha review HIGH 2: once the batch job is closed, its blend ticket cannot be filed as a second spray record (rolled back).
  const ticketAfterClose = attempt(USERS.admin, `INSERT INTO public.blend_tickets(id,ticket_number,uploaded_by,job_id) VALUES ('${u('9f4')}','FW22-BT-AFTER','${USERS.admin}','${X.clean}');
    INSERT INTO public.application_records(record_number,source_type,source_id,customer_id,application_date)
      VALUES ('FW22-AR-AFTER','blend_ticket','${u('9f4')}','${X.customer}',current_date);
    v:='filed';`);
  // Sol r12 HIGH 2 (Mason "Block all 4 now"): a load whose carryover a closed job already filed cannot be corrected (rolled back).
  const carryFiledCorrection = attempt(USERS.admin, `UPDATE public.field_loads SET carried_in_from_load_id='${X.loadCorrection}',carried_in_gallons=1 WHERE id='${X.loadClean}';
    v:=(public.correct_field_load('${X.loadCorrection}'::uuid,'${revision(X.loadCorrection)}'::uuid,'after downstream close',${q(JSON.stringify([c(X.productX, 3, 'gal', X.correction)]))}::jsonb,'fw22-carry-filed-correct'))::text;`);
  assert.ok(carryFiledCorrection.includes('FIELD_LOAD_CARRY_FILED'), `carry_filed_correction=${carryFiledCorrection.slice(0, 300)}`);
  // Astra r1 #4/#3: once closed job Clean took carry from the correction tank, a new pass or a restore that would spray
  // more from that tank than it held is refused; without the carry link the same save succeeds (all rolled back).
  const carryFromCorrection = `UPDATE public.field_loads SET carried_in_from_load_id='${X.loadCorrection}',carried_in_gallons=1 WHERE id='${X.loadClean}';`;
  const bigPass = savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 2, segments: [saveSegment(X.loadCorrection, 2)] }), 'fw22-astra-filed-tank');
  const filedTankSave = (link) => attempt(USERS.admin, `${link ? carryFromCorrection : ''}
    UPDATE public.jobs SET carrier_rate_gpa=1000 WHERE id='${X.correction}';
    ${asUser(`SELECT ${bigPass} INTO r;`)} v:='saved|'||COALESCE((public.get_field_job_tank_flags('${X.clean}'::uuid)->0->>'load_id'),'none');`);
  const filedTankSaveRefused = filedTankSave(true);
  const filedTankSaveControl = filedTankSave(false);
  // Astra r2 #1: a pass with no carrier rate on that tank is refused too, as close would refuse it (rolled back).
  const unratedPass = savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 1, segments: [saveSegment(X.loadCorrection, 1)] }), 'fw22-astra-unrated');
  const filedTankUnrated = (link) => attempt(USERS.admin, `${link ? carryFromCorrection : ''}
    UPDATE public.jobs SET carrier_rate_gpa=NULL WHERE id='${X.correction}';
    ${asUser(`SELECT ${unratedPass} INTO r;`)} v:='saved|'||COALESCE((public.get_field_job_tank_flags('${X.clean}'::uuid)->0->>'load_id'),'none');`);
  const filedTankUnratedRefused = filedTankUnrated(true);
  const filedTankUnratedControl = filedTankUnrated(false);
  const filedTankRestore = attempt(USERS.admin, `${carryFromCorrection}
    PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=1000 WHERE id='${correctionPass.result.record_id}';
    ${asUser(`SELECT public.review_field_work_pass('${correctionPass.result.record_id}'::uuid,'clear',NULL,
      (SELECT entry_version FROM public.job_applied_records WHERE id='${correctionPass.result.record_id}'),'fw22-astra-filed-restore') INTO r;`)} v:='restored';`);
  // Astra r1 #7: a pass with load segments but no rig is a rig mismatch (rolled back).
  const blankRig = attempt(USERS.admin, `${asUser(`SELECT ${savePass(X.correction, { ...passPayload({ field: X.fieldCorrection, acres: 1, segments: [saveSegment(X.loadCorrection, 1)] }), vehicle_id: null }, 'fw22-astra-blank-rig')} INTO r;`)}
    SET CONSTRAINTS ALL IMMEDIATE; v:='saved';`);
  // Astra r1 #9: the same product and source entered in gal and in fl oz files as one line with the summed dose (rolled back).
  const productLine = `(SELECT count(*)||':'||max(e->>'unit')||':'||round(sum((e->>'quantity')::numeric),4) FROM jsonb_array_elements(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)) e WHERE e->>'product_id'='${X.productX}')`;
  const unitSplit = attempt(USERS.admin, `v:=${productLine};
    INSERT INTO public.field_load_inputs SELECT (jsonb_populate_record(i,jsonb_build_object('id',gen_random_uuid(),'input_unit','fl oz','input_amount',i.input_amount*128))).*
      FROM public.field_load_inputs i WHERE i.load_id='${X.loadClean}' AND i.product_id='${X.productX}' LIMIT 1;
    v:=v||'|'||${productLine};`);
  // Astra r1 #17: linking a removed note-only pass is refused until it is restored (rolled back).
  const linkRemoved = attempt(USERS.admin, `${asUser(`SELECT ${savePass(X.correction, passPayload({ field: null, note: '[UNDO] astra spot', acres: 0 }), 'fw22-astra-note')} INTO r;`)}
    u:=(r->>'record_id')::uuid;
    ${asUser(`SELECT public.review_field_work_pass(u,'removed','astra probe',1,'fw22-astra-note-remove') INTO r;`)}
    ${asUser(`SELECT public.link_field_work_pass_field(u,'${X.fieldCorrection}'::uuid,2,'fw22-astra-note-link') INTO r;`)} v:='linked';`);
  // Astra r1 #31: clearing Job done on an untouched scheduled job leaves it scheduled (rolled back).
  const clearDoneScheduled = attempt(USERS.admin, `u:=(SELECT id FROM public.jobs WHERE stock_path='batch' AND status='scheduled' AND deleted_at IS NULL ORDER BY id LIMIT 1);
    IF u IS NULL THEN RAISE EXCEPTION 'PROBE_NO_SCHEDULED_JOB'; END IF;
    ${asUser(`SELECT public.set_field_job_done(u,false,'fw22-astra-clear-done') INTO r;`)}
    v:=(SELECT status FROM public.jobs WHERE id=u);`);
  const unitParts = unitSplit.startsWith('ok|') ? unitSplit.slice(3).split('|') : [];
  // Before: one gal line of quantity q. After: one line holding 2q gal, shown in gal or as 256q fl oz.
  const unitDoseSummed = ([before, after]) => {
    const q = Number(before.split(':')[2]); const [, unit, qty] = after.split(':');
    return Math.abs(Number(qty) - (unit === 'gal' ? 2 * q : 256 * q)) < 1e-3;
  };
  caseResult('9b', 'Astra r1 fixes: filed-tank overdraw is flagged not refused, blank rig, one line per product, removed-note link, clear Job done',
    'a save or restore that overdraws, or leaves unrated, a tank a closed job took carry from now succeeds and the closed job lists that tank as a flag (no flag without the carry link); a segmented pass with no rig is refused; gal + fl oz of one product file as one line; linking a removed note is refused; clearing Job done leaves a scheduled job scheduled; a sprayed load input that drew no stock blocks close',
    `filed_tank_save=${filedTankSaveRefused.slice(0, 160)}; filed_tank_control=${filedTankSaveControl.slice(0, 160)}; filed_tank_unrated=${filedTankUnratedRefused.slice(0, 160)}; filed_tank_unrated_control=${filedTankUnratedControl.slice(0, 160)}; filed_tank_restore=${filedTankRestore.slice(0, 160)}; blank_rig=${blankRig.slice(0, 160)}; unit_split=${unitSplit}; link_removed=${linkRemoved.slice(0, 160)}; clear_done=${clearDoneScheduled}; fresh_unconverted=${freshUnconverted.slice(0, 160)}`,
    filedTankSaveRefused === `ok|saved|${X.loadCorrection}` && filedTankSaveControl === 'ok|saved|none'
      && filedTankUnratedRefused === `ok|saved|${X.loadCorrection}` && filedTankUnratedControl === 'ok|saved|none'
      && filedTankRestore === 'ok|restored' && blankRig.includes('FIELD_PASS_RIG_MISMATCH')
      && unitParts.length === 2 && unitParts[1].startsWith('1:') && unitDoseSummed(unitParts) && linkRemoved.includes('FIELD_PASS_REMOVED')
      && clearDoneScheduled === 'ok|scheduled' && freshUnconverted.includes('FIELD_JOB_CLOSE_STOCK_UNIT'));

  // Mason 2026-12-06 (flag, never refuse; 10% of gallons used; office accepts before close; closed jobs flag). All probes roll back.
  const tankAt100 = tankProbe('0.5', '5');
  const tankAtExactly110 = tankProbe('0.55', '5');
  const tankAbove110 = tankProbe('0.56', '5');
  const tankBigLeftoverOk = tankProbe('0.22', '8');
  const tankBigLeftoverOver = tankProbe('0.23', '8');
  const tankUnrated = tankProbe('NULL', '5');
  const tankNoSprayUpstream = attempt(USERS.admin, `${setTank('0.5', '5')}
    u:=(SELECT l.id FROM public.field_loads l WHERE l.id<>'${X.loadClean}' AND NOT EXISTS(SELECT 1 FROM public.job_applied_record_segments s WHERE s.load_id=l.id) ORDER BY l.id LIMIT 1);
    UPDATE public.field_loads SET carried_in_from_load_id=u,carried_in_gallons=5 WHERE id='${X.loadClean}';
    UPDATE public.field_loads SET leftover_gallons=finished_gallons+carried_in_gallons WHERE id=u;
    v:=(SELECT mismatch::text FROM public._field_work_tank_state('${X.clean}'::uuid) WHERE load_id=u);`);
  const tankUnsprayedMoreLeftover = attempt(USERS.admin, `${setTank('0.5', '5')}
    u:=(SELECT l.id FROM public.field_loads l WHERE l.id<>'${X.loadClean}' AND NOT EXISTS(SELECT 1 FROM public.job_applied_record_segments s WHERE s.load_id=l.id) ORDER BY l.id LIMIT 1);
    UPDATE public.field_loads SET carried_in_from_load_id=u,carried_in_gallons=5 WHERE id='${X.loadClean}';
    UPDATE public.field_loads SET leftover_gallons=finished_gallons+carried_in_gallons+1 WHERE id=u;
    v:=(SELECT mismatch::text FROM public._field_work_tank_state('${X.clean}'::uuid) WHERE load_id=u);`);
  const tankAccepted = attempt(USERS.admin, `${setTank('1000', '0')} ${hashSql}
    v:=${overdrawnSql}; ${acceptSql('fw22-tank-accept-1')}
    v:=v||'|'||${overdrawnSql}||'|'||(public.get_field_job_tank_flags('${X.clean}'::uuid)->0->>'accepted');`);
  const tankRateChangedAfter = attempt(USERS.admin, `${setTank('1000', '0')} ${hashSql} ${acceptSql('fw22-tank-accept-2')}
    UPDATE public.job_applied_records SET carrier_rate_gpa=999 WHERE id='${cleanPass.result.record_id}'; v:=${overdrawnSql};`);
  // Different inputs, identical totals (a bigger tank and a bigger leftover): the old acceptance no longer counts.
  const tankSameTotalsOtherInputs = attempt(USERS.admin, `${setTank('1000', '0')} ${hashSql} ${acceptSql('fw22-tank-accept-3')}
    UPDATE public.field_loads SET finished_gallons=finished_gallons+2,leftover_gallons=leftover_gallons+2 WHERE id='${X.loadClean}'; v:=${overdrawnSql};`);
  const tankStaleHash = attempt(USERS.admin, `${setTank('1000', '0')} ${hashSql}
    UPDATE public.job_applied_records SET carrier_rate_gpa=999 WHERE id='${cleanPass.result.record_id}'; ${acceptSql('fw22-tank-accept-4')} v:='accepted';`);
  const tankNothingToAccept = attempt(USERS.admin, `${setTank('0.5', '5')} ${hashSql} ${acceptSql('fw22-tank-accept-5')} v:='accepted';`);
  const tankNotOnJob = attempt(USERS.admin, `${setTank('1000', '0')} ${hashSql} ${acceptSql('fw22-tank-accept-6', 't', X.loadRaceCorrect)} v:='accepted';`);
  const tankRetrySameKey = attempt(USERS.admin, `${setTank('1000', '0')} ${hashSql} ${acceptSql('fw22-tank-accept-7')}
    r2:=r; ${acceptSql('fw22-tank-accept-7')} v:=(r=r2)::text||'|'||(SELECT count(*) FROM public.field_tank_mismatch_acceptances WHERE job_id='${X.clean}');`);
  const tankSecondReviewer = attempt(USERS.admin, `${setTank('1000', '0')} ${hashSql} ${acceptSql('fw22-tank-accept-8')}
    r2:=r; ${acceptSql('fw22-tank-accept-9')} v:=(r2->>'accepted_at'=r->>'accepted_at')::text||'|'||(SELECT count(*) FROM public.field_tank_mismatch_acceptances WHERE job_id='${X.clean}');`);
  const tankRepAccept = attempt(USERS.rep, `${setTank('1000', '0')} ${hashSql} ${acceptSql('fw22-tank-accept-12')} v:='accepted';`);
  const tankCrewAccept = attempt(FIELD_APP, `${setTank('1000', '0')} ${hashSql} ${acceptSql('fw22-tank-accept-10')} v:='accepted';`);
  const tankCrewReader = attempt(FIELD_APP, `${asUser(`SELECT public.get_field_job_tank_flags('${X.clean}'::uuid) INTO r;`)} v:='read';`);
  const tankDirectWrite = attempt(USERS.admin, `${setTank('1000', '0')} ${hashSql}
    ${asUser(`INSERT INTO public.field_tank_mismatch_acceptances(job_id,load_id,state_hash,used_gallons,sprayed_gallons,unrated,accepted_by)
      VALUES('${X.clean}','${X.loadClean}','x',1,1,false,'${USERS.admin}');`)} v:='inserted';`);
  caseResult('9c', 'Tank check flags a mismatch instead of refusing (Mason 2026-12-06: 10% of gallons used, office accepts before close)',
    'sprayed at 100% and at exactly 110% of gallons used is no mismatch, 111% is (also with a big leftover: 2.2 of 2 used ok, 2.3 flagged); an unrated pass is a mismatch; an upstream tank nothing sprayed from is not (unless its leftover is more than it held, which is); accepting clears the close block and shows accepted; a changed rate or a changed tank with identical totals brings it back; a stale hash, a tank with nothing to accept and a tank not on the job are refused; a same-key retry returns the same receipt; a second reviewer sees the first one\'s acceptance and no second row; a sales rep cannot accept (admin only) and crew cannot accept or read flags; clients cannot write the table; close refuses before the acceptance and no longer refuses for the tank after it',
    `at100=${tankAt100}; at110=${tankAtExactly110}; above110=${tankAbove110}; bigok=${tankBigLeftoverOk}; bigover=${tankBigLeftoverOver}; unrated=${tankUnrated}; upstream=${tankNoSprayUpstream}; unsprayed_leftover_over_held=${tankUnsprayedMoreLeftover}; accepted=${tankAccepted}; rate_changed=${tankRateChangedAfter}; same_totals=${tankSameTotalsOtherInputs}; stale=${tankStaleHash.slice(0, 90)}; nothing=${tankNothingToAccept.slice(0, 90)}; not_on_job=${tankNotOnJob.slice(0, 90)}; retry=${tankRetrySameKey}; second=${tankSecondReviewer}; rep_accept=${tankRepAccept.slice(0, 90)}; crew_accept=${tankCrewAccept.slice(0, 90)}; crew_read=${tankCrewReader.slice(0, 90)}; direct=${tankDirectWrite.slice(0, 90)}; close_after=${tankCloseAfterAccept.slice(0, 120)}; close_before=${tankCloseBeforeAccept.slice(0, 90)}`,
    tankAt100 === 'ok|false:5.000:5.000' && tankAtExactly110 === 'ok|false:5.000:5.500' && tankAbove110 === 'ok|true:5.000:5.600'
      && tankBigLeftoverOk === 'ok|false:2.000:2.200' && tankBigLeftoverOver === 'ok|true:2.000:2.300' && tankUnrated.startsWith('ok|true:')
      && tankNoSprayUpstream === 'ok|false' && tankUnsprayedMoreLeftover === 'ok|true' && tankAccepted === 'ok|true|false|true' && tankRateChangedAfter === 'ok|true'
      && tankSameTotalsOtherInputs === 'ok|true' && tankStaleHash.includes('FIELD_TANK_STATE_CHANGED') && tankNothingToAccept.includes('FIELD_TANK_NOTHING_TO_ACCEPT')
      && tankNotOnJob.includes('FIELD_TANK_NOT_ON_JOB') && tankRetrySameKey === 'ok|true|1' && tankSecondReviewer === 'ok|true|1'
      && tankRepAccept.includes('FIELD_TANK_ADMIN_ONLY') && tankCrewAccept.includes('FIELD_WORK_OFFICE_ONLY') && tankCrewReader.includes('FIELD_WORK_OFFICE_ONLY') && tankDirectWrite.includes('permission denied')
      && !tankCloseAfterAccept.includes('FIELD_JOB_CLOSE_LEFTOVER_TOO_LARGE') && tankCloseBeforeAccept.includes('FIELD_JOB_CLOSE_LEFTOVER_TOO_LARGE'));

  // Astra r2 fixes (all rolled back). #4: a per-acre unit on a load input is refused; a tank-total unit is accepted.
  const unitCorrection = (unit) => attempt(USERS.admin, `v:=(public.correct_field_load('${X.loadCorrection}'::uuid,'${revision(X.loadCorrection)}'::uuid,'astra2 unit',${q(JSON.stringify([c(X.productX, 3, unit, X.correction)]))}::jsonb,${q(`fw22-astra2-unit-${unit}`)}))::text;`);
  const perAcreUnit = unitCorrection('gal/ac');
  const perAcreControl = unitCorrection('gal');
  // #10: a gauge on a load another rig carried is refused; the same gauge from the load's rig saves.
  const gaugeRig = (rig) => attempt(USERS.admin, `INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${u('9f6')}','[UNDO] Gauge Rig','ground','active');
    UPDATE public.field_loads SET leftover_recorded_revision_id=NULL,leftover_disposition=NULL,leftover_gallons=NULL WHERE id='${X.loadCorrection}';
    ${asUser(`SELECT ${savePass(X.correction, { ...passPayload({ field: X.fieldCorrection, acres: 0 }), vehicle_id: rig }, 'fw22-astra2-gauge-rig', null, null,
      { load_id: X.loadCorrection, observed_revision_id: revision(X.loadCorrection), leftover_gallons: 0, disposition: 'ran_dry' })} INTO r;`)} v:='saved';`);
  const gaugeOtherRig = gaugeRig(u('9f6'));
  const gaugeSameRig = gaugeRig(X.vehicle);
  // #12: a zero-acre planned pass whose field leaves the plan, then edited with acres, files under the field's payer.
  const plannedToExtra = attempt(USERS.admin, `INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${X.correction}','${X.fieldExtraIneligible}',15,9);
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldExtraIneligible, acres: 0 }), 'fw22-astra2-planned-zero')} INTO r;`)}
    u:=(r->>'record_id')::uuid;
    DELETE FROM public.job_fields WHERE job_id='${X.correction}' AND field_id='${X.fieldExtraIneligible}';
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldExtraIneligible, acres: 1 }), 'fw22-astra2-planned-edit', '00000000-0000-0000-0000-000000000000', 1).replace("'00000000-0000-0000-0000-000000000000'::uuid", 'u')} INTO r;`)}
    v:=(SELECT extra_field||':'||COALESCE(extra_added_under_customer_id::text,'none') FROM public.job_applied_record_fields WHERE application_record_id=u)
      ||'|'||COALESCE(public._field_work_extra_payer('${X.correction}'::uuid,'${X.fieldExtraIneligible}'::uuid,'2026-11-20'::date)::text,'none');`);
  // A kept review is cleared when the pass's applicator changes.
  const correctionRec = correctionPass.result.record_id;
  const correctionSprayed = scalar(`SELECT s.sprayed_revision_id::text FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id WHERE f.application_record_id='${correctionRec}' LIMIT 1;`);
  const keptReset = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision='kept',review_by='${USERS.admin}',review_at=now() WHERE id='${correctionRec}';
    ${asUser(`SELECT ${savePass(X.correction, { ...passPayload({ field: X.fieldCorrection, acres: 2, segments: [saveSegment(X.loadCorrection, 2, correctionSprayed)] }), applicator_id: X.applicator2 },
      'fw22-astra2-kept-reset', correctionRec, `(SELECT entry_version FROM public.job_applied_records WHERE id='${correctionRec}')`)} INTO r;`)}
    v:=COALESCE((SELECT review_decision FROM public.job_applied_records WHERE id='${correctionRec}'),'cleared');`);
  // #8: a tank used only through carry-over is marked as used by work when a pass sprays the tank it fed.
  const upstreamStamp = attempt(USERS.admin, `UPDATE public.field_loads SET work_ever_linked_at=NULL WHERE id='${X.loadExtras}';
    UPDATE public.field_loads SET carried_in_from_load_id='${X.loadExtras}',carried_in_gallons=1 WHERE id='${X.loadCorrection}';
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 0.1, segments: [saveSegment(X.loadCorrection, 0.1)] }), 'fw22-astra2-upstream')} INTO r;`)}
    v:=(SELECT (work_ever_linked_at IS NOT NULL)::text FROM public.field_loads WHERE id='${X.loadExtras}');`);
  // Closed job Clean: its legal row carries the spray volume (acres x carrier rate) and both weather sources.
  const filedVolume = scalar(`SELECT (ar.total_volume IS NOT NULL AND ar.total_volume=ar.total_acres*r.carrier_rate_gpa)::text||':'||COALESCE(ar.total_volume_unit,'none')
    ||':'||(ar.weather_conditions->'start' ? 'source')::text FROM public.application_records ar JOIN public.job_applied_records r ON r.id=ar.job_applied_record_id
    WHERE ar.job_applied_record_id='${cleanPass.result.record_id}';`);
  // A closed job shows no open-job close blockers, even when a load would block an open one.
  const closedBlockers = attempt(USERS.admin, `UPDATE public.field_loads SET leftover_recorded_revision_id=NULL WHERE id='${X.loadClean}';
    ${asUser(`SELECT public.get_field_job_work('${X.clean}'::uuid) INTO r;`)} v:=jsonb_array_length(r->'close_blockers')::text;`);
  // Luna r22: the work reader lists close's restricted-use product refusal; a crew cannot newly name an archived extra field (both rolled back).
  const rupReaderBlocker = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL WHERE id='${correctionRec}';
    UPDATE public.job_applied_record_fields SET rup_values='[{"product_id":"${u('9fe')}","value":"x"}]'::jsonb,applied_acres=GREATEST(applied_acres,1)
     WHERE application_record_id='${correctionRec}';
    ${asUser(`SELECT public.get_field_job_work('${X.correction}'::uuid) INTO r;`)}
    v:=(r->'close_blockers' ? 'A pass has a restricted-use answer for a product it did not spray: correct that pass first.')::text;`);
  caseResult('22r', 'Luna r22: reader shows the restricted-use product blocker; an archived extra field is refused',
    'get_field_job_work lists the restricted-use product blocker; a crew save naming an archived eligible extra refuses FIELD_EXTRA_NOT_ELIGIBLE',
    `rup_blocker=${rupReaderBlocker.slice(0, 200)}; archived_extra=${archivedExtra.slice(0, 200)}`,
    rupReaderBlocker === 'ok|true' && archivedExtra.includes('FIELD_EXTRA_NOT_ELIGIBLE'));
  // 20270418020000: a closure that committed on the field after this save began (stamped later than the save's transaction
  // start) makes the save refuse, so the retry sorts after the closure (rolled back).
  const closureRace = attempt(USERS.admin, `INSERT INTO public.field_job_acre_closures(job_id,field_id,acres_closed,reason,closed_by,closed_at)
      VALUES ('${X.correction}','${X.fieldCorrection}',0.1,'race probe','${USERS.admin}',now()+interval '1 second');
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 0 }), 'fw22-closure-race')} INTO r;`)} v:=r::text;`);
  // Taha LOW 1 on #3145: an office restore/clear and an office note link behind such a closure refuse the same way (rolled back).
  const raceClosureSql = `INSERT INTO public.field_job_acre_closures(job_id,field_id,acres_closed,reason,closed_by,closed_at)
      VALUES ('${X.correction}','${X.fieldCorrection}',0.1,'race probe','${USERS.admin}',now()+interval '1 second');`;
  const reviewRace = attempt(USERS.admin, `${raceClosureSql}
    v:=(SELECT entry_version::text FROM public.job_applied_records WHERE id='${correctionRec}');
    ${asUser(`SELECT public.review_field_work_pass('${correctionRec}'::uuid,'clear',NULL,v::integer,'fw22-review-race') INTO r;`)} v:=r::text;`);
  const linkRace = attempt(USERS.admin, `${raceClosureSql}
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: null, acres: 0, note: 'race note' }), 'fw22-link-race-note')} INTO r;
      SELECT public.link_field_work_pass_field((r->>'record_id')::uuid,'${X.fieldCorrection}'::uuid,1,'fw22-link-race') INTO r;`)} v:=r::text;`);
  caseResult('22s', 'a pass save, office restore and office note link racing an office acre closure on the field refuse once',
    'each, behind a closure stamped after its transaction start, refuses FIELD_PASS_CHANGED',
    `closure_race=${closureRace.slice(0, 200)}; review_race=${reviewRace.slice(0, 200)}; link_race=${linkRace.slice(0, 200)}`,
    closureRace.includes('FIELD_PASS_CHANGED: The office just closed acres')
      && reviewRace.includes('FIELD_PASS_CHANGED: Acres on this field were just closed')
      && linkRace.includes('FIELD_PASS_CHANGED: Acres on this field were just closed'));
  // 20270418030000: the crew work reader lists each field's active restricted-use questions for its state, so a first
  // pass can answer them (the prompt table itself is admin-read only).
  const crewPromptWork = ok(rpc(FIELD_APP, `public.get_field_job_work('${X.raceClosure}'::uuid)`), 'crew work reader prompts');
  const crewPromptField = crewPromptWork.fields.find((f) => f.field_id === X.fieldRace);
  const crewPromptTable = attempt(FIELD_APP, asUser(`SELECT count(*)::text INTO v FROM public.restricted_use_state_prompts;`));
  // Luna r2 on #3145: the extra-field picker (read in case 8, as the crew) carries the same questions for a new extra.
  const pickerPrompts = extraChoices.find((v) => v.field_id === X.fieldExtraEligible)?.rup_prompts;
  caseResult('22t', 'crew work reader and extra-field picker include the field state restricted-use questions before any pass',
    'a crew read of a job with no pass lists the active prompt for the planned field; the picker lists it for an eligible extra; the crew still cannot read the prompt table directly',
    `prompts=${JSON.stringify(crewPromptField?.rup_prompts)}; picker_prompts=${JSON.stringify(pickerPrompts)}; direct_table=${crewPromptTable.slice(0, 120)}`,
    crewPromptWork.passes.length === 0 && (crewPromptField?.rup_prompts ?? []).some((p) => p.prompt_id === u('9fc') && p.field_key && p.label)
      && (pickerPrompts ?? []).some((p) => p.prompt_id === u('9fc') && p.field_key && p.label)
      && !/^ok\|[1-9]/.test(crewPromptTable));
  // An unplanned extra shows no planned acres on the work reader.
  const extraPlanned = extraCloseState.find((f) => f.field_id === X.fieldExtraEligible)?.planned_acres;
  // A closure cannot exceed the field's planned acres less its sprayed acres.
  const closureCap = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL WHERE id='${correctionRec}';
    ${asUser(`SELECT public.close_field_remaining_acres('${X.correction}'::uuid,'${X.fieldCorrection}'::uuid,
      10,'astra2 cap','fw22-astra2-closure-cap') INTO r;`)} v:='closed';`); // 10 = the field's planned acres (fixture)
  // The mixer screen ignores a closure on a field that is not planned on the job.
  const mixerClosure = attempt(USERS.admin, `${asUser(`SELECT (SELECT acres_left FROM public.get_mixable_jobs() WHERE job_id='${X.correction}') INTO v;`)}
    INSERT INTO public.field_job_acre_closures(job_id,field_id,acres_closed,reason,closed_by) VALUES ('${X.correction}','${X.fieldExtraIneligible}',1,'astra2 unplanned','${USERS.admin}');
    ${asUser(`SELECT v||'|'||(SELECT acres_left FROM public.get_mixable_jobs() WHERE job_id='${X.correction}') INTO v;`)}`);
  // A service added after the first spray still gets its rate frozen.
  const lateService = attempt(USERS.admin, `INSERT INTO public.application_services(id,name,default_rate_per_acre_cents) VALUES ('${u('9f7')}','[UNDO] Late Service',1300);
    DELETE FROM public.field_job_service_rate_snapshots WHERE job_id='${X.correction}';
    UPDATE public.jobs SET application_service_id='${u('9f7')}' WHERE id='${X.correction}';
    PERFORM public._field_work_capture_prices('${X.correction}'::uuid,current_date,'first_spray');
    v:=(SELECT field_price_captured_on IS NOT NULL FROM public.jobs WHERE id='${X.correction}')::text||':'||
      COALESCE((SELECT rate_per_acre_cents||':'||captured_on FROM public.field_job_service_rate_snapshots WHERE job_id='${X.correction}'),'none')||':'||
      (SELECT field_price_captured_on FROM public.jobs WHERE id='${X.correction}');`);
  // LOW: a start time not in ISO form is refused (the old check let a US date through).
  const usDate = attempt(USERS.admin, `${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 0, at: '11/20/2026 09:00-06:00' }), 'fw22-astra2-us-date')} INTO r;`)} v:='saved';`);
  const mixerParts = mixerClosure.startsWith('ok|') ? mixerClosure.slice(3).split('|') : [];
  const lateParts = lateService.startsWith('ok|') ? lateService.slice(3).split(':') : [];
  caseResult('9c', 'Astra r2 fixes: per-acre load units, gauge rig, planned-to-extra payer, kept review reset, carry-only tank stamp, filed volume and weather, closed blockers, extra planned acres, closure cap, mixer closures, late service rate, ISO start time',
    'a gal/ac load input is refused and gal saves; a gauge from another rig is refused and from the load rig saves; a planned zero-acre pass moved off the plan files under the field payer; changing the applicator clears a kept review; the carry source tank is stamped as worked; the legal row has gallons = acres x rate and both weather sources; a closed job lists no close blockers; an unplanned extra shows 0 planned acres; closing all planned acres after 2 sprayed is refused; a closure on an unplanned field leaves mixer acres unchanged; a late service gets a frozen rate dated to the first spray; a US-format start time is refused',
    `per_acre_unit=${perAcreUnit.slice(0, 160)}; per_acre_control=${perAcreControl.slice(0, 160)}; gauge_other_rig=${gaugeOtherRig.slice(0, 160)}; gauge_same_rig=${gaugeSameRig.slice(0, 160)}; planned_to_extra=${plannedToExtra.slice(0, 200)}; kept_reset=${keptReset.slice(0, 160)}; upstream_stamp=${upstreamStamp.slice(0, 160)}; filed_volume=${filedVolume}; closed_blockers=${closedBlockers.slice(0, 160)}; extra_planned=${extraPlanned}; closure_cap=${closureCap.slice(0, 160)}; mixer_closure=${mixerClosure.slice(0, 160)}; late_service=${lateService.slice(0, 200)}; us_date=${usDate.slice(0, 160)}`,
    perAcreUnit.includes('FIELD_LOAD_INPUT_UNIT_TOTAL') && perAcreControl.startsWith('ok|')
      && gaugeOtherRig.includes('FIELD_PASS_RIG_MISMATCH') && gaugeSameRig === 'ok|saved'
      && /^ok\|true:([0-9a-f-]{36})\|\1$/.test(plannedToExtra) && !plannedToExtra.includes(`true:${X.customer}|`)
      && keptReset === 'ok|cleared' && upstreamStamp === 'ok|true' && filedVolume === 'true:gal:true'
      && closedBlockers === 'ok|0' && Number(extraPlanned) === 0 && closureCap.includes('FIELD_WORK_CLOSURE_TOO_LARGE')
      && mixerParts.length === 2 && mixerParts[0] === mixerParts[1] && Number(mixerParts[0]) > 0
      && lateParts[0] === 'true' && lateParts[1] === '1300' && lateParts[2] === lateParts[3]
      && usDate.includes('FIELD_PASS_TIME_INVALID'));

  // Sol r15 fixes (Mason "Fix both"; all rolled back). HIGH 3: a late paper pass keeps the rate it was sprayed at.
  const lateRate = attempt(USERS.admin, `UPDATE public.jobs SET carrier_rate_gpa=8 WHERE id='${X.correction}';
    ${asUser(`SELECT ${savePass(X.correction, { ...passPayload({ field: X.fieldCorrection, acres: 0.1, segments: [saveSegment(X.loadCorrection, 0.1)] }), carrier_rate_gpa: 10 }, 'fw22-sol15-late-rate')} INTO r;`)}
    v:=(SELECT (carrier_rate_gpa=10)::text FROM public.job_applied_records WHERE id=(r->>'record_id')::uuid);`);
  // MED: a pass saved with a zero rate takes the job's rate when re-saved.
  const zeroRepair = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=0,review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL WHERE id='${correctionRec}';
    UPDATE public.jobs SET carrier_rate_gpa=5 WHERE id='${X.correction}';
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 2, segments: [saveSegment(X.loadCorrection, 2, correctionSprayed)] }),
      'fw22-sol15-zero-repair', correctionRec, `(SELECT entry_version FROM public.job_applied_records WHERE id='${correctionRec}')`)} INTO r;`)}
    v:=(SELECT carrier_rate_gpa::text FROM public.job_applied_records WHERE id='${correctionRec}');`);
  // HIGH 4: once closed job Clean took carry from the correction tank, adding to that tank is refused; without the link it adds.
  const addAfterFiled = (link) => attempt(USERS.admin, `${link ? carryFromCorrection : ''}
    ${asUser(`SELECT public.add_to_field_load('${X.loadCorrection}'::uuid,'${revision(X.loadCorrection)}'::uuid,${q(JSON.stringify([c(X.productY, 1, 'gal', X.correction)]))}::jsonb,'fw22-sol15-add-filed') INTO r;`)} v:='added';`);
  const addFiledRefused = addAfterFiled(true);
  const addFiledControl = addAfterFiled(false);
  // MED: a per-acre unit hidden by an invisible character is still refused.
  const hiddenPerAcre = unitCorrection('gal p​er acre');
  caseResult('9d', 'Sol r15 fixes: late pass keeps its own rate, zero rate repaired on re-save, no addition to a tank a closed job took carry from, hidden per-acre unit',
    'a pass sent with 10 gal/ac files 10 while the job says 8; a zero-rate pass re-saved takes the job rate 5; an addition to the correction tank is refused once closed Clean took its carry and accepted without the link; gal p<zero-width>er acre is refused',
    `late_rate=${lateRate.slice(0, 160)}; zero_repair=${zeroRepair.slice(0, 160)}; add_filed=${addFiledRefused.slice(0, 200)}; add_control=${addFiledControl.slice(0, 160)}; hidden_per_acre=${hiddenPerAcre.slice(0, 160)}`,
    lateRate === 'ok|true' && /^ok\|5(\.0+)?$/.test(zeroRepair) && addFiledRefused.includes('FIELD_LOAD_ADD_BLOCKED')
      && addFiledControl.includes('FIELD_LOAD_ADD_BLOCKED') && hiddenPerAcre.includes('FIELD_LOAD_INPUT_UNIT_TOTAL'));
  // Sol r16 HIGH 1: a crew sent to one field of a split job (not the job's applicator) writes only that field, only
  // while the assignment is open, and marks the job ready only when every planned field was theirs (all rolled back).
  const splitDispatch = (status, both = false) => `INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${X.correction}','${X.fieldExtraIneligible}',15,9);
    DELETE FROM public.job_location_dispatches WHERE job_id='${X.correction}';
    INSERT INTO public.job_location_dispatches(job_field_id,job_id,applicator_id,dispatch_status)
      SELECT jf.id,jf.job_id,'${X.applicator2}','${status}' FROM public.job_fields jf
       WHERE jf.job_id='${X.correction}' AND jf.field_id IN ('${X.fieldCorrection}'${both ? `,'${X.fieldExtraIneligible}'` : ''});`;
  const crewSave = (status, field, key) => attempt(X.applicator2, `${splitDispatch(status)}
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field, acres: 0, applicator: X.applicator2 }), key)} INTO r;`)} v:='saved';`);
  const crewOtherField = crewSave('dispatched', X.fieldExtraIneligible, 'fw22-sol16-other-field');
  const crewOwnField = crewSave('dispatched', X.fieldCorrection, 'fw22-sol16-own-field');
  const crewFinished = crewSave('completed', X.fieldCorrection, 'fw22-sol16-finished');
  const crewDone = (both) => attempt(X.applicator2, `${splitDispatch('dispatched', both)}
    ${asUser(`SELECT public.set_field_job_done('${X.correction}'::uuid,true,'fw22-sol16-done-${both}') INTO r;`)} v:='done';`);
  const crewDonePartial = crewDone(false);
  const crewDoneAll = crewDone(true);
  caseResult('9e', 'Sol r16 fix: a split-job crew writes only its own open fields and marks ready only when every field was theirs',
    'a crew dispatched to one field is refused on the other planned field and saves on its own; a finished assignment cannot save; Job done is refused while another field is not theirs and accepted when every field is',
    `other_field=${crewOtherField.slice(0, 160)}; own_field=${crewOwnField.slice(0, 160)}; finished=${crewFinished.slice(0, 160)}; done_partial=${crewDonePartial.slice(0, 160)}; done_all=${crewDoneAll.slice(0, 160)}; late_dup_flag=${lateDupFlag}; late_dup_close=${lateDupClose.slice(0, 120)}`,
    crewOtherField.includes('FIELD_WORK_FIELD_SCOPE') && crewOwnField === 'ok|saved' && crewFinished.includes('FIELD_WORK_SCOPE_EXPIRED')
      && crewDonePartial.includes('FIELD_WORK_DONE_SCOPE') && crewDoneAll === 'ok|done');
  // Astra r3 fixes (all rolled back). #6: the office can name the applicator who really sprayed, even if since deactivated.
  const inactiveApplicator = attempt(USERS.admin, `UPDATE public.profiles SET is_active=false WHERE id='${X.applicator2}';
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 0, applicator: X.applicator2 }), 'fw22-astra3-inactive-app')} INTO r;`)} v:='saved';`);
  // #8: re-saving a kept pass whose rate was missing stores the job rate and clears the kept review.
  const rateRepairReview = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL,review_decision='kept',review_by='${USERS.admin}',review_at=now(),review_reason='astra3' WHERE id='${correctionRec}';
    UPDATE public.jobs SET carrier_rate_gpa=5 WHERE id='${X.correction}';
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 2, segments: [saveSegment(X.loadCorrection, 2, correctionSprayed)] }),
      'fw22-astra3-rate-review', correctionRec, `(SELECT entry_version FROM public.job_applied_records WHERE id='${correctionRec}')`)} INTO r;`)}
    v:=(SELECT carrier_rate_gpa::text||':'||COALESCE(review_decision,'cleared') FROM public.job_applied_records WHERE id='${correctionRec}');`);
  // #9: a zero amount in a correction freezes no price; a positive amount does.
  const zeroPrice = (amount) => attempt(USERS.admin, `DELETE FROM public.field_job_price_snapshots WHERE job_id='${X.correction}' AND product_id='${X.productY}';
    PERFORM public.correct_field_load('${X.loadCorrection}'::uuid,'${revision(X.loadCorrection)}'::uuid,'astra3 zero',
      ${q(JSON.stringify([c(X.productX, 3, 'gal', X.correction), c(X.productY, amount, 'gal', X.correction)]))}::jsonb,'fw22-astra3-zero-${amount}');
    v:=(SELECT count(*) FROM public.field_job_price_snapshots WHERE job_id='${X.correction}' AND product_id='${X.productY}')::text;`);
  const zeroPriceSnap = zeroPrice(0);
  const zeroPriceControl = zeroPrice(1);
  // #7: with two planned fields (10 + 15) and all 10 on the first closed, the mixer still shows the 15 the second needs.
  // The correction pass (2 acres on the first field, removed in case 5) is restored, so the old whole-job sum shows 13.
  const mixerFieldWise = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL WHERE id='${correctionRec}';
    UPDATE public.jobs SET total_acres=NULL WHERE id='${X.correction}';
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${X.correction}','${X.fieldExtraIneligible}',15,9);
    INSERT INTO public.field_job_acre_closures(job_id,field_id,acres_closed,reason,closed_by) VALUES ('${X.correction}','${X.fieldCorrection}',10,'astra3 all closed','${USERS.admin}');
    ${asUser(`SELECT (SELECT acres_left FROM public.get_mixable_jobs() WHERE job_id='${X.correction}')::text INTO v;`)}`);
  // #12/#13: a field that left the plan keeps its reported acres closable, and a retried closure returns its receipt
  // after the field's only pass was removed.
  const leftPlanClosure = attempt(USERS.admin, `INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${X.correction}','${X.fieldExtraIneligible}',15,9);
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldExtraIneligible, acres: 0, left: 5 }), 'fw22-astra3-left-plan')} INTO r2;`)}
    DELETE FROM public.job_fields WHERE job_id='${X.correction}' AND field_id='${X.fieldExtraIneligible}'; SET CONSTRAINTS ALL IMMEDIATE;
    ${asUser(`SELECT public.close_field_remaining_acres('${X.correction}'::uuid,'${X.fieldExtraIneligible}'::uuid,5,'astra3 left plan','fw22-astra3-closure') INTO r;`)}
    PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision='removed',review_by='${USERS.admin}',review_at=now(),review_reason='astra3' WHERE id=(r2->>'record_id')::uuid;
    ${asUser(`SELECT public.close_field_remaining_acres('${X.correction}'::uuid,'${X.fieldExtraIneligible}'::uuid,5,'astra3 left plan','fw22-astra3-closure') INTO r3;`)}
    v:=((r->>'closure_id')=(r3->>'closure_id'))::text;`);
  // #15 / Luna r17 HIGH 1: a same-day pair the office kept both of is not flagged and does not block close; keeping only
  // the other pass leaves the new one flagged.
  const reviewedPair = (keepBoth) => attempt(USERS.admin, `${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 0.1, segments: [saveSegment(X.loadCorrection, 0.1)] }), 'fw22-astra3-pair')} INTO r;`)}
    PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision='kept',review_by='${USERS.admin}',review_at=now(),review_reason='astra3 pair' WHERE id='${correctionRec}'${keepBoth ? " OR id=(r->>'record_id')::uuid" : ''};
    ${asUser(`SELECT public.get_field_job_work('${X.correction}'::uuid) INTO r2;`)}
    v:=(SELECT p->>'duplicate' FROM jsonb_array_elements(r2->'passes') p WHERE p->>'record_id'=r->>'record_id')||'|'||
      (r2->'close_blockers' ? 'A pass may duplicate another on the same field and date: keep or remove it first.')::text;`);
  const pairReviewed = reviewedPair(true);
  const pairLate = reviewedPair(false);
  // #16: a legacy (non-batch) job's field row must still name its field.
  const legacyField = (field) => attempt(USERS.admin, `INSERT INTO public.job_applied_records(id,job_id,applicator_id,application_date,applied_acres,created_by)
      VALUES ('${u('9f9')}','${u('ef')}','${FIELD_APP}',current_date,1,'${USERS.admin}');
    INSERT INTO public.job_applied_record_fields(application_record_id,field_id,applied_acres,extra_field_note)
      VALUES ('${u('9f9')}',${field ? `'${field}'` : 'NULL'},1,'astra3'); v:='inserted';`);
  const legacyNullField = legacyField(null);
  const legacyFieldControl = legacyField(X.fieldA);
  // #3: a planned field's job-specific share makes its customer a job payer for extra-field eligibility.
  const jobShareEligible = attempt(USERS.admin, `v:=public._field_work_extra_eligible('${X.correction}'::uuid,'${X.fieldExtraIneligible}'::uuid,'2026-11-20'::date)::text;
    INSERT INTO public.job_field_shares(job_id,field_id,customer_id,split_pct,is_primary) VALUES ('${X.correction}','${X.fieldCorrection}','${X.otherCustomer}',100,true);
    v:=v||'|'||public._field_work_extra_eligible('${X.correction}'::uuid,'${X.fieldExtraIneligible}'::uuid,'2026-11-20'::date)::text;`);
  // #5: once the only pass that sprayed the downstream tank of closed job Clean is removed, correcting its source is allowed.
  const carryUnsprayedCorrection = attempt(USERS.admin, `${carryFromCorrection}
    PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET review_decision='removed',review_by='${USERS.admin}',review_at=now(),review_reason='astra3' WHERE job_id='${X.clean}';
    v:=((public.correct_field_load('${X.loadCorrection}'::uuid,'${revision(X.loadCorrection)}'::uuid,'no filed dose',${q(JSON.stringify([c(X.productX, 3, 'gal', X.correction)]))}::jsonb,'fw22-astra3-carry-unsprayed')) IS NOT NULL)::text;`);
  caseResult('9f', 'Astra r3 fixes: inactive applicator on office entry, rate repair clears review, zero input freezes no price, field-wise mixer acres, closure on a field off the plan and its retry, reviewed pair, legacy field row, job shares as payers, unfiled carry',
    'office names a deactivated applicator; a kept pass with no rate re-saved stores 5 and clears the review; a zero input makes no price snapshot and 1 does; mixer shows 15 left; a field off the plan closes and its retry returns the same closure; a pair with both kept is not flagged while one with only the other kept is; a legacy field row cannot drop its field; a job share makes the other farm a payer; a source with no filed downstream dose corrects',
    `inactive_app=${inactiveApplicator.slice(0, 160)}; rate_review=${rateRepairReview.slice(0, 160)}; zero_price=${zeroPriceSnap.slice(0, 160)}; zero_control=${zeroPriceControl.slice(0, 160)}; mixer=${mixerFieldWise.slice(0, 160)}; left_plan=${leftPlanClosure.slice(0, 200)}; pair_reviewed=${pairReviewed.slice(0, 160)}; pair_late=${pairLate.slice(0, 160)}; legacy_null=${legacyNullField.slice(0, 160)}; legacy_control=${legacyFieldControl.slice(0, 160)}; job_share=${jobShareEligible.slice(0, 160)}; carry_unfiled=${carryUnsprayedCorrection.slice(0, 200)}`,
    inactiveApplicator === 'ok|saved' && /^ok\|5(\.0+)?:cleared$/.test(rateRepairReview) && zeroPriceSnap === 'ok|0' && zeroPriceControl === 'ok|1'
      && /^ok\|15(\.0+)?$/.test(mixerFieldWise) && leftPlanClosure === 'ok|true' && pairReviewed === 'ok|false|false' && pairLate === 'ok|true|true'
      && legacyNullField.includes('FIELD_WORK_FIELD_REQUIRED') && legacyFieldControl === 'ok|inserted' && jobShareEligible === 'ok|false|true' && carryUnsprayedCorrection === 'ok|true');
  // Taha review fixes (all rolled back). MED 1 (Mason "Up to 5%"): sprayed plus leftover at 104% of the tank closes; 106% does not.
  const tolerance = (pct) => attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL WHERE id='${correctionRec}';
    UPDATE public.field_loads l SET leftover_gallons=(l.finished_gallons+l.carried_in_gallons)
      -COALESCE((SELECT sum(s.applied_acres*r.carrier_rate_gpa) FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
        JOIN public.job_applied_records r ON r.id=f.application_record_id WHERE s.load_id=l.id AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres>0),0)/${pct}
     WHERE l.id='${X.loadCorrection}';
    v:=public._field_work_load_overdrawn('${X.correction}'::uuid)::text;`);
  const tolerance104 = tolerance('1.09'); // sprayed at 109% of gallons used: not a mismatch
  const tolerance106 = tolerance('1.11'); // 111%: a mismatch
  // MED 2: a top-up before any pass sprayed the tank does not block close; one after a pass sprayed it does.
  const topUp = (removeFirst) => attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL WHERE id='${correctionRec}';
        ${removeFirst ? `UPDATE public.job_applied_records SET review_decision='removed',review_by='${USERS.admin}',review_at=now(),review_reason='taha med2' WHERE job_id='${X.correction}';` : ''}
    ${asUser(`SELECT public.add_to_field_load('${X.loadCorrection}'::uuid,'${revision(X.loadCorrection)}'::uuid,${q(JSON.stringify([c(X.productY, 1, 'gal', X.correction)]))}::jsonb,'fw22-taha-topup-${removeFirst}') INTO r;`)}
    v:=public._field_work_load_has_add('${X.loadCorrection}'::uuid)::text;`);
  const topUpBeforeSpray = topUp(true);
  const topUpAfterSpray = topUp(false);
  // LOW 3: a customer-supplied input with no stock-unit conversion does not block close; a stocked one does.
  const customerUnit = (supplied) => attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL WHERE id='${correctionRec}';
    INSERT INTO public.vendors(id,name) VALUES ('${u('9fa')}','[UNDO] Taha Vendor');
    UPDATE public.field_load_inputs i SET stock_amount=NULL,conversion_missing=true,source_customer_supplied=${supplied},source_vendor_id='${u('9fa')}'
     FROM public.field_loads l WHERE l.id='${X.loadCorrection}' AND i.revision_id=l.current_revision_id;
    ${asUser(`SELECT public.get_field_job_work('${X.correction}'::uuid) INTO r;`)}
    v:=(r->'close_blockers' ? 'A load holds a product with no stock-unit conversion, so no stock was taken: correct that load first.')::text;`);
  const customerUnitSupplied = customerUnit(true);
  const customerUnitStocked = customerUnit(false);
  // Security review: a crew member who neither confirmed the load nor holds its job cannot correct it; the job's applicator can.
  const crewCorrect = (actor) => attempt(actor, `UPDATE public.field_loads SET work_ever_linked_at=NULL WHERE id='${X.loadCorrection}';
    ${asUser(`SELECT public.correct_field_load('${X.loadCorrection}'::uuid,'${revision(X.loadCorrection)}'::uuid,'crew scope',${q(JSON.stringify([c(X.productX, 3, 'gal', X.correction)]))}::jsonb,'fw22-crew-correct-${actor}') INTO r;`)} v:='corrected';`);
  // Mason 2026-12-06 ("Spray-day price"): a snapshot uses the catalog in force on the spray day, not a later change.
  // (cost_history is the governed pricing path's change log; a change made today leaves yesterday's spray at the old price.)
  const sprayDayPrice = attempt(USERS.admin, `INSERT INTO public.cost_history(product_id,changed_by,change_source,old_tier2_price,new_tier2_price,changed_at)
      VALUES ('${X.productX}','${USERS.admin}','product_page',23.45,99.99,now());
    v:=public._field_work_price_cents((SELECT tier2_price FROM public._field_work_price_on('${X.productX}',(now() AT TIME ZONE 'America/Chicago')::date-1)))::text
      ||'|'||public._field_work_price_cents((SELECT tier2_price FROM public._field_work_price_on('${X.productX}',(now() AT TIME ZONE 'America/Chicago')::date)))::text;`);
  // _field_work_price_on counts Central business days; current_date (UTC) made this fail every evening after 18:00 Central.
  assert.ok(sprayDayPrice === 'ok|2345|9999', `spray_day_price=${sprayDayPrice}`);
  // Mason 2026-12-06: a retry after the shared 24-hour receipt is gone returns the same pass, not a second one.
  const lateRetry = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL WHERE id='${correctionRec}';
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 0.1, segments: [saveSegment(X.loadCorrection, 0.1)] }), 'fw22-late-retry')} INTO r;`)}
    n:=(SELECT count(*) FROM public.job_applied_records WHERE job_id='${X.correction}');
    DELETE FROM public.idempotency_keys WHERE idempotency_key='fw22-late-retry';
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 0.1, segments: [saveSegment(X.loadCorrection, 0.1)] }), 'fw22-late-retry')} INTO r2;`)}
    v:=((r->>'record_id')=(r2->>'record_id'))::text||'|'||((SELECT count(*) FROM public.job_applied_records WHERE job_id='${X.correction}')=n)::text;`);
  assert.ok(lateRetry === 'ok|true|true', `late_retry=${lateRetry.slice(0, 300)}`);
  // Mason 2026-12-06: an active applicator with no assignment on the job still sees it in the mixer list.
  const mixerUnassigned = attempt(X.applicator2, `${asUser(`SELECT EXISTS(SELECT 1 FROM public.get_mixable_jobs() WHERE job_id='${X.correction}')::text INTO v;`)}`);
  assert.ok(mixerUnassigned === 'ok|true', `mixer_unassigned=${mixerUnassigned.slice(0, 300)}`);
  // Astra r4 #18: marking done keeps its own receipt, so a retry after the 24-hour receipt is gone replays the same answer.
  const doneLateRetry = attempt(FIELD_APP, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL WHERE id='${correctionRec}';
    ${asUser(`SELECT public.set_field_job_done('${X.correction}'::uuid,true,'fw22-done-late-retry') INTO r;`)}
    DELETE FROM public.idempotency_keys WHERE idempotency_key='fw22-done-late-retry';
    ${asUser(`SELECT public.set_field_job_done('${X.correction}'::uuid,true,'fw22-done-late-retry') INTO r2;`)}
    v:=(r=r2)::text||'|'||(SELECT count(*) FROM public.field_work_pass_receipts WHERE idempotency_key='fw22-done-late-retry' AND operation='set_field_job_done')::text;`);
  assert.ok(doneLateRetry === 'ok|true|1', `done_late_retry=${doneLateRetry.slice(0, 300)}`);
  // Astra r4 #7: proof acres follow the payer split in force on the pass's spray date. A split from 2026-01-01 names
  // the third customer: a pass sprayed after it is theirs; the same pass dated before it stays the job customer's.
  const payerOnDate = (backdate) => attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.correction}',true);
    UPDATE public.job_applied_records SET review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL WHERE id='${correctionRec}';
    ${backdate ? `UPDATE public.job_applied_records SET spray_date='2025-12-31',application_date='2025-12-31',
      start_at='2025-12-31 15:00:00+00',end_at='2025-12-31 16:00:00+00' WHERE job_id='${X.correction}';` : ''}
    r:=public._set_field_billing_split_20270303('${X.fieldCorrection}'::uuid,'2026-01-01'::date,
      ${q(JSON.stringify([{ customer_id: X.thirdCustomer, product_share_micro_pct: 100000000, application_share_micro_pct: 100000000 }]))}::jsonb,NULL,'payer date probe','${USERS.admin}'::uuid,true);
    ${asUser(`SELECT jsonb_build_array(public.get_job_proof_data('${X.correction}'::uuid,'${X.thirdCustomer}'::uuid),
      public.get_job_proof_data('${X.correction}'::uuid,'${X.customer}'::uuid)) INTO r;`)}
    v:=(SELECT string_agg(COALESCE((SELECT (f->>'acres')::numeric>0 FROM jsonb_array_elements(p->'fields') f WHERE f->>'field_id'='${X.fieldCorrection}')::text,'absent'),'|' ORDER BY o)
          FROM jsonb_array_elements(r) WITH ORDINALITY x(p,o));`);
  const payerAfterSplit = payerOnDate(false);
  const payerBeforeSplit = payerOnDate(true);
  assert.ok(payerAfterSplit === 'ok|true|absent' && payerBeforeSplit === 'ok|absent|true',
    `payer_after=${payerAfterSplit.slice(0, 300)}; payer_before=${payerBeforeSplit.slice(0, 300)}`);
  const crewCorrectOther = crewCorrect(X.applicator2);
  const crewCorrectOwn = crewCorrect(FIELD_APP);
  caseResult('9g', 'Taha review fixes: 5% overdraw tolerance, a pre-spray top-up does not block close, a customer-supplied input needs no stock unit, crew correction scope',
    'a tank at 104% is not overdrawn and at 106% is; a top-up after the only pass was removed is not a mid-tank add, one after an active pass sprayed is; a customer-supplied unconverted input shows no stock-unit blocker and a stocked one does',
    `crew_other=${crewCorrectOther.slice(0, 160)}; crew_own=${crewCorrectOwn.slice(0, 160)}; tol104=${tolerance104.slice(0, 160)}; tol106=${tolerance106.slice(0, 160)}; topup_before=${topUpBeforeSpray.slice(0, 200)}; topup_after=${topUpAfterSpray.slice(0, 200)}; customer=${customerUnitSupplied.slice(0, 160)}; stocked=${customerUnitStocked.slice(0, 160)}`,
    crewCorrectOther.includes('FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE') && crewCorrectOwn === 'ok|corrected' && tolerance104 === 'ok|false' && tolerance106 === 'ok|true' && topUpBeforeSpray.includes('FIELD_LOAD_ADD_BLOCKED') && topUpAfterSpray.includes('FIELD_LOAD_ADD_BLOCKED')
      && customerUnitSupplied === 'ok|false' && customerUnitStocked === 'ok|true');
  const cleanRecordData = scalar(`SELECT count(*)||':'||max((product_data->0->>'epa_registration'))||':'||max(job_applied_record_id::text) FROM public.application_records WHERE source_id='${X.clean}' AND source_type='job';`);
  const legalRup = scalar(`SELECT rup_values::text FROM public.application_records WHERE job_applied_record_id='${cleanPass.result.record_id}';`);
  const closedSprayReader = ok(rpc(USERS.admin,
    `public.get_field_spray_record('${X.clean}'::uuid,'${X.fieldClean}'::uuid)`), 'closed spray record');
  const closedSpray = closedSprayReader[0];
  // Codex App P2: a 1 gal load over 10 acres against a qt/ac recipe prints 0.4 qt/ac; an unconvertible unit says gal/ac (rolled back).
  const unitProbe = (rateUnit) => attempt(USERS.admin, `UPDATE public.field_load_inputs SET rate_unit=${q(rateUnit)} WHERE load_id='${X.loadClean}';
    v:=(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)->0)::text;`);
  const unitRow = (raw) => (raw.startsWith('ok|') ? JSON.parse(raw.slice(3)) : raw);
  const qtRate = unitRow(unitProbe('qt/ac'));
  const lbRate = unitRow(unitProbe('lb/ac'));
  const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-9;
  // Sol r7 HIGH 3: a later job carrier-rate edit does not change the filed dose (pass keeps 1 gal/ac; rolled back).
  const carrierEdit = unitRow(attempt(USERS.admin, `
    UPDATE public.jobs SET carrier_rate_gpa=2 WHERE id='${X.clean}';
    v:=(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)->0)::text;`));
  // Codex App P2 and Sol r13: a pass saved with no carrier rate stays undosed (no recipe guess) after the office fills in the job's rate (rolled back).
  const nullCarrier = attempt(USERS.admin, `PERFORM set_config('crx.field_work_entry','${X.clean}',true);
    UPDATE public.job_applied_records SET carrier_rate_gpa=NULL WHERE id='${cleanPass.result.record_id}';
    UPDATE public.jobs SET carrier_rate_gpa=2 WHERE id='${X.clean}';
    v:=COALESCE(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)->0->>'rate_per_acre','NULL')||'|'||
      (SELECT rate_per_acre::text FROM public.field_load_inputs WHERE load_id='${X.loadClean}' AND product_id='${X.productX}' LIMIT 1);`);
  // Sol r7 HIGH 2: 5 gal carried in from a 10 gal tank holding 1 gal of X is filed too: 1 gal fresh + 0.5 gal carried
  // over (10+5)/1 = 15 acres, so a 10-acre pass files 0.6667 + 0.3333 = 1 gal of X (rolled back).
  const carriedSum = attempt(USERS.admin, `
    UPDATE public.field_loads SET carried_in_from_load_id='${X.loadExtras}',carried_in_gallons=5 WHERE id='${X.loadClean}';
    v:=(SELECT round(sum((e->>'quantity')::numeric),6)::text FROM jsonb_array_elements(
      public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)) e WHERE e->>'product_id'='${X.productX}');`);
  // Codex App P2: a catalog EPA change after the job kept its number does not reach the legal record (rolled back).
  const keptEpa = attempt(USERS.admin, `UPDATE public.products SET epa_registration='123456-99999' WHERE id='${X.productX}';
    v:=COALESCE((SELECT epa_registration FROM public.job_product_epa WHERE job_id='${X.clean}' AND product_id='${X.productX}'),'none')
      ||':'||(public._field_work_pass_products('${cleanPass.result.record_id}'::uuid)->0->>'epa_registration');`);
  // Codex App P2: the existing logbook and dashboard readers use the flat weather keys.
  const storedLegalSnapshots = scalar(`SELECT (crew_members->0->>'member_name')||':'||(weather_conditions->'start'->>'temperature_f')
    ||':'||(weather_conditions->>'temperature')||':'||(weather_conditions->>'wind_speed')||':'||(weather_conditions->>'humidity')
    FROM public.application_records WHERE job_applied_record_id='${cleanPass.result.record_id}';`);
  // Sol r7 MED: the legal row keeps the applicator name snapshot like the legacy writer.
  const applicatorSnapshot = scalar(`SELECT (ar.applicator_name IS NOT NULL AND ar.applicator_name=pr.full_name)::text FROM public.application_records ar
    JOIN public.job_applied_records r ON r.id=ar.job_applied_record_id JOIN public.profiles pr ON pr.id=r.applicator_id
    WHERE ar.job_applied_record_id='${cleanPass.result.record_id}';`);
  const proofAtClose = ok(rpc(USERS.admin, `public.get_job_proof_data('${X.clean}'::uuid,'${X.customer}'::uuid)`), 'customer batch proof');
  caseResult(9, 'close blockers and clean legal close',
    'missing field and positive acres without segments block; the open work reader returns the pass weather and crew; clean close stores crew and weather (start/end plus the flat keys the logbook reads) on its legal row and the closed spray reader returns both; a 1 gal load over 10 acres prints 0.4 qt/ac against a qt/ac recipe and 0.1 gal/ac when the recipe unit cannot convert; a catalog EPA change after the job kept EPA-X still writes EPA-X; a later job carrier-rate edit leaves the filed 0.1 gal/ac; 5 gal carried in from a tank with 1 gal of X files 1 gal of X in total; proof records 10 acres',
    `source_split_dose=${sourceSplitDose}; unconverted_fallback=${unconvertedFallback}; shared_line_dose=${sharedLineDose}; ticket_after_close=${ticketAfterClose}; late_recipe_price=${lateRecipePrice}; carried_price=${carriedPrice}; carry_chain=${carryChain}; ticket_close=${ticketClose}; mixed_dose=${mixedDose}; filed_ticket_cancel=${filedTicketCancel}; carried_unconverted=${carriedUnconverted}; no_dose=${noDose}; carried_no_rate=${carriedNoRate}; resave_fill=${resaveFill}; null_carrier=${nullCarrier}; work_reader_weather=${JSON.stringify(cleanWorkPass?.start_weather)}; work_reader_crew=${JSON.stringify(cleanWorkPass?.crew_member_ids)}; missing=${noPass}; segment=${segmentBlock}; no_field=${missingPassField}; leftover=${leftoverBlock}; pass=${noSegmentPass.raw}; clean=${cleanClose}; record=${cleanRecordData}; rup=${legalRup}; stored_crew_weather=${storedLegalSnapshots}; qt_rate=${JSON.stringify(qtRate)}; lb_rate=${JSON.stringify(lbRate)}; kept_epa=${keptEpa}; carrier_edit=${JSON.stringify(carrierEdit)}; carried_sum=${carriedSum}; applicator_snapshot=${applicatorSnapshot}; reader_crew=${JSON.stringify(closedSpray?.crew_members)}; reader_weather=${JSON.stringify(closedSpray?.weather_conditions)}; proof_fields=${JSON.stringify(proofAtClose.fields)}`,
    noPass.includes('FIELD_JOB_CLOSE_MISSING_FIELD') && segmentBlock.includes('FIELD_JOB_CLOSE_SEGMENTS_REQUIRED')
      && missingPassField.includes('FIELD_PASS_FIELD_REQUIRED') && leftoverBlock.includes('FIELD_JOB_CLOSE_LEFTOVER_REQUIRED')
      && noSegmentPass.raw.startsWith('ok|') && cleanClose.startsWith('ok|') && cleanRecordData.startsWith(`1:EPA-X:${cleanPass.result.record_id}`)
      && legalRup.includes('fw22_wind') && !legalRup.includes('phone-sent') && storedLegalSnapshots === '[UNDO] Work Crew Member:68:68:5:50'
      && near(qtRate?.rate_per_acre, 0.4) && qtRate?.rate_unit === 'qt/ac' && near(qtRate?.quantity, 1) && qtRate?.unit === 'gal'
      && near(lbRate?.rate_per_acre, 0.1) && lbRate?.rate_unit === 'gal/ac' && near(lbRate?.quantity, 1)
      && keptEpa === 'ok|EPA-X:EPA-X'
      && near(carrierEdit?.rate_per_acre, 0.1) && near(carrierEdit?.quantity, 1)
      && nullCarrier.startsWith('ok|NULL|')
      && /^ok\|1(\.0+)?$/.test(resaveFill) && sourceSplitDose.startsWith('ok|NULL:NULL:') && unconvertedFallback === 'ok|NULL' && sharedLineDose === 'ok|NULL:NULL' && ticketAfterClose.includes('BATCH_JOB_CLOSED') && lateRecipePrice === 'ok|true:load_add' && carriedPrice === 'ok|load_add' && carryChain.startsWith('ok|') && new Set(carryChain.slice(3).split(':')).size === 1 && ticketClose.includes('FIELD_JOB_CLOSE_TICKET_FILED') && mixedDose === 'ok|1:NULL' && filedTicketCancel === 'JOB_HAS_FILED_BLEND_TICKET|JOB_HAS_FILED_BLEND_TICKET' && carriedUnconverted.includes('FIELD_JOB_CLOSE_CARRIED_UNIT') && noDose.includes('FIELD_JOB_CLOSE_MEASURED_DOSE_REQUIRED') && carriedNoRate.includes('FIELD_JOB_CLOSE_CARRIER_RATE_REQUIRED') && carriedSum === 'ok|1.000000' && applicatorSnapshot === 'true'
      && closedSpray?.crew_members?.some((crew) => crew.member_name === '[UNDO] Work Crew Member')
      && closedSpray?.weather_conditions?.start?.temperature_f === 68
      && proofAtClose.fields.some((f) => f.field_id === X.fieldClean && f.acres === 10)
      && cleanWorkPass?.start_weather?.temp_f === 68 && cleanWorkPass?.start_weather?.source === 'manual'
      && JSON.stringify(cleanWorkPass?.crew_member_ids) === JSON.stringify([X.crewMember]));

  // 10. S20 reported acres: missing, zero, and explicitly closed are distinct.
  const closureLoad = rpc(USERS.admin, `public.confirm_field_load('${X.loadClosure}'::uuid,'${X.vehicle}'::uuid,'[UNDO] Applicator',10,0,NULL,NULL,ARRAY['${X.closure}'::uuid],${q(JSON.stringify([c(X.productX,1,'gal',X.closure)]))}::jsonb,'confirm-closure')`, { commit: true });
  assert.ok(closureLoad.startsWith('ok|'), closureLoad);
  const closurePass = createOnePass(X.closure, X.loadClosure, X.fieldClosure, 69, 'fw22-closure-pass', FIELD_APP, { left: 5 });
  const latestClosurePass = createPass(X.closure, X.fieldClosure, 0, [], 'fw22-closure-latest-pass', FIELD_APP, { left: 2, at: DATE2 });
  const missingClosure = refuseRpc(USERS.admin, `public.close_field_job('${X.closure}'::uuid,'fw22-closure-missing')`, 'FIELD_JOB_CLOSE_MISSING_FIELD');
  const zeroClosure = rpc(USERS.admin,
    `public.close_field_remaining_acres('${X.closure}'::uuid,'${X.fieldFullClosure}'::uuid,0,'recorded zero acres','fw22-close-zero')`, { commit: true });
  const infiniteClosureAcres = refuseRpc(USERS.admin,
    `public.close_field_remaining_acres('${X.closure}'::uuid,'${X.fieldFullClosure}'::uuid,'Infinity'::numeric,'invalid acres','fw22-close-infinite')`,
    'FIELD_WORK_CLOSURE_INVALID');
  const zeroClosureBlock = refuseRpc(USERS.admin, `public.close_field_job('${X.closure}'::uuid,'fw22-closure-zero')`, 'FIELD_JOB_CLOSE_MISSING_FIELD');
  const closeFullField = rpc(USERS.admin,
    `public.close_field_remaining_acres('${X.closure}'::uuid,'${X.fieldFullClosure}'::uuid,10,'field not sprayed','fw22-close-full-field')`, { commit: true });
  const reportedBlock = refuseRpc(USERS.admin, `public.close_field_job('${X.closure}'::uuid,'fw22-closure-block')`, 'FIELD_JOB_CLOSE_ACRES_LEFT');
  const tooLargeClosure = refuseRpc(USERS.admin,
    `public.close_field_remaining_acres('${X.closure}'::uuid,'${X.fieldClosure}'::uuid,500,'impossible acres','fw22-close-too-large')`,
    'FIELD_WORK_CLOSURE_TOO_LARGE');
  const closeTwo = rpc(USERS.admin, `public.close_field_remaining_acres('${X.closure}'::uuid,'${X.fieldClosure}'::uuid,2,'last two acres not sprayed','fw22-close-two')`, { commit: true });
  const closureLeftover = rpc(USERS.admin,
    `public.record_field_load_leftover('${X.loadClosure}'::uuid,'${revision(X.loadClosure)}'::uuid,0,'ran_dry','fw22-closure-leftover')`, { commit: true });
  const closureClose = rpc(USERS.admin, `public.close_field_job('${X.closure}'::uuid,'fw22-closure-close')`, { commit: true });
  const proofClosure = ok(rpc(USERS.admin, `public.get_job_proof_data('${X.closure}'::uuid,'${X.customer}'::uuid)`), 'closure job proof');
  caseResult(10, 'S20 closes only the reported two acres and bills 69 recorded acres',
    'missing field blocks; Infinity closure acres refuse; explicit zero closure still blocks; full closure answers the no-pass field; reported 2 blocks until closed; a closure larger than planned or reported acres refuses; proof records 69, never planned 71',
    `pass=${closurePass.raw}; latest=${latestClosurePass.raw}; missing=${missingClosure}; zero=${zeroClosure}; infinite=${infiniteClosureAcres}; after_zero=${zeroClosureBlock}; reported=${reportedBlock}; full_closure=${closeFullField}; close_two=${closeTwo}; too_large=${tooLargeClosure}; leftover=${closureLeftover}; close=${closureClose}; proof=${JSON.stringify(proofClosure.fields)}`,
    missingClosure.includes('FIELD_JOB_CLOSE_MISSING_FIELD') && zeroClosure.startsWith('ok|')
      && infiniteClosureAcres.includes('FIELD_WORK_CLOSURE_INVALID') && zeroClosureBlock.includes('FIELD_JOB_CLOSE_MISSING_FIELD')
      && reportedBlock.includes('FIELD_JOB_CLOSE_ACRES_LEFT') && tooLargeClosure.includes('FIELD_WORK_CLOSURE_TOO_LARGE')
      && latestClosurePass.raw.startsWith('ok|') && closeTwo.startsWith('ok|') && closeFullField.startsWith('ok|')
      && closureLeftover.startsWith('ok|') && closureClose.startsWith('ok|')
      && proofClosure.fields.some((f) => f.field_id === X.fieldClosure && f.acres === 69)
      && proofClosure.fields.some((f) => f.field_id === X.fieldFullClosure && f.acres === 0));

  // 11. S21 cancellation rules and rained-out end path.
  const zeroPass = createPass(X.flagOff, X.fieldFlagOff, 0, [], 'fw22-zero-acre-pass');
  const zeroWork = ok(rpc(USERS.admin, `public.get_field_job_work('${X.flagOff}'::uuid)`), 'zero-acre close blockers');
  const zeroBlocker = zeroWork.close_blockers.find((blocker) => blocker.includes('Ended unsprayed')) ?? '';
  const zeroAcreClose = refuseRpc(USERS.admin, `public.close_field_job('${X.flagOff}'::uuid,'fw22-zero-acre-close')`, 'FIELD_JOB_CLOSE_ZERO_ACRES');
  psql(`UPDATE public.jobs SET status='cancelled' WHERE id='${X.cancelPlain}';`);
  const plainCancelled = scalar(`SELECT status FROM public.jobs WHERE id='${X.cancelPlain}';`);
  const rainLoad = confirmLoad(X.unsprayed, X.loadRain, { product: X.productX, amount: 1, finished: 10, leftover: null, disposition: null });
  assert.ok(rainLoad.startsWith('ok|'), rainLoad);
  const stockBeforeRainEnd = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${X.loadRain}';`);
  // Sol r10 HIGH 2: a filed blend ticket blocks Ended unsprayed, as it blocks close (rolled back).
  const unsprayedTicket = attempt(USERS.admin, `INSERT INTO public.blend_tickets(id,ticket_number,uploaded_by,job_id) VALUES ('${u('9f5')}','FW22-BT-RAIN','${USERS.admin}','${X.unsprayed}');
    INSERT INTO public.application_records(record_number,source_type,source_id,customer_id,application_date)
      VALUES ('FW22-AR-RAIN','blend_ticket','${u('9f5')}','${X.customer}',current_date);
    v:=(public.end_field_job_unsprayed('${X.unsprayed}'::uuid,'rained out','fw22-rain-ticket'))::text;`);
  assert.ok(unsprayedTicket.includes('FIELD_JOB_UNSPRAYED_TICKET_FILED'), `unsprayed_ticket=${unsprayedTicket.slice(0, 300)}`);
  // Luna r17 HIGH 2: a stocked input with no stock-unit conversion blocks Ended unsprayed (rolled back).
  const unsprayedUnit = attempt(USERS.admin, `INSERT INTO public.vendors(id,name) VALUES ('${u('9fb')}','[UNDO] Rain Vendor');
    UPDATE public.field_load_inputs i SET stock_amount=NULL,conversion_missing=true,source_vendor_id='${u('9fb')}'
     FROM public.field_loads l WHERE l.id='${X.loadRain}' AND i.revision_id=l.current_revision_id;
    v:=(public.end_field_job_unsprayed('${X.unsprayed}'::uuid,'rained out','fw22-rain-unit'))::text;`);
  assert.ok(unsprayedUnit.includes('FIELD_JOB_UNSPRAYED_STOCK_UNIT'), `unsprayed_unit=${unsprayedUnit.slice(0, 300)}`);
  // Luna r19 MED: an unconverted stocked input on a load no pass sprayed still blocks close (rolled back).
  const unsprayedLoadBlocker = attempt(USERS.admin, `INSERT INTO public.vendors(id,name) VALUES ('${u('9fb')}','[UNDO] Rain Vendor');
    UPDATE public.field_load_inputs i SET stock_amount=NULL,conversion_missing=true,source_vendor_id='${u('9fb')}'
     FROM public.field_loads l WHERE l.id='${X.loadRain}' AND i.revision_id=l.current_revision_id;
    ${asUser(`SELECT public.get_field_job_work('${X.unsprayed}'::uuid) INTO r;`)}
    v:=(r->'close_blockers' ? 'A load holds a product with no stock-unit conversion, so no stock was taken: correct that load first.')::text;`);
  assert.ok(unsprayedLoadBlocker === 'ok|true', `unsprayed_load_blocker=${unsprayedLoadBlocker.slice(0, 300)}`);
  // Luna r18 HIGH: a restricted-use answer for another state's prompt is refused (rolled back); the stored label comes from the prompt.
  const rupOtherState = attempt(USERS.admin, `${asUser(`SELECT ${savePass(X.unsprayed, { ...passPayload({ field: X.fieldClean, acres: 0 }), rup_values: [{ prompt_id: u('9fd'), value: 'x' }] }, 'fw22-rup-other-state')} INTO r;`)} v:='saved';`);
  assert.ok(rupOtherState.includes('FIELD_PASS_RUP_INVALID'), `rup_other_state=${rupOtherState.slice(0, 300)}`);
  const endRain = rpc(USERS.admin, `public.end_field_job_unsprayed('${X.unsprayed}'::uuid,'rained out after mixing','fw22-rain-end')`, { commit: true });
  const rainRev = revision(X.loadRain);
  const rainLeftover = rpc(USERS.admin, `public.record_field_load_leftover('${X.loadRain}'::uuid,'${rainRev}'::uuid,4,'carried','fw22-rain-leftover')`, { commit: true });
  const rainStatus = scalar(`SELECT status||':'||(field_ended_unsprayed_at IS NOT NULL)::text FROM public.jobs WHERE id='${X.unsprayed}';`);
  const noRainRecords = scalar(`SELECT count(*) FROM public.application_records WHERE source_id='${X.unsprayed}' AND source_type='job';`);
  // Luna r17 MED 9: the customer proof of a job ended unsprayed shows no applied acres.
  const rainProof = ok(attempt(USERS.admin, `INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${X.unsprayed}','${X.fieldClean}',10,1);
    ${asUser(`SELECT public.get_job_proof_data('${X.unsprayed}'::uuid,NULL::uuid) INTO r;`)} v:=r::text;`), 'unsprayed proof');
  assert.ok(rainProof.fields.length > 0 && rainProof.fields.every((fl) => Number(fl.acres) === 0 && fl.acres_source === 'unsprayed'),
    `unsprayed_proof=${JSON.stringify(rainProof.fields).slice(0, 300)}`);
  const stockUnchanged = scalar(`SELECT count(*) FROM public.inventory_transactions WHERE field_load_id='${X.loadRain}';`);
  const legacyTransfer = refuseRpc(USERS.admin, `public.transfer_job_to_invoice('${X.unsprayed}'::uuid,'${USERS.admin}'::uuid,'fw22-rain-transfer')`, 'BATCH');
  const activeAcres = createPass(X.cancelAcres, X.fieldClean, 1, [], 'fw22-cancel-active-acres');
  const acresCancel = psql(`UPDATE public.jobs SET status='cancelled' WHERE id='${X.cancelAcres}';`, { allowFailure: true });
  const acresDelete = psql(`DELETE FROM public.jobs WHERE id='${X.cancelAcres}';`, { allowFailure: true });
  const sprayedTransfer = refuseRpc(USERS.admin, `public.transfer_job_to_invoice('${X.s4b}'::uuid,'${USERS.admin}'::uuid,'fw22-sprayed-transfer')`, 'BATCH');
  const deletePlain = psql(`DELETE FROM public.jobs WHERE id='${X.cancelPlain}';`, { allowFailure: true });
  const loadedCancel = psql(`UPDATE public.jobs SET status='cancelled' WHERE id='${X.unsprayed}';`, { allowFailure: true });
  caseResult(11, 'S21 no-work cancel/delete passes; loaded rainout completes without legal row/stock change',
    'reader points a zero-active-acre job to Ended unsprayed and close refuses with FIELD_JOB_CLOSE_ZERO_ACRES; empty cancel/delete and loaded rainout rules remain intact',
    `zero_pass=${zeroPass.raw}; reader_blocker=${zeroBlocker}; close=${zeroAcreClose}; plain=${plainCancelled}; delete_empty=${deletePlain.status}; active_pass=${activeAcres.raw}; acres_cancel=${acresCancel.status}; acres_delete=${acresDelete.status}; loaded_cancel=${loadedCancel.status}; end=${endRain}; leftover=${rainLeftover}; status=${rainStatus}; records=${noRainRecords}; stock_rows=${stockBeforeRainEnd}->${stockUnchanged}; transfer_sprayed=${sprayedTransfer}; transfer_unsprayed=${legacyTransfer}`,
    zeroPass.raw.startsWith('ok|') && zeroBlocker.includes('Ended unsprayed') && zeroAcreClose.includes('FIELD_JOB_CLOSE_ZERO_ACRES')
      && plainCancelled === 'cancelled' && deletePlain.status === 0 && loadedCancel.status !== 0 && acresCancel.status !== 0
      && acresDelete.status !== 0 && activeAcres.raw.startsWith('ok|')
      && endRain.startsWith('ok|') && rainLeftover.startsWith('ok|') && rainStatus === 'completed:true' && noRainRecords === '0'
      && stockBeforeRainEnd === stockUnchanged && legacyTransfer.includes('BATCH') && sprayedTransfer.includes('BATCH'));
  // Astra r2: a downstream job ended unsprayed filed no doses, so it does not hold the tank it took carry from (rolled back).
  const unsprayedCarry = (link) => attempt(USERS.admin, `${link ? `UPDATE public.field_loads SET carried_in_from_load_id='${X.loadCorrection}',carried_in_gallons=1 WHERE id='${X.loadRain}';` : ''}
    UPDATE public.jobs SET carrier_rate_gpa=1000 WHERE id='${X.correction}';
    ${asUser(`SELECT ${savePass(X.correction, passPayload({ field: X.fieldCorrection, acres: 2, segments: [saveSegment(X.loadCorrection, 2)] }), 'fw22-astra2-unsprayed-carry')} INTO r;`)} v:='saved';`);
  const unsprayedLinked = unsprayedCarry(true);
  const unsprayedControl = unsprayedCarry(false);
  caseResult('11b', 'a job ended unsprayed does not hold the tank it took carry from',
    'with the rained-out job taking carry from the correction tank, an overdrawing pass on that tank still saves (as it does without the link)',
    `unsprayed_linked=${unsprayedLinked.slice(0, 200)}; control=${unsprayedControl.slice(0, 200)}`,
    unsprayedLinked === 'ok|saved' && unsprayedControl === 'ok|saved');

  // 12. Ready marker is not a status, a real booking hold remains held, and office can clear it.
  const doneBooking = ok(rpc(USERS.admin,
    `public.create_job_from_quote_section('${X.quote}'::uuid,'${X.quoteDoneSection}'::uuid,'${USERS.admin}'::uuid,'fw22-ready-booking')`, { commit: true }),
    'ready marker quote booking');
  psql(`UPDATE public.jobs SET applicator_id='${FIELD_APP}',vehicle_id='${X.vehicle}' WHERE id='${doneBooking.job_id}';
    SELECT public._sync_job_holds('${doneBooking.job_id}'::uuid,'${USERS.admin}'::uuid);`);
  const beforeDoneHolds = scalar(`SELECT count(*) FROM public.inventory_holds WHERE source_id='${doneBooking.job_id}' AND hold_type='job' AND is_active;`);
  const markDone = rpc(FIELD_APP, `public.set_field_job_done('${doneBooking.job_id}'::uuid,true,'fw22-ready')`, { commit: true });
  const doneState = scalar(`SELECT status||':'||(field_work_done_at IS NOT NULL)::text FROM public.jobs WHERE id='${doneBooking.job_id}';`);
  const clearDone = rpc(USERS.admin, `public.set_field_job_done('${doneBooking.job_id}'::uuid,false,'fw22-ready-clear')`, { commit: true });
  const doneLine = scalar(`SELECT id::text FROM public.job_chemicals WHERE job_id='${doneBooking.job_id}' AND product_id='${X.productX}' ORDER BY sort_order LIMIT 1;`);
  const scheduledLoad = rpc(USERS.admin, `public.confirm_field_load('${X.loadJobDone}'::uuid,'${X.vehicle}'::uuid,'[UNDO] Applicator',10,0,NULL,NULL,
    ARRAY['${doneBooking.job_id}'::uuid],${q(JSON.stringify([c(X.productX,5,'gal',doneBooking.job_id,doneLine)]))}::jsonb,'fw22-ready-load')`, { commit: true });
  const scheduledStatus = scalar(`SELECT status FROM public.jobs WHERE id='${doneBooking.job_id}';`);
  const afterDoneHolds = scalar(`SELECT count(*) FROM public.inventory_holds WHERE source_id='${doneBooking.job_id}' AND hold_type='job' AND is_active;`);
  caseResult(12, 'Job done uses field_work_done_at and later work remains open',
    'status stays in_progress when done is marked; office clears marker; scheduled job advances on first load; active hold unchanged',
    `mark=${markDone}; state=${doneState}; clear=${clearDone}; load=${scheduledLoad.startsWith('ok|')}; after_load=${scheduledStatus}; holds=${beforeDoneHolds}->${afterDoneHolds}`,
    markDone.startsWith('ok|') && doneState === 'in_progress:true' && clearDone.startsWith('ok|')
      && scheduledLoad.startsWith('ok|') && scheduledStatus === 'in_progress' && Number(beforeDoneHolds) > 0 && beforeDoneHolds === afterDoneHolds);

  // 13. Gauge result and pass share the transaction and replay receipt.
  const gaugeLoad = confirmLoad(X.gauge, X.loadGauge, { product: X.productX, amount: 1, finished: 10, leftover: null, disposition: null });
  assert.ok(gaugeLoad.startsWith('ok|'), gaugeLoad);
  const gaugeRev = revision(X.loadGauge);
  const gauge = { load_id: X.loadGauge, observed_revision_id: gaugeRev, leftover_gallons: 0, disposition: 'ran_dry' };
  const invalidGauge = refuseRpc(FIELD_APP,
    savePass(X.gauge, passPayload({ field: X.fieldGauge, acres: 2, segments: [saveSegment(X.loadGauge, 2)] }),
      'fw22-gauge-nan-leftover', null, null, { ...gauge, leftover_gallons: 'NaN' }), 'FIELD_WORK_NUMBER_INVALID');
  const invalidGaugeWrites = scalar(`SELECT (SELECT count(*) FROM public.job_applied_records WHERE job_id='${X.gauge}')||':'||
    (SELECT count(*) FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
      JOIN public.job_applied_records r ON r.id=f.application_record_id WHERE r.job_id='${X.gauge}')||':'||
    COALESCE((SELECT leftover_disposition FROM public.field_loads WHERE id='${X.loadGauge}'),'null')||':'||
    (SELECT (work_ever_linked_at IS NULL)::text FROM public.field_loads WHERE id='${X.loadGauge}');`);
  const { disposition: _omitDisposition, ...gaugeNoDisposition } = gauge;
  const missingDisposition = refuseRpc(FIELD_APP,
    savePass(X.gauge, passPayload({ field: X.fieldGauge, acres: 2, segments: [saveSegment(X.loadGauge, 2)] }),
      'fw22-gauge-missing-disposition', null, null, gaugeNoDisposition), 'FIELD_LOAD_LEFTOVER_INVALID');
  const infiniteTach = refuseRpc(FIELD_APP,
    savePass(X.gauge, { ...passPayload({ field: X.fieldGauge, acres: 2, segments: [saveSegment(X.loadGauge, 2)] }), beginning_tach: 'Infinity' },
      'fw22-gauge-infinite-tach'), 'FIELD_WORK_NUMBER_INVALID');
  const nanWeather = refuseRpc(FIELD_APP,
    savePass(X.gauge, passPayload({ field: X.fieldGauge, acres: 2, segments: [saveSegment(X.loadGauge, 2)], start_weather: { temp_f: 'NaN' } }),
      'fw22-gauge-nan-weather'), 'FIELD_WORK_NUMBER_INVALID');
  const gaugePass = createPass(X.gauge, X.fieldGauge, 2, [saveSegment(X.loadGauge, 2)], 'fw22-gauge-pass', FIELD_APP, { at: DATE2 }, gauge);
  const gaugeReplay = rpc(FIELD_APP, savePass(X.gauge, gaugePass.payload, 'fw22-gauge-pass', null, null, gauge));
  const gaugeState = scalar(`SELECT leftover_disposition||':'||leftover_recorded_revision_id::text FROM public.field_loads WHERE id='${X.loadGauge}';`);
  const { segments: _omitSegments, ...gaugeNoSegments } = gaugePass.payload;
  const editWithoutSegments = refuseRpc(FIELD_APP,
    savePass(X.gauge, gaugeNoSegments, 'fw22-gauge-edit-no-segments', gaugePass.result.record_id, 1), 'FIELD_PASS_SEGMENTS_REQUIRED');
  const segmentsKept = scalar(`SELECT count(*) FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id WHERE f.application_record_id='${gaugePass.result.record_id}';`);
  caseResult(13, 'gauge and pass save atomically and exact retry returns the same result',
    'NaN leftover gallons, a missing disposition and NaN weather refuse without a pass, segment, or load update; an edit omitting segments refuses and keeps the segment; valid gauge/pass records leftover ran_dry for observed revision; retry replays identical result',
    `invalid_gauge=${invalidGauge}; invalid_writes=${invalidGaugeWrites}; pass=${gaugePass.raw}; retry_equal=${gaugeReplay === gaugePass.raw}; load=${gaugeState}; missing_disposition=${missingDisposition}; nan_weather=${nanWeather}; infinite_tach=${infiniteTach}; edit_without_segments=${editWithoutSegments}; segments_kept=${segmentsKept}`,
    invalidGauge.includes('FIELD_WORK_NUMBER_INVALID') && invalidGaugeWrites === '0:0:null:true'
      && gaugePass.raw.startsWith('ok|') && gaugeReplay === gaugePass.raw && gaugeState === `ran_dry:${gaugeRev}`
      && missingDisposition.includes('FIELD_LOAD_LEFTOVER_INVALID') && nanWeather.includes('FIELD_WORK_NUMBER_INVALID') && infiniteTach.includes('FIELD_WORK_NUMBER_INVALID')
      && editWithoutSegments.includes('FIELD_PASS_SEGMENTS_REQUIRED') && segmentsKept === '1');

  // 14. Legacy JAR, JARF, crew, segment, and save RPC paths are fenced for batch jobs.
  const oldSave = refuseRpc(FIELD_APP,
    `public.save_job_applied_record(${q(JSON.stringify({ job_id: X.flagOff, applicator_id: FIELD_APP, application_date: '2026-11-20', applied_acres: 1 }))}::jsonb,'[]'::jsonb,'[]'::jsonb,'fw22-old-save')`,
    'FIELD_WORK_RPC_REQUIRED');
  const jarSql = `INSERT INTO public.job_applied_records(job_id,application_date,applicator_id,created_by) VALUES ('${X.flagOff}'::uuid,current_date,'${FIELD_APP}'::uuid,'${USERS.admin}'::uuid)`;
  const jarfSql = `INSERT INTO public.job_applied_record_fields(application_record_id,field_id,applied_acres) VALUES ('${notePass.result.record_id}'::uuid,NULL,0)`;
  const crewSql = `INSERT INTO public.job_applied_record_crew(application_record_id,member_name_snapshot) SELECT id,'[UNDO] forged crew' FROM public.job_applied_records WHERE job_id='${X.gauge}' LIMIT 1`;
  const segmentSql = `INSERT INTO public.job_applied_record_segments(record_field_id,load_id,sprayed_revision_id,applied_acres) SELECT f.id,'${X.loadGauge}'::uuid,'${gaugeRev}'::uuid,2 FROM public.job_applied_record_fields f WHERE f.application_record_id='${gaugePass.result.record_id}'`;
  const updateSql = `UPDATE public.job_applied_record_segments SET applied_acres=3 WHERE record_field_id IN (SELECT id FROM public.job_applied_record_fields WHERE application_record_id='${gaugePass.result.record_id}')`;
  const jarInsert = statementProbe(USERS.admin, jarSql);
  const jarfInsert = statementProbe(USERS.admin, jarfSql);
  const directCrew = statementProbe(USERS.admin, crewSql);
  const directSegment = statementProbe(USERS.admin, segmentSql);
  const segmentUpdate = statementProbe(USERS.admin, updateSql);
  const jarGuard = attempt(USERS.admin, `${jarSql};`);
  const jarfGuard = attempt(USERS.admin, `${jarfSql};`);
  const crewGuard = attempt(USERS.admin, `${crewSql};`);
  const segmentGuard = attempt(USERS.admin, `${segmentSql};`);
  const updateGuard = attempt(USERS.admin, `${updateSql};`);
  caseResult(14, 'old JAR/JARF/crew/segment write paths are blocked on batch jobs',
    'save_job_applied_record and privileged direct batch writes refuse with FIELD_WORK_RPC_REQUIRED; authenticated direct table writes are refused by grants or guard; at_completion remains covered by unchanged 2.1 suite',
    `old_save=${oldSave}; jar=${jarInsert}; jarf=${jarfInsert}; crew=${directCrew}; segment=${directSegment}; update=${segmentUpdate}; owner_guards=${jarGuard}|${jarfGuard}|${crewGuard}|${segmentGuard}|${updateGuard}`,
    [oldSave, jarGuard, jarfGuard, crewGuard, segmentGuard, updateGuard].every((v) => v.includes('FIELD_WORK_RPC_REQUIRED'))
      && [jarInsert, jarfInsert, directCrew, directSegment, segmentUpdate].every((v) =>
        v.includes('FIELD_WORK_RPC_REQUIRED') || v.includes('permission denied for table')));

  // 15. S35 office-entered dry load with no water and no-leftover disposition. Sol r13 (Mason "Require a real dose"): with no
  // tank gallons there is no measured dose, so close refuses it until dry loads are supported.
  const dry = confirmLoad(X.oldPath, X.loadS35, { product: X.productDry, amount: 2, unit: 'oz', finished: 0, water: 0,
    line: u('f5'), leftover: 0, disposition: 'none' });
  const dryPass = createOnePass(X.oldPath, X.loadS35, u('f10'), 10, 'fw22-s35-pass');
  const dryClose = rpc(USERS.admin, `public.close_field_job('${X.oldPath}'::uuid,'fw22-s35-close')`, { commit: true });
  const dryRecords = scalar(`SELECT count(*) FROM public.application_records WHERE source_id='${X.oldPath}' AND source_type='job';`);
  // Sol r7 HIGH 4: a dry input corrected to zero computes no product, not the 2 oz/ac recipe rate (rolled back).
  const dryZero = attempt(USERS.admin, `UPDATE public.field_load_inputs SET input_amount=0,stock_amount=0 WHERE load_id='${X.loadS35}';
    v:=public._field_work_pass_products('${dryPass.result?.record_id}'::uuid)::text;`);
  caseResult(15, 'S35 dry product office load with leftover none',
    'dry load accepted without water; none disposition; positive-acre pass links the exact revision; close refuses with no measured dose and files no legal row; the same input corrected to zero computes no product',
    `dry=${dry}; pass=${dryPass.raw}; close=${dryClose}; revision=${revision(X.loadS35)}; records=${dryRecords}; dry_zero=${dryZero}`,
    dry.startsWith('ok|') && dryPass.raw.startsWith('ok|') && dryClose.includes('FIELD_JOB_CLOSE_MEASURED_DOSE_REQUIRED')
      && scalar(`SELECT leftover_disposition FROM public.field_loads WHERE id='${X.loadS35}';`) === 'none'
      && dryRecords === '0' && dryZero === 'ok|[]');

  // 16. A job already on the batch path finishes after the feature switch is off.
  const flagLoad = confirmLoad(X.flagOff, X.loadFlagOff, { product: X.productX, amount: 1, finished: 10 });
  const flagPass = createOnePass(X.flagOff, X.loadFlagOff, X.fieldFlagOff, 10, 'fw22-flag-pass');
  psql(`UPDATE public.app_settings SET setting_value='false' WHERE setting_key='field_batch_stock_enabled';`);
  const flagClose = rpc(USERS.admin, `public.close_field_job('${X.flagOff}'::uuid,'fw22-flag-close')`, { commit: true });
  const flagState = scalar(`SELECT stock_path||':'||status FROM public.jobs WHERE id='${X.flagOff}';`);
  caseResult(16, 'in-flight batch job closes while new-job switch is off',
    'existing job remains batch and completes through 2.2 while the feature setting is false',
    `load=${flagLoad.startsWith('ok|')}; pass=${flagPass.raw.startsWith('ok|')}; close=${flagClose}; job=${flagState}`,
    flagLoad.startsWith('ok|') && flagPass.raw.startsWith('ok|') && flagClose.startsWith('ok|') && flagState === 'batch:completed');
  psql(`UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);

  // 17. Use the real quote-section scheduler so the lifecycle proof has booking rows and siblings.
  const bookedSprayed = ok(rpc(USERS.admin,
    `public.create_job_from_quote_section('${X.quote}'::uuid,'${X.quoteSprayedSection}'::uuid,'${USERS.admin}'::uuid,'fw22-booked-sprayed')`, { commit: true }),
    'sprayed quote booking');
  const bookedUnsprayed = ok(rpc(USERS.admin,
    `public.create_job_from_quote_section('${X.quote}'::uuid,'${X.quoteUnsprayedSection}'::uuid,'${USERS.admin}'::uuid,'fw22-booked-unsprayed')`, { commit: true }),
    'unsprayed quote booking');
  psql(`UPDATE public.jobs SET applicator_id='${FIELD_APP}',vehicle_id='${X.vehicle}',carrier_rate_gpa=1 WHERE id IN ('${bookedSprayed.job_id}','${bookedUnsprayed.job_id}');
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${bookedSprayed.job_id}','${X.fieldClean}',10,0);
    SELECT public._sync_job_holds('${bookedSprayed.job_id}'::uuid,'${USERS.admin}'::uuid);
    SELECT public._sync_job_holds('${bookedUnsprayed.job_id}'::uuid,'${USERS.admin}'::uuid);`);
  const bookingJobs = `'${bookedSprayed.job_id}','${bookedUnsprayed.job_id}'`;
  const bookingSnapshot = () => scalar(`SELECT jsonb_build_object(
      'draws',COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.job_id,d.product_id) FROM public.job_product_draws d WHERE d.job_id IN (${bookingJobs})),'[]'::jsonb),
      'holds',COALESCE((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.source_id,h.id) FROM public.inventory_holds h WHERE h.source_id IN (${bookingJobs}) AND h.hold_type='job'),'[]'::jsonb),
      'siblings',COALESCE((SELECT jsonb_agg(jsonb_build_object('job_id',j.id,'status',j.status,'draw_count',
        (SELECT count(*) FROM public.job_product_draws d WHERE d.job_id=j.id),'active_hold_count',
        (SELECT count(*) FROM public.inventory_holds h WHERE h.source_id=j.id AND h.hold_type='job' AND h.is_active)) ORDER BY j.id)
        FROM public.jobs j WHERE j.quote_id='${X.quote}'),'[]'::jsonb))::text;`);
  const bookingBefore = bookingSnapshot();
  const bookingBeforeCounts = scalar(`SELECT (SELECT count(*) FROM public.job_product_draws WHERE job_id IN (${bookingJobs}))||':'||
    (SELECT count(*) FROM public.inventory_holds WHERE source_id IN (${bookingJobs}) AND hold_type='job')`);
  const bookedLine = scalar(`SELECT id::text FROM public.job_chemicals WHERE job_id='${bookedSprayed.job_id}' AND product_id='${X.productX}' ORDER BY sort_order LIMIT 1;`);
  const bookedLoad = rpc(USERS.admin, `public.confirm_field_load('${X.loadBooking}'::uuid,'${X.vehicle}'::uuid,'[UNDO] Applicator',10,0,0,'ran_dry',
    ARRAY['${bookedSprayed.job_id}'::uuid],${q(JSON.stringify([c(X.productX,5,'gal',bookedSprayed.job_id,bookedLine)]))}::jsonb,'fw22-booked-sprayed-load')`, { commit: true });
  assert.ok(bookedLoad.startsWith('ok|'), bookedLoad);
  const bookedPass = createOnePass(bookedSprayed.job_id, X.loadBooking, X.fieldClean, 10, 'fw22-booked-sprayed-pass');
  const bookedClose = rpc(USERS.admin, `public.close_field_job('${bookedSprayed.job_id}'::uuid,'fw22-booked-sprayed-close')`, { commit: true });
  const bookingAfterSprayed = bookingSnapshot();
  const unsprayedLine = scalar(`SELECT id::text FROM public.job_chemicals WHERE job_id='${bookedUnsprayed.job_id}' AND product_id='${X.productX}' ORDER BY sort_order LIMIT 1;`);
  const unsprayedBookedLoad = rpc(USERS.admin, `public.confirm_field_load('${X.loadBookingUnsprayed}'::uuid,'${X.vehicle}'::uuid,'[UNDO] Applicator',10,0,NULL,NULL,
    ARRAY['${bookedUnsprayed.job_id}'::uuid],${q(JSON.stringify([c(X.productX,5,'gal',bookedUnsprayed.job_id,unsprayedLine)]))}::jsonb,'fw22-booked-unsprayed-load')`, { commit: true });
  assert.ok(unsprayedBookedLoad.startsWith('ok|'), unsprayedBookedLoad);
  const unsprayedBookedEnd = rpc(USERS.admin, `public.end_field_job_unsprayed('${bookedUnsprayed.job_id}'::uuid,'booking rainout','fw22-booked-unsprayed-end')`, { commit: true });
  const bookingAfterUnsprayed = bookingSnapshot();
  caseResult(17, 'booking-linked hold/draw/sibling balance observation',
    'real quote-section scheduled siblings have job draw and hold rows; capture full rows before, after sprayed close, and after unsprayed end for Taha comparison',
    `jobs=${bookedSprayed.job_id}:${bookedUnsprayed.job_id}; before_counts=${bookingBeforeCounts}; before=${bookingBefore}; after_sprayed=${bookingAfterSprayed}; after_unsprayed=${bookingAfterUnsprayed}; pass=${bookedPass.raw}; close=${bookedClose}; rain_load=${unsprayedBookedLoad}; rain_end=${unsprayedBookedEnd}`,
    bookedLoad.startsWith('ok|') && bookedPass.raw.startsWith('ok|') && bookedClose.startsWith('ok|')
      && unsprayedBookedLoad.startsWith('ok|') && unsprayedBookedEnd.startsWith('ok|')
      && bookingBeforeCounts.split(':').every((x) => Number(x) >= 2));

  // 18. Real two-session RPC races. Each pair must terminate without a deadlock and leave whole state.
  // same-key pass save race: replay is checked again after the sorted job lock.
  const samePayload = passPayload({ field: X.fieldRace, acres: 2 });
  const sameExpr = `SELECT public.save_field_work_pass('${X.raceSaveClose}'::uuid,${q(JSON.stringify(samePayload))}::jsonb,NULL,NULL,NULL,'fw22-same-key-race') INTO r;`;
  const sameRace = await race(sameExpr, sameExpr, 'same-key');
  const samePassCount = scalar(`SELECT count(*) FROM public.job_applied_records WHERE job_id='${X.raceSaveClose}';`);
  const sameNotices = raceNotices(sameRace);
  caseResult('18a', 'two sessions save the same pass key', 'both sessions succeed/replay one pass; no deadlock; one row and 2 acres',
    `exit=${sameRace.map((x) => x.code)}; notices=${sameNotices}; rows=${samePassCount}; acres=${scalar(`SELECT applied_acres FROM public.jobs WHERE id='${X.raceSaveClose}';`)}`,
    sameRace.every((x) => x.code === 0) && samePassCount === '1' && sameNotices.every((x) => x.startsWith('ok|')));

  // Force and observe both lock orders: each first RPC holds its row locks until the competing session is waiting.
  const saveFirstLoad = confirmLoad(X.raceSaveClose2, X.loadRaceSaveClose2, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(saveFirstLoad.startsWith('ok|'), saveFirstLoad);
  const saveFirstBase = createOnePass(X.raceSaveClose2, X.loadRaceSaveClose2, X.fieldRace, 2, 'fw22-save-first-base');
  assert.ok(saveFirstBase.raw.startsWith('ok|'), saveFirstBase.raw);
  // Next day: a same-day second pass with acres is a possible duplicate close refuses (Sol r16 HIGH 2).
  const saveFirstPayload = passPayload({ field: X.fieldRace, acres: 1, at: '2026-11-21T10:00:00-06:00', segments: [saveSegment(X.loadRaceSaveClose2, 1)] });
  const saveFirstExpr = `SELECT public.save_field_work_pass('${X.raceSaveClose2}'::uuid,${q(JSON.stringify(saveFirstPayload))}::jsonb,NULL,NULL,NULL,'fw22-save-first-race') INTO r;`;
  const closeAfterSaveExpr = `SELECT public.close_field_job('${X.raceSaveClose2}'::uuid,'fw22-close-after-save-race') INTO r;`;
  const saveFirstRace = await raceInOrder(saveFirstExpr, closeAfterSaveExpr, 'save-before-close');
  const saveFirstNotices = raceNotices(saveFirstRace.results);
  const saveFirstFinal = scalar(`SELECT (SELECT status FROM public.jobs WHERE id='${X.raceSaveClose2}')||':'||
    (SELECT count(*)||':'||COALESCE(sum(applied_acres),0) FROM public.job_applied_records WHERE job_id='${X.raceSaveClose2}' AND review_decision IS DISTINCT FROM 'removed')||':'||
    (SELECT count(*) FROM public.application_records WHERE source_type='job' AND source_id='${X.raceSaveClose2}' AND job_applied_record_id IS NOT NULL);`);

  const closeFirstLoad = confirmLoad(X.raceSaveClose3, X.loadRaceSaveClose3, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(closeFirstLoad.startsWith('ok|'), closeFirstLoad);
  const closeFirstBase = createOnePass(X.raceSaveClose3, X.loadRaceSaveClose3, X.fieldRace, 2, 'fw22-close-first-base');
  assert.ok(closeFirstBase.raw.startsWith('ok|'), closeFirstBase.raw);
  const closeFirstExpr = `SELECT public.close_field_job('${X.raceSaveClose3}'::uuid,'fw22-close-first-race') INTO r;`;
  const saveAfterClosePayload = passPayload({ field: X.fieldRace, acres: 1, at: DATE2, segments: [saveSegment(X.loadRaceSaveClose3, 1)] });
  const saveAfterCloseExpr = `SELECT public.save_field_work_pass('${X.raceSaveClose3}'::uuid,${q(JSON.stringify(saveAfterClosePayload))}::jsonb,NULL,NULL,NULL,'fw22-save-after-close-race') INTO r;`;
  const closeFirstRace = await raceInOrder(closeFirstExpr, saveAfterCloseExpr, 'close-before-save');
  const closeFirstNotices = raceNotices(closeFirstRace.results);
  const closeFirstFinal = scalar(`SELECT (SELECT status FROM public.jobs WHERE id='${X.raceSaveClose3}')||':'||
    (SELECT count(*)||':'||COALESCE(sum(applied_acres),0) FROM public.job_applied_records WHERE job_id='${X.raceSaveClose3}' AND review_decision IS DISTINCT FROM 'removed')||':'||
    (SELECT count(*) FROM public.application_records WHERE source_type='job' AND source_id='${X.raceSaveClose3}' AND job_applied_record_id IS NOT NULL);`);
  const bothOrderResults = [...saveFirstRace.results, ...closeFirstRace.results];
  caseResult('18b', 'pass save races with office close in both lock orders',
    'save-first: waiting close sees 2 whole passes and creates 2 legal rows; close-first: waiting save is refused and the base pass has 1 legal row; both sessions observe the lock and no deadlock occurs',
    `save_first=${saveFirstFinal}; held=${saveFirstRace.firstHeldLocks}; waited=${saveFirstRace.secondWaitedForLock}; notices=${saveFirstNotices}; close_first=${closeFirstFinal}; held=${closeFirstRace.firstHeldLocks}; waited=${closeFirstRace.secondWaitedForLock}; notices=${closeFirstNotices}`,
    bothOrderResults.every((x) => x.code === 0) && saveFirstRace.firstHeldLocks && saveFirstRace.secondWaitedForLock
      && closeFirstRace.firstHeldLocks && closeFirstRace.secondWaitedForLock
      && !raceNotices(bothOrderResults).some((x) => x.includes('deadlock'))
      && saveFirstNotices.every((x) => x.startsWith('ok|')) && saveFirstFinal === 'completed:2:3:2'
      && closeFirstFinal === 'completed:1:2:1' && closeFirstNotices[0].startsWith('ok|')
      && closeFirstNotices[1].includes('FIELD_WORK_JOB_CLOSED'));

  // 20270418020000, two real sessions: a crew-side pass save begins its transaction, then an office acre closure on the
  // same field takes the job lock, stamps its time and holds; the save then waits on that lock. Once it gets the lock it
  // must refuse (its updated_at would sort before the closure), and its retry must sort after the closure.
  const crPassName = 'fw22-closure-race2-pass';
  const crCloseName = 'fw22-closure-race2-close';
  const crPassExpr = `SELECT ${savePass(X.raceClosure, passPayload({ field: X.fieldRace, acres: 0 }), 'fw22-closure-race2')} INTO r;`;
  const crPass = startSql(prepareConcurrentSql(USERS.admin, crPassExpr, crPassName, { beforeMs: 1500 }));
  const crPassStarted = await waitForDatabaseEvent(crPassName, "wait_event='PgSleep'");
  const crClose = startSql(prepareConcurrentSql(USERS.admin,
    `SELECT public.close_field_remaining_acres('${X.raceClosure}'::uuid,'${X.fieldRace}'::uuid,5,'two-session race','fw22-closure-race2-close') INTO r;`,
    crCloseName, { beforeMs: 0, holdAfterMs: 2500 }));
  const crCloseHeld = await waitForDatabaseEvent(crCloseName, "wait_event='PgSleep'");
  const crPassWaited = await waitForDatabaseEvent(crPassName, "wait_event_type='Lock'");
  const closureRaceResults = await Promise.all([crPass, crClose]);
  const closureRaceNotices = raceNotices(closureRaceResults);
  const closureRetry = rpc(USERS.admin, savePass(X.raceClosure, passPayload({ field: X.fieldRace, acres: 0 }), 'fw22-closure-race2-retry'), { commit: true });
  const closureRetryOrder = scalar(`SELECT (SELECT max(r.updated_at) FROM public.job_applied_records r WHERE r.job_id='${X.raceClosure}')
    >(SELECT max(c.closed_at) FROM public.field_job_acre_closures c WHERE c.job_id='${X.raceClosure}');`);
  caseResult('18r', 'two sessions: a pass save that waited behind an office acre closure refuses, and its retry sorts after the closure',
    'save starts first and waits on the job lock the closure holds; the closure succeeds; the save refuses FIELD_PASS_CHANGED; the retry saves with updated_at after closed_at',
    `pass_started=${crPassStarted}; close_held=${crCloseHeld}; pass_waited=${crPassWaited}; notices=${closureRaceNotices}; retry=${closureRetry.slice(0, 160)}; retry_after_closure=${closureRetryOrder}`,
    closureRaceResults.every((x) => x.code === 0) && crPassStarted && crCloseHeld && crPassWaited
      && closureRaceNotices[0].includes('FIELD_PASS_CHANGED') && closureRaceNotices[1].startsWith('ok|')
      && closureRetry.startsWith('ok|') && closureRetryOrder === 't');

  // Codex App P2 (after Sol r12): a source-load correction and a downstream carry job's close serialize; when the close
  // holds its locks first, the waiting correction sees the job completed and refuses FIELD_LOAD_CARRY_FILED.
  const carryA = confirmLoad(X.raceCarryA, X.loadRaceCarryA, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(carryA.startsWith('ok|'), carryA);
  const carryB = confirmLoad(X.raceCarryB, X.loadRaceCarryB, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(carryB.startsWith('ok|'), carryB);
  scalar(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.field_loads SET carried_in_from_load_id='${X.loadRaceCarryA}',carried_in_gallons=1 WHERE id='${X.loadRaceCarryB}';
    UPDATE public.field_loads SET carried_in_taken_by_load_id='${X.loadRaceCarryB}' WHERE id='${X.loadRaceCarryA}';
    COMMIT; SELECT 1;`);
  const carryBPass = createOnePass(X.raceCarryB, X.loadRaceCarryB, X.fieldRace, 2, 'fw22-carry-close-base');
  assert.ok(carryBPass.raw.startsWith('ok|'), carryBPass.raw);
  const carryCloseExpr = `SELECT public.close_field_job('${X.raceCarryB}'::uuid,'fw22-carry-close-race') INTO r;`;
  const carryCorrectExpr = `SELECT public.correct_field_load('${X.loadRaceCarryA}'::uuid,'${revision(X.loadRaceCarryA)}'::uuid,'race after downstream close',${q(JSON.stringify([c(X.productX, 2, 'gal', X.raceCarryA)]))}::jsonb,'fw22-carry-correct-race') INTO r;`;
  const carryRace = await raceInOrder(carryCloseExpr, carryCorrectExpr, 'carry-close-correct');
  const carryNotices = raceNotices(carryRace.results);
  const carryFinal = scalar(`SELECT (SELECT status FROM public.jobs WHERE id='${X.raceCarryB}')||':'||(SELECT count(*) FROM public.field_load_revisions WHERE load_id='${X.loadRaceCarryA}');`);
  caseResult('18j', 'source-load correction races with a downstream carry close',
    'close holds first; the correction waits for the downstream job lock, then refuses FIELD_LOAD_CARRY_FILED; the source load keeps one revision',
    `held=${carryRace.firstHeldLocks}; waited=${carryRace.secondWaitedForLock}; notices=${carryNotices}; final=${carryFinal}`,
    carryRace.results.every((x) => x.code === 0) && carryRace.firstHeldLocks && carryRace.secondWaitedForLock
      && !carryNotices.some((x) => x.includes('deadlock')) && carryNotices[0].startsWith('ok|')
      && carryNotices[1].includes('FIELD_LOAD_CARRY_FILED') && carryFinal === 'completed:1');

  // Codex App P2 (after Sol r13): an addition to an upstream carry tank and the downstream job's close serialize; when the
  // addition holds its locks first, the close waits for the source tank and then refuses FIELD_JOB_CLOSE_MID_TANK_ADD
  // instead of filing a dose read before the addition committed.
  const addA = confirmLoad(X.raceAddA, X.loadRaceAddA, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(addA.startsWith('ok|'), addA);
  const addB = confirmLoad(X.raceAddB, X.loadRaceAddB, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(addB.startsWith('ok|'), addB);
  scalar(`BEGIN; SET LOCAL session_replication_role=replica;
    UPDATE public.field_loads SET carried_in_from_load_id='${X.loadRaceAddA}',carried_in_gallons=1 WHERE id='${X.loadRaceAddB}';
    UPDATE public.field_loads SET carried_in_taken_by_load_id='${X.loadRaceAddB}' WHERE id='${X.loadRaceAddA}';
    COMMIT; SELECT 1;`);
  const addBPass = createOnePass(X.raceAddB, X.loadRaceAddB, X.fieldRace, 2, 'fw22-upstream-add-base');
  assert.ok(addBPass.raw.startsWith('ok|'), addBPass.raw);
  const upCloseExpr = `SELECT public.close_field_job('${X.raceAddB}'::uuid,'fw22-upstream-add-close') INTO r;`;
  const upAddExpr = `SELECT public.add_to_field_load('${X.loadRaceAddA}'::uuid,'${revision(X.loadRaceAddA)}'::uuid,${q(JSON.stringify([c(X.productY, 1, 'gal', X.raceAddA)]))}::jsonb,'fw22-upstream-add') INTO r;`;
  // Mason 2026-12-06 ("Block adds after mixing"): the upstream tank addition is refused outright, so there is no race left.
  const upAdd = rpc(USERS.admin, upAddExpr.replace(/^SELECT /, '').replace(/ INTO r;$/, ''));
  const upFinal = scalar(`SELECT (SELECT status FROM public.jobs WHERE id='${X.raceAddB}')||':'||(SELECT count(*) FROM public.field_load_revisions WHERE load_id='${X.loadRaceAddA}');`);
  caseResult('18k', 'adding product to a mixed carry tank is refused',
    'the source-tank addition returns FIELD_LOAD_ADD_BLOCKED; the tank keeps one revision and the downstream job stays open',
    `add=${upAdd.slice(0, 200)}; final=${upFinal}`,
    upAdd.includes('FIELD_LOAD_ADD_BLOCKED') && upFinal === 'in_progress:1');

  // Codex App P2 (after Sol r15): a pass save that marks the rig's latest tank 'carried' and the rig's next load confirm
  // serialize on the rig lock, so the confirm waits and then takes the carry instead of missing it.
  psql(`UPDATE public.field_loads SET leftover_recorded_revision_id=NULL,leftover_disposition=NULL,leftover_gallons=NULL WHERE id='${X.loadRaceAddB}';`);
  const gaugeRaceLatest = scalar(`SELECT id::text FROM public.field_loads WHERE vehicle_id='${X.vehicle}' ORDER BY confirmed_at DESC,id DESC LIMIT 1;`);
  const gaugeSaveExpr = `SELECT ${savePass(X.raceAddB, passPayload({ field: X.fieldRace, acres: 1, segments: [saveSegment(X.loadRaceAddB, 1)] }), 'fw22-gauge-carry-race', null, null,
    { load_id: X.loadRaceAddB, observed_revision_id: revision(X.loadRaceAddB), leftover_gallons: 2, disposition: 'carried' })} INTO r;`;
  const nextConfirmExpr = `SELECT public.confirm_field_load('${u('226')}'::uuid,'${X.vehicle}'::uuid,'[UNDO] Applicator',10,0,0,'ran_dry',ARRAY['${X.raceAddA}'::uuid],${q(JSON.stringify([c(X.productX, 1, 'gal', X.raceAddA)]))}::jsonb,'fw22-gauge-next-confirm') INTO r;`;
  const gaugeRace = await raceInOrder(gaugeSaveExpr, nextConfirmExpr, 'gauge-carry-confirm');
  const gaugeNotices = raceNotices(gaugeRace.results);
  const gaugeFinal = scalar(`SELECT COALESCE(carried_in_from_load_id::text,'none')||':'||carried_in_gallons FROM public.field_loads WHERE id='${u('226')}';`);
  caseResult('18l', 'a carried gauge in a pass save races with the rig\'s next load confirm',
    'the pass save holds the rig lock first; the next-load confirm waits for it, then takes 2 gal carried from that tank',
    `latest_before=${gaugeRaceLatest === X.loadRaceAddB}; held=${gaugeRace.firstHeldLocks}; waited=${gaugeRace.secondWaitedForLock}; notices=${gaugeNotices}; final=${gaugeFinal}`,
    gaugeRaceLatest === X.loadRaceAddB && gaugeRace.results.every((x) => x.code === 0) && gaugeRace.firstHeldLocks && gaugeRace.secondWaitedForLock
      && !gaugeNotices.some((x) => x.includes('deadlock')) && gaugeNotices[0].startsWith('ok|') && gaugeNotices[1].startsWith('ok|')
      && /^[0-9a-f-]{36}:2(\.0+)?$/.test(gaugeFinal) && gaugeFinal.startsWith(X.loadRaceAddB));

  // pass save vs correction: correction may win, then stale observed revision refuses; otherwise segment remains r1.
  const corrLoad = confirmLoad(X.raceCorrect, X.loadRaceCorrect, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(corrLoad.startsWith('ok|'), corrLoad);
  const r1 = revision(X.loadRaceCorrect);
  const racePass = passPayload({ field: X.fieldRace, acres: 2, segments: [{ load_id: X.loadRaceCorrect, sprayed_revision_id: r1, observed_revision_id: r1, applied_acres: 2 }] });
  const passRaceExpr = `SELECT public.save_field_work_pass('${X.raceCorrect}'::uuid,${q(JSON.stringify(racePass))}::jsonb,NULL,NULL,NULL,'fw22-pass-correct-race') INTO r;`;
  const correctExpr = `SELECT public.correct_field_load('${X.loadRaceCorrect}'::uuid,'${r1}'::uuid,'race correction',${q(JSON.stringify([c(X.productX,2,'gal',X.raceCorrect)]))}::jsonb,'fw22-correct-pass-race') INTO r;`;
  const passCorrectRace = await race(passRaceExpr, correctExpr, 'pass-correct');
  const passCorrectNotices = raceNotices(passCorrectRace);
  const raceSeg = scalar(`SELECT count(*)||':'||COALESCE(bool_and(sprayed_revision_id='${r1}'::uuid),true)::text FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id WHERE f.application_record_id IN (SELECT id FROM public.job_applied_records WHERE job_id='${X.raceCorrect}');`);
  caseResult('18c', 'pass save races with load correction', 'two real RPC sessions serialize; pass is either saved against r1 or refused stale; if saved its sprayed revision remains r1',
    `exit=${passCorrectRace.map((x) => x.code)}; notices=${passCorrectNotices}; segment=${raceSeg}; current=${revision(X.loadRaceCorrect)}`,
    passCorrectRace.every((x) => x.code === 0) && !raceNotices(passCorrectRace).some((x) => x.includes('deadlock'))
      && passCorrectNotices[1].startsWith('ok|')
      && (passCorrectNotices[0].startsWith('ok|') || passCorrectNotices[0].includes('FIELD_LOAD_CHANGED'))
      && (raceSeg === '0:true' || raceSeg === '1:true'));

  // close vs first load confirm; close vs leftover; close vs Job done.
  const confirmExpr = `SELECT public.confirm_field_load('${X.loadRaceConfirm}'::uuid,'${X.vehicle}'::uuid,'[UNDO] Applicator',10,0,0,'ran_dry',ARRAY['${X.raceConfirm}'::uuid],${q(JSON.stringify([c(X.productX,1,'gal',X.raceConfirm)]))}::jsonb,'fw22-first-load-race') INTO r;`;
  const missingClose = `SELECT public.close_field_job('${X.raceConfirm}'::uuid,'fw22-first-load-close') INTO r;`;
  const firstLoadRace = await race(confirmExpr, missingClose, 'confirm-close');
  const firstLoadNotices = raceNotices(firstLoadRace);
  const confirmState = scalar(`SELECT status||':'||(SELECT count(*) FROM public.field_load_jobs WHERE job_id='${X.raceConfirm}') FROM public.jobs WHERE id='${X.raceConfirm}';`);
  caseResult('18d', 'close races with first load confirm', 'no deadlock; confirmation links one load and close refuses missing field/pass or serializes after it',
    `exit=${firstLoadRace.map((x) => x.code)}; notices=${firstLoadNotices}; state=${confirmState}`,
    firstLoadRace.every((x) => x.code === 0) && !firstLoadNotices.some((x) => x.includes('deadlock'))
      && firstLoadNotices[0].startsWith('ok|') && firstLoadNotices[1].includes('FIELD_JOB_CLOSE_MISSING_FIELD')
      && confirmState === 'in_progress:1');

  const leftLoad = confirmLoad(X.raceLeftover, X.loadRaceLeftover, { product: X.productX, amount: 1, finished: 10, leftover: null, disposition: null });
  assert.ok(leftLoad.startsWith('ok|'), leftLoad);
  const leftRev = revision(X.loadRaceLeftover);
  const leftPass = createOnePass(X.raceLeftover, X.loadRaceLeftover, X.fieldRace, 2, 'fw22-close-left-base');
  const leftoverExpr = `SELECT public.record_field_load_leftover('${X.loadRaceLeftover}'::uuid,'${leftRev}'::uuid,0,'ran_dry','fw22-leftover-race') INTO r;`;
  const closeLeftExpr = `SELECT public.close_field_job('${X.raceLeftover}'::uuid,'fw22-leftover-close') INTO r;`;
  const closeLeftRace = await race(leftoverExpr, closeLeftExpr, 'leftover-close');
  const leftoverCloseNotices = raceNotices(closeLeftRace);
  const leftFinal = scalar(`SELECT j.status||':'||COALESCE(l.leftover_disposition,'NULL') FROM public.jobs j CROSS JOIN public.field_loads l WHERE j.id='${X.raceLeftover}' AND l.id='${X.loadRaceLeftover}';`);
  const leftLegalRows = scalar(`SELECT count(*) FROM public.application_records WHERE source_type='job' AND source_id='${X.raceLeftover}' AND job_applied_record_id IS NOT NULL;`);
  caseResult('18e', 'close races with leftover disposition', 'no deadlock; leftover write and close serialize; close succeeds only after current revision settled',
    `exit=${closeLeftRace.map((x) => x.code)}; notices=${leftoverCloseNotices}; final=${leftFinal}; legal=${leftLegalRows}`,
    closeLeftRace.every((x) => x.code === 0) && !raceNotices(closeLeftRace).some((x) => x.includes('deadlock'))
      && leftoverCloseNotices[0].startsWith('ok|')
      && (leftoverCloseNotices[1].startsWith('ok|') || leftoverCloseNotices[1].includes('FIELD_JOB_CLOSE_LEFTOVER_REQUIRED'))
      && ['completed:ran_dry','in_progress:ran_dry'].includes(leftFinal)
      && (leftFinal.startsWith('completed:') ? leftLegalRows === '1' : leftLegalRows === '0'));

  const doneLoad = confirmLoad(X.raceDone, X.loadRaceDone, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(doneLoad.startsWith('ok|'), doneLoad);
  const donePass = createOnePass(X.raceDone, X.loadRaceDone, X.fieldRace, 10, 'fw22-close-done-base');
  const closeDoneExpr = `SELECT public.close_field_job('${X.raceDone}'::uuid,'fw22-close-done-close') INTO r;`;
  const markExpr = `SELECT public.set_field_job_done('${X.raceDone}'::uuid,true,'fw22-close-done-mark') INTO r;`;
  const closeDoneRace = await race(closeDoneExpr, markExpr, 'close-done');
  const closeDoneNotices = raceNotices(closeDoneRace);
  const doneFinal = scalar(`SELECT status||':'||(field_work_done_at IS NOT NULL)::text FROM public.jobs WHERE id='${X.raceDone}';`);
  caseResult('18f', 'close races with Job done marker', 'no deadlock; completed close wins or done marker precedes close; final batch state is whole',
    `exit=${closeDoneRace.map((x) => x.code)}; notices=${closeDoneNotices}; final=${doneFinal}`,
    closeDoneRace.every((x) => x.code === 0) && !closeDoneNotices.some((x) => x.includes('deadlock'))
      && closeDoneNotices[0].startsWith('ok|')
      && (closeDoneNotices[1].startsWith('ok|') || closeDoneNotices[1].includes('FIELD_WORK_JOB_CLOSED'))
      && doneFinal.startsWith('completed:'));

  // Pass versus cancellation: either the work wins and blocks cancel, or cancel wins and blocks work.
  const cancelPassPayload = passPayload({ field: X.fieldRace, acres: 1 });
  const cancelPassExpr = `SELECT public.save_field_work_pass('${X.raceCancel}'::uuid,${q(JSON.stringify(cancelPassPayload))}::jsonb,NULL,NULL,NULL,'fw22-pass-cancel-race') INTO r;`;
  const cancelExpr = `SELECT public.edit_jobs(ARRAY['${X.raceCancel}'::uuid],NULL,'cancel',auth.uid(),'fw22-pass-cancel-job') INTO r;`;
  const passCancelRace = await race(cancelPassExpr, cancelExpr, 'pass-cancel');
  const passCancelNotices = raceNotices(passCancelRace);
  const cancelState = scalar(`SELECT status||':'||(SELECT count(*) FROM public.job_applied_records WHERE job_id='${X.raceCancel}') FROM public.jobs WHERE id='${X.raceCancel}';`);
  caseResult('18g', 'pass races with cancel', 'no deadlock; saved pass blocks cancellation or cancellation blocks pass; no half-written row',
    `exit=${passCancelRace.map((x) => x.code)}; notices=${passCancelNotices}; final=${cancelState}`,
    passCancelRace.every((x) => x.code === 0) && !passCancelNotices.some((x) => x.includes('deadlock'))
      && ((passCancelNotices[0].startsWith('ok|') && passCancelNotices[1].includes('JOB_HAS_FIELD_WORK'))
        || (passCancelNotices[0].includes('FIELD_WORK_JOB_CLOSED') && passCancelNotices[1].startsWith('ok|')))
      && (cancelState === 'in_progress:1' || cancelState === 'cancelled:0'));

  const deleteExpr = (job) => `SELECT public.edit_jobs(ARRAY['${job}'::uuid],NULL,'delete',auth.uid(),${q(`fw22-pass-delete-job-${job}`)}) INTO r;`;
  const saveDeletePassExpr = (job, key) => `SELECT public.save_field_work_pass('${job}'::uuid,${q(JSON.stringify(passPayload({ field: X.fieldRace, acres: 1 })))}::jsonb,NULL,NULL,NULL,'${key}') INTO r;`;
  const saveDeleteFirstRace = await raceInOrder(saveDeletePassExpr(X.raceDelete, 'fw22-pass-delete-pass-first'), deleteExpr(X.raceDelete), 'pass-before-delete');
  const saveDeleteFirstResults = saveDeleteFirstRace.results;
  const saveDeleteFirstNotices = raceNotices(saveDeleteFirstResults);
  const saveDeleteFirstState = scalar(`SELECT status||':'||(SELECT count(*) FROM public.job_applied_records WHERE job_id='${X.raceDelete}') FROM public.jobs WHERE id='${X.raceDelete}';`);
  const deleteSaveFirstRace = await raceInOrder(deleteExpr(X.raceDeleteFirst), saveDeletePassExpr(X.raceDeleteFirst, 'fw22-pass-delete-delete-first'), 'delete-before-pass');
  const deleteSaveFirstResults = deleteSaveFirstRace.results;
  const deleteSaveFirstNotices = raceNotices(deleteSaveFirstResults);
  const deleteSaveFirstState = scalar(`SELECT (deleted_at IS NOT NULL)::text||':'||(SELECT count(*) FROM public.job_applied_records WHERE job_id='${X.raceDeleteFirst}') FROM public.jobs WHERE id='${X.raceDeleteFirst}';`);
  const deleteRaceWhole = saveDeleteFirstResults.every((x) => x.code === 0) && deleteSaveFirstResults.every((x) => x.code === 0)
    && saveDeleteFirstRace.firstHeldLocks && saveDeleteFirstRace.secondWaitedForLock
    && deleteSaveFirstRace.firstHeldLocks && deleteSaveFirstRace.secondWaitedForLock
    && ![...saveDeleteFirstNotices, ...deleteSaveFirstNotices].some((x) => x.includes('deadlock'))
    && saveDeleteFirstNotices[0].startsWith('ok|') && saveDeleteFirstNotices[1].includes('JOB_HAS_FIELD_WORK')
    && saveDeleteFirstState === 'in_progress:1'
    && deleteSaveFirstNotices[0].startsWith('ok|') && deleteSaveFirstNotices[1].includes('FIELD_WORK_JOB_NOT_FOUND')
    && deleteSaveFirstState === 'true:0';
  caseResult('18g-delete', 'pass races with delete in both lock orders', 'no deadlock; pass-first preserves one whole pass and refuses delete; delete-first removes the job and refuses the pass',
    `pass_first=${saveDeleteFirstNotices}; state=${saveDeleteFirstState}; delete_first=${deleteSaveFirstNotices}; state=${deleteSaveFirstState}; locks=${saveDeleteFirstRace.firstHeldLocks}/${saveDeleteFirstRace.secondWaitedForLock},${deleteSaveFirstRace.firstHeldLocks}/${deleteSaveFirstRace.secondWaitedForLock}`,
    deleteRaceWhole);

  // Shared load race: one pass on X versus close Y locks both jobs in sorted order before load.
  const sharedLoad = rpc(USERS.admin, `public.confirm_field_load('${X.loadRaceShared}'::uuid,'${X.vehicle}'::uuid,'[UNDO] Applicator',20,0,0,'ran_dry',ARRAY['${X.raceSharedA}'::uuid,'${X.raceSharedB}'::uuid],${q(JSON.stringify([c(X.productX,1,'gal',X.raceSharedA)]))}::jsonb,'fw22-shared-load')`, { commit: true });
  assert.ok(sharedLoad.startsWith('ok|'), sharedLoad);
  const sharedPassY = createOnePass(X.raceSharedB, X.loadRaceShared, X.fieldClean, 10, 'fw22-shared-y-base');
  const sharedPassExpr = `SELECT public.save_field_work_pass('${X.raceSharedA}'::uuid,${q(JSON.stringify(passPayload({ field: X.fieldRace, acres: 1, segments: [saveSegment(X.loadRaceShared,1)] })))}::jsonb,NULL,NULL,NULL,'fw22-shared-pass-race') INTO r;`;
  const sharedCloseExpr = `SELECT public.close_field_job('${X.raceSharedB}'::uuid,'fw22-shared-close-race') INTO r;`;
  const sharedRace = await race(sharedPassExpr, sharedCloseExpr, 'shared-pass-close');
  const sharedFinal = scalar(`SELECT (SELECT status FROM public.jobs WHERE id='${X.raceSharedA}')||':'||(SELECT status FROM public.jobs WHERE id='${X.raceSharedB}')||':'||(SELECT count(*) FROM public.job_applied_record_segments WHERE load_id='${X.loadRaceShared}');`);
  caseResult('18h', 'shared-load pass on X races with close on Y', 'no deadlock; sorted lock set; X pass stays whole and Y either completes or remains open with whole pass',
    `exit=${sharedRace.map((x) => x.code)}; notices=${raceNotices(sharedRace)}; passY=${sharedPassY.raw}; final=${sharedFinal}`,
    sharedRace.every((x) => x.code === 0) && !raceNotices(sharedRace).some((x) => x.includes('deadlock'))
      && sharedFinal === 'in_progress:completed:2');

  // Close vs legacy at_completion complete_job (same record-number advisory lock, no Taha function edits).
  const legacyJob = u('ef');
  const legacyLoad = confirmLoad(X.raceLegacy, X.loadRaceLegacy, { product: X.productX, amount: 1, finished: 10 });
  assert.ok(legacyLoad.startsWith('ok|'), legacyLoad);
  const legacyPass = createOnePass(X.raceLegacy, X.loadRaceLegacy, X.fieldRace, 2, 'fw22-legacy-close-base');
  const legacyCompleteExpr = `SELECT public.complete_job('${legacyJob}'::uuid,'{}'::jsonb,'${USERS.admin}'::uuid,'fw22-legacy-complete-race') INTO r;`;
  const closeLegacyExpr = `SELECT public.close_field_job('${X.raceLegacy}'::uuid,'fw22-close-legacy-race') INTO r;`;
  const closeLegacyRace = await race(closeLegacyExpr, legacyCompleteExpr, 'close-legacy-complete');
  const legacyState = scalar(`SELECT status FROM public.jobs WHERE id='${legacyJob}';`);
  const batchCloseState = scalar(`SELECT (SELECT status FROM public.jobs WHERE id='${X.raceLegacy}')||':'||
    (SELECT count(*) FROM public.application_records WHERE source_type='job' AND source_id='${X.raceLegacy}' AND job_applied_record_id IS NOT NULL);`);
  const closeLegacyNotices = raceNotices(closeLegacyRace);
  caseResult('18i', 'field close races with legacy complete_job record-number lock', 'both requests finish without deadlock; at_completion job still completes on legacy writer',
    `exit=${closeLegacyRace.map((x) => x.code)}; notices=${closeLegacyNotices}; batch=${batchCloseState}; legacy=${legacyState}`,
    closeLegacyRace.every((x) => x.code === 0) && !closeLegacyNotices.some((x) => x.includes('deadlock'))
      && closeLegacyNotices.every((x) => x.startsWith('ok|')) && batchCloseState === 'completed:1' && legacyState === 'completed');

  // Re-check settlements 1-6, 8-11, 15-24. Expectations are contract/scenario values.
  const oneChild = scalar(`SELECT count(*) FROM public.job_applied_record_fields WHERE application_record_id='${passA.result.record_id}';`);
  const oneChildDirect = statementProbe(USERS.admin,
    `DELETE FROM public.job_applied_record_fields WHERE application_record_id='${passA.result.record_id}'`, 'FIELD_WORK_RPC_REQUIRED');
  const cascadePass = createPass(X.cascade, null, 0, [], 'fw22-cascade-zero-note', USERS.admin, { note: '[UNDO] zero-acre note-only entry' });
  assert.ok(cascadePass.raw.startsWith('ok|'), cascadePass.raw);
  const cascadeJar = cascadePass.result.record_id;
  const legacyMoveJar = u('f18');
  psql(`INSERT INTO public.job_applied_records(id,job_id,applicator_id,application_date,applied_acres,created_by)
      VALUES ('${legacyMoveJar}','${u('ef')}','${FIELD_APP}',current_date,0,'${USERS.admin}');
    INSERT INTO public.job_applied_record_fields(application_record_id,field_id,applied_acres)
      VALUES ('${legacyMoveJar}','${X.fieldCascade}',0);`);
  const oldParentMove = statementProbe(USERS.admin,
    `UPDATE public.job_applied_records SET job_id='${u('ef')}' WHERE id='${passA.result.record_id}'`, 'FIELD_WORK_RPC_REQUIRED');
  const newParentMove = statementProbe(USERS.admin,
    `UPDATE public.job_applied_records SET job_id='${X.flagOff}' WHERE id='${legacyMoveJar}'`, 'FIELD_WORK_RPC_REQUIRED');
  const cascadeDelete = psql(`DELETE FROM public.jobs WHERE id='${X.cascade}';`, { allowFailure: true });
  const cascadeRows = scalar(`SELECT (SELECT count(*) FROM public.job_applied_records WHERE id='${cascadeJar}')||':'||
    (SELECT count(*) FROM public.job_applied_record_fields WHERE application_record_id='${cascadeJar}');`);
  caseResult('S1+S19', 'one-child invariant, both-parent guard and parentless cascade',
    'one JARF exists; direct batch child delete and OLD/NEW batch-parent moves refuse; zero-acre batch parent cascade is not blocked',
    `children=${oneChild}; direct_delete=${oneChildDirect}; old_move=${oldParentMove}; new_move=${newParentMove}; cascade_exit=${cascadeDelete.status}; cascade_rows=${cascadeRows}`,
    oneChild === '1' && oneChildDirect.includes('FIELD_WORK_RPC_REQUIRED') && oldParentMove.includes('FIELD_WORK_RPC_REQUIRED')
      && newParentMove.includes('FIELD_WORK_RPC_REQUIRED') && cascadeDelete.status === 0 && cascadeRows === '0:0');

  const recompute = scalar(`SELECT applied_acres FROM public.jobs WHERE id='${X.duplicate}';`);
  caseResult('S2', 'review recomputes stored applied acres', 'remove, clear and keep immediately set the stored duplicate-job total to 49, 98 and 98',
    `duplicate_job=${recompute}; removed=${removedTotal}; cleared=${clearedTotal}; kept=${keptState}`,
    recompute === '98' && removedTotal === '49' && clearedTotal === '98' && keptState === '98:kept:4');

  const scopedProof = ok(rpc(USERS.admin, `public.get_job_proof_data('${X.s4b}'::uuid,'${X.customer}'::uuid)`), 'S3 batch proof reader');
  const proofB = scopedProof.fields.find((f) => f.field_id === X.fieldB);
  const extraProof = ok(rpc(USERS.admin, `public.get_job_proof_data('${X.extras}'::uuid,'${X.thirdCustomer}'::uuid)`), 'named extra proof for stored payer');
  const otherExtraProof = ok(rpc(USERS.admin, `public.get_job_proof_data('${X.extras}'::uuid,'${X.customer}'::uuid)`), 'named extra proof for other payer');
  caseResult('S3', 'batch customer proof uses recorded acres and stored extra-field payer',
    'S4b field B=110 recorded acres; the no-split extra appears to its spray-date fallback payer (field owner), not another payer; no planned-acre fallback',
    `fieldB=${JSON.stringify(proofB)}; stored_payer=${JSON.stringify(extraProof.fields)}; other_payer=${JSON.stringify(otherExtraProof.fields)}`,
    proofB?.acres === 110 && extraProof.fields.some((f) => f.field_id === X.fieldExtraEligible && f.acres === 2)
      && !otherExtraProof.fields.some((f) => f.field_id === X.fieldExtraEligible)
      && !extraProof.fields.some((f) => f.field_id === X.fieldExtraIneligible));

  const versionA = scalar(`SELECT entry_version FROM public.job_applied_records WHERE id='${passA.result.record_id}';`);
  const retryVersionNow = scalar(`SELECT entry_version FROM public.job_applied_records WHERE id='${retryResult.record_id}';`);
  const linkVersion = scalar(`SELECT entry_version FROM public.job_applied_records WHERE id='${notePass.result.record_id}';`);
  const reviewRows = scalar(`SELECT count(*) FROM public.job_applied_record_reviews WHERE application_record_id='${d2.result.record_id}';`);
  caseResult('S4', 'versioned save, office link, and append-only review history',
    'edited save, office link and each review bump the version; remove/clear/keep leave 3 append-only events; history writes are denied and trigger-protected',
    `S4b_version=${versionA}; edited_retry_version=${retryVersionNow}; linked_note_version=${linkVersion}; duplicate_history=${reviewRows}; authenticated_direct_edit=${historyEdit}; owner_guard_edit=${historyGuardEdit}`,
    versionA === '1' && retryVersionNow === '2' && linkVersion === '2' && reviewRows === '3'
      && historyEdit.includes('permission denied for table job_applied_record_reviews')
      && historyGuardEdit.includes('FIELD_WORK_REVIEW_HISTORY_APPEND_ONLY'));

  const loadAddJob = doneBooking.job_id;
  const addLoad = rpc(USERS.admin, `public.add_to_field_load('${X.loadJobDone}'::uuid,'${revision(X.loadJobDone)}'::uuid,${q(JSON.stringify([c(X.productY,1,'gal',loadAddJob)]))}::jsonb,'fw22-load-add-snapshot')`);
  const loadAddSnapshot = scalar(`SELECT source||':'||customer_tier||':'||unit_price_cents FROM public.field_job_price_snapshots WHERE job_id='${loadAddJob}' AND product_id='${X.productY}';`);
  caseResult('S5', 'a load add is refused and captures no price',
    'adding a non-recipe product to a mixed tank returns FIELD_LOAD_ADD_BLOCKED and writes no load_add snapshot',
    `add=${addLoad.slice(0, 200)}; snapshot=${loadAddSnapshot}`,
    addLoad.includes('FIELD_LOAD_ADD_BLOCKED') && loadAddSnapshot === '');

  const captureDate = scalar(`SELECT field_price_captured_on::text FROM public.jobs WHERE id='${X.s4b}';`);
  psql(`DO $pricing$
    DECLARE v_admin uuid := '${USERS.admin}'; v_pricing jsonb;
    BEGIN
      PERFORM set_config('request.jwt.claims',json_build_object('sub',v_admin,'role','authenticated')::text,true);
      PERFORM set_config('request.jwt.claim.sub',v_admin::text,true);
      v_pricing := public.preview_product_pricing_changes('product_page',NULL,jsonb_build_array(
        jsonb_build_object('product_id','${X.productX}','row_version',(SELECT pricing_version FROM public.products WHERE id='${X.productX}'),
          'pricing_mode','price_driven','new_cost','5.00','tier1_price','99.99','tier2_price','99.99','tier3_price','99.99'),
        jsonb_build_object('product_id','${X.productY}','row_version',(SELECT pricing_version FROM public.products WHERE id='${X.productY}'),
          'pricing_mode','price_driven','new_cost','5.00','tier1_price','99.99','tier2_price','99.99','tier3_price','99.99')
      ),v_admin,'fw22-catalog-price-preview');
      IF v_pricing->>'status' <> 'previewed' OR v_pricing->>'apply_allowed' <> 'true' THEN
        RAISE EXCEPTION 'catalog price fixture was not previewed: %',v_pricing;
      END IF;
      PERFORM public.apply_product_pricing_change_set((v_pricing->>'change_set_id')::uuid,
        v_pricing->>'request_fingerprint',v_admin,'fw22-catalog-price-apply');
    END $pricing$;`);
  const snapXStable = scalar(`SELECT customer_tier||':'||unit_price_cents||':'||source FROM public.field_job_price_snapshots WHERE job_id='${X.s4b}' AND product_id='${X.productX}';`);
  const snapYStable = scalar(`SELECT customer_tier||':'||unit_price_cents||':'||source FROM public.field_job_price_snapshots WHERE job_id='${X.s4b}' AND product_id='${X.productY}';`);
  const fractionalCent = attempt(USERS.admin, 'v:=public._field_work_price_cents(1.005)::text;');
  const wholeCent = attempt(USERS.admin, 'v:=public._field_work_price_cents(1.01)::text;');
  caseResult('S6', 'first-spray selected prices remain frozen in integer cents',
    'tier 2 X=2345 cents and Y=2002 cents are captured once with a date and survive later catalog edits; a catalog price of 1.005 refuses, 1.01 captures 101',
    `captured_on=${captureDate}; X=${snapXStable}; Y=${snapYStable}; edited_catalog_tier2=9999; fractional=${fractionalCent}; whole=${wholeCent}`,
    !!captureDate && snapXStable === '2:2345:first_spray' && snapYStable === '2:2002:first_spray'
      && fractionalCent.includes('FIELD_PRICE_NOT_WHOLE_CENTS') && wholeCent === 'ok|101');

  const proofFullClosure = proofClosure.fields.find((f) => f.field_id === X.fieldFullClosure);
  caseResult('S8', 'full closure can answer a field without a pass',
    'full closure of the planned no-pass field reports 0 acres with source=closed while the sprayed field reports 69',
    `no_pass_field=${JSON.stringify(proofFullClosure)}; closure_fields=${JSON.stringify(proofClosure.fields)}`,
    proofFullClosure?.acres === 0 && proofFullClosure?.acres_source === 'closed'
      && proofClosure.fields.some((f) => f.field_id === X.fieldClosure && f.acres === 69));

  const outstandingWork = ok(rpc(USERS.admin, `public.get_field_job_work('${X.closure}'::uuid)`), 'outstanding state');
  const latestClosureField = outstandingWork.fields.find((f) => f.field_id === X.fieldClosure);
  caseResult('S9', 'latest-pass outstanding acres are distinct from closure',
    'the latest pass reports 2 left, the newer office closure clears outstanding acres and close blockers',
    `reported=${latestClosureField?.reported_acres_left}; open=${latestClosureField?.acres_left}; blockers=${JSON.stringify(outstandingWork.close_blockers)}`,
    latestClosureField?.reported_acres_left === 2 && latestClosureField?.acres_left === 0 && outstandingWork.close_blockers.length === 0);

  const activeExtra = scalar(`SELECT count(*) FROM public.job_applied_record_fields f JOIN public.job_applied_records r ON r.id=f.application_record_id WHERE r.job_id='${X.extras}' AND f.extra_field AND r.review_decision IS DISTINCT FROM 'removed';`);
  caseResult('S10', 'close scope includes planned fields and active named extras',
    'the office close completed only after both the planned field and the eligible extra were represented by active passes',
    `active_extras=${activeExtra}; proof_fields=${JSON.stringify(extraProof.fields)}; close=${extraClose}`,
    Number(activeExtra) === 1 && extraProof.fields.some((f) => f.field_id === X.fieldExtraEligible && f.acres === 2));

  const zeroClose = refuseRpc(USERS.admin, `public.close_field_job('${X.cancelLoad}'::uuid,'fw22-zero-close')`, 'FIELD_JOB_CLOSE_ZERO_ACRES');
  caseResult('S11', 'ordinary close requires positive active sprayed acres',
    'zero-acre work uses unsprayed end; unsprayed job has no legal row, legacy transfer refuses, and a no-load empty job cannot use ordinary close',
    `unsprayed_records=${noRainRecords}; transfer=${legacyTransfer}; zero_close=${zeroClose}`,
    noRainRecords === '0' && legacyTransfer.includes('BATCH') && zeroClose.includes('FIELD_JOB_CLOSE_ZERO_ACRES'));

  const removedCorrectionState = scalar(`SELECT review_decision||':'||entry_version FROM public.job_applied_records WHERE id='${correctionPass.result.record_id}';`);
  caseResult('S15', 'ever-linked state survives pass removal and correction',
    'load remains ever-linked after its pass is removed; applicator remains refused; admin correction succeeds',
    `ever_linked=${linkedEver}; removed_pass=${removedCorrectionState}; app_after_remove=${appAfterRemoval}; admin_after_remove=${adminAfterRemoval.startsWith('ok|')}; sprayed_revision=${sprayedStayed}`,
    linkedEver === 'true' && removedCorrectionState === 'removed:2'
      && appAfterRemoval.includes('FIELD_LOAD_LINKED_CORRECTION_ADMIN') && adminAfterRemoval.startsWith('ok|')
      && sprayedStayed === correctionR1);

  const s4bAmounts = legalBValues;
  caseResult('S16', 'legal application rate derives amounts from the effective sprayed revision',
    'S4b load ratios and carrier rate yield product X=10 gal and product Y=13.125 gal on the 110-acre pass',
    `legal_products=${JSON.stringify(s4bAmounts)}; segments=${bSegments}; active_acres=${activeS4b}`,
    JSON.stringify(s4bAmounts) === JSON.stringify([['[UNDO] Work Product X',10],['[UNDO] Work Product Y',13.125]])
      && bSegments === '2:110' && activeS4b === '228');

  const legalPassLinks = scalar(`SELECT count(*)||':'||count(DISTINCT job_applied_record_id)||':'||count(*) FILTER (WHERE job_applied_record_id IS NULL)
    FROM public.application_records WHERE source_type='job' AND source_id='${X.s4b}';`);
  caseResult('S17', 'each positive pass has one unique legal-record link',
    'three active positive passes close to three unique legal rows and none has a null pass link',
    `active_passes=3; linked_legal_rows=${legalPassLinks}; status=${closedS4b}`,
    legalPassLinks === '3:3:0' && closedS4b === '3:completed');

  caseResult('S18', 'legacy billing cannot transfer either completed batch path',
    'legacy transfer refuses both sprayed and unsprayed completed batch jobs; 2.1 direct blend-ticket invoice gate remains covered by its unchanged prover',
    `sprayed_transfer=${sprayedTransfer}; unsprayed_transfer=${legacyTransfer}`,
    sprayedTransfer.includes('BATCH') && legacyTransfer.includes('BATCH'));

  const doneReplayInput = savePass(X.s4b, passA.payload, 'fw22-s4b-a');
  psql(`UPDATE public.jobs SET completed_at=now()-interval '6 days' WHERE id='${X.s4b}';`);
  const closedReplay = rpc(FIELD_APP, doneReplayInput);
  const wrongActorReplay = refuseRpc(USERS.admin, doneReplayInput);
  const closedReplayRows = scalar(`SELECT count(*) FROM public.job_applied_records WHERE job_id='${X.s4b}';`);
  caseResult('S20', 'receipt replay requires its actor and current seven-day read scope',
    'same applicator can replay its exact pass receipt six days after close; another actor is refused; no duplicate pass appears',
    `same_actor_replay_equal=${closedReplay === passA.raw}; other_actor=${wrongActorReplay}; rows=${closedReplayRows}`,
    closedReplay === passA.raw && !wrongActorReplay.startsWith('ok|') && closedReplayRows === '3');

  caseResult('S21', 'concurrent identical requests replay after the sorted job lock',
    'two real sessions using the same actor and key return success and create one two-acre pass',
    `notices=${sameNotices}; sessions=${sameRace.map((x) => x.code)}; rows=${samePassCount}; acres=${scalar(`SELECT applied_acres FROM public.jobs WHERE id='${X.raceSaveClose}';`)}`,
    sameRace.every((x) => x.code === 0) && samePassCount === '1' && sameNotices.every((x) => x.startsWith('ok|')));

  caseResult('S22', 'shared-load writers lock all jobs and loads in sorted order',
    'shared-load pass on X races close on Y with no deadlock; X remains open, Y closes, and both whole segments persist',
    `sessions=${sharedRace.map((x) => x.code)}; notices=${raceNotices(sharedRace)}; final=${sharedFinal}`,
    sharedRace.every((x) => x.code === 0) && !raceNotices(sharedRace).some((x) => x.includes('deadlock'))
      && sharedFinal === 'in_progress:completed:2');

  caseResult('S23', 'real booking hold, draw and sibling balances are captured',
    'quote-section scheduler produces sibling jobs with draw and hold rows; actual rows are recorded before, after sprayed close and after unsprayed end for Taha comparison',
    `jobs=${bookedSprayed.job_id}:${bookedUnsprayed.job_id}; before_counts=${bookingBeforeCounts}; before=${bookingBefore}; after_sprayed=${bookingAfterSprayed}; after_unsprayed=${bookingAfterUnsprayed}`,
    bookedClose.startsWith('ok|') && unsprayedBookedEnd.startsWith('ok|')
      && bookingBeforeCounts.split(':').every((x) => Number(x) >= 2));

  const legalProduct = scalar(`SELECT product_data->0->>'epa_registration' FROM public.application_records WHERE job_applied_record_id='${cleanPass.result.record_id}';`);
  const previewProduct = scalarRpc(USERS.admin, `SELECT public.get_field_spray_record('${X.clean}'::uuid,'${X.fieldClean}'::uuid)->0->'product_data'->0->>'epa_registration'`);
  psql(`UPDATE public.products SET epa_registration='123456-78901' WHERE id='${X.productX}';`);
  const catalogProduct = scalar(`SELECT epa_registration FROM public.products WHERE id='${X.productX}';`);
  const legalAfterCatalogEdit = scalar(`SELECT product_data->0->>'epa_registration' FROM public.application_records WHERE job_applied_record_id='${cleanPass.result.record_id}';`);
  caseResult('S24', 'EPA preview matches close-time legal record and remains frozen',
    'preview and legal record show EPA-X at close; changing the catalog to a valid new EPA number leaves the legal record EPA-X',
    `preview=${previewProduct}; legal=${legalProduct}; catalog_after=${catalogProduct}; after_edit=${legalAfterCatalogEdit}`,
    previewProduct === 'EPA-X' && legalProduct === 'EPA-X' && catalogProduct === '123456-78901' && legalAfterCatalogEdit === 'EPA-X');

  // The cases above stop before Field 2.5, which replaces the close. The last two run on everything after it as well.
  const rest = [
    ...chain.filter((x) => x >= FIELD_25).map((name) => ({ name, local: true })),
    ...tail.filter((x) => path.basename(x) >= FIELD_25).map((file) => ({ name: path.basename(file), file })),
  ].sort((x, y) => (x.name < y.name ? -1 : 1));
  for (const m of rest) {
    const sql = m.local ? readFileSync(path.join(ROOT, 'supabase', 'migrations', m.name), 'utf8') : git(['show', `${stagingHead}:${m.file}`]);
    applySql(sql.replaceAll('\r\n', '\n'), `current migration ${m.name}`);
    recordApplied(m.name);
    say(`CURRENT_MIGRATION_APPLY_OK ${m.name}`);
  }
  proveProductAfterMixing();
}

// Runs on the full current schema, 2.5 included.
// Mason 2026-12-06 ("Block adds after mixing"): product wanted after a tank is mixed goes in a new tank that takes the
// leftover. Both jobs run through the real load, pass and close calls, each on its own rig. Rescued from the unmerged
// claude/field22-taha-meds (its M2 and M2b), whose rule let a yard top-up onto the mixed tank; that rule was replaced.
function proveProductAfterMixing() {
  const run = ({ n, fields, sprayFirst }) => {
    const ids = { job: u(`e${n}0`), rig: u(`e${n}1`), l1: u(`e${n}2`), l2: u(`e${n}3`), fields: fields.map((_, i) => u(`e${n}${4 + i}`)) };
    psql(`INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${ids.rig}','[UNDO] After-mix Rig ${n}','ground','active');
      INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES
        ${fields.map((acres, i) => `('${ids.fields[i]}','${X.customer}','[UNDO] After-mix Field ${n}-${i}',${acres},true,'IA')`).join(',')};
      INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season) VALUES
        ('${ids.job}','FW22-TU${n}','${X.customer}',current_date,'scheduled','${USERS.applicator}','${ids.rig}',${fields.reduce((x, y) => x + y, 0)},15,'${USERS.admin}',2026);
      INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES
        ${fields.map((acres, i) => `('${ids.job}','${ids.fields[i]}',${acres},${i})`).join(',')};`);
    assert.equal(scalar(`SELECT stock_path FROM public.jobs WHERE id='${ids.job}';`), 'batch');
    const confirm = (load, finished, product, amount) => rpc(USERS.admin, `public.confirm_field_load('${load}'::uuid,'${ids.rig}'::uuid,'[UNDO] Applicator',${finished},0,NULL,NULL,
      ARRAY['${ids.job}'::uuid],${q(JSON.stringify([c(product, amount, 'gal', ids.job)]))}::jsonb,'fw22-tu${n}-${load}')`, { commit: true });
    const pass = (field, acres, load, gauge = null) => rpc(FIELD_APP, savePass(ids.job,
      { ...passPayload({ field, acres, segments: [saveSegment(load, acres)] }), vehicle_id: ids.rig, acres_left: 0 }, `fw22-tu${n}-pass-${load}`, null, null,
      gauge && { load_id: load, observed_revision_id: revision(load), ...gauge }), { commit: true });
    const onHandY = () => Number(scalar(`SELECT sum(quantity_available) FROM public.inventory WHERE location='${MAIN}' AND product_id='${X.productY}';`));

    const load1 = confirm(ids.l1, 300, X.productX, 2);
    const mixed = revision(ids.l1);
    const yBefore = onHandY();
    const pass1 = sprayFirst ? pass(ids.fields[0], fields[0], ids.l1) : 'ok|none';
    // Tried while the tank is still in use, before any leftover is recorded, and committed so anything it wrote would show.
    const add = rpc(USERS.admin, `public.add_to_field_load('${ids.l1}'::uuid,'${mixed}'::uuid,${q(JSON.stringify([c(X.productY, 0.2, 'gal', ids.job)]))}::jsonb,'fw22-tu${n}-add')`, { commit: true });
    const untouched = revision(ids.l1) === mixed && onHandY() === yBefore;
    const leftover = rpc(USERS.admin, `public.record_field_load_leftover('${ids.l1}'::uuid,'${mixed}'::uuid,${sprayFirst ? 300 - 15 * fields[0] : 300},'carried','fw22-tu${n}-leftover')`, { commit: true });
    const load2 = confirm(ids.l2, 0, X.productY, 0.2);
    const carried = scalar(`SELECT carried_in_gallons::numeric(12,2)||':'||(carried_in_from_load_id='${ids.l1}')::text FROM public.field_loads WHERE id='${ids.l2}';`);
    const lastField = ids.fields.at(-1);
    const pass2 = pass(lastField, fields.at(-1), ids.l2, { leftover_gallons: 0, disposition: 'ran_dry' });
    const close = rpc(USERS.admin, `public.close_field_job('${ids.job}'::uuid,'fw22-tu${n}-close')`, { commit: true });
    const filed = scalar(`SELECT string_agg(jf.sort_order||' '||(CASE e->>'product_id' WHEN '${X.productX}' THEN 'X' WHEN '${X.productY}' THEN 'Y' ELSE '?' END)
        ||' '||round((e->>'rate_per_acre')::numeric,4)||'@'||round((e->>'quantity')::numeric,4),', ' ORDER BY jf.sort_order,e->>'product_id')
      FROM public.application_records ar JOIN public.job_applied_record_fields f ON f.application_record_id=ar.job_applied_record_id
      JOIN public.job_fields jf ON jf.job_id=ar.source_id AND jf.field_id=f.field_id, jsonb_array_elements(ar.product_data) e
     WHERE ar.source_id='${ids.job}' AND ar.source_type='job';`);
    const yUsed = Math.round((yBefore - onHandY()) * 10000) / 10000;
    return { steps: { load1, pass1, leftover, load2, pass2, close }, add, untouched, carried, filed, yUsed };
  };
  const check = (label, name, expected, r, carried, filed) => caseResult(label, name, expected,
    `${Object.entries(r.steps).map(([k, v]) => `${k}=${v.startsWith('ok|') ? 'ok' : v.slice(0, 200)}`).join('; ')}; add=${r.add.slice(0, 80)}; untouched=${r.untouched}; carried=${r.carried}; filed=${r.filed}; y_used=${r.yUsed}`,
    Object.values(r.steps).every((v) => v.startsWith('ok|')) && !r.add.startsWith('ok|') && r.add.includes('FIELD_LOAD_ADD_BLOCKED') && r.untouched
      && r.carried === carried && r.filed === filed && r.yUsed === 0.2);

  check('TU1', 'yard top-up: product wanted before any spraying goes in a new tank that takes the whole mixed tank',
    'adding to the mixed tank refuses FIELD_LOAD_ADD_BLOCKED and changes nothing; a new tank (no fresh water, 0.2 gal Y) takes all 300 gal; 20 ac at 15 gal/ac closes and files X 0.1 x 20 = 2 and Y 0.01 x 20 = 0.2, exactly what went in',
    run({ n: '1', fields: [20], sprayFirst: false }), '300.00:true', '0 X 0.1000@2.0000, 0 Y 0.0100@0.2000');
  check('TU2', 'mid-tank addition: product wanted after half the tank is sprayed goes in a new tank that takes the leftover',
    'adding to the sprayed tank refuses FIELD_LOAD_ADD_BLOCKED and changes nothing; the new tank takes the 150 gal left; close files X 0.1 x 10 = 1 on each field and Y 0.02 x 10 = 0.2 on the second only',
    run({ n: '2', fields: [10, 10], sprayFirst: true }), '150.00:true', '0 X 0.1000@1.0000, 1 X 0.1000@1.0000, 1 Y 0.0200@0.2000');
}

try {
  mkdirSync(PROOF_DIR, { recursive: true });
  say(`FIELD_WORK_ENTRIES_PROOF_START migration=${CANDIDATE} sha256=${HASH} container=${NAME}`);
  await prove();
  for (const item of CASES) assert.ok(item.pass, `case ${item.number} failed`);
  say(`FIELD_WORK_ENTRIES_PROOF_PASS cases=${CASES.length} sha256=${HASH}`);
} catch (error) {
  say(`FIELD_WORK_ENTRIES_PROOF_FAIL ${error?.stack ?? error}`);
  process.exitCode = 1;
} finally {
  try { removeContainer(); } catch (error) { say(`CONTAINER_CLEANUP_FAIL ${error?.message ?? error}`); process.exitCode = 1; }
  const results = `# Field work entries proof results\n\n| Case | Expected | Observed | Result |\n|---|---|---|---|\n${CASES.map((x) => `| ${x.number} ${x.name} | ${x.expected.replaceAll('|','\\|')} | ${x.observed.replaceAll('|','\\|')} | ${x.pass ? 'PASS' : 'FAIL'} |`).join('\n')}\n`;
  writeFileSync(path.join(PROOF_DIR, 'expected-vs-observed.md'), results, 'utf8');
  writeFileSync(LOG_PATH, `${OUT.join('\n')}\n`, 'utf8');
}
