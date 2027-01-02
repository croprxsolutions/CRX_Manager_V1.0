// T1.1 | Firm / Maybe / Just quoting per quote line, changed without a re-send.
// Real PostgreSQL, synthetic data only: node scripts/smoke/prove-quote-line-level-real-schema.mjs
// Builds a disposable Docker database from every migration before the candidate, proves the candidate
// is missing there (red), applies it as one message, then proves each rule (green) and the rollback.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER = `crx-qll-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, docker, ROOT, applyAsOneMessage } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270502100000_quote_line_level.sql';
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'quote-line-level-reverse.sql');
const { admin: ADMIN, rep: REP, driver: DRIVER } = USERS;
const RUN = Date.now().toString(36);
// Need dates sit in next year, so the seeded holds have not expired whenever this runs (Sol r7 LOW 16).
const Y = Number(process.env.QLL_YEAR) || new Date().getFullYear() + 1;
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const as = (uid) => `BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated;`;
let keyN = 0;
const key = (t) => `qll-${RUN}-${t}-${(keyN += 1)}`;

function applyText(name, text) {
  const local = path.join(tmpdir(), `qll-${RUN}-${name}`);
  writeFileSync(local, text);
  docker(['cp', local, `${NAME}:/tmp/qll-${RUN}-${name}`]);
  unlinkSync(local);
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1',
    '-f', `/tmp/qll-${RUN}-${name}`], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
