#!/usr/bin/env node
/**
 * Real-schema proof for 20270409120000_bill_rest_minus_returns.sql (X9: a return comes off the units on no invoice
 * first, and Bill the rest subtracts them; Mason 26 Nov, Taha 30 Nov Q1).
 *
 * Builds the checked-in production baseline in a network-disabled PostgreSQL container, replays every migration before
 * the candidate (A2 included), then every later migration staging already has (#2763, M8) as X9 applies after them, seeds
 * invented users, two customers and a product, then:
 *   1. BEFORE: smoke-bill-rest-minus-returns.sql fails each X9 case (1-7, 9-12, 14-28) with its own words, none because its
 *      fixture failed; the guards (8, 13) pass; A2's own chain passes; the covering chains are recorded;
 *   2. AUTOCOMMIT: run statement by statement the file stops at its preflight and changes nothing;
 *   3. APPLY (committed): POSTFLIGHT_OK;
 *   4. AFTER: the X9 chain passes; A2's chain still passes; #2066's chain shows exactly what it showed before; every
 *      covering chain that passed before still passes;
 *   5. RE-APPLY: refused by the preflight;
 *   6. ROLLBACK: refused while a live return holds units that were on no invoice, and outside one transaction; then
 *      scripts/smoke/bill-rest-minus-returns-reverse.sql restores the A2 and A4 bodies and #2763's view byte for byte, and the BEFORE behaviour; a second reverse is refused; the candidate re-applies.
 *
 * Run: node scripts/smoke/prove-bill-rest-minus-returns-real-schema.mjs   (needs Docker; never touches live)
 * Prints BILL_REST_MINUS_RETURNS_PROOF_PASS on success. UNDO_PATHS_CONTAINER=<name> names the container.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { NAME, ROOT, USERS, buildContainer, claims, docker, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';

const CANDIDATE = '20270409120000_bill_rest_minus_returns.sql';
const SMOKE = path.join(ROOT, 'scripts', 'smoke');
const NEW_CHAIN = 'smoke-bill-rest-minus-returns.sql';
const A2_CHAIN = 'smoke-return-credit-invoice-line.sql';
const TAX_CHAIN = 'smoke-return-tax-change.sql';
const COVERING = ['smoke-split-payer-return-credit.sql', 'smoke-credit-tax-ledger.sql', 'smoke-sales-tax.sql',
  'smoke-standing-grower-discount.sql', 'smoke-billing-m4-switch.sql', 'smoke-return-credit-chain.sql',
  'smoke-cancel-return-chain.sql', 'smoke-supplier-pricing-phase3-return-policy.sql'];
const FUNCTIONS = [
  'public._return_store_lot_allocation_20270315(uuid,uuid)',
  'public._create_return_intent_impl_20260812(jsonb,jsonb,text)',
  'public.get_return_line_sources(uuid,uuid)',
  'public._return_price_from_invoice_lines_20270315(uuid,text)',
  'public._create_invoice_for_unbilled_delivery_impl_20260718(uuid,uuid,text,text,bigint,numeric)',
  'public._order_invoice_overbilling(uuid)',
];
const pid = (s) => `7e900000-0000-4000-8000-${String(s).padStart(12, '0')}`;
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const psqlFile = (file, flags) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags, '-f', file], { allowFailure: true });

// Each X9 case and the words its BEFORE failure must carry.
const RED = [
  ['1', /\(1\) the return of the 4 unbilled units is priced 18720 cents, want 0/, '10/6/4: the 4 are credited from the billed 6'],
  ['2', /\(2\) a return of 5 with 4 unbilled closed credited\/23400\/memo/, 'return 5: all 5 credited'],
  ['2b', /\(2b\) a return of 6 with 4 unbilled closed credited\/28080\/memo/, 'return 6: all 6 credited'],
  ['3', /\(3\) after 3 returned the deliveries have 2\.00\/9360 and 2\.00\/9360 left/, 'Bill the rest ignores the return'],
  ['4', /\(4\) Bill the rest drafted the 4 the screen read/, 'a stale Bill the rest click bills returned units'],
  ['5', /\(5\) an approved return of the 4 unbilled is priced 18720 and leaves 4\.00\/18720 to bill, want 0 and 0\.00\/0.*\(5\) Bill the rest drafted the 4 units an approved return holds \(20000 cents\)/, 'H4/H5: Bill the rest bills units an approved return holds'],
  ['6', /\(6\) two open returns of 4 are priced 18720 and 9360/, 'two returns both credited from the billed line'],
  ['7', /\(7\) after a cancelled return 4\.00\/18720 is left to bill and a new return of 4 is priced 18720/, 'a new return after a cancel credits billed units'],
  ['9', /\(9\) beside a whole-order invoice and a return of 0\.5 the screen reads 2\.0+ units for 6666/, '#2763 rounding case beside a return'],
  ['10', /\(10\) a rep's return of the 4 unbilled is priced 18720/, 'a rep return credits billed units'],
  ['11', /\(11\) the preview read failed: column "unbilled_first_qty" does not exist/, 'the preview cannot see the units taken first'],
  ['12', /\(12\) with 4 of 10 returned before any invoice the return closed credited\/0\/no memo and Create Invoice drafted 46800/, 'a first invoice bills returned units'],
  ['14', /\(14\) after the first return was cancelled the second closed credited\/18720\/memo/, 'a cancelled hold leaves the other return on billed units'],
  ['15', /\(15\) a return of 10 with 4 on a product-only draft was accepted/, 'a product-only draft does not hold the return'],
  ['16', /\(16\) a draft billed the 4 units a live return holds/, 'Sol r2 #2: a bill can include units a live return holds'],
  ['17', /\(17\) a draft billed the 4 units a settled \$0 return holds/, 'Sol r2 #4: a bill can include units a settled return holds'],
  ['18', /\(18\) a return of 10 with 4 on a draft other-unit line was accepted.*\(18\) a return of 10 with 4 on a posted product-only line was accepted/, 'Sol r2 #6: lines the allocator cannot credit are closed at $0'],
  ['19', /\(19\) right after the first return was cancelled the second is priced 9360 and 4\.00\/18720 is left to bill/, 'Sol r2 #3: a cancel leaves the freed units to Bill the rest'],
  ['20', /\(20\) the stale click drafted the 4 a return holds/, 'Sol r2 #10: a stale click is not told the scope changed'],
  ['21', /\(21\) a deleted delivery is refused with INVOICE_DELIVERY_LINEAGE_INVALID/, 'Sol r2 #11: a deleted delivery is refused only by the lineage trigger, after an invoice number is drawn'],
  ['22', /\(22\) a draft of 4 more on D2 was accepted, moving the hold to D1/, 'Sol r3 #3: a bill on one delivery moves a hold onto another'],
  ['23', /\(23\) a return picked from the posted line while 4 units are unbilled was accepted/, 'Sol r3 #2: a pick while unbilled units are free'],
  ['24', /\(24\) a return beside a line naming no order line was accepted/, 'Sol r3 #4: a line naming no order line for a product on two order lines'],
  ['25', /\(25\) a return 1 short of creditable lines was accepted/, 'Sol r3 #5: a return short of creditable lines closes at $0'],
  ['26', /\(26\) as a sales rep the view reads 4\.00 before the return and 4\.00 after/, 'Sol r3 #7: the rep reads the same rest as the office (red: no subtraction yet)'],
];
RED.push(['28', /\(28\) deleting then restoring a return of the 4 unbilled leaves 4\.00\/18720 then 4\.00\/18720/, 'HIGH #3: a restored return does not hold its units']);
RED.push(['27', /\(27\) Office reads 4\.00\/18720.* and its Bill the rest of 1 for 4680 is refused: UNBILLED_SCOPE_CHANGED/, 'M8: Office bills the rest with the held units not subtracted']);
const GUARDS = [['8', 'a split payer is credited on its own line'], ['13', 'a rep\'s picked return is held to the line\'s billed units']];
// A2's chain under X9: two cases built "an all-unbilled return" by first returning units A2 credited from the posted
// line; X9 takes those first returns off the unbilled units instead (Taha, 30 Nov Q1), so the later return is the one
// credited from the posted line. The totals are the same (20: 5 delivered, 2 billed, all 5 back: credited $93.60 in
// all either way). 40's deleted fixture (a state no RPC leaves) now holds billed units and takes A2's credit path for
// billed units, unchanged by X9. 16, 23 and 35 bill, through Bill the rest, the units an approved return holds (A2's
// "billed after the return was made" fixture): Bill the rest now subtracts approved returns (Taha, 30 Nov, option c),
// so it has nothing to bill there (UNBILLED_SCOPE_CHANGED: the screen's rest was taken), which is the point of option c
// (Sol r1 H4/H5). Nothing else in A2's chain may differ.
const NOTHING_TO_BILL = /^setup failed: UNBILLED_SCOPE_CHANGED: delivery (<order>|SMK-A2-\d+b?-\w+)'s billing changed since the screen read it \(nothing is left to bill now\)/;
const X9_CHANGES_A2 = {
  // 18 (Sol r2 #6): a draft line in another unit now holds a return, as the view and the order cap count it billed
  18: /^a draft line in another unit held the return: RETURN_UNITS_ON_DRAFT: /,
  16: NOTHING_TO_BILL,
  23: NOTHING_TO_BILL,
  35: NOTHING_TO_BILL,
  20: /^a return of only unbilled units is credited\/9360\/(<id>|[0-9a-f-]{36}), want credited at \$0 with a note and no memo$/,
  40: /^a deleted all-unbilled return got: closed: credited$/,
};

function seed() {
  seedUsers();
  // A second admin and rep, as A2's prover seeds them, so A2's chain has what it needs.
  for (const [user, role] of [[pid('a5'), 'admin'], [pid('a6'), 'sales_rep'], [pid('a7'), 'office']]) {
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${user}', '${user}@example.invalid',
      '{"full_name":"[PROVER] ${role} 2","role":"${role}"}'::jsonb) ON CONFLICT (id) DO NOTHING;`);
  }
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, created_at) VALUES
      ('${pid('c1')}', '[PROVER] X9 Farm', true, now() - interval '3 minutes'),
      ('${pid('c2')}', '[PROVER] X9 Landlord', true, now() - interval '2 minutes') ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active) VALUES
      ('${pid('f1')}', '[PROVER] X9 Herbicide', 'X9-1', 'liquid', 'gal', 'gal', 'oz', 'gal', 24, 30, 30, 30, 1, true)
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
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/chain.sql'], { input: lf(path.join(SMOKE, file)) });
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'],
    { input: 'BEGIN;\n\\i /tmp/chain.sql\nROLLBACK;\n', allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const errors = out.split(/\r?\n/).filter((l) => /ERROR:/.test(l));
  const pass = errors.length > 0 && /ERROR:\s+SMOKE_PASS_ROLLBACK\b/.test(errors.at(-1));
  return { pass, fail: pass ? '' : (/SMOKE_FAIL[^\n]*/.exec(out)?.[0] ?? /ERROR:[^\n]*/.exec(out)?.[0] ?? out.slice(-600)) };
}

