#!/usr/bin/env node
/**
 * Proof for 20270430160000_quick_delivery_roles (contract cases P1-P9,
 * docs/plans/2026-12-22-quick-delivery-roles-CONTRACT.md).
 *
 * Builds a disposable database (checked-in baseline + every migration before the candidate), records what the
 * previous version writes for each allowed role, applies the candidate the way the apply script sends it (one
 * message), and compares every row the same requests write in EVERY public table. Then it proves each refusal as
 * the signed-in `authenticated` caller, a role change during a real wait, the reverse file and a re-apply.
 * Never touches the live project (--network none). Prints QUICK_DELIVERY_ROLES_PROOF_PASS.
 *
 * While iterating: UNDO_PATHS_CONTAINER=<name> QUICK_ROLES_KEEP=1 leaves the database running, and
 * QUICK_ROLES_REUSE=1 then runs against it (remove it yourself by name).
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import {
  applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, id, NAME, psql, removeContainer,
  ROOT, scalar, seed, seedUsers, signIn, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270430160000_quick_delivery_roles.sql';
const STEM = path.basename(CANDIDATE, '.sql');
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE_PATH = path.join(ROOT, 'scripts', 'smoke', 'quick-delivery-roles-reverse.sql');
const reuse = process.env.QUICK_ROLES_REUSE === '1';
const keep = reuse || process.env.QUICK_ROLES_KEEP === '1';

const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;
const OFFICE = id('b1');
const OFF = { admin: id('b2'), rep: id('b3'), office: id('b4') }; // deactivated after seeding
const MOVED = id('b5'); // makes quick deliveries as a sales rep, then becomes a driver
const RACER = id('b6'); // a sales rep whose role changes while a request waits
const CUST = { plain: id('4c1'), limit: id('4c2'), other: id('4c3') };
const PROD = { full: id('4d1'), short: id('4d2'), noRow: id('4d3') };
const ALLOWED = { admin: ADMIN, sales_rep: REP, office: OFFICE };

let checks = 0;
function check(name, observed, expected) {
  assert.equal(observed, expected, name);
  checks += 1;
  console.log(`  PASS  ${name}: ${observed}`);
}
/** Only a signed-in admin may change a role or deactivate a user (_guard_profile_role_lock). */
const setProfile = (uid, change) => psql(`BEGIN; ${claims(ADMIN)} UPDATE public.profiles SET ${change} WHERE id = '${uid}'; COMMIT;`);
const fileArgs = (...flags) => ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags];

const items = (...lines) => `jsonb_build_array(${lines.map(([p, q]) => `jsonb_build_object('product_id', '${PROD[p]}', 'quantity', ${q})`).join(', ')})`;
const call = ({ cust = 'plain', lines = [['full', 2.5]], driver = `'${DRIVER}'`, key = null, skip = false, note = '[QDR] gate 4', performedBy = 'NULL', fn = 'create_quick_delivery' } = {}) =>
  `public.${fn}('${CUST[cust]}', ${items(...lines)}, ${driver}, DATE '2027-05-03', '${note}', ${performedBy}, ${key ? `'${key}'` : 'NULL'}, ${skip})`;

