#!/usr/bin/env node
/**
 * Real-schema proof for 20270410120000_payments_received_one_list.sql (X3/X7: Payment History counts payments the way
 * Month-End does; Mason 1 Dec: a returned check stays in the month it was paid and comes off in the month it bounced).
 *
 * Builds the production baseline plus every post-baseline migration before the candidate in a network-disabled
 * PostgreSQL container (scripts/smoke/undo-paths/harness.mjs), adds an Office user, then copies that database
 * (CREATE DATABASE ... TEMPLATE) so every run starts clean. Fixtures go through the app's own functions as the
 * signed-in admin (allocate_payment, create_prepay_check_splits, void_payment, record_returned_check,
 * close_accounting_period). A return is always recorded today, so its recorded day (and a Prepay Credits check's entry
 * time) is then moved to the case's day with triggers off: a fixture shortcut, named per case.
 *   BEFORE (red): get_payments_received does not exist; Month-End's payments figure is read for every month
 *                 Jan 2025 - Feb 2027 (all customers) and October's review token and close receipt are kept.
 *   APPLY:  POSTFLIGHT_OK; a second apply is refused by the md5 pin.
 *   AFTER (green): cases 1-9 of the plan (section 7), each printed.
 *   SPEED:  Payment History's all-dates read before (its three table reads) and after (get_payments_received), on a
 *           bulk copy of synthetic rows.
 *   ROLLBACK: scripts/smoke/payments-received-one-list-reverse.sql puts back the M9 body and drops the new functions;
 *           every month and October's token equal BEFORE; the migration then applies again.
 *
 * Run: node scripts/smoke/prove-payments-received-one-list-real-schema.mjs   (needs Docker; never touches live)
 * UNDO_PATHS_CONTAINER=<name> reuses a container already built to just before the candidate (with seeded users).
 * Prints PAYMENTS_RECEIVED_ONE_LIST_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildContainer, removeContainer, seedUsers, docker, USERS, ROOT, NAME, id } from './undo-paths/harness.mjs';

const CANDIDATE = '20270410120000_payments_received_one_list.sql';
const MIGRATION = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const REVERSE = readFileSync(path.join(ROOT, 'scripts', 'smoke', 'payments-received-one-list-reverse.sql'), 'utf8').replaceAll('\r\n', '\n');
const OLD_MD5 = 'ddcb48527532473765d70796cca66f50';
const NEW_MD5 = 'cc39c3a6cb0b647950e361bd02de3753';
const RUN = randomUUID().slice(0, 8);
const DB = `x3x7_${RUN}`;
const ADMIN = USERS.admin;
const OFFICE = id('a5');

const psqlArgs = (user = 'postgres', db = DB) => ['exec', '-i', NAME, 'psql', '-U', user, '-d', db, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-A', '-t'];
const sql = (text, { user, db, allowFailure } = {}) => docker(psqlArgs(user, db), { input: text, allowFailure });
const val = (text, opts) => sql(text, opts).stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '';
const json = (text) => JSON.parse(val(text));
const claims = (uid) => `SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true), set_config('request.jwt.claim.sub', '${uid}', true);`;
/** One call as the signed-in user (role authenticated), rolled back; returns its single value. */
const as = (uid, expr) => val(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT (${expr})::text; ROLLBACK;`);
/** The error message of a call that must fail (as the signed-in user). */
const refusedAs = (uid, expr) => {
  const r = sql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT (${expr})::text; ROLLBACK;`, { allowFailure: true });
  assert.notEqual(r.status, 0, `${expr} as ${uid} must be refused`);
  return r.stderr;
};
/** Fixture writes through the app's functions as the admin, committed. */
const asAdmin = (body) => sql(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated; ${body} COMMIT;`);
/** Fixture shortcut: a day moved with triggers off (a return is always recorded today). */
const shift = (body) => sql(`BEGIN; SET LOCAL session_replication_role = replica; ${body} COMMIT;`, { user: 'supabase_admin' });
/** Applies a file as the apply script does (one transaction, stop on error); `oneTransaction: false` = autocommit. */
function applyFile(text, name, { oneTransaction = true } = {}) {
  const host = path.join(tmpdir(), `x3x7-${RUN}-${name}`);
  writeFileSync(host, text, 'utf8');
  try { docker(['cp', host, `${NAME}:/tmp/x3x7-${RUN}-${name}`]); } finally { unlinkSync(host); }
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', DB, '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    ...(oneTransaction ? ['-1'] : []), '-f', `/tmp/x3x7-${RUN}-${name}`], { allowFailure: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const newFunctions = () => val("SELECT count(*) FROM pg_proc WHERE proname IN ('get_payments_received', '_payments_received_rows_20270410');");
const md5 = () => val("SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public._month_payments_received_20270208(date,date)'::regprocedure;");

// Customers (fresh ids per run) and the payment each case makes.
const C = Object.fromEntries(['G', 'H', 'J', 'Y', 'V', 'E', 'G2', 'SA', 'SB', 'SC', 'SD', 'SE', 'SF', 'SBR', 'SH', 'SI', 'SK']
  .map((k) => [k, randomUUID()]));
const pay = (k, cents, method, num, day, key) => `SELECT (public.allocate_payment('${C[k]}', ${cents}, '${method}', '${num}', ${method === 'check' ? `'${num}'` : 'NULL'},
  DATE '${day}', 'x3x7', '[]'::jsonb, '${ADMIN}', 'x3x7-${key}-${RUN}') ->> 'allocation_set_id');`;
const setOf = (k, num) => `(SELECT id FROM public.allocation_sets WHERE customer_id = '${C[k]}' AND COALESCE(check_number, reference_number) = '${num}')`;
const prepay = (k, ref, splits, key) => `SELECT public.create_prepay_check_splits('${C[k]}', '${ref}', '${JSON.stringify(splits)}'::jsonb, '${ADMIN}', 'x3x7-${key}-${RUN}');`;
const creditOf = (k, ref) => `(SELECT min(id::text)::uuid FROM public.prepay_credits WHERE customer_id = '${C[k]}' AND source_reference = '${ref}')`;
const ret = (set, credit, bank, key) => `SELECT public.record_returned_check(${set}, DATE '${bank}', 'NSF', '${ADMIN}', 'x3x7-${key}-${RUN}', ${credit});`;
const retOf = (k) => `(SELECT id FROM public.money_reversals WHERE customer_id = '${C[k]}' AND kind = 'returned_check')`;
// Month-End's payments figure, and the list's, for one month (all customers or one).
const monthEnd = (m) => val(`SELECT payment_count || '|' || total_cents FROM public._month_payments_received_20270208(DATE '${m}-01', (DATE '${m}-01' + interval '1 month - 1 day')::date);`);
const listOf = (m, k) => val(`SELECT count(*) FILTER (WHERE counts) || '|' || round(COALESCE(sum(cents), 0)) || '|' || count(*) FILTER (WHERE NOT counts) || '|' || COALESCE(-sum(cents) FILTER (WHERE NOT counts), 0)
  FROM public._payments_received_rows_20270410(DATE '${m}-01', (DATE '${m}-01' + interval '1 month - 1 day')::date) ${k ? `WHERE customer_id = '${C[k]}'` : ''};`);
const MONTHS = Array.from({ length: 26 }, (_, i) => { const d = new Date(Date.UTC(2025, i, 1)); return d.toISOString().slice(0, 7); });
// October's review token and close receipt (the period row), read as the admin.
const OCT = `BEGIN; ${claims(ADMIN)} SELECT (public.get_monthly_summary(DATE '2026-10-01', DATE '2026-10-31') ->> 'review_token') || '|'
  || (SELECT to_jsonb(p) - 'updated_at' FROM public.accounting_periods p WHERE period_end = DATE '2026-10-31')::text; ROLLBACK;`;

function seedFixtures() {
  sql(`INSERT INTO public.customers (id, farm_name, is_active) VALUES ${Object.entries(C).map(([k, v]) => `('${v}', '[X3X7] Farm ${k} ${RUN}', true)`).join(', ')};`);
  // Case 1: Mason's example. Case 4: paid and returned in July. Case 5: across a year. Case 6: void vs returned.
  // Staging's November shape, in June 2026: 8 Record Payments ($4,118), 3 Prepay Credits checks ($900), 1 voided,
  // returns of $1,000 (paid in May), $1,700 (paid in June) and $400 (a Prepay Credits check), net $1,918.
  asAdmin([
    pay('G', 100000, 'check', '1001', '2026-10-05', 'g'), pay('J', 100000, 'check', '5501', '2026-07-05', 'j'),
    pay('Y', 100000, 'check', '7001', '2025-12-28', 'y'), pay('V', 50000, 'check', '8001', '2026-03-10', 'v1'),
    pay('V', 70000, 'check', '8002', '2026-03-12', 'v2'), pay('G2', 100000, 'check', '1002', '2026-05-05', 'g2'),
    pay('SA', 61200, 'check', '6301', '2026-06-02', 'sa1'), pay('SB', 48000, 'ach', 'ACH-1', '2026-06-04', 'sb1'),
    pay('SC', 170000, 'check', '6311', '2026-06-06', 'sc'), pay('SD', 27550, 'check', '6318', '2026-06-09', 'sd'),
    pay('SE', 42000, 'check', '6324', '2026-06-12', 'se'), pay('SBR', 9500, 'check', '6327', '2026-06-13', 'sbr'),
    pay('SA', 31825, 'check', '6330', '2026-06-17', 'sa2'), pay('SF', 15000, 'ach', 'ACH-2', '2026-06-19', 'sf'),
    pay('SB', 16225, 'check', '6342', '2026-06-24', 'sb2'),
    prepay('H', '6230', [{ label: 'A', amount_cents: 25000 }, { label: 'B', amount_cents: 15000 }], 'h'),
    prepay('SH', '6230', [{ label: 'A', amount_cents: 25000 }, { label: 'B', amount_cents: 15000 }], 'sh'),
    prepay('SI', '6240', [{ label: 'A', amount_cents: 30000 }], 'si'), prepay('SK', '6250', [{ label: 'A', amount_cents: 20000 }], 'sk'),
    `SELECT public.void_payment(${setOf('V', '8001')}, 'entered twice', '${ADMIN}', 'x3x7-void-${RUN}');`,
    `SELECT public.void_payment(${setOf('SBR', '6327')}, 'entered twice', '${ADMIN}', 'x3x7-voidbr-${RUN}');`,
  ].join('\n'));
  // Prepay Credits checks are entered "now": move each check's buckets (one created_at) to its case's day.
  shift(`UPDATE public.prepay_credits SET created_at = TIMESTAMPTZ '2026-10-05 10:00 America/Chicago' WHERE customer_id = '${C.H}';
    UPDATE public.prepay_credits SET created_at = TIMESTAMPTZ '2026-06-04 10:00 America/Chicago' WHERE customer_id = '${C.SH}';
    UPDATE public.prepay_credits SET created_at = TIMESTAMPTZ '2026-06-10 10:00 America/Chicago' WHERE customer_id = '${C.SI}';
    UPDATE public.prepay_credits SET created_at = TIMESTAMPTZ '2026-06-15 10:00 America/Chicago' WHERE customer_id = '${C.SK}';`);
  // Case 9 edge rows: an old payments-table row, a non-payment allocation set, a payment saved with no total.
  sql(`INSERT INTO public.payments (customer_id, payment_date, amount, payment_method, reference_number, recorded_by)
      VALUES ('${C.E}', DATE '2026-02-10', 123.45, 'check', 'OLD-1', '${ADMIN}');
    INSERT INTO public.allocation_sets (entity_type, entity_id, customer_id, is_active, created_by, payment_date, total_payment_cents, total_allocated_cents)
      VALUES ('invoice', gen_random_uuid(), '${C.E}', true, '${ADMIN}', DATE '2026-02-11', 5000, 5000),
             ('payment', gen_random_uuid(), '${C.E}', true, '${ADMIN}', DATE '2026-02-12', NULL, 7700);
    -- Case 10: an old payments-table row of $10.005 (a fraction of a cent), alone in July 2024.
    INSERT INTO public.payments (customer_id, payment_date, amount, payment_method, reference_number, recorded_by)
      VALUES ('${C.E}', DATE '2024-07-01', 10.005, 'check', 'SUBCENT-1', '${ADMIN}');`);
  // October is closed (the review ticked) before any check comes back.
  asAdmin(`SELECT public.close_accounting_period(DATE '2026-10-31', '${ADMIN}', 'x3x7-close-oct-${RUN}',
    public.get_monthly_summary(DATE '2026-10-01', DATE '2026-10-31') ->> 'review_token', true, true);`);
}

function recordReturns() {
  // Each return is recorded today through the app, then moved to its case's recorded day (bank date kept before it).
  asAdmin([
    ret(setOf('G', '1001'), 'NULL', '2026-10-30', 'rg'), ret('NULL', creditOf('H', '6230'), '2026-10-30', 'rh'),
    ret(setOf('J', '5501'), 'NULL', '2026-07-18', 'rj'), ret(setOf('Y', '7001'), 'NULL', '2026-01-02', 'ry'),
    ret(setOf('V', '8002'), 'NULL', '2026-03-30', 'rv'), ret(setOf('G2', '1002'), 'NULL', '2026-05-30', 'rg2'),
    ret(setOf('SC', '6311'), 'NULL', '2026-06-18', 'rsc'), ret('NULL', creditOf('SH', '6230'), '2026-06-23', 'rsh'),
  ].join('\n'));
  shift([['G', '2026-11-03'], ['H', '2026-11-03'], ['J', '2026-07-20'], ['Y', '2026-01-04'], ['V', '2026-04-02'],
    ['G2', '2026-06-03'], ['SC', '2026-06-20'], ['SH', '2026-06-24']]
    .map(([k, d]) => `UPDATE public.money_reversals SET entry_date = DATE '${d}' WHERE id = ${retOf(k)};`).join('\n'));
}

function speed() {
  // Synthetic volume: 5,000 Record Payments, 1,000 Prepay Credits checks (2 buckets, one audit row each), 100 returns.
  sql(`INSERT INTO public.customers (id, farm_name, is_active) SELECT gen_random_uuid(), '[X3X7] Bulk ' || g, true FROM generate_series(1, 200) g;
    CREATE TEMP TABLE bulk_c AS SELECT id, row_number() OVER (ORDER BY id) n FROM public.customers WHERE farm_name LIKE '[X3X7] Bulk %';
    SET session_replication_role = replica;
    INSERT INTO public.allocation_sets (entity_type, entity_id, customer_id, is_active, created_by, payment_date, total_payment_cents, total_allocated_cents, payment_method, check_number)
      SELECT 'payment', gen_random_uuid(), c.id, true, '${ADMIN}', DATE '2020-01-01' + (g % 1000), 10000 + g, 10000 + g, 'check', 'B' || g
        FROM generate_series(1, 5000) g JOIN bulk_c c ON c.n = 1 + g % 200;
    INSERT INTO public.prepay_credits (customer_id, original_amount_cents, balance_cents, source_type, source_reference, created_at)
      SELECT c.id, 5000, 5000, 'check', 'P' || g, TIMESTAMPTZ '2020-01-01 12:00' + (g || ' hours')::interval
        FROM generate_series(1, 1000) g JOIN bulk_c c ON c.n = 1 + g % 200, generate_series(1, 2) b;
    INSERT INTO public.financial_audit_log (operation_type, entity_type, entity_id, new_values, actor_user_id)
      SELECT 'prepay_credit_created', 'prepay_credit', min(pc.id::text)::uuid, jsonb_build_object('credit_ids', jsonb_agg(pc.id::text)), '${ADMIN}'
        FROM public.prepay_credits pc WHERE pc.source_reference LIKE 'P%' AND pc.customer_id IN (SELECT id FROM bulk_c) GROUP BY pc.customer_id, pc.created_at;
    -- Other audit rows the Prepay Credits lookup must skip.
    INSERT INTO public.financial_audit_log (operation_type, entity_type, entity_id, new_values, actor_user_id)
      SELECT 'payment_allocated', 'allocation_set', gen_random_uuid(), jsonb_build_object('n', g), '${ADMIN}' FROM generate_series(1, 20000) g;
    INSERT INTO public.money_reversals (kind, customer_id, entry_date, occurred_on, amount_cents, reference, reason, allocation_set_id, performed_by)
      SELECT 'returned_check', a.customer_id, a.payment_date + 10, a.payment_date + 9, a.total_payment_cents, a.check_number, 'NSF', a.id, '${ADMIN}'
        FROM public.allocation_sets a WHERE a.check_number LIKE 'B%' AND a.check_number::text ~ '^B[0-9]+$' AND substr(a.check_number, 2)::int % 50 = 0;
    SET session_replication_role = origin;
    ANALYZE;`, { user: 'supabase_admin' });
  const ms = (q, uid) => {
    const r = sql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; EXPLAIN (ANALYZE, FORMAT JSON) ${q}; ROLLBACK;`);
    return Math.round(Number(/"Execution Time": ([\d.]+)/.exec(r.stdout)[1]));
  };
  const best = (q, uid) => Math.min(...[1, 2, 3].map(() => ms(q, uid)));
  // Before: the three reads the old screen made (all rows; PostgREST paged them 1,000 at a time).
  const before = best(`SELECT a.*, c.farm_name FROM public.allocation_sets a LEFT JOIN public.customers c ON c.id = a.customer_id ORDER BY a.created_at DESC, a.id`, ADMIN)
    + best(`SELECT pc.id, pc.customer_id, pc.created_at, pc.source_reference, pc.reference_number, pc.original_amount_cents FROM public.prepay_credits pc
        WHERE pc.source_type = 'check' AND pc.allocation_set_id IS NULL AND pc.original_amount_cents > 0 ORDER BY pc.created_at DESC, pc.id`, ADMIN)
    + best(`SELECT id, entry_date, allocation_set_id, prepay_credit_id FROM public.money_reversals WHERE kind = 'returned_check' ORDER BY id`, ADMIN);
  const after = best('SELECT public.get_payments_received()', ADMIN);
  const listRows = val(`BEGIN; ${claims(ADMIN)} SELECT jsonb_array_length(public.get_payments_received()); ROLLBACK;`);
  return { before, after, listRows };
}

