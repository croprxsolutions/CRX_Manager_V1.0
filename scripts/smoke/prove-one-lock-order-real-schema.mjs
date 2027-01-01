#!/usr/bin/env node
/**
 * Real-schema race test: deliveries completed, voided and re-scheduled at the same moment (#2190).
 *
 * Tests today's behaviour; it applies no candidate migration. It was written for a "one lock order" change that was not
 * built (#2190 closed as not planned). Two of these actions at once can still make PostgreSQL cancel one of them. What
 * this proves is that nothing is damaged when it does: the cancelled one saves nothing and stock ends exactly
 * right. In cases 1 to 3 a retry finishes it; in case 4 only one of the two may ever go through.
 *
 * Builds the production baseline plus every migration on this checkout in a container with no network
 * (scripts/smoke/undo-paths/harness.mjs), seeds invented rows, and forces each order of events with concurrent sessions
 * and a "blocker" session that holds one row until the others are seen waiting.
 *
 * Run: node scripts/smoke/prove-one-lock-order-real-schema.mjs   (needs Docker; never touches live)
 * Prints ONE_LOCK_ORDER_RACE_PASS. To iterate on a container already built by the harness: UNDO_PATHS_CONTAINER=<name>
 * UNDO_PATHS_REUSE=1 C3_SET=<one unused hex letter> (each run needs a fresh set of rows).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { buildContainer, removeContainer, seedUsers, seed, attempt, asUser, refuse, USERS, ROOT, NAME, scalar, psql, claims } from './undo-paths/harness.mjs';

const { admin: ADMIN } = USERS;
const PSQL = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];

// Invented ids: 7c7a0000-0000-4000-8000-c3<set><code>; uuid order follows <code>, so product A1 < B1 and P3 < Q3.
const u = (set, code) => `7c7a0000-0000-4000-8000-00000c3${set}${code}`;
const ids = (s) => ({
  CUST: u(s, '0f01'),
  A1: u(s, '0a01'), B1: u(s, '0a02'), P2: u(s, '0b01'), P3: u(s, '0c01'), Q3: u(s, '0c02'), R4: u(s, '0d01'),
  O1x: u(s, '1001'), O1y: u(s, '1002'), O2: u(s, '1003'), O3a: u(s, '1004'), O3b: u(s, '1005'), O4: u(s, '1006'), O5: u(s, '1007'),
  // order lines
  L1xA: u(s, '2001'), L1xB: u(s, '2002'), L1yA: u(s, '2003'), L1yB: u(s, '2004'), L2a: u(s, '2005'), L2b: u(s, '2006'),
  L3aQ: u(s, '2007'), L3aP: u(s, '2008'), L3bP: u(s, '2009'), L3bQ: u(s, '200a'), L4: u(s, '200b'), L5: u(s, '200c'),
  // deliveries
  X1: u(s, '3001'), Y1: u(s, '3002'), S2: u(s, '3003'), D2: u(s, '3004'), V3: u(s, '3005'), C3: u(s, '3006'),
  F4: u(s, '3007'), S5: u(s, '3008'), S6: u(s, '3009'),
});

const deliver = (key, del, qty) => `PERFORM public.complete_delivery(p_delivery_id => ${del.includes(' ') || !del.includes('-') ? del : `'${del}'`}, p_signed_by => 'No proof — recorded by office',
    p_performed_by => '${ADMIN}', p_quantities => ${qty ?? 'NULL'}, p_idempotency_key => '${key}', p_evidence => 'no_proof', p_evidence_ref => '[C3] fixture');`;
const callComplete = (key, del) => `SELECT public.complete_delivery(p_delivery_id => '${del}', p_signed_by => 'No proof — recorded by office',
    p_performed_by => '${ADMIN}', p_idempotency_key => '${key}', p_evidence => 'no_proof', p_evidence_ref => '[C3] race test run');`;
const partial = (del, line, n) => `jsonb_build_object((SELECT id FROM public.delivery_items WHERE delivery_id = '${del}' AND order_item_id = '${line}')::text, ${n})`;

function seedSet(s) {
  const I = ids(s);
  const product = (pid, n) => `('${pid}', '[C3${s}] Product ${n}', 'Gal', '99999-${s.charCodeAt(0)}${String(n).padStart(2, '0')}', 'liquid', 'Gal')`;
  const products = [I.A1, I.B1, I.P2, I.P3, I.Q3, I.R4];
  const order = (oid, n) => `('${oid}', '[C3${s}] O${n}', '${I.CUST}', 'confirmed', false)`;
  const line = (lid, oid, pid, units) => `INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit,
      total_units_needed, total_price, profit, net_margin, quantity_delivered, quantity_remaining, unit_size)
    VALUES ('${lid}', '${oid}', '${pid}', '[C3] line', 10, 6, ${units}, ${units * 10}, ${units * 4}, 40, 0, ${units}, 'Gal');`;
  const delivery = (did, oid, items) => `INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by)
      VALUES ('${did}', '[C3${s}] ${did.slice(-4)}', '${oid}', '${I.CUST}', CURRENT_DATE, 'scheduled', '${ADMIN}');
    ${items.map(([lid, pid, q]) => `INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
      VALUES ('${did}', '${lid}', '${pid}', ${q}, 0, 'Gal');`).join('\n')}`;
  const start = (did) => `UPDATE public.deliveries SET status = 'in_progress' WHERE id = '${did}';`;
  seed(`lane-c3-${s}`, `INSERT INTO public.customers (id, farm_name, account_number) VALUES ('${I.CUST}', '[C3${s}] Farm', '[C3${s}]-1');
    INSERT INTO public.products (id, product_name, unit_size, epa_registration, product_form, inventory_unit) VALUES
      ${products.map((p, n) => product(p, n)).join(',\n      ')};
    DO $price$ DECLARE v jsonb; BEGIN
      v := public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(${products.map((p) => `jsonb_build_object('product_id', '${p}', 'row_version', 1,
        'pricing_mode', 'price_driven', 'new_cost', '6.00', 'tier1_price', '10.00', 'tier2_price', '10.00', 'tier3_price', '10.00')`).join(', ')}), '${ADMIN}', 'c3${s}-p-preview');
      PERFORM public.apply_product_pricing_change_set((v->>'change_set_id')::uuid, v->>'request_fingerprint', '${ADMIN}', 'c3${s}-p-apply');
    END $price$;
    -- A1 deliberately has no Main Warehouse row (case 1).
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size) VALUES
      ${[I.B1, I.P2, I.P3, I.Q3, I.R4].map((p) => `('${p}', 'Main Warehouse', 100, 0, 'Gal')`).join(', ')};
    INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw) VALUES
      ${[[I.O1x, '1x'], [I.O1y, '1y'], [I.O2, 2], [I.O3a, '3a'], [I.O3b, '3b'], [I.O4, 4], [I.O5, 5]].map(([o, n]) => order(o, n)).join(', ')};
    ${line(I.L1xA, I.O1x, I.A1, 5)} ${line(I.L1xB, I.O1x, I.B1, 5)} ${line(I.L1yA, I.O1y, I.A1, 7)} ${line(I.L1yB, I.O1y, I.B1, 7)}
    ${line(I.L2a, I.O2, I.P2, 10)} ${line(I.L2b, I.O2, I.P2, 3)}
    ${line(I.L3aQ, I.O3a, I.Q3, 4)} ${line(I.L3aP, I.O3a, I.P3, 4)} ${line(I.L3bP, I.O3b, I.P3, 6)} ${line(I.L3bQ, I.O3b, I.Q3, 6)}
    ${line(I.L4, I.O4, I.R4, 10)} ${line(I.L5, I.O5, I.R4, 10)}
    ${delivery(I.X1, I.O1x, [[I.L1xA, I.A1, 5], [I.L1xB, I.B1, 5]])} ${start(I.X1)}
    ${delivery(I.Y1, I.O1y, [[I.L1yA, I.A1, 7], [I.L1yB, I.B1, 7]])} ${start(I.Y1)}
    ${delivery(I.S2, I.O2, [[I.L2a, I.P2, 10]])} ${delivery(I.D2, I.O2, [[I.L2b, I.P2, 3]])}
    ${delivery(I.V3, I.O3a, [[I.L3aQ, I.Q3, 4], [I.L3aP, I.P3, 4]])} ${delivery(I.C3, I.O3b, [[I.L3bP, I.P3, 6], [I.L3bQ, I.Q3, 6]])}
    ${delivery(I.F4, I.O4, [[I.L4, I.R4, 10]])} ${delivery(I.S5, I.O5, [[I.L5, I.R4, 5]])} ${delivery(I.S6, I.O5, [[I.L5, I.R4, 5]])}
    ${[I.S2, I.D2, I.V3, I.F4, I.S5, I.S6].map(start).join(' ')} ${start(I.C3)}
    DO $c$ DECLARE r jsonb; g uuid; BEGIN
      ${deliver(`c3${s}-s2`, I.S2, partial(I.S2, I.L2a, 6))}
      ${deliver(`c3${s}-d2`, I.D2)}
      ${deliver(`c3${s}-v3`, I.V3)}
      ${deliver(`c3${s}-f4`, I.F4, partial(I.F4, I.L4, 6))}
      ${deliver(`c3${s}-s5`, I.S5, partial(I.S5, I.L5, 3))}
      ${deliver(`c3${s}-s6`, I.S6, partial(I.S6, I.L5, 3))}
      -- X2: the follow-up of S2 (4 of P2), in progress. G4: the follow-up of F4, delivers 2 of 4 (2 pending on G4).
      r := public.create_followup_delivery('${I.S2}', CURRENT_DATE, '${ADMIN}', 'c3${s}-x2');
      INSERT INTO undo_paths.ids VALUES ('c3${s}-X2', (r->>'delivery_id')::uuid);
      UPDATE public.deliveries SET status = 'in_progress' WHERE id = (r->>'delivery_id')::uuid;
      r := public.create_followup_delivery('${I.F4}', CURRENT_DATE, '${ADMIN}', 'c3${s}-g4');
      g := (r->>'delivery_id')::uuid; INSERT INTO undo_paths.ids VALUES ('c3${s}-G4', g);
      UPDATE public.deliveries SET status = 'in_progress' WHERE id = g;
      ${deliver(`c3${s}-g4k`, 'g', `jsonb_build_object((SELECT id FROM public.delivery_items WHERE delivery_id = g)::text, 2)`)}
      -- S6: scheduled with key c3<set>-t6 (receipt saved), then the follow-up cancelled and S6 voided, newest first.
      r := public.create_followup_delivery('${I.S6}', CURRENT_DATE, '${ADMIN}', 'c3${s}-t6');
      INSERT INTO undo_paths.ids VALUES ('c3${s}-T6', (r->>'delivery_id')::uuid);
      PERFORM public.cancel_delivery((r->>'delivery_id')::uuid, '[C3] fixture cancel', '${ADMIN}', 'c3${s}-c6');
      PERFORM public.void_delivery('${I.S6}', '[C3] fixture void', '${ADMIN}', 'c3${s}-v6');
    END $c$;`);
  return I;
}
const idOf = (name) => scalar(`SELECT id FROM undo_paths.ids WHERE name = '${name}';`);

const ended = new Map();
const open = new Set();
/** Starts one psql session tagged `label` (application_name). `hold` keeps its transaction open until release(). */
function start(label, sql, { hold = false } = {}) {
  const c = spawn('docker', PSQL, { cwd: ROOT });
  open.add(c);
  let out = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
  c.stdin.on('error', () => {}); // psql stops at the first error; its output says why
  const p = new Promise((resolve) => {
    c.on('close', (code) => { open.delete(c); const r = { label, code, out: out.trim(), ok: out.includes(`DONE ${label}`) }; ended.set(label, r); resolve(r); });
  });
  p.release = () => c.stdin.end(`COMMIT;\nSELECT 'DONE ${label}';\n`);
  p.held = async () => {
    for (const t0 = Date.now(); Date.now() - t0 < 15000; await new Promise((r) => setTimeout(r, 50))) if (out.includes(`HELD ${label}`)) return;
    throw new Error(`${label} never took its lock: ${out}`);
  };
  c.stdin.write(`\\set VERBOSITY verbose\nSET application_name = '${label}';\nBEGIN;\n${sql}\n${hold ? `SELECT 'HELD ${label}';\n` : ''}`);
  if (!hold) p.release();
  return p;
}
/** An app call: signed in as the admin, run as the `authenticated` role, committed. */
const session = (label, body) => start(label, `${claims(ADMIN)}\nSET LOCAL ROLE authenticated;\n${body}`);
/** Holds `lockSql` (as postgres) until released. */
async function blocker(label, lockSql) { const b = start(label, lockSql, { hold: true }); await b.held(); return { release: b.release, done: b }; }
/** Waits until `label` is blocked by `holder`, so the collision is real; returns the wait. `mayEnd`: it may refuse at once instead. */
async function blockedOn(label, holder, { mayEnd = false } = {}) {
  let by = '';
  for (const t0 = Date.now(); Date.now() - t0 < 15000; await new Promise((r) => setTimeout(r, 100))) {
    if (ended.has(label)) {
      // A call that simply finished met nobody, so the collision never happened: that must fail, not pass.
      if (mayEnd && !ended.get(label).ok && RETRYABLE.test(ended.get(label).out)) return 'nothing (refused at once)';
      throw new Error(`${label} ended before ${holder} blocked it: ${ended.get(label).out}`);
    }
    by = scalar(`SELECT coalesce(string_agg(DISTINCT b.application_name, '+'), '') FROM pg_stat_activity a, unnest(pg_blocking_pids(a.pid)) bp JOIN pg_stat_activity b ON b.pid = bp WHERE a.application_name = '${label}';`);
    if (by.split('+').includes(holder)) return `for ${holder}`;
  }
  throw new Error(`${label} was never blocked by ${holder} (blocked by: ${by || 'nobody'})`);
}
/** Refusals that mean "someone else was working on this; try again": a deadlock victim, or the app's own busy message. */
const RETRYABLE = /ERROR:\s+40P01:|DELIVERY_ORDER_BUSY_RETRY/;
/** At most one side is turned away, only with a retryable refusal, and nothing of it is saved; then it is retried. */
async function settle(name, rs, calls, delivery) {
  const lost = rs.filter((r) => !r.ok);
  assert.ok(lost.length <= 1, `${name}: at most one side may be turned away: ${summary(rs)}`);
  for (const r of lost) {
    assert.match(r.out, RETRYABLE, `${name}: only a retryable refusal is acceptable`);
    const i = rs.indexOf(r);
    assert.equal(stateOf(delivery[i].id), delivery[i].before, `${name}: nothing of the refused call may be saved`);
    const again = await session(`${r.label}-retry`, calls[i]);
    assert.ok(again.ok, `${name}: the retry must finish: ${again.out}`);
  }
  return lost.length ? `${lost[0].label} was turned away (${/40P01/.test(lost[0].out) ? 'deadlock' : 'busy, retry'}), saved nothing, and its retry finished` : 'both finished';
}
/** Everything one call may write for a delivery: its row, items, order lines, remainders and stock moves. */
const stateOf = (id) => scalar(`SELECT md5(jsonb_build_array(
    (SELECT to_jsonb(d) FROM public.deliveries d WHERE d.id = '${id}'),
    (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.delivery_items i WHERE i.delivery_id = '${id}'),
    (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.order_items o WHERE o.id IN (SELECT order_item_id FROM public.delivery_items WHERE delivery_id = '${id}')),
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM public.delivery_remainders m WHERE '${id}' IN (m.original_delivery_id, m.followup_delivery_id)),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM public.inventory_transactions t WHERE t.delivery_id = '${id}'))::text);`);
/** A delivery's status, then delivered/still owed on each given order line. */
const result = (id, ...lines) => [scalar(`SELECT status FROM public.deliveries WHERE id = '${id}';`),
  ...lines.map((l) => scalar(`SELECT quantity_delivered::numeric(12,2) || '/' || quantity_remaining::numeric(12,2) FROM public.order_items WHERE id = '${l}';`))].join(' ');
