-- Reverse of 20270502150000_field_billing_preview.sql (field job billing, PR 1: the math and the preview).
-- Puts back the three Field 2.5 bodies it replaced (copied unchanged from
-- 20270502010000_field_25_lite_usage_and_corrections.sql; md5 checked below) and drops the functions it added.
-- KEPT: field_job_billing_choices and its rows (who picked which price, when and why is audit data) and
-- the snapshots' price_unit and customer_id with the two triggers that fill them. Applying the preview again needs a new migration.
-- After this, a $0 price confirmed through the replaced button no longer counts: 2.5 asks for it again, so a bill can
-- wait but never goes out at $0 unseen. (A retry of such a confirmation within its day still returns its first result; the
-- product asks all the same.) Run it before field-25-lite-reverse.sql.
-- Run as the migration owner (postgres). The file is its own transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $reverse_preflight$
BEGIN
  IF to_regclass('public.field_job_billing_choices') IS NULL OR to_regprocedure('public.preview_field_job_invoices(uuid)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_REVERSE: 20270502150000 is not applied here';
  END IF;
  -- Replace only the bodies this file reverses; a later migration that changed one, or that bills from the
  -- calculation, must be reversed first.
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_usage_lines(uuid)'::regprocedure) <> '8d0c3e9e93199d6233e6fe26c7525ca8'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_ready_reasons(uuid)'::regprocedure) <> 'b247c8785ef7947b5f52b0f9617164b7'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.confirm_field_job_zero_price(uuid,uuid,text,text,text)'::regprocedure) <> '8bdb8c8ed546f594201c6329cc4a899f' THEN
    RAISE EXCEPTION 'FIELD_BILLING_REVERSE: a function this file restores is not the body it reverses (changed by a later migration?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
       AND p.prosrc ~ '(preview_field_job_invoices|choose_field_job_billing|_field_job_(invoice_lines|billing_answer|pass_payers|setup_payers|split_picks|share_line|prices|price_options|stock_price|service_rate|first_spray_day|tank_unit_changed|supplied_amounts|billed_quantities))\M'
       AND p.proname NOT IN ('_field_job_prices','_field_job_service_rate','_field_job_pass_payers','_field_job_split_picks',
         '_field_job_setup_payers','_field_job_share_line','_field_job_price_options','_field_job_stock_price','_field_job_first_spray_day',
         '_field_job_invoice_lines','_field_job_billing_answer','_field_job_usage_lines','_field_job_ready_reasons',
         '_field_job_tank_unit_changed','_field_job_supplied_amounts','_field_job_billed_quantities','preview_field_job_invoices','choose_field_job_billing','confirm_field_job_zero_price')) THEN
    RAISE EXCEPTION 'FIELD_BILLING_REVERSE: a later function uses this calculation. Reverse that migration first.';
  END IF;
END
$reverse_preflight$;

