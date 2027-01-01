-- What a rig carries in: the mix form names it before Confirm.
-- Contract: docs/plans/2026-12-29-tank-carry-in-named-CONTRACT.md.
--
-- One new read, get_rig_carry_in(p_vehicle_id): what confirm_field_load would take from this rig's last load at this moment, the
-- products in it with an estimated amount, and when there is nothing to take, why. The form read a gallons figure from the job list
-- (get_mixable_jobs), which names no product and needs an open job on the rig. That figure is hidden from everybody once a source
-- job is invoiced, and once it is closed from an applicator who did not confirm that tank and is not on its jobs.
--
-- Same choice of load as confirm_field_load, and amounts from the same helper the saved tank uses (_field_load_carried_mix). An
-- amount that cannot be trusted anywhere behind the leftover is null, never a partial sum; its product is still named.
-- Who: an active admin, or an active sales rep with Job Schedule or applicator, with the Mixer Tablet page on.
-- It gives no customer, job, tank number, supplier, warehouse, price or cost.
--
-- Nothing is replaced, no statement here writes a row of the app's data, and no schema, stock, money or existing permission changes.
-- The two functions it must agree with are pinned below: a later file that changes either must check this one too.
--
-- NEEDS: 20270413210000 (tanks and Confirm) and 20270417120000 (the mix helper). Nothing else.
-- ORDER: with or before the tablet screen. Without it the screen says the carry-in could not be checked.
-- ROLLBACK: scripts/smoke/field-rig-carry-in-reverse.sql. No data depends on this file.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE _rig_carry_in_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text;
BEGIN
  IF (SELECT transaction_id FROM _rig_carry_in_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'RIG_CARRY_IN_PREFLIGHT: run this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'get_rig_carry_in') THEN
    RAISE EXCEPTION 'RIG_CARRY_IN_PREFLIGHT: this migration was already applied';
  END IF;
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('confirm_field_load', 'public.confirm_field_load(uuid,uuid,text,numeric,numeric,numeric,text,uuid[],jsonb,text)', '82286c8a56188ee23b921b0e0a4ccafe'),
      ('_field_load_carried_mix', 'public._field_load_carried_mix(uuid,numeric)', '400ffb54fe1a1606e63e885ef2418e6c')
    ) AS pin(fn, sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR NOT p.prosecdef OR p.proowner <> 'postgres'::regrole OR array_to_string(p.proconfig, ',') IS DISTINCT FROM 'search_path=public, pg_temp'
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'RIG_CARRY_IN_PREFLIGHT: not as reviewed (body, owner or settings), so this read might not agree with it: %', v_names;
  END IF;
END;
$preflight$;

CREATE FUNCTION public.get_rig_carry_in(p_vehicle_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_last record;
  v_behind record;
  v_products jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false))
           OR p.role = 'applicator')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role <> 'admin' AND 'mixer' = ANY (p.denied_pages)) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: mixer' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.vehicles v WHERE v.id = p_vehicle_id AND v.status = 'active') THEN
    RAISE EXCEPTION 'FIELD_LOAD_RIG_INVALID: select an active rig';
  END IF;

  -- The load confirm_field_load looks at, and only that one: the rig's newest.
  SELECT l.id, l.leftover_gallons, l.leftover_disposition, l.carried_in_taken_by_load_id,
         l.leftover_recorded_revision_id IS NOT DISTINCT FROM l.current_revision_id AS is_current
    INTO v_last
    FROM public.field_loads l WHERE l.vehicle_id = p_vehicle_id
   ORDER BY l.confirmed_at DESC, l.id DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('reason', 'NO_EARLIER_LOAD', 'gallons', 0, 'leftover_is_current', NULL, 'products', '[]'::jsonb);
  END IF;

  IF v_last.leftover_disposition IS DISTINCT FROM 'carried' OR COALESCE(v_last.leftover_gallons, 0) <= 0
     OR v_last.carried_in_taken_by_load_id IS NOT NULL THEN
    -- Nothing to take. The load right behind the newest may still have a leftover nobody took, which Confirm passes over. Not one
    -- further back: such a leftover often can no longer be recorded otherwise, and would be named on every later tank for good.
    SELECT l.leftover_disposition, l.leftover_gallons, l.carried_in_taken_by_load_id INTO v_behind
      FROM public.field_loads l WHERE l.vehicle_id = p_vehicle_id
     ORDER BY l.confirmed_at DESC, l.id DESC OFFSET 1 LIMIT 1;
    RETURN jsonb_build_object('reason', CASE
        WHEN v_behind.leftover_disposition = 'carried' AND v_behind.leftover_gallons > 0 AND v_behind.carried_in_taken_by_load_id IS NULL THEN 'EARLIER_NOT_COUNTED'
        WHEN v_last.carried_in_taken_by_load_id IS NOT NULL THEN 'ALREADY_TAKEN'
        WHEN v_last.leftover_disposition IN ('ran_dry', 'to_tote', 'none') THEN 'NOTHING_CARRIED'
        ELSE 'NOT_RECORDED' END,
      'gallons', 0, 'leftover_is_current', NULL, 'products', '[]'::jsonb);
  END IF;

  WITH RECURSIVE chain(load_id, taken, depth) AS (
    SELECT v_last.id, v_last.leftover_gallons, 0
    UNION ALL
    SELECT l.carried_in_from_load_id, l.carried_in_gallons, chain.depth + 1
      FROM chain JOIN public.field_loads l ON l.id = chain.load_id
     WHERE l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0 AND chain.depth < 100
  ), tank AS (
    -- More taken than the tank held (fresh plus carried in, so also anything from a tank of 0 gallons) is not a measurement, and it
    -- spoils every share worked out after it. A chain longer than the helper follows is not complete either.
    SELECT chain.depth, l.current_revision_id,
           chain.taken > l.finished_gallons + l.carried_in_gallons
             OR (chain.depth = 100 AND l.carried_in_from_load_id IS NOT NULL AND l.carried_in_gallons > 0) AS untrusted
      FROM chain JOIN public.field_loads l ON l.id = chain.load_id
  ), held AS (
    -- Every product in it, found without the helper, which leaves out a row with no stock conversion. A renamed product has one
    -- name, its newest, also when both CRX's and the customer's own went in.
    SELECT saved.product_id, saved.source_customer_supplied, saved.product_name, bool_or(saved.stock_amount IS NULL) AS unconverted
      FROM (SELECT i.product_id, i.source_customer_supplied, i.stock_amount,
                   first_value(i.product_name) OVER (PARTITION BY i.product_id ORDER BY tank.depth, i.product_name) AS product_name
              FROM tank JOIN public.field_load_inputs i ON i.revision_id = tank.current_revision_id
             WHERE i.input_amount > 0) saved
     GROUP BY saved.product_id, saved.source_customer_supplied, saved.product_name
  ), mix AS (
    SELECT c.product_id, c.customer_supplied, c.unit, sum(c.amount) AS amount
      FROM jsonb_to_recordset(public._field_load_carried_mix(v_last.id, v_last.leftover_gallons))
        AS c(product_id uuid, customer_supplied boolean, unit text, amount numeric)
     WHERE c.amount > 0
     GROUP BY c.product_id, c.customer_supplied, c.unit
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_name', held.product_name, 'customer_supplied', held.source_customer_supplied,
           'amount', mix.amount, 'unit', mix.unit) ORDER BY held.product_name, held.source_customer_supplied, held.product_id, mix.unit), '[]'::jsonb)
    INTO v_products
    FROM held LEFT JOIN mix ON mix.product_id = held.product_id AND mix.customer_supplied = held.source_customer_supplied
     AND NOT held.unconverted AND NOT (SELECT bool_or(tank.untrusted) FROM tank);

  RETURN jsonb_build_object('reason', 'CARRIED', 'gallons', v_last.leftover_gallons, 'leftover_is_current', v_last.is_current, 'products', v_products);
