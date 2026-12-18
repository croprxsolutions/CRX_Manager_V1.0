#!/usr/bin/env node
/**
 * Real-schema proof for 20270429140000_release_apply_review_fixes_8.sql (release v0.5.0 apply review rounds 8 to 15).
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
 *   UPGRADE (round 15, 18 Dec): H3 a receipt staged before the apply whose same work was completed online before it is
 *           processed as succeeded; another actor's or different work under the key is not. H4 (AFTER smoke): a $0 return
 *           closure and a credit-memo return write accurate feed text.
 *   ROLLBACK: the reverse refuses autocommit, restores the exact earlier bodies, policy and write_offs grant, drops the triggers,
 *           removes the ledger row, H1 is back, a second reverse is refused.
 *
 * Run: node scripts/smoke/prove-release-apply-review-fixes-8-real-schema.mjs   (needs Docker; never touches live)
 * Prints RELEASE_APPLY_REVIEW_FIXES_8_PROOF_PASS on success. KEEP_CONTAINER=1 keeps the container. Reuse a container built
 * up to (not including) the candidate: UNDO_PATHS_CONTAINER=<name> RAR8_PROOF_REUSE=1 (the reverse leaves it there again).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-rar8-${process.pid}-${Date.now().toString(36)}`;
const { NAME, ROOT, USERS, applyAsOneMessage, buildContainer, psql, removeContainer, scalar, seedUsers } =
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
  canonical: 'public._complete_job_work_canonical(jsonb)',
  deliveryNow: 'public._delivery_action_authorized_now(uuid)',
  edit: 'public._edit_prepay_credit_replay_impl_20261015(uuid,bigint,text,text,text,uuid,text)',
  process: 'public.process_offline_action(uuid,text)',
  choice: 'public._cmp_choice(text,jsonb,text)',
  billed: 'public.get_job_billed_customers(uuid)',
  voidPayment: 'public._void_payment_replay_impl_20261015(uuid,text,uuid,text)',
  deletePrepay: 'public._delete_prepay_credit_replay_impl_20261015(uuid,text,uuid,text)',
  label: 'public._apply_label_correction(uuid,jsonb,text,text,text)',
};
const OLD = { dup: '8b8bdbb533516a29701f842f92737a4e', start: 'ed05015351598b428fc58cea215c53c1', hidden: '819dbf02732897fc8799a023b254c8fe',
  billing: 'none', feedTrigger: 'none', completeBody: '86353f999898888cd0bfcc172302f6b7', complete: '841a0b5fc92f5c9245fd3d16fcbca7a8',
  stage: '47e95e851c97a91acef3a3e1196bd2f1', visible: 'none', authorizedNow: 'none', canonical: 'none', deliveryNow: 'none', edit: '4d78fc3bcad1046cfe2bb26610f24270',
  process: '499e9b58a22430b2d657967ec1270699', choice: '3b824226360cc1ff71649c415007efec', billed: '316d0eb63b76ef9a640a70db22b4f40c',
  voidPayment: '9b95839c63cb1d26f3c6d876a7ce7dfc', deletePrepay: '9fb6f352ef7d5d41e21656092198e98b', label: '96e65035c3cff8bf0327686b69d8c8f6' };
const NEW = { dup: '6c8c2e8ddad8ea6eb5e5fed8edf21776', start: '833269ab641feef91bb5be60a91b6351', hidden: 'de72a6298da182991934d9ecbd76c385',
  billing: '4c7b750c10d9ff67a4576986af48578d', feedTrigger: '66c0bca1a0174aba5fa0b5eb2a620bc0', completeBody: '8fa122da529828dbc678a597682fe863',
  complete: '18d47799bcdd8d3eef531567ef104f24', stage: 'bc3d83d42933a664556c9c1250ae0750', visible: '1ecd2b4b7da59c96bb0773b918bb013f',
  authorizedNow: 'aad1a173925a5eec881c467b0e2b9ff3', canonical: '0f394c9291ed5c9ff07276799a447069', deliveryNow: 'ba723dfcfa8331f208863d603724a2fd', edit: '81181a0756c347952416b5cbbc7e826b',
  process: '91ff690315c39df4391e42c4cec43c79', choice: 'd791e395870b5a6075a8b18dbfdc23cb', billed: '25f08d4a89223446bac495ea37446158',
  voidPayment: '798533bfc5dc455eae8e9a4753d71747', deletePrepay: 'cb87a672d825bf750593f32e1050d561', label: '63cf847b865f0109f0bd17b572a6b5f7' };
const PARTS = ['H1', 'G1', 'H2', 'G2', 'H2r', 'G4', 'H3', 'H3s', 'H1n', 'H2p', 'H1e', 'H3p', 'H4r', 'H4c', 'H5d', 'H4', 'H1c', 'H1l', 'H2t', 'H3b', 'G3'];

const md5 = (sig) => scalar(`SELECT COALESCE((SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure('${sig}')), 'none');`);
const state = () => Object.fromEntries(Object.entries(SIGS).map(([k, sig]) => [k, md5(sig)]));
function runSmoke(text, pre = '') {
  const r = psql(pre + text, { allowFailure: true });
  return `${r.stdout}\n${r.stderr}`.match(/ERROR:\s+((?:SMOKE_\w+)[^\n]*)/)?.[1] ?? `${r.stdout}\n${r.stderr}`;
}
const without = (...parts) => parts.reduce((s, p) => s.replace(new RegExp(` {2}-- \\[${p}\\][\\s\\S]*?-- \\[/${p}\\]\\n`), ''), SMOKE);
const only = (...parts) => without(...PARTS.filter((p) => !parts.includes(p)));
let applied = false;
const background = (sql) => new Promise((resolve) => {
  const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1']);
  let text = '';
  child.stdout.on('data', (x) => { text += x; });
  child.stderr.on('data', (x) => { text += x; });
  child.on('close', (code) => resolve({ code, text }));
  child.stdin.end(sql);
});
async function until(sql, want, label) {
  for (let i = 0; i < 100; i += 1) {
    if (scalar(sql) === want) return;
    await new Promise((r) => { setTimeout(r, 100); });
  }
  throw new Error(`timed out waiting for ${label}`);
}
/**
 * Two real sessions (round 15 H1): an admin's void or prepay delete waits for the customer's receipt lock while someone
 * else demotes that admin. Returns whether the demotion got in during the wait and whether the write was saved.
 */