function seedFixtures() {
  const user = (uid, tag, role) => `('${uid}', 'qdr-${tag}@example.invalid', '{"full_name":"[QDR] ${tag}","role":"${role}"}'::jsonb)`;
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${user(OFFICE, 'office', 'office')},
    ${user(OFF.admin, 'off-admin', 'admin')}, ${user(OFF.rep, 'off-rep', 'sales_rep')}, ${user(OFF.office, 'off-office', 'office')},
    ${user(MOVED, 'moved', 'sales_rep')}, ${user(RACER, 'racer', 'sales_rep')} ON CONFLICT DO NOTHING;`);
  const product = (key, name) => `INSERT INTO public.products (id, product_name, unit_size, epa_registration, product_form, inventory_unit)
      VALUES ('${PROD[key]}', '[QDR] ${name}', 'Gal', '999999-99999', 'liquid', 'Gal');`;
  const priced = (key) => `jsonb_build_object('product_id', '${PROD[key]}', 'row_version', 1, 'pricing_mode', 'price_driven',
      'new_cost', '6.35', 'tier1_price', '10.15', 'tier2_price', '10.05', 'tier3_price', '9.95')`;
  seed('quick-delivery-roles', `INSERT INTO public.customers (id, farm_name, account_number, assigned_sales_rep, assigned_tier, credit_limit_cents, default_commission_split) VALUES
      ('${CUST.plain}', '[QDR] Plain Farm', '[QDR]-1', '${REP}', 1, 0, NULL),
      ('${CUST.limit}', '[QDR] Limit Farm', '[QDR]-2', '${REP}', 2, 100, '{"splits":[{"recipient":"[UNDO] Rep","percentage":60},{"recipient":"[UNDO] Admin","percentage":40}]}'),
      ('${CUST.other}', '[QDR] Other Farm', '[QDR]-3', '${MOVED}', 3, 0, NULL);
    ${product('full', 'Full')} ${product('short', 'Short')} ${product('noRow', 'No row')}
    DO $price$
    DECLARE v jsonb;
    BEGIN
      v := public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(${priced('full')}, ${priced('short')}, ${priced('noRow')}),
        '${ADMIN}', 'qdr-pricing-preview');
      PERFORM public.apply_product_pricing_change_set((v->>'change_set_id')::uuid, v->>'request_fingerprint', '${ADMIN}', 'qdr-pricing-apply');
    END
    $price$;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size) VALUES
      ('${PROD.full}', 'Main Warehouse', 500, 20, 'Gal'), ('${PROD.short}', 'Main Warehouse', 3, 2, 'Gal');`);
  for (const uid of Object.values(OFF)) setProfile(uid, 'is_active = false');
  // Every row of every public table, so nothing the request writes can be missed.
  psql(`CREATE SCHEMA IF NOT EXISTS undo_paths;
    CREATE OR REPLACE FUNCTION undo_paths.snap() RETURNS TABLE (tbl text, r jsonb) LANGUAGE plpgsql AS $snap$
    DECLARE t record;
    BEGIN
      FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY 1 LOOP
        RETURN QUERY EXECUTE format('SELECT %L::text, to_jsonb(x) FROM public.%I x', t.relname, t.relname);
      END LOOP;
    END
    $snap$;
    -- Rows added (+) or replaced (-) since qdr_before, with ids, document numbers and clock times named instead of shown.
    CREATE OR REPLACE FUNCTION undo_paths.written(res jsonb) RETURNS text LANGUAGE plpgsql AS $written$
    BEGIN
      RETURN (WITH d AS (
    SELECT '+' AS sign, a.tbl, a.r FROM (SELECT * FROM undo_paths.snap() EXCEPT SELECT * FROM qdr_before) a
    UNION ALL SELECT '-', b.tbl, b.r FROM (SELECT * FROM qdr_before EXCEPT SELECT * FROM undo_paths.snap()) b
  ), names AS (
    SELECT res->>k AS value, '<' || k || '>' AS label FROM unnest(ARRAY['order_id', 'delivery_id', 'invoice_id', 'order_number', 'delivery_number', 'invoice_number']) k WHERE res->>k IS NOT NULL
    UNION ALL SELECT oi.id::text, '<line ' || oi.sort_order || '>' FROM public.order_items oi WHERE oi.order_id = (res->>'order_id')::uuid
    UNION ALL SELECT ii.id::text, '<invoice line ' || ii.sort_order || '>' FROM public.invoice_items ii WHERE ii.invoice_id = (res->>'invoice_id')::uuid
    UNION ALL SELECT co.id::text, '<commission ' || co.split_percentage || '>' FROM public.commissions co WHERE co.order_id = (res->>'order_id')::uuid
  ), rows AS (
    SELECT d.sign, d.tbl, regexp_replace((SELECT q.t FROM (
        WITH RECURSIVE n AS (SELECT row_number() OVER (ORDER BY value) i, value, label FROM names),
          s(i, t) AS (SELECT 0::bigint, (CASE WHEN d.tbl IN ('orders', 'deliveries', 'invoices', 'order_items') THEN d.r ELSE d.r - 'id' END)::text
            UNION ALL SELECT n.i, replace(s.t, n.value, n.label) FROM s JOIN n ON n.i = s.i + 1)
        SELECT t FROM s ORDER BY i DESC LIMIT 1) q), '"\\d{4}-\\d\\d-\\d\\dT[0-9:.]+(\\+00:00|Z)?"', '"<time>"', 'g') AS t
      FROM d)
  SELECT string_agg(rows.sign || rows.tbl || rows.t, ' ' ORDER BY rows.tbl, rows.sign, rows.t) FROM rows);
    END
    $written$;`);
}

const SNAP = `(SELECT md5(string_agg(s.tbl || s.r::text, chr(10) ORDER BY s.tbl, s.r::text)) FROM undo_paths.snap() s)`;
const WRITTEN = 'undo_paths.written(r)';
const BEFORE = 'CREATE TEMP TABLE qdr_before ON COMMIT DROP AS SELECT * FROM undo_paths.snap();';
/** The result object with this run's ids and numbers reduced to present or missing. */
const RESULT = `(SELECT jsonb_object_agg(e.key, CASE WHEN e.key ~ '_(id|number)$' AND e.value <> 'null'::jsonb THEN to_jsonb('set'::text) ELSE e.value END) FROM jsonb_each(r) e)`;
/** `stmt` must raise: `t` gets sqlstate, message and detail. */
const caught = (stmt) => `BEGIN ${asUser(stmt)} t := 'NOT REFUSED'; EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS f1 = PG_EXCEPTION_DETAIL; t := SQLSTATE || ' ' || SQLERRM || CASE WHEN f1 <> '' THEN ' +detail' ELSE '' END; END;`;

const REQUESTS = {
  'with an invoice': { key: 'qdr-a' },
  'without an invoice, no driver, no key': { skip: true, driver: 'NULL' },
  'short stock, over the credit limit, split commission': { cust: 'limit', key: 'qdr-c', lines: [['full', 1.25], ['short', 4], ['noRow', 2], ['short', 1]] },
};

/** Everything an allowed role can do, as text; run under the previous version and again under the new one. */
function allowedBehavior() {
  const seen = {};
  for (const [role, uid] of Object.entries(ALLOWED)) {
    for (const [name, request] of Object.entries(REQUESTS)) {
      const r = attempt(uid, `${BEFORE} ${asUser(`r := ${call(request)};`)} v := ${RESULT}::text || ' ' || ${WRITTEN};`);
      assert.match(r, /^ok\|/, `${role}, ${name}: ${r}`);
      seen[`P1 ${role} ${name}`] = r;
    }
    const first = `${asUser(`r := ${call({ key: 'qdr-retry' })};`)}`;
    seen[`P2 ${role} same key again`] = attempt(uid, `${first} f0 := ${SNAP}; ${asUser(`r2 := ${call({ key: 'qdr-retry' })};`)}
      v := 'same result ' || (r = r2) || ', nothing more written ' || (f0 = ${SNAP});`);
    seen[`P7 ${role} same key, changed details`] = attempt(uid, `${first} ${caught(`r2 := ${call({ key: 'qdr-retry', lines: [['full', 3]] })};`)}
      v := t || ', detail holds the first result ' || (f1::jsonb->'result' = r);`);
    seen[`P7 ${role} a receipt with no owner`] = attempt(uid, `${first} UPDATE public.idempotency_keys SET request_actor_id = NULL, request_fingerprint = NULL WHERE idempotency_key = 'qdr-retry';
      ${caught(`r2 := ${call({ key: 'qdr-retry' })};`)} v := t;`);
    seen[`P7 ${role} another person's key`] = attempt(uid === ADMIN ? REP : ADMIN, `${first} ${signIn(uid)}
      ${caught(`r2 := ${call({ key: 'qdr-retry' })};`)} v := t;`);
  }
  seen['P7 sales_rep changed details, customer no longer theirs'] = attempt(REP, `${asUser(`r := ${call({ cust: 'other', key: 'qdr-scope' })};`)}
    ${caught(`r2 := ${call({ cust: 'other', key: 'qdr-scope', lines: [['full', 3]] })};`)} v := t;`);
  return seen;
}

const SIG = '(uuid,jsonb,uuid,date,text,uuid,text,boolean)';
const catalog = () => scalar(`SELECT string_agg(concat_ws('|', p.proname, p.proowner::regrole, p.prosecdef, p.provolatile::text, p.proconfig::text, pg_get_function_arguments(p.oid),
    pg_get_function_result(p.oid), p.proacl::text), ' ## ' ORDER BY p.proname) FROM pg_proc p WHERE p.proname IN ('create_quick_delivery', '_create_quick_delivery_intent_impl_20260802');`);
const bodies = () => scalar(`SELECT string_agg(md5(replace(p.prosrc, chr(13), '')), ',' ORDER BY p.proname DESC) FROM pg_proc p WHERE p.proname IN ('create_quick_delivery', '_create_quick_delivery_intent_impl_20260802');`);
const OLD_BODIES = '5b2e5e5936452a7ee491bd4117e92a55,cadbd6f4b17393c3fd6cb06d9b69dc17';

function applyCandidate() {
  const r = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.equal(r.status, 0, `candidate failed to apply:\n${r.stdout}\n${r.stderr}`);
}
const runReverse = (...flags) => docker(fileArgs(...flags), { input: readFileSync(REVERSE_PATH, 'utf8'), allowFailure: true });
function reverseCandidate() {
  const r = runReverse('-1');
  assert.equal(r.status, 0, `reverse failed:\n${r.stdout}\n${r.stderr}`);
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`);
}

