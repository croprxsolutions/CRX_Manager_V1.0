-- Reverse of 20270429190100_field_25_lite_usage_and_corrections.sql (Field Application 2.5 lite).
-- Re-emits the five 2.2 bodies it replaced (copied unchanged from 20270417120000_field_work_entries.sql), then drops
-- the functions it added. The four new tables and their rows are KEPT (decisions, label notes, corrections and the
-- spray-record history are audit data), and so is their append-only trigger function `_field_25_append_only`, which
-- those tables' triggers need; re-applying 2.5 afterwards needs a new migration.
-- Refuses while any correction is open: after the reverse, its job would be closed with half-made edits and no
-- way to finish them.
-- Run as the migration owner (postgres). The file is its own transaction, so the open-correction check and the swap
-- cannot be split.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $reverse_preflight$
BEGIN
  IF to_regclass('public.field_job_corrections') IS NULL OR to_regprocedure('public.get_field_job_usage(uuid)') IS NULL THEN
    RAISE EXCEPTION 'FIELD_25_REVERSE: 20270429190100 is not applied here';
  END IF;
  -- Sol r2: replace only the 2.5 bodies this file reverses; a later migration that changed one of them must be
  -- reversed or reconciled first, or this would silently erase its fix.
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_work_assert_access(uuid,uuid,boolean)'::regprocedure) IS DISTINCT FROM '106344f81b7a54f56db3c52f027f8381'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.correct_field_load(uuid,uuid,text,jsonb,text)'::regprocedure) IS DISTINCT FROM 'f3b3f11cfaa09ac77a6a3e9ae51ecd74'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.close_field_job(uuid,text)'::regprocedure) IS DISTINCT FROM 'ba24b06a2bbbfbbea3fccb83f6cd6f24'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.end_field_job_unsprayed(uuid,text,text)'::regprocedure) IS DISTINCT FROM '6f91d19e73f7bfbd7c46ea61da33f0f1'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_work_pass_products(uuid)'::regprocedure) IS DISTINCT FROM '1ec2211a32f39028bb59d189cb832395' THEN
    RAISE EXCEPTION 'FIELD_25_REVERSE: a function this file restores is not the 2.5 body it reverses (changed by a later migration?)';
  END IF;
  LOCK TABLE public.field_job_corrections IN SHARE MODE;
  IF EXISTS (SELECT 1 FROM public.field_job_corrections WHERE closed_at IS NULL) THEN
    RAISE EXCEPTION 'FIELD_25_REVERSE: a field job correction is open. Finish it before reversing.';
  END IF;
END
$reverse_preflight$;

CREATE OR REPLACE FUNCTION public._field_work_assert_access(p_job_id uuid, p_actor uuid, p_write boolean)
RETURNS public.jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_job public.jobs%ROWTYPE; v_role text;
BEGIN
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = p_actor AND p.is_active;
  IF v_role IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_ACCESS: An active signed-in user is required.'; END IF;
  SELECT j.* INTO v_job FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_WORK_JOB_NOT_FOUND: This job is unavailable.'; END IF;
  IF v_job.stock_path <> 'batch' THEN RAISE EXCEPTION 'FIELD_WORK_BATCH_ONLY: Work entries are only available for batch jobs.'; END IF;
  IF public._field_work_is_office(p_actor) THEN
    IF p_write AND (v_job.status NOT IN ('scheduled','in_progress') OR v_job.invoice_id IS NOT NULL) THEN
      RAISE EXCEPTION 'FIELD_WORK_JOB_CLOSED: This job is closed to new work changes.';
    END IF;
    RETURN v_job;
  END IF;
  IF v_role <> 'applicator' OR NOT (public._is_job_applicator(p_job_id) OR public._is_dispatched_to_me(p_job_id)) THEN
    RAISE EXCEPTION 'FIELD_WORK_SCOPE: You do not have access to this job.';
  END IF;
  IF p_write THEN
    IF v_job.status NOT IN ('scheduled','in_progress') OR v_job.invoice_id IS NOT NULL THEN
      RAISE EXCEPTION 'FIELD_WORK_JOB_CLOSED: This job is closed to new work changes.';
    END IF;
    -- Sol r16 HIGH 1: the 7-day completed-dispatch window is for reading only; writing needs an open assignment.
    IF NOT public._is_job_applicator(p_job_id) AND NOT public._field_work_my_dispatch(p_job_id,NULL,true) THEN
      RAISE EXCEPTION 'FIELD_WORK_SCOPE_EXPIRED: Your assignment on this job is finished. Ask the office to record more work.';
    END IF;
  ELSIF v_job.status NOT IN ('scheduled','in_progress') AND
        (v_job.completed_at IS NULL OR v_job.completed_at < now() - interval '7 days') THEN
    RAISE EXCEPTION 'FIELD_WORK_SCOPE_EXPIRED: This job is outside the crew read window.';
  END IF;
  RETURN v_job;
END;
$function$;

