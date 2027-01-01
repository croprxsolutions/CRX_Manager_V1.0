#!/usr/bin/env node
/**
 * Disposable real-schema proof for field job billing, PR 2 (makes and sends back invoices):
 * supabase/migrations/20270507023000_field_job_invoices.sql.
 * Contract: docs/plans/field-application/CONTRACT-field-billing.md; expected cents: SCENARIOS.md.
 *
 * Runs every case of the preview's own proof with every migration before this one applied, in order, then applies this migration over that data: every
 * job's whole answer must be the same, and the old invoice routes must answer the same before and after. Then its own cases
 * run as the real callers (authenticated role with the caller's claims), and last every ready job left is billed and compared
 * with its preview. Invented data only.
 *
 *   FIELDBILL_CONTAINER=fbill-proof node scripts/smoke/prove-field-job-invoices-real-schema.mjs
 *
 * FIELDBILL_QUICK=1 skips the preview's cases (for working on this file; not a full proof).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';

if (!process.env.FIELDBILL_CONTAINER) throw new Error('Set FIELDBILL_CONTAINER: this proof keeps its container and resets it from a template.');
const Base = await import('./prove-field-billing-preview-real-schema.mjs');
const { H, CASES, OUT, SQL, HASH, CANDIDATE, REVERSE, say, prepareDatabase } = Base;
const { applyAsOneMessage, attempt, docker, NAME, psql, ROOT } = H;
const { prove } = await import('./field-billing-preview-proof-cases.mjs');

const QUICK = process.env.FIELDBILL_QUICK === '1';
// PR 4472 (Split Billing, on hold: 20270502120000) writes the activity feed's insert rule too. This file takes either rule, so case F2 sets that
// rule by itself. Its whole file cannot run here: 20270505100000 changed a function it checks.
const SPLIT_RULE = `ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\\_password\\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type)
              AND event_type NOT LIKE 'po\\_%'
              AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched')
              AND regexp_replace(lower(event_type), '[^a-z]', '', 'g') <> 'fieldappsplitdraftcancelled');`;
const BEFORE = path.join(ROOT, 'supabase', 'migrations', '20270505030000_field_billing_before_invoices.sql');
const BEFORE_REVERSE = path.join(ROOT, 'scripts', 'smoke', 'field-billing-before-invoices-reverse.sql');
const MINE = '20270507023000_field_job_invoices.sql';
const MINE_PATH = path.join(ROOT, 'supabase', 'migrations', MINE);
const MINE_REVERSE = path.join(ROOT, 'scripts', 'smoke', 'field-job-invoices-reverse.sql');
const SMOKE = path.join(ROOT, 'scripts', 'smoke', 'smoke-field-job-invoices.sql');
// The migrations between the preview, which prove() applies, and this one, in order.
const BETWEEN = readdirSync(path.join(ROOT, 'supabase', 'migrations')).filter((x) => x.endsWith('.sql') && x > CANDIDATE && x < MINE).sort();
// What the undo of the file before this one finds applied after itself, this file included.
const SINCE_BEFORE = [...BETWEEN.filter((x) => x > path.basename(BEFORE)), MINE].map((x) => x.replace('.sql', '')).join(', ');
const MINE_HASH = createHash('sha256').update(readFileSync(MINE_PATH, 'utf8').replaceAll('\r\n', '\n'), 'utf8').digest('hex');
const PROOF_DIR = process.env.FIELDBILL_PROOF_DIR || path.join(ROOT, '..', 'field-db-proof', '3.3-invoices');

const errorOf = (r) => (r.status === 0 ? 'applied' : (r.stderr.match(/FIELD_INVOICES_\w+[^\n]*/) ?? r.stderr.match(/FIELD_BILLING_2_\w+[^\n]*/) ?? r.stderr.match(/ERROR[^\n]*/) ?? [r.stderr.slice(0, 200)])[0].trim());
const applyMine = () => errorOf(applyAsOneMessage(MINE_PATH, { allowFailure: true }));
function runFile(file) {
  return docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: readFileSync(file, 'utf8').replaceAll('\r\n', '\n'), allowFailure: true });
}

