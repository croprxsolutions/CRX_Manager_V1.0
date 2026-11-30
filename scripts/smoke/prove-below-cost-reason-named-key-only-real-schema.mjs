#!/usr/bin/env node
/**
 * Real-schema proof for 20270317120000_below_cost_reason_named_key_only (#2755). Replay harness copied from
 * prove-below-cost-retry-bound-to-shown-list-real-schema.mjs. Before the candidate, a "Below-cost approved:" line in a
 * quote section note, a quote line note or a price_order line counts as the admin's reason and the save goes through;
 * after it, those saves are refused with BELOW_COST_REASON_REQUIRED, while the named below_cost_reason key (and the
 * order-notes line) still carries the reason on every caller. Then the reverse restores the old body and the candidate
 * re-applies.
 *
 * Run: node scripts/smoke/prove-below-cost-reason-named-key-only-real-schema.mjs   (needs Docker)
 * Prints BELOW_COST_REASON_KEY_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Iterating: CRX_PROVER_REUSE=<kept container> CRX_PROVER_DB=<a copy of its replayed database> skips the replay.
const REUSE = process.env.CRX_PROVER_REUSE;
const NAME = REUSE || `crx-bcr-${process.pid}-${Date.now().toString(36)}`;
const DB = process.env.CRX_PROVER_DB || 'postgres';
// Shell commands below name the database; only a bare name is accepted (Sol r1).
if (!/^[a-z0-9_]+$/.test(DB)) throw new Error('CRX_PROVER_DB must be a bare database name (a-z, 0-9, _)');
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270317120000_below_cost_reason_named_key_only.sql');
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
// A later or parked file that (re)defines anything the candidate changes or relies on.
// Also what the proof relies on: the field-app single save and the approval log.
const TOUCHED = /(_below_cost_reason_from_json|_below_cost_reason_from_text|_begin_below_cost_money_write)/i;
const LIVE_AUTH_UID_SRC = '\n  select \n  coalesce(\n'
  + "    nullif(current_setting('request.jwt.claim.sub', true), ''),\n"
  + "    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')\n"
  + '  )::uuid\n';
const LIVE_AUTH_UID_MD5 = 'cdef18c69c4f4cbbced2eaf81e628b49';
const LIVE_UNIT_ROWS = "('3f5c3827-8523-4b42-9913-ad479588ff95'::uuid, 'Dry oz', 1, 'dry', '1 dry ounce'), ('5ed18e4b-c4d9-42fc-b85e-22babd3fc098'::uuid, 'Ea', 1, 'both', 'Each / unit'), ('f9e10e66-5027-464e-bb9e-ed9800875256'::uuid, 'fl oz', 1, 'liquid', '1 fluid ounce'), ('4406cacd-a7fe-42db-8c84-694e61bb937b'::uuid, 'g', 0.03527396, 'dry', '1 gram = 0.03527396 dry ounces (1000 mg)'), ('29d05e43-cb40-461b-a969-88ee299faca8'::uuid, 'Gal', 128, 'liquid', '1 gallon = 128 fluid ounces'), ('53997e31-d152-4ab6-b768-d1aa81b657bf'::uuid, 'Lb', 16, 'dry', '1 pound = 16 dry ounces'), ('fc5d349f-b58c-48f1-991d-fa0161fd3d01'::uuid, 'LB', 16, 'dry', '1 pound (capitalized alias)'), ('ddde7daf-8090-492b-aed9-c0b7f8ecfd34'::uuid, 'MG', 0.00003527396, 'dry', '1 milligram = 0.00003527396 dry ounces'), ('438d5f7b-f015-4319-b2b7-4f9a672cb350'::uuid, 'oz', 1, 'liquid', '1 fluid ounce (alias for fl oz)'), ('b69ddac6-68ed-4f1d-8e09-e63a7fa6635a'::uuid, 'Oz', 1, 'liquid', '1 fluid ounce (capitalized alias)'), ('a31f95a0-df80-4025-977f-f1fb4e5c8d53'::uuid, 'Pt', 16, 'liquid', '1 pint = 16 fluid ounces'), ('35532f45-2fd0-4400-87d8-3509a58377c0'::uuid, 'qt', 32, 'liquid', '1 quart lowercase (alias for Qt)'), ('915f25ff-8876-4a49-a375-940047e38313'::uuid, 'Qt', 32, 'liquid', '1 quart = 32 fluid ounces'), ('722e8d86-8e68-47d8-a940-209fad38c70e'::uuid, 'Unit', 1, 'both', 'Each / unit (alias for Ea)')";

function docker(args, options = {}) {
  const r = spawnSync('docker', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 300_000, ...options }); // a hung docker call fails, not waits
  if (r.error || (!options.allowFailure && r.status !== 0)) throw new Error(`${r.error?.message ?? ''}\n${r.stderr || r.stdout}`.trim());
  return r;
}
function psqlArgs(user = 'postgres') { return ['exec', '-i', NAME, 'psql', '-U', user, '-d', DB, '-X', '-q', '-v', 'ON_ERROR_STOP=1']; }
function psql(sql, options = {}) { return docker(psqlArgs(options.user), { input: sql, allowFailure: options.allowFailure }); }
function scalar(sql) { return docker([...psqlArgs(), '-A', '-t'], { input: sql }).stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? ''; }
function lf(file) { return readFileSync(file, 'utf8').replaceAll('\r\n', '\n'); }
function stageText(name, text) {
  // Piped in, not `docker cp`: cp hung for 25+ minutes under load on 2026-11-26 (Docker Desktop, Windows).
  docker(['exec', '-i', NAME, 'sh', '-c', `cat > /tmp/${name}`], { input: text });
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
  for (const name of [...PARKED, '20270227110000_delivery_driver_checks_need_a_driver.sql']) {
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
    -- Row security on, as live has it: 20261217100000 and the job migrations after it check it (as the tiny-line prover).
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


// A COMMITTED transaction as a signed-in user, so the deferred trigger fires at COMMIT, after the RPC returned.
function committed(sql, uid) {
  const claims = uid ? `SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);\nSET LOCAL ROLE authenticated;\n` : '';
  const r = docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: `BEGIN;\n${claims}${sql}\nSELECT 'STATEMENTS_DONE';\nCOMMIT;\n` });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
function detail(output, prefix = 'BELOW_COST_REASON_REQUIRED') {
  const line = output.split(/\r?\n/).find((l) => l.includes(`${prefix}:`));
  assert.ok(line, `expected ${prefix}:\n${output}`);
  return JSON.parse(line.slice(line.indexOf(`${prefix}:`) + prefix.length + 1));
}
const refusedAtCommit = (r) => {
  assert.notEqual(r.status, 0, r.output);
  assert.match(r.output, /STATEMENTS_DONE/, `the refusal must come at COMMIT, after every statement ran:\n${r.output}`);
  return detail(r.output);
};


const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'below-cost-reason-named-key-only-reverse.sql');
const FN = 'public._below_cost_reason_from_json(jsonb)';
const OLD_BODY = '6fda4d6d7ab47a8781879205d9bdc92e'; // 20260812115237
const NEW_BODY = '9500b7ad6969488858c5ddaa936531c2';
const fnBody = () => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = '${FN}'::regprocedure;`);
const fnHeader = () => scalar(`SELECT p.proowner::regrole || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|' || coalesce(p.proconfig::text, '-') || '|' || coalesce(p.proacl::text, '-')
  FROM pg_proc p WHERE p.oid = '${FN}'::regprocedure;`);
const id = (s) => `b8b8b8b8-0000-4000-8000-${String(s).padStart(12, '0')}`;
const ADMIN = id('a1'), C = id('c1'), P1 = id('d1'), P2 = id('d2');
const lit = (v) => (v === null ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
const NOTE = 'Below-cost approved: typed earlier';

function seed() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${ADMIN}', 'bcr-admin@example.invalid', '{"full_name":"[PROVER] BCR Admin","role":"admin"}'::jsonb);`);
  raw(`UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${ADMIN}';
    DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (id, unit, factor_oz, unit_type, notes) VALUES ${LIVE_UNIT_ROWS};
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${C}', '[PROVER] BCR Farm', 1, true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active) VALUES
      ('${P1}', '[PROVER] BCR one', 'BCR-1', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 10, 30, 30, 30, true),
      ('${P2}', '[PROVER] BCR two', 'BCR-2', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 10, 30, 30, 30, true);`);
  console.log('[prover] committed test rows: an admin, a farm, products one/two at $10.00 cost');
}

// Pure-function cases: [payload SQL, reason under the old body, reason under the new body, label].
const CASES = [
  [`'[{"section_name":"N","section_notes":"${NOTE}","items":[]}]'::jsonb`, 'typed earlier', null, 'quote section note'],
  [`'[{"section_name":"N","section_header_notes":"${NOTE}"}]'::jsonb`, 'typed earlier', null, 'quote section header note'],
  [`'[{"section_name":"N","items":[{"notes":"${NOTE}"}]}]'::jsonb`, 'typed earlier', null, 'quote line note'],
  [`'[{"product_id":"x","description":"${NOTE}"}]'::jsonb`, 'typed earlier', null, 'invoice line description'],
  [`'{"notes":"${NOTE}"}'::jsonb`, 'typed earlier', null, 'object note'],
  [`'["${NOTE}"]'::jsonb`, 'typed earlier', null, 'string inside an array'],
  [`'[{"items":[{"below_cost_reason":"deep"}]}]'::jsonb`, 'deep', null, 'named key below the top-level elements'],
  [`'[{"section_notes":"${NOTE}","below_cost_reason":"named"}]'::jsonb`, 'named', 'named', 'array element named key beside a note'],
  [`'[{"below_cost_reason":"  "},{"below_cost_reason":"second"}]'::jsonb`, 'second', 'second', 'first non-blank element key'],
  [`jsonb_build_object('below_cost_reason', 'lifecycle')`, 'lifecycle', 'lifecycle', 'jsonb_build_object (quote lifecycle wrappers)'],
  [`jsonb_build_object('below_cost_reason', NULL::text)`, null, null, 'jsonb_build_object with no reason'],
  [`'{"order_id":"x","below_cost_reason":"obj"}'::jsonb`, 'obj', 'obj', 'object payload named key'],
  [`to_jsonb(E'Deliver Monday\\nBelow-cost approved: notes reason'::text)`, 'notes reason', 'notes reason', 'order notes line (create_direct_order, bulk_import_order)'],
  [`to_jsonb('Deliver Monday'::text)`, null, null, 'order notes with no line'],
  ['NULL::jsonb', null, null, 'SQL NULL'],
  [`'null'::jsonb`, null, null, 'JSON null'],
];
const reasonOf = (payload) => { const v = scalar(`SELECT coalesce(public._below_cost_reason_from_json(${payload}), '<null>');`); return v === '<null>' ? null : v; };
function checkCases(which) {
  for (const [payload, oldR, newR, label] of CASES) assert.equal(reasonOf(payload), which === 'old' ? oldR : newR, `${which}: ${label}`);
}

// Every function that calls the gate hands it the payload as the screen's withBelowCostReason sends it: the line or
// section array, the order notes, or the lifecycle wrappers' jsonb_build_object. No other shape exists.
const PAYLOADS = {
  save_quote: 'p_sections', save_invoice: 'p_items', update_order_items: 'p_items', price_order: 'p_items',
  create_rush_order: 'p_items', create_direct_order: 'to_jsonb(p_notes)', bulk_import_order: 'to_jsonb(p_notes)',
  convert_quote_to_order: "jsonb_build_object('below_cost_reason', p_below_cost_reason)",
  draw_down_quote: "jsonb_build_object('below_cost_reason', p_below_cost_reason)",
  restore_quote_version: "jsonb_build_object('below_cost_reason', p_below_cost_reason)",
  duplicate_quote: "jsonb_build_object('below_cost_reason', p_below_cost_reason)",
};
function checkTransport() {
  const calls = scalar(`SELECT string_agg(m[1] || '=' || regexp_replace(m[2], '\\s+', ' ', 'g'), ';' ORDER BY m[1], m[2])
    FROM pg_proc p, regexp_matches(replace(p.prosrc, chr(13), ''), '_begin_below_cost_money_write\\(\\s*''([a-z_]+)'',\\s*[A-Za-z_]+,\\s*((?:[^;()]|\\([^;()]*\\))+?)\\s*\\);', 'g') m
    WHERE p.pronamespace = 'public'::regnamespace;`).split(';');
  const ops = new Set();
  for (const call of calls) {
    const [op, payload] = call.split('=');
    assert.equal(payload, PAYLOADS[op], `a gate call passes ${op} an unexpected payload: ${call}`);
    ops.add(op);
  }
  assert.deepEqual([...ops].sort(), Object.keys(PAYLOADS).sort(), 'every operation reaches the gate');
  // save_invoice hands an admin's lines to the gating body unchanged (a rep's are re-costed; a rep cannot approve).
  assert.match(scalar("SELECT replace(prosrc, chr(10), ' ') FROM pg_proc WHERE oid = 'public.save_invoice(jsonb,jsonb,text)'::regprocedure;"),
    /IF public\.is_admin\(\) THEN\s+RETURN public\._save_invoice_cost_step2_impl\(p_invoice, p_items, p_idempotency_key\);/);
  console.log(`[transport] ${calls.length} gate calls in the replayed schema, each with its operation's expected payload: ${calls.join('; ')}`);
}
// The gate itself, as the admin, with the payload shape withBelowCostReason builds for each operation.
function gateReason(operation, performedBy, payloadSql) {
  return okProbe(`SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
SELECT public._begin_below_cost_money_write('${operation}', ${performedBy}, ${payloadSql});
SELECT coalesce(nullif(current_setting('app.crx_below_cost_reason', true), ''), '<none>');`);
}
function checkGate() {
  const lines = (extra) => lit(JSON.stringify([{ product_id: P1, notes: NOTE, description: NOTE, ...extra }, { product_id: P2, ...extra }]));
  for (const op of ['save_invoice', 'update_order_items', 'price_order', 'create_rush_order']) {
    const by = op === 'save_invoice' ? 'NULL' : `'${ADMIN}'::uuid`;
    assert.equal(gateReason(op, by, `${lines({ below_cost_reason: 'admin ok' })}::jsonb`), 'admin ok', `${op}: named key on each line`);
    assert.equal(gateReason(op, by, `${lines({})}::jsonb`), '<none>', `${op}: a line note is not a reason`);
  }
  const sections = (extra) => lit(JSON.stringify([{ section_name: 'N', section_notes: NOTE, items: [{ product_id: P1, notes: NOTE }], ...extra }]));
  assert.equal(gateReason('save_quote', `'${ADMIN}'::uuid`, `${sections({ below_cost_reason: 'admin ok' })}::jsonb`), 'admin ok', 'save_quote: named key on each section');
  assert.equal(gateReason('save_quote', `'${ADMIN}'::uuid`, `${sections({})}::jsonb`), '<none>', 'save_quote: section and line notes are not a reason');
  assert.equal(gateReason('create_direct_order', `'${ADMIN}'::uuid`, `to_jsonb(${lit('Deliver Monday\nBelow-cost approved: order deal')}::text)`), 'order deal', 'create_direct_order notes');
  assert.equal(gateReason('bulk_import_order', 'NULL', `to_jsonb(${lit('Below-cost approved: import deal')}::text)`), 'import deal', 'bulk_import_order notes');
  for (const op of ['convert_quote_to_order', 'draw_down_quote', 'restore_quote_version', 'duplicate_quote']) {
    assert.equal(gateReason(op, `'${ADMIN}'::uuid`, "jsonb_build_object('below_cost_reason', 'lifecycle ok')"), 'lifecycle ok', op);
  }
}

// The real save_quote: two lines below cost ($8.00 and $9.50 against $10.00).
const quoteLine = (product, name, price, qty, sort, notes) => ({ product_id: product, sort_order: sort, calc_mode: 'units_direct',
  total_units_needed: qty, price_override: price, price_per_unit: price, current_cost: 10, unit_size: 'Gal', acres: 0, product_name: name, notes });
const quoteSql = (tag, sectionExtra) => `SELECT public.save_quote(NULL::uuid, ${lit(JSON.stringify({ quote_number: `[PROVER] BCR ${tag}`, customer_id: C, status: 'draft', tier: 1, commission_split: { splits: [] } }))}::jsonb,
  ${lit(JSON.stringify([{ section_name: 'North', sort_order: 0, section_notes: NOTE, ...sectionExtra,
    items: [quoteLine(P1, '[PROVER] BCR one', 8, 2, 0, NOTE), quoteLine(P2, '[PROVER] BCR two', 9.5, 3, 1, NOTE)] }]))}::jsonb,
  ${lit(ADMIN)}::uuid, 'bcr-${tag}');`;
const quoteReasons = (tag) => scalar(`SELECT COALESCE(string_agg(a.reason, ',' ORDER BY a.reason), '-') FROM public.below_cost_approvals a
  JOIN public.quotes q ON q.id = a.entity_id WHERE q.quote_number = '[PROVER] BCR ${tag}';`);
const quotes = (tag) => scalar(`SELECT count(*) FROM public.quotes WHERE quote_number = '[PROVER] BCR ${tag}';`);
// The real create_rush_order, then price_order pricing both lines below cost.
function rushOrder(tag) {
  const r = committed(`SELECT public.create_rush_order(${lit(C)}::uuid, ${lit(JSON.stringify([{ product_id: P1, qty: 2 }, { product_id: P2, qty: 3 }]))}::jsonb, ${lit(`bcr rush ${tag}`)}, NULL, ${lit(ADMIN)}::uuid, 'bcr-rush-${tag}');`, ADMIN);
  assert.equal(r.status, 0, r.output);
  return scalar(`SELECT id FROM public.orders WHERE notes = 'bcr rush ${tag}';`);
}
function priceSql(order, tag, extra) {
  const line = (p) => scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}' AND product_id = '${p}';`);
  return `SELECT public.price_order(${lit(order)}::uuid, ${lit(JSON.stringify([{ order_item_id: line(P1), price: 8, ...extra }, { order_item_id: line(P2), price: 9.5, ...extra }]))}::jsonb, ${lit(ADMIN)}::uuid, 'bcr-price-${tag}');`;
}
const orderReasons = (order) => scalar(`SELECT COALESCE(string_agg(DISTINCT reason, ','), '-') FROM public.below_cost_approvals WHERE entity_id = '${order}';`);

async function main() {
  if (REUSE) {
    assert.match(REUSE, /^crx-[a-z0-9-]+$/, 'CRX_PROVER_REUSE must name a kept prover container (crx-...)');
    assert.equal(docker(['inspect', '-f', '{{.HostConfig.NetworkMode}}', REUSE]).stdout.trim(), 'none', 'CRX_PROVER_REUSE must be a network-less prover container');
    assert.match(DB, /^bcr_run_[a-z0-9_]+$/, 'CRX_PROVER_REUSE needs CRX_PROVER_DB naming a fresh copy called bcr_run_<n>');
  } else buildContainer();
  assert.equal(fnBody(), OLD_BODY, 'the replayed function is not the body the candidate expects');
  assert.equal(scalar(`SELECT count(*) FROM auth.users WHERE id = '${ADMIN}';`), '0', 'this database was already used by a proof run: make a fresh copy');
  const header = fnHeader();
  assert.doesNotMatch(header, /[{,]=X\/|anon=|authenticated=/, `no browser role or PUBLIC may EXECUTE: ${header}`);
  seed();
  checkTransport();

  // BEFORE: any nested "Below-cost approved:" line is the reason, so these saves go through and log the note text.
  checkCases('old');
  const qb = committed(quoteSql('before', {}), ADMIN);
  assert.equal(qb.status, 0, qb.output);
  assert.equal(quoteReasons('before'), 'typed earlier,typed earlier', 'old body: the note text is logged as the reason');
  const rb = rushOrder('before');
  const pb = committed(priceSql(rb, 'before', { notes: NOTE }), ADMIN);
  assert.equal(pb.status, 0, pb.output);
  assert.equal(orderReasons(rb), 'typed earlier');
  console.log('[before] old body: a quote whose section and line notes hold "Below-cost approved: typed earlier" saves two below-cost lines with no prompt and logs the note as the reason; price_order does the same from a line note');

  stageText('candidate.sql', lf(CANDIDATE));
  const first = apply('candidate.sql');
  assert.equal(first.status, 0, first.output);
  assert.equal(fnBody(), NEW_BODY);
  assert.equal(fnHeader(), header, 'owner, security, volatility, search_path and grants are unchanged');
  const second = apply('candidate.sql');
  assert.notEqual(second.status, 0); assert.match(second.output, /BELOW_COST_REASON_KEY_PREFLIGHT/);
  console.log(`[apply] the candidate applies (header and grants unchanged: ${header}); a second apply stops at its preflight`);

  checkCases('new');
  console.log(`[cases] ${CASES.length} payloads: notes, descriptions, strings in arrays and keys below the top level are no longer a reason; the named key, jsonb_build_object and the order-notes line still are`);
  checkGate();
  console.log('[gate] _begin_below_cost_money_write as the admin: the named key carries the reason for save_quote, save_invoice, update_order_items, price_order, create_rush_order and the four quote lifecycle wrappers; order notes carry it for create_direct_order and bulk_import_order; line and section notes carry nothing');

  const qa = committed(quoteSql('after', {}), ADMIN);
  assert.notEqual(qa.status, 0, qa.output);
  const d = detail(qa.output);
  assert.equal(d.operation, 'save_quote'); assert.equal(d.line_count, 2); assert.equal(d.total_shortfall_cents, 550);
  assert.equal(quotes('after'), '0', 'no quote survives the refusal');
  console.log('[after] the same quote (section and line notes start "Below-cost approved:") is refused with BELOW_COST_REASON_REQUIRED listing both lines ($5.50 short): the admin gets the prompt; no quote saved');
  const qk = committed(quoteSql('named', { below_cost_reason: 'admin ok' }), ADMIN);
  assert.equal(qk.status, 0, qk.output);
  assert.equal(quoteReasons('named'), 'admin ok,admin ok');
  console.log("[after] the quote with the reason in its named key (the screen's shape) saves, logging \"admin ok\" for both lines, not the note");

  const ra = rushOrder('after');
  const pa = committed(priceSql(ra, 'after', { notes: NOTE }), ADMIN);
  assert.notEqual(pa.status, 0, pa.output);
  assert.equal(detail(pa.output).operation, 'price_order');
  const pk = committed(priceSql(ra, 'named', { notes: NOTE, below_cost_reason: 'rush ok' }), ADMIN);
  assert.equal(pk.status, 0, pk.output);
  assert.equal(orderReasons(ra), 'rush ok');
  console.log('[after] real create_rush_order + price_order: a line note is refused with the prompt; the named key saves and logs "rush ok"');

  stageText('reverse.sql', lf(REVERSE));
  const undo = apply('reverse.sql');
  assert.equal(undo.status, 0, undo.output);
  assert.equal(fnBody(), OLD_BODY); assert.equal(fnHeader(), header);
  checkCases('old');
  const undoAgain = apply('reverse.sql');
  assert.notEqual(undoAgain.status, 0); assert.match(undoAgain.output, /BELOW_COST_REASON_KEY_REVERSE_PREFLIGHT/);
  const again = apply('candidate.sql');
  assert.equal(again.status, 0, again.output);
  assert.equal(fnBody(), NEW_BODY); checkCases('new');
  console.log('[reverse] the reverse restores the 20260812115237 body (header and grants unchanged, old behavior back); a second reverse stops at its preflight; the candidate re-applies');
  console.log('BELOW_COST_REASON_KEY_PROOF_PASS');
}

try { await main(); }
finally { if (!KEEP && !REUSE) docker(['rm', '-f', NAME], { allowFailure: true }); }
