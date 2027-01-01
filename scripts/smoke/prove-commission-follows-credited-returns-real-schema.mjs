#!/usr/bin/env node
/**
 * (First written by Muhammad Taha Khan on taha/commission-credited-returns; carried onto Dev 2027-01-01.)
 * Real-schema proof for 20270508150000_commission_follows_credited_returns.sql (a credited return reduces the rep's
 * commission; Mason, 3 Dec: "10 ordered, 6 billed, 2 returned → commission on 4", before M16 payouts).
 *
 * Builds the checked-in production baseline in a network-disabled PostgreSQL container, replays every migration before
 * the candidate, seeds invented users, two customers and two products, then:
 *   1. BEFORE: smoke-commission-follows-returns.sql fails each return case (A-H, J, L-N, P-AF, AH-AJ) with its own words, none
 *      because its fixture failed; the controls (I, K, O, AG) pass; the covering chains are recorded;
 *   2. AUTOCOMMIT: run statement by statement the file stops at its preflight and changes nothing; CLOSED MONTH: with
 *      today's month closed the backfill's take-backs have nowhere to land, so the apply stops (check_period_open);
 *   3. APPLY (one message, committed) while a month close is under way and a writer holds the credited sale's row lock and
 *      then writes its commission rows, with default grants to an extra login: no deadlock, POSTFLIGHT_OK; every sale
 *      credited before it is settled by the backfill, its take-back dated today;
 *   4. AFTER: the chain passes; every covering chain shows exactly what it showed before;
 *   5. ROLES: a rep reads returned_cents on his own rows; the helpers are not callable by anon or authenticated; an
 *      admin's credit through the API role moves the rows;
 *   6. ATTACK: credit vs post on the same sale (both orders), two credits at once, a void vs a new credit, a replayed
 *      credit and a replayed void: no deadlock, and the cents are the same as one after the other; a credit naming no
 *      sale on its header or lines, voided, puts its sale's commission back; CLOSED MONTH: Cancel Remaining after the credit's month closed, the rows replaced as Fix Delivery replaces them,
 *      each leave that month exactly as it was, the change landing in the open month; a hard delete is refused;
 *      the reverse then stops by name on the closed month's take-back; with today's month closed a change to a
 *      take-back is refused and nothing moves;
 *   7. RE-APPLY: refused by the preflight;
 *   8. ROLLBACK: the reverse script refuses outside one transaction, then restores M4's bodies byte for byte, the rows
 *      before returns and the BEFORE behaviour; a second reverse is refused; the candidate re-applies and passes.
 *
 * Run: node scripts/smoke/prove-commission-follows-credited-returns-real-schema.mjs   (needs Docker; never touches live)
 * Prints COMMISSION_FOLLOWS_RETURNS_PROOF_PASS on success. UNDO_PATHS_CONTAINER=<name> names the container;
 * CRX_PROVER_REUSE=1 reuses a container already built to the candidate (and seeded); CRX_PROVER_KEEP_CONTAINER=1 keeps it.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NAME, ROOT, USERS, applyAsOneMessage, buildContainer, claims, docker, id, psql, removeContainer, scalar, seedUsers } from './undo-paths/harness.mjs';

const CANDIDATE = '20270508150000_commission_follows_credited_returns.sql';
const CAND_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const SMOKE = path.join(ROOT, 'scripts', 'smoke');
const NEW_CHAIN = 'smoke-commission-follows-returns.sql';
const REVERSE = 'commission-follows-credited-returns-reverse.sql';
const REUSE = process.env.CRX_PROVER_REUSE === '1';
const RUN = Date.now().toString(36);
// Payouts are off until M16; M4's own chain needs them on, so it runs with the switch flipped inside its rollback.
const PAYOUTS_ON = `CREATE OR REPLACE FUNCTION public._commission_payouts_enabled() RETURNS boolean LANGUAGE sql STABLE
  SET search_path TO 'pg_catalog', 'pg_temp' AS $f$ SELECT true $f$;`;
const COVERING = [
  ['smoke-commission-after-discount.sql', PAYOUTS_ON],
  ['smoke-return-credit-invoice-line.sql', ''],
  ['smoke-bill-rest-minus-returns.sql', ''],
  ['smoke-split-payer-return-credit.sql', ''],
  ['smoke-return-tax-change.sql', ''],
  ['smoke-return-credit-chain.sql', ''],
  ['smoke-cancel-return-chain.sql', ''],
  ['smoke-billing-m4-switch.sql', ''],
];
const FUNCTIONS = [
  'public._settle_order_commission_20270306(uuid)',
  'public._report_commission_cents_20270203(date,date)',
];
const M4_BODIES = 'f5c2e4236728a2748127ebf285efe198,cab4541d7dfad65ba21d183c9795653e';
const ADMIN = USERS.admin;
const REP = USERS.rep;
const REP2 = id('b2');
const CUST = id('c1');
const PROD = id('f1');
const lf = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const psqlFile = (file, flags) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags, '-f', file], { allowFailure: true });

// Each return case and the words its BEFORE failure must carry (staging: rows and the P&L never see the return).
const RED = [
  ['A', /\(A\) 10\/6\/2: after 20 of the 60 billed came back, want 192\.00\/128\.00\|320\.00 earned 16000, got 240\.00\/160\.00\|400\.00 earned 24000/, 'Mason\'s 10/6/2'],
  ['B', /\(B\) discounted 60 billed, 20 returned: want 144\.00\/96\.00\|240\.00 earned 12000, got 180\.00\/120\.00\|300\.00/, 'M4 standing discount'],
  ['C', /\(C\) Cancel Remaining after the return: want 96\.00\/64\.00\|160\.00 earned 16000, got 144\.00\/96\.00\|240\.00/, 'Cancel Remaining after a return'],
  ['D', /\(D\) 10 of 100 returned: want 216\.00\/144\.00\|360\.00, got 240\.00\/160\.00\|400\.00/, 'partial returns'],
  ['E', /\(E\) paid, then 25 returned: want 180\.00\/120\.00\|300\.00, got 240\.00\/160\.00\|400\.00/, 'return after payment'],
  ['F', /\(F\) 20 of 100 returned: want 192\.00\/128\.00\|320\.00, got 240\.00\/160\.00\|400\.00/, 'voided return'],
  ['G', /\(G\) Bill Split, payer 2 returned 20: want 320\.00\|320\.00 earned 32000, got 400\.00\|400\.00 earned 40000/, 'Bill Split payer'],
  ['H', /\(H\) closed month: want 192\.00\/128\.00\|320\.00 closed month 0 open month -8000, got 240\.00\/160\.00\|400\.00 closed month 0 open month 0/, 'closed month (M7)'],
  ['J', /\(J\) the credit replayed: want 192\.00\/128\.00\|320\.00 memos \d+, got 240\.00\/160\.00\|400\.00/, 'replay'],
  ['L', /\(L\) 60 billed at \$12, 20 returned: want 192\.00\/128\.00\|320\.00 earned 19200, got 240\.00\/160\.00\|400\.00 earned 28800/, 'billed above the booking'],
  ['N', /\(N\) 5¢ at 56\/33\/11, 4 of 5 returned: want 0\.01\/0\.00\/0\.00\|0\.01 lowest 0\.00, got 0\.03\/0\.02\/0\.00\|0\.05 lowest 0\.00/, 'cents: no row below zero'],
  ['M', /\(M\) a row paid before the return: want 240\.00\/128\.00\|400\.00 earned 32000, got 240\.00\/160\.00\|400\.00 earned 40000/, 'a row paid before the return'],
  ['Q', /\(Q\) the 60% row alone, 50 of 100 returned: want 120\.00\|200\.00, got 240\.00\|400\.00/, 'a live set under 100%'],
  ['R', /\(R\) 60 at \$20 all returned, 40 kept at \$10: want 96\.00\/64\.00\|160\.00 earned 16000, got 240\.00\/160\.00\|400\.00 earned 40000/, 'the kept product keeps its commission'],
  ['T', /\(T\) Cancel Remaining at the same amounts: want 144\.00\/96\.00\|240\.00 earned 24000, got 192\.00\/128\.00\|320\.00 earned 32000/, 'Cancel Remaining at the same amounts'],
  ['U', /\(U\) the kept 40 billed next month: want 96\.00\/64\.00\|160\.00 this month 0 next month 16000, got 240\.00\/160\.00\|400\.00 this month 40000 next month 0/, 'billing dated next month'],
  ['P', /\(P\) 10% off, the 60% row paid, 20 of 100 returned: want 180\.00\/96\.00 earned 24000, got 180\.00\/120\.00 earned 30000/, 'a discounted sale with a row already paid'],
  ['V', /\(V\) 2\.5 of 20 gal back: want 16\.62\|16\.62 other 166\.40\|166\.40 earned 1662, got 19\.00\|19\.00 other 166\.40\|166\.40 earned 1900/, 'the season simulation sale'],
  ['W', /\(W\) 2\.5 of 20 gal back: want 8\.31\/8\.31\|16\.62 other 83\.20\/83\.20\|166\.40 earned 1662, got 9\.50\/9\.50\|19\.00/, 'the same, two reps'],
  ['X', /\(X\) 10% back: want 0\.09 earned 9, got 0\.10 earned 10;.*\(X\) all back: want 0\.00\/0\.00\|0\.00 earned 0, got 0\.05\/0\.05\|0\.10 earned 10/, 'the reports move by the rows\' own cents'],
  ['Y', /\(Y\) 33 billed, all 33 back: want 160\.80\/107\.20\|268\.00 earned 0, got 240\.00\/160\.00\|400\.00 earned 13200/, 'part-billed, everything billed returned'],
  ['Z', /\(Z\) a writer's base, returned: want 96\.00 on 200, 128\.00 on 320\.00, got 120\.00 on 200, 160\.00 on 400/, 'a writer\'s own base'],
  ['AA', /\(AA\) 100 at \$8, 50 back: want 120\.00\/80\.00\|200\.00 earned 16000, got 240\.00\/160\.00\|400\.00 earned 32000;.*\(AA\) 100 at \$8, all back: want 0\.00\/0\.00\|0\.00 earned 0, got 240\.00/, 'billed in full below the booking'],
  ['AB', /\(AB\) 100 at \$12, 16 back: want 201\.60\/134\.40\|336\.00 earned 33600, got 240\.00\/160\.00\|400\.00 earned 40000/, 'billed in full above the booking'],
  ['AC', /\(AC\) an eighth back: want 0\.41\/0\.09\/0\.09\|0\.59 earned 59, got 0\.48\/0\.10\/0\.10\|0\.68 earned 68/, 'three reps to the cent'],
  ['AD', /\(AD\) 20 back, paid, 10 more back: want 144\.00\/84\.00 earned 21000, got 180\.00\/120\.00 earned 30000/, 'a row paid between two returns'],
  ['AE', /\(AE\) rounded lines, all back: want 0\.00\/0\.00\|0\.00 earned 0, got 4\.30\/2\.86\|7\.16 earned 716/, 'line totals rounded up'],
  ['AF', /\(AF\) the cheaper-billed line back: want 105\.60\/70\.40\|176\.00 earned 17600, got 211\.20\/140\.80\|352\.00 earned 31680/, 'lines repriced differently'],
  ['AH', /\(AH\) a twelfth back: want 4\.45\|4\.86 earned 445, got 4\.86\|4\.86 earned 486/, 'an exact half cent'],
  ['AI', /\(AI\) 13\.39 of 120\.01 back: want 329\.46\|370\.83 earned 32946, got 370\.83\|370\.83 earned 37083/, 'a hair under a half cent'],
  ['AJ', /\(AJ\) 25 of 50\.00001 back: want 158\.40\/105\.60\|264\.00 earned 26400, got 211\.20\/140\.80\|352\.00 earned 35200/, 'a line ordered with more decimals than an invoice holds'],
  ['S', /\(S\) a legacy \$120\.00 row, 20 of 100 returned: want 96\.00\/128\.00\|320\.00, got 120\.00\/160\.00\|400\.00/, 'a writer\'s row is not re-based'],
];
const GUARDS = [['I', 'a $0 return of unbilled units (X9) moves nothing'], ['K', 'a sale with no return is never touched'],
  ['O', 'a report range ending before it starts earns nothing'], ['AG', 'a voided credit leaves the reports whole']];

function seed() {
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${REP2}', 'cr-rep2@example.invalid', '{"full_name":"[PROVER] Rep 2","role":"sales_rep"}'::jsonb),
      ('${id('b5')}', 'cr-admin2@example.invalid', '{"full_name":"[PROVER] Admin 2","role":"admin"}'::jsonb),
      ('${id('b7')}', 'cr-office@example.invalid', '{"full_name":"[PROVER] Office","role":"office"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;`);
  // f1 is the chain's $6/Gal product; f3 its $6.96/Gal one (the season simulation's sale); f2 (a day older) is the product A2's and X9's chains pick.
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, created_at) VALUES
      ('${CUST}', '[PROVER] CRT Farm', true, now() - interval '3 minutes'),
      ('${id('c2')}', '[PROVER] CRT Landlord', true, now() - interval '2 minutes') ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active, created_at) VALUES
      ('${PROD}', '[PROVER] CRT Herbicide', 'CRT-1', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 6, 10, 10, 10, 1, true, now()),
      ('${id('f2')}', '[PROVER] CRT A2 Herbicide', 'A2-1', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 24, 30, 30, 30, 1, true, now() - interval '1 day'),
      ('${id('f3')}', '[PROVER] CRT Season Herbicide', 'CRT-3', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 6.96, 7.91, 7.91, 7.91, 1, true, now())
      ON CONFLICT (id) DO NOTHING;
    UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      SELECT p.id, 'Main Warehouse', p.inventory_unit, 100000, 0, 0 FROM public.products p
       WHERE p.id IN ('${PROD}', '${id('f2')}', '${id('f3')}') AND NOT EXISTS (SELECT 1 FROM public.inventory i WHERE i.product_id = p.id);
    SET session_replication_role = origin;`, { user: 'supabase_admin' });
}

/** Run a chain file in a rolled-back transaction (with `pre` run first, inside it). */
function chain(file, pre = '') {
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/chain.sql'], { input: lf(path.join(SMOKE, file)) });
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q'],
    { input: `BEGIN;\n${pre}\n\\i /tmp/chain.sql\nROLLBACK;\n`, allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const errors = out.split(/\r?\n/).filter((l) => /ERROR:/.test(l));
  const pass = errors.length > 0 && /ERROR:\s+SMOKE_PASS_ROLLBACK\b/.test(errors.at(-1));
  return { pass, fail: pass ? '' : (/SMOKE_FAIL[^\n]*/.exec(out)?.[0] ?? errors[0] ?? out.slice(-600)) };
}

function expectBefore(phase) {
  const r = chain(NEW_CHAIN);
  assert.ok(!r.pass, `${phase}: the chain must fail before the candidate`);
  assert.match(r.fail, /^SMOKE_FAIL:/, `${phase}: the chain did not reach its cases: ${r.fail}`);
  const broken = [...r.fail.matchAll(/\(([A-Z]{1,2})\) setup failed: [^;]*/g)].map((m) => m[0]);
  assert.deepEqual(broken, [], `${phase}: a fixture failed, so its case proves nothing: ${broken.join(' | ')}`);
  for (const [label, words, what] of RED) {
    assert.match(r.fail, words, `${phase}: case ${label} (${what}) did not fail as expected: ${r.fail}`);
    console.log(`[case] ${phase} ${label} RED as expected (${what}): ${new RegExp(`\\(${label}\\) [^;]*`).exec(r.fail)?.[0]}`);
  }
  for (const [label, what] of GUARDS) {
    assert.ok(!new RegExp(`\\(${label}\\) `).test(r.fail), `${phase}: control ${label} (${what}) must already pass: ${r.fail}`);
    console.log(`[case] ${phase} ${label} control passes (${what})`);
  }
}

// A covering chain's outcome without run-specific ids, numbers and suffixes, so BEFORE and AFTER compare as text.
const norm = (t) => t.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')
  .replace(/\b(SMK|RMA|INV|CM|CRT)-[\w-]+/g, '<no>').replace(/\b(?=[0-9]*[a-f])[0-9a-f]{8}\b/g, '<sfx>')  // a suffix has a letter; an amount never
  .replace(/(\[SMOKE\] [A-Za-z][\w ]*?) [0-9]{8}(?= —)/g, '$1 <sfx>');  // an all-digit suffix after a fixture name
function covering(phase, before) {
  const seen = new Map();
  for (const [file, pre] of COVERING) {
    const r = chain(file, pre);
    const shape = r.pass ? 'pass' : norm(r.fail);
    seen.set(file, shape);
    if (before) assert.equal(shape, before.get(file), `${phase}: ${file} differs from what it showed before the candidate`);
    console.log(`[prover] ${phase}: ${file}: ${r.pass ? 'passes' : `fails as on staging: ${shape.slice(0, 160)}`}`);
  }
  return seen;
}

const bodies = () => scalar(`SELECT string_agg(md5(replace(prosrc, chr(13), '')), ',' ORDER BY oid::regprocedure::text)
  FROM pg_proc WHERE oid IN (${FUNCTIONS.map((f) => `'${f}'::regprocedure`).join(', ')});`);
const rows = (order) => scalar(`SELECT string_agg(to_char(commission_amount, 'FM999990.00') || '+' || returned_cents, '/'
    ORDER BY split_percentage DESC, recipient) || '|' || string_agg(DISTINCT to_char(order_profit, 'FM999990.00'), ',')
  FROM public.commissions WHERE order_id = '${order}' AND deleted_at IS NULL AND status <> 'cancelled';`);
const rowsOld = (order) => scalar(`SELECT string_agg(to_char(commission_amount, 'FM999990.00'), '/'
    ORDER BY split_percentage DESC, recipient) || '|' || string_agg(DISTINCT to_char(order_profit, 'FM999990.00'), ',')
  FROM public.commissions WHERE order_id = '${order}' AND deleted_at IS NULL AND status <> 'cancelled';`);

// what the reports take back from each row, and the sale's share of the reports' commission this month
const taken = (order) => scalar(`SELECT string_agg(x.cents::text, '/' ORDER BY x.pct DESC, x.recipient) FROM (
    SELECT c.split_percentage AS pct, c.recipient, COALESCE((SELECT sum(t.cents) FROM public.commission_return_takebacks t WHERE t.commission_id = c.id), 0) AS cents
      FROM public.commissions c WHERE c.order_id = '${order}' AND c.deleted_at IS NULL AND c.status <> 'cancelled') x;`);

// ---- committed fixtures (this database is disposable) ----
const tx = (body) => psql(`BEGIN;\n${claims(ADMIN)}\n${body}\nCOMMIT;`);
const step = 'SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;';
/** A 100 gal sale at $10, cost $6, split 60/40. */
function sale(tag) {
  const order = scalar(`BEGIN; ${claims(ADMIN)}
    UPDATE public.customers SET default_commission_split = jsonb_build_object('splits', jsonb_build_array(
      jsonb_build_object('recipient', (SELECT full_name FROM public.profiles WHERE id = '${REP}'), 'recipient_user_id', '${REP}', 'percentage', 60),
      jsonb_build_object('recipient', (SELECT full_name FROM public.profiles WHERE id = '${REP2}'), 'recipient_user_id', '${REP2}', 'percentage', 40))),
      standing_discount_pct = 0 WHERE id = '${CUST}';
    SELECT (public.create_direct_order('${CUST}', (now() AT TIME ZONE 'America/Chicago')::date, '[PROVER] CRT ${tag}', NULL,
      jsonb_build_array(jsonb_build_object('product_id', '${PROD}', 'product_name', '[PROVER] CRT', 'quantity', 100,
        'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'Gal')), '${ADMIN}', 'crt-order-${tag}-${RUN}') ->> 'order_id');
    COMMIT;`);
  assert.match(order, /^[0-9a-f-]{36}$/, `fixture ${tag}: no sale (${order})`);
  return order;
}
/** Deliver qty and draft it; post it unless asked not to. Returns the delivery's invoice. */
function deliver(order, qty, tag, { post = true, product = null } = {}) {
  tx(`DO $s$
    DECLARE v_d uuid; v_inv uuid;
    BEGIN
      INSERT INTO public.deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        SELECT 'CRT-${tag}-${RUN}', o.id, o.customer_id, 'scheduled', (now() AT TIME ZONE 'America/Chicago')::date, '${ADMIN}'
          FROM public.orders o WHERE o.id = '${order}' RETURNING id INTO v_d;
      INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_d, oi.id, oi.product_id, ${qty}, 'Gal' FROM public.order_items oi
         WHERE oi.order_id = '${order}' ${product ? `AND oi.product_id = '${product}'` : ''};
      PERFORM public.confirm_delivery(v_d, '${ADMIN}', 'crt-confirm-${tag}-${RUN}');
      PERFORM public.complete_delivery(v_d, 'No proof — recorded by office', '${ADMIN}', NULL, NULL, NULL,
        'crt-complete-${tag}-${RUN}', NULL, 'no_proof', 'Real-schema proof; commission follows returns');
      ${step}
      IF NOT EXISTS (SELECT 1 FROM public.invoices WHERE delivery_id = v_d AND invoice_type <> 'credit_memo') THEN
        PERFORM public.create_invoice_for_unbilled_delivery(v_d, '${ADMIN}', 'crt-invoice-${tag}-${RUN}');
        ${step}
      END IF;
      IF ${post} THEN
        SELECT id INTO v_inv FROM public.invoices WHERE delivery_id = v_d AND status = 'draft' AND invoice_type = 'chemical_sale';
        PERFORM public.post_invoice(v_inv, public._invoice_post_version(v_inv), 'crt-post-${tag}-${RUN}');
        ${step}
      END IF;
    END $s$;`);
  return scalar(`SELECT i.id FROM public.invoices i JOIN public.deliveries d ON d.id = i.delivery_id
    WHERE d.delivery_number = 'CRT-${tag}-${RUN}' AND i.invoice_type = 'chemical_sale';`);
}
/** A return of qty, created, approved and received (credited only if asked). Returns its id. */
function ret(order, qty, tag, { issue = false, product = null } = {}) {
  tx(`DO $s$
    DECLARE v_r uuid;
    BEGIN
      v_r := (public.create_return(jsonb_build_object('customer_id', '${CUST}', 'order_id', '${order}', 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', ${qty}, 'condition', 'unopened', 'restock', false))
           FROM public.order_items oi WHERE oi.order_id = '${order}' ${product ? `AND oi.product_id = '${product}'` : ''}),
        'crt-ret-${tag}-${RUN}') ->> 'return_id')::uuid;
      ${step}
      PERFORM public.approve_return(v_r, '${ADMIN}', 'crt-ap-${tag}-${RUN}'); ${step}
      PERFORM public.receive_return(v_r, '${ADMIN}', 'crt-rc-${tag}-${RUN}'); ${step}
      IF ${issue} THEN PERFORM public.issue_return_credit(v_r, '${ADMIN}', 'crt-ic-${tag}-${RUN}'); ${step} END IF;
    END $s$;`);
  return scalar(`SELECT r.id FROM public.returns r JOIN public.orders o ON o.id = r.order_id
    WHERE o.id = '${order}' ORDER BY r.created_at DESC, r.id LIMIT 1;`);
}

/** One psql session, run concurrently with others, as the API role signed in as the admin. */
function session(sql) {
  return new Promise((resolve) => {
    const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { cwd: ROOT });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out }));
    child.stdin.end(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated;\n${sql}\nCOMMIT;`);
  });
}
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** Run `first`, holding its transaction 3 s after its call; `second` starts 0.8 s in, so it meets the held locks. */
// A post that meets a credit in flight on the same order line is refused at once (A2's lineage guard, by design: it
// fails fast rather than wait into a lock cycle); the office posts again. Only the credit-vs-post pairs may see it.
const REFUSED_BY_DESIGN = /RETURN_CREDIT_SOURCE_CONCURRENT/;
async function race(name, first, second, { postMayBeRefused = false } = {}) {
  const ended = (p) => p.then((r) => ({ ...r, at: Date.now() }));
  const a = ended(session(`${first}\nSELECT pg_sleep(3);`));
  await pause(800);
  const started = Date.now();
  const b = ended(session(second));
  const [ra, rb] = await Promise.all([a, b]);
  const waited = rb.at - started;
  assert.ok(!/deadlock detected/.test(ra.out + rb.out), `ATTACK (${name}): deadlock\n${ra.out}\n${rb.out}`);
  assert.equal(ra.status, 0, `ATTACK (${name}): the first session failed\n${ra.out}`);
  if (rb.status === 0) {
    // the second really met the first: it ended only after the first committed
    assert.ok(rb.at >= ra.at && waited >= 1500, `ATTACK (${name}): the second ended ${waited} ms in, before the first committed: the two never met`);
    return `both committed; the second waited ${Math.round(waited / 100) / 10} s for the first`;
  }
  assert.ok(postMayBeRefused, `ATTACK (${name}): the second session failed\n${rb.out}`);
  assert.match(rb.out, REFUSED_BY_DESIGN, `ATTACK (${name}): the second session failed\n${rb.out}`);
  const retry = await session(second);
  assert.equal(retry.status, 0, `ATTACK (${name}): the retry failed\n${retry.out}`);
  return 'the second was refused RETURN_CREDIT_SOURCE_CONCURRENT and its retry committed';
}
const issue = (r, key) => `SELECT public.issue_return_credit('${r}', '${ADMIN}', '${key}-${RUN}');`;
const post = (inv, key) => `SELECT public.post_invoice('${inv}', '${scalar(`SELECT public._invoice_post_version('${inv}');`)}', '${key}-${RUN}');`;

async function attack() {
  // 6a credit vs post, both orders: 60 posted, 20 returned and received, then 40 delivered on a draft.
  for (const [label, creditFirst] of [['credit first', true], ['post first', false]]) {
    const tag = creditFirst ? 'atk-cp' : 'atk-pc';
    const order = sale(tag);
    deliver(order, 60, `${tag}-1`);
    const r = ret(order, 20, tag);
    const draft = deliver(order, 40, `${tag}-2`, { post: false });
    const credit = issue(r, `crt-atk-ic-${tag}`);
    const posting = post(draft, `crt-atk-post-${tag}`);
    const how = await race(`credit vs post, ${label}`, creditFirst ? credit : posting, creditFirst ? posting : credit, { postMayBeRefused: creditFirst });
    assert.equal(rows(order), '192.00+4800/128.00+3200|320.00', `ATTACK (credit vs post, ${label}): rows`);
    assert.equal(taken(order), '4800/3200', `ATTACK (credit vs post, ${label}): the take-backs`);
    console.log(`[case] 6a ATTACK credit vs post on the same sale (${label}): no deadlock (${how}); 100 billed, 20 back: $192.00/$128.00`);
  }
  // 6b two credits at once: 100 posted; 10 and 15 received.
  {
    const order = sale('atk-cc');
    deliver(order, 100, 'atk-cc');
    const r1 = ret(order, 10, 'atk-cc1');
    const r2 = ret(order, 15, 'atk-cc2');
    const how = await race('two credits', issue(r1, 'crt-atk-cc1'), issue(r2, 'crt-atk-cc2'));
    assert.equal(rows(order), '180.00+6000/120.00+4000|300.00', 'ATTACK (two credits): rows');
    assert.equal(taken(order), '6000/4000', 'ATTACK (two credits): the take-backs');
    assert.equal(scalar(`SELECT count(*) FROM public.invoices WHERE order_id = '${order}' AND invoice_type = 'credit_memo' AND status = 'posted';`), '2');
    console.log(`[case] 6b ATTACK two credits on one sale at once: no deadlock (${how}); both come off ($180.00/$120.00)`);
  }
  // 6c a void vs a new credit: 100 posted; 20 credited; 10 received; the first memo voided while the second is issued.
  {
    const order = sale('atk-vc');
    deliver(order, 100, 'atk-vc');
    const r1 = ret(order, 20, 'atk-vc1', { issue: true });
    assert.equal(rows(order), '192.00+4800/128.00+3200|320.00', 'ATTACK (void vs credit): the first credit');
    const memo = scalar(`SELECT credit_invoice_id FROM public.returns WHERE id = '${r1}';`);
    const r2 = ret(order, 10, 'atk-vc2');
    const voiding = `SELECT public.void_invoice('${memo}', 'Real-schema proof: credited in error', 'crt-atk-void-${RUN}');`;
    const how = await race('void vs credit', voiding, issue(r2, 'crt-atk-vc2'));
    assert.equal(rows(order), '216.00+2400/144.00+1600|360.00', 'ATTACK (void vs credit): rows');
    assert.equal(taken(order), '2400/1600', 'ATTACK (void vs credit): the take-backs');
    const entries = scalar(`SELECT count(*) FROM public.commission_return_takebacks WHERE order_id = '${order}';`);
    // 6d replays: the same keys again change nothing.
    const again = await session(`${voiding}\n${issue(r2, 'crt-atk-vc2')}`);
    assert.equal(again.status, 0, `ATTACK (replay): ${again.out}`);
    assert.equal(rows(order), '216.00+2400/144.00+1600|360.00', 'ATTACK (replay): rows moved');
    assert.equal(scalar(`SELECT count(*) FROM public.commission_return_takebacks WHERE order_id = '${order}';`), entries, 'ATTACK (replay): a take-back was added');
    assert.equal(scalar(`SELECT count(*) FROM public.invoices WHERE order_id = '${order}' AND invoice_type = 'credit_memo';`), '2', 'ATTACK (replay): a memo was added');
    console.log(`[case] 6c ATTACK a credit memo voided while another return is credited: no deadlock (${how}); only the live 10 come off ($216.00/$144.00)`);
    console.log('[case] 6d ATTACK the void and the credit replayed with their keys: nothing moves, no new memo');
  }
  // 6g a credit whose header and lines name no sale (fixture: a legacy memo) reduced its sale through the
  // line it reverses; voiding it finds that sale the same way and puts the commission back.
  {
    const order = sale('void-src');
    deliver(order, 100, 'void-src');
    const r = ret(order, 20, 'void-src', { issue: true });
    assert.equal(rows(order), '192.00+4800/128.00+3200|320.00', 'VOID BY SOURCE: the credit');
    const memo = scalar(`SELECT credit_invoice_id FROM public.returns WHERE id = '${r}';`);
    psql(`SET session_replication_role = replica;
      UPDATE public.invoice_items SET order_item_id = NULL WHERE invoice_id = '${memo}';
      UPDATE public.invoices SET order_id = NULL WHERE id = '${memo}';`, { user: 'supabase_admin' });
    tx(`SELECT public.void_invoice('${memo}', 'Real-schema proof: credited in error', 'crt-void-src-${RUN}'); ${step}`);
    assert.equal(rows(order), '240.00+0/160.00+0|400.00', 'VOID BY SOURCE: the void did not put the commission back');
    assert.equal(taken(order), '0/0', 'VOID BY SOURCE: the take-backs do not net to zero');
    console.log('[case] 6g VOID BY SOURCE: a credit naming no sale on its header or lines, voided, puts its sale\'s commission back ($240.00/$160.00)');
  }
  // 6l an older invoice whose header names no sale, its line linked to the sale's order line: a credit on it still takes
  // the rows down. The reports never earned that invoice, so they have nothing to give back.
  // (today's return screen issues no credit on such an invoice, so the header is cleared after the credit)
  {
    const order = sale('no-header');
    const inv = deliver(order, 100, 'no-header');
    const r = ret(order, 20, 'no-header', { issue: true });
    psql(`SET session_replication_role = replica; UPDATE public.invoices SET order_id = NULL WHERE id = '${inv}';`, { user: 'supabase_admin' });
    scalar(`SELECT public._settle_order_commission_20270306('${order}');`);
    assert.equal(rows(order), '192.00+4800/128.00+3200|320.00', 'NO HEADER: the credit no longer takes the rows down');
    assert.equal(taken(order), '0/0', 'NO HEADER: the reports gave back what they never earned');
    psql(`SET session_replication_role = replica; UPDATE public.invoices SET order_id = '${order}' WHERE id = '${inv}';`, { user: 'supabase_admin' });
    scalar(`SELECT public._settle_order_commission_20270306('${order}');`);
    assert.equal(`${rows(order)} ${taken(order)}`, '192.00+4800/128.00+3200|320.00 4800/3200', 'NO HEADER: with the header back the reports take their share too');
    console.log('[case] 6l NO HEADER: an older invoice naming no sale, its line linked to the sale: a credit on it takes the rows down; the reports, which never earned it, do not move');
  }
  openMonthVoid();
  twoMonths();
  await closedMonth();
  await todayClosed();
  await closeRace();
  midnight();
  hairUnderHalfCent();
  await randomSales();
}

// 6j. Billed and credited last month, the month still open, the credit voided today: the correction counts today (Mason,
// 2027-01-01), so last month keeps its take-back and this month gets it back.
function openMonthVoid() {
  const order = sale('open-void');
  const lastMonth = "(date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date) - interval '1 month')::date";
  const inv = deliver(order, 100, 'open-void');
  const r = ret(order, 20, 'open-void', { issue: true });
  const memo = scalar(`SELECT credit_invoice_id FROM public.returns WHERE id = '${r}';`);
  // (fixture: the bill and its credit, with its take-backs, dated last month, as they would have been then)
  psql(`SET session_replication_role = replica;
    UPDATE public.invoices SET invoice_date = ${lastMonth} + 14 WHERE id = '${inv}';
    UPDATE public.invoices SET invoice_date = ${lastMonth} + 19 WHERE id = '${memo}';
    UPDATE public.commission_return_takebacks SET recognized_on = ${lastMonth} + 19 WHERE order_id = '${order}';`, { user: 'supabase_admin' });
  const byMonth = () => scalar(`SELECT COALESCE(sum(cents) FILTER (WHERE recognized_on < (${lastMonth} + interval '1 month')::date), 0) || ' '
      || COALESCE(sum(cents) FILTER (WHERE recognized_on >= (${lastMonth} + interval '1 month')::date), 0)
    FROM public.commission_return_takebacks WHERE order_id = '${order}';`);
  assert.equal(byMonth(), '8000 0', 'OPEN MONTH: the fixture');
  tx(`SELECT public.void_invoice('${memo}', 'Real-schema proof: credited in error', 'crt-open-void-${RUN}'); ${step}`);
  assert.equal(rows(order), '240.00+0/160.00+0|400.00', 'OPEN MONTH: the void did not put the commission back');
  assert.equal(byMonth(), '8000 -8000', 'OPEN MONTH: the void must count today, and last month must not move');
  assert.equal(scalar(`SELECT bool_and(created_by = '${ADMIN}') FROM public.commission_return_takebacks WHERE order_id = '${order}';`), 't', 'OPEN MONTH: who voided it is not on record');
  console.log('[case] 6j OPEN MONTH: a credit dated last month, voided today while last month is open: last month keeps its $80.00, this month gets $80.00 back, and the entries name who did it');
}

// 6m. Two lines booked alike, one billed at twice the price: half of the dear line credited last month, the other half
// today. Each month takes back $88.00 (a quarter of $352.00); the second credit never re-prices the first.
function twoMonths() {
  const tag = 'two-months';
  const order = scalar(`BEGIN; ${claims(ADMIN)}
    SELECT (public.create_direct_order('${CUST}', (now() AT TIME ZONE 'America/Chicago')::date, '[PROVER] CRT ${tag}', NULL,
      jsonb_build_array(jsonb_build_object('product_id', '${PROD}', 'product_name', '[PROVER] CRT', 'quantity', 50,
          'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'Gal'),
        jsonb_build_object('product_id', '${id('f3')}', 'product_name', '[PROVER] CRT 2', 'quantity', 50,
          'price_per_unit', 10, 'unit_cost', 6.96, 'unit_size', 'Gal')), '${ADMIN}', 'crt-order-${tag}-${RUN}') ->> 'order_id');
    COMMIT;`);
  const inv = deliver(order, 50, tag, { post: false });
  tx(`SELECT public.save_invoice(
      (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM public.invoices i WHERE i.id = '${inv}'),
      (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
          'description', ii.description, 'quantity', ii.quantity, 'unit_price_cents', x.cents, 'loaded_price_cents', ii.unit_price_cents,
          'price_change_reason', 'Real-schema proof: priced up', 'extended_cents', round(ii.quantity * x.cents)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
         FROM public.invoice_items ii CROSS JOIN LATERAL (SELECT CASE WHEN ii.product_id = '${PROD}' THEN 2000 ELSE 1000 END AS cents) x
        WHERE ii.invoice_id = '${inv}' AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
      'crt-price-${tag}-${RUN}'); ${step}`);
  tx(`${post(inv, `crt-post-${tag}`)} ${step}`);
  ret(order, 25, `${tag}-1`, { issue: true, product: PROD });
  const lastMonth = "(date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date) - interval '1 month')::date";
  psql(`SET session_replication_role = replica;
    UPDATE public.invoices SET invoice_date = ${lastMonth} + 9 WHERE order_id = '${order}';
    UPDATE public.commission_return_takebacks SET recognized_on = ${lastMonth} + 9 WHERE order_id = '${order}';`, { user: 'supabase_admin' });
  const byMonth = () => scalar(`SELECT COALESCE(sum(cents) FILTER (WHERE recognized_on < (${lastMonth} + interval '1 month')::date), 0) || ' '
      || COALESCE(sum(cents) FILTER (WHERE recognized_on >= (${lastMonth} + interval '1 month')::date), 0)
    FROM public.commission_return_takebacks WHERE order_id = '${order}';`);
  assert.equal(byMonth(), '8800 0', 'TWO MONTHS: a quarter of $352.00 taken back last month');
  ret(order, 25, `${tag}-2`, { issue: true, product: PROD });
  assert.equal(byMonth(), '8800 8800', 'TWO MONTHS: the second credit re-priced the first');
  console.log('[case] 6m TWO MONTHS: two credits of a line billed at twice its booking, one last month, one today: each month takes back its own $88.00');
}

// 6e. 60 gal at $10 (cost $6) and 10 gal at cost ($24, no profit) never billed, so Cancel Remaining changes only the
// booked total ($840 to $600), not the $240 base: a bigger part of the commission is earned, and a bigger part taken back.
// Billed and credited last month, the month closed, then Cancel Remaining today: the closed month's take-backs stay.
async function closedMonth() {
  const tag = 'closed';
  const order = scalar(`BEGIN; ${claims(ADMIN)}
    UPDATE public.customers SET default_commission_split = jsonb_build_object('splits', jsonb_build_array(
      jsonb_build_object('recipient', (SELECT full_name FROM public.profiles WHERE id = '${REP}'), 'recipient_user_id', '${REP}', 'percentage', 60),
      jsonb_build_object('recipient', (SELECT full_name FROM public.profiles WHERE id = '${REP2}'), 'recipient_user_id', '${REP2}', 'percentage', 40))),
      standing_discount_pct = 0 WHERE id = '${CUST}';
    SELECT (public.create_direct_order('${CUST}', (now() AT TIME ZONE 'America/Chicago')::date, '[PROVER] CRT ${tag}', NULL,
      jsonb_build_array(jsonb_build_object('product_id', '${PROD}', 'product_name', '[PROVER] CRT', 'quantity', 60,
          'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'Gal'),
        jsonb_build_object('product_id', '${id('f2')}', 'product_name', '[PROVER] CRT at cost', 'quantity', 10,
          'price_per_unit', 24, 'unit_cost', 24, 'unit_size', 'Gal')), '${ADMIN}', 'crt-order-${tag}-${RUN}') ->> 'order_id');
    COMMIT;`);
  assert.match(order, /^[0-9a-f-]{36}$/, `fixture ${tag}: no sale (${order})`);
  const lastMonth = "(date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date) - interval '1 month')::date";
  tx(`DO $s$
    DECLARE v_d uuid; v_inv uuid; v_r uuid;
    BEGIN
      INSERT INTO public.deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        SELECT 'CRT-${tag}-${RUN}', o.id, o.customer_id, 'scheduled', (now() AT TIME ZONE 'America/Chicago')::date, '${ADMIN}'
          FROM public.orders o WHERE o.id = '${order}' RETURNING id INTO v_d;
      INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_d, oi.id, oi.product_id, 60, 'Gal' FROM public.order_items oi WHERE oi.order_id = '${order}' AND oi.product_id = '${PROD}';
      PERFORM public.confirm_delivery(v_d, '${ADMIN}', 'crt-confirm-${tag}-${RUN}');
      PERFORM public.complete_delivery(v_d, 'No proof — recorded by office', '${ADMIN}', NULL, NULL, NULL,
        'crt-complete-${tag}-${RUN}', NULL, 'no_proof', 'Real-schema proof; commission follows returns');
      ${step}
      IF NOT EXISTS (SELECT 1 FROM public.invoices WHERE delivery_id = v_d AND invoice_type <> 'credit_memo') THEN
        PERFORM public.create_invoice_for_unbilled_delivery(v_d, '${ADMIN}', 'crt-invoice-${tag}-${RUN}'); ${step}
      END IF;
      SELECT id INTO v_inv FROM public.invoices WHERE delivery_id = v_d AND status = 'draft' AND invoice_type = 'chemical_sale';
      UPDATE public.invoices SET invoice_date = ${lastMonth} + 14, due_date = ${lastMonth} + 44 WHERE id = v_inv;  -- billed last month
      PERFORM public.post_invoice(v_inv, public._invoice_post_version(v_inv), 'crt-post-${tag}-${RUN}'); ${step}
      v_r := (public.create_return(jsonb_build_object('customer_id', '${CUST}', 'order_id', '${order}', 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 20, 'condition', 'unopened', 'restock', false))
           FROM public.order_items oi WHERE oi.order_id = '${order}' AND oi.product_id = '${PROD}'), 'crt-ret-${tag}-${RUN}') ->> 'return_id')::uuid;
      ${step}
      PERFORM public.approve_return(v_r, '${ADMIN}', 'crt-ap-${tag}-${RUN}'); ${step}
      PERFORM public.receive_return(v_r, '${ADMIN}', 'crt-rc-${tag}-${RUN}'); ${step}
      PERFORM public.issue_return_credit(v_r, '${ADMIN}', 'crt-ic-${tag}-${RUN}'); ${step}
    END $s$;`);
  // (fixture: the credit and its take-backs dated last month, which a credit issued then would have been, and last
  // month closed; written past the guards, as 2b's)
  psql(`SET session_replication_role = replica;
    UPDATE public.invoices SET invoice_date = ${lastMonth} + 19 WHERE order_id = '${order}' AND invoice_type = 'credit_memo';
    UPDATE public.commission_return_takebacks SET recognized_on = ${lastMonth} + 19
     WHERE commission_id IN (SELECT id FROM public.commissions WHERE order_id = '${order}');
    INSERT INTO public.accounting_periods (period_start, period_end, status)
      VALUES (${lastMonth}, (${lastMonth} + interval '1 month - 1 day')::date, 'closed');`, { user: 'supabase_admin' });
  const pnl = () => scalar(`SELECT (SELECT earned_cents FROM public._report_commission_cents_20270203(${lastMonth}, (${lastMonth} + interval '1 month - 1 day')::date))
    || ' ' || (SELECT earned_cents FROM public._report_commission_cents_20270203((${lastMonth} + interval '1 month')::date, (${lastMonth} + interval '2 months - 1 day')::date));`).split(' ').map(BigInt);
  // 200 of the $840 booked comes back: $57.14 off $240
  assert.equal(rows(order), '109.72+3428/73.14+2286|182.86', 'CLOSED MONTH: 20 of 60 back on an $840 booking');
  // this sale's take-backs, last month and this month
  const ledger = () => scalar(`SELECT COALESCE(sum(cents) FILTER (WHERE recognized_on < (${lastMonth} + interval '1 month')::date), 0) || ' '
      || COALESCE(sum(cents) FILTER (WHERE recognized_on >= (${lastMonth} + interval '1 month')::date), 0)
    FROM public.commission_return_takebacks WHERE order_id = '${order}';`);
  assert.equal(ledger(), '5715 0', 'CLOSED MONTH: a third of the earned $171.43 taken back');
  const [closed0, open0] = pnl();
  tx(`SELECT public.cancel_order('${order}', '${ADMIN}', 'crt-cancel-${tag}-${RUN}'); ${step}`);
  // booked $600: a third comes back, $80.00 of $240
  assert.equal(rows(order), '96.00+4800/64.00+3200|160.00', 'CLOSED MONTH: Cancel Remaining (booked $600)');
  assert.equal(ledger(), '5715 2285', 'CLOSED MONTH: the closed month keeps its take-backs, the rest lands today');
  const [closed1, open1] = pnl();
  // (the billed share of a closed month still follows the booked total, as before this change: $171.43 to $240.00)
  assert.equal(closed1 - closed0, 6857n, `CLOSED MONTH: only the billed share may move, by $68.57, moved ${closed1 - closed0}`);
  assert.equal(open1 - open0, -2285n, `CLOSED MONTH: the open month takes back the other $22.85, moved ${open1 - open0}`);
  console.log('[case] 6e CLOSED MONTH: billed and credited last month, the month closed, Cancel Remaining today: the closed month keeps its $57.15 of take-backs and the other $22.85 lands today (its billed share moves as it did before this change)');
  // (the real Fix Delivery is refused on such a sale, 5f; this copies what it writes, for a row an older fix replaced)
  // 6h the rows replaced as Fix Delivery replaces them (its restore: cancelled, then copied with the
  // link), then a hard delete of the live row or the sale, refused: the closed month keeps its take-backs, nothing moves in either month.
  psql(`BEGIN; ${claims(ADMIN)}
    CREATE TEMP TABLE crt_old ON COMMIT DROP AS SELECT id FROM public.commissions WHERE order_id = '${order}' AND status = 'pending';
    UPDATE public.commissions SET status = 'cancelled' WHERE id IN (SELECT id FROM crt_old);
    SELECT set_config('crx.fix_delivery_restore', 'on', true);
    INSERT INTO public.commissions (order_id, customer_id, recipient, recipient_user_id, split_percentage, commission_amount, order_profit,
                                    order_date, season, order_number, customer_name, status, replaces_commission_id, discount_settled_at)
    SELECT c.order_id, c.customer_id, c.recipient, c.recipient_user_id, c.split_percentage, c.commission_amount, c.order_profit,
           c.order_date, c.season, c.order_number, c.customer_name, 'pending', c.id, c.discount_settled_at
      FROM public.commissions c WHERE c.id IN (SELECT id FROM crt_old);
    SELECT set_config('crx.fix_delivery_restore', 'off', true);
    SELECT public._settle_order_commission_20270306('${order}');
    COMMIT;`);
  assert.equal(rows(order), '96.00+4800/64.00+3200|160.00', 'REPLACED: the copies');
  const [closed2, open2] = pnl();
  assert.equal(closed2 - closed1, 0n, `REPLACED: the closed month moved by ${closed2 - closed1}`);
  assert.equal(open2 - open1, 0n, `REPLACED: the open month moved by ${open2 - open1}`);
  // a hard delete of the live 60% row, or of the sale, is refused: void or cancel instead
  for (const target of [`public.commissions WHERE order_id = '${order}' AND status = 'pending' AND split_percentage = 60`, `public.orders WHERE id = '${order}'`]) {
    // (fixture, rolled back with the refused delete: the earned-state history and sale status that would block it first)
    const del = psql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.commission_earned_state_ledger WHERE commission_id IN (SELECT id FROM public.commissions WHERE order_id = '${order}');
      UPDATE public.orders SET status = 'cancelled' WHERE id = '${order}';  -- (a fulfilled sale's own delete guard)
      SET LOCAL session_replication_role = origin;
      DELETE FROM ${target}; COMMIT;`, { user: 'supabase_admin', allowFailure: true });
    assert.match(`${del.stdout}\n${del.stderr}`, /COMMISSION_TAKEBACK_DELETE_REFUSED/, `HARD DELETE: ${target} was not refused`);
  }
  const [closed3, open3] = pnl();
  assert.equal(closed3 - closed1, 0n, `HARD DELETE: the closed month moved by ${closed3 - closed1}`);
  assert.equal(open3 - open1, 0n, `HARD DELETE: the open month moved by ${open3 - open1}`);
  assert.equal(rows(order), '96.00+4800/64.00+3200|160.00', 'HARD DELETE: a refused delete moved the rows');
  console.log('[case] 6h REPLACED: the rows replaced as Fix Delivery replaces them: the closed month keeps its take-backs and neither month moves; a hard delete of the live row or the sale is refused (void instead), nothing moves');
  // The reverse would hand that closed month its take-back back: it stops by name, changing nothing.
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/rev.sql'], { input: lf(path.join(SMOKE, REVERSE)) });
  const before = bodies();
  const refused = psqlFile('/tmp/rev.sql', ['-1']);
  assert.notEqual(refused.status, 0, 'CLOSED MONTH: the reverse must stop');
  assert.match(refused.stderr, /COMMISSION_FOLLOWS_RETURNS_REVERSE_CLOSED_MONTH: these closed months have commission take-backs: /);
  // also when the closed month's take-backs net to zero (fixture, rolled back with the refused reverse): their record would go
  const netted = psqlFile('/tmp/rev.sql', ['-1', '-c', `INSERT INTO public.commission_return_takebacks (order_id, commission_id, recognized_on, cents)
    SELECT order_id, commission_id, recognized_on, -cents FROM public.commission_return_takebacks WHERE recognized_on < (${lastMonth} + interval '1 month')::date;`]);
  assert.match(netted.stderr, /COMMISSION_FOLLOWS_RETURNS_REVERSE_CLOSED_MONTH/, `CLOSED MONTH: take-backs that net to zero must stop the reverse too: ${netted.stderr}`);
  assert.equal(bodies(), before, 'CLOSED MONTH: a stopped reverse changed a body');
  psql(`SET session_replication_role = replica; DELETE FROM public.accounting_periods WHERE period_start = ${lastMonth};`, { user: 'supabase_admin' });
  console.log('[case] 6f CLOSED MONTH: the reverse stops by name while a closed month holds a take-back, also when they net to zero, changing nothing');
}

