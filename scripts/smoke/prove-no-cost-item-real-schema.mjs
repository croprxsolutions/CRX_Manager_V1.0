#!/usr/bin/env node
/**
 * Real-schema proof for 20270501100000_no_cost_item_products (contract:
 * docs/plans/2026-12-20-zero-cost-products-and-quote-line-release-CONTRACT.md, Mason 2026-12-21 M1-M5).
 * Builds the production baseline plus every migration before the candidate (Docker, no network), runs the red case,
 * applies the candidate, then runs every case signed in through PostgREST's role (authenticated).
 *   red      Before: a quote line of a $0-cost product is refused COST_BASIS_REQUIRED (the 2026-12-20 incident).
 *   mark     A rep cannot mark; an admin cannot mark a $5 product, cannot mark without a reason, cannot mark a
 *            product with history; an admin marks Water ($0, no history); the same key replays; the browser cannot
 *            read or write the mark; a new product cannot start marked; the mark cannot be removed; the cost cannot
 *            move off $0 through the governed pricing path.
 *   quote    A rep saves a quote with Water at $0 and a $10 product: Water's line records 0 cost and 0 profit.
 *            Water at $0.50 is refused PRICE_FIXED_AT_ZERO; an unmarked $0 product is still refused.
 *   copy     duplicate_quote copies the Water line at 0 cost.
 *   version  A saved version restores with the Water line at 0 cost.
 *   convert  The booking converts: the Water order line has price 0, cost 0, profit 0; the commission row's profit is
 *            the $10 product's profit only.
 *   draw     A planned booking with Water draws down: the drawn Water line has cost 0.
 *   order    An order edit setting Water to $0.50 is refused; an invoice line for Water at $0.50 is refused.
 * Run: node scripts/smoke/prove-no-cost-item-real-schema.mjs   (needs Docker). Prints NO_COST_ITEM_PROOF_PASS.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-nocost-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, ROOT, applyAsOneMessage, docker, NAME } =
  await import('./undo-paths/harness.mjs');
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

const CANDIDATE = '20270501100000_no_cost_item_products.sql';
const { admin: ADMIN, rep: REP } = USERS;
const RUN = Date.now().toString(36);
const lit = (v) => (v === null ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
const j = (v) => `${lit(JSON.stringify(v))}::jsonb`;
const as = (uid, sql) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`, { allowFailure: true });
const asOwner = (sql) => psql(`BEGIN; ${claims(ADMIN)} ${sql} COMMIT;`, { allowFailure: true });
const err = (r) => (/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '').trim();
function ok(r, what) { assert.equal(r.status, 0, `${what}:\n${r.stdout}\n${r.stderr}`); return r.stdout; }
function refused(r, code, what) {
  assert.notEqual(r.status, 0, `${what}: expected ${code}, but it succeeded`);
  assert.match(err(r), new RegExp(code), `${what}: expected ${code}, got: ${err(r)}`);
}
const T0 = Date.now();
const step = (s) => console.log(`[no-cost] ${Math.round((Date.now() - T0) / 1000)}s ${s}`);

// Every registered smoke chain covering a function this candidate re-emits or reaches: a chain that passed before the
// candidate must pass after it (each runs in its own rolled-back transaction).
const COVERS = new Set(['save_quote', 'convert_quote_to_order', 'draw_down_quote', 'duplicate_quote', 'restore_quote_version',
  '_enforce_below_cost_line', 'transfer_job_to_invoice', 'get_admin_cost_fields', 'create_invoice_from_blend_ticket',
  'update_order_items', 'save_invoice', 'price_order', 'save_purchase_order', 'create_purchase_order', 'update_purchase_order',
  'receive_purchase_order', 'receive_po_items', 'cancel_purchase_order', 'receive_po_items_with_excess_notice',
  'receiving_damage_receipts', 'po_cost_expected_cost', 'section9_po_ap_high_remediation']);
const SPECS = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'smoke', 'smoke-specs.json'), 'utf8')).specs;
const CHAINS = [...new Set(Object.entries(SPECS).filter(([k, v]) => v.chain && [k, ...(v.covers ?? [])].some((c) => COVERS.has(c)))
  .map(([, v]) => v.chain))];
// `withCandidate`: the candidate is installed inside the chain's own rolled-back transaction, so each chain runs
// without and with the candidate on the same seeded database. The chains are shared out over SHARDS copies of that
// database (one psql session each), and both runs of a chain use the same copy.
const SHARDS = Array.from({ length: 6 }, (_, i) => `nc_shard_${i}`);
function admin(sql) {
  // Swapping a database can crash pg_net's worker, which restarts the server. A refused connection ran nothing, so
  // only that is tried again; any other failure stops the proof.
  for (let i = 0; ; i += 1) {
    const r = docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
      { input: sql, allowFailure: true });
    if (r.status === 0) return r.stdout;
    if (i >= 60 || !/^psql: error: connection to server .*(in recovery mode|starting up|shutting down)/s.test(r.stderr)) {
      throw new Error(r.stderr || r.stdout);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
}
function closeDatabase(db) {
  admin(`ALTER DATABASE ${db} ALLOW_CONNECTIONS false;`);
  admin(`SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE datname = '${db}';`);
}
function copyDatabase(source, targets) {
  // A template may have no other session (pg_cron keeps one open), so new connections are refused while it is copied.
  // Per-database settings are not part of a copy and are replayed onto each one.
  const owner = admin(`SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '${source}';`).trim();
  closeDatabase(source);
  try {
    for (const db of targets) admin(`CREATE DATABASE ${db} TEMPLATE ${source} OWNER ${owner} STRATEGY FILE_COPY;`);
  } finally { admin(`ALTER DATABASE ${source} ALLOW_CONNECTIONS true;`); }
  for (const db of targets) {
    admin(`SELECT format('ALTER %s SET %I = %s;', CASE WHEN s.setrole = 0 THEN 'DATABASE ${db}'
        ELSE format('ROLE %I IN DATABASE ${db}', pg_get_userbyid(s.setrole)) END, split_part(c, '=', 1),
        CASE WHEN split_part(c, '=', 1) = 'search_path' THEN substr(c, strpos(c, '=') + 1) ELSE quote_literal(substr(c, strpos(c, '=') + 1)) END)
      FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase, unnest(s.setconfig) c WHERE d.datname = '${source}' \\gexec
`);
  }
}
// Replaying the schema takes minutes and the checks take seconds. With CRX_PROVER_KEEP=1 and a fixed
// UNDO_PATHS_CONTAINER the replayed database, before any fixture, is kept as nc_base and the next run starts from a
// copy of it, but only while every migration before the candidate, the baseline and the harness are unchanged.
const BASE = 'nc_base';
function baseFingerprint() {
  const hash = createHash('sha256');
  const add = (file) => hash.update(path.basename(file)).update(readFileSync(file, 'utf8').replaceAll('\r\n', '\n'));
  const migrations = path.join(ROOT, 'supabase', 'migrations');
  for (const f of readdirSync(migrations).filter((n) => n.endsWith('.sql') && n < CANDIDATE).sort()) add(path.join(migrations, f));
  const baselines = path.join(ROOT, 'supabase', 'baselines');
  for (const f of readdirSync(baselines, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name).sort()) add(path.join(baselines, f));
  add(path.join(ROOT, 'scripts', 'smoke', 'undo-paths', 'harness.mjs'));
  add(path.join(ROOT, 'scripts', 'list-post-baseline-migrations.mjs'));
  return hash.digest('hex');
}
function buildDatabase() {
  const want = baseFingerprint();
  const kept = process.env.CRX_PROVER_KEEP === '1' && docker(['inspect', NAME], { allowFailure: true }).status === 0
    ? admin(`SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = '${BASE}';`).trim() : '';
  if (kept === want) {
    // An interrupted run may have left it dropped already.
    if (admin("SELECT 1 FROM pg_database WHERE datname = 'postgres';").trim()) {
      closeDatabase('postgres');
      admin('DROP DATABASE postgres WITH (FORCE);');
    }
    for (const db of SHARDS) admin(`DROP DATABASE IF EXISTS ${db} WITH (FORCE);`);
    copyDatabase(BASE, ['postgres']);
    // pg_net's worker can crash the server once when its database is swapped; Postgres recovers by itself. Go on only
    // when both background workers have stayed up on the new database for three seconds.
    let steady = 0;
    for (let i = 0; i < 120 && steady < 6; i += 1) {
      const up = docker(['exec', NAME, 'psql', '-U', 'supabase_admin', '-d', 'template1', '-X', '-A', '-t', '-c',
        "SELECT count(DISTINCT backend_type) FROM pg_stat_activity WHERE datname = 'postgres' AND backend_type ~ '^pg_(cron|net)'"], { allowFailure: true });
      steady = up.status === 0 && up.stdout.trim() === '2' ? steady + 1 : 0;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
    assert.equal(steady, 6, 'the restored database did not settle');
    step('started from the kept replayed database (same migrations, baseline and harness)');
    return;
  }
  assert.equal(kept, '', `the kept database in ${NAME} was built from other files: remove that container and run again`);
  buildContainer({ stopBefore: CANDIDATE });
  if (process.env.CRX_PROVER_KEEP === '1') {
    copyDatabase('postgres', [BASE]);
    admin(`COMMENT ON DATABASE ${BASE} IS '${want}';`);
  }
}
function session(db, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', db, '-X', '-q', '-v', 'ON_ERROR_STOP=1']);
    const r = { stdout: '', stderr: '' };
    child.stdout.setEncoding('utf8').on('data', (d) => { r.stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { r.stderr += d; });
    child.on('error', reject); child.on('close', () => resolve(r));
    child.stdin.end(input);
  });
}
async function chain(db, name, withCandidate) {
  const install = withCandidate ? `\\i /tmp/nc-candidate-${RUN}.sql\n` : '';
  const r = await session(db, `BEGIN;\n${install}\\i /tmp/nc-chains-${RUN}/${path.basename(name)}\nROLLBACK;\n`);
  const out = `${r.stdout}\n${r.stderr}`;
  const errors = [...out.matchAll(/ERROR:\s+([^\n]*)/g)].map((m) => m[1]);
  const pass = /SMOKE_PASS_ROLLBACK/.test(out) && errors.every((e) => e.startsWith('SMOKE_PASS_ROLLBACK'));
  return pass ? 'pass' : (/SMOKE_FAIL[^\n]*/.exec(out)?.[0] ?? /ERROR:[^\n]*/.exec(out)?.[0] ?? out.trim().slice(-200));
}

