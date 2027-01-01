#!/usr/bin/env node
/**
 * Real-schema proof for 20270409110000_return_credit_invoice_line.sql: A2 (a return credits the exact posted invoice
 * line it reverses) and decision 17 (a damaged line doesn't go back to stock by default).
 *
 * Builds the checked-in production baseline in a network-disabled PostgreSQL container, replays every migration before
 * the candidate (#2066 included), seeds invented users, two customers and a product, then:
 *   1. BEFORE: smoke-return-credit-invoice-line.sql fails each A2 case (1, 2, 2b, 3, 4, 5, 8, 9, 11) with its own words,
 *      none because its fixture failed; the guards (6, 7, 10) pass; the covering chains are recorded;
 *   2. AUTOCOMMIT: run statement by statement the file stops at its preflight and changes nothing;
 *   3. APPLY (committed): POSTFLIGHT_OK;
 *   4. AFTER: the Sol round 4 committed cases pass (no create/credit deadlock; a $0 close in its own transaction); the new
 *      chain passes (cases 1-11, and 12-41 which run only with A2 and pin the Sol round 1-4 fixes); every covering chain that passed before still passes; #2066's chain
 *      differs only where A2 changes the rule on purpose (see A2_CHANGES_2066);
 *   5. RE-APPLY: refused by the preflight;
 *   6. ROLLBACK: refused while an open return is priced from invoice lines (Sol r1 H7: it would be stranded); once that
 *      return is cancelled, re-emitting the four pinned bodies and dropping what A2 added restores the BEFORE behaviour.
 *
 * Run: node scripts/smoke/prove-return-credit-invoice-line-real-schema.mjs   (needs Docker)
 * Prints RETURN_CREDIT_INVOICE_LINE_PROOF_PASS on success. UNDO_PATHS_CONTAINER=<name> names the container.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NAME, ROOT, USERS, buildContainer, claims, docker, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';
import { earlierChain } from './earlier-chain.mjs';

const CANDIDATE = '20270409110000_return_credit_invoice_line.sql';
const SMOKE = path.join(ROOT, 'scripts', 'smoke');
const NEW_CHAIN = 'smoke-return-credit-invoice-line.sql';
const TAX_CHAIN = 'smoke-return-tax-change.sql';
const COVERING = ['smoke-split-payer-return-credit.sql', 'smoke-credit-tax-ledger.sql', 'smoke-sales-tax.sql',
  'smoke-standing-grower-discount.sql', 'smoke-billing-m4-switch.sql', 'smoke-return-credit-chain.sql',
  'smoke-cancel-return-chain.sql', 'smoke-supplier-pricing-phase3-return-policy.sql'];
const FUNCTIONS = [
  'public._create_return_intent_impl_20260812(jsonb,jsonb,text)',
  'public._receive_return_intent_impl_20260812(uuid,uuid,text)',
  'public._issue_return_credit_intent_impl_20260812(uuid,uuid,text)',
  'public._issue_return_credit_impl(uuid,uuid,text)',
];
const HELPERS = [
  'public.get_return_line_sources(uuid, uuid)',
  'public._return_price_from_invoice_lines_20270315(uuid, text)',
  'public._return_store_lot_allocation_20270315(uuid, uuid)',
  'public._return_check_parts_20270315(uuid, boolean)',
  'public._return_line_lot_allocation_20270315(uuid, uuid, uuid, uuid, numeric, uuid)',
  'public._return_lot_part_cents_20270315(numeric, bigint, numeric, bigint, numeric)',
  'public._return_lot_use_20270315(uuid, uuid)',
  'public._return_line_lots_20270315(uuid, uuid, uuid)',
];
const pid = (s) => `7e000000-0000-4000-8000-${String(s).padStart(12, '0')}`;
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const pgArgs = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t'];

// Each A2 case and the words its BEFORE failure must carry.
const RED = [
  ['1', /\(1\) a return of 2 billed at \$46\.80 credited 9760 cents, want 9360/, 'order $48.80, billed $46.80: credits the order price'],
  ['2', /\(2\) (a return of 2 picked from lot B credited|the return of 2 picked from lot B failed)/, 'staff pick of lot B is ignored'],
  ['2b', /\(2b\) (a return of 6 picked from a line billed for 5 was accepted|the over-pick refusal is not)/, 'picking more than a line billed is not refused'],
  ['3', /\(3\) (a return of 4 across two invoices credited|the return across two invoices failed)/, 'partial across two invoices: not priced per line'],
  ['4', /\(4\) (after a \$100 lot was credited, one unit of the \$110 lot credited|one unit of the \$110 lot after a credited \$100 lot failed)/, 'Sol $100/$110'],
  ['5', /\(5\) (after a \$100 lot was credited, one unit of the \$50 lot credited|one unit of the \$50 lot after a credited \$100 lot failed)/, 'Sol $100/$50'],
  ['8', /\(8\) credited more than paid/, 'never more than paid'],
  ['9', /\(9\) (a return of 8 with 3 of them on an untaxed draft was accepted|the draft refusal is not)/, 'units on an untaxed draft are not held'],
  ['11', /\(11\) (an order-price return on a line billed at \$100 and \$110 credited|the order-price return on a line billed at two prices failed: RETURN_REPRICE_MIXED_RATES)/, '#2066 refuses an order-price line billed at two prices'],
];
const GUARDS = [['6', 'split payer credited on its own line'], ['7', 'one taxed lot credits its share'], ['10', 'decision 17: damaged without the tick does not restock; re-ticked does']];

// #2066's chain after A2: every case that made a return of units still on a draft now waits at create (A2: units on a
// draft wait, with or without tax; Mason 26 Nov); H credits the 4 units from the first, untaxed lot they came from
// (oldest first, not a pool of both lots); N: units on no invoice get no credit (Taha, 27 Nov), so the return is no
// longer refused; T: the mixed-unit line is refused at create (same code, earlier, before anything is restocked).
// U flips to pass (A2-aware). Nothing else may differ.
const A2_CHANGES_2066 = {
  A: /^setup failed: RETURN_UNITS_ON_DRAFT/, B: /^setup failed: RETURN_UNITS_ON_DRAFT/, D: /^setup failed: RETURN_UNITS_ON_DRAFT/,
  E: /^setup failed: RETURN_UNITS_ON_DRAFT/, 'F/G': /^failed: RETURN_UNITS_ON_DRAFT/, J: /^setup failed: RETURN_UNITS_ON_DRAFT/,
  L: /^setup failed: RETURN_UNITS_ON_DRAFT/, M: /^setup failed: RETURN_UNITS_ON_DRAFT/, O: /^setup failed: RETURN_UNITS_ON_DRAFT/,
  'R 10': /^setup failed: RETURN_UNITS_ON_DRAFT/, 'R -1': /^setup failed: RETURN_UNITS_ON_DRAFT/,
  I: /^crediting units on a taxed draft failed: RETURN_UNITS_ON_DRAFT/, K: /^crediting units on a taxed draft failed: RETURN_UNITS_ON_DRAFT/,
  Q: /^the rep's refusal is not RETURN_SPLIT_INVOICE_NOT_VISIBLE: RETURN_UNITS_ON_DRAFT/,
  H: /^the credit is \d+ cents, want 4\/10 of both posted invoices \d+$/,
  N: /^a return of an uninvoiced line was received on a sale with a discounted invoice$/,
  T: /^setup failed: RETURN_CREDIT_UNIT_MISMATCH$/,
};

// Sol round 4: committed cases that need their own transactions. Each session waits on the one before it by lock state
// (pg_stat_activity), never by a fixed sleep.
function session(name, sql) {
  return new Promise((resolve) => {
    const child = execFile('docker', [...pgArgs, '-v', 'ON_ERROR_STOP=1'], { maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ error, out: `${stdout}\n${stderr}` }));
    child.stdin.end(`SET application_name = '${name}';\n${sql}`);
  });
}
async function until(sql, what) {
  for (let i = 0; i < 300; i += 1) {
    if (scalar(sql) === 't') return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}
const waiting = (name) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${name}' AND wait_event_type = 'Lock');`;
/** A committed sale of p_qty units at $46.80 to c1, delivered and billed (p_billed of them on the posted invoice). */
function committedSale(tag, qty, billed) {
  const { admin } = USERS;
  psql(`BEGIN;\n${claims(admin)}
    DO $s$
    DECLARE v_order uuid; v_delivery uuid; v_inv uuid;
    BEGIN
      INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
        VALUES ('${tag}', '${pid('c1')}', CURRENT_DATE, 'confirmed', '${admin}') RETURNING id INTO v_order;
      PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
      INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
        total_units_needed, total_price, quantity_delivered, quantity_remaining)
        VALUES (v_order, '${pid('f1')}', '[PROVER] A2 round 4', 'gal', 46.80, 24, ${qty}, ${qty} * 46.80, 0, ${qty});
      PERFORM set_config('app.crx_below_cost_operation', '', true);
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        VALUES ('${tag}', v_order, '${pid('c1')}', 'scheduled', CURRENT_DATE, '${admin}') RETURNING id INTO v_delivery;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_delivery, oi.id, oi.product_id, ${qty}, 'gal' FROM order_items oi WHERE oi.order_id = v_order;
      PERFORM confirm_delivery(v_delivery, '${admin}', '${tag}-confirm');
      PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', '${admin}', NULL, NULL, NULL,
        '${tag}-complete', NULL, 'no_proof', 'Real-schema proof; A2 round 4');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      SELECT id INTO v_inv FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo';
      IF ${billed} <> ${qty} THEN
        PERFORM save_invoice(
          (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = v_inv),
          (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
              'description', ii.description, 'quantity', ${billed}, 'unit_price_cents', ii.unit_price_cents,
              'extended_cents', round(${billed} * ii.unit_price_cents)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
             FROM invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
          '${tag}-short');
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      END IF;
      PERFORM post_invoice(v_inv, _invoice_post_version(v_inv), '${tag}-post');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END $s$;
    COMMIT;`);
  return scalar(`SELECT id FROM orders WHERE order_number = '${tag}';`);
}
/** A committed return of qty units of the order's line, approved, and received when asked. */
function committedReturn(order, qty, tag, receive) {
  const { admin } = USERS;
  psql(`BEGIN;\n${claims(admin)}
    DO $r$
    DECLARE v_ret uuid;
    BEGIN
      v_ret := (create_return(jsonb_build_object('customer_id', '${pid('c1')}', 'order_id', '${order}', 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', ${qty}, 'condition', 'unopened', 'restock', false))
           FROM order_items oi WHERE oi.order_id = '${order}'), '${tag}-ret') ->> 'return_id')::uuid;
      PERFORM approve_return(v_ret, '${admin}', '${tag}-ap');
      IF ${receive} THEN PERFORM receive_return(v_ret, '${admin}', '${tag}-rc'); END IF;
    END $r$;
    COMMIT;`);
  return scalar(`SELECT r.id FROM returns r JOIN return_items ri ON ri.return_id = r.id
    WHERE r.order_id = '${order}' AND ri.quantity = ${qty} ORDER BY r.created_at DESC, r.id LIMIT 1;`);
}