/** 60 gal at $10 (cost $6) and 10 gal at cost ($24), split 60/40. */
function mixedSale(tag) {
  return scalar(`BEGIN; ${claims(ADMIN)}
    SELECT (public.create_direct_order('${CUST}', (now() AT TIME ZONE 'America/Chicago')::date, '[PROVER] CRT ${tag}', NULL,
      jsonb_build_array(jsonb_build_object('product_id', '${PROD}', 'product_name', '[PROVER] CRT', 'quantity', 60,
          'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'Gal'),
        jsonb_build_object('product_id', '${id('f2')}', 'product_name', '[PROVER] CRT at cost', 'quantity', 10,
          'price_per_unit', 24, 'unit_cost', 24, 'unit_size', 'Gal')), '${ADMIN}', 'crt-order-${tag}-${RUN}') ->> 'order_id');
    COMMIT;`);
}

// 6k. This month closing at the same moment as a Cancel Remaining that would write a take-back today: the change waits for
// the close and is refused whole; nothing is written into the closed month. With the month open again its retry lands today.
async function closeRace() {
  const tag = 'close-race';
  const order = mixedSale(tag);
  tx(`${post(deliver(order, 60, tag, { post: false, product: PROD }), `crt-post-${tag}`)} ${step}`);
  ret(order, 20, tag, { issue: true, product: PROD });
  const lastMonth = "(date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date) - interval '1 month')::date";
  psql(`SET session_replication_role = replica;
    UPDATE public.invoices SET invoice_date = ${lastMonth} + 9 WHERE order_id = '${order}';
    UPDATE public.commission_return_takebacks SET recognized_on = ${lastMonth} + 9 WHERE order_id = '${order}';`, { user: 'supabase_admin' });
  const ledger = () => scalar(`SELECT COALESCE(sum(cents) FILTER (WHERE recognized_on < (${lastMonth} + interval '1 month')::date), 0) || ' '
      || COALESCE(sum(cents) FILTER (WHERE recognized_on >= (${lastMonth} + interval '1 month')::date), 0)
    FROM public.commission_return_takebacks WHERE order_id = '${order}';`);
  assert.equal(ledger(), '5715 0', 'CLOSE RACE: the fixture');
  const thisMonth = "date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date)::date";
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/close.sql'], { input: `SET session_replication_role = replica;
BEGIN;
SELECT public._lock_accounting_months(ARRAY[${thisMonth}], true);
INSERT INTO public.accounting_periods (period_start, period_end, status) VALUES (${thisMonth}, (${thisMonth} + interval '1 month - 1 day')::date, 'closed');
SELECT pg_sleep(3);
COMMIT;\n` });
  const closing = new Promise((resolve) => {
    const child = spawn('docker', ['exec', NAME, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '/tmp/close.sql'], { cwd: ROOT });
    let out = '';
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out }));
  });
  await pause(800);
  const cancel = `SELECT public.cancel_order('${order}', '${ADMIN}', 'crt-cancel-${tag}-${RUN}'); ${step}`;
  const started = Date.now();
  const met = await session(cancel);
  const waited = Date.now() - started;
  const closed = await closing;
  assert.equal(closed.status, 0, `CLOSE RACE: the close failed: ${closed.out}`);
  assert.match(met.out, /falls in closed accounting period/, `CLOSE RACE: the change must be refused: ${met.out}`);
  assert.ok(waited >= 1500, `CLOSE RACE: it ended ${waited} ms in, so the two never met`);
  assert.equal(ledger(), '5715 0', 'CLOSE RACE: a refused change wrote a take-back');
  psql(`SET session_replication_role = replica; DELETE FROM public.accounting_periods WHERE period_start = ${thisMonth};`, { user: 'supabase_admin' });
  const retry = await session(cancel);
  assert.equal(retry.status, 0, `CLOSE RACE: the retry failed: ${retry.out}`);
  assert.equal(ledger(), '5715 2285', 'CLOSE RACE: the retry must land today');
  console.log('[case] 6k CLOSE RACE: this month closing while a Cancel Remaining would write a take-back: the change waits and is refused whole, nothing enters the closed month; once the month is open again its retry lands today');
}

/** The ledger function as shipped, reading the given clock instead of the real one. */
function ledgerOnClock(clock) {
  const candidate = lf(CAND_PATH);
  const from = candidate.indexOf('CREATE FUNCTION public._commission_return_ledger_20270420(');
  const sql = candidate.slice(from, candidate.indexOf('$function$;', from) + 11).replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION');
  assert.ok(sql.split('clock_timestamp()').length === 3, 'the ledger must read the clock twice: at the start and under the month lock');
  return sql.replaceAll('clock_timestamp()', clock);
}

// 6o. Midnight passing between the start of a settle and its entry: the entry is dated the new day, like its own time stamp.
function midnight() {
  const order = sale('midnight');
  deliver(order, 100, 'midnight');
  const r = ret(order, 20, 'midnight');
  // (the clock reads yesterday once, then the real time; all rolled back)
  const got = scalar(`BEGIN; CREATE SEQUENCE public.crt_ticks;
    CREATE FUNCTION public.crt_clock() RETURNS timestamptz LANGUAGE sql VOLATILE SECURITY DEFINER AS $c$
      SELECT clock_timestamp() - CASE WHEN nextval('public.crt_ticks') = 1 THEN interval '1 day' ELSE interval '0' END $c$;
    ${ledgerOnClock('public.crt_clock()')}
    ${claims(ADMIN)} ${issue(r, 'crt-midnight-ic')} ${step}
    SELECT string_agg((recognized_on = (created_at AT TIME ZONE 'America/Chicago')::date AND recognized_on = (clock_timestamp() AT TIME ZONE 'America/Chicago')::date)::text || ':' || cents, ',' ORDER BY cents DESC)
      FROM public.commission_return_takebacks WHERE order_id = '${order}'; ROLLBACK;`);
  assert.equal(got.split('\n').at(-1), 'true:4800,true:3200', `MIDNIGHT: an entry is dated before it was written: ${got}`);
  console.log('[case] 6o MIDNIGHT: the day ends between the start of a credit and its entry: the entry is dated the new day, as its own time stamp');
}

// 6p. Two lines and two credits whose exact share ends less than a trillionth of a cent under a half cent: rounded down, on
// the row, its base and in the reports. (Fixture: the app takes returns to two decimals, so the finer units, and a
// price under that product's cost, are written here.)
function hairUnderHalfCent() {
  const tag = 'hair';
  const order = scalar(`BEGIN; ${claims(ADMIN)}
    SELECT (public.create_direct_order('${CUST}', (now() AT TIME ZONE 'America/Chicago')::date, '[PROVER] CRT ${tag}', NULL,
      jsonb_build_array(jsonb_build_object('product_id', '${PROD}', 'product_name', '[PROVER] CRT', 'quantity', 37.5747,
          'price_per_unit', 11.09, 'unit_cost', 6, 'unit_size', 'Gal'),
        jsonb_build_object('product_id', '${id('f2')}', 'product_name', '[PROVER] CRT at cost', 'quantity', 12.2022,
          'price_per_unit', 24.24, 'unit_cost', 24, 'unit_size', 'Gal')), '${ADMIN}', 'crt-order-${tag}-${RUN}') ->> 'order_id');
    COMMIT;`);
  assert.equal(scalar(`SELECT string_agg(total_price::numeric(12,2)::text, '/' ORDER BY total_price DESC) FROM public.order_items WHERE order_id = '${order}';`), '416.70/295.78', 'HALF CENT: the fixture');
  deliver(order, 37.5747, `${tag}-1`, { product: PROD });
  deliver(order, 12.2022, `${tag}-2`, { product: id('f2') });
  ret(order, 28.58, `${tag}-1`, { issue: true, product: PROD });
  ret(order, 8.99, `${tag}-2`, { issue: true, product: id('f2') });
  const got = psql(`BEGIN; SET LOCAL session_replication_role = replica;
    DELETE FROM public.commission_return_takebacks WHERE order_id = '${order}';
    UPDATE public.order_items SET price_per_unit = 14.24, total_price = 173.76 WHERE order_id = '${order}' AND product_id = '${id('f2')}';
    UPDATE public.orders SET total_price = 590.46 WHERE id = '${order}';
    UPDATE public.invoice_items l SET unit_price_cents = 1424, extended_cents = 17376 FROM public.invoices i
     WHERE i.id = l.invoice_id AND i.order_id = '${order}' AND i.invoice_type = 'chemical_sale' AND l.product_id = '${id('f2')}';
    UPDATE public.invoice_items cl SET quantity = CASE WHEN cl.quantity = -28.58 THEN -28.5830 ELSE -8.9979 END
      FROM public.invoices i WHERE i.id = cl.invoice_id AND i.order_id = '${order}' AND i.invoice_type = 'credit_memo' AND cl.quantity IN (-28.58, -8.99);
    UPDATE public.commissions SET commission_amount = CASE split_percentage WHEN 60 THEN 196.52 ELSE 0 END, returned_cents = 0,
      split_percentage = CASE split_percentage WHEN 60 THEN 100 ELSE 0.01 END, deleted_at = CASE split_percentage WHEN 60 THEN NULL ELSE now() END
     WHERE order_id = '${order}';
    SELECT public._settle_order_commission_20270306('${order}');
    SELECT 'GOT ' || c.commission_amount::numeric(12,2) || '+' || c.returned_cents || ' ' || (SELECT sum(t.cents) FROM public.commission_return_takebacks t WHERE t.order_id = '${order}')
      FROM public.commissions c WHERE c.order_id = '${order}' AND c.deleted_at IS NULL;
    ROLLBACK;`, { user: 'supabase_admin' });
  assert.match(got.stdout, /GOT 48\.38\+14814 14814/, `HALF CENT: 14,814.49999999999974 cents must come off as $148.14: ${got.stdout}`);
  console.log('[case] 6p HALF CENT: a share less than a trillionth of a cent under a half cent is rounded down, on the row and in the reports');
}

// 6n. 300 random sales: billed in parts at random prices and days, credited, voided, days passing into later months, months
// closing, half of them with steps taken before the change was applied. After each step the rows, every earlier day and the
// running total are compared with a second calculation written from the contract. Then five mistakes are put back, one in
// each run: the check must fail on each. Every run has its own connection and is rolled back.
async function randomSales() {
  const body = lf(path.join(SMOKE, 'random-commission-returns.sql'));
  const candidate = lf(CAND_PATH);
  const swap = (sql, what, a, b) => { assert.equal(sql.split(a).length, 2, `RANDOM: cannot put in: ${what}`); return sql.replace(a, () => b); };
  // the function as shipped, reading the test's own clock
  const ledger = ledgerOnClock("current_setting('crt.now')::timestamptz");
  const sources = candidate.indexOf('CREATE FUNCTION public._order_returned_cents_20270420(');
  const early = candidate.slice(sources, candidate.indexOf('$function$;', sources) + 11).replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION')
    .replaceAll('GREATEST(ci.invoice_date, si.invoice_date)', 'ci.invoice_date');
  assert.ok(!early.includes('GREATEST(ci'), 'RANDOM: cannot put in: a credit counts before its invoice');
  const report = candidate.indexOf('CREATE OR REPLACE FUNCTION public._report_commission_cents_20270203(');
  const cent = swap(candidate.slice(report, candidate.indexOf('$function$;', report) + 11), 'a cent too much',
    'sum(x.billed - x.taken)', 'sum(x.billed - x.taken - sign(x.taken))');
  const run = (seed, sql) => new Promise((resolve) => {
    const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { cwd: ROOT });
    let out = '';
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', () => resolve(out));
    child.stdin.end(`BEGIN; ${sql}\nSET LOCAL crt.seed = '${seed}'; SET LOCAL crt.trials = '150';\n${body}`);
  });
  const passes = ['0.2', '-0.5'].map(async (seed) => assert.match(await run(seed, ledger), /FUZZ_PASS: 150 sales/, `RANDOM (seed ${seed})`));
  await Promise.all(passes);
  await Promise.all([
    ['how much was billed today depends on later days', 'v_full := v_booked > 0 AND', 'v_full := v_part - v_left = v_take AND v_booked > 0 AND'],
    // (past the clock check under the month lock too, which would otherwise never let such a day be written)
    ['a change is written on an earlier day', null, swap(swap(ledger, 'an earlier day', 'WHERE x.d > v_today', 'WHERE x.d IS NOT NULL'),
      'an earlier day', "::date > v_day THEN", '::date > v_today THEN')],
    ['billing dated later is counted now or never', 'WHERE x.d > v_today', 'WHERE false'],
    ['a credit counts before the invoice it reverses', null, `${ledger}\n${early}`],
    ['the reports take a cent too much', null, `${ledger}\n${cent}`],
  ].map(async ([what, a, b]) => assert.match(await run('0.2', a === null ? b : swap(ledger, what, a, b)), /ERROR:\s+(FUZZ: |Date .* falls in closed accounting period)/, `RANDOM: the check does not notice that ${what}`)));
  console.log('[case] 6n RANDOM: 300 random sales, the calendar moving through month changes and closes, agree with a second calculation after every step (rows, every earlier day, the total through today and ahead); with any of five mistakes put back the check fails');
}

// 6i today's month closed: a Cancel Remaining that would change a take-back is refused and nothing moves. 6e's sale, all
// today.
async function todayClosed() {
  const tag = 'today-closed';
  const order = mixedSale(tag);
  const inv = deliver(order, 60, tag, { post: false, product: PROD });
  tx(`${post(inv, `crt-post-${tag}`)} ${step}`);
  ret(order, 20, tag, { issue: true, product: PROD });
  assert.equal(rows(order), '109.72+3428/73.14+2286|182.86', 'TODAY CLOSED: 20 of 60 back on an $840 booking');
  const month = "date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date)::date";
  psql(`SET session_replication_role = replica;
    INSERT INTO public.accounting_periods (period_start, period_end, status) VALUES (${month}, (${month} + interval '1 month - 1 day')::date, 'closed');`,
  { user: 'supabase_admin' });
  const earned = () => scalar(`SELECT earned_cents FROM public._report_commission_cents_20270203(${month}, (${month} + interval '1 month - 1 day')::date);`);
  const before = earned();
  const ledger = scalar(`SELECT count(*) FROM public.commission_return_takebacks WHERE order_id = '${order}';`);
  const refused = psql(`BEGIN; ${claims(ADMIN)} SELECT public.cancel_order('${order}', '${ADMIN}', 'crt-cancel-${tag}-${RUN}'); COMMIT;`, { allowFailure: true });
  assert.match(`${refused.stdout}\n${refused.stderr}`, /falls in closed accounting period/, 'TODAY CLOSED: Cancel Remaining must be refused');
  assert.equal(earned(), before, 'TODAY CLOSED: the closed month moved');
  assert.equal(rows(order), '109.72+3428/73.14+2286|182.86', 'TODAY CLOSED: the rows moved');
  assert.equal(scalar(`SELECT count(*) FROM public.commission_return_takebacks WHERE order_id = '${order}';`), ledger, 'TODAY CLOSED: a take-back was written');
  psql(`SET session_replication_role = replica; DELETE FROM public.accounting_periods WHERE period_start = ${month};`, { user: 'supabase_admin' });
  console.log('[case] 6i TODAY CLOSED: with today\'s month closed, Cancel Remaining that would change a take-back is refused at check_period_open; nothing moves');
}

// 5b the two profit reports as a signed-in admin runs them (the take-back ledger is admin-only, so a report that could
// not read it would quietly charge the whole commission).
async function reportsAsTheOfficeSeesThem() {
  const month = "date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date)::date";
  const end = `(${month} + interval '1 month - 1 day')::date`;
  // [the P&L's Commissions line, the Monthly Summary's commission figure], in cents
  const read = () => JSON.parse(scalar(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated;
    SELECT jsonb_build_array(
      (SELECT round(r.amount * 100) FROM public.get_bottom_line_pnl(${month}, ${end}) r WHERE r.line_item = 'Commissions'),
      to_jsonb(public.get_monthly_summary(${month}, ${end})) #> '{commissions,earned_cents}'); ROLLBACK;`));
  const order = sale('reports');
  deliver(order, 100, 'reports');
  const before = read();
  ret(order, 20, 'reports', { issue: true });
  const after = read();
  assert.deepEqual(after.map((x, n) => x - before[n]), [-8000, -8000], `REPORTS: both must charge $80.00 less after 20 of 100 came back: ${before} -> ${after}`);
  console.log('[case] 5b REPORTS: run by a signed-in admin, the Bottom Line P&L and the Monthly Summary each charge $80.00 less commission after the credit');
}

