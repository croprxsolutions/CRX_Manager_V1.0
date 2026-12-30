// T1.2 | Mason 2026-10-14: after a quote's expiry date, a moved catalog price must be updated and re-sent before
// any order is made from the quote, and the quote cannot be re-sent at the old prices.
// Round 3: one per-line answer (_booking_draw_tiers) for the draw, that check and the screen; Firm lines are billed first.
// Round 3b: extra at the booked price takes the price of the line the draw finishes on; a spray job's gallons come
// off its own pass first; each refusal names its own fix.
// Round 4 (Sol r3): extra at today's price is billed at the price the rep saw or refused; an accepted quote is not
// checked (Convert is checked where it accepts the quote); a last sent version that cannot tell its lines apart is
// not a match; a passed picked expiry date is named in each refusal; the rollback pins what it drops.
// Round 6 (pre-staging security review): the order check waits for a quote save in progress; the send check also
// holds where a version is inserted.
// Round 7 (second pre-staging review): the accept check judges the quote as it will be saved. Round 8: grants on
// quote_versions are unchanged (registered invariant quote-versions-rpc-owned); a raw service_role INSERT meets the send check.
// Round 9: after expiry a version is stored only when it carries the prices saved on the quote.
// Round 10 (Mason, 2026-12-25): after expiry a line on a pass that was Firm, or had a live spray job, by the expiry
// date keeps the price it was last sent at, with no re-send; the check is made for each line an order takes. The older
// cases book and set the level today with an expiry of yesterday, so their Firm lines were NOT Firm by the expiry date.
// Round 13 (pre-staging review): an order's booking mark, quote and customer are set when it is made, like the id of an order or quote;
// the kept price is for the order's own customer.
// Round 14 (pre-staging review): only Create order marks an order as a booking order; a Firm line booked at zero keeps no booking open.
// Round 15 (Mason, 2026-12-29): the kept price is for the quantity last sent; a line raised above it is set back first.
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
/** The column grants that rounds 13 and 14 take back and are still there. */
const headerGrants = () => scalar(`SELECT string_agg(CASE privilege_type WHEN 'INSERT' THEN 'insert ' ELSE '' END || table_name || '.' || column_name, ',' ORDER BY privilege_type DESC, table_name, column_name)
  FROM information_schema.column_privileges WHERE table_schema = 'public' AND grantee = 'authenticated'
   AND (privilege_type = 'UPDATE' AND ((table_name = 'orders' AND column_name IN ('id', 'booking_draw', 'quote_id', 'customer_id')) OR (table_name = 'quotes' AND column_name = 'id'))
     OR privilege_type = 'INSERT' AND table_name = 'orders' AND column_name = 'booking_draw');`);
const to_regproc = () => scalar(`SELECT concat_ws(',', to_regprocedure('public._expired_quote_moved_price(uuid,boolean,public.quotes,jsonb,uuid)'),
  to_regprocedure('public._expired_quote_moved_price(uuid)'), to_regprocedure('public._booking_draw_tiers(uuid)'),
  to_regprocedure('public.get_booking_draw_lines(uuid)'), to_regprocedure('public._orders_refuse_expired_quote_moved_price()'),
  to_regprocedure('public._quote_lines_keeping_price(uuid,date)'), to_regprocedure('public._expired_quote_raised_line(uuid,text,public.quotes,uuid)'),
  to_regprocedure('public._jobs_refuse_expired_quote_price()'));`);
