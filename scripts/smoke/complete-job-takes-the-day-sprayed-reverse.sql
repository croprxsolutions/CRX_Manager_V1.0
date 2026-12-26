-- Reverse of 20270503130000_complete_job_takes_the_day_sprayed. Run as ONE transaction (psql -1 with ON_ERROR_STOP).
-- Puts back complete_job as 20270429140000 left it and removes _sprayed_day_start_20270503. Touches no row.
-- TAKE THE PAGE BACK FIRST: the earlier complete_job ignores sprayed_on, so the page that sends it would file every job
-- under the day it was started.
-- A completion that got no answer and is sent again keeps its first answer: the retry fingerprint is made the same way.
-- The migration ledger row (supabase_migrations.schema_migrations) stays; deal with it as its own approved step
-- before applying 20270503130000 again.

DO $reverse_preflight$
DECLARE
  v_users text;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.complete_job(uuid,jsonb,uuid,text)'))
       IS DISTINCT FROM 'fc29d8a22aa377459ac0dc40802a5ff5' THEN
    RAISE EXCEPTION 'COMPLETE_JOB_DAY_SPRAYED_REVERSE_PREFLIGHT: complete_job is not the body this file reverses';
  END IF;
  -- PostgreSQL does not track calls inside a function body, so the drop below would leave a later caller broken. A call may be
  -- written in any letter case.
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text) INTO v_users
    FROM pg_proc p
   WHERE p.prosrc ILIKE '%\_sprayed\_day\_start\_20270503%'
     AND p.oid <> to_regprocedure('public.complete_job(uuid,jsonb,uuid,text)');
  IF v_users IS NOT NULL THEN
    RAISE EXCEPTION 'COMPLETE_JOB_DAY_SPRAYED_REVERSE_PREFLIGHT: still used by %', v_users;
  END IF;
END
$reverse_preflight$;

CREATE OR REPLACE FUNCTION public.complete_job(p_job_id uuid, p_applied_info jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_old_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: complete_job requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by does not match authenticated user';
  END IF;
  -- v0.5.0 apply review 17 (H1, H2), 18 Dec: work the writer refuses is refused before it can match a saved completion.
  PERFORM public._complete_job_work_check(p_applied_info);
  -- v0.5.0 apply review 13 (H2): the work in its one canonical form (offline staging and processing use the same).
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'job_id', p_job_id, 'applied_info', public._complete_job_work_canonical(p_applied_info)));
  -- A receipt saved before this form keeps its own: the submitted work without the precondition.
  v_old_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'job_id', p_job_id, 'applied_info',
    CASE WHEN jsonb_typeof(p_applied_info) = 'object' THEN p_applied_info - 'expected_job_updated_at'
         ELSE p_applied_info END));
  IF v_old_fingerprint <> v_fingerprint AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
     WHERE k.idempotency_key = p_idempotency_key AND k.operation = 'complete_job'
       AND k.request_actor_id = v_actor AND k.request_fingerprint = v_old_fingerprint
  ) THEN
    v_fingerprint := v_old_fingerprint;
  END IF;
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'complete_job', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  IF v_replay IS NULL THEN
    IF NOT (public.is_admin() OR public.is_office() OR public.is_sales_rep() OR public.is_applicator()) THEN
      RAISE EXCEPTION 'Not authorized to complete this job';
    END IF;
    PERFORM 1 FROM public.jobs j WHERE j.id = p_job_id FOR NO KEY UPDATE;
    -- Billing Office has no general read grant. Don't distinguish missing,
    -- hidden and batch jobs in the refusal on this new path.
    IF public.is_office() AND NOT EXISTS (
      SELECT 1 FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL AND j.stock_path = 'at_completion'
    ) THEN
      RAISE EXCEPTION 'Not authorized to complete this job';
    END IF;
    IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job_id AND j.stock_path = 'batch') THEN
      -- v0.5.0 apply review 9 (H3): this runs before the job's own authorization, so a caller who cannot read jobs
      -- gets the common refusal instead of learning that the job exists and takes stock in batches.
      IF NOT public._job_visible_to_caller() THEN RAISE EXCEPTION 'Not authorized to complete this job'; END IF;
      RAISE EXCEPTION 'BATCH_JOB_COMPLETION_FORBIDDEN: batch jobs close through field review';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('next_application_record_number'));
    -- Taha review (a46ae0e) MED: take the PO/stock lock before the hold-sync trigger locks any stock
    -- row, so receiving (73492009, then rows) and loads cannot invert against this completion.
    PERFORM pg_advisory_xact_lock(73492009);
  END IF;
  PERFORM set_config('crx.complete_job_rpc', p_job_id::text, true);
  v_result := public._complete_job_replay_impl_20261015(p_job_id, p_applied_info, p_performed_by, p_idempotency_key);
  PERFORM set_config('crx.complete_job_rpc', '', true);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'complete_job', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

DROP FUNCTION public._sprayed_day_start_20270503(date, timestamptz, timestamptz);

DO $reverse_check$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.complete_job(uuid,jsonb,uuid,text)'))
       IS DISTINCT FROM '3dee6dec122e07ff0b789abf6f02ac85' THEN
    RAISE EXCEPTION 'COMPLETE_JOB_DAY_SPRAYED_REVERSE_CHECK: the earlier body did not come back';
  END IF;
  RAISE NOTICE 'REVERSE_OK';
END
$reverse_check$;