/** Sol round 4 cases on committed rows; returns the failures (empty when every case passes). */
async function round4() {
  const { admin } = USERS;
  const fails = [];
  // H6: create_return holds the order row and waits on the line lock; the service_role credit held that line lock and
  // then needs the order row for its credit memo. Both must finish, neither dies as a deadlock.
  const order = committedSale('A2-R4-H6', 10, 10);
  const held = committedReturn(order, 2, 'a2-r4-h6-a', true);
  const hold = session('a2-r4-hold', `BEGIN;\nLOCK TABLE public.invoices IN SHARE MODE;
    DO $w$ BEGIN
      FOR i IN 1..300 LOOP
        PERFORM pg_stat_clear_snapshot();
        EXIT WHEN (SELECT count(*) FROM pg_stat_activity
                    WHERE application_name IN ('a2-r4-credit', 'a2-r4-create') AND wait_event_type = 'Lock') = 2;
        PERFORM pg_sleep(0.1);
      END LOOP;
      PERFORM pg_stat_clear_snapshot();
      -- (Sol r5 #7) the case proves nothing unless both were waiting at once while this hold was taken
      IF (SELECT count(*) FROM pg_stat_activity
           WHERE application_name IN ('a2-r4-credit', 'a2-r4-create') AND wait_event_type = 'Lock') <> 2 THEN
        RAISE EXCEPTION 'A2_R4_HOLD_TIMEOUT: the credit and the create were not both waiting';
      END IF;
    END $w$;
    COMMIT;`);
  await until(`SELECT EXISTS (SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
    WHERE a.application_name = 'a2-r4-hold' AND l.relation = 'public.invoices'::regclass AND l.mode = 'ShareLock' AND l.granted);`,
  'the invoices hold');
  const credit = session('a2-r4-credit', `BEGIN;\n${claims(admin)}
    SELECT _issue_return_credit_impl('${held}', '${admin}', 'a2-r4-h6-ic');\nCOMMIT;`);
  await until(waiting('a2-r4-credit'), 'the credit to wait on the invoices hold');
  const create = session('a2-r4-create', `BEGIN;\n${claims(admin)}
    SELECT create_return(jsonb_build_object('customer_id', '${pid('c1')}', 'order_id', '${order}', 'reason', 'damaged'),
      (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 1, 'condition', 'unopened', 'restock', false))
         FROM order_items oi WHERE oi.order_id = '${order}'), 'a2-r4-h6-b-ret');\nCOMMIT;`);
  const [rh, rc, rn] = await Promise.all([hold, credit, create]);
  assert.ok(!rh.error, `H6: the invoices hold failed: ${rh.out}`);
  if (rc.error || rn.error) {
    fails.push(`(H6) a create and a direct credit of one order did not both finish: credit ${rc.error ? rc.out.trim().split('\n').filter((l) => /ERROR/.test(l)).join(' ') : 'ok'}; create ${rn.error ? rn.out.trim().split('\n').filter((l) => /ERROR/.test(l)).join(' ') : 'ok'}`);
  }
  // leave nothing open priced from invoice lines (the rollback below refuses while one is)
  psql(`BEGIN;\n${claims(admin)}
    SELECT cancel_return(r.id, 'Real-schema proof: round 4 cleanup', '${admin}', 'a2-r4-cancel-' || r.id)
      FROM returns r WHERE r.order_id = '${order}' AND r.status IN ('requested', 'approved');\nCOMMIT;`);
  // H5: a return none of whose units was billed closes at $0 in its own transaction (the RPC marks its own write).
  const zero = committedSale('A2-R4-ZERO', 5, 2);
  const billedRet = committedReturn(zero, 2, 'a2-r4-zero-a', true);
  psql(`BEGIN;\n${claims(admin)}\nSELECT issue_return_credit('${billedRet}', '${admin}', 'a2-r4-zero-a-ic');\nCOMMIT;`);
  const unbilled = committedReturn(zero, 3, 'a2-r4-zero-b', true);
  const closed = psql(`BEGIN;\n${claims(admin)}\nSELECT issue_return_credit('${unbilled}', '${admin}', 'a2-r4-zero-b-ic');\nCOMMIT;`,
    { allowFailure: true });
  const state = scalar(`SELECT status || '/' || total_credit_cents || '/' || coalesce(credit_invoice_id::text, 'no memo') FROM returns WHERE id = '${unbilled}';`);
  if (closed.status !== 0 || state !== 'credited/0/no memo') {
    fails.push(`(H5) an all-unbilled return closed in its own transaction is ${state}: ${`${closed.stderr}`.split('\n').filter((l) => /ERROR/.test(l)).join(' ')}`);
  }
  return fails;
}

