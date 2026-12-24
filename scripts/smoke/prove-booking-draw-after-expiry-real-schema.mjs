// T1.2 | Mason 2026-10-14: after a quote's expiry date, a moved catalog price must be updated and re-sent before
// any order is made from the quote, and the quote cannot be re-sent at the old prices.
// Round 3: one per-line answer (_booking_draw_tiers) for the draw, that check and the screen; Firm lines are billed first.
// Round 3b: extra at the booked price takes the price of the line the draw finishes on; a spray job's gallons come
// off its own pass first; each refusal names its own fix.
// Round 4 (Sol r3): extra at today's price is billed at the price the rep saw or refused; an accepted quote is not
// checked (Convert is checked where it accepts the quote); a last sent version that cannot tell its lines apart is
// not a match; a passed picked expiry date is named in each refusal; the rollback pins what it drops.
// Round 6 (pre-staging security review): the order check waits for a quote save in progress; the send check also
// holds where a version is written.
// Round 7 (second pre-staging review): the accept check judges the quote as it will be saved; the service key no
// longer writes quote_versions directly (send, restore, rollover and quote delete work as before).
// Real PostgreSQL, synthetic data only: node scripts/smoke/prove-booking-draw-after-expiry-real-schema.mjs
// While writing cases: UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1 keeps the database (a passing run leaves it
// rolled back, so it can be run again; remove it yourself by name). DAE_ALL=1 runs every round-3 case and lists the failures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-dae-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, ROOT, applyAsOneMessage, docker, NAME } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270503010000_booking_draw_price_after_expiry.sql';
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'booking-draw-after-expiry-reverse.sql');
const { rep: REP, admin: ADMIN, driver: DRIVER, applicator: APPLICATOR } = USERS;
const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const RUN = Date.now().toString(36);
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
let keyN = 0;
const key = (t) => `dae-${RUN}-${t}-${(keyN += 1)}`;
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";

function rpc(uid, call) {
  const r = psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT ${call}; COMMIT;`, { allowFailure: true });
  const row = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1);
  return { ok: r.status === 0, out: `${r.stdout}\n${r.stderr}`, json: r.status === 0 && row ? JSON.parse(row) : null };
}
const must = (res, what) => { assert.ok(res.ok, `${what} failed:\n${res.out}`); return res.json; };

const product = randomUUID();
function seed() {
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${product}', '[DAE ${RUN}] Product', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${product}', 'Main Warehouse', 1000, 0, 'Gal');
    COMMIT;`);
}
/** Today's list price moves after the quote was sent. */
const setToday = (price) => psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
  UPDATE public.products SET tier1_price = ${price} WHERE id = '${product}';
  ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing; COMMIT;`);

/**
 * A sent booking, expiring `expires` (SQL date). `passes` in page order: [level, [{ qty, price?, rate?, rate_unit?, notes? }]].
 * A line with no price takes the list price of the moment.
 */
function bookPasses(tag, passes, expires) {
  const farm = randomUUID();
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${farm}', 'ZZ ${tag} Farms (fake)');`);
  const quote = { quote_number: `DAE-${RUN}-${tag}`, status: 'draft', tier: 1, commission_split: { splits: [] },
    customer_id: farm, is_planned: false, section_ids_v1: true };
  const sections = passes.map(([level, items], s) => ({ section_name: `Corn program${s ? ` ${s + 1}` : ''}`, sort_order: s,
    needed_by_date: '2027-05-01', confidence: level,
    items: items.map((l, i) => ({ product_id: product, sort_order: i, calc_mode: 'units_direct', total_units_needed: l.qty, unit_size: 'gal',
      ...(l.price ? { price_override: l.price } : {}), ...(l.rate ? { actual_rate: l.rate, rate_unit: l.rate_unit } : {}),
      ...(l.notes ? { notes: l.notes } : {}) })) }));
  const q = must(rpc(REP, `public.save_quote(NULL, ${lit(quote)}, ${lit(sections)}, '${REP}', '${key(tag)}')`), `create ${tag}`).quote_id;
  must(rpc(REP, `public.create_quote_version('${q}', '${REP}', 'presented', '${key('send')}',
    (SELECT row_version FROM public.quotes WHERE id = '${q}'))`), `send ${tag}`);
  psql(`UPDATE public.quotes SET expires_at = ${expires} WHERE id = '${q}';`);
  return q;
}
/** A sent Firm booking of `qty` gal at the list price of the moment. */
const book = (tag, qty, expires) => bookPasses(tag, [['firm', [{ qty }]]], expires);
const draw = (q, qty, k = key('draw'), extra) => rpc(REP, `public.draw_down_quote('${q}',
  ${lit([{ product_id: product, quantity: qty, ...(extra ? { extra_price: extra } : {}) }])}, '${REP}', '${k}', NULL,
  (SELECT row_version FROM public.quotes WHERE id = '${q}'))`);
/** "qty@price=total" for each line of one order. */
const lines = (orderId) => scalar(`SELECT string_agg(trim_scale(total_units_needed) || '@' || trim_scale(price_per_unit) || '=' || trim_scale(total_price),
  ',' ORDER BY sort_order) FROM public.order_items WHERE order_id = '${orderId}';`);
const orders = (q) => scalar(`SELECT count(*) FROM public.orders WHERE quote_id = '${q}';`);
/** Every order of the quote's customer, the separate over-draw order (no quote_id) included. */
const to_regproc = () => scalar(`SELECT concat_ws(',', to_regprocedure('public._expired_quote_moved_price(uuid,boolean,public.quotes)'),
  to_regprocedure('public._expired_quote_moved_price(uuid)'), to_regprocedure('public._booking_draw_tiers(uuid)'),
  to_regprocedure('public.get_booking_draw_lines(uuid)'), to_regprocedure('public._orders_refuse_expired_quote_moved_price()'));`);
const customerOrders = (q) => scalar(`SELECT count(*) FROM public.orders WHERE customer_id = (SELECT customer_id FROM public.quotes WHERE id = '${q}');`);
const convert = (q) => rpc(REP, `public.convert_quote_to_order(p_quote_id => '${q}', p_performed_by => '${REP}',
  p_idempotency_key => '${key('convert')}', p_expected_row_version => (SELECT row_version FROM public.quotes WHERE id = '${q}'))`);
const send = (q) => rpc(REP, `public.create_quote_version('${q}', '${REP}', 'presented', '${key('resend')}',
  (SELECT row_version FROM public.quotes WHERE id = '${q}'))`);
const expire = (q) => psql(`UPDATE public.quotes SET expires_at = ${TODAY} - 1 WHERE id = '${q}';`);
/** "level:units_left@price" for each line, in the order a draw takes them. */
const tiers = (q) => scalar(`SELECT COALESCE(string_agg(COALESCE(level, 'quoting') || ':' || trim_scale(units_left) || '@' || trim_scale(price),
  ',' ORDER BY draw_position), '') FROM public._booking_draw_tiers('${q}');`);
/** The order lines _booking_draw_tiers says a draw of `qty` writes: lines in its order, each billed
 *  ROUND(price * (prior_units + take), 2) - prior_money. Same shape as lines(). */
const predict = (q, qty) => scalar(`WITH t AS (SELECT *, SUM(units_left) OVER (ORDER BY draw_position ROWS UNBOUNDED PRECEDING) - units_left AS before
    FROM public._booking_draw_tiers('${q}') WHERE product_id = '${product}'),
  k AS (SELECT *, LEAST(units_left, GREATEST(${qty} - before, 0)) AS take FROM t)
  SELECT string_agg(trim_scale(take) || '@' || trim_scale(price) || '=' || trim_scale(ROUND(price * (prior_units + take), 2) - prior_money),
    ',' ORDER BY draw_position) FROM k WHERE take > 0;`);
/** A draw that must write exactly the lines _booking_draw_tiers predicted just before it. */
function drawAsPredicted(q, qty, what) {
  const predicted = predict(q, qty);
  const got = lines(must(draw(q, qty), what).order_id);
  assert.equal(got, predicted, `${what}: the draw writes what _booking_draw_tiers predicts`);
  return got;
}
/** The separate over-draw order's lines (each test booking has its own customer). Same shape as lines(). */
const extraLines = (q) => scalar(`SELECT string_agg(trim_scale(oi.total_units_needed) || '@' || trim_scale(oi.price_per_unit) || '=' || trim_scale(oi.total_price),
  ',' ORDER BY o.created_at, oi.sort_order) FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id
  WHERE o.quote_id IS NULL AND o.customer_id = (SELECT customer_id FROM public.quotes WHERE id = '${q}');`);
