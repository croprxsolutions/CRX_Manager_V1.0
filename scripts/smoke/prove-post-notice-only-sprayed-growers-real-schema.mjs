#!/usr/bin/env node
/**
 * Real-schema proof for 20270502220000_post_notice_only_sprayed_growers.sql (#3269, review round 6). Builds the production
 * baseline plus every later migration before the candidate in a network-disabled PostgreSQL container, then:
 *   PLAN OF 0:  why the office form refuses a job with product and no planned acres: complete_job files and takes the full
 *               typed amount whatever was sprayed, and refuses when no acres are sent; one field planned at 0 beside a
 *               planned one scales correctly.
 *   BEFORE:     the same three completed jobs (one payer; two growers, one at 0; nobody sprayed) and who is told.
 *   REFUSALS:   statement by statement, and against a changed notice body, nothing is replaced.
 *   APPLY:      as one message, the way it is applied live; a second apply is refused; grants are unchanged.
 *   REPLAY:     keys used before the apply and retried after it: B at 0 is left out, a one-payer answer is identical, and
 *               nothing is logged.
 *   CORRECTION: while the record is being corrected nobody is told; corrected to another grower, the retry says so.
 *   AFTER:      the same three jobs again, then the smoke chain (rolled back).
 *   REVERSE:    the undo script restores the earlier body and the earlier answer.
 *
 * Run: UNDO_PATHS_CONTAINER=<name> node scripts/smoke/prove-post-notice-only-sprayed-growers-real-schema.mjs   (needs Docker; never touches live)
 * Prints POST_NOTICE_SPRAYED_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyAsOneMessage, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, USERS } from './undo-paths/harness.mjs';

const CANDIDATE = '20270502220000_post_notice_only_sprayed_growers.sql';
const FILE = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const SMOKE = read(path.join(ROOT, 'scripts/smoke/smoke-post-notice-only-sprayed-growers.sql'));
const REVERSE = read(path.join(ROOT, 'scripts/smoke/post-notice-only-sprayed-growers-reverse.sql'));
const IMPL = 'public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)';
const WRAPPER = 'public.record_job_post_notifications(uuid,text,text,uuid,text)';

function applyFile(text, name, { oneTransaction = true } = {}) {
  const host = path.join(tmpdir(), `pns-${process.pid}-${name}`);
  writeFileSync(host, text, 'utf8');
  try { docker(['cp', host, `${NAME}:/tmp/pns-${name}`]); } finally { unlinkSync(host); }
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    ...(oneTransaction ? ['-1'] : []), '-f', `/tmp/pns-${name}`], { allowFailure: true });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const smoke = () => (/ERROR:\s+([^\n]*)/.exec(docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'],
  { input: SMOKE, allowFailure: true }).stderr)?.[1] ?? '(no error raised)').trim();
const bodyMd5 = () => scalar(`SELECT md5(prosrc) FROM pg_proc WHERE oid = '${IMPL}'::regprocedure;`);
const access = () => scalar(`SELECT string_agg(proname || ' ' || coalesce(proacl::text, 'default') || ' ' || proowner::regrole || ' ' || prosecdef || ' ' || proconfig::text
    || ' ' || pg_get_function_arguments(oid) || ' ' || prorettype::regtype, E' | ' ORDER BY proname)
  FROM pg_proc WHERE oid IN ('${IMPL}'::regprocedure, '${WRAPPER}'::regprocedure);`);

const A = id('c1'), B = id('c2'), FA = id('f1'), FA2 = id('f2'), FB = id('f3'), F0 = id('f4'), F02 = id('f5'), PROD = id('b1');
/** Runs `sql` as the signed-in admin through the API role. */
const asAdmin = (sql) => {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { allowFailure: true,
    input: `SELECT set_config('request.jwt.claims', '{"sub":"${USERS.admin}","role":"authenticated"}', false);
      SELECT set_config('request.jwt.claim.sub', '${USERS.admin}', false); SET ROLE authenticated; ${sql}` });
  return r.status === 0 ? r.stdout.trim().split(/\r?\n/).at(-1) : `refused: ${/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr}`;
};
let n = 0;
/** A started job with fields [[field, planned]] and, when `gallons` is given, one product line of that typed amount. */
function job(fields, gallons = 0) {
  n += 1;
  const j = id(`d${n}`);
  psql(`SET session_replication_role = replica;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path)
      VALUES ('${j}', 'PNS-${n}', '${A}', current_date, 'in_progress', '${USERS.admin}', ${fields.reduce((s, [, p]) => s + p, 0)}, 'at_completion');
    ${fields.map(([f, p], i) => `INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ('${j}', '${f}', ${p}, ${i});`).join('\n')}
    ${gallons ? `INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied)
      VALUES ('${j}', '${PROD}', ${gallons}, 'Gal', 1500, 500, 0, false);` : ''}`);
  return j;
}
function complete(j, sprayed) {
  n += 1;
  const info = sprayed ? { field_acres: sprayed.map(([field_id, acres_applied]) => ({ field_id, acres_applied })) } : {};
  return asAdmin(`SELECT public.complete_job('${j}', '${JSON.stringify(info)}'::jsonb, '${USERS.admin}', 'pns-${n}')->>'success';`);
}
/** Who is told, by farm name; or the refusal. */
function told(j) {
  n += 1;
  const answer = asAdmin(`SELECT string_agg(r->>'farm_name', ' + ' ORDER BY r->>'farm_name')
    FROM jsonb_array_elements(public.record_job_post_notifications('${j}', 'Subject', 'Message', '${USERS.admin}', 'pns-${n}')->'recipients') r;`);
  return `${answer} (${scalar(`SELECT count(*) FROM public.job_notifications WHERE job_id = '${j}';`)} logged)`;
}
/** The whole answer for a fixed key, to compare a retry with its first try. */
const answer = (j, key) => {
  const raw = asAdmin(`SELECT public.record_job_post_notifications('${j}', 'Subject', 'Message', '${USERS.admin}', '${key}');`);
  return raw.startsWith('refused') ? raw : JSON.parse(raw);
};
const noticeRows = () => scalar("SELECT count(*) || '/' || (SELECT count(*) FROM public.activity_feed WHERE event_type = 'job_post_notification_sent') FROM public.job_notifications;");
/** Filed quantity of the product and the stock taken for it. */
const filed = (j) => scalar(`SELECT 'filed ' || (ar.product_data->0->>'quantity')::numeric::float8 || ' Gal, stock ' ||
    (SELECT coalesce(sum(t.quantity), 0)::float8 FROM public.inventory_transactions t WHERE t.job_id = '${j}' AND t.transaction_type = 'job_applied')
  FROM public.application_records ar WHERE ar.source_type = 'job' AND ar.source_id = '${j}';`);

