#!/usr/bin/env node
/**
 * Real-schema local proof for Office supplier PO view, submit and cancel permissions.
 * Builds an offline replay, applies the candidate as one migration message, and uses
 * separate authenticated Office credentials. No live database or business rows are used.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ROOT, USERS, NAME, id, claims, buildContainer, applyAsOneMessage, removeContainer,
  seedUsers, seed, attempt, asUser, scalar, psql
} from './undo-paths/harness.mjs';
import { functionContractSql } from '../../.claude/hooks/live-testdata-lib.mjs';

const ADMIN = USERS.admin;
const REP = USERS.rep;
const OFFICE = id('f3608');
const ENTITY = id('f3609');
const VENDOR = id('f3610');
const PRODUCT = id('f3611');
const MIGRATION = path.join(ROOT, 'supabase/migrations/20270429150000_office_supplier_po_actions.sql');
const REVERSE = path.join(ROOT, 'scripts/smoke/office-supplier-po-actions-reverse.sql');
let keep = process.env.CRX_PROVER_KEEP_CONTAINER === '1';

function applyCandidate() {
  const r = applyAsOneMessage(MIGRATION, { allowFailure: true });
  assert.equal(r.status, 0, `candidate migration failed:\n${r.stderr}\n${r.stdout}`);
}

function assignOffice() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'office-po@example.invalid', '{"full_name":"[PROVER] Office PO","role":"driver"}'::jsonb);`);
  const result = attempt(ADMIN, asUser(`r := public.admin_update_profile('${OFFICE}', 'office', NULL, NULL, NULL, NULL, 'office-po-role')::text; v := r;`), { commit: true });
  assert.match(result, /^ok\|/i, `admin could not assign Office: ${result}`);
  assert.equal(scalar(`SELECT role || ':' || is_active FROM public.profiles WHERE id = '${OFFICE}';`), 'office:true');
  psql(`INSERT INTO auth.users (id,email,raw_user_meta_data) VALUES ('${ENTITY}','office-po-entity@example.invalid','{"full_name":"[PROVER] Entity","role":"entity_recipient"}'::jsonb);
    UPDATE public.profiles SET role='entity_recipient', is_active=true WHERE id='${ENTITY}';`);
}

function fixture() {
  seed('office-supplier-po', `INSERT INTO public.vendors (id, name) VALUES ('${VENDOR}', '[PROVER] Office supplier') ON CONFLICT DO NOTHING;
    INSERT INTO public.products (id, product_name, sku, unit_size, product_form, inventory_unit, is_active)
      VALUES ('${PRODUCT}', '[PROVER] Office PO product', 'OFFICE-PO-3608', 'Gal', 'liquid', 'Gal', true) ON CONFLICT DO NOTHING;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_on_order, unit_size)
      VALUES ('${PRODUCT}', 'Main Warehouse', 20, 0, 'Gal') ON CONFLICT (product_id, location) DO UPDATE SET quantity_available = 20, quantity_on_order = 0;`);
}

function saveDraft(key) {
  const result = attempt(REP, asUser(`r := public.save_purchase_order(NULL,
    jsonb_build_object('po_number', '${key}', 'vendor', '${VENDOR}', 'status', 'draft'),
    jsonb_build_array(jsonb_build_object('product_id', '${PRODUCT}', 'product_name', '[PROVER] Office PO product',
      'quantity_ordered', 7, 'unit_size', 'Gal')),
    '${REP}', '${key}-save')::text; v := r;`), { commit: true });
  assert.match(result, /^ok\|/i, `rep draft setup failed: ${result}`);
  const parsed = JSON.parse(result.slice(result.indexOf('|') + 1));
  return parsed.po_id;
}

function officeCall(sql, { commit = true } = {}) {
  return attempt(OFFICE, asUser(`r := ${sql}; v := COALESCE(r::text, '<null>');`), { commit });
}

function setOfficeDeniedPages(pages, key) {
  setProfileRoleAndDeniedPages(OFFICE, 'office', pages, key);
}

function setProfileRoleAndDeniedPages(uid, role, pages, key) {
  const pageArray = pages.length ? `ARRAY[${pages.map((page) => `'${page}'`).join(', ')}]::text[]` : `ARRAY[]::text[]`;
  const result = attempt(ADMIN, asUser(`r := public.admin_update_profile('${uid}', '${role}', NULL, NULL, NULL, ${pageArray}, '${key}')::text; v := r;`), { commit: true });
  assert.match(result, /^ok\|/i, `admin could not set role/Page Access for ${uid}: ${result}`);
}

async function proveOfficeRevocationDuringPoLock({ poId, action, appName, key, actorId = OFFICE,
  revoke = () => setOfficeDeniedPages(['purchase-orders'], `${key}-revoke`),
  restore = () => setOfficeDeniedPages([], `${key}-restore`) }) {
  const args = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
  const owner = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let ownerOutput = '';
  owner.stdout.on('data', (chunk) => { ownerOutput += chunk.toString(); });
  owner.stderr.on('data', (chunk) => { ownerOutput += chunk.toString(); });
  owner.stdin.write(`BEGIN; SELECT id FROM public.purchase_orders WHERE id='${poId}' FOR UPDATE; SELECT 'PO_LOCK_HELD';\n`);
  const waitUntil = async (condition, label, timeoutMs = 10000) => {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
      if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}: ${ownerOutput}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  let waiter;
  let waiterOutput = '';
  try {
    await waitUntil(() => ownerOutput.includes('PO_LOCK_HELD'), 'PO row lock');
    const operation = action === 'submit'
      ? `public.submit_purchase_order('${poId}', '${actorId}', '${key}')`
      : `public.cancel_purchase_order('${poId}', 'delayed lock denial proof', NULL, '${key}')`;
    waiter = spawn('docker', ['exec', '-i', '-e', `PGAPPNAME=${appName}`, NAME, ...args.slice(3)], { stdio: ['pipe', 'pipe', 'pipe'] });
    waiter.stdout.on('data', (chunk) => { waiterOutput += chunk.toString(); });
    waiter.stderr.on('data', (chunk) => { waiterOutput += chunk.toString(); });
    waiter.stdin.end(`BEGIN;\n${claims(actorId)}\nSET LOCAL ROLE authenticated;\nDO $probe$ DECLARE r jsonb; BEGIN BEGIN r := ${operation}; RAISE NOTICE 'WAIT_RESULT|SUCCESS'; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'WAIT_RESULT|%|%', SQLSTATE, SQLERRM; END; END $probe$;\nRESET ROLE; COMMIT;\n`);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (scalar(`SELECT COALESCE(wait_event_type, '') FROM pg_stat_activity WHERE application_name='${appName}';`) === 'Lock') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(scalar(`SELECT COALESCE(wait_event_type, '') FROM pg_stat_activity WHERE application_name='${appName}';`),
      'Lock', `${action} call demonstrably waits for the locked PO row`);
    revoke();
    owner.stdin.end('COMMIT;\n');
    const waiterCode = await new Promise((resolve, reject) => {
      waiter.once('error', reject);
      waiter.once('close', resolve);
    });
    assert.equal(waiterCode, 0, `${action} waiter exits cleanly: ${waiterOutput}`);
    assert.match(waiterOutput, /WAIT_RESULT\|P0001\|INSUFFICIENT_ROLE/i,
      `${action} rechecks Office access after its PO lock wait: ${waiterOutput}`);
  } finally {
    if (owner.exitCode === null && !owner.stdin.writableEnded) owner.stdin.end('ROLLBACK;\n');
    if (waiter && waiter.exitCode === null && !waiter.stdin.writableEnded) waiter.stdin.end();
  }
  restore();
}

function attemptAtRepeatableRead(uid, sqlExpression, { commit = false } = {}) {
  const endTransaction = commit ? 'COMMIT;' : 'ROLLBACK;';
  const result = psql(`BEGIN ISOLATION LEVEL REPEATABLE READ;\n${claims(uid)}\nSET LOCAL ROLE authenticated;\nDO $probe$
DECLARE r jsonb;
BEGIN
  BEGIN
    r := ${sqlExpression};
    RAISE NOTICE 'RESULT|ok|%', COALESCE(r::text, '<null>');
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'RESULT|%|%', SQLSTATE, SQLERRM;
  END;
END
$probe$;\nRESET ROLE;\n${endTransaction}`, { allowFailure: true });
  assert.equal(result.status, 0, `repeatable-read probe failed to run:\n${result.stderr}\n${result.stdout}`);
  const match = /RESULT\|([^\r\n]*)/.exec(`${result.stderr}\n${result.stdout}`);
  assert.ok(match, `repeatable-read probe printed no result:\n${result.stderr}\n${result.stdout}`);
  return match[1].trim();
}

function proveReverse(po) {
  const reverse = readFileSync(REVERSE, 'utf8');
  const result = psql(`BEGIN;\n${reverse}\n${`SELECT set_config('request.jwt.claims', '{"sub":"${OFFICE}","role":"authenticated"}', true);`}
SELECT set_config('request.jwt.claim.sub', '${OFFICE}', true);
SET LOCAL ROLE authenticated;
DO $office_after_reverse$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.purchase_orders WHERE id='${po}';
  IF n<>0 THEN RAISE EXCEPTION 'PROOF_FAILED Office can still read PO after reverse'; END IF;
  BEGIN
    PERFORM public.submit_purchase_order('${po}', '${OFFICE}', 'office-3608-after-reverse');
    RAISE EXCEPTION 'PROOF_FAILED Office submit still allowed after reverse';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM='PROOF_FAILED Office submit still allowed after reverse' OR SQLERRM NOT LIKE '%INSUFFICIENT_ROLE%' THEN RAISE; END IF;
  END;
END
$office_after_reverse$;
ROLLBACK;`, { allowFailure: true });
  assert.equal(result.status, 0, `forward/reverse rollback proof failed:\n${result.stderr}\n${result.stdout}`);
}

function canonicalReverseSha256() {
  const stem = path.basename(MIGRATION, '.sql');
  const stamp = stem.slice(0, 14);
  assert.match(stamp, /^\d{14}$/, 'candidate migration has a 14 digit stamp');
  let reverse = readFileSync(REVERSE, 'utf8').replace(/\r\n/g, '\n');
  const header = `-- Roll back ${stem}.`;
  const ledger = `name='${stem}'`;
  assert.equal(reverse.split(header).length - 1, 1, 'reverse header names the exact candidate migration');
  assert.equal(reverse.split(ledger).length - 1, 1, 'reverse ledger preflight names the exact candidate migration');
  assert.equal(reverse.split(stamp).length - 1, 2, 'only the exact header and ledger references contain the candidate stamp');
  reverse = reverse.replaceAll(stamp, '00000000000000');
  return createHash('sha256').update(reverse, 'utf8').digest('hex');
}

try {
  buildContainer({ stopBefore: '20270429150000_office_supplier_po_actions.sql' });
  applyCandidate();
  assert.equal(scalar(functionContractSql(['public.caller_page_allowed(p_page text)'])),
    'public.caller_page_allowed(p_page text)|d569eee40ca56b61a98d58ba4a1a681d',
    'Office Page Access allowlist pin matches the full function definition, owner and execute contract');
  console.log(`OFFICE_PO_FUNCTION_CONTRACTS\n${psql(functionContractSql([
    'public.submit_purchase_order(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)',
    'public._section9_submit_purchase_order_serialized(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)',
    'public.cancel_purchase_order(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)',
    'public._section9_cancel_purchase_order_serialized(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)'
  ])).stdout}`);
  assert.equal(scalar(functionContractSql(['public.submit_purchase_order(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)'])),
    'public.submit_purchase_order(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)|b9ba7461f10f9674b7712e8ba5ce5523',
    'public submit allowlist contract matches migrated code');
  assert.equal(scalar(functionContractSql(['public._section9_submit_purchase_order_serialized(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)'])),
    'public._section9_submit_purchase_order_serialized(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)|e25f6689ee811eac00c2719fa092bd8f',
    'serialized submit allowlist contract matches migrated code');
  assert.equal(scalar(functionContractSql(['public.cancel_purchase_order(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)'])),
    'public.cancel_purchase_order(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)|f5e96b45d2ca553c01502eb67183f003',
    'public cancel allowlist contract matches migrated code');
  assert.equal(scalar(functionContractSql(['public._section9_cancel_purchase_order_serialized(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)'])),
    'public._section9_cancel_purchase_order_serialized(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)|84671d9db6ad352bcb5c64db73748f53',
    'serialized cancel allowlist contract matches migrated code');
  const allowlist = JSON.parse(readFileSync(path.join(ROOT, 'scripts/db-invariant-sweeps/allowlist.json'), 'utf8')).entries;
  const candidateSubmitAllowlist = allowlist.find((entry) => entry.predicate === 'actor-forgery'
    && entry.violation_key === 'submit_purchase_order(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)'
    && entry.dated === '2026-12-14');
  const candidateCancelAllowlist = allowlist.find((entry) => entry.predicate === 'actor-forgery'
    && entry.violation_key === 'cancel_purchase_order(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)'
    && entry.dated === '2026-12-14');
  assert.ok(candidateSubmitAllowlist && candidateCancelAllowlist, 'current Office candidate allowlist entries are present');
  assert.equal(candidateSubmitAllowlist.reviewed_contracts['public.submit_purchase_order(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)'],
    'b9ba7461f10f9674b7712e8ba5ce5523');
  assert.equal(candidateSubmitAllowlist.reviewed_contracts['public._section9_submit_purchase_order_serialized(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)'],
    'e25f6689ee811eac00c2719fa092bd8f');
  assert.equal(candidateCancelAllowlist.reviewed_contracts['public.cancel_purchase_order(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)'],
    'f5e96b45d2ca553c01502eb67183f003');
  assert.equal(candidateCancelAllowlist.reviewed_contracts['public._section9_cancel_purchase_order_serialized(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)'],
    '84671d9db6ad352bcb5c64db73748f53');
  const postM8RollbackSubmit = allowlist.find((entry) => entry.predicate === 'actor-forgery'
    && entry.violation_key === 'submit_purchase_order(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)'
    && entry.dated === '2026-09-12');
  const postM8RollbackCancel = allowlist.find((entry) => entry.predicate === 'actor-forgery'
    && entry.violation_key === 'cancel_purchase_order(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)'
    && entry.dated === '2026-09-12');
  assert.ok(postM8RollbackSubmit && postM8RollbackCancel, 'origin/staging pre-Office rollback entries exist');
  assert.equal(postM8RollbackSubmit.reviewed_contracts['public.submit_purchase_order(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)'],
    'f82f9fda2dafc054ee0a31bbcd78494c', 'pre-Office entry retains the exact public submit definition');
  assert.equal(postM8RollbackSubmit.reviewed_contracts['public._section9_submit_purchase_order_serialized(p_po_id uuid, p_performed_by uuid, p_idempotency_key text)'],
    '6c9c70d93fcb6372dceea45535c5d200', 'pre-Office entry pins the serialized submit definition');
  assert.equal(postM8RollbackCancel.reviewed_contracts['public.cancel_purchase_order(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)'],
    '857c474e1b3e8da4aa7927cdbb3e16e4', 'pre-Office entry retains the exact public cancel definition');
  assert.equal(postM8RollbackCancel.reviewed_contracts['public._section9_cancel_purchase_order_serialized(p_po_id uuid, p_reason text, p_performed_by uuid, p_idempotency_key text)'],
    '34987663d1aba2c5634c345b211b8d31', 'pre-Office entry pins the serialized cancel definition');
  for (const entry of [postM8RollbackSubmit, postM8RollbackCancel]) {
    assert.equal(Object.hasOwn(entry.reviewed_contracts, 'public.is_office()'), false,
      'pre-Office entry does not depend on is_office, which M8 rollback drops');
  }
  const migrationSql = readFileSync(MIGRATION, 'utf8').replace(/\r\n/g, '\n');
  const migrationHash = createHash('sha256').update(migrationSql, 'utf8').digest('hex');
  const noteBeforeApply = readFileSync(path.join(ROOT, 'docs/reference/migrations.d/20270429150000_office_supplier_po_actions.md'), 'utf8');
  const sqlPin = /canonical LF SQL sha256: `([a-f0-9]{64})`/.exec(noteBeforeApply);
  assert.ok(sqlPin, 'migration note records canonical LF SQL digest');
  assert.equal(migrationHash, sqlPin[1], 'migration note SQL digest matches exact LF migration bytes');
  assert.equal(scalar(`SELECT encode(digest(convert_to(statements[1], 'UTF8'), 'sha256'), 'hex')
    FROM supabase_migrations.schema_migrations WHERE name='20270429150000_office_supplier_po_actions';`),
    migrationHash, 'stored migration-ledger SQL digest matches exact candidate migration bytes');
  assert.equal(scalar(`SELECT (NOT proleakproof)::text FROM pg_proc WHERE oid='public.caller_page_allowed(text)'::regprocedure;`),
    'true', 'the helper is not leakproof');
  assert.equal(scalar(`SELECT COALESCE(string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
    || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text, '|' ORDER BY
    CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,a.privilege_type,a.is_grantable,a.grantor::regrole::text), '<empty>')
    FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a WHERE p.oid='public.caller_page_allowed(text)'::regprocedure;`),
    'authenticated:EXECUTE:false:postgres|postgres:EXECUTE:false:postgres',
    'Page Access helper has exactly the authenticated and owner execute ACL without grant options');
  assert.equal(scalar(`SELECT count(*)::text FROM pg_policies
    WHERE schemaname='public' AND tablename IN ('purchase_orders','purchase_order_items')
      AND regexp_replace(qual, '[[:space:]]', '', 'g') =
        '(is_admin()ORis_sales_rep()OR((SELECTis_office()ASis_office)AND(current_setting(''transaction_isolation''::text)=''readcommitted''::text)AND(SELECTcaller_page_allowed(''purchase-orders''::text)AScaller_page_allowed)))';`),
    '2', 'both Office read policies bind the Office branch to Read Committed and Purchase Orders Page Access');
  assert.equal(scalar(`SELECT count(*)::text FROM pg_proc WHERE oid IN (
      'public.submit_purchase_order(uuid,uuid,text)'::regprocedure,
      'public._section9_submit_purchase_order_serialized(uuid,uuid,text)'::regprocedure)
      AND prosrc LIKE '%OFFICE_SUBMIT_REQUIRES_READ_COMMITTED%';`),
    '2', 'both submit authorization layers enforce Office Read Committed transactions');
  assert.equal(scalar(`SELECT ((length(prosrc) - length(replace(prosrc, 'public.is_office()', '')))
    / length('public.is_office()'))::text FROM pg_proc WHERE oid = 'public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)'::regprocedure;`),
    '2', 'cancellation caches initial Office status and rechecks it after locking the PO');
  assert.equal(scalar(`SELECT count(*)::text FROM pg_proc WHERE oid IN (
      'public._section9_submit_purchase_order_serialized(uuid,uuid,text)'::regprocedure,
      'public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)'::regprocedure)
      AND prosrc LIKE '%FROM public.profiles WHERE id = v_actor FOR SHARE%';`),
    '2', 'serialized writes hold every caller profile through commit after the PO lock');
  assert.equal(scalar(`SELECT count(*)::text FROM pg_proc WHERE oid IN (
      'public.submit_purchase_order(uuid,uuid,text)'::regprocedure,
      'public.cancel_purchase_order(uuid,text,uuid,text)'::regprocedure,
      'public._section9_submit_purchase_order_serialized(uuid,uuid,text)'::regprocedure,
      'public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)'::regprocedure)
      AND prosrc LIKE '%INTO v_is_admin, v_is_sales_rep, v_is_office, v_has_purchase_orders_access%';`),
    '4', 'all public and serialized write gates classify role and Page Access in one statement snapshot');
  assert.equal(scalar(`SELECT position('IF v_is_office THEN' IN prosrc) > 0 FROM pg_proc
    WHERE oid = 'public._section9_cancel_purchase_order_serialized(uuid,text,uuid,text)'::regprocedure;`),
    't', 'Office bill refusal uses the cached Office classification');
  seedUsers();
  assignOffice();
  fixture();

  const po = saveDraft('OFFICE-3608-SUBMIT');
  const lockWaitSubmitPo = saveDraft('OFFICE-3608-LOCK-WAIT-SUBMIT');
  const onOrderBeforeLockSubmit = Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id='${PRODUCT}' AND location='Main Warehouse';`));
  const submitEventsBeforeLockWait = scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id='${lockWaitSubmitPo}';`);
  await proveOfficeRevocationDuringPoLock({ poId: lockWaitSubmitPo, action: 'submit', appName: 'office-po-lock-submit', key: 'office-3608-lock-submit' });
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${lockWaitSubmitPo}';`), 'draft', 'revoked submit remains a draft after its lock wait');
  assert.equal(Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id='${PRODUCT}' AND location='Main Warehouse';`)), onOrderBeforeLockSubmit,
    'revoked submit does not change on-order inventory');
  assert.equal(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id='${lockWaitSubmitPo}';`), submitEventsBeforeLockWait,
    'revoked submit does not create activity events');
  const lockWaitCancelPo = saveDraft('OFFICE-3608-LOCK-WAIT-CANCEL');
  submitAsRep(lockWaitCancelPo, 'office-3608-lock-cancel-submit');
  const onOrderBeforeLockCancel = Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id='${PRODUCT}' AND location='Main Warehouse';`));
  const cancelEventsBeforeLockWait = scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id='${lockWaitCancelPo}';`);
  await proveOfficeRevocationDuringPoLock({ poId: lockWaitCancelPo, action: 'cancel', appName: 'office-po-lock-cancel', key: 'office-3608-lock-cancel' });
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${lockWaitCancelPo}';`), 'submitted', 'revoked cancel leaves the submitted PO unchanged');
  assert.equal(Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id='${PRODUCT}' AND location='Main Warehouse';`)), onOrderBeforeLockCancel,
    'revoked cancel does not change on-order inventory');
  assert.equal(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id='${lockWaitCancelPo}';`), cancelEventsBeforeLockWait,
    'revoked cancel does not create activity events');
  const demotedRepSubmitPo = saveDraft('OFFICE-3608-REP-DEMOTION-SUBMIT');
  const onOrderBeforeRepDemotionSubmit = Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id='${PRODUCT}' AND location='Main Warehouse';`));
  const repSubmitEventsBefore = scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id='${demotedRepSubmitPo}';`);
  await proveOfficeRevocationDuringPoLock({ poId: demotedRepSubmitPo, action: 'submit', actorId: REP,
    appName: 'rep-to-office-lock-submit', key: 'office-3608-rep-lock-submit',
    revoke: () => setProfileRoleAndDeniedPages(REP, 'office', ['purchase-orders'], 'office-3608-rep-demote-submit'),
    restore: () => setProfileRoleAndDeniedPages(REP, 'sales_rep', [], 'office-3608-rep-restore-submit') });
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${demotedRepSubmitPo}';`), 'draft', 'Rep changed to denied Office cannot submit after waiting');
  assert.equal(Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id='${PRODUCT}' AND location='Main Warehouse';`)), onOrderBeforeRepDemotionSubmit,
    'Rep-to-denied-Office submit leaves on-order inventory unchanged');
  assert.equal(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id='${demotedRepSubmitPo}';`), repSubmitEventsBefore,
    'Rep-to-denied-Office submit creates no activity');
  const demotedRepCancelPo = saveDraft('OFFICE-3608-REP-DEMOTION-CANCEL');
  submitAsRep(demotedRepCancelPo, 'office-3608-rep-lock-cancel-submit');
  const onOrderBeforeRepDemotionCancel = Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id='${PRODUCT}' AND location='Main Warehouse';`));
  const repCancelEventsBefore = scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id='${demotedRepCancelPo}';`);
  await proveOfficeRevocationDuringPoLock({ poId: demotedRepCancelPo, action: 'cancel', actorId: REP,
    appName: 'rep-to-office-lock-cancel', key: 'office-3608-rep-lock-cancel',
    revoke: () => setProfileRoleAndDeniedPages(REP, 'office', ['purchase-orders'], 'office-3608-rep-demote-cancel'),
    restore: () => setProfileRoleAndDeniedPages(REP, 'sales_rep', [], 'office-3608-rep-restore-cancel') });
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${demotedRepCancelPo}';`), 'submitted', 'Rep changed to denied Office cannot cancel after waiting');
  assert.equal(Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id='${PRODUCT}' AND location='Main Warehouse';`)), onOrderBeforeRepDemotionCancel,
    'Rep-to-denied-Office cancel leaves on-order inventory unchanged');
  assert.equal(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id='${demotedRepCancelPo}';`), repCancelEventsBefore,
    'Rep-to-denied-Office cancel creates no activity');
  const lineCount = attempt(OFFICE, asUser(`SELECT count(*) INTO n FROM public.purchase_orders WHERE id = '${po}';
    IF n <> 1 THEN RAISE EXCEPTION 'Office cannot read PO header'; END IF;
    SELECT count(*) INTO n FROM public.purchase_order_items WHERE purchase_order_id = '${po}'; v := n::text;`));
  assert.equal(lineCount, 'ok|1', 'Office reads PO line through RLS');
  assert.equal(scalar("SELECT (NOT has_column_privilege('authenticated', 'public.purchase_order_items', 'unit_cost_cents', 'SELECT'))::text;"), 'true', 'Office role retains cost column lock');
  const costRead = attempt(OFFICE, asUser(`SELECT unit_cost_cents INTO n FROM public.purchase_order_items WHERE purchase_order_id = '${po}' LIMIT 1; v := n::text;`));
  assert.match(costRead, /permission denied|insufficient privilege/i, `Office cannot read dollar cost values: ${costRead}`);

  setOfficeDeniedPages(['purchase-orders'], 'office-3608-deny-po-page');
  assert.equal(attempt(OFFICE, asUser(`v := public.caller_page_allowed('purchase-orders')::text;`)), 'ok|false', 'the database Page Access helper sees Office PO denial');
  assert.equal(attempt(OFFICE, asUser(`SELECT count(*) INTO n FROM public.purchase_orders WHERE id='${po}'; v := n::text;`)), 'ok|0', 'denied Office profile cannot read PO headers through RLS');
  assert.equal(attempt(OFFICE, asUser(`SELECT count(*) INTO n FROM public.purchase_order_items WHERE purchase_order_id='${po}'; v := n::text;`)), 'ok|0', 'denied Office profile cannot read PO lines through RLS');
  const deniedSubmit = attempt(OFFICE, asUser(`r := public.submit_purchase_order('${po}', '${OFFICE}', 'office-3608-denied-submit')::text; v := r;`));
  assert.match(deniedSubmit, /INSUFFICIENT_ROLE/i, `Page Access denial blocks direct submit: ${deniedSubmit}`);
  const deniedCancel = attempt(OFFICE, asUser(`r := public.cancel_purchase_order('${po}', 'denied page', NULL, 'office-3608-denied-cancel')::text; v := r;`));
  assert.match(deniedCancel, /INSUFFICIENT_ROLE/i, `Page Access denial blocks direct cancel: ${deniedCancel}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${po}';`), 'draft', 'denied Office requests leave the draft unchanged');
  assert.equal(attempt(ADMIN, asUser(`SELECT count(*) INTO n FROM public.purchase_orders WHERE id='${po}'; v := n::text;`)), 'ok|1', 'admin PO access is unchanged by Office Page Access');
  const poActivitySql = `SELECT count(*) INTO n FROM public.activity_feed WHERE related_entity_type = 'purchase_order' OR event_type LIKE 'po\\_%'; v := n::text;`;
  const poActivityTotal = Number(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_type = 'purchase_order' OR event_type LIKE 'po\\_%';`));
  assert.ok(poActivityTotal > 0, 'fixture has supplier PO activity');
  assert.equal(attempt(OFFICE, asUser(poActivitySql)), 'ok|0', 'denied Office profile cannot read supplier PO activity');
  assert.equal(attempt(ADMIN, asUser(poActivitySql)), `ok|${poActivityTotal}`, 'admin PO activity is unchanged by Office Page Access');
  setOfficeDeniedPages([], 'office-3608-restore-po-page');
  assert.equal(attempt(OFFICE, asUser(`SELECT count(*) INTO n FROM public.purchase_orders WHERE id='${po}'; v := n::text;`)), 'ok|1', 'Office PO access returns when Page Access is restored');
  assert.equal(attempt(OFFICE, asUser(poActivitySql)), `ok|${poActivityTotal}`, 'Office PO activity returns when Page Access is restored');
  const poActivityExpr = `to_jsonb((SELECT count(*) FROM public.activity_feed WHERE related_entity_type = 'purchase_order' OR event_type LIKE 'po\\_%'))`;
  assert.equal(attemptAtRepeatableRead(OFFICE, poActivityExpr), 'ok|0', 'Office cannot read supplier PO activity from a Repeatable Read snapshot');
  assert.equal(attemptAtRepeatableRead(ADMIN, poActivityExpr), `ok|${poActivityTotal}`, 'admin PO activity is unchanged under Repeatable Read');
  assert.equal(scalar(`SET ROLE service_role; SELECT public._activity_row_hidden_from_caller('po_submitted', 'purchase_order')::text;`), 'false',
    'service_role can still run the activity visibility helper on supplier PO activity');
  assert.equal(scalar(`SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    AND p.prosrc ~ 'activity_feed' AND p.prosrc ~ '''po_[a-z_]+''' AND NOT (p.prosecdef AND p.proowner = 'postgres'::regrole);`), '0',
    'every function writing po_* activity is a definer owned by postgres, so the client insert policy cannot block it');
  for (const [label, uid] of [['Office', OFFICE], ['sales rep', REP], ['admin', ADMIN]]) {
    for (const event of ['po_submitted', 'po_cancelled', 'po_status_changed']) {
      const forged = attempt(uid, asUser(`INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id)
        VALUES ('${event}', 'forged', '${uid}', 'purchase_order', '${po}'); v := 'inserted';`));
      assert.match(forged, /^42501\|/, `${label} cannot write a ${event} activity line directly: ${forged}`);
    }
  }
  assert.equal(attempt(REP, asUser(`INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id)
    VALUES ('purchase_order_emailed', 'proof', '${REP}', 'purchase_order', '${po}'); v := 'inserted';`)), 'ok|inserted',
    'ordinary client PO activity (emailed, reversed) can still be written');
  assert.equal(attempt(OFFICE, asUser(`v := public.caller_page_allowed('products')::text;`)), 'ok|true', 'adding Purchase Orders preserves the existing Products Page Access key');
  assert.equal(attempt(OFFICE, asUser(`v := public.caller_page_allowed('unknown-proof-page')::text;`)), 'ok|false', 'unknown Page Access keys still fail closed');

  const nullSubmitActor = attempt(OFFICE, asUser(`r := public.submit_purchase_order('${po}', NULL, 'office-3608-null-submit-actor')::text; v := r;`));
  assert.match(nullSubmitActor, /ACTOR_MISMATCH/i, `Office must provide its own submit actor: ${nullSubmitActor}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${po}';`), 'draft', 'null submit actor leaves the draft unchanged');

  const beforeOnOrder = Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id = '${PRODUCT}' AND location = 'Main Warehouse';`));
  const submitted = officeCall(`public.submit_purchase_order('${po}', '${OFFICE}', 'office-3608-submit')`);
  assert.match(submitted, /^ok\|.*submitted/i, `Office submission failed: ${submitted}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id = '${po}';`), 'submitted');
  assert.equal(Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id = '${PRODUCT}' AND location = 'Main Warehouse';`)), beforeOnOrder + 7, 'on-order quantity increases exactly by open PO remainder');
  assert.equal(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${po}' AND event_type IN ('po_submitted','po_status_changed') AND performed_by = '${OFFICE}';`), '2', 'submit and status event belong to Office actor');

  const replay = officeCall(`public.submit_purchase_order('${po}', '${OFFICE}', 'office-3608-submit')`);
  assert.equal(replay, submitted, 'same-key retry returns saved result');
  assert.equal(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${po}' AND event_type IN ('po_submitted','po_status_changed');`), '2', 'replay does not duplicate events');

  const wrongActor = attempt(OFFICE, asUser(`r := public.submit_purchase_order('${po}', '${REP}', 'office-3608-wrong-actor'); v := r::text;`), { commit: true });
  assert.match(wrongActor, /ACTOR_MISMATCH/i, 'Office cannot submit as another user');
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id = '${po}';`), 'submitted', 'mismatched submit leaves status unchanged');
  assert.equal(Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id = '${PRODUCT}' AND location = 'Main Warehouse';`)), beforeOnOrder + 7, 'mismatched submit leaves on-order quantity unchanged');
  assert.equal(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${po}' AND event_type IN ('po_submitted','po_status_changed');`), '2', 'refusal has no duplicate activity');

  const wrongCancelActor = attempt(OFFICE, asUser(`r := public.cancel_purchase_order('${po}', 'bad actor', '${REP}', 'office-3608-wrong-cancel-actor'); v := r::text;`), { commit: true });
  assert.match(wrongCancelActor, /ACTOR_MISMATCH/i, 'Office cannot cancel as another user');
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id = '${po}';`), 'submitted', 'mismatched cancel leaves status unchanged');
  assert.equal(Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id = '${PRODUCT}' AND location = 'Main Warehouse';`)), beforeOnOrder + 7, 'mismatched cancel leaves on-order quantity unchanged');

  const cancelled = officeCall(`public.cancel_purchase_order('${po}', 'Office local proof', NULL, 'office-3608-cancel')`);
  assert.match(cancelled, /^ok\|.*cancelled/i, `Office cancellation failed: ${cancelled}`);
  const cancelRetry = officeCall(`public.cancel_purchase_order('${po}', 'Office local proof', NULL, 'office-3608-cancel')`);
  assert.equal(cancelRetry, cancelled, 'same-key cancel retry returns its saved result');
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id = '${po}';`), 'cancelled');
  assert.equal(Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id = '${PRODUCT}' AND location = 'Main Warehouse';`)), beforeOnOrder, 'cancel removes the open remainder from on-order quantity');
  assert.equal(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${po}' AND event_type = 'po_cancelled' AND performed_by = '${OFFICE}';`), '1', 'cancel event belongs to Office actor');
  assert.equal(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${po}' AND event_type = 'po_status_changed' AND performed_by = '${OFFICE}';`), '2', 'submit and cancel status events belong to Office actor');
  const recancel = officeCall(`public.cancel_purchase_order('${po}', 'Office local proof', NULL, 'office-3608-cancel-again')`);
  assert.match(recancel, /already_cancelled/i, 'a second cancel reports already cancelled');
  assert.equal(scalar(`SELECT count(*) FROM public.activity_feed WHERE related_entity_id = '${po}' AND event_type IN ('po_cancelled','po_status_changed');`), '3', 'recancel does not create more activity');

  const draftForOfficeCancel = saveDraft('OFFICE-3608-OFFICE-CANCEL-DRAFT');
  const beforeDraftCancel = Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id = '${PRODUCT}' AND location = 'Main Warehouse';`));
  const cancelledDraft = officeCall(`public.cancel_purchase_order('${draftForOfficeCancel}', 'Office draft proof', NULL, 'office-3608-cancel-draft')`);
  assert.match(cancelledDraft, /^ok\|.*cancelled/i, `Office can cancel another rep's eligible draft: ${cancelledDraft}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id = '${draftForOfficeCancel}';`), 'cancelled');
  assert.equal(Number(scalar(`SELECT quantity_on_order FROM public.inventory WHERE product_id = '${PRODUCT}' AND location = 'Main Warehouse';`)), beforeDraftCancel, 'cancelling a draft does not change on-order stock');
  const crossActorCancelReplay = attempt(REP, asUser(`r := public.cancel_purchase_order('${draftForOfficeCancel}', 'Office draft proof', '${REP}', 'office-3608-cancel-draft'); v := r::text;`));
  assert.match(crossActorCancelReplay, /IDEMPOTENCY|ACTOR_MISMATCH/i, `another actor cannot replay Office cancellation: ${crossActorCancelReplay}`);

  const repOwnedPo = saveDraft('OFFICE-3608-REP-KEY');
  const repSubmitted = attempt(REP, asUser(`r := public.submit_purchase_order('${repOwnedPo}', '${REP}', 'office-3608-rep-key'); v := r::text;`), { commit: true });
  assert.match(repSubmitted, /^ok\|.*submitted/i, `rep idempotency fixture setup failed: ${repSubmitted}`);
  const crossActorReplay = attempt(OFFICE, asUser(`r := public.submit_purchase_order('${repOwnedPo}', '${OFFICE}', 'office-3608-rep-key'); v := r::text;`));
  assert.match(crossActorReplay, /IDEMPOTENCY|ACTOR_MISMATCH/i, `Office cannot reuse another actor's retry key: ${crossActorReplay}`);

  function submitAsRep(poId, key) {
    const result = attempt(REP, asUser(`r := public.submit_purchase_order('${poId}', '${REP}', '${key}')::text; v := r;`), { commit: true });
    assert.match(result, /^ok\|.*submitted/i, `rep fixture submit failed for ${poId}: ${result}`);
  }
  function receiveFor(poId, quantity, key) {
    const itemId = scalar(`SELECT id FROM public.purchase_order_items WHERE purchase_order_id = '${poId}';`);
    const result = attempt(ADMIN, asUser(`r := public.receive_po_items(jsonb_build_array(jsonb_build_object(
      'po_item_id', '${itemId}', 'quantity', ${quantity}, 'storage_location', 'Main Warehouse', 'condition', 'good')),
      '${ADMIN}', '${key}', false)::text; v := r;`), { commit: true });
    assert.match(result, /^ok\|/i, `fixture receive failed for ${poId}: ${result}`);
  }
  function officeCancelRefusal(poId, key, pattern, label) {
    const result = attempt(OFFICE, asUser(`r := public.cancel_purchase_order('${poId}', 'refusal proof', NULL, '${key}')::text; v := r;`));
    assert.match(result, pattern, `${label}: ${result}`);
    return result;
  }

  const officeRepeatableReadPo = saveDraft('OFFICE-3608-REPEATABLE-READ-OFFICE');
  const officeRepeatableReadSubmit = attemptAtRepeatableRead(OFFICE,
    `public.submit_purchase_order('${officeRepeatableReadPo}', '${OFFICE}', 'office-3608-repeatable-read-office-submit')`);
  assert.match(officeRepeatableReadSubmit, /OFFICE_SUBMIT_REQUIRES_READ_COMMITTED/i,
    `Office submit is refused before replay or mutation in repeatable-read transactions: ${officeRepeatableReadSubmit}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${officeRepeatableReadPo}';`), 'draft',
    'repeatable-read Office submit refusal leaves the PO draft');
  const officeRepeatableReadReplay = attemptAtRepeatableRead(OFFICE,
    `public.submit_purchase_order('${po}', '${OFFICE}', 'office-3608-submit')`);
  assert.match(officeRepeatableReadReplay, /OFFICE_SUBMIT_REQUIRES_READ_COMMITTED/i,
    `Office replay is refused before the cached result in repeatable-read transactions: ${officeRepeatableReadReplay}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${po}';`), 'cancelled',
    'repeatable-read Office replay attempt leaves the prior cancelled PO unchanged');
  const officeRepeatableReadCancelReplay = attemptAtRepeatableRead(OFFICE,
    `public.cancel_purchase_order('${po}', 'Office local proof', NULL, 'office-3608-cancel')`);
  assert.match(officeRepeatableReadCancelReplay, /OFFICE_CANCEL_REQUIRES_READ_COMMITTED/i,
    `Office cancellation replay is refused before the cached result in repeatable-read transactions: ${officeRepeatableReadCancelReplay}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${po}';`), 'cancelled',
    'repeatable-read Office cancel replay attempt leaves the prior cancelled PO unchanged');
  submitAsRep(officeRepeatableReadPo, 'office-3608-repeatable-read-office-submit');
  const officeRepeatableReadCancel = attemptAtRepeatableRead(OFFICE,
    `public.cancel_purchase_order('${officeRepeatableReadPo}', 'repeatable read proof', NULL, 'office-3608-repeatable-read-office-cancel')`);
  assert.match(officeRepeatableReadCancel, /OFFICE_CANCEL_REQUIRES_READ_COMMITTED/i, 'Office cancellation is refused in repeatable-read transactions');
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${officeRepeatableReadPo}';`), 'submitted', 'repeatable-read Office refusal leaves the PO open');

  const adminRepeatableReadPo = saveDraft('OFFICE-3608-REPEATABLE-READ-ADMIN');
  submitAsRep(adminRepeatableReadPo, 'office-3608-repeatable-read-admin-submit');
  const adminRepeatableReadCancel = attemptAtRepeatableRead(ADMIN,
    `public.cancel_purchase_order('${adminRepeatableReadPo}', 'repeatable read admin proof', NULL, 'office-3608-repeatable-read-admin-cancel')`, { commit: true });
  assert.match(adminRepeatableReadCancel, /^ok\|.*cancelled/i, `admin cancel behavior remains available in repeatable read: ${adminRepeatableReadCancel}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${adminRepeatableReadPo}';`), 'cancelled', 'admin repeatable-read cancellation still succeeds');

  const adminRepeatableReadSubmitPo = saveDraft('OFFICE-3608-REPEATABLE-READ-ADMIN-SUBMIT');
  const adminRepeatableReadSubmit = attemptAtRepeatableRead(ADMIN,
    `public.submit_purchase_order('${adminRepeatableReadSubmitPo}', '${ADMIN}', 'office-3608-repeatable-read-admin-isolation-submit')`, { commit: true });
  assert.match(adminRepeatableReadSubmit, /^ok\|.*submitted/i,
    `admin submit behavior remains available in repeatable read: ${adminRepeatableReadSubmit}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${adminRepeatableReadSubmitPo}';`), 'submitted',
    'admin repeatable-read submit still succeeds');

  const repRepeatableReadPo = saveDraft('OFFICE-3608-REPEATABLE-READ-REP');
  const repRepeatableReadSubmit = attemptAtRepeatableRead(REP,
    `public.submit_purchase_order('${repRepeatableReadPo}', '${REP}', 'office-3608-repeatable-read-rep-submit')`, { commit: true });
  assert.match(repRepeatableReadSubmit, /^ok\|.*submitted/i,
    `sales rep submit behavior remains available in repeatable read: ${repRepeatableReadSubmit}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${repRepeatableReadPo}';`), 'submitted',
    'sales rep repeatable-read submit still succeeds');
  const repRepeatableReadCancel = attemptAtRepeatableRead(REP,
    `public.cancel_purchase_order('${repRepeatableReadPo}', 'repeatable read rep proof', NULL, 'office-3608-repeatable-read-rep-cancel')`, { commit: true });
  assert.match(repRepeatableReadCancel, /^ok\|.*cancelled/i,
    `sales rep cancel behavior remains available in repeatable read: ${repRepeatableReadCancel}`);
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id='${repRepeatableReadPo}';`), 'cancelled',
    'sales rep repeatable-read cancellation still succeeds');

  const officeRepeatableReadRead = attemptAtRepeatableRead(OFFICE,
    `jsonb_build_array((SELECT count(*) FROM public.purchase_orders WHERE id='${po}'),
      (SELECT count(*) FROM public.purchase_order_items WHERE purchase_order_id='${po}'))`);
  assert.equal(officeRepeatableReadRead, 'ok|[0, 0]',
    `Office row visibility is refused inside Repeatable Read: ${officeRepeatableReadRead}`);

  const missingCancel = officeCancelRefusal(id('cafe'), 'office-3608-missing', /not found/i, 'missing PO stays protected');
  assert.match(missingCancel, /purchase order not found/i);

  const billedPo = saveDraft('OFFICE-3608-BILLED-CANCEL');
  submitAsRep(billedPo, 'office-3608-billed-submit');
  seed('office-billed-cancel', `INSERT INTO public.vendor_bills
    (vendor_id, purchase_order_id, bill_number, bill_date, due_date, subtotal_cents, total_cents, status)
    VALUES ('${VENDOR}', '${billedPo}', 'OFFICE-3608-CANCEL-BILL', current_date, current_date + 30, 700, 700, 'unpaid');`);
  const officeBilledRefusal = officeCancelRefusal(billedPo, 'office-3608-billed-cancel', /PO_HAS_ACTIVE_BILLS/i, 'billed PO stays protected');
  assert.match(officeBilledRefusal, /Contact an administrator/i, 'Office receives an actionable active-bill refusal');
  assert.doesNotMatch(officeBilledRefusal, /\b\d+ active vendor bill/i, 'Office does not receive the hidden active-bill count');
  const adminBilledRefusal = attempt(ADMIN, asUser(`r := public.cancel_purchase_order('${billedPo}', 'admin refusal proof', NULL, 'office-3608-admin-billed-cancel')::text; v := r;`));
  assert.match(adminBilledRefusal, /PO_HAS_ACTIVE_BILLS: cannot cancel PO .* 1 active vendor bill/i, 'admin still receives the existing bill count');
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id = '${billedPo}';`), 'submitted');

  const receivedPo = saveDraft('OFFICE-3608-RECEIVED-CANCEL');
  submitAsRep(receivedPo, 'office-3608-received-submit');
  receiveFor(receivedPo, 1, 'office-3608-received-one');
  officeCancelRefusal(receivedPo, 'office-3608-received-cancel', /already received/i, 'part-received PO stays protected');
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id = '${receivedPo}';`), 'partially_received');

  const fullyReceivedPo = saveDraft('OFFICE-3608-FULLY-RECEIVED-CANCEL');
  submitAsRep(fullyReceivedPo, 'office-3608-fully-submit');
  receiveFor(fullyReceivedPo, 7, 'office-3608-received-all');
  officeCancelRefusal(fullyReceivedPo, 'office-3608-fully-cancel', /already received/i, 'fully received PO stays protected');
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id = '${fullyReceivedPo}';`), 'fully_received');

  const closedPo = saveDraft('OFFICE-3608-CLOSED-CANCEL');
  submitAsRep(closedPo, 'office-3608-closed-submit');
  receiveFor(closedPo, 1, 'office-3608-closed-receive');
  const closeResult = attempt(ADMIN, asUser(`r := public.close_purchase_order_short('${closedPo}',
    'supplier will not send the balance', 'office-3608-close-short')::text; v := r;`), { commit: true });
  assert.match(closeResult, /^ok\|.*closed/i, `admin closed-short fixture failed: ${closeResult}`);
  officeCancelRefusal(closedPo, 'office-3608-closed-cancel', /PO_CLOSED/i, 'closed PO stays protected');
  assert.equal(scalar(`SELECT status FROM public.purchase_orders WHERE id = '${closedPo}';`), 'closed');

  for (const [name, uid] of [['driver', USERS.driver], ['applicator', USERS.applicator], ['entity recipient', ENTITY]]) {
    const safeName = name.replaceAll(' ', '-');
    const deniedSubmit = attempt(uid, asUser(`r := public.submit_purchase_order('${po}', '${uid}', 'office-3608-${safeName}-submit'); v := r::text;`));
    assert.match(deniedSubmit, /INSUFFICIENT_ROLE/i, `${name} submit stays refused: ${deniedSubmit}`);
    const deniedCancel = attempt(uid, asUser(`r := public.cancel_purchase_order('${po}', 'role matrix proof', NULL, 'office-3608-${safeName}-cancel'); v := r::text;`));
    assert.match(deniedCancel, /INSUFFICIENT_ROLE/i, `${name} cancellation stays refused: ${deniedCancel}`);
  }
  assert.equal(scalar("SELECT (NOT has_function_privilege('anon','public.submit_purchase_order(uuid,uuid,text)','EXECUTE') AND NOT has_function_privilege('anon','public.cancel_purchase_order(uuid,text,uuid,text)','EXECUTE'))::text;"), 'true', 'anon cannot execute supplier PO mutations');

  for (const table of ['product_supplier_links', 'supplier_price_observations']) {
    assert.equal(scalar(`SELECT has_any_column_privilege('authenticated', 'public.${table}', 'SELECT')::text;`), 'false',
      `no direct read grant for ${table}`);
  }

  seed('office-related-records', `INSERT INTO public.vendor_bills
    (vendor_id, purchase_order_id, bill_number, bill_date, due_date, subtotal_cents, total_cents, status)
    VALUES ('${VENDOR}', '${repOwnedPo}', 'OFFICE-3608-BILL', current_date, current_date + 30, 700, 700, 'unpaid');
    INSERT INTO public.receiving_records (purchase_order_id, po_item_id, product_id, quantity_received, received_by)
    SELECT purchase_order_id, id, product_id, 1, '${ADMIN}' FROM public.purchase_order_items WHERE purchase_order_id = '${repOwnedPo}';`);
  for (const table of ['vendor_bills', 'receiving_records']) {
    const rows = `FROM public.${table} WHERE purchase_order_id = '${repOwnedPo}'`;
    assert.equal(scalar(`SELECT count(*) ${rows};`), '1', `missing ${table} fixture`);
    const r = attempt(OFFICE, asUser(`SELECT count(*) INTO n ${rows}; v := n::text;`));
    assert.equal(r, 'ok|0', `active Office must not see the ${table} row for a visible PO`);
  }

  for (const [name, call] of [
    ['save_purchase_order', `public.save_purchase_order(NULL, '{}'::jsonb, '[]'::jsonb, '${OFFICE}', 'office-3608-forbidden-save')`],
    ['delete_purchase_order', `public.delete_purchase_order('${po}', '${OFFICE}', 'office-3608-forbidden-delete')`],
    ['get_admin_cost_fields', `public.get_admin_cost_fields('purchase_order_items', ARRAY['${PRODUCT}'::uuid])`],
    ['receive_po_items', `public.receive_po_items('[]'::jsonb, '${OFFICE}', 'office-3608-forbidden-receive', false)`],
    ['receive_po_items_with_excess_notice', `public.receive_po_items_with_excess_notice('[]'::jsonb, '${OFFICE}', 'office-3608-forbidden-receive-notice', false)`],
    ['reverse_receiving_record', `public.reverse_receiving_record('${id('cafe')}', 'not Office', '${OFFICE}', 'office-3608-forbidden-reverse')`],
    ['close_purchase_order_short', `public.close_purchase_order_short('${po}', 'not Office', 'office-3608-forbidden-close')`],
    ['set_purchase_order_item_costs', `public.set_purchase_order_item_costs('${po}', '[]'::jsonb, 'not Office', '${OFFICE}', 'office-3608-forbidden-cost')`],
  ]) {
    const r = attempt(OFFICE, asUser(`r := ${call}; v := COALESCE(r::text, 'returned');`));
    assert.match(r, /INSUFFICIENT_ROLE|Permission denied|NOT_AUTHORIZED|Admin access required|Only admins?/i, `${name} stays unavailable to Office: ${r}`);
  }

  const inactive = attempt(ADMIN, asUser(`r := public.admin_update_profile('${OFFICE}', NULL, NULL, NULL, false, NULL, 'office-3608-disable')::text; v := r;`), { commit: true });
  assert.match(inactive, /^ok\|/i, `admin can deactivate proof Office user: ${inactive}`);
  assert.equal(scalar(`SELECT is_active::text FROM public.profiles WHERE id = '${OFFICE}';`), 'false');
  const inactiveDenied = attempt(OFFICE, asUser(`r := public.cancel_purchase_order('${po}', 'inactive proof', NULL, 'office-3608-inactive'); v := r::text;`));
  assert.match(inactiveDenied, /INSUFFICIENT_ROLE/i, `inactive Office profile is refused: ${inactiveDenied}`);
  const inactiveSubmitDenied = attempt(OFFICE, asUser(`r := public.submit_purchase_order('${po}', '${OFFICE}', 'office-3608-inactive-submit'); v := r::text;`));
  assert.match(inactiveSubmitDenied, /INSUFFICIENT_ROLE/i, `inactive Office submit is refused: ${inactiveSubmitDenied}`);

  const restoreOffice = attempt(ADMIN, asUser(`r := public.admin_update_profile('${OFFICE}', 'office', NULL, NULL, true, NULL, 'office-3608-reactivate')::text; v := r;`), { commit: true });
  assert.match(restoreOffice, /^ok\|/i, `admin restores active Office for reverse proof: ${restoreOffice}`);
  const rollbackPo = saveDraft('OFFICE-3608-ROLLBACK');
  proveReverse(rollbackPo);
  const migrationsNote = readFileSync(path.join(ROOT, 'docs/reference/migrations.d/20270429150000_office_supplier_po_actions.md'), 'utf8');
  const rollbackPin = /Rollback sha256 \(stamp normalized\): `([a-f0-9]{64})`/.exec(migrationsNote);
  assert.ok(rollbackPin, 'migration note records the canonical stamp-normalized rollback hash');
  assert.equal(canonicalReverseSha256(), rollbackPin[1],
    'rollback hash matches after normalizing only the exact, verified migration stamp references');

  console.log('OFFICE_SUPPLIER_PO_ACTIONS_PROOF_PASS');
} catch (error) {
  throw error;
} finally {
  if (!keep) removeContainer();
}
