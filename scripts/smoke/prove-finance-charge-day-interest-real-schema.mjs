#!/usr/bin/env node
/**
 * Real-schema proof for T2.2 finance charges (KI-132): 20270505090000_finance_charge_day_interest.sql.
 * Written first: before the apply the cases fail (the old run charges gross balance x rate / 12); after it they pass;
 * a second apply stops at its preflight.
 *
 * Container: undo-paths/harness.mjs replays every post-baseline migration up to this file (network none).
 * Cases (all rolled back) in smoke-finance-charge-day-interest.sql, 8% APR unless stated, Mason's dates moved back one
 * year (they call the internal, date-parametric functions): 1008 (46 days), 807 (after $200 prepay), paid inside grace -> none, inside grace
 * -> none then 921 (42 days), 1008 then 679 (31 days, never re-charging) and 1008 again after voiding December,
 * opening balance / 0% / fully covered -> none, 7.25% 914 and 18% 2268, grace GREATEST(customer, 15), same-month
 * re-run -> already_charged 1, closed-month void and run refused, rep and Billing Office refused, oldest-first netting
 * 132, two invoices 701 with an itemised header, each invoice counted from its own last charge (A 31 + B 42 days ->
 * 1600), a back-dated December run after January's 1688 charges nothing, a grace change never re-counts days (679, not
 * 1337), a charge on one invoice never erases another's days (1688; a late-posted invoice 2258), a clipped back-dated
 * re-run keeps the right days (767, then 921), an old charge with no coverage rows counts as covered (679, not 1315), a
 * voided charge frees its days (1622, two coverage rows), a huge old balance does not overflow; Sol r3: the public
 * preview and run take today only (yesterday and tomorrow refused, today equals the internal figure; the dated cases
 * call the internal functions); the invoice save cannot move a charge invoice to another customer (a normal invoice
 * still can; void and re-run 1008); the public run needs each previewed amount (none or a malformed map ->
 * PREVIEW_REQUIRED, a changed amount for any customer -> PREVIEW_CHANGED and nothing created, replay stored, a second
 * run already_charged 1 only when every selected customer was charged); Mason's answers 10 and 11: prepay that sat unused
 * stops interest for those days even after it is used elsewhere or refunded (679, 482, 1284, 1425), but not when it was
 * covering an older invoice (1688), and a skipped month is charged once by the next run (1688, then 614); preview = generated
 * for every charged customer. After the apply it checks every function's EXECUTE
 * grantees and that service_role holds nothing on finance_charge_coverage. Also runs smoke-gauntlet-money-workflows.sql
 * before the apply (1000) and, with smoke-finance-charge-month-dedup.sql, after it (658); then two sessions for one
 * customer (December held open, January seen waiting on the advisory lock in pg_locks before December commits) charge
 * 1008 then 679, never 1688 (Sol r1 MED 6, Sol r2 LOW 17; committed in this throwaway container); then an active admin
 * reads the coverage rows and a deactivated admin reads 0 (Sol r2 MED 5).
 *
 * Run: node scripts/smoke/prove-finance-charge-day-interest-real-schema.mjs   (needs Docker)
 * Prints FINANCE_CHARGE_DAY_INTEREST_PROOF_PASS; otherwise the failing step and exit 1.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const H = await import('./undo-paths/harness.mjs');
const { buildContainer, removeContainer, seedUsers, ROOT, NAME, docker, scalar, applyAsOneMessage, USERS, claims } = H;

const FILE = '20270505090000_finance_charge_day_interest.sql';
const lf = (p) => readFileSync(p, 'utf8').replaceAll('\r\n', '\n');
const SMOKE = lf(path.join(ROOT, 'scripts/smoke/smoke-finance-charge-day-interest.sql'));
const MIGRATION = lf(path.join(ROOT, 'supabase/migrations', FILE));
// The preflight's own pin expression (body, settings, owner, arguments, result, grants of both functions) and its value.
const PIN_SQL = /IF \((SELECT string_agg\(md5\(replace[\s\S]*?preview_finance_charges\(date\)'\)\))\)\s+IS DISTINCT FROM '([0-9a-f,]+)'/.exec(MIGRATION);
assert.ok(PIN_SQL, 'preflight pin not found');
const pins = () => scalar(`${PIN_SQL[1]};`);
const prosrc = (sig) => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('${sig}');`);
const SIGS = ['public._generate_finance_charges_idem_impl_20260721(date,uuid,uuid[],text,jsonb,boolean)', 'public.preview_finance_charges(date)',
  'public._finance_charge_base_20261224(uuid,date)', 'public._finance_charge_lines_20261224(uuid,date,integer,bigint)',
  'public._finance_charge_preview_20261224(date)', 'public.generate_finance_charges(date,uuid,uuid[],text,jsonb)',
  'public._finance_charge_bill_to_lock_20261224()'];
// EXECUTE grantees each function must have after the apply (task review r1 minor 4, Sol r2 MED 8, Sol r3 HIGH 1: every
// function that takes any date is internal; only the public run and preview, which take today only, are granted).
const GRANTEES = ['postgres', 'authenticated,postgres,service_role', 'postgres', 'postgres', 'postgres', 'authenticated,postgres,service_role',
  'postgres'];
// Sol r3 HIGH 1 (a): every public finance-charge function an API role can run, other than the two today-only ones.
const FREE_DATE_GRANTS = `SELECT COALESCE(string_agg(p.oid::regprocedure::text, ' '), '(none)') FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ 'finance_charge'
     AND p.oid NOT IN (to_regprocedure('${SIGS[1]}'), to_regprocedure('${SIGS[5]}'))
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
          OR has_function_privilege('service_role', p.oid, 'EXECUTE'));`;
const grantees = (sig) => scalar(`SELECT string_agg(g.who, ',' ORDER BY g.who) FROM (
  SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS who
    FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
   WHERE p.oid = to_regprocedure('${sig}') AND a.privilege_type = 'EXECUTE') g;`);
const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'], { input: sql, allowFailure: true });
const outcome = (sql) => (/ERROR:\s+([^\n]*)/.exec(run(sql).stderr)?.[1] ?? '(no error raised)').trim();
const chain = (name) => outcome(lf(path.join(ROOT, 'scripts/smoke', name)));

// Sol r1 MED 6 / Sol r2 LOW 17 / Sol r3 LOW 16: session A runs December and holds its transaction open; session B
// starts January for the same customer meanwhile. A must hold, and B be seen waiting on, that customer's advisory lock
// (its key in pg_locks) before A commits; then B counts only January's days. Both call the internal run (they are
// back-dated, which the public one refuses). Commits (this container is thrown away).
async function race() {
  const cust = scalar(`BEGIN; ${claims(USERS.admin)}
    UPDATE public.accounting_periods SET status = 'open' WHERE status = 'closed' AND period_end >= DATE '2025-10-01' AND period_start <= DATE '2026-01-31';
    WITH c AS (INSERT INTO public.customers (farm_name, account_number, is_active, finance_charge_rate, finance_charge_enabled, finance_charge_grace_days)
               VALUES ('ZZ Test Farms (fake) race', 'ZZ-FC-RACE', true, 8, true, 0) RETURNING id)
    INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
    SELECT 'ZZ-FC-RACE', c.id, 'chemical_sale', 'draft', DATE '2025-10-16', DATE '2025-11-15', 100000, '${USERS.admin}' FROM c;
    UPDATE public.invoices SET status = 'posted', posted_by = '${USERS.admin}', posted_at = now() WHERE invoice_number = 'ZZ-FC-RACE';
    COMMIT;
    SELECT customer_id FROM public.invoices WHERE invoice_number = 'ZZ-FC-RACE';`);
  const session = (sql) => {
    const p = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { cwd: ROOT });
    let err = ''; p.stderr.on('data', (d) => { err += d; });
    const done = new Promise((resolve) => p.on('close', (code) => resolve({ code, err })));
    p.stdin.write(sql);
    return { p, done };
  };
  // the run's per-customer lock: pg_advisory_xact_lock(hashtextextended('finance_charge_customer:' || id, 0)); a bigint
  // key shows in pg_locks as classid (high 32 bits), objid (low 32 bits), objsubid 1
  const advisory = (granted) => Number(scalar(`SELECT count(*) FROM pg_locks l,
      (SELECT hashtextextended('finance_charge_customer:${cust}', 0) AS k) x
     WHERE l.locktype = 'advisory' AND l.objsubid = 1 AND l.granted = ${granted}
       AND l.classid::bigint = ((x.k >> 32) & 4294967295) AND l.objid::bigint = (x.k & 4294967295);`));
  const until = async (what, test) => {
    for (let i = 0; i < 200; i += 1) { if (test()) return; await new Promise((resolve) => setTimeout(resolve, 100)); }
    throw new Error(`race: ${what} never happened`);
  };
  const a = session(`BEGIN; ${claims(USERS.admin)} SELECT public._generate_finance_charges_idem_impl_20260721(DATE '2025-12-31', '${USERS.admin}', ARRAY['${cust}']::uuid[], 'zz-race-a');\n`);
  await until("session A holding the customer's advisory lock", () => advisory(true) > 0);
  const b = session(`BEGIN; ${claims(USERS.admin)} SELECT public._generate_finance_charges_idem_impl_20260721(DATE '2026-01-31', '${USERS.admin}', ARRAY['${cust}']::uuid[], 'zz-race-b'); COMMIT;\n`);
  b.p.stdin.end();
  await until("session B waiting on the customer's advisory lock", () => advisory(false) > 0);
  a.p.stdin.end('COMMIT;\n');
  const [ra, rb] = await Promise.all([a.done, b.done]);
  assert.equal(ra.code, 0, `race session A: ${ra.err}`);
  assert.equal(rb.code, 0, `race session B: ${rb.err}`);
  return scalar(`SELECT string_agg(period_end || '=' || amount_cents, ' ' ORDER BY period_end) FROM public.finance_charges WHERE customer_id = '${cust}';`);
}

let exitCode = 0;
try {
  buildContainer({ stopBefore: FILE });
  seedUsers();
  const base = pins();
  assert.equal(base, PIN_SQL[2], 'the preflight pin must be the replayed base functions');
  console.log(`BASE md5(prosrc): impl ${prosrc('public._generate_finance_charges_idem_impl_20260721(date,uuid,uuid[],text)')}, preview ${prosrc(SIGS[1])}, generate ${prosrc('public.generate_finance_charges(date,uuid,uuid[],text)')}`);

  const before = outcome(SMOKE);
  assert.match(before, /^SMOKE_FAIL: case 1 preview charge 667, expected 1008/, `before the apply the smoke must fail on case 1, got: ${before}`);
  console.log(`RED before the apply: ${before}`);
  const gauntletBefore = chain('smoke-gauntlet-money-workflows.sql');
  assert.equal(gauntletBefore, 'SMOKE_PASS_ROLLBACK', `smoke-gauntlet-money-workflows.sql before the apply: ${gauntletBefore}`);
  console.log('PASS smoke-gauntlet-money-workflows.sql before the apply (expects 1000 without the helper)');

  const first = applyAsOneMessage(path.join(ROOT, 'supabase/migrations', FILE), { allowFailure: true });
  if (first.status !== 0) throw new Error(`apply failed:\n${first.stderr}`);
  console.log(`PASS apply; new md5(prosrc): ${SIGS.map((s) => `${s.replace(/\(.*/, '')} ${prosrc(s)}`).join(', ')}`);
  SIGS.forEach((sig, i) => assert.equal(grantees(sig), GRANTEES[i], `EXECUTE grantees of ${sig}`));
  assert.equal(scalar(`SELECT has_table_privilege('service_role', 'public.finance_charge_coverage', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')::text;`), 'false',
    'service_role must hold no privilege on finance_charge_coverage');
  assert.equal(scalar(FREE_DATE_GRANTS), '(none)', 'no API role may run a finance-charge function that takes any date');
  console.log(`PASS grants: ${SIGS.map((sig, i) => `${sig.replace(/\(.*/, '').replace('public.', '')}=${GRANTEES[i]}`).join(' ')}; finance_charge_coverage none for service_role; no other finance-charge function runs for anon, authenticated or service_role`);
  const again = applyAsOneMessage(path.join(ROOT, 'supabase/migrations', FILE), { allowFailure: true });
  assert.notEqual(again.status, 0); assert.match(again.stderr, /FINANCE_CHARGE_DAY_INTEREST_PREFLIGHT: already applied/);
  console.log('PASS a second apply stops at its preflight');

  const after = outcome(SMOKE);
  assert.equal(after, 'SMOKE_PASS_ROLLBACK', `smoke-finance-charge-day-interest after the apply: ${after}`);
  console.log('PASS cases: 1008, 807, paid none, grace none then 921, 1008/679/void then 1008, opening/0%/covered none, 914 and 2268, grace 15 and 45, re-run (and an earlier same-month date) already_charged 1, closed month refused, rep and office refused, 132, 701 itemised, 1008 then 1600 (A 31 + B 42 days), January 1688 then a December re-run none, grace change 679, prepay moved 1688 and late-posted 2258, clipped re-run 767, re-run 921, legacy charge 679, a voided charge frees its days 1622, a huge old balance no overflow, the public preview and run refuse yesterday and tomorrow and as of today equal the internal 1008, Bill to on a charge invoice refused (a normal invoice re-billed, void and re-run 1008), the previewed total required (none, a changed total creates nothing, replay stored, a second run already_charged), prepay that sat unused 679/482/1284/1425/679/679, on an older invoice 1688 (592 when that one was posted late), on the invoice itself 1013, a skipped month 1688 then 614; preview = generated');

  for (const name of ['smoke-finance-charge-month-dedup.sql', 'smoke-gauntlet-money-workflows.sql']) {
    const r = chain(name);
    assert.equal(r, 'SMOKE_PASS_ROLLBACK', `${name}: ${r}`);
    console.log(`PASS ${name}`);
  }
  const raced = await race();
  assert.equal(raced, '2025-12-31=1008 2026-01-31=679', `two sessions, two months, one customer: ${raced}`);
  console.log(`PASS two sessions, December held open, January seen waiting on its lock, then: ${raced}`);
  // Sol r2 MED 5: the coverage rows (the race committed them) are readable by an active admin only. The rep stands in
  // as the other active admin so the admin can be deactivated (LAST_ACTIVE_ADMIN); both are rolled back.
  const coverageRows = (deactivate) => scalar(`BEGIN; ${claims(USERS.admin)}
    ${deactivate ? `UPDATE public.profiles SET role = 'admin' WHERE id = '${USERS.rep}';
      UPDATE public.profiles SET is_active = false WHERE id = '${USERS.admin}';` : ''}
    SET LOCAL ROLE authenticated; SELECT count(*)::text FROM public.finance_charge_coverage;`);
  assert.notEqual(coverageRows(false), '0', 'an active admin must read the coverage rows');
  assert.equal(coverageRows(true), '0', 'a deactivated admin must read no coverage rows');
  console.log('PASS finance_charge_coverage: an active admin reads it, a deactivated admin reads 0 rows');
  console.log('FINANCE_CHARGE_DAY_INTEREST_PROOF_PASS');
} catch (e) {
  console.error(e.message); exitCode = 1;
} finally {
  removeContainer();
}
process.exit(exitCode);