async function cases(x) {
  const { same, caseResult, call, rpc, code, val, asFixture, nid, q, USERS, P1, P2, P3, SOLE, HALF, THIRDS, mkProduct, mkService, mkJob, tank, pass, close, spray, decide, usageLine, preview, choose, chooseExpr, codes,
    X, Y, SVC, XLINE, std, ADMIN, REP, REP2, APP, DENIED_REP, INACTIVE_ADMIN, revision, saveExpr, raceInOrder, attemptAnon, TUE, WED, THU } = x;
  const text = (raw) => raw.split('|').slice(1).join('|');
  const said = (race) => race.results.map((r) => { const m = /RACE_RESULT\|(ok|error)\|([^\n]*)/.exec(r.stderr); return m ? (m[1] === 'ok' ? 'ok' : m[2].split(':')[0]) : `no answer ${r.stderr.slice(0, 200)}`; });
  const sql = (expression) => `SELECT ${expression} INTO r;`;
  const makeExpr = (J, state, reason = null, key = `make-${nid()}`) => `public.invoice_field_job('${J.job}'::uuid,${state === null ? 'NULL' : q(state)},${reason === null ? 'NULL' : q(reason)},${key === null ? 'NULL' : q(key)})`;
  // A sales rep first saves each job screen price as this job's price, one click each (R9).
  const savePrices = (J) => { for (const l of preview(J, REP).lines.filter((e) => e.below_cost === null)) choose(J, 'price', l.product_id, String(l.unit_price_cents), null, REP); return J; };
  const make = (J, { actor = ADMIN, reason = null, key } = {}) => (actor === ADMIN || savePrices(J)) && call(actor, makeExpr(J, preview(J, actor).state, reason, key), `make ${J.job}`);
  const tryMake = (J, { actor = ADMIN, reason = null, key, state } = {}) => rpc(actor, makeExpr(J, state ?? preview(J).state, reason, key));
  const look = (J, actor = ADMIN) => call(actor, `public.get_field_job_invoices('${J.job}'::uuid)`, `look ${J.job}`);
  const backExpr = (J, set, reason = 'wrong tank amount', key = `back-${nid()}`) => `public.return_field_job_invoices('${J.job}'::uuid,'${set.invoice_group_id}'::uuid,${q(set.group_state)},${reason === null ? 'NULL' : q(reason)},${key === null ? 'NULL' : q(key)})`;
  const back = (J, actor = ADMIN) => call(actor, backExpr(J, look(J, actor).set), `send back ${J.job}`);
  const tryBack = (J, { actor = ADMIN, set, reason, key } = {}) => rpc(actor, backExpr(J, set ?? look(J).set ?? { invoice_group_id: nid(), group_state: 'none' }, reason, key));
  // The setting's own last change, as the admin's screen read it. (The older two-argument form is for the failing-first run.)
  const seenDate = () => val("SELECT updated_at::text FROM public.app_settings WHERE setting_key='field_billing_start_date';");
  const dateExpr = (day, key = `date-${nid()}`, seen = seenDate()) => `public.set_field_billing_start_date(${day ? `'${day}'::date` : 'NULL'},${
    val("SELECT (to_regprocedure('public.set_field_billing_start_date(date,text)') IS NULL)::text;") === 'true' ? `${seen ? `'${seen}'::timestamptz` : 'NULL'},` : ''}${q(key)})`;
  const setDate = (day, actor = ADMIN, key, seen) => rpc(actor, dateExpr(day, key, seen));
  const dropReceipt = (key) => psql(`DELETE FROM public.idempotency_keys WHERE idempotency_key='${key}';`);
  const live = (J) => val(`SELECT count(*) FROM public.invoices WHERE job_id='${J.job}' AND status NOT IN ('voided','cancelled') AND deleted_at IS NULL;`);
  const statusOf = (J) => val(`SELECT status||COALESCE(CASE WHEN invoice_id IS NOT NULL THEN ' linked' END,'') FROM public.jobs WHERE id='${J.job}';`);
  // Everything billing writes, counted: a refused or failed call must leave all of it as it was.
  const footprint = () => val(`SELECT concat_ws('/',(SELECT count(*) FROM public.invoices),(SELECT count(*) FROM public.invoice_items),(SELECT count(*) FROM public.invoice_shares),(SELECT count(*) FROM public.commissions),
    (SELECT count(*) FROM public.field_job_billings),(SELECT count(*) FROM public.financial_audit_log),(SELECT count(*) FROM public.activity_feed),(SELECT count(*) FROM public.below_cost_approvals),
    (SELECT count(*) FROM public.application_records WHERE invoice_id IS NOT NULL),(SELECT count(*) FROM public.jobs WHERE status='invoiced'));`);
  const stock = () => val(`SELECT md5(concat_ws('|',(SELECT string_agg(i::text,',' ORDER BY i.id) FROM public.inventory i),(SELECT string_agg(h::text,',' ORDER BY h.id) FROM public.inventory_holds h),
    (SELECT string_agg(t::text,',' ORDER BY t.id) FROM public.inventory_transactions t)));`);
  const startFix = (J) => call(ADMIN, `public.start_field_job_correction('${J.job}'::uuid,'tank read again','start-${nid()}')`, 'start').correction_id;
  const finishFix = (J, fix) => rpc(ADMIN, `public.finish_field_job_correction('${J.job}'::uuid,'${fix}'::uuid,'finish-${nid()}')`);
  const fixTank = (J, load, product, amount) => call(ADMIN, `public.correct_field_load('${load}'::uuid,'${revision(load)}'::uuid,'read again',${q(JSON.stringify([{ product_id: product, amount, unit: 'gal', job_id: J.job, job_chemical_id: J.lines[0] }]))}::jsonb,'fix-${nid()}')`, 'fix tank');
  const oneProduct = ({ acres = 10, split = SOLE, price = 1000, cost, ...extra } = {}) => { const product = mkProduct(cost === undefined ? {} : { cost }); const J = mkJob({ fields: [{ acres, split }], recipe: [{ product, rate: 1, price }], ...extra }); return { product, J, acres }; };
  const ready = (opts) => { const j = oneProduct(opts); spray(j.J, [j.acres]); return j; };
  // The invoices, payer by payer and line by line, in the preview's own shape.
  const wantedShape = (p) => JSON.stringify(p.payers.filter((y) => y.gets_invoice).map((y) => ({ c: y.customer_id, total: y.total_cents, fields: y.fields.map((f) => f.field_name).sort(),
    lines: y.lines.map((l) => [l.kind === 'service' ? 'service' : l.customer_supplied ? `${l.name} (customer supplied)` : l.product_id, Number(l.quantity), l.unit_price_cents, l.amount_cents].join(' ')).sort() })).sort((a, b) => (a.c < b.c ? -1 : 1)));
  const writtenShape = (J) => {
    const rows = JSON.parse(val(`SELECT COALESCE(jsonb_agg(jsonb_build_object('c',i.customer_id,'total',i.total_amount_cents,'fields',to_jsonb(i.field_names),'lines',(SELECT jsonb_agg(jsonb_build_object('n',CASE WHEN ii.is_application_fee THEN 'service'
        WHEN ii.product_id IS NULL THEN ii.description ELSE ii.product_id::text END,'q',ii.quantity,'p',ii.unit_price_cents,'a',ii.extended_cents)) FROM public.invoice_items ii WHERE ii.invoice_id=i.id)) ORDER BY i.customer_id),'[]'::jsonb)
      FROM public.invoices i WHERE i.job_id='${J.job}' AND i.status='unposted' AND i.deleted_at IS NULL;`));
    return JSON.stringify(rows.map((r) => ({ c: r.c, total: r.total, fields: [...r.fields].sort(), lines: r.lines.map((l) => [l.n, Number(l.q), l.p, l.a].join(' ')).sort() })));
  };
  const writtenTotals = (J) => { const m = Object.fromEntries(val(`SELECT COALESCE(string_agg(customer_id||'='||total_amount_cents,','),'') FROM public.invoices WHERE job_id='${J.job}' AND status IN ('unposted','posted','overdue','paid') AND deleted_at IS NULL;`).split(',').filter(Boolean).map((r) => r.split('=')));
    return `${Object.values(m).reduce((s, n) => s + Number(n), 0)}: ${[P1, P2, P3].map((c) => m[c] ?? '-').join('/')}`; };
  const jobOf = (job) => ({ job });
  // The invoice screen's own save (InvoiceDetail.tsx): a rate or acres of 0 goes back as none, lines are numbered from 0, and only an
  // admin's screen has costs. change: fields for every line, or a function that gives one line its fields.
  // seen: the invoice as a screen opened it, with the version it then sends (a tank-stock job's invoice only).
  const openInvoiceScreen = (inv) => JSON.parse(val(`SELECT jsonb_build_object('i',jsonb_build_object('id',i.id,'customer_id',i.customer_id,'invoice_type',i.invoice_type,'status',i.status,'season',i.season,'salesman_id',i.salesman_id,'invoice_date',i.invoice_date,
        'payment_terms',i.payment_terms,'due_date',NULL,'purchase_order_ref',i.purchase_order_ref,'header_notes',i.header_notes,'footer_notes',i.footer_notes)
        ||CASE WHEN (SELECT j.stock_path FROM public.jobs j WHERE j.id=i.job_id)='batch' THEN jsonb_build_object('expected_version',public._invoice_post_version(i.id)) ELSE '{}'::jsonb END,
      'l',(SELECT jsonb_agg(to_jsonb(ii) ORDER BY ii.sort_order) FROM public.invoice_items ii WHERE ii.invoice_id=i.id)) FROM public.invoices i WHERE i.id='${inv}';`));
  // change may also be a function that returns the whole list, given as { all: (lines) => lines }.
  const screenSave = (uid, now, header = {}, change = {}, key = `save-${nid()}`) => {
    const kept = ['id', 'order_item_id', 'product_id', 'vendor', 'description', 'quantity', 'unit_price_cents', 'extended_cents', 'unit_size', 'notes', 'rate_unit', 'total_applied', 'total_applied_unit', 'total_applied_gl_lb',
      'gl_lb_unit', 'epa_registration', 'product_form', 'price_source', 'quoted_price_cents', 'charge_type'];
    const lines = now.l.map((l, n) => ({ ...Object.fromEntries(kept.map((k) => [k, l[k] ?? null])), cost_cents: uid === ADMIN ? l.cost_cents : 0, sort_order: n, rate_per_acre: l.rate_per_acre || null, acres: l.acres || null,
      is_application_fee: Boolean(l.is_application_fee), ...(l.order_item_id ? { loaded_price_cents: l.unit_price_cents } : {}), ...(typeof change === 'function' ? change(l) : change.all ? {} : change) }));
    return `public.save_invoice(${q(JSON.stringify({ ...now.i, ...header }))}::jsonb,${q(JSON.stringify(change.all ? change.all(lines) : lines))}::jsonb,'${key}')`;
  };
  // The below-cost list is asked at the end of the save, so the end is part of the answer.
  const runSave = (uid, expr) => attempt(uid, `SET LOCAL ROLE authenticated; v:=${expr}::text; SET CONSTRAINTS ALL IMMEDIATE; RESET ROLE;`, { commit: true });
  // The field application invoice screen's two header saves.
  const sideSaves = (uid, ids) => { const list = `ARRAY[${ids.map((i) => `'${i}'`).join(',')}]::uuid[]`; return [
    `public.update_field_app_invoice_billing(${list},'PO-9',NULL,'side note',NULL,'side footer','side internal',${q(JSON.stringify({ [ids[0]]: { amount_cents: 77, date: '2026-12-31' } }))}::jsonb,'${uid}'::uuid,'side-b-${nid()}')`,
    `public.update_field_app_applied_info(${list},'NW','71','Someone','${uid}'::uuid,'side-a-${nid()}',p_diluent_rate_gpa=>12,p_update_diluent=>true)`].map((e) => rpc(uid, e)); };
  const saveInvoice = (uid, inv, header = {}, change = {}, seen = openInvoiceScreen(inv)) => code(runSave(uid, screenSave(uid, seen, header, change)));

  // -----------------------------------------------------------------------------------------------------------------
  // The old routes and every job's answer, before and after the migration.
  // -----------------------------------------------------------------------------------------------------------------
  // Commission rows are numbered at random; here the split's first name gets the later number, as it does half the time.
  const lastFirst = (job) => asFixture(`UPDATE public.commissions SET id=(CASE WHEN recipient_user_id='${REP}' THEN 'f' ELSE '0' END||substr(id::text,2))::uuid WHERE job_id='${job}';`);
  const oldRoutes = () => {
    const product = mkProduct({ price: 20, cost: 8 }); const service = mkService();
    const J = mkJob({ fields: [{ acres: 10, split: HALF }, { acres: 5, split: SOLE }], recipe: [{ product, rate: 1, price: 2000, cost: 800 }], service, shares: [{ field: 0, customer: P1, pct: 50 }, { field: 0, customer: P2, pct: 50 }, { field: 1, customer: P1, pct: 100 }] });
    asFixture(`UPDATE public.jobs SET status='completed', stock_path='at_completion', commission_split='{"splits":[{"recipient":"[UNDO] Rep","recipient_user_id":"${REP}","percentage":100}]}'::jsonb WHERE id='${J.job}'; UPDATE public.job_chemicals SET quantity=15 WHERE job_id='${J.job}';`);
    const moved = code(rpc(ADMIN, `public.transfer_job_to_invoice('${J.job}'::uuid,'${ADMIN}'::uuid,'old-${nid()}')`)); if (moved !== 'ok') say(`old transfer: ${rpc(ADMIN, `public.transfer_job_to_invoice('${J.job}'::uuid,'${ADMIN}'::uuid,'old-${nid()}')`).slice(0, 300)}`);
    // The whole result but ids, numbers and times.
    const made = val(`SELECT COALESCE(string_agg(((to_jsonb(i) - ARRAY['id','invoice_number','created_at','updated_at','job_id','invoice_group_id','application_service_id','field_names','post_version']) || jsonb_build_object(
        'lines',(SELECT jsonb_agg(to_jsonb(l) - ARRAY['id','invoice_id','product_id','description','created_at','updated_at','epa_registration'] ORDER BY l.sort_order) FROM public.invoice_items l WHERE l.invoice_id=i.id),
        'shares',(SELECT jsonb_agg(to_jsonb(s) - ARRAY['id','invoice_id','created_at','updated_at']) FROM public.invoice_shares s WHERE s.invoice_id=i.id),
        'commissions',(SELECT jsonb_agg(to_jsonb(c) - ARRAY['id','invoice_id','job_id','created_at','updated_at']) FROM public.commissions c WHERE c.invoice_id=i.id)))::text, ' @@ ' ORDER BY i.customer_id),'none') FROM public.invoices i WHERE i.job_id='${J.job}';`);
    const money = JSON.stringify([code(rpc(ADMIN, `public.post_invoice('${val(`SELECT id FROM public.invoices WHERE job_id='${J.job}' ORDER BY customer_id LIMIT 1;`)}'::uuid,'x','p-${nid()}')`)), statusOf(J)]);
    // The other payer's draft, saved again by its maker with its product line at another price.
    const draft = val(`SELECT id FROM public.invoices WHERE job_id='${J.job}' ORDER BY customer_id DESC LIMIT 1;`);
    const sale = (actor, price, reason) => { asFixture(`UPDATE public.invoices SET created_by='${actor}' WHERE id='${draft}';`);
      const r = attempt(actor, `SET LOCAL ROLE authenticated; SELECT jsonb_build_object('id',i.id,'customer_id',i.customer_id,'invoice_type',i.invoice_type,'status',i.status,'season',i.season,'invoice_date',i.invoice_date) INTO r FROM public.invoices i WHERE i.id='${draft}'; RESET ROLE;
        SELECT jsonb_agg(to_jsonb(ii) || CASE WHEN ii.product_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('unit_price_cents',${price},'extended_cents',round(ii.quantity*${price})) END ${reason ? `|| jsonb_build_object('below_cost_reason',${q(reason)})` : ''}) INTO r2 FROM public.invoice_items ii WHERE ii.invoice_id='${draft}';
        SET LOCAL ROLE authenticated; PERFORM public.save_invoice(r,r2,'sale-${nid()}'); SET CONSTRAINTS ALL IMMEDIATE; RESET ROLE; v:='saved';`);
      return r.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID').replace(/Product \w+/g, 'Product').replace(/"shown": "\w+"/, '"shown": "LIST"'); };
    const one = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: mkProduct({ price: 120, cost: 8 }), rate: 1, rateUnit: 'fl oz', price: 12000, cost: 800 }], service, shares: [{ field: 0, customer: P1, pct: 100 }] });
    asFixture(`UPDATE public.jobs SET status='completed', stock_path='at_completion' WHERE id='${one.job}'; UPDATE public.job_chemicals SET quantity=0.078125 WHERE job_id='${one.job}';`);
    const oneMoved = code(rpc(ADMIN, `public.transfer_job_to_invoice('${one.job}'::uuid,'${ADMIN}'::uuid,'old-${nid()}')`)); const oneInvoice = val(`SELECT id FROM public.invoices WHERE job_id='${one.job}';`);
    const oneCents = () => val(`SELECT string_agg(ii.quantity||'='||ii.extended_cents,' ' ORDER BY ii.sort_order)||' total '||max(i.total_amount_cents) FROM public.invoice_items ii JOIN public.invoices i ON i.id=ii.invoice_id WHERE i.id='${oneInvoice}';`);
    const was = oneCents(); const saved = saveInvoice(ADMIN, oneInvoice, { header_notes: 'gate code' }); const now = oneCents();
    const returned = rpc(REP, `public.transfer_invoice_to_job('${oneInvoice}'::uuid,'${REP}'::uuid,'old-${nid()}')`).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID').replace(/FB-\d+/g, 'JOB');
    // Every other kind of invoice, saved from its screen by an admin and a rep: the notes only, then one line changed. All of it is
    // compared, commissions too; their row order is set against the split's, so a cent that moves between people shows.
    const kind = (inv) => { const snap = () => val(`SELECT ((to_jsonb(i) - ARRAY['id','invoice_number','created_at','updated_at','job_id','order_id','invoice_group_id','application_service_id','field_names','post_version']) || jsonb_build_object(
        'lines',(SELECT jsonb_agg(to_jsonb(l) - ARRAY['id','invoice_id','order_item_id','product_id','description','created_at','updated_at','epa_registration'] ORDER BY l.sort_order) FROM public.invoice_items l WHERE l.invoice_id=i.id),
        'shares',(SELECT jsonb_agg(to_jsonb(s) - ARRAY['id','invoice_id','created_at','updated_at'] ORDER BY s.sort_order) FROM public.invoice_shares s WHERE s.invoice_id=i.id),
        'commissions',(SELECT jsonb_agg(to_jsonb(c) - ARRAY['id','invoice_id','job_id','order_id','created_at','updated_at'] ORDER BY c.recipient) FROM public.commissions c WHERE c.invoice_id=i.id)))::text FROM public.invoices i WHERE i.id='${inv}';`);
      const out = [snap()];
      for (const uid of [ADMIN, REP]) { asFixture(`UPDATE public.invoices SET created_by='${uid}', salesman_id=NULL WHERE id='${inv}';`);
        out.push(saveInvoice(uid, inv, { header_notes: `gate code ${uid === ADMIN}` }), snap(), saveInvoice(uid, inv, {}, (l) => (l.sort_order <= 1 && !l.order_item_id ? { unit_price_cents: l.unit_price_cents + 7, extended_cents: Math.round(l.quantity * (l.unit_price_cents + 7)) } : {})), snap()); }
      // The two header saves, by an admin and by a rep who did not make it.
      for (const uid of [ADMIN, REP2]) out.push(...sideSaves(uid, [inv]).map((r) => r.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID')), snap());
      return out; };
    const odd = mkJob({ fields: [{ acres: 10, split: HALF }], recipe: [{ product: mkProduct({ price: 20, cost: 8 }), rate: 1, price: 2001, cost: 800 }], service, shares: [{ field: 0, customer: P1, pct: 50 }, { field: 0, customer: P2, pct: 50 }] });
    asFixture(`UPDATE public.jobs SET status='completed', stock_path='at_completion', commission_split='{"splits":[{"recipient":"[UNDO] Rep","recipient_user_id":"${REP}","percentage":50},{"recipient":"[FB] Rep Two","recipient_user_id":"${REP2}","percentage":50}]}'::jsonb WHERE id='${odd.job}'; UPDATE public.job_chemicals SET quantity=10 WHERE job_id='${odd.job}';`);
    rpc(ADMIN, `public.transfer_job_to_invoice('${odd.job}'::uuid,'${ADMIN}'::uuid,'old-${nid()}')`); lastFirst(odd.job);
    const onePayer = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: mkProduct({ price: 120, cost: 8 }), rate: 1, rateUnit: 'fl oz', price: 12000, cost: 800 }], service, shares: [{ field: 0, customer: P1, pct: 100 }] });
    asFixture(`UPDATE public.jobs SET status='completed', stock_path='at_completion' WHERE id='${onePayer.job}'; UPDATE public.job_chemicals SET quantity=0.078125 WHERE job_id='${onePayer.job}';`);
    rpc(ADMIN, `public.transfer_job_to_invoice('${onePayer.job}'::uuid,'${ADMIN}'::uuid,'old-${nid()}')`);
    const plainField = nid(); const oldSale = nid(); const order = nid(); const orderLine = nid(); const drop = nid(); const sold = mkProduct({ price: 20, cost: 8 });
    asFixture(`INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,season,total_amount_cents,created_by) VALUES ('${plainField}','PF-${plainField.slice(-6)}','${P1}','field_application','draft','2026-11-20',2027,1253,'${ADMIN}');
      INSERT INTO public.invoice_items(invoice_id,product_id,description,quantity,unit_size,unit_price_cents,extended_cents,cost_cents,sort_order,acres,rate_per_acre,is_application_fee,price_source) VALUES
        ('${plainField}','${sold}','sold',0.5,'Gal',2000,1000,800,1,1,NULL,false,'manual'),('${plainField}',NULL,'service',0.2503,'acre',1000,253,0,2,1,1000,true,'tier');
      INSERT INTO public.invoice_shares(invoice_id,customer_id,customer_name,split_percentage,acres,amount_cents,is_primary,sort_order) VALUES ('${plainField}','${P1}','[FB] P1 Grower',100,1,1253,true,1);
      INSERT INTO public.orders(id,order_number,customer_id,status) VALUES ('${order}','PO-${order.slice(-6)}','${P1}','confirmed');
      INSERT INTO public.order_items(id,order_id,product_id,total_units_needed,price_per_unit,unit_size) VALUES ('${orderLine}','${order}','${sold}',10,20,'Gal');
      INSERT INTO public.deliveries(id,delivery_number,order_id,customer_id,created_by,status,completed_at) VALUES ('${drop}','PD-${drop.slice(-6)}','${order}','${P1}','${ADMIN}','completed',now());
      INSERT INTO public.delivery_items(delivery_id,order_item_id,product_id,quantity,quantity_delivered,unit_size) VALUES ('${drop}','${orderLine}','${sold}',10,10,'Gal');
      INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,season,total_amount_cents,created_by,order_id) VALUES ('${oldSale}','PS-${oldSale.slice(-6)}','${P1}','chemical_sale','draft','2026-11-20',2027,6660,'${ADMIN}','${order}');
      INSERT INTO public.invoice_items(invoice_id,order_item_id,product_id,description,quantity,unit_size,unit_price_cents,extended_cents,cost_cents,sort_order) VALUES ('${oldSale}','${orderLine}','${sold}','sold',3.3333,'Gal',2000,6660,700,1);`);
    const charge = rpc(ADMIN, `to_jsonb(public.save_invoice(${q(JSON.stringify({ customer_id: P1, invoice_type: 'misc_charge', status: 'draft', season: 2027, invoice_date: '2026-11-20' }))}::jsonb,${q(JSON.stringify([{ charge_type: 'service', description: 'trucking', quantity: 1, unit_price_cents: 2500, extended_cents: 2500, sort_order: 0 }]))}::jsonb,'charge-${nid()}'))`);
    const kinds = { 'split job invoice': kind(val(`SELECT id FROM public.invoices WHERE job_id='${odd.job}' AND customer_id='${P1}';`)), 'one-payer job invoice': kind(val(`SELECT id FROM public.invoices WHERE job_id='${onePayer.job}';`)), 'field invoice with no job': kind(plainField), 'order invoice': kind(oldSale), 'charge invoice': kind(JSON.parse(text(charge))) };
    const back1 = `${oneMoved} ${was} ${saved} ${now} ${returned} ${statusOf(one)} ${val(`SELECT status||' '||total_amount_cents FROM public.invoices WHERE id='${oneInvoice}';`)}`;
    return { moved, made, money, back1, kinds, wall: [sale(ADMIN, 900), sale(ADMIN, 700), sale(ADMIN, 700, 'match a competitor'), sale(REP, 900), sale(REP, 700), sale(REP, 700, 'match a competitor')].join('\n') };
  };
  const bodies = () => JSON.parse(val(`SELECT jsonb_object_agg(p.oid::regprocedure::text, md5(p.prosrc)||coalesce(p.proacl::text,'')||coalesce(p.proconfig::text,'')||p.prosecdef) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace;`));
  const triggers = () => JSON.parse(val(`SELECT jsonb_agg(t.tgrelid::regclass||'.'||t.tgname||':'||md5(pg_get_triggerdef(t.oid))||t.tgenabled::text ORDER BY t.tgrelid::regclass::text, t.tgname) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal;`));
  const store = (name) => psql(`CREATE TABLE public.${name} AS SELECT j.id, public._field_job_billing_answer(j.id) AS answer FROM public.jobs j; REVOKE ALL ON public.${name} FROM PUBLIC, anon, authenticated, service_role;`);
  const differ = (name) => val(`SELECT count(*)||' jobs, '||count(*) FILTER (WHERE a.answer IS DISTINCT FROM public._field_job_billing_answer(a.id))||' differ' FROM public.${name} a;`);

  // The preview's cases mark one job invoiced by hand, which no route could have done; put it back, or the apply is rightly refused.
  asFixture("UPDATE public.jobs SET status='completed' WHERE stock_path='batch' AND status='invoiced' AND invoice_id IS NULL;");
  const twoLine = std(); spray(twoLine, [49, 110, 69], { inputs: [{ product: X, amount: 58, line: twoLine.lines[0] }] }); savePrices(twoLine);
  const routesBefore = oldRoutes(); const bodiesBefore = bodies(); const triggersBefore = triggers();
  store('proof_before');
  const policyBefore = val("SELECT string_agg(polname||':'||COALESCE(pg_get_expr(polwithcheck,polrelid),''),' ' ORDER BY polname) FROM pg_policy WHERE polrelid='public.activity_feed'::regclass;");
  const feed = (type) => { const r = attempt(REP, `SET LOCAL ROLE authenticated; INSERT INTO public.activity_feed(event_type,description,performed_by) VALUES (${q(type)},'x','${REP}'); RESET ROLE; v:='wrote';`); return r.startsWith('ok|') ? 'ok' : /row-level security/.test(r) ? 'refused' : r; };
  const wallDef = Buffer.from(val("SELECT encode(convert_to(pg_get_functiondef('public._enforce_below_cost_line()'::regprocedure),'UTF8'),'hex');"), 'hex').toString('utf8');
  const refusedApply = (change, undo) => { asFixture(change); const r = applyMine(); if (r === 'applied') runFile(MINE_REVERSE); asFixture(undo); return r.replace(/^FIELD_INVOICES_PREFLIGHT: /, ''); };
  const list = "ALTER TABLE public.below_cost_approvals DROP CONSTRAINT below_cost_approvals_operation_check; ALTER TABLE public.below_cost_approvals ADD CONSTRAINT below_cost_approvals_operation_check CHECK (operation IN (";
  const known = "'create_direct_order','create_rush_order','bulk_import_order','update_order_items','price_order','save_invoice','save_quote','convert_quote_to_order','draw_down_quote','restore_quote_version','duplicate_quote','create_invoice_from_blend_ticket','field_app_grower_share'";
  same('I1', 'The apply is refused when a replaced body or the below-cost operation list is not as reviewed, or a tank-stock job is already invoiced', 'a replaced function is not the reviewed body: _enforce_below_cost_line | the below-cost operation list is not the reviewed one | a tank-stock job is already invoiced; nothing could have invoiced it',
    `${refusedApply(`${wallDef.replace('BELOW_COST_TRIGGER_TABLE_INVALID', 'BELOW_COST_OTHER')};`, `${wallDef};`)} | ${refusedApply(`${list}${known},'later_operation'));`, `${list}${known}));`)} | ${refusedApply(`UPDATE public.jobs SET status='invoiced' WHERE id='${twoLine.job}';`, `UPDATE public.jobs SET status='completed' WHERE id='${twoLine.job}';`)}`);
  same('O1', 'The apply is refused when the below-cost list has gained a name with a digit or a capital in it, or when a function it adds already exists in another form that a login could call',
    'the below-cost operation list is not the reviewed one | the below-cost operation list is not the reviewed one | FIELD_INVOICES_POSTFLIGHT: a function is missing, overloaded, or runs without its settings',
    `${refusedApply(`${list}${known},'invoice_import_v2'));`, `${list}${known}));`)} | ${refusedApply(`${list}${known},'InvoiceImport'));`, `${list}${known}));`)} | ${refusedApply('CREATE FUNCTION public.get_field_job_invoices(p_job_id uuid, p_other integer) RETURNS integer LANGUAGE sql AS $f$ SELECT 1 $f$; REVOKE ALL ON FUNCTION public.get_field_job_invoices(uuid,integer) FROM PUBLIC, anon, service_role; GRANT EXECUTE ON FUNCTION public.get_field_job_invoices(uuid,integer) TO authenticated;',
      'DROP FUNCTION public.get_field_job_invoices(uuid,integer);')}`);
  // Every policy on the activity feed, one with no check too, and the note on each.
  const feedNow = () => val("SELECT regexp_replace(string_agg(polname||' '||polcmd::text||' '||polroles::regrole[]::text||' '||polpermissive::text||' '||COALESCE(pg_get_expr(polqual,polrelid),'no using')||' '||COALESCE(pg_get_expr(polwithcheck,polrelid),'no check')||' '||COALESCE(obj_description(oid,'pg_policy'),'no note'),';' ORDER BY polname),'\\s+',' ','g') FROM pg_policy WHERE polrelid='public.activity_feed'::regclass;");
  // The three names, each as it is written and as the Timeline shows it.
  const kept = ['field_billing_start_date_set', 'Field billing start date set', 'job_invoices_sent_back', 'job invoices sent back', 'field_app_split_draft_cancelled', 'Field app split draft cancelled'];
  const no = kept.map(() => 'refused').join(' ');
  const ruleNow = () => val("SELECT pg_get_expr(polwithcheck,polrelid) FROM pg_policy WHERE polrelid='public.activity_feed'::regclass AND polname='activity_insert';");
  {
    const alone = feedNow(); const aloneRule = ruleNow(); asFixture(SPLIT_RULE); const withSplit = feedNow(); const first = applyMine(); const held = kept.map(feed).join(' ');
    const undone = errorOf(runFile(MINE_REVERSE)); const back1 = feedNow(); asFixture(`ALTER POLICY activity_insert ON public.activity_feed WITH CHECK (${aloneRule});`);
    same('F2', 'On top of the feed rule of PR 4472: it applies and all the names stay reserved, and the undo puts that rule back and leaves no note', `applied, ${no} | applied, 4472's rule back | as before`,
      `${first}, ${held} | ${undone}, ${back1 === withSplit && withSplit !== alone ? '4472\'s rule back' : `NOT THE SAME: ${back1}`} | ${feedNow() === alone ? 'as before' : 'CHANGED'}`);
  }
  const third = ruleNow();
  same('F3', 'The apply is refused when the feed\'s rule is neither of the two, somebody else\'s note is on it, or a second policy lets lines in, with a check of its own or with none', Array(4).fill('the activity feed\'s insert rule is not the reviewed one').join(' | '),
    `${refusedApply(`ALTER POLICY activity_insert ON public.activity_feed WITH CHECK (${third} AND event_type <> 'later_kind');`, `ALTER POLICY activity_insert ON public.activity_feed WITH CHECK (${third});`)} | ${
      refusedApply("COMMENT ON POLICY activity_insert ON public.activity_feed IS 'by hand';", 'COMMENT ON POLICY activity_insert ON public.activity_feed IS NULL;')} | ${
      ["FOR INSERT TO authenticated WITH CHECK (event_type = 'later_kind')", 'FOR ALL TO authenticated USING (performed_by = auth.uid())'].map((how) => refusedApply(`CREATE POLICY later_policy ON public.activity_feed ${how};`, 'DROP POLICY later_policy ON public.activity_feed;')).join(' | ')}`);
  const feedBefore = feedNow();
  assert.equal(applyMine(), 'applied');
  say(`CANDIDATE_APPLY_OK ${MINE} sha256=${MINE_HASH}`);
  same('I2', 'A second apply is refused', 'FIELD_INVOICES_PREFLIGHT: this migration was already applied', applyMine());
  const jobs = val('SELECT count(*) FROM public.jobs;');
  // The state now also holds what the invoices print besides, so every one is new: a preview opened before the apply asks for another look.
  // And each payer's fields are only those something on their bill was worked out from (R7), found here from the answer before and the
  // tanks each field got: a line shared by tank belongs to the fields those tanks were put on, one shared by acres to all the payer's.
  // A priced line that comes to no cents is on nobody's bill, so when its cost comes to no cents too it is not below cost and its price is not asked about.
  const unbilled = (a, e) => a.lines.some((l) => l.kind === e.kind && l.product_id === e.product_id && l.unit_price_cents > 0 && l.amount_cents === 0)
    && a.costs.some((c) => c.kind === e.kind && c.product_id === e.product_id && (c.cost_cents ?? (c.no_cost_item ? 0 : null)) === 0);
  const notAsked = (a, list) => list.map((e) => (unbilled(a, e) ? { ...e, below_cost: false } : e));
  const asBilled = ([a, , k]) => (a.complete ? { ...a, lines: notAsked(a, a.lines), costs: notAsked(a, a.costs), payers: a.payers.map((y) => { const lines = y.lines.filter((l) => l.kind === 'product');
    const byTank = (l) => a.lines.some((j) => j.kind === 'product' && j.product_id === l.product_id && j.customer_supplied === l.customer_supplied && j.shared_by === 'tank');
    const passesOn = (f) => k.pay.filter((p) => p.in_use && p.customer_id === y.customer_id && p.field_id === f.field_id && p.product_share > 0).map((p) => p.record_field_id);
    const gotIt = (f, l) => k.segs.some((g) => passesOn(f).includes(g.record_field_id) && k.used.some((t) => t.load_id === g.load_id && t.product_id === l.product_id && t.customer_supplied === l.customer_supplied && t.used > 0));
    // By the exact shares; an acreage too small to print is 0.0001. A field's acres are the application's where that bills them, else the product's.
    const own = (f, share, billed) => { const all = billed ? k.pay.filter((p) => p.in_use && p.customer_id === y.customer_id && p.field_id === f.field_id && p[share] > 0) : []; return all.length ? Math.max(f[share.replace('share', 'acres')], 0.0001) : 0; };
    // The service line's quantity is the payer's own application acres.
    const mine = k.pay.filter((p) => p.in_use && p.customer_id === y.customer_id).reduce((sum, p) => sum + p.acres * p.application_share, 0);
    return { ...y, lines: y.lines.map((l) => (l.kind === 'service' ? { ...l, quantity: Math.max(Math.round(mine * 10000 + 1e-7) / 10000, 0.0001) } : l)), fields: y.fields.map((f) => { const product = own(f, 'product_share', lines.some((l) => !byTank(l) || gotIt(f, l))); const application = own(f, 'application_share', y.lines.some((l) => l.kind === 'service')); return { ...f, acres: application || product, product_acres: product, application_acres: application }; })
      .filter((f) => f.acres > 0) }; }) } : a);
  const eachAnswer = JSON.parse(val(`SELECT COALESCE(jsonb_agg(jsonb_build_array(a.answer - 'state', n.answer - 'state', (SELECT jsonb_build_object('pay',k->'pay','segs',k->'segs','used',k->'used') FROM public._field_job_bill_basis(a.id) k))),'[]'::jsonb)
    FROM public.proof_before a CROSS JOIN LATERAL (SELECT public._field_job_billing_answer(a.id) AS answer) n;`));
  const firstDiff = (x, y, at = '') => { if (JSON.stringify(x) === JSON.stringify(y)) return ''; if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return `${at}: ${JSON.stringify(x)} => ${JSON.stringify(y)}`; return [...new Set([...Object.keys(x), ...Object.keys(y)])].map((k) => firstDiff(x[k], y[k], `${at}/${k}`)).filter(Boolean)[0] ?? `${at}: order`; };
  eachAnswer.filter((a) => JSON.stringify(asBilled(a)) !== JSON.stringify(a[1])).forEach((a) => say(`an answer differs at ${firstDiff(asBilled(a), a[1])}`));
  say(`previews that lose a field or acres nobody is billed for: ${eachAnswer.filter(([was, now]) => JSON.stringify(was) !== JSON.stringify(now)).length} of ${eachAnswer.length}, every one compared`);
  same('I3', 'Every job\'s whole answer (lines, payers, cents, reasons) is the same after the apply, but that a payer\'s fields and acres are only those they are billed for; its state is new', `${Number(jobs)} jobs, 0 differ, ${Number(jobs)} states new`,
    `${eachAnswer.length} jobs, ${eachAnswer.filter((a) => JSON.stringify(asBilled(a)) !== JSON.stringify(a[1])).length} differ, ${val(`SELECT count(*) FILTER (WHERE a.answer->'state' IS DISTINCT FROM n.answer->'state')||' states new'
      FROM public.proof_before a CROSS JOIN LATERAL (SELECT public._field_job_billing_answer(a.id) AS answer) n;`)}`);
  const unchanged = (was, now) => Object.keys(was).filter((k) => was[k] !== now[k]).sort().join(', ');
  const added = triggers().filter((t) => !triggersBefore.includes(t)).map((t) => t.split(':')[0]).sort();
  same('I4', 'Only the named existing functions changed, no existing trigger did, and five triggers were added: one on each of three existing tables, and the billing record\'s own two',
    '_enforce_below_cost_line(), _field_job_bill_basis(uuid), _field_job_billing_answer(uuid), _save_invoice_lineage_unaware_impl_20260827(jsonb,jsonb,text), _transfer_invoice_to_job_replay_impl_20261015(uuid,uuid,text), _update_field_app_applied_info_replay_impl_20261015(uuid[],text,text,text,uuid,text,numeric,numeric,text,numeric,time without time zone,text,numeric,numeric,text,numeric,time without time zone,text,boolean,boolean,numeric,boolean), _update_field_app_invoice_billing_replay_impl_20261015(uuid[],text,text,text,date,text,text,jsonb,uuid,text,jsonb), preview_field_job_invoices(uuid) | app_settings.field_billing_start_date_guard, application_records.field_job_record_keeps_invoice, field_job_billings.field_job_billings_final, field_job_billings.set_field_job_billings_updated_at, invoice_shares.a0_field_job_invoice_payer_lines, 0 gone',
    `${unchanged(bodiesBefore, bodies())} | ${added.join(', ')}, ${triggersBefore.filter((t) => !triggers().includes(t)).length} gone`);
  const undoOf = () => errorOf(runFile(MINE_REVERSE));
  // An undo that was not refused is put right, so the later cases still run.
  const undoWith = (change, back2, run = undoOf) => { asFixture(change); const r = run(); const gone = r === 'applied'; if (!gone || back2.startsWith('DELETE')) asFixture(back2); if (gone) applyMine(); return r.replace(/^FIELD_\w+_REVERSE: /, '').replace(/ Undo them first.*| Find out.*| Take them out.*/, ''); };
  const ledger = 'supabase_migrations.schema_migrations'; // Supabase's own ledger allows a row with no name; this database's does not.
  const unnamed = [`ALTER TABLE ${ledger} ALTER COLUMN name DROP NOT NULL; INSERT INTO ${ledger}(version,name) VALUES ('20990101000000',NULL);`, `DELETE FROM ${ledger} WHERE version='20990101000000'; ALTER TABLE ${ledger} ALTER COLUMN name SET NOT NULL;`];
  const feedRule = val("SELECT pg_get_expr(polwithcheck,polrelid) FROM pg_policy WHERE polrelid='public.activity_feed'::regclass AND polname='activity_insert';");
  const wide = `${known},'invoice_field_job'`;
  same('O2', 'The undo is refused, before it changes anything, while a later migration with no name is in the ledger (both undo files), or when the feed\'s rule or the below-cost list is no longer what this migration wrote',
    `later migrations are applied: version 20990101000000. | later migrations are applied: ${SINCE_BEFORE}, version 20990101000000. | the activity feed's insert rule was changed since. | the below-cost operation list was changed since. | still applied`,
    `${undoWith(...unnamed)} | ${undoWith(...unnamed, () => errorOf(runFile(BEFORE_REVERSE)))} | ${undoWith(`ALTER POLICY activity_insert ON public.activity_feed WITH CHECK ((${feedRule}) AND event_type <> 'later_kind');`, `ALTER POLICY activity_insert ON public.activity_feed WITH CHECK (${feedRule});`)} | ${
      undoWith(`${list}${wide},'later_operation'));`, `${list}${wide}));`)} | ${val("SELECT CASE WHEN to_regclass('public.field_job_billings') IS NULL THEN 'GONE' ELSE 'still applied' END;")}`);
  same('O5', 'The undo is refused while a function that is in no migration uses one of the functions it takes away; once that is gone it runs (I5)', 'other functions use what this takes away: by_hand().',
    undoWith("CREATE FUNCTION public.by_hand() RETURNS bigint LANGUAGE sql AS 'SELECT count(*) FROM public._field_job_live_invoices(NULL)';", 'DROP FUNCTION public.by_hand();'));
  same('O6', 'The undo is refused while a trigger this migration added is switched off or no longer what it wrote', 'a trigger is not what 20270507023000 wrote: a0_field_job_invoice_payer_lines.',
    undoWith('ALTER TABLE public.invoice_shares DISABLE TRIGGER a0_field_job_invoice_payer_lines;', 'ALTER TABLE public.invoice_shares ENABLE TRIGGER a0_field_job_invoice_payer_lines;'));
  same('O7', 'The undo is refused while the billing table has a trigger this migration did not make', 'field_job_billings has a trigger 20270507023000 did not make: by_hand_audit. Take it out first.',
    undoWith('CREATE FUNCTION public.by_hand_audit() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$; CREATE TRIGGER by_hand_audit AFTER INSERT ON public.field_job_billings FOR EACH ROW EXECUTE FUNCTION public.by_hand_audit();',
      "DO $$BEGIN IF to_regclass('public.field_job_billings') IS NOT NULL THEN DROP TRIGGER by_hand_audit ON public.field_job_billings; END IF; END$$; DROP FUNCTION public.by_hand_audit();"));
  const feedNote = feedNow().match(/field_job_invoices replaced the rule of \d+/)?.[0];
  same('F5', 'The undo is refused when the note that says which rule to put back is gone', 'the note on the activity feed\'s insert rule, which says which rule to put back, is gone or changed.',
    undoWith('COMMENT ON POLICY activity_insert ON public.activity_feed IS NULL;', `COMMENT ON POLICY activity_insert ON public.activity_feed IS '${feedNote}';`));
  // The apply step stamps the row with the time, as production does: a lower-numbered file applied afterwards is a later one.
  const lowLater = [`INSERT INTO ${ledger}(version,name) VALUES ('20990101000001','20270501000000_lower_number_applied_later');`, `DELETE FROM ${ledger} WHERE version='20990101000001';`];
  same('O4', 'A migration with a lower number applied after this one holds both undo files back: what counts is when it was applied', `later migrations are applied: 20270501000000_lower_number_applied_later. | later migrations are applied: ${SINCE_BEFORE}, 20270501000000_lower_number_applied_later.`,
    `${undoWith(...lowLater)} | ${undoWith(...lowLater, () => errorOf(runFile(BEFORE_REVERSE)))}`);
  const undoSeen = seenDate(); const dateBefore = code(setDate(TUE, ADMIN, 'undo-date', undoSeen)); const policy = () => val("SELECT string_agg(polname||':'||COALESCE(pg_get_expr(polwithcheck,polrelid),''),' ' ORDER BY polname) FROM pg_policy WHERE polrelid='public.activity_feed'::regclass;");
  const undo1 = undoOf(); const policyUndone = policy() === policyBefore && feedNow() === feedBefore;
  same('I5', 'The undo, before any job is billed: every answer, function and trigger is as it was; it runs once, and the migration can be applied again',
    `applied | ${Number(jobs)} jobs, 0 differ | functions same, triggers same, setting 0, table gone | again FIELD_INVOICES_REVERSE: 20270507023000 is not in the ledger, so what came later is unknown | applied`,
    `${undo1} | ${differ('proof_before')} | functions ${unchanged(bodiesBefore, bodies()) === '' && Object.keys(bodies()).length === Object.keys(bodiesBefore).length ? 'same' : `DIFFER ${unchanged(bodiesBefore, bodies())}`}, triggers ${JSON.stringify(triggers()) === JSON.stringify(triggersBefore) ? 'same' : 'DIFFER'}, setting ${val("SELECT count(*) FROM public.app_settings WHERE setting_key='field_billing_start_date';")}, table ${val("SELECT COALESCE(to_regclass('public.field_job_billings')::text,'gone');")} | again ${undoOf()} | ${applyMine()}`);
  same('D2', 'A start date set before an undo is not reported as set by its retry after the migration is applied again', 'ok | FIELD_BILLING_START_DATE_CHANGED none', `${dateBefore} | ${code(setDate(TUE, ADMIN, 'undo-date', undoSeen))} ${val("SELECT COALESCE(NULLIF(setting_value,''),'none') FROM public.app_settings WHERE setting_key='field_billing_start_date';")}`);
  same('F1', 'The two new kinds of activity line and PR 4472\'s cannot be added by a signed-in person in either spelling, nor the ones reserved before; ordinary lines, and names close to these, still can; the undo put the rule back as it was', `${no} | refused refused refused refused refused | ok ok ok | same`,
    `${kept.map(feed).join(' ')} | ${['job_assigned', 'job_location_undispatched', 'po_received', 'payment_recorded', 'duplicate_check_recorded_anyway'].map(feed).join(' ')} | ${['note', 'job_completed', 'job_invoices_viewed'].map(feed).join(' ')} | ${policyUndone ? 'same' : 'CHANGED'}`);
  same('O3', 'With staging\'s 20270502230000 and another branch\'s 20270503010000 in the ledger, this file applies and is undone all the same, and leaves their rows', 'applied, 2 rows',
    `${undo1}, ${val(`SELECT count(*) FROM supabase_migrations.schema_migrations WHERE name IN (${EARLIER.map((name) => `'${name}'`).join(',')});`)} rows`);
  const before2 = errorOf(runFile(BEFORE_REVERSE));
  same('I6', 'The undo of the migration before this one waits for this one', `FIELD_BILLING_2_REVERSE: later migrations are applied: ${SINCE_BEFORE}. Undo them first, newest first.`, before2);
  const routesAfter = oldRoutes();
  same('I7', 'On a job that takes stock at completion: Create Invoice writes the same two invoices, lines, shares and commissions as before; a one-payer invoice\'s notes-only save and "return to scheduling" by a rep answer the same; and the below-cost wall answers a sale the same for an admin and a rep',
    'ok, 2 invoices | same same same same | rep below cost with a reason: BELOW_COST_ADMIN_REQUIRED',
    `${routesAfter.moved}, ${routesAfter.made.split(' @@ ').length} invoices | ${['made', 'money', 'back1', 'wall'].map((k) => (routesBefore[k] === routesAfter[k] ? 'same' : `DIFFERENT ${routesBefore[k]} => ${routesAfter[k]}`)).join(' ')} | rep below cost with a reason: ${routesAfter.wall.split('\n').at(-1).split(':')[0].split('|').at(-1)}`);
  const kindNames = Object.keys(routesAfter.kinds); const kindAnswers = (r) => kindNames.map((k) => r.kinds[k].filter((s) => !/^\{|\|/.test(s)).join('/')).join(' ');
  same('I7b', 'Every other kind of invoice saved from its screen, notes only and with a line changed, by an admin and a rep, and through the field application invoice screen\'s two header saves by an admin and another rep: the same answers, header, lines, cents, cost, shares and commissions as before', `${kindNames.map((k) => `${k} same`).join(', ')} | all saved, the header saves on 4 4 4 0 0`,
    `${kindNames.map((k) => `${k} ${JSON.stringify(routesBefore.kinds[k]) === JSON.stringify(routesAfter.kinds[k]) ? 'same' : 'DIFFERENT'}`).join(', ')} | ${/^(ok[/ ]?)+$/.test(kindAnswers(routesAfter)) ? 'all saved' : kindAnswers(routesAfter)}, the header saves on ${kindNames.map((k) => routesAfter.kinds[k].filter((s) => s.startsWith('ok|')).length).join(' ')}`);
  { const c = JSON.parse(routesAfter.kinds['split job invoice'][0]).commissions.map((r) => `${r.recipient} ${r.commission_amount}`).join(', '); const c2 = JSON.parse(routesAfter.kinds['split job invoice'][2]).commissions.map((r) => `${r.recipient} ${r.commission_amount}`).join(', ');
    say(`an ordinary split job invoice's commissions, before and after a notes-only save (today's behavior, unchanged): ${c} -> ${c2}`); }
  say(`an ordinary one-payer job: ${routesAfter.back1}`);
  say(`below-cost wall answers: ${routesAfter.wall.split('\n').join(' ; ').slice(0, 900)}`);

  // -----------------------------------------------------------------------------------------------------------------
  // The start date (R10, proof 11, S31). Nothing has been billed yet.
  // -----------------------------------------------------------------------------------------------------------------
  // What an unfinished job still needs is in its preview, so nothing else is said to block it.
  const openBlocked = look(mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }] })).blocked_by;
  const f0 = footprint();
  same('I8', 'With no start date nothing can be invoiced: an admin and a rep are refused on a ready job, and nothing is written', 'NO_START_DATE null, a job still open null | FIELD_BILLING_NOT_STARTED FIELD_BILLING_NOT_STARTED | same',
    `${look(twoLine).blocked_by} ${look(twoLine).start_date}, a job still open ${openBlocked} | ${code(tryMake(twoLine))} ${code(tryMake(twoLine, { actor: REP }))} | ${footprint() === f0 ? 'same' : 'WRITTEN'}`);
  const direct = (statement, uid = ADMIN) => { const r = attempt(uid, `SET LOCAL ROLE authenticated; ${statement} GET DIAGNOSTICS n = ROW_COUNT; RESET ROLE; v:=n||' row';`); return r.startsWith('ok|') ? r.slice(3) : code(r); };
  const service = (statement) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: `BEGIN; SET LOCAL ROLE service_role; ${statement} ROLLBACK;`, allowFailure: true });
    return r.status === 0 ? 'ok' : (r.stderr.match(/ERROR:\s+(\w+)/) ?? ['', r.stderr.slice(0, 100)])[1]; };
  const key = "setting_key='field_billing_start_date'";
  same('I9', 'The date cannot be written, renamed, deleted or replaced directly by an admin or the service role; another setting still saves, and saving the same value changes nothing',
    'GUARDED GUARDED GUARDED GUARDED | FIELD_BILLING_START_DATE_GUARDED FIELD_BILLING_START_DATE_GUARDED | 1 row 1 row',
    `${[direct(`UPDATE public.app_settings SET setting_value='2026-01-01' WHERE ${key};`), direct(`UPDATE public.app_settings SET setting_key='x' WHERE ${key};`), direct(`UPDATE public.app_settings SET setting_key='field_billing_start_date' WHERE setting_key='field_batch_stock_enabled';`),
      direct(`INSERT INTO public.app_settings(setting_key,setting_value) VALUES ('field_billing_start_date','2026-01-01') ON CONFLICT (setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value;`)].map((r) => r.replace('FIELD_BILLING_START_DATE_', '')).join(' ')} | ${
      service(`UPDATE public.app_settings SET setting_value='2026-01-01' WHERE ${key};`)} ${service(`DELETE FROM public.app_settings WHERE ${key};`)} | ${
      direct("UPDATE public.app_settings SET updated_at=now() WHERE setting_key='field_batch_stock_enabled';")} ${direct(`UPDATE public.app_settings SET setting_value='' WHERE ${key};`)}`);
  const seenA = seenDate();
  same('I10', 'Only an admin sets it, to a real date or none, and a retry key belongs to one request',
    'FIELD_BILLING_ADMIN_ONLY FIELD_BILLING_ADMIN_ONLY FIELD_BILLING_START_DATE_INVALID FIELD_BILLING_START_DATE_INVALID | ok ok IDEMPOTENCY_INTENT_MISMATCH ok | null',
    `${code(setDate(TUE, REP))} ${code(setDate(TUE, INACTIVE_ADMIN))} ${code(setDate('infinity'))} ${code(setDate('0202-11-17'))} | ${code(setDate(THU, ADMIN, 'date-a', seenA))} ${code(setDate(THU, ADMIN, 'date-a', seenA))} ${code(setDate(WED, ADMIN, 'date-a', seenA))} ${code(setDate(null))} | ${look(twoLine).start_date}`);
  // Set, lost reply, cleared, receipt expired, retried: the date is where the first press found it, but it has changed since.
  const abaSeen = seenDate(); const aba = [code(setDate(TUE, ADMIN, 'aba', abaSeen)), code(setDate(null))]; dropReceipt('aba'); aba.push(code(setDate(TUE, ADMIN, 'aba', abaSeen)), String(look(twoLine).start_date), code(setDate(WED, ADMIN, undefined, abaSeen)), code(setDate(WED, ADMIN, undefined, null)), String(look(twoLine).start_date));
  same('D1', 'A late retry of an old start date, or a change made from an older view, is refused: the newer decision stands', 'ok ok FIELD_BILLING_START_DATE_CHANGED null FIELD_BILLING_START_DATE_CHANGED FIELD_BILLING_START_DATE_CHANGED null', aba.join(' '));
  setDate(WED);
  same('D3', 'The start date row\'s own change time, which the admin\'s screen is checked against, cannot be set directly either', 'FIELD_BILLING_START_DATE_GUARDED same', (() => { const was = seenDate(); return `${direct("UPDATE public.app_settings SET updated_at='2026-01-01' WHERE setting_key='field_billing_start_date';")} ${seenDate() === was ? 'same' : 'MOVED'}`; })());
  same('I11', 'A job first sprayed the day before the start date is refused; on the start date it is not blocked', 'BEFORE_START_DATE FIELD_BILLING_BEFORE_START | null', `${look(twoLine).blocked_by} ${code(tryMake(twoLine))} | ${setDate(TUE) && look(twoLine).blocked_by}`);
  const twoState = preview(twoLine).state;
  const crossed1 = await raceInOrder(sql(dateExpr(THU)), ADMIN, sql(makeExpr(twoLine, twoState)), REP, 'date-first');
  setDate('2026-01-01');
  const crossed2 = await raceInOrder(sql(makeExpr(twoLine, twoState)), REP, sql(dateExpr(THU)), ADMIN, 'bill-first');
  same('I12', 'A date change and the first bill never cross: the bill waits and sees the new date; the change waits and is refused', 'true ok/FIELD_BILLING_BEFORE_START | true ok/FIELD_BILLING_START_DATE_LOCKED | 2026-01-01',
    `${crossed1.waited} ${said(crossed1).join('/')} | ${crossed2.waited} ${said(crossed2).join('/')} | ${look(twoLine).start_date}`);

  // -----------------------------------------------------------------------------------------------------------------
  // What a set looks like (proof 1, 8; S1, S3, S9, S24).
  // -----------------------------------------------------------------------------------------------------------------
  const s1 = JSON.parse(val(`SELECT jsonb_build_object(
      'invoices',(SELECT count(*)||' '||string_agg(DISTINCT i.status,',')||' '||string_agg(DISTINCT i.invoice_type,',')||' '||count(DISTINCT i.invoice_group_id)||' group, dated today '||bool_and(i.invoice_date=(now() AT TIME ZONE 'America/Chicago')::date)
         ||', sprayed '||string_agg(DISTINCT i.application_date::text,',')||', due by the payer''s terms '||bool_and(i.due_date IS NOT NULL)||', by the maker '||bool_and(i.created_by='${REP}' AND i.salesman_id IS NULL)||', applicator '||string_agg(DISTINCT i.applicator_name,',')||', rig '||string_agg(DISTINCT i.vehicle_name,',')||', season '||string_agg(DISTINCT i.season::text,',') FROM public.invoices i WHERE i.job_id=j.id),
      'acres',(SELECT string_agg(i.total_acres::numeric(10,4)::text||'/'||cardinality(i.field_names),' ' ORDER BY i.total_amount_cents DESC) FROM public.invoices i WHERE i.job_id=j.id),
      'shares',(SELECT count(*)||' at '||string_agg(DISTINCT s.split_percentage::numeric(5,0)::text,',')||'%, adding up '||bool_and(s.amount_cents=i.total_amount_cents) FROM public.invoice_shares s JOIN public.invoices i ON i.id=s.invoice_id WHERE i.job_id=j.id),
      'lines',(SELECT string_agg(DISTINCT concat_ws(' ',CASE WHEN ii.is_application_fee THEN 'service' ELSE 'product' END,ii.unit_price_cents,ii.unit_size,'rate',ii.rate_per_acre::numeric(10,2),ii.rate_unit,ii.price_source,CASE WHEN ii.is_application_fee THEN ii.total_applied IS NULL ELSE ii.total_applied=ii.quantity END),'; ') FROM public.invoice_items ii JOIN public.invoices i ON i.id=ii.invoice_id WHERE i.job_id=j.id),
      'cost',(SELECT sum(i.total_cost_cents) FROM public.invoices i WHERE i.job_id=j.id),
      'job',j.status||' '||(j.invoice_id=(SELECT i.id FROM public.invoices i WHERE i.job_id=j.id AND i.customer_id='${P1}')),
      'records',(SELECT count(*)||' '||bool_and(a.invoice_id=j.invoice_id) FROM public.application_records a WHERE a.source_type='job' AND a.source_id=j.id),
      'audit',(SELECT count(*)||' '||sum(f.total_impact_cents) FROM public.financial_audit_log f WHERE f.operation_type='invoice_created' AND f.actor_user_id='${REP}' AND f.entity_id IN (SELECT i.id FROM public.invoices i WHERE i.job_id=j.id)),
      'feed',(SELECT count(*) FROM public.activity_feed a WHERE a.event_type='job_invoiced' AND a.related_entity_id=j.id)) FROM public.jobs j WHERE j.id='${twoLine.job}';`));
  same('S1', 'S1\'s three invoices: the scenario\'s cents, one unposted group, dated today, sprayed on the first day, each with one 100% share, only its own fields and acres, the job and its spray records linked, one audit row each',
    '435309: 242478/148920/43911 | 3 unposted field_application 1 group, dated today true, sprayed 2026-11-17, due by the payer\'s terms true, by the maker true, applicator [UNDO] Applicator, rig [FB] Rig, season 2026 | 127.0000/3 78.0000/2 23.0000/1 | 3 at 100%, adding up true | invoiced true | 3 true | 3 435309 | 1',
    `${writtenTotals(twoLine)} | ${s1.invoices} | ${s1.acres} | ${s1.shares} | ${s1.job} | ${s1.records} | ${s1.audit} | ${s1.feed}`);
  // Products: 57 gal x $5.00; service: 228 ac x $5.00.
  same('S1b', 'Its lines print the job\'s rate and unit; "total applied" is the line\'s quantity; cost is the billed amount at today\'s cost', 'product 4137 Gal rate 32.00 fl oz manual t; service 875 acre rate tier t | 142500',
    `${s1.lines} | ${s1.cost}`);
  const billAs = (J) => { const p = preview(J); const w = wantedShape(p); const r = tryMake(J, { reason: 'below cost check' }); return `${r.startsWith('ok|') ? writtenTotals(J) : r}${writtenShape(J) === w ? '' : ` DIFFERENT from the preview ${w} => ${writtenShape(J)}`}`; };
  const xIn = (J, amount) => ({ inputs: [{ product: X, amount, line: J.lines[0] }] });
  const S3 = std({ splitB: [{ from: '2026-01-01', shares: { [P1]: [50, 100], [P2]: [50, 0] } }], splitC: [{ from: '2026-01-01', shares: { [P1]: [33.333334, 50], [P2]: [33.333333, 50], [P3]: [33.333333, 0] } }] }); spray(S3, [49, 110, 69], xIn(S3, 58));
  const S9 = std({ splitC: HALF }); spray(S9, [49, 110, 69], xIn(S9, 58));
  const S24 = std(); spray(S24, [49, 100, 69], xIn(S24, 58));
  const s24open = tryMake(S24); decide(S24, X, 'planned');
  same('S24', 'The invoices match the preview line by line: S3 (product and application split differently), S9 (P3 gone), S24 (6.42% over, planned picked)', '435309: 300664/110858/23787 | 435309: 264432/170877/- | 416217: 232932/139374/43911',
    [S3, S9, S24].map((J) => billAs(J)).join(' | '));
  same(2, 'A product over 5% off plan with no pick is refused by name; then planned, actual and typed each bill that amount', 'FIELD_BILLING_NOT_READY: DECISION_NEEDED named | planned 10000 actual 12000 typed 11000',
    `${code(s24open)}: ${/DECISION_NEEDED \(\[FB\] Product/.test(s24open) ? 'DECISION_NEEDED named' : s24open} | ${['planned', 'actual', 'typed'].map((pick) => { const o = oneProduct(); spray(o.J, [10], { inputs: [{ product: o.product, amount: 12, line: o.J.lines[0] }] }); decide(o.J, o.product, pick, pick === 'typed' ? 11 : null); make(o.J); return `${pick} ${writtenTotals(o.J).split(':')[0]}`; }).join(' ')}`);
  const picked = oneProduct(); spray(picked.J, [10], { inputs: [{ product: picked.product, amount: 12, line: picked.J.lines[0] }] }); decide(picked.J, picked.product, 'actual'); make(picked.J);
  same('S24b', 'The job\'s rate is not printed on a line billed as actual', 't 12', val(`SELECT (ii.rate_per_acre IS NULL)||' '||ii.total_applied::numeric(10,0) FROM public.invoice_items ii JOIN public.invoices i ON i.id=ii.invoice_id WHERE i.job_id='${picked.J.job}';`).replace('true', 't'));
  const solo = ready({ price: 1000 }); make(solo.J, { actor: REP });
  same('I13', 'One payer: one invoice with no group, as Create Invoice writes it; the job\'s own list still finds it', '1 ungrouped, set of 1 with its own id',
    `${val(`SELECT count(*)||' '||CASE WHEN bool_and(invoice_group_id IS NULL) THEN 'ungrouped' ELSE 'GROUPED' END FROM public.invoices WHERE job_id='${solo.J.job}';`)}, set of ${look(solo.J).set.invoices.length} with its own ${look(solo.J).set.invoice_group_id ? 'id' : 'NONE'}`);
  const free = ready(); choose(free.J, 'price', free.product, '0', 'free sample');
  same('I14', 'A job whose whole bill is $0 is refused as nothing to bill and stays completed', 'NOTHING_TO_BILL completed', `${code(tryMake(free.J))} ${statusOf(free.J)}`);

  // -----------------------------------------------------------------------------------------------------------------
  // Two people, lost replies and reused keys (proof 3, S23).
  // -----------------------------------------------------------------------------------------------------------------
  const R1 = ready({ split: HALF }); savePrices(R1.J); const r1State = preview(R1.J).state;
  const race1 = await raceInOrder(sql(makeExpr(R1.J, r1State, null, 'press-a')), ADMIN, sql(makeExpr(R1.J, r1State, null, 'press-b')), REP, 'two-people');
  const R2 = ready({ split: HALF }); savePrices(R2.J); const r2State = preview(R2.J).state;
  const race2 = await raceInOrder(sql(makeExpr(R2.J, r2State, null, 'press-c')), REP, sql(makeExpr(R2.J, r2State, null, 'press-c')), REP, 'one-key');
  const ids = race2.results.map((r) => /"billing_id": "([0-9a-f-]+)"/.exec(r.stderr)?.[1]);
  same(3, 'Two people at once make one set and the second is told; the same press twice returns the same set', 'true ok/FIELD_BILLING_INVOICED 2 invoices | true ok/ok same set, 2 invoices',
    `${race1.waited} ${said(race1).join('/')} ${live(R1.J)} invoices | ${race2.waited} ${said(race2).join('/')} ${ids[0] && ids[0] === ids[1] ? 'same set' : 'OTHER'}, ${live(R2.J)} invoices`);
  const L1 = ready({ split: HALF }); savePrices(L1.J); const lost = makeExpr(L1.J, preview(L1.J).state, null, 'lost-1'); const first = call(REP, lost, 'first press'); dropReceipt('lost-1');
  const late = JSON.parse(text(rpc(REP, lost)));
  // Outside READ COMMITTED a caller who waited for a lock would still see the older rows.
  const RR = ready({ split: HALF });
  const notCommitted = [makeExpr(RR.J, preview(RR.J).state), backExpr(L1.J, look(L1.J).set), dateExpr('2026-01-02')].map((e) => docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { allowFailure: true,
    input: `BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"authenticated"}',true), set_config('request.jwt.claim.sub','${ADMIN}',true); SET LOCAL ROLE authenticated; SELECT ${e}; ROLLBACK;` }))
    .map((r) => (r.status === 0 ? 'SAVED' : r.stderr.match(/ERROR:\s+(\w+)/)?.[1] ?? 'failed')).join(' ');
  same('I15b', 'Invoices are made and sent back, and the start date set, only at READ COMMITTED, where the checks after a lock see what was saved meanwhile', `${Array(3).fill('FIELD_BILLING_READ_COMMITTED').join(' ')} | then ok`, `${notCommitted} | then ${code(tryMake(RR.J))}`);
  const reused = { person: code(rpc(ADMIN, lost)), state: code(rpc(REP, makeExpr(L1.J, 'other', null, 'lost-1'))), job: code(rpc(REP, makeExpr(solo.J, 'other', null, 'lost-1'))), reason: code(rpc(REP, makeExpr(L1.J, first.state ?? 'x', 'because', 'lost-1'))) };
  const pickKey = `pick-${nid()}`; const K1 = ready(); call(ADMIN, chooseExpr(K1.J, preview(K1.J).state, 'price', K1.product, '900', 'phone price', pickKey), 'pick'); dropReceipt(pickKey);
  reused.pick = code(tryMake(K1.J, { key: pickKey })); reused.none = code(tryMake(K1.J, { key: null }));
  reused.choice = code(rpc(ADMIN, chooseExpr(K1.J, preview(K1.J).state, 'price', K1.product, '950', 'phone price', 'lost-1')));
  same('I15', 'A lost reply\'s late retry gets its own set back, with no new one; the key is refused for another person, state, job or reason, a price pick\'s key makes no invoice, and no key is refused',
    'same set, 2 live | KEY_REUSED KEY_REUSED KEY_REUSED KEY_REUSED | pick KEY_REUSED, none FIELD_WORK_IDEMPOTENCY',
    `${late.billing_id === first.billing_id && JSON.stringify(late.invoices) === JSON.stringify(first.invoices) ? 'same set' : 'OTHER'}, ${live(L1.J)} live | ${[reused.person, reused.state, reused.job, reused.reason].map((c) => c.replace('IDEMPOTENCY_', '')).join(' ')} | pick ${reused.pick.replace('IDEMPOTENCY_', '')}, none ${reused.none}`);
  say(`a price pick with a used "Make invoices" key: ${reused.choice}`);

  // -----------------------------------------------------------------------------------------------------------------
  // Something changed after the preview (proof 4): refused, and nothing written.
  // -----------------------------------------------------------------------------------------------------------------
  const changedBy = (name, change, opts = {}) => {
    const j = ready({ split: HALF, ...opts }); const state = preview(j.J).state; change(j); const was = footprint();
    const r = tryMake(j.J, { state }); return `${name} ${code(r).replace('FIELD_BILLING_', '')}${footprint() === was ? '' : ' WRITTEN'}`;
  };
  const quote = (J, product, dollars) => { const id = nid(); asFixture(`INSERT INTO public.quotes(id,quote_number,customer_id,created_by,status,created_at) VALUES ('${id}','PQ-${id.slice(-4)}','${P1}','${ADMIN}','draft','2026-11-01T12:00:00Z');
    INSERT INTO public.quote_items(quote_id,section_id,product_id,price_per_unit,unit_size,price_unit) VALUES ('${id}','${nid()}','${product}',${dollars},'Gal','Gal');`); };
  same(4, 'A price pick, split, pass, commission split, product cost, customer, quote or tank changed after the preview: refused, nothing written',
    'pick CHANGED, split CHANGED, pass CHANGED, commission CHANGED, cost CHANGED, customer NOT_READY, quote NOT_READY, tank CHANGED',
    [changedBy('pick', (j) => choose(j.J, 'price', j.product, '900', 'phone price')),
      changedBy('split', (j) => { const v = nid(); asFixture(`INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v}','${j.J.fields[0]}',9,'2026-10-01'); INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES ('${v}','${P3}',100000000,100000000);`); }),
      changedBy('pass', (j) => asFixture(`UPDATE public.job_applied_records SET entry_version=entry_version+1 WHERE job_id='${j.J.job}';`)),
      changedBy('commission', () => asFixture(`UPDATE public.customers SET default_commission_split='{"splits":[{"recipient":"[UNDO] Rep","recipient_user_id":"${REP}","percentage":100}]}'::jsonb WHERE id='${P2}';`)),
      changedBy('cost', (j) => asFixture(`UPDATE public.products SET current_cost=6.25, pricing_version=pricing_version+1 WHERE id='${j.product}';`)),
      changedBy('customer', (j) => asFixture(`UPDATE public.jobs SET customer_id='${P2}' WHERE id='${j.J.job}';`)),
      changedBy('quote', (j) => quote(j.J, j.product, 11)),
      changedBy('tank', (j) => { const fix = startFix(j.J); fixTank(j.J, val(`SELECT load_id FROM public.field_load_jobs WHERE job_id='${j.J.job}';`), j.product, 10.1); finishFix(j.J, fix); })].join(', '));
  asFixture(`UPDATE public.customers SET default_commission_split=NULL WHERE id IN ('${P1}','${P2}','${P3}');`);

  // -----------------------------------------------------------------------------------------------------------------
  // All or none (S22): the second of three invoices fails.
  // -----------------------------------------------------------------------------------------------------------------
  const fail = (table, when) => psql(`CREATE FUNCTION public.proof_fail() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'PROOF_HOOK: refused'; END $f$;
    CREATE TRIGGER zzz_proof_fail BEFORE INSERT ON public.${table} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION public.proof_fail();`);
  const heal = (table) => psql(`DROP TRIGGER zzz_proof_fail ON public.${table}; DROP FUNCTION public.proof_fail();`);
  const H1 = ready({ split: THIRDS, price: 1001 }); const h1 = makeExpr(H1.J, preview(H1.J).state, null, 'half-1');
  const h1Was = footprint();
  const half = ['invoices', 'commissions', 'field_job_billings', 'activity_feed'].map((t) => { const need = t === 'commissions';
    if (need) asFixture(`UPDATE public.customers SET default_commission_split='{"splits":[{"recipient":"[UNDO] Rep","recipient_user_id":"${REP}","percentage":100}]}'::jsonb WHERE id='${P3}';`);
    const expr = need ? makeExpr(H1.J, preview(H1.J).state) : h1;
    fail(t, { invoices: `NEW.customer_id='${P2}'`, commissions: 'true', field_job_billings: 'true', activity_feed: "NEW.event_type='job_invoiced'" }[t]);
    const r = code(rpc(ADMIN, expr)); heal(t); if (need) asFixture(`UPDATE public.customers SET default_commission_split=NULL WHERE id='${P3}';`);
    return `${t} ${r}${footprint() === h1Was ? '' : ' LEFT'} ${statusOf(H1.J)}`; });
  same('S22', 'A failure on the second invoice, a commission, the billing record or the last log line leaves nothing behind; the same press then works', 'invoices PROOF_HOOK completed, commissions PROOF_HOOK completed, field_job_billings PROOF_HOOK completed, activity_feed PROOF_HOOK completed | ok 3 invoices',
    `${half.join(', ')} | ${code(rpc(ADMIN, h1))} ${live(H1.J)} invoices`);

  // -----------------------------------------------------------------------------------------------------------------
  // Below cost (proof 6, S37).
  // -----------------------------------------------------------------------------------------------------------------
  const cheap = (extra = {}) => ready({ price: 4137, cost: 42.1, split: HALF, ...extra });
  const C1 = cheap(); const unsaved = tryMake(C1.J, { actor: REP, reason: 'cost went up' });
  choose(C1.J, 'price', C1.product, '4137', null, REP);
  const noReason = tryMake(C1.J, { actor: REP }); const marked = tryMake(C1.J, { actor: REP, reason: 'ok [shown:0123456789abcdef0123456789abcdef]' }); const blank = tryMake(C1.J, { actor: REP, reason: ' .-. ' }); const long = tryMake(C1.J, { actor: REP, reason: 'x'.repeat(501) });
  const c1Was = val('SELECT count(*) FROM public.below_cost_approvals;');
  make(C1.J, { actor: REP, reason: ' cost went up ' });
  const logged = (J, uid) => val(`SELECT count(*)||' as '||string_agg(DISTINCT a.operation,',')||' by the caller '||bool_and(a.actor_user_id='${uid}')||' "'||string_agg(DISTINCT a.reason,',')||'" '||sum(a.total_shortfall_cents) FROM public.below_cost_approvals a WHERE a.entity_id IN (SELECT i.id FROM public.invoices i WHERE i.job_id='${J.job}');`);
  same(6, 'A rep below cost: a price nobody saved is asked to be saved first; then a plain reason is needed; the product is named, the cost never; it saves and is logged once per line under their name',
    'FIELD_BILLING_PRICE_NOT_SAVED FIELD_BILLING_BELOW_COST FIELD_BILLING_INVALID FIELD_BILLING_BELOW_COST FIELD_BILLING_INVALID | named, no cost | 41370: 20685/20685/- | 2 as invoice_field_job by the caller true "cost went up" 730',
    `${[unsaved, noReason, marked, blank, long].map(code).join(' ')} | ${[unsaved, noReason].every((r) => r.includes(`Product ${C1.product.slice(-4)}`)) ? 'named' : 'NOT NAMED'}, ${/42\.?1|4210|below/i.test(unsaved) || /42\.?1|4210/.test(noReason + marked + blank) ? 'COST SHOWN' : 'no cost'} | ${writtenTotals(C1.J)} | ${logged(C1.J, REP)}`);
  assert.equal(c1Was, val(`SELECT count(*)-2 FROM public.below_cost_approvals;`));
  const C2 = cheap(); const admin = [code(tryMake(C2.J)), code(tryMake(C2.J, { reason: 'match' }))];
  const cheapService = mkService({ rate: 400 }); const C3 = ready({ service: cheapService, split: THIRDS }); savePrices(C3.J); const c3 = [code(tryMake(C3.J, { actor: REP })), code(tryMake(C3.J, { actor: REP, reason: 'long-time customer' }))];
  const fair = mkService({ rate: 500 }); const C4 = ready({ service: fair, split: THIRDS, acres: 10.01 }); savePrices(C4.J); const c4 = code(tryMake(C4.J, { actor: REP }));
  same('S37', 'An admin needs the reason too, with no price saved first; a service rate below its cost is asked and logged per payer; a service at exactly its cost is not, however the cents split between payers', 'FIELD_BILLING_BELOW_COST ok 2 | FIELD_BILLING_BELOW_COST ok 3 | ok 0',
    `${admin.join(' ')} ${logged(C2.J, ADMIN).split(' ')[0]} | ${c3.join(' ')} ${logged(C3.J, REP).split(' ')[0]} | ${c4} ${val(`SELECT count(*) FROM public.below_cost_approvals a WHERE a.entity_id IN (SELECT i.id FROM public.invoices i WHERE i.job_id='${C4.J.job}');`)}`);
  // The branch opens for that one operation, table, write and role, whatever else is set.
  const wall = (uid, operation, reason, statement) => code(attempt(uid, `PERFORM set_config('app.crx_below_cost_operation',${q(operation)},true); PERFORM set_config('app.crx_below_cost_reason',${q(reason)},true); ${statement} v:='wrote';`));
  const openInvoice = val(`SELECT id FROM public.invoices WHERE job_id='${solo.J.job}' LIMIT 1;`); const openLine = val(`SELECT id FROM public.invoice_items WHERE invoice_id='${openInvoice}' LIMIT 1;`);
  const newLine = `INSERT INTO public.invoice_items(invoice_id,product_id,description,quantity,unit_price_cents,extended_cents,cost_cents) VALUES ('${openInvoice}','${solo.product}','x',1,100,100,500);`;
  same('I16', 'The rep\'s reason counts for a new line of this one operation only: not with no reason, a marked reason, another operation, an edit of a line, or another role',
    'ok | BELOW_COST_ADMIN_REQUIRED BELOW_COST_ADMIN_REQUIRED BELOW_COST_ADMIN_REQUIRED BELOW_COST_ADMIN_REQUIRED BELOW_COST_ADMIN_REQUIRED',
    `${wall(REP, 'invoice_field_job', 'why', newLine)} | ${[[REP, 'invoice_field_job', '', newLine], [REP, 'invoice_field_job', `why [shown:${'0'.repeat(32)}]`, newLine], [REP, 'save_invoice', 'why', newLine],
      [REP, 'invoice_field_job', 'why', `UPDATE public.invoice_items SET unit_price_cents=100, extended_cents=1000 WHERE id='${openLine}';`], [USERS.driver, 'invoice_field_job', 'why', newLine]].map((a) => wall(...a)).join(' ')}`);
  // That setting is not reachable from the app: the rep's own invoice save below cost is still refused.
  const soloEdit = saveInvoice(REP, openInvoice, {}, { unit_price_cents: 100, extended_cents: 1000 });
  same('I17', 'A rep\'s edit of the same invoice below cost, on the invoice screen, is refused: its lines are locked', 'FIELD_BILLING_LINES_LOCKED', soloEdit);

  // -----------------------------------------------------------------------------------------------------------------
  // Who may (proof 12).
  // -----------------------------------------------------------------------------------------------------------------
  const W1 = ready({ split: HALF }); const W2 = ready({ split: HALF }); make(W2.J); const w1State = preview(W1.J).state; const w2Set = look(W2.J).set;
  const OFFICE = nid();
  asFixture(`INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES ('${OFFICE}','fbill-office@example.invalid','{"full_name":"[FB] Office"}'::jsonb); INSERT INTO public.profiles(id,email,full_name,role,is_active) VALUES ('${OFFICE}','fbill-office@example.invalid','[FB] Office','office',true)
    ON CONFLICT (id) DO UPDATE SET role='office', is_active=true;`);
  const fns = [makeExpr(W1.J, w1State), backExpr(W2.J, w2Set), `public.get_field_job_invoices('${W2.J.job}'::uuid)`, dateExpr('2026-01-01')];
  const who = { applicator: APP, driver: USERS.driver, office: OFFICE, 'rep without jobs': DENIED_REP, 'inactive admin': INACTIVE_ADMIN };
  const wWas = footprint();
  const answers = Object.entries(who).map(([name, uid]) => `${name} ${fns.map((f) => (rpc(uid, f, { commit: false }).startsWith('ok|') ? 'ALLOWED' : 'refused')).join('/')}`);
  const anon = fns.map((f) => (/permission denied/.test(attemptAnon(`SELECT ${f}`).stderr) ? 'refused' : 'ALLOWED')).join('/');
  const reads = ['authenticated', 'service_role', 'anon'].map((role) => { const r = docker(['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: `BEGIN; SELECT set_config('request.jwt.claims','{"sub":"${ADMIN}","role":"${role}"}',true); SET LOCAL ROLE ${role}; SELECT count(*) FROM public.field_job_billings; ROLLBACK;`, allowFailure: true }); return /permission denied/.test(r.stderr) ? 'refused' : 'READ'; }).join('/');
  same(12, 'Applicator, driver, office role, a rep without job access, an inactive admin and a signed-out caller are refused by all four functions; no API role reads the table; nothing is written',
    `${Object.keys(who).map((n) => `${n} refused/refused/refused/refused`).join(', ')}, signed out refused/refused/refused/refused | table refused/refused/refused | same`, `${answers.join(', ')}, signed out ${anon} | table ${reads} | ${footprint() === wWas ? 'same' : 'WRITTEN'}`);
  const seenBy = (uid) => JSON.stringify(look(W2.J, uid));
  same('I18', 'No answer names a cost, to an admin or a rep', 'false false false', `${/cost/i.test(seenBy(ADMIN))} ${/cost/i.test(seenBy(REP))} ${/cost/i.test(JSON.stringify(first))}`);
  // Who may read a set's invoices on the job: the rule on the invoices table, both ways, for the live set and an earlier one.
  const HD = ready({ split: HALF }); make(HD.J); const hdOf = (uid) => { const a = look(HD.J, uid); return { a, e: a.earlier_sets[0], text: JSON.stringify(a) }; };
  // The ids count too: posting and unposting take the set's.
  const hdSet = look(HD.J).set; const hdNumbers = [hdSet.invoice_group_id, ...hdSet.invoices.flatMap((i) => [i.invoice_number, i.invoice_id])]; const hdNames = (s) => hdNumbers.some((n) => s.includes(n)) || /total_cents":\d|billed_cents|"status":"unposted/.test(s);
  const canRead = (uid) => val(`SELECT count(*) FROM public.invoices WHERE job_id='${HD.J.job}' AND (created_by='${uid}' OR salesman_id='${uid}');`);
  const hdPreview = (uid) => code(rpc(uid, `public.preview_field_job_invoices('${HD.J.job}'::uuid)`, { commit: false }));
  const hdAsk = [`${hdPreview(REP)} ${hdPreview(ADMIN)}`];
  const hd1 = hdOf(REP); const hdMember = look(HD.J).set.invoices.map((i) => i.invoice_id); asFixture(`UPDATE public.invoices SET salesman_id='${REP}' WHERE id='${hdMember[0]}';`); const hd2 = hdOf(REP); const hd2n = canRead(REP); hdAsk.push(hdPreview(REP));
  asFixture(`UPDATE public.invoices SET salesman_id='${REP}' WHERE id='${hdMember[1]}';`); const hd3 = hdOf(REP); const hd3b = hdOf(REP2); hdAsk.push(hdPreview(REP));
  asFixture(`UPDATE public.invoices SET salesman_id=NULL WHERE id='${hdMember[1]}';`); back(HD.J); const hd4 = hdOf(REP); hdAsk.push(hdPreview(REP)); const hd5 = hdOf(ADMIN); const hd6 = (() => { const O = ready({ split: HALF }); make(O.J, { actor: REP }); return look(O.J, REP).set; })();
  same('I18b', 'A rep sees another person\'s invoices on the job only when they may read every one of them: else who billed and when, why it was sent back, and no number, amount, status, payer or id',
    'hidden, nothing named, maker said | one of two (1) hidden, nothing named | both: 2 invoices; the other rep hidden, nothing named | sent back: hidden, reason kept, nothing named; admin 2 numbers and the total | own set 2 invoices',
    `${hd1.a.set.hidden ? 'hidden' : 'SHOWN'}, ${hdNames(hd1.text) ? 'NAMED' : 'nothing named'}, ${hd1.a.set.billed_by_name && hd1.a.set.billed_at ? 'maker said' : 'MAKER MISSING'} | one of two (${hd2n}) ${hd2.a.set.hidden ? 'hidden' : 'SHOWN'}, ${hdNames(hd2.text) ? 'NAMED' : 'nothing named'} | both: ${hd3.a.set.invoices?.length} invoices; the other rep ${hd3b.a.set.hidden ? 'hidden' : 'SHOWN'}, ${hdNames(hd3b.text) ? 'NAMED' : 'nothing named'} | sent back: ${hd4.e.hidden && hd4.e.total_cents === null ? 'hidden' : 'SHOWN'}, ${hd4.e.sent_back_reason === 'wrong tank amount' ? 'reason kept' : 'REASON LOST'}, ${hdNames(hd4.text) ? 'NAMED' : 'nothing named'}; admin ${hd5.e.invoice_numbers.length} numbers and ${hd5.e.total_cents > 0 ? 'the total' : 'NO TOTAL'} | own set ${hd6.invoices?.length} invoices`);
  same('I18c', 'The preview of a billed job says what its invoices say, so it is for the same people; once sent back it is for the office again',
    'INVOICE_SCOPE_DENIED ok | one of two INVOICE_SCOPE_DENIED | both ok | sent back ok', `${hdAsk[0]} | one of two ${hdAsk[1]} | both ${hdAsk[2]} | sent back ${hdAsk[3]}`);
  same('I19', 'A billing record can never be changed or deleted, even by the database owner; only the send-back note is added, once', 'FINAL FINAL FINAL', ['UPDATE public.field_job_billings SET total_cents=1', 'DELETE FROM public.field_job_billings', "UPDATE public.field_job_billings SET billed_at=now(), returned_at=now()"]
    .map((s) => code(attempt(ADMIN, `${s} WHERE job_id='${W2.J.job}';`)).replace('FIELD_BILLING_RECORD_', '')).join(' '));
  same(13, 'The old routes still refuse a tank-stock job', 'transfer refused, split billing refused, still ready',
    `transfer ${code(rpc(ADMIN, `public.transfer_job_to_invoice('${W1.J.job}'::uuid,'${ADMIN}'::uuid,'old-${nid()}')`)) === 'ok' ? 'ALLOWED' : 'refused'}, split billing ${code(rpc(ADMIN,
      `public.save_field_app_split_invoice(NULL,'${W1.J.job}'::uuid,'{}'::jsonb,'[]'::jsonb,'[]'::jsonb,'${ADMIN}'::uuid,NULL,'split-${nid()}')`)) === 'ok' ? 'ALLOWED' : 'refused'}, ${statusOf(W1.J) === 'completed' && preview(W1.J).state === w1State ? 'still ready' : 'CHANGED'}`);
  const T1 = ready(); const ticket = nid();
  asFixture(`INSERT INTO public.blend_tickets(id,ticket_number,uploaded_by,customer_id,job_id,payment_status) VALUES ('${ticket}','BT-${ticket.slice(-4)}','${ADMIN}','${P1}','${T1.J.job}','billed');`);
  const billedTicket = `${look(T1.J).blocked_by} ${code(tryMake(T1.J))}`; asFixture(`UPDATE public.blend_tickets SET payment_status='unbilled' WHERE id='${ticket}';`);
  same('I20', 'A billed blend ticket on the job refuses; once it is not billed, the job bills (R11)', 'BLEND_TICKET_BILLED BLEND_TICKET_ALREADY_BILLED | ok', `${billedTicket} | ${code(tryMake(T1.J))}`);

  // -----------------------------------------------------------------------------------------------------------------
  // Send back (proof 9, S39) and commissions (proof 15).
  // -----------------------------------------------------------------------------------------------------------------
  const splitTo = (uid, name, pct) => `'{"splits":[{"recipient":"${name}","recipient_user_id":"${uid}","percentage":${pct}}]}'::jsonb`;
  asFixture(`UPDATE public.customers SET default_commission_split=${splitTo(REP, '[UNDO] Rep', 100)} WHERE id='${P1}'; UPDATE public.customers SET default_commission_split=${splitTo(REP2, '[FB] Rep Two', 100)} WHERE id='${P2}';`);
  const commissions = (J) => val(`SELECT COALESCE(string_agg(CASE c.customer_id WHEN '${P1}' THEN 'P1' WHEN '${P2}' THEN 'P2' ELSE 'P3' END||' '||c.recipient||' '||c.commission_amount::numeric(10,2)||' '||c.status, ', ' ORDER BY c.customer_id='${P1}' DESC, c.customer_id, c.status),'none') FROM public.commissions c WHERE c.job_id='${J.job}';`);
  const M1 = std(); spray(M1, [49, 110, 69], xIn(M1, 58)); const m1Stock = stock(); savePrices(M1); const m1Make = makeExpr(M1, preview(M1).state, null, 'make-m1'); const m1 = call(REP, m1Make, 'make M1');
  // Profit per payer = its product cents less its gallons at $5.00: P1 131351-15875, P2 80671-9750. Service earns nothing.
  same(15, 'Each payer\'s commission goes to that payer\'s own rep on that payer\'s product profit; a payer with no split earns none', 'P1 [UNDO] Rep 1154.76 pending, P2 [FB] Rep Two 709.21 pending', commissions(M1));
  const versions = (J) => val(`SELECT jsonb_object_agg(id,public._invoice_post_version(id)) FROM public.invoices WHERE job_id='${J.job}' AND status NOT IN ('voided','cancelled') AND deleted_at IS NULL;`);
  const postExpr = (J, uid) => `public.post_invoice_group('${look(J).set.invoice_group_id}'::uuid,'${uid}'::uuid,${q(versions(J))}::jsonb,'post-${nid()}')`;
  const post = (J, uid = ADMIN) => rpc(uid, postExpr(J, uid));
  const unpost = (J, uid = ADMIN) => rpc(uid, `public.unpost_invoice_group('${look(J).set.invoice_group_id}'::uuid,'${uid}'::uuid,'unpost-${nid()}')`);
  const stale = look(M1).set; const notMine = `${look(M1, REP2).set.hidden ? 'hidden' : 'SHOWN'} ${code(tryBack(M1, { actor: REP2 }))}`;
  const reasons = [code(tryBack(M1, { reason: null })), code(tryBack(M1, { reason: ' - ' }))].join(' ');
  asFixture(`UPDATE public.invoices SET header_notes='changed meanwhile' WHERE id='${stale.invoices[1].invoice_id}';`);
  const staleBack = code(tryBack(M1, { set: stale }));
  const m1Set = look(M1, REP).set; const m1Back = backExpr(M1, m1Set, 'wrong tank amount', 'back-m1'); const sent = call(REP, m1Back, 'send back');
  const after = val(`SELECT concat_ws(' ',(SELECT count(*) FILTER (WHERE status='cancelled' AND void_reason='wrong tank amount')||' cancelled' FROM public.invoices WHERE job_id=j.id),j.status,j.invoice_id IS NULL,
    (SELECT count(*) FROM public.application_records a WHERE a.source_id=j.id AND a.invoice_id IS NOT NULL)||' records linked',(SELECT count(*) FROM public.financial_audit_log f WHERE f.operation_type='invoice_cancelled' AND f.actor_user_id='${REP}' AND f.entity_id IN (SELECT i.id FROM public.invoices i WHERE i.job_id=j.id))||' audited') FROM public.jobs j WHERE j.id='${M1.job}';`);
  same(9, 'Another rep, a missing reason and an older view are refused; the maker sends the set back: all cancelled, commissions cancelled at $0, the job completed and unlinked, stock untouched, billable again',
    'hidden INVOICE_SCOPE_DENIED | FIELD_BILLING_REASON_REQUIRED FIELD_BILLING_REASON_REQUIRED | FIELD_BILLING_SET_CHANGED | 3 cancelled completed t 0 records linked 3 audited | P1 [UNDO] Rep 0.00 cancelled, P2 [FB] Rep Two 0.00 cancelled | stock same | (ready) null',
    `${notMine} | ${reasons} | ${staleBack} | ${after} | ${commissions(M1)} | stock ${stock() === m1Stock ? 'same' : 'MOVED'} | ${codes(preview(M1))} ${look(M1).blocked_by}`);
  dropReceipt('back-m1');
  const lateBack = rpc(REP, m1Back); const again = make(M1); const m1Now = look(M1); const m1Retry = JSON.parse(text(rpc(REP, m1Make)));
  same('I21', 'Its late retry returns the first result, also after its receipt is gone; another press on the same set is told; the key cannot make or send back anything else; the job bills again on new numbers and shows the earlier set with who sent it back and why; the first "Make invoices" press\'s retry shows its set sent back and cancelled',
    'same | FIELD_BILLING_SENT_BACK | IDEMPOTENCY_KEY_REUSED IDEMPOTENCY_KEY_REUSED | 435309: 242478/148920/43911, 3 new numbers | 1 earlier by [UNDO] Rep: wrong tank amount | retry true cancelled/cancelled/cancelled, 3 live',
    `${lateBack === `ok|${JSON.stringify(sent)}` || JSON.stringify(JSON.parse(text(lateBack))) === JSON.stringify(sent) ? 'same' : lateBack} | ${code(rpc(ADMIN, backExpr(M1, m1Set)))} | ${code(tryMake(K1.J, { actor: REP, key: 'back-m1' }))} ${code(rpc(REP, backExpr(W2.J, look(W2.J).set, 'x1', 'back-m1')))} | ${writtenTotals(M1)}, ${
      again.invoices.filter((i) => !m1.invoices.some((o) => o.invoice_number === i.invoice_number)).length} new numbers | ${m1Now.earlier_sets.length} earlier by ${m1Now.earlier_sets[0].sent_back_by_name}: ${m1Now.earlier_sets[0].sent_back_reason} | retry ${m1Retry.sent_back} ${m1Retry.invoices.map((i) => i.status).join('/')}, ${live(M1)} live`);
  // Posted, then unposted; each kind of money on it.
  const posted = code(post(M1)); const whilePosted = `${look(M1).set.send_back_blocked_by} ${code(tryBack(M1))}`; const unposted = code(unpost(M1)); const m1b = look(M1).set.can_send_back; back(M1);
  same('I22', 'A posted set is refused; once unposted as a set it can be sent back', 'ok POSTED FIELD_BILLING_POSTED ok true completed', `${posted} ${whilePosted} ${unposted} ${m1b} ${statusOf(M1)}`);
  // S25: the payment lands after the office opened the page.
  const Q1 = std(); spray(Q1, [49, 110, 69], xIn(Q1, 58)); make(Q1); const early = look(Q1).set; post(Q1);
  const p2inv = val(`SELECT id FROM public.invoices WHERE job_id='${Q1.job}' AND customer_id='${P2}' AND status='posted';`);
  const pay = (inv, cents, customer) => rpc(ADMIN, `public.allocate_payment('${customer}'::uuid,${cents},'check','ref-${nid()}',NULL,NULL,NULL,jsonb_build_array(jsonb_build_object('invoice_id','${inv}','amount_cents',${cents})),'${ADMIN}'::uuid,'pay-${nid()}')`);
  const paid = code(pay(p2inv, 100000, P2)); const paidBack = code(tryBack(Q1, { set: early })); const paidUnpost = code(unpost(Q1));
  const paymentSet = val(`SELECT allocation_set_id FROM public.invoice_line_allocations WHERE invoice_id='${p2inv}' LIMIT 1;`);
  const undone = code(rpc(ADMIN, `public.void_payment('${paymentSet}'::uuid,'wrong bill','${ADMIN}'::uuid,'voidpay-${nid()}')`)); const unposted2 = code(unpost(Q1)); const backNow = code(tryBack(Q1));
  make(Q1);
  same('S25', 'A payment recorded after the page was opened: send-back and unpost are refused; with the payment voided, the set unposts, goes back and bills again', 'ok FIELD_BILLING_POSTED refused | ok ok ok | 435309: 242478/148920/43911',
    `${paid} ${paidBack} ${paidUnpost === 'ok' ? 'UNPOSTED' : 'refused'} | ${undone} ${unposted2} ${backNow} | ${writtenTotals(Q1)}`);
  const moneyOn = (statement) => { const j = ready({ split: HALF }); make(j.J); const set = look(j.J).set; const inv = set.invoices[0].invoice_id; asFixture(statement(inv, j)); const now = look(j.J).set; const r = `${now.send_back_blocked_by} ${code(tryBack(j.J, { set }))} ${code(tryBack(j.J, { set: now }))}`; return r === 'HAS_MONEY FIELD_BILLING_HAS_MONEY FIELD_BILLING_HAS_MONEY' && live(j.J) === '2' ? 'refused' : r; };
  const memo = val(`SELECT id FROM public.invoices WHERE job_id='${solo.J.job}' LIMIT 1;`);
  same('I23', 'On an unposted set, any payment, prepay, credit, credit application or write-off, or an allocation that names the invoice in any of its three links, refuses the send-back, on the view from before it and on a new one', 'refused refused refused refused refused refused refused refused', [
    (i) => `UPDATE public.invoices SET paid_amount_cents=1 WHERE id='${i}';`, (i) => `UPDATE public.invoices SET prepay_applied_cents=1 WHERE id='${i}';`,
    (i) => `INSERT INTO public.prepay_applications(prepay_credit_id,invoice_id,applied_amount_cents,applied_by) VALUES ('${nid()}','${i}',1,'${ADMIN}');`,
    (i) => `INSERT INTO public.credit_memo_applications(credit_memo_id,target_invoice_id,amount_cents,applied_by) VALUES ('${memo}','${i}',1,'${ADMIN}');`,
    (i) => `INSERT INTO public.write_offs(invoice_id,customer_id,amount_cents,reason) VALUES ('${i}','${P1}',1,'x');`,
    (i) => { const s = nid(); return `INSERT INTO public.allocation_sets(id,entity_type,entity_id,customer_id,payment_date,version) VALUES ('${s}','payment','${P1}','${P1}','2026-12-01',900); INSERT INTO public.invoice_line_allocations(allocation_set_id,invoice_id,bill_to_customer_id,split_percentage,amount_cents) VALUES ('${s}','${i}','${P1}',100,1);`; },
    (i) => { const s = nid(); return `INSERT INTO public.allocation_sets(id,entity_type,entity_id,customer_id,payment_date,version) VALUES ('${s}','payment','${P1}','${P1}','2026-12-01',901); INSERT INTO public.invoice_line_allocations(allocation_set_id,invoice_id,split_invoice_id,bill_to_customer_id,split_percentage,amount_cents) VALUES ('${s}','${memo}','${i}','${P1}',100,1);`; },
    (i) => { const s = nid(); return `INSERT INTO public.allocation_sets(id,entity_type,entity_id,customer_id,payment_date,version) VALUES ('${s}','payment','${P1}','${P1}','2026-12-01',902); INSERT INTO public.invoice_line_allocations(allocation_set_id,invoice_id,invoice_item_id,bill_to_customer_id,split_percentage,amount_cents) SELECT '${s}','${memo}',ii.id,'${P1}',100,1 FROM public.invoice_items ii WHERE ii.invoice_id='${i}' LIMIT 1;`; },
  ].map(moneyOn).join(' '));
  // Send-back and posting at the same moment, both orders; two send-backs.
  const mkSet = () => { const j = ready({ split: HALF }); make(j.J); return j.J; };
  const PA = mkSet(); const pa = await raceInOrder(sql(postExpr(PA, ADMIN)), ADMIN, sql(backExpr(PA, look(PA).set)), ADMIN, 'post-then-back');
  const PB = mkSet(); const pbPost = postExpr(PB, ADMIN); const pb = await raceInOrder(sql(backExpr(PB, look(PB).set)), ADMIN, sql(pbPost), ADMIN, 'back-then-post');
  const PC = mkSet(); const pcSet = look(PC).set; const pc = await raceInOrder(sql(backExpr(PC, pcSet)), ADMIN, sql(backExpr(PC, pcSet)), REP2, 'back-twice');
  const PD = mkSet(); const pdSet = look(PD).set; const pd = await raceInOrder(sql(backExpr(PD, pdSet, 'one press', 'back-pd')), ADMIN, sql(backExpr(PD, pdSet, 'one press', 'back-pd')), ADMIN, 'back-one-key');
  same('I24', 'Posting and sending back at the same moment, in both orders, and two send-backs, never deadlock and leave the set whole: posted, or cancelled', 'true ok/FIELD_BILLING_POSTED 2 posted | true ok/refused 2 cancelled | true ok/refused | true ok/ok',
    `${pa.waited} ${said(pa).join('/')} ${val(`SELECT count(*)||' '||string_agg(DISTINCT status,',') FROM public.invoices WHERE job_id='${PA.job}';`)} | ${pb.waited} ${said(pb).map((s) => (s === 'ok' ? s : 'refused')).join('/')} ${val(`SELECT count(*)||' '||string_agg(DISTINCT status,',') FROM public.invoices WHERE job_id='${PB.job}';`)} | ${pc.waited} ${said(pc).map((s) => (s === 'ok' ? s : 'refused')).join('/')} | ${pd.waited} ${said(pd).join('/')}`);
  say(`posting after a send-back says: ${said(pb)[1]}; a second person's send-back: ${said(pc)[1]}`);
  // Commissions already in a payout, or paid.
  const batch = (J) => { const c = val(`SELECT id FROM public.commissions WHERE job_id='${J.job}' AND status='pending' LIMIT 1;`); const p = nid();
    asFixture(`INSERT INTO public.commission_payments(id,payment_number,recipient_id,total_amount) VALUES ('${p}','CP-${p.slice(-4)}','${REP}',1); INSERT INTO public.commission_payment_items(commission_payment_id,commission_id,amount) VALUES ('${p}','${c}',1);`); return p; };
  const B1 = mkSet(); const batchId = batch(B1); const batched = `${look(B1).set.send_back_blocked_by} ${code(tryBack(B1))}`; asFixture(`UPDATE public.commission_payments SET status='voided', voided_at=now(), voided_by='${ADMIN}' WHERE id='${batchId}';`);
  const B2 = mkSet(); asFixture(`UPDATE public.commissions SET status='paid', paid_date='2026-12-01' WHERE job_id='${B2.job}' AND customer_id='${P1}';`); const told = val("SELECT count(*) FROM public.notifications WHERE notification_type='commission_review';"); back(B2);
  const paidNote = val("SELECT message FROM public.notifications WHERE notification_type='commission_review' ORDER BY created_at DESC LIMIT 1;").replace(/^Invoice \S+ /, ''); const again25 = code(tryMake(B2)); const all25 = val(`SELECT count(*) FILTER (WHERE status='paid')||' paid, '||count(*) FILTER (WHERE status='pending')||' new' FROM public.commissions WHERE job_id='${B2.job}';`);
  same('I25', 'A commission in an open payout refuses the send-back, as voiding does; a paid one stays paid and every admin is told that, and that the next bill writes new ones, as it does', 'COMMISSION_BATCHED JOB_HAS_BATCHED_COMMISSIONS ok | paid 1, cancelled 1, admins told true | was sent back but its commissions were already paid out. They stay paid, and billing the job again writes new ones in full. Review them before the job is billed again. | ok 1 paid, 2 new',
    `${batched} ${code(tryBack(B1))} | ${val(`SELECT 'paid '||count(*) FILTER (WHERE status='paid')||', cancelled '||count(*) FILTER (WHERE status='cancelled') FROM public.commissions WHERE job_id='${B2.job}';`)}, admins told ${Number(val("SELECT count(*) FROM public.notifications WHERE notification_type='commission_review';")) > Number(told)} | ${paidNote} | ${again25} ${all25}`);

  const today = val("SELECT (now() AT TIME ZONE 'America/Chicago')::date;");
  // A payout batch being made at the same moment as the send-back. Payouts are switched off today (M16), so this does what the
  // batch maker does: hold the commission, check it is still pending, then put it in a payment.
  const payout = (J) => { const p = nid(); return `RESET ROLE; SET LOCAL session_replication_role=replica; PERFORM 1 FROM public.commissions c WHERE c.job_id='${J.job}' ORDER BY c.id FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM public.commissions c WHERE c.job_id='${J.job}' AND c.status='pending') THEN RAISE EXCEPTION 'PAYOUT_STALE: no longer pending'; END IF;
    INSERT INTO public.commission_payments(id,payment_number,recipient_id,total_amount) VALUES ('${p}','CP-${p.slice(-4)}','${REP}',1);
    INSERT INTO public.commission_payment_items(commission_payment_id,commission_id,amount) SELECT '${p}',c.id,c.commission_amount FROM public.commissions c WHERE c.job_id='${J.job}' AND c.status='pending'; r:='{}';`; };
  const inBatch = (J) => val(`SELECT count(*) FILTER (WHERE c.status='cancelled')||' cancelled in a payout, '||(count(*)>0)::text FROM public.commissions c JOIN public.commission_payment_items i ON i.commission_id=c.id WHERE c.job_id='${J.job}';`);
  const PE = mkSet(); const pe = await raceInOrder(payout(PE), ADMIN, sql(backExpr(PE, look(PE).set)), ADMIN, 'payout-then-back');
  const PF = mkSet(); const pf = await raceInOrder(sql(backExpr(PF, look(PF).set)), ADMIN, payout(PF), ADMIN, 'back-then-payout');
  same('I35', 'A payout batch made at the same moment as a send-back, both orders: whichever is first stands, and no commission is cancelled inside a payout', 'true ok/JOB_HAS_BATCHED_COMMISSIONS 0 cancelled in a payout, true | true ok/PAYOUT_STALE 0 cancelled in a payout, false',
    `${pe.waited} ${said(pe).join('/')} ${inBatch(PE)} | ${pf.waited} ${said(pf).join('/')} ${inBatch(PF)}`);

  // -----------------------------------------------------------------------------------------------------------------
  // One member voided (proof 10).
  // -----------------------------------------------------------------------------------------------------------------
  const voidOne = (id) => code(attempt(ADMIN, `SET LOCAL ROLE authenticated; PERFORM public.void_invoice('${id}'::uuid,'proof void','void-${nid()}'); RESET ROLE; v:='voided';`, { commit: true }));
  const memberIds = (J) => val(`SELECT string_agg(id::text,',' ORDER BY customer_id='${P1}' DESC, customer_id) FROM public.invoices WHERE job_id='${J.job}' AND status NOT IN ('voided','cancelled') AND deleted_at IS NULL;`).split(',');
  const V1 = std(); spray(V1, [49, 110, 69], xIn(V1, 58)); make(V1); post(V1); const v1 = memberIds(V1);
  const shownOf = (J) => { const s = look(J).set; return s ? `${s.invoices.filter((i) => !i.live).length} of ${s.invoices.length} voided` : 'no set'; };
  const shown = () => shownOf(V1);
  const steps = [];
  for (const one of v1) { steps.push(`${voidOne(one)} ${shown()} ${statusOf(V1)}`); if (one === v1[0]) steps.push(`bill again ${code(tryMake(V1, { state: 'x' }))}`); }
  same(10, 'One of three posted members voided (the job\'s own customer first): the other two stand and the job stays invoiced; void the rest and the job returns to completed once, and bills again',
    'ok 1 of 3 voided invoiced linked, bill again FIELD_BILLING_INVOICED, ok 2 of 3 voided invoiced linked, ok no set completed | ok | 435309: 242478/148920/43911', `${steps.join(', ')} | ${code(tryMake(V1))} | ${writtenTotals(V1)}`);
  const V2 = std(); spray(V2, [49, 110, 69], xIn(V2, 58)); make(V2); const v2 = memberIds(V2); const v2early = look(V2).set; voidOne(v2[1]); const v2set = look(V2).set; const v2old = code(tryBack(V2, { set: v2early })); const v2back = call(ADMIN, backExpr(V2, v2set), 'two left');
  same('I26', 'One unposted member voided: the older view is refused, then the other two are sent back together', 'FIELD_BILLING_SET_CHANGED | 2 cancelled now, 3 in all, completed', `${v2old} | ${v2back.cancelled_invoice_ids.length} cancelled now, ${val(`SELECT count(*) FROM public.invoices WHERE job_id='${V2.job}' AND status='cancelled';`)} in all, ${statusOf(V2)}`);

  // Today's "Delete" on the invoice list (admin) also works on these sets, one invoice or all of them.
  const del = (ids) => code(rpc(ADMIN, `to_jsonb(public.delete_invoices(ARRAY[${ids.map((i) => `'${i}'`).join(',')}]::uuid[],'${ADMIN}'::uuid,'del-${nid()}'))`));
  const pendingOf = (J) => val(`SELECT count(*) FROM public.commissions WHERE job_id='${J.job}' AND status='pending';`);
  const V3 = std(); spray(V3, [49, 110, 69], xIn(V3, 58)); make(V3); const v3 = memberIds(V3); const v3early = look(V3).set; const v3del = del([v3[0]]); const v3mid = `${shownOf(V3)} ${statusOf(V3)}`;
  const v3old = code(tryBack(V3, { set: v3early })); const v3back = code(tryBack(V3)); const v3end = `${statusOf(V3)} ${pendingOf(V3)} pending`;
  const V4 = std(); spray(V4, [49, 110, 69], xIn(V4, 58)); make(V4); const v4del = del(memberIds(V4));
  same('I36', 'One unposted member deleted from the invoice list: the job stays invoiced on the other two, an older view is refused and a new one sends both back; all three deleted: the job returns and bills again', 'ok 1 of 3 voided invoiced linked | FIELD_BILLING_SET_CHANGED ok completed 0 pending | ok completed 0 pending ok',
    `${v3del} ${v3mid} | ${v3old} ${v3back} ${v3end} | ${v4del} ${statusOf(V4)} ${pendingOf(V4)} pending ${code(tryMake(V4))}`);

  // -----------------------------------------------------------------------------------------------------------------
  // "Usage changed" and "Invoice edited" (R12, proof 14 and 19).
  // -----------------------------------------------------------------------------------------------------------------
  const usageOf = (J) => { const u = look(J).set.usage; const name = { [P1]: 'P1', [P2]: 'P2', [P3]: 'P3' };
    return u.changed ? `${u.first_spray_day_billed === u.first_spray_day_now ? '' : `day ${u.first_spray_day_billed} -> ${u.first_spray_day_now} `}${u.payers.map((p) => `${name[p.customer_id]} ${p.difference_cents} (${p.lines.map((l) => `${Number(l.quantity_billed)}->${Number(l.quantity_now)}`).join(' ')}${p.fields.length ? ` ${p.fields.length} field` : ''})`).join(', ')}${u.needs_pick.length ? ' needs a pick' : ''}${u.unknown.length ? ` unknown ${u.unknown.map((e) => e.why)}` : ''}`.trim() : 'no note'; };
  const invoicesNow = (J) => val(`SELECT md5(string_agg(to_jsonb(i)::text||(SELECT string_agg(to_jsonb(ii)::text,',' ORDER BY ii.id) FROM public.invoice_items ii WHERE ii.invoice_id=i.id),'|' ORDER BY i.id)) FROM public.invoices i WHERE i.job_id='${J.job}';`);
  const dayFix = (J, passId, load, acres, day) => rpc(ADMIN, saveExpr(J, J.fields[0], [[load, acres]], { day, record: passId }));
  const D1 = oneProduct({ split: HALF }); const d1Spray = spray(D1.J, [10]); make(D1.J); const d1Was = invoicesNow(D1.J); const d1None = usageOf(D1.J);
  const fix1 = startFix(D1.J); const d1a = dayFix(D1.J, d1Spray.passes[0], d1Spray.load, 10, WED); const f1 = finishFix(D1.J, fix1); const d1Moved = usageOf(D1.J);
  const fix2 = startFix(D1.J); dayFix(D1.J, d1Spray.passes[0], d1Spray.load, 10, TUE); finishFix(D1.J, fix2);
  same(19, 'A correction on an invoiced job that moves only the first spray day: the invoices do not change and "Usage changed" names both days with no cent; put back, the note is gone',
    'no note | ok ok | day 2026-11-17 -> 2026-11-18 | no note | invoices same, record still linked', `${d1None} | ${code(d1a)} ${code(f1)} | ${d1Moved} | ${usageOf(D1.J)} | invoices ${invoicesNow(D1.J) === d1Was ? 'same' : 'CHANGED'}, record ${val(`SELECT bool_and(a.invoice_id=j.invoice_id) FROM public.application_records a JOIN public.jobs j ON j.id=a.source_id WHERE a.source_type='job' AND j.id='${D1.J.job}';`) === 't' ? 'still linked' : 'UNLINKED'}`);
  const A1 = oneProduct({ split: HALF }); const a1Spray = spray(A1.J, [10], { inputs: [{ product: A1.product, amount: 12, line: A1.J.lines[0] }] }); decide(A1.J, A1.product, 'actual'); make(A1.J);
  const A2 = oneProduct({ split: HALF }); const a2Spray = spray(A2.J, [10]); make(A2.J); const was = [A1, A2].map((a) => invoicesNow(a.J));
  const fixes = [startFix(A1.J), startFix(A2.J)]; fixTank(A1.J, a1Spray.load, A1.product, 14); fixTank(A2.J, a2Spray.load, A2.product, 14); const mid = [usageOf(A1.J), `${usageOf(A2.J)}, ${look(A2.J).set.usage.needs_pick.length ? 'marked' : 'NOT marked'} for a pick`];
  fixTank(A1.J, a1Spray.load, A1.product, 12); fixTank(A2.J, a2Spray.load, A2.product, 10); const undoneFix = [usageOf(A1.J), usageOf(A2.J)]; finishFix(A1.J, fixes[0]); finishFix(A2.J, fixes[1]);
  same(14, 'A tank corrected after billing: billed as actual, each payer\'s difference shows; billed as planned, no cent moves and the product only needs a pick to bill again; put back, the notes are gone, and no invoice changed',
    'P1 1000 (6->7), P2 1000 (6->7) needs a pick | no note, marked for a pick | no note no note | same same',
    `${mid[0]} | ${mid[1]} | ${undoneFix.join(' ')} | ${[A1, A2].map((a, i) => (invoicesNow(a.J) === was[i] ? 'same' : 'CHANGED')).join(' ')}`);
  const G1 = ready({ split: HALF }); make(G1.J); const g = nid();
  asFixture(`INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${g}','${G1.J.fields[0]}',9,'2026-10-01'); INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES ('${g}','${P1}',75000000,75000000),('${g}','${P3}',25000000,25000000);`);
  same('I27', 'A split back-dated after billing: each payer\'s difference in cents, quantity and fields, the new payer too', 'P1 2500 (5->7.5 1 field), P2 -5000 (5->0 1 field), P3 2500 (0->2.5 1 field)', usageOf(G1.J));
  asFixture(`UPDATE public.products SET tier1_price=99,tier2_price=99,tier3_price=99,current_cost=1 WHERE id='${D1.product}';`);
  same('I28', 'A catalog price or cost changed after billing is not a usage change', 'no note', usageOf(D1.J));
  const E1 = ready({ split: HALF });
  // The job's own season holds its invoices' dates, as today: November is in season 2027.
  asFixture(`UPDATE public.jobs SET season=2027 WHERE id='${E1.J.job}';`); make(E1.J); const e1 = memberIds(E1.J); const edited = () => look(E1.J).set.invoices.map((i) => i.edited).join(' ');
  const e0 = edited(); const cents = () => val(`SELECT string_agg(total_amount_cents::text,'/' ORDER BY id) FROM public.invoices WHERE job_id='${E1.J.job}';`); const c0 = cents();
  const dated = saveInvoice(ADMIN, e1[0], { invoice_date: '2026-11-22' }); const e2 = edited(); const c2 = cents();
  const repriced = saveInvoice(ADMIN, e1[0], {}, { unit_price_cents: 1100, extended_cents: 5500 }); const e3 = edited(); const e3Usage = usageOf(E1.J);
  same('S28', '"Invoice edited": not when only its date is changed, and its cents stay; a line\'s price cannot be changed, so nothing shows', 'false false | ok false false same | FIELD_BILLING_LINES_LOCKED false false no note',
    `${e0} | ${dated} ${e2} ${c2 === c0 ? 'same' : 'CHANGED'} | ${repriced} ${e3} ${e3Usage}`);
  // S16: another job on the same tank logs more acres later.
  const shareTank = (pick) => { const product = mkProduct(); const A = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product, rate: 1, price: 1000 }] }); const B = mkJob({ fields: [{ acres: 10, split: SOLE }, { acres: 10, split: SOLE }], recipe: [{ product, rate: 1, price: 1000 }] });
    const load = nid(); call(ADMIN, `public.confirm_field_load('${load}'::uuid,'${x.V}'::uuid,'[UNDO] Applicator',300,0,0,'ran_dry',ARRAY['${A.job}'::uuid,'${B.job}'::uuid],${q(JSON.stringify([{ product_id: product, amount: 24, unit: 'gal', job_id: A.job, job_chemical_id: A.lines[0] }]))}::jsonb,'c-${load}')`, 'shared tank');
    pass(A, A.fields[0], [[load, 10]]); pass(B, B.fields[0], [[load, 10]]); close(A); decide(A, product, pick); make(A); const beforeMore = usageOf(A); pass(B, B.fields[1], [[load, 10]]); return `${beforeMore} then ${usageOf(A)}`; };
  same('S16', 'A shared tank: more acres logged on the other job after billing. Billed as actual the difference shows; billed as planned nothing does; the invoices stay', 'no note then P1 -4000 (12->8) needs a pick | no note then no note', `${shareTank('actual')} | ${shareTank('planned')}`);

  // -----------------------------------------------------------------------------------------------------------------
  // A new pass filed by a correction on an invoiced job, and a job billed once whose day then moves before the start date.
  // -----------------------------------------------------------------------------------------------------------------
  const N1 = mkJob({ fields: [{ acres: 15, split: SOLE }], recipe: [{ product: X, rate: 1, price: 1000 }] });
  const n1Load = tank(N1, [{ product: X, amount: 15, line: N1.lines[0] }], { acres: 15 }); pass(N1, N1.fields[0], [[n1Load, 10]]); close(N1); decide(N1, X, 'planned'); make(N1);
  const nfix = startFix(N1); const added2 = code(rpc(ADMIN, saveExpr(N1, N1.fields[0], [[n1Load, 5]], { day: WED }))); const nDone = code(finishFix(N1, nfix));
  same('I29', 'A pass added by a correction on an invoiced job is filed as a spray record on the same invoice; the new acres show as a usage change', 'ok ok | 2 records, all linked | P1 5000 (10->15 1 field)',
    `${added2} ${nDone} | ${val(`SELECT count(*)||' records, '||CASE WHEN bool_and(a.invoice_id=j.invoice_id) THEN 'all linked' ELSE 'NOT LINKED' END FROM public.application_records a JOIN public.jobs j ON j.id=a.source_id WHERE a.source_type='job' AND j.id='${N1.job}' GROUP BY j.id;`)} | ${usageOf(N1)}`);
  const openFix = startFix(N1); const during = code(tryBack(N1)); finishFix(N1, openFix); const dup = `${code(tryMake(N1))} ${writtenTotals(N1).split(':')[0]}`;
  asFixture(`UPDATE public.job_applied_records SET spray_date='2025-12-30', application_date='2025-12-30' WHERE job_id='${N1.job}';`);
  const N2 = ready(); asFixture(`UPDATE public.job_applied_records SET spray_date='2025-12-30', application_date='2025-12-30' WHERE job_id='${N2.J.job}';`);
  same('I30', 'A set can be sent back while a correction is open, and the job then bills with the new acres; a job CRX billed before stays billable when its first day moves before the start date, one never billed does not', 'ok ok 15000 | null BEFORE_START_DATE', `${during} ${dup} | ${back(N1) && look(N1).blocked_by} ${look(N2.J).blocked_by}`);

  // -----------------------------------------------------------------------------------------------------------------
  // Billing beside a split save, a tank fix, a close on a shared tank, and the old "return to scheduling" (proof 5).
  // -----------------------------------------------------------------------------------------------------------------
  const splitExpr = (J) => `public.set_field_billing_split('${J.fields[0]}'::uuid,'${today}'::date,'[{"customer_id":"${P1}","product_share_micro_pct":60000000,"application_share_micro_pct":60000000},{"customer_id":"${P2}","product_share_micro_pct":40000000,"application_share_micro_pct":40000000}]'::jsonb,NULL,'proof','split-${nid()}')`;
  const probe = rpc(ADMIN, splitExpr(ready().J), { commit: false }); if (!probe.startsWith('ok|')) say(`split save answered: ${probe.slice(0, 200)}`);
  const beside = async (name, other, setup) => { const out = [];
    for (const order of [0, 1]) { const j = setup(); savePrices(j.J); const bill = sql(makeExpr(j.J, preview(j.J).state)); const o = sql(other(j)); const r = await raceInOrder(order ? o : bill, ADMIN, order ? bill : o, order ? REP : ADMIN, `${name}${order}`);
      out.push(`${said(r).join('/')} ${live(j.J)}`); }
    return `${name}: ${out.join(' ; ')}`; };
  const sharedClose = () => { const product = mkProduct(); const A = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product, rate: 1, price: 1000 }] }); const B = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product, rate: 1, price: 1000 }] }); const load = nid();
    call(ADMIN, `public.confirm_field_load('${load}'::uuid,'${x.V}'::uuid,'[UNDO] Applicator',300,0,0,'ran_dry',ARRAY['${A.job}'::uuid,'${B.job}'::uuid],${q(JSON.stringify([{ product_id: product, amount: 20, unit: 'gal', job_id: A.job, job_chemical_id: A.lines[0] }]))}::jsonb,'c-${load}')`, 'shared tank');
    pass(A, A.fields[0], [[load, 10]]); pass(B, B.fields[0], [[load, 10]]); close(A); return { J: A, B, load, product }; };
  const fixExpr = (j) => `public.start_field_job_correction('${j.J.job}'::uuid,'tank read again','start-${nid()}')`;
  const splitRace = await beside('split', (j) => splitExpr(j.J), () => ready({ split: HALF }));
  const closeRace = await beside('close', (j) => `public.close_field_job('${j.B.job}'::uuid,'close-${nid()}')`, sharedClose);
  const fixRace = await beside('correction', fixExpr, () => ready());
  const priceRace = await beside('price', (j) => chooseExpr(j.J, preview(j.J).state, 'price', j.product, '900', 'phone price'), () => ready());
  same(5, 'Billing and a split save, a close on a shared tank, the start of a correction or a price pick at the same moment, in both orders: no deadlock; each result is whole, and the bill is either made or told to look again',
    'split: ok/ok 2 ; ok/ok 2 | close: ok/ok 1 ; ok/ok 1 | correction: ok/ok 1 ; ok/FIELD_BILLING_NOT_READY 0 | price: ok/refused 1 ; ok/FIELD_BILLING_CHANGED 0',
    [splitRace, closeRace, fixRace, priceRace.replace(/^(price: ok\/)[A-Z_]+( 1)/, '$1refused$2')].join(' | '));
  say(`after a bill, the waiting price pick was told: ${priceRace}`);
  const toScheduling = (inv, uid = ADMIN) => code(rpc(uid, `public.transfer_invoice_to_job('${inv}'::uuid,'${uid}'::uuid,'old-${nid()}')`));
  const U1 = ready(); make(U1.J); const u1 = `${toScheduling(memberIds(U1.J)[0])} ${toScheduling(memberIds(U1.J)[0], REP2)} ${live(U1.J)} live ${statusOf(U1.J)}, ${code(tryBack(U1.J))} ${statusOf(U1.J)}`;
  const U2 = ready({ split: HALF }); make(U2.J); const u2 = memberIds(U2.J); voidOne(u2[1]); const u2Last = `${toScheduling(u2[0])} ${live(U2.J)} live ${statusOf(U2.J)}, ${code(tryBack(U2.J))} ${statusOf(U2.J)}`;
  same('I31', 'A tank-stock job\'s invoices go back through Send back only: today\'s "return to scheduling" refuses a one-invoice set and the last live one of a larger set, and Send back takes both',
    'FIELD_JOB_USE_SEND_BACK FIELD_JOB_USE_SEND_BACK 1 live invoiced linked, ok completed | FIELD_JOB_USE_SEND_BACK 1 live invoiced linked, ok completed', `${u1} | ${u2Last}`);

  // -----------------------------------------------------------------------------------------------------------------
  // Review round 1: a notes-only save, the service's cost between payers, and what the job says after an edit or a delete.
  // -----------------------------------------------------------------------------------------------------------------
  const linesOf = (J) => val(`SELECT string_agg(x,' ' ORDER BY x) FROM (SELECT ii.quantity::text||'='||ii.extended_cents||' of '||i.total_amount_cents AS x FROM public.invoice_items ii JOIN public.invoices i ON i.id=ii.invoice_id WHERE i.job_id='${J.job}' AND i.status='unposted' AND i.deleted_at IS NULL) y;`);
  const notesOnly = (J, actor = ADMIN) => { const was = linesOf(J); const saved = memberIds(J).map((i) => saveInvoice(actor, i, { header_notes: 'gate code' })).join('/'); const s = look(J).set;
    return `${saved} ${linesOf(J) === was ? 'same cents' : `${was} => ${linesOf(J)}`}, edited ${s.invoices.map((i) => i.edited).join('/')}`; };
  const small = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: mkProduct({ price: 120 }), rate: 1, rateUnit: 'fl oz', price: 12000 }] }); spray(small, [10]); make(small); const smallWas = linesOf(small);
  const E2 = std(); spray(E2, [49, 110, 69], xIn(E2, 58)); make(E2); const E3 = mkJob({ fields: [{ acres: 10.37, split: SOLE }], recipe: [XLINE], service: SVC }); spray(E3, [10.37]); make(E3);
  same('E2', 'Saving only the notes never moves a cent, of a product or the service, on a one-payer invoice or in a set, and is not "Invoice edited"', '0.0781=938 of 938 | ok same cents, edited false | ok/ok/ok same cents, edited false/false/false | ok same cents, edited false',
    `${smallWas} | ${notesOnly(small)} | ${notesOnly(E2)} | ${notesOnly(E3)}`);
  const E4 = oneProduct({ split: HALF }); spray(E4.J, [10]); make(E4.J); const e4 = memberIds(E4.J); const e4Mark = () => look(E4.J).set.invoices.map((i) => i.edited).join('/');
  // No screen or route of the app changes a line, so it is changed in the database here.
  const printed = [['epa_registration', "'EPA-OTHER'"], ['rate_per_acre', '7'], ['total_applied', '9'], ['description', "'Another name'"], ['total_applied_gl_lb', '9'], ['unit_price_cents', '1100'], ['acres', '9'], ['notes', "'a note'"], ['product_form', "'dry'"], ['vendor', "'Another vendor'"], ['cost_cents', '499']].map(([column, value]) => {
    const was = val(`SELECT quote_nullable(${column}) FROM public.invoice_items WHERE invoice_id='${e4[0]}';`); const put = (v) => asFixture(`UPDATE public.invoice_items SET ${column}=${v} WHERE invoice_id='${e4[0]}';`);
    put(value); const m = e4Mark(); const now = look(E4.J).set.invoices.find((i) => i.invoice_id === e4[0]); put(was); return `${now.edited} ${m.split('/').filter((x2) => x2 === 'true').length} ${e4Mark()}`; });
  same('E3', '"Invoice edited" shows when a printed detail or a price alone is not as billed (EPA number, rate, total applied, the product\'s wording, the GL/LB equivalent, the price), or anything else the lock on its lines covers (acres, notes, form, vendor, cost), on that invoice only, and not once it is put back', Array(11).fill('true 1 false/false').join(', '), printed.join(', '));

  const UNEQUAL = [{ from: '2026-01-01', shares: { [P1]: 47.554322, [P2]: 12.345678, [P3]: 40.1 } }];
  const serviceCost = (rate, split, acres) => { const J = ready({ service: mkService({ rate }), split, acres, price: 1000 }).J; const r = tryMake(J, { reason: 'checked' });
    return r.startsWith('ok|') ? val(`SELECT sum(ii.cost_cents)||'/'||(SELECT count(*) FROM public.below_cost_approvals a WHERE a.entity_id IN (SELECT i2.id FROM public.invoices i2 WHERE i2.job_id='${J.job}'))||'/'||
        COALESCE((SELECT sum(a.total_shortfall_cents) FROM public.below_cost_approvals a WHERE a.entity_id IN (SELECT i2.id FROM public.invoices i2 WHERE i2.job_id='${J.job}')),0)||CASE WHEN bool_and(i.total_cost_cents = ii.cost_cents + (SELECT sum(public.safe_cents_qty(p.cost_cents,p.quantity)) FROM public.invoice_items p WHERE p.invoice_id=i.id AND p.product_id IS NOT NULL)) THEN '' ELSE ' HEADER OFF' END
      FROM public.invoice_items ii JOIN public.invoices i ON i.id=ii.invoice_id WHERE i.job_id='${J.job}' AND ii.is_application_fee;`) : code(r); };
  same('E4', 'The service\'s cost, shared between three payers, adds up to the job\'s cost to the cent (cost/lines logged below cost/their shortfall): equal and unequal shares, price equal to, over and under the cost; a price not below cost never makes one payer\'s line look so',
    '50000/0/0 50000/0/0 5005/0/0 | 50000/0/0 50000/0/0 5005/0/0 | 50000/3/16700 50000/3/16700 5005/3/1672',
    [500, 700, 333].map((rate) => [serviceCost(rate, THIRDS, 100), serviceCost(rate, UNEQUAL, 100), serviceCost(rate, THIRDS, 10.01)].join(' ')).join(' | '));
  const pq = ready({ split: THIRDS, acres: 1, price: 1000 }); make(pq.J);
  say(`product cost, 1 gal at $5.00 between three payers: ${val(`SELECT string_agg(ii.quantity||' gal = '||public.safe_cents_qty(ii.cost_cents,ii.quantity),', ' ORDER BY ii.quantity DESC)||' cents, together '||sum(public.safe_cents_qty(ii.cost_cents,ii.quantity)) FROM public.invoice_items ii JOIN public.invoices i ON i.id=ii.invoice_id WHERE i.job_id='${pq.J.job}';`)}`);

  const pe2 = ready({ split: THIRDS, acres: 1, price: 500 }); const pe2Made = code(tryMake(pe2.J));
  same('E4b', 'A product priced exactly at its cost, shared three ways, is not below cost for any payer: no reason is asked and nothing is logged', 'ok 500 0 logged',
    `${pe2Made} ${writtenTotals(pe2.J).split(':')[0]} ${val(`SELECT count(*) FROM public.below_cost_approvals a WHERE a.entity_id IN (SELECT i.id FROM public.invoices i WHERE i.job_id='${pe2.J.job}');`)} logged`);
  say(`its lines and commissions: ${linesOf(pe2.J)}; ${commissions(pe2.J)}`);

  // Every product is the customer's own and only the service bills; a correction then finds one of CRX's in the tank.
  const own = mkProduct(); const crxLater = mkProduct(); const M2 = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: own, rate: 1, cs: true }], service: SVC }); const m2Load = spray(M2, [10]).load; make(M2);
  const m2Fix = startFix(M2); const m2Tank = code(rpc(ADMIN, `public.correct_field_load('${m2Load}'::uuid,'${revision(m2Load)}'::uuid,'read again',${q(JSON.stringify([{ product_id: own, amount: 10, unit: 'gal', job_id: M2.job, job_chemical_id: M2.lines[0] }, { product_id: crxLater, amount: 3, unit: 'gal', job_id: M2.job }]))}::jsonb,'fix-${nid()}')`));
  const m2Seen = rpc(ADMIN, `public.get_field_job_invoices('${M2.job}'::uuid)`); const m2Look = m2Seen.startsWith('ok|') ? JSON.parse(text(m2Seen)) : null;
  same('E5', 'A job billed for its service only, where a correction then adds a CRX product: the job still opens, the product shows as a usage change, and the set can be sent back', 'ok | true named true | ok ok completed',
    m2Look ? `${m2Tank} | ${m2Look.set.usage.changed} ${JSON.stringify(m2Look.set.usage).includes(crxLater) ? 'named' : 'NOT NAMED'} ${m2Look.set.can_send_back} | ${code(tryBack(M2))} ${code(finishFix(M2, m2Fix))} ${statusOf(M2)}` : m2Seen.slice(0, 200));

  // The quote's commission split counts while the job has none of its own.
  const QJ = ready(); const qid = nid(); const quoteSplit = (uid, name) => asFixture(`UPDATE public.quotes SET commission_split=${splitTo(uid, name, 100)} WHERE id='${qid}';`);
  asFixture(`INSERT INTO public.quotes(id,quote_number,customer_id,created_by,status,created_at) VALUES ('${qid}','PQ-${qid.slice(-4)}','${P1}','${ADMIN}','draft','2026-11-01T12:00:00Z'); UPDATE public.jobs SET quote_id='${qid}', commission_split=NULL WHERE id='${QJ.J.job}';`);
  quoteSplit(REP, '[UNDO] Rep'); const qState = preview(QJ.J).state; quoteSplit(REP2, '[FB] Rep Two'); const qOld = code(tryMake(QJ.J, { state: qState })); const qNew = code(tryMake(QJ.J));
  asFixture(`UPDATE public.jobs SET quote_id=NULL WHERE id='${QJ.J.job}';`);
  same('Q1', 'A job with no commission split of its own uses its quote\'s: changed after the preview, the bill is refused; reviewed again, the new one is paid', 'FIELD_BILLING_CHANGED ok | P1 [FB] Rep Two 50.00 pending', `${qOld} ${qNew} | ${commissions(QJ.J)}`);

  // Who can post: whoever made the set, or an admin; the customer's own rep is a different thing.
  asFixture(`UPDATE public.customers SET assigned_sales_rep='${REP2}' WHERE id='${P1}';`);
  const NM = ready(); savePrices(NM.J); const under = (uid) => { const p = preview(NM.J, uid); return `${p.payers[0].sales_rep_name} / ${p.invoices_under_name}`; }; const names = [REP, ADMIN].map(under).join(', '); const sameState = preview(NM.J, REP).state === preview(NM.J, ADMIN).state;
  make(NM.J, { actor: REP }); const canPost = [REP, REP2, ADMIN].map((uid) => look(NM.J, uid).set.can_post).join('/'); const nmInv = look(NM.J).set.invoices[0];
  const postOne = (uid) => code(rpc(uid, `to_jsonb('x'::text||COALESCE((public.post_invoice('${nmInv.invoice_id}'::uuid,${q(val(`SELECT public._invoice_post_version('${nmInv.invoice_id}'::uuid);`))},'p-${nid()}'))::text,''))`, { commit: false }));
  const NA = ready(); make(NA.J); const naCan = [REP, REP2, ADMIN].map((uid) => look(NA.J, uid).set.can_post).join('/'); asFixture(`UPDATE public.customers SET assigned_sales_rep=NULL WHERE id='${P1}';`);
  same('N1', 'The preview tells the customer\'s rep apart from the person the invoices will be under (whoever presses the button), with the same state for both; the made set names that person and says who can post, as posting then answers',
    '[FB] Rep Two / [UNDO] Rep, [FB] Rep Two / [UNDO] Admin, same state | [UNDO] Rep true/false/true, posting ok/INVOICE_SCOPE_DENIED/ok | made by an admin false/false/true', `${names}, ${sameState ? 'same' : 'OTHER'} state | ${nmInv.under_name} ${canPost}, posting ${[REP, REP2, ADMIN].map(postOne).join('/')} | made by an admin ${naCan}`);

  // The first press's late retry after one invoice was edited.
  const RP = ready({ split: HALF }); const rpExpr = makeExpr(RP.J, preview(RP.J).state, null, 'rp-1'); const rpFirst = call(ADMIN, rpExpr, 'rp'); saveInvoice(ADMIN, memberIds(RP.J)[0], { header_notes: 'gate code' }); dropReceipt('rp-1'); voidOne(memberIds(RP.J)[1]);
  const rpLate = JSON.parse(text(rpc(ADMIN, rpExpr))); const plain = (r) => JSON.stringify(r.invoices.map((i) => [i.invoice_id, i.invoice_number, i.customer_id, i.name, i.total_cents])); const cheapOnce = cheap({ split: SOLE }); const notNeeded = ready();
  same('R1', 'A late retry of "Make invoices" returns the first result, payers and cents, even after an invoice was edited; only the statuses are today\'s. The result says whether a below-cost reason was kept', 'first result, statuses cancelled/unposted, 10000 of 10000 | false false true',
    `${plain(rpLate) === plain(rpFirst) ? 'first result' : `${plain(rpFirst)} => ${plain(rpLate)}`}, statuses ${rpLate.invoices.map((i) => i.status).sort().join('/')}, ${rpLate.invoices.reduce((s, i) => s + i.total_cents, 0)} of ${rpLate.total_cents} | ${rpFirst.reason_saved} ${call(ADMIN, makeExpr(notNeeded.J, preview(notNeeded.J).state, 'not needed'), 'unneeded reason').reason_saved} ${call(ADMIN, makeExpr(cheapOnce.J, preview(cheapOnce.J).state, 'match'), 'needed reason').reason_saved}`);

  // A correction that adds a pass, finished while someone holds the job's invoices and then wants the job (as Send back and voiding do).
  const LK = ready(); make(LK.J); const lkLoad = val(`SELECT load_id FROM public.field_load_jobs WHERE job_id='${LK.J.job}';`); const lkFix = startFix(LK.J); call(ADMIN, saveExpr(LK.J, LK.J.fields[0], [[lkLoad, 5]], { day: WED }), 'extra pass');
  const lk = await raceInOrder(`RESET ROLE; PERFORM 1 FROM public.invoices i WHERE i.job_id='${LK.J.job}' FOR UPDATE; PERFORM pg_sleep(3); PERFORM 1 FROM public.jobs j WHERE j.id='${LK.J.job}' FOR UPDATE; r:='{}';`, ADMIN,
    sql(`public.finish_field_job_correction('${LK.J.job}'::uuid,'${lkFix}'::uuid,'finish-${nid()}')`), ADMIN, 'invoice-held');
  same('K1', 'Finishing a correction that adds a pass while someone is changing the job\'s invoices: told in plain words to try again, never a deadlock; pressed again it goes through', 'ok/FIELD_BILLING_BUSY ok, 2 records linked',
    `${said(lk).join('/')} ${code(finishFix(LK.J, lkFix))}, ${val(`SELECT count(*) FROM public.application_records a JOIN public.jobs j ON j.id=a.source_id AND a.invoice_id=j.invoice_id WHERE j.id='${LK.J.job}';`)} records linked`);

  // A payer's split put back to what the preview showed, exactly between two reads of the bill: the reader of who pays waits, once,
  // for that change. Whatever is paid must be what the checked state held.
  const splitNow = () => val(`SELECT default_commission_split::text FROM public.customers WHERE id='${P2}';`); const splitWas = splitNow(); const setSplit = (uid, name) => `UPDATE public.customers SET default_commission_split=${splitTo(uid, name, 100)} WHERE id='${P2}'`;
  const CR = ready({ split: [{ from: '2026-01-01', shares: { [P2]: 100 } }] }); asFixture(`${setSplit(REP, '[UNDO] Rep')};`); const crState = preview(CR.J).state; asFixture(`${setSplit(REP2, '[FB] Rep Two')};`);
  const returns = val("SELECT pg_get_function_result('public._field_job_pass_payers(uuid,uuid)'::regprocedure);");
  asFixture(`ALTER FUNCTION public._field_job_pass_payers(uuid,uuid) RENAME TO _proof_pass_payers; CREATE FUNCTION public._field_job_pass_payers(p_job_id uuid, p_flip_field uuid DEFAULT NULL) RETURNS ${returns} LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $f$
    BEGIN IF current_setting('application_name')='fbill-split-back-1' AND COALESCE(current_setting('proof.waited',true),'')='' THEN PERFORM set_config('proof.waited','yes',true); PERFORM pg_sleep(3); END IF;
      RETURN QUERY SELECT * FROM public._proof_pass_payers($1,$2); END $f$;`);
  const crRace = await raceInOrder(sql(makeExpr(CR.J, crState)), ADMIN, `RESET ROLE; SET LOCAL session_replication_role=replica; ${setSplit(REP, '[UNDO] Rep')}; r:='{}';`, ADMIN, 'split-back');
  asFixture('DROP FUNCTION public._field_job_pass_payers(uuid,uuid); ALTER FUNCTION public._proof_pass_payers(uuid,uuid) RENAME TO _field_job_pass_payers;');
  const crFirst = commissions(CR.J); if (said(crRace)[0] !== 'ok') make(CR.J); const crNow = commissions(CR.J); asFixture(`UPDATE public.customers SET default_commission_split=${splitWas ? `${q(splitWas)}::jsonb` : 'NULL'} WHERE id='${P2}';`);
  same('C1', 'A payer\'s commission split changed while the bill is being made: the split paid is always the one in the state that was checked, never one from another moment', 'FIELD_BILLING_CHANGED/ok none | reviewed again P2 [UNDO] Rep 50.00 pending', `${said(crRace).join('/')} ${crFirst} | reviewed again ${crNow}`);

  // One payer's invoice deleted: the others can still post, so the job says who is no longer billed.
  const DX = ready({ split: THIRDS }); make(DX.J); const dxWhole = look(DX.J).set.not_billed; const dxIds = memberIds(DX.J); const dxDel = del([dxIds[1]]); const dx = look(DX.J).set; 
  // The posting screen loads the invoices that are still there.
  const dxVersions = val(`SELECT jsonb_object_agg(i.id, public._invoice_post_version(i.id))::text FROM public.invoices i WHERE i.job_id='${DX.J.job}' AND i.deleted_at IS NULL;`);
  const dxPost = code(rpc(ADMIN, `public.post_invoice_group('${dx.invoice_group_id}'::uuid,'${ADMIN}'::uuid,${q(dxVersions)}::jsonb,'post-${nid()}')`)); const dx2 = look(DX.J).set;
  same('E6', 'One payer\'s invoice deleted from the invoice list: the job stays invoiced and names that payer and amount as not billed, before and after the others are posted', '[] | ok [FB] P2 Landlord 3333 deleted | ok [FB] P2 Landlord 3333 deleted, 2 posted',
    `${JSON.stringify(dxWhole)} | ${dxDel} ${(dx.not_billed ?? []).map((n) => `${n.name} ${n.billed_cents} ${n.status}`).join()} | ${dxPost} ${(dx2.not_billed ?? []).map((n) => `${n.name} ${n.billed_cents} ${n.status}`).join()}, ${dx2.invoices.filter((i) => i.status === 'posted').length} posted`);

  // -----------------------------------------------------------------------------------------------------------------
  // Review round 2. A save that changes no line of a tank-stock job's invoice changes its header only.
  // -----------------------------------------------------------------------------------------------------------------
  const P4 = nid(); asFixture(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ('${P4}','[FB] P4 Landlord',true,1);`);
  // Every line, share and commission row as stored, the totals, and the below-cost log.
  const moneyRows = (J) => val(`WITH i AS (SELECT * FROM public.invoices WHERE job_id='${J.job}') SELECT concat_ws(' | ',(SELECT string_agg(i.id||' '||i.total_amount_cents||' '||i.total_cost_cents,',' ORDER BY i.id) FROM i),
    (SELECT string_agg(to_jsonb(l)::text,',' ORDER BY l.id) FROM public.invoice_items l JOIN i ON i.id=l.invoice_id),(SELECT string_agg(to_jsonb(s)::text,',' ORDER BY s.id) FROM public.invoice_shares s JOIN i ON i.id=s.invoice_id),
    (SELECT string_agg(to_jsonb(c)::text,',' ORDER BY c.id) FROM public.commissions c JOIN i ON i.id=c.invoice_id),(SELECT count(*) FROM public.below_cost_approvals a JOIN i ON i.id=a.entity_id));`);
  const feeCents = (J) => val(`SELECT string_agg(l.extended_cents::text,'/' ORDER BY i.customer_id='${P1}' DESC, i.customer_id)||' of '||sum(l.extended_cents) FROM public.invoice_items l JOIN public.invoices i ON i.id=l.invoice_id WHERE i.job_id='${J.job}' AND i.status='unposted' AND l.is_application_fee;`);
  const paidTo = (J) => val(`SELECT string_agg(c.recipient||' '||c.commission_amount::numeric(10,2),', ' ORDER BY c.recipient) FROM public.commissions c WHERE c.job_id='${J.job}' AND c.status='pending';`);
  const noteOn = (J, uid, change = {}) => { const was = moneyRows(J); const saved = memberIds(J).map((i) => saveInvoice(uid, i, { header_notes: `gate code ${uid}`, invoice_date: '2026-11-21' }, change)).join('/');
    return `${saved} ${moneyRows(J) === was ? 'nothing moved' : 'MOVED'}, edited ${look(J).set.invoices.map((i) => i.edited).join('/')}, ${val(`SELECT count(*) FROM public.invoices WHERE job_id='${J.job}' AND header_notes='gate code ${uid}' AND invoice_date='2026-11-21';`)} saved`; };
  const season27 = (J) => asFixture(`UPDATE public.jobs SET season=2027 WHERE id='${J.job}';`);
  const FOUR = [{ from: '2026-01-01', shares: { [P1]: 25.03, [P2]: 24.99, [P3]: 24.99, [P4]: 24.99 } }];
  const acreShared = (recipe = [{ product: mkProduct(), rate: 1, cs: true }]) => { const J = mkJob({ fields: [{ acres: 1, split: FOUR }], recipe, service: mkService({ rate: 1000 }) }); season27(J); spray(J, [1]); return J; };
  const TWO_WAY = `'{"splits":[{"recipient":"[UNDO] Rep","recipient_user_id":"${REP}","percentage":50},{"recipient":"[FB] Rep Two","recipient_user_id":"${REP2}","percentage":50}]}'::jsonb`;
  // One case that cannot run is a failed case; the others still run.
  const part = (id, run) => { try { run(); } catch (e) { caseResult(id, 'runs to its end', 'done', String(e.message ?? e).slice(0, 600), false); } };
  part('E7', () => {
  const noteCases = [ADMIN, REP].map((uid) => {
    const fee = acreShared(); make(fee, { actor: uid }); const feeWas = feeCents(fee); const fees = `${feeWas} ${noteOn(fee, uid)} ${feeCents(fee) === feeWas ? 'same' : feeCents(fee)}`;
    const pay2 = ready({ acres: 1, price: 10501 }).J; season27(pay2); asFixture(`UPDATE public.jobs SET commission_split=${TWO_WAY} WHERE id='${pay2.job}';`); make(pay2, { actor: uid }); lastFirst(pay2.job); const payWas = paidTo(pay2);
    const pays = `${payWas} ${noteOn(pay2, uid)} ${paidTo(pay2) === payWas ? 'same' : paidTo(pay2)}`;
    const low = cheap({ split: SOLE }).J; season27(low); make(low, { actor: uid, reason: 'match a competitor' }); const lows = noteOn(low, uid);
    const free = ready({ service: mkService({ rate: 0 }) }).J; season27(free); choose(free, 'service_rate', null, '0', 'free for this field', uid); make(free, { actor: uid, reason: 'free for this field' }); const frees = noteOn(free, uid);
    return [fees, pays, lows, frees].join(' ; ');
  });
  const noted = 'ok nothing moved, edited false, 1 saved'; const wantedNotes = `253/249/249/249 of 1000 ok/ok/ok/ok nothing moved, edited false/false/false/false, 4 saved same ; [FB] Rep Two 50.00, [UNDO] Rep 50.01 ${noted} same ; ${noted} ; ${noted}`;
  same('E7', 'A note and a date saved from the invoice screen, by an admin and by the rep who made the set, move no line, cent, cost, share, commission or below-cost record: one acre at $10 shared 25.03/24.99/24.99/24.99; $100.01 of profit split 50/50; a price below cost; a $0 service', `${wantedNotes} | ${wantedNotes}`, noteCases.join(' | '));
  });
  part('E8', () => {
  // The price of one line typed and put back: the screen works its total out again, but quantity and price are the saved ones.
  const typedBack = acreShared([{ product: mkProduct(), rate: 1, price: 1003 }]); make(typedBack); const typed = noteOn(typedBack, ADMIN, (l) => ({ extended_cents: Math.round(l.quantity * l.unit_price_cents) }));
  // One product's price changed: refused, and nothing of the invoice moves.
  const one2 = memberIds(typedBack)[0]; const lineNow = () => val(`SELECT string_agg(l.quantity||'x'||l.unit_price_cents||'='||l.extended_cents,' ' ORDER BY l.is_application_fee)||' total '||max(i.total_amount_cents)||' share '||(SELECT sum(s.amount_cents) FROM public.invoice_shares s WHERE s.invoice_id='${one2}')||' profit '||COALESCE((SELECT max(c.order_profit)::numeric(10,2)::text FROM public.commissions c WHERE c.invoice_id='${one2}' AND c.status='pending'),'none')
    FROM public.invoice_items l JOIN public.invoices i ON i.id=l.invoice_id WHERE i.id='${one2}';`);
  const lineWas = lineNow(); const lineSaved = saveInvoice(ADMIN, one2, {}, (l) => (l.product_id ? { unit_price_cents: 1103, extended_cents: Math.round(l.quantity * 1103) } : {}));
  same('E8', 'A price typed and put back changes nothing. A changed price is refused; the lines, total, share and commission stay', 'ok/ok/ok/ok nothing moved, edited false/false/false/false, 4 saved | 0.2503x1003=253 0.2503x1000=253 total 506 share 506 profit 1.28 | FIELD_BILLING_LINES_LOCKED same',
    `${typed} | ${lineWas} | ${lineSaved} ${lineNow() === lineWas ? 'same' : lineNow()}`);

  });
  part('C2', () => {
  // Two cents of product profit between four people: the shared commission helper cannot share it. Today's Create Invoice and this one.
  const FOUR_WAY = `'{"splits":[${[[REP, '[UNDO] Rep'], [REP2, '[FB] Rep Two'], [ADMIN, '[UNDO] Admin'], [DENIED_REP, '[FB] Jobs Denied Rep']].map(([uid, name]) => `{"recipient":"${name}","recipient_user_id":"${uid}","percentage":25}`).join(',')}]}'::jsonb`;
  const penny = ready({ acres: 1, price: 502 }).J; asFixture(`UPDATE public.jobs SET commission_split=${FOUR_WAY} WHERE id='${penny.job}';`); const pennySaid = tryMake(penny);
  const pennyRows = val(`SELECT string_agg(commission_amount::text,' ' ORDER BY recipient)||', profit '||string_agg(DISTINCT trim_scale(order_profit)::text,'/')||', '||count(*)||' people' FROM public.commissions WHERE job_id='${penny.job}';`);
  const pennyOld = mkJob({ fields: [{ acres: 1, split: SOLE }], recipe: [{ product: mkProduct({ price: 5.02, cost: 5 }), rate: 1, price: 502 }], shares: [{ field: 0, customer: P1, pct: 100 }] });
  asFixture(`UPDATE public.jobs SET status='completed', stock_path='at_completion', commission_split=${FOUR_WAY} WHERE id='${pennyOld.job}';`); const pennyToday = rpc(ADMIN, `public.transfer_job_to_invoice('${pennyOld.job}'::uuid,'${ADMIN}'::uuid,'old-${nid()}')`);
  say(`two cents between four people, Create Invoice today: ${pennyToday.slice(0, 260)}`); say(`and field billing: ${pennySaid.slice(0, 260)}`);
  same('C2', 'Two cents of profit between four people: the job bills, nobody\'s commission is below zero and they add up to the profit. Today\'s Create Invoice stops on the same jobs, on the bare database rule', 'ok 0.01 0.00 0.01 0.00, profit 0.02, 4 people | Create Invoice stops on the rule',
    `${code(pennySaid)} ${pennyRows || 'NO ROWS'} | Create Invoice ${/violates check constraint/.test(pennyToday) ? 'stops on the rule' : pennyToday.slice(0, 120)}`);

  });
  part('U1', () => {
  // Sent back: the job's own split is what it was, so a quote corrected meanwhile is the one paid next time; the job's own stays its own.
  const ownSplit = (J) => val(`SELECT COALESCE(commission_split#>>'{splits,0,recipient}','none') FROM public.jobs WHERE id='${J.job}';`);
  const SB = ready({ split: HALF }).J; const sbQuote = nid(); const sbSplit = (uid, name) => asFixture(`UPDATE public.quotes SET commission_split=${splitTo(uid, name, 100)} WHERE id='${sbQuote}';`);
  asFixture(`INSERT INTO public.quotes(id,quote_number,customer_id,created_by,status,created_at) VALUES ('${sbQuote}','PQ-${sbQuote.slice(-4)}','${P1}','${ADMIN}','draft','2026-11-01T12:00:00Z'); UPDATE public.jobs SET quote_id='${sbQuote}', commission_split=NULL WHERE id='${SB.job}';`);
  sbSplit(REP, '[UNDO] Rep'); make(SB); const sbBilled = ownSplit(SB); const sbPosted = `${code(post(SB))} ${code(unpost(SB))}`; back(SB); const sbBack = ownSplit(SB); sbSplit(REP2, '[FB] Rep Two'); make(SB); const sbPaid = val(`SELECT string_agg(recipient,',') FROM public.commissions WHERE job_id='${SB.job}' AND customer_id='${P1}' AND status='pending';`);
  asFixture(`UPDATE public.jobs SET quote_id=NULL WHERE id='${SB.job}';`);
  const SC = ready().J; asFixture(`UPDATE public.jobs SET commission_split=${splitTo(REP2, '[FB] Rep Two', 100)} WHERE id='${SC.job}';`); make(SC); back(SC); const scBack = ownSplit(SC);
  const SD = ready().J; asFixture(`UPDATE public.jobs SET commission_split=NULL WHERE id='${SD.job}'; UPDATE public.customers SET default_commission_split=NULL WHERE id='${P1}';`); make(SD); const sdNone = commissions(SD); back(SD); asFixture(`UPDATE public.customers SET default_commission_split=${splitTo(REP, '[UNDO] Rep', 100)} WHERE id='${P1}';`); make(SD);
  same('U1', 'Sent back, also after posting and unposting, the job has its own commission split from before again: a split corrected meanwhile on its quote (or, on an old job with none, on its customer) is paid on the next bill, and a job\'s own stays', 'billed [UNDO] Rep, ok ok, back none, paid [FB] Rep Two | own [FB] Rep Two | none then P1 [UNDO] Rep 50.00 pending',
    `billed ${sbBilled}, ${sbPosted}, back ${sbBack}, paid ${sbPaid} | own ${scBack} | ${sdNone} then ${commissions(SD)}`);

  });
  const mkThree = () => { const J = ready({ split: THIRDS }).J; make(J); return J; };
  const canPostNow = (J, uid = ADMIN) => { const s = look(J, uid).set; const group = look(J).set.invoice_group_id; const members = val(`SELECT jsonb_object_agg(i.id, public._invoice_post_version(i.id))::text FROM public.invoices i WHERE i.job_id='${J.job}' AND i.deleted_at IS NULL AND i.invoice_group_id='${group}';`);
    const r = rpc(uid, `public.post_invoice_group('${group}'::uuid,'${uid}'::uuid,${q(members)}::jsonb,'post-${nid()}')`, { commit: false }); return `${s.can_post} ${s.hidden ? 'hidden' : s.post_blocked_by ?? '-'} ${r.startsWith('ok|') ? 'posts' : 'refused'}`; };
  part('N2', () => {
  // Who may post, and what stops posting: the reader says what posting then answers.
  const VA = mkThree(); const vaFree = canPostNow(VA); const vaOther = canPostNow(VA, REP2); voidOne(memberIds(VA)[1]); const vaVoid = canPostNow(VA); const vaBack = look(VA).set.can_send_back;
  const VB = mkThree(); del([memberIds(VB)[1]]); const vbDel = canPostNow(VB); assert.equal(code(post(VB)), 'ok'); const vbPosted = canPostNow(VB);
  const VC = mkThree(); const period = nid(); const vcDay = val(`SELECT max(invoice_date)::text FROM public.invoices WHERE job_id='${VC.job}';`); asFixture(`INSERT INTO public.accounting_periods(id,period_start,period_end,status) SELECT '${period}',date_trunc('month','${vcDay}'::date)::date,(date_trunc('month','${vcDay}'::date)+interval '1 month - 1 day')::date,'closed';`); const vcClosed = canPostNow(VC); asFixture(`DELETE FROM public.accounting_periods WHERE id='${period}';`);
  same('N2', 'can_post says what group posting then answers, and why not: free; another rep; one member voided (the set can still be sent back); one member deleted (the others post); already posted; the month closed',
    'true - posts | false hidden refused | false MEMBER_VOIDED refused, send back true | true - posts | false POSTED refused | false PERIOD_CLOSED refused', `${vaFree} | ${vaOther} | ${vaVoid}, send back ${vaBack} | ${vbDel} | ${vbPosted} | ${vcClosed}`);

  });
  part('E9', () => {
  // Who was billed and no longer is, also when no invoice of the set is left.
  const goneFrom = (J) => (look(J).earlier_sets[0]?.not_billed ?? ['not told']).map((n) => (n.name ? `${n.name.slice(5, 7)} ${n.billed_cents} ${n.status}` : n)).join(', ') || 'nobody';
  const GA = ready({ acres: 75 }).J; make(GA); del(memberIds(GA)); const GB = mkThree(); const gb = memberIds(GB); voidOne(gb[0]); del(gb.slice(1)); const GC = mkThree(); voidOne(memberIds(GC)[1]); back(GC); const GD = mkThree(); back(GD);
  same('E9', 'A set none of whose invoices is left still says who was billed and no longer is: one payer deleted; one voided and two deleted; one voided before the rest were sent back; all sent back', 'P1 75000 deleted | P1 3334 cancelled, P2 3333 deleted, P3 3333 deleted | P2 3333 cancelled | nobody', [GA, GB, GC, GD].map(goneFrom).join(' | '));
  });
  part('R2', () => {
  // A row removed for good by maintenance.
  const GE = ready({ split: HALF }).J; const geExpr = makeExpr(GE, preview(GE).state, null, 'ge-1'); const geFirst = call(ADMIN, geExpr, 'ge'); const geIds = memberIds(GE);
  const without = (ids) => { const r = attempt(ADMIN, `RESET ROLE; SET LOCAL session_replication_role=replica; DELETE FROM public.invoices WHERE id=ANY(ARRAY[${ids.map((i) => `'${i}'`).join(',')}]::uuid[]); SET LOCAL session_replication_role=origin; SET LOCAL ROLE authenticated;
      SELECT ${geExpr} INTO r; SELECT public.get_field_job_invoices('${GE.job}'::uuid) INTO r2; RESET ROLE; v:=jsonb_build_array(r,r2)::text;`);
    if (!r.startsWith('ok|')) return r.slice(0, 160); const [again2, seen] = JSON.parse(text(r)); const told = seen.set?.not_billed ?? seen.earlier_sets[0].not_billed ?? [];
    return `${JSON.stringify((again2.invoices ?? []).map((i) => [i.invoice_id, i.name, i.total_cents])) === JSON.stringify(geFirst.invoices.map((i) => [i.invoice_id, i.name, i.total_cents])) ? 'every payer' : 'PAYERS LOST'} ${(again2.invoices ?? []).map((i) => i.status).join('/')}, not billed ${told.length}`; };
  same('R2', 'A late retry of "Make invoices" lists every first payer even when an invoice row, or all of them, is gone for good; the job names them as not billed', 'every payer unposted/deleted, not billed 1 | every payer deleted/deleted, not billed 2', `${without([geFirst.invoices[1].invoice_id])} | ${without(geIds)}`);

  });
  part('G1', () => {
  // Grams keep their pounds.
  const inGrams = (unit) => { const product = mkProduct(); asFixture(`UPDATE public.products SET product_form='dry', unit_size='${unit}', inventory_unit='${unit}', rate_unit='${unit}' WHERE id='${product}';`);
    const J = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product, rate: 40, rateUnit: unit, price: 100, priceUnit: unit }] }); const load = nid();
    const c = rpc(ADMIN, `public.confirm_field_load('${load}'::uuid,'${x.V}'::uuid,'[UNDO] Applicator',300,0,0,'ran_dry',ARRAY['${J.job}'::uuid],${q(JSON.stringify([{ product_id: product, amount: 400, unit, job_id: J.job, job_chemical_id: J.lines[0] }]))}::jsonb,'c-${load}')`); if (!c.startsWith('ok|')) return c.slice(0, 200);
    pass(J, J.fields[0], [[load, 10]]); close(J); const r = tryMake(J, { reason: 'checked' }); return r.startsWith('ok|') ? val(`SELECT l.quantity||' '||l.unit_size||' = '||COALESCE(l.total_applied_gl_lb||' '||l.gl_lb_unit,'BLANK') FROM public.invoice_items l JOIN public.invoices i ON i.id=l.invoice_id WHERE i.job_id='${J.job}';`) : r.slice(0, 200); };
  same('G1', 'A dry product billed in grams prints its pounds, as today\'s field invoices do', '400.0000 g = 0.8818 LB', inGrams('g'));

  });
  part('V1', () => {
  // Whatever is copied onto the invoice is part of what was reviewed.
  const RV = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [XLINE], service: SVC }); spray(RV, [10]); const reviewed = (change, undoIt) => { const seen = preview(RV).state; asFixture(change); const r = code(tryMake(RV, { state: seen })); if (undoIt) asFixture(undoIt); return r === 'FIELD_BILLING_CHANGED' ? 'asked again' : r.startsWith('ok') ? (back(RV), 'BILLED') : r; };
  const nameOf = (table, column, id) => q(val(`SELECT ${column} FROM public.${table} WHERE id='${id}';`)); const appName = nameOf('profiles', 'full_name', APP); const rigName = nameOf('vehicles', 'vehicle_name', x.V);
  const printedParts = { crop: [`UPDATE public.fields SET crop_type='Corn' WHERE id='${RV.fields[0]}';`], 'job note': [`UPDATE public.jobs SET notes='bill to the trust' WHERE id='${RV.job}';`], season: [`UPDATE public.jobs SET season=2027 WHERE id='${RV.job}';`],
    applicator: [`UPDATE public.profiles SET full_name='Renamed' WHERE id='${APP}';`, `UPDATE public.profiles SET full_name=${appName} WHERE id='${APP}';`], vehicle: [`UPDATE public.vehicles SET vehicle_name='Renamed' WHERE id='${x.V}';`, `UPDATE public.vehicles SET vehicle_name=${rigName} WHERE id='${x.V}';`],
    rate: [`UPDATE public.job_chemicals SET rate_per_acre=31 WHERE job_id='${RV.job}';`, `UPDATE public.job_chemicals SET rate_per_acre=32 WHERE job_id='${RV.job}';`],
    'EPA number kept on the job': [`UPDATE public.job_product_epa SET epa_registration='EPA-NEW' WHERE job_id='${RV.job}' AND product_id='${X}';`], 'field name': [`UPDATE public.fields SET field_name='[FB] Renamed' WHERE id='${RV.fields[0]}';`] };
  same('V1', 'Anything printed on the invoice that changes after the review asks for another look', Object.keys(printedParts).map((k) => `${k} asked again`).join(', '), Object.entries(printedParts).map(([k, [change, undoIt]]) => `${k} ${reviewed(change, undoIt)}`).join(', '));

  });
  part('S40', () => {
  // A split that changes only who pays for product: both kinds of acres are told.
  const AC = mkJob({ fields: [{ acres: 100, split: HALF }], recipe: [XLINE], service: SVC }); spray(AC, [100]); make(AC); const acv = nid();
  asFixture(`INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${acv}','${AC.fields[0]}',9,'2026-10-01'); INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES ('${acv}','${P1}',60000000,50000000),('${acv}','${P2}',40000000,50000000);`);
  same('S40', '"Usage changed" gives product and application acres apart, so a change in one alone is seen', 'P1 product 50->60 application 50->50 | P2 product 50->40 application 50->50',
    look(AC).set.usage.payers.map((y) => `${y.name.slice(5, 7)} ${y.fields.map((f) => `product ${f.product_acres_billed}->${f.product_acres_now} application ${f.application_acres_billed}->${f.application_acres_now}`).join()}`).sort().join(' | '));
  });

  // -----------------------------------------------------------------------------------------------------------------
  // Review round 3.
  // -----------------------------------------------------------------------------------------------------------------
  const dearer = (l) => (l.product_id ? { unit_price_cents: l.unit_price_cents + 100, extended_cents: Math.round(l.quantity * (l.unit_price_cents + 100)) } : {});
  const onlyInvoice = (J) => memberIds(J)[0];
  part('S28', () => {
  const soon = val("SELECT ((now() AT TIME ZONE 'America/Chicago')::date+1)::text;"); const nowDay = val("SELECT ((now() AT TIME ZONE 'America/Chicago')::date)::text;");
  const FD = ready().J; season27(FD); make(FD); const inv = onlyInvoice(FD); const head = () => val(`SELECT to_jsonb(i)::text FROM public.invoices i WHERE i.id='${inv}';`); const was = head();
  const refused = [saveInvoice(ADMIN, inv, { invoice_date: soon, header_notes: 'typed 22 for 22' }), saveInvoice(ADMIN, inv, { invoice_date: soon }, dearer)].join(' '); const kept = head() === was ? 'nothing saved' : 'SAVED';
  const inPast = saveInvoice(ADMIN, inv, { invoice_date: '2026-11-22' }); const due = val(`SELECT i.invoice_date||' due after '||(i.due_date-i.invoice_date)||' days' FROM public.invoices i WHERE i.id='${inv}';`); const onDay = saveInvoice(ADMIN, inv, { invoice_date: nowDay });
  asFixture(`UPDATE public.invoices SET invoice_date='${soon}' WHERE id='${inv}';`); const same0 = [saveInvoice(ADMIN, inv, { header_notes: 'a note' }), saveInvoice(ADMIN, inv, {}, dearer)].join(' ');
  const loose = nid(); asFixture(`INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,season,total_amount_cents,created_by) VALUES ('${loose}','PF-${loose.slice(-6)}','${P1}','field_application','draft','2026-11-20',2027,1000,'${ADMIN}');
    INSERT INTO public.invoice_items(invoice_id,description,quantity,unit_size,unit_price_cents,extended_cents,cost_cents,sort_order,is_application_fee) VALUES ('${loose}','service',1,'acre',1000,1000,0,1,true);
    INSERT INTO public.invoice_shares(invoice_id,customer_id,customer_name,split_percentage,acres,amount_cents,is_primary,sort_order) VALUES ('${loose}','${P1}','[FB] P1 Grower',100,1,1000,true,1);`);
  same('S28', 'An unposted invoice of a tank-stock job cannot be given a date after today, whether only the date or a line changes too; an earlier date saves and the due date follows the terms, today saves, a date already in the future may stay, its lines still locked; a field invoice with no job is as before, its season too',
    'FIELD_BILLING_DATE_IN_FUTURE FIELD_BILLING_DATE_IN_FUTURE, nothing saved | ok 2026-11-22 due after 30 days, ok | ok FIELD_BILLING_LINES_LOCKED | no job ok, another season INVOICE_FILED_SEASON_CHANGE_NOT_ALLOWED', `${refused}, ${kept} | ${inPast} ${due}, ${onDay} | ${same0} | no job ${saveInvoice(ADMIN, loose, { invoice_date: soon })}, another season ${saveInvoice(ADMIN, loose, { season: 2026 })}`);
  });
  part('E10', () => {
  const XD = mkThree(); const gone = memberIds(XD)[1]; del([gone]); const row = () => val(`SELECT to_jsonb(i)::text||(SELECT string_agg(to_jsonb(l)::text,',' ORDER BY l.id) FROM public.invoice_items l WHERE l.invoice_id=i.id) FROM public.invoices i WHERE i.id='${gone}';`); const was = row();
  same('E10', 'An invoice deleted while someone has it open cannot be saved, a note or a line; nothing in it moves', 'FIELD_BILLING_INVOICE_DELETED FIELD_BILLING_INVOICE_DELETED, same', `${saveInvoice(ADMIN, gone, { header_notes: 'late' })} ${saveInvoice(ADMIN, gone, {}, dearer)}, ${row() === was ? 'same' : 'CHANGED'}`);
  });
  part('U2', () => {
  // The people in a split leave, or are renamed, between the bill and the send-back.
  const stored = (J) => val(`SELECT COALESCE(commission_split::text,'none') FROM public.jobs WHERE id='${J.job}';`); const person = (change) => asFixture(`UPDATE public.profiles SET ${change} WHERE id='${REP2}';`);
  const TWO = splitTo(REP2, '[FB] Rep Two', 100); const ownJob = (split) => { const J = ready().J; asFixture(`UPDATE public.jobs SET commission_split=${split} WHERE id='${J.job}';`); return J; };
  const quoted = (split) => { const J = ready().J; const id = nid(); asFixture(`INSERT INTO public.quotes(id,quote_number,customer_id,created_by,status,created_at,commission_split) VALUES ('${id}','PQ-${id.slice(-4)}','${P1}','${ADMIN}','draft','2026-11-01T12:00:00Z',${split}); UPDATE public.jobs SET quote_id='${id}', commission_split=NULL WHERE id='${J.job}';`); return J; };
  const went = (J, change, meanwhile = '') => { make(J); const billed = stored(J); if (meanwhile) asFixture(meanwhile); person(change); const r = code(tryBack(J)); person("is_active=true, full_name='[FB] Rep Two'"); asFixture(`UPDATE public.jobs SET quote_id=NULL WHERE id='${J.job}';`);
    const now = stored(J); return `${r} ${now === 'none' ? 'none' : now === billed ? 'as billed' : now.includes('[UNDO] Rep') ? 'the new one' : `CHANGED ${now}`}`; };
  const changes = ['is_active=false', "full_name='[FB] Rep Renamed'", "full_name='[fb] REP two'"];
  const typedLow = `'{"splits":[{"recipient":"[fb] rep two","percentage":100}]}'::jsonb`;
  const given = quoted(TWO);
  same('U2', 'A person in the commission split who was deactivated, renamed, or renamed only in capitals since the bill never stops a send-back: the job\'s own split stays as billed, a job that read its quote\'s has none of its own again (also when the quote had the name in other capitals), and one given to the job since stays',
    'own ok as billed, ok as billed, ok as billed | quote\'s ok none, ok none, ok none, capitals ok none | ok the new one',
    `own ${changes.map((c) => went(ownJob(TWO), c)).join(', ')} | quote's ${changes.map((c) => went(quoted(TWO), c)).join(', ')}, capitals ${went(quoted(typedLow), 'is_active=true')} | ${went(given, 'is_active=true', `UPDATE public.jobs SET commission_split=${splitTo(REP, '[UNDO] Rep', 100)} WHERE id='${given.job}';`)}`);
  });
  part('Q2', () => {
  // A job scheduled from a quote the ordinary way: a quote without a split stores an empty one on the job, and that is the job's own.
  const sq = nid(); const section = nid(); asFixture(`INSERT INTO public.quotes(id,quote_number,customer_id,created_by,status,is_planned,created_at) VALUES ('${sq}','PQ-${sq.slice(-4)}','${P1}','${ADMIN}','draft',true,'2026-11-01T12:00:00Z'); INSERT INTO public.quote_sections(id,quote_id,section_name) VALUES ('${section}','${sq}','North');`);
  const scheduled = call(ADMIN, `public.create_job_from_quote_section('${sq}'::uuid,'${section}'::uuid,'${ADMIN}'::uuid,'sched-${nid()}')`, 'schedule').job_id; const onJob = val(`SELECT commission_split::text FROM public.jobs WHERE id='${scheduled}';`);
  const NW = ready().J; asFixture(`UPDATE public.jobs SET quote_id='${sq}', commission_split='${onJob}'::jsonb WHERE id='${NW.job}'; UPDATE public.quotes SET commission_split=${splitTo(REP2, '[FB] Rep Two', 100)} WHERE id='${sq}';`);
  make(NW); const first = commissions(NW); back(NW); make(NW); const second = commissions(NW); asFixture(`UPDATE public.jobs SET quote_id=NULL WHERE id='${NW.job}';`);
  same('Q2', 'A job scheduled from a quote with no commission split keeps "none" as its own, as Create Invoice has it: people added to the quote later earn nothing from it, also after a send-back', '{"splits": []} | none, then none', `${onJob} | ${first}, then ${second}`);
  });
  part('T3', () => {
  const terms = (value) => asFixture(`UPDATE public.customers SET payment_terms=${value} WHERE id='${P2}';`); const wasTerms = val(`SELECT COALESCE(quote_literal(payment_terms),'NULL') FROM public.customers WHERE id='${P2}';`);
  const TE = ready({ split: HALF }).J; const seen = preview(TE).state; terms("'Net 60'"); const asked = code(tryMake(TE, { state: seen })); const billed = code(tryMake(TE));
  const due = val(`SELECT string_agg(i.payment_terms||' '||(i.due_date-i.invoice_date),', ' ORDER BY i.customer_id='${P1}' DESC) FROM public.invoices i WHERE i.job_id='${TE.job}';`); terms(wasTerms);
  same('T3', 'A payer\'s payment terms changed after the preview ask for another look; reviewed again, each invoice is due by its own payer\'s terms', 'FIELD_BILLING_CHANGED ok | Net 30 30, Net 60 60', `${asked} ${billed} | ${due}`);
  });
  part('S41', () => {
  // Free application at a $5.00 cost an acre: a payer who owes nothing gets no invoice, and their acres' cost is on nobody else's.
  const free = (split, acres) => { const J = ready({ service: mkService({ rate: 0 }), split: [{ from: '2026-01-01', shares: split }], acres }).J; choose(J, 'service_rate', null, '0', 'free application'); const r = tryMake(J, { reason: 'free application' }); if (!r.startsWith('ok|')) return r.slice(0, 200);
    return val(`SELECT count(*)||' invoiced: '||string_agg(l.cost_cents||' for '||trim_scale(l.quantity)||' ac','/' ORDER BY l.quantity DESC, i.customer_id='${P1}' DESC)||', own acres '||bool_and(abs(l.cost_cents-l.quantity*500)<1)||', header right '||bool_and(i.total_cost_cents=l.cost_cents+(SELECT COALESCE(sum(public.safe_cents_qty(p.cost_cents,p.quantity)),0) FROM public.invoice_items p WHERE p.invoice_id=i.id AND NOT p.is_application_fee))||', logged '||(SELECT sum(a.total_shortfall_cents) FROM public.below_cost_approvals a WHERE a.entity_id IN (SELECT i2.id FROM public.invoices i2 WHERE i2.job_id='${J.job}'))
      FROM public.invoice_items l JOIN public.invoices i ON i.id=l.invoice_id WHERE i.job_id='${J.job}' AND l.is_application_fee;`); };
  const all3 = [P1, P2, P3].map((c) => ({ [P1]: [100, 33.333334], [P2]: [0, 33.333333], [P3]: [0, 33.333333], ...(c === P1 ? {} : { [P1]: [50, 33.333334], [c]: [50, 33.333333] }) }));
  same('S41', 'Free application shared with a payer who owes nothing: each invoice carries the cost of its own payer\'s acres only, in its header and in the below-cost log', '1 invoiced: 50000 for 100 ac, own acres true, header right true, logged 50000 | own acres true header right true, own acres true header right true, own acres true header right true',
    `${free({ [P1]: [100, 50], [P2]: [0, 50] }, 200)} | ${all3.map((s) => free(s, 100)).map((r) => (/own acres true, header right true/.test(r) ? 'own acres true header right true' : r)).join(', ')}`);
  });
  part('C4', () => {
  // A commission in an open payout, or paid: a note still saves; a new date does not. A filed season never changes.
  const tries = (J) => { const inv = onlyInvoice(J); const was = moneyRows(J); const note = saveInvoice(ADMIN, inv, { header_notes: 'gate code' }); const others = [{ invoice_date: '2026-11-21' }, { season: 2026, header_notes: 'typed with a season' }].map((h) => saveInvoice(ADMIN, inv, h)); return `${note} ${moneyRows(J) === was ? 'nothing moved' : 'MOVED'}, ${others.join(' ')} ${val(`SELECT season||' '||header_notes FROM public.invoices WHERE id='${inv}';`)}`; };
  const IB = ready().J; season27(IB); make(IB); const p = batch(IB); const inBatch2 = tries(IB); asFixture(`UPDATE public.commission_payments SET status='voided', voided_at=now(), voided_by='${ADMIN}' WHERE id='${p}';`);
  const IP = ready().J; season27(IP); make(IP); asFixture(`UPDATE public.commissions SET status='paid', paid_date='2026-12-01' WHERE job_id='${IP.job}';`);
  same('C4', 'With its commission in an open payout, or paid, an invoice\'s note still saves; a new date is refused, as any save was before; a season sent with a save is not taken: the invoice keeps its own', 'ok nothing moved, JOB_HAS_BATCHED_COMMISSIONS ok 2027 typed with a season | ok nothing moved, JOB_COMMISSIONS_PAID ok 2027 typed with a season', `${inBatch2} | ${tries(IP)}`);
  });
  part('E11', () => {
  const NB = mkThree(); del([memberIds(NB)[1]]); const NV = mkThree(); voidOne(memberIds(NV)[1]);
  same('E11', 'An invoice deleted, or voided: the job gives its amount as no longer billed', '3333 deleted | 3333 cancelled', [NB, NV].map((J) => look(J).set.not_billed.map((n) => `${n.billed_cents} ${n.status}`).join()).join(' | '));
  const ZE = ready().J; make(ZE); const inv = onlyInvoice(ZE);
  const was = moneyRows(ZE); const emptied = saveInvoice(ADMIN, inv, {}, { all: () => [] });
  const z = look(ZE).set.invoices[0]; same('E12', 'Removing every line is refused, and nothing in the invoice moves', 'FIELD_BILLING_LINES_LOCKED nothing moved 10000 not edited', `${emptied} ${moneyRows(ZE) === was ? 'nothing moved' : 'MOVED'} ${z.total_cents} ${z.edited ? 'EDITED' : 'not edited'}`);
  });
  part('R3', () => {
  // The answer to "Make invoices" itself, and its retry later.
  const told = (r) => `${r.under_name} ${r.can_post}${r.post_blocked_by ? ` ${r.post_blocked_by}` : ''}`; const RC = ready({ split: HALF }).J; savePrices(RC); const rcExpr = makeExpr(RC, preview(RC).state, null, 'rc-1'); const first = told(call(REP, rcExpr, 'rc'));
  const posted = code(post(RC)); const later = told(call(REP, rcExpr, 'rc again')); const RD = ready({ split: HALF }).J; const rdExpr = makeExpr(RD, preview(RD).state, null, 'rd-1'); call(ADMIN, rdExpr, 'rd'); del(memberIds(RD));
  same('R3', 'The answer to "Make invoices" says whose name the set is under and whether they can post it; its retry says so as of then', '[UNDO] Rep true | ok [UNDO] Rep false POSTED | [UNDO] Admin false NOTHING_LIVE', `${first} | ${posted} ${later} | ${told(call(ADMIN, rdExpr, 'rd again'))}`);
  });
  part('N3', () => {
  const IA = mkThree(); const active = (value) => asFixture(`UPDATE public.customers SET is_active=${value} WHERE id='${P2}';`); active(false); const off = canPostNow(IA); active(true);
  same('N3', 'A payer who is inactive stops posting, and the job says so', 'false PAYER_INACTIVE refused | true - posts', `${off} | ${canPostNow(IA)}`);
  // "Blocked" is for a job with nothing left to do.
  const unsprayed = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }] }); const ticket = nid(); asFixture(`INSERT INTO public.blend_tickets(id,ticket_number,uploaded_by,customer_id,job_id,payment_status) VALUES ('${ticket}','BT-${ticket.slice(-4)}','${ADMIN}','${P1}','${unsprayed.job}','billed');`);
  same('N4', 'What blocks billing is told only for a job that is otherwise ready: a billed blend ticket on a job still open is not', 'null', `${look(unsprayed).blocked_by}`);
  });

  // -----------------------------------------------------------------------------------------------------------------
  // Review round 4.
  // -----------------------------------------------------------------------------------------------------------------
  const ALICE = { [P1]: 100 }; const at = (shares) => [{ from: '2026-01-01', shares }]; const crop = (J, i, name) => asFixture(`UPDATE public.fields SET crop_type='${name}' WHERE id='${J.fields[i]}';`);
  const fieldsShown = (J) => val(`SELECT string_agg(CASE i.customer_id WHEN '${P1}' THEN 'P1' WHEN '${P2}' THEN 'P2' ELSE 'P3' END||' '||(SELECT string_agg(split_part(f,' ',3),'+' ORDER BY f) FROM unnest(i.field_names) f)||' '||trim_scale(i.total_acres)||' ac '||i.crop_type,', ' ORDER BY i.customer_id='${P1}' DESC, i.customer_id) FROM public.invoices i WHERE i.job_id='${J.job}' AND i.status='unposted';`);
  const shownFields = (payers) => payers.map((y) => `${y.name.slice(5, 7)} ${y.fields.map((f) => `${f.field_name.split(' ')[2]} ${Number(f.acres)}`).join('+') || '-'}`).sort().join(', ');
  const backDate = (J, i, shares) => { const v = nid(); asFixture(`INSERT INTO public.field_billing_split_versions(id,field_id,version_number,effective_from) VALUES ('${v}','${J.fields[i]}',9,'2026-10-01'); INSERT INTO public.field_billing_split_payers(version_id,customer_id,product_share_micro_pct,application_share_micro_pct) VALUES ${Object.entries(shares).map(([c, s]) => `('${v}','${c}',${Math.round([s].flat()[0] * 1e6)},${Math.round([s].flat().at(-1) * 1e6)})`).join(',')};`); };
  // One tank to a field: what each held, the first line of the recipe tied to its product.
  const tankEach = (J, acres, held) => { const loads = held.map((h, i) => { const t = tank(J, h.map(([product, amount]) => ({ product, amount, ...(J.recipe.some((r) => r.product === product) ? { line: J.lines[J.recipe.findIndex((r) => r.product === product)] } : {}) })), { acres: acres[i] }); pass(J, J.fields[i], [[t, acres[i]]]); return t; }); close(J); return loads; };
  const readAgain = (J, load, held) => call(ADMIN, `public.correct_field_load('${load}'::uuid,'${revision(load)}'::uuid,'read again',${q(JSON.stringify(held.map(([product, amount]) => { const n = J.recipe.findIndex((r) => r.product === product); return { product_id: product, amount, unit: 'gal', job_id: J.job, ...(n >= 0 ? { job_chemical_id: J.lines[n] } : {}) }; })))}::jsonb,'fix-${nid()}')`, 'read again');
  part('R7', () => {
  // North is P1's. On South P2 buys the product and P1 is down for the application only.
  const twoGrowers = (bills) => { const J = mkJob({ fields: [{ acres: 10, split: at(ALICE) }, { acres: 20, split: at({ [P1]: [0, 100], [P2]: [100, 0] }) }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }], service: mkService({ rate: 700, bills }) });
    crop(J, 0, 'soybeans'); crop(J, 1, 'corn'); spray(J, [10, 20]); return J; };
  const OFF = twoGrowers(false); const offShown = shownFields(preview(OFF).payers); make(OFF); const ON = twoGrowers(true); const onShown = shownFields(preview(ON).payers); make(ON);
  same('R7', 'A payer listed only for the application of a field owes nothing for it when the application is not billed: neither grower\'s invoice, nor the preview, names the other\'s field, its acres or its crop; when it is billed the field is on the bill of the one who pays for it',
    'P1 A 10, P2 B 20 | P1 A 10 ac soybeans, P2 B 20 ac corn || P1 A 10+B 20, P2 B 20 | P1 A+B 30 ac corn, P2 B 20 ac corn', `${offShown} | ${fieldsShown(OFF)} || ${onShown} | ${fieldsShown(ON)}`);
  // The application of South then moves to P2: with no application billed nobody's bill changes.
  const moveApplication = (J) => { backDate(J, 1, { [P2]: 100 }); return usageOf(J); };
  same('R7b', '"Usage changed" follows the same rule: who is down for an application nobody is billed for is not a change; for a billed one it is', 'no note then no note | no note then P1 -14000 (30->10 1 field), P2 14000 (0->20 1 field)', [OFF, ON].map((J) => `${usageOf(J)} then ${moveApplication(J)}`).join(' | '));
  });
  part('R7c', () => {
  // P1 buys what went on North and has half a percent of South, where a $1.00 product went: half a cent, which is no line. P2 is the job's customer.
  const sliver = (beside) => { const north = mkProduct(); const south = mkProduct({ price: 1, cost: 0.5 }); const more = mkProduct();
    const J = mkJob({ customer: P2, fields: [{ acres: 10, split: at(ALICE) }, { acres: 20, split: at({ [P1]: 0.5, [P2]: 99.5 }) }], recipe: [{ product: north, rate: 1, price: 1000 }], service: mkService({ bills: false }) });
    crop(J, 0, 'soybeans'); crop(J, 1, 'corn'); tankEach(J, [10, 20], [[[north, 10]], [[south, 1], ...(beside ? [[more, 20]] : [])]]); decide(J, north, 'actual'); decide(J, south, 'actual'); choose(J, 'price', south, '100', 'a sample');
    if (beside) { decide(J, more, 'actual'); choose(J, 'price', more, '1000', 'substitute'); }
    return J; };
  const told = (J) => { const shown = shownFields(preview(J).payers); make(J); return `${shown} | ${fieldsShown(J)}`; }; const alone = sliver(false); const two = sliver(true); const both = [alone, two].map(told);
  same('R7c', 'A payer whose share of all that went on a field rounds to nothing is billed nothing for it: the field, its acres and its crop are not on their preview or invoice, whatever else they buy; when one of two products there still bills them, the field stays with their acres of it',
    'P1 A 10, P2 B 19.9 | P1 A 10 ac soybeans, P2 B 19.9 ac corn || P1 A 10+B 0.1, P2 B 19.9 | P1 A+B 10.1 ac corn, P2 B 19.9 ac corn', both.join(' || '));
  const told2 = [alone, two].map((J) => { const none = usageOf(J); backDate(J, 1, { [P1]: 0.4, [P2]: 99.6 }); return `${none} then ${look(J).set.usage.payers.map((y) => `${y.name.slice(5, 7)} ${y.difference_cents} ${y.fields.map((f) => `${f.field_name.split(' ')[2]} ${f.product_acres_billed}->${f.product_acres_now}`).join('+')}`).join(', ')}`; });
  same('R7d', '"Usage changed" leaves out the same field: a share of it that bills nothing before and after is not a change; one that bills is', 'no note then P2 0 B 19.9->19.92 | no note then P1 -20 B 0.1->0.08, P2 20 B 19.9->19.92', told2.join(' | '));
  });
  part('S42', () => {
  // 100 acres at a cent an acre, $5.00 an acre in cost: P2's half acre comes to half a cent, which is no line.
  const cheapest = (own) => { const J = mkJob({ fields: [{ acres: 99.5, split: at(ALICE) }, { acres: 0.5, split: at({ [P1]: [own ? 0 : 100, 0], [P2]: [own ? 100 : 0, 100] }) }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }], service: mkService({ rate: 1 }) });
    spray(J, [99.5, 0.5]); const r = tryMake(J, { reason: 'introductory rate' }); if (!r.startsWith('ok|')) return r.slice(0, 200);
    return `${val(`SELECT string_agg(CASE i.customer_id WHEN '${P1}' THEN 'P1' ELSE 'P2' END||' service '||COALESCE((SELECT ii.extended_cents||' cost '||ii.cost_cents FROM public.invoice_items ii WHERE ii.invoice_id=i.id AND ii.is_application_fee),'none')||' total cost '||i.total_cost_cents,', ' ORDER BY i.customer_id='${P1}' DESC) FROM public.invoices i WHERE i.job_id='${J.job}';`)}; short ${val(`SELECT sum(a.total_shortfall_cents) FROM public.below_cost_approvals a WHERE a.entity_id IN (SELECT i.id FROM public.invoices i WHERE i.job_id='${J.job}');`)}`; };
  same('S42', 'A payer whose service comes to nothing keeps the cost of their own acres, with or without an invoice of their own: it is never on the other payer\'s, in the line, the header or the below-cost log',
    'P1 service 100 cost 49750 total cost 99750; short 49650 | P1 service 100 cost 49750 total cost 99500, P2 service none total cost 250; short 49650', `${cheapest(false)} | ${cheapest(true)}`);
  });
  part('G6', () => {
  // A substitute billed at a typed amount, then taken out of the tank by a correction.
  const plan = mkProduct(); const sub = mkProduct(); const J = mkJob({ fields: [{ acres: 10, split: HALF }], recipe: [{ product: plan, rate: 1, price: 1000 }] });
  const { load } = spray(J, [10], { inputs: [{ product: plan, amount: 10, line: J.lines[0] }, { product: sub, amount: 12 }] }); decide(J, sub, 'typed', 10); choose(J, 'price', sub, '1000', 'substitute'); make(J); const none = usageOf(J);
  const fix = startFix(J); fixTank(J, load, plan, 10); const gone = usageOf(J); fixTank(J, load, plan, 14); const picks = () => { const u = look(J).set.usage; return `${usageOf(J)}, ${u.needs_pick.map((e) => (e.product_id === plan ? 'pick asked' : 'OTHER')).join() || 'no pick asked'}`; }; const more = picks(); fixTank(J, load, plan, 10); finishFix(J, fix);
  // Two owners, the substitute only in the first one's tank: with that tank read again it is still the first one's alone.
  const W = mkJob({ fields: [{ acres: 10, split: at(ALICE) }, { acres: 10, split: at({ [P2]: 100 }) }], recipe: [{ product: plan, rate: 1, price: 1000 }] });
  const tanks = [[{ product: plan, amount: 10, line: W.lines[0] }, { product: sub, amount: 12 }], [{ product: plan, amount: 10, line: W.lines[0] }]].map((held, i) => { const t = tank(W, held, { acres: 10 }); pass(W, W.fields[i], [[t, 10]]); return t; });
  close(W); decide(W, sub, 'typed', 10); choose(W, 'price', sub, '1000', 'substitute'); const wBilled = make(W) && writtenTotals(W); const wFix = startFix(W); fixTank(W, tanks[0], plan, 10); const wGone = usageOf(W); finishFix(W, wFix);
  same('G6', 'A substitute billed at a typed 10 gallons and then taken out of the tank by a correction: it is named as one that cannot be compared and no payer shows a dollar for it, also when only one of two owners had it',
    'no note | unknown shared_differently | needs a pick unknown shared_differently, pick asked then unknown shared_differently, no pick asked | 30000: 20000/10000/- unknown shared_differently',
    `${none} | ${gone} | ${more} then ${picks()} | ${wBilled} ${wGone}`);
  });
  part('G8', () => {
  // The recipe names both products; the second was only in P1's tank, billed at a typed 10 gallons and so all to P1.
  const plan = mkProduct(); const other = mkProduct(); const recipe = [plan, other].map((product) => ({ product, rate: 1, price: 1000 }));
  const J = mkJob({ fields: [{ acres: 10, split: at(ALICE) }, { acres: 10, split: at({ [P2]: 100 }) }], recipe }); const [first] = tankEach(J, [10, 10], [[[plan, 10], [other, 12]], [[plan, 10]]]); decide(J, other, 'typed', 10); make(J); const billed = writtenTotals(J);
  const fix = startFix(J); readAgain(J, first, [[plan, 10]]); const gone = usageOf(J); const asked = look(J).set.usage.needs_pick.map((e) => (e.product_id === other ? 'pick asked' : 'OTHER')).join() || 'no pick asked'; readAgain(J, first, [[plan, 10], [other, 12]]); const back2 = usageOf(J); finishFix(J, fix);
  // Never in a tank: billed at a typed amount by acres, and by acres it follows a split corrected later.
  const N = mkJob({ fields: [{ acres: 10, split: HALF }], recipe }); tankEach(N, [10], [[[plan, 10]]]); decide(N, other, 'typed', 10); make(N); const never = usageOf(N); backDate(N, 0, { [P1]: 75, [P2]: 25 });
  // The same, by acres between two owners, and only then found in the first one's tank.
  const F = mkJob({ fields: [{ acres: 10, split: at(ALICE) }, { acres: 10, split: at({ [P2]: 100 }) }], recipe }); const [firstOf] = tankEach(F, [10, 10], [[[plan, 10]], [[plan, 10]]]); decide(F, other, 'typed', 10); make(F); const fWas = usageOf(F);
  const fFix = startFix(F); readAgain(F, firstOf, [[plan, 10], [other, 10]]); const found = look(F).set.usage; const fNow = `${found.payers.length} payers changed, ${found.unknown.map((e) => `${e.product_id === other ? 'named' : 'OTHER'} ${e.why}`).join()}`; finishFix(F, fFix);
  same('G8', 'A typed amount is worked out again only when it is shared as it was billed. Shared by tank and then in no tank, though the recipe names it: named, no dollars, and the job needs a pick to bill again; put back, the note is gone. Shared by acres and still so: it follows a split corrected later. Shared by acres and then found in one owner\'s tank: named, no dollars',
    '30000: 20000/10000/- | needs a pick unknown shared_differently, pick asked | no note | no note then P1 5000 (5->7.5 5->7.5 1 field), P2 -5000 (5->2.5 5->2.5 1 field) | no note then 0 payers changed, named shared_differently',
    `${billed} | ${gone}, ${asked} | ${back2} | ${never} then ${usageOf(N)} | ${fWas} then ${fNow}`);
  });
  part('G9', () => {
  // A substitute at a typed amount on North, a product billed as sprayed on South; every line is shared by tank. A tank read again as holding
  // neither holds a new product (a tank is never empty), whose amount nobody has picked yet: it cannot be compared either.
  const y = mkProduct(); const x2 = mkProduct(); const z = mkProduct(); const two = () => { const J = mkJob({ fields: [{ acres: 10, split: at(ALICE) }, { acres: 20, split: at(ALICE) }], recipe: [{ product: y, rate: 1, price: 1000 }] });
    const loads = tankEach(J, [10, 20], [[[x2, 12]], [[y, 20]]]); decide(J, y, 'actual'); decide(J, x2, 'typed', 10); choose(J, 'price', x2, '1000', 'substitute'); make(J); return { J, loads }; };
  const fieldsNow = (J) => { const u = look(J).set.usage; return `${u.payers.map((e) => `${e.difference_cents} ${e.fields.map((f) => `${f.field_name.split(' ')[2]} ${f.product_acres_billed}->${f.product_acres_now}`).join('+')}`).join() || 'no payer'}, ${u.unknown.map((e) => `${e.product_id === x2 ? 'substitute' : e.product_id === z ? 'new one' : 'OTHER'} ${e.why}`).sort().join(' + ') || 'nothing named'}`; };
  const S = two(); const sFix = startFix(S.J); readAgain(S.J, S.loads[0], [[y, 20]]); readAgain(S.J, S.loads[1], [[z, 1]]); const swapped = fieldsNow(S.J); finishFix(S.J, sFix);
  const O = two(); const oFix = startFix(O.J); readAgain(O.J, O.loads[0], [[z, 1]]); const only = fieldsNow(O.J); finishFix(O.J, oFix);
  same('G9', 'A product that cannot be compared neither hides nor makes a field change: with it gone and the other product moved from South to North, South shows as gone; with it gone alone, no field changes', '0 B 20->0, new one amount + substitute shared_differently | no payer, new one amount + substitute shared_differently', `${swapped} | ${only}`);
  });
  part('G7', () => {
  // A tank corrected to an amount too large to be real, on a product billed as sprayed: too many gallons to print, then too many dollars as well.
  // Beside it another goes from 12 to 14 gallons at $10.00: that difference is still told.
  const product = mkProduct(); const other = mkProduct(); const J = mkJob({ fields: [{ acres: 10, split: HALF }], recipe: [product, other].map((p) => ({ product: p, rate: 1, price: 1000 })) }); const [load] = tankEach(J, [10], [[[product, 12], [other, 12]]]); decide(J, product, 'actual'); decide(J, other, 'actual'); make(J);
  const shown = (amount) => { readAgain(J, load, [[product, amount], [other, 14]]); const u = look(J).set.usage; return `${u.changed} ${u.payers.map((y) => `${y.name.slice(5, 7)} ${y.difference_cents}`).join() || 'no cents shown'}, ${u.unknown.map((e) => `${e.product_id === product ? 'named' : 'OTHER'} ${e.why}`).join() || 'NOT NAMED'}`; };
  const fix = startFix(J); const seen = [200000000000, 2000000000000].map(shown).join(' ; '); readAgain(J, load, [[product, 12], [other, 12]]); finishFix(J, fix);
  same('G7', 'A billed product corrected to an amount too large to work out is named as one that cannot be compared; no false credit or charge is shown, and the other product\'s difference still is; put right, the note is gone', 'true P1 1000,P2 1000, named too_large ; true P1 1000,P2 1000, named too_large | no note', `${seen} | ${usageOf(J)}`);
  });
  part('N5', () => {
  // A rep's set where an admin gave one payer's invoice to another rep and then voided it.
  const J = ready({ split: THIRDS }).J; make(J, { actor: REP }); const own = `${look(J, REP).set.can_send_back}`; const moved = memberIds(J)[1]; asFixture(`UPDATE public.invoices SET salesman_id='${REP2}' WHERE id='${moved}';`); voidOne(moved);
  const s = look(J, REP).set; const mine = code(tryBack(J, { actor: REP, set: s })); const kept = `${live(J)} live`;
  const DEL = ready({ split: THIRDS }).J; make(DEL, { actor: REP }); const dead = memberIds(DEL)[1]; asFixture(`UPDATE public.invoices SET salesman_id='${REP2}' WHERE id='${dead}';`); del([dead]);
  same('N5', 'A rep sends back only a set whose every invoice not deleted is under their name, a voided one too, as posting asks; an admin can; one that was deleted does not count', 'true, then false NOT_YOURS, INVOICE_SCOPE_DENIED 2 live | admin ok | deleted ok',
    `${own}, then ${s.can_send_back} ${s.send_back_blocked_by}, ${mine} ${kept} | admin ${code(tryBack(J))} | deleted ${code(tryBack(DEL, { actor: REP, set: look(DEL, REP).set }))}`);
  });
  part('A9', () => {
  const J = mkThree(); const numbers = val(`SELECT string_agg(invoice_number,', ' ORDER BY invoice_number) FROM public.invoices WHERE job_id='${J.job}';`); const why = 'grower disputes the bill'; const r = code(tryBack(J, { reason: why }));
  const entry = val(`SELECT description FROM public.activity_feed WHERE event_type='job_invoices_sent_back' AND related_entity_id='${J.job}';`);
  same('A9', 'The activity feed says who sent which invoices back and not why; the job\'s own record and the money log keep the reason', 'ok | who which no reason | on the job, 3 in the log',
    `${r} | ${entry.includes('[UNDO] Admin') ? 'who' : 'NO NAME'} ${entry.endsWith(numbers) ? 'which' : 'NO NUMBERS'} ${entry.includes('dispute') ? 'THE REASON' : 'no reason'} | ${val(`SELECT CASE WHEN bool_and(b.return_reason='${why}') THEN 'on the job' ELSE 'LOST' END FROM public.field_job_billings b WHERE b.job_id='${J.job}';`)}, ${val(`SELECT count(*) FROM public.financial_audit_log a WHERE a.operation_type='invoice_cancelled' AND a.description LIKE '%${why}' AND a.entity_id IN (SELECT i.id FROM public.invoices i WHERE i.job_id='${J.job}');`)} in the log`);
  say(`the feed says: ${entry}`);
  });
  part('R4', () => {
  const J = ready({ split: HALF }).J; const expr = makeExpr(J, preview(J).state, null, 'r4-1'); call(ADMIN, expr, 'r4'); back(J); const again = call(ADMIN, expr, 'r4 again');
  same('R4', 'A retried "Make invoices" after the set was sent back answers that nothing in it is live', 'false NOTHING_LIVE', `${again.can_post} ${again.post_blocked_by}`);
  });

  // -----------------------------------------------------------------------------------------------------------------
  // Mason, 2026-12-25: a tank-stock job's billed lines are locked, and a save says which copy of the invoice it changes.
  // -----------------------------------------------------------------------------------------------------------------
  // The whole of a job's invoices: the header too, whatever saved it.
  const wholeSet = (J) => val(`SELECT md5(string_agg(to_jsonb(i)::text,',' ORDER BY i.id)) FROM public.invoices i WHERE i.job_id='${J.job}';`) + moneyRows(J);
  part('L1', () => {
  const each = [ADMIN, REP].map((uid) => {
    // A product we sell, one the grower brought, and the service.
    const J = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }, { product: mkProduct(), rate: 1, cs: true }], service: mkService({ rate: 500 }) }); season27(J); spray(J, [10]); make(J, { actor: uid });
    const inv = onlyInvoice(J); const was = wholeSet(J); const ours = (l) => Boolean(l.product_id) && !l.is_application_fee; const own = (l) => !l.product_id && !l.is_application_fee; const only = (pick, change) => (l) => (pick(l) ? change(l) : {});
    const changes = {
      'a price on the grower\'s own product': only(own, (l) => ({ unit_price_cents: 700, extended_cents: Math.round(l.quantity * 700) })),
      'a quantity, its printed total applied left as it was': only(ours, (l) => ({ quantity: Number(l.quantity) + 2, extended_cents: Math.round((Number(l.quantity) + 2) * l.unit_price_cents) })),
      'a higher price': only(ours, (l) => ({ unit_price_cents: 1100, extended_cents: Math.round(l.quantity * 1100) })), 'a price below cost': only(ours, (l) => ({ unit_price_cents: 1, extended_cents: Math.round(Number(l.quantity)) })),
      'the service charge': only((l) => l.is_application_fee, (l) => ({ unit_price_cents: 600, extended_cents: Math.round(l.quantity * 600) })), 'a wording': only(ours, () => ({ description: 'Another name' })),
      'a printed detail': only(ours, () => ({ total_applied: 99 })), 'a line note': only(ours, () => ({ notes: 'x' })),
      'a line added': { all: (lines) => [...lines, { description: 'Delivery', quantity: 1, unit_price_cents: 2500, extended_cents: 2500, cost_cents: 0, sort_order: lines.length }] },
      'a line removed': { all: (lines) => lines.slice(1) }, 'two lines swapped': { all: (lines) => [lines[1], lines[0], ...lines.slice(2)] },
    };
    const answers = Object.entries(changes).map(([what, change]) => [what, saveInvoice(uid, inv, { header_notes: 'typed with it' }, change)]).filter(([, a]) => a !== 'FIELD_BILLING_LINES_LOCKED').map((a) => a.join(': '));
    const count = Object.keys(changes).length; const kept = wholeSet(J) === was ? 'nothing saved' : 'SAVED'; const money = moneyRows(J);
    const header = saveInvoice(uid, inv, { invoice_date: '2026-11-21', payment_terms: 'Net 15', purchase_order_ref: 'PO-7', header_notes: 'gate code', footer_notes: 'thanks', ...(uid === ADMIN ? { salesman_id: REP2 } : {}) });
    return `${answers.length ? answers.join(' ; ') : `${count} refused`}, ${kept} | ${header} ${val(`SELECT concat_ws('/',i.invoice_date,i.due_date-i.invoice_date,i.purchase_order_ref,i.header_notes,i.footer_notes,CASE i.salesman_id WHEN '${REP}' THEN 'Rep' WHEN '${REP2}' THEN 'Rep Two' END) FROM public.invoices i WHERE i.id='${inv}';`)}, ${moneyRows(J) === money ? 'nothing moved' : 'MOVED'}, edited ${look(J).set.invoices[0].edited}`;
  });
  same('L1', 'No line of a billed tank-stock job can be changed, added, removed or moved, by an admin or the rep who billed it: a price on the grower\'s own product and a quantity beside its old printed total among them; the header typed with it is not saved either. The date, terms, PO, notes and sales rep alone save, and no cent moves',
    '11 refused, nothing saved | ok 2026-11-21/15/PO-7/gate code/thanks/Rep Two, nothing moved, edited false || 11 refused, nothing saved | ok 2026-11-21/15/PO-7/gate code/thanks/Rep, nothing moved, edited false', each.join(' || '));
  });
  part('L2', () => {
  // Two people with the same invoice open: the office and the rep who billed it.
  const V = ready().J; make(V, { actor: REP }); const inv = onlyInvoice(V); const officeCopy = openInvoiceScreen(inv); const repCopy = openInvoiceScreen(inv);
  const screens = [ADMIN, REP].map((uid) => rpc(uid, `(SELECT to_jsonb(v.invoice_postable_version) FROM public.invoices_postable v WHERE v.id='${inv}')`) === `ok|${JSON.stringify(officeCopy.i.expected_version)}`).join(' ');
  const firstSave = screenSave(ADMIN, officeCopy, { header_notes: 'from the office' }, {}, `two-${nid()}`); const first = code(runSave(ADMIN, firstSave)); const noteNow = () => val(`SELECT header_notes FROM public.invoices WHERE id='${inv}';`);
  const late = runSave(REP, screenSave(REP, repCopy, { header_notes: 'from the rep' })); const kept = noteNow(); const again = saveInvoice(REP, inv, { header_notes: 'from the rep' });
  // The first save's late retry, after the rep's: its own first answer, and it saves nothing over the rep's.
  const retry = runSave(ADMIN, firstSave); const afterRetry = noteNow();
  const none = [undefined, null, ''].map((v) => code(runSave(ADMIN, screenSave(ADMIN, openInvoiceScreen(inv), { expected_version: v, header_notes: 'no version' })))).join(' ');
  same('L2', 'Two people have the same invoice open. The second save is refused in plain words and overwrites nothing; reloaded, it saves. The first save\'s retry gives its first answer. A save that sends no version is refused. Each person\'s screen reads the version the save checks',
    'true true | ok | FIELD_BILLING_INVOICE_CHANGED: This invoice changed since you opened it. Reload and try again. | from the office | ok | ok, from the rep | FIELD_BILLING_INVOICE_CHANGED FIELD_BILLING_INVOICE_CHANGED FIELD_BILLING_INVOICE_CHANGED, from the rep',
    `${screens} | ${first} | ${late.split('|').at(-1).replace(/^error\W*/, '')} | ${kept} | ${again} | ${retry.includes(inv) ? 'ok' : retry}, ${afterRetry} | ${none}, ${noteNow()}`);
  });
  part('L6', () => {
  // Office reads that others save it, whatever copy it has: never "reload", which would not help.
  const J = mkThree(); const [inv, gone] = memberIds(J); const old = openInvoiceScreen(inv); saveInvoice(ADMIN, inv, { header_notes: 'meanwhile' }); del([gone]); const was = wholeSet(J);
  const tries = [saveInvoice(OFFICE, inv, { header_notes: 'from office' }), saveInvoice(OFFICE, inv, { header_notes: 'from office' }, {}, old), saveInvoice(OFFICE, inv, { expected_version: undefined, header_notes: 'from office' }),
    saveInvoice(OFFICE, inv, {}, dearer), saveInvoice(OFFICE, gone, { header_notes: 'from office' })];
  same('L6', 'The office role is told an admin or sales rep saves this invoice: with the saved copy, an old one, none, a changed line, or a deleted invoice; nothing is saved', `${Array(5).fill('OFFICE_FIELD_INVOICE_REFUSED').join(' ')}, nothing saved`, `${tries.join(' ')}, ${wholeSet(J) === was ? 'nothing saved' : 'SAVED'}`);
  });
  part('L3', () => {
  // What can happen to an invoice while someone has it open.
  const between = (happen) => { const J = ready().J; make(J); const inv = onlyInvoice(J); const seen = openInvoiceScreen(inv); const did = happen(J, inv); const was = wholeSet(J); const answer = saveInvoice(ADMIN, inv, { header_notes: 'typed before' }, {}, seen);
    return `${did} ${answer} ${wholeSet(J) === was ? 'same' : 'SAVED'}`; };
  // post_invoice answers with nothing, which reads as an empty text.
  const postOne = (inv) => code(rpc(ADMIN, `to_jsonb(public.post_invoice('${inv}'::uuid,${q(val(`SELECT public._invoice_post_version('${inv}');`))},'post-${nid()}')::text)`));
  const unpostOne = (inv) => code(rpc(ADMIN, `to_jsonb(public.unpost_invoice('${inv}'::uuid,'${ADMIN}'::uuid,'unpost-${nid()}')::text)`));
  const named = (inv) => { const s = nid(); asFixture(`INSERT INTO public.allocation_sets(id,entity_type,entity_id,customer_id,payment_date,version) VALUES ('${s}','payment','${P1}','${P1}','2026-12-01',990); INSERT INTO public.invoice_line_allocations(allocation_set_id,invoice_id,bill_to_customer_id,split_percentage,amount_cents) VALUES ('${s}','${inv}','${P1}',100,1);`); return 'ok'; };
  const out = [between((J, inv) => postOne(inv)), between((J, inv) => `${postOne(inv)} ${unpostOne(inv)}`), between((J) => (back(J), 'ok')), between((J, inv) => `${postOne(inv)} ${code(pay(inv, 2500, P1))}`), between((J, inv) => named(inv))];
  same('L3', 'An invoice posted, posted and unposted, sent back, paid, or named by a payment while someone has it open: their save is refused and changes nothing', 'ok FIELD_BILLING_INVOICE_CHANGED same | ok ok FIELD_BILLING_INVOICE_CHANGED same | ok FIELD_BILLING_INVOICE_CHANGED same | ok ok FIELD_BILLING_INVOICE_CHANGED same | ok FIELD_BILLING_INVOICE_CHANGED same', out.join(' | '));
  });
  part('L5', () => {
  // The other ways to a line: the tables themselves, the other invoice editor, the old way back, and the sale discount.
  const J = ready({ split: HALF }).J; make(J); const [inv] = memberIds(J); const was = wholeSet(J); const as = (uid, statement) => (/permission denied/.test(attempt(uid, `SET LOCAL ROLE authenticated; ${statement} RESET ROLE; v:='wrote';`)) ? 'denied' : 'WROTE');
  const tables = [ADMIN, REP].map((uid) => [`UPDATE public.invoice_items SET unit_price_cents=1 WHERE invoice_id='${inv}';`, `INSERT INTO public.invoice_items(invoice_id,description,quantity,unit_price_cents,extended_cents) VALUES ('${inv}','x',1,1,1);`,
    `DELETE FROM public.invoice_items WHERE invoice_id='${inv}';`, `UPDATE public.invoices SET total_amount_cents=1 WHERE id='${inv}';`].map((s) => as(uid, s)).join(' ')).join(' ');
  const editor = [ADMIN, REP].map((uid) => code(rpc(uid, `public.save_field_app_invoice('${inv}'::uuid,'{}'::jsonb,'[]'::jsonb,'[]'::jsonb,'${uid}'::uuid,NULL,'editor-${nid()}')`))).join(' ');
  const wayBack = code(rpc(ADMIN, `public.transfer_invoice_to_job('${inv}'::uuid,'${ADMIN}'::uuid,'old-${nid()}')`)); const discount = `${code(rpc(ADMIN, `public.set_invoice_standing_discount('${inv}'::uuid,5,'disc-${nid()}')`))} ${code(rpc(ADMIN, `public.set_invoice_early_pay_discount('${inv}'::uuid,5,'2026-12-31'::date,'early-${nid()}')`))}`;
  // The order, delivery, return and Split Billing routes go by these links, which no tank-stock job's invoice has.
  const links = val("SELECT count(*) FROM public.invoices i JOIN public.jobs j ON j.id=i.job_id WHERE j.stock_path='batch' AND (i.order_id IS NOT NULL OR i.delivery_id IS NOT NULL OR i.field_app_billing_set_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.invoice_items l WHERE l.invoice_id=i.id AND (l.order_item_id IS NOT NULL OR l.billing_line_id IS NOT NULL)));");
  same('L5', 'No other way in: an admin and a rep cannot write the line or invoice tables themselves; the field application editor, the old way back and the two sale discounts refuse; no such invoice is linked to an order, a delivery or a Split Billing set', `${Array(8).fill('denied').join(' ')} | FIELD_APP_WRONG_EDITOR FIELD_APP_WRONG_EDITOR FIELD_JOB_USE_SEND_BACK INVOICE_NOT_DRAFT EARLY_PAY_INVOICE_NOT_OPEN | 0 | nothing moved`, `${tables} | ${editor} ${wayBack} ${discount} | ${links} | ${wholeSet(J) === was ? 'nothing moved' : 'MOVED'}`);
  });
  part('L8', () => {
  // The two header saves on a tank-stock job's invoice (Mason, 2026-12-25): refused for everyone, unposted or posted, alone or beside another invoice.
  const J = ready({ split: HALF }).J; make(J, { actor: REP }); const ids = memberIds(J); const was = wholeSet(J); const answers = (uid, list) => sideSaves(uid, list).map((r) => r.replace(/^\w+\|/, ''));
  const who = [ADMIN, REP, REP2, OFFICE].map((uid) => answers(uid, ids).map((a) => a.replace(/:.*own page.*/, '')).join(' + '));
  const plain = nid(); asFixture(`INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,season,total_amount_cents,created_by) VALUES ('${plain}','PG-${plain.slice(-6)}','${P1}','field_application','draft','2026-11-20',2027,0,'${REP2}');`);
  const plainRow = () => val(`SELECT to_jsonb(i)::text FROM public.invoices i WHERE i.id='${plain}';`); const plainWas = plainRow();
  const none = [[ids[0]], [plain, ids[0]]].map((list) => (JSON.stringify(answers(REP2, list)) === JSON.stringify(answers(REP2, list.map((i) => (i === ids[0] ? nid() : i)))) ? 'as for no invoice' : 'TELLS MORE'));
  const mixed = answers(ADMIN, [plain, ids[0]]).map((a) => a.split(':')[0]).join(' '); const kept = `${wholeSet(J) === was ? 'job set kept' : 'CHANGED'}, ${plainRow() === plainWas ? 'the other kept' : 'CHANGED'}`;
  post(J); const posted = wholeSet(J); const onPosted = answers(REP, ids).map((a) => a.split(':')[0]).join(' '); const alone = sideSaves(REP2, [plain]).map(code).join(' ');
  const said8 = answers(REP, ids)[0].replace(/^FIELD_BILLING_OWN_PAGE: /, '');
  same('L8', "The field application invoice screen's two header saves refuse a tank-stock job's invoice for an admin, the rep who billed it, another rep and the office; nothing in the same save is written; another rep is told what an unknown invoice is told; any other field invoice still saves",
    'FIELD_BILLING_OWN_PAGE + FIELD_BILLING_OWN_PAGE | FIELD_BILLING_OWN_PAGE + FIELD_BILLING_OWN_PAGE | Invoice billing update affected 0 of 2 invoice(s) — some are not editable field-application invoices + Applied info update affected 0 of 2 invoice(s) — some are not editable field-application invoices | Not authorized: admin or sales role required to save invoice billing details + Not authorized: admin or sales role required to save applied info | as for no invoice, as for no invoice | FIELD_BILLING_OWN_PAGE FIELD_BILLING_OWN_PAGE, job set kept, the other kept | posted FIELD_BILLING_OWN_PAGE FIELD_BILLING_OWN_PAGE kept | ok ok | This invoice bills a field job, so it is changed on its own page. Nothing was saved. Open it from the job to change its notes, terms or PO number. Its spray details come from the job.', `${who.join(' | ')} | ${none.join(', ')} | ${mixed}, ${kept} | posted ${onPosted} ${wholeSet(J) === posted ? 'kept' : 'CHANGED'} | ${alone} | ${said8}`);
  });
  part('V5', () => {
  // A posted set of three with one voided. What an admin can and cannot do from there, step by step.
  const J = mkThree(); post(J); const ids = memberIds(J); voidOne(ids[1]); const paidOne = code(pay(ids[2], 100, val(`SELECT customer_id FROM public.invoices WHERE id='${ids[2]}';`)));
  const stuck = `${code(unpost(J)) === 'ok' ? 'UNPOSTED' : 'set refused'} ${code(rpc(ADMIN, `to_jsonb(public.unpost_invoice('${ids[0]}'::uuid,'${ADMIN}'::uuid,'unpost-${nid()}')::text)`))}`;
  const s = look(J).set; const told = tryBack(J).split('|').at(-1).replace(/^error\W*/, ''); const first = `${voidOne(ids[0])} ${statusOf(J)}`; const held = voidOne(ids[2]) === 'ok' ? 'VOIDED WITH A PAYMENT ON IT' : 'void waits for the payment';
  const payment = val(`SELECT allocation_set_id FROM public.invoice_line_allocations WHERE invoice_id='${ids[2]}' LIMIT 1;`); const freed = code(rpc(ADMIN, `public.void_payment('${payment}'::uuid,'wrong bill','${ADMIN}'::uuid,'voidpay-${nid()}')`));
  const rest = `${voidOne(ids[2])} ${statusOf(J)}`; const again = `${code(tryMake(J))} ${live(J)} live`;
  same('V5', 'One invoice of a posted set voided: the others cannot be unposted, as a set or one by one, and the job says what to do instead: void the others too, after taking a payment off. The job then returns and bills again',
    'ok set refused GROUP_UNPOST_REQUIRED | false POSTED_MEMBER_VOIDED | FIELD_BILLING_POSTED: One invoice in this set was voided, so the others cannot be unposted. An admin voids the others too, after taking any payment off them and reopening the month if it is closed. The job can then be billed again. One that a returned check was on cannot be voided: the set then stays as it is. | ok invoiced linked void waits for the payment, ok ok completed | ok 3 live', `${paidOne} ${stuck} | ${s.can_send_back} ${s.send_back_blocked_by} | ${told} | ${first} ${held}, ${freed} ${rest} | ${again}`);
  });
  part('F5', () => {
  // R7 over every mix: each payer buys 5% of the product, the application, both or neither of each field, and three have a share too small to print.
  const acresOf = [10, 20]; const tiny = 0.0001; const grow = Array.from({ length: 18 }, () => nid()); asFixture(`INSERT INTO public.customers(id,farm_name,is_active,assigned_tier) VALUES ${grow.map((c, i) => `('${c}','[FB] F${i} Grower',true,1)`).join(',')};`);
  const mixes = (n) => [...Array.from({ length: 4 ** n - 1 }, (_, i) => acresOf.map((__, f) => [((i + 1) >> (2 * f)) & 1 ? 5 : 0, ((i + 1) >> (2 * f + 1)) & 1 ? 5 : 0])),
    [[tiny, 0], [0, 0]], [[0, tiny], [0, 0]], [[tiny, tiny], [n > 1 ? 5 : 0, 0]]];
  const run = (n, bills, byTank) => {
    const mix = [[[0, 0], [0, 0]], ...mixes(n)]; const payers = [P1, ...grow.slice(0, mix.length - 1)];
    acresOf.slice(0, n).forEach((_, f) => [0, 1].forEach((k) => { mix[0][f][k] = Number((100 - mix.slice(1).reduce((sum, m) => sum + m[f][k], 0)).toFixed(6)); }));
    const recipe = (byTank ? acresOf.slice(0, n) : [0]).map(() => ({ product: mkProduct({ price: 1000 }), rate: 1, price: 100000 }));
    const J = mkJob({ fields: acresOf.slice(0, n).map((acres, f) => ({ acres, split: at(Object.fromEntries(payers.map((c, i) => [c, mix[i][f]]).filter(([, m]) => m[0] || m[1]))) })), recipe, service: mkService({ rate: 100000, bills }) });
    if (byTank) { tankEach(J, acresOf.slice(0, n), acresOf.slice(0, n).map((a, f) => [[recipe[f].product, a * 1.2]])); recipe.forEach((r) => decide(J, r.product, 'actual')); } else spray(J, acresOf.slice(0, n));
    const p = preview(J); const shown = p.payers.map((y) => [y.customer_id, y.fields.map((f) => `${f.field_name.split(' ')[2]} ${Number(f.acres)}`).join('+')]); make(J);
    const onInvoice = Object.fromEntries(val(`SELECT string_agg(customer_id||'='||(SELECT string_agg(split_part(f,' ',3),'+' ORDER BY f) FROM unnest(field_names) f)||' '||trim_scale(total_acres),',') FROM public.invoices WHERE job_id='${J.job}';`).split(',').map((r) => r.split('=')));
    // Worked out here from the percentages alone.
    const wrong = payers.filter((c, i) => { const own = acresOf.slice(0, n).map((a, f) => { const [product, application] = mix[i][f]; const pct = bills && application ? application : product; return pct ? ['AB'[f], Math.max(Math.round(a * pct * 100) / 10000, 0.0001)] : null; }).filter(Boolean);
      const total = Math.round(own.reduce((sum, [, a]) => sum + a, 0) * 100) / 100; const got = [shown.find(([id]) => id === c)?.[1] ?? '', onInvoice[c] ?? '']; const want = [own.map(([f, a]) => `${f} ${a}`).join('+'), own.length ? `${own.map(([f]) => f).join('+')} ${total}` : ''];
      if (got.join() !== want.join()) say(`F5 ${n} field(s), ${bills ? 'billed' : 'free'} service, by ${byTank ? 'tank' : 'acres'}, payer ${i} ${JSON.stringify(mix[i])}: got ${got.join(' / ')}, want ${want.join(' / ')}`); return got.join() !== want.join(); });
    return `${payers.length} payers ${wrong.length} wrong, ${usageOf(J)}`; };
  const all = [1, 2].map((n) => [[true, false], [true, true], [false, false], [false, true]].map(([bills, byTank]) => run(n, bills, byTank)).join('; '));
  same('F5', 'Every mix of buys the product, pays the application, both or neither, on one field and on two, and a share too small to print: the field is on that payer\'s preview and invoice exactly when they are billed something worked out from it, with their application acres there, else their product acres, never less than 0.0001; service billed or not, shared by acres or by tank',
    [Array(4).fill('7 payers 0 wrong, no note').join('; '), Array(4).fill('19 payers 0 wrong, no note').join('; ')].join(' | '), all.join(' | '));
  });
  // 12 gallons where 10 were planned, so the office picks the amount.
  const sprayed = (opts) => { const j = oneProduct(opts); spray(j.J, [10], { inputs: [{ product: j.product, amount: 12, line: j.J.lines[0] }] }); return j; };
  part('G10', () => {
  // The product's stock unit changes after the bill: gallons to quarts, which convert, so a wrong amount would look right.
  const ours = mkProduct(); const theirs = mkProduct(); const J = mkJob({ fields: [{ acres: 10, split: HALF }], recipe: [{ product: ours, rate: 1, price: 1000 }, { product: theirs, rate: 1, cs: true }], service: mkService({ rate: 500 }) }); spray(J, [10]); make(J); const none = usageOf(J);
  const N = sprayed({ split: HALF }); decide(N.J, N.product, 'typed', 11); make(N.J); const unit = (p, u) => asFixture(`UPDATE public.products SET inventory_unit='${u}' WHERE id='${p}';`);
  [ours, theirs, N.product].forEach((p) => unit(p, 'Qt')); const moved = [J, N.J].map((x) => `${usageOf(x)}, ${look(x).set.usage.payers.length} payers`); [ours, theirs, N.product].forEach((p) => unit(p, 'Gal'));
  same('G10', 'A product whose stock unit is no longer the one it was billed in, ours or the grower\'s own, is named as one that cannot be compared and shows no dollars; put back, the note is gone', 'no note | unknown unit,unit, 0 payers | unknown unit, 0 payers | no note no note', `${none} | ${moved.join(' | ')} | ${usageOf(J)} ${usageOf(N.J)}`);
  });
  part('Q6', () => {
  // An invoice line holds 8 digits before the point.
  const penny = () => sprayed({ price: 1, cost: 0.01 }); const waits = (j) => { const p = preview(j.J); return `${p.ready} ${p.reasons.map((r) => `${r.code} ${r.product_id === j.product ? 'named' : 'NOT NAMED'}`).join()} ${code(tryMake(j.J))}`; };
  const over = penny(); decide(over.J, over.product, 'typed', 100000000); const most = penny(); decide(most.J, most.product, 'typed', 99999999.9999); const billed = `${code(tryMake(most.J))} ${val(`SELECT quantity FROM public.invoice_items WHERE invoice_id='${onlyInvoice(most.J)}' AND product_id IS NOT NULL;`)}`;
  // 60,000 tons is a quantity it holds; its 120,000,000 pounds is not.
  const tons = penny(); asFixture(`UPDATE public.products SET inventory_unit='Ton',product_form='dry' WHERE id='${tons.product}'; UPDATE public.field_job_price_snapshots SET price_unit='Ton' WHERE job_id='${tons.J.job}'; UPDATE public.field_load_inputs SET stock_unit='Ton' WHERE product_id='${tons.product}'; UPDATE public.job_chemicals SET unit='Ton',rate_unit='Ton' WHERE job_id='${tons.J.job}';`);
  decide(tons.J, tons.product, 'typed', 60000);
  // 49,999.9999499975 tons is billed as 50,000.0000, whose 100,000,000 pounds is one too many.
  const edge = oneProduct({ price: 1, cost: 0.01 }); spray(edge.J, [10]); asFixture(`UPDATE public.products SET inventory_unit='Ton',product_form='dry' WHERE id='${edge.product}'; UPDATE public.field_job_price_snapshots SET price_unit='Ton' WHERE job_id='${edge.J.job}'; UPDATE public.field_load_inputs SET stock_unit='Ton',stock_amount=49999.99995 WHERE product_id='${edge.product}'; UPDATE public.job_chemicals SET unit='Ton',rate_unit='Ton',rate_per_acre=4999.99999499975 WHERE job_id='${edge.J.job}';`);
  // A quarter acre at 200,000,000 gallons an acre: the quantity fits, the printed rate does not. A service prints no rate, so one at $1,000,000.00 an acre bills.
  const steep = oneProduct({ acres: 0.25, price: 1, cost: 0.01 }); asFixture(`UPDATE public.job_chemicals SET rate_per_acre=200000000 WHERE job_id='${steep.J.job}';`); steep.J.recipe[0].rate = 200000000; spray(steep.J, [0.25]);
  const dear = ready({ service: mkService({ rate: 100000000 }) }); const dearSeen = preview(dear.J); const service = `${dearSeen.ready} ${dearSeen.reasons.map((r) => r.code).join()} ${code(tryMake(dear.J))}`;
  same('Q6', 'A quantity, printed pounds or printed rate an invoice line cannot hold is refused on the preview by the product\'s name, not while billing, on the quantity as it would be billed; the largest quantity it can hold bills', 'false AMOUNT_NOT_SETTLED named FIELD_BILLING_NOT_READY | ok 99999999.9999 | false AMOUNT_NOT_SETTLED named FIELD_BILLING_NOT_READY | false AMOUNT_NOT_SETTLED named FIELD_BILLING_NOT_READY | false AMOUNT_NOT_SETTLED named FIELD_BILLING_NOT_READY | true  ok', `${waits(over)} | ${billed} | ${waits(tons)} | ${waits(edge)} | ${waits(steep)} | ${service}`);
  });
  part('P9', () => {
  // A thousandth of a gallon at $1.00 comes to no cents, so nobody is billed for it. Its price is below cost and nobody has saved it. At a
  // cost of $2.00 a gallon its cost comes to no cents either; at $20.00 it is two cents, which is asked about like any other cost.
  const out = [[ADMIN, 2], [REP, 2], [ADMIN, 20], [REP, 20]].map(([uid, cost]) => { const p = mkProduct({ cost }); const J = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: p, rate: 0.0001, price: 100 }], service: mkService({ rate: 700 }) }); spray(J, [10]); const seen = preview(J, uid); const l = seen.lines.find((e) => e.product_id === p);
    const first = code(tryMake(J, { actor: uid })); if (cost === 20 && uid === REP) savePrices(J); const then = cost === 20 ? ` then ${code(tryMake(J, { actor: uid, reason: 'a trace' }))}` : '';
    return `${l.amount_cents} ${l.below_cost} ${first}${then} ${val(`SELECT count(*) FROM public.invoice_items WHERE invoice_id='${onlyInvoice(J)}';`)} line`; });
  same('P9', 'A product whose price and cost both come to no cents is on nobody\'s bill: an admin is asked for no reason and a rep to save no price. When its cost is a cent or more, both are asked as for any other line',
    '0 false ok 1 line | 0 false ok 1 line | 0 null FIELD_BILLING_BELOW_COST then ok 1 line | 0 null FIELD_BILLING_PRICE_NOT_SAVED then ok 1 line', out.join(' | '));
  });
  part('G11', () => {
  // P2's share of the product comes to no cents, before and after a tank is corrected; then to a cent.
  const run = (pct) => { const p = mkProduct(); const J = mkJob({ fields: [{ acres: 10, split: at({ [P1]: 100 - pct, [P2]: pct }) }], recipe: [{ product: p, rate: 1, price: 1000 }] }); const [load] = tankEach(J, [10], [[[p, 12]]]); decide(J, p, 'actual'); make(J); const billed = live(J);
    const fix = startFix(J); readAgain(J, load, [[p, 30]]); const u = look(J).set.usage; readAgain(J, load, [[p, 12]]); finishFix(J, fix); return `${billed} live, ${u.payers.map((y) => `${y.name.slice(5, 7)} ${y.billed_cents}->${y.now_cents}`).join()}, ${usageOf(J)}`; };
  // P2 brings their own product and pays for nothing, so P2 has no invoice; then its rate doubles. P1 pays the application.
  const O = mkJob({ fields: [{ acres: 10, split: at({ [P1]: [0, 100], [P2]: [100, 0] }) }], recipe: [{ product: mkProduct(), rate: 1, cs: true }], service: mkService({ rate: 700 }) }); spray(O, [10]); make(O); const own = `${live(O)} live, ${usageOf(O)}`;
  asFixture(`UPDATE public.job_chemicals SET rate_per_acre=2 WHERE job_id='${O.job}';`); const doubled = usageOf(O);
  same('G11', '"Usage changed" names a payer who has an invoice in the set or would get one now; one who owes nothing before and after is not a change', '1 live, P1 12000->30000, no note | 1 live, P1 12000->29999,P2 0->1, no note | 1 live, no note, then no note', `${[0.001, 0.0034].map(run).join(' | ')} | ${own}, then ${doubled}`);
  // Billed at 12 tons, then read as 60,000: a quantity a line holds, and pounds it does not.
  const t = oneProduct({ split: HALF, price: 1, cost: 0.01 }); spray(t.J, [10], { inputs: [{ product: t.product, amount: 12, line: t.J.lines[0] }] });
  asFixture(`UPDATE public.products SET inventory_unit='Ton',product_form='dry' WHERE id='${t.product}'; UPDATE public.field_job_price_snapshots SET price_unit='Ton' WHERE job_id='${t.J.job}'; UPDATE public.field_load_inputs SET stock_unit='Ton' WHERE product_id='${t.product}'; UPDATE public.job_chemicals SET unit='Ton',rate_unit='Ton' WHERE job_id='${t.J.job}';`);
  decide(t.J, t.product, 'actual'); make(t.J); const was = usageOf(t.J); asFixture(`UPDATE public.field_load_inputs SET stock_amount=60000 WHERE product_id='${t.product}';`); const u = look(t.J).set.usage;
  same('G12', 'An amount whose printed pounds an invoice line cannot hold is named in "Usage changed" as too large, as the preview and billing find it, and shows no dollars', 'no note | true too_large, 0 payers', `${was} | ${u.changed} ${u.unknown.map((e) => e.why)}, ${u.payers.length} payers`);
  });
  part('G13', () => {
  // P2 brings their own product and owes nothing, so gets no invoice. A split corrected since makes P2 pay for the application too.
  const J = mkJob({ fields: [{ acres: 10, split: at({ [P1]: [0, 100], [P2]: [100, 0] }) }], recipe: [{ product: mkProduct(), rate: 1, cs: true }], service: mkService({ rate: 700 }) }); spray(J, [10]); make(J); const was = `${live(J)} live, ${usageOf(J)}`; backDate(J, 0, { [P2]: 100 });
  const p2 = look(J).set.usage.payers.find((y) => y.customer_id === P2); same('G13', 'What a payer was billed is only what was on an invoice: one who had none and now would get one shows every line and acre of it as new', '1 live, no note | P1 -7000 (10->0 1 field), P2 7000 (0->10 0->10 1 field) | product 0->10 application 0->10',
    `${was} | ${usageOf(J)} | ${(p2?.fields ?? []).map((f) => `product ${f.product_acres_billed}->${f.product_acres_now} application ${f.application_acres_billed}->${f.application_acres_now}`).join()}`);
  });
  part('G14', () => {
  // G13 the other way: P2 paid for the application and brought their own product; a split corrected since makes P1 pay. P2 would get no invoice now.
  const J = mkJob({ fields: [{ acres: 10, split: at({ [P2]: 100 }) }], recipe: [{ product: mkProduct(), rate: 1, cs: true }], service: mkService({ rate: 700 }) }); spray(J, [10]); make(J); const was = `${live(J)} live, ${usageOf(J)}`; backDate(J, 0, { [P1]: [0, 100], [P2]: [100, 0] });
  const p2 = look(J).set.usage.payers.find((y) => y.customer_id === P2); same('G14', 'What a payer would be billed now is only what would be on an invoice: one who would get none shows every line and acre of theirs as gone', '1 live, no note | P1 7000 (0->10 1 field), P2 -7000 (10->0 10->0 1 field) | product 10->0 application 10->0',
    `${was} | ${usageOf(J)} | ${(p2?.fields ?? []).map((f) => `product ${f.product_acres_billed}->${f.product_acres_now} application ${f.application_acres_billed}->${f.application_acres_now}`).join()}`);
  });
  part('G15', () => {
  // G14 with a second field, all P1's, sprayed from its own tank. P2 would get no invoice now, but one product cannot be compared: an amount nobody
  // has picked, found in one of the two tanks; or one billed at a typed amount from P1's tank that is now in no tank, though the recipe names it.
  const doubt = (how, share = 100, first = P2) => { const own = mkProduct(); const other = mkProduct(); const typed = how === 'typed';
    const J = mkJob({ fields: [{ acres: 10, split: at({ [first]: 100 }) }, { acres: 10, split: at(ALICE) }], recipe: [{ product: own, rate: 1, cs: true }, ...(typed ? [{ product: other, rate: 1, price: 1000 }] : [])], service: mkService({ rate: 700 }) });
    const loads = tankEach(J, [10, 10], [[[own, 10]], [[own, 10], ...(typed ? [[other, 12]] : [])]]); if (typed) decide(J, other, 'typed', 10); make(J); backDate(J, 0, share ? { [P1]: [0, 100], [P2]: [100, 0] } : { [P1]: 100 });
    startFix(J); if (typed) readAgain(J, loads[1], [[own, 10]]); else readAgain(J, loads[how === 'in P2 tank' ? 0 : 1], [[own, 10], [other, 5]]); const u = look(J).set.usage; const p2 = u.payers.find((y) => y.customer_id === P2);
    return `${u.unknown.map((e) => (e.product_id === other ? e.why : 'OTHER')).join()} ${p2 ? p2.fields.map((f) => `product ${f.product_acres_billed}->${f.product_acres_now} application ${f.application_acres_billed}->${f.application_acres_now}`).join() : 'P2 not in it'}`.trim(); };
  same('G15', 'While a product cannot be compared, for whatever reason, every billed payer who still buys product on the job stays in the comparison: found in a payer\'s own tank or another\'s, or billed at a typed amount shared differently now. One who buys none any more shows theirs as gone. One who had no invoice is not listed for that product alone: the product is named, and nothing they owe is known yet',
    'amount product 10->10 application 10->0 | amount product 10->10 application 10->0 | shared_differently product 10->10 application 10->0 | amount product 10->0 application 10->0 | amount P2 not in it', `${doubt('in P2 tank')} | ${doubt('in P1 tank')} | ${doubt('typed')} | ${doubt('in P1 tank', 0)} | ${doubt('in P1 tank', 100, P1)}`);
  });
  part('S46', () => {
  // 100 acres at a cent an acre: P2's half acre comes to no cent, so P1 pays all 100 cents, for P1's own 99.5 acres.
  const J = mkJob({ fields: [{ acres: 99.5, split: at({ [P1]: 100 }) }, { acres: 0.5, split: at({ [P1]: [100, 0], [P2]: [0, 100] }) }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }], service: mkService({ rate: 1 }) }); spray(J, [99.5, 0.5]);
  const seen = preview(J).payers.find((y) => y.customer_id === P1).lines.find((l) => l.kind === 'service'); make(J, { reason: 'introductory rate' });
  same('S46', 'A service line carries the payer\'s own application acres, on the preview and the invoice, whoever takes the cents left by rounding; it carries no rate, which would print as an amount applied to each acre', 'preview 99.5 for 100 | invoice 99.5 for 100, acres 99.5, rate none none',
    `preview ${Number(seen.quantity)} for ${seen.amount_cents} | invoice ${val(`SELECT trim_scale(l.quantity)||' for '||l.extended_cents||', acres '||trim_scale(l.acres)||', rate '||COALESCE(l.rate_per_acre::text,'none')||' '||COALESCE(l.rate_unit,'none') FROM public.invoice_items l JOIN public.invoices i ON i.id=l.invoice_id WHERE i.job_id='${J.job}' AND i.customer_id='${P1}' AND l.is_application_fee;`)}`);
  });
  part('S45', () => {
  // P1 buys the product on both fields and pays the application on the 10 acres only.
  const J = mkJob({ fields: [{ acres: 10, split: at({ [P1]: 100 }) }, { acres: 20, split: at({ [P1]: [100, 0], [P2]: [0, 100] }) }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }], service: mkService({ rate: 700 }) }); spray(J, [10, 20]); make(J);
  same('S45', 'A service line carries the acres it charges, a product line the payer\'s acres on the invoice', 'P1 30: product 30, service 10 of 10 | P2 20: service 20 of 20',
    val(`SELECT string_agg(t,' | ' ORDER BY n) FROM (SELECT CASE WHEN i.customer_id='${P1}' THEN 1 ELSE 2 END AS n, CASE WHEN i.customer_id='${P1}' THEN 'P1 ' ELSE 'P2 ' END||trim_scale(i.total_acres)||': '||string_agg(CASE WHEN l.is_application_fee THEN 'service '||trim_scale(l.acres)||' of '||trim_scale(l.quantity) ELSE 'product '||trim_scale(l.acres) END,', ' ORDER BY l.is_application_fee) AS t
      FROM public.invoices i JOIN public.invoice_items l ON l.invoice_id=i.id WHERE i.job_id='${J.job}' GROUP BY i.id) x;`));
  });
  part('V6', () => {
  // A posted set of three, one voided, one paid by a check that is then returned, and the month closed.
  const J = mkThree(); post(J); const ids = memberIds(J); const payer = val(`SELECT customer_id FROM public.invoices WHERE id='${ids[2]}';`); asFixture(`UPDATE public.commissions SET status='paid', paid_date='2026-12-01' WHERE invoice_id='${ids[1]}';`); voidOne(ids[1]); pay(ids[2], 100, payer);
  const payment = val(`SELECT allocation_set_id FROM public.invoice_line_allocations WHERE invoice_id='${ids[2]}' LIMIT 1;`); const returned = code(rpc(ADMIN, `public.record_returned_check('${payment}'::uuid,(now() AT TIME ZONE 'America/Chicago')::date,'bounced','${ADMIN}'::uuid,'ret-${nid()}')`));
  const period = nid(); const day = val(`SELECT invoice_date::text FROM public.invoices WHERE id='${ids[0]}';`); asFixture(`INSERT INTO public.accounting_periods(id,period_start,period_end,status) SELECT '${period}',date_trunc('month','${day}'::date)::date,(date_trunc('month','${day}'::date)+interval '1 month - 1 day')::date,'closed';`);
  const closed = voidOne(ids[0]); asFixture(`DELETE FROM public.accounting_periods WHERE id='${period}';`); const open = voidOne(ids[0]); const stays = voidOne(ids[2]);
  const told = tryBack(J).split('|').at(-1).split('stays as it is.')[1] ?? 'NOT TOLD';
  same('V6', 'What that message says holds: in a closed month a void is refused and in an open one it is taken; an invoice a returned check was on cannot be voided and the job stays invoiced. With commissions paid out, the message adds that they stay paid', 'ok | refused ok | INVOICE_HAS_RETURNED_PAYMENT invoiced linked |  Commissions already paid out stay paid, and the next bill writes new ones in full.',
    `${returned} | ${closed === 'ok' ? 'VOIDED IN A CLOSED MONTH' : 'refused'} ${open} | ${stays} ${statusOf(J)} | ${told}`);
  });
  part('M4', () => {
  // A check that was returned leaves its rows as history. Today's unpost still counts them, so the set is made unposted here by hand.
  const state = (J) => { const s = look(J).set; return `${s.send_back_blocked_by}`; };
  const J = ready({ split: HALF }).J; make(J); post(J); const [inv] = memberIds(J); const paid = code(pay(inv, 2500, P1)); const payment = val(`SELECT allocation_set_id FROM public.invoice_line_allocations WHERE invoice_id='${inv}' LIMIT 1;`);
  const byHand = () => asFixture(`UPDATE public.invoices SET status='unposted',posted_at=NULL,posted_by=NULL WHERE job_id='${J.job}' AND status<>'unposted';`);
  const returned = code(rpc(ADMIN, `public.record_returned_check('${payment}'::uuid,(now() AT TIME ZONE 'America/Chicago')::date,'bounced','${ADMIN}'::uuid,'ret-${nid()}')`)); const today = code(unpost(J)) === 'ok' ? 'UNPOSTED' : 'unpost refuses'; byHand(); const cash = `${state(J)} ${code(tryBack(J))}`;
  // Prepay: 500 applied, then all of it taken back.
  const K = ready({ split: HALF }).J; make(K); const [kinv] = memberIds(K); const credit = nid(); const applied = nid(); const takeBack = () => { const r = nid(); asFixture(`INSERT INTO public.money_reversals(id,kind,customer_id,entry_date,amount_cents,reason,prepay_credit_id,occurred_on,performed_by) VALUES ('${r}','returned_check','${P1}','2026-12-20',500,'bounced','${credit}','2026-12-20','${ADMIN}'); INSERT INTO public.money_reversal_lines(reversal_id,line_kind,prepay_credit_id,invoice_id,prepay_application_id,amount_cents) VALUES ('${r}','prepay_application','${credit}','${kinv}','${applied}',500);`); };
  asFixture(`INSERT INTO public.prepay_credits(id,customer_id,season,original_amount_cents,balance_cents,created_by) VALUES ('${credit}','${P1}',2027,500,0,'${ADMIN}'); INSERT INTO public.prepay_applications(id,prepay_credit_id,invoice_id,applied_amount_cents,applied_by) VALUES ('${applied}','${credit}','${kinv}',500,'${ADMIN}');`);
  const steps = [state(K)]; takeBack(); steps.push(state(K), code(tryBack(K)));
  same('M4', 'Send back looks at the money still on an invoice, not at the history of a check that was returned, for a payment and for prepay; money still on it refuses', 'ok ok unpost refuses null ok | HAS_MONEY null ok', `${paid} ${returned} ${today} ${cash} | ${steps.join(' ')}`);
  });
  part('L9', () => {
  // The payer lines of a tank-stock job's invoice are written only by the app's own functions: by each person, in every state.
  const J = ready({ split: HALF }).J; make(J, { actor: REP }); const [inv] = memberIds(J); const plain = nid(); const plainShare = nid();
  asFixture(`INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,season,total_amount_cents,created_by) VALUES ('${plain}','PS-${plain.slice(-6)}','${P1}','field_application','draft','2026-11-20',2027,100,'${REP}');
    INSERT INTO public.invoice_shares(id,invoice_id,customer_id,customer_name,split_percentage,amount_cents,is_primary,sort_order) VALUES ('${plainShare}','${plain}','${P1}','[FB] P1 Grower',100,100,true,1);`);
  const share = val(`SELECT id FROM public.invoice_shares WHERE invoice_id='${inv}' LIMIT 1;`);
  const direct = (uid, statement, role = 'authenticated') => { const r = attempt(uid, `SET LOCAL ROLE ${role}; ${statement} v:=CASE WHEN FOUND THEN 'wrote' ELSE 'no row' END; RESET ROLE;`); return /security policy|permission denied/.test(r) ? 'denied' : r.startsWith('ok|') ? r.slice(3) : code(r); };
  const add = (i) => `INSERT INTO public.invoice_shares(invoice_id,customer_id,customer_name,split_percentage,amount_cents,is_primary,sort_order) VALUES ('${i}','${P2}','[FB] P2 Grower',40,1,false,9);`;
  const five = (i, s, other) => [add(i), `UPDATE public.invoice_shares SET amount_cents=1 WHERE id='${s}';`, `DELETE FROM public.invoice_shares WHERE id='${s}';`, `UPDATE public.invoice_shares SET invoice_id='${other}' WHERE id='${s}';`];
  const people = [[ADMIN], [REP], [REP2], [OFFICE], [ADMIN, 'service_role']]; const all = (list) => people.map(([uid, role]) => list.map((s) => direct(uid, s, role)).join(' ')).join(' + ');
  const states = ['draft', 'unposted', 'posted', 'overdue', 'paid', 'voided', 'cancelled']; const setTo = (i, s) => asFixture(`UPDATE public.invoices SET status='${s}',posted_at=${['draft', 'unposted', 'cancelled'].includes(s) ? 'NULL' : 'now()'} WHERE id='${i}';`);
  const tankRows = [...new Set(states.map((s) => { setTo(inv, s); return all([...five(inv, share, plain), `UPDATE public.invoice_shares SET invoice_id='${inv}' WHERE id='${plainShare}';`]); }))]; setTo(inv, 'unposted');
  const loose = nid(); asFixture(`INSERT INTO public.invoices(id,invoice_number,customer_id,invoice_type,status,invoice_date,season,total_amount_cents,created_by) VALUES ('${loose}','PT-${loose.slice(-6)}','${P1}','field_application','draft','2026-11-20',2027,100,'${REP}');`);
  const ordinary = () => states.map((s) => { setTo(plain, s); return all(five(plain, plainShare, loose)); }).join(' / '); const withRule = ordinary(); const has = val("SELECT count(*) FROM pg_trigger WHERE tgname='a0_field_job_invoice_payer_lines';") === '1';
  if (has) asFixture('ALTER TABLE public.invoice_shares DISABLE TRIGGER a0_field_job_invoice_payer_lines;'); const without = ordinary(); if (has) asFixture('ALTER TABLE public.invoice_shares ENABLE TRIGGER a0_field_job_invoice_payer_lines;'); setTo(plain, 'draft');
  const message = (uid, i) => /new row violates[^\n]*/.exec(attempt(uid, `SET LOCAL ROLE authenticated; ${add(i)} RESET ROLE; v:='wrote';`))?.[0]; const alike = message(REP2, inv) && message(REP2, inv) === message(OFFICE, plain) ? 'one answer' : 'ANOTHER ANSWER';
  // The app's own functions still write them.
  const back9 = code(tryBack(J)); const again9 = code(tryMake(J)); const [now9] = memberIds(J); const saved9 = saveInvoice(ADMIN, now9, { header_notes: 'gate code' }); const posted9 = code(post(J)); const void9 = voidOne(now9);
  same('L9', 'Payer lines of a tank-stock job\'s invoice are written only by the app\'s own functions: an insert, a change, a delete and a move in or out are refused in every state, with the table\'s ordinary answer; every other invoice answers exactly as before; sending back, billing, the header save, posting and voiding still work',
    `denied denied denied denied denied + ${Array(3).fill('denied no row no row no row no row').join(' + ')} + denied denied denied denied denied | the same | one answer | ok ok ok ok ok`,
    `${tankRows.join(' / ')} | ${withRule !== without ? 'CHANGED' : /wrote/.test(without) ? 'the same' : 'NOTHING COMPARED'} | ${alike} | ${back9} ${again9} ${saved9} ${posted9} ${void9}`);
  });
  part('S44', () => {
  // At a rate equal to cost: P2's 0.019% of the acres is 0.95 cents, no line. Who gets the cent gets its cost, and no one is asked for a reason.
  const J = mkJob({ fields: [{ acres: 10, split: at({ [P1]: [100, 99.981], [P2]: [0, 0.019] }) }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }], service: mkService({ rate: 500 }) }); spray(J, [10]); const T = mkJob({ fields: [{ acres: 10, split: THIRDS }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }], service: mkService({ rate: 500 }) }); spray(T, [10]);
  const lines = (x) => `${code(tryMake(x))} ${val(`SELECT string_agg(ii.extended_cents||' cost '||ii.cost_cents,', ' ORDER BY i.customer_id='${P1}' DESC, i.customer_id) FROM public.invoices i JOIN public.invoice_items ii ON ii.invoice_id=i.id WHERE i.job_id='${x.job}' AND ii.is_application_fee;`)}`;
  same('S44', 'At or above cost a payer\'s service cost follows their service cents: it adds up to the job\'s, no line is below cost, and nobody is asked for a reason', 'ok 5000 cost 5000 | ok 1668 cost 1668, 1666 cost 1666, 1666 cost 1666', `${lines(J)} | ${lines(T)}`);
  });
  part('D13', () => {
  const row = () => val("SELECT to_jsonb(s)::text FROM public.app_settings s WHERE setting_key='field_billing_start_date';"); const was = row(); const direct = (set) => code(attempt(ADMIN, `SET LOCAL ROLE authenticated; UPDATE public.app_settings SET ${set} WHERE setting_key='field_billing_start_date'; RESET ROLE; v:='wrote';`, { commit: true }));
  same('D13', 'Nobody changes who set the start date, or what the row says, by writing the setting directly; a write that changes nothing passes', 'FIELD_BILLING_START_DATE_GUARDED FIELD_BILLING_START_DATE_GUARDED ok, same', `${direct(`updated_by='${REP}'`)} ${direct("description='x'")} ${direct('setting_value=setting_value')}, ${row() === was ? 'same' : 'CHANGED'}`);
  });
  {
  // Stock follows the tanks alone, over whole rounds of billing, fixing and sending back. Every answer names the gallons left and that the ledger's rows say the same.
  const left = (p) => { const [now, moved] = val(`SELECT (SELECT sum(quantity_available) FROM public.inventory WHERE product_id='${p}')||'|'||(SELECT COALESCE(sum(CASE WHEN from_location IS NOT NULL THEN -quantity ELSE quantity END),0) FROM public.inventory_transactions WHERE product_id='${p}');`).split('|').map(Number);
    return `took ${100000 - now}${100000 + moved === now ? '' : ` BUT ITS LEDGER SAYS ${-moved}`}`; };
  const rounds = (J, product) => {
    const now = () => `${writtenTotals(J)}, ${left(product)}`;
    // Billing and sending back write no ledger row at all, not even two that cancel out, and a bill is its preview line by line.
    const ledger = () => val(`SELECT COALESCE(string_agg(to_jsonb(t)::text,',' ORDER BY t.id),'') FROM public.inventory_transactions t WHERE t.product_id='${product}';`);
    const still = (act) => { const was = ledger(); const said = act(); return `${now()}${said}${ledger() === was ? '' : ' BUT IT WROTE STOCK ROWS'}`; };
    const bill = () => still(() => { const p = preview(J); const made = call(ADMIN, makeExpr(J, p.state), 'make'); return made.total_cents === p.total_cents && writtenShape(J) === wantedShape(p) ? '' : ` BUT THE PREVIEW SAID ${wantedShape(p)}`; });
    const fixed = (change) => { const fix = startFix(J); change(); return `marked ${call(ADMIN, `public.finish_field_job_correction('${J.job}'::uuid,'${fix}'::uuid,'finish-${nid()}')`, 'finish').usage_changed}`; };
    return { now, bill, fixed, back: () => still(() => { back(J); return ''; }) };
  };
  const tankExpr = (J, load, product, amount) => `public.correct_field_load('${load}'::uuid,'${revision(load)}'::uuid,'read again',${q(JSON.stringify([{ product_id: product, amount, unit: 'gal', job_id: J.job, job_chemical_id: J.lines[0] }]))}::jsonb,'fix-${nid()}')`;
  // The job screen's save with its product line at this price.
  const priced = (J, price) => { const rows = (table, cols) => val(`SELECT jsonb_agg(to_jsonb(x)) FROM (SELECT ${cols} FROM public.${table} WHERE job_id='${J.job}' ORDER BY id) x;`);
    const job = JSON.parse(val(`SELECT to_jsonb(j) FROM public.jobs j WHERE id='${J.job}';`)); const kept = ['customer_id', 'job_date', 'applicator_id', 'vehicle_id', 'application_service_id', 'notes', 'total_acres', 'total_cost_cents', 'total_price_cents'];
    const lines = JSON.parse(rows('job_chemicals', 'id,product_id,quantity,unit,rate_per_acre,rate_unit,cost_per_unit_cents,price_per_unit_cents,warehouse,customer_supplied,sort_order,source_vendor_id')).map((l) => ({ ...l, price_per_unit_cents: price }));
    return code(rpc(ADMIN, `public.save_job('${J.job}'::uuid,${q(JSON.stringify({ ...Object.fromEntries(kept.map((k) => [k, job[k]])), field_shares: [], chemicals_source_aware: true }))}::jsonb||jsonb_build_object('expected_version',public.job_edit_version('${J.job}'::uuid)),
      ${q(rows('job_fields', 'field_id,acres_to_treat,sort_order'))}::jsonb,${q(JSON.stringify(lines))}::jsonb,'${ADMIN}'::uuid,'save-${nid()}')`, { commit: false })); };
  part('B8a', () => {
  const product = mkProduct(); const J = mkJob({ fields: [{ acres: 10, split: SOLE }, { acres: 10, split: [{ from: '2026-01-01', shares: { [P2]: 100 } }] }], recipe: [{ product, rate: 1, price: 1250 }], service: mkService() });
  const { load } = spray(J, [10, 10]); const R = rounds(J, product); const old = preview(J).state; const steps = [`billed ${R.bill()}`];
  steps.push(`tank ${code(rpc(ADMIN, tankExpr(J, load, product, 24)))}, second bill ${code(tryMake(J, { state: old }))}`);
  steps.push(`fixed to 24, ${R.fixed(() => fixTank(J, load, product, 24))}, ${R.now()}`, `back ${R.back()}, ${codes(preview(J))}`); decide(J, product, 'actual');
  steps.push(`old review ${code(tryMake(J, { state: old }))}, billed ${R.bill()}`, `back ${R.back()}`);
  steps.push(`put back, ${R.fixed(() => fixTank(J, load, product, 20))}, billed ${R.bill()}`);
  same('B8a', 'Two payers, one tank: billed, tank fixed while invoiced, sent back, billed for what was used, sent back, tank put back, billed again. Only the tank fixes move stock, once each, and every bill is its review', 'billed 42500: 21250/21250/-, took 20; tank FIELD_LOAD_CORRECTION_NEEDED, second bill FIELD_BILLING_INVOICED; '
    + 'fixed to 24, marked true, 42500: 21250/21250/-, took 24; back 0: -/-/-, took 24, DECISION_NEEDED; old review FIELD_BILLING_CHANGED, billed 47500: 23750/23750/-, took 24; back 0: -/-/-, took 24; put back, marked true, billed 42500: 21250/21250/-, took 20', steps.join('; '));
  });
  part('B8b', () => {
  const product = mkProduct(); const J = mkJob({ fields: [{ acres: 10, split: [{ from: '2026-01-01', shares: { [P1]: 100 } }, { from: WED, shares: { [P2]: 100 } }] }], recipe: [{ product, rate: 1, price: 1250 }] });
  asFixture(`UPDATE public.job_chemicals SET quantity=10 WHERE job_id='${J.job}'; UPDATE public.jobs SET season=2027 WHERE id='${J.job}';`); // as the job screen saves it: the rate over the acres, and the season of its date
  const { load, passes } = spray(J, [10]); const R = rounds(J, product); const steps = [`billed ${R.bill()}`]; let sent;
  const unchanged = R.fixed(() => { sent = R.back(); }); steps.push(`back ${sent}, nothing changed, ${unchanged}, billed ${R.bill()}`);
  steps.push(`moved, ${R.fixed(() => dayFix(J, passes[0], load, 10, WED))}, ${R.now()}`, `back ${R.back()}, billed ${R.bill()}`);
  const billedPrice = priced(J, 1); steps.push(`price ${billedPrice}, back ${R.back()}, price ${priced(J, 1)}, same price ${priced(J, 1250)}`);
  startFix(J); steps.push(`emptied ${code(rpc(ADMIN, tankExpr(J, load, product, 0)))}, ${left(product)}`);
  same('B8b', 'Sent back while a correction is open; then the pass moves to a day another customer pays; then, sent back again, the price stays locked and the sprayed tank cannot be emptied. No invoice moves stock', 'billed 12500: 12500/-/-, took 10; back 0: -/-/-, took 10, nothing changed, marked false, billed 12500: 12500/-/-, took 10; '
    + 'moved, marked true, 12500: 12500/-/-, took 10; back 0: -/-/-, took 10, billed 12500: -/12500/-, took 10; price JOB_INVOICED_LOCKED, back 0: -/-/-, took 10, price JOB_COMPLETED_CHEMICALS_LOCKED, same price ok; emptied FIELD_LOAD_CORRECTION_EMPTY, took 10', steps.join('; '));
  });
  }
  part('E14', () => {
  const J = mkJob({ fields: [{ acres: 10, split: SOLE }], recipe: [{ product: mkProduct(), rate: 1, price: 1000 }, { product: mkProduct(), rate: 1, price: 1000 }] }); spray(J, [10]); make(J); const inv = onlyInvoice(J); const edited = () => look(J).set.invoices[0].edited;
  const was = edited(); const swap = () => asFixture(`UPDATE public.invoice_items SET sort_order=3-sort_order WHERE invoice_id='${inv}';`); swap(); const swapped = edited(); swap();
  same('E14', '"Invoice edited" also shows when two billed lines change places', 'false true false', `${was} ${swapped} ${edited()}`);
  });
  try {
  // The payer's terms are held from the check of the version until the save is done: each waits for the other, whichever is first, and a post does too.
  const toJson = (expr) => `SELECT to_jsonb(${expr}) INTO r;`; const terms = "RESET ROLE; UPDATE public.customers SET payment_terms='Net 60' WHERE id='"; const L7 = async (name, order) => { const J = ready().J; make(J); const inv = onlyInvoice(J);
    const save = toJson(screenSave(ADMIN, openInvoiceScreen(inv), { payment_terms: null, header_notes: 'saved' })); const edit = `${terms}${P1}'; r:='{}';`; const postIt = `PERFORM public.post_invoice('${inv}'::uuid,${q(val(`SELECT public._invoice_post_version('${inv}');`))},'post-${nid()}');`;
    const race = await raceInOrder(...order({ save, edit, postIt }).flatMap((s) => [s, ADMIN]), name); const now = val(`SELECT status||' '||COALESCE(header_notes,'-')||' '||payment_terms||' '||(due_date-invoice_date) FROM public.invoices WHERE id='${inv}';`); asFixture(`UPDATE public.customers SET payment_terms=NULL WHERE id='${P1}';`); return `${race.waited} ${said(race).join('/')} ${now}`; };
  asFixture(`UPDATE public.customers SET payment_terms=NULL WHERE id='${P1}';`);
  const out = [await L7('terms-save', (x) => [x.edit, x.save]), await L7('save-terms', (x) => [x.save, x.edit]), await L7('terms-post', (x) => [x.edit, x.postIt]), await L7('save-post', (x) => [x.save, x.postIt])];
  same('L7', 'A payer\'s terms changed, and a post, at the same moment as a save that follows the customer\'s terms: the second waits for the first, none deadlocks, and a save never takes terms its screen did not show',
    'true ok/FIELD_BILLING_INVOICE_CHANGED unposted - Net 30 30 | true ok/ok unposted saved Net 30 30 | true ok/INVOICE_CHANGED_SINCE_LOADED unposted - Net 30 30 | true ok/INVOICE_CHANGED_SINCE_LOADED unposted saved Net 30 30', out.join(' | '));
  } catch (e) { caseResult('L7', 'runs to its end', 'done', String(e.message ?? e).slice(0, 600), false); }
  try {
  // The same at the very same moment: the second waits for the first, then is told.
  const toJson = (expr) => `SELECT to_jsonb(${expr}) INTO r;`;
  const L4 = async (name, first) => { const J = ready().J; make(J); const inv = onlyInvoice(J); const mine = toJson(screenSave(ADMIN, openInvoiceScreen(inv), { header_notes: 'second' }));
    const race = await raceInOrder(first(J, inv), ADMIN, mine, ADMIN, name); return `${race.waited} ${said(race).join('/')} ${val(`SELECT status||' '||COALESCE(header_notes,'-') FROM public.invoices WHERE id='${inv}';`)}`; };
  const out = [await L4('save-save', (J, inv) => toJson(screenSave(ADMIN, openInvoiceScreen(inv), { header_notes: 'first' }))), await L4('post-save', (J, inv) => `PERFORM public.post_invoice('${inv}'::uuid,${q(val(`SELECT public._invoice_post_version('${inv}');`))},'post-${nid()}');`), await L4('back-save', (J) => sql(backExpr(J, look(J).set)))];
  same('L4', 'Two saves, a post and a save, a send-back and a save at the same moment: the second waits, then is refused', 'true ok/FIELD_BILLING_INVOICE_CHANGED unposted first | true ok/FIELD_BILLING_INVOICE_CHANGED posted - | true ok/FIELD_BILLING_INVOICE_CHANGED cancelled -', out.join(' | '));
  } catch (e) { caseResult('L4', 'runs to its end', 'done', String(e.message ?? e).slice(0, 600), false); }

  // -----------------------------------------------------------------------------------------------------------------
  // Every other job that is ready: billed, and compared with its preview line by line.
  // -----------------------------------------------------------------------------------------------------------------
  asFixture("UPDATE public.application_services SET is_active=true;");
  const left = val(`SELECT COALESCE(string_agg(j.id::text,',' ORDER BY j.job_number),'') FROM public.jobs j WHERE j.stock_path='batch' AND j.status='completed' AND (public._field_job_billing_answer(j.id)->>'ready')::boolean AND public._field_job_billing_gate(j.id) IS NULL;`).split(',').filter(Boolean);
  const stockWas = stock(); const wrong = []; let payers = 0; let slowest = [0, ''];
  for (const job of left) { const J = jobOf(job); const p = preview(J); const t0 = Date.now(); const r = tryMake(J, { reason: 'checked below cost', state: p.state }); if (Date.now() - t0 > slowest[0]) slowest = [Date.now() - t0, `${p.job_number}, ${p.lines.length} lines, ${p.payers.length} payers`]; const now = r.startsWith('ok|') ? writtenShape(J) : r;
    if (now !== wantedShape(p) || Number(writtenTotals(J).split(':')[0]) !== p.total_cents) wrong.push(`${p.job_number}: ${now.slice(0, 300)}`); payers += p.payers.filter((y) => y.gets_invoice).length; }
  say(`jobs billed and compared with their preview: ${left.length}, ${payers} invoices; slowest bill ${slowest[0]} ms (${slowest[1]})`);
  same(1, 'Every ready job left is billed as its preview shows, line by line, and its invoices add up to its total; no stock moved', `${left.length} jobs, 0 wrong, stock same`, `${left.length} jobs, ${wrong.length} wrong${wrong.length ? ` ${wrong.slice(0, 3).join(' ; ')}` : ''}, stock ${stock() === stockWas ? 'same' : 'MOVED'}`);
  same('I32', 'Over the whole run: every set\'s invoices came to its reviewed total, every line to its invoice, every share row to its invoice; no invoice was made for $0', '0 0 0 0', val(`SELECT concat_ws(' ',
    (SELECT count(*) FROM public.field_job_billings b WHERE b.total_cents <> (SELECT sum((v.value->>'total_cents')::bigint) FROM jsonb_each(b.basis->'invoices') v)),
    (SELECT count(*) FROM public.field_job_billings b, jsonb_each(b.basis->'invoices') v WHERE (v.value->>'total_cents')::bigint <> (SELECT sum((l->>'amount_cents')::bigint) FROM jsonb_array_elements(v.value->'lines') l)),
    (SELECT count(*) FROM public.field_job_billings b JOIN public.invoices i ON i.id = ANY(b.invoice_ids) JOIN public.invoice_shares s ON s.invoice_id=i.id WHERE s.amount_cents <> i.total_amount_cents AND i.status NOT IN ('voided','cancelled')),
    (SELECT count(*) FROM public.field_job_billings b, jsonb_each(b.basis->'invoices') v WHERE (v.value->>'total_cents')::bigint = 0));`));

  // The smoke chain, and the undo once jobs are billed.
  const smoke = runFile(SMOKE);
  same('I33', 'smoke-field-job-invoices.sql passes and saves nothing', 'SMOKE_PASS_ROLLBACK', (`${smoke.stdout}${smoke.stderr}`.match(/SMOKE_\w+/g) ?? [`${smoke.stderr.slice(0, 300)}`]).at(-1));
  const pause = psql('REVOKE EXECUTE ON FUNCTION public.invoice_field_job(uuid,text,text,text) FROM authenticated;') && ready(); const paused = rpc(ADMIN, makeExpr(pause.J, preview(pause.J).state)); const stillBack = code(tryBack(PA, { set: { ...pcSet, invoice_group_id: look(PA).set.invoice_group_id } })); const S = look(G1.J).set; const sendWhilePaused = code(rpc(ADMIN, backExpr(G1.J, S)));
  psql('GRANT EXECUTE ON FUNCTION public.invoice_field_job(uuid,text,text,text) TO authenticated;');
  // With a later migration in the ledger (other lanes run this on top of theirs) the undo stops at that first. Both answers, whatever is there.
  const laterThan = () => val(`SELECT count(*) FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me WHERE me.name='${MINE.replace('.sql', '')}' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));`);
  const undoStops = () => { const r = undoOf(); return r === "FIELD_INVOICES_REVERSE: jobs have been billed here; pause instead (this file's header says how)" ? (laterThan() === '0' ? 'refused' : 'MISSED THE LATER ONE') : r.startsWith('FIELD_INVOICES_REVERSE: later migrations are applied') && laterThan() !== '0' ? 'refused' : r; };
  const undoNow = undoStops(); psql("INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('20990101000000','20990101000000_i34_later');"); const undoLater = undoStops(); psql("DELETE FROM supabase_migrations.schema_migrations WHERE name='20990101000000_i34_later';");
  same('I34', 'Once a job is billed the undo is refused, also with a later migration on top; revoking the one function pauses new sets while an unposted set can still go back and a posted one is still refused as posted, and granting it resumes', 'refused, refused | refused ok FIELD_BILLING_POSTED ok',
    `${undoNow}, ${undoLater} | ${/permission denied/.test(paused) ? 'refused' : paused} ${sendWhilePaused} ${stillBack} ${code(tryMake(pause.J))}`);
  return 'stop';
}