const REUSE = Boolean(process.env.UNDO_PATHS_CONTAINER);
let dbMade = false;
try {
  if (!REUSE) {
    buildContainer({ stopBefore: CANDIDATE });
    seedUsers();
  }
  // A copy needs no other session on the source: stop pg_cron's and pg_net's workers (they restart) right before it.
  for (let i = 0; ; i += 1) {
    // Only background workers: a person's open session on the source makes this stop instead (Sol r1 MED 12).
    const r = sql(`SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = 'postgres' AND pid <> pg_backend_pid()
        AND backend_type <> 'client backend';
      CREATE DATABASE ${DB} TEMPLATE postgres OWNER postgres;`, { db: 'template1', user: 'supabase_admin', allowFailure: true });
    if (r.status === 0) break;
    assert.ok(i < 20 && /being accessed by other users/.test(r.stderr), r.stderr);
  }
  dbMade = true;
  // The Office user lives only in this run's copy (a reused container's database is left as it was).
  sql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${OFFICE}', 'x3x7-office@example.invalid',
    '{"full_name":"[X3X7] Office","role":"office"}'::jsonb) ON CONFLICT (id) DO NOTHING;`);
  assert.equal(val(`SELECT role FROM public.profiles WHERE id = '${OFFICE}';`), 'office');
  assert.equal(md5(), OLD_MD5, 'the database is not at the state just before this migration');

  // ---------------- BEFORE (red) ----------------
  seedFixtures();
  const octClosed = val(OCT);
  assert.match(octClosed, /"status": "closed"/, 'October must be closed');
  recordReturns();
  const octAfterReturn = val(OCT);
  assert.equal(octAfterReturn, octClosed, 'a return recorded in November must not change closed October (Month-End rule)');
  const beforeMonths = Object.fromEntries(MONTHS.map((m) => [m, monthEnd(m)]));
  assert.equal(val("SELECT to_regprocedure('public.get_payments_received(date,date,uuid)') IS NULL;"), 't');
  assert.match(refusedAs(ADMIN, 'public.get_payments_received()'), /function public\.get_payments_received\(\) does not exist/);
  console.log('[before] red: get_payments_received does not exist, so Payment History has no list to count Month-End\'s way');
  console.log(`[before] Month-End Oct ${beforeMonths['2026-10']} · Nov ${beforeMonths['2026-11']} · Jun ${beforeMonths['2026-06']}`);

  // ---------------- APPLY ----------------
  // The rollback refuses over a body it did not replace (Sol r1 LOW 20).
  const earlyReverse = applyFile(REVERSE, 'reverse.sql');
  assert.notEqual(earlyReverse.status, 0);
  assert.match(earlyReverse.out, /PAYMENTS_RECEIVED_LIST_REVERSE: _month_payments_received_20270208 is not the 20270410120000 body/);
  assert.equal(md5(), OLD_MD5);
  // Autocommit stops before any DDL (Sol r1 MED 9).
  const auto = applyFile(MIGRATION, 'migration.sql', { oneTransaction: false });
  assert.notEqual(auto.status, 0);
  assert.match(auto.out, /apply this file as ONE transaction/);
  assert.equal(newFunctions(), '0');
  assert.equal(md5(), OLD_MD5);
  // An old payments-table row that is not a finite amount (NaN; Month-End's old body cannot add it either) is refused
  // up front with a clear message, and nothing applies (Sol r3 HIGH 1). The row is never rewritten.
  sql(`INSERT INTO public.payments (customer_id, payment_date, amount, payment_method, reference_number, recorded_by)
    VALUES ('${C.E}', DATE '2024-08-01', 'NaN', 'check', 'NAN-1', '${ADMIN}');`);
  const notFinite = applyFile(MIGRATION, 'migration.sql');
  sql("DELETE FROM public.payments WHERE reference_number = 'NAN-1';");
  assert.notEqual(notFinite.status, 0);
  assert.match(notFinite.out, /PAYMENTS_RECEIVED_LIST_PREFLIGHT: an old payments-table row is not a finite amount/);
  assert.equal(newFunctions(), '0');
  // Taha Q1: the apply stops if any month would differ. The postflight is shown to catch a difference by giving the
  // candidate a list that leaves out returned checks (a stand-in for a wrong body): November then differs.
  const wrong = MIGRATION.replace("WHERE mr.kind = 'returned_check'\n     AND mr.entry_date BETWEEN", "WHERE mr.kind = 'not_a_kind'\n     AND mr.entry_date BETWEEN");
  assert.notEqual(wrong, MIGRATION, 'mutation applied');
  const differs = applyFile(wrong, 'wrong.sql');
  assert.notEqual(differs.status, 0);
  assert.match(differs.out, /PAYMENTS_RECEIVED_LIST_POSTFLIGHT: Month-End payments changed: .*2026-11-01: was 0 payments -140000 cents, now 0 payments 0 cents/);
  assert.equal(newFunctions(), '0');
  assert.equal(md5(), OLD_MD5);
  console.log('[apply] refused, nothing changed: the rollback over the old body; an autocommit run (before any DDL); a NaN old payment (preflight, clear message); a body whose months differ (postflight: November -$1,400.00 vs $0.00)');
  const once = applyFile(MIGRATION, 'migration.sql');
  assert.equal(once.status, 0, once.out);
  assert.match(once.out, /PAYMENTS_RECEIVED_LIST_POSTFLIGHT_OK/);
  assert.equal(md5(), NEW_MD5);
  const again = applyFile(MIGRATION, 'migration.sql');
  assert.notEqual(again.status, 0, 're-apply must fail');
  assert.match(again.out, /PAYMENTS_RECEIVED_LIST_PREFLIGHT: _month_payments_received_20270208 changed/);
  console.log('[apply] POSTFLIGHT_OK (every month unchanged); re-apply refused by the md5 pin');

  // ---------------- AFTER (green) ----------------
  // 1. Mason's example: $1,000 check paid Oct 5, returned (recorded) Nov 3.
  assert.equal(listOf('2026-10', 'G'), '1|100000|0|0');
  assert.equal(listOf('2026-11', 'G'), '0|-100000|1|100000');
  console.log('[1] Mason\'s example: Oct 1 payment $1,000; Nov 0 payments -$1,000, 1 returned check $1,000 (list, customer G)');

  // 2. Closed October never changes; a return can't be dated in it.
  assert.equal(val(OCT), octClosed, 'October token and receipt after apply');
  assert.equal(listOf('2026-10'), beforeMonths['2026-10'].concat('|0|0'), 'October list = Month-End before');
  const octReturn = sql(`INSERT INTO public.money_reversals (kind, customer_id, entry_date, occurred_on, amount_cents, reason, allocation_set_id, performed_by)
    VALUES ('returned_check', '${C.J}', DATE '2026-10-20', DATE '2026-10-19', 100, 'NSF', ${setOf('SA', '6330')}, '${ADMIN}');`, { allowFailure: true });
  assert.notEqual(octReturn.status, 0, 'a return dated in closed October must be refused');
  assert.match(octReturn.stderr, /closed|CLOSED/);
  console.log(`[2] closed October: review token, close receipt and list identical before the return, after it and after apply; a return dated in October is refused (${octReturn.stderr.trim().split('\n')[0].replace(/^ERROR:\s*/, '').slice(0, 90)})`);

  // 3. A Prepay Credits check ($400 in two buckets) entered Oct 5, returned Nov 3.
  assert.equal(listOf('2026-10', 'H'), '1|40000|0|0');
  assert.equal(listOf('2026-11', 'H'), '0|-40000|1|40000');
  console.log('[3] Prepay Credits check: two buckets are one payment, Oct +$400 counted; Nov -$400, not counted');

  // 4. Paid and returned in the same month; then staging's November shape (June here).
  assert.equal(listOf('2026-07', 'J'), '1|0|1|100000');
  assert.equal(monthEnd('2026-06'), '11|191800');
  assert.equal(listOf('2026-06'), '11|191800|3|310000');
  console.log('[4] same month: 1 payment, $0, 1 return $1,000; staging shape: Month-End 11 · $1,918.00 = list 11 · $1,918.00, less 3 returned checks $3,100.00');

  // 5. Across a year.
  assert.equal(listOf('2025-12', 'Y'), '1|100000|0|0');
  assert.equal(listOf('2026-01', 'Y'), '0|-100000|1|100000');
  console.log('[5] year boundary: Dec 2025 +$1,000 counted; Jan 2026 -$1,000');

  // 6. Void vs returned.
  assert.equal(listOf('2026-03', 'V'), '1|70000|0|0', 'the voided $500 is not counted and has no negative row');
  assert.equal(listOf('2026-04', 'V'), '0|-70000|1|70000');
  assert.match(refusedAs(ADMIN, `public.void_payment(${setOf('V', '8002')}, 'x', '${ADMIN}', 'x3x7-void-ret-${RUN}')`), /PAYMENT_RETURNED/);
  console.log('[6] void vs returned: voided $500 not counted, no negative row; returned $700 counted in March, -$700 in April; voiding the returned check is still refused (PAYMENT_RETURNED)');

  // 7. Equality sweep: every month Jan 2025 - Feb 2027, all customers: old Month-End = new Month-End = list.
  for (const m of MONTHS) {
    const [count, cents] = beforeMonths[m].split('|');
    assert.equal(monthEnd(m), beforeMonths[m], `${m}: Month-End changed`);
    assert.equal(listOf(m).split('|').slice(0, 2).join('|'), `${count}|${cents}`, `${m}: list differs from Month-End`);
  }
  // And per customer: the RPC's rows are the list's rows (3 single customers, all dates).
  for (const k of ['G', 'H', 'SA']) {
    const rpc = json(`BEGIN; ${claims(ADMIN)} SELECT public.get_payments_received(NULL, NULL, '${C[k]}')::text; ROLLBACK;`);
    const list = val(`SELECT count(*) || '|' || round(sum(cents)) FROM public._payments_received_rows_20270410(NULL, NULL) WHERE customer_id = '${C[k]}';`);
    assert.equal(`${rpc.length}|${rpc.reduce((s, r) => s + r.cents, 0)}`, list, `customer ${k}`);
  }
  console.log(`[7] equality sweep: ${MONTHS.length} months (Jan 2025 - Feb 2027), old Month-End = new Month-End = list count and $; customers G, H and SA: get_payments_received = the list`);

  // 8. Who can read.
  const adminRows = as(ADMIN, 'public.get_payments_received()');
  assert.equal(as(OFFICE, 'public.get_payments_received()'), adminRows, 'Office reads exactly what admin reads');
  assert.ok(JSON.parse(adminRows).length >= 20);
  for (const [who, uid] of [['rep', USERS.rep], ['driver', USERS.driver], ['applicator', USERS.applicator]]) {
    assert.match(refusedAs(uid, 'public.get_payments_received()'), /Permission denied: requires admin or office role/, who);
  }
  const anon = sql("BEGIN; SET LOCAL ROLE anon; SELECT public.get_payments_received(); ROLLBACK;", { allowFailure: true });
  assert.match(anon.stderr, /permission denied for function get_payments_received/);
  const internal = sql(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated; SELECT * FROM public._payments_received_rows_20270410(NULL, NULL); ROLLBACK;`, { allowFailure: true });
  assert.match(internal.stderr, /permission denied for function _payments_received_rows_20270410/);
  assert.ok(!/reason|cost/.test(Object.keys(JSON.parse(adminRows)[0]).join(',')), 'no reasons or cost');
  console.log('[8] admin and Office read the same rows; rep, driver and applicator refused; anon and the internal list closed to API roles; no reason or cost in a row');

  // 9. Edge rows.
  assert.equal(listOf('2026-02', 'E'), '2|20045|0|0');
  // An empty bound still matches nothing on Month-End's figure (Sol r1 MED 11).
  assert.equal(val("SELECT payment_count || '|' || total_cents FROM public._month_payments_received_20270208(NULL, DATE '2026-11-30');"), '0|0');
  console.log('[9] edge rows: an old payments-table row ($123.45) counts; a non-payment allocation set does not; a payment with no total counts its allocated $77.00; Month-End with an empty bound is still 0');

  // 10. Whole cents on the old payments table (Sol r3 HIGH 1): new writes of a fraction of a cent, NaN or infinity are
  // refused; the old $10.005 row is left as it was and shown as $10.01 in both places; a non-finite row that got in
  // anyway (constraint dropped, rolled back) is left out instead of breaking the total.
  for (const amount of ['10.005', "'NaN'", "'Infinity'"]) {
    const bad = sql(`BEGIN; INSERT INTO public.payments (customer_id, payment_date, amount, payment_method, recorded_by)
      VALUES ('${C.E}', DATE '2026-12-01', ${amount}, 'check', '${ADMIN}'); ROLLBACK;`, { allowFailure: true });
    assert.notEqual(bad.status, 0, `${amount} must be refused`);
    assert.match(bad.stderr, /payments_amount_whole_cents_20270410/, amount);
  }
  assert.equal(val(`BEGIN; INSERT INTO public.payments (customer_id, payment_date, amount, payment_method, recorded_by)
    VALUES ('${C.E}', DATE '2026-12-01', 10.01, 'check', '${ADMIN}') RETURNING amount; ROLLBACK;`), '10.01');
  assert.equal(val("SELECT amount FROM public.payments WHERE reference_number = 'SUBCENT-1';"), '10.005');
  assert.equal(val("SELECT convalidated FROM pg_constraint WHERE conname = 'payments_amount_whole_cents_20270410';"), 'f');
  assert.equal(listOf('2024-07', 'E'), '1|1001|0|0');
  assert.equal(monthEnd('2024-07'), '1|1001');
  assert.equal(val(`BEGIN; ALTER TABLE public.payments DROP CONSTRAINT payments_amount_whole_cents_20270410;
    INSERT INTO public.payments (customer_id, payment_date, amount, payment_method, reference_number, recorded_by)
      VALUES ('${C.E}', DATE '2024-07-02', 'NaN', 'check', 'NAN-2', '${ADMIN}');
    SELECT (SELECT payment_count || '|' || total_cents FROM public._month_payments_received_20270208(DATE '2024-07-01', DATE '2024-07-31'))
      || '|' || (SELECT count(*) FROM public._payments_received_rows_20270410(NULL, NULL) WHERE reference = 'NAN-2'); ROLLBACK;`), '1|1001|0');
  console.log('[10] whole cents: new $10.005, NaN and infinity writes refused (NOT VALID check, old rows not validated or rewritten); the old $10.005 row shows as $10.01 on both screens; a NaN row is left out, never breaking the total');

  // 11. A Record Payment with no payment date cannot exist (validated CHECK allocation_sets_payment_has_date, live since
  // 20270224120000), so Payment History never has an undated payment to drop or misplace (Sol r3 MED 4).
  const undated = sql(`BEGIN; INSERT INTO public.allocation_sets (entity_type, entity_id, customer_id, is_active, created_by, payment_date, total_payment_cents)
    VALUES ('payment', gen_random_uuid(), '${C.E}', true, '${ADMIN}', NULL, 30000); ROLLBACK;`, { allowFailure: true });
  assert.notEqual(undated.status, 0);
  assert.match(undated.stderr, /allocation_sets_payment_has_date/);
  assert.equal(val("SELECT convalidated FROM pg_constraint WHERE conname = 'allocation_sets_payment_has_date';"), 't');
  assert.equal(val("SELECT count(*) FROM public.allocation_sets WHERE entity_type = 'payment' AND payment_date IS NULL;"), '0');
  console.log('[11] an undated Record Payment is refused by the validated CHECK allocation_sets_payment_has_date; none exist, so none can drop out or land in the wrong month');

  // ---------------- SPEED ----------------
  const s = speed();
  console.log(`[speed] all-dates read on ${s.listRows} list rows (5,000 payments, 1,000 Prepay Credits checks in 2,000 buckets, 100 returns, 21,000 audit rows): before ${s.before} ms (three table reads) · after ${s.after} ms (get_payments_received)`);

  // ---------------- ROLLBACK ----------------
  const autoBack = applyFile(REVERSE, 'reverse.sql', { oneTransaction: false });
  assert.notEqual(autoBack.status, 0);
  assert.match(autoBack.out, /PAYMENTS_RECEIVED_LIST_REVERSE: apply this file as ONE transaction/);
  assert.equal(md5(), NEW_MD5);
  const back = applyFile(REVERSE, 'reverse.sql');
  assert.equal(back.status, 0, back.out);
  assert.equal(md5(), OLD_MD5);
  assert.equal(val("SELECT count(*) FROM pg_proc WHERE proname IN ('get_payments_received', '_payments_received_rows_20270410');"), '0');
  assert.equal(val("SELECT count(*) FROM pg_constraint WHERE conname = 'payments_amount_whole_cents_20270410';"), '0');
  assert.equal(val(OCT), octClosed);
  const sweep = ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-10', '2026-11'];
  for (const m of sweep) assert.equal(monthEnd(m), beforeMonths[m], `${m} after rollback`);
  const reapply = applyFile(MIGRATION, 'migration.sql');
  assert.equal(reapply.status, 0, reapply.out);
  assert.equal(md5(), NEW_MD5);
  console.log('[rollback] refused under autocommit (nothing changed); as one transaction it restores the M9 body (md5 ddcb4852...), drops both functions; October and every fixture month equal BEFORE; the migration then applies again');

  console.log('\nPAYMENTS_RECEIVED_ONE_LIST_PROOF_PASS');
} finally {
  if (dbMade) sql(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE);`, { db: 'template1', user: 'supabase_admin', allowFailure: true });
  if (!REUSE && process.env.KEEP_CONTAINER !== '1') removeContainer();
}
