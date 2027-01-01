#!/usr/bin/env node
/**
 * Disposable real-schema proof for 20270508160000_farm_own_price_level: every farm that pays for a field job pays its own price.
 * Contract: docs/plans/2026-12-30-farm-own-price-level-CONTRACT.md. The numbers in the case names are its proof cases.
 *
 *   node scripts/smoke/prove-farm-own-price-level-real-schema.mjs
 *
 * Builds the production baseline and every migration before this one in its own network-disabled container. Finishes invented jobs of both
 * kinds with the app's own functions, bills them on the version before (rolled back: the old amounts show), applies the file and bills them
 * again. Then the undo, which must put back every function in the database, and a second apply. Every expected amount is worked out by hand from the
 * contract's rules and written here in cents. UNDO_PATHS_CONTAINER=<name> UNDO_PATHS_REUSE=1 runs it in a container already built that
 * far; KEEP_CONTAINER=1 keeps it.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

process.env.UNDO_PATHS_CONTAINER ??= `crx-proof-farm-price-${process.pid}-${Date.now().toString(36)}`;
const { applyAsOneMessage, asUser, attempt, buildContainer, claims, docker, psql, removeContainer, scalar, seedUsers, NAME, ROOT, USERS } = await import('./undo-paths/harness.mjs');

const REUSE = process.env.UNDO_PATHS_REUSE === '1';
const STEM = '20270508160000_farm_own_price_level';
const { admin: ADMIN, applicator: APP, rep: REP } = USERS;
const TAG = randomUUID().slice(0, 8);
const say = (text) => console.log(text);
const q = (x) => `'${String(x).replaceAll("'", "''")}'`;
const seedSql = (sql) => psql(`SET session_replication_role = replica;\n${sql}`);
const tail = (r) => (/FARM_PRICE_(?:PREFLIGHT|POSTFLIGHT|REVERSE): ([^\n]*)/.exec(r.stderr)?.[1] ?? /ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? r.stderr.trim());
const apply = () => { const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', `${STEM}.sql`), { allowFailure: true }); return r.status === 0 ? 'applied' : tail(r); };
const runFile = (name) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
  { input: readFileSync(path.join(ROOT, 'scripts', 'smoke', name), 'utf8').replaceAll('\r\n', '\n'), allowFailure: true }); return r.status === 0 ? 'done' : tail(r); };
/** Body, mode, settings, owner, grants, arguments with defaults and result of every function in the database. */
const functions = () => scalar(`SELECT count(*) || ' ' || md5(string_agg(concat_ws(' ', p.oid::regprocedure, md5(p.prosrc), p.prosecdef, p.provolatile, p.proisstrict, p.proconfig, p.proowner::regrole, p.proacl,
    pg_get_function_arguments(p.oid), pg_get_function_result(p.oid)), ' / ' ORDER BY p.oid::regprocedure::text)) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace;`);
let checks = 0;
const same = (name, got, want) => { assert.equal(got, want, name); checks += 1; say(`PASS ${name}: ${want}`); };

const ok = (raw) => { assert.ok(raw.startsWith('ok|'), raw); return raw.slice(3); };
const call = (uid, expression) => JSON.parse(ok(attempt(uid, `${asUser(`r := to_jsonb(${expression});`)} v := r::text;`, { commit: true })));
const read = (uid, expression) => JSON.parse(ok(attempt(uid, `${asUser(`r := to_jsonb(${expression});`)} v := r::text;`)));
const ago = (days) => scalar(`SELECT (now() AT TIME ZONE 'America/Chicago')::date - ${days};`);
const noon = (days) => `((((now() AT TIME ZONE 'America/Chicago')::date - ${days}) + time '12:00') AT TIME ZONE 'America/Chicago')`;

// ── Invented farms. Ids in this order, because ties between payers go by id: West, Home, East, South, North. ───────────────────────────
const farmId = (n) => `fa${n}00000-0000-4000-8000-${TAG}0000`;
const FARMS = { West: [farmId(1), 3], Home: [farmId(2), 1], East: [farmId(3), 1], South: [farmId(4), 2], North: [farmId(5), 3] };
const [WEST, HOME, EAST, SOUTH, NORTH] = Object.values(FARMS).map(([id]) => id);
const nameOf = Object.fromEntries(Object.entries(FARMS).map(([name, [id]]) => [id, name]));
const RIG = randomUUID();

/** Prices are dollars at levels 1, 2, 3. history: [days ago, prices] from then on; the prices before the first of them are `from`. */
let made = 0;
function product({ from = [30, 27, 24], history = [], cost = 5, noCost = false } = {}) {
  const id = randomUUID(); made += 1;
  const now = history.at(-1)?.[1] ?? from; const money = (x) => (x === null ? 'NULL' : x);
  let old = from;
  seedSql(`INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active, epa_registration, no_cost_item, no_cost_item_reason, no_cost_item_marked_by, no_cost_item_marked_at)
      VALUES ('${id}', 'Mix ${String(made).padStart(2, '0')} ${TAG}', 'liquid', 'Gal', 'Gal', 'gal', ${cost}, ${now.map(money).join(', ')}, 1, true, 'EPA-FP', ${noCost}, ${noCost ? `'given at no charge', '${ADMIN}', now()` : 'NULL, NULL, NULL'});
    INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES ('${id}', 'Main Warehouse', 'Gal', 100000, 0, 0);
    ${history.map(([days, to]) => { const row = `INSERT INTO public.cost_history (product_id, changed_by, change_source, changed_at, old_tier1_price, old_tier2_price, old_tier3_price, new_tier1_price, new_tier2_price, new_tier3_price)
      VALUES ('${id}', '${ADMIN}', 'product_page', ${noon(days)}, ${old.map(money).join(', ')}, ${to.map(money).join(', ')});`; old = to; return row; }).join('\n')}`);
  return id;
}
const service = randomUUID();
const SPLIT = (uid) => `'{"splits":[{"recipient":"[UNDO] Rep","recipient_user_id":"${uid}","percentage":100}]}'::jsonb`;
/**
 * A finished job. fields: [{ acres, pays: { farm: percent } }]. lines: [{ product, qty, price in cents (null = blank), unit, cs }].
 * tanks: [{ lines, fields, put }] by position, for a tank job mixed in more than one: which lines went in, how much (put), and the fields it was sprayed on.
 * A tank can have its own day (sprayed), and products that are not in the recipe (extra: [{ product, qty }]).
 * made and sprayed: days ago. kind: 'ordinary' (finished with Complete Job) or 'tank' (a mixed tank, passes, Close job).
 */
