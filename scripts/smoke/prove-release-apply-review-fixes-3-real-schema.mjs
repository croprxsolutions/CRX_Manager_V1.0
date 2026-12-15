// 20270429100000 (release v0.5.0 apply review 3) | Real PostgreSQL, synthetic data only.
// Run: node scripts/smoke/prove-release-apply-review-fixes-3-real-schema.mjs
// Builds a disposable Docker database from the baseline and every migration before the candidate, then proves:
//   BEFORE: smoke-release-apply-review-3.sql fails on each finding (M1 lock order, H2 edit, H3 rep warning), and a
//           returned check, a void, a prepay edit, a prepay delete and an outside refund each DEADLOCK against a payment save that holds the customer's
//           receipt lock and then asks for the row they hold (two sessions);
//   APPLY:  refused outside one transaction, applied as one message, a second apply refused (already applied);
//   AFTER:  the smoke passes (with an Office user present), the five two-session races finish without a deadlock
//           (the admin writer waits on the receipt lock instead), and the earlier receipt smokes still pass;
//   ROLLBACK: the reverse restores the exact earlier bodies (md5), the deadlock is back, a second reverse is refused.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER = `crx-rar3-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, ROOT, applyAsOneMessage } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270429100000_receipt_review_fixes_3.sql';
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'release-apply-review-fixes-3-reverse.sql');
const SMOKE = readFileSync(path.join(ROOT, 'scripts', 'smoke', 'smoke-release-apply-review-3.sql'), 'utf8');
const SIGS = {
  lookup: 'public._check_duplicate_receipt_20261213(uuid,text[],bigint,text,uuid,text,text,jsonb)',
  edit: 'public._edit_prepay_credit_replay_impl_20261015(uuid,bigint,text,text,text,uuid,text)',
  void: 'public._void_payment_replay_impl_20261015(uuid,text,uuid,text)',
  returned: 'public.record_returned_check(uuid,date,text,uuid,text,uuid)',
  delete: 'public._delete_prepay_credit_replay_impl_20261015(uuid,text,uuid,text)',
  refund: 'public.record_outside_refund(uuid,bigint,date,text,text,uuid,uuid,text,boolean)',
};
const OLD = { lookup: '1815453a4633b2065cdf13e42f936004', edit: 'e44af7b9970c50dc985cf6ca4b706c71', void: 'd96f51f4ee6cd6f0136220a3e4a58a9d', returned: '98937a2f94c0794c764d5b9ff2f1ce2b', delete: '72bd71a562639b6f014c1d1c10d7d1c5', refund: '4960f337c4a30bfd3a66aea6e5e0d126' };
const NEW = { lookup: '8b512495c96e1c136b56c97241a1e5e8', edit: 'b97e54780ac5b504b317b1545adde581', void: 'f9c99bd8a6dd5ac6a194e9e08cc59d14', returned: '79737d424bbbd4d39ee8ca148eed556a', delete: '25fbf0fbc526cd60ec1078bc43051b6d', refund: '68539f21e06e9de7d7440d7403ee6da7' };
const ADMIN = USERS.admin;
const OFFICE = '7c7a0000-0000-4000-8000-0000000000a5';
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";

