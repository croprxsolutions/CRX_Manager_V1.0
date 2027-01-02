#!/usr/bin/env node
/**
 * Proof for 20270510170000_quick_delivery_confirmed_price (contract cases D1-D8 and D10-D12,
 * docs/plans/2027-01-02-quick-delivery-confirmed-price-CONTRACT.md; D9 needs the real API and is run by hand).
 *
 * Builds a disposable database (checked-in baseline + every migration before the candidate), shows each mismatch being
 * saved by the previous version and records every row it writes, applies the candidate the way the apply script sends it
 * (one message), and then proves, as the signed-in `authenticated` caller: the same requests write the same rows, every
 * change is refused with nothing left behind, real waits on a second connection, retries, the recovery file and a
 * re-apply. Invented data only. Never touches the live project (--network none).
 * Prints QUICK_DELIVERY_CONFIRMED_PROOF_PASS.
 *
 * While iterating: UNDO_PATHS_CONTAINER=<name> QUICK_CONFIRMED_KEEP=1 leaves the database running (remove it by name).
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import {
  applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, id, NAME, psql, removeContainer,
  ROOT, scalar, seed, seedUsers, signIn, USERS,
} from './undo-paths/harness.mjs';

const CANDIDATE = '20270510170000_quick_delivery_confirmed_price.sql';
const STEM = path.basename(CANDIDATE, '.sql');
const CANDIDATE_PATH = path.join(ROOT, 'supabase', 'migrations', CANDIDATE);
const RECOVERY_PATH = path.join(ROOT, 'scripts', 'smoke', 'quick-delivery-confirmed-price-recovery.sql');

const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;
const OFFICE = id('b1');
const OFF = id('b3'); // a sales rep, deactivated after seeding
const CUST = { plain: id('4c1'), limit: id('4c2'), other: id('4c3'), free: id('4c4') };
const PROD = { full: id('4d1'), short: id('4d2'), noRow: id('4d3'), twin: id('4d4') };
const ALLOWED = { admin: ADMIN, sales_rep: REP, office: OFFICE };
const CHANGED = 'P0001 QUICK_DELIVERY_PRICE_CHANGED';

let checks = 0;
function check(name, observed, expected) {
  assert.equal(observed, expected, name);
  checks += 1;
  console.log(`  PASS  ${name}: ${observed}`);
}
const fileArgs = (...flags) => ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags];
/** A change another person makes, written straight to the row (the governed price screen has its own proof). */
const quietly = (sql) => `SET LOCAL session_replication_role = replica; ${sql} SET LOCAL session_replication_role = origin;`;
const commitChange = (sql) => psql(`BEGIN; ${quietly(sql)} COMMIT;`, { user: 'supabase_admin' });

/** lines: [product, quantity, sent price_cents (optional), sent unit_size (optional)] */
const items = (lines) => `jsonb_build_array(${lines.map(([p, q, cents, unit]) => `jsonb_build_object('product_id', '${PROD[p]}', 'quantity', ${q}${
  cents === undefined ? '' : `, 'price_cents', ${cents}`}${unit === undefined ? '' : `, 'unit_size', '${unit}'`})`).join(', ')})`;
const LINES = [['full', 10]];
const skipText = (skip) => (skip === null ? 'NULL' : String(skip));
const preview = ({ cust = 'plain', lines = LINES, skip = false } = {}) => `public.preview_quick_delivery('${CUST[cust]}', ${items(lines)}, ${skipText(skip)})`;
/** `confirmed` is SQL text for p_confirmed; left out, the call has only the eight old inputs. */
const call = ({ cust = 'plain', lines = LINES, driver = 'NULL', key = null, skip = false, confirmed } = {}) =>
  `public.create_quick_delivery(p_customer_id => '${CUST[cust]}', p_items => ${items(lines)}, p_driver_id => ${driver}, p_scheduled_date => DATE '2027-05-03',
    p_delivery_notes => '[QDC]', p_idempotency_key => ${key ? `'${key}'` : 'NULL'}, p_skip_invoice => ${skipText(skip)}${confirmed === undefined ? '' : `, p_confirmed => ${confirmed}`})`;

