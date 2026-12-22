#!/usr/bin/env node
/**
 * Real-schema proof for 20270430140000_quote_replace_lines_in_one_save (contract:
 * docs/plans/2026-12-22-quote-replace-lines-save-CONTRACT.md, Mason 2026-12-22; the numbers below are its proof cases).
 * Builds the production baseline plus every migration before the candidate (Docker, no network) and saves quotes as
 * the signed-in caller, before the candidate, after it, and after the rollback text and a re-apply.
 *   before  removing a saved line and adding two of the same product is refused, as is one line for two removed lines
 *           recorded at different costs (the 2026-12-20 incident).
 *   after   cases 1-9, 11, 12, 14 and 15; 10: every registered smoke chain covering save_quote that passed before passes after.
 * Run: node scripts/smoke/prove-quote-replace-lines-real-schema.mjs   (needs Docker). Prints QUOTE_REPLACE_LINES_PROOF_PASS.
 *   CRX_PROVER_KEEP=1 keeps the container; CRX_PROVER_REUSE=1 with UNDO_PATHS_CONTAINER=crx-qrl-... reuses it.
 *   QRL_ALSO_APPLY=<migration file> applies one more migration after the candidate (case 13, no-cost items).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const REUSE = process.env.CRX_PROVER_REUSE === '1';
process.env.UNDO_PATHS_CONTAINER ||= `crx-qrl-${process.pid}-${Date.now().toString(36)}`;
if (REUSE && !/^crx-qrl-/.test(process.env.UNDO_PATHS_CONTAINER)) throw new Error('reuse only a crx-qrl-* prover container');
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, docker, ROOT, applyAsOneMessage, id } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270430140000_quote_replace_lines_in_one_save.sql';
const FILE = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'quote-replace-lines-reverse.sql');
const PRIOR = '3986fb5186bf13bca6eb8c05f2717f64';
const { admin: ADMIN, rep: REP } = USERS;
const REP2 = id('b2');
const RUN = Date.now().toString(36);
const T0 = Date.now();
const step = (s) => console.log(`[replace-lines] ${Math.round((Date.now() - T0) / 1000)}s ${s}`);
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const body = () => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE proname = '_save_quote_below_cost_impl_20260810';`);
const asOwner = (sql) => psql(`BEGIN; ${claims(ADMIN)} ${sql} COMMIT;`);
/** A fixture write with triggers off. */
const force = (sql) => psql(`BEGIN; SET LOCAL session_replication_role = replica; ${sql} COMMIT;`);
let n = 0;
let suffix = '';
const key = (t) => `qrl-${RUN}-${t}-${(n += 1)}`;

function rpc(uid, call) {
  const r = psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT ${call}; COMMIT;`, { allowFailure: true });
  const row = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1);
  return { ok: r.status === 0, out: `${r.stdout}\n${r.stderr}`, json: r.status === 0 && row ? JSON.parse(row) : null };
}
const must = (res, what) => { assert.ok(res.ok, `${what} failed:\n${res.out}`); return res.json; };
const refusal = (res) => (res.ok ? 'NOT REFUSED' : (/ERROR:\s+([^\n]*)/.exec(res.out)?.[1] ?? res.out));

const CUSTOMER = randomUUID();
/** A product costing `cost`, selling at `price`. */
function product(tag, cost, price = 12) {
  const p = randomUUID();
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, tier2_price, tier3_price, inventory_unit, product_form)
      VALUES ('${p}', '[QRL ${RUN}] ${tag}${suffix}', 'gal', ${cost}, ${price}, ${price}, ${price}, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing; COMMIT;`);
  return p;
}
const setCost = (p, cost) => force(`UPDATE public.products SET current_cost = ${cost} WHERE id = '${p}';`);
const L = (p, units, extra = {}) => ({ product_id: p, calc_mode: 'units_direct', total_units_needed: units, unit_size: 'gal', id: null, ...extra });
const sec = (name, items, extra = {}) => ({ section_name: name, client_key: `s-${name}`,
  items: items.map((i, k) => ({ sort_order: k, client_key: `${name}-${k}`, ...i })), ...extra });
