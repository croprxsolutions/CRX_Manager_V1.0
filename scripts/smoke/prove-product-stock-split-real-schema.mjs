/**
 * Real-schema proof for 20270416060000_product_stock_split.sql (Split stock for real products;
 * contract docs/plans/2026-12-01-split-stock-real-products-CONTRACT.md).
 *
 * Builds the production baseline plus every earlier migration in a network-disabled container, applies the migration
 * as one transaction, checks grants and settings, runs smoke-product-stock-split.sql (every single-session proof case,
 * rolled back), proves the reverse SQL drops everything on an empty table and refuses once a split exists, re-applies,
 * then races a hold against a split in two real sessions (both orders) and runs the stock-matches-history sweep.
 * Nothing here connects to the live project.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { NAME, USERS, buildContainer, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';

const migration = '20270416060000_product_stock_split.sql';
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sql = read('../../supabase/migrations/' + migration);
const reverse = read('./product-stock-split-reverse.sql');
const sweep = read('../db-invariant-sweeps/predicates/stock-matches-history.sql').replace(/;\s*$/, '');
const objects = `SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN (
  'preview_product_stock_split', 'split_product_stock', 'refuse_product_stock_split_mutation',
  '_product_stock_split_actor', '_product_stock_split_brands', '_product_stock_split_pair_refusal',
  '_product_stock_split_history', '_product_stock_split_preview', '_product_stock_split_receipt',
  '_product_stock_split_still_out', '_product_stock_split_guard_receipt_reversal', '_product_stock_split_guard_return_cancel',
  '_product_stock_split_guard_count_reversal')`;
// 20270414000000 (Products page check) ships with the screen and always runs on top of 20270416060000.
const followUp = read('../../supabase/migrations/20270414000000_product_stock_split_products_page.sql');
const followUpReverse = read('./product-stock-split-products-page-reverse.sql');
const apply = () => psql('BEGIN;\n' + sql + '\nCOMMIT;\nBEGIN;\n' + followUp + '\nCOMMIT;');
const signedIn = (uid) => `SET LOCAL ROLE authenticated;
  SELECT set_config('request.jwt.claim.sub', '${uid}', true);
  SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);`;

/** One psql session in the background; resolves with its exit status, output and run time (ms). */
function session(text) {
  return new Promise((resolve) => {
    const p = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1']);
    let out = '';
    const start = Date.now();
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (status) => resolve({ status, out, ms: Date.now() - start }));
    p.stdin.end(text);
  });
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Commits a fresh pair: A (Player + Derecho, 100 Gal received) and B (Player only), both 2.5 Gal jugs. */
function racePair(tag) {
  psql(`BEGIN; ${signedIn(USERS.admin)}
  DO $seed$
  DECLARE v jsonb; a uuid; b uuid;
  BEGIN
    v := public.create_product_with_parent(jsonb_build_object('name','Race A ${tag}','product_form','liquid','category','Herbicide'),
      jsonb_build_object('product_name','Race A ${tag} 2.5 gal','sku','RACE-A-${tag}','inventory_unit','Gal','container_size',2.5,
        'container_unit','Gal','container_type','Jug'), '${tag}-a');
    a := (v->>'product_id')::uuid;
    PERFORM public.upsert_parent_brand((v->>'parent_id')::uuid, a, 'Player', '100-1', 'Invented', true, NULL, NULL, p_idempotency_key => '${tag}-ba1');
    PERFORM public.upsert_parent_brand((v->>'parent_id')::uuid, a, 'Derecho', '200-2', 'Invented', true, NULL, NULL, p_idempotency_key => '${tag}-ba2');
    v := public.create_product_with_parent(jsonb_build_object('name','Race B ${tag}','product_form','liquid','category','Herbicide'),
      jsonb_build_object('product_name','Race B ${tag} 2.5 gal','sku','RACE-B-${tag}','inventory_unit','Gal','container_size',2.5,
        'container_unit','Gal','container_type','Jug'), '${tag}-b');
    b := (v->>'product_id')::uuid;
    PERFORM public.upsert_parent_brand((v->>'parent_id')::uuid, b, 'Player', '100-1', 'Invented', true, NULL, NULL, p_idempotency_key => '${tag}-bb1');
  END $seed$;
  COMMIT;`);
  const id = (k) => scalar(`SELECT id FROM public.products WHERE sku = 'RACE-${k}-${tag}'`);
  const pair = { a: id('A'), b: id('B') };
  receive(pair.a, 100, tag);
  return pair;
}