/** Every order of the quote's customer, the separate over-draw order (no quote_id) included. */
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
/** Deliver `qty` of an order's line, which drafts its invoice (one per payer on a shared order). Returns the delivery. */
function deliver(q, order, qty) {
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
  return d;
}
/** The same, with its one invoice posted, so the order can be cancelled keeping what it delivered. */
function deliverAndPost(q, order, qty) {
  const d = deliver(q, order, qty);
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
/** The builder's own save of a sent quote as it stands, with `extra` set on every line, or on one pass's lines (a price change is not a send). `add`: new lines at the end of that pass; `passes`: new passes. */
function saveLines(q, extra, pass, add = [], passes = []) {
  const b = JSON.parse(scalar(`SELECT jsonb_build_object(
      'quote', jsonb_build_object('quote_number', quote_number, 'status', 'revised', 'tier', tier, 'commission_split', commission_split,
        'customer_id', customer_id, 'is_planned', is_planned, 'valid_days', valid_days, 'row_version_expected', row_version, 'section_ids_v1', true),
      'sections', (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'section_name', s.section_name, 'sort_order', s.sort_order,
          'needed_by_date', s.needed_by_date, 'confidence', s.confidence,
          'items', (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'product_id', i.product_id, 'sort_order', i.sort_order,
              'calc_mode', i.calc_mode, 'total_units_needed', i.total_units_needed, 'unit_size', i.unit_size) || ${pass ? `CASE WHEN s.section_name = '${pass}' THEN ${lit(extra)} ELSE jsonb_build_object('price_override', i.price_override) END` : lit(extra)} ORDER BY i.sort_order)${add.length ? ` || CASE WHEN s.section_name = '${pass}' THEN ${lit(add)} ELSE '[]'::jsonb END` : ''}
            FROM public.quote_items i WHERE i.section_id = s.id))) FROM public.quote_sections s WHERE s.quote_id = q.id))
    FROM public.quotes q WHERE q.id = '${q}';`));
  must(rpc(REP, `public.save_quote('${q}', ${lit(b.quote)}, ${lit([...b.sections, ...passes])}, '${REP}', '${key('save')}')`), 'save the lines');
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
    const direct = scalar(`SELECT COALESCE(jsonb_agg(to_jsonb(t) || jsonb_build_object('keeps_price', false) ORDER BY t.draw_position), '[]'::jsonb)::text
      FROM public._booking_draw_tiers('${q}') t;`);
    const asRep = readLines(REP, q);
    assert.ok(asRep.ok, asRep.out);
    assert.equal(asRep.rows, direct, 'the same rows as _booking_draw_tiers');
    const rows = JSON.parse(asRep.rows);
    assert.deepEqual(Object.keys(rows[0]).sort(),
      ['draw_position', 'keeps_price', 'level', 'price', 'prior_money', 'prior_units', 'product_id', 'quote_item_id', 'units_left']);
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
    // Round 13: an order's quote is set when it is made (proven there), so this is the table owner's update.
    const relink = (quote, tag) => psql(`BEGIN; ${claims(ADMIN)}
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
    const kept = psql(`BEGIN; ${claims(ADMIN)}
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
      WHERE query LIKE '%dae-h1-hold%' AND wait_event = 'PgSleep' AND pid <> pg_backend_pid();`) === '1';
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

  step('SCOPE: grants on quote_versions unchanged (registered invariant quote-versions-rpc-owned); a raw service_role INSERT meets the send check', () => {
    const has = (role, priv) => scalar(`SELECT has_table_privilege('${role}', 'public.quote_versions', '${priv}');`);
    for (const priv of ['INSERT', 'UPDATE', 'DELETE']) {
      assert.equal(has('service_role', priv), 't', `service_role keeps ${priv}`);
      for (const role of ['anon', 'authenticated']) assert.equal(has(role, priv), 'f', `${role} holds no ${priv}`);
    }
    // A valid row: every NOT NULL column set (sent_by, sent_at, snapshot_data a copy of the version last sent).
    const raw = (q) => psql(`BEGIN; SET LOCAL ROLE service_role;
      INSERT INTO public.quote_versions (quote_id, version_number, sent_by, sent_at, sent_method, snapshot_data)
        SELECT quote_id, 99, '${REP}', now(), 'email', snapshot_data FROM public.quote_versions
         WHERE quote_id = '${q}' ORDER BY version_number DESC LIMIT 1;
      SELECT 'RAW_ROWS=' || count(*) FROM public.quote_versions WHERE quote_id = '${q}';
      ROLLBACK;`, { allowFailure: true });
    setToday(12);
    // Controls: the same raw insert on quotes the rule does not cover goes in.
    for (const [what, q] of [['in date', book('scope-in-date', 10, `${TODAY} + 30`)],
                             ['expired, no moved price', book('scope-unmoved', 10, `${TODAY} - 1`)]]) {
      const ok = raw(q);
      assert.equal(ok.status, 0, `${what}: the raw service_role INSERT goes in\n${ok.stdout}${ok.stderr}`);
      assert.match(ok.stdout, /RAW_ROWS=2/, what);
    }
    const q = book('scope-raw', 10, `${TODAY} - 1`);
    setToday(15);
    const r = raw(q);
    assert.notEqual(r.status, 0, `a raw service_role INSERT on an expired, price-moved quote is refused\n${r.stdout}${r.stderr}`);
    assert.match(`${r.stdout}${r.stderr}`, /QUOTE_UPDATE_PRICES_REQUIRED: This quote's prices ended .* Product is now \$15 \(quoted \$12\)\./);
    assert.equal(scalar(`SELECT count(*) FROM public.quote_versions WHERE quote_id = '${q}';`), '1', 'only the first send is recorded');
    setToday(12);
  });

  // ---- ROUND 9 (pre-staging review of round 8): the send record itself must carry the prices saved on the quote.
  /** A raw service_role INSERT of a version: the last sent one with `snap` (an SQL expression over v.snapshot_data) and `number`. */
  const record = (q, snap, { end = 'ROLLBACK', number = 'v.version_number + 1' } = {}) => psql(`BEGIN; SET LOCAL ROLE service_role;
    INSERT INTO public.quote_versions (quote_id, version_number, sent_by, sent_at, sent_method, snapshot_data)
      SELECT v.quote_id, ${number}, '${REP}', now(), 'email', ${snap} FROM public.quote_versions v
       WHERE v.quote_id = '${q}' ORDER BY v.version_number DESC LIMIT 1;
    ${end};`, { allowFailure: true });
  const ITEM = '{sections,0,items,0}';
  const at = (price) => `jsonb_set(v.snapshot_data, '{sections,0,items,0,price_per_unit}', '${price}')`;
  const STALE = /QUOTE_UPDATE_PRICES_REQUIRED: The version being sent does not carry the prices saved on this quote\. Save the quote, then send it again\./;
  step('R9: after expiry a send record with stale prices is refused; the current one goes in and the order follows at the new price', () => {
    setToday(12);
    const q = book('r9', 10, `${TODAY} - 1`);
    setToday(15);
    saveLines(q, { use_todays_price: true, grower_confirmed: true });
    expire(q);
    assert.equal(tiers(q), 'firm:10@15', 'the saved price is the catalog price; the last sent version still says $12');
    for (const [what, snap, opts] of [
      ['the old prices', 'v.snapshot_data'],
      ['the old prices under the number of the version last sent', 'v.snapshot_data', { number: 'v.version_number' }],
      ['no price', at('null')],
      ['no lines', `jsonb_set(v.snapshot_data, '{sections}', '[]')`],
      ['the line twice, once at the old price', `jsonb_set(${at(15)}, '{sections,0,items,1}', v.snapshot_data #> '${ITEM}', true)`],
      ['another product on the line', `jsonb_set(${at(15)}, '{sections,0,items,0,product_id}', '"${randomUUID()}"')`],
    ]) {
      const r = record(q, snap, opts);
      assert.notEqual(r.status, 0, `${what}: the record must be refused\n${r.stdout}${r.stderr}`);
      assert.match(`${r.stdout}${r.stderr}`, STALE, what);
    }
    assert.match(draw(q, 10).out, /QUOTE_RESEND_REQUIRED/, 'still not re-sent: no order');
    const ok = record(q, at(15), { end: 'COMMIT' });
    assert.equal(ok.status, 0, `the prices saved on the quote: the record goes in\n${ok.stdout}${ok.stderr}`);
    // The protected-send mark create_quote_version puts on its own versions; the sent-price check asks for it.
    psql(`UPDATE public.quote_versions SET restore_trusted_at = now() WHERE quote_id = '${q}' AND restore_trusted_at IS NULL;`);
    assert.equal(lines(must(draw(q, 10), 'the order after the current record').order_id), '10@15=150', 'ordered at the price sent');
    // The app's own path from the same state: send, then order.
    setToday(12);
    const app = book('r9-app', 10, `${TODAY} - 1`);
    setToday(15);
    saveLines(app, { use_todays_price: true, grower_confirmed: true });
    expire(app);
    must(send(app), 'the app sends the saved prices');
    assert.equal(lines(must(draw(app, 10), 'the order after the app send').order_id), '10@15=150');
    setToday(12);
  });
  step('R9: a line billed in full may keep its old price in the record; an in-date quote is not asked', () => {
    setToday(12);
    const done = bookPasses('r9-done', [['firm', [{ qty: 10, price: 12 }]], ['maybe', [{ qty: 10, price: 12 }]]], `${TODAY} + 5`);
    must(draw(done, 10), 'bill the Firm line in full');
    expire(done);
    const ok = record(done, at(9));
    assert.equal(ok.status, 0, `nothing is left to order on that line\n${ok.stdout}${ok.stderr}`);
    const live = record(book('r9-live', 10, `${TODAY} + 5`), at(9));
    assert.equal(live.status, 0, `in date: as before this change\n${live.stdout}${live.stderr}`);
  });
  await stepAsync('R9: a version built while a quote save is in progress waits for it and is refused when the save changed the price', async () => {
    setToday(12);
    const q = book('r9-race', 10, `${TODAY} - 1`);
    const s1 = spawn('docker', ['exec', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c',
      `BEGIN;
      SELECT 1 FROM public.quotes WHERE id = '${q}' FOR UPDATE;
      SET LOCAL session_replication_role = replica;
      UPDATE public.quote_items SET price_per_unit = 15, price_override = 15, total_price = 15 * total_units_needed WHERE quote_id = '${q}';
      UPDATE public.products SET tier1_price = 15 WHERE id = '${product}';
      SELECT pg_sleep(4) /* dae-r9-hold */;
      COMMIT;`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let s1out = '';
    s1.stdout.on('data', (d) => { s1out += d; });
    s1.stderr.on('data', (d) => { s1out += d; });
    const s1done = new Promise((resolve) => s1.on('close', resolve));
    const held = () => scalar(`SELECT count(*) FROM pg_stat_activity
      WHERE query LIKE '%dae-r9-hold%' AND wait_event = 'PgSleep' AND pid <> pg_backend_pid();`) === '1';
    for (let i = 0; i < 100 && !held(); i += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    assert.ok(held(), `session 1 holds the quote\n${s1out}`);
    const r = psql(`BEGIN; ${claims(REP)} SET LOCAL ROLE service_role;
      SELECT public._create_quote_version_owner_impl('${q}', '${REP}', 'presented', NULL);
      ROLLBACK;`, { allowFailure: true });
    const saved = await s1done;
    setToday(12);
    assert.equal(saved, 0, `session 1's save committed\n${s1out}`);
    assert.notEqual(r.status, 0, `the version read before the save is refused\n${r.stdout}${r.stderr}`);
    assert.match(`${r.stdout}${r.stderr}`, STALE);
  });

  // ---- ROUND 10 (Mason, 2026-12-25): what keeps its price after expiry, line by line.
  /** The quote's levels and jobs were set 10 days ago, and it expired yesterday. */
  const settle = (q) => psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.quote_section_confidence_changes SET changed_at = now() - interval '10 days' WHERE quote_id = '${q}';
    UPDATE public.jobs SET created_at = now() - interval '10 days' WHERE quote_id = '${q}';
    UPDATE public.quotes SET expires_at = ${TODAY} - 1 WHERE id = '${q}'; COMMIT;`);
  /** The nightly job, over the given bookings only: the other cases' leftovers are set aside first. */
  const nightlyFor = (...keep) => {
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.quotes SET deleted_at = now()
      WHERE status IN ('sent', 'revised') AND deleted_at IS NULL AND expires_at < CURRENT_DATE AND id NOT IN (${keep.map((q) => `'${q}'`)}); COMMIT;`);
    psql('SELECT public.auto_expire_quotes();');
  };
  /** Seeded edit that skips the save rules: `set` on the lines of one pass. */
  const seedLines = (q, pass, set) => psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.quote_items SET ${set} WHERE quote_id = '${q}'
      AND section_id = (SELECT id FROM public.quote_sections WHERE quote_id = '${q}' AND section_name = '${pass}'); COMMIT;`);
  const MOVED = /QUOTE_RESEND_REQUIRED: This quote's prices ended .* is now \$15 \(quoted \$12\)/;
  const refusedDraw = (q, qty, pattern, what, extra) => {
    const had = customerOrders(q);
    const r = draw(q, qty, key('r10'), extra);
    assert.equal(r.ok, false, `${what}: refused`);
    assert.match(r.out, pattern, what);
    assert.equal(customerOrders(q), had, `${what}: no order is written`);
  };

  step('R10: after expiry the Firm line is ordered at its price with no re-send; the other line waits for today\'s price and a send', () => {
    setToday(12);
    const q = bookPasses('r10-firm', [[null, [{ qty: 10 }]], ['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(q);
    setToday(15);
    assert.deepEqual(JSON.parse(readLines(REP, q).rows).map((l) => [l.level, l.price, l.keeps_price]), [['firm', 12, true], [null, 12, false]],
      'the screen is told which line keeps its price');
    const c = convert(q);
    assert.equal(c.ok, false, 'Convert takes every line, so it is refused');
    assert.match(c.out, MOVED);
    refusedDraw(q, 15, MOVED, 'an order that runs past the Firm 10 into the other line');
    assert.equal(lines(must(draw(q, 6), 'six of the Firm 10').order_id), '6@12=72');
    refusedDraw(q, 5, MOVED, 'the Firm 4 left and 1 of the other line');
    assert.match(send(q).out, /QUOTE_UPDATE_PRICES_REQUIRED: .* is now \$15 \(quoted \$12\)/, 'a send at the old price of the other line is refused');
    // Today's price saved on the other line only, not sent: the Firm line still goes, the other one waits for the send.
    saveLines(q, { use_todays_price: true, grower_confirmed: true }, 'Corn program');
    assert.equal(tiers(q), 'firm:4@12,quoting:10@15');
    refusedDraw(q, 5, /QUOTE_RESEND_REQUIRED: .*price was changed after it was last sent/, 'saved at $15 but not sent');
    assert.equal(lines(must(draw(q, 1), 'one more of the Firm line').order_id), '1@12=12');
    must(send(q), 'send with the Firm line still at $12');
    assert.equal(drawAsPredicted(q, 8, 'the Firm 3 left and 5 of the other line'), '3@12=36,5@15=75');
    setToday(12);
  });

  step('R10: a booking whose lines all keep their price converts, and is sent again, at those prices', () => {
    setToday(12);
    const a = bookPasses('r10-conv', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    const b = bookPasses('r10-send', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(a); settle(b);
    setToday(15);
    assert.equal(lines(must(convert(a), 'Convert').order_id), '10@12=120');
    must(send(b), 'send again at the Firm price');
    setToday(12);
  });

  step('R10: Firm set after the expiry date does not count, nor does a Firm line given another price or moved in from another pass', () => {
    setToday(12);
    const late = bookPasses('r10-late', [['firm', [{ qty: 10 }]]], `${TODAY} - 1`);
    const wasMaybe = bookPasses('r10-was', [['maybe', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(wasMaybe);
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.quote_sections SET confidence = 'firm' WHERE quote_id = '${wasMaybe}';
      INSERT INTO public.quote_section_confidence_changes (quote_id, section_id, section_name, from_level, to_level, source)
        SELECT quote_id, id, section_name, 'maybe', 'firm', 'save' FROM public.quote_sections WHERE quote_id = '${wasMaybe}'; COMMIT;`);
    const other = bookPasses('r10-other', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(other);
    seedLines(other, 'Corn program', 'price_per_unit = 9, price_override = 9, total_price = 9 * total_units_needed');
    const into = bookPasses('r10-into', [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    must(draw(into, 10), 'the Firm 10 in date');
    settle(into);
    seedLines(into, 'Corn program', `section_id = (SELECT id FROM public.quote_sections WHERE quote_id = '${into}' AND section_name = 'Corn program 2')`);
    setToday(15);
    for (const [what, q] of [['first set after expiry', late], ['Maybe at expiry, Firm since', wasMaybe], ['a line moved into the Firm pass', into]]) {
      refusedDraw(q, 5, MOVED, what);
      assert.match(send(q).out, /QUOTE_UPDATE_PRICES_REQUIRED/, `${what}: not sent at the old price`);
    }
    refusedDraw(other, 5, /QUOTE_RESEND_REQUIRED/, 'a Firm line saved at another price');
    assert.match(send(other).out, /QUOTE_UPDATE_PRICES_REQUIRED: .* is now \$15 \(quoted \$9\)/, 'and it cannot be sent at that price');
    // Firm at expiry, changed and set back since: it was Firm by the date and is Firm now.
    setToday(12);
    const back = bookPasses('r10-back', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(back);
    psql(`INSERT INTO public.quote_section_confidence_changes (quote_id, section_id, section_name, from_level, to_level, source)
      SELECT s.quote_id, s.id, s.section_name, x.f, x.t, 'save' FROM public.quote_sections s,
        (VALUES (1, 'firm', 'maybe'), (2, 'maybe', 'firm')) AS x(n, f, t) WHERE s.quote_id = '${back}' ORDER BY x.n;`);
    setToday(15);
    assert.equal(lines(must(draw(back, 5), 'Firm by the date and Firm now').order_id), '5@12=60');
    setToday(12);
  });

  step('R10: a pass with a scheduled spray job keeps its price; a cancelled, deleted or later job does not count, a completed one does', () => {
    const jobSet = (q, set) => psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.jobs SET ${set} WHERE quote_id = '${q}'; COMMIT;`);
    const withJob = (tag) => {
      setToday(12);
      const q = bookPasses(tag, [['maybe', [{ qty: 10 }]], [null, [{ qty: 10 }]]], `${TODAY} + 5`);
      jobOn(q, 'Corn program', 4);
      settle(q);
      setToday(15);
      return q;
    };
    const q = withJob('r10-job');
    assert.equal(lines(must(draw(q, 6), 'what the job left on its pass').order_id), '6@12=72');
    refusedDraw(q, 1, MOVED, 'the pass with no job');
    const done = withJob('r10-jobdone');
    jobSet(done, `status = 'completed'`);
    assert.equal(lines(must(draw(done, 6), 'a completed job counts').order_id), '6@12=72');
    for (const [tag, set] of [['r10-jobcancel', `status = 'cancelled'`], ['r10-jobdel', 'deleted_at = now()'], ['r10-joblate', 'created_at = now()']]) {
      const no = withJob(tag);
      jobSet(no, set);
      refusedDraw(no, 6, MOVED, set);
    }
    setToday(12);
  });

  step('R10: after expiry, extra over the booking is not sold at the Firm price; at today\'s price it is', () => {
    setToday(12);
    const q = bookPasses('r10-extra', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(q);
    setToday(15);
    refusedDraw(q, 30, /DRAW_EXTRA_PRICE_CHANGED: The booked price for \[DAE [^\]]+\] Product ended with the quote\./, '20 extra at the booked $12', 'booked');
    assert.equal(lines(must(draw(q, 30, key('r10'), { choice: 'today', price: '15' }), '20 extra at $15').order_id), '10@12=120');
    assert.equal(extraLines(q), '20@15=300');
    setToday(12);
  });

  step('R10: rows written straight to the tables: each line of a booking order is checked, and so is an order that names no line', () => {
    setToday(12);
    const q = bookPasses('r10-raw', [[null, [{ qty: 10 }]], ['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(q);
    setToday(15);
    const item = (pass) => scalar(`SELECT i.id FROM public.quote_items i JOIN public.quote_sections s ON s.id = i.section_id WHERE i.quote_id = '${q}' AND s.section_name = '${pass}';`);
    const raw = (mark, then) => {
      const o = randomUUID();
      const r = psql(`BEGIN; INSERT INTO public.orders (id, order_number, quote_id, customer_id, order_date, booking_draw)
        SELECT '${o}', '${key('raw')}', id, customer_id, ${TODAY}, ${mark} FROM public.quotes WHERE id = '${q}';
        ${then(o)} ROLLBACK;`, { allowFailure: true });
      return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
    };
    const line = (quoteItem) => (o) => `INSERT INTO public.order_items (order_id, product_id, product_name, price_per_unit, cost_per_unit, total_units_needed,
      unit_size, total_price, quantity_delivered, quantity_remaining, sort_order, quote_item_id)
      VALUES ('${o}', '${product}', 'x', 12, 3, 1, 'Gal', 12, 0, 1, 1, ${quoteItem});`;
    const firm = raw(true, line(`'${item('Corn program 2')}'`));
    assert.ok(firm.ok, `the Firm line goes in\n${firm.out}`);
    for (const [what, r] of [['the other line', raw(true, line(`'${item('Corn program')}'`))],
      ['a line that names no booked line', raw(true, line('NULL'))],
      ['an ordinary order', raw(false, () => '')],
      ['a booking order made ordinary', raw(true, (o) => `UPDATE public.orders SET booking_draw = false WHERE id = '${o}';`)]]) {
      assert.equal(r.ok, false, `${what}: refused`);
      assert.match(r.out, MOVED, what);
    }
    setToday(12);
  });

  // ---- ROUND 11: a line keeps its price on the pass it was sent on; the nightly job leaves such a booking open.
  step('R11: a line moved onto the Firm pass is not kept, whatever that pass is called or wherever it sits; a renamed, moved Firm pass still is', () => {
    const passIs = (q, set) => psql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.quote_sections SET ${set} WHERE quote_id = '${q}' AND section_name = 'Corn program 2'; COMMIT;`);
    const twoPasses = (tag) => {
      setToday(12);
      const q = bookPasses(tag, [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
      settle(q);
      setToday(15);
      return q;
    };
    for (const [tag, set] of [['r11-name', `section_name = 'Corn program'`], ['r11-place', 'sort_order = 0']]) {
      const q = twoPasses(tag);
      const firmPass = scalar(`SELECT id FROM public.quote_sections WHERE quote_id = '${q}' AND section_name = 'Corn program 2';`);
      seedLines(q, 'Corn program', `section_id = '${firmPass}'`);
      psql(`BEGIN; SET LOCAL session_replication_role = replica; DELETE FROM public.quote_sections WHERE quote_id = '${q}' AND id <> '${firmPass}'; COMMIT;`);
      passIs(q, set);
      refusedDraw(q, 20, MOVED, `${set}: the Firm 10 and the 10 moved in`);
    }
    const renamed = twoPasses('r11-renamed');
    passIs(renamed, `section_name = 'Early post', sort_order = 7`);
    assert.equal(lines(must(draw(renamed, 10), 'the Firm pass renamed and moved').order_id), '10@12=120');
    // A version sent before versions recorded each line's pass: the pass must be where and what it was.
    const forget = (q) => psql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.quote_versions SET snapshot_data = snapshot_data - 'line_passes' WHERE quote_id = '${q}'; COMMIT;`);
    const old = twoPasses('r11-old');
    forget(old);
    assert.equal(lines(must(draw(old, 10), 'an older version, the pass as it was sent').order_id), '10@12=120');
    const oldRenamed = twoPasses('r11-oldname');
    forget(oldRenamed);
    passIs(oldRenamed, `section_name = 'Early post'`);
    refusedDraw(oldRenamed, 10, MOVED, 'an older version, the pass renamed since');
    setToday(12);
  });

  step('R12: the Firm price is kept for the customer it was sent to: with another customer on the quote, today\'s price is asked before a send', () => {
    setToday(12);
    const q = bookPasses('r12-cust', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(q);
    setToday(15);
    const first = scalar(`SELECT customer_id FROM public.quotes WHERE id = '${q}';`);
    const keeps = () => JSON.parse(readLines(REP, q).rows).map((l) => l.keeps_price);
    const customerIs = (id) => psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.quotes SET customer_id = '${id}' WHERE id = '${q}'; COMMIT;`);
    assert.deepEqual(keeps(), [true]);
    const other = randomUUID();
    psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${other}', 'ZZ r12-other Farms (fake)');`);
    customerIs(other);
    assert.deepEqual(keeps(), [false], 'the screen is told the line does not keep its price for them');
    assert.match(send(q).out, /QUOTE_UPDATE_PRICES_REQUIRED: .* is now \$15 \(quoted \$12\)/, 'not sent to them at the old price');
    assert.equal(draw(q, 5, key('r12')).ok, false, 'nor ordered');
    customerIs(first);
    // Changed and accepted in one save: judged for the customer the quote will have.
    const accept = (set) => psql(`BEGIN; ${claims(REP)} UPDATE public.quotes SET ${set}status = 'accepted' WHERE id = '${q}'; ROLLBACK;`, { allowFailure: true });
    customerIs(first);
    const both = accept(`customer_id = '${other}', `);
    assert.notEqual(both.status, 0, 'another customer and accepted in one save: refused');
    assert.match(both.stderr, MOVED);
    const plain = accept('');
    assert.equal(plain.status, 0, `accepted for the customer it was sent to\n${plain.stderr}`);
    must(send(q), 'the first customer again: sent at the Firm price');
    setToday(12);
  });

  // ---- ROUND 13: what an order was made from, and for whom, is set when it is made.
  step('R13: an order keeps its booking mark, customer and quote; other header updates work', () => {
    setToday(12);
    const q = bookPasses('r13-direct', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(q);
    setToday(15);
    const order = must(draw(q, 5), 'the Firm line after expiry').order_id;
    const other = randomUUID();
    psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${other}', 'ZZ r13-other Farms (fake)');`);
    const asStaff = (uid, sql) => {
      const r = psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} ROLLBACK;`, { allowFailure: true });
      return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
    };
    const [empty, blank] = [randomUUID(), randomUUID()];
    psql(`INSERT INTO public.orders (id, order_number, customer_id, order_date) VALUES ('${empty}', '${key('r13e')}', '${other}', ${TODAY});
      INSERT INTO public.quotes (id, quote_number, customer_id, created_by) VALUES ('${blank}', '${key('r13q')}', '${other}', '${REP}');`);
    const plain = `INSERT INTO public.orders (id, order_number, quote_id, customer_id, order_date) SELECT '${randomUUID()}', '${key('r13')}', NULL, '${other}', ${TODAY};`;
    for (const uid of [ADMIN, REP]) {
      for (const [what, sql] of [
        ['marked as a booking order', `UPDATE public.orders SET booking_draw = true WHERE id = '${order}';`],
        ['mark taken off', `UPDATE public.orders SET booking_draw = false WHERE id = '${order}';`],
        ['moved to another customer', `UPDATE public.orders SET customer_id = '${other}' WHERE id = '${order}';`],
        ['taken off its quote', `UPDATE public.orders SET quote_id = NULL WHERE id = '${order}';`],
        ['given another id', `UPDATE public.orders SET id = '${randomUUID()}' WHERE id = '${empty}';`],
        // An id is what lines, versions and orders hang on: an in-date quote must not take an expired quote's.
        ['a quote given another id', `UPDATE public.quotes SET id = '${randomUUID()}' WHERE id = '${blank}';`],
        ['a quote given another id by an upsert', `INSERT INTO public.quotes (id, quote_number, customer_id, created_by)
          SELECT '${randomUUID()}', quote_number, customer_id, created_by FROM public.quotes WHERE id = '${blank}'
          ON CONFLICT (quote_number) DO UPDATE SET id = EXCLUDED.id;`]]) {
        const r = asStaff(uid, sql);
        assert.equal(r.ok, false, `${what}: refused`);
        assert.match(r.out, /permission denied for table (orders|quotes)/, what);
      }
    }
    const fine = asStaff(ADMIN, `${plain} UPDATE public.orders SET notes = 'DAE r13', is_planned = is_planned, deleted_at = NULL WHERE id = '${order}';
      SELECT 'NOTED|' || count(*) FROM public.orders WHERE id = '${order}' AND notes = 'DAE r13';`);
    assert.match(fine.out, /NOTED\|1/, `an admin still makes a plain row and edits the header\n${fine.out}`);
    const quoteNote = asStaff(REP, `UPDATE public.quotes SET header_notes = 'DAE r13' WHERE id = '${blank}';
      SELECT 'QNOTED|' || count(*) FROM public.quotes WHERE id = '${blank}' AND header_notes = 'DAE r13';`);
    assert.match(quoteNote.out, /QNOTED\|1/, `a rep still edits a quote's header\n${quoteNote.out}`);
    assert.equal(scalar(`SELECT booking_draw || '|' || (customer_id <> '${other}') FROM public.orders WHERE id = '${order}';`), 'true|true');
    setToday(12);
  });

  step('R13: the Firm price is for the quote\'s customer: an order row for anyone else is judged at today\'s price', () => {
    setToday(12);
    const q = bookPasses('r13-who', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(q);
    setToday(15);
    const other = randomUUID();
    psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${other}', 'ZZ r13-who-other Farms (fake)');`);
    const item = scalar(`SELECT id FROM public.quote_items WHERE quote_id = '${q}';`);
    const row = (customer, mark) => {
      const o = randomUUID();
      const r = psql(`BEGIN; INSERT INTO public.orders (id, order_number, quote_id, customer_id, order_date, booking_draw)
        SELECT '${o}', '${key('r13w')}', id, ${customer}, ${TODAY}, ${mark} FROM public.quotes WHERE id = '${q}';
        ${mark ? `INSERT INTO public.order_items (order_id, product_id, product_name, price_per_unit, cost_per_unit, total_units_needed,
          unit_size, total_price, quantity_delivered, quantity_remaining, sort_order, quote_item_id)
          VALUES ('${o}', '${product}', 'x', 12, 3, 1, 'Gal', 12, 0, 1, 1, '${item}');` : ''} ROLLBACK;`, { allowFailure: true });
      return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
    };
    for (const mark of [true, false]) {
      const own = row('customer_id', mark);
      assert.ok(own.ok, `the quote's customer, booking order ${mark}\n${own.out}`);
      const theirs = row(`'${other}'`, mark);
      assert.equal(theirs.ok, false, `another customer, booking order ${mark}: refused`);
      assert.match(theirs.out, MOVED);
    }
    setToday(12);
  });

  step('R11: the nightly job leaves a booking with a Firm line that keeps its price open, with its stock, and tells the rep once; others close as before', () => {
    setToday(12);
    const held = (q) => scalar(`SELECT count(*) FROM public.inventory_holds WHERE source_id = '${q}' AND is_active;`);
    const night = (tag, passes, expires = `${TODAY} + 5`) => {
      const q = bookPasses(tag, passes, expires);
      if (expires !== `${TODAY} - 1`) settle(q);
      psql(`BEGIN; SET LOCAL session_replication_role = replica;
        INSERT INTO public.inventory_holds (product_id, customer_id, quantity, hold_type, source_id, created_by, is_active)
          SELECT '${product}', customer_id, 1, 'crop_program', id, '${REP}', true FROM public.quotes WHERE id = '${q}'; COMMIT;`);
      return { q, had: held(q) };
    };
    const firm = night('r11-firm', [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10 }]]]);
    const maybe = night('r11-maybe', [['maybe', [{ qty: 10 }]]]);
    const lateFirm = night('r11-latefirm', [['firm', [{ qty: 10 }]]], `${TODAY} - 1`);
    const planned = night('r11-planned', [['firm', [{ qty: 10 }]]]);
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.quotes SET is_planned = true WHERE id = '${planned.q}'; COMMIT;`);
    const status = (q) => scalar(`SELECT status FROM public.quotes WHERE id = '${q}';`);
    const alerts = (q) => scalar(`SELECT COALESCE(string_agg(title || ': ' || message, ' / '), '') FROM public.notifications WHERE related_entity_id = '${q}';`);
    nightlyFor(firm.q, maybe.q, lateFirm.q, planned.q);
    nightlyFor(firm.q, planned.q);
    assert.equal(status(firm.q), 'sent', 'the Firm booking stays open');
    assert.equal(held(firm.q), firm.had, 'with its stock');
    assert.match(alerts(firm.q), /^Booking past its date: Booking \S+ passed its expiry date \([^)]+\) with a Firm line that keeps its price, so it stays open\. Re-check it with the grower\.$/,
      'one alert, after two runs');
    for (const [what, b] of [['Maybe only', maybe], ['Firm set after the expiry date', lateFirm]]) {
      assert.equal(status(b.q), 'expired', `${what}: closed as before`);
      assert.equal(held(b.q), '0', `${what}: its stock is freed`);
      assert.match(alerts(b.q), /^Quote expired: Quote \S+ expired$/, what);
    }
    assert.equal(status(planned.q), 'sent', 'a planned booking stays open as before');
    assert.equal(alerts(planned.q), '', 'with no alert, as before');
    setToday(15);
    assert.equal(lines(must(draw(firm.q, 10), 'the next day').order_id), '10@12=120');
    refusedDraw(firm.q, 1, MOVED, 'its Maybe line still waits for a re-send');
    setToday(12);
  });

  // ---- ROUND 14.
  step('R14: only Create order marks an order as a booking order; a plain row, and Create order itself, work', () => {
    setToday(12);
    const q = bookPasses('r14-mark', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(q);
    setToday(15);
    const insert = (uid, columns, values) => {
      const r = psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated;
        INSERT INTO public.orders (order_number, customer_id, order_date${columns}) SELECT '${key('r14')}', customer_id, ${TODAY}${values} FROM public.quotes WHERE id = '${q}';
        ROLLBACK;`, { allowFailure: true });
      return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
    };
    for (const uid of [ADMIN, REP]) {
      for (const [what, columns, values] of [['on the quote', ', quote_id, booking_draw', ', id, true'], ['on no quote', ', booking_draw', ', true']]) {
        const r = insert(uid, columns, values);
        assert.equal(r.ok, false, `a booking order row ${what}: refused`);
        assert.match(r.out, /permission denied for table orders/, what);
      }
      const plain = insert(uid, '', '');
      assert.ok(plain.ok, `a plain row still goes in\n${plain.out}`);
    }
    const order = must(draw(q, 5), 'Create order after expiry, the Firm line').order_id;
    assert.equal(scalar(`SELECT booking_draw::text FROM public.orders WHERE id = '${order}';`), 'true', 'Create order still marks its order');
    setToday(12);
  });

  // ---- ROUND 15 (Mason, 2026-12-29): after expiry a line keeps its price for the quantity last sent, not for more.
  const raise = (q, qty, pass = 'Corn program') => saveLines(q, { total_units_needed: qty }, pass);
  /** A planned booking, as Schedule job needs. */
  const planned = (tag, passes) => {
    const q = bookPasses(tag, passes, `${TODAY} + 5`);
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.quotes SET is_planned = true WHERE id = '${q}'; COMMIT;`);
    return q;
  };
  const wasSent = (sent, now) => `QUOTE_RESEND_REQUIRED: \\[DAE [^\\]]+\\] Product \\(Corn program(?: 2)?\\) was sent for ${sent} at \\$12 and now says ${now}\\. `
    + "This quote's prices ended [^.]+, so only what was sent keeps that price\\. ";
  const raisedTo = (sent, now) => new RegExp(`${wasSent(sent, now)}Set that line back to ${sent} and save\\. Then order the rest at today's price \\(\\$15\\)\\.`);
  /** Nothing sent is left to order: the line goes back to `back`, and the rest needs a line of its own. */
  const raisedUsed = (sent, now, back) => new RegExp(`${wasSent(sent, now)}Set that line back to ${back}${Number.parseFloat(String(back).replace('\\', '')) > sent ? ' \\(already ordered or on a job\\)' : ''} and save\\. `
    + "Put the rest on a new line at today's price \\(\\$15\\), then send the quote\\.");
  const raisedLocked = (sent, now) => new RegExp(`${wasSent(sent, now)}Its pass has a job, so the line can't change: put the rest on a new quote at today's price \\(\\$15\\), or cancel that job first\\. Canceling it also ends the \\$12 price, unless the pass was Firm by that date\\.`);

  step('R15: 10 sent at $12, raised to 100 after expiry, today $15: refused everywhere; set back to 10, 100 is 10 at $12 and 90 at $15 ($1,470)', () => {
    setToday(12);
    const q = bookPasses('r15-main', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(q);
    setToday(15);
    raise(q, 100);
    assert.equal(tiers(q), 'firm:100@12', 'the raise is saved at the quoted price');
    refusedDraw(q, 100, raisedTo(10, 100), 'all 100');
    refusedDraw(q, 4, raisedTo(10, 100), 'a part of it');
    const c = convert(q);
    assert.equal(c.ok, false, 'Convert is refused');
    assert.match(c.out, raisedTo(10, 100));
    const s = send(q);
    assert.equal(s.ok, false, '100 cannot be sent at $12: it would become the quantity sent');
    assert.match(s.out, /QUOTE_UPDATE_PRICES_REQUIRED: .* Set that line back to 10 and save\. Put the rest on a new line at today's price \(\$15\), then send the quote\./);
    assert.deepEqual(JSON.parse(readLines(REP, q).rows).map((l) => l.keeps_price), [true], '"Use today\'s prices" leaves the line at $12, or the 10 sent would lose their price');
    nightlyFor(q);
    assert.equal(scalar(`SELECT status FROM public.quotes WHERE id = '${q}';`), 'revised', 'the nightly job leaves the booking open');
    raise(q, 10);
    assert.equal(lines(must(draw(q, 100, key('r15'), { choice: 'today', price: '15' }), '100 ordered with the line at 10').order_id), '10@12=120');
    assert.equal(extraLines(q), '90@15=1350');
    setToday(12);
  });

  step('R15: lowered, or lowered and raised again within what was sent, all keep the price; one more than was sent does not', () => {
    setToday(12);
    const q = bookPasses('r15-low', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(q);
    setToday(15);
    raise(q, 5);
    raise(q, 10.01);
    refusedDraw(q, 1, raisedTo('10', '10\\.01'), 'a hundredth over');
    raise(q, 8);
    assert.equal(lines(must(draw(q, 8), 'eight').order_id), '8@12=96');
    setToday(12);
  });

  step('R15: the quantity last sent counts: raised and sent in date is covered, raised in date and never sent is not', () => {
    setToday(12);
    const [sent, unsent, less] = ['r15-sent', 'r15-unsent', 'r15-less'].map((tag) => bookPasses(tag, [['firm', [{ qty: 10 }]]], `${TODAY} + 5`));
    raise(sent, 100); must(send(sent), 'send the 100 in date');
    raise(unsent, 100);
    raise(less, 100); must(send(less), 'send 100'); raise(less, 20); must(send(less), 'then send 20'); raise(less, 100);
    [sent, unsent, less].forEach(settle);
    setToday(15);
    assert.equal(lines(must(draw(sent, 100), 'all 100 were sent').order_id), '100@12=1200');
    refusedDraw(unsent, 100, raisedTo(10, 100), 'raised in date, never sent');
    refusedDraw(less, 100, raisedTo(20, 100), 'the last send was 20');
    setToday(12);
  });

  step('R15: what was ordered in date stays: the line goes back to the quantity sent, or to what is already ordered when that is more', () => {
    setToday(12);
    const some = bookPasses('r15-some', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    must(draw(some, 6), 'six in date');
    raise(some, 100);
    const more = bookPasses('r15-more', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    raise(more, 100);
    assert.equal(lines(must(draw(more, 50), 'fifty in date').order_id), '50@12=600');
    const exact = bookPasses('r15-exact', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    raise(exact, 100); // before the order: ordering all of a booking accepts its quote
    must(draw(exact, 10), 'ten in date');
    [some, more, exact].forEach(settle);
    setToday(15);
    refusedDraw(some, 94, raisedTo(10, 100), 'six ordered of the ten sent');
    raise(some, 10);
    assert.equal(lines(must(draw(some, 94, key('r15'), { choice: 'today', price: '15' }), 'the four left and 90 more').order_id), '4@12=48');
    assert.equal(extraLines(some), '90@15=1350');
    refusedDraw(more, 50, raisedUsed(10, 100, 50), 'fifty ordered of the ten sent');
    const newLine = (q, back, rest) => {
      saveLines(q, { total_units_needed: back }, 'Corn program', [{ product_id: product, sort_order: 1, calc_mode: 'units_direct', total_units_needed: rest, unit_size: 'gal' }]);
      assert.equal(tiers(q), `firm:0@12,firm:${rest}@15`, 'nothing is left to order at $12, the rest is at $15');
      must(send(q), 'the quote can be sent again');
      return lines(must(draw(q, rest), 'and the rest ordered').order_id);
    };
    assert.equal(newLine(more, 50, 50), '50@15=750');
    refusedDraw(exact, 90, raisedUsed(10, 100, 10), 'exactly the ten sent were ordered');
    assert.equal(newLine(exact, 10, 90), '90@15=1350');
    setToday(12);
  });

  step('R15: a pass with a scheduled job follows the same rule, another line is not held up, and each line has its own sent quantity', () => {
    setToday(12);
    const job = planned('r15-job', [['firm', [{ qty: 10 }]]]);
    raise(job, 100); // in date, never sent; with its job on it the pass is locked
    jobOn(job, 'Corn program', 4);
    settle(job);
    const two = bookPasses('r15-two', [['firm', [{ qty: 10 }]], ['firm', [{ qty: 50 }]]], `${TODAY} + 5`);
    settle(two);
    setToday(15);
    refusedDraw(job, 5, raisedLocked(10, 100), 'a job pass');
    assert.throws(() => raise(job, 10), /SECTION_HAS_JOB_LOCKED/, 'the line cannot be set back while the job is there');
    psql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.jobs SET status = 'cancelled' WHERE quote_id = '${job}';
      DELETE FROM public.job_product_draws WHERE quote_id = '${job}'; COMMIT;`);
    refusedDraw(job, 5, raisedTo(10, 100), 'the job cancelled: the Firm line can be set back');
    raise(job, 10);
    assert.equal(lines(must(draw(job, 10), 'and ordered').order_id), '10@12=120');
    raise(two, 40, 'Corn program 2');
    raise(two, 20);
    refusedDraw(two, 5, raisedTo(10, 20), 'ten lower on one line does not cover ten more on the other');
    raise(two, 10);
    raise(two, 60, 'Corn program 2');
    assert.equal(lines(must(draw(two, 10), 'the first line only').order_id), '10@12=120', 'an order that takes only the other line goes');
    refusedDraw(two, 1, raisedTo(50, 60), 'the raised line');
    setToday(12);
  });

  step('R15: a quantity last sent blank or as zero keeps no price; one sent with three decimals is what a save rounds it to', () => {
    setToday(12);
    const [blank, zero, fine] = ['r15-blank', 'r15-zero', 'r15-fine'].map((tag) => bookPasses(tag, [['firm', [{ qty: 0.88 }]]], `${TODAY} + 5`));
    for (const [q, units] of [[blank, 'null'], [zero, '0'], [fine, '0.875']]) {
      psql(`BEGIN; SET LOCAL session_replication_role = replica;
        UPDATE public.quote_versions SET snapshot_data = jsonb_set(snapshot_data, '{sections,0,items,0,total_units_needed}', '${units}') WHERE quote_id = '${q}'; COMMIT;`);
    }
    seedLines(fine, 'Corn program', 'total_units_needed = 0.875');
    [blank, zero, fine].forEach(settle);
    setToday(15);
    refusedDraw(blank, 0.88, MOVED, 'sent blank: update the price and send again');
    refusedDraw(zero, 0.88, MOVED, 'sent as zero');
    raise(fine, 0.875);
    assert.equal(tiers(fine), 'firm:0.88@12', 'a save keeps two places');
    assert.equal(lines(must(draw(fine, 0.88), 'and it is still what was sent').order_id), '0.88@12=10.56');
    nightlyFor(blank, zero);
    assert.equal(scalar(`SELECT string_agg(status, ',') FROM public.quotes WHERE id IN ('${blank}', '${zero}');`), 'expired,expired', 'nothing keeps its price, so the nightly job closes them');
    setToday(12);
  });

  step('R15: three decimals taken from a raised line: the figure to set it back to can be saved, and the quote then sent', () => {
    setToday(12);
    const q = bookPasses('r15-thou', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    raise(q, 100);
    const order = must(draw(q, 50), 'fifty in date').order_id;
    deliverAndPost(q, order, 49.124);
    must(rpc(ADMIN, `public.cancel_order('${order}', '${ADMIN}', '${key('cancel')}')`), 'cancel what was not delivered');
    settle(q);
    setToday(15);
    refusedDraw(q, 20, raisedUsed(10, 100, '49\\.13'), '49.124 were delivered');
    raise(q, 49.13);
    must(send(q), 'the quote can be sent');
    setToday(12);
  });

  step('R15: a bill split 60/40 on both orders: 10 at $12 and 90 at $15, and the shares add up to the cent, odd cents too', () => {
    /** Share 40% of an order with another customer, as the order page does; the order's own customer keeps the rest. */
    const share = (order, partner) => must(((r) => ({ ok: r.status === 0, out: `${r.stdout}${r.stderr}`, json: null }))(psql(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated;
      INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents)
        VALUES ('${order}', '${partner}', 'ZZ Partner Farms (fake)', 40, 0); COMMIT;`, { allowFailure: true })), 'share the order');
    /** Deliver the whole order and post both bills: "unit price in cents:cents" for the main customer, then the partner. */
    const bill = (q, order, qty, partner) => {
      const d = deliver(q, order, qty);
      const group = scalar(`SELECT DISTINCT invoice_group_id FROM public.invoices WHERE delivery_id = '${d}' AND deleted_at IS NULL;`);
      const versions = scalar(`SELECT jsonb_object_agg(id, public._invoice_post_version(id)) FROM public.invoices WHERE invoice_group_id = '${group}';`);
      must(rpc(ADMIN, `public.post_invoice_group('${group}', '${ADMIN}', '${versions}'::jsonb, '${key('postgroup')}')`), 'post both bills');
      assert.equal(scalar(`SELECT trim_scale(sum(ii.quantity)) FROM public.invoice_items ii JOIN public.invoices i ON i.id = ii.invoice_id WHERE i.invoice_group_id = '${group}';`),
        String(qty), 'the two bills carry the whole quantity');
      return scalar(`SELECT string_agg(ii.unit_price_cents || ':' || ii.extended_cents || '=' || i.total_amount_cents, ',' ORDER BY i.customer_id = '${partner}')
        FROM public.invoices i JOIN public.invoice_items ii ON ii.invoice_id = i.id WHERE i.invoice_group_id = '${group}' AND i.status = 'posted';`);
    };
    for (const { tag, was, now, sent, want, booked, extra } of [
      { tag: 'r15-split', was: 12, now: 15, sent: 10, want: 100, booked: '1200:7200=7200,1200:4800=4800', extra: '1500:81000=81000,1500:54000=54000' }, // $120 and $1,350: $1,470
      // 3.33 x $12.37 = $41.19: 24.72 + 16.47. 6.67 x $15.11 = $100.78: 60.47 + 40.31.
      { tag: 'r15-cents', was: 12.37, now: 15.11, sent: 3.33, want: 10, booked: '1237:2472=2472,1237:1647=1647', extra: '1511:6047=6047,1511:4031=4031' },
    ]) {
      setToday(was);
      const q = bookPasses(tag, [['firm', [{ qty: sent }]]], `${TODAY} + 5`);
      settle(q);
      setToday(now);
      raise(q, want);
      refusedDraw(q, want, /Set that line back to/, `${tag}: raised`);
      raise(q, sent);
      const order = must(draw(q, want, key('r15'), { choice: 'today', price: String(now) }), tag).order_id;
      const separate = scalar(`SELECT id FROM public.orders WHERE quote_id IS NULL AND customer_id = (SELECT customer_id FROM public.quotes WHERE id = '${q}');`);
      const partner = randomUUID();
      psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${partner}', 'ZZ ${tag} Partner Farms (fake)');`);
      share(order, partner);
      share(separate, partner);
      assert.equal(bill(q, order, sent, partner), booked, `${tag}: the booking order bills the sent price`);
      assert.equal(bill(q, separate, Math.round((want - sent) * 100) / 100, partner), extra, `${tag}: the separate order bills today's price`);
    }
    setToday(12);
  });

  // ---- ROUND 16: Schedule job after the expiry date asks what Create order asks (Mason, 2026-12-28: a job scheduled after it does not keep the price).
  const schedule = (q, pass = 'Corn program', k = key('sched')) => rpc(REP, `public.create_job_from_quote_section('${q}',
    (SELECT id FROM public.quote_sections WHERE quote_id = '${q}' AND section_name = '${pass}'), '${REP}', '${k}')`);
  /** "qty@cents" of the newest job's lines, and its total in cents. */
  const jobLines = (q) => scalar(`SELECT (SELECT string_agg(trim_scale(c.quantity) || '@' || c.price_per_unit_cents, ',' ORDER BY c.sort_order)
      FROM public.job_chemicals c WHERE c.job_id = j.id) || '=' || j.total_price_cents
    FROM public.jobs j WHERE j.quote_id = '${q}' ORDER BY j.created_at DESC LIMIT 1;`);
  const refusedJob = (q, pattern, what, pass) => {
    const had = scalar(`SELECT count(*) FROM public.jobs WHERE quote_id = '${q}';`);
    const r = schedule(q, pass);
    assert.equal(r.ok, false, `${what}: refused`);
    assert.match(r.out, pattern, what);
    assert.equal(scalar(`SELECT count(*) FROM public.jobs WHERE quote_id = '${q}';`), had, `${what}: no job is written`);
  };

  step('R16: Schedule job after expiry: a moved price is refused until today\'s price is sent; a Firm line, an unmoved price and a quote in date go as before', () => {
    setToday(12);
    const [maybe, firm, same, inDate] = [['maybe'], ['firm'], ['maybe'], ['maybe']].map(([level], i) => planned(`r16-${i}`, [[level, [{ qty: 10 }]]]));
    [maybe, firm, same].forEach(settle);
    must(schedule(same), 'the price has not moved');
    assert.equal(jobLines(same), '10@1200=12000');
    setToday(15);
    must(schedule(inDate), 'in date: at its quoted price');
    assert.equal(jobLines(inDate), '10@1200=12000');
    must(schedule(firm), 'the Firm line keeps its price');
    assert.equal(jobLines(firm), '10@1200=12000');
    refusedJob(maybe, /QUOTE_RESEND_REQUIRED: This quote's prices ended .* is now \$15 \(quoted \$12\)\..* Choose "Use today's prices", save and send the quote again, then schedule the job\./, 'a moved price');
    saveLines(maybe, { use_todays_price: true, grower_confirmed: true });
    refusedJob(maybe, /QUOTE_RESEND_REQUIRED: .*price was changed after it was last sent\..* Send the quote again, then schedule the job\./, 'saved, not sent');
    must(send(maybe), 'send it');
    must(schedule(maybe), 'and schedule');
    assert.equal(jobLines(maybe), '10@1500=15000');
    setToday(12);
  });

  step('R16: a Firm line over the quantity sent is not scheduled at its price; set back, or with the rest on a new line and sent, it is ($1,470)', () => {
    setToday(12);
    const [back, both] = ['r16-back', 'r16-both'].map((tag) => planned(tag, [['firm', [{ qty: 10 }]]]));
    settle(back); settle(both);
    setToday(15);
    const over = /was sent for 10 at \$12 and now says 100\..* Set that line back to 10 and save\. Put the rest on a new line at today's price \(\$15\), then send the quote\./;
    raise(back, 100); raise(both, 100);
    refusedJob(back, over, 'all 100 at $12');
    psql(`UPDATE public.quotes SET chosen_expiry_date = ${TODAY} - 1 WHERE id = '${back}';`);
    refusedJob(back, /then send the quote\. The expiry date picked for this quote \([^)]+\) has passed: under "Expires", pick a later date/, 'the picked date has passed');
    psql(`UPDATE public.quotes SET chosen_expiry_date = NULL WHERE id = '${back}';`);
    raise(back, 10);
    must(schedule(back), 'the ten that were sent');
    assert.equal(jobLines(back), '10@1200=12000');
    refusedJob(both, over, 'all 100 at $12');
    saveLines(both, { total_units_needed: 10 }, 'Corn program', [{ product_id: product, sort_order: 1, calc_mode: 'units_direct', total_units_needed: 90, unit_size: 'gal' }]);
    must(send(both), 'send ten and ninety');
    must(schedule(both), 'all 100');
    assert.equal(jobLines(both), '10@1200,90@1500=147000');
    setToday(12);
  });

  step('R16: a job takes the whole line, so what is already ordered from it counts; a new pass at today\'s price is the way on; a job made in date stays', () => {
    setToday(12);
    const part = planned('r16-part', [['firm', [{ qty: 10 }]]]);
    must(draw(part, 4), 'four in date');
    const early = planned('r16-early', [['maybe', [{ qty: 10 }]]]);
    const k = key('early');
    const made = must(schedule(early, 'Corn program', k), 'a job in date').job_id;
    settle(part); settle(early);
    setToday(15);
    assert.equal(must(schedule(early, 'Corn program', k), 'the same request again').job_id, made, 'answers the job it made');
    assert.equal(jobLines(early), '10@1200=12000', 'and the job is as it was');
    refusedJob(part, /was sent for 10 at \$12\. This quote's prices ended .*, so only what was sent keeps that price\. A job takes the whole line and 4 are already ordered or on a job: set that line to 6 and save, then schedule the job\. For more, put the rest on a new pass at today's price \(\$15\) and send the quote\./, 'four of the ten are ordered');
    saveLines(part, { total_units_needed: 6 }, 'Corn program');
    must(schedule(part), 'six more make the ten that were sent');
    assert.equal(jobLines(part), '6@1200=7200');
    setToday(12);
    const fresh = planned('r16-newpass', [['firm', [{ qty: 10 }]]]);
    must(draw(fresh, 7), 'seven in date');
    settle(fresh);
    setToday(15);
    refusedJob(fresh, /A job takes the whole line and 7 are already ordered or on a job, so put the job's quantity on a new pass at today's price \(\$15\), send the quote, and schedule the job from that pass\. Create order can still take the 3 left at \$12\./, 'seven of the ten are ordered');
    saveLines(fresh, { total_units_needed: 8 }, 'Corn program');
    refusedJob(fresh, /Create order can still take the 1 left at \$12\./, 'lowered to eight: one is left on the line');
    saveLines(fresh, { total_units_needed: 10 }, 'Corn program', [], [{ section_name: 'Corn program 2', sort_order: 1, needed_by_date: '2027-05-01', confidence: 'maybe',
      items: [{ product_id: product, sort_order: 0, calc_mode: 'units_direct', total_units_needed: 20, unit_size: 'gal' }] }]);
    must(send(fresh), 'send the new pass');
    must(schedule(fresh, 'Corn program 2'), 'the job from the new pass');
    assert.equal(jobLines(fresh), '20@1500=30000');
    assert.equal(lines(must(draw(fresh, 3), 'the three left').order_id), '3@12=36');
    setToday(12);
  });

  step('R16: as built, both open rules for the owner: a hand-set price below an unmoved list price is asked for after expiry; a re-send starts a new date', () => {
    setToday(12);
    const [hand, again] = [planned('r16-hand', [['maybe', [{ qty: 10, price: 11 }]]]), planned('r16-again', [['firm', [{ qty: 10 }]]])];
    must(draw(again, 4), 'four in date');
    settle(hand); settle(again);
    refusedJob(hand, /is now \$12 \(quoted \$11\)/, 'known issue 6: as Create order');
    setToday(15);
    refusedJob(again, /A job takes the whole line/, 'four of the ten are ordered');
    must(send(again), 'sent again as it was');
    must(schedule(again), 'known issue 28: in date again, so it goes as before');
    assert.equal(jobLines(again), '10@1200=12000');
    setToday(12);
  });

  step('R15: nothing is asked while the price has not moved, and a lower price today counts as moved', () => {
    setToday(12);
    const q = bookPasses('r15-same', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(q);
    raise(q, 100);
    assert.equal(lines(must(draw(q, 20), 'today is still $12').order_id), '20@12=240');
    const low = bookPasses('r15-lower', [['firm', [{ qty: 10 }]]], `${TODAY} + 5`);
    settle(low);
    raise(low, 100);
    setToday(9);
    refusedDraw(low, 100, /Set that line back to 10 and save\. Then order the rest at today's price \(\$9\)\./, 'today is $9');
    setToday(12);
  });

  step('R14: a Firm line whose booked quantity is zero does not keep an expired booking and its stock open', () => {
    setToday(12);
    const passes = [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10 }]]];
    const make = (tag, firmUnits) => {
      const q = bookPasses(tag, passes, `${TODAY} + 5`);
      settle(q);
      psql(`BEGIN; SET LOCAL session_replication_role = replica;
        UPDATE public.quote_items i SET total_units_needed = ${firmUnits} FROM public.quote_sections s
         WHERE s.id = i.section_id AND s.confidence = 'firm' AND i.quote_id = '${q}';
        INSERT INTO public.inventory_holds (product_id, customer_id, quantity, hold_type, source_id, created_by, is_active)
          SELECT '${product}', customer_id, 1, 'crop_program', id, '${REP}', true FROM public.quotes WHERE id = '${q}'; COMMIT;`);
      return q;
    };
    const [zero, some] = [make('r14-zero', 0), make('r14-some', 4)];
    nightlyFor(zero, some);
    const after = (q) => scalar(`SELECT q.status || '|' || (SELECT count(*) > 0 FROM public.inventory_holds h WHERE h.source_id = q.id AND h.is_active) FROM public.quotes q WHERE q.id = '${q}';`);
    assert.equal(after(some), 'sent|true', 'four gallons still Firm: open, with its stock');
    assert.equal(after(zero), 'expired|false', 'booked quantity zero: closed, its stock is freed');
  });

  // ---- ROLLBACK.
  {
    docker(['cp', REVERSE, `${NAME}:/tmp/dae-reverse.sql`]);
    // Sol r3 MED 13: the rollback refuses when a body or a trigger it would drop is not the one this migration made.
    // Each change is made and the script run in one transaction that is never committed.
    for (const [what, change] of [
      ['the trigger function was changed in place', `CREATE OR REPLACE FUNCTION public._orders_refuse_expired_quote_moved_price() RETURNS trigger
         LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $x$ BEGIN RETURN NEW; END; $x$;`],
      ['the price check was changed in place', `CREATE OR REPLACE FUNCTION public._expired_quote_moved_price(p_quote_id uuid, p_as_sent boolean DEFAULT false, p_quote public.quotes DEFAULT NULL, p_sent jsonb DEFAULT NULL, p_item uuid DEFAULT NULL) RETURNS text
         LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $x$ BEGIN RETURN NULL; END; $x$;`],
      ['the check on a raised line was changed in place', `CREATE OR REPLACE FUNCTION public._expired_quote_raised_line(p_quote_id uuid, p_for text DEFAULT 'order', p_quote public.quotes DEFAULT NULL, p_item uuid DEFAULT NULL) RETURNS text
         LANGUAGE sql STABLE SET search_path TO 'public', 'pg_temp' AS $x$ SELECT NULL::text; $x$;`],
      ['the job check was changed in place', `CREATE OR REPLACE FUNCTION public._jobs_refuse_expired_quote_price() RETURNS trigger
         LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $x$ BEGIN RETURN NEW; END; $x$;`],
      ['the job trigger is switched off', 'ALTER TABLE public.jobs DISABLE TRIGGER trg_jobs_refuse_expired_quote_price;'],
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
  assert.equal(scalar(`SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_jobs_refuse_expired_quote_price', 'trg_orders_refuse_expired_quote_moved_price', 'trg_quotes_refuse_accept_expired_moved_price', 'trg_order_items_refuse_expired_quote_moved_price');`),
    '0', 'the order, accept, order line and job triggers are gone');
  assert.equal(headerGrants(), 'orders.booking_draw,orders.customer_id,orders.id,orders.quote_id,quotes.id,insert orders.booking_draw', 'the column grants are given back');
  const back2 = bookPasses('back2', [['maybe', [{ qty: 10 }]], ['firm', [{ qty: 10, price: 10 }]]], `${TODAY} + 5`);
  assert.equal(lines(must(draw(back2, 10), 'after rollback, Maybe above Firm').order_id), '10@18=180', 'rolled back: page order again');
  setToday(12);
  const nightBack = book('nightback', 10, `${TODAY} + 5`);
  settle(nightBack);
  nightlyFor(nightBack);
  assert.equal(scalar(`SELECT status FROM public.quotes WHERE id = '${nightBack}';`), 'expired', 'rolled back: the nightly job closes a Firm booking again');
  console.log('[dae] rollback removes both refusals, the check and the two new functions, and restores page order; a second rollback is refused');
  assert.deepEqual(failures, [], 'round-3 cases failed');
  console.log('BOOKING_DRAW_AFTER_EXPIRY_PROOF_PASS');
} finally {
  if (REUSE) console.log(`[dae] left ${NAME} running (UNDO_PATHS_REUSE=1)`);
  else removeContainer();
}