async function demotedWhileWaiting(kind) {
  const [admin, cust, key] = [1, 2, 3].map(() => scalar('SELECT gen_random_uuid();'));
  const as = (sql) => `BEGIN; SELECT set_config('request.jwt.claim.sub', '${admin}', true), set_config('request.jwt.claims', '{"sub":"${admin}","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated; ${sql} COMMIT;`;
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${admin}', '${admin}@example.invalid', '{"full_name":"[R15] Admin ${admin}","role":"admin"}'::jsonb);
    INSERT INTO public.customers (id, farm_name, is_active) VALUES ('${cust}', '[R15] Invented farm ${cust}', true);`);
  psql(as(kind === 'void'
    ? `SELECT public.allocate_payment('${cust}', 40000, 'check', NULL, 'R15-${cust}', NULL, 'smoke', '[]'::jsonb, '${admin}', gen_random_uuid()::text);`
    : `SELECT public.create_prepay_check_splits('${cust}', 'R15-${cust}', '[{"label":"A","amount_cents":40000}]'::jsonb, '${admin}', gen_random_uuid()::text, 40000);`));
  const target = scalar(kind === 'void' ? `SELECT id FROM public.allocation_sets WHERE customer_id = '${cust}';`
    : `SELECT id FROM public.prepay_credits WHERE customer_id = '${cust}';`);
  const held = background(`BEGIN; SET LOCAL application_name = 'r15-holder'; SELECT pg_advisory_xact_lock(hashtextextended('crx.receipt_customer:${cust}', 0)); SELECT pg_sleep(60); COMMIT;`);
  await until("SELECT count(*) FROM pg_stat_activity WHERE application_name = 'r15-holder' AND wait_event = 'PgSleep';", '1', 'the receipt lock holder');
  const write = background(`SET application_name = 'r15-writer'; ${as(kind === 'void' ? `SELECT public.void_payment('${target}', 'smoke', '${admin}', '${key}');`
    : `SELECT public.delete_prepay_credit('${target}', 'smoke', '${admin}', '${key}');`)}`);
  await until("SELECT count(*) FROM pg_stat_activity WHERE application_name = 'r15-writer' AND wait_event_type = 'Lock';", '1', 'the waiting write');
  const demote = psql(`BEGIN; SET LOCAL lock_timeout = '1s'; SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET role = 'office' WHERE id = '${admin}'; COMMIT;`, { allowFailure: true });
  if (demote.status !== 0) assert.match(demote.stderr, /lock timeout/);
  scalar("SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE application_name = 'r15-holder';");
  await held;
  const saved = await write;
  assert.equal(saved.code, 0, saved.text);
  return { demotedDuringWait: demote.status === 0, saved: saved.text.includes('"success": true') };
}
const H1_RED = /SMOKE_FAIL: a REPEATABLE READ transaction saved a payment \(H1\)/;

/**
 * Round 15 (18 Dec) H3, the upgrade path. Before the apply, with the bodies live runs today: an admin stages five job
 * completions offline (decimal strings, upper-case field id: staging stores its normalized copy) and, for two of them,
 * the same work then reaches complete_job online under the staged key (the lost reply), once by the same admin and once
 * by another admin. After the apply, `afterSql` processes them: the same admin's pre-release completion is the
 * receipt's result; another actor's is not; a pre-release receipt whose key gets different work after the apply is
 * not; a pre-release receipt completed online after the apply with the same work matches exactly. E: different work
 * completed online under the key before the receipt was staged (staging compared it and did not match) is not either.
 */
const H3U = { admin2: randomUUID(), customer: randomUUID(), booking: randomUUID(), section: randomUUID(),
  ...Object.fromEntries(['A', 'B', 'C', 'D', 'E'].flatMap((x) => [[`job${x}`, randomUUID()], [`field${x}`, randomUUID()],
    [`receipt${x}`, randomUUID()], [`key${x}`, randomUUID()]])) };
const h3Work = (x) => `jsonb_build_object('wind_speed', '5.0', 'actual_gallons_applied', '12.50', 'acres_confirmed', true,
  'notes', '[R15u] ${x}', 'field_acres', jsonb_build_array(jsonb_build_object('field_id', upper('${H3U[`field${x}`]}'), 'acres_applied', '2.50')))`;
const h3As = (uid) => `PERFORM set_config('request.jwt.claim.sub', '${uid}', true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '${uid}', 'role', 'authenticated')::text, true);`;
const h3BeforeSql = `
  INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${H3U.admin2}', '${H3U.admin2}@example.invalid', '{"full_name":"[R15u] Admin 2 ${H3U.admin2}","role":"admin"}'::jsonb);
  DO $h3u$
  DECLARE v_at text; v_r jsonb; x text;
  BEGIN
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, account_number) VALUES ('${H3U.customer}', '[R15u] Invented farm ${H3U.customer}', '${H3U.customer}');
    INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status)
      VALUES ('${H3U.booking}', '${H3U.booking}', '${H3U.customer}', '${USERS.admin}', '${USERS.rep}', 'sent');
    INSERT INTO public.quote_sections (id, quote_id) VALUES ('${H3U.section}', '${H3U.booking}');
    FOREACH x IN ARRAY ARRAY['A', 'B', 'C', 'D', 'E'] LOOP
      INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path, quote_id, quote_section_id, season)
        VALUES ((ARRAY['${H3U.jobA}', '${H3U.jobB}', '${H3U.jobC}', '${H3U.jobD}', '${H3U.jobE}']::uuid[])[ascii(x) - 64], '[R15u]-' || x || '-${H3U.jobA}',
                '${H3U.customer}', current_date, 'scheduled', '${USERS.admin}', 10, 'at_completion', '${H3U.booking}', '${H3U.section}', 2026);
    END LOOP;
    INSERT INTO public.fields (id, customer_id, field_name, crop_type, total_acres)
      SELECT f, '${H3U.customer}', '[R15u] field ' || f, 'soybeans', 20 FROM unnest(ARRAY['${H3U.fieldA}', '${H3U.fieldB}', '${H3U.fieldC}', '${H3U.fieldD}', '${H3U.fieldE}']::uuid[]) f;
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES
      ('${H3U.jobA}', '${H3U.fieldA}', 5, 1), ('${H3U.jobB}', '${H3U.fieldB}', 5, 1), ('${H3U.jobC}', '${H3U.fieldC}', 5, 1), ('${H3U.jobD}', '${H3U.fieldD}', 5, 1), ('${H3U.jobE}', '${H3U.fieldE}', 5, 1);
    SET LOCAL session_replication_role = origin;
    ${['A', 'B', 'C', 'D'].map((x) => `
    ${h3As(USERS.admin)}
    SET LOCAL ROLE authenticated;
    PERFORM public.start_job('${H3U[`job${x}`]}', '${USERS.admin}', gen_random_uuid()::text);
    RESET ROLE;
    v_at := (SELECT updated_at::text FROM public.jobs WHERE id = '${H3U[`job${x}`]}');
    SET LOCAL ROLE authenticated;
    v_r := public.stage_offline_action('${H3U[`receipt${x}`]}', 'complete_job', '${H3U[`job${x}`]}', 1, now(), ${h3Work(x)}, '${H3U[`key${x}`]}', v_at::timestamptz);
    RESET ROLE;
    IF v_r->>'status' IS DISTINCT FROM 'received' THEN RAISE EXCEPTION 'H3U_SETUP: staging ${x} gave %', v_r; END IF;
    IF (SELECT request_payload->>'wind_speed' FROM public.offline_action_receipts WHERE client_action_id = '${H3U[`receipt${x}`]}') <> '5.0'
       OR (SELECT jsonb_typeof(request_payload->'wind_speed') FROM public.offline_action_receipts WHERE client_action_id = '${H3U[`receipt${x}`]}') <> 'number' THEN
      RAISE EXCEPTION 'H3U_SETUP: staging ${x} did not store its normalized copy';
    END IF;${x === 'A' || x === 'B' ? `
    ${h3As(x === 'A' ? USERS.admin : H3U.admin2)}
    SET LOCAL ROLE authenticated;
    v_r := public.complete_job('${H3U[`job${x}`]}', ${h3Work(x)} || jsonb_build_object('expected_job_updated_at', v_at), '${x === 'A' ? USERS.admin : H3U.admin2}', '${H3U[`key${x}`]}');
    RESET ROLE;
    IF v_r->'success' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'H3U_SETUP: online completion ${x} gave %', v_r; END IF;` : ''}`).join('\n')}
    ${h3As(USERS.admin)}
    SET LOCAL ROLE authenticated;
    PERFORM public.start_job('${H3U.jobE}', '${USERS.admin}', gen_random_uuid()::text);
    RESET ROLE;
    v_at := (SELECT updated_at::text FROM public.jobs WHERE id = '${H3U.jobE}');
    SET LOCAL ROLE authenticated;
    v_r := public.complete_job('${H3U.jobE}', jsonb_build_object('wind_speed', 9, 'acres_confirmed', true, 'expected_job_updated_at', v_at,
      'field_acres', jsonb_build_array(jsonb_build_object('field_id', '${H3U.fieldE}', 'acres_applied', 4))), '${USERS.admin}', '${H3U.keyE}');
    RESET ROLE;
    IF v_r->'success' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'H3U_SETUP: online completion E gave %', v_r; END IF;
  END;
  $h3u$;
  -- E, a later transaction: the receipt is staged after that completion, against the completed job's version.
  DO $h3u$
  DECLARE v_r jsonb;
  BEGIN
    ${h3As(USERS.admin)}
    SET LOCAL ROLE authenticated;
    v_r := public.stage_offline_action('${H3U.receiptE}', 'complete_job', '${H3U.jobE}', 1, now(), ${h3Work('E')}, '${H3U.keyE}',
      (SELECT updated_at FROM public.jobs WHERE id = '${H3U.jobE}'));
    RESET ROLE;
    IF v_r->>'status' IS DISTINCT FROM 'received' THEN RAISE EXCEPTION 'H3U_SETUP: staging E gave %', v_r; END IF;
  END;
  $h3u$;`;
const h3AfterSql = `
  DO $h3u$
  DECLARE v_r jsonb; v_online jsonb; v_at text;
    v_saved text := (SELECT result->>'record_number' FROM public.idempotency_keys WHERE idempotency_key = '${H3U.keyA}');
  BEGIN
    ${h3As(USERS.admin)}
    -- C: different work reaches complete_job under the pre-release receipt's key after the apply; D: the same work.
    v_at := (SELECT updated_at::text FROM public.jobs WHERE id = '${H3U.jobC}');
    SET LOCAL ROLE authenticated;
    v_online := public.complete_job('${H3U.jobC}', jsonb_build_object('wind_speed', 7, 'acres_confirmed', true, 'expected_job_updated_at', v_at,
      'field_acres', jsonb_build_array(jsonb_build_object('field_id', '${H3U.fieldC}', 'acres_applied', 3))), '${USERS.admin}', '${H3U.keyC}');
    RESET ROLE;
    IF v_online->'success' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'SMOKE_FAIL: H3U online C gave %', v_online; END IF;
    v_at := (SELECT updated_at::text FROM public.jobs WHERE id = '${H3U.jobD}');
    SET LOCAL ROLE authenticated;
    v_online := public.complete_job('${H3U.jobD}', ${h3Work('D')} || jsonb_build_object('expected_job_updated_at', v_at), '${USERS.admin}', '${H3U.keyD}');
    v_r := public.process_offline_action('${H3U.receiptA}', '${H3U.keyA}');
    IF v_r->>'status' IS DISTINCT FROM 'succeeded' OR v_saved IS NULL OR v_r->'result'->>'record_number' IS DISTINCT FROM v_saved THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a pre-release receipt whose work was completed online before the release was not its result (H3U): %', v_r;
    END IF;
    v_r := public.process_offline_action('${H3U.receiptB}', '${H3U.keyB}');
    IF v_r->>'status' = 'succeeded' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: another admin''s completion under the key became the receipt''s result (H3U): %', v_r;
    END IF;
    v_r := public.process_offline_action('${H3U.receiptC}', '${H3U.keyC}');
    IF v_r->>'status' = 'succeeded' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: different work under the key after the release became the receipt''s result (H3U): %', v_r;
    END IF;
    v_r := public.process_offline_action('${H3U.receiptE}', '${H3U.keyE}');
    IF v_r->>'status' = 'succeeded' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: different work completed under the key before staging became the receipt''s result (H3U): %', v_r;
    END IF;
    v_r := public.process_offline_action('${H3U.receiptD}', '${H3U.keyD}');
    IF v_r->>'status' IS DISTINCT FROM 'succeeded' OR v_r->'result'->>'record_number' IS DISTINCT FROM v_online->>'record_number' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a pre-release receipt completed online after the release with the same work was not its result (H3U): %', v_r;
    END IF;
    RESET ROLE;
    RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: H3U upgrade path';
  END;
  $h3u$;`;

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
  assert.match(runSmoke(only('H1e')), /SMOKE_FAIL: the edit lookup answered a caller who is not an admin \(H1e\): sales_rep/);
  assert.match(runSmoke(only('H3p')), /SMOKE_FAIL: offline processing told an applicator who lost the job something else \(H3p\): TARGET_STATE_CONFLICT/);
  assert.match(runSmoke(only('H1n')), /SMOKE_FAIL: a check with no number did not write exactly one entry \(H1n\)/);
  assert.match(runSmoke(only('H2p')), /SMOKE_FAIL: the post-lock role read let applicator save a allocate_payment receipt \(H2p\)/);
  assert.match(runSmoke(only('H2p').replace(/\('allocate_payment', v_admin, true\)[\s\S]*?\) t\(kind, uid, ok\)/, "('allocate_payment', v_admin, true)) t(kind, uid, ok)")),
    /SMOKE_FAIL: an Office user deactivated during the wait still saved a payment \(H2p\)/);
  assert.match(runSmoke(only('H3p').replace(/  RESET ROLE;\n  v_text := \(SELECT updated_at::text FROM public\.jobs WHERE id = j_ok_office\);[\s\S]*?(  -- Round 12 H3:)/, '$1')),
    /SMOKE_FAIL: offline processing told applicator something else for a batch job \(H3p\): TARGET_STATE_CONFLICT/);
  assert.match(runSmoke(only('H4r')), /SMOKE_FAIL: a receipt whose completion is saved did not return it \(H4r\): \{"status": "needs_review"/);
  assert.match(runSmoke(h4('stage assigned applicator batch')), /SMOKE_FAIL: offline staging told stage assigned applicator batch something else \(H4\): <NULL>/);
  assert.match(runSmoke(h4('stage rep not owner missing')), /SMOKE_FAIL: offline staging told stage rep not owner missing something else \(H4\): TARGET_NOT_FOUND/);
  assert.match(runSmoke(h4('complete office scheduled')), /SMOKE_FAIL: complete office scheduled told something else \(H4\): Job must be in_progress before completion\. Current status: scheduled/);
  assert.match(runSmoke(h4('complete office completed')), /SMOKE_FAIL: complete office completed told something else \(H4\): Job must be in_progress before completion\. Current status: completed/);
  assert.match(runSmoke(h4('complete assigned applicator scheduled')), /SMOKE_FAIL: complete assigned applicator scheduled told something else \(H4\): Job must be in_progress before completion\. Current status: scheduled/);
  assert.match(runSmoke(only('H4c')), /SMOKE_FAIL: a completion saved online under the staged key was not this receipt's result \(H4c\): \{"status": "needs_review"/);
  assert.match(runSmoke(only('H5d')), /SMOKE_FAIL: offline staging told the applicator missing delivery case something else \(H5d\): TARGET_NOT_FOUND/);
  assert.match(runSmoke(only('H5d').replace(/  FOR c IN SELECT \* FROM \(VALUES \('applicator missing'[\s\S]*?  END LOOP;\n/, '')),
    /SMOKE_FAIL: offline processing told a driver who lost the changed delivery something else \(H5d\): TARGET_STATE_CONFLICT/);
  assert.match(runSmoke(only('H1c')), /SMOKE_FAIL: a demoted admin got through a comparison choice save \(H1c\)/);
  assert.match(runSmoke(only('H1l')), /SMOKE_FAIL: the label correction writer did not read the admin role again \(H1l\): CHEMISTRY_EMPTY/);
  for (const kind of ['void', 'delete']) {
    assert.deepEqual(await demotedWhileWaiting(kind), { demotedDuringWait: true, saved: true }, `${kind} before`);
  }
  console.log('[rar8] BEFORE race (round 15): an admin demoted while their payment void or prepay delete waits for the receipt lock still completes it; the label writer never reads the role again (H1l)');
  assert.match(runSmoke(only('H3b')), /SMOKE_FAIL: billed customers told office missing something else \(H3b\): P0002/);
  console.log('[rar8] BEFORE smoke (round 15): an admin demoted while a Brand vs Generic choice waited still saves it (H1c); billed customers tells Office a job does not exist (H3b)');
  console.log('[rar8] BEFORE smoke (round 13b): offline staging tells an applicator TARGET_NOT_FOUND for a missing delivery; offline processing tells a driver who lost the delivery TARGET_STATE_CONFLICT once it changed (H5d)');
  console.log('[rar8] BEFORE smoke (round 13): Complete tells Office its at-completion job is scheduled or completed and the assigned applicator that it is scheduled (H4); a completion saved online under the staged key, with the phone\'s field order and decimal strings, sends the receipt to review (H4c)');
  console.log('[rar8] BEFORE smoke (round 12): a Prepay Credits check with no number gets no entry (H1n); the lookup never re-reads the role, so an applicator and a deactivated Office user pass it (H2p); offline processing tells an applicator TARGET_STATE_CONFLICT for a job turned batch (H3p); a receipt whose completion is already saved goes to needs_review (H4r); offline staging receives the assigned applicator\'s batch job and tells a rep who does not own the job TARGET_NOT_FOUND (H4)');
  console.log('[rar8] BEFORE smoke (round 11): the Prepay Credits edit lookup returns no count for a sales rep (H1e); Start tells the assigned applicator BATCH_JOB_START_FORBIDDEN (H4); offline processing tells an applicator who lost the job TARGET_STATE_CONFLICT (H3p)');
  assert.match(runSmoke(only('G1', 'G2', 'G3', 'G4')), /SMOKE_PASS_ROLLBACK/, 'G1-G4 legitimate paths work before the fix');
  console.log('[rar8] BEFORE smoke: H1 a REPEATABLE READ transaction saves a payment; H2 two identical duplicate warnings carry the same token; H2r a returned check gives a sales rep no warning; H3 a sales rep inserts a forged payment_returned entry and an admin an apply_write_off entry by hand; H3s a manual write-off writes no feed entry; H4 Start tells Office "Job not found", Complete tells an applicator "Job not found" and an unassigned applicator BATCH_JOB_COMPLETION_FORBIDDEN, offline staging tells Office TARGET_NOT_FOUND; G1 READ COMMITTED payment and Prepay Credits check, G2 Record Anyway with a fresh token, G3 admin/Office Start and G4 admin re-recording a returned check work');

  // Round 15 (18 Dec) H3: committed with the pre-release bodies, processed after the apply (below).
  psql(h3BeforeSql);
  console.log('[rar8] BEFORE (round 15, 18 Dec): five job completions staged offline with decimal strings (stored normalized); under the staged key the pre-release complete_job then saves the same work by the same admin and by another admin, and different work saved before one receipt was staged');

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
  console.log('[rar8] AFTER smoke passes: H1 REPEATABLE READ and SERIALIZABLE payment and Prepay Credits check refused RECEIPT_NEEDS_READ_COMMITTED, nothing saved; H2 identical warnings (admin and redacted rep) carry different tokens, a stale token is refused; H2r a returned check still warns a sales rep (redacted) while G4 admin re-records it; H3 every client billing entry is refused for rep, Office and admin (the four the screens wrote included), a rep still logs an ordinary entry; H3s the database writes exactly one entry, as the actor and with the screens\' text, for a manual write-off, a prepay apply by admin and by Office, a Prepay Credits check and a return credit, none for an early-pay discount, and an admin cannot insert a write-off directly; H1e the edit lookup gives an admin the unredacted count and refuses a rep or no profile (RECEIPT_NOT_AUTHORIZED), an edit into another check\'s number is refused and a fresh number saves; H3p an applicator who lost the job, and an applicator or Office whose job turned batch or is gone, get NOT_AUTHORIZED from offline processing; H1n a check with no number saves with one entry ("Prepay check (no number)"), a check record with no number, total or split count and records with no actor commit; H2p the lookup re-reads the role after the locks (each writer\'s roles; a deactivated Office user refused RECEIPT_NOT_AUTHORIZED); H5d offline staging gives an applicator and an unassigned driver NOT_AUTHORIZED for a missing delivery and for one not theirs (admin keeps TARGET_NOT_FOUND), offline processing gives a driver who lost the delivery NOT_AUTHORIZED whether or not it changed, and the assigned driver still reaches complete_delivery; H4c the lost-reply path with fields out of order and decimal strings (stage, complete online under the same key, process) returns the saved completion, a receipt in the earlier fingerprint form still replays online and at staging, and Office completes a live at-completion job in progress; H4 Complete gives Office and the assigned applicator the common refusal for a scheduled or completed job while an admin keeps the status message; H4r a receipt whose exact completion is saved returns it twice, status succeeded, while other work or an expired completion is not taken; H4 the assigned applicator gets the common refusal on a batch job; offline staging gives the assigned applicator\'s batch job and a rep who does not own the job (missing, batch, other job) NOT_AUTHORIZED; H4 Start, Complete and offline staging give Office and applicators one refusal for missing, hidden and batch jobs, admin keeps BATCH_JOB_*_FORBIDDEN and TARGET_NOT_FOUND; G1-G4 pass');
  for (const kind of ['void', 'delete']) {
    assert.deepEqual(await demotedWhileWaiting(kind), { demotedDuringWait: false, saved: true }, `${kind} after`);
  }
  assert.match(runSmoke(h3AfterSql), /SMOKE_PASS_ROLLBACK: H3U upgrade path/);
  console.log('[rar8] AFTER (round 15, 18 Dec) H3 upgrade path: a pre-release receipt whose same work the pre-release complete_job saved under its key (fingerprint of the work as sent) returns that completion; another admin\'s completion under the key, different work under the key after the release, and different work saved under the key before the receipt was staged, are not its result; the same work completed under the key after the release matches exactly. H4: a return closed at $0 reads "closed at $0: no credit issued", a credit-memo return "Credit issued" (in the AFTER smoke)');
  console.log('[rar8] AFTER race: the demotion waits until the payment void or prepay delete has committed');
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
