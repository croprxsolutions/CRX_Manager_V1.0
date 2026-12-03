-- STATUS: NOT APPLIED
-- Rollout: apply the database first and deploy the frontend right after. Until each
-- device reloads the new app (an installed app keeps its old screen until reloaded),
-- new writes from old screens receive STOCK_VERSION_REQUIRED or LOTS_VERSION_REQUIRED.
-- A frontend deployed before this migration cannot save until it is applied.
-- Matching receipts still replay.
-- #2957: Bind a reconciliation to the on-hand balance the admin saw.
-- A new write without that balance must reload. A same-request retry still
-- replays a saved receipt before checking current stock.

DROP FUNCTION public.reconcile_negative_inventory(uuid, numeric, text, uuid, text);

CREATE FUNCTION public.reconcile_negative_inventory(
  p_inventory_id uuid,
  p_new_quantity numeric,
  p_reason text,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_idempotency_key text DEFAULT NULL::text,
  p_expected_current_quantity text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
  v_current_quantity numeric;
  v_request jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: reconcile_negative_inventory requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required to reconcile inventory' USING ERRCODE = '42501';
  END IF;
  v_request := jsonb_build_object(
    'actor_id', v_actor,
    'inventory_id', p_inventory_id,
    'new_quantity', p_new_quantity,
    'reason', p_reason
  );
  -- An old tab can redeem its existing receipt with its original fingerprint.
  IF p_expected_current_quantity IS NOT NULL THEN
    v_request := v_request || jsonb_build_object('expected_current_quantity', p_expected_current_quantity);
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(v_request);
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'reconcile_negative_inventory', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
    END IF;
    RETURN v_replay -> 'result';
  END IF;
  IF p_expected_current_quantity IS NULL THEN
    RAISE EXCEPTION 'STOCK_VERSION_REQUIRED: Reload the page to review the current balance before reconciling.';
  END IF;

  SELECT quantity_available INTO v_current_quantity
    FROM public.inventory WHERE id = p_inventory_id FOR UPDATE;
  IF NOT FOUND OR v_current_quantity IS DISTINCT FROM p_expected_current_quantity::numeric THEN
    RAISE EXCEPTION 'STOCK_CHANGED: Stock changed since you opened this; review the new balance';
  END IF;
  v_result := public._reconcile_negative_inventory_replay_impl_20261015(p_inventory_id, p_new_quantity, p_reason, p_performed_by, p_idempotency_key);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'reconcile_negative_inventory', v_fingerprint);
  RETURN v_result;
END;
$function$;

ALTER FUNCTION public.reconcile_negative_inventory(uuid, numeric, text, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reconcile_negative_inventory(uuid, numeric, text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reconcile_negative_inventory(uuid, numeric, text, uuid, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public._reconcile_negative_inventory_replay_impl_20261015(p_inventory_id uuid, p_new_quantity numeric, p_reason text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor    uuid;
  v_existing jsonb;
  v_inv      record;
  v_delta    numeric;
  v_result   jsonb;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Admin access required to reconcile inventory';
  END IF;

  IF p_reason IS NULL OR trim(p_reason) = '' THEN
    RAISE EXCEPTION 'Reason is required for reconciliation';
  END IF;

  IF p_new_quantity IS NULL OR p_new_quantity < 0 THEN
    RAISE EXCEPTION 'New quantity must be >= 0';
  END IF;
  -- numeric NaN sorts above every number and Infinity passes >= 0; neither is a count.
  IF p_new_quantity IN ('NaN'::numeric, 'Infinity'::numeric) THEN
    RAISE EXCEPTION 'New quantity must be a number';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'reconcile_negative_inventory');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_inv FROM inventory WHERE id = p_inventory_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory row not found: %', p_inventory_id;
  END IF;

  -- KI-139: this tool only fixes stock that went below zero; a count or an adjustment changes anything else.
  IF COALESCE(v_inv.quantity_available, 0) >= 0 THEN
    RAISE EXCEPTION 'Only stock below zero can be reconciled here; this item has % on hand. Use a count or an adjustment instead.',
      COALESCE(v_inv.quantity_available, 0);
  END IF;

  PERFORM public._assert_whole_item_quantity(v_inv.product_id, p_new_quantity);

  v_delta := p_new_quantity - COALESCE(v_inv.quantity_available, 0);

  UPDATE inventory
  SET quantity_available = p_new_quantity,
      updated_at = now()
  WHERE id = p_inventory_id;

  INSERT INTO inventory_transactions (
    product_id, transaction_type, quantity,
    to_location, performed_by, notes
  ) VALUES (
    v_inv.product_id, 'adjusted', v_delta,
    v_inv.location, v_actor,
    'RECONCILIATION (was ' || COALESCE(v_inv.quantity_available, 0)::text ||
    ', now ' || p_new_quantity::text || '): ' || p_reason
  );

  v_result := jsonb_build_object(
    'success',           true,
    'inventory_id',      p_inventory_id,
    'product_id',        v_inv.product_id,
    'old_quantity',      COALESCE(v_inv.quantity_available, 0),
    'new_quantity',      p_new_quantity,
    'delta',             v_delta
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'reconcile_negative_inventory', v_result);
  END IF;

  RETURN v_result;
END;
$function$;
