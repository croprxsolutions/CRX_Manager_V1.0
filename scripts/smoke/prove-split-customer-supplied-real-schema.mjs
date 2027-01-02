#!/usr/bin/env node
/**
 * Real-schema proof for 20270510130000_split_customer_supplied_at_zero: a product the customer supplied for the job is listed at $0 on a
 * split, as on Create Invoice, and never charged like one of ours.
 * Contract: docs/plans/2027-01-02-split-customer-supplied-CONTRACT.md. Needs Docker; never touches live.
 *
 *   node scripts/smoke/prove-split-customer-supplied-real-schema.mjs
 *
 * Builds the production baseline and every migration before this one in its own network-disabled container, finishes invented jobs with the
 * app's own functions and bills each both ways (rolled back), before the file and after it. UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1
 * runs it in a container already built that far; KEEP_CONTAINER=1 keeps it.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-split-own-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const STEM = '20270510130000_split_customer_supplied_at_zero';
const { admin: ADMIN, applicator: APP, rep: REP } = USERS;
const TAG = randomUUID().slice(0, 8);
const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
const seedSql = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
let checks = 0;
const same = (name, got, want) => { assert.equal(got, want, name); checks += 1; console.log(`PASS ${name}: ${want}`); };
const like = (name, got, want) => { assert.match(got, want, name); checks += 1; console.log(`PASS ${name}: ${got}`); };
const ago = (days) => scalar(`SELECT (now() AT TIME ZONE 'America/Chicago')::date - ${days};`);
const noon = (days) => `((((now() AT TIME ZONE 'America/Chicago')::date - ${days}) + time '12:00') AT TIME ZONE 'America/Chicago')`;

// ── Invented farms, products and jobs ──
const HOME = randomUUID(), NORTH = randomUUID(), RIG = randomUUID(), SERVICE = randomUUID(), FREE_SERVICE = randomUUID(), OTHER_SERVICE = randomUUID();
let made = 0;
/** Prices in dollars at levels 1, 2, 3. history: [days ago, prices] from then on; before the first of them, `from`. */
function product({ name = 'Mix', from = [30, 27, 24], history = [], cost = 5, noCost = false } = {}) {
  const id = randomUUID(); made += 1;
  const now = history.at(-1)?.[1] ?? from; let old = from; const money = (x) => (x === null ? 'NULL' : x);
  seedSql(`INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active, no_cost_item, no_cost_item_reason, no_cost_item_marked_by, no_cost_item_marked_at)
      VALUES ('${id}', '${name} ${made} ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', ${cost}, ${now.map(money).join(', ')}, 1, true, ${noCost}, ${noCost ? `'given at no charge', '${ADMIN}', now()` : 'NULL, NULL, NULL'});
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${id}', 'Main Warehouse', 'Gal', 100000, 0, 0);
    ${history.map(([days, to]) => { const row = `INSERT INTO public.cost_history (product_id, changed_by, change_source, changed_at, old_tier1_price, old_tier2_price, old_tier3_price, new_tier1_price, new_tier2_price, new_tier3_price)
      VALUES ('${id}', '${ADMIN}', 'product_page', ${noon(days)}, ${old.map(money).join(', ')}, ${to.map(money).join(', ')});`; old = to; return row; }).join('\n')}`);
  return id;
}
/** A finished job: Home's 60 acres and North's 40, sprayed 10 days ago, planned `planned` days ago. lines: [{ product, qty, unit, cs }]. */
function job(lines, { serviced = false, service = SERVICE, planned = 10 } = {}) {
  made += 1;
  const id = randomUUID(), spots = [randomUUID(), randomUUID()], farms = [HOME, NORTH], acres = [60, 40];
  seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ${spots.map((s, i) => `('${s}', '${farms[i]}', 'Field ${made}-${i + 1}', ${acres[i]}, true, 'IA')`).join(', ')};
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, created_at, applicator_id, vehicle_id, total_acres, season, stock_path, application_service_id)
      VALUES ('${id}', 'SL-${TAG}-${made}', '${HOME}', '${ago(planned)}', 'in_progress', '${ADMIN}', ${noon(30)}, '${APP}', '${RIG}', 100, 2026, 'at_completion', ${serviced ? `'${service}'` : 'NULL'});
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${spots.map((s, i) => `('${id}', '${s}', ${acres[i]}, ${i})`).join(', ')};
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES ${spots.map((s, i) => `('${id}', '${s}', '${farms[i]}', 100, true)`).join(', ')};
    ${lines.length ? `INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied, warehouse, source_vendor_id)
      VALUES ${lines.map((l, i) => `('${id}', '${l.product}', ${l.qty ?? 10}, '${l.unit ?? 'gal'}', 0.1, '${l.unit ?? 'gal'}', 3000, 500, ${i}, ${!!l.cs}, 'Main Warehouse', ${l.cs ? '(SELECT id FROM public.vendors WHERE is_customer_source LIMIT 1)' : 'NULL'})`).join(', ')};` : ''}`);
  const filed = JSON.stringify(spots.map((s, i) => ({ field_id: s, acres_applied: String(acres[i]) })));
  ok(attempt(ADMIN, asUser(`r := to_jsonb(public.complete_job('${id}', jsonb_build_object('sprayed_on', '${ago(10)}', 'field_acres', '${filed}'::jsonb), '${ADMIN}', 'sl-c-${id}'));`), { commit: true }));
  return { id, spots };
}
const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const words = (raw) => raw.slice(raw.indexOf('|') + 1);
/** A Firm quote as it was sent, for one farm's field. */
function quote(farm, spot, productId, price, { written = 40 } = {}) {
  const id = randomUUID(), section = randomUUID(), item = randomUUID(); made += 1;
  seedSql(`INSERT INTO public.quotes (id, quote_number, customer_id, created_by, status, season, created_at, sent_at) VALUES ('${id}', 'SLQ-${TAG}-${made}', '${farm}', '${ADMIN}', 'sent', public.current_season(), ${noon(written)}, ${noon(written)});
    INSERT INTO public.quote_sections (id, quote_id, section_name, field_id, confidence) VALUES ('${section}', '${id}', 'S', '${spot}', 'firm');
    INSERT INTO public.quote_items (id, quote_id, section_id, product_id, price_per_unit, unit_size, price_unit) VALUES ('${item}', '${id}', '${section}', '${productId}', ${price}, 'Gal', 'Gal');
    INSERT INTO public.quote_section_confidence_changes (quote_id, section_id, section_name, to_level, changed_at, source) VALUES ('${id}', '${section}', 'S', 'firm', ${noon(written)}, 'save');
    INSERT INTO public.quote_versions (quote_id, version_number, sent_by, sent_at, restore_trusted_at, snapshot_data) VALUES ('${id}', 1, '${ADMIN}', ${noon(written)}, ${noon(written)},
      ${q(JSON.stringify({ quote: { customer_id: farm }, sections: [{ section_name: 'S', field_id: spot, items: [{ quote_item_id: item, product_id: productId, price_per_unit: price, unit_size: 'Gal' }] }] }))}::jsonb);`);
  return id;
}

// ── Billing a job both ways ──
const LINES = (where) => `(SELECT string_agg(CASE WHEN i.customer_id = '${HOME}' THEN 'Home' ELSE 'North' END || ' ' || x.quantity::float8 || ' x ' || x.unit_price_cents || ' = ' || x.extended_cents, ', ' ORDER BY i.customer_id = '${NORTH}', x.is_application_fee, x.extended_cents DESC)
  FROM public.invoices i JOIN public.invoice_items x ON x.invoice_id = i.id WHERE ${where} AND (x.product_id IS NOT NULL OR x.is_application_fee))`;
const answer = (raw) => (raw.startsWith('ok|') ? raw.slice(3) : words(raw));
const createInvoice = (J) => answer(attempt(ADMIN, `${asUser(`r := to_jsonb(public.transfer_job_to_invoice('${J.id}', '${ADMIN}', 'sl-b-${randomUUID()}'));`)} v := ${LINES(`i.job_id = '${J.id}'`)};`));
const chemical = (p, more = {}) => ({ line_kind: 'chemical', product_id: p, source_quantity: 10, rate_unit: 'Gal', ...more });
const serviceLine = { line_kind: 'service', application_service_id: SERVICE };
const splitCall = (J, lines, { uid = ADMIN, set = null, invoice = {}, key = randomUUID() } = {}) => `r := public.save_field_app_split_invoice(${set ? `'${set}'` : 'NULL'}, ${J.id ? `'${J.id}'` : 'NULL'}, ${q(JSON.stringify(invoice))}::jsonb,
  ${q(JSON.stringify(J.spots.map((s, i) => ({ field_id: s, applied_acres: [60, 40][i] }))))}::jsonb, ${q(JSON.stringify(lines))}::jsonb, '${uid}', NULL, 'sl-s-${key}');`;
const split = (J, lines, opts = {}) => answer(attempt(opts.uid ?? ADMIN, `${asUser(splitCall(J, lines, opts))} v := ${LINES("i.invoice_group_id = (r->>'invoice_group_id')::uuid")};`));
const keep = (J, lines, opts = {}) => JSON.parse(ok(attempt(opts.uid ?? ADMIN, `${asUser(splitCall(J, lines, opts))} v := r::text;`, { commit: true })));
/** The refusal's DETAIL, which the page sends back when the person saves anyway. */
const scalarDetail = (J, lines) => answer(attempt(ADMIN, `BEGIN ${asUser(splitCall(J, lines))} EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v = PG_EXCEPTION_DETAIL; END;`)).replace(/, /g, ',');
const attemptKeep = (J, lines, opts) => attempt(ADMIN, asUser(splitCall(J, lines, opts)), { commit: true });
const stored = (set) => scalar(`SELECT ${LINES(`i.field_app_billing_set_id = '${set}'`)};`);
const feed = (saved) => scalar(`SELECT a.description || ' by ' || p.full_name FROM public.activity_feed a JOIN public.profiles p ON p.id = a.performed_by WHERE a.event_type = 'field_app_split_invoice_saved' AND a.related_entity_id::text = '${saved.invoice_ids[0]}' ORDER BY a.created_at DESC LIMIT 1;`);
/** The same two owners' fields without a job: who pays comes from Field Setup. */
const owned = (J) => { seedSql(`INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ('${J.spots[0]}', '${HOME}', 100, true), ('${J.spots[1]}', '${NORTH}', 100, true);`); return J.spots; };

// ── The file and its undo ──
const IMPL = '_save_field_app_split_invoice_impl';
const readText = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n');
const tail = (r) => /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim();
const applyText = (text) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: text, allowFailure: true }); return r.status === 0 ? 'done' : tail(r); };
const apply = () => { const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }); return r.status === 0 ? 'applied' : tail(r); };
const undo = () => applyText(readText('scripts/smoke/split-customer-supplied-reverse.sql'));
/** Body, mode, settings, owner and grants of every function in the database; all: the split save too. */
const others = (all = false) => scalar(`SELECT count(*) || ' ' || md5(string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proconfig, p.proowner::regrole, p.proacl), ' / ' ORDER BY p.oid::regprocedure::text))
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace${all ? '' : ` AND p.proname <> '${IMPL}'`};`);
const status = (J) => scalar(`SELECT status FROM public.jobs WHERE id = '${J.id}';`);
const pagesOff = (list) => seedSql(`UPDATE public.profiles SET denied_pages = ARRAY[${list.map((x) => `'${x}'`).join(', ')}]::text[] WHERE id = '${REP}';`);

const PAID_A = 'Home 6 x 3000 = 18000, North 4 x 2400 = 9600';

/** Every product line and the totals: whose, what, how much, its price, the line's amount and our cost; then invoice total, cost and commission. */
const WHOLE = (where) => `(SELECT string_agg(CASE WHEN i.customer_id = '${HOME}' THEN 'Home ' ELSE 'North ' END || regexp_replace(x.description, ' \\d+ ${TAG}', '') || ' ' || x.quantity::float8 || ' ' || lower(x.unit_size)
    || ' x ' || x.unit_price_cents || ' = ' || x.extended_cents || CASE WHEN x.cost_cents = 0 THEN ' no cost' ELSE '' END || CASE WHEN x.product_id IS NULL THEN ' not a sale' ELSE '' END, ', ' ORDER BY i.customer_id = '${NORTH}', x.extended_cents DESC, x.description)
    || ' | ' || (SELECT string_agg(concat_ws(' ', t.total_amount_cents, t.total_cost_cents, (SELECT round(sum(c.commission_amount) * 100) FROM public.commissions c WHERE c.invoice_id = t.id)), ', ' ORDER BY t.customer_id = '${NORTH}') FROM public.invoices t WHERE ${where.replaceAll('i.', 't.')})
  FROM public.invoices i JOIN public.invoice_items x ON x.invoice_id = i.id WHERE ${where} AND NOT x.is_application_fee)`;
const SET = "i.invoice_group_id = (r->>'invoice_group_id')::uuid";
const wholeInvoice = (J) => answer(attempt(ADMIN, `${asUser(`r := to_jsonb(public.transfer_job_to_invoice('${J.id}', '${ADMIN}', 'sl-b-${randomUUID()}'));`)} v := ${WHOLE(`i.job_id = '${J.id}'`)};`));
const wholeSplit = (J, lines, opts = {}) => answer(attempt(opts.uid ?? ADMIN, `${asUser(splitCall(J, lines, opts))} v := ${WHOLE(SET)};`));
/** One expression over the invoices of a job billed one way: what a reader of them sees. */
const readBoth = (J, lines, sql) => [`i.job_id = '${J.id}'`, SET].map((where, n) => answer(attempt(ADMIN, `${n ? asUser(splitCall(J, lines)) : asUser(`r := to_jsonb(public.transfer_job_to_invoice('${J.id}', '${ADMIN}', 'sl-b-${randomUUID()}'));`)} v := (SELECT ${sql} FROM public.invoices i JOIN public.invoice_items x ON x.invoice_id = i.id WHERE ${where});`)));

try {
  if (!REUSE) { buildContainer({ stopBefore: `${STEM}.sql` }); seedUsers(); }
  seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active, default_commission_split) SELECT x.id::uuid, x.farm, x.level, true, jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient', p.full_name, 'recipient_user_id', p.id, 'percentage', 100)))
      FROM (VALUES ('${HOME}', 'Home Farm ${TAG}', 1), ('${NORTH}', 'North Farm ${TAG}', 3)) AS x(id, farm, level), public.profiles p WHERE p.id = '${REP}';
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type) VALUES ('${RIG}', 'Rig ${TAG}', 'ground');
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, bills_customer) VALUES ('${SERVICE}', 'Spraying ${TAG}', 800, 300, true, true);
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';`);
  const wasAll = others(true);
  const A = product(), OWN = product({ name: 'Own' }), FREE = product({ name: 'Given', from: [0, 0, 0], cost: 0, noCost: true });
  const plain = (text) => text.replaceAll(` ${TAG}`, '').replace(/(Mix|Own|Given) \d+/g, '$1');
  const price = (cents) => ({ manual_override: true, source_unit_price_cents: cents });
  const forNorth = (cents) => ({ shares: [{ customer_id: HOME }, { customer_id: NORTH, price_mode: 'override', override_unit_price_cents: cents, price_override_reason: 'agreed' }] });
  const both = (name, J, lines, opts) => { const want = wholeInvoice(J); assert.ok(!/^[A-Z_]+:/.test(want), want); same(`${name}: as Create Invoice`, wholeSplit(J, lines, opts), want); return want; };
  const OURS = 'Home Mix 6 gal x 3000 = 18000, ';

  // ── Before ──
  const J = job([{ product: A }, { product: OWN, cs: true }]), M = job([{ product: A, qty: 6 }, { product: A, qty: 4, cs: true }]);
  like('before: Create Invoice lists the customer\'s own at $0', wholeInvoice(J), /^Home Mix 6 gal x 3000 = 18000, Home Own \(customer supplied\) 6 gal x 0 = 0 no cost not a sale, North Mix 4 gal x 2400 = 9600, North Own \(customer supplied\) 4 gal x 0 = 0 no cost not a sale \| 18000 /);
  like('before: the split charges it', wholeSplit(J, [chemical(A), chemical(OWN)]), /^Home Mix 6 gal x 3000 = 18000, Home Own 6 gal x 3000 = 18000, North Mix 4 gal x 2400 = 9600, North Own 4 gal x 2400 = 9600 \| 36000 /);
  like('before: partly the customer\'s, the split charges all that was sprayed', wholeSplit(M, [chemical(A)]), /^Home Mix 6 gal x 3000 = 18000, North Mix 4 gal x 2400 = 9600 \| /);
  const older = job([{ product: A }, { product: OWN, cs: true }]), olderSet = keep(older, [chemical(A), chemical(OWN)]).billing_set_id;
  const storedWas = stored(olderSet);

  // ── Apply ──
  const wasElse = others();
  like('apply, statement by statement: refused', applyText(readText(`supabase/migrations/${STEM}.sql`)), /SPLIT_OWN_PREFLIGHT: run this file as one transaction/);
  const body = (sig) => JSON.parse(scalar(`SELECT to_json(pg_get_functiondef('public.${sig}'::regprocedure));`));
  for (const sig of ['_job_kept_epa(uuid,uuid)', '_job_line_sprayed_qty_20270418(uuid,numeric)', 'field_app_priced_quantity(numeric,text,text,text)']) {
    const was = body(sig), mark = /AS (\$\w*\$)/.exec(was)[0];
    assert.equal(applyText(`${was.replace(mark, () => `${mark}\n-- changed`)};`), 'done');
    like(`apply, ${sig.split('(')[0]} changed: refused`, apply(), /^SPLIT_OWN_PREFLIGHT: /);
    assert.equal(applyText(`${was};`), 'done');
  }
  seedSql(`CREATE FUNCTION public.${IMPL}(p_one uuid) RETURNS jsonb LANGUAGE sql AS $f$ SELECT NULL::jsonb $f$;`);
  like('apply, a second function of the name: refused', apply(), /^SPLIT_OWN_PREFLIGHT: .*second function/);
  seedSql(`DROP FUNCTION public.${IMPL}(uuid);`);
  same('apply', apply(), 'applied');
  like('apply again: refused', apply(), /SPLIT_OWN_PREFLIGHT: not the body/);
  same('apply: no other function changed', others(), wasElse);

  // ── 1. Only the customer supplied it ──
  const LISTED = both('1a beside one of ours', J, [chemical(A), chemical(OWN)]);
  like('1a which is', LISTED, new RegExp(`^${OURS}Home Own \\(customer supplied\\) 6 gal x 0 = 0 no cost not a sale`));
  same('1b a price typed on it is not used', wholeSplit(J, [chemical(A), chemical(OWN, price(1000))]), LISTED);
  same('1c nor one typed for a farm', wholeSplit(J, [chemical(A), chemical(OWN, forNorth(1000))]), LISTED);
  same('1c nor both', wholeSplit(J, [chemical(A), chemical(OWN, { ...price(1000), ...forNorth(1000) })]), LISTED);
  same('1c nor a typed $0', wholeSplit(J, [chemical(A), chemical(OWN, { ...price(0), ...forNorth(0) })]), LISTED);
  same('1d a price typed on ours beside it still counts', split(J, [chemical(A, price(2250)), chemical(OWN)]), 'Home 6 x 2250 = 13500, North 4 x 2250 = 9000');
  const H = job([{ product: A }, { product: OWN, cs: true }]); quote(NORTH, H.spots[1], OWN, 22.5); quote(NORTH, H.spots[1], A, 22.5);
  both('1e the farm has a quote for both', H, [chemical(A), chemical(OWN)]);
  const NO_PRICE = product({ name: 'Own', from: [null, null, null], cost: 31 });
  both('1f one we have no price for, and nothing of ours', job([{ product: NO_PRICE, cs: true }]), [chemical(NO_PRICE)]);
  both('1g another amount', job([{ product: A }, { product: OWN, cs: true, qty: 4 }]), [chemical(A), chemical(OWN, { source_quantity: 4 })]);
  like('1h typed in another unit, it says that unit', wholeSplit(J, [chemical(A), chemical(OWN, { source_quantity: 40, rate_unit: 'qt' })]), /Home Own \(customer supplied\) 24 qt x 0 = 0 no cost not a sale/);
  like('1i it needs an amount', split(J, [chemical(A), chemical(OWN, { source_quantity: 0 })]), /^SPLIT_CHEMICAL_NO_QUANTITY/);
  same('1j left off, nothing is asked', split(J, [chemical(A)]), PAID_A);
  like('1j ours left off is still asked about', plain(split(J, [chemical(OWN)])), /^SPLIT_LEFT_OFF: Not on this split: Mix \(10 gal\)\./);
  const [ci, sb] = readBoth(J, [chemical(A), chemical(OWN)], `string_agg(concat_ws(' ', x.epa_registration, x.product_form), ', ' ORDER BY i.customer_id, x.id) FILTER (WHERE x.product_id IS NULL)`);
  same('1k its EPA number and form as on Create Invoice', `${ci} / ${sb}`, '— liquid, — liquid / — liquid, — liquid');
  const LABEL = product({ name: 'Own' }); seedSql(`UPDATE public.products SET epa_registration = '100-1131' WHERE id = '${LABEL}';`);
  const [ci2, sb2] = readBoth(job([{ product: LABEL, cs: true }]), [chemical(LABEL)], `string_agg(DISTINCT concat_ws(' ', x.epa_registration, x.product_form), ', ')`);
  same('1k with a number', `${ci2} / ${sb2}`, '100-1131 liquid / 100-1131 liquid');

  // ── 2. Partly ours, partly the customer's ──
  like('2a more than ours is refused, in words', plain(split(M, [chemical(A)])), /^SPLIT_CUSTOMER_SUPPLIED: The customer supplied 4 gal of the Mix on this job, and 6 gal was ours\. Enter no more than 6 gal on this split, then save again\. The customer's own is not billed\.$/);
  const charged = (text) => text.split(' | ')[0].split(', ').filter((x) => !x.includes('not a sale')).join(', ') + ' | ' + text.split(' | ')[1];
  same('2b ours: the same charge, cost and commission as Create Invoice', wholeSplit(M, [chemical(A, { source_quantity: 6 })]), charged(wholeInvoice(M)));
  like('2c a little more is refused', split(M, [chemical(A, { source_quantity: 6.001 })]), /^SPLIT_CUSTOMER_SUPPLIED/);
  same('2c less is taken', split(M, [chemical(A, { source_quantity: 5 })]), 'Home 3 x 3000 = 9000, North 2 x 2400 = 4800');
  like('2d a second line of it is refused, as before', split(M, [chemical(A, { source_quantity: 6 }), chemical(A, { source_quantity: 4 })]), /^SPLIT_DUPLICATE_PRODUCT/);
  like('2d also of the customer\'s own', split(J, [chemical(A), chemical(OWN), chemical(OWN)]), /^SPLIT_DUPLICATE_PRODUCT/);
  like('2d the same id in capitals is the same product', split(M, [chemical(A, { source_quantity: 6 }), chemical(A.toUpperCase(), { source_quantity: 6 })]), /^SPLIT_DUPLICATE_PRODUCT/);
  like('2d one unit of the fourth decimal is rounding, two are not', split(M, [chemical(A, { source_quantity: 6.0002 })]), /^SPLIT_CUSTOMER_SUPPLIED/);
  same('2d and that rounding is not charged', split(M, [chemical(A, { source_quantity: 6.0001 })]), 'Home 3.6 x 3000 = 10800, North 2.4 x 2400 = 5760');
  const M3 = job([{ product: A, qty: 6 }, { product: A, qty: 4, cs: true }, { product: A, qty: 2 }]);
  same('2d two lines of ours on the job count together', split(M3, [chemical(A, { source_quantity: 8 })]), 'Home 4.8 x 3000 = 14400, North 3.2 x 2400 = 7680');
  same('2e typed in quarts', split(M, [chemical(A, { source_quantity: 24, rate_unit: 'qt' })]), 'Home 3.6 x 3000 = 10800, North 2.4 x 2400 = 5760');
  like('2e too many quarts', split(M, [chemical(A, { source_quantity: 24.1, rate_unit: 'qt' })]), /^SPLIT_CUSTOMER_SUPPLIED/);
  same('2f a price typed on ours counts', split(M, [chemical(A, { source_quantity: 6, ...price(2250) })]), 'Home 3.6 x 2250 = 8100, North 2.4 x 2250 = 5400');
  same('2f and one typed for a farm', split(M, [chemical(A, { source_quantity: 6, ...forNorth(2250) })]), 'Home 3.6 x 3000 = 10800, North 2.4 x 2250 = 5400');
  // Create Invoice folds the spelling of a job's unit, so the limit does too.
  const DOT = job([{ product: A, qty: 768, unit: 'fl. oz' }, { product: A, qty: 4, cs: true }]);
  same('2h ours recorded in "fl. oz": the same charge as Create Invoice', wholeSplit(DOT, [chemical(A, { source_quantity: 6 })]), charged(wholeInvoice(DOT)));
  like('2h and more is refused', split(DOT, [chemical(A, { source_quantity: 6.1 })]), /^SPLIT_CUSTOMER_SUPPLIED/);
  const DOTS = job([{ product: A, qty: 768, unit: 'fl. oz' }, { product: A, qty: 2 }, { product: A, qty: 4, cs: true }]);
  same('2h both spellings count together', split(DOTS, [chemical(A, { source_quantity: 8 })]), 'Home 4.8 x 3000 = 14400, North 3.2 x 2400 = 7680');
  // What Create Invoice can't record, a split doesn't either.
  for (const [what, ours] of [['per acre', { product: A, qty: 6, unit: 'gal/ac' }], ['too small for four decimals', { product: A, qty: 0.005, unit: 'oz' }]]) {
    const odd = job([ours, { product: A, qty: 4, cs: true }]);
    like(`2l ours ${what}: Create Invoice refuses`, wholeInvoice(odd), /JOB_LINE_(UNIT_UNCONVERTIBLE|ROUNDING)/);
    like(`2l ours ${what}: a split refuses too`, split(odd, [chemical(A, { source_quantity: 0.0001 })]), /^FIELD_APP_UNIT_UNCONVERTIBLE: .*can't be recorded/);
  }
  like('2i the customer\'s own in a unit that does not fit it is refused, as before', split(J, [chemical(A), chemical(OWN, { rate_unit: 'gal PAID IN FULL' })]), /^FIELD_APP_UNIT_UNCONVERTIBLE/);

  // ── A farm that takes none of it ──
  const of = (home, north) => ({ shares: [[HOME, home], [NORTH, north]].map(([customer_id, pct]) => ({ customer_id, micro_pct: pct * 1000000, split_mode: 'custom', split_override_reason: 'One farm brought it' })) });
  like('2j all of the customer\'s own to one farm: the other gets no line for it', wholeSplit(J, [chemical(A), chemical(OWN, of(100, 0))]), /^Home Mix 6 gal x 3000 = 18000, Home Own \(customer supplied\) 10 gal x 0 = 0 no cost not a sale, North Mix 4 gal x 2400 = 9600 \| 18000 3000 15000, 9600 2000 7600$/);
  like('2j and when it is all there is', wholeSplit(job([{ product: OWN, cs: true }]), [chemical(OWN, of(0, 100))]), /^North Own \(customer supplied\) 10 gal x 0 = 0 no cost not a sale \| 0 0 0, 0 0 0$/);
  like('2j an amount too small to share', wholeSplit(J, [chemical(A), chemical(OWN, { source_quantity: 0.0001 })]), /Home Own \(customer supplied\) 0\.0001 gal x 0 = 0 no cost not a sale, North Mix/);
  // A fee line that names the customer's product is a fee, and no sale of that product.
  const fee = { line_kind: 'flat_fee', product_id: OWN, description: 'Fee', source_flat_cents: 5000 };
  same('2k a fee that names a product keeps no product', answer(attempt(ADMIN, `${asUser(splitCall(J, [chemical(A), fee]))} v := (SELECT count(*) FILTER (WHERE x.product_id = '${OWN}') || ' of ' || count(*) || ' lines, ' || sum(x.extended_cents) FROM public.invoices i JOIN public.invoice_items x ON x.invoice_id = i.id WHERE ${SET});`)), '0 of 4 lines, 32600');
  like('2g left off, ours is asked about with our amount', plain(split(M, [chemical(OWN)])), /^SPLIT_LEFT_OFF: Not on this split: Mix \(6 gal\)\./);

  // ── 3. Saved again, and what stays as it was ──
  same('3a a draft saved before keeps its lines', stored(olderSet), storedWas);
  same('3a saved again, the customer\'s own is $0', wholeSplit(older, [chemical(A), chemical(OWN)], { set: olderSet }), LISTED);
  const J2 = job([{ product: A }, { product: OWN, cs: true }]), KEY = randomUUID(), first = keep(J, [chemical(A), chemical(OWN)], { key: KEY });
  same('3b sent twice, the same answer', keep(J, [chemical(A), chemical(OWN)], { key: KEY }).billing_set_id, first.billing_set_id);
  same('3b saved again, the same lines', wholeSplit(J, [chemical(A), chemical(OWN)], { set: first.billing_set_id }), LISTED);
  const P = job([{ product: A }, { product: OWN }]), TWO = 'Home 6 x 3000 = 18000, Home 6 x 3000 = 18000, North 4 x 2400 = 9600, North 4 x 2400 = 9600';
  same('3c the same product, ours on another job, is charged', split(P, [chemical(A), chemical(OWN)]), TWO);
  same('3c and without a job', split({ id: null, spots: owned(P) }, [chemical(A), chemical(OWN)]), TWO);
  like('3d one of ours given at $0 is still refused', split(job([{ product: A }, { product: FREE }, { product: OWN, cs: true }]), [chemical(A), chemical(FREE), chemical(OWN)]), /^SPLIT_CHEMICAL_PRICE_UNRESOLVED: Given .* is given at \$0/);
  same('3e a sales rep gets the same', wholeSplit(job([{ product: A }, { product: OWN, cs: true }]), [chemical(A), chemical(OWN)], { uid: REP }), LISTED);
  const PART = job([{ product: A }, { product: OWN, cs: true }], { serviced: true });
  const [svcCi, svcSb] = readBoth(PART, [chemical(A), chemical(OWN), serviceLine], `sum(x.extended_cents) || ' ' || count(*) FILTER (WHERE x.is_application_fee)`);
  same('3f with the spraying charge, the same total', svcSb, svcCi);
  // Posting reads the lines again: both invoices post, and nothing of the customer's leaves our books as a sale.
  const post = (J, make) => answer(attempt(ADMIN, `${make} CREATE TEMP TABLE billed ON COMMIT DROP AS SELECT id, invoice_group_id AS g, public._invoice_post_version(id) AS ver FROM public.invoices WHERE invoice_group_id = (SELECT invoice_group_id FROM public.invoices WHERE job_id = '${J.id}' OR id::text = r->'invoice_ids'->>0 LIMIT 1);
    GRANT SELECT ON billed TO authenticated; ${asUser(`r := to_jsonb(public.post_invoice_group((SELECT g FROM billed LIMIT 1), '${ADMIN}', (SELECT jsonb_object_agg(id::text, ver) FROM billed), 'sl-p-${randomUUID()}'));`)}
    v := (SELECT string_agg(DISTINCT i.status, ' ') FROM public.invoices i JOIN billed ON billed.id = i.id) || ': ' || ${WHOLE('i.id IN (SELECT id FROM billed)')}
      || ' | restricted sales ' || (SELECT count(*) FROM public.rup_sales_records s JOIN billed ON billed.id = s.invoice_id) || ', stock moved ' || ((SELECT count(*) FROM public.inventory_transactions) - ${scalar('SELECT count(*) FROM public.inventory_transactions;')});`));
  const postedInvoice = post(J2, asUser(`r := to_jsonb(public.transfer_job_to_invoice('${J2.id}', '${ADMIN}', 'sl-b-${randomUUID()}'));`));
  like('3g Create Invoice posts', postedInvoice, /^posted: .*customer supplied/);
  same('3g the split posts the same', post(J2, asUser(splitCall(J2, [chemical(A), chemical(OWN)]))), postedInvoice);
  const RUP = product({ name: 'Own' }); seedSql(`UPDATE public.products SET is_rup = true, epa_registration = '100-1132' WHERE id = '${RUP}';`);
  const J5 = job([{ product: A }, { product: RUP, cs: true }]), rupInvoice = post(J5, asUser(`r := to_jsonb(public.transfer_job_to_invoice('${J5.id}', '${ADMIN}', 'sl-b-${randomUUID()}'));`));
  like('3h a restricted product of the customer\'s is no restricted sale of ours, and no stock moves', rupInvoice, /^posted: .*restricted sales 0, stock moved 0$/);
  const toHome = post(J5, asUser(splitCall(J5, [chemical(A), chemical(RUP, of(100, 0))])));
  like('3h all of it to one farm posts too', toHome, /^posted: .*Home Own \(customer supplied\) 10 gal x 0 = 0 no cost not a sale, North Mix 4 gal x 2400 = 9600 \| .*restricted sales 0, stock moved 0$/);
  same('3h the same on a split', post(J5, asUser(splitCall(J5, [chemical(A), chemical(RUP)]))), rupInvoice);

  // ── Undo ──
  same('undo', undo(), 'done');
  same('undo: every function is back', others(true), wasAll);
  like('undo again: refused', undo(), /SPLIT_OWN_REVERSE: not the body/);
  console.log(`SPLIT_OWN_PROOF_PASS ${checks} checks`);
} finally { if (!REUSE && process.env.KEEP_CONTAINER !== '1') removeContainer(); }