// 5c every function in the migrated database that writes a commission amount, and why its rows still end with returns
// taken off. A new one fails here until someone says.
const WRITERS = {
  _settle_order_commission_20270306: 'the settle',
  _insert_commissions_for_order: 'settles after it inserts',
  fix_delivery: 'settles after it restores',
  _close_undelivered_order_remainder_20260718: 'Cancel Remaining: cancel_order settles after it (cases C, T, 6e)',
  _cancel_order_impl_20260714: 'cancel_order settles after it; refused once a return is received',
  _cancel_delivery_replay_impl_20261015: 'zeroes a cancelled quick order; refused once a return is received',
  _void_order_impl_20260714: 'zeroes; refused once a return is received (5d)',
  _update_order_items_impl: 'order edit: refused once anything is delivered (5d)',
  _void_commission_payment_intent_impl_20260809: 'void_commission_payment settles after it',
  _insert_commissions_for_job: 'field-job rows only',
  invoice_field_job: 'field-job rows only',
  return_field_job_invoices: 'field-job rows only',
  _delete_invoices_split_provenance_impl_20260719: 'field-job rows only',
  _save_field_app_split_invoice_impl: 'field-job rows only',
  _save_invoice_lineage_unaware_impl_20260827: 'field-job rows only',
  _transfer_invoice_to_job_replay_impl_20261015: 'field-job rows only',
  _void_invoice_split_provenance_impl_20260719: 'amounts: field-job rows only',
};
function writerInventory() {
  const found = scalar(`SELECT string_agg(DISTINCT p.proname, ',' ORDER BY p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL (SELECT regexp_replace(p.prosrc, '--[^\n]*', '', 'g') AS src) s
    WHERE n.nspname = 'public' AND s.src ~* '(insert into|update|delete from|merge into) (public\\.)?commissions\\M' AND s.src ~ 'commission_amount';`).split(',');
  assert.deepEqual(found.filter((f) => !WRITERS[f]), [], 'WRITERS: a function writes commission amounts and is not accounted for');
  assert.deepEqual(Object.keys(WRITERS).filter((f) => !found.includes(f)), [], 'WRITERS: a listed writer is gone; drop it from the list');
  for (const settles of ['_insert_commissions_for_order', 'fix_delivery', 'cancel_order', 'void_commission_payment']) {
    assert.equal(scalar(`SELECT bool_and(prosrc ~ '_settle_order_commission_20270306') FROM pg_proc WHERE proname = '${settles}' AND pronamespace = 'public'::regnamespace;`), 't', `WRITERS: ${settles} no longer settles`);
  }
  console.log(`[case] 5c WRITERS: all ${found.length} functions that write a commission amount are accounted for`);
}

