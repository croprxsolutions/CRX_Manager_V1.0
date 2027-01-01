-- #2908: a job keeps its application service's per-acre fee when it is invoiced after the service was switched off
-- (Mason, 2026-12-03: "Still charge it"), and also when the job was made after the switch-off (Mason, 2027-01-01: "Yes, charge them"). Re-emitted from 20260728182141 with one change: only a service that does not
-- exist takes the zero-fee branch. Same signature, settings and grants. Issued invoices do not change.
-- ORDER: apply live only after the app version is live that has both job page changes: a switched-off service is named on the job
--   (#3230), and a switched-off default is not filled in on a new job (this change). Until then that page says "No service fee"
--   for a service this invoice would charge, and still puts it on new jobs.
-- ROLLBACK: a new migration with the body from scripts/smoke/retired-service-keeps-job-fee-reverse.sql.

DO $preflight$
DECLARE
  v_helper oid := to_regprocedure('public.compute_application_service_fee(uuid,uuid,numeric,integer)');
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = v_helper)
       IS DISTINCT FROM 'de29f41a9e73b4f6ad4d58490b438f0e' THEN
    RAISE EXCEPTION 'RETIRED_SERVICE_FEE_PREFLIGHT: compute_application_service_fee body is missing or differs from the reviewed 20260728182141 definition';
  END IF;
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'compute_application_service_fee') <> 1
     OR NOT EXISTS (
       SELECT 1 FROM pg_proc p WHERE p.oid = v_helper
         AND p.prosecdef AND p.provolatile = 's'
         AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
         AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
         AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
         AND NOT EXISTS (
           SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
           WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
         )
     ) THEN
    RAISE EXCEPTION 'RETIRED_SERVICE_FEE_PREFLIGHT: compute_application_service_fee signature, settings or grants drifted';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.compute_application_service_fee(p_service_id uuid, p_customer_id uuid, p_acres numeric, p_season integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_service  record;
  v_override bigint;
  v_rate     bigint;
  v_source   text;
  v_total    bigint;
  v_season   int;
BEGIN
  -- Office-only gate (2026-07-27 SECDEF pricing-bypass audit): this SECDEF
  -- function returns customer price AND internal cost together, and reads
  -- customer_application_rates, which 20260727231652 restricted to office
  -- roles. SECDEF bypasses that policy, so the check has to be here.
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins or sales reps can compute application service fees'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_service_id IS NULL OR p_acres IS NULL OR p_acres <= 0 THEN
    RETURN jsonb_build_object(
      'rate_per_acre_cents', 0,
      'total_fee_cents',     0,
      'cost_per_acre_cents', 0,
      'total_cost_cents',    0,
      'source',              'none',
      'service_name',        NULL
    );
  END IF;

  SELECT * INTO v_service FROM application_services WHERE id = p_service_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'rate_per_acre_cents', 0,
      'total_fee_cents',     0,
      'cost_per_acre_cents', 0,
      'total_cost_cents',    0,
      'source',              'inactive',
      'service_name',        v_service.name
    );
  END IF;

  v_season := COALESCE(p_season, current_season());
  v_override := NULL;

  IF p_customer_id IS NOT NULL THEN
    SELECT car.rate_per_acre_cents INTO v_override
      FROM customer_application_rates car
     WHERE car.customer_id            = p_customer_id
       AND car.application_service_id = p_service_id
       AND car.season                 = v_season
     LIMIT 1;
  END IF;

  IF v_override IS NOT NULL THEN
    v_rate   := v_override;
    v_source := 'customer_override';
  ELSE
    v_rate   := COALESCE(v_service.default_rate_per_acre_cents, 0);
    v_source := 'service_default';
  END IF;

  v_total := ROUND(v_rate * p_acres)::bigint;

  RETURN jsonb_build_object(
    'rate_per_acre_cents', v_rate,
    'total_fee_cents',     v_total,
    'cost_per_acre_cents', COALESCE(v_service.cost_per_acre_cents, 0),
    'total_cost_cents',    ROUND(COALESCE(v_service.cost_per_acre_cents, 0) * p_acres)::bigint,
    'source',              v_source,
    'service_name',        v_service.name
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.compute_application_service_fee(uuid, uuid, numeric, integer)
  FROM PUBLIC, anon, authenticated;

DO $postflight$
DECLARE
  v_helper oid := to_regprocedure('public.compute_application_service_fee(uuid,uuid,numeric,integer)');
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = v_helper)
       IS DISTINCT FROM '6d42a10753c1e6324d2bf8c579e67f9a' THEN
    RAISE EXCEPTION 'RETIRED_SERVICE_FEE_POSTFLIGHT: compute_application_service_fee body is missing or differs from this migration';
  END IF;
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'compute_application_service_fee') <> 1
     OR NOT EXISTS (
       SELECT 1 FROM pg_proc p WHERE p.oid = v_helper
         AND p.prosecdef AND p.provolatile = 's'
         AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
         AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
         AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
         AND NOT EXISTS (
           SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
           WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
         )
     ) THEN
    RAISE EXCEPTION 'RETIRED_SERVICE_FEE_POSTFLIGHT: compute_application_service_fee signature, settings or grants drifted';
  END IF;
END;
$postflight$;