/** One refused call: the error it raised (an error keeps nothing the call did). */
const refusal = (uid, request) => attempt(uid, `${caught(`r := ${call(request)};`)} v := t;`);
const REFUSED = 'ok|P0001 INSUFFICIENT_ROLE';

function proveRefusals() {
  console.log('\n[refused] which error each caller gets');
  check('P3 driver, no key', refusal(DRIVER, {}), REFUSED);
  check('P3 driver, with a key', refusal(DRIVER, { key: 'qdr-driver' }), REFUSED);
  check('P3 driver, no driver assigned, no invoice', refusal(DRIVER, { driver: 'NULL', skip: true }), REFUSED);
  check('P3 driver, naming themself as the person acting', refusal(DRIVER, { performedBy: `'${DRIVER}'` }), REFUSED);
  check('P3 driver, naming someone else as the person acting', refusal(DRIVER, { performedBy: `'${ADMIN}'` }), 'ok|P0001 ACTOR_MISMATCH');
  check('P5 applicator', refusal(APPLICATOR, { key: 'qdr-applicator' }), REFUSED);
  for (const [role, uid] of Object.entries(OFF)) check(`P5 deactivated ${role}`, refusal(uid, { key: `qdr-off-${role}` }), REFUSED);
  check('P5 the public role has no right to run it', attempt(ADMIN, `BEGIN SET LOCAL ROLE anon; r := ${call()}; t := 'NOT REFUSED'; EXCEPTION WHEN OTHERS THEN t := SQLSTATE; END; RESET ROLE; v := t;`), 'ok|42501');
  check('P5 a server caller with no user', attempt(ADMIN, `PERFORM set_config('request.jwt.claims', '', true); PERFORM set_config('request.jwt.claim.sub', '', true);
    BEGIN SET LOCAL ROLE service_role; r := ${call()}; t := 'NOT REFUSED'; EXCEPTION WHEN OTHERS THEN t := SQLERRM; END; RESET ROLE; v := t;`),
  'ok|AUTH_REQUIRED');
  const direct = { fn: '_create_quick_delivery_intent_impl_20260802' };
  for (const [role, uid] of [['admin', ADMIN], ['driver', DRIVER]]) {
    check(`the private step is not callable by an app user (${role})`, attempt(uid, `${caught(`r := ${call(direct)};`)} v := left(t, 5);`), 'ok|42501');
  }
  check('the private step holds the same rule', attempt(DRIVER, `BEGIN r := ${call(direct)}; t := 'NOT REFUSED'; EXCEPTION WHEN OTHERS THEN t := SQLERRM; END; v := t;`),
    'ok|INSUFFICIENT_ROLE: only admins, office staff and sales reps can create quick deliveries');
}