// 5d the writers that do not settle are refused on a sale with a credited return, and nothing moves.
async function refusedAfterACredit() {
  const order = sale('refused');
  deliver(order, 60, 'refused');
  ret(order, 20, 'refused', { issue: true });
  const is = '192.00+4800/128.00+3200|320.00';
  assert.equal(rows(order), is, 'REFUSED: the credit');
  const edit = await session(`SELECT public.update_order_items('${order}', (SELECT jsonb_agg(jsonb_build_object('id', oi.id, 'product_id', oi.product_id,
      'product_name', oi.product_name, 'total_units_needed', 120, 'price_per_unit', 10, 'unit_size', oi.unit_size)) FROM public.order_items oi WHERE oi.order_id = '${order}'),
    '${ADMIN}', 'crt-edit-${RUN}', (SELECT row_version FROM public.orders WHERE id = '${order}'));`);
  assert.match(edit.out, /Cannot edit order in status/, `REFUSED: the order edit: ${edit.out}`);
  const voided = await session(`SELECT public.void_order('${order}', '${ADMIN}', 'Real-schema proof', 'crt-voidorder-${RUN}');`);
  assert.match(voided.out, /ORDER_HAS_RECEIVED_RETURN/, `REFUSED: the order void: ${voided.out}`);
  const source = scalar(`SELECT id FROM public.invoices WHERE order_id = '${order}' AND invoice_type = 'chemical_sale' AND status = 'posted';`);
  const sourceVoid = await session(`SELECT public.void_invoice('${source}', 'Real-schema proof', 'crt-voidsource-${RUN}');`);
  assert.notEqual(sourceVoid.status, 0, 'REFUSED: the invoice a live credit reverses was voided');
  assert.equal(rows(order), is, 'REFUSED: a refused change moved the rows');
  console.log(`[case] 5d REFUSED: after a credited return an order edit, an order void and a void of the credited invoice are refused (${/ERROR:\s+([A-Z_]+)/.exec(sourceVoid.out)?.[1]}), and nothing moves`);
}