CREATE OR REPLACE FUNCTION public.correct_field_load(
  p_load_id uuid,p_expected_revision_id uuid,p_reason text,p_inputs jsonb,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_fp text; v_replay jsonb; v_result jsonb; v_linked boolean;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active
      AND (p.role='admin' OR (p.role='sales_rep' AND NOT coalesce('jobs'=ANY(p.denied_pages),false)) OR p.role='applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE='22023'; END IF;
  IF p_load_id IS NULL OR p_expected_revision_id IS NULL OR NULLIF(btrim(p_reason),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_LOAD_CORRECTION_INVALID: Enter a reason and at least one corrected load input.';
  END IF;
  IF jsonb_typeof(p_inputs) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: inputs must be a JSON array';
  END IF;
  IF jsonb_array_length(p_inputs)=0 THEN
    RAISE EXCEPTION 'FIELD_LOAD_INPUTS_INVALID: at least one input is required';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_inputs) e WHERE (e->>'amount')::numeric<0) THEN RAISE EXCEPTION 'FIELD_LOAD_INPUT_AMOUNT_INVALID'; END IF;
  SELECT l.work_ever_linked_at IS NOT NULL INTO v_linked FROM public.field_loads l WHERE l.id=p_load_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  -- Luna r17 MED 4: the linked-load admin rule is checked after the lock below, so a retry of a correction that
  -- committed before a pass linked the load still gets its saved result.
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'load_id',p_load_id,
    'expected_revision_id',p_expected_revision_id,'reason',btrim(p_reason),'inputs',p_inputs));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'correct_field_load',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    IF NOT public._field_work_is_office(v_actor) AND NOT EXISTS(SELECT 1 FROM public.field_loads l WHERE l.id=p_load_id AND l.confirmed_by=v_actor)
      AND NOT EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
        WHERE lj.load_id=p_load_id AND (j.status IN ('scheduled','in_progress')
          OR (j.status IN ('completed','invoiced') AND j.completed_at>=now()-interval '7 days'))
          AND (public._is_job_applicator(lj.job_id) OR public._is_dispatched_to_me(lj.job_id))) THEN
      RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
    END IF;
    RETURN v_replay->'result';
  END IF;
  -- Codex App P2: also lock every job that took carryover from this load (down any chain), in the same id order, so a
  -- downstream close and this correction serialize and FIELD_LOAD_CARRY_FILED below reads their status under the lock.
  PERFORM j.id FROM public.jobs j WHERE j.id IN (
      SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id=p_load_id
      UNION SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (
        WITH RECURSIVE down AS (
          SELECT l.id FROM public.field_loads l WHERE l.carried_in_from_load_id=p_load_id AND l.carried_in_gallons>0
          UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
        SELECT id FROM down))
    ORDER BY j.id FOR NO KEY UPDATE;
  PERFORM 1 FROM public.field_loads l WHERE l.id=p_load_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  -- Astra r3 #11: re-check the caller after the lock wait, so an account deactivated meanwhile cannot change stock.
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active
      AND (p.role='admin' OR (p.role='sales_rep' AND NOT coalesce('jobs'=ANY(p.denied_pages),false)) OR p.role='applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  -- Security review (2.1 gap): a crew member corrects only a load they confirmed or one on a job they hold now (job
  -- applicator, or an open dispatch); the office may correct any.
  IF NOT public._field_work_is_office(v_actor) AND NOT EXISTS(SELECT 1 FROM public.field_loads l WHERE l.id=p_load_id AND l.confirmed_by=v_actor)
     AND NOT EXISTS(SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id=p_load_id
       AND (public._is_job_applicator(lj.job_id) OR public._field_work_my_dispatch(lj.job_id,NULL,true))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
  END IF;
  SELECT l.work_ever_linked_at IS NOT NULL INTO v_linked FROM public.field_loads l WHERE l.id=p_load_id;
  IF v_linked AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.role='admin' AND p.is_active) THEN
    RAISE EXCEPTION 'FIELD_LOAD_LINKED_CORRECTION_ADMIN: Once a load has work linked, only an admin can correct it.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
       WHERE lj.load_id=p_load_id AND (j.stock_path<>'batch' OR j.status NOT IN ('scheduled','in_progress') OR j.deleted_at IS NOT NULL OR j.invoice_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'FIELD_LOAD_JOB_NOT_OPEN_BATCH';
  END IF;
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.blend_tickets bt ON bt.job_id=lj.job_id
      JOIN public.invoices i ON i.blend_ticket_id=bt.id WHERE lj.load_id=p_load_id AND i.deleted_at IS NULL
       AND COALESCE(i.status,'') NOT IN ('voided','cancelled')) THEN RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED'; END IF;
  -- Sol r12 HIGH 2 (Mason "Block all 4 now"): a closed job already filed a dose from this tank's carryover (directly or down a chain).
  IF EXISTS(WITH RECURSIVE down AS (
        SELECT l.id FROM public.field_loads l WHERE l.carried_in_from_load_id=p_load_id AND l.carried_in_gallons>0
        UNION SELECT l.id FROM public.field_loads l JOIN down d ON l.carried_in_from_load_id=d.id AND l.carried_in_gallons>0)
      -- Astra r3 #5: only a closed job that filed a dose from a tank in the chain (an active positive-acre pass sprayed it,
      -- not ended unsprayed) blocks; a mere link or an unsprayed end does not.
      SELECT 1 FROM down JOIN public.job_applied_record_segments s ON s.load_id=down.id AND s.applied_acres>0
        JOIN public.job_applied_record_fields f ON f.id=s.record_field_id JOIN public.job_applied_records r ON r.id=f.application_record_id
        JOIN public.jobs j ON j.id=r.job_id
       WHERE j.status IN ('completed','invoiced') AND j.field_ended_unsprayed_at IS NULL AND r.review_decision IS DISTINCT FROM 'removed') THEN
    RAISE EXCEPTION 'FIELD_LOAD_CARRY_FILED: A job that took carryover from this load is already closed. Correcting this load is not supported yet.';
  END IF;
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'correct_field_load',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_result:=public._field_load_create_revision(p_load_id,p_expected_revision_id,'correct',p_reason,p_inputs,v_actor);
  PERFORM public.save_idempotency(p_idempotency_key,'correct_field_load',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'correct_field_load',v_fp);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.end_field_job_unsprayed(p_job_id uuid,p_reason text DEFAULT NULL,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before ending this job.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can end an unsprayed batch job.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'reason',p_reason));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'end_field_job_unsprayed',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM j.id FROM public.jobs j WHERE j.id=p_job_id OR j.id IN (
    SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (
      SELECT own.load_id FROM public.field_load_jobs own WHERE own.job_id=p_job_id))
    ORDER BY j.id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'end_field_job_unsprayed',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can end an unsprayed batch job.'; END IF;
  PERFORM l.id FROM public.field_loads l JOIN public.field_load_jobs lj ON lj.load_id=l.id
    WHERE lj.job_id=p_job_id ORDER BY l.id FOR UPDATE OF l;
  IF NOT EXISTS(SELECT 1 FROM public.field_load_jobs WHERE job_id=p_job_id) THEN RAISE EXCEPTION 'FIELD_JOB_UNSPRAYED_LOAD_REQUIRED: Confirm at least one load before ending this job.'; END IF;
  -- Sol r10 HIGH 2: same rule as close (Mason "Block close until filing undone"): a filed blend ticket says the job was sprayed.
  IF EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
        WHERE ar.source_type='blend_ticket' AND bt.job_id=p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_UNSPRAYED_TICKET_FILED: This job''s blend ticket is already filed as a spray record. Undo that filing before ending it unsprayed.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed'
       AND COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_record_fields f WHERE f.application_record_id=r.id),0)>0) THEN
    RAISE EXCEPTION 'FIELD_JOB_UNSPRAYED_HAS_ACRES: This job has active sprayed acres. Close it through field review.';
  END IF;
  -- Luna r17 HIGH 2: an unconverted input took no stock at confirm, so ending the job would release its hold uncounted.
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
        JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
      WHERE lj.job_id=p_job_id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false)) THEN
    RAISE EXCEPTION 'FIELD_JOB_UNSPRAYED_STOCK_UNIT: A load on this job holds a product with no stock-unit conversion, so no stock was taken. Correct that load first.';
  END IF;
  PERFORM set_config('crx.field_review_close',p_job_id::text,true);
  -- Taha review MED 3: the PO/stock lock before the hold-sync trigger locks stock rows, as complete_job does.
  PERFORM pg_advisory_xact_lock(73492009);
  UPDATE public.jobs SET status='completed',completed_at=now(),field_ended_unsprayed_at=now(),field_ended_unsprayed_by=v_actor,
    field_ended_unsprayed_reason=NULLIF(btrim(p_reason),'') WHERE id=p_job_id;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'status','completed','unsprayed',true);
  PERFORM public.save_idempotency(p_idempotency_key,'end_field_job_unsprayed',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'end_field_job_unsprayed',v_fp);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._field_work_pass_products(p_record_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
  WITH pass AS (
    -- The pass snapshot only, even when NULL: a later job carrier-rate edit never changes a saved pass (Codex App P2).
    SELECT r.id,r.job_id,r.applied_acres,r.carrier_rate_gpa FROM public.job_applied_records r WHERE r.id=p_record_id
  ), per_input AS (
    SELECT s.id AS segment_id,(i.input_amount/NULLIF((l.finished_gallons+l.carried_in_gallons)/NULLIF(pa.carrier_rate_gpa,0),0)) IS NOT NULL AS measured,
           s.record_field_id,i.product_id,i.product_name,i.input_unit,i.rate_unit,
           i.source_vendor_id,i.source_vendor_name,i.source_customer_supplied,p.is_rup,
           -- The job's kept EPA number (job_product_epa, a kept NULL too) wins; catalog only for products without one.
           CASE WHEN k.job_id IS NULL THEN public._epa_norm(p.epa_registration) ELSE k.epa_registration END AS epa_registration,
           p.product_form::text AS product_form,l.id AS load_id,s.applied_acres,
           -- Actual rate in input_unit per acre. Sol r13 (Mason "Require a real dose"): no recipe-rate fallback; with no
           -- carrier rate or tank gallons the dose stays NULL and close refuses it.
           i.input_amount/NULLIF((l.finished_gallons+l.carried_in_gallons)/NULLIF(pa.carrier_rate_gpa,0),0) AS input_rate,
           i.stock_amount
      FROM pass pa JOIN public.job_applied_record_fields f ON f.application_record_id=pa.id
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
      JOIN public.field_loads l ON l.id=s.load_id
      JOIN public.field_load_inputs i ON i.revision_id=public._field_work_effective_revision(s.sprayed_revision_id)
        AND i.input_amount>0 -- an input corrected to zero was not applied (Sol r7)
      JOIN public.products p ON p.id=i.product_id
      LEFT JOIN public.job_product_epa k ON k.job_id=pa.job_id AND k.product_id=i.product_id
    UNION ALL
    -- Sol r7: chemical carried in from the previous tank was sprayed too. Only when the load's acres are known.
    SELECT s.id,true,s.record_field_id,c.product_id,c.product_name,c.unit,c.rate_unit,
           c.source_vendor_id,c.source_vendor_name,c.customer_supplied,p.is_rup,
           CASE WHEN k.job_id IS NULL THEN public._epa_norm(p.epa_registration) ELSE k.epa_registration END,
           p.product_form::text,l.id,s.applied_acres,
           c.amount/((l.finished_gallons+l.carried_in_gallons)/pa.carrier_rate_gpa),NULL::numeric
      FROM pass pa JOIN public.job_applied_record_fields f ON f.application_record_id=pa.id
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
      JOIN public.field_loads l ON l.id=s.load_id
      CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(l.carried_in_from_load_id,l.carried_in_gallons))
        AS c(product_id uuid,product_name text,amount numeric,unit text,rate_unit text,source_vendor_id uuid,
             source_vendor_name text,customer_supplied boolean)
      JOIN public.products p ON p.id=c.product_id
      LEFT JOIN public.job_product_epa k ON k.job_id=pa.job_id AND k.product_id=c.product_id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0 AND c.amount>0
       AND pa.carrier_rate_gpa>0 AND l.finished_gallons+l.carried_in_gallons>0
  ), shared AS (
    -- Taha review HIGH 1: 2.1 keeps one input line per originating job, warehouse and source; measured lines are real
    -- shares and add up. Taha review LOW 5: with no recipe-rate fallback (Sol r13) an unmeasured dose is simply NULL.
    SELECT segment_id,product_id,product_name,input_unit,rate_unit,source_vendor_id,source_vendor_name,source_customer_supplied,
           is_rup,epa_registration,product_form,applied_acres,input_rate
      FROM per_input
  ), per_segment AS (
    SELECT product_id,product_name,input_unit,rate_unit,source_vendor_id,source_vendor_name,source_customer_supplied,
           is_rup,epa_registration,product_form,applied_acres,
           CASE WHEN count(*)<>count(input_rate) THEN NULL ELSE sum(input_rate) END AS input_rate
      FROM shared GROUP BY segment_id,applied_acres,product_id,product_name,input_unit,rate_unit,source_vendor_id,source_vendor_name,
        source_customer_supplied,is_rup,epa_registration,product_form
  ), amounts AS (
    -- Astra r1 #9: one product and source is one line on the record. A segment entered in another unit is converted to
    -- the line's unit; one that cannot convert leaves the dose NULL, so close refuses it.
    SELECT a.*,CASE WHEN a.input_unit IS NOT DISTINCT FROM a.line_unit THEN a.raw_quantity
             ELSE public._field_load_convert_to_stock(a.raw_quantity,a.input_unit,a.line_unit,a.product_form) END AS quantity
      FROM (SELECT ps.*,ps.input_rate*ps.applied_acres AS raw_quantity,
                   min(ps.input_unit) OVER w AS line_unit,min(ps.rate_unit) OVER w AS line_rate_unit,
                   min(ps.product_name) OVER w AS line_name,min(ps.source_vendor_name) OVER w AS line_vendor_name
              FROM per_segment ps WINDOW w AS (PARTITION BY ps.product_id,ps.source_vendor_id,ps.source_customer_supplied)) a
  ), grouped AS (
    SELECT product_id,line_name AS product_name,line_unit AS input_unit,line_rate_unit AS rate_unit,source_vendor_id,
           line_vendor_name AS source_vendor_name,source_customer_supplied,
           -- Any segment with no computable dose leaves the product's dose NULL, so close refuses it (Codex App P2).
           is_rup,epa_registration,product_form,CASE WHEN count(*)=count(quantity) THEN sum(quantity) END AS quantity,
           CASE WHEN count(*)=count(quantity) THEN sum(quantity) END/NULLIF((SELECT applied_acres FROM pass),0) AS input_rate
      FROM amounts GROUP BY product_id,line_name,line_unit,line_rate_unit,source_vendor_id,line_vendor_name,
        source_customer_supplied,is_rup,epa_registration,product_form
  ), labeled AS (
    -- Print the rate in the recorded rate unit; if it cannot convert, label it per acre of the input unit instead.
    SELECT g.*,public._field_load_convert_to_stock(g.input_rate,g.input_unit,g.rate_unit,g.product_form) AS converted_rate
      FROM grouped g
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'product_id',product_id,'product_name',product_name,'quantity',quantity,'unit',input_unit,
    'rate_per_acre',COALESCE(converted_rate,input_rate),
    'rate_unit',CASE WHEN converted_rate IS NULL THEN input_unit||'/ac' ELSE rate_unit END,'source_vendor_id',source_vendor_id,
    'source_vendor_name',source_vendor_name,'customer_supplied',source_customer_supplied,
    'epa_registration',epa_registration,'is_rup',is_rup)
    ORDER BY product_name,product_id,source_vendor_id NULLS FIRST), '[]'::jsonb) FROM labeled
