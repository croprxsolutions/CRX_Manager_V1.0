#!/usr/bin/env node
/**
 * Real-schema proof for 20270509140000_split_draft_cancel_and_resave_guard.sql (#4430, #4461): an admin cancels a whole saved
 * split draft in one step, and a split with a cancelled, deleted, voided or posted invoice cannot be saved again.
 *
 * Builds the checked-in production schema baseline in a network-disabled Supabase PostgreSQL 17 container, replays every
 * post-baseline migration before the candidate (harness from prove-delivery-orders-rep-real-schema.mjs), shows the old
 * behavior, applies the candidate, then checks each case through the real functions as signed-in users, the waits with real
 * concurrent sessions, and last the reverse file.
 *
 * Run: node scripts/smoke/prove-split-draft-cancel-real-schema.mjs   (needs Docker)
 * Prints SPLIT_DRAFT_CANCEL_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Always a disposable container this run creates (no reuse of another container or database: Sol r1).
const NAME = `crx-split-cancel-${process.pid}-${Date.now().toString(36)}`;
const DB = 'postgres';
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270509140000_split_draft_cancel_and_resave_guard.sql');
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'split-draft-cancel-reverse.sql');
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
const TOUCHED = /(save_field_app_split_invoice|cancel_field_app_split_draft|delete_invoices|_lifecycle_idempotency|post_invoice_group|_invoice_post_version|_lock_invoice_post_inputs|_serialize_invoice_group_writes|activity_insert|require_admin\(\)\s*\n?RETURNS)/i;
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
const ADMIN = id('a1'), ADMIN2 = id('a2'), OFF = id('a3'), REPA = id('b1'), REPB = id('b2'), OFFICE = id('b3');
const C = [id('c1'), id('c2'), id('c3')], F2 = id('f2'), F3 = id('f3'), F2B = id('f4');
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const waiting = (key) => scalar(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ~ '${key}';`);
const clearLimits = () => raw(`DELETE FROM public.rate_limits WHERE action_name = 'delete_invoices'; DELETE FROM public.rate_limit_log WHERE operation = 'delete_invoices';`);

const LINES = (cents) => J([{ line_kind: 'flat_fee', description: 'Invented fee', source_flat_cents: cents }]);
const save = ({ set = null, job = null, field = F2, owner = REPA, cents = 10001, who = owner, key, fields = null }) => `SELECT public.save_field_app_split_invoice(${set ? `'${set}'` : 'NULL'}, ${job ? `'${job}'` : 'NULL'},
  jsonb_build_object('invoice_date', ${TODAY}::text, 'salesman_id', '${owner}'), ${fields ?? J([{ field_id: field, applied_acres: 100 }])}, ${LINES(cents)}, '${who}', NULL, '${key}')::text;`;
const cancel = (s, who, key, { versions = seen(s), reason = 'wrong farm', actor = who } = {}) => `SELECT public.cancel_field_app_split_draft('${s.set}', ${versions === null ? 'NULL' : `'${versions}'::jsonb`}, ${reason === null ? 'NULL' : `'${reason}'`}, ${actor ? `'${actor}'` : 'NULL'}, ${key === null ? 'NULL' : `'${key}'`})::text;`;
const post = (s, who, key, versions = seen(s)) => `SELECT public.post_invoice_group('${s.group}', '${who}', '${versions}'::jsonb, '${key}')::text;`;
const unpost = (s, who, key) => `SELECT public.unpost_invoice_group('${s.group}', '${who}', '${key}')::text;`;
const remove = (ids, who, key) => `SELECT public.delete_invoices(ARRAY[${ids.map((x) => `'${x}'`).join(',')}]::uuid[], '${who}', '${key}')::text;`;
/** Deleted without the functions, as rows removed before this change are. */
const gone = (ids) => raw(`UPDATE public.invoices SET deleted_at = now() WHERE id IN (${ids.map((x) => `'${x}'`).join(',')});`);
/** The open drafts and their versions, as the page reads them. */
const seen = (s) => scalar(`SELECT coalesce(jsonb_object_agg(id::text, public._invoice_post_version(id)), '{}')::text FROM public.invoices
  WHERE field_app_billing_set_id = '${s.set}' AND invoice_group_id IS NOT NULL AND deleted_at IS NULL AND status IN ('draft', 'unposted');`);
const state = (s) => scalar(`SELECT string_agg(status || CASE WHEN deleted_at IS NULL THEN '' ELSE '-gone' END, ',' ORDER BY id) FROM public.invoices WHERE field_app_billing_set_id = '${s.set}';`);
const reasons = (s) => scalar(`SELECT coalesce(string_agg(split_part(a.description, 'Reason: ', 2), '|' ORDER BY a.id), '') FROM public.activity_feed a JOIN public.invoices i
  ON i.id = a.related_entity_id AND i.customer_id = a.customer_id AND position(i.invoice_number IN a.description) > 0
  WHERE a.event_type = 'field_app_split_draft_cancelled' AND a.related_entity_type = 'invoice' AND i.field_app_billing_set_id = '${s.set}';`);
