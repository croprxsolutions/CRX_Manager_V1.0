#!/usr/bin/env node
/**
 * Real-schema proof for 20270409200000_blend_invoice_below_cost_lines_approvable.sql (#2743; contract
 * docs/plans/2026-11-30-blend-invoice-below-cost-approvable-CONTRACT.md). Harness copied from
 * prove-blend-invoice-kept-epa-real-schema.mjs.
 *
 * Builds the checked-in production schema baseline in a network-disabled Supabase PostgreSQL 17 container, replays every
 * post-baseline migration before the candidate, then bills invented blend tickets through
 * create_invoice_from_blend_ticket as the signed-in admin (or sales rep), each attempt with its commit-time checks forced
 * (SET CONSTRAINTS ALL IMMEDIATE) and rolled back:
 *   BEFORE: a line priced  against 0 cost is refused BELOW_COST_CONTEXT_REQUIRED with no operation (the bug).
 *   AFTER:  contract proof cases 1-10b (listed, approved under the list window's marker, logged per line; rep refused
 *           without cost; cost change re-asks; price raised saves with no approval; mixed $0 + below-cost ticket in three
 *           windows; two growers; fee; at cost; $0 only; STALE shapes; one product $0 for one grower and below cost
 *           for the other). Then the reverse script restores the old body.
 *
 * Run: node scripts/smoke/prove-blend-invoice-below-cost-lines-approvable-real-schema.mjs   (needs Docker)
 * Prints BLEND_BELOW_COST_APPROVABLE_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Always a disposable container this run creates (no reuse of another container or database: Sol r1).
const NAME = `crx-blend-below-cost-${process.pid}-${Date.now().toString(36)}`;
const DB = 'postgres';
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270409200000_blend_invoice_below_cost_lines_approvable.sql');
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
const TOUCHED = /(create_invoice_from_blend_ticket|_enforce_below_cost_line|_raise_below_cost_reason_list|below_cost_approvals)/i;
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

const id = (s) => `b2743000-2026-4000-8000-${String(s).padStart(12, '0')}`;
const ADMIN = id('a1'), REP = id('a2'), A = id('c1'), B = id('c2'), G = id('f1'), F = id('f3');
const P = id('d1'), Q = id('d2'), Z = id('d3'), Y = id('d4'), SVC = id('e1');
const BLEND = 'public.create_invoice_from_blend_ticket(uuid,uuid,text,text,jsonb)';
const OLD_BLEND = '842ba35dd72be1ad24f2109f7262ecb6';
const md5Of = (sig) => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = '${sig}'::regprocedure;`);
const meta = (sig) => scalar(`SELECT concat_ws('|', prosecdef, proowner::regrole, proconfig::text, coalesce(proacl::text, '-')) FROM pg_proc WHERE oid = '${sig}'::regprocedure;`);
const q = (s) => (s === null ? 'NULL' : `'${String(s).replaceAll("'", "''")}'`);

function seed() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${ADMIN}', 'bbc-admin@example.invalid', '{"full_name":"[PROVER] BBC Admin","role":"admin"}'::jsonb),
    ('${REP}', 'bbc-rep@example.invalid', '{"full_name":"[PROVER] BBC Rep","role":"sales_rep"}'::jsonb);`);
  raw(`UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${ADMIN}';
    UPDATE public.profiles SET role = 'sales_rep', is_active = true WHERE id = '${REP}';
    DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (id, unit, factor_oz, unit_type, notes) VALUES ${LIVE_UNIT_ROWS};
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${A}', '[PROVER] BBC Farm A', 1, true), ('${B}', '[PROVER] BBC Farm B', 1, true);
    -- P and Y list below their $10 cost; Q and Z list above it (Z is quoted at $0 on the job quote).
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup) VALUES
      ('${P}', '[PROVER] BBC below', 'BBC-P', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 10, 8, 8, 8, true, false),
      ('${Q}', '[PROVER] BBC above', 'BBC-Q', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 10, 12, 12, 12, true, false),
      ('${Z}', '[PROVER] BBC quoted free', 'BBC-Z', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 10, 12, 12, 12, true, false),
      ('${Y}', '[PROVER] BBC free for A, below for B', 'BBC-Y', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 10, 8, 8, 8, true, false);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES
      ('${G}', '${A}', '[PROVER] BBC field', 100, true), ('${F}', '${A}', '[PROVER] BBC field A+B', 100, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary, price_override_cents) VALUES
      ('${G}', '${A}', 100, true, NULL), ('${F}', '${A}', 60, true, NULL), ('${F}', '${B}', 40, false, NULL);
    -- An application service whose $5/ac fee is below its $7/ac cost.
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active)
      VALUES ('${SVC}', '[PROVER] BBC spray fee', 500, 700, true);`);
  psql(`CREATE SCHEMA kx AUTHORIZATION supabase_admin;
    -- An approved, unbilled blend ticket on p_field (10 acres, 1 gal/ac of each product). p_quoted lists products the
    -- job's sent quote prices at $0 (a job and quote are made only then). p_fee bills the spray fee.
    CREATE FUNCTION kx.ticket(p_field uuid, p_products uuid[], p_quoted uuid[] DEFAULT '{}', p_fee boolean DEFAULT false)
    RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET session_replication_role = replica AS $f$
    DECLARE v_t uuid; v_p uuid; v_n int := 0; v_j uuid; v_q uuid; v_s uuid; v_items jsonb := '[]';
    BEGIN
      IF cardinality(p_quoted) > 0 THEN
        v_j := gen_random_uuid(); v_q := gen_random_uuid(); v_s := gen_random_uuid();
        INSERT INTO quotes (id, quote_number, customer_id, status, created_at, created_by)
        VALUES (v_q, 'BBC-Q-' || left(v_q::text, 8), '${A}', 'sent', now() - interval '2 days', '${ADMIN}');
        INSERT INTO quote_sections (id, quote_id, section_name, sort_order, field_id) VALUES (v_s, v_q, 'BBC', 0, p_field);
        FOREACH v_p IN ARRAY p_quoted LOOP
          v_n := v_n + 1;
          WITH i AS (INSERT INTO quote_items (quote_id, section_id, product_id, price_per_unit, unit_size, sort_order)
                     VALUES (v_q, v_s, v_p, 0, 'Gal', v_n) RETURNING id)
          SELECT v_items || jsonb_build_array(jsonb_build_object('quote_item_id', i.id, 'product_id', v_p, 'price_per_unit', 0, 'unit_size', 'Gal'))
            INTO v_items FROM i;
        END LOOP;
        INSERT INTO quote_versions (quote_id, version_number, snapshot_data, restore_trusted_at, sent_by)
        VALUES (v_q, 1, jsonb_build_object('quote', jsonb_build_object('customer_id', '${A}'),
                                           'sections', jsonb_build_array(jsonb_build_object('field_id', p_field, 'items', v_items))), now(), '${ADMIN}');
        INSERT INTO jobs (id, job_number, customer_id, status, job_date, total_acres, total_cost_cents, total_price_cents, quote_id, quote_section_id)
        VALUES (v_j, 'BBC-' || left(v_j::text, 8), '${A}', 'completed', (now() AT TIME ZONE 'America/Chicago')::date, 10, 0, 0, v_q, v_s);
        v_n := 0;
      END IF;
      INSERT INTO blend_tickets (ticket_number, uploaded_by, customer_id, status, review_status, payment_status, order_link_status,
          season, total_acres, source, job_id, application_service_id)
      VALUES ('BBC-BT-' || left(gen_random_uuid()::text, 8), '${ADMIN}', '${A}', 'completed', 'approved', 'unbilled', 'unlinked',
              public.current_season(), 10, 'manual', v_j, CASE WHEN p_fee THEN '${SVC}'::uuid END) RETURNING id INTO v_t;
      INSERT INTO blend_ticket_fields (blend_ticket_id, field_id, customer_id, actual_acres) VALUES (v_t, p_field, '${A}', 10);
      FOREACH v_p IN ARRAY p_products LOOP
        v_n := v_n + 1;
        INSERT INTO blend_ticket_products (blend_ticket_id, product_id, product_name, quantity, unit, rate_per_acre, rate_per_acre_unit, sequence_order)
        VALUES (v_t, v_p, '[PROVER] BBC blend line', 10, 'Gal', 1, 'gal/ac', v_n);
      END LOOP;
      RETURN v_t;
    END $f$;
    -- What one attempt left: invoices (count), product lines as sku:price/cost:qty, approvals as reason@price/cost:qty:shortfall.
    CREATE FUNCTION kx.state(p_ticket uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT format('inv=%s lines=%s approvals=%s',
        (SELECT count(*) FROM invoices i WHERE i.blend_ticket_id = p_ticket AND i.deleted_at IS NULL),
        (SELECT COALESCE(string_agg(format('%s:%s/%s:%s', COALESCE(right(p.sku, 1), 'fee'), x.unit_price_cents, x.cost_cents, trim_scale(x.quantity)), ' '
                  ORDER BY c.farm_name, x.sort_order, x.unit_price_cents), '-')
           FROM invoices i JOIN customers c ON c.id = i.customer_id JOIN invoice_items x ON x.invoice_id = i.id LEFT JOIN products p ON p.id = x.product_id
          WHERE i.blend_ticket_id = p_ticket AND i.deleted_at IS NULL),
        (SELECT COALESCE(string_agg(format('%s@%s/%s:%s:%s', a.reason, a.unit_price_cents, a.locked_unit_cost_cents, trim_scale(a.quantity), a.total_shortfall_cents), ' '
                  ORDER BY a.unit_price_cents, a.reason, a.quantity), '-')
           FROM below_cost_approvals a JOIN invoices i ON i.id = a.entity_id
          WHERE a.entity_type = 'invoice' AND i.blend_ticket_id = p_ticket)) $f$;
    GRANT USAGE ON SCHEMA kx TO authenticated;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA kx TO authenticated;`, { user: 'supabase_admin' });
  console.log('[prover] test rows: an admin and a sales rep; farms A and B; a field (A 100%) and one shared A 60% / B 40%; products listed below cost ($8 vs $10), above cost ($12), quoted at $0 on a sent job quote, and one quoted $0 for A but listed $8 for B; a spray fee $5/ac against $7/ac cost');
}

const ticket = (field, products, quoted = [], fee = false) => scalar(`SELECT kx.ticket('${field}', ARRAY[${products.map((x) => `'${x}'`).join(',')}]::uuid[], ARRAY[${quoted.map((x) => `'${x}'`).join(',')}]::uuid[], ${fee});`);
// One attempt as the signed-in user, its commit-time checks forced, then rolled back unless keep. Returns
// { ok, code, detail, state }.
function attempt(t, reason, list, { uid = ADMIN, keep = false, key = null } = {}) {
  const listSql = list === undefined || list === null ? 'NULL' : typeof list === 'string' ? list : `'${JSON.stringify(list)}'::jsonb`;
  const sql = `SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
SELECT public.create_invoice_from_blend_ticket('${t}', '${uid}', ${key ? q(key) : `'bbc-' || gen_random_uuid()`}, ${q(reason)}, ${listSql});
SET CONSTRAINTS ALL IMMEDIATE;
SELECT kx.state('${t}');`;
  const r = docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: `BEGIN;\n${sql}\n${keep ? 'COMMIT' : 'ROLLBACK'};\n` });
  const out = `${r.stdout}\n${r.stderr}`;
  const m = /ERROR:\s+([A-Z_]+):(\{.*\})\s*$/m.exec(out);
  if (r.status === 0) return { ok: true, state: r.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1), out };
  if (!m) return { ok: false, code: (/ERROR:\s+([A-Z_]+)/.exec(out) || [])[1] ?? 'UNKNOWN', out };
  return { ok: false, code: m[1], detail: JSON.parse(m[2]), out };
}
const refused = (r, code, what) => { assert.equal(r.ok, false, `${what}: expected ${code}, it saved:\n${r.out}`); assert.equal(r.code, code, `${what}:\n${r.out}`); return r.detail; };
const saved = (r, want, what) => { assert.equal(r.ok, true, `${what}: expected a save:\n${r.out}`); assert.equal(r.state, want, what); console.log(`[after] ${what}: ${r.state}`); };
const sqlAdmin = (sql) => raw(sql);
const zeroOf = (d) => d.zero_lines.map(({ line_id, product_id, kind, cost_cents, basis }) => ({ line_id, product_id, kind, cost_cents, basis }));

function main() {
  buildContainer();
  assert.equal(md5Of(BLEND), OLD_BLEND, 'the replayed blend body is the one the candidate pins (20270314180000)');
  console.log('[fidelity] replayed blend body matches the pin (20270314180000)');
  const blendMeta = meta(BLEND);
  seed();
  const tP = ticket(G, [P]);

  // BEFORE: the bug. A line listed below cost is refused with no operation (the screen's "Database wiring is missing").
  const before = refused(attempt(tP, null, null), 'BELOW_COST_CONTEXT_REQUIRED', 'before: $8 below $10');
  assert.equal(before.operation, null);
  console.log('[before] a blend line priced $8 against $10 cost: BELOW_COST_CONTEXT_REQUIRED, operation null (#2743)');

  stageText('candidate.sql', lf(CANDIDATE));
  const first = apply('candidate.sql');
  assert.equal(first.status, 0, first.output);
  assert.equal(meta(BLEND), blendMeta, 'owner, SECURITY DEFINER, search_path and grants unchanged');
  const second = apply('candidate.sql');
  assert.notEqual(second.status, 0);
  assert.match(second.output, /BLEND_BELOW_COST_APPROVABLE_PREFLIGHT: create_invoice_from_blend_ticket is not the reviewed/);
  console.log('[apply] candidate committed (postflight passed); grants and settings unchanged; a second apply stops at its preflight');

  // 1. One line: listed, approved under the window's marker, logged once with the marker removed.
  const d1 = refused(attempt(tP, null, null), 'BELOW_COST_REASON_REQUIRED', 'case 1 first click');
  assert.equal(d1.operation, 'create_invoice_from_blend_ticket');
  assert.equal(d1.line_count, 1);
  assert.match(d1.shown, /^[0-9a-f]{32}$/);
  saved(attempt(tP, `Matching a competitor [shown:${d1.shown}]`, null), 'inv=1 lines=P:800/1000:10 approvals=Matching a competitor@800/1000:10:2000', 'case 1 approved (list NULL)');
  saved(attempt(tP, `Matching a competitor [shown:${d1.shown}]`, []), 'inv=1 lines=P:800/1000:10 approvals=Matching a competitor@800/1000:10:2000', 'case 1 approved (list [])');
  saved(attempt(tP, `Matching a competitor [shown:${d1.shown}]\n`, null), 'inv=1 lines=P:800/1000:10 approvals=Matching a competitor@800/1000:10:2000', 'case 1 approved (marker then a newline)');
  // The screen keeps one key for the whole click (Sol r1 LOW 9): the refusal stores nothing, so the approved retry saves.
  const sameKey = `bbc-same-key-${Date.now()}`;
  refused(attempt(tP, null, null, { key: sameKey }), 'BELOW_COST_REASON_REQUIRED', 'case 1 same key, first click');
  saved(attempt(tP, `Matching a competitor [shown:${d1.shown}]`, null, { key: sameKey }), 'inv=1 lines=P:800/1000:10 approvals=Matching a competitor@800/1000:10:2000', 'case 1 approved with the same key as the refusal');

  // 2. A sales rep in scope (the ticket has no salesperson) is told an admin is needed, with no cost.
  const d2 = refused(attempt(tP, null, null, { uid: REP }), 'BELOW_COST_ADMIN_REQUIRED', 'case 2 rep');
  assert.equal(d2.locked_unit_cost_cents, undefined, 'a rep never sees cost');
  assert.equal(d2.operation, 'create_invoice_from_blend_ticket');
  console.log('[after] case 2: a sales rep gets BELOW_COST_ADMIN_REQUIRED, no cost in the detail');

  // 3. The cost changes while the window is open: refused with the new list; approving that saves.
  sqlAdmin(`UPDATE public.products SET current_cost = 11 WHERE id = '${P}';`);
  const d3 = refused(attempt(tP, `Old approval [shown:${d1.shown}]`, null), 'BELOW_COST_REASON_REQUIRED', 'case 3 stale approval');
  assert.notEqual(d3.shown, d1.shown);
  assert.equal(d3.lines[0].locked_unit_cost_cents, 1100);
  saved(attempt(tP, `New approval [shown:${d3.shown}]`, null), 'inv=1 lines=P:800/1100:10 approvals=New approval@800/1100:10:3000', 'case 3 re-approved at $11');
  sqlAdmin(`UPDATE public.products SET current_cost = 10 WHERE id = '${P}';`);

  // 4. The price is raised to cover cost while the window is open: saves with no approval.
  sqlAdmin(`UPDATE public.products SET tier1_price = 12 WHERE id = '${P}';`);
  saved(attempt(tP, `Matching a competitor [shown:${d1.shown}]`, null), 'inv=1 lines=P:1200/1000:10 approvals=-', 'case 4 price raised: no approval');
  sqlAdmin(`UPDATE public.products SET tier1_price = 8 WHERE id = '${P}';`);

  // 5. Mixed: a $0 quoted line and a below-cost line. Three windows; every line logged with the third reason.
  const tM = ticket(G, [Z, P], [Z]);
  const w1 = refused(attempt(tM, null, null), 'BELOW_COST_REASON_REQUIRED', 'case 5 window 1');
  assert.equal(w1.zero_lines.length, 1);
  assert.equal(w1.shown, undefined);
  const zl = zeroOf(w1);
  const w2 = refused(attempt(tM, 'Free sample', zl), 'BELOW_COST_REASON_REQUIRED', 'case 5 window 2');
  assert.equal(w2.line_count, 1);
  assert.equal(w2.lines[0].product_id, P);
  const w3 = refused(attempt(tM, `Second [shown:${w2.shown}]`, zl), 'BELOW_COST_REASON_REQUIRED', 'case 5 window 3');
  assert.equal(w3.line_count, 2);
  assert.notEqual(w3.shown, w2.shown);
  saved(attempt(tM, `Both approved [shown:${w3.shown}]`, zl),
    'inv=1 lines=Z:0/1000:10 P:800/1000:10 approvals=Both approved@0/1000:10:10000 Both approved@800/1000:10:2000', 'case 5 mixed, third window');
  // ...the window-2 approval sent with the stale [] list (an old tab) is refused while the $0 line still exists.
  refused(attempt(tM, `Second [shown:${w2.shown}]`, []), 'BELOW_COST_APPROVAL_STALE', 'case 5 old tab sends []');
  // ...and a remembered $0 list after the $0 product stops being quoted (quote cancelled, job unlinked) is refused, even with a matching marker.
  sqlAdmin(`UPDATE public.quotes SET status = 'cancelled' WHERE id = (SELECT j.quote_id FROM public.jobs j JOIN public.blend_tickets b ON b.job_id = j.id WHERE b.id = '${tM}');
    UPDATE public.jobs SET quote_section_id = NULL, quote_id = NULL WHERE id = (SELECT job_id FROM public.blend_tickets WHERE id = '${tM}');`);
  refused(attempt(tM, `Second [shown:${w2.shown}]`, zl), 'BELOW_COST_APPROVAL_STALE', 'case 10 remembered $0 list gone stale');
  console.log('[after] case 5: three windows, then both lines logged with the third reason; [] with a $0 line present, and a remembered $0 list once the $0 is gone, are STALE');

  // 6. Two growers share the field; each grower's share is below cost: one list, both invoices, one approval per line.
  const tF = ticket(F, [P]);
  const d6 = refused(attempt(tF, null, null), 'BELOW_COST_REASON_REQUIRED', 'case 6 first click');
  assert.equal(d6.line_count, 2);
  saved(attempt(tF, `Split approved [shown:${d6.shown}]`, null),
    'inv=2 lines=P:800/1000:6 P:800/1000:4 approvals=Split approved@800/1000:4:800 Split approved@800/1000:6:1200', 'case 6 two growers');

  // 7. A spray fee below its cost is listed and approvable.
  const tFee = ticket(G, [Q], [], true);
  const d7 = refused(attempt(tFee, null, null), 'BELOW_COST_REASON_REQUIRED', 'case 7 fee');
  assert.equal(d7.line_count, 1);
  assert.equal(d7.lines[0].product_id, null);
  saved(attempt(tFee, `Fee promo [shown:${d7.shown}]`, null), 'inv=1 lines=Q:1200/1000:10 fee:500/7000:10 approvals=Fee promo@5000/7000:1:2000', 'case 7 fee approved');

  // 8. Everything at or above cost: bills on the first click, no approval.
  saved(attempt(ticket(G, [Q]), null, null), 'inv=1 lines=Q:1200/1000:10 approvals=-', 'case 8 above cost');
  // Exactly at cost (Sol r3 LOW): $10 against $10 is not below cost.
  sqlAdmin(`UPDATE public.products SET tier1_price = 10 WHERE id = '${Q}';`);
  saved(attempt(ticket(G, [Q]), null, null), 'inv=1 lines=Q:1000/1000:10 approvals=-', 'case 8 exactly at cost');
  sqlAdmin(`UPDATE public.products SET tier1_price = 12 WHERE id = '${Q}';`);

  // 9. $0 only: one window, saved as today with the unmarked reason; a marker alone is no reason.
  const t9 = ticket(G, [Z], [Z]);
  const d9 = refused(attempt(t9, null, null), 'BELOW_COST_REASON_REQUIRED', 'case 9 first click');
  saved(attempt(t9, 'Free sample', zeroOf(d9)), 'inv=1 lines=Z:0/1000:10 approvals=Free sample@0/1000:10:10000', 'case 9 $0 only');
  refused(attempt(t9, `[shown:${'a'.repeat(32)}]`, zeroOf(d9)), 'BELOW_COST_REASON_REQUIRED', 'case 9 marker alone');
  refused(attempt(t9, ` \t[shown:${'a'.repeat(32)}]\n`, zeroOf(d9)), 'BELOW_COST_REASON_REQUIRED', 'case 9 marker in whitespace');

  // 10. No $0 line: the shapes that are refused STALE, and the ones that pass.
  for (const [reason, list, what] of [
    ['Unmarked', null, 'unmarked reason'],
    [`[shown:${d1.shown}]`, null, 'marker alone'],
    [` \t[shown:${d1.shown}]\n`, null, 'marker in whitespace'],
    [`Ok [shown:${d1.shown}]`, [{}], 'non-empty list'],
    [`Ok [shown:${d1.shown}]`, "'{}'::jsonb", 'object list'],
    [`Ok [shown:${d1.shown}]`, "'null'::jsonb", 'JSON null list'],
  ]) {
    refused(attempt(tP, reason, list), 'BELOW_COST_APPROVAL_STALE', `case 10 ${what}`);
  }
  refused(attempt(tP, ' \t\n', null), 'BELOW_COST_REASON_REQUIRED', 'case 10 whitespace only = a first click');
  refused(attempt(tP, null, []), 'BELOW_COST_REASON_REQUIRED', 'case 10 no reason and [] = a first click');
  console.log('[after] case 10: unmarked, marker-only and non-empty / non-array lists are STALE; blank reasons and [] are a first click');

  // 10b. One product, two growers: A's share is quoted $0 (job quote), B's lists $8 against $10. The unmarked $0
  // approval logs A's line at once and never approves B's, which is listed.
  const tY = ticket(F, [Y], [Y]);
  const dY = refused(attempt(tY, null, null), 'BELOW_COST_REASON_REQUIRED', 'case 10b first click');
  const dY2 = refused(attempt(tY, 'Free for A', zeroOf(dY)), 'BELOW_COST_REASON_REQUIRED', 'case 10b $0 approval');
  assert.equal(dY2.line_count, 1);
  assert.equal(dY2.lines[0].unit_price_cents, 800);
  console.log('[after] case 10b: the $0 approval does not cover the same product billed below cost to the other grower');

  // 11. Reverse: restores the pinned old body (the bug returns); a second reverse stops at its preflight.
  stageText('reverse.sql', lf(path.join(ROOT, 'scripts', 'smoke', 'blend-invoice-below-cost-lines-approvable-reverse.sql')));
  const rev = apply('reverse.sql');
  assert.equal(rev.status, 0, rev.output);
  assert.equal(md5Of(BLEND), OLD_BLEND);
  assert.equal(meta(BLEND), blendMeta);
  refused(attempt(tP, null, null), 'BELOW_COST_CONTEXT_REQUIRED', 'reversed');
  const rev2 = apply('reverse.sql');
  assert.notEqual(rev2.status, 0);
  assert.match(rev2.output, /BLEND_BELOW_COST_APPROVABLE_REVERSE_PREFLIGHT/);
  console.log('[reverse] the old body is back (refused with no operation again); grants unchanged; a second reverse stops');
  console.log('BLEND_BELOW_COST_APPROVABLE_PROOF_PASS');
}

try { main(); }
finally { if (!KEEP) docker(['rm', '-f', NAME], { allowFailure: true }); }
