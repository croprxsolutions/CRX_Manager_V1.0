#!/usr/bin/env node
/**
 * Real-schema proof for 20270316130000_rep_own_customer_ar_aging.sql (X8): a sales rep reads the aging of
 * their OWN customers (the rep is a recipient in customers.default_commission_split, Mason 28 Nov), an
 * admin reads any customer, and get_ar_aging stays exactly the admin report it was.
 *
 * Builds the checked-in baseline and every post-baseline migration before the candidate in a
 * network-disabled PostgreSQL container (scripts/smoke/undo-paths/harness.mjs), seeds invented customers
 * and posted invoices, then:
 *   0. FIDELITY: the replayed get_ar_aging(date) is the live body the preflight pins;
 *   1. BEFORE: a rep's get_ar_aging is refused with the text the Financials tab shows today, and
 *      get_customer_ar_aging does not exist;
 *   2. APPLY: POSTFLIGHT_OK; SECURITY DEFINER, search_path, grants (authenticated + service_role only),
 *      the impl executable by no API role;
 *   3. ADMIN IDENTICAL: get_ar_aging returns the same rows, in the same order, as before the candidate,
 *      today and as of 40 days ago; get_customer_ar_aging gives an admin each customer's same row;
 *   4. REP SCOPE: rep A reads own customer X (in the split) and shared customer S; rep A is refused
 *      (CUSTOMER_SCOPE_DENIED) on rep B's customer Y, an empty split, no split and an unknown id; rep B
 *      reads Y and S, not X; an inactive rep in X's split, a driver and an applicator are refused; anon
 *      cannot execute; a rep's get_ar_aging is still refused;
 *   5. NO COST: the output columns are exactly get_ar_aging's eleven, none about cost, margin or profit;
 *   6. RE-APPLY refused by the preflight; ROLLBACK (the file's recipe) restores the pinned body.
 *
 * Run: node scripts/smoke/prove-rep-own-customer-ar-aging-real-schema.mjs   (needs Docker; never touches live)
 * Keep the database: X8_PROOF_KEEP=1; re-run on it: UNDO_PATHS_CONTAINER=<name> X8_PROOF_REUSE=1 (left running; a re-run
 * first rolls the candidate back with the recipe in step 6).
 * Prints REP_OWN_CUSTOMER_AR_AGING_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, psql, scalar, attempt, asUser, refuse, USERS, ROOT, NAME, docker, id } from './undo-paths/harness.mjs';

const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = '20270316130000_rep_own_customer_ar_aging.sql';
const PRIOR = '20261208100000_ki18_batch3_aging_ranges_and_chicago_default.sql';
const PIN = 'd8cee7b2fd320100a86d74880d81ef4c';
const reuse = process.env.X8_PROOF_REUSE === '1';
const lf = (f) => readFileSync(path.join(MIGRATIONS, f), 'utf8').replaceAll('\r\n', '\n');

const REP_A = USERS.rep;
const REP_B = id('b2');
const IN_REP = id('b3');
const C = { X: id('c1'), Y: id('c2'), S: id('c3'), E: id('c4'), N: id('c5') };
const UNKNOWN = id('c9');
const COLUMNS = 'customer_id,farm_name,current_amount,days_30,days_60,days_90,over_90,total_outstanding,prepay_balance_cents,open_credit_cents,unavailable_reason';

function apply(file) {
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/x8-file.sql'], { input: lf(file) });
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/x8-file.sql'], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}

/** The rollback recipe in the candidate's header: get_ar_aging from PRIOR, then drop the two new functions. */
function rollback() {
  const src = lf(PRIOR);
  const start = src.indexOf('CREATE OR REPLACE FUNCTION public.get_ar_aging(');
  const end = src.indexOf('$function$;', src.indexOf('AS $function$', start)) + '$function$;'.length;
  psql(`BEGIN;
${src.slice(start, end)}
DROP FUNCTION IF EXISTS public.get_customer_ar_aging(uuid);
DROP FUNCTION IF EXISTS public._get_ar_aging_impl_20270316(date, uuid);
DELETE FROM supabase_migrations.schema_migrations WHERE name = '${path.basename(CANDIDATE, '.sql')}';
COMMIT;`);
}