prepareDatabase();
// The quote price lookup, replayed with the rest, and one another branch holds: earlier than both files, so in nobody's way.
const EARLIER = ['20270502230000_quote_price_lookup', '20270503010000_on_another_branch'];
psql(EARLIER.slice(1).map((name) => `INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('${name.slice(0, 14)}','${name}');`).join(' '));
await prove({ H, say, CASES, SQL, HASH, CANDIDATE, REVERSE, spawn, fixturesOnly: QUICK,
  afterApply: () => {
    const early = applyMine();
    for (const file of BETWEEN) {
      const r = applyAsOneMessage(path.join(ROOT, 'supabase', 'migrations', file), { allowFailure: true });
      assert.equal(r.status, 0, `${file} failed:\n${r.stdout}\n${r.stderr}`);
    }
    say(`BETWEEN_APPLY_OK ${BETWEEN.length} migrations, ${BETWEEN[0]} to ${BETWEEN.at(-1)}`);
    const pass = early === 'FIELD_INVOICES_PREFLIGHT: apply 20270505030000 (field billing before invoices) first';
    CASES.push({ number: 'I0', name: 'The apply is refused before the migration it needs', expected: 'refused', observed: early, pass });
    say(`CASE I0    ${pass ? 'PASS' : 'FAIL'} | The apply is refused before the migration it needs | observed=${early}`);
  },
  extra: cases });
assert.ok(CASES.length > 0, 'no case ran');
const failed = CASES.filter((c) => !c.pass);
say(failed.length ? `PROOF_FAIL ${failed.length} of ${CASES.length}: ${failed.map((c) => c.number).join(', ')}` : `${QUICK ? 'QUICK_PASS (not a full proof)' : 'PROOF_PASS'} ${CASES.length} cases candidate_sha256=${MINE_HASH}`);
mkdirSync(PROOF_DIR, { recursive: true });
writeFileSync(path.join(PROOF_DIR, 'cases.json'), `${JSON.stringify({ candidate: MINE, sha256: MINE_HASH, cases: CASES }, null, 2)}\n`);
writeFileSync(path.join(PROOF_DIR, 'full.log'), `${OUT.join('\n')}\n`);
process.exitCode = failed.length ? 1 : 0;