const withSort = (sections) => sections.map((s, k) => ({ sort_order: k, ...s }));
const split = { splits: [{ recipient: '[UNDO] Rep', recipient_user_id: REP, percentage: 100 }] };
function create(sections, { uid = REP, planned = false } = {}) {
  const quote = { quote_number: `QRL-${RUN}-${(n += 1)}`, status: 'draft', tier: 1, commission_split: split,
    customer_id: CUSTOMER, is_planned: planned, section_ids_v1: true };
  const r = must(rpc(uid, `public.save_quote(NULL, ${lit(quote)}, ${lit(withSort(sections))}, '${uid}', '${key('new')}')`), 'create');
  return { q: r.quote_id, ids: r.item_ids, secs: r.section_ids };
}
const header = (q) => JSON.parse(scalar(`SELECT jsonb_build_object('quote_number', quote_number, 'status', status, 'tier', tier,
  'commission_split', commission_split, 'customer_id', customer_id, 'is_planned', is_planned, 'valid_days', valid_days,
  'row_version_expected', row_version, 'section_ids_v1', true) FROM public.quotes WHERE id = '${q}';`));
/** Saves `sections` over quote `q`; `quote` overrides header keys (null value removes the key). */
function save(q, sections, { uid = REP, quote = {}, k = key('save') } = {}) {
  const h = { ...header(q), ...quote };
  for (const x of Object.keys(quote)) if (quote[x] === undefined) delete h[x];
  const call = `public.save_quote('${q}', ${lit(h)}, ${lit(withSort(sections))}, '${uid}', '${k}')`;
  return { ...rpc(uid, call), call };
}
/** Every line, as units@cost_cents/price/profit, in screen order. */
const lines = (q) => scalar(`SELECT string_agg(trim_scale(i.total_units_needed) || '@' || i.cost_at_quote_cents || '/' || round(i.price_per_unit, 2)
    || '/' || round(i.profit, 2), ',' ORDER BY s.sort_order, i.sort_order, i.id)
  FROM public.quote_items i JOIN public.quote_sections s ON s.id = i.section_id WHERE i.quote_id = '${q}';`);
/** Everything the save writes about the quote, with every id, to prove a refusal changed nothing. */
const full = (q) => scalar(`SELECT md5(jsonb_build_object('q', to_jsonb(q),
    's', (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM public.quote_sections s WHERE s.quote_id = q.id),
    'i', (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.quote_items i WHERE i.quote_id = q.id),
    'h', (SELECT jsonb_agg(to_jsonb(h) ORDER BY h.id) FROM public.inventory_holds h WHERE h.source_id = q.id),
    'c', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM public.quote_price_changes c WHERE c.quote_id = q.id))::text)
  FROM public.quotes q WHERE q.id = '${q}';`);
/** The same facts without ids and times, to compare two routes to the same quote. */
const shape = (q) => scalar(`SELECT jsonb_build_object(
    'q', to_jsonb(q) - ARRAY['id', 'quote_number', 'row_version', 'created_at', 'updated_at', 'sent_at'],
    'i', (SELECT jsonb_agg((to_jsonb(i) - ARRAY['id', 'quote_id', 'section_id', 'created_at', 'updated_at']) || jsonb_build_object('sec', s.section_name) ORDER BY s.sort_order, i.sort_order)
            FROM public.quote_items i JOIN public.quote_sections s ON s.id = i.section_id WHERE i.quote_id = q.id),
    'h', (SELECT jsonb_agg(jsonb_build_object('p', h.product_id, 'qty', trim_scale(h.quantity), 'type', h.hold_type, 'on', h.is_active) ORDER BY h.product_id, h.quantity)
            FROM public.inventory_holds h WHERE h.source_id = q.id AND h.is_active),
    'c', (SELECT count(*) FROM public.quote_price_changes c WHERE c.quote_id = q.id))::text
  FROM public.quotes q WHERE q.id = '${q}';`);
const totals = (q) => scalar(`SELECT round(total_cost, 2) || '/' || round(total_profit, 2) FROM public.quotes WHERE id = '${q}';`);
const send = (q) => must(rpc(REP, `public.create_quote_version('${q}', '${REP}', 'presented', '${key('send')}', (SELECT row_version FROM public.quotes WHERE id = '${q}'))`), 'send');
const AMBIG = /^QUOTE_ITEM_AMBIGUOUS_COST: this (save sent more than one line|quote has more than one line)/;

