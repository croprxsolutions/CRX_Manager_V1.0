#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270505080000_rig_carry_in.sql.
 * Contract: docs/plans/2026-12-29-tank-carry-in-named-CONTRACT.md.
 *
 * Builds the production baseline plus every earlier migration of this checkout in a container with no network. Before the
 * candidate it shows what the job list says beside what Confirm then takes. After it, each case reads the rig, confirms the next
 * tank as the real caller, and compares the two; the expected products and amounts are written out by hand, so the read and the
 * helper it uses cannot be wrong together. Then who may ask, a lost reply, two tablets at once, and the undo. Invented data only.
 *
 *   node scripts/smoke/prove-field-rig-carry-in-real-schema.mjs
 *
 * RIG_CARRY_CONTAINER=<name> keeps the container and a template `rci_base` (the state just before the candidate); a later run with
 * the same name starts again from it, and stops if an earlier migration, the baseline or the harness changed since.
 * RIG_CARRY_LOG=<file> also writes the whole output there.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const KEEP = process.env.RIG_CARRY_CONTAINER;
if (KEEP) process.env.UNDO_PATHS_CONTAINER = KEEP;
const { applyAsOneMessage, attempt, buildContainer, claims, docker, id, NAME, psql, removeContainer, ROOT, scalar: val, seedUsers, USERS } = await import('./undo-paths/harness.mjs');

const STEM = '20270505080000_rig_carry_in';
const FILE = path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'field-rig-carry-in-reverse.sql');
const SMOKE = path.join(ROOT, 'scripts', 'smoke', 'smoke-rig-carry-in.sql');
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const OUT = []; const CASES = [];
const say = (line) => { OUT.push(line); console.log(line); };
const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
let seq = 0xb000;
const nid = () => id((seq++).toString(16));
const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APP } = USERS;
const [APP2, REP_NO_JOBS, REP_NO_MIXER, APP_NO_MIXER, ADMIN_NO_MIXER, INACTIVE, OFFICE, APP_NO_JOBS] = Array.from({ length: 8 }, nid);
const [CUSTOMER, X, Y, TWIN] = Array.from({ length: 4 }, nid);
const DAY = '2026-11-20';
let main; let shed;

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
/** A state no screen makes in one step, written straight to the rows. */
const fixture = (sql) => psql(`BEGIN; SET LOCAL session_replication_role=replica; ${sql} COMMIT;`);