function seed() {
  seedUsers();
  // A second admin and rep, so the covering chains have what they need.
  for (const [user, role] of [[pid('a5'), 'admin'], [pid('a6'), 'sales_rep']]) {
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${user}', '${user}@example.invalid',
      '{"full_name":"[PROVER] ${role} 2","role":"${role}"}'::jsonb) ON CONFLICT (id) DO NOTHING;`);
  }
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, created_at) VALUES
      ('${pid('c1')}', '[PROVER] A2 Farm', true, now() - interval '3 minutes'),
      ('${pid('c2')}', '[PROVER] A2 Landlord', true, now() - interval '2 minutes') ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
      ('${pid('f1')}', '[PROVER] A2 Herbicide', 'A2-1', 'liquid', 'gal', 'gal', 'oz', 'gal', 24, 30, 30, 30, 1, true)
      ON CONFLICT (id) DO NOTHING;
    UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      SELECT '${pid('f1')}', 'Main Warehouse', 'gal', 100000, 0, 0
       WHERE NOT EXISTS (SELECT 1 FROM public.inventory WHERE product_id = '${pid('f1')}');
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
}

/** Run a chain file in a rolled-back transaction. */
function chain(file) {
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/chain.sql'], { input: earlierChain(file) }); // #4500: today's chains need a later schema
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'],
    { input: 'BEGIN;\n\\i /tmp/chain.sql\nROLLBACK;\n', allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const errors = out.split(/\r?\n/).filter((l) => /ERROR:/.test(l));
  const pass = errors.length > 0 && /ERROR:\s+SMOKE_PASS_ROLLBACK\b/.test(errors.at(-1));
  return { pass, fail: pass ? '' : (/SMOKE_FAIL[^\n]*/.exec(out)?.[0] ?? /ERROR:[^\n]*/.exec(out)?.[0] ?? out.slice(-600)) };
}

function expectBefore(phase) {
  const r = chain(NEW_CHAIN);
  assert.ok(!r.pass, `${phase}: the new chain must fail before A2`);
  assert.match(r.fail, /^SMOKE_FAIL:/, `${phase}: the chain did not reach its cases: ${r.fail}`);
  const broken = [...r.fail.matchAll(/\((\d+b?)\) setup failed: [^;]*/g)].map((m) => m[0]);
  assert.deepEqual(broken, [], `${phase}: a fixture failed, so its case proves nothing: ${broken.join(' | ')}`);
  for (const [label, words, what] of RED) {
    assert.ok(words.test(r.fail), `${phase}: case ${label} (${what}) did not fail as expected: ${r.fail}`);
    const detail = new RegExp(`\\(${label}\\) [^;]*`).exec(r.fail)?.[0];
    console.log(`[case] ${phase} ${label} RED as expected (${what}): ${detail}`);
  }
  for (const [label, what] of GUARDS) {
    assert.ok(!new RegExp(`\\(${label}\\) `).test(r.fail), `${phase}: guard ${label} (${what}) must already pass: ${r.fail}`);
    console.log(`[case] ${phase} ${label} guard passes (${what})`);
  }
}

function covering(phase, required) {
  const passed = new Set();
  for (const name of COVERING) {
    const r = chain(name);
    if (r.pass) passed.add(name);
    else if (required?.has(name)) assert.fail(`${phase}: ${name} passed before the candidate and fails after it: ${r.fail}`);
    else console.log(`[prover] ${phase}: ${name} does not pass in this database (not required): ${r.fail.slice(0, 200)}`);
  }
  console.log(`[prover] ${phase}: ${passed.size}/${COVERING.length} covering chains pass: ${[...passed].join(', ')}`);
  return passed;
}

/** #2066's chain after A2: only the documented A2 changes, every one of them. */
function expectTaxChainAfter() {
  const r = chain(TAX_CHAIN);
  assert.ok(!r.pass, 'AFTER: #2066\'s chain is expected to show the A2 changes');
  const entries = r.fail.replace(/^SMOKE_FAIL return tax change:\s*/, '').split(/;\s*/).filter(Boolean)
    .map((e) => /^\(([^)]+)\)\s+(.*)$/.exec(e.trim())).filter(Boolean);
  const seen = new Set();
  for (const [, label, text] of entries) {
    const want = A2_CHANGES_2066[label];
    assert.ok(want, `AFTER: #2066 case ${label} changed in a way A2 does not intend: ${text}`);
    assert.match(text, want, `AFTER: #2066 case ${label}: ${text}`);
    seen.add(label);
  }
  assert.deepEqual([...seen].sort(), Object.keys(A2_CHANGES_2066).sort(), `AFTER: #2066's chain: expected exactly the A2 changes: ${r.fail}`);
  console.log(`[case] 4c AFTER #2066 chain: only the intended A2 changes (${seen.size}): returns of units on a draft wait; H from its own lot; N no credit for units on no invoice; T refused at create; U flipped`);
}

