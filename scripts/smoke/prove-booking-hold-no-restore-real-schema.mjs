// #3692 | Real PostgreSQL, synthetic data only. Run with node scripts/smoke/prove-booking-hold-no-restore-real-schema.mjs
// Red then green in one disposable Docker database: before 20270429100400 a refresh raises a drawn legacy-unit line's
// hold (6 -> 10, 0 -> 10); after it, the hold never rises, while stock-unit lines and undrawn legacy lines keep the
// 20270429060000 figures, and stock given back to a stock-unit line never comes off a legacy line (apply review 3, Sol:
// two stock-unit passes drawn 5 + 5 by jobs and a legacy pass of 10; cancelling one job leaves 15 held, the first
// candidate left 10). Then: re-apply refused, reverse restores the old body, second reverse refused.
// SKIP_CANDIDATE=1 skips the apply, so the green half must fail (the proof the test depends on the migration).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER = `crx-bhnr-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, docker, ROOT, applyAsOneMessage } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270429100400_booking_hold_no_restore.sql';
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'booking-hold-no-restore-reverse.sql');
const SIG = 'public._sync_planned_holds(uuid,uuid)';
const OLD_MD5 = 'a47aa62b2f323f7f53ad7acb7400484d';
const NEW_MD5 = '46991f72ae61735313b2b7cc8edcd785';
const { rep: REP, admin: ADMIN } = USERS;
const RUN = Date.now().toString(36);
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const md5Now = () => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = '${SIG}'::regprocedure;`);

function applyText(name, text) {
  const local = path.join(tmpdir(), `bhnr-${RUN}-${name}`);
  writeFileSync(local, text);
  docker(['cp', local, `${NAME}:/tmp/bhnr-${RUN}-${name}`]);
  unlinkSync(local);
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-1', '-f', `/tmp/bhnr-${RUN}-${name}`], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
function rpc(uid, call) {
  const r = psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT ${call}; COMMIT;`, { allowFailure: true });
  const row = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1);
  assert.equal(r.status, 0, `${call} failed:\n${r.stdout}\n${r.stderr}`);
  return row ? JSON.parse(row) : null;
}

const product = randomUUID();
let keyN = 0;
const key = (t) => `bhnr-${RUN}-${t}-${(keyN += 1)}`;

/** A sent booking made on the screen; every line in gallons (the stock unit). */
function book(tag, sections, planned = false) {
  const farm = randomUUID();
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${farm}', '[BHNR ${RUN}] ${tag} Farm');`);
  const quote = { quote_number: `QBHNR-${RUN}-${tag}`, status: 'draft', tier: 1, commission_split: { splits: [] },
    customer_id: farm, is_planned: planned, section_ids_v1: true };
  const secs = sections.map((s, i) => ({ section_name: s.name, sort_order: i, needed_by_date: s.needed ?? '2027-06-01',
    ...(s.conf ? { confidence: s.conf } : {}),
    items: [{ product_id: product, sort_order: 0, calc_mode: 'units_direct', total_units_needed: s.qty, unit_size: 'gal' }] }));
  const q = rpc(REP, `public.save_quote(NULL, ${lit(quote)}, ${lit(secs)}, '${REP}', '${key(tag)}')`).quote_id;
  rpc(REP, `public.create_quote_version('${q}', '${REP}', 'presented', '${key('send')}', (SELECT row_version FROM public.quotes WHERE id = '${q}'))`);
  return q;
}
/** An order draw on the ledger (its trigger refreshes the holds). */
const ledgerDraw = (q, qty) => psql(`INSERT INTO public.quote_product_draws (quote_id, product_id, quantity_drawn)
  VALUES ('${q}', '${product}', ${qty}) ON CONFLICT (quote_id, product_id) DO UPDATE SET quantity_drawn = quote_product_draws.quantity_drawn + EXCLUDED.quantity_drawn;`);
/** Turn one section's line into a legacy line: booked in quarts, the product is stocked in gallons. No refresh. */
const toQuarts = (q, section) => psql(`UPDATE public.quote_items SET unit_size = 'qt' WHERE quote_id = '${q}'
  AND section_id = (SELECT id FROM public.quote_sections WHERE quote_id = '${q}' AND section_name = '${section}');`);