// The rollback text, inside one rolled-back transaction: installed then reversed, every replaced function is back to
// its exact pre-candidate body and the new objects are gone; once a product is marked it refuses.
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'no-cost-item-reverse.sql');
const BODIES = `SELECT string_agg(p.proname || '=' || md5(replace(p.prosrc, chr(13), '')), ',' ORDER BY p.proname) FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname IN ('_snapshot_quote_item_cost',
  '_enforce_below_cost_line', '_convert_quote_to_order_owner_impl', '_draw_down_quote_below_cost_impl_20260810',
  '_duplicate_quote_below_cost_impl_20260810', '_restore_quote_version_owner_impl', '_job_transfer_line_price_20270207',
  'get_admin_cost_fields', 'mark_product_no_cost_item', '_is_no_cost_item', '_guard_product_no_cost_item',
  '_enforce_no_cost_item_line', '_end_no_cost_eligibility')`;
function reverseRun(installFirst) {
  docker(['cp', REVERSE, `${NAME}:/tmp/nc-reverse-${RUN}.sql`]);
  docker(['cp', path.join(ROOT, 'supabase', 'migrations', CANDIDATE), `${NAME}:/tmp/nc-candidate-${RUN}.sql`]);
  const install = installFirst ? `\\i /tmp/nc-candidate-${RUN}.sql\n` : '';
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
    { input: `BEGIN;\n${install}\\i /tmp/nc-reverse-${RUN}.sql\n${BODIES};\nSELECT count(*) FROM information_schema.columns WHERE table_name = 'products' AND column_name LIKE 'no_cost_item%';\nROLLBACK;\n`, allowFailure: true });
}
async function runChains() {
  docker(['exec', NAME, 'mkdir', '-p', `/tmp/nc-chains-${RUN}`]);
  for (const n of CHAINS) docker(['cp', path.join(ROOT, 'scripts', 'smoke', n), `${NAME}:/tmp/nc-chains-${RUN}/${path.basename(n)}`]);
  docker(['cp', path.join(ROOT, 'supabase', 'migrations', CANDIDATE), `${NAME}:/tmp/nc-candidate-${RUN}.sql`]);
  copyDatabase('postgres', SHARDS);
  step(`copied the seeded database ${SHARDS.length} times`);
  const before = {}; const after = {}; const queue = [...CHAINS];
  await Promise.all(SHARDS.map(async (db) => {
    for (let n = queue.shift(); n; n = queue.shift()) {
      before[n] = await chain(db, n, false);
      after[n] = await chain(db, n, true);
      step(`chain ${n}: BEFORE ${before[n]} | AFTER ${after[n]}`);
    }
  }));
  for (const db of SHARDS) admin(`DROP DATABASE ${db} WITH (FORCE);`);
  return { before, after };
}