async function main() {
  if (!REUSE) {
    buildContainer({ stopBefore: CANDIDATE });
    seed();
  } else {
    // only a container this prover built and seeded: its name and its seeded customer
    assert.match(NAME, /^crx-/, `REUSE: ${NAME} is not a prover container`);
    assert.equal(scalar(`SELECT count(*) FROM public.customers WHERE id = '${CUST}' AND farm_name IN ('[PROVER] CRT Farm', '[CRT] Farm');`), '1', `REUSE: ${NAME} was not seeded by this prover`);
    // A reused container an earlier run left applied (or reversed with its ledger row): put it back before the candidate.
    if (scalar("SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.commissions'::regclass AND attname = 'returned_cents' AND NOT attisdropped;") === '1') {
      docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/rev.sql'], { input: lf(path.join(SMOKE, REVERSE)) });
      assert.equal(psqlFile('/tmp/rev.sql', ['-1']).status, 0, 'REUSE: the reverse failed');
    }
    psql("DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270508150000';");
  }
  assert.equal(bodies(), M4_BODIES, 'the settle and report bodies must be M4\'s (the candidate pins them)');
  // 1. BEFORE
  expectBefore('BEFORE');
  const coveringBefore = covering('BEFORE');
  // A sale credited before the apply: the backfill must settle it.
  const old = sale('backfill');
  deliver(old, 100, 'backfill');
  ret(old, 20, 'backfill', { issue: true });
  assert.equal(rowsOld(old), '240.00/160.00|400.00', 'BEFORE: a credited return already moves commission');
  // Two more, credited last month (open) and two months ago (closed): both land today.
  const monthsAgo = (n) => `(date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date) - interval '${n} month')::date`;
  const oldOpen = sale('backfill-open');
  const oldClosed = sale('backfill-closed');
  for (const [order, tag, n] of [[oldOpen, 'backfill-open', 1], [oldClosed, 'backfill-closed', 2]]) {
    deliver(order, 100, tag);
    ret(order, 20, tag, { issue: true });
    psql(`SET session_replication_role = replica;
      UPDATE public.invoices SET invoice_date = ${monthsAgo(n)} + 9 WHERE order_id = '${order}';`, { user: 'supabase_admin' });
  }
  psql(`SET session_replication_role = replica;
    INSERT INTO public.accounting_periods (period_start, period_end, status) VALUES (${monthsAgo(2)}, (${monthsAgo(1)} - 1), 'closed');`, { user: 'supabase_admin' });
  // And one credited in the closed month whose last 40 were billed in the open one after it: still today.
  const oldBetween = sale('backfill-between');
  const first = deliver(oldBetween, 60, 'backfill-between');
  ret(oldBetween, 20, 'backfill-between', { issue: true });
  const second = deliver(oldBetween, 40, 'backfill-between2');
  psql(`SET session_replication_role = replica;
    UPDATE public.invoices SET invoice_date = ${monthsAgo(2)} + 9 WHERE order_id = '${oldBetween}';
    UPDATE public.invoices SET invoice_date = ${monthsAgo(1)} + 9 WHERE id = '${second}';`, { user: 'supabase_admin' });
  assert.ok(first && second);
  // 2. AUTOCOMMIT
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/cand.sql'], { input: lf(CAND_PATH) });
  const auto = psqlFile('/tmp/cand.sql', []);
  assert.notEqual(auto.status, 0);
  assert.match(`${auto.stdout}\n${auto.stderr}`, /COMMISSION_FOLLOWS_RETURNS_NOT_IN_TRANSACTION|"commission_follows_credited_returns_tx" does not exist|LOCK TABLE can only be used in transaction blocks/);
  assert.equal(bodies(), M4_BODIES, 'AUTOCOMMIT: a body changed');
  assert.equal(scalar("SELECT count(*) FROM information_schema.columns WHERE table_name = 'commissions' AND column_name = 'returned_cents';"), '0');
  console.log('[case] 2 AUTOCOMMIT: run statement by statement, the file stops at its preflight and changes nothing');
  // 2b. CLOSED MONTH: a sale credited today, with today's month closed: the backfill has nowhere to put its take-backs, so
  // the apply stops at check_period_open, changing nothing.
  const today = scalar("SELECT (now() AT TIME ZONE 'America/Chicago')::date;");
  // (fixture: written past the close guards, which would ask for every draft of the month to be posted first)
  psql(`SET session_replication_role = replica;
    INSERT INTO public.accounting_periods (period_start, period_end, status)
    VALUES (date_trunc('month', '${today}'::date)::date, (date_trunc('month', '${today}'::date) + interval '1 month - 1 day')::date, 'closed');`,
  { user: 'supabase_admin' });  // (the month has no period row yet: the chains close their own)
  const stopped = applyAsOneMessage(CAND_PATH, { allowFailure: true });
  assert.notEqual(stopped.status, 0, 'CLOSED MONTH: the apply must stop');
  assert.match(stopped.stderr, new RegExp(`Date ${today} falls in closed accounting period`));
  assert.equal(bodies(), M4_BODIES, 'CLOSED MONTH: a stopped apply changed a body');
  psql(`SET session_replication_role = replica;
    DELETE FROM public.accounting_periods WHERE period_start = date_trunc('month', '${today}'::date)::date;`, { user: 'supabase_admin' });
  console.log('[case] 2b CLOSED MONTH: with today\'s month closed the backfill\'s take-backs have nowhere to land: the apply stops at check_period_open, changing nothing');
  // 3. APPLY, while a writer holds the credited sale's row lock for 3 s and then writes its commission rows.
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/writer.sql'], { input: `BEGIN;
SELECT 1 FROM public.orders WHERE id = '${old}' FOR NO KEY UPDATE;
SELECT pg_sleep(4.5);
UPDATE public.commissions SET commission_amount = commission_amount WHERE order_id = '${old}';
COMMIT;\n` });
  const writer = new Promise((resolve) => {
    const child = spawn('docker', ['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '/tmp/writer.sql'], { cwd: ROOT });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out }));
  });
  // and a close of last month under way: it holds its month and has read commissions, and then writes its period (undone here)
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/closer.sql'], { input: `SET session_replication_role = replica;
BEGIN;
SELECT public._lock_accounting_months(ARRAY[${monthsAgo(1)}], true);
SELECT count(*) FROM public.commissions;
SELECT pg_sleep(2);
INSERT INTO public.accounting_periods (period_start, period_end, status) VALUES (${monthsAgo(1)}, (${monthsAgo(0)} - 1), 'closed');
DELETE FROM public.accounting_periods WHERE period_start = ${monthsAgo(1)};
COMMIT;\n` });
  const closer = new Promise((resolve) => {
    const child = spawn('docker', ['exec', NAME, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '/tmp/closer.sql'], { cwd: ROOT });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out }));
  });
  // (fixture: a login that default privileges hand every new table, sequence and function, as a reporting login can be)
  if (scalar(`SELECT count(*) FROM pg_roles WHERE rolname = 'crt_reporting';`) === '0') psql('CREATE ROLE crt_reporting NOLOGIN;', { user: 'supabase_admin' });  // (a kept container has it)
  psql(`    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO crt_reporting;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO crt_reporting;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO crt_reporting;`, { user: 'supabase_admin' });
  await pause(800);
  const applyStarted = Date.now();
  const applied = applyAsOneMessage(CAND_PATH, { allowFailure: true });
  const applyWaited = Date.now() - applyStarted;
  const held = await writer;
  const closedBy = await closer;
  psql(`ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM crt_reporting;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM crt_reporting;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM crt_reporting;`, { user: 'supabase_admin' });
  assert.equal(closedBy.status, 0, `APPLY: the month close failed\n${closedBy.out}\n${applied.stderr}`);
  assert.ok(!/deadlock detected/.test(`${held.out}\n${applied.stderr}`), `APPLY: deadlock with an order writer\n${held.out}\n${applied.stderr}`);
  assert.equal(held.status, 0, `APPLY: the order writer failed\n${held.out}`);
  assert.equal(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);
  assert.ok(applyWaited >= 3000, `APPLY: it ended ${applyWaited} ms in, so it never met the close and the writer`);
  assert.match(applied.stderr, /POSTFLIGHT_OK/);
  assert.match(applied.stderr, /COMMISSION_FOLLOWS_RETURNS: [1-9]\d* pending commission row\(s\) settled/);
  assert.equal(rows(old), '192.00+4800/128.00+3200|320.00', 'APPLY: the backfill did not settle a sale credited before it');
  assert.equal(scalar(`SELECT string_agg(t.recognized_on || ':' || t.cents, ',' ORDER BY t.cents DESC) FROM public.commission_return_takebacks t
    WHERE t.order_id = '${old}';`), `${today}:4800,${today}:3200`, 'APPLY: the take-backs are not dated today');
  const dates = (order) => scalar(`SELECT string_agg(DISTINCT t.recognized_on::text, ',') || ' ' || sum(t.cents) FROM public.commission_return_takebacks t WHERE t.order_id = '${order}';`);
  assert.equal(dates(oldOpen), `${today} 8000`, 'APPLY: a credit in an earlier open month lands today');
  assert.equal(dates(oldClosed), `${today} 8000`, 'APPLY: a credit in a closed month lands today');
  assert.equal(dates(oldBetween), `${today} 8000`, 'APPLY: a closed month\'s correction must not land on a later invoice\'s open month');
  psql(`SET session_replication_role = replica; DELETE FROM public.accounting_periods WHERE period_start = ${monthsAgo(2)};`, { user: 'supabase_admin' });
  console.log(`[case] 3 APPLY: one message, while last month was being closed and an order writer held the credited sale and then wrote its commission rows: no deadlock (the apply waited ${Math.round(applyWaited / 100) / 10} s for them), and a login with default grants got none of it, POSTFLIGHT_OK; the sale is settled ($240.00/$160.00 → $192.00/$128.00), its take-backs dated today, like those of sales credited last month and in a closed month`);
  // 4. AFTER
  const after = chain(NEW_CHAIN);
  assert.ok(after.pass, `AFTER: the chain fails: ${after.fail}`);
  console.log('[case] 4a AFTER: every case passes (A-AK): 10/6/2 → commission on 4; a discount, Cancel Remaining, partial returns, a return after payment, a voided credit, a Bill Split payer, a closed month (the take-back lands in the open month), a replay, a price over the booked one, a row paid before the return (kept, and taken back in the reports), cents (no row below zero), a live set under 100%, a sale billed in full below or above its booking, three reps to the cent, a writer\'s row never re-based, Cancel Remaining at the same amounts, billing dated next month, the season simulation sale ($19.00 to $16.62) with one and two reps, and the reports moving by the rows\' own cents; the controls hold');
  covering('AFTER', coveringBefore);
  console.log('[case] 4b AFTER: every covering chain shows exactly what it showed before');
  // 5. ROLES
  assert.equal(scalar(`BEGIN; ${claims(REP)} SET LOCAL ROLE authenticated;
    SELECT string_agg(returned_cents::text, ',') FROM public.commissions WHERE order_id = '${old}'; ROLLBACK;`), '4800', 'ROLES: the rep reads his own returned_cents');
  for (const role of ['anon', 'authenticated', 'service_role', 'metabase_ro', 'crt_reporting']) {
    for (const fn of ['public._order_returned_cents_20270420(uuid)', 'public._commission_split_cents_20270420(numeric,uuid[],numeric[],numeric)',
      'public._commission_return_ledger_20270420(uuid)', 'public._order_billed_cents_20270420(uuid,date)', 'public._order_billed_booked_cents_20270420(uuid,date,boolean)']) {
      assert.equal(scalar(`SELECT has_function_privilege('${role}', '${fn}', 'EXECUTE');`), 'f', `ROLES: ${role} can run ${fn}`);
    }
  }
  {
    const order = sale('roles');
    deliver(order, 100, 'roles');
    const r = ret(order, 20, 'roles');
    const viaApi = await session(issue(r, 'crt-roles-ic'));
    assert.equal(viaApi.status, 0, viaApi.out);
    assert.equal(rows(order), '192.00+4800/128.00+3200|320.00', 'ROLES: a credit through the API role did not move the rows');
  }
  {
    // returned_cents is never typed in: not by the server role, not with the settle's own flag set; and never below zero.
    const row = scalar(`SELECT id FROM public.commissions WHERE order_id = '${old}' AND split_percentage = 60;`);
    const typed = psql(`BEGIN; SET LOCAL ROLE service_role; SET LOCAL crx.commission_return_settle = '${old}';
      UPDATE public.commissions SET returned_cents = 5000 WHERE id = '${row}'; COMMIT;`, { allowFailure: true });
    assert.match(typed.stderr, /COMMISSION_RETURNED_CENTS_BY_SETTLE_ONLY/, `GUARD: returned_cents was typed in: ${typed.stderr}`);
    assert.equal(scalar(`BEGIN; SET LOCAL ROLE service_role; SET LOCAL crx.commission_return_settle = '${old}';
      UPDATE public.commissions SET commission_amount = 200 WHERE id = '${row}'; RESET ROLE;
      SELECT returned_cents FROM public.commissions WHERE id = '${row}'; ROLLBACK;`), '4000', 'GUARD: a written $200.00 must start again from no return (a fifth off it), whoever sets the flag');
    // nor written back at the value it has, alone or beside the amount: the return would come off twice
    for (const set of ['returned_cents = returned_cents', 'returned_cents = returned_cents, commission_amount = commission_amount']) {
      const same = psql(`BEGIN; SET LOCAL ROLE service_role; UPDATE public.commissions SET ${set} WHERE id = '${row}'; COMMIT;`, { allowFailure: true });
      assert.match(same.stderr, /COMMISSION_RETURNED_CENTS_BY_SETTLE_ONLY/, `GUARD: ${set} was accepted: ${same.stderr}`);
    }
    assert.equal(rows(old), '192.00+4800/128.00+3200|320.00', 'GUARD: a refused write moved the rows');
    const below = psql(`BEGIN; SET LOCAL crx.commission_return_settle = '${old}';
      UPDATE public.commissions SET returned_cents = -1 WHERE id = '${row}'; COMMIT;`, { allowFailure: true });
    assert.match(below.stderr, /commissions_returned_cents_non_negative_chk/, `GUARD: returned_cents below zero: ${below.stderr}`);
    console.log('[case] 5a GUARD: returned_cents cannot be written, typed in or unchanged, by the server role or with the settle\'s flag, nor go below zero');
  }
  const ledgerSeen = (uid) => scalar(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated;
    SELECT count(*) FROM public.commission_return_takebacks; ROLLBACK;`);
  assert.equal(ledgerSeen(REP), '0', 'ROLES: a rep reads the take-back ledger');
  assert.notEqual(ledgerSeen(ADMIN), '0', 'ROLES: an admin cannot read the take-back ledger');
  assert.equal(scalar("SELECT has_table_privilege('anon', 'public.commission_return_takebacks', 'SELECT') OR has_table_privilege('authenticated', 'public.commission_return_takebacks', 'INSERT,UPDATE,DELETE') OR has_table_privilege('metabase_ro', 'public.commission_return_takebacks', 'SELECT') OR has_sequence_privilege('service_role', 'public.commission_return_takebacks_id_seq', 'USAGE,UPDATE') OR has_table_privilege('crt_reporting', 'public.commission_return_takebacks', 'SELECT') OR has_sequence_privilege('crt_reporting', 'public.commission_return_takebacks_id_seq', 'USAGE,SELECT,UPDATE');"), 'f', 'ROLES: the ledger is writable, or readable by anon or the reporting login');
  console.log('[case] 5 ROLES: a rep reads returned_cents on his rows (only them) and no take-back; an admin reads the take-backs; nobody signed in can write them; no API role or reporting login can run the helpers; an admin\'s credit through the API role moves the rows');
  await reportsAsTheOfficeSeesThem();
  writerInventory();
  await refusedAfterACredit();
  // 5f the real Fix Delivery on a sale with a credited return: refused on both of its deliveries, and nothing moves.
  {
    const order = sale('fix-real');
    deliver(order, 60, 'fix-real');
    ret(order, 20, 'fix-real', { issue: true });
    deliver(order, 40, 'fix-real2', { post: false });
    const was = `${rows(order)} ${taken(order)}`;
    const outcomes = ['fix-real', 'fix-real2'].map((tag) => {
      const id = scalar(`SELECT id FROM public.deliveries WHERE delivery_number = 'CRT-${tag}-${RUN}';`);
      const r = psql(`BEGIN; ${claims(ADMIN)} SELECT public.fix_delivery('${id}', 'Real-schema proof: wrong quantity', public.preview_fix_delivery('${id}') ->> 'plan_token', 'crt-fix-${tag}-${RUN}'); COMMIT;`, { allowFailure: true });
      return r.status === 0 ? 'done' : /ERROR:\s+(.*)/.exec(r.stderr)?.[1];
    });
    for (const outcome of outcomes) assert.match(outcome, /^FIX_DELIVERY_REFUSED: A return is open or done/, `FIX DELIVERY: ${outcomes}`);
    assert.equal(`${rows(order)} ${taken(order)}`, was, 'FIX DELIVERY: a refused fix moved the rows or the take-backs');
    console.log('[case] 5f FIX DELIVERY: the real action is refused on a sale with a credited return, and nothing moves');
  }
  // 5e an admin's own edit of a commission row (no screen does this) on a sale with a return: the sale settles at once.
  {
    const order = sale('direct-edit');
    deliver(order, 100, 'direct-edit');
    ret(order, 20, 'direct-edit', { issue: true });
    const added = await session(`INSERT INTO public.commissions (order_id, customer_id, recipient, recipient_user_id, split_percentage, commission_amount, order_date, season, order_number, customer_name, status)
      SELECT order_id, customer_id, recipient, recipient_user_id, 25, 100, order_date, season, order_number, customer_name, 'pending' FROM public.commissions WHERE order_id = '${order}' AND split_percentage = 40;`);
    assert.equal(added.status, 0, `DIRECT EDIT: ${added.out}`);
    assert.equal(scalar(`SELECT commission_amount || '+' || returned_cents FROM public.commissions WHERE order_id = '${order}' AND split_percentage = 25;`), '80.00+2000', 'DIRECT EDIT: an added row must give up its share at once');
    tx(`UPDATE public.commissions SET deleted_at = now() WHERE order_id = '${order}' AND split_percentage = 25; SELECT public._settle_order_commission_20270306('${order}');`);
    psql(`SET session_replication_role = replica; UPDATE public.commissions SET returned_cents = 0 WHERE order_id = '${order}' AND split_percentage = 25;`, { user: 'supabase_admin' });
    const only = `WHERE order_id = '${order}' AND split_percentage = 60`;
    const figures = () => scalar(`SELECT (SELECT commission_amount || '+' || returned_cents FROM public.commissions ${only}) || ' ' || (SELECT sum(cents) FROM public.commission_return_takebacks WHERE order_id = '${order}');`);
    assert.equal(figures(), '192.00+4800 8000', 'DIRECT EDIT: the fixture');
    const edit = await session(`UPDATE public.commissions SET commission_amount = 200 ${only};`);
    assert.equal(edit.status, 0, `DIRECT EDIT: ${edit.out}`);
    assert.equal(figures(), '160.00+4000 7200', 'DIRECT EDIT: a written amount must give up its share at once');
    // the commission history ends on the settled amounts, for one row and for two written by one statement
    const lastHistory = () => scalar(`SELECT string_agg((SELECT h.amount_cents FROM public.commission_earned_state_ledger h WHERE h.commission_id = c.id ORDER BY h.id DESC LIMIT 1)::text, '/' ORDER BY c.split_percentage DESC)
      FROM public.commissions c WHERE c.order_id = '${order}' AND c.deleted_at IS NULL;`);
    assert.equal(lastHistory(), '16000/12800', 'DIRECT EDIT: the history must end on the settled amount');
    const both = await session(`UPDATE public.commissions SET commission_amount = CASE split_percentage WHEN 60 THEN 240 ELSE 160 END WHERE order_id = '${order}' AND deleted_at IS NULL;`);
    assert.equal(both.status, 0, `DIRECT EDIT: ${both.out}`);
    assert.equal(`${rows(order)} ${lastHistory()}`, '192.00+4800/128.00+3200|320.00 19200/12800', 'DIRECT EDIT: two rows in one statement');
    const hide = await session(`UPDATE public.commissions SET deleted_at = now() ${only};`);
    assert.equal(hide.status, 0, `DIRECT EDIT: ${hide.out}`);
    assert.equal(scalar(`SELECT sum(cents) FROM public.commission_return_takebacks WHERE order_id = '${order}';`), '3200', 'DIRECT EDIT: a hidden row must leave no take-back behind');
    psql(`SET session_replication_role = replica; UPDATE public.commissions SET returned_cents = 0 ${only};`, { user: 'supabase_admin' });  // (the reverse below names a hidden row)
    // a row tied to an invoice by hand is no longer an order commission to the reports: its take-back goes, and comes back with it
    for (const [to, want] of [[`'${scalar(`SELECT id FROM public.invoices WHERE order_id = '${order}' AND invoice_type = 'chemical_sale';`)}'`, '0'], ['NULL', '3200']]) {
      const tie = await session(`UPDATE public.commissions SET invoice_id = ${to} WHERE order_id = '${order}' AND split_percentage = 40;`);
      assert.equal(tie.status, 0, `DIRECT EDIT: ${tie.out}`);
      assert.equal(scalar(`SELECT sum(cents) FROM public.commission_return_takebacks WHERE order_id = '${order}';`), want, `DIRECT EDIT: invoice_id set to ${to}`);
    }
    // a row moved to another sale by hand: what its first sale took back is given back there and taken again on the other,
    // whichever sale settles first, and settling either again writes nothing
    const other = sale('direct-move');
    deliver(other, 100, 'direct-move');
    ret(other, 20, 'direct-move', { issue: true });
    const plain = sale('direct-plain');
    deliver(plain, 100, 'direct-plain');
    const moved = scalar(`SELECT id FROM public.commissions WHERE order_id = '${order}' AND split_percentage = 40;`);
    const where = () => scalar(`SELECT (SELECT commission_amount || '+' || returned_cents FROM public.commissions WHERE id = '${moved}')
      || ' ' || (SELECT string_agg(COALESCE((SELECT sum(t.cents) FROM public.commission_return_takebacks t WHERE t.commission_id = '${moved}' AND t.order_id = o.id), 0)::text, '/' ORDER BY o.n)
           FROM unnest(ARRAY['${order}', '${other}', '${plain}']::uuid[]) WITH ORDINALITY AS o(id, n));`);
    assert.equal(where(), '128.00+3200 3200/0/0', 'DIRECT MOVE: the fixture');
    for (const [to, want] of [[other, '128.00+3200 0/3200/0'], [order, '128.00+3200 3200/0/0'], [plain, '160.00+0 0/0/0'], [order, '128.00+3200 3200/0/0']]) {
      const move = await session(`UPDATE public.commissions SET order_id = '${to}' WHERE id = '${moved}';`);
      assert.equal(move.status, 0, `DIRECT MOVE: ${move.out}`);
      assert.equal(where(), want, 'DIRECT MOVE: the row and its take-backs after the move');
      for (const again of [order, other, plain, order]) scalar(`SELECT public._settle_order_commission_20270306('${again}');`);
      assert.equal(where(), want, 'DIRECT MOVE: settling the sales again moved it');
    }
    console.log('[case] 5e DIRECT EDIT: an admin adding, writing, hiding, re-tying or moving a commission row on a sale with a return: the sale settles at once, in the rows and the take-backs, and the commission history ends on the settled amounts');
  }
  // 6. ATTACK
  await attack();
  const afterBodies = bodies();
  // 7. RE-APPLY
  const again = applyAsOneMessage(CAND_PATH, { allowFailure: true });
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /COMMISSION_FOLLOWS_RETURNS_PREFLIGHT: already applied/);
  assert.equal(bodies(), afterBodies);
  console.log('[case] 7 RE-APPLY: refused by the preflight');
  // 8. ROLLBACK
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/rev.sql'], { input: lf(path.join(SMOKE, REVERSE)) });
  const autoRev = psqlFile('/tmp/rev.sql', []);
  assert.notEqual(autoRev.status, 0, 'ROLLBACK: the reverse must refuse to run outside one transaction');
  assert.equal(bodies(), afterBodies, 'ROLLBACK: an autocommit reverse changed something');
  // (fixtures, each put back: a row paid after its return, as payouts will do once they are on; cancelled or hidden by hand)
  const only = `WHERE order_id = '${old}' AND split_percentage = 60`;
  for (const [what, set, undo] of [['paid', "status = 'paid'", "status = 'pending'"], ['cancelled', "status = 'cancelled'", "status = 'pending'"],
    ['hidden', 'deleted_at = now()', 'deleted_at = NULL'],
    ['tied', `invoice_id = (SELECT id FROM public.invoices WHERE order_id = '${old}' AND invoice_type = 'chemical_sale' LIMIT 1)`, 'invoice_id = NULL']]) {
    psql(`SET session_replication_role = replica; UPDATE public.commissions SET ${set} ${only};`, { user: 'supabase_admin' });
    const stuck = psqlFile('/tmp/rev.sql', ['-1']);
    assert.match(stuck.stderr, /COMMISSION_FOLLOWS_RETURNS_REVERSE_PAID_ROW/, `ROLLBACK: a ${what} row carrying a return must stop the reverse: ${stuck.stderr}`);
    assert.equal(bodies(), afterBodies, `ROLLBACK: a reverse stopped by a ${what} row changed something`);
    if (what === 'hidden' || what === 'cancelled') {
      // the message's own advice, with every trigger on (rolled back): the full amount written back clears the row and loses nothing
      assert.equal(scalar(`BEGIN; UPDATE public.commissions SET commission_amount = commission_amount + returned_cents / 100.0 ${only}; SELECT commission_amount || '+' || returned_cents FROM public.commissions ${only}; ROLLBACK;`), '240.00+0', `ROLLBACK: the advice for a ${what} row does not put its full amount back`);
    }
    if (what === 'paid') {
      assert.equal(scalar(`BEGIN; UPDATE public.commissions SET commission_amount = commission_amount ${only}; SELECT returned_cents FROM public.commissions ${only}; ROLLBACK;`), '4800', 'GUARD: the same amount written on a paid row lost its return');
      assert.equal(scalar(`BEGIN; UPDATE public.commissions SET commission_amount = commission_amount + 0.004 ${only}; SELECT commission_amount || '+' || returned_cents FROM public.commissions ${only}; ROLLBACK;`), '192.00+4800', 'GUARD: a part of a cent written on a paid row lost its return');
    }
    psql(`SET session_replication_role = replica; UPDATE public.commissions SET ${undo} ${only};`, { user: 'supabase_admin' });
  }
  const everyRow = (cents) => scalar(`SELECT md5(string_agg(id || ':' || (${cents})::numeric(20,2), ',' ORDER BY id)) || ' ' || count(*) FROM public.commissions WHERE deleted_at IS NULL AND status = 'pending';`);
  const beforeReturns = everyRow('commission_amount + returned_cents / 100.0');
  const back = psqlFile('/tmp/rev.sql', ['-1']);
  assert.equal(back.status, 0, `${back.stdout}\n${back.stderr}`);
  assert.match(back.stderr, /REVERSE_OK/);
  assert.equal(everyRow('commission_amount'), beforeReturns, 'ROLLBACK: a pending row is not back on its amount before returns');
  assert.equal(scalar(`SELECT count(*) FROM public.commissions c WHERE c.order_id IS NOT NULL AND c.invoice_id IS NULL AND c.deleted_at IS NULL AND c.status = 'pending'
      AND abs(c.commission_amount - public.compute_commission_amount(public._order_commission_base_20270306(c.order_id), c.split_percentage)) < 0.05
      AND c.order_profit IS DISTINCT FROM public._order_commission_base_20270306(c.order_id);`), '0', 'ROLLBACK: a row is back on its amount but not on its base');
  assert.equal(bodies(), M4_BODIES, 'ROLLBACK: M4\'s bodies are not restored byte for byte');
  assert.equal(scalar("SELECT count(*) FROM information_schema.columns WHERE table_name = 'commissions' AND column_name = 'returned_cents';"), '0', 'ROLLBACK: the column is left');
  assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE proname LIKE '%_20270420' AND pronamespace = 'public'::regnamespace;"), '0', 'ROLLBACK: a helper is left');
  assert.equal(scalar("SELECT to_regclass('public.commission_return_takebacks') IS NULL;"), 't', 'ROLLBACK: the take-back ledger is left');
  assert.equal(rowsOld(old), '240.00/160.00|400.00', 'ROLLBACK: the backfilled sale is not back on the base before returns');
  assert.match(psqlFile('/tmp/rev.sql', ['-1']).stderr, /COMMISSION_FOLLOWS_RETURNS_REVERSE_PREFLIGHT/, 'a second reverse must be refused');
  expectBefore('ROLLBACK');
  console.log('[case] 8 ROLLBACK: refused outside one transaction, and by name while a paid, cancelled or hidden row, or one tied to an invoice, still carries a return; restores M4\'s bodies byte for byte, the rows before returns and the BEFORE behaviour; a second reverse is refused');
  // (the ledger row stays through a reverse, so the re-apply is the file alone in one transaction)
  const reapplied = psqlFile('/tmp/cand.sql', ['-1']);
  assert.match(reapplied.stderr, /POSTFLIGHT_OK/, `the candidate re-applies after the reverse: ${reapplied.stderr}`);
  assert.ok(chain(NEW_CHAIN).pass, 'RE-APPLY after reverse: the chain fails');
  assert.equal(rows(old), '192.00+4800/128.00+3200|320.00', 'RE-APPLY after reverse: the backfill did not settle the sale again');
  console.log('[case] 9 the candidate re-applies after the reverse; the chain passes and the sale is settled again');
  console.log('COMMISSION_FOLLOWS_RETURNS_PROOF_PASS');
}

try { await main(); } finally { if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