function refusedUnchanged(q, res, code, what) {
  const { before, r } = res;
  assert.match(refusal(r), code, what);
  assert.equal(full(q), before, `${what}: nothing on the quote changed`);
}
const tryIt = (q, run) => ({ before: full(q), r: run() });

/** The incident: one saved line removed, two of the same product added. */
function incident(tag, was = 10, now = 8) {
  const p = product(tag, was);
  const c = create([sec('North', [L(p, 100)])]);
  setCost(p, now);
  return { p, ...c, next: [sec('North', [L(p, 60), L(p, 40)], { id: c.secs['s-North'] })] };
}
/** Two saved lines of one product recorded at $6 and $8, plus the catalog now at `now`. */
function mixed(tag, now) {
  const p = product(tag, 6);
  const c = create([sec('A', [L(p, 10)])]);
  setCost(p, 8);
  const r = must(save(c.q, [sec('A', [L(p, 10, { id: c.ids['A-0'] }), L(p, 20)], { id: c.secs['s-A'] })]), 'second line at $8');
  assert.equal(lines(c.q), '10@600/12.00/60.00,20@800/12.00/80.00');
  setCost(p, now);
  return { p, q: c.q, ids: r.item_ids, sid: r.section_ids['s-A'] };
}

function red(when) {
  const a = incident(`red-${when}`);
  refusedUnchanged(a.q, tryIt(a.q, () => save(a.q, a.next)), AMBIG, `${when}: two new lines for a removed one`);
  const b = mixed(`redb-${when}`, 5);
  refusedUnchanged(b.q, tryIt(b.q, () => save(b.q, [sec('A', [L(b.p, 30)], { id: b.sid })])), AMBIG, `${when}: one new line for two at different costs`);
}

