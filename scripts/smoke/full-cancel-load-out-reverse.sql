-- Rollback text for 20270322110000_full_cancel_refuses_load_out.sql, shipped as its own reviewed migration if needed.
-- Re-emits _cancel_order_idem_impl_20260721 as 20270322100000 (A3) left it. Refuses unless this follow-up is installed.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE full_cancel_load_out_reverse_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.full_cancel_load_out_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'FULL_CANCEL_LOAD_OUT_REVERSE_DRIFT: apply this file as one transaction';
  END IF;
  IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._cancel_order_idem_impl_20260721(uuid,uuid,text)')), chr(13), ''))
     IS DISTINCT FROM 'e959c7e8c330d76ff3868b914d245fe1' THEN
    RAISE EXCEPTION 'FULL_CANCEL_LOAD_OUT_REVERSE_DRIFT: the follow-up router is not the one installed';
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
  IF md5(replace((SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._cancel_order_idem_impl_20260721(uuid,uuid,text)')), chr(13), ''))
     IS DISTINCT FROM '37bc26f8ad5d6025f9467abdb49a40a7' THEN
    RAISE EXCEPTION 'FULL_CANCEL_LOAD_OUT_REVERSE_DRIFT: the restored router is not the A3 one';
  END IF;
  RAISE NOTICE 'FULL_CANCEL_LOAD_OUT_REVERSE_OK';
END
$postflight$;