const split = (...parts) => `'${JSON.stringify({ splits: parts.map(([uid, name, percentage]) => ({ recipient: name, recipient_user_id: uid, percentage })) })}'::jsonb`;

function seed() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${REP_B}', 'x8-rep-b@example.invalid', '{"full_name":"[X8] Rep B","role":"sales_rep"}'::jsonb),
    ('${IN_REP}', 'x8-inactive-rep@example.invalid', '{"full_name":"[X8] Inactive Rep","role":"sales_rep"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;`);
  psql(`SET session_replication_role = replica; UPDATE public.profiles SET is_active = false WHERE id = '${IN_REP}'; SET session_replication_role = origin;`, { user: 'supabase_admin' });
  // Invented rows; triggers are off for the seed only (replica role), so the split JSON and posted
  // invoices need no full lifecycle. The functions under test run afterwards with triggers on.
  const inv = (n, cust, days, cents) => `('${id(`d${n}`)}', 'X8-INV-${n}', '${cust}', 'chemical_sale', 'posted',
      ${"(now() AT TIME ZONE 'America/Chicago')::date"} - ${days + 30}, ${"(now() AT TIME ZONE 'America/Chicago')::date"} - ${days}, ${cents}, now() - interval '${days + 30} days', '${USERS.admin}')`;
  const sql = `SET session_replication_role = replica;
INSERT INTO public.customers (id, farm_name, default_commission_split, prepay_balance_cents) VALUES
  ('${C.X}', '[X8] Farm X (rep A + inactive rep)', ${split([REP_A, '[UNDO] Rep', 60], [IN_REP, '[X8] Inactive Rep', 40])}, 12500),
  ('${C.Y}', '[X8] Farm Y (rep B)', ${split([REP_B, '[X8] Rep B', 100])}, 0),
  ('${C.S}', '[X8] Farm S (shared A + B)', ${split([REP_A, '[UNDO] Rep', 50], [REP_B, '[X8] Rep B', 50])}, 0),
  ('${C.E}', '[X8] Farm E (empty split)', '{"splits":[]}'::jsonb, 0),
  ('${C.N}', '[X8] Farm N (no split)', NULL, 0);
INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, posted_at, created_by) VALUES
  ${inv(1, C.X, 10, 100000)},
  ${inv(2, C.X, 45, 25000)},
  ${inv(3, C.Y, 70, 30000)},
  ${inv(4, C.S, 130, 40000)},
  ${inv(5, C.E, 5, 10000)},
  ${inv(6, C.N, 5, 5000)};
SET session_replication_role = origin;`;
  // -1 wraps only -c/-f input in one transaction, so the seed goes through a file like apply().
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/x8-seed.sql'], { input: sql });
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/x8-seed.sql'], { allowFailure: true });
  assert.equal(r.status, 0, `seed failed:\n${r.stderr}`);
}

/** The rows a call returns, in order, as JSON text (`ok|[...]`), or `<sqlstate>|<message>`. */
function rows(uid, call) {
  return attempt(uid, `${asUser(`SELECT COALESCE(json_agg(row_to_json(q))::text, '[]') INTO v FROM (SELECT * FROM ${call}) q;`)}`);
}
function refused(uid, call) {
  return attempt(uid, `${refuse(`PERFORM * FROM ${call};`)} v := t;`).replace(/^ok\|/, '');
}
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";