const summary = (rs) => rs.map((r) => `${r.label}:${r.ok ? 'ok' : (r.out.match(/ERROR:\s*([^\n]*)/)?.[1] ?? r.out).slice(0, 90)}`).join(' | ');
const onHand = (pid) => scalar(`SELECT string_agg(quantity_available::numeric(12,2)::text, ',') FROM public.inventory WHERE product_id = '${pid}' AND location = 'Main Warehouse';`);
const voidCall = (del, key) => `SELECT public.void_delivery('${del}', '[C3] race test', '${ADMIN}', '${key}');`;

/** #2190: Y's first lock pass runs while A has no stock row; A appears; Z (other order) locks A then waits for B; Y then wants A. */
async function case1(I, p) {
  const h = await blocker(`${p}-h1`, `SELECT 1 FROM public.inventory WHERE product_id = '${I.B1}' AND location = 'Main Warehouse' FOR UPDATE;`);
  const calls = [callComplete(`c3-${p}-y`, I.Y1), callComplete(`c3-${p}-z`, I.X1)];
  const del = [I.Y1, I.X1].map((id) => ({ id, before: stateOf(id) }));
  const y = session(`${p}-Y`, calls[0]); const yWait = await blockedOn(`${p}-Y`, `${p}-h1`);
  psql(`INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size) VALUES ('${I.A1}', 'Main Warehouse', 0, 0, 'Gal');`);
  const z = session(`${p}-Z`, calls[1]); const zWait = await blockedOn(`${p}-Z`, `${p}-Y`);
  h.release();
  const rs = await Promise.all([y, z]); await h.done;
  const how = await settle('case 1', rs, calls, del);
  assert.equal(`${onHand(I.A1)}/${onHand(I.B1)}`, '-12.00/88.00', 'case 1: one stock row each; A down 5 + 7 from 0, B down 5 + 7 from 100');
  assert.deepEqual([result(I.Y1, I.L1yA, I.L1yB), result(I.X1, I.L1xA, I.L1xB)], ['completed 7.00/0.00 7.00/0.00', 'completed 5.00/0.00 5.00/0.00'], 'case 1: records');
  return `two completions sharing two products: Y waited ${yWait}, Z waited ${zWait}; ${how}; stock and records are right`;
}
/** Completion X2 (order O2) holds P2 and is held on its remainder row; void D2 (same order) takes O2 and wants P2. */
async function case2(I, p, set) {
  const x2 = idOf(`c3${set}-X2`); const p0 = Number(onHand(I.P2));
  const h = await blocker(`${p}-h2`, `SELECT 1 FROM public.delivery_remainders WHERE followup_delivery_id = '${x2}' FOR UPDATE;`);
  const calls = [callComplete(`c3-${p}-x2`, x2), voidCall(I.D2, `c3-${p}-vd2`)];
  const del = [x2, I.D2].map((id) => ({ id, before: stateOf(id) }));
  const x = session(`${p}-complete2`, calls[0]); await blockedOn(`${p}-complete2`, `${p}-h2`);
  const v = session(`${p}-void2`, calls[1]); const vWait = await blockedOn(`${p}-void2`, `${p}-complete2`, { mayEnd: true });
  h.release();
  const rs = await Promise.all([x, v]); await h.done;
  const how = await settle('case 2', rs, calls, del);
  assert.equal(onHand(I.P2), (p0 - 4 + 3).toFixed(2), 'case 2: 4 delivered, 3 put back');
  assert.deepEqual([result(x2, I.L2a), result(I.D2, I.L2b)], ['completed 10.00/0.00', 'voided 0.00/3.00'], 'case 2: records');
  return `a completion and a void on one order: void waited ${vWait}; ${how}; stock and records are right`;
}
/** Void V3 (order O3a: Q3, P3 lines) held on its Q3 order line; completion C3 (order O3b: P3, Q3) starts. */
async function case3(I, p) {
  const p0 = Number(onHand(I.P3)); const q0 = Number(onHand(I.Q3));
  const h = await blocker(`${p}-h3`, `SELECT 1 FROM public.order_items WHERE id = '${I.L3aQ}' FOR UPDATE;`);
  const calls = [voidCall(I.V3, `c3-${p}-v3`), callComplete(`c3-${p}-c3`, I.C3)];
  const del = [I.V3, I.C3].map((id) => ({ id, before: stateOf(id) }));
  const v = session(`${p}-void3`, calls[0]); await blockedOn(`${p}-void3`, `${p}-h3`);
  const c = session(`${p}-complete3`, calls[1]); const cWait = await blockedOn(`${p}-complete3`, `${p}-void3`);
  h.release();
  const rs = await Promise.all([v, c]); await h.done;
  const how = await settle('case 3', rs, calls, del);
  assert.equal(`${onHand(I.P3)}/${onHand(I.Q3)}`, `${(p0 + 4 - 6).toFixed(2)}/${(q0 + 4 - 6).toFixed(2)}`, 'case 3: 4 put back and 6 delivered of each');
  assert.deepEqual([result(I.V3, I.L3aQ, I.L3aP), result(I.C3, I.L3bP, I.L3bQ)], ['voided 0.00/4.00 0.00/4.00', 'completed 6.00/0.00 6.00/0.00'], 'case 3: records');
  return `a void and a completion on two orders sharing two products: completion waited ${cWait}; ${how}; stock and records are right`;
}
/** G4 still owes 2. One person voids G4 while another schedules its follow-up: never both. */
async function case4(I, p, set) {
  const g4 = idOf(`c3${set}-G4`);
  // Mason 2026-11-22 ("cancel newest first"): F4 cannot be voided while its own follow-up G4 is live.
  const older = await session(`${p}-voidF4`, voidCall(I.F4, `c3-${p}-vf4`));
  assert.match(older.out, /FOLLOWUP_STILL_OPEN/, `case 4: the older delivery is voided last: ${older.out}`);
  const r0 = Number(onHand(I.R4)); const before = stateOf(g4);
  const moves = () => Number(scalar(`SELECT count(*) FROM public.inventory_transactions WHERE delivery_id = '${g4}';`)); const m0 = moves();
  const h = await blocker(`${p}-h4`, `SELECT 1 FROM public.order_items WHERE id = '${I.L4}' FOR UPDATE;`);
  const v = session(`${p}-voidG4`, voidCall(g4, `c3-${p}-vg4`)); await blockedOn(`${p}-voidG4`, `${p}-h4`);
  const f = session(`${p}-schedG4`, `SELECT public.create_followup_delivery('${g4}', CURRENT_DATE, '${ADMIN}', 'c3-${p}-h4');`);
  const fWait = await blockedOn(`${p}-schedG4`, `${p}-voidG4`);
  h.release();
  const rs = await Promise.all([v, f]); await h.done;
  assert.equal(rs.filter((r) => r.ok).length, 1, `case 4: exactly one of the two goes through: ${summary(rs)}`);
  assert.match(rs.find((r) => !r.ok).out, /ERROR:\s+40P01:|DELIVERY_ORDER_BUSY_RETRY|NO_PENDING_REMAINDERS|FOLLOWUP_STILL_OPEN/, `case 4: a plain refusal: ${summary(rs)}`);
  const made = scalar(`SELECT count(*) FROM public.delivery_remainders r JOIN public.deliveries d ON d.id = r.followup_delivery_id
    WHERE r.original_delivery_id = '${g4}' AND d.status = 'scheduled' AND d.deleted_at IS NULL;`);
  const g4State = scalar(`SELECT status FROM public.deliveries WHERE id = '${g4}';`);
  assert.equal(`${g4State}/${made}`, rs[0].ok ? 'voided/0' : 'completed/1', 'case 4: a voided delivery never ends up with a live follow-up');
  assert.equal(onHand(I.R4), (r0 + (rs[0].ok ? 2 : 0)).toFixed(2), 'case 4: the void puts back the 2 delivered; scheduling moves no stock');
  assert.equal(moves() - m0, rs[0].ok ? 1 : 0, 'case 4: only a void that went through records a stock move');
  assert.notEqual(stateOf(g4), before, 'case 4: the winner was saved');
  assert.equal(result(g4, I.L4), rs[0].ok ? 'voided 6.00/4.00' : 'completed 8.00/2.00', 'case 4: records');
  return `voiding a delivery while its follow-up is scheduled: scheduler waited ${fWait}; ${rs[0].ok ? 'the void won and no follow-up was made' : 'the follow-up won and the delivery stayed'}`;
}

