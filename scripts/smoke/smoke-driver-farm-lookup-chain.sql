-- #2395 release smoke. Reads at most 100 farms from one active driver's
-- delivery history and compares the actual contact response in two session zones.
DO $smoke$
DECLARE
  v_driver uuid;
  v_admin uuid;
  v_ids uuid[];
  v_yesterday date := (CURRENT_TIMESTAMP AT TIME ZONE 'America/Chicago')::date - 1;
  v_start timestamptz := v_yesterday::timestamp AT TIME ZONE 'America/Chicago';
  v_expected jsonb;
  v_result jsonb;
  v_zone text;
  v_refused boolean := false;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_trigger WHERE tgrelid = 'public.deliveries'::regclass
      AND tgname = 'zzz_stamp_delivery_completion_recorded_at' AND tgenabled = 'O'
  ) OR has_function_privilege('anon', 'public.get_driver_customers(uuid[])', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.get_driver_customers(uuid[])', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.get_driver_customers(uuid[])', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public._driver_lookup_window_start(timestamptz)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public._stamp_delivery_completion_recorded_at()', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'SMOKE_FAIL: completion trigger or lookup grants';
  END IF;

  SELECT p.id INTO v_driver
  FROM public.profiles p
  WHERE p.role = 'driver' AND p.is_active
    AND NOT (COALESCE('deliveries' = ANY(p.denied_pages), false)
             AND COALESCE('my-route' = ANY(p.denied_pages), false))
  ORDER BY EXISTS (
    SELECT FROM public.deliveries d WHERE d.assigned_driver = p.id AND d.customer_id IS NOT NULL
  ) DESC, p.id
  LIMIT 1;
  SELECT id INTO v_admin FROM public.profiles
  WHERE role = 'admin' AND is_active ORDER BY id LIMIT 1;
  IF v_driver IS NULL OR v_admin IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: an active driver with page access and an active admin are required';
  END IF;

  SELECT ARRAY(
    SELECT d.customer_id FROM public.deliveries d
    WHERE d.assigned_driver = v_driver AND d.customer_id IS NOT NULL
    GROUP BY d.customer_id
    ORDER BY max(d.completion_recorded_at) DESC NULLS LAST, max(d.scheduled_date) DESC NULLS LAST, d.customer_id
    LIMIT 100
  ) || ARRAY[NULL::uuid] INTO v_ids;

  SELECT jsonb_build_object('rows', COALESCE(jsonb_agg(jsonb_build_object(
    'id', c.id, 'farm_name', c.farm_name, 'phone', c.phone, 'email', c.email,
    'address', COALESCE(NULLIF(btrim(c.shipping_address), ''), NULLIF(btrim(c.billing_address), '')),
    'billing_address', NULLIF(btrim(c.billing_address), ''),
    'shipping_address', NULLIF(btrim(c.shipping_address), '')
  ) ORDER BY c.id), '[]'::jsonb))
  INTO v_expected
  FROM public.customers c
  WHERE c.id = ANY(v_ids) AND EXISTS (
    SELECT FROM public.deliveries d
    WHERE d.customer_id = c.id AND d.assigned_driver = v_driver AND d.deleted_at IS NULL
      AND d.status NOT IN ('cancelled', 'voided')
      AND (d.status IN ('scheduled', 'in_progress') OR d.scheduled_date >= v_yesterday
           OR d.completion_recorded_at >= v_start
           OR (d.completion_recorded_at IS NULL AND d.completed_at >= v_start))
  );

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_driver, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_driver::text, true);
  FOREACH v_zone IN ARRAY ARRAY['UTC', 'Pacific/Kiritimati'] LOOP
    PERFORM set_config('TimeZone', v_zone, true);
    SET LOCAL ROLE authenticated;
    v_result := public.get_driver_customers(v_ids);
    RESET ROLE;
    IF v_result IS DISTINCT FROM v_expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: driver contact scope or shape differs in session zone %', v_zone;
    END IF;
  END LOOP;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.get_driver_customers(v_ids);
  EXCEPTION WHEN insufficient_privilege THEN
    v_refused := SQLERRM = 'Not authorized to view farm contacts';
  END;
  RESET ROLE;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'SMOKE_FAIL: lookup did not refuse the admin';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
