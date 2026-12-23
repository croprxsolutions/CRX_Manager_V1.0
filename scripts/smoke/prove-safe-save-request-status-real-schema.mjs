#!/usr/bin/env node
/**
 * Proves 20270502130000_safe_save_request_status on a disposable real-schema PostgreSQL (never production):
 * the read-only "did my save happen?" lookup, and 30-day receipts for the two safe-save trial operations.
 * Covers A1-A8 of docs/plans/2026-12-22-safe-save-trial-CONTRACT.md.
 * Run: node scripts/smoke/prove-safe-save-request-status-real-schema.mjs (needs Docker)
 * Prints SAFE_SAVE_REQUEST_STATUS_PROOF_PASS at the end.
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

const CANDIDATE = '20270502130000_safe_save_request_status.sql';
const MIGRATION = `supabase/migrations/${CANDIDATE}`;
const REVERSE = 'scripts/smoke/safe-save-request-status-reverse.sql';
const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;
const OFFICE = id('a5'); const GONE = id('a6');
const CUST = id('3c1'); const PROD = id('3d1'); const ORDER = id('3e1'); const LINE = id('3f1');
const key = (operation, uid) => `${operation}:${uid}:${randomUUID()}`;
const psqlArgs = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];

const recipeSql = (name, k, recipeId = null) => `public.save_blend_recipe(${recipeId ? `'${recipeId}'` : 'NULL'}, '${name}', 'generic',
  jsonb_build_array(jsonb_build_object('product_id', '${PROD}', 'product_name', '[PROVER] Product', 'quantity', 2, 'unit', 'Gal',
    'rate_per_acre', 1, 'price_per_unit_cents', 1000)), p_idempotency_key => '${k}')`;
const deliverySql = (k, qty = 2) => `public.create_delivery_with_items('${ORDER}', '${CUST}', CURRENT_DATE,
  jsonb_build_array(jsonb_build_object('order_item_id', '${LINE}', 'product_id', '${PROD}', 'quantity', ${qty}, 'unit_size', 'Gal')),
  p_idempotency_key => '${k}')`;

/** One committed call as `uid` (role authenticated): parsed JSON, or `<sqlstate>|<message>`. */
function call(uid, sql) {
  const r = attempt(uid, asUser(`SELECT (${sql})::text INTO v;`), { commit: true });
  return r.startsWith('ok|') ? JSON.parse(r.slice(3)) : r;
}
const status = (uid, k) => call(uid, `public.get_request_status(${k === null ? 'NULL' : `'${k}'`})`);
const recipes = (name) => Number(scalar(`SELECT count(*) FROM public.blend_recipes WHERE name = '${name}';`));
const deliveries = () => Number(scalar(`SELECT count(*) FROM public.deliveries WHERE order_id = '${ORDER}';`));
const lifeHours = (k) => Number(scalar(`SELECT round(extract(epoch FROM expires_at - created_at) / 3600) FROM public.idempotency_keys WHERE idempotency_key = '${k}';`));
/** Moves a receipt `hours` into the past, as if that much time had gone by. */
const age = (k, hours) => psql(`UPDATE public.idempotency_keys SET created_at = created_at - interval '${hours} hours',
  expires_at = expires_at - interval '${hours} hours' WHERE idempotency_key = '${k}';`);
/** One receipt, bound in the same transaction as the real saves do. `unguarded` skips every trigger: only for the
 *  row today's guards would refuse. The setting is what receiving's own guard asks for. */
const receipt = (k, operation, { result = '{}', actor = REP, expires = "now() + interval '24 hours'", unguarded = false } = {}) => psql(`BEGIN;
  ${unguarded ? 'SET LOCAL session_replication_role = replica;' : ''}
  SELECT set_config('crx.section9_idempotency_intent', jsonb_build_object('operation', '${operation}', 'idempotency_key', '${k}',
    'actor_id', '${REP}', 'fingerprint', '${'a'.repeat(64)}')::text, true);
  INSERT INTO public.idempotency_keys (idempotency_key, operation, result, expires_at) VALUES ('${k}', '${operation}', '${result}'::jsonb, ${expires});
  ${unguarded ? '' : `UPDATE public.idempotency_keys SET request_actor_id = '${actor}', request_fingerprint = '${'a'.repeat(64)}' WHERE idempotency_key = '${k}';`}
  COMMIT;`);
