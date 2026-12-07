#!/usr/bin/env node
/**
 * Real-schema proof for 20270420090000_commission_follows_credited_returns.sql (a credited return reduces the rep's
 * commission; Mason, 3 Dec: "10 ordered, 6 billed, 2 returned → commission on 4", before M16 payouts).
 *
 * Builds the checked-in production baseline in a network-disabled PostgreSQL container, replays every migration before
 * the candidate, seeds invented users, two customers and two products, then:
 *   1. BEFORE: smoke-commission-follows-returns.sql fails each return case (A-H, J, L-N, Q) with its own words, none
 *      because its fixture failed; the controls (I, K, O) pass; the covering chains are recorded;
 *   2. AUTOCOMMIT: run statement by statement the file stops at its preflight and changes nothing; CLOSED MONTH: a
 *      return credit dated in a closed month stops the apply by name;
 *   3. APPLY (one message, committed) while a writer holds the credited sale's row lock and then writes its commission
 *      rows (Sol r2 HIGH 7): no deadlock, POSTFLIGHT_OK; the sale is settled by the backfill, its take-back dated on its
 *      credit's day;
 *   4. AFTER: the chain passes; every covering chain shows exactly what it showed before;
 *   5. ROLES: a rep reads returned_cents on his own rows; the helpers are not callable by anon or authenticated; an
 *      admin's credit through the API role moves the rows;
 *   6. ATTACK: credit vs post on the same sale (both orders), two credits at once, a void vs a new credit, a replayed
 *      credit and a replayed void: no deadlock, and the cents are the same as one after the other; CLOSED MONTH (Sol r2
 *      HIGH 3): Cancel Remaining after the credit's month closed leaves that month exactly as it was and takes the
 *      change in the open month; the reverse then stops by name on the closed month's take-back;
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

const CANDIDATE = '20270420090000_commission_follows_credited_returns.sql';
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
  'public._invoice_lines_settle_commission_20270306()',
  'public._report_commission_cents_20270203(date,date)',
];
const M4_BODIES = 'e7b37ce84c35899aef99ffd030a4f711,f5c2e4236728a2748127ebf285efe198,cab4541d7dfad65ba21d183c9795653e';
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
  ['L', /\(L\) 60 billed at \$12, 20 returned: want 182\.40\/121\.60\|304\.00 earned 19200, got 240\.00\/160\.00\|400\.00 earned 28800/, 'invoice price (Sol r2 HIGH 2)'],
  ['N', /\(N\) 5¢ at 56\/33\/11, 4 of 5 returned: want 0\.01\/0\.00\/0\.00\|0\.01 lowest 0\.00, got 0\.03\/0\.02\/0\.00\|0\.05 lowest 0\.00/, 'cents: no row below zero'],
  ['M', /\(M\) a row paid before the return: want 240\.00\/128\.00\|400\.00 earned 32000, got 240\.00\/160\.00\|400\.00 earned 40000/, 'a row paid before the return'],
  ['Q', /\(Q\) the 60% row alone, 50 of 100 returned: want 120\.00\|200\.00, got 240\.00\|400\.00/, 'a live set under 100% (Sol r2 MED 11)'],
];
const GUARDS = [['I', 'a $0 return of unbilled units (X9) moves nothing'], ['K', 'a sale with no return is never touched'],
  ['O', 'a report range ending before it starts earns nothing']];

function seed() {
  seedUsers();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
      ('${REP2}', 'cr-rep2@example.invalid', '{"full_name":"[PROVER] Rep 2","role":"sales_rep"}'::jsonb),
      ('${id('b5')}', 'cr-admin2@example.invalid', '{"full_name":"[PROVER] Admin 2","role":"admin"}'::jsonb),
      ('${id('b7')}', 'cr-office@example.invalid', '{"full_name":"[PROVER] Office","role":"office"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;`);
  // f1 is the chain's $6/Gal product; f2 (gal, a day older) is the product A2's and X9's chains pick.
  psql(`SET session_replication_role = replica;
    INSERT INTO public.customers (id, farm_name, is_active, created_at) VALUES
      ('${CUST}', '[PROVER] CRT Farm', true, now() - interval '3 minutes'),
      ('${id('c2')}', '[PROVER] CRT Landlord', true, now() - interval '2 minutes') ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active, created_at) VALUES
      ('${PROD}', '[PROVER] CRT Herbicide', 'CRT-1', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 6, 10, 10, 10, 1, true, now()),
      ('${id('f2')}', '[PROVER] CRT A2 Herbicide', 'A2-1', 'liquid', 'gal', 'gal', 'oz', 'gal', 24, 30, 30, 30, 1, true, now() - interval '1 day')
      ON CONFLICT (id) DO NOTHING;
    UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      SELECT p.id, 'Main Warehouse', p.inventory_unit, 100000, 0, 0 FROM public.products p
       WHERE p.id IN ('${PROD}', '${id('f2')}') AND NOT EXISTS (SELECT 1 FROM public.inventory i WHERE i.product_id = p.id);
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
  const broken = [...r.fail.matchAll(/\(([A-Q])\) setup failed: [^;]*/g)].map((m) => m[0]);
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
  .replace(/\b(SMK|RMA|INV|CM|CRT)-[\w-]+/g, '<no>').replace(/\b(?=[0-9]*[a-f])[0-9a-f]{8}\b/g, '<sfx>');  // a suffix has a letter; an amount never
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
    ORDER BY split_percentage DESC, recipient) || '|' || to_char(max(order_profit), 'FM999990.00')
  FROM public.commissions WHERE order_id = '${order}' AND deleted_at IS NULL AND status <> 'cancelled';`);
const rowsOld = (order) => scalar(`SELECT string_agg(to_char(commission_amount, 'FM999990.00'), '/'
    ORDER BY split_percentage DESC, recipient) || '|' || to_char(max(order_profit), 'FM999990.00')
  FROM public.commissions WHERE order_id = '${order}' AND deleted_at IS NULL AND status <> 'cancelled';`);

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
function deliver(order, qty, tag, { post = true } = {}) {
  tx(`DO $s$
    DECLARE v_d uuid; v_inv uuid;
    BEGIN
      INSERT INTO public.deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        SELECT 'CRT-${tag}-${RUN}', o.id, o.customer_id, 'scheduled', (now() AT TIME ZONE 'America/Chicago')::date, '${ADMIN}'
          FROM public.orders o WHERE o.id = '${order}' RETURNING id INTO v_d;
      INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_d, oi.id, oi.product_id, ${qty}, 'Gal' FROM public.order_items oi WHERE oi.order_id = '${order}';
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
function ret(order, qty, tag, { issue = false } = {}) {
  tx(`DO $s$
    DECLARE v_r uuid;
    BEGIN
      v_r := (public.create_return(jsonb_build_object('customer_id', '${CUST}', 'order_id', '${order}', 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', ${qty}, 'condition', 'unopened', 'restock', false))
           FROM public.order_items oi WHERE oi.order_id = '${order}'), 'crt-ret-${tag}-${RUN}') ->> 'return_id')::uuid;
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
    // (Sol r1 LOW 18, r2 MED 19) the second really met the first: it ended only after the first committed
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
    // 6d replays: the same keys again change nothing.
    const again = await session(`${voiding}\n${issue(r2, 'crt-atk-vc2')}`);
    assert.equal(again.status, 0, `ATTACK (replay): ${again.out}`);
    assert.equal(rows(order), '216.00+2400/144.00+1600|360.00', 'ATTACK (replay): rows moved');
    assert.equal(scalar(`SELECT count(*) FROM public.invoices WHERE order_id = '${order}' AND invoice_type = 'credit_memo';`), '2', 'ATTACK (replay): a memo was added');
    console.log(`[case] 6c ATTACK a credit memo voided while another return is credited: no deadlock (${how}); only the live 10 come off ($216.00/$144.00)`);
    console.log('[case] 6d ATTACK the void and the credit replayed with their keys: nothing moves, no new memo');
  }
  await closedMonth();
}

// 6e (Sol r2 HIGH 3; Mason, M7: "The closed month's numbers should never change; the correction lands in the open
// month"). 60 gal at $10 (cost $6) and 1 gal at cost ($24, no profit), so Cancel Remaining changes only the booked
// total, not the $240 base; the 60 billed at $10.40 ($624, the whole booking), so the billed share stays the whole base
// and only the take-back can move. Billed and credited last month, the month closed, then Cancel Remaining today.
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
        jsonb_build_object('product_id', '${id('f2')}', 'product_name', '[PROVER] CRT at cost', 'quantity', 1,
          'price_per_unit', 24, 'unit_cost', 24, 'unit_size', 'gal')), '${ADMIN}', 'crt-order-${tag}-${RUN}') ->> 'order_id');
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
      PERFORM public.save_invoice(
        (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM public.invoices i WHERE i.id = v_inv),
        (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
            'description', ii.description, 'quantity', ii.quantity, 'unit_price_cents', 1040,
            'loaded_price_cents', ii.unit_price_cents, 'price_change_reason', 'Real-schema proof: priced up',
            'extended_cents', round(ii.quantity * 1040)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
           FROM public.invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
        'crt-price-${tag}-${RUN}');
      ${step}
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
    || ' ' || (SELECT earned_cents FROM public._report_commission_cents_20270203((${lastMonth} + interval '1 month')::date, (${lastMonth} + interval '2 months - 1 day')::date));`).split(' ').map(Number);
  assert.equal(rows(order), '96.00+4800/64.00+3200|160.00', 'CLOSED MONTH: 20 of 60 back at $10.40 on a $624 booking');
  const [closed0, open0] = pnl();
  tx(`SELECT public.cancel_order('${order}', '${ADMIN}', 'crt-cancel-${tag}-${RUN}'); ${step}`);
  assert.equal(rows(order), '94.08+4992/62.72+3328|156.80', 'CLOSED MONTH: Cancel Remaining (booked $600)');
  const [closed1, open1] = pnl();
  assert.equal(closed1 - closed0, 0, `CLOSED MONTH: Cancel Remaining moved the closed month by ${closed1 - closed0}`);
  assert.equal(open1 - open0, -320, `CLOSED MONTH: the open month should take back $3.20 more, moved ${open1 - open0}`);
  console.log('[case] 6e CLOSED MONTH: billed and credited last month, the month closed, Cancel Remaining today: the closed month does not move; the open month takes back the $3.20 the smaller booking adds');
  // The reverse would hand that closed month its take-back back: it stops by name, changing nothing.
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/rev.sql'], { input: lf(path.join(SMOKE, REVERSE)) });
  const before = bodies();
  const refused = psqlFile('/tmp/rev.sql', ['-1']);
  assert.notEqual(refused.status, 0, 'CLOSED MONTH: the reverse must stop');
  assert.match(refused.stderr, /COMMISSION_FOLLOWS_RETURNS_REVERSE_CLOSED_MONTH: these closed months have commission take-backs: /);
  assert.equal(bodies(), before, 'CLOSED MONTH: a stopped reverse changed a body');
  psql(`SET session_replication_role = replica; DELETE FROM public.accounting_periods WHERE period_start = ${lastMonth};`, { user: 'supabase_admin' });
  console.log('[case] 6f CLOSED MONTH: the reverse stops by name while a closed month holds a take-back, changing nothing');
}

