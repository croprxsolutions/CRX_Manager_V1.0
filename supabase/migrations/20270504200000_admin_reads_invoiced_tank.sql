-- An admin can open a tank on an invoiced field job, and an edited pass keeps what the edit does not change (#3941).
-- Contract: docs/plans/2026-12-24-field-closed-job-fixes-CONTRACT.md.
--
-- 1. get_field_load. correct_field_load (20270502010000) already lets an admin correct a tank on an invoiced job while a
--    correction is open. The tablet reads the tank through get_field_load first, which refused every invoiced job. Re-emitted
--    from its only definition (20270413210000): an active admin now gets the tank; everyone else gets the same refusals as
--    before, in the same order.
-- 2. save_field_work_pass, re-emitted from its latest definition (20270418020000). It rebuilt a pass's crew names and
--    restricted-use questions from today's lists on every edit, so changing the acres could change who and what a filed spray
--    record names. Now an edit that sends the word "keep" for crew_member_ids or rup_values leaves the saved ones as they are.
--    A caller that sends lists, or nothing, gets exactly what it got before. Also: a correction_id, when sent, must be the
--    open correction; the office cannot save a time in the future (15 minutes of clock difference allowed); a changed start or
--    finish clears an office Keep, as a changed date does; an edit keeps a receipt (who, when, which version), as a new pass
--    already did; an office edit may keep the applicator a pass already names after that person's role changed.
--
-- Both bodies are pinned below, before and after. Owner, settings and grants are unchanged. No row, schema or money change.
--
-- ORDER: this file first, then the job page; undo the job page first. Until then the earlier body refuses every edit from the
-- page ("keep") and changes nothing, and does not check which correction an added pass belongs to.
-- ROLLBACK: scripts/smoke/field-closed-job-fixes-reverse.sql, after the job page has gone back. It puts both earlier bodies
-- back and takes this file's row out of the ledger. No data depends on this file.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE _invoiced_tank_read_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  -- Run statement by statement, the marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp._invoiced_tank_read_tx') IS NULL THEN
    RAISE EXCEPTION 'INVOICED_TANK_READ_PREFLIGHT: run this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'get_field_load') <> 1
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_field_load(uuid)'))
          IS DISTINCT FROM '3449c4c05410e59dbeb0a38b3793de2a' THEN
    RAISE EXCEPTION 'INVOICED_TANK_READ_PREFLIGHT: get_field_load is not the reviewed 20270413210000 body (or this file is already applied)';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'save_field_work_pass') <> 1
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = to_regprocedure('public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)'))
          IS DISTINCT FROM '8721d2b794c12fd3174d35eebf2678ad' THEN
    RAISE EXCEPTION 'INVOICED_TANK_READ_PREFLIGHT: save_field_work_pass is not the reviewed 20270418020000 body (or this file is already applied)';
  END IF;
  IF to_regprocedure('public._field_job_open_correction(uuid)') IS NULL THEN
    RAISE EXCEPTION 'INVOICED_TANK_READ_PREFLIGHT: 20270502010000 (corrections) must be applied first';
  END IF;
  PERFORM set_config('crx.invoiced_tank_read_meta', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.get_field_load(uuid)'::regprocedure), true);
  PERFORM set_config('crx.save_pass_meta', (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)'::regprocedure), true);
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.get_field_load(p_load_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_confirmed_by uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
           OR p.role = 'applicator')) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  SELECT l.confirmed_by INTO v_confirmed_by FROM public.field_loads l WHERE l.id = p_load_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIELD_LOAD_NOT_FOUND'; END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) AND v_confirmed_by IS DISTINCT FROM v_actor
     AND NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                      WHERE lj.load_id = p_load_id AND j.deleted_at IS NULL
                        AND j.invoice_id IS NULL AND j.status IN ('scheduled','in_progress') AND j.stock_path = 'batch')
     AND NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj
                      WHERE lj.load_id = p_load_id
                        AND (public._is_job_applicator(lj.job_id) OR public._is_dispatched_to_me(lj.job_id))) THEN
    RAISE EXCEPTION 'FIELD_LOAD_NOT_IN_APPLICATOR_SCOPE';
  END IF;
  -- An admin reads it: correct_field_load lets an admin, and only an admin, correct a tank on an invoiced job (#3941).
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active AND p.role = 'admin')
     AND EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
              WHERE lj.load_id = p_load_id AND (j.invoice_id IS NOT NULL OR j.status = 'invoiced')) THEN
    RAISE EXCEPTION 'FIELD_LOAD_ALREADY_INVOICED';
  END IF;
  RETURN public._field_load_public_json(p_load_id);
