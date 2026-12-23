#!/usr/bin/env node
/**
 * Local proof for 20270502190000_watchdog_label_rate_units: Watchdog's over-label flag compares different units of one
 * kind and adds up split lines (docs/plans/2026-12-23-watchdog-label-rate-units-CONTRACT.md, proof cases 1-15).
 * Builds the checked-in baseline plus every migration before the candidate (shared undo-paths harness, local Docker, no
 * network), runs the sweep on the OLD function, applies the candidate, then runs the same sweep on the new one. Also
 * compares the database with the screen's own code (src/lib/labelGuardrails.ts) over a grid of units, forms and rates.
 *
 * Run: node scripts/smoke/prove-watchdog-label-rate-units-local.mjs   (needs Docker; KEEP_CONTAINER=1 keeps the
 * database; REUSE_CONTAINER=1 with UNDO_PATHS_CONTAINER=<name> runs on one already built up to the candidate)
 * Prints WATCHDOG_LABEL_RATE_UNITS_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundleNodeEsm } from './bundle-node-esm.mjs';

process.env.UNDO_PATHS_CONTAINER ||= `crx-screen-watchdogunits-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, psql, docker, USERS, id, NAME, ROOT, applyAsOneMessage } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270502190000_watchdog_label_rate_units.sql';
const MIGRATION = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'watchdog-label-rate-units-reverse.sql');
const KEEP = process.env.KEEP_CONTAINER === '1';
const REUSE = process.env.REUSE_CONTAINER === '1';

const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, allowFailure: true });
const rows = (sql) => {
  const r = run(`SELECT COALESCE(json_agg(t), '[]'::json)::text FROM (${sql}) t;`);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const as = (uid, sql) => `BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);
  SELECT set_config('request.jwt.claim.sub', '${uid}', true); SET LOCAL ROLE authenticated; ${sql} COMMIT;`;
const call = (uid, args = '') => {
  const r = run(as(uid, `SELECT public.refresh_watchdog_flags(${args})::text;`));
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split(/\r?\n/).at(-1));
};
const refused = (uid, args, pattern, note) => {
  const r = run(as(uid, `SELECT public.refresh_watchdog_flags(${args});`));
  assert.notEqual(r.status, 0, `${note}: was not refused`);
  assert.match(r.stderr, pattern, note);
};
const q = (v) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const labelFlags = () => rows(`SELECT f.entity_id AS line, f.message, f.detail, f.severity, f.natural_key FROM public.watchdog_flags f
  WHERE f.flag_type = 'rate_over_label'`);
const otherFlags = () => rows(`SELECT natural_key, flag_type, severity, entity_type, entity_id, job_id, invoice_id, product_id, field_id,
  customer_id, message, detail FROM public.watchdog_flags WHERE flag_type <> 'rate_over_label' ORDER BY natural_key`);
const identity = () => rows(`SELECT p.oid::regprocedure::text AS sig, md5(p.prosrc) AS body, p.proacl::text AS acl, p.prosecdef, p.proconfig,
  p.proowner::regrole::text AS owner, obj_description(p.oid) AS comment FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('refresh_watchdog_flags', '_watchdog_rate_unit') ORDER BY 1`);

// Every run has its own tag, so a reused database never meets an earlier run's records.
const RUN = `WD${randomBytes(3).toString('hex')}`;
let seq = 0;
const nextId = () => id(`${RUN.slice(2)}${(seq += 1).toString(16).padStart(6, '0')}`);
const CUST = nextId();
const products = []; const jobs = []; const lines = [];
const product = (form, max, maxUnit, suggested = null, suggestedUnit = null) => {
  const p = { id: nextId(), form, max, maxUnit, suggested, suggestedUnit };
  products.push(p);
  return p;
};
const job = (specs, { status = 'completed', deleted = false } = {}) => {
  const j = { id: nextId(), status, deleted };
  jobs.push(j);
  return specs.map(([p, rate, unit]) => {
    const l = { id: nextId(), job: j.id, p, rate, unit };
    lines.push(l);
    return l;
  });
};
const insertAll = () => {
  psql(`SET session_replication_role = replica;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, category, is_active, max_label_rate, max_label_rate_unit, rate_per_acre, rate_unit)
    VALUES ${products.map((p) => `('${p.id}', '[PROVER] ${RUN} ${p.id.slice(-5)}', '${RUN}-${p.id.slice(-5)}', '${p.form}', '${{ liquid: 'Gal', dry: 'Lb' }[p.form] ?? 'Ea'}', 'Herbicide', true,
      ${q(p.max)}, ${q(p.maxUnit)}, ${q(p.suggested)}, ${q(p.suggestedUnit)})`).join(',\n')};
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, deleted_at)
    VALUES ${jobs.map((j) => `('${j.id}', '${RUN}-${j.id.slice(-5)}', '${CUST}', '${j.status}', current_date - 30, ${j.deleted ? 'now()' : 'NULL'})`).join(',\n')};
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit)
    VALUES ${lines.map((l) => `('${l.id}', '${l.job}', '${l.p.id}', 1, 'Gal', ${q(l.rate)}, ${q(l.unit)})`).join(',\n')};`);
  products.length = 0; jobs.length = 0; lines.length = 0;
};

try {
  const work = mkdtempSync(path.join(tmpdir(), 'watchdog-units-'));
  let compareMixToMaxRates;
  try {
    const bundle = path.join(work, 'labelGuardrails.mjs');
    await bundleNodeEsm(path.join(ROOT, 'src', 'lib', 'labelGuardrails.ts'), bundle);
    ({ compareMixToMaxRates } = await import(pathToFileURL(bundle).href));
  } finally { rmSync(work, { recursive: true, force: true }); }

  if (!REUSE) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  const before = identity();
  assert.deepEqual(before.map((x) => x.sig), ['refresh_watchdog_flags(uuid,numeric,numeric)']);
  assert.equal(before[0].body, '8b3bea70f6ab641efa40bc4ddce8a0ff', 'the local old body is the body read live');

  // ── Named cases. over: a label flag on the new body; wasOver: also on the old one. ──
  const cases = [];
  const expect = (name, specs, over, { wasOver = specs.map(() => false), combined, ...opts } = {}) => {
    const made = job(specs, opts);
    made.forEach((l, i) => cases.push({ name: `${name} [line ${i + 1}]`, line: l.id, over: over[i], wasOver: wasOver[i], combined: combined?.[i] ?? null }));
  };
  const DRY = product('dry', 2, 'lb/A'); const DRYOZ = product('dry', 10, 'oz/A');
  const LIQ = product('liquid', 2, 'pt/A'); const QT = product('liquid', 1, 'qt/A'); const GAL = product('liquid', 1, 'gal/A'); const FL = product('liquid', 32, 'fl oz/A');
  const CWT = product('liquid', 5, 'fl oz/cwt'); const ROW = product('dry', 1, 'oz/1000 ft row'); const EACH = product('each', 10, 'oz/A');
  const DRYFL = product('dry', 10, 'fl oz/A'); const GRAM = product('dry', 1, 'lb/A'); const KG = product('dry', 2, 'kg/A'); const ZERO = product('dry', 0, 'lb/A');
  expect('1 dry over: 40 Dry oz against 2 lb/A', [[DRY, 40, 'Dry oz']], [true]);
  expect('1 dry exactly at the maximum: 32 Dry oz', [[DRY, 32, 'Dry oz']], [false]);
  expect('1 dry under: 30 Dry oz', [[DRY, 30, 'Dry oz']], [false]);
  expect('1 dry just over: 32.0001 Dry oz', [[DRY, 32.0001, 'Dry oz']], [true]);
  expect('2 liquid over: 40 oz against 2 pt/A', [[LIQ, 40, 'oz']], [true]);
  expect('2 liquid exactly at the maximum: 32 oz', [[LIQ, 32, 'oz']], [false]);
  expect('2 liquid under: 20 fl oz against 1 gal/A', [[GAL, 20, 'fl oz']], [false]);
  expect('2 liquid: 130 oz against 1 gal/A', [[GAL, 130, 'oz']], [true]);
  expect('3 split over: 24 oz + 1.5 pt against 1 qt/A', [[QT, 24, 'oz'], [QT, 1.5, 'Pt']], [true, true], { combined: [1.5, 1.5] });
  expect('3 split exactly at the maximum: 16 oz + 1 pt', [[QT, 16, 'oz'], [QT, 1, 'Pt']], [false, false]);
  expect('3 split in one unit: 20 + 20 fl oz against 32 fl oz/A', [[FL, 20, 'fl oz'], [FL, 20, 'fl oz']], [true, true], { combined: [40, 40] });
  expect('3 split, one line over alone', [[QT, 40, 'oz'], [QT, 1, 'oz']], [true, true], { combined: [null, 1.28125] });
  expect('3 split with a line that cannot be compared', [[QT, 24, 'oz'], [QT, 40, 'Dry oz']], [false, false]);
  expect('3 split leaves out a line with no rate', [[QT, 24, 'oz'], [QT, null, 'Gal'], [QT, 0, 'Gal']], [false, false, false]);
  expect('3 same product on another job (a)', [[QT, 24, 'oz']], [false]);
  expect('3 same product on another job (b)', [[QT, 1.5, 'Pt']], [false]);
  expect('3 two different products on one job', [[QT, 24, 'oz'], [FL, 24, 'oz']], [false, false]);
  expect('4 weight against volume', [[LIQ, 400, 'Dry oz']], [false]);
  expect('4 volume against weight', [[DRY, 400, 'fl oz']], [false]);
  expect('4 per acre against per cwt', [[CWT, 400, 'fl oz']], [false]);
  expect('4 per acre against per 1000 ft row', [[ROW, 400, 'Dry oz']], [false]);
  expect('4 per 100 gal against per acre', [[LIQ, 400, 'oz/100 gal']], [false]);
  expect('4 same per-cwt text compares alone, as before', [[CWT, 6, 'fl oz/cwt']], [true], { wasOver: [true] });
  expect('4 per-cwt lines are not added up', [[CWT, 3, 'fl oz/cwt'], [CWT, 3, 'fl oz/cwt']], [false, false]);
  expect('5 Dry oz against oz/A on a dry product', [[DRYOZ, 12, 'Dry oz']], [true]);
  expect('5 bare oz against lb/A on a dry product', [[DRY, 33, 'oz']], [true]);
  expect('5 bare oz against lb/A, under', [[DRY, 31, 'oz']], [false]);
  expect('5 Dry oz against oz/A on an each product is not converted', [[EACH, 400, 'Dry oz']], [false]);
  expect('5 bare oz against oz/A on an each product, as before', [[EACH, 11, 'oz']], [true], { wasOver: [true] });
  expect('6 same unit over, as before', [[DRY, 3, 'Lb']], [true], { wasOver: [true] });
  expect('6 same unit under, as before', [[DRY, 2, 'Lb']], [false]);
  expect('6 kg against kg over, as before', [[KG, 3, 'kg']], [true], { wasOver: [true] });
  expect('6 bare oz against a fluid maximum on a dry product is weight now', [[DRYFL, 12, 'oz']], [false], { wasOver: [true] });
  expect('6 kg against lb stays unchecked', [[DRY, 50, 'kg']], [false]);
  expect('1 grams exactly a pound', [[GRAM, 453.59237, 'g']], [false]);
  expect('1 grams split exactly a pound', [[GRAM, 100, 'g'], [GRAM, 353.59237, 'g']], [false, false]);
  expect('1 grams just over a pound', [[GRAM, 453.59238, 'g']], [true]);
  expect('6 a zero maximum is none on file, same unit', [[ZERO, 3, 'Lb']], [false], { wasOver: [true] });
  expect('6 a zero maximum is none on file, other unit and split', [[ZERO, 40, 'Dry oz'], [ZERO, 3, 'Lb']], [false, false], { wasOver: [false, true] });
  expect('8 scheduled job', [[DRY, 40, 'Dry oz']], [false], { status: 'scheduled' });
  expect('8 in-progress job', [[DRY, 40, 'Dry oz']], [false], { status: 'in_progress' });
  expect('8 deleted job', [[DRY, 40, 'Dry oz']], [false], { deleted: true });
  expect('8 invoiced job', [[DRY, 40, 'Dry oz']], [true], { status: 'invoiced' });

  // Case 7: the suggested-rate fallback (three times the suggested rate).
  const NOMAX = product('liquid', null, null, 10, 'oz'); const OTHERKIND = product('liquid', 2, 'lb/A', 10, 'oz'); const NOWCOMPARED = product('liquid', 1, 'gal/A', 10, 'oz'); const ZEROMAX = product('liquid', 0, 'oz/A', 10, 'oz');
  const [fbNoMax] = job([[NOMAX, 31, 'oz']]); const [fbKind] = job([[OTHERKIND, 31, 'oz']]);
  const [fbNow] = job([[NOWCOMPARED, 31, 'oz']]); const [fbUnder] = job([[NOMAX, 30, 'oz']]); const [fbZero] = job([[ZEROMAX, 31, 'oz']]);

  // Case 14: one of each other flag.
  const F1 = nextId(); const F2 = nextId(); const DIV = nextId(); const PRIOR = nextId(); const CUR = nextId(); const REI = nextId();
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${CUST}', '[PROVER] ${RUN} Farm', true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES ('${F1}', '${CUST}', '[PROVER] North', 80), ('${F2}', '${CUST}', '[PROVER] South', 40);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, category, is_active, rei_hours) VALUES ('${REI}', '[PROVER] ${RUN} Reentry', '${RUN}-REI', 'liquid', 'Gal', 'Herbicide', true, 48);
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, scheduled_time, applied_acres) VALUES
      ('${DIV}', '${RUN}-DIV', '${CUST}', 'completed', current_date - 20, '08:00', 60), ('${PRIOR}', '${RUN}-PRIOR', '${CUST}', 'completed', current_date - 10, '08:00', 40),
      ('${CUR}', '${RUN}-CUR', '${CUST}', 'completed', current_date - 9, '08:00', 40);
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${DIV}', '${F1}', 80, 0), ('${PRIOR}', '${F2}', 40, 0), ('${CUR}', '${F2}', 40, 0);
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, rate_per_acre, rate_unit) VALUES ('${PRIOR}', '${REI}', 1, 1, 'Pt');
    INSERT INTO public.invoices (customer_id, invoice_number, job_id, status, created_by) VALUES ('${CUST}', '${RUN}-I1', '${DIV}', 'draft', '${USERS.admin}'), ('${CUST}', '${RUN}-I2', '${DIV}', 'draft', '${USERS.admin}');
    INSERT INTO public.invoices (customer_id, invoice_number, blend_ticket_id, status, created_by) VALUES ('${CUST}', '${RUN}-B1', '${F1}', 'draft', '${USERS.admin}'), ('${CUST}', '${RUN}-B2', '${F1}', 'draft', '${USERS.admin}');`);
  insertAll();

  // Old body.
  call(USERS.admin);
  const oldLabel = labelFlags(); const oldOther = otherFlags();
  const reason = (list, line) => list.find((f) => f.line === line)?.detail.flag_reason ?? null;
  for (const c of cases) assert.equal(reason(oldLabel, c.line) === 'label_max', c.wasOver, `OLD body, ${c.name}`);
  assert.deepEqual([...new Set(oldOther.map((f) => f.flag_type))].sort(), ['acre_divergence', 'double_bill', 'rei_not_cleared']);
  assert.equal(oldOther.filter((f) => f.natural_key.startsWith('double_bill:bt_')).length, 2, 'the blend-ticket double bill is covered');
  assert.equal(reason(oldLabel, fbNow.id), 'fallback_multiple');
  console.log(`[old] ${cases.filter((c) => c.over && !c.wasOver).length} over-label lines raised no label flag before the change`);

  // Without the wrapper transaction the file refuses and changes nothing.
  docker(['cp', MIGRATION, `${NAME}:/tmp/candidate.sql`]);
  const loose = run('\\i /tmp/candidate.sql');
  assert.match(loose.stderr, /WATCHDOG_LABEL_UNITS_NOT_IN_TRANSACTION/);
  assert.deepEqual(identity(), before, 'a loose run changed something');

  applyAsOneMessage(MIGRATION);
  const after = identity();
  assert.deepEqual(after.map((x) => x.sig), ['_watchdog_rate_unit(text,text)', 'refresh_watchdog_flags(uuid,numeric,numeric,text)']);
  for (const k of ['acl', 'prosecdef', 'proconfig', 'owner']) assert.deepEqual(after[1][k], before[0][k], `${k} changed`);
  assert.equal(after[0].acl, '{postgres=X/postgres}', 'the helper stays private');
  assert.match(applyAsOneMessage(MIGRATION, { allowFailure: true }).stderr, /WATCHDOG_LABEL_UNITS_PREFLIGHT/, 'a second apply is refused');

  // New body, as an admin; a sales rep's sweep gives the same flags.
  const summary = call(USERS.admin);
  assert.deepEqual(Object.keys(summary).sort(), ['flags_deleted', 'flags_total', 'scope']);
  const now = labelFlags();
  for (const c of cases) {
    const f = now.find((x) => x.line === c.line);
    assert.equal(f?.detail.flag_reason === 'label_max', c.over, `NEW body, ${c.name}`);
    if (f) assert.equal(f.detail.combined_rate, c.combined, `combined rate, ${c.name}`);
    if (f) assert.equal(f.severity, 'warning');
    if (f) assert.equal(f.natural_key, `rate_over_label:jc:${c.line}`);
  }
  assert.equal(reason(now, fbNoMax.id), 'fallback_multiple'); assert.equal(reason(now, fbKind.id), 'fallback_multiple'); assert.equal(reason(now, fbZero.id), 'fallback_multiple');
  assert.equal(reason(now, fbUnder.id), null); assert.equal(reason(now, fbNow.id), null, 'under a maximum it is now compared with: no fallback flag');
  for (const l of [fbNoMax.id, fbKind.id]) assert.equal(now.find((f) => f.line === l).message, oldLabel.find((f) => f.line === l).message);
  assert.deepEqual(otherFlags(), oldOther, 'another flag type changed');
  const message = (name) => now.find((f) => f.line === cases.find((c) => c.name.startsWith(name)).line).message.replace(/^.*?(applied at)/, '$1');
  assert.equal(message('1 dry over'), 'applied at 40 Dry oz/acre exceeds label max of 2 lb/A');
  assert.equal(message('3 split over'), "applied at 24 oz/acre, together 1.5 qt/A with this product's other lines, exceeds label max of 1 qt/A");
  assert.equal(message('4 same per-cwt'), 'applied at 6 fl oz/cwt exceeds label max of 5 fl oz/cwt');
  const strip = (list) => list.map(({ line, message: m, detail }) => ({ line, m, detail })).sort((a, b) => a.line.localeCompare(b.line));
  call(USERS.rep); assert.deepEqual(strip(labelFlags()), strip(now), 'the rep sweep differs');
  console.log(`[new] ${cases.length} label cases, the fallback and the other flag types are as the contract says`);
  for (const n of ['1 dry over', '2 liquid over', '3 split over']) console.log(`      ${message(n)}`);

  // Case 12: the calls the deployed screens make.
  const oneJob = rows(`SELECT job_id FROM public.job_chemicals WHERE id = '${cases[0].line}'`)[0].job_id;
  assert.equal(call(USERS.admin, `p_job_id => '${oneJob}', p_acre_divergence_threshold => 10, p_rate_fallback_multiple => 3`).scope, `job:${oneJob}`);
  assert.equal(call(USERS.admin, 'p_job_id => NULL, p_acre_divergence_threshold => 10, p_rate_fallback_multiple => 3').scope, 'all');

  // Case 9: a dismissed flag stays dismissed.
  const flagId = rows(`SELECT id FROM public.watchdog_flags WHERE natural_key = 'rate_over_label:jc:${cases[0].line}'`)[0].id;
  assert.equal(run(as(USERS.admin, `SELECT public.dismiss_watchdog_flag('${flagId}', 'looks_fine', NULL, NULL, '${RUN}-dismiss-1');`)).status, 0);
  call(USERS.admin);
  assert.equal(rows(`SELECT 1 AS x FROM public.watchdog_flags f JOIN public.watchdog_flag_dismissals d ON d.flag_id = f.id WHERE f.id = '${flagId}'`).length, 1);

  // Case 10: who may run it.
  for (const extra of ['', `p_idempotency_key => '${RUN}-denied'`]) {
    refused(USERS.driver, extra, /WATCHDOG_ACCESS_DENIED/, 'driver'); refused(USERS.applicator, extra, /WATCHDOG_ACCESS_DENIED/, 'applicator');
  }
  const anon = run('BEGIN; SET LOCAL ROLE anon; SELECT public.refresh_watchdog_flags(); COMMIT;');
  assert.match(anon.stderr, /permission denied for function refresh_watchdog_flags/);
  const direct = run(as(USERS.admin, "SELECT * FROM public._watchdog_rate_unit('oz', 'dry');"));
  assert.match(direct.stderr, /permission denied for function _watchdog_rate_unit/);
  assert.equal(rows(`SELECT 1 AS x FROM public.idempotency_keys WHERE idempotency_key = '${RUN}-denied'`).length, 0);

  // Case 11: the retry key.
  const first = call(USERS.admin, `p_idempotency_key => '${RUN}-key-1'`);
  const [late] = job([[DRY, 40, 'Dry oz']]); insertAllKeepingProducts(late);
  assert.deepEqual(call(USERS.admin, `p_idempotency_key => '${RUN}-key-1'`), first, 'a replay returns the first answer');
  assert.equal(labelFlags().some((f) => f.line === late.id), false, 'a replay does not sweep');
  refused(USERS.rep, `p_idempotency_key => '${RUN}-key-1'`, /IDEMPOTENCY_ACTOR_MISMATCH/, 'another user');
  assert.deepEqual(call(USERS.admin, `p_acre_divergence_threshold => 10.0, p_rate_fallback_multiple => 3.00, p_idempotency_key => '${RUN}-key-1'`), first, '10.0 is the same request as 10');
  refused(USERS.admin, `p_rate_fallback_multiple => 4, p_idempotency_key => '${RUN}-key-1'`, /IDEMPOTENCY_INTENT_MISMATCH/, 'other arguments');
  refused(USERS.admin, "p_idempotency_key => ' '", /IDEMPOTENCY_KEY_REQUIRED/, 'blank key');
  refused(USERS.admin, `p_idempotency_key => '${RUN}-dismiss-1'`, /IDEMPOTENCY_CROSS_OP_KEY_REUSE/, "another operation's key");
  call(USERS.admin);
  assert.equal(labelFlags().some((f) => f.line === late.id), true, 'a call with no key sweeps');
  console.log('[access] refusals, retry key, dismissal and the deployed calls hold');

  // Case 13: the database against the screen's own code. Every line unit against every maximum unit on every form, plus split pairs.
  const UNITS = ['oz', 'Oz', 'OZ/acre', 'oz.', 'ounces', 'fl oz', 'fl. oz', 'floz', 'fluid ounce', 'fluid ounces', 'Dry oz', 'dry ounce', 'dry oz/ac', 'Pt', 'pints/A', 'qt', 'quart per acre',
    'pt per ac', 'Gal', 'gl', 'LB', 'lbs / acre', 'pounds', 'g', 'grams', 'MG', 'milligrams', 'kg', 'L', 'ml', 'ton', 'Ea', 'Unit', 'fl oz/cwt', 'oz/100 gal', 'fl oz per 100 gal', 'qt\t', '\u00a0oz\u200b', ''];
  const RATES = [0.02, 0.9, 2, 2.0001, 15, 31.9, 32, 32.1, 64.5, 257, 1000, 90000];
  const FORMS = ['liquid', 'dry', 'each'];
  const grid = [];
  let n = 0;
  // A zero maximum is "none on file" on both sides.
  for (const form of FORMS) { const p = product(form, 0, 'oz/A'); for (const unit of UNITS) grid.push(job([[p, 32, unit || null]])); }
  for (const form of FORMS) for (const maxUnit of UNITS) {
    const p = product(form, 2, maxUnit || null);
    for (const unit of UNITS) {
      n += 1;
      grid.push(job([[p, RATES[(n * 7) % RATES.length], unit || null]]));
      if (n % 3 === 0) grid.push(job([[p, RATES[n % RATES.length], unit || null], [p, RATES[(n * 5) % RATES.length], UNITS[(n * 11) % UNITS.length] || null]]));
    }
  }
  const screen = new Map();
  for (const made of grid) {
    const answers = compareMixToMaxRates(made.map((l) => ({ product_id: l.p.id, rate_per_acre: l.rate, rate_unit: l.unit, max_label_rate: l.p.max, max_label_rate_unit: l.p.maxUnit, product_form: l.p.form })));
    made.forEach((l, i) => screen.set(l.id, { ...answers[i], l }));
  }
  insertAll();
  const started = Date.now();
  call(USERS.admin);
  const took = Date.now() - started;
  const db = new Map(labelFlags().map((f) => [f.line, f]));
  let over = 0; const differ = [];
  for (const [line, s] of screen) {
    const f = db.get(line);
    if (s.status === 'over') over += 1;
    const same = (f != null) === (s.status === 'over') && (f?.detail.combined_rate == null) === (s.combinedRate == null)
      && (s.combinedRate == null || Math.abs(f.detail.combined_rate / s.combinedRate - 1) < 1e-9);
    if (!same) differ.push(`${s.l.rate} "${s.l.unit}" against 2 "${s.l.p.maxUnit}" on ${s.l.p.form}: screen ${s.status}/${s.combinedRate}, database ${f ? `flag ${f.detail.combined_rate}` : 'none'}`);
  }
  assert.equal(differ.length, 0, `${differ.length} differ:\n${differ.slice(0, 25).join('\n')}`);
  assert.ok(over > 200 && over < screen.size - 200, 'the grid must hold both answers');
  console.log(`[parity] ${screen.size} lines, ${over} over: the database and the screen agree on every one (a full sweep took ${took} ms)`);

  // Case 15: undo, then apply again.
  docker(['cp', REVERSE, `${NAME}:/tmp/reverse.sql`]);
  const reverse = () => docker(['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/reverse.sql'], { allowFailure: true });
  const looseUndo = run('\\i /tmp/reverse.sql');
  assert.match(looseUndo.stderr, /run this file as one transaction/);
  assert.deepEqual(identity(), after, 'a loose rollback changed something');
  const undone = reverse();
  assert.equal(undone.status, 0, undone.stderr);
  assert.deepEqual(identity(), before, 'the reverse script does not restore the old function exactly');
  assert.match(reverse().stderr, /WATCHDOG_LABEL_UNITS_REVERSE/, 'a second rollback is refused');
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${CANDIDATE.replace('.sql', '')}';`);
  applyAsOneMessage(MIGRATION);
  assert.deepEqual(identity(), after);
  console.log('[undo] the reverse script restores the old function exactly, and the migration applies again');
  assert.ok(readFileSync(MIGRATION, 'utf8').length > 0);
  console.log('WATCHDOG_LABEL_RATE_UNITS_PROOF_PASS');
} finally {
  if (!KEEP && !REUSE) removeContainer();
}

/** Inserts a job made after insertAll() whose product is already in the database. */
function insertAllKeepingProducts(line) {
  psql(`SET session_replication_role = replica;
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date) VALUES ('${line.job}', '${RUN}-LATE', '${CUST}', 'completed', current_date - 30);
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit) VALUES ('${line.id}', '${line.job}', '${line.p.id}', 1, 'Gal', ${line.rate}, '${line.unit}');`);
  jobs.length = 0; lines.length = 0;
}