const md5s = () => Object.fromEntries(Object.entries(SIGS).map(([k, s]) =>
  [k, scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = '${s}'::regprocedure;`)]));
/** psql over stdin, no ON_ERROR_STOP, so the session always reaches its ROLLBACK. */
function session(sql) {
  return new Promise((resolve) => {
    const p = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t'], { cwd: ROOT });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', () => resolve(out));
    p.stdin.end(sql);
  });
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
function runSmoke(text) {
  const r = psql(text, { allowFailure: true });
  return `${r.stdout}\n${r.stderr}`.match(/ERROR:\s+(SMOKE_\w+[^\n]*)/)?.[1] ?? `${r.stdout}\n${r.stderr}`;
}
/** The smoke without its M1 block (and without its H2 block), so the H2 and H3 cases are shown failing on their own. */
const withoutM1 = SMOKE.replace(/ {2}-- M1: the receipt lock is each[\s\S]*?\n {2}END IF;\n/, '');
const withoutH2 = withoutM1.replace(/ {2}-- H2: two \$500[\s\S]*?(?= {2}-- H3: an admin)/, '');

let cust;
let payment;
let credit;
function seed() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'rar3-office@example.invalid', '{"full_name":"[RAR3] Office","role":"office"}'::jsonb);`);
  psql(`SET session_replication_role = replica; UPDATE public.profiles SET role = 'office', is_active = true WHERE id = '${OFFICE}';`, { user: 'supabase_admin' });
  assert.equal(scalar(`SELECT role FROM public.profiles WHERE id = '${OFFICE}';`), 'office');
  cust = randomUUID();
  const invoice = randomUUID();
  // A posted invoice written directly, as prove-m9-refunds-returned-checks-real-schema.mjs does.
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${cust}', '[RAR3] Lock Order Farm', true);
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, posted_by, posted_at)
    VALUES ('${invoice}', 'RAR3-INV-${cust.slice(0, 8)}', '${cust}', 'misc_charge', 'posted', ${TODAY}, DATE '2027-01-31', 10000, '${ADMIN}', '${ADMIN}', now());`, { user: 'supabase_admin' });
  psql(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated;
    SELECT public.allocate_payment('${cust}', 10000, 'check', NULL, 'M1-1', ${TODAY}, 'rar3',
      jsonb_build_array(jsonb_build_object('invoice_id', '${invoice}', 'amount_cents', 10000)), '${ADMIN}', 'rar3-pay-${cust}')->>'allocation_set_id';
    SELECT public.create_prepay_check_splits('${cust}', 'M1-X', '[{"label":"A","amount_cents":5000}]'::jsonb, '${ADMIN}', 'rar3-check-${cust}')::text;
    COMMIT;`);
  payment = scalar(`SELECT id FROM public.allocation_sets WHERE customer_id = '${cust}' AND entity_type = 'payment';`);
  credit = scalar(`SELECT id FROM public.prepay_credits WHERE customer_id = '${cust}' AND source_reference = 'M1-X';`);
  assert.ok(payment && credit, 'fixtures');
  return invoice;
}

/**
 * Session A is a payment save at the point that matters: it holds the customer's receipt lock (allocate_payment and
 * create_prepay_check_splits take it first) and then asks for `rowLock`. Session B, an admin, runs `call` meanwhile.
 */
