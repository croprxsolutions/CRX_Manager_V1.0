#!/usr/bin/env node
/**
 * Real-schema proof for 20270501090000_delivery_changes_by_the_orders_rep.sql (a sales rep edits, re-drives or cancels only
 * deliveries on their own order or on one that names no rep; any rep may still move the date).
 *
 * Builds the checked-in production schema baseline in a network-disabled Supabase PostgreSQL 17 container, replays every
 * post-baseline migration before the candidate (harness from prove-edit-delivery-save-keeps-real-schema.mjs), shows the old
 * behavior, applies the candidate, then checks each case through the real functions as signed-in users, the waits with real
 * concurrent sessions, and last the undo.
 *
 * Run: node scripts/smoke/prove-delivery-orders-rep-real-schema.mjs   (needs Docker)
 * Prints DELIVERY_ORDERS_REP_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Always a disposable container this run creates (no reuse of another container or database: Sol r1).
const NAME = `crx-orders-rep-${process.pid}-${Date.now().toString(36)}`;
const DB = 'postgres';
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270501090000_delivery_changes_by_the_orders_rep.sql');
const FOLLOW_UPS = [];
const LATER_READ_ONLY = new Set([]);
const PARKED = new Set([
  '20260914100700_customer_document_bytes_server_only.sql',
  '20261015230000_staff_photo_storage_access.sql',
  '20261016030000_staff_photo_buckets_private.sql',
]);
const LEDGER_ONLY = new Set([
  '20261007150100_mark_spring_2026_deliveries_billed_in_chem_man.sql',
  '20261007150200_release_reservations_of_deleted_spring_orders.sql',
  '20261105170000_data11_preferred_vendor_links.sql',
]);
const ONE_SHOT = new Set(Object.keys(JSON.parse(readFileSync(path.join(BASELINE, 'one-shot-migrations.json'), 'utf8')).one_shot));
// A later or parked file that (re)defines anything the candidate or its follow-up creates or relies on.
const TOUCHED = /(edit_delivery|batch_reschedule_deliveries|reassign_delivery|cancel_delivery|batch_cancel_deliveries|_cancel_delivery_replay_impl_20261015|set_order_salesman|guard_rep_salesman|\b(deliveries|delivery_items)\s+(TO|FROM)\b)/i;
const LIVE_AUTH_UID_SRC = '\n  select \n  coalesce(\n'
  + "    nullif(current_setting('request.jwt.claim.sub', true), ''),\n"
  + "    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')\n"
  + '  )::uuid\n';
const LIVE_AUTH_UID_MD5 = 'cdef18c69c4f4cbbced2eaf81e628b49';
const LIVE_UNIT_ROWS = "('3f5c3827-8523-4b42-9913-ad479588ff95'::uuid, 'Dry oz', 1, 'dry', '1 dry ounce'), ('5ed18e4b-c4d9-42fc-b85e-22babd3fc098'::uuid, 'Ea', 1, 'both', 'Each / unit'), ('f9e10e66-5027-464e-bb9e-ed9800875256'::uuid, 'fl oz', 1, 'liquid', '1 fluid ounce'), ('4406cacd-a7fe-42db-8c84-694e61bb937b'::uuid, 'g', 0.03527396, 'dry', '1 gram = 0.03527396 dry ounces (1000 mg)'), ('29d05e43-cb40-461b-a969-88ee299faca8'::uuid, 'Gal', 128, 'liquid', '1 gallon = 128 fluid ounces'), ('53997e31-d152-4ab6-b768-d1aa81b657bf'::uuid, 'Lb', 16, 'dry', '1 pound = 16 dry ounces'), ('fc5d349f-b58c-48f1-991d-fa0161fd3d01'::uuid, 'LB', 16, 'dry', '1 pound (capitalized alias)'), ('ddde7daf-8090-492b-aed9-c0b7f8ecfd34'::uuid, 'MG', 0.00003527396, 'dry', '1 milligram = 0.00003527396 dry ounces'), ('438d5f7b-f015-4319-b2b7-4f9a672cb350'::uuid, 'oz', 1, 'liquid', '1 fluid ounce (alias for fl oz)'), ('b69ddac6-68ed-4f1d-8e09-e63a7fa6635a'::uuid, 'Oz', 1, 'liquid', '1 fluid ounce (capitalized alias)'), ('a31f95a0-df80-4025-977f-f1fb4e5c8d53'::uuid, 'Pt', 16, 'liquid', '1 pint = 16 fluid ounces'), ('35532f45-2fd0-4400-87d8-3509a58377c0'::uuid, 'qt', 32, 'liquid', '1 quart lowercase (alias for Qt)'), ('915f25ff-8876-4a49-a375-940047e38313'::uuid, 'Qt', 32, 'liquid', '1 quart = 32 fluid ounces'), ('722e8d86-8e68-47d8-a940-209fad38c70e'::uuid, 'Unit', 1, 'both', 'Each / unit (alias for Ea)')";

function docker(args, options = {}) {
  const r = spawnSync('docker', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
  if (r.error || (!options.allowFailure && r.status !== 0)) throw new Error(`${r.error?.message ?? ''}\n${r.stderr || r.stdout}`.trim());
  return r;
}
function psqlArgs(user = 'postgres') { return ['exec', '-i', NAME, 'psql', '-U', user, '-d', DB, '-X', '-q', '-v', 'ON_ERROR_STOP=1']; }
function psql(sql, options = {}) { return docker(psqlArgs(options.user), { input: sql, allowFailure: options.allowFailure }); }
function scalar(sql) { return docker([...psqlArgs(), '-A', '-t'], { input: sql }).stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? ''; }
function lf(file) { return readFileSync(file, 'utf8').replaceAll('\r\n', '\n'); }
function stageText(name, text) {
  const staged = path.join(tmpdir(), `${NAME}-${name}`);
  writeFileSync(staged, text, 'utf8');
  try { docker(['cp', staged, `${NAME}:/tmp/${name}`]); } finally {
    try { unlinkSync(staged); } catch (e) { if (e.code !== 'ENOENT') console.error(`could not remove ${staged}: ${e.message}`); }
  }
}
function apply(name) {
  const r = docker([...psqlArgs(), '-1', '-f', `/tmp/${name}`], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
function wait(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function ready() {
  for (let i = 0; i < 120; i += 1) {
    if (docker(['exec', NAME, 'pg_isready', '-U', 'postgres'], { allowFailure: true }).status === 0) return;
    wait(500);
  }
  throw new Error('disposable PostgreSQL did not become ready');
}
function restoreLiveCrLfCloseRemainder() {
  const source = lf(path.join(MIGRATIONS, '20260721014858_20260721010000_govern_invoice_order_money_lifecycle.sql'));
  const needle = 'CREATE FUNCTION public._close_undelivered_order_remainder_20260718(';
  assert.equal(source.split(needle).length - 1, 1, 'close-remainder definition is ambiguous');
  const start = source.indexOf(needle);
  const tag = /\$([A-Za-z_]*)\$/.exec(source.slice(start));
  const bodyStart = start + tag.index + tag[0].length;
  const bodyEnd = source.indexOf(tag[0], bodyStart);
  const body = source.slice(bodyStart, bodyEnd).replace(/\n/g, '\r\n');
  assert.equal(body.length, 15910, 'close-remainder live CRLF body length drifted');
  psql(`CREATE OR REPLACE FUNCTION public._close_undelivered_order_remainder_20260718(p_order_id uuid, p_actor uuid)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
    AS $live_crlf_close$${body}$live_crlf_close$;`);
}
// 20261104150000 (WP-PM-9, live) pins three live function bodies that the historical LF replay
// does not reproduce; install them exactly as PM-9's own prover does, right before that file.
const FORMS_SEED_EACH = '20261104150000_product_forms_seed_each.sql';
const LIVE_BODY_MD5 = {
  'public.field_app_priced_quantity(numeric,text,text,text)': 'bc91a52577840973f18f1710e47edf2b',
  'public.convert_to_gl_lb(numeric,text,text)': 'ce9265521821c09b0cf74de45afb375b',
  'public.validate_product_units()': '83a51c58c83cd83bea760bd117410a38',
};

function bodyFrom(file, expression) {
  const match = expression.exec(readFileSync(path.join(MIGRATIONS, file), 'utf8'));
  assert.ok(match, `${file} no longer contains its pinned function body`);
  return match[1];
}
function restoreLiveBodies() {
  // Historical replay uses LF staging; validate_product_units had CRLF in live prosrc.
  const validate = bodyFrom('20260211000000_unit_tracking_pricing_overhaul.sql',
    /CREATE OR REPLACE FUNCTION validate_product_units\(\)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/)
    .replaceAll('\r\n', '\n').replaceAll('\n', '\r\n');  // same bytes on an LF or CRLF checkout
  const field = bodyFrom('20260630180000_field_app_pricing_unit_fix.sql',
    /CREATE OR REPLACE FUNCTION public.field_app_priced_quantity\([\s\S]*?AS \$fapq\$([\s\S]*?)\$fapq\$;/);
  const seededConvert = bodyFrom(FORMS_SEED_EACH,
    /CREATE OR REPLACE FUNCTION public.convert_to_gl_lb\([\s\S]*?AS \$function\$([\s\S]*?)\$function\$;/).replaceAll('\r\n', '\n');
  const seedArm = "  IF lower(coalesce(p_product_form, '')) IN ('seed','each') THEN RETURN QUERY SELECT NULL::numeric, NULL::text; RETURN; END IF;\n";
  assert.equal(seededConvert.split(seedArm).length - 1, 1);
  const convert = seededConvert.replace(seedArm, '');
  psql(`CREATE OR REPLACE FUNCTION public.validate_product_units() RETURNS trigger LANGUAGE plpgsql
    SET search_path = public, pg_temp AS $live_validate$${validate}$live_validate$;`);
  psql(`CREATE OR REPLACE FUNCTION public.field_app_priced_quantity(
      p_applied_qty numeric, p_rate_unit text, p_inventory_unit text, p_product_form text)
    RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp
    AS $live_field$${field}$live_field$;`);
  psql(`CREATE OR REPLACE FUNCTION public.convert_to_gl_lb(
      p_total_applied numeric, p_rate_unit text, p_product_form text)
    RETURNS TABLE(converted_value numeric, converted_unit text) LANGUAGE plpgsql IMMUTABLE
    SET search_path = public AS $live_convert$${convert}$live_convert$;`);
  for (const [signature, expected] of Object.entries(LIVE_BODY_MD5)) {
    assert.equal(scalar(`SELECT md5(prosrc) FROM pg_proc WHERE oid = '${signature}'::regprocedure;`),
      expected, `${signature} is not the pinned live body before the candidate`);
  }
}
function plan() {
  const r = spawnSync(process.execPath, ['scripts/list-post-baseline-migrations.mjs', '--include-one-shot'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  const all = r.stdout.split(/\r?\n/).filter((x) => x.startsWith('supabase/migrations/')).map((x) => path.join(ROOT, x));
  const at = all.indexOf(CANDIDATE);
  assert.ok(at >= 0, 'the candidate must be selected for post-baseline replay');
  // Others' migrations may sort between the candidate and a follow-up (live applied them in between);
  // they are not replayed, so each must leave alone what this proof covers.
  let last = at;
  for (const file of FOLLOW_UPS) {
    const i = all.indexOf(file);
    assert.ok(i > last, `${path.basename(file)} must sort after the candidate and earlier follow-ups`);
    last = i;
  }
  for (const file of all.slice(at + 1).filter((f) => !FOLLOW_UPS.includes(f) && !LATER_READ_ONLY.has(path.basename(f)))) {
    assert.ok(!TOUCHED.test(lf(file)), `${path.basename(file)} sorts after the candidate and touches what it relies on; re-think this proof`);
  }
  const before = all.slice(0, at);
  for (const name of PARKED) {
    const file = before.find((f) => path.basename(f) === name);
    assert.ok(file, `${name} must be in the replay plan (re-check the PARKED list)`);
    assert.ok(!TOUCHED.test(lf(file)), `${name} now touches what this proof covers; replay it or re-think the skip`);
  }
  return before;
}
function installLiveAuthUid() {
  psql(`CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $live_uid$${LIVE_AUTH_UID_SRC}$live_uid$;`, { user: 'supabase_admin' });
  assert.equal(scalar("SELECT md5(prosrc) FROM pg_proc WHERE oid = 'auth.uid()'::regprocedure;"), LIVE_AUTH_UID_MD5, "auth.uid() is not live's body");
}
// The replay queue runs inside the container in one docker call: each file still gets its own psql process and
// transaction, and its ledger row after it, exactly as apply() and ledger() do one by one.
const HOOKED = new Set([
  '20260817120000_carry_allocated_line_cents_through_lifecycle.sql',
  '20261016140000_bind_stock_replay_receipts_batch2.sql',
  FORMS_SEED_EACH,
  '20261117130000_tote_fill_from_bulk.sql',
  '20261229110000_product_rates_draft.sql',
  '20261102220000_receive_po_items_active_warehouse_only.sql',
  '20270106110000_invoice_brands_rup.sql',
]);
const PSQL_IN = `psql -U postgres -d ${DB} -X -q -v ON_ERROR_STOP=1`;
let queue = [];
const queued = new Set();
function queueLedger(stem) {
  if (queued.has(stem)) return;
  queued.add(stem);
  queue.push(`${PSQL_IN} -c "INSERT INTO supabase_migrations.schema_migrations (version, name, statements) SELECT '${stem.slice(0, 14)}', '${stem}', ARRAY[]::text[] WHERE NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '${stem}') ON CONFLICT (version) DO NOTHING" || { echo "LEDGER FAILED ${stem}"; exit 1; }`);
}
function flushQueue() {
  if (queue.length === 0) return;
  const r = docker(['exec', '-i', NAME, 'sh', '-s'], { input: `${queue.join('\n')}\n`, allowFailure: true });
  queue = [];
  if (r.status !== 0) throw new Error(`source replay failed:\n${`${r.stdout}\n${r.stderr}`.slice(-6000)}`);
}
function buildContainer() {
  docker(['run', '-d', '--name', NAME, '--network', 'none', '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=1024m', '-e', 'POSTGRES_PASSWORD=postgres', IMAGE]);
  ready();
  wait(1500);
  for (const name of ['20260727174805_extensions.sql', '20260727174805_acl_lockdown.sql', '20260727174805_platform_overlay.sql', '20260727174805_cron_jobs.sql', '20260727174805_migration_history.sql']) docker(['cp', path.join(BASELINE, name), `${NAME}:/tmp/${name}`]);
  const schema = spawnSync(process.execPath, ['scripts/decompress-schema-baseline.mjs'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
  if (schema.status !== 0) throw new Error(schema.stderr.toString());
  psql('\\i /tmp/20260727174805_extensions.sql'); psql(schema.stdout.toString());
  // storage.objects carries metadata and a (bucket_id, name) key, and postgres may read it, as live
  // has them: 20261022075000 (replayed before the candidate) checks that shape in its preflight.
  psql(`CREATE SCHEMA IF NOT EXISTS storage;
    CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
    CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text NOT NULL, name text NOT NULL, owner_id text, metadata jsonb, created_at timestamptz DEFAULT now(), UNIQUE (bucket_id, name));
    CREATE OR REPLACE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name, '/') $$;
    CREATE OR REPLACE FUNCTION storage.filename(name text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT split_part(name, '/', array_length(string_to_array(name, '/'), 1)) $$;
    GRANT USAGE ON SCHEMA storage TO postgres;
    GRANT ALL ON storage.objects, storage.buckets TO postgres;
    -- Row security on, as live has it: 20261217100000 (the current job completion body) checks it (Sol r1).
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;`, { user: 'supabase_admin' });
  psql('CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY, name text NOT NULL, statements text[]);');
  for (const name of ['20260727174805_acl_lockdown.sql', '20260727174805_platform_overlay.sql', '20260727174805_cron_jobs.sql', '20260727174805_migration_history.sql']) psql(`\\i /tmp/${name}`, { user: name.includes('overlay') ? 'supabase_admin' : 'postgres' });
  const files = plan();
  let replayed = 0;
  const stage = mkdtempSync(path.join(tmpdir(), `${NAME}-`));
  try {
    for (const [i, file] of files.entries()) writeFileSync(path.join(stage, `m-${i}.sql`), lf(file), 'utf8');
    docker(['cp', stage, `${NAME}:/tmp/replay`]);
  } finally { rmSync(stage, { recursive: true, force: true }); }
  for (const [i, file] of files.entries()) {
    const base = path.basename(file);
    if (PARKED.has(base)) continue;
    for (const only of LEDGER_ONLY) if (only < base) queueLedger(path.basename(only, '.sql'));
    if (LEDGER_ONLY.has(base)) continue;
    // Other one-shot data migrations rewrite live rows this database does not have: ledger only, as live has them.
    if (ONE_SHOT.has(base.slice(0, -4))) { queueLedger(base.slice(0, -4)); continue; }
    // These files need live's state set up first, so everything before them must have run.
    if (HOOKED.has(base)) flushQueue();
    if (base === '20260817120000_carry_allocated_line_cents_through_lifecycle.sql') restoreLiveCrLfCloseRemainder();
    // Batch 2's preflight pins live's auth.uid() body, which live had when batch 2 was applied.
    if (base === '20261016140000_bind_stock_replay_receipts_batch2.sql') installLiveAuthUid();
    if (base === FORMS_SEED_EACH) restoreLiveBodies();
    // BLK-1a's preflight needs live's count units (live has Ea and Unit, factor 1, both).
    if (base === '20261117130000_tote_fill_from_bulk.sql') {
      psql(`INSERT INTO public.unit_conversions (unit, factor_oz, unit_type) SELECT u, 1, 'both' FROM (VALUES ('Ea'), ('Unit')) v(u)
        WHERE NOT EXISTS (SELECT 1 FROM public.unit_conversions WHERE unit = v.u);`);
    }
    // RT-1's preflight pins live's unit factors; give it live's 14 unit rows (read live 2026-11-10).
    if (base === '20261229110000_product_rates_draft.sql') {
      raw(`DELETE FROM public.unit_conversions;
        INSERT INTO public.unit_conversions (id, unit, factor_oz, unit_type, notes) VALUES ${LIVE_UNIT_ROWS};`);
    }
    if (base === '20261102220000_receive_po_items_active_warehouse_only.sql') {
      psql(`UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
        INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
        WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');`);
    }
    if (base === '20270106110000_invoice_brands_rup.sql') {
      // Live ran REG-1's one-time seed before this file; its preflight refuses without the seed row.
      raw(`INSERT INTO public.epa_registration_seed_run (seeded_by, rup_default, fingerprint)
        SELECT '00000000-0000-4000-8000-000000000000', 'unknown', 'units-proof' WHERE NOT EXISTS (SELECT 1 FROM public.epa_registration_seed_run);`);
    }
    queue.push(`${PSQL_IN} -1 -f /tmp/replay/m-${i}.sql || { echo "FAILED AT ${base}"; exit 1; }`);
    queueLedger(path.basename(file, '.sql'));
    replayed += 1;
  }
  flushQueue();
  const missing = scalar(`SELECT count(*) FROM unnest(ARRAY['${[...queued].join("','")}']) q WHERE NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = q);`);
  assert.equal(missing, '0', 'every replayed migration must be in the ledger');
  installLiveAuthUid();
  console.log(`[prover] replayed ${replayed} post-baseline migrations before the candidate (skipped: ${[...PARKED].join(', ')}; ledger only: ${[...LEDGER_ONLY].join(', ')})`);
}


const raw = (sql) => psql(`SET session_replication_role = replica; ${sql} SET session_replication_role = origin;`, { user: 'supabase_admin' });
const n = (sql) => Number(scalar(sql));
const J = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
// A rolled-back probe: as postgres with triggers on (uid null) or as a signed-in user. Returns the last row.
function probe(sql, uid = null) {
  const claims = uid ? `SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);\nSET LOCAL ROLE authenticated;` : '';
  const r = docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: `BEGIN;\n${claims}\n${sql}\nROLLBACK;\n` });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}`, last: r.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '' };
}
// Like probe, but commits: for a retry that arrives after the first save has committed (a lost response).
function committed(sql, uid) {
  const claims = `SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;`;
  const c = docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: `BEGIN;
${claims}
${sql}
COMMIT;
` });
  assert.equal(c.status, 0, `${c.stdout}
${c.stderr}`);
  return c.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '';
}
function okProbe(sql, uid) { const r = probe(sql, uid); assert.equal(r.status, 0, r.output); return r.last; }
function refusedProbe(sql, pattern, uid) {
  const r = probe(sql, uid);
  assert.notEqual(r.status, 0, `expected a refusal:\n${sql}\n${r.output}`);
  assert.match(r.output, pattern);
}

// A real concurrent session on its own connection, started after delayMs.
function session(sql, uid, delayMs = 0) {
  return new Promise((resolve) => setTimeout(() => {
    const c = spawn('docker', [...psqlArgs(), '-A', '-t'], { cwd: ROOT });
    let out = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => resolve({ code, out }));
    c.stdin.end(`BEGIN;\nSELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);\nSET LOCAL ROLE authenticated;\n${sql}\nCOMMIT;\n`);
  }, delayMs));
}

const id = (s) => `a0a77000-0000-4000-8000-${String(s).padStart(12, '0')}`;
const ADMIN = id('a1'), REPA = id('a2'), REPB = id('a3'), DRV = id('a4'), CUST = id('c1'), PROD = id('d1');
const OA = id('e1'), O0 = id('e2'), OB = id('e3');               // orders: rep A's, no rep, rep B's
const IA = id('b1'), I0 = id('b2'), IB = id('b3');
const A1 = id('f1'), A2 = id('f2'), ADONE = id('f3'), AGONE = id('f4'), N1 = id('f5'), B1 = id('f6'), B2 = id('f7'), A3 = id('f8');
const Q1 = id('fa'), Q2 = id('fb'), Q3 = id('fc'), OQ1 = id('e4'), OQ2 = id('e5'), OQ3 = id('e6');  // quick deliveries, no rep
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";

function seed() {
  const people = [[ADMIN, 'admin'], [REPA, 'sales_rep'], [REPB, 'sales_rep'], [DRV, 'driver']];
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${people.map(([u, role]) => `('${u}', '${u}@example.invalid', '{"full_name":"[PROVER] ${u.slice(-2)}","role":"${role}"}'::jsonb)`).join(', ')};`);
  const order = (o, i, n, rep) => `INSERT INTO public.orders (id, order_number, customer_id, status, salesman_id) VALUES ('${o}', '${n}', '${CUST}', 'confirmed', ${rep ? `'${rep}'` : 'NULL'});
    INSERT INTO public.order_items (id, order_id, product_id, product_name, unit_size, total_units_needed, quantity_delivered, quantity_remaining, price_per_unit, cost_per_unit)
      VALUES ('${i}', '${o}', '${PROD}', 'Prod', 'Gal', 200, 0, 200, 10, 8);`;
  const delivery = (d, n, o, i, status = 'scheduled', driver = null, deleted = false) => `INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, assigned_driver, status, is_quick_delivery, scheduled_date, delivery_notes, deleted_at)
      VALUES ('${d}', '${n}', '${o}', '${CUST}', '${ADMIN}', ${driver ? `'${driver}'` : 'NULL'}, '${status}', false, ${TODAY}, 'as planned', ${deleted ? 'now()' : 'NULL'});
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size) VALUES ('${d}', '${i}', '${PROD}', 5, 'Gal');`;
  raw(`${people.map(([u, role]) => `UPDATE public.profiles SET role = '${role}', is_active = true, denied_pages = '{}' WHERE id = '${u}';`).join('\n')}
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${CUST}', '[PROVER] Farm', true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit, rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PROD}', '[PROVER] Prod', 'REP-1', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 16, 8, 10, 10, 10, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${PROD}', 'Main Warehouse', 'Gal', 500, 600, 0);
    ${order(OA, IA, 'REP-OA', REPA)} ${order(O0, I0, 'REP-O0', null)} ${order(OB, IB, 'REP-OB', REPB)}
    ${delivery(A1, 'REP-A1', OA, IA)} ${delivery(A2, 'REP-A2', OA, IA, 'in_progress', DRV)} ${delivery(ADONE, 'REP-ADONE', OA, IA, 'completed', DRV)}
    ${delivery(AGONE, 'REP-AGONE', OA, IA, 'scheduled', null, true)} ${delivery(A3, 'REP-A3', OA, IA)} ${delivery(N1, 'REP-N1', O0, I0)} ${delivery(B1, 'REP-B1', OB, IB)} ${delivery(B2, 'REP-B2', OB, IB)}
    ${[[Q1, OQ1, 'b4'], [Q2, OQ2, 'b5'], [Q3, OQ3, 'b6']].map(([d, o, i]) => `${order(o, id(i), `REP-${d.slice(-2)}`, null)} ${delivery(d, `REP-${d.slice(-2)}`, o, id(i))} UPDATE public.deliveries SET is_quick_delivery = true WHERE id = '${d}';`).join('\n')}`);
}

const edit = (d, who, key, extra = ", p_delivery_notes => 'changed'") => `SELECT public.edit_delivery(p_delivery_id => '${d}', p_performed_by => '${who}', p_idempotency_key => '${key}'${extra})::json ->> 'status';`;
const drive = (d, who, key, to = DRV) => `SELECT public.reassign_delivery('${d}', '${to}', '${who}', '${key}')::json ->> 'status';`;
const cancel = (d, who, key) => `SELECT public.cancel_delivery('${d}', 'proof', '${who}', '${key}')::json ->> 'success';`;
const bulk = (ds, who, key) => `SELECT public.batch_cancel_deliveries(ARRAY[${ds.map((d) => `'${d}'`).join(',')}]::uuid[], 'proof', '${who}', '${key}')::text;`;
const move = (d, who, key) => `SELECT public.batch_reschedule_deliveries(ARRAY['${d}']::uuid[], ${TODAY} + 2, '${who}', '${key}')::json ->> 'count';`;
const OTHER = /DELIVERY_OTHER_REP/;
const TABLES = ['deliveries', 'delivery_items', 'orders', 'order_items', 'inventory', 'inventory_transactions', 'invoices', 'notifications', 'activity_feed', 'commissions', 'delivery_remainders', 'financial_audit_log', 'idempotency_keys'];
const all = () => TABLES.map((x) => scalar(`SELECT '${x} ' || count(*) || ' ' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '-') FROM public.${x} t;`)).join('\n');
const one = (d, skip = []) => scalar(`SELECT (to_jsonb(d) - ARRAY[${skip.map((s) => `'${s}'`).join(',')}]::text[])::text FROM public.deliveries d WHERE id = '${d}';`);
const setRep = (o, rep) => `UPDATE public.orders SET salesman_id = '${rep}' WHERE id = '${o}';`;
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const waiting = (key) => scalar(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ~ '${key}';`);

function beforeCases() {
  for (const [sql, want] of [[edit(A1, REPB, 'b1'), 'updated'], [drive(A1, REPB, 'b2'), 'reassigned'], [cancel(A1, REPB, 'b3'), 'true'], [bulk([A1, B1], REPB, 'b4'), '2']]) assert.equal(okProbe(sql, REPB), want);
  console.log('[before] any sales rep can edit, change the driver of, and cancel a delivery on another rep\'s order');
}

function afterCases() {
  // 1. Another rep's order: every change is refused, scheduled and started, and nothing at all is written.
  const was = all();
  for (const d of [A1, A2]) {
    refusedProbe(edit(d, REPB, 'r1'), OTHER, REPB);
    refusedProbe(edit(d, REPB, 'r2', `, p_scheduled_date => ${TODAY} + 1`), OTHER, REPB);
    refusedProbe(drive(d, REPB, 'r3'), OTHER, REPB);
    refusedProbe(drive(d, REPB, 'r4', REPB), OTHER, REPB);
    refusedProbe(cancel(d, REPB, 'r5'), OTHER, REPB);
    refusedProbe(bulk([d], REPB, 'r6'), OTHER, REPB);
  }
  refusedProbe(edit(A1, REPB, 'r7', `, p_clear_driver => true, p_expected_driver => '${DRV}'`), OTHER, REPB);
  assert.equal(all(), was);
  console.log('[case 1] a rep is refused every edit, driver change and cancel on another rep\'s order, with nothing written');

  // 2. The date can still be moved by any rep: only the date and the edit stamps change, and an older form is then refused.
  const stamps = ['scheduled_date', 'last_edited_by', 'last_edited_at', 'updated_at'];
  const kept = one(A1, stamps), lines = scalar(`SELECT string_agg(t::text, '|' ORDER BY id) FROM public.delivery_items t WHERE delivery_id = '${A1}';`);
  const seen = scalar(`SELECT updated_at FROM public.deliveries WHERE id = '${A1}';`);
  assert.equal(committed(move(A1, REPB, 'm1'), REPB), '1');
  assert.equal(one(A1, stamps), kept);
  assert.equal(scalar(`SELECT string_agg(t::text, '|' ORDER BY id) FROM public.delivery_items t WHERE delivery_id = '${A1}';`), lines);
  assert.equal(scalar(`SELECT (scheduled_date = ${TODAY} + 2 AND last_edited_by = '${REPB}')::text FROM public.deliveries WHERE id = '${A1}';`), 'true');
  refusedProbe(edit(A1, REPA, 'm2', `, p_priority => 'high', p_expected_updated_at => '${seen}'`), /DELIVERY_CHANGED/, REPA);
  console.log('[case 2] any rep moves the date on another rep\'s delivery; nothing else changes and an older edit form is refused');

  // 3. Own order, an order with no rep, and an admin anywhere: as before.
  for (const [d, who] of [[A1, REPA], [A2, REPA], [N1, REPA], [N1, REPB], [B1, REPB], [A1, ADMIN], [A2, ADMIN], [B1, ADMIN], [N1, ADMIN]]) {
    assert.equal(okProbe(edit(d, who, 'o1'), who), 'updated');
    assert.equal(okProbe(drive(d, who, 'o2'), who), 'reassigned');
    assert.equal(okProbe(cancel(d, who, 'o3'), who), 'true');
    assert.equal(okProbe(bulk([d], who, 'o4'), who), '1');
  }
  assert.equal(okProbe(bulk([A1, N1, B1], ADMIN, 'o5'), ADMIN), '3');
  console.log('[case 3] the order\'s own rep, any rep on an order with no rep, and an admin on any order are unchanged');

  // 4. Bulk cancel is whole or nothing, names the deliveries, and rows that are skipped anyway do not count.
  const mixed = probe(bulk([B1, A1, A2, N1], REPB, 'x1'), REPB);
  assert.notEqual(mixed.status, 0);
  assert.match(mixed.output, /DELIVERY_OTHER_REP: nothing was cancelled; on another sales rep's order: REP-A1, REP-A2\s/);
  assert.equal(okProbe(bulk([B1, ADONE, id('99')], REPB, 'x2'), REPB), '1');
  assert.equal(okProbe(bulk([ADONE], REPB, 'x3'), REPB), '0');
  for (const who of [REPB, ADMIN]) {
    assert.equal(okProbe(bulk([id('99')], who, 'x9'), who), '0');
    refusedProbe(cancel(id('99'), who, 'x10'), /Delivery not found/, who);
    refusedProbe(bulk([B1, AGONE], who, 'x4'), /Delivery not found/, who);
    refusedProbe(`SELECT public.batch_cancel_deliveries('{}'::uuid[], 'proof', '${who}', 'x5');`, /No delivery IDs provided/, who);
  }
  refusedProbe(cancel(AGONE, REPB, 'x6'), /Delivery not found/, REPB);
  refusedProbe(cancel(ADONE, REPB, 'x7'), /DELIVERY_COMPLETED_USE_VOID/, REPB);
  refusedProbe(edit(id('99'), REPB, 'x8'), /Delivery not found/, REPB);
  console.log('[case 4] a mixed bulk cancel cancels nothing and names the deliveries; finished, missing and deleted ones answer as before');

  // 7. Drivers, starting and completing: unchanged.
  assert.equal(okProbe(drive(A1, DRV, 'd1'), DRV), 'reassigned');
  const PHOTO = id('99a'), LOAD = J([{ order_item_id: IA, product_id: PROD, quantity: 5, delivered: 5 }]), file = `delivery-photos/${A1}/${PHOTO}.jpg`;
  raw(`INSERT INTO storage.objects (bucket_id, name, owner_id, metadata) VALUES ('delivery-photos', '${file}', '${REPB}', '{"mimetype":"image/jpeg","size":50000}'::jsonb);
    INSERT INTO public.delivery_photos (id, delivery_id, storage_path, image_url, caption, uploaded_by, lines_seen)
      VALUES ('${PHOTO}', '${A1}', '${file}', '${file}', 'Signed paper delivery ticket', '${REPB}', ${LOAD});`);
  assert.equal(okProbe(`SELECT public.confirm_delivery(p_delivery_id => '${A1}', p_performed_by => '${REPB}', p_idempotency_key => 'd2');
    SELECT public.complete_delivery(p_delivery_id => '${A1}', p_signed_by => '[PROVER] Customer', p_performed_by => '${REPB}', p_idempotency_key => 'd3',
      p_evidence => 'paper_ticket', p_evidence_ref => '${PHOTO}',
      p_lines_seen => ${LOAD});
    SELECT status FROM public.deliveries WHERE id = '${A1}';`, REPB), 'completed');
  console.log('[case 7] a driver takes an open delivery, and a rep starts and completes one on another rep\'s order, as before');

  // 9/10. Helpers are internal; a rep cannot put their own name on a named order.
  refusedProbe(`SELECT public._delivery_of_other_rep_20270501('${A1}', '${REPA}');`, /permission denied/, REPB);
  refusedProbe(`SELECT public._guard_rep_edit_20270501('${A1}', '${REPA}');`, /permission denied/, REPB);
  refusedProbe(`SELECT public._guard_rep_cancel_20270501(ARRAY['${A1}']::uuid[], '${REPA}');`, /permission denied/, REPB);
  assert.equal(okProbe(`WITH u AS (UPDATE public.orders SET salesman_id = '${REPB}' WHERE id = '${OA}' RETURNING 1) SELECT count(*) FROM u;`, REPB), '0');
  refusedProbe(`SELECT public.set_order_salesman(p_order_id => '${OA}', p_salesman_id => '${REPB}', p_expected_row_version => 1, p_idempotency_key => 'g1');`, /ORDER_REP_ADMIN_ONLY/, REPB);
  console.log('[case 9/10] the helpers cannot be called by the app, and a rep cannot take over a named order');
}

// 5. The order's rep changes while the old rep's request waits for the delivery.
async function raceCases() {
  for (const [kind, sql] of [['edit', edit(A3, REPA, 'w-edit')], ['driver', drive(A3, REPA, 'w-driver')], ['cancel', cancel(A3, REPA, 'w-cancel')], ['bulk', bulk([A3], REPA, 'w-bulk')]]) {
    const hold = session(`${edit(A3, ADMIN, `h-${kind}`)} SELECT pg_sleep(9);`, ADMIN);
    await pause(1500);
    const late = session(sql, REPA);
    await pause(1500);
    assert.equal(waiting(`w-${kind}`), '1', `${kind} is waiting`);
    raw(setRep(OA, REPB));
    assert.equal(waiting(`w-${kind}`), '1', 'the rep changed while it waited');
    assert.equal((await hold).code, 0);
    const l = await late;
    assert.notEqual(l.code, 0, l.out);
    assert.match(l.out, OTHER);
    raw(setRep(OA, REPA));
  }
  assert.equal(scalar(`SELECT status || '|' || coalesce(assigned_driver::text, '-') FROM public.deliveries WHERE id = '${A3}';`), 'scheduled|-');
  // The other way round: once a rep's save has passed the check, a rep change waits for it instead of slipping in between.
  for (const [kind, sql] of [['edit', edit(A3, REPA, 's-edit')], ['driver', drive(A3, REPA, 's-driver')]]) {
    const saving = session(`${sql} SELECT pg_sleep(4); ROLLBACK;`, REPA);
    await pause(1500);
    const blocked = docker(psqlArgs(), { input: `SET lock_timeout = '500ms'; UPDATE public.orders SET salesman_id = '${REPB}' WHERE id = '${OA}';`, allowFailure: true });
    assert.notEqual(blocked.status, 0, `${kind} holds the order's rep`);
    assert.match(`${blocked.stdout}${blocked.stderr}`, /lock timeout/);
    // Another delivery on the same order can still be edited meanwhile.
    okProbe(edit(A1, REPA, `s2-${kind}`), REPA);
    const s = await saving;
    assert.equal(s.code, 0, s.out);
  }
  assert.equal(scalar(`SELECT salesman_id FROM public.orders WHERE id = '${OA}';`), REPA);
  // A rep change still open: an edit, a driver change and a cancel answer busy, and do not wait or go ahead.
  const open = spawnRaw(`UPDATE public.orders SET salesman_id = '${REPB}' WHERE id = '${OA}'; SELECT pg_sleep(4);`);
  await pause(1500);
  for (const sql of [cancel(A3, REPA, 'busy1'), bulk([A3], REPA, 'busy2'), edit(A3, REPA, 'busy3'), drive(A3, REPA, 'busy4')]) refusedProbe(sql, /DELIVERY_ORDER_BUSY_RETRY/, REPA);
  await open;
  console.log('[case 5] a request that was waiting when the order went to another rep is refused; an open rep change answers busy');

  // A delivery created between the check and the cancel is not cancelled. The body's rate-limit call is slowed to hold the gap open.
  const late = id('ad');
  const limit = docker([...psqlArgs(), '-A', '-t'], { input: `SELECT pg_get_functiondef('public.check_rate_limit(uuid,text,integer,integer)'::regprocedure);` }).stdout.trim() + ';';
  const slowed = limit.replace(/\bBEGIN\b/, 'BEGIN\n  PERFORM pg_sleep(6);');
  assert.notEqual(slowed, limit);
  psql(slowed);
  const gap = session(`${bulk([B1, late], REPB, 'gap')} ROLLBACK;`, REPB);
  await pause(2500);
  raw(`INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, status, is_quick_delivery, scheduled_date)
    SELECT '${late}', 'REP-LATE', order_id, customer_id, created_by, 'scheduled', false, scheduled_date FROM public.deliveries WHERE id = '${A3}';`);
  const g = await gap;
  psql(limit);
  assert.equal(g.code, 0, g.out);
  assert.match(g.out, /^1$/m, 'only the delivery that was checked is cancelled');
  raw(`DELETE FROM public.deliveries WHERE id = '${late}';`);
  console.log('[case 5b] a delivery created on another rep\'s order between the check and the cancel is left alone');

  // 8. A caller turned off while a cancel waits for its key.
  for (const [key, sql] of [['k8a', cancel(A3, REPA, 'k8a')], ['k8b', bulk([A3], REPA, 'k8b')]]) {
    const hold = session(`SELECT pg_advisory_xact_lock(hashtextextended('crx:idempotency:${key}', 0)); SELECT pg_sleep(9);`, ADMIN);
    await pause(1500);
    const late = session(sql, REPA);
    await pause(1200);
    assert.equal(waiting(key), '1');
    raw(`UPDATE public.profiles SET is_active = false WHERE id = '${REPA}';`);
    assert.equal(waiting(key), '1', 'turned off while it waited');
    await hold;
    const l = await late;
    assert.notEqual(l.code, 0, l.out);
    assert.match(l.out, /Not authorized/);
    raw(`UPDATE public.profiles SET is_active = true WHERE id = '${REPA}';`);
  }
  // An admin made a sales rep while waiting is held to the rule.
  for (const [key, sql] of [['k8c', cancel(A3, ADMIN, 'k8c')], ['k8d', bulk([A3], ADMIN, 'k8d')]]) {
    const hold = session(`SELECT pg_advisory_xact_lock(hashtextextended('crx:idempotency:${key}', 0)); SELECT pg_sleep(9);`, REPB);
    await pause(1500);
    const late = session(sql, ADMIN);
    await pause(1200);
    assert.equal(waiting(key), '1');
    raw(`UPDATE public.profiles SET role = 'sales_rep' WHERE id = '${ADMIN}';`);
    assert.equal(waiting(key), '1', 'made a rep while it waited');
    await hold;
    const l = await late;
    assert.notEqual(l.code, 0, l.out);
    assert.match(l.out, OTHER);
    raw(`UPDATE public.profiles SET role = 'admin' WHERE id = '${ADMIN}';`);
  }
  console.log('[case 8] a cancel that was waiting when its caller was turned off is refused; an admin made a rep meanwhile is held to the rule');

  // An admin's and a rep's bulk cancels share a delivery, and each needs the same stock row: both finish.
  const [first, second] = await Promise.all([
    session(`${bulk([Q1, Q3], ADMIN, 'dl1')} SELECT pg_sleep(2);`, ADMIN), session(bulk([Q2, Q3], REPB, 'dl2'), REPB, 300)]);
  assert.equal(first.code, 0, first.out);
  assert.equal(second.code, 0, second.out);
  assert.equal(scalar(`SELECT string_agg(status, ',') FROM public.deliveries WHERE id IN ('${Q1}', '${Q2}', '${Q3}');`), 'cancelled,cancelled,cancelled');
  console.log('[case 8b] overlapping bulk cancels by an admin and a rep both finish');
}
// A rolled-back session as postgres, triggers off.
function spawnRaw(sql) {
  return new Promise((resolve) => {
    const c = spawn('docker', [...psqlArgs('supabase_admin'), '-A', '-t'], { cwd: ROOT });
    c.on('close', resolve);
    c.stdin.end(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} ROLLBACK;`);
  });
}

// 6. Exact repeats after the order went to another rep: the saved answer, and nothing written.
function replayCase() {
  const calls = [[edit(B1, REPB, 'p1'), 'updated'], [drive(B1, REPB, 'p2'), 'reassigned'], [cancel(B1, REPB, 'p3'), 'true'], [bulk([B2, ADONE], REPB, 'p4'), '1']];
  for (const [sql, want] of calls) assert.equal(committed(sql, REPB), want);
  raw(setRep(OB, REPA));
  const was = all();
  for (const [sql, want] of calls) assert.equal(committed(sql, REPB), want);
  assert.equal(all(), was);
  // The bulk cancel allows 3 a minute; a repeat still gets its saved answer after that.
  for (let i = 0; i < 4; i += 1) assert.equal(committed(calls[3][0], REPB), '1');
  assert.equal(all(), was);
  console.log('[case 6] an exact repeat after the order went to another rep returns the saved answer and writes nothing');
}

// 11. Undo: the four earlier bodies from the files the migration names, then the helpers go.
function undoCase() {
  const take = (file, name) => {
    const text = lf(path.join(MIGRATIONS, file));
    const at = Math.max(text.lastIndexOf(`\nCREATE FUNCTION public.${name}(`), text.lastIndexOf(`\nCREATE OR REPLACE FUNCTION public.${name}(`)) + 1;
    return text.slice(at, text.indexOf('\n$function$;', at) + 12).replace(/^CREATE FUNCTION/, 'CREATE OR REPLACE FUNCTION');
  };
  psql([take('20270429220200_edit_delivery_save_keeps_what_it_should.sql', 'edit_delivery'), take('20270429220200_edit_delivery_save_keeps_what_it_should.sql', 'reassign_delivery'),
    take('20261019235000_bind_delivery_order_void_replay_receipts_batch3b.sql', 'cancel_delivery'), take('20261016140000_bind_stock_replay_receipts_batch2.sql', 'batch_cancel_deliveries'),
    'DROP FUNCTION public._guard_rep_edit_20270501(uuid, uuid);', 'DROP FUNCTION public._guard_rep_cancel_20270501(uuid[], uuid);', 'DROP FUNCTION public._delivery_of_other_rep_20270501(uuid, uuid);'].join('\n'));
  assert.equal(shape(), beforeShape);
  assert.equal(okProbe(edit(A3, REPB, 'u1'), REPB), 'updated');
  console.log('[case 11] the undo restores the four earlier functions exactly, grants included');
}
let beforeShape = '';
const shape = () => scalar(`SELECT string_agg(p.oid::regprocedure::text || md5(p.prosrc) || p.prosecdef::text || p.proconfig::text || p.proacl::text, ' ' ORDER BY p.oid::regprocedure::text) FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND (p.proname IN ('edit_delivery', 'reassign_delivery', 'cancel_delivery', 'batch_cancel_deliveries') OR p.proname ~ '_20270501$');`);

async function main() {
  buildContainer();
  seed();
  beforeCases();
  beforeShape = shape();
  stageText('candidate.sql', lf(CANDIDATE));
  // Refused, changing nothing, when something the rule relies on is not as reviewed.
  const refused = (breakIt, mend, why) => {
    psql(breakIt);
    const open = apply('candidate.sql');
    assert.notEqual(open.status, 0);
    assert.match(open.output, why);
    psql(mend);
    assert.equal(shape(), beforeShape);
  };
  const bodyOf = (signature) => docker([...psqlArgs(), '-A', '-t'], { input: `SELECT pg_get_functiondef('public.${signature}'::regprocedure);` }).stdout.trim() + ';';
  const altered = (signature, why) => {
    const was = bodyOf(signature);
    const changed = was.replace(/\bBEGIN\b/, 'BEGIN\n  -- altered');
    assert.notEqual(changed, was);
    refused(changed, was, why);
  };
  refused('GRANT UPDATE ON public.deliveries TO authenticated;', 'REVOKE UPDATE ON public.deliveries FROM authenticated;', /can still update deliveries directly/);
  refused('GRANT INSERT ON public.delivery_items TO authenticated;', 'REVOKE INSERT ON public.delivery_items FROM authenticated;', /can write delivery lines directly/);
  altered('cancel_delivery(uuid,text,uuid,text)', /cancel_delivery\(uuid,text,uuid,text\) is not the reviewed function/);
  altered('_cancel_delivery_replay_impl_20261015(uuid,text,uuid,text)', /an internal cancel function is not the reviewed one/);
  altered('guard_rep_salesman_20261015()', /the guard on orders\.salesman_id is missing or changed/);
  const r = apply('candidate.sql');
  assert.equal(r.status, 0, r.output);
  const again = apply('candidate.sql');
  assert.notEqual(again.status, 0, 'a second apply must be refused');
  assert.match(again.output, /DELIVERY_ORDERS_REP_PREFLIGHT/);
  console.log('[prover] candidate applied once; a second apply is refused');
  afterCases();
  await raceCases();
  replayCase();
  undoCase();
  console.log('DELIVERY_ORDERS_REP_PROOF_PASS');
}

try { await main(); }
finally { if (!KEEP) docker(['rm', '-f', NAME], { allowFailure: true }); }
