#!/usr/bin/env node
/**
 * Real-schema proof for 20270509150000_cancel_quick_delivery_with_draft_invoice.sql (cancelling a quick delivery whose auto-created
 * order has an open draft invoice with money on it works, instead of failing with ORDER_INVOICE_TERMINAL).
 *
 * Builds the checked-in production schema baseline in a network-disabled Supabase PostgreSQL 17 container, replays every
 * post-baseline migration before the candidate (harness from prove-delivery-orders-rep-real-schema.mjs), shows the failure,
 * applies the candidate, then checks each case through the real functions as signed-in users.
 *
 * Run: node scripts/smoke/prove-cancel-quick-delivery-invoice-real-schema.mjs   (needs Docker)
 * Prints CANCEL_QUICK_DELIVERY_INVOICE_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Always a disposable container this run creates (no reuse of another container or database: Sol r1).
const NAME = `crx-cancel-qd-inv-${process.pid}-${Date.now().toString(36)}`;
const DB = 'postgres';
const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.143';
const BASELINE = path.join(ROOT, 'supabase', 'baselines');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270509150000_cancel_quick_delivery_with_draft_invoice.sql');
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
const ADMIN = id('a1'), REPA = id('a2'), REPB = id('a3'), CUST = id('c1'), CUST2 = id('c2'), PROD = id('d1');
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
let seq = 0;
const next = () => { seq += 1; return seq; };

// One quick delivery with its own order (rep = null or a rep), returning the ids used.
function quick(rep = null, status = 'scheduled') {
  const k = next(), hex = k.toString(16).padStart(2, '0');
  const o = { n: k, order: id(`e${hex}`), item: id(`b${hex}`), del: id(`f${hex}`), name: `QD-${k}` };
  raw(`INSERT INTO public.orders (id, order_number, customer_id, status, salesman_id) VALUES ('${o.order}', 'ORD-${o.name}', '${CUST}', 'confirmed', ${rep ? `'${rep}'` : 'NULL'});
    INSERT INTO public.order_items (id, order_id, product_id, product_name, unit_size, total_units_needed, quantity_delivered, quantity_remaining, price_per_unit, cost_per_unit)
      VALUES ('${o.item}', '${o.order}', '${PROD}', 'Prod', 'Gal', 3, 0, 3, 10, 8);
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, status, is_quick_delivery, scheduled_date, delivery_notes)
      VALUES ('${o.del}', '${o.name}', '${o.order}', '${CUST}', '${ADMIN}', '${status}', true, ${TODAY}, 'quick');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size) VALUES ('${o.del}', '${o.item}', '${PROD}', 3, 'Gal');`);
  return o;
}
// An open invoice on that order/delivery, with money set directly (as live has it).
function invoice(o, { status = 'draft', cents = 3099, paid = 0, prepay = 0, writeOff = 0, credit = 0, group = null, customer = CUST, tag = 'I', onDelivery = true, by = ADMIN } = {}) {
  const inv = id('1' + next().toString(16).padStart(3, '0'));
  const num = `INV-${o.name}-${seq}`;
  raw(`INSERT INTO public.invoices (id, invoice_number, order_id, delivery_id, customer_id, invoice_type, status, invoice_date, created_by, salesman_id, invoice_group_id, posted_at)
      VALUES ('${inv}', '${num}', '${o.order}', ${onDelivery ? `'${o.del}'` : 'NULL'}, '${customer}', 'chemical_sale', '${status}', CURRENT_DATE, '${by}', NULL, ${group ? `'${group}'` : 'NULL'}, ${status === 'posted' ? 'now()' : 'NULL'});
    UPDATE public.invoices SET total_amount_cents = ${cents}, paid_amount_cents = ${paid}, prepay_applied_cents = ${prepay}, write_off_cents = ${writeOff}, credit_applied_cents = ${credit} WHERE id = '${inv}';
    ${group ? `INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents) VALUES ('${o.order}', '${customer}', '[PROVER] payer', 40, 0);
      INSERT INTO public.split_invoice_provenance (invoice_id, order_id, invoice_group_id, customer_id, invoice_type, season, total_amount_cents, content_claim, created_by)
      SELECT id, order_id, invoice_group_id, customer_id, invoice_type, season, ${cents}, '{}'::jsonb, '${ADMIN}' FROM public.invoices WHERE id = '${inv}';` : ''}`);
  return { id: inv, num };
}
const cancel = (d, who, key) => `SELECT public.cancel_delivery('${d}', 'proof', '${who}', ${key ? `'${key}'` : 'NULL'})::json ->> 'success';`;
const bulk = (ds, who, key) => `SELECT public.batch_cancel_deliveries(ARRAY[${ds.map((d) => `'${d}'`).join(',')}]::uuid[], 'proof', '${who}', '${key}')::text;`;
const state = (o) => scalar(`SELECT d.status || '/' || ord.status FROM public.deliveries d JOIN public.orders ord ON ord.id = d.order_id WHERE d.id = '${o.del}'`);
const invState = (i) => scalar(`SELECT status || ':' || total_amount_cents || ':' || paid_amount_cents || ':' || prepay_applied_cents || ':' || write_off_cents || ':' || credit_applied_cents FROM public.invoices WHERE id = '${i.id}'`);
const auditTotal = (i) => scalar(`SELECT coalesce(string_agg((old_values ->> 'total_cents') || '/' || total_impact_cents, ',' ORDER BY created_at), '') FROM public.financial_audit_log WHERE entity_type = 'invoice' AND entity_id = '${i.id}' AND operation_type = 'invoice_cancelled'`);

function seed() {
  const people = [[ADMIN, 'admin'], [REPA, 'sales_rep'], [REPB, 'sales_rep']];
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${people.map(([u, role]) => `('${u}', '${u}@example.invalid', '{"full_name":"[PROVER] ${u.slice(-2)}","role":"${role}"}'::jsonb)`).join(', ')};`);
  raw(`${people.map(([u, role]) => `UPDATE public.profiles SET role = '${role}', is_active = true, denied_pages = '{}' WHERE id = '${u}';`).join('\n')}
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${CUST}', '[PROVER] Farm', true), ('${CUST2}', '[PROVER] Farm Two', true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit, rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PROD}', '[PROVER] Prod', 'CQD-1', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 16, 8, 10, 10, 10, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${PROD}', 'Main Warehouse', 'Gal', 500, 600, 0);`);
}

let cases;
function setupCases() {
  const one = quick(); one.inv = invoice(one);
  const many = quick(); many.invs = [invoice(many, { cents: 1000 }), invoice(many, { cents: 2500 }), invoice(many, { status: 'unposted', cents: 700 }),
    invoice(many, { cents: 4200, group: id('9a'), customer: CUST2 }), invoice(many, { cents: 0 })];
  const repOwn = quick(REPA); repOwn.inv = invoice(repOwn, { cents: 1500, by: REPA });
  const repAdminMade = quick(REPA); repAdminMade.inv = invoice(repAdminMade, { cents: 1550 });
  const repOther = quick(REPB); repOther.inv = invoice(repOther, { cents: 1500 });
  const money = ['paid', 'prepay', 'writeOff', 'credit'].map((k) => { const o = quick(); o.kind = k; o.inv = invoice(o, { cents: 5000, [k]: 100 }); return o; });
  const bulkA = quick(); bulkA.inv = invoice(bulkA, { cents: 1111 });
  const bulkB = quick(); bulkB.inv = invoice(bulkB, { cents: 2222 });
  const retry = quick(); retry.inv = invoice(retry, { cents: 3333 });
  const posted = quick(); posted.inv = invoice(posted, { status: 'posted', cents: 4444, onDelivery: false }); posted.draft = invoice(posted, { cents: 555 });
  // An order that stays open: a second live delivery on it.
  const open = quick(); open.inv = invoice(open, { cents: 6666 });
  raw(`INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, status, is_quick_delivery, scheduled_date)
    VALUES ('${id('fe')}', 'QD-SIBLING', '${open.order}', '${CUST}', '${ADMIN}', 'scheduled', false, ${TODAY});
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size) VALUES ('${id('fe')}', '${open.item}', '${PROD}', 1, 'Gal');`);
  const splitMoney = quick(); splitMoney.inv = invoice(splitMoney, { cents: 2000, paid: 50, group: id('9b'), customer: CUST2 });
  // Unposted (posted once, then reversed) invoices: a rep's cancel goes through and admins are told; an admin's sends no notice.
  const repUnposted = quick(REPA); repUnposted.invs = [invoice(repUnposted, { cents: 800, by: REPA }), invoice(repUnposted, { status: 'unposted', cents: 900, by: REPA })];
  const repBulkOk = quick(REPA); repBulkOk.inv = invoice(repBulkOk, { cents: 1200, by: REPA });
  const repBulkUn = quick(REPA); repBulkUn.inv = invoice(repBulkUn, { status: 'unposted', cents: 1300, by: REPA });
  const adminUnposted = quick(REPA); adminUnposted.invs = [invoice(adminUnposted, { cents: 810 }), invoice(adminUnposted, { status: 'unposted', cents: 910 })];
  const repOpenUn = quick(REPA); repOpenUn.inv = invoice(repOpenUn, { status: 'unposted', cents: 1400, by: REPA });
  raw(`INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, status, is_quick_delivery, scheduled_date)
    VALUES ('${id('fd')}', 'QD-SIBLING2', '${repOpenUn.order}', '${CUST}', '${ADMIN}', 'scheduled', false, ${TODAY});
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size) VALUES ('${id('fd')}', '${repOpenUn.item}', '${PROD}', 1, 'Gal');`);
  // An unassigned order whose draft invoice is assigned to another rep.
  const repOtherInv = quick(); repOtherInv.inv = invoice(repOtherInv, { cents: 1500 });
  raw(`UPDATE public.invoices SET salesman_id = '${REPB}' WHERE id = '${repOtherInv.inv.id}';`);
  // A rep's bulk cancel of a sibling delivery and the quick delivery: the first leaves the order open and cancels the unposted order-level invoice, the last closes the order.
  const repBatchUn = quick(REPA); repBatchUn.inv = invoice(repBatchUn, { status: 'unposted', cents: 1700, onDelivery: false, by: REPA });
  raw(`INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, status, is_quick_delivery, scheduled_date)
    VALUES ('${id('fc')}', 'QD-SIBLING3', '${repBatchUn.order}', '${CUST}', '${ADMIN}', 'scheduled', false, ${TODAY});
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size) VALUES ('${id('fc')}', '${repBatchUn.item}', '${PROD}', 1, 'Gal');`);
  // Same bulk shape, a draft order-level invoice assigned to another rep on an unassigned order.
  const repBatchOther = quick(); repBatchOther.inv = invoice(repBatchOther, { cents: 1800, onDelivery: false });
  raw(`UPDATE public.invoices SET salesman_id = '${REPB}' WHERE id = '${repBatchOther.inv.id}';
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, status, is_quick_delivery, scheduled_date)
    VALUES ('${id('fb')}', 'QD-SIBLING4', '${repBatchOther.order}', '${CUST}', '${ADMIN}', 'scheduled', false, ${TODAY});
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size) VALUES ('${id('fb')}', '${repBatchOther.item}', '${PROD}', 1, 'Gal');`);
  // A protected (unposted) invoice tied to the earlier sibling delivery, plus a plain draft of the rep's own on the quick delivery.
  const repTied = quick(REPA); repTied.inv = invoice(repTied, { status: 'unposted', cents: 1900, onDelivery: false, by: REPA }); repTied.own = invoice(repTied, { cents: 450, by: REPA });
  raw(`INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, status, is_quick_delivery, scheduled_date)
    VALUES ('${id('fa')}', 'QD-SIBLING5', '${repTied.order}', '${CUST}', '${ADMIN}', 'scheduled', false, ${TODAY});
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size) VALUES ('${id('fa')}', '${repTied.item}', '${PROD}', 1, 'Gal');
    UPDATE public.invoices SET delivery_id = '${id('fa')}' WHERE id = '${repTied.inv.id}';`);
  // Header money is zero, but a prepay application still points at the draft (a legacy shape).
  const legacyPrepay = quick(); legacyPrepay.inv = invoice(legacyPrepay, { cents: 2100 });
  raw(`INSERT INTO public.prepay_credits (id, customer_id, original_amount_cents, balance_cents) VALUES ('${id('99')}', '${CUST}', 500, 0);
    INSERT INTO public.prepay_applications (prepay_credit_id, invoice_id, applied_amount_cents) VALUES ('${id('99')}', '${legacyPrepay.inv.id}', 500);`);
  // An active payment allocation that names only an invoice line (invoice_id empty), header money zero.
  const legacyLine = quick(); legacyLine.inv = invoice(legacyLine, { cents: 2200 });
  raw(`INSERT INTO public.invoice_items (id, invoice_id, description) VALUES ('${id('98')}', '${legacyLine.inv.id}', 'line');
    INSERT INTO public.allocation_sets (id, entity_type, entity_id, is_active, payment_date) VALUES ('${id('97')}', 'payment', '${id('96')}', true, CURRENT_DATE);
    INSERT INTO public.invoice_line_allocations (allocation_set_id, invoice_item_id, bill_to_customer_id, split_percentage, amount_cents) VALUES ('${id('97')}', '${id('98')}', '${CUST}', 100, 500);`);
  // An active credit-memo application on the draft, header money zero.
  const legacyCredit = quick(); legacyCredit.inv = invoice(legacyCredit, { cents: 2300 }); const memoHolder = quick(); memoHolder.inv = invoice(memoHolder, { cents: 100 });
  raw(`INSERT INTO public.credit_memo_applications (credit_memo_id, target_invoice_id, amount_cents, applied_by) VALUES ('${memoHolder.inv.id}', '${legacyCredit.inv.id}', 500, '${ADMIN}');`);
  // An active payment allocation whose only tie to the draft is the older split_invoice_id link (the line it names is on another invoice).
  const legacySplit = quick(); legacySplit.inv = invoice(legacySplit, { cents: 2400 });
  raw(`INSERT INTO public.allocation_sets (id, entity_type, entity_id, is_active, payment_date) VALUES ('${id('95')}', 'payment', '${id('94')}', true, CURRENT_DATE);
    INSERT INTO public.invoice_line_allocations (allocation_set_id, invoice_id, split_invoice_id, bill_to_customer_id, split_percentage, amount_cents) VALUES ('${id('95')}', '${memoHolder.inv.id}', '${legacySplit.inv.id}', '${CUST}', 100, 500);`);
  // An active write-off record on the draft, header money zero.
  const legacyWriteOff = quick(); legacyWriteOff.inv = invoice(legacyWriteOff, { cents: 2450 });
  raw(`INSERT INTO public.write_offs (invoice_id, customer_id, amount_cents, kind, reason, created_by) VALUES ('${legacyWriteOff.inv.id}', '${CUST}', 500, 'write_off', 'proof', '${ADMIN}');`);
  // A paid draft on an order that stays open.
  const openMoney = quick(REPA); openMoney.inv = invoice(openMoney, { cents: 2600, paid: 100, by: REPB });
  raw(`INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, status, is_quick_delivery, scheduled_date)
    VALUES ('${id('f9')}', 'QD-SIBLING6', '${openMoney.order}', '${CUST}', '${ADMIN}', 'scheduled', false, ${TODAY});
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size) VALUES ('${id('f9')}', '${openMoney.item}', '${PROD}', 1, 'Gal');`);
  // Two sessions at once: a payment recorded while a cancel waits, and two cancels of one delivery.
  const racePay = quick(REPA); racePay.inv = invoice(racePay, { cents: 2700 });
  const raceTwice = quick(REPA); raceTwice.inv = invoice(raceTwice, { cents: 1234567 });
  cases = { legacyWriteOff, legacySplit, openMoney, racePay, raceTwice, legacyCredit, legacyLine, legacyPrepay, repAdminMade, repTied, repBatchOther, repBatchUn, repOtherInv, repUnposted, repBulkOk, repBulkUn, adminUnposted, repOpenUn, splitMoney, one, many, repOwn, repOther, money, bulkA, bulkB, retry, posted, open };
}

function beforeCase() {
  const r = probe(cancel(cases.one.del, ADMIN, 'before-1'), ADMIN);
  assert.notEqual(r.status, 0, 'before the fix the cancel must fail');
  assert.match(r.output, /ORDER_INVOICE_TERMINAL/);
  assert.equal(state(cases.one), 'scheduled/confirmed');
  console.log('[before] a quick delivery whose order has a $30.99 draft invoice fails with ORDER_INVOICE_TERMINAL (reproduced)');
}

function afterCases() {
  const c = cases;
  // 1. one draft, admin: cancelled at zero, original total in the audit row.
  assert.equal(committed(cancel(c.one.del, ADMIN, 'k-one'), ADMIN), 'true');
  
  assert.equal(state(c.one), 'cancelled/cancelled');
  assert.equal(invState(c.one.inv), 'cancelled:0:0:0:0:0');
  assert.equal(auditTotal(c.one.inv), '3099/-3099');
  console.log('[case 1] one draft: delivery, order and invoice cancelled; invoice at zero; the audit row keeps 3099');

  // 2. several drafts, an unposted one, a bill-split one, an already-zero one.
  committed(cancel(c.many.del, ADMIN, 'k-many'), ADMIN);
  assert.equal(state(c.many), 'cancelled/cancelled');
  for (const i of c.many.invs) assert.match(invState(i), /^cancelled:0:0:0:0:0$/);
  assert.equal(auditTotal(c.many.invs[0]), '1000/-1000');
  assert.equal(auditTotal(c.many.invs[2]), '700/0');
  assert.equal(auditTotal(c.many.invs[3]), '4200/-4200');
  assert.equal(n('SELECT count(*) FROM public.split_invoice_mutation_claims'), 0, 'no claim is left behind');
  assert.equal(n(`SELECT count(*) FROM public.split_invoice_provenance p JOIN public.invoices i ON i.id = p.invoice_id WHERE p.invoice_id = '${c.many.invs[3].id}' AND p.total_amount_cents = i.total_amount_cents`), 1, 'provenance matches the cancelled split draft');
  console.log('[case 2] several drafts, an unposted one and a bill-split one all end cancelled at zero, each audit row keeps its total');

  // 3. rep checks of 20270501090000 still hold.
  refusedProbe(cancel(c.repOther.del, REPA, 'k-other'), /DELIVERY_OTHER_REP/, REPA);
  assert.equal(state(c.repOther), 'scheduled/confirmed'); assert.equal(invState(c.repOther.inv), 'draft:1500:0:0:0:0');
  committed(cancel(c.repOwn.del, REPA, 'k-own'), REPA);
  assert.equal(state(c.repOwn), 'cancelled/cancelled'); assert.equal(invState(c.repOwn.inv), 'cancelled:0:0:0:0:0');
  console.log('[case 3] a rep cancels a quick delivery on their own order; another rep\'s is refused and nothing changes');

  // 4. money on the draft is never wiped: refused, whole cancel rolled back, clear wording.
  for (const o of c.money) {
    refusedProbe(cancel(o.del, ADMIN, `k-m-${o.kind}`), /DELIVERY_CANCEL_INVOICE_HAS_APPLIED_MONEY/, ADMIN);
    assert.equal(state(o), 'scheduled/confirmed');
    assert.match(invState(o.inv), /^draft:5000:/);
    assert.equal(auditTotal(o.inv), '');
  }
  refusedProbe(cancel(c.splitMoney.del, ADMIN, 'k-split-money'), /DELIVERY_CANCEL_INVOICE_HAS_APPLIED_MONEY/, ADMIN);
  assert.equal(state(c.splitMoney), 'scheduled/confirmed'); assert.match(invState(c.splitMoney.inv), /^draft:2000:50:/);
  assert.equal(n('SELECT count(*) FROM public.split_invoice_mutation_claims'), 0);
  console.log('[case 4] a draft with a payment, prepay, write-off or credit refuses the cancel with the new message; nothing changes');

  // 5. bulk cancel.
  assert.equal(committed(bulk([c.bulkA.del, c.bulkB.del], ADMIN, 'k-bulk'), ADMIN), '2');
  for (const o of [c.bulkA, c.bulkB]) { assert.equal(state(o), 'cancelled/cancelled'); assert.equal(invState(o.inv), 'cancelled:0:0:0:0:0'); }
  assert.equal(auditTotal(c.bulkA.inv), '1111/-1111'); assert.equal(auditTotal(c.bulkB.inv), '2222/-2222');
  console.log('[case 5] bulk cancel of two quick deliveries cancels both orders and zeroes both drafts');

  // 6. retry with the same key after the first committed: the saved answer, no second audit row.
  committed(cancel(c.retry.del, ADMIN, 'k-retry'), ADMIN);
  const again = committed(cancel(c.retry.del, ADMIN, 'k-retry'), ADMIN);
  assert.equal(again, 'true');
  assert.equal(auditTotal(c.retry.inv), '3333/-3333');
  assert.equal(invState(c.retry.inv), 'cancelled:0:0:0:0:0');
  console.log('[case 6] a retry with the same key returns the saved answer; still one audit row, original total kept');

  // 7. a posted order-level invoice is left alone (admins are told); the draft beside it is zeroed.
  committed(cancel(c.posted.del, ADMIN, 'k-posted'), ADMIN);
  assert.equal(invState(c.posted.inv), 'posted:4444:0:0:0:0');
  assert.equal(invState(c.posted.draft), 'cancelled:0:0:0:0:0');
  assert.ok(n(`SELECT count(*) FROM public.notifications WHERE notification_type = 'invoice_review' AND related_entity_id = '${c.posted.inv.id}'`) >= 1);
  console.log('[case 7] a posted invoice stays posted and admins are told; the draft beside it is cancelled at zero');

  // 8. an order that stays open (another live delivery): the invoice branch is as before, money kept.
  committed(cancel(c.open.del, ADMIN, 'k-open'), ADMIN);
  assert.equal(scalar(`SELECT status FROM public.orders WHERE id = '${c.open.order}'`) !== 'cancelled', true);
  assert.equal(invState(c.open.inv), 'cancelled:6666:0:0:0:0');
  console.log('[case 8] when the order stays open the draft is cancelled exactly as before (money untouched)');
}

// The notices admins got about an invoice a rep's cancel took along: "who got it: message", one per row.
const notices = (i) => scalar(`SELECT coalesce(string_agg(user_id || ': ' || message, ' | '), '') FROM public.notifications WHERE title = 'Invoice Cancelled With Delivery' AND related_entity_id = '${i.id}'`);
function told(i, dollars, why) {
  const text = notices(i);
  assert.equal(text.split(' | ').length, 1, text);
  assert.ok(text.startsWith(`${ADMIN}: `), text);
  assert.ok(text.includes(`Invoice ${i.num} for $${dollars} was cancelled with it. ${why}`), text);
}
const UNPOSTED = 'It had been posted before and then unposted.', OTHERS = 'It belonged to someone else.';
function refusedForMoney(o, who, key) {
  const before = invState(o.inv);
  const r = probe(cancel(o.del, who, key), who);
  assert.notEqual(r.status, 0, r.output); assert.match(r.output, /DELIVERY_CANCEL_INVOICE_HAS_APPLIED_MONEY/);
  assert.ok(!r.output.includes(o.inv.num), 'the refusal names no invoice');
  assert.equal(state(o), 'scheduled/confirmed'); assert.equal(invState(o.inv), before);
}

function unpostedCases() {
  const c = cases;
  // 10. a rep's own draft plus an unposted one: both cancelled, admins told about the unposted one only.
  committed(cancel(c.repUnposted.del, REPA, 'k-rep-un'), REPA);
  assert.equal(state(c.repUnposted), 'cancelled/cancelled');
  for (const i of c.repUnposted.invs) assert.equal(invState(i), 'cancelled:0:0:0:0:0');
  assert.equal(auditTotal(c.repUnposted.invs[0]), '800/-800'); assert.equal(auditTotal(c.repUnposted.invs[1]), '900/0');
  assert.equal(notices(c.repUnposted.invs[0]), ''); told(c.repUnposted.invs[1], '9.00', UNPOSTED);
  // The same key again: the saved answer, no second notice.
  committed(cancel(c.repUnposted.del, REPA, 'k-rep-un'), REPA); told(c.repUnposted.invs[1], '9.00', UNPOSTED);
  // 11. a bulk cancel by a rep, one plain and one unposted.
  assert.equal(committed(bulk([c.repBulkOk.del, c.repBulkUn.del], REPA, 'k-rep-bulk-un'), REPA), '2');
  for (const o of [c.repBulkOk, c.repBulkUn]) { assert.equal(state(o), 'cancelled/cancelled'); assert.equal(invState(o.inv), 'cancelled:0:0:0:0:0'); }
  assert.equal(notices(c.repBulkOk.inv), ''); told(c.repBulkUn.inv, '13.00', UNPOSTED);
  // 12. an admin's own cancel of the same mix sends no such notice.
  committed(cancel(c.adminUnposted.del, ADMIN, 'k-admin-un'), ADMIN);
  assert.equal(state(c.adminUnposted), 'cancelled/cancelled');
  for (const i of c.adminUnposted.invs) { assert.equal(invState(i), 'cancelled:0:0:0:0:0'); assert.equal(notices(i), ''); }
  assert.equal(auditTotal(c.adminUnposted.invs[1]), '910/0');
  // 13. the order stays open: the invoice is cancelled with its total kept, and admins are told.
  committed(cancel(c.repOpenUn.del, REPA, 'k-rep-open-un'), REPA);
  assert.equal(invState(c.repOpenUn.inv), 'cancelled:1400:0:0:0:0'); told(c.repOpenUn.inv, '14.00', UNPOSTED);
  console.log('[cases 10-13] a rep cancels with an unposted invoice (one, bulk, order left open): it goes through, admins are told once with the amount; a plain draft or an admin sends none');
  // 15-16. bulk, the open-order sibling first: one notice each.
  assert.equal(committed(bulk([id('fc'), c.repBatchUn.del], REPA, 'k-rep-batch-un'), REPA), '2');
  assert.equal(state(c.repBatchUn), 'cancelled/cancelled'); assert.equal(invState(c.repBatchUn.inv), 'cancelled:1700:0:0:0:0'); told(c.repBatchUn.inv, '17.00', UNPOSTED);
  assert.equal(committed(bulk([id('fb'), c.repBatchOther.del], REPA, 'k-rep-batch-other'), REPA), '2');
  assert.equal(state(c.repBatchOther), 'cancelled/cancelled'); told(c.repBatchOther.inv, '18.00', OTHERS);
  // 17. the protected invoice belongs to the earlier delivery, in either order.
  // The app allows three bulk cancels a minute for one person; forget the earlier cases' ones.
  raw(`UPDATE public.rate_limits SET window_start = window_start - interval '1 day' WHERE action_name = 'batch_cancel_deliveries';`);
  okProbe(bulk([c.repTied.del, id('fa')], REPA, 'k-rep-tied-b'), REPA);
  committed(bulk([id('fa'), c.repTied.del], REPA, 'k-rep-tied-a'), REPA);
  assert.equal(state(c.repTied), 'cancelled/cancelled'); assert.equal(invState(c.repTied.inv), 'cancelled:1900:0:0:0:0'); assert.equal(invState(c.repTied.own), 'cancelled:0:0:0:0:0');
  told(c.repTied.inv, '19.00', UNPOSTED); assert.equal(notices(c.repTied.own), '');
  console.log('[cases 15-17] bulk cancels that reach the protected invoice through another delivery go through, one notice each');
  // 14, 18. someone else's draft: made by the office, or assigned to another rep.
  committed(cancel(c.repAdminMade.del, REPA, 'k-admin-made'), REPA);
  assert.equal(invState(c.repAdminMade.inv), 'cancelled:0:0:0:0:0'); told(c.repAdminMade.inv, '15.50', OTHERS);
  committed(cancel(c.repOtherInv.del, REPA, 'k-other-inv'), REPA);
  assert.equal(invState(c.repOtherInv.inv), 'cancelled:0:0:0:0:0'); told(c.repOtherInv.inv, '15.00', OTHERS);
  assert.equal(notices(c.repOwn.inv), '', 'a rep\'s own draft sends no notice');
  console.log('[cases 14, 18] a draft the office made or another rep holds is cancelled and admins are told; a rep\'s own draft sends nothing');
  // 19-23. recorded money blocks the cancel, for everyone, however it is tied, also when the order stays open.
  for (const [o, who] of [[c.legacyPrepay, ADMIN], [c.legacyLine, ADMIN], [c.legacyCredit, ADMIN], [c.legacySplit, ADMIN], [c.legacyWriteOff, ADMIN], [c.openMoney, ADMIN], [c.openMoney, REPA]]) {
    refusedForMoney(o, who, `k-money-${o.n}-${who.slice(-2)}`);
    assert.equal(notices(o.inv), '');
  }
  console.log('[cases 19-23] a prepay, line-only, credit-memo, split-link or write-off record blocks the cancel, and so does a paid draft when the order stays open; the message names no invoice');
}

// A session as the database owner with triggers off, for a money write that lands at the same moment.
function ownerSession(sql) {
  return new Promise((resolve) => {
    const c = spawn('docker', psqlArgs('supabase_admin'), { cwd: ROOT });
    let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => resolve({ code, out }));
    c.stdin.end(`SET session_replication_role = replica;\nBEGIN;\n${sql}\nCOMMIT;\n`);
  });
}

async function raceCases() {
  const c = cases;
  // 24. a payment is being recorded when the cancel arrives: the cancel is refused at once (retry), and the retry is refused for the payment.
  const [pay, late] = await Promise.all([
    ownerSession(`UPDATE public.invoices SET paid_amount_cents = 500 WHERE id = '${c.racePay.inv.id}'; SELECT pg_sleep(4);`),
    session(cancel(c.racePay.del, REPA, 'k-race-pay'), REPA, 1500),
  ]);
  assert.equal(pay.code, 0, pay.out); assert.notEqual(late.code, 0, late.out); assert.match(late.out, /ORDER_LIFECYCLE_BUSY_RETRY/);
  assert.equal(state(c.racePay), 'scheduled/confirmed'); assert.equal(invState(c.racePay.inv), 'draft:2700:500:0:0:0');
  refusedForMoney(c.racePay, REPA, 'k-race-pay'); assert.equal(notices(c.racePay.inv), '');
  // 25. two cancels at once with different keys: one goes through, one is refused, one notice.
  const both = await Promise.all([1, 2].map((k) => session(cancel(c.raceTwice.del, REPA, `k-race-${k}`), REPA)));
  assert.equal(both.filter((r) => r.code === 0).length, 1, JSON.stringify(both));
  assert.equal(state(c.raceTwice), 'cancelled/cancelled'); assert.equal(auditTotal(c.raceTwice.inv), '1234567/-1234567'); told(c.raceTwice.inv, '12,345.67', OTHERS);
  console.log('[cases 24-25] a payment landing at the same moment is kept and the cancel refused; two cancels at once give one cancel and one notice');
}

function messageCase() {
  const src = readFileSync(path.join(ROOT, 'src', 'lib', 'errorSanitizer.ts'), 'utf8');
  assert.match(src, /DELIVERY_CANCEL_INVOICE_HAS_APPLIED_MONEY/);
  console.log('[case 9] the app has plain wording for the new refusal');
}

async function main() {
  buildContainer();
  seed();
  setupCases();
  beforeCase();
  const beforeShape = scalar(`SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public._cancel_delivery_replay_impl_20261015(uuid,text,uuid,text)'::regprocedure`);
  stageText('candidate.sql', lf(CANDIDATE));
  // Refused, changing nothing, when the body or its grants are not as reviewed.
  psql('GRANT EXECUTE ON FUNCTION public._cancel_delivery_replay_impl_20261015(uuid,text,uuid,text) TO authenticated;');
  const grantRefused = apply('candidate.sql');
  assert.notEqual(grantRefused.status, 0); assert.match(grantRefused.output, /CANCEL_QUICK_DELIVERY_INVOICE_PREFLIGHT/);
  psql('REVOKE EXECUTE ON FUNCTION public._cancel_delivery_replay_impl_20261015(uuid,text,uuid,text) FROM authenticated;');
  const was = docker([...psqlArgs(), '-A', '-t'], { input: "SELECT pg_get_functiondef('public._cancel_delivery_replay_impl_20261015(uuid,text,uuid,text)'::regprocedure);" }).stdout.trim() + ';';
  psql(was.replace(/\bBEGIN\b/, 'BEGIN\n  -- altered'));
  const alteredRefused = apply('candidate.sql');
  assert.notEqual(alteredRefused.status, 0); assert.match(alteredRefused.output, /CANCEL_QUICK_DELIVERY_INVOICE_PREFLIGHT/);
  psql(was);
  assert.equal(scalar(`SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public._cancel_delivery_replay_impl_20261015(uuid,text,uuid,text)'::regprocedure`), beforeShape);
  const r = apply('candidate.sql');
  assert.equal(r.status, 0, r.output);
  const again = apply('candidate.sql');
  assert.notEqual(again.status, 0, 'a second apply must be refused');
  console.log('[prover] candidate applied once; changed body or grants refuse it; a second apply is refused');
  afterCases();
  unpostedCases();
  await raceCases();
  messageCase();
  console.log('CANCEL_QUICK_DELIVERY_INVOICE_PROOF_PASS');
}

try { await main(); }
finally { if (!KEEP) docker(['rm', '-f', NAME], { allowFailure: true }); }
