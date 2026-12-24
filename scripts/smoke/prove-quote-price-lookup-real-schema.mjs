#!/usr/bin/env node
/**
 * Proves 20270502230000_quote_price_lookup on a disposable real-schema PostgreSQL (never production): the read-only
 * lookup behind the on-screen "Quoted $X on Q-..." note answers the price the customer was sent, in whole cents, only
 * for an active admin or sales rep. Quotes are sent through the real create_quote_version and re-saved through
 * save_quote, as the Quote Builder does; a converted line comes from convert_quote_to_order.
 *
 * Run: node scripts/smoke/prove-quote-price-lookup-real-schema.mjs (needs Docker). Prints QUOTE_PRICE_LOOKUP_PROOF_PASS.
 *   T14_SOFT=1    report every case instead of stopping at the first failure (a RED run).
 *   T14_REUSE=1   with UNDO_PATHS_CONTAINER=crx-t14-<name>: build that container once and keep it (it gets a marker
 *                 file; a container without it is refused, never touched); each run reverses a previous apply first
 *                 (development only; the proof of record is a fresh run).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  applyAsOneMessage, buildContainer, claims, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270502230000_quote_price_lookup.sql';
const MIGRATION = `supabase/migrations/${CANDIDATE}`;
const REVERSE = 'scripts/smoke/quote-price-lookup-reverse.sql';
const SMOKE = 'scripts/smoke/smoke-quote-price-lookup.sql';
const SOFT = process.env.T14_SOFT === '1';
const REUSE = process.env.T14_REUSE === '1';
const { admin: ADMIN, rep: REP, driver: DRIVER } = USERS;
const OFFICE = id('e14');
const RUN = Date.now().toString(36);
// The lookup's expiry is a Chicago date; the container's CURRENT_DATE is UTC.
const CHI = "(now() AT TIME ZONE 'America/Chicago')::date";
const PSQL = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
const lf = (file) => readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
const applyFile = (file, flags = []) => docker([...PSQL, ...flags, '-f', '-'], { input: lf(file), allowFailure: true });

// Signed in through PostgREST's role, as the screens call these RPCs; committed unless it fails.
const as = (uid, sql) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`, { allowFailure: true });
function ok(r, what) { assert.equal(r.status, 0, `${what}:\n${r.stdout}\n${r.stderr}`); return r.stdout; }
const err = (r) => (/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '').trim();
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const asAdmin = (sql) => ok(psql(`BEGIN; ${claims(ADMIN)} ${sql} COMMIT;`, { allowFailure: true }), 'fixture');
const owner = (sql) => ok(psql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`, { allowFailure: true }), 'owner fixture');
/** One value read as `uid` (role authenticated; null = signed out): the text after `V=`, or `ERR <sqlstate> <message>`. */
function readAs(uid, expr, role = 'authenticated') {
  const r = psql(`BEGIN; ${uid ? claims(uid) : ''} SET LOCAL ROLE ${role};
    DO $d$ BEGIN RAISE NOTICE 'V=%', COALESCE((${expr})::text, '<null>');
    EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'E=% %', SQLSTATE, SQLERRM; END $d$; ROLLBACK;`, { allowFailure: true });
  const v = /V=([^\n]*)/.exec(r.stderr)?.[1];
  return v ?? `ERR ${/E=([^\n]*)/.exec(r.stderr)?.[1] ?? err(r)}`;
}
let customer;
const lookup = (uid, product, unit, quoteItem = null, { cust = customer, role } = {}) => {
  const v = readAs(uid, `public.get_quote_price_for_line('${cust}', '${product}', ${unit === null ? 'NULL' : `'${unit}'`}${quoteItem ? `, '${quoteItem}'` : ''})`, role);
  return v === '<null>' ? null : v.startsWith('ERR') ? v : JSON.parse(v);
};