const adminSql = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: sql });
/** What the template was built from: every earlier migration, the baseline and the harness, as this checkout has them. */
function fingerprint() {
  const hash = createHash('sha256');
  const add = (...parts) => hash.update(parts.at(-1)).update(readFileSync(path.join(ROOT, ...parts)));
  const files = (...dir) => readdirSync(path.join(ROOT, ...dir)).filter((name) => !name.startsWith('.')).sort();
  files('supabase', 'migrations').filter((name) => name.endsWith('.sql') && name < STEM).forEach((name) => add('supabase', 'migrations', name));
  files('supabase', 'baselines').forEach((name) => add('supabase', 'baselines', name));
  add('scripts', 'smoke', 'undo-paths', 'harness.mjs');
  return `rig-carry-in ${hash.digest('hex')}`;
}
function prepareDatabase() {
  if (KEEP && docker(['inspect', NAME], { allowFailure: true }).status === 0) {
    assert.equal(adminSql("SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname='rci_base';").stdout.trim(), fingerprint(),
      `${NAME} has no rci_base template built from this checkout, so nothing in it was touched. Remove it if it is yours, or use another name`);
    adminSql('DROP DATABASE IF EXISTS postgres WITH (FORCE);');
    adminSql('CREATE DATABASE postgres OWNER postgres TEMPLATE rci_base;');
    return;
  }
  buildContainer({ stopBefore: `${STEM}.sql` });
  seedUsers();
  if (KEEP) {
    adminSql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='postgres' AND pid<>pg_backend_pid();
      CREATE DATABASE rci_base TEMPLATE postgres; COMMENT ON DATABASE rci_base IS '${fingerprint()}';`);
  }
}

function seedShop() {
  const people = [[APP2, 'Second Applicator', 'applicator'], [REP_NO_JOBS, 'Rep No Jobs', 'sales_rep'], [REP_NO_MIXER, 'Rep No Mixer', 'sales_rep'],
    [APP_NO_MIXER, 'Applicator No Mixer', 'applicator'], [ADMIN_NO_MIXER, 'Admin No Mixer', 'admin'], [INACTIVE, 'Inactive Admin', 'admin'], [OFFICE, 'Office', 'office'],
    [APP_NO_JOBS, 'Applicator No Jobs', 'applicator']];
  psql(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES ${people.map(([uid, name, role], i) => `('${uid}','rci-${i}@example.invalid','${JSON.stringify({ full_name: `[RCI] ${name}`, role })}'::jsonb)`).join(',')};`);
  const product = (pid, name) => `('${pid}','${name}','liquid','Gal','Gal','gal',5,12.5,12.5,12.5,true,false,'EPA-${pid.slice(-4)}')`;
  fixture(`UPDATE public.profiles SET role=x.role FROM (VALUES ${people.map(([uid, , role]) => `('${uid}'::uuid,'${role}')`).join(',')}) x(id,role) WHERE profiles.id=x.id;
    UPDATE public.profiles SET is_active=(id<>'${INACTIVE}') WHERE id IN ('${people.map(([uid]) => uid).join("','")}');
    UPDATE public.profiles SET denied_pages=ARRAY['jobs'] WHERE id IN ('${REP_NO_JOBS}','${APP_NO_JOBS}');
    UPDATE public.profiles SET denied_pages=ARRAY['mixer'] WHERE id IN ('${REP_NO_MIXER}','${APP_NO_MIXER}','${ADMIN_NO_MIXER}');
    INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${CUSTOMER}','[RCI] Secret Farm',true,1);
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup,epa_registration)
      VALUES ${[product(X, 'X'), product(Y, 'Y'), product(TWIN, 'X twin')].join(',')};`);
  psql(`INSERT INTO public.warehouses(name,is_active) SELECT n,true FROM unnest(ARRAY['Main Warehouse','[RCI] Shed']) n WHERE NOT EXISTS (SELECT 1 FROM public.warehouses w WHERE w.name=n);
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      SELECT p.id,w.n,10000,0,0 FROM unnest(ARRAY['${X}','${Y}','${TWIN}']::uuid[]) p(id), unnest(ARRAY['Main Warehouse','[RCI] Shed']) w(n)
      ON CONFLICT(product_id,location) DO UPDATE SET quantity_available=10000;
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
  main = val("SELECT id::text FROM public.warehouses WHERE name='Main Warehouse';");
  shed = val("SELECT id::text FROM public.warehouses WHERE name='[RCI] Shed';");
}

/** A rig of its own per case, so one case's tank is never another's last tank. */
function mkRig(status = 'active') {
  const rig = nid();
  psql(`INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${rig}','[RCI] Rig ${rig.slice(-4)}','ground','${status}');`);
  return rig;
}
/** An open job. Its one planned line is the customer's own X when `own`. `on` leaves the job off every rig when null. */
function mkJob(on, own = false) {
  const [job, field, line] = [nid(), nid(), nid()];
  fixture(`INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${field}','${CUSTOMER}','[RCI] Field ${field.slice(-4)}',10,true,'IA');`);
  psql(`INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
      VALUES ('${job}','RCI-${job.slice(-4)}','${CUSTOMER}','${DAY}','scheduled','${APP}',${on ? q(on) : 'NULL'},10,10,'${ADMIN}',2026);
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${job}','${field}',10,0);`);
  fixture(`INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,source_vendor_id,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse)
      VALUES ('${line}','${job}','${X}',1,'gal',0.25,'gal/ac',${own},${own ? '(SELECT id FROM public.vendors WHERE is_customer_source)' : 'NULL'},500,1250,0,'Main Warehouse');`);
  return { job, field, line };
}
const put = (product, amount, unit = 'gal', more = {}) => ({ product_id: product, amount, unit, warehouse_id: main, ...more });
const mixSql = (load, rig, job, inputs, gallons, leftover, key = `mix-${load}`) =>
  `public.confirm_field_load('${load}'::uuid,'${rig}'::uuid,'[UNDO] Applicator',${gallons},0,${leftover ? `${leftover[0]},${q(leftover[1])}` : 'NULL,NULL'},ARRAY['${job.job}'::uuid],${q(JSON.stringify(inputs))}::jsonb,'${key}')`;
/** One saved tank: gallons mixed now, what went in, and [gallons, what became of the leftover] or null for not recorded. */
function mix(rig, inputs, gallons = 100, leftover = null, { job = mkJob(rig), load = nid(), actor = ADMIN } = {}) {
  call(actor, mixSql(load, rig, job, inputs, gallons, leftover), 'mix');
  return { load, job };
}
const row = (load) => JSON.parse(val(`SELECT public._field_load_public_json('${load}'::uuid)::text;`));
/** Corrects the tank's one row of `product` to `amount`; every other row stays. */
function correct(tank, amount, product = X) {
  const now = row(tank.load);
  const inputs = now.revisions.at(-1).inputs.map((input) => ({ saved_input_id: input.input_id, product_id: input.product_id, amount: input.product_id === product ? amount : input.amount, unit: input.unit, warehouse_id: input.warehouse_id }));
  call(ADMIN, `public.correct_field_load('${tank.load}'::uuid,'${now.current_revision_id}'::uuid,'scale ticket',${q(JSON.stringify(inputs))}::jsonb,'fix-${nid()}')`, 'correct');
}
const setJob = (tank, status) => fixture(`UPDATE public.jobs SET status='${status}' WHERE id='${tank.job.job}';`);

const ask = (actor, rig) => rpc(actor, `public.get_rig_carry_in(${rig === null ? 'NULL' : q(rig)}::uuid)`, false);
const trim = (n) => String(Number(Number(n).toFixed(9)));
const owner = (p) => (p.customer_supplied ? " (customer's own)" : '');
function words(raw) {
  if (!raw.startsWith('ok|')) return code(raw);
  const a = JSON.parse(raw.slice(3));
  if (a.reason !== 'CARRIED') return `${a.reason}${a.gallons === 0 && a.products.length === 0 && a.leftover_is_current === null ? '' : ' BUT NOT EMPTY'}`;
  return `${a.gallons} gal${a.leftover_is_current ? '' : ', not current'}: ${a.products.map((p) => `${p.product_name}${owner(p)} ${p.amount === null ? '?' : `${trim(p.amount)} ${p.unit}`}`).join(', ') || 'no product'}`;
}
/**
 * The next tank on the rig, saved right after the read: does it take the gallons and hold the mix the read named? Row by row, per
 * product id, owner and unit. The answer holds no product id, so the case says by hand what each is called where that is not the
 * usual name, and which of CRX's products have no known amount: those are not compared; every other amount is.
 */
function agrees(raw, rig, { names = {}, unknown = [] } = {}) {
  const said = JSON.parse(raw.slice(3));
  const newest = val(`SELECT id::text FROM public.field_loads WHERE vehicle_id='${rig}' ORDER BY confirmed_at DESC, id DESC LIMIT 1;`);
  const next = row(mix(rig, [put(Y, 1)]).load);
  if (Number(next.carried_in_gallons) !== said.gallons) return `Confirm took ${next.carried_in_gallons}, not ${said.gallons}`;
  if ((next.carried_in_from_load_id ?? '') !== (said.gallons > 0 ? newest : '')) return 'Confirm took it from another tank';
  const nameOf = { [X]: 'X', [Y]: 'Y', [TWIN]: 'X twin', ...names };
  const saved = new Map();
  for (const p of next.carried_in_mix) {
    if (Number(p.amount) === 0 || (unknown.includes(p.product_id) && !p.customer_supplied)) continue;
    const key = `${p.product_id}|${owner(p)}|${p.unit}`;
    saved.set(key, { name: `${nameOf[p.product_id]}${owner(p)}`, unit: p.unit, amount: (saved.get(key)?.amount ?? 0) + Number(p.amount) });
  }
  const notKnown = said.products.filter((p) => p.amount === null).map((p) => `${p.product_name}${owner(p)}`).sort().join(', ');
  if (notKnown !== unknown.map((product) => nameOf[product]).sort().join(', ')) return `no amount for ${notKnown || 'none'}`;
  const inTank = [...saved.values()].map((p) => `${p.name} ${trim(p.amount)} ${p.unit}`).sort().join(', ');
  const onForm = said.products.filter((p) => p.amount !== null).map((p) => `${p.product_name}${owner(p)} ${trim(p.amount)} ${p.unit}`).sort().join(', ');
  return inTank === onForm ? `Confirm took ${said.gallons}, same mix` : `the saved tank holds ${inTank || 'nothing'}, the read said ${onForm || 'nothing'}`;
}

/** What the job list says of a rig: its figure, or that no job of the rig is on it. */
function listed(actor, rig) {
  const raw = rpc(actor, `(SELECT jsonb_agg(x.carried_leftover_gallons) FROM public.get_mixable_jobs() x WHERE x.rig_id='${rig}')`, false);
  const found = JSON.parse(raw.slice(3) === '<null>' ? 'null' : raw.slice(3));
  return found === null ? 'no job on the list' : String(found[0]);
}
/** The three leftovers the old line left out. Each gives the rig and what the list said to the office and to an applicator not on the job. */
function hidden(status, openJob) {
  const rig = mkRig();
  setJob(mix(rig, [put(X, 10)], 100, [60, 'carried']), status);
  if (openJob) mkJob(rig);
  return rig;
}
function before() {
  for (const [key, name, status, openJob, office, other] of [
    ['B1', 'the source job is invoiced', 'invoiced', true, 'null', 'null'],
    ['B2', 'the source job is completed', 'completed', true, '60', 'null'],
    ['B3', 'the rig has no open job', 'completed', false, 'no job on the list', 'no job on the list'],
  ]) {
    const rig = hidden(status, openJob);
    check(key, `${name}: the list to the office and to an applicator not on it, then what Confirm takes`, `${office}, ${other}, 60`,
      `${listed(ADMIN, rig)}, ${listed(APP2, rig)}, ${row(mix(rig, [put(Y, 1)]).load).carried_in_gallons}`);
  }
}

/** [name, rig builder, what the read must say, what `agrees` is told]. Worked out by hand from what went in. */
const READS = {
  A1: ['no earlier load', () => mkRig(), 'NO_EARLIER_LOAD'],
  A2: ['last load ran dry', () => { const r = mkRig(); mix(r, [put(X, 10)], 100, [0, 'ran_dry']); return r; }, 'NOTHING_CARRIED'],
  A3: ['last leftover went to a tote', () => { const r = mkRig(); mix(r, [put(X, 10)], 100, [40, 'to_tote']); return r; }, 'NOTHING_CARRIED'],
  A4: ['last load was dry, none left', () => { const r = mkRig(); mix(r, [put(X, 10)], 0, [0, 'none']); return r; }, 'NOTHING_CARRIED'],
  A5: ['last leftover never recorded', () => { const r = mkRig(); mix(r, [put(X, 10)]); return r; }, 'NOT_RECORDED'],
  A6: ['last leftover never recorded, on a load that itself took one (Confirm flags it)', () => { const r = mkRig(); mix(r, [put(X, 10)], 100, [60, 'carried']); mix(r, [put(Y, 1)]); return r; }, 'NOT_RECORDED'],
  A7: ['same time on two loads: the greater id is the newest, whichever was saved first, and the other leftover is passed over', () => {
    const r = mkRig(); const [low, high] = [nid(), nid()];
    mix(r, [put(Y, 1)], 100, null, { load: high }); mix(r, [put(X, 10)], 100, [40, 'carried'], { load: low });
    fixture(`UPDATE public.field_loads SET confirmed_at='2026-11-20T12:00:00Z' WHERE id IN ('${low}','${high}');`); return r;
  }, 'EARLIER_NOT_COUNTED'],
  A8: ['a leftover passed over two loads back is not brought up again', () => {
    const r = mkRig(); const [low, high] = [nid(), nid()];
    mix(r, [put(Y, 1)], 100, null, { load: high }); mix(r, [put(X, 10)], 100, [40, 'carried'], { load: low });
    fixture(`UPDATE public.field_loads SET confirmed_at='2026-11-20T12:00:00Z' WHERE id IN ('${low}','${high}');`); mix(r, [put(Y, 1)]); return r;
  }, 'NOT_RECORDED'],
  A9: ['the leftover of the newest load was already taken (the taker carries an earlier time)', () => {
    const r = mkRig(); mix(r, [put(X, 10)], 100, [60, 'carried']); const taker = mix(r, [put(Y, 1)]);
    fixture(`UPDATE public.field_loads SET confirmed_at='2026-11-20T12:00:00Z' WHERE id='${taker.load}';`); return r;
  }, 'ALREADY_TAKEN'],
  C1: ['one product', () => { const r = mkRig(); mix(r, [put(X, 10)], 100, [60, 'carried']); return r; }, '60 gal: X 6 Gal'],
  C2: ['carried through two tanks: 10 X in 100, 20 of it into 80 with 5 Y, 50 of that', () => {
    const r = mkRig(); mix(r, [put(X, 10)], 100, [20, 'carried']); mix(r, [put(Y, 5)], 80, [50, 'carried']); return r;
  }, '50 gal: X 1 Gal, Y 2.5 Gal'],
  C3: ['0 gallons mixed on 60 carried in is a tank of 60', () => {
    const r = mkRig(); mix(r, [put(X, 10)], 100, [60, 'carried']); mix(r, [put(Y, 1)], 0, [30, 'carried']); return r;
  }, '30 gal: X 3 Gal, Y 0.5 Gal'],
  C4: ['the whole tank left', () => { const r = mkRig(); mix(r, [put(X, 10)], 100, [100, 'carried']); return r; }, '100 gal: X 10 Gal'],
  C5: ['the product from two warehouses is one line', () => { const r = mkRig(); mix(r, [put(X, 10), put(X, 5, 'gal', { warehouse_id: shed })], 100, [20, 'carried']); return r; }, '20 gal: X 3 Gal'],
  C6: ["the customer's own X beside CRX's, over two tanks", () => {
    const r = mkRig(); const job = mkJob(r, true);
    mix(r, [put(X, 10), put(X, 4, 'gal', { job_id: job.job, job_chemical_id: job.line })], 100, [50, 'carried'], { job });
    mix(r, [put(X, 1)], 50, [50, 'carried']); return r;
  }, "50 gal: X 3 Gal, X (customer's own) 1 Gal"],
  C7: ['two products with the same name stay two', () => { const r = mkRig(); const t = mix(r, [put(X, 10), put(TWIN, 4)], 100, [50, 'carried']);
    fixture(`UPDATE public.field_load_inputs SET product_name='X' WHERE load_id='${t.load}';`); return r; }, '50 gal: X 5 Gal, X 2 Gal', { names: { [TWIN]: 'X' } }],
  C8: ['a product renamed between two tanks is one line, under its newest name', () => {
    const r = mkRig(); const first = mix(r, [put(X, 10)], 100, [50, 'carried']);
    fixture(`UPDATE public.field_load_inputs SET product_name='X before' WHERE load_id='${first.load}';`); mix(r, [put(X, 1)], 50, [100, 'carried']); return r;
  }, '100 gal: X 6 Gal'],
  C9: ['a stock unit changed between two tanks: each unit on its own, never added', () => {
    const r = mkRig(); const first = mix(r, [put(X, 10)], 100, [50, 'carried']);
    fixture(`UPDATE public.field_load_inputs SET stock_unit='Qt',stock_amount=40 WHERE load_id='${first.load}';`); mix(r, [put(X, 1)], 50, [100, 'carried']); return r;
  }, '100 gal: X 1 Gal, X 20 Qt'],
  C10: ["the customer's own X, renamed before CRX's went in: one name for both", () => {
    const r = mkRig(); const job = mkJob(r, true);
    const first = mix(r, [put(X, 4, 'gal', { job_id: job.job, job_chemical_id: job.line })], 100, [50, 'carried'], { job });
    fixture(`UPDATE public.field_load_inputs SET product_name='X before' WHERE load_id='${first.load}';`); mix(r, [put(X, 1)], 50, [100, 'carried']); return r;
  }, "100 gal: X 1 Gal, X (customer's own) 2 Gal"],
  U1: ['more left than the tank held', () => { const r = mkRig(); mix(r, [put(X, 10)], 100, [150, 'carried']); return r; }, '150 gal: X ?', { unknown: [X] }],
  U2: ['more left than an earlier tank held', () => { const r = mkRig(); mix(r, [put(X, 10)], 100, [150, 'carried']); mix(r, [put(Y, 5)], 50, [40, 'carried']); return r; }, '40 gal: X ?, Y ?', { unknown: [X, Y] }],
  U3: ['left from a tank of 0 gallons', () => { const r = mkRig(); mix(r, [put(X, 10)], 0, [20, 'carried']); return r; }, '20 gal: X ?', { unknown: [X] }],
  U4: ['an earlier tank of 0 gallons, the same product added since: no partial sum', () => {
    const r = mkRig(); mix(r, [put(X, 10)], 0, [20, 'carried']); mix(r, [put(X, 4)], 80, [50, 'carried']); return r;
  }, '50 gal: X ?', { unknown: [X] }],
  U5: ['a unit with no conversion', () => { const r = mkRig(); mix(r, [put(X, 10, 'lb'), put(Y, 5)], 100, [50, 'carried']); return r; }, '50 gal: X ?, Y 2.5 Gal', { unknown: [X] }],
  U6: ['part of a product with no conversion: no partial sum', () => { const r = mkRig(); mix(r, [put(X, 10), put(X, 3, 'lb', { warehouse_id: shed })], 100, [50, 'carried']); return r; }, '50 gal: X ?', { unknown: [X] }],
  U7: ['no conversion two tanks back, the same product converted since', () => {
    const r = mkRig(); mix(r, [put(X, 3, 'lb')], 100, [50, 'carried']); mix(r, [put(X, 4), put(Y, 5)], 50, [50, 'carried']); return r;
  }, '50 gal: X ?, Y 2.5 Gal', { unknown: [X] }],
  U8: ['a row with no conversion corrected to zero is gone', () => { const r = mkRig(); correct(mix(r, [put(X, 3, 'lb'), put(Y, 5)], 100, [50, 'carried']), 0); return r; }, '50 gal, not current: Y 2.5 Gal'],
  U9: ['a saved row with no stock unit at all', () => {
    const r = mkRig(); const t = mix(r, [put(X, 3), put(Y, 5)], 100, [50, 'carried']);
    fixture(`UPDATE public.field_load_inputs SET stock_unit=NULL,stock_amount=NULL,conversion_missing=true WHERE load_id='${t.load}' AND product_id='${X}';`); return r;
  }, '50 gal: X ?, Y 2.5 Gal', { unknown: [X] }],
  U10: ['a stock unit changed and an earlier tank held less than was left: one line, no amount and no unit', () => {
    const r = mkRig(); const first = mix(r, [put(X, 10)], 100, [150, 'carried']);
    fixture(`UPDATE public.field_load_inputs SET stock_unit='Qt',stock_amount=40 WHERE load_id='${first.load}';`); mix(r, [put(X, 1)], 50, [100, 'carried']); return r;
  }, '100 gal: X ?', { unknown: [X] }],
  U11: ['two products with one name, only one of them with a conversion: the other keeps its amount', () => {
    const r = mkRig(); const t = mix(r, [put(X, 10, 'lb'), put(TWIN, 4)], 100, [50, 'carried']);
    fixture(`UPDATE public.field_load_inputs SET product_name='X' WHERE load_id='${t.load}';`); return r;
  }, '50 gal: X ?, X 2 Gal', { names: { [TWIN]: 'X' }, unknown: [X] }],
  S1: ['the source job is completed', () => hidden('completed', true), '60 gal: X 6 Gal'],
  S2: ['the source job is invoiced', () => hidden('invoiced', true), '60 gal: X 6 Gal'],
  S3: ['the rig has no open job', () => hidden('invoiced', false), '60 gal: X 6 Gal'],
  S4: ['the source was corrected on an open job', () => { const r = mkRig(); correct(mix(r, [put(X, 10)], 100, [60, 'carried']), 6); return r; }, '60 gal, not current: X 3.6 Gal'],
  S5: ['the same, and its job is invoiced since', () => { const r = mkRig(); const t = mix(r, [put(X, 10)], 100, [60, 'carried']); correct(t, 6); setJob(t, 'invoiced'); return r; }, '60 gal, not current: X 3.6 Gal'],
  S6: ['corrected on a closed job: the database moves the leftover to the new mix itself', () => {
    const r = mkRig(); const t = mix(r, [put(X, 10)], 200, [100, 'carried']); const rev = row(t.load).current_revision_id;
    call(APP, `public.save_field_work_pass('${t.job.job}'::uuid,${q(JSON.stringify({ applicator_id: APP, vehicle_id: r, field_id: t.job.field, start_at: `${DAY}T09:00:00-06:00`, end_at: `${DAY}T10:00:00-06:00`,
      carrier_rate_gpa: '10', crew_member_ids: [], rup_values: [], segments: [{ load_id: t.load, sprayed_revision_id: rev, observed_revision_id: rev, applied_acres: '10' }] }))}::jsonb,NULL,NULL,NULL,'pass-${nid()}')`, 'pass');
    call(ADMIN, `public.close_field_job('${t.job.job}'::uuid,'close-${t.load}')`, 'close');
    call(ADMIN, `public.start_field_job_correction('${t.job.job}'::uuid,'proof','start-${t.load}')`, 'start correction');
    correct(t, 6); return r;
  }, '100 gal: X 3 Gal'],
  S7: ['a tank further back was corrected after its leftover was taken', () => {
    const r = mkRig(); const first = mix(r, [put(X, 10)], 100, [20, 'carried']); mix(r, [put(Y, 5)], 80, [50, 'carried']); correct(first, 6); return r;
  }, '50 gal: X 0.6 Gal, Y 2.5 Gal'],
  S8: ['every product corrected to zero', () => { const r = mkRig(); correct(mix(r, [put(X, 10)], 100, [60, 'carried']), 0); return r; }, '60 gal, not current: no product'],
};
/**
 * `tanks` loads, each saved by the real Confirm and each taking the whole 100 gallons of the one before: 10 X in the oldest, 1 Y in
 * every later one. They share one transaction time, so the greater id is the newest, as Confirm itself orders them.
 */
function longChain(tanks) {
  const rig = mkRig(); const job = mkJob(rig);
  const loads = Array.from({ length: tanks }, nid);
  const raw = attempt(ADMIN, `SET LOCAL ROLE authenticated; ${loads.map((load, i) => `PERFORM ${mixSql(load, rig, job, [i === 0 ? put(X, 10) : put(Y, 1)], i === 0 ? 100 : 0, [100, 'carried'])};`).join('\n')} RESET ROLE; v:='saved';`, { commit: true });
  assert.equal(raw, 'ok|saved', 'a long chain of real tanks');
  assert.equal(val(`SELECT count(*) FROM public.field_loads WHERE vehicle_id='${rig}' AND carried_in_gallons=100 AND current_revision_id IS NOT NULL;`), String(tanks - 1), 'each took the whole of the one before');
  return rig;
}
const CHAINS = {
  L1: ['100 tanks behind the last one are all followed', () => longChain(101), '100 gal: X 10 Gal, Y 100 Gal'],
  L2: ['one tank more: the oldest is not followed, so its product is missing and no amount is given', () => longChain(102), '100 gal: Y ?', { unknown: [Y] }],
};
function after() {
  for (const [key, [name, build, expected, told]] of Object.entries({ ...READS, ...CHAINS })) {
    const rig = build();
    const raw = ask(ADMIN, rig);
    check(key, name, expected, words(raw));
    check(`${key}c`, 'then the next tank', `Confirm took ${Number.parseFloat(expected) || 0}, same mix`, agrees(raw, rig, told));
  }
}

function whoMayAsk() {
  const rig = hidden('invoiced', false);
  const all = '60 gal: X 6 Gal';
  for (const [key, who, uid, expected] of [['P1', 'admin', ADMIN, all], ['P2', 'sales rep', REP, all], ['P3', 'applicator on the source job', APP, all], ['P4', 'applicator not on it', APP2, all],
    ['P5', 'admin with the Mixer page on the off list', ADMIN_NO_MIXER, all], ['P6', 'sales rep, Job Schedule off', REP_NO_JOBS, 'INSUFFICIENT_ROLE'], ['P7', 'sales rep, Mixer Tablet off', REP_NO_MIXER, 'PAGE_ACCESS_DENIED'],
    ['P8', 'applicator, Mixer Tablet off', APP_NO_MIXER, 'PAGE_ACCESS_DENIED'], ['P9', 'driver', DRIVER, 'INSUFFICIENT_ROLE'], ['P10', 'office', OFFICE, 'INSUFFICIENT_ROLE'], ['P11', 'inactive admin', INACTIVE, 'INSUFFICIENT_ROLE']]) {
    check(key, who, expected, words(ask(uid, rig)));
  }
  const direct = (role) => (/permission denied|AUTH_REQUIRED/.exec(psql(`BEGIN; SET LOCAL ROLE ${role}; SELECT public.get_rig_carry_in('${rig}'); ROLLBACK;`, { allowFailure: true }).stderr) ?? ['ANSWERED'])[0];
  check('P12', 'signed out, the service login, and a login with no person', 'permission denied, permission denied, AUTH_REQUIRED', ['anon', 'service_role', 'authenticated'].map(direct).join(', '));
  check('P13', 'a rig out of use, an unknown one, none', 'FIELD_LOAD_RIG_INVALID, FIELD_LOAD_RIG_INVALID, FIELD_LOAD_RIG_INVALID', [mkRig('inactive'), nid(), null].map((r) => code(ask(ADMIN, r))).join(', '));
  const raw = ask(APP2, rig); const said = JSON.parse(raw.slice(3));
  check('P14', 'the whole answer: its keys, and no farm, job number, tank id or warehouse in it', 'gallons,leftover_is_current,products,reason | amount,customer_supplied,product_name,unit | clean',
    `${Object.keys(said).sort()} | ${Object.keys(said.products[0]).sort()} | ${/Secret|RCI-|Warehouse|[0-9a-f]{8}-/.test(raw) ? 'LEAKS' : 'clean'}`);
  check('P15', 'applicator, Job Schedule off: answered, and Confirm lets them mix too', `${all}, ok`, `${words(ask(APP_NO_JOBS, rig))}, ${code(rpc(APP_NO_JOBS, mixSql(nid(), rig, mkJob(rig), [put(Y, 1)], 100, null), false))}`);
}

const count = (sql) => val(`SELECT count(*) FROM ${sql};`);
function lostReply() {
  const rig = mkRig(); mix(rig, [put(X, 10)], 100, [60, 'carried']);
  const [job, load] = [mkJob(rig), nid()];
  const sql = mixSql(load, rig, job, [put(Y, 1)], 100, null);
  const first = call(ADMIN, sql, 'first save'); const was = dataState();
  const seen = words(ask(ADMIN, rig));
  const again = call(ADMIN, sql, 'same save again');
  check('R1', 'a save whose reply was lost, sent again: the read has moved on, the reply is the first one, nothing more is taken', 'NOT_RECORDED, 60, same reply, same rows',
    `${seen}, ${again.carried_in_gallons}, ${JSON.stringify(again) === JSON.stringify(first) ? 'same reply' : 'OTHER REPLY'}, ${dataState() === was ? 'same rows' : 'ROWS CHANGED'}`);
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='mix-${load}';`);
  const late = call(ADMIN, sql, 'again after the receipt expired');
  check('R2', 'and again after its receipt expired: one tank, one draw, the 60 taken once', '60, 1 tank, 1 draw', `${late.carried_in_gallons}, ${count(`public.field_loads WHERE carried_in_from_load_id IS NOT NULL AND vehicle_id='${rig}'`)} tank, ${count(`public.inventory_transactions WHERE field_load_id='${load}'`)} draw`);
}
/** Two tablets: the first save stays open while the read runs, and closes only once it sees the second save held up by it. */
async function twoTablets() {
  const rig = mkRig(); mix(rig, [put(X, 10)], 100, [60, 'carried']);
  const [a, b] = [nid(), nid()]; const [jobA, jobB] = [mkJob(rig), mkJob(rig)];
  const run = (sql) => new Promise((resolve) => {
    const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1']);
    let err = ''; child.stderr.on('data', (d) => { err += d; }); child.on('close', (status) => resolve({ status, err })); child.stdin.end(sql);
  });
  const untilHeldUp = `RESET ROLE; SELECT pg_advisory_lock(20270503);
DO $wait$ BEGIN
  FOR i IN 1..300 LOOP
    PERFORM pg_stat_clear_snapshot();
    IF EXISTS (SELECT 1 FROM pg_stat_activity s WHERE s.wait_event_type='Lock' AND s.query LIKE '%confirm_field_load(''${b}''%' AND pg_backend_pid()=ANY(pg_blocking_pids(s.pid))) THEN RETURN; END IF;
    PERFORM pg_sleep(0.1);
  END LOOP;
  RAISE EXCEPTION 'the second save never waited for the first';
END $wait$;`;
  const save = (load, job, hold) => run(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated; SELECT ${mixSql(load, rig, job, [put(Y, 1)], 100, null)}; ${hold ? untilHeldUp : ''} COMMIT;`);
  const first = save(a, jobA, true);
  for (let i = 0; i < 100 && val("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND objid=20270503 AND granted;") !== '1'; i += 1) await new Promise((r) => { setTimeout(r, 100); });
  const during = words(ask(ADMIN, rig));
  const second = save(b, jobB, false);
  const done = await Promise.all([first, second]);
  assert.deepEqual(done.map((d) => d.status), [0, 0], done.map((d) => d.err).join('\n'));
  const [one, two] = [row(a), row(b)];
  check('R3', 'two tablets save on one rig: a read in between still says 60; the second is seen waiting for the first, which takes it, then takes 0 with the flag', '60 gal: X 6 Gal | 60 | 0 CARRIED_IN_ALREADY_TAKEN',
    `${during} | ${one.carried_in_gallons} | ${two.carried_in_gallons} ${two.review_flags.filter((flag) => flag.startsWith('CARRIED')).join(',')}`);
  check('R4', 'and the read then says what the newest tank has', 'NOT_RECORDED', words(ask(ADMIN, rig)));
}