/** The next refresh of a booking (what its save, draw or status triggers run). */
const touch = (q) => psql(`SELECT public._sync_planned_holds('${q}', NULL);`);
const held = (q) => scalar(`SELECT COALESCE(trim_scale(SUM(quantity)), 0) FROM public.inventory_holds
  WHERE is_active AND hold_type = 'crop_program' AND source_id = '${q}';`);
const holdRows = (q) => scalar(`SELECT COALESCE(string_agg(trim_scale(quantity) || '@' || expires_at, ',' ORDER BY expires_at, quantity), '')
  FROM public.inventory_holds WHERE is_active AND hold_type = 'crop_program' AND source_id = '${q}';`);

/** The finding's case: Firm 10 booked, 4 drawn, held 6; then the line is a legacy one. */
function legacy64(tag) {
  const q = book(tag, [{ name: 'F', conf: 'firm', qty: 10 }]);
  ledgerDraw(q, 4);
  toQuarts(q, 'F');
  assert.equal(held(q), '6', `${tag}: held 6 before the refresh`);
  return q;
}
/** Fully drawn: Firm 10 booked, 10 drawn, held 0; then legacy. */
function legacyAllDrawn(tag) {
  const q = book(tag, [{ name: 'F', conf: 'firm', qty: 10 }]);
  ledgerDraw(q, 10);
  toQuarts(q, 'F');
  assert.equal(held(q), '0', `${tag}: held 0 before the refresh`);
  return q;
}
/** Stock-unit bookings whose holds must not change: [booking, what to do to it before the snapshot]. */
function matching(tag) {
  const a = book(`${tag}-a`, [{ name: 'F', conf: 'firm', qty: 10 }]);
  ledgerDraw(a, 4);
  const b = book(`${tag}-b`, [{ name: 'F', conf: 'firm', qty: 20 }, { name: 'M', conf: 'maybe', qty: 10 }, { name: 'J', qty: 5 }]);
  ledgerDraw(b, 18);
  const c = book(`${tag}-c`, [{ name: 'A', conf: 'firm', needed: '2027-05-01', qty: 30 }, { name: 'B', conf: 'firm', qty: 20 }]);
  ledgerDraw(c, 25);
  return [a, b, c];
}
const snap = (qs) => qs.map((q) => holdRows(q));
/** Schedule one pass as a job (its stock-unit lines draw on the booking), and cancel it from Job Detail. */
function schedule(q, section) {
  rpc(ADMIN, `public.create_job_from_quote_section('${q}', (SELECT id FROM public.quote_sections WHERE quote_id = '${q}'
    AND section_name = '${section}'), '${ADMIN}', '${key('job')}')`);
  return scalar(`SELECT j.id FROM public.jobs j JOIN public.quote_sections s ON s.id = j.quote_section_id
    WHERE j.quote_id = '${q}' AND s.section_name = '${section}';`);
}
const cancelJob = (job) => rpc(ADMIN, `public.edit_jobs(ARRAY['${job}']::uuid[], NULL, 'cancel', '${ADMIN}', '${key('cancel')}')`);
/** Sol's case (v0.5.0 apply review 3): three Firm passes of one product, two stock-unit passes of 5 and a legacy pass
 *  of 10. Both stock-unit passes scheduled (5 + 5 drawn), then one job cancelled: the legacy pass must keep its 10. */
function solCancel(tag) {
  const q = book(tag, [{ name: 'S1', conf: 'firm', qty: 5 }, { name: 'S2', conf: 'firm', qty: 5 }, { name: 'L', conf: 'firm', qty: 10 }], true);
  toQuarts(q, 'L');
  touch(q);
  assert.equal(held(q), '20', `${tag}: 5 + 5 + 10 held before any job`);
  schedule(q, 'S1');
  assert.equal(held(q), '15', `${tag}: the first job draws 5`);
  const second = schedule(q, 'S2');
  assert.equal(held(q), '10', `${tag}: the second job draws 5`);
  cancelJob(second);
  return q;
}

