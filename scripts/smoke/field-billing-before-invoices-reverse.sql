-- Reverse of 20270502230000_field_billing_before_invoices.sql.
-- Puts back the nine bodies it replaced (copied unchanged from 20270502150000_field_billing_preview.sql and
-- 20270502010000_field_25_lite_usage_and_corrections.sql; md5 checked below) and drops the five functions it added.
-- KEPT: direct writes to job_field_shares stay closed. save_job is the app's only writer, so nothing needs them back; opening
-- them again is an access change of its own (the migration's header has the exact statements).
-- TO APPLY 20270502230000 AGAIN: this file leaves its row in supabase_migrations.schema_migrations, and a replay skips a
-- version that is recorded there. Take out the row with version 20270502230000 first, or give the migration a new version.
-- CHANGES SHOWN: a correction whose only change was a $0 price stops showing "usage changed". 2.5 works a finished correction's
-- answer out again when its receipt has expired, so a Finish retried that late, after this undo, answers false where it first
-- answered true. That is an exception to "the same key returns the first result"; the retry still saves nothing.
-- KEPT too: what corrections and decisions recorded meanwhile. The older comparison ignores the $0 mark they hold.
-- Run it before field-billing-preview-reverse.sql, which refuses while these functions exist.
-- Run as the migration owner (postgres). The file is its own transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF to_regprocedure('public._field_job_bill_basis(uuid)') IS NULL OR to_regprocedure('public._field_job_split_bill(jsonb,uuid)') IS NULL
     OR to_regprocedure('public._field_job_total_reasons(jsonb,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_REVERSE: 20270502230000 is not applied here';
  END IF;
  -- A later migration that changed one of these bodies must be reversed first, or this would overwrite it.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public._field_job_pass_payers(uuid,uuid)', '3210d1a81b8fd87650889524a0b195ec'),
      ('public._field_job_invoice_lines(uuid,uuid)', 'c714dc48e285124d98f54a4db1843b6b'),
      ('public._field_job_ready_reasons(uuid)', '5786828b65d2f860baaa6de779ab0ff0'),
      ('public._field_job_billing_answer(uuid)', '4d357cd01552f90ceb002dc12ec704b8'),
      ('public._field_job_usage_lines(uuid)', '09883d57b0a718c99f0e9a31beb37ec3'),
      ('public._field_job_billable(uuid)', 'a1dede316432a4042faa21e140baef78'),
      ('public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)', '49938c956cd0180431ae7aacfd6989cd'),
      ('public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text)', 'aa0d06cd5ca328289179a3f15ade4403'),
      ('public.choose_field_job_billing(uuid,text,text,uuid,text,text,text,text)', 'ce3dc29beb45a083336e4be2f25ba82f'),
      ('public._field_job_payer_options(uuid)', 'e94a0fd2b128fed0f1d87addb1269687'),
      ('public._field_job_bill_basis(uuid)', '16fbd221f7223ad950f30af885ecff5b'),
      ('public._field_job_split_bill(jsonb,uuid)', '410228fa4ce0c71916a72735c1f29b83'),
      ('public._field_job_open_questions(uuid)', 'b247c8785ef7947b5f52b0f9617164b7'),
      ('public._field_job_total_reasons(jsonb,jsonb)', 'a17834bb71273b1211a66e5e0d06369c')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_REVERSE: a function is not the body 20270502230000 wrote: %. Reverse the later migration first.', v_names;
  END IF;
  -- So must a later function that uses them (PR 2's invoice writer counts on the whole ready list), in any schema. Today's users
  -- are named by signature, so a later overload of one of them counts as later.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_names
    FROM pg_proc p WHERE (p.prosrc || ' ' || coalesce(pg_get_function_sqlbody(p.oid), '')) ~ '_field_job_(payer_options|pass_payers|bill_basis|split_bill|invoice_lines|open_questions|total_reasons|ready_reasons|billing_answer|billable|billable_changed)\M'
     AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['_field_job_pass_payers(uuid,uuid)','_field_job_bill_basis(uuid)','_field_job_invoice_lines(uuid,uuid)',
       '_field_job_open_questions(uuid)','_field_job_ready_reasons(uuid)','_field_job_billing_answer(uuid)','_field_job_correction_result(uuid)',
       'choose_field_job_billing(uuid,text,text,uuid,text,text,text,text)','preview_field_job_invoices(uuid)','get_field_job_usage(uuid)',
       'field_job_billing_ready(uuid)','start_field_job_correction(uuid,text,text)','finish_field_job_correction(uuid,uuid,text)']) AS today(sig)
       WHERE to_regprocedure('public.' || today.sig) = p.oid);
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_REVERSE: a later function uses this calculation: %. Reverse that migration first.', v_names;
  END IF;
END
$reverse_preflight$;

-- From 20270502150000.
CREATE OR REPLACE FUNCTION public._field_job_pass_payers(p_job_id uuid, p_flip_field uuid DEFAULT NULL)
RETURNS TABLE(record_field_id uuid, field_id uuid, spray_day date, acres numeric, customer_id uuid, product_share numeric,
  application_share numeric, source text, version_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH setup AS MATERIALIZED (SELECT * FROM public._field_job_setup_payers(p_job_id)
  ), use_job AS (
    SELECT k.field_id FROM public._field_job_split_picks(p_job_id) k
     WHERE k.usable AND k.picked IS DISTINCT FROM (k.field_id IS NOT DISTINCT FROM p_flip_field)
  )
  SELECT s.* FROM setup s WHERE s.field_id IS NULL OR s.field_id NOT IN (SELECT u.field_id FROM use_job u)
  UNION ALL
  SELECT f.id, f.field_id, COALESCE(r.spray_date, r.application_date), f.applied_acres, js.customer_id,
         js.split_pct::numeric(60,40) / js.total, js.split_pct::numeric(60,40) / js.total, 'job_split', NULL
    FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
    JOIN (SELECT x.field_id, x.customer_id, x.split_pct, sum(x.split_pct) OVER (PARTITION BY x.field_id) AS total
            FROM public.job_field_shares x WHERE x.job_id = p_job_id) js ON js.field_id = f.field_id
   WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
     AND f.field_id IN (SELECT u.field_id FROM use_job u)
$function$;

CREATE OR REPLACE FUNCTION public._field_job_invoice_lines(p_job_id uuid, p_flip_field uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id
  ), pay AS MATERIALIZED (SELECT * FROM public._field_job_pass_payers(p_job_id, p_flip_field)
  ), svc AS MATERIALIZED (SELECT * FROM public._field_job_service_rate(p_job_id)
  ), passes AS (
    SELECT f.id AS record_field_id, f.applied_acres AS acres,
           COALESCE((SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id AND s.applied_acres > 0), 0) AS tank_acres
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
  ), segs AS (
    SELECT s.record_field_id, s.load_id, s.applied_acres AS acres FROM public.job_applied_record_segments s
     WHERE s.applied_acres > 0 AND s.record_field_id IN (SELECT p.record_field_id FROM passes p)
  ), tank_acres AS (
    -- Every job's kept acres on each of this job's tanks, as 2.5 counts them.
    SELECT s.load_id, sum(s.applied_acres) AS acres
      FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
      JOIN public.job_applied_records r ON r.id = f.application_record_id
     WHERE r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0 AND s.load_id IN (SELECT g.load_id FROM segs g)
     GROUP BY s.load_id
  ), used AS MATERIALIZED (SELECT * FROM public._field_job_tank_used(ARRAY(SELECT DISTINCT g.load_id FROM segs g))
  ), u AS (
    SELECT l.product_id, l.customer_supplied AS cs, l.product_name, l.unit,
           CASE WHEN l.customer_supplied THEN sp.quantity ELSE l.billable END AS qty,
           CASE WHEN l.customer_supplied THEN sp.billed_as
                WHEN NOT l.flagged THEN 'planned' WHEN l.billable IS NOT NULL THEN l.decision_choice END AS billed_as,
           CASE WHEN l.customer_supplied THEN 0 ELSE pr.price_cents END AS price,
           CASE WHEN l.customer_supplied THEN 'customer_supplied' ELSE pr.source END AS price_source,
           CASE WHEN NOT l.customer_supplied THEN pr.cost_cents END AS cost,
           COALESCE(pr.source = 'job' AND pr.pick_id IS NULL, false) AS unsaved, COALESCE(pr.no_cost, false) AS no_cost
      FROM public._field_job_usage_lines(p_job_id) l
      LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = l.product_id AND NOT l.customer_supplied
      LEFT JOIN public._field_job_supplied_amounts(p_job_id) sp ON sp.product_id = l.product_id AND l.customer_supplied
  ), lines AS (
    -- A customer-supplied amount too small to print shows 0.0001, never nothing (R7).
    -- An amount or quantity too large to be real is left blank: the job is then not complete and is never billed.
    SELECT 'product' AS kind, u.*, CASE WHEN u.qty * u.price < 1e15 THEN round(round(u.qty, 8) * u.price)::bigint END AS cents,
           CASE WHEN u.qty < 1e11 THEN GREATEST(CASE WHEN u.cs THEN 1 ELSE 0 END, round(round(u.qty, 8) * 10000))::bigint END AS units
      FROM u WHERE u.qty IS NULL OR u.qty > 0
    UNION ALL
    SELECT 'service', NULL, false, svc.service_name, 'ac', svc.acres, 'sprayed', svc.rate_cents, svc.source,
           (SELECT NULLIF(s.cost_per_acre_cents, 0)::bigint FROM public.application_services s WHERE s.id = svc.service_id), false, false,
           CASE WHEN svc.acres * svc.rate_cents < 1e15 THEN round(svc.acres * svc.rate_cents)::bigint END, round(svc.acres * 10000)::bigint
      FROM svc WHERE svc.billed AND svc.acres > 0
  ), acre_weights AS (
    SELECT p.customer_id, sum(p.acres * p.product_share) AS product_acres, sum(p.acres * p.application_share) AS application_acres
      FROM pay p GROUP BY p.customer_id
  ), tank_weights AS (
    SELECT t.product_id, t.customer_supplied AS cs, p.customer_id,
           sum(g.acres::numeric(60,40) * t.used / ta.acres * p.product_share) AS weight
      FROM segs g JOIN tank_acres ta ON ta.load_id = g.load_id JOIN used t ON t.load_id = g.load_id
      JOIN pay p ON p.record_field_id = g.record_field_id
     GROUP BY t.product_id, t.customer_supplied, p.customer_id
  ), by_tank AS (
    -- Acres again when any amount is unknown, a pass has no tank for some of its acres, or no tank held the product.
    SELECT l.product_id, l.cs FROM lines l
     WHERE l.kind = 'product' AND l.billed_as IN ('actual','typed')
       AND NOT EXISTS (SELECT 1 FROM passes p WHERE p.tank_acres <> p.acres)
       AND NOT EXISTS (SELECT 1 FROM used t WHERE t.product_id = l.product_id AND t.customer_supplied = l.cs AND t.used IS NULL)
       AND EXISTS (SELECT 1 FROM tank_weights w WHERE w.product_id = l.product_id AND w.cs = l.cs AND w.weight > 0)
  ), weights AS (
    SELECT l.kind, l.product_id, l.cs, w.customer_id, w.weight
      FROM lines l JOIN by_tank b ON b.product_id = l.product_id AND b.cs = l.cs AND l.kind = 'product'
      JOIN tank_weights w ON w.product_id = l.product_id AND w.cs = l.cs
    UNION ALL
    SELECT l.kind, l.product_id, l.cs, a.customer_id, CASE WHEN l.kind = 'service' THEN a.application_acres ELSE a.product_acres END
      FROM lines l CROSS JOIN acre_weights a
     WHERE l.kind = 'service' OR NOT EXISTS (SELECT 1 FROM by_tank b WHERE b.product_id = l.product_id AND b.cs = l.cs)
  ), shared AS MATERIALIZED (
    SELECT l.kind, l.product_id, l.cs, l.product_name, l.unit, l.billed_as, l.price, l.price_source, x.customer_id, x.cents, x.units
      FROM lines l CROSS JOIN j
      CROSS JOIN LATERAL public._field_job_share_line(
        ARRAY(SELECT w.customer_id FROM weights w WHERE w.kind = l.kind AND w.product_id IS NOT DISTINCT FROM l.product_id AND w.cs = l.cs ORDER BY w.customer_id),
        ARRAY(SELECT w.weight FROM weights w WHERE w.kind = l.kind AND w.product_id IS NOT DISTINCT FROM l.product_id AND w.cs = l.cs ORDER BY w.customer_id),
        j.customer_id, l.cents, l.units) x
     -- A priced line that rounds to no cents is not made.
     WHERE NOT COALESCE(l.price > 0 AND l.cents = 0, false)
  ), done AS (
    SELECT NOT EXISTS (SELECT 1 FROM lines l WHERE l.units IS NULL OR (NOT l.cs AND l.cents IS NULL))
       AND NOT EXISTS (SELECT 1 FROM passes p WHERE NOT EXISTS (SELECT 1 FROM pay y WHERE y.record_field_id = p.record_field_id AND y.product_share > 0)
                         OR NOT EXISTS (SELECT 1 FROM pay y WHERE y.record_field_id = p.record_field_id AND y.application_share > 0)) AS complete
  )
  SELECT jsonb_build_object(
    'complete', d.complete,
    'total_cents', COALESCE((SELECT sum(s.cents) FROM shared s), 0),
    'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'product_id', l.product_id, 'name', l.product_name,
        'customer_supplied', l.cs, 'unit', l.unit, 'quantity', round(l.units / 10000.0, 4), 'billed_as', l.billed_as,
        'unit_price_cents', l.price, 'price_source', l.price_source, 'amount_cents', l.cents,
        'below_cost', CASE WHEN NOT l.unsaved THEN COALESCE(l.price < l.cost, false) END, 'shared_by',
        CASE WHEN EXISTS (SELECT 1 FROM by_tank b WHERE b.product_id = l.product_id AND b.cs = l.cs) THEN 'tank' ELSE 'acres' END)
        ORDER BY l.kind, l.product_name, l.product_id, l.cs) FROM lines l), '[]'::jsonb),
    'payers', COALESCE((SELECT jsonb_agg(jsonb_build_object('customer_id', c.id, 'name', c.farm_name,
        'is_job_customer', c.id = j.customer_id, 'sales_rep_id', c.assigned_sales_rep,
        'sales_rep_name', (SELECT pr.full_name FROM public.profiles pr WHERE pr.id = c.assigned_sales_rep),
        'total_cents', t.cents, 'gets_invoice', CASE WHEN d.complete THEN t.cents > 0 END,
        'fields', (SELECT jsonb_agg(jsonb_build_object('field_id', f.field_id, 'field_name', fl.field_name,
              'acres', round(CASE WHEN EXISTS (SELECT 1 FROM shared v WHERE v.kind = 'service' AND v.customer_id = c.id) THEN f.application_acres ELSE f.product_acres END, 4),
              'product_acres', round(f.product_acres, 4), 'application_acres', round(f.application_acres, 4))
              ORDER BY fl.field_name, f.field_id)
            FROM (SELECT p.field_id, sum(p.acres * p.product_share) AS product_acres, sum(p.acres * p.application_share) AS application_acres
                    FROM pay p WHERE p.customer_id = c.id GROUP BY p.field_id) f LEFT JOIN public.fields fl ON fl.id = f.field_id),
        'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', s.kind, 'product_id', s.product_id, 'name', s.product_name,
              'customer_supplied', s.cs, 'unit', s.unit, 'quantity', round(s.units / 10000.0, 4), 'billed_as', s.billed_as,
              'unit_price_cents', s.price, 'amount_cents', s.cents) ORDER BY s.kind, s.product_name, s.product_id, s.cs)
            FROM shared s WHERE s.customer_id = c.id), '[]'::jsonb))
        ORDER BY (c.id = j.customer_id) DESC, c.farm_name, c.id)
      FROM acre_weights a JOIN public.customers c ON c.id = a.customer_id
      CROSS JOIN LATERAL (SELECT COALESCE(sum(s.cents), 0) AS cents FROM shared s WHERE s.customer_id = c.id) t), '[]'::jsonb),
    'costs', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'product_id', l.product_id, 'unit_cost_cents', l.cost,
        'cost_cents', round(round(l.qty, 8) * l.cost), 'below_cost', COALESCE(l.price < l.cost, false), 'no_cost_item', l.no_cost) ORDER BY l.kind, l.product_name, l.product_id)
        FROM lines l WHERE NOT l.cs), '[]'::jsonb))
    FROM j CROSS JOIN svc CROSS JOIN done d
