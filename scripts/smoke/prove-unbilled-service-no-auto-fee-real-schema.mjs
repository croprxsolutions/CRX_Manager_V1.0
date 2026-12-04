#!/usr/bin/env node
/**
 * Real-schema proof for 20270416200000_unbilled_service_no_auto_fee.sql (contract
 * docs/plans/2026-12-04-unbilled-service-fee-CONTRACT.md). Harness copied from prove-blend-invoice-kept-epa-real-schema.mjs.
 *
 * Builds the checked-in production schema baseline in a network-disabled Supabase PostgreSQL 17 container, replays every
 * post-baseline migration before the candidate (2.3 included), then, as the signed-in admin and each case rolled back, bills
 * through the app's own entry points: Scheduling's transfer_job_to_invoice, create_invoice_from_blend_ticket,
 * save_field_app_invoice and preview_field_app_invoice_split.
 *   BEFORE: a service switched off ("CRX does not bill") still gets the automatic application fee.
 *   AFTER:  no automatic fee when the job's copy (or, with no matching job, the service) is off; a job picked while on keeps
 *           its fee after the catalog moves; every other amount on every invoice is identical; the four bodies differ from
 *           their pins only by the added condition; Split Billing, wrappers and the fee calculator are untouched.
 *
 * Run: node scripts/smoke/prove-unbilled-service-no-auto-fee-real-schema.mjs   (needs Docker)
 * Prints UNBILLED_SERVICE_FEE_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Always a disposable container this run creates (no reuse of another container or database: Sol r1).
const NAME = `crx-unbilled-fee-${process.pid}-${Date.now().toString(36)}`;
const DB = 'postgres';
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270416200000_unbilled_service_no_auto_fee.sql');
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
const TOUCHED = /(_transfer_job_to_invoice_intent_impl_20260908|create_invoice_from_blend_ticket|_save_field_app_invoice_impl_20260714|_preview_field_app_invoice_split_impl_20260908|_application_fee_billed|application_service_bills_customer)/i;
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
    assert.ok(!TOUCHED.test(lf(file)), `${name} now touches what this proof covers; replay it or re-think the skip`);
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
const J = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
// A rolled-back probe: as postgres with triggers on (uid null) or as a signed-in user. Returns the last row.

function probe(sql) {
  const r = docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: `BEGIN;\n${sql}\nROLLBACK;\n` });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}`, last: r.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '' };
}
function okProbe(sql) { const r = probe(sql); assert.equal(r.status, 0, r.output); return r.last; }
function refusedProbe(sql, pattern) {
  const r = probe(sql);
  assert.notEqual(r.status, 0, `expected a refusal:\n${sql}\n${r.output}`);
  assert.match(r.output, pattern);
}

const id = (s) => `b1e7d000-2026-4000-8000-${String(s).padStart(12, '0')}`;
const ADMIN = id('a1'), A = id('c1'), B = id('c2'), G = id('f1'), F = id('f3'), P = id('d1'), N = id('d2');
const ON = id('e1'), OFF = id('e2'), FLIP = id('e3');
const SIGS = {
  transfer: 'public._transfer_job_to_invoice_intent_impl_20260908(uuid,uuid,text)',
  blend: 'public.create_invoice_from_blend_ticket(uuid,uuid,text,text,jsonb)',
  save: 'public._save_field_app_invoice_impl_20260714(uuid,jsonb,jsonb,jsonb,uuid,uuid,text)',
  preview: 'public._preview_field_app_invoice_split_impl_20260908(jsonb,jsonb,uuid,uuid,date)',
};
const UNCHANGED = [
  'public.transfer_job_to_invoice(uuid,uuid,text)',
  'public.save_field_app_invoice(uuid,jsonb,jsonb,jsonb,uuid,uuid,text)',
  'public.preview_field_app_invoice_split(jsonb,jsonb,uuid,uuid,date)',
  'public._save_field_app_split_invoice_impl(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text,text)',
  'public.compute_application_service_fee(uuid,uuid,numeric,integer)',
];
const md5Of = (sig) => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = '${sig}'::regprocedure;`);
const meta = (sig) => scalar(`SELECT concat_ws('|', prosecdef, proowner::regrole, provolatile, proconfig::text, coalesce(proacl::text, '-')) FROM pg_proc WHERE oid = '${sig}'::regprocedure;`);

function seed() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${ADMIN}', 'ubf-admin@example.invalid', '{"full_name":"[PROVER] UBF Admin","role":"admin"}'::jsonb);`);
  raw(`UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${ADMIN}';
    DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (id, unit, factor_oz, unit_type, notes) VALUES ${LIVE_UNIT_ROWS};
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${A}', '[PROVER] UBF Farm A', 1, true), ('${B}', '[PROVER] UBF Farm B', 1, true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active) VALUES
      ('${P}', '[PROVER] UBF chem', 'UBF-1', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 30, 50, 50, 50, true),
      ('${N}', '[PROVER] UBF editor chem', 'UBF-2', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 5, 30, 30, 30, true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES
      ('${G}', '${A}', '[PROVER] UBF field', 100, true), ('${F}', '${A}', '[PROVER] UBF field A+B', 100, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary, price_override_cents) VALUES
      ('${G}', '${A}', 100, true, NULL), ('${F}', '${A}', 60, true, NULL), ('${F}', '${B}', 40, false, NULL);
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, sort_order, bills_customer) VALUES
      ('${ON}', '[PROVER] UBF our sprayer', 700, 200, true, 91, true),
      ('${OFF}', '[PROVER] UBF outside, grower pays', 700, 200, true, 92, false),
      ('${FLIP}', '[PROVER] UBF outside, switch moves', 700, 200, true, 93, true);
    INSERT INTO public.customer_application_rates (customer_id, application_service_id, rate_per_acre_cents, season)
      VALUES ('${A}', '${ON}', 900, public.current_season());`);
  psql(`CREATE SCHEMA kx AUTHORIZATION supabase_admin;
    -- A completed job on p_field (10 acres, 10 Gal of the chemical), no service yet; p_split bills A 50% / B 50%.
    CREATE FUNCTION kx.job(p_field uuid, p_split boolean DEFAULT false) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET session_replication_role = replica AS $f$
    DECLARE v_j uuid := gen_random_uuid();
    BEGIN
      INSERT INTO jobs (id, job_number, customer_id, status, job_date, season, total_acres, total_cost_cents, total_price_cents)
      VALUES (v_j, 'UBF-' || left(v_j::text, 8), '${A}', 'completed', (now() AT TIME ZONE 'America/Chicago')::date,
              public.current_season(), 10, 30000, 50000);
      INSERT INTO job_fields (job_id, field_id, acres_to_treat) VALUES (v_j, p_field, 10);
      INSERT INTO job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, customer_supplied)
      VALUES (v_j, '${P}', 10, 'Gal', 1, 'Gal', 5000, 3000, false);
      IF p_split THEN
        INSERT INTO job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES
          (v_j, p_field, '${A}', 50, true), (v_j, p_field, '${B}', 50, false);
      END IF;
      RETURN v_j;
    END $f$;
    -- The office picks the job's service: an ordinary update, so 2.3's copy trigger runs as it does in the app.
    CREATE FUNCTION kx.pick(p_job uuid, p_svc uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      UPDATE jobs SET application_service_id = p_svc WHERE id = p_job $f$;
    -- An admin flips the service's "CRX bills" switch in the catalog (jobs keep their copy).
    CREATE FUNCTION kx.bills(p_svc uuid, p_on boolean) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      UPDATE application_services SET bills_customer = p_on WHERE id = p_svc $f$;
    -- An approved, unbilled blend ticket on p_field (10 acres, 1 gal/ac), service p_svc, linked to p_job (NULL = none).
    CREATE FUNCTION kx.ticket(p_job uuid, p_field uuid, p_svc uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET session_replication_role = replica AS $f$
    DECLARE v_t uuid;
    BEGIN
      INSERT INTO blend_tickets (ticket_number, uploaded_by, customer_id, status, review_status, payment_status, order_link_status,
          season, total_acres, source, job_id, application_service_id)
      VALUES ('UBF-BT-' || left(gen_random_uuid()::text, 8), '${ADMIN}', '${A}', 'completed', 'approved', 'unbilled', 'unlinked',
              public.current_season(), 10, 'manual', p_job, p_svc) RETURNING id INTO v_t;
      INSERT INTO blend_ticket_fields (blend_ticket_id, field_id, customer_id, actual_acres) VALUES (v_t, p_field, '${A}', 10);
      INSERT INTO blend_ticket_products (blend_ticket_id, product_id, product_name, quantity, unit, rate_per_acre, rate_per_acre_unit, sequence_order)
      VALUES (v_t, '${P}', '[PROVER] UBF blend line', 10, 'Gal', 1, 'gal/ac', 1);
      RETURN v_t;
    END $f$;
    -- Every [PROVER] invoice in this (rolled-back) case: farm:application fee cents/everything else cents.
    CREATE FUNCTION kx.fees() RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT COALESCE(string_agg(format('%s:%s/%s', right(c.farm_name, 1),
               (SELECT COALESCE(sum(x.extended_cents), 0) FROM invoice_items x WHERE x.invoice_id = i.id
                 AND x.is_application_fee AND x.description LIKE '[PROVER] UBF%'),
               i.total_amount_cents - (SELECT COALESCE(sum(x.extended_cents), 0) FROM invoice_items x WHERE x.invoice_id = i.id
                 AND x.is_application_fee AND x.description LIKE '[PROVER] UBF%')), ' ' ORDER BY c.farm_name), '-')
        FROM invoices i JOIN customers c ON c.id = i.customer_id
       WHERE c.farm_name LIKE '[PROVER] UBF%' AND i.deleted_at IS NULL $f$;
    -- The field-application invoice screen: one field (10 applied acres), 128 oz/ac of the editor chemical, service p_svc.
    CREATE FUNCTION kx.locations(p_field uuid) RETURNS jsonb LANGUAGE sql AS $f$
      SELECT jsonb_build_array(jsonb_build_object('field_id', p_field, 'map_number', 1, 'total_acres', 100, 'planted_acres', 100,
        'applied_acres', 10, 'sort_order', 1)) $f$;
    CREATE FUNCTION kx.chemicals() RETURNS jsonb LANGUAGE sql AS $f$
      SELECT jsonb_build_array(jsonb_build_object('description', 'UBF editor chem', 'rate_per_acre', 128, 'rate_unit', 'oz', 'unit_size', 'Gal',
        'cost_cents', 500, 'sort_order', 0, 'manual_override', false, 'product_id', '${N}')) $f$;
    CREATE FUNCTION kx.save(p_field uuid, p_svc uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
    BEGIN
      RETURN public.save_field_app_invoice(NULL,
        jsonb_build_object('invoice_date', ((now() AT TIME ZONE 'America/Chicago')::date)::text, 'salesman_id', auth.uid()),
        kx.locations(p_field), kx.chemicals(), auth.uid(), p_svc, 'ubf-' || gen_random_uuid());
    END $f$;
    -- The screen's live preview: farm:service-fee cents per customer.
    CREATE FUNCTION kx.preview(p_field uuid, p_svc uuid) RETURNS text LANGUAGE sql SET search_path = public, pg_temp AS $f$
      SELECT string_agg(format('%s:%s', right(pc->>'customer_name', 1),
               (SELECT COALESCE(sum((l->>'extended_cents')::bigint), 0) FROM jsonb_array_elements(pc->'lines') l WHERE l->>'kind' = 'service_fee')),
               ' ' ORDER BY pc->>'customer_name')
        FROM jsonb_array_elements(public.preview_field_app_invoice_split(kx.locations(p_field), kx.chemicals(), p_svc, NULL, NULL)->'per_customer') pc $f$;
    GRANT USAGE ON SCHEMA kx TO authenticated;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA kx TO authenticated;`, { user: 'supabase_admin' });
  console.log('[prover] test rows: an admin; farms A and B; a field (A 100%) and one shared A 60% / B 40%; services at $7/ac: "our sprayer" (bills; A has $9/ac), "outside, grower pays" (off), and one whose switch the cases move');
}

const asAdmin = `SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);\nSET LOCAL ROLE authenticated;\n`;
const key = () => `'ubf-' || gen_random_uuid()`;
// The job's service is picked while the switch reads pickOn; the catalog then moves to nowOn.
const jobWith = (svc, { split = false, pickOn, nowOn } = {}) => `CREATE TEMP TABLE j AS SELECT kx.job('${G}', ${split}) AS id;
${pickOn === undefined ? '' : `SELECT kx.bills('${svc}', ${pickOn});`}
SELECT kx.pick((SELECT id FROM j), '${svc}');
${nowOn === undefined ? '' : `SELECT kx.bills('${svc}', ${nowOn});`}`;
const transferCase = (svc, opts) => `${asAdmin}${jobWith(svc, opts)}
SELECT public.transfer_job_to_invoice((SELECT id FROM j), '${ADMIN}', ${key()});
SELECT kx.fees();`;
const ticketCase = ({ jobSvc = null, jobOpts = {}, field = G, ticketSvc, ticketNowOn }) => `${asAdmin}${jobSvc ? jobWith(jobSvc, jobOpts) : 'CREATE TEMP TABLE j AS SELECT NULL::uuid AS id;'}
CREATE TEMP TABLE t AS SELECT kx.ticket((SELECT id FROM j), '${field}', '${ticketSvc}') AS id;
${ticketNowOn === undefined ? '' : `SELECT kx.bills('${ticketSvc}', ${ticketNowOn});`}
SELECT public.create_invoice_from_blend_ticket((SELECT id FROM t), '${ADMIN}', ${key()}, NULL, NULL);
SELECT kx.fees();`;
const editorCase = (svc) => `${asAdmin}SELECT kx.save('${G}', '${svc}'); SELECT kx.fees();`;
const previewCase = (svc) => `${asAdmin}SELECT kx.preview('${G}', '${svc}');`;

// name: [sql, before, after]. Fees in cents: 10 acres at $7 = 7000; farm A's own $9 rate on "our sprayer" = 9000.
const CASES = {
  'transfer, service bills (control)': [transferCase(ON), 'A:9000/', 'A:9000/'],
  'transfer, job picked while off, catalog now on': [transferCase(FLIP, { pickOn: false, nowOn: true }), 'A:7000/', 'A:0/'],
  'transfer, job picked while on, catalog now off': [transferCase(FLIP, { pickOn: true, nowOn: false }), 'A:7000/', 'A:7000/'],
  'transfer, service off': [transferCase(OFF), 'A:7000/', 'A:0/'],
  'transfer two owners, job picked while off': [transferCase(FLIP, { split: true, pickOn: false, nowOn: true }), 'A:3500/ B:3500/', 'A:0/ B:0/'],
  'transfer two owners, service bills (control)': [transferCase(ON, { split: true }), 'A:4500/ B:3500/', 'A:4500/ B:3500/'],
  'blend, job and ticket bill (control)': [ticketCase({ jobSvc: ON, ticketSvc: ON }), 'A:9000/', 'A:9000/'],
  'blend, job picked while off, catalog now on': [ticketCase({ jobSvc: FLIP, jobOpts: { pickOn: false, nowOn: true }, ticketSvc: FLIP }), 'A:7000/', 'A:0/'],
  'blend, job picked while on, catalog now off': [ticketCase({ jobSvc: FLIP, jobOpts: { pickOn: true, nowOn: false }, ticketSvc: FLIP }), 'A:7000/', 'A:7000/'],
  'blend, no job, service off': [ticketCase({ ticketSvc: OFF }), 'A:7000/', 'A:0/'],
  'blend, no job, service bills (control)': [ticketCase({ ticketSvc: ON }), 'A:9000/', 'A:9000/'],
  'blend, job bills but ticket service is off': [ticketCase({ jobSvc: ON, ticketSvc: OFF }), 'A:7000/', 'A:0/'],
  'blend, job off but ticket service bills': [ticketCase({ jobSvc: OFF, ticketSvc: ON }), 'A:9000/', 'A:9000/'],
  'blend two owners, no job, service off': [ticketCase({ field: F, ticketSvc: OFF }), 'A:4200/ B:2800/', 'A:0/ B:0/'],
  'field-app editor save, service bills (control)': [editorCase(ON), 'A:9000/', 'A:9000/'],
  'field-app editor save, service off': [editorCase(OFF), 'A:7000/', 'A:0/'],
  'field-app preview, service bills (control)': [previewCase(ON), 'A:9000', 'A:9000'],
  'field-app preview, service off': [previewCase(OFF), 'A:7000', 'A:0'],
};
// Fee part must match exactly; the rest of each invoice (chemicals etc.) must be identical before and after.
const feePart = (s) => s.replace(/\/\d+/g, '/');

// The added lines, so the proof can put each body back and compare it to the pinned one.
const MARK = '-- unbilled-service-fee (Mason 2026-12-04): no automatic fee when CRX does not bill this service.';
const UNDO = {
  transfer: [
    [`      ${MARK}\n      IF v_job.application_service_id IS NOT NULL AND v_member_acres > 0\n         AND public._application_fee_billed(v_job.application_service_id, p_job_id) THEN\n`,
      '      IF v_job.application_service_id IS NOT NULL AND v_member_acres > 0 THEN\n'],
    [`  ${MARK}\n  IF v_job.application_service_id IS NOT NULL AND v_total_acres > 0\n     AND public._application_fee_billed(v_job.application_service_id, p_job_id) THEN\n`,
      '  IF v_job.application_service_id IS NOT NULL AND v_total_acres > 0 THEN\n'],
  ],
  blend: [[`    ${MARK}\n    IF v_has_app_service\n       AND public._application_fee_billed(v_ticket.application_service_id, v_ticket.job_id) THEN\n`, '    IF v_has_app_service THEN\n']],
  save: [[`    ${MARK}\n    IF p_application_service_id IS NOT NULL\n       AND public._application_fee_billed(p_application_service_id,\n             (SELECT i.job_id FROM invoices i WHERE i.id = v_invoice_id)) THEN\n`, '    IF p_application_service_id IS NOT NULL THEN\n']],
  preview: [[`    ${MARK}\n    IF p_application_service_id IS NOT NULL\n       AND public._application_fee_billed(p_application_service_id,\n             (SELECT i.job_id FROM invoices i WHERE i.id = p_invoice_id)) THEN\n`, '    IF p_application_service_id IS NOT NULL THEN\n']],
};

function runCases(phase) {
  const got = {};
  for (const [name, [sql, before, after]] of Object.entries(CASES)) {
    got[name] = okProbe(sql);
    console.log(`[${phase}] ${name}: ${got[name]}`);
    assert.equal(feePart(got[name]), phase === 'before' ? before : after, `${phase}: ${name}`);
  }
  return got;
}

function main() {
  buildContainer();
  const candidate = lf(CANDIDATE);
  const pins = Object.fromEntries(Object.entries(SIGS).map(([k, sig]) => {
    const m = new RegExp(`to_regprocedure\\('${sig.replace(/[()[\]$.]/g, '\\$&')}'\\)\\) IS DISTINCT FROM '([0-9a-f]{32})'`).exec(candidate);
    return [k, m?.[1]];
  }));
  const actual = Object.fromEntries(Object.entries(SIGS).map(([k, sig]) => [k, md5Of(sig)]));
  console.log(`[fidelity] replayed bodies: ${JSON.stringify(actual)}`);
  for (const k of Object.keys(SIGS)) assert.equal(pins[k], actual[k], `the candidate's preflight pin for ${k} must be the replayed body`);
  console.log('[fidelity] the four replayed fee-writer bodies match the candidate\'s preflight pins');
  const metaBefore = Object.fromEntries([...Object.values(SIGS), ...UNCHANGED].map((s) => [s, meta(s)]));
  const untouched = Object.fromEntries(UNCHANGED.map((s) => [s, md5Of(s)]));
  seed();

  const before = runCases('before');

  stageText('candidate.sql', candidate);
  const first = apply('candidate.sql');
  assert.equal(first.status, 0, first.output);
  for (const [s, m] of Object.entries(metaBefore)) assert.equal(meta(s), m, `${s}: owner, SECURITY DEFINER, volatility, search_path and grants unchanged`);
  for (const [s, m] of Object.entries(untouched)) assert.equal(md5Of(s), m, `${s} is not changed`);
  const second = apply('candidate.sql');
  assert.notEqual(second.status, 0);
  assert.match(second.output, /UNBILLED_SERVICE_FEE_PREFLIGHT: already applied/);
  console.log('[apply] committed (postflight passed); settings and grants unchanged; Split Billing, wrappers and the fee calculator untouched; a second apply stops');

  const after = runCases('after');
  // Preview lines report only the fee; every invoice case also reports the rest of each invoice.
  for (const name of Object.keys(CASES).filter((n) => before[n].includes('/'))) {
    assert.equal(after[name].replace(/:\d+\//g, ':/'), before[name].replace(/:\d+\//g, ':/'), `${name}: everything but the fee is identical`);
  }
  console.log('[after] every invoice\'s non-fee amount is identical before and after');

  for (const [k, pairs] of Object.entries(UNDO)) {
    const src = `replace(prosrc, chr(13), '')`;
    const q = (s) => `$q$${s}$q$`;
    const reverted = pairs.reduce((acc, [a, b]) => `replace(${acc}, ${q(a)}, ${q(b)})`, src);
    assert.equal(scalar(`SELECT md5(${reverted}) FROM pg_proc WHERE oid = '${SIGS[k]}'::regprocedure;`), pins[k],
      `${k}: the new body is the pinned body plus only the added condition`);
  }
  console.log('[after] each fee writer = its pinned body plus only the added condition');

  refusedProbe(`${asAdmin}SELECT public._application_fee_billed('${ON}', NULL);`, /permission denied for function _application_fee_billed/);
  console.log('[after] the helper is private (a signed-in admin cannot call it directly)');
  console.log(`UNBILLED_SERVICE_FEE_PROOF_PASS (${Object.keys(CASES).length} cases)`);
}

try { main(); }
finally { if (!KEEP) docker(['rm', '-f', NAME], { allowFailure: true }); }