async function race(rowLock, call) {
  const lock = `pg_advisory_xact_lock(hashtextextended('crx.receipt_customer:' || '${cust}', 0))`;
  const a = session(`BEGIN; SELECT ${lock}; SELECT pg_sleep(3); ${rowLock}; SELECT 'A done'; ROLLBACK;`);
  await pause(1200);
  const b = session(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated; SELECT 'B done ' || (${call})::text; ROLLBACK;`);
  await pause(800);
  const waiting = scalar("SELECT COALESCE(string_agg(DISTINCT locktype, ','), 'none') FROM pg_locks WHERE NOT granted;");
  const out = (await a) + (await b);
  return { deadlock: /deadlock detected/.test(out), done: /A done/.test(out) && /B done \{/.test(out), waiting, out };
}
let raceN = 0;
async function races() {
  const key = () => `rar3-race-${(raceN += 1)}`;
  return {
    returned: await race(`SELECT 1 FROM public.customers WHERE id = '${cust}' FOR UPDATE`,
      `public.record_returned_check('${payment}', ${TODAY}, 'NSF: returned by the bank', '${ADMIN}', '${key()}')`),
    void: await race(`SELECT 1 FROM public.invoices WHERE customer_id = '${cust}' FOR UPDATE`,
      `public.void_payment('${payment}', 'entered twice', '${ADMIN}', '${key()}')`),
    edit: await race(`SELECT 1 FROM public.prepay_credits WHERE id = '${credit}' FOR UPDATE`,
      `public.edit_prepay_credit('${credit}', NULL, 'M1-Y', NULL, NULL, '${ADMIN}', '${key()}')`),
    delete: await race(`SELECT 1 FROM public.prepay_credits WHERE customer_id = '${cust}' ORDER BY id FOR UPDATE`,
      `public.delete_prepay_credit('${credit}', 'entered by mistake', '${ADMIN}', '${key()}')`),
    refund: await race(`SELECT 1 FROM public.prepay_credits WHERE customer_id = '${cust}' ORDER BY id FOR UPDATE`,
      `public.record_outside_refund('${cust}', 1000, ${TODAY}, 'QuickBooks check 77', 'customer asked', NULL, '${ADMIN}', '${key()}')`),
  };
}

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  seed();
  assert.deepEqual(md5s(), OLD, 'the earlier bodies are in place');

  // ---- BEFORE
  assert.match(runSmoke(SMOKE), /SMOKE_FAIL: a returned check, void, refund or prepay edit or delete takes a row lock before the receipt lock/);
  assert.match(runSmoke(withoutM1), /SMOKE_FAIL: a prepay check was edited to match another receipt \(H2-1\)/);
  assert.match(runSmoke(withoutH2), /SMOKE_FAIL: a sales rep's warning names another receipt: \{"kind": "payment", .*"payment_date": "\d{4}-\d{2}-\d{2}"/);
  console.log('[rar3] BEFORE smoke: M1 lock order, H2 edit and H3 rep warning each fail');
  const before = await races();
  for (const [k, r] of Object.entries(before)) {
    assert.ok(r.deadlock, `BEFORE ${k}: expected a deadlock\n${r.out}`);
    console.log(`[rar3] BEFORE ${k}: deadlock detected (waiting while B ran: ${r.waiting})`);
  }

  // ---- APPLY
  const auto = psql(readFileSync(CANDIDATE_PATH, 'utf8'), { allowFailure: true });
  assert.notEqual(auto.status, 0, 'refused outside one transaction');
  assert.deepEqual(md5s(), OLD, 'nothing changed by the refused autocommit run');
  const applied = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.equal(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);
  assert.deepEqual(md5s(), NEW);
  const again = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.notEqual(again.status, 0);
  assert.match(`${again.stdout}${again.stderr}`, /RELEASE_APPLY_REVIEW_3_PREFLIGHT: already applied/);
  console.log('[rar3] APPLY: refused in autocommit, applied as one message, a second apply refused (already applied)');

  // ---- AFTER
  assert.match(runSmoke(SMOKE), /SMOKE_PASS_ROLLBACK: release apply review 3/);
  for (const other of ['smoke-release-apply-review-2.sql', 'smoke-check-receipt-scope.sql', 'smoke-payment-method-required.sql']) {
    assert.match(runSmoke(readFileSync(path.join(ROOT, 'scripts', 'smoke', other), 'utf8')), /SMOKE_PASS_ROLLBACK/, other);
  }
  console.log('[rar3] AFTER smoke passes (Office user present); release-apply-review-2, check-receipt-scope and payment-method-required still pass');
  const after = await races();
  for (const [k, r] of Object.entries(after)) {
    assert.ok(!r.deadlock && r.done, `AFTER ${k}: expected both sessions to finish\n${r.out}`);
    assert.equal(r.waiting, 'advisory', `AFTER ${k}: B should wait on the receipt lock only`);
    console.log(`[rar3] AFTER ${k}: no deadlock; the admin writer waited on the receipt lock (${r.waiting}) and then finished`);
  }

  // ---- ROLLBACK
  const reversed = psql(readFileSync(REVERSE, 'utf8').replace(/^/, 'BEGIN;\n') + '\nCOMMIT;', { allowFailure: true });
  assert.equal(reversed.status, 0, reversed.stderr);
  assert.deepEqual(md5s(), OLD, 'the reverse restores the exact earlier bodies');
  assert.ok((await race(`SELECT 1 FROM public.customers WHERE id = '${cust}' FOR UPDATE`,
    `public.record_returned_check('${payment}', ${TODAY}, 'NSF', '${ADMIN}', 'rar3-after-reverse')`)).deadlock, 'deadlock back after the reverse');
  const reverseAgain = psql(readFileSync(REVERSE, 'utf8'), { allowFailure: true });
  assert.notEqual(reverseAgain.status, 0);
  assert.match(reverseAgain.stderr, /RELEASE_APPLY_REVIEW_3_REVERSE_PREFLIGHT/);
  console.log('[rar3] ROLLBACK: earlier bodies restored (md5), the deadlock is back, a second reverse refused');
  console.log('RELEASE_APPLY_REVIEW_FIXES_3_PROOF_PASS');
} finally {
  removeContainer();
}