$function$;

CREATE OR REPLACE FUNCTION public._field_job_ready_reasons(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id), u AS MATERIALIZED (SELECT * FROM public._field_job_usage_lines(p_job_id)),
  p AS (
    -- Only a CRX product that bills something, or whose quantity is not decided yet, has a price or cost question. A changed stock
    -- unit always shows, and in place of the amount question: planned and actual are then in two different units.
    SELECT u.product_id, u.product_name, u.billable, pr.pick_why, pr.cost_cents, pr.status
      FROM u JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = u.product_id
     WHERE NOT u.customer_supplied AND (u.billable > 0 OR u.billable IS NULL)
  )
  SELECT COALESCE(jsonb_agg(x.reason ORDER BY x.ord, x.name), '[]'::jsonb) FROM (
    SELECT 1 AS ord, ''::text AS name, jsonb_build_object('code', 'ALREADY_INVOICED') AS reason
      FROM j WHERE j.invoice_id IS NOT NULL OR j.status = 'invoiced'
    UNION ALL
    SELECT 1, '', jsonb_build_object('code', 'NOT_CLOSED') FROM j WHERE j.status NOT IN ('completed','invoiced')
    UNION ALL
    -- A job ended unsprayed (or emptied by a correction) has nothing to bill on this path.
    SELECT 1, '', jsonb_build_object('code', 'ENDED_UNSPRAYED') FROM j WHERE j.field_ended_unsprayed_at IS NOT NULL
    UNION ALL
    SELECT 2, '', jsonb_build_object('code', 'CORRECTION_OPEN') WHERE public._field_job_open_correction(p_job_id) IS NOT NULL
    UNION ALL
    SELECT 3, u.product_name, jsonb_build_object('code', 'DECISION_NEEDED', 'product_id', u.product_id, 'product_name', u.product_name)
      FROM u WHERE u.flagged AND u.billable IS NULL
       AND NOT EXISTS (SELECT 1 FROM p WHERE p.product_id = u.product_id AND p.status = 'unit_changed' AND NOT u.customer_supplied)
    UNION ALL
    SELECT 4, p.product_name, jsonb_build_object('code', CASE p.status WHEN 'no_price' THEN 'ZERO_PRICE'
        WHEN 'unit_changed' THEN 'UNIT_CHANGED' ELSE 'PRICE_PICK_NEEDED' END, 'product_id', p.product_id, 'product_name', p.product_name)
        || CASE WHEN p.status = 'pick_needed' THEN jsonb_build_object('why', to_jsonb(p.pick_why)) ELSE '{}'::jsonb END
      -- "Is it free?" is asked for a quantity, so it waits for one.
      FROM p WHERE p.status <> 'ok' AND (p.billable IS NOT NULL OR p.status <> 'no_price')
    UNION ALL
    SELECT 5, p.product_name, jsonb_build_object('code', 'COST_MISSING', 'product_id', p.product_id, 'product_name', p.product_name)
      FROM p WHERE p.cost_cents IS NULL
    UNION ALL
    SELECT 6, '', jsonb_build_object('code', 'SERVICE_RATE_NEEDED', 'service_id', s.service_id, 'service_name', s.service_name)
      FROM public._field_job_service_rate(p_job_id) s WHERE s.billed AND s.acres > 0 AND s.rate_cents IS NULL
    UNION ALL
    -- A sprayed field nobody would pay for: never billed to a guess.
    SELECT DISTINCT 7, COALESCE(fl.field_name, ''), jsonb_build_object('code', 'FIELD_PAYER_MISSING', 'field_id', f.field_id, 'field_name', fl.field_name)
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
      LEFT JOIN public.fields fl ON fl.id = f.field_id
      LEFT JOIN (SELECT y.record_field_id, sum(y.product_share) AS ps, sum(y.application_share) AS aps
                   FROM public._field_job_pass_payers(p_job_id) y GROUP BY y.record_field_id) y ON y.record_field_id = f.id
     WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0
       AND (COALESCE(y.ps, 0) = 0 OR COALESCE(y.aps, 0) = 0)
    UNION ALL
    SELECT 8, u.product_name, jsonb_build_object('code', 'AMOUNT_NOT_SETTLED', 'product_id', u.product_id, 'product_name', u.product_name)
      FROM u JOIN public._field_job_supplied_amounts(p_job_id) s ON s.product_id = u.product_id WHERE u.customer_supplied AND s.quantity IS NULL
  ) x
