#!/usr/bin/env node
/**
 * Real-schema proof for 20270510120000_split_billing_like_create_invoice: a split made from a job bills what Create Invoice would.
 * Contract: docs/plans/2027-01-01-split-billing-like-create-invoice-CONTRACT.md. Needs Docker; never touches live.
 *
 *   node scripts/smoke/prove-split-billing-like-create-invoice-real-schema.mjs
 *
 * Builds the production baseline and every migration before this one in its own network-disabled container, finishes invented jobs with the
 * app's own functions and bills each both ways (rolled back), before the file and after it. UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1
 * runs it in a container already built that far; KEEP_CONTAINER=1 keeps it.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-split-like-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const STEM = '20270510120000_split_billing_like_create_invoice';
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
/** A finished job: Home's 60 acres and North's 40, sprayed 10 days ago, planned `planned` days ago. lines: [{ product, qty, cs }]. */
function job(lines, { serviced = false, service = SERVICE, planned = 10 } = {}) {
  made += 1;
  const id = randomUUID(), spots = [randomUUID(), randomUUID()], farms = [HOME, NORTH], acres = [60, 40];
  seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ${spots.map((s, i) => `('${s}', '${farms[i]}', 'Field ${made}-${i + 1}', ${acres[i]}, true, 'IA')`).join(', ')};
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, created_at, applicator_id, vehicle_id, total_acres, season, stock_path, application_service_id)
      VALUES ('${id}', 'SL-${TAG}-${made}', '${HOME}', '${ago(planned)}', 'in_progress', '${ADMIN}', ${noon(30)}, '${APP}', '${RIG}', 100, 2026, 'at_completion', ${serviced ? `'${service}'` : 'NULL'});
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${spots.map((s, i) => `('${id}', '${s}', ${acres[i]}, ${i})`).join(', ')};
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES ${spots.map((s, i) => `('${id}', '${s}', '${farms[i]}', 100, true)`).join(', ')};
    ${lines.length ? `INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied, warehouse, source_vendor_id)
      VALUES ${lines.map((l, i) => `('${id}', '${l.product}', ${l.qty ?? 10}, 'gal', 0.1, 'gal', 3000, 500, ${i}, ${!!l.cs}, 'Main Warehouse', ${l.cs ? '(SELECT id FROM public.vendors WHERE is_customer_source LIMIT 1)' : 'NULL'})`).join(', ')};` : ''}`);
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
const undo = () => applyText(readText('scripts/smoke/split-billing-like-create-invoice-reverse.sql'));
/** Body, mode, settings, owner and grants of every function in the database; all: the split save too. */
const others = (all = false) => scalar(`SELECT count(*) || ' ' || md5(string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proconfig, p.proowner::regrole, p.proacl), ' / ' ORDER BY p.oid::regprocedure::text))
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace${all ? '' : ` AND p.proname <> '${IMPL}'`};`);
const status = (J) => scalar(`SELECT status FROM public.jobs WHERE id = '${J.id}';`);
const pagesOff = (list) => seedSql(`UPDATE public.profiles SET denied_pages = ARRAY[${list.map((x) => `'${x}'`).join(', ')}]::text[] WHERE id = '${REP}';`);

try {
  if (!REUSE) { buildContainer({ stopBefore: `${STEM}.sql` }); seedUsers(); }
  seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${HOME}', 'Home Farm ${TAG}', 1, true), ('${NORTH}', 'North Farm ${TAG}', 3, true);
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type) VALUES ('${RIG}', 'Rig ${TAG}', 'ground');
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, bills_customer) VALUES ('${SERVICE}', 'Spraying ${TAG}', 800, 300, true, true), ('${FREE_SERVICE}', 'Free spraying ${TAG}', 0, 300, true, true), ('${OTHER_SERVICE}', 'Scouting ${TAG}', 200, 100, true, true);
    INSERT INTO public.customer_application_rates (customer_id, application_service_id, season, rate_per_acre_cents) VALUES ('${NORTH}', '${SERVICE}', 2026, 950);
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';`);
  const wasAll = others(true);
  const A = product(), B = product({ name: 'Left' }), FREE = product({ name: 'Given', from: [0, 0, 0], cost: 0, noCost: true }), OWN = product({ name: 'Own' });
  // What the refusal asks about: a product with its amount, or the job's service.
  const gal = (p, amount = '10gal') => `${p}:${amount}`, SPRAYING = `service:${SERVICE}`;
  const ok1 = (...left) => ({ invoice: { left_off_ok: left } });
  const refusedLeft = (text) => text.replaceAll(` ${TAG}`, '').replace(/(Left|Mix) \d+/g, '$1');
  const both = (name, J, lines, want, opts) => { same(`${name}, Create Invoice`, createInvoice(J), want); same(`${name}, Split Billing`, split(J, lines, opts), want); };

  // ── Before ──
  const J1 = job([{ product: A }, { product: B }]), J1s = job([{ product: A }], { serviced: true });
  const PAID_A = 'Home 6 x 3000 = 18000, North 4 x 2400 = 9600';
  same('before, left off: Create Invoice bills both products', createInvoice(J1), 'Home 6 x 3000 = 18000, Home 6 x 3000 = 18000, North 4 x 2400 = 9600, North 4 x 2400 = 9600');
  same('before, left off: the split bills one and says nothing', split(J1, [chemical(A)]), PAID_A);
  const lost = job([{ product: A }, { product: B }]); keep(lost, [chemical(A)]);
  same('before, left off: the job is closed', `${status(lost)} / ${createInvoice(lost)}`, 'invoiced / Job already invoiced');
  same('before, left off: the spraying charge too', split(J1s, [chemical(A)]), PAID_A);
  const UP = product({ history: [[5, [33, 30, 27]]] }), J2 = job([{ product: UP }]);
  same('before, list price: Create Invoice reads the spray day', createInvoice(J2), PAID_A);
  same('before, list price: the split reads today', split(J2, [chemical(UP)]), 'Home 6 x 3300 = 19800, North 4 x 2700 = 10800');
  const J5 = job([{ product: A }, { product: FREE }, { product: OWN, cs: true }]);
  like('before, given at $0: refused on a split', split(J5, [chemical(A), chemical(FREE)]), /^SPLIT_CHEMICAL_PRICE_UNRESOLVED/);
  pagesOff(['split-billing']); same('before, page off: already refused (20270508160000)', split(J2, [chemical(UP)], { uid: REP }), 'PAGE_ACCESS_DENIED: split-billing'); pagesOff([]);
  const draft = job([{ product: UP }]), draftSet = keep(draft, [chemical(UP)]).billing_set_id;

  // ── Apply ──
  const wasElse = others();
  like('apply, statement by statement: refused', applyText(readText(`supabase/migrations/${STEM}.sql`)), /SPLIT_LIKE_PREFLIGHT: run this file as one transaction/);
  // A changed helper, a second function of the name, and the older fee read.
  const body = (sig) => JSON.parse(scalar(`SELECT to_json(pg_get_functiondef('public.${sig}'::regprocedure));`));
  for (const sig of ['save_field_app_split_invoice(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text)', '_field_work_price_on(uuid,date)', '_field_app_sent_quote_price_cents(uuid,uuid[],uuid[],date)', 'compute_application_service_fee(uuid,uuid,numeric,integer)']) {
    const was = body(sig), mark = /AS (\$\w*\$)/.exec(was)[0];
    assert.equal(applyText(`${was.replace(mark, () => `${mark}\n-- changed`)};`), 'done');
    like(`apply, ${sig.split('(')[0]} changed: refused`, apply(), /^SPLIT_LIKE_PREFLIGHT: /);
    assert.equal(applyText(`${was};`), 'done');
  }
  seedSql(`CREATE FUNCTION public.${IMPL}(p_one uuid) RETURNS jsonb LANGUAGE sql AS $f$ SELECT NULL::jsonb $f$;`);
  like('apply, a second function of the name: refused', apply(), /^SPLIT_LIKE_PREFLIGHT: there is another function named/);
  seedSql(`DROP FUNCTION public.${IMPL}(uuid);`);
  // Before 20270507050000, which goes live after the app: the older fee read is taken too, and the charge is asked about.
  const FEE = 'compute_application_service_fee(uuid,uuid,numeric,integer)', feeNow = body(FEE), feeFile = readText('supabase/migrations/20260728182141_secdef_pricing_reads_office_only.sql');
  const feeFrom = feeFile.indexOf('CREATE OR REPLACE FUNCTION public.compute_application_service_fee('), feeEnd = '$function$;'; assert.ok(feeFrom > 0);
  assert.equal(applyText(feeFile.slice(feeFrom, feeFile.indexOf(feeEnd, feeFrom) + feeEnd.length)), 'done'); assert.notEqual(body(FEE), feeNow);
  same('apply before the switched-off service change', apply(), 'applied');
  like('the charge is asked about there too', split(J1s, [chemical(A)]), /^SPLIT_LEFT_OFF: Not on this split: the spraying charge/);
  same('undo there', undo(), 'done'); assert.equal(applyText(`${feeNow};`), 'done'); same('and everything is as it was', others(true), wasAll);
  seedSql(`DELETE FROM supabase_migrations.schema_migrations WHERE version = '${STEM.slice(0, 14)}';`); // the undo leaves its ledger row
  same('apply', apply(), 'applied');
  like('apply again: refused', apply(), /SPLIT_LIKE_PREFLIGHT: not the body/);
  same('apply: no other function changed', others(), wasElse);

  // ── 1. Left off ──
  same('1a a product left off is named, with its amount', refusedLeft(split(J1, [chemical(A)])), 'SPLIT_LEFT_OFF: Not on this split: Left (10 gal). Saving closes the job, so it can\'t be billed later.');
  same('1a the refusal carries its id for the page', scalarDetail(J1, [chemical(A)]), JSON.stringify([gal(B)]));
  same('1a nothing was saved', `${status(J1)} ${scalar(`SELECT count(*) FROM public.field_app_billing_sets WHERE source_job_id = '${J1.id}';`)}`, 'completed 0');
  same('1b left off on purpose: saved', split(J1, [chemical(A)], ok1(gal(B))), PAID_A);
  like('1c naming something else is not enough', split(J1, [chemical(A)], ok1(SPRAYING, gal(A))), /^SPLIT_LEFT_OFF/);
  const J1c = job([{ product: A }, { product: B }, { product: UP }]);
  like('1c naming one of two is not enough, and both are named', refusedLeft(split(J1c, [chemical(A)], ok1(gal(B)))), /^SPLIT_LEFT_OFF: Not on this split: Left \(10 gal\), Mix \(10 gal\)\./);
  like('1c an answer that is not a list is no answer', split(J1, [chemical(A)], { invoice: { left_off_ok: true } }), /^SPLIT_LEFT_OFF/);
  like('1c nor is one that says no to it', split(J1, [chemical(A)], { invoice: { left_off_ok: { [gal(B)]: false } } }), /^SPLIT_LEFT_OFF/);
  same('1d the spraying charge is named', refusedLeft(split(J1s, [chemical(A)])), 'SPLIT_LEFT_OFF: Not on this split: the spraying charge (Spraying). Saving closes the job, so it can\'t be billed later.');
  same('1d left off on purpose: saved', split(J1s, [chemical(A)], ok1(SPRAYING)), PAID_A);
  both('1d with its charge', J1s, [chemical(A), serviceLine], 'Home 6 x 3000 = 18000, Home 60 x 800 = 48000, North 4 x 2400 = 9600, North 40 x 950 = 38000');
  like('1d another service is not the job\'s', refusedLeft(split(J1s, [chemical(A), { ...serviceLine, application_service_id: OTHER_SERVICE }])), /^SPLIT_LEFT_OFF: Not on this split: the spraying charge \(Spraying\)\./);
  like('1d nor is an answer about another one', split(J1s, [chemical(A)], ok1('service')), /^SPLIT_LEFT_OFF/);
  same('1e the grower\'s own product and one given at $0 are not asked about', split(J5, [chemical(A)]), PAID_A);
  const J1f = job([{ product: A }, { product: B, qty: 4 }, { product: B, qty: 2.5 }]);
  like('1f two lines of one product are one name', refusedLeft(split(J1f, [chemical(A)])), /^SPLIT_LEFT_OFF: Not on this split: Left \(4 gal \+ 2\.5 gal\)\./);
  like('1f an answer given for another amount does not count', split(J1f, [chemical(A)], ok1(gal(B))), /^SPLIT_LEFT_OFF/);
  same('1f the answer for both lines does', split(J1f, [chemical(A)], ok1(gal(B, '4gal+2.5gal'))), PAID_A);
  const J0 = job([{ product: A }], { serviced: true, service: FREE_SERVICE });
  same('1g a service without a charge is not asked about', split(J0, [chemical(A)]), PAID_A);
  const KEY = randomUUID(); like('1h refused under a key', attemptKeep(J1, [chemical(A)], { key: KEY }), /SPLIT_LEFT_OFF/);
  const first = keep(J1, [chemical(A)], { key: KEY, ...ok1(gal(B)) });
  same('1h the same key with the answer saves, and sent again answers the same', keep(J1, [chemical(A)], { key: KEY, ...ok1(gal(B)) }).billing_set_id, first.billing_set_id);
  like('1h the activity entry says what was left off, and who', refusedLeft(feed(first)), /^Per-line split field app billing set saved with 2 invoice\(s\)\. Not on the split: Left \(10 gal\) by \[UNDO\] Admin$/);
  like('1i saved again without the answer: asked again', split(J1, [chemical(A)], { set: first.billing_set_id }), /^SPLIT_LEFT_OFF/);
  same('1i saved again with the product: both are billed', split(J1, [chemical(A), chemical(B)], { set: first.billing_set_id }), 'Home 6 x 3000 = 18000, Home 6 x 3000 = 18000, North 4 x 2400 = 9600, North 4 x 2400 = 9600');
  both('1j nothing left off: nothing asked', job([{ product: A }, { product: B }]), [chemical(A), chemical(B)], 'Home 6 x 3000 = 18000, Home 6 x 3000 = 18000, North 4 x 2400 = 9600, North 4 x 2400 = 9600');
  const clean = keep(job([{ product: A }]), [chemical(A)]); same('1j the activity entry of a whole split is as before', feed(clean), 'Per-line split field app billing set saved with 2 invoice(s) by [UNDO] Admin');
  like('1k a rep is asked the same', split(job([{ product: A }, { product: B }]), [chemical(A)], { uid: REP }), /^SPLIT_LEFT_OFF/);

  // ── 2. The same prices as Create Invoice ──
  both('2a a list price raised after spraying', J2, [chemical(UP)], PAID_A);
  const DOWN = product({ history: [[20, [40, 37, 34]], [5, [20, 18, 16]]] }); both('2b raised before spraying and lowered after', job([{ product: DOWN }]), [chemical(DOWN)], 'Home 6 x 4000 = 24000, North 4 x 3400 = 13600');
  const SAME_DAY = product({ history: [[10, [35, 32, 29]]] }); both('2c changed on the spray day', job([{ product: SAME_DAY }]), [chemical(SAME_DAY)], 'Home 6 x 3500 = 21000, North 4 x 2900 = 11600');
  const BLANK = product({ from: [30, null, null], history: [[5, [33, null, null]]] }); both('2d a blank level pays level 1', job([{ product: BLANK }]), [chemical(BLANK)], 'Home 6 x 3000 = 18000, North 4 x 3000 = 12000');
  const Q = product({ history: [[5, [33, 30, 27]]] }), J3 = job([{ product: Q }], { planned: 15 }); quote(NORTH, J3.spots[1], Q, 22.5, { written: 12 });
  both('2e a quote written between the planned and the sprayed day, beside a list price', J3, [chemical(Q)], 'Home 6 x 3000 = 18000, North 4 x 2250 = 9000');
  const LATE = product({ from: [null, null, null], history: [[5, [33, 30, 27]]] }), J6 = job([{ product: LATE }]);
  like('2f no list price on the spray day, Create Invoice', createInvoice(J6), /^JOB_FARM_PRICE_NEEDED/);
  like('2f no list price on the spray day, Split Billing', split(J6, [chemical(LATE)]), /^SPLIT_CHEMICAL_PRICE_UNRESOLVED: .* has no price for .* on the day this job was sprayed\. Correct the quote there, or ask an admin, then save again\.$/);
  const typed = (home, north) => split(J6, [chemical(LATE, { shares: [HOME, NORTH].map((customer_id, i) => ({ customer_id, price_mode: 'override', override_unit_price_cents: [home, north][i] })) })]);
  same('2f a price typed for each farm bills them, two prices', typed(3000, 3100), 'Home 6 x 3000 = 18000, North 4 x 3100 = 12400');
  same('2f and one price', typed(3000, 3000), 'Home 6 x 3000 = 18000, North 4 x 3000 = 12000');
  quote(NORTH, J6.spots[1], LATE, 22.5); same('2f the larger farm typed, the other on its quote', split(J6, [chemical(LATE, { shares: [{ customer_id: HOME, price_mode: 'override', override_unit_price_cents: 3000 }, { customer_id: NORTH }] })]), 'Home 6 x 3000 = 18000, North 4 x 2250 = 9000');
  like('2g a product given at $0 is still refused, and says what to do', split(J5, [chemical(A), chemical(FREE)]), /^SPLIT_CHEMICAL_PRICE_UNRESOLVED: Given .* is given at \$0, and a split can't bill that yet\. Take it off this split, then save again\.$/);
  const NO_YEAR = job([{ product: A }], { serviced: true }); seedSql(`UPDATE public.jobs SET season = NULL WHERE id = '${NO_YEAR.id}';`);
  like('2g a job without a season: the charge asked about is read for the season it would be billed in', split(NO_YEAR, [chemical(A)]), /^SPLIT_LEFT_OFF/);
  const LAST_YEAR = { invoice: { invoice_date: scalar("SELECT ((now() AT TIME ZONE 'America/Chicago')::date - 400)::text;") } };
  like('2g the same with an invoice date in another season', split(NO_YEAR, [chemical(A)], LAST_YEAR), /^SPLIT_LEFT_OFF/);
  same('2g and its rates are Create Invoice\'s', split(NO_YEAR, [chemical(A), serviceLine], LAST_YEAR), createInvoice(NO_YEAR));
  same('2h a price typed on the line is for every farm', split(J2, [chemical(UP, { manual_override: true, source_unit_price_cents: 2250 })]), 'Home 6 x 2250 = 13500, North 4 x 2250 = 9000');
  same('2i a price typed for one farm leaves the other its own', split(J2, [chemical(UP, { shares: [{ customer_id: HOME }, { customer_id: NORTH, price_mode: 'override', override_unit_price_cents: 2250 }] })]), 'Home 6 x 3000 = 18000, North 4 x 2250 = 9000');
  same('2j a split without a job reads today, as before', split({ id: null, spots: owned(J2) }, [chemical(UP)]), 'Home 6 x 3300 = 19800, North 4 x 2700 = 10800');
  same('2k a draft saved before keeps its prices until it is saved again', stored(draftSet), 'Home 6 x 3300 = 19800, North 4 x 2700 = 10800');
  same('2k saved again, the spray day\'s', split(draft, [chemical(UP)], { set: draftSet }), PAID_A);
  const LOW = product({ cost: 31, history: [[5, [40, 40, 40]]] }); like('2l a spray-day price below cost is refused', split(job([{ product: LOW }]), [chemical(LOW)]), /is below cost\. Correct the farm's quote or price level, or the product's cost if that is wrong, then save again\./);

  const TANK = job([{ product: A }]); seedSql(`UPDATE public.jobs SET stock_path = 'batch' WHERE id = '${TANK.id}';`);
  like('2m a job that takes its stock from tanks is still not billed here', split(TANK, [chemical(A)]), /^BATCH_JOB_BILLING_FORBIDDEN/);

  // ── 3. The page switch, on this body ──
  pagesOff(['split-billing']); same('3a page off: refused, before anything is said about the job', split(J1c, [chemical(A)], { uid: REP }), 'PAGE_ACCESS_DENIED: split-billing');
  pagesOff(['jobs', 'field-invoices', 'blend-tickets']); same('3b every other page off: it saves', split(J2, [chemical(UP)], { uid: REP }), PAID_A); pagesOff([]);

  // ── Undo ──
  same('undo', undo(), 'done');
  same('undo: every function is back', others(true), wasAll);
  same('undo: and the split reads today again', split(J2, [chemical(UP)]), 'Home 6 x 3300 = 19800, North 4 x 2700 = 10800');
  like('undo again: refused', undo(), /SPLIT_LIKE_REVERSE: not the body/);
  console.log(`SPLIT_LIKE_PROOF_PASS ${checks} checks`);
} finally { if (!REUSE && process.env.KEEP_CONTAINER !== '1') removeContainer(); }
