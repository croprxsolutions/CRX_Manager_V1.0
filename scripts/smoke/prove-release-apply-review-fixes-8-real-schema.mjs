#!/usr/bin/env node
/**
 * Real-schema proof for 20270429140000_release_apply_review_fixes_8.sql (release v0.5.0 apply review rounds 8 and 9).
 *
 * Builds the checked-in production baseline plus every post-baseline migration BEFORE the candidate in a
 * network-disabled PostgreSQL container (scripts/smoke/undo-paths/harness.mjs), then:
 *   BEFORE: smoke-release-apply-review-8.sql fails on each finding in turn (H1 a REPEATABLE READ transaction saves a
 *           payment; H2 two identical warnings carry the same token; H2r a returned check gives a sales rep no warning;
 *           H3 a sales rep inserts a forged payment_returned entry; H3s a manual write-off writes no feed entry; H4 Start tells
 *           Office "Job not found", Complete tells an applicator "Job not found" and an unassigned applicator
 *           BATCH_JOB_COMPLETION_FORBIDDEN, offline staging tells Office TARGET_NOT_FOUND), while G1 (READ COMMITTED
 *           payment and Prepay Credits check), G2 (Record Anyway with a fresh token), G3 (admin and Office start
 *           at-completion jobs) and G4 (admin re-records a returned check) pass;
 *   APPLY:  refused outside one transaction (nothing changed) and when a catalog check fails; applied as one message, a
 *           second apply refused;
 *   AFTER:  the smoke passes (SERIALIZABLE refused too, a stale token refused, no client billing entry at all, the
 *           database writes exactly one entry per write-off, prepay apply, Prepay Credits check and return credit); the round 7, 5, 4, 3 and 2 smokes and the receipt, Start and Complete smokes still pass;
 *   ROLLBACK: the reverse refuses autocommit, restores the exact earlier bodies, policy and write_offs grant, drops the triggers,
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
  feedTrigger: 'public._activity_feed_from_billing_record()',
  completeBody: 'public._complete_job_replay_impl_20261015(uuid,jsonb,uuid,text)',
  complete: 'public.complete_job(uuid,jsonb,uuid,text)',
  stage: 'public.stage_offline_action(uuid,text,uuid,integer,timestamp with time zone,jsonb,text,timestamp with time zone)',
  visible: 'public._job_visible_to_caller()',
  authorizedNow: 'public._job_action_authorized_now(uuid)',
  edit: 'public._edit_prepay_credit_replay_impl_20261015(uuid,bigint,text,text,text,uuid,text)',
  process: 'public.process_offline_action(uuid,text)',
};
const OLD = { dup: '8b8bdbb533516a29701f842f92737a4e', start: 'ed05015351598b428fc58cea215c53c1', hidden: '819dbf02732897fc8799a023b254c8fe',
  billing: 'none', feedTrigger: 'none', completeBody: '86353f999898888cd0bfcc172302f6b7', complete: '841a0b5fc92f5c9245fd3d16fcbca7a8',
  stage: '47e95e851c97a91acef3a3e1196bd2f1', visible: 'none', authorizedNow: 'none', edit: '4d78fc3bcad1046cfe2bb26610f24270',
  process: '499e9b58a22430b2d657967ec1270699' };
const NEW = { dup: 'd8d9f8c0e4760f19a5806cabe60bb7e7', start: 'a770a85e84c3af493a7627ecfb86bd3f', hidden: 'de72a6298da182991934d9ecbd76c385',
  billing: '4c7b750c10d9ff67a4576986af48578d', feedTrigger: '28290fd1384b716110169f409a19e4df', completeBody: '5c278d2930bc0e4c2fb24ac094195949',
  complete: 'e96a9881cadeb82cfede0e9bf70a80ff', stage: '5f53e30ed1de4ce851a0e977ce96114e', visible: '1ecd2b4b7da59c96bb0773b918bb013f',
  authorizedNow: 'd140d56349f7ecc8111ba8bdf58c6f55', edit: '9ec86099899c6732057023a7f58c16d5',
  process: '0ec9c1442a4ac3472c964c446ea6dc67' };
const PARTS = ['H1', 'G1', 'H2', 'G2', 'H2r', 'G4', 'H3', 'H3s', 'H1e', 'H3p', 'H4', 'G3'];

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
  assert.match(runSmoke(only('H2r')), /SMOKE_FAIL: a returned check gave a sales rep no warning \(H2r\)/);
  assert.match(runSmoke(only('G1', 'H3')), /SMOKE_FAIL: a sales_rep inserted a billing payment_returned activity entry \(H3\)/);
  assert.match(runSmoke(only('G1', 'H3').replace(/\(v_rep, 'payment_returned'[\s\S]*?\(office_id, 'prepay_refunded_outside', NULL, false\),\n/, '')),
    /SMOKE_FAIL: a admin inserted a billing apply_write_off activity entry \(H3\)/);
  assert.match(runSmoke(only('G1', 'H3s')), /SMOKE_FAIL: the database did not write exactly one apply_write_off entry by admin \(H3s\)/);
  assert.match(runSmoke(only('H4')), /SMOKE_FAIL: start office missing told something else \(H4\): Job not found/);
  const h4 = (label) => only('H4').replace(/\('start office missing'[\s\S]*?\) t\(label/, (m) => m.split('\n').filter((l) => !/^\s*\('/.test(l) || l.includes(`'${label}'`)).join('\n').replace(/,(\s*\) t\(label)$/, '$1'));
  assert.match(runSmoke(h4('complete applicator missing')), /SMOKE_FAIL: complete applicator missing told something else \(H4\): Job not found/);
  assert.match(runSmoke(h4('complete other applicator batch')), /SMOKE_FAIL: complete other applicator batch told something else \(H4\): BATCH_JOB_COMPLETION_FORBIDDEN/);
  assert.match(runSmoke(h4('stage office missing')), /SMOKE_FAIL: offline staging told stage office missing something else \(H4\): TARGET_NOT_FOUND/);
  assert.match(runSmoke(h4('start assigned applicator batch')), /SMOKE_FAIL: start assigned applicator batch told something else \(H4\): BATCH_JOB_START_FORBIDDEN/);
  assert.match(runSmoke(only('H1e')), /SMOKE_FAIL: the edit lookup's count depends on the caller's role \(H1e\): null for sales_rep/);
  assert.match(runSmoke(only('H3p')), /SMOKE_FAIL: offline processing told an applicator who lost the job something else \(H3p\): TARGET_STATE_CONFLICT/);
  console.log('[rar8] BEFORE smoke (round 11): the Prepay Credits edit lookup returns no count for a sales rep (H1e); Start tells the assigned applicator BATCH_JOB_START_FORBIDDEN (H4); offline processing tells an applicator who lost the job TARGET_STATE_CONFLICT (H3p)');
  assert.match(runSmoke(only('G1', 'G2', 'G3', 'G4')), /SMOKE_PASS_ROLLBACK/, 'G1-G4 legitimate paths work before the fix');
  console.log('[rar8] BEFORE smoke: H1 a REPEATABLE READ transaction saves a payment; H2 two identical duplicate warnings carry the same token; H2r a returned check gives a sales rep no warning; H3 a sales rep inserts a forged payment_returned entry and an admin an apply_write_off entry by hand; H3s a manual write-off writes no feed entry; H4 Start tells Office "Job not found", Complete tells an applicator "Job not found" and an unassigned applicator BATCH_JOB_COMPLETION_FORBIDDEN, offline staging tells Office TARGET_NOT_FOUND; G1 READ COMMITTED payment and Prepay Credits check, G2 Record Anyway with a fresh token, G3 admin/Office Start and G4 admin re-recording a returned check work');

  // ---- APPLY
  const auto = psql(readFileSync(FILE, 'utf8'), { allowFailure: true });
  assert.match(`${auto.stdout}${auto.stderr}`, /RELEASE_APPLY_REVIEW_8_PREFLIGHT: run as one transaction/);
  assert.deepEqual(state(), OLD, 'the refused autocommit run changed something');
  for (const [label, pre, refusal] of [
    ['a fourth caller of the lookup', `CREATE FUNCTION public.r8_caller() RETURNS jsonb LANGUAGE sql SECURITY DEFINER
      SET search_path = public, pg_temp AS $$ SELECT public._check_duplicate_receipt_20261213(NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL) $$;`,
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: duplicate lookup callers are not the three reviewed: .*r8_caller/],
    ['a second feed insert policy', 'CREATE POLICY r8_extra ON public.activity_feed FOR INSERT TO authenticated WITH CHECK (true);',
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: activity_feed insert policy, row security or billing records are not the ones reviewed/],
    ['FORCE ROW LEVEL SECURITY on the feed', 'ALTER TABLE public.activity_feed FORCE ROW LEVEL SECURITY;',
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: activity_feed insert policy, row security or billing records are not the ones reviewed/],
    ['a third write-off kind', "ALTER TABLE public.write_offs DROP CONSTRAINT write_offs_kind_check, ADD CONSTRAINT write_offs_kind_check CHECK (kind IN ('write_off', 'early_pay_discount', 'r8_other'));",
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: activity_feed insert policy, row security or billing records are not the ones reviewed/],
    ['anon INSERT on the audit log', 'GRANT INSERT ON public.financial_audit_log TO anon;',
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: these roles can insert billing records directly: anon:public.financial_audit_log/],
    ['a custom role inserting prepay applications', 'CREATE ROLE r8_writer NOLOGIN; GRANT INSERT (invoice_id) ON public.prepay_applications TO r8_writer;',
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: these roles can insert billing records directly: r8_writer:public.prepay_applications/],
    ['a drifted offline staging body', "ALTER FUNCTION public.stage_offline_action(uuid,text,uuid,integer,timestamptz,jsonb,text,timestamptz) SET search_path = public;",
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: body, owner, search_path or grants wrong for: public.stage_offline_action/],
    ['a second caller of the private Complete body', `CREATE FUNCTION public.r8_complete() RETURNS jsonb LANGUAGE sql SECURITY DEFINER
      SET search_path = public, pg_temp AS $$ SELECT public._complete_job_replay_impl_20261015(NULL, NULL, NULL, NULL) $$;`,
      /RELEASE_APPLY_REVIEW_8_PREFLIGHT: unexpected callers of the private Start or Complete body: .*r8_complete/],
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
  console.log('[rar8] APPLY: refused in autocommit, with a fourth duplicate-lookup caller, a second feed insert policy, FORCE ROW LEVEL SECURITY on the feed, a third write-off kind, anon INSERT on the audit log, a custom role inserting prepay applications, a drifted offline staging body, a second caller of the private Complete body, an Office jobs read policy and a drifted Start body; applied as one message, a second apply refused (already applied)');

  // ---- AFTER
  assert.match(runSmoke(SMOKE), /SMOKE_PASS_ROLLBACK: release apply review 8/);
  console.log('[rar8] AFTER smoke passes: H1 REPEATABLE READ and SERIALIZABLE payment and Prepay Credits check refused RECEIPT_NEEDS_READ_COMMITTED, nothing saved; H2 identical warnings (admin and redacted rep) carry different tokens, a stale token is refused; H2r a returned check still warns a sales rep (redacted) while G4 admin re-records it; H3 every client billing entry is refused for rep, Office and admin (the four the screens wrote included), a rep still logs an ordinary entry; H3s the database writes exactly one entry, as the actor and with the screens\' text, for a manual write-off, a prepay apply by admin and by Office, a Prepay Credits check and a return credit, none for an early-pay discount, and an admin cannot insert a write-off directly; H1e the edit lookup\'s count is the same for admin, rep and no profile, an edit into another check\'s number is refused and a fresh number saves; H3p an applicator who lost the job gets NOT_AUTHORIZED from offline processing; H4 the assigned applicator gets the common refusal on a batch job; H4 Start, Complete and offline staging give Office and applicators one refusal for missing, hidden and batch jobs, admin keeps BATCH_JOB_*_FORBIDDEN and TARGET_NOT_FOUND; G1-G4 pass');
  for (const [name, pre] of [['smoke-release-apply-review-7.sql', ''], ['smoke-release-apply-review-5.sql', ''],
    ['smoke-release-apply-review-4.sql', ''], ['smoke-release-apply-review-3.sql', ''], ['smoke-release-apply-review-2.sql', ''],
    ['smoke-check-receipt-scope.sql', ''], ['smoke-payment-method-required.sql', ''], ['smoke-office-start-job-batch-path.sql', ''],
    ['smoke-offline-action-receipts.sql', ''], ['smoke-field-job-authority.sql', "SET crx.smoke_seller_draft = 'on';\n"]]) {
    assert.match(runSmoke(smokeText(name), pre), /SMOKE_PASS_ROLLBACK/, name);
  }
  console.log('[rar8] AFTER: release-apply-review-7, -5, -4, -3, -2, check-receipt-scope, payment-method-required, office-start-job-batch-path, offline-action-receipts and field-job-authority (Start, Complete) still pass');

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
  console.log('[rar8] ROLLBACK: earlier bodies (md5) and activity_insert restored, triggers and helpers dropped, write_offs INSERT back for authenticated, ledger row removed, H1 is back; the reverse refuses autocommit and a second run');
  console.log('RELEASE_APPLY_REVIEW_FIXES_8_PROOF_PASS');
} finally {
  if (applied) {
    const back = psql(`BEGIN;\n${REVERSE}\nCOMMIT;`, { allowFailure: true });
    console.error(`[rar8] a step failed after apply; reverse ${back.status === 0 ? 'ran' : `failed: ${back.stderr}`}`);
  }
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