$function$;

CREATE OR REPLACE FUNCTION public._field_job_billing_answer(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_calc jsonb; v_answer jsonb; v_reasons jsonb; v_behind jsonb;
BEGIN
  SELECT * INTO v_job FROM public.jobs WHERE id = p_job_id;
  v_calc := public._field_job_invoice_lines(p_job_id);
  v_reasons := public._field_job_ready_reasons(p_job_id);
  IF v_reasons = '[]'::jsonb AND (v_calc->>'complete')::boolean AND (v_calc->>'total_cents')::bigint = 0 THEN
    v_reasons := jsonb_build_array(jsonb_build_object('code', 'NOTHING_TO_BILL'));
  ELSIF NOT (v_calc->>'complete')::boolean THEN
    -- Beside the reasons above, each line whose own question is not already listed: an impossible amount. Never ready.
    v_reasons := v_reasons || COALESCE((SELECT jsonb_agg(jsonb_build_object('code', 'AMOUNT_NOT_SETTLED', 'product_id', l->'product_id', 'product_name', l->'name')
          ORDER BY l->>'name', l->>'product_id', l->>'customer_supplied')
      FROM jsonb_array_elements(v_calc->'lines') l
     WHERE (l->>'quantity' IS NULL OR (l->>'amount_cents' IS NULL AND NOT (l->>'customer_supplied')::boolean))
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_reasons) r
         WHERE (l->>'kind' = 'service' AND r->>'code' = 'SERVICE_RATE_NEEDED')
            OR (r->>'product_id' = l->>'product_id' AND CASE WHEN (l->>'customer_supplied')::boolean THEN r->>'code' = 'AMOUNT_NOT_SETTLED'
              ELSE r->>'code' IN ('DECISION_NEEDED','ZERO_PRICE','PRICE_PICK_NEEDED','UNIT_CHANGED') END))), '[]'::jsonb);
    IF v_reasons = '[]'::jsonb THEN v_reasons := jsonb_build_array(jsonb_build_object('code', 'AMOUNT_NOT_SETTLED')); END IF;
  END IF;

  SELECT v_calc || jsonb_build_object(
    'job_id', v_job.id, 'job_number', v_job.job_number, 'status', v_job.status, 'job_customer_id', v_job.customer_id,
    'first_spray_day', public._field_job_first_spray_day(p_job_id),
    'ready', v_reasons = '[]'::jsonb, 'reasons', v_reasons,
    'prices', COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', pr.product_id, 'product_name', p.product_name,
        'status', pr.status, 'price_cents', pr.price_cents, 'source', pr.source, 'source_quote_number', pr.source_quote_number,
        'pick_why', to_jsonb(pr.pick_why), 'price_day', pr.price_day, 'unit', pr.stock_unit,
        'pick', CASE WHEN pr.pick_id IS NOT NULL THEN jsonb_build_object('id', pr.pick_id, 'reason', pr.pick_reason, 'by', pr.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = pr.picked_by), 'at', pr.picked_at) END,
        'pick_lapsed', pr.pick_lapsed,
        'options', COALESCE((SELECT jsonb_agg(jsonb_build_object('source', o.source, 'quote_id', o.quote_id, 'quote_number', o.quote_number,
              'quote_was_sent', o.quote_was_sent, 'listed_cents', o.listed_cents, 'listed_unit', o.listed_unit, 'price_cents', o.price_cents)
              ORDER BY o.source, o.quote_number, o.listed_cents, o.listed_unit)
            FROM public._field_job_price_options(p_job_id) o WHERE o.product_id = pr.product_id), '[]'::jsonb))
        ORDER BY p.product_name, pr.product_id)
      FROM public._field_job_prices(p_job_id) pr JOIN public.products p ON p.id = pr.product_id), '[]'::jsonb),
    'service', (SELECT jsonb_build_object('service_id', s.service_id, 'name', s.service_name, 'billed', s.billed, 'acres', s.acres,
        'stored_rate_cents', s.stored_cents, 'rate_cents', s.rate_cents, 'source', s.source,
        'pick', CASE WHEN s.pick_id IS NOT NULL THEN jsonb_build_object('id', s.pick_id, 'reason', s.pick_reason, 'by', s.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = s.picked_by), 'at', s.picked_at) END,
        'pick_lapsed', s.pick_lapsed) FROM public._field_job_service_rate(p_job_id) s WHERE s.service_id IS NOT NULL),
    -- Fields whose saved job split differs from Field Setup, with each payer's dollars both ways, and any split pick, in use or lapsed.
    'splits', COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', k.field_id, 'field_name', fl.field_name,
        'using', CASE WHEN k.picked THEN 'job_split' ELSE 'field_setup' END, 'differs', k.differs, 'can_use_job_split', k.usable,
        'pick', CASE WHEN k.pick_id IS NOT NULL THEN jsonb_build_object('id', k.pick_id, 'reason', k.pick_reason, 'by', k.picked_by,
            'by_name', (SELECT f.full_name FROM public.profiles f WHERE f.id = k.picked_by), 'at', k.picked_at) END,
        'pick_lapsed', k.pick_lapsed,
        'job_split', COALESCE((SELECT jsonb_agg(jsonb_build_object('customer_id', s.customer_id, 'name', c.farm_name, 'percent', s.split_pct)
              ORDER BY c.farm_name, s.customer_id) FROM public.job_field_shares s JOIN public.customers c ON c.id = s.customer_id
             WHERE s.job_id = p_job_id AND s.field_id = k.field_id), '[]'::jsonb),
        'field_setup', COALESCE((SELECT jsonb_agg(jsonb_build_object('spray_day', s.spray_day, 'customer_id', s.customer_id, 'name', c.farm_name,
              'product_percent', round(s.product_share * 100, 6), 'application_percent', round(s.application_share * 100, 6), 'source', s.source)
              ORDER BY s.spray_day, c.farm_name, s.customer_id, s.source, s.product_share, s.application_share)
            FROM (SELECT DISTINCT y.spray_day, y.customer_id, y.product_share, y.application_share, y.source
                    FROM public._field_job_setup_payers(p_job_id) y WHERE y.field_id = k.field_id) s
            JOIN public.customers c ON c.id = s.customer_id), '[]'::jsonb),
        'payer_totals', (SELECT jsonb_agg(jsonb_build_object('customer_id', e->'customer_id', 'name', e->'name', 'total_cents', e->'total_cents'))
            FROM jsonb_array_elements(v_calc->'payers') e),
        'payer_totals_other', CASE WHEN k.usable THEN (SELECT jsonb_agg(jsonb_build_object('customer_id', e->'customer_id', 'name', e->'name',
              'total_cents', e->'total_cents'))
            FROM jsonb_array_elements(public._field_job_invoice_lines(p_job_id, k.field_id)->'payers') e) END)
        ORDER BY fl.field_name, k.field_id)
      FROM public._field_job_split_picks(p_job_id) k JOIN public.fields fl ON fl.id = k.field_id
     WHERE k.differs OR k.picked OR k.pick_lapsed), '[]'::jsonb)
  ) INTO v_answer;

  -- No cost goes into the fingerprint, only a mark that moves when one changes: a rep who holds the rest of the answer
  -- could otherwise work the cost out from it.
  SELECT jsonb_build_object(
    'job', jsonb_build_object('customer', v_job.customer_id, 'commission', v_job.commission_split, 'service', v_job.application_service_id,
      'bills', v_job.application_service_bills_customer,
      'service_version', (SELECT s.updated_at FROM public.application_services s WHERE s.id = v_job.application_service_id)),
    'passes', (SELECT jsonb_agg(jsonb_build_array(r.id, r.entry_version, COALESCE(r.spray_date, r.application_date), f.id, f.field_id, f.applied_acres,
          (SELECT jsonb_agg(jsonb_build_array(s.load_id, s.applied_acres) ORDER BY s.load_id, s.applied_acres)
             FROM public.job_applied_record_segments s WHERE s.record_field_id = f.id)) ORDER BY r.id, f.id)
        FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id = r.id
       WHERE r.job_id = p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres > 0),
    'tanks', (SELECT jsonb_agg(jsonb_build_array(l.id, l.current_revision_id, l.finished_gallons, l.carried_in_gallons, l.leftover_gallons,
          l.leftover_disposition, (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.product_id, t.customer_supplied) FROM public._field_job_tank_used(ARRAY[l.id]) t),
          (SELECT sum(s.applied_acres) FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
             JOIN public.job_applied_records r ON r.id = f.application_record_id
            WHERE s.load_id = l.id AND r.review_decision IS DISTINCT FROM 'removed' AND s.applied_acres > 0)) ORDER BY l.id)
        FROM public.field_loads l WHERE l.id IN (SELECT lj.load_id FROM public.field_load_jobs lj WHERE lj.job_id = p_job_id)),
    -- Tanks carried into those, up the chain: any fix to one refuses an old screen too.
    'carried', (WITH RECURSIVE chain(load_id, depth) AS (
        SELECT lj.load_id, 0 FROM public.field_load_jobs lj WHERE lj.job_id = p_job_id
        UNION
        SELECT l.carried_in_from_load_id, chain.depth + 1 FROM chain JOIN public.field_loads l ON l.id = chain.load_id
         WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0 AND chain.depth < 100)
      SELECT jsonb_agg(DISTINCT jsonb_build_array(l.id, l.current_revision_id)) FROM chain JOIN public.field_loads l ON l.id = chain.load_id WHERE chain.depth > 0),
    'products', (SELECT jsonb_agg(jsonb_build_array(u.product_id, u.customer_supplied, u.state, u.billable, p.pricing_version, p.inventory_unit)
          ORDER BY u.product_id, u.customer_supplied)
        FROM public._field_job_usage_lines(p_job_id) u JOIN public.products p ON p.id = u.product_id),
    'payers', (SELECT jsonb_agg(jsonb_build_array(y.record_field_id, y.customer_id, y.version_id, y.product_share, y.application_share,
          c.default_commission_split) ORDER BY y.record_field_id, y.customer_id)
        FROM public._field_job_pass_payers(p_job_id) y JOIN public.customers c ON c.id = y.customer_id),
    'field_setup', (SELECT jsonb_agg(jsonb_build_array(y.record_field_id, y.customer_id, y.version_id, y.product_share, y.application_share)
          ORDER BY y.record_field_id, y.customer_id) FROM public._field_job_setup_payers(p_job_id) y),
    -- Every pick ever saved: one put back to automatic still moves the state.
    'picks', (SELECT jsonb_agg(c.id ORDER BY c.id) FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id),
    'job_splits', (SELECT jsonb_agg(jsonb_build_array(k.field_id, k.basis, k.picked) ORDER BY k.field_id) FROM public._field_job_split_picks(p_job_id) k)
  ) INTO v_behind;
  RETURN v_answer || jsonb_build_object('state', md5((v_answer - 'costs')::text || v_behind::text));
