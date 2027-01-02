#!/usr/bin/env node
/**
 * Proves 20270509110000_safe_save_inventory_operations on a disposable real-schema PostgreSQL (never production):
 * the "did my save happen?" lookup and 30-day receipts for adding stock, releasing a hold and deleting an item.
 * Covers A1-A9 of docs/plans/2026-12-22-safe-save-inventory-CONTRACT.md.
 * Run: node scripts/smoke/prove-safe-save-inventory-operations-real-schema.mjs (needs Docker)
 * Prints SAFE_SAVE_INVENTORY_PROOF_PASS at the end.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import {
  applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, id, NAME, psql, removeContainer, ROOT, scalar,
  seedUsers, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270509110000_safe_save_inventory_operations.sql';
const MIGRATION = `supabase/migrations/${CANDIDATE}`;
const REVERSE = 'scripts/smoke/safe-save-inventory-operations-reverse.sql';
const { admin: ADMIN, rep: REP, driver: GONE } = USERS;
const ADD = 'manual_inventory_add'; const RELEASE = 'release_inventory_hold'; const RETIRE = 'retire_inventory_item';
const ID_FIELD = { [ADD]: 'inventory_id', [RELEASE]: 'hold_id', [RETIRE]: 'inventory_id' };
const key = (operation, uid = ADMIN) => `${operation}:${uid}:${randomUUID()}`;
const psqlArgs = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const lf = (file) => readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');

const addSql = (product, k, { quantity = 5, location = 'Main Warehouse', by = ADMIN } = {}) =>
  `public.manual_inventory_add('${product}', '${location}', ${quantity}, 'Ea', '${by}', NULL, NULL, '${k}', 3, 2)`;
const releaseSql = (hold, k) => `public.release_inventory_hold('${hold}', '${ADMIN}', '${k}')`;
const retireSql = (item, k) => `public.retire_inventory_item('${item}', '${ADMIN}', '${k}')`;

/** One committed call as `uid` (role authenticated): parsed JSON, or `<sqlstate>|<message>`. */
function call(uid, sql) {
  const r = attempt(uid, asUser(`SELECT (${sql})::text INTO v;`), { commit: true });
  return r.startsWith('ok|') ? JSON.parse(r.slice(3)) : r;
}
const status = (uid, k) => call(uid, `public.get_request_status(${k === null ? 'NULL' : `'${k}'`})`);
const lifeHours = (k) => Number(scalar(`SELECT round(extract(epoch FROM expires_at - created_at) / 3600) FROM public.idempotency_keys WHERE idempotency_key = '${k}';`));
/** Moves a receipt `hours` into the past, as if that much time had gone by. */
const age = (k, hours) => psql(`UPDATE public.idempotency_keys SET created_at = created_at - interval '${hours} hours',
  expires_at = expires_at - interval '${hours} hours' WHERE idempotency_key = '${k}';`);
/** One receipt, bound in the same transaction as the real saves do; `role` is who inserts it. `unguarded` skips every
 *  trigger: only for the row today's guards would refuse. */
const receipt = (k, operation, { result = '{}', actor = ADMIN, expires = 'DEFAULT', unguarded = false, role = 'postgres' } = {}) => psql(`BEGIN;
  ${unguarded ? 'SET LOCAL session_replication_role = replica;' : ''}
  SELECT set_config('crx.section9_idempotency_intent', jsonb_build_object('operation', '${operation}', 'idempotency_key', '${k}',
    'actor_id', '${ADMIN}', 'fingerprint', '${'a'.repeat(64)}')::text, true);
  SET LOCAL ROLE ${role};
  INSERT INTO public.idempotency_keys (idempotency_key, operation, result, expires_at) VALUES ('${k}', '${operation}', '${result}'::jsonb, ${expires});
  RESET ROLE;
  ${unguarded ? '' : `UPDATE public.idempotency_keys SET request_actor_id = '${actor}', request_fingerprint = '${'a'.repeat(64)}' WHERE idempotency_key = '${k}';`}
  COMMIT;`);
/** Content of every table these saves or the lookup could touch. */
const everything = () => scalar(`SELECT md5(concat_ws('|',
  (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id)::text FROM public.idempotency_keys k),
  (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.request_key)::text FROM public.retired_uncertain_requests r),
  (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id)::text FROM public.inventory i),
  (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id)::text FROM public.inventory_transactions t),
  (SELECT jsonb_agg(to_jsonb(h) ORDER BY h.id)::text FROM public.inventory_holds h),
  (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id)::text FROM public.activity_feed a),
  (SELECT count(*) FROM public.blend_recipes), (SELECT count(*) FROM public.notifications)));`);