/** Row counts and content of every table a lookup could plausibly touch. */
const everything = () => scalar(`SELECT md5(concat_ws('|',
  (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id)::text FROM public.idempotency_keys k),
  (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.request_key)::text FROM public.retired_uncertain_requests r),
  (SELECT count(*) FROM public.blend_recipes), (SELECT count(*) FROM public.deliveries),
  (SELECT count(*) FROM public.activity_feed), (SELECT count(*) FROM public.notifications)));`);
/** Every function, trigger, grant and policy in public, for an exact before/after comparison. */
const catalog = () => scalar(`SELECT md5(concat_ws('|',
  (SELECT string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) || COALESCE(p.proacl::text, ''), ',' ORDER BY p.oid::regprocedure::text)
     FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'),
  (SELECT string_agg(pg_get_triggerdef(t.oid), ',' ORDER BY pg_get_triggerdef(t.oid)) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal),
  (SELECT string_agg(c.relname || COALESCE(c.relacl::text, ''), ',' ORDER BY c.relname) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace),
  (SELECT string_agg(pol.polname || pol.polrelid::regclass::text, ',' ORDER BY pol.polname, pol.polrelid::regclass::text) FROM pg_policy pol)));`);

function applyFile(relativePath, flags) {
  const input = readFileSync(path.join(ROOT, relativePath), 'utf8').replaceAll('\r\n', '\n');
  return docker([...psqlArgs, ...flags, '-f', '-'], { input, allowFailure: true });
}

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