/** The three jobs in the brief, and one with 0 on every field whose fields were later taken off the job; completed through complete_job. */
function threeJobs() {
  const one = job([[FA, 60], [FA2, 40]]);
  const two = job([[FA, 60], [FB, 40]]);
  const none = job([[F0, 0], [F02, 0]]);
  assert.equal(complete(one, [[FA, 30], [FA2, 0]]), 'true');
  assert.equal(complete(two, [[FA, 30], [FB, 0]]), 'true');
  assert.equal(complete(none, [[F0, 0], [F02, 0]]), 'true');
  const removed = job([[F0, 0], [F02, 0]]);
  assert.equal(complete(removed, [[F0, 0], [F02, 0]]), 'true');
  psql(`DELETE FROM public.job_fields WHERE job_id = '${removed}';`);
  return { one: told(one), two: told(two), none: told(none), removed: told(removed) };
}

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`SET session_replication_role = replica;
    DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (unit, factor_oz, unit_type, notes) VALUES ('Gal', 128, 'liquid', '1 gallon');
    INSERT INTO public.customers (id, farm_name, email, assigned_tier, is_active) VALUES
      ('${A}', 'Farm A', 'a@example.invalid', 1, true), ('${B}', 'Farm B', 'b@example.invalid', 1, true);
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES
      ('${FA}', '${A}', 'A home', 100, true), ('${FA2}', '${A}', 'A north', 100, true), ('${FB}', '${B}', 'B home', 100, true),
      ('${F0}', '${A}', 'A unmeasured', 0, true), ('${F02}', '${B}', 'B unmeasured', 0, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES
      ('${FA}', '${A}', 100, true), ('${FA2}', '${A}', 100, true), ('${FB}', '${B}', 100, true), ('${F0}', '${A}', 100, true), ('${F02}', '${B}', 100, true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PROD}', '[PROVER] PNS chem', 'PNS-1', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 5, 15, 15, 15, 1, true);
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${PROD}', 'Main Warehouse', 'Gal', 1000, 0, 0);`);

  // Plan of 0 with product. Nothing here changes in this migration; the office form refuses the first two cases.
  const typed = [];
  for (const acres of [15, 30]) {
    const j = job([[F0, 0]], 20);
    assert.equal(complete(j, [[F0, acres]]), 'true');
    typed.push(filed(j));
    console.log(`[plan of 0] 20 Gal typed, planned 0, sprayed ${acres}: ${typed.at(-1)}`);
  }
  assert.deepEqual(typed, ['filed 20 Gal, stock 20', 'filed 20 Gal, stock 20']);
  const unsent = complete(job([[F0, 0]], 20), null);
  assert.match(unsent, /refused: NOTHING_SPRAYED/);
  console.log(`[plan of 0] no acres sent, as the office form did before: ${unsent.slice(0, 60)}...`);
  const mixed = job([[FA, 80], [F0, 0]], 80);
  assert.equal(complete(mixed, [[FA, 80], [F0, 20]]), 'true');
  assert.equal(filed(mixed), 'filed 100 Gal, stock 100');
  console.log(`[plan of 0] 80 Gal over 80 planned acres, a second field planned 0, sprayed 80 + 20: ${filed(mixed)}`);

  const accessBefore = access();
  const oldBody = bodyMd5();
  const before = threeJobs();
  console.log(`[before] one payer, one field at 0: ${before.one}\n[before] two growers, B at 0: ${before.two}\n[before] nobody sprayed: ${before.none}\n[before] nobody sprayed, fields taken off the job later: ${before.removed}`);
  assert.deepEqual(before, { one: 'Farm A (1 logged)', two: 'Farm A + Farm B (2 logged)', none: 'Farm A + Farm B (2 logged)', removed: 'Farm A (1 logged)' });
  assert.match(smoke(), /SMOKE_FAIL: two growers, the second at 0 told AB, expected A/);

  // Three keys used before the apply, as if an email then failed and the tab stayed open.
  const kept = { one: job([[FA, 60]]), two: job([[FA, 60], [FB, 40]]), none: job([[F0, 0], [F02, 0]]) };
  assert.equal(complete(kept.one, [[FA, 30]]), 'true');
  assert.equal(complete(kept.two, [[FA, 30], [FB, 0]]), 'true');
  assert.equal(complete(kept.none, [[F0, 0], [F02, 0]]), 'true');
  const first = { one: answer(kept.one, 'pns-kept-1'), two: answer(kept.two, 'pns-kept-2'), none: answer(kept.none, 'pns-kept-3') };
  assert.equal(first.two.recipients.length, 2);

  const auto = applyFile(read(FILE), 'auto.sql', { oneTransaction: false });
  assert.notEqual(auto.status, 0);
  assert.match(auto.out, /POST_NOTICE_SPRAYED_NOT_IN_TRANSACTION/);
  // The same file, expecting a body the database does not have: what a changed notice function looks like to it.
  for (const [pin, name] of [['7249113fd8b48cab67f5c42a4e0486dd', '_record_job_post_notifications'], ['b1576877acbff5e2de4d9d14843f0a43', '_job_sprayed_record_20270418']]) {
    const drift = applyFile(read(FILE).replace(pin, '0'.repeat(32)), 'drift.sql');
    assert.notEqual(drift.status, 0);
    assert.match(drift.out, new RegExp(`POST_NOTICE_SPRAYED_PREFLIGHT: not the reviewed .*public\\.${name}`));
  }
  assert.ok(read(FILE).includes('d5de2b9d8dae15d66eb634f84497141c'));
  assert.match(applyFile(read(FILE).replace('d5de2b9d8dae15d66eb634f84497141c', '0'.repeat(32)), 'post.sql').out, /POST_NOTICE_SPRAYED_POSTFLIGHT: the notice function/);
  assert.equal(bodyMd5(), oldBody);
  console.log('[refusals] statement by statement, a changed notice function or record helper, and a wrong result after the change are refused; nothing replaced');

  applyAsOneMessage(FILE);
  const newBody = bodyMd5();
  assert.notEqual(newBody, oldBody);
  const again = applyFile(read(FILE), 'again.sql');
  assert.notEqual(again.status, 0);
  assert.match(again.out, /POST_NOTICE_SPRAYED_PREFLIGHT/);
  assert.equal(access(), accessBefore, 'grants, owner, security mode, arguments and return type stay as they were');
  console.log(`[apply] applied as one message; a second apply is refused; access unchanged; body ${newBody}`);

  const rows = noticeRows();
  assert.deepEqual(answer(kept.one, 'pns-kept-1'), first.one);
  const retried = answer(kept.two, 'pns-kept-2');
  assert.deepEqual(retried, { ...first.two, recipients_with_email: 1, recipients: first.two.recipients.filter((r) => r.customer_id === A) });
  assert.match(answer(kept.none, 'pns-kept-3'), /refused: NO_RECIPIENTS: none of the growers in the first try has sprayed acres any more/);
  assert.equal(noticeRows(), rows);
  console.log(`[replay] a key used before the apply: first ${first.two.recipients.map((r) => r.farm_name).join(' + ')}, retried ${retried.recipients.map((r) => r.farm_name).join(' + ')}; one payer: identical answer; nobody sprayed: refused; nothing logged`);

  // While a correction is open nobody is told, on a first send or a retry; finished, both answer as before.
  const mark = (on) => psql(`SET session_replication_role = replica;
    UPDATE public.application_records SET being_corrected = ${on} WHERE source_type = 'job' AND source_id = '${kept.one}';`);
  mark(true);
  for (const key of ['pns-kept-1', 'pns-mark-1']) assert.match(answer(kept.one, key), /refused: APPLICATION_RECORD_BEING_CORRECTED/);
  assert.equal(noticeRows(), rows);
  mark(false);
  assert.deepEqual(answer(kept.one, 'pns-kept-1'), first.one);
  assert.equal(answer(kept.one, 'pns-mark-1').recipients.length, 1);
  console.log('[correction open] a first send and a retry are refused and log nothing; after the finish both answer');

  // The first try told A. Corrected so that only B was sprayed: the retry says so of A, and a new send reaches B.
  const swapped = job([[FA, 60], [FB, 40]]);
  assert.equal(complete(swapped, [[FA, 30], [FB, 0]]), 'true');
  assert.deepEqual(answer(swapped, 'pns-swap-1').recipients.map((r) => r.customer_id), [A]);
  psql(`SET session_replication_role = replica; UPDATE public.application_record_fields SET acres = CASE field_id WHEN '${FA}' THEN 0 ELSE 30 END
    WHERE application_record_id IN (SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id = '${swapped}');`);
  assert.match(answer(swapped, 'pns-swap-1'), /refused: NO_RECIPIENTS: none of the growers in the first try/);
  assert.deepEqual(answer(swapped, 'pns-swap-2').recipients.map((r) => r.customer_id), [B]);
  console.log('[corrected to another grower] the retry says none of the first growers qualifies; a new send tells the other one');

  const after = threeJobs();
  console.log(`[after] one payer, one field at 0: ${after.one}\n[after] two growers, B at 0: ${after.two}\n[after] nobody sprayed: ${after.none}\n[after] nobody sprayed, fields taken off the job later: ${after.removed}`);
  assert.deepEqual(after, { one: 'Farm A (1 logged)', two: 'Farm A (1 logged)',
    none: 'refused: NO_RECIPIENTS: no customer on this job had acres sprayed on its spray record. Nothing was sent. (0 logged)',
    removed: 'refused: NO_RECIPIENTS: no customer on this job had acres sprayed on its spray record. Nothing was sent. (0 logged)' });
  // An older completion record without field rows does not say who was sprayed. With rows at 0 it says nobody was.
  const older = job([[F0, 0], [F02, 0]]);
  assert.equal(complete(older, [[F0, 0], [F02, 0]]), 'true');
  psql(`SET session_replication_role = replica; UPDATE public.application_records SET sprayed_revision = NULL WHERE source_type = 'job' AND source_id = '${older}';`);
  assert.equal(told(older), after.none);
  psql(`SET session_replication_role = replica; DELETE FROM public.application_record_fields
    WHERE application_record_id IN (SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id = '${older}');`);
  const olderTold = told(older);
  assert.equal(olderTold, before.none);
  console.log(`[after] an older record without field rows, as before the change: ${olderTold}`);
  assert.equal(smoke(), 'SMOKE_PASS_ROLLBACK');
  console.log('[after] SMOKE_PASS_ROLLBACK');

  const rev = applyFile(REVERSE, 'reverse.sql');
  assert.equal(rev.status, 0, rev.out);
  assert.equal(bodyMd5(), oldBody);
  assert.equal(access(), accessBefore);
  assert.deepEqual(threeJobs(), before);
  assert.match(applyFile(REVERSE, 'reverse-again.sql').out, /REVERSE_PREFLIGHT/);
  console.log('[reverse] the earlier body and answers are back, access unchanged; a second reverse is refused');

  console.log('\nPOST_NOTICE_SPRAYED_PROOF_PASS');
} finally {
  if (process.env.KEEP_CONTAINER !== '1') removeContainer();
}