const audits = (s) => scalar(`SELECT count(*) FROM public.financial_audit_log WHERE operation_type = 'invoice_deleted' AND entity_id IN (SELECT id FROM public.invoices WHERE field_app_billing_set_id = '${s.set}');`);
const jobState = (s) => scalar(`SELECT status || ':' || (invoice_id IS NOT NULL) FROM public.jobs WHERE id = '${s.job}';`);
const TABLES = ['invoices', 'invoice_items', 'invoice_shares', 'invoice_line_shares', 'field_app_billing_sets', 'field_app_billing_lines', 'field_app_locations', 'jobs', 'commissions', 'activity_feed', 'financial_audit_log', 'idempotency_keys', 'customers'];
const all = () => TABLES.map((x) => scalar(`SELECT '${x} ' || count(*) || ' ' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '-') FROM public.${x} t;`)).join('\n');

let made = 0;
function newJob(field) {
  made += 1;
  const job = id(`d${String(made).padStart(3, '0')}`);
  psql(`INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, total_acres, created_by, commission_split)
      VALUES ('${job}', 'SPLIT-${made}', '${C[0]}', 'scheduled', ${TODAY}, 100, '${ADMIN}', '{"splits":[{"recipient":"","recipient_user_id":"${REPA}","percentage":100}]}'::jsonb);
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${job}', '${field}', 100, 0);
    UPDATE public.jobs SET status = 'in_progress' WHERE id = '${job}';
    UPDATE public.jobs SET status = 'completed' WHERE id = '${job}';`);
  return job;
}
function newSplit({ job = false, field = F2, owner = REPA } = {}) {
  const j = job ? newJob(field) : null;
  made += 1;
  const r = JSON.parse(committed(save({ job: j, field, owner, key: `new-${made}` }), owner));
  if (j) psql(`UPDATE public.commissions SET commission_amount = 12.34 WHERE job_id = '${j}' AND deleted_at IS NULL;`);
  return { set: r.billing_set_id, group: r.invoice_group_id, ids: r.invoice_ids, job: j, field, owner, key: `new-${made}` };
}
const again = (s, key, extra = {}) => save({ set: s.set, job: s.job, field: s.field, owner: s.owner, key, cents: 20003, ...extra });

function seed() {
  psql(`ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz;`, { user: 'supabase_admin' });
  const people = [[ADMIN, 'admin'], [ADMIN2, 'admin'], [OFF, 'admin'], [REPA, 'sales_rep'], [REPB, 'sales_rep'], [OFFICE, 'office']];
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${people.map(([u, role]) => `('${u}', '${u}@example.invalid', '{"full_name":"[PROVER] ${u.slice(-2)}","role":"${role}"}'::jsonb)`).join(', ')};`);
  raw(`${people.map(([u, role]) => `UPDATE public.profiles SET role = '${role}', is_active = ${u !== OFF}, denied_pages = '{}' WHERE id = '${u}';`).join('\n')}
    ${C.map((c, i) => `INSERT INTO public.customers (id, farm_name, is_active, assigned_tier) VALUES ('${c}', '[PROVER] Farm ${i + 1}', true, 1);`).join('\n')}
    ${[F2, F3, F2B].map((f) => `INSERT INTO public.fields (id, field_name, customer_id, total_acres) VALUES ('${f}', '[PROVER] ${f.slice(-2)}', '${C[0]}', 100);`).join('\n')}
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';`);
  const shares = (cs) => { const b = Math.floor(100000000 / cs.length); return J(cs.map((c, i) => { const v = i ? b : 100000000 - b * (cs.length - 1); return { customer_id: c, product_share_micro_pct: v, application_share_micro_pct: v }; })); };
  for (const [f, cs] of [[F2, C.slice(0, 2)], [F3, C], [F2B, C.slice(1)]]) committed(`SELECT public.set_field_billing_split(p_field_id => '${f}', p_effective_from => ${TODAY}, p_reason => 'proof', p_idempotency_key => 'split-${f.slice(-2)}', p_payers => ${shares(cs)})::text;`, ADMIN);
}

const CLOSED = /SPLIT_DRAFT_CLOSED/, NOT_OWNED = /SPLIT_SET_NOT_OWNED/, CHANGED = /INVOICE_CHANGED_SINCE_LOADED/;
const CANCELLED_EVENT = (who, kind = 'field_app_split_draft_cancelled') => `INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, customer_id) VALUES ('${kind}', 'typed by hand', '${who}', 'customer', '${C[0]}') RETURNING 'written';`;

/** Splits closed in each way, made before the change so the old and new answers use the same rows. */
function closedSplits() {
  const s = {};
  s.cancelled = newSplit(); committed(remove(s.cancelled.ids, ADMIN, 'old-del'), ADMIN);
  s.partly = newSplit({ field: F3 }); committed(remove([s.partly.ids[0]], ADMIN, 'old-part'), ADMIN);
  s.voided = newSplit(); raw(`UPDATE public.invoices SET status = 'voided', posted_at = now() WHERE id = '${s.voided.ids[0]}';`);
  s.terminal = newSplit(); raw(`UPDATE public.invoices SET status = 'cancelled' WHERE id = '${s.terminal.ids[0]}';`);
  clearLimits();
  return s;
}
function beforeCases(old) {
  for (const kind of ['cancelled', 'partly', 'voided', 'terminal']) okProbe(again(old[kind], `b-${kind}`), REPA);
  refusedProbe(CANCELLED_EVENT(REPA), /row-level security/, REPA);
  console.log('[before] a split with a deleted, voided or cancelled invoice can be saved again; the Timeline already keeps the cancellation event for the database');
}

