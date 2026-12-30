#!/usr/bin/env node
/**
 * T1.3 | delivery_billing_remainders works out the billed units once, not once per delivered line, and every figure
 * stays the same (20270505010000_faster_unbilled_view.sql).
 * Real PostgreSQL, every migration replayed, synthetic data only (ZZ Test Farms (fake)); never touches live.
 * Run: node scripts/smoke/prove-faster-unbilled-view-real-schema.mjs   (needs Docker)
 * Prints FASTER_UNBILLED_VIEW_PROOF_PASS on success.
 *
 * SAME FIGURES: the old view's text (from the reverse script) beside the shipped one, on random orders: whole-order and
 *   per-delivery invoices, lines naming no order line, substitutes, returns, short and over bills, credit memos,
 *   voided and deleted rows. Differing rows are counted both ways, as the owner, an admin, Office and a sales rep; a
 *   driver reads no row of either (no access to order lines). Half the rounds add rows the app's own rules forbid. Four views broken on purpose (each match left out in turn) must
 *   differ in every round, so a compare that sees nothing fails.
 * SPEED, without a clock: the rows every step of the plan reads for one full read of the view as Office, under row
 *   security, over the rows it returns. A lookup per delivered line reads the whole history each time. This is what
 *   fails before the change. It times nothing: the seconds in the record were measured apart from this script.
 * THE CHANGE: the reverse restores the old view and refuses a second run; the migration applies again as the live
 *   apply sends it and refuses a second run; owner, grants, options, columns and comments stay.
 * THE APP'S OWN CASES: smoke-bill-rest-minus-returns.sql (Bill the rest beside returns, 28 cases) passes through it.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ||= `crx-fuv-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, applyAsOneMessage, seedUsers, scalar, psql, docker, claims, id, USERS, NAME, ROOT } = await import('./undo-paths/harness.mjs');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
// Found by name, so a new stamp at merge needs no edit here. Absent on the red run.
const CANDIDATE = readdirSync(MIGRATIONS).find((n) => n.endsWith('_faster_unbilled_view.sql'));
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'faster-unbilled-view-reverse.sql');
const OLD_MD5 = '4ee7859f10393920d59070dbaf4d4655';
const VIEW = 'public.delivery_billing_remainders';
const viewText = (file) => /\$view\$([\s\S]*?)\$view\$/.exec(readFileSync(file, 'utf8').replaceAll('\r\n', '\n'))[1];
const as = (sql, name) => { assert.ok(sql.includes(`VIEW ${VIEW}`)); return `${sql.replace(`VIEW ${VIEW}`, `VIEW public.${name}`)};`; };
const su = (sql, o = {}) => psql(sql, { user: 'supabase_admin', ...o });
const md5 = () => scalar(`SELECT md5(pg_get_viewdef('${VIEW}'::regclass));`);
const kept = () => scalar(`SELECT concat_ws(' | ', c.relowner::regrole, c.relacl::text, c.reloptions::text, obj_description(c.oid, 'pg_class'),
  (SELECT string_agg(concat_ws(':', a.attname, format_type(a.atttypid, a.atttypmod), a.attacl::text, col_description(c.oid, a.attnum)), ',' ORDER BY a.attnum)
     FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0)) FROM pg_class c WHERE c.oid = '${VIEW}'::regclass;`);
const { admin: ADMIN, rep: REP, driver: DRIVER } = USERS;
const [CUST, PROD, ORDER, LINE, DELIVERY, OFFICE, CUST2] = ['fd1', 'fd2', 'fd3', 'fd4', 'fd5', 'fd6', 'fd7'].map(id);

/** One real order: 40 gal at $25, 24 delivered, on its draft invoice. The random rows are clones of its rows. */
function seedOrder() {
  seedUsers();
  su(`SET session_replication_role = replica;
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
      VALUES ('${PROD}', '[FUV] Herbicide', 'FUV-1', 'liquid', 'Gal', 'Gal', 'oz', 'Gal', 24, 30, 30, 30, 1, true);
    UPDATE public.warehouses SET is_active = true WHERE name = 'Main Warehouse';
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true
      WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
      VALUES ('${PROD}', 'Main Warehouse', 'Gal', 1000, 500, 0);
    INSERT INTO public.customers (id, farm_name, is_active, default_commission_split) VALUES ('${CUST}', 'ZZ Test Farms (fake) FUV', true,
      '{"splits":[{"recipient_user_id":"${REP}","percent":100}]}'::jsonb), ('${CUST2}', 'ZZ Test Farms (fake) FUV two', true,
      '{"splits":[{"recipient_user_id":"${REP}","percent":100}]}'::jsonb);
    SET session_replication_role = origin;
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${OFFICE}', 'fuv-office@example.invalid', '{"full_name":"[PROVER] office","role":"office"}'::jsonb)
      ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'office', is_active = true WHERE id = '${OFFICE}';`);
  psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO public.orders (id, order_number, customer_id, order_date, status, salesman_id) VALUES ('${ORDER}', 'FUV-1', '${CUST}', CURRENT_DATE, 'confirmed', '${REP}');
    INSERT INTO public.order_items (id, order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
      total_units_needed, total_price, quantity_delivered, quantity_remaining) VALUES ('${LINE}', '${ORDER}', '${PROD}', '[FUV] Herbicide', 'Gal', 25, 24, 40, 1000, 0, 40);
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, status, scheduled_date, created_by)
      VALUES ('${DELIVERY}', 'FUV-1', '${ORDER}', '${CUST}', 'scheduled', CURRENT_DATE, '${ADMIN}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size) VALUES ('${DELIVERY}', '${LINE}', '${PROD}', 24, 'Gal');
    SELECT public.confirm_delivery('${DELIVERY}', '${ADMIN}', 'fuv-confirm');
    SELECT public.complete_delivery('${DELIVERY}', 'No proof — recorded by office', '${ADMIN}', NULL, NULL, NULL, 'fuv-complete', NULL, 'no_proof', 'Real-schema proof');
    COMMIT;`);
}

/** `n` random orders, written past triggers and foreign keys; the caller rolls them back. `loose` also writes rows
 *  the app's own rules forbid: one order line twice on a delivery, and a delivered line naming no order line. */
const random = (s, n, loose) => `SET LOCAL session_replication_role = replica; SELECT set_config('zz.o', '${ORDER}', true), set_config('zz.n', '${n}', true);
${loose ? 'DROP INDEX public.delivery_items_one_line_per_order_line; ALTER TABLE public.delivery_items ALTER order_item_id DROP NOT NULL;' : ''}
SELECT setseed(${s});
CREATE FUNCTION pg_temp.put(p_tbl regclass, p_row jsonb) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO cols FROM pg_attribute
   WHERE attrelid = p_tbl AND attnum > 0 AND NOT attisdropped AND attgenerated = '' AND attidentity <> 'a';
  EXECUTE format('INSERT INTO %s (%s) SELECT %s FROM jsonb_populate_record(NULL::%s, $1)%s', p_tbl, cols, cols, p_tbl,
    CASE WHEN p_tbl = 'public.delivery_items'::regclass THEN '${loose ? '' : ' ON CONFLICT (delivery_id, order_item_id) DO NOTHING'}' ELSE '' END) USING p_row;
END $f$;
DO $body$
DECLARE
  t_order jsonb; t_line jsonb; t_del jsonb; t_di jsonb; t_inv jsonb; t_ii jsonb;
  prods uuid[]; o uuid; d uuid; i uuid; l uuid; lines uuid[]; lprod uuid[]; dels uuid[]; alldels uuid[] := '{}'; k int; n int; m int; r float; p uuid; li uuid; u numeric;
BEGIN
  SELECT to_jsonb(x) INTO t_order FROM public.orders x WHERE x.id = current_setting('zz.o')::uuid;
  SELECT to_jsonb(x) INTO t_line FROM public.order_items x WHERE x.order_id = current_setting('zz.o')::uuid LIMIT 1;
  SELECT to_jsonb(x) INTO t_del FROM public.deliveries x WHERE x.order_id = current_setting('zz.o')::uuid AND x.status = 'completed' LIMIT 1;
  SELECT to_jsonb(x) INTO t_di FROM public.delivery_items x WHERE x.delivery_id = (t_del ->> 'id')::uuid LIMIT 1;
  SELECT to_jsonb(x) INTO t_inv FROM public.invoices x WHERE x.order_id = current_setting('zz.o')::uuid LIMIT 1;
  SELECT to_jsonb(x) INTO t_ii FROM public.invoice_items x WHERE x.invoice_id = (t_inv ->> 'id')::uuid AND x.charge_type IS NULL LIMIT 1;
  FOR k IN 1..current_setting('zz.n')::int LOOP
    prods := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
    o := gen_random_uuid(); lines := '{}'; lprod := '{}'; dels := '{}';
    PERFORM pg_temp.put('public.orders', t_order || jsonb_build_object('id', o, 'order_number', 'RND-' || o));
    FOR n IN 1..1 + floor(random() * 3)::int LOOP
      l := gen_random_uuid(); p := prods[1 + floor(random() * 3)::int];
      u := CASE WHEN random() < 0.08 THEN 0 ELSE round((random() * 60 + 1)::numeric, CASE WHEN random() < 0.5 THEN 0 ELSE 4 END) END;
      lines := lines || l; lprod := lprod || p;
      PERFORM pg_temp.put('public.order_items', t_line || jsonb_build_object('id', l, 'order_id', o, 'product_id', p, 'total_units_needed', u,
        'price_per_unit', round((random() * 90)::numeric, 2), 'total_price', round((random() * 4000)::numeric, 2), 'quantity_delivered', 0, 'quantity_remaining', u));
    END LOOP;
    FOR n IN 1..1 + floor(random() * 4)::int LOOP
      d := gen_random_uuid(); dels := dels || d; alldels := alldels || d; r := random();
      PERFORM pg_temp.put('public.deliveries', t_del || jsonb_build_object('id', d, 'delivery_number', 'RND-' || d, 'order_id', o,
        'status', CASE WHEN r < 0.85 THEN 'completed' ELSE 'cancelled' END,
        'deleted_at', CASE WHEN random() < 0.05 THEN now() END,
        'assigned_driver', CASE WHEN random() < 0.6 THEN '${DRIVER}' END,
        -- a few completed at the same instant
        'completed_at', timestamptz '2026-10-01' + floor(random() * 6)::int * interval '1 day'));
      FOR m IN 1..1 + floor(random() * 4)::int LOOP
        r := random(); li := lines[1 + floor(random() * cardinality(lines))::int];
        -- mostly the line's own product; some a substitute; the same line twice on one delivery is common here
        p := CASE WHEN r < 0.85 THEN lprod[array_position(lines, li)] ELSE prods[1 + floor(random() * 3)::int] END;
        PERFORM pg_temp.put('public.delivery_items', t_di || jsonb_build_object('id', gen_random_uuid(), 'delivery_id', d,
          'order_item_id', CASE WHEN random() < ${loose ? 0.03 : 0} THEN NULL ELSE li END, 'product_id', p,
          'quantity', 30, 'quantity_delivered', CASE WHEN random() < 0.05 THEN NULL ELSE round((random() * 25)::numeric, floor(random() * 5)::int) END));
        IF random() < 0.12 THEN
          INSERT INTO public.return_item_holds (return_item_id, order_item_id, delivery_id, quantity)
            VALUES (gen_random_uuid(), li, d, round((random() * 8 + 0.0001)::numeric, 4));
        END IF;
      END LOOP;
    END LOOP;
    FOR n IN 1..floor(random() * 6)::int LOOP
      i := gen_random_uuid(); r := random();
      -- whole order, one of its deliveries, or (rare) a delivery of another order
      d := CASE WHEN r < 0.4 THEN NULL WHEN r < 0.95 THEN dels[1 + floor(random() * cardinality(dels))::int]
                ELSE alldels[1 + floor(random() * cardinality(alldels))::int] END;
      r := random();
      PERFORM pg_temp.put('public.invoices', t_inv || jsonb_build_object('id', i, 'invoice_number', 'RND-' || i, 'order_id', CASE WHEN random() < 0.03 THEN NULL ELSE o END,
        'delivery_id', d, 'status', (ARRAY['draft','posted','posted','paid','overdue','voided'])[1 + floor(random() * 6)::int],
        'invoice_type', CASE WHEN r < 0.08 THEN 'credit_memo' ELSE t_inv ->> 'invoice_type' END,
        'total_amount_cents', CASE WHEN r < 0.08 THEN -60000 ELSE 60000 END, 'posted_at', now(), 'posted_by', '${ADMIN}',
        'deleted_at', CASE WHEN random() < 0.04 THEN now() END));
      FOR m IN 1..1 + floor(random() * 4)::int LOOP
        r := random(); li := lines[1 + floor(random() * cardinality(lines))::int];
        PERFORM pg_temp.put('public.invoice_items', t_ii || jsonb_build_object('id', gen_random_uuid(), 'invoice_id', i,
          'order_item_id', CASE WHEN r < 0.65 THEN li END,
          'product_id', CASE WHEN r < 0.1 THEN NULL WHEN r < 0.55 THEN lprod[array_position(lines, li)] ELSE prods[1 + floor(random() * 3)::int] END,
          'quantity', round((random() * 22)::numeric, floor(random() * 5)::int)));
      END LOOP;
    END LOOP;
  END LOOP;
END $body$;
SET LOCAL session_replication_role = origin; SET LOCAL ROLE postgres;`;

const READERS = { admin: ADMIN, office: OFFICE, rep: REP, driver: DRIVER };
/** Rows that differ between two views, both ways, and the rows compared. */
const diff = (tag, a, b) => `SELECT '${tag}=' || (SELECT count(*) FROM (SELECT * FROM public.${a} EXCEPT ALL SELECT * FROM public.${b}) x) || ' '
  || (SELECT count(*) FROM (SELECT * FROM public.${b} EXCEPT ALL SELECT * FROM public.${a}) x) || ' ' || (SELECT count(*) FROM public.${a});`;

function sameFigures() {
  for (const loose of [false, true]) for (const s of [0.11, 0.42, 0.77, -0.3]) {
    const r = su(`BEGIN; ${random(s, 250, loose)}
      ${diff('owner', 'zz_old', 'delivery_billing_remainders')}
      ${[1, 2, 3, 4].map((n) => diff(`wrong${n}`, 'zz_old', `zz_wrong${n}`)).join('\n')}
      SELECT 'mix=' || count(*) FILTER (WHERE billed_qty > 0 AND unbilled_qty > 0) || ' ' || count(*) FILTER (WHERE billed_qty = 0) || ' '
        || count(*) FILTER (WHERE unbilled_qty = 0) || ' ' || count(*) FILTER (WHERE delivered_qty - billed_qty - unbilled_qty > 0) FROM public.zz_old;
      ${Object.entries(READERS).map(([n, u]) => `${claims(u)} SET LOCAL ROLE authenticated; ${diff(n, 'zz_old', 'delivery_billing_remainders')} RESET ROLE; SET LOCAL ROLE postgres;`).join('\n')}
      ROLLBACK;`);
    const got = Object.fromEntries([...r.stdout.matchAll(/(\w+)=([\d ]+)/g)].map((m) => [m[1], m[2].trim().split(' ').map(Number)]));
    const what = `seed ${s}${loose ? ', with forbidden rows' : ''}`;
    for (const who of ['owner', ...Object.keys(READERS)]) assert.deepEqual(got[who]?.slice(0, 2), [0, 0], `${what}: ${who} reads different figures`);
    for (const who of ['owner', 'admin', 'office', 'rep']) assert.ok(got[who][2] > 500, `${what}: ${who} compared only ${got[who][2]} rows`);
    // a driver may not read order lines, so reads no row of either view, also for the deliveries assigned to that driver
    assert.deepEqual(got.driver, [0, 0, 0], `${what}: a driver reads rows`);
    for (const n of [1, 2, 3, 4]) assert.ok(got[`wrong${n}`][0] > 0, `${what}: the compare did not notice match ${n} missing`);
    assert.ok(got.mix.every((n) => n > 20), `${what}: too few part-billed, unbilled, fully billed or returned rows: ${got.mix}`);
    console.log(`[fuv] ${what}: same ${got.owner[2]} rows, the rep ${got.rep[2]}, a driver none (part billed, none, all, returned: ${got.mix.join(', ')})`);
  }
}

/** Every row any step of the plan reads, over the rows returned, for one full read of the view as Office (the screens
 *  read it as the signed-in user, under row security). A step that rereads the history for every line shows here. */
function readsPerRow(view) {
  const r = su(`BEGIN; ${random(0.5, 600, false)} RESET ROLE; ANALYZE; ${claims(OFFICE)} SET LOCAL ROLE authenticated;
    SELECT 'rows=' || count(*) FROM public.${view};
    EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) SELECT * FROM public.${view}; ROLLBACK;`);
  const plan = JSON.parse(/\[\s*\{[\s\S]*\}\s*\]/.exec(r.stdout.replace(/ *\+$/gm, ''))[0]);
  const rows = Number(/rows=(\d+)/.exec(r.stdout)[1]);
  assert.ok(rows > 1000, `only ${rows} rows`);
  let read = 0;
  (function walk(n) {
    read += (n['Actual Rows'] + (n['Rows Removed by Filter'] ?? 0) + (n['Rows Removed by Join Filter'] ?? 0)) * n['Actual Loops'];
    for (const c of n.Plans ?? []) walk(c);
  })(plan[0].Plan);
  return Math.round(read / rows);
}

try {
  // KEEP=1 leaves the container up; UNDO_PATHS_CONTAINER=<name> REUSE=1 runs on it again
  const reuse = process.env.REUSE === '1';
  if (!reuse) buildContainer({});
  psql(`${as(viewText(REVERSE), 'zz_old')} GRANT SELECT ON public.zz_old TO authenticated;`);
  assert.equal(scalar("SELECT md5(pg_get_viewdef('public.zz_old'::regclass));"), OLD_MD5, 'the reverse script does not carry the 20270409120000 view');
  if (!reuse) seedOrder();
  const per = readsPerRow('delivery_billing_remainders');
  console.log(`[fuv] rows read by the whole plan per row of the view, as Office: ${per}`);
  assert.ok(per <= 200, `the view reads ${per} rows for every row it returns: the time grows with the square of the history`);
  const before = readsPerRow('zz_old');
  console.log(`[fuv] the same for the old view: ${before}`);
  assert.ok(before > 2000, 'the old view should fail that check, or it checks nothing');

  const file = path.join(MIGRATIONS, CANDIDATE);
  for (const [n, cte] of ['on_delivery_line', 'on_delivery', 'on_order_line', 'on_order'].entries()) {
    const join = `LEFT JOIN ${cte} p ON `;
    assert.equal(viewText(file).split(join).length, 2, `one join on ${cte}`);
    psql(as(viewText(file).replace(join, `${join}false AND `), `zz_wrong${n + 1}`));
  }
  sameFigures();

  const runFile = (f) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-1'], { input: readFileSync(f, 'utf8'), allowFailure: true });
  const refused = (r, code) => { assert.notEqual(r.status, 0, `expected ${code}, but it ran`); assert.match(r.stderr, new RegExp(code)); };
  const NEW_MD5 = md5(); const facts = kept();
  assert.match(facts, /security_invoker=true/);
  assert.equal(scalar(`SELECT has_table_privilege('anon', '${VIEW}', 'SELECT') || ' ' || has_table_privilege('authenticated', '${VIEW}', 'SELECT') || ' '
    || has_table_privilege('authenticated', '${VIEW}', 'INSERT, UPDATE, DELETE, TRUNCATE');`), 'false true false');
  const back = runFile(REVERSE); assert.equal(back.status, 0, back.stderr);
  assert.equal(md5(), OLD_MD5); assert.equal(kept(), facts, 'the reverse moved a grant, option, column or comment');
  refused(runFile(REVERSE), 'FASTER_UNBILLED_VIEW_REVERSE_PREFLIGHT');
  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${CANDIDATE.replace('.sql', '')}';`, { user: 'supabase_admin' });
  const again = applyAsOneMessage(file, { allowFailure: true }); assert.equal(again.status, 0, again.stderr);
  assert.equal(md5(), NEW_MD5); assert.equal(kept(), facts, 'the migration moved a grant, option, column or comment');
  refused(runFile(file), 'FASTER_UNBILLED_VIEW_PREFLIGHT');
  // the app's own Bill the rest and return cases (28 of them) through the new view; the chain ends by raising its pass
  const chain = runFile(path.join(ROOT, 'scripts', 'smoke', 'smoke-bill-rest-minus-returns.sql'));
  assert.match(chain.stderr, /SMOKE_PASS_ROLLBACK: X9 bill the rest minus returns/, chain.stderr);
  console.log('FASTER_UNBILLED_VIEW_PROOF_PASS');
} finally { if (process.env.KEEP !== '1') removeContainer(); }
