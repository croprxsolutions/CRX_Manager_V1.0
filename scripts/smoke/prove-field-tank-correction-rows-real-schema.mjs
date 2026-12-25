#!/usr/bin/env node
/**
 * Disposable real-schema proof for supabase/migrations/20270503110000_tank_correction_keeps_saved_rows.sql (#4649).
 * Contract: docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md.
 *
 * Builds the production baseline plus every earlier migration in a container with no network, runs each case before the
 * candidate and again after it as the real callers (authenticated role with the caller's JWT claims), then the undo file.
 * Every request is built from what get_field_load answers, as the tablet builds it. Invented data only.
 *
 *   node scripts/smoke/prove-field-tank-correction-rows-real-schema.mjs
 *
 * TANK_ROWS_CONTAINER=<name> keeps the container and a template `tcr_base` (the state just before the candidate); a later run
 * with the same name starts again from it, and stops if an earlier migration, the baseline or the harness changed since.
 * TANK_ROWS_FIRST=<file,file> applies these other migration files before the candidate, and TANK_ROWS_AFTER=<file,file> after
 * it, to prove they work together in either order.
 * TANK_ROWS_LOG=<file> also writes the whole output there.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const KEEP = process.env.TANK_ROWS_CONTAINER;
if (KEEP) process.env.UNDO_PATHS_CONTAINER = KEEP;
const H = await import('./undo-paths/harness.mjs');
const { attempt, applyAsOneMessage, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar: val, seedUsers, USERS } = H;

const CANDIDATE = '20270503110000_tank_correction_keeps_saved_rows.sql';
const FILE = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'field-tank-correction-rows-reverse.sql');
const SMOKE = path.join(ROOT, 'scripts', 'smoke', 'smoke-tank-correction-rows.sql');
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
  return `tank-rows ${hash.digest('hex')}`;
}

function prepareDatabase() {
  if (KEEP && docker(['inspect', NAME], { allowFailure: true }).status === 0) {
    assert.equal(adminSql("SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname='tcr_base';").stdout.trim(), fingerprint(),
      `${NAME} has no tcr_base template built from this checkout, so nothing in it was touched. Remove it if it is yours, or use another name`);
    adminSql('DROP DATABASE IF EXISTS postgres WITH (FORCE);');
    adminSql('CREATE DATABASE postgres OWNER postgres TEMPLATE tcr_base;');
    say(`DATABASE_RESET_FROM_TEMPLATE container=${NAME}`);
    return;
  }
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  if (KEEP) {
    adminSql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='postgres' AND pid<>pg_backend_pid();
      CREATE DATABASE tcr_base TEMPLATE postgres; COMMENT ON DATABASE tcr_base IS '${fingerprint()}';`);
    say(`TEMPLATE_CREATED container=${NAME}`);
  }
}

const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
let seq = 0x9000;
const nid = () => id((seq++).toString(16));
const { admin: ADMIN, applicator: APP } = USERS;
const MAIN = 'Main Warehouse';
const [CUSTOMER, RIG, SHED, BARN, VENDOR_A, VENDOR_B] = Array.from({ length: 6 }, nid);
const DAY = '2026-11-20';
let mainId; let ownVendor;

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

function mkProduct() {
  const p = nid();
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.products(id,product_name,product_form,unit_size,inventory_unit,rate_unit,current_cost,tier1_price,tier2_price,tier3_price,is_active,is_rup,epa_registration)
      VALUES ('${p}','[TCR] Product ${p.slice(-4)}','liquid','Gal','Gal','gal',5,12.5,12.5,12.5,true,false,'EPA-${p.slice(-4)}'); COMMIT;
    INSERT INTO public.inventory(product_id,location,quantity_available,quantity_prebooked,quantity_on_order)
      SELECT '${p}',w,1000,0,0 FROM unnest(ARRAY['${MAIN}','[TCR] Shed','[TCR] Barn']) w
      ON CONFLICT(product_id,location) DO UPDATE SET quantity_available=1000;`);
  return p;
}
/** One planned line: the product, who supplies it ('crx', 'customer' or a vendor id) and its rate (null for none). */
const planned = (product, source = 'crx', rate = 0.25) => ({ id: nid(), product, source, rate });
function insertLines(job, lines) {
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.job_chemicals(id,job_id,product_id,quantity,unit,rate_per_acre,rate_unit,customer_supplied,source_vendor_id,cost_per_unit_cents,price_per_unit_cents,sort_order,warehouse) VALUES
    ${lines.map((l, i) => `('${l.id}','${job}','${l.product}',1,'gal',${l.rate ?? 'NULL'},${l.rate == null ? 'NULL' : "'gal/ac'"},${l.source === 'customer'},
      ${l.source === 'crx' ? 'NULL' : `'${l.source === 'customer' ? ownVendor : l.source}'`},500,1250,${i},'${MAIN}')`).join(',')}; COMMIT;`);
}
function mkJob(lines, acres = 10) {
  const [job, field] = [nid(), nid()];
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
    INSERT INTO public.fields(id,customer_id,field_name,total_acres,is_active,state) VALUES ('${field}','${CUSTOMER}','[TCR] Field ${field.slice(-4)}',${acres},true,'IA'); COMMIT;
    INSERT INTO public.jobs(id,job_number,customer_id,job_date,status,applicator_id,vehicle_id,total_acres,carrier_rate_gpa,created_by,season)
      VALUES ('${job}','TCR-${job.slice(-4)}','${CUSTOMER}','${DAY}','scheduled','${APP}','${RIG}',${acres},10,'${ADMIN}',2026);
    INSERT INTO public.job_fields(job_id,field_id,acres_to_treat,sort_order) VALUES ('${job}','${field}',${acres},0);`);
  insertLines(job, lines);
  assert.equal(val(`SELECT stock_path FROM public.jobs WHERE id='${job}';`), 'batch');
  return { job, field, lines };
}
const row = (product, amount, more = {}) => ({ product_id: product, amount, unit: 'gal', warehouse_id: mainId, ...more });
const onLine = (j, line) => ({ job_id: j.job, job_chemical_id: line.id });
/** A new tank with these rows, one after another on the rig, 100 gallons each and none left over. */
const confirmExpr = (load, jobs, rows) => `public.confirm_field_load('${load}'::uuid,'${RIG}'::uuid,'[UNDO] Applicator',100,0,0,'ran_dry',
  ARRAY[${jobs.map((j) => `'${j.job}'::uuid`).join(',')}],${q(JSON.stringify(rows))}::jsonb,'mix-${load}')`;
