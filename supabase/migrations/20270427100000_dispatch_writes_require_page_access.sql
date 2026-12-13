-- #3544: Page Access now locks Dispatch Board writes. A sales rep whose Page Access hides the Dispatch Board
-- ("dispatch" in profiles.denied_pages) is refused before any dispatch, reassign or undispatch changes a field
-- assignment, writes a receipt or sends a notice, on every public route (the Board, the wizard, the wizard
-- opened from a job, and the two older RPCs). Admins always pass; reps without the key (or with no saved list)
-- pass; other roles were already refused by each wrapper's role gate. Contract:
-- docs/plans/2026-12-13-dispatch-db-fixes-CONTRACT.md part A (Mason, 2026-12-13).
-- caller-analysis: _require_page_access :: adds the 'dispatch' and 'jobs' keys ('jobs' is used by 20270427120000); every other key and the office/customers branch unchanged.
-- caller-analysis: dispatch_location_with_notices :: same signature, grants and receipts; page check before the receipt lookup.
-- caller-analysis: dispatch_job_locations :: same signature, grants and receipts; page check before the receipt lookup.
-- caller-analysis: undispatch_job_locations :: same signature, grants and receipts; page check before the receipt lookup.
-- ROLLBACK: a reviewed forward migration restoring the four previous bodies (_require_page_access from
-- 20270417091500, dispatch_location_with_notices from 20270311190000, the two wrappers from 20261123110000).
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('public._require_page_access(text)', 'c9c220391c5ec19b9fe1fd31de86dd42'),
        ('public.dispatch_location_with_notices(text,jsonb,uuid[],boolean,text)', 'b6bfd99b7b9890198b251ed3cb839b3c'),
        ('public.dispatch_job_locations(jsonb,uuid,text,boolean)', 'a3363e6c7ceb97c0613b88c18a455db6'),
        ('public.undispatch_job_locations(uuid[],uuid,text)', '6c1414458f0c935458d0391816b4631f')
      ) AS e(signature, body_md5)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.signature)
     WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM e.body_md5
  ) THEN
    RAISE EXCEPTION 'DISPATCH_PAGE_ACCESS_PREFLIGHT: a reviewed function body changed; reconcile before applying #3544';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public._require_page_access(p_page text)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_role text;
  v_denied text[];
BEGIN
  IF p_page IS NULL OR p_page NOT IN ('reports', 'sales-reports', 'inventory', 'customers', 'dispatch', 'jobs') THEN
    RAISE EXCEPTION 'PAGE_ACCESS_UNKNOWN_PAGE: %', p_page;
  END IF;
  -- The caller's own active profile: no user, no profile or an inactive one is refused below.
  SELECT p.role, p.denied_pages INTO v_role, v_denied
    FROM public.profiles p
   WHERE p.id = auth.uid() AND p.is_active = true;
  IF v_role = 'admin' THEN
    RETURN;
  END IF;
  IF (v_role IS DISTINCT FROM 'sales_rep' AND NOT (p_page = 'customers' AND v_role IS NOT DISTINCT FROM 'office'))
     OR p_page = ANY (COALESCE(v_denied, ARRAY[]::text[])) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: %', p_page USING ERRCODE = '42501';
  END IF;
END;
$function$;

COMMENT ON FUNCTION public._require_page_access(text) IS
  'KI-119: allows active admins, and active sales reps without p_page in profiles.denied_pages. Office follows the same denied-page check for customers only. Pages: reports, sales-reports, inventory, customers, dispatch (#3544), jobs (#3541 whole-job applicator).';

