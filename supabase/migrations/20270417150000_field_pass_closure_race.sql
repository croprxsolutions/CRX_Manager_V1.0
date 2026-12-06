-- Field 2.2 follow-up (PR #3027 merged without it): a pass change that overlaps an office "close remaining acres" on
-- the same field could store its acres-left report with an updated_at (transaction start) earlier than the closure's
-- closed_at (stamped after the job lock), so close and the work reader treated that report as settled. All of these
-- take the job row lock; under it, a crew or office pass save, an office restore/keep/clear, and an office note link
-- that find a closure on the field stamped at or after their own start now refuse once with FIELD_PASS_CHANGED, and the
-- retry sorts after the closure. Re-emits save_field_work_pass, review_field_work_pass and link_field_work_pass_field
-- from 20270417120000 (md5 pinned before and after) with only that check added. No schema, row, grant or money change.

DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)'::regprocedure) IS DISTINCT FROM 'ce08c80d81cedf066ba05a8f7bc07264' THEN
    RAISE EXCEPTION 'FIELD_CLOSURE_RACE_PREFLIGHT: save_field_work_pass is not the reviewed 20270417120000 body';
  END IF;
  PERFORM set_config('crx.field_closure_race_meta_0', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)'::regprocedure), true);
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.review_field_work_pass(uuid,text,text,integer,text)'::regprocedure) IS DISTINCT FROM 'bf4e762d0cd5d14ef7a97dbd01291f75' THEN
    RAISE EXCEPTION 'FIELD_CLOSURE_RACE_PREFLIGHT: review_field_work_pass is not the reviewed 20270417120000 body';
  END IF;
  PERFORM set_config('crx.field_closure_race_meta_1', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.review_field_work_pass(uuid,text,text,integer,text)'::regprocedure), true);
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.link_field_work_pass_field(uuid,uuid,integer,text)'::regprocedure) IS DISTINCT FROM 'b636c640a5d5f11f768fe77c2e8f59a1' THEN
    RAISE EXCEPTION 'FIELD_CLOSURE_RACE_PREFLIGHT: link_field_work_pass_field is not the reviewed 20270417120000 body';
  END IF;
  PERFORM set_config('crx.field_closure_race_meta_2', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.link_field_work_pass_field(uuid,uuid,integer,text)'::regprocedure), true);
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.save_field_work_pass(
  p_job_id uuid, p_pass jsonb, p_record_id uuid DEFAULT NULL,
  p_expected_version integer DEFAULT NULL, p_load_finished jsonb DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid(); v_job public.jobs%ROWTYPE; v_existing public.job_applied_records%ROWTYPE;
  v_fingerprint text; v_replay jsonb; v_result jsonb; v_record_id uuid; v_field_id uuid;
  v_start timestamptz; v_end timestamptz; v_spray_date date; v_acres numeric; v_acres_left numeric;
  v_field_note text; v_extra boolean := false; v_added_under uuid;
  v_segments jsonb; v_segment jsonb; v_load_id uuid; v_revision uuid; v_observed uuid;
  v_segment_acres numeric; v_segment_total numeric := 0; v_application_record_field_id uuid;
  v_current_field uuid; v_current_date date; v_current_acres numeric;
  v_member_id uuid; v_member record; v_gauge jsonb; v_gauge_load public.field_loads%ROWTYPE;
  v_exceeds boolean; v_lock_count integer; v_review_reset boolean; v_rate numeric;
  v_rup jsonb; v_rup_count bigint; v_receipt jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before saving field work.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.' USING ERRCODE = '22023';
  END IF;
  IF p_pass IS NULL OR jsonb_typeof(p_pass) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'FIELD_PASS_INVALID: Pass details must be an object.';
  END IF;
  v_job := public._field_work_assert_access(p_job_id, v_actor, false);
  IF p_record_id IS NOT NULL AND (p_expected_version IS NULL OR p_expected_version < 1) THEN
    RAISE EXCEPTION 'FIELD_PASS_CHANGED: Reload this pass before editing it.';
  END IF;
  IF p_record_id IS NULL AND p_expected_version IS NOT NULL THEN
    RAISE EXCEPTION 'FIELD_PASS_INVALID: A new pass cannot include an expected version.';
  END IF;
  IF COALESCE(p_pass->>'start_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
    RAISE EXCEPTION 'FIELD_PASS_TIME_INVALID: Start time must be an ISO date and time with its UTC offset.';
  END IF;
  v_start := (p_pass->>'start_at')::timestamptz;
  IF COALESCE(p_pass->>'end_at','') <> '' THEN
    IF p_pass->>'end_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
      RAISE EXCEPTION 'FIELD_PASS_TIME_INVALID: End time must be an ISO date and time with its UTC offset.';
    END IF;
    v_end := (p_pass->>'end_at')::timestamptz;
  END IF;
  IF v_end IS NOT NULL AND v_end < v_start THEN RAISE EXCEPTION 'FIELD_PASS_TIME_INVALID: End time cannot be before start time.'; END IF;
  -- Astra r3 #6: a late office paper entry names who really sprayed, with what rig and crew, even if since deactivated
  -- or retired; crew saving their own work must be active.
  IF NULLIF(p_pass->>'applicator_id','') IS NULL THEN
    RAISE EXCEPTION 'FIELD_PASS_APPLICATOR_INVALID: Choose an active applicator for the pass.';
  END IF;
  IF NOT public._field_work_is_office(v_actor) AND (p_pass->>'applicator_id')::uuid IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'FIELD_PASS_APPLICATOR_SCOPE: You can only save work under your own applicator name.';
  END IF;
  v_spray_date := (v_start AT TIME ZONE 'America/Chicago')::date;
  v_field_id := NULLIF(p_pass->>'field_id','')::uuid;
  v_field_note := NULLIF(btrim(p_pass->>'extra_field_note'),'');
  v_acres := COALESCE(public._field_work_parse_finite_numeric(NULLIF(p_pass->>'applied_acres','')), 0);
  v_acres_left := public._field_work_parse_finite_numeric(NULLIF(p_pass->>'acres_left',''));
  IF v_acres < 0 THEN
    RAISE EXCEPTION 'FIELD_PASS_ACRES_INVALID: Applied acres must be zero or greater.';
  END IF;
  IF v_acres_left < 0 THEN RAISE EXCEPTION 'FIELD_PASS_ACRES_INVALID: Acres left must be zero or greater.'; END IF;
  -- Sol r15 HIGH 3 (Mason "Fix both"): the pass records the rate it was sprayed at; omitted, it keeps its saved rate or
  -- takes the job's, so a paper pass entered after a job-rate change can carry its own.
  v_rate := public._field_work_parse_finite_numeric(NULLIF(p_pass->>'carrier_rate_gpa',''));
  IF v_rate IS NOT NULL AND v_rate <= 0 THEN RAISE EXCEPTION 'FIELD_PASS_RATE_INVALID: Gallons per acre must be greater than zero.'; END IF;
  v_segments := COALESCE(p_pass->'segments','[]'::jsonb);
  -- An edit that omits segments would otherwise delete the pass's load attribution; require them explicitly.
  IF p_record_id IS NOT NULL AND NOT (p_pass ? 'segments') AND EXISTS(SELECT 1 FROM public.job_applied_record_segments s
      JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
      -- Luna r17 LOW 15: only a pass on this (access-checked) job is probed.
      JOIN public.job_applied_records r0 ON r0.id=f.application_record_id AND r0.job_id=p_job_id
      WHERE f.application_record_id=p_record_id) THEN
    RAISE EXCEPTION 'FIELD_PASS_SEGMENTS_REQUIRED: Send this pass''s load segments with the edit.';
  END IF;
  IF jsonb_typeof(v_segments) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'FIELD_PASS_SEGMENTS_INVALID: Segments must be a JSON array.'; END IF;
  IF p_pass ? 'rup_values' AND jsonb_typeof(p_pass->'rup_values') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_PASS_RUP_INVALID: Restricted-use answers must be an array.';
  END IF;

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id',v_actor,'job_id',p_job_id,'pass',p_pass,'record_id',p_record_id,
    'expected_version',p_expected_version,'load_finished',p_load_finished));
  v_replay := public.check_idempotency_intent(p_idempotency_key,'save_field_work_pass',v_actor,v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY_RESULT: Saved retry result is invalid.'; END IF;
    RETURN v_replay->'result';
  END IF;
  v_receipt := public._field_work_receipt(p_idempotency_key,'save_field_work_pass',v_fingerprint);
  IF v_receipt IS NOT NULL THEN RETURN v_receipt; END IF;

  -- Codex App P2: a gauge takes the gauge load's rig lock first, like record_field_load_leftover and confirm_field_load
  -- (rig, then jobs, then loads), so a 'carried' gauge and the rig's next load confirm serialize.
  IF p_load_finished IS NOT NULL THEN
    PERFORM 1 FROM public.vehicles v WHERE v.id=(SELECT l.vehicle_id FROM public.field_loads l
      WHERE l.id=NULLIF(p_load_finished->>'load_id','')::uuid) FOR NO KEY UPDATE;
  END IF;
  -- Lock every job affected by this pass or by a shared segment/gauge load, then all loads by id.
  PERFORM j.id FROM public.jobs j WHERE j.id = p_job_id OR j.id IN (
    SELECT lj.job_id FROM public.field_load_jobs lj WHERE lj.load_id IN (
      SELECT NULLIF(s->>'load_id','')::uuid FROM jsonb_array_elements(v_segments) s
      UNION SELECT NULLIF(p_load_finished->>'load_id','')::uuid WHERE p_load_finished IS NOT NULL))
    ORDER BY j.id FOR NO KEY UPDATE;
  SELECT count(*) INTO v_lock_count FROM public.jobs j WHERE j.id = p_job_id;
  IF v_lock_count <> 1 THEN RAISE EXCEPTION 'FIELD_WORK_JOB_NOT_FOUND: This job is unavailable.'; END IF;
  v_job := public._field_work_assert_access(p_job_id,v_actor,false);
  v_replay := public.check_idempotency_intent(p_idempotency_key,'save_field_work_pass',v_actor,v_fingerprint);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_receipt := public._field_work_receipt(p_idempotency_key,'save_field_work_pass',v_fingerprint);
  IF v_receipt IS NOT NULL THEN RETURN v_receipt; END IF;
  v_job := public._field_work_assert_access(p_job_id,v_actor,true);
  -- Astra r3 #11 / Luna r18 MED: applicator and rig are checked after the replay lookup and the lock wait, so a
  -- retry of a committed save still gets its receipt after either is deactivated.
  -- Astra r4 #17: so is the crew's own-name rule, in case the caller's role changed while waiting.
  IF NOT public._field_work_is_office(v_actor) AND (p_pass->>'applicator_id')::uuid IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'FIELD_PASS_APPLICATOR_SCOPE: You can only save work under your own applicator name.';
  END IF;
  IF NULLIF(p_pass->>'applicator_id','') IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles p
      WHERE p.id=(p_pass->>'applicator_id')::uuid AND p.role='applicator' AND (p.is_active OR public._field_work_is_office(v_actor))) THEN
    RAISE EXCEPTION 'FIELD_PASS_APPLICATOR_INVALID: Choose an active applicator for the pass.';
  END IF;
  IF NULLIF(p_pass->>'vehicle_id','') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.vehicles v
      WHERE v.id=(p_pass->>'vehicle_id')::uuid AND (v.status='active' OR public._field_work_is_office(v_actor))) THEN
    RAISE EXCEPTION 'FIELD_PASS_RIG_INVALID: Choose an active rig for the pass.';
  END IF;
  -- Luna r18 HIGH (checked after the replay lookup, Luna r19 MED, so a retry survives a deactivated prompt): each answer must name an active prompt for the field's state (and, if given, a restricted-use
  -- product), once, with a text value; the stored prompt key and label come from the prompt, not the phone.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(p_pass->'rup_values','[]'::jsonb)) e
      WHERE jsonb_typeof(e) IS DISTINCT FROM 'object' OR jsonb_typeof(e->'value') IS DISTINCT FROM 'string'
        OR COALESCE(e->>'prompt_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        OR (NULLIF(e->>'product_id','') IS NOT NULL AND e->>'product_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) THEN
    RAISE EXCEPTION 'FIELD_PASS_RUP_INVALID: Each restricted-use answer needs a prompt and a text value.';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('prompt_id',rp.id,'field_key',rp.field_key,'label',rp.label,
      'product_id',NULLIF(x.e->>'product_id','')::uuid,'value',x.e->>'value') ORDER BY x.ord),'[]'::jsonb), count(*)
    INTO v_rup, v_rup_count
    FROM jsonb_array_elements(COALESCE(p_pass->'rup_values','[]'::jsonb)) WITH ORDINALITY x(e,ord)
    JOIN public.fields fld ON fld.id=v_field_id
    JOIN public.restricted_use_state_prompts rp ON rp.id=(x.e->>'prompt_id')::uuid AND rp.is_active AND rp.state=fld.state
   WHERE NULLIF(x.e->>'product_id','') IS NULL
      OR EXISTS(SELECT 1 FROM public.products pr WHERE pr.id=(x.e->>'product_id')::uuid AND pr.is_rup);
  IF v_rup_count<>jsonb_array_length(COALESCE(p_pass->'rup_values','[]'::jsonb))
     OR (SELECT count(*) FROM (SELECT DISTINCT e->>'prompt_id',COALESCE(e->>'product_id','') FROM jsonb_array_elements(v_rup) e) d)<>v_rup_count THEN
    RAISE EXCEPTION 'FIELD_PASS_RUP_INVALID: A restricted-use answer names a prompt not active for this field''s state, a product that is not restricted-use, or repeats an answer.';
  END IF;
  -- Astra r2 #8: the tanks upstream in their carry chains too (as close locks them), since this save stamps them.
  PERFORM l.id FROM public.field_loads l WHERE l.id IN (
    WITH RECURSIVE chain AS (
      SELECT NULLIF(s->>'load_id','')::uuid AS id FROM jsonb_array_elements(v_segments) s
      UNION SELECT NULLIF(p_load_finished->>'load_id','')::uuid WHERE p_load_finished IS NOT NULL
      UNION
      SELECT up.carried_in_from_load_id FROM public.field_loads up JOIN chain c ON c.id=up.id
       WHERE up.carried_in_from_load_id IS NOT NULL AND up.carried_in_gallons>0)
    SELECT id FROM chain)
    ORDER BY l.id FOR UPDATE;

  IF p_record_id IS NOT NULL THEN
    SELECT r.* INTO v_existing FROM public.job_applied_records r WHERE r.id = p_record_id AND r.job_id = p_job_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_PASS_NOT_FOUND: This work pass is unavailable.'; END IF;
    IF v_existing.entry_version IS DISTINCT FROM p_expected_version THEN RAISE EXCEPTION 'FIELD_PASS_CHANGED: This pass changed on another device. Reload it.'; END IF;
    -- Sol r8 HIGH 3 (Mason "Yes, same rule"): other office users edit only as an admin or the job's creator, like removal.
    IF v_existing.created_by IS DISTINCT FROM v_actor AND v_existing.applicator_id IS DISTINCT FROM v_actor
       AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin')
       AND NOT (public._field_work_is_office(v_actor)
                AND EXISTS(SELECT 1 FROM public.jobs j WHERE j.id=p_job_id AND j.created_by=v_actor)) THEN
      RAISE EXCEPTION 'FIELD_PASS_EDITOR: Only an admin, the job''s creator, whoever entered this pass or its named applicator can edit it.';
    END IF;
    -- Sol r10 HIGH 1: an edit must not quietly undo the office's removal and count the acres again.
    IF v_existing.review_decision='removed' THEN
      RAISE EXCEPTION 'FIELD_PASS_REMOVED: The office removed this pass. Ask the office to undo the removal before editing it.';
    END IF;
    SELECT f.field_id,r.spray_date,f.applied_acres,f.extra_added_under_customer_id
      INTO v_current_field,v_current_date,v_current_acres,v_added_under
      FROM public.job_applied_record_fields f JOIN public.job_applied_records r ON r.id=f.application_record_id
     WHERE f.application_record_id=p_record_id;
  END IF;
  -- Sol r16 HIGH 1: a crew sent to one field of a split job records passes on its own open fields only (an unplanned
  -- extra stays allowed under its open assignment); the job's applicator and the office are not limited.
  IF NOT public._field_work_is_office(v_actor) AND NOT public._is_job_applicator(p_job_id) AND EXISTS (
      SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id AND jf.field_id IN (v_field_id,v_current_field)
        AND NOT public._field_work_my_dispatch(p_job_id,jf.field_id,true)) THEN
    RAISE EXCEPTION 'FIELD_WORK_FIELD_SCOPE: This field is not assigned to you on this job.';
  END IF;
  -- 20270417150000: this transaction's updated_at will be its start time, so a closure that committed on this field after
  -- that start (while this waited on the job lock) would sort after the change and look like it settled this report.
  -- Refuse once; the retry starts after the closure and sorts after it.
  IF EXISTS(SELECT 1 FROM public.field_job_acre_closures c WHERE c.job_id=p_job_id
      AND c.field_id IN (v_field_id,v_current_field) AND c.closed_at>=now()) THEN
    RAISE EXCEPTION 'FIELD_PASS_CHANGED: The office just closed acres on this field. Refresh and save again.';
  END IF;
  IF v_field_id IS NOT NULL THEN
    -- Astra r2 #13: split writers hold the field row FOR UPDATE; share-lock the target and planned fields (id order) so
    -- extra eligibility and the stored payer read one committed split.
    PERFORM 1 FROM public.fields fl WHERE fl.id=v_field_id OR fl.id IN (SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id=p_job_id)
      ORDER BY fl.id FOR SHARE;
    -- A saved extra stays an extra on its stored payer even if the office later plans the field.
    IF p_record_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.job_applied_record_fields f
        WHERE f.application_record_id=p_record_id AND f.field_id=v_field_id AND f.extra_field) THEN
      v_extra := true;
    ELSIF NOT EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id AND jf.field_id=v_field_id) THEN
      -- Luna r22 LOW 7: a crew's newly named extra must still be an active field, as the picker shows.
      IF public._field_work_is_office(v_actor) OR (EXISTS(SELECT 1 FROM public.fields fa WHERE fa.id=v_field_id AND fa.is_active)
          AND public._field_work_extra_eligible(p_job_id,v_field_id,v_spray_date)) THEN
        v_extra := true;
      ELSE
        RAISE EXCEPTION 'FIELD_EXTRA_NOT_ELIGIBLE: This field is not available for the job payer group.';
      END IF;
      -- Astra r2 #12: a planned pass whose field left the plan has no stored payer yet; resolve it now.
      IF v_extra AND (p_record_id IS NULL OR v_current_field IS DISTINCT FROM v_field_id OR v_added_under IS NULL) THEN
        v_added_under:=COALESCE(public._field_work_extra_payer(p_job_id,v_field_id,v_spray_date),
          CASE WHEN public._field_work_is_office(v_actor) THEN v_job.customer_id END);
      END IF;
    END IF;
  ELSIF v_field_note IS NULL THEN
    RAISE EXCEPTION 'FIELD_PASS_FIELD_REQUIRED: Choose a field or enter a note for the location.';
  END IF;
  IF v_field_id IS NULL THEN v_extra := false; END IF;

  FOR v_segment IN SELECT value FROM jsonb_array_elements(v_segments)
  LOOP
    v_load_id := NULLIF(v_segment->>'load_id','')::uuid;
    v_revision := NULLIF(v_segment->>'sprayed_revision_id','')::uuid;
    v_observed := NULLIF(v_segment->>'observed_revision_id','')::uuid;
    v_segment_acres := public._field_work_parse_finite_numeric(NULLIF(v_segment->>'applied_acres',''));
    IF v_load_id IS NULL OR v_revision IS NULL OR v_observed IS NULL OR v_segment_acres IS NULL OR v_segment_acres <= 0 THEN
      RAISE EXCEPTION 'FIELD_PASS_SEGMENT_INVALID: Each load segment needs a load, revision, observed revision, and positive acres.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id=v_load_id AND lj.job_id=p_job_id) THEN
      RAISE EXCEPTION 'FIELD_PASS_LOAD_SCOPE: This load is not linked to the job.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.field_load_revisions r WHERE r.id=v_revision AND r.load_id=v_load_id) THEN
      RAISE EXCEPTION 'FIELD_PASS_SEGMENT_INVALID: The sprayed revision does not belong to this load.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.field_loads l WHERE l.id=v_load_id AND l.current_revision_id=v_observed) THEN
      RAISE EXCEPTION 'FIELD_LOAD_CHANGED: This load changed. Reload its current mix before saving.';
    END IF;
    v_segment_total := v_segment_total + v_segment_acres;
  END LOOP;
  IF jsonb_array_length(v_segments) > 0 THEN v_acres := v_segment_total; END IF;
  IF v_acres > 0 AND v_field_id IS NULL THEN RAISE EXCEPTION 'FIELD_PASS_FIELD_REQUIRED: Applied acres require a named field.'; END IF;

  PERFORM set_config('crx.field_work_entry',p_job_id::text,true);
  IF p_record_id IS NULL THEN
    INSERT INTO public.job_applied_records(job_id,applicator_id,vehicle_id,application_date,spray_date,start_at,end_at,
      applied_acres,notes,created_by,entry_source,start_weather_time,start_temp_f,start_wind_direction,start_wind_mph,
      start_humidity_pct,start_weather_source,end_weather_time,end_temp_f,end_wind_direction,end_wind_mph,end_humidity_pct,
      end_weather_source,beginning_tach,end_tach,carrier_rate_gpa)
    VALUES (p_job_id,NULLIF(p_pass->>'applicator_id','')::uuid,NULLIF(p_pass->>'vehicle_id','')::uuid,
      v_spray_date,v_spray_date,v_start,v_end,v_acres,NULLIF(p_pass->>'notes',''),v_actor,
      CASE WHEN public._field_work_is_office(v_actor) THEN 'office' ELSE 'phone' END,
      NULLIF(p_pass#>>'{start_weather,time}','')::time,public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,temp_f}','')),
      NULLIF(p_pass#>>'{start_weather,wind_direction}',''),public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,wind_mph}','')),
      public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,humidity_pct}','')),NULLIF(p_pass#>>'{start_weather,source}',''),
      NULLIF(p_pass#>>'{end_weather,time}','')::time,public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,temp_f}','')),
      NULLIF(p_pass#>>'{end_weather,wind_direction}',''),public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,wind_mph}','')),
      public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,humidity_pct}','')),NULLIF(p_pass#>>'{end_weather,source}',''),
      public._field_work_parse_finite_numeric(NULLIF(p_pass->>'beginning_tach','')),public._field_work_parse_finite_numeric(NULLIF(p_pass->>'end_tach','')),
      COALESCE(v_rate,v_job.carrier_rate_gpa))
    RETURNING id INTO v_record_id;
  ELSE
    v_record_id := p_record_id; -- v_current_* and v_added_under were read under the row lock above; never re-read here.
    -- Astra r3 #8: the rate this edit stores, computed once, so a repaired missing or zero rate also clears a kept review.
    v_rate := COALESCE(v_rate,NULLIF(v_existing.carrier_rate_gpa,0),v_job.carrier_rate_gpa);
    -- Astra r2: an office review covers what it saw; a new field, date, acres, applicator, rig or load split clears it.
    v_review_reset := v_current_field IS DISTINCT FROM v_field_id OR v_current_date IS DISTINCT FROM v_spray_date
      OR v_current_acres IS DISTINCT FROM v_acres
      OR v_existing.applicator_id IS DISTINCT FROM NULLIF(p_pass->>'applicator_id','')::uuid
      OR v_existing.vehicle_id IS DISTINCT FROM NULLIF(p_pass->>'vehicle_id','')::uuid
      OR v_existing.carrier_rate_gpa IS DISTINCT FROM v_rate
      OR COALESCE((SELECT jsonb_agg(jsonb_build_array(s.load_id,s.sprayed_revision_id,s.applied_acres) ORDER BY s.load_id,s.sprayed_revision_id,s.applied_acres)
           FROM public.job_applied_record_segments s JOIN public.job_applied_record_fields f ON f.id=s.record_field_id
          WHERE f.application_record_id=p_record_id),'[]'::jsonb)
         IS DISTINCT FROM COALESCE((SELECT jsonb_agg(jsonb_build_array(NULLIF(e->>'load_id','')::uuid,NULLIF(e->>'sprayed_revision_id','')::uuid,
           public._field_work_parse_finite_numeric(NULLIF(e->>'applied_acres','')))
           ORDER BY NULLIF(e->>'load_id','')::uuid,NULLIF(e->>'sprayed_revision_id','')::uuid,public._field_work_parse_finite_numeric(NULLIF(e->>'applied_acres','')))
           FROM jsonb_array_elements(v_segments) e),'[]'::jsonb);
    UPDATE public.job_applied_records SET
      applicator_id=NULLIF(p_pass->>'applicator_id','')::uuid,
      vehicle_id=NULLIF(p_pass->>'vehicle_id','')::uuid, application_date=v_spray_date,spray_date=v_spray_date,
      start_at=v_start,end_at=v_end,applied_acres=v_acres,notes=NULLIF(p_pass->>'notes',''),
      start_weather_time=NULLIF(p_pass#>>'{start_weather,time}','')::time,start_temp_f=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,temp_f}','')),
      start_wind_direction=NULLIF(p_pass#>>'{start_weather,wind_direction}',''),start_wind_mph=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,wind_mph}','')),
      start_humidity_pct=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{start_weather,humidity_pct}','')),start_weather_source=NULLIF(p_pass#>>'{start_weather,source}',''),
      end_weather_time=NULLIF(p_pass#>>'{end_weather,time}','')::time,end_temp_f=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,temp_f}','')),
      end_wind_direction=NULLIF(p_pass#>>'{end_weather,wind_direction}',''),end_wind_mph=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,wind_mph}','')),
      end_humidity_pct=public._field_work_parse_finite_numeric(NULLIF(p_pass#>>'{end_weather,humidity_pct}','')),end_weather_source=NULLIF(p_pass#>>'{end_weather,source}',''),
      beginning_tach=public._field_work_parse_finite_numeric(NULLIF(p_pass->>'beginning_tach','')),end_tach=public._field_work_parse_finite_numeric(NULLIF(p_pass->>'end_tach','')),
      entry_version=entry_version+1,
      -- A re-save fills a missing or zero snapshot (Codex App P2, Sol r15 MED); a sent rate replaces it.
      carrier_rate_gpa=v_rate,
      review_decision=CASE WHEN v_review_reset THEN NULL ELSE review_decision END,
      review_by=CASE WHEN v_review_reset THEN NULL ELSE review_by END,
      review_at=CASE WHEN v_review_reset THEN NULL ELSE review_at END,
      review_reason=CASE WHEN v_review_reset THEN NULL ELSE review_reason END
     WHERE id=p_record_id;
    DELETE FROM public.job_applied_record_fields WHERE application_record_id=p_record_id;
  END IF;
  INSERT INTO public.job_applied_record_fields(application_record_id,field_id,applied_acres,extra_field,
    extra_field_note,extra_added_under_customer_id,acres_left,resume_note,rup_values)
  VALUES (v_record_id,v_field_id,v_acres,v_extra,v_field_note,
    CASE WHEN v_extra THEN COALESCE(v_added_under,v_job.customer_id) END,
    v_acres_left,NULLIF(p_pass->>'resume_note',''),v_rup)
  RETURNING id INTO v_application_record_field_id;
  INSERT INTO public.job_applied_record_segments(record_field_id,load_id,sprayed_revision_id,applied_acres)
  SELECT v_application_record_field_id,NULLIF(s->>'load_id','')::uuid,NULLIF(s->>'sprayed_revision_id','')::uuid,
         NULLIF(s->>'applied_acres','')::numeric FROM jsonb_array_elements(v_segments) s;
  -- Astra r2 #8: a tank used only through carry-over was sprayed too, so mark every tank upstream in the chain.
  UPDATE public.field_loads l SET work_ever_linked_at=COALESCE(l.work_ever_linked_at,now())
   WHERE l.work_ever_linked_at IS NULL AND l.id IN (
     WITH RECURSIVE chain AS (
       SELECT s.load_id AS id FROM public.job_applied_record_segments s WHERE s.record_field_id=v_application_record_field_id
       UNION
       SELECT up.carried_in_from_load_id FROM public.field_loads up JOIN chain c ON c.id=up.id
        WHERE up.carried_in_from_load_id IS NOT NULL AND up.carried_in_gallons>0)
     SELECT id FROM chain);
  DELETE FROM public.job_applied_record_crew WHERE application_record_id=v_record_id;
  IF jsonb_typeof(COALESCE(p_pass->'crew_member_ids','[]'::jsonb)) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_PASS_CREW_INVALID: Crew members must be an array.';
  END IF;
  FOR v_member_id IN SELECT value::text::uuid FROM jsonb_array_elements_text(COALESCE(p_pass->'crew_member_ids','[]'::jsonb))
  LOOP
    SELECT gm.id,gm.name AS member_name,gc.id AS crew_id,gc.name AS crew_name INTO v_member
      FROM public.ground_crew_members gm LEFT JOIN public.ground_crews gc ON gc.id=gm.crew_id
     WHERE gm.id=v_member_id AND (gm.is_active OR public._field_work_is_office(v_actor));
    IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_PASS_CREW_INVALID: A selected crew member is unavailable.'; END IF;
    INSERT INTO public.job_applied_record_crew(application_record_id,member_id,member_name_snapshot,crew_id_snapshot,crew_name_snapshot)
    VALUES(v_record_id,v_member.id,v_member.member_name,v_member.crew_id,v_member.crew_name);
  END LOOP;
  IF p_load_finished IS NOT NULL THEN
    IF jsonb_typeof(p_load_finished) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'FIELD_LOAD_LEFTOVER_INVALID: Gauge details must be an object.'; END IF;
    v_load_id := NULLIF(p_load_finished->>'load_id','')::uuid;
    v_observed := NULLIF(p_load_finished->>'observed_revision_id','')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj WHERE lj.load_id=v_load_id AND lj.job_id=p_job_id) THEN
      RAISE EXCEPTION 'FIELD_PASS_LOAD_SCOPE: The gauge load is not linked to the job.';
    END IF;
    SELECT l.* INTO v_gauge_load FROM public.field_loads l WHERE l.id=v_load_id FOR UPDATE;
    IF NOT FOUND OR v_gauge_load.current_revision_id IS DISTINCT FROM v_observed
       OR v_gauge_load.leftover_recorded_revision_id IS NOT DISTINCT FROM v_observed THEN
      RAISE EXCEPTION 'FIELD_LOAD_CHANGED: This load changed. Reload its current mix before recording the gauge.';
    END IF;
    IF v_gauge_load.vehicle_id IS DISTINCT FROM NULLIF(p_pass->>'vehicle_id','')::uuid THEN -- Astra r2 #10
      RAISE EXCEPTION 'FIELD_PASS_RIG_MISMATCH: Record the gauge on a load this pass''s rig carried.';
    END IF;
    v_segment_acres := public._field_work_parse_finite_numeric(NULLIF(p_load_finished->>'leftover_gallons',''));
    IF v_segment_acres IS NULL OR v_segment_acres < 0
       OR COALESCE(p_load_finished->>'disposition','') NOT IN ('ran_dry','carried','to_tote','none') THEN
      RAISE EXCEPTION 'FIELD_LOAD_LEFTOVER_INVALID: Enter a valid leftover amount and disposition.';
    END IF;
    -- Luna r18 MED: carried-in mix is liquid in the tank too, so 'none' needs neither water nor carry.
    IF (p_load_finished->>'disposition'='none' AND (v_gauge_load.water_gallons<>0 OR v_gauge_load.carried_in_gallons<>0 OR v_segment_acres<>0))
       OR (p_load_finished->>'disposition'='ran_dry' AND v_segment_acres<>0)
       OR (p_load_finished->>'disposition' IN ('carried','to_tote') AND v_segment_acres=0) THEN
      RAISE EXCEPTION 'FIELD_LOAD_LEFTOVER_INVALID: The leftover amount does not match its disposition.';
    END IF;
    IF p_load_finished->>'disposition'='carried' AND EXISTS (SELECT 1 FROM public.field_loads newer
      WHERE newer.vehicle_id=v_gauge_load.vehicle_id AND (newer.confirmed_at,newer.id)>(v_gauge_load.confirmed_at,v_gauge_load.id)) THEN
      RAISE EXCEPTION 'FIELD_LOAD_CARRY_REQUIRES_LAST: Only the rig''s latest load can be marked carried.';
    END IF;
    IF v_gauge_load.carried_in_taken_by_load_id IS NOT NULL AND
      (v_gauge_load.leftover_gallons IS DISTINCT FROM v_segment_acres OR v_gauge_load.leftover_disposition IS DISTINCT FROM p_load_finished->>'disposition') THEN
      RAISE EXCEPTION 'FIELD_LOAD_CARRY_ALREADY_TAKEN: A later load already used this carry; leftover details cannot change.';
    END IF;
    -- Luna r17 MED 11: same shared-load invoice guard as record_field_load_leftover.
    IF EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id=lj.job_id
                WHERE lj.load_id=v_load_id AND (j.invoice_id IS NOT NULL OR j.status='invoiced'))
       OR EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.blend_tickets bt ON bt.job_id=lj.job_id
        JOIN public.invoices i ON i.blend_ticket_id=bt.id
        WHERE lj.load_id=v_load_id AND i.deleted_at IS NULL AND COALESCE(i.status,'') NOT IN ('voided','cancelled')) THEN
      RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED: A job sharing this load is already invoiced, so its leftover cannot change.';
    END IF;
    v_exceeds := v_segment_acres > v_gauge_load.finished_gallons + v_gauge_load.carried_in_gallons;
    UPDATE public.field_loads SET leftover_gallons=v_segment_acres,leftover_disposition=p_load_finished->>'disposition',
      leftover_recorded_revision_id=v_observed,requires_review=requires_review OR v_exceeds,
      review_flags=CASE WHEN v_exceeds THEN ARRAY(SELECT DISTINCT x FROM unnest(review_flags||ARRAY['LEFTOVER_EXCEEDS_TANK']) x ORDER BY x) ELSE review_flags END
      WHERE id=v_load_id;
  END IF;
  -- Astra r1 #4: these loads are locked above, so a closed job's filing can no longer be outrun by this save.
  IF public._field_work_filed_tank_overdrawn(ARRAY(SELECT NULLIF(s->>'load_id','')::uuid FROM jsonb_array_elements(v_segments) s
      UNION SELECT NULLIF(p_load_finished->>'load_id','')::uuid WHERE p_load_finished IS NOT NULL)) THEN
    RAISE EXCEPTION 'FIELD_LOAD_FILED_TANK_OVERDRAWN: A closed job already used this tank. This change would spray more from it than it held, or has no carrier rate; set the job rate, or correct the acres or leftover.';
  END IF;
  -- Taha review MED 3: the PO/stock lock before the hold-sync trigger locks stock rows, as complete_job does.
  PERFORM pg_advisory_xact_lock(73492009);
  UPDATE public.jobs SET status='in_progress' WHERE id=p_job_id AND status='scheduled';
  PERFORM public.recompute_job_applied_acres(p_job_id);
  IF v_acres > 0 AND EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.id=v_record_id AND r.review_decision IS DISTINCT FROM 'removed') THEN
    PERFORM public._field_work_capture_prices(p_job_id,v_spray_date,'first_spray');
    -- Codex App P2: a product that reached this job only in carried-in mix gets a load-add snapshot dated to the
    -- receiving load's confirmation, like a product added to a load (the load-add trigger sees only fresh inputs).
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
     WHERE f.application_record_id=v_record_id AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons>0
       AND c.amount>0 -- Astra r4 #14: a carried product corrected to zero gets no price.
     ORDER BY p.id,l.confirmed_at
    ON CONFLICT (job_id, product_id) DO NOTHING;
  END IF;
  SELECT jsonb_build_object('success',true,'job_id',p_job_id,'record_id',v_record_id,
    'entry_version',(SELECT entry_version FROM public.job_applied_records WHERE id=v_record_id),
    'applied_acres',v_acres,'spray_date',v_spray_date,
    -- Luna r18 LOW: same rule as the reader and close (both passes with acres, this one undecided).
    'duplicate',v_acres>0 AND (SELECT review_decision FROM public.job_applied_records WHERE id=v_record_id) IS NULL
      AND EXISTS(SELECT 1 FROM public.job_applied_records r JOIN public.job_applied_record_fields f ON f.application_record_id=r.id
      WHERE r.job_id=p_job_id AND r.id<>v_record_id AND r.review_decision IS DISTINCT FROM 'removed' AND f.applied_acres>0
        AND f.field_id=v_field_id AND COALESCE(r.spray_date,r.application_date)=v_spray_date)) INTO v_result;
  PERFORM public.save_idempotency(p_idempotency_key,'save_field_work_pass',v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'save_field_work_pass',v_fingerprint);
  IF p_record_id IS NULL THEN
    INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,record_id,result)
      VALUES (v_actor,p_idempotency_key,'save_field_work_pass',v_fingerprint,v_record_id,v_result);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.review_field_work_pass(
  p_record_id uuid,p_decision text,p_reason text,p_expected_version integer,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job_id uuid; v_fp text; v_replay jsonb; v_result jsonb; v_job public.jobs%ROWTYPE; v_version integer;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before reviewing work.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_REVIEW_ROLE: Only the office can review work passes.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  IF COALESCE(p_decision,'') NOT IN ('removed','kept','clear') OR (p_decision='removed' AND NULLIF(btrim(p_reason),'') IS NULL) THEN
    RAISE EXCEPTION 'FIELD_WORK_REVIEW_INVALID: Removed passes need a reason.';
  END IF;
  SELECT job_id INTO v_job_id FROM public.job_applied_records WHERE id=p_record_id;
  IF v_job_id IS NULL THEN RAISE EXCEPTION 'FIELD_PASS_NOT_FOUND: This work pass is unavailable.'; END IF;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'record_id',p_record_id,
    'decision',p_decision,'reason',p_reason,'expected_version',p_expected_version));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'review_field_work_pass',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=v_job_id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'review_field_work_pass',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_replay:=public._field_work_receipt(p_idempotency_key,'review_field_work_pass',v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_REVIEW_ROLE: Only the office can review work passes.'; END IF;
  PERFORM 1 FROM public.job_applied_records WHERE id=p_record_id AND job_id=v_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_PASS_NOT_FOUND: This work pass is unavailable.'; END IF;
  SELECT entry_version INTO v_version FROM public.job_applied_records WHERE id=p_record_id;
  IF v_version IS DISTINCT FROM p_expected_version THEN RAISE EXCEPTION 'FIELD_PASS_CHANGED: This pass changed. Reload it before reviewing.'; END IF;
  IF p_decision IN ('kept','clear') THEN
    -- 20270417150000: this transaction's updated_at will be its start time, so a closure that committed on this field after
    -- that start (while this waited on the job lock) would sort after the change and look like it settled this report.
    -- Refuse once; the retry starts after the closure and sorts after it.
    IF EXISTS(SELECT 1 FROM public.field_job_acre_closures c WHERE c.job_id=v_job_id
        AND c.field_id IN (SELECT f.field_id FROM public.job_applied_record_fields f WHERE f.application_record_id=p_record_id) AND c.closed_at>=now()) THEN
      RAISE EXCEPTION 'FIELD_PASS_CHANGED: Acres on this field were just closed. Reload the job and review again.';
    END IF;
  END IF;
  -- Sol r7 (Mason "fix it"): removing recorded spraying is limited to an admin, the job's creator or whoever entered the pass.
  IF p_decision='removed' AND v_actor IS DISTINCT FROM v_job.created_by
      AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin')
      AND NOT EXISTS(SELECT 1 FROM public.job_applied_records r WHERE r.id=p_record_id AND r.created_by=v_actor) THEN
    RAISE EXCEPTION 'FIELD_WORK_REMOVE_ROLE: Only an admin, the job''s creator or whoever entered this pass can remove it.';
  END IF;
  IF p_decision IN ('kept','clear') AND EXISTS(SELECT 1 FROM public.job_applied_record_fields f WHERE f.application_record_id=p_record_id
      AND f.field_id IS NOT NULL AND NOT f.extra_field
      AND NOT EXISTS(SELECT 1 FROM public.job_fields jf WHERE jf.job_id=v_job_id AND jf.field_id=f.field_id)) THEN
    RAISE EXCEPTION 'FIELD_PLAN_FIELD_HAS_WORK: Put this field back on the job before restoring the pass.';
  END IF;
  -- Astra r1 #3: lock the pass's tanks, as a downstream close does, so a restore and that close serialize.
  PERFORM l.id FROM public.field_loads l WHERE l.id IN (SELECT s.load_id FROM public.job_applied_record_fields f
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id WHERE f.application_record_id=p_record_id)
    ORDER BY l.id FOR UPDATE;
  PERFORM set_config('crx.field_work_entry',v_job_id::text,true);
  UPDATE public.job_applied_records SET review_decision=CASE WHEN p_decision='clear' THEN NULL ELSE p_decision END,
    review_by=CASE WHEN p_decision='clear' THEN NULL ELSE v_actor END,
    review_at=CASE WHEN p_decision='clear' THEN NULL ELSE now() END,
    review_reason=CASE WHEN p_decision='clear' THEN NULL ELSE NULLIF(btrim(p_reason),'') END,
    entry_version=entry_version+1 WHERE id=p_record_id;
  INSERT INTO public.job_applied_record_reviews(application_record_id,decision,reason,review_by)
    VALUES(p_record_id,p_decision,NULLIF(btrim(p_reason),''),v_actor);
  IF p_decision<>'removed' AND public._field_work_filed_tank_overdrawn(ARRAY(SELECT s.load_id FROM public.job_applied_record_fields f
      JOIN public.job_applied_record_segments s ON s.record_field_id=f.id WHERE f.application_record_id=p_record_id)) THEN
    RAISE EXCEPTION 'FIELD_LOAD_FILED_TANK_OVERDRAWN: A closed job already used this tank. Restoring this pass would spray more from it than it held, or it has no carrier rate.';
  END IF;
  PERFORM public.recompute_job_applied_acres(v_job_id);
  v_result:=jsonb_build_object('success',true,'job_id',v_job_id,'record_id',p_record_id,
    'entry_version',(SELECT entry_version FROM public.job_applied_records WHERE id=p_record_id),
    'applied_acres',(SELECT applied_acres FROM public.jobs WHERE id=v_job_id));
  PERFORM public.save_idempotency(p_idempotency_key,'review_field_work_pass',v_result);
  INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,result)
    VALUES (v_actor,p_idempotency_key,'review_field_work_pass',v_fp,v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'review_field_work_pass',v_fp);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.link_field_work_pass_field(
  p_record_id uuid,p_field_id uuid,p_expected_version integer,p_idempotency_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_actor uuid:=auth.uid(); v_job_id uuid; v_job public.jobs%ROWTYPE; v_fp text; v_replay jsonb; v_result jsonb;
  v_version integer; v_date date; v_extra boolean; v_customer uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'FIELD_WORK_AUTH: Sign in before linking this pass.'; END IF;
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_LINK_ROLE: Only the office can link a note-only pass to a field.'; END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key)='' THEN RAISE EXCEPTION 'FIELD_WORK_IDEMPOTENCY: A retry key is required.'; END IF;
  SELECT r.job_id,COALESCE(r.spray_date,r.application_date) INTO v_job_id,v_date
    FROM public.job_applied_records r WHERE r.id=p_record_id;
  IF v_job_id IS NULL THEN RAISE EXCEPTION 'FIELD_PASS_NOT_FOUND: This work pass is unavailable.'; END IF;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,false);
  v_fp:=public._replay_fingerprint_20261015(jsonb_build_object('actor_id',v_actor,'record_id',p_record_id,'field_id',p_field_id,'expected_version',p_expected_version));
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'link_field_work_pass_field',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  PERFORM 1 FROM public.jobs WHERE id=v_job_id FOR NO KEY UPDATE;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,false);
  v_replay:=public.check_idempotency_intent(p_idempotency_key,'link_field_work_pass_field',v_actor,v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay->'result'; END IF;
  v_replay:=public._field_work_receipt(p_idempotency_key,'link_field_work_pass_field',v_fp);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_job:=public._field_work_assert_access(v_job_id,v_actor,true);
  -- Luna r19 HIGH: the office role is re-checked after the lock wait.
  IF NOT public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_WORK_LINK_ROLE: Only the office can link a note-only pass to a field.'; END IF;
  PERFORM 1 FROM public.job_applied_records WHERE id=p_record_id AND job_id=v_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_PASS_NOT_FOUND: This work pass is unavailable.'; END IF;
  SELECT entry_version INTO v_version FROM public.job_applied_records WHERE id=p_record_id;
  IF v_version IS DISTINCT FROM p_expected_version THEN RAISE EXCEPTION 'FIELD_PASS_CHANGED: This pass changed. Reload it before linking.'; END IF;
  IF EXISTS (SELECT 1 FROM public.job_applied_records WHERE id=p_record_id AND review_decision='removed') THEN -- Astra r1 #17
    RAISE EXCEPTION 'FIELD_PASS_REMOVED: Restore this pass before linking it to a field.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.job_applied_record_fields WHERE application_record_id=p_record_id AND field_id IS NOT NULL) THEN
    RAISE EXCEPTION 'FIELD_PASS_ALREADY_LINKED: This pass already names a field.';
  END IF;
  -- 20270417150000: this transaction's updated_at will be its start time, so a closure that committed on this field after
  -- that start (while this waited on the job lock) would sort after the change and look like it settled this report.
  -- Refuse once; the retry starts after the closure and sorts after it.
  IF EXISTS(SELECT 1 FROM public.field_job_acre_closures c WHERE c.job_id=v_job_id
      AND c.field_id IN (p_field_id) AND c.closed_at>=now()) THEN
    RAISE EXCEPTION 'FIELD_PASS_CHANGED: Acres on this field were just closed. Reload the job and link again.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.fields WHERE id=p_field_id) THEN RAISE EXCEPTION 'FIELD_NOT_FOUND: The selected field is unavailable.'; END IF;
  -- Astra r3 #4: share-lock the target and planned field rows (id order) before reading the split, as the pass save does.
  PERFORM 1 FROM public.fields fl WHERE fl.id=p_field_id OR fl.id IN (SELECT jf.field_id FROM public.job_fields jf WHERE jf.job_id=v_job_id)
    ORDER BY fl.id FOR SHARE;
  v_extra:=NOT EXISTS(SELECT 1 FROM public.job_fields WHERE job_id=v_job_id AND field_id=p_field_id);
  IF v_extra THEN
    -- Office linking is deliberate and may choose any field; eligibility applies only to crew attachment.
    v_customer:=public._field_work_extra_payer(v_job_id,p_field_id,v_date);
  END IF;
  PERFORM set_config('crx.field_work_entry',v_job_id::text,true);
  UPDATE public.job_applied_record_fields SET field_id=p_field_id,extra_field=v_extra,
    extra_added_under_customer_id=CASE WHEN v_extra THEN v_customer ELSE NULL END
    WHERE application_record_id=p_record_id;
  UPDATE public.job_applied_records SET entry_version=entry_version+1,review_decision=NULL,review_by=NULL,review_at=NULL,review_reason=NULL
    WHERE id=p_record_id;
  PERFORM public.recompute_job_applied_acres(v_job_id);
  v_result:=jsonb_build_object('success',true,'job_id',v_job_id,'record_id',p_record_id,
    'entry_version',(SELECT entry_version FROM public.job_applied_records WHERE id=p_record_id),'field_id',p_field_id,'extra_field',v_extra);
  PERFORM public.save_idempotency(p_idempotency_key,'link_field_work_pass_field',v_result);
  INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,result)
    VALUES (v_actor,p_idempotency_key,'link_field_work_pass_field',v_fp,v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key,'link_field_work_pass_field',v_fp);
  RETURN v_result;
END;
$function$;

DO $postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)'::regprocedure) IS DISTINCT FROM '6a26813832658176962d54c5a96772a2'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)'::regprocedure) IS DISTINCT FROM current_setting('crx.field_closure_race_meta_0', true)
     OR has_function_privilege('anon', 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FIELD_CLOSURE_RACE_POSTFLIGHT: save_field_work_pass body, owner, settings or grants are not as reviewed';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.review_field_work_pass(uuid,text,text,integer,text)'::regprocedure) IS DISTINCT FROM 'f99fb4e891a621e00681ae0060ae0192'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.review_field_work_pass(uuid,text,text,integer,text)'::regprocedure) IS DISTINCT FROM current_setting('crx.field_closure_race_meta_1', true)
     OR has_function_privilege('anon', 'public.review_field_work_pass(uuid,text,text,integer,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.review_field_work_pass(uuid,text,text,integer,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FIELD_CLOSURE_RACE_POSTFLIGHT: review_field_work_pass body, owner, settings or grants are not as reviewed';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.link_field_work_pass_field(uuid,uuid,integer,text)'::regprocedure) IS DISTINCT FROM 'fc4c0ed4a169544db2789064f92c447e'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.link_field_work_pass_field(uuid,uuid,integer,text)'::regprocedure) IS DISTINCT FROM current_setting('crx.field_closure_race_meta_2', true)
     OR has_function_privilege('anon', 'public.link_field_work_pass_field(uuid,uuid,integer,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.link_field_work_pass_field(uuid,uuid,integer,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FIELD_CLOSURE_RACE_POSTFLIGHT: link_field_work_pass_field body, owner, settings or grants are not as reviewed';
  END IF;
END;
$postflight$;