function mix(jobs, rows) {
  const load = nid();
  call(ADMIN, confirmExpr(load, jobs, rows), 'mix');
  return load;
}
const read = (load) => call(ADMIN, `public.get_field_load('${load}'::uuid)`, 'read');
const inputsOf = (tank) => tank.revisions.find((r) => r.revision_id === tank.current_revision_id).inputs;
/** On while the requests are those of a tablet opened before this change, which does not know saved_input_id. */
let olderTablet = false;
/** The saved rows as the tablet sends them back. */
const sentBack = (load) => inputsOf(read(load)).map((i) => ({
  product_id: i.product_id, amount: i.amount, unit: i.unit, warehouse_id: i.warehouse_id, job_id: i.originating_job_id ?? undefined,
  job_chemical_id: i.substitute_for ? undefined : i.originating_job_chemical_id ?? undefined, substitute_for: i.substitute_for ?? undefined,
  rate_per_acre: i.rate_per_acre ?? undefined, rate_unit: i.rate_unit ?? undefined, ...(!olderTablet && i.input_id ? { saved_input_id: i.input_id } : {}),
}));
const added = (product, amount, more = {}) => ({ ...row(product, amount, more), ...(olderTablet ? {} : { saved_input_id: null }) });
const revision = (load) => val(`SELECT current_revision_id::text FROM public.field_loads WHERE id='${load}';`);
const correctExpr = (load, rows, key = `fix-${nid()}`, expected = revision(load)) =>
  `public.correct_field_load('${load}'::uuid,'${expected}'::uuid,'scale ticket',${q(JSON.stringify(rows))}::jsonb,${q(key)})`;

let names = {};
/** Every row of the tank as it is now: amount, whose it is, its planned line, its warehouse. */
const filed = (load) => JSON.parse(val(`SELECT COALESCE(jsonb_agg(jsonb_build_array(trim_scale(i.input_amount)::text,
    CASE WHEN i.source_customer_supplied THEN 'customer' ELSE COALESCE(replace(i.source_vendor_name,'[TCR] ',''),'crx') END,
    i.originating_job_chemical_id, i.substitute_for, replace(replace(i.stock_location,'[TCR] ',''),' Warehouse','')) ORDER BY i.input_amount, i.stock_location),'[]')
  FROM public.field_load_inputs i JOIN public.field_loads l ON l.current_revision_id=i.revision_id WHERE l.id='${load}';`))
  .map(([amount, whose, line, sub, place]) => `${amount} ${whose} ${line ? names[line] ?? 'other line' : 'no line'}${sub ? ' substitute' : ''} ${place}`).join('; ');
const drawn = (product, place = MAIN) => Number(val(`SELECT trim_scale(1000-quantity_available) FROM public.inventory WHERE product_id='${product}' AND location='${place}';`));
const ledger = (load) => val(`SELECT count(*)||' rows, net '||COALESCE(trim_scale(sum(CASE WHEN from_location IS NULL THEN -quantity ELSE quantity END)),0) FROM public.inventory_transactions WHERE field_load_id='${load}';`);
/** Saves a correction: how the rows are filed then, or the refusal, and that a refusal changed nothing. */
function fix(load, rows, options) {
  const was = [revision(load), ledger(load), filed(load)].join();
  const raw = rpc(ADMIN, correctExpr(load, rows, options?.key));
  if (raw.startsWith('ok|')) return filed(load);
  return `${code(raw)}${[revision(load), ledger(load), filed(load)].join() === was ? '' : ' BUT SOMETHING CHANGED'}`;
}
const change = (rows, at, patch) => rows.map((r, i) => (i === at ? { ...r, ...patch } : r));
const indexOf = (rows, test) => { const at = rows.findIndex(test); assert.ok(at >= 0, 'the saved row is there'); return at; };