$function$;

CREATE OR REPLACE FUNCTION public.close_field_job(p_job_id uuid,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
  v_record record; v_record_number text; v_app_record_id uuid; v_acres numeric; v_active_total numeric; v_products jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before closing this job.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close a batch job.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'close_field_job',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM j.id FROM public.jobs j WHERE j.id=p_job_id OR j.id IN (
    SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (
      SELECT own.load_id FROM public.field_load_jobs own WHERE own.job_id=p_job_id))
    ORDER BY j.id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'close_field_job',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close a batch job.'; END IF;
  -- Codex App P2 (after Sol r13): lock the job's loads and every tank upstream in their carry chains, in id order, so an
  -- addition to a source tank (add_to_field_load locks that load) waits for this close instead of landing between the
  -- mid-tank-add check and the carried-mix dose.
  PERFORM l.id FROM public.field_loads l WHERE l.id IN (
      WITH RECURSIVE chain AS (
        SELECT lj.load_id AS id FROM public.field_load_jobs lj WHERE lj.job_id=p_job_id
        UNION
        SELECT up.carried_in_from_load_id FROM public.field_loads up JOIN chain c ON c.id=up.id
         WHERE up.carried_in_from_load_id IS NOT NULL AND up.carried_in_gallons>0)
      SELECT id FROM chain)
    ORDER BY l.id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('next_application_record_number'));
  -- Every planned field needs a kept/active pass, unless an office closure accounts for all planned acres.
  IF EXISTS (
    SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id
      AND NOT EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
                       WHERE r.job_id=p_job_id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed')
      AND COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=p_job_id AND c.field_id=jf.field_id
                     ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)<public._field_work_planned_acres(jf.job_id,jf.field_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_MISSING_FIELD: Every planned field needs a pass or a full-acre closure.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
     WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed'
       AND f.field_id IS NOT NULL AND f.extra_field
       AND NOT EXISTS (SELECT 1 FROM public.job_applied_records r2 JOIN public.job_applied_record_fields f2 ON f2.application_record_id=r2.id
                        WHERE r2.job_id=p_job_id AND f2.field_id=f.field_id AND r2.review_decision IS DISTINCT FROM 'removed')
  ) THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_MISSING_FIELD: Every named extra field needs an active pass.'; END IF;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT DISTINCT ON(f.field_id) f.field_id,f.acres_left,r.updated_at
        FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.field_id IS NOT NULL
       ORDER BY f.field_id,r.start_at DESC NULLS LAST,r.id DESC
    ) latest WHERE COALESCE(latest.acres_left,0)>COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c
      WHERE c.job_id=p_job_id AND c.field_id=latest.field_id AND c.closed_at>latest.updated_at
      ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)
  ) THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_ACRES_LEFT: Reported acres remain open. Close the remaining acres first.'; END IF;
  IF EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
        AND (f.field_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.job_applied_record_segments s WHERE s.record_field_id=f.id))) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_SEGMENTS_REQUIRED: Every positive-acre pass needs a field and at least one load segment.';
  END IF;
  IF public._field_work_history_too_long(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_HISTORY_TOO_LONG: A sprayed tank has more than 100 carried-in tanks or corrections behind it, so its dose cannot be filed yet.';
  END IF;
  -- Sol r16 HIGH 2: an unreviewed possible duplicate (same field and date, both with acres) would file its acres twice.
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
          JOIN public.job_applied_records o ON o.job_id=r.job_id AND o.id<>r.id AND o.review_decision IS DISTINCT FROM 'removed'
          JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=o.id AND ofl.field_id=f.field_id
        WHERE r.job_id=p_job_id AND r.review_decision IS NULL AND f.applied_acres>0 AND ofl.applied_acres>0
          AND COALESCE(o.spray_date,o.application_date)=COALESCE(r.spray_date,r.application_date)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_DUPLICATE: A pass may duplicate another on the same field and date. Keep or remove it first.';
  END IF;
  -- Codex App P2: with no carrier rate, chemical carried in from the previous tank cannot be dosed; refuse instead of omitting it.
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND COALESCE(r.carrier_rate_gpa,0)<=0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_CARRIER_RATE_REQUIRED: A pass sprayed a tank with carried-in mix but has no carrier rate. Set the job carrier rate, then re-save that pass.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
          AND public._field_work_carried_unconverted(l.carried_in_from_load_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_CARRIED_UNIT: A pass sprayed carried-in mix holding a product with no stock-unit conversion. Correct that load first.';
  END IF;
  -- Astra r2 #3: a load input with no stock-unit conversion drew no stock (2.1); closing would release the job's hold
  -- with that chemical still counted on hand, so close refuses until the load is corrected to a unit that converts.
  -- Taha review LOW 3: a customer-supplied input draws no stock; upstream chains are checked above.
  -- Luna r19 MED: every load on the job counts, sprayed or not, since close releases the hold on all of them.
  IF EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
        JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
      WHERE lj.job_id=p_job_id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_STOCK_UNIT: A load on this job holds a product with no stock-unit conversion, so no stock was taken. Correct that load first.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
        WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND public._field_work_load_has_add(s.load_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_MID_TANK_ADD: A pass sprayed a load that had product added mid-tank. Closing such a job is not supported yet.';
  END IF;
  IF public._field_work_dose_unmeasured(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_MEASURED_DOSE_REQUIRED: Every pass needs a carrier rate and every load it sprayed needs its tank gallons. Set the job carrier rate and re-save the pass, or correct the load.';
  END IF;
  IF public._field_work_load_overdrawn(p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_LEFTOVER_TOO_LARGE: A tank this job sprayed or carried from has more gallons sprayed plus leftover than it held, or a pass with no carrier rate. Correct the pass acres, rate or leftover.';
  END IF;
  -- Sol r8 HIGH 4 (Mason "Block close until filing undone"): a filed blend ticket is already a legal record for this job.
  IF EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
        WHERE ar.source_type='blend_ticket' AND bt.job_id=p_job_id) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_TICKET_FILED: This job''s blend ticket is already filed as a spray record. Undo that filing before closing.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
      WHERE lj.job_id=p_job_id AND (l.leftover_disposition IS NULL OR l.leftover_recorded_revision_id IS DISTINCT FROM l.current_revision_id)) THEN
    RAISE EXCEPTION 'FIELD_JOB_CLOSE_LEFTOVER_REQUIRED: Record a leftover disposition for every current load mix.';
  END IF;
  SELECT COALESCE(sum(f.applied_acres),0) INTO v_active_total FROM public.job_applied_records r
    JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
   WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed';
  IF v_active_total<=0 THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_ZERO_ACRES: A job with zero sprayed acres must use the unsprayed end action.'; END IF;

  PERFORM set_config('crx.field_work_entry',p_job_id::text,true);
  PERFORM public._field_work_capture_prices(p_job_id,(SELECT min(COALESCE(r.spray_date,r.application_date)) FROM public.job_applied_records r
    WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND r.applied_acres>0),'first_spray');
  -- Luna r19 MED: a product a source-tank correction added to the carried mix after the pass was saved gets its price too.
  INSERT INTO public.field_job_price_snapshots(job_id, product_id, tier1_price_cents, tier2_price_cents,
    tier3_price_cents, customer_tier, unit_price_cents, captured_on, source)
  SELECT DISTINCT ON (p.id) p_job_id, p.id,
    CASE WHEN pp.tier1_price=round(pp.tier1_price,2) THEN (pp.tier1_price*100)::bigint END,
    CASE WHEN pp.tier2_price=round(pp.tier2_price,2) THEN (pp.tier2_price*100)::bigint END,
    CASE WHEN pp.tier3_price=round(pp.tier3_price,2) THEN (pp.tier3_price*100)::bigint END,
    t.tier,
    CASE t.tier WHEN 1 THEN CASE WHEN pp.tier1_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier1_price) END
                WHEN 2 THEN CASE WHEN pp.tier2_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier2_price) END
                ELSE CASE WHEN pp.tier3_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier3_price) END END,
    (l.confirmed_at AT TIME ZONE 'America/Chicago')::date, 'load_add'
    FROM public.job_applied_record_fields f
    JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
    JOIN public.field_loads l ON l.id=s.load_id
    CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(l.carried_in_from_load_id,l.carried_in_gallons)) AS c(product_id uuid, amount numeric)
    JOIN public.products p ON p.id=c.product_id
    CROSS JOIN LATERAL public._field_work_price_on(p.id,(l.confirmed_at AT TIME ZONE 'America/Chicago')::date) pp
    CROSS JOIN LATERAL (SELECT COALESCE((SELECT cu.assigned_tier FROM public.jobs j JOIN public.customers cu ON cu.id=j.customer_id
                                          WHERE j.id=p_job_id),1) AS tier) t
    JOIN public.job_applied_records r ON r.id=f.application_record_id
   WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
     AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0 AND c.amount>0
   ORDER BY p.id,l.confirmed_at
  ON CONFLICT (job_id, product_id) DO NOTHING;
  -- Mason 2026-12-06 ("One price: first spray day"): every product is priced from price history at the first spray
  -- day it was used on this job (recipe products at the job's first spray day), whenever its row was written, so a late
  -- paper pass with an earlier date or a same-day catalog change cannot leave a different price.
  UPDATE public.field_job_price_snapshots sn
     SET tier1_price_cents=CASE WHEN pp.tier1_price=round(pp.tier1_price,2) THEN (pp.tier1_price*100)::bigint END,
         tier2_price_cents=CASE WHEN pp.tier2_price=round(pp.tier2_price,2) THEN (pp.tier2_price*100)::bigint END,
         tier3_price_cents=CASE WHEN pp.tier3_price=round(pp.tier3_price,2) THEN (pp.tier3_price*100)::bigint END,
         unit_price_cents=CASE sn.customer_tier
           WHEN 1 THEN CASE WHEN pp.tier1_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier1_price) END
           WHEN 2 THEN CASE WHEN pp.tier2_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier2_price) END
           ELSE CASE WHEN pp.tier3_price IS NULL THEN NULL ELSE public._field_work_price_cents(pp.tier3_price) END END,
         captured_on=fd.d
    FROM (SELECT x.product_id, min(x.d) AS d FROM (
            SELECT jc.product_id, (SELECT min(COALESCE(r0.spray_date,r0.application_date)) FROM public.job_applied_records r0
                WHERE r0.job_id=p_job_id AND r0.review_decision IS DISTINCT FROM 'removed' AND r0.applied_acres>0) AS d
              FROM public.job_chemicals jc WHERE jc.job_id=p_job_id
            UNION ALL
            SELECT i.product_id, COALESCE(r1.spray_date,r1.application_date)
              FROM public.job_applied_records r1 JOIN public.job_applied_record_fields f1 ON f1.application_record_id=r1.id
              JOIN public.job_applied_record_segments s1 ON s1.record_field_id=f1.id
              JOIN public.field_loads l1 ON l1.id=s1.load_id
              JOIN public.field_load_inputs i ON i.revision_id=l1.current_revision_id AND i.input_amount>0
             WHERE r1.job_id=p_job_id AND r1.review_decision IS DISTINCT FROM 'removed' AND f1.applied_acres>0
            UNION ALL
            SELECT c2.product_id, COALESCE(r2.spray_date,r2.application_date)
              FROM public.job_applied_records r2 JOIN public.job_applied_record_fields f2 ON f2.application_record_id=r2.id
              JOIN public.job_applied_record_segments s2 ON s2.record_field_id=f2.id
              JOIN public.field_loads l2 ON l2.id=s2.load_id
              CROSS JOIN LATERAL jsonb_to_recordset(public._field_load_carried_mix(l2.carried_in_from_load_id,l2.carried_in_gallons)) AS c2(product_id uuid, amount numeric)
             WHERE r2.job_id=p_job_id AND r2.review_decision IS DISTINCT FROM 'removed' AND f2.applied_acres>0
               AND l2.carried_in_from_load_id IS NOT NULL AND l2.carried_in_gallons>0 AND c2.amount>0
          ) x WHERE x.d IS NOT NULL GROUP BY x.product_id) fd
    CROSS JOIN LATERAL public._field_work_price_on(fd.product_id, fd.d) pp
   WHERE sn.job_id=p_job_id AND sn.product_id=fd.product_id;
  FOR v_record IN SELECT r.id,r.applicator_id,r.vehicle_id,r.spray_date,r.application_date,r.start_at,r.end_at,
        r.notes,r.applied_acres,r.start_weather_time,r.start_temp_f,r.start_wind_direction,r.start_wind_mph,r.start_humidity_pct,
        r.end_weather_time,r.end_temp_f,r.end_wind_direction,r.end_wind_mph,r.end_humidity_pct,r.carrier_rate_gpa,
        f.field_id,f.rup_values,f.applied_acres AS field_acres,f.extra_field,f.extra_added_under_customer_id,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('member_id',c.member_id,'member_name',c.member_name_snapshot,
          'crew_id',c.crew_id_snapshot,'crew_name',c.crew_name_snapshot) ORDER BY c.member_name_snapshot,c.member_id)
          FROM public.job_applied_record_crew c WHERE c.application_record_id=r.id),'[]'::jsonb) AS crew_members
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
     WHERE r.job_id=p_job_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
     ORDER BY r.start_at,r.id
  LOOP
    -- Astra r2 #7: build the product list once, so the checked list is the filed list.
    v_products:=public._field_work_pass_products(v_record.id);
    -- Astra r4 #4: a product-specific restricted-use answer must name a product this pass actually sprayed.
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(v_record.rup_values,'[]'::jsonb)) e
        WHERE NULLIF(e->>'product_id','') IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_products) pr WHERE pr->>'product_id'=e->>'product_id')) THEN
      RAISE EXCEPTION 'FIELD_JOB_CLOSE_RUP_PRODUCT: A pass has a restricted-use answer for a product it did not spray. Correct that pass first.';
    END IF;
    IF v_products IS NULL THEN RAISE EXCEPTION 'FIELD_JOB_CLOSE_PRODUCTS: Product details could not be built for a pass.'; END IF;
    -- Codex App P2: never file a product with no computable dose (no carrier rate and no recipe rate).
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_products) e
        WHERE jsonb_typeof(e->'quantity') IS DISTINCT FROM 'number' OR jsonb_typeof(e->'rate_per_acre') IS DISTINCT FROM 'number') THEN
      RAISE EXCEPTION 'FIELD_JOB_CLOSE_DOSE_REQUIRED: A product on a pass has no rate. Set the job carrier rate and re-save the pass, or correct the load.';
    END IF;
    v_record_number:=public.next_application_record_number();
    INSERT INTO public.application_records(record_number,source_type,source_id,customer_id,applicator_id,field_id,
      application_date,application_time,product_data,total_acres,total_volume,total_volume_unit,vehicle_id,
      weather_conditions,crew_members,notes,season,created_by,stock_deducted,job_applied_record_id,start_at,end_at,rup_values,
      applicator_name,applicator_license_number)
    -- Sol r10 HIGH 3: a sprayed extra field is filed under its stored payer, as the proof shows it, not the job's customer.
    VALUES(v_record_number,'job',p_job_id,
      CASE WHEN v_record.extra_field THEN COALESCE(v_record.extra_added_under_customer_id,v_job.customer_id) ELSE v_job.customer_id END,
      v_record.applicator_id,v_record.field_id,
      COALESCE(v_record.spray_date,v_record.application_date),(v_record.start_at AT TIME ZONE 'America/Chicago')::time,
      -- Astra r2: total spray volume is the pass acres at its carrier rate (close requires a rate).
      v_products,v_record.field_acres,v_record.field_acres*v_record.carrier_rate_gpa,'gal',v_record.vehicle_id,
      public._field_work_weather_json(v_record.id),
      v_record.crew_members,v_record.notes,v_job.season,v_actor,false,v_record.id,v_record.start_at,v_record.end_at,v_record.rup_values,
      -- Same applicator snapshots as the legacy writer (20260707050000): name, newest active license, else the profile's.
      (SELECT pr.full_name FROM public.profiles pr WHERE pr.id=v_record.applicator_id),
      COALESCE((SELECT al.license_number FROM public.applicator_licenses al WHERE al.profile_id=v_record.applicator_id
          AND al.is_active=true ORDER BY al.expiry_date DESC NULLS LAST LIMIT 1),
        (SELECT pr.applicator_license_number FROM public.profiles pr WHERE pr.id=v_record.applicator_id)))
    RETURNING id INTO v_app_record_id;
    INSERT INTO public.application_record_fields(application_record_id,field_id,acres,sort_order)
      VALUES(v_app_record_id,v_record.field_id,v_record.field_acres,0);
  END LOOP;
  PERFORM set_config('crx.field_review_close',p_job_id::text,true);
  -- Taha review MED 3: the PO/stock lock before the hold-sync trigger locks stock rows, as complete_job does.
  PERFORM pg_advisory_xact_lock(73492009);
  UPDATE public.jobs SET status='completed',completed_at=now() WHERE id=p_job_id;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'status','completed',
    'application_record_ids',COALESCE((SELECT jsonb_agg(ar.id ORDER BY ar.application_date,ar.id)
      FROM public.application_records ar WHERE ar.source_type='job' AND ar.source_id=p_job_id AND ar.job_applied_record_id IS NOT NULL),'[]'::jsonb));
  PERFORM public.save_idempotency(p_idempotency_key,'close_field_job',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'close_field_job',v_fp);
  RETURN v_result;