/** Every function in public but the new one, and the ledger but its own row. */
const functionState = () => val(`SELECT (SELECT md5(string_agg(concat_ws('|',p.oid::regprocedure::text,p.prosrc,p.proowner,p.proacl::text,p.proconfig::text,p.provolatile,p.prosecdef),'#' ORDER BY p.oid::regprocedure::text)) FROM pg_proc p
    WHERE p.pronamespace='public'::regnamespace AND p.proname<>'get_rig_carry_in')||' '||(SELECT md5(string_agg(version||name,'#' ORDER BY version)) FROM supabase_migrations.schema_migrations WHERE name<>'${STEM}');`);
const present = () => val("SELECT COALESCE((SELECT md5(pg_get_functiondef(p.oid)||p.proacl::text||obj_description(p.oid,'pg_proc')) FROM pg_proc p WHERE p.oid=to_regprocedure('public.get_rig_carry_in(uuid)')),'none');");
/** The nine tables a tank or a job lives in. Others are not compared; the migration itself has no statement that writes a row. */
const dataState = () => val(`SELECT md5(${['jobs', 'field_loads', 'field_load_jobs', 'field_load_revisions', 'field_load_inputs', 'inventory', 'inventory_transactions', 'application_records', 'idempotency_keys']
  .map((t) => `COALESCE((SELECT string_agg(md5(to_jsonb(x)::text),'' ORDER BY md5(to_jsonb(x)::text)) FROM public.${t} x),'none')`).join('||')});`);