try {
  if (!reuse) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  // Only a reused database can hold an earlier run's candidate (exact signature, public schema).
  if (reuse && scalar("SELECT to_regprocedure('public.get_customer_ar_aging(uuid)') IS NOT NULL;") === 't') rollback();
  if (scalar(`SELECT count(*) FROM public.customers WHERE id = '${C.X}';`) === '0') seed();

  // 0. FIDELITY.
  assert.equal(scalar("SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.get_ar_aging(date)'::regprocedure;"), PIN,
    'the replayed get_ar_aging is not the live body the preflight pins');
  assert.ok(lf(CANDIDATE).includes(`'${PIN}'`), 'the preflight does not pin get_ar_aging');
  console.log('[x8] FIDELITY: replayed get_ar_aging(date) matches the pinned live body');

  // 1. BEFORE.
  const before = {
    today: rows(USERS.admin, `public.get_ar_aging(${TODAY})`),
    past: rows(USERS.admin, `public.get_ar_aging(${TODAY} - 40)`),
  };
  assert.ok(before.today.startsWith('ok|['), `admin get_ar_aging failed before: ${before.today}`);
  assert.ok(before.past.startsWith('ok|['), `admin get_ar_aging (40 days ago) failed before: ${before.past}`);
  const seededToday = JSON.parse(before.today.slice(3)).filter((r) => Object.values(C).includes(r.customer_id));
  assert.equal(seededToday.length, 5, `all five seeded customers must owe today: ${before.today}`);
  const rowX = seededToday.find((r) => r.customer_id === C.X);
  assert.deepEqual([rowX.current_amount, rowX.days_30, rowX.total_outstanding, rowX.prepay_balance_cents], [1000, 250, 1250, 12500], 'farm X aging is not as seeded');
  assert.equal(refused(REP_A, `public.get_ar_aging(${TODAY})`), 'Permission denied: requires admin role');
  assert.match(refused(USERS.admin, `public.get_customer_ar_aging('${C.X}'::uuid)`), /function public\.get_customer_ar_aging\(uuid\) does not exist/);
  console.log('[x8] BEFORE: a rep is refused "Permission denied: requires admin role"; get_customer_ar_aging does not exist');

  // 2. APPLY.
  const a = apply(CANDIDATE);
  assert.equal(a.status, 0, `the candidate failed to apply:\n${a.output}`);
  assert.match(a.output, /POSTFLIGHT_OK rep_own_customer_ar_aging/, `no POSTFLIGHT_OK:\n${a.output}`);
  const attrs = (sig) => scalar(`SELECT p.prosecdef::text || '|' || p.provolatile::text || '|' || array_to_string(p.proconfig, ';')
      || '|' || ${['anon', 'authenticated', 'service_role', 'metabase_ro'].map((r) => `has_function_privilege('${r}', '${sig}', 'EXECUTE')::text`).join(" || ',' || ")}
    FROM pg_proc p WHERE p.oid = '${sig}'::regprocedure;`);
  assert.equal(attrs('public.get_customer_ar_aging(uuid)'), 'true|s|search_path=public, pg_temp|false,true,true,false');
  assert.equal(attrs('public._get_ar_aging_impl_20270316(date, uuid)'), 'false|s|search_path=public, pg_temp|false,false,false,false');
  assert.equal(attrs('public.get_ar_aging(date)'), 'true|s|search_path=public, pg_temp|false,true,true,false');
  console.log('[x8] APPLY: POSTFLIGHT_OK; definer|stable|config|anon,authenticated,service_role,metabase_ro =', attrs('public.get_customer_ar_aging(uuid)'));

  // 3. ADMIN IDENTICAL.
  assert.equal(rows(USERS.admin, `public.get_ar_aging(${TODAY})`), before.today, 'admin get_ar_aging (today) changed');
  assert.equal(rows(USERS.admin, `public.get_ar_aging(${TODAY} - 40)`), before.past, 'admin get_ar_aging (40 days ago) changed');
  for (const [k, cust] of Object.entries(C)) {
    const one = JSON.parse(rows(USERS.admin, `public.get_customer_ar_aging('${cust}')`).slice(3));
    assert.deepEqual(one, seededToday.filter((r) => r.customer_id === cust), `admin row for ${k} differs from get_ar_aging`);
  }
  assert.equal(rows(USERS.admin, `public.get_customer_ar_aging('${UNKNOWN}')`), 'ok|[]', 'admin, unknown customer: no row');
  console.log('[x8] ADMIN IDENTICAL: get_ar_aging rows unchanged (today and 40 days ago); get_customer_ar_aging = the same row per customer');

  // 4. REP SCOPE.
  const same = (uid, cust, label) => {
    assert.equal(rows(uid, `public.get_customer_ar_aging('${cust}')`), rows(USERS.admin, `public.get_customer_ar_aging('${cust}')`), label);
    console.log(`[x8] REP SCOPE: ${label}: sees the admin's row`);
  };
  const denied = (uid, call, expect, label) => {
    assert.equal(refused(uid, call), expect, label);
    console.log(`[x8] REP SCOPE: ${label}: ${expect}`);
  };
  same(REP_A, C.X, 'rep A on own customer X');
  same(REP_A, C.S, 'rep A on shared customer S');
  same(REP_B, C.Y, 'rep B on own customer Y');
  same(REP_B, C.S, 'rep B on shared customer S');
  denied(REP_A, `public.get_customer_ar_aging('${C.Y}')`, 'CUSTOMER_SCOPE_DENIED', "rep A on rep B's customer Y");
  denied(REP_B, `public.get_customer_ar_aging('${C.X}')`, 'CUSTOMER_SCOPE_DENIED', "rep B on rep A's customer X");
  denied(REP_A, `public.get_customer_ar_aging('${C.E}')`, 'CUSTOMER_SCOPE_DENIED', 'rep A on an empty split');
  denied(REP_A, `public.get_customer_ar_aging('${C.N}')`, 'CUSTOMER_SCOPE_DENIED', 'rep A on no split');
  denied(REP_A, `public.get_customer_ar_aging('${UNKNOWN}')`, 'CUSTOMER_SCOPE_DENIED', 'rep A on an unknown id');
  denied(IN_REP, `public.get_customer_ar_aging('${C.X}')`, 'INSUFFICIENT_ROLE', "inactive rep in X's split");
  denied(USERS.driver, `public.get_customer_ar_aging('${C.X}')`, 'INSUFFICIENT_ROLE', 'driver');
  denied(USERS.applicator, `public.get_customer_ar_aging('${C.X}')`, 'INSUFFICIENT_ROLE', 'applicator');
  // The scope rests on the split, so a rep must not be able to put themselves on another rep's split.
  const selfAdd = attempt(REP_A, `${refuse(`UPDATE public.customers SET default_commission_split = ${split([REP_A, '[UNDO] Rep', 100])} WHERE id = '${C.Y}';`)} v := t;`);
  assert.notEqual(selfAdd, 'ok|NOT REFUSED', "a rep could rewrite another rep's commission split");
  console.log(`[x8] REP SCOPE: rep A rewriting Y's split is refused: ${selfAdd}`);
  denied(REP_A, `public.get_ar_aging(${TODAY})`, 'Permission denied: requires admin role', 'rep A on the admin report');
  denied(REP_A, `public._get_ar_aging_impl_20270316(${TODAY}, '${C.Y}')`, 'permission denied for function _get_ar_aging_impl_20270316', 'rep A on the impl');
  assert.equal(scalar("SELECT has_function_privilege('anon', 'public.get_customer_ar_aging(uuid)', 'EXECUTE');"), 'f');
  console.log('[x8] REP SCOPE: anon cannot execute');

  // 5. NO COST.
  const cols = scalar(`SELECT string_agg(n, ',' ORDER BY o) FROM pg_proc p, unnest(p.proargnames, p.proargmodes) WITH ORDINALITY AS a(n, m, o)
    WHERE p.oid = 'public.get_customer_ar_aging(uuid)'::regprocedure AND m = 't';`);
  assert.equal(cols, COLUMNS, 'output columns are not exactly get_ar_aging\'s');
  assert.doesNotMatch(cols, /cost|margin|profit/i);
  console.log(`[x8] NO COST: columns = ${cols}`);

  // 6. RE-APPLY and ROLLBACK.
  const again = apply(CANDIDATE);
  assert.notEqual(again.status, 0, 'a second apply must be refused');
  assert.match(again.output, /PREFLIGHT_REP_AR_AGING_DRIFT/);
  rollback();
  assert.equal(scalar("SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.get_ar_aging(date)'::regprocedure;"), PIN, 'rollback did not restore the pinned body');
  assert.equal(rows(USERS.admin, `public.get_ar_aging(${TODAY})`), before.today, 'rollback changed the admin report');
  assert.equal(attrs('public.get_ar_aging(date)'), 'true|s|search_path=public, pg_temp|false,true,true,false', 'rollback changed get_ar_aging grants');
  console.log('[x8] RE-APPLY refused; ROLLBACK restores the pinned body, rows and grants');

  console.log('\nREP_OWN_CUSTOMER_AR_AGING_PROOF_PASS');
} finally {
  if (!reuse && process.env.X8_PROOF_KEEP !== '1') removeContainer();
}