function proveOldReceipts() {
  console.log('\n[old receipts] stored before the change, their owner is now a driver');
  const mine = { cust: 'other', driver: `'${MOVED}'` };
  check('the receipts are there and belong to a driver', scalar(`SELECT count(*) || ' ' || (SELECT role FROM public.profiles WHERE id = '${MOVED}')
    FROM public.idempotency_keys k JOIN public.deliveries d ON d.id = (k.result->>'delivery_id')::uuid
    WHERE k.idempotency_key IN ('qdr-old-bound', 'qdr-old-unowned') AND d.assigned_driver = '${MOVED}' AND k.request_actor_id IS NOT DISTINCT FROM CASE k.idempotency_key WHEN 'qdr-old-bound' THEN '${MOVED}'::uuid END;`), '2 driver');
  check('P4 same key, same details', refusal(MOVED, { ...mine, key: 'qdr-old-bound' }), REFUSED);
  check('P4 same key, changed details', refusal(MOVED, { ...mine, key: 'qdr-old-bound', lines: [['full', 9]] }), REFUSED);
  check('P4 a receipt with no owner', refusal(MOVED, { ...mine, key: 'qdr-old-unowned' }), REFUSED);
  setProfile(MOVED, "role = 'sales_rep'");
  check('P6 a sales rep again: their own receipt returns, nothing more written', attempt(MOVED, `f0 := ${SNAP}; ${asUser(`r := ${call({ ...mine, key: 'qdr-old-bound' })};`)}
    v := (r = (SELECT result FROM public.idempotency_keys WHERE idempotency_key = 'qdr-old-bound')) || ', nothing changed ' || (f0 = ${SNAP});`), 'ok|true, nothing changed true');
  setProfile(MOVED, "role = 'driver'");
  check('P6 a driver again: refused', refusal(MOVED, { ...mine, key: 'qdr-old-bound' }), REFUSED);
}

