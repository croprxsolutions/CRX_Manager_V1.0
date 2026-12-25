-- ============================================================================
-- 20270503130000_complete_job_takes_the_day_sprayed
-- The office form sends the day a job was sprayed; the server works out the time (Mason, 2026-12-25; #3269).
-- ============================================================================
-- Contract: docs/plans/2026-12-23-office-complete-sprayed-acres-CONTRACT.md ("Date sprayed").
--
-- WHY: the spray record is filed under the day of job_applied_info.actual_start_time. The form sent midday of the chosen
--   day, so choosing today before noon saved a start after the completion. Sending no time is not enough: a job started on
--   an earlier day and sprayed today would be filed under the earlier day. Only the server's clock can be trusted.
--
-- WHAT: public.complete_job reads one more optional item of p_applied_info, sprayed_on ('YYYY-MM-DD'), and turns it into
--   the actual_start_time it hands to the unchanged body behind it. The new private function
--   _sprayed_day_start_20270503 holds the whole rule, in Central time:
--     - the day the job was started: the real start stays;
--     - today: the server's now;
--     - an earlier day: midday of that day;
--     - a later day than today: refused (SPRAYED_ON_FUTURE).
--   The start is therefore never after jobs.completed_at, which is the same now().
--   Anything but a plain calendar day, a day before 2020 (as on the form, EARLIEST_SPRAY_DATE), or a day sent together with a
--   start or end time, is refused (SPRAYED_ON_INVALID). An explicit null counts as not sent, like every other optional item.
--   With a day sent, the acres of every field on the job must be sent too (SPRAYED_ON_NEEDS_ACRES): a field left out would be
--   filed at its planned acres, which nobody confirmed. And a job with product but no planned acres is refused
--   (SPRAYED_ON_NEEDS_PLAN), as the form does: product is scaled by sprayed / planned acres, so with no plan stock and the bill
--   would take the full amount.
--   Every refusal about the day, these two included, is raised after the body behind it has run, and undoes it. So that body's
--   own refusals come first, for every kind of job, and someone who may not complete the job learns nothing from the day.
--   The retry fingerprint covers the day as sent, not the time worked out, so a repeat after midnight still returns the
--   first answer.
--
-- NOT CHANGED: a call without sprayed_on (the phone form, the offline queue, a page opened before the update) does exactly
--   what it did. Signature, owner, grants, search path, roles, version check, acres, stock, logged passes and the body
--   public._complete_job_replay_impl_20261015. The offline queue still refuses items it does not know, sprayed_on included.
--   No row is touched by the apply.
-- caller-analysis: complete_job :: called as authenticated by src/pages/JobDetail.tsx, src/pages/FieldView.tsx and process_offline_action (SECURITY DEFINER); the authenticated and service_role grants are restated as they are, and PUBLIC and anon had none
-- caller-analysis: _sprayed_day_start_20270503 :: new, called only by complete_job (runs as owner); EXECUTE revoked from every API role
--
-- RELEASE ORDER: this file first, then the page. An older complete_job ignores sprayed_on and files under the start day.
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- ROLLBACK: scripts/smoke/complete-job-takes-the-day-sprayed-reverse.sql, after the page that sends sprayed_on is taken back.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE complete_job_day_sprayed_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  -- Statement by statement (autocommit) the marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.complete_job_day_sprayed_tx') IS NULL THEN
    RAISE EXCEPTION 'COMPLETE_JOB_DAY_SPRAYED_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.complete_job_day_sprayed_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'COMPLETE_JOB_DAY_SPRAYED_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  -- The body replaced below (20270429140000), the body behind it, whose start-time rule this relies on, the check run before
  -- it, and the canonical form of the request, which must keep sprayed_on in the retry fingerprint.
  SELECT string_agg(e.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.complete_job(uuid,jsonb,uuid,text)', '3dee6dec122e07ff0b789abf6f02ac85', true, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._complete_job_replay_impl_20261015(uuid,jsonb,uuid,text)', 'b96f46e3e15ab6a5955667d1b68f905e', true, '{postgres=X/postgres}'),
      ('public._complete_job_work_check(jsonb)', 'f9e738c22176b30f1ec10b041a68768b', false, '{postgres=X/postgres}'),
      ('public._complete_job_work_canonical(jsonb)', '108aefcc7b180226a529a21447d0da8a', false, '{postgres=X/postgres}')
    ) AS e(sig, body_md5, secdef, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
   WHERE p.oid IS NULL
      OR md5(replace(p.prosrc, chr(13), '')) <> e.body_md5
      OR pg_get_userbyid(p.proowner) <> 'postgres' OR p.prosecdef IS DISTINCT FROM e.secdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR p.proacl::text IS DISTINCT FROM e.acl;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COMPLETE_JOB_DAY_SPRAYED_PREFLIGHT: not the reviewed body, owner, search_path or grants: %', v_bad;
  END IF;
END
$preflight$;

-- When a job sprayed on p_day started, given its stored start (if any) and the time now. NULL: p_day is after today.
CREATE FUNCTION public._sprayed_day_start_20270503(p_day date, p_started timestamptz, p_now timestamptz)
RETURNS timestamptz
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $function$
  SELECT CASE
    WHEN p_day = (p_started AT TIME ZONE 'America/Chicago')::date AND p_started <= p_now THEN p_started
    WHEN p_day = (p_now AT TIME ZONE 'America/Chicago')::date THEN p_now
    WHEN p_day < (p_now AT TIME ZONE 'America/Chicago')::date THEN (p_day + time '12:00') AT TIME ZONE 'America/Chicago'
  END;
$function$;
ALTER FUNCTION public._sprayed_day_start_20270503(date, timestamptz, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._sprayed_day_start_20270503(date, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- The body of 20270429140000 with the three blocks marked 20270503130000 and v_applied_info in the call at the end.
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
  v_applied_info jsonb := p_applied_info;
  v_sprayed_on date;
  v_start timestamptz;
  v_day_refused text;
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
  -- 20270503130000 (#3269): the day sprayed must be a plain calendar day, sent without a start or end time. What is wrong with it
  -- is only noted here and refused at the end, after the body behind this one has said whether the caller may complete the job.
  IF jsonb_typeof(p_applied_info) = 'object' AND p_applied_info->>'sprayed_on' IS NOT NULL THEN
    IF jsonb_typeof(p_applied_info->'sprayed_on') = 'string' AND p_applied_info->>'sprayed_on' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       AND p_applied_info->>'actual_start_time' IS NULL AND p_applied_info->>'actual_end_time' IS NULL THEN
      BEGIN
        v_sprayed_on := (p_applied_info->>'sprayed_on')::date;
      EXCEPTION WHEN data_exception THEN v_sprayed_on := NULL;
      END;
    END IF;
    IF v_sprayed_on IS NULL THEN
      v_day_refused := 'SPRAYED_ON_INVALID: the date sprayed must be one calendar day, without a time. Nothing was completed.';
    ELSIF v_sprayed_on < DATE '2020-01-01' THEN
      v_day_refused := format('SPRAYED_ON_INVALID: the date sprayed (%s) is before 2020. Check the year and type all four digits. Nothing was completed.',
        to_char(v_sprayed_on, 'FMMM/FMDD/YYYY'));
    END IF;
    v_applied_info := p_applied_info - 'sprayed_on';
  END IF;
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
    -- 20270503130000 (#3269): the day becomes a time here, by this server's clock, after the job row is locked.
    IF v_sprayed_on IS NOT NULL AND v_day_refused IS NULL THEN
      v_start := public._sprayed_day_start_20270503(v_sprayed_on,
        (SELECT jai.actual_start_time FROM public.job_applied_info jai WHERE jai.job_id = p_job_id), now());
      IF v_start IS NULL THEN
        v_day_refused := format('SPRAYED_ON_FUTURE: the date sprayed (%s) is still to come. Today is %s in Central time. Check the date on this computer, then enter the day the job was sprayed. Nothing was completed.',
          to_char(v_sprayed_on, 'FMMM/FMDD/YYYY'), to_char(now() AT TIME ZONE 'America/Chicago', 'FMMM/FMDD/YYYY'));
      ELSE
        v_applied_info := v_applied_info || jsonb_build_object('actual_start_time', v_start);
      END IF;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('next_application_record_number'));
    -- Taha review (a46ae0e) MED: take the PO/stock lock before the hold-sync trigger locks any stock
    -- row, so receiving (73492009, then rows) and loads cannot invert against this completion.
    PERFORM pg_advisory_xact_lock(73492009);
  END IF;
  PERFORM set_config('crx.complete_job_rpc', p_job_id::text, true);
  v_result := public._complete_job_replay_impl_20261015(p_job_id, v_applied_info, p_performed_by, p_idempotency_key);
  PERFORM set_config('crx.complete_job_rpc', '', true);
  -- 20270503130000 (#3269): the caller may complete this job, so the day can be answered now. Each refusal undoes everything above.
  IF v_replay IS NULL AND v_day_refused IS NOT NULL THEN
    RAISE EXCEPTION '%', v_day_refused USING ERRCODE = '22023';
  END IF;
  IF v_replay IS NULL AND v_sprayed_on IS NOT NULL THEN
    -- A field left out was filed at its planned acres, which nobody confirmed.
    IF EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id = p_job_id AND NOT EXISTS (
                 SELECT 1 FROM jsonb_array_elements(COALESCE(p_applied_info->'field_acres', '[]'::jsonb)) e
                  WHERE lower(btrim(e->>'field_id')) = jf.field_id::text)) THEN
      RAISE EXCEPTION 'SPRAYED_ON_NEEDS_ACRES: the acres sprayed must be sent for every field on this job. Reload the job, then check the acres of each field. Nothing was completed.' USING ERRCODE = '22023';
    END IF;
    -- The record just filed has acres sprayed but no plan to scale the product by.
    IF EXISTS (SELECT 1 FROM public.application_records ar WHERE ar.id = (v_result->>'application_record_id')::uuid
                  AND ar.sprayed_revision IS NOT NULL AND ar.planned_acres = 0)
       AND EXISTS (SELECT 1 FROM public.job_chemicals jc WHERE jc.job_id = p_job_id AND jc.quantity > 0) THEN
      RAISE EXCEPTION 'SPRAYED_ON_NEEDS_PLAN: this job has product amounts but no planned acres, so stock and the bill cannot follow the acres sprayed. Enter the planned acres on the job''s fields first. If nothing was sprayed, cancel the job instead. Nothing was completed.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'complete_job', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.complete_job(uuid, jsonb, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_job(uuid, jsonb, uuid, text) TO authenticated, service_role;

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(e.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.complete_job(uuid,jsonb,uuid,text)', 'fc29d8a22aa377459ac0dc40802a5ff5', 'v', true, '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
      ('public._sprayed_day_start_20270503(date,timestamp with time zone,timestamp with time zone)', '27c0ca82455be02c7d73d7878c84eaa7', 'i', false, '{postgres=X/postgres}')
    ) AS e(sig, body_md5, volatility, secdef, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
   WHERE p.oid IS NULL
      OR md5(replace(p.prosrc, chr(13), '')) <> e.body_md5 OR p.provolatile::text <> e.volatility
      OR pg_get_userbyid(p.proowner) <> 'postgres' OR p.prosecdef IS DISTINCT FROM e.secdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR p.proacl::text IS DISTINCT FROM e.acl;
  IF v_bad IS NOT NULL OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'complete_job') <> 1 THEN
    RAISE EXCEPTION 'COMPLETE_JOB_DAY_SPRAYED_POSTFLIGHT: body, volatility, owner, search_path or grants wrong, or an extra complete_job: %', v_bad;
  END IF;
END
$postflight$;
