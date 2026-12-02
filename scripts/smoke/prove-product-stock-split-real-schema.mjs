/**
 * Real-schema proof for 20270413200000_product_stock_split.sql (Split stock for real products;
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

const migration = '20270413200000_product_stock_split.sql';
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sql = read('../../supabase/migrations/' + migration);
const reverse = read('./product-stock-split-reverse.sql');
const sweep = read('../db-invariant-sweeps/predicates/stock-matches-history.sql').replace(/;\s*$/, '');
const objects = `SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN (
  'preview_product_stock_split', 'split_product_stock', 'refuse_product_stock_split_mutation',
  '_product_stock_split_actor', '_product_stock_split_brands', '_product_stock_split_pair_refusal',
  '_product_stock_split_history', '_product_stock_split_preview', '_product_stock_split_receipt')`;
const apply = () => psql('BEGIN;\n' + sql + '\nCOMMIT;');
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
  DECLARE v jsonb; a uuid; b uuid; po uuid; line uuid;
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
    po := (public.save_purchase_order(NULL, jsonb_build_object('vendor','Invented Race Vendor ${tag}','status','draft'),
      jsonb_build_array(jsonb_build_object('product_id',a,'product_name','Race A ${tag} 2.5 gal','quantity_ordered',100,
        'unit_cost_cents',1000,'unit_size','Gal')), '${USERS.admin}', '${tag}-po')->>'po_id')::uuid;
    PERFORM public.submit_purchase_order(po, '${USERS.admin}', '${tag}-submit');
    SELECT id INTO STRICT line FROM public.purchase_order_items WHERE purchase_order_id = po;
    PERFORM public.receive_po_items_with_excess_notice(jsonb_build_array(jsonb_build_object('po_item_id',line,'quantity',100,
      'storage_location','Main Warehouse','condition','good')), '${USERS.admin}', '${tag}-receive', false);
  END $seed$;
  COMMIT;`);
  const id = (k) => scalar(`SELECT id FROM public.products WHERE sku = 'RACE-${k}-${tag}'`);
  return { a: id('A'), b: id('B') };
}

try {
  buildContainer({ stopBefore: migration });
  seedUsers();
  psql(`INSERT INTO public.customers (farm_name) VALUES ('Invented Race Farm');`);
  const customer = scalar(`SELECT id FROM public.customers WHERE farm_name = 'Invented Race Farm'`);

  apply();
  assert.equal(scalar(objects), '9');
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
  psql('BEGIN;\n' + reverse + '\nCOMMIT;');
  assert.equal(scalar(objects), '0');
  assert.equal(scalar(`SELECT to_regclass('public.product_stock_splits') IS NULL`), 't');
  apply();
  assert.equal(scalar(objects), '9');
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

  // The real stock-matches-history sweep finds nothing; reverse now refuses (splits exist).
  assert.equal(scalar(`SELECT count(*) FROM (${sweep}) s`), '0');
  const refused = psql('BEGIN;\n' + reverse + '\nCOMMIT;', { allowFailure: true });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /PRODUCT_STOCK_SPLITS_EXIST/);
  assert.equal(scalar(objects), '9');
  console.log('PRODUCT_STOCK_SPLIT_PROOF_PASS');
} finally {
  if (!process.env.KEEP_CONTAINER) removeContainer();
}
