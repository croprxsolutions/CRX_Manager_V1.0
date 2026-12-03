#!/usr/bin/env node
/**
 * Real-schema proof for 20270416020000_order_create_takes_rep.sql (New Order saves the sale's rep with the sale).
 *
 * Builds the production baseline plus every post-baseline migration before the candidate in a network-disabled
 * PostgreSQL container (scripts/smoke/undo-paths/harness.mjs; never live), seeds an admin, Office, two active sales
 * reps, an inactive rep, a driver, a customer and a priced product, then:
 *   BEFORE  an admin's create_direct_order with p_salesman_id fails (the argument does not exist): red first.
 *   APPLY   refused in autocommit; inside one transaction the rollback script brings back the old bodies (md5) and
 *           is rolled back; then the file is applied for real, and a second apply is refused.
 *   AFTER   each signed-in call is rolled back:
 *           - admin: direct and rush orders carry the picked rep, logged once; Office: direct orders only (rush is
 *             admin and sales rep only, INSUFFICIENT_ROLE); no rep stays blank;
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

const CANDIDATE = '20270416020000_order_create_takes_rep.sql';
const lf = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
// ORDER_CREATE_REP_CANDIDATE=<file>: run another version of the candidate (e.g. an earlier round, to see it fail).
const candidate = lf(process.env.ORDER_CREATE_REP_CANDIDATE || path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
const reverse = lf(process.env.ORDER_CREATE_REP_REVERSE || path.join(ROOT, 'scripts', 'smoke', 'order-create-takes-rep-reverse.sql'));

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
const OLD_WRAPPER = 'c157da324c16dd8ab9555fd72145a1ee'; // create_direct_order_with_credit_notice, 20270409140000
const WRAPPER_SIG = 'public.create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text)';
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
// New Order's direct save after #2790 (Taha, 1 Dec: the wrapper takes the rep too).
const wrapper = (uid, key, salesman) => `r := public.create_direct_order_with_credit_notice(p_customer_id => '${CUSTOMER}', p_order_date => CURRENT_DATE,
  p_order_name => '[OCR] ${key}', p_items => ${ITEMS}, p_performed_by => '${uid}', p_idempotency_key => '${key}-${RUN}', p_salesman_id => ${rep(salesman)});`;
const rush = (uid, key, salesman) => `r := public.create_rush_order(p_customer_id => '${CUSTOMER}', p_items => ${RUSH_ITEMS},
  p_performed_by => '${uid}', p_idempotency_key => '${key}-${RUN}', p_salesman_id => ${rep(salesman)});`;
// v = "<sale's rep or blank>|<audit rows for it>"
const READ = `v := CASE WHEN NOT EXISTS (SELECT 1 FROM public.orders WHERE id = (r ->> 'order_id')::uuid) THEN 'no sale'
  ELSE COALESCE((SELECT salesman_id::text FROM public.orders WHERE id = (r ->> 'order_id')::uuid), 'blank') END || '|'
  || (SELECT count(*) FROM public.financial_audit_log WHERE entity_id = (r ->> 'order_id')::uuid AND description = 'Sales rep set on New Order');`;
const ordersNamed = (key) => `(SELECT count(*) FROM public.orders WHERE order_name = '[OCR] ${key}')`;

// ORDER_CREATE_REP_RED=1: the round-2 cases report each failure and go on (to show them red on an earlier candidate).
// A soft failure still fails the run: no PROOF_PASS, exit 1 (Sol r2 MED).
const soft = process.env.ORDER_CREATE_REP_RED === '1';
let softFailed = 0;
const roundTwo = (label, fn) => {
  try { fn(); console.log(`CASE PASS ${label}`); } catch (e) { if (!soft) throw e; softFailed += 1; console.log(`CASE FAIL ${label}: ${String(e.message).split('\n')[0]}`); }
};

let failed = false;
try {
  buildContainer({ stopBefore: CANDIDATE });
  seedAll();

  // BEFORE: red first. The argument does not exist yet.
  assert.match(attempt(ADMIN, `${asUser(direct(ADMIN, 'before', REP2))} ${READ}`), /function public\.create_direct_order\(.*\) does not exist/,
    'before: create_direct_order takes no rep');
  assert.equal(scalar(md5('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)')), OLD_DIRECT, 'staging body is the pinned one');
  assert.equal(scalar(md5('public.create_rush_order(uuid,jsonb,text,text,uuid,text)')), OLD_RUSH, 'staging rush body is the pinned one');
  assert.equal(scalar(md5(WRAPPER_SIG)), OLD_WRAPPER, 'staging credit-notice wrapper body is the pinned one');
  assert.match(attempt(ADMIN, `${asUser(wrapper(ADMIN, 'before-w', REP2))} ${READ}`), /function public\.create_direct_order_with_credit_notice\(.*\) does not exist/,
    'before: the credit-notice wrapper takes no rep');

  // APPLY: autocommit refused; the rollback script restores the old bodies; then the real apply; a second is refused.
  const auto = run(candidate);
  assert.notEqual(auto.status, 0); assert.match(auto.stderr, /ORDER_CREATE_REP_NOT_IN_TRANSACTION/, 'autocommit is refused');
  const rev = run(`BEGIN;\n${candidate}\n${reverse}\n${md5('public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text)')}\n${md5('public.create_rush_order(uuid,jsonb,text,text,uuid,text)')}\n${md5(WRAPPER_SIG)}
    SELECT count(*) FROM pg_proc WHERE proname IN ('_order_create_rep_check_20270412', '_order_create_set_rep_20270412');\nROLLBACK;`, ['-A', '-t']);
  assert.equal(rev.status, 0, rev.stderr);
  assert.deepEqual(rev.stdout.trim().split(/\r?\n/).filter(Boolean).slice(-4), [OLD_DIRECT, OLD_RUSH, OLD_WRAPPER, '0'], 'the rollback brings back the old bodies');
  roundTwo('the rollback refuses autocommit', () => { const r = run(reverse); assert.notEqual(r.status, 0); assert.match(r.stderr, /ORDER_CREATE_REP_REVERSE_NOT_IN_TRANSACTION/); });
  roundTwo('the rollback refuses bodies it did not write', () => assert.match(run(`BEGIN;\n${reverse}\nROLLBACK;`).stderr, /ORDER_CREATE_REP_REVERSE_PREFLIGHT/));
  // Sol r3 HIGH (Taha, 2 Dec): the rollback checks owner, grants and settings too, so a grant revoked since (say, to
  // switch the wrapper off) or a setting added since is refused, never silently undone.
  const W10 = 'public.create_direct_order_with_credit_notice(uuid,date,text,text,jsonb,uuid,text,text,text,uuid)';
  roundTwo('the rollback refuses a wrapper whose grant was revoked since', () => assert.match(
    run(`BEGIN;\n${candidate}\nREVOKE EXECUTE ON FUNCTION ${W10} FROM authenticated;\n${reverse}\nROLLBACK;`).stderr, /ORDER_CREATE_REP_REVERSE_PREFLIGHT/));
  roundTwo('the rollback refuses a function whose settings changed since', () => assert.match(
    run(`BEGIN;\n${candidate}\nALTER FUNCTION public.create_rush_order(uuid,jsonb,text,text,uuid,text,uuid) SET lock_timeout = '1s';\n${reverse}\nROLLBACK;`).stderr, /ORDER_CREATE_REP_REVERSE_PREFLIGHT/));
  // Taha, 2 Dec: one fingerprint both ways (body, owner, SECURITY DEFINER, settings, grants, arguments with defaults).
  roundTwo('the apply refuses a creator switched to SECURITY INVOKER', () => assert.match(run(`BEGIN;
ALTER FUNCTION public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text) SECURITY INVOKER;\n${candidate}\nROLLBACK;`).stderr,
    /ORDER_CREATE_REP_PREFLIGHT: a function this file replaces/));
  roundTwo('the apply refuses a setting added to the credit-notice wrapper', () => assert.match(run(`BEGIN;
ALTER FUNCTION ${WRAPPER_SIG} SET lock_timeout = '1s';\n${candidate}\nROLLBACK;`).stderr, /ORDER_CREATE_REP_PREFLIGHT: a function this file replaces/));
  roundTwo('the rollback refuses a creator switched to SECURITY INVOKER since', () => assert.match(run(`BEGIN;\n${candidate}
ALTER FUNCTION public.create_direct_order(uuid,date,text,text,jsonb,uuid,text,text,text,uuid) SECURITY INVOKER;\n${reverse}\nROLLBACK;`).stderr,
    /ORDER_CREATE_REP_REVERSE_PREFLIGHT/));
  // Sol r2 MED 5: a rep trigger set to fire only on replicas does not count as there.
  roundTwo('preflight refuses a replica-only rep trigger', () => assert.match(run(`BEGIN;\nALTER TABLE public.orders ENABLE REPLICA TRIGGER z_orders_fill_salesman_20270125;\n${candidate}\nROLLBACK;`).stderr,
    /ORDER_CREATE_REP_PREFLIGHT: the Office role \(M8\) or the rep triggers/));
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
  ok('Office direct, a picked rep (Q5: the screen fills the customer\'s)', OFFICE, direct(OFFICE, 'o1', REP2), `${REP2}|1`);
  ok('Office direct, no rep', OFFICE, direct(OFFICE, 'o2', null), 'blank|0');
  // Taha, 1 Dec: New Order's direct save goes through the credit-notice wrapper after #2790; it passes the rep through.
  roundTwo('wrapper: admin with a rep saves it, logged once', () => ok('wrapper admin, a picked rep', ADMIN, wrapper(ADMIN, 'w1', REP2), `${REP2}|1`));
  roundTwo('wrapper: Office with a rep saves it', () => ok('wrapper Office, a picked rep', OFFICE, wrapper(OFFICE, 'w2', REP2), `${REP2}|1`));
  roundTwo('wrapper: no rep is unchanged (blank)', () => ok('wrapper admin, no rep', ADMIN, wrapper(ADMIN, 'w3', null), 'blank|0'));
  roundTwo('wrapper: a rep naming another rep is refused, nothing created', () => {
    const res = attempt(REP, `n := (SELECT count(*) FROM public.orders); ${refuse(wrapper(REP, 'w4', REP2))} v := t || '|' || ((SELECT count(*) FROM public.orders) - n);`);
    assert.match(res, /^ok\|SALESMAN_SCOPE_DENIED.*\|0$/);
  });
  ok('rep direct, themselves', REP, direct(REP, 'r1', REP), `${REP}|0`);
  ok('rep direct, none = themselves', REP, direct(REP, 'r2', null), `${REP}|0`);
  ok('rep rush, themselves', REP, rush(REP, 'r3', REP), `${REP}|0`);

  const refused = (who, uid, call, re) => {
    const res = attempt(uid, `n := (SELECT count(*) FROM public.orders); ${refuse(call)} v := t || '|' || ((SELECT count(*) FROM public.orders) - n);`);
    assert.match(res, re, who);
    assert.match(res, /\|0$/, `${who}: nothing created`);
  };
  refused('a rep naming another rep', REP, direct(REP, 'x1', REP2), /^ok\|SALESMAN_SCOPE_DENIED/);
  refused('a rep rush naming another rep', REP, rush(REP, 'x2', REP2), /^ok\|SALESMAN_SCOPE_DENIED/);
  refused('an inactive rep', ADMIN, direct(ADMIN, 'x3', GONE), /^ok\|ORDER_REP_NOT_A_REP/);
  refused('a driver is not a rep', ADMIN, direct(ADMIN, 'x4', DRIVER), /^ok\|ORDER_REP_NOT_A_REP/);
  refused('a driver naming a rep', DRIVER, rush(DRIVER, 'x5', REP2), /^ok\|SALESMAN_SCOPE_DENIED/);
  // Sol r1 LOW 7: who may name a rep is checked before whether the rep is active, so the answer says nothing about them.
  roundTwo('a driver naming an inactive rep is refused by scope', () => refused('a driver naming an inactive rep', DRIVER, rush(DRIVER, 'x6', GONE), /^ok\|SALESMAN_SCOPE_DENIED/));

  // The same key twice: one sale, and a replay never re-sets a rep the office changed since.
  assert.equal(attempt(ADMIN, `${asUser(direct(ADMIN, 'p1', REP2))}
    u := (r ->> 'order_id')::uuid;
    ${asUser(`r2 := public.set_order_salesman(u, '${REP}'::uuid, (SELECT row_version FROM public.orders WHERE id = u), 'ocr-p1-set-${RUN}');`)}
    ${asUser(direct(ADMIN, 'p1', REP2).replace('r :=', 'r3 :='))}
    v := ((r3 ->> 'order_id')::uuid = u)::text || '|' || ${ordersNamed('p1')} || '|' || (SELECT salesman_id::text FROM public.orders WHERE id = u)
      || '|' || (SELECT count(*) FROM public.financial_audit_log WHERE entity_id = u AND description = 'Sales rep set on New Order');`),
    `ok|true|1|${REP}|1`, 'a replay returns the same sale, leaves its current rep and logs nothing more');
  // Sol r1 HIGH 2: a retry whose reply was lost replays even if the rep has since left; a different rep on the same
  // key is a different request, even an ineligible one.
  roundTwo('a lost-reply retry replays after the rep is deactivated', () => assert.equal(attempt(ADMIN, `${asUser(direct(ADMIN, 'p3', REP2))}
    u := (r ->> 'order_id')::uuid;
    UPDATE public.profiles SET is_active = false WHERE id = '${REP2}';
    ${asUser(direct(ADMIN, 'p3', REP2).replace('r :=', 'r3 :='))}
    v := ((r3 ->> 'order_id')::uuid = u)::text || '|' || ${ordersNamed('p3')};`), 'ok|true|1'));
  roundTwo('the same key with an ineligible rep is still a different request', () => assert.match(attempt(ADMIN, `${asUser(direct(ADMIN, 'p4', REP2))} ${refuse(direct(ADMIN, 'p4', GONE))} v := t;`),
    /^ok\|IDEMPOTENCY_INTENT_MISMATCH/));
  assert.match(attempt(ADMIN, `${asUser(direct(ADMIN, 'p2', REP2))} ${refuse(direct(ADMIN, 'p2', REP))} v := t || '|' || ${ordersNamed('p2')};`),
    /^ok\|IDEMPOTENCY_INTENT_MISMATCH.*\|1$/, 'the same key with another rep is a different request');
  // Rush has its own fingerprint (Sol r2 LOW): the same key with another rep is a different request there too.
  assert.match(attempt(ADMIN, `${asUser(rush(ADMIN, 'p5', REP2))} ${refuse(rush(ADMIN, 'p5', REP))} v := t;`),
    /^ok\|IDEMPOTENCY_INTENT_MISMATCH/, 'rush: the same key with another rep is a different request');
  assert.match(attempt(OFFICE, `${refuse(`r := public.set_order_salesman('${id('d9')}'::uuid, '${REP2}'::uuid, 1, 'ocr-s1-${RUN}');`)} v := t;`),
    /^ok\|ORDER_REP_ADMIN_ONLY/, 'set_order_salesman stays admin-only');

  assert.equal(softFailed, 0, `${softFailed} round-two case(s) failed`);
  console.log('ORDER_CREATE_TAKES_REP_PROOF_PASS');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  if (process.env.ORDER_CREATE_REP_KEEP !== '1') removeContainer();
}
process.exitCode = failed ? 1 : 0;