/** Each case: a saved tank, and what the tablet sends to fix it. Answers how the tank is filed and what stock it took. */
const CASES_BEFORE_AFTER = {
  // The planned line, supplier and warehouse of a row that is put on.
  B1: ['a second planned line of a product and job already on the tank (the grower\'s own) is added', () => {
    const p = mkProduct(); const [crx, own] = [planned(p), planned(p, 'customer')]; const j = mkJob([crx, own]);
    names = { [crx.id]: 'crx-line', [own.id]: 'own-line' };
    const load = mix([j], [row(p, 5, onLine(j, crx))]);
    return `${fix(load, [...sentBack(load), added(p, 7, { ...onLine(j, own), warehouse_id: SHED })])} | CRX stock ${drawn(p)} Main, ${drawn(p, '[TCR] Shed')} Shed`;
  }, '5 crx crx-line Main; 7 crx crx-line Shed | CRX stock 5 Main, 7 Shed', '5 crx crx-line Main; 7 customer own-line Shed | CRX stock 5 Main, 0 Shed'],
  B2: ['CRX stock of the grower\'s product is added beside the grower\'s own', () => {
    const p = mkProduct(); const own = planned(p, 'customer'); const j = mkJob([own]);
    names = { [own.id]: 'own-line' };
    const load = mix([j], [row(p, 6, onLine(j, own))]);
    return `${fix(load, [...sentBack(load), added(p, 7, { warehouse_id: SHED })])} | CRX stock ${drawn(p, '[TCR] Shed')}`;
  }, '6 customer own-line Main; 7 customer no line Shed | CRX stock 0', '6 customer own-line Main; 7 crx no line Shed | CRX stock 7'],
  B3: ['more of an unplanned product from the same warehouse is added, then the first row is changed from 7 to 8', () => {
    const p = mkProduct(); const base = mkProduct(); const l = planned(base); const j = mkJob([l]);
    names = { [l.id]: 'line' };
    const load = mix([j], [row(base, 1, onLine(j, l)), row(p, 7)]);
    const first = fix(load, [...sentBack(load), added(p, 3)]);
    if (first.startsWith('FIELD')) return `${first} | CRX stock ${drawn(p)}`;
    const now = sentBack(load);
    return `${first} | then ${fix(load, change(now, indexOf(now, (r) => r.amount === 7), { amount: 8 }))} | CRX stock ${drawn(p)}, ledger ${ledger(load)}`;
  }, 'FIELD_LOAD_DUPLICATE_INPUT | CRX stock 7',
  '1 crx line Main; 3 crx no line Main; 7 crx no line Main | then 1 crx line Main; 3 crx no line Main; 8 crx no line Main | CRX stock 11, ledger 4 rows, net 12'],
  B4: ['the same product planned for two jobs from two suppliers: the second job\'s is added, then changed from 8 to 9', () => {
    const p = mkProduct(); const [a, b] = [planned(p, VENDOR_A), planned(p, VENDOR_B, 0.2)]; const [j, k] = [mkJob([a]), mkJob([b])];
    names = { [a.id]: 'line-a', [b.id]: 'line-b' };
    const load = mix([j, k], [row(p, 5, onLine(j, a))]);
    const first = fix(load, [...sentBack(load), added(p, 8, onLine(k, b))]);
    const now = sentBack(load);
    return `${first} | then ${fix(load, change(now, indexOf(now, (r) => r.amount === 8), { amount: 9 }))}`;
  }, '5 Vendor A line-a Main; 8 Vendor B line-b Main | then 5 Vendor A line-a Main; 9 Vendor B line-b Main',
  '5 Vendor A line-a Main; 8 Vendor B line-b Main | then 5 Vendor A line-a Main; 9 Vendor B line-b Main'],
  // Rows that were saved keep what they were saved with.
  B5: ['CRX stock of the grower\'s product, planned with no rate, is moved to the warehouse the grower\'s row names', () => {
    const p = mkProduct(); const own = planned(p, 'customer', null); const j = mkJob([own]);
    names = { [own.id]: 'own-line' };
    const load = mix([j], [row(p, 6, onLine(j, own)), row(p, 7, { warehouse_id: SHED })]);
    const now = sentBack(load);
    return `${fix(load, change(now, indexOf(now, (r) => r.amount === 7), { amount: 8, warehouse_id: mainId }))} | CRX stock ${drawn(p)} Main, ${drawn(p, '[TCR] Shed')} Shed`;
  }, '6 customer own-line Main; 8 customer no line Main | CRX stock 0 Main, 0 Shed', '6 customer own-line Main; 8 crx no line Main | CRX stock 8 Main, 0 Shed'],
  B6: ['both of those in one warehouse from the start: an amount is corrected', () => {
    const p = mkProduct(); const own = planned(p, 'customer', null); const j = mkJob([own]);
    names = { [own.id]: 'own-line' };
    const load = mix([j], [row(p, 6, onLine(j, own)), row(p, 7)]);
    const now = sentBack(load);
    return `${fix(load, change(now, indexOf(now, (r) => r.amount === 7), { amount: 8 }))} | CRX stock ${drawn(p)}`;
  }, 'FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS | CRX stock 7', '6 customer own-line Main; 8 crx no line Main | CRX stock 8'],
  B7: ['a row\'s warehouse has closed since: another row\'s amount is corrected, then that row\'s own', () => {
    const [p, r] = [mkProduct(), mkProduct()]; const l = planned(p); const j = mkJob([l]);
    names = { [l.id]: 'line' };
    const load = mix([j], [row(p, 5, onLine(j, l)), row(r, 2, { warehouse_id: BARN })]);
    psql(`UPDATE public.warehouses SET is_active=false WHERE id='${BARN}';`);
    const now = sentBack(load);
    const first = fix(load, change(now, indexOf(now, (x) => x.amount === 5), { amount: 6 }));
    const next = sentBack(load);
    const second = fix(load, change(next, indexOf(next, (x) => x.amount === 2), { amount: 3 }));
    psql(`UPDATE public.warehouses SET is_active=true WHERE id='${BARN}';`);
    return `${first} | then ${second} | Barn stock ${drawn(r, '[TCR] Barn')}`;
  }, 'FIELD_LOAD_WAREHOUSE_INVALID | then FIELD_LOAD_WAREHOUSE_INVALID | Barn stock 2', '2 crx no line Barn; 6 crx line Main | then 3 crx no line Barn; 6 crx line Main | Barn stock 3'],
  B11: ['a row\'s warehouse was renamed since: another row\'s amount is corrected, so nothing is drawn or put back for that row; then its own, and it draws where it drew before', () => {
    const [p, r] = [mkProduct(), mkProduct()]; const l = planned(p); const j = mkJob([l]);
    names = { [l.id]: 'line' };
    const load = mix([j], [row(p, 5, onLine(j, l)), row(r, 2, { warehouse_id: BARN })]);
    psql(`UPDATE public.warehouses SET name='[TCR] New Barn' WHERE id='${BARN}';`);
    const now = sentBack(load);
    const first = `${fix(load, change(now, indexOf(now, (x) => x.amount === 5), { amount: 6 }))}, ${ledger(load)}`;
    const next = sentBack(load);
    const second = fix(load, change(next, indexOf(next, (x) => x.amount === 2), { amount: 3 }));
    psql(`UPDATE public.warehouses SET name='[TCR] Barn' WHERE id='${BARN}';`);
    return `${first} | then ${second} | Barn stock ${drawn(r, '[TCR] Barn')}`;
  }, '2 crx no line New Barn; 6 crx line Main, 5 rows, net 8 | then 3 crx no line New Barn; 6 crx line Main | Barn stock 0',
  '2 crx no line Barn; 6 crx line Main, 3 rows, net 8 | then 3 crx no line Barn; 6 crx line Main | Barn stock 3'],
  B12: ['a row\'s warehouse was renamed and closed since: another row\'s amount is corrected', () => {
    const [p, r] = [mkProduct(), mkProduct()]; const l = planned(p); const j = mkJob([l]);
    names = { [l.id]: 'line' };
    const load = mix([j], [row(p, 5, onLine(j, l)), row(r, 7, { warehouse_id: BARN })]);
    psql(`UPDATE public.warehouses SET name='[TCR] New Barn', is_active=false WHERE id='${BARN}';`);
    const now = sentBack(load);
    const answer = fix(load, change(now, indexOf(now, (x) => x.amount === 5), { amount: 6 }));
    psql(`UPDATE public.warehouses SET name='[TCR] Barn', is_active=true WHERE id='${BARN}';`);
    return `${answer}, ${ledger(load)} | Barn stock ${drawn(r, '[TCR] Barn')}`;
  }, 'FIELD_LOAD_WAREHOUSE_INVALID, 2 rows, net 12 | Barn stock 7', '6 crx line Main; 7 crx no line Barn, 3 rows, net 13 | Barn stock 7'],
  B8: ['a saved unplanned row is changed to the grower\'s product, which is on the tank', () => {
    const [p, r] = [mkProduct(), mkProduct()]; const own = planned(p, 'customer'); const j = mkJob([own]);
    names = { [own.id]: 'own-line' };
    const load = mix([j], [row(p, 6, onLine(j, own)), row(r, 7, { warehouse_id: SHED })]);
    const now = sentBack(load);
    const at = indexOf(now, (x) => x.product_id === r);
    return `${fix(load, change(now, at, { product_id: p, ...(now[at].saved_input_id ? { saved_input_id: null } : {}) }))} | CRX stock ${drawn(p, '[TCR] Shed')} new, ${drawn(r, '[TCR] Shed')} old`;
  }, '6 customer own-line Main; 7 customer no line Shed | CRX stock 0 new, 0 old', '6 customer own-line Main; 7 crx no line Shed | CRX stock 7 new, 0 old'],
  B9: ['the office saved the plan again and its lines have new ids, then a planned product that was left off is added', () => {
    const [p, r] = [mkProduct(), mkProduct()]; const [first, second] = [planned(p), planned(r, 'customer')]; const j = mkJob([first, second]);
    const load = mix([j], [row(p, 5, onLine(j, first))]);
    const [again, missed] = [planned(p), planned(r, 'customer')];
    psql(`DELETE FROM public.job_chemicals WHERE job_id='${j.job}';`);
    insertLines(j.job, [again, missed]);
    names = { [first.id]: 'old line', [again.id]: 'new line', [missed.id]: 'missed line' };
    return fix(load, [...sentBack(load), added(r, 4, onLine(j, missed))]);
  }, '4 customer missed line Main; 5 crx old line Main', '4 customer missed line Main; 5 crx old line Main'],
  B10: ['a substitute\'s amount is corrected', () => {
    const [p, r] = [mkProduct(), mkProduct()]; const l = planned(p, 'customer'); const j = mkJob([l]);
    names = { [l.id]: 'line' };
    const load = mix([j], [row(r, 5, { job_id: j.job, substitute_for: l.id })]);
    return `${fix(load, change(sentBack(load), 0, { amount: 6 }))} | CRX stock ${drawn(r)}`;
  }, '6 crx line substitute Main | CRX stock 6', '6 crx line substitute Main | CRX stock 6'],
};

