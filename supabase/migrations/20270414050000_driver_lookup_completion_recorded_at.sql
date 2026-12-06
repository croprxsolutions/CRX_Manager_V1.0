SET LOCAL lock_timeout = '5s';

-- #2395. Keep driver farm contacts available through Chicago's next calendar day
-- when a driver completes a stop using an older paper ticket.
-- Recovery: a new migration can restore the 20270228150000 lookup body while the
-- stamp keeps recording. Fix a faulty stamp function forward, keeping the trigger
-- installed. Use the apply and fix ledger times to bound any review of affected
-- rows. Repair before the two-Chicago-day window expires requires a reviewed data
-- migration and Mason's approval. In that migration, use ALTER TABLE public.deliveries
-- DISABLE TRIGGER zzz_stamp_delivery_completion_recorded_at before the repair UPDATE
-- and ENABLE TRIGGER for the same trigger immediately after, in one transaction.
-- This takes a table lock. A plain UPDATE silently discards the supplied stamp.
-- Dropping the column loses data and needs Mason's approval.

CREATE TEMP TABLE driver_lookup_completion_2395_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.driver_lookup_completion_2395_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.driver_lookup_completion_2395_tx)
     IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;

  IF (SELECT prosecdef AND md5(replace(prosrc, chr(13), '')) = 'd0750901bc7ab9f9fed1897217b0084f'
        FROM pg_proc WHERE oid = to_regprocedure('public.get_driver_customers(uuid[])')) IS NOT TRUE
     OR NOT has_function_privilege('authenticated', 'public.get_driver_customers(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'DRIVER_LOOKUP_COMPLETION_BASELINE_DRIFT: get_driver_customers is not the 20270228150000 lookup';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.deliveries'::regclass
             AND attname = 'completion_recorded_at' AND NOT attisdropped)
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.deliveries'::regclass
                AND tgname = 'zzz_stamp_delivery_completion_recorded_at')
     OR to_regprocedure('public._stamp_delivery_completion_recorded_at()') IS NOT NULL
     OR to_regprocedure('public._driver_lookup_window_start(timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'DRIVER_LOOKUP_COMPLETION_BASELINE_DRIFT: completion stamp objects already exist';
  END IF;
END;
$preflight$;

ALTER TABLE public.deliveries ADD COLUMN completion_recorded_at timestamptz;

COMMENT ON COLUMN public.deliveries.completion_recorded_at IS
  '#2395: server-written database clock time of the most recent completion recorded by trigger zzz_stamp_delivery_completion_recorded_at. Drives the driver farm lookup window and is also visible in Deliveries reads, including the keyset RPC and direct row reads. Never client-writable. NULL for rows with no completion since the trigger was installed. Kept when the row later leaves completed (e.g. voided). completed_at stays the ticket/delivery time.';

CREATE FUNCTION public._stamp_delivery_completion_recorded_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $stamp$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.completion_recorded_at := CASE WHEN NEW.status = 'completed' THEN clock_timestamp() END;
  ELSIF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' THEN
    NEW.completion_recorded_at := clock_timestamp();
  ELSE
    NEW.completion_recorded_at := OLD.completion_recorded_at;
  END IF;
  RETURN NEW;
END;
$stamp$;

REVOKE ALL ON FUNCTION public._stamp_delivery_completion_recorded_at() FROM PUBLIC, anon, authenticated, service_role;

-- PostgreSQL fires triggers of the same kind in name order. Read the final NEW.status.
CREATE TRIGGER zzz_stamp_delivery_completion_recorded_at
  BEFORE INSERT OR UPDATE ON public.deliveries
  FOR EACH ROW EXECUTE FUNCTION public._stamp_delivery_completion_recorded_at();

CREATE FUNCTION public._driver_lookup_window_start(p_at timestamptz)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $window$
  SELECT (timezone('America/Chicago', p_at)::date - 1)::timestamp AT TIME ZONE 'America/Chicago';
$window$;

REVOKE ALL ON FUNCTION public._driver_lookup_window_start(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_driver_customers(p_customer_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_start timestamptz := public._driver_lookup_window_start(now());
  v_yesterday date := timezone('America/Chicago', v_start)::date;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true AND role = 'driver'
      AND NOT (COALESCE('deliveries' = ANY (denied_pages), false) AND COALESCE('my-route' = ANY (denied_pages), false))
  ) THEN
    RAISE EXCEPTION 'Not authorized to view farm contacts' USING ERRCODE = '42501';
  END IF;
  IF p_customer_ids IS NULL OR cardinality(p_customer_ids) > 500 THEN
    RAISE EXCEPTION 'Pass up to 500 farm ids' USING ERRCODE = '22023';
  END IF;

  -- One row per distinct farm on one of the caller's deliveries; any other id is simply absent.
  RETURN jsonb_build_object('rows', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'id', c.id,
             'farm_name', c.farm_name,
             'phone', c.phone,
             'email', c.email,
             'address', COALESCE(NULLIF(btrim(c.shipping_address), ''), NULLIF(btrim(c.billing_address), '')),
             'billing_address', NULLIF(btrim(c.billing_address), ''),
             'shipping_address', NULLIF(btrim(c.shipping_address), ''))
           ORDER BY c.id)
    FROM public.customers c
    WHERE c.id = ANY (p_customer_ids)
      AND EXISTS (
        SELECT 1 FROM public.deliveries d
         WHERE d.customer_id = c.id
           AND d.assigned_driver = auth.uid()
           AND d.deleted_at IS NULL
           AND d.status NOT IN ('cancelled', 'voided')
           AND (d.status IN ('scheduled', 'in_progress')
                OR d.scheduled_date >= v_yesterday
                OR COALESCE(d.completion_recorded_at, d.completed_at) >= v_start))
  ), '[]'::jsonb));
