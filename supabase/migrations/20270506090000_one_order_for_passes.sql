-- 20270506090000_one_order_for_passes
-- Which pass is a field's latest decides whether acres are still reported left. Two passes that start in the same minute (two rigs on
-- one field, or a start time typed twice) were told apart by their random ids, so a field that was finished could still say acres
-- were left and stop the job from closing, or the other way round.
-- Now, after the start: the pass that finished later is the later one. A pass with no finish time counts as finished when it was first
-- saved. When those are equal, the one first saved later. Passes that start at different times read exactly as before.
-- Contract: docs/plans/2027-01-01-one-order-for-passes-CONTRACT.md.
--
-- Six functions, the ORDER BY only: the five that ask for a field's latest pass (_field_job_close_checks, close_field_remaining_acres,
-- get_field_job_work, get_mixable_jobs, _job_pre_notice_fields), and the lists of passes in get_field_job_work and
-- get_field_spray_record (an open job's; a finished job's filed records stay listed by date). _field_job_file_records keeps its order: there it decides only which of two spray
-- records gets the lower number. No argument, answer, owner, grant or setting changes, and no row.
--
-- NEEDS FIRST: 20270505240000 (get_mixable_jobs) and 20270506020000 (_job_pre_notice_fields). A function that is not the body known here stops this file, and nothing changes.
-- idempotency-body-check: exempt -- close_field_remaining_acres keeps its key check and receipt; only an ORDER BY inside it changes.
-- caller-analysis: _field_job_close_checks :: called only by close_field_job and finish_field_job_correction; EXECUTE stays with the owner
-- caller-analysis: close_field_remaining_acres :: the job page calls it signed in; same arguments and answer, grants untouched
-- caller-analysis: get_field_job_work :: the job page and the applicator phone call it signed in; same arguments and answer, grants untouched
-- caller-analysis: get_mixable_jobs :: the mixer tablet calls it signed in; same columns, grants untouched
-- caller-analysis: _job_pre_notice_fields :: called only by the before-spraying notice functions; EXECUTE stays with the owner
-- caller-analysis: get_field_spray_record :: no screen calls it today; same arguments and answer, grants untouched
-- ROLLBACK: scripts/smoke/one-order-for-passes-reverse.sql (one transaction).

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _pass_order_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF (SELECT transaction_id FROM _pass_order_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'PASS_ORDER_PREFLIGHT: run this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM (VALUES
        ('public._field_job_close_checks(uuid)', '73daf6a49d9206ad5991a5feaecdecee', 'v', 'postgres=X/postgres'),
        ('public.close_field_remaining_acres(uuid,uuid,numeric,text,text)', '1ef0a73c165468ccf5547664fee7c125', 'v', 'authenticated=X/postgres postgres=X/postgres'),
        ('public.get_field_job_work(uuid)', '2efcbc7f749c4343b38a845316079a6e', 's', 'authenticated=X/postgres postgres=X/postgres'),
        ('public.get_mixable_jobs()', '324d7e47cd2afc759246d979a7746b7a', 's', 'authenticated=X/postgres postgres=X/postgres'),
        ('public._job_pre_notice_fields(uuid)', '0a999ed2995d40100b880873c22c5923', 's', 'postgres=X/postgres'),
        ('public.get_field_spray_record(uuid,uuid)', 'f8afa5811b3bf35c1a47dde4adf2e36b', 's', 'authenticated=X/postgres postgres=X/postgres')) AS pin(sig, body_md5, volatility, acl)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND NOT p.proisstrict AND p.proparallel = 'u' AND p.provolatile::text = pin.volatility AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = pin.acl) <> 6 THEN
    RAISE EXCEPTION 'PASS_ORDER_PREFLIGHT: a function is not the body, mode, owner, setting or grants it is known to have. Find out what changed it first.';
  END IF;
END
$preflight$;