async function green() {
  // 1, 2, 9, 11: the incident saves; costs never go below what was recorded; the receipt and the next save hold.
  const a = incident('incident');
  const k = key('incident');
  const saved = save(a.q, a.next, { k });
  const ids = must(saved, '1: the incident').item_ids;
  assert.equal(new Set([ids['North-0'], ids['North-1'], a.ids['North-0']]).size, 3, '1: both lines are new lines');
  assert.equal(lines(a.q), '60@1000/12.00/120.00,40@1000/12.00/80.00', '2: recorded $10, today $8 -> $10');
  assert.equal(totals(a.q), '1000.00/200.00', '2: totals follow the recorded cost');
  assert.deepEqual(must(rpc(REP, saved.call), '9: retry').item_ids, ids, '9: the same key answers the same ids');
  const again = must(save(a.q, [sec('North', [L(a.p, 60, { id: ids['North-0'] }), L(a.p, 45, { id: ids['North-1'] })], { id: a.secs['s-North'] })]), '9: next save');
  assert.deepEqual([again.item_ids['North-0'], again.item_ids['North-1']], [ids['North-0'], ids['North-1']], '9: ids are kept');
  assert.equal(lines(a.q), '60@1000/12.00/120.00,45@1000/12.00/90.00', '9: costs are kept');
  const up = incident('up', 10, 12.01);
  must(save(up.q, up.next.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, id: '', price_override: 15 })) }))), '2: cost went up');
  assert.equal(lines(up.q), '60@1201/15.00/179.40,40@1201/15.00/119.60', '2: recorded $10, today $12.01 -> today; a blank id counts as no id');
  const gone = incident('gone', 10, 'NULL');
  const untouched = [sec('North', [L(gone.p, 100, { id: gone.ids['North-0'] })], { id: gone.secs['s-North'] })];
  for (const sections of [untouched, gone.next]) {
    refusedUnchanged(gone.q, tryIt(gone.q, () => save(gone.q, sections)), /^COST_BASIS_REQUIRED/, '2: a product with no catalog cost cannot be saved, replaced or not');
  }
  step('1, 2, 9: the incident saves; new lines record the higher cost; retry and next save keep ids and costs');

  // 14: another spelling of the same product id cannot skip the recorded cost, replaced or on its own.
  for (const spell of [(x) => x.toUpperCase(), (x) => `{${x.replaceAll('-', '')}}`]) {
    const odd = incident(`spelling-${(n += 1)}`);
    must(save(odd.q, odd.next.map((x) => ({ ...x, items: x.items.map((i, k) => (k ? { ...i, product_id: spell(odd.p) } : i)) }))), '14: replaced');
    assert.equal(lines(odd.q), '60@1000/12.00/120.00,40@1000/12.00/80.00', '14: two new lines, one oddly spelled');
    const one = incident(`spelling-${(n += 1)}`);
    must(save(one.q, [sec('North', [L(spell(one.p), 100)], { id: one.secs['s-North'] })]), '14: one line');
    assert.equal(lines(one.q), '100@1000/12.00/200.00', '14: one line keeps the recorded cost');
  }
  step('14: another spelling of the same product id cannot skip the recorded cost');

  // 15: a cost rise being saved at the same moment is waited for and counted.
  const race = incident('race', 10, 8);
  const other = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1']);
  const done = new Promise((resolve) => { other.on('close', resolve); });
  other.stdin.end(`BEGIN; SET LOCAL application_name = 'qrl-race'; SET LOCAL session_replication_role = replica;
    UPDATE public.products SET current_cost = 11 WHERE id = '${race.p}'; SELECT pg_sleep(6); COMMIT;`);
  for (let i = 0; scalar(`SELECT count(*) FROM pg_stat_activity WHERE application_name = 'qrl-race' AND wait_event = 'PgSleep';`) !== '1'; i += 1) {
    assert.ok(i < 40, '15: the other session never held the product row');
    await new Promise((resolve) => { setTimeout(resolve, 100); }); // lets the other session start
  }
  must(save(race.q, race.next), '15: save during a cost change');
  assert.equal(await done, 0, '15: the cost change committed');
  assert.equal(lines(race.q), '60@1100/12.00/60.00,40@1100/12.00/40.00', '15: the new cost counts');
  step('15: a cost rise saved at the same moment is waited for and counted');

  // 3: several removed lines at different costs.
  const b = mixed('mixed', 5);
  must(save(b.q, [sec('A', [L(b.p, 30)], { id: b.sid })]), '3: one new line');
  assert.equal(lines(b.q), '30@800/12.00/120.00', '3: the highest removed cost');
  const results = [[7, 3], [3, 7]].map((order, i) => {
    const m = mixed(`order-${i}`, 5);
    must(save(m.q, [sec('A', order.map((u) => L(m.p, u)), { id: m.sid })]), '3: payload order');
    return lines(m.q).split(',').sort().join(',');
  });
  assert.equal(results[0], '3@800/12.00/12.00,7@800/12.00/28.00');
  assert.equal(results[0], results[1], '3: payload order does not matter');
  // 4: a kept line is untouched, wherever it sits.
  const m4 = mixed('kept', 7);
  const r4 = must(save(m4.q, [sec('A', [L(m4.p, 1), L(m4.p, 10, { id: m4.ids['A-0'] }), L(m4.p, 2)], { id: m4.sid })]), '4: keep one');
  assert.equal(r4.item_ids['A-1'], m4.ids['A-0'], '4: the kept line keeps its id');
  assert.equal(lines(m4.q), '1@800/12.00/4.00,10@600/12.00/60.00,2@800/12.00/8.00', '4: the kept line keeps its $6; the new ones take $8');
  // Two products replaced at once, one across two sections: each has its own cost.
  const p1 = product('two-a', 10), p2 = product('two-b', 4);
  const c2 = create([sec('A', [L(p1, 5), L(p2, 5)]), sec('B', [L(p1, 5)])]);
  setCost(p1, 9); setCost(p2, 6);
  must(save(c2.q, [sec('A', [L(p1, 1), L(p2, 2), L(p2, 3)], { id: c2.secs['s-A'] }), sec('C', [L(p1, 4)])]), 'two products');
  assert.equal(lines(c2.q), '1@1000/12.00/2.00,2@600/12.00/12.00,3@600/12.00/18.00,4@1000/12.00/8.00');
  step('3, 4: highest removed cost; payload order does not matter; a kept line keeps its id and cost; products do not mix');

  // 5: one save equals remove-save-add-save when the cost has not moved, on a draft booking and on a sent quote.
  for (const sent of [false, true]) {
    const p = product(`eq-${sent}`, 10), other = product(`eqo-${sent}`, 5);
    const made = [0, 1].map(() => {
      const c = create([sec('N', [L(p, 100), L(other, 9)], { confidence: 'firm' })], { planned: true });
      if (sent) send(c.q);
      return c;
    });
    if (sent) force(`UPDATE public.products SET tier1_price = 13 WHERE id = '${p}';`);
    const keep = (c) => L(other, 9, { id: c.ids['N-1'], sort_order: 0, client_key: 'o' });
    const both = (c) => [sec('N', [keep(c), L(p, 60, { sort_order: 1 }), L(p, 40, { sort_order: 2 })], { id: c.secs['s-N'], confidence: 'firm' })];
    must(save(made[0].q, both(made[0])), '5: one save');
    must(save(made[1].q, [sec('N', [keep(made[1])], { id: made[1].secs['s-N'], confidence: 'firm' })]), '5: remove');
    must(save(made[1].q, both(made[1])), '5: add');
    assert.equal(shape(made[0].q), shape(made[1].q), `5: one save equals two (sent=${sent})`);
    if (sent) assert.match(shape(made[0].q), /"h": \[/, '5: a sent Firm booking holds stock, so the comparison covers holds');
    if (sent) {
      const convert = (q) => rpc(REP, `public.convert_quote_to_order('${q}', '${REP}', '${key('eqc')}', (SELECT row_version FROM public.quotes WHERE id = '${q}'), NULL)`);
      const accept = made.map((c) => {
        const first = refusal(convert(c.q)).slice(0, 21);
        send(c.q);
        const after = convert(c.q);
        return `${first}|${after.ok ? 'accepted' : refusal(after)}`;
      });
      assert.deepEqual(accept, ['QUOTE_RESEND_REQUIRED|accepted', 'QUOTE_RESEND_REQUIRED|accepted'], '5: both must be sent again before it becomes an order');
    }
  }
  step('5: one save gives the same quote, holds and price log as two saves; a sent quote must be sent again before it becomes an order');

  // 6: everything not known to be a new line is refused as before.
  const s = incident('old-screen');
  refusedUnchanged(s.q, tryIt(s.q, () => save(s.q, [sec('North', [L(s.p, 60), L(s.p, 40)])], { quote: { section_ids_v1: undefined } })), AMBIG, '6: no marker');
  const stranger = incident('stranger').ids['North-0'];
  for (const at of [0, 1]) {
    const sections = [{ ...s.next[0], items: s.next[0].items.map((i, x) => (x === at ? { ...i, id: stranger } : i)) }];
    refusedUnchanged(s.q, tryIt(s.q, () => save(s.q, sections)), AMBIG, `6: an id from another quote on line ${at}`);
  }
  // 12: another rep may change only prices.
  send(s.q);
  refusedUnchanged(s.q, tryIt(s.q, () => save(s.q, s.next, { uid: REP2 })), /^QUOTE_PRICE_ONLY_FOR_OTHER_REPS/, '12: another rep');
  must(save(s.q, s.next), '6: the same quote still saves from the current screen');
  step('6, 12: an old screen, a foreign id and another rep are refused with nothing changed');

  // 7: a removed line that is on an order, and one in a section with a live job.
  const d = product('drawn', 10);
  const booking = create([sec('N', [L(d, 100)], { confidence: 'firm' })], { planned: true });
  send(booking.q);
  must(rpc(ADMIN, `public.draw_down_quote('${booking.q}', ${lit([{ product_id: d, quantity: 30 }])}, '${ADMIN}', '${key('draw')}', NULL,
    (SELECT row_version FROM public.quotes WHERE id = '${booking.q}'))`), '7: draw');
  assert.equal(scalar(`SELECT count(*) FROM public.order_items WHERE quote_item_id = '${booking.ids['N-0']}';`), '1', '7: the order names the line');
  refusedUnchanged(booking.q, tryIt(booking.q, () => save(booking.q, [sec('N', [L(d, 60), L(d, 60)], { id: booking.secs['s-N'], confidence: 'firm' })])),
    /^QUOTE_ITEM_AMBIGUOUS_COST: a line of \[QRL \w+\] drawn( again)? on this quote is already on an order/, '7: on an order');
  must(save(booking.q, [sec('N', [L(d, 60, { id: booking.ids['N-0'] }), L(d, 60), L(d, 5)], { id: booking.secs['s-N'], confidence: 'firm' })]), '7: what the message says to do works');
  const job = incident('job', 10, 10);
  asOwner(`INSERT INTO public.jobs (job_number, customer_id, job_date, quote_id, quote_section_id)
    VALUES ('QRL-${RUN}${suffix.trim()}', '${CUSTOMER}', (now() AT TIME ZONE 'America/Chicago')::date + 7, '${job.q}', '${job.secs['s-North']}');`);
  refusedUnchanged(job.q, tryIt(job.q, () => save(job.q, job.next)), /^SECTION_HAS_JOB_LOCKED/, '7: a live job');
  step('7: a removed line on an order, or in a section with a live job, is refused; keeping the ordered line works');

  // 8: below-cost approval is unchanged: judged on today's cost, for a replacement line as for an untouched one.
  const low = incident('low', 10, 8);
  const at = (sections, price, extra = {}) => sections.map((x) => ({ ...x, ...extra, items: x.items.map((i) => ({ ...i, price_override: price })) }));
  const kept = [sec('North', [L(low.p, 100, { id: low.ids['North-0'] })], { id: low.secs['s-North'] })];
  for (const [what, sections] of [['untouched', kept], ['replaced', low.next]]) {
    const asked = tryIt(low.q, () => save(low.q, at(sections, 7), { uid: ADMIN }));
    refusedUnchanged(low.q, asked, /BELOW_COST/, `8: ${what} line at $7, today $8`);
    assert.match(asked.r.out, /"?locked_unit_cost_cents"?\s*:\s*800/, `8: ${what} line is judged on today's cost`);
  }
  const shown = /"shown"\s*:\s*"([0-9a-f]{32})"/.exec(tryIt(low.q, () => save(low.q, at(low.next, 7), { uid: ADMIN })).r.out)?.[1];
  must(save(low.q, at(low.next, 7, { below_cost_reason: `price match${shown ? ` [shown:${shown}]` : ''}` }), { uid: ADMIN }), '8: with a reason');
  assert.equal(lines(low.q), '60@1000/7.00/-180.00,40@1000/7.00/-120.00');
  const nine = incident('nine', 10, 8);
  must(save(nine.q, at([sec('North', [L(nine.p, 100, { id: nine.ids['North-0'] })], { id: nine.secs['s-North'] })], 9)), '8: untouched at $9');
  must(save(nine.q, at(nine.next, 9)), '8: replaced at $9');
  assert.equal(lines(nine.q), '60@1000/9.00/-60.00,40@1000/9.00/-40.00', '8: no prompt at $9, and the recorded loss is the same as the untouched line had');
  step('8: below-cost approval works as before (today\'s cost), the same for a replaced line as for an untouched one');

  // 11: the order and its commission use the recorded cost.
  send(a.q);
  must(rpc(REP, `public.convert_quote_to_order('${a.q}', '${REP}', '${key('conv')}', (SELECT row_version FROM public.quotes WHERE id = '${a.q}'), NULL)`), '11: convert');
  assert.equal(scalar(`SELECT string_agg(trim_scale(oi.total_units_needed) || '@' || oi.cost_at_time_cents || '/' || round(oi.profit, 2), ',' ORDER BY oi.total_units_needed DESC)
    FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id WHERE o.quote_id = '${a.q}';`), '60@1000/120.00,45@1000/90.00', '11: order lines');
  assert.equal(scalar(`SELECT string_agg(DISTINCT round(c.order_profit, 2)::text, ',') FROM public.commissions c JOIN public.orders o ON o.id = c.order_id
    WHERE o.quote_id = '${a.q}';`), '210.00', '11: commission profit');
  step('11: the converted order and its commission use the recorded cost');
}