END;
$function$;

REVOKE ALL ON FUNCTION public.get_driver_customers(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_driver_customers(uuid[]) TO authenticated, service_role;


DO $postflight$
DECLARE
  v_lookup regprocedure := 'public.get_driver_customers(uuid[])'::regprocedure;
  v_window regprocedure := 'public._driver_lookup_window_start(timestamptz)'::regprocedure;
  v_stamp regprocedure := 'public._stamp_delivery_completion_recorded_at()'::regprocedure;
  v_deliveries regclass := 'public.deliveries'::regclass;
  v_search_path text := current_setting('search_path');
BEGIN
  IF (SELECT prosecdef AND provolatile = 's' AND proconfig = ARRAY['search_path=public, pg_temp']
             AND md5(replace(prosrc, chr(13), '')) = '4489fd904b577b13df8b6ad19a376283'
             AND strpos(prosrc, 'public._driver_lookup_window_start(now())') > 0
             AND has_function_privilege(proowner, v_window, 'EXECUTE')
        FROM pg_proc WHERE oid = v_lookup) IS NOT TRUE
     OR NOT has_function_privilege('authenticated', v_lookup, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_lookup, 'EXECUTE')
     OR has_function_privilege('anon', v_lookup, 'EXECUTE') THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: lookup body, settings or grants drifted';
  END IF;

  IF (SELECT NOT prosecdef AND provolatile = 's' AND proconfig = ARRAY['search_path=public, pg_temp']
             AND md5(replace(prosrc, chr(13), '')) = '33b8c50b4a40fec7f7608fba01322c58'
        FROM pg_proc WHERE oid = v_window) IS NOT TRUE
     OR (SELECT NOT prosecdef AND provolatile = 'v' AND proconfig = ARRAY['search_path=public, pg_temp']
                AND md5(replace(prosrc, chr(13), '')) = '6c2dde73fc2d12edcfbdf5dd2653f5fd'
           FROM pg_proc WHERE oid = v_stamp) IS NOT TRUE
     OR EXISTS (
       SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS client(role_name)
       CROSS JOIN unnest(ARRAY[v_window, v_stamp]) AS internal_fn(signature)
       WHERE has_function_privilege(client.role_name::name, internal_fn.signature, 'EXECUTE')
     ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: helper or trigger function body, settings or grants drifted';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid = v_deliveries AND attname = 'completion_recorded_at'
      AND NOT attisdropped AND atttypid = 'timestamptz'::regtype
      AND NOT attnotnull AND NOT atthasdef AND attgenerated = ''
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class WHERE oid = v_deliveries AND relrowsecurity
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: completion stamp column or deliveries RLS drifted';
  END IF;

  -- Hide public while deparsing so the relation and function are schema-qualified.
  PERFORM set_config('search_path', 'pg_catalog, pg_temp', true);
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid = v_deliveries AND tgname = 'zzz_stamp_delivery_completion_recorded_at'
      AND tgenabled = 'O' AND pg_get_triggerdef(oid) =
        'CREATE TRIGGER zzz_stamp_delivery_completion_recorded_at BEFORE INSERT OR UPDATE ON public.deliveries FOR EACH ROW EXECUTE FUNCTION public._stamp_delivery_completion_recorded_at()'
  ) OR EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid = v_deliveries
      AND (tgtype & 3) = 3 AND (tgtype & 20) <> 0 -- BEFORE ROW, INSERT or UPDATE
      AND tgname::text COLLATE "C" > 'zzz_stamp_delivery_completion_recorded_at'
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: completion stamp trigger definition, enablement or order drifted';
  END IF;
  PERFORM set_config('search_path', v_search_path, true);

  RAISE NOTICE 'POSTFLIGHT_OK';
END;
$postflight$;