/** Receives `qty` Gal of `product` at Main Warehouse through a submitted PO; returns the receiving record id. */
function receive(product, qty, tag) {
  psql(`BEGIN; ${signedIn(USERS.admin)}
  DO $receive$
  DECLARE po uuid; line uuid;
  BEGIN
    po := (public.save_purchase_order(NULL, jsonb_build_object('vendor','Invented Race Vendor ${tag}','status','draft'),
      jsonb_build_array(jsonb_build_object('product_id','${product}'::uuid,'product_name','Race ${tag}','quantity_ordered',${qty},
        'unit_cost_cents',1000,'unit_size','Gal')), '${USERS.admin}', '${tag}-po')->>'po_id')::uuid;
    PERFORM public.submit_purchase_order(po, '${USERS.admin}', '${tag}-submit');
    SELECT id INTO STRICT line FROM public.purchase_order_items WHERE purchase_order_id = po;
    PERFORM public.receive_po_items_with_excess_notice(jsonb_build_array(jsonb_build_object('po_item_id',line,'quantity',${qty},
      'storage_location','Main Warehouse','condition','good')), '${USERS.admin}', '${tag}-receive', false);
  END $receive$;
  COMMIT;`);
  return scalar(`SELECT rr.id FROM public.receiving_records rr JOIN public.purchase_orders po ON po.id = rr.purchase_order_id
    WHERE po.vendor = 'Invented Race Vendor ${tag}'`);
}