const SPECS = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'smoke', 'smoke-specs.json'), 'utf8')).specs;
const CHAINS = [...new Set(Object.entries(SPECS).filter(([name, v]) => v.chain && [name, ...(v.covers ?? [])]
  .some((c) => c === 'save_quote' || c === '_save_quote_below_cost_impl_20260810')).map(([, v]) => v.chain))];
function chains() {
  return Object.fromEntries(CHAINS.map((name) => {
    const r = psql(`BEGIN;\n${readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8')}\nROLLBACK;`, { allowFailure: true });
    const out = `${r.stdout}\n${r.stderr}`;
    const errors = [...out.matchAll(/ERROR:\s+([^\n]*)/g)].map((x) => x[1]);
    return [name, /SMOKE_PASS_ROLLBACK/.test(out) && errors.every((e) => e.startsWith('SMOKE_PASS_ROLLBACK')) ? 'pass' : (errors[0] ?? out.trim().slice(-160))];
  }));
}
const apply = (file) => { const r = applyAsOneMessage(file, { allowFailure: true }); return { status: r.status, out: `${r.stdout}\n${r.stderr}` }; };
const runText = (file, oneTx = true) => psql(`${oneTx ? 'BEGIN;' : ''}\n${readFileSync(file, 'utf8')}\n${oneTx ? 'COMMIT;' : ''}`, { allowFailure: true });

