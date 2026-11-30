#!/usr/bin/env node
/**
 * Real-schema proof for 20270330110000_below_cost_reason_off_order_notes (#2742, follow-up to #2617). A new direct order
 * and a bulk import take the admin's below-cost reason in p_below_cost_reason, bound to the list the prompt showed, and an
 * approval line never stays in the saved order notes. Products cost $10.00; lines one and two are below cost.
 * Before: no function takes p_below_cost_reason and an approved notes line (with its marker) is saved in the notes.
 * After: no reason is refused at COMMIT with the list; the marked argument saves with the notes as typed; a changed cost
 * is refused; an older screen's notes line still works and is removed from the notes; retries replay; bulk import the
 * same; a sales rep is refused with no cost; the credit-notice wrapper passes the reason through; owner, settings and
 * grants are unchanged; the deployed calls and the new ones work over real PostgREST. Then the reverse restores the three
 * old functions and the candidate re-applies.
 *
 * Run: node scripts/smoke/prove-below-cost-reason-off-order-notes-real-schema.mjs   (needs Docker)
 * Prints BELOW_COST_NOTES_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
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
const NAME = REUSE || `crx-bcn-${process.pid}-${Date.now().toString(36)}`;
const DB = process.env.CRX_PROVER_DB || 'postgres';
// Shell commands below name the database; only a bare name is accepted (Sol r1).
if (!/^[a-z0-9_]+$/.test(DB)) throw new Error('CRX_PROVER_DB must be a bare database name (a-z, 0-9, _)');
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270330110000_below_cost_reason_off_order_notes.sql');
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
// Also what the proof relies on: the below-cost checks, the reason helpers, retry keys and the approval log.
const TOUCHED = /(create_direct_order|bulk_import_order|_begin_below_cost_money_write|_below_cost_reason_from|_enforce_below_cost_line|_raise_below_cost_reason_list|crx_below_cost|below_cost_approvals|check_idempotency|_bind_replay_receipt|_replay_fingerprint)/i;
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
  for (const name of PARKED) { // skipped files only: every other earlier file is replayed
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
// As postgres, in the admin's name, inside a declared below-cost operation with no reason (the wrapper's settings).
function asAdminWrite(sql, operation = 'update_order_items') {
  return committed(`SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);
SELECT set_config('app.crx_below_cost_operation', '${operation}', true);
SELECT set_config('app.crx_below_cost_reason', '', true);
${sql}`);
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

const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'below-cost-reason-off-order-notes-reverse.sql');
const id = (s) => `b8b8b8b8-0000-4000-8000-${String(s).padStart(12, '0')}`;
const ADMIN = id('a1'), REP = id('a2'), C = id('c1'), P1 = id('d1'), P2 = id('d2'), P3 = id('d3');
const SHOWN = /^[0-9a-f]{32}$/;
const lit = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
const FUNCS = "('create_direct_order', 'create_direct_order_with_credit_notice', 'bulk_import_order')";
// Body md5 of each of the three functions, by name (one overload each).
const bodies = () => scalar(`SELECT string_agg(proname || '=' || md5(replace(prosrc, chr(13), '')), ',' ORDER BY proname) FROM pg_proc
  WHERE pronamespace = 'public'::regnamespace AND proname IN ${FUNCS};`);
// Owner, SECURITY DEFINER, settings and grants of the three, without the argument list (which this change extends).
const settings = () => scalar(`SELECT string_agg(proname || ':' || proowner::regrole || ':' || prosecdef || ':' || provolatile::text || ':' || proisstrict::text
    || ':' || coalesce(proconfig::text, '-') || ':' || coalesce(proacl::text, '-'), '|' ORDER BY proname)
  FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ${FUNCS};`);
const OLD_BODIES = 'bulk_import_order=5a081346f8d902fb2c54b5fb5ad0cd2a,create_direct_order=334f793153b61480da0da992daad37e1,create_direct_order_with_credit_notice=d25d23f21688183e10a7d080a118fec9';
const NEW_BODIES = process.env.CRX_BCN_NEW_BODIES || 'bulk_import_order=3cde1be620b3ae5b76a42cc930c7306e,create_direct_order=17b893b20a3c90c931e6d13a358338da,create_direct_order_with_credit_notice=c157da324c16dd8ab9555fd72145a1ee';

function seed() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${ADMIN}', 'bcn-admin@example.invalid', '{"full_name":"[PROVER] BCN Admin","role":"admin"}'::jsonb),
    ('${REP}', 'bcn-rep@example.invalid', '{"full_name":"[PROVER] BCN Rep","role":"sales_rep"}'::jsonb);`);
  raw(`UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${ADMIN}';
    UPDATE public.profiles SET role = 'sales_rep', is_active = true WHERE id = '${REP}';
    DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (id, unit, factor_oz, unit_type, notes) VALUES ${LIVE_UNIT_ROWS};
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active, assigned_sales_rep) VALUES ('${C}', '[PROVER] BCN Farm', 1, true, '${REP}');
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active) VALUES
      ('${P1}', '[PROVER] BCN one', 'BCN-1', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 10, 30, 30, 30, true),
      ('${P2}', '[PROVER] BCN two', 'BCN-2', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 10, 30, 30, 30, true),
      ('${P3}', '[PROVER] BCN three', 'BCN-3', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 10, 30, 30, 30, true);`);
  console.log('[prover] committed test rows: an admin, a sales rep (assigned to the farm), products one/two/three at $10.00 cost');
}
// Lines one (2 @ $8.00) and two (3 @ $9.50) are below the $10.00 cost; three ($12.00) is not.
const ITEMS = [
  { product_id: P1, product_name: '[PROVER] BCN one', quantity: 2, price_per_unit: 8, unit_cost: 10, unit_size: null },
  { product_id: P2, product_name: '[PROVER] BCN two', quantity: 3, price_per_unit: 9.5, unit_cost: 10, unit_size: null },
  { product_id: P3, product_name: '[PROVER] BCN three', quantity: 1, price_per_unit: 12, unit_cost: 10, unit_size: null },
];
const BULK_ITEMS = ITEMS.map(({ product_id, product_name, quantity, price_per_unit }, i) => ({ product_id, product_name, total_units_needed: quantity, price_per_unit, sort_order: i + 1 }));
// Named arguments, as the screens send them; `reason` adds p_below_cost_reason (the new argument).
const named = (args) => Object.entries(args).filter(([, v]) => v !== undefined)
  .map(([k, v]) => `${k} => ${k === 'p_items' ? `${lit(JSON.stringify(v))}::jsonb` : lit(v)}`).join(', ');
const orderArgs = (uid, tag, notes = null, reason) => ({
  p_customer_id: C, p_order_date: '2026-11-29', p_order_name: `[PROVER] BCN ${tag}`, p_notes: notes,
  p_items: ITEMS, p_performed_by: uid, p_idempotency_key: `bcn-${tag}`, p_below_cost_reason: reason,
});
const orderSql = (a, fn = 'create_direct_order') => `SELECT public.${fn}(${named(a)});`;
const bulkArgs = (tag, notes = null, reason, items = BULK_ITEMS) => ({
  p_order_number: `[PROVER] BCN ${tag}`, p_customer_id: C, p_status: 'confirmed', p_total_price: 0, p_total_cost: 0,
  p_total_profit: 0, p_total_margin_pct: 0, p_order_date: '2026-11-29', p_items: items, p_notes: notes,
  p_idempotency_key: `bcn-${tag}`, p_below_cost_reason: reason,
});
const bulkSql = (a) => `SELECT public.bulk_import_order(${named(a)});`;
const where = (tag) => `(order_name = '[PROVER] BCN ${tag}' OR order_number = '[PROVER] BCN ${tag}')`;
const orders = (tag) => scalar(`SELECT count(*) FROM public.orders WHERE ${where(tag)};`);
const notesOf = (tag) => scalar(`SELECT coalesce(string_agg(coalesce(replace(replace(notes, chr(13), '\\r'), chr(10), '\\n'), '<null>'), ';'), '-') FROM public.orders WHERE ${where(tag)};`);
const reasons = (tag) => scalar(`SELECT COALESCE(string_agg(a.reason, ',' ORDER BY a.reason), '-') FROM public.below_cost_approvals a
  WHERE a.entity_id IN (SELECT id FROM public.orders WHERE ${where(tag)});`);
const resultOf = (r) => { const lines = r.output.split(/\r?\n/); return lines[lines.findIndex((l) => l === 'STATEMENTS_DONE') - 1]; };
const ok = (r, label) => { assert.equal(r.status, 0, `${label}:\n${r.output}`); return r; };
const withCost = (cost, fn) => { raw(`UPDATE public.products SET current_cost = ${cost} WHERE id = '${P1}';`); try { return fn(); } finally { raw(`UPDATE public.products SET current_cost = 10 WHERE id = '${P1}';`); } };
const marked = (reason, shown) => `${reason} [shown:${shown}]`;
const NOTE_LINE = (r) => `Deliver Monday\nBelow-cost approved: ${r}`;

async function main() {
  if (REUSE) {
    assert.match(REUSE, /^crx-[a-z0-9-]+$/, 'CRX_PROVER_REUSE must name a kept prover container (crx-...)');
    assert.equal(docker(['inspect', '-f', '{{.HostConfig.NetworkMode}}', REUSE]).stdout.trim(), 'none', 'CRX_PROVER_REUSE must be a network-less prover container');
    assert.match(DB, /^bcn_run_[a-z0-9_]+$/, 'CRX_PROVER_REUSE needs CRX_PROVER_DB naming a fresh copy called bcn_run_<n>');
  } else buildContainer();
  assert.equal(bodies(), OLD_BODIES, 'the replayed functions are not the bodies the candidate expects (staging, 2026-11-29)');
  assert.equal(scalar(`SELECT count(*) FROM auth.users WHERE id = '${ADMIN}';`), '0', 'this database was already used by a proof run: make a fresh copy');
  const oldSettings = settings();
  seed();

  // BEFORE (fails on the old code): there is no p_below_cost_reason argument, and an approved reason is saved in the notes.
  const noArg = committed(orderSql(orderArgs(ADMIN, 'before', 'Deliver Monday', 'price match')), ADMIN);
  assert.notEqual(noArg.status, 0); assert.match(noArg.output, /function public\.create_direct_order\(.*\) does not exist/);
  const noBulkArg = committed(bulkSql(bulkArgs('before-bulk', null, 'price match')), ADMIN);
  assert.notEqual(noBulkArg.status, 0); assert.match(noBulkArg.output, /function public\.bulk_import_order\(.*\) does not exist/);
  const first = refusedAtCommit(committed(orderSql(orderArgs(ADMIN, 'before')), ADMIN));
  ok(committed(orderSql(orderArgs(ADMIN, 'before', NOTE_LINE(marked('price match', first.shown)))), ADMIN), 'before');
  assert.match(notesOf('before'), /Below-cost approved: price match \[shown:[0-9a-f]{32}\]/);
  ok(committed(bulkSql(bulkArgs('before-bulk', NOTE_LINE('bulk ok'))), ADMIN), 'before bulk');
  assert.match(notesOf('before-bulk'), /Below-cost approved: bulk ok/);
  console.log('[case 1, before] no function takes p_below_cost_reason (direct order or bulk); an approved save keeps "Below-cost approved: ... [shown:...]" in the saved notes');

  stageText('candidate.sql', lf(CANDIDATE));
  const applied = apply('candidate.sql');
  assert.equal(applied.status, 0, applied.output);
  assert.equal(bodies(), NEW_BODIES, `new bodies are ${bodies()}`);
  const second = apply('candidate.sql');
  assert.notEqual(second.status, 0); assert.match(second.output, /BELOW_COST_NOTES_PREFLIGHT/);
  // Case 11: owner, SECURITY DEFINER, volatility, search_path, grants and one overload each, as before.
  assert.equal(settings(), oldSettings, 'owner, settings and grants must not change');
  assert.equal(scalar(`SELECT string_agg(oid::regprocedure::text, '|' ORDER BY proname) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ${FUNCS};`),
    'bulk_import_order(text,uuid,text,numeric,numeric,numeric,numeric,date,jsonb,text,text,text)|create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)|create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text)');
  console.log(`[case 11] the candidate applies; owner, SECURITY DEFINER, search_path and grants unchanged (${oldSettings}); one overload each, one more text argument; a second apply stops at its preflight`);

  // Case 2: no reason: refused at COMMIT with the list and a fingerprint; nothing saved.
  const c2 = refusedAtCommit(committed(orderSql(orderArgs(ADMIN, 'c3', 'Deliver Monday')), ADMIN));
  assert.equal(c2.line_count, 2); assert.equal(c2.total_shortfall_cents, 550); assert.match(c2.shown, SHOWN);
  assert.equal(orders('c3'), '0');
  console.log(`[case 2] a below-cost direct order with no reason: refused at COMMIT (2 lines, $5.50 short, shown=${c2.shown}); nothing saved`);

  // Case 3: the marked reason in p_below_cost_reason saves; the approvals carry the reason; the notes are exactly as typed.
  const c3 = ok(committed(orderSql(orderArgs(ADMIN, 'c3', 'Deliver Monday', marked('price match', c2.shown))), ADMIN), 'case 3');
  assert.equal(orders('c3'), '1'); assert.equal(reasons('c3'), 'price match,price match'); assert.equal(notesOf('c3'), 'Deliver Monday');
  console.log('[case 3] the retry with p_below_cost_reason "price match [shown:...]" saves; 2 approvals with reason "price match"; notes are exactly "Deliver Monday"');

  // Case 4: the cost of "one" changes before the retry: refused at COMMIT, new list, new fingerprint; nothing saved.
  const c4 = refusedAtCommit(committed(orderSql(orderArgs(ADMIN, 'c4')), ADMIN));
  const c4r = withCost(11, () => refusedAtCommit(committed(orderSql(orderArgs(ADMIN, 'c4', 'Deliver Monday', marked('price match', c4.shown))), ADMIN)));
  assert.notEqual(c4r.shown, c4.shown); assert.equal(c4r.lines.find((l) => l.product_id === P1).locked_unit_cost_cents, 1100);
  assert.equal(orders('c4'), '0'); assert.equal(reasons('c4'), '-');
  console.log('[case 4] cost of "one" raised to $11.00 while the prompt was open: the retry is refused at COMMIT with the new list and a new shown; nothing saved');

  // Case 5: an older screen (reason only as a notes line, no new argument) saves as today, but the line is not saved.
  ok(committed(orderSql(orderArgs(ADMIN, 'c5', NOTE_LINE('old screen'))), ADMIN), 'case 5');
  assert.equal(reasons('c5'), 'old screen,old screen'); assert.equal(notesOf('c5'), 'Deliver Monday');
  ok(committed(orderSql(orderArgs(ADMIN, 'c5b', 'Below-cost approved: only line\r\nCall first\r\n')), ADMIN), 'case 5b');
  assert.equal(reasons('c5b'), 'only line,only line'); assert.equal(notesOf('c5b'), 'Call first');
  // The reason reader (20260812115237) reads only a line-start approval line; an indented one is not a reason, but it
  // is still never saved.
  ok(committed(orderSql({ ...orderArgs(ADMIN, 'c5e', 'Call first\n  Below-cost approved: indented'), p_items: ITEMS.slice(2) }), ADMIN), 'case 5e');
  assert.equal(notesOf('c5e'), 'Call first'); assert.equal(reasons('c5e'), '-');
  ok(committed(orderSql(orderArgs(ADMIN, 'c5c', 'Below-cost approved: nothing else')), ADMIN), 'case 5c');
  assert.equal(notesOf('c5c'), '<null>');
  ok(committed(orderSql({ ...orderArgs(ADMIN, 'c5d', 'Plain note, below-cost approved: is not a line start'), p_items: ITEMS.slice(2) }), ADMIN), 'case 5d');
  assert.equal(notesOf('c5d'), 'Plain note, below-cost approved: is not a line start');
  console.log('[case 5] older screen, reason as a notes line: saves, approvals "old screen"; saved notes "Deliver Monday" (line removed, also as the first line with CRLF, indented, or the only line -> empty); other notes saved as typed');

  // Case 6: a marked notes line (older screen with the marker) is still bound to the list, and no [shown:] is saved.
  const c6 = refusedAtCommit(committed(orderSql(orderArgs(ADMIN, 'c6')), ADMIN));
  withCost(11, () => refusedAtCommit(committed(orderSql(orderArgs(ADMIN, 'c6', NOTE_LINE(marked('noted', c6.shown)))), ADMIN)));
  assert.equal(orders('c6'), '0');
  ok(committed(orderSql(orderArgs(ADMIN, 'c6', NOTE_LINE(marked('noted', c6.shown)))), ADMIN), 'case 6');
  assert.equal(reasons('c6'), 'noted,noted'); assert.equal(notesOf('c6'), 'Deliver Monday');
  // Both: the argument wins, the notes line is removed.
  const both = refusedAtCommit(committed(orderSql(orderArgs(ADMIN, 'both')), ADMIN));
  ok(committed(orderSql(orderArgs(ADMIN, 'both', NOTE_LINE('from notes'), marked('from argument', both.shown))), ADMIN), 'both');
  assert.equal(reasons('both'), 'from argument,from argument'); assert.equal(notesOf('both'), 'Deliver Monday');
  console.log('[case 6] a marked notes line: refused when the cost changed, saves when unchanged; notes "Deliver Monday", no [shown:]; with both, the argument\'s reason is used and the notes line removed');

  // Case 7: replay. The same call again (reason again) and with another reason return the same order; no new approval.
  const again = ok(committed(orderSql(orderArgs(ADMIN, 'c3', 'Deliver Monday', marked('price match', c2.shown))), ADMIN), 'replay');
  const other = ok(committed(orderSql(orderArgs(ADMIN, 'c3', 'Deliver Monday', 'different reason')), ADMIN), 'replay, other reason');
  assert.equal(JSON.parse(resultOf(again)).order_id, JSON.parse(resultOf(c3)).order_id);
  assert.equal(JSON.parse(resultOf(other)).order_id, JSON.parse(resultOf(c3)).order_id);
  assert.equal(orders('c3'), '1'); assert.equal(reasons('c3'), 'price match,price match');
  const legacyAgain = ok(committed(orderSql(orderArgs(ADMIN, 'c5', NOTE_LINE('old screen'))), ADMIN), 'legacy replay');
  assert.equal(orders('c5'), '1'); assert.ok(JSON.parse(resultOf(legacyAgain)).order_id);
  const changed = committed(orderSql(orderArgs(ADMIN, 'c3', 'Deliver Tuesday', 'different reason')), ADMIN);
  assert.notEqual(changed.status, 0); assert.match(changed.output, /IDEMPOTENCY_INTENT_MISMATCH/);
  console.log('[case 7] same key: the same retry, and one with a different reason, return the same order id, no new approval; an older screen\'s retry replays too; changed notes under the same key are refused (IDEMPOTENCY_INTENT_MISMATCH)');

  // Case 8: bulk import, the same rules.
  const b8 = refusedAtCommit(committed(bulkSql(bulkArgs('bulk', 'Deliver Monday')), ADMIN));
  assert.equal(b8.operation, 'bulk_import_order'); assert.equal(b8.line_count, 2); assert.match(b8.shown, SHOWN);
  withCost(11, () => refusedAtCommit(committed(bulkSql(bulkArgs('bulk', 'Deliver Monday', marked('bulk deal', b8.shown))), ADMIN)));
  assert.equal(orders('bulk'), '0');
  ok(committed(bulkSql(bulkArgs('bulk', 'Deliver Monday', marked('bulk deal', b8.shown))), ADMIN), 'bulk');
  assert.equal(reasons('bulk'), 'bulk deal,bulk deal'); assert.equal(notesOf('bulk'), 'Deliver Monday');
  ok(committed(bulkSql(bulkArgs('bulk', 'Deliver Monday', marked('bulk deal', b8.shown))), ADMIN), 'bulk replay');
  assert.equal(orders('bulk'), '1'); assert.equal(reasons('bulk'), 'bulk deal,bulk deal');
  ok(committed(bulkSql(bulkArgs('bulk-old', NOTE_LINE('old bulk'))), ADMIN), 'bulk old screen');
  assert.equal(reasons('bulk-old'), 'old bulk,old bulk'); assert.equal(notesOf('bulk-old'), 'Deliver Monday');
  ok(committed(bulkSql(bulkArgs('bulk-old', NOTE_LINE('old bulk'))), ADMIN), 'bulk old screen replay');
  assert.equal(orders('bulk-old'), '1');
  console.log('[case 8] bulk import: no reason refused at COMMIT (2 lines, shown); a changed cost refused; the marked p_below_cost_reason saves with notes "Deliver Monday" and replays; an older screen\'s notes line saves, is removed from the notes, and replays');

  // Case 9: a sales rep sending p_below_cost_reason is refused at once with no cost and no list.
  for (const r of [committed(orderSql(orderArgs(REP, 'rep', null, marked('rep try', c2.shown))), REP), committed(bulkSql(bulkArgs('rep-bulk', null, 'rep try')), REP)]) {
    assert.notEqual(r.status, 0); assert.doesNotMatch(r.output, /STATEMENTS_DONE|locked_unit_cost_cents|"shown"/);
    assert.match(r.output, /BELOW_COST_ADMIN_REQUIRED:/);
  }
  assert.equal(orders('rep'), '0'); assert.equal(orders('rep-bulk'), '0');
  console.log('[case 9] a sales rep sending p_below_cost_reason (direct order or bulk): BELOW_COST_ADMIN_REQUIRED at once; no cost, no list, nothing saved');

  // Case 10: the credit-notice wrapper passes the reason through.
  const cn = refusedAtCommit(committed(orderSql(orderArgs(ADMIN, 'cn', 'Deliver Monday'), 'create_direct_order_with_credit_notice'), ADMIN));
  const cnOk = ok(committed(orderSql(orderArgs(ADMIN, 'cn', 'Deliver Monday', marked('notice deal', cn.shown)), 'create_direct_order_with_credit_notice'), ADMIN), 'case 10');
  assert.ok(JSON.parse(resultOf(cnOk)).order_id); assert.equal(JSON.parse(resultOf(cnOk)).notice_marker_failed, undefined);
  assert.equal(reasons('cn'), 'notice deal,notice deal'); assert.equal(notesOf('cn'), 'Deliver Monday');
  assert.equal(scalar("SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = 'bcn-cn' AND result ? '_direct_order_credit_notice';"), '1');
  console.log('[case 10] create_direct_order_with_credit_notice: refused without a reason; with the marked argument saves, notes "Deliver Monday", and records its credit-notice receipt');

  // Case 12: real PostgREST. The deployed screens' calls (8 / 11 named arguments) and the new ones both reach the new functions.
  const secret = 'bcn-prover-jwt-secret-0123456789abcdef';
  const apiName = `${NAME}-rest`;
  const token = (actor) => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({ role: 'authenticated', sub: actor, exp: Math.floor(Date.now() / 1000) + 1800 })).toString('base64url');
    return `${header}.${claims}.${createHmac('sha256', secret).update(`${header}.${claims}`).digest('base64url')}`;
  };
  const rest = (fn, args, actor) => {
    const r = docker(['exec', NAME, 'curl', '-sS', '--max-time', '20', '-X', 'POST', `http://127.0.0.1:3000/rpc/${fn}`,
      '-H', 'Content-Type: application/json', '-H', `Authorization: Bearer ${token(actor)}`, '--data', JSON.stringify(args), '-w', '\n%{http_code}'], { allowFailure: true });
    const lines = r.stdout.trim().split('\n');
    return { status: Number(lines.pop()), body: lines.join('\n') };
  };
  const drop = (a) => { const { p_below_cost_reason: _unused, ...rest8 } = a; return rest8; };
  docker(['run', '-d', '--name', apiName, '--network', `container:${NAME}`,
    '-e', `PGRST_DB_URI=postgres://postgres:postgres@127.0.0.1/${DB}`, '-e', 'PGRST_DB_SCHEMAS=public',
    '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', `PGRST_JWT_SECRET=${secret}`, 'public.ecr.aws/supabase/postgrest:v14.16']);
  try {
    let http;
    for (let i = 0; i < 100; i += 1) { http = rest('create_direct_order', drop(orderArgs(ADMIN, 'http')), ADMIN); if (http.status && !/Could not connect|Failed to connect|PGRST002/.test(http.body)) break; wait(300); }
    assert.ok(http.status >= 400, `HTTP refusal expected: ${http.status} ${http.body}`);
    const shown = JSON.parse(JSON.parse(http.body).message.slice('BELOW_COST_REASON_REQUIRED:'.length)).shown;
    assert.match(shown, SHOWN);
    const okHttp = rest('create_direct_order', orderArgs(ADMIN, 'http', 'Deliver Monday', marked('http deal', shown)), ADMIN);
    assert.equal(okHttp.status, 200, okHttp.body);
    assert.equal(reasons('http'), 'http deal,http deal'); assert.equal(notesOf('http'), 'Deliver Monday');
    const oldHttp = rest('create_direct_order', drop(orderArgs(ADMIN, 'http-old', NOTE_LINE('http old'))), ADMIN);
    assert.equal(oldHttp.status, 200, oldHttp.body); assert.equal(notesOf('http-old'), 'Deliver Monday');
    const bulkHttp = rest('bulk_import_order', drop(bulkArgs('http-bulk', NOTE_LINE('http bulk'))), ADMIN);
    assert.equal(bulkHttp.status, 200, bulkHttp.body); assert.equal(reasons('http-bulk'), 'http bulk,http bulk'); assert.equal(notesOf('http-bulk'), 'Deliver Monday');
    const bulkRef = rest('bulk_import_order', drop(bulkArgs('http-bulk2')), ADMIN);
    const bshown = JSON.parse(JSON.parse(bulkRef.body).message.slice('BELOW_COST_REASON_REQUIRED:'.length)).shown;
    const bulkNew = rest('bulk_import_order', bulkArgs('http-bulk2', null, marked('http bulk new', bshown)), ADMIN);
    assert.equal(bulkNew.status, 200, bulkNew.body); assert.equal(reasons('http-bulk2'), 'http bulk new,http bulk new'); assert.equal(notesOf('http-bulk2'), '<null>');
    console.log(`[case 12] real PostgREST: the deployed 8-argument direct-order call is refused with shown (HTTP ${http.status}), the 9-argument retry returns 200 with clean notes; the deployed notes-line calls (direct, 11-argument bulk) return 200 with the line removed; the 12-argument bulk call returns 200`);
  } finally { docker(['rm', '-f', apiName], { allowFailure: true }); }

  // No order saved through the new functions holds an approval line or a fingerprint in its notes.
  assert.equal(scalar(`SELECT count(*) FROM public.orders WHERE (order_name LIKE '[PROVER] BCN %' OR order_number LIKE '[PROVER] BCN %')
    AND coalesce(order_name, order_number) NOT IN ('[PROVER] BCN before', '[PROVER] BCN before-bulk') AND (notes LIKE '%[shown:%' OR notes ILIKE '%below-cost approved:%' AND notes NOT LIKE 'Plain note%');`), '0');
  console.log('[notes] after the candidate, no saved order note holds "Below-cost approved:" or "[shown:"');

  // Case 13: the reverse restores the three old functions; a second reverse stops; the old path works; the candidate re-applies.
  stageText('reverse.sql', lf(REVERSE));
  const rev = apply('reverse.sql');
  assert.equal(rev.status, 0, rev.output);
  assert.equal(bodies(), OLD_BODIES); assert.equal(settings(), oldSettings);
  const revAgain = apply('reverse.sql');
  assert.notEqual(revAgain.status, 0); assert.match(revAgain.output, /BELOW_COST_NOTES_REVERSE_PREFLIGHT/);
  const gone = committed(orderSql(orderArgs(ADMIN, 'undone', 'Deliver Monday', 'price match')), ADMIN);
  assert.notEqual(gone.status, 0); assert.match(gone.output, /does not exist/);
  ok(committed(orderSql(orderArgs(ADMIN, 'undone', NOTE_LINE('undone'))), ADMIN), 'after reverse');
  assert.equal(reasons('undone'), 'undone,undone'); assert.match(notesOf('undone'), /Below-cost approved: undone/);
  ok(committed(bulkSql(bulkArgs('undone-bulk', NOTE_LINE('undone bulk'))), ADMIN), 'bulk after reverse');
  const reapplied = apply('candidate.sql');
  assert.equal(reapplied.status, 0, reapplied.output);
  assert.equal(bodies(), NEW_BODIES); assert.equal(settings(), oldSettings);
  const ag = refusedAtCommit(committed(orderSql(orderArgs(ADMIN, 'again')), ADMIN));
  ok(committed(orderSql(orderArgs(ADMIN, 'again', 'Deliver Monday', marked('again', ag.shown))), ADMIN), 'again');
  assert.equal(notesOf('again'), 'Deliver Monday');
  console.log('[case 13] the reverse restores the three old bodies and grants; a second reverse stops at its preflight; a call naming p_below_cost_reason then fails; the old notes path saves (line kept, as before); the candidate re-applies and saves a marked reason with clean notes');
  console.log('BELOW_COST_NOTES_PROOF_PASS');
}

try { await main(); }
finally { if (!KEEP && !REUSE) docker(['rm', '-f', NAME], { allowFailure: true }); }