END;
$function$;

CREATE OR REPLACE FUNCTION public.choose_field_job_billing(p_job_id uuid, p_state text, p_kind text, p_target_id uuid, p_value text,
  p_reason text DEFAULT NULL, p_idempotency_key text DEFAULT NULL, p_source text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
  v_from text:=lower(NULLIF(btrim(p_source),'')); v_row public.field_job_billing_choices%ROWTYPE; v_value text:=btrim(p_value); v_reason text:=CASE WHEN p_reason ~ '[[:alnum:]]' THEN btrim(p_reason) END;
  v_choice text; v_cents bigint; v_source text; v_quote text; v_price record; v_service record; v_split record;
  v_day date; v_unit text; v_service_id uuid; v_basis text; v_quantity numeric; v_found boolean;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before choosing a price.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR NULLIF(btrim(p_state),'') IS NULL OR p_kind IS NULL OR p_kind NOT IN ('price','service_rate','split')
     OR (p_kind='service_rate') IS DISTINCT FROM (p_target_id IS NULL) THEN
    RAISE EXCEPTION 'FIELD_BILLING_INVALID: Job, the shown state, and what is being chosen are required.';
  END IF;
  IF char_length(v_reason)>500 THEN RAISE EXCEPTION 'FIELD_BILLING_INVALID: Keep the reason to 500 characters.'; END IF;
  v_choice:=CASE WHEN v_value='auto' THEN 'auto' WHEN p_kind='split' AND v_value='job_split' THEN 'job_split'
                 WHEN p_kind<>'split' AND v_value ~ '^[0-9]{1,10}$' THEN 'amount' END;
  IF v_choice IS NULL THEN RAISE EXCEPTION 'FIELD_BILLING_VALUE_INVALID: Enter a price of zero or more in whole cents, or choose one that is listed.'; END IF;
  IF v_choice='amount' THEN v_cents:=v_value::bigint; END IF;
  IF v_from IS NOT NULL AND v_choice<>'amount' THEN
    RAISE EXCEPTION 'FIELD_BILLING_INVALID: Only a listed price or rate has a source.';
  END IF;
  -- Read gate only before the retry checks, as 2.5's office actions do.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'state',btrim(p_state),
    'kind',p_kind,'target_id',p_target_id,'value',CASE WHEN v_choice='amount' THEN v_cents::text ELSE v_value END,'reason',v_reason,'source',v_from));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'choose_field_job_billing',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'choose_field_job_billing',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  -- The key kept on the row: a retry after the shared receipt expired returns the first result. The fingerprint holds the person.
  SELECT * INTO v_row FROM public.field_job_billing_choices c WHERE c.idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_row.request_fingerprint IS DISTINCT FROM v_fp OR v_row.job_id<>p_job_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different choice';
    END IF;
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'kind',v_row.kind,'target_id',COALESCE(v_row.product_id,v_row.field_id),
      'choice_id',v_row.id,'choice',v_row.choice,'value_cents',v_row.value_cents,'source',v_row.source);
  END IF;
  -- Nor may a key 2.5 kept for a quantity, or for a $0 confirmed before this file, save a different action.
  IF EXISTS (SELECT 1 FROM public.field_job_billing_decisions b WHERE b.idempotency_key=p_idempotency_key) THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different choice';
  END IF;
  -- Access can change while waiting on the lock: check again now that it is held.
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  IF public._field_job_is_invoiced(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_BILLING_INVOICED: This job is already invoiced. Send its invoices back before changing what it bills.';
  END IF;
  IF v_job.status<>'completed' THEN RAISE EXCEPTION 'FIELD_USAGE_JOB_NOT_CLOSED: Close the job before choosing what to bill.'; END IF;
  -- What the pick is stored against is read before the check: a change after this read fails the check (another job's pass on a
  -- shared tank can change this job's quantity without its lock), and a change after the check makes the pick lapse.
  IF p_kind='price' THEN
    SELECT * INTO v_price FROM public._field_job_prices(p_job_id) pr WHERE pr.product_id=p_target_id;
    v_found:=FOUND;
    IF v_cents=0 THEN
      SELECT b.billable INTO v_quantity FROM public._field_job_billed_quantities(p_job_id) b WHERE b.product_id=p_target_id AND NOT b.cs;
    END IF;
  ELSIF p_kind='service_rate' THEN
    SELECT * INTO v_service FROM public._field_job_service_rate(p_job_id);
  ELSE
    SELECT * INTO v_split FROM public._field_job_split_picks(p_job_id) k WHERE k.field_id=p_target_id;
    v_found:=FOUND;
  END IF;
  -- A quote or list price edited after this check is the same as one edited just after the pick: a pick keeps its price.
  IF public._field_job_billing_answer(p_job_id)->>'state' IS DISTINCT FROM btrim(p_state) THEN
    RAISE EXCEPTION 'FIELD_BILLING_CHANGED: Something on this job changed. Review it again.';
  END IF;

  IF p_kind='price' THEN
    IF NOT v_found THEN RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: This product is not one CRX bills on this job.'; END IF;
    -- Only a price above $0 is refused, in the words Mason accepted for reps (2026-12-21); $0 and 'auto' answer as for any product.
    IF v_price.no_cost AND v_cents>0 THEN RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: This product is always given at $0.'; END IF;
    IF v_price.status='unit_changed' THEN
      RAISE EXCEPTION 'FIELD_BILLING_UNIT_CHANGED: This product''s stock unit is not the one its price and tank amounts were recorded in. Put the unit back first; if only a tank differs, correct the tank.';
    END IF;
    -- A $0 price is for a quantity (R8), so the quantity comes first.
    IF v_cents=0 AND v_quantity IS NULL THEN
      RAISE EXCEPTION 'FIELD_BILLING_QUANTITY_FIRST: Choose the amount to bill for this product first, then its $0 price.';
    END IF;
    v_day:=v_price.price_day; v_unit:=v_price.stock_unit;
    IF v_from IS NOT NULL THEN
      SELECT o.source,o.quote_number INTO v_source,v_quote FROM public._field_job_price_options(p_job_id) o
       WHERE o.product_id=p_target_id AND v_from=COALESCE(o.quote_id::text,o.source)
         AND (o.price_cents=v_cents OR (v_cents=0 AND o.listed_cents=0)) LIMIT 1;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: That price is not one this job lists for the product.';
      END IF;
    END IF;
  ELSIF p_kind='service_rate' THEN
    IF NOT COALESCE(v_service.billed,false) THEN RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: This job has no service to bill.'; END IF;
    v_day:=v_service.first_spray_day; v_service_id:=v_service.service_id;
    IF v_from IS NOT NULL THEN
      IF v_from<>'spray_day' OR v_cents IS DISTINCT FROM v_service.stored_cents THEN
        RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: That rate is not the one stored for this job.';
      END IF;
      v_source:=v_from;
    END IF;
  ELSE
    IF NOT v_found THEN RAISE EXCEPTION 'FIELD_BILLING_TARGET_INVALID: This job has no split of its own for that field.'; END IF;
    IF v_choice='job_split' AND NOT v_split.usable THEN
      RAISE EXCEPTION 'FIELD_BILLING_SPLIT_NOT_100: The job''s split for that field does not total 100%%.';
    END IF;
    v_basis:=v_split.basis;
  END IF;
  IF v_choice='amount' THEN
    v_source:=COALESCE(v_source,'typed');
    IF (v_source='typed' OR v_cents=0) AND v_reason IS NULL THEN
      RAISE EXCEPTION 'FIELD_BILLING_REASON_REQUIRED: Enter a reason for a typed price or a price of $0.';
    END IF;
  END IF;
  INSERT INTO public.field_job_billing_choices(job_id,kind,product_id,field_id,choice,value_cents,source,source_quote_number,
      customer_id,price_day,stock_unit,quantity,service_id,split_basis,reason,decided_by,idempotency_key,request_fingerprint)
    VALUES(p_job_id,p_kind,CASE WHEN p_kind='price' THEN p_target_id END,CASE WHEN p_kind='split' THEN p_target_id END,v_choice,v_cents,
      v_source,CASE WHEN v_source='quote' THEN v_quote END,v_job.customer_id,v_day,v_unit,v_quantity,v_service_id,v_basis,v_reason,v_actor,p_idempotency_key,v_fp)
    RETURNING * INTO v_row;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'kind',p_kind,'target_id',p_target_id,
    'choice_id',v_row.id,'choice',v_choice,'value_cents',v_cents,'source',v_source);
  PERFORM public.save_idempotency(p_idempotency_key,'choose_field_job_billing',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'choose_field_job_billing',v_fp);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._field_job_usage_lines(p_job_id uuid)
RETURNS TABLE(product_id uuid, customer_supplied boolean, product_name text, unit text, planned numeric, actual numeric,
  flagged boolean, flag_reason text, decision_id uuid, decision_choice text, decision_quantity numeric,
  decision_reason text, decided_by uuid, decided_at timestamptz, decision_current boolean, billable numeric,
  has_price boolean, zero_price_confirmed boolean, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT l.product_id, l.cs, p.product_name, p.inventory_unit, l.planned, l.actual, l.flagged,
         CASE WHEN NOT l.flagged THEN NULL WHEN l.planned IS NULL THEN 'planned_unknown' WHEN l.actual IS NULL THEN 'actual_unknown'
              WHEN l.planned = 0 THEN 'not_planned' ELSE 'off_plan' END,
         l.dec_id, l.choice, l.dec_qty, l.dec_reason, l.dec_by, l.dec_at, l.is_current, l.billable,
         COALESCE(pr.no_cost OR pr.status IN ('pick_needed','unit_changed') OR pr.price_cents > 0, false),
         COALESCE(pr.status = 'ok' AND NOT pr.no_cost AND pr.price_cents = 0 AND l.billable IS NOT NULL, false),
         md5(concat_ws('|', l.product_id::text, l.cs::text, COALESCE(l.planned::text, '-'), COALESCE(l.actual::text, '-'), COALESCE(l.dec_id::text, '-'),
           COALESCE(pr.price_day::text, '-'), (SELECT j.customer_id::text FROM public.jobs j WHERE j.id = p_job_id), COALESCE(p.inventory_unit, '-'),
           COALESCE((SELECT c.id::text FROM public.field_job_billing_choices c WHERE c.job_id = p_job_id AND c.kind = 'price' AND c.product_id = l.product_id
             AND NOT l.cs ORDER BY c.decided_at DESC, c.id DESC LIMIT 1), '-')))
    FROM public._field_job_billed_quantities(p_job_id) l JOIN public.products p ON p.id = l.product_id
    LEFT JOIN public._field_job_prices(p_job_id) pr ON pr.product_id = l.product_id AND NOT l.cs
   ORDER BY p.product_name, l.product_id, l.cs
$function$;

-- From 20270502010000.
CREATE OR REPLACE FUNCTION public._field_job_billable(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', u.product_id, 'product_name', u.product_name,
    'unit', u.unit, 'billable', u.billable) ORDER BY u.product_name, u.product_id), '[]'::jsonb)
    FROM public._field_job_usage_lines(p_job_id) u WHERE NOT u.customer_supplied
