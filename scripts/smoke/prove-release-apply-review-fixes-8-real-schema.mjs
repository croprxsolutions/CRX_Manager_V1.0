#!/usr/bin/env node
/**
 * Real-schema proof for 20270429140000_release_apply_review_fixes_8.sql (release v0.5.0 apply review 8: H1-H4).
 *
 * Builds the checked-in production baseline plus every post-baseline migration BEFORE the candidate in a
 * network-disabled PostgreSQL container (scripts/smoke/undo-paths/harness.mjs), then:
 *   BEFORE: smoke-release-apply-review-8.sql fails on each finding in turn (H1 a REPEATABLE READ transaction saves a
 *           payment; H2 two identical warnings carry the same token; H3 a sales rep inserts a forged payment_returned
 *           entry; H4 Start tells Office "Job not found"), while G1 (READ COMMITTED payment and Prepay Credits check),
 *           G2 (Record Anyway with a fresh token) and G3 (admin and Office start at-completion jobs) pass;
 *   APPLY:  refused outside one transaction (nothing changed) and when a catalog check fails; applied as one message, a
 *           second apply refused;
 *   AFTER:  the smoke passes (SERIALIZABLE refused too, a stale token refused, admin/Office still log the screens'
 *           billing events); the round 7, 5, 4, 3 and 2 smokes and the receipt, Start and Complete smokes still pass;
 *   ROLLBACK: the reverse refuses autocommit, restores the exact earlier bodies and policy, drops the classifier,
 *           removes the ledger row, H1 is back, a second reverse is refused.
 *
 * Run: node scripts/smoke/prove-release-apply-review-fixes-8-real-schema.mjs   (needs Docker; never touches live)
 * Prints RELEASE_APPLY_REVIEW_FIXES_8_PROOF_PASS on success. KEEP_CONTAINER=1 keeps the container. Reuse a container built
 * up to (not including) the candidate: UNDO_PATHS_CONTAINER=<name> RAR8_PROOF_REUSE=1 (the reverse leaves it there again).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-rar8-${process.pid}-${Date.now().toString(36)}`;
const { ROOT, applyAsOneMessage, buildContainer, psql, removeContainer, scalar, seedUsers } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270429140000_release_apply_review_fixes_8.sql';
const FILE = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const smokeText = (name) => readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8');
const SMOKE = smokeText('smoke-release-apply-review-8.sql');
const REVERSE = smokeText('release-apply-review-fixes-8-reverse.sql');
const SIGS = {
  dup: 'public._check_duplicate_receipt_20261213(uuid,text[],bigint,text,uuid,text,text,jsonb)',
  start: 'public._start_job_replay_impl_20261015(uuid,uuid,text)',
  hidden: 'public._activity_row_hidden_from_caller(text,text)',
  billing: 'public._activity_is_billing(text,text)',
};
const OLD = { dup: '8b8bdbb533516a29701f842f92737a4e', start: 'ed05015351598b428fc58cea215c53c1', hidden: '819dbf02732897fc8799a023b254c8fe', billing: 'none' };
const NEW = { dup: '45d6f5a27638827b0f548ca665e230e2', start: '7e5ee84cbf002a3c828a41199aba94be', hidden: 'de72a6298da182991934d9ecbd76c385', billing: '4c7b750c10d9ff67a4576986af48578d' };
const PARTS = ['H1', 'G1', 'H2', 'G2', 'H3', 'H4', 'G3'];

const md5 = (sig) => scalar(`SELECT COALESCE((SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('${sig}')), 'none');`);
const state = () => Object.fromEntries(Object.entries(SIGS).map(([k, sig]) => [k, md5(sig)]));
function runSmoke(text, pre = '') {
  const r = psql(pre + text, { allowFailure: true });
  return `${r.stdout}\n${r.stderr}`.match(/ERROR:\s+((?:SMOKE_\w+)[^\n]*)/)?.[1] ?? `${r.stdout}\n${r.stderr}`;
}
const without = (...parts) => parts.reduce((s, p) => s.replace(new RegExp(` {2}-- \\[${p}\\][\\s\\S]*?-- \\[/${p}\\]\\n`), ''), SMOKE);
const only = (...parts) => without(...PARTS.filter((p) => !parts.includes(p)));
let applied = false;
const H1_RED = /SMOKE_FAIL: a REPEATABLE READ transaction saved a payment \(H1\)/;

try {
  if (process.env.RAR8_PROOF_REUSE !== '1') { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  assert.deepEqual(state(), OLD, 'the database is not at the pre-candidate state');

  // ---- BEFORE
  assert.match(runSmoke(SMOKE), H1_RED);
  assert.match(runSmoke(only('G1', 'H2')), /SMOKE_FAIL: two identical warnings carry the same Record Anyway token \(H2\): admin/);
  assert.match(runSmoke(only('H3')), /SMOKE_FAIL: a sales_rep inserted a forged payment_returned activity entry \(H3\)/);
  assert.match(runSmoke(only('H4')), /SMOKE_FAIL: Start told office missing something else \(H4\): Job not found/);
  assert.match(runSmoke(only('G1', 'G2', 'G3')), /SMOKE_PASS_ROLLBACK/, 'G1-G3 legitimate paths work before the fix');
  console.log('[rar8] BEFORE smoke: H1 a REPEATABLE READ transaction saves a payment; H2 two identical duplicate warnings carry the same token; H3 a sales rep inserts a forged payment_returned entry; H4 Start tells Office "Job not found"; G1 READ COMMITTED payment and Prepay Credits check, G2 Record Anyway with a fresh token and G3 admin/Office Start work');

  // ---- APPLY
  const auto = psql(readFileSync(FILE, 'utf8'), { allowFailure: true });
  assert.match(`${auto.stdout}${auto.stderr}`, /RELEASE_APPLY_REVIEW_8_PREFLIGHT: run as one transaction/);
  assert.deepEqual(state(), OLD, 'the refused autocommit run changed something');
  for (const [label, pre, refusal] of [
    ['a fourth caller of the lookup', `CREATE FUNCTION public.r8_caller() RETURNS jsonb LANGUAGE sql SECURITY DEFINER
      SET search_path = public, pg_temp AS $$ SELECT public._check_duplicate_receipt_20261213(NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL) $$;`,
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: duplicate lookup callers are not the three reviewed: .*r8_caller/],
    ['a second feed insert policy', 'CREATE POLICY r8_extra ON public.activity_feed FOR INSERT TO authenticated WITH CHECK (true);',
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: activity_feed insert policy or row security is not the one reviewed/],
    ['FORCE ROW LEVEL SECURITY on the feed', 'ALTER TABLE public.activity_feed FORCE ROW LEVEL SECURITY;',
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: activity_feed insert policy or row security is not the one reviewed/],
    ['Office can read jobs', 'CREATE POLICY r8_office ON public.jobs FOR SELECT TO authenticated USING (public.is_office());',
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: jobs read policy is not the one reviewed/],
    ['a drifted Start body', `CREATE OR REPLACE FUNCTION public._start_job_replay_impl_20261015(p_job_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
      RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT NULL::jsonb $$;`,
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: body, owner, search_path or grants wrong for: public._start_job_replay_impl_20261015/],
  ]) {
    const bad = psql(`BEGIN;\n${pre}\n${readFileSync(FILE, 'utf8')}\nROLLBACK;`, { allowFailure: true });
    assert.match(`${bad.stdout}${bad.stderr}`, refusal, label);
  }
  const result = applyAsOneMessage(FILE, { allowFailure: true });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  applied = true;
  assert.deepEqual(state(), NEW);
  const again = applyAsOneMessage(FILE, { allowFailure: true });
  assert.notEqual(again.status, 0);
  assert.match(`${again.stdout}${again.stderr}`, /RELEASE_APPLY_REVIEW_8_PREFLIGHT: already applied/);
  console.log('[rar8] APPLY: refused in autocommit, with a fourth duplicate-lookup caller, a second feed insert policy, FORCE ROW LEVEL SECURITY on the feed, an Office jobs read policy and a drifted Start body; applied as one message, a second apply refused (already applied)');

  // ---- AFTER
  assert.match(runSmoke(SMOKE), /SMOKE_PASS_ROLLBACK: release apply review 8/);
  console.log('[rar8] AFTER smoke passes: H1 REPEATABLE READ and SERIALIZABLE payment and Prepay Credits check refused RECEIPT_NEEDS_READ_COMMITTED, nothing saved; H2 identical warnings (admin and redacted rep) carry different tokens, a stale token is refused; H3 forged definer-only billing entries refused for rep, admin and Office, screen billing events refused for a rep and still logged by admin and Office, a rep still logs an ordinary entry; H4 Office and an applicator get "Not authorized to start this job" for a missing job, Office for a batch job, admin still BATCH_JOB_START_FORBIDDEN; G1-G3 pass');
  for (const [name, pre] of [['smoke-release-apply-review-7.sql', ''], ['smoke-release-apply-review-5.sql', ''],
    ['smoke-release-apply-review-4.sql', ''], ['smoke-release-apply-review-3.sql', ''], ['smoke-release-apply-review-2.sql', ''],
    ['smoke-check-receipt-scope.sql', ''], ['smoke-payment-method-required.sql', ''], ['smoke-office-start-job-batch-path.sql', ''],
    ['smoke-field-job-authority.sql', "SET crx.smoke_seller_draft = 'on';\n"]]) {
    assert.match(runSmoke(smokeText(name), pre), /SMOKE_PASS_ROLLBACK/, name);
  }
  console.log('[rar8] AFTER: release-apply-review-7, -5, -4, -3, -2, check-receipt-scope, payment-method-required, office-start-job-batch-path and field-job-authority (Start, Complete) still pass');

  // ---- ROLLBACK
  const reversed = psql(`BEGIN;\n${REVERSE}\nCOMMIT;`, { allowFailure: true });
  assert.equal(reversed.status, 0, reversed.stderr);
  applied = false;
  assert.deepEqual(state(), OLD, 'the reverse restores the exact earlier bodies and drops the classifier');
  assert.equal(scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version = '${CANDIDATE.slice(0, 14)}';`), '0',
    'the reverse removes the ledger row');
  assert.match(runSmoke(SMOKE), H1_RED);
  const reverseAuto = psql(REVERSE, { allowFailure: true });
  assert.match(`${reverseAuto.stdout}${reverseAuto.stderr}`, /RELEASE_APPLY_REVIEW_8_REVERSE_PREFLIGHT: run as one transaction/);
  const reverseAgain = psql(`BEGIN;\n${REVERSE}\nCOMMIT;`, { allowFailure: true });
  assert.notEqual(reverseAgain.status, 0);
  assert.match(reverseAgain.stderr, /RELEASE_APPLY_REVIEW_8_REVERSE_PREFLIGHT/);
  console.log('[rar8] ROLLBACK: earlier bodies (md5) and activity_insert restored, classifier dropped, ledger row removed, H1 is back; the reverse refuses autocommit and a second run');
  console.log('RELEASE_APPLY_REVIEW_FIXES_8_PROOF_PASS');
} finally {
  if (applied) {
    const back = psql(`BEGIN;\n${REVERSE}\nCOMMIT;`, { allowFailure: true });
    console.error(`[rar8] a step failed after apply; reverse ${back.status === 0 ? 'ran' : `failed: ${back.stderr}`}`);
  }
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