function seedFixtures() {
  const user = (uid, tag, role) => `('${uid}', 'qdc-${tag}@example.invalid', '{"full_name":"[QDC] ${tag}","role":"${role}"}'::jsonb)`;
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ${user(OFFICE, 'office', 'office')}, ${user(OFF, 'off-rep', 'sales_rep')} ON CONFLICT DO NOTHING;`);
  commitChange('UPDATE public.billing_m4_switch SET enabled = true;');
  const product = (key, name) => `INSERT INTO public.products (id, product_name, unit_size, epa_registration, product_form, inventory_unit)
      VALUES ('${PROD[key]}', '[QDC] ${name}', 'Gal', '999999-99999', 'liquid', 'Gal');`;
  const priced = (key) => `jsonb_build_object('product_id', '${PROD[key]}', 'row_version', 1, 'pricing_mode', 'price_driven',
      'new_cost', '6.35', 'tier1_price', '10.15', 'tier2_price', '10.05', 'tier3_price', '9.95')`;
  seed('quick-delivery-confirmed', `INSERT INTO public.customers (id, farm_name, account_number, assigned_sales_rep, assigned_tier, credit_limit_cents, default_commission_split, standing_discount_pct) VALUES
      ('${CUST.plain}', '[QDC] Plain Farm', '[QDC]-1', '${REP}', 1, 0, NULL, 5),
      ('${CUST.limit}', '[QDC] Limit Farm', '[QDC]-2', '${REP}', 2, 100, '{"splits":[{"recipient":"[UNDO] Rep","percentage":60},{"recipient":"[UNDO] Admin","percentage":40}]}', 12.5),
      ('${CUST.other}', '[QDC] Other Farm', '[QDC]-3', '${ADMIN}', 3, 0, NULL, 3.01),
      ('${CUST.free}', '[QDC] Free Farm', '[QDC]-4', '${REP}', 1, 0, NULL, 100);
    ${product('full', 'Full')} ${product('short', 'Short')} ${product('noRow', 'No row')} ${product('twin', 'Twin')}
    DO $price$
    DECLARE v jsonb;
    BEGIN
      v := public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(${Object.keys(PROD).map(priced).join(', ')}), '${ADMIN}', 'qdc-pricing-preview');
      PERFORM public.apply_product_pricing_change_set((v->>'change_set_id')::uuid, v->>'request_fingerprint', '${ADMIN}', 'qdc-pricing-apply');
    END
    $price$;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size) VALUES
      ('${PROD.full}', 'Main Warehouse', 5000, 20, 'Gal'), ('${PROD.short}', 'Main Warehouse', 3, 2, 'Gal'), ('${PROD.twin}', 'Main Warehouse', 5000, 0, 'Gal');`);
  psql(`BEGIN; ${claims(ADMIN)} UPDATE public.profiles SET is_active = false WHERE id = '${OFF}'; COMMIT;`);
  // Every row of every public table, so nothing a request writes can be missed.
  psql(`CREATE SCHEMA IF NOT EXISTS undo_paths;
    CREATE OR REPLACE FUNCTION undo_paths.snap() RETURNS TABLE (tbl text, r jsonb) LANGUAGE plpgsql AS $snap$
    DECLARE t record;
    BEGIN
      FOR t IN SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY 1 LOOP
        RETURN QUERY EXECUTE format('SELECT %L::text, to_jsonb(x) FROM public.%I x', t.relname, t.relname);
      END LOOP;
    END
    $snap$;
    -- Rows added (+) or replaced (-) since qdc_before, with ids, document numbers and clock times named instead of shown.
    CREATE OR REPLACE FUNCTION undo_paths.written(res jsonb) RETURNS text LANGUAGE plpgsql AS $written$
    BEGIN
      RETURN (WITH d AS (
    SELECT '+' AS sign, a.tbl, a.r FROM (SELECT * FROM undo_paths.snap() EXCEPT SELECT * FROM qdc_before) a
    UNION ALL SELECT '-', b.tbl, b.r FROM (SELECT * FROM qdc_before EXCEPT SELECT * FROM undo_paths.snap()) b
  ), names AS (
    SELECT res->>k AS value, '<' || k || '>' AS label FROM unnest(ARRAY['order_id', 'delivery_id', 'invoice_id', 'order_number', 'delivery_number', 'invoice_number']) k WHERE res->>k IS NOT NULL
    UNION ALL SELECT oi.id::text, '<line ' || oi.sort_order || '>' FROM public.order_items oi WHERE oi.order_id = (res->>'order_id')::uuid
    UNION ALL SELECT ii.id::text, '<invoice line ' || ii.sort_order || '>' FROM public.invoice_items ii WHERE ii.invoice_id = (res->>'invoice_id')::uuid
    UNION ALL SELECT co.id::text, '<commission ' || co.split_percentage || '>' FROM public.commissions co WHERE co.order_id = (res->>'order_id')::uuid
  ), rows AS (
    SELECT d.sign, d.tbl, regexp_replace((SELECT q.t FROM (
        WITH RECURSIVE n AS (SELECT row_number() OVER (ORDER BY value) i, value, label FROM names),
          s(i, t) AS (SELECT 0::bigint, (CASE WHEN d.tbl IN ('orders', 'deliveries', 'invoices', 'order_items') THEN d.r ELSE d.r - 'id' END)::text
            UNION ALL SELECT n.i, replace(s.t, n.value, n.label) FROM s JOIN n ON n.i = s.i + 1)
        SELECT t FROM s ORDER BY i DESC LIMIT 1) q), '"\\d{4}-\\d\\d-\\d\\dT[0-9:.]+(\\+00:00|Z)?"', '"<time>"', 'g') AS t
      FROM d)
  SELECT string_agg(rows.sign || rows.tbl || rows.t, ' ' ORDER BY rows.tbl, rows.sign, rows.t) FROM rows);
    END
    $written$;
    -- D6: a fault at the end of the private step. The change to make comes from a setting, so each probe names its own.
    CREATE OR REPLACE FUNCTION undo_paths.tamper() RETURNS trigger LANGUAGE plpgsql AS $tamper$
    BEGIN
      IF NEW.operation_type = 'delivery_created' AND current_setting('qdc.tamper', true) <> '' THEN
        PERFORM set_config('session_replication_role', 'replica', true);
        EXECUTE replace(replace(replace(current_setting('qdc.tamper'), '@d', quote_literal(NEW.entity_id)),
          '@o', quote_literal(NEW.new_values->>'order_id')), '@i', (SELECT quote_literal(i.id) FROM public.invoices i WHERE i.delivery_id = NEW.entity_id));
        PERFORM set_config('session_replication_role', 'origin', true);
      END IF;
      RETURN NULL;
    END
    $tamper$;`);
}

const SNAP = `(SELECT md5(string_agg(s.tbl || s.r::text, chr(10) ORDER BY s.tbl, s.r::text)) FROM undo_paths.snap() s)`;
const WRITTEN = 'undo_paths.written(r)';
const BEFORE = 'CREATE TEMP TABLE qdc_before ON COMMIT DROP AS SELECT * FROM undo_paths.snap();';
/** What the commit itself would run (the standing-discount step). */
const COMMIT_STEP = 'SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;';
/** The result object with this run's ids and numbers reduced to present or missing. */
const RESULT = `(SELECT jsonb_object_agg(e.key, CASE WHEN e.key ~ '_(id|number)$' AND e.value <> 'null'::jsonb THEN to_jsonb('set'::text) ELSE e.value END) FROM jsonb_each(r) e)`;
/** `stmt` must raise: `t` gets sqlstate, message up to its colon, and whether there is a detail or hint. */
const caught = (stmt) => `BEGIN ${asUser(stmt)} t := 'SAVED'; EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS f1 = PG_EXCEPTION_DETAIL, f2 = PG_EXCEPTION_HINT; t := SQLSTATE || ' ' || split_part(SQLERRM, ':', 1) || CASE WHEN f1 || f2 <> '' THEN ' +detail' ELSE '' END; END;`;
const SHOWN = `(SELECT 'order ' || trim_scale(o.total_price) || COALESCE(', invoice ' || (i.total_amount_cents / 100.0)::numeric(12,2), ', no invoice') FROM public.orders o LEFT JOIN public.invoices i ON i.order_id = o.id WHERE o.id = (r->>'order_id')::uuid)`;

const REQUESTS = {
  'with an invoice and a 5% discount': { key: 'qdc-a', driver: `'${DRIVER}'`, lines: [['full', 2.5]] },
  'without an invoice, no key': { skip: true },
  'short stock, over the credit limit, split commission, repeated product': { cust: 'limit', key: 'qdc-c', lines: [['full', 1.25], ['short', 4], ['noRow', 2], ['short', 1]] },
};
/** What each allowed role's request writes, every row, after the commit-time step. */
function rowsWritten(confirm) {
  const seen = {};
  for (const [role, uid] of Object.entries(ALLOWED)) {
    for (const [name, request] of Object.entries(REQUESTS)) {
      const r = attempt(uid, `${confirm ? asUser(`r3 := ${preview(request)};`) : ''} ${BEFORE}
        ${asUser(`r := ${call(confirm ? { ...request, confirmed: 'r3' } : request)};`)} ${COMMIT_STEP} v := ${RESULT}::text || ' ' || ${WRITTEN};`);
      assert.match(r, /^ok\|/, `${role}, ${name}: ${r}`);
      seen[`${role} ${name}`] = r;
    }
  }
  return seen;
}
const withoutFingerprint = (text) => text.replace(/"request_fingerprint": "[0-9a-f]{64}"/g, '"request_fingerprint": "<set>"');

const price = (key, tier, dollars) => `UPDATE public.products SET tier${tier}_price = ${dollars} WHERE id = '${PROD[key]}';`;
const customer = (key, set) => `UPDATE public.customers SET ${set} WHERE id = '${CUST[key]}';`;
/** Changes between the confirmation and the save. 10 gallons of Full at tier 1 is 10.15 each, 101.50, less 5% = 96.42. */
const MOVES = {
  'price rises': price('full', 1, 12.5),
  'price falls': price('full', 1, 8.25),
  'tier moves to another price': customer('plain', 'assigned_tier = 2'),
  'tier moves at the same price': `${price('full', 2, 10.15)} ${customer('plain', 'assigned_tier = 2')}`,
  'discount rate rises': customer('plain', 'standing_discount_pct = 10'),
  'discounts are switched off': 'UPDATE public.billing_m4_switch SET enabled = false;',
  'product unit changes': `UPDATE public.products SET inventory_unit = 'Qt', unit_size = 'Qt' WHERE id = '${PROD.full}';`,
  'price drops below cost': price('full', 1, 1),
  'price drops to zero': price('full', 1, 0),
};

function proveOldFault() {
  console.log('\n[previous version] the fault: what was sent as confirmed, and what is saved');
  const sent = { key: 'qdc-fault', lines: [['full', 10, 1015]] };
  const saved = (change) => attempt(ADMIN, `${change ? quietly(change) : ''} ${caught(`r := ${call(sent)};`)} ${COMMIT_STEP} v := 'sent 101.50, ' || t || ' ' || COALESCE(${SHOWN}, '');`);
  check('old: nothing changed (the 5% was never shown)', saved(), 'ok|sent 101.50, SAVED order 101.5, invoice 96.42');
  check('old: price rises', saved(MOVES['price rises']), 'ok|sent 101.50, SAVED order 125, invoice 118.75');
  check('old: tier moves to another price', saved(MOVES['tier moves to another price']), 'ok|sent 101.50, SAVED order 100.5, invoice 95.47');
  check('old: discount rate rises', saved(MOVES['discount rate rises']), 'ok|sent 101.50, SAVED order 101.5, invoice 91.35');
}

const catalog = () => scalar(`SELECT string_agg(concat_ws('|', p.proname, p.proowner::regrole, CASE WHEN p.prosecdef THEN 'definer' ELSE 'invoker' END, p.provolatile::text, p.proconfig::text,
    (SELECT string_agg(a.grantee::regrole::text, '+' ORDER BY a.grantee::regrole::text) FROM aclexplode(p.proacl) a)), ' ## ' ORDER BY p.proname COLLATE "C")
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('create_quick_delivery', '_create_quick_delivery_intent_impl_20260802', 'preview_quick_delivery', '_create_quick_delivery_confirmed', '_quick_delivery_saved_figures');`);
const PATH = '{"search_path=public, pg_temp"}';
const NEW_CATALOG = [`_create_quick_delivery_confirmed|postgres|invoker|v|${PATH}|postgres`, `_create_quick_delivery_intent_impl_20260802|postgres|definer|v|${PATH}|postgres`,
  `_quick_delivery_saved_figures|postgres|invoker|s|${PATH}|postgres`, `create_quick_delivery|postgres|definer|v|${PATH}|authenticated+postgres+service_role`,
  `preview_quick_delivery|postgres|invoker|s|${PATH}|authenticated+postgres`].join(' ## ');
const definitions = () => scalar(`SELECT md5(string_agg(pg_get_functiondef(p.oid), '' ORDER BY p.proname)) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ 'quick_delivery';`);

const drift = (fn) => psql(`DO $d$ DECLARE d text := pg_get_functiondef('${fn}'::regproc); BEGIN EXECUTE replace(d, 'AS $function$', 'AS $function$ -- drift' || chr(10)); END $d$;`);
function applyCandidate() {
  const r = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  assert.equal(r.status, 0, `candidate failed to apply:\n${r.stdout}\n${r.stderr}`);
}
function refusedApply(name, expected) {
  const was = definitions();
  const r = applyAsOneMessage(CANDIDATE_PATH, { allowFailure: true });
  check(`D12 ${name}`, /ERROR:\s+(QUICK_DELIVERY_CONFIRMED_[A-Z_]+: not the reviewed body|QUICK_DELIVERY_CONFIRMED_[A-Z_]+: expected exactly one version)/.exec(r.stderr)?.[1] ?? `applied ${r.stderr}`, expected);
  assert.equal(definitions(), was, `${name}: a refused apply must change nothing`);
}

function proveRefusals() {
  console.log('\n[D2, D3] something changes between the confirmation and the save');
  const confirm = (request, change, confirmed = 'r3') => attempt(ADMIN, `${asUser(`r3 := ${preview(request)};`)} ${quietly(change)} f0 := ${SNAP};
    ${caught(`r := ${call({ ...request, confirmed })};`)} v := t || ', nothing left ' || (f0 = ${SNAP});`);
  for (const [name, change] of Object.entries(MOVES)) {
    check(`D2 ${name}`, confirm({ key: 'qdc-d2' }, change), `ok|${CHANGED}, nothing left true`);
  }
  check('D2 two prices change, same total', confirm({ key: 'qdc-d2', lines: [['full', 1], ['twin', 1]] }, `${price('full', 1, 11.15)} ${price('twin', 1, 9.15)}`), `ok|${CHANGED}, nothing left true`);
  check('D2 another discount rate, same cents (5% and 5.01% of 10.15 are both 0.51)', confirm({ key: 'qdc-d2', lines: [['full', 1]] }, customer('plain', 'standing_discount_pct = 5.01')), `ok|${CHANGED}, nothing left true`);
  check('D2 control: nothing changes', confirm({ key: 'qdc-d2' }, 'PERFORM 1;'), 'ok|SAVED, nothing left false');
  check('D2 an old unit sent with the right confirmation saves', attempt(ADMIN, `${asUser(`r3 := ${preview()};`)} ${asUser(`r := ${call({ lines: [['full', 10, 1, 'Qt']], confirmed: 'r3' })};`)} ${COMMIT_STEP} v := ${SHOWN};`), 'ok|order 101.5, invoice 96.42');
  const skip = { key: 'qdc-d3', skip: true };
  for (const name of ['discount rate rises', 'discounts are switched off']) check(`D3 no invoice, ${name}`, confirm(skip, MOVES[name]), 'ok|SAVED, nothing left false');
  check('D3 no invoice, price rises', confirm(skip, MOVES['price rises']), `ok|${CHANGED}, nothing left true`);

  console.log('\n[D9 in the database] today\'s app sends line prices and no confirmation');
  const old = (change, cents = 1015) => attempt(ADMIN, `${quietly(change)} f0 := ${SNAP}; ${caught(`r := ${call({ key: 'qdc-old', lines: [['full', 10, cents]] })};`)}
    v := t || ', nothing left ' || (f0 = ${SNAP});`);
  check('D9 nothing changes', old('PERFORM 1;'), 'ok|SAVED, nothing left false');
  for (const name of ['price rises', 'price falls', 'tier moves to another price']) check(`D9 ${name}`, old(MOVES[name]), `ok|${CHANGED}, nothing left true`);
  for (const name of ['tier moves at the same price', 'discount rate rises']) check(`D9 ${name}: not noticed, as today`, old(MOVES[name]), 'ok|SAVED, nothing left false');
  check('D9 a price sent as null', old('PERFORM 1;', 'NULL'), `ok|${CHANGED}, nothing left true`);
  check('D9 a price sent as text', old('PERFORM 1;', "'1015'::text"), `ok|${CHANGED}, nothing left true`);
  check('D9 a price below cost gets today\'s refusal', /below/i.test(attempt(ADMIN, `${quietly(MOVES['price drops below cost'])} ${asUser(`r := ${call({ lines: [['full', 10, 1015]] })};`)} v := 'SAVED';`)) ? 'below cost' : 'other', 'below cost');
}

function proveTampering() {
  console.log('\n[D6] a saved line that a fault changed at the end of the private step');
  const request = { key: 'qdc-d6', lines: [['full', 10], ['twin', 10]] };
  psql(`CREATE TRIGGER zz_qdc_tamper AFTER INSERT ON public.financial_audit_log FOR EACH ROW EXECUTE FUNCTION undo_paths.tamper();
    ALTER FUNCTION undo_paths.tamper() OWNER TO supabase_admin; ALTER FUNCTION undo_paths.tamper() SECURITY DEFINER;`, { user: 'supabase_admin' });
  const invoiceCopy = `INSERT INTO public.invoice_items (invoice_id, order_item_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, sort_order, unit_size)
    SELECT invoice_id, order_item_id, product_id, description, quantity, 0, 0, 0, 3, unit_size FROM public.invoice_items WHERE invoice_id = @i AND sort_order = 1`;
  const line = (table, set, sort = 1) => `UPDATE public.${table} SET ${set} WHERE ${table === 'order_items' ? 'order_id = @o' : 'invoice_id = @i'} AND sort_order = ${sort}`;
  const cases = {
    'delivery line removed': `DELETE FROM public.delivery_items WHERE delivery_id = @d AND product_id = '${PROD.full}'`,
    'delivery line quantity': `UPDATE public.delivery_items SET quantity = 9 WHERE delivery_id = @d AND product_id = '${PROD.full}'`,
    'delivery line product': `UPDATE public.delivery_items SET product_id = '${PROD.twin}' WHERE delivery_id = @d AND product_id = '${PROD.full}'`,
    'invoice line removed': 'DELETE FROM public.invoice_items WHERE invoice_id = @i AND sort_order = 1',
    'invoice line doubled at no charge': invoiceCopy,
    'invoice line product, same price': line('invoice_items', `product_id = '${PROD.twin}'`),
    'invoice line order swapped': 'UPDATE public.invoice_items SET sort_order = 3 - sort_order WHERE invoice_id = @i',
    'invoice line quantity': line('invoice_items', 'quantity = 9'),
    'invoice line unit': line('invoice_items', "unit_size = 'Qt'"),
    'invoice line unit price': line('invoice_items', 'unit_price_cents = 1014'),
    'two invoice amounts, same total': 'UPDATE public.invoice_items SET extended_cents = extended_cents + CASE sort_order WHEN 1 THEN 1 ELSE -1 END WHERE invoice_id = @i AND sort_order < 3',
    'a charge line added': "INSERT INTO public.invoice_items (invoice_id, description, quantity, unit_price_cents, extended_cents, cost_cents, sort_order, charge_type) VALUES (@i, 'Freight', 1, 500, 500, 0, 3, 'freight')",
    'a delivery line of another order': `INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size) SELECT @d, o.id, o.product_id, 1, 0, 'Gal' FROM public.order_items o WHERE o.order_id <> @o ORDER BY o.id LIMIT 1`,
    'an invoice line of another order, at $0': `INSERT INTO public.invoice_items (invoice_id, order_item_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, sort_order, unit_size) SELECT @i, o.id, o.product_id, 'Stray', 1, 0, 0, 0, 3, 'Gal' FROM public.order_items o WHERE o.order_id <> @o ORDER BY o.id LIMIT 1`,
    'an invoice line with no order line, at $0': `INSERT INTO public.invoice_items (invoice_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, sort_order, unit_size) VALUES (@i, '${PROD.short}', 'Stray', 1, 0, 0, 0, 3, 'Gal')`,
    'an invoice line with no product and no order line, at $0': "INSERT INTO public.invoice_items (invoice_id, description, quantity, unit_price_cents, extended_cents, cost_cents, sort_order) VALUES (@i, 'Stray', 1, 0, 0, 0, 3)",
    'order line removed': 'DELETE FROM public.order_items WHERE order_id = @o AND sort_order = 2',
    'order line quantity': line('order_items', 'total_units_needed = 9'),
    'order line price level': line('order_items', 'price_tier_at_sale = 3'),
    'order line unit': line('order_items', "unit_size = 'Qt'"),
    'order total': 'UPDATE public.orders SET total_price = total_price + 1 WHERE id = @o',
    'discount rate on the draft': 'UPDATE public.invoice_standing_discount_rates SET rate_pct = 6 WHERE invoice_id = @i',
  };
  const run = (sql) => attempt(ADMIN, `${asUser(`r3 := ${preview(request)};`)} f0 := ${SNAP}; PERFORM set_config('qdc.tamper', $sql$${sql}$sql$, true);
    ${caught(`r := ${call({ ...request, confirmed: 'r3' })};`)} v := t || ', nothing left ' || (f0 = ${SNAP});`);
  try {
    check('D6 control: the fault changes nothing', run('UPDATE public.orders SET notes = notes WHERE id = @o'), 'ok|SAVED, nothing left false');
    // The whole save is refused (by this check, or by an older guard that meets the fault first), and the comparison itself sees it.
    const sees = (sql) => attempt(ADMIN, `${asUser(`r3 := ${preview(request)};`)} ${asUser(`r := ${call({ ...request, confirmed: 'r3' })};`)}
      ${quietly(`${sql.replaceAll('@o', "(r->>'order_id')::uuid").replaceAll('@d', "(r->>'delivery_id')::uuid").replaceAll('@i', "(r->>'invoice_id')::uuid")};`)}
      BEGIN PERFORM public._recompute_standing_discount_20261231((r->>'invoice_id')::uuid); EXCEPTION WHEN OTHERS THEN NULL; END; -- as the save does; an older guard may refuse here
      v := (public._quick_delivery_saved_figures((r->>'order_id')::uuid, (r->>'delivery_id')::uuid, (r->>'invoice_id')::uuid) IS DISTINCT FROM r3)::text;`);
    check('D6 control: the comparison sees no difference', sees('UPDATE public.orders SET notes = notes WHERE id = @o'), 'ok|false');
    // A second delivery line for one order line cannot be stored at all.
    check('D6 delivery line doubled', run(`INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size) SELECT delivery_id, order_item_id, product_id, quantity, 0, unit_size FROM public.delivery_items WHERE delivery_id = @d AND product_id = '${PROD.full}'`),
      'ok|23505 duplicate key value violates unique constraint "delivery_items_one_line_per_order_line" +detail, nothing left true');
    check('D6 a delivery line with no order line cannot be stored', run(`INSERT INTO public.delivery_items (delivery_id, product_id, quantity, quantity_delivered, unit_size) VALUES (@d, '${PROD.short}', 1, 0, 'Gal')`),
      'ok|23502 null value in column "order_item_id" of relation "delivery_items" violates not-null constraint +detail, nothing left true');
    for (const [name, sql] of Object.entries(cases)) {
      const whole = run(sql);
      const older = /^ok\|P0001 ((?:DELIVERY_INVOICE_EXCEEDS_DELIVERED|ORDER_INVOICE_LINE_INVALID)(?: \+detail)?)/.exec(whole)?.[1];
      check(`D6 ${name}${older ? ' (an older guard is first)' : ''}`, whole, `ok|${older ? `P0001 ${older}` : CHANGED}, nothing left true`);
      check(`D6 ${name}: the comparison sees it`, sees(sql), 'ok|true');
    }
  } finally {
    psql('DROP TRIGGER zz_qdc_tamper ON public.financial_audit_log;', { user: 'supabase_admin' });
  }
}

function proveRetries() {
  console.log('\n[D7, D8] the same request again, and a new confirmation on the same key');
  const stopAll = `${MOVES['price drops to zero']} UPDATE public.products SET is_active = false WHERE id = '${PROD.full}'; ${customer('other', 'is_active = false, assigned_tier = 1')}`;
  check('D7 a sales rep, another rep\'s customer, then price, tier, product and customer change', attempt(REP, `${asUser(`r3 := ${preview({ cust: 'other' })};`)}
    ${asUser(`r := ${call({ cust: 'other', key: 'qdc-d7', confirmed: 'r3' })};`)} ${COMMIT_STEP} ${quietly(stopAll)} f0 := ${SNAP};
    ${asUser(`r2 := ${call({ cust: 'other', key: 'qdc-d7', confirmed: 'r3' })};`)} v := 'same result ' || (r = r2) || ', nothing more written ' || (f0 = ${SNAP});`), 'ok|same result true, nothing more written true');
  check('D7 a receipt from before the change, its old-style request, after the price changed', attempt(ADMIN, `${quietly(MOVES['price rises'])} f0 := ${SNAP};
    ${asUser(`r := ${call({ key: 'qdc-old-bound', lines: [['full', 10, 1015]] })};`)} v := 'same result ' || (r = (SELECT result FROM public.idempotency_keys WHERE idempotency_key = 'qdc-old-bound')) || ', nothing more written ' || (f0 = ${SNAP});`),
  'ok|same result true, nothing more written true');
  check('D7 a receipt with no owner', attempt(ADMIN, `${caught(`r := ${call({ key: 'qdc-old-unowned' })};`)} v := t;`), 'ok|22023 IDEMPOTENCY_INTENT_MISMATCH +detail');
  check('D7 the same key with another confirmation', attempt(ADMIN, `${asUser(`r3 := ${preview()};`)} ${asUser(`r := ${call({ key: 'qdc-d7', confirmed: 'r3' })};`)}
    ${caught(`r2 := ${call({ key: 'qdc-d7', confirmed: `jsonb_set(r3, '{order_total_cents}', '1')` })};`)} v := t;`), 'ok|22023 IDEMPOTENCY_INTENT_MISMATCH +detail');
  check('D8 refused, then confirmed at the new price on the same key', attempt(ADMIN, `SELECT count(*) INTO n FROM public.orders; ${asUser(`r3 := ${preview()};`)} ${quietly(MOVES['price rises'])}
    ${caught(`r := ${call({ key: 'qdc-d8', confirmed: 'r3' })};`)} ${asUser(`r3 := ${preview()};`)} ${asUser(`r := ${call({ key: 'qdc-d8', confirmed: 'r3' })};`)} ${COMMIT_STEP}
    v := t || ', then ' || ${SHOWN} || ', orders made ' || ((SELECT count(*) FROM public.orders) - n);`), `ok|${CHANGED}, then order 125, invoice 118.75, orders made 1`);
}

/** Confirmations that are not the preview's answer (r3). */
const ODD = {
  'an empty object': `'{}'::jsonb`, 'a list': `'[]'::jsonb`, 'a number': `'5'::jsonb`, 'a word': `'"yes"'::jsonb`,
  'lines missing': `r3 - 'lines'`, 'no lines': `jsonb_set(r3, '{lines}', '[]')`, 'an extra line': `jsonb_set(r3, '{lines}', (r3->'lines') || (r3->'lines'))`,
  'a line that is null': `jsonb_set(r3, '{lines}', '[null]')`, 'a price as text': `jsonb_set(r3, '{lines,0,unit_price_cents}', '"1015"')`,
  'the invoice part missing': `r3 - 'invoice'`, 'the invoice part null': `jsonb_set(r3, '{invoice}', 'null')`, 'something extra': `r3 || '{"x": 1}'`,
  'lines that are a number': `jsonb_set(r3, '{lines}', '5')`, 'lines that are an object': `jsonb_set(r3, '{lines}', '{"a": 1}')`, 'only lines, a number': `'{"lines": 5}'::jsonb`,
  'lines that are numbers': `jsonb_set(r3, '{lines}', '[5]')`,
};
function proveCallers() {
  console.log('\n[D10] no key, odd confirmations, and callers who may not');
  check('D10 no key, confirmed', attempt(OFFICE, `${asUser(`r3 := ${preview()};`)} ${asUser(`r := ${call({ confirmed: 'r3' })};`)} ${COMMIT_STEP} v := ${SHOWN};`), 'ok|order 101.5, invoice 96.42');
  check('D10 no key, price changed', attempt(OFFICE, `${asUser(`r3 := ${preview()};`)} ${quietly(MOVES['price falls'])} ${caught(`r := ${call({ confirmed: 'r3' })};`)} v := t;`), `ok|${CHANGED}`);
  for (const [name, sql] of Object.entries(ODD)) {
    check(`D10 ${name}`, attempt(ADMIN, `${asUser(`r3 := ${preview()};`)} ${caught(`r := ${call({ key: 'qdc-d10', confirmed: sql })};`)} v := t;`), `ok|${CHANGED}`);
  }
  check('D10 an invoice confirmed, none asked for', attempt(ADMIN, `${asUser(`r3 := ${preview()};`)} ${caught(`r := ${call({ skip: true, confirmed: 'r3' })};`)} v := t;`), `ok|${CHANGED}`);
  check('D10 an empty invoice choice means no invoice', attempt(ADMIN, `${asUser(`r3 := ${preview({ skip: null })};`)} ${asUser(`r := ${call({ skip: null, confirmed: 'r3' })};`)} v := ${SHOWN};`), 'ok|order 101.5, no invoice');
  const print = (confirmed) => `${asUser(`r := ${call({ key: 'qdc-null', confirmed })};`)} SELECT request_fingerprint INTO t2 FROM public.idempotency_keys WHERE idempotency_key = 'qdc-null';`;
  const unsent = attempt(ADMIN, `${print(undefined)} v := t2;`);
  assert.match(unsent, /^ok\|[0-9a-f]{64}$/);
  check('D10 SQL null is not sent: same fingerprint', String(attempt(ADMIN, `${print('NULL')} v := t2;`) === unsent), 'true');
  check('D10 JSON null is not sent: same fingerprint', String(attempt(ADMIN, `${print("'null'::jsonb")} v := t2;`) === unsent), 'true');
  check('D10 a confirmation changes the fingerprint', String(attempt(ADMIN, `${asUser(`r3 := ${preview()};`)} ${print('r3')} v := t2;`) === unsent), 'false');

  for (const [who, uid] of [['driver', DRIVER], ['applicator', APPLICATOR], ['deactivated sales rep', OFF]]) {
    check(`D10 ${who}: preview`, attempt(uid, `${caught(`r := ${preview()};`)} v := t;`), 'ok|P0001 INSUFFICIENT_ROLE');
    check(`D10 ${who}: create`, attempt(uid, `${caught(`r := ${call({ confirmed: `'{}'::jsonb` })};`)} v := t;`), 'ok|P0001 INSUFFICIENT_ROLE');
  }
  const asRole = (role, stmt, before = '') => attempt(ADMIN, `${before} BEGIN SET LOCAL ROLE ${role}; ${stmt} t := 'NOT REFUSED'; EXCEPTION WHEN OTHERS THEN t := SQLSTATE || ' ' || split_part(SQLERRM, ':', 1); END; RESET ROLE; v := t;`);
  const nobody = `PERFORM set_config('request.jwt.claims', '', true); PERFORM set_config('request.jwt.claim.sub', '', true);`;
  for (const [fn, stmt] of [['preview_quick_delivery', `r := ${preview()};`], ['create_quick_delivery', `r := ${call()};`]]) {
    check(`D10 signed out: ${fn}`, asRole('anon', stmt), `ok|42501 permission denied for function ${fn}`);
    check(`D10 signed in as nobody: ${fn}`, asRole('authenticated', stmt, nobody), 'ok|P0001 AUTH_REQUIRED');
  }
  for (const role of ['authenticated', 'service_role']) {
    check(`D10 ${role} cannot run the private check step`, asRole(role, `r := public._create_quick_delivery_confirmed('${CUST.plain}', ${items(LINES)}, NULL, DATE '2027-05-03', NULL, NULL, NULL, false, NULL);`), 'ok|42501 permission denied for function _create_quick_delivery_confirmed');
    check(`D10 ${role} cannot run the private figures`, asRole(role, `r := public._quick_delivery_saved_figures(NULL, NULL, NULL);`), 'ok|42501 permission denied for function _quick_delivery_saved_figures');
  }
}

function provePreview() {
  console.log('\n[D11] what the preview returns');
  check('D11 staff logins cannot read a cost', scalar(`SELECT has_column_privilege('authenticated', 'public.products', 'current_cost', 'SELECT')::text;`), 'false');
  for (const [role, uid] of Object.entries(ALLOWED)) {
    for (const cust of ['other', 'limit']) {
      check(`D11 ${role}, ${cust} customer: same answer with the save's rights, no cost`, attempt(uid, `${asUser(`r := ${preview({ cust, lines: [['full', 3], ['short', 1]] })};`)} r2 := ${preview({ cust, lines: [['full', 3], ['short', 1]] })};
        v := 'same ' || (r = r2) || ', names ' || (SELECT string_agg(DISTINCT k, ',' ORDER BY k) FROM (SELECT jsonb_object_keys(r) k UNION ALL SELECT jsonb_object_keys(r->'invoice') UNION ALL SELECT jsonb_object_keys(l) FROM jsonb_array_elements(r->'lines') l) s);`),
      'ok|same true, names amount_cents,discount_cents,discount_pct,invoice,lines,order_total_cents,price_tier,product_id,quantity,sales_tax_cents,total_cents,unit,unit_price_cents');
    }
  }
  check('D11 its body names no cost, margin or profit', scalar(`SELECT (prosrc ~* 'cost|margin|profit')::text FROM pg_proc WHERE proname = 'preview_quick_delivery';`), 'false');
  check('D11 it writes nothing', attempt(ADMIN, `f0 := ${SNAP}; ${asUser(`r := ${preview()};`)} v := (f0 = ${SNAP})::text;`), 'ok|true');
  const refused = (name, sql, expected, change) => check(`D11 ${name}`, attempt(ADMIN, `${change ? quietly(change) : ''} BEGIN ${asUser(`r := ${sql};`)} t := 'ANSWERED'; EXCEPTION WHEN OTHERS THEN t := SQLERRM; END; v := t;`), `ok|${expected}`);
  refused('inactive product, by name', preview(), 'Product not found or inactive: [QDC] Full', `UPDATE public.products SET is_active = false WHERE id = '${PROD.full}';`);
  refused('inactive customer', preview(), 'Customer is inactive', customer('plain', 'is_active = false'));
  refused('no products', preview().replace(items(LINES), `'[]'::jsonb`), 'At least one item is required');
  for (const qty of ['0', '-1', `'NaN'`, `'Infinity'`, 'NULL']) refused(`quantity ${qty}`, preview({ lines: [['full', qty]] }), 'Every line needs a quantity above 0');
  check('D11 the refusal says no amount', attempt(ADMIN, `${asUser(`r3 := ${preview()};`)} ${quietly(MOVES['price rises'])} BEGIN ${asUser(`r := ${call({ confirmed: 'r3' })};`)} t := 'SAVED'; EXCEPTION WHEN OTHERS THEN t := SQLERRM; END; v := t;`),
    'ok|QUICK_DELIVERY_PRICE_CHANGED: the figures are not the ones that were confirmed. Check them and confirm again.');
}

/** The save's own refusals that the preview does not foresee. The screen shows each in plain words, not as a changed price. */
function proveUnforeseen() {
  console.log('\n[refusals the preview does not foresee] the preview answers, the save is refused by an existing rule');
  const product = (set) => `UPDATE public.products SET ${set} WHERE id = '${PROD.full}';`;
  const cases = {
    'priced below cost': [product('tier1_price = 1'), 10, 'BELOW_COST'],
    'no price set': [product('tier1_price = NULL, tier2_price = NULL, tier3_price = NULL'), 10, 'ORDER_PRICE_MISSING'],
    'no cost set': [product('current_cost = NULL'), 10, 'COST_BASIS_REQUIRED'],
    'part of a whole item': [product("inventory_unit = 'Ea', unit_size = 'Ea', product_form = 'each'"), 2.5, 'WHOLE_ITEMS_ONLY'],
    'unit is not the stock unit': [product("unit_size = 'Qt'"), 10, 'LINE_UNIT_NOT_STOCK_UNIT'],
    'commission shares do not add to 100%': [customer('plain', `default_commission_split = '{"splits":[{"recipient":"[UNDO] Rep","percentage":60}]}'`), 10, 'Customer commission splits must sum to 100'],
  };
  for (const [name, [change, qty, expected]] of Object.entries(cases)) {
    for (const [role, uid] of Object.entries(ALLOWED)) {
      const request = { lines: [['full', qty]] };
      const seen = attempt(uid, `${quietly(change)} ${asUser(`r3 := ${preview(request)};`)} f0 := ${SNAP}; ${caught(`r := ${call({ ...request, key: 'qdc-unforeseen', confirmed: 'r3' })};`)} v := t || ', nothing left ' || (f0 = ${SNAP});`);
      assert.ok(seen.includes(expected), `${role}, ${name}: ${seen}`);
      check(`${role}, ${name}`, seen.slice(-17), ', nothing left true'.slice(-17));
      console.log(`        ${seen}`);
    }
  }
}

/** D5: a committed run. Every save sends its own preview; half-way through each transaction the switch moves. */
function proveManySaves() {
  console.log('\n[D5] many mixed saves, committed');
  commitChange(`CREATE TABLE undo_paths.fuzz (i int PRIMARY KEY, pv jsonb, r jsonb, before_commit jsonb, audit int); GRANT ALL ON undo_paths.fuzz TO postgres;
    INSERT INTO public.customers (id, farm_name, credit_limit_cents, assigned_tier, standing_discount_pct) SELECT md5('c'||g)::uuid, '[QDC] Mixed '||g, 0, 1+g%3, (ARRAY[0,0.01,3.01,5,12.5,33.33,100])[1+g%7] FROM generate_series(1,21) g;
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, container_unit, current_cost, tier1_price, tier2_price, tier3_price, is_active)
      SELECT md5('p'||g)::uuid, '[QDC] Mixed P'||g, 'liquid', 'Gal', CASE WHEN g%6=0 THEN 'gal' ELSE 'Gal' END, 'Gal', 'Gal', 0.01, (ARRAY[0.01,0.05,3.33,5.50,25.75,1234.50])[1+g%6],
        CASE WHEN g%4=0 THEN NULL ELSE (ARRAY[0.02,5.51,7.77])[1+g%3] END, CASE WHEN g%5=0 THEN NULL ELSE 9.99 END, true FROM generate_series(1,24) g;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked) SELECT md5('p'||g)::uuid, 'Main Warehouse', 1000000, 0 FROM generate_series(1,24) g;
    INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, container_unit, current_cost, tier1_price, tier2_price, tier3_price, is_active,
        no_cost_eligible, no_cost_item, no_cost_item_reason, no_cost_item_marked_by, no_cost_item_marked_at)
      VALUES (md5('p25')::uuid, '[QDC] Mixed water', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 0, 0, 0, 0, true, true, true, 'Invented water', '${ADMIN}', now());`);
  const batch = (from, to) => `BEGIN;
    DO $fuzz$
    DECLARE roles uuid[] := ARRAY['${ADMIN}', '${REP}', '${OFFICE}']::uuid[]; i int; n int; v_items jsonb; cust uuid; skip boolean; pv jsonb; r jsonb;
    BEGIN
      FOR i IN ${from}..${to} LOOP
        IF i % 20 = 0 THEN UPDATE public.billing_m4_switch SET enabled = (i % 40 <> 0); END IF;
        cust := md5('c'||(1+i%21))::uuid; skip := i%5 = 0; n := CASE WHEN i = ${to} THEN 200 ELSE 1+i%5 END;
        SELECT jsonb_agg(jsonb_build_object('product_id', md5('p'||(1+(CASE WHEN i%4=0 THEN i%24 ELSE (i*7+k*5)%24 END)))::uuid, 'quantity', (ARRAY[1,10,2.5,1.13,1.63,1.1299,1.333333,1024.09,2.01])[1+(i+k)%9], 'unit_size', 'Gal', 'price_cents', 1)) INTO v_items FROM generate_series(1,n) k;
        IF i % 7 = 3 THEN v_items := v_items || jsonb_build_object('product_id', md5('p25')::uuid, 'quantity', 5); END IF; -- an admin-marked no-cost item sells at $0
        PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', roles[1+i%3], 'role', 'authenticated')::text, true);
        PERFORM set_config('request.jwt.claim.sub', roles[1+i%3]::text, true);
        SET LOCAL ROLE authenticated;
        pv := public.preview_quick_delivery(cust, v_items, skip);
        r := public.create_quick_delivery(p_customer_id => cust, p_items => v_items, p_idempotency_key => 'qdc-fuzz-'||i, p_skip_invoice => skip, p_confirmed => pv);
        RESET ROLE;
        INSERT INTO undo_paths.fuzz VALUES (i, pv, r, public._quick_delivery_saved_figures((r->>'order_id')::uuid, (r->>'delivery_id')::uuid, (r->>'invoice_id')::uuid),
          (SELECT count(*) FROM public.financial_audit_log WHERE entity_id IN ((r->>'order_id')::uuid, (r->>'delivery_id')::uuid, (r->>'invoice_id')::uuid)));
      END LOOP;
    END
    $fuzz$;
    COMMIT;`;
  for (const [from, to] of [[1, 120], [121, 240]]) psql(batch(from, to));
  commitChange('UPDATE public.billing_m4_switch SET enabled = true;');
  check('D5 saves, preview = rows before commit, = rows after commit', scalar(`SELECT count(*) || ', ' || count(*) FILTER (WHERE f.pv = f.before_commit) || ', ' || count(*) FILTER (WHERE f.pv =
      public._quick_delivery_saved_figures((r->>'order_id')::uuid, (r->>'delivery_id')::uuid, (r->>'invoice_id')::uuid)) FROM undo_paths.fuzz f;`), '240, 240, 240');
  check('D5 audit rows added at commit', scalar(`SELECT sum((SELECT count(*) FROM public.financial_audit_log WHERE entity_id IN ((r->>'order_id')::uuid, (r->>'delivery_id')::uuid, (r->>'invoice_id')::uuid)) - f.audit)::text FROM undo_paths.fuzz f;`), '0');
  check('D5 most standing discount lines on one draft', scalar(`SELECT max(n)::text FROM (SELECT count(*) n FROM public.invoice_items WHERE charge_type = 'standing_discount' GROUP BY invoice_id) s;`), '1');
  const mix = scalar(`SELECT concat_ws(', ', count(*) FILTER (WHERE (pv#>>'{invoice,discount_cents}')::bigint > 0) > 50, count(*) FILTER (WHERE r->>'invoice_id' IS NULL) > 40, count(*) FILTER (WHERE (pv#>>'{invoice,total_cents}') = '0' AND (pv->>'order_total_cents')::bigint > 0) > 5,
    count(*) FILTER (WHERE jsonb_array_length(pv->'lines') >= 200) >= 1, count(*) FILTER (WHERE pv->'lines' @> '[{"unit_price_cents": 0}]') > 20, count(*) FILTER (WHERE (pv#>>'{invoice,discount_pct}')::numeric > 0 AND (pv#>>'{invoice,discount_cents}') = '0') > 0) FROM undo_paths.fuzz;`);
  check('D5 the mix held discounts, no-invoice saves, $0 drafts, a 200-line order, $0 no-cost lines and a rate that rounds to nothing', mix, 't, t, t, t, t, t');
  // The draft total worked out again here, in whole cents, from the saved order lines.
  const rows = JSON.parse(scalar(`SELECT jsonb_agg(jsonb_build_object('lines', (SELECT jsonb_agg((total_price * 100)::bigint::text) FROM public.order_items WHERE order_id = (r->>'order_id')::uuid), 'pct', pv#>>'{invoice,discount_pct}', 'total', (SELECT total_amount_cents::text FROM public.invoices WHERE id = (r->>'invoice_id')::uuid))) FROM undo_paths.fuzz WHERE r->>'invoice_id' IS NOT NULL;`));
  const wrong = rows.filter(({ lines, pct, total }) => {
    const order = lines.reduce((sum, cents) => sum + BigInt(cents), 0n);
    const [whole, part = ''] = pct.split('.');
    const rate = BigInt(whole + part.padEnd(6, '0')); // millionths of a percent
    const discount = (order * rate * 2n + 100_000_000n) / 200_000_000n; // half a cent rounds up
    return order - discount !== BigInt(total);
  });
  check(`D5 draft totals worked out again outside the database, of ${rows.length} that differ`, String(wrong.length), '0');
}

/** One more real connection, inside a transaction. */
function openSession(app, user = 'postgres') {
  const child = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', user, '-d', 'postgres', '-X', '-q', '-A', '-t'], { cwd: ROOT, timeout: 60_000 });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (c) => { out += c; });
  child.stdin.on('error', (e) => { out += e.message; });
  const done = new Promise((resolve) => child.once('close', () => resolve(out)));
  child.stdin.write(`SET application_name = '${app}';\nBEGIN;\n`);
  return { child, done, output: () => out, run: (sql) => child.stdin.write(`${sql}\n`) };
}
async function until(sql, message, session) {
  for (const deadline = Date.now() + 25_000; Date.now() < deadline; await setTimeout(50)) if (scalar(sql) === 't') return;
  throw new Error(`${message}\n${session?.output() ?? ''}`);
}
const idle = (app, mark) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '${app}' AND state = 'idle in transaction' AND query LIKE '%${mark}%');`;
const waitsOn = (caller, holder) => `SELECT EXISTS (SELECT 1 FROM pg_stat_activity a, pg_stat_activity b WHERE a.application_name = '${holder}' AND b.application_name = '${caller}'
  AND b.wait_event_type = 'Lock' AND a.pid = ANY (pg_blocking_pids(b.pid)));`;

/**
 * D7: a matching retry reads its receipt, and the receipt expires and is cleaned up by another connection before the
 * retry ends. check_idempotency, the second lookup, gets a pause of its own here so the clean-up lands exactly between
 * the two lookups; a version that looks only once never reaches the pause.
 */
async function proveCleanedReceipt(when, { confirm, expected }) {
  const key = `qdc-expiring-${when.replace(/[^a-z]+/g, '-')}`;
  const lines = [['full', 10, 1015]];
  const original = docker(fileArgs('-A', '-t'), { input: "SELECT pg_get_functiondef('public.check_idempotency'::regproc);" }).stdout;
  const confirmed = confirm ? `$c$${scalar(`BEGIN; ${claims(ADMIN)} SET LOCAL ROLE authenticated; SELECT ${preview({ lines })}; COMMIT;`)}$c$::jsonb` : undefined;
  const request = call({ key, lines, confirmed });
  check(`${key} stored`, attempt(ADMIN, `${asUser(`r := ${request};`)} v := 'stored';`, { commit: true }), 'ok|stored');
  const first = scalar(`SELECT result FROM public.idempotency_keys WHERE idempotency_key = '${key}';`);
  const orders = Number(scalar('SELECT count(*) FROM public.orders;'));
  psql(`DO $d$ BEGIN EXECUTE regexp_replace(pg_get_functiondef('public.check_idempotency'::regproc), 'BEGIN',
    'BEGIN IF current_setting(''qdc.pause'', true) = ''on'' THEN PERFORM pg_advisory_xact_lock(4242424242); END IF;'); END $d$;
    UPDATE public.idempotency_keys SET expires_at = clock_timestamp() + interval '2 seconds' WHERE idempotency_key = '${key}';`);
  commitChange(MOVES['price rises']);
  const sessions = [];
  const open = (...args) => { const s = openSession(...args); sessions.push(s); return s; };
  try {
    const gate = open('qdc-gate');
    gate.run('SELECT pg_advisory_xact_lock(4242424242);\nSELECT 1 /* gate-held */;');
    const caller = open('qdc-caller');
    caller.run(`SET LOCAL qdc.pause = 'on';\nSELECT 1 /* caller-began */;`); // its now() is before the expiry
    await until(idle('qdc-gate', 'gate-held'), 'the gate was never held', gate);
    await until(idle('qdc-caller', 'caller-began'), 'the caller never began', caller);
    await until(`SELECT (expires_at < clock_timestamp()) FROM public.idempotency_keys WHERE idempotency_key = '${key}';`, 'the receipt never expired');
    const cleaner = open('qdc-cleaner');
    cleaner.run("DELETE FROM public.idempotency_keys WHERE expires_at < now();\nSELECT 1 /* cleaner-deleted */;");
    await until(idle('qdc-cleaner', 'cleaner-deleted'), 'the clean-up never ran', cleaner);
    caller.child.stdin.end(`${claims(ADMIN)}\nSET LOCAL ROLE authenticated;\nSELECT 'same answer ' || (${request} = $f$${first}$f$::jsonb);\nCOMMIT;\n`);
    let paused = false;
    for (const deadline = Date.now() + 25_000; Date.now() < deadline && !/same answer|ERROR/.test(caller.output()); await setTimeout(50)) {
      if (scalar(waitsOn('qdc-caller', 'qdc-gate')) === 't') { paused = true; break; }
    }
    cleaner.child.stdin.end('COMMIT;\n');
    await cleaner.done;
    gate.child.stdin.end('COMMIT;\n');
    const out = await caller.done;
    const seen = /same answer \w+/.exec(out)?.[0] ?? /ERROR:\s+([^\n]*)/.exec(out)?.[1] ?? out;
    const made = Number(scalar('SELECT count(*) FROM public.orders;')) - orders;
    const extra = made ? ` at ${scalar('SELECT trim_scale(total_price) FROM public.orders ORDER BY created_at DESC LIMIT 1;')}` : '';
    const receipt = scalar(`SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = '${key}';`);
    check(`D7 ${when}: the receipt is cleaned up during a matching retry`, `${seen}, looked it up again ${paused}, more orders ${made}${extra}, receipts left ${receipt}`, expected);
  } finally {
    for (const s of sessions) s.child.kill();
    psql(original, { user: 'supabase_admin' });
    commitChange(price('full', 1, 10.15));
  }
}
const ONE_DELIVERY = 'same answer true, looked it up again false, more orders 0, receipts left 0';

/** D4: the caller waits on a lock a second connection holds; that connection makes the change and commits. */
async function proveWait(name, { waitOn, change, expected, request = {}, callerSet = '', uid = ADMIN, seeded = false }) {
  const key = `qdc-d4-${name.replace(/[^a-z]+/g, '-')}`;
  const full = { ...request, key };
  const confirmed = scalar(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; SELECT ${preview(full)}; COMMIT;`);
  if (seeded) check(`${key} stored`, attempt(uid, `${asUser(`r := ${call({ ...full, confirmed: `$c$${confirmed}$c$::jsonb` })};`)} v := 'stored';`, { commit: true }), 'ok|stored');
  const rows = () => scalar(`SELECT concat_ws(' ', (SELECT count(*) FROM public.orders), (SELECT count(*) FROM public.deliveries), (SELECT count(*) FROM public.invoices), (SELECT count(*) FROM public.inventory_transactions),
    (SELECT sum(quantity_prebooked) FROM public.inventory), (SELECT count(*) FROM public.financial_audit_log), (SELECT count(*) FROM public.commissions), (SELECT count(*) FROM public.notifications), (SELECT count(*) FROM public.activity_feed), (SELECT count(*) FROM public.idempotency_keys));`);
  const before = rows();
  const holder = openSession('qdc-holder', 'supabase_admin');
  let caller;
  try {
    holder.child.stdin.write(`${waitOn === 'key' ? `SELECT pg_advisory_xact_lock(hashtextextended('crx:idempotency:${key}', 0));`
      : `SELECT 1 FROM public.inventory WHERE product_id = '${PROD.full}' FOR UPDATE;`}\nSELECT 1 /* qdc-ready */;\n`);
    await until(idle('qdc-holder', 'qdc-ready'), 'the holder never got ready', holder);
    caller = openSession('qdc-caller');
    caller.child.stdin.end(`${callerSet}\n${claims(uid)}\nSET LOCAL ROLE authenticated;\nSELECT 'SAVED' WHERE ${call({ ...full, confirmed: `$c$${confirmed}$c$::jsonb` })} IS NOT NULL;\nCOMMIT;\n`);
    if (!callerSet) {
      await until(waitsOn('qdc-caller', 'qdc-holder'), 'the caller never waited', caller);
    } else await caller.done;
    holder.child.stdin.end(`${change ? quietly(change) : ''}\nCOMMIT;\n`);
    await holder.done;
    const out = (await caller.done).trim();
    const raised = /ERROR:\s+([^\n]*)/.exec(out)?.[1];
    const seen = raised === undefined ? (/SAVED/.test(out) ? 'SAVED' : out) : /below.*cost/i.test(raised) ? 'below cost' : raised.split(':')[0];
    check(`D4 ${name}, waiting on the ${waitOn}`, `${seen}, nothing left ${before === rows()}`, `${expected}, nothing left ${seeded || expected !== 'SAVED'}`);
  } finally {
    holder.child.kill();
    caller?.child.kill();
  }
  return { full, confirmed };
}
async function proveWaits() {
  console.log('\n[D4] two real connections');
  const reset = `${price('full', 1, 10.15)} ${price('full', 2, 10.05)} ${customer('plain', 'assigned_tier = 1, standing_discount_pct = 5, is_active = true')} UPDATE public.products SET is_active = true WHERE id = '${PROD.full}';
    UPDATE public.profiles SET is_active = true, role = 'sales_rep' WHERE id = '${REP}';`;
  const refused = 'QUICK_DELIVERY_PRICE_CHANGED';
  const productOff = `UPDATE public.products SET is_active = false WHERE id = '${PROD.full}';`;
  const customerOff = customer('plain', 'is_active = false');
  const cases = [
    ['price rises', { waitOn: 'key', change: MOVES['price rises'], expected: refused }],
    ['tier moves at the same price', { waitOn: 'key', change: MOVES['tier moves at the same price'], expected: refused }],
    ['discount rate rises', { waitOn: 'key', change: MOVES['discount rate rises'], expected: refused }],
    ['price drops below cost', { waitOn: 'key', change: MOVES['price drops below cost'], expected: refused }],
    ['product turned off', { waitOn: 'key', change: productOff, expected: 'Product not found or inactive' }],
    ['customer turned off', { waitOn: 'key', change: customerOff, expected: 'Customer is inactive' }],
    ['price rises', { waitOn: 'stock', change: MOVES['price rises'], expected: refused }],
    ['price falls', { waitOn: 'stock', change: MOVES['price falls'], expected: refused }],
    ['tier moves at the same price', { waitOn: 'stock', change: MOVES['tier moves at the same price'], expected: refused }],
    ['discount rate rises', { waitOn: 'stock', change: MOVES['discount rate rises'], expected: refused }],
    ['price drops below cost', { waitOn: 'stock', change: MOVES['price drops below cost'], expected: 'below cost' }],
    ['product turned off', { waitOn: 'stock', change: productOff, expected: 'PRODUCT_INACTIVE' }],
    ['customer turned off', { waitOn: 'stock', change: customerOff, expected: 'CUSTOMER_INACTIVE_NEW_WORK' }],
    ['no invoice and the discount rate rises', { waitOn: 'stock', change: MOVES['discount rate rises'], request: { skip: true }, expected: 'SAVED' }],
    ['nothing changes', { waitOn: 'stock', expected: 'SAVED' }],
    // A matching retry of a stored receipt: it returns the first answer and writes nothing, unless the user lost the right meanwhile.
    ['a retry, price rises', { waitOn: 'key', seeded: true, uid: REP, change: MOVES['price rises'], expected: 'SAVED' }],
    ['a retry, the user is deactivated', { waitOn: 'key', seeded: true, uid: REP, change: `UPDATE public.profiles SET is_active = false WHERE id = '${REP}';`, expected: 'INSUFFICIENT_ROLE' }],
    ['a retry, the user becomes a driver', { waitOn: 'key', seeded: true, uid: REP, change: `UPDATE public.profiles SET role = 'driver' WHERE id = '${REP}';`, expected: 'INSUFFICIENT_ROLE' }],
  ];
  for (const [name, options] of cases) {
    await proveWait(name, options);
    if (options.change) commitChange(reset);
  }
  const { full, confirmed } = await proveWait('a lock timeout', { waitOn: 'stock', callerSet: "SET LOCAL lock_timeout = '400ms';", expected: 'canceling statement due to lock timeout' });
  check('D4 the same request after the timeout', attempt(ADMIN, `${asUser(`r := ${call({ ...full, confirmed: `$c$${confirmed}$c$::jsonb` })};`)} ${COMMIT_STEP} v := ${SHOWN};`), 'ok|order 101.5, invoice 96.42');
}

async function proveRecovery() {
  console.log('\n[D12] the recovery file, and the migration again on top of it');
  const run = (...flags) => docker(fileArgs(...flags), { input: readFileSync(RECOVERY_PATH, 'utf8'), allowFailure: true });
  const was = definitions();
  assert.match(run().stderr, /ERROR:\s+QUICK_DELIVERY_RECOVERY_NOT_IN_TRANSACTION/, 'recovery statement by statement must be refused');
  assert.equal(definitions(), was);
  // Receipts made by the full version, to retry under the recovery version and after the re-apply.
  const receipts = [['qdc-rec-new', 'r3'], ['qdc-rec-old', undefined]];
  for (const [key, confirmed] of receipts) {
    check(`${key} stored`, attempt(ADMIN, `${asUser(`r3 := ${preview()};`)} ${asUser(`r := ${call({ key, confirmed, lines: [['full', 10, 1015]] })};`)} v := 'stored';`, { commit: true }), 'ok|stored');
  }
  const retries = (when) => {
    for (const [key, confirmed] of receipts) {
      check(`D12 ${when}: ${key} retried`, attempt(ADMIN, `${asUser(`r3 := ${preview()};`)} ${quietly(MOVES['price rises'])} ${asUser(`r := ${call({ key, confirmed, lines: [['full', 10, 1015]] })};`)}
        v := (r = (SELECT result FROM public.idempotency_keys WHERE idempotency_key = '${key}'))::text;`), 'ok|true');
    }
  };
  const save = (change, confirmed) => attempt(ADMIN, `${asUser(`r3 := ${preview()};`)} ${quietly(change)} ${caught(`r := ${call({ key: 'qdc-rec', confirmed, lines: [['full', 10, 1015]] })};`)}
    ${COMMIT_STEP} v := t || COALESCE(' ' || ${SHOWN}, '');`);
  for (const fn of ['preview_quick_delivery', '_quick_delivery_saved_figures']) {
    const original = docker(fileArgs('-A', '-t'), { input: `SELECT pg_get_functiondef('public.${fn}'::regproc);` }).stdout;
    drift(`public.${fn}`);
    assert.match(run('-1').stderr, /ERROR:\s+QUICK_DELIVERY_RECOVERY_PREFLIGHT: not the reviewed body/);
    psql(original, { user: 'supabase_admin' });
    check(`D12 recovery refuses when ${fn} drifted, and it is back`, String(definitions() === was), 'true');
  }
  psql('CREATE FUNCTION public.preview_quick_delivery(uuid) RETURNS jsonb LANGUAGE sql AS $x$ SELECT NULL::jsonb $x$;');
  const second = run('-1').stderr;
  psql('DROP FUNCTION public.preview_quick_delivery(uuid);');
  check('D12 recovery refuses a second version of a function', /ERROR:\s+(QUICK_DELIVERY_RECOVERY_PREFLIGHT: [a-z ]+)/.exec(second)?.[1] ?? second, 'QUICK_DELIVERY_RECOVERY_PREFLIGHT: expected exactly one version of each function');
  const rowsBefore = scalar(`SELECT ${SNAP};`);
  const r = run('-1');
  assert.equal(r.status, 0, `recovery failed:\n${r.stderr}`);
  check('D12 recovery changed no row', String(scalar(`SELECT ${SNAP};`) === rowsBefore), 'true');
  check('D12 recovery: owner, security, settings and grants unchanged', catalog(), NEW_CATALOG);
  for (const [name, confirmed] of [['new screen', 'r3'], ['today\'s app', undefined]]) {
    check(`D12 recovery, ${name}: nothing changed`, save('PERFORM 1;', confirmed), 'ok|SAVED order 101.5, invoice 96.42');
    check(`D12 recovery, ${name}: price rises, still refused`, save(MOVES['price rises'], confirmed), `ok|${CHANGED}`);
    check(`D12 recovery, ${name}: the discount rate is no longer compared (known loss)`, save(MOVES['discount rate rises'], confirmed), 'ok|SAVED order 101.5, invoice 91.35');
  }
  for (const [name, sql] of Object.entries(ODD)) {
    // The recovery version compares line prices only, so these three are the accepted loss.
    const expected = ['the invoice part missing', 'the invoice part null', 'something extra'].includes(name) ? 'ok|SAVED' : `ok|${CHANGED}`;
    check(`D12 recovery, confirmation is ${name}`, attempt(ADMIN, `${asUser(`r3 := ${preview()};`)} ${caught(`r := ${call({ key: 'qdc-rec-odd', confirmed: sql })};`)} v := t;`), expected);
  }
  retries('recovery');
  await proveCleanedReceipt('recovery', { confirm: true, expected: ONE_DELIVERY });
  assert.match(run('-1').stderr, /ERROR:\s+QUICK_DELIVERY_RECOVERY_PREFLIGHT/, 'a second recovery must be refused');

  psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${STEM}';`);
  applyCandidate();
  check('D12 applied again: exactly the same functions as the first time', String(definitions() === was), 'true');
  check('D12 applied again: the discount rate is compared', save(MOVES['discount rate rises'], 'r3'), `ok|${CHANGED}`);
  retries('applied again');
}

try {
  buildContainer({ stopBefore: CANDIDATE });
  seedUsers();
  seedFixtures();
  proveOldFault();
  await proveCleanedReceipt('previous version', { confirm: false, expected: 'same answer false, looked it up again true, more orders 1 at 125, receipts left 1' });
  console.log('\n[previous version] record every row the allowed roles\' requests write');
  const previous = rowsWritten(false);
  check('receipts stored before the change', attempt(ADMIN, `${asUser(`r := ${call({ key: 'qdc-old-bound', lines: [['full', 10, 1015]] })};`)} ${asUser(`r := ${call({ key: 'qdc-old-unowned' })};`)}
    UPDATE public.idempotency_keys SET request_actor_id = NULL, request_fingerprint = NULL WHERE idempotency_key = 'qdc-old-unowned'; v := 'stored';`, { commit: true }), 'ok|stored');
  // The stored deliveries moved stock totals, so the reference is read again with them in place.
  const reference = rowsWritten(false);
  assert.deepEqual(Object.keys(reference), Object.keys(previous));

  console.log('\n[apply] candidate as one message');
  const rowsBefore = scalar(`SELECT ${SNAP};`);
  const oldDefinitions = definitions();
  assert.match(docker(fileArgs(), { input: readFileSync(CANDIDATE_PATH, 'utf8'), allowFailure: true }).stderr, /ERROR:\s+QUICK_DELIVERY_CONFIRMED_NOT_IN_TRANSACTION/, 'statement by statement must be refused');
  check('D12 refused statement by statement, nothing changed', String(definitions() === oldDefinitions), 'true');
  const restore = (fn, text) => psql(text, { user: 'supabase_admin' });
  for (const fn of ['_create_quick_delivery_intent_impl_20260802', '_standing_discount_expected_20261231']) {
    const original = docker(fileArgs('-A', '-t'), { input: `SELECT pg_get_functiondef('public.${fn}'::regproc);` }).stdout;
    drift(`public.${fn}`);
    refusedApply(`${fn} drifted`, 'QUICK_DELIVERY_CONFIRMED_PREFLIGHT: not the reviewed body');
    restore(fn, original);
  }
  check('the drifted bodies are back', String(definitions() === oldDefinitions), 'true');
  applyCandidate();
  check('D12 one version of each function; owner, security, settings and grants', catalog(), NEW_CATALOG);
  check('D12 applying changed no row', String(scalar(`SELECT ${SNAP};`) === rowsBefore), 'true');
  refusedApply('a second apply', 'QUICK_DELIVERY_CONFIRMED_PREFLIGHT: not the reviewed body');

  console.log('\n[D1] the same requests write the same rows');
  const unconfirmed = rowsWritten(false);
  const confirmed = rowsWritten(true);
  for (const [name, text] of Object.entries(reference)) {
    assert.equal(unconfirmed[name], text, `${name}, not confirmed: differs from the previous version`);
    assert.equal(withoutFingerprint(confirmed[name]), withoutFingerprint(text), `${name}, confirmed: differs from the previous version`);
    checks += 2;
    const tables = [...text.matchAll(/(?:^| )\+([a-z_]+)\{/g)].map((m) => m[1]);
    for (const table of ['orders', 'order_items', 'deliveries', 'delivery_items', 'inventory', 'inventory_transactions', 'financial_audit_log']) assert.ok(tables.includes(table), `${name}: no ${table} row compared`);
    assert.equal(tables.includes('invoices'), !/without an invoice/.test(name), `${name}: invoice`);
    const counts = Object.entries(tables.reduce((n, t) => ({ ...n, [t]: (n[t] ?? 0) + 1 }), {})).map(([t, n]) => `${t} ${n}`).join(', ');
    console.log(`  PASS  D1 ${name}: same with and without the confirmation (${counts})`);
  }
  check('D1 a 100% discount still saves a $0 draft', attempt(ADMIN, `${asUser(`r3 := ${preview({ cust: 'free' })};`)} ${asUser(`r := ${call({ cust: 'free', confirmed: 'r3' })};`)} ${COMMIT_STEP} v := ${SHOWN};`), 'ok|order 101.5, invoice 0.00');

  proveRefusals();
  proveTampering();
  proveRetries();
  proveCallers();
  provePreview();
  proveUnforeseen();
  await proveWaits();
  await proveCleanedReceipt('new screen', { confirm: true, expected: ONE_DELIVERY });
  await proveCleanedReceipt('todays app', { confirm: false, expected: ONE_DELIVERY });
  proveManySaves();
  await proveRecovery();
  console.log(`\nQUICK_DELIVERY_CONFIRMED_PROOF_PASS ${checks} checks`);
} finally {
  if (process.env.QUICK_CONFIRMED_KEEP !== '1') removeContainer();
}