CREATE OR REPLACE FUNCTION public.dispatch_location_with_notices(
  p_mode text,
  p_assignments jsonb DEFAULT NULL,
  p_job_field_ids uuid[] DEFAULT NULL,
  p_license_override boolean DEFAULT false,
  p_idempotency_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_operation text;
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_fields uuid[];
  v_jobs uuid[];
  v_recipients uuid[];
  v_crews uuid[];
  v_active_count integer;
  v_before jsonb;
  v_notice record;
BEGIN
  IF p_idempotency_key IS NULL THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE = '22023'; END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  -- #3544: no Dispatch Board page, no assignment change, receipt or notice.
  PERFORM public._require_page_access('dispatch');
  IF p_license_override IS NULL THEN
    RAISE EXCEPTION 'INVALID_LICENSE_OVERRIDE' USING ERRCODE = '22023';
  END IF;
  IF p_license_override AND NOT public.is_admin() THEN RAISE EXCEPTION 'OVERRIDE_REQUIRES_ADMIN'; END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('wizard', 'reassign', 'remove') THEN
    RAISE EXCEPTION 'INVALID_DISPATCH_MODE' USING ERRCODE = '22023';
  END IF;

  IF p_mode = 'remove' THEN
    IF p_assignments IS NOT NULL OR cardinality(p_job_field_ids) IS DISTINCT FROM 1
      OR p_job_field_ids[1] IS NULL OR p_license_override THEN
      RAISE EXCEPTION 'INVALID_DISPATCH_REMOVAL' USING ERRCODE = '22023';
    END IF;
    v_operation := 'undispatch_job_locations';
    v_fingerprint := public._replay_fingerprint_20261015(
      jsonb_build_object('actor_id', v_actor, 'p_job_field_ids', p_job_field_ids));
  ELSE
    IF jsonb_typeof(p_assignments) IS DISTINCT FROM 'array' OR p_job_field_ids IS NOT NULL THEN
      RAISE EXCEPTION 'INVALID_ASSIGNMENTS' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_assignments) = 0 OR (p_mode = 'reassign' AND jsonb_array_length(p_assignments) <> 1) THEN
      RAISE EXCEPTION 'INVALID_ASSIGNMENT_COUNT' USING ERRCODE = '22023';
    END IF;
    v_operation := 'dispatch_job_locations';
    v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
      'actor_id', v_actor, 'p_assignments', p_assignments, 'p_license_override', p_license_override));
  END IF;

  -- A key identifies the assignment change across both screens and the old API.
  -- The first committed call determines the notices; changing modes on retry must not send new ones.
  v_replay := public.check_idempotency_intent(p_idempotency_key, v_operation, v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN RETURN v_replay -> 'result'; END IF;

  IF p_mode = 'remove' THEN
    v_fields := p_job_field_ids;
  ELSE
    SELECT array_agg(NULLIF(a->>'job_field_id', '')::uuid),
      array_agg(DISTINCT NULLIF(a->>'applicator_id', '')::uuid)
        FILTER (WHERE NULLIF(a->>'applicator_id', '') IS NOT NULL),
      array_agg(DISTINCT NULLIF(a->>'crew_id', '')::uuid)
        FILTER (WHERE NULLIF(a->>'crew_id', '') IS NOT NULL)
    INTO v_fields, v_recipients, v_crews FROM jsonb_array_elements(p_assignments) AS a;
  END IF;
  SELECT array_agg(DISTINCT jf.job_id) INTO v_jobs
  FROM public.job_fields jf WHERE jf.id = ANY(v_fields);
  PERFORM id FROM public.jobs WHERE id = ANY(v_jobs) ORDER BY id FOR UPDATE;
  PERFORM id FROM public.job_fields WHERE id = ANY(v_fields) ORDER BY id FOR SHARE;
  IF EXISTS (
    SELECT 1 FROM public.job_fields WHERE id = ANY(v_fields)
      AND NOT COALESCE(job_id = ANY(v_jobs), false)
  ) THEN RAISE EXCEPTION 'DISPATCH_LOCATION_MOVED' USING ERRCODE = '40001'; END IF;
  PERFORM id FROM public.profiles
  WHERE id = ANY(v_recipients) AND role = 'applicator' AND is_active
  ORDER BY id FOR SHARE;
  GET DIAGNOSTICS v_active_count = ROW_COUNT;
  IF v_active_count <> COALESCE(cardinality(v_recipients), 0) THEN
    RAISE EXCEPTION 'INVALID_APPLICATOR: selected applicator is no longer active';
  END IF;
  PERFORM id FROM public.ground_crews WHERE id = ANY(v_crews) AND is_active ORDER BY id FOR SHARE;
  GET DIAGNOSTICS v_active_count = ROW_COUNT;
  IF v_active_count <> COALESCE(cardinality(v_crews), 0) THEN
    RAISE EXCEPTION 'INVALID_CREW: selected crew is no longer active';
  END IF;

  -- Prevent recipient deletion before locking the assignment rows it can cascade through.
  PERFORM p.id FROM public.profiles p
  WHERE p.id IN (
    SELECT d.applicator_id FROM public.job_location_dispatches d
    WHERE d.job_field_id = ANY(v_fields) AND d.dispatch_status = 'dispatched'
  ) ORDER BY p.id FOR KEY SHARE;
  PERFORM job_field_id FROM public.job_location_dispatches
  WHERE job_field_id = ANY(v_fields) ORDER BY job_field_id FOR UPDATE;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('field_id', job_field_id, 'recipient', applicator_id)), '[]'::jsonb)
    INTO v_before
  FROM public.job_location_dispatches
  WHERE job_field_id = ANY(v_fields) AND dispatch_status = 'dispatched' AND applicator_id IS NOT NULL;

  -- The existing operations validate the write, keep the activity history and bind the receipt.
  IF p_mode = 'remove' THEN
    v_result := public.undispatch_job_locations(p_job_field_ids, NULL, p_idempotency_key);
  ELSE
    v_result := public.dispatch_job_locations(p_assignments, NULL, p_idempotency_key, p_license_override);
  END IF;

  FOR v_notice IN
    WITH previous AS (
      SELECT * FROM jsonb_to_recordset(v_before) AS r(field_id uuid, recipient uuid)
    )
    SELECT DISTINCT d.job_id, d.applicator_id AS recipient, false AS removed
    FROM public.job_location_dispatches d
    LEFT JOIN previous p ON p.field_id = d.job_field_id
    WHERE p_mode <> 'remove' AND d.job_field_id = ANY(v_fields)
      AND d.dispatch_status = 'dispatched' AND d.applicator_id IS NOT NULL
      AND (p_mode = 'wizard' OR d.applicator_id IS DISTINCT FROM p.recipient)
    UNION
    SELECT d.job_id, p.recipient, true
    FROM previous p JOIN public.job_location_dispatches d ON d.job_field_id = p.field_id
    WHERE ((p_mode = 'remove' AND d.dispatch_status = 'cancelled')
       OR (p_mode = 'reassign' AND d.dispatch_status = 'dispatched' AND d.applicator_id IS DISTINCT FROM p.recipient))
      -- No removal notice while the applicator still holds another location on this job (Taha's LOW 1 on #2672).
      AND NOT EXISTS (
        SELECT 1 FROM public.job_location_dispatches d2
        WHERE d2.job_id = d.job_id AND d2.applicator_id = p.recipient AND d2.dispatch_status = 'dispatched'
      )
  LOOP
    PERFORM public._send_dispatch_location_notice(v_notice.job_id, v_notice.recipient, v_actor, v_notice.removed);
  END LOOP;
  RETURN v_result;
END
$function$;

CREATE OR REPLACE FUNCTION public.dispatch_job_locations(
  p_assignments jsonb,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text,
  p_license_override boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: dispatch_job_locations requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    v_actor        uuid;
    v_role         text;
  BEGIN
  -- actor / strict-actor / role gate (mirrors jobs_update RLS)
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  -- The license-override hatch is admin-only (mirrors assign_job_applicator).
  IF p_license_override AND v_role <> 'admin' THEN
    RAISE EXCEPTION 'OVERRIDE_REQUIRES_ADMIN';
  END IF;
  END;
  -- #3544: no Dispatch Board page, no assignment change or receipt.
  PERFORM public._require_page_access('dispatch');
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_assignments', p_assignments, 'p_license_override', p_license_override));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'dispatch_job_locations', v_actor, v_fingerprint);
  v_result := public._dispatch_job_locations_replay_impl_20261015(p_assignments, p_performed_by, p_idempotency_key, p_license_override);
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='dispatch_job_locations'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'dispatch_job_locations', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.undispatch_job_locations(
  p_job_field_ids uuid[],
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: undispatch_job_locations requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    v_actor      uuid;
    v_role       text;
  BEGIN
  -- actor / strict-actor / role gate (mirrors dispatch_job_locations).
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  END;
  -- #3544: no Dispatch Board page, no assignment change or receipt.
  PERFORM public._require_page_access('dispatch');
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_job_field_ids', p_job_field_ids));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'undispatch_job_locations', v_actor, v_fingerprint);
  v_result := public._undispatch_job_locations_replay_impl_20261015(p_job_field_ids, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='undispatch_job_locations'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'undispatch_job_locations', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

-- CREATE OR REPLACE keeps each function's owner and grants; assert they are still exactly as reviewed.
DO $postflight$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.dispatch_location_with_notices(text,jsonb,uuid[],boolean,text)',
    'public.dispatch_job_locations(jsonb,uuid,text,boolean)',
    'public.undispatch_job_locations(uuid[],uuid,text)'
  ] LOOP
    IF has_function_privilege('anon', v_sig, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'DISPATCH_PAGE_ACCESS_GRANT_MISMATCH: %', v_sig;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public._require_page_access(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'DISPATCH_PAGE_ACCESS_GRANT_MISMATCH: public._require_page_access(text)';
  END IF;
END
$postflight$;