function saveCases(old) {
  const was = all();
  for (const [kind, s] of Object.entries(old)) {
    refusedProbe(again(s, `c-${kind}-a`), CLOSED, REPA);
    refusedProbe(again(s, `c-${kind}-b`, { who: ADMIN }), CLOSED, ADMIN);
    refusedProbe(again(s, `c-${kind}-c`, { owner: REPB }), NOT_OWNED, REPB);
  }
  assert.equal(all(), was);
  // The first save's own repeat still returns its receipt, and writes nothing.
  assert.equal(JSON.parse(okProbe(save({ key: old.cancelled.key }), REPA)).billing_set_id, old.cancelled.set);
  console.log('[save 1] a split with a deleted, voided or cancelled invoice cannot be saved again; another rep gets the ownership answer; nothing is written');

  const s = newSplit();
  const total = () => scalar(`SELECT sum(total_amount_cents) FROM public.invoices WHERE field_app_billing_set_id = '${s.set}' AND deleted_at IS NULL AND invoice_group_id IS NOT NULL;`);
  refusedProbe(again(s, 'o0', { owner: REPB }), NOT_OWNED, REPB);
  committed(again(s, 'o1'), REPA);
  assert.equal(total(), '20003');
  // A payer leaves, then the same split is saved once more: the detached invoice does not block it.
  committed(again(s, 'o2', { field: F2B }), REPA);
  committed(again(s, 'o3', { field: F2B, cents: 30001 }), REPA);
  committed(again(s, 'o3b', { cents: 40001, who: ADMIN }), ADMIN);
  assert.equal(total(), '40001');
  committed(post(s, REPA, 'o4'), REPA);
  refusedProbe(again(s, 'o5'), CLOSED, REPA);
  refusedProbe(cancel(s, ADMIN, 'o6', { versions: `{"${s.ids[0]}":"x"}` }), /SPLIT_CANCEL_POSTED/, ADMIN);
  committed(unpost(s, ADMIN, 'o7'), ADMIN);
  committed(again(s, 'o8'), REPA);
  assert.equal(total(), '20003');
  okProbe(post(s, REPA, 'o9'), REPA);
  assert.equal(JSON.parse(okProbe(cancel(s, ADMIN, 'o10'), ADMIN)).cancelled_count, 2);
  const j = newSplit({ job: true });
  committed(again(j, 'o11'), REPA);
  okProbe(post(j, REPA, 'o12'), REPA);
  console.log('[save 2] ordinary re-saves work: a new amount, a payer leaving and coming back, after an unpost, with a job; each can be posted');
}