END;
$function$;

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
  -- #3941: "keep" in place of the crew or the answers of a saved pass leaves its rows exactly as they are: the names, the
  -- question's wording, an answer to a question since retired. The earlier bodies refuse the word, so an edit that relies on
  -- it can never clear them there.
  v_keep_crew boolean := p_record_id IS NOT NULL AND COALESCE(p_pass->'crew_member_ids'='"keep"'::jsonb,false);
  v_keep_rup boolean := p_record_id IS NOT NULL AND COALESCE(p_pass->'rup_values'='"keep"'::jsonb,false);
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
  -- #3941: the office cannot file spraying that has not happened. A crew's phone checks its own clock and is not refused here.
  IF GREATEST(v_start,v_end) > now()+interval '15 minutes' AND public._field_work_is_office(v_actor) THEN RAISE EXCEPTION 'FIELD_PASS_TIME_INVALID: The start or finish time is in the future.'; END IF;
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
  IF NOT v_keep_rup AND p_pass ? 'rup_values' AND jsonb_typeof(p_pass->'rup_values') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'FIELD_PASS_RUP_INVALID: Restricted-use answers must be an array.';
  END IF;

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id',v_actor,'job_id',p_job_id,'pass',p_pass,'record_id',p_record_id,
    'expected_version',p_expected_version,'load_finished',p_load_finished));
  IF v_keep_rup THEN p_pass := p_pass-'rup_values'; END IF;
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
  -- #3941: the office form names the correction it was opened in, so it can never write into a later one. Not sent, not
  -- checked; sent blank, refused.
  IF p_pass ? 'correction_id' AND (NULLIF(p_pass->>'correction_id','')::uuid=public._field_job_open_correction(p_job_id)) IS NOT TRUE THEN
    RAISE EXCEPTION 'FIELD_PASS_CHANGED: The correction this pass was opened in has ended. Close the pass and open it again.';
  END IF;
  -- Astra r3 #11 / Luna r18 MED: applicator and rig are checked after the replay lookup and the lock wait, so a
  -- retry of a committed save still gets its receipt after either is deactivated.
  -- Astra r4 #17: so is the crew's own-name rule, in case the caller's role changed while waiting.
  IF NOT public._field_work_is_office(v_actor) AND (p_pass->>'applicator_id')::uuid IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'FIELD_PASS_APPLICATOR_SCOPE: You can only save work under your own applicator name.';
  END IF;
  -- #3941: an office edit may keep the applicator the pass already names, whatever role that person has since. A new pass, or
  -- a pass given to someone else, still needs someone with the applicator role.
  IF NULLIF(p_pass->>'applicator_id','') IS NULL OR NOT (EXISTS(SELECT 1 FROM public.profiles p
      WHERE p.id=(p_pass->>'applicator_id')::uuid AND p.role='applicator' AND (p.is_active OR public._field_work_is_office(v_actor)))
    OR (public._field_work_is_office(v_actor) AND EXISTS(SELECT 1 FROM public.job_applied_records r
      WHERE r.id=p_record_id AND r.job_id=p_job_id AND r.applicator_id=(p_pass->>'applicator_id')::uuid))) THEN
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
    -- #3941: naming the applicator lets the crew's own applicator in; a former one who works in the office now follows the office's rule.
    IF v_existing.created_by IS DISTINCT FROM v_actor AND (v_existing.applicator_id IS DISTINCT FROM v_actor OR public._field_work_is_office(v_actor))
       AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=v_actor AND p.is_active AND p.role='admin')
       AND NOT (public._field_work_is_office(v_actor)
                AND EXISTS(SELECT 1 FROM public.jobs j WHERE j.id=p_job_id AND j.created_by=v_actor)) THEN
      RAISE EXCEPTION 'FIELD_PASS_EDITOR: Only an admin, the job''s creator, whoever entered this pass or its named applicator can edit it.';
    END IF;
    -- Sol r10 HIGH 1: an edit must not quietly undo the office's removal and count the acres again.
    IF v_existing.review_decision='removed' THEN
      RAISE EXCEPTION 'FIELD_PASS_REMOVED: The office removed this pass. Ask the office to undo the removal before editing it.';
    END IF;
    SELECT f.field_id,r.spray_date,f.applied_acres,f.extra_added_under_customer_id,CASE WHEN v_keep_rup THEN f.rup_values ELSE v_rup END
      INTO v_current_field,v_current_date,v_current_acres,v_added_under,v_rup
      FROM public.job_applied_record_fields f JOIN public.job_applied_records r ON r.id=f.application_record_id
     WHERE f.application_record_id=p_record_id;
    -- Another field can be in another state, with other questions.
    IF v_keep_rup AND v_current_field IS DISTINCT FROM v_field_id THEN
      RAISE EXCEPTION 'FIELD_PASS_RUP_INVALID: A pass moved to another field needs its restricted-use answers sent again.';
    END IF;
  END IF;
  -- Sol r16 HIGH 1: a crew sent to one field of a split job records passes on its own open fields only (an unplanned
  -- extra stays allowed under its open assignment); the job's applicator and the office are not limited.
  IF NOT public._field_work_is_office(v_actor) AND NOT public._is_job_applicator(p_job_id) AND EXISTS (
      SELECT 1 FROM public.job_fields jf WHERE jf.job_id=p_job_id AND jf.field_id IN (v_field_id,v_current_field)
        AND NOT public._field_work_my_dispatch(p_job_id,jf.field_id,true)) THEN
    RAISE EXCEPTION 'FIELD_WORK_FIELD_SCOPE: This field is not assigned to you on this job.';
  END IF;
  -- 20270418020000: this transaction's updated_at will be its start time, so a closure that committed on this field after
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
    -- #3941: so does another start or finish: two passes on one day may have been kept because their times differed.
    v_review_reset := v_current_field IS DISTINCT FROM v_field_id OR v_current_date IS DISTINCT FROM v_spray_date
      OR v_existing.start_at IS DISTINCT FROM v_start OR v_existing.end_at IS DISTINCT FROM v_end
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
  IF NOT v_keep_crew THEN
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
  END IF;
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
  -- #3941: an edit keeps its receipt too, so who changed a pass, when and to which version stays on file.
  INSERT INTO public.field_work_pass_receipts(actor_id,idempotency_key,operation,fingerprint,record_id,result)
    VALUES (v_actor,p_idempotency_key,'save_field_work_pass',v_fingerprint,v_record_id,v_result);
  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.get_field_load(uuid) IS
  'Safe tablet load reader with current and past mixing revisions; ended-load access is limited to office, confirmer, or applicators in #1650 job scope until invoicing; once a job on the load is invoiced only an active admin reads it (#3941).';