END;
$function$;

DROP FUNCTION public.finish_field_job_correction(uuid,uuid,text);
DROP FUNCTION public.start_field_job_correction(uuid,text,text);
DROP FUNCTION public.save_field_job_label_note(uuid,uuid,text,text);
DROP FUNCTION public.confirm_field_job_zero_price(uuid,uuid,text,text,text);
DROP FUNCTION public.decide_field_job_product(uuid,uuid,text,text,numeric,text,text);
DROP FUNCTION public.field_job_billing_ready(uuid);
DROP FUNCTION public.field_jobs_in_correction(uuid[]);
DROP FUNCTION public.get_field_job_usage(uuid);
DROP FUNCTION public._field_job_correction_result(uuid);
DROP FUNCTION public._field_job_billable_changed(jsonb,jsonb);
DROP FUNCTION public._field_job_tanks_by_pass(uuid);
DROP FUNCTION public._field_job_pass_tanks(uuid);
DROP FUNCTION public._field_job_office_write(uuid,uuid);
DROP FUNCTION public._field_job_file_records(uuid,uuid,uuid);
DROP FUNCTION public._field_job_capture_close_prices(uuid,boolean);
DROP FUNCTION public._field_job_close_checks(uuid);
DROP FUNCTION public._field_job_lock_tanks(uuid);
DROP FUNCTION public._field_job_ready_reasons(uuid);
DROP FUNCTION public._field_job_flags(uuid);
DROP FUNCTION public._field_job_label_check(uuid);
DROP FUNCTION public._field_job_label_unit(text);
DROP FUNCTION public._field_job_billable(uuid);
DROP FUNCTION public._field_job_usage_lines(uuid);
DROP FUNCTION public._field_job_usage_detail(uuid);
DROP FUNCTION public._field_job_tank_used(uuid[]);
DROP FUNCTION public._field_job_open_correction(uuid);
DROP FUNCTION public._field_job_is_invoiced(uuid);

