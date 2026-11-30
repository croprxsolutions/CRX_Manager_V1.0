#!/usr/bin/env node
/**
 * Real-schema proof for 20270323110000_draft_save_refuses_posted_invoice.sql (Sol, M8 round 2, HIGH 2): a save of
 * an invoice that was posted (or voided, or cancelled) after it was opened is refused, never reported as saved.
 *
 * Builds the checked-in production schema baseline in a network-disabled Supabase PostgreSQL 17 container, replays
 * every post-baseline migration before the candidate (harness from the stale-invoice-list prover), runs every case
 * before the candidate (red: the hole is there) and after it (green), as real committed calls by signed-in users.
 *
 * Run: node scripts/smoke/prove-draft-save-refuses-posted-invoice-real-schema.mjs   (needs Docker)
 * Prints DRAFT_SAVE_REFUSES_POSTED_INVOICE_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Always a disposable container this run creates (no reuse of another container or database: Sol r1).
const NAME = `crx-draft-posted-${process.pid}-${Date.now().toString(36)}`;
const DB = 'postgres';
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270323110000_draft_save_refuses_posted_invoice.sql');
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
const TOUCHED = /_save_invoice_lineage_unaware_impl_20260827|_save_invoice_scoped_impl|save_invoice\(/i;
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

const SIG = 'public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)';
const META = `SELECT pg_get_userbyid(proowner) || '|' || proacl::text || '|' || prosecdef || '|' || proconfig::text
  FROM pg_proc WHERE oid = '${SIG}'::regprocedure;`;
const NOT_DRAFT = /INVOICE_SAVE_NOT_DRAFT: this invoice is no longer a draft/;
const line = (cents, note = '') => ({ description: `Freight${note}`, quantity: 1, unit_price_cents: cents, charge_type: 'freight' });
const save = (header, items, key) => `SELECT public.save_invoice(${J(header)}, ${J(items)}, ${key ? `'${key}'` : 'NULL'})`;
let invNo = 0;
// A from-scratch misc charge draft for a new farm, made through save_invoice as the screen makes it.
function draft(uid = ADMIN) {
  const f = farm([]);
  const inv = ok(save({ customer_id: f.c, invoice_type: 'misc_charge', status: 'draft', header_notes: 'first' }, [line(1000)], `d-new-${++invNo}`), uid);
  return { f, inv, header: { id: inv, customer_id: f.c, invoice_type: 'misc_charge', status: 'draft', header_notes: 'edited' } };
}
const row = (inv) => scalar(`SELECT status || '|' || COALESCE(header_notes, '') || '|' || total_amount_cents || '|' ||
  (SELECT count(*) FROM public.invoice_items WHERE invoice_id = '${inv}') FROM public.invoices WHERE id = '${inv}';`);
const post = (inv) => raw(`UPDATE public.invoices SET status = 'posted', posted_by = '${ADMIN}', posted_at = now() WHERE id = '${inv}';`);

function outcome(sql, uid) {
  const r = committed(sql, uid);
  if (r.status === 0) return `saved:${r.last}`;
  return r.output.match(/ERROR:\s+([^\n]*)/)?.[1] ?? r.output;
}

async function cases(label) {
  const out = {};
  // 1. Opened as a draft, posted by someone else, then saved with edited notes and a new price.
  let d = draft();
  post(d.inv);
  const before1 = row(d.inv);
  out.postedSave = outcome(save(d.header, [line(2500)], `${label}-k1`));
  out.postedUnchanged = row(d.inv) === before1;
  out.postedKey = keySaved(`${label}-k1`);
  // 2. The same after a void; an id that is not an invoice at all is refused earlier (INVOICE_NOT_FOUND), as before.
  d = draft();
  raw(`UPDATE public.invoices SET status = 'voided', posted_by = '${ADMIN}', posted_at = now() WHERE id = '${d.inv}';`);
  out.voidSave = outcome(save(d.header, [line(2500)]));
  out.missingSave = outcome(save({ ...d.header, id: id('dead1') }, [line(2500)]));
  // 3. A real race: the post commits while the save waits on the row lock; the save sees it posted.
  d = draft();
  const [p, s] = await Promise.all([
    session(`BEGIN;\nUPDATE public.invoices SET status = 'posted', posted_by = '${ADMIN}', posted_at = now() WHERE id = '${d.inv}';\nSELECT pg_sleep(2);\nCOMMIT;\n`),
    session(`BEGIN;\n${AS(ADMIN)}\n${save(d.header, [line(2500)])};\nCOMMIT;\n`, 700),
  ]);
  out.racePost = p.code;
  out.raceSave = s.code === 0 ? 'saved' : (s.out.match(/ERROR:\s+([^\n]*)/)?.[1] ?? s.out);
  out.raceRow = row(d.inv);
  // 4. Drafts and unposted invoices still save; a same-key retry of a saved edit replays it.
  d = draft();
  out.draftSave = outcome(save(d.header, [line(2500)], `${label}-k4`));
  out.draftRow = row(d.inv);
  out.draftReplay = outcome(save(d.header, [line(2500)], `${label}-k4`));
  d = draft();
  raw(`UPDATE public.invoices SET status = 'unposted' WHERE id = '${d.inv}';`);
  out.unpostedSave = outcome(save({ ...d.header, status: 'unposted' }, [line(2500)]));
  out.unpostedRow = row(d.inv);
  // 5. A sales rep's save of their own posted invoice is refused the same way.
  d = draft(REP);
  post(d.inv);
  out.repPostedSave = outcome(save(d.header, [line(2500)]), REP);
  console.log(`[${label}]`, JSON.stringify(out));
  return { out, ids: d };
}

let META_BEFORE;
async function main() {
  buildContainer();
  seedUsers();
  META_BEFORE = scalar(META);

  // Red: the current body reports a save of a posted invoice as saved.
  const { out: before } = await cases('before');
  assert.match(before.postedSave, /^saved:/, 'red: a save after the post returns the invoice id today');
  assert.equal(before.postedUnchanged, true);
  assert.equal(before.postedKey, '1', 'red: and keeps a receipt under the key');
  assert.equal(before.raceSave, 'saved', 'red: a save that waited for a post reports success today');
  console.log('[red] before the candidate: a save of an invoice posted after it was opened changes nothing and reports saved');

  // Receipts written by the old body before the apply: a no-op one (a save after the post) and an ordinary one.
  const oldNoop = draft();
  post(oldNoop.inv);
  assert.match(outcome(save(oldNoop.header, [line(2500)], 'old-noop')), /^saved:/);
  const red2 = outcome(save(oldNoop.header, [line(2500)], 'old-noop'));
  assert.match(red2, /^saved:/, 'red: a retry of a discarded save replays "saved" from its old receipt');
  const oldOk = draft();
  const okFirst = outcome(save(oldOk.header, [line(2500)], 'old-ok'));
  const live = (key) => scalar(`SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = '${key}' AND expires_at > now();`);
  const okExpiry = scalar("SELECT expires_at FROM public.idempotency_keys WHERE idempotency_key = 'old-ok';");
  assert.equal(scalar("SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = 'old-noop' AND result->>'no_op' = 'true';"), '1',
    'the old body keeps the no-op receipt in the shape the migration expires');
  console.log('[red] before the candidate: a retry of a save discarded after the post replays "saved" from the no-op receipt');

  stageText('candidate.sql', lf(CANDIDATE));
  const a = apply('candidate.sql');
  assert.equal(a.status, 0, `the candidate failed to apply:\n${a.output}`);
  console.log('[apply] the candidate applies (preflight and postflight pass)');

  // The old no-op receipt no longer replays: the retry runs fresh and is refused; the ordinary receipt still replays.
  assert.equal(live('old-noop'), '0', 'the no-op receipt is expired');
  assert.match(outcome(save(oldNoop.header, [line(2500)], 'old-noop')), NOT_DRAFT);
  assert.match(row(oldNoop.inv), /^posted\|first\|1000\|1$/);
  assert.equal(scalar("SELECT expires_at FROM public.idempotency_keys WHERE idempotency_key = 'old-ok';"), okExpiry, 'other receipts untouched');
  assert.equal(outcome(save(oldOk.header, [line(2500)], 'old-ok')), okFirst, 'an ordinary receipt still replays');
  console.log('[green] after the apply: an old no-op receipt no longer replays "saved" (the retry is refused); other receipts untouched');

  const { out: after } = await cases('after');
  assert.match(after.postedSave, NOT_DRAFT);
  assert.equal(after.postedUnchanged, true);
  assert.equal(after.postedKey, '0', 'a refused save keeps no receipt');
  assert.match(after.voidSave, NOT_DRAFT);
  assert.match(after.missingSave, /INVOICE_NOT_FOUND/);
  assert.equal(after.missingSave, before.missingSave);
  assert.equal(after.racePost, 0);
  assert.match(after.raceSave, NOT_DRAFT);
  assert.match(after.raceRow, /^posted\|first\|1000\|1$/);
  assert.match(after.repPostedSave, NOT_DRAFT);
  console.log('[green] after: a save of a posted or voided invoice is refused (also when it waited for the post); nothing written, no receipt');
  // Unchanged: drafts and unposted invoices save, and a same-key retry replays, exactly as before.
  for (const k of ['draftRow', 'unpostedRow']) assert.equal(after[k], before[k], k);
  assert.match(after.draftRow, /^draft\|edited\|2500\|1$/);
  assert.match(after.unpostedRow, /^unposted\|edited\|2500\|1$/);
  assert.match(after.draftSave, /^saved:/); assert.equal(after.draftReplay, after.draftSave);
  assert.match(after.unpostedSave, /^saved:/);
  console.log('[green] drafts and unposted invoices save as before; a same-key retry replays the saved edit');

  assert.equal(scalar(META), META_BEFORE);
  console.log(`[meta] owner, grants, security and settings unchanged (${META_BEFORE})`);
  const again = apply('candidate.sql');
  assert.notEqual(again.status, 0);
  assert.match(again.output, /DRAFT_SAVE_NOT_DRAFT_PREFLIGHT/);
  console.log('[apply] a second apply is refused by the preflight');
  console.log('DRAFT_SAVE_REFUSES_POSTED_INVOICE_PROOF_PASS');
}

try { await main(); }
finally { if (!KEEP) docker(['rm', '-f', NAME], { allowFailure: true }); }
