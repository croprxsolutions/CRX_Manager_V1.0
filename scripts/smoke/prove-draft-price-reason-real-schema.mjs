#!/usr/bin/env node
/**
 * Real-schema proof for 20270413160000_draft_price_change_needs_reason (decisions 8 + 15; Mason, 2026-11-22: "the
 * screen shows the booked/order price beside it and requires a short reason when they differ; who, old, new and why are
 * logged. Below-cost still needs an admin"; 2026-11-23: "A logged reason is enough, up or down"; Taha, 2026-12-01: Q1
 * kept cost, Q2 one reason per line, Q3 booked = the order line's price, Q4 financial_audit_log, Q5 order edits out).
 * Builds the production baseline plus every migration before the candidate (Docker, no network), then runs each case
 * before the candidate, after it, and after the rollback text (scripts/smoke/draft-price-reason-reverse.sql). Every RPC
 * is called signed in through PostgREST's role (authenticated), as the admin, a rep or an Office user.
 * Each case has its own booking: Herbicide 10 gal booked at $40.00 with a kept cost of $36.47 (Adjuvant 20 gal at
 * $8.00, $5.00), converted and delivered; Herbicide's catalog cost then rises to $41.47. The delivery's draft bills
 * Herbicide at $40.00 with cost $36.47.
 *   1 raise     The rep raises Herbicide to $42.00 with a reason: saved, one log row (rep, 4000 -> 4200, booked 4000,
 *               reason); the line keeps its order line and $36.47 (before: saved, no log row)
 *   2 no reason The rep raises it to $42.00 with no reason: PRICE_CHANGE_REASON_REQUIRED, no cost, nothing written
 *               (before: saved)
 *   3 raise $41 The rep raises it to $41.00 (above the order price, under today's $41.47) with a reason: saved
 *               (before: BELOW_COST_ADMIN_REQUIRED, judged against today's cost)
 *   4 down $39  The rep lowers it to $39.00 with a reason: saved and logged (before: BELOW_COST_ADMIN_REQUIRED); with no
 *               reason: PRICE_CHANGE_REASON_REQUIRED (decision 15: up or down)
 *   5 $35       Mason's proof: the rep lowers it to $35.00 with a reason: BELOW_COST_ADMIN_REQUIRED, no cost shown,
 *               nothing written (every phase)
 *   6 office    Office: $35.00 refused the same way; $42.00 with a reason saved and logged as 'office'
 *   7 admin     The admin lowers it to $35.00 with a reason: without a below-cost reason BELOW_COST_REASON_REQUIRED at the
 *               kept 3647 (before 4147); with one, saved, the approval logged at 3647 (before 4147) and a price log row
 *   8 back      After case 1, the rep puts $40.00 back with no reason: saved, a log row with no reason (before:
 *               BELOW_COST_ADMIN_REQUIRED, the line had left its order line and was judged against today's cost)
 *   9 resave    After case 1, a note-only re-save: no reason, no new log row
 *  10 two loads 4 gal delivered and repriced to $42.00 with a reason; the other 6 delivered: the second draft bills
 *               Herbicide at $40.00 (A4 carry-over), every phase
 *  11 replay    Case 1's save sent again under its key: the same answer, still one log row
 *  12 hidden    A reason only in the line's notes or description: PRICE_CHANGE_REASON_REQUIRED (#2755's lesson)
 *  13 added     2 of the 20 Adjuvant ($8.00) moved to a line added on the draft at $9.00, with a reason: refused
 *               PRODUCT_ALREADY_ON_ORDER, nothing written (Option A, Taha 1 Dec; before: saved, no log). The order line's
 *               own reprice to $9.00 with a reason is logged; posted, 2 returned: the credit is the billed $18.00 from it
 *  14 read      The rep reads no financial_audit_log row; the admin reads them
 *  15 under     A $30.00 order line (approved under cost) raised to $31.00 by the rep: needs an admin (kept $36.47)
 *  16 legacy    An old order line with a $0 dollar cost whose draft keeps $36.47; today's cost $30.00: the rep's $35.00
 *               needs an admin (before: saved, judged against today's cost)
 *  17 spelling  The invoice id in capitals: a raise with no reason is still refused (before: saved)
 *  19 #2180     A draft line repriced to $39.00 and, separately, $42.00, posted, 2 units returned: credited at the billed
 *               $78.00 / $84.00 from the posted line (before: the line had left its order line, KI-189)
 *  18 stale     Two views at $40.00; the first saves $42.00; the second saves a note sending $40.00 from its older view:
 *               INVOICE_PRICE_STALE, the $42.00 stays
 *  20 scope     Another rep saves the rep's draft with a wrong and with the right loaded price: INVOICE_SCOPE_DENIED both
 *               times (Sol r2: the scope check runs before the row lock and the price checks), every phase
 *  21 remove    The repriced linked line dropped and the product re-added at $40.00: refused by the save's own
 *               GENERATED_INVOICE_LINEAGE_LINE_REQUIRED (Option A is checked after it), the line keeps its order line
 *  23 old tab   No loaded price: a raise is refused INVOICE_SCREEN_OUT_OF_DATE; after a newer $42.00, an old tab putting $40.00
 *               back is refused and $42.00 stays; a note-only save (prices as stored) saves (before: all saved)
 *  24 old added A draft carrying a line added for Adjuvant before this change: a note-only save keeps it; repricing it, or
 *               changing its quantity (Sol r4 HIGH 3), is refused PRODUCT_ALREADY_ON_ORDER (before: saved)
 *  25 remedy    That line removed and all 20 put back on the order line: saved, one line of 20 on its order line (Sol r4
 *               HIGH 4), every phase
 *  26 charge    A charge line naming a product on the order is not refused by the new rule (Sol r4 MED 6), every phase
 *  28 per load  Two loads, two drafts: the second (Adjuvant only) adding Herbicide is refused by the delivery cap
 *               (DELIVERY_INVOICE_EXCEEDS_DELIVERED), never by Option A, which counts only this draft's order-linked
 *               products (desk MED); it adding a second Adjuvant line: PRODUCT_ALREADY_ON_ORDER
 *  27 zero      An old $30.00 order line with a $0 dollar cost (cents snapshot $36.47), its draft at $0: the rep's $31.00 needs
 *               an admin, judged against the larger of the two costs (final Sol HIGH 1), every phase
 * Case 19 before the candidate (asserted): the rep's $39.00 is refused against today's cost, so the return credits $80.00
 * at the order price; a raise was already credited at the billed price (20270106100000's restore kept its order line).
 * Plus the d8/15 smoke chain (fails before, passes after) and every registered chain covering the invoice save and
 * below-cost paths (a chain that passed before must pass after). Re-applying the candidate is refused by its preflight.
 *
 * Run: node scripts/smoke/prove-draft-price-reason-real-schema.mjs   (needs Docker)
 * Prints DRAFT_PRICE_REASON_PROOF_PASS on success. CRX_PROVER_REUSE=1 with UNDO_PATHS_CONTAINER=<a kept container built
 * without the candidate> skips the build; fixtures use unique names per run. CRX_D815_RED=1 runs the AFTER checks
 * without applying the candidate (the red run).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const REUSE = process.env.CRX_PROVER_REUSE === '1';
const RED = process.env.CRX_D815_RED === '1';
process.env.UNDO_PATHS_CONTAINER ||= `crx-d815-${process.pid}-${Date.now().toString(36)}`;
const { buildContainer, removeContainer, seedUsers, scalar, psql, claims, USERS, NAME, docker, ROOT } =
  await import('./undo-paths/harness.mjs');

const CANDIDATE = '20270413160000_draft_price_change_needs_reason.sql';
const REVERSE = path.join(ROOT, 'scripts', 'smoke', 'draft-price-reason-reverse.sql');
const OWN_CHAIN = 'smoke-draft-price-reason.sql';
const OLD = { save: '4b4e529948e1c91a44951a50cf16da76', lin: '21347d1638dfaa77e1e9d3631f3f4dab', trg: 'cc4e268b5f03883056c6918bd94284c8' };
const NEW = { save: '1178aaa56cfc0934d9f5a44b4289dd5e', lin: '583101c1540c5f4964c4aa0038595f99', trg: 'cb40039911f436c50d72e7dd54c5bdd8' };
const { admin: ADMIN, rep: REP } = USERS;
const OFFICE = '7c7a0000-0000-4000-8000-0000000000a8';
const SECOND_ADMIN = '7c7a0000-0000-4000-8000-0000000000a6';
const SECOND_REP = '7c7a0000-0000-4000-8000-0000000000a7';
const RUN = Date.now().toString(36);

// Every registered chain covering the invoice save, the below-cost check or the order/delivery paths it builds on.
const COVERS = new Set(['save_invoice', '_enforce_below_cost_line', 'update_order_items', 'complete_delivery',
  'set_invoice_standing_discount', 'set_order_sales_tax', 'create_invoice_for_unbilled_delivery']);
const specs = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'smoke', 'smoke-specs.json'), 'utf8')).specs;
const COVERING_CHAINS = [...new Set(Object.entries(specs)
  .filter(([k, v]) => v.chain && [k, ...(v.covers ?? [])].some((c) => COVERS.has(c))).map(([, v]) => v.chain))]
  .filter((n) => n !== OWN_CHAIN);
// `withCandidate`: the candidate is installed inside the chain's own rolled-back transaction.
function chain(name, { withCandidate = false } = {}) {
  const file = `/tmp/d815-chain-${RUN}.sql`;
  docker(['cp', path.join(ROOT, 'scripts', 'smoke', name), `${NAME}:${file}`]);
  if (withCandidate) docker(['cp', path.join(ROOT, 'supabase', 'migrations', CANDIDATE), `${NAME}:/tmp/d815-candidate-${RUN}.sql`]);
  const install = withCandidate ? `\\i /tmp/d815-candidate-${RUN}.sql\n` : '';
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: `BEGIN;\n${install}\\i ${file}\nROLLBACK;\n`, allowFailure: true });
  const out = `${r.stdout}\n${r.stderr}`;
  const errors = [...out.matchAll(/ERROR:\s+([^\n]*)/g)].map((m) => m[1]);
  const pass = /SMOKE_PASS_ROLLBACK/.test(out) && errors.every((e) => e.startsWith('SMOKE_PASS_ROLLBACK'))
    && (r.status === 0 || errors.length > 0);
  return pass ? 'pass' : (/SMOKE_FAIL[^\n]*/.exec(out)?.[0] ?? /ERROR:[^\n]*/.exec(out)?.[0] ?? out.trim().slice(-300));
}
const runCovering = (phase) => Object.fromEntries(COVERING_CHAINS.map((n) => {
  const r = chain(n, { withCandidate: phase === 'AFTER' });
  console.log(`[d815] ${phase} chain ${n}: ${r}`);
  return [n, r];
}));
const bodies = () => JSON.parse(scalar(`SELECT jsonb_build_object(
  'save', (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.save_invoice(jsonb,jsonb,text)'::regprocedure),
  'lin', (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public._save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text)'::regprocedure),
  'trg', (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public._enforce_below_cost_line()'::regprocedure));`));