-- Each body is the one in use; only its ORDER BY over passes changed.
CREATE OR REPLACE FUNCTION public._field_job_close_checks(p_job_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_active_total numeric;
BEGIN
  -- Every planned field needs a kept/active pass, unless an office closure accounts for all planned acres.
  IF EXISTS (
    SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id
      -- Sol r3: a pass corrected to zero acres does not account for its field; it needs sprayed acres or a closure.
      AND NOT EXISTS (SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
                       WHERE r.job_id=p_job_id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed'
                         AND f.applied_acres>0)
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
       ORDER BY f.field_id,r.start_at DESC NULLS LAST,COALESCE(r.end_at,r.created_at) DESC,r.created_at DESC,r.id DESC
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
  -- Astra r2 #3 / Taha review LOW 3 / Luna r19 MED: every load on the job, sprayed or not; customer-supplied draws no stock.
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
  -- Label maximum (Mason, 2026-12-21, option B): a warning, never a block. Passes over a size's label maximum show in
  -- get_field_job_usage (label_over, LABEL_RATE_OVER) with an optional office note; a hard gate is a named follow-up.
END;
$function$;

CREATE OR REPLACE FUNCTION public.close_field_remaining_acres(
  p_job_id uuid,p_field_id uuid,p_acres numeric,p_reason text,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb; v_id uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before closing remaining acres.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close reported acres.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF p_acres IS NULL OR p_acres<0 OR p_acres::text IN ('NaN','Infinity','-Infinity') OR NULLIF(btrim(p_reason),'') IS NULL THEN
    RAISE EXCEPTION 'FIELD_WORK_CLOSURE_INVALID: Enter finite non-negative acres and a reason.';
  END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  -- Astra r3 #13: field scope is checked only under the job lock below, after the receipt, so a retry of a committed
  -- closure returns its receipt even if the field left the scope meanwhile.
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'job_id',p_job_id,'field_id',p_field_id,'acres',p_acres,'reason',p_reason));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'close_field_remaining_acres',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=p_job_id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'close_field_remaining_acres',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_replay:=public._field_work_receipt(p_idempotency_key,'close_field_remaining_acres',v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_OFFICE_ONLY: Only the office can close reported acres.'; END IF;
  -- Check scope under the job lock: a plan edit may have removed the field while we waited. Astra r3 #12: any field
  -- with an active pass is in scope, as close checks its reported acres even after it left the plan.
  IF NOT EXISTS(SELECT 1 FROM public.job_fields WHERE job_id=p_job_id AND field_id=p_field_id)
    AND NOT EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND f.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed') THEN
    RAISE EXCEPTION 'FIELD_WORK_CLOSURE_FIELD: This field is not in the job close scope.';
  END IF;
  -- A closure settles unsprayed planned acres or the latest reported acres left; it may not exceed both (Astra r2:
  -- planned acres less the field's active sprayed acres, not the whole plan).
  IF p_acres>GREATEST(COALESCE(public._field_work_planned_acres(p_job_id,p_field_id),0)
      -COALESCE((SELECT sum(rf.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
        WHERE r.job_id=p_job_id AND rf.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed'),0),
      COALESCE((SELECT rf.acres_left FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
        WHERE r.job_id=p_job_id AND rf.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed'
        ORDER BY r.start_at DESC NULLS LAST,COALESCE(r.end_at,r.created_at) DESC,r.created_at DESC,r.id DESC LIMIT 1),0)) THEN
    RAISE EXCEPTION 'FIELD_WORK_CLOSURE_TOO_LARGE: Closed acres cannot exceed the field''s planned or reported remaining acres.';
  END IF;
  -- Luna r17 MED 10: stamp after the locks, so a pass edit that committed while this waited sorts before the closure.
  INSERT INTO public.field_job_acre_closures(job_id,field_id,acres_closed,reason,closed_by,closed_at)
    VALUES(p_job_id,p_field_id,p_acres,btrim(p_reason),v_actor,clock_timestamp()) RETURNING id INTO v_id;
  v_result:=jsonb_build_object('success',true,'job_id',p_job_id,'field_id',p_field_id,'closure_id',v_id,'acres_closed',p_acres);
  PERFORM public.save_idempotency(p_idempotency_key,'close_field_remaining_acres',v_result);
  INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,result)
    VALUES (v_actor,p_idempotency_key,'close_field_remaining_acres',v_fp,v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'close_field_remaining_acres',v_fp);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_field_job_work(p_job_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view field work.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  SELECT jsonb_build_object(
    'job_id',v_job.id,'job_number',v_job.job_number,'status',v_job.status,
    'ready_for_review',(v_job.status='in_progress' AND v_job.field_work_done_at IS NOT NULL),
    'field_work_done_at',v_job.field_work_done_at,
    'planned_acres',COALESCE((SELECT sum(public._field_work_planned_acres(jf.job_id,jf.field_id)) FROM public.job_fields jf WHERE jf.job_id=v_job.id),0),
    'applied_acres',COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'),0),
    'fields',COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id',x.field_id,'field_name',x.field_name,
      'planned_acres',x.planned_acres,'sprayed_acres',x.sprayed_acres,'closed_acres',x.closed_acres,
      'acres_left',greatest(0,x.planned_acres-x.sprayed_acres-x.closed_acres),'reported_acres_left',x.reported_left,
      'state',x.state,'rup_prompts',x.rup_prompts)
      ORDER BY x.field_name) FROM (
      -- Astra r2: an unplanned extra has no planned acres; the catalog acreage would show acres left that were never planned.
      -- 20270418030000: the field's active restricted-use questions for its state, so a crew can answer them on the first
      -- pass (the prompt table is admin-read only).
      SELECT scope.field_id,f.field_name,f.state,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('prompt_id',rp.id,'field_key',rp.field_key,'label',rp.label) ORDER BY rp.sort_order,rp.field_key)
          FROM public.restricted_use_state_prompts rp WHERE rp.is_active AND rp.state=f.state),'[]'::jsonb) AS rup_prompts,
        CASE WHEN jf.field_id IS NULL THEN 0
          ELSE COALESCE(jf.acres_to_treat,f.override_acres,f.measured_acres,f.total_acres,0) END AS planned_acres,
        COALESCE((SELECT sum(rf.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          WHERE r.job_id=v_job.id AND rf.field_id=scope.field_id AND r.review_decision IS DISTINCT FROM 'removed'),0) AS sprayed_acres,
        -- Close asks again for acres a pass reports left when that pass was saved after the closure; this total follows it.
        COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=scope.field_id
            AND NOT EXISTS (SELECT 1 FROM (SELECT rf.acres_left,r.updated_at FROM public.job_applied_records r
                JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
               WHERE r.job_id=v_job.id AND rf.field_id=scope.field_id AND r.review_decision IS DISTINCT FROM 'removed'
               ORDER BY r.start_at DESC NULLS LAST,COALESCE(r.end_at,r.created_at) DESC,r.created_at DESC,r.id DESC LIMIT 1) latest WHERE latest.acres_left>0 AND latest.updated_at>=c.closed_at)
          ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0) AS closed_acres,
        COALESCE((SELECT rf.acres_left FROM public.job_applied_records r JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
          WHERE r.job_id=v_job.id AND rf.field_id=scope.field_id AND r.review_decision IS DISTINCT FROM 'removed'
          ORDER BY r.start_at DESC NULLS LAST,COALESCE(r.end_at,r.created_at) DESC,r.created_at DESC,r.id DESC LIMIT 1),0) AS reported_left
       FROM (SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id=v_job.id UNION
             SELECT DISTINCT f.field_id FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
              -- Astra r3 #12: any field with an active pass, so a field that left the plan still shows its reported acres.
              WHERE r.job_id=v_job.id AND f.field_id IS NOT NULL AND r.review_decision IS DISTINCT FROM 'removed') scope
       JOIN public.fields f ON f.id=scope.field_id LEFT JOIN public.job_fields jf ON jf.job_id=v_job.id AND jf.field_id=scope.field_id
    ) x),'[]'::jsonb),
    'passes',COALESCE((SELECT jsonb_agg(jsonb_build_object('record_id',r.id,'applicator_id',r.applicator_id,'vehicle_id',r.vehicle_id,
      'application_date',r.application_date,'spray_date',COALESCE(r.spray_date,r.application_date),'start_at',r.start_at,'end_at',r.end_at,
      'entry_source',r.entry_source,'entry_version',r.entry_version,'review_decision',r.review_decision,'review_reason',r.review_reason,
      'notes',r.notes,'created_by',r.created_by,'applied_acres',r.applied_acres,'carrier_rate_gpa',r.carrier_rate_gpa,
      -- Same shape save_field_work_pass takes, so an edit can send these back unchanged (it replaces them).
      'start_weather',jsonb_build_object('time',r.start_weather_time,'temp_f',r.start_temp_f,'wind_direction',r.start_wind_direction,
        'wind_mph',r.start_wind_mph,'humidity_pct',r.start_humidity_pct,'source',r.start_weather_source),
      'end_weather',jsonb_build_object('time',r.end_weather_time,'temp_f',r.end_temp_f,'wind_direction',r.end_wind_direction,
        'wind_mph',r.end_wind_mph,'humidity_pct',r.end_humidity_pct,'source',r.end_weather_source),
      'beginning_tach',r.beginning_tach,'end_tach',r.end_tach,
      'crew_member_ids',COALESCE((SELECT jsonb_agg(c.member_id ORDER BY c.member_id) FROM public.job_applied_record_crew c
        WHERE c.application_record_id=r.id),'[]'::jsonb),
      'duplicate',
      r.review_decision IS NULL AND
      EXISTS(SELECT 1 FROM public.job_applied_records other JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=other.id
        JOIN public.job_applied_record_fields thisf ON thisf.application_record_id=r.id
        -- Sol r16 HIGH 2 / Luna r17 HIGH 1: an undecided pass stays flagged while a live pass shares its field and date;
        -- keeping the other pass does not clear this one. Same rule close applies.
        WHERE other.job_id=v_job.id AND other.id<>r.id AND other.review_decision IS DISTINCT FROM 'removed'
          AND thisf.applied_acres>0 AND ofl.applied_acres>0 AND ofl.field_id=thisf.field_id
          AND COALESCE(other.spray_date,other.application_date)=COALESCE(r.spray_date,r.application_date)),
      'field',jsonb_build_object('field_id',f.field_id,'extra_field',f.extra_field,'extra_field_note',f.extra_field_note,
        'extra_added_under_customer_id',f.extra_added_under_customer_id,'acres_left',f.acres_left,'resume_note',f.resume_note,
        'rup_values',f.rup_values,'field_name',fld.field_name,
        'rup_prompts',COALESCE((SELECT jsonb_agg(jsonb_build_object('prompt_id',p.id,'field_key',p.field_key,'label',p.label)
          ORDER BY p.sort_order,p.field_key) FROM public.restricted_use_state_prompts p WHERE p.state=fld.state AND p.is_active),'[]'::jsonb)),
      'segments',COALESCE((SELECT jsonb_agg(jsonb_build_object('segment_id',s.id,'load_id',s.load_id,
        'sprayed_revision_id',s.sprayed_revision_id,'applied_acres',s.applied_acres,'current_revision_id',l.current_revision_id,
        'changed',s.sprayed_revision_id IS DISTINCT FROM l.current_revision_id)
        ORDER BY s.created_at,s.id) FROM public.job_applied_record_segments s JOIN public.field_loads l ON l.id=s.load_id
          WHERE s.record_field_id=f.id),'[]'::jsonb)) ORDER BY r.start_at,COALESCE(r.end_at,r.created_at),r.created_at,r.id)
      FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      LEFT JOIN public.fields fld ON fld.id=f.field_id WHERE r.job_id=v_job.id),'[]'::jsonb),
    -- Astra r2 LOW: a closed job shows no open-job close blockers.
    'close_blockers',CASE WHEN v_job.status IN ('completed','invoiced') THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(msg) FROM (VALUES
      (CASE WHEN COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r
        JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'),0)<=0
        THEN 'There are no active sprayed acres. Use Ended unsprayed to finish the job.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_fields jf WHERE jf.job_id=v_job.id AND NOT EXISTS(
        SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
         WHERE r.job_id=v_job.id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed')
        AND COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=jf.field_id ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)<public._field_work_planned_acres(jf.job_id,jf.field_id))
        THEN 'A planned field needs a pass or a full-acre closure.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id WHERE lj.job_id=v_job.id
        AND (l.leftover_disposition IS NULL OR l.leftover_recorded_revision_id IS DISTINCT FROM l.current_revision_id)) THEN 'A load needs a current leftover disposition.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0 AND COALESCE(r.carrier_rate_gpa,0)<=0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0)
        THEN 'A pass with carried-in mix needs a carrier rate: set the job rate, then re-save the pass.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed'
          AND r.applied_acres>0 AND EXISTS(SELECT 1 FROM jsonb_array_elements(public._field_work_pass_products(r.id)) e
        WHERE jsonb_typeof(e->'quantity') IS DISTINCT FROM 'number' OR jsonb_typeof(e->'rate_per_acre') IS DISTINCT FROM 'number'))
        THEN 'A product on a pass has no rate: set the job carrier rate and re-save the pass, or correct the load.' END),
      -- Luna r22 MED 6: mirror close's FIELD_JOB_CLOSE_RUP_PRODUCT check.
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(f.rup_values,'[]'::jsonb)) e WHERE NULLIF(e->>'product_id','') IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(public._field_work_pass_products(r.id)) pr WHERE pr->>'product_id'=e->>'product_id')))
        THEN 'A pass has a restricted-use answer for a product it did not spray: correct that pass first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id JOIN public.field_loads l ON l.id=s.load_id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
          AND public._field_work_carried_unconverted(l.carried_in_from_load_id))
        THEN 'Carried-in mix holds a product with no stock-unit conversion: correct that load first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.field_load_jobs lj JOIN public.field_loads l ON l.id=lj.load_id
          JOIN public.field_load_inputs i ON i.revision_id=l.current_revision_id
        WHERE lj.job_id=v_job.id AND i.stock_amount IS NULL AND i.input_amount>0 AND NOT COALESCE(i.source_customer_supplied,false))
        THEN 'A load holds a product with no stock-unit conversion, so no stock was taken: correct that load first.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        JOIN public.job_applied_record_segments s ON s.record_field_id=f.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND public._field_work_load_has_add(s.load_id))
        THEN 'A pass sprayed a load that had product added mid-tank: closing such a job is not supported yet.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
          JOIN public.job_applied_records o ON o.job_id=r.job_id AND o.id<>r.id AND o.review_decision IS DISTINCT FROM 'removed'
          JOIN public.job_applied_record_fields ofl ON ofl.application_record_id=o.id AND ofl.field_id=f.field_id
        WHERE r.job_id=v_job.id AND r.review_decision IS NULL AND f.applied_acres>0 AND ofl.applied_acres>0
          AND COALESCE(o.spray_date,o.application_date)=COALESCE(r.spray_date,r.application_date))
        THEN 'A pass may duplicate another on the same field and date: keep or remove it first.' END),
      (CASE WHEN public._field_work_history_too_long(v_job.id)
        THEN 'A sprayed tank has more than 100 carried-in tanks or corrections behind it, so its dose cannot be filed yet.' END),
      (CASE WHEN public._field_work_dose_unmeasured(v_job.id)
        THEN 'Every pass needs a carrier rate and every load it sprayed needs its tank gallons: set the job carrier rate and re-save the pass, or correct the load.' END),
      (CASE WHEN public._field_work_load_overdrawn(v_job.id)
        THEN 'A tank this job sprayed or carried from has more gallons sprayed plus leftover than it held, or a pass with no carrier rate: correct the pass acres, rate or leftover.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.application_records ar JOIN public.blend_tickets bt ON bt.id=ar.source_id
          WHERE ar.source_type='blend_ticket' AND bt.job_id=v_job.id)
        THEN 'The blend ticket is already filed as a spray record: undo that filing before closing.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
        WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
          AND (f.field_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.job_applied_record_segments s WHERE s.record_field_id=f.id)))
        THEN 'A positive-acre pass needs a field and a load segment.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM (
        SELECT DISTINCT ON (f.field_id) f.field_id,f.acres_left,r.updated_at
          FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
         WHERE r.job_id=v_job.id AND r.review_decision IS DISTINCT FROM 'removed' AND f.field_id IS NOT NULL
         ORDER BY f.field_id,r.start_at DESC NULLS LAST,COALESCE(r.end_at,r.created_at) DESC,r.created_at DESC,r.id DESC
      ) latest WHERE COALESCE(latest.acres_left,0)>
        COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=v_job.id AND c.field_id=latest.field_id AND c.closed_at>latest.updated_at ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0))
        THEN 'Reported acres remain open.' END)) AS blockers(msg) WHERE msg IS NOT NULL),'[]'::jsonb) END
  ) INTO v_result;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_mixable_jobs()
