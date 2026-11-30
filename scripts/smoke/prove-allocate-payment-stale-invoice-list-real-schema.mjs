#!/usr/bin/env node
/**
 * Real-schema proof for 20270317170000_allocate_payment_stale_invoice_list.sql (contract
 * docs/plans/2026-11-29-apply-payment-stale-invoice-list-CONTRACT.md): Record Payments never posts a check against an
 * invoice list that changed after the clerk allocated it.
 *
 * Builds the checked-in production schema baseline in a network-disabled Supabase PostgreSQL 17 container, replays
 * every post-baseline migration before the candidate (harness from the proof-bound-to-load prover), runs the callers
 * that send no list before and after the candidate (same results), then every case as real committed calls by the
 * signed-in admin, sales rep, driver or deactivated user, reading state back from a new connection, including real
 * concurrent sessions.
 *
 * Run: node scripts/smoke/prove-allocate-payment-stale-invoice-list-real-schema.mjs   (needs Docker)
 * Prints ALLOCATE_PAYMENT_STALE_INVOICE_LIST_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Always a disposable container this run creates (no reuse of another container or database: Sol r1).
const NAME = `crx-stale-list-${process.pid}-${Date.now().toString(36)}`;
const DB = 'postgres';
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270317170000_allocate_payment_stale_invoice_list.sql');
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
const TOUCHED = /allocate_payment|invoices_select/i;
// The parked staff-photo files (not on live) change only delivery_photos and storage policies, never the completion
// functions; the proof saves photos under live's policies, as the app does today.
const PARKED_TOUCHED = /allocate_payment|invoices_select/i;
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
function ledger(stem) {
  psql(`INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
    SELECT '${stem.slice(0, 14)}', '${stem}', ARRAY[]::text[]
     WHERE NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '${stem}')
    ON CONFLICT (version) DO NOTHING;`);
  assert.equal(scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${stem}';`), '1', `${stem} is not in the ledger`);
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
    assert.ok(!PARKED_TOUCHED.test(lf(file)), `${name} now touches what this proof covers; replay it or re-think the skip`);
  }
  return before;
}
function installLiveAuthUid() {
  psql(`CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $live_uid$${LIVE_AUTH_UID_SRC}$live_uid$;`, { user: 'supabase_admin' });
  assert.equal(scalar("SELECT md5(prosrc) FROM pg_proc WHERE oid = 'auth.uid()'::regprocedure;"), LIVE_AUTH_UID_MD5, "auth.uid() is not live's body");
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
  for (const [i, file] of files.entries()) {
    const base = path.basename(file);
    if (PARKED.has(base)) continue;
    for (const only of LEDGER_ONLY) if (only < base) ledger(path.basename(only, '.sql'));
    if (LEDGER_ONLY.has(base)) continue;
    // Other one-shot data migrations rewrite live rows this database does not have: ledger only, as live has them.
    if (ONE_SHOT.has(base.slice(0, -4))) { ledger(base.slice(0, -4)); continue; }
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
    const name = `m-${i}.sql`; stageText(name, lf(file)); const r = apply(name);
    if (r.status !== 0) throw new Error(`source replay failed at ${base}:\n${r.output}`);
    ledger(path.basename(file, '.sql'));
    replayed += 1;
  }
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
function okProbe(sql, uid) { const r = probe(sql, uid); assert.equal(r.status, 0, r.output); return r.last; }
function refusedProbe(sql, pattern, uid) {
  const r = probe(sql, uid);
  assert.notEqual(r.status, 0, `expected a refusal:\n${sql}\n${r.output}`);
  assert.match(r.output, pattern);
}

// A real concurrent session (its own connection), started after delayMs. Resolves with its exit code and output.
function session(sql, delayMs = 0) {
  return new Promise((resolve) => setTimeout(() => {
    const c = spawn('docker', [...psqlArgs(), '-A', '-t'], { cwd: ROOT });
    let out = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => resolve({ code, out }));
    c.stdin.end(sql);
  }, delayMs));
}


const id = (s) => `5a1e0000-0000-4000-8000-${String(s).padStart(12, '0')}`;
const ADMIN = id('a1'), REP = id('a2'), REP2 = id('a3'), DRV = id('a4'), GONE = id('a5');
const AS = (uid) => `SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true); SET LOCAL ROLE authenticated;`;

function seedUsers() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${ADMIN}', 'stale-admin@example.invalid', '{"full_name":"[PROVER] Stale Admin","role":"admin"}'::jsonb),
    ('${REP}', 'stale-rep@example.invalid', '{"full_name":"[PROVER] Stale Rep","role":"sales_rep"}'::jsonb),
    ('${REP2}', 'stale-rep2@example.invalid', '{"full_name":"[PROVER] Stale Rep 2","role":"sales_rep"}'::jsonb),
    ('${DRV}', 'stale-driver@example.invalid', '{"full_name":"[PROVER] Stale Driver","role":"driver"}'::jsonb),
    ('${GONE}', 'stale-gone@example.invalid', '{"full_name":"[PROVER] Stale Gone","role":"admin"}'::jsonb);`);
  raw(`UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${ADMIN}';
    UPDATE public.profiles SET role = 'sales_rep', is_active = true WHERE id IN ('${REP}', '${REP2}');
    UPDATE public.profiles SET role = 'driver', is_active = true WHERE id = '${DRV}';
    UPDATE public.profiles SET role = 'admin', is_active = false WHERE id = '${GONE}';`);
}

// A farm of its own per case, with posted invoices: [cents, created_by, salesman_id].
let farmNo = 0;
function farm(invoices) {
  farmNo += 1;
  const c = id(`c${farmNo}`);
  raw(`INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${c}', '[PROVER] Stale Farm ${farmNo}', true);`);
  const ids = invoices.map(([cents, by = ADMIN, rep = null], i) => {
    const inv = id(`${farmNo}0${i + 1}`);
    raw(`INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date,
        total_amount_cents, created_by, salesman_id, posted_by, posted_at)
      VALUES ('${inv}', 'PRV-STALE-${farmNo}-${i + 1}', '${c}', 'misc_charge', 'posted', CURRENT_DATE - ${10 - i}, CURRENT_DATE + 30,
        ${cents}, '${by}', ${rep ? `'${rep}'` : 'NULL'}, '${ADMIN}', now());`);
    return inv;
  });
  return { c, ids };
}
const balances = (f) => scalar(`SELECT string_agg(balance_cents::text, ',' ORDER BY id) FROM public.invoices WHERE customer_id = '${f.c}';`);
// Everything a payment writes, for one farm.
const state = (f) => scalar(`SELECT (SELECT count(*) FROM public.allocation_sets WHERE customer_id = '${f.c}') || '|' ||
    (SELECT count(*) FROM public.invoice_line_allocations l JOIN public.invoices i ON i.id = l.invoice_id WHERE i.customer_id = '${f.c}') || '|' ||
    (SELECT count(*) FROM public.prepay_credits WHERE customer_id = '${f.c}') || '|' ||
    (SELECT COALESCE(prepay_balance_cents, 0) FROM public.customers WHERE id = '${f.c}') || '|' ||
    (SELECT string_agg(paid_amount_cents || ':' || status, ',' ORDER BY id) FROM public.invoices WHERE customer_id = '${f.c}') || '|' ||
    (SELECT count(*) FROM public.activity_feed WHERE customer_id = '${f.c}' AND event_type = 'payment_allocated') || '|' ||
    (SELECT count(*) FROM public.financial_audit_log WHERE operation_type = 'payment_allocated' AND new_values->>'customer_id' = '${f.c}');`);
const keySaved = (key) => scalar(`SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = '${key}';`);

// What the screen sends: every open invoice it shows, with the balance shown.
const shown = (pairs) => pairs.map(([invoice_id, balance_cents]) => ({ invoice_id, balance_cents }));
function pay({ uid = ADMIN, f, total, allocs = [], list, key = null }) {
  const listArg = list === undefined ? '' : `, p_expected_open_invoices => ${list === null ? 'NULL' : J(list)}`;
  return `SELECT public.allocate_payment(p_customer_id => '${f.c}', p_total_cents => ${total}, p_payment_method => 'check',
    p_check_number => 'PRV-1', p_allocations => ${J(allocs.map(([invoice_id, amount_cents]) => ({ invoice_id, amount_cents })))},
    p_performed_by => '${uid}', p_idempotency_key => ${key ? `'${key}'` : 'NULL'}${listArg})`;
}
function committed(sql, uid = ADMIN) {
  const r = docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: `BEGIN;\n${AS(uid)}\n${sql};\nCOMMIT;\n` });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}`, last: r.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '' };
}
function ok(sql, uid) { const r = committed(sql, uid); assert.equal(r.status, 0, r.output); return r.last; }
const STALE = /STALE_INVOICE_LIST: this customer's open invoices changed after the payment was allocated; nothing was saved/;
const INVALID = /STALE_INVOICE_LIST_INVALID: /;
// A refusal that changes nothing for the farm and claims no key.
function refusedClean(f, call, pattern, uid, key = null) {
  const before = state(f);
  const r = committed(call, uid);
  assert.notEqual(r.status, 0, `expected a refusal:\n${call}\n${r.output}`);
  assert.match(r.output, pattern);
  assert.equal(state(f), before, 'a refusal must write nothing');
  if (key) assert.equal(keySaved(key), '0', 'a refusal must not keep its key');
  return r.output;
}

const UNCHANGED = {};
function unchangedCases(label) {
  // Callers that send no list (Invoice Detail, screens already deployed): the same results before and after.
  const f = farm([[100000], [50000]]);
  const out = {};
  out.pay = ok(pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], key: `u-${label}-1` })).replace(/"allocation_set_id": "[^"]+"/, '');
  out.replay = ok(pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], key: `u-${label}-1` })).replace(/"allocation_set_id": "[^"]+"/, '');
  out.overpay = committed(pay({ f, total: 99999999, allocs: [[f.ids[1], 60000]], key: `u-${label}-2` })).output.match(/ERROR:.*/)?.[0];
  out.edited = committed(pay({ f, total: 40000, allocs: [[f.ids[0], 30000]], key: `u-${label}-1` })).output.match(/ERROR:\s+\w+/)?.[0];
  out.driver = committed(pay({ uid: DRV, f, total: 1000, key: `u-${label}-3` }), DRV).output.match(/ERROR:.*/)?.[0];
  out.state = state(f);
  for (const k of Object.keys(out)) out[k] = String(out[k]).replace(/PRV-STALE-\d+-/g, 'PRV-STALE-n-');
  UNCHANGED[label] = out;
  console.log(`[${label}] callers without a list:`, JSON.stringify(out));
}

