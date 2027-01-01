-- Reverse of 20270506040000_service_save_checks_version.sql. Run as one transaction. Restores the 11-argument function of
-- 20270419180000. First put back an app version that does not send p_expected_updated_at, or every edit of a service fails.
-- It also removes the ledger row, so that the migration can be applied again.

SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_proc oid := to_regprocedure('public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,boolean,uuid,boolean,timestamp with time zone)');
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'admin_save_application_service') <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_proc
       AND md5(replace(p.prosrc, chr(13), '')) = 'f905e9e56d74a7f0a9bb7638be19557d'
       AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 'v'
       AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
       AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'APPLICATION_SERVICE_VERSION_REVERSE: admin_save_application_service is not the 20270506040000 function';
  END IF;
END
$preflight$;

DROP FUNCTION public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,boolean,uuid,boolean,timestamp with time zone);

CREATE FUNCTION public.admin_save_application_service(
  p_service_id                  uuid,     -- NULL = create a new service
  p_name                        text,
  p_default_rate_per_acre_cents bigint,
  p_cost_per_acre_cents         bigint,   -- NULL = leave the cost unchanged
  p_is_active                   boolean,
  p_sort_order                  integer,
  p_vehicle_id                  uuid,
  p_idempotency_key             text DEFAULT NULL,
  p_bills_customer              boolean DEFAULT NULL,
  p_outside_vendor_id           uuid DEFAULT NULL,
  p_clear_outside_vendor        boolean DEFAULT NULL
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
  v_final_bills  boolean;
  v_final_vendor uuid;
  v_prior_vendor uuid;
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

  -- Mason 2026-12-06 ("Yes, block it"): the invoice writer still charges every service's fee, so "not
  -- billed by CRX" waits for the parked unbilled-service fee change, which lifts this block.
  IF p_bills_customer IS FALSE THEN
    RAISE EXCEPTION 'SERVICE_NOT_BILLED_NOT_YET: a service cannot be marked not billed by CRX until invoices skip its fee';
  END IF;

  IF p_outside_vendor_id IS NOT NULL AND p_clear_outside_vendor IS TRUE THEN
    RAISE EXCEPTION 'OUTSIDE_VENDOR_CONFLICT: set or clear the outside company, not both';
  END IF;

  -- Idempotency scope: see 20260729035923. EDIT hashes the whole payload (a corrected value under a
  -- live key fails loudly instead of replaying); CREATE is a constant (one key creates at most one
  -- service). The billing arguments join the edit payload for the same reason.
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
    -- Appended only when sent, so an 8-argument save keeps its earlier operation string.
    IF p_bills_customer IS NOT NULL OR p_outside_vendor_id IS NOT NULL OR p_clear_outside_vendor IS NOT NULL THEN
      v_payload := v_payload || jsonb_build_object(
        'bills_customer', p_bills_customer,
        'outside_vendor_id', p_outside_vendor_id,
        'clear_outside_vendor', p_clear_outside_vendor);
    END IF;
    -- idempotency_keys is unreadable by clients (FOR ALL USING (false)); see 20260729035923.
    v_op := 'admin_save_application_service:' || p_service_id::text
            || ':' || md5(v_payload::text);
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, v_op);
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  IF p_service_id IS NULL THEN
    v_final_vendor := p_outside_vendor_id;
  ELSE
    SELECT id, name, cost_per_acre_cents, outside_vendor_id INTO v_service
    FROM application_services
    WHERE id = p_service_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'SERVICE_NOT_FOUND: %', p_service_id;
    END IF;
    v_final_vendor := CASE
      WHEN p_clear_outside_vendor IS TRUE THEN NULL
      WHEN p_outside_vendor_id IS NOT NULL THEN p_outside_vendor_id
      ELSE v_service.outside_vendor_id END;
    v_prior_vendor := v_service.outside_vendor_id;
  END IF;

  -- A newly chosen company must be a live vendor and not the protected Customer source row. A kept
  -- company is not re-checked, so archiving a vendor never blocks other edits to its service.
  -- FOR SHARE holds the vendor row, so an archive racing this save waits and the check sees its result.
  IF v_final_vendor IS NOT NULL AND v_final_vendor IS DISTINCT FROM v_prior_vendor THEN
    PERFORM 1 FROM vendors vn WHERE vn.id = v_final_vendor
       AND vn.deleted_at IS NULL AND vn.is_customer_source IS NOT TRUE
       FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'OUTSIDE_VENDOR_INVALID: pick an active outside company';
    END IF;
  END IF;

  IF p_service_id IS NULL THEN
    INSERT INTO application_services (
      name, vehicle_id, default_rate_per_acre_cents,
      cost_per_acre_cents, is_active, sort_order, created_by,
      bills_customer, outside_vendor_id
    ) VALUES (
      v_name, p_vehicle_id, p_default_rate_per_acre_cents,
      coalesce(p_cost_per_acre_cents, 0), p_is_active, p_sort_order, v_actor,
      coalesce(p_bills_customer, true), v_final_vendor
    )
    RETURNING id, cost_per_acre_cents, bills_customer INTO v_service_id, v_final_cost, v_final_bills;

    v_created := true;
    v_cost_changed := coalesce(p_cost_per_acre_cents, 0) <> 0;
  ELSE
    v_service_id := v_service.id;
    v_cost_changed := p_cost_per_acre_cents IS NOT NULL
                      AND v_service.cost_per_acre_cents IS DISTINCT FROM p_cost_per_acre_cents;

    UPDATE application_services
       SET name                        = v_name,
           vehicle_id                  = p_vehicle_id,
           default_rate_per_acre_cents = p_default_rate_per_acre_cents,
           is_active                   = p_is_active,
           sort_order                  = p_sort_order,
           cost_per_acre_cents         = coalesce(p_cost_per_acre_cents, cost_per_acre_cents),
           bills_customer              = coalesce(p_bills_customer, bills_customer),
           outside_vendor_id           = v_final_vendor
     WHERE id = p_service_id
    RETURNING cost_per_acre_cents, bills_customer INTO v_final_cost, v_final_bills;
  END IF;

  IF v_cost_changed THEN
    -- Figures deliberately absent: activity_feed is readable by every active profile (20260729035923).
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
    'bills_customer',      v_final_bills,
    'outside_vendor_id',   v_final_vendor
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, v_op, v_result);
  END IF;

  RETURN v_result;
END;
$$;

ALTER FUNCTION public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,boolean,uuid,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,boolean,uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,boolean,uuid,boolean) TO authenticated, service_role;

DO $postflight$
DECLARE
  v_proc oid := to_regprocedure('public.admin_save_application_service(uuid,text,bigint,bigint,boolean,integer,uuid,text,boolean,uuid,boolean)');
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'admin_save_application_service') <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_proc
       AND md5(replace(p.prosrc, chr(13), '')) = '02efe71036bc6d3cde6b39c8931555c9'
       AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 'v'
       AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
       AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'APPLICATION_SERVICE_VERSION_REVERSE: the 20270419180000 function did not come back';
  END IF;
END
$postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270506040000_service_save_checks_version';
