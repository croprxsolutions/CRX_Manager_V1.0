#!/usr/bin/env node
/**
 * Real-schema proof for 20270417140000_crew_customer_addresses.sql (contract: docs/plans/2026-12-06-crew-customer-addresses-CONTRACT.md §4).
 * Builds a network-disabled Postgres from the migrations up to (not including) the candidate, seeds the crew read-path
 * fixture (applicators A and D, driver K, admin, rep) plus an office user, a second driver K2 and a deactivated driver KX,
 * then addresses and deliveries:
 *   C1 -> K, scheduled today        A1 -> K, completed 20 days ago     E1 -> K, scheduled 10 days ago (overdue)
 *   B1 -> K2, scheduled             P1 -> unassigned delivery          P2 -> no delivery
 *   X1 -> KX (deactivated driver)   E1 also -> K2, scheduled (a site on two drivers' deliveries)
 *   Z1 -> K, soft-deleted delivery
 * and compares, per user, every address row (full JSON payload) read before and after.
 *
 * Expected: before, every active user reads all eight; after, admin, office and rep read all seven unchanged, K reads
 * exactly A1, C1, E1 (same payloads), K2 reads B1, E1, applicators read none, KX and anon read none before and after;
 * FieldStop's and DeliveryDetail's exact reads return the same row for K; reassigning a delivery moves its address;
 * the write rules are unchanged; autocommit, an unknown or changed read rule and re-apply are refused; the rollback in
 * the migration header returns every read to before.
 *
 * Run: node scripts/smoke/prove-crew-customer-addresses-real-schema.mjs   (needs Docker; never touches live)
 * Reuse a container built up to (not including) the candidate: UNDO_PATHS_CONTAINER=<name> CREW_ADDRESSES_PROOF_REUSE=1
 * Prints CREW_CUSTOMER_ADDRESSES_PROOF_PASS on success.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { A, D, K, seed } from './prove-applicator-crew-read-path-real-schema.mjs';
import { attempt, buildContainer, docker, id, NAME, psql, removeContainer, ROOT, scalar, signIn, USERS } from './undo-paths/harness.mjs';

const reuse = process.env.CREW_ADDRESSES_PROOF_REUSE === '1';
const OFFICE = id('0f1');
const K2 = id('d2');
const KX = id('d3');
const ACTORS = { A, D, K, K2, KX, admin: USERS.admin, rep: USERS.rep, office: OFFICE };

const CANDIDATE = '20270417140000_crew_customer_addresses.sql';
const candidate = readFileSync(path.join(ROOT, 'supabase', 'migrations', CANDIDATE), 'utf8').replaceAll('\r\n', '\n');
const ROLLBACK = 'ALTER POLICY addresses_select ON public.customer_addresses USING ((SELECT public.is_active_profile()));';
const run = (sql, flags) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags],
  { input: sql, allowFailure: true });

const KEYS = ['A1', 'B1', 'C1', 'E1', 'P1', 'P2', 'X1', 'Z1'];
const ADDR = (k) => `md5('cca-addr-${k}')::uuid`;
const DEL = (k) => `md5('cca-del-${k}')::uuid`;
const ids = `ARRAY[${KEYS.map(ADDR).join(', ')}]`;
const letter = `(SELECT k FROM unnest(array[${KEYS.map((k) => `'${k}'`).join(',')}]) k WHERE md5('cca-addr-'||k)::uuid = ca.id)`;
// Every row as the full JSON the caller receives, so a changed payload shows, not only a changed row set.
const PAYLOAD = `(SELECT coalesce(jsonb_agg(${letter} || ' ' || to_jsonb(ca)::text ORDER BY ${letter}), '[]'::jsonb)::text
  FROM public.customer_addresses ca WHERE ca.id = ANY(${ids}))`;
const LETTERS = `(SELECT coalesce(string_agg(${letter}, ',' ORDER BY ${letter}), '') FROM public.customer_addresses ca WHERE ca.id = ANY(${ids}))`;
// FieldStop.readStopAddress and DeliveryDetail's load, as the screens send them.
const FIELD_STOP = (k) => `(SELECT to_jsonb(s)::text FROM (SELECT address_line, city, state, zip, latitude, longitude
  FROM public.customer_addresses WHERE id = ${ADDR(k)}) s)`;
const DETAIL = (k) => `(SELECT to_jsonb(s)::text FROM (SELECT * FROM public.customer_addresses WHERE id = ${ADDR(k)}) s)`;
const READS = { addresses: PAYLOAD, stop_C1: FIELD_STOP('C1'), stop_E1: FIELD_STOP('E1'), detail_A1: DETAIL('A1'), detail_B1: DETAIL('B1') };

function snapshot(uid) {
  const body = [
    "r := '{}'::jsonb;",
    ...Object.entries(READS).map(([k, q]) => `BEGIN SET LOCAL ROLE authenticated; SELECT ${q} INTO t; RESET ROLE;
      EXCEPTION WHEN OTHERS THEN t := 'ERROR ' || SQLERRM; END; r := r || jsonb_build_object('${k}', coalesce(t, '<none>'));`),
    'v := r::text;',
  ].join('\n');
  const out = attempt(uid, body);
  assert.ok(out.startsWith('ok|'), `snapshot failed: ${out}`);
  return JSON.parse(out.slice(3));
}
// Signed-out callers: the result text (a refusal or a row count), compared before and after.
const anonRead = () => {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t'],
    { input: 'BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.customer_addresses; ROLLBACK;', allowFailure: true });
  return (r.stdout.trim() || r.stderr.split(/\r?\n/)[0]).trim();
};
const all = () => Object.fromEntries(Object.entries(ACTORS).map(([who, uid]) => [who, snapshot(uid)]));
const letters = (value) => JSON.parse(value).map((row) => row.split(' ')[0]);
const policyHash = (cmds) => scalar(`SELECT md5(string_agg(policyname||'|'||permissive||'|'||cmd||'|'||roles::text||'|'||coalesce(qual,'')||'|'||coalesce(with_check,''), E'\\n'
  ORDER BY policyname COLLATE "C")) || '|' || count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customer_addresses' AND cmd IN (${cmds});`);
const ALL_CMDS = "'SELECT','INSERT','UPDATE','DELETE','ALL'";
const WRITE_CMDS = "'INSERT','UPDATE','DELETE'";

try {
  if (!reuse) buildContainer({ stopBefore: CANDIDATE });
  seed();
  if (scalar(`SELECT count(*) FROM public.customer_addresses WHERE id = ${ADDR('A1')};`) === '0') {
    psql(`BEGIN;
      INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
        ('${OFFICE}', 'cca-office@example.invalid', '{"full_name":"[CCA] Office","role":"office"}'::jsonb),
        ('${K2}', 'cca-k2@example.invalid', '{"full_name":"[CCA] Driver 2","role":"driver"}'::jsonb),
        ('${KX}', 'cca-kx@example.invalid', '{"full_name":"[CCA] Former driver","role":"driver"}'::jsonb) ON CONFLICT DO NOTHING;
      -- Fixtures only: replica skips the profile role lock, foreign keys (order ids) and delivery triggers.
      SET LOCAL session_replication_role = replica;
      INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES
        ('${OFFICE}', 'cca-office@example.invalid', '[CCA] Office', 'office', true),
        ('${K2}', 'cca-k2@example.invalid', '[CCA] Driver 2', 'driver', true),
        ('${KX}', 'cca-kx@example.invalid', '[CCA] Former driver', 'driver', false)
        ON CONFLICT (id) DO UPDATE SET role = excluded.role, is_active = excluded.is_active;
      INSERT INTO public.customer_addresses (id, customer_id, label, address_line, city, state, zip, delivery_notes, latitude, longitude)
        SELECT md5('cca-addr-'||k)::uuid, md5('crp-cust-'||left(k, 1))::uuid, '[CCA] '||k, k||' Field Rd', 'Oblong', 'IL', '62449',
               'gate code '||k, 39.0012, -87.9083
          FROM unnest(array[${KEYS.map((k) => `'${k}'`).join(',')}]) k;
      UPDATE public.customer_addresses SET customer_id = md5('crp-cust-C')::uuid WHERE id = ${ADDR('X1')};
      UPDATE public.customer_addresses SET customer_id = md5('crp-cust-P')::uuid WHERE id = ${ADDR('Z1')};
      INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, created_by, delivery_address_id, assigned_driver, status, scheduled_date)
        VALUES
        (${DEL('C1')}, 'CCA-C1', md5('cca-ord')::uuid, md5('crp-cust-C')::uuid, '${USERS.admin}', ${ADDR('C1')}, '${K}', 'scheduled', current_date),
        (${DEL('A1')}, 'CCA-A1', md5('cca-ord')::uuid, md5('crp-cust-A')::uuid, '${USERS.admin}', ${ADDR('A1')}, '${K}', 'completed', current_date - 20),
        (${DEL('E1')}, 'CCA-E1', md5('cca-ord')::uuid, md5('crp-cust-E')::uuid, '${USERS.admin}', ${ADDR('E1')}, '${K}', 'scheduled', current_date - 10),
        (${DEL('B1')}, 'CCA-B1', md5('cca-ord')::uuid, md5('crp-cust-B')::uuid, '${USERS.admin}', ${ADDR('B1')}, '${K2}', 'scheduled', current_date),
        (${DEL('P1')}, 'CCA-P1', md5('cca-ord')::uuid, md5('crp-cust-P')::uuid, '${USERS.admin}', ${ADDR('P1')}, NULL, 'scheduled', current_date),
        (${DEL('S')}, 'CCA-S', md5('cca-ord')::uuid, md5('crp-cust-E')::uuid, '${USERS.admin}', ${ADDR('E1')}, '${K2}', 'scheduled', current_date),
        (${DEL('Z1')}, 'CCA-Z1', md5('cca-ord')::uuid, md5('crp-cust-P')::uuid, '${USERS.admin}', ${ADDR('Z1')}, '${K}', 'scheduled', current_date),
        (${DEL('X1')}, 'CCA-X1', md5('cca-ord')::uuid, md5('crp-cust-C')::uuid, '${USERS.admin}', ${ADDR('X1')}, '${KX}', 'scheduled', current_date);
      UPDATE public.deliveries SET deleted_at = now() WHERE id = ${DEL('Z1')};
      COMMIT;`);
  }

  const hashBefore = policyHash(ALL_CMDS);
  const writeHashBefore = policyHash(WRITE_CMDS);
  const before = all();
  const anonBefore = anonRead();
  assert.ok(anonBefore === '0' || /permission denied/.test(anonBefore), `anon reads no address before: ${anonBefore}`);
  console.log('BEFORE', JSON.stringify(before, null, 1));
  // The leak today: every active account, applicators included, reads every address.
  for (const who of ['A', 'D', 'K', 'K2', 'admin', 'rep', 'office']) assert.deepEqual(letters(before[who].addresses), KEYS, `${who} reads every address today`);
  assert.equal(before.KX.addresses, '[]', 'a deactivated account reads nothing today');
  assert.equal(scalar(`SELECT count(*) FROM public.deliveries WHERE id = ${DEL('Z1')} AND deleted_at IS NOT NULL;`), '1', 'Z1 delivery is soft-deleted');
  assert.match(before.K.addresses, /gate code P2/);

  const auto = run(candidate, []);
  assert.notEqual(auto.status, 0, 'an autocommit run must fail');
  assert.match(auto.stderr, /PREFLIGHT_FAIL: run this file as one transaction/);
  const extraRule = run(`BEGIN;\nCREATE POLICY probe_extra ON public.customer_addresses FOR SELECT TO authenticated USING (false);\n${candidate}\nROLLBACK;`, []);
  assert.match(extraRule.stderr, /PREFLIGHT_FAIL: customer_addresses has a read rule this file does not know/);
  const changedRule = run(`BEGIN;\nALTER POLICY addresses_select ON public.customer_addresses USING (true);\n${candidate}\nROLLBACK;`, []);
  assert.match(changedRule.stderr, /PREFLIGHT_FAIL: addresses_select is not the 20260727174657 rule/);
  const rlsOff = run(`BEGIN;\nALTER TABLE public.customer_addresses DISABLE ROW LEVEL SECURITY;\n${candidate}\nROLLBACK;`, []);
  assert.match(rlsOff.stderr, /PREFLIGHT_FAIL: customer_addresses must have row level security on/);
  assert.equal(policyHash(ALL_CMDS), hashBefore, 'refusals leave the rules unchanged');
  console.log('REFUSALS: autocommit, unknown read rule, changed read rule and RLS off are refused; rules unchanged');

  const applied = run(candidate, ['-1']);
  assert.equal(applied.status, 0, `apply failed:\n${applied.stdout}\n${applied.stderr}`);
  assert.match(applied.stderr, /POSTFLIGHT_OK/);
  console.log('APPLY: POSTFLIGHT_OK');

  const after = all();
  console.log('AFTER', JSON.stringify(after, null, 1));
  for (const who of ['admin', 'rep', 'office']) assert.deepEqual(after[who], before[who], `${who}: every read unchanged`);
  assert.deepEqual(letters(after.K.addresses), ['A1', 'C1', 'E1'], 'K: only the addresses of deliveries assigned to K (completed and overdue included; soft-deleted Z1 not)');
  for (const row of JSON.parse(after.K.addresses)) assert.ok(JSON.parse(before.K.addresses).includes(row), 'K: same payload as before');
  for (const k of ['stop_C1', 'stop_E1', 'detail_A1']) {
    assert.notEqual(after.K[k], '<none>', `K: ${k} still returns the stop address`);
    assert.equal(after.K[k], before.K[k], `K: ${k} payload unchanged`);
  }
  assert.equal(after.K.detail_B1, '<none>', "K: another driver's stop is not readable");
  assert.deepEqual(letters(after.K2.addresses), ['B1', 'E1'], 'K2: B1 and the shared site E1');
  for (const who of ['A', 'D', 'KX']) assert.equal(after[who].addresses, '[]', `${who}: no addresses`);
  console.log('DRIVERS: K reads A1, C1, E1 (completed and overdue stops kept, same payloads); K2 reads B1, E1 (shared site); unassigned, undelivered and soft-deleted-delivery addresses hidden');
  console.log('OTHERS: applicators and a deactivated driver read none; admin, office and rep unchanged');

  const anonAfter = anonRead();
  assert.equal(anonAfter, anonBefore, 'anon: same result as before');
  console.log(`ANON: ${anonAfter} (same as before)`);

  // Reassigning C1's delivery from K to K2 moves the address with it.
  const assign = (driver) => psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.deliveries SET assigned_driver = '${driver}' WHERE id = ${DEL('C1')}; COMMIT;`, { user: 'supabase_admin' });
  assign(K2);
  const moved = attempt(K, `SET LOCAL ROLE authenticated; SELECT ${LETTERS} INTO t; RESET ROLE;
    ${signIn(K2)}
    SET LOCAL ROLE authenticated; SELECT ${LETTERS} INTO t2; RESET ROLE;
    v := t || ' / ' || t2;`);
  assign(K);
  assert.equal(moved, 'ok|A1,E1 / B1,C1,E1');
  console.log('REASSIGN: moving a delivery from K to K2 moves its address (K: A1,E1; K2: B1,C1,E1)');

  assert.equal(policyHash(WRITE_CMDS), writeHashBefore, 'write rules unchanged');
  const again = run(candidate, ['-1']);
  assert.match(again.stderr, /PREFLIGHT_FAIL: addresses_select is not the 20260727174657 rule \(already applied\?\)/);
  console.log('WRITES: insert, update and delete rules unchanged; RE-APPLY refused');

  const reverse = run(ROLLBACK, ['-1']);
  assert.equal(reverse.status, 0, `rollback failed:\n${reverse.stderr}`);
  assert.equal(policyHash(ALL_CMDS), hashBefore, 'rollback restores the exact rule');
  assert.deepEqual(all(), before, 'rollback returns every read to before');
  console.log('ROLLBACK: the rule and every read are back to before');
  console.log('\nCREW_CUSTOMER_ADDRESSES_PROOF_PASS');
} finally {
  if (!reuse) removeContainer();
}