try {
  buildContainer({ stopBefore: migration });
  seedUsers();
  psql(`INSERT INTO public.customers (farm_name) VALUES ('Invented Race Farm');`);
  const customer = scalar(`SELECT id FROM public.customers WHERE farm_name = 'Invented Race Farm'`);

  apply();
  assert.equal(scalar(objects), '13');
  assert.equal(scalar(`SELECT count(*) FROM pg_proc WHERE oid IN ('public.preview_product_stock_split(uuid,uuid,integer)'::regprocedure,
      'public.split_product_stock(uuid,uuid,integer,text,text,jsonb,text)'::regprocedure)
    AND prosecdef AND proconfig @> ARRAY['search_path=public, pg_temp']
    AND has_function_privilege('authenticated', oid, 'EXECUTE')
    AND NOT has_function_privilege('anon', oid, 'EXECUTE') AND NOT has_function_privilege('service_role', oid, 'EXECUTE')`), '2');
  assert.equal(scalar(`SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE '\\_product\\_stock\\_split\\_%'
    AND (has_function_privilege('authenticated', oid, 'EXECUTE') OR has_function_privilege('anon', oid, 'EXECUTE'))`), '0');
  assert.equal(scalar(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.product_stock_splits'::regclass`), 't');

  const smoke = psql(read('./smoke-product-stock-split.sql'), { allowFailure: true });
  assert.equal(smoke.status, 3, smoke.stderr + smoke.stdout);
  assert.match(smoke.stderr, /^ERROR:\s+SMOKE_PASS_ROLLBACK\r?$/m);
  console.log('[split] smoke cases pass');

  // Reverse on an empty table drops everything; re-apply works.
  psql('BEGIN;\n' + followUpReverse + '\nCOMMIT;\nBEGIN;\n' + reverse + '\nCOMMIT;');
  assert.equal(scalar(objects), '0');
  assert.equal(scalar(`SELECT to_regclass('public.product_stock_splits') IS NULL`), 't');
  apply();
  assert.equal(scalar(objects), '13');
  console.log('[split] reverse and re-apply pass');

  // Race 1: the split holds A's stock row; a hold for 10 waits, then finds no free stock left.
  let p = racePair('r1');
  let first = session(`BEGIN; ${signedIn(USERS.admin)}
    SELECT (public.split_product_stock('${p.a}', '${p.b}', 40, NULL, 'race split first',
      public.preview_product_stock_split('${p.a}', '${p.b}', 40), 'race-1-split'))->>'source_after';
    SELECT pg_sleep(3); COMMIT;`);
  await pause(1200);
  let second = session(`BEGIN; ${signedIn(USERS.admin)}
    SELECT public.create_inventory_hold('${p.a}', '${customer}', 10, 'manual', NULL, 'race hold second', '${USERS.admin}', false, NULL, 'race-1-hold');
    COMMIT;`);
  let [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.status, 0, r1.out);
  assert.match(r2.out, /INSUFFICIENT_HOLD_INVENTORY/, r2.out);
  assert.ok(r2.ms >= 1000, `race 1: the hold did not wait for the split (${r2.ms} ms)`);
  assert.equal(scalar(`SELECT quantity_available FROM public.inventory WHERE product_id = '${p.a}'`), '0');
  assert.equal(scalar(`SELECT count(*) FROM public.inventory_holds WHERE product_id = '${p.a}'`), '0');

  // Race 2: the preview is taken, a hold for 10 commits while the split waits on the row; the split is refused.
  p = racePair('r2');
  const preview = scalar(`BEGIN; ${signedIn(USERS.admin)} SELECT public.preview_product_stock_split('${p.a}', '${p.b}', 40); COMMIT;`);
  first = session(`BEGIN; ${signedIn(USERS.admin)}
    SELECT public.create_inventory_hold('${p.a}', '${customer}', 10, 'manual', NULL, 'race hold first', '${USERS.admin}', false, NULL, 'race-2-hold');
    SELECT pg_sleep(3); COMMIT;`);
  await pause(1200);
  second = session(`BEGIN; ${signedIn(USERS.admin)}
    SELECT public.split_product_stock('${p.a}', '${p.b}', 40, NULL, 'race split second', '${preview.replace(/'/g, "''")}'::jsonb, 'race-2-split');
    COMMIT;`);
  [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.status, 0, r1.out);
  // Either name is right: the hold made the split ineligible (NOT_FREE) before the preview comparison.
  assert.match(r2.out, /STOCK_SPLIT_(PREVIEW_CHANGED|NOT_FREE)/, r2.out);
  assert.ok(r2.ms >= 1000, `race 2: the split did not wait for the hold (${r2.ms} ms)`);
  assert.equal(scalar(`SELECT quantity_available FROM public.inventory WHERE product_id = '${p.a}'`), '100');
  assert.equal(scalar(`SELECT count(*) FROM public.inventory WHERE product_id = '${p.b}'`), '0');
  console.log('[split] hold/split races pass');

  // Two identical retries at once: one move, one replay.
  p = racePair('r3');
  const call = `BEGIN; ${signedIn(USERS.admin)}
    SELECT (public.split_product_stock('${p.a}', '${p.b}', 4, NULL, 'double click', '${scalar(`BEGIN; ${signedIn(USERS.admin)} SELECT public.preview_product_stock_split('${p.a}', '${p.b}', 4); COMMIT;`).replace(/'/g, "''")}'::jsonb, 'race-3-same'))->>'replayed';
    SELECT pg_sleep(2); COMMIT;`;
  [r1, r2] = await Promise.all([session(call), pause(500).then(() => session(call))]);
  assert.equal(r1.status, 0, r1.out);
  assert.equal(r2.status, 0, r2.out);
  const flag = (o) => o.trim().split(/\r?\n/).find((l) => l === 'true' || l === 'false');
  assert.deepEqual([flag(r1.out), flag(r2.out)].sort(), ['false', 'true']);
  // The replay waited for the first call's commit (about 1.5 s) before its own 2 s pause.
  const replay = flag(r1.out) === 'true' ? r1 : r2;
  assert.ok(replay.ms >= 3000, `double submit: the replay did not wait for the first call (${replay.ms} ms)`);
  assert.equal(scalar(`SELECT quantity_available FROM public.inventory WHERE product_id = '${p.a}'`), '90');
  assert.equal(scalar(`SELECT count(*) FROM public.product_stock_splits WHERE idempotency_key = 'race-3-same'`), '1');
  console.log('[split] double-submit pass');

  // Strict block (Mason, 2026-12-02): taking a receipt or a received return back is refused once any stock was split
  // out of the product since then; splitting it back does not clear it. Each step commits on its own.
  const asAdmin = (body) => psql(`BEGIN; ${signedIn(USERS.admin)} ${body} COMMIT;`, { allowFailure: true });
  const split = (from, to, n, key) => {
    const res = asAdmin(`SELECT public.split_product_stock('${from}', '${to}', ${n}, NULL, 'proof',
      public.preview_product_stock_split('${from}', '${to}', ${n}), '${key}');`);
    assert.equal(res.status, 0, res.stderr);
  };
  const stock = (id) => scalar(`SELECT trim_scale(COALESCE(sum(quantity_available), 0)) FROM public.inventory WHERE product_id = '${id}'`);
  const reverseReceipt = (rec, key) => asAdmin(`SELECT public.reverse_receiving_record('${rec}', 'sent back to supplier', '${USERS.admin}', '${key}');`);
  const receipts = (rec) => scalar(`SELECT count(*) FROM public.receiving_records WHERE id = '${rec}'`);

  // No split: the receipt reverses as before.
  p = racePair('rn');
  let rec = scalar(`SELECT id FROM public.receiving_records WHERE product_id = '${p.a}'`);
  let res = reverseReceipt(rec, 'rn-reverse');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual([stock(p.a), receipts(rec)], ['0', '0']);

  // Split 40 of the receipt to B: reversing (and a raw delete) is refused, nothing moves; splitting all of it back
  // still leaves it refused (no netting, so an earlier inbound split can never mask a later outbound one).
  p = racePair('rv');
  rec = scalar(`SELECT id FROM public.receiving_records WHERE product_id = '${p.a}'`);
  split(p.a, p.b, 16, 'rv-split');
  // The split's key never expires in the shared cache, so no other operation can reuse it.
  assert.equal(scalar(`SELECT expires_at = 'infinity' FROM public.idempotency_keys WHERE idempotency_key = 'rv-split'`), 't');
  res = reverseReceipt(rec, 'rv-reverse-1');
  assert.match(res.stderr, /STOCK_SPLIT_REVERSE_BLOCKED: 40 Gal of "Race A rv 2\.5 gal" was split to "Race B rv 2\.5 gal" after this receipt, so it can no longer be reversed; correct the stock with a stock adjustment, or ask an admin/, res.stderr);
  res = psql(`DELETE FROM public.receiving_records WHERE id = '${rec}';`, { allowFailure: true });
  assert.match(res.stderr, /STOCK_SPLIT_REVERSE_BLOCKED/, res.stderr);
  assert.deepEqual([stock(p.a), stock(p.b), receipts(rec)], ['60', '40', '1']);
  split(p.b, p.a, 16, 'rv-back');
  res = reverseReceipt(rec, 'rv-reverse-2');
  assert.match(res.stderr, /STOCK_SPLIT_REVERSE_BLOCKED: 40 Gal/, res.stderr);
  assert.deepEqual([stock(p.a), stock(p.b), receipts(rec)], ['100', '0', '1']);

  // A split INTO the product does not block its receipt.
  p = racePair('ri');
  const other = receive(p.b, 40, 'ri-b');
  split(p.b, p.a, 16, 'ri-split-in');
  res = reverseReceipt(other, 'ri-reverse-b');
  assert.match(res.stderr, /STOCK_SPLIT_REVERSE_BLOCKED/, res.stderr);
  rec = scalar(`SELECT id FROM public.receiving_records WHERE product_id = '${p.a}'`);
  res = reverseReceipt(rec, 'ri-reverse-a');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual([stock(p.a), stock(p.b)], ['40', '0']);

  // A split made before a later receipt does not block that receipt; the earlier receipt stays blocked.
  p = racePair('rt');
  const earlier = scalar(`SELECT id FROM public.receiving_records WHERE product_id = '${p.a}'`);
  split(p.a, p.b, 16, 'rt-split');
  const later = receive(p.a, 20, 'rt2');
  res = reverseReceipt(later, 'rt-reverse-later');
  assert.equal(res.status, 0, res.stderr);
  res = reverseReceipt(earlier, 'rt-reverse-earlier');
  assert.match(res.stderr, /STOCK_SPLIT_REVERSE_BLOCKED/, res.stderr);
  assert.deepEqual([stock(p.a), stock(p.b)], ['60', '40']);

  // A received return of 40 restocked on A (seeded as receive_return leaves it), then cancelled through cancel_return.
  const receivedReturn = (product, tag) => {
    const ret = scalar(`SELECT gen_random_uuid()`);
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.orders (id, order_number, customer_id) VALUES ('${ret}', 'PROOF-${tag}', '${customer}');
      INSERT INTO public.returns (id, return_number, customer_id, order_id, reason, status, requested_by, received_by, received_at)
        VALUES ('${ret}', 'RET-PROOF-${tag}', '${customer}', '${ret}', 'overstock', 'received', '${USERS.admin}', '${USERS.admin}', now());
      INSERT INTO public.return_items (return_id, product_id, product_name, quantity, condition, restocked, restocked_quantity)
        VALUES ('${ret}', '${product}', 'Race ${tag}', 40, 'unopened', true, 40);
      UPDATE public.inventory SET quantity_available = quantity_available + 40 WHERE product_id = '${product}' AND location = 'Main Warehouse';
      INSERT INTO public.inventory_transactions (product_id, transaction_type, quantity, to_location, performed_by, notes)
        VALUES ('${product}', 'returned', 40, 'Main Warehouse', '${USERS.admin}', 'proof return restock');
      COMMIT;`);
    return ret;
  };
  const cancelReturn = (ret, key) => asAdmin(`SELECT public.cancel_return('${ret}', 'customer took it back', '${USERS.admin}', '${key}');`);
  const returnStatus = (ret) => scalar(`SELECT status FROM public.returns WHERE id = '${ret}'`);

  // No split: the return cancels as before.
  p = racePair('cn');
  let ret = receivedReturn(p.a, 'cn');
  res = cancelReturn(ret, 'cn-cancel');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual([stock(p.a), returnStatus(ret)], ['100', 'cancelled']);

  // Split 40 to B: cancelling is refused although A still has 100 on hand, and stays refused after a full split back.
  p = racePair('cv');
  ret = receivedReturn(p.a, 'cv');
  split(p.a, p.b, 16, 'cv-split');
  res = cancelReturn(ret, 'cv-cancel-1');
  assert.match(res.stderr, /STOCK_SPLIT_REVERSE_BLOCKED: 40 Gal of "Race A cv 2\.5 gal" was split to "Race B cv 2\.5 gal" after this return was received, so it can no longer be cancelled; correct the stock with a stock adjustment, or ask an admin/, res.stderr);
  assert.deepEqual([stock(p.a), stock(p.b), returnStatus(ret)], ['100', '40', 'received']);
  split(p.b, p.a, 16, 'cv-back');
  res = cancelReturn(ret, 'cv-cancel-2');
  assert.match(res.stderr, /STOCK_SPLIT_REVERSE_BLOCKED/, res.stderr);
  assert.deepEqual([stock(p.a), stock(p.b), returnStatus(ret)], ['140', '0', 'received']);
  console.log('[split] receipt reversal and return cancel after a split pass');

  // Strict block extended to stock-count reversal (Mason, 2026-12-02: "Yes, extend it"). A count of the whole
  // Main Warehouse where only `product` is counted, at its on-hand plus `delta`, completed through the real RPCs.
  const countBy = (product, delta, tag) => {
    const res = asAdmin(`DO $count$
      DECLARE v jsonb; c uuid; it uuid;
      BEGIN
        v := public.create_cycle_count('Main Warehouse', 'proof-${tag}', '${USERS.admin}', '${tag}-count');
        c := (v->>'cycle_count_id')::uuid;
        SELECT cci.id INTO STRICT it FROM public.cycle_count_items cci
          JOIN public.inventory i ON i.id = cci.inventory_id AND i.location = 'Main Warehouse'
         WHERE cci.cycle_count_id = c AND cci.product_id = '${product}';
        PERFORM public.update_cycle_count_item(it, (SELECT quantity_available FROM public.inventory
          WHERE product_id = '${product}' AND location = 'Main Warehouse') + ${delta}, NULL, '${USERS.admin}', '${tag}-item');
        PERFORM public.complete_cycle_count(c, '${USERS.admin}', '${tag}-complete',
          (SELECT item_revision FROM public.cycle_counts WHERE id = c));
      END $count$;`);
    assert.equal(res.status, 0, res.stderr);
    return scalar(`SELECT id FROM public.cycle_counts WHERE notes = 'proof-${tag}'`);
  };
  const reverseCount = (count, key) => asAdmin(`SELECT public.reverse_completed_cycle_count('${count}', '${USERS.admin}', '${key}');`);
  const countStatus = (count) => scalar(`SELECT status FROM public.cycle_counts WHERE id = '${count}'`);

  // No split: a count that added 40 reverses as before.
  p = racePair('kn');
  let count = countBy(p.a, 40, 'kn');
  assert.equal(stock(p.a), '140');
  res = reverseCount(count, 'kn-reverse');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual([stock(p.a), countStatus(count)], ['100', 'cancelled']);

  // Count adds 40, then 40 split out: reversal refused, nothing moves, still refused after splitting back.
  p = racePair('kv');
  count = countBy(p.a, 40, 'kv');
  split(p.a, p.b, 16, 'kv-split');
  res = reverseCount(count, 'kv-reverse-1');
  assert.match(res.stderr, /STOCK_SPLIT_REVERSE_BLOCKED: 40 Gal of "Race A kv 2\.5 gal" was split to "Race B kv 2\.5 gal" after this count was completed, so it can no longer be reversed; correct the stock with a stock adjustment, or ask an admin/, res.stderr);
  assert.deepEqual([stock(p.a), stock(p.b), countStatus(count)], ['100', '40', 'completed']);
  split(p.b, p.a, 16, 'kv-back');
  res = reverseCount(count, 'kv-reverse-2');
  assert.match(res.stderr, /STOCK_SPLIT_REVERSE_BLOCKED/, res.stderr);
  assert.deepEqual([stock(p.a), stock(p.b), countStatus(count)], ['140', '0', 'completed']);

  // A split INTO the counted product does not block.
  p = racePair('ki');
  receive(p.b, 40, 'ki-b');
  count = countBy(p.a, 40, 'ki');
  split(p.b, p.a, 16, 'ki-split-in');
  res = reverseCount(count, 'ki-reverse');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual([stock(p.a), stock(p.b), countStatus(count)], ['140', '0', 'cancelled']);

  // A count that REMOVED stock still reverses after a split out (it puts the 40 back on the same product).
  p = racePair('kr');
  count = countBy(p.a, -40, 'kr');
  split(p.a, p.b, 16, 'kr-split');
  res = reverseCount(count, 'kr-reverse');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual([stock(p.a), stock(p.b), countStatus(count)], ['60', '40', 'cancelled']);
  console.log('[split] count reversal after a split pass');

  // The real stock-matches-history sweep finds nothing; reverse now refuses (splits exist).
  assert.equal(scalar(`SELECT count(*) FROM (${sweep}) s`), '0');
  const refused = psql('BEGIN;\n' + reverse + '\nCOMMIT;', { allowFailure: true });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /PRODUCT_STOCK_SPLITS_EXIST/);
  assert.equal(scalar(objects), '13');
  console.log('PRODUCT_STOCK_SPLIT_PROOF_PASS');
} finally {
  if (!process.env.KEEP_CONTAINER) removeContainer();
}
