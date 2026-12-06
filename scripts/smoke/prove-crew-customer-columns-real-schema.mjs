#!/usr/bin/env node
/**
 * Real-schema proof for 20270417190000_crew_customer_columns.sql (contract: docs/plans/2026-12-06-crew-customer-columns-CONTRACT.md §3).
 * Builds a network-disabled Postgres from the migrations up to (not including) the candidate, seeds the crew read-path
 * fixture (applicator A on jobs A and E, applicator D dispatched to B, driver K on crew dispatched to C) plus an
 * applicator job 30 days old (customer O), then compares, per user, every customer row and column read before and after.
 *
 * Expected: before, crew read every customers column for their customers; after, crew read 0 customers rows and exactly
 * the same customer ids from customers_crew with its 7 columns only; admin and rep read customers unchanged and the same
 * ids from customers_crew; anon reads nothing; the old job's customer is never visible to crew; autocommit and re-apply
 * are refused; the reverse returns every result to before.
 *
 * Run: node scripts/smoke/prove-crew-customer-columns-real-schema.mjs   (needs Docker; never touches live)
 * Prints CREW_CUSTOMER_COLUMNS_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { A, D, K, ACTORS as CREW_PATH_ACTORS, seed } from './prove-applicator-crew-read-path-real-schema.mjs';
import { attempt, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar } from './undo-paths/harness.mjs';

const OFFICE = id('0f1');
const ACTORS = { ...CREW_PATH_ACTORS, office: OFFICE };

const CANDIDATE = '20270417190000_crew_customer_columns.sql';
const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const candidate = read(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
const reverseSql = read(path.join(ROOT, 'scripts', 'smoke', 'crew-customer-columns-reverse.sql'));
const run = (sql, flags) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags],
  { input: sql, allowFailure: true });
const CREW_COLUMNS = ['id', 'farm_name', 'account_number', 'phone', 'contact_name', 'shipping_address', 'is_active'];
const CUSTOMER_KEYS = ['A', 'B', 'C', 'E', 'P', 'O'];
const ids = `ARRAY[${CUSTOMER_KEYS.map((k) => `md5('crp-cust-${k}')::uuid`).join(', ')}]`;
const letter = "(SELECT k FROM unnest(array['A','B','C','E','P','O']) k WHERE md5('crp-cust-'||k)::uuid = t.id)";
// Every row as the full JSON the caller receives, so a newly exposed or hidden column shows as a changed payload.
const payload = (relation) => `(SELECT coalesce(jsonb_agg(${letter} || ' ' || to_jsonb(t)::text ORDER BY ${letter}), '[]'::jsonb)::text
  FROM ${relation} t WHERE t.id = ANY(${ids}))`;
const READS = {
  customers: payload('public.customers'),
  customers_crew: `(CASE WHEN to_regclass('public.customers_crew') IS NULL THEN 'no view' ELSE ${payload('public.customers_crew')} END)`,
  private_column: `(SELECT count(*)::text FROM public.customers t WHERE t.id = ANY(${ids}) AND t.default_commission_split IS NOT NULL)`,
};

function snapshot(uid) {
  // customers_crew is read through EXECUTE so the same probe compiles before the view exists.
  const body = [
    "r := '{}'::jsonb;",
    ...Object.entries(READS).map(([k, q]) => `BEGIN SET LOCAL ROLE authenticated; EXECUTE ${`$q$SELECT ${q}$q$`} INTO t; RESET ROLE;
      EXCEPTION WHEN OTHERS THEN t := 'ERROR ' || SQLERRM; END; r := r || jsonb_build_object('${k}', t);`),
    'v := r::text;',
  ].join('\n');
  const out = attempt(uid, body);
  assert.ok(out.startsWith('ok|'), `snapshot failed: ${out}`);
  return JSON.parse(out.slice(3));
}
const all = () => Object.fromEntries(Object.entries(ACTORS).map(([who, uid]) => [who, snapshot(uid)]));
const letters = (value) => JSON.parse(value).map((row) => row[0]);
const policyHash = () => scalar(`SELECT md5(string_agg(policyname||'|'||permissive||'|'||cmd||'|'||roles::text||'|'||coalesce(qual,'')||'|'||coalesce(with_check,''), E'\\n'
  ORDER BY policyname COLLATE "C")) || '|' || count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customers';`);

try {
  buildContainer({ stopBefore: CANDIDATE });
  seed();
  // Applicator A's job from 30 days ago: its customer O is outside the 7-day window before and after.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, account_number, default_commission_split, prepay_balance_cents)
      VALUES (md5('crp-cust-O')::uuid, '[CRP] Grower O', 'CRP-O', '{"splits":[]}'::jsonb, 100);
    INSERT INTO public.jobs (id, job_number, customer_id, status, job_date, applicator_id, total_acres)
      VALUES (md5('crp-job-O')::uuid, 'CRP-O', md5('crp-cust-O')::uuid, 'scheduled', current_date - 30, '${A}', 10);
    INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES ('${OFFICE}', 'crp-office@example.invalid', '{"full_name":"[CRP] Office","role":"office"}'::jsonb) ON CONFLICT DO NOTHING;
    INSERT INTO public.profiles (id, email, full_name, role, is_active)
      VALUES ('${OFFICE}', 'crp-office@example.invalid', '[CRP] Office', 'office', true)
      ON CONFLICT (id) DO UPDATE SET role = 'office', is_active = true;
    UPDATE public.customers SET default_commission_split = '{"splits":[{"rep":"x","pct":100}]}'::jsonb, prepay_balance_cents = 4242
      WHERE id = ANY(${ids});
    COMMIT;`);

  const hashBefore = policyHash();
  const before = all();
  console.log('BEFORE', JSON.stringify(before, null, 1));
  // The leak today: each crew member reads every column (commission split included) of their customers.
  assert.deepEqual(letters(before.A.customers), ['A', 'E']);
  assert.deepEqual(letters(before.D.customers), ['B']);
  assert.deepEqual(letters(before.K.customers), ['C']);
  for (const who of ['A', 'D', 'K']) {
    assert.match(before[who].customers, /prepay_balance_cents/);
    assert.notEqual(before[who].private_column, '0', `${who} reads the commission split today`);
  }
  assert.deepEqual(letters(before.admin.customers), CUSTOMER_KEYS.slice().sort());
  assert.deepEqual(letters(before.rep.customers), CUSTOMER_KEYS.slice().sort());
  assert.deepEqual(letters(before.office.customers), CUSTOMER_KEYS.slice().sort());
  assert.ok(!letters(before.A.customers).includes('O'), 'the 30-day-old job gives A no customer before either');

  const auto = run(candidate, []);
  assert.notEqual(auto.status, 0, 'an autocommit run must fail');
  assert.match(auto.stderr, /PREFLIGHT_FAIL: run this file as one transaction/);
  assert.equal(policyHash(), hashBefore, 'autocommit refusal leaves the rules unchanged');
  const extraRule = run(`BEGIN;\nCREATE POLICY probe_extra ON public.customers FOR SELECT TO authenticated USING (false);\n${candidate}\nROLLBACK;`, []);
  assert.match(extraRule.stderr, /PREFLIGHT_FAIL: customers has a read rule this file does not know/);
  const changedRule = run(`BEGIN;\nALTER POLICY customers_select_location_dispatchee ON public.customers USING (false);\n${candidate}\nROLLBACK;`, []);
  assert.match(changedRule.stderr, /PREFLIGHT_FAIL: customers_select_location_dispatchee is not/);
  const rlsOff = run(`BEGIN;\nALTER TABLE public.customers DISABLE ROW LEVEL SECURITY;\n${candidate}\nROLLBACK;`, []);
  assert.match(rlsOff.stderr, /PREFLIGHT_FAIL: customers must have row level security on/);
  const lateRevoke = run(`BEGIN;\n${candidate.replace('DO $postflight$', 'GRANT SELECT ON public.customers_crew TO anon;\nDO $postflight$')}\nROLLBACK;`, []);
  assert.match(lateRevoke.stderr, /POSTFLIGHT_FAIL: customers_crew grants are wrong/);
  assert.equal(policyHash(), hashBefore, 'refusals leave the rules unchanged');
  console.log('REFUSALS: autocommit, unknown rule, changed rule, RLS off and a wrong view grant are refused');

  const applied = run(candidate, ['-1']);
  assert.equal(applied.status, 0, `apply failed:\n${applied.stdout}\n${applied.stderr}`);
  assert.match(applied.stderr, /POSTFLIGHT_OK/);
  console.log('APPLY: POSTFLIGHT_OK');

  const after = all();
  console.log('AFTER', JSON.stringify(after, null, 1));
  for (const who of ['A', 'D', 'K']) {
    assert.equal(after[who].customers, '[]', `${who}: no customers rows after`);
    assert.equal(after[who].private_column, '0');
    assert.deepEqual(letters(after[who].customers_crew), letters(before[who].customers), `${who}: same customers through the view`);
    for (const row of JSON.parse(after[who].customers_crew)) {
      assert.deepEqual(Object.keys(JSON.parse(row.slice(2))).sort(), CREW_COLUMNS.slice().sort(), `${who}: only the 7 crew columns`);
    }
  }
  assert.ok(!letters(after.A.customers_crew).includes('O'), 'a 30-day-old job does not reveal its customer');
  for (const who of ['admin', 'rep', 'office']) {
    assert.equal(after[who].customers, before[who].customers, `${who}: customers unchanged`);
    assert.deepEqual(letters(after[who].customers_crew), letters(before[who].customers), `${who}: same ids through the view`);
  }
  const crewColumnErr = attempt(A, `SET LOCAL ROLE authenticated; EXECUTE 'SELECT count(default_commission_split)::text FROM public.customers_crew' INTO v; RESET ROLE;`);
  assert.match(crewColumnErr, /column "default_commission_split" does not exist/);
  const anon = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t'],
    { input: 'BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.customers_crew; ROLLBACK;', allowFailure: true });
  assert.match(anon.stderr, /permission denied/);
  console.log('CREW: 0 customers rows; same customers through customers_crew with 7 columns; commission split not readable; anon refused');
  // The view is read-only for app users even though a one-table view is auto-updatable.
  const write = attempt(A, `SET LOCAL ROLE authenticated; UPDATE public.customers_crew SET farm_name = 'x' WHERE true; RESET ROLE;`);
  assert.match(write, /permission denied/);
  console.log('WRITE: an applicator update through customers_crew is refused');
  console.log('OFFICE: admin, office and rep read customers unchanged and the same ids through customers_crew');

  const again = run(candidate, ['-1']);
  assert.match(again.stderr, /PREFLIGHT_FAIL: customers_crew already exists/);
  const reverseAuto = run(reverseSql, []);
  assert.match(reverseAuto.stderr, /REVERSE_FAIL: run this file as one transaction/);
  const reverse = run(reverseSql, ['-1']);
  assert.equal(reverse.status, 0, `reverse failed:\n${reverse.stderr}`);
  assert.equal(policyHash(), hashBefore, 'reverse restores the exact rules');
  const restored = all();
  for (const who of Object.keys(ACTORS)) {
    assert.equal(restored[who].customers, before[who].customers, `${who}: reverse returns customers reads to before`);
    // The probe query names the view, so once it is dropped the read errors instead of reporting 'no view'.
    assert.match(restored[who].customers_crew, /^(no view|ERROR relation "public\.customers_crew" does not exist)$/);
  }
  console.log('RE-APPLY refused; REVERSE: rules and every read back to before');
  console.log('\nCREW_CUSTOMER_COLUMNS_PROOF_PASS');
} finally {
  removeContainer();
}
