-- #3544 and #3541, one file because both change the same dispatch functions.
-- #3544: Page Access now locks Dispatch Board writes. A sales rep whose Page Access hides the Dispatch Board
-- ("dispatch" in profiles.denied_pages) is refused before any dispatch, reassign or removal changes a field
-- assignment, writes a receipt or sends a notice, on every public dispatch route. Admins always pass; reps without
-- the key pass; other roles were already refused by each wrapper's role gate. Crew and applicator reads are unchanged.
-- #3541: an expired applicator license is a WARNING anyone allowed to dispatch can confirm, never an admin-only
-- block (Mason, 2026-12-13). Without confirmation each route still answers LICENSE_EXPIRED, so the screens can show the
-- warning; the dispatch routes now name every expired applicator in the request (the whole-job route gives the date).
-- With confirmation (p_license_override) the assignment proceeds and history records the expired license. Untracked licenses stay allowed; the expiry rule is
-- unchanged. The whole-job applicator follows the Job Schedule page, as save_job already does.
-- Decided rule (Mason, 2026-12-21): the warning reflects the licenses on file when the check runs. A license ENTERED at
-- the same instant as an assignment counts as entered after it, with no warning; no further locking for that case.
-- app.admin_override is NOT widened (it also unlocks other guards); assign_job_applicator uses a new
-- transaction-local app.license_warning_confirmed around its own job update only.
-- Contract: docs/plans/2026-12-21-dispatch-db-fixes-CONTRACT.md parts A and C.
-- caller-analysis: _require_page_access :: adds the 'dispatch' and 'jobs' keys; every other key and the office/customers branch unchanged.
-- caller-analysis: dispatch_location_with_notices :: same signature, grants, receipts; page check before the receipt lookup; drops the admin-only license check.
-- caller-analysis: dispatch_job_locations :: same signature, grants, receipts; page check before the receipt lookup; drops the admin-only license check.
-- caller-analysis: undispatch_job_locations :: same signature, grants, receipts; page check before the receipt lookup.
-- caller-analysis: _dispatch_job_locations_replay_impl_20261015 :: internal; holds the chosen crews before any job; one warning names every expired applicator; history wording.
-- caller-analysis: assign_job_applicator :: same signature, grants, receipts; Job Schedule page check before the receipt lookup; drops the admin-only license check.
-- caller-analysis: _assign_job_applicator_replay_impl_20261015 :: internal; confirmation setting scoped to its own update; history wording.
-- caller-analysis: _enforce_applicator_license :: trigger; same check, then lets a confirmed warning through and reports its expiry in app.license_warning_expiry.
-- ROLLBACK: scripts/smoke/dispatch-page-access-license-reverse.sql, shipped as a reviewed forward migration. It
-- restores the eight previous bodies and the previous activity_insert policy, and changes no rows: assignments made after a warning stay as they are.
SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('public._require_page_access(text)', 'c9c220391c5ec19b9fe1fd31de86dd42'),
        ('public.dispatch_location_with_notices(text,jsonb,uuid[],boolean,text)', 'b6bfd99b7b9890198b251ed3cb839b3c'),
        ('public.dispatch_job_locations(jsonb,uuid,text,boolean)', 'a3363e6c7ceb97c0613b88c18a455db6'),
        ('public.undispatch_job_locations(uuid[],uuid,text)', '6c1414458f0c935458d0391816b4631f'),
        ('public._dispatch_job_locations_replay_impl_20261015(jsonb,uuid,text,boolean)', '7339f61bed717a781efb6d9a23060385'),
        ('public.assign_job_applicator(uuid,uuid,boolean,uuid,text)', 'e701ec95e6d806b85c4a6361f747fd8b'),
        ('public._assign_job_applicator_replay_impl_20261015(uuid,uuid,boolean,uuid,text)', 'f96453095206b981ce1d553d72941fad'),
        ('public._enforce_applicator_license()', 'b393c688aa54bfa5ee4c47ed65d690fd')
      ) AS e(signature, body_md5)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.signature)
     WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM e.body_md5
  ) THEN
    RAISE EXCEPTION 'DISPATCH_ACCESS_LICENSE_PREFLIGHT: a reviewed function body changed; reconcile before applying';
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
  -- Held to commit, so a page or role change waits for this call, or this call waits and then sees it.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  PERFORM public._require_page_access('dispatch');
  IF p_license_override IS NULL THEN
    RAISE EXCEPTION 'INVALID_LICENSE_OVERRIDE' USING ERRCODE = '22023';
  END IF;
  -- #3541: an expired license is a warning any dispatcher may confirm (Mason, 2026-12-13); no admin-only check.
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
  -- Crews before jobs, the order a crew delete takes them (20270429200200).
  PERFORM id FROM public.ground_crews WHERE id = ANY(v_crews) AND is_active ORDER BY id FOR SHARE;
  GET DIAGNOSTICS v_active_count = ROW_COUNT;
  IF v_active_count <> COALESCE(cardinality(v_crews), 0) THEN
    RAISE EXCEPTION 'INVALID_CREW: selected crew is no longer active';
  END IF;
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
  -- #3541: p_license_override confirms the expired-license warning; any dispatcher may (Mason, 2026-12-13).
  END;
  -- #3544: no Dispatch Board page, no assignment change or receipt.
  -- Held to commit, so a page or role change waits for this call, or this call waits and then sees it.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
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
  -- Held to commit, so a page or role change waits for this call, or this call waits and then sees it.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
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