RETURNS TABLE(job_id uuid,job_number text,customer_name text,field_names text[],rig_id uuid,rig_name text,
  planned_acres numeric,acres_sprayed_to_date numeric,acres_left numeric,latest_mix jsonb,rig_last_load jsonb,carried_leftover_gallons numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active
      AND (p.role='admin' OR (p.role='sales_rep' AND NOT coalesce('jobs'=ANY(p.denied_pages),false)) OR p.role='applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  RETURN QUERY
  SELECT j.id,j.job_number,c.farm_name,
    COALESCE((SELECT array_agg(f.field_name ORDER BY f.field_name) FROM public.job_fields jf JOIN public.fields f ON f.id=jf.field_id WHERE jf.job_id=j.id),'{}'),
    j.vehicle_id,v.vehicle_name,
    COALESCE(j.total_acres,(SELECT sum(public._field_work_planned_acres(jf.job_id,jf.field_id)) FROM public.job_fields jf WHERE jf.job_id=j.id),0),
    COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
       WHERE r.job_id=j.id AND r.review_decision IS DISTINCT FROM 'removed'),0),
    -- Astra r3 #7: field by field, each planned field's sprayed plus closed acres count up to its planned acres only, so a
    -- late pass on a closed field or spraying on an unplanned extra never reduces what the other planned fields still need.
    GREATEST(0,COALESCE(j.total_acres,(SELECT sum(public._field_work_planned_acres(jf.job_id,jf.field_id)) FROM public.job_fields jf WHERE jf.job_id=j.id),0)
       -COALESCE((SELECT sum(LEAST(public._field_work_planned_acres(jf.job_id,jf.field_id),
            COALESCE((SELECT sum(f.applied_acres) FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
              WHERE r.job_id=j.id AND f.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed'),0)
           +COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c WHERE c.job_id=j.id AND c.field_id=jf.field_id
              AND NOT EXISTS (SELECT 1 FROM (SELECT rf.acres_left,r.updated_at FROM public.job_applied_records r
                  JOIN public.job_applied_record_fields rf ON rf.application_record_id=r.id
                 WHERE r.job_id=j.id AND rf.field_id=jf.field_id AND r.review_decision IS DISTINCT FROM 'removed'
                 ORDER BY r.start_at DESC NULLS LAST,COALESCE(r.end_at,r.created_at) DESC,r.created_at DESC,r.id DESC LIMIT 1) latest WHERE latest.acres_left>0 AND latest.updated_at>=c.closed_at)
              ORDER BY c.closed_at DESC,c.id DESC LIMIT 1),0)))
          FROM public.job_fields jf WHERE jf.job_id=j.id),0)),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',i.product_id,'product_name',i.product_name,'rate_per_acre',i.rate_per_acre,
      'rate_unit',i.rate_unit,'amount',i.input_amount,'unit',i.input_unit,'source_vendor_id',i.source_vendor_id,
      'source_vendor_name',i.source_vendor_name,'source_label',CASE WHEN i.source_customer_supplied THEN '(customer)' ELSE i.source_vendor_name END,
      'customer_supplied',i.source_customer_supplied,'warehouse',i.stock_location) ORDER BY i.product_name,i.id)
      FROM (SELECT fl.current_revision_id FROM public.field_load_jobs lj JOIN public.field_loads fl ON fl.id=lj.load_id
        WHERE lj.job_id=j.id ORDER BY fl.confirmed_at DESC,fl.id DESC LIMIT 1) latest
        JOIN public.field_load_inputs i ON i.revision_id=latest.current_revision_id
          -- With what was added at the tank, as in get_job_field_loads.
          AND NOT i.is_carried_in AND (i.originating_job_id=j.id OR (i.originating_job_id IS NULL AND i.input_amount>0))),'[]'::jsonb),
    (SELECT public._field_load_public_json(ll.id) FROM public.field_loads ll JOIN public.field_load_jobs lj ON lj.load_id=ll.id
      WHERE lj.job_id=j.id AND NOT EXISTS(SELECT 1 FROM public.field_load_jobs ended_lj JOIN public.jobs ended_j ON ended_j.id=ended_lj.job_id
           WHERE ended_lj.load_id=ll.id AND (ended_j.invoice_id IS NOT NULL OR ended_j.status='invoiced'))
        AND (public._field_work_is_office(auth.uid()) OR ll.confirmed_by=auth.uid() OR EXISTS(
          SELECT 1 FROM public.field_load_jobs visible_lj WHERE visible_lj.load_id=ll.id AND
            (EXISTS(SELECT 1 FROM public.field_load_jobs open_lj JOIN public.jobs open_j ON open_j.id=open_lj.job_id
              WHERE open_lj.load_id=ll.id AND open_j.status IN ('scheduled','in_progress') AND open_j.stock_path='batch' AND open_j.deleted_at IS NULL)
             OR public._is_job_applicator(visible_lj.job_id) OR public._is_dispatched_to_me(visible_lj.job_id))))
      ORDER BY ll.confirmed_at DESC,ll.id DESC LIMIT 1),
    (SELECT ll.leftover_gallons FROM public.field_loads ll WHERE ll.vehicle_id=j.vehicle_id AND ll.leftover_disposition='carried'
      AND ll.carried_in_taken_by_load_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM public.field_load_jobs ended_lj JOIN public.jobs ended_j ON ended_j.id=ended_lj.job_id
        WHERE ended_lj.load_id=ll.id AND (ended_j.invoice_id IS NOT NULL OR ended_j.status='invoiced'))
      AND (public._field_work_is_office(auth.uid()) OR ll.confirmed_by=auth.uid() OR EXISTS(
        SELECT 1 FROM public.field_load_jobs visible_lj WHERE visible_lj.load_id=ll.id AND
          (EXISTS(SELECT 1 FROM public.field_load_jobs open_lj JOIN public.jobs open_j ON open_j.id=open_lj.job_id
            WHERE open_lj.load_id=ll.id AND open_j.status IN ('scheduled','in_progress') AND open_j.stock_path='batch' AND open_j.deleted_at IS NULL)
           OR public._is_job_applicator(visible_lj.job_id) OR public._is_dispatched_to_me(visible_lj.job_id))))
      ORDER BY ll.confirmed_at DESC,ll.id DESC LIMIT 1)
  FROM public.jobs j JOIN public.customers c ON c.id=j.customer_id LEFT JOIN public.vehicles v ON v.id=j.vehicle_id
  -- Mason 2026-12-06 ("Any active applicator"): every active applicator may mix for any open batch job, so the list is
  -- not narrowed to the caller's own assignments (the role check above admits only active staff).
  WHERE j.stock_path='batch' AND j.status IN ('scheduled','in_progress') AND j.deleted_at IS NULL AND j.invoice_id IS NULL
  ORDER BY j.job_date,j.job_number;