function expectBefore(phase) {
  const r = chain(NEW_CHAIN);
  assert.ok(!r.pass, `${phase}: the X9 chain must fail before X9`);
  assert.match(r.fail, /^SMOKE_FAIL:/, `${phase}: the chain did not reach its cases: ${r.fail}`);
  const broken = [...r.fail.matchAll(/\((\d+b?)\) setup failed: [^;]*/g)].map((m) => m[0]);
  assert.deepEqual(broken, [], `${phase}: a fixture failed, so its case proves nothing: ${broken.join(' | ')}`);
  for (const [label, words, what] of RED) {
    assert.ok(words.test(r.fail), `${phase}: case ${label} (${what}) did not fail as expected: ${r.fail}`);
    console.log(`[case] ${phase} ${label} RED as expected (${what}): ${new RegExp(`\\(${label}\\) [^;]*`).exec(r.fail)?.[0]}`);
  }
  for (const [label, what] of GUARDS) {
    assert.ok(!new RegExp(`\\(${label}\\) `).test(r.fail), `${phase}: guard ${label} (${what}) must already pass: ${r.fail}`);
    console.log(`[case] ${phase} ${label} guard passes (${what})`);
  }
  const a2 = a2Fragments(chain(A2_CHAIN));
  if (a2Baseline === null) a2Baseline = a2;
  assert.deepEqual(a2, a2Baseline, `${phase}: A2's chain must show what it showed before the candidate`);
  console.log(`[case] ${phase} A2's chain: ${a2.size ? `fails only its staging baseline (${[...a2.keys()].join(', ')}; see note)` : 'passes'}`);
}