function cancelCases() {
  const s = newSplit({ job: true });
  const v = seen(s);
  const was = all();
  for (const who of [REPA, REPB, OFFICE, OFF]) refusedProbe(cancel(s, who, `r-${who}`, { versions: v }), /admin/i, who);
  refusedProbe(cancel(s, ADMIN, 'r1', { versions: v, actor: null }), /ACTOR_MISMATCH/, ADMIN);
  refusedProbe(cancel(s, ADMIN, 'r2', { versions: v, actor: ADMIN2 }), /ACTOR_MISMATCH/, ADMIN);
  for (const reason of [null, '', '  \t', '\u200b\u200c\u200d', '\u2060\ufeff\u00ad', '\u00a0\u3000', '\u200e\u202e', '\u2800', '\u3164\u115f\u1160\uffa0', '...']) refusedProbe(cancel(s, ADMIN, 'r3', { versions: v, reason }), /SPLIT_CANCEL_REASON_REQUIRED/, ADMIN);
  for (const key of [null, ' ']) refusedProbe(cancel(s, ADMIN, key, { versions: v }), /IDEMPOTENCY_KEY_REQUIRED/, ADMIN);
  for (const versions of [null, '{}', '[]', '{"x":"y"}', `{"${s.ids[0]}":1}`, `{"${s.ids[0]}":"a","${s.ids[0].toUpperCase()}":"a"}`]) refusedProbe(cancel(s, ADMIN, 'r4', { versions }), /INVOICE_VERSION_REQUIRED/, ADMIN);
  refusedProbe(cancel({ set: id('99') }, ADMIN, 'r5', { versions: v }), /SPLIT_CANCEL_NOT_FOUND/, ADMIN);
  const anon = docker([...psqlArgs()], { allowFailure: true, input: `BEGIN; SET LOCAL ROLE anon; ${cancel(s, ADMIN, 'r6', { versions: v })} ROLLBACK;` });
  assert.match(anon.stderr, /permission denied/);
  const service = docker([...psqlArgs()], { allowFailure: true, input: `BEGIN; SET LOCAL ROLE service_role; ${cancel(s, ADMIN, 'r7', { versions: v })} ROLLBACK;` });
  assert.match(service.stderr, /permission denied/);
  assert.equal(all(), was);
  console.log('[cancel 1] a rep, office user, turned-off admin or signed-out caller, a wrong actor, and a blank reason, key or version map are refused with nothing written');

  // Not what the admin saw.
  const other = newSplit();
  for (const [versions, name] of [[`{"${s.ids[0]}":${JSON.stringify(JSON.parse(v)[s.ids[0]])}}`, 'one missing'], [JSON.stringify({ ...JSON.parse(v), ...JSON.parse(seen(other)) }), 'one extra'],
    [JSON.stringify({ ...JSON.parse(v), [s.ids[1]]: 'stale' }), 'one stale'], [seen(other), 'another split']]) {
    refusedProbe(cancel(s, ADMIN, `s-${name}`, { versions }), CHANGED, ADMIN);
  }
  const edited = newSplit(), saw = seen(edited);
  committed(again(edited, 'edit1'), REPA);
  refusedProbe(cancel(edited, ADMIN, 's5', { versions: saw }), CHANGED, ADMIN);
  const part = newSplit({ field: F3 }), sawPart = seen(part);
  gone([part.ids[0]]); // as one removed before this change
  refusedProbe(cancel(part, ADMIN, 's6', { versions: sawPart }), CHANGED, ADMIN);
  const voided = newSplit(), sawVoided = seen(voided);
  raw(`UPDATE public.invoices SET status = 'voided', posted_at = now() WHERE id = '${voided.ids[0]}';`);
  refusedProbe(cancel(voided, ADMIN, 's7', { versions: sawVoided }), CHANGED, ADMIN);
  const posted = newSplit(), sawPosted = seen(posted);
  committed(post(posted, ADMIN, 's8'), ADMIN);
  refusedProbe(cancel(posted, ADMIN, 's9', { versions: sawPosted }), /SPLIT_CANCEL_POSTED/, ADMIN);
  // The rest of a partly removed split can be cancelled, each invoice once.
  assert.equal(JSON.parse(committed(cancel(part, ADMIN, 's10', { reason: 'the rest' }), ADMIN)).cancelled_count, 2);
  assert.equal(state(part), 'draft-gone,draft-gone,draft-gone');
  assert.equal(reasons(part), 'the rest|the rest');
  // Accented letters count as letters; a bare number is a reason too.
  for (const [i, reason] of ['é', '7'].entries()) committed(cancel(newSplit(), ADMIN, `s11-${i}`, { reason }), ADMIN);
  console.log('[cancel 2] a split edited, partly removed, voided or posted since it was read is left alone; the rest of a partly removed one can be cancelled');

  // With a job: everything changes together, once.
  clearLimits();
  const cents = scalar(`SELECT string_agg(total_amount_cents::text, ',' ORDER BY id) FROM public.invoices WHERE field_app_billing_set_id = '${s.set}';`);
  const first = committed(cancel(s, ADMIN, 'c1', { versions: v, reason: '  wrong farm  ' }), ADMIN);
  assert.deepEqual(JSON.parse(first), { billing_set_id: s.set, invoice_ids: [...s.ids].sort(), cancelled_count: 2, reason: 'wrong farm' });
  assert.equal(state(s), 'draft-gone,draft-gone');
  assert.equal(scalar(`SELECT string_agg(total_amount_cents::text, ',' ORDER BY id) FROM public.invoices WHERE field_app_billing_set_id = '${s.set}';`), cents);
  assert.equal(reasons(s), 'wrong farm|wrong farm');
  assert.equal(audits(s), '2');
  assert.equal(jobState(s), 'completed:false');
  assert.equal(scalar(`SELECT string_agg(DISTINCT status || ':' || commission_amount::numeric(12,2), ',') FROM public.commissions WHERE job_id = '${s.job}';`), 'cancelled:0.00');
  console.log('[cancel 3] a split from a job: invoices, job, commissions, audit and one Timeline entry per customer change together');

  // A repeat, with the same or another reason, returns the first answer and writes nothing, even after the delete limit.
  const after = all();
  assert.equal(committed(cancel(s, ADMIN, 'c1', { versions: v }), ADMIN), first);
  for (let i = 0; i < 6; i += 1) assert.equal(committed(cancel(s, ADMIN, 'c1', { versions: v, reason: 'another reason' }), ADMIN), first);
  assert.equal(all(), after);
  refusedProbe(cancel(s, ADMIN, 'c2', { versions: v }), /SPLIT_CANCEL_NOTHING_LEFT/, ADMIN);
  refusedProbe(cancel(other, ADMIN, 'c1'), /IDEMPOTENCY_REQUEST_MISMATCH/, ADMIN);
  refusedProbe(cancel(s, ADMIN2, 'c1', { versions: v }), /IDEMPOTENCY_REQUEST_MISMATCH/, ADMIN2);
  refusedProbe(remove(s.ids, ADMIN, 'c1'), /IDEMPOTENCY_CROSS_OP_KEY_REUSE/, ADMIN);
  for (const [who, owner, want] of [[REPA, REPA, CLOSED], [ADMIN, REPA, CLOSED], [REPB, REPB, NOT_OWNED]]) refusedProbe(again(s, 'c3', { who, owner }), want, who);
  refusedProbe(save({ job: s.job, key: 'c4' }), /SPLIT_JOB_ALREADY_BILLED/, REPA);
  console.log('[cancel 4] a repeat returns the first answer and reason and writes nothing; the cancelled split cannot be saved again by its rep, another rep or an admin');

  // A real void of one invoice, a posted invoice that lost its group, the other way to a job, and a closed month.
  const gv = newSplit();
  committed(post(gv, REPA, 'v1'), REPA);
  committed(`SELECT coalesce(public.void_invoice('${gv.ids[0]}', 'proof', 'v2')::text, 'ok');`, ADMIN);
  assert.match(state(gv), /voided/);
  for (const [who, owner, want] of [[REPA, REPA, CLOSED], [REPB, REPB, NOT_OWNED]]) refusedProbe(again(gv, 'v3', { who, owner }), want, who);
  const loose = newSplit();
  raw(`UPDATE public.invoices SET status = 'posted', posted_at = now(), invoice_group_id = NULL WHERE id = '${loose.ids[0]}';`);
  refusedProbe(again(loose, 'v4'), CLOSED, REPA);
  refusedProbe(cancel(loose, ADMIN, 'v5'), /SPLIT_CANCEL_POSTED/, ADMIN);
  const month = newSplit();
  // Returning a split from a job to scheduling would cancel an invoice without the split: refused, down to the last one.
  const back = (x, who, key) => `SELECT public.transfer_invoice_to_job('${x}', '${who}', '${key}')::text;`;
  const jobSplit = newSplit({ job: true });
  const BACK = /JOB_BILLED_AS_GROUP|no longer points at this invoice|SPLIT_ITEM_LOCKED/;
  for (const x of jobSplit.ids) refusedProbe(back(x, REPA, 'v6'), BACK, REPA);
  const pointed = scalar(`SELECT invoice_id FROM public.jobs WHERE id = '${jobSplit.job}';`);
  assert.ok(jobSplit.ids.includes(pointed));
  raw(`UPDATE public.invoices SET deleted_at = now() WHERE field_app_billing_set_id = '${jobSplit.set}' AND id <> '${pointed}';`);
  for (const who of [REPA, ADMIN]) refusedProbe(back(pointed, who, 'v6b'), /SPLIT_ITEM_LOCKED/, who);
  raw(`INSERT INTO public.accounting_periods (id, period_start, period_end, status) VALUES ('${id('ea')}', date_trunc('month', ${TODAY})::date, (date_trunc('month', ${TODAY}) + interval '1 month - 1 day')::date, 'closed');`);
  const shut = all();
  refusedProbe(cancel(month, ADMIN, 'v7'), /closed accounting period/, ADMIN);
  assert.equal(all(), shut);
  raw(`DELETE FROM public.accounting_periods WHERE id = '${id('ea')}';`);
  okProbe(cancel(month, ADMIN, 'v7'), ADMIN);
  console.log('[cancel 4b] a voided invoice or a posted one without a group closes the split; no invoice of a split goes back to scheduling; a closed month refuses the cancel');

  // No other way takes an open invoice out of a split; every other invoice is deleted and voided as before.
  const USE = /SPLIT_DRAFT_USE_CANCEL/;
  const voidOne = (x, key) => `SELECT public.void_invoice('${x}', 'proof', '${key}')::text;`;
  const kept = newSplit(), keptJob = newSplit({ job: true }), back2 = newSplit(), plain = newSplit(), plain2 = newSplit(), sold = newSplit();
  committed(post(back2, REPA, 'k1'), REPA);
  committed(unpost(back2, ADMIN, 'k2'), ADMIN);
  assert.match(state(back2), /^unposted,unposted$/);
  for (const x of [plain, plain2]) raw(`UPDATE public.invoices SET field_app_billing_set_id = NULL, invoice_group_id = NULL WHERE id IN (${x.ids.map((i) => `'${i}'`).join(',')});`);
  const before = all();
  for (const x of [kept, keptJob, back2]) {
    refusedProbe(remove(x.ids, ADMIN, 'k3'), USE, ADMIN);
    refusedProbe(remove([x.ids[0]], ADMIN, 'k3'), USE, ADMIN);
    refusedProbe(voidOne(x.ids[0], 'k3'), USE, ADMIN);
    refusedProbe(`UPDATE public.invoices SET deleted_at = now() WHERE id = '${x.ids[0]}';`, /permission denied/, ADMIN);
  }
  refusedProbe(remove([plain.ids[0], kept.ids[0]], ADMIN, 'k4'), USE, ADMIN);
  assert.equal(all(), before);
  const many = docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: `BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true); SET LOCAL ROLE authenticated; SELECT public.batch_void_invoices(ARRAY['${kept.ids[0]}']::uuid[], 'proof', '${ADMIN}', 'k5')::text; COMMIT;` });
  assert.match(many.stdout, /\n0\n$/, 'a batch void takes posted invoices only and counts none');
  assert.equal(state(kept), 'draft,draft');
  clearLimits();
  assert.equal(okProbe(remove(plain.ids, ADMIN, 'k6'), ADMIN), '2');
  okProbe(voidOne(plain2.ids[0], 'k7'), ADMIN);
  committed(post(sold, REPA, 'k8'), REPA);
  committed(voidOne(sold.ids[0], 'k9'), ADMIN);
  assert.match(state(sold), /voided/);
  // Only this transaction's own entry for this invoice and customer counts: an older one, or one for another customer, opens nothing.
  const entry = (x, customer, at) => `INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id, created_at)
    SELECT 'field_app_split_draft_cancelled', 'proof', '${ADMIN}', 'invoice', i.id, ${customer}, ${at} FROM public.invoices i WHERE i.id = '${x}';`;
  const anotherCustomer = `(SELECT c.id FROM public.customers c WHERE c.id <> i.customer_id ORDER BY c.id LIMIT 1)`;
  const drop = (x) => `UPDATE public.invoices SET deleted_at = now() WHERE id = '${x}';`;
  const asOwner = (sql) => docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: `BEGIN; ${sql} ROLLBACK;` });
  for (const [customer, at, opens] of [['i.customer_id', "transaction_timestamp() - interval '1 second'", false], [anotherCustomer, 'transaction_timestamp()', false], ['i.customer_id', 'transaction_timestamp()', true]]) {
    const r = asOwner(entry(kept.ids[0], customer, at) + drop(kept.ids[0]));
    if (opens) assert.equal(r.status, 0, r.stderr); else { assert.notEqual(r.status, 0); assert.match(r.stderr, USE); }
  }
  assert.equal(state(kept), 'draft,draft');
  okProbe(cancel(back2, ADMIN, 'k10'), ADMIN);
  console.log('[cancel 4c] deleting or voiding an open invoice of a split any other way is refused with nothing written, and a batch void skips it; other drafts and posted split invoices are deleted and voided as before');

  // One invoice that cannot be deleted: nothing at all is cancelled.
  const batched = newSplit({ job: true });
  raw(`INSERT INTO public.commission_payments (id, payment_number, recipient_id, total_amount) VALUES ('${id('e1')}', 'PROVER-1', '${REPA}', 12.34);
    INSERT INTO public.commission_payment_items (commission_payment_id, commission_id, amount) SELECT '${id('e1')}', id, 12.34 FROM public.commissions WHERE job_id = '${batched.job}' ORDER BY invoice_id DESC LIMIT 1;`);
  const untouched = all();
  refusedProbe(cancel(batched, ADMIN, 'c5'), /BATCHED_COMMISSIONS/, ADMIN);
  assert.equal(all(), untouched);
  const tried = docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: `BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true); SET LOCAL ROLE authenticated; ${cancel(batched, ADMIN, 'c5')} COMMIT;` });
  assert.notEqual(tried.status, 0);
  assert.equal(all(), untouched);
  console.log('[cancel 5] when one invoice cannot be cancelled, none is, and the key is free again');

  const threes = newSplit({ field: F3 });
  clearLimits();
  assert.equal(JSON.parse(committed(cancel(threes, ADMIN, 'c6'), ADMIN)).cancelled_count, 3);
  assert.equal(scalar(`SELECT count(DISTINCT customer_id) FROM public.activity_feed WHERE event_type = 'field_app_split_draft_cancelled' AND related_entity_id IN (${threes.ids.map((x) => `'${x}'`).join(',')});`), '3');
  console.log('[cancel 6] three payers, no job: all three, one Timeline entry each');
}