function job(kind, { customer = HOME, fields, lines, madeOn = 30, sprayed = 10, serviced = false, by = ADMIN, tanks = [{ lines: lines.map((_, i) => i), fields: fields.map((_, i) => i) }] }) {
  made += 1;
  const id = randomUUID(); const spots = fields.map(() => randomUUID()); const total = fields.reduce((s, f) => s + f.acres, 0);
  const rows = lines.map((l) => ({ id: randomUUID(), unit: 'gal', cs: false, ...l }));
  seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES
      ${fields.map((f, i) => `('${spots[i]}', '${Object.keys(f.pays)[0]}', 'Field ${made}-${i + 1}', ${f.acres}, true, 'IA')`).join(', ')};
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, created_at, applicator_id, vehicle_id, total_acres, carrier_rate_gpa, season, stock_path, application_service_id, commission_split)
      VALUES ('${id}', 'FP-${TAG}-${made}', '${customer}', '${ago(sprayed)}', '${kind === 'tank' ? 'scheduled' : 'in_progress'}', '${by}', ${noon(madeOn)}, '${APP}', '${RIG}', ${total}, 10, 2026,
        '${kind === 'tank' ? 'batch' : 'at_completion'}', ${serviced ? `'${service}'` : 'NULL'}, ${SPLIT(REP)});
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES ${fields.map((f, i) => `('${id}', '${spots[i]}', ${f.acres}, ${i})`).join(', ')};
    INSERT INTO public.job_chemicals (id, job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied, warehouse, source_vendor_id)
      VALUES ${rows.map((l, i) => `('${l.id}', '${id}', '${l.product}', ${l.qty}, '${l.unit}', ${l.qty / total}, '${l.unit}', ${l.price ?? 'NULL'}, 500, ${i}, ${l.cs}, 'Main Warehouse', ${l.cs ? "(SELECT id FROM public.vendors WHERE is_customer_source LIMIT 1)" : 'NULL'})`).join(', ')};`);
  // Who pays: Field Setup's dated split on a tank job, the split saved on the job on an ordinary one.
  seedSql(fields.map((f, i) => {
    if (kind !== 'tank') return Object.entries(f.pays).map(([farm, pct], n) => `INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES ('${id}', '${spots[i]}', '${farm}', ${pct}, ${n === 0});`).join('\n');
    const version = randomUUID();
    return `INSERT INTO public.field_billing_split_versions (id, field_id, version_number, effective_from) VALUES ('${version}', '${spots[i]}', 1, '2026-01-01');
      ${Object.entries(f.pays).map(([farm, pct]) => `INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct) VALUES ('${version}', '${farm}', ${Math.round(pct * 1e6)}, ${Math.round(pct * 1e6)});`).join('\n')}
      ${Object.entries(f.jobSplit ?? {}).map(([farm, pct]) => `INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct) VALUES ('${id}', '${spots[i]}', '${farm}', ${pct});`).join('\n')}`;
  }).join('\n'));
  if (kind === 'ordinary') {
    call(by, `public.complete_job('${id}', jsonb_build_object('sprayed_on', '${ago(sprayed)}', 'field_acres', ${q(JSON.stringify(fields.map((f, i) => ({ field_id: spots[i], acres_applied: String(f.acres) }))))}::jsonb), '${by}', 'fp-c-${id}')`);
  } else {
    for (const tank of tanks) {
    const load = randomUUID();
    call(ADMIN, `public.confirm_field_load('${load}'::uuid, '${RIG}'::uuid, '[UNDO] Applicator', ${tank.fields.reduce((s, i) => s + fields[i].acres, 0) * 10 + 100}, 0, 0, 'ran_dry', ARRAY['${id}'::uuid],
      ${q(JSON.stringify([...tank.lines.map((i) => rows[i]).map((l, n) => ({ product_id: l.product, amount: tank.put?.[n] ?? l.qty, unit: 'gal', job_id: id, job_chemical_id: l.id })),
        ...(tank.extra ?? []).map((l) => ({ product_id: l.product, amount: l.qty, unit: 'gal', job_id: id }))]))}::jsonb, 'fp-mix-${load}')`);
    const revision = scalar(`SELECT current_revision_id FROM public.field_loads WHERE id = '${load}';`); const at = `${ago(tank.sprayed ?? sprayed)}T09:00:00-06:00`;
    tank.fields.forEach((i) => call(APP, `public.save_field_work_pass('${id}'::uuid, ${q(JSON.stringify({ applicator_id: APP, vehicle_id: RIG, field_id: spots[i], start_at: at, end_at: at, crew_member_ids: [], rup_values: [],
      segments: [{ load_id: load, sprayed_revision_id: revision, observed_revision_id: revision, applied_acres: fields[i].acres }] }))}::jsonb, NULL, NULL, NULL, 'fp-pass-${randomUUID()}')`));
    }
    call(ADMIN, `public.close_field_job('${id}'::uuid, 'fp-close-${id}')`);
  }
  return { kind, id, spots, customer, lines: rows, fields };
}
const both = (make) => ({ ordinary: make('ordinary'), tank: make('tank') });

// ── Looking and billing ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The preview as the browser gets it: a read-only transaction, so a lock taken on the way would refuse. */
function preview(J, uid = ADMIN) {
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
    { input: `BEGIN READ ONLY; ${claims(uid)}
      SET LOCAL ROLE authenticated; SELECT 'ANSWER|' || public.preview_field_job_invoices('${J.id}'::uuid)::text; ROLLBACK;`, allowFailure: true });
  const m = /ANSWER\|([^\n]*)/.exec(r.stdout); assert.ok(m, r.stderr); return JSON.parse(m[1]);
}
/** Every live invoice of the job with its lines, share rows and commissions, by payer. whole: every column but ids, numbers and times. */
const invoicesOf = (id, whole) => { const strip = whole ? "- ARRAY['id','invoice_id','invoice_number','invoice_group_id','created_at','updated_at','idempotency_key','row_version']" : ''; return `(SELECT COALESCE(jsonb_agg(to_jsonb(i) ${strip} || jsonb_build_object(
    'items', (SELECT jsonb_agg(to_jsonb(x) ${strip} ORDER BY x.sort_order) FROM public.invoice_items x WHERE x.invoice_id = i.id),
    'shares', (SELECT jsonb_agg(to_jsonb(x) ${strip} ORDER BY x.sort_order) FROM public.invoice_shares x WHERE x.invoice_id = i.id),
    'paid', (SELECT jsonb_agg(to_jsonb(x) ${strip} ORDER BY x.recipient) FROM public.commissions x WHERE x.invoice_id = i.id)) ORDER BY i.customer_id), '[]'::jsonb)
  FROM public.invoices i WHERE i.job_id = '${id}' AND i.status NOT IN ('voided','cancelled') AND i.deleted_at IS NULL)`; };
const words = (raw) => raw.split('|').slice(1).join('|');
/** Case 13: total, share row, cost and commission profit agree on every invoice made here. */
let agreed = 0;
function agree(invoices) {
  for (const i of invoices) {
    if (!i.items) { assert.equal(i.total_amount_cents, 0, 'a draft without lines bills nothing'); continue; } // a farm with 0 acres
    const sum = (xs) => xs.reduce((s, x) => s + x, 0); const cost = (l) => (l.is_application_fee ? l.cost_cents : Math.round(l.cost_cents * l.quantity));
    const sold = i.items.filter((l) => l.product_id && !l.is_application_fee);
    assert.equal(sum(i.items.map((l) => l.extended_cents)), i.total_amount_cents, 'the lines are the total');
    assert.equal(sum(i.shares.map((s) => s.amount_cents)), i.total_amount_cents, 'the share row is the total');
    assert.equal(sum(i.items.map(cost)), i.total_cost_cents, 'the lines are the cost');
    assert.equal(Math.round(i.paid[0].order_profit * 100), sum(sold.map((l) => l.extended_cents - cost(l))), 'the commission is on this invoice\'s profit');
    agreed += 1;
  }
}
/** Bills a job as this person; keep = commit it. Answers its invoices, or the refusal in words. */
function bill(J, { uid = ADMIN, reason = null, keep = false, whole = false, state = null } = {}) {
  const make = J.kind === 'ordinary' ? `r := to_jsonb(public.transfer_job_to_invoice('${J.id}', '${uid}', 'fp-b-${randomUUID()}'));`
    : `t := ${state ? q(state) : `public.preview_field_job_invoices('${J.id}'::uuid)->>'state'`}; r := public.invoice_field_job('${J.id}'::uuid, t, ${reason ? q(reason) : 'NULL'}, 'fp-b-${randomUUID()}');`;
  const raw = attempt(uid, `${asUser(make)} v := ${invoicesOf(J.id, whole)}::text;`, { commit: keep });
  if (!raw.startsWith('ok|')) return words(raw);
  const invoices = JSON.parse(raw.slice(3)); if (!whole) agree(invoices); return invoices;
}
/** "Home 6 x 3000 = 18000, North 4 x 2400 = 9600" for one product line (the first by default) of a set of invoices. */
const linesOf = (invoices, productId) => (typeof invoices === 'string' ? invoices : invoices.map((i) => (i.items ?? []).filter((l) => l.product_id && (!productId || l.product_id === productId))
  .map((l) => `${nameOf[i.customer_id]} ${Number(l.quantity)} x ${l.unit_price_cents} = ${l.extended_cents}`).join(' + ')).filter(Boolean).join(', '));
const shown = (p, productId) => [...p.payers].sort((a, b) => (a.customer_id < b.customer_id ? -1 : 1)).flatMap((y) => y.lines.filter((l) => l.kind === 'product' && !l.customer_supplied && (!productId || l.product_id === productId))
  .map((l) => `${nameOf[y.customer_id]} ${Number(l.quantity)} x ${l.unit_price_cents} = ${l.amount_cents}`)).join(', ');
const asks = (p) => p.reasons.map((r) => [r.code, ...(r.why ?? []), ...(r.payers ?? []).map((n) => n.split(' ')[0])].join(' ')).join(', ') || 'ready';
/** Saves a price for a tank job as the screen does. from: 'job', 'spray_day' or a quote's id; none = typed. */
const setPrice = (J, cents, { uid = ADMIN, from = null, productId = J.lines[0].product } = {}) => call(uid, `public.choose_field_job_billing('${J.id}'::uuid, ${q(preview(J, uid).state)}, 'price', '${productId}'::uuid, '${cents}',
  ${from ? 'NULL' : "'agreed price'"}, 'fp-p-${randomUUID()}', ${from ? q(from) : 'NULL'})`);

/**
 * A quote as sent (its newest version says what it says now), or changed after: sent = what the version says instead. spot null: it names no field.
 * label: the unit printed beside the price. level: 'firm', 'maybe' or null (Just quoting), logged as set `firmed` days ago (null: not in the log). also: a second section, for the same
 * product. gone: 'line' or 'section', taken off the quote since it was sent. season: this one's, so that a run in October is no different; null: blank.
 */
function quote(farm, spot, productId, price, { status = 'sent', written = 40, expires = null, unit = 'Gal', label = unit, sent = {}, versioned = status !== 'draft', level = 'firm', firmed = written, also = null, gone = null, season = scalar('SELECT public.current_season();') } = {}) {
  const id = randomUUID(); made += 1;
  const sections = [{ name: 'S', level, price }, ...(also ? [{ name: 'T', ...also }] : [])].map((s) => ({ ...s, id: randomUUID(), item: randomUUID() }));
  const was = (s) => ({ spot, price: s.price, unit, productId, ...(s.name === 'S' ? sent : {}) });
  const text = (x) => (x === null ? 'NULL' : `'${x}'`);
  seedSql(`INSERT INTO public.quotes (id, quote_number, customer_id, created_by, status, season, created_at, expires_at, sent_at) VALUES ('${id}', 'FPQ-${TAG}-${made}', '${farm}', '${ADMIN}', '${status}', ${season ?? 'NULL'}, ${noon(written)},
      ${expires === null ? 'NULL' : `'${ago(expires)}'`}, ${versioned ? noon(written) : 'NULL'});
    ${sections.map((s) => `INSERT INTO public.quote_sections (id, quote_id, section_name, field_id, confidence) VALUES ('${s.id}', '${id}', '${s.name}', ${text(spot)}, ${text(s.level)});
    INSERT INTO public.quote_items (id, quote_id, section_id, product_id, price_per_unit, unit_size, price_unit) VALUES ('${s.item}', '${id}', '${s.id}', '${productId}', ${s.price}, '${unit}', '${label}');
    ${s.level && firmed !== null ? `INSERT INTO public.quote_section_confidence_changes (quote_id, section_id, section_name, to_level, changed_at, source) VALUES ('${id}', '${s.id}', '${s.name}', '${s.level}', ${noon(firmed)}, 'save');` : ''}`).join('\n')}
    ${versioned ? `INSERT INTO public.quote_versions (quote_id, version_number, sent_by, sent_at, restore_trusted_at, snapshot_data) VALUES ('${id}', 1, '${ADMIN}', ${noon(written)}, ${noon(written)},
      ${q(JSON.stringify(sent.raw ?? { quote: { customer_id: farm }, sections: sections.map((s) => ({ section_name: s.name, field_id: was(s).spot, items: [{ quote_item_id: s.item, product_id: was(s).productId, price_per_unit: was(s).price, unit_size: was(s).unit, ...(was(s).label ? { price_unit: was(s).label } : {}) }] })) }))}::jsonb);` : ''}
    ${gone ? `DELETE FROM public.quote_items WHERE id = '${sections[0].item}';` : ''}
    ${gone === 'section' ? `DELETE FROM public.quote_sections WHERE id = '${sections[0].id}';
    INSERT INTO public.quote_section_confidence_changes (quote_id, section_id, section_name, from_level, changed_at, source) SELECT '${id}', '${sections[0].id}', 'S', '${level}', ${noon(written - 1)}, 'save' WHERE ${level !== null};` : ''}`);
  return id;
}
/** A quote whose price is another one than was sent, as save_quote records it. A higher one is stored only with the grower's agreement. */
function changedQuote(farm, spot, productId, sentPrice, price) {
  const id = quote(farm, spot, productId, price, { sent: { price: sentPrice } }); const up = price > sentPrice;
  seedSql(`INSERT INTO public.quote_price_changes (quote_id, quote_item_id, product_id, old_price_cents, new_price_cents, changed_by, sent_version, grower_confirmed_by, grower_confirmed_at)
    SELECT '${id}', i.id, i.product_id, ${Math.round(sentPrice * 100)}, ${Math.round(price * 100)}, '${ADMIN}', 1, ${up ? `'${ADMIN}', now()` : 'NULL, NULL'} FROM public.quote_items i WHERE i.quote_id = '${id}';`);
  return id;
}
/** The level a section has now, set and logged so many days ago. */
const setLevel = (quoteId, level, days) => seedSql(`INSERT INTO public.quote_section_confidence_changes (quote_id, section_id, section_name, from_level, to_level, changed_at, source)
    SELECT quote_id, id, section_name, confidence, ${level ? `'${level}'` : 'NULL'}, ${noon(days)}, 'save' FROM public.quote_sections WHERE quote_id = '${quoteId}';
  UPDATE public.quote_sections SET confidence = ${level ? `'${level}'` : 'NULL'} WHERE quote_id = '${quoteId}';`);

// ── The other field bills: an invoice made by hand (its preview and its save), Split Billing, a blend ticket. 10 acres of one field, today. ──
/** A field two farms pay half each. */
function sharedField() {
  made += 1; const spot = randomUUID();
  seedSql(`INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active, state) VALUES ('${spot}', '${HOME}', 'Shared ${made}', 100, true, 'IA');
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES ('${spot}', '${HOME}', 50, true), ('${spot}', '${NORTH}', 50, false);`);
  return spot;
}
const priced = (rows) => rows.map(([id, cents]) => `${nameOf[id]} ${cents}`).sort().join(', ');
const itemsOf = (where, p) => `(SELECT jsonb_agg(jsonb_build_array(i.customer_id, x.unit_price_cents)) FROM public.invoices i JOIN public.invoice_items x ON x.invoice_id = i.id WHERE ${where} AND x.product_id = '${p}')::text`;
const answered = (raw) => (raw.startsWith('ok|') ? priced(JSON.parse(raw.slice(3))) : words(raw));
const chem = (p) => q(JSON.stringify([{ description: 'x', rate_per_acre: 16, rate_unit: 'oz', unit_size: 'Gal', cost_cents: 500, sort_order: 0, manual_override: false, product_id: p }]));
const otherBills = {
  'preview by hand': (spot, p, _from = null, uid = ADMIN) => answered(attempt(uid, `${asUser(`r := public.preview_field_app_invoice_split(${q(JSON.stringify([spot].flat().map((s) => ({ field_id: s, applied_acres: 10 }))))}::jsonb, ${chem(p)}::jsonb, NULL, NULL, '${ago(0)}');`)}
    v := (SELECT jsonb_agg(jsonb_build_array(c->'customer_id', l->'unit_price_cents')) FROM jsonb_array_elements(r->'per_customer') c, jsonb_array_elements(c->'lines') l WHERE l->>'kind' = 'chemical')::text;`)),
  'invoice by hand': (spot, p, _from = null, uid = ADMIN) => answered(attempt(uid, `${asUser(`r := public.save_field_app_invoice(NULL, '{"invoice_date":"${ago(0)}","salesman_id":"${uid}"}'::jsonb,
      ${q(JSON.stringify([spot].flat().map((s, i) => ({ field_id: s, map_number: i + 1, total_acres: 100, planted_acres: 100, applied_acres: 10, sort_order: i }))))}::jsonb, ${chem(p)}::jsonb, '${uid}', NULL, 'fp-h-${randomUUID()}');`)}
    v := ${itemsOf("i.id IN (SELECT (y #>> '{}')::uuid FROM jsonb_array_elements(r->'invoice_ids') y)", p)};`)),
  'split bill': (spot, p) => answered(attempt(ADMIN, `${asUser(`r := public.save_field_app_split_invoice(NULL, NULL, '{"invoice_date":"${ago(0)}"}'::jsonb, '[{"field_id":"${spot}","applied_acres":10}]'::jsonb,
      '[{"line_kind":"chemical","product_id":"${p}","description":"x","source_quantity":1,"rate_unit":"Gal","manual_override":false}]'::jsonb, '${ADMIN}', NULL, 'fp-sb-${randomUUID()}');`)}
    v := ${itemsOf("i.invoice_group_id = (r->>'invoice_group_id')::uuid", p)};`)),
  'blend ticket': (spot, p, from = null, pick = null) => { made += 1; const [J, T] = [randomUUID(), randomUUID()];
    seedSql(`INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, quote_id, quote_section_id, total_acres) VALUES ('${J}', 'FPB-${TAG}-${made}', '${HOME}', '${ago(0)}', 'scheduled', ${from ? `'${from}', (SELECT id FROM public.quote_sections WHERE quote_id = '${from}' AND section_name = 'S')` : 'NULL, NULL'}, 10);
      INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, customer_id, status, review_status, payment_status, order_link_status, season, total_acres, source, job_id)
        VALUES ('${T}', 'FPT-${TAG}-${made}', '${ADMIN}', '${HOME}', 'completed', 'approved', 'unbilled', 'unlinked', public.current_season(), 10, 'manual', '${J}');
      INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, customer_id, actual_acres) VALUES ('${T}', '${spot}', '${HOME}', 10);
      INSERT INTO public.blend_ticket_products (blend_ticket_id, product_id, product_name, quantity, unit, rate_per_acre, rate_per_acre_unit, sequence_order) VALUES ('${T}', '${p}', 'x', 20, 'Gal', 2, 'gal/ac', 1);`);
    const picked = pick === null ? '' : `PERFORM public.set_blend_ticket_product_quote_price((SELECT id FROM public.blend_ticket_products WHERE blend_ticket_id = '${T}'),
      (SELECT id FROM public.quote_items WHERE quote_id = '${from}' AND price_per_unit = ${pick}), '${ADMIN}', 'fp-pick-${T}'); `;
    return answered(attempt(ADMIN, `${asUser(`${picked}r := public.create_invoice_from_blend_ticket('${T}', '${ADMIN}', 'fp-bt-${T}');`)} v := ${itemsOf(`i.blend_ticket_id = '${T}'`, p)};`)); },
};

const HALVES = (lines, more = {}) => (kind) => job(kind, { fields: [{ acres: 60, pays: { [HOME]: 100 } }, { acres: 40, pays: { [NORTH]: 100 } }], lines, ...more });
const each = (jobs, fn) => { for (const [kind, J] of Object.entries(jobs)) fn(J, kind); };

try {
  if (!REUSE) { buildContainer({ stopBefore: `${STEM}.sql` }); seedUsers(); }
  const wasFunctions = functions();
  seedSql(`INSERT INTO public.customers (id, farm_name, assigned_tier, is_active, default_commission_split) VALUES ${Object.entries(FARMS).map(([name, [id, level]]) => `('${id}', '${name} Farm ${TAG}', ${level}, true, ${SPLIT(REP)})`).join(', ')};
    INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES ('${RIG}', 'Rig ${TAG}', 'ground', 'active');
    INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, cost_per_acre_cents, is_active, bills_customer) VALUES ('${service}', 'Spraying ${TAG}', 875, 500, true, true);
    INSERT INTO public.warehouses (name, is_active) SELECT 'Main Warehouse', true WHERE NOT EXISTS (SELECT 1 FROM public.warehouses WHERE name = 'Main Warehouse');
    UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'field_batch_stock_enabled';
    UPDATE public.app_settings SET setting_value = '2026-01-01' WHERE setting_key = 'field_billing_start_date';
    INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';`);

  // ── Jobs made and finished on the version before. 100 acres, 10 gallons: 6 for Home and 4 for North. ──────────────────────────────
  const [P1, P5, P6, P7, P8] = [product(), product({ history: [[20, [33, 30, 26]], [5, [40, 38, 35]]] }), product(), product(), product({ cost: 25 })];
  const line = (productId, price, qty = 10) => ({ product: productId, qty, price });
  const case1 = both(HALVES([line(P1, 3000)]));
  const case6 = both(HALVES([line(P6, 3000)]));
  const [P15, spot15] = [product(), sharedField()]; const case15 = both(HALVES([line(P15, 3000)]));
  const quote15 = quote(NORTH, null, P15, 22.5); const [P15b, spot15b] = [product(), sharedField()]; const quote15b = quote(HOME, null, P15b, 28);
  const quotes6 = Object.values(case6).map((J) => quote(NORTH, J.spots[1], P6, 22.5));
  const case7 = both((kind) => job(kind, { fields: [{ acres: 60, pays: { [NORTH]: 100 } }, { acres: 40, pays: { [NORTH]: 100 } }], lines: [line(P7, 3000)] }));

  const OWN = 'Home 6 x 3000 = 18000, North 4 x 2400 = 9600';
  each(case1, (J, kind) => same(`before, case 1 ${kind}: North pays Home's level`, linesOf(bill(J)), 'Home 6 x 3000 = 18000, North 4 x 3000 = 12000'));
  each(case6, (J, kind) => same(`before, case 6 ${kind}: North's own quote is not read`, linesOf(bill(J)), 'Home 6 x 3000 = 18000, North 4 x 3000 = 12000'));
  each(case7, (J, kind) => same(`before, case 7 ${kind}: North pays for every field at Home's level`, linesOf(bill(J)), 'North 10 x 3000 = 30000'));

  each(case15, (J, kind) => same(`before, case 15 ${kind}: a quote that names no field prices nothing`, linesOf(bill(J)), 'Home 6 x 3000 = 18000, North 4 x 3000 = 12000'));
  for (const [name, run] of Object.entries(otherBills)) same(`before, case 15 ${name}: nor there`, run(spot15, P15), 'Home 3000, North 2400');
  assert.match(otherBills['blend ticket'](spot15b, P15b, quote15b), /^QUOTE_RESEND_REQUIRED: The job's quote is for a different field/); checks += 1;
  say('PASS before, case 15 blend ticket: a job made from a quote that names no field cannot be billed');

  // Case 3, P5: jobs at one price, which is every payer's own, billed on both versions, every column compared. Odd acres, splits and cents,
  // a spray fee, a second product, the farm's own product; two level 3 farms; the job's own customer alone.
  const [A, B, C] = [product({ from: [12.34, 11.11, 10.01], cost: 3.21 }), product({ from: [7.77, 7, 6.5], cost: 1.11 }), product()];
  const PLAIN = { [HOME]: 33.34, [EAST]: 66.66 };
  const unchanged = {
    'three products, odd shares': both((kind) => job(kind, { serviced: true, fields: [{ acres: 51.3, pays: { [HOME]: 100 } }, { acres: 110.7, pays: PLAIN }, { acres: 23.1, pays: { [EAST]: 100 } }],
      lines: [line(A, 1234, 37.123), line(B, 777, 11.9), { ...line(C, null, 5), cs: true }] })),
    'two level 3 farms': both((kind) => job(kind, { customer: WEST, serviced: true, fields: [{ acres: 33.3, pays: { [WEST]: 33.34, [NORTH]: 66.66 } }], lines: [line(A, 1001, 7.7)] })),
    'the job customer alone': both((kind) => job(kind, { serviced: true, fields: [{ acres: 80, pays: { [HOME]: 100 } }], lines: [line(A, 1234, 9)] })),
  };
  const bills = () => Object.fromEntries(Object.entries(unchanged).flatMap(([name, jobs]) => Object.entries(jobs).map(([kind, J]) => { const got = bill(J, { whole: true }); assert.ok(Array.isArray(got) && got.length, String(got)); return [`${name}, ${kind}`, JSON.stringify(got)]; })));
  /** A tank job's preview without the fingerprint, the three keys this file adds, and where a price came from: the job then, the payers' level now.
   *  The job's price had to be saved before anyone was told it is not below cost (null); a level's price does not. */
  const answer = (J) => { const { state: _, unpriced: _u, lines, prices, ...p } = preview(J);
    return JSON.stringify({ ...p, lines: lines.map(({ one_price: _o, price_source: _s, ...l }) => ({ ...l, below_cost: l.below_cost ?? false })), prices: prices.map(({ source: _s, ...x }) => ({ ...x, options: x.options.map(({ customer_name: _c, ...o }) => o) })) }); };
  const answers = () => Object.values(unchanged).map((jobs) => answer(jobs.tank)).join('\n');
  const wasBills = bills(), wasAnswers = answers();

  // Case 11: billed on the version before and kept. One is then sprayed differently, so "Usage changed" works at the prices it was billed at.
  const old = [0, 1].map(() => HALVES([line(product(), 3000)])('tank'));
  for (const J of old) same('before, case 11: billed at one price', linesOf(bill(J, { keep: true })), 'Home 6 x 3000 = 18000, North 4 x 3000 = 12000');
  /** Ten of Home's acres turn out to be North's: 5 gallons each. */
  const moveAcres = (J, to = [50, 50]) => seedSql(to.map((acres, i) => `UPDATE public.job_applied_record_fields SET applied_acres = ${acres} WHERE field_id = '${J.spots[i]}';
    UPDATE public.job_applied_record_segments s SET applied_acres = ${acres} FROM public.job_applied_record_fields f WHERE f.id = s.record_field_id AND f.field_id = '${J.spots[i]}';`).join('\n'));
  moveAcres(old[1]);
  const billed = (J) => read(ADMIN, `public.get_field_job_invoices('${J.id}'::uuid)`);
  const usage = (J) => { const u = JSON.parse(scalar(`SELECT public._field_job_usage_changed(id) FROM public.field_job_billings WHERE job_id = '${J.id}' ORDER BY billed_at DESC LIMIT 1;`));
    return `${u.changed} ${u.payers.map((p) => `${nameOf[p.customer_id]} ${p.billed_cents} to ${p.now_cents}`).join(', ')}${u.unknown.map((x) => ` unknown ${x.why}`).join('')}`.trim(); };
  const wasOld = old.map((J) => JSON.stringify(billed(J)));
  same('before, case 11: Usage changed', old.map(usage).join(' | '), 'false | true Home 18000 to 15000, North 12000 to 15000');

  // Cases 32 to 34, first on the version before. A job planned for 15 days ago and sprayed 10 days ago, with a Firm quote written 12 days ago, and
  // what a rep whose pages are switched off can still do straight to the database.
  const P32 = product(); const J32 = HALVES([line(P32, 3000)])('ordinary');
  seedSql(`UPDATE public.jobs SET job_date = '${ago(15)}' WHERE id = '${J32.id}';`); quote(NORTH, J32.spots[1], P32, 22.5, { written: 12 });
  const splitCall = (J, p, uid, set = null) => `r := public.save_field_app_split_invoice(${set ? `'${set}'` : 'NULL'}, '${J.id}', '{}'::jsonb, '[{"field_id":"${J.spots[0]}","applied_acres":60},{"field_id":"${J.spots[1]}","applied_acres":40}]'::jsonb,
      '[{"line_kind":"chemical","product_id":"${p}","description":"x","source_quantity":10,"rate_unit":"Gal","manual_override":false}]'::jsonb, '${uid}', NULL, 'fp-sj-${randomUUID()}');`;
  const splitJob = (J, p, uid = ADMIN, set = null) => answered(attempt(uid, `${asUser(splitCall(J, p, uid, set))}
    v := ${itemsOf("i.invoice_group_id = (r->>'invoice_group_id')::uuid", p)};`));
  /** A ticket of this job with no date of its own, for its two fields. */
  const ticketOf = (J, p, uid = ADMIN) => { made += 1; const T = randomUUID();
    seedSql(`INSERT INTO public.blend_tickets (id, ticket_number, uploaded_by, customer_id, status, review_status, payment_status, order_link_status, season, total_acres, source, job_id)
        VALUES ('${T}', 'FPT-${TAG}-${made}', '${uid}', '${HOME}', 'completed', 'approved', 'unbilled', 'unlinked', public.current_season(), 100, 'manual', '${J.id}');
      INSERT INTO public.blend_ticket_fields (blend_ticket_id, field_id, customer_id, actual_acres) VALUES ('${T}', '${J.spots[0]}', '${HOME}', 60), ('${T}', '${J.spots[1]}', '${NORTH}', 40);
      INSERT INTO public.blend_ticket_products (blend_ticket_id, product_id, product_name, quantity, unit, rate_per_acre, rate_per_acre_unit, sequence_order) VALUES ('${T}', '${p}', 'x', 10, 'Gal', 0.1, 'gal/ac', 1);`);
    return answered(attempt(uid, `${asUser(`r := public.create_invoice_from_blend_ticket('${T}', '${uid}', 'fp-bt-${T}');`)} v := ${itemsOf(`i.blend_ticket_id = '${T}'`, p)};`)); };
  const pages = (off) => seedSql(`UPDATE public.profiles SET denied_pages = ARRAY[${off.map((x) => `'${x}'`).join(', ')}]::text[] WHERE id = '${REP}';`);
  const P33 = product(); const J33 = HALVES([line(P33, 3000)])('ordinary'); const spot33 = sharedField();
  /** What a rep gets from each of the five ways to price or make a field invoice: with its page switched off, and with only the other pages off. */
  const pageOff = () => { const all = ['jobs', 'field-invoices', 'split-billing', 'blend-tickets'];
    const ways = [[['jobs', 'field-invoices'], () => linesOf(bill(J33, { uid: REP }))], [['field-invoices'], () => otherBills['preview by hand'](spot33, P33, null, REP)], [['field-invoices'], () => otherBills['invoice by hand'](spot33, P33, null, REP)],
      [['split-billing'], () => splitJob(J33, P33, REP)], [['blend-tickets'], () => ticketOf(J33, P33, REP)]];
    const run = (off) => ways.map(([own, way]) => { pages(off(own)); return way(); });
    const answers = { off: run((own) => own), on: run((own) => all.filter((x) => !own.includes(x))) }; pages([]); return answers; };
  const LEVELS = 'Home 3000, North 2400'; const ON = [OWN, LEVELS, LEVELS, LEVELS, LEVELS].join(' | ');
  // A split saved on this version, a job whose try is sent again, and an older job (no acres on its spray record) with a field of 0 acres that
  // would bill North at a level below cost.
  const again32 = HALVES([line(P32, 3000)])('ordinary'); seedSql(`UPDATE public.jobs SET job_date = '${ago(15)}' WHERE id = '${again32.id}';`);
  quote(NORTH, again32.spots[1], P32, 22.5, { written: 12 });
  const was32 = JSON.parse(ok(attempt(ADMIN, `${asUser(splitCall(again32, P32, ADMIN))} v := r::text;`, { commit: true })));
  const P36 = product({ cost: 25 }); const J36 = HALVES([line(P36, 3000)])('ordinary');
  seedSql(`UPDATE public.application_records SET sprayed_revision = NULL WHERE source_type = 'job' AND source_id = '${J36.id}'; UPDATE public.job_fields SET acres_to_treat = 0 WHERE field_id = '${J36.spots[1]}';`);
  same('before, case 36: a field of 0 acres bills nobody', linesOf(bill(J36)), 'Home 10 x 3000 = 30000');
  // Quotes whose price the save refuses: changed since it was sent, in another unit, for one of the farm's two fields only. One below cost has its own refusal.
  const hidden34 = [['a price changed since it was sent', { sent: { price: 24 } }], ['quoted in another unit', { unit: 'Qt' }]].map(([name, more]) => { const [p, spot] = [product(), sharedField()]; quote(NORTH, spot, p, 22.5, more); return [name, spot, p]; });
  { const [p, spot] = [product(), sharedField()]; quote(NORTH, spot, p, 22.5); hidden34.push(['quoted for one of two fields', [spot, sharedField()], p]); }
  // Case 37. North has two Firm quotes at two prices, Home has none.
  const two37 = [sharedField(), product()]; quote(NORTH, two37[0], two37[1], 22.5); quote(NORTH, two37[0], two37[1], 23);
  const says37 = (way) => otherBills[way](...two37).replace(/Mix \d+ \S+/, 'Mix');
  for (const way of ['preview by hand', 'invoice by hand', 'split bill']) { assert.match(says37(way), /Type the agreed price on that line, then save again/); checks += 1; say(`PASS before, case 37 ${way}: says to type a price, which is for every farm on the invoice`); }
  // Case 39. North's price, and the one of Home's quote a ticket's job was made from, changed since they were sent. Case 40. North is quoted, Home has no price.
  const late39 = [sharedField(), product()]; quote(NORTH, late39[0], late39[1], 22.5, { sent: { price: 24 } });
  const own39 = [sharedField(), product()]; const from39 = quote(HOME, own39[0], own39[1], 22.5, { sent: { price: 24 } });
  const none40 = [sharedField(), product({ from: [null, null, null] })]; quote(NORTH, none40[0], none40[1], 22.5);
  const plain = (text) => text.replace(/Mix \d+ \S+/, 'Mix').replaceAll(` Farm ${TAG}`, '');
  const says39 = { 'invoice by hand': () => otherBills['invoice by hand'](...late39), 'split bill': () => otherBills['split bill'](...late39), 'blend ticket': () => otherBills['blend ticket'](...own39, from39) };
  for (const [way, run] of Object.entries(says39)) { assert.match(run(), /or rewind it to V1/); checks += 1; say(`PASS before, case 39 ${way}: says to rewind the quote, which takes Firm off it`); }
  assert.match(otherBills['split bill'](...none40), /or enter a manual override/); checks += 1; say('PASS before, case 40: says to enter an override, which is for every farm');
  // Case 41. Sent with per quart printed beside the price, and saved as per gallon since without sending it again.
  const sent41 = [sharedField(), product()]; quote(NORTH, sent41[0], sent41[1], 22.5, { sent: { label: 'Qt' } });
  same('before, case 41 invoice by hand: a price sent per quart is billed per gallon', otherBills['invoice by hand'](...sent41), 'Home 3000, North 2250');
  const low34 = [sharedField(), product({ cost: 24 })]; quote(NORTH, low34[0], low34[1], 22.5);
  same('before, case 34 preview by hand: below cost, a price the save refuses', otherBills['preview by hand'](...low34), 'Home 3000, North 2250');
  same('before, case 34 invoice by hand: below cost', otherBills['invoice by hand'](...low34).split(':')[0], 'BELOW_COST_CONTEXT_REQUIRED');
  same('before, case 34 split bill: below cost, no farm named', otherBills['split bill'](...low34).split(':')[0], 'BELOW_COST_CONTEXT_REQUIRED');
  same('before, case 32 split bill: the planned day, so the quote is missed', splitJob(J32, P32), 'Home 3000, North 2400');
  same('before, case 32 blend ticket: the same', ticketOf(J32, P32).split(', ')[1], 'North 2400');
  same('before, case 33: a switched-off page stops none of the five', pageOff().off.join(' | '), ['Home 6 x 3000 = 18000, North 4 x 3000 = 12000', LEVELS, LEVELS, LEVELS, LEVELS].join(' | '));
  for (const [name, spot, p] of hidden34) { same(`before, case 34 preview by hand: ${name}, a price the save refuses`, otherBills['preview by hand'](spot, p), 'Home 3000, North 2250'); same(`before, case 34 invoice by hand: ${name}`, otherBills['invoice by hand'](spot, p).split(':')[0], 'QUOTE_RESEND_REQUIRED'); }

  // ── The file ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  same('apply', apply(), 'applied');
  const newFunctions = functions();
  assert.match(apply(), /already applied/); checks += 1;

  // Case 1. Two payers, each at their own level.
  each(case1, (J, kind) => same(`1 ${kind}: each at their own level`, linesOf(bill(J)), OWN));
  const p1 = preview(case1.tank);
  same('1 preview: each payer\'s own price, and the job line is their sum', `${shown(p1)} | ${p1.lines[0].unit_price_cents} ${p1.lines[0].amount_cents} one price ${p1.lines[0].one_price} | ${p1.total_cents} ${asks(p1)}`,
    `${OWN} | null 27600 one price false | 27600 ready`);

  // Case 2. Three equal payers, two on level 1; 10 gal at 12.34 is 12340 cents and at 10.01 is 10010 cents. Tank: the other farms round
  // down (4113 at 12340 / 3; 3336 at 10010 / 3) and Home takes the rest of its own total: 12340 - 4113 - 4113 = 4114.
  const third = (order) => (kind) => job(kind, { fields: order.map((farm) => ({ acres: 10, pays: { [farm]: 100 } })), lines: [line(A, 1234)] });
  const case2 = both(third([HOME, EAST, NORTH]));
  same('2 tank', linesOf(bill(case2.tank)), 'Home 3.3334 x 1234 = 4114, East 3.3333 x 1234 = 4113, North 3.3333 x 1001 = 3336');
  // Ordinary: the odd cent goes to the first owner by id. 12340 = 4114 + 4113 + 4113; 10010 = 3337 + 3337 + 3336.
  same('2 ordinary', linesOf(bill(case2.ordinary)), 'Home 3.3334 x 1234 = 4114, East 3.3333 x 1234 = 4113, North 3.3333 x 1001 = 3336');
  same('2 ordinary, the level 3 farm first', linesOf(bill(third([HOME, EAST, WEST])('ordinary'))), 'West 3.3334 x 1001 = 3337, Home 3.3333 x 1234 = 4113, East 3.3333 x 1234 = 4113');
  // The two at level 1 pay what they pay when all three are at level 1: Home 4114, East 4113.
  seedSql(`UPDATE public.customers SET assigned_tier = 1 WHERE id = '${NORTH}';`);
  each(case2, (J, kind) => same(`2 ${kind}, all at level 1: the same cents for Home and East`, linesOf(bill(J)), 'Home 3.3334 x 1234 = 4114, East 3.3333 x 1234 = 4113, North 3.3333 x 1234 = 4113'));
  seedSql(`UPDATE public.customers SET assigned_tier = 3 WHERE id = '${NORTH}';`);

  // Case 3. Nothing moves on a job at one price.
  for (const [name, rows] of Object.entries(bills())) { assert.equal(rows, wasBills[name], name); checks += 1; say(`PASS 3 ${name}: every invoice row as before`); }
  assert.equal(answers(), wasAnswers); checks += 1; say('PASS 3 previews: as before');

  // Case 4. The price on the job screen sets no bill: another one, none, one per quart, or two for one product.
  each(both(HALVES([line(product(), 2555)])), (J, kind) => same(`4 ${kind}: another price on the job`, linesOf(bill(J)), OWN));
  each(both(HALVES([line(product(), null)])), (J, kind) => same(`4 ${kind}: no price on the job`, linesOf(bill(J)), OWN));
  same('4 ordinary: 40 quarts, at another price a quart', linesOf(bill(HALVES([{ product: product(), qty: 40, price: 333, unit: 'qt' }])('ordinary'))), OWN);
  // On the Billing tab a price is chosen, and is for everyone: typed, or the job's or the list's price clicked.
  const typed = HALVES([line(product(), 3000)])('tank'); setPrice(typed, 2555);
  same('4 tank: typed on the Billing tab', linesOf(bill(typed)), 'Home 6 x 2555 = 15330, North 4 x 2555 = 10220');
  for (const from of ['job', 'spray_day']) { setPrice(typed, 3000, { from }); same(`4 tank: the ${from} price clicked there`, linesOf(bill(typed)), 'Home 6 x 3000 = 18000, North 4 x 3000 = 12000'); }

  // Case 5. Made 30 days ago at 30.00, list 33.00 / 26.00 from 20 days ago, sprayed 10 days ago, list 40.00 / 35.00 since 5 days ago.
  const DAY = 'Home 6 x 3300 = 19800, North 4 x 2600 = 10400';
  each(both(HALVES([line(P5, 3000)])), (J, kind) => same(`5 ${kind}: the first spray day's list price`, linesOf(bill(J)), DAY));
  each(both(HALVES([line(P5, 4000)], { madeOn: 1 })), (J, kind) => same(`5 ${kind}: also when it is entered after it was sprayed`, linesOf(bill(J)), DAY));
  // P4: two days. Both products go up on the day between. The one in the recipe keeps the job's first spray day, although it is first put in the second
  // day's tank, and is shared by acres because it is billed as planned (80 and 20 of 100); the one that is not in the recipe has the day it was first sprayed. Quotes are read for the same day: one written between them counts for the second only.
  {
    const up = { history: [[30, [30, 27, 24]], [8, [40, 38, 35]]] }; const [a, b, extra] = [product(), product(up), product(up)];
    const J = job('tank', { fields: [{ acres: 60, pays: { [HOME]: 100 } }, { acres: 40, pays: { [HOME]: 50, [NORTH]: 50 } }], lines: [line(a, 3000), line(b, 3000, 4)],
      tanks: [{ lines: [0], fields: [0], put: [6] }, { lines: [0, 1], fields: [1], put: [4, 4], sprayed: 6, extra: [{ product: extra, qty: 4 }] }] });
    call(ADMIN, `public.decide_field_job_product('${J.id}'::uuid, '${extra}'::uuid, 'actual', ${q(scalar(`SELECT u.state FROM public._field_job_usage_lines('${J.id}') u WHERE u.product_id = '${extra}';`))}, NULL, 'as used', 'fp-u-${J.id}')`);
    const days = () => { const got = bill(J); return [b, extra].map((x) => linesOf(got, x)).join(' | '); };
    same('5 tank: a recipe product first sprayed on the second day, and one that is not in the recipe', days(), 'Home 3.2 x 3000 = 9600, North 0.8 x 2400 = 1920 | Home 2 x 4000 = 8000, North 2 x 3500 = 7000');
    quote(NORTH, null, b, 22.5, { written: 7 }); quote(NORTH, null, extra, 33, { written: 7 });
    same('5 tank: and their quotes are read for the same day', days(), 'Home 3.2 x 3000 = 9600, North 0.8 x 2400 = 1920 | Home 2 x 4000 = 8000, North 2 x 3300 = 6600');
  }
  // P4: a blank level 3 price is level 1's. Case 19: no list price at all on the spray day.
  each(both(HALVES([line(product({ from: [30, 27, null] }), 3000)])), (J, kind) => same(`5 ${kind}: a blank level 3 price is level 1's`, linesOf(bill(J)), 'Home 6 x 3000 = 18000, North 4 x 3000 = 12000'));
  {
    const p = product({ history: [[15, [null, null, null]]] }); const J = both(HALVES([line(p, 3000)])); const mix = scalar(`SELECT product_name FROM public.products WHERE id = '${p}';`);
    same('19 ordinary: refused, by farm and product', bill(J.ordinary), `JOB_FARM_PRICE_NEEDED: No price to bill: ${mix} for Home Farm ${TAG} (no Firm quote, and no list price in whole cents), ${mix} for North Farm ${TAG} (no Firm quote, and no list price in whole cents). Nothing was invoiced; correct the Firm quote or send it again, then create the invoice again. Where there is no quote and no list price, ask an admin.`);
    same('19 tank: asked', asks(preview(J.tank)), 'ZERO_PRICE');
    setPrice(J.tank, 2000); same('19 tank: the office types it', linesOf(bill(J.tank)), 'Home 6 x 2000 = 12000, North 4 x 2000 = 8000');
    // Only North has a quote: Home's price is still missing.
    each(J, (K) => quote(NORTH, K.spots[1], p, 22.5));
    {
      const K = HALVES([line(p, 3000)])('tank'); const use1 = (sql) => scalar(`SELECT ${sql} FROM public._field_job_usage_lines('${K.id}') u WHERE u.product_id = '${p}';`);
      same('19 tank: nobody has a price', `${asks(preview(K))} ${use1('u.has_price')}`, 'ZERO_PRICE f');
      const id = quote(NORTH, K.spots[1], p, 22.5);
      same('19 tank: one farm quoted, the other named; not "is it free?"', `${asks(preview(K))} ${use1('u.has_price')}`, 'PRICE_PICK_NEEDED payer_no_price Home t');
      assert.match(attempt(ADMIN, asUser(`r := public.confirm_field_job_zero_price('${K.id}'::uuid, '${p}'::uuid, ${q(use1('u.state'))}, 'free for one', 'fp-z-${K.id}');`)), /FIELD_USAGE_PRICE_NOT_ZERO/); checks += 1; say('PASS 19 tank: and it cannot be given to everyone from Usage');
      seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${id}';`);
    }
    same('19 ordinary: one farm quoted, the other named', bill(J.ordinary).split(': ')[2].split('.')[0], `${mix} for Home Farm ${TAG} (no Firm quote, and no list price in whole cents)`);
  }
  // No price in the list or its history: a Firm quote is enough.
  { const p = product({ from: [null, null, null] }); quote(HOME, null, p, 28); quote(NORTH, null, p, 22.5); each(both(HALVES([line(p, null)])), (J, kind) => same(`6 ${kind}: quoted, and never on the price list`, linesOf(bill(J)), 'Home 6 x 2800 = 16800, North 4 x 2250 = 9000')); }
  // A product marked as given at $0 is $0, whatever the job says.
  {
    const free = product({ from: [0, 0, 0], cost: 0, noCost: true });
    each(both(HALVES([line(P1, 3000), line(free, null)])), (J, kind) => { const got = bill(J); same(`5 ${kind}: beside a product always given at $0`, `${linesOf(got, P1)} | ${linesOf(got, free)}`, `${OWN} | Home 6 x 0 = 0, North 4 x 0 = 0`); });
  }

  // Case 6. North's own quote for 22.50. Then every kind of quote: what the hand-made invoice's reader says, and what the job does.
  each(case6, (J, kind) => same(`6 ${kind}: North's own quote`, linesOf(bill(J)), 'Home 6 x 3000 = 18000, North 4 x 2250 = 9000'));
  const QUOTED = 'Home 6 x 3000 = 18000, North 4 x 2250 = 9000';
  const asked = (J, kind, p) => (kind === 'tank' ? `${asks(preview(J))} | FIELD_BILLING_NOT_READY` : `JOB_FARM_PRICE_NEEDED: No price to bill: ${scalar(`SELECT product_name FROM public.products WHERE id = '${p}';`)} for North Farm ${TAG} (its Firm quotes do not give one price)`);
  /** What a field invoice made by hand would charge this farm for this product on these fields. */
  const byHand = (farm, spots, p, days = 10) => { const raw = attempt(ADMIN, `n := public._field_app_sent_quote_price_cents('${p}', ARRAY['${spots.join("','")}']::uuid[], ARRAY['${farm}']::uuid[], '${ago(days)}'); v := COALESCE(n::text, 'no quote');`); return raw.startsWith('ok|') ? raw.slice(3) : 'refuses'; };
  const quotesOff = [];
  const states = [
    ['20: Maybe', (_, p) => quote(NORTH, null, p, 22.5, { level: 'maybe' }), OWN],
    ['20: Just quoting', (_, p) => quote(NORTH, null, p, 22.5, { level: null }), OWN],
    ['20: Maybe, for this field', (s, p) => quote(NORTH, s, p, 22.5, { level: 'maybe' }), OWN],
    ['20: Maybe and Just quoting at two prices', (s, p) => { quote(NORTH, null, p, 22.5, { level: 'maybe' }); quote(NORTH, s, p, 23, { level: null }); }, OWN],
    ['20: Firm, and Maybe at another price', (_, p) => { quote(NORTH, null, p, 22.5); quote(NORTH, null, p, 23, { level: 'maybe' }); }, QUOTED],
    ['20: Firm, and Just quoting at another price on the same quote', (_, p) => quote(NORTH, null, p, 22.5, { also: { level: null, price: 23 } }), QUOTED],
    ['20: Maybe, whose price changed since it was sent', (_, p) => quote(NORTH, null, p, 22.5, { level: 'maybe', sent: { price: 25 } }), OWN],
    ['20: Maybe, per pound', (_, p) => quote(NORTH, null, p, 22.5, { level: 'maybe', unit: 'Lb' }), OWN],
    ['20: Maybe, that cannot be read', (_, p) => quote(NORTH, null, p, 22.5, { level: 'maybe', sent: { raw: { quote: { customer_id: NORTH }, sections: 'x' } } }), OWN],
    ['20: Maybe, whose line was taken off since', (_, p) => quote(NORTH, null, p, 22.5, { level: 'maybe', gone: 'line' }), OWN],
    ['20: Maybe, taken off since', (_, p) => quote(NORTH, null, p, 22.5, { level: 'maybe', gone: 'section' }), OWN],
    ['Firm, whose line was taken off since it was sent', (_, p) => quote(NORTH, null, p, 22.5, { gone: 'line' }), 'asks'],
    ['Firm, taken off since it was sent', (_, p) => quote(NORTH, null, p, 22.5, { gone: 'section' }), 'asks'],
    ['Firm, taken off since, on a quote that had expired', (_, p) => quote(NORTH, null, p, 22.5, { gone: 'section', expires: 11 }), OWN],
    ['21: Firm in a draft', (s, p) => quote(NORTH, s, p, 22.5, { status: 'draft' }), OWN],
    ['a declined one', (s, p) => quote(NORTH, s, p, 22.5, { status: 'declined' }), OWN],
    ['22: Firm before the expiry date, sprayed after it', (s, p) => quote(NORTH, s, p, 22.5, { expires: 11 }), QUOTED],
    ['22: Firm on the expiry date itself', (s, p) => quote(NORTH, s, p, 22.5, { expires: 11, firmed: 11, status: 'expired' }), QUOTED],
    ['22: Firm from before levels were logged', (s, p) => quote(NORTH, s, p, 22.5, { expires: 11, firmed: null }), QUOTED],
    ['22: Firm only since the day after it', (s, p) => quote(NORTH, s, p, 22.5, { expires: 11, firmed: 10 }), OWN],
    ['22: Firm only since the spray day, not expired by it', (s, p) => quote(NORTH, s, p, 22.5, { expires: 10, firmed: 5 }), QUOTED],
    ['22: Firm by the expiry date, Maybe since and Firm again', (s, p) => { const id = quote(NORTH, s, p, 22.5, { expires: 20 }); setLevel(id, 'maybe', 15); setLevel(id, 'firm', 12); }, QUOTED],
    ['22: Maybe by the expiry date, then Firm, Maybe and Firm', (s, p) => { const id = quote(NORTH, s, p, 22.5, { expires: 20, level: 'maybe' }); setLevel(id, 'firm', 15); setLevel(id, 'maybe', 13); setLevel(id, 'firm', 12); }, OWN],
    ['22: Maybe before the expiry date', (s, p) => quote(NORTH, s, p, 22.5, { expires: 11, level: 'maybe' }), OWN],
    ['one that expired since', (s, p) => quote(NORTH, s, p, 22.5, { expires: 10, status: 'expired' }), QUOTED],
    ['one written after the spray day', (s, p) => quote(NORTH, s, p, 22.5, { written: 9 }), OWN],
    ['another farm\'s', (s, p) => quote(SOUTH, s, p, 22.5), OWN],
    ['18: one for a field that is not on the job', (_, p) => quote(NORTH, randomUUID(), p, 22.5), OWN],
    ['16: another farm\'s that names no field', (_, p) => { quote(SOUTH, null, p, 22.5); quote(EAST, null, p, 21); }, OWN],
    ['15: one that names no field', (_, p) => quote(NORTH, null, p, 22.5), QUOTED],
    ['17: one that names no field and one for this field, at two prices', (s, p) => { quote(NORTH, null, p, 22.5); quote(NORTH, s, p, 23); }, 'asks'],
    ['the same at one price', (s, p) => { quote(NORTH, null, p, 22.5); quote(NORTH, s, p, 22.5); }, QUOTED],
    ['18: one that names no field and one for a field not on the job', (_, p) => { quote(NORTH, null, p, 22.5); quote(NORTH, randomUUID(), p, 23); }, QUOTED],
    ['one for no field, moved to another field since', (_, p) => quote(NORTH, randomUUID(), p, 22.5, { sent: { spot: null } }), 'asks'],
    ['one for this field, moved to no field since', (s, p) => quote(NORTH, null, p, 22.5, { sent: { spot: s } }), 'asks'],
    ['21: Firm in a draft that names no field', (_, p) => quote(NORTH, null, p, 22.5, { status: 'draft' }), OWN],
    ['one for no field, per pound', (_, p) => quote(NORTH, null, p, 22.5, { unit: 'Lb' }), 'asks'],
    ['two at one price', (s, p) => { quote(NORTH, s, p, 22.5); quote(NORTH, s, p, 22.5); }, QUOTED],
    ['two at two prices', (s, p) => { quote(NORTH, s, p, 22.5); quote(NORTH, s, p, 23); }, 'asks'],
    ['one per pound', (s, p) => quote(NORTH, s, p, 22.5, { unit: 'Lb' }), 'asks'],
    ['one per gallon with "per quart" printed beside the price', (s, p) => quote(NORTH, s, p, 22.5, { label: 'Qt' }), 'asks'],
    ['41: one sent with "per quart" printed beside the price, since saved as per gallon', (s, p) => quote(NORTH, s, p, 22.5, { sent: { label: 'Qt' } }), 'asks'],
    ['41: one sent with "gal" printed beside it', (s, p) => quote(NORTH, s, p, 22.5, { sent: { label: 'gal' } }), QUOTED],
    ['one per gallon with "per gallon" printed beside it', (s, p) => quote(NORTH, s, p, 22.5, { label: 'gal' }), QUOTED],
    ['one taken off after it was sent, its section renamed', (s, p) => { const id = quote(NORTH, s, p, 22.5); seedSql(`UPDATE public.quote_sections SET section_name = 'S again' WHERE quote_id = '${id}'; DELETE FROM public.quote_items WHERE quote_id = '${id}';`); }, 'asks'],
    ['the same, renamed before it was sent and again after', (s, p) => { const id = quote(NORTH, s, p, 22.5); seedSql(`UPDATE public.quote_section_confidence_changes SET section_name = 'R' WHERE quote_id = '${id}'; UPDATE public.quote_sections SET section_name = 'S again' WHERE quote_id = '${id}'; DELETE FROM public.quote_items WHERE quote_id = '${id}';`); }, 'asks'],
    ['the same, and then the renamed section was taken off', (s, p) => { const id = quote(NORTH, s, p, 22.5, { gone: 'section' }); seedSql(`UPDATE public.quote_section_confidence_changes SET section_name = 'S again' WHERE quote_id = '${id}' AND to_level IS NULL;`); }, 'asks'],
    ['the same line, with a Maybe section now under the old name', (s, p) => { const id = quote(NORTH, s, p, 22.5, { also: { level: 'maybe', price: 23 } }); seedSql(`UPDATE public.quote_sections SET section_name = CASE section_name WHEN 'S' THEN 'S again' ELSE 'S' END WHERE quote_id = '${id}'; DELETE FROM public.quote_items i USING public.quote_sections x WHERE x.id = i.section_id AND x.quote_id = '${id}' AND x.section_name = 'S again';`); }, 'asks'],
    ['the same line, the names of the two sections swapped', (s, p) => { const id = quote(NORTH, s, p, 22.5, { also: { level: 'maybe', price: 23 } }); seedSql(`DELETE FROM public.quote_items i USING public.quote_sections x WHERE x.id = i.section_id AND x.quote_id = '${id}' AND x.section_name = 'S'; UPDATE public.quote_sections SET section_name = CASE section_name WHEN 'S' THEN 'T' ELSE 'S' END WHERE quote_id = '${id}';`); }, 'asks'],
    ['Maybe, its line taken off a quote that also has a Firm section', (s, p) => { const id = quote(NORTH, s, p, 22.5, { also: { level: 'maybe', price: 23 } }); seedSql(`DELETE FROM public.quote_items i USING public.quote_sections x WHERE x.id = i.section_id AND x.quote_id = '${id}' AND x.section_name = 'T';`); }, 'asks'],
    ['Maybe, renamed and then taken off', (s, p) => { const id = quote(NORTH, s, p, 22.5, { level: 'maybe', gone: 'section' }); seedSql(`UPDATE public.quote_section_confidence_changes SET section_name = 'S again' WHERE quote_id = '${id}' AND to_level IS NULL;`); }, OWN],
    ['Maybe, its section renamed and its line taken off', (s, p) => { const id = quote(NORTH, s, p, 22.5, { level: 'maybe' }); seedSql(`UPDATE public.quote_sections SET section_name = 'S again' WHERE quote_id = '${id}'; DELETE FROM public.quote_items WHERE quote_id = '${id}';`); }, OWN],
    ['P3: one sent at 25.00 and lowered on the quote since, as save_quote records it', (s, p) => changedQuote(NORTH, s, p, 25, 22.5), QUOTED],
    ['P3: one sent at 20.00 and raised since, with the grower\'s agreement recorded', (s, p) => changedQuote(NORTH, s, p, 20, 22.5), QUOTED],
    ['one sent per quart', (s, p) => quote(NORTH, s, p, 22.5, { sent: { unit: 'Qt' } }), 'asks'],
    ['one whose price changed since it was sent', (s, p) => quote(NORTH, s, p, 22.5, { sent: { price: 25 } }), 'asks'],
    ['one sent for another field', (s, p) => quote(NORTH, s, p, 22.5, { sent: { spot: randomUUID() } }), 'asks'],
    ['one whose line moved to another field', (s, p) => quote(NORTH, randomUUID(), p, 22.5, { sent: { spot: s } }), 'asks'],
    ['another product\'s, sent before lines had an id', (s, p) => { const other = product(); quote(NORTH, s, other, 9, { sent: { raw: { quote: { customer_id: NORTH }, sections: [{ section_name: 'S', field_id: s, items: [{ product_id: other, price_per_unit: 9, unit_size: 'Gal' }] }] } } }); quotesOff.push(other); void p; }, OWN],
    ['this product\'s, sent before lines had an id', (s, p) => quote(NORTH, s, p, 22.5, { sent: { raw: { quote: { customer_id: NORTH }, sections: [{ section_name: 'S', field_id: s, items: [{ product_id: p, price_per_unit: 22.5, unit_size: 'Gal' }] }] } } }), 'asks'],
    ['one that cannot be read', (s, p) => quote(NORTH, s, p, 22.5, { sent: { raw: { quote: { customer_id: NORTH }, sections: 'x' } } }), 'asks'],
  ];
  const unclear = {};
  for (const [name, write, want, handSays] of states) {
    const p = product(); const jobs = both(HALVES([line(p, 3000)]));
    each(jobs, (J, kind) => {
      write(J.spots[1], p);
      const hand = byHand(NORTH, [J.spots[1]], p); assert.equal(hand, handSays ?? (want === 'asks' ? 'refuses' : want === QUOTED ? '2250' : 'no quote'), `${name}: by hand`);
      const got = linesOf(bill(J));
      if (want === 'asks') {
        assert.ok(got.startsWith(kind === 'tank' ? 'FIELD_BILLING_NOT_READY' : asked(J, kind, p)), got);
        if (kind === 'tank') assert.equal(asks(preview(J)), 'PRICE_PICK_NEEDED payer_quotes North', name);
        checks += 1; say(`PASS 6 ${kind}: ${name} is asked about, by farm and product`);
      } else same(`6 ${kind}: ${name}`, got, want);
    });
    unclear[name] = { jobs, p };
    // This farm's unreadable quote would be in the way of every later job of theirs.
    seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE customer_id = '${NORTH}' AND id <> ALL ('{${quotes6.join(',')}}'::uuid[]) AND ${name === 'two at two prices' ? 'false' : 'true'} AND id IN (SELECT quote_id FROM public.quote_items WHERE product_id = ANY ('{${[p, ...quotesOff].join(',')}}'::uuid[]));`);
  }
  // P8: the office settles it on the Billing tab, by clicking one of that farm's quotes or typing; an ordinary job waits for the quote.
  const { jobs: two, p: twoP } = unclear['two at two prices'];
  const at23 = scalar(`SELECT q.id FROM public.quotes q JOIN public.quote_items i ON i.quote_id = q.id WHERE i.product_id = '${twoP}' AND i.price_per_unit = 23 AND i.section_id IN (SELECT id FROM public.quote_sections WHERE field_id = '${two.tank.spots[1]}');`);
  setPrice(two.tank, 2300, { from: at23 });
  same('8 tank: the office clicks one of the two quotes', linesOf(bill(two.tank)), 'Home 6 x 2300 = 13800, North 4 x 2300 = 9200');
  setPrice(two.tank, 2275);
  same('8 tank: or types the price', linesOf(bill(two.tank)), 'Home 6 x 2275 = 13650, North 4 x 2275 = 9100');
  seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id IN (SELECT quote_id FROM public.quote_items WHERE product_id = '${twoP}' AND price_per_unit = 23);`);
  same('8 ordinary: with one quote left', linesOf(bill(two.ordinary)), QUOTED);
  // A farm quoted on one of its two fields is asked about, as a hand-made invoice over both fields is.
  {
    const p = product(); const jobs = both((kind) => job(kind, { fields: [{ acres: 60, pays: { [NORTH]: 100 } }, { acres: 40, pays: { [HOME]: 50, [NORTH]: 50 } }], lines: [line(p, 3000)] }));
    each(jobs, (J, kind) => { quote(NORTH, J.spots[0], p, 22.5); assert.equal(byHand(NORTH, J.spots, p), 'refuses'); assert.match(linesOf(bill(J)), kind === 'tank' ? /NOT_READY.*PRICE_PICK_NEEDED/ : /^JOB_FARM_PRICE_NEEDED/);
      quote(NORTH, J.spots[1], p, 22.5); same(`6 ${kind}: quoted on one of two fields asks; on both it is the price`, linesOf(bill(J)), 'Home 2 x 3000 = 6000, North 8 x 2250 = 18000'); });
  }
  // The job customer's own quote is their price, without a question, and nobody else's.
  {
    const p = product(); const jobs = both(HALVES([line(p, 3000)])); quote(HOME, null, p, 28);
    each(jobs, (J, kind) => same(`6 ${kind}: the job customer's own quote`, linesOf(bill(J)), 'Home 6 x 2800 = 16800, North 4 x 2400 = 9600'));
    same('6 preview: ready, nothing asked', asks(preview(jobs.tank)), 'ready');
    // Everybody at one quoted price: the line has it, and says it is a quote's.
    quote(NORTH, null, p, 28); const [l] = preview(jobs.tank).lines; same('6 preview: one price from quotes', `${l.unit_price_cents} ${l.price_source} ${l.one_price}`, '2800 quote true');
  }
  // P11: a quote that sets no price is not asked about either, the job customer's own included.
  {
    const p = product(); const jobs = both(HALVES([line(p, 3000)]));
    quote(HOME, null, p, 29, { status: 'draft' }); quote(HOME, null, p, 28, { level: 'maybe' }); quote(HOME, null, p, 27, { level: null });
    same('P11: a draft, Maybe and Just quoting at other prices', asks(preview(jobs.tank)), 'ready');
    each(jobs, (J, kind) => same(`P11 ${kind}: each still at their own level`, linesOf(bill(J)), OWN));
  }
  // Case 15. One quote that names no field, on every kind of field bill. Preview and save agree, also when they refuse.
  each(case15, (J, kind) => same(`15 ${kind}: a quote that names no field`, linesOf(bill(J)), QUOTED));
  for (const [name, run] of Object.entries(otherBills)) same(`15 ${name}`, run(spot15, P15), 'Home 3000, North 2250');
  same('15 blend ticket: a job made from a quote that names no field', otherBills['blend ticket'](spot15b, P15b, quote15b), 'Home 2800, North 2400');
  // A ticket whose job was made from a Firm section bills that section's price, the booked one, also beside another Firm section of the same quote, before its expiry date and after it.
  {
    const [p, spot] = [product(), sharedField()]; const own = quote(HOME, null, p, 28, { also: { level: 'firm', price: 26 } });
    same('15 blend ticket: the section its job was made from, beside another one', otherBills['blend ticket'](spot, p, own), 'Home 2800, North 2400');
    seedSql(`UPDATE public.quotes SET expires_at = '${ago(5)}' WHERE id = '${own}';`);
    same('15 blend ticket: the same after the expiry date', otherBills['blend ticket'](spot, p, own), 'Home 2800, North 2400');
    seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${own}';`);
  }
  // Case 42. The Firm section a ticket's job was made from lists the product at 28.00 and 31.00: staff pick one of the two (Mason, 2026-10-15 and 2027-01-01). It bills the quote's own farm only.
  for (const when of ['before its expiry date', 'after its expiry date']) {
    const [p, spot] = [product(), sharedField()]; const own = quote(HOME, null, p, 28); const other = randomUUID();
    seedSql(`INSERT INTO public.quote_items (id, quote_id, section_id, product_id, price_per_unit, unit_size, price_unit) SELECT '${other}', quote_id, section_id, product_id, 31, 'Gal', 'Gal' FROM public.quote_items WHERE quote_id = '${own}';
      UPDATE public.quote_versions SET snapshot_data = jsonb_insert(snapshot_data, '{sections,0,items,0}', '{"quote_item_id":"${other}","product_id":"${p}","price_per_unit":31,"unit_size":"Gal"}'::jsonb) WHERE quote_id = '${own}';
      ${when.startsWith('after') ? `UPDATE public.quotes SET expires_at = '${ago(5)}' WHERE id = '${own}';` : ''}`);
    same(`42 blend ticket: two prices in its section, ${when}, nothing picked`, otherBills['blend ticket'](spot, p, own).split(':')[0], 'BLEND_TICKET_QUOTE_PRICE_CHOICE_REQUIRED');
    same(`42 blend ticket: 28.00 picked, ${when}`, otherBills['blend ticket'](spot, p, own, 28), 'Home 2800, North 2400');
    same(`42 blend ticket: 31.00 picked, ${when}`, otherBills['blend ticket'](spot, p, own, 31), 'Home 3100, North 2400');
    seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${own}';`);
  }
  // A quote line with two units, 28.00 per gallon and per quart, stops every one of them, and a blend ticket of a job made from that quote.
  {
    const [p, spot] = [product(), sharedField()]; const id = quote(NORTH, null, p, 22.5, { label: 'Qt' });
    for (const name of ['invoice by hand', 'split bill', 'blend ticket']) { assert.match(otherBills[name](spot, p), /^QUOTE_RESEND_REQUIRED: Mix .* two units, per Gal and per Qt/, name); checks += 1; say(`PASS 6 ${name}: two units on the quote line refuse`); }
    same('6 preview by hand: two units refuse, as the save does', otherBills['preview by hand'](spot, p).split(':')[0], 'QUOTE_RESEND_REQUIRED');
    seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${id}';`);
    // Changed since it was sent, without a record of it: the preview shows no price that the save refuses.
    const moved = quote(NORTH, null, p, 22.5, { sent: { price: 24 } });
    for (const name of ['preview by hand', 'invoice by hand']) same(`6 ${name}: a price changed since it was sent`, otherBills[name](spot, p).split(':')[0], 'QUOTE_RESEND_REQUIRED');
    seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${moved}';`);
    // Case 41: only the version the grower was sent still says per quart.
    const sent41 = quote(NORTH, null, p, 22.5, { sent: { label: 'Qt' } });
    for (const name of ['invoice by hand', 'split bill']) { assert.match(otherBills[name](spot, p), /^QUOTE_RESEND_REQUIRED: Mix .* two units, per Gal and per Qt/, name); checks += 1; say(`PASS 41 ${name}: per quart on the quote as sent refuses`); }
    seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${sent41}';`);
    const ticket41 = quote(HOME, null, p, 28, { sent: { label: 'Qt' } });
    assert.match(otherBills['blend ticket'](spot, p, ticket41), /^QUOTE_RESEND_REQUIRED: Mix .* two units, per Gal and per Qt/); checks += 1; say('PASS 41 blend ticket of a job made from it: per quart on the quote as sent refuses');
    seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${ticket41}';`);
    const own = quote(HOME, null, p, 28, { label: 'Qt' });
    assert.match(otherBills['blend ticket'](spot, p, own), /^QUOTE_RESEND_REQUIRED: Mix .* two units, per Gal and per Qt/); checks += 1; say('PASS 6 blend ticket of a job made from it: two units refuse');
    seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${own}';`);
  }
  // Cases 32 to 34, run before the file above, now with it.
  same('32 split bill: a quote written between the planned day and the spray day', splitJob(J32, P32), 'Home 3000, North 2250');
  same('32 Create Invoice of the same job', linesOf(bill(J32)), 'Home 6 x 3000 = 18000, North 4 x 2250 = 9000');
  same('32 blend ticket of the same job, without a date of its own', ticketOf(J32, P32).split(', ')[1], 'North 2250');
  {
    const answers = pageOff(); const off = (page) => `PAGE_ACCESS_DENIED: ${page}`;
    same('33 pages switched off for a rep', answers.off.join(' | '), [off('jobs, field-invoices'), off('field-invoices'), off('field-invoices'), off('split-billing'), off('blend-tickets')].join(' | '));
    same('33 each with its own page on', answers.on.join(' | '), ON);
    for (const page of ['jobs', 'field-invoices']) { pages([page]); same(`33 Create Invoice: only ${page} off`, linesOf(bill(J32, { uid: REP })), 'Home 6 x 3000 = 18000, North 4 x 2250 = 9000'); }
    pages([]);
  }
  for (const [name, spot, p] of hidden34) for (const way of ['preview by hand', 'invoice by hand']) same(`34 ${way}: ${name}`, otherBills[way](spot, p).split(':')[0], 'QUOTE_RESEND_REQUIRED');
  same('34 preview by hand: below cost', otherBills['preview by hand'](...low34).replace(/Mix \d+ \S+/, 'Mix'), `QUOTE_RESEND_REQUIRED: the quote price of Mix for North Farm ${TAG} is below cost, so this invoice can't be saved at it. Correct the quote, or the product's cost if that is wrong.`);
  same('34 invoice by hand: below cost', otherBills['invoice by hand'](...low34).split(':')[0], 'BELOW_COST_CONTEXT_REQUIRED');
  same('34 split bill: below cost, the farm named', plain(otherBills['split bill'](...low34)), "SPLIT_CHEMICAL_BELOW_COST: The price of Mix for North is below cost. Correct the farm's quote or price level, or the product's cost if that is wrong, then save again.");
  assert.match(otherBills['invoice by hand'](...sent41), /^QUOTE_RESEND_REQUIRED: Mix .* two units, per Gal and per Qt/); checks += 1; say('PASS 41 invoice by hand: the same quote is refused now');
  same('32 split bill saved on the version before, saved again', splitJob(again32, P32, ADMIN, was32.billing_set_id), 'Home 3000, North 2250');
  same('36 ordinary: a field of 0 acres bills nobody, and its farm is asked for no price', linesOf(bill(J36)), 'Home 10 x 3000 = 30000');
  for (const [way, fix] of [['preview by hand', "Fix the quotes for North, then try again. If they can't be changed any more, ask an admin."], ['invoice by hand', "Fix or resend the quote for North, then save again. If it can't be changed any more, ask an admin."],
    ['split bill', "Fix or resend the quote for North, then save again. If it can't be changed any more, ask an admin."], ['blend ticket', "Fix or resend the quote for North, then create this invoice again. If it can't be changed any more, ask an admin."]]) {
    same(`37 ${way}: two Firm prices, whose quote to fix`, says37(way).replace(`North Farm ${TAG}`, 'North'), `FIELD_APP_QUOTE_PRICE_CONFLICT: Mix is quoted at more than one price for these fields. ${fix}`); }
  for (const [way, farm, then] of [['invoice by hand', 'North', 'save'], ['split bill', 'North', 'save'], ['blend ticket', 'Home', 'create this invoice']]) {
    same(`39 ${way}: a price changed since it was sent, whose quote to fix`, plain(says39[way]()), `QUOTE_RESEND_REQUIRED: Mix has a price or line the customer was not sent in V1. Fix or resend the quote for ${farm}, then ${then} again. If it can't be changed any more, ask an admin.`); }
  same('40 split bill: a farm without a price is named', plain(otherBills['split bill'](...none40)), "SPLIT_CHEMICAL_PRICE_UNRESOLVED: Mix has no price for Home. Correct the quote there, or ask an admin to set the product's list price, then save again.");
  same('37 nothing in the database offers a way around the quote', scalar("SELECT COALESCE(string_agg(proname, ', '), 'none') FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc ~* 'type the (agreed )?price on|or enter a manual override|from the field-application editor';"), 'none');
  // Case 33: a try sent again after the page is switched off answers what it made. Completing a job needs Job Schedule, so its automatic drafts are made.
  { const J = HALVES([line(P33, 3000)])('ordinary'); const key = `fp-again-${randomUUID()}`; const send = () => attempt(REP, `${asUser(`r := to_jsonb(public.transfer_job_to_invoice('${J.id}', '${REP}', '${key}'));`)} v := r::text;`, { commit: true });
    const first = ok(send()); pages(['jobs', 'field-invoices']); same('33 Create Invoice sent again after the page is switched off: the same answer', ok(send()), first);
    same('33 and no second invoice', scalar(`SELECT count(*) FROM public.invoices WHERE job_id = '${J.id}';`), '2');
    const wasOn = scalar("SELECT setting_value FROM public.app_settings WHERE setting_key = 'auto_draft_invoice_on_job_completion';");
    seedSql("INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('auto_draft_invoice_on_job_completion', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';");
    const made33 = (D) => scalar(`SELECT j.status || ', ' || (SELECT count(*) FROM public.invoices i WHERE i.job_id = j.id) || ' drafts, ' || COALESCE((SELECT string_agg(a.event_type, ' ') FROM public.activity_feed a WHERE a.related_entity_id = j.id AND a.event_type LIKE 'auto_draft%'), 'no line') FROM public.jobs j WHERE j.id = '${D.id}';`);
    const complete = () => HALVES([line(P33, 3000)], { by: REP })('ordinary');
    assert.throws(complete, /with Jobs access/); checks += 1; say('PASS 33 a rep with Job Schedule off completes no job');
    pages(['field-invoices', 'split-billing', 'blend-tickets']); const mine = complete(); pages([]);
    seedSql(`UPDATE public.app_settings SET setting_value = '${wasOn || 'false'}' WHERE setting_key = 'auto_draft_invoice_on_job_completion';`);
    same('33 a job completed by a rep with only Job Schedule on', made33(mine), 'invoiced, 2 drafts, no line'); }
  assert.match(otherBills['preview by hand'](hidden34[0][1], hidden34[0][2]), new RegExp(`for North Farm ${TAG} can't be billed`)); checks += 1; say('PASS 34 the preview names the farm');
  // A line that comes to no cents at anybody's price, and whose cost does too, is on no bill, so nobody is asked for a below-cost reason.
  {
    const [p, tiny] = [product(), product({ from: [0.02, 0.02, 0.01], cost: 0.03 })]; const J = HALVES([line(p, 3000), line(tiny, 2, 0.1)])('tank');
    same('7: a line on nobody\'s bill needs no reason', `${preview(J).lines.find((l) => l.product_id === tiny).below_cost} ${linesOf(bill(J))}`, `false ${OWN}`);
  }
  // Cases 20 and 22 there: the same sent quote as Maybe, as Just quoting, Firm by an expiry date 5 days ago, and Firm only after it.
  for (const [name, level, days, expires, want] of [['20: as Maybe', 'maybe', 9, null, 2400], ['20: as Just quoting', null, 8, null, 2400], ['20: as Firm', 'firm', 7, null, 2250],
    ['22: Firm by the expiry date', 'firm', 6, 5, 2250], ['22: Maybe on the expiry date', 'maybe', 5, 5, 2400], ['22: Firm only after it', 'firm', 4, 5, 2400],
    ['22: the same, expired today', 'maybe', 0, 1, 2400], ['22: Firm by yesterday, Maybe and Firm again today', 'firm', 0, 1, 2250]]) {
    setLevel(quote15, level, days); setLevel(quote15b, level, days);
    seedSql(`UPDATE public.quotes SET expires_at = ${expires === null ? 'NULL' : `'${ago(expires)}'`} WHERE id IN ('${quote15}', '${quote15b}');`);
    for (const [bills, run] of Object.entries(otherBills)) same(`${name}, ${bills}`, run(spot15, P15), `Home 3000, North ${want}`);
    same(`${name}, blend ticket of a job made from the quote`, otherBills['blend ticket'](spot15b, P15b, quote15b), `Home ${want === 2250 ? 2800 : 3000}, North 2400`);
  }
  setLevel(quote15, 'firm', 3); seedSql(`UPDATE public.quotes SET expires_at = NULL WHERE id = '${quote15}';`);
  quote(NORTH, spot15, P15, 23);
  for (const [name, run] of Object.entries(otherBills)) { assert.match(run(spot15, P15), /^FIELD_APP_QUOTE_PRICE_CONFLICT/, name); checks += 1; say(`PASS 17 ${name}: two prices refuse`); }

  // Case 25. Tank 1 holds only the first product and is sprayed on Home's fields, tank 2 the second and goes on the rest. 12 and 8 gallons were used, 10 of each planned, and the
  // office bills what was used. So each product is one farm's: the other farm's quotes, or its having no price, are no question and no choice.
  const use = (J, productId, choice = 'actual') => call(ADMIN, `public.decide_field_job_product('${J.id}'::uuid, '${productId}'::uuid, '${choice}', ${q(scalar(`SELECT u.state FROM public._field_job_usage_lines('${J.id}') u WHERE u.product_id = '${productId}';`))}, NULL, 'as used', 'fp-u-${randomUUID()}')`);
  /** The quotes the office can click for a product: farm and cents. */
  const offered41 = () => { const p = product(); const J = HALVES([line(p, 3000)])('tank'); quote(NORTH, J.spots[1], p, 22.5, { sent: { label: 'Qt' } }); quote(NORTH, J.spots[1], p, 23, { sent: { label: 'Gal' } }); return offered(J, p); };
  const offered = (J, p) => preview(J).prices.find((x) => x.product_id === p).options.filter((o) => o.source === 'quote').map((o) => `${(o.customer_name ?? 'no farm').split(' ')[0]} ${o.price_cents}`).sort().join(', ') || 'none';
  {
    const [a, b] = [product(), product()]; quote(NORTH, null, a, 22.5); quote(NORTH, null, a, 23); quote(HOME, null, b, 28); quote(HOME, null, b, 29);
    const J = job('tank', { fields: [{ acres: 60, pays: { [HOME]: 100 } }, { acres: 40, pays: { [NORTH]: 100 } }], lines: [line(a, 3000), line(b, 3000)], tanks: [{ lines: [0], put: [12], fields: [0] }, { lines: [1], put: [8], fields: [1] }] });
    use(J, a); use(J, b);
    same('25: two Firm prices of a farm that got none of it', `${asks(preview(J))} | ${linesOf(bill(J), a)} | ${linesOf(bill(J), b)}`, 'ready | Home 12 x 3000 = 36000 | North 8 x 2400 = 19200');
    same('41: a quote sent per quart is not offered to click; one sent per gallon is', offered41(), 'North 2300, North null');
    same('25: nor are they offered; the job customer\'s are', `${offered(J, a)} | ${offered(J, b)}`, 'none | Home 2800, Home 2900');
  }
  {
    // Home is quoted for its first field only, the one that got it. North has no price for it at all.
    const [a, b] = [product({ from: [null, null, null] }), product()];
    const J = job('tank', { fields: [{ acres: 50, pays: { [HOME]: 100 } }, { acres: 10, pays: { [HOME]: 100 } }, { acres: 40, pays: { [NORTH]: 100 } }], lines: [line(a, 3000), line(b, 3000)], tanks: [{ lines: [0], put: [12], fields: [0] }, { lines: [1], put: [8], fields: [1, 2] }] });
    quote(HOME, J.spots[0], a, 28); use(J, a); use(J, b);
    // The second: 50 acres, 10 of them Home's: 1.6 gallons at 30.00 and 6.4 at 24.00.
    same('25: no price for a farm that got none of it, and a quote for the one field that did', `${asks(preview(J))} | ${linesOf(bill(J), a)} | ${linesOf(bill(J), b)}`, 'ready | Home 12 x 2800 = 33600 | Home 1.6 x 3000 = 4800, North 6.4 x 2400 = 15360');
  }

  // Case 26. The other split's dollars are its own: North's two quotes are this split's question. And none while a line would be missing.
  const otherTotals = (J) => { const [s] = preview(J).splits; return s.payer_totals_other === null ? 'not shown' : s.payer_totals_other.map((x) => `${nameOf[x.customer_id]} ${x.total_cents}`).join(', '); };
  const EITHER = (lines, more = {}) => job('tank', { fields: [{ acres: 100, pays: { [NORTH]: 100 }, jobSplit: { [HOME]: 50, [EAST]: 50 } }], lines, ...more });
  {
    const p = product(); const J = EITHER([line(p, 3000), line(P1, 3000)]); quote(NORTH, null, p, 22.5); quote(NORTH, null, p, 23);
    same('26: this split asks, the other does not', `${asks(preview(J))} | other: ${otherTotals(J)}`, 'PRICE_PICK_NEEDED payer_quotes North | other: Home 30000, East 30000');
    quote(HOME, null, p, 28); quote(HOME, null, p, 29);
    same('26: the other split asks too', otherTotals(J), 'not shown');
    const K = EITHER([line(product(), 3000), line(P1, 3000)], { tanks: [{ lines: [0, 1], put: [12, 10], fields: [0] }] });
    same('26: a quantity is not chosen yet', `${asks(preview(K))} | other: ${otherTotals(K)}`, 'DECISION_NEEDED | other: not shown');
    use(K, K.lines[0].product); same('26: and once it is', `${asks(preview(K))} | other: ${otherTotals(K)}`, 'ready | other: Home 33000, East 33000');
    // North has no price and the two others have a quote. The $0 given for the 12 gallons used does not hold for the 10 planned.
    const z = product({ from: [null, null, null] }); const Z = EITHER([line(z, null), line(P1, 3000)], { tanks: [{ lines: [0, 1], put: [12, 10], fields: [0] }] }); quote(HOME, null, z, 28); quote(EAST, null, z, 28);
    use(Z, z); setPrice(Z, 0); same('26: given at $0', `${asks(preview(Z))} | other: ${otherTotals(Z)}`, 'ready | other: Home 15000, East 15000');
    use(Z, z, 'planned'); same('26: a $0 given for another amount is a question under both splits', `${asks(preview(Z))} | other: ${otherTotals(Z)}`, 'ZERO_PRICE | other: not shown');
    // A price above $0 that no longer holds hides nothing: North's two quotes are this split's question, and the two others have their own price.
    const v = product(); const V = EITHER([line(v, 3000), line(P1, 3000)]); setPrice(V, 2000); quote(NORTH, null, v, 22.5); quote(NORTH, null, v, 23);
    seedSql(`UPDATE public.field_job_billing_choices SET price_day = price_day - 1 WHERE job_id = '${V.id}' AND kind = 'price';`);
    same('26: a typed price that no longer holds does not hide the other split', `${asks(preview(V))} | other: ${otherTotals(V)}`, 'PRICE_PICK_NEEDED payer_quotes North | other: Home 30000, East 30000');
    // P6: a farm that would pay only under the other split: its quotes are not offered.
    const s = product(); const L = job('tank', { fields: [{ acres: 60, pays: { [HOME]: 100 }, jobSplit: { [HOME]: 50, [SOUTH]: 50 } }, { acres: 40, pays: { [NORTH]: 100 } }], lines: [line(s, 3000)] });
    quote(SOUTH, null, s, 21); quote(NORTH, null, s, 22.5, { expires: 11 }); quote(NORTH, null, s, 23, { expires: 11 }); quote(NORTH, null, s, 19, { expires: 11, level: 'maybe' }); quote(NORTH, null, s, 18, { expires: 11, status: 'draft' }); quote(HOME, null, s, 26, { level: 'maybe' });
    const both27 = quote(NORTH, null, s, 21.5, { expires: 11, also: { level: 'firm', price: 17 } }); seedSql(`UPDATE public.quote_sections SET field_id = gen_random_uuid() WHERE quote_id = '${both27}' AND section_name = 'T';`);
    same('27: the choices name their farm, without an expired quote\'s price for another field; after its expiry date only a quote that still sets a price', `${asks(preview(L))} | ${offered(L, s)}`, 'PRICE_PICK_NEEDED payer_quotes North | Home 2600, North 2150, North 2250, North 2300');
    setPrice(L, 2300, { from: scalar(`SELECT q.id FROM public.quotes q JOIN public.quote_items i ON i.quote_id = q.id WHERE i.product_id = '${s}' AND i.price_per_unit = 23;`) });
    same('27: an expired one clicked', linesOf(bill(L)), 'Home 6 x 2300 = 13800, North 4 x 2300 = 9200');
  }

  // Case 23. A Firm price holds until its season ends: the last day of the quote's own season, or its expiry date when that is later.
  // END: days since the last season's last day, September 30, at least one full day of the next season ago. Y: that season.
  const END = Number(scalar(`SELECT d - public.season_end_date(public.compute_season(d - 2) - 1) FROM (SELECT (now() AT TIME ZONE 'America/Chicago')::date AS d) x;`));
  const Y = Number(scalar(`SELECT public.compute_season('${ago(END)}');`)); assert.equal(ago(END), `${Y}-09-30`);
  const NOW = Math.min(10, END - 1);
  const FIRM44 = 'Home 6 x 3000 = 18000, North 4 x 4400 = 17600';
  const old40 = (p, more = {}) => quote(NORTH, null, p, 40, { season: Y, written: END + 60, ...more });
  const mine = (p, more = {}) => quote(NORTH, null, p, 22.5, { season: Y, written: END + 60, ...more });
  for (const [name, sprayed, write, want] of [
    ['the last day of its season', END, (p) => mine(p), QUOTED],
    ['the day after', END - 1, (p) => mine(p), OWN],
    ['this season, with nothing newer', NOW, (p) => mine(p), OWN],
    ['last season\'s at 40.00 and this one\'s at 44.00', NOW, (p) => { old40(p); quote(NORTH, null, p, 44); }, FIRM44],
    ['both of them on the last day of the old one, the new one not written yet', END, (p) => { mine(p); quote(NORTH, null, p, 44, { season: Y + 1, written: END - 1 }); }, QUOTED],
    ['an expiry date in its season, Firm by then, sprayed on the season\'s last day', END, (p) => mine(p, { expires: END + 20 }), QUOTED],
    ['the same, the day after the season', END - 1, (p) => mine(p, { expires: END + 20 }), OWN],
    ['an expiry date chosen after its season, on that date', END - 5, (p) => mine(p, { expires: END - 5 }), QUOTED],
    ['the day after that date', END - 6, (p) => mine(p, { expires: END - 5 }), OWN],
    ['next season\'s, written before that season began', END - 1, (p) => mine(p, { season: Y + 1, written: END + 20 }), QUOTED],
    ['no season on the quote, written in the old one, on its last day', END, (p) => mine(p, { season: null }), QUOTED],
    ['the same, the day after', END - 1, (p) => mine(p, { season: null }), OWN],
    ['no season on the quote, written on the first day of the new one', END - 1, (p) => mine(p, { season: null, written: END - 1 }), QUOTED],
    ['last season\'s, whose price changed since it was sent', NOW, (p) => mine(p, { sent: { price: 25 } }), OWN],
    ['last season\'s, whose line was taken off since', NOW, (p) => mine(p, { gone: 'line' }), OWN],
    ['last season\'s, taken off since', NOW, (p) => mine(p, { gone: 'section' }), OWN],
    ['last season\'s, taken off since, on the last day of its season', END, (p) => mine(p, { gone: 'section' }), 'asks'],
  ]) {
    if (sprayed < 1) { say(`SKIP 23 ${name}: that day is not here yet`); continue; } // Only in the first week of October.
    const p = product(); write(p);
    const hand = byHand(NORTH, [randomUUID()], p, sprayed); same(`23 hand-made invoice reader: ${name}`, hand, { [QUOTED]: '2250', [FIRM44]: '4400', [OWN]: 'no quote', asks: 'refuses' }[want]);
    each(both(HALVES([line(p, 3000)], { sprayed, madeOn: sprayed + 20 })), (J, kind) => {
      const got = linesOf(bill(J));
      if (want !== 'asks') return same(`23 ${kind}: ${name}`, got, want);
      return same(`23 ${kind}: ${name}`, kind === 'tank' ? asks(preview(J)) : got.startsWith(asked(J, kind, p)), kind === 'tank' ? 'PRICE_PICK_NEEDED payer_quotes North' : true);
    });
  }
  // The other field bills, today: last season's Firm quote leaves the level, and stops nothing. The blend ticket also when its job was made from it.
  {
    const [p, spot, p2, spot2] = [product(), sharedField(), product(), sharedField()]; mine(p); const q2 = quote(HOME, null, p2, 28, { season: Y, written: END + 60 });
    for (const [name, run] of Object.entries(otherBills)) same(`23 ${name}: last season's`, run(spot, p), 'Home 3000, North 2400');
    same('23 blend ticket: a job made from last season\'s', otherBills['blend ticket'](spot2, p2, q2), 'Home 3000, North 2400');
    quote(NORTH, null, p, 44); for (const [name, run] of Object.entries(otherBills)) same(`23 ${name}: last season's and this one's`, run(spot, p), 'Home 3000, North 4400');
  }

  // Case 7. One payer who is not the job customer: 10 gal x 24.00.
  each(case7, (J, kind) => same(`7 ${kind}: every field billed to North`, linesOf(bill(J)), 'North 10 x 2400 = 24000'));

  // Case 8. Cost 25.00: North's 24.00 is below it, Home's 30.00 is not.
  const case8 = both(HALVES([line(P8, 3000)])); const mix8 = scalar(`SELECT product_name FROM public.products WHERE id = '${P8}';`);
  for (const [who, uid] of [['admin', ADMIN], ['rep', REP]]) same(`8 ordinary, ${who}: refused, with no override`, bill(case8.ordinary, { uid }),
    `JOB_LINE_BELOW_COST: The price of ${mix8} for North Farm ${TAG} is below cost. Nothing was invoiced; correct the Firm quote, or the product's cost if that is wrong, then create the invoice again.`);
  same('8 ordinary, one payer who is not the job customer: named', bill(job('ordinary', { fields: [{ acres: 100, pays: { [NORTH]: 100 } }], lines: [line(P8, 3000)] })), `JOB_LINE_BELOW_COST: The price of ${mix8} for North Farm ${TAG} is below cost. Nothing was invoiced; correct the Firm quote, or the product's cost if that is wrong, then create the invoice again.`);
  { const p = product({ from: [24, 24, 24], cost: 25 }); const mix = scalar(`SELECT product_name FROM public.products WHERE id = '${p}';`);
    same('8 ordinary, two farms at the same price: both named', bill(HALVES([line(p, 3000)])('ordinary')), `JOB_LINE_BELOW_COST: The price of ${mix} for Home Farm ${TAG} and North Farm ${TAG} is below cost. Nothing was invoiced; correct the Firm quote, or the product's cost if that is wrong, then create the invoice again.`); }
  // What both refusals say to do works, for an admin and a rep: the Firm quote corrected without sending it again, or the product's cost when that was wrong.
  for (const [who, uid] of [['admin', ADMIN], ['rep', REP]]) {
    const ordinary = (p) => HALVES([line(p, 3000)])('ordinary');
    const reprice = (id, from, to) => seedSql(`INSERT INTO public.quote_price_changes (quote_id, quote_item_id, product_id, old_price_cents, new_price_cents, changed_by, sent_version, grower_confirmed_by, grower_confirmed_at)
        SELECT '${id}', i.id, i.product_id, ${from}, ${to}, '${ADMIN}', 1, ${to > from ? `'${ADMIN}', now()` : 'NULL, NULL'} FROM public.quote_items i WHERE i.quote_id = '${id}';
      UPDATE public.quote_items SET price_per_unit = ${to / 100} WHERE quote_id = '${id}';`);
    const refused = (name, J, code) => same(`24 ${who}, ${name}: refused`, bill(J, { uid }).split(':')[0], code);
    const a = product({ cost: 25 }); const low = quote(NORTH, null, a, 22.5); const A = ordinary(a);
    refused('a Firm quote below cost', A, 'JOB_LINE_BELOW_COST'); reprice(low, 2250, 2600);
    same(`24 ${who}, a Firm quote below cost: its price raised with the grower's agreement`, linesOf(bill(A, { uid })), 'Home 6 x 3000 = 18000, North 4 x 2600 = 10400');
    const b = product(); quote(NORTH, null, b, 22.5); const other = quote(NORTH, null, b, 23); const B = ordinary(b);
    refused('two Firm quotes', B, 'JOB_FARM_PRICE_NEEDED'); reprice(other, 2300, 2250);
    same(`24 ${who}, two Firm quotes: one corrected`, linesOf(bill(B, { uid })), 'Home 6 x 3000 = 18000, North 4 x 2250 = 9000');
    const c = product({ cost: 25 }); const C = ordinary(c);
    refused('a level price below a wrong cost', C, 'JOB_LINE_BELOW_COST'); seedSql(`UPDATE public.products SET current_cost = 20 WHERE id = '${c}';`);
    same(`24 ${who}, a level price below a wrong cost: the cost corrected`, linesOf(bill(C, { uid })), OWN);
  }
  same('8 tank, admin: a reason is asked for', bill(case8.tank), `FIELD_BILLING_BELOW_COST: The price is below cost for ${mix8}. Enter a reason to bill it.`);
  same('8 tank, admin, with a reason', linesOf(bill(case8.tank, { reason: 'agreed' })), OWN);
  const repSees = (J) => { const p = preview(J, REP); return `${p.lines[0].below_cost} ${JSON.stringify(p).includes('cost_cents') || 'costs' in p ? 'a cost' : 'no cost'}`; };
  same('8 tank, rep: as the admin, with nothing to save first', `${repSees(case8.tank)} ${bill(case8.tank, { uid: REP }).split(':')[0]} ${linesOf(bill(case8.tank, { uid: REP, reason: 'agreed' }))}`, `true no cost FIELD_BILLING_BELOW_COST ${OWN}`);
  // The job's own price is below cost and nobody pays it: West (level 3, 24.00) is the job's customer, East (level 1) pays 30.00.
  each(both((kind) => job(kind, { customer: WEST, fields: [{ acres: 100, pays: { [EAST]: 100 } }], lines: [line(P8, 2400)] })), (J, kind) => {
    same(`8 ${kind}: a job price below cost that nobody pays`, linesOf(bill(J)), 'East 10 x 3000 = 30000');
    if (kind === 'tank') same('8 tank, rep: nothing to save for it', `${repSees(J)} ${linesOf(bill(J, { uid: REP }))}`, 'false no cost East 10 x 3000 = 30000');
  });

  // A share worth no cent at Home's price and one cent at North's own: the tank's 10 gal are counted once.
  { const p = product({ from: [0.9, 0.9, 0.9], cost: 0.5 }); quote(NORTH, null, p, 1.2);
    same('9 tank: a very small share at its own price is counted once', linesOf(bill(job('tank', { fields: [{ acres: 100, pays: { [HOME]: 99.9, [NORTH]: 0.1 } }], lines: [line(p, 90)] }))), 'Home 9.99 x 90 = 900, North 0.01 x 120 = 1'); }

  // Case 9. One field, 60% Home and 40% North.
  const oneField = (kind) => job(kind, { fields: [{ acres: 100, pays: { [HOME]: 60, [NORTH]: 40 } }], lines: [line(P1, 3000)] });
  const case9 = both(oneField);
  each(case9, (J, kind) => same(`9 ${kind}: one field, two farms`, linesOf(bill(J)), OWN));

  // A spray fee, two products and three levels on one job, one of them at another price on the job. 100 acres at 8.75: Home 50 ac 43750, South 30 ac 26250, North 20 ac 17500.
  each(both((kind) => job(kind, { serviced: true, fields: [{ acres: 50, pays: { [HOME]: 100 } }, { acres: 30, pays: { [SOUTH]: 100 } }, { acres: 20, pays: { [NORTH]: 100 } }], lines: [line(P1, 3000), line(P7, 2999)] })), (J, kind) => {
    const got = bill(J);
    same(`1 and 4 ${kind}: three levels, two products`, linesOf(got), 'Home 5 x 3000 = 15000 + Home 5 x 3000 = 15000, South 3 x 2700 = 8100 + South 3 x 2700 = 8100, North 2 x 2400 = 4800 + North 2 x 2400 = 4800');
    same(`P10 ${kind}: the spray fee does not change`, got.map((i) => i.items.find((l) => l.is_application_fee).extended_cents).join(' '), '43750 26250 17500');
  });

  // Case 10. North goes to level 2 between the preview and Make invoices; then back; then the bill stays whatever moves.
  const level = (n) => seedSql(`UPDATE public.customers SET assigned_tier = ${n} WHERE id = '${NORTH}';`);
  const J10 = case1.tank; const looked = preview(J10).state;
  level(2); same('10: the level changed since the preview', bill(J10, { state: looked }).split(':')[0], 'FIELD_BILLING_CHANGED');
  const quoted10 = preview(J10).state; const lateQuote = quote(NORTH, J10.spots[1], P1, 21);
  same('10: a quote of theirs sent since the preview', bill(J10, { state: quoted10 }).split(':')[0], 'FIELD_BILLING_CHANGED');
  seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${lateQuote}';`); level(3);
  same('10: billed', linesOf(bill(J10, { keep: true, state: preview(J10).state })), OWN);
  const inv10 = JSON.stringify(billed(J10)); level(1);
  same('10: after the bill neither the invoice nor Usage changed moves', `${JSON.stringify(billed(J10)) === inv10} ${usage(J10)}`, 'true false');
  moveAcres(J10); same('10: 10 acres moved to North, at the prices billed', usage(J10), 'true Home 18000 to 15000, North 9600 to 12000'); moveAcres(J10, [60, 40]);
  // South pays for half of North's field only now: at their own level, 27.00. North's part goes from 9600 to 4800.
  const joins = (J) => seedSql(`UPDATE public.field_billing_split_payers SET product_share_micro_pct = 50000000, application_share_micro_pct = 50000000 WHERE version_id = (SELECT id FROM public.field_billing_split_versions WHERE field_id = '${J.spots[1]}');
    INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct) SELECT id, '${SOUTH}', 50000000, 50000000 FROM public.field_billing_split_versions WHERE field_id = '${J.spots[1]}';`);
  joins(J10);
  same('10: a farm that pays only since then pays its own price', usage(J10), 'true North 9600 to 4800, South 0 to 5400');
  seedSql(`DELETE FROM public.field_billing_split_payers WHERE customer_id = '${SOUTH}' AND version_id = (SELECT id FROM public.field_billing_split_versions WHERE field_id = '${J10.spots[1]}');
    UPDATE public.field_billing_split_payers SET product_share_micro_pct = 100000000, application_share_micro_pct = 100000000 WHERE version_id = (SELECT id FROM public.field_billing_split_versions WHERE field_id = '${J10.spots[1]}');`);
  level(3);

  // On a job billed at a price the office typed, the farm that joins pays that one too: 2 x 25.55.
  setPrice(typed, 2555); bill(typed, { keep: true }); joins(typed);
  same('10: a farm that pays only since then, at a typed price', usage(typed), 'true North 10220 to 5110, South 0 to 5110');

  // The other answer to who pays is worked out at each payer's own price too. The job says North pays half of the first
  // field too: 3 gallons each there, so Home 3 x 3000 and North 7 x 2400.
  {
    const J = job('tank', { fields: [{ acres: 60, pays: { [HOME]: 100 }, jobSplit: { [HOME]: 50, [NORTH]: 50 } }, { acres: 40, pays: { [NORTH]: 100 } }], lines: [line(P1, 3000)] });
    const other = () => { const [s] = preview(J).splits; return s.payer_totals_other === null ? 'not shown' : s.payer_totals_other.map((x) => `${nameOf[x.customer_id]} ${x.total_cents}`).join(', '); };
    same('the other split answer, at each payer\'s price', other(), 'Home 9000, North 16800');
    const id = quote(NORTH, J.spots[1], P1, 22.5);
    same('North is quoted on one of the two fields it would pay', `${shown(preview(J))} | other: ${other()}`, 'Home 6 x 3000 = 18000, North 4 x 2250 = 9000 | other: not shown');
    seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${id}';`);
  }

  // A quote being saved at that moment. Its line says $12.00 while $10.00 was sent; the save puts $10.00 back and is not done yet.
  {
    const J = job('ordinary', { fields: [{ acres: 10, pays: { [NORTH]: 100 } }], lines: [line(P1, 3000)] }); const id = quote(NORTH, J.spots[0], P1, 12, { sent: { price: 10 } });
    assert.match(bill(J), /^JOB_FARM_PRICE_NEEDED: .*Firm quotes do not give one price/);
    const saving = spawn('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'ignore', 'inherit'] });
    const saved = new Promise((done) => { saving.on('close', done); });
    saving.stdin.end(`SET application_name = 'fp-save-quote'; SET session_replication_role = replica; BEGIN; SELECT 1 FROM public.quotes WHERE id = '${id}' FOR UPDATE;
      UPDATE public.quote_items SET price_per_unit = 10 WHERE quote_id = '${id}'; SELECT pg_sleep(6); COMMIT;`);
    const asleep = () => scalar("SELECT count(*) FROM pg_stat_activity WHERE application_name = 'fp-save-quote' AND wait_event = 'PgSleep';");
    for (const until = Date.now() + 30000; asleep() !== '1';) { assert.ok(Date.now() < until, 'the quote save never started'); await new Promise((next) => { setTimeout(next, 200); }); }
    same('Create Invoice waits for a quote that is being saved, then bills what it says', linesOf(bill(J)), 'North 10 x 1000 = 10000');
    assert.equal(await saved, 0);
    seedSql(`UPDATE public.quotes SET deleted_at = now() WHERE id = '${id}';`);
  }

  // Case 11. A record made on the version before.
  same('11: older records read the same', old.map((J, i) => JSON.stringify(billed(J)) === wasOld[i]).join(' '), 'true true');
  same('11: and so does Usage changed', old.map(usage).join(' | '), 'false | true Home 18000 to 15000, North 12000 to 15000');

  // Case 12. Send back, then bill again.
  const { set } = billed(J10);
  call(ADMIN, `public.return_field_job_invoices('${J10.id}'::uuid, '${set.invoice_group_id}'::uuid, ${q(set.group_state)}, 'wrong acres', 'fp-r-${J10.id}')`);
  same('12: sent back and billed again', linesOf(bill(J10, { keep: true })), OWN);
  // The ordinary jobs are billed and kept, by an admin and by a rep.
  same('12: ordinary, kept, by a rep', linesOf(bill(case1.ordinary, { uid: REP, keep: true })), OWN);
  same('12: ordinary, one payer, kept', linesOf(bill(case7.ordinary, { keep: true })), 'North 10 x 2400 = 24000');
  same('12: a second press is refused', bill(case1.ordinary), 'Job already invoiced');

  say(`PASS 13: total, share row, cost and commission profit agree on all ${agreed} invoices read`); assert.ok(agreed > 100); checks += 1;

  // No API role may run the new or changed private functions.
  same('private', scalar(`SELECT count(*) FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) r WHERE p.pronamespace = 'public'::regnamespace
    AND p.proname IN ('_quote_section_sets_price','_quote_item_sent_price_unit','_quote_line_other_unit','_sent_quote_sets_price','_farm_level_price','_farm_quote_prices','_field_job_payer_prices','_field_job_share_basis','_field_job_line_weights','_field_job_product_payers','_job_farm_prices','_field_app_quote_eligible','_field_app_sent_quote_price_cents','_preview_field_app_invoice_split_impl_20260908','_field_job_prices','_field_job_price_options','_job_transfer_line_price_20270207','_field_job_split_bill','_field_job_bill_basis') AND has_function_privilege(r, p.oid, 'EXECUTE');`), '0');
  same('smoke', runFile('smoke-farm-own-price-level.sql'), 'SMOKE_PASS_ROLLBACK');

  // Case 14. The undo puts back every function, and the jobs bill as before; then the file goes on again.
  same('14: undo', runFile('farm-own-price-level-reverse.sql'), 'done');
  same('14: every function as before', functions(), wasFunctions);
  same('14: bills as before', linesOf(bill(case9.ordinary)), 'Home 6 x 3000 = 18000, North 4 x 3000 = 12000');
  assert.match(runFile('farm-own-price-level-reverse.sql'), /not in the ledger/); checks += 1;
  same('14: applied again', apply(), 'applied');
  same('14: every function as after the first apply', functions(), newFunctions);
  say(`FARM_OWN_PRICE_LEVEL_PROOF_PASS ${checks} checks`);
} finally {
  if (!REUSE && process.env.KEEP_CONTAINER !== '1') removeContainer();
}