// A2's chain on staging after M8, M7 and the order rep (30 Nov) fails some of its own rep and closed-period fixtures
// before X9 is applied (its fixtures give a rep only the invoice, not the order; closing a period now refuses unposted
// invoices). Those are A2's (#2768) to adapt, not X9's: X9 is held to that baseline, plus its intended changes.
let a2Baseline = null;
const norm = (t) => t.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').replace(/SMK-A2-[\w-]+/g, '<order>').replace(/RMA-\d+-\d+/g, '<rma>')
  .replace(/\d+ unposted invoice\(s\)/g, 'N unposted invoice(s)');  // the chain's own drafts so far (X9 refuses some)
function a2Fragments(r) {
  if (r.pass) return new Map();
  const raw = r.fail.replace(/^SMOKE_FAIL:\s*/, '').replace(/;\s*$/, '').split(/;\s*(?=\(\d+b?\)\s)/).filter((e) => e.trim());
  const entries = raw.map((e) => /^\((\d+b?)\)\s+(.*)$/.exec(e.trim()));
  // (Sol r1 L18) every fragment is a numbered case: nothing unexpected is dropped
  assert.ok(entries.every(Boolean), `A2's chain has a failure that names no case: ${r.fail}`);
  const m = new Map();
  for (const [, label, text] of entries) m.set(label, [...(m.get(label) ?? []), norm(text)].sort().join(' | '));
  return m;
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

/** A2's chain after X9: only the documented X9 changes, every one of them. */
function expectA2ChainAfter() {
  const after = a2Fragments(chain(A2_CHAIN));
  const seen = new Set();
  for (const [label, text] of after) {
    if (a2Baseline.get(label) === text) continue;  // its staging baseline, unchanged by X9
    const want = X9_CHANGES_A2[label];
    assert.ok(want, `AFTER: A2 case ${label} changed in a way X9 does not intend: ${text}`);
    assert.match(text, want, `AFTER: A2 case ${label}: ${text}`);
    seen.add(label);
  }
  for (const label of a2Baseline.keys()) assert.ok(after.has(label), `AFTER: A2 case ${label} failed before X9 and passes after: check it`);
  const expected = Object.keys(X9_CHANGES_A2).filter((l) => !a2Baseline.has(l)).sort();
  assert.deepEqual([...seen].sort(), expected, `AFTER: A2's chain: expected exactly the X9 changes: ${[...after.entries()].join(' ; ')}`);
  console.log(`[case] 4b AFTER: A2's chain shows its staging baseline plus exactly the intended X9 changes (${expected.join(', ')})`);
}

/** #2066's chain shows A2's intended changes; what it shows must not move under X9. Case words only (ids differ). */
const taxChainShape = () => {
  const r = chain(TAX_CHAIN);
  return r.pass ? 'pass' : r.fail.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').replace(/SMK-[A-Z0-9-]+/g, '<order>');
};

const bodies = () => FUNCTIONS.map((f) => scalar(`SELECT md5(replace(prosrc, chr(13), '')) || ':' || proacl::text FROM pg_proc WHERE oid = '${f}'::regprocedure;`)).join(',');
const viewMd5 = () => scalar(`SELECT md5(pg_get_viewdef('public.delivery_billing_remainders'::regclass)) || ' ' || relacl::text
  FROM pg_class WHERE oid = 'public.delivery_billing_remainders'::regclass;`);

async function main() {
  buildContainer({ stopBefore: CANDIDATE });
  // Every migration after the candidate's stamp that staging already has (#2763's view, M8's Create Invoice): X9 is
  // restamped after them at merge, so they are applied first here too (the candidate is skipped by its ledger row).
  // (applied file by file: the replay's ledger keys by stamp, and two migrations share 20270315140000 until #2066 is
  // restamped at merge)
  const later = readdirSync(path.join(ROOT, 'supabase', 'migrations')).filter((f) => f.endsWith('.sql') && f > CANDIDATE).sort();
  for (const file of later) {
    docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/later.sql'], { input: lf(path.join(ROOT, 'supabase', 'migrations', file)) });
    const r = psqlFile('/tmp/later.sql', ['-1']);
    assert.equal(r.status, 0, `${file} did not apply before the candidate: ${r.stdout}\n${r.stderr}`);
  }
  if (later.length) console.log(`[prover] applied first, as staging has them: ${later.join(', ')}`);
  assert.equal(scalar(`SELECT to_regprocedure('public.is_billing_staff()') IS NOT NULL
    AND md5(pg_get_viewdef('public.delivery_billing_remainders'::regclass)) = '7f5c5cc4fe83876a30fb37b8f0acb113';`), 't',
  'M8 and #2763 must be applied before the candidate');
  seed();
  // 1. BEFORE
  expectBefore('BEFORE');
  const passedBefore = covering('BEFORE');
  const taxBefore = taxChainShape();
  const oldBodies = bodies();
  const oldView = viewMd5();
  assert.match(oldView, /^7f5c5cc4fe83876a30fb37b8f0acb113 /, 'BEFORE: the view must be #2763\'s');
  // 2. AUTOCOMMIT
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/cand.sql'], { input: lf(path.join(ROOT, 'supabase', 'migrations', CANDIDATE)) });
  const auto = psqlFile('/tmp/cand.sql', []);
  assert.notEqual(auto.status, 0);
  assert.match(`${auto.stdout}\n${auto.stderr}`, /BILL_REST_MINUS_RETURNS_NOT_IN_TRANSACTION|"pg_temp\.bill_rest_minus_returns_tx" does not exist/);
  assert.equal(bodies(), oldBodies, 'AUTOCOMMIT: a function changed');
  assert.equal(viewMd5(), oldView, 'AUTOCOMMIT: the view changed');
  console.log('[case] 2 AUTOCOMMIT: run statement by statement, the file stops at its preflight and changes nothing');
  // 2b. RECONCILE (Sol r3 #6): returns made under A2 hold units on no invoice without a pin. One whose units the sale has
  // billed since stops the apply by name, changing nothing; once it is reviewed (cancelled) the apply runs, and pins the
  // other (still unbilled) to its delivery.
  const a2Era = (tag, billAfter) => {
    psql(`BEGIN;\n${claims(USERS.admin)}
      DO $s$
      DECLARE v_order uuid; v_delivery uuid;
      BEGIN
        INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
          VALUES ('${tag}', '${pid('c1')}', CURRENT_DATE, 'confirmed', '${USERS.admin}') RETURNING id INTO v_order;
        PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
        INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
          total_units_needed, total_price, quantity_delivered, quantity_remaining)
          VALUES (v_order, '${pid('f1')}', '[PROVER] X9 A2-era', 'gal', 46.80, 24, 10, 468.00, 0, 10);
        PERFORM set_config('app.crx_below_cost_operation', '', true);
        INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
          VALUES ('${tag}', v_order, '${pid('c1')}', 'scheduled', CURRENT_DATE, '${USERS.admin}') RETURNING id INTO v_delivery;
        INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
          SELECT v_delivery, oi.id, oi.product_id, 10, 'gal' FROM order_items oi WHERE oi.order_id = v_order;
        PERFORM confirm_delivery(v_delivery, '${USERS.admin}', '${tag}-confirm');
        PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', '${USERS.admin}', NULL, NULL, NULL,
          '${tag}-complete', NULL, 'no_proof', 'Real-schema proof; X9 reconcile');
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
        UPDATE invoices SET status = 'cancelled' WHERE order_id = v_order;  -- fixture only: its draft voided
        PERFORM create_return(jsonb_build_object('customer_id', '${pid('c1')}', 'order_id', v_order, 'reason', 'damaged'),
          (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 4, 'condition', 'unopened'))
             FROM order_items oi WHERE oi.order_id = v_order), '${tag}-ret');
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
        IF ${billAfter} THEN
          PERFORM create_invoice_for_unbilled_delivery(v_delivery, '${USERS.admin}', '${tag}-new');
          SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
        END IF;
      END $s$;
      COMMIT;`);
    return scalar(`SELECT r.id || ' ' || r.return_number FROM returns r JOIN orders o ON o.id = r.order_id WHERE o.order_number = '${tag}';`).split(' ');
  };
  const [billedId, billedNumber] = a2Era('X9-A2ERA-BILLED', true);
  const [heldA2Id] = a2Era('X9-A2ERA-HELD', false);
  const stopped = psqlFile('/tmp/cand.sql', ['-1']);
  assert.notEqual(stopped.status, 0, 'RECONCILE: the apply must stop on an A2-era return whose units were billed since');
  assert.match(stopped.stderr, new RegExp(`BILL_REST_MINUS_RETURNS_RECONCILE: these returns hold units on no invoice that the sale has billed since: ${billedNumber}\\.`));
  assert.equal(bodies(), oldBodies, 'RECONCILE: a stopped apply changed a function');
  assert.equal(viewMd5(), oldView, 'RECONCILE: a stopped apply changed the view');
  psql(`BEGIN;\n${claims(USERS.admin)}\nSELECT cancel_return('${billedId}', 'Real-schema proof: reviewed before X9', '${USERS.admin}', 'x9-reconcile-cancel');\nCOMMIT;`);
  console.log(`[case] 2b RECONCILE: an A2-era return whose units were billed since stops the apply by name (${billedNumber}), changing nothing; once reviewed the apply runs`);
  // 3. APPLY
  const applied = psqlFile('/tmp/cand.sql', ['-1']);
  assert.equal(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);
  assert.match(applied.stderr, /BILL_REST_MINUS_RETURNS_POSTFLIGHT_OK/);
  assert.equal(viewMd5().split(' ')[1], oldView.split(' ')[1], 'APPLY: the view\'s grants changed');
  assert.equal(scalar(`SELECT coalesce(sum(h.quantity), 0)::numeric(12,2) || '/' || (SELECT coalesce(sum(r.unbilled_qty), 0)::numeric(12,2)
      FROM delivery_billing_remainders r JOIN returns rr ON rr.order_id = r.order_id WHERE rr.id = '${heldA2Id}')
    FROM return_item_holds h JOIN return_items ri ON ri.id = h.return_item_id WHERE ri.return_id = '${heldA2Id}';`), '4.00/6.00',
  'APPLY: the A2-era return of 4 unbilled units is pinned and Bill the rest offers the other 6');
  psql(`BEGIN;\n${claims(USERS.admin)}\nSELECT cancel_return('${heldA2Id}', 'Real-schema proof: cleanup', '${USERS.admin}', 'x9-a2era-held-cancel');\nCOMMIT;`);
  console.log('[case] 3b APPLY: an A2-era return of unbilled units is pinned at apply (4 held, Bill the rest offers 6)');
  console.log('[case] 3 APPLY: committed, POSTFLIGHT_OK, the view keeps its grants');
  // 4. AFTER
  const after = chain(NEW_CHAIN);
  assert.ok(after.pass, `AFTER: the X9 chain fails: ${after.fail}`);
  console.log('[case] 4a AFTER: every X9 case passes (1-28): 10/6/4 returns $0 and leaves nothing to bill; 5 and 6 credit 1 and 2 from the posted line; returns come off the newest delivery first; a stale Bill the rest is refused and the new rest drafts; an approved return holds its units off Bill the rest (H4/H5: no rest bill at another rate, no draft to void); two returns never take the same units; a cancel gives them back; a split payer is unchanged; #2763\'s order_rest_cents agree; a rep\'s limit holds, with a pick too; the preview reads the units taken first; a first invoice leaves out returned units; a cancelled hold frees the units for another return; a product-only draft holds a return; no bill from any path includes units a live or settled return holds; a cancel hands the freed units to the other return at once; a stale click gets UNBILLED_SCOPE_CHANGED; a deleted delivery is never invoiced; a hold is pinned to its delivery; a pick while units are unbilled, a line naming no order line for a product on two lines and a return short of creditable lines are refused (credit by hand); a sales rep reads the rest the office reads; Office (M8) bills the rest with held units subtracted and reads only totals; a restored return holds its units again');
  expectA2ChainAfter();
  assert.equal(taxChainShape(), taxBefore, 'AFTER: #2066\'s chain changed under X9');
  console.log('[case] 4c AFTER: #2066\'s chain shows exactly what it showed before X9');
  covering('AFTER', passedBefore);
  console.log('[case] 4d AFTER: every covering chain that passed before still passes');
  const afterBodies = bodies();
  // 5. RE-APPLY
  const again = psqlFile('/tmp/cand.sql', ['-1']);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /BILL_REST_MINUS_RETURNS_PREFLIGHT: already applied/);
  console.log('[case] 5 RE-APPLY: refused by the preflight');
  // 6. ROLLBACK (Sol r1 H7): refused while a live return holds units that were on no invoice; runs once it is settled.
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/rev.sql'], { input: lf(path.join(SMOKE, 'bill-rest-minus-returns-reverse.sql')) });
  psql(`BEGIN;\n${claims(USERS.admin)}
    DO $s$
    DECLARE v_order uuid; v_delivery uuid; v_inv uuid; v_ret uuid;
    BEGIN
      INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
        VALUES ('X9-ROLLBACK-HELD', '${pid('c1')}', CURRENT_DATE, 'confirmed', '${USERS.admin}') RETURNING id INTO v_order;
      PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
      INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
        total_units_needed, total_price, quantity_delivered, quantity_remaining)
        VALUES (v_order, '${pid('f1')}', '[PROVER] X9 held', 'gal', 46.80, 24, 10, 468.00, 0, 10);
      PERFORM set_config('app.crx_below_cost_operation', '', true);
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        VALUES ('X9-ROLLBACK-HELD', v_order, '${pid('c1')}', 'scheduled', CURRENT_DATE, '${USERS.admin}') RETURNING id INTO v_delivery;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_delivery, oi.id, oi.product_id, 10, 'gal' FROM order_items oi WHERE oi.order_id = v_order;
      PERFORM confirm_delivery(v_delivery, '${USERS.admin}', 'x9-rb-confirm');
      PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', '${USERS.admin}', NULL, NULL, NULL,
        'x9-rb-complete', NULL, 'no_proof', 'Real-schema proof; X9 rollback with a held return');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      SELECT id INTO v_inv FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo';
      PERFORM save_invoice(
        (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = v_inv),
        (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
            'description', ii.description, 'quantity', 6, 'unit_price_cents', ii.unit_price_cents,
            'extended_cents', 6 * ii.unit_price_cents, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
           FROM invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL), 'x9-rb-short');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM post_invoice(v_inv, _invoice_post_version(v_inv), 'x9-rb-post');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM create_return(jsonb_build_object('customer_id', '${pid('c1')}', 'order_id', v_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 4, 'condition', 'unopened'))
           FROM order_items oi WHERE oi.order_id = v_order), 'x9-rb-ret');
    END $s$;
    COMMIT;`);
  const heldId = scalar(`SELECT r.id FROM returns r JOIN orders o ON o.id = r.order_id WHERE o.order_number = 'X9-ROLLBACK-HELD';`);
  assert.ok(heldId, 'ROLLBACK: the held return fixture was not committed');
  const refused = psqlFile('/tmp/rev.sql', ['-1']);
  assert.notEqual(refused.status, 0, 'ROLLBACK: it must be refused while a return holds units that were on no invoice');
  assert.match(refused.stderr, /BILL_REST_MINUS_RETURNS_REVERSE_HELD_UNITS/);
  assert.equal(bodies(), afterBodies, 'ROLLBACK: a refused reverse changed something');
  const autoRev = psqlFile('/tmp/rev.sql', []);
  assert.notEqual(autoRev.status, 0, 'ROLLBACK: the reverse must refuse to run outside one transaction');
  assert.equal(bodies(), afterBodies, 'ROLLBACK: an autocommit reverse changed something');
  console.log('[case] 6a ROLLBACK: refused while a return holds units that were on no invoice (Bill the rest would bill them again), and outside one transaction');
  psql(`BEGIN;\n${claims(USERS.admin)}\nSELECT cancel_return('${heldId}', 'Real-schema proof: cancel before rollback', '${USERS.admin}', 'x9-rb-cancel');\nCOMMIT;`);
  const back = psqlFile('/tmp/rev.sql', ['-1']);
  assert.equal(back.status, 0, `${back.stdout}\n${back.stderr}`);
  assert.match(back.stderr, /BILL_REST_MINUS_RETURNS_REVERSE_OK/);
  assert.equal(bodies(), oldBodies, 'ROLLBACK: the A2 bodies are not restored byte for byte');
  assert.equal(viewMd5(), oldView, 'ROLLBACK: #2763\'s view and grants are not restored');
  assert.equal(scalar(`SELECT count(*) FROM pg_proc WHERE proname LIKE '%_20270317' AND pronamespace = 'public'::regnamespace AND proname LIKE '_return_%';`), '0', 'ROLLBACK: an X9 helper is left');
  assert.equal(scalar(`SELECT count(*) FROM pg_trigger WHERE tgname = 'zz_return_frees_units_reprice_peers';`), '0', 'ROLLBACK: the X9 trigger is left');
  assert.match(psqlFile('/tmp/rev.sql', ['-1']).stderr, /BILL_REST_MINUS_RETURNS_REVERSE_DRIFT/, 'a second reverse must be refused');
  expectBefore('ROLLBACK');
  assert.equal(taxChainShape(), taxBefore, 'ROLLBACK: #2066\'s chain differs');
  console.log('[case] 6 ROLLBACK: the reverse restores the A2 bodies and #2763\'s view byte for byte and the BEFORE behaviour; a second reverse is refused');
  const reapplied = psqlFile('/tmp/cand.sql', ['-1']);
  assert.match(reapplied.stderr, /BILL_REST_MINUS_RETURNS_POSTFLIGHT_OK/, 'the candidate re-applies after the reverse');
  assert.ok(chain(NEW_CHAIN).pass, 'RE-APPLY after reverse: the X9 chain fails');
  console.log('[case] 7 the candidate re-applies after the reverse and the X9 chain passes again');
  console.log('BILL_REST_MINUS_RETURNS_PROOF_PASS');
}

try { await main(); } finally { if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