function proveAssignedDriver() {
  console.log('\n[assigned driver] sees, starts and completes the delivery');
  const run = (find) => `${find} ${signIn(DRIVER)}
    SET LOCAL ROLE authenticated; SELECT count(*) INTO n FROM public.deliveries WHERE id = u; RESET ROLE;
    ${asUser(`PERFORM public.confirm_delivery(u, '${DRIVER}', 'qdr-start');`)}
    SELECT jsonb_agg(jsonb_build_object('order_item_id', di.order_item_id, 'product_id', di.product_id, 'quantity', di.quantity, 'delivered', di.quantity)) INTO r3 FROM public.delivery_items di WHERE di.delivery_id = u;
    t := 'signatures/' || u || '/' || left(encode(sha256(convert_to('qdr-complete', 'UTF8')), 'hex'), 32) || '.png';
    INSERT INTO storage.objects (bucket_id, name, owner_id, metadata) VALUES ('delivery-signatures', t, '${DRIVER}', '{"size": 2400, "mimetype": "image/png"}');
    ${asUser(`PERFORM public.complete_delivery(p_delivery_id => u, p_signed_by => '[QDR] Customer',
      p_performed_by => '${DRIVER}', p_idempotency_key => 'qdr-complete', p_evidence => 'signature', p_evidence_ref => t, p_lines_seen => r3);`)}
    v := 'sees ' || n || ', ' || (SELECT status FROM public.deliveries WHERE id = u);`;
  check('P9 created after the change', attempt(OFFICE, run(`${asUser(`r := ${call({ key: 'qdr-p9' })};`)} u := (r->>'delivery_id')::uuid;`)), 'ok|sees 1, completed');
  check('P9 created before the change', attempt(ADMIN, run(`SELECT (result->>'delivery_id')::uuid INTO u FROM public.idempotency_keys WHERE idempotency_key = 'qdr-old-assigned';`)), 'ok|sees 1, completed');
}