CREATE OR REPLACE FUNCTION public._dispatch_job_locations_replay_impl_20261015(p_assignments jsonb, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_license_override boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor        uuid;
  v_role         text;
  v_existing     jsonb;
  v_assignment   jsonb;
  v_job_field    uuid;
  v_applicator   uuid;
  v_crew         uuid;
  v_job_id       uuid;
  v_job_status   text;
  v_assignment_changed boolean;
  v_has_licenses boolean;
  v_latest_expiry date;
  v_count        int := 0;
  v_override_used int := 0;   -- # of expired-license applicators dispatched via override
  v_this_override boolean := false;  -- did THIS location use the license override?
  v_job_cust     uuid;
  v_assignee_label text;
  v_field_label  text;
  v_result       jsonb;
  v_expired      text;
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
  -- #3541: p_license_override confirms the expired-license warning; any dispatcher may (Mason, 2026-12-13).

  -- idempotency: return the cached result if this key already ran for THIS op.
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'dispatch_job_locations');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  IF p_assignments IS NULL OR jsonb_typeof(p_assignments) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_PAYLOAD: p_assignments must be a JSON array';
  END IF;
  IF jsonb_array_length(p_assignments) = 0 THEN
    RAISE EXCEPTION 'NO_ASSIGNMENTS: at least one assignment required';
  END IF;

  -- Reject a payload that lists the same location twice: each job_field_id maps to
  -- exactly ONE current dispatch, so a duplicate would upsert the same row twice and
  -- over-count the {dispatched} total + write a duplicate activity row (Codex
  -- re-review-9 P3). The wizard already de-dups via a selection Set; this guards a
  -- direct RPC caller.
  IF (SELECT count(*) FROM jsonb_array_elements(p_assignments) e) <>
     (SELECT count(DISTINCT nullif(e->>'job_field_id','')) FROM jsonb_array_elements(p_assignments) e) THEN
    RAISE EXCEPTION 'DUPLICATE_LOCATION: each job_field_id may appear at most once per dispatch';
  END IF;

  -- Hold these applicators' license rows to commit, so a license edit waits for this dispatch or is seen by it.
  PERFORM 1 FROM applicator_licenses
   WHERE profile_id IN (SELECT nullif(e->>'applicator_id', '')::uuid FROM jsonb_array_elements(p_assignments) e)
   ORDER BY id FOR SHARE;

  -- #3541: without the confirmation, name EVERY expired applicator in this request in one warning, so the
  -- dispatcher sees them all before continuing. History records the license as it stands when saved. Same rule as the per-location check below.
  IF NOT COALESCE(p_license_override, false) THEN
    SELECT string_agg(format('%s (expired %s)', COALESCE(p.full_name, a.applicator::text), lic.latest), '; '
                      ORDER BY COALESCE(p.full_name, a.applicator::text), a.applicator)
      INTO v_expired
      FROM (SELECT DISTINCT nullif(e->>'applicator_id', '')::uuid AS applicator
              FROM jsonb_array_elements(p_assignments) e) a
      JOIN LATERAL (SELECT count(*) AS n, max(l.expiry_date) AS latest
                      FROM applicator_licenses l
                     WHERE l.profile_id = a.applicator AND l.is_active = true) lic ON lic.n > 0
      -- Only active applicators: anyone else is refused below as INVALID_APPLICATOR, never warned about.
      JOIN profiles p ON p.id = a.applicator AND p.is_active AND p.role = 'applicator'
     WHERE a.applicator IS NOT NULL
       AND lic.latest < (now() AT TIME ZONE 'America/Chicago')::date;
    IF v_expired IS NOT NULL THEN
      RAISE EXCEPTION 'LICENSE_EXPIRED: %', v_expired;
    END IF;
  END IF;

  -- Hold the chosen crews to commit, before any job, so a crew delete waits for this dispatch and then sees its
  -- rows (#3540), or this dispatch waits and is refused below as INVALID_CREW.
  PERFORM 1 FROM ground_crews
   WHERE id IN (SELECT nullif(e->>'crew_id', '')::uuid FROM jsonb_array_elements(p_assignments) e)
   ORDER BY id FOR SHARE;

  FOR v_assignment IN SELECT * FROM jsonb_array_elements(p_assignments)
  LOOP
    v_job_field  := nullif(v_assignment->>'job_field_id', '')::uuid;
    v_applicator := nullif(v_assignment->>'applicator_id', '')::uuid;
    v_crew       := nullif(v_assignment->>'crew_id', '')::uuid;

    IF v_job_field IS NULL THEN
      RAISE EXCEPTION 'INVALID_ASSIGNMENT: job_field_id is required';
    END IF;

    -- EXACTLY ONE assignee.
    IF (v_applicator IS NOT NULL) = (v_crew IS NOT NULL) THEN
      RAISE EXCEPTION 'ONE_ASSIGNEE_REQUIRED: each location needs exactly one of applicator_id / crew_id (job_field %)', v_job_field;
    END IF;

    -- Derive the real job for this location (never trust a client job_id).
    SELECT jf.job_id INTO v_job_id FROM job_fields jf WHERE jf.id = v_job_field;
    IF v_job_id IS NULL THEN
      RAISE EXCEPTION 'LOCATION_NOT_FOUND: job_field % does not exist', v_job_field;
    END IF;

    -- Only dispatch locations of a DISPATCHABLE job: a LIVE (not soft-deleted)
    -- job in scheduled/in_progress. This RPC is SECURITY DEFINER and bypasses RLS,
    -- so it must enforce deleted_at IS NULL itself — the board filters deleted_at,
    -- but a direct caller would otherwise dispatch a soft-deleted job (Codex #36 P2).
    -- FOR UPDATE locks the job row so a concurrent complete/cancel can't slip the
    -- job into a non-dispatchable status between this check and the upsert — the
    -- status-transition enforcer takes the same row lock, so they serialize and we
    -- never leave a dispatch row on a job that just became completed/cancelled
    -- (Codex re-review-8 P2 TOCTOU).
    SELECT status INTO v_job_status FROM jobs WHERE id = v_job_id AND deleted_at IS NULL FOR UPDATE;
    IF v_job_status IS NULL THEN
      RAISE EXCEPTION 'JOB_NOT_FOUND: job % missing or deleted', v_job_id;
    END IF;
    IF v_job_status NOT IN ('scheduled', 'in_progress') THEN
      RAISE EXCEPTION 'JOB_NOT_DISPATCHABLE: job % is % (must be scheduled or in_progress)', v_job_id, v_job_status;
    END IF;

    -- Validate the assignee.
    IF v_applicator IS NOT NULL THEN
      PERFORM 1 FROM profiles
        WHERE id = v_applicator AND is_active = true AND role = 'applicator';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_APPLICATOR: % is not an active applicator', v_applicator;
      END IF;

      -- LICENSE GATE (Codex re-review P1): dispatching a location to an applicator
      -- whose tracked active licenses are ALL expired is blocked, mirroring the
      -- enforce_applicator_license trigger that guards jobs.applicator_id (this RPC
      -- writes the new table, never jobs, so that trigger does NOT fire — replicate
      -- it here). No license on file = allowed (gate only applies once licenses are
      -- tracked). p_license_override confirms the warning; any dispatcher may (#3541), and any
      -- ACTUAL override (expired license dispatched anyway) is logged below (P2).
      SELECT count(*) > 0, max(expiry_date)
        INTO v_has_licenses, v_latest_expiry
        FROM applicator_licenses
       WHERE profile_id = v_applicator
         AND is_active = true;
      v_this_override := false;
      IF v_has_licenses AND v_latest_expiry < (now() AT TIME ZONE 'America/Chicago')::date THEN
        IF NOT COALESCE(p_license_override, false) THEN
          RAISE EXCEPTION 'LICENSE_EXPIRED: applicator % license expired %', v_applicator, v_latest_expiry;
        END IF;
        v_this_override := true;          -- override actually exercised on this loc
        v_override_used := v_override_used + 1;
      END IF;
    ELSE
      v_this_override := false;
      PERFORM 1 FROM ground_crews WHERE id = v_crew AND is_active = true;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_CREW: % is not an active crew', v_crew;
      END IF;
    END IF;

    -- The job lock also serializes writers of this location's dispatch.
    v_assignment_changed := NOT EXISTS (
      SELECT 1 FROM job_location_dispatches d
       WHERE d.job_field_id = v_job_field
         AND d.dispatch_status = 'dispatched'
         AND d.applicator_id IS NOT DISTINCT FROM v_applicator
         AND d.crew_id IS NOT DISTINCT FROM v_crew
    );

    -- UPSERT: one current dispatch per location; re-dispatch replaces assignee.
    INSERT INTO job_location_dispatches
      (job_field_id, job_id, applicator_id, crew_id, dispatched_at, dispatch_status, dispatched_by)
    VALUES
      (v_job_field, v_job_id, v_applicator, v_crew, now(), 'dispatched', v_actor)
    ON CONFLICT (job_field_id) DO UPDATE
      SET applicator_id   = EXCLUDED.applicator_id,
          crew_id         = EXCLUDED.crew_id,
          job_id          = EXCLUDED.job_id,
          dispatched_at   = now(),
          dispatch_status = 'dispatched',
          dispatched_by   = v_actor;

    IF v_assignment_changed THEN
      UPDATE jobs SET updated_at = now() WHERE id = v_job_id;
    END IF;

    -- ACTIVITY LOG (Codex re-review-5 P2): every location dispatch lands on the
    -- job/customer timeline (the replaced assign_job_applicator flow logged each
    -- assignment; keep that audit trail). One row per location, with the assignee
    -- name, the field, and an override note when applicable.
    SELECT customer_id INTO v_job_cust FROM jobs WHERE id = v_job_id;
    IF v_applicator IS NOT NULL THEN
      SELECT full_name INTO v_assignee_label FROM profiles WHERE id = v_applicator;
      v_assignee_label := 'applicator ' || coalesce(v_assignee_label, v_applicator::text);
    ELSE
      SELECT name INTO v_assignee_label FROM ground_crews WHERE id = v_crew;
      v_assignee_label := 'crew ' || coalesce(v_assignee_label, v_crew::text);
    END IF;
    SELECT f.field_name INTO v_field_label
      FROM job_fields jf JOIN fields f ON f.id = jf.field_id WHERE jf.id = v_job_field;
    INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES (
      'job_location_dispatched',
      'Location ' || coalesce(v_field_label, '') || ' dispatched to ' || v_assignee_label
        || CASE WHEN v_this_override
                THEN ' with an EXPIRED license (' || v_latest_expiry || ') after a license warning'
                ELSE '' END,
      v_actor, 'job', v_job_id, v_job_cust
    );

    v_count := v_count + 1;
  END LOOP;

  v_result := jsonb_build_object('dispatched', v_count, 'license_overrides', v_override_used);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'dispatch_job_locations', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.assign_job_applicator(
  p_job_id uuid,
  p_applicator_id uuid DEFAULT NULL::uuid,
  p_license_override boolean DEFAULT false,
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: assign_job_applicator requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    v_actor uuid;
    v_role text;
  BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  -- #3541: p_license_override confirms the expired-license warning; any dispatcher may (Mason, 2026-12-13).
  -- The whole-job applicator follows the Job Schedule page (Mason, 2026-12-13), checked before any receipt.
  -- Held to commit, so a page or role change waits for this call, or this call waits and then sees it.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  PERFORM public._require_page_access('jobs');
  END;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_job_id', p_job_id, 'p_applicator_id', p_applicator_id, 'p_license_override', p_license_override));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'assign_job_applicator', v_actor, v_fingerprint);
  v_result := public._assign_job_applicator_replay_impl_20261015(p_job_id, p_applicator_id, p_license_override, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='assign_job_applicator'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'assign_job_applicator', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._assign_job_applicator_replay_impl_20261015(
  p_job_id uuid,
  p_applicator_id uuid DEFAULT NULL::uuid,
  p_license_override boolean DEFAULT false,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid;
  v_role text;
  v_existing jsonb;
  v_job jobs%ROWTYPE;
  v_applicator_name text;
  v_result jsonb;
  v_warned_expiry text;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  -- #3541: p_license_override confirms the expired-license warning; any dispatcher may (Mason, 2026-12-13).

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'assign_job_applicator');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  -- Locked so the note compares against the same applicator the update replaces.
  SELECT * INTO v_job FROM jobs WHERE id = p_job_id FOR UPDATE;
  -- A deleted job answers like a missing one, as the dispatch routes and Mass Edit already do.
  IF NOT FOUND OR v_job.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'JOB_NOT_FOUND'; END IF;

  -- Scoped to this one update and reset right after, so it never covers another statement. The license trigger
  -- decides once and hands back the expiry it let through, so history always matches the check that was made.
  IF COALESCE(p_license_override, false) THEN
    PERFORM set_config('app.license_warning_expiry', '', true);
    PERFORM set_config('app.license_warning_confirmed', 'true', true);
  END IF;

  UPDATE jobs SET applicator_id = p_applicator_id WHERE id = p_job_id;

  IF COALESCE(p_license_override, false) THEN
    v_warned_expiry := nullif(current_setting('app.license_warning_expiry', true), '');
    PERFORM set_config('app.license_warning_confirmed', 'false', true);
    PERFORM set_config('app.license_warning_expiry', '', true);
  END IF;

  IF p_applicator_id IS NOT NULL THEN
    SELECT full_name INTO v_applicator_name FROM profiles WHERE id = p_applicator_id;
  END IF;

  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES (
    'job_assigned',
    CASE WHEN p_applicator_id IS NULL THEN 'Job unassigned'
         ELSE 'Job assigned to ' || coalesce(v_applicator_name, 'unknown')
              || CASE WHEN v_warned_expiry IS NOT NULL
                      THEN ' with an EXPIRED license (' || v_warned_expiry || ') after a license warning'
                      ELSE '' END
    END,
    v_actor,
    'job',
    p_job_id,
    v_job.customer_id
  );

  v_result := jsonb_build_object(
    'success', true,
    'job_id', p_job_id,
    'applicator_id', p_applicator_id,
    'license_override', p_license_override
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'assign_job_applicator', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._enforce_applicator_license()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_has_licenses boolean;
  v_latest_expiry date;
BEGIN
  IF NEW.applicator_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.applicator_id IS NOT DISTINCT FROM OLD.applicator_id THEN
    RETURN NEW;
  END IF;
  IF _is_admin_override() THEN
    RETURN NEW;
  END IF;

  -- Held to commit, so a license edit waits for this assignment or is seen by the check below.
  PERFORM 1 FROM applicator_licenses WHERE profile_id = NEW.applicator_id ORDER BY id FOR SHARE;

  SELECT count(*) > 0, max(expiry_date)
    INTO v_has_licenses, v_latest_expiry
    FROM applicator_licenses
   WHERE profile_id = NEW.applicator_id
     AND is_active = true;

  IF NOT v_has_licenses THEN
    RETURN NEW;
  END IF;

  IF v_latest_expiry < (now() AT TIME ZONE 'America/Chicago')::date THEN
    -- #3541: a dispatcher who confirmed the warning (set only by assign_job_applicator) continues, and the
    -- expiry goes back to that function for the history note.
    IF current_setting('app.license_warning_confirmed', true) = 'true' THEN
      PERFORM set_config('app.license_warning_expiry', v_latest_expiry::text, true);
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'LICENSE_EXPIRED: applicator license expired %', v_latest_expiry;
  END IF;

  RETURN NEW;
END;
$function$;

-- Assignment history (job_assigned, job_location_dispatched, job_location_undispatched) is written only by the
-- database functions above, so signed-in users can no longer add those lines directly. Other inserts are unchanged.
DO $history_preflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a'
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) = '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text))')
     OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a', '*')) <> 1 THEN
    RAISE EXCEPTION 'DISPATCH_ACCESS_LICENSE_PREFLIGHT: activity_insert is not the 20270429170100 policy';
  END IF;
END
$history_preflight$;

ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type)
              AND event_type NOT LIKE 'po\_%'
              AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched'));

DO $history_postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a'
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) = '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])))')
     OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a', '*')) <> 1 THEN
    RAISE EXCEPTION 'DISPATCH_ACCESS_LICENSE_POSTFLIGHT: activity_insert does not reserve assignment history';
  END IF;
END
$history_postflight$;

-- CREATE OR REPLACE keeps each function's owner and grants; assert who may call each one.
DO $postflight$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.dispatch_location_with_notices(text,jsonb,uuid[],boolean,text)',
    'public.dispatch_job_locations(jsonb,uuid,text,boolean)',
    'public.undispatch_job_locations(uuid[],uuid,text)',
    'public.assign_job_applicator(uuid,uuid,boolean,uuid,text)',
    'public._require_page_access(text)'
  ] LOOP
    IF has_function_privilege('anon', v_sig, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'DISPATCH_ACCESS_LICENSE_GRANT_MISMATCH: %', v_sig;
    END IF;
  END LOOP;
  FOREACH v_sig IN ARRAY ARRAY[
    'public._dispatch_job_locations_replay_impl_20261015(jsonb,uuid,text,boolean)',
    'public._assign_job_applicator_replay_impl_20261015(uuid,uuid,boolean,uuid,text)'
  ] LOOP
    IF has_function_privilege('anon', v_sig, 'EXECUTE') OR has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'DISPATCH_ACCESS_LICENSE_GRANT_MISMATCH: %', v_sig;
    END IF;
  END LOOP;
END
$postflight$;
