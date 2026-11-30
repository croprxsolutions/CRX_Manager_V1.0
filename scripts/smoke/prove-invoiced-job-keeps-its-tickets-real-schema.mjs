#!/usr/bin/env node
/**
 * Real-schema proof for 20270409190000_invoiced_job_keeps_its_tickets.sql (contract
 * docs/plans/2026-11-29-invoiced-job-keeps-its-tickets-CONTRACT.md). Harness copied from
 * prove-blend-invoice-kept-epa-real-schema.mjs.
 *
 * Builds the checked-in production schema baseline in a network-disabled Supabase PostgreSQL 17 container, replays
 * every post-baseline migration before the candidate, shows the double bill BEFORE (unlink a ticket from an invoiced
 * job through save_blend_ticket, then bill it through create_invoice_from_blend_ticket), applies the candidate, then
 * proves every contract case as the signed-in admin (and a sales rep), each case rolled back, plus two lock races.
 *
 * Run: node scripts/smoke/prove-invoiced-job-keeps-its-tickets-real-schema.mjs   (needs Docker)
 * Prints INVOICED_JOB_KEEPS_TICKETS_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Always a disposable container this run creates (no reuse of another container or database: Sol r1).
const NAME = `crx-invoiced-job-link-${process.pid}-${Date.now().toString(36)}`;
const DB = 'postgres';
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270409190000_invoiced_job_keeps_its_tickets.sql');
const FOLLOW_UPS = [];
const LATER_READ_ONLY = new Set(['20270410150000_job_ticket_stock_count_once.sql']); // #2679's Undo Filing only calls _job_has_live_invoice_20270317 (never re-creates it or the trigger).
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
const TOUCHED = /(_job_has_live_invoice_20270317|blend_ticket_invoiced_job_link_20270317)/i; // the trigger's own name too (Sol A1 LOW)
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

const id = (s) => `b1e7d000-2026-4000-8000-${String(s).padStart(12, '0')}`;
const ADMIN = id('a1'), REP = id('a2'), A = id('c1'), G = id('f1'), P = id('d1');
const HELPER = 'public._job_has_live_invoice_20270317(uuid)';
const TRIG_FN = 'public._blend_ticket_invoiced_job_link_20270317()';
const LOCKED = 'BLEND_TICKET_INVOICED_JOB_LINK_LOCKED';

function seed() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${ADMIN}', 'invoiced-job-admin@example.invalid', '{"full_name":"[PROVER] IJ Admin","role":"admin"}'::jsonb),
    ('${REP}', 'invoiced-job-rep@example.invalid', '{"full_name":"[PROVER] IJ Rep","role":"sales_rep"}'::jsonb);`);
  raw(`UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${ADMIN}';
    UPDATE public.profiles SET role = 'sales_rep', is_active = true WHERE id = '${REP}';
    DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (id, unit, factor_oz, unit_type, notes) VALUES ${LIVE_UNIT_ROWS};
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${A}', '[PROVER] IJ Farm A', 1, true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup) VALUES
      ('${P}', '[PROVER] IJ chem', 'IJ-1', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 30, 50, 50, 50, true, false);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES ('${G}', '${A}', '[PROVER] IJ field', 100, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary, price_override_cents) VALUES ('${G}', '${A}', 100, true, NULL);`);
  // Test-only helpers (prover database only). Fixtures are written with triggers off; every action under test goes
  // through the app's own RPC as the signed-in caller (kx.try runs as the caller and returns the error code or ok).
  psql(`CREATE SCHEMA kx AUTHORIZATION supabase_admin;
    CREATE FUNCTION kx.job() RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET session_replication_role = replica AS $f$
    DECLARE v_j uuid := gen_random_uuid();
    BEGIN
      INSERT INTO jobs (id, job_number, customer_id, status, job_date, total_acres, total_cost_cents, total_price_cents)
      VALUES (v_j, 'IJ-' || left(v_j::text, 8), '${A}', 'completed', (now() AT TIME ZONE 'America/Chicago')::date, 10, 0, 0);
      INSERT INTO job_fields (job_id, field_id, acres_to_treat) VALUES (v_j, '${G}', 10);
      INSERT INTO job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents)
      VALUES (v_j, '${P}', 10, 'Gal', 1, 'Gal', 5000, 3000);
      RETURN v_j;
    END $f$;
    CREATE FUNCTION kx.ticket(p_job uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET session_replication_role = replica AS $f$
    DECLARE v_t uuid;
    BEGIN
      INSERT INTO blend_tickets (ticket_number, uploaded_by, customer_id, status, review_status, payment_status, order_link_status,
          season, total_acres, source, job_id)
      VALUES ('IJ-BT-' || left(gen_random_uuid()::text, 8), '${ADMIN}', '${A}', 'completed', 'approved', 'unbilled', 'unlinked',
              public.current_season(), 10, 'manual', p_job) RETURNING id INTO v_t;
      INSERT INTO blend_ticket_fields (blend_ticket_id, field_id, customer_id, actual_acres) VALUES (v_t, '${G}', '${A}', 10);
      INSERT INTO blend_ticket_products (blend_ticket_id, product_id, product_name, quantity, unit, rate_per_acre, rate_per_acre_unit, sequence_order)
      VALUES (v_t, '${P}', '[PROVER] IJ blend line', 10, 'Gal', 1, 'gal/ac', 1);
      RETURN v_t;
    END $f$;
    -- The ticket screen's Save (BlendTicketDetail.tsx): the loaded version, the customer, the chosen job, every line.
    CREATE FUNCTION kx.save_sql(p_ticket uuid, p_job uuid, p_actor uuid) RETURNS text
    LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT format('SELECT public.save_blend_ticket(%L::uuid, %L::jsonb, %L::jsonb, %L::uuid, %L)', t.id,
        jsonb_build_object('_expected_updated_at', t.updated_at, 'customer_id', t.customer_id, 'job_id', p_job, 'notes', 'saved'),
        (SELECT jsonb_agg(jsonb_build_object('id', b.id, 'product_id', b.product_id, 'product_name', b.product_name, 'quantity', b.quantity,
            'unit', b.unit, 'lot_number', b.lot_number, 'rate_per_acre', b.rate_per_acre, 'rate_per_acre_unit', b.rate_per_acre_unit,
            'sequence_order', b.sequence_order) ORDER BY b.sequence_order) FROM blend_ticket_products b WHERE b.blend_ticket_id = t.id),
        p_actor, 'ij-' || gen_random_uuid())
      FROM blend_tickets t WHERE t.id = p_ticket $f$;
    CREATE FUNCTION kx.try(q text) RETURNS text LANGUAGE plpgsql AS $f$
    BEGIN EXECUTE q; RETURN 'ok';
    EXCEPTION WHEN OTHERS THEN RETURN split_part(SQLERRM, ':', 1);
    END $f$;
    CREATE FUNCTION kx.inv_rows(p_job uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT count(*) FILTER (WHERE job_id = p_job)::text || '+' || count(*) FILTER (WHERE id = (SELECT invoice_id FROM jobs WHERE id = p_job))::text FROM invoices $f$;
    CREATE FUNCTION kx.rows(q text) RETURNS text LANGUAGE plpgsql AS $f$
    DECLARE n bigint;
    BEGIN EXECUTE q; GET DIAGNOSTICS n = ROW_COUNT; RETURN n::text || ' rows';
    EXCEPTION WHEN OTHERS THEN RETURN split_part(SQLERRM, ':', 1);
    END $f$;
    CREATE FUNCTION kx.job_of(p_ticket uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT job_id FROM blend_tickets WHERE id = p_ticket $f$;
    -- An invoice only the job's own pointer names (no invoices.job_id backlink).
    CREATE FUNCTION kx.pointer(p_job uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
      SET search_path = public, pg_temp SET session_replication_role = replica AS $f$
    DECLARE v_i uuid := gen_random_uuid();
    BEGIN
      INSERT INTO invoices (id, invoice_number, customer_id, status, invoice_type, invoice_date, total_amount_cents)
      VALUES (v_i, 'IJ-PTR-' || left(v_i::text, 8), '${A}', 'draft', 'field_application', (now() AT TIME ZONE 'America/Chicago')::date, 5000);
      UPDATE jobs SET invoice_id = v_i WHERE id = p_job;
    END $f$;
    -- Billing corrects an invoice: every invoice of the job (or of the ticket) gets the status, or is soft-deleted.
    CREATE FUNCTION kx.settle(p_job uuid, p_ticket uuid, p_how text) RETURNS void LANGUAGE sql SECURITY DEFINER
      SET search_path = public, pg_temp SET session_replication_role = replica AS $f$
      UPDATE invoices SET status = CASE WHEN p_how = 'deleted' THEN status ELSE p_how END,
                          deleted_at = CASE WHEN p_how = 'deleted' THEN now() END,
                          posted_at = CASE WHEN p_how = 'voided' THEN coalesce(posted_at, now()) ELSE posted_at END
       WHERE job_id = p_job OR blend_ticket_id = p_ticket $f$;
    CREATE FUNCTION kx.delete_ticket(p_ticket uuid) RETURNS void LANGUAGE sql SECURITY DEFINER
      SET search_path = public, pg_temp SET session_replication_role = replica AS $f$
      UPDATE blend_tickets SET deleted_at = now() WHERE id = p_ticket $f$;
    -- A ticket inserted already linked to p_job, with triggers on.
    CREATE FUNCTION kx.insert_on(p_job uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
    BEGIN
      INSERT INTO blend_tickets (ticket_number, uploaded_by, customer_id, status, review_status, payment_status, order_link_status,
          season, total_acres, source, job_id)
      VALUES ('IJ-INS-' || left(gen_random_uuid()::text, 8), '${ADMIN}', '${A}', 'completed', 'unreviewed', 'unbilled', 'unlinked',
              public.current_season(), 10, 'manual', p_job);
      RETURN 'ok';
    EXCEPTION WHEN OTHERS THEN RETURN split_part(SQLERRM, ':', 1);
    END $f$;
    GRANT USAGE ON SCHEMA kx TO authenticated;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA kx TO authenticated;`, { user: 'supabase_admin' });
}

const as = (uid) => `SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);\nSET LOCAL ROLE authenticated;\n`;
const key = `'ij-' || gen_random_uuid()`;
// Fixtures: jobs J and K (completed, customer A), tickets a and b on J, ticket u on no job.
const FIX = `CREATE TEMP TABLE v AS SELECT kx.job() AS j, kx.job() AS k;
CREATE TEMP TABLE t AS SELECT kx.ticket((SELECT j FROM v)) AS a, kx.ticket((SELECT j FROM v)) AS b, kx.ticket(NULL) AS u;\n`;
const S = {
  jobinv: `kx.try(format('SELECT public.transfer_job_to_invoice(%L, %L, %L)', (SELECT j FROM v), '${ADMIN}', ${key}))`,
  bill: (tk) => `kx.try(format('SELECT public.create_invoice_from_blend_ticket(%L, %L, %L, NULL, NULL)', (SELECT ${tk} FROM t), '${ADMIN}', ${key}))`,
  save: (tk, job, actor = ADMIN) => `kx.try(kx.save_sql((SELECT ${tk} FROM t), ${job === null ? 'NULL' : `(SELECT ${job} FROM v)`}, '${actor}'))`,
  where: (tk) => `CASE kx.job_of((SELECT ${tk} FROM t)) WHEN (SELECT j FROM v) THEN 'J' WHEN (SELECT k FROM v) THEN 'K' ELSE 'none' END`,
};
const settle = (job, tk, how) => `kx.try(format('SELECT kx.settle(%L, %L, %L)', ${job ? '(SELECT j FROM v)' : 'NULL'}, ${tk ? `(SELECT ${tk} FROM t)` : 'NULL'}, '${how}'))`;
// The signed-in admin edits job J's invoice directly (the only door a revival could use); prints rows changed or the refusal.
const revive = (set) => `kx.rows(format('UPDATE public.invoices SET ${set.replace(/'/g, "''")} WHERE job_id = %L', (SELECT j FROM v)))`;
// One rolled-back case: the steps run in order, each printing "name=result".
function steps(list, uid = ADMIN, prefix = 'BEGIN;') {
  const sql = `${prefix}\n${as(uid)}\n${FIX}${list.map(([n, e]) => `SELECT '${n}=' || ${e};`).join('\n')}\nROLLBACK;\n`;
  const r = docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: sql });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  return r.stdout.trim().split(/\r?\n/).filter((x) => x.includes('=')).join(' ');
}
const HOLE = [['jobinv', S.jobinv], ['unlink', S.save('a', null)], ['bill', S.bill('a')]];
const CASES = {
  jobInvoice: [['jobinv', S.jobinv], ['unlink', S.save('a', null)], ['move', S.save('a', 'k')], ['a', S.where('a')],
    ['bill', S.bill('a')], ['sameJobSave', S.save('a', 'j')]],
  pointerOnly: [['ptr', "kx.try(format('SELECT kx.pointer(%L)', (SELECT j FROM v)))"], ['unlink', S.save('a', null)], ['a', S.where('a')]],
  sibling: [['billB', S.bill('b')], ['unlink', S.save('a', null)], ['delB', "kx.try(format('SELECT kx.delete_ticket(%L)', (SELECT b FROM t)))"],
    ['unlinkAfterDelete', S.save('a', null)], ['a', S.where('a')]],
  voided: [['jobinv', S.jobinv], ['void', settle(true, null, 'voided')], ['unlink', S.save('a', null)], ['a', S.where('a')]],
  cancelled: [['jobinv', S.jobinv], ['cancel', settle(true, null, 'cancelled')], ['move', S.save('a', 'k')], ['a', S.where('a')]],
  deleted: [['jobinv', S.jobinv], ['delete', settle(true, null, 'deleted')], ['unlink', S.save('a', null)], ['a', S.where('a')]],
  siblingVoided: [['billB', S.bill('b')], ['void', settle(false, 'b', 'voided')], ['unlink', S.save('a', null)]],
  // Luna A1 (refuted): a dead invoice can't come back to life, so a ticket moved after the void stays safe. App users
  // lost UPDATE on invoices (20260719093000): the edit is refused even on a live invoice the admin can see (seen/control),
  // and no governed RPC revives a voided, cancelled or deleted one. kx.rows prints the rows changed or the refusal.
  revive: [['jobinv', S.jobinv], ['seen', "(SELECT count(*)::text FROM public.invoices WHERE job_id = (SELECT j FROM v)) || '/' || kx.inv_rows((SELECT j FROM v))"], ['control', revive('status = status')], ['void', settle(true, null, 'voided')], ['move', S.save('a', 'k')],
    ['toDraft', revive("status = 'draft', posted_at = NULL")], ['toPosted', revive("status = 'posted'")], ['bill', S.bill('a')]],
  reviveDeleted: [['jobinv', S.jobinv], ['delete', settle(true, null, 'deleted')], ['move', S.save('a', 'k')],
    ['undelete', revive('deleted_at = NULL')]],
  noInvoice: [['unlink', S.save('a', null)], ['move', S.save('b', 'k')], ['a', S.where('a')], ['b', S.where('b')]],
  // Joining an invoiced job is allowed (Mason 2026-11-30, Sol A1): once on it, the ticket can't bill or leave (Sol's own scenario).
  join: [['jobinv', S.jobinv], ['joinJ', S.save('u', 'j')], ['u', S.where('u')], ['billU', S.bill('u')], ['leave', S.save('u', 'k')],
    ['u2', S.where('u')], ['insertOnJ', 'kx.insert_on((SELECT j FROM v))']],
};
const EXPECT = {
  jobInvoice: `jobinv=ok unlink=${LOCKED} move=${LOCKED} a=J bill=JOB_ALREADY_INVOICED sameJobSave=ok`,
  pointerOnly: `ptr=ok unlink=${LOCKED} a=J`,
  sibling: `billB=ok unlink=${LOCKED} delB=ok unlinkAfterDelete=${LOCKED} a=J`,
  voided: 'jobinv=ok void=ok unlink=ok a=none',
  cancelled: 'jobinv=ok cancel=ok move=ok a=K',
  deleted: 'jobinv=ok delete=ok unlink=ok a=none',
  siblingVoided: 'billB=ok void=ok unlink=ok',
  revive: 'jobinv=ok seen=1/1+1 control=permission denied for table invoices void=ok move=ok toDraft=permission denied for table invoices toPosted=permission denied for table invoices bill=ok',
  reviveDeleted: 'jobinv=ok delete=ok move=ok undelete=permission denied for table invoices',
  noInvoice: 'unlink=ok move=ok a=none b=K',
  join: `jobinv=ok joinJ=ok u=J billU=JOB_ALREADY_INVOICED leave=${LOCKED} u2=J insertOnJ=ok`,
};

// A second psql session kept open, for the lock races; killed at exit if a race fails (Sol A1 LOW).
const SESSIONS = [];
function session() {
  const p = spawn('docker', [...psqlArgs(), '-A', '-t'], { cwd: ROOT });
  SESSIONS.push(p);
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  const done = new Promise((resolve) => p.on('close', (status) => resolve({ status, out })));
  return { send: (s) => p.stdin.write(s), end: () => p.stdin.end(), done, out: () => out };
}
async function until(check, what) {
  for (let i = 0; i < 300; i += 1) { if (check()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`timed out waiting for ${what}`);
}
// The office bills job J (holding its row) while the admin saves ticket a off J; the bill then commits or rolls back.
async function race(outcome) {
  const j = scalar('SELECT kx.job();');
  const a = scalar(`SELECT kx.ticket('${j}');`);
  const billing = session();
  billing.send(`BEGIN;\n${as(ADMIN)}SELECT 'billed=' || (public.transfer_job_to_invoice('${j}', '${ADMIN}', ${key}) IS NOT NULL);\n`);
  await until(() => billing.out().includes('billed=true'), `the job invoice to hold the job (${billing.out()})`);
  const saver = session();
  saver.send(`BEGIN;\n${as(ADMIN)}SELECT 'save=' || kx.try(kx.save_sql('${a}', NULL, '${ADMIN}'));\nCOMMIT;\n`);
  saver.end();
  await until(() => scalar(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%kx.save_sql%' AND pid <> pg_backend_pid();`) === '1',
    `the save to queue on the job row (${saver.out()})`);
  billing.send(`${outcome === 'commit' ? 'COMMIT' : 'ROLLBACK'};\n`); billing.end();
  const [b, s] = await Promise.all([billing.done, saver.done]);
  assert.equal(b.status, 0, b.out); assert.equal(s.status, 0, s.out);
  const save = /save=(\S+)/.exec(s.out)?.[1];
  const stored = scalar(`SELECT CASE kx.job_of('${a}') WHEN '${j}' THEN 'J' ELSE 'none' END;`);
  return `save=${save} a=${stored}`;
}

async function main() {
  buildContainer();
  seed();
  const before = steps(HOLE);
  console.log(`[before] job invoiced, ticket unlinked, then billed: ${before}`);
  assert.equal(before, 'jobinv=ok unlink=ok bill=ok', 'BEFORE: the same spray bills twice (the hole)');

  stageText('candidate.sql', lf(CANDIDATE));
  const first = apply('candidate.sql');
  assert.equal(first.status, 0, first.output);
  const second = apply('candidate.sql');
  assert.notEqual(second.status, 0);
  assert.match(second.output, /INVOICED_JOB_LINK_PREFLIGHT: this migration already ran/);
  console.log('[apply] candidate committed; a second apply stops at its preflight');
  for (const sig of [HELPER, TRIG_FN]) {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      assert.equal(scalar(`SELECT has_function_privilege('${role}', '${sig}', 'EXECUTE');`), 'f', `${role} must not execute ${sig}`);
    }
    assert.equal(scalar(`SELECT concat_ws('|', prosecdef, proowner::regrole, proconfig::text) FROM pg_proc WHERE oid = '${sig}'::regprocedure;`),
      't|postgres|{"search_path=public, pg_temp"}', `${sig} owner and settings`);
  }
  assert.equal(scalar(`SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.blend_tickets'::regclass AND tgenabled = 'O'
    AND tgname IN ('blend_ticket_invoiced_job_link_20270317', 'blend_ticket_billed_keeps_job_20270129');`), '2', 'both job-link triggers enabled');
  console.log('[grants] helper and trigger function: postgres-owned, SECURITY DEFINER, fixed search_path, no API role may execute; both triggers enabled');

  const after = steps(HOLE);
  console.log(`[after] the same hole: ${after}`);
  assert.equal(after, `jobinv=ok unlink=${LOCKED} bill=JOB_ALREADY_INVOICED`);
  for (const [k, list] of Object.entries(CASES)) {
    const got = steps(list);
    console.log(`[after] ${k}: ${got}`);
    assert.equal(got, EXPECT[k], k);
  }
  // The admin bills the sibling, then the same transaction switches to the rep for the save.
  const toRep = `(SELECT 'ok' FROM (SELECT set_config('request.jwt.claims', '{"sub":"${REP}","role":"authenticated"}', true)) s)`;
  const rep = steps([['billB', S.bill('b')], ['asRep', toRep], ['repUnlink', S.save('a', null, REP)], ['a', S.where('a')]]);
  console.log(`[after] sales rep, sibling invoiced: ${rep}`);
  assert.equal(rep, `billB=ok asRep=ok repUnlink=${LOCKED} a=J`);
  const rr = steps([['unlink', S.save('a', null)]], ADMIN, 'BEGIN ISOLATION LEVEL REPEATABLE READ;');
  console.log(`[after] repeatable read: ${rr}`);
  assert.equal(rr, 'unlink=BLEND_TICKET_JOB_LINK_NEEDS_READ_COMMITTED');

  const r1 = await race('commit');
  console.log(`[race] save queued behind a job invoice that commits: ${r1}`);
  assert.equal(r1, `save=${LOCKED} a=J`);
  const r2 = await race('rollback');
  console.log(`[race] save queued behind a job invoice that rolls back: ${r2}`);
  assert.equal(r2, 'save=ok a=none');
  console.log('INVOICED_JOB_KEEPS_TICKETS_PROOF_PASS');
}

try { await main(); }
finally {
  for (const p of SESSIONS) if (p.exitCode === null) p.kill();
  if (!KEEP) docker(['rm', '-f', NAME], { allowFailure: true });
}
