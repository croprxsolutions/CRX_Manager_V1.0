-- 20270407120000: a full cancel never cancels a load a driver has out (A3 follow-up, Taha 30 Nov).
--
-- WHY: Cancel Remaining refuses while a load is Started (20270407110000, A3), but the full cancel of a confirmed order
--   (nothing delivered yet) still went through _cancel_order_impl_20260714, which cancels every 'scheduled' OR
--   'in_progress' delivery: a load on the truck was cancelled and its units released from stock and the booking.
--
-- CHANGE: _cancel_order_idem_impl_20260721 (the router both cancel_order and cancel_order_with_notice reach) refuses the
--   full-cancel branch before any write while any delivery on the order is Started: ORDER_LOAD_OUT, naming the load and
--   its driver, "Complete it or cancel it, then cancel the order". It locks the order's deliveries again after the order
--   (as Cancel Remaining does), so a load scheduled while it waited is covered. Scheduled loads are still cancelled.
--
-- NOT CHANGED: Cancel Remaining, _cancel_order_impl_20260714 and every other body, grants, the screens.
--
-- PINS: md5(replace(prosrc, chr(13), '')) of the A3 body before, of this body after. Apply after 20270407110000.
--
-- ROLLBACK (its own reviewed migration): scripts/smoke/full-cancel-load-out-reverse.sql re-emits the A3 body.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE full_cancel_load_out_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.full_cancel_load_out_tx') IS NULL THEN
    RAISE EXCEPTION 'FULL_CANCEL_LOAD_OUT_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (VALUES ('public._cancel_order_idem_impl_20260721(uuid,uuid,text)', '37bc26f8ad5d6025f9467abdb49a40a7')) AS expected(signature, body_hash)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(expected.signature)
     WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_hash
        OR p.prosecdef IS NOT TRUE
        OR ('search_path=public, pg_temp' = ANY (COALESCE(p.proconfig, ARRAY[]::text[]))) IS NOT TRUE
        OR has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
        OR has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'FULL_CANCEL_LOAD_OUT_PREFLIGHT: the router is not the A3 body (A3 missing, or this already applied)';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public._cancel_order_idem_impl_20260721(
  p_order_id uuid,
  p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_contract CONSTANT text := 'cancel_order_v1';
  v_existing jsonb;
  v_request jsonb;
  v_fingerprint text;
  v_result jsonb;
  v_order_status text;
  v_has_delivered_quantity boolean;
  v_has_completed_delivery boolean;
  v_loads_out text;
  v_loads_out_count integer;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = v_actor AND is_active = true AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  v_request := jsonb_build_object(
    'contract_version', v_contract,
    'actor_id', v_actor,
    'order_id', p_order_id
  );
  v_fingerprint := md5(v_request::text);

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public._claim_bound_lifecycle_idempotency(
      p_idempotency_key,
      'cancel_order',
      v_contract,
      v_fingerprint,
      v_request
    );
    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;
  END IF;

  -- complete_delivery locks its delivery before its parent order. Lock all
  -- deliveries deterministically first so cancellation follows the same order.
  PERFORM 1
    FROM public.deliveries
   WHERE order_id = p_order_id
   ORDER BY id
   FOR UPDATE;
  SELECT status INTO v_order_status
    FROM public.orders
   WHERE id = p_order_id
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND'; END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.order_items
     WHERE order_id = p_order_id AND COALESCE(quantity_delivered, 0) > 0
  ) INTO v_has_delivered_quantity;
  SELECT EXISTS (
    SELECT 1 FROM public.deliveries
     WHERE order_id = p_order_id AND deleted_at IS NULL AND status = 'completed'
  ) INTO v_has_completed_delivery;

  IF v_has_completed_delivery AND NOT v_has_delivered_quantity THEN
    RAISE EXCEPTION 'ORDER_DELIVERY_QUANTITY_DRIFT: completed delivery exists without delivered order-item quantity';
  END IF;

  -- The UI and state machine expose "Cancel Remaining" only for a genuinely
  -- partially fulfilled order. Keep the mature full-cancel path canonical for
  -- confirmed orders (including governed split-draft fixtures).
  -- A3: Cancel Remaining releases only the undelivered part. A received or
  -- credited return holds delivered units, which it never touches, so the return
  -- no longer blocks it.
  IF v_order_status = 'partially_fulfilled' THEN
    v_result := public._close_undelivered_order_remainder_20260718(
      p_order_id, v_actor
    );
  ELSE
    -- A full cancel never cancels a load a driver already has out (A3 follow-up,
    -- Taha 30 Nov): the same ORDER_LOAD_OUT refusal as Cancel Remaining, before
    -- any write. Lock the order's deliveries again now that the order is held, so
    -- a load scheduled while this waited for the order is covered and cannot be
    -- Started between this check and the cancel.
    PERFORM 1
      FROM public.deliveries
     WHERE order_id = p_order_id
     ORDER BY id
     FOR UPDATE;
    SELECT string_agg(
             COALESCE(NULLIF(btrim(d.delivery_number), ''), 'without a number')
               || COALESCE(' with ' || NULLIF(btrim(p.full_name), ''),
                           CASE WHEN d.assigned_driver IS NOT NULL THEN ' with its assigned driver' ELSE '' END),
             ', ' ORDER BY d.delivery_number, d.id),
           count(*)
      INTO v_loads_out, v_loads_out_count
      FROM public.deliveries d
      LEFT JOIN public.profiles p ON p.id = d.assigned_driver
     WHERE d.order_id = p_order_id
       -- no deleted_at filter: _cancel_order_impl_20260714 cancels every
       -- in_progress row of the order, deleted or not
       AND d.status = 'in_progress';
    IF v_loads_out_count = 1 THEN
      RAISE EXCEPTION 'ORDER_LOAD_OUT: delivery % is out. Complete it or cancel it, then cancel the order', v_loads_out;
    ELSIF v_loads_out_count > 1 THEN
      RAISE EXCEPTION 'ORDER_LOAD_OUT: deliveries % are out. Complete or cancel them, then cancel the order', v_loads_out;
    END IF;
    -- A full cancel must preserve received/credited return provenance. This
    -- check remains after exact idempotent replay so a completed request can
    -- still return its original response if later business state changes.
    IF EXISTS (
      SELECT 1 FROM public.returns r
       WHERE r.order_id = p_order_id
         AND r.deleted_at IS NULL
         AND r.status IN ('received', 'credited')
    ) THEN
      RAISE EXCEPTION 'ORDER_HAS_RECEIVED_RETURN';
    END IF;
    v_result := public._cancel_order_provenance_wrapper_20260719(
      p_order_id, v_actor, NULL
    ) || jsonb_build_object('mode', 'full_cancel', 'status', 'cancelled');
  END IF;

  -- The mature full-cancel implementation runs under a transaction-local
  -- admin override. Clear it before returning to the caller; the short-close
  -- helper already clears the same bracket internally.
  PERFORM set_config('app.admin_override', 'false', true);

  PERFORM public._bind_completed_lifecycle_idempotency(
    p_idempotency_key,
    'cancel_order',
    v_contract,
    v_fingerprint,
    v_request,
    v_result
  );
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public._cancel_order_idem_impl_20260721(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
BEGIN
  IF (SELECT transaction_id FROM pg_temp.full_cancel_load_out_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'FULL_CANCEL_LOAD_OUT_POSTFLIGHT: apply this file as one transaction';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (VALUES ('public._cancel_order_idem_impl_20260721(uuid,uuid,text)', '4cbebb0ac9d9d6dee7532bef68f60b8d')) AS expected(signature, body_hash)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(expected.signature)
     WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_hash
        OR p.prosecdef IS NOT TRUE
        OR ('search_path=public, pg_temp' = ANY (COALESCE(p.proconfig, ARRAY[]::text[]))) IS NOT TRUE
        OR has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
        OR has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'FULL_CANCEL_LOAD_OUT_POSTFLIGHT: the installed router or its security is not the reviewed one';
  END IF;
  RAISE NOTICE 'FULL_CANCEL_LOAD_OUT_POSTFLIGHT_OK';
END
$postflight$;