async function main() {
  buildContainer({ stopBefore: CANDIDATE });
  seed();
  // 1. BEFORE
  expectBefore('BEFORE');
  const passedBefore = covering('BEFORE');
  for (const name of ['smoke-split-payer-return-credit.sql', 'smoke-credit-tax-ledger.sql', 'smoke-sales-tax.sql']) {
    assert.ok(passedBefore.has(name), `BEFORE: ${name} must pass in this database`);
  }
  assert.ok(chain(TAX_CHAIN).pass, 'BEFORE: #2066\'s chain must pass before A2');
  const md5s = () => FUNCTIONS.map((f) => scalar(`SELECT md5(prosrc) FROM pg_proc WHERE oid = '${f}'::regprocedure;`)).join(',');
  const oldMd5 = md5s();
  const oldBodies = FUNCTIONS.map((f) => docker(pgArgs, { input: `SELECT pg_get_functiondef('${f}'::regprocedure);` }).stdout.trim());
  // 2. AUTOCOMMIT
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/cand.sql'], { input: lf(path.join(ROOT, 'supabase', 'migrations', CANDIDATE)) });
  const auto = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '/tmp/cand.sql'], { allowFailure: true });
  assert.notEqual(auto.status, 0);
  assert.match(`${auto.stdout}\n${auto.stderr}`, /RETURN_CREDIT_INVOICE_LINE_NOT_IN_TRANSACTION|"pg_temp\.return_credit_invoice_line_tx" does not exist/);
  assert.equal(md5s(), oldMd5, 'AUTOCOMMIT: a function changed');
  assert.equal(scalar(`SELECT to_regclass('public.return_item_sources') IS NULL;`), 't', 'AUTOCOMMIT: the table was created');
  console.log('[case] 2 AUTOCOMMIT: run statement by statement, the file stops at its preflight and changes nothing');
  // 3. APPLY
  const applied = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/cand.sql'], { allowFailure: true });
  assert.equal(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);
  assert.match(applied.stderr, /RETURN_CREDIT_INVOICE_LINE_POSTFLIGHT_OK/);
  console.log('[case] 3 APPLY: committed, POSTFLIGHT_OK');
  // 4. AFTER (Sol round 4 committed cases first, so a red run shows them with the chain's)
  const r4 = await round4();
  const after = chain(NEW_CHAIN);
  assert.ok(after.pass && r4.length === 0, `AFTER: the new chain or a round 4 case fails: ${after.pass ? '' : after.fail} ${r4.join('; ')}`);
  console.log('[case] 4r AFTER (Sol r4): a create and a service_role credit of one order both finish (no deadlock); an all-unbilled return closes at $0 in its own transaction');
  console.log('[case] 4a AFTER: every case passes (1-11 A2; 12-41 the Sol round 1-4 fixes, each red on A2 before its fix): $46.80 billed credits $93.60; a picked line credits from that line and an over-pick is refused; a return across two invoices credits each line its own rate ($193.20, then $93.60, together what was billed); after a credited $100 lot one unit credits its own $110 (or $50) lot; a split payer credits its own line; one taxed lot; never more than paid; units on a draft wait; damaged without the tick does not restock; an older order-price return on a line billed at two prices is priced from its line at receive');
  covering('AFTER', passedBefore);
  console.log('[case] 4b AFTER: every covering chain that passed before still passes');
  expectTaxChainAfter();
  // 5. RE-APPLY
  const again = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/cand.sql'], { allowFailure: true });
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /RETURN_CREDIT_INVOICE_LINE_PREFLIGHT: already applied/);
  console.log('[case] 5 RE-APPLY: refused by the preflight');
  // 6. ROLLBACK (Sol r1 H7): refused while an open return is priced from invoice lines; it runs once that return is done.
  const { admin } = USERS;
  psql(`BEGIN;\n${claims(admin)}
    DO $s$
    DECLARE v_order uuid; v_delivery uuid; v_inv uuid; v_ret uuid;
    BEGIN
      INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
        VALUES ('A2-ROLLBACK-OPEN', '${pid('c1')}', CURRENT_DATE, 'confirmed', '${admin}') RETURNING id INTO v_order;
      PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
      INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
        total_units_needed, total_price, quantity_delivered, quantity_remaining)
        VALUES (v_order, '${pid('f1')}', '[PROVER] A2 open return', 'gal', 46.80, 24, 10, 468.00, 0, 10);
      PERFORM set_config('app.crx_below_cost_operation', '', true);
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        VALUES ('A2-ROLLBACK-OPEN', v_order, '${pid('c1')}', 'scheduled', CURRENT_DATE, '${admin}') RETURNING id INTO v_delivery;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_delivery, oi.id, oi.product_id, 10, 'gal' FROM order_items oi WHERE oi.order_id = v_order;
      PERFORM confirm_delivery(v_delivery, '${admin}', 'a2-rb-confirm');
      PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', '${admin}', NULL, NULL, NULL,
        'a2-rb-complete', NULL, 'no_proof', 'Real-schema proof; A2 rollback with an open return');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      SELECT id INTO v_inv FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo';
      PERFORM post_invoice(v_inv, _invoice_post_version(v_inv), 'a2-rb-post');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      v_ret := (create_return(jsonb_build_object('customer_id', '${pid('c1')}', 'order_id', v_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 2, 'condition', 'unopened'))
           FROM order_items oi WHERE oi.order_id = v_order), 'a2-rb-ret') ->> 'return_id')::uuid;
    END $s$;
    COMMIT;`);
  const openId = scalar(`SELECT r.id FROM returns r JOIN orders o ON o.id = r.order_id WHERE o.order_number = 'A2-ROLLBACK-OPEN';`);
  assert.ok(openId, 'ROLLBACK: the open return fixture was not committed');
  const rollbackSql = `BEGIN;
    -- (Sol r2 H10) no return line can start or change while the guard decides; (Sol r3 #13) returns first, the table
    -- every return writer locks a row of before it touches the line tables, so the rollback never deadlocks with one
    LOCK TABLE public.returns IN EXCLUSIVE MODE;
    LOCK TABLE public.return_items, public.return_item_sources IN SHARE ROW EXCLUSIVE MODE;
    DO $g$ BEGIN
      IF EXISTS (SELECT 1 FROM public.return_items ri JOIN public.returns r ON r.id = ri.return_id
                  WHERE ri.priced_from = 'invoice_lines' AND r.deleted_at IS NULL AND r.credit_invoice_id IS NULL
                    AND r.status NOT IN ('rejected', 'cancelled', 'credited')) THEN  -- (Sol r2 H9) $0-credited is done
        RAISE EXCEPTION 'RETURN_CREDIT_INVOICE_LINE_ROLLBACK_OPEN_RETURNS: finish or cancel every open return priced from invoice lines first';
      END IF;
    END $g$;
    ${oldBodies.join(';\n')};\n${HELPERS.map((h) => `DROP FUNCTION ${h};`).join('\n')}
    UPDATE public.return_items SET priced_from = 'billed_share' WHERE priced_from = 'invoice_lines';
    ALTER TABLE public.return_items DROP CONSTRAINT return_items_priced_from_check;
    ALTER TABLE public.return_items ADD CONSTRAINT return_items_priced_from_check CHECK (priced_from IN ('order_price', 'billed_share', 'unrecorded'));
    DROP TABLE public.return_item_sources;\nCOMMIT;`;
  const refused = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: rollbackSql, allowFailure: true });
  assert.notEqual(refused.status, 0, 'ROLLBACK: it must be refused while an open return is priced from invoice lines');
  assert.match(refused.stderr, /RETURN_CREDIT_INVOICE_LINE_ROLLBACK_OPEN_RETURNS/);
  assert.equal(scalar(`SELECT to_regclass('public.return_item_sources') IS NOT NULL;`), 't', 'ROLLBACK: a refused rollback changed something');
  console.log('[case] 6a ROLLBACK: refused while an open return is priced from invoice lines (it would be stranded)');
  psql(`BEGIN;\n${claims(admin)}\nSELECT cancel_return('${openId}', 'Real-schema proof: cancel before rollback', '${admin}', 'a2-rb-cancel');\nCOMMIT;`);
  psql(rollbackSql);
  assert.equal(md5s(), oldMd5, 'ROLLBACK: the bodies are not the pinned ones');
  expectBefore('ROLLBACK');
  assert.ok(chain(TAX_CHAIN).pass, 'ROLLBACK: #2066\'s chain must pass again');
  console.log('[case] 6 ROLLBACK: re-emitting the pinned bodies and dropping what A2 added restores the BEFORE behaviour');
  console.log('RETURN_CREDIT_INVOICE_LINE_PROOF_PASS');
}

try { await main(); } finally { if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