function priceProduct(product, cost, price, tag) {
  ok(asOwner(`SELECT public.apply_product_pricing_change_set((r->>'change_set_id')::uuid, r->>'request_fingerprint', '${ADMIN}', 'nc-apply-${tag}')
    FROM (SELECT public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', '${product}', 'row_version', (SELECT pricing_version FROM public.products WHERE id = '${product}'),
      'pricing_mode', 'price_driven', 'new_cost', '${cost}', 'tier1_price', '${price}', 'tier2_price', '${price}',
      'tier3_price', '${price}', 'change_reason', 'no-cost prover fixture')), '${ADMIN}', 'nc-preview-${tag}') AS r) x;`), `price ${tag}`);
}
function pricing(product, cost, price, tag) {
  return asOwner(`SELECT public.apply_product_pricing_change_set((r->>'change_set_id')::uuid, r->>'request_fingerprint', '${ADMIN}', 'nc-apply-${tag}')
    FROM (SELECT public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', '${product}', 'row_version', (SELECT pricing_version FROM public.products WHERE id = '${product}'),
      'pricing_mode', 'price_driven', 'new_cost', '${cost}', 'tier1_price', '${price}', 'tier2_price', '${price}',
      'tier3_price', '${price}', 'change_reason', 'no-cost prover fixture')), '${ADMIN}', 'nc-preview-${tag}') AS r) x;`);
}

const P = { water: randomUUID(), fert: randomUUID(), zero: randomUUID(), used: randomUUID(), basis: randomUUID() };
const CUSTOMER = randomUUID();
function addProduct(k, id) {
  ok(asOwner(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
    VALUES ('${id}', '[NC ${RUN}] ${k} ${id.slice(0, 4)}', 'gal', 'liquid', 'Gal');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
    VALUES ('${id}', 'Main Warehouse', 5000, 0, 'Gal');`), `product ${k}`);
}
function seedFixtures() {
  for (const [k, id] of Object.entries(P)) addProduct(k, id);
  priceProduct(P.water, '0.00', '0.00', `water-${RUN}`);
  priceProduct(P.fert, '6.00', '10.00', `fert-${RUN}`);
  priceProduct(P.zero, '0.00', '0.00', `zero-${RUN}`);
  priceProduct(P.used, '4.00', '9.00', `used-${RUN}`);
  ok(asOwner(`INSERT INTO public.customers (id, farm_name) VALUES ('${CUSTOMER}', '[NC ${RUN}] Farm'),
    ('${randomUUID()}', '[NC ${RUN}] Farm 2'), ('${randomUUID()}', '[NC ${RUN}] Farm 3');`), 'customers');
  // More people, so the covering chains that need a second admin or rep, or an office user, can run.
  ok(psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('7c7a0000-0000-4000-8000-0000000000b1', 'nc-admin2@example.invalid', '{"full_name":"[NC] Admin 2","role":"admin"}'::jsonb),
    ('7c7a0000-0000-4000-8000-0000000000b2', 'nc-rep2@example.invalid', '{"full_name":"[NC] Rep 2","role":"sales_rep"}'::jsonb),
    ('7c7a0000-0000-4000-8000-0000000000b3', 'nc-office@example.invalid', '{"full_name":"[NC] Office","role":"office"}'::jsonb);`,
    { allowFailure: true }), 'extra users');
}

const line = (product, price, qty, sort) => ({ product_id: product, sort_order: sort, calc_mode: 'units_direct',
  total_units_needed: qty, price_per_unit: price, current_cost: 0, unit_size: 'Gal', acres: 0 });
function saveQuote(uid, tag, items, { planned = false } = {}) {
  return as(uid, `SELECT public.save_quote(NULL::uuid, ${j({ quote_number: `QNC-${RUN}-${tag}`, customer_id: CUSTOMER,
    status: 'draft', tier: 1, is_planned: planned, created_by: uid, salesman_id: REP,
    commission_split: { splits: [{ recipient: '[UNDO] Rep', recipient_user_id: REP, percentage: 100 }] } })},
    ${j([{ section_name: 'North', sort_order: 0, items }])}, ${lit(uid)}::uuid, 'nc-save-${RUN}-${tag}');`);
}
const quoteId = (tag) => scalar(`SELECT id FROM public.quotes WHERE quote_number = 'QNC-${RUN}-${tag}';`);
const waterLine = (quote) => scalar(`SELECT cost_at_quote_cents || '|' || round(price_per_unit, 2) || '|' || round(COALESCE(profit, 0), 2)
  FROM public.quote_items WHERE quote_id = '${quote}' AND product_id = '${P.water}';`);