$function$;

CREATE OR REPLACE FUNCTION public._field_job_billable_changed(p_before jsonb, p_after jsonb, p_acres_before jsonb, p_acres_after jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  SELECT p_after IS NOT NULL AND p_acres_after IS NOT NULL AND (
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',e->'product_id','billable',e->'billable') ORDER BY e->>'product_id'),'[]'::jsonb)
       FROM jsonb_array_elements(COALESCE(p_before,'[]'::jsonb)) e)
    IS DISTINCT FROM
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',e->'product_id','billable',e->'billable') ORDER BY e->>'product_id'),'[]'::jsonb)
       FROM jsonb_array_elements(p_after) e)
    OR COALESCE(p_acres_before,'[]'::jsonb) IS DISTINCT FROM p_acres_after)
$function$;

CREATE OR REPLACE FUNCTION public.decide_field_job_product(p_job_id uuid, p_product_id uuid, p_choice text, p_state text,
  p_quantity numeric DEFAULT NULL, p_reason text DEFAULT NULL, p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_line record;
  v_quantity numeric; v_row public.field_job_billing_decisions%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before deciding a product.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR p_product_id IS NULL OR NULLIF(btrim(p_state),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_USAGE_INVALID: Job, product and the shown state are required.';
  END IF;
  IF p_choice IS NULL OR p_choice NOT IN ('planned','actual','typed') THEN RAISE EXCEPTION 'FIELD_USAGE_CHOICE_INVALID: Choose planned, actual or a typed amount.'; END IF;
  IF p_choice='typed' THEN
    IF p_quantity IS NULL OR p_quantity<0 OR p_quantity::text IN ('NaN','Infinity','-Infinity') OR p_quantity<>round(p_quantity,4) THEN
      RAISE EXCEPTION 'FIELD_USAGE_QUANTITY_INVALID: Enter an amount of zero or more with at most 4 decimals.';
    END IF;
    IF NULLIF(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'FIELD_USAGE_REASON_REQUIRED: Enter a reason for a typed amount.'; END IF;
  ELSIF p_quantity IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_USAGE_QUANTITY_INVALID: Only a typed amount takes a quantity.';
  END IF;
  -- Read gate only before the retry checks: a retry whose job was invoiced meanwhile still gets its saved result (Luna r2).
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'product_id',p_product_id,
    'choice',p_choice,'state',btrim(p_state),'quantity',p_quantity,'reason',NULLIF(btrim(p_reason),'')));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'decide_field_job_product',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'decide_field_job_product',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  -- The key kept on the row: a retry after the shared receipt expired returns the first result.
  SELECT * INTO v_row FROM public.field_job_billing_decisions b
   WHERE b.decided_by=v_actor AND b.kind='quantity' AND b.idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_row.request_fingerprint IS DISTINCT FROM v_fp OR v_row.job_id<>p_job_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different decision';
    END IF;
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'product_id',v_row.product_id,'decision_id',v_row.id,
      'choice',v_row.choice,'quantity',v_row.quantity);
  END IF;
  -- Access can change while waiting on the lock: check again now that it is held.
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  IF v_job.status NOT IN ('completed','invoiced') THEN RAISE EXCEPTION 'FIELD_USAGE_JOB_NOT_CLOSED: Close the job before deciding what to bill.'; END IF;
  IF public._field_job_is_invoiced(p_job_id) AND public._field_job_open_correction(p_job_id) IS NULL THEN
    -- Sol r2: on an invoiced job a bill change goes through a correction, so it shows as "usage changed".
    RAISE EXCEPTION 'FIELD_CORRECTION_REQUIRED: This job is invoiced. Start a correction to change what it bills.';
  END IF;
  SELECT * INTO v_line FROM public._field_job_usage_lines(p_job_id) u WHERE u.product_id=p_product_id AND NOT u.customer_supplied;
  IF NOT FOUND OR NOT v_line.flagged THEN RAISE EXCEPTION 'FIELD_USAGE_NOT_FLAGGED: This product is within 5%% of plan and bills its planned amount.'; END IF;
  IF v_line.state IS DISTINCT FROM btrim(p_state) THEN RAISE EXCEPTION 'FIELD_USAGE_CHANGED: This product''s amounts changed. Reload the job.'; END IF;
  IF p_choice='planned' THEN
    IF v_line.planned IS NULL THEN RAISE EXCEPTION 'FIELD_USAGE_UNKNOWN: The planned amount is unknown. Type the amount instead.'; END IF;
    v_quantity:=v_line.planned;
  ELSIF p_choice='actual' THEN
    IF v_line.actual IS NULL THEN RAISE EXCEPTION 'FIELD_USAGE_UNKNOWN: The actual amount is unknown. Type the amount instead.'; END IF;
    v_quantity:=v_line.actual;
  ELSE
    v_quantity:=p_quantity;
  END IF;
  INSERT INTO public.field_job_billing_decisions(job_id,product_id,kind,choice,quantity,unit,planned_basis,actual_basis,reason,
      decided_by,idempotency_key,request_fingerprint)
    VALUES(p_job_id,p_product_id,'quantity',p_choice,v_quantity,v_line.unit,v_line.planned,v_line.actual,NULLIF(btrim(p_reason),''),
      v_actor,p_idempotency_key,v_fp)
    RETURNING * INTO v_row;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'product_id',p_product_id,'decision_id',v_row.id,
    'choice',p_choice,'quantity',v_quantity);
  PERFORM public.save_idempotency(p_idempotency_key,'decide_field_job_product',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'decide_field_job_product',v_fp);
  RETURN v_result;
