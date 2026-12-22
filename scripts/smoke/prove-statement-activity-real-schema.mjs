#!/usr/bin/env node
/**
 * Real-schema proof for T2.1 statement activity rows: 20270502110000_statement_activity_rows.sql.
 * Written first: before the apply the activity cases fail; after it they pass; a second apply stops at its preflight.
 *
 * Container: undo-paths/harness.mjs replays every post-baseline migration up to this file (network none).
 * Cases (each rolled back), in smoke-statement-activity.sql, built through the app's own RPCs for "ZZ Test Farms (fake)":
 *   one check #2214 paying $3,000.00 on A ($3,691.36) and $5,000.00 on B ($9,876.93): each lists only its share; A
 *   [payment -300000], balance 69136; B [payment -500000, credit -31218], balance 456475; C untouched -> []; D $500.00
 *   paid then the check returned -> payment and returned_check rows summing to 0; M and L: a returned check whose
 *   overpayment prepay was applied to L -> L [prepay, returned_check]; F two payments (date order), prepay, write-off;
 *   G a paid amount no ledger row fully explains -> the cash row plus one undated "Earlier payments (not itemised)" row;
 *   N a write-off row its invoice never counted -> that row plus one "Balance adjustment"; H an early-pay discount; a
 *   past-dated statement (1900) lists a credit applied before the cutoff and reversed after it; the voided invoice
 *   absent; the Chem Man opening balance present; $500.00 prepay netted in amount_due_cents; the invariant to the cent
 *   on EVERY row; a sales rep refused (as today: statements are admin and Office only).
 * Unchanged: the whole payload for the same fixtures, before and after the apply, is identical apart from `activity`.
 * Also runs smoke-detailed-statement-balance-disclosure.sql and smoke-statement-opening-balance.sql after the apply.
 *
 * Run: node scripts/smoke/prove-statement-activity-real-schema.mjs   (needs Docker)
 * Prints STATEMENT_ACTIVITY_PROOF_PASS; otherwise the failing step and exit 1.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const H = await import('./undo-paths/harness.mjs');
const { buildContainer, removeContainer, seedUsers, ROOT, NAME, docker, scalar, applyAsOneMessage } = H;

const FILE = '20270502110000_statement_activity_rows.sql';
const SMOKE = readFileSync(path.join(ROOT, 'scripts/smoke/smoke-statement-activity.sql'), 'utf8').replaceAll('\r\n', '\n');
const MIGRATION = readFileSync(path.join(ROOT, 'supabase/migrations', FILE), 'utf8').replaceAll('\r\n', '\n');
// The preflight's own pin expression (body, settings, owner, arguments, grants) and the value it pins.
const PIN_SQL = /IF \((SELECT md5\(replace[\s\S]*?\(uuid,date,text\)'\))\)\s+IS DISTINCT FROM '([0-9a-f]{32})'/.exec(MIGRATION);
assert.ok(PIN_SQL, 'preflight pin not found');
const md5 = () => scalar(`${PIN_SQL[1]};`);
const run = (sql) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'], { input: sql, allowFailure: true });
const outcome = (sql) => (/ERROR:\s+([^\n]*)/.exec(run(sql).stderr)?.[1] ?? '(no error raised)').trim();
const chain = (name) => outcome(readFileSync(path.join(ROOT, 'scripts/smoke', name), 'utf8').replaceAll('\r\n', '\n'));

// The same fixtures (fixed suffix), stopped before the asserts, returning the whole detailed payload.
function payload() {
  const sql = SMOKE.replace("substr(md5(random()::text), 1, 8)", "'fixed000'")
    .replace('-- PROVER_PAYLOAD_POINT', "RAISE EXCEPTION 'PAYLOAD:%', public.get_detailed_statement_data(v_customer, v_today, 'detailed');");
  const m = /ERROR:\s+PAYLOAD:([^\n]*)/.exec(run(sql).stderr);
  assert.ok(m, 'payload probe printed no payload');
  // The customer id and the opening balance's sequence number differ run to run (a sequence is not rolled back).
  const p = JSON.parse(m[1].replace(/INV-\d{4}-\d+/g, 'INV-N'));
  delete p.customer.id;
  return p;
}

let exitCode = 0;
try {
  buildContainer({ stopBefore: FILE });
  seedUsers();
  const baseMd5 = md5();
  assert.equal(baseMd5, PIN_SQL[2], 'the preflight pin must be the replayed base function');

  const before = outcome(SMOKE);
  assert.match(before, /^SMOKE_FAIL: activity does not explain the balance/, `before the apply the smoke must fail on activity, got: ${before}`);
  console.log(`BEFORE: smoke-statement-activity fails as expected (${before.slice(0, 80)}...)`);
  const old = payload();
  assert.ok(old.transactions.length >= 8 && old.transactions.every((t) => !('activity' in t)), 'old payload shape');

  const first = applyAsOneMessage(path.join(ROOT, 'supabase/migrations', FILE), { allowFailure: true });
  if (first.status !== 0) throw new Error(`apply failed:\n${first.stderr}`);
  const newMd5 = md5();
  console.log(`PASS apply (pinned md5 ${baseMd5} -> ${newMd5})`);
  const again = applyAsOneMessage(path.join(ROOT, 'supabase/migrations', FILE), { allowFailure: true });
  assert.notEqual(again.status, 0); assert.match(again.stderr, /STATEMENT_ACTIVITY_PREFLIGHT: get_detailed_statement_data drifted/);
  console.log('PASS a second apply stops at its preflight');

  const after = outcome(SMOKE);
  assert.equal(after, 'SMOKE_PASS_ROLLBACK', `smoke-statement-activity after the apply: ${after}`);
  console.log('PASS smoke-statement-activity: A+B one check, C, D, L+M returned prepay, F, G and N summary rows, H, past-dated credit; invariant on every row; void absent; opening balance; amount due; rep refused');

  const now = payload();
  for (const t of now.transactions) {
    assert.ok(Array.isArray(t.activity), `${t.invoice_number} has no activity array`);
    assert.equal(t.total_amount_cents + t.activity.reduce((s, a) => s + a.amount_cents, 0), t.balance_cents, `${t.invoice_number} invariant`);
    delete t.activity;
  }
  assert.deepEqual(now, old, 'every key other than activity must be unchanged');
  console.log(`PASS every other key unchanged (${old.transactions.length} rows, detailed mode)`);

  for (const name of ['smoke-detailed-statement-balance-disclosure.sql', 'smoke-statement-opening-balance.sql']) {
    const r = chain(name);
    assert.equal(r, 'SMOKE_PASS_ROLLBACK', `${name}: ${r}`);
    console.log(`PASS ${name}`);
  }
  console.log('STATEMENT_ACTIVITY_PROOF_PASS');
} catch (e) {
  console.error(e.message); exitCode = 1;
} finally {
  removeContainer();
}
process.exit(exitCode);
