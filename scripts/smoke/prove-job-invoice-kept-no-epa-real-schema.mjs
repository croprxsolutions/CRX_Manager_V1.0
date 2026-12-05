#!/usr/bin/env node
/**
 * Real-schema proof for 20270416213000_job_invoice_kept_no_epa_prints_dash (#2457 follow-up; contract
 * docs/plans/2026-12-01-job-invoice-kept-no-epa-CONTRACT.md). Container setup and replay copied from
 * prove-job-invoice-kept-epa-real-schema.mjs. Completed jobs go through transfer_job_to_invoice (and a blend ticket
 * through create_invoice_from_blend_ticket) as a signed-in admin, each case rolled back. The spray is recorded through
 * the real _job_epa_freeze while the product has no number; the product is then numbered; then the invoice is made.
 *   BEFORE:   the invoice line shows the NEW number (spray record: dash).
 *   AFTER:    the line stores a dash (U+2014, Mason option B) for a product kept with no number (single owner, two owners, a blend ticket's
 *             job, an edit of the draft line, a line added later; a later restricted-use number is still recorded); a hand-typed number is kept; "Not recorded" and
 *             products with no kept row still take the catalog's number; an invoice not made from a job is unchanged.
 *   Sol r3: the draft is re-saved through the real save_invoice (which writes every line again under a new id) and
 *             posted through the real post_invoice; a dash line's restricted-use Yes survives the re-save after a catalog
 *             correction, and posting writes its restricted-use sales record (without the keep: no record).
 *
 *   #3033:    then 20270417110000_sales_to_check_ignores_dash is applied on top: a posted dash line is no longer listed in
 *             Sales to check as not reviewed; a real unreviewed number and every restricted-use reason still are.
 *
 * Run: node scripts/smoke/prove-job-invoice-kept-no-epa-real-schema.mjs   (needs Docker)
 * Prints JOB_KEPT_NO_EPA_PROOF_PASS on success. CRX_PROVER_KEEP_CONTAINER=1 keeps the container.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildContainer, removeContainer, docker, psql, scalar, ROOT, NAME } from './undo-paths/harness.mjs';

const KEEP = process.env.CRX_PROVER_KEEP_CONTAINER === '1';
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const CANDIDATE = path.join(MIGRATIONS, '20270416213000_job_invoice_kept_no_epa_prints_dash.sql');
const QUEUE_FIX = path.join(MIGRATIONS, '20270417110000_sales_to_check_ignores_dash.sql');
const LIVE_UNIT_ROWS = "('3f5c3827-8523-4b42-9913-ad479588ff95'::uuid, 'Dry oz', 1, 'dry', '1 dry ounce'), ('5ed18e4b-c4d9-42fc-b85e-22babd3fc098'::uuid, 'Ea', 1, 'both', 'Each / unit'), ('f9e10e66-5027-464e-bb9e-ed9800875256'::uuid, 'fl oz', 1, 'liquid', '1 fluid ounce'), ('4406cacd-a7fe-42db-8c84-694e61bb937b'::uuid, 'g', 0.03527396, 'dry', '1 gram = 0.03527396 dry ounces (1000 mg)'), ('29d05e43-cb40-461b-a969-88ee299faca8'::uuid, 'Gal', 128, 'liquid', '1 gallon = 128 fluid ounces'), ('53997e31-d152-4ab6-b768-d1aa81b657bf'::uuid, 'Lb', 16, 'dry', '1 pound = 16 dry ounces'), ('fc5d349f-b58c-48f1-991d-fa0161fd3d01'::uuid, 'LB', 16, 'dry', '1 pound (capitalized alias)'), ('ddde7daf-8090-492b-aed9-c0b7f8ecfd34'::uuid, 'MG', 0.00003527396, 'dry', '1 milligram = 0.00003527396 dry ounces'), ('438d5f7b-f015-4319-b2b7-4f9a672cb350'::uuid, 'oz', 1, 'liquid', '1 fluid ounce (alias for fl oz)'), ('b69ddac6-68ed-4f1d-8e09-e63a7fa6635a'::uuid, 'Oz', 1, 'liquid', '1 fluid ounce (capitalized alias)'), ('a31f95a0-df80-4025-977f-f1fb4e5c8d53'::uuid, 'Pt', 16, 'liquid', '1 pint = 16 fluid ounces'), ('35532f45-2fd0-4400-87d8-3509a58377c0'::uuid, 'qt', 32, 'liquid', '1 quart lowercase (alias for Qt)'), ('915f25ff-8876-4a49-a375-940047e38313'::uuid, 'Qt', 32, 'liquid', '1 quart = 32 fluid ounces'), ('722e8d86-8e68-47d8-a940-209fad38c70e'::uuid, 'Unit', 1, 'both', 'Each / unit (alias for Ea)')";

function psqlArgs(user = 'postgres') { return ['exec', '-i', NAME, 'psql', '-U', user, '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1']; }
function lf(file) { return readFileSync(file, 'utf8').replaceAll('\r\n', '\n'); }
function stageText(name, text) {
  const staged = path.join(tmpdir(), `${NAME}-${name}`);
  writeFileSync(staged, text, 'utf8');
  try { docker(['cp', staged, `${NAME}:/tmp/${name}`]); } finally {
    try { unlinkSync(staged); } catch (e) { if (e.code !== 'ENOENT') console.error(`could not remove ${staged}: ${e.message}`); }
  }
}
function apply(name) {
  const r = docker([...psqlArgs(), '-1', '-f', `/tmp/${name}`], { allowFailure: true });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
}
// The shared replay harness builds the real migrated schema up to (not including) the candidate.
const buildCandidateBase = () => buildContainer({ stopBefore: path.basename(CANDIDATE) });

const raw = (sql) => psql(`SET session_replication_role = replica; ${sql} SET session_replication_role = origin;`, { user: 'supabase_admin' });
// A rolled-back probe: as postgres with triggers on (uid null) or as a signed-in user. Returns the last row.
function probe(sql, uid = null) {
  const claims = uid ? `SELECT set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true);\nSET LOCAL ROLE authenticated;` : '';
  const r = docker([...psqlArgs(), '-A', '-t'], { allowFailure: true, input: `BEGIN;\n${claims}\n${sql}\nROLLBACK;\n` });
  return { status: r.status, output: `${r.stdout}\n${r.stderr}`, last: r.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '' };
}
function okProbe(sql, uid) { const r = probe(sql, uid); assert.equal(r.status, 0, r.output); return r.last; }

const id = (s) => `b5b5b5b5-2457-4000-8000-${String(s).padStart(12, '0')}`;
const ADMIN = id('a1'), A = id('c1'), B = id('c2'), G = id('f1'), F = id('f2'), P = id('d1'), R = id('d2'), NONE = id('d3'), Q = id('d4');
const IMPL = 'public._transfer_job_to_invoice_intent_impl_20260908(uuid,uuid,text)';
const CAPTURE = 'public._capture_invoice_line_rup()';
const KEPT = 'public._job_kept_epa(uuid,uuid)';
const OLD_IMPL = '90141e27397d1766be19d280bb9a046f';
const FILL = 'public._fill_invoice_line_epa()';
const OLD_FILL = 'b874d36678293c157e9d739b6db6c86f';
const KEPT_NO = 'public._job_kept_no_epa(uuid,uuid)';
const OLD_CAPTURE = '2b2710acf95efd3d2011aad64571a13d';  // 20270314180000 body, re-emitted by the candidate
const NEW_CAPTURE = '3d9d86522a6250692e1a4443cd245b53';
const KEEP_FN = 'public._keep_dash_line_rup_yes()';
const md5Of = (sig) => scalar(`SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = '${sig}'::regprocedure;`);
const meta = (sig) => scalar(`SELECT concat_ws('|', prosecdef, proowner::regrole, proconfig::text, coalesce(proacl::text, '-')) FROM pg_proc WHERE oid = '${sig}'::regprocedure;`);
const DASH = '—';
const OLD_NUM = '100-1070', NEW_NUM = '100-2070', R_OLD = '100-1080', R_NEW = '100-2080', NONE_NEW = '100-2090';
const UNREVIEWED = '100-3080';  // a number with no registration row yet: unknown until it is marked restricted use
const X = id('d5'), Y = id('d6');

function seed() {
  psql(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
    ('${ADMIN}', 'kept-epa-admin@example.invalid', '{"full_name":"[PROVER] Kept EPA Admin","role":"admin"}'::jsonb);`);
  raw(`UPDATE public.profiles SET role = 'admin', is_active = true WHERE id = '${ADMIN}';
    DELETE FROM public.unit_conversions;
    INSERT INTO public.unit_conversions (id, unit, factor_oz, unit_type, notes) VALUES ${LIVE_UNIT_ROWS};
    INSERT INTO public.customers (id, farm_name, assigned_tier, is_active) VALUES ('${A}', '[PROVER] KEPT Farm A', 1, true), ('${B}', '[PROVER] KEPT Farm B', 1, true);
    INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
        current_cost, tier1_price, tier2_price, tier3_price, is_active, is_rup, epa_registration) VALUES
      ('${P}', '[PROVER] KEPT chem', 'KEPT-1', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 30, 50, 50, 50, true, false, '${OLD_NUM}'),
      ('${R}', '[PROVER] KEPT restricted chem', 'KEPT-2', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 30, 50, 50, 50, true, false, '${R_OLD}'),
      ('${NONE}', '[PROVER] KEPT no-number chem', 'KEPT-3', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 30, 50, 50, 50, true, false, NULL),
      ('${Q}', '[PROVER] KEPT later-restricted chem', 'KEPT-4', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 30, 50, 50, 50, true, false, NULL),
      ('${X}', '[PROVER] KEPT marked-at-posting chem', 'KEPT-5', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 30, 50, 50, 50, true, false, NULL),
      ('${Y}', '[PROVER] KEPT restricted no-number chem', 'KEPT-6', 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 30, 50, 50, 50, true, true, NULL);
    INSERT INTO public.epa_registrations (epa_registration, rup_status, signal_word, created_by, updated_by) VALUES
      ('${R_OLD}', 'yes', 'Danger', '${ADMIN}', '${ADMIN}'), ('${R_NEW}', 'no', 'Caution', '${ADMIN}', '${ADMIN}'),
      ('${OLD_NUM}', 'no', 'Warning', '${ADMIN}', '${ADMIN}'), ('${NEW_NUM}', 'no', 'Caution', '${ADMIN}', '${ADMIN}');
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES
      ('${G}', '${A}', '[PROVER] KEPT field A', 100, true), ('${F}', '${A}', '[PROVER] KEPT field A+B', 100, true);
    INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary, price_override_cents) VALUES
      ('${G}', '${A}', 100, true, NULL), ('${F}', '${A}', 60, true, NULL), ('${F}', '${B}', 40, false, NULL);`);
  // Test-only helpers (prover database only), callable by the signed-in admin so each case runs as the real caller.
  psql(`CREATE SCHEMA kx AUTHORIZATION supabase_admin;
    -- A completed job on p_field: 10 acres, one line per product (10 Gal at $50, $30 cost; p_supplied = grower's own).
    CREATE FUNCTION kx.job(p_field uuid, p_products uuid[], p_supplied boolean DEFAULT false) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET session_replication_role = replica AS $f$
    DECLARE v_j uuid := gen_random_uuid(); v_p uuid;
    BEGIN
      INSERT INTO jobs (id, job_number, customer_id, status, job_date, total_acres, total_cost_cents, total_price_cents)
      VALUES (v_j, 'KEPT-' || left(v_j::text, 8), '${A}', 'completed', (now() AT TIME ZONE 'America/Chicago')::date, 10,
              CASE WHEN p_supplied THEN 0 ELSE 30000 * cardinality(p_products) END,
              CASE WHEN p_supplied THEN 0 ELSE 50000 * cardinality(p_products) END);
      INSERT INTO job_fields (job_id, field_id, acres_to_treat) VALUES (v_j, p_field, 10);
      FOREACH v_p IN ARRAY p_products LOOP
        INSERT INTO job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit, price_per_unit_cents, cost_per_unit_cents, customer_supplied)
        VALUES (v_j, v_p, 10, 'Gal', 1, 'Gal', CASE WHEN p_supplied THEN 0 ELSE 5000 END, CASE WHEN p_supplied THEN 0 ELSE 3000 END, p_supplied);
      END LOOP;
      RETURN v_j;
    END $f$;
    -- The spray is recorded: the real recording function keeps each product's number as the catalog has it now.
    CREATE FUNCTION kx.spray(p_job uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT public._job_epa_freeze(p_job) $f$;
    -- A job sprayed before the recording existed ("Not recorded"), as 20261204120000's backfill marks it.
    CREATE FUNCTION kx.not_recorded(p_job uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      INSERT INTO job_epa_sprayed (job_id, not_recorded) VALUES (p_job, true);
      INSERT INTO job_product_epa (job_id, product_id, epa_registration, not_recorded)
        SELECT p_job, product_id, NULL, true FROM job_chemicals WHERE job_id = p_job $f$;
    -- The registrations screen marks a number restricted use (seed fact; the catalog itself changes through Product Details).
    CREATE FUNCTION kx.mark_rup(p_epa text, p_signal text, p_status text DEFAULT 'yes') RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      INSERT INTO epa_registrations (epa_registration, rup_status, signal_word, created_by, updated_by)
      VALUES (p_epa, p_status, p_signal, auth.uid(), auth.uid()) $f$;
    -- Every line of the job's invoices: farm:product:line number/captured number, ordered.
    CREATE FUNCTION kx.epas(p_job uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT COALESCE(string_agg(format('%s:%s:%s/%s', right(c.farm_name, 1), COALESCE(right(p.sku, 1), 'supplied'),
               COALESCE(x.epa_registration, '-'), COALESCE(cap.epa_registration || '(' || cap.rup_status || ',' || COALESCE(cap.signal_word, '-') || ')', '-')), ' ' ORDER BY c.farm_name, x.sort_order), '-')
        FROM invoices i JOIN customers c ON c.id = i.customer_id JOIN invoice_items x ON x.invoice_id = i.id
        LEFT JOIN products p ON p.id = x.product_id LEFT JOIN invoice_line_rup_captures cap ON cap.invoice_item_id = x.id
       WHERE i.job_id = p_job AND i.deleted_at IS NULL AND NOT x.is_application_fee $f$;
    CREATE FUNCTION kx.records(p_job uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT COALESCE(string_agg(s.epa_registration || '(' || COALESCE(s.signal_word, '-') || ')', ',' ORDER BY s.epa_registration), 'none') FROM rup_sales_records s
        JOIN invoices i ON i.id = s.invoice_id WHERE i.job_id = p_job AND s.voided_at IS NULL $f$;
    -- A draft invoice NOT made from a job, with one line of p_product (number left blank, as a new line is).
    CREATE FUNCTION kx.plain_invoice_line(p_product uuid, p_typed text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
    DECLARE v_i uuid := gen_random_uuid(); v_x uuid := gen_random_uuid();
    BEGIN
      INSERT INTO invoices (id, invoice_number, customer_id, status, invoice_type, invoice_date, total_amount_cents)
      VALUES (v_i, 'KEPT-PLAIN-' || left(v_i::text, 8), '${A}', 'draft', 'field_application', (now() AT TIME ZONE 'America/Chicago')::date, 5000);
      INSERT INTO invoice_items (id, invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents, cost_cents, sort_order)
      VALUES (v_x, v_i, p_product, 'plain', 1, 'Gal', 5000, 5000, 3000, 0);
      UPDATE invoice_items SET epa_registration = p_typed WHERE id = v_x AND p_typed IS NOT NULL;
      RETURN (SELECT format('%s/%s(%s,%s)', x.epa_registration, c.epa_registration, c.rup_status, COALESCE(c.signal_word, '-')) FROM invoice_items x
                LEFT JOIN invoice_line_rup_captures c ON c.invoice_item_id = x.id WHERE x.id = v_x);
    END $f$;
    -- Add product on the job's invoice: one more line of p_product, number left blank (filled from today's catalog).
    CREATE FUNCTION kx.add_line(p_job uuid, p_product uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_size, unit_price_cents, extended_cents, cost_cents, sort_order)
      SELECT i.id, p_product, 'added', 1, 'Gal', 5000, 5000, 3000, 99 FROM invoices i WHERE i.job_id = p_job AND i.deleted_at IS NULL $f$;
    -- An approved, unbilled blend ticket on p_field (10 acres, 1 gal/ac of each product), linked to p_job.
    CREATE FUNCTION kx.ticket(p_job uuid, p_field uuid, p_products uuid[]) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp SET session_replication_role = replica AS $f$
    DECLARE v_t uuid; v_p uuid; v_n int := 0;
    BEGIN
      INSERT INTO blend_tickets (ticket_number, uploaded_by, customer_id, status, review_status, payment_status, order_link_status,
          season, total_acres, source, job_id)
      VALUES ('KNE-BT-' || left(gen_random_uuid()::text, 8), '${ADMIN}', '${A}', 'completed', 'approved', 'unbilled', 'unlinked',
              public.current_season(), 10, 'manual', p_job) RETURNING id INTO v_t;
      INSERT INTO blend_ticket_fields (blend_ticket_id, field_id, customer_id, actual_acres) VALUES (v_t, p_field, '${A}', 10);
      FOREACH v_p IN ARRAY p_products LOOP
        v_n := v_n + 1;
        INSERT INTO blend_ticket_products (blend_ticket_id, product_id, product_name, quantity, unit, rate_per_acre, rate_per_acre_unit, sequence_order)
        VALUES (v_t, v_p, '[PROVER] KNE blend line', 10, 'Gal', 1, 'gal/ac', v_n);
      END LOOP;
      RETURN v_t;
    END $f$;
    -- The blend ticket's invoice lines: product:line number/captured number(status), ordered.
    CREATE FUNCTION kx.ticket_epas(p_ticket uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT COALESCE(string_agg(format('%s:%s/%s', right(p.sku, 1), COALESCE(x.epa_registration, '-'),
               COALESCE(cap.epa_registration || '(' || cap.rup_status || ')', '-')), ' ' ORDER BY x.sort_order, p.sku), '-')
        FROM invoices i JOIN invoice_items x ON x.invoice_id = i.id JOIN products p ON p.id = x.product_id
        LEFT JOIN invoice_line_rup_captures cap ON cap.invoice_item_id = x.id
       WHERE i.blend_ticket_id = p_ticket AND i.deleted_at IS NULL AND NOT x.is_application_fee $f$;
    -- The office types a number on the job's draft lines.
    CREATE FUNCTION kx.type_epa(p_job uuid, p_epa text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      UPDATE invoice_items SET epa_registration = p_epa WHERE invoice_id IN (SELECT id FROM invoices WHERE job_id = p_job) $f$;
    -- Test-only: forget the dash-line keeps (the control that shows the re-save would drop the Yes without them).
    CREATE FUNCTION kx.forget_keeps() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$ BEGIN
      DELETE FROM invoice_dash_rup_keeps; END $f$;
    -- The draft as the screen holds it (header and every line), read for the signed-in admin's save_invoice call.
    CREATE FUNCTION kx.header(p_job uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type, 'status', i.status,
               'invoice_date', i.invoice_date, 'header_notes', 'note edited') FROM invoices i WHERE i.job_id = p_job AND i.deleted_at IS NULL $f$;
    CREATE FUNCTION kx.items(p_job uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT jsonb_agg(to_jsonb(x) ORDER BY x.sort_order) FROM invoice_items x JOIN invoices i ON i.id = x.invoice_id
       WHERE i.job_id = p_job AND i.deleted_at IS NULL $f$;
    CREATE FUNCTION kx.invoice(p_job uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
      SELECT i.id FROM invoices i WHERE i.job_id = p_job AND i.deleted_at IS NULL $f$;
    GRANT USAGE ON SCHEMA kx TO authenticated;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA kx TO authenticated;`, { user: 'supabase_admin' });
  console.log(`[prover] test rows: an admin; farms A and B; field A (A 100%), field A+B (A 60%, B 40%); a chemical (EPA ${OLD_NUM}), a chemical whose kept registration ${R_OLD} is restricted use (Danger) and whose corrected ${R_NEW} is not (Caution) and a chemical with no EPA number`);
}

// Sol r4 (LOW): Product Details saves the EPA number as the signed-in admin's own products UPDATE, every trigger on.
const setEpa = (product, epa) => `UPDATE public.products SET epa_registration = '${epa}' WHERE id = '${product}';`;
const asAdmin = `SELECT set_config('request.jwt.claims', '{"sub":"${ADMIN}","role":"authenticated"}', true);\nSET LOCAL ROLE authenticated;\n`;
const key = () => `'kne-' || gen_random_uuid()`;
const list = (xs) => xs.map((x) => `'${x}'`).join(',');
// One rolled-back case as the signed-in admin: make the job, record the spray (or not), number the products, then
// Create Invoice through the app's own transfer_job_to_invoice; `extra` runs on the draft before the lines are read.
const invoiceCase = ({ field = G, products = [P], before = 'spray', extra = '', read = 'SELECT kx.epas((SELECT id FROM j));', invoice = true }) => `${asAdmin}
CREATE TEMP TABLE j AS SELECT kx.job('${field}', ARRAY[${list(products)}]::uuid[], false) AS id;
${before === 'spray' ? 'SELECT kx.spray((SELECT id FROM j));' : before === 'none' ? '' : 'SELECT kx.not_recorded((SELECT id FROM j));'}
${setEpa(P, NEW_NUM)} ${setEpa(NONE, NONE_NEW)} ${setEpa(Q, R_OLD)}
${invoice ? `SELECT public.transfer_job_to_invoice((SELECT id FROM j), '${ADMIN}', ${key()});` : ''}
${extra}
${read}`;
const ticketCase = ({ products }) => `${asAdmin}
CREATE TEMP TABLE j AS SELECT kx.job('${G}', ARRAY[${list(products)}]::uuid[], false) AS id;
CREATE TEMP TABLE t AS SELECT kx.ticket((SELECT id FROM j), '${G}', ARRAY[${list(products)}]::uuid[]) AS id;
SELECT kx.spray((SELECT id FROM j));
${setEpa(P, NEW_NUM)} ${setEpa(NONE, NONE_NEW)} ${setEpa(Q, R_OLD)}
SELECT public.create_invoice_from_blend_ticket((SELECT id FROM t), '${ADMIN}', ${key()}, NULL, NULL);
SELECT kx.ticket_epas((SELECT id FROM t));`;
// Sol r3: the screen's note edit re-saves the draft through save_invoice, which deletes and re-inserts every line.
const resave = `SELECT public.save_invoice(kx.header((SELECT id FROM j)), kx.items((SELECT id FROM j)), ${key()});`;
const postIt = `SELECT public.post_invoice(kx.invoice((SELECT id FROM j)),
  (SELECT public.invoice_postable_version(v) FROM invoices_postable v WHERE v.id = kx.invoice((SELECT id FROM j))), ${key()});`;
const editDraft = resave;
const correctedResavedPosted = `${setEpa(Q, R_NEW)}
${resave}
${postIt}`;
// Sol r4 (MED 1): a dash line first turns Yes at posting (its number is marked restricted use after the invoice was made);
// the catalog is then corrected, the invoice unposted, re-saved and posted again. The restricted-use sale stays recorded.
const markedAtPostingReposted = `${setEpa(X, UNREVIEWED)}
SELECT public.transfer_job_to_invoice((SELECT id FROM j), '${ADMIN}', ${key()});
SELECT kx.mark_rup('${UNREVIEWED}', 'Danger');
${postIt}
${setEpa(X, R_NEW)}
SELECT public.unpost_invoice(kx.invoice((SELECT id FROM j)), '${ADMIN}', ${key()});
${resave}
${postIt}`;
// Sol r4 (MED 2): a restricted-use product with no number anywhere; Product Details numbers it, a re-save and the post
// record the sale under its number.
const numberedResavedPosted = `${setEpa(Y, R_OLD)}
${resave}
${postIt}`;
const epasAndRecords = "SELECT kx.epas((SELECT id FROM j)) || ' | ' || kx.records((SELECT id FROM j));";
const typeNumber = "SELECT kx.type_epa((SELECT id FROM j), '100-5555');";
const addLine = `SELECT kx.add_line((SELECT id FROM j), '${NONE}');`;

// case -> [before the candidate, after it]. A product kept WITH a number already takes it before (#2341).
const CASES = {
  keptNoNumber: [invoiceCase({ products: [NONE] }), [`A:3:${NONE_NEW}/${NONE_NEW}(unknown,-)`, `A:3:${DASH}/${NONE_NEW}(unknown,-)`]],
  // Option B and the restricted-use record: the line prints a dash, yet the product's later restricted-use number is still captured.
  laterRestricted: [invoiceCase({ products: [Q] }), [`A:4:${R_OLD}/${R_OLD}(yes,Danger)`, `A:4:${DASH}/${R_OLD}(yes,Danger)`]],
  // Sol r3 (MED): numbered restricted use after the spray, invoiced, then corrected to a registration that is not; a note
  // edit re-saves the draft through save_invoice and it is posted. The restricted-use sale is still recorded.
  laterRestrictedResavedPosted: [invoiceCase({ products: [Q], extra: correctedResavedPosted, read: epasAndRecords }), [`A:4:${R_OLD}/${R_NEW}(yes,Caution) | ${R_NEW}(Caution)`, `A:4:${DASH}/${R_OLD}(yes,Danger) | ${R_OLD}(Danger)`]],
  markedAtPostingReposted: [invoiceCase({ products: [X], extra: markedAtPostingReposted, read: epasAndRecords, invoice: false }),
    [`A:5:${UNREVIEWED}/${R_NEW}(yes,Caution) | ${R_NEW}(Caution)`, `A:5:${DASH}/${UNREVIEWED}(yes,-) | ${UNREVIEWED}(-)`]],
  numberedResavedPosted: [invoiceCase({ products: [Y], extra: numberedResavedPosted, read: epasAndRecords }),
    [`A:6:${R_OLD}/${R_OLD}(yes,Danger) | ${R_OLD}(Danger)`, `A:6:${DASH}/${R_OLD}(yes,Danger) | ${R_OLD}(Danger)`]],
  twoOwnersNone: [invoiceCase({ field: F, products: [NONE] }),
    [`A:3:${NONE_NEW}/${NONE_NEW}(unknown,-) B:3:${NONE_NEW}/${NONE_NEW}(unknown,-)`, `A:3:${DASH}/${NONE_NEW}(unknown,-) B:3:${DASH}/${NONE_NEW}(unknown,-)`]],
  mixed: [invoiceCase({ products: [P, NONE] }),
    [`A:1:${OLD_NUM}/${OLD_NUM}(no,Warning) A:3:${NONE_NEW}/${NONE_NEW}(unknown,-)`, `A:1:${OLD_NUM}/${OLD_NUM}(no,Warning) A:3:${DASH}/${NONE_NEW}(unknown,-)`]],
  // An edit of the draft line must not refill it, and a line added later for the same product stays blank too.
  editedDraft: [invoiceCase({ products: [NONE], extra: editDraft }), [`A:3:${NONE_NEW}/${NONE_NEW}(unknown,-)`, `A:3:${DASH}/${NONE_NEW}(unknown,-)`]],
  addedLine: [invoiceCase({ products: [NONE], extra: addLine }),
    [`A:3:${NONE_NEW}/${NONE_NEW}(unknown,-) A:3:${NONE_NEW}/${NONE_NEW}(unknown,-)`, `A:3:${DASH}/${NONE_NEW}(unknown,-) A:3:${DASH}/${NONE_NEW}(unknown,-)`]],
  // A number typed by hand is the office's own choice: kept on the line in both (its capture reads the catalog, as #2341 settled).
  typed: [invoiceCase({ products: [NONE], extra: typeNumber }), [`A:3:100-5555/${NONE_NEW}(unknown,-)`, `A:3:100-5555/${NONE_NEW}(unknown,-)`]],
  keptNumber: [invoiceCase({ products: [P] }), [`A:1:${OLD_NUM}/${OLD_NUM}(no,Warning)`, `A:1:${OLD_NUM}/${OLD_NUM}(no,Warning)`]],
  // Only a product kept with no number changes: "Not recorded" and no kept row stay the catalog's, as today.
  notRecorded: [invoiceCase({ products: [NONE], before: 'not_recorded' }), [`A:3:${NONE_NEW}/${NONE_NEW}(unknown,-)`, `A:3:${NONE_NEW}/${NONE_NEW}(unknown,-)`]],
  noKeptRow: [invoiceCase({ products: [NONE], before: 'none' }), [`A:3:${NONE_NEW}/${NONE_NEW}(unknown,-)`, `A:3:${NONE_NEW}/${NONE_NEW}(unknown,-)`]],
  blendKeptNone: [ticketCase({ products: [NONE] }), [`3:${NONE_NEW}/${NONE_NEW}(unknown)`, `3:${DASH}/${NONE_NEW}(unknown)`]],
  blendKeptNumber: [ticketCase({ products: [P, NONE] }),
    [`1:${OLD_NUM}/${OLD_NUM}(no) 3:${NONE_NEW}/${NONE_NEW}(unknown)`, `1:${OLD_NUM}/${OLD_NUM}(no) 3:${DASH}/${NONE_NEW}(unknown)`]],
};
const plainLine = `${asAdmin}${setEpa(NONE, NONE_NEW)} SELECT kx.plain_invoice_line('${NONE}', NULL);`;

// #3033: a posted job invoice's rows in Sales to check, as reason:saved number/captured number, read as the admin.
const queue = `SELECT COALESCE(string_agg(format('%s:%s/%s', e->>'reason', COALESCE(e->>'saved_number', '-'), COALESCE(e->>'epa_registration', '-')), ' '), '-')
  FROM jsonb_array_elements(public.get_epa_sales_to_check()) e WHERE (e->>'invoice_id')::uuid = kx.invoice((SELECT id FROM j));`;
// Sprayed with no number, invoiced and posted; `between` runs before Create Invoice, `draft` before posting.
const posted = ({ product = NONE, between = '', draft = '', after = '' }) => `${asAdmin}
CREATE TEMP TABLE j AS SELECT kx.job('${G}', ARRAY['${product}']::uuid[], false) AS id;
SELECT kx.spray((SELECT id FROM j));
${between}
SELECT public.transfer_job_to_invoice((SELECT id FROM j), '${ADMIN}', ${key()});
${draft}
${postIt}
${after}
${queue}`;
// case -> [queue before the #3033 migration, after it]
const QUEUE_CASES = {
  noNumberAnywhere: [posted({}), [`not_reviewed:${DASH}/-`, '-']],
  laterNumberReviewedNo: [posted({ between: setEpa(NONE, NONE_NEW), after: `SELECT kx.mark_rup('${NONE_NEW}', 'Caution', 'no');` }), [`not_reviewed:${DASH}/${NONE_NEW}`, '-']],
  laterNumberUnreviewed: [posted({ between: setEpa(NONE, NONE_NEW) }), [`not_reviewed:${DASH}/${NONE_NEW}`, `not_reviewed:${DASH}/${NONE_NEW}`]],
  restrictedNoNumber: [posted({ product: Y }), [`no_epa_number:${DASH}/-`, `no_epa_number:${DASH}/-`]],
  restrictedAfterPosting: [posted({ after: `${setEpa(NONE, UNREVIEWED)} SELECT kx.mark_rup('${UNREVIEWED}', 'Danger');` }), [`now_restricted_use:${DASH}/-`, `now_restricted_use:${DASH}/-`]],
  typedUnreviewed: [posted({ draft: typeNumber }), ['not_reviewed:100-5555/-', 'not_reviewed:100-5555/-']],
};
function queueCases(i, label) {
  for (const [k, [sql, want]] of Object.entries(QUEUE_CASES)) {
    const got = okProbe(sql);
    console.log(`[queue ${label}] ${k}: ${got}`);
    assert.equal(got, want[i], `queue ${label}: ${k}`);
  }
}

async function main() {
  buildCandidateBase();
  assert.equal(md5Of(IMPL), OLD_IMPL, 'the replayed transfer body is the one the candidate pins');
  assert.equal(md5Of(FILL), OLD_FILL, 'the replayed line-fill body is the one the candidate pins');
  console.log('[fidelity] replayed transfer (20270318110000) and line-fill (20261207113000) bodies match the pins');
  const implMeta = meta(IMPL), fillMeta = meta(FILL), captureMeta = meta(CAPTURE), captureMd5 = md5Of(CAPTURE);
  seed();

  for (const [k, [sql, [want]]] of Object.entries(CASES)) {
    const got = okProbe(sql);
    console.log(`[before] ${k}: ${got}`);
    assert.equal(got, want, `before: ${k}`);
  }
  const plainBefore = okProbe(plainLine);
  console.log(`[before] an invoice not made from a job: ${plainBefore}`);

  stageText('candidate.sql', lf(CANDIDATE));
  const first = apply('candidate.sql');
  assert.equal(first.status, 0, first.output);
  assert.equal(meta(IMPL), implMeta, 'transfer owner, SECURITY DEFINER, search_path and grants unchanged');
  assert.equal(meta(FILL), fillMeta, 'line fill owner, SECURITY DEFINER, search_path and grants unchanged');
  assert.equal(meta(CAPTURE), captureMeta, 'capture owner, settings and grants unchanged');
  assert.equal(captureMd5, OLD_CAPTURE, 'the replayed capture body is the one the candidate pins');
  assert.equal(md5Of(CAPTURE), NEW_CAPTURE, 'the restricted-use capture body is the candidate body');
  assert.equal(scalar("SELECT relrowsecurity AND NOT has_table_privilege('authenticated', oid, 'SELECT,INSERT,UPDATE,DELETE') FROM pg_class WHERE oid = 'public.invoice_dash_rup_keeps'::regclass;"), 't', 'keeps: row security on, no API grant');
  assert.equal(meta(KEEP_FN), 't|postgres|{"search_path=public, pg_temp"}|{postgres=X/postgres}', 'keep trigger function: owner only');
  assert.equal(meta(KEPT_NO), 'f|postgres|{"search_path=public, pg_temp"}|{postgres=X/postgres}', '_job_kept_no_epa: owner only');
  const second = apply('candidate.sql');
  assert.notEqual(second.status, 0);
  assert.match(second.output, /JOB_KEPT_NO_EPA_PREFLIGHT: the transfer body is not the reviewed one/);
  console.log('[apply] candidate committed (postflight passed); grants and settings unchanged; a second apply stops at its preflight');

  for (const [k, [sql, [, want]]] of Object.entries(CASES)) {
    const got = okProbe(sql);
    console.log(`[after] ${k}: ${got}`);
    assert.equal(got, want, `after: ${k}`);
  }
  // Control: the same re-save with the keep forgotten loses the Yes and posts no record, as Sol r3 found.
  const control = okProbe(invoiceCase({ products: [Q], extra: `SELECT kx.forget_keeps();
${correctedResavedPosted}`, read: epasAndRecords }));
  console.log(`[after] control, keep forgotten: ${control}`);
  assert.equal(control, `A:4:${DASH}/${R_NEW}(unknown,Caution) | none`, 'without the keep the re-save drops the restricted-use Yes');
  // Control (Sol r4 MED 1): the Yes made at posting, with its keep forgotten before the unpost and re-save, is lost.
  const postedControl = okProbe(invoiceCase({ products: [X], invoice: false, read: epasAndRecords,
    extra: markedAtPostingReposted.replace(`${setEpa(X, R_NEW)}`, `SELECT kx.forget_keeps();
${setEpa(X, R_NEW)}`) }));
  console.log(`[after] control, Yes made at posting and keep forgotten: ${postedControl}`);
  assert.ok(postedControl.endsWith(' | none'), 'without the keep, the re-saved repost writes no restricted-use record');
  const plainAfter = okProbe(plainLine);
  console.log(`[after] an invoice not made from a job: ${plainAfter}`);
  assert.equal(plainAfter, plainBefore, 'an invoice not made from a job fills as before');
  assert.equal(plainAfter, `${NONE_NEW}/${NONE_NEW}(unknown,-)`);

  // Readers: a dash is a number, not blank, to the parent-correction guard and the year-end grouping (both use _epa_norm),
  // and an unregistered number to the restricted-use rule (unknown, never "no").
  assert.equal(scalar("SELECT public._epa_norm(chr(8212)) = chr(8212);"), 't', 'a dash is not blank to _epa_norm');
  assert.equal(scalar(`SELECT rup_status FROM public._invoice_line_rup_facts('${NONE}'::uuid, chr(8212));`), 'unknown', 'a dash reads as an unknown number');
  // Negative controls: each new body is the old one with only the new rule taken out.
  const q = (s) => `$q$${s}$q$`;
  const src = 'replace(prosrc, chr(13), \'\')';
  const keptRead = "COALESCE(NULLIF(btrim(jc.unit), ''), p.unit_size) AS unit_size,\n"
    + "             -- #2341: the EPA number the job kept for this product, else the catalog's. #2457 (Mason 2026-12-01): a product the job\n"
    + "             -- kept with no number gets a dash, however the catalog changed since. \"Not recorded\" and no kept row: the catalog's.\n"
    + "             CASE WHEN public._job_kept_no_epa(p_job_id, jc.product_id) THEN '\u2014'\n"
    + "                  ELSE COALESCE(public._job_kept_epa(p_job_id, jc.product_id), p.epa_registration) END AS epa_registration, p.product_form,";
  const oldRead = "COALESCE(NULLIF(btrim(jc.unit), ''), p.unit_size) AS unit_size,\n"
    + "             -- #2341: the EPA number the job kept for this product, else the catalog's (as before).\n"
    + "             COALESCE(public._job_kept_epa(p_job_id, jc.product_id), p.epa_registration) AS epa_registration, p.product_form,";
  assert.equal(scalar(`SELECT (length(${src}) - length(replace(${src}, ${q(keptRead)}, ''))) / length(${q(keptRead)}) FROM pg_proc WHERE oid = '${IMPL}'::regprocedure;`),
    '2', 'both chemical reads give a dash for a product kept with no number');
  assert.equal(scalar(`SELECT md5(replace(${src}, ${q(keptRead)}, ${q(oldRead)})) FROM pg_proc WHERE oid = '${IMPL}'::regprocedure;`), OLD_IMPL,
    'apart from the EPA read, the transfer body (pricing, payer, split, cost, locks, checks) is byte-for-byte the pinned one');
  const block = "  -- #2457 (Mason 2026-12-01): an invoice made from a job (or a blend ticket's job) that kept this product with no\n"
    + "  -- number: the line gets a dash, as the spray record prints, however the catalog changed since.\n"
    + "  IF EXISTS (SELECT 1 FROM public.invoices i LEFT JOIN public.blend_tickets bt ON bt.id = i.blend_ticket_id\n"
    + "              WHERE i.id = NEW.invoice_id AND public._job_kept_no_epa(COALESCE(i.job_id, bt.job_id), NEW.product_id)) THEN\n"
    + "    NEW.epa_registration := '\u2014';\n    RETURN NEW;\n  END IF;\n";
  assert.equal(scalar(`SELECT md5(replace(${src}, ${q(block)}, '')) FROM pg_proc WHERE oid = '${FILL}'::regprocedure;`), OLD_FILL,
    'apart from the new early return, the line fill is byte-for-byte the pinned one');
  // The capture body in the file is the pinned one plus only the dash-line keep (its read, its write and one variable).
  const capFn = (t) => { const a = t.indexOf("CREATE OR REPLACE FUNCTION public._capture_invoice_line_rup()"); const b = t.indexOf("AS $function$", a) + 13; return t.slice(b, t.indexOf("$function$", b)); };
  const md5 = (t) => createHash("md5").update(t).digest("hex");
  const newCap = capFn(lf(CANDIDATE));
  assert.equal(md5(newCap), NEW_CAPTURE, "the capture body in the file is the one the postflight pins");
  const keepRead = newCap.slice(newCap.indexOf("  -- #2457 (Sol r3): a dash line"), newCap.indexOf("  INSERT INTO public.invoice_line_rup_captures AS c (invoice_item_id, epa_registration, rup_status, signal_word, source)\n  -- #2341"));
  assert.equal(md5(newCap.replace("  v_keep record;\n", "").replace(keepRead, "")), OLD_CAPTURE,
    "apart from the dash-line keep, the capture is byte-for-byte the pinned one");
  console.log('[after] transfer body = pinned body with only the two EPA reads changed; line fill = pinned body plus one early return; capture = pinned body plus the dash-line keep read (the keep is written by its own trigger)');
  // #3033: the queue before and after its own migration.
  const QUEUE = 'public.get_epa_sales_to_check()';
  const queueMeta = meta(QUEUE);
  queueCases(0, 'before');
  stageText('queue.sql', lf(QUEUE_FIX));
  const applied = apply('queue.sql');
  assert.equal(applied.status, 0, applied.output);
  assert.equal(meta(QUEUE), queueMeta, 'queue owner, settings and grants unchanged');
  const again = apply('queue.sql');
  assert.notEqual(again.status, 0);
  assert.match(again.output, /SALES_TO_CHECK_DASH_PREFLIGHT/);
  queueCases(1, 'after');
  // The live smoke chain, against this database.
  const smoke = probe(lf(path.join(ROOT, 'scripts', 'smoke', 'smoke-sales-to-check-dash.sql')));
  assert.match(smoke.output, /SMOKE_PASS_ROLLBACK/, smoke.output);
  console.log('JOB_KEPT_NO_EPA_PROOF_PASS');
  console.log('SALES_TO_CHECK_DASH_PROOF_PASS');
}

try { await main(); }
// Sol r1: never remove a container this run did not create.
finally { if (!KEEP) removeContainer(); }
