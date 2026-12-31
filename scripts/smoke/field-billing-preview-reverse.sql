-- Reverse of 20270504080000_field_billing_preview.sql (field job billing, PR 1: the math and the preview).
-- Puts back the six Field 2.5 bodies it replaced (copied unchanged from
-- 20270502010000_field_25_lite_usage_and_corrections.sql; md5 checked below) and drops the functions it added.
-- KEPT: field_job_billing_choices and its rows (who picked which price, when and why is audit data) and
-- the snapshots' price_unit and customer_id with the two triggers that fill them. Applying the preview again needs a new migration.
-- After this, a $0 price confirmed through the replaced button no longer counts: 2.5 asks for it again. (A retry of such a
-- confirmation within its day still returns its first result; the product asks all the same.) But a $0 confirmed BEFORE the
-- preview counts again for its quantity, even where the office has priced the product since: 2.5 does not read the picks.
-- The file warns with how many products that is; look at those jobs before billing them. A retry key is again checked only within its own kind of action once its day is over, as in 2.5.
-- A correction whose only change was a $0 price stops showing "Usage changed", as in 2.5; its stored lists stay as they are.
-- Run it before field-25-lite-reverse.sql, which also needs logbook-multi-field-reverse.sql (20270503140000) run first.
-- Run as the migration owner (postgres). The file is its own transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $reverse_preflight$
BEGIN
  IF to_regclass('public.field_job_billing_choices') IS NULL OR to_regprocedure('public.preview_field_job_invoices(uuid)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_REVERSE: 20270504080000 is not applied here';
  END IF;
  -- Replace only the bodies this file reverses; a later migration that changed one, or that bills from the
  -- calculation, must be reversed first.
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_usage_lines(uuid)'::regprocedure) <> '8d0c3e9e93199d6233e6fe26c7525ca8'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_ready_reasons(uuid)'::regprocedure) <> 'b247c8785ef7947b5f52b0f9617164b7'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.confirm_field_job_zero_price(uuid,uuid,text,text,text)'::regprocedure) <> '1d6fcc6d9e7942bd9bad3a5509a0b31e'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text)'::regprocedure) <> 'ec040c6fea8f57a150870da95721af76'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_billable(uuid)'::regprocedure) <> 'a1dede316432a4042faa21e140baef78'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)'::regprocedure) <> '49938c956cd0180431ae7aacfd6989cd' THEN
    RAISE EXCEPTION 'FIELD_BILLING_REVERSE: a function this file restores is not the body it reverses (changed by a later migration?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
       AND p.prosrc ~ '(preview_field_job_invoices|choose_field_job_billing|_field_job_(invoice_lines|billing_answer|pass_payers|setup_payers|split_picks|share_line|prices|price_options|stock_price|service_rate|first_spray_day|tank_unit_changed|supplied_amounts|billed_quantities))\M'
       AND p.proname NOT IN ('_field_job_prices','_field_job_service_rate','_field_job_pass_payers','_field_job_split_picks',
         '_field_job_setup_payers','_field_job_share_line','_field_job_price_options','_field_job_stock_price','_field_job_first_spray_day',
         '_field_job_invoice_lines','_field_job_billing_answer','_field_job_usage_lines','_field_job_ready_reasons',
         '_field_job_tank_unit_changed','_field_job_supplied_amounts','_field_job_billed_quantities','preview_field_job_invoices','choose_field_job_billing','confirm_field_job_zero_price','decide_field_job_product')) THEN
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

DROP INDEX public.field_job_billing_decisions_key_idx;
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
DECLARE v_old_zero integer; v_which text;
BEGIN
  SELECT count(*), string_agg(COALESCE(j.job_number, z.job_id::text)||' '||p.product_name, '; ' ORDER BY j.job_number, p.product_name) INTO v_old_zero, v_which
    FROM (SELECT DISTINCT b.job_id, b.product_id FROM public.field_job_billing_decisions b
    JOIN public.field_job_billing_choices c ON c.job_id=b.job_id AND c.product_id=b.product_id AND c.kind='price' AND c.choice='amount' AND c.decided_at>b.decided_at
    WHERE b.kind='zero_price') z JOIN public.jobs j ON j.id=z.job_id JOIN public.products p ON p.id=z.product_id;
  IF v_old_zero>0 THEN
    RAISE WARNING 'FIELD_BILLING_REVERSE: % product(s) on a job have a $0 confirmed before the preview and an office price after it. That $0 counts again; check them before billing: %', v_old_zero, v_which;
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_usage_lines(uuid)'::regprocedure) IS DISTINCT FROM 'dbff794a454b83d5624769585acf2428'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_ready_reasons(uuid)'::regprocedure) IS DISTINCT FROM '33d8d3b5036077bc4185d10e2757f532'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.confirm_field_job_zero_price(uuid,uuid,text,text,text)'::regprocedure) IS DISTINCT FROM '24cbfa01535ac3de6e70826ad92a0009'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text)'::regprocedure) IS DISTINCT FROM '3704ae3fd9e25a0c21e7b56a33c429bf'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_billable(uuid)'::regprocedure) IS DISTINCT FROM 'b87cc8348e53523133b3c8057492afed'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)'::regprocedure) IS DISTINCT FROM 'a7578d6c81f4afb0f2cc57dbbad92e98' THEN
    RAISE EXCEPTION 'FIELD_BILLING_REVERSE: a restored function is not the reviewed 2.5 body';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN unnest(ARRAY['anon','authenticated','service_role']) r(role)
       WHERE p.oid IN ('public._field_job_usage_lines(uuid)'::regprocedure,'public._field_job_ready_reasons(uuid)'::regprocedure,
         'public._field_job_billable(uuid)'::regprocedure,'public._field_job_billable_changed(jsonb,jsonb,jsonb,jsonb)'::regprocedure)
         AND has_function_privilege(r.role, p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'FIELD_BILLING_REVERSE: a private helper is executable by an API role';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p
       WHERE p.oid IN ('public.confirm_field_job_zero_price(uuid,uuid,text,text,text)'::regprocedure,'public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text)'::regprocedure)
         AND (NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')
           OR has_function_privilege('service_role', p.oid, 'EXECUTE')))
     OR to_regclass('public.field_job_billing_decisions_key_idx') IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_BILLING_REVERSE: a public function has the wrong grants, or the key index is still there';
  END IF;
END
$reverse_postflight$;

COMMIT;