END;
$function$;
ALTER FUNCTION public.get_rig_carry_in(uuid) OWNER TO postgres;
COMMENT ON FUNCTION public.get_rig_carry_in(uuid) IS
  'What confirm_field_load would take from this rig''s last load now: gallons, each product with an estimated amount (null = not known), or why there is nothing. Active admin, jobs-page sales rep or applicator with the Mixer Tablet page on. No customer, job, supplier, warehouse, price or cost. Its choice of load must stay the one confirm_field_load makes.';

-- caller-analysis: get_rig_carry_in :: new read; the mixer tablet calls it signed in (src/components/field-app/mixerTabletApi.ts); nobody else can run it
REVOKE ALL ON FUNCTION public.get_rig_carry_in(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_rig_carry_in(uuid) TO authenticated;

DO $new_function_grants$
DECLARE
  v_private CONSTANT text[] := '{}';
  v_open CONSTANT text[] := ARRAY['get_rig_carry_in'];
  v_grant record;
BEGIN
  -- Default privileges can give a new function to a login the lines above do not name (a reporting login): it loses it here.
  FOR v_grant IN SELECT DISTINCT p.oid::regprocedure AS fn, a.grantee::regrole AS login
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY (v_private||v_open) AND a.grantee NOT IN (0, p.proowner)
       AND NOT (p.proname = ANY (v_open) AND a.grantee = 'authenticated'::regrole) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', v_grant.fn, v_grant.login);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
       WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY (v_private||v_open) AND a.grantee <> p.proowner
         AND NOT (p.proname = ANY (v_open) AND a.grantee <> 0 AND a.grantee = 'authenticated'::regrole)) THEN
    RAISE EXCEPTION 'RIG_CARRY_IN_POSTFLIGHT: a new function can be run by a login it was not meant for';
  END IF;
END
$new_function_grants$;

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_rig_carry_in(uuid)')
       AND p.prosecdef AND p.provolatile = 's' AND p.proowner = 'postgres'::regrole AND array_to_string(p.proconfig, ',') = 'search_path=public, pg_temp'
       AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'RIG_CARRY_IN_POSTFLIGHT: the owner, settings or grants are not as reviewed';
  END IF;
END;
$postflight$;