const META = (sig) => `SELECT pg_get_userbyid(proowner) || '|' || proacl::text || '|' || prosecdef || '|' || proconfig::text || '|' || provolatile::text
  FROM pg_proc WHERE oid = '${sig}'::regprocedure;`;
const OLD_SIG = 'public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text)';
const NEW_SIG = 'public.allocate_payment(uuid,bigint,text,text,text,date,text,jsonb,uuid,text,jsonb)';

async function afterCases() {
  // 1. The list matches: posts as before, for the invoices on the list.
  let f = farm([[100000], [50000], [30000]]);
  const all = (fa) => shown(fa.ids.map((x, i) => [x, [100000, 50000, 30000][i]]));
  let r = ok(pay({ f, total: 40000, allocs: [[f.ids[0], 30000]], list: all(f), key: 'k1' }));
  assert.match(r, /"invoices_paid": 1/); assert.match(r, /"prepay_created_cents": 10000/);
  assert.equal(balances(f), '70000,50000,30000');
  console.log('[1] a matching list posts as before: $300 to the first invoice, $100 to prepay');

  // 2. Another payment lowered an invoice the check does not touch: refused, nothing written, key not kept.
  f = farm([[100000], [50000]]);
  ok(pay({ f, total: 5000, allocs: [[f.ids[1], 5000]] }));
  refusedClean(f, pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 100000], [f.ids[1], 50000]]), key: 'k2' }), STALE, ADMIN, 'k2');
  // and the invoice being paid:
  ok(pay({ f, total: 1000, allocs: [[f.ids[0], 1000]] }));
  refusedClean(f, pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 100000], [f.ids[1], 45000]]) }), STALE);
  console.log('[2] a balance lowered by another payment, on an invoice the check pays or not: refused, nothing written, key not kept');

  // 3. An invoice posted after the screen loaded: refused, including when the screen showed none (all to prepay).
  f = farm([[100000]]);
  raw(`INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, posted_by, posted_at)
    VALUES ('${id('3eee')}', 'PRV-STALE-NEW', '${f.c}', 'misc_charge', 'posted', CURRENT_DATE, CURRENT_DATE + 30, 20000, '${ADMIN}', '${ADMIN}', now());`);
  refusedClean(f, pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 100000]]) }), STALE);
  const empty = farm([]);
  r = ok(pay({ f: empty, total: 5000, list: [] }));
  assert.match(r, /"prepay_created_cents": 5000/);
  raw(`INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, posted_by, posted_at)
    VALUES ('${id('3eef')}', 'PRV-STALE-EMPTY', '${empty.c}', 'misc_charge', 'posted', CURRENT_DATE, CURRENT_DATE + 30, 20000, '${ADMIN}', '${ADMIN}', now());`);
  refusedClean(empty, pay({ f: empty, total: 5000, list: [] }), STALE);
  console.log('[3] an invoice posted since the screen loaded is refused, also for a farm the screen showed with none (whole check to prepay)');

  // 4. An invoice on the list is no longer open (deleted, or written off to zero), or its balance changed by a write-off.
  f = farm([[100000], [50000]]);
  raw(`UPDATE public.invoices SET deleted_at = now() WHERE id = '${f.ids[1]}';`);
  refusedClean(f, pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 100000], [f.ids[1], 50000]]) }), STALE);
  f = farm([[100000], [50000]]);
  raw(`UPDATE public.invoices SET write_off_cents = 50000 WHERE id = '${f.ids[1]}';`);
  refusedClean(f, pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 100000], [f.ids[1], 50000]]) }), STALE);
  f = farm([[100000], [50000]]);
  raw(`UPDATE public.invoices SET write_off_cents = 100 WHERE id = '${f.ids[1]}';`);
  refusedClean(f, pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 100000], [f.ids[1], 50000]]) }), STALE);
  console.log('[4] an invoice deleted, written off to zero, or partly written off since the screen loaded: refused');

  // 5. NULL list: as before (no check).
  f = farm([[100000], [50000]]);
  ok(pay({ f, total: 5000, allocs: [[f.ids[1], 5000]] }));
  r = ok(pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: null }));
  assert.match(r, /"invoices_paid": 1/);
  console.log('[5] an explicit NULL list behaves as before (no check)');

  // 6. A retry of a saved payment returns its saved result whatever list it sends now: one payment.
  f = farm([[100000]]);
  const r1 = ok(pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 100000]]), key: 'k6' }));
  const r2 = ok(pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 70000]]), key: 'k6' }));
  assert.equal(r2, r1);
  assert.equal(state(f).split('|')[0], '1');
  console.log('[6] a same-key retry after the save replays the saved result even with a refreshed list; one payment');

  // 7. Malformed lists: refused (22023), nothing written.
  f = farm([[100000], [50000]]);
  const good = shown([[f.ids[0], 100000], [f.ids[1], 50000]]);
  for (const [why, list, allocs] of [
    ['not a list', { invoice_id: f.ids[0], balance_cents: 100000 }, [[f.ids[0], 100]]],
    ['missing balance', [{ invoice_id: f.ids[0] }, good[1]], [[f.ids[0], 100]]],
    ['balance as text', [{ invoice_id: f.ids[0], balance_cents: '100000' }, good[1]], [[f.ids[0], 100]]],
    ['null element', [null, ...good], [[f.ids[0], 100]]],
    ['not an invoice id', [...good, { invoice_id: 'abc', balance_cents: 1 }], [[f.ids[0], 100]]],
    ['fractional balance', [{ ...good[0], balance_cents: 100000.5 }, good[1]], [[f.ids[0], 100]]],
    ['huge balance', [{ ...good[0], balance_cents: 1e30 }, good[1]], [[f.ids[0], 100]]],
    ['negative balance', [{ ...good[0], balance_cents: -5 }, good[1]], [[f.ids[0], 100]]],
    ['listed twice', [...good, good[0]], [[f.ids[0], 100]]],
    ['listed twice, other case', [...good, { ...good[0], invoice_id: good[0].invoice_id.toUpperCase() }], [[f.ids[0], 100]]],
    ['allocation off the list', [good[1]], [[f.ids[0], 100]]],
  ]) {
    const out = refusedClean(f, pay({ f, total: 1000, allocs, list }), INVALID);
    assert.match(out, /22023|STALE_INVOICE_LIST_INVALID/, why);
  }
  console.log('[7] a malformed list (not a list, missing or text balance, null entry, a bad id, a fractional, huge or negative balance, an invoice twice, an allocation not on the list) is refused; nothing written');

  // 8. Who may call is unchanged: a driver and a deactivated admin are refused before any check.
  f = farm([[100000]]);
  refusedClean(f, pay({ uid: DRV, f, total: 1000, list: shown([[f.ids[0], 1]]) }), /Not authorized to allocate payments/, DRV);
  refusedClean(f, pay({ uid: GONE, f, total: 1000, list: shown([[f.ids[0], 1]]) }), /Not authorized to allocate payments/, GONE);
  refusedClean(f, pay({ uid: ADMIN, f, total: 1000, list: [] }).replace(`p_performed_by => '${ADMIN}'`, `p_performed_by => '${REP}'`), /ACTOR_MISMATCH/, ADMIN);
  console.log('[8] a driver, a deactivated admin and a forged actor are refused as before (not as a stale list)');

  // 9. A sales rep: the screen lists what invoices_select lets them read; the function counts the same invoices.
  f = farm([[100000, ADMIN, REP], [50000, REP, null], [30000, ADMIN, null], [20000, ADMIN, REP2]]);
  const seen = scalar(`BEGIN; ${AS(REP)} SELECT string_agg(id::text || ':' || balance_cents, ',' ORDER BY id) FROM public.invoices
    WHERE customer_id = '${f.c}' AND status IN ('posted', 'overdue') AND balance_cents > 0 AND deleted_at IS NULL; ROLLBACK;`);
  assert.equal(seen, `${f.ids[0]}:100000,${f.ids[1]}:50000`, 'the rep reads their own two invoices only');
  r = ok(pay({ uid: REP, f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 100000], [f.ids[1], 50000]]) }), REP);
  assert.match(r, /"invoices_paid": 1/);
  ok(pay({ f, total: 1000, allocs: [[f.ids[2], 1000]] }));  // an admin pays an invoice the rep cannot see: not a change for the rep
  ok(pay({ uid: REP, f, total: 1000, allocs: [[f.ids[1], 1000]], list: shown([[f.ids[0], 70000], [f.ids[1], 50000]]) }), REP);
  ok(pay({ f, total: 1000, allocs: [[f.ids[0], 1000]] }));  // an admin pays one the rep can see: stale for the rep
  refusedClean(f, pay({ uid: REP, f, total: 1000, allocs: [[f.ids[1], 1000]], list: shown([[f.ids[0], 70000], [f.ids[1], 49000]]) }), STALE, REP);
  // The admin's list is every open invoice.
  refusedClean(f, pay({ f, total: 1000, allocs: [[f.ids[1], 1000]], list: shown([[f.ids[0], 69000], [f.ids[1], 49000]]) }), STALE);
  ok(pay({ f, total: 1000, allocs: [[f.ids[1], 1000]], list: shown([[f.ids[0], 69000], [f.ids[1], 49000], [f.ids[2], 29000], [f.ids[3], 20000]]) }));
  console.log('[9] a sales rep is compared with the invoices they can read (a change to one they cannot see does not stop them); an admin with all');

  // 10. Two at once. (a) Another payment holds an invoice on the list: Apply waits, then sees the new balance and is refused.
  f = farm([[100000], [50000]]);
  const list10 = shown([[f.ids[0], 100000], [f.ids[1], 50000]]);
  const mark = (name) => `SELECT '${name}=' || extract(epoch FROM clock_timestamp());`;
  let [a, b] = await Promise.all([
    session(`BEGIN;\n${AS(ADMIN)}\n${pay({ f, total: 1000, allocs: [[f.ids[1], 1000]] })};\nSELECT pg_sleep(3);\n${mark('committed')}\nCOMMIT;\n`),
    session(`BEGIN;\n${AS(ADMIN)}\n${pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: list10 })};\nCOMMIT;\n${mark('done')}\n`, 1000),
  ]);
  assert.equal(a.code, 0, a.out);
  assert.notEqual(b.code, 0, b.out); assert.match(b.out, STALE);
  assert.equal(state(f).split('|')[0], '1', 'only the first payment saved');
  console.log('[10a] a payment in flight on an invoice the check does not touch: Apply waits for it, then is refused');

  // (b) A new invoice is posted and committed while Apply waits on a locked one: the later comparison sees it.
  f = farm([[100000], [50000]]);
  [a, b] = await Promise.all([
    session(`BEGIN;\n${AS(ADMIN)}\n${pay({ f, total: 1000, allocs: [[f.ids[1], 1000]] })};\nSELECT pg_sleep(3);\nCOMMIT;\n`),
    session(`BEGIN;\n${AS(ADMIN)}\n${pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 100000], [f.ids[1], 49000]]) })};\nCOMMIT;\n`, 1000),
    new Promise((res) => setTimeout(() => {
      raw(`INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, posted_by, posted_at)
        VALUES ('${id('10beee')}', 'PRV-STALE-10B', '${f.c}', 'misc_charge', 'posted', CURRENT_DATE, CURRENT_DATE + 30, 7000, '${ADMIN}', '${ADMIN}', now());`);
      res();
    }, 2000)),
  ]);
  assert.equal(a.code, 0, a.out);
  assert.notEqual(b.code, 0, b.out); assert.match(b.out, STALE);
  console.log('[10b] the list was right when Apply started, but an invoice was posted and committed while it waited: refused');

  // (c) Apply first: a later payment on an invoice on its list waits for Apply, then goes through on the new balance.
  f = farm([[100000], [50000]]);
  [b, a] = await Promise.all([
    session(`BEGIN;\n${AS(ADMIN)}\n${pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: shown([[f.ids[0], 100000], [f.ids[1], 50000]]) })};\nSELECT pg_sleep(3);\n${mark('applied')}\nCOMMIT;\n`),
    session(`BEGIN;\n${AS(ADMIN)}\n${pay({ f, total: 1000, allocs: [[f.ids[1], 1000]] })};\n${mark('other')}\nCOMMIT;\n`, 1000),
  ]);
  assert.equal(b.code, 0, b.out); assert.equal(a.code, 0, a.out);
  const t = (out, name) => Number(new RegExp(`${name}=([0-9.]+)`).exec(out)?.[1]);
  assert.ok(t(a.out, 'other') >= t(b.out, 'applied'), `the other payment must wait for Apply:\n${a.out}\n${b.out}`);
  assert.equal(balances(f), '70000,49000');
  console.log('[10c] Apply first: a payment on an invoice on its list (not paid by the check) waits for Apply, then both save');

  // (d) Two clerks with the same list for one farm: the second waits, then is refused.
  f = farm([[100000], [50000]]);
  const same = shown([[f.ids[0], 100000], [f.ids[1], 50000]]);
  [a, b] = await Promise.all([
    session(`BEGIN;\n${AS(ADMIN)}\n${pay({ f, total: 30000, allocs: [[f.ids[0], 30000]], list: same })};\nSELECT pg_sleep(3);\nCOMMIT;\n`),
    session(`BEGIN;\n${AS(ADMIN)}\n${pay({ f, total: 20000, allocs: [[f.ids[1], 20000]], list: same })};\nCOMMIT;\n`, 1000),
  ]);
  assert.equal(a.code, 0, a.out);
  assert.notEqual(b.code, 0, b.out);
  console.log('[10d] two clerks applying checks to one farm at once: the first saves, the second is refused after it');

  // 11. The function: one overload, same owner, grants, security and settings; anon and PUBLIC cannot call it.
  const SIG11 = NEW_SIG;
  assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'allocate_payment';"), '1');
  assert.equal(scalar(META(SIG11)), META_BEFORE);
  assert.equal(scalar(`SELECT has_function_privilege('anon', '${SIG11}', 'EXECUTE');`), 'f');
  assert.match(scalar(`SELECT pg_get_function_arguments('${SIG11}'::regprocedure);`), /p_expected_open_invoices jsonb DEFAULT NULL::jsonb$/);
  console.log(`[11] one allocate_payment; owner, grants, security and settings unchanged (${META_BEFORE}); anon cannot call it`);
}

let META_BEFORE;
function main2() {
  buildContainer();
  seedUsers();
  META_BEFORE = scalar(META(OLD_SIG));
  unchangedCases('before');
  stageText('candidate.sql', lf(CANDIDATE));
  const a = apply('candidate.sql');
  assert.equal(a.status, 0, `the candidate failed to apply:\n${a.output}`);
  console.log('[apply] the candidate applies (preflight and postflight pass)');
  unchangedCases('after');
  assert.deepEqual(UNCHANGED.after, UNCHANGED.before, 'callers that send no list must get the same results');
  const again = apply('candidate.sql');
  assert.notEqual(again.status, 0);
  assert.match(again.output, /STALE_LIST_PREFLIGHT/);
  console.log('[apply] a second apply is refused by the preflight');
}

async function main() {
  main2();
  await afterCases();
  console.log('ALLOCATE_PAYMENT_STALE_INVOICE_LIST_PROOF_PASS');
}

try { await main(); }
finally { if (!KEEP) docker(['rm', '-f', NAME], { allowFailure: true }); }
