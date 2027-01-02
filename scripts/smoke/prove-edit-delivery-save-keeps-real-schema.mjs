#!/usr/bin/env node
/**
 * Real-schema proof for 20270429220200_edit_delivery_save_keeps_what_it_should.sql (a delivery save keeps tote numbers and
 * line notes, can clear address, time, window and notes, and refuses a form older than the delivery; issues #2921-#2923).
 *
 * Builds the checked-in production schema baseline in a network-disabled Supabase PostgreSQL 17 container, replays
 * every post-baseline migration before the candidate (harness from prove-f05-order-line-quantity-guard-real-schema.mjs),
 * shows the bug before the candidate, applies it, then checks each case through the real RPC as signed-in users
 * (each probe rolled back).
 *
 * Run: node scripts/smoke/prove-edit-delivery-save-keeps-real-schema.mjs   (needs Docker)
 * Prints EDIT_DELIVERY_SAVE_KEEPS_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Always a disposable container this run creates (no reuse of another container or database: Sol r1).
const NAME = `crx-save-keeps-${process.pid}-${Date.now().toString(36)}`;
const DB = 'postgres';
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270429220200_edit_delivery_save_keeps_what_it_should.sql');
const FOLLOW_UPS = [];
// 20270501090000 re-emits these bodies with one added refusal (another rep's order) and has its own proof.
const LATER_READ_ONLY = new Set(['20270501090000_delivery_changes_by_the_orders_rep.sql']);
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
const TOUCHED = /(edit_delivery|_edit_delivery_replay_impl_20261015|batch_reschedule_deliveries|reassign_delivery|\b(deliveries|delivery_items)\s+(TO|FROM)\b)/i;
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

const id = (s) => `a0a55000-0000-4000-8000-${String(s).padStart(12, '0')}`;
const ADMIN = id('a1'), CUST = id('c1'), ORD = id('e1'), DEL = id('f1'), DEL2 = id('f2');
const OI1 = id('b1'), OI2 = id('b2'), PROD1 = id('d1'), PROD2 = id('d2'), ADDR = id('ad');
const REP = id('a2'), DRV = id('a3'), ORD3 = id('e3'), OI3 = id('b3'), PROD3 = id('d3'), DEL3 = id('f3'), DEL4 = id('f4');
const edit = (d, key, extra = '') => `SELECT public.edit_delivery(p_delivery_id => '${d}', p_performed_by => '${ADMIN}', p_idempotency_key => '${key}'${extra})::text;`;
const line = (oi, prod, q) => `{"order_item_id":"${oi}","product_id":"${prod}","quantity":${q},"unit_size":null}`;
const ITEMS = (q1 = 5, q2 = 3) => `, p_items => '[${line(OI1, PROD1, q1)},${line(OI2, PROD2, q2)}]'::jsonb`;
const totes = (d) => `(SELECT string_agg(coalesce(tote_number, '-') || '/' || coalesce(notes, '-'), ',' ORDER BY product_id) FROM public.delivery_items WHERE delivery_id = '${d}')`;
const upd = (d) => `(SELECT updated_at FROM public.deliveries WHERE id = '${d}')`;

function seed() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${ADMIN}', 'keeps-admin@example.invalid', '{"full_name":"[PROVER] Office","role":"admin"}'::jsonb),
    ('${REP}', 'keeps-rep@example.invalid', '{"full_name":"[PROVER] Rep","role":"sales_rep"}'::jsonb),
    ('${DRV}', 'keeps-driver@example.invalid', '{"full_name":"[PROVER] Driver","role":"driver"}'::jsonb);`);
  raw(`UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${ADMIN}';
    UPDATE public.profiles SET role = 'sales_rep', is_active = true WHERE id = '${REP}';
    UPDATE public.profiles SET role = 'driver', is_active = true WHERE id = '${DRV}';
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${CUST}', '[PROVER] Keeps Farm', true);
    INSERT INTO public.customer_addresses (id, customer_id, label, address_line, city, state) VALUES ('${ADDR}', '${CUST}', 'Shop', '1 Road', 'Town', 'IA');
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit) VALUES ('${PROD1}', '[PROVER] Prod One', 'KEEPS-1', 'liquid', 'Gal'), ('${PROD2}', '[PROVER] Prod Two', 'KEEPS-2', 'liquid', 'Gal');
    INSERT INTO public.orders (id, order_number, customer_id, status) VALUES ('${ORD}', 'KEEPS-O1', '${CUST}', 'confirmed');
    INSERT INTO public.order_items (id, order_id, product_id, product_name, total_units_needed, quantity_remaining) VALUES
      ('${OI1}', '${ORD}', '${PROD1}', 'Prod One', 20, 20), ('${OI2}', '${ORD}', '${PROD2}', 'Prod Two', 20, 20);
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, status, is_quick_delivery, scheduled_date, scheduled_time, delivery_window_start, delivery_window_end, delivery_address_id, delivery_notes) VALUES
      ('${DEL}', 'KEEPS-D1', '${ORD}', '${CUST}', '${ADMIN}', 'scheduled', false, current_date, '08:00', '08:00', '10:00', '${ADDR}', 'gate code 1'),
      ('${DEL2}', 'KEEPS-D2', '${ORD}', '${CUST}', '${ADMIN}', 'scheduled', false, current_date, NULL, NULL, NULL, NULL, NULL);
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, tote_number, notes) VALUES
      ('${DEL}', '${OI1}', '${PROD1}', 10, 'T-101', 'rinse first'), ('${DEL}', '${OI2}', '${PROD2}', 3, NULL, NULL);
    -- A second order that can really be completed and billed (case 8), and a spare delivery for the two-session case.
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PROD3}', '[PROVER] Prod Three', 'KEEPS-3', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 16, 8, 10, 10, 10, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${PROD3}', 'Main Warehouse', 'Gal', 500, 0, 0);
    INSERT INTO public.orders (id, order_number, customer_id, status) VALUES ('${ORD3}', 'KEEPS-O3', '${CUST}', 'confirmed');
    INSERT INTO public.order_items (id, order_id, product_id, product_name, unit_size, total_units_needed, quantity_delivered, quantity_remaining, price_per_unit, cost_per_unit)
      VALUES ('${OI3}', '${ORD3}', '${PROD3}', 'Prod Three', 'Gal', 100, 0, 100, 10, 8);
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, assigned_driver, status, is_quick_delivery, scheduled_date) VALUES
      ('${DEL3}', 'KEEPS-D3', '${ORD3}', '${CUST}', '${ADMIN}', '${DRV}', 'scheduled', false, (now() AT TIME ZONE 'America/Chicago')::date),
      ('${DEL4}', 'KEEPS-D4', '${ORD3}', '${CUST}', '${ADMIN}', '${DRV}', 'scheduled', false, (now() AT TIME ZONE 'America/Chicago')::date);
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size, tote_number, notes) VALUES
      ('${DEL3}', '${OI3}', '${PROD3}', 5, 'Gal', 'T-303', 'use the back gate'), ('${DEL4}', '${OI3}', '${PROD3}', 5, 'Gal', 'T-404', NULL);`);
  console.log('[prover] seeded one admin, an order with two lines and a scheduled delivery with a tote number, a line note, an address, time, window and notes');
}

// Every way to edit a delivery besides edit_delivery, as one signed-in caller (7c).
const siblingEdits = (who, key) => ({
  reschedule: `SELECT public.batch_reschedule_deliveries(ARRAY['${DEL4}']::uuid[], current_date + 2, '${who}', '${key}-m')::json ->> 'status';`,
  driver: `SELECT public.reassign_delivery('${DEL4}', '${ADMIN}', '${who}', '${key}-d')::json ->> 'status';`,
  header: `WITH u AS (UPDATE public.deliveries SET delivery_notes = 'direct' WHERE id = '${DEL4}' RETURNING 1) SELECT count(*) FROM u;`,
  removeLine: `WITH u AS (DELETE FROM public.delivery_items WHERE delivery_id = '${DEL4}' RETURNING 1) SELECT count(*) FROM u;`,
  addLine: `INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity) VALUES ('${DEL}', '${OI2}', '${PROD2}', 1);`,
});
const setPages = (pages) => raw(`UPDATE public.profiles SET denied_pages = ${pages} WHERE id IN ('${REP}', '${ADMIN}', '${DRV}');`);

function beforeCases() {
  // The gap: with the page off, a sales rep can still move a delivery, change its driver and write its row.
  setPages("ARRAY['deliveries']");
  const open = siblingEdits(REP, 'k-b3');
  assert.equal(okProbe(open.reschedule, REP), 'rescheduled');
  assert.equal(okProbe(open.driver, REP), 'reassigned');
  assert.equal(okProbe(open.header, REP), '1');
  setPages("'{}'");
  console.log('[before] a sales rep whose Deliveries page is off can still reschedule, change the driver and write the row');
  // The bug: only the date changes, the lines are re-sent, and the tote number and note are gone.
  assert.equal(okProbe(`${edit(DEL, 'k-b1', ITEMS(10, 3))} SELECT ${totes(DEL)};`, ADMIN), '-/-,-/-', 'before the fix, a save erases tote numbers and notes (the bug)');
  refusedProbe(edit(DEL, 'k-b2', ", p_clear_fields => ARRAY['address']"), /function public\.edit_delivery\(.*\) does not exist/, ADMIN);
  console.log('[before] a save that re-sends the lines erases the tote number and note, and no field can be cleared');
}

function afterCases() {
  const sig = 'public.edit_delivery(uuid,uuid,date,text,text,text,uuid,text,text,jsonb,uuid,text,boolean,uuid,text[],timestamptz)';
  // 1. Tote number and note survive a save that changes quantity of the line and the other line; a replay changes nothing.
  assert.equal(okProbe(`${edit(DEL, 'k-1', ITEMS(8, 4))} ${edit(DEL, 'k-1', ITEMS(8, 4))} SELECT ${totes(DEL)};`, ADMIN), 'T-101/rinse first,-/-');
  console.log('[case 1] a save with changed quantities keeps the tote number and the line note');
  // 2. A removed line takes its tote number with it: it never moves to another line, and the product starts empty when
  //    it is added again. (Two lines for one order item cannot exist: _delivery_line_matches_order_line refuses them.)
  const only = (oi, prod) => `, p_items => '[${line(oi, prod, 3)}]'::jsonb`;
  assert.equal(okProbe(`${edit(DEL, 'k-2a', only(OI2, PROD2))} SELECT ${totes(DEL)};`, ADMIN), '-/-');
  assert.equal(okProbe(`${edit(DEL, 'k-2b', only(OI2, PROD2))} ${edit(DEL, 'k-2c', ITEMS(10, 3))} SELECT ${totes(DEL)};`, ADMIN), '-/-,-/-');
  assert.equal(okProbe(`${edit(DEL, 'k-2d', only(OI1, PROD1))} SELECT ${totes(DEL)};`, ADMIN), 'T-101/rinse first');
  // A save that sends no lines leaves them alone.
  assert.equal(okProbe(`${edit(DEL, 'k-2e', ", p_priority => 'high'")} SELECT ${totes(DEL)};`, ADMIN), 'T-101/rinse first,-/-');
  console.log('[case 2] a removed line takes its tote number and note with it, and nothing moves to another line');
  // 3. Clearing: address, time, window and notes emptied by name; untouched fields stay.
  assert.equal(okProbe(`SELECT public.edit_delivery(p_delivery_id => '${DEL}', p_performed_by => '${ADMIN}', p_idempotency_key => 'k-3',
      p_clear_fields => ARRAY['address','time','window','notes'])::text;
    SELECT coalesce(delivery_address_id::text,'null') || '|' || coalesce(scheduled_time,'null') || '|' || coalesce(delivery_window_start,'null') || '|' || coalesce(delivery_window_end,'null') || '|' || coalesce(delivery_notes,'null') FROM public.deliveries WHERE id = '${DEL}';`, ADMIN), 'null|null|null|null|null');
  assert.equal(okProbe(`SELECT public.edit_delivery(p_delivery_id => '${DEL}', p_performed_by => '${ADMIN}', p_idempotency_key => 'k-3b', p_delivery_notes => 'new', p_clear_fields => ARRAY['address'])::text;
    SELECT delivery_notes FROM public.deliveries WHERE id = '${DEL}';`, ADMIN), 'new');
  console.log('[case 3] "Use farm address", and an emptied time, window or notes, are really cleared; other fields keep their values');
  // 4. Invalid or conflicting clears are refused whole.
  refusedProbe(edit(DEL, 'k-4a', ", p_clear_fields => ARRAY['driver']"), /CLEAR_FIELDS_INVALID/, ADMIN);
  refusedProbe(edit(DEL, 'k-4b', `, p_clear_fields => ARRAY['address'], p_delivery_address_id => '${ADDR}'`), /CLEAR_FIELDS_CONFLICT/, ADMIN);
  refusedProbe(edit(DEL, 'k-4c', ", p_clear_fields => ARRAY['notes'], p_delivery_notes => 'x'"), /CLEAR_FIELDS_CONFLICT/, ADMIN);
  refusedProbe(edit(DEL, 'k-4d', ', p_clear_fields => ARRAY[NULL]::text[]'), /CLEAR_FIELDS_INVALID/, ADMIN);
  refusedProbe(edit(DEL, 'k-4e', ", p_clear_fields => ARRAY['time'], p_scheduled_time => '09:00'"), /CLEAR_FIELDS_CONFLICT/, ADMIN);
  refusedProbe(edit(DEL, 'k-4f', ", p_clear_fields => ARRAY['window'], p_delivery_window_end => '09:00'"), /CLEAR_FIELDS_CONFLICT/, ADMIN);
  // The same clears named in another order are the same request, so a retry replays.
  assert.equal(okProbe(`${edit(DEL, 'k-4g', ", p_clear_fields => ARRAY['address','notes']")} ${edit(DEL, 'k-4g', ", p_clear_fields => ARRAY['notes','address','notes']").replace(')::text;', ")::json ->> 'status';")}`, ADMIN), 'updated');
  console.log('[case 4] an unknown field, or clearing a field the same save sets, is refused');
  // 5. Stale form: same updated_at saves; an older one is refused whole and nothing changes; a replay of a good save is not re-checked.
  assert.equal(okProbe(`SELECT ${upd(DEL)} AS u \\gset
    SELECT public.edit_delivery(p_delivery_id => '${DEL}', p_performed_by => '${ADMIN}', p_idempotency_key => 'k-5a', p_priority => 'normal', p_expected_updated_at => :'u')::json ->> 'status';`, ADMIN), 'updated');
  refusedProbe(`SELECT ${upd(DEL)} AS u \\gset
    ${edit(DEL, 'k-5b', '')}
    SELECT public.edit_delivery(p_delivery_id => '${DEL}', p_performed_by => '${ADMIN}', p_idempotency_key => 'k-5c', p_priority => 'normal', p_expected_updated_at => :'u'::timestamptz - interval '1 second');`, /DELIVERY_CHANGED/, ADMIN);
  assert.equal(okProbe(`SELECT ${upd(DEL)} AS u \\gset
    SELECT public.edit_delivery(p_delivery_id => '${DEL}', p_performed_by => '${ADMIN}', p_idempotency_key => 'k-5d', p_priority => 'normal', p_expected_updated_at => :'u')::text AS a \\gset
    SELECT public.edit_delivery(p_delivery_id => '${DEL}', p_performed_by => '${ADMIN}', p_idempotency_key => 'k-5d', p_priority => 'normal', p_expected_updated_at => :'u')::text = :'a';`, ADMIN), 't');
  // A refused stale save changes nothing (lines, notes).
  assert.equal(scalar(`SELECT ${totes(DEL)};`), 'T-101/rinse first,-/-');
  console.log('[case 5] a form opened on the current delivery saves; an older form is refused whole with nothing changed; an exact retry replays');
  // 5b. Every other change to the delivery makes an open form stale: a reschedule, a new driver, a driver's start.
  const stale = (d, change, key, pattern = /DELIVERY_CHANGED/) => {
    const seen = scalar(`SELECT updated_at FROM public.deliveries WHERE id = '${d}';`);
    committed(change, ADMIN);
    assert.notEqual(scalar(`SELECT updated_at FROM public.deliveries WHERE id = '${d}';`), seen, `${key}: the change must move updated_at`);
    refusedProbe(edit(d, key, `, p_priority => 'high', p_expected_updated_at => '${seen}'`), pattern, ADMIN);
  };
  stale(DEL4, `SELECT public.batch_reschedule_deliveries(ARRAY['${DEL4}']::uuid[], current_date + 1, '${ADMIN}', 'k-5r');`, 'k-5e');
  stale(DEL4, `SELECT public.reassign_delivery('${DEL4}', '${ADMIN}', '${ADMIN}', 'k-5s');`, 'k-5f');
  console.log('[case 5b] a reschedule or a new driver since the form opened refuses the save');
  // 6. A missing delivery still says not found; a completed one is still refused.
  refusedProbe(edit(id('99'), 'k-6a', `, p_expected_updated_at => now()`), /Delivery not found/, ADMIN);
  raw(`UPDATE public.deliveries SET deleted_at = now() WHERE id = '${DEL2}';`);
  const gone = () => scalar(`SELECT scheduled_date || '|' || coalesce(assigned_driver::text, '-') || '|' || updated_at FROM public.deliveries WHERE id = '${DEL2}';`);
  const wasGone = gone();
  const mixed = (key) => `SELECT public.batch_reschedule_deliveries(ARRAY['${DEL2}','${DEL4}']::uuid[], current_date + 3, '${ADMIN}', '${key}')::json ->> 'count';`;
  assert.equal(committed(mixed('k-6c'), ADMIN), '1');
  assert.equal(committed(mixed('k-6c'), ADMIN), '1');
  assert.equal(scalar(`SELECT (scheduled_date = current_date + 3)::text FROM public.deliveries WHERE id = '${DEL4}';`), 'true');
  refusedProbe(`SELECT public.reassign_delivery('${DEL2}', '${DRV}', '${ADMIN}', 'k-6d');`, /Delivery not found/, ADMIN);
  assert.equal(gone(), wasGone);
  refusedProbe(edit(DEL2, 'k-6b', ", p_delivery_notes => 'x'"), /Delivery not found/, ADMIN);
  console.log('[case 6] a missing or deleted delivery reports not found; a reschedule skips it and a driver change refuses it');
  // 7. One signature, anon cannot run it.
  assert.equal(scalar(`SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'edit_delivery';`), '1');
  assert.equal(scalar(`SELECT has_function_privilege('anon', '${sig}', 'EXECUTE')::text;`), 'false');
  assert.equal(scalar(`SELECT has_function_privilege('authenticated', '${sig}', 'EXECUTE')::text;`), 'true');
  refusedProbe(`SELECT public.edit_delivery(p_delivery_id => '${DEL}', p_delivery_notes => 'x', p_idempotency_key => 'k-7a');`, /INSUFFICIENT_ROLE/, DRV);
  assert.equal(okProbe(`SELECT public.edit_delivery(p_delivery_id => '${DEL}', p_delivery_notes => 'x', p_idempotency_key => 'k-7b')::json ->> 'status';`, REP), 'updated');
  // 7b. Every edit needs the Deliveries page; an admin is never limited by it, and losing the page refuses a replay.
  const repEdit = `SELECT public.edit_delivery(p_delivery_id => '${DEL}', p_delivery_notes => 'rep', p_idempotency_key => 'k-7c')::text;`;
  committed(repEdit, REP);
  raw(`UPDATE public.profiles SET denied_pages = ARRAY['deliveries'] WHERE id IN ('${REP}', '${ADMIN}');`);
  refusedProbe(repEdit, /PAGE_ACCESS_DENIED: deliveries/, REP);
  refusedProbe(repEdit.replace('k-7c', 'k-7d'), /PAGE_ACCESS_DENIED: deliveries/, REP);
  okProbe(edit(DEL, 'k-7e', ", p_priority => 'high'"), ADMIN);
  raw(`UPDATE public.profiles SET denied_pages = '{}' WHERE id IN ('${REP}', '${ADMIN}');`);
  console.log('[case 7b] a sales rep whose Deliveries page is off is refused, a repeat of an earlier save included; an admin is not');
  // 7c. The other ways to edit a delivery follow the same rule; admins, reps with the page, and a driver's own take do not change.
  const repeat = siblingEdits(REP, 'k-7r');
  committed(repeat.reschedule, REP);
  committed(repeat.driver, REP);
  // Nobody signed in updates a delivery row directly, whatever their role or pages.
  for (const who of [REP, ADMIN, DRV]) refusedProbe(siblingEdits(who, 'k-7s').header, /permission denied for table deliveries/, who);
  setPages("ARRAY['deliveries']");
  const off = siblingEdits(REP, 'k-7t');
  for (const sql of [off.reschedule, off.driver, repeat.reschedule, repeat.driver]) refusedProbe(sql, /PAGE_ACCESS_DENIED: deliveries/, REP);
  for (const sql of [off.removeLine, off.addLine]) refusedProbe(sql, /permission denied for table delivery_items/, REP);
  const admin = siblingEdits(ADMIN, 'k-7u');
  assert.equal(okProbe(admin.reschedule, ADMIN), 'rescheduled');
  assert.equal(okProbe(admin.driver, ADMIN), 'reassigned');
  const take = (key) => `SELECT public.reassign_delivery('${DEL}', '${DRV}', '${DRV}', '${key}')::json ->> 'status';`;
  refusedProbe(take('k-7v'), /Not authorized to reassign deliveries/, DRV);
  setPages("ARRAY['reports']");
  assert.equal(okProbe(siblingEdits(REP, 'k-7w').reschedule, REP), 'rescheduled');
  setPages("'{}'");
  assert.equal(okProbe(take('k-7x'), DRV), 'reassigned');
  refusedProbe(siblingEdits(DRV, 'k-7y').reschedule, /Not authorized to reschedule deliveries/, DRV);
  for (const f of ['public.batch_reschedule_deliveries(uuid[],date,uuid,text)', 'public.reassign_delivery(uuid,uuid,uuid,text)']) {
    assert.equal(scalar(`SELECT has_function_privilege('anon', '${f}', 'EXECUTE')::text || has_function_privilege('authenticated', '${f}', 'EXECUTE')::text;`), 'falsetrue');
  }
  console.log('[case 7c] with the page off, a rep cannot reschedule, or change the driver, repeats included; nobody signed in updates the rows directly; admins, reps with the page and a driver taking a delivery are unchanged');
  console.log('[case 7] one edit_delivery signature; anon cannot execute it, a driver is refused, a sales rep can save');
}

// Two dispatchers save the same version at the same moment: one wins, the other is refused with nothing changed.
async function raceCase() {
  const seen = scalar(`SELECT updated_at FROM public.deliveries WHERE id = '${DEL4}';`);
  const save = (key, note) => edit(DEL4, key, `, p_delivery_notes => '${note}', p_expected_updated_at => '${seen}'`);
  const [first, second] = await Promise.all([
    session(`${save('k-r1', 'first')} SELECT pg_sleep(3);`, ADMIN),
    session(save('k-r2', 'second').replace(`p_performed_by => '${ADMIN}'`, `p_performed_by => '${REP}'`), REP, 1500),
  ]);
  assert.equal(first.code, 0, first.out);
  assert.notEqual(second.code, 0, second.out);
  assert.match(second.out, /DELIVERY_CHANGED/);
  assert.equal(scalar(`SELECT delivery_notes FROM public.deliveries WHERE id = '${DEL4}';`), 'first');
  assert.equal(scalar(`SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = 'k-r2';`), '0');
  console.log('[race] two saves of one version at once: the first is kept, the second is refused and leaves nothing behind');
}

// A save that waited for the delivery is refused when the caller's Deliveries page was turned off meanwhile.
async function accessRaceCase() {
  const waiting = `SELECT public.edit_delivery(p_delivery_id => '${DEL4}', p_delivery_notes => 'late', p_idempotency_key => 'k-a1');`;
  const holder = session(`${edit(DEL4, 'k-a0', ", p_delivery_notes => 'held'")} SELECT pg_sleep(5);`, ADMIN);
  const late = session(waiting, REP, 1500);
  await new Promise((r) => setTimeout(r, 3000));
  raw(`UPDATE public.profiles SET denied_pages = ARRAY['deliveries'] WHERE id = '${REP}';`);
  assert.equal((await holder).code, 0);
  const l = await late;
  assert.notEqual(l.code, 0, l.out);
  assert.match(l.out, /PAGE_ACCESS_DENIED: deliveries/);
  assert.equal(scalar(`SELECT delivery_notes FROM public.deliveries WHERE id = '${DEL4}';`), 'held');
  console.log('[access race] a save that was waiting when the page was turned off is refused');
  // Reschedule and change driver wait on the request key: another session holds the same key and then fails, so the
  // waiting call goes on as a new request after the page was turned off.
  const before = scalar(`SELECT scheduled_date || '|' || coalesce(assigned_driver::text, '-') FROM public.deliveries WHERE id = '${DEL4}';`);
  for (const kind of ['reschedule', 'driver']) {
    setPages("'{}'");
    const hold = session(`${siblingEdits(ADMIN, 'k-a2')[kind]} SELECT pg_sleep(5); SELECT 1 / 0;`, ADMIN);
    const waits = session(siblingEdits(REP, 'k-a2')[kind], REP, 1500);
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(scalar(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ~ 'k-a2';`), '1', `the late ${kind} is waiting`);
    raw(`UPDATE public.profiles SET denied_pages = ARRAY['deliveries'] WHERE id = '${REP}';`); // only the rep: the holder has the admin's row
    assert.match((await hold).out, /division by zero/);
    const w = await waits;
    assert.notEqual(w.code, 0, w.out);
    assert.match(w.out, /PAGE_ACCESS_DENIED: deliveries/);
  }
  assert.equal(scalar(`SELECT scheduled_date || '|' || coalesce(assigned_driver::text, '-') FROM public.deliveries WHERE id = '${DEL4}';`), before);
  console.log('[access race] a reschedule or a driver change that was waiting when the page was turned off is refused too');
  // A repeat of a finished save that is still waiting for its key when the page is turned off gets a refusal, not "saved".
  setPages("'{}'");
  const repeats = [waiting.replace('k-a1', 'k-a3'), siblingEdits(REP, 'k-a3').reschedule, siblingEdits(REP, 'k-a3').driver];
  for (const sql of repeats) committed(sql, REP);
  const keys = ['k-a3', 'k-a3-m', 'k-a3-d'].map((k) => `SELECT pg_advisory_xact_lock(hashtextextended('crx:idempotency:${k}', 0));`).join(' ');
  const holdKeys = session(`${keys} SELECT pg_sleep(6);`, ADMIN);
  const again = repeats.map((sql) => session(sql, REP, 1500));
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal(scalar(`SELECT count(*) FROM pg_stat_activity WHERE wait_event = 'advisory' AND query ~ 'k-a3';`), '3', 'all three repeats are waiting');
  raw(`UPDATE public.profiles SET denied_pages = ARRAY['deliveries'] WHERE id = '${REP}';`);
  assert.equal((await holdKeys).code, 0);
  for (const r of await Promise.all(again)) {
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /PAGE_ACCESS_DENIED: deliveries/);
  }
  console.log('[access race] a waiting repeat of a finished save, reschedule or driver change is refused as well');
}

// The reader in #2921: completing an edited delivery puts the kept tote number on the invoice line.
function invoiceCase() {
  const items = `[{"order_item_id":"${OI3}","product_id":"${PROD3}","quantity":4,"unit_size":"Gal"}]`;
  committed(edit(DEL3, 'k-8a', `, p_items => '${items}'::jsonb`), ADMIN);
  const seen = scalar(`SELECT updated_at FROM public.deliveries WHERE id = '${DEL3}';`);
  committed(`SELECT public.confirm_delivery(p_delivery_id => '${DEL3}', p_performed_by => '${ADMIN}', p_idempotency_key => 'k-8b');`, ADMIN);
  // A started delivery's stop can still be corrected; its load stays as it was.
  assert.equal(okProbe(`${edit(DEL3, 'k-8f', ", p_delivery_notes => 'gate'")} ${edit(DEL3, 'k-8g', ", p_clear_fields => ARRAY['notes']")}
    SELECT coalesce(delivery_notes, 'null') || '|' || ${totes(DEL3)} FROM public.deliveries WHERE id = '${DEL3}';`, ADMIN), 'null|T-303/use the back gate');
  refusedProbe(edit(DEL3, 'k-8c', `, p_priority => 'high', p_expected_updated_at => '${seen}'`), /DELIVERY_CHANGED/, ADMIN);
  committed(`SELECT public.complete_delivery(p_delivery_id => '${DEL3}', p_signed_by => 'No proof — recorded by office', p_performed_by => '${ADMIN}',
    p_idempotency_key => 'k-8d', p_evidence => 'no_proof', p_evidence_ref => '[PROVER] customer was away, office confirmed',
    p_lines_seen => '[{"order_item_id":"${OI3}","product_id":"${PROD3}","quantity":4,"delivered":4}]'::jsonb);`, ADMIN);
  assert.equal(scalar(`SELECT string_agg(ii.tote_number || ' x' || trim_scale(ii.quantity), ',') FROM public.invoice_items ii WHERE ii.product_id = '${PROD3}';`), 'T-303 x4');
  refusedProbe(edit(DEL3, 'k-8e', ", p_delivery_notes => 'late'"), /Cannot edit a completed delivery/, ADMIN);
  console.log('[case 8] after an edit, a start and a completion, the invoice line carries the kept tote number; a completed delivery is still locked');
}

async function main() {
  buildContainer();
  seed();
  beforeCases();
  stageText('candidate.sql', lf(CANDIDATE));
  const r = apply('candidate.sql');
  assert.equal(r.status, 0, r.output);
  console.log('[prover] candidate applied (preflight and postflight passed)');
  const again = apply('candidate.sql');
  assert.notEqual(again.status, 0, 'a second apply must be refused');
  assert.match(again.output, /EDIT_DELIVERY_SAVE_KEEPS_PREFLIGHT/);
  afterCases();
  await raceCase();
  await accessRaceCase();
  invoiceCase();
  console.log('EDIT_DELIVERY_SAVE_KEEPS_PROOF_PASS');
}

try { await main(); }
finally { if (!KEEP) docker(['rm', '-f', NAME], { allowFailure: true }); }