END;
$function$;

CREATE OR REPLACE FUNCTION public._job_pre_notice_fields(p_job_id uuid)
RETURNS TABLE(field_id uuid, field_name text, expected boolean, possible_double boolean, spot_acres numeric)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH job AS (
    SELECT j.id, j.stock_path = 'batch' AS tank FROM public.jobs j WHERE j.id = p_job_id
  ), kept AS MATERIALIZED (
    SELECT r.id, rf.field_id, rf.applied_acres, rf.acres_left, r.start_at, COALESCE(r.end_at, r.created_at) AS finished, r.created_at, r.updated_at, r.review_decision IS NULL AS undecided,
           COALESCE(r.spray_date, r.application_date) AS day
      FROM job j
      JOIN public.job_applied_records r ON r.job_id = j.id AND r.review_decision IS DISTINCT FROM 'removed'
      JOIN public.job_applied_record_fields rf ON rf.application_record_id = r.id
     WHERE j.tank
  ), latest AS (
    SELECT DISTINCT ON (k.field_id) k.field_id, COALESCE(k.acres_left, 0) AS acres_left, k.updated_at
      FROM kept k WHERE k.field_id IS NOT NULL
     ORDER BY k.field_id, k.start_at DESC NULLS LAST, k.finished DESC, k.created_at DESC, k.id DESC
  ), scope AS (
    SELECT s.field_id, bool_or(s.planned) AS planned
      FROM (SELECT jf.field_id, true AS planned FROM job j JOIN public.job_fields jf ON jf.job_id = j.id
            UNION ALL SELECT k.field_id, false FROM kept k WHERE k.field_id IS NOT NULL) s
     GROUP BY s.field_id
  ), counted AS (
    SELECT s.field_id, f.field_name, s.planned, COALESCE(l.acres_left, 0) AS reported_left,
           CASE WHEN s.planned THEN COALESCE(public._field_work_planned_acres(p_job_id, s.field_id), 0) ELSE 0 END AS planned_acres,
           COALESCE((SELECT sum(k.applied_acres) FROM kept k WHERE k.field_id = s.field_id), 0) AS sprayed_acres,
           -- A closure settles the planned acres unless a later save of the latest pass reports acres left.
           COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c
              WHERE c.job_id = p_job_id AND c.field_id = s.field_id AND NOT COALESCE(l.acres_left > 0 AND l.updated_at >= c.closed_at, false)
              ORDER BY c.closed_at DESC, c.id DESC LIMIT 1), 0) AS closed_acres,
           -- It settles the acres that pass reported only when it came after it.
           COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c
              WHERE c.job_id = p_job_id AND c.field_id = s.field_id AND c.closed_at > l.updated_at
              ORDER BY c.closed_at DESC, c.id DESC LIMIT 1), 0) AS closed_since,
           EXISTS (SELECT 1 FROM kept k JOIN kept o ON o.field_id = k.field_id AND o.id <> k.id AND o.day = k.day
              WHERE k.field_id = s.field_id AND k.undecided AND k.applied_acres > 0 AND o.applied_acres > 0) AS possible_double
      FROM scope s JOIN public.fields f ON f.id = s.field_id LEFT JOIN latest l ON l.field_id = s.field_id
  )
  SELECT c.field_id, c.field_name::text,
         NOT (SELECT j.tank FROM job j)
           OR (c.planned AND c.planned_acres <= 0)
           OR c.planned_acres - c.sprayed_acres - c.closed_acres > 0
           OR c.reported_left > c.closed_since
           OR c.possible_double,
         c.possible_double, NULL::numeric
    FROM counted c
  UNION ALL
  SELECT NULL::uuid, NULL::text, false, false, k.acres_left FROM kept k WHERE k.field_id IS NULL AND k.acres_left > 0