try {
  buildDatabase();
  seedUsers();
  seedFixtures();
  step('schema replayed and fixtures seeded');
  const { before, after } = await runChains();
  const broken = CHAINS.filter((n) => before[n] === 'pass' && after[n] !== 'pass');
  assert.deepEqual(broken, [], `chains that passed before and fail after: ${broken.map((n) => `${n}: ${after[n]}`).join('; ')}`);
  assert.equal(after['smoke-no-cost-item.sql'], 'pass', 'the no-cost item smoke chain passes with the candidate');
  const original = scalar(`${BODIES};`);
  const reversed = reverseRun(true);
  assert.equal(reversed.status, 0, `rollback text:\n${reversed.stdout}\n${reversed.stderr}`);
  const [bodiesAfter, columnsAfter] = reversed.stdout.trim().split(/\r?\n/).filter(Boolean).slice(-2);
  assert.equal(bodiesAfter, original, 'the rollback restores every replaced function exactly and drops the new ones');
  assert.equal(columnsAfter, '0', 'the rollback drops the no-cost item columns');
  step('rollback: installed then reversed, every replaced function is back byte-for-byte and the new objects are gone');
  const drifted = psql(`BEGIN;\n\\i /tmp/nc-candidate-${RUN}.sql
    DO $d$ BEGIN EXECUTE replace(pg_get_functiondef('public._snapshot_quote_item_cost()'::regprocedure), 'BEGIN', 'BEGIN -- later change'); END $d$;
\\i /tmp/nc-reverse-${RUN}.sql\nROLLBACK;`, { allowFailure: true });
  assert.notEqual(drifted.status, 0, 'the rollback refuses over a later version of a function');
  assert.match(err(drifted), /NO_COST_ITEM_REVERSE_CHANGED: _snapshot_quote_item_cost/);
  const resettled = psql(`BEGIN;\n\\i /tmp/nc-candidate-${RUN}.sql
    ALTER FUNCTION public._snapshot_quote_item_cost() SET search_path = public;
\\i /tmp/nc-reverse-${RUN}.sql\nROLLBACK;`, { allowFailure: true });
  assert.notEqual(resettled.status, 0, 'the rollback refuses over a later settings change');
  assert.match(err(resettled), /NO_COST_ITEM_REVERSE_CHANGED: _snapshot_quote_item_cost/);
  step('rollback: refused when a later change replaced one of the functions or its settings');
  step(`regression: ${CHAINS.filter((n) => before[n] === 'pass').length} of ${CHAINS.length} covering chains pass without the candidate; every one still passes with it (same database)`);

  // A product-linked table nobody classified stops the migration instead of leaving a gap in eligibility.
  const missed = psql(`BEGIN; CREATE TABLE public.nc_unclassified (id int, product_id uuid REFERENCES public.products(id));
CREATE TABLE public.product_nc_unclassified (id int, product_id uuid REFERENCES public.products(id));
\\i /tmp/nc-candidate-${RUN}.sql
ROLLBACK;`, { allowFailure: true });
  assert.notEqual(missed.status, 0, 'an unclassified product table is refused');
  assert.match(err(missed), /NO_COST_ITEM_POSTFLIGHT: product records that do not end eligibility: nc_unclassified, product_nc_unclassified$/);
  step('postflight: an unclassified product-linked table stops the migration');

  // red: the incident, before the candidate.
  refused(saveQuote(REP, 'red', [line(P.water, 0, 100, 0)]), 'COST_BASIS_REQUIRED', 'red: $0-cost quote line before');
  step('red: before the candidate a $0-cost product cannot be quoted (COST_BASIS_REQUIRED)');

  // Run statement by statement (autocommit), both files refuse before they change anything (Taha's review).
  const untouched = `SELECT count(*) FROM information_schema.columns WHERE table_name = 'products' AND column_name LIKE 'no_cost_%';`;
  refused(psql(`\\i /tmp/nc-candidate-${RUN}.sql\n`, { allowFailure: true }), 'NO_COST_ITEM_NOT_IN_TRANSACTION', 'autocommit apply');
  assert.equal(scalar(untouched), '0', 'a refused autocommit apply leaves nothing behind');
  refused(psql(`\\i /tmp/nc-reverse-${RUN}.sql\n`, { allowFailure: true }), 'NO_COST_ITEM_REVERSE_NOT_IN_TRANSACTION', 'autocommit rollback');
  step('one transaction: run statement by statement, the migration and the rollback both refuse and change nothing');

  const apply = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), { allowFailure: true });
  assert.equal(apply.status, 0, `candidate apply:\n${apply.stdout}\n${apply.stderr}`);
  step('candidate applied (preflight and postflight passed)');

  // Only products added after the change can become no-cost items: the fixtures above are older, so the ones the
  // mark cases need are added again now.
  const mark = (uid, product, reason, key) => as(uid, `SELECT public.mark_product_no_cost_item('${product}', ${lit(reason)}, '${key}');`);
  const OLD_WATER = P.water;
  refused(mark(ADMIN, OLD_WATER, 'free', `nc-m0-${RUN}`), 'NO_COST_ITEM_NOT_NEW', 'a $0 product that existed before the change');
  refused(asOwner(`UPDATE public.products SET no_cost_eligible = true WHERE id = '${OLD_WATER}';`), 'NO_COST_ITEM_ELIGIBILITY_PERMANENT', 'make an old product eligible');
  for (const k of ['water', 'zero', 'used', 'basis']) { P[k] = randomUUID(); addProduct(k, P[k]); }
  priceProduct(P.water, '0.00', '0.00', `water-new-${RUN}`);
  priceProduct(P.zero, '0.00', '0.00', `zero-new-${RUN}`);
  priceProduct(P.used, '4.00', '9.00', `used-new-${RUN}`);
  assert.equal(scalar(`SELECT string_agg(no_cost_eligible::text, ',' ORDER BY product_name) FROM public.products WHERE id IN ('${P.water}', '${P.used}');`)
    .split(',').sort().join(','), 'false,true', 'a new $0 product is eligible; a new priced one is not');

  // mark
  refused(mark(REP, P.water, 'free', `nc-m1-${RUN}`), 'NOT_AUTHORIZED', 'rep marks');
  refused(mark(ADMIN, P.fert, 'free', `nc-m2-${RUN}`), 'NO_COST_ITEM_COST_NOT_ZERO', '$6 product');
  refused(mark(ADMIN, P.water, ' \t\n ', `nc-m3-${RUN}`), 'NO_COST_ITEM_REASON_REQUIRED', 'whitespace-only reason');
  refused(mark(ADMIN, P.water, 'x'.repeat(501), `nc-m3c-${RUN}`), 'NO_COST_ITEM_REASON_TOO_LONG', 'reason over 500 characters');
  refused(mark(ADMIN, P.water, '\u0001\u200b\u0007', `nc-m3b-${RUN}`), 'NO_COST_ITEM_REASON_REQUIRED', 'invisible-only reason');
  ok(saveQuote(REP, 'used', [line(P.used, 9, 10, 0)]), 'history fixture');
  priceProduct(P.used, '0.00', '0.00', `used0-${RUN}`);
  refused(mark(ADMIN, P.used, 'free', `nc-m4-${RUN}`), 'NO_COST_ITEM_NOT_NEW', 'product once priced and sold');
  priceProduct(P.zero, '0.00', '1.00', `zero1-${RUN}`);
  refused(mark(ADMIN, P.zero, 'free', `nc-m6-${RUN}`), 'NO_COST_ITEM_NOT_NEW', '$0 cost but $1 tier prices');
  priceProduct(P.zero, '0.00', '0.00', `zero0-${RUN}`);
  refused(mark(ADMIN, P.zero, 'free', `nc-m7-${RUN}`), 'NO_COST_ITEM_NOT_NEW', '$0 now but once priced $1');
  priceProduct(P.basis, '2.50', '3.00', `basis1-${RUN}`);
  priceProduct(P.basis, '0.00', '0.00', `basis0-${RUN}`);
  refused(mark(ADMIN, P.basis, 'free', `nc-m8-${RUN}`), 'NO_COST_ITEM_NOT_NEW', 'product that once had a cost');
  // A new $0 product that was on a spray job line, since deleted, is no longer eligible.
  const GONE = randomUUID(); addProduct('gone', GONE); priceProduct(GONE, '0.00', '0.00', `gone-${RUN}`);
  const GJOB = randomUUID();
  ok(asOwner(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, created_by)
    VALUES ('${GJOB}', 'NCG-${RUN}', '${CUSTOMER}', CURRENT_DATE, 'scheduled', 10, '${ADMIN}');
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, diluent_rate,
      customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
    VALUES ('${GJOB}', '${GONE}', 10, 'Gal', 1, 'Gal', 15, false, 0, 0, 0, '');
    DELETE FROM public.job_chemicals WHERE job_id = '${GJOB}';`), 'transient job line');
  assert.equal(scalar(`SELECT no_cost_eligible::text FROM public.products WHERE id = '${GONE}';`), 'false', 'a deleted job line still ends eligibility');
  refused(mark(ADMIN, GONE, 'free', `nc-m10-${RUN}`), 'NO_COST_ITEM_NOT_NEW', 'product once on a since-deleted job line');
  // A new $0 product that once carried an MSRP, since cleared.
  const LISTED = randomUUID(); addProduct('listed', LISTED); priceProduct(LISTED, '0.00', '0.00', `listed-${RUN}`);
  const msrp = (id, cents) => asOwner(`UPDATE public.products SET msrp_cents = ${cents} WHERE id = '${id}';`);
  ok(msrp(LISTED, 0), '$0 MSRP');
  assert.equal(scalar(`SELECT no_cost_eligible::text FROM public.products WHERE id = '${LISTED}';`), 'true', 'a $0 MSRP keeps a product eligible');
  ok(msrp(LISTED, 1250), '$12.50 MSRP'); ok(msrp(LISTED, 'NULL'), 'cleared MSRP');
  refused(mark(ADMIN, LISTED, 'free', `nc-m12-${RUN}`), 'NO_COST_ITEM_NOT_NEW', 'product that once had an MSRP');
  // A new $0 product whose only trace is a finished stock count that found no difference.
  const COUNTED = randomUUID(); const SPOT = `NC count ${RUN}`;
  ok(asOwner(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
    VALUES ('${COUNTED}', '[NC ${RUN}] counted', 'gal', 'liquid', 'Gal');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
    VALUES ('${COUNTED}', '${SPOT}', 0, 0, 'Gal');`), 'counted product');
  priceProduct(COUNTED, '0.00', '0.00', `counted-${RUN}`);
  assert.equal(scalar(`SELECT no_cost_eligible::text FROM public.products WHERE id = '${COUNTED}';`), 'true', 'eligible before the count');
  ok(as(ADMIN, `SELECT public.create_cycle_count('${SPOT}', NULL, '${ADMIN}', 'nc-count-${RUN}');`), 'start a stock count');
  const COUNT = scalar(`SELECT cycle_count_id FROM public.cycle_count_items WHERE product_id = '${COUNTED}';`);
  ok(as(ADMIN, `SELECT public.update_cycle_count_item(p_item_id => (SELECT id FROM public.cycle_count_items WHERE cycle_count_id = '${COUNT}'),
    p_counted_qty => 0, p_performed_by => '${ADMIN}', p_idempotency_key => 'nc-count-item-${RUN}');`), 'count it with no difference');
  ok(as(ADMIN, `SELECT public.complete_cycle_count(p_cycle_count_id => '${COUNT}', p_completed_by => '${ADMIN}', p_idempotency_key => 'nc-count-done-${RUN}',
    p_expected_item_revision => (SELECT item_revision FROM public.cycle_counts WHERE id = '${COUNT}'));`), 'finish the count');
  assert.equal(scalar(`SELECT c.status || '|' || (SELECT count(*) FROM public.inventory_transactions t WHERE t.product_id = '${COUNTED}')
    FROM public.cycle_counts c WHERE c.id = '${COUNT}';`), 'completed|0', 'the finished count wrote no stock movement');
  refused(mark(ADMIN, COUNTED, 'free', `nc-m11-${RUN}`), 'NO_COST_ITEM_NOT_NEW', 'product on a finished stock count');
  // A tote fill names its products in two other columns; each one ends eligibility.
  const TOTE = randomUUID(); const BULK = randomUUID();
  for (const [k, id] of [['tote', TOTE], ['bulk', BULK]]) { addProduct(k, id); priceProduct(id, '0.00', '0.00', `${k}-${RUN}`); }
  // Its own trigger alone (every other trigger and the foreign keys are off inside this rolled-back transaction).
  const fill = ok(psql(`BEGIN; ALTER TABLE public.tote_fills DISABLE TRIGGER ALL;
    ALTER TABLE public.tote_fills ENABLE TRIGGER zzzz_crx_end_no_cost_eligibility;
    INSERT INTO public.tote_fills (tote_product_id, bulk_product_id, totes, gallons, bulk_unit, bulk_quantity, bulk_before,
      bulk_after, tote_before, tote_after, bulk_ledger_rows, tote_ledger_rows, out_transaction_id, in_transaction_id, performed_by)
    VALUES ('${TOTE}', '${BULK}', 1, 250, 'Gal', 250, 5000, 4750, 0, 1, 1, 1, gen_random_uuid(), gen_random_uuid(), '${ADMIN}');
    SELECT 'still_eligible=' || count(*) FROM public.products WHERE id IN ('${TOTE}', '${BULK}') AND no_cost_eligible;
    ROLLBACK;`, { user: 'supabase_admin', allowFailure: true }), 'tote fill');
  assert.match(fill, /still_eligible=0/, 'both sides of a tote fill end eligibility');
  // So does a stock split between two sizes (pre-staging review, 2026-12-22).
  const split = ok(psql(`BEGIN; ALTER TABLE public.product_stock_splits DISABLE TRIGGER ALL;
    ALTER TABLE public.product_stock_splits ENABLE TRIGGER zzzz_crx_end_no_cost_eligibility;
    INSERT INTO public.product_stock_splits (source_product_id, target_product_id, containers, quantity, stock_unit, reason, source_before,
      source_after, target_before, target_after, out_transaction_id, in_transaction_id, idempotency_key, request_fingerprint, performed_by)
    VALUES ('${TOTE}', '${BULK}', 1, 250, 'Gal', 'split', 500, 250, 0, 250, gen_random_uuid(), gen_random_uuid(), 'nc-split-${RUN}', 'x', '${ADMIN}');
    SELECT 'still_eligible=' || count(*) FROM public.products WHERE id IN ('${TOTE}', '${BULK}') AND no_cost_eligible;
    ROLLBACK;`, { user: 'supabase_admin', allowFailure: true }), 'stock split');
  assert.match(split, /still_eligible=0/, 'both sides of a stock split end eligibility');
  // A new, never-priced $0 product whose only trace is a kept purchase-cost record is refused.
  const POCOST = randomUUID(); addProduct('pocost', POCOST); priceProduct(POCOST, '0.00', '0.00', `pocost-${RUN}`);
  ok(asOwner(`SET LOCAL session_replication_role = replica;
    INSERT INTO public.purchase_order_item_cost_changes (purchase_order_id, purchase_order_item_id, product_id,
      old_unit_cost_cents, new_unit_cost_cents, quantity_received_at_change, source, reason, changed_by)
    VALUES ('${randomUUID()}', '${randomUUID()}', '${POCOST}', NULL, 450, 0, 'entered', 'removed draft line', '${ADMIN}');`), 'kept purchase cost');
  refused(mark(ADMIN, POCOST, 'free', `nc-m9-${RUN}`), 'purchase costs', 'product with a kept purchase cost');
  const first = ok(mark(ADMIN, P.water, 'Water is free to customers', `nc-m5-${RUN}`), 'admin marks water');
  const again = ok(mark(ADMIN, P.water, 'Water is free to customers', `nc-m5-${RUN}`), 'replay');
  // Stock never moves between a no-cost item and another product, in either direction (Sol, 2026-12-22).
  const move = (table, a, b) => psql(`BEGIN; ALTER TABLE public.${table} DISABLE TRIGGER ALL;
    ALTER TABLE public.${table} ENABLE TRIGGER zzzz_crx_end_no_cost_eligibility;
    ${table === 'tote_fills' ? `INSERT INTO public.tote_fills (tote_product_id, bulk_product_id, totes, gallons, bulk_unit, bulk_quantity, bulk_before,
      bulk_after, tote_before, tote_after, bulk_ledger_rows, tote_ledger_rows, out_transaction_id, in_transaction_id, performed_by)
    VALUES ('${a}', '${b}', 1, 250, 'Gal', 250, 5000, 4750, 0, 1, 1, 1, gen_random_uuid(), gen_random_uuid(), '${ADMIN}');`
    : `INSERT INTO public.product_stock_splits (source_product_id, target_product_id, containers, quantity, stock_unit, reason, source_before,
      source_after, target_before, target_after, out_transaction_id, in_transaction_id, idempotency_key, request_fingerprint, performed_by)
    VALUES ('${a}', '${b}', 1, 250, 'Gal', 'split', 500, 250, 0, 250, gen_random_uuid(), gen_random_uuid(), 'nc-move-${RUN}', 'x', '${ADMIN}');`}
    ROLLBACK;`, { user: 'supabase_admin', allowFailure: true });
  for (const [a, b] of [[P.water, P.used], [P.used, P.water]]) {
    refused(move('product_stock_splits', a, b), 'STOCK_SPLIT_NOT_ALLOWED', 'split between a no-cost item and a paid product');
    refused(move('tote_fills', a, b), 'TOTE_FILL_NOT_ALLOWED', 'tote fill between a no-cost item and a paid product');
  }
  ok(move('product_stock_splits', TOTE, BULK), 'a split between two unmarked products still works');
  step('stock moves: a split or tote fill between a no-cost item and another product is refused, both ways');
  assert.equal(again.trim(), first.trim(), 'the same key replays the same result');
  assert.equal(scalar(`SELECT no_cost_item || '|' || no_cost_item_reason || '|' || (no_cost_item_marked_by = '${ADMIN}') FROM public.products WHERE id = '${P.water}';`),
    'true|Water is free to customers|true');
  refused(as(REP, `SELECT no_cost_item FROM public.products WHERE id = '${P.water}';`), 'permission denied', 'rep reads mark');
  refused(as(ADMIN, `UPDATE public.products SET no_cost_item = false WHERE id = '${P.water}';`), 'permission denied', 'admin writes mark directly');
  refused(as(REP, `SELECT public._is_no_cost_item('${P.water}');`), 'permission denied', 'rep calls helper');
  refused(asOwner(`UPDATE public.products SET no_cost_item = false WHERE id = '${P.water}';`), 'NO_COST_ITEM_PERMANENT', 'unmark');
  refused(asOwner(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit, no_cost_item)
    VALUES ('${randomUUID()}', '[NC ${RUN}] born marked', 'gal', 'liquid', 'Gal', true);`), 'NO_COST_ITEM_RPC_REQUIRED', 'insert marked');
  refused(asOwner(`UPDATE public.products SET no_cost_item = true WHERE id = '${P.zero}';`), 'NO_COST_ITEM_RPC_REQUIRED', 'mark without RPC');
  refused(pricing(P.water, '1.00', '1.00', `water1-${RUN}`), 'NO_COST_ITEM_COST_LOCKED', 'cost off $0');
  refused(pricing(P.water, '0.00', '1.00', `water2-${RUN}`), 'NO_COST_ITEM_PRICE_LOCKED', 'tier price off $0');
  refused(msrp(P.water, 100), 'NO_COST_ITEM_PRICE_LOCKED', 'MSRP on a marked product');
  // Purchase orders: a marked product can be ordered at $0 only, on a new line or a later cost edit.
  const PO = randomUUID(); const POLINE = randomUUID();
  const poLine = (id, cost) => asOwner(`INSERT INTO public.purchase_order_items (id, purchase_order_id, product_id, quantity_ordered, unit_cost, unit_size)
    VALUES ('${id}', '${PO}', '${P.water}', 100, ${cost}, 'Gal');`);
  ok(asOwner(`INSERT INTO public.purchase_orders (id, po_number, vendor, status, created_by)
    VALUES ('${PO}', 'PNC-${RUN}', '[NC ${RUN}] Vendor', 'draft', '${ADMIN}');`), 'purchase order');
  refused(poLine(randomUUID(), 5), 'NO_COST_ITEM_COST_LOCKED', 'purchase order line at $5');
  ok(poLine(POLINE, 0), 'purchase order line at $0');
  refused(asOwner(`UPDATE public.purchase_order_items SET unit_cost = 5 WHERE id = '${POLINE}';`), 'NO_COST_ITEM_COST_LOCKED', 'purchase order cost edit to $5');
  step('purchase order: a no-cost item is ordered at $0 only; $5 is refused on a new line and on an edit');
  refused(asOwner(`UPDATE public.products SET tier1_price_per_acre = 2 WHERE id = '${P.water}';`), 'NO_COST_ITEM_PRICE_LOCKED', 'per-acre price off $0');
  const adminView = ok(as(ADMIN, `SELECT public.get_admin_cost_fields('products', ARRAY['${P.water}']::uuid[]) -> '${P.water}' ->> 'no_cost_item';`), 'admin view');
  assert.match(adminView, /true/);
  step('mark: only a product added after the change and never priced above $0; admin-only, needs $0 cost and $0 prices, a reason; replays; permanent; cost and prices locked; hidden from the browser');

  // quote
  ok(saveQuote(REP, 'q1', [line(P.water, 0, 100, 0), line(P.fert, 10, 10, 1)]), 'rep quotes water at $0');
  const Q1 = quoteId('q1');
  assert.equal(waterLine(Q1), '0|0.00|0.00');
  refused(saveQuote(REP, 'q2', [line(P.water, 0.5, 100, 0)]), 'PRICE_FIXED_AT_ZERO', 'water at $0.50');
  refused(saveQuote(REP, 'q3', [line(P.zero, 0, 100, 0)]), 'COST_BASIS_REQUIRED', 'unmarked $0 product');
  step('quote: Water at $0 saves with 0 cost and 0 profit; $0.50 refused; an unmarked $0 product still refused');

  // copy
  ok(as(REP, `SELECT public.duplicate_quote('${Q1}', '${REP}', 'nc-dup-${RUN}', NULL);`), 'duplicate');
  const copy = scalar(`SELECT q.id FROM public.quotes q WHERE q.id <> '${Q1}' AND EXISTS (SELECT 1 FROM public.quote_items qi
    WHERE qi.quote_id = q.id AND qi.product_id = '${P.water}') ORDER BY q.created_at DESC LIMIT 1;`);
  assert.equal(waterLine(copy), '0|0.00|0.00');
  step('copy: duplicate_quote copies the Water line at 0 cost');

  // version
  ok(as(ADMIN, `SELECT public.create_quote_version('${Q1}', '${ADMIN}', 'manual', 'nc-ver-${RUN}', (SELECT row_version FROM public.quotes WHERE id = '${Q1}'));`), 'version');
  const V = scalar(`SELECT id FROM public.quote_versions WHERE quote_id = '${Q1}' ORDER BY version_number DESC LIMIT 1;`);
  ok(as(ADMIN, `SELECT public.restore_quote_version('${Q1}', '${V}', '${ADMIN}', 'nc-restore-${RUN}', (SELECT row_version FROM public.quotes WHERE id = '${Q1}'), NULL);`), 'restore');
  assert.equal(waterLine(Q1), '0|0.00|0.00');
  step('version: a saved version restores with the Water line at 0 cost');

  // convert
  ok(asOwner(`UPDATE public.quotes SET status = 'sent' WHERE id = '${Q1}';`), 'send fixture');
  ok(as(ADMIN, `SELECT public.convert_quote_to_order('${Q1}', '${ADMIN}', 'nc-conv-${RUN}', (SELECT row_version FROM public.quotes WHERE id = '${Q1}'), NULL);`), 'convert');
  const ORDER = scalar(`SELECT id FROM public.orders WHERE quote_id = '${Q1}' ORDER BY created_at DESC LIMIT 1;`);
  assert.equal(scalar(`SELECT round(price_per_unit, 2) || '|' || round(cost_per_unit, 2) || '|' || cost_at_time_cents || '|' || round(profit, 2) FROM public.order_items
    WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`), '0.00|0.00|0|0.00');
  const fertProfit = scalar(`SELECT round(profit, 2) FROM public.order_items WHERE order_id = '${ORDER}' AND product_id = '${P.fert}';`);
  assert.equal(scalar(`SELECT round(total_profit, 2) FROM public.orders WHERE id = '${ORDER}';`), fertProfit);
  assert.equal(scalar(`SELECT string_agg(DISTINCT round(order_profit, 2)::text, ',') FROM public.commissions WHERE order_id = '${ORDER}';`), fertProfit);
  step(`convert: Water order line price 0, cost 0, profit 0; commission profit is the $10 product's only (${fertProfit})`);

  // order / invoice: a positive price is refused on every write path.
  refused(asOwner(`SELECT set_config('app.crx_below_cost_operation', 'update_order_items', true);
    UPDATE public.order_items SET price_per_unit = 0.50 WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`),
    'PRICE_FIXED_AT_ZERO', 'order line at $0.50');
  refused(asOwner(`SELECT set_config('app.crx_below_cost_operation', 'save_invoice', true);
    INSERT INTO public.invoices (id, invoice_number, customer_id, status, invoice_type) VALUES ('${randomUUID()}', 'INC-${RUN}', '${CUSTOMER}', 'draft', 'misc_charge');
    INSERT INTO public.invoice_items (invoice_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, sort_order)
    VALUES ((SELECT id FROM public.invoices WHERE invoice_number = 'INC-${RUN}'), '${P.water}', 'water', 10, 50, 500, 0, 0);`),
    'PRICE_FIXED_AT_ZERO', 'invoice line at $0.50');
  // Writes that touch only totals or cost fields (outside the below-cost trigger's column list) are held too.
  refused(asOwner(`UPDATE public.order_items SET total_price = 5 WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`),
    'PRICE_FIXED_AT_ZERO', 'order line total only');
  // A per-acre price never lands on a Water line: a units line clears it, a rate line is refused.
  ok(asOwner(`UPDATE public.quote_items SET price_per_acre = 2 WHERE quote_id = '${Q1}' AND product_id = '${P.water}';`), 'units line per-acre');
  assert.equal(scalar(`SELECT COALESCE(price_per_acre, 0)::text FROM public.quote_items WHERE quote_id = '${Q1}' AND product_id = '${P.water}';`), '0',
    'a units Water line stores no per-acre price');
  refused(asOwner(`UPDATE public.quote_items SET calc_mode = 'rate_acres', price_per_acre = 2 WHERE quote_id = '${Q1}' AND product_id = '${P.water}';`),
    'PRICE_FIXED_AT_ZERO', 'rate line per-acre price');
  refused(asOwner(`UPDATE public.order_items SET suggested_price = 1 WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`),
    'PRICE_FIXED_AT_ZERO', 'order line suggested price only');
  ok(asOwner(`UPDATE public.order_items SET cost_per_unit = 3, profit = -30 WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`), 'order line cost only');
  assert.equal(scalar(`SELECT round(cost_per_unit, 2) || '|' || round(profit, 2) FROM public.order_items
    WHERE order_id = '${ORDER}' AND product_id = '${P.water}';`), '0.00|0.00', 'a cost-only write is put back to $0');
  const repRefusal = saveQuote(REP, 'q4', [line(P.water, 0.5, 100, 0)]);
  assert.doesNotMatch(`${repRefusal.stdout}${repRefusal.stderr}`, /NO_COST|no-cost|cost is/i, 'the rep refusal names only the price rule');
  // Spray job: a priced Water chemical line is refused when the job is saved; at $0 it saves with a $0 cost.
  const JOB = randomUUID();
  ok(asOwner(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, created_by)
    VALUES ('${JOB}', 'NCJ-${RUN}', '${CUSTOMER}', CURRENT_DATE, 'scheduled', 10, '${ADMIN}');`), 'job fixture');
  const jobLine = (price) => asOwner(`INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit,
      diluent_rate, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
    VALUES ('${JOB}', '${P.water}', 10, 'Gal', 1, 'Gal', 15, false, 0, ${price}, 0, '');`);
  refused(jobLine(50), 'PRICE_FIXED_AT_ZERO', 'job chemical line at $0.50');
  refused(asOwner(`INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit,
      diluent_rate, customer_supplied, cost_per_unit_cents, price_per_unit_cents, sort_order, warehouse)
    VALUES ('${JOB}', '${P.water}', 10, 'Gal', 1, 'Gal', 15, false, 40, 0, 0, '');`), 'NO_COST_ITEM_COST_LOCKED', 'job chemical line with a manual cost');
  ok(jobLine(0), 'job chemical line at $0');
  assert.equal(scalar(`SELECT price_per_unit_cents || '|' || cost_per_unit_cents FROM public.job_chemicals WHERE job_id = '${JOB}';`), '0|0');
  // The real billing paths, each rolled back: an order and a completed spray job holding Water and the $10 product.
  const billed = (what, sql) => {
    const out = ok(psql(`BEGIN; ${claims(ADMIN)} ${sql} ROLLBACK;`, { allowFailure: true }), what);
    return /billed=(\S+)/.exec(out)?.[1];
  };
  const LINES = `SELECT 'billed=' || string_agg(CASE i.product_id WHEN '${P.water}' THEN 'water' WHEN '${P.fert}' THEN 'fert' ELSE 'fee' END
      || ':' || round(i.quantity) || ':' || i.unit_price_cents || ':' || i.extended_cents || ':' || i.cost_cents, ',' ORDER BY i.product_id IS NULL, i.unit_price_cents)
      || '|' || max(v.total_amount_cents) FROM public.invoice_items i JOIN public.invoices v ON v.id = i.invoice_id`;
  const DELIVERY = randomUUID();
  const orderBill = billed('invoice from a delivered order with Water',
    `-- Only delivered goods can be billed: a finished delivery of the whole order, billed the way the office bills it.
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, status, created_by)
      VALUES ('${DELIVERY}', 'NCD-${RUN}', '${ORDER}', '${CUSTOMER}', 'completed', '${ADMIN}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
      SELECT '${DELIVERY}', id, product_id, total_units_needed, total_units_needed, unit_size FROM public.order_items WHERE order_id = '${ORDER}';
    SET LOCAL session_replication_role = origin;
    SELECT public.create_invoice_for_unbilled_delivery('${DELIVERY}', '${ADMIN}', 'nc-bill-order-${RUN}'); ${LINES} WHERE v.order_id = '${ORDER}';`);
  const jobBill = billed('invoice from a spray job with Water', `
    UPDATE public.app_settings SET setting_value = 'false' WHERE setting_key = 'field_batch_stock_enabled';
    CREATE TEMP TABLE nc AS SELECT gen_random_uuid() AS job, gen_random_uuid() AS svc, public.save_field(NULL,
      jsonb_build_object('customer_id', '${CUSTOMER}', 'field_name', 'NC field ${RUN}', 'crop_type', 'corn'),
      jsonb_build_array(jsonb_build_object('customer_id', '${CUSTOMER}', 'split_pct', 100, 'is_primary', true)), '${ADMIN}', 'nc-field-${RUN}') AS field;
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, created_by)
      SELECT svc, 'NC service ${RUN}', 1300, 500, true, '${ADMIN}' FROM nc;
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, season, application_service_id, created_by)
      SELECT job, 'NCB-${RUN}', '${CUSTOMER}', 'scheduled', CURRENT_DATE - 3, 2026, svc, '${ADMIN}' FROM nc;
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) SELECT job, field, 10, 1 FROM nc;
    INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, cost_per_unit_cents, price_per_unit_cents, sort_order)
      SELECT job, '${P.water}'::uuid, 100, 'Gal', 0, 0, 1 FROM nc UNION ALL SELECT job, '${P.fert}'::uuid, 4, 'Gal', 600, 1000, 2 FROM nc;
    UPDATE public.jobs SET status = 'in_progress' WHERE id = (SELECT job FROM nc);
    UPDATE public.jobs SET status = 'completed' WHERE id = (SELECT job FROM nc);
    SELECT public.transfer_job_to_invoice((SELECT job FROM nc), '${ADMIN}', 'nc-bill-job-${RUN}');
    ${LINES} WHERE v.job_id = (SELECT job FROM nc);`);
  console.log(`[no-cost] order bill ${orderBill}; job bill ${jobBill}`);
  assert.match(orderBill, /^water:100:0:0:0,fert:10:1000:10000:600\|10000$/, 'the order bills Water at $0');
  assert.match(jobBill, /^water:100:0:0:0,fert:4:1000:4000:600,fee:\d+:\d+:13000:\d+\|17000$/, 'the spray job bills Water at $0 beside its chemical and application fee');
  step('billing: a delivered order and a completed spray job holding Water each become an invoice with Water at $0 and everything else billed in full');
  step('order/invoice/job: a Water line at $0.50 is refused (order edit, invoice line, total-only edit, spray job line); a cost-only edit is put back to $0; the rep sees only the price rule');

  // draw
  ok(saveQuote(REP, 'book', [line(P.water, 0, 200, 0), line(P.fert, 10, 20, 1)], { planned: true }), 'booking');
  const BOOK = quoteId('book');
  ok(as(ADMIN, `SELECT public.create_quote_version('${BOOK}', '${ADMIN}', 'manual', 'nc-bver-${RUN}', (SELECT row_version FROM public.quotes WHERE id = '${BOOK}'));`), 'booking version');
  ok(asOwner(`UPDATE public.quotes SET status = 'sent' WHERE id = '${BOOK}';`), 'send booking');
  ok(as(ADMIN, `SELECT public.draw_down_quote('${BOOK}', ${j([{ product_id: P.water, quantity: 50 }, { product_id: P.fert, quantity: 5 }])},
    '${ADMIN}', 'nc-draw-${RUN}', NULL, (SELECT row_version FROM public.quotes WHERE id = '${BOOK}'));`), 'draw');
  assert.equal(scalar(`SELECT round(oi.price_per_unit, 2) || '|' || oi.cost_at_time_cents FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id
    WHERE o.quote_id = '${BOOK}' AND oi.product_id = '${P.water}' ORDER BY o.created_at DESC LIMIT 1;`), '0.00|0');
  step('draw: a booking with Water draws down at price 0, cost 0');

  const late = reverseRun(false);
  assert.notEqual(late.status, 0, 'the rollback must refuse once a product is marked');
  assert.match(`${late.stdout}${late.stderr}`, /NO_COST_ITEM_ROLLBACK_REFUSED/);
  step('rollback: refused once a product is marked (forward-only from the first mark)');
  // psql with no options carries on after an error, so the file itself has to stop (CodeRabbit).
  const state = () => scalar(`SELECT (${BODIES}) || '#' || (SELECT string_agg(p.id || ':' || p.no_cost_item_reason, ',' ORDER BY p.id)
    FROM public.products p WHERE p.no_cost_item) || '#' || (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'zzzz_crx_%no_cost%');`);
  const kept = state();
  assert.match(kept, /Water is free to customers/);
  for (const [flags, code] of [[[], 'NO_COST_ITEM_REVERSE_NOT_IN_TRANSACTION'], [['-1'], 'NO_COST_ITEM_ROLLBACK_REFUSED']]) {
    const plain = docker(['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', ...flags, '-f', `/tmp/nc-reverse-${RUN}.sql`], { allowFailure: true });
    assert.notEqual(plain.status, 0, `default psql ${flags.join(' ')} stops`);
    assert.deepEqual(plain.stderr.match(/ERROR: .*?(?=:)/g)?.map((e) => e.replace('ERROR:  ', '')), [code], 'one refusal, and nothing after it ran');
    assert.equal(state(), kept, 'a refused rollback leaves every function, trigger and mark in place');
  }
  step('rollback: with default psql settings a refusal still stops the file; functions, triggers and marks are unchanged');

  console.log('NO_COST_ITEM_PROOF_PASS');
} finally {
  if (process.env.CRX_PROVER_KEEP !== '1') removeContainer();
}