const smoke = (text = lf(SMOKE)) => (/SMOKE_[A-Z]+[^\n]*/.exec(psql(text, { allowFailure: true }).stderr) ?? ['no answer'])[0].trim();
const undo = () => { const run = psql(lf(REVERSE), { allowFailure: true }); return run.status === 0 ? 'undone' : (/RIG_CARRY_IN_REVERSE: [^\n]*/.exec(run.stderr) ?? [run.stderr])[0].trim(); };
/** The smoke against a copy of the function that answers wrong, both rolled back. */
function smokeOnWrong(right, wrong) {
  const text = lf(FILE); const from = text.indexOf('CREATE FUNCTION public.get_rig_carry_in');
  const made = text.slice(from, text.indexOf('$function$;', from) + 11);
  assert.equal(made.split(right).length, 2, `the text to break is there once: ${right}`);
  return smoke(`BEGIN;\n${made.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION').replace(right, () => wrong)}\n${lf(SMOKE)}`).startsWith('SMOKE_FAIL') ? 'caught' : 'NOT CAUGHT';
}

async function prove() {
  seedShop();
  say('--- BEFORE the migration ---');
  before();
  const [functions, data] = [functionState(), dataState()];
  check('M1', 'the smoke says the migration is not applied', 'SMOKE_PREREQ', smoke().slice(0, 12));
  const apart = psql(lf(FILE), { allowFailure: true });
  check('M2', 'run one statement at a time it is refused', 'refused, none', `${apart.status === 0 ? 'APPLIED' : 'refused'}, ${present()}`);
  const [confirm, helper] = ['public.confirm_field_load(uuid,uuid,text,numeric,numeric,numeric,text,uuid[],jsonb,text)', 'public._field_load_carried_mix(uuid,numeric)'];
  const refusedAfter = (change) => {
    const run = psql(`BEGIN; ${change}\n${lf(FILE)}\nROLLBACK;`, { allowFailure: true });
    return run.status === 0 ? 'ran' : (/RIG_CARRY_IN_PREFLIGHT: not as reviewed[^:]*: public\.(\w+)/.exec(run.stderr) ?? ['', run.stderr])[1];
  };
  const reworded = (sig, from, to) => `DO $d$ BEGIN EXECUTE replace(pg_get_functiondef('${sig}'::regprocedure), '${from}', '${to}'); END $d$;`;
  check('M3', 'it is refused when the mix helper or Confirm has another body', '_field_load_carried_mix, confirm_field_load', [
    reworded(helper, 'depth < 100', 'depth < 50'), reworded(confirm, 'CARRIED_IN_ALREADY_TAKEN', 'CARRIED_IN_TAKEN')].map(refusedAfter).join(', '));
  check('M6', 'and when either has another owner, runs as its caller, or has another search path', Array(3).fill('_field_load_carried_mix, confirm_field_load').join(', '),
    ['OWNER TO service_role', 'SECURITY INVOKER', "SET search_path = public"].flatMap((setting) => [helper, confirm].map((sig) => refusedAfter(
      `${setting.startsWith('OWNER') ? 'GRANT CREATE ON SCHEMA public TO service_role; ' : ''}ALTER FUNCTION ${sig} ${setting};`))).join(', '));
  // A login that new functions are given to by default, as a reporting login is.
  psql('CREATE ROLE proof_reporting NOLOGIN; ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO proof_reporting;');
  applyAsOneMessage(FILE);
  check('M0', 'a login that gets every new function by default cannot run it', '1 functions, extra logins: none', val("SELECT count(*)||' functions, extra logins: '||COALESCE(string_agg(DISTINCT x.login,', ') FILTER (WHERE x.login IS NOT NULL),'none') FROM pg_proc p LEFT JOIN LATERAL (SELECT a.grantee::regrole::text AS login FROM aclexplode(p.proacl) a WHERE a.grantee NOT IN (p.proowner,'authenticated'::regrole)) x ON true WHERE p.proname IN ('get_rig_carry_in');"));
  const made = present();
  check('M4', 'applying it changes no other function and no row of the nine tank and job tables', 'same, same', `${functionState() === functions ? 'same' : 'CHANGED'}, ${dataState() === data ? 'same' : 'CHANGED'}`);
  check('M5', 'applying it twice is refused', 'RIG_CARRY_IN_PREFLIGHT', (/RIG_CARRY_IN_PREFLIGHT/.exec(applyAsOneMessage(FILE, { allowFailure: true }).stderr) ?? ['ran'])[0]);

  say('--- AFTER the migration: the read, then the Confirm that follows it ---');
  after();
  say('--- Who may ask ---');
  whoMayAsk();
  say('--- Retries and two tablets ---');
  lostReply();
  await twoTablets();
  hidden('invoiced', false); ['A2', 'A7', 'A9', 'C2', 'C6', 'C10', 'U5', 'U11'].forEach((key) => READS[key][1]()); // the smoke has each reason for none, and leftovers of more than one kind, to look at
  const later = dataState();
  check('K1', 'the rolled-back smoke passes and writes nothing', 'SMOKE_PASS_ROLLBACK, same', `${smoke().split(' ')[0]}, ${dataState() === later ? 'same' : 'CHANGED'}`);
  check('K2', 'the smoke catches another choice of load, other gallons, and an extra key', 'caught, caught, caught', [
    ["FROM public.field_loads l WHERE l.vehicle_id = p_vehicle_id\n   ORDER BY l.confirmed_at DESC, l.id DESC LIMIT 1;", "FROM public.field_loads l WHERE l.vehicle_id = p_vehicle_id\n   ORDER BY l.confirmed_at, l.id LIMIT 1;"],
    ["'gallons', v_last.leftover_gallons, 'left", "'gallons', v_last.leftover_gallons + 1, 'left"],
    ["'unit', mix.unit)", "'unit', mix.unit, 'price', 1)"],
  ].map(([right, wrong]) => smokeOnWrong(right, wrong)).join(', '));
  const faults = [
    ["(v_last.id, v_last.leftover_gallons))", "(v_last.id, v_last.leftover_gallons / 2))"],
    ["mix.product_id = held.product_id AND", "mix.product_id <> held.product_id AND"],
    ["AND NOT held.unconverted AND NOT (SELECT", "AND false AND NOT (SELECT"],
    ["FROM held LEFT JOIN mix", "FROM (SELECT * FROM held WHERE false) held LEFT JOIN mix"],
    ["THEN 'EARLIER_NOT_COUNTED'", "THEN 'NOT_RECORDED'"],
    ["THEN 'ALREADY_TAKEN'", "THEN 'NOTHING_CARRIED'"],
    ["THEN 'NOTHING_CARRIED'", "THEN 'NOT_RECORDED'"],
    ["ELSE 'NOT_RECORDED' END", "ELSE 'NOTHING_CARRIED' END"],
    ["OR p.role = 'applicator')", "OR p.role IN ('applicator', 'driver', 'office'))"],
    ["AND p.role <> 'admin' AND 'mixer'", "AND p.role = 'admin' AND 'mixer'"],
  ];
  check('K3', 'and wrong amounts, amounts beside the wrong product, amounts left out, products left out, each wrong reason for none, another role let in, and the page not looked at', faults.map(() => 'caught').join(', '),
    faults.map(([right, wrong]) => smokeOnWrong(right, wrong)).join(', '));

  say('--- UNDO ---');
  psql("INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES ('29990101000000','29990101000000_later',ARRAY[]::text[]);");
  check('Z1', 'the undo is refused while a later migration is in the ledger', 'RIG_CARRY_IN_REVERSE: later migrations are applied: 29990101000000_later. Undo them first, newest first.', undo());
  psql("DELETE FROM supabase_migrations.schema_migrations WHERE version='29990101000000';");
  const kept = dataState();
  check('Z2', 'the undo takes out the function and its ledger row, and nothing else', 'undone, none, as before, same', `${undo()}, ${present()}, ${functionState() === functions ? 'as before' : 'NOT AS BEFORE'}, ${dataState() === kept ? 'same' : 'CHANGED'}`);
  check('Z3', 'a second undo is refused', 'RIG_CARRY_IN_REVERSE: 20270505080000 is not in the ledger, so it is not applied here or what came later is unknown', undo());
  applyAsOneMessage(FILE);
  check('Z4', 'the migration goes on again as the first time', 'same', present() === made ? 'same' : 'DIFFERENT');
}

try {
  prepareDatabase();
  await prove();
  const failed = CASES.filter((pass) => !pass).length;
  say(failed ? `PROOF_FAIL ${failed} of ${CASES.length}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${createHash('sha256').update(lf(FILE)).digest('hex')}`);
  process.exitCode = failed ? 1 : 0;
} finally {
  if (!KEEP) removeContainer();
  if (process.env.RIG_CARRY_LOG) writeFileSync(process.env.RIG_CARRY_LOG, `${OUT.join('\n')}\n`);
}