/** A second connection waits on the retry key while the caller's role changes. */
async function proveRoleChangeDuringWait(name, key) {
  const session = (name) => {
    const child = spawn('docker', fileArgs('-A', '-t'), { cwd: ROOT, timeout: 60_000 });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (c) => { out += c; });
    child.stdin.on('error', (e) => { out += e.message; });
    const done = new Promise((resolve) => child.once('close', () => resolve(out)));
    child.stdin.write(`SET application_name = '${name}';\nBEGIN;\n`);
    return { child, done, output: () => out };
  };
  let caller;
  const until = async (sql, message) => {
    for (const deadline = Date.now() + 25_000; Date.now() < deadline; await setTimeout(100)) if (scalar(sql) === 't') return;
    throw new Error(`${message}\n${caller?.output() ?? ''}`);
  };
  const holder = session('qdr-holder');
  try {
    holder.child.stdin.write(`SELECT pg_advisory_xact_lock(hashtextextended('crx:idempotency:${key}', 0));\nSELECT 1 /* qdr-ready */;\n`);
    await until("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'qdr-holder' AND state = 'idle in transaction' AND query LIKE '%qdr-ready%');", 'the holder never got ready');
    caller = session('qdr-caller');
    caller.child.stdin.end(`${claims(RACER)}\nSET LOCAL ROLE authenticated;\nSELECT ${call({ cust: 'other', key })};\nCOMMIT;\n`);
    await until(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity a, pg_stat_activity b WHERE a.application_name = 'qdr-holder' AND b.application_name = 'qdr-caller'
      AND b.wait_event_type = 'Lock' AND a.pid = ANY (pg_blocking_pids(b.pid)));`, 'the caller never waited');
    setProfile(RACER, "role = 'driver'");
    holder.child.stdin.end('COMMIT;\n');
    await holder.done;
    const out = await caller.done;
    check(`P8 a sales rep made a driver while their ${name} waits on the retry key`, /ERROR:\s+(.*)/.exec(out)?.[1] ?? out, 'INSUFFICIENT_ROLE: only admins, office staff and sales reps can create quick deliveries');
  } finally {
    holder.child.kill();
    caller?.child.kill();
  }
  setProfile(RACER, "role = 'sales_rep'");
}

try {
  if (!reuse) {
    buildContainer({ stopBefore: CANDIDATE });
    seedUsers();
  } else if (scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`) === '1') {
    reverseCandidate();
  }
  seedFixtures();

  console.log('\n[previous version] record what the allowed roles get');
  check('starts from the reviewed bodies', bodies(), OLD_BODIES);
  const oldCatalog = catalog();
  // Receipts that exist before the change. Their owner is a sales rep when they are made and a driver afterwards.
  psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key LIKE 'qdr-old-%';`);
  setProfile(MOVED, "role = 'sales_rep'");
  for (const key of ['qdr-old-bound', 'qdr-old-unowned']) {
    check(`${key} stored`, attempt(MOVED, `${asUser(`r := ${call({ cust: 'other', driver: `'${MOVED}'`, key })};`)} v := 'stored';`, { commit: true }), 'ok|stored');
  }
  psql(`UPDATE public.idempotency_keys SET request_actor_id = NULL, request_fingerprint = NULL WHERE idempotency_key = 'qdr-old-unowned';`);
  check('qdr-old-assigned stored', attempt(ADMIN, `${asUser(`r := ${call({ key: 'qdr-old-assigned' })};`)} v := 'stored';`, { commit: true }), 'ok|stored');
  setProfile(MOVED, "role = 'driver'");
  const previous = allowedBehavior();
  const rowsBefore = scalar(`SELECT ${SNAP};`);

  console.log('\n[apply] candidate as one message');
  const auto = docker(fileArgs(), { input: readFileSync(CANDIDATE_PATH, 'utf8'), allowFailure: true });
  assert.match(auto.stderr, /QUICK_DELIVERY_ROLES_NOT_IN_TRANSACTION/, `statement by statement must be refused:\n${auto.stderr}`);
  check('refused statement by statement, bodies unchanged', bodies(), OLD_BODIES);
  applyCandidate();
  assert.notEqual(bodies(), OLD_BODIES, 'the bodies must have changed');
  check('owner, security, settings, arguments, result and grants unchanged', String(catalog() === oldCatalog), 'true');
  check('applying changed no row', String(scalar(`SELECT ${SNAP};`) === rowsBefore), 'true');
  assert.match(applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true }).stderr, /QUICK_DELIVERY_ROLES_PREFLIGHT/, 'a second apply must be refused');

  console.log('\n[allowed roles] the same requests again');
  const nowSeen = allowedBehavior();
  assert.deepEqual(Object.keys(nowSeen), Object.keys(previous));
  for (const [name, text] of Object.entries(previous)) {
    assert.equal(nowSeen[name], text, `${name}: differs from the previous version`);
    checks += 1;
    const tables = [...text.matchAll(/(?:^| )\+([a-z_]+)\{/g)].map((m) => m[1]);
    const counts = Object.entries(tables.reduce((n, t) => ({ ...n, [t]: (n[t] ?? 0) + 1 }), {})).map(([t, n]) => `${t} ${n}`).join(', ');
    console.log(`  PASS  ${name}: same as before${counts ? ` (${counts})` : ` (${text.replace(/^ok\|/, '')})`}`);
    if (process.env.QUICK_ROLES_VERBOSE === '1') console.log(`        ${text}`);
  }
  for (const role of Object.keys(ALLOWED)) {
    for (const name of Object.keys(REQUESTS)) {
      const text = nowSeen[`P1 ${role} ${name}`];
      for (const table of ['orders', 'order_items', 'deliveries', 'delivery_items', 'inventory', 'inventory_transactions', 'financial_audit_log']) assert.match(text, new RegExp(`\\+${table}\\{`), `${role}, ${name}: no ${table} row compared`);
      assert.equal(/\+invoices\{/.test(text), !REQUESTS[name].skip, `${role}, ${name}: invoice`);
      if (REQUESTS[name].cust === 'limit') for (const table of ['commissions', 'activity_feed', 'notifications']) assert.match(text, new RegExp(`\\+${table}\\{`), `${role}, ${name}: no ${table} row compared`);
    }
    assert.equal(nowSeen[`P2 ${role} same key again`], 'ok|same result true, nothing more written true');
    assert.equal(nowSeen[`P7 ${role} same key, changed details`], 'ok|22023 IDEMPOTENCY_INTENT_MISMATCH +detail, detail holds the first result true');
    assert.equal(nowSeen[`P7 ${role} a receipt with no owner`], 'ok|22023 IDEMPOTENCY_INTENT_MISMATCH +detail');
    assert.equal(nowSeen[`P7 ${role} another person's key`], 'ok|P0001 IDEMPOTENCY_ACTOR_MISMATCH');
  }
  assert.equal(nowSeen['P7 sales_rep changed details, customer no longer theirs'], 'ok|P0001 DELIVERY_SCOPE_DENIED');

  proveRefusals();
  proveOldReceipts();
  proveAssignedDriver();
  console.log('\n[wait] two real connections');
  await proveRoleChangeDuringWait('first call', 'qdr-race-first');
  psql("DELETE FROM public.idempotency_keys WHERE idempotency_key = 'qdr-race-retry';");
  const retry = `r := ${call({ cust: 'other', key: 'qdr-race-retry' })};`;
  check('P8 the receipt to retry is stored', attempt(RACER, `${asUser(retry)} v := 'stored';`, { commit: true }), 'ok|stored');
  check('P8 the same retry returns it while the role stands', attempt(RACER, `${asUser(retry)} v := (r = (SELECT result FROM public.idempotency_keys WHERE idempotency_key = 'qdr-race-retry'));`), 'ok|true');
  await proveRoleChangeDuringWait('matching retry', 'qdr-race-retry');

  console.log('\n[reverse]');
  const rowsNow = scalar(`SELECT ${SNAP};`);
  reverseCandidate();
  check('the reverse file restores both bodies', bodies(), OLD_BODIES);
  check('the reverse file keeps attributes and grants', String(catalog() === oldCatalog), 'true');
  assert.match(runReverse('-1').stderr, /QUICK_DELIVERY_ROLES_REVERSE_PREFLIGHT/, 'a second reverse must be refused');
  applyCandidate();
  check('the candidate applies again', refusal(DRIVER, {}), REFUSED);
  check('reverse and re-apply changed no row', String(scalar(`SELECT ${SNAP};`) === rowsNow), 'true');

  console.log(`\nQUICK_DELIVERY_ROLES_PROOF_PASS (${checks} checks)`);
} finally {
  if (!keep) removeContainer();
  else console.log(`[quick-roles] left ${NAME} running`);
}