try {
  if (!REUSE) {
    buildContainer({ stopBefore: CANDIDATE });
    seedUsers();
    psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${REP2}', 'qrl-rep2@example.invalid', '{"full_name":"[QRL] rep2","role":"sales_rep"}'::jsonb);`);
  } else if (body() !== PRIOR) {
    assert.equal(runText(REVERSE).status, 0, 'put the reused container back on the prior body');
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${CANDIDATE.slice(0, 14)}';`);
  }
  assert.equal(body(), PRIOR, 'the database starts on the prior body');
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${CUSTOMER}', '[QRL ${RUN}] Farm');`);
  step('schema replayed');
  const before = chains();
  red('before');
  step('BEFORE: both shapes of the incident are refused');

  const auto = runText(FILE, false);
  assert.notEqual(auto.status, 0);
  assert.match(auto.stderr, /QUOTE_REPLACE_LINES_PREFLIGHT: run this file as one transaction/);
  assert.equal(body(), PRIOR);
  const first = apply(FILE);
  assert.equal(first.status, 0, first.out);
  const NEW = body();
  assert.match(apply(FILE).out, /QUOTE_REPLACE_LINES_PREFLIGHT/, 'a second apply is refused');
  step(`applied (${NEW}); refused outside one transaction and when already applied`);
  await green();

  const after = chains();
  const broken = CHAINS.filter((c) => before[c] === 'pass' && after[c] !== 'pass');
  assert.deepEqual(broken.map((c) => `${c}: ${after[c]}`), [], '10: chains that passed before must pass after');
  for (const c of CHAINS.filter((x) => before[x] !== 'pass')) step(`10: ${c} cannot run in this fixture, before or after: ${before[c].slice(0, 110)}`);
  step(`10: ${CHAINS.filter((c) => before[c] === 'pass').length} of ${CHAINS.length} chains covering save_quote pass before and after`);

  const back = runText(REVERSE);
  assert.equal(back.status, 0, back.stderr);
  assert.equal(body(), PRIOR, 'the rollback restores the prior body');
  assert.match(runText(REVERSE).stderr, /QUOTE_REPLACE_LINES_REVERSE/, 'a second rollback is refused');
  red('rolled back');
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${CANDIDATE.slice(0, 14)}';`);
  const re = apply(FILE);
  assert.equal(re.status, 0, re.out);
  assert.equal(body(), NEW);
  step('rollback restores the prior body and the old refusal; the candidate applies again');

  if (process.env.QRL_ALSO_APPLY) {
    const file = path.resolve(process.env.QRL_ALSO_APPLY);
    // A reused container may already hold it; then the cases above ran with it applied first.
    if (scalar(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version = '${path.basename(file).slice(0, 14)}';`) === '0') {
      const extra = apply(file);
      assert.equal(extra.status, 0, extra.out);
    } else step('13: the extra migration was already applied, so every case above ran with it applied first');
    suffix = ' again';
    await green();
    const water = product('water', 0, 0);
    must(rpc(ADMIN, `public.mark_product_no_cost_item('${water}', 'Proof water', '${key('mark')}')`), '13: mark');
    const w = create([sec('N', [L(water, 100)])]);
    must(save(w.q, [sec('N', [L(water, 60), L(water, 40)], { id: w.secs['s-N'] })]), '13: replace no-cost lines');
    assert.equal(lines(w.q), '60@0/0.00/0.00,40@0/0.00/0.00');
    step('13: with the no-cost item migration applied too, every case passes and no-cost lines can be replaced');
  }
  console.log('QUOTE_REPLACE_LINES_PROOF_PASS');
} finally {
  if (!REUSE && process.env.CRX_PROVER_KEEP !== '1') removeContainer();
  else console.log(`[replace-lines] kept ${NAME}`);
}