function timelineCases() {
  for (const who of [REPA, OFFICE, ADMIN]) {
    for (const kind of ['field_app_split_draft_cancelled', 'field app split draft cancelled', 'Field_App_Split_Draft_Cancelled ', 'field-app-split-draft-cancelled']) refusedProbe(CANCELLED_EVENT(who, kind), /row-level security/, who);
    assert.equal(okProbe(CANCELLED_EVENT(who, 'customer_note'), who), 'written');
    for (const kind of ['job_assigned', 'field_billing_start_date_set', 'job_invoices_sent_back', 'job_invoiced']) refusedProbe(CANCELLED_EVENT(who, kind), /row-level security/, who);
  }
  assert.equal(okProbe(`WITH u AS (UPDATE public.activity_feed SET event_type = 'field_app_split_draft_cancelled' RETURNING 1) SELECT count(*) FROM u;`.replace('SELECT count(*) FROM u;', "SELECT 'n' || count(*) FROM u;"), REPA).replace(/^n/, ''), '0');
  console.log('[timeline] no signed-in user can write the cancellation event, also with other capitals, spaces or punctuation; ordinary events still work');
}

async function raceCases() {
  const pair = async (label, first, firstWho, second, secondWho, check) => {
    clearLimits();
    const a = session(`${first} SELECT pg_sleep(4);`, firstWho);
    await pause(1500);
    const b = session(second.sql, secondWho);
    await pause(1200);
    assert.equal(waiting(second.key), '1', `${label}: the second one waits`);
    const [x, y] = [await a, await b];
    assert.equal(x.code, 0, x.out);
    check(y);
    console.log(`[race] ${label}`);
  };
  const lost = (pattern) => (y) => { assert.notEqual(y.code, 0, y.out); assert.match(y.out, pattern); };
  let s = newSplit(), v = seen(s);
  await pair('cancel, then a re-save that waited: refused', cancel(s, ADMIN, 'w1'), ADMIN, { sql: again(s, 'w1-save'), key: 'w1-save' }, REPA, lost(CLOSED));
  assert.equal(state(s), 'draft-gone,draft-gone');
  s = newSplit(); v = seen(s);
  await pair('re-save, then a cancel that waited: refused, the new amounts stay', again(s, 'w2'), REPA, { sql: cancel(s, ADMIN, 'w2-cancel', { versions: v }), key: 'w2-cancel' }, ADMIN, lost(CHANGED));
  assert.equal(state(s), 'draft,draft'); assert.equal(reasons(s), '');
  s = newSplit(); v = seen(s);
  await pair('cancel, then a post that waited: refused', cancel(s, ADMIN, 'w3'), ADMIN, { sql: post(s, REPA, 'w3-post', v), key: 'w3-post' }, REPA, lost(/No invoices found|INVOICE_CHANGED/));
  assert.equal(state(s), 'draft-gone,draft-gone');
  s = newSplit(); v = seen(s);
  await pair('post, then a cancel that waited: refused, both stay posted', post(s, REPA, 'w4', v), REPA, { sql: cancel(s, ADMIN, 'w4-cancel', { versions: v }), key: 'w4-cancel' }, ADMIN, lost(/SPLIT_CANCEL_POSTED/));
  assert.equal(state(s), 'posted,posted');
  s = newSplit(); v = seen(s);
  await pair('two admins cancel: the second finds nothing left, one reason each', cancel(s, ADMIN, 'w5', { reason: 'first' }), ADMIN, { sql: cancel(s, ADMIN2, 'w5-second', { versions: v, reason: 'second' }), key: 'w5-second' }, ADMIN2, lost(/SPLIT_CANCEL_NOTHING_LEFT/));
  assert.equal(reasons(s), 'first|first');
  s = newSplit(); v = seen(s);
  await pair('the same request twice at once: one cancel, the same answer', cancel(s, ADMIN, 'w6-same'), ADMIN, { sql: cancel(s, ADMIN, 'w6-same', { versions: v }), key: 'w6-same' }, ADMIN, (y) => { assert.equal(y.code, 0, y.out); assert.match(y.out, /"cancelled_count": 2/); });
  assert.equal(audits(s), '2');
  s = newSplit(); v = seen(s);
  await pair('cancel, then a delete of one invoice that waited: nothing left to delete, each invoice is cancelled once', cancel(s, ADMIN, 'w7'), ADMIN, { sql: remove([s.ids[0]], ADMIN2, 'w7-delete'), key: 'w7-delete' }, ADMIN2, (y) => { assert.equal(y.code, 0, y.out); assert.match(y.out, /\n0\s*$/); });
  assert.equal(audits(s), '2');
  s = newSplit(); v = seen(s);
  await pair('cancel, then a void of one invoice that waited: that deleted invoice is marked cancelled as today, and the split stays closed', cancel(s, ADMIN, 'w7b'), ADMIN, { sql: `SELECT public.void_invoice('${s.ids[0]}', 'proof', 'w7b-void')::text;`, key: 'w7b-void' }, ADMIN2, (y) => assert.equal(y.code, 0, y.out));
  assert.match(state(s), /cancelled-gone/); assert.match(state(s), /draft-gone/);
  refusedProbe(again(s, 'w7b-save'), CLOSED, REPA);
  s = newSplit(); v = seen(s);
  // An amount changed underneath without the group lock is seen after the wait too.
  const edit = spawnRaw(`UPDATE public.invoice_items SET description = 'changed' WHERE invoice_id = '${s.ids[0]}'; SELECT pg_sleep(4);`);
  await pause(1500);
  const late = session(cancel(s, ADMIN, 'w8-cancel', { versions: v }), ADMIN);
  await pause(1000);
  assert.equal(waiting('w8-cancel'), '1');
  await edit;
  lost(CHANGED)(await late);
  console.log('[race] a line changed while the cancel waited: refused');
  // An admin turned off, or a rep turned off, while waiting.
  for (const [who, key, sql, want] of [[ADMIN2, 'w9-cancel', cancel(s, ADMIN2, 'w9-cancel'), /admin/i], [REPA, 'w9-save', again(s, 'w9-save'), NOT_OWNED]]) {
    const hold = session(`SELECT pg_advisory_xact_lock(hashtextextended('${s.group}', 0)); SELECT pg_sleep(5);`, ADMIN);
    await pause(1500);
    const l = session(sql, who);
    await pause(1200);
    assert.equal(waiting(key), '1');
    if (who === ADMIN2) raw(`UPDATE public.profiles SET is_active = false WHERE id = '${who}';`);
    else raw(`UPDATE public.invoices SET salesman_id = '${REPB}' WHERE field_app_billing_set_id = '${s.set}';`);
    await hold;
    lost(want)(await l);
    raw(`UPDATE public.profiles SET is_active = true WHERE id = '${ADMIN2}'; UPDATE public.invoices SET salesman_id = '${REPA}' WHERE field_app_billing_set_id = '${s.set}';`);
  }
  assert.equal(state(s), 'draft,draft');
  console.log('[race] an admin turned off, or a split handed to another rep, during the wait: refused');
}
// A committed session as postgres, triggers off.
function spawnRaw(sql) {
  return new Promise((resolve) => {
    const c = spawn('docker', [...psqlArgs('supabase_admin'), '-A', '-t'], { cwd: ROOT });
    c.on('close', resolve);
    c.stdin.end(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
  });
}

const shape = () => scalar(`SELECT (SELECT string_agg(p.oid::regprocedure::text || md5(p.prosrc) || p.prosecdef::text || p.proconfig::text || p.proacl::text || coalesce(obj_description(p.oid, 'pg_proc'), ''), ' ' ORDER BY p.oid::regprocedure::text) FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('save_field_app_split_invoice', 'cancel_field_app_split_draft', '_refuse_split_draft_removal', 'delete_invoices'))
  || (SELECT string_agg(pg_get_triggerdef(oid), ' ' ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'public.invoices'::regclass AND NOT tgisinternal)
  || (SELECT string_agg(polname || polcmd::text || pg_get_expr(polwithcheck, polrelid), ' ' ORDER BY polname) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polwithcheck IS NOT NULL);`);

async function main() {
  buildContainer();
  seed();
  const old = closedSplits();
  beforeCases(old);
  const beforeShape = shape();
  stageText('candidate.sql', lf(CANDIDATE));
  stageText('reverse.sql', lf(REVERSE));
  const refused = (breakIt, mend, why) => {
    psql(breakIt);
    const r = apply('candidate.sql');
    assert.notEqual(r.status, 0);
    assert.match(r.output, why);
    psql(mend);
    assert.equal(shape(), beforeShape);
  };
  const bodyOf = (signature) => docker([...psqlArgs(), '-A', '-t'], { input: `SELECT pg_get_functiondef('public.${signature}'::regprocedure);` }).stdout.trim() + ';';
  for (const signature of ['save_field_app_split_invoice(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text)', '_save_field_app_split_invoice_impl(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text,text)', 'delete_invoices(uuid[],uuid,text)', '_invoice_post_version(uuid)', 'require_admin()']) {
    const was = bodyOf(signature);
    refused(was.replace('$function$', () => '$function$\n-- altered'), was, /is not the reviewed function/);
  }
  refused('GRANT UPDATE ON public.invoices TO authenticated;', 'REVOKE UPDATE ON public.invoices FROM authenticated;', /can write invoices directly/);
  const policy = scalar("SELECT pg_get_expr(polwithcheck, polrelid) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert';");
  refused('ALTER POLICY activity_insert ON public.activity_feed WITH CHECK (performed_by = (SELECT auth.uid()));', `ALTER POLICY activity_insert ON public.activity_feed WITH CHECK (${policy});`, /activity_insert is not the/);
  const single = docker([...psqlArgs(), '-f', '/tmp/candidate.sql'], { allowFailure: true });
  assert.match(`${single.stdout}${single.stderr}`, /NOT_IN_TRANSACTION/);
  assert.equal(shape(), beforeShape);
  assert.match(apply('reverse.sql').output, /not in place/);
  const r = apply('candidate.sql');
  assert.equal(r.status, 0, r.output);
  assert.match(apply('candidate.sql').output, /already applied/);
  console.log('[prover] candidate applied once; a second apply, a changed function or policy, running it statement by statement and an early reverse are refused');

  saveCases(old);
  cancelCases();
  timelineCases();
  await raceCases();

  const loose = docker([...psqlArgs(), '-f', '/tmp/reverse.sql'], { allowFailure: true });
  assert.match(`${loose.stdout}${loose.stderr}`, /run this file as one transaction/);
  const rows = all();
  const back = apply('reverse.sql');
  assert.equal(back.status, 0, back.output);
  assert.equal(shape(), beforeShape);
  assert.equal(all(), rows);
  okProbe(again(old.voided, 'u1'), REPA);
  assert.match(apply('reverse.sql').output, /not in place/);
  assert.equal(apply('candidate.sql').status, 0);
  console.log('[reverse] the earlier function, comment and grants come back exactly, the Timeline rule never changed, no row changes, and the change can be applied again');
  console.log('SPLIT_DRAFT_CANCEL_PROOF_PASS');
}

try { await main(); }
finally { if (!KEEP) docker(['rm', '-f', NAME], { allowFailure: true }); }
