#!/usr/bin/env node
/**
 * Real-schema proof for 20270412130000_order_create_takes_rep.sql (New Order saves the sale's rep with the sale).
 *
 * Builds the production baseline plus every post-baseline migration before the candidate in a network-disabled
 * PostgreSQL container (scripts/smoke/undo-paths/harness.mjs; never live), seeds an admin, Office, two active sales
 * reps, an inactive rep, a driver, a customer and a priced product, then:
 *   BEFORE  an admin's create_direct_order with p_salesman_id fails (the argument does not exist): red first.
 *   APPLY   refused in autocommit; inside one transaction the rollback script brings back the old bodies (md5) and
 *           is rolled back; then the file is applied for real, and a second apply is refused.
 *   AFTER   each signed-in call is rolled back:
 *           - admin and Office: direct and rush orders carry the picked rep, logged once; no rep stays blank;
 *           - a sales rep: names only themselves (another rep is refused and nothing is created), none = themselves;
 *           - an inactive rep, a driver's id, and a driver naming a rep are refused;
 *           - the same key twice returns the same sale (one sale, rep not re-set over a later change by
 *             set_order_salesman); the same key with another rep is refused;
 *           - set_order_salesman is unchanged and still admin-only (Office refused).
 *
 * Run: node scripts/smoke/prove-order-create-takes-rep-real-schema.mjs   (needs Docker)
 * Prints ORDER_CREATE_TAKES_REP_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, USERS, ROOT, NAME, docker, psql, scalar, id, asUser, refuse, attempt } from './undo-paths/harness.mjs';

const CANDIDATE = '20270412130000_order_create_takes_rep.sql';
const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
const candidate = lf(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
const reverse = lf(path.join(ROOT, 'scripts', 'smoke', 'order-create-takes-rep-reverse.sql'));

const { admin: ADMIN, rep: REP, driver: DRIVER } = USERS;
const OFFICE = id('d1');
const REP2 = id('d2');
const GONE = id('d3'); // an inactive sales rep
const CUSTOMER = id('d4');
const PRODUCT = id('d5');
const RUN = Date.now().toString(36);
const OLD_DIRECT = '17b893b20a3c90c931e6d13a358338da';
const OLD_RUSH = '8cea53b8f0a37e6f1a4aa3092007dad9';
const SET_REP = 'e3e779eb6d262640f30b7e3bd00f2ede';
const md5 = (sig) => `SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('${sig}');`;
const PSQL = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
const run = (sql, extra = []) => docker([...PSQL, ...extra], { input: sql, allowFailure: true });

function seedAll() {
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'ocr-office@example.invalid', '{"full_name":"[OCR] Office","role":"driver"}'::jsonb),
    ('${REP2}', 'ocr-rep2@example.invalid', '{"full_name":"[OCR] Rep Two","role":"sales_rep"}'::jsonb),
    ('${GONE}', 'ocr-gone@example.invalid', '{"full_name":"[OCR] Gone Rep","role":"sales_rep"}'::jsonb);`);
  psql(`SET session_replication_role = replica;
    UPDATE public.profiles SET is_active = false WHERE id = '${GONE}';
    INSERT INTO public.customers (id, farm_name, account_number) VALUES ('${CUSTOMER}', '[OCR] Farm', '[OCR]-1');
    INSERT INTO public.products (id, product_name, sku, epa_registration, product_form, inventory_unit, unit_size, rate_unit,
        container_unit, rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PRODUCT}', '[OCR] product', '[OCR]-P1', '999999-99971', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 20, 40, 40, 40, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${PRODUCT}', 'Main Warehouse', 'Gal', 1000, 0, 0);
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
  // Office through Settings, as the M8 prover does (the role exists on this schema since M8).
  assert.match(attempt(ADMIN, asUser(`v := public.admin_update_profile('${OFFICE}', 'office', NULL, NULL, NULL, NULL, 'ocr-office-${RUN}')::text;`), { commit: true }),
    /^ok\|.*"success" ?: ?true/, 'the admin makes the Office user');
  assert.equal(scalar(`SELECT string_agg(id::text || ':' || role || ':' || is_active, ',' ORDER BY id) FROM public.profiles WHERE id IN ('${OFFICE}', '${REP2}', '${GONE}');`),
    `${OFFICE}:office:true,${REP2}:sales_rep:true,${GONE}:sales_rep:false`);
}

const ITEMS = `jsonb_build_array(jsonb_build_object('product_id', '${PRODUCT}', 'product_name', '[OCR] product', 'quantity', 2, 'price_per_unit', 40, 'unit_cost', 20, 'unit_size', 'Gal'))`;
const RUSH_ITEMS = `jsonb_build_array(jsonb_build_object('product_id', '${PRODUCT}', 'qty', 2))`;
const rep = (r) => (r ? `'${r}'::uuid` : 'NULL::uuid');
const direct = (uid, key, salesman) => `r := public.create_direct_order(p_customer_id => '${CUSTOMER}', p_order_date => CURRENT_DATE,
  p_order_name => '[OCR] ${key}', p_items => ${ITEMS}, p_performed_by => '${uid}', p_idempotency_key => '${key}-${RUN}', p_salesman_id => ${rep(salesman)});`;
const rush = (uid, key, salesman) => `r := public.create_rush_order(p_customer_id => '${CUSTOMER}', p_items => ${RUSH_ITEMS},
  p_performed_by => '${uid}', p_idempotency_key => '${key}-${RUN}', p_salesman_id => ${rep(salesman)});`;
// v = "<sale's rep or blank>|<audit rows for it>"
const READ = `v := COALESCE((SELECT salesman_id::text FROM public.orders WHERE id = (r ->> 'order_id')::uuid), 'blank') || '|'
  || (SELECT count(*) FROM public.financial_audit_log WHERE entity_id = (r ->> 'order_id')::uuid AND description = 'Sales rep set on New Order');`;
const ordersNamed = (key) => `(SELECT count(*) FROM public.orders WHERE order_name = '[OCR] ${key}')`;

let failed = false;
try {
  buildContainer({ stopBefore: CANDIDATE });
  seedAll();

  // BEFORE: red first. The argument does not exist yet.
  assert.match(attempt(ADMIN, `${asUser(direct(ADMIN, 'before', REP2))} ${READ}`), /function public\.create_direct_order\(.*\) does not exist/,
    'before: create_direct_order takes no rep');
  assert.equal(scalar(md5('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)')), OLD_DIRECT, 'staging body is the pinned one');
  assert.equal(scalar(md5('public.create_rush_order(uuid,jsonb,text,text,uuid,text)')), OLD_RUSH, 'staging rush body is the pinned one');

  // APPLY: autocommit refused; the rollback script restores the old bodies; then the real apply; a second is refused.
  const auto = run(candidate);
  assert.notEqual(auto.status, 0); assert.match(auto.stderr, /ORDER_CREATE_REP_NOT_IN_TRANSACTION/, 'autocommit is refused');
  const rev = run(`BEGIN;\n${candidate}\n${reverse}\n${md5('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)')}\n${md5('public.create_rush_order(uuid,jsonb,text,text,uuid,text)')}
    SELECT count(*) FROM pg_proc WHERE proname IN ('_order_create_rep_check_20270412', '_order_create_set_rep_20270412');\nROLLBACK;`, ['-A', '-t']);
  assert.equal(rev.status, 0, rev.stderr);
  assert.deepEqual(rev.stdout.trim().split(/\r?\n/).filter(Boolean).slice(-3), [OLD_DIRECT, OLD_RUSH, '0'], 'the rollback brings back the old bodies');
  const applied = run(candidate, ['-1']);
  assert.equal(applied.status, 0, `apply failed:\n${applied.stderr}`);
  const again = run(candidate, ['-1']);
  assert.notEqual(again.status, 0); assert.match(again.stderr, /ORDER_CREATE_REP_PREFLIGHT/, 'a second apply is refused');
  assert.equal(scalar(md5('public.set_order_salesman(uuid,uuid,bigint,text)')), SET_REP, 'set_order_salesman is unchanged');

  // AFTER
  const ok = (who, uid, call, want) => assert.equal(attempt(uid, `${asUser(call)} ${READ}`), `ok|${want}`, who);
  ok('admin direct, a picked rep', ADMIN, direct(ADMIN, 'a1', REP2), `${REP2}|1`);
  ok('admin direct, no rep', ADMIN, direct(ADMIN, 'a2', null), 'blank|0');
  ok('admin rush, a picked rep', ADMIN, rush(ADMIN, 'a3', REP2), `${REP2}|1`);
  ok('Office direct, the customer\'s rep (Q5)', OFFICE, direct(OFFICE, 'o1', REP2), `${REP2}|1`);
  ok('Office direct, no rep', OFFICE, direct(OFFICE, 'o2', null), 'blank|0');
  ok('rep direct, themselves', REP, direct(REP, 'r1', REP), `${REP}|0`);
  ok('rep direct, none = themselves', REP, direct(REP, 'r2', null), `${REP}|0`);
  ok('rep rush, themselves', REP, rush(REP, 'r3', REP), `${REP}|0`);

  const refused = (who, uid, call, re, key) => {
    const res = attempt(uid, `${refuse(call)} v := t || '|' || ${ordersNamed(key)};`);
    assert.match(res, re, who);
    assert.match(res, /\|0$/, `${who}: nothing created`);
  };
  refused('a rep naming another rep', REP, direct(REP, 'x1', REP2), /^ok\|SALESMAN_SCOPE_DENIED/, 'x1');
  refused('a rep rush naming another rep', REP, rush(REP, 'x2', REP2), /^ok\|SALESMAN_SCOPE_DENIED/, 'x2');
  refused('an inactive rep', ADMIN, direct(ADMIN, 'x3', GONE), /^ok\|ORDER_REP_NOT_A_REP/, 'x3');
  refused('a driver is not a rep', ADMIN, direct(ADMIN, 'x4', DRIVER), /^ok\|ORDER_REP_NOT_A_REP/, 'x4');
  refused('a driver naming a rep', DRIVER, rush(DRIVER, 'x5', REP2), /^ok\|SALESMAN_SCOPE_DENIED/, 'x5');

  // The same key twice: one sale, and a replay never re-sets a rep the office changed since.
  assert.equal(attempt(ADMIN, `${asUser(direct(ADMIN, 'p1', REP2))}
    u := (r ->> 'order_id')::uuid;
    ${asUser(`r2 := public.set_order_salesman(u, '${REP}'::uuid, (SELECT row_version FROM public.orders WHERE id = u), 'ocr-p1-set-${RUN}');`)}
    ${asUser(direct(ADMIN, 'p1', REP2).replace('r :=', 'r3 :='))}
    v := ((r3 ->> 'order_id')::uuid = u)::text || '|' || ${ordersNamed('p1')} || '|' || (SELECT salesman_id::text FROM public.orders WHERE id = u);`),
    `ok|true|1|${REP}`, 'a replay returns the same sale and leaves its current rep');
  assert.match(attempt(ADMIN, `${asUser(direct(ADMIN, 'p2', REP2))} ${refuse(direct(ADMIN, 'p2', REP))} v := t || '|' || ${ordersNamed('p2')};`),
    /^ok\|IDEMPOTENCY_INTENT_MISMATCH.*\|1$/, 'the same key with another rep is a different request');
  assert.match(attempt(OFFICE, `${refuse(`r := public.set_order_salesman('${id('d9')}'::uuid, '${REP2}'::uuid, 1, 'ocr-s1-${RUN}');`)} v := t;`),
    /^ok\|ORDER_REP_ADMIN_ONLY/, 'set_order_salesman stays admin-only');

  console.log('ORDER_CREATE_TAKES_REP_PROOF_PASS');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  if (process.env.ORDER_CREATE_REP_KEEP !== '1') removeContainer();
}
process.exitCode = failed ? 1 : 0;