/** Sets a product's cost through the governed pricing path, as the product page does. */
function setCost(product, cost, tag) {
  asAdmin(`SELECT public.apply_product_pricing_change_set((r->>'change_set_id')::uuid, r->>'request_fingerprint', '${ADMIN}', 't14-cost-apply-${tag}')
    FROM (SELECT public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', '${product}', 'row_version', (SELECT pricing_version FROM public.products WHERE id = '${product}'),
      'pricing_mode', 'margin_driven', 'new_cost', '${cost}', 'tier1_margin_percent', '20', 'tier2_margin_percent', '25',
      'tier3_margin_percent', '30', 'change_reason', 'T1.4 prover fixture')), '${ADMIN}', 't14-cost-preview-${tag}') AS r) x;`);
}
function product(tag, unitSize = 'gal', stock = 'Gal') {
  const p = randomUUID();
  asAdmin(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
      VALUES ('${p}', '[T14 ${RUN}] ${tag}', '${unitSize}', 'liquid', '${stock}');
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${p}', 'Main Warehouse', 1000, 0, '${stock}');`);
  setCost(p, '5.00', `${tag}-${RUN}`);
  return p;
}
const version = (q) => scalar(`SELECT row_version FROM public.quotes WHERE id = '${q}';`);
const itemOf = (q) => scalar(`SELECT id FROM public.quote_items WHERE quote_id = '${q}';`);
const send = (q, tag) => as(ADMIN, `SELECT public.create_quote_version('${q}', '${ADMIN}', 'presented', 't14-send-${tag}-${RUN}', ${version(q)});`);
/** A one-line quote for `cust`; sent (create_quote_version 'presented') unless `sent: false`. Returns { q, number, item }. */
function quote(tag, p, price, { unit = 'gal', cust = customer, priceUnit = null, sent = true } = {}) {
  const q = randomUUID();
  const s = randomUUID();
  const number = `QT14-${RUN}-${tag}`;
  asAdmin(`INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status, is_planned, commission_split, expires_at)
      VALUES ('${q}', '${number}', '${cust}', '${REP}', '${REP}', 'draft', false,
        jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient', '[UNDO] Rep', 'recipient_user_id', '${REP}', 'percentage', 100))),
        CURRENT_DATE + 60);
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order) VALUES ('${s}', '${q}', 'Field A', 0);
    INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, price_override, current_cost,
        total_units_needed, unit_size, total_price, calc_mode, price_unit)
      VALUES ('${q}', '${s}', '${p}', 0, ${price}, ${price}, 5.00, 10, '${unit}', ${price * 10}, 'units_direct',
        ${priceUnit === null ? 'NULL' : `'${priceUnit}'`});`);
  if (sent) {
    ok(send(q, tag), `send ${tag}`);
    assert.equal(scalar(`SELECT status FROM public.quotes WHERE id = '${q}';`), 'sent');
  }
  return { q, number, item: itemOf(q) };
}
/** Re-saves a sent one-line quote through save_quote (the screen's path) at `price`; `confirmed` = "Grower agreed". */
function resave(q, p, price, tag, { confirmed = false, header = {} } = {}) {
  const h = JSON.parse(scalar(`SELECT jsonb_build_object('quote_number', quote_number, 'status', status, 'tier', tier,
    'commission_split', commission_split, 'customer_id', customer_id, 'is_planned', is_planned, 'valid_days', valid_days,
    'row_version_expected', row_version, 'section_ids_v1', true) FROM public.quotes WHERE id = '${q}';`));
  const sec = scalar(`SELECT id FROM public.quote_sections WHERE quote_id = '${q}';`);
  const sections = [{ id: sec, section_name: 'Field A', sort_order: 0, client_key: 's-a', items: [{ id: itemOf(q), product_id: p, sort_order: 0,
    client_key: 'a-0', calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal', price_override: price,
    ...(confirmed ? { grower_confirmed: true } : {}) }] }];
  return as(ADMIN, `SELECT public.save_quote('${q}', ${lit({ ...h, ...header })}, ${lit(sections)}, '${ADMIN}', 't14-resave-${tag}-${RUN}');`);
}
const newCustomer = (tag) => { const c = randomUUID(); asAdmin(`INSERT INTO public.customers (id, farm_name, assigned_sales_rep)
  VALUES ('${c}', 'ZZ Test Farms (fake) ${tag} ${RUN}', '${REP}');`); return c; };
/** The answer without its ids, for short asserts: [price_cents, unit_size, comparable, quote_number]. */
const brief = (a) => (a && typeof a === 'object' ? [a.price_cents, a.unit_size, a.comparable, a.quote_number] : a);
/** [comparable, not_comparable_reason]. */
const brief2 = (a) => (a && typeof a === 'object' ? [a.comparable, a.not_comparable_reason] : a);

/** Every function, trigger, grant and policy in public, for an exact before/after comparison. */
const catalog = () => scalar(`SELECT md5(concat_ws('|',
  (SELECT string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) || COALESCE(p.proacl::text, ''), ',' ORDER BY p.oid::regprocedure::text)
     FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'),
  (SELECT string_agg(pg_get_triggerdef(t.oid) || t.tgenabled::text, ',' ORDER BY pg_get_triggerdef(t.oid)) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal),
  (SELECT string_agg(c.relname || COALESCE(c.relacl::text, '') || c.relrowsecurity::text, ',' ORDER BY c.relname) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace),
  (SELECT string_agg(pol.polname || pol.polrelid::regclass::text || COALESCE(pg_get_expr(pol.polqual, pol.polrelid), '')
     || COALESCE(pg_get_expr(pol.polwithcheck, pol.polrelid), ''), ',' ORDER BY pol.polname, pol.polrelid::regclass::text) FROM pg_policy pol)));`);

let failures = 0;
let passes = 0;
function check(label, fn) {
  try { fn(); passes += 1; console.log(`PASS ${label}`); } catch (e) {
    if (!SOFT) throw e;
    failures += 1;
    console.log(`FAIL ${label}: ${String(e.message).split('\n').slice(0, 3).join(' | ')}`);
  }
}

function seed() {
  if (scalar(`SELECT count(*) FROM public.profiles WHERE id = '${ADMIN}';`) === '0') seedUsers();
  if (scalar(`SELECT count(*) FROM public.profiles WHERE id = '${OFFICE}' AND role = 'office';`) === '0') {
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${OFFICE}', 't14-office@example.invalid', '{"full_name":"[T14] Office","role":"driver"}'::jsonb) ON CONFLICT (id) DO NOTHING;`);
    ok(as(ADMIN, `SELECT public.admin_update_profile('${OFFICE}', 'office', NULL, NULL, NULL, NULL, 't14-office-${RUN}');`), 'make Office');
  }
  customer = newCustomer('a');
}

const MARKER = '/tmp/t14-quote-price-lookup-prover';
function prepare() {
  if (!REUSE) { buildContainer({ stopBefore: CANDIDATE }); return; }
  // Reuse only a container this script built (name and marker), never a shared database.
  assert.match(NAME, /^crx-t14-/, 'T14_REUSE needs UNDO_PATHS_CONTAINER=crx-t14-<name>');
  if (docker(['inspect', NAME], { allowFailure: true }).status !== 0) {
    buildContainer({ stopBefore: CANDIDATE });
    docker(['exec', NAME, 'touch', MARKER]);
  }
  assert.equal(docker(['exec', NAME, 'test', '-f', MARKER], { allowFailure: true }).status, 0,
    `${NAME} was not built by this script (no marker): refusing to reuse it`);
  if (scalar("SELECT to_regprocedure('public.get_quote_price_for_line(uuid,uuid,text,uuid)') IS NOT NULL;") === 't') {
    const back = applyFile(REVERSE, ['-1']);
    assert.equal(back.status, 0, back.stderr);
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${CANDIDATE.replace('.sql', '')}';`);
  }
}

function main() {
  prepare();
  seed();
  // O-1: a login that default privileges give EXECUTE on every new function of the migration's owner (as a reporting
  // login can have on production): the migration must take it back from both functions.
  psql(`DO $r$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 't14_reporting') THEN CREATE ROLE t14_reporting NOLOGIN; END IF; END $r$;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO t14_reporting;`);
  const before = catalog();
  // Refuses outside one transaction, then applies the way the live apply sends it.
  assert.match(applyFile(MIGRATION).stderr, /QUOTE_PRICE_LOOKUP_NOT_IN_TRANSACTION/, 'outside one transaction the file refuses');
  assert.equal(catalog(), before, 'the refused run changed nothing');
  const applied = applyAsOneMessage(path.join(ROOT, MIGRATION), { allowFailure: true });
  assert.equal(applied.status, 0, applied.stderr);
  const after = catalog();
  assert.notEqual(after, before);
  console.log('[apply] refused in autocommit, applied as one message');

  // 1. Who may ask: an active admin and a sales rep; Office, a driver, a signed-out caller and anon are refused.
  const P1 = product('p1');
  const q1 = quote('q1', P1, 8.5);
  check('1 roles: admin and sales rep get $8.50; Office and a driver 42501; signed out AUTH_REQUIRED; anon has no EXECUTE', () => {
    const want = { quote_id: q1.q, quote_number: q1.number, quote_item_id: q1.item, price_cents: 850, unit_size: 'gal', comparable: true,
      not_comparable_reason: null };
    assert.deepEqual(lookup(ADMIN, P1, 'gal'), want);
    assert.deepEqual(lookup(REP, P1, 'gal'), want);
    assert.match(lookup(OFFICE, P1, 'gal'), /^ERR 42501 NOT_AUTHORIZED/);
    assert.match(lookup(DRIVER, P1, 'gal'), /^ERR 42501 NOT_AUTHORIZED/);
    assert.match(lookup(null, P1, 'gal'), /^ERR \S+ AUTH_REQUIRED/);
    assert.match(lookup(null, P1, 'gal', null, { role: 'anon' }), /^ERR 42501 permission denied for function get_quote_price_for_line/);
    assert.match(lookup(null, P1, 'gal', null, { role: 'service_role' }), /^ERR 42501 permission denied for function get_quote_price_for_line/);
    assert.match(readAs(ADMIN, `public._quote_price_for_line_20270502('${customer}', '${P1}', 'gal')`), /^ERR 42501 permission denied/);
  });
  const reportingCan = (sig) => scalar(`SELECT has_function_privilege('t14_reporting', '${sig}', 'EXECUTE');`);
  check('1b (O-1) a role default privileges give EXECUTE on new functions cannot execute either function; authenticated keeps the lookup only', () => {
    assert.equal(scalar("SELECT count(*) FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a WHERE d.defaclobjtype = 'f' AND a.grantee = 't14_reporting'::regrole;"), '1');
    assert.deepEqual(['public.get_quote_price_for_line(uuid,uuid,text,uuid)', 'public._quote_price_for_line_20270502(uuid,uuid,text,uuid)'].map(reportingCan), ['f', 'f']);
    assert.equal(scalar(`SELECT string_agg(a.grantee::regrole::text || ':' || a.privilege_type, ',' ORDER BY a.grantee::regrole::text)
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a WHERE p.oid = 'public.get_quote_price_for_line(uuid,uuid,text,uuid)'::regprocedure;`),
      'authenticated:EXECUTE,postgres:EXECUTE');
    assert.equal(scalar(`SELECT string_agg(a.grantee::regrole::text, ',') FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
      WHERE p.oid = 'public._quote_price_for_line_20270502(uuid,uuid,text,uuid)'::regprocedure;`), 'postgres');
    for (const sig of ['public._quote_units_same_20270502(text,text)', 'public._quote_unit_text_20270502(text)']) {
      assert.equal(reportingCan(sig), 'f', sig);
      assert.equal(scalar(`SELECT string_agg(a.grantee::regrole::text, ',') FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
        WHERE p.oid = '${sig}'::regprocedure;`), 'postgres', sig);
    }
  });

  // O-2: an inactive admin and an inactive sales rep are refused.
  const staff = (tag, role) => { const u = id(tag);
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${u}', 't14-${tag}@example.invalid',
      '{"full_name":"[T14] ${tag}","role":"driver"}'::jsonb) ON CONFLICT (id) DO NOTHING;`);
    ok(as(ADMIN, `SELECT public.admin_update_profile('${u}', '${role}', NULL, NULL, NULL, NULL, 't14-${tag}-${RUN}');`), `make ${tag}`);
    owner(`UPDATE public.profiles SET is_active = false WHERE id = '${u}';`);
    return u; };
  const offAdmin = staff('e1a', 'admin');
  const offRep = staff('e1b', 'sales_rep');
  check('1c (O-2) an inactive admin and an inactive sales rep are refused (42501)', () => {
    assert.equal(scalar(`SELECT string_agg(role::text || ':' || is_active, ',' ORDER BY role::text) FROM public.profiles WHERE id IN ('${offAdmin}', '${offRep}');`),
      'admin:false,sales_rep:false');
    assert.match(lookup(offAdmin, P1, 'gal'), /^ERR 42501 NOT_AUTHORIZED/);
    assert.match(lookup(offRep, P1, 'gal'), /^ERR 42501 NOT_AUTHORIZED/);
  });

  // 2. Only sent or revised, unexpired, not deleted quotes; the newest sent one wins; a draft never sent answers nothing.
  const P2 = product('p2');
  quote('q2-old', P2, 8.5);
  const q2 = quote('q2-new', P2, 8.4);
  const P3 = product('p3');
  const q3 = quote('q3', P3, 8.5);
  owner(`UPDATE public.quotes SET expires_at = ${CHI} - 1 WHERE id = '${q3.q}';`);
  const P4 = product('p4');
  const q4 = quote('q4', P4, 8.5);
  owner(`UPDATE public.quotes SET status = 'cancelled' WHERE id = '${q4.q}';`);
  const P5 = product('p5');
  quote('q5', P5, 8.5, { sent: false });
  const P6 = product('p6');
  const q6 = quote('q6', P6, 8.5);
  owner(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${q6.q}';`);
  const P7 = product('p7');
  const q7 = quote('q7', P7, 8.5);
  owner(`UPDATE public.quotes SET status = 'revised' WHERE id = '${q7.q}';`);
  const P8 = product('p8');
  const q8 = quote('q8', P8, 8.5);
  owner(`UPDATE public.quotes SET expires_at = ${CHI} WHERE id = '${q8.q}';`);
  check('2 newest sent quote ($8.40) wins; expired, cancelled, deleted and never-sent: none; revised and expiring today: answered', () => {
    assert.deepEqual(brief(lookup(REP, P2, 'gal')), [840, 'gal', true, q2.number]);
    assert.deepEqual([P3, P4, P5, P6].map((p) => lookup(REP, p, 'gal')), [null, null, null, null]);
    assert.deepEqual(brief(lookup(REP, P7, 'gal')), [850, 'gal', true, q7.number]);
    assert.deepEqual(brief(lookup(REP, P8, 'gal')), [850, 'gal', true, q8.number]);
  });

  // 3. Units: the quote price is per its price unit, else its unit, else the stock unit; the sale's blank unit is the
  //    stock unit; same when equal trimmed, spaces collapsed, lower-case, or under the stock-unit rule.
  const P9 = product('p9');
  quote('q9', P9, 8.5, { unit: '2.5 gal' });
  const P10 = product('p10', '2.5 gal');
  quote('q10', P10, 8.5, { unit: '' });
  const P11 = product('p11');
  quote('q11', P11, 8.5, { priceUnit: 'qt' });
  const P12 = product('p12', 'Unit', 'Unit');
  quote('q12', P12, 10, { unit: 'Unit' });
  check('3 units: 2.5 gal vs Gal not comparable, " 2.5  Gal " is; blank quote unit = stock unit; per qt vs gal not; Unit vs Ea is; blank sale unit = stock unit', () => {
    assert.deepEqual(brief2(lookup(REP, P9, 'Gal')), [false, 'different_unit']);
    assert.equal(lookup(REP, P9, ' 2.5  Gal ').comparable, true);
    assert.deepEqual(brief(lookup(REP, P10, 'Gal')).slice(0, 3), [850, 'Gal', true]);
    assert.deepEqual(brief(lookup(REP, P11, 'gal')).slice(0, 3), [850, 'qt', false]);
    assert.deepEqual(brief2(lookup(REP, P11, null)), [false, 'different_unit'], 'blank sale unit: the stock unit Gal against qt');
    assert.deepEqual(brief2(lookup(REP, P12, 'Ea')), [true, null]);
    assert.deepEqual(brief(lookup(REP, P12, 'Ea')).slice(0, 3), [1000, 'Unit', true]);
    assert.equal(lookup(REP, P1, null).comparable, true);
    assert.equal(lookup(REP, P1, '').comparable, true);
  });

  // 4. The line's own quote line (R36): a converted order's quote is 'accepted', still answered from its line.
  const P13 = product('p13');
  const older = quote('q13-older', P13, 9);
  const conv = quote('q13-convert', P13, 8.5);
  const converted = as(ADMIN, `SELECT public.convert_quote_to_order('${conv.q}', '${ADMIN}', 't14-convert-${RUN}', ${version(conv.q)});`);
  check('4 own quote line: an accepted quote\'s line answers $8.50 (not the newest $9); in another unit not comparable; another product: nothing; unknown line falls back', () => {
    ok(converted, 'convert');
    assert.equal(scalar(`SELECT status FROM public.quotes WHERE id = '${conv.q}';`), 'accepted');
    assert.deepEqual(brief(lookup(REP, P13, 'gal')), [900, 'gal', true, older.number], 'without a quote line: the newest open quote');
    assert.deepEqual(lookup(REP, P13, 'gal', conv.item), { quote_id: conv.q, quote_number: conv.number, quote_item_id: conv.item,
      price_cents: 850, unit_size: 'gal', comparable: true, not_comparable_reason: null });
    assert.deepEqual(brief2(lookup(REP, P13, '2.5 gal', conv.item)), [false, 'different_unit']);
    assert.equal(lookup(REP, P1, 'gal', conv.item), null, 'M-1: this customer\'s sent line of another product anchors to its quote: nothing');
    assert.equal(lookup(REP, P13, 'gal', randomUUID()).quote_number, older.number, 'an unknown quote line is ignored');
  });

  // 5. (R71, split-payer shape) A customer id that is not the quote line's customer, sent with that quote line, answers
  //    nothing from that line: the asked customer's own newest open quote for the product, or NULL.
  const P14 = product('p14');
  const qA = quote('q14-a', P14, 8.5);
  const payerNone = newCustomer('payer-none');
  const payerOwn = newCustomer('payer-own');
  const qB = quote('q14-b', P14, 7, { cust: payerOwn });
  owner(`UPDATE public.quotes SET status = 'accepted' WHERE id = '${qA.q}';`);
  check('5 split-payer shape: payer with no quote + A\'s quote line = NULL; payer with its own open $7 quote + A\'s line = the payer\'s $7 quote', () => {
    assert.equal(lookup(REP, P14, 'gal', qA.item, { cust: payerNone }), null);
    assert.equal(lookup(ADMIN, P14, 'gal', qA.item, { cust: payerNone }), null);
    assert.deepEqual(lookup(REP, P14, 'gal', qA.item, { cust: payerOwn }), { quote_id: qB.q, quote_number: qB.number,
      quote_item_id: qB.item, price_cents: 700, unit_size: 'gal', comparable: true, not_comparable_reason: null });
    assert.deepEqual(brief(lookup(REP, P14, 'gal', qA.item)), [850, 'gal', true, qA.number], 'the order\'s own customer still gets its line');
  });

  // 6. (R63/R64) Only a price THIS customer was sent: moved to B by save_quote and not re-sent: none for A or B;
  //    re-sent to B: B is answered.
  const P15 = product('p15');
  const q15 = quote('q15', P15, 8.5);
  const B15 = newCustomer('b15');
  const move15 = resave(q15.q, P15, 8.5, 'p15-move', { header: { customer_id: B15 } });
  const moved = [lookup(REP, P15, 'gal', null, { cust: B15 }), lookup(REP, P15, 'gal'), lookup(REP, P15, 'gal', q15.item, { cust: B15 })];
  const send15 = send(q15.q, 'p15-b');
  check('6 quote moved to another customer, not re-sent: none for A or B (own line too); re-sent to B: $8.50 for B, none for A', () => {
    ok(move15, 'move to B'); ok(send15, 're-send to B');
    assert.deepEqual(moved, [null, null, null]);
    assert.deepEqual(brief(lookup(REP, P15, 'gal', null, { cust: B15 })), [850, 'gal', true, q15.number]);
    assert.equal(lookup(REP, P15, 'gal'), null);
  });

  // 7. (R50/R59) The price the sent-price lock accepts: an unsent direct edit does not count; a recorded lower price
  //    and a confirmed raise do, only while the live line is in the unit it was sent in.
  const P16 = product('p16');
  const q16 = quote('q16', P16, 10);
  owner(`UPDATE public.quote_items SET price_per_unit = 12, price_override = 12, total_price = 120 WHERE quote_id = '${q16.q}';`);
  const P17 = product('p17');
  const q17 = quote('q17', P17, 10);
  const lower17 = resave(q17.q, P17, 8, 'p17');
  const change17 = scalar(`SELECT COALESCE(string_agg(old_price_cents || '>' || new_price_cents, ','), '') FROM public.quote_price_changes WHERE quote_id = '${q17.q}';`);
  const unticked17 = resave(q17.q, P17, 12, 'p17-raise');
  const P18 = product('p18');
  const q18 = quote('q18', P18, 10);
  const raise18 = resave(q18.q, P18, 12, 'p18', { confirmed: true });
  const P19 = product('p19');
  const q19 = quote('q19', P19, 10);
  owner(`UPDATE public.quote_items SET price_per_unit = 8, price_override = 8, unit_size = 'qt', price_unit = 'qt', total_price = 80 WHERE quote_id = '${q19.q}';
    INSERT INTO public.quote_price_changes (quote_id, quote_item_id, product_id, old_price_cents, new_price_cents, changed_by, sent_version)
      SELECT qi.quote_id, qi.id, qi.product_id, 1000, 800, '${ADMIN}', (SELECT max(version_number) FROM public.quote_versions WHERE quote_id = qi.quote_id)
        FROM public.quote_items qi WHERE qi.quote_id = '${q19.q}';`);
  check('7 sent $10: unsent $12 edit says $10; recorded lower $8 says $8 (unticked raise refused); confirmed raise $12 says $12; live line moved to qt at a recorded $8 says $10/gal', () => {
    assert.equal(lookup(REP, P16, 'gal').price_cents, 1000);
    ok(lower17, 'resave $8');
    assert.equal(change17, '1000>800');
    assert.match(err(unticked17), /QUOTE_PRICE_RAISE_NEEDS_GROWER_CONFIRMATION/);
    assert.equal(lookup(REP, P17, 'gal').price_cents, 800);
    ok(raise18, 'resave $12 confirmed');
    assert.equal(lookup(REP, P18, 'gal').price_cents, 1200);
    assert.deepEqual(brief(lookup(REP, P19, 'gal')).slice(0, 3), [1000, 'gal', true]);
  });

  // 8. A version frozen before 20261027 has no quote_item_id on its snapshot lines: no answer, by either path.
  const P20 = product('p20');
  const q20 = quote('q20', P20, 8.5);
  owner(`UPDATE public.quote_versions v SET snapshot_data = jsonb_set(v.snapshot_data, '{sections}', (
      SELECT jsonb_agg(jsonb_set(sec, '{items}', (SELECT COALESCE(jsonb_agg(it - 'quote_item_id'), '[]'::jsonb)
        FROM jsonb_array_elements(sec -> 'items') it))) FROM jsonb_array_elements(v.snapshot_data -> 'sections') sec))
    WHERE v.quote_id = '${q20.q}';`);
  check('8 snapshot lines without quote_item_id (frozen before 20261027): no answer, with or without the quote line', () => {
    assert.equal(scalar(`SELECT count(*) FROM public.quote_versions v, jsonb_array_elements(v.snapshot_data -> 'sections') s,
      jsonb_array_elements(s -> 'items') i WHERE v.quote_id = '${q20.q}' AND i ? 'quote_item_id';`), '0');
    assert.deepEqual([lookup(REP, P20, 'gal'), lookup(REP, P20, 'gal', q20.item)], [null, null]);
  });

  // 9. (O-2) Two same-unit lines of the product at different prices on the compared quote: "not comparable", naming
  //    the line the pick prefers (highest sort order).
  const P21 = product('p21');
  const q21 = quote('q21', P21, 8.5, { sent: false });
  const second21 = randomUUID();
  asAdmin(`INSERT INTO public.quote_items (id, quote_id, section_id, product_id, sort_order, price_per_unit, price_override, current_cost,
      total_units_needed, unit_size, total_price, calc_mode)
    SELECT '${second21}', quote_id, section_id, product_id, 1, 9, 9, 5.00, 10, 'gal', 90, 'units_direct' FROM public.quote_items WHERE id = '${q21.item}';`);
  const send21 = send(q21.q, 'p21');
  check('9 two same-unit lines at $8.50 and $9 on the newest quote: comparable false, the sort-order-1 line at $9', () => {
    ok(send21, 'send two lines');
    assert.deepEqual(lookup(REP, P21, 'gal'), { quote_id: q21.q, quote_number: q21.number, quote_item_id: second21,
      price_cents: 900, unit_size: 'gal', comparable: false, not_comparable_reason: 'conflicting_prices' });
  });

  // 10. A quote line added after the send is not in the sent version: no answer for its product, by either path.
  const P22 = product('p22');
  const q22 = quote('q22', P22, 8.5);
  const P23 = product('p23');
  const late23 = randomUUID();
  asAdmin(`INSERT INTO public.quote_items (id, quote_id, section_id, product_id, sort_order, price_per_unit, price_override, current_cost,
      total_units_needed, unit_size, total_price, calc_mode)
    SELECT '${late23}', quote_id, section_id, '${P23}', 1, 9, 9, 5.00, 10, 'gal', 90, 'units_direct' FROM public.quote_items WHERE id = '${q22.item}';`);
  check('10 a line added after the send: no answer for it (newest-quote path and own line); the sent line still answers', () => {
    assert.deepEqual([lookup(REP, P23, 'gal'), lookup(REP, P23, 'gal', late23)], [null, null]);
    assert.equal(lookup(REP, P22, 'gal').price_cents, 850);
  });

  // 11. The newest quote is the one SENT last, not the one created last: Y created after X, X sent after Y.
  const P24 = product('p24');
  const qX = quote('q24-x', P24, 8, { sent: false });
  const qY = quote('q24-y', P24, 9, { sent: false });
  const sendY = send(qY.q, 'p24-y');
  owner(`UPDATE public.quotes SET sent_at = now() - interval '1 hour' WHERE id = '${qY.q}';`);
  const sendX = send(qX.q, 'p24-x');
  check('11 X created first but sent last beats Y created last: answers X at $8', () => {
    ok(sendY, 'send Y'); ok(sendX, 'send X');
    assert.equal(scalar(`SELECT (SELECT created_at FROM public.quotes WHERE id = '${qX.q}') < (SELECT created_at FROM public.quotes WHERE id = '${qY.q}')
      AND (SELECT sent_at FROM public.quotes WHERE id = '${qX.q}') > (SELECT sent_at FROM public.quotes WHERE id = '${qY.q}');`), 't');
    assert.deepEqual(brief(lookup(REP, P24, 'gal')), [800, 'gal', true, qX.number]);
  });

  // 12. (Sol r1 MED :127) One unit rule: sent per "gal", the live line saved per "Gal" with a recorded reduction $12 -> $10:
  //     the reduction counts (the live unit is the sent unit), for a sale per gal, " Gal" with a no-break space, or blank.
  const P25 = product('p25');
  const q25 = quote('q25', P25, 12);
  owner(`UPDATE public.quote_items SET price_per_unit = 10, price_override = 10, unit_size = 'Gal', total_price = 100 WHERE quote_id = '${q25.q}';
    INSERT INTO public.quote_price_changes (quote_id, quote_item_id, product_id, old_price_cents, new_price_cents, changed_by, sent_version)
      SELECT qi.quote_id, qi.id, qi.product_id, 1200, 1000, '${ADMIN}', (SELECT max(version_number) FROM public.quote_versions WHERE quote_id = qi.quote_id)
        FROM public.quote_items qi WHERE qi.quote_id = '${q25.q}';`);
  check('12 sent per gal, live per Gal with a recorded $10: $10 for gal, " Gal\u00a0" and a blank sale unit', () => {
    assert.deepEqual(brief(lookup(REP, P25, 'gal')).slice(0, 3), [1000, 'gal', true]);
    assert.deepEqual(brief(lookup(REP, P25, ' Gal\u00a0')).slice(0, 3), [1000, 'gal', true]);
    assert.deepEqual(brief(lookup(REP, P25, null)).slice(0, 3), [1000, 'gal', true]);
  });

  // 13. (Sol r1 MED :118) A unit that is blank after the one normalisation (no-break, ideographic, tab, zero-width
  //     no-break spaces) is blank everywhere: on a gallon-stocked product a quote priced per qt is NOT comparable to it;
  //     a quote unit that is only such spaces means the stock unit.
  const P26 = product('p26');
  quote('q26', P26, 6, { priceUnit: 'qt' });
  const P27 = product('p27');
  quote('q27', P27, 8.5, { unit: '\u00a0', priceUnit: '\u3000\t' });
  check('13 sale unit of only no-break/odd spaces on a Gal product: a per-qt quote is different_unit; a quote unit of only spaces is the stock unit', () => {
    for (const blank of ['\u00a0', '\u3000', '\t\u00a0 ', '\ufeff', '\u2007\u202f']) {
      assert.deepEqual(brief2(lookup(REP, P26, blank)), [false, 'different_unit'], JSON.stringify(blank));
    }
    assert.deepEqual(brief2(lookup(REP, P27, 'Gal')), [true, null]);
    assert.deepEqual(brief2(lookup(REP, P27, '\u00a0')), [true, null]);
  });

  // 14. (Sol r1 MED :172) "Newest" is the latest SENT VERSION's time, not the writable header sent_at: V sent first,
  //     W sent later, then V's header sent_at moved a day ahead: W still answers.
  const P28 = product('p28');
  const qV = quote('q28-v', P28, 8);
  const qW = quote('q28-w', P28, 9);
  owner(`UPDATE public.quotes SET sent_at = now() + interval '1 day' WHERE id = '${qV.q}';`);
  check('14 an older quote\'s header sent_at moved ahead does not change the answer: the later-sent W at $9', () => {
    assert.deepEqual(brief(lookup(REP, P28, 'gal')), [900, 'gal', true, qW.number]);
  });

  // 15. (Sol r1 MED :182) A quote line of THIS customer for THIS product is the only baseline: its quote's snapshot has
  //     no line ids (frozen before 20261027) and the customer has another open quote at $12: no answer, no fall-through.
  //     A quote line of another product keeps the fallback.
  const P29 = product('p29');
  const qL = quote('q29-legacy', P29, 10);
  owner(`UPDATE public.quotes SET status = 'accepted' WHERE id = '${qL.q}';
    UPDATE public.quote_versions v SET snapshot_data = jsonb_set(v.snapshot_data, '{sections}', (
      SELECT jsonb_agg(jsonb_set(sec, '{items}', (SELECT COALESCE(jsonb_agg(it - 'quote_item_id'), '[]'::jsonb)
        FROM jsonb_array_elements(sec -> 'items') it))) FROM jsonb_array_elements(v.snapshot_data -> 'sections') sec))
    WHERE v.quote_id = '${qL.q}';`);
  const qM = quote('q29-other', P29, 12);
  const P30 = product('p30');
  const qN = quote('q30', P30, 7);
  check('15 own quote line on a legacy accepted quote: NULL, not the other open $12 quote; this customer\'s lines of another product: NULL', () => {
    assert.equal(lookup(REP, P29, 'gal', qL.item), null);
    assert.deepEqual(brief(lookup(REP, P29, 'gal')), [1200, 'gal', true, qM.number], 'without the line: the open quote');
    assert.equal(lookup(REP, P29, 'gal', qN.item), null, 'M-1: a sent line of another product anchors: nothing');
    assert.equal(lookup(REP, P30, 'gal', qL.item), null, 'M-1: this customer\'s legacy line anchors: nothing');
  });

  // 16. not_comparable_reason: two per-Unit lines at $10 and $11, sold per Ea (the same under the stock-unit rule):
  //     conflicting_prices, not different_unit.
  const P31 = product('p31', 'Unit', 'Unit');
  const q31 = quote('q31', P31, 10, { unit: 'Unit', sent: false });
  asAdmin(`INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, price_override, current_cost,
      total_units_needed, unit_size, total_price, calc_mode)
    SELECT quote_id, section_id, product_id, 1, 11, 11, 5.00, 10, 'Unit', 110, 'units_direct' FROM public.quote_items WHERE id = '${q31.item}';`);
  const send31 = send(q31.q, 'p31');
  check('16 two per-Unit lines at different prices, sold per Ea: conflicting_prices; sold per qt: different_unit', () => {
    ok(send31, 'send');
    assert.deepEqual(brief2(lookup(REP, P31, 'Ea')), [false, 'conflicting_prices']);
    assert.deepEqual(brief2(lookup(REP, P31, 'qt')), [false, 'different_unit']);
  });

  // 17. (M-1) The anchor is decided by the SENT line, not the live row: quote X sent with line L at $10 for P32, quote Z
  //     sent later at $12 for P32; L's live product then changed to P33. A sale of P32 with L answers X's sent $10
  //     (never Z's $12); a sale of P33 with L answers nothing (P33 was never sent on L).
  const P32 = product('p32');
  const P33 = product('p33');
  const qX17 = quote('q32-x', P32, 10);
  const qZ17 = quote('q32-z', P32, 12);
  owner(`UPDATE public.quote_items SET product_id = '${P33}' WHERE id = '${qX17.item}';`);
  check('17 a quote line whose live product changed after the send: the sent product answers from its own quote ($10, not the other quote\'s $12); the new product: nothing', () => {
    assert.equal(scalar(`SELECT product_id FROM public.quote_items WHERE id = '${qX17.item}';`), P33);
    assert.deepEqual(lookup(REP, P32, 'gal', qX17.item), { quote_id: qX17.q, quote_number: qX17.number, quote_item_id: qX17.item,
      price_cents: 1000, unit_size: 'gal', comparable: true, not_comparable_reason: null });
    assert.equal(lookup(REP, P33, 'gal', qX17.item), null);
    assert.deepEqual(brief(lookup(REP, P32, 'gal')), [1200, 'gal', true, qZ17.number], 'without the line: the newest open quote');
  });

  // 18. (1b-1) Hand-edited data: one line id in the latest sent copies of two of the customer's quotes (A sent first at
  //     $10, B sent later at $12). The anchored answer is the later-sent quote's line, the same on every call.
  const P36 = product('p36');
  const qA18 = quote('q36-a', P36, 10);
  const qB18 = quote('q36-b', P36, 12);
  const shared18 = randomUUID();
  owner(`UPDATE public.quote_versions v SET snapshot_data = jsonb_set(v.snapshot_data, '{sections}', (
      SELECT jsonb_agg(jsonb_set(sec, '{items}', (SELECT COALESCE(jsonb_agg(jsonb_set(it, '{quote_item_id}', '"${shared18}"')), '[]'::jsonb)
        FROM jsonb_array_elements(sec -> 'items') it))) FROM jsonb_array_elements(v.snapshot_data -> 'sections') sec))
    WHERE v.quote_id IN ('${qA18.q}', '${qB18.q}');`);
  check('18 one line id in two quotes\' sent copies (hand-edited): the later-sent quote\'s line answers, on every call', () => {
    assert.equal(scalar(`SELECT count(DISTINCT v.quote_id) FROM public.quote_versions v, jsonb_array_elements(v.snapshot_data -> 'sections') s,
      jsonb_array_elements(s -> 'items') i WHERE i ->> 'quote_item_id' = '${shared18}';`), '2');
    const want = { quote_id: qB18.q, quote_number: qB18.number, quote_item_id: shared18, price_cents: 1200, unit_size: 'gal',
      comparable: true, not_comparable_reason: null };
    for (let n = 0; n < 3; n += 1) assert.deepEqual(lookup(REP, P36, 'gal', shared18), want, `call ${n + 1}`);
  });

  // Probe (report only, M-1 reachability): can a quote line's product change through the screens' save path, on a sent
  // quote and on an accepted (converted) one? save_quote keeps a line's id when the payload names it.
  const P34 = product('p34');
  const P35 = product('p35');
  const q34 = quote('q34', P34, 10);
  const swapSent = resave(q34.q, P35, 10, 'p34-swap');
  const swapSentRow = scalar(`SELECT COALESCE((SELECT product_id::text FROM public.quote_items WHERE id = '${q34.item}'), 'gone')
    || ' / lines of P35: ' || (SELECT count(*) FROM public.quote_items WHERE quote_id = '${q34.q}' AND product_id = '${P35}');`);
  const swapAccepted = resave(conv.q, P35, 8.5, 'p13-swap');
  console.log(`[probe] save_quote product swap on a SENT quote: ${swapSent.status === 0 ? 'allowed' : `refused (${err(swapSent)})`}, old line id now: ${swapSentRow === 'gone' ? swapSentRow : swapSentRow.replace(P35, 'P35').replace(P34, 'P34')}`);
  console.log(`[probe] save_quote product swap on an ACCEPTED (converted) quote: ${swapAccepted.status === 0 ? 'allowed' : `refused (${err(swapAccepted)})`}`);

  if (SOFT && failures) {
    console.log(`RED: ${failures} case(s) failing`);
    process.exitCode = 1;
    return;
  }

  // The production smoke chain passes here and leaves nothing behind.
  assert.match(applyFile(SMOKE).stderr, /SMOKE_PASS_ROLLBACK/);
  console.log('[smoke] smoke-quote-price-lookup.sql passes and rolls back');

  // Refuses a second apply; the reverse refuses autocommit, restores the exact catalog, refuses twice; applies again.
  assert.match(applyFile(MIGRATION, ['-1']).stderr, /QUOTE_PRICE_LOOKUP_PREFLIGHT: already applied/);
  assert.match(applyFile(REVERSE).stderr, /QUOTE_PRICE_LOOKUP_REVERSE: run this file as one transaction/);
  const reversed = applyFile(REVERSE, ['-1']);
  assert.equal(reversed.status, 0, reversed.stderr);
  assert.equal(catalog(), before, 'the reverse restores the exact catalog');
  assert.match(applyFile(REVERSE, ['-1']).stderr, /QUOTE_PRICE_LOOKUP_REVERSE: not applied/);
  const forward = applyFile(MIGRATION, ['-1']);
  assert.equal(forward.status, 0, forward.stderr);
  assert.equal(catalog(), after, 'forward again gives the same catalog');
  console.log('[apply] second apply refused; reverse refuses autocommit, restores the catalog, refuses twice; applies again');
  console.log(`QUOTE_PRICE_LOOKUP_PROOF_PASS ${passes} cases`);
}

try {
  main();
} finally {
  if (!REUSE) removeContainer();
}