$function$;

CREATE OR REPLACE FUNCTION public.get_field_spray_record(p_job_id uuid, p_field_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job public.jobs%ROWTYPE; v_result jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in to view spray records.'; END IF;
  v_job:=public._field_work_assert_access(p_job_id,v_actor,false);
  IF v_job.status IN ('completed','invoiced') THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('application_record_id',ar.id,'record_number',ar.record_number,
      'field_id',ar.field_id,'application_date',ar.application_date,'applicator_id',ar.applicator_id,'vehicle_id',ar.vehicle_id,
      'start_at',ar.start_at,'end_at',ar.end_at,'total_acres',ar.total_acres,'total_volume',ar.total_volume,
      'total_volume_unit',ar.total_volume_unit,'product_data',ar.product_data,
      'weather_conditions',ar.weather_conditions,'crew_members',ar.crew_members,'rup_values',ar.rup_values,
      'being_corrected',ar.being_corrected)
      ORDER BY ar.application_date,ar.id),'[]'::jsonb) INTO v_result FROM public.application_records ar
      WHERE ar.source_type='job' AND ar.source_id=p_job_id AND ar.field_id=p_field_id;
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object('record_id',r.id,'field_id',f.field_id,
      'application_date',COALESCE(r.spray_date,r.application_date),'start_at',r.start_at,'end_at',r.end_at,
      'applicator_id',r.applicator_id,'vehicle_id',r.vehicle_id,'acres',f.applied_acres,'total_acres',f.applied_acres,
      'total_volume',f.applied_acres*r.carrier_rate_gpa,'total_volume_unit',CASE WHEN r.carrier_rate_gpa IS NOT NULL THEN 'gal' END,
      'product_data',public._field_work_pass_products(r.id),
      'weather_conditions',public._field_work_weather_json(r.id),
      'crew_members',COALESCE((SELECT jsonb_agg(jsonb_build_object('member_id',c.member_id,'member_name',c.member_name_snapshot,
        'crew_id',c.crew_id_snapshot,'crew_name',c.crew_name_snapshot) ORDER BY c.member_name_snapshot,c.member_id)
        FROM public.job_applied_record_crew c WHERE c.application_record_id=r.id),'[]'::jsonb),
      'rup_values',f.rup_values) ORDER BY r.start_at,COALESCE(r.end_at,r.created_at),r.created_at,r.id),'[]'::jsonb)
      INTO v_result FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND f.field_id=p_field_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0;
  END IF;
  RETURN v_result;