END;
$function$;

DROP INDEX public.field_job_billing_decisions_key_idx;
DROP FUNCTION public._field_job_split_bill(jsonb,uuid);
DROP FUNCTION public._field_job_bill_basis(uuid);
DROP FUNCTION public._field_job_payer_options(uuid);
DROP FUNCTION public._field_job_open_questions(uuid);
DROP FUNCTION public._field_job_total_reasons(jsonb,jsonb);

DO $reverse_postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public._field_job_pass_payers(uuid,uuid)', '3bf6b2978b27792554ae557b78b42382'),
      ('public._field_job_invoice_lines(uuid,uuid)', 'bffaf675f724d1c06dd35cf2ecd4202e'),
      ('public._field_job_ready_reasons(uuid)', 'b247c8785ef7947b5f52b0f9617164b7'),
      ('public._field_job_billing_answer(uuid)', 'ae511d4ea43cdaf6f83fe47d42fba4dd'),
      ('public._field_job_usage_lines(uuid)', '8d0c3e9e93199d6233e6fe26c7525ca8'),
      ('public._field_job_billable(uuid)', 'b87cc8348e53523133b3c8057492afed'),
      ('public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)', 'a7578d6c81f4afb0f2cc57dbbad92e98'),
      ('public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text)', '3704ae3fd9e25a0c21e7b56a33c429bf'),
      ('public.choose_field_job_billing(uuid,text,text,uuid,text,text,text,text)', 'd4ea1df5e0d1c9409387331a61d7e3ff')
    ) AS pin(sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_2_REVERSE: a restored function is not the earlier body: %', v_names;
  END IF;
END
$reverse_postflight$;

COMMIT;