/** The "booked price" extra quantity takes, as the screen reads it from _booking_draw_tiers: the last line, in draw order, with units left. */
const bookedExtraPrice = (q) => scalar(`SELECT trim_scale(price) FROM public._booking_draw_tiers('${q}')
  WHERE product_id = '${product}' AND units_left > 0 ORDER BY draw_position DESC LIMIT 1;`);
/** A scheduled spray job on one pass of the booking, with `qty` of the product reserved, as the job writes it. */
function jobOn(q, sectionName, qty) {
  const id = randomUUID();
  psql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, quote_id, quote_section_id)
    SELECT '${id}', '${key('job')}', customer_id, DATE '2027-05-01', id,
           (SELECT id FROM public.quote_sections WHERE quote_id = '${q}' AND section_name = '${sectionName}')
      FROM public.quotes WHERE id = '${q}';
    INSERT INTO public.job_product_draws (job_id, quote_id, product_id, quantity_drawn) VALUES ('${id}', '${q}', '${product}', ${qty});`);
}
/** Deliver `qty` of an order's line and post the invoice, so the order can be cancelled keeping what it delivered. */
function deliverAndPost(q, order, qty) {
  const d = randomUUID();
  psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by, assigned_driver)
      SELECT '${d}', '${key('dlv')}', '${order}', customer_id, CURRENT_DATE, 'scheduled', '${ADMIN}', '${DRIVER}' FROM public.quotes WHERE id = '${q}';
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
      SELECT '${d}', id, product_id, ${qty}, 0, 'Gal' FROM public.order_items WHERE order_id = '${order}';
    COMMIT;`);
  must(rpc(ADMIN, `public.confirm_delivery('${d}', '${ADMIN}', '${key('start')}')`), 'start delivery');
  must(rpc(ADMIN, `public.complete_delivery(p_delivery_id => '${d}', p_signed_by => 'No proof — recorded by office', p_performed_by => '${ADMIN}',
    p_quantities => NULL, p_idempotency_key => '${key('done')}', p_evidence => 'no_proof', p_evidence_ref => 'DAE synthetic delivery test')`), 'deliver');
  const invoice = scalar(`SELECT id FROM public.invoices WHERE delivery_id = '${d}' AND deleted_at IS NULL AND status = 'draft';`);
  must(rpc(ADMIN, `public.post_invoice('${invoice}', '${scalar(`SELECT public._invoice_post_version('${invoice}');`)}', '${key('post')}')`), 'post the invoice');
}
/** get_booking_draw_lines as a signed-in user (or anon with no uid): its rows as one JSON text, or the refusal. */
function readLines(uid, q) {
  const r = psql(`BEGIN; ${uid ? `${claims(uid)} SET LOCAL ROLE authenticated;` : 'SET LOCAL ROLE anon;'}
    SELECT 'ROWS|' || COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.draw_position), '[]'::jsonb)::text FROM public.get_booking_draw_lines('${q}') t; COMMIT;`,
  { allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  return { ok: r.status === 0, out, rows: r.status === 0 ? out.split(/\r?\n/).find((l) => l.includes('ROWS|')).split('ROWS|')[1].trim() : null };
}
/** The builder's own save of a sent quote as it stands, with `extra` set on every line (a price change is not a send). */
function saveLines(q, extra) {
  const b = JSON.parse(scalar(`SELECT jsonb_build_object(
      'quote', jsonb_build_object('quote_number', quote_number, 'status', 'revised', 'tier', tier, 'commission_split', commission_split,
        'customer_id', customer_id, 'is_planned', is_planned, 'valid_days', valid_days, 'row_version_expected', row_version, 'section_ids_v1', true),
      'sections', (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'section_name', s.section_name, 'sort_order', s.sort_order,
          'needed_by_date', s.needed_by_date, 'confidence', s.confidence,
          'items', (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'product_id', i.product_id, 'sort_order', i.sort_order,
              'calc_mode', i.calc_mode, 'total_units_needed', i.total_units_needed, 'unit_size', i.unit_size) || ${lit(extra)} ORDER BY i.sort_order)
            FROM public.quote_items i WHERE i.section_id = s.id))) FROM public.quote_sections s WHERE s.quote_id = q.id))
    FROM public.quotes q WHERE q.id = '${q}';`));
  must(rpc(REP, `public.save_quote('${q}', ${lit(b.quote)}, ${lit(b.sections)}, '${REP}', '${key('save')}')`), 'save the lines');
}
const failures = [];
/** step() for a case that runs two sessions at once. */
async function stepAsync(name, fn) {
  try { await fn(); console.log(`[dae] ${name}`); } catch (e) {
    if (process.env.DAE_ALL !== '1') throw e;
    failures.push(name);
    console.log(`[dae] FAIL ${name}\n      ${String(e.message).split(/\r?\n/).filter(Boolean).slice(0, 8).join('\n      ')}`);
  }
}
/** One named round-3 case. */
function step(name, fn) {
  try { fn(); console.log(`[dae] ${name}`); } catch (e) {
    if (process.env.DAE_ALL !== '1') throw e;
    failures.push(name);
    const said = String(e.message).split(/\r?\n/).filter(Boolean);
    console.log(`[dae] FAIL ${name}\n      ${[...new Set([...said.filter((l) => /ERROR:/.test(l)), ...said])].slice(0, 8).join('\n      ')}`);
  }
}

try {
  if (!REUSE || docker(['inspect', NAME], { allowFailure: true }).status !== 0) {
    buildContainer({ stopBefore: CANDIDATE });
    seedUsers();
  } else {
    // A kept database was rolled back by the last run; the rollback leaves the ledger row.
    psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${CANDIDATE.slice(0, 14)}';`);
  }
  seed();

  // ---- RED: today a draw after expiry bills the quoted price even though the catalog price moved.
  const red = book('red', 40, `${TODAY} - 1`);
  setToday(15);
  assert.equal(lines(must(draw(red, 10), 'red draw').order_id), '10@12=120', 'before the candidate: quoted price, no re-send asked');
  setToday(12);
  console.log('[dae] red: a draw after expiry with a moved price bills the old price with no re-send');


  const applied = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.equal(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);
  const again = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.notEqual(again.status, 0);
  assert.match(`${again.stdout}${again.stderr}`, /BOOKING_DRAW_AFTER_EXPIRY_PREFLIGHT/);
  console.log('[dae] candidate applied as one message; a second apply refused');

  // ---- GREEN.
  const before = book('before', 40, `${TODAY} + 5`);
  const onDay = book('onday', 40, TODAY);
  const after = book('after', 40, `${TODAY} - 1`);
  const same = book('same', 40, `${TODAY} - 1`);
  const over = book('over', 10, `${TODAY} - 1`);
  const whole = book('whole', 10, `${TODAY} - 1`);
  setToday(15);
  assert.equal(lines(must(draw(before, 10), 'before').order_id), '10@12=120', 'before expiry: quoted price');
  assert.equal(lines(must(draw(onDay, 10), 'on the day').order_id), '10@12=120', 'on the expiry date: quoted price');
  const refused = draw(after, 10);
  assert.equal(refused.ok, false, 'after expiry with a moved price: refused');
  assert.match(refused.out, /QUOTE_RESEND_REQUIRED: This quote's prices ended .* is now \$15 \(quoted \$12\)/);
  assert.equal(orders(after), '0', 'a refused draw writes no order');
  assert.equal(draw(over, 30, key('over'), 'today').ok, false, 'an over-draw is refused too');
  assert.equal(customerOrders(over), '0', 'neither the booked order nor the separate extra order is written');
  const conv = convert(whole);
  assert.equal(conv.ok, false, 'Convert whole booking is refused the same way');
  assert.match(conv.out, /QUOTE_RESEND_REQUIRED/);
  assert.equal(customerOrders(whole), '0');
  console.log('[dae] before and on the expiry date: quoted price; after it, a moved price stops Create order and Convert');

  const resend = send(after);
  assert.equal(resend.ok, false, 're-sending at the old prices is refused');
  assert.match(resend.out, /QUOTE_UPDATE_PRICES_REQUIRED: This quote's prices ended .* is now \$15 \(quoted \$12\)/);
  // "Update to today's prices" and save, then send: the quote is current again and draws at the new price.
  psql(`UPDATE public.quote_items SET price_per_unit = 15, total_price = 15 * total_units_needed WHERE quote_id = '${after}';`);
  must(send(after), 'send after updating to today\'s prices');
  assert.equal(scalar(`SELECT (expires_at >= ${TODAY})::text FROM public.quotes WHERE id = '${after}';`), 'true', 'the re-send moved the expiry');
  assert.equal(lines(must(draw(after, 10), 'draw after the re-send').order_id), '10@15=150', 'drawn at the re-sent price');
  console.log('[dae] re-send at the old prices refused; updated and re-sent, the booking draws at the new price');

  setToday(12);
  const k = key('same');
  const s1 = must(draw(same, 10, k), 'after expiry, same price');
  assert.equal(lines(s1.order_id), '10@12=120', 'after expiry, unchanged price: drawn as before');
  assert.equal(must(draw(same, 10, k), 'retry').order_id, s1.order_id);
  assert.equal(orders(same), '1', 'a retry writes no second order');
  assert.equal(scalar(`SELECT section_name || '|' || notes FROM public.order_items WHERE order_id = '${s1.order_id}';`),
    'Corn program|Drawn from booking ' + `DAE-${RUN}-same`, 'the drawn line keeps its pass name');
  console.log('[dae] after expiry an unchanged price draws as before, keeps its pass name; a retry writes one order');

  // ---- ROUND 3 (Sol r2): one per-line answer, Firm first, saved is not sent.
  step('four quarter-gallon draws after expiry add up to the line, to the cent, each as predicted', () => {
    setToday(11.87);
    const small = book('small', 1, `${TODAY} - 1`);
    const billed = [1, 2, 3, 4].map((n) => drawAsPredicted(small, 0.25, `small draw ${n}`));
    assert.deepEqual(billed, ['0.25@11.87=2.97', '0.25@11.87=2.97', '0.25@11.87=2.96', '0.25@11.87=2.97']);
    assert.equal(scalar(`SELECT trim_scale(sum(oi.total_price)) FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id
      WHERE o.quote_id = '${small}';`), '11.87', 'small draws add up to the whole line, to the cent');
  });

  step('saved is not sent: after expiry a line saved at today\'s price still needs a re-send before Create order or Convert', () => {
    setToday(12);
    const q = book('saved', 40, `${TODAY} - 1`);
    setToday(9);
    // "Use today's prices" and Save, with no send.
    saveLines(q, { use_todays_price: true });
    assert.equal(scalar(`SELECT trim_scale(price_per_unit) || '|' || (SELECT count(*) FROM public.quote_versions v WHERE v.quote_id = i.quote_id)
        || '|' || (SELECT (expires_at < ${TODAY})::text FROM public.quotes WHERE id = i.quote_id)
      FROM public.quote_items i WHERE i.quote_id = '${q}';`), '9|1|true', 'saved at $9, still one sent version, still expired');
    const d = draw(q, 10);
    assert.equal(d.ok, false, 'Create order on the saved, unsent price is refused');
    assert.match(d.out, /QUOTE_RESEND_REQUIRED: This quote's prices ended [A-Z][a-z]{2} \d\d, \d{4} and \[DAE [^\]]+\] Product's price was changed after it was last sent\./);
    const c = convert(q);
    assert.equal(c.ok, false, 'Convert on the saved, unsent price is refused');
    assert.match(c.out, /QUOTE_RESEND_REQUIRED: .*price was changed after it was last sent\./);
    assert.equal(customerOrders(q), '0', 'neither wrote an order');
    must(send(q), 're-send at the saved price');
    assert.equal(drawAsPredicted(q, 10, 'draw after the re-send'), '10@9=90', 'after the re-send the draw bills $9');
  });

  step('each refusal names its own fix in the button\'s words: a moved price is updated and re-sent, a saved price is only re-sent', () => {
    setToday(12);
    const moved = book('wordsmoved', 10, `${TODAY} - 1`);
    const saved = book('wordssaved', 10, `${TODAY} - 1`);
    setToday(9);
    assert.match(draw(moved, 10).out, /\(quoted \$12\)\. Choose "Use today's prices", save and send the quote again, then try again\./);
    assert.match(send(moved).out, /QUOTE_UPDATE_PRICES_REQUIRED: .*\(quoted \$12\)\. Choose "Use today's prices", save, then send the quote\./);
    saveLines(saved, { use_todays_price: true });
    for (const refusal of [draw(saved, 10), convert(saved)]) {
      assert.match(refusal.out, /QUOTE_RESEND_REQUIRED: .*price was changed after it was last sent\. Send the quote again, then try again\./);
      assert.doesNotMatch(refusal.out, /today's prices/, 'a price that is saved but not sent is not asked to be repriced');
    }
    setToday(12);
  });

  step('Firm first: a Maybe line above a Firm line is billed second; the drawn line keeps its rate and notes', () => {
    setToday(12);
    const q = bookPasses('firmfirst', [['maybe', [{ qty: 10 }]],
      ['firm', [{ qty: 10, price: 10, rate: 2, rate_unit: 'Qt', notes: 'North field only' }]]], `${TODAY} + 5`);
    const o = must(draw(q, 10), 'draw of 10');
    assert.equal(lines(o.order_id), '10@10=100', 'the Firm line is billed, though the Maybe line is above it on the page');
    assert.equal(scalar(`SELECT section_name || '|' || trim_scale(actual_rate) || '|' || rate_unit || '|' || notes FROM public.order_items
      WHERE order_id = '${o.order_id}';`), 'Corn program 2|2|Qt|North field only', 'pass name, rate, rate unit and notes are the Firm line\'s');
    assert.equal(tiers(q), 'firm:0@10,maybe:10@12', 'the Firm line is empty and the Maybe line full');
    assert.equal(drawAsPredicted(q, 4, 'then the Maybe line'), '4@12=48');
  });

  step('after a void or a cancel, _booking_draw_tiers frees that order\'s line and the next draw bills what it predicts', () => {
    setToday(12);
    const undo = {
      // void_order needs a delivered order, so the void is seeded as void_order writes it (status voided, its full
      // quantity off the ledger; the status guard allows voided only from fulfilled, so triggers are skipped for this row).
      void: (q, order) => psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.orders SET status = 'voided' WHERE id = '${order}'; COMMIT;
        UPDATE public.quote_product_draws SET quantity_drawn = quantity_drawn - 20 WHERE quote_id = '${q}';`),
      cancel: (q, order) => must(rpc(ADMIN, `public.cancel_order('${order}', '${ADMIN}', '${key('cancel')}')`), 'cancel the first order'),
    };
    for (const how of ['void', 'cancel']) {
      const q = bookPasses(how, [['firm', [{ qty: 20, price: 10 }, { qty: 20, price: 25 }]]], `${TODAY} + 5`);
      const first = must(draw(q, 20), 'draw 20');
      assert.equal(lines(first.order_id), '20@10=200');
      assert.equal(lines(must(draw(q, 5), 'draw 5').order_id), '5@25=125');
      undo[how](q, first.order_id);
      assert.equal(tiers(q), 'firm:20@10,firm:15@25', `${how}: 20 free on the first line, 15 on the second`);
      assert.equal(drawAsPredicted(q, 20, `draw 20 after the ${how}`), '20@10=200', 'the next 20 bill $200.00');
      assert.equal(drawAsPredicted(q, 15, 'the rest'), '15@25=375');
    }
  });

  step('_booking_draw_tiers follows the draw through a line with no line id, a job reservation and a repriced line', () => {
    setToday(12);
    // An order line that names no quote line (drawn before lines were stamped) comes off the front: the Firm line.
    const legacy = bookPasses('legacy', [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    psql(`UPDATE public.order_items SET quote_item_id = NULL WHERE order_id = '${must(draw(legacy, 4), 'draw 4').order_id}';`);
    assert.equal(tiers(legacy), 'firm:6@12,maybe:10@12');
    assert.equal(drawAsPredicted(legacy, 8, 'draw 8 past the unstamped line'), '6@12=72,2@12=24');
    // A spray job's reservation (seeded as the job writes it; no job row is needed for the draw) comes off the front too.
    const job = bookPasses('job', [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10, price: 10 }]]], `${TODAY} + 5`);
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.job_product_draws (job_id, quote_id, product_id, quantity_drawn) VALUES ('${randomUUID()}', '${job}', '${product}', 4); COMMIT;`);
    assert.equal(tiers(job), 'firm:6@10,maybe:10@12');
    assert.equal(drawAsPredicted(job, 8, 'draw 8 past the job reservation'), '6@10=60,2@12=24');
    // Units billed at an earlier price use up the line but stay out of the rounding (Mason, 2026-08-19).
    const repriced = book('repriced', 10, `${TODAY} + 5`);
    assert.equal(lines(must(draw(repriced, 4.5), 'draw 4.5 at $12').order_id), '4.5@12=54');
    saveLines(repriced, { price_override: 11.11 });
    assert.equal(scalar(`SELECT trim_scale(units_left) || '|' || trim_scale(prior_units) || '|' || trim_scale(prior_money)
      FROM public._booking_draw_tiers('${repriced}');`), '5.5|0|0');
    assert.deepEqual([1, 2, 3].map((n) => drawAsPredicted(repriced, 0.25, `quarter ${n} at $11.11`)),
      ['0.25@11.11=2.78', '0.25@11.11=2.78', '0.25@11.11=2.77'], 'the running total at $11.11 starts from nothing: 2.78, 5.56, 8.33');
    // A cancelled order keeps the units it delivered: they stay billed on its line and the rest is free again (round 3b).
    const kept = bookPasses('kept', [['firm', [{ qty: 20, price: 10 }, { qty: 20, price: 25 }]]], `${TODAY} + 5`);
    const keptOrder = must(draw(kept, 20), 'draw 20').order_id;
    deliverAndPost(kept, keptOrder, 8);
    must(rpc(ADMIN, `public.cancel_order('${keptOrder}', '${ADMIN}', '${key('cancel')}')`), 'cancel the rest of a part-delivered order');
    assert.equal(scalar(`SELECT string_agg(trim_scale(units_left) || '|' || trim_scale(prior_units) || '|' || trim_scale(prior_money), ',' ORDER BY draw_position)
      FROM public._booking_draw_tiers('${kept}');`), '12|8|80,20|0|0', 'the 8 delivered stay billed on the first line');
    assert.equal(drawAsPredicted(kept, 15, 'draw 15 after the cancel'), '12@10=120,3@25=75');
  });

  step('a spray job on the Maybe pass takes its gallons from the Maybe line: the Firm 10 still bill at the Firm price', () => {
    setToday(12);
    const q = bookPasses('jobpass', [['firm', [{ qty: 10, price: 10 }]], ['maybe', [{ qty: 10 }]]], `${TODAY} + 5`);
    jobOn(q, 'Corn program 2', 10);
    assert.equal(tiers(q), 'firm:10@10,maybe:0@12', 'the picker read: the Firm 10 are left, the Maybe line is used up by the job');
    assert.equal(JSON.parse(readLines(REP, q).rows).map((l) => `${l.level}:${l.units_left}`).join(), 'firm:10,maybe:0', 'the screen reads the same');
    assert.equal(drawAsPredicted(q, 10, 'the Firm 10'), '10@10=100', 'the real draw bills $100, not $120');
    // What does not fit the job's own pass comes off the front, as before: 14 on a Maybe pass of 10 takes 4 Firm.
    const spill = bookPasses('jobspill', [['firm', [{ qty: 10, price: 10 }]], ['maybe', [{ qty: 10 }]]], `${TODAY} + 5`);
    jobOn(spill, 'Corn program 2', 14);
    assert.equal(tiers(spill), 'firm:6@10,maybe:0@12');
    assert.equal(drawAsPredicted(spill, 6, 'the Firm 6 left'), '6@10=60');
    // Inside the job's pass its lines go in draw order (Firm, Maybe, Just quoting, then page order), after what orders billed.
    const two = bookPasses('jobtwo', [['maybe', [{ qty: 10 }, { qty: 10, price: 11 }]], ['firm', [{ qty: 10, price: 10 }]]], `${TODAY} + 5`);
    jobOn(two, 'Corn program', 13);
    assert.equal(tiers(two), 'firm:10@10,maybe:0@12,maybe:7@11');
    assert.equal(drawAsPredicted(two, 15, 'Firm 10 and 5 of the second Maybe line'), '10@10=100,5@11=55');
  });

  step('extra at the booked price takes the price of the line the draw finishes on, never a line already billed in full', () => {
    // The reviewer's case: Maybe above Firm on the page, the Firm 10 ordered in date, today's price equal to the Maybe line's.
    setToday(12);
    const q = bookPasses('extra', [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10, price: 10 }]]], `${TODAY} + 5`);
    assert.equal(lines(must(draw(q, 10), 'the Firm 10, in date').order_id), '10@10=100');
    expire(q);
    assert.equal(bookedExtraPrice(q), '12', 'the read names the Maybe line: the only one with units left');
    // $12 is today's price and the price last sent, so the order goes through; what matters is the extra's price.
    const o = must(draw(q, 500, key('over'), 'booked'), 'after expiry: the Maybe 10 and 490 extra at the booked price');
    assert.equal(lines(o.order_id), '10@12=120');
    assert.equal(extraLines(q), '490@12=5880', 'the 490 extra bill at $12, the line the draw finished on, never the Firm line\'s $10');
    // Had the Maybe line's price moved, the whole order (extra included) is refused: the check read that line.
    const movedQ = bookPasses('extramoved', [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10, price: 10 }]]], `${TODAY} + 5`);
    must(draw(movedQ, 10), 'the Firm 10, in date');
    expire(movedQ);
    setToday(10);
    const refusedExtra = draw(movedQ, 500, key('over'), 'booked');
    assert.equal(refusedExtra.ok, false, 'catalog back at $10, the Maybe line quoted $12: refused');
    assert.match(refusedExtra.out, /QUOTE_RESEND_REQUIRED: .* is now \$10 \(quoted \$12\)/);
    assert.equal(extraLines(movedQ), '', 'no extra order at any price');
    setToday(12);
    // In date, with the last page line also the last draw line, an over-draw at the booked price bills as before.
    const same = bookPasses('extrasame', [['firm', [{ qty: 10, price: 10 }]], ['maybe', [{ qty: 10 }]]], `${TODAY} + 5`);
    const booked = bookedExtraPrice(same);
    assert.equal(drawAsPredicted(same, 10, 'the Firm 10'), '10@10=100');
    assert.equal(lines(must(draw(same, 15, key('over'), 'booked'), 'the Maybe 10 and 5 extra').order_id), '10@12=120');
    assert.equal(`${extraLines(same)}|${booked}`, '5@12=60|12', 'the extra 5 bill at the last line\'s $12, as the read said');
    const one = book('extraone', 10, `${TODAY} + 5`);
    setToday(15);
    must(draw(one, 14, key('over'), 'booked'), 'one line: 10 and 4 extra');
    assert.equal(extraLines(one), '4@12=48', 'one line: its booked price, not today\'s $15');
    setToday(12);
    // With no line left there is no draw to hang extra on: nothing left on the ledger is BOOKING_OVERDRAWN, and a ledger
    // that says more is left than the lines do (seeded) stops at DRAW_ALLOCATION_MISMATCH. So the rule needs no fallback line.
    const none = bookPasses('extranone', [['firm', [{ qty: 10, price: 10 }]], ['maybe', [{ qty: 10 }]]], `${TODAY} + 5`);
    must(draw(none, 10), 'the Firm 10');
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO public.job_product_draws (job_id, quote_id, product_id, quantity_drawn) VALUES ('${randomUUID()}', '${none}', '${product}', 10); COMMIT;`);
    assert.equal(tiers(none), 'firm:0@10,maybe:0@12');
    const full = draw(none, 5, key('over'), 'booked');
    assert.equal(full.ok, false, 'nothing left: refused');
    assert.match(full.out, /BOOKING_OVERDRAWN/);
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.quote_product_draws SET quantity_drawn = 5 WHERE quote_id = '${none}' AND product_id = '${product}'; COMMIT;`);
    const odd = draw(none, 8, key('over'), 'booked');
    assert.equal(odd.ok, false, 'the ledger says 5 left, no line has any: refused');
    assert.match(odd.out, /DRAW_ALLOCATION_MISMATCH/);
    assert.equal(extraLines(none), '', 'no extra order was written');
  });

  step('after expiry the check reads the lines still to order: a fully billed line is not blamed, the line left is', () => {
    setToday(12);
    const ok = bookPasses('billed', [['firm', [{ qty: 10 }, { qty: 10, price: 15 }]]], `${TODAY} + 5`);
    const no = bookPasses('left', [['firm', [{ qty: 10 }, { qty: 10, price: 15 }]]], `${TODAY} + 5`);
    for (const q of [ok, no]) assert.equal(lines(must(draw(q, 10), 'first line before expiry').order_id), '10@12=120');
    expire(ok); expire(no);
    // The line left is $15 and today's price is $12: refused, naming that line's price.
    const refusedLeft = draw(no, 10);
    assert.equal(refusedLeft.ok, false, 'the line left differs from today\'s price');
    assert.match(refusedLeft.out, /QUOTE_RESEND_REQUIRED: This quote's prices ended .* is now \$12 \(quoted \$15\)/);
    // Today's price moves to the price of the line left: the billed $12 line no longer matters.
    setToday(15);
    const d = draw(ok, 10);
    assert.ok(d.ok, `the first line is billed in full at its old price; the line left equals today's price:\n${d.out}`);
    assert.equal(lines(d.json.order_id), '10@15=150');
  });

  step('get_booking_draw_lines: staff who may draw get the rows of _booking_draw_tiers; nobody else', () => {
    setToday(12);
    const q = bookPasses('read', [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10, price: 10 }, { qty: 3 }]]], `${TODAY} + 5`);
    must(draw(q, 10.5), 'a draw, so the rows carry history');
    const direct = scalar(`SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.draw_position), '[]'::jsonb)::text FROM public._booking_draw_tiers('${q}') t;`);
    const asRep = readLines(REP, q);
    assert.ok(asRep.ok, asRep.out);
    assert.equal(asRep.rows, direct, 'the same rows as _booking_draw_tiers');
    const rows = JSON.parse(asRep.rows);
    assert.deepEqual(Object.keys(rows[0]).sort(),
      ['draw_position', 'level', 'price', 'prior_money', 'prior_units', 'product_id', 'quote_item_id', 'units_left']);
    assert.deepEqual(rows.map((r) => [r.level, r.price, r.units_left, r.prior_units, r.prior_money, r.draw_position]),
      [['firm', 10, 0, 10, 100, 1], ['firm', 12, 2.5, 0.5, 6, 2], ['maybe', 12, 10, 0, 0, 3]]);
    assert.equal(readLines(ADMIN, q).rows, direct, 'an admin too');
    const anon = readLines(null, q);
    assert.equal(anon.ok, false, 'anon is refused');
    assert.match(anon.out, /permission denied for function get_booking_draw_lines/);
    const driver = readLines(DRIVER, q);
    assert.equal(driver.ok, false, 'a driver cannot draw, so cannot read');
    assert.match(driver.out, /INSUFFICIENT_ROLE/);
    assert.match(readLines(REP, randomUUID()).out, /Quote not found/);
    const priv = psql(`BEGIN; ${claims(REP)} SET LOCAL ROLE authenticated; SELECT count(*) FROM public._booking_draw_tiers('${q}'); COMMIT;`, { allowFailure: true });
    assert.match(`${priv.stdout}${priv.stderr}`, /permission denied for function _booking_draw_tiers/, 'the private function stays private');
  });

  step('a direct insert into orders by a signed-in rep gets the real refusal, not a permission error', () => {
    setToday(12);
    const q = book('direct', 10, `${TODAY} - 1`);
    const fresh = book('directok', 10, `${TODAY} + 5`);
    setToday(15);
    // The columns a signed-in user may still insert (20261022101000; status was taken away by 20261116100000).
    const insert = (quote, tag) => psql(`BEGIN; ${claims(REP)} SET LOCAL ROLE authenticated;
      INSERT INTO public.orders (order_number, quote_id, customer_id, order_date)
      VALUES ('DAE-${RUN}-${tag}', '${quote}', '${scalar(`SELECT customer_id FROM public.quotes WHERE id = '${quote}';`)}', ${TODAY});
      ROLLBACK;`, { allowFailure: true });
    const r = insert(q, 'direct');
    assert.notEqual(r.status, 0, 'refused');
    assert.match(`${r.stdout}${r.stderr}`, /QUOTE_RESEND_REQUIRED: This quote's prices ended .* is now \$15 \(quoted \$12\)/);
    const r2 = insert(fresh, 'directok');
    assert.doesNotMatch(`${r2.stdout}${r2.stderr}`, /permission denied for function|QUOTE_RESEND_REQUIRED/, 'a quote not yet expired: the check lets it through');
    assert.equal(r2.status, 0, `${r2.stdout}${r2.stderr}`);
  });

  step('an order row pointed at the quote by a later UPDATE gets the same refusal; an update that leaves its quote alone does not', () => {
    setToday(12);
    const q = book('relink', 20, `${TODAY} - 1`);
    const fresh = book('relinkok', 10, `${TODAY} + 5`);
    const drawn = must(draw(q, 5), 'an unchanged price still draws').order_id;
    setToday(15);
    const customer = scalar(`SELECT customer_id FROM public.quotes WHERE id = '${q}';`);
    // An admin may update an order's header (20261022101000). A row made with no quote, then pointed at one.
    const relink = (quote, tag) => psql(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated;
      INSERT INTO public.orders (order_number, customer_id, order_date) VALUES ('DAE-${RUN}-${tag}', '${customer}', ${TODAY});
      UPDATE public.orders SET quote_id = '${quote}' WHERE order_number = 'DAE-${RUN}-${tag}';
      SELECT 'LINKED|' || count(*) FROM public.orders WHERE order_number = 'DAE-${RUN}-${tag}' AND quote_id = '${quote}';
      ROLLBACK;`, { allowFailure: true });
    const r = relink(q, 'relink');
    assert.notEqual(r.status, 0, `pointing an order at the expired quote is refused:\n${r.stdout}`);
    assert.match(`${r.stdout}${r.stderr}`, /QUOTE_RESEND_REQUIRED: This quote's prices ended .* is now \$15 \(quoted \$12\)/);
    const ok = relink(fresh, 'relinkok');
    assert.match(ok.stdout, /LINKED\|1/, `a quote not yet expired: the update goes through\n${ok.stdout}${ok.stderr}`);
    // Updates that do not move the order to another quote: its notes, its own quote_id written back, taking it
    // off the quote, and a real status change (cancel), all on the expired quote whose price moved.
    const kept = psql(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated;
      UPDATE public.orders SET notes = 'DAE note' WHERE id = '${drawn}';
      UPDATE public.orders SET quote_id = quote_id, notes = 'DAE note 2' WHERE id = '${drawn}';
      SELECT 'KEPT|' || count(*) FROM public.orders WHERE id = '${drawn}' AND quote_id = '${q}' AND notes = 'DAE note 2';
      UPDATE public.orders SET quote_id = NULL WHERE id = '${drawn}';
      SELECT 'OFF|' || count(*) FROM public.orders WHERE id = '${drawn}' AND quote_id IS NULL;
      ROLLBACK;`, { allowFailure: true });
    assert.equal(kept.status, 0, `${kept.stdout}${kept.stderr}`);
    assert.match(kept.stdout, /KEPT\|1/);
    assert.match(kept.stdout, /OFF\|1/);
    must(rpc(ADMIN, `public.cancel_order('${drawn}', '${ADMIN}', '${key('cancel')}')`), 'cancel an order of the expired quote');
    assert.equal(scalar(`SELECT status || '|' || (quote_id = '${q}') FROM public.orders WHERE id = '${drawn}';`), 'cancelled|true');
  });

  step('F11: a drawn order and its over-draw order carry the booking\'s rep and commission split', () => {
    setToday(12);
    const q = book('rep', 10, `${TODAY} + 5`);
    must(draw(q, 14, key('over'), 'today'), 'draw 14 of 10');
    assert.equal(scalar(`SELECT count(*) || '|' || count(*) FILTER (WHERE o.salesman_id = '${REP}' AND o.commission_split = q.commission_split)
      FROM public.orders o JOIN public.quotes q ON q.id = '${q}' WHERE o.customer_id = q.customer_id;`), '2|2');
  });

  step('F9: the booking stays open while a Maybe line is left, and closes when that is ordered too', () => {
    setToday(12);
    const q = bookPasses('maybeleft', [['firm', [{ qty: 10 }]], ['maybe', [{ qty: 10 }]]], `${TODAY} + 5`);
    const status = () => scalar(`SELECT status FROM public.quotes WHERE id = '${q}';`);
    must(draw(q, 10), 'every Firm line');
    assert.equal(`${status()}|${tiers(q)}`, 'sent|firm:0@12,maybe:10@12', 'all Firm ordered, Maybe left: still open');
    must(draw(q, 10), 'the Maybe line');
    assert.equal(status(), 'accepted', 'everything ordered: closed');
  });
  setToday(12);

  // ---- ROUND 4 (Sol r3).
  /** A signed-in rep's own insert of an order row for the quote, rolled back: psql's result. */
  // `uid` null: no login at all (a server job, this prover), as postgres.
  const directInsert = (quote, tag, uid = REP) => psql(`BEGIN; ${uid ? `${claims(uid)} SET LOCAL ROLE authenticated;` : ''}
    INSERT INTO public.orders (order_number, quote_id, customer_id, order_date)
    VALUES ('DAE-${RUN}-${tag}', '${quote}', '${scalar(`SELECT customer_id FROM public.quotes WHERE id = '${quote}';`)}', ${TODAY});
    ROLLBACK;`, { allowFailure: true });

  step('MED 5: extra quantity at today\'s price is billed at the price the rep saw, or refused when the catalog moved since', () => {
    setToday(12);
    const q = book('seen', 10, `${TODAY} + 5`);
    const seen = (price) => ({ choice: 'today', price });
    setToday(15);
    const k = key('seen');
    const refused = draw(q, 30, k, seen('12.00'));
    assert.equal(refused.ok, false, `the rep saw $12 and today's price is $15: refused\n${refused.out}`);
    assert.match(refused.out, /DRAW_EXTRA_PRICE_CHANGED: Today's price for \[DAE [^\]]+\] Product changed to \$15\.00 since you opened this\. Review and create the order again\./);
    assert.equal(customerOrders(q), '0', 'neither the booked order nor the separate order is written');
    // The screen reads the prices again and the rep confirms $15 (the refused send left no receipt under the key).
    const made = must(draw(q, 30, k, seen('15')), 'the rep saw $15');
    assert.equal(lines(made.order_id), '10@12=120', 'the 10 left on the booking at the booked price');
    assert.equal(extraLines(q), '20@15=300', 'the 20 extra at the $15 the rep saw');
    // A replay of the key returns the stored order, whatever the catalog says now.
    setToday(18);
    assert.equal(must(draw(q, 30, k, seen('15')), 'replay of the same request').order_id, made.order_id);
    assert.equal(customerOrders(q), '2', 'a replay writes nothing');
    // The price seen is part of the request: the same key with another price is another request, and is refused.
    const other = draw(q, 30, k, seen('18'));
    assert.equal(other.ok, false, 'the same key with another price seen is not a replay');
    assert.match(other.out, /IDEMPOTENCY/);
    assert.equal(customerOrders(q), '2');
    // An older screen's plain 'today' bills today's price, as before.
    const old = book('seenold', 10, `${TODAY} + 5`);
    must(draw(old, 14, key('over'), 'today'), 'plain today');
    assert.equal(extraLines(old), '4@18=72', 'plain today: today\'s price at commit, as before');
    // With nothing over the booking the price seen is not looked at.
    const within = book('seenwithin', 10, `${TODAY} + 5`);
    assert.equal(lines(must(draw(within, 4, key('in'), seen('1')), 'a draw within what is left').order_id), '4@18=72');
    const bad = book('seenbad', 10, `${TODAY} + 5`);
    for (const value of [{ choice: 'booked', price: '12' }, { choice: 'today' }, { choice: 'today', price: 'abc' },
      { choice: 'today', price: 'NaN' }, { choice: 'today', price: '-1' }, { choice: 'today', price: 'Infinity' }]) {
      const r = draw(bad, 14, key('bad'), value);
      assert.equal(r.ok, false, `${JSON.stringify(value)} is refused`);
      assert.match(r.out, /DRAW_EXTRA_PRICE_INVALID/, JSON.stringify(value));
    }
    assert.equal(customerOrders(bad), '0');
    setToday(12);
  });

  step('MED 10: an accepted quote is not checked: a legacy accepted quote with no order converts after expiry though its price moved; a sent one is still refused', () => {
    setToday(12);
    const legacy = book('accepted', 10, `${TODAY} - 1`);
    const sent = book('acceptedsent', 10, `${TODAY} - 1`);
    // Accepted with no order, as rows from before 20261029090000 are: seeded past the guards that now forbid it.
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.quotes SET status = 'accepted' WHERE id = '${legacy}'; COMMIT;`);
    setToday(15);
    const made = convert(legacy);
    assert.ok(made.ok, `the grower accepted $12: the accepted quote converts\n${made.out}`);
    assert.equal(lines(made.json.order_id), '10@12=120', 'at the accepted price');
    // Convert accepts a sent quote before it inserts the order: the check stops it at that step.
    const refused = convert(sent);
    assert.equal(refused.ok, false, 'a sent quote past its expiry with a moved price is still refused');
    assert.match(refused.out, /QUOTE_RESEND_REQUIRED: This quote's prices ended .* is now \$15 \(quoted \$12\)\. Choose "Use today's prices", save and send the quote again, then try again\./);
    assert.equal(`${customerOrders(sent)}|${scalar(`SELECT status FROM public.quotes WHERE id = '${sent}';`)}`, '0|sent', 'no order, still sent');
    // A row inserted for the accepted quote is not checked either, as before this change.
    const r = directInsert(legacy, 'acceptedrow');
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    setToday(12);
  });

  step('MED 14: a last sent version with no line ids that cannot tell its lines apart is not a match', () => {
    setToday(10);
    // Sent on two passes at $10 and $12 by a version with no line ids; only the $12 pass remains, saved at $10.
    const q = bookPasses('ambig', [['firm', [{ qty: 10, price: 10 }]], ['firm', [{ qty: 10, price: 12 }]]], `${TODAY} - 1`);
    const stripIds = (quote) => psql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.quote_versions v SET snapshot_data = jsonb_set(v.snapshot_data, '{sections}',
        (SELECT jsonb_agg(jsonb_set(sec, '{items}', (SELECT jsonb_agg(i - 'quote_item_id') FROM jsonb_array_elements(sec->'items') i)))
           FROM jsonb_array_elements(v.snapshot_data->'sections') sec))
       WHERE v.quote_id = '${quote}'; COMMIT;`);
    stripIds(q);
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM public.quote_items WHERE quote_id = '${q}' AND price_per_unit = 10;
      UPDATE public.quote_items SET price_per_unit = 10, price_override = 10, total_price = 10 * total_units_needed WHERE quote_id = '${q}';
      COMMIT;`);
    assert.equal(scalar(`SELECT count(*) || '|' || trim_scale(max(price_per_unit)) FROM public.quote_items WHERE quote_id = '${q}';`), '1|10');
    const r = directInsert(q, 'ambig');
    assert.notEqual(r.status, 0, `the snapshot names the product at $10 and at $12 and cannot say which line this is: refused\n${r.stdout}`);
    assert.match(`${r.stdout}${r.stderr}`, /QUOTE_RESEND_REQUIRED: This quote's prices ended .* and the version last sent cannot tell its lines apart, so their prices cannot be checked\. Send the quote again, then try again\./);
    // One product on one line, sent by a version with no line ids, at the same price: still a match.
    const plain = book('legacyplain', 10, `${TODAY} - 1`);
    stripIds(plain);
    const ok = directInsert(plain, 'legacyplain');
    assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
    // Sent again, the new version records line ids and the order goes through.
    must(send(q), 'send the quote again');
    psql(`UPDATE public.quotes SET expires_at = ${TODAY} - 1 WHERE id = '${q}';`);
    const after = directInsert(q, 'ambigsent');
    assert.equal(after.status, 0, `${after.stdout}${after.stderr}`);
    setToday(12);
  });

  step('MED 8: a picked expiry date that has passed is named in each refusal, with where to change it; a later date, then update and send, clears it', () => {
    setToday(12);
    const q = book('picked', 10, `${TODAY} + 5`);
    assert.equal(lines(must(draw(q, 4), 'part-drawn in date').order_id), '4@12=48');
    psql(`UPDATE public.quotes SET chosen_expiry_date = ${TODAY} - 1, expires_at = ${TODAY} - 1 WHERE id = '${q}';`);
    setToday(9);
    const pick = String.raw`The expiry date picked for this quote \([A-Z][a-z]{2} \d\d, \d{4}\) has passed: under "Expires", pick a later date or the season end before sending it\.`;
    const d = draw(q, 2);
    assert.equal(d.ok, false);
    assert.match(d.out, new RegExp(String.raw`QUOTE_RESEND_REQUIRED: .* is now \$9 \(quoted \$12\)\. ${pick} Choose "Use today's prices", save and send the quote again, then try again\.`));
    assert.match(send(q).out, new RegExp(String.raw`QUOTE_UPDATE_PRICES_REQUIRED: .* is now \$9 \(quoted \$12\)\. ${pick} Choose "Use today's prices", save, then send the quote\.`));
    // "Use today's prices" and Save: saved, not sent, and the refusal still names the date.
    saveLines(q, { use_todays_price: true });
    assert.match(draw(q, 2).out, new RegExp(String.raw`price was changed after it was last sent\. ${pick} Send the quote again, then try again\.`));
    // The send itself refuses the passed date (the rule of 20261029100000, unchanged).
    const early = send(q);
    assert.equal(early.ok, false, 'the send refuses a picked date that has passed');
    assert.match(early.out, /QUOTE_EXPIRY_IN_PAST/);
    // A later date picked under "Expires" and saved: the send goes through and the booking draws at the new price.
    psql(`UPDATE public.quotes SET chosen_expiry_date = ${TODAY} + 30 WHERE id = '${q}';`);
    must(send(q), 'send with a later picked date');
    assert.equal(drawAsPredicted(q, 2, 'draw after the re-send'), '2@9=18');
    // A quote with no picked date gets no such sentence.
    const season = book('pickednone', 10, `${TODAY} - 1`);
    setToday(15);
    assert.doesNotMatch(draw(season, 2).out, /expiry date picked/);
    setToday(12);
  });

  step('MED 3: a line left with a finer quantity than a draw can take: the read keeps the exact figures and a draw bills what they predict', () => {
    setToday(100);
    const q = book('fine', 1, `${TODAY} + 5`);
    const first = must(draw(q, 0.5), 'draw 0.50').order_id;
    deliverAndPost(q, first, 0.125);
    must(rpc(ADMIN, `public.cancel_order('${first}', '${ADMIN}', '${key('cancel')}')`), 'cancel the undelivered rest');
    // These figures are the rows src/lib/bookingDrawPicker.test.ts builds its picker from ("Sol r3 MED 3").
    assert.deepEqual(JSON.parse(readLines(REP, q).rows).map((l) => [l.units_left, l.prior_units, l.prior_money]), [[0.875, 0.125, 12.5]],
      'the screen is sent 0.875 left and 0.125 billed for $12.50, not 0.88 and 0.13');
    const over = draw(q, 0.88);
    assert.equal(over.ok, false, '0.88 is more than the 0.875 left');
    assert.match(over.out, /BOOKING_OVERDRAWN/);
    assert.equal(drawAsPredicted(q, 0.1, 'draw 0.10'), '0.1@100=10', 'ROUND(100 * 0.225, 2) - 12.50 = $10.00, not $10.50');
    assert.equal(drawAsPredicted(q, 0.77, 'the largest two-decimal quantity within the 0.775 left'), '0.77@100=77');
    setToday(12);
  });

  step('Sol r4 MED 1: the refusal carries the product, prices and dates only for a login that may read the quote', () => {
    setToday(12);
    const q = book('private', 10, `${TODAY} - 1`);
    setToday(15);
    const full = /QUOTE_RESEND_REQUIRED: This quote's prices ended [A-Z][a-z]{2} \d{2}, \d{4} and \[DAE [^\]]+\] Product is now \$15 \(quoted \$12\)\. Choose "Use today's prices", save and send the quote again, then try again\./;
    // Everything the database said from the error on (its CONTEXT lines too).
    const said = (r) => `${r.stdout}${r.stderr}`.slice(`${r.stdout}${r.stderr}`.indexOf('ERROR')).trim();
    const plain = /^ERROR:\s+QUOTE_RESEND_REQUIRED: This quote has expired and its prices must be re-sent\. Ask the office\.(\nCONTEXT:\s+PL\/pgSQL function [a-z_]+\(\) line \d+ at RAISE)?$/;
    // Field logins cannot read quotes or their lines (quotes_select, qitems_select: an active admin or sales rep).
    for (const [who, uid] of [['an applicator', APPLICATOR], ['a driver', DRIVER]]) {
      const r = directInsert(q, `private-${who.slice(-3)}`, uid);
      assert.notEqual(r.status, 0, `${who}'s insert is still refused\n${r.stdout}${r.stderr}`);
      assert.match(said(r), plain, `${who} is shown the code and one sentence: no price, product or date`);
    }
    for (const [who, uid] of [['an admin', ADMIN], ['the rep whose quote it is', REP], ['no login (a server job)', null]]) {
      const r = directInsert(q, `private-${who.slice(-3)}`, uid);
      assert.notEqual(r.status, 0, who);
      assert.match(`${r.stdout}${r.stderr}`, full, `${who} gets the whole message`);
    }
    // A price saved after the last send: the same, with the other sentence.
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.quote_items SET price_per_unit = 15, price_override = 15, total_price = 15 * total_units_needed WHERE quote_id = '${q}'; COMMIT;`);
    const hidden = directInsert(q, 'private-unsent', APPLICATOR);
    assert.match(said(hidden), plain);
    const shown = directInsert(q, 'private-unsent-rep', REP);
    assert.match(`${shown.stdout}${shown.stderr}`, /QUOTE_RESEND_REQUIRED: This quote's prices ended .* and \[DAE [^\]]+\] Product's price was changed after it was last sent\. Send the quote again, then try again\./);
    assert.equal(customerOrders(q), '0', 'no order from any of them');
    setToday(12);
  });

  // ---- ROUND 6 (pre-staging security review).
  await stepAsync('H1: a direct order insert started during a quote save waits for it and is checked against the saved price', async () => {
    // H1: session 1 is a quote save in progress (it holds the quote FOR UPDATE, as save_quote does first, and
    // changes the line's price); session 2's direct order insert starts while it is open. The insert waits for
    // the save and is then checked against the saved price.
    setToday(12);
    const q = book('h1', 10, `${TODAY} - 1`);
    // One -c string, no stdin: this process is blocked in session 2 while session 1 runs.
    const s1 = spawn('docker', ['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c',
      `BEGIN;
      SELECT 1 FROM public.quotes WHERE id = '${q}' FOR UPDATE;
      SET LOCAL session_replication_role = replica;
      UPDATE public.quote_items SET price_per_unit = 15, price_override = 15, total_price = 15 * total_units_needed WHERE quote_id = '${q}';
      SELECT pg_sleep(4) /* dae-h1-hold */;
      COMMIT;`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let s1out = '';
    s1.stdout.on('data', (d) => { s1out += d; });
    s1.stderr.on('data', (d) => { s1out += d; });
    const s1done = new Promise((resolve) => s1.on('close', resolve));
    const held = () => scalar(`SELECT count(*) FROM pg_stat_activity
      WHERE query LIKE '%dae-h1-hold%' AND state = 'active' AND pid <> pg_backend_pid();`) === '1';
    for (let i = 0; i < 100 && !held(); i += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    assert.ok(held(), `session 1 holds the quote\n${s1out}`);
    const started = Date.now();
    const r = directInsert(q, 'h1', REP);
    const waited = Date.now() - started;
    assert.equal(await s1done, 0, `session 1's save committed\n${s1out}`);
    assert.ok(waited >= 1000, `session 2 waited for session 1 (${waited} ms)`);
    assert.notEqual(r.status, 0, `the insert that waited is checked against the saved price\n${r.stdout}${r.stderr}`);
    assert.match(`${r.stdout}${r.stderr}`, /QUOTE_RESEND_REQUIRED: This quote's prices ended .* \[DAE [^\]]+\] Product is now \$12 \(quoted \$15\)\./);
    assert.equal(customerOrders(q), '0', 'no order');
  });
  step('H2: the version writer called as service_role for a signed-in rep meets the send check', () => {
    setToday(12);
    const q = book('h2', 10, `${TODAY} - 1`);
    const write = () => psql(`BEGIN; ${claims(REP)} SET LOCAL ROLE service_role;
      SELECT public._create_quote_version_owner_impl('${q}', '${REP}', 'presented', NULL);
      ROLLBACK;`, { allowFailure: true });
    const ok = write();
    assert.equal(ok.status, 0, `prices unmoved: the writer records a version\n${ok.stdout}${ok.stderr}`);
    setToday(15);
    const r = write();
    assert.notEqual(r.status, 0, `a moved catalog price is refused at the write\n${r.stdout}${r.stderr}`);
    assert.match(`${r.stdout}${r.stderr}`,
      /QUOTE_UPDATE_PRICES_REQUIRED: This quote's prices ended .* \[DAE [^\]]+\] Product is now \$15 \(quoted \$12\)\. Choose "Use today's prices", save, then send the quote\./);
    assert.equal(scalar(`SELECT count(*) FROM public.quote_versions WHERE quote_id = '${q}';`), '1', 'only the first send is recorded');
    setToday(12);
  });

  // ---- ROUND 7 (second pre-staging security review).
  step('D: a save that changes the tier as it accepts an expired quote is judged at the new tier; plain accepts pass', () => {
    setToday(12);
    const tier2 = (price) => psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
      UPDATE public.products SET tier2_price = ${price} WHERE id = '${product}';
      ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing; COMMIT;`);
    tier2(10);
    // An order is linked already (the accepted-needs-an-order rule; not a booking draw, so the fully-drawn rule
    // does not apply and all 10 are still to order), then the date passes.
    const q = book('d-tier', 10, `${TODAY} + 30`);
    psql(`INSERT INTO public.orders (order_number, quote_id, customer_id, order_date)
      SELECT 'DAE-${RUN}-d-linked', id, customer_id, ${TODAY} FROM public.quotes WHERE id = '${q}';`);
    expire(q);
    // save_quote writes tier and status in its one UPDATE of the quote (its lines are written before it): the same here.
    const accept = (set) => psql(`BEGIN; ${claims(ADMIN)}
      UPDATE public.quotes SET ${set}, status = 'accepted' WHERE id = '${q}'; ROLLBACK;`, { allowFailure: true });
    const moved = accept('tier = 2');
    assert.notEqual(moved.status, 0, `tier 2 is $10, the line is $12: refused\n${moved.stdout}${moved.stderr}`);
    assert.match(`${moved.stdout}${moved.stderr}`, /QUOTE_RESEND_REQUIRED: This quote's prices ended .* \[DAE [^\]]+\] Product is now \$10 \(quoted \$12\)\./);
    const same = accept('tier = 1');
    assert.equal(same.status, 0, `the same tier, the price unmoved: the legacy accepted save with a linked order passes\n${same.stdout}${same.stderr}`);
    const c = book('d-convert', 10, `${TODAY} - 1`);
    must(convert(c), 'Convert of an expired quote whose price did not move');
    tier2('NULL');
  });

  step('E: the service key reads quote_versions but no longer writes them; send, restore, rollover and quote delete work', () => {
    setToday(12);
    const q = book('e-key', 10, `${TODAY} + 30`);
    const asKey = (sql) => psql(`BEGIN; SET LOCAL ROLE service_role; ${sql}; ROLLBACK;`, { allowFailure: true });
    for (const [what, sql] of [
      ['UPDATE of a snapshot', `UPDATE public.quote_versions SET snapshot_data = '{}'::jsonb WHERE quote_id = '${q}'`],
      ['DELETE of the last version', `DELETE FROM public.quote_versions WHERE quote_id = '${q}'`],
      ['raw INSERT', `INSERT INTO public.quote_versions (quote_id, version_number, snapshot_data) VALUES ('${q}', 99, '{}'::jsonb)`],
    ]) {
      const r = asKey(sql);
      assert.notEqual(r.status, 0, `${what} as service_role is refused\n${r.stdout}${r.stderr}`);
      assert.match(`${r.stdout}${r.stderr}`, /permission denied for table quote_versions/, what);
    }
    assert.equal(asKey(`SELECT count(*) FROM public.quote_versions WHERE quote_id = '${q}'`).status, 0, 'the service key still reads versions');
    // The send marks its version trusted; restore and rollover read it.
    assert.equal(scalar(`SELECT count(*) FROM public.quote_versions WHERE quote_id = '${q}' AND restore_trusted_at IS NOT NULL;`), '1', 'the send marks its version trusted');
    const v = scalar(`SELECT id FROM public.quote_versions WHERE quote_id = '${q}' ORDER BY version_number DESC LIMIT 1;`);
    must(rpc(ADMIN, `public.restore_quote_version('${q}', '${v}', '${ADMIN}', '${key('restore')}', (SELECT row_version FROM public.quotes WHERE id = '${q}'), NULL)`), 'restore');
    must(rpc(REP, `public.rollover_quote_to_season('${q}', 2028, '${REP}', '${key('roll')}')`), 'rollover');
    // Quote delete: the app's soft delete, and a hard delete whose cascade removes the versions.
    const soft = psql(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated;
      UPDATE public.quotes SET deleted_at = now() WHERE id = '${q}'; COMMIT;`, { allowFailure: true });
    assert.equal(soft.status, 0, `the app's soft delete\n${soft.stdout}${soft.stderr}`);
    const gone = book('e-gone', 10, `${TODAY} + 30`);
    const hard = asKey(`DELETE FROM public.quotes WHERE id = '${gone}'`);
    assert.equal(hard.status, 0, `a quote with versions can still be deleted; its versions go with it\n${hard.stdout}${hard.stderr}`);
  });

  // ---- ROLLBACK.
  {
    docker(['cp', REVERSE, `${NAME}:/tmp/dae-reverse.sql`]);
    // Sol r3 MED 13: the rollback refuses when a body or a trigger it would drop is not the one this migration made.
    // Each change is made and the script run in one transaction that is never committed.
    for (const [what, change] of [
      ['the trigger function was changed in place', `CREATE OR REPLACE FUNCTION public._orders_refuse_expired_quote_moved_price() RETURNS trigger
         LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $x$ BEGIN RETURN NEW; END; $x$;`],
      ['the price check was changed in place', `CREATE OR REPLACE FUNCTION public._expired_quote_moved_price(p_quote_id uuid, p_as_sent boolean DEFAULT false, p_quote public.quotes DEFAULT NULL) RETURNS text
         LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $x$ BEGIN RETURN NULL; END; $x$;`],
      ['the order trigger was replaced', `DROP TRIGGER trg_orders_refuse_expired_quote_moved_price ON public.orders;
         CREATE TRIGGER trg_orders_refuse_expired_quote_moved_price BEFORE INSERT ON public.orders
           FOR EACH ROW EXECUTE FUNCTION public._orders_refuse_expired_quote_moved_price();`],
      ['the quote trigger is switched off', 'ALTER TABLE public.quotes DISABLE TRIGGER trg_quotes_refuse_accept_expired_moved_price;'],
    ]) {
      const t = psql(`BEGIN;\n${change}\n\\i /tmp/dae-reverse.sql\nSELECT 'REVERSE_RAN';\nROLLBACK;`, { allowFailure: true });
      assert.notEqual(t.status, 0, `${what}: the rollback must refuse\n${t.stdout}`);
      assert.match(`${t.stdout}${t.stderr}`, /BOOKING_DRAW_AFTER_EXPIRY_REVERSE: the bodies or triggers are not the ones this rollback undoes/, what);
    }
    const r2 = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/dae-reverse.sql'],
      { allowFailure: true });
    assert.equal(r2.status, 0, `${r2.stdout}\n${r2.stderr}`);
    const r3 = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '/tmp/dae-reverse.sql'],
      { allowFailure: true });
    assert.notEqual(r3.status, 0, 'a rollback with nothing to undo is refused');
    assert.match(`${r3.stdout}${r3.stderr}`, /BOOKING_DRAW_AFTER_EXPIRY_REVERSE/);
  }
  const back = book('back', 40, `${TODAY} - 1`);
  setToday(18);
  assert.equal(lines(must(draw(back, 10), 'after rollback, price moved').order_id), '10@12=120', 'rolled back: quoted price, no refusal');
  must(send(back), 'rolled back: a re-send at the old prices goes through');
  assert.equal(to_regproc(), '', 'the price check, its trigger function, _booking_draw_tiers and get_booking_draw_lines are gone');
  assert.equal(scalar(`SELECT has_table_privilege('service_role', 'public.quote_versions', 'INSERT')
    AND has_table_privilege('service_role', 'public.quote_versions', 'UPDATE') AND has_table_privilege('service_role', 'public.quote_versions', 'DELETE')
    AND has_table_privilege('service_role', 'public.quote_versions', 'TRUNCATE');`), 't', 'rolled back: the service key writes quote_versions again');
  assert.equal(scalar(`SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_orders_refuse_expired_quote_moved_price', 'trg_quotes_refuse_accept_expired_moved_price');`),
    '0', 'both triggers are gone');
  const back2 = bookPasses('back2', [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10, price: 10 }]]], `${TODAY} + 5`);
  assert.equal(lines(must(draw(back2, 10), 'after rollback, Maybe above Firm').order_id), '10@18=180', 'rolled back: page order again');
  setToday(12);
  console.log('[dae] rollback removes both refusals, the check and the two new functions, and restores page order; a second rollback is refused');
  assert.deepEqual(failures, [], 'round-3 cases failed');
  console.log('BOOKING_DRAW_AFTER_EXPIRY_PROOF_PASS');
} finally {
  if (REUSE) console.log(`[dae] left ${NAME} running (UNDO_PATHS_REUSE=1)`);
  else removeContainer();
}