/** Every function, trigger, comment, grant and policy in public, for an exact before/after comparison. */
const catalog = () => scalar(`SELECT md5(concat_ws('|',
  (SELECT string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) || COALESCE(p.proacl::text, '') || COALESCE(obj_description(p.oid, 'pg_proc'), ''),
     ',' ORDER BY p.oid::regprocedure::text) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'),
  (SELECT string_agg(pg_get_triggerdef(t.oid), ',' ORDER BY pg_get_triggerdef(t.oid)) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal),
  (SELECT string_agg(c.relname || COALESCE(c.relacl::text, ''), ',' ORDER BY c.relname) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace),
  (SELECT string_agg(pol.polname || pol.polrelid::regclass::text, ',' ORDER BY pol.polname, pol.polrelid::regclass::text) FROM pg_policy pol)));`);

function applyFile(relativePath, flags) {
  return docker([...psqlArgs, ...flags, '-f', '-'], { input: lf(relativePath), allowFailure: true });
}
/** Runs `change` and then a file in one transaction that is thrown away: what does the file say about the change? */
const over = (change, file) => docker(psqlArgs, { allowFailure: true, input: `BEGIN;\n${change}\n${lf(file)}\nROLLBACK;` }).stderr;
const redefine = (name, from, to) => `DO $d$ DECLARE d text := pg_get_functiondef((SELECT oid FROM pg_proc
  WHERE pronamespace = 'public'::regnamespace AND proname = '${name}')); BEGIN
  IF position($f$${from}$f$ IN d) = 0 THEN RAISE EXCEPTION 'PROVER: nothing to change in ${name}'; END IF;
  EXECUTE replace(d, $f$${from}$f$, $t$${to}$t$); END $d$;`;
/** The same function with a comment in front of its body, whatever its language. */
const drift = (name) => `DO $d$ BEGIN EXECUTE (SELECT replace(pg_get_functiondef(p.oid), p.prosrc, ' /* drift */ ' || p.prosrc) FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.proname = '${name}'); END $d$;`;
const TRIGGER = 'keep_safe_save_receipt_30_days';
const retrigger = (from, to, trigger = TRIGGER) => `DO $x$ DECLARE d text := (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname = '${trigger}'); BEGIN
  EXECUTE 'DROP TRIGGER ${trigger} ON public.idempotency_keys';
  EXECUTE replace(d, $f$${from}$f$, $t$${to}$t$); END $x$;`;

let serial = 0;
/** A new whole-item product; with `stock` it already has a row, with `held` an active manual hold. */
function fixture({ stock, held } = {}) {
  serial += 1;
  const product = id(`d${serial}`); const item = id(`e${serial}`); const hold = id(`f${serial}`);
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.products (id, product_name, product_form, inventory_unit) VALUES ('${product}', '[PROVER] Safe save ${serial}', 'each', 'Ea');
    ${stock === undefined ? '' : `INSERT INTO public.inventory (id, product_id, location, quantity_available, unit_size) VALUES ('${item}', '${product}', 'Main Warehouse', ${stock}, 'Ea');`}
    ${held === undefined ? '' : `INSERT INTO public.inventory_holds (id, product_id, quantity, hold_type, created_by) VALUES ('${hold}', '${product}', ${held}, 'manual', '${ADMIN}');`}
    COMMIT;`);
  return { product, item, hold };
}
/** Everything one product owns, without ids and times. */
const owned = (product) => JSON.parse(scalar(`SELECT jsonb_build_object(
  'stock', (SELECT jsonb_agg(to_jsonb(i) - ARRAY['id','product_id','created_at','updated_at','last_updated'] ORDER BY i.location) FROM public.inventory i WHERE product_id = '${product}'),
  'history', (SELECT jsonb_agg(to_jsonb(t) - ARRAY['id','product_id','created_at','updated_at','performed_at'] ORDER BY t.created_at) FROM public.inventory_transactions t WHERE product_id = '${product}'),
  'activeHolds', (SELECT count(*) FROM public.inventory_holds WHERE product_id = '${product}' AND is_active));`));
const rowId = (product) => scalar(`SELECT id FROM public.inventory WHERE product_id = '${product}';`);

function session(name, actor) {
  const child = spawn('docker', psqlArgs, { cwd: ROOT, timeout: 35_000 });
  let stderr = '';
  child.stdout.resume();
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.on('error', (error) => { stderr += error.message; });
  child.stdin.on('error', (error) => { stderr += error.message; });
  const done = new Promise((resolve) => child.once('close', (code) => resolve({ code, stderr })));
  child.stdin.write(`SET application_name = '${name}';\nBEGIN;\nSET LOCAL statement_timeout = '30s';\n${claims(actor)}\nSET LOCAL ROLE authenticated;\n`);
  return { child, done };
}
async function waitFor(sql, message) {
  const deadline = Date.now() + 15_000;
  do {
    if (scalar(sql) === 't') return;
    await setTimeout(100);
  } while (Date.now() < deadline);
  throw new Error(message);
}
/** A real save stays open in another connection while its sender looks it up, then ends with `end`. */
async function whileSaving(operation, sql, k, end) {
  const app = `ssi-${operation.slice(0, 7)}-${end.toLowerCase()}`;
  const s = session(app, ADMIN);
  try {
    s.child.stdin.write(`SELECT ${sql}; SELECT 1 /* ${app}-ready */;\n`);
    await waitFor(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${app}'
      AND state = 'idle in transaction' AND query LIKE '%${app}-ready%');`, `${app}: the save never ran`);
    const started = Date.now();
    assert.deepEqual(status(ADMIN, k), { state: 'in_progress' });
    assert.ok(Date.now() - started < 5_000, 'the lookup must not wait for the save');
    s.child.stdin.end(`${end};\n`);
    const ended = await s.done;
    assert.equal(ended.code, 0, ended.stderr);
    return status(ADMIN, k);
  } finally {
    s.child.kill();
    await s.done;
  }
}