DO $reverse_postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_work_assert_access(uuid,uuid,boolean)'::regprocedure) IS DISTINCT FROM '137f826b207e8ab3991a8a1a8ddeb3ad'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.correct_field_load(uuid,uuid,text,jsonb,text)'::regprocedure) IS DISTINCT FROM '26c13fd8d302e8cf470a107cef1024d1'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.close_field_job(uuid,text)'::regprocedure) IS DISTINCT FROM '39c86744b542627ba0a86c94ce824ffd'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public.end_field_job_unsprayed(uuid,text,text)'::regprocedure) IS DISTINCT FROM '8dfa7c049e6788d0d76814cd0db7cf3a'
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid='public._field_work_pass_products(uuid)'::regprocedure) IS DISTINCT FROM 'c86a58e7c19cceac5f995f1d46591e09' THEN
    RAISE EXCEPTION 'FIELD_25_REVERSE_POSTFLIGHT: a restored 2.2 body does not match the reviewed one';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
       AND p.proname IN ('_field_job_is_invoiced','_field_job_open_correction','_field_job_tank_used','_field_job_usage_detail',
             '_field_job_usage_lines','_field_job_billable','_field_job_label_check','_field_job_flags','_field_job_ready_reasons',
             '_field_job_lock_tanks','_field_job_close_checks','_field_job_capture_close_prices','_field_job_file_records',
             '_field_job_office_write','_field_job_correction_result','_field_job_billable_changed','_field_job_label_unit',
             '_field_job_pass_tanks','_field_job_tanks_by_pass','get_field_job_usage','field_job_billing_ready','field_jobs_in_correction',
             'decide_field_job_product','confirm_field_job_zero_price','save_field_job_label_note','start_field_job_correction',
             'finish_field_job_correction')) THEN
    RAISE EXCEPTION 'FIELD_25_REVERSE_POSTFLIGHT: a 2.5 function is still present';
  END IF;
END
$reverse_postflight$;
COMMIT;