function rpc(uid, call) {
  const r = psql(`${as(uid)} SELECT ${call}; COMMIT;`, { allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const row = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).at(-1);
  return { ok: r.status === 0, out, json: r.status === 0 && row ? JSON.parse(row) : null };
}
const must = (res, what) => { assert.ok(res.ok, `${what} failed:\n${res.out}`); return res.json; };
const refused = (res, code, what) => { assert.equal(res.ok, false, `${what} was not refused`); assert.match(res.out, new RegExp(code), what); };

const products = [];
function seedProducts() {
  const rows = [];
  for (let i = 0; i < 8; i += 1) {
    const id = randomUUID();
    products.push(id);
    rows.push(`('${id}', '[QLL ${RUN}] Product ${i + 1}', 'gal', 3.00, 12.00, 'Gal', 'liquid')`);
  }
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form) VALUES ${rows.join(',')};
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      SELECT unnest(ARRAY['${products.join("','")}']::uuid[]), 'Main Warehouse', 100, 0, 'Gal';
    COMMIT;`);
}

/** A sent booking: one section at `conf`, one line of 10 gal per product in `prods`. */
function book(tag, conf, prods = products, rep = REP) {
  const farm = randomUUID();
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${farm}', 'ZZ ${tag} Farms (fake)');`);
  const quote = { quote_number: `QLL-${RUN}-${tag}`, status: 'draft', tier: 1, commission_split: { splits: [] },
    customer_id: farm, is_planned: false, section_ids_v1: true };
  const sections = [{ section_name: 'Corn program', sort_order: 0, needed_by_date: `${Y}-05-01`, ...(conf ? { confidence: conf } : {}),
    items: prods.map((p, i) => ({ product_id: p, sort_order: i, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' })) }];
  const q = must(rpc(rep, `public.save_quote(NULL, ${lit(quote)}, ${lit(sections)}, '${rep}', '${key(tag)}')`), `create ${tag}`).quote_id;
  must(rpc(rep, `public.create_quote_version('${q}', '${rep}', 'presented', '${key('send')}',
    (SELECT row_version FROM public.quotes WHERE id = '${q}'))`), `send ${tag}`);
  return q;
}
const lineIds = (q) => scalar(`SELECT string_agg(id::text, ',' ORDER BY sort_order) FROM public.quote_items WHERE quote_id = '${q}';`).split(',');
const rowVersion = (q) => scalar(`SELECT row_version FROM public.quotes WHERE id = '${q}';`);
const setLevels = (uid, q, levels, k = key('lvl'), rv = rowVersion(q)) =>
  rpc(uid, `public.set_quote_line_levels('${q}', ${lit(levels)}, '${uid}', '${k}', ${rv})`);
/** Held products of a booking, as "product number:qty" in product order. */
const holds = (q) => scalar(`SELECT COALESCE(string_agg(regexp_replace(p.product_name, '^.* ', '') || ':' || trim_scale(h.quantity), ','
    ORDER BY p.product_name), '') FROM public.inventory_holds h JOIN public.products p ON p.id = h.product_id
  WHERE h.is_active AND h.hold_type = 'crop_program' AND h.source_id = '${q}';`);
const prices = (q) => scalar(`SELECT string_agg(trim_scale(price_per_unit)::text, ',' ORDER BY sort_order) FROM public.quote_items WHERE quote_id = '${q}';`);
const versions = (q) => scalar(`SELECT count(*) FROM public.quote_versions WHERE quote_id = '${q}';`);
const status = (q) => scalar(`SELECT status FROM public.quotes WHERE id = '${q}';`);

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  seedProducts();

  // ---- RED: before the candidate there is no way to set a line's level on a sent quote.
  const red = book('red', 'maybe');
  refused(setLevels(REP, red, []), 'set_quote_line_levels', 'before the candidate');
  console.log('[qll] red: set_quote_line_levels does not exist before the candidate');

  const applied = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.equal(applied.status, 0, `${applied.stdout}\n${applied.stderr}`);
  const again = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.notEqual(again.status, 0, 'a second apply is refused');
  assert.match(`${again.stdout}${again.stderr}`, /QUOTE_LINE_LEVEL_PREFLIGHT/);
  console.log('[qll] candidate applied as one message; a second apply refused');

  // ---- 8-line Maybe program; the grower commits to 4.
  const q = book('program', 'maybe');
  const ids = lineIds(q);
  const [v0, p0, rv0] = [versions(q), prices(q), Number(rowVersion(q))];
  assert.equal(holds(q), '', 'a Maybe section holds nothing');
  const k1 = key('four');
  const r1 = must(setLevels(REP, q, ids.slice(0, 4).map((item_id) => ({ item_id, level: 'firm' })), k1), 'set 4 firm');
  assert.equal(r1.changed, 4);
  assert.equal(holds(q), '1:10,2:10,3:10,4:10', 'only the 4 Firm lines hold stock');
  assert.equal(status(q), 'sent', 'still sent: no revise');
  assert.equal(versions(q), v0, 'no re-send');
  assert.equal(prices(q), p0, 'prices unchanged');
  assert.equal(Number(r1.row_version), rv0 + 1, 'row version moves once');
  assert.equal(scalar(`SELECT count(*) FROM public.quote_section_confidence_changes WHERE quote_id = '${q}' AND source = 'line';`), '4');
  // Retry with the same key replays: nothing changes twice.
  const replay = must(setLevels(REP, q, ids.slice(0, 4).map((item_id) => ({ item_id, level: 'firm' })), k1, rv0), 'replay');
  assert.deepEqual(replay, r1, 'replay returns the first answer');
  assert.equal(rowVersion(q), String(rv0 + 1));
  assert.equal(scalar(`SELECT count(*) FROM public.quote_section_confidence_changes WHERE quote_id = '${q}' AND source = 'line';`), '4');
  console.log('[qll] 4 of 8 set Firm: holds only those 4, still sent, no new version, prices unchanged; retry replays');

  // Firm → Maybe releases its hold; Maybe → Firm takes one.
  must(setLevels(REP, q, [{ item_id: ids[3], level: 'maybe' }, { item_id: ids[4], level: 'firm' }]), 'move one each way');
  assert.equal(holds(q), '1:10,2:10,3:10,5:10');
  // Just quoting on a line inside a Firm section, and "set all" back to the section level.
  const fq = book('firmsec', 'firm', products.slice(0, 2));
  const fids = lineIds(fq);
  must(setLevels(REP, fq, [{ item_id: fids[1], level: 'none' }]), 'just quoting in a firm section');
  assert.equal(holds(fq), '1:10');
  must(setLevels(REP, fq, [{ item_id: fids[1], level: null }]), 'back to the section level');
  assert.equal(holds(fq), '1:10,2:10');
  console.log('[qll] Firm→Maybe releases, Maybe→Firm holds, Just quoting overrides a Firm section, null = section level');

  // Stale page, bad input, closed booking.
  refused(setLevels(REP, q, [{ item_id: ids[5], level: 'firm' }], key('stale'), rv0), 'QUOTE_STALE_WRITE', 'stale row version');
  refused(setLevels(REP, q, [{ item_id: ids[5], level: 'likely' }]), 'CONFIDENCE_INVALID', 'unknown level');
  refused(setLevels(REP, q, [{ item_id: fids[0], level: 'firm' }]), 'QUOTE_LINE_NOT_ON_QUOTE', 'a line of another quote');
  const cancelled = book('cancelled', 'maybe', products.slice(0, 1));
  psql(`UPDATE public.quotes SET status = 'cancelled' WHERE id = '${cancelled}';`);
  refused(setLevels(REP, cancelled, [{ item_id: lineIds(cancelled)[0], level: 'firm' }]), 'BOOKING_CLOSED', 'cancelled quote');

  // Roles: another rep revises instead; a driver never.
  const rep2 = randomUUID();
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${rep2}', 'qll-rep2@example.invalid', '{"full_name":"[QLL] Rep 2","role":"sales_rep"}'::jsonb);`);
  refused(setLevels(rep2, q, [{ item_id: ids[5], level: 'firm' }]), 'CONFIDENCE_VIA_REVISE', 'another rep');
  refused(setLevels(DRIVER, q, [{ item_id: ids[5], level: 'firm' }]), 'denied|42501', 'driver');
  must(setLevels(ADMIN, q, [{ item_id: ids[5], level: 'firm' }]), 'admin');
  must(setLevels(REP, q, [{ item_id: ids[5], level: 'maybe' }]), 'own rep');
  console.log('[qll] stale page, bad level, foreign line, cancelled quote refused; other rep → revise; driver refused; admin and own rep allowed');

  // A drawn line cannot change level.
  must(rpc(REP, `public.draw_down_quote('${q}', '[{"product_id": "${products[0]}", "quantity": 4}]'::jsonb, '${REP}', '${key('draw')}', NULL,
    (SELECT row_version FROM public.quotes WHERE id = '${q}'))`), 'draw 4 of product 1');
  refused(setLevels(REP, q, [{ item_id: ids[0], level: 'maybe' }]), 'LINE_ALREADY_DRAWN', 'drawn line');
  assert.equal(holds(q), '1:6,2:10,3:10,5:10', 'the draw came off the Firm line');
  refused(setLevels(REP, q, [{ item_id: ids[2], level: 'firm' }, { item_id: ids[2], level: 'maybe' }]), 'CONFIDENCE_INVALID', 'a line twice');
  refused(setLevels(REP, q, [{ item_id: ids[2], level: 'firm' }, { item_id: ids[2].toUpperCase(), level: 'maybe' }]), 'CONFIDENCE_INVALID',
    'a line twice in two letter cases');
  console.log('[qll] a drawn line is refused; the draw came off the Firm line; a line listed twice is refused');

  // Attack run (MED): making another line of the product Firm must not move the draw off the ordered line.
  const split = randomUUID();
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${split}', 'ZZ split Farms (fake)');`);
  const twoSections = [
    { section_name: 'Early', sort_order: 0, needed_by_date: `${Y}-04-01`, confidence: 'firm',
      items: [{ product_id: products[3], sort_order: 0, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }] },
    { section_name: 'Late', sort_order: 1, needed_by_date: `${Y}-06-01`, confidence: 'maybe',
      items: [{ product_id: products[3], sort_order: 0, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }] }];
  const sq = must(rpc(REP, `public.save_quote(NULL, ${lit({ quote_number: `QLL-${RUN}-split`, status: 'draft', tier: 1, commission_split: { splits: [] },
    customer_id: split, is_planned: false, section_ids_v1: true })}, ${lit(twoSections)}, '${REP}', '${key('split')}')`), 'two-section booking').quote_id;
  must(rpc(REP, `public.create_quote_version('${sq}', '${REP}', 'presented', '${key('send')}', (SELECT row_version FROM public.quotes WHERE id = '${sq}'))`), 'send split');
  const [early, late] = scalar(`SELECT string_agg(qi.id::text, ',' ORDER BY qs.sort_order) FROM public.quote_items qi
    JOIN public.quote_sections qs ON qs.id = qi.section_id WHERE qi.quote_id = '${sq}';`).split(',');
  must(rpc(REP, `public.draw_down_quote('${sq}', '[{"product_id": "${products[3]}", "quantity": 4}]'::jsonb, '${REP}', '${key('draw')}', NULL,
    (SELECT row_version FROM public.quotes WHERE id = '${sq}'))`), 'draw 4 from the split booking');
  assert.equal(scalar(`SELECT quote_item_id FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id WHERE o.quote_id = '${sq}';`), early);
  refused(setLevels(REP, sq, [{ item_id: late, level: 'firm' }, { item_id: early, level: 'maybe' }]), 'LINE_ALREADY_DRAWN', 'bypass in one call');
  // Taha, 23 Dec: making the later line Firm would move the draw onto it (Firm first, latest first), so it is refused.
  refused(setLevels(REP, sq, [{ item_id: late, level: 'firm' }]), 'LINE_DRAW_WOULD_MOVE', 'a change that moves the draw');
  assert.equal(scalar(`SELECT string_agg(COALESCE(confidence, '-'), ',') FROM public.quote_items WHERE quote_id = '${sq}';`), '-,-', 'nothing changed');
  console.log('[qll] the ordered line keeps its level; a change that would move the draw onto another line is refused');

  // Short stock: warn with the other grower's name, never block.
  const other = book('other', 'firm', [products[6]]);
  psql(`UPDATE public.inventory SET quantity_available = 12 WHERE product_id = '${products[6]}';`);
  const warn = must(setLevels(REP, q, [{ item_id: ids[6], level: 'firm' }]), 'short stock');
  assert.equal(warn.warnings.length, 1);
  assert.equal(warn.warnings[0].product_id, products[6]);
  assert.deepEqual(warn.warnings[0].other_customers, ['ZZ other Farms (fake)']);
  assert.ok(holds(q).includes('7:10'), 'saved anyway');
  assert.ok(holds(other).includes('7:10'));
  console.log('[qll] short stock: saved, warning names the other grower');

  // Purchasing plan counts the line level: product 2 is committed, product 8 is shown.
  // The class of this booking's demand rows for one product (each product object carries product_id and rows).
  const cls = (pid) => scalar(`${as(ADMIN)} SELECT COALESCE(string_agg(DISTINCT r->>'class', ','), '') FROM jsonb_path_query(public.get_purchasing_plan(6), '$.**') x,
      jsonb_array_elements(x->'rows') r
    WHERE jsonb_typeof(x) = 'object' AND x->>'product_id' = '${pid}' AND jsonb_typeof(x->'rows') = 'array' AND r->>'quote_id' = '${q}'; COMMIT;`);
  assert.equal(cls(products[1]), 'committed');
  assert.equal(cls(products[7]), 'shown');
  console.log('[qll] Purchasing plan: Firm line committed, Maybe line shown');

  // A later save of the revised quote keeps every line's level.
  const before = scalar(`SELECT string_agg(COALESCE(confidence, '-'), ',' ORDER BY sort_order) FROM public.quote_items WHERE quote_id = '${q}';`);
  const b = JSON.parse(scalar(`SELECT jsonb_build_object(
      'quote', jsonb_build_object('quote_number', quote_number, 'status', 'revised', 'tier', tier, 'commission_split', commission_split,
        'customer_id', customer_id, 'is_planned', is_planned, 'valid_days', valid_days, 'row_version_expected', row_version, 'section_ids_v1', true),
      'sections', (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'section_name', s.section_name, 'sort_order', s.sort_order,
          'needed_by_date', s.needed_by_date, 'confidence', s.confidence,
          'items', (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'product_id', i.product_id, 'sort_order', i.sort_order,
              'calc_mode', i.calc_mode, 'total_units_needed', i.total_units_needed, 'unit_size', i.unit_size) ORDER BY i.sort_order)
            FROM public.quote_items i WHERE i.section_id = s.id))) FROM public.quote_sections s WHERE s.quote_id = q.id))
    FROM public.quotes q WHERE q.id = '${q}';`));
  must(rpc(REP, `public.save_quote('${q}', ${lit(b.quote)}, ${lit(b.sections)}, '${REP}', '${key('save')}')`), 'revise save');
  assert.equal(scalar(`SELECT string_agg(COALESCE(confidence, '-'), ',' ORDER BY sort_order) FROM public.quote_items WHERE quote_id = '${q}';`), before);
  // A line of the same product sent back without its id: save_quote reuses the prior line's id, so it keeps its level.
  const b2 = JSON.parse(JSON.stringify(b));
  b2.quote.row_version_expected = Number(rowVersion(q));
  delete b2.sections[0].items[5].id;
  must(rpc(REP, `public.save_quote('${q}', ${lit(b2.quote)}, ${lit(b2.sections)}, '${REP}', '${key('save2')}')`), 'save with a re-added line');
  assert.equal(scalar(`SELECT string_agg(COALESCE(confidence, '-'), ',' ORDER BY sort_order) FROM public.quote_items WHERE quote_id = '${q}';`),
    before);
  console.log('[qll] a revise save keeps the line levels, also for a same-product line sent back without its id');

  // Luna r1: the warning counts the booking's whole Firm need of the product, not only the line just moved.
  const dupFarm = randomUUID();
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${dupFarm}', 'ZZ dup Farms (fake)');
    UPDATE public.inventory SET quantity_available = 15 WHERE product_id = '${products[5]}';`);
  const dupSections = ['firm', 'maybe'].map((c, i) => ({ section_name: `Pass ${i}`, sort_order: i, needed_by_date: `${Y}-0${4 + i}-01`, confidence: c,
    items: [{ product_id: products[5], sort_order: 0, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }] }));
  const dq = must(rpc(REP, `public.save_quote(NULL, ${lit({ quote_number: `QLL-${RUN}-dup`, status: 'draft', tier: 1, commission_split: { splits: [] },
    customer_id: dupFarm, is_planned: false, section_ids_v1: true })}, ${lit(dupSections)}, '${REP}', '${key('dup')}')`), 'dup booking').quote_id;
  must(rpc(REP, `public.create_quote_version('${dq}', '${REP}', 'presented', '${key('send')}', (SELECT row_version FROM public.quotes WHERE id = '${dq}'))`), 'send dup');
  const dupLate = scalar(`SELECT qi.id FROM public.quote_items qi JOIN public.quote_sections qs ON qs.id = qi.section_id
    WHERE qi.quote_id = '${dq}' AND qs.sort_order = 1;`);
  const dupRes = must(setLevels(REP, dq, [{ item_id: dupLate, level: 'firm' }]), 'second line of the product Firm');
  assert.equal(dupRes.warnings.length, 1, JSON.stringify(dupRes));
  assert.equal(Number(dupRes.warnings[0].short_by), 5, '20 Firm against 15 on hand');
  console.log('[qll] short-stock warning counts every Firm line of the product on the booking');

  // Rollover keeps the section's level (Mason rule 9); next season's lines start at it (Taha, 23 Dec).
  const roll = book('roll', 'maybe', products.slice(0, 3));
  const rids = lineIds(roll);
  must(setLevels(REP, roll, [{ item_id: rids[0], level: 'firm' }, { item_id: rids[1], level: 'none' }]), 'roll levels');
  // Taha, 23 Dec (Sol r4 HIGH 1/2): a booking with a line set apart from its section does not roll over; once every
  // line follows its section again, it does.
  refused(rpc(REP, `public.rollover_quote_to_season('${roll}', ${Y + 1}, '${REP}', '${key('roll-mixed')}')`), 'ROLLOVER_LINES_OFF_SECTION', 'rollover of a mixed section');
  assert.equal(scalar(`SELECT count(*) FROM public.quote_rollover_sources WHERE source_quote_id = '${roll}';`), '0', 'nothing rolled over');
  must(setLevels(REP, roll, [{ item_id: rids[0], level: null }, { item_id: rids[1], level: 'maybe' }]), 'lines follow the section again');
  const rolled = must(rpc(REP, `public.rollover_quote_to_season('${roll}', ${Y + 1}, '${REP}', '${key('roll')}')`), 'rollover').quote_id;
  assert.equal(scalar(`SELECT string_agg(COALESCE(confidence, '-'), ',' ORDER BY sort_order) FROM public.quote_items WHERE quote_id = '${rolled}';`),
    '-,-,-', 'next season\'s lines start at their section\'s level');
  assert.equal(scalar(`SELECT count(*) FROM public.quote_section_confidence_changes WHERE quote_id = '${rolled}' AND item_id IS NOT NULL;`),
    '0', 'no line history on the new draft');
  console.log('[qll] rollover: next season\'s lines start at their section\'s level');

  // Sol r1 HIGH 1, r2 HIGH 2/3, r3 HIGH 1 (Taha, 23 Dec): a rolled-over booking's lines follow their sections until
  // its first Send, which checks section levels against what is left on the old booking; after it, lines can change.
  assert.equal(scalar(`SELECT COALESCE(copied_firm->>'${products[0]}', 'none') FROM public.quote_rollover_sources WHERE quote_id = '${rolled}';`), 'none');
  const rolledLine = lineIds(rolled)[0];
  refused(setLevels(REP, rolled, [{ item_id: rolledLine, level: 'firm' }]), 'ROLLOVER_LEVELS_AFTER_SEND', 'a line level on a rolled-over draft');
  assert.equal(scalar(`SELECT count(*) FROM public.quote_items WHERE quote_id = '${rolled}' AND confidence IS NOT NULL;`), '0', 'nothing changed');
  must(rpc(REP, `public.create_quote_version('${rolled}', '${REP}', 'presented', '${key('rsend')}', (SELECT row_version FROM public.quotes WHERE id = '${rolled}'))`), 'first Send of the rolled-over booking');
  must(setLevels(REP, rolled, [{ item_id: rolledLine, level: 'firm' }]), 'a line level after the first Send');
  console.log('[qll] rolled-over booking: line levels wait for its first Send');

  // Sol r1 HIGH 2: a job draw comes off its section's Firm or Maybe lines, never a Just quoting line.
  const jq = book('job', 'maybe', [products[2], products[2]]);
  const [jNone, jFirm] = lineIds(jq);
  must(setLevels(REP, jq, [{ item_id: jNone, level: 'none' }, { item_id: jFirm, level: 'firm' }]), 'job booking levels');
  const job = randomUUID();
  psql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, quote_id, quote_section_id)
      SELECT '${job}', 'QLL-${RUN}-J', customer_id, (now() AT TIME ZONE 'America/Chicago')::date + 7, id,
             (SELECT id FROM public.quote_sections WHERE quote_id = '${jq}') FROM public.quotes WHERE id = '${jq}';
    INSERT INTO public.job_product_draws (job_id, quote_id, product_id, quantity_drawn) VALUES ('${job}', '${jq}', '${products[2]}', 10);`);
  assert.equal(scalar(`SELECT string_agg(trim_scale(remaining)::text, ',' ORDER BY item_id = '${jNone}' DESC)
    FROM public._booking_line_remaining('${jq}');`), '10,0', 'the job takes the Firm line; the Just quoting line is untouched');
  // Sol r2 HIGH 4: making the earlier line Maybe would move the job's draw onto it and re-hold the Firm line: refused.
  refused(setLevels(REP, jq, [{ item_id: jNone, level: 'maybe' }]), 'LINE_DRAW_WOULD_MOVE', 'a change that moves a job draw');
  console.log('[qll] a job draw comes off the Firm line, not the Just quoting one, and no change moves it');

  // Sol r1 HIGH 3: a booking with a Firm line is not expired by the nightly sweep; an all-Maybe one still is.
  const exp = book('exp', 'maybe', [products[2]]);
  const expControl = book('expc', 'maybe', [products[2]]);
  must(setLevels(REP, exp, [{ item_id: lineIds(exp)[0], level: 'firm' }]), 'exp line Firm');
  psql(`UPDATE public.quotes SET expires_at = CURRENT_DATE - 1 WHERE id IN ('${exp}', '${expControl}');`);
  psql(`SELECT public.auto_expire_quotes(NULL);`);
  assert.equal(status(exp), 'sent', 'a booking with a Firm line stays open');
  assert.equal(status(expControl), 'expired', 'an all-Maybe booking past its date expires');
  console.log('[qll] nightly expiry leaves a booking with a Firm line open');

  // Sol r1 HIGH 4: after an admin moves the booking to another rep, its creator no longer changes levels.
  const moved = book('moved', 'maybe', [products[2]]);
  psql(`UPDATE public.quotes SET salesman_id = '${rep2}' WHERE id = '${moved}';`);
  refused(setLevels(REP, moved, [{ item_id: lineIds(moved)[0], level: 'firm' }]), 'CONFIDENCE_VIA_REVISE', 'creator after reassignment');
  must(setLevels(rep2, moved, [{ item_id: lineIds(moved)[0], level: 'firm' }]), 'the saved rep');
  console.log('[qll] the saved rep changes levels; the creator does not once the booking is reassigned');

  // Sol r1 HIGH 6: a copy in a new section starts at its section's level, even when save reuses the removed line's id.
  const cp = book('copy', 'maybe', [products[2]]);
  const cpLine = lineIds(cp)[0];
  must(setLevels(REP, cp, [{ item_id: cpLine, level: 'firm' }]), 'copy source Firm');
  const cpQuote = JSON.parse(scalar(`SELECT jsonb_build_object('quote_number', quote_number, 'status', 'revised', 'tier', tier,
      'commission_split', commission_split, 'customer_id', customer_id, 'is_planned', is_planned, 'valid_days', valid_days,
      'row_version_expected', row_version, 'section_ids_v1', true) FROM public.quotes WHERE id = '${cp}';`));
  const cpSections = [{ section_name: 'Corn program (copy)', sort_order: 0, needed_by_date: `${Y}-05-01`, confidence: 'maybe',
    items: [{ product_id: products[2], sort_order: 0, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }] }];
  must(rpc(REP, `public.save_quote('${cp}', ${lit(cpQuote)}, ${lit(cpSections)}, '${REP}', '${key('copy')}')`), 'save the copy alone');
  assert.equal(scalar(`SELECT string_agg(COALESCE(confidence, '-'), ',') FROM public.quote_items WHERE quote_id = '${cp}';`), '-',
    'the copy takes its section\'s level');
  assert.equal(holds(cp), '', 'and holds nothing');
  console.log('[qll] a copy in a new section starts at its section\'s level');

  // Sol r1 HIGH 9: the warning uses the warehouse balance: prebooked orders count, an expired hold does not.
  const tight = randomUUID();
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${tight}', '[QLL ${RUN}] Product 9', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size) VALUES ('${tight}', 'Main Warehouse', 10, 8, 'Gal');
    INSERT INTO public.inventory_holds (id, product_id, customer_id, quantity, hold_type, source_id, created_by, is_active, expires_at)
      SELECT gen_random_uuid(), '${tight}', customer_id, 50, 'crop_program', id, '${ADMIN}', true, CURRENT_DATE - 30 FROM public.quotes WHERE id = '${other}';
    COMMIT;`);
  const tq = book('tight', 'maybe', [tight]);
  const tw = must(setLevels(REP, tq, [{ item_id: lineIds(tq)[0], level: 'firm' }]), 'tight product Firm');
  assert.equal(tw.warnings.length, 1, JSON.stringify(tw));
  assert.equal(Number(tw.warnings[0].short_by), 8, '10 Firm against 10 on hand less 8 prebooked; the expired hold reserves nothing');
  assert.deepEqual(tw.warnings[0].other_customers, [], 'an expired hold names nobody');
  console.log('[qll] the warning counts prebooked orders and ignores expired holds');

  // Sol r2 HIGH 1: a rep whose Quotes page is switched off is refused.
  psql(`${as(ADMIN)} UPDATE public.profiles SET denied_pages = ARRAY['quotes'] WHERE id = '${rep2}'; COMMIT;`);
  refused(setLevels(rep2, moved, [{ item_id: lineIds(moved)[0], level: 'maybe' }]), 'CONFIDENCE_VIA_REVISE', 'rep without the Quotes page');
  psql(`${as(ADMIN)} UPDATE public.profiles SET denied_pages = '{}' WHERE id = '${rep2}'; COMMIT;`);
  // Sol r2 HIGH 6: stock at another location does not hide a Main Warehouse shortfall.
  const away = randomUUID();
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${away}', '[QLL ${RUN}] Product 10', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${away}', 'Main Warehouse', 0, 0, 'Gal'), ('${away}', 'North Shed', 100, 0, 'Gal');
    COMMIT;`);
  const aq = book('away', 'maybe', [away]);
  const aw = must(setLevels(REP, aq, [{ item_id: lineIds(aq)[0], level: 'firm' }]), 'away product Firm');
  assert.equal(aw.warnings.length, 1, JSON.stringify(aw));
  console.log('[qll] a rep without the Quotes page is refused; the warning counts Main Warehouse only');

  // Sol r1 MED 23: a request that changes nothing moves no version and rebuilds no hold.
  const rvNoop = rowVersion(tq);
  assert.equal(must(setLevels(REP, tq, [{ item_id: lineIds(tq)[0], level: 'firm' }]), 'no-op').changed, 0);
  assert.equal(rowVersion(tq), rvNoop, 'no version bump');
  console.log('[qll] a request that changes nothing leaves the booking alone');

  // Sol r4 MED 4: a line quoted in another unit than its stock unit does not go Firm. MED 12: a Firm line on a draft
  // (which holds nothing yet) still warns when stock is short.
  const unitP = randomUUID();
  const draftP = randomUUID();
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${unitP}', '[QLL ${RUN}] Product 11', 'gal', 3.00, 12.00, 'Gal', 'liquid'),
             ('${draftP}', '[QLL ${RUN}] Product 12', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${unitP}', 'Main Warehouse', 0, 0, 'Gal'), ('${draftP}', 'Main Warehouse', 4, 0, 'Gal');
    COMMIT;`);
  const uq = book('unit', 'maybe', [unitP]);
  // An older line whose stored unit no longer matches the stock unit (the catalog guards a unit change itself).
  psql(`UPDATE public.quote_items SET unit_size = 'lb' WHERE quote_id = '${uq}';`);
  refused(setLevels(REP, uq, [{ item_id: lineIds(uq)[0], level: 'firm' }]), 'LINE_UNIT_CHECK', 'a line in another unit than its stock unit');
  const dFarm = randomUUID();
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${dFarm}', 'ZZ draft Farms (fake)');`);
  const dq2 = must(rpc(REP, `public.save_quote(NULL, ${lit({ quote_number: `QLL-${RUN}-draft`, status: 'draft', tier: 1, commission_split: { splits: [] },
    customer_id: dFarm, is_planned: false, section_ids_v1: true })}, ${lit([{ section_name: 'Pass', sort_order: 0, needed_by_date: `${Y}-05-01`, confidence: 'maybe',
    items: [{ product_id: draftP, sort_order: 0, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }] }])}, '${REP}', '${key('draft')}')`), 'draft').quote_id;
  const dw = must(setLevels(REP, dq2, [{ item_id: lineIds(dq2)[0], level: 'firm' }]), 'Firm on a draft');
  assert.equal(dw.warnings.length, 1, JSON.stringify(dw));
  assert.equal(Number(dw.warnings[0].short_by), 6, '10 Firm against 4 on hand');
  console.log('[qll] a line in another unit does not go Firm; a Firm line on a draft warns when stock is short');

  // Sol r5 HIGH 2: a turned-off product takes no new Firm line. MED 4: a finished booking with a line set apart from its
  // section still rolls over (it starts blank).
  const offP = randomUUID();
  psql(`BEGIN; ALTER TABLE public.products DISABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.products (id, product_name, unit_size, current_cost, tier1_price, inventory_unit, product_form)
      VALUES ('${offP}', '[QLL ${RUN}] Product 13', 'gal', 3.00, 12.00, 'Gal', 'liquid');
    ALTER TABLE public.products ENABLE TRIGGER trigger_y_require_governed_product_pricing;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${offP}', 'Main Warehouse', 100, 0, 'Gal');
    COMMIT;`);
  const oq = book('off', 'maybe', [offP]);
  psql(`${as(ADMIN)} SELECT set_config('app.product_active_rpc', 'on', true); UPDATE public.products SET is_active = false WHERE id = '${offP}'; COMMIT;`);
  refused(setLevels(REP, oq, [{ item_id: lineIds(oq)[0], level: 'firm' }]), 'LINE_PRODUCT_INACTIVE', 'a turned-off product');
  psql(`${as(ADMIN)} SELECT set_config('app.product_active_rpc', 'on', true); UPDATE public.products SET is_active = true WHERE id = '${offP}'; COMMIT;`);
  must(setLevels(REP, oq, [{ item_id: lineIds(oq)[0], level: 'firm' }]), 'Firm once the product is on again');
  psql(`${as(ADMIN)} UPDATE public.quotes SET status = 'expired' WHERE id = '${oq}'; COMMIT;`);
  const oRolled = must(rpc(REP, `public.rollover_quote_to_season('${oq}', ${Y + 1}, '${REP}', '${key('roll-finished')}')`), 'rollover of a finished booking').quote_id;
  assert.equal(scalar(`SELECT string_agg(COALESCE(confidence, '-'), ',') FROM public.quote_items WHERE quote_id = '${oRolled}';`), '-');
  console.log('[qll] a turned-off product does not go Firm; a finished booking with a Firm line rolls over blank');

  // ---- Taha, 24 Dec (Sol r6; r7 HIGH 3 and 4). Each case reports on its own line, so one run shows every result.
  const failed = [];
  const check = (name, fn) => {
    try { fn(); console.log(`[qll] ok: ${name}`); } catch (e) { failed.push(name); console.log(`[qll] FAILED: ${name}: ${String(e.message).split('\n')[0]}`); }
  };
  const levels = (qid) => scalar(`SELECT string_agg(COALESCE(confidence, '-'), ',' ORDER BY sort_order) FROM public.quote_items WHERE quote_id = '${qid}';`);
  const heldFor = (qid) => scalar(`SELECT COALESCE(string_agg(DISTINCT c.farm_name, ','), '') FROM public.inventory_holds h JOIN public.customers c ON c.id = h.customer_id
    WHERE h.is_active AND h.hold_type = 'crop_program' AND h.source_id = '${qid}';`);
  /** The booking as its screen would send it back on a revise save, optionally for another grower. */
  const revise = (qid, newFarmTag) => {
    const p = JSON.parse(scalar(`SELECT jsonb_build_object(
        'quote', jsonb_build_object('quote_number', quote_number, 'status', 'revised', 'tier', tier, 'commission_split', commission_split,
          'customer_id', customer_id, 'is_planned', is_planned, 'valid_days', valid_days, 'row_version_expected', row_version, 'section_ids_v1', true),
        'sections', (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'section_name', s.section_name, 'sort_order', s.sort_order,
            'needed_by_date', s.needed_by_date, 'confidence', s.confidence,
            'items', (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'product_id', i.product_id, 'sort_order', i.sort_order,
                'calc_mode', i.calc_mode, 'total_units_needed', i.total_units_needed, 'unit_size', i.unit_size) ORDER BY i.sort_order)
              FROM public.quote_items i WHERE i.section_id = s.id))) FROM public.quote_sections s WHERE s.quote_id = q.id))
      FROM public.quotes q WHERE q.id = '${qid}';`));
    if (newFarmTag) {
      p.quote.customer_id = randomUUID();
      psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${p.quote.customer_id}', 'ZZ ${newFarmTag} Farms (fake)');`);
    }
    return p;
  };
  const saveRevised = (qid, p, what) => must(rpc(REP, `public.save_quote('${qid}', ${lit(p.quote)}, ${lit(p.sections)}, '${REP}', '${key('cust')}')`), what);
  const rollOver = (qid, what) => must(rpc(REP, `public.rollover_quote_to_season('${qid}', ${Y + 1}, '${REP}', '${key('roll8')}')`), what).quote_id;
  const send = (qid, what) => must(rpc(REP, `public.create_quote_version('${qid}', '${REP}', 'presented', '${key('send8')}',
    (SELECT row_version FROM public.quotes WHERE id = '${qid}'))`), what);

  // Rule 1: a save that changes the booking's customer leaves no line its own level, before holds are rebuilt.
  const kept = book('kept', 'maybe', products.slice(0, 2));
  must(setLevels(REP, kept, [{ item_id: lineIds(kept)[0], level: 'firm' }]), 'kept: line 1 Firm');
  check('(c) a save for the same customer keeps the line\'s level and its hold', () => {
    saveRevised(kept, revise(kept), 'same-customer save');
    assert.equal(levels(kept), 'firm,-');
    assert.equal(holds(kept), '1:10');
    assert.equal(heldFor(kept), 'ZZ kept Farms (fake)');
  });
  check('(b) a kept Firm line in a Maybe section, customer changed: the line follows its section, nothing held', () => {
    saveRevised(kept, revise(kept, 'kept-new'), 'customer-change save');
    assert.equal(levels(kept), '-,-', 'no line keeps its own level');
    assert.equal(holds(kept), '', 'the new grower holds nothing');
    assert.equal(scalar(`SELECT count(*) FROM public.quote_section_confidence_changes WHERE quote_id = '${kept}'
      AND item_id = '${lineIds(kept)[0]}' AND from_level = 'firm' AND to_level = 'maybe';`), '1', 'the line\'s move is logged');
  });
  const readd = book('readd', 'maybe', [products[0]]);
  must(setLevels(REP, readd, [{ item_id: lineIds(readd)[0], level: 'firm' }]), 'readd: line Firm');
  check('(a) Firm line removed, customer changed, same product added back at 30: Maybe, nothing held', () => {
    const removedId = lineIds(readd)[0];
    const p = revise(readd, 'readd-new');
    p.sections[0].items = [{ product_id: products[0], sort_order: 0, calc_mode: 'units_direct', total_units_needed: 30, unit_size: 'gal' }];
    saveRevised(readd, p, 'remove, change customer, add back');
    assert.equal(scalar(`SELECT string_agg(trim_scale(total_units_needed)::text, ',') FROM public.quote_items WHERE quote_id = '${readd}';`), '30');
    assert.equal(lineIds(readd)[0], removedId, 'the line added back took the removed line\'s id');
    assert.equal(levels(readd), '-', 'the new line follows its section');
    assert.equal(holds(readd), '', 'the new grower holds nothing');
    assert.equal(scalar(`SELECT count(*) FROM public.quote_section_confidence_changes WHERE quote_id = '${readd}'
      AND item_id = '${removedId}' AND from_level = 'firm' AND to_level = 'maybe';`), '1', 'the reset is logged');
  });
  const firmSec = book('firmsec8', 'firm', [products[0]]);
  check('(d) a Firm section, customer changed: still Firm, held for the new grower', () => {
    saveRevised(firmSec, revise(firmSec, 'firmsec8-new'), 'Firm section customer change');
    assert.equal(levels(firmSec), '-');
    assert.equal(holds(firmSec), '1:10');
    assert.equal(heldFor(firmSec), 'ZZ firmsec8-new Farms (fake)');
  });
  // Sol r8 HIGH 3 (Taha, 24 Dec): putting lines back at their section's level can move what an order or job already
  // took onto another line, which the chips refuse. So the customer does not change while a line with its own level
  // is of a product this booking has a draw on: the whole save is refused and nothing is reset.
  const SENTENCE = 'CUSTOMER_CHANGE_LINE_DRAWN: This booking already has an order or job for a product on a line with its own level, so its customer cannot change. Make a new booking for the other customer.';
  const customerOf = (qid) => scalar(`SELECT customer_id FROM public.quotes WHERE id = '${qid}';`);
  const passLevels = (qid) => scalar(`SELECT string_agg(COALESCE(qi.confidence, '-'), ',' ORDER BY qs.sort_order, qi.sort_order)
    FROM public.quote_items qi JOIN public.quote_sections qs ON qs.id = qi.section_id WHERE qi.quote_id = '${qid}';`);
  const holdsByDate = (qid) => scalar(`SELECT COALESCE(string_agg(trim_scale(quantity) || ' until ' || COALESCE(expires_at::date::text, '-'), ', ' ORDER BY expires_at), '')
    FROM public.inventory_holds WHERE is_active AND hold_type = 'crop_program' AND source_id = '${qid}';`);
  const draw4 = (qid, product) => must(rpc(REP, `public.draw_down_quote('${qid}', '[{"product_id": "${product}", "quantity": 4}]'::jsonb, '${REP}', '${key('draw8')}', NULL,
    (SELECT row_version FROM public.quotes WHERE id = '${qid}'))`), 'draw 4');
  /** A save for another grower that must be refused, leaving the customer, the levels and the holds as they were. */
  const customerChangeRefused = (qid, tag, change = () => {}) => {
    const before = [customerOf(qid), passLevels(qid), holdsByDate(qid)];
    const p = revise(qid, tag);
    change(p);
    const res = rpc(REP, `public.save_quote('${qid}', ${lit(p.quote)}, ${lit(p.sections)}, '${REP}', '${key('cust')}')`);
    if (!res.out.includes('CUSTOMER_CHANGE_LINE_DRAWN')) {
      console.log(`[qll]   got: ${res.ok ? 'saved' : res.out.split('\n').find((l) => /ERROR/.test(l))?.slice(0, 200)}; levels ${passLevels(qid)}; holds ${holdsByDate(qid)}`);
    }
    refused(res, 'CUSTOMER_CHANGE_LINE_DRAWN', 'a customer change with a drawn own-level line');
    assert.ok(res.out.includes(SENTENCE), `the refusal in plain words:\n${res.out}`);
    assert.deepEqual([customerOf(qid), passLevels(qid), holdsByDate(qid)], before, 'customer, levels and holds unchanged');
  };
  const [drawn, drawnTwin] = ['drawn', 'drawn-twin'].map((tag) => book(tag, 'maybe', [products[1]]));
  must(setLevels(REP, drawn, [{ item_id: lineIds(drawn)[0], level: 'firm' }]), 'drawn: line Firm');
  for (const qid of [drawn, drawnTwin]) draw4(qid, products[1]);
  check('(A2) a drawn line with its own level: the customer change is refused; with no line level it goes through', () => {
    assert.equal(holds(drawn), '2:6', 'before: the Firm line holds what is left');
    customerChangeRefused(drawn, 'drawn-new');
    assert.equal(levels(drawn), 'firm');
    assert.equal(holds(drawn), '2:6');
    assert.equal(heldFor(drawn), 'ZZ drawn Farms (fake)');
    const twinBefore = customerOf(drawnTwin);
    saveRevised(drawnTwin, revise(drawnTwin, 'drawn-twin-new'), 'customer change on a drawn booking with no line level');
    assert.notEqual(customerOf(drawnTwin), twinBefore, 'a drawn booking with no line level still changes customer');
  });
  // Sol's case: the April pass is Maybe with its line Firm, the June pass is Firm with its line Maybe; 4 gal drawn (off
  // April, the Firm line). Cleared, June would be Firm and take the draw: the new grower would hold 6 of 10.
  const solFarm = randomUUID();
  psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${solFarm}', 'ZZ twopass Farms (fake)');`);
  const solQ = must(rpc(REP, `public.save_quote(NULL, ${lit({ quote_number: `QLL-${RUN}-twopass`, status: 'draft', tier: 1, commission_split: { splits: [] },
    customer_id: solFarm, is_planned: false, section_ids_v1: true })}, ${lit([
    { section_name: 'April', sort_order: 0, needed_by_date: `${Y}-04-01`, confidence: 'maybe',
      items: [{ product_id: products[7], sort_order: 0, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }] },
    { section_name: 'June', sort_order: 1, needed_by_date: `${Y}-06-01`, confidence: 'firm',
      items: [{ product_id: products[7], sort_order: 0, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }] }])}, '${REP}', '${key('twopass')}')`), 'two-pass booking').quote_id;
  must(rpc(REP, `public.create_quote_version('${solQ}', '${REP}', 'presented', '${key('send')}', (SELECT row_version FROM public.quotes WHERE id = '${solQ}'))`), 'send two-pass');
  const [aprilLine, juneLine] = scalar(`SELECT string_agg(qi.id::text, ',' ORDER BY qs.sort_order) FROM public.quote_items qi
    JOIN public.quote_sections qs ON qs.id = qi.section_id WHERE qi.quote_id = '${solQ}';`).split(',');
  must(setLevels(REP, solQ, [{ item_id: aprilLine, level: 'firm' }, { item_id: juneLine, level: 'maybe' }]), 'two-pass: April line Firm, June line Maybe');
  draw4(solQ, products[7]);
  check('(r9 i) two passes with swapped line levels and a draw: the customer change is refused, nothing changes', () => {
    assert.equal(passLevels(solQ), 'firm,maybe');
    // A hold ends 14 days after its pass's need date.
    assert.equal(holdsByDate(solQ), `6 until ${Y}-04-15`, 'before: April holds what is left of its 10');
    customerChangeRefused(solQ, 'twopass-new');
    assert.equal(heldFor(solQ), 'ZZ twopass Farms (fake)');
  });
  // Not "any draw at all": the draw is on a product whose lines all follow their section; the own-level line is of
  // another product. The customer changes and the line goes back to its section's level, as before.
  const mix = book('mix', 'firm', products.slice(5, 7));
  must(setLevels(REP, mix, [{ item_id: lineIds(mix)[1], level: 'maybe' }]), 'mix: second line Maybe');
  draw4(mix, products[5]);
  check('(r9 iv) a draw on one product, an own-level line of another: the customer changes and the line is reset', () => {
    assert.equal(holds(mix), '6:6');
    saveRevised(mix, revise(mix, 'mix-new'), 'customer change with a draw on another product');
    assert.equal(levels(mix), '-,-');
    assert.equal(holds(mix), '6:6,7:10');
    assert.equal(heldFor(mix), 'ZZ mix-new Farms (fake)');
  });
  // Reviewer, 24 Dec: the same save can drop a line's own level before the customer is written, by moving the line to
  // another section or by sending it without its id. The refusal counts a level the save dropped, too.
  // April is Firm (10 gal); June is Maybe with its line Firm (10 gal); 4 gal drawn, off June (Firm, latest first).
  const twoPass = (tag) => {
    const farm = randomUUID();
    psql(`INSERT INTO public.customers (id, farm_name) VALUES ('${farm}', 'ZZ ${tag} Farms (fake)');`);
    const q = must(rpc(REP, `public.save_quote(NULL, ${lit({ quote_number: `QLL-${RUN}-${tag}`, status: 'draft', tier: 1, commission_split: { splits: [] },
      customer_id: farm, is_planned: false, section_ids_v1: true })}, ${lit([
      { section_name: 'April', sort_order: 0, needed_by_date: `${Y}-04-01`, confidence: 'firm',
        items: [{ product_id: products[7], sort_order: 0, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }] },
      { section_name: 'June', sort_order: 1, needed_by_date: `${Y}-06-01`, confidence: 'maybe',
        items: [{ product_id: products[7], sort_order: 0, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }] }])}, '${REP}', '${key(tag)}')`), `create ${tag}`).quote_id;
    must(rpc(REP, `public.create_quote_version('${q}', '${REP}', 'presented', '${key('send')}', (SELECT row_version FROM public.quotes WHERE id = '${q}'))`), `send ${tag}`);
    const june = scalar(`SELECT qi.id FROM public.quote_items qi JOIN public.quote_sections qs ON qs.id = qi.section_id WHERE qi.quote_id = '${q}' AND qs.section_name = 'June';`);
    must(setLevels(REP, q, [{ item_id: june, level: 'firm' }]), `${tag}: June line Firm`);
    draw4(q, products[7]);
    assert.equal(passLevels(q), '-,firm', tag);
    assert.equal(holdsByDate(q), `10 until ${Y}-04-15, 6 until ${Y}-06-15`, tag);
    return q;
  };
  const juneOf = (p) => p.sections.find((sec) => sec.section_name === 'June');
  /** The June line, under its id, sent in a new Maybe section instead of its own. */
  const moveJuneLine = (p) => { const june = juneOf(p); delete june.id; june.section_name = 'June, moved'; };
  const [movedCust, readded, movedOnly] = ['moved9', 'readded9', 'movedonly9'].map(twoPass);
  check('(r9 v) the own-level line moved to another section in the save that changes the customer: refused, nothing changes', () => {
    customerChangeRefused(movedCust, 'moved9-new', moveJuneLine);
  });
  check('(r9 vi) the own-level line removed and added back without its id in that save: refused, nothing changes', () => {
    customerChangeRefused(readded, 'readded9-new', (p) => { delete juneOf(p).items[0].id; });
  });
  // A job on the pass: Save itself refuses a customer change while a booking has a live job (BOOKING_HAS_JOB), before
  // the customer is written, so that refusal comes first. Cancelling the job takes its draw away with it.
  const jobQ = book('jobcust', 'firm', [products[2]]);
  must(setLevels(REP, jobQ, [{ item_id: lineIds(jobQ)[0], level: 'maybe' }]), 'jobcust: line Maybe');
  const custJob = randomUUID();
  psql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, quote_id, quote_section_id)
      SELECT '${custJob}', 'QLL-${RUN}-JC', customer_id, (now() AT TIME ZONE 'America/Chicago')::date + 7, id,
             (SELECT id FROM public.quote_sections WHERE quote_id = '${jobQ}') FROM public.quotes WHERE id = '${jobQ}';
    INSERT INTO public.job_product_draws (job_id, quote_id, product_id, quantity_drawn) VALUES ('${custJob}', '${jobQ}', '${products[2]}', 4);`);
  check('(r9 vii) a scheduled job that drew a product with an own-level line: the customer change is refused by Save first', () => {
    const before = [customerOf(jobQ), passLevels(jobQ), holdsByDate(jobQ)];
    const p = revise(jobQ, 'jobcust-new');
    refused(rpc(REP, `public.save_quote('${jobQ}', ${lit(p.quote)}, ${lit(p.sections)}, '${REP}', '${key('cust')}')`), 'BOOKING_HAS_JOB', 'a customer change with a scheduled job');
    assert.deepEqual([customerOf(jobQ), passLevels(jobQ), holdsByDate(jobQ)], before, 'customer, levels and holds unchanged');
  });
  // Not changed here: without a customer change the same move still saves, as Save does on staging for sections.
  check('(r9 viii) the same move without a customer change still saves', () => {
    const p = revise(movedOnly);
    moveJuneLine(p);
    saveRevised(movedOnly, p, 'move the own-level line to another section, same customer');
    console.log(`[qll]   after the move: levels ${passLevels(movedOnly)}; holds ${holdsByDate(movedOnly)}`);
    assert.equal(passLevels(movedOnly), '-,-', 'the moved line follows its new section');
    assert.equal(holdsByDate(movedOnly), `6 until ${Y}-04-15`, 'April, the only Firm line left, takes the draw');
    assert.equal(heldFor(movedOnly), 'ZZ movedonly9 Farms (fake)');
  });
  const raise = book('raise', 'firm', products.slice(0, 2));
  must(setLevels(REP, raise, [{ item_id: lineIds(raise)[0], level: 'maybe' }, { item_id: lineIds(raise)[1], level: 'none' }]), 'raise: lines lowered');
  check('(A3) a Firm section with lowered lines, customer changed: the lines are Firm again, held for the new grower', () => {
    assert.equal(holds(raise), '');
    saveRevised(raise, revise(raise, 'raise-new'), 'customer change on lowered lines');
    assert.equal(levels(raise), '-,-');
    assert.equal(holds(raise), '1:10,2:10');
    assert.equal(heldFor(raise), 'ZZ raise-new Farms (fake)');
  });
  // A3: Save refuses a line of a turned-off product whatever its level, so the reset never makes one Firm.
  const offLine = book('offline', 'firm', [offP]);
  must(setLevels(REP, offLine, [{ item_id: lineIds(offLine)[0], level: 'none' }]), 'offline: line Just quoting');
  check('(A3) a turned-off product: the customer-change save itself is refused, so its line is not made Firm', () => {
    const p = revise(offLine, 'offline-new');
    psql(`${as(ADMIN)} SELECT set_config('app.product_active_rpc', 'on', true); UPDATE public.products SET is_active = false WHERE id = '${offP}'; COMMIT;`);
    try {
      refused(rpc(REP, `public.save_quote('${offLine}', ${lit(p.quote)}, ${lit(p.sections)}, '${REP}', '${key('offline')}')`), 'PRODUCT_INACTIVE', 'a save with a turned-off product');
    } finally {
      psql(`${as(ADMIN)} SELECT set_config('app.product_active_rpc', 'on', true); UPDATE public.products SET is_active = true WHERE id = '${offP}'; COMMIT;`);
    }
    assert.equal(levels(offLine), 'none');
    assert.equal(holds(offLine), '');
  });

  // Rule 2 (Taha, 24 Dec): while the booking rolled over from it waits for its first Send, the old booking's line levels
  // are locked, up and down: a booking rolls over once, so a line lowered here could not be put back any other way.
  const src = book('rsrc', 'maybe', products.slice(0, 2));
  const [srcA, srcB] = lineIds(src);
  const succ = rollOver(src, 'roll over the all-Maybe booking');
  const firmSrc = book('rsrcf', 'firm', [products[1]]);
  rollOver(firmSrc, 'roll over the Firm booking');
  check('(e) Firm on the old booking before the new one is sent: refused, nothing changes', () => {
    const res = setLevels(REP, src, [{ item_id: srcA, level: 'firm' }]);
    refused(res, 'ROLLOVER_SOURCE_LEVELS_LOCKED', 'Firm on a rolled-over source');
    const succNumber = scalar(`SELECT quote_number FROM public.quotes WHERE id = '${succ}';`);
    assert.ok(res.out.includes(`ROLLOVER_SOURCE_LEVELS_LOCKED: This booking was rolled over to ${succNumber}, which is not sent yet, so line levels here are locked. Send ${succNumber} first, or delete ${succNumber}. This booking cannot be rolled over a second time.`),
      `the refusal names ${succNumber}:\n${res.out}`);
    assert.equal(levels(src), '-,-');
    assert.equal(holds(src), '');
  });
  check('(g) lowering a line on the old booking before the new one is sent: refused, nothing changes', () => {
    refused(setLevels(REP, src, [{ item_id: srcB, level: 'none' }]), 'ROLLOVER_SOURCE_LEVELS_LOCKED', 'Maybe to Just quoting on a rolled-over source');
    refused(setLevels(REP, firmSrc, [{ item_id: lineIds(firmSrc)[0], level: 'maybe' }]), 'ROLLOVER_SOURCE_LEVELS_LOCKED', 'Firm to Maybe on a rolled-over source');
    refused(setLevels(REP, src, [{ item_id: srcB, level: 'none' }, { item_id: srcA, level: 'firm' }]), 'ROLLOVER_SOURCE_LEVELS_LOCKED', 'a mixed call on a rolled-over source');
    assert.equal(levels(src), '-,-', 'no line changed');
    assert.equal(levels(firmSrc), '-', 'the Firm line is still Firm');
    assert.equal(holds(firmSrc), '2:10', 'and still holds its stock');
  });
  check('(f) after the new booking\'s first Send, raising and lowering are both allowed', () => {
    send(succ, 'first Send of the new booking');
    must(setLevels(REP, src, [{ item_id: srcA, level: 'firm' }]), 'Firm on the old booking after the first Send');
    assert.equal(levels(src), 'firm,-');
    assert.equal(holds(src), '1:10');
    must(setLevels(REP, src, [{ item_id: srcA, level: 'none' }]), 'Just quoting on the old booking after the first Send');
    assert.equal(levels(src), 'none,-');
    assert.equal(holds(src), '');
  });
  // The same stop reached by a Save on the old booking (Save is not changed here): it can be undone by a Save, which a
  // lowered line could not. Each change stops the new booking's first Send; saved back, the Send goes through.
  const saveSrc = book('rsave', 'firm', products.slice(3, 5));
  const saveSucc = rollOver(saveSrc, 'roll over the two-line Firm booking');
  check('(S) a Save on the old booking that lowers what is Firm stops the new booking\'s first Send; saved back, it sends', () => {
    const firstSend = () => rpc(REP, `public.create_quote_version('${saveSucc}', '${REP}', 'presented', '${key('send-s')}',
      (SELECT row_version FROM public.quotes WHERE id = '${saveSucc}'))`);
    const left = () => scalar(`SELECT public._rollover_firm_remainder_20270417('${saveSrc}')::text;`);
    const before = left();
    const changes = {
      'the section moved to Maybe': [(p) => { p.sections[0].confidence = 'maybe'; }, (p) => { p.sections[0].confidence = 'firm'; }],
      'a quantity lowered': [(p) => { p.sections[0].items[0].total_units_needed = 4; }, (p) => { p.sections[0].items[0].total_units_needed = 10; }],
      'a line removed': [(p) => { p.sections[0].items.shift(); },
        (p) => { p.sections[0].items.unshift({ product_id: products[3], sort_order: 0, calc_mode: 'units_direct', total_units_needed: 10, unit_size: 'gal' }); p.sections[0].items[1].sort_order = 1; }],
    };
    for (const [what, [change, undo]] of Object.entries(changes)) {
      let p = revise(saveSrc);
      change(p);
      saveRevised(saveSrc, p, `save with ${what}`);
      refused(firstSend(), 'ROLLOVER_SOURCE_CHANGED', `first Send after ${what}`);
      p = revise(saveSrc);
      undo(p);
      saveRevised(saveSrc, p, `save that undoes ${what}`);
      assert.equal(left(), before, `Firm left on the old booking after undoing ${what}`);
    }
    must(firstSend(), 'first Send once every change is undone');
  });
  check('(h) an old booking whose new booking was deleted or cancelled is not blocked', () => {
    const gone = book('rgone', 'maybe', [products[0]]);
    psql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${rollOver(gone, 'roll over, then delete')}';`);
    // As the refusal says: after that delete the old booking still cannot be rolled over again.
    refused(rpc(REP, `public.rollover_quote_to_season('${gone}', ${Y + 1}, '${REP}', '${key('roll-again')}')`), 'ROLLOVER_ALREADY_ROLLED', 'a second rollover');
    must(setLevels(REP, gone, [{ item_id: lineIds(gone)[0], level: 'firm' }]), 'Firm after the new booking was deleted');
    assert.equal(levels(gone), 'firm', 'the line is Firm');
    assert.equal(holds(gone), '1:10', 'and holds stock');
    const dropped = book('rcanc', 'maybe', [products[0]]);
    psql(`UPDATE public.quotes SET status = 'cancelled' WHERE id = '${rollOver(dropped, 'roll over, then cancel')}';`);
    must(setLevels(REP, dropped, [{ item_id: lineIds(dropped)[0], level: 'firm' }]), 'Firm after the new booking was cancelled');
    assert.equal(levels(dropped), 'firm', 'the line is Firm');
  });
  // Sol r7 MED 7: making a line Firm waits for the product row, as Save does, so a product being turned off right now
  // is never held. Another session holds the row: with a 1s lock_timeout the call fails and writes nothing.
  const lockQ = book('lock', 'maybe', [products[4]]);
  const makeFirm = [{ item_id: lineIds(lockQ)[0], level: 'firm' }];
  const holding = (marker) => scalar(`SELECT count(*) FROM pg_stat_activity WHERE query LIKE '%${marker}%' AND wait_event = 'PgSleep';`);
  const background = (sql) => docker(['exec', '-d', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-c', sql]);
  const stop = (marker) => psql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%${marker}%' AND pid <> pg_backend_pid();`);
  check('(B7) a make-Firm call waits for the product row', () => {
    const marker = `qll-holder-${RUN}`;
    background(`BEGIN; SELECT 1 FROM public.products WHERE id = '${products[4]}' FOR NO KEY UPDATE; SELECT pg_sleep(900) /* ${marker} */; COMMIT;`);
    for (let i = 0; i < 60 && holding(marker) !== '1'; i += 1);
    try {
      assert.equal(holding(marker), '1', 'the other session holds the product row');
      const r = psql(`${as(REP)} SET LOCAL lock_timeout = '1s';
        SELECT public.set_quote_line_levels('${lockQ}', ${lit(makeFirm)}, '${REP}', '${key('lock')}', ${rowVersion(lockQ)}); COMMIT;`, { allowFailure: true });
      assert.notEqual(r.status, 0, 'the call did not wait for the product row');
      assert.match(`${r.stdout}\n${r.stderr}`, /lock timeout/);
      assert.equal(levels(lockQ), '-', 'nothing changed');
      assert.equal(holds(lockQ), '', 'no hold written');
    } finally {
      stop(marker);
    }
    must(setLevels(REP, lockQ, makeFirm), 'Firm once the product row is free');
    assert.equal(holds(lockQ), '5:10');
  });
  // The lock comes before the read: another session turns the product off and commits only once the make-Firm call
  // is waiting on a lock. The call then sees the product off and refuses; it never holds stock of a turned-off product.
  const raceQ = book('race', 'maybe', [offP]);
  check('(B7) a product turned off while the call waits is refused, not held', () => {
    const marker = `qll-turnoff-${RUN}`;
    background(`${as(ADMIN)} SELECT set_config('app.product_active_rpc', 'on', true) /* ${marker} */;
      UPDATE public.products SET is_active = false WHERE id = '${offP}'; RESET ROLE;
      DO $$ BEGIN FOR i IN 1..3000 LOOP PERFORM pg_stat_clear_snapshot();
        EXIT WHEN EXISTS (SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%set_quote_line_levels%');
        PERFORM pg_sleep(0.2); END LOOP; END $$; COMMIT;`);
    for (let i = 0; i < 60 && holding(marker) !== '1'; i += 1);
    try {
      assert.equal(holding(marker), '1', 'the other session has turned the product off and not committed');
      const r = psql(`${as(REP)} SET LOCAL lock_timeout = '300s';
        SELECT public.set_quote_line_levels('${raceQ}', ${lit([{ item_id: lineIds(raceQ)[0], level: 'firm' }])}, '${REP}', '${key('race')}', ${rowVersion(raceQ)}); COMMIT;`,
      { allowFailure: true });
      assert.equal(scalar(`SELECT is_active FROM public.products WHERE id = '${offP}';`), 'f', 'the product was turned off while the call waited');
      assert.equal(holds(raceQ), '', 'no stock held for a turned-off product');
      assert.equal(levels(raceQ), '-', 'the line is not Firm');
      assert.match(`${r.stdout}\n${r.stderr}`, /LINE_PRODUCT_INACTIVE/);
    } finally {
      stop(marker);
      psql(`${as(ADMIN)} SELECT set_config('app.product_active_rpc', 'on', true); UPDATE public.products SET is_active = true WHERE id = '${offP}'; COMMIT;`);
    }
  });
  assert.deepEqual(failed, [], 'customer-change and rollover-source rules');
  console.log('[qll] a customer change leaves no line its own level, or is refused when such a line has a draw; a rolled-over booking\'s line levels stay locked until the new booking is sent');

  // ---- ROLLBACK.
  const reversed = applyText('reverse.sql', readFileSync(REVERSE, 'utf8'));
  assert.equal(reversed.status, 0, reversed.output);
  assert.equal(scalar(`SELECT count(*) FROM pg_proc WHERE proname = 'set_quote_line_levels';`), '0');
  assert.equal(scalar(`SELECT count(*) FROM information_schema.columns WHERE table_name = 'quote_items' AND column_name = 'confidence';`), '0');
  assert.equal(holds(q), '', 'the rollback itself re-syncs: the Maybe section holds nothing again');
  // Re-apply after a rollback works (the kept log column), and undoes cleanly again.
  // A real re-apply would come as a new file; here clear the harness's history row so the same file can run again.
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270502100000';`);
  const reapplied = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.equal(reapplied.status, 0, `${reapplied.stdout}\n${reapplied.stderr}`);
  assert.equal(applyText('reverse-2.sql', readFileSync(REVERSE, 'utf8')).status, 0, 'second rollback after re-apply');
  const reverseAgain = applyText('reverse-again.sql', readFileSync(REVERSE, 'utf8'));
  assert.notEqual(reverseAgain.status, 0);
  assert.match(reverseAgain.output, /QUOTE_LINE_LEVEL_REVERSE/);
  console.log('[qll] rollback re-syncs holds; re-apply then rollback again works; a rollback with nothing to undo is refused');
  console.log('QUOTE_LINE_LEVEL_PROOF_PASS');
} finally {
  removeContainer();
}
