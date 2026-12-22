#!/usr/bin/env node
/**
 * Real-schema proof for 20270430120000_split_stock_lock_order_and_single_feed_line.sql.
 * Builds the baseline plus every earlier migration in a network-disabled container (scripts/smoke/undo-paths/harness.mjs),
 * then runs four collisions between two REAL concurrent database sessions, first on the old function (a collision must
 * happen) and again after the migration (it must not), checking balances against the stock history each time:
 *   S1 a stock count being completed (it locks the rows in count-line order) while a split starts;
 *   S2 a PO receipt (advisory lock 73492009, then its own line order) while a split starts;
 *   S3 a split that creates the target's first stock row while a PO receipt to that target starts;
 *   S4 the shared stock-row locker (field loads, job completion) while a split creates the target's first stock row.
 * S1 and S2: a third session holds a stock row so the two real sessions queue behind it in a fixed order; S3 and S4: a test-only
 * trigger on inventory makes the split sleep once, right after it creates the target's first stock row.
 * Then the feed: a large split writes one line (its own), a large ordinary change still writes the generic line, also
 * when it runs in the same transaction as a split, and the earlier Split stock smoke chains still pass.
 * Nothing here connects to the live project.
 * Run: UNDO_PATHS_CONTAINER=<name> node scripts/smoke/prove-product-stock-split-lock-order-real-schema.mjs  (needs Docker)
 * Prints PRODUCT_STOCK_SPLIT_LOCK_ORDER_PROOF_PASS on success; KEEP_CONTAINER=1 leaves the container for inspection.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { NAME, ROOT, USERS, buildContainer, claims, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';

const MIGRATION = '20270430120000_split_stock_lock_order_and_single_feed_line.sql';
const ADMIN = USERS.admin;
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const migrationSql = read('../../supabase/migrations/' + MIGRATION);
// The window the slow side holds its first lock for, and when the other side starts (the machine can be heavily loaded).
const SLEEP = Number(process.env.PROOF_SLEEP ?? 20);
const DELAY = Number(process.env.PROOF_DELAY ?? 8000);
const RUN = randomUUID().slice(0, 5);
const HOLD = Number(process.env.PROOF_HOLD ?? 16);
const HOLD_AFTER = Number(process.env.PROOF_HOLD_AFTER ?? 7);
const B_AT_AFTER = 5000;
const A_AT = 2000;
const B_AT = 7000;
const reuse = process.env.PROOF_REUSE === '1';
const log = (m) => console.log(`[split-lock-order] ${m}`);

// ---- two real sessions ------------------------------------------------------------------------------------------
function session(sql, startAfterMs = 0) {
  return new Promise((resolve) => setTimeout(() => {
    const t0 = Date.now();
    const p = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=0'], { cwd: ROOT });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', () => { if (process.env.PROOF_DEBUG) console.log(`  [session ended after ${Date.now() - t0}ms] ${out.replace(/\s+/g, ' ').slice(0, 200)}`); const m = /RESULT\|([^\n]*)/.exec(out);
      // The notice prints before COMMIT, so an error after it means nothing was saved: never report that as a success.
      if (m && m[1].startsWith('ok') && /^ERROR:/m.test(out)) { resolve(`COMMIT_FAILED ${out.replace(/\s+/g, ' ').slice(0, 300)}`); return; }
      resolve(m ? m[1].trim() : `NO_RESULT ${out.slice(0, 400)}`); });
    p.stdin.end(sql);
  }, startAfterMs));
}
const block = (body, sleep) => `BEGIN;
${claims(ADMIN)}
DO $s$
DECLARE r jsonb; r2 jsonb; v text;
BEGIN
  ${sleep ? `PERFORM set_config('crx_test.sleep', '${sleep}', true);` : ''}
  ${body}
  RAISE NOTICE 'RESULT|ok|%', COALESCE(v, '');
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'RESULT|%|%', SQLSTATE, SQLERRM;
END $s$;
COMMIT;
`;
// No EXCEPTION clause, so no savepoint: the split runs in the transaction's own id, as a real RPC call does.
const plain = (body) => `BEGIN;
${claims(ADMIN)}
DO $s$
DECLARE r jsonb; r2 jsonb; v text;
BEGIN
  ${body}
  RAISE NOTICE 'RESULT|ok|%', COALESCE(v, '');
END $s$;
COMMIT;
`;
const asApp = (stmt) => `SET LOCAL ROLE authenticated; ${stmt} RESET ROLE;`;
const splitBody = (s, t, n, key, hash) => asApp(`${hash ? `r := jsonb_build_object('preview_hash', '${hash}');` : `r := public.preview_product_stock_split('${s}', '${t}', ${n});`}
  r2 := public.split_product_stock('${s}', '${t}', ${n}, NULL, 'lock order proof', jsonb_build_object('preview_hash', r->>'preview_hash'), '${key}'); v := 'split';`);
const receiveBody = (lines, key) => asApp(`r := public.receive_po_items_with_excess_notice(jsonb_build_array(${lines.map((l) =>
  `jsonb_build_object('po_item_id', '${l}', 'quantity', 10, 'storage_location', 'Main Warehouse', 'condition', 'good', 'lot_number', 'LOCK-PROOF')`).join(', ')}), '${ADMIN}', '${key}', false); v := 'received';`);

// ---- fixtures ---------------------------------------------------------------------------------------------------
const PAIRS = [['c', true], ['r', true], ['f', false], ['l', false], ['g', true]];
function makeFixtures(tag) {
  psql(`BEGIN;
${claims(ADMIN)}
DO $fx$
DECLARE v_p jsonb; v_spec record; v_which text; v_src uuid; v_tgt uuid; v_po uuid; v_ls uuid; v_lt uuid; v_tag text := '${tag}';
BEGIN
  SET LOCAL ROLE authenticated;
  FOR v_spec IN SELECT * FROM (VALUES ${PAIRS.map(([n, row]) => `('${n}', ${row})`).join(', ')}) AS s(name, tgt_row) LOOP
    FOR v_which IN SELECT unnest(ARRAY['src', 'tgt']) LOOP
      v_p := public.create_product_with_parent(
        jsonb_build_object('name', 'Lock Proof ' || v_tag || v_spec.name || v_which, 'product_form', 'liquid', 'category', 'Herbicide'),
        jsonb_build_object('product_name', 'Lock Proof ' || v_tag || v_spec.name || v_which || ' 2.5 gal', 'sku', 'LP-' || v_tag || v_spec.name || v_which,
          'inventory_unit', 'Gal', 'container_size', 2.5, 'container_unit', 'Gal', 'container_type', 'Jug'),
        v_tag || v_spec.name || v_which || '-product');
      PERFORM public.upsert_parent_brand((v_p->>'parent_id')::uuid, (v_p->>'product_id')::uuid, 'Player', '100-1', 'Invented Manufacturer',
        true, NULL, NULL, p_idempotency_key => v_tag || v_spec.name || v_which || '-brand');
      IF v_which = 'src' THEN v_src := (v_p->>'product_id')::uuid; ELSE v_tgt := (v_p->>'product_id')::uuid; END IF;
    END LOOP;
    v_po := (public.save_purchase_order(NULL, jsonb_build_object('vendor', 'Invented Lock Vendor ' || v_tag || v_spec.name, 'status', 'draft'),
      jsonb_build_array(
        jsonb_build_object('product_id', v_src, 'product_name', 'Lock Proof src', 'quantity_ordered', 400, 'unit_cost_cents', 1000, 'unit_size', 'Gal'),
        jsonb_build_object('product_id', v_tgt, 'product_name', 'Lock Proof tgt', 'quantity_ordered', 400, 'unit_cost_cents', 1000, 'unit_size', 'Gal')),
      '${ADMIN}', v_tag || v_spec.name || '-po')->>'po_id')::uuid;
    PERFORM public.submit_purchase_order(v_po, '${ADMIN}', v_tag || v_spec.name || '-submit');
    SELECT id INTO STRICT v_ls FROM public.purchase_order_items WHERE purchase_order_id = v_po AND product_id = v_src;
    SELECT id INTO STRICT v_lt FROM public.purchase_order_items WHERE purchase_order_id = v_po AND product_id = v_tgt;
    PERFORM public.receive_po_items_with_excess_notice(jsonb_build_array(jsonb_build_object('po_item_id', v_ls, 'quantity', 100,
      'storage_location', 'Main Warehouse', 'condition', 'good', 'lot_number', 'FX')), '${ADMIN}', v_tag || v_spec.name || '-recv-src', false);
    IF v_spec.tgt_row THEN
      PERFORM public.receive_po_items_with_excess_notice(jsonb_build_array(jsonb_build_object('po_item_id', v_lt, 'quantity', 100,
        'storage_location', 'Main Warehouse', 'condition', 'good', 'lot_number', 'FX')), '${ADMIN}', v_tag || v_spec.name || '-recv-tgt', false);
    END IF;
    RESET ROLE;
    INSERT INTO public.proof_ids (name, id) VALUES
      (v_tag || v_spec.name || '_src', v_src), (v_tag || v_spec.name || '_tgt', v_tgt), (v_tag || v_spec.name || '_ls', v_ls), (v_tag || v_spec.name || '_lt', v_lt);
    SET LOCAL ROLE authenticated;
  END LOOP;
END $fx$;
COMMIT;`);
  // Saving the PO already gave the target an on-order stock row; the first-row cases need it absent (no stock, nothing on order is lost).
  for (const [n, row] of PAIRS) if (!row) psql(`DELETE FROM public.inventory WHERE product_id = (SELECT id FROM public.proof_ids WHERE name = '${tag}${n}_tgt') AND location = 'Main Warehouse';`);
  return Object.fromEntries(PAIRS.map(([n]) => {
    const get = (k) => scalar(`SELECT id FROM public.proof_ids WHERE name = '${tag}${n}_${k}';`);
    return [n, { src: get('src'), tgt: get('tgt'), ls: get('ls'), lt: get('lt') }];
  }));
}
const stock = (p) => Number(scalar(`SELECT COALESCE(sum(quantity_available), 0) FROM public.inventory WHERE product_id = '${p}' AND location = 'Main Warehouse';`));
const hist = (p) => Number(scalar(`SELECT total FROM public._product_stock_split_history('${p}');`));
const consistent = (p) => assert.ok(Math.abs(stock(p) - hist(p)) < 0.01, `stock ${stock(p)} must equal history ${hist(p)} for ${p}`);
const deadlocks = (...r) => r.filter((x) => x.startsWith('40P01')).length;
const sorted = (a, b) => (a < b ? [a, b] : [b, a]);

// ---- scenarios ---------------------------------------------------------------------------------------------------
// A third session holds one stock row; the two real sessions queue behind it in a fixed order (first one started is first in
// the queue), so when it lets go the first holds one row and wants the other while the second holds that other and wants the first.
const hold = (rowId, sec = HOLD) => session(`BEGIN;
DO $h$ BEGIN PERFORM 1 FROM public.inventory WHERE id = '${rowId}' FOR UPDATE; PERFORM pg_sleep(${sec}); RAISE NOTICE 'RESULT|ok|held'; END $h$;
COMMIT;`);
async function s1Count(f, tag, before) {
  const holdSec = before ? HOLD : HOLD_AFTER; const bAt = before ? B_AT : B_AT_AFTER;
  const [lo, hi] = sorted(f.src, f.tgt);
  // The count locks the stock rows in inventory-row-id order (complete_cycle_count), the split by product id. Make the count's
  // first row the higher product id's and its second the lower's, the order that meets the split.
  psql(`UPDATE public.inventory SET id = ('0000' || substr(gen_random_uuid()::text, 5))::uuid WHERE product_id = '${hi}' AND location = 'Main Warehouse';
    UPDATE public.inventory SET id = ('ffff' || substr(gen_random_uuid()::text, 5))::uuid WHERE product_id = '${lo}' AND location = 'Main Warehouse';`);
  const hiRow = scalar(`SELECT id FROM public.inventory WHERE product_id = '${hi}' AND location = 'Main Warehouse';`);
  const cc = randomUUID();
  // The person previewed BEFORE the count was started (a preview refuses while a count is open), then confirms.
  const previewed = await session(block(asApp(`r := public.preview_product_stock_split('${f.src}', '${f.tgt}', 1); v := r->>'preview_hash';`)));
  assert.match(previewed, /^ok\|[0-9a-f]{64}$/, previewed);
  const hash = previewed.slice(3);
  psql(`INSERT INTO public.cycle_counts (id, count_number, warehouse, initiated_by) VALUES ('${cc}', 'LP-${tag}-CC', 'Main Warehouse', '${ADMIN}');
    INSERT INTO public.cycle_count_items (cycle_count_id, product_id, inventory_id, expected_qty, counted_qty, variance, variance_pct, is_counted, counted_by, counted_at)
    SELECT '${cc}', p, (SELECT id FROM public.inventory WHERE product_id = p AND location = 'Main Warehouse'), 100, 101, 1, 1, true, '${ADMIN}', now()
      FROM unnest(ARRAY['${hi}'::uuid, '${lo}'::uuid]) AS u(p);`);
  const rev = scalar(`SELECT item_revision FROM public.cycle_counts WHERE id = '${cc}';`);
  const c = hold(hiRow, holdSec);
  const a = session(block(asApp(`PERFORM public.complete_cycle_count('${cc}', '${ADMIN}', 'lp-${tag}-cc', ${rev}); v := 'counted';`)), A_AT);
  const b = session(block(splitBody(f.src, f.tgt, 1, `lp-${tag}-s1`, hash)), bAt);
  const [ra, rb] = await Promise.all([a, b, c]);
  log(`S1 ${before ? 'BEFORE' : 'AFTER'}: count -> ${ra} | split -> ${rb.slice(0, 90)}`);
  return { ra, rb, cc };
}
async function s2Receive(f, tag, before) {
  const holdSec = before ? HOLD : HOLD_AFTER; const bAt = before ? B_AT : B_AT_AFTER;
  const [lo, hi] = sorted(f.src, f.tgt);
  const lineOf = (p) => (p === f.src ? f.ls : f.lt);
  const hiRow = scalar(`SELECT id FROM public.inventory WHERE product_id = '${hi}' AND location = 'Main Warehouse';`);
  const c = hold(hiRow, holdSec);
  const a = session(block(receiveBody([lineOf(hi), lineOf(lo)], `lp-${tag}-r`)), A_AT);
  const b = session(block(splitBody(f.src, f.tgt, 1, `lp-${tag}-s2`)), bAt);
  const [ra, rb] = await Promise.all([a, b, c]);
  log(`S2 ${tag}: receipt -> ${ra} | split -> ${rb.slice(0, 90)}`);
  return { ra, rb };
}
// Wait until the slow session is asleep inside its transaction (it has created the first stock row by then).
async function untilAsleep(marker) {
  for (let i = 0; i < 240; i++) {
    if (scalar(`SELECT count(*) FROM pg_stat_activity WHERE wait_event = 'PgSleep' AND query LIKE '%${marker}%';`) !== '0') return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`session ${marker} never went to sleep`);
}
// Wait until the session carrying this marker is blocked on a lock.
async function untilWaiting(marker) {
  for (let i = 0; i < 240; i++) {
    if (scalar(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%${marker}%';`) !== '0') return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`session ${marker} never waited`);
}
async function s3FirstRow(f, tag) {
  const a = session(block(splitBody(f.src, f.tgt, 1, `lp-${tag}-s3`), SLEEP));
  await untilAsleep(`lp-${tag}-s3`);
  const b = session(block(receiveBody([f.lt, f.ls], `lp-${tag}-r3`)));
  const [ra, rb] = await Promise.all([a, b]);
  log(`S3 ${tag}: split -> ${ra} | receipt to the new row -> ${rb.slice(0, 110)}`);
  return { ra, rb };
}
async function s4Locker(f, tag) {
  const a = session(block(splitBody(f.src, f.tgt, 1, `lp-${tag}-s4`), SLEEP));
  await untilAsleep(`lp-${tag}-s4`);
  const b = session(block(`PERFORM public._lock_inventory_stock_keys(ARRAY['Main Warehouse', 'Main Warehouse'], ARRAY['${f.src}'::uuid, '${f.tgt}'::uuid]); v := 'locked';`));
  const [ra, rb] = await Promise.all([a, b]);
  log(`S4 ${tag}: split -> ${ra} | shared locker -> ${rb.slice(0, 90)}`);
  return { ra, rb };
}

// ---- feed --------------------------------------------------------------------------------------------------------
const feedCount = (type, ...inv) => Number(scalar(`SELECT count(*) FROM public.activity_feed WHERE event_type = '${type}'${inv.length ? ` AND related_entity_id IN (${inv.map((i) => `'${i}'`).join(', ')})` : ''};`));
const invId = (p) => scalar(`SELECT id FROM public.inventory WHERE product_id = '${p}' AND location = 'Main Warehouse';`);
async function feedProbe(f, tag, expectGenericFromSplit) {
  const si = invId(f.src); const ti = invId(f.tgt);
  const g0 = feedCount('inventory_adjusted', si, ti); const s0 = feedCount('stock_split');
  const r = await session(plain(splitBody(f.src, f.tgt, 5, `lp-${tag}-feed`)));
  assert.equal(r, 'ok|split', r);
  assert.equal(feedCount('stock_split') - s0, 1, 'a large split writes its own feed line');
  assert.equal(feedCount('inventory_adjusted', si, ti) - g0, expectGenericFromSplit, `generic lines from a 12.5 Gal split (expected ${expectGenericFromSplit})`);
  const g1 = feedCount('inventory_adjusted', si, ti);
  const adj = await session(plain(asApp(`r := public.adjust_inventory('${ti}', 20, 'feed proof', '${ADMIN}', 'lp-${tag}-adj'); v := 'adjusted';`)));
  assert.equal(adj, 'ok|adjusted', adj);
  assert.equal(feedCount('inventory_adjusted', si, ti) - g1, 1, 'a large ordinary change still writes the generic line');
  log(`feed ${expectGenericFromSplit ? 'BEFORE' : 'AFTER'}: split -> 1 split line + ${expectGenericFromSplit} generic; ordinary +20 -> 1 generic line`);
}

try {
  if (!reuse) { buildContainer({ stopBefore: MIGRATION }); seedUsers(); }
  if (reuse) psql("DELETE FROM public.cycle_count_items WHERE cycle_count_id IN (SELECT id FROM public.cycle_counts WHERE count_number LIKE 'LP-%' AND status = 'in_progress'); DELETE FROM public.cycle_counts WHERE count_number LIKE 'LP-%' AND status = 'in_progress';");
  if (!reuse) psql(`CREATE TABLE public.proof_ids (name text PRIMARY KEY, id uuid NOT NULL); GRANT ALL ON public.proof_ids TO PUBLIC;
    CREATE FUNCTION public.proof_slow() RETURNS trigger LANGUAGE plpgsql AS $t$
    DECLARE s numeric := COALESCE(NULLIF(current_setting('crx_test.sleep', true), ''), '0')::numeric;
    BEGIN IF s > 0 THEN PERFORM set_config('crx_test.sleep', '0', true); PERFORM pg_sleep(s); END IF; RETURN NULL; END $t$;
    CREATE TRIGGER zz_proof_slow AFTER INSERT OR UPDATE ON public.inventory FOR EACH ROW EXECUTE FUNCTION public.proof_slow();`);
  const md5 = scalar(`SELECT md5(prosrc) FROM pg_proc WHERE proname = 'split_product_stock';`);
  assert.equal(md5, 'a6c8232776b3335772969b49b4de938d', 'the replaced function must be the production body');

  // ===== BEFORE: the collisions are real =====
  const fb = makeFixtures('b' + RUN);
  const b1 = await s1Count(fb.c, 'b' + RUN, true);
  assert.equal(deadlocks(b1.ra, b1.rb), 1, 'BEFORE S1: a count finishing and a split must deadlock');
  // The deadlock victim may have been the count: drop it if it is still open (one open count per warehouse).
  psql("DELETE FROM public.cycle_count_items WHERE cycle_count_id IN (SELECT id FROM public.cycle_counts WHERE count_number LIKE 'LP-%' AND status = 'in_progress'); DELETE FROM public.cycle_counts WHERE count_number LIKE 'LP-%' AND status = 'in_progress';");
  const b2 = await s2Receive(fb.r, 'b' + RUN, true);
  assert.equal(deadlocks(b2.ra, b2.rb), 1, 'BEFORE S2: a PO receipt and a split must deadlock');
  const b3 = await s3FirstRow(fb.f, 'b' + RUN);
  assert.ok(b3.rb.startsWith('23505'), `BEFORE S3: the receipt must hit a duplicate stock row, got ${b3.rb}`);
  const b4 = await s4Locker(fb.l, 'b' + RUN);
  assert.equal(deadlocks(b4.ra, b4.rb), 1, 'BEFORE S4: the shared locker and a split must deadlock');
  for (const f of Object.values(fb)) { consistent(f.src); consistent(f.tgt); }
  await feedProbe(fb.g, 'b' + RUN, 2);
  log('BEFORE: all four collisions reproduced; stock equals history everywhere');

  // ===== apply the migration =====
  // Statement by statement (autocommit) the file refuses before it changes anything; its own preflight then accepts the bodies below.
  const loose = psql(migrationSql, { allowFailure: true });
  assert.notEqual(loose.status, 0, 'the file must refuse to run outside one transaction');
  assert.match(loose.stderr, /SPLIT_STOCK_LOCK_ORDER_NOT_IN_TRANSACTION/);
  psql('BEGIN;\n' + migrationSql + '\nCOMMIT;');
  assert.notEqual(scalar(`SELECT md5(prosrc) FROM pg_proc WHERE proname = 'split_product_stock';`), md5);

  // ===== AFTER: no collision, balances right =====
  const fa = makeFixtures('a' + RUN);
  const a1 = await s1Count(fa.c, 'a' + RUN, false);
  assert.equal(deadlocks(a1.ra, a1.rb), 0, 'AFTER S1: no deadlock');
  assert.equal(a1.ra, 'ok|counted', 'AFTER S1: the count completes');
  assert.ok(a1.rb.startsWith('P0001|STOCK_SPLIT_COUNT_OPEN'), `AFTER S1: the split is refused while the count is open, got ${a1.rb}`);
  assert.equal(stock(fa.c.src), 101); assert.equal(stock(fa.c.tgt), 101);
  const again = await session(block(splitBody(fa.c.src, fa.c.tgt, 1, `lp-a${RUN}-s1-again`)));
  assert.equal(again, 'ok|split'); assert.equal(stock(fa.c.src), 98.5); assert.equal(stock(fa.c.tgt), 103.5);
  const a2 = await s2Receive(fa.r, 'a' + RUN, false);
  assert.equal(a2.ra, 'ok|received');
  // The split waited for the receipt, so the preview it took before waiting is stale: it is refused (preview again), which is the
  // protection working; the person's next confirm, with a fresh preview, goes through.
  assert.ok(a2.rb === 'ok|split' || a2.rb.startsWith('P0001|STOCK_SPLIT_PREVIEW_CHANGED'), a2.rb);
  if (a2.rb !== 'ok|split') assert.equal(await session(block(splitBody(fa.r.src, fa.r.tgt, 1, `lp-a${RUN}-s2-again`))), 'ok|split');
  assert.equal(stock(fa.r.src), 107.5); assert.equal(stock(fa.r.tgt), 112.5);
  const a3 = await s3FirstRow(fa.f, 'a' + RUN);
  assert.deepEqual([a3.ra, a3.rb], ['ok|split', 'ok|received']);
  assert.equal(stock(fa.f.src), 107.5); assert.equal(stock(fa.f.tgt), 12.5);
  const a4 = await s4Locker(fa.l, 'a' + RUN);
  assert.deepEqual([a4.ra, a4.rb], ['ok|split', 'ok|locked']);
  assert.equal(stock(fa.l.src), 97.5); assert.equal(stock(fa.l.tgt), 2.5);
  // S5: a split stuck behind a stock row some other change holds gives up with a named retryable refusal after 5 s
  // instead of holding the global lock; a PO receipt started meanwhile is not queued behind it for the whole hold.
  {
    const f = fa.g; const row = invId(f.src);
    const c = hold(row, 14);
    const split = session(block(splitBody(f.src, f.tgt, 1, `lp-a${RUN}-s5`)), 2000);
    await untilWaiting(`lp-a${RUN}-s5`);
    const t0 = Date.now();
    const rb = await session(block(receiveBody([f.lt], `lp-a${RUN}-r5`)));
    const waited = Date.now() - t0;
    const [rs] = await Promise.all([split, c]);
    log(`S5 AFTER: split behind a held row -> ${rs.slice(0, 80)} | receipt meanwhile -> ${rb} after ${waited}ms`);
    assert.ok(rs.startsWith('55P03|STOCK_SPLIT_BUSY'), rs);
    assert.equal(rb, 'ok|received');
    assert.ok(waited < 9000, `the receipt must not wait out the whole hold, waited ${waited}ms`);
    consistent(f.src); consistent(f.tgt);
  }
  for (const f of Object.values(fa)) { consistent(f.src); consistent(f.tgt); }
  log('AFTER: no deadlock or duplicate row in any of the four; balances and history agree');

  await feedProbe(fa.g, 'a' + RUN, 0);
  // A large split and an ordinary large change in ONE transaction: the split's two updates are skipped, the other change is not.
  // (1) a different amount on the target; (2) the same amount the split moved, taken back off the target.
  for (const [label, delta] of [['different amount', 30], ['same amount taken back', -12.5]]) {
    const si2 = invId(fa.g.src); const ti2 = invId(fa.g.tgt);
    const m0 = feedCount('inventory_adjusted', si2, ti2); const sp0 = feedCount('stock_split');
    const key = label.replace(/ /g, '-');
    const mixed = await session(plain(asApp(`r := public.preview_product_stock_split('${fa.g.src}', '${fa.g.tgt}', 5);
      r2 := public.split_product_stock('${fa.g.src}', '${fa.g.tgt}', 5, NULL, 'mixed proof', jsonb_build_object('preview_hash', r->>'preview_hash'), 'lp-a${RUN}-mixed-${key}');
      r := public.adjust_inventory('${ti2}', ${delta}, 'mixed proof', '${ADMIN}', 'lp-a${RUN}-mixed-adj-${key}'); v := 'mixed';`)));
    assert.equal(mixed, 'ok|mixed', mixed);
    assert.equal(feedCount('stock_split') - sp0, 1, `${label}: one split line`);
    assert.equal(feedCount('inventory_adjusted', si2, ti2) - m0, 1, `${label}: exactly the ordinary change is logged, the split's updates are not`);
    log(`mixed transaction (${label}): 1 split line + 1 generic line for the ordinary change`);
  }

  // The split's own transition repeated by ordinary changes in the same transaction (add back, then take off again) is logged both
  // times; and a split run inside a savepoint (the block() wrapper has an EXCEPTION clause) still leaves exactly one feed line.
  {
    const si3 = invId(fa.g.src); const ti3 = invId(fa.g.tgt);
    const n0 = feedCount('inventory_adjusted', si3, ti3); const sp0 = feedCount('stock_split');
    const rep = await session(plain(asApp(`r := public.preview_product_stock_split('${fa.g.src}', '${fa.g.tgt}', 5);
      r2 := public.split_product_stock('${fa.g.src}', '${fa.g.tgt}', 5, NULL, 'repeat proof', jsonb_build_object('preview_hash', r->>'preview_hash'), 'lp-a${RUN}-repeat');
      r := public.adjust_inventory('${si3}', 12.5, 'repeat proof up', '${ADMIN}', 'lp-a${RUN}-repeat-up');
      r := public.adjust_inventory('${si3}', -12.5, 'repeat proof down', '${ADMIN}', 'lp-a${RUN}-repeat-down'); v := 'repeat';`)));
    assert.equal(rep, 'ok|repeat', rep);
    assert.equal(feedCount('stock_split') - sp0, 1);
    assert.equal(feedCount('inventory_adjusted', si3, ti3) - n0, 2, 'both ordinary changes are logged, including the one repeating the split\'s own transition');
    log('same transaction: split + add back + take off again -> 1 split line + 2 generic lines (the repeat is not hidden)');
    const n1 = feedCount('inventory_adjusted', si3, ti3); const sp1 = feedCount('stock_split');
    const sav = await session(block(splitBody(fa.g.src, fa.g.tgt, 5, `lp-a${RUN}-savepoint`)));
    assert.equal(sav, 'ok|split', sav);
    assert.equal(feedCount('stock_split') - sp1, 1);
    assert.equal(feedCount('inventory_adjusted', si3, ti3) - n1, 0, 'a split inside a savepoint still skips only its own two updates');
    log('split inside a savepoint -> 1 split line + 0 generic lines');
  }

  // ===== the earlier Split stock chains still pass on the new bodies =====
  // The older chains assert that no split exists and offer every same-brand size as a target: clear this proof's own splits and
  // transfers (throwaway database, so the append-only guards are switched off for the delete) and give its products another brand.
  // A reused container may hold someone else's splits or transfers; stop rather than clear them.
  assert.equal(scalar(`SELECT (SELECT count(*) FROM public.product_stock_splits s WHERE NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = s.source_product_id AND p.sku LIKE 'LP-%'))
    + (SELECT count(*) FROM public.inventory_transactions t WHERE t.transaction_type = 'transferred' AND NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = t.product_id AND p.sku LIKE 'LP-%'));`), '0',
    'this container holds splits or transfers this proof did not make; run it on a fresh container');
  psql("SET session_replication_role = replica; DELETE FROM public.product_stock_splits; DELETE FROM public.inventory_transactions WHERE transaction_type = 'transferred'; DELETE FROM public.activity_feed WHERE event_type = 'stock_split';");
  psql(`BEGIN; ${claims(ADMIN)} UPDATE public.product_parent_brands SET brand_name = 'Lockproof', epa_registration = '777-7' WHERE parent_id IN (SELECT m.parent_id FROM public.product_parent_members m JOIN public.products p ON p.id = m.product_id WHERE p.product_name LIKE 'Lock Proof%'); COMMIT;`);
  for (const file of ['./smoke-product-stock-split.sql', './smoke-product-stock-split-activity-feed.sql', './smoke-product-stock-split-followups.sql']) {
    const res = psql(read(file), { allowFailure: true });
    assert.equal(res.status, 3, `${file}\n${res.stderr}${res.stdout}`);
    assert.match(res.stderr, /^ERROR:\s+SMOKE_PASS_ROLLBACK\r?$/m, file);
    log(`${file} passes`);
  }

  // ===== reverse restores the old bodies and the migration re-applies =====
  psql('BEGIN;\n' + read('./product-stock-split-lock-order-reverse.sql') + '\nCOMMIT;');
  assert.equal(scalar(`SELECT md5(prosrc) FROM pg_proc WHERE proname = 'split_product_stock';`), 'a6c8232776b3335772969b49b4de938d', 'the reverse restores the exact old body');
  assert.equal(scalar(`SELECT md5(prosrc) FROM pg_proc WHERE proname = 'trg_inventory_significant_change';`), '665ca8d7ca73f458de8da7649c384d0b');
  psql('BEGIN;\n' + migrationSql + '\nCOMMIT;');
  assert.notEqual(scalar(`SELECT position('73492009' in prosrc) FROM pg_proc WHERE proname = 'split_product_stock';`), '0');
  console.log('PRODUCT_STOCK_SPLIT_LOCK_ORDER_PROOF_PASS');
} finally {
  if (!process.env.KEEP_CONTAINER) removeContainer();
}