const RELOAD = 'FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS';
/**
 * What an older tablet, which sends no saved_input_id, gets after the migration. Where each row clearly continues its own saved
 * row it is as before. Where one could take another's line or supplier (B1, B2, B5, B8 did before) it is refused, and no stock moves.
 * A renamed warehouse moves no stock for it either (B11).
 */
const FROM_OLDER_TABLET = {
  B1: `${RELOAD} | CRX stock 5 Main, 0 Shed`, B2: `${RELOAD} | CRX stock 0`, B3: `${RELOAD} | CRX stock 7`, B4: 'before',
  B5: `${RELOAD} | CRX stock 0 Main, 7 Shed`, B6: `${RELOAD} | CRX stock 7`, B7: 'before', B8: `${RELOAD} | CRX stock 0 new, 7 old`, B9: 'before', B10: 'before',
  B11: 'after', B12: 'before',
};
function asOlderTablet(run) {
  olderTablet = true;
  try { return run(); } finally { olderTablet = false; }
}
/** The words the database adds after the code are what an older tablet shows. */
const OLDER_ON_TWINS = 'This tank was opened before the app was updated, so nothing was saved. Reload the app, then open the tank again. | as it was | then with the key: 2 crx line Main; 3 crx no line Main; 7 crx no line Main';
function olderOnTwins() {
  const p = mkProduct(); const base = mkProduct(); const l = planned(base); const j = mkJob([l]);
  names = { [l.id]: 'line' };
  const load = mix([j], [row(base, 1, onLine(j, l)), row(p, 7)]);
  fix(load, [...sentBack(load), added(p, 3)]);
  const was = [revision(load), ledger(load), filed(load)].join();
  const now = sentBack(load);
  const changed = change(now, indexOf(now, (r) => r.product_id === base), { amount: 2 });
  const words = (/AMBIGUOUS: ([^\n]*?again\.)/.exec(rpc(ADMIN, correctExpr(load, unkeyed(changed)))) ?? ['', 'SAVED OR OTHER WORDS'])[1];
  const same = [revision(load), ledger(load), filed(load)].join() === was ? 'as it was' : 'CHANGED';
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} | ${same} | then with the key: ${fix(load, changed)}`;
}
function olderSwap() {
  const [p, r] = [mkProduct(), mkProduct()]; const own = planned(p, 'customer'); const j = mkJob([own]);
  const load = mix([j], [row(p, 6, onLine(j, own)), row(r, 7)]);
  return asOlderTablet(() => `${fix(load, [row(p, 7)])} | CRX stock ${drawn(p)} and ${drawn(r)}`);
}
const unkeyed = (rows) => rows.map(({ saved_input_id: _known, ...r }) => r);

function newTanks() {
  const p = mkProduct(); const [crx, own] = [planned(p), planned(p, 'customer')]; const j = mkJob([crx, own]);
  names = { [crx.id]: 'crx-line', [own.id]: 'own-line' };
  const twice = code(rpc(ADMIN, confirmExpr(nid(), [j], [row(p, 7), row(p, 3)])));
  const claimed = nid();
  call(ADMIN, confirmExpr(claimed, [j], [row(p, 5, { ...onLine(j, crx), saved_input_id: nid() }), row(p, 7, { ...onLine(j, own), saved_input_id: null })]), 'a new tank that sends the key');
  return `twice: ${twice} | with the key: ${filed(claimed)}`;
}

function refusals() {
  const [p, r] = [mkProduct(), mkProduct()]; const l = planned(p); const j = mkJob([l]);
  names = { [l.id]: 'line' };
  const load = mix([j], [row(p, 5, onLine(j, l)), row(r, 7)]);
  const other = mix([j], [row(p, 1, onLine(j, l))]);
  const firstRow = sentBack(load)[0].saved_input_id;
  assert.equal(fix(load, change(sentBack(load), indexOf(sentBack(load), (x) => x.amount === 7), { amount: 8 })), '5 crx line Main; 8 crx no line Main', 'a second revision');
  const now = sentBack(load);
  const at = indexOf(now, (x) => x.product_id === p);
  const say2 = (rows) => fix(load, rows);
  return {
    'a row of another tank': say2(change(now, at, { saved_input_id: sentBack(other)[0].saved_input_id })),
    'a row of this tank before its last correction': say2(change(now, at, { saved_input_id: firstRow })),
    'one saved row named twice': say2([...now, now[at]]),
    'the same, in capitals': say2([...now, { ...now[at], saved_input_id: now[at].saved_input_id.toUpperCase() }]),
    'a saved row with another product': say2(change(now, at, { product_id: r })),
    'some rows with the key and some without': say2([now[at], ...unkeyed(now.filter((_, i) => i !== at))]),
    'a made-up id': say2(change(now, at, { saved_input_id: 'nonsense' })),
    'a new row with nothing in it': say2([...now, added(mkProduct(), 0)]),
    'a saved row that now holds another product, with nothing in it': say2(change(now, at, { product_id: mkProduct(), amount: 0, job_chemical_id: undefined, substitute_for: l.id, saved_input_id: null })),
    'an empty id': say2(change(now, at, { saved_input_id: '' })),
    'a number for an id': say2(change(now, at, { saved_input_id: 7 })),
    'a new row from a closed warehouse': closedShed(() => say2([...now, added(r, 1, { warehouse_id: SHED })])),
    'a saved row moved to a closed warehouse': closedShed(() => say2(change(now, at, { warehouse_id: SHED }))),
    'a new row on another tank\'s job line': say2([...now, added(mkProduct(), 1, { job_chemical_id: strangeLine() })]),
  };
}
function closedShed(run) {
  psql(`UPDATE public.warehouses SET is_active=false WHERE id='${SHED}';`);
  const answer = run();
  psql(`UPDATE public.warehouses SET is_active=true WHERE id='${SHED}';`);
  return answer;
}
const strangeLine = () => { const l = planned(mkProduct()); mkJob([l]); return l.id; };

/** What a person sends beside the id cannot move the saved row to another job, line, supplier or rate. */
function claims() {
  const p = mkProduct(); const [crx, own] = [planned(p), planned(p, 'customer', 0.5)]; const j = mkJob([crx, own]);
  names = { [crx.id]: 'crx-line', [own.id]: 'own-line' };
  const load = mix([j], [row(p, 5, onLine(j, crx))]);
  const answer = fix(load, change(sentBack(load), 0, { amount: 6, job_chemical_id: own.id, rate_per_acre: 99, rate_unit: 'oz/ac' }));
  return `${answer}, rate ${val(`SELECT trim_scale(i.rate_per_acre)||' '||i.rate_unit FROM public.field_load_inputs i WHERE i.revision_id='${revision(load)}';`)} | CRX stock ${drawn(p)}`;
}

/** Nor is it checked: a caller holding old or broken details of the row still names it by its id alone. */
function staleDetails() {
  const p = mkProduct(); const [crx, own] = [planned(p), planned(p, 'customer', 0.5)]; const j = mkJob([crx, own]);
  names = { [crx.id]: 'crx-line', [own.id]: 'own-line' };
  const load = mix([j], [row(p, 5, onLine(j, crx))]);
  return [{ job_chemical_id: own.id, substitute_for: crx.id }, { job_id: nid() }, { job_id: 'gone' }, { rate_per_acre: 'x' }, { rate_per_acre: -1 }]
    .map((stale, i) => fix(load, change(sentBack(load), 0, { amount: 6 + i, ...stale }))).join(', ');
}

/** Two rows that read the same, on through the job: the next tank's carried mix, the pass, the close and the filed record. */
function throughTheJob() {
  const p = mkProduct(); const [l, m] = [planned(p, 'crx', 1), planned(p, 'crx', 1)]; const [j, k] = [mkJob([l]), mkJob([m])];
  names = { [l.id]: 'line' };
  const load = nid();
  call(ADMIN, `public.confirm_field_load('${load}'::uuid,'${RIG}'::uuid,'[UNDO] Applicator',200,0,100,'carried',ARRAY['${j.job}'::uuid],${q(JSON.stringify([row(p, 7, onLine(j, l))]))}::jsonb,'mix-${load}')`, 'carried tank');
  const next = mix([k], [row(p, 1, onLine(k, m))]);
  const key = `twice-${load}`;
  const request = correctExpr(load, [...sentBack(load), added(p, 3, onLine(j, l))], key);
  const first = call(ADMIN, request, 'add more of a planned line');
  const [stock, rows] = [drawn(p), ledger(load)];
  const again = call(ADMIN, request, 'the same request sent again');
  const replay = again.current_revision_id === first.current_revision_id && drawn(p) === stock && ledger(load) === rows ? 'once' : 'TWICE';
  const other = code(rpc(ADMIN, correctExpr(load, [...sentBack(load), added(p, 4)], key, val(`SELECT corrects_revision_id::text FROM public.field_load_revisions WHERE id='${first.current_revision_id}';`))));
  const carried = read(next).carried_in_mix.map((m) => Number(m.amount)).join('+');
  // Correcting a tank whose leftover was carried moves the recorded leftover with it, so the job can close.
  const at = (hour) => `${DAY}T${hour}:00:00-06:00`;
  const pass = (load2, acres, hours) => call(APP, `public.save_field_work_pass('${j.job}'::uuid,${q(JSON.stringify({ applicator_id: APP, vehicle_id: RIG, field_id: j.field, start_at: at(hours[0]), end_at: at(hours[1]),
    carrier_rate_gpa: '10', crew_member_ids: [], rup_values: [], segments: [{ load_id: load2, sprayed_revision_id: revision(load2), observed_revision_id: revision(load2), applied_acres: String(acres) }] }))}::jsonb,NULL,NULL,NULL,'pass-${load2}')`, 'pass').record_id;
  const record = pass(load, 10, ['09', '10']);
  const usage = JSON.parse(val(`SELECT COALESCE(jsonb_agg(to_jsonb(u)),'[]') FROM public._field_job_usage_lines('${j.job}'::uuid) u;`));
  call(ADMIN, `public.close_field_job('${j.job}'::uuid,'close-${j.job}')`, 'close');
  const quantity = val(`SELECT jsonb_array_length(product_data)||' line, '||trim_scale((product_data->0->>'quantity')::numeric) FROM public.application_records WHERE job_applied_record_id='${record}';`);
  return `${filed(load)} | saved ${replay}, another request with that key: ${other} | CRX stock ${stock} for both tanks | carried on ${carried} | usage lines ${usage.length} | filed ${quantity}`;
}

const PINNED = "('public._field_load_store_inputs(uuid,uuid,jsonb)'::regprocedure,'public._field_load_public_json(uuid)'::regprocedure)";
const functionState = () => val(`SELECT (SELECT md5(string_agg(concat_ws('|',pg_get_functiondef(p.oid),p.proowner,p.proacl::text,obj_description(p.oid,'pg_proc')),'#' ORDER BY p.oid))
    FROM pg_proc p WHERE p.oid IN ${PINNED})||' '||(SELECT md5(string_agg(version||name,'#' ORDER BY version)) FROM supabase_migrations.schema_migrations);`);
const dataState = () => val(`SELECT md5(${['field_loads', 'field_load_revisions', 'field_load_inputs', 'inventory', 'inventory_transactions', 'application_records']
  .map((t) => `COALESCE((SELECT string_agg(md5(to_jsonb(x)::text),'' ORDER BY md5(to_jsonb(x)::text)) FROM public.${t} x),'none')`).join('||')});`);
let undoTanks = {};
let sample = '';
/** The undo file as it is run, or as its first step says: with ROLLBACK for its last line. */
const undo = (last = 'COMMIT;') => {
  const text = readFileSync(REVERSE, 'utf8').replaceAll('\r\n', '\n').trimEnd();
  assert.ok(text.endsWith('\nCOMMIT;'), 'the undo ends with COMMIT');
  const run = psql(`${text.slice(0, -'COMMIT;'.length)}${last}\n`, { allowFailure: true });
  const named = (words) => new RegExp(`${words}[^\\n]*see KEPT above: ([^\\n]*)`).exec(run.stderr)?.[1] ?? '';
  const [one, apart] = [named('two rows that may be made one'), named('Do not make them one row')];
  // Each pair as the warning names it, by the name the proof gave its tank: both amounts, and both warehouses when they differ.
  const list = (text) => text.split('; ').filter(Boolean).map((item) => {
    const [, load, product, ...pair] = /^(\S+): (.*): \[(.*)\] and \[(.*)\]$/.exec(item) ?? [];
    const [first, second] = pair.sort().map((says) => says.replaceAll('[TCR] ', '').replaceAll(' Warehouse', '').split(', '));
    const own = Object.keys(undoTanks).find((name) => undoTanks[name].load === load);
    return own && `${own}${product === undoTanks[own].product ? '' : ' WRONG PRODUCT'} (${first[0]} and ${second[0]}${first[1] === second[1] ? '' : `, ${first[1]} and ${second[1]}`})`;
  }).filter(Boolean).sort().join(', ');
  sample = one.split('; ').find((item) => item.startsWith(undoTanks['mixed units']?.load)) ?? '';
  if (run.status === 0) return `undone; may be one row: ${list(one)}; never one row: ${list(apart)}`;
  return (/TANK_CORRECTION_ROWS_REVERSE: [^\n]*/.exec(run.stderr) ?? [run.stderr])[0].replace('TANK_CORRECTION_ROWS_REVERSE: ', '').trim();
};

/** The smoke against a wrong copy of the function that shows a tank, both rolled back: it must say so, whatever the mistake. */
const WRONG = {
  'a row left out': ['FROM public.field_load_inputs i WHERE i.revision_id = r.id', 'FROM (SELECT * FROM public.field_load_inputs x WHERE x.revision_id = r.id ORDER BY x.id OFFSET 1) i'],
  'the other rows\' rate': ["'rate_per_acre', i.rate_per_acre", "'rate_per_acre', (SELECT o.rate_per_acre FROM public.field_load_inputs o WHERE o.revision_id = r.id AND o.id <> i.id LIMIT 1)"],
  'the other rows\' supplier': ["'source_vendor_id', i.source_vendor_id", "'source_vendor_id', (SELECT o.source_vendor_id FROM public.field_load_inputs o WHERE o.revision_id = r.id AND o.id <> i.id LIMIT 1)"],
  'the warehouse by another name': ["'warehouse', i.stock_location", "'warehouse', i.stock_location || ' new'"],
  'another job': ["'originating_job_id', i.originating_job_id", "'originating_job_id', gen_random_uuid()"],
  'no supplier name': ["ELSE i.source_vendor_name END", "ELSE NULL END"],
  'each row twice': ['FROM public.field_load_inputs i WHERE i.revision_id = r.id', 'FROM public.field_load_inputs i CROSS JOIN generate_series(1, 2) WHERE i.revision_id = r.id'],
  "one row's id on every row": ["'input_id', i.id", "'input_id', (SELECT max(o.id::text) FROM public.field_load_inputs o WHERE o.revision_id = r.id)"],
};
function smokeOnWrong([right, wrong]) {
  const text = readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n');
  const from = text.indexOf('CREATE OR REPLACE FUNCTION public._field_load_public_json(');
  const made = text.slice(from, text.indexOf('$function$;', from) + 11);
  assert.equal(made.split(right).length, 2, `the text to break is there once: ${right}`);
  const body = (sql) => createHash('md5').update(sql.slice(sql.indexOf('$function$') + 10, sql.lastIndexOf('$function$'))).digest('hex');
  const broken = made.replace(right, () => wrong);
  const file = readFileSync(SMOKE, 'utf8').replaceAll('\r\n', '\n').replace(body(made), body(broken));
  const run = psql(`BEGIN;\n${broken}\n${file}`, { allowFailure: true });
  return /SMOKE_FAIL: S2: \d+ rows/.test(run.stderr) ? 'caught' : `NOT CAUGHT ${run.stderr.slice(0, 200)}`;
}
/** The smoke file as it is run: one statement, always rolled back. */
const smoke = () => (/SMOKE_[A-Z]+[^\n]*/.exec(psql(readFileSync(SMOKE, 'utf8').replaceAll('\r\n', '\n'), { allowFailure: true }).stderr) ?? ['no answer'])[0].trim();

function proveUndo(stateBefore, stateAfter) {
  say('--- UNDO ---');
  psql("INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES ('20270601000000','20270601000000_later',ARRAY[]::text[]);");
  const refused = undo();
  psql("DELETE FROM supabase_migrations.schema_migrations WHERE version='20270601000000';");
  check('U1', 'the undo is refused while a later migration is in the ledger', 'later migrations are applied: 20270601000000_later. Undo them first, newest first.', refused);
  assert.equal(functionState(), stateAfter, 'the refusal left the migration as it was');
  const twin = mkProduct(); const base = mkProduct(); const l = planned(base); const j = mkJob([l]);
  names = { [l.id]: 'line' };
  const twinTank = mix([j], [row(base, 1, onLine(j, l)), row(twin, 7)]);
  assert.equal(fix(twinTank, [...sentBack(twinTank), added(twin, 3)]), '1 crx line Main; 3 crx no line Main; 7 crx no line Main', 'a tank with two rows that read the same');
  const singleTank = mix([j], [row(base, 1, onLine(j, l)), row(twin, 2), row(twin, 3, { warehouse_id: SHED })]);
  const apartTank = mix([j], [row(base, 7, onLine(j, l))]);
  assert.equal(fix(apartTank, [...sentBack(apartTank), added(base, 3, { ...onLine(j, l), warehouse_id: SHED })]), '3 crx line Shed; 7 crx line Main', 'a tank with one planned line from two warehouses');
  // One tank for each way the earlier body cannot tell two rows of a product apart, and two it can.
  const more = (line, rows, extra) => {
    const at = mkJob([line]);
    const load = mix([at], rows(at));
    const answer = fix(load, [...sentBack(load), extra(at)]);
    assert.match(answer, /^\d/, answer);
    return load;
  };
  const [a, b, c, d, e, f, g, h] = Array.from({ length: 8 }, () => mkProduct());
  const moved = mkProduct();
  const barnCalled = (name) => psql(`UPDATE public.warehouses SET name='[TCR] ${name}' WHERE id='${BARN}';`);
  const mixed = more(planned(mkProduct()), () => [row(g, 7)], () => added(g, 3));
  assert.match(fix(mixed, [...sentBack(mixed), added(g, 2, { unit: 'qt' })]), /^2 crx/, 'a tank with two gallon rows and one in quarts');
  const [noRate, rated, own, other] = [planned(a, 'customer', null), planned(b), planned(c), planned(mkProduct())];
  const onIt = (line, amount) => (at) => [row(line.product, amount, onLine(at, line))];
  undoTanks = Object.fromEntries(Object.entries({
    twins: [twinTank, twin], 'two warehouses': [apartTank, base], single: [singleTank, twin],
    'no rate': [more(noRate, onIt(noRate, 6), () => added(a, 2)), a],
    'two rates': [more(other, () => [row(d, 6)], () => added(d, 2, { rate_per_acre: 0.5, rate_unit: 'gal/ac' })), d],
    'rate units': [more(planned(mkProduct()), () => [row(h, 6, { rate_per_acre: 2, rate_unit: 'qt/ac' })], () => added(h, 2, { rate_per_acre: 2, rate_unit: 'pt/ac' })), h],
    'mixed units': [mixed, g],
    'two units': [more(planned(mkProduct()), () => [row(e, 6)], () => added(e, 4, { unit: 'qt' })), e],
    renamed: [more(planned(mkProduct()), () => [row(moved, 6, { warehouse_id: BARN })], () => { barnCalled('New Barn'); return added(moved, 2, { warehouse_id: BARN }); }), moved],
    uncounted: [more(planned(mkProduct()), () => [row(f, 6, { unit: 'jug' })], () => added(f, 1, { unit: 'jug' })), f],
    'own substitute': [more(own, onIt(own, 6), (at) => added(c, 2, { job_id: at.job, substitute_for: own.id })), c],
    'planned and not': [more(rated, onIt(rated, 6), () => added(b, 2)), b],
  }).map(([name, [load, product]]) => [name, { load, product: val(`SELECT product_name FROM public.products WHERE id='${product}';`) }]));
  barnCalled('Barn');
  const data = dataState();
  const PAIRS = 'undone; may be one row: mixed units (3 gal and 7 gal), twins (3 gal and 7 gal); never one row: mixed units (2 qt and 3 gal), mixed units (2 qt and 7 gal), no rate (2 gal and 6 gal), own substitute (2 gal and 6 gal), rate units (2 gal and 6 gal), renamed (2 gal and 6 gal, New Barn and Barn), two rates (2 gal and 6 gal), two units (4 qt and 6 gal), two warehouses (3 gal and 7 gal, Shed and Main), uncounted (1 jug and 6 jug)';
  check('U0', 'its first step, with ROLLBACK for COMMIT, names the same pairs and changes nothing', `${PAIRS}, function and data same`,
    `${undo('ROLLBACK;')}, ${functionState() === stateAfter && dataState() === data ? 'function and data same' : 'CHANGED'}`);
  check('U0b', 'a pair is named row by row: amount, unit, warehouse, plan and supplier', '[3 gal, Main Warehouse, not on the plan, CRX stock] [7 gal, Main Warehouse, not on the plan, CRX stock]', (sample.match(/\[\d[^\]]*\]/g) ?? []).sort().join(' '));
  const answer = undo();
  check('U2', 'the undo puts back both functions and the ledger exactly; no tank or stock row changes', `${PAIRS}, as before, data same`,
    `${answer}, ${functionState() === stateBefore ? 'as before' : 'NOT AS BEFORE'}, data ${dataState() === data ? 'same' : 'CHANGED'}`);
  check('U2b', 'the smoke then says the migration is not applied', 'SMOKE_PREREQ', smoke().slice(0, 12));
  check('U3', 'a second undo is refused', '20270503110000 is not in the ledger, so it is not applied here or what came later is unknown', undo());
  const [, run, before] = CASES_BEFORE_AFTER.B1;
  check('U4', 'the older matching is back', before, run());
  // The warnings are right when the earlier body refuses exactly the tanks they name, sent back as they are.
  const refusedNow = asOlderTablet(() => Object.entries(undoTanks).filter(([, { load }]) => !/^\d/.test(fix(load, sentBack(load)))).map(([name]) => name).sort().join(', '));
  check('U9', 'the earlier body refuses exactly the tanks the undo named, and still saves the others', 'mixed units, no rate, own substitute, rate units, renamed, twins, two rates, two units, two warehouses, uncounted', refusedNow);
  names = { [l.id]: 'line' };
  const whole = () => `${[twinTank, apartTank].map(filed).join(' / ')}, Shed ${drawn(base, '[TCR] Shed')}`;
  const kept = whole();
  const tries = asOlderTablet(() => [fix(twinTank, [row(base, 1, onLine(j, l)), row(twin, 10)]), fix(apartTank, sentBack(apartTank)), fix(apartTank, [row(base, 10, onLine(j, l))])]);
  check('U7', 'as the undo file says: neither kind of tank can be corrected then, as one row either, and nothing is lost', `${Array(3).fill(RELOAD).join(', ')} | same`, `${tries.join(', ')} | ${whole() === kept ? 'same' : 'CHANGED'}`);
  const again = applyAsOneMessage(FILE, { allowFailure: true });
  check('U5', 'the migration goes on again as the first time, and works', `applied, same | ${CASES_BEFORE_AFTER.B1[3]}`,
    `${again.status === 0 ? `applied, ${functionState() === stateAfter ? 'same' : 'DIFFERENT'}` : again.stderr.trim()} | ${run()}`);
  names = { [l.id]: 'line' };
  const [pair, places] = [sentBack(twinTank), sentBack(apartTank)];
  check('U8', 'with the migration on again both kinds can be corrected, each warehouse by its own amount', '1 crx line Main; 4 crx no line Main; 7 crx no line Main / 4 crx line Shed; 7 crx line Main, Shed 4',
    `${fix(twinTank, change(pair, indexOf(pair, (x) => x.amount === 3), { amount: 4 }))} / ${fix(apartTank, change(places, indexOf(places, (x) => x.amount === 3), { amount: 4 }))}, Shed ${drawn(base, '[TCR] Shed')}`);
  const twice = applyAsOneMessage(FILE, { allowFailure: true });
  check('U6', 'applying it twice is refused', 'TANK_CORRECTION_ROWS_PREFLIGHT', (/TANK_CORRECTION_ROWS_PREFLIGHT/.exec(twice.stderr) ?? ['ran'])[0]);
}

/** Applies the migration files an environment variable lists, in its order. */
function applyOthers(variable) {
  const files = (process.env[variable] ?? '').split(',').filter(Boolean);
  for (const file of files) {
    applyAsOneMessage(file);
    say(`${variable} ${path.basename(file)}`);
  }
  return files.length;
}

function prove() {
  psql(`BEGIN; SET LOCAL session_replication_role=replica;
      INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${CUSTOMER}','[TCR] Proof Farm',true,1);
      INSERT INTO public.vendors(id,name) VALUES ('${VENDOR_A}','[TCR] Vendor A'),('${VENDOR_B}','[TCR] Vendor B'); COMMIT;
    INSERT INTO public.warehouses(id,name,is_active) VALUES ('${SHED}','[TCR] Shed',true),('${BARN}','[TCR] Barn',true);
    INSERT INTO public.warehouses(name,is_active) SELECT '${MAIN}',true WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name='${MAIN}');
    INSERT INTO public.vehicles(id,vehicle_name,vehicle_type,status) VALUES ('${RIG}','[TCR] Rig','ground','active');
    UPDATE public.app_settings SET setting_value='true' WHERE setting_key='field_batch_stock_enabled';`);
  mainId = val(`SELECT id::text FROM public.warehouses WHERE name='${MAIN}';`);
  ownVendor = val('SELECT id::text FROM public.vendors WHERE is_customer_source LIMIT 1;');
  assert.ok(mainId && ownVendor, 'the main warehouse and the Customer vendor are there');
  applyOthers('TANK_ROWS_FIRST');

  say('--- BEFORE the migration ---');
  for (const [key, [name, run, before]] of Object.entries(CASES_BEFORE_AFTER)) check(`${key}a`, name, before, run());
  const tanksBefore = newTanks();
  const stateBefore = functionState();
  const apart = psql(readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n'), { allowFailure: true });
  check('A1', 'run one statement at a time the migration is refused and changes nothing', 'refused, as before', `${apart.status === 0 ? 'APPLIED' : 'refused'}, ${functionState() === stateBefore ? 'as before' : 'CHANGED'}`);

  applyAsOneMessage(FILE);
  const stateAfter = functionState();
  say('--- AFTER the migration ---');
  for (const [key, [name, run, , after]] of Object.entries(CASES_BEFORE_AFTER)) check(`${key}b`, name, after, run());
  for (const [key, [name, run, before, after]] of Object.entries(CASES_BEFORE_AFTER)) {
    const expected = { before, after }[FROM_OLDER_TABLET[key]] ?? FROM_OLDER_TABLET[key];
    check(`${key}o`, `from an older tablet: ${name}`, expected, asOlderTablet(run));
  }
  check('C1', 'an older tablet on a tank with two rows that read the same is told to reload, whichever row it changes, and nothing moves', OLDER_ON_TWINS, olderOnTwins());
  check('C3', 'an older tablet that took one row off and changed another to its product does not get the first one\'s supplier', `${RELOAD} | CRX stock 0 and 7`, olderSwap());
  const tanks = newTanks();
  check('C2', 'a new tank is filed as before: a product twice from one place is refused, and saved_input_id means nothing',
    `${tanksBefore} || twice: FIELD_LOAD_DUPLICATE_INPUT | with the key: 5 crx crx-line Main; 7 customer own-line Main`, `${tanks} || ${tanks}`);
  const refused = refusals();
  const ROW = 'FIELD_LOAD_CORRECTION_ROW_INVALID';
  const EXPECTED = { 'a new row with nothing in it': 'FIELD_LOAD_INPUT_AMOUNT_INVALID', 'a saved row that now holds another product, with nothing in it': 'FIELD_LOAD_INPUT_AMOUNT_INVALID', 'a new row from a closed warehouse': 'FIELD_LOAD_WAREHOUSE_INVALID', 'a saved row moved to a closed warehouse': 'FIELD_LOAD_WAREHOUSE_INVALID',
    "a new row on another tank's job line": 'FIELD_LOAD_JOB_LINE_INVALID' };
  Object.entries(refused).forEach(([what, answer], i) => check(`D${i + 1}`, `refused, tank and stock unchanged: ${what}`, EXPECTED[what] ?? ROW, answer));
  check('E1', 'what is sent beside the id cannot move a saved row to another line, supplier or rate', '6 crx crx-line Main, rate 0.25 gal/ac | CRX stock 6', claims());
  check('E7', 'nor is it checked: two different lines, another job, no job id at all or a rate that is none refuse nothing',
    [6, 7, 8, 9, 10].map((n) => `${n} crx crx-line Main`).join(', '), staleDetails());
  check('E2', 'two rows of one planned line count once each all the way: 7 and 3 gal of 200, half carried on, half sprayed',
    '3 crx line Main; 7 crx line Main | saved once, another request with that key: IDEMPOTENCY_INTENT_MISMATCH | CRX stock 11 for both tanks | carried on 5 | usage lines 1 | filed 1 line, 5', throughTheJob());
  check('E3', 'no login can call either function', '0', val(`SELECT count(*) FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) who
    WHERE p.oid IN ${PINNED} AND has_function_privilege(who,p.oid,'EXECUTE');`));
  const data = dataState();
  check('E4', 'the rolled-back smoke passes and writes nothing', 'SMOKE_PASS_ROLLBACK tank correction rows: S1 ok, S2 ok, S3 ok, data same', `${smoke()}, data ${dataState() === data ? 'same' : 'CHANGED'}`);
  const [one, two] = [mkProduct(), mkProduct()];
  const [mine, theirs] = [planned(one, VENDOR_A), planned(two, VENDOR_B, 0.5)]; const bought = mkJob([mine, theirs]);
  mix([bought], [row(one, 5, onLine(bought, mine)), row(two, 2, onLine(bought, theirs))]);
  check('E5', 'the smoke catches a tank shown wrong: a row left out, rows twice, one id on every row, another row\'s rate or supplier, another warehouse name or job, or no supplier name', Array(8).fill('caught').join(', '), Object.values(WRONG).map(smokeOnWrong).join(', '));
  check('E6', 'and it left the function as it was', 'as after the migration', functionState() === stateAfter ? 'as after the migration' : 'CHANGED');
  proveUndo(stateBefore, stateAfter);
  const last = applyOthers('TANK_ROWS_AFTER');
  if (last > 0) for (const [key, [name, run, , after]] of Object.entries(CASES_BEFORE_AFTER)) check(`${key}c`, `${name} (the other files applied last)`, after, run());
}

try {
  prepareDatabase();
  prove();
  const failed = CASES.filter((c) => !c.pass);
  say(failed.length ? `PROOF_FAIL ${failed.length} of ${CASES.length}` : `PROOF_PASS ${CASES.length} cases candidate_sha256=${HASH}`);
  process.exitCode = failed.length ? 1 : 0;
} finally {
  if (!KEEP) removeContainer();
  if (process.env.TANK_ROWS_LOG) writeFileSync(process.env.TANK_ROWS_LOG, `${OUT.join('\n')}\n`);
}