async function main() {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.profiles SET role = 'admin', is_active = false WHERE id = '${GONE}';
    COMMIT;
    INSERT INTO public.unit_conversions (unit, factor_oz, unit_type) SELECT 'Ea', 1, 'both'
      WHERE NOT EXISTS (SELECT 1 FROM public.unit_conversions WHERE unit = 'Ea');
    INSERT INTO public.product_form_units (product_form, unit) VALUES ('each', 'Ea') ON CONFLICT DO NOTHING;`);

  // The database before this migration: no lookup, 24 hours, and a repeat after that brings deleted stock back.
  const old = fixture(); const oldKey = key(ADD);
  assert.deepEqual(call(ADMIN, addSql(old.product, oldKey)), { success: true });
  const oldOwned = owned(old.product);
  assert.equal(lifeHours(oldKey), 24);
  assert.match(status(ADMIN, oldKey), /REQUEST_KEY_NOT_OWNED/);
  assert.equal(call(ADMIN, retireSql(rowId(old.product), key(RETIRE))).success, true);
  age(oldKey, 25);
  assert.deepEqual(call(ADMIN, addSql(old.product, oldKey)), { success: true });
  assert.equal(owned(old.product).stock.length, 1);
  console.log('[before] no lookup for these saves; the same Add 25 hours later put deleted stock back');

  // A8, first half: refuses outside a transaction, then applies the way the live apply sends it.
  const before = catalog();
  assert.match(applyFile(MIGRATION, []).stderr, /SAFE_SAVE_INVENTORY_NOT_IN_TRANSACTION/, 'outside one transaction the file refuses');
  assert.equal(catalog(), before, 'the refused run changed nothing');
  const applied = applyAsOneMessage(path.join(ROOT, MIGRATION), { allowFailure: true });
  assert.equal(applied.status, 0, applied.stderr);
  const after = catalog();
  assert.notEqual(after, before);

  // A1, A7: the three for real. The Add writes what it wrote before.
  const added = fixture(); const held = fixture({ held: 4 }); const stocked = fixture({ stock: 7 });
  const real = [
    [ADD, key(ADD), (k, n) => addSql(added.product, k, { quantity: n ?? 5 })],
    [RELEASE, key(RELEASE), (k, n) => (n ? releaseSql(old.product, k) : releaseSql(held.hold, k))],
    [RETIRE, key(RETIRE), (k, n) => (n ? retireSql(old.product, k) : retireSql(stocked.item, k))],
  ].map(([operation, k, sql]) => ({ operation, k, sql, first: call(ADMIN, sql(k)) }));
  assert.deepEqual(real[0].first, { success: true, inventory_id: rowId(added.product) });
  assert.deepEqual(real[1].first, { status: 'released', hold_id: held.hold });
  assert.deepEqual(real[2].first, { success: true, inventory_id: stocked.item, product_id: stocked.product, retired_quantity: 7 });
  for (const { operation, k, first } of real) {
    assert.deepEqual(status(ADMIN, k), { state: 'saved', operation, record_id: first[ID_FIELD[operation]] });
    assert.equal(lifeHours(k), 720, `${operation} keeps 30 days`);
  }
  assert.deepEqual(owned(added.product), oldOwned, 'the same stock row and history line as before');
  assert.deepEqual(owned(held.product), { stock: null, history: null, activeHolds: 0 });
  assert.equal(owned(stocked.product).stock, null);
  console.log('[A1] all three: saved with the record id only, 30-day receipt, the work done once');

  // A2: the same request days later, also when the added row was deleted in between.
  assert.equal(call(ADMIN, retireSql(rowId(added.product), key(RETIRE))).success, true);
  for (const hours of [25, 29 * 24 - 25]) {
    for (const { k } of real) age(k, hours);
    const untouched = everything();
    for (const { operation, k, sql, first } of real) {
      assert.deepEqual(call(ADMIN, sql(k)), first, `${operation} repeats its first answer`);
      assert.match(call(ADMIN, sql(k, 6)), /IDEMPOTENCY_INTENT_MISMATCH/, `${operation} refuses changed content`);
    }
    assert.equal(everything(), untouched, 'nothing is written');
  }
  assert.equal(owned(added.product).stock, null, 'deleted stock does not come back');
  console.log('[A2] the same request 25 hours and 29 days later: the first answer, nothing written, deleted stock stays gone');

  // A3: a hold someone already released.
  const again = key(RELEASE); const untouched = everything();
  assert.deepEqual(call(ADMIN, releaseSql(held.hold, again)), { status: 'already_released' });
  assert.deepEqual(status(ADMIN, again), { state: 'not_found' });
  assert.equal(everything(), untouched);
  console.log('[A3] an already released hold: the same reply as before, nothing written or stored');

  // A4: each save open in another connection.
  for (const end of ['ROLLBACK', 'COMMIT']) {
    const a = fixture(); const h = fixture({ held: 4 }); const r = fixture({ stock: 7 });
    for (const [operation, sql] of [[ADD, (k) => addSql(a.product, k)], [RELEASE, (k) => releaseSql(h.hold, k)], [RETIRE, (k) => retireSql(r.item, k)]]) {
      const k = key(operation);
      const start = everything();
      const answer = await whileSaving(operation, sql(k), k, end);
      if (end === 'COMMIT') assert.equal(answer.state, 'saved', operation);
      else {
        assert.deepEqual(answer, { state: 'not_found' }, operation);
        assert.equal(everything(), start, `${operation}: nothing is left of the rolled back save`);
      }
    }
  }
  console.log('[A4] while open: in_progress at once; after commit: saved; after rollback: not_found and nothing changed');

  // A5: refusals, and receipts that prove nothing.
  const good = real[0].k;
  for (const bad of [good.replace(ADMIN, REP), key('receive_po_items'), key('adjust_inventory'), key('create_inventory_hold'), key('allocate_payment'),
    `${good}:x`, ` ${good}`, `${good}\n`, `${ADD}:x`, ADD, '', null]) {
    assert.match(status(ADMIN, bad), /REQUEST_KEY_NOT_OWNED/, `must refuse ${JSON.stringify(bad)}`);
  }
  assert.match(status(REP, good), /REQUEST_KEY_NOT_OWNED/);
  assert.match(status(GONE, key(ADD, GONE)), /NOT_AUTHORIZED/);
  for (const operation of [ADD, RELEASE, RETIRE]) {
    const proof = JSON.stringify({ [ID_FIELD[operation]]: id('991') });
    const wrongField = JSON.stringify({ [ID_FIELD[operation] === 'hold_id' ? 'inventory_id' : 'hold_id']: id('991') });
    for (const [label, options] of [['no person', { result: proof, unguarded: true }], ['another person', { result: proof, actor: REP }],
      ['no id', { result: '{"success":true}' }], ['another field', { result: wrongField }], ['a bad id', { result: JSON.stringify({ [ID_FIELD[operation]]: 'x' }) }]]) {
      const k = key(operation);
      receipt(k, operation, options);
      assert.deepEqual(status(ADMIN, k), { state: 'unclear' }, `${operation}, ${label}`);
    }
    const other = key(operation);
    receipt(other, 'prover_other', { result: proof });
    assert.deepEqual(status(ADMIN, other), { state: 'unclear' }, `${operation}, another operation`);
    const retired = key(operation);
    psql(`INSERT INTO public.retired_uncertain_requests (request_key, retired_by, reason) VALUES ('${retired}', '${ADMIN}', 'not_recorded_after_wait');`);
    assert.deepEqual(status(ADMIN, retired), { state: 'retired' });
  }
  // What makes a receipt proof: one that names no person or request cannot be committed.
  for (const operation of [ADD, RELEASE, RETIRE]) {
    const k = key(operation);
    const refused = psql(`INSERT INTO public.idempotency_keys (idempotency_key, operation, result, expires_at)
      VALUES ('${k}', '${operation}', '{"success":true}', now() + interval '24 hours');`, { allowFailure: true });
    assert.match(refused.stderr, /REPLAY_RECEIPT_UNBOUND/, operation);
    assert.equal(scalar(`SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = '${k}';`), '0');
  }
  console.log('[A5] other operations, other people and malformed keys refused; receipts that prove nothing are unclear, never saved; one that names nobody is refused');

  // A6: everything else keeps its own expiry.
  // The page's other two saves are called for real: their own guards refuse a made-up receipt.
  const kept = fixture({ stock: 7 });
  const adjustKey = key('adjust_inventory'); const holdKey = key('create_inventory_hold');
  call(ADMIN, `public.adjust_inventory('${kept.item}', 1, 'Prover', '${ADMIN}', '${adjustKey}')`);
  call(ADMIN, `public.create_inventory_hold('${kept.product}', NULL, 1, 'manual', NULL, NULL, '${ADMIN}', false, NULL, '${holdKey}')`);
  for (const k of [adjustKey, holdKey]) assert.equal(lifeHours(k), 24, `${k} keeps 24 hours`);
  for (const operation of ['auto_draft_job', 'receive_po_items', 'allocate_payment', 'prover_operation']) {
    const k = key(operation);
    receipt(k, operation);
    assert.equal(lifeHours(k), 24, `${operation} keeps 24 hours`);
  }
  for (const operation of ['save_blend_recipe', 'create_delivery_with_items', ADD, RELEASE, RETIRE]) {
    const k = key(operation);
    receipt(k, operation);
    assert.equal(lifeHours(k), 720, `${operation} keeps 30 days`);
    for (const [label, expires, expected] of [['empty', 'NULL', 'null'], ['past', "now() - interval '1 hour'", 'past'], ['longer', "'infinity'", 'infinity']]) {
      const set = key(operation);
      receipt(set, operation, { expires });
      assert.equal(scalar(`SELECT CASE WHEN expires_at IS NULL THEN 'null' WHEN expires_at = 'infinity' THEN 'infinity' WHEN expires_at < now() THEN 'past' ELSE 'changed' END
        FROM public.idempotency_keys WHERE idempotency_key = '${set}';`), expected, `${operation}: ${label} expiry stays`);
    }
  }
  for (const smoke of ['smoke-safe-save-request-status.sql', 'smoke-safe-save-inventory-operations.sql']) {
    const start = everything();
    assert.match(applyFile(`scripts/smoke/${smoke}`, []).stderr, /SMOKE_PASS_ROLLBACK/, smoke);
    assert.equal(everything(), start, `${smoke} leaves nothing behind`);
  }
  console.log('[A6] five listed saves keep 30 days, others 24 hours, a deliberate expiry stays; both smoke tests pass and roll back');

  // A7: the refusals of the Add are the old ones.
  const none = fixture(); const start = everything();
  for (const [uid, sql, expected] of [
    [REP, addSql(none.product, key(ADD, REP), { by: REP }), /INSUFFICIENT_ROLE: Only active admins/],
    [GONE, addSql(none.product, key(ADD, GONE), { by: GONE }), /INSUFFICIENT_ROLE: Only active admins/],
    [ADMIN, addSql(none.product, key(ADD), { by: REP }), /ACTOR_MISMATCH/],
    [ADMIN, addSql(none.product, key(ADD), { location: 'Other Warehouse' }), /UNKNOWN_STORAGE_LOCATION/],
    [ADMIN, addSql(none.product, key(ADD), { quantity: 1.5 }), /WHOLE_ITEMS_ONLY/],
    [ADMIN, addSql(old.product, key(ADD)), /already exists for this product at this location/],
  ]) assert.match(call(uid, sql), expected);
  assert.equal(everything(), start, 'a refused Add writes nothing');
  console.log('[A7] the Add writes the same row and history line, and refuses the same things, writing nothing');

  // A9: service_role may insert receipts, and a trigger condition runs as whoever inserts.
  for (const operation of [ADD, 'prover_operation']) {
    const k = key(operation);
    receipt(k, operation, { role: 'service_role' });
    assert.equal(lifeHours(k), operation === ADD ? 720 : 24);
  }
  assert.equal(scalar(`SELECT string_agg(r, ',') FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
    WHERE has_function_privilege(r, 'public._safe_save_id_field(text)', 'EXECUTE');`), 'service_role');
  assert.equal(scalar(`SELECT string_agg(r, ',') FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
    WHERE has_function_privilege(r, 'public.get_request_status(text)', 'EXECUTE');`), 'authenticated');
  console.log('[A9] a service_role receipt commits, listed or not; no app role can run the list');

  // A8, second half: refuses twice, reverses to the exact catalog, applies again; refuses over anything changed.
  assert.match(applyFile(MIGRATION, ['-1']).stderr, /already applied/);
  assert.match(applyFile(REVERSE, []).stderr, /run this file as one transaction/);
  assert.equal(catalog(), after, 'the refused runs changed nothing');
  assert.match(over(redefine('_safe_save_id_field', "WHEN 'retire_inventory_item'", "WHEN 'receive_po_items' THEN 'x' WHEN 'retire_inventory_item'"), REVERSE),
    /a later migration changed _safe_save_id_field/);
  for (const name of ['get_request_status', '_keep_safe_save_receipt_30_days', '_manual_inventory_add_replay_impl_20261015']) {
    assert.ok(over(redefine(name, 'BEGIN', 'BEGIN /* drift */'), REVERSE).includes(`a later migration changed ${name}`), name);
  }
  assert.match(over(retrigger('IS NOT NULL', "IS NOT NULL AND new.operation <> 'x'"), REVERSE), /a later migration changed the trigger/);
  assert.match(applyFile('scripts/smoke/safe-save-request-status-reverse.sql', ['-1']).stderr, /undo that one first/, 'the trial cannot be undone under this');
  assert.match(over('GRANT EXECUTE ON FUNCTION public.get_request_status(text) TO service_role;', REVERSE), /the wrong people can run: public\.get_request_status/);
  const reversed = applyFile(REVERSE, ['-1']);
  assert.equal(reversed.status, 0, reversed.stderr);
  assert.equal(catalog(), before, 'the reverse restores the exact catalog');
  assert.equal(lifeHours(good), 720, 'a stored receipt keeps its date');
  assert.match(applyFile(REVERSE, ['-1']).stderr, /already rolled back/);
  const pinned = [...lf(MIGRATION).matchAll(/^ {6}\('(\w+)', '[0-9a-f]{32}'\)/gm)].map((m) => m[1]);
  assert.equal(pinned.length, 18);
  for (const name of pinned) {
    assert.ok(over(drift(name), MIGRATION).includes(`re-check: ${name}`), name);
  }
  assert.match(over(retrigger('ARRAY[', "ARRAY['allocate_payment'::text, "), MIGRATION), /receipt trigger is not the one/);
  assert.match(over(retrigger('_keep_safe_save_receipt_30_days()', '_guard_idempotency_key_insert()'), MIGRATION), /receipt trigger is not the one/, 'same name and condition, another function');
  for (const operation of [ADD, RELEASE, RETIRE]) {
    assert.match(over(retrigger(`'${operation}'::text, `, '', 'require_bound_replay_receipt_20261015'), MIGRATION), /names no person or request/, operation);
  }
  assert.match(over('ALTER TABLE public.idempotency_keys DISABLE TRIGGER guard_idempotency_key_insert;', MIGRATION), /check on new receipts is missing, off or changed/);
  assert.match(over(`GRANT EXECUTE ON FUNCTION public.release_inventory_hold(uuid, uuid, text) TO anon;`, MIGRATION), /POSTFLIGHT: not as written: public\.release_inventory_hold/);
  assert.equal(catalog(), before);
  const forward = applyFile(MIGRATION, ['-1']);
  assert.equal(forward.status, 0, forward.stderr);
  assert.equal(catalog(), after, 'forward again gives the same catalog');
  console.log('[A8] refuses outside a transaction, twice, and over any of 18 functions, a changed or disabled trigger, or a wrong grant; the reverse refuses over its own four, the trigger and a wrong grant, restores the catalog; applies again');
  console.log('SAFE_SAVE_INVENTORY_PROOF_PASS');
}

try {
  await main();
} finally {
  removeContainer();
}