/** A real save_blend_recipe stays open in another connection while its sender looks it up, then ends with `end`. */
async function whileSaving(end) {
  const k = key('save_blend_recipe', REP);
  const app = `ssr-${end.toLowerCase()}`;
  const s = session(app, REP);
  try {
    s.child.stdin.write(`SELECT ${recipeSql(`[PROVER] open ${end}`, k)}; SELECT 1 /* ${app}-ready */;\n`);
    await waitFor(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${app}'
      AND state = 'idle in transaction' AND query LIKE '%${app}-ready%');`, `${end}: the save never ran`);
    const started = Date.now();
    assert.deepEqual(status(REP, k), { state: 'in_progress' });
    assert.ok(Date.now() - started < 5_000, 'the lookup must not wait for the save');
    s.child.stdin.end(`${end};\n`);
    const ended = await s.done;
    assert.equal(ended.code, 0, ended.stderr);
    return { k, after: status(REP, k) };
  } finally {
    s.child.kill();
    await s.done;
  }
}

async function main() {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${OFFICE}', 'ssr-office@example.invalid', '{"full_name":"[PROVER] Office","role":"office"}'::jsonb),
    ('${GONE}', 'ssr-gone@example.invalid', '{"full_name":"[PROVER] Gone","role":"sales_rep"}'::jsonb);`);
  // Seeded past the triggers: this proof is about receipts, not about how an order is priced.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, assigned_tier, assigned_sales_rep) VALUES ('${CUST}', '[PROVER] Safe Save Farm', 1, '${REP}');
    INSERT INTO public.products (id, product_name, unit_size, epa_registration, product_form, inventory_unit)
      VALUES ('${PROD}', '[PROVER] Product', 'Gal', '999999-99998', 'liquid', 'Gal');
    INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw) VALUES ('${ORDER}', '[PROVER] SSR', '${CUST}', 'confirmed', false);
    INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit,
        total_units_needed, total_price, profit, net_margin, quantity_delivered, quantity_remaining, unit_size)
      VALUES ('${LINE}', '${ORDER}', '${PROD}', '[PROVER] line', 10, 6, 100, 1000, 400, 40, 0, 100, 'Gal');
    COMMIT;`);
  assert.equal(scalar(`SELECT role || is_active FROM public.profiles WHERE id = '${OFFICE}';`), 'officetrue');

  // The database before this migration: the same request 25 hours later makes a second record.
  const oldRecipe = key('save_blend_recipe', REP);
  const oldDelivery = key('create_delivery_with_items', REP);
  const first = call(REP, recipeSql('[PROVER] before', oldRecipe));
  assert.ok(first.recipe_id, JSON.stringify(first));
  assert.ok(call(REP, deliverySql(oldDelivery)).delivery_id);
  assert.deepEqual([lifeHours(oldRecipe), lifeHours(oldDelivery)], [24, 24]);
  age(oldRecipe, 25); age(oldDelivery, 25);
  assert.notEqual(call(REP, recipeSql('[PROVER] before', oldRecipe)).recipe_id, first.recipe_id);
  call(REP, deliverySql(oldDelivery));
  assert.deepEqual([recipes('[PROVER] before'), deliveries()], [2, 2]);
  console.log('[A6 before] the same request 25 hours later made a second recipe and a second delivery');

  // A8: refuses outside a transaction, then applies the way the live apply sends it.
  const before = catalog();
  assert.match(applyFile(MIGRATION, []).stderr, /SAFE_SAVE_REQUEST_STATUS_NOT_IN_TRANSACTION/, 'outside one transaction the file refuses');
  assert.equal(catalog(), before, 'the refused run changed nothing');
  const applied = applyAsOneMessage(path.join(ROOT, MIGRATION), { allowFailure: true });
  assert.equal(applied.status, 0, applied.stderr);
  const after = catalog();
  assert.notEqual(after, before);

  // A1: every staff role, its own key; the record's id only.
  const secret = `{"recipe_id":"${id('991')}","delivery_id":"${id('992')}","customer_id":"${id('994')}","customer_name":"[PROVER] Name","quantity":7,"total_cents":12345}`;
  for (const uid of [ADMIN, REP, OFFICE, DRIVER, APPLICATOR]) {
    for (const [operation, recordId] of [['save_blend_recipe', id('991')], ['create_delivery_with_items', id('992')]]) {
      const k = key(operation, uid);
      receipt(k, operation, { result: secret, actor: uid });
      assert.deepEqual(status(uid, k), { state: 'saved', operation, record_id: recordId });
    }
  }
  console.log('[A1] all five roles: saved, with the record id only; no name, quantity, amount or other id');

  // A2: refusals.
  const repKey = key('save_blend_recipe', REP);
  const saved = call(REP, recipeSql('[PROVER] after', repKey));
  for (const bad of [repKey.replace(REP, ADMIN), 'auto_draft_job:x', key('allocate_payment', REP), key('save_invoice', REP), `${repKey}:autosplit`, ` ${repKey}`, `${repKey}\n`, '', null]) {
    assert.match(status(REP, bad), /REQUEST_KEY_NOT_OWNED/, `must refuse ${JSON.stringify(bad)}`);
  }
  assert.match(status(ADMIN, repKey), /REQUEST_KEY_NOT_OWNED/);
  psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.profiles SET is_active = false WHERE id = '${GONE}'; COMMIT;`);
  assert.match(status(GONE, key('save_blend_recipe', GONE)), /NOT_AUTHORIZED/);
  // A signed-out caller's token names nobody (no `sub` at all).
  const signedOut = `PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true); PERFORM set_config('request.jwt.claim.sub', '', true);`;
  assert.match(attempt(REP, signedOut + asUser(`SELECT public.get_request_status('${repKey}')::text INTO v;`)), /AUTH_REQUIRED/);
  assert.equal(scalar(`SELECT has_function_privilege('anon', 'public.get_request_status(text)', 'EXECUTE')
    OR has_function_privilege('service_role', 'public.get_request_status(text)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public._keep_safe_save_receipt_30_days()', 'EXECUTE');`), 'f');
  console.log('[A2] another person\'s, other-operation, malformed and empty keys, a deactivated and a signed-out caller: all refused');

  // A3: a real save open in another connection.
  const committed = await whileSaving('COMMIT');
  assert.equal(committed.after.state, 'saved');
  assert.equal(committed.after.record_id, scalar("SELECT id FROM public.blend_recipes WHERE name = '[PROVER] open COMMIT';"));
  const rolledBack = await whileSaving('ROLLBACK');
  assert.deepEqual(rolledBack.after, { state: 'not_found' });
  assert.equal(recipes('[PROVER] open ROLLBACK'), 0);
  console.log('[A3] while the save is open: in_progress at once; after commit: saved; after rollback: not_found');

  // A4: retired, receipts that prove nothing, expired, and a retired key whose receipt still exists.
  const retired = key('save_blend_recipe', REP);
  psql(`INSERT INTO public.retired_uncertain_requests (request_key, retired_by, reason) VALUES
    ('${retired}', '${REP}', 'not_recorded_after_wait'), ('${repKey}', '${REP}', 'recorded');`);
  assert.deepEqual(status(REP, retired), { state: 'retired' });
  assert.deepEqual(status(REP, repKey), { state: 'saved', operation: 'save_blend_recipe', record_id: saved.recipe_id });
  const unbound = key('save_blend_recipe', REP); const foreign = key('save_blend_recipe', REP);
  const otherOperation = key('save_blend_recipe', REP); const noId = key('save_blend_recipe', REP);
  const badId = key('save_blend_recipe', REP); const expired = key('save_blend_recipe', REP);
  receipt(unbound, 'save_blend_recipe', { result: secret, unguarded: true });
  receipt(foreign, 'save_blend_recipe', { result: secret, actor: ADMIN });
  receipt(otherOperation, 'prover_other', { result: secret, actor: REP });
  receipt(noId, 'save_blend_recipe', { result: '{"status":"pending"}', actor: REP });
  receipt(badId, 'save_blend_recipe', { result: '{"recipe_id":"not a uuid"}', actor: REP });
  receipt(expired, 'save_blend_recipe', { result: secret, actor: REP, expires: "now() - interval '2 days'" });
  for (const k of [unbound, foreign, otherOperation, noId, badId]) assert.deepEqual(status(REP, k), { state: 'unclear' });
  assert.deepEqual(status(REP, expired), { state: 'saved', operation: 'save_blend_recipe', record_id: id('991') });
  assert.deepEqual(status(REP, key('save_blend_recipe', REP)), { state: 'not_found' });
  console.log('[A4] unbound, someone else\'s, other-operation and incomplete receipts: unclear, never saved; retired, expired and unknown keys answer as written');

  // A5: nothing is written, and it runs in a read-only transaction.
  const untouched = everything();
  for (const k of [repKey, retired, unbound, foreign]) status(REP, k);
  assert.equal(everything(), untouched, 'the lookup writes nothing');
  const readOnly = docker(psqlArgs, { allowFailure: true, input: `BEGIN READ ONLY;\n${claims(REP)}\nSET LOCAL ROLE authenticated;\nSELECT public.get_request_status('${repKey}')->>'state';\nCOMMIT;\n` });
  assert.equal(readOnly.status, 0, readOnly.stderr);
  assert.match(readOnly.stdout, /saved/);
  console.log('[A5] no table changed; it also runs in a read-only transaction');

  // A6: 30 days, and the same request days later returns the first answer.
  const deliveryKey = key('create_delivery_with_items', REP);
  const delivery = call(REP, deliverySql(deliveryKey, 3));
  assert.ok(delivery.delivery_id, JSON.stringify(delivery));
  assert.deepEqual([lifeHours(repKey), lifeHours(deliveryKey)], [720, 720]);
  assert.equal(status(REP, deliveryKey).record_id, delivery.delivery_id);
  const recipesBefore = recipes('[PROVER] after'); const deliveriesBefore = deliveries();
  for (const hours of [25, 29 * 24 - 25]) {
    age(repKey, hours); age(deliveryKey, hours);
    assert.deepEqual(call(REP, recipeSql('[PROVER] after', repKey)), saved);
    assert.deepEqual(call(REP, deliverySql(deliveryKey, 3)), delivery);
  }
  assert.match(call(REP, deliverySql(deliveryKey, 4)), /IDEMPOTENCY_INTENT_MISMATCH/, 'changed content under the same key is refused');
  assert.match(call(REP, recipeSql('[PROVER] after, edited', repKey)), /IDEMPOTENCY_INTENT_MISMATCH/);
  assert.deepEqual([recipes('[PROVER] after'), deliveries()], [recipesBefore, deliveriesBefore]);
  console.log('[A6] both trial saves: 30-day receipt; the same request 25 hours and 29 days later returns the first answer; edited content is refused');

  // A7: everything else keeps its own expiry, and a deliberate expiry stays.
  for (const [operation, k] of [['auto_draft_job', 'auto_draft_job:prover'], ['receive_po_items', key('receive_po_items', REP)],
    ['allocate_payment', key('allocate_payment', ADMIN)], ['prover_operation', key('prover_operation', REP)], ['create_planned_holds', key('create_planned_holds', REP)]]) {
    receipt(k, operation, { expires: 'DEFAULT' });
    assert.equal(lifeHours(k), 24, `${operation} keeps 24 hours`);
  }
  for (const [label, expires, expected] of [['empty', 'NULL', 'null'], ['past', "now() - interval '1 hour'", 'past'], ['longer', "'infinity'", 'infinity']]) {
    const k = key('save_blend_recipe', REP);
    receipt(k, 'save_blend_recipe', { expires });
    assert.equal(scalar(`SELECT CASE WHEN expires_at IS NULL THEN 'null' WHEN expires_at = 'infinity' THEN 'infinity' WHEN expires_at < now() THEN 'past' ELSE 'changed' END
      FROM public.idempotency_keys WHERE idempotency_key = '${k}';`), expected, `${label} expiry stays`);
  }
  console.log('[A7] other operations keep 24 hours; an empty, past or longer expiry is left alone');

  // The production smoke chain passes here, and leaves nothing behind.
  const beforeSmoke = everything();
  assert.match(applyFile('scripts/smoke/smoke-safe-save-request-status.sql', []).stderr, /SMOKE_PASS_ROLLBACK/);
  assert.equal(everything(), beforeSmoke);
  console.log('[smoke] smoke-safe-save-request-status.sql passes and rolls back');

  // A8: refuses twice, reverses to the exact catalog, applies again; refuses over a changed save.
  assert.match(applyFile(MIGRATION, ['-1']).stderr, /already applied/);
  assert.match(applyFile(REVERSE, []).stderr, /run this file as one transaction/);
  const TRIGGER = 'keep_safe_save_receipt_30_days';
  const extended = docker(psqlArgs, { allowFailure: true, input: `BEGIN;
    DO $x$ DECLARE d text := (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgname = '${TRIGGER}'); BEGIN
      EXECUTE 'DROP TRIGGER ${TRIGGER} ON public.idempotency_keys';
      EXECUTE replace(d, 'ARRAY[', 'ARRAY[''allocate_payment''::text, '); END $x$;
    ${readFileSync(path.join(ROOT, REVERSE), 'utf8').replaceAll('\r\n', '\n')}\nROLLBACK;` });
  assert.match(extended.stderr, /a later migration changed the trigger/);
  const reversed = applyFile(REVERSE, ['-1']);
  assert.equal(reversed.status, 0, reversed.stderr);
  assert.equal(catalog(), before, 'the reverse restores the exact catalog');
  assert.match(applyFile(REVERSE, ['-1']).stderr, /already rolled back/);
  for (const name of ['save_blend_recipe', '_save_blend_recipe_replay_impl_20261015', 'create_delivery_with_items',
    '_create_delivery_with_items_replay_impl_20261015', 'check_idempotency_intent', 'save_idempotency', '_guard_idempotency_key_insert']) {
    const drifted = docker(psqlArgs, { allowFailure: true, input: `BEGIN;
      DO $d$ BEGIN EXECUTE replace(pg_get_functiondef((SELECT oid FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '${name}')), 'BEGIN', 'BEGIN /* drift */'); END $d$;
      ${readFileSync(path.join(ROOT, MIGRATION), 'utf8').replaceAll('\r\n', '\n')}\nROLLBACK;` });
    assert.match(drifted.stderr, /changed since this was written/, name);
  }
  assert.equal(catalog(), before);
  const again = applyFile(MIGRATION, ['-1']);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(catalog(), after, 'forward again gives the same catalog');
  console.log('[A8] refuses outside a transaction, twice, and over any of the seven functions it relies on changed; the reverse refuses over an extended trigger; reverse restores the catalog; applies again');
  console.log('SAFE_SAVE_REQUEST_STATUS_PROOF_PASS');
}

try {
  await main();
} finally {
  removeContainer();
}