function applyFile(file) {
  docker(['cp', file, `${NAME}:/tmp/d815-apply-${RUN}.sql`]);
  const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-1', '-f', `/tmp/d815-apply-${RUN}.sql`], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
// Signed in through PostgREST's role, as the screens call these RPCs; committed unless it fails (a deferred below-cost
// refusal fails at COMMIT).
const as = (uid, sql) => psql(`BEGIN; ${claims(uid)} SET LOCAL ROLE authenticated; ${sql} COMMIT;`, { allowFailure: true });
function ok(r, what) { assert.equal(r.status, 0, `${what}:\n${r.stdout}\n${r.stderr}`); return r.stdout; }
const err = (r) => (/ERROR:\s+([^\n]*)/.exec(r.stderr)?.[1] ?? '').trim();
const lit = (v) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const asAdmin = (sql) => ok(psql(`BEGIN; ${claims(ADMIN)} ${sql} COMMIT;`, { allowFailure: true }), 'fixture');

/** Sets a product's cost through the governed pricing path, as the product page does. */
function setCost(product, cost, tag) {
  asAdmin(`SELECT public.apply_product_pricing_change_set((r->>'change_set_id')::uuid, r->>'request_fingerprint', '${ADMIN}', 'd815-cost-apply-${tag}')
    FROM (SELECT public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', '${product}', 'row_version', (SELECT pricing_version FROM public.products WHERE id = '${product}'),
      'pricing_mode', 'margin_driven', 'new_cost', '${cost}', 'tier1_margin_percent', '20', 'tier2_margin_percent', '25',
      'tier3_margin_percent', '30', 'change_reason', 'd8/15 prover fixture')), '${ADMIN}', 'd815-cost-preview-${tag}') AS r) x;`);
}
let P;
let customer;
/** One phase's products: Herbicide $36.47 (rises to $41.47 once delivered), Adjuvant $5.00. */
function seedProducts(phase) {
  P = { herb: randomUUID(), adj: randomUUID() };
  customer ||= randomUUID();
  for (const [k, id] of Object.entries(P)) {
    asAdmin(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
      VALUES ('${id}', '[D815 ${RUN} ${phase}] ${k}', 'gal', 'liquid', 'Gal');
      INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
      VALUES ('${id}', 'Main Warehouse', 1000, 0, 'Gal');`);
  }
  for (const [k, cost] of [['herb', '36.47'], ['adj', '5.00']]) setCost(P[k], cost, `${phase}-${k}-${RUN}`);
  if (scalar(`SELECT count(*) FROM public.customers WHERE id = '${customer}';`) === '0') {
    asAdmin(`INSERT INTO public.customers (id, farm_name) VALUES ('${customer}', '[D815 ${RUN}] Farm');`);
  }
}

/** A booking (Herbicide 10 at $40.00, Adjuvant 20 at $8.00, rep 100%) sent and converted by the admin. */
function booking(tag) {
  const q = randomUUID();
  const s = randomUUID();
  asAdmin(`INSERT INTO public.quotes (id, quote_number, customer_id, created_by, salesman_id, status, is_planned, commission_split, expires_at)
      VALUES ('${q}', 'QD815-${tag}', '${customer}', '${REP}', '${REP}', 'draft', true,
        jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient', '[UNDO] Rep', 'recipient_user_id', '${REP}', 'percentage', 100))),
        CURRENT_DATE + 60);
    INSERT INTO public.quote_sections (id, quote_id, section_name, sort_order) VALUES ('${s}', '${q}', 'Field A', 0);
    INSERT INTO public.quote_items (quote_id, section_id, product_id, sort_order, price_per_unit, current_cost, total_units_needed, unit_size, total_price)
      VALUES ('${q}', '${s}', '${P.herb}', 0, 40, 36.47, 10, 'gal', 400),
             ('${q}', '${s}', '${P.adj}', 1, 8.00, 5.00, 20, 'gal', 160);`);
  const v = () => scalar(`SELECT row_version FROM public.quotes WHERE id = '${q}';`);
  ok(as(ADMIN, `SELECT public.create_quote_version('${q}', '${ADMIN}', 'presented', 'd815-send-${tag}', ${v()});`), 'send booking');
  ok(as(ADMIN, `SELECT public.convert_quote_to_order('${q}', '${ADMIN}', 'd815-convert-${tag}', ${v()});`), 'convert booking');
  const order = scalar(`SELECT id FROM public.orders WHERE quote_id = '${q}' AND deleted_at IS NULL;`);
  return { order, herb: scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}' AND product_id = '${P.herb}';`),
    adj: scalar(`SELECT id FROM public.order_items WHERE order_id = '${order}' AND product_id = '${P.adj}';`) };
}
/** Deliver `qty` per order line (all remaining when omitted) and complete it; returns the delivery's draft invoice. */
function deliver(b, tag, qty = {}) {
  const d = randomUUID();
  const lines = JSON.parse(scalar(`SELECT jsonb_agg(jsonb_build_array(id, product_id, quantity_remaining)) FROM public.order_items WHERE order_id = '${b.order}' AND quantity_remaining > 0;`))
    .map(([id, product, rem]) => [id, product, qty[id] ?? (Object.keys(qty).length ? 0 : rem)]).filter(([, , q]) => Number(q) > 0);
  asAdmin(`INSERT INTO public.deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by, assigned_driver)
      VALUES ('${d}', 'D815-${tag}', '${b.order}', '${customer}', CURRENT_DATE, 'scheduled', '${ADMIN}', '${USERS.driver}');
    INSERT INTO public.delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size) VALUES
      ${lines.map(([id, product, q]) => `('${d}', '${id}', '${product}', ${q}, 0, 'Gal')`).join(', ')};`);
  ok(as(ADMIN, `SELECT public.confirm_delivery('${d}', '${ADMIN}', 'd815-start-${tag}');`), 'start load');
  ok(as(ADMIN, `SELECT public.complete_delivery(p_delivery_id => '${d}', p_signed_by => 'No proof — recorded by office',
    p_performed_by => '${ADMIN}', p_quantities => NULL, p_idempotency_key => 'd815-done-${tag}', p_evidence => 'no_proof',
    p_evidence_ref => '[D815] fixture');`), 'complete load');
  return scalar(`SELECT id FROM public.invoices WHERE delivery_id = '${d}' AND deleted_at IS NULL AND status = 'draft';`);
}
/** The draft as the screen sends it back: every line, the Herbicide line patched. */
function payload(inv, herbPatch = {}, extra = [], adjPatch = {}) {
  const items = JSON.parse(scalar(`SELECT jsonb_agg(jsonb_build_object('id', it.id, 'order_item_id', it.order_item_id, 'product_id', it.product_id,
      'description', it.description, 'quantity', it.quantity, 'unit_price_cents', it.unit_price_cents, 'extended_cents', it.extended_cents,
      'cost_cents', it.cost_cents, 'sort_order', it.sort_order, 'unit_size', it.unit_size, 'notes', it.notes) ORDER BY it.sort_order)
    FROM public.invoice_items it WHERE it.invoice_id = '${inv}' AND it.charge_type IS DISTINCT FROM 'standing_discount'
      AND it.charge_type IS DISTINCT FROM 'sales_tax';`));
  const patch = (i, p) => ({ ...i, ...p, extended_cents: Math.round((p.unit_price_cents ?? i.unit_price_cents) * Number(p.quantity ?? i.quantity)) });
  // As the screen sends it (Sol r1): each order-linked line carries the price it had when the draft loaded. A patch with
  // loaded_price_cents: undefined sends none, as an older screen does.
  const patched = items.map((i) => (i.order_item_id ? { ...i, loaded_price_cents: i.unit_price_cents } : i)).map((i) => (i.product_id === P.herb && i.order_item_id ? patch(i, herbPatch)
    : i.product_id === P.adj && i.order_item_id ? (Object.keys(adjPatch).length ? patch(i, adjPatch) : i) : i));
  const hdr = JSON.parse(scalar(`SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type, 'status', i.status,
      'season', i.season, 'salesman_id', i.salesman_id, 'invoice_date', i.invoice_date, 'payment_terms', i.payment_terms,
      'header_notes', i.header_notes, 'footer_notes', i.footer_notes) FROM public.invoices i WHERE i.id = '${inv}';`));
  return { hdr, items: [...patched, ...extra] };
}
/** save_invoice as `uid`; { ok, error, sql } (`sql` resends the same request for a replay). */
function save(uid, inv, key, herbPatch, extra = [], adjPatch = {}) {
  const { hdr, items } = payload(inv, herbPatch, extra, adjPatch);
  const sql = `SELECT public.save_invoice(${lit(hdr)}, ${lit(items)}, 'd815-${key}');`;
  const r = as(uid, sql);
  return r.status === 0 ? { ok: true, sql } : { ok: false, error: err(r), sql };
}
const resend = (uid, sql) => { const r = as(uid, sql); return r.status === 0 ? { ok: true } : { ok: false, error: err(r) }; };
/** A count read as `uid` (RLS applies). */
const countAs = (uid, where) => Number(/N=(\d+)/.exec(ok(as(uid, `SELECT 'N=' || count(*) FROM public.financial_audit_log WHERE ${where};`), 'read'))[1]);
const herbLine = (inv) => JSON.parse(scalar(`SELECT jsonb_build_object('price', unit_price_cents, 'cost', cost_cents,
  'linked', order_item_id IS NOT NULL, 'extended', extended_cents) FROM public.invoice_items WHERE invoice_id = '${inv}' AND product_id = '${P.herb}';`));
const logs = (inv) => JSON.parse(scalar(`SELECT coalesce(jsonb_agg(jsonb_build_object('actor', actor_user_id, 'role', actor_role,
  'old', (old_values->>'unit_price_cents')::bigint, 'new', (new_values->>'unit_price_cents')::bigint,
  'booked', (new_values->>'booked_price_cents')::bigint, 'reason', new_values->>'reason', 'impact', total_impact_cents,
  'description', description) ORDER BY created_at, id), '[]')
  FROM public.financial_audit_log WHERE entity_id = '${inv}' AND operation_type = 'invoice_updated' AND new_values->>'kind' = 'price_change';`));
const approvals = (inv) => JSON.parse(scalar(`SELECT coalesce(jsonb_agg(jsonb_build_array(locked_unit_cost_cents, unit_price_cents)), '[]')
  FROM public.below_cost_approvals WHERE entity_id = '${inv}';`));
const state = (inv) => ({ line: herbLine(inv), logs: logs(inv).length,
  total: Number(scalar(`SELECT total_amount_cents FROM public.invoices WHERE id = '${inv}';`)) });

/** Posts the draft and returns `qty` of the order line `orderItem` (product `product`) as the admin; the credit's cents and
 * the lines it names. */
function postAndReturn(inv, order, orderItem, product, qty, tag) {
  const r = {};
  const post = as(ADMIN, `SELECT public.post_invoice('${inv}', '${scalar(`SELECT public._invoice_post_version('${inv}');`)}', 'd815-post-${tag}');`);
  r.post = post.status === 0 ? 'posted' : err(post);
  const ret = psql(`BEGIN; ${claims(ADMIN)}
    DO $r$
    DECLARE v_ret uuid;
    BEGIN
      v_ret := (public.create_return(jsonb_build_object('customer_id', '${customer}', 'order_id', '${order}', 'reason', 'damaged'),
        jsonb_build_array(jsonb_build_object('order_item_id', '${orderItem}', 'quantity', ${qty}, 'condition', 'unopened', 'restock', false)),
        'd815-ret-${tag}') ->> 'return_id')::uuid;
      PERFORM public.approve_return(v_ret, '${ADMIN}', 'd815-ap-${tag}');
      PERFORM public.receive_return(v_ret, '${ADMIN}', 'd815-rc-${tag}');
      PERFORM public.issue_return_credit(v_ret, '${ADMIN}', 'd815-ic-${tag}');
    END $r$;
    COMMIT;`, { allowFailure: true });
  r.ret = ret.status === 0 ? 'credited' : err(ret);
  r.credit = JSON.parse(scalar(`SELECT coalesce(jsonb_build_object('cents', abs(sum(ii.extended_cents)),
      'sources', jsonb_agg(DISTINCT ii.return_credit_source_item_id)), '{}')
    FROM public.returns rt JOIN public.invoice_items ii ON ii.invoice_id = rt.credit_invoice_id
    WHERE rt.order_id = '${order}' AND ii.product_id = '${product}';`) || '{}');
  return r;
}

/** One phase: every case's fixture fresh; report what happened. */
function runAll(phase) {
  const t = (k) => `${phase}-${k}-${RUN}`;
  seedProducts(phase);
  const keys = ['raise', 'noreason', 'raise41', 'down', 'drop', 'office', 'admin', 'hidden', 'added', 'h1', 'legacy', 'upper', 'stale',
    'retdown', 'retup', 'scope', 'remove', 'oldtab', 'legacyadd', 'legacyfix', 'zero'];
  const b = Object.fromEntries(keys.map((k) => [k, booking(t(k))]));
  // 15 (Sol r1 HIGH 1): an order line an admin approved under cost, at $30.00 (set as the owner, triggers lifted).
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.order_items SET price_per_unit = 30, total_price = 300 WHERE id = '${b.h1.herb}';
    UPDATE public.order_items SET price_per_unit = 30, total_price = 300, cost_per_unit = 0 WHERE id = '${b.zero.herb}'; COMMIT;`);
  const twoLoads = booking(t('two'));
  // 28: a sale delivered in two loads, Herbicide on the first, Adjuvant on the second (one draft each).
  const perLoad = booking(t('perload'));
  const inv = Object.fromEntries(keys.map((k) => [k, deliver(b[k], t(k))]));
  const first = deliver(twoLoads, t('two-1'), { [twoLoads.herb]: 4 });
  const load1 = deliver(perLoad, t('perload-1'), { [perLoad.herb]: 10 });
  const load2 = deliver(perLoad, t('perload-2'));
  // 27: the $30.00 legacy line's draft carries a $0 cost too (its order line keeps the $36.47 cents snapshot).
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.invoice_items SET cost_cents = 0 WHERE invoice_id = '${inv.zero}' AND product_id = '${P.herb}'; COMMIT;`);
  // 24 + 25: drafts that already carry a line added for Adjuvant before this change (2 of the 20 at $9.00), set as the owner.
  for (const k of ['legacyadd', 'legacyfix']) {
    psql(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE public.invoice_items SET quantity = 18, extended_cents = 14400 WHERE invoice_id = '${inv[k]}' AND product_id = '${P.adj}';
      INSERT INTO public.invoice_items (invoice_id, product_id, description, quantity, unit_price_cents, extended_cents, cost_cents, sort_order, unit_size)
        VALUES ('${inv[k]}', '${P.adj}', 'Added before d8/15', 2, 900, 1800, 500, 9, 'gal');
      UPDATE public.invoices SET total_amount_cents = total_amount_cents + 200 WHERE id = '${inv[k]}'; COMMIT;`);
  }
  setCost(P.herb, '41.47', t('rise'));
  const out = { delivered: herbLine(inv.raise) };

  // 1 + 8 + 9 + 11: a raise with a reason, its replay, back to booked, note and discount re-saves.
  out.raise = { r: save(REP, inv.raise, t('raise'), { unit_price_cents: 4200, price_change_reason: 'Volume price, 10+ gal' }) };
  out.raise.line = herbLine(inv.raise);
  out.raise.logs = logs(inv.raise);
  out.raise.replay = resend(REP, out.raise.r.sql);
  out.raise.replayLogs = logs(inv.raise).length;
  out.resave = save(REP, inv.raise, t('resave'), { notes: 'Note only' });
  out.resaveLogs = logs(inv.raise).length;
  out.back = save(REP, inv.raise, t('back'), { unit_price_cents: 4000 });
  out.backLogs = logs(inv.raise);
  // 2: a raise with no reason.
  { const s0 = state(inv.noreason); const r = save(REP, inv.noreason, t('noreason'), { unit_price_cents: 4200 });
    out.noreason = { r, same: JSON.stringify(state(inv.noreason)) === JSON.stringify(s0) }; }
  // 3: $41.00, above the order price and under today's cost.
  out.raise41 = { r: save(REP, inv.raise41, t('raise41'), { unit_price_cents: 4100, price_change_reason: 'Small volume' }) };
  out.raise41.line = herbLine(inv.raise41);
  // 4: $39.00 without, then with, a reason.
  out.down = { none: save(REP, inv.down, t('down-none'), { unit_price_cents: 3900 }),
    reason: save(REP, inv.down, t('down'), { unit_price_cents: 3900, price_change_reason: 'Damaged jugs' }) };
  out.down.line = herbLine(inv.down);
  out.down.logs = logs(inv.down);
  // 5: Mason's proof, the rep at $35.00.
  { const s0 = state(inv.drop); const r = save(REP, inv.drop, t('drop'), { unit_price_cents: 3500, price_change_reason: "Matching a competitor's quote" });
    out.drop = { r, same: JSON.stringify(state(inv.drop)) === JSON.stringify(s0) }; }
  // 6: Office.
  out.office = { drop: save(OFFICE, inv.office, t('office-drop'), { unit_price_cents: 3500, price_change_reason: 'Office try' }),
    raise: save(OFFICE, inv.office, t('office'), { unit_price_cents: 4200, price_change_reason: 'Office raise' }) };
  out.office.logs = logs(inv.office);
  // 7: the admin at $35.00, without and with the below-cost reason.
  out.admin = { none: save(ADMIN, inv.admin, t('admin-none'), { unit_price_cents: 3500, price_change_reason: 'Price match' }),
    approved: save(ADMIN, inv.admin, t('admin'), { unit_price_cents: 3500, price_change_reason: 'Price match', below_cost_reason: 'd8/15 prover approval' }) };
  out.admin.approvals = approvals(inv.admin);
  out.admin.logs = logs(inv.admin);
  out.admin.line = herbLine(inv.admin);
  // 10: two loads; the first repriced, the second drafted at the order allocation.
  out.two = { r: save(REP, first, t('two-1'), { unit_price_cents: 4200, price_change_reason: 'First load volume' }) };
  const second = deliver(twoLoads, t('two-2'));
  out.two.second = herbLine(second);
  // 12: a reason hidden in the notes or description only.
  out.hidden = save(REP, inv.hidden, t('hidden'), { unit_price_cents: 4200, notes: 'price_change_reason: grower asked',
    description: 'Reason: grower asked' });
  // 13 (Option A, Taha 1 Dec): 2 of the 20 Adjuvant moved to a line added on the draft at $9.00, with a reason: refused,
  // Adjuvant is already on the order, nothing written (before: saved, no log). The order line's own reprice to $9.00 with
  // a reason is logged; posted and 2 returned, the credit is the billed $18.00 from that line.
  { const s0 = state(inv.added);
    out.added = { add: save(REP, inv.added, t('added'), {}, [{ product_id: P.adj, description: 'Added', quantity: 2,
      unit_price_cents: 900, extended_cents: 1800, cost_cents: 500, sort_order: 9, unit_size: 'gal', price_change_reason: 'Split pricing' }],
    { quantity: 18 }) };
    out.added.same = JSON.stringify(state(inv.added)) === JSON.stringify(s0); }
  out.added.reprice = save(REP, inv.added, t('added-2'), {}, [], { unit_price_cents: 900, price_change_reason: 'Adjuvant volume' });
  out.added.logs = logs(inv.added);
  out.added.line = scalar(`SELECT id FROM public.invoice_items WHERE invoice_id = '${inv.added}' AND order_item_id = '${b.added.adj}';`);
  Object.assign(out.added, postAndReturn(inv.added, b.added.order, b.added.adj, P.adj, 2, t('added')));
  // 15 (Sol r1 HIGH 1): the rep raises the $30.00 line to $31.00, above its order price but under the kept $36.47.
  out.h1 = save(REP, inv.h1, t('h1'), { unit_price_cents: 3100, price_change_reason: 'Small raise' });
  // 17 (Sol r1 HIGH 3): the invoice id spelled in capitals, a raise with no reason.
  { const { hdr, items } = payload(inv.upper, { unit_price_cents: 4200 });
    const r = as(REP, `SELECT public.save_invoice(${lit({ ...hdr, id: String(hdr.id).toUpperCase() })}, ${lit(items)}, 'd815-${t('upper')}');`);
    out.upper = r.status === 0 ? { ok: true } : { ok: false, error: err(r) }; }
  // 18 (Sol r1 HIGH 5): two people open the draft at $40.00; the first saves $42.00 with a reason; the second saves a
  // note from the older view (loaded at $40.00, still sending $40.00).
  out.stale = { first: save(REP, inv.stale, t('stale-1'), { unit_price_cents: 4200, price_change_reason: 'First view', loaded_price_cents: 4000 }) };
  out.stale.second = save(ADMIN, inv.stale, t('stale-2'), { unit_price_cents: 4000, loaded_price_cents: 4000, notes: 'Second view note' });
  out.stale.line = herbLine(inv.stale);
  // 19 (#2180 / KI-189): a draft line repriced down ($39.00) and, separately, up ($42.00), posted, then 2 units returned.
  // The credit is the billed cents and names the posted line (before: the line had left its order line).
  for (const [k, cents] of [['retdown', 3900], ['retup', 4200]]) {
    const r = { save: save(REP, inv[k], t(k), { unit_price_cents: cents, price_change_reason: 'Return case' }) };
    r.line = scalar(`SELECT id FROM public.invoice_items WHERE invoice_id = '${inv[k]}' AND product_id = '${P.herb}';`);
    Object.assign(r, postAndReturn(inv[k], b[k].order, b[k].herb, P.herb, 2, t(k)));
    out[k] = r;
  }
  // 20 (Sol r2 HIGH 2): a second rep saves the first rep's draft with a wrong and with the right loaded price. Both are
  // refused for scope, before any price check, so the error tells them nothing about the line's price.
  out.scope = {
    wrong: save(SECOND_REP, inv.scope, t('scope-wrong'), { unit_price_cents: 4200, price_change_reason: 'Probe', loaded_price_cents: 3000 }),
    right: save(SECOND_REP, inv.scope, t('scope-right'), { unit_price_cents: 4200, price_change_reason: 'Probe', loaded_price_cents: 4000 }),
  };
  out.scope.line = herbLine(inv.scope);
  // 21 (Sol r2 HIGH 4): Herbicide raised to $42.00 with a reason, then the linked line left out and the product added
  // back at $40.00: refused by the save's own GENERATED_INVOICE_LINEAGE_LINE_REQUIRED, the line keeps its order line and
  // $42.00.
  out.remove = { raise: save(REP, inv.remove, t('remove-1'), { unit_price_cents: 4200, price_change_reason: 'Volume price' }) };
  {
    const s0 = state(inv.remove);
    const { hdr, items } = payload(inv.remove);
    const kept = items.filter((i) => !(i.product_id === P.herb && i.order_item_id));
    const readd = { product_id: P.herb, description: 'Re-added', quantity: 10, unit_price_cents: 4000, extended_cents: 40000,
      cost_cents: 3647, sort_order: 9, unit_size: 'gal' };
    const r = as(REP, `SELECT public.save_invoice(${lit(hdr)}, ${lit([...kept, readd])}, 'd815-${t('remove-2')}');`);
    out.remove.readd = r.status === 0 ? { ok: true } : { ok: false, error: err(r) };
    out.remove.same = JSON.stringify(state(inv.remove)) === JSON.stringify(s0);
    out.remove.line = herbLine(inv.remove);
  }
  // 23 (Sol r2 HIGH 6): an older screen sends no loaded price. A raise from it is refused; after a newer screen saved
  // $42.00, an old tab putting $40.00 back is refused and $42.00 stays; a note-only save from it (prices as stored) saves.
  { const s0 = state(inv.oldtab);
    out.oldtab = { raise: save(REP, inv.oldtab, t('oldtab-1'), { unit_price_cents: 4300, price_change_reason: 'Old tab', loaded_price_cents: undefined }) };
    out.oldtab.same = JSON.stringify(state(inv.oldtab)) === JSON.stringify(s0); }
  out.oldtab.newer = save(REP, inv.oldtab, t('oldtab-2'), { unit_price_cents: 4200, price_change_reason: 'Newer screen' });
  { const { hdr, items } = payload(inv.oldtab);
    const old = items.map((i) => { const { loaded_price_cents, ...rest } = i;
      return i.product_id === P.herb && i.order_item_id ? { ...rest, unit_price_cents: 4000, extended_cents: 40000 } : rest; });
    const r = as(ADMIN, `SELECT public.save_invoice(${lit(hdr)}, ${lit(old)}, 'd815-${t('oldtab-3')}');`);
    out.oldtab.back = r.status === 0 ? { ok: true } : { ok: false, error: err(r) };
    out.oldtab.line = herbLine(inv.oldtab);
    const note = items.map((i) => { const { loaded_price_cents, ...rest } = i; return { ...rest, notes: 'Old tab note' }; });
    const n = as(REP, `SELECT public.save_invoice(${lit(hdr)}, ${lit(note)}, 'd815-${t('oldtab-4')}');`);
    out.oldtab.note = n.status === 0 ? { ok: true } : { ok: false, error: err(n) }; }
  // 24 (Option A): a line added for Adjuvant before this change stays as it is: a note-only save keeps it; repricing it
  // to $9.50 is refused (before: saved).
  out.legacyadd = { note: save(REP, inv.legacyadd, t('legacyadd-1'), { notes: 'Note only' }) };
  { const { hdr, items } = payload(inv.legacyadd);
    const r = as(REP, `SELECT public.save_invoice(${lit(hdr)}, ${lit(items.map((i) => (i.product_id === P.adj && !i.order_item_id
      ? { ...i, unit_price_cents: 950, extended_cents: 1900, price_change_reason: 'Legacy reprice' } : i)))}, 'd815-${t('legacyadd-2')}');`);
    out.legacyadd.reprice = r.status === 0 ? { ok: true } : { ok: false, error: err(r) }; }
  // Sol r4 HIGH 3: its quantity is frozen too: 2 -> 4 with the order line 18 -> 16 is refused (before: saved).
  { const { hdr, items } = payload(inv.legacyadd);
    const r = as(REP, `SELECT public.save_invoice(${lit(hdr)}, ${lit(items.map((i) => (i.product_id !== P.adj ? i
      : i.order_item_id ? { ...i, quantity: 16, extended_cents: Math.round(i.unit_price_cents * 16) }
        : { ...i, quantity: 4, extended_cents: Math.round(i.unit_price_cents * 4) })))}, 'd815-${t('legacyadd-3')}');`);
    out.legacyadd.qty = r.status === 0 ? { ok: true } : { ok: false, error: err(r) }; }
  // 25 (Sol r4 HIGH 4): the documented remedy, the line added before this change removed and all 20 put back on the
  // order line: saved, one Adjuvant line of 20 on its order line.
  { const { hdr, items } = payload(inv.legacyfix);
    const r = as(REP, `SELECT public.save_invoice(${lit(hdr)}, ${lit(items.filter((i) => !(i.product_id === P.adj && !i.order_item_id))
      .map((i) => (i.product_id === P.adj ? { ...i, quantity: 20, extended_cents: Math.round(i.unit_price_cents * 20) } : i)))}, 'd815-${t('legacyfix')}');`);
    out.legacyfix = { r: r.status === 0 ? { ok: true } : { ok: false, error: err(r) },
      adj: JSON.parse(scalar(`SELECT jsonb_agg(jsonb_build_array(quantity, order_item_id IS NOT NULL)) FROM public.invoice_items
        WHERE invoice_id = '${inv.legacyfix}' AND product_id = '${P.adj}';`)) };
  }
  // 26 (Sol r4 MED 6): a charge line naming a product on the order is not the new rule's to refuse (charge lines carry no
  // product; the table's own check refuses it).
  { const { hdr, items } = payload(inv.legacyfix);
    const r = as(REP, `SELECT public.save_invoice(${lit(hdr)}, ${lit([...items, { charge_type: 'freight', product_id: P.adj,
      description: 'Freight', quantity: 1, unit_price_cents: 500, extended_cents: 500, cost_cents: 0, sort_order: 20 }])}, 'd815-${t('charge')}');`);
    out.charge = r.status === 0 ? { ok: true } : { ok: false, error: err(r) }; }
  // 27 (final Sol HIGH 1): an old $30.00 order line with a $0 dollar cost and a $36.47 cents snapshot, its draft at a $0
  // cost; the rep raises it to $31.00, above the order price but under the real cost: needs an admin.
  out.zero = save(REP, inv.zero, t('zero'), { unit_price_cents: 3100, price_change_reason: 'Legacy zero cost' });
  // 28 (desk MED, Taha 2 Dec): Option A counts only products with an order-linked line ON THIS DRAFT. The first load's
  // draft bills 6 of its 10 Herbicide; the second load's draft (Adjuvant only) adding the other 4 Herbicide is refused
  // by the delivery cap (a delivery's invoice bills only what that delivery carried, 20261010120000), never by
  // Option A. The same second draft adding 2 Adjuvant (it has an Adjuvant order line) on another line: Option A.
  out.perload = { trim: save(REP, load1, t('perload-trim'), { quantity: 6 }) };
  out.perload.herb = save(REP, load2, t('perload-herb'), {}, [{ product_id: P.herb, description: 'Billed on this load', quantity: 4,
    unit_price_cents: 4500, extended_cents: 18000, cost_cents: 0, sort_order: 9, unit_size: 'gal' }]);
  out.perload.adj = save(REP, load2, t('perload-adj'), {}, [{ product_id: P.adj, description: 'Added', quantity: 2,
    unit_price_cents: 900, extended_cents: 1800, cost_cents: 500, sort_order: 10, unit_size: 'gal', price_change_reason: 'Split' }],
    { quantity: 18 });
  // 16 (Sol r1 HIGH 2): an old order line with no dollar cost (0) but the draft keeps $36.47; today's cost falls to
  // $30.00. The rep's $35.00 is under the kept cost. Last in the phase: it changes today's cost.
  psql(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE public.order_items SET cost_per_unit = 0 WHERE id = '${b.legacy.herb}'; COMMIT;`);
  setCost(P.herb, '30.00', t('fall'));
  out.legacy = save(REP, inv.legacy, t('legacy'), { unit_price_cents: 3500, price_change_reason: 'Legacy line' });
  // 14: who reads the log.
  out.read = { rep: countAs(REP, `entity_id = '${inv.raise}'`),
    admin: countAs(ADMIN, `entity_id = '${inv.raise}' AND new_values->>'kind' = 'price_change'`) };
  return out;
}

function show(label, r) {
  const e = (x) => (x.ok ? 'saved' : `refused ${x.error.slice(0, 70)}`);
  console.log(`[d815] ${label} delivered draft: Herbicide ${r.delivered.price} at cost ${r.delivered.cost}`);
  console.log(`[d815] ${label} 1 raise $42 + reason: ${e(r.raise.r)}; line ${JSON.stringify(r.raise.line)}; log ${JSON.stringify(r.raise.logs.map(({ description, ...l }) => l))}`);
  console.log(`[d815] ${label} 2 raise $42, no reason: ${e(r.noreason.r)}; nothing written ${r.noreason.same}`);
  console.log(`[d815] ${label} 3 raise $41 + reason: ${e(r.raise41.r)}; line ${JSON.stringify(r.raise41.line)}`);
  console.log(`[d815] ${label} 4 down $39: no reason ${e(r.down.none)} | reason ${e(r.down.reason)}; logs ${r.down.logs.length}`);
  console.log(`[d815] ${label} 5 rep $35 + reason: ${e(r.drop.r)}; nothing written ${r.drop.same}`);
  console.log(`[d815] ${label} 6 office: $35 ${e(r.office.drop)} | $42 ${e(r.office.raise)}; logs ${JSON.stringify(r.office.logs.map((l) => l.role))}`);
  console.log(`[d815] ${label} 7 admin $35: no below-cost reason ${e(r.admin.none)} | approved ${e(r.admin.approved)}; approvals ${JSON.stringify(r.admin.approvals)}; logs ${r.admin.logs.length}`);
  console.log(`[d815] ${label} 8 back to $40, no reason: ${e(r.back)}; logs ${JSON.stringify(r.backLogs.map((l) => [l.old, l.new, l.reason]))}`);
  console.log(`[d815] ${label} 9 note re-save ${e(r.resave)}; logs ${r.resaveLogs}`);
  console.log(`[d815] ${label} 10 two loads: first ${e(r.two.r)}; second draft ${JSON.stringify(r.two.second)}`);
  console.log(`[d815] ${label} 11 replay: ${e(r.raise.replay)}; logs ${r.raise.replayLogs}`);
  console.log(`[d815] ${label} 12 reason hidden in notes: ${e(r.hidden)}`);
  console.log(`[d815] ${label} 13 added Adjuvant line: ${e(r.added.add)} (nothing written ${r.added.same}); order line reprice ${e(r.added.reprice)}; logs ${JSON.stringify(r.added.logs.map((l) => [l.old, l.new, l.reason]))}; ${r.added.post}, return ${r.added.ret}; credit ${JSON.stringify(r.added.credit)} (line ${r.added.line})`);
  console.log(`[d815] ${label} 15 $30.00 order line raised to $31.00 (kept $36.47): ${e(r.h1)}`);
  console.log(`[d815] ${label} 16 old $0 order line, draft keeps $36.47, today $30.00, rep $35.00: ${e(r.legacy)}`);
  console.log(`[d815] ${label} 17 id in capitals, raise with no reason: ${e(r.upper)}`);
  for (const k of ['retdown', 'retup']) console.log(`[d815] ${label} 19 ${k}: save ${e(r[k].save)}, ${r[k].post}, return ${r[k].ret}; credit ${JSON.stringify(r[k].credit)} (line ${r[k].line})`);
  console.log(`[d815] ${label} 18 stale view: first ${e(r.stale.first)} | second ${e(r.stale.second)}; line ${r.stale.line.price}`);
  console.log(`[d815] ${label} 20 another rep, wrong loaded price ${e(r.scope.wrong)} | right ${e(r.scope.right)}`);
  console.log(`[d815] ${label} 21 linked line dropped, product re-added at $40: ${e(r.remove.readd)}; nothing written ${r.remove.same}; line ${JSON.stringify(r.remove.line)}`);
  console.log(`[d815] ${label} 24 line added before d8/15: note ${e(r.legacyadd.note)} | reprice ${e(r.legacyadd.reprice)} | quantity ${e(r.legacyadd.qty)}`);
  console.log(`[d815] ${label} 25 old added line removed, 20 back on the order line: ${e(r.legacyfix.r)}; Adjuvant ${JSON.stringify(r.legacyfix.adj)}`);
  console.log(`[d815] ${label} 26 a charge line naming a product on the order: ${e(r.charge)}`);
  console.log(`[d815] ${label} 27 legacy $0 cost, $30.00 line raised to $31.00 (snapshot $36.47): ${e(r.zero)}`);
  console.log(`[d815] ${label} 28 per load: first draft to 6 ${e(r.perload.trim)} | second draft adds 4 Herbicide ${e(r.perload.herb)} | adds 2 Adjuvant ${e(r.perload.adj)}`);
  console.log(`[d815] ${label} 23 old tab: raise ${e(r.oldtab.raise)} | $40 back after $42 ${e(r.oldtab.back)} (line ${r.oldtab.line.price}) | note ${e(r.oldtab.note)}`);
  console.log(`[d815] ${label} 14 log read: rep ${r.read.rep}, admin ${r.read.admin}`);
}

/** What every phase shares. */
function assertSame(r, when) {
  assert.deepEqual([r.delivered.price, r.delivered.cost, r.delivered.linked], [4000, 3647, true], `${when}: the draft bills $40.00 at the kept $36.47`);
  assert.equal(r.raise.r.ok, true, `${when}: raise ${r.raise.r.error}`);
  assert.deepEqual([r.raise.line.price, r.raise.line.cost, r.raise.line.linked], [4200, 3647, true], `${when}: $42.00 on its order line at $36.47`);
  assert.equal(r.raise.replay.ok, true, `${when}: replay ${r.raise.replay.error}`);
  assert.match(r.drop.r.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: the rep's $35.00 needs an admin`);
  assert.doesNotMatch(r.drop.r.error, /locked_unit_cost_cents|cost/, `${when}: the rep sees no cost`);
  assert.equal(r.drop.same, true, `${when}: the rep's refusal wrote nothing`);
  assert.match(r.office.drop.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: Office's $35.00 needs an admin`);
  assert.doesNotMatch(r.office.drop.error, /locked_unit_cost_cents/, `${when}: Office sees no cost`);
  assert.equal(r.office.raise.ok, true, `${when}: Office raise ${r.office.raise.error}`);
  assert.equal(r.admin.approved.ok, true, `${when}: the admin saves $35.00 with an approval: ${r.admin.approved.error}`);
  assert.deepEqual([r.admin.line.price, r.admin.line.cost], [3500, 3647], `${when}: $35.00 on the kept cost`);
  assert.equal(r.resave.ok, true, `${when}: note re-save ${r.resave.error}`);
  assert.equal(r.two.r.ok, true, `${when}: first load reprice ${r.two.r.error}`);
  assert.deepEqual([r.two.second.price, r.two.second.extended], [4000, 24000], `${when}: the second load bills $40.00 (A4 carry-over)`);
  assert.equal(r.added.reprice.ok, true, `${when}: the Adjuvant order line's reprice ${r.added.reprice.error}`);
  assert.deepEqual([r.added.post, r.added.ret, r.added.credit.cents, r.added.credit.sources], ['posted', 'credited', 1800, [r.added.line]],
    `${when}: the return of 2 repriced Adjuvant credits the billed $18.00 from its order line`);
  assert.equal(r.legacyadd.note.ok, true, `${when}: a note-only save keeps a line added before d8/15 ${r.legacyadd.note.error}`);
  assert.equal(r.legacyfix.r.ok, true, `${when}: removing the old added line and putting 20 back on the order line saves ${r.legacyfix.r.error}`);
  assert.deepEqual(r.legacyfix.adj, [[20, true]], `${when}: one Adjuvant line of 20 on its order line`);
  assert.doesNotMatch(r.charge.error ?? '', /^PRODUCT_ALREADY_ON_ORDER/, `${when}: a charge line is not refused by the order-product rule`);
  assert.match(r.zero.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: a raise under the real $36.47 cost needs an admin though the line's dollar cost is $0 (final Sol HIGH 1)`);
  assert.doesNotMatch(r.zero.error, /locked_unit_cost_cents/, `${when}: the rep sees no cost`);
  assert.equal(r.perload.trim.ok, true, `${when}: the first load's draft bills 6 ${r.perload.trim.error}`);
  assert.match(r.perload.herb.error ?? '', /^DELIVERY_INVOICE_EXCEEDS_DELIVERED/,
    `${when}: a product this load did not carry is refused by the delivery cap, not Option A (desk MED)`);
  assert.match(r.h1.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: a raise still under the kept cost needs an admin`);
  assert.equal(r.stale.first.ok, true, `${when}: first view ${r.stale.first.error}`);
  assert.equal(r.read.rep, 0, `${when}: a rep reads no audit row`);
  for (const k of ['wrong', 'right']) {
    assert.match(r.scope[k].error ?? '', /^INVOICE_SCOPE_DENIED/, `${when}: another rep's save (${k} loaded price) is refused for scope first (Sol r2 HIGH 2)`);
  }
  assert.equal(r.scope.line.price, 4000, `${when}: the other rep changed nothing`);
  assert.equal(r.remove.raise.ok, true, `${when}: remove case raise ${r.remove.raise.error}`);
  assert.match(r.remove.readd.error ?? '', /^(GENERATED_INVOICE_LINEAGE_LINE_REQUIRED|PRODUCT_ALREADY_ON_ORDER)/, `${when}: an order-linked line cannot be dropped and re-added (Sol r2 HIGH 4)`);
  assert.equal(r.remove.same, true, `${when}: the refused drop wrote nothing`);
  assert.deepEqual([r.remove.line.price, r.remove.line.linked], [4200, true], `${when}: the line keeps its order line and $42.00`);
  assert.equal(r.oldtab.newer.ok, true, `${when}: the newer screen saves ${r.oldtab.newer.error}`);
  assert.equal(r.oldtab.note.ok, true, `${when}: a note-only save from an old tab saves ${r.oldtab.note.error}`);
}
/** Before the candidate (BEFORE and ROLLBACK): no reason, no log, judged against today's cost. */
function assertBroken(r, when) {
  assertSame(r, when);
  assert.equal(r.raise.logs.length, 0, `${when}: nothing is logged`);
  assert.equal(r.noreason.r.ok, true, `${when}: a raise saves with no reason`);
  assert.match(r.raise41.r.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: a raise to $41.00 asks for an admin (today's $41.47)`);
  assert.match(r.down.none.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: $39.00 asks for an admin`);
  assert.match(r.admin.none.error ?? '', /^BELOW_COST_REASON_REQUIRED:.*"locked_unit_cost_cents": 4147/, `${when}: judged against today's cost`);
  // Before: the line left its order line in the rebuild, was judged on insert and again when its order line was put back.
  assert.ok(r.admin.approvals.length >= 1 && r.admin.approvals.every(([cost, price]) => cost === 4147 && price === 3500),
    `${when}: approval logged against today's cost: ${JSON.stringify(r.admin.approvals)}`);
  assert.equal(r.hidden.ok, true, `${when}: a raise with the reason only in its notes saves`);
  assert.match(r.back.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: putting the booked $40.00 back asks for an admin (today's $41.47)`);
  assert.equal(r.added.add.ok, true, `${when}: a line added for a product on the order saves`);
  assert.equal(r.added.logs.length, 0, `${when}: nothing is logged`);
  assert.equal(r.legacyadd.reprice.ok, true, `${when}: an added line's reprice saves`);
  assert.equal(r.legacyadd.qty.ok, true, `${when}: an added line's quantity change saves`);
  assert.equal(r.perload.adj.ok, true, `${when}: the second draft adds a line for its own order product`);
  assert.equal(r.legacy.ok, true, `${when}: the old $0 line is judged against today's $30.00 and saves at $35.00`);
  assert.equal(r.upper.ok, true, `${when}: a raise saves with no reason`);
  assert.equal(r.oldtab.raise.ok, true, `${when}: an old tab's raise saves`);
  // Before, nothing checks the old tab: its $40.00 is judged only against today's $41.47 (an admin's below-cost reason).
  assert.match(r.oldtab.back.error ?? '', /^BELOW_COST_REASON_REQUIRED:/, `${when}: an old tab's $40.00 meets only the below-cost check`);
  // 19 (#2180), asserted red: the rep cannot lower the line before ($39.00 is judged against today's $41.47), so the return
  // credits the $40.00 order price. A raise already kept its order line through 20270106100000's restore.
  assert.match(r.retdown.save.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, `${when}: the rep's $39.00 needs an admin`);
  assert.deepEqual([r.retdown.post, r.retdown.ret, r.retdown.credit.cents, r.retdown.credit.sources], ['posted', 'credited', 8000, [r.retdown.line]],
    `${when}: the return credits the $40.00 order price`);
  assert.equal(r.retup.save.ok, true, `${when}: retup ${r.retup.save.error}`);
  assert.deepEqual([r.retup.ret, r.retup.credit.cents, r.retup.credit.sources], ['credited', 8400, [r.retup.line]],
    `${when}: a raise was already credited at the billed price`);
}
function assertFixed(r) {
  assertSame(r, 'AFTER');
  assert.deepEqual(r.raise.logs.map(({ description, ...l }) => l), [{ actor: REP, role: 'sales_rep', old: 4000, new: 4200, booked: 4000,
    reason: 'Volume price, 10+ gal', impact: 2000 }], 'one log row: who, old, new, booked and why');
  assert.match(r.raise.logs[0].description, /^Price changed on .*: \$40\.00 to \$42\.00 \(booked at \$40\.00\)\. Reason: Volume price, 10\+ gal$/);
  assert.equal(r.raise.replayLogs, 1, 'a replay logs nothing more');
  assert.equal(r.back.ok, true, `back to booked: ${r.back.error}`);
  assert.equal(r.resaveLogs, 1, 'a note-only re-save logs nothing');
  assert.deepEqual(r.backLogs.slice(1).map((l) => [l.old, l.new, l.booked, l.reason]), [[4200, 4000, 4000, null]],
    'a price put back to booked needs no reason and is logged');
  assert.match(r.noreason.r.error ?? '', /^PRICE_CHANGE_REASON_REQUIRED:/, 'a raise with no reason is refused');
  assert.doesNotMatch(r.noreason.r.error, /cost/, 'the refusal carries no cost');
  assert.match(r.noreason.r.error, /"booked_price_cents": 4000/, 'the refusal names the booked price');
  assert.equal(r.noreason.same, true, 'the refusal wrote nothing');
  assert.equal(r.raise41.r.ok, true, `a raise to $41.00 saves: ${r.raise41.r.error}`);
  assert.deepEqual([r.raise41.line.price, r.raise41.line.cost, r.raise41.line.linked], [4100, 3647, true]);
  assert.match(r.down.none.error ?? '', /^PRICE_CHANGE_REASON_REQUIRED:/, 'a lower price needs a reason too (decision 15)');
  assert.equal(r.down.reason.ok, true, `$39.00 with a reason saves on the kept cost: ${r.down.reason.error}`);
  assert.deepEqual(r.down.logs.map((l) => [l.old, l.new, l.reason, l.impact]), [[4000, 3900, 'Damaged jugs', -1000]]);
  assert.deepEqual(r.office.logs.map((l) => l.role), ['office'], 'Office is logged as Office');
  assert.match(r.admin.none.error ?? '', /^BELOW_COST_REASON_REQUIRED:.*"locked_unit_cost_cents": 3647/, 'judged against the kept $36.47 (Q1)');
  assert.deepEqual(r.admin.approvals, [[3647, 3500]], 'the approval is logged once, at the kept cost');
  assert.equal(r.admin.logs.length, 1, "the admin's price change is logged");
  assert.match(r.hidden.error ?? '', /^PRICE_CHANGE_REASON_REQUIRED:/, 'a reason only in the notes or description does not count');
  assert.equal(r.read.admin, 2, 'the admin reads the raise and the change back');
  assert.match(r.added.add.error ?? '', /^PRODUCT_ALREADY_ON_ORDER:/, 'a line added for a product on the order is refused (Option A)');
  assert.equal(r.added.same, true, 'the refusal wrote nothing');
  assert.deepEqual(r.added.logs.map((l) => [l.old, l.new, l.booked, l.reason]), [[800, 900, 800, 'Adjuvant volume']],
    "the order line's own reprice is logged");
  assert.match(r.legacyadd.reprice.error ?? '', /^PRODUCT_ALREADY_ON_ORDER:/, 'a line added before d8/15 cannot be repriced');
  assert.match(r.legacyadd.qty.error ?? '', /^PRODUCT_ALREADY_ON_ORDER:/, 'nor can its quantity change (Sol r4 HIGH 3)');
  assert.match(r.perload.adj.error ?? '', /^PRODUCT_ALREADY_ON_ORDER:/, 'a draft cannot add a line for a product it has an order line for');
  assert.match(r.legacy.error ?? '', /^BELOW_COST_ADMIN_REQUIRED:/, 'judged against the $36.47 the draft keeps (Sol r1 HIGH 2)');
  assert.match(r.upper.error ?? '', /^PRICE_CHANGE_REASON_REQUIRED:/, 'any id spelling is checked (Sol r1 HIGH 3)');
  assert.match(r.stale.second.error ?? '', /^INVOICE_PRICE_STALE:/, 'a save from an older view is refused (Sol r1 HIGH 5)');
  assert.equal(r.stale.line.price, 4200, 'the newer price stays');
  assert.match(r.oldtab.raise.error ?? '', /^INVOICE_SCREEN_OUT_OF_DATE:/, 'a price change from an older screen is refused (Sol r2 HIGH 6)');
  assert.equal(r.oldtab.same, true, 'the old-tab refusal wrote nothing');
  assert.match(r.oldtab.back.error ?? '', /^INVOICE_SCREEN_OUT_OF_DATE:/, 'an old tab cannot put $40.00 back over $42.00');
  assert.equal(r.oldtab.line.price, 4200, 'the newer $42.00 stays');
  for (const [k, cents] of [['retdown', 3900], ['retup', 4200]]) {
    assert.equal(r[k].save.ok, true, `${k}: ${r[k].save.error}`);
    assert.equal(r[k].post, 'posted', `${k}: post`);
    assert.equal(r[k].ret, 'credited', `${k}: the return of a repriced line is credited (#2180)`);
    assert.deepEqual([r[k].credit.cents, r[k].credit.sources], [2 * cents, [r[k].line]],
      `${k}: the credit is the billed cents and names the posted line (#2180)`);
  }
}

let appliedHere = false;
try {
  if (!REUSE) { buildContainer({ stopBefore: CANDIDATE }); seedUsers(); }
  assert.deepEqual(bodies(), OLD, 'the database must start with the reviewed bodies');
  // The covering chains look for what a staging copy has: a second admin and rep, customers, priced products. Office.
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${SECOND_ADMIN}', 'd815-admin2@example.invalid', '{"full_name":"[D815] Second Admin","role":"admin"}'::jsonb),
    ('${SECOND_REP}', 'd815-rep2@example.invalid', '{"full_name":"[D815] Second Rep","role":"sales_rep"}'::jsonb),
    ('${OFFICE}', 'd815-office@example.invalid', '{"full_name":"[D815] Office","role":"office"}'::jsonb)
    ON CONFLICT (id) DO NOTHING;
    BEGIN; SET LOCAL session_replication_role = replica; UPDATE public.profiles SET role = 'office', is_active = true WHERE id = '${OFFICE}'; COMMIT;`);
  assert.equal(scalar(`SELECT role FROM public.profiles WHERE id = '${OFFICE}';`), 'office', 'the Office user must land as office');
  if (scalar(`SELECT count(*) FROM public.products WHERE product_name LIKE '[D815 base]%';`) === '0') {
    asAdmin(`INSERT INTO public.customers (farm_name) VALUES ('[D815 base] Farm 1'), ('[D815 base] Farm 2'), ('[D815 base] Farm 3');`);
    for (const k of ['1', '2']) {
      const id = randomUUID();
      asAdmin(`INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
          VALUES ('${id}', '[D815 base] Product ${k}', 'gal', 'liquid', 'Gal');
        INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
          VALUES ('${id}', 'Main Warehouse', 1000, 0, 'Gal');`);
      setCost(id, '6.00', `base-${k}-${RUN}`);
    }
  }

  if (RED) {
    const red = runAll('after');
    show('RED (candidate not applied)', red);
    console.log(`[d815] RED chain ${OWN_CHAIN}: ${chain(OWN_CHAIN)}`);
    assertFixed(red);
    throw new Error('RED run passed without the candidate');
  }

  const ownBefore = chain(OWN_CHAIN);
  console.log(`[d815] BEFORE chain ${OWN_CHAIN}: ${ownBefore}`);
  assert.match(ownBefore, /SMOKE_FAIL.*\(A\) a \$42\.00 raise saved with no reason/, 'the d8/15 chain fails before the candidate');
  assert.equal(chain(OWN_CHAIN, { withCandidate: true }), 'pass', 'the d8/15 chain passes with the candidate');
  const chainsBefore = runCovering('BEFORE');
  const chainsAfter = runCovering('AFTER');
  for (const [n, r] of Object.entries(chainsAfter)) {
    if (chainsBefore[n] === 'pass') assert.equal(r, 'pass', `AFTER: ${n} passed before the candidate and fails after it`);
  }

  const before = runAll('before');
  show('BEFORE', before);
  assertBroken(before, 'BEFORE');

  docker(['cp', path.join(ROOT, 'supabase', 'migrations', CANDIDATE), `${NAME}:/tmp/d815-autocommit-${RUN}.sql`]);
  const autocommit = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-f', `/tmp/d815-autocommit-${RUN}.sql`], { allowFailure: true });
  assert.match(`${autocommit.stdout}\n${autocommit.stderr}`, /DRAFT_PRICE_REASON_PREFLIGHT: apply this file as one transaction/,
    'an autocommit apply is refused by the transaction guard');
  assert.deepEqual(bodies(), OLD, 'the refused autocommit apply changed nothing');
  const applied = applyFile(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
  assert.equal(applied.status, 0, applied.output);
  appliedHere = true;
  assert.match(applied.output, /DRAFT_PRICE_REASON_POSTFLIGHT_OK/);
  assert.deepEqual(bodies(), NEW);
  const again = applyFile(path.join(ROOT, 'supabase', 'migrations', CANDIDATE));
  assert.notEqual(again.status, 0);
  assert.match(again.output, /DRAFT_PRICE_REASON_PREFLIGHT/);
  console.log('[d815] candidate applied; an autocommit apply and a second apply are refused');

  const after = runAll('after');
  show('AFTER', after);
  assertFixed(after);
  assert.equal(chain(OWN_CHAIN), 'pass', 'the d8/15 chain passes after the candidate');
  console.log(`[d815] AFTER chain ${OWN_CHAIN}: pass`);

  const reversed = applyFile(REVERSE);
  assert.equal(reversed.status, 0, reversed.output);
  assert.match(reversed.output, /DRAFT_PRICE_REASON_REVERSE_OK/);
  appliedHere = false;
  assert.deepEqual(bodies(), OLD);
  assert.match(applyFile(REVERSE).output, /DRAFT_PRICE_REASON_REVERSE_DRIFT/, 'the reverse refuses when the candidate is not installed');
  const rolled = runAll('rollback');
  show('ROLLBACK', rolled);
  assertBroken(rolled, 'ROLLBACK');
  assert.match(chain(OWN_CHAIN), /SMOKE_FAIL/, 'the d8/15 chain fails again after the rollback');
  console.log('[d815] ROLLBACK: the old bodies are restored; the pre-d8/15 behaviour reproduces');
  console.log('DRAFT_PRICE_REASON_PROOF_PASS');
} finally {
  if (REUSE && appliedHere) {
    const undo = applyFile(REVERSE);
    if (undo.status !== 0) console.error(`[d815] cleanup could not reverse the candidate:\n${undo.output}`);
  }
  if (!REUSE) removeContainer();
}