CREATE OR REPLACE FUNCTION public._field_job_usage_lines(p_job_id uuid)
RETURNS TABLE(product_id uuid, customer_supplied boolean, product_name text, unit text, planned numeric, actual numeric,
  flagged boolean, flag_reason text, decision_id uuid, decision_choice text, decision_quantity numeric,
  decision_reason text, decided_by uuid, decided_at timestamptz, decision_current boolean, billable numeric,
  has_price boolean, zero_price_confirmed boolean, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH agg AS (
    SELECT d.product_id, d.customer_supplied AS cs,
           CASE WHEN bool_and(d.planned_known) THEN sum(d.planned) END AS planned,
           CASE WHEN bool_and(d.actual_known) THEN sum(d.actual) END AS actual
      FROM public._field_job_usage_detail(p_job_id) d GROUP BY d.product_id, d.customer_supplied
  ), f AS (
    SELECT a.*, (NOT a.cs AND (a.planned IS NULL OR a.actual IS NULL OR (a.planned = 0 AND a.actual > 0)
             -- Compared at 10 places: per-tank shares are divisions, and their rounding must not tip a product exactly
             -- 5% off into a flag (Sol r2).
             OR (a.planned > 0 AND round(abs(a.actual - a.planned), 10) > round(a.planned * 0.05, 10)))) AS flagged
      FROM agg a
  ), dec AS (
    SELECT DISTINCT ON (b.product_id) b.* FROM public.field_job_billing_decisions b
     WHERE b.job_id = p_job_id AND b.kind = 'quantity' ORDER BY b.product_id, b.decided_at DESC, b.id DESC
  ), lines AS (
    SELECT f.*, dec.id AS dec_id, dec.choice, dec.quantity AS dec_qty, dec.reason AS dec_reason, dec.decided_by AS dec_by,
           dec.decided_at AS dec_at,
           (dec.id IS NOT NULL AND dec.planned_basis IS NOT DISTINCT FROM f.planned AND dec.actual_basis IS NOT DISTINCT FROM f.actual) AS current
      FROM f LEFT JOIN dec ON dec.product_id = f.product_id AND NOT f.cs
  ), billed AS (
    SELECT l.*, CASE WHEN l.cs THEN 0 WHEN NOT l.flagged THEN l.planned WHEN l.current THEN l.dec_qty END AS billable
      FROM lines l
  )
  SELECT l.product_id, l.cs, p.product_name, p.inventory_unit, l.planned, l.actual, l.flagged,
         CASE WHEN NOT l.flagged THEN NULL WHEN l.planned IS NULL THEN 'planned_unknown' WHEN l.actual IS NULL THEN 'actual_unknown'
              WHEN l.planned = 0 THEN 'not_planned' ELSE 'off_plan' END,
         l.dec_id, l.choice, l.dec_qty, l.dec_reason, l.dec_by, l.dec_at, l.current, l.billable,
         ((EXISTS (SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id = p_job_id AND jc.product_id = l.product_id AND NOT COALESCE(jc.customer_supplied, false))
           OR EXISTS (SELECT 1 FROM public.field_job_price_snapshots sn WHERE sn.job_id = p_job_id AND sn.product_id = l.product_id))
          AND NOT EXISTS (SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id = p_job_id AND jc.product_id = l.product_id
                           AND NOT COALESCE(jc.customer_supplied, false) AND COALESCE(jc.price_per_unit_cents, 0) <= 0)
          AND NOT EXISTS (SELECT 1 FROM public.field_job_price_snapshots sn WHERE sn.job_id = p_job_id AND sn.product_id = l.product_id
                           AND COALESCE(sn.unit_price_cents, 0) <= 0)),
         -- Only the latest zero-price confirmation counts (Sol r1): an older one for the same quantity does not return.
         COALESCE((SELECT b.quantity FROM public.field_job_billing_decisions b WHERE b.job_id = p_job_id AND b.product_id = l.product_id
                    AND b.kind = 'zero_price' ORDER BY b.decided_at DESC, b.id DESC LIMIT 1) = l.billable, false),
         md5(concat_ws('|', l.product_id::text, l.cs::text, COALESCE(l.planned::text, '-'), COALESCE(l.actual::text, '-'), COALESCE(l.dec_id::text, '-')))
    FROM billed l JOIN public.products p ON p.id = l.product_id
   ORDER BY p.product_name, l.product_id, l.cs
$function$;

CREATE OR REPLACE FUNCTION public._field_job_ready_reasons(p_job_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH j AS (SELECT * FROM public.jobs WHERE id = p_job_id), u AS (SELECT * FROM public._field_job_usage_lines(p_job_id))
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
    UNION ALL
    SELECT 4, u.product_name, jsonb_build_object('code', 'ZERO_PRICE', 'product_id', u.product_id, 'product_name', u.product_name)
      FROM u WHERE NOT u.customer_supplied AND u.billable > 0 AND NOT u.has_price AND NOT u.zero_price_confirmed
  ) x
$function$;

CREATE OR REPLACE FUNCTION public.confirm_field_job_zero_price(p_job_id uuid, p_product_id uuid, p_state text, p_reason text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_line record;
  v_row public.field_job_billing_decisions%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before confirming a price.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_job_id IS NULL OR p_product_id IS NULL OR NULLIF(btrim(p_state),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_USAGE_INVALID: Job, product and state are required.';
  END IF;
  IF NULLIF(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'FIELD_USAGE_REASON_REQUIRED: Enter why this product bills at no charge.'; END IF;
  -- Read gate only before the retry checks: a retry whose job was invoiced meanwhile still gets its saved result (Luna r2).
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can do this.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'product_id',p_product_id,
    'state',btrim(p_state),'reason',btrim(p_reason)));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'confirm_field_job_zero_price',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'confirm_field_job_zero_price',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  SELECT * INTO v_row FROM public.field_job_billing_decisions b
   WHERE b.decided_by=v_actor AND b.kind='zero_price' AND b.idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_row.request_fingerprint IS DISTINCT FROM v_fp OR v_row.job_id<>p_job_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED: this key was already used for a different confirmation';
    END IF;
    RETURN jsonb_build_object('success',true,'job_id',v_row.job_id,'product_id',v_row.product_id,'decision_id',v_row.id,
      'quantity',v_row.quantity);
  END IF;
  v_job:=public._field_job_office_write(p_job_id,v_actor);
  IF v_job.status NOT IN ('completed','invoiced') THEN RAISE EXCEPTION 'FIELD_USAGE_JOB_NOT_CLOSED: Close the job before confirming prices.'; END IF;
  IF public._field_job_is_invoiced(p_job_id) AND public._field_job_open_correction(p_job_id) IS NULL THEN
    -- Sol r2: on an invoiced job a bill change goes through a correction, so it shows as "usage changed".
    RAISE EXCEPTION 'FIELD_CORRECTION_REQUIRED: This job is invoiced. Start a correction to change what it bills.';
  END IF;
  SELECT * INTO v_line FROM public._field_job_usage_lines(p_job_id) u WHERE u.product_id=p_product_id AND NOT u.customer_supplied;
  IF NOT FOUND OR COALESCE(v_line.billable,0)<=0 OR v_line.has_price THEN
    RAISE EXCEPTION 'FIELD_USAGE_PRICE_NOT_ZERO: This product has a price or nothing to bill.';
  END IF;
  IF v_line.state IS DISTINCT FROM btrim(p_state) THEN RAISE EXCEPTION 'FIELD_USAGE_CHANGED: This product''s amounts changed. Reload the job.'; END IF;
  INSERT INTO public.field_job_billing_decisions(job_id,product_id,kind,quantity,unit,reason,decided_by,idempotency_key,request_fingerprint)
    VALUES(p_job_id,p_product_id,'zero_price',v_line.billable,v_line.unit,btrim(p_reason),v_actor,p_idempotency_key,v_fp)
    RETURNING * INTO v_row;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'product_id',p_product_id,'decision_id',v_row.id,
    'quantity',v_row.quantity);
  PERFORM public.save_idempotency(p_idempotency_key,'confirm_field_job_zero_price',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'confirm_field_job_zero_price',v_fp);
  RETURN v_result;
END;
$function$;

DROP FUNCTION public.preview_field_job_invoices(uuid);
DROP FUNCTION public.choose_field_job_billing(uuid,text,text,uuid,text,text,text,text);
DROP FUNCTION public._field_job_billing_answer(uuid);
DROP FUNCTION public._field_job_invoice_lines(uuid,uuid);
DROP FUNCTION public._field_job_share_line(uuid[],numeric[],uuid,bigint,bigint);
DROP FUNCTION public._field_job_pass_payers(uuid,uuid);
DROP FUNCTION public._field_job_split_picks(uuid);
DROP FUNCTION public._field_job_setup_payers(uuid);
DROP FUNCTION public._field_job_service_rate(uuid);
DROP FUNCTION public._field_job_prices(uuid);
DROP FUNCTION public._field_job_price_options(uuid);
DROP FUNCTION public._field_job_stock_price(uuid,numeric,text);
DROP FUNCTION public._field_job_first_spray_day(uuid);
DROP FUNCTION public._field_job_supplied_amounts(uuid);
DROP FUNCTION public._field_job_billed_quantities(uuid);
DROP FUNCTION public._field_job_tank_unit_changed(uuid);

DO $reverse_postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_usage_lines(uuid)'::regprocedure) IS DISTINCT FROM 'dbff794a454b83d5624769585acf2428'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_ready_reasons(uuid)'::regprocedure) IS DISTINCT FROM '33d8d3b5036077bc4185d10e2757f532'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.confirm_field_job_zero_price(uuid,uuid,text,text,text)'::regprocedure) IS DISTINCT FROM '24cbfa01535ac3de6e70826ad92a0009' THEN
    RAISE EXCEPTION 'FIELD_BILLING_REVERSE: a restored function is not the reviewed 2.5 body';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) r(role)
       WHERE p.oid IN ('public._field_job_usage_lines(uuid)'::regprocedure,'public._field_job_ready_reasons(uuid)'::regprocedure)
         AND has_function_privilege(r.role, p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'FIELD_BILLING_REVERSE: a private helper is executable by an API role';
  END IF;
END
$reverse_postflight$;

COMMIT;
