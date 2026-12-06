-- STATUS: NOT APPLIED
-- #2914. Use the timestamp the application service editor loaded to refuse
-- stale edits under the row lock. Existing callers may omit the optional
-- argument during rollout. Replace the signature to avoid overlapping defaults.
-- Recovery: scripts/smoke/application-service-save-version-reverse.sql restores the reviewed prior function.

DO $migration$
DECLARE
  v_proc pg_proc%ROWTYPE;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  SELECT * INTO v_proc FROM pg_proc WHERE oid = to_regprocedure('public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text)');
  IF md5(replace(v_proc.prosrc, chr(13), '')) IS DISTINCT FROM 'b00b87b612e394c7a62580fadcf6aab4'
     OR v_proc.proowner IS DISTINCT FROM 'postgres'::regrole
     OR v_proc.prosecdef IS DISTINCT FROM true
     OR v_proc.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[] THEN
    RAISE EXCEPTION 'APPLICATION_SERVICE_VERSION_PREFLIGHT: expected function body, owner or mode has changed';
  END IF;

  DROP FUNCTION public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text);
  EXECUTE $definition$
CREATE OR REPLACE FUNCTION public.admin_save_application_service(
  p_service_id                  uuid,     -- NULL = create a new service
  p_name                        text,
  p_default_rate_per_acre_cents bigint,
  p_cost_per_acre_cents         bigint,   -- NULL = leave the cost unchanged
  p_is_active                   boolean,
  p_sort_order                  integer,
  p_vehicle_id                  uuid,
  p_idempotency_key             text DEFAULT NULL,
  p_expected_updated_at         timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor        uuid;
  v_op           text;
  v_name         text;
  v_payload      jsonb;
  v_existing     jsonb;
  v_result       jsonb;
  v_service      record;
  v_service_id   uuid;
  v_created      boolean := false;
  v_cost_changed boolean := false;
  v_final_cost   bigint;
  v_updated_at   timestamptz;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT is_admin() THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: application services are admin-only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Validate before touching anything. Every one of these columns is NOT NULL in
  -- the table, so a NULL here would otherwise surface as a constraint violation
  -- with a far less useful message.
  v_name := btrim(coalesce(p_name, ''));
  IF v_name = '' THEN
    RAISE EXCEPTION 'INVALID_NAME: service name is required';
  END IF;

  IF p_default_rate_per_acre_cents IS NULL OR p_default_rate_per_acre_cents < 0 THEN
    RAISE EXCEPTION 'INVALID_RATE: default_rate_per_acre_cents must be a non-negative integer number of cents';
  END IF;

  IF p_cost_per_acre_cents IS NOT NULL AND p_cost_per_acre_cents < 0 THEN
    RAISE EXCEPTION 'INVALID_COST: cost_per_acre_cents must be a non-negative integer number of cents';
  END IF;

  IF p_is_active IS NULL THEN
    RAISE EXCEPTION 'INVALID_IS_ACTIVE: is_active is required';
  END IF;

  IF p_sort_order IS NULL THEN
    RAISE EXCEPTION 'INVALID_SORT_ORDER: sort_order is required';
  END IF;

  -- Idempotency scope, and why the two paths are scoped DIFFERENTLY
  --
  -- useIdempotencyKey rotates its key only on success, so a commit whose response
  -- was lost leaves the same key live for the admin's next attempt. What should
  -- happen on that attempt is genuinely different for create and edit, so the
  -- operation string is built differently for each. Getting this wrong in either
  -- direction costs money, hence the length of this comment.
  --
  -- EDIT -- scoped to the WHOLE PAYLOAD. p_service_id is already in the string, so
  -- there is no duplicate-row risk; the danger here is the opposite one. If the
  -- scope ignored the payload, an admin who corrected a cost and retried under the
  -- live key would have the stored result replayed at them: "saved", while the new
  -- figure was silently discarded. Hashing the payload makes the correction a
  -- different operation, so check_idempotency raises IDEMPOTENCY_CROSS_OP_KEY_REUSE
  -- and it FAILS LOUDLY instead. A visible error beats a silently dropped money
  -- figure. handleSave() then rotates the key and retries once, which applies the
  -- correction -- without that rotation the admin stays wedged until reload. The
  -- two halves are a pair: do not remove one without the other.
  --
  -- CREATE -- a CONSTANT operation string. Nothing about the payload, not even the
  -- name, is mixed in. This looks inconsistent next to the edit path and is the
  -- whole reason the create path is safe. The invariant it buys is exactly the one
  -- that matters: ONE KEY CREATES AT MOST ONE SERVICE.
  --
  -- Anything payload-derived defeats itself here, and it took two review rounds to
  -- get this right, so the failure is worth spelling out. Lost response, row
  -- already committed, admin edits ANY field the scope depends on and clicks
  -- Create again -> different operation -> cross-op error -> the frontend rotates
  -- the key -> fresh key, no stored result -> a SECOND service, with nothing in the
  -- schema to stop it (idx_application_services_active_name is not unique). Scoping
  -- on the whole payload loses this to a corrected cost; scoping on the name loses
  -- it to a corrected typo -- which is, if anything, the likelier reaction to a
  -- save that appeared to fail. Only a constant survives an arbitrary edit.
  --
  -- "One key" is the right unit because useIdempotencyKey holds its key in a ref
  -- for the life of the mounted form and rotates it only on success: opening the
  -- new-service page is what mints a key, so it is already the natural identity of
  -- a single create attempt. A genuinely different second service is reached by
  -- navigating to the new-service page again, which remounts and mints a new key.
  --
  -- The cost of that choice is real but small and self-correcting: on a replay the
  -- adjusted figures in the resubmitted form are not applied. They are not lost
  -- silently, though -- handleSave navigates to the new service's detail page,
  -- which reads the true cost back through admin_get_application_service_costs, so
  -- the admin sees the actual saved values immediately and can fix them with an
  -- ordinary edit (which IS payload-scoped, and so cannot silently discard
  -- anything). A visible stale figure on a page you are already looking at beats a
  -- duplicate service that bills wrong forever.
  --
  -- Because the operation is constant, the frontend must NOT rotate-and-retry on
  -- the create path -- rotation is exactly the step that manufactures the
  -- duplicate. ApplicationServiceDetail.saveService() restricts its rotation to
  -- the edit path for this reason. The two halves are a pair.
  --
  -- And the key is MANDATORY on create: without one there is no replay protection
  -- at all, so any direct PostgREST call or future caller that omitted it could
  -- manufacture duplicates freely. Note this raises the bar for an ACCIDENTAL
  -- duplicate from the app; it is not a control against a caller that simply mints
  -- a fresh key per attempt, and it does not serialize two genuinely concurrent
  -- creates from two tabs. Only a unique partial index on the active name would do
  -- that, and adding one is deferred -- see docs/manual/KNOWN_ISSUES.md.
  IF p_service_id IS NULL THEN
    IF p_idempotency_key IS NULL THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: creating an application service requires an idempotency key';
    END IF;
    v_op := 'admin_save_application_service:new';
  ELSE
    v_payload := jsonb_build_object(
      'name',       v_name,
      'rate',       p_default_rate_per_acre_cents,
      'cost',       p_cost_per_acre_cents,
      'is_active',  p_is_active,
      'sort_order', p_sort_order,
      'vehicle_id', p_vehicle_id
    );
    -- NOTE for anyone ever relaxing RLS on idempotency_keys: this md5 and the
    -- v_result below put the cost cents into that table's `operation` and `result`
    -- columns. It is safe today only because idempotency_keys carries a FOR ALL
    -- USING (false) policy, so no client can read it. The md5 is over a tiny value
    -- space and would be trivially brute-forceable if that ever changed.
    -- Keep the legacy operation hash stable for existing receipts. An edit
    -- that supplies a version binds it to the intent, independently of time zone.
    IF p_expected_updated_at IS NOT NULL THEN
      v_payload := v_payload || jsonb_build_object('version', extract(epoch FROM p_expected_updated_at));
    END IF;
    v_op := 'admin_save_application_service:' || p_service_id::text
            || ':' || md5(v_payload::text);
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, v_op);
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  IF p_service_id IS NULL THEN
    -- CREATE. The cost is part of this single INSERT, which is the whole point:
    -- there is no window in which the row exists at cost 0 while a second call is
    -- still in flight.
    INSERT INTO application_services (
      name, vehicle_id, default_rate_per_acre_cents,
      cost_per_acre_cents, is_active, sort_order, created_by
    ) VALUES (
      v_name, p_vehicle_id, p_default_rate_per_acre_cents,
      coalesce(p_cost_per_acre_cents, 0), p_is_active, p_sort_order, v_actor
    )
    RETURNING id, cost_per_acre_cents, updated_at INTO v_service_id, v_final_cost, v_updated_at;

    v_created := true;
    v_cost_changed := coalesce(p_cost_per_acre_cents, 0) <> 0;
  ELSE
    -- EDIT. Lock first so a concurrent save cannot interleave between the read
    -- that decides whether the cost changed and the write that changes it.
    SELECT id, name, cost_per_acre_cents, updated_at INTO v_service
    FROM application_services
    WHERE id = p_service_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'SERVICE_NOT_FOUND: %', p_service_id;
    END IF;

    IF p_expected_updated_at IS NOT NULL AND v_service.updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'APPLICATION_SERVICE_CHANGED: This service changed. Reload it before saving again.';
    END IF;

    v_service_id := v_service.id;
    v_cost_changed := p_cost_per_acre_cents IS NOT NULL
                      AND v_service.cost_per_acre_cents IS DISTINCT FROM p_cost_per_acre_cents;

    UPDATE application_services
       SET name                        = v_name,
           vehicle_id                  = p_vehicle_id,
           default_rate_per_acre_cents = p_default_rate_per_acre_cents,
           is_active                   = p_is_active,
           sort_order                  = p_sort_order,
           -- COALESCE, not a conditional branch: NULL means "leave the cost
           -- alone", so the unknown-cost form cannot blank a real figure.
           cost_per_acre_cents         = coalesce(p_cost_per_acre_cents, cost_per_acre_cents)
     WHERE id = p_service_id
    RETURNING cost_per_acre_cents, updated_at INTO v_final_cost, v_updated_at;
  END IF;

  IF v_cost_changed THEN
    -- The FIGURES ARE DELIBERATELY ABSENT from this description, carried over
    -- from 20260729015706 and for the same reason. activity_feed's SELECT policy
    -- is `activity_select USING ((SELECT is_active_profile()))` -- every active
    -- profile, drivers included -- and this INSERT runs as postgres, so it
    -- bypasses RLS on the way in and any driver reads it straight back out over
    -- PostgREST. Writing the cents here would publish, in the audit trail, the
    -- exact number the column carve-out exists to hide. The row still records WHO
    -- changed the cost and WHEN; the value is one admin-gated RPC away.
    INSERT INTO activity_feed (
      event_type, description, performed_by,
      related_entity_type, related_entity_id
    ) VALUES (
      'application_service_cost_updated',
      'Application service ' || v_name || ' cost/acre updated',
      v_actor, 'application_service', v_service_id
    );
  END IF;

  v_result := jsonb_build_object(
    'success',             true,
    'service_id',          v_service_id,
    'created',             v_created,
    'cost_changed',        v_cost_changed,
    'cost_per_acre_cents', v_final_cost,
    'updated_at',          v_updated_at
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, v_op, v_result);
  END IF;

  RETURN v_result;
END;
$$;
  $definition$;
  ALTER FUNCTION public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,timestamptz) OWNER TO postgres;
  REVOKE ALL ON FUNCTION public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,timestamptz) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,timestamptz) TO authenticated, service_role;

  SELECT * INTO v_proc FROM pg_proc WHERE oid = to_regprocedure('public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,timestamptz)');
  IF md5(replace(v_proc.prosrc, chr(13), '')) IS DISTINCT FROM '323ba870f7de70184d79443d2881c38e'
     OR v_proc.proowner IS DISTINCT FROM 'postgres'::regrole
     OR v_proc.prosecdef IS DISTINCT FROM true
     OR v_proc.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
     OR has_function_privilege('anon', v_proc.oid, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_proc.oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'APPLICATION_SERVICE_VERSION_POSTFLIGHT: installed function body, mode or grants differ';
  END IF;
  NOTIFY pgrst, 'reload schema';
END;
$migration$;