let skipped = false;
try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  assert.equal(md5Now(), OLD_MD5, 'the database must start with the 20270407100000 _sync_planned_holds body');
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${product}', '[BHNR ${RUN}] Herbicide', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${product}', 'Main Warehouse', 1000, 0, 'Gal'); COMMIT;`);

  // ---- RED: today (20270429060000 applied, this file not): a refresh hands back the drawn quantity.
  const redA = legacy64('red-64');
  touch(redA);
  assert.equal(held(redA), '10', 'RED expected: the refresh raises 6 to 10');
  const redB = legacyAllDrawn('red-all');
  touch(redB);
  assert.equal(held(redB), '10', 'RED expected: the refresh raises 0 to 10');
  console.log('[bhnr] RED before the fix: legacy Firm 10/4 held 6 -> 10 on refresh; fully drawn 0 -> 10');
  assert.equal(held(solCancel('red-cancel')), '15', 'before the fix a cancelled job gives its 5 back: 15 held');
  const before = matching('m');
  before.forEach(touch);
  const beforeSnap = snap(before);

  // ---- Apply (one message, as live), then re-apply refused.
  if (process.env.SKIP_CANDIDATE === '1') {
    skipped = true;
    console.log('[bhnr] SKIP_CANDIDATE=1: not applying the migration');
  } else {
    const applied = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
    assert.equal(applied.status, 0, `apply failed:\n${applied.stderr}`);
    assert.equal(md5Now(), NEW_MD5);
    const again = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
    assert.notEqual(again.status, 0, 're-apply must be refused');
    assert.match(again.stderr, /BOOKING_HOLD_NO_RESTORE_PREFLIGHT: .*already applied/);
    console.log(`[bhnr] applied (md5 ${OLD_MD5} -> ${NEW_MD5}); re-apply refused`);
  }

  // ---- GREEN.
  const g = legacy64('green-64');
  touch(g);
  assert.equal(held(g), '6', 'the refresh keeps 6, never 10 (Firm 10 booked, 4 drawn)');
  ledgerDraw(g, 2);
  assert.equal(held(g), '6', 'a further draw never raises it either');
  const all = legacyAllDrawn('green-all');
  touch(all);
  assert.equal(held(all), '0', 'a fully drawn legacy line stays at 0');
  console.log('[bhnr] GREEN: legacy Firm 10/4 keeps 6 on refresh and after another draw; fully drawn stays 0');

  // Sol's case: cancelling one of the two scheduled stock-unit jobs gives its 5 back and leaves the legacy pass at 10.
  const sol = solCancel('green-cancel');
  assert.equal(held(sol), '15', 'a cancelled job gives its 5 back; the legacy pass keeps 10 (15 held, never 10)');
  assert.equal(holdRows(sol), '5@2027-06-15,10@2027-06-15');
  touch(sol);
  assert.equal(held(sol), '15', 'a later refresh keeps 15');
  console.log('[bhnr] GREEN: Sol case, 5 + 5 stock-unit jobs and a legacy 10: cancelling one job leaves 15 held, not 10');

  // Undone draw on a mixed booking: the stock-unit line gets it back, the legacy line keeps what it held.
  const undo = book('undo', [{ name: 'Good', conf: 'firm', qty: 10 }, { name: 'Old', conf: 'firm', qty: 10 }]);
  toQuarts(undo, 'Old');
  touch(undo);
  ledgerDraw(undo, 4);
  assert.equal(held(undo), '16', 'undo: 4 drawn off the stock-unit line');
  psql(`UPDATE public.quote_product_draws SET quantity_drawn = 1 WHERE quote_id = '${undo}';`);
  touch(undo);
  assert.equal(held(undo), '19', 'undo: 3 of the 4 undone come back on the stock-unit line; the legacy line keeps 10');
  // Fully drawn legacy line: stays 0 through a further draw and that draw's undo.
  const all2 = legacyAllDrawn('all-again');
  touch(all2);
  ledgerDraw(all2, 2);
  assert.equal(held(all2), '0', 'a fully drawn legacy line stays 0 after another draw');
  psql(`UPDATE public.quote_product_draws SET quantity_drawn = 10 WHERE quote_id = '${all2}';`);
  touch(all2);
  assert.equal(held(all2), '0', 'and after that draw is undone');
  console.log('[bhnr] GREEN: a partly undone draw comes back on the stock-unit line (16 -> 19); a fully drawn legacy line stays 0');

  // Stock-unit lines: the same holds as before the fix, and they still rise when a draw is taken back.
  before.forEach(touch);
  assert.deepEqual(snap(before), beforeSnap, 'stock-unit bookings: holds unchanged by the fix');
  assert.deepEqual(beforeSnap, ['6@2027-06-15', '2@2027-06-15', '25@2027-05-15']);
  const after = matching('m2');
  after.forEach(touch);
  assert.deepEqual(snap(after), beforeSnap, 'new stock-unit bookings: the 20270429060000 figures');
  psql(`DELETE FROM public.quote_product_draws WHERE quote_id = '${after[0]}';`);
  assert.equal(held(after[0]), '10', 'a stock-unit line still rises when its draw is taken back');

  // A legacy line with no draw of its product is not capped: it holds and can grow.
  const fresh = book('fresh', [{ name: 'F', conf: 'firm', qty: 10 }]);
  toQuarts(fresh, 'F');
  touch(fresh);
  assert.equal(held(fresh), '10');
  psql(`UPDATE public.quote_items SET total_units_needed = 15 WHERE quote_id = '${fresh}';`);
  touch(fresh);
  assert.equal(held(fresh), '15', 'an undrawn legacy line grows with its booking');

  // Mixed: a stock-unit and a legacy Firm line, same product and date, 4 drawn. Today 16 held; never more.
  const mixed = book('mixed', [{ name: 'Good', conf: 'firm', qty: 10 }, { name: 'Old', conf: 'firm', qty: 10 }]);
  ledgerDraw(mixed, 4);
  toQuarts(mixed, 'Old');
  touch(mixed);
  assert.equal(held(mixed), '16', 'mixed: the total stays booked minus drawn');
  ledgerDraw(mixed, 2);
  assert.equal(held(mixed), '14', 'mixed: a new draw comes off the stock-unit line, the legacy line does not rise');
  // draw_down_quote (which takes a draw off the oldest hold row in place) refuses a booking line not in the stock unit,
  // so it never moves a legacy line's hold; only ledger and job draws reach these lines.
  const dd = psql(`BEGIN; ${claims(REP)} SET LOCAL ROLE authenticated; SELECT public.draw_down_quote('${g}',
    '[{"product_id": "${product}", "quantity": 2}]'::jsonb, '${REP}', '${key('draw')}', NULL,
    (SELECT row_version FROM public.quotes WHERE id = '${g}')); COMMIT;`, { allowFailure: true });
  assert.match(`${dd.stderr}`, /LINE_UNIT_NOT_STOCK_UNIT/);
  assert.equal(held(g), '6');
  console.log('[bhnr] GREEN: stock-unit holds unchanged (and rise on an undone draw); undrawn legacy grows; mixed 16 -> 14; draw_down_quote refuses the legacy line');

  // ---- Reverse, then a second reverse refused.
  const reversed = applyText('reverse.sql', readFileSync(REVERSE, 'utf8'));
  assert.equal(reversed.status, 0, reversed.output);
  assert.equal(md5Now(), OLD_MD5);
  touch(g);
  assert.equal(held(g), '10', 'after the reverse the old rule is back (the refresh raises 6 to 10 again)');
  const reverseAgain = applyText('reverse-again.sql', readFileSync(REVERSE, 'utf8'));
  assert.notEqual(reverseAgain.status, 0);
  assert.match(reverseAgain.output, /BOOKING_HOLD_NO_RESTORE_REVERSE_PREFLIGHT/);
  console.log(`[bhnr] ROLLBACK: old body back (md5 ${OLD_MD5}); a second reverse refused`);
  console.log('PASS booking-hold-no-restore');
} catch (e) {
  if (skipped) console.log('[bhnr] FAIL without the migration, as expected for the red check');
  throw e;
} finally {
  removeContainer();
}