END;
$function$;

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM (VALUES
        ('public._field_job_close_checks(uuid)', 'cce8218fdb96f5d92911c2f2f061bc11', 'v', 'postgres=X/postgres'),
        ('public.close_field_remaining_acres(uuid,uuid,numeric,text,text)', 'babc05cd6b1bd27470e78f6384d8a639', 'v', 'authenticated=X/postgres postgres=X/postgres'),
        ('public.get_field_job_work(uuid)', '8e62a6167c3ad27d4e60e85830f235b0', 's', 'authenticated=X/postgres postgres=X/postgres'),
        ('public.get_mixable_jobs()', '2bc9619d8b6b3002f72cd4fa392efd2d', 's', 'authenticated=X/postgres postgres=X/postgres'),
        ('public._job_pre_notice_fields(uuid)', '82c0ee52146cd752b520dc238aca40aa', 's', 'postgres=X/postgres'),
        ('public.get_field_spray_record(uuid,uuid)', 'ac3ca7793a5a38cc783cd52bbfc882b8', 's', 'authenticated=X/postgres postgres=X/postgres')) AS pin(sig, body_md5, volatility, acl)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND NOT p.proisstrict AND p.proparallel = 'u' AND p.provolatile::text = pin.volatility AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = pin.acl) <> 6 THEN
    RAISE EXCEPTION 'PASS_ORDER_POSTFLIGHT: a function has another body, mode, owner, setting or grant';
  END IF;
END
$postflight$;
