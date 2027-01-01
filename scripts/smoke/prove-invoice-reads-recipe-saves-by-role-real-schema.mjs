#!/usr/bin/env node
/**
 * Real-schema proof for docs/plans/2026-12-31-invoice-reads-recipe-saves-by-role-CONTRACT.md (cases 1 to 7).
 *   20270505040000_invoice_reads_by_role.sql   invoices are read by admin, Office and the creating or named sales rep; the
 *                                              completion reply names invoices without amounts
 *   20270505050000_recipe_saves_by_role.sql    recipes are written by admin and the creating sales rep
 *
 * undo-paths/harness.mjs replays every earlier migration into a disposable database (network none). Every user signs in as
 * `authenticated`; reads, writes and replies are compared before, after each file and after each undo.
 *
 * Run: node scripts/smoke/prove-invoice-reads-recipe-saves-by-role-real-schema.mjs   (needs Docker; never touches live)
 * Reuse a clean container built up to the first file: UNDO_PATHS_CONTAINER=<name> IRR_REUSE=1 (the container is kept)
 * Prints INVOICE_READS_RECIPE_SAVES_PROOF_PASS.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { applyAsOneMessage, attempt, asUser, buildContainer, claims, docker, id, NAME, psql, removeContainer, ROOT, scalar, seedUsers, signIn, USERS } from './undo-paths/harness.mjs';

// By name, not number: a held migration is renumbered before it lands.
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const stem = (name) => readdirSync(MIGRATIONS).find((f) => /^\d{14}_/.test(f) && f.slice(15) === `${name}.sql`).slice(0, -4);
const READS = stem('invoice_reads_by_role'), SAVES = stem('recipe_saves_by_role');
// Everything before the earlier of the two, so either order of the files works.
const FIRST = [READS, SAVES].sort()[0];
const REUSE = process.env.IRR_REUSE === '1';
const file = (name) => path.join(MIGRATIONS, `${name}.sql`);
const read = (f) => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
const readsSql = read(file(READS)), savesSql = read(file(SAVES));
const smoke = (name) => read(path.join(ROOT, 'scripts', 'smoke', name));
const run = (sql, flags = ['-1']) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags],
  { input: sql, allowFailure: true });
// A second connection, for the checks that need two at once.
const PSQL = ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
const background = (sql) => new Promise((resolve) => {
  const child = spawn('docker', PSQL); let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
  child.on('close', (status) => resolve({ status, out, err })); child.stdin.end(sql);
});
const until = async (sql, label) => { for (let i = 0; i < 100; i += 1) { if (scalar(sql) === 't') return; await new Promise((r) => { setTimeout(r, 100); }); } throw new Error(`never happened: ${label}`); };
const migrated = (name) => { const r = applyAsOneMessage(file(name), { allowFailure: true }); assert.equal(r.status, 0, `${name} failed:\n${r.stderr}`); assert.match(r.stderr, /POSTFLIGHT_OK/); };
const undone = (script, name) => {
  assert.match(run(smoke(script)).stderr, /REVERSE_FAIL: for the proof database only/);
  const r = run(`SET LOCAL crx.proof_database = 'on';\n${smoke(script)}`); assert.equal(r.status, 0, r.stderr); assert.match(r.stderr, /REVERSE_OK/); psql(`DELETE FROM supabase_migrations.schema_migrations WHERE name = '${name}';`); };
const refused = (sql, before, message) => assert.match(run(`BEGIN;\n${before}\n${sql}\nROLLBACK;`, []).stderr, message);

const { admin: ADMIN, rep: REP, driver: DRIVER, applicator: APPLICATOR } = USERS;
const OFFICE = id('1a1'), REP2 = id('1a2'), RECIPIENT = id('1a3'), OFF_REP = id('1a4');
const OWNERS = { rep: REP, rep2: REP2, office: OFFICE, driver: DRIVER, applicator: APPLICATOR, recipient: RECIPIENT, offRep: OFF_REP };
const ACTORS = { admin: ADMIN, ...OWNERS };
const CREW = ['driver', 'applicator', 'recipient', 'offRep'];
const CUST = id('c1'), PAYER = id('c2'), PROD = id('d1');
const ORDERS = { plain: id('b1'), split: id('b2') }, LINES = { plain: id('b3'), split: id('b4') };
// saved: completed before the change; now: one probe each, rolled back.
const DELIVERIES = { savedPlain: ['plain', 1], savedSplit: ['split', 2], savedStart: ['plain', 3], nowPlain: ['plain', 4], nowSplit: ['split', 5], nowStart: ['plain', 6], nowOffline: ['plain', 7] };
const del = (k) => id(`a${DELIVERIES[k][1]}0`);
// The business day is Central; the database clock is UTC.
const TODAY = "(now() AT TIME ZONE 'America/Chicago')::date";
const fixture = (kind, who) => `md5('irr-${kind}-${who}')::uuid`;

function seedFixtures() {
  assert.equal(scalar(`SELECT count(*) FROM public.customers WHERE id = '${CUST}';`), '0', `${NAME} is not a clean build`);
  if (scalar(`SELECT count(*) FROM auth.users WHERE id = '${ADMIN}';`) === '0') seedUsers();
  const extra = { office: [OFFICE, 'office', true], rep2: [REP2, 'sales_rep', true], recipient: [RECIPIENT, 'entity_recipient', true], offRep: [OFF_REP, 'sales_rep', false] };
  const invoices = Object.entries(OWNERS).flatMap(([who, uid]) => [[`${who}-created`, uid, null], [`${who}-sold`, ADMIN, uid]]);
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    ${Object.entries(extra).map(([who, [uid, role, active]]) => `
    INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ('${uid}', 'irr-${who}@example.invalid', '{"full_name":"[IRR] ${who}","role":"${role}"}'::jsonb) ON CONFLICT DO NOTHING;
    INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES ('${uid}', 'irr-${who}@example.invalid', '[IRR] ${who}', '${role}', ${active})
      ON CONFLICT (id) DO UPDATE SET role = excluded.role, is_active = excluded.is_active;`).join('')}
    ${invoices.map(([key, creator, seller]) => `
    INSERT INTO public.field_app_billing_sets (id, created_by) VALUES (${fixture('set', key)}, '${ADMIN}');
    INSERT INTO public.field_app_billing_lines (id, billing_set_id, line_kind) VALUES (${fixture('bline', key)}, ${fixture('set', key)}, 'chemical');
    INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, created_by, salesman_id, total_amount_cents, invoice_date, field_app_billing_set_id)
      VALUES (${fixture('inv', key)}, 'IRR-${key}', '${CUST}', 'chemical_sale', 'draft', '${creator}', ${seller ? `'${seller}'` : 'NULL'}, 12345, ${TODAY}, ${fixture('set', key)});
    INSERT INTO public.invoice_items (id, invoice_id, description, quantity, unit_price_cents, extended_cents) VALUES (${fixture('item', key)}, ${fixture('inv', key)}, '[IRR]', 1, 12345, 12345);
    INSERT INTO public.invoice_shares (id, invoice_id, customer_id, customer_name, split_percentage, amount_cents) VALUES (${fixture('share', key)}, ${fixture('inv', key)}, '${CUST}', '[IRR]', 100, 12345);
    INSERT INTO public.invoice_line_shares (id, billing_line_id, invoice_item_id, customer_id, split_mode, split_micro_pct, base_unit_price_cents, base_price_source, unit_price_cents, amount_cents, calculation_hash, vector_hash, created_by)
      VALUES (${fixture('lshare', key)}, ${fixture('bline', key)}, ${fixture('item', key)}, '${CUST}', 'custom', 1, 1, 'manual', 1, 1, 'x', 'x', '${ADMIN}');
    INSERT INTO public.invoice_line_share_snapshots (id, invoice_id, customer_id, split_micro_pct, unit_price_cents, amount_cents) VALUES (${fixture('snap', key)}, ${fixture('inv', key)}, '${CUST}', 1, 1, 1);
    INSERT INTO public.invoice_standing_discount_rates (invoice_id, rate_pct) VALUES (${fixture('inv', key)}, 1);
    INSERT INTO public.invoice_sales_tax_rates (invoice_id, rate_pct) VALUES (${fixture('inv', key)}, 1);
    INSERT INTO public.credit_memo_sales_tax (invoice_id, line_key, customer_id, line_cents, tax_cents) VALUES (${fixture('inv', key)}, ${fixture('item', key)}, '${CUST}', 1, 1);
    INSERT INTO public.returns (id, return_number, order_id, customer_id, status, reason, requested_by) VALUES (${fixture('ret', key)}, 'IRR-${key}', gen_random_uuid(), '${CUST}', 'requested', 'other', '${ADMIN}');
    INSERT INTO public.return_items (id, return_id, order_item_id, product_id, product_name, quantity, unit) VALUES (${fixture('ritem', key)}, ${fixture('ret', key)}, gen_random_uuid(), '${PROD}', '[IRR]', 1, 'gal');
    INSERT INTO public.return_item_sources (return_item_id, source_invoice_item_id, quantity, extended_cents) VALUES (${fixture('ritem', key)}, ${fixture('item', key)}, 1, 1);`).join('')}
    ${Object.entries(OWNERS).map(([who, uid]) => `
    INSERT INTO public.blend_recipes (id, name, recipe_type, created_by) VALUES (${fixture('recipe', who)}, '[IRR] ${who}', 'generic', '${uid}');
    INSERT INTO public.blend_recipe_items (id, recipe_id, product_id, product_name, quantity, unit, price_per_unit_cents) VALUES (${fixture('rline', who)}, ${fixture('recipe', who)}, '${PROD}', '[IRR]', 5, 'gal', 4321);`).join('')}
    COMMIT;`);
  // Real sales and deliveries: 10.00 a gallon, sold by the rep, each delivery assigned to the driver.
  const order = (k) => `INSERT INTO public.orders (id, order_number, customer_id, status, booking_draw, salesman_id) VALUES ('${ORDERS[k]}', 'IRR-${k}', '${CUST}', 'confirmed', false, '${REP}');
    INSERT INTO public.order_items (id, order_id, product_id, product_name, price_per_unit, cost_per_unit, total_units_needed, total_price, profit, net_margin, quantity_delivered, quantity_remaining, unit_size)
      VALUES ('${LINES[k]}', '${ORDERS[k]}', '${PROD}', '[IRR] line', 10, 6, 40, 400, 160, 40, 0, 40, 'Gal');`;
  psql(`BEGIN; ${claims(ADMIN)}
    INSERT INTO storage.buckets (id, name) VALUES ('delivery-signatures', 'delivery-signatures') ON CONFLICT DO NOTHING;
    INSERT INTO public.customers (id, farm_name, account_number) VALUES ('${CUST}', '[IRR] Farm', 'IRR-1'), ('${PAYER}', '[IRR] Payer', 'IRR-2');
    INSERT INTO public.products (id, product_name, unit_size, epa_registration, product_form, inventory_unit) VALUES ('${PROD}', '[IRR] Product', 'Gal', '999999-99998', 'liquid', 'Gal');
    DO $price$ DECLARE v jsonb; BEGIN
      v := public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object('product_id', '${PROD}', 'row_version', 1, 'pricing_mode', 'price_driven',
        'new_cost', '6.00', 'tier1_price', '10.00', 'tier2_price', '10.00', 'tier3_price', '10.00')), '${ADMIN}', 'irr-pricing-preview');
      PERFORM public.apply_product_pricing_change_set((v->>'change_set_id')::uuid, v->>'request_fingerprint', '${ADMIN}', 'irr-pricing-apply');
    END $price$;
    INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size) VALUES ('${PROD}', 'Main Warehouse', 200, 80, 'Gal');
    ${order('plain')} ${order('split')}
    INSERT INTO public.order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents) VALUES ('${ORDERS.split}', '${CUST}', '[IRR] Farm', 60, 0), ('${ORDERS.split}', '${PAYER}', '[IRR] Payer', 40, 0);
    ${Object.entries(DELIVERIES).map(([k, [o]]) => `
    INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by, assigned_driver)
      VALUES ('${del(k)}', 'IRR-${k}', '${ORDERS[o]}', '${CUST}', ${TODAY}, 'scheduled', '${ADMIN}', '${DRIVER}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size) VALUES ('${del(k)}', '${LINES[o]}', '${PROD}', 4, 0, 'Gal');`).join('')}
    UPDATE public.deliveries SET status = 'in_progress' WHERE delivery_number IN ('IRR-savedPlain', 'IRR-savedSplit', 'IRR-nowPlain', 'IRR-nowSplit', 'IRR-nowOffline');
    COMMIT;`);
}

// ── Reads: every row each user gets from the invoice tables, the tables that look the invoice up, both views and the early-pay reader.
const TABLES = ['invoices', 'invoice_items', 'invoice_shares', 'invoice_line_shares', 'invoice_line_share_snapshots', 'field_app_billing_sets', 'field_app_billing_lines',
  'credit_memo_sales_tax', 'invoice_sales_tax_rates', 'invoice_standing_discount_rates', 'return_item_sources', 'invoices_postable'];
const granted = {};
const rowsSql = (rel) => {
  granted[rel] ??= scalar(`SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'public.${rel}'::regclass
    AND attnum > 0 AND NOT attisdropped AND has_column_privilege('authenticated', attrelid, attnum, 'SELECT');`);
  return `(SELECT count(*) || ':' || md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY to_jsonb(x)::text), '')) FROM (SELECT ${granted[rel]} FROM public.${rel}) x)`;
};
const EARLY = `(SELECT jsonb_array_length(e) || ':' || md5(e::text) FROM public.get_invoice_early_pay((SELECT array_agg(i) FROM (SELECT md5('irr-inv-' || w || s)::uuid i
  FROM unnest(ARRAY['${Object.keys(OWNERS).join("','")}']) w, unnest(ARRAY['-created','-sold']) s) x)) e)`;
const okJson = (out) => { assert.match(out, /^ok\|/, out); return JSON.parse(out.slice(3)); };
const readsOf = (uid) => okJson(attempt(uid, asUser(`v := jsonb_build_object(${[...TABLES.map((t) => `'${t}', ${rowsSql(t)}`), `'remainders', ${rowsSql('delivery_billing_remainders')}`, `'early', ${EARLY}`].join(', ')})::text;`)));
// The emailed invoice PDF reads as the service role.
const serviceEarly = () => scalar(`BEGIN; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.role', 'service_role', true); SET LOCAL ROLE service_role; SELECT ${EARLY}; ROLLBACK;`);
const reads = () => Object.fromEntries(Object.entries(ACTORS).map(([who, uid]) => [who, readsOf(uid)]));
const rowCount = (cell) => Number(cell.split(':')[0]);

const RECEIPT = id('e1');
// ── Completions: each one rolled back unless it is a saved one.
// Start-and-complete completes under `<key>:complete`, and the image is named for that key.
const SIGNATURE = (k, key) => `signatures/${del(k)}/${createHash('sha256').update(k.endsWith('Start') ? `${key}:complete` : key).digest('hex').slice(0, 32)}.png`;
const upload = (k, key) => `INSERT INTO storage.objects (bucket_id, name, owner_id, metadata) VALUES ('delivery-signatures', '${SIGNATURE(k, key)}', '${DRIVER}', '{"mimetype":"image/png","size":"4000"}'::jsonb);`;
const load = (k) => `'[{"order_item_id":"${LINES[DELIVERIES[k][0]]}","product_id":"${PROD}","quantity":4,"delivered":4}]'::jsonb`;
const complete = (k, key, signer = '[IRR] Signer') => `public.complete_delivery(p_delivery_id => '${del(k)}', p_signed_by => '${signer}', p_performed_by => '${DRIVER}', p_idempotency_key => '${key}', p_evidence => 'signature', p_evidence_ref => '${SIGNATURE(k, key)}', p_lines_seen => ${load(k)}, p_record_completion_notice => true)`;
const startAndComplete = (k, key) => `public.start_and_complete_delivery(p_delivery_id => '${del(k)}', p_signed_by => '[IRR] Signer', p_delivered_on => ${TODAY}, p_performed_by => '${DRIVER}', p_idempotency_key => '${key}', p_evidence => 'signature', p_evidence_ref => '${SIGNATURE(k, key)}', p_lines_seen => ${load(k)}, p_record_completion_notice => true)`;
// Everything a completion writes that a person sees, without the ids and numbers a rolled-back run cannot repeat.
const WRITTEN = (k) => `(SELECT jsonb_build_object(
  'invoices', (SELECT jsonb_agg(jsonb_build_array(i.invoice_type, i.status, i.customer_id, i.created_by, i.salesman_id, i.total_amount_cents, i.order_id, i.invoice_date,
      (SELECT jsonb_agg(jsonb_build_array(x.product_id, x.description, x.quantity, x.unit_price_cents, x.extended_cents, x.cost_cents) ORDER BY x.sort_order) FROM public.invoice_items x WHERE x.invoice_id = i.id)) ORDER BY i.total_amount_cents)
    FROM public.invoices i WHERE i.delivery_id = '${del(k)}'),
  'stock', (SELECT jsonb_agg(jsonb_build_array(quantity_available, quantity_prebooked)) FROM public.inventory WHERE product_id = '${PROD}'),
  'moves', (SELECT jsonb_agg(jsonb_build_array(transaction_type, quantity) ORDER BY transaction_type, quantity) FROM public.inventory_transactions WHERE product_id = '${PROD}'),
  'lines', (SELECT jsonb_agg(jsonb_build_array(id, quantity_delivered, quantity_remaining) ORDER BY id) FROM public.order_items WHERE id IN ('${LINES.plain}', '${LINES.split}')),
  'delivery', (SELECT jsonb_build_array(status, signed_by, completed_at IS NOT NULL) FROM public.deliveries WHERE id = '${del(k)}'),
  'audit', (SELECT jsonb_agg(jsonb_build_array(a.entity_type, a.operation_type, a.actor_user_id) ORDER BY a.entity_type, a.operation_type) FROM public.financial_audit_log a
      WHERE a.entity_id = '${del(k)}' OR a.entity_id IN (SELECT id FROM public.invoices WHERE delivery_id = '${del(k)}')),
  'notices', (SELECT count(*) FROM public.delivery_completion_notice_events e JOIN public.delivery_brand_events b ON b.seq = e.completion_seq WHERE b.delivery_id = '${del(k)}'),
  'feed', (SELECT jsonb_agg(event_type ORDER BY event_type) FROM public.activity_feed WHERE related_entity_id = '${del(k)}')))`;
const probe = (body) => okJson(attempt(DRIVER, body));
const RETRY = (call, changed) => `${asUser(`r2 := ${call};`)}
  BEGIN ${asUser(`PERFORM ${changed};`)} t := 'NOT REFUSED'; EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS t = MESSAGE_TEXT, t2 = PG_EXCEPTION_DETAIL; END;`;
const drafted = (k) => `(SELECT jsonb_agg(invoice_number ORDER BY invoice_number) FROM public.invoices WHERE delivery_id = '${del(k)}')`;
const mine = (k) => `(SELECT count(*) FROM public.invoices WHERE delivery_id = '${del(k)}')`;
const completions = () => ({
  ...Object.fromEntries(['nowPlain', 'nowSplit'].map((k) => [k, probe(`${upload(k, `irr-${k}`)} ${asUser(`r := ${complete(k, `irr-${k}`)}; SELECT ${mine(k)} INTO n;`)}
    ${RETRY(complete(k, `irr-${k}`), complete(k, `irr-${k}`, '[IRR] Someone else'))}
    v := jsonb_build_object('reply', r, 'retry', r2, 'changed', t, 'detail', t2, 'driverReads', n, 'drafted', ${drafted(k)}, 'written', ${WRITTEN(k)})::text;`)])),
  // An offline completion carries no evidence, so it goes to office review and saves no reply.
  nowOffline: probe(`SELECT updated_at::text INTO t FROM public.deliveries WHERE id = '${del('nowOffline')}';
    ${asUser(`PERFORM public.stage_offline_action(p_client_action_id => '${id('e2')}', p_operation => 'complete_delivery', p_entity_id => '${del('nowOffline')}', p_schema_version => 1,
      p_client_created_at => now(), p_payload => '{"signed_by":"[IRR] Signer"}'::jsonb, p_idempotency_key => 'irr-offline', p_entity_snapshot_at => t::timestamptz);
      r := public.process_offline_action('${id('e2')}', 'irr-offline'); r2 := public.get_offline_action_status('${RECEIPT}');`)}
    v := jsonb_build_object('processed', r, 'savedStatus', r2)::text;`),
  nowStart: probe(`${upload('nowStart', 'irr-nowStart')} ${asUser(`r := ${startAndComplete('nowStart', 'irr-nowStart')}; r2 := ${startAndComplete('nowStart', 'irr-nowStart')}; SELECT ${mine('nowStart')} INTO n;`)}
    v := jsonb_build_object('reply', r, 'retry', r2, 'driverReads', n, 'drafted', ${drafted('nowStart')}, 'written', ${WRITTEN('nowStart')})::text;`),
});
// Every field name at every level, without the values.
const shape = (v) => (Array.isArray(v) ? v.map(shape) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape(v[k])])) : null);
const fixedReply = (r) => ({ ...r, updated_at: null });
const amounts = (value) => (JSON.stringify(value).match(/total_cents|amount|price/gi) ?? []).length;
const numbers = (reply) => [reply.auto_invoice, ...(reply.bill_split_invoices ?? [])].filter(Boolean).map((i) => i.invoice_number).filter((n) => /^\S+$/.test(n ?? ''));
const strip = (reply) => JSON.parse(JSON.stringify(reply, (key, value) => (key === 'total_cents' ? undefined : value)));

// Replies saved before the change: three real ones, the same reply on an offline receipt, and rows the file must leave alone.
const saved = () => JSON.parse(scalar(`SELECT jsonb_object_agg(key, row_) FROM (
  SELECT 'key ' || operation || ' ' || idempotency_key AS key, to_jsonb(k) AS row_ FROM public.idempotency_keys k WHERE idempotency_key LIKE 'irr-%'
  UNION ALL SELECT 'receipt ' || client_action_id, to_jsonb(o) - 'updated_at' FROM public.offline_action_receipts o) x;`));
function saveReplies() {
  for (const [k, call] of [['savedPlain', complete], ['savedSplit', complete], ['savedStart', startAndComplete]]) {
    const out = attempt(DRIVER, `${upload(k, `irr-${k}`)} ${asUser(`r := ${call(k, `irr-${k}`)};`)} v := r::text;`, { commit: true });
    assert.match(out, /^ok\|/, `${k}: ${out}`);
    assert.ok(numbers(JSON.parse(out.slice(3))).length > 0, `${k}: drafts an invoice`);
  }
  psql(`INSERT INTO public.offline_action_receipts (client_action_id, actor_id, operation, entity_id, schema_version, client_created_at, request_payload, idempotency_key, status, result, succeeded_at)
      SELECT '${RECEIPT}', '${DRIVER}', 'complete_delivery', '${del('savedPlain')}', 1, now(), '{"signed_by":"x"}'::jsonb, 'irr-receipt', 'succeeded', result, now() FROM public.idempotency_keys WHERE idempotency_key = 'irr-savedPlain' AND operation = 'complete_delivery';
    INSERT INTO public.idempotency_keys (idempotency_key, operation, result, request_actor_id, request_fingerprint) SELECT k, o, r, '${DRIVER}', 'irr' FROM (VALUES
      ('irr-odd-text', 'complete_delivery', '"total_cents"'::jsonb), ('irr-odd-null', 'complete_delivery', '{"auto_invoice": null, "bill_split_invoices": null}'::jsonb),
      ('irr-odd-list', 'complete_delivery', '{"auto_invoice": "x", "bill_split_invoices": ["x", 7, {"invoice_number": "IRR-1"}]}'::jsonb),
      ('irr-mixed', 'complete_delivery', '{"bill_split_invoices": ["x", {"invoice_number": "IRR-2"}, {"invoice_number": "IRR-3", "total_cents": 5}]}'::jsonb),
      ('irr-odd-object', 'complete_delivery', '{"bill_split_invoices": {"total_cents": 100}}'::jsonb), ('irr-odd-nested', 'complete_delivery', '{"bill_split_invoices": [[{"total_cents": 100}]]}'::jsonb),
      ('irr-other', 'create_invoice', '{"auto_invoice": {"total_cents": 5}, "total_cents": 5}'::jsonb)) x(k, o, r);`);
}

// ── Recipe writes: what each user's own-recipe and other-recipe writes do, each rolled back.
const write = (uid, stmt) => attempt(uid, `BEGIN SET LOCAL ROLE authenticated; ${stmt} GET DIAGNOSTICS n = ROW_COUNT; RESET ROLE; v := n || ' row'; EXCEPTION WHEN insufficient_privilege THEN v := 'refused'; END;`).replace(/^ok\|/, '');
const recipeWrites = () => Object.fromEntries(Object.entries(OWNERS).map(([who, uid]) => [who, {
  add: write(uid, `INSERT INTO public.blend_recipes (name, recipe_type, created_by) VALUES ('[IRR] new', 'generic', '${uid}');`),
  change: write(uid, `UPDATE public.blend_recipes SET name = '[IRR] renamed' WHERE id = ${fixture('recipe', who)};`),
  remove: write(uid, `UPDATE public.blend_recipes SET deleted_at = now(), is_active = false WHERE id = ${fixture('recipe', who)};`),
  addLine: write(uid, `INSERT INTO public.blend_recipe_items (recipe_id, product_id, product_name, quantity, unit, price_per_unit_cents) VALUES (${fixture('recipe', who)}, '${PROD}', '[IRR]', 1, 'gal', 1);`),
  changeLine: write(uid, `UPDATE public.blend_recipe_items SET quantity = 6 WHERE id = ${fixture('rline', who)};`),
  removeLine: write(uid, `DELETE FROM public.blend_recipe_items WHERE id = ${fixture('rline', who)};`),
  otherRecipe: write(uid, `UPDATE public.blend_recipes SET name = 'x' WHERE id = ${fixture('recipe', who === 'rep' ? 'rep2' : 'rep')};`),
  giveAway: write(uid, `UPDATE public.blend_recipes SET created_by = '${ADMIN}' WHERE id = ${fixture('recipe', who)};`),
  moveLine: write(uid, `UPDATE public.blend_recipe_items SET recipe_id = ${fixture('recipe', who === 'rep' ? 'rep2' : 'rep')} WHERE id = ${fixture('rline', who)};`),
  save: attempt(uid, asUser(`PERFORM public.save_blend_recipe(NULL, '[IRR] saved', 'generic', jsonb_build_array(jsonb_build_object('product_id', '${PROD}', 'product_name', 'x', 'quantity', 2, 'price_per_unit_cents', 100)), p_idempotency_key => 'irr-save-${who}'); v := 'saved';`)),
  resave: attempt(uid, asUser(`PERFORM public.save_blend_recipe(${fixture('recipe', who)}, '[IRR] resaved', 'generic', jsonb_build_array(jsonb_build_object('product_id', '${PROD}', 'product_name', 'x', 'quantity', 2, 'price_per_unit_cents', 100)), p_idempotency_key => 'irr-resave-${who}'); v := 'saved';`)),
  reads: attempt(uid, asUser(`v := (SELECT count(*) FROM public.blend_recipes)::text;`)),
}]));
const adminWrites = () => ['change', 'remove line'].map((op) => write(ADMIN, op === 'change'
  ? `UPDATE public.blend_recipes SET name = 'x' WHERE id = ${fixture('recipe', 'rep')};` : `DELETE FROM public.blend_recipe_items WHERE id = ${fixture('rline', 'rep')};`));

const state = () => scalar(`SELECT md5((SELECT string_agg(tablename||'|'||policyname||'|'||cmd||'|'||permissive||'|'||roles::text||'|'||coalesce(qual,'')||'|'||coalesce(with_check,''), E'\\n' ORDER BY tablename, policyname COLLATE "C")
    FROM pg_policies WHERE schemaname = 'public')
  || (SELECT string_agg(oid::regprocedure::text || md5(replace(prosrc, chr(13), '')) || proowner || prosecdef || provolatile::text || coalesce(proconfig::text, '') || coalesce(proacl::text, ''), E'\\n' ORDER BY oid::regprocedure::text COLLATE "C")
    FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prokind = 'f'));`);

let code = 0;
try {
  // A kept container must be one the harness built up to the first file: no network, every earlier migration and no later one.
  if (REUSE) {
    assert.equal(docker(['inspect', NAME, '--format', '{{.HostConfig.NetworkMode}}']).stdout.trim(), 'none', `${NAME} is not a proof container`);
    const latest = readdirSync(MIGRATIONS).filter((f) => /^\d{14}_.*\.sql$/.test(f) && f < `${FIRST}.sql`).sort().at(-1).slice(0, -4);
    assert.equal(scalar('SELECT name FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 1;'), latest, `${NAME} is not built up to the first file`);
  } else buildContainer({ stopBefore: `${FIRST}.sql` });
  seedFixtures();
  saveReplies();
  const state0 = state(), reads0 = reads(), done0 = completions(), saved0 = saved(), recipes0 = recipeWrites(), service0 = serviceEarly(), admin0 = adminWrites();
  assert.equal(rowCount(reads0.admin.invoices), 14 + 4, 'fixture: 14 invoices and the four the saved completions drafted');
  for (const t of [...TABLES, 'early']) assert.ok(rowCount(reads0.admin[t]) >= 14, `fixture: admin reads ${t}`);
  console.log(`FIXTURE: 18 invoices, every dependent table filled, 3 completed deliveries with saved replies, ${Object.keys(ACTORS).length} users`);

  // Case 7, first file: refuses outside a transaction, over another rule and over another function text.
  assert.match(run(readsSql, []).stderr, /PREFLIGHT_FAIL: run this file as one transaction/);
  refused(readsSql, 'CREATE POLICY probe_extra ON public.invoices FOR SELECT TO authenticated USING (false);', /PREFLIGHT_FAIL: invoices_select is not the rule/);
  refused(readsSql, 'ALTER POLICY invoices_select ON public.invoices USING (public.is_admin());', /PREFLIGHT_FAIL: invoices_select is not the rule/);
  refused(readsSql, 'ALTER TABLE public.invoices DISABLE ROW LEVEL SECURITY;', /PREFLIGHT_FAIL: invoices must have row level security on/);
  refused(readsSql, `CREATE OR REPLACE FUNCTION public.get_invoice_early_pay(p_invoice_ids uuid[]) RETURNS jsonb LANGUAGE sql AS $x$ SELECT '[]'::jsonb $x$;`, /PREFLIGHT_FAIL: public.get_invoice_early_pay\(uuid\[\]\) is not the reviewed function/);
  refused(readsSql, 'ALTER FUNCTION public.get_invoice_early_pay(uuid[]) VOLATILE;', /PREFLIGHT_FAIL: public.get_invoice_early_pay/);
  refused(readsSql, `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public._complete_delivery_body_impl_20270307(uuid,text,uuid,jsonb,text,text,text,timestamptz)'::regprocedure), 'p_completed_at timestamp with time zone DEFAULT NULL::timestamp with time zone', 'p_completed_at timestamp with time zone DEFAULT now()'); END $x$;`, /PREFLIGHT_FAIL: public._complete_delivery_body_impl_20270307/);
  refused(readsSql, 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;', /PREFLIGHT_FAIL: run this file at the read committed/);
  refused(readsSql.replace('DO $postflight$', 'GRANT EXECUTE ON FUNCTION public.get_invoice_early_pay(uuid[]) TO anon;\nDO $postflight$'), '', /POSTFLIGHT_FAIL: public.get_invoice_early_pay/);
  refused(readsSql, `INSERT INTO public.idempotency_keys (idempotency_key, operation, result) VALUES ('irr-unbound', 'complete_delivery', '{"auto_invoice":{"total_cents":1}}'::jsonb);`, /PREFLIGHT_FAIL: a saved completion reply has no recorded caller/);
  // A completion still running: the file gives up after 2 seconds and changes nothing.
  // An invoice save that holds its invoice first and then wants the delivery gets it while the file is still trying, so the
  // file holds neither table between tries. The save then keeps both, so the file must give up.
  const trying = `EXISTS (SELECT 1 FROM pg_stat_activity WHERE query LIKE 'DO $preflight$%' AND state = 'active' AND pid <> pg_backend_pid())`;
  const saving = background(`BEGIN; SELECT 1 FROM public.invoices WHERE id = ${fixture('inv', 'rep-created')} FOR UPDATE; SET application_name = 'irr-saving';
    DO $w$ BEGIN FOR i IN 1..400 LOOP PERFORM pg_stat_clear_snapshot(); IF ${trying} THEN RETURN; END IF; PERFORM pg_sleep(0.025); END LOOP; RAISE EXCEPTION 'the file never started'; END $w$;
    SELECT 'saved' FROM public.deliveries WHERE id = '${del('nowPlain')}' FOR UPDATE; SELECT pg_stat_clear_snapshot();
    SELECT 'still trying: ' || ${trying}; SELECT pg_sleep(3); ROLLBACK;`);
  await until(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'irr-saving' AND query LIKE '%$w$%');`, 'the save is open');
  assert.match(run(readsSql).stderr, /PREFLIGHT_FAIL: deliveries or invoices stayed in use/);
  const save = await saving; assert.equal(save.status, 0, save.err); assert.match(save.out, /saved[\s\S]*still trying: true/);
  const running = background(`BEGIN; ${claims(DRIVER)} ${upload('nowPlain', 'irr-running')} SELECT 'done' FROM (SELECT ${complete('nowPlain', 'irr-running')}) x; SET application_name = 'irr-running'; SELECT pg_sleep(4); ROLLBACK;`);
  await until(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'irr-running' AND query LIKE '%pg_sleep%');`, 'the completion is open');
  assert.match(run(readsSql).stderr, /PREFLIGHT_FAIL: deliveries or invoices stayed in use/);
  const ran = await running; assert.equal(ran.status, 0, ran.err); assert.match(ran.out, /done/);
  assert.equal(state(), state0, 'a refused file changes nothing');
  migrated(READS);
  assert.match(run(readsSql).stderr, /PREFLIGHT_FAIL: invoices_select is not the rule/);

  // Cases 1, 3, 4: who reads what.
  const reads1 = reads();
  for (const who of ['admin', 'office', 'rep', 'rep2']) assert.deepEqual(reads1[who], reads0[who], `${who}: every row and value as before`);
  assert.equal(rowCount(reads1.rep.invoices), 2 + 4, 'rep: the two of theirs and the four drafted on their orders');
  assert.equal(rowCount(reads1.rep2.invoices), 2, 'another rep: only the two of theirs');
  for (const who of CREW) for (const [t, cell] of Object.entries(reads1[who])) assert.equal(rowCount(cell), 0, `${who}: no ${t} rows`);
  assert.ok(rowCount(service0) >= 14); assert.equal(serviceEarly(), service0, 'the emailed PDF reads the same early-pay values');
  console.log('READS: admin, Office and both reps read exactly what they read before; driver, applicator, commission recipient and a switched-off rep read 0 rows from every invoice table, both views and the early-pay reader');

  // Cases 1, 2: a completion writes the same and replies without amounts.
  const done1 = completions();
  assert.equal(done1.nowOffline.processed.status, 'needs_review'); assert.equal(done0.nowOffline.processed.status, 'needs_review');
  assert.ok(amounts(done0.nowOffline.savedStatus) > 0 && numbers(done1.nowOffline.savedStatus.result).length === 1, 'fixture: the saved offline action has a reply');
  assert.deepEqual(fixedReply(done1.nowOffline.savedStatus), fixedReply(strip(done0.nowOffline.savedStatus)), 'a saved offline action reads the same without amounts');
  for (const [k, now] of Object.entries(done1).filter(([k]) => k !== 'nowOffline')) {
    assert.deepEqual(now.written, done0[k].written, `${k}: same invoices, lines, stock, moves, order lines, delivery, audit rows, notice and feed`);
    assert.ok(now.written.invoices.length === (k === 'nowSplit' ? 2 : 1) && now.written.invoices.every((i) => i[5] > 0), `${k}: the drafts are priced`);
    assert.equal(now.driverReads, 0, `${k}: the driver reads no invoice`);
    assert.deepEqual(numbers(now.reply).sort(), now.drafted.sort(), `${k}: the reply names exactly the drafts`);
    assert.equal(amounts([now.reply, now.retry, now.detail ?? '']), 0, `${k}: no amount in the reply, a retry or a changed retry's error`);
    assert.deepEqual(now.retry, now.reply, `${k}: a retry reads the same`);
    assert.deepEqual(shape(now.reply), shape(strip(done0[k].reply)), `${k}: the reply has every other field and no new one`);
    assert.ok(now.written.audit?.length > 0 && Number(now.written.notices) === 1, `${k}: the audit rows and the notice are written`);
    if ('changed' in now) {
      assert.match(now.changed, /IDEMPOTENCY/, `${k}: a changed retry is refused as before`);
      for (const n of numbers(now.reply)) assert.ok(now.detail.includes(n), `${k}: its error still names ${n}`);
    }
  }
  console.log('COMPLETIONS: plain, Bill Split and start-and-complete write the same rows; reply, retry and changed-retry error name the invoices and carry no amount');

  // Case 2: replies saved before.
  const saved1 = saved();
  assert.deepEqual(Object.keys(saved1), Object.keys(saved0));
  for (const [key, row] of Object.entries(saved0)) assert.deepEqual(saved1[key], /irr-(other|odd)/.test(key) ? row : { ...row, result: strip(row.result) }, key);
  assert.ok(Object.entries(saved0).filter(([, row]) => amounts(row.result) > 0).length >= 5, 'fixture: saved replies had the field');
  for (const k of ['savedPlain', 'savedSplit']) {
    const again = attempt(DRIVER, `${asUser(`r := ${complete(k, `irr-${k}`)};`)} v := r::text;`);
    assert.deepEqual(okJson(again), strip(saved0[`key complete_delivery irr-${k}`].result), `${k}: a retry of an earlier completion`);
  }
  console.log('SAVED REPLIES: the two amounts are gone, everything else is unchanged, other shapes and other operations are untouched, and an earlier key still replays');
  assert.deepEqual(recipeWrites(), recipes0, 'the first file changes no recipe write');

  // Case 7, second file.
  const state1 = state();
  assert.match(run(savesSql, []).stderr, /PREFLIGHT_FAIL: run this file as one transaction/);
  refused(savesSql, 'CREATE POLICY probe_extra ON public.blend_recipes FOR INSERT TO authenticated WITH CHECK (false);', /PREFLIGHT_FAIL: the insert rule on blend_recipes/);
  refused(savesSql, 'CREATE POLICY probe_extra ON public.blend_recipe_items FOR ALL TO authenticated USING (false);', /PREFLIGHT_FAIL: the insert rule on blend_recipe_items/);
  refused(savesSql, 'ALTER POLICY blend_recipe_items_delete ON public.blend_recipe_items USING (public.is_admin());', /PREFLIGHT_FAIL: the delete rule on blend_recipe_items/);
  refused(savesSql, 'ALTER TABLE public.blend_recipes DISABLE ROW LEVEL SECURITY;', /PREFLIGHT_FAIL: both recipe tables/);
  refused(savesSql.replace('DO $postflight$', 'ALTER POLICY blend_recipe_items_update ON public.blend_recipe_items USING (public.is_sales_rep());\nDO $postflight$'), '', /POSTFLIGHT_FAIL: expected one admin-or-creating-rep update rule on blend_recipe_items/);
  assert.equal(state(), state1, 'a refused file changes nothing');
  migrated(SAVES);
  assert.match(run(savesSql).stderr, /PREFLIGHT_FAIL: the insert rule on blend_recipes/);

  // Cases 5, 6.
  const recipes1 = recipeWrites();
  for (const who of ['rep', 'rep2']) {
    assert.deepEqual(recipes1[who], recipes0[who], `${who}: as before`);
    const { otherRecipe, giveAway, moveLine, reads: names, save, resave, ...own } = recipes1[who];
    for (const [op, got] of Object.entries(own)) assert.equal(got, '1 row', `${who}: ${op}`);
    assert.deepEqual([giveAway, moveLine], ['refused', 'refused'], `${who}: cannot hand a recipe or a line to someone else`);
    assert.equal(otherRecipe, '0 row', `${who}: another rep's recipe`);
    assert.deepEqual([save, resave], ['ok|saved', 'ok|saved'], `${who}: the save function`);
    assert.equal(names, recipes0[who].reads);
  }
  for (const who of ['office', ...CREW]) {
    for (const op of ['add', 'addLine']) assert.equal(recipes1[who][op], 'refused', `${who}: ${op}`);
    for (const op of ['change', 'remove', 'changeLine', 'removeLine', 'otherRecipe', 'giveAway', 'moveLine']) assert.equal(recipes1[who][op], '0 row', `${who}: ${op}`);
    for (const op of ['save', 'resave']) assert.match(recipes1[who][op], /INSUFFICIENT_ROLE/, `${who}: ${op}`);
    assert.equal(recipes1[who].reads, recipes0[who].reads, `${who}: the same recipe names`);
    assert.notDeepEqual(recipes1[who], recipes0[who], `${who}: the check notices the change`);
  }
  assert.deepEqual(adminWrites(), admin0);
  assert.deepEqual(admin0, ['1 row', '1 row']);
  assert.deepEqual(reads(), reads1, 'the second file changes no invoice read');
  console.log('RECIPES: admin and the creating rep write as before, through the save function and directly; Office and field roles write nothing and read the same names');

  undone('recipe-saves-by-role-reverse.sql', SAVES);
  assert.equal(state(), state1);
  assert.deepEqual(recipeWrites(), recipes0);
  undone('invoice-reads-by-role-reverse.sql', READS);
  assert.equal(state(), state0, 'every rule, function text, owner and grant is back');
  assert.deepEqual(reads(), reads0);
  assert.deepEqual(saved(), saved1, 'the removed amounts stay removed');
  console.log('UNDONE: rules, function text, owners, grants and reads are exactly as before; saved replies stay without amounts');
  // Last, for keeps: a completion under the new rule also passes the checks that run only at commit.
  // It starts while the file is being applied, waits for it, and already replies without amounts.
  // The signature is uploaded first, in its own request, as the app does it.
  psql(upload('nowPlain', 'irr-kept'));
  const applying = background(`BEGIN; SET application_name = 'irr-applying';\n${readsSql.replace('$preflight$;', '$preflight$;\nSELECT pg_sleep(3);')}\nCOMMIT;`);
  await until(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'irr-applying' AND query LIKE '%pg_sleep(3)%' AND wait_event = 'PgSleep');`, 'the file is holding its locks');
  const keeping = background(`SET application_name = 'irr-keeping'; BEGIN; ${claims(DRIVER)} SET LOCAL ROLE authenticated; SELECT 'reply ' || ${complete('nowPlain', 'irr-kept')}::text; COMMIT;`);
  await until(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = 'irr-keeping' AND wait_event_type = 'Lock');`, 'the completion waits for the file');
  const [apply, kept] = await Promise.all([applying, keeping]);
  assert.equal(apply.status, 0, apply.err); assert.match(apply.err, /POSTFLIGHT_OK/); assert.equal(kept.status, 0, kept.err);
  const keptReply = JSON.parse(/^reply (.*)$/m.exec(kept.out)[1]);
  assert.equal(numbers(keptReply).length, 1); assert.equal(amounts([keptReply, saved()['key complete_delivery irr-kept'].result]), 0);
  assert.equal(scalar(`SELECT count(*) || ':' || (SELECT status FROM public.deliveries WHERE id = '${del('nowPlain')}') FROM public.invoices WHERE delivery_id = '${del('nowPlain')}' AND total_amount_cents = 4000;`), '1:completed');
  assert.equal(rowCount(readsOf(DRIVER).invoices), 0);
  console.log('AT THE SAME TIME: with a completion or an invoice save open the file stops and changes nothing, and the save gets its rows while the file is still trying; a completion that starts during the file waits, then saves its delivery and priced draft invoice and replies without amounts');
  console.log('INVOICE_READS_RECIPE_SAVES_PROOF_PASS');
} catch (e) { console.error(e.stack); code = 1; } finally { if (!REUSE) removeContainer(); }
process.exit(code);