const reuse = process.env.UNDO_PATHS_REUSE === '1';
const SET = process.env.C3_SET || 'b';

async function main() {
  if (!reuse) { buildContainer(); seedUsers(); }
  psql('CREATE SCHEMA IF NOT EXISTS undo_paths; CREATE TABLE IF NOT EXISTS undo_paths.ids (name text PRIMARY KEY, id uuid NOT NULL);');
  const I = seedSet(SET);
  const p = `race${SET}`;
  for (const [name, fn] of Object.entries({ 'case 1': case1, 'case 2': case2, 'case 3': case3, 'case 4': case4 })) console.log(`[${name}] ${await fn(I, p, SET)}`);

  // 5. A pending row left on a voided source (an old shape; today's void clears them): scheduling from it (rolled back).
  // Allowed today. Whether to refuse it is Mason's decision; if that is built, this line changes with it.
  const s5 = attempt(ADMIN, `${asUser(`PERFORM public.void_delivery('${I.S5}', '[C3] probe void', '${ADMIN}', 'c3-${p}-v5');`)}
    INSERT INTO public.delivery_remainders (original_delivery_id, order_id, order_item_id, customer_id, product_id, quantity_remaining, unit_size, status)
      VALUES ('${I.S5}', '${I.O5}', '${I.L5}', '${I.CUST}', '${I.R4}', 2, 'Gal', 'pending');
    f0 := (SELECT count(*) FROM public.deliveries)::text;
    ${refuse(`r := public.create_followup_delivery('${I.S5}', CURRENT_DATE, '${ADMIN}', 'c3-${p}-s5f');`)}
    v := left(t, 70) || ' new_deliveries=' || ((SELECT count(*) FROM public.deliveries) - f0::bigint);`);
  assert.equal(s5, 'ok|NOT REFUSED new_deliveries=1', `case 5: ${s5}`);
  console.log('[case 5] a pending remainder left on a voided delivery can still be scheduled today');
  // 6. The answer saved before S6 was voided is still given for its key.
  const s6 = attempt(ADMIN, `${asUser(`r := public.create_followup_delivery('${I.S6}', CURRENT_DATE, '${ADMIN}', 'c3${SET}-t6');`)}
    v := ((r->>'delivery_id')::uuid = '${idOf(`c3${SET}-T6`)}')::text;`);
  assert.equal(s6, 'ok|true', `case 6: ${s6}`);
  console.log('[case 6] repeating a saved scheduling request returns the same delivery');
  console.log('ONE_LOCK_ORDER_RACE_PASS');
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => { for (const c of open) c.stdin.end(); if (!reuse) removeContainer(); }); // closing input drops any held lock