-- caller-analysis: get_field_load :: the mixer tablet, the applicator phone and the office job page call it signed in; EXECUTE is unchanged (these statements repeat 20270413210000)
REVOKE ALL ON FUNCTION public.get_field_load(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_field_load(uuid) TO authenticated;
-- caller-analysis: save_field_work_pass :: the applicator phone and the office job page call it signed in; EXECUTE is unchanged (these statements repeat 20270417120000)
REVOKE ALL ON FUNCTION public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text) TO authenticated;

DO $postflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.get_field_load(uuid)'::regprocedure)
       IS DISTINCT FROM '4d4bb79c077eea0bcf377ccb7b8d317e'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.get_field_load(uuid)'::regprocedure) IS DISTINCT FROM current_setting('crx.invoiced_tank_read_meta', true) THEN
    RAISE EXCEPTION 'INVOICED_TANK_READ_POSTFLIGHT: get_field_load body, owner, settings or grants are not as reviewed';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)'::regprocedure)
       IS DISTINCT FROM '81c95eb3b520c9bde2e7e59fed77e76f'
     OR (SELECT concat_ws('|', p.prosecdef, p.provolatile, p.proowner::regrole, p.proconfig::text, coalesce(p.proacl::text, '-'))
    FROM pg_proc p WHERE p.oid = 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)'::regprocedure) IS DISTINCT FROM current_setting('crx.save_pass_meta', true) THEN
    RAISE EXCEPTION 'INVOICED_TANK_READ_POSTFLIGHT: save_field_work_pass body, owner, settings or grants are not as reviewed';
  END IF;
  IF has_function_privilege('anon', 'public.get_field_load(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_field_load(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_field_load(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'INVOICED_TANK_READ_POSTFLIGHT: grants are not as reviewed';
  END IF;
END;
$postflight$;