async function main() {
  if (!REUSE) {
    buildContainer({ stopBefore: CANDIDATE });
    seed();
  } else {
    // (Sol r2 HIGH 8) only a container this prover built and seeded: its name and its seeded customer
    assert.match(NAME, /^crx-/, `REUSE: ${NAME} is not a prover container`);
    assert.equal(scalar(`SELECT count(*) FROM public.customers WHERE id = '${CUST}' AND farm_name IN ('[PROVER] CRT Farm', '[CRT] Farm');`), '1', `REUSE: ${NAME} was not seeded by this prover`);
    // A reused container an earlier run left applied (or reversed with its ledger row): put it back before the candidate.
    if (scalar("SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.commissions'::regclass AND attname = 'returned_cents' AND NOT attisdropped;") === '1') {
      docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/rev.sql'], { input: lf(path.join(SMOKE, REVERSE)) });
      assert.equal(psqlFile('/tmp/rev.sql', ['-1']).status, 0, 'REUSE: the reverse failed');
    }
    psql("DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270420090000';");
  }
  assert.equal(bodies(), M4_BODIES, 'the settle, line trigger and report bodies must be M4\'s (the candidate pins them)');
  // 1. BEFORE
  expectBefore('BEFORE');
  const coveringBefore = covering('BEFORE');
  // A sale credited before the apply: the backfill must settle it.
  const old = sale('backfill');
  deliver(old, 100, 'backfill');
  ret(old, 20, 'backfill', { issue: true });
  assert.equal(rowsOld(old), '240.00/160.00|400.00', 'BEFORE: a credited return already moves commission');
  // 2. AUTOCOMMIT
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/cand.sql'], { input: lf(CAND_PATH) });
  const auto = psqlFile('/tmp/cand.sql', []);
  assert.notEqual(auto.status, 0);
  assert.match(`${auto.stdout}\n${auto.stderr}`, /COMMISSION_FOLLOWS_RETURNS_NOT_IN_TRANSACTION|"commission_follows_credited_returns_tx" does not exist|LOCK TABLE can only be used in transaction blocks/);
  assert.equal(bodies(), M4_BODIES, 'AUTOCOMMIT: a body changed');
  assert.equal(scalar("SELECT count(*) FROM information_schema.columns WHERE table_name = 'commissions' AND column_name = 'returned_cents';"), '0');
  console.log('[case] 2 AUTOCOMMIT: run statement by statement, the file stops at its preflight and changes nothing');
  // 2b. CLOSED MONTH (Sol r1 HIGH 3): a return credit dated in a closed month stops the apply by name, changing nothing.
  const memoNumber = scalar(`SELECT i.invoice_number FROM public.invoices i WHERE i.order_id = '${old}' AND i.invoice_type = 'credit_memo';`);
  // (fixture: written past the close guards, which would ask for every draft of the month to be posted first)
  psql(`SET session_replication_role = replica;
    INSERT INTO public.accounting_periods (period_start, period_end, status)
    SELECT date_trunc('month', invoice_date)::date, (date_trunc('month', invoice_date) + interval '1 month - 1 day')::date, 'closed'
      FROM public.invoices WHERE invoice_number = '${memoNumber}'
    ;`, { user: 'supabase_admin' });  // (the month has no period row yet: the chains close their own)
  const stopped = applyAsOneMessage(CAND_PATH, { allowFailure: true });
  assert.notEqual(stopped.status, 0, 'CLOSED MONTH: the apply must stop');
  assert.match(stopped.stderr, new RegExp(`COMMISSION_FOLLOWS_RETURNS_CLOSED_MONTH: these return credits are dated in a closed month: .*${memoNumber} \\(`));
  assert.equal(bodies(), M4_BODIES, 'CLOSED MONTH: a stopped apply changed a body');
  psql(`SET session_replication_role = replica;
    DELETE FROM public.accounting_periods WHERE period_start = (SELECT date_trunc('month', invoice_date)::date
    FROM public.invoices WHERE invoice_number = '${memoNumber}');`, { user: 'supabase_admin' });
  console.log(`[case] 2b CLOSED MONTH: a return credit dated in a closed month stops the apply by name (${memoNumber}), changing nothing`);
  // 3. APPLY, while a writer holds the credited sale's row lock for 3 s and then writes its commission rows (Sol r2
  // HIGH 7: before the orders lock, the backfill waited for that sale while holding the rows the writer needed next).
  docker(['exec', '-i', NAME, 'sh', '-c', 'cat > /tmp/writer.sql'], { input: `BEGIN;
SELECT 1 FROM public.orders WHERE id = '${old}' FOR NO KEY UPDATE;
SELECT pg_sleep(3);
UPDATE public.commissions SET commission_amount = commission_amount WHERE order_id = '${old}';
COMMIT;\n` });
  const writer = new Promise((resolve) => {
    const child = spawn('docker', ['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '/tmp/writer.sql'], { cwd: ROOT });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out }));
  });
  await pause(800);
  const applyStarted = Date.now();
  const applied = applyAsOneMessage(CAND_PATH, { allowFailure: true });
  const applyWaited = Date.now() - applyStarted;
  const held = await writer;
  assert.ok(!/deadlock detected/.test(`${held.out}\n${applied.stderr}`), `APPLY: deadlock with an order writer\n${held.out}\n${applied.stderr}`);
  assert.equal(held.status, 0, `APPLY: the order writer failed\n${held.out}`);
  assert.equal(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);
  assert.ok(applyWaited >= 1500, `APPLY: it ended ${applyWaited} ms in, so it never met the writer`);
  assert.match(applied.stderr, /POSTFLIGHT_OK/);
  assert.match(applied.stderr, /COMMISSION_FOLLOWS_RETURNS: [1-9]\d* pending commission row\(s\) settled/);
  assert.equal(rows(old), '192.00+4800/128.00+3200|320.00', 'APPLY: the backfill did not settle a sale credited before it');
  const memoDay = scalar(`SELECT invoice_date FROM public.invoices WHERE order_id = '${old}' AND invoice_type = 'credit_memo';`);
  assert.equal(scalar(`SELECT string_agg(t.recognized_on || ':' || t.cents, ',' ORDER BY t.cents DESC) FROM public.commission_return_takebacks t
    JOIN public.commissions c ON c.id = t.commission_id WHERE c.order_id = '${old}';`), `${memoDay}:4800,${memoDay}:3200`, 'APPLY: the take-backs are not on the credit\'s day');
  console.log(`[case] 3 APPLY: one message, while an order writer held the credited sale and then wrote its commission rows: no deadlock (the apply waited ${Math.round(applyWaited / 100) / 10} s for it), POSTFLIGHT_OK; the sale is settled ($240.00/$160.00 → $192.00/$128.00), its take-backs on the credit's day`);
  // 4. AFTER
  const after = chain(NEW_CHAIN);
  assert.ok(after.pass, `AFTER: the chain fails: ${after.fail}`);
  console.log('[case] 4a AFTER: every case passes (A-N): 10/6/2 → commission on 4; a discount, Cancel Remaining, partial returns, a return after payment, a voided credit, a Bill Split payer, a closed month (the take-back lands in the open month), a replay, a price over the booked one, a row paid before the return (kept, and taken back in the reports) and cents (no row below zero); the controls hold');
  covering('AFTER', coveringBefore);
  console.log('[case] 4b AFTER: every covering chain shows exactly what it showed before');
  // 5. ROLES
  assert.equal(scalar(`BEGIN; ${claims(REP)} SET LOCAL ROLE authenticated;
    SELECT string_agg(returned_cents::text, ',') FROM public.commissions WHERE order_id = '${old}'; ROLLBACK;`), '4800', 'ROLES: the rep reads his own returned_cents');
  for (const role of ['anon', 'authenticated']) {
    for (const fn of ['public._order_returned_cents_20270420(uuid)', 'public._commission_largest_remainder_20270420(bigint,uuid[],numeric[])',
      'public._commission_return_ledger_20270420(uuid,date,date)']) {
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
  const ledgerSeen = (uid) => scalar(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated;
    SELECT count(*) FROM public.commission_return_takebacks; ROLLBACK;`);
  assert.equal(ledgerSeen(REP), '0', 'ROLES: a rep reads the take-back ledger');
  assert.notEqual(ledgerSeen(ADMIN), '0', 'ROLES: an admin cannot read the take-back ledger');
  assert.equal(scalar("SELECT has_table_privilege('anon', 'public.commission_return_takebacks', 'SELECT') OR has_table_privilege('authenticated', 'public.commission_return_takebacks', 'INSERT,UPDATE,DELETE');"), 'f', 'ROLES: the ledger is writable or readable by anon');
  console.log('[case] 5 ROLES: a rep reads returned_cents on his rows (only them) and no take-back; an admin reads the take-backs; nobody signed in can write them; anon and authenticated cannot run the helpers; an admin\'s credit through the API role moves the rows');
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
  const back = psqlFile('/tmp/rev.sql', ['-1']);
  assert.equal(back.status, 0, `${back.stdout}\n${back.stderr}`);
  assert.match(back.stderr, /REVERSE_OK/);
  assert.equal(bodies(), M4_BODIES, 'ROLLBACK: M4\'s bodies are not restored byte for byte');
  assert.equal(scalar("SELECT count(*) FROM information_schema.columns WHERE table_name = 'commissions' AND column_name = 'returned_cents';"), '0', 'ROLLBACK: the column is left');
  assert.equal(scalar("SELECT count(*) FROM pg_proc WHERE proname LIKE '%_20270420' AND pronamespace = 'public'::regnamespace;"), '0', 'ROLLBACK: a helper is left');
  assert.equal(scalar("SELECT to_regclass('public.commission_return_takebacks') IS NULL;"), 't', 'ROLLBACK: the take-back ledger is left');
  assert.equal(rowsOld(old), '240.00/160.00|400.00', 'ROLLBACK: the backfilled sale is not back on the base before returns');
  assert.match(psqlFile('/tmp/rev.sql', ['-1']).stderr, /COMMISSION_FOLLOWS_RETURNS_REVERSE_PREFLIGHT/, 'a second reverse must be refused');
  expectBefore('ROLLBACK');
  console.log('[case] 8 ROLLBACK: refused outside one transaction; restores M4\'s bodies byte for byte, the rows before returns and the BEFORE behaviour; a second reverse is refused');
  // (the ledger row stays through a reverse, so the re-apply is the file alone in one transaction)
  const reapplied = psqlFile('/tmp/cand.sql', ['-1']);
  assert.match(reapplied.stderr, /POSTFLIGHT_OK/, `the candidate re-applies after the reverse: ${reapplied.stderr}`);
  assert.ok(chain(NEW_CHAIN).pass, 'RE-APPLY after reverse: the chain fails');
  assert.equal(rows(old), '192.00+4800/128.00+3200|320.00', 'RE-APPLY after reverse: the backfill did not settle the sale again');
  console.log('[case] 9 the candidate re-applies after the reverse; the chain passes and the sale is settled again');
  console.log('COMMISSION_FOLLOWS_RETURNS_PROOF_PASS');
}

try { await main(); } finally { if (process.env.CRX_PROVER_KEEP_CONTAINER !== '1') removeContainer(); }
