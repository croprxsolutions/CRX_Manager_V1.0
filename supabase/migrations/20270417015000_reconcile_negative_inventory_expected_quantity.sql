-- #2957: reconcile a negative balance only if it matches the balance the admin saw.
-- Apply with the matching screen release. The old five-argument callers will stop saving.
-- Run in one transaction. If the preflight or postflight fails, both old functions stay in place.

CREATE TEMP TABLE reconcile_expected_baseline ON COMMIT DROP AS
SELECT p.proname, p.proowner, md5(replace(p.prosrc, chr(13), '')) AS body_md5
FROM pg_catalog.pg_proc p
WHERE p.oid IN (
  to_regprocedure('public.reconcile_negative_inventory(uuid,numeric,text,uuid,text)'),
  to_regprocedure('public._reconcile_negative_inventory_replay_impl_20261015(uuid,numeric,text,uuid,text)')
);

DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_temp.reconcile_expected_baseline) <> 2
     OR EXISTS (
       SELECT 1 FROM pg_temp.reconcile_expected_baseline
       WHERE body_md5 IS DISTINCT FROM CASE proname
         WHEN 'reconcile_negative_inventory' THEN '450071431bb2f4afbc1d3fb782070928'
         WHEN '_reconcile_negative_inventory_replay_impl_20261015' THEN 'fb4c3b85be436807323414ca682efd2f'
       END
     ) THEN
    RAISE EXCEPTION 'RECONCILE_EXPECTED_PREFLIGHT: original reconcile signatures or bodies have drifted';
  END IF;
  IF to_regprocedure('public._assert_whole_item_quantity(uuid,numeric,text)') IS NULL THEN
    RAISE EXCEPTION 'RECONCILE_EXPECTED_PREFLIGHT: whole-item quantity check is missing';
  END IF;
END;
$preflight$;

DROP FUNCTION public.reconcile_negative_inventory(uuid, numeric, text, uuid, text);
DROP FUNCTION public._reconcile_negative_inventory_replay_impl_20261015(uuid, numeric, text, uuid, text);

CREATE FUNCTION public._reconcile_negative_inventory_replay_impl_20261015(
  p_inventory_id uuid,
  p_new_quantity numeric,
  p_expected_quantity numeric,
  p_reason text,
  p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $impl$
DECLARE
  v_actor    uuid := auth.uid();
  v_existing jsonb;
  v_inv      record;
  v_delta    numeric;
  v_result   jsonb;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required to reconcile inventory';
  END IF;

  IF p_reason IS NULL OR trim(p_reason) = '' THEN
    RAISE EXCEPTION 'Reason is required for reconciliation';
  END IF;
  IF p_new_quantity IS NULL OR p_new_quantity < 0 THEN
    RAISE EXCEPTION 'New quantity must be >= 0';
  END IF;
  IF p_new_quantity IN ('NaN'::numeric, 'Infinity'::numeric) THEN
    RAISE EXCEPTION 'New quantity must be a number';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'reconcile_negative_inventory');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_inv FROM public.inventory WHERE id = p_inventory_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory row not found: %', p_inventory_id;
  END IF;

  IF p_expected_quantity IS NULL OR p_expected_quantity IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) THEN
    RAISE EXCEPTION 'Reload Inventory Cleanup to see the current stock balance, then try again.';
  END IF;
  -- The screen holds the balance as a JavaScript double, so compare at double precision:
  -- a stored value with more digits than a double keeps must still match what was shown.
  IF v_inv.quantity_available::float8 IS DISTINCT FROM p_expected_quantity::float8 THEN
    RAISE EXCEPTION 'Stock changed since you opened this (now %). Review the new balance and try again.',
      trim_scale(v_inv.quantity_available);
  END IF;

  IF COALESCE(v_inv.quantity_available, 0) >= 0 THEN
    RAISE EXCEPTION 'Only stock below zero can be reconciled here; this item has % on hand. Use a count or an adjustment instead.',
      COALESCE(v_inv.quantity_available, 0);
  END IF;

  PERFORM public._assert_whole_item_quantity(v_inv.product_id, p_new_quantity);
  v_delta := p_new_quantity - v_inv.quantity_available;

  UPDATE public.inventory
  SET quantity_available = p_new_quantity,
      updated_at = now()
  WHERE id = p_inventory_id;

  INSERT INTO public.inventory_transactions (
    product_id, transaction_type, quantity,
    to_location, performed_by, notes
  ) VALUES (
    v_inv.product_id, 'adjusted', v_delta,
    v_inv.location, v_actor,
    'RECONCILIATION (was ' || v_inv.quantity_available::text ||
    ', now ' || p_new_quantity::text || '): ' || p_reason
  );

  v_result := jsonb_build_object(
    'success',       true,
    'inventory_id',  p_inventory_id,
    'product_id',    v_inv.product_id,
    'old_quantity',  v_inv.quantity_available,
    'new_quantity',  p_new_quantity,
    'delta',         v_delta
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.save_idempotency(p_idempotency_key, 'reconcile_negative_inventory', v_result);
  END IF;

  RETURN v_result;
END;
$impl$;

REVOKE ALL ON FUNCTION public._reconcile_negative_inventory_replay_impl_20261015(uuid, numeric, numeric, text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.reconcile_negative_inventory(
  p_inventory_id uuid,
  p_new_quantity numeric,
  p_expected_quantity numeric,
  p_reason text,
  p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $wrapper$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: reconcile_negative_inventory requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor,
    'inventory_id', p_inventory_id,
    'new_quantity', trim_scale(p_new_quantity),
    'expected_quantity', trim_scale(p_expected_quantity),
    'reason', p_reason
  ));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'reconcile_negative_inventory', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  v_result := public._reconcile_negative_inventory_replay_impl_20261015(
    p_inventory_id, p_new_quantity, p_expected_quantity, p_reason, p_performed_by, p_idempotency_key
  );
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'reconcile_negative_inventory', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$wrapper$;

REVOKE ALL ON FUNCTION public.reconcile_negative_inventory(uuid, numeric, numeric, text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_negative_inventory(uuid, numeric, numeric, text, uuid, text)
  TO authenticated;

DO $postflight$
DECLARE
  v_fn record;
  v_checked integer := 0;
BEGIN
  FOR v_fn IN
    SELECT p.*, b.proowner AS original_owner, p.proname = 'reconcile_negative_inventory' AS is_wrapper
    FROM pg_catalog.pg_proc p
    JOIN pg_temp.reconcile_expected_baseline b ON b.proname = p.proname
    WHERE p.pronamespace = 'public'::regnamespace
  LOOP
    IF v_fn.oid IS DISTINCT FROM to_regprocedure(format('public.%I(uuid,numeric,numeric,text,uuid,text)', v_fn.proname))
       OR v_fn.proowner <> v_fn.original_owner
       OR NOT v_fn.prosecdef
       OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR v_fn.prorettype <> 'jsonb'::regtype
       OR v_fn.pronargdefaults <> 2
       OR v_fn.proargnames[3] IS DISTINCT FROM 'p_expected_quantity'
       OR md5(replace(v_fn.prosrc, chr(13), '')) IS DISTINCT FROM (CASE WHEN v_fn.is_wrapper
         THEN '0af4312cb35a18a75457f699301798cb' ELSE 'f407fccea638e07b9036ef5c82c0eca5' END)
       OR has_function_privilege('authenticated', v_fn.oid, 'EXECUTE') IS DISTINCT FROM v_fn.is_wrapper
       OR has_function_privilege('anon', v_fn.oid, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn.oid, 'EXECUTE')
       OR EXISTS (
         SELECT 1 FROM aclexplode(coalesce(v_fn.proacl, acldefault('f', v_fn.proowner))) a
         WHERE a.grantee <> v_fn.proowner
           AND NOT (v_fn.is_wrapper AND a.grantee = 'authenticated'::regrole AND NOT a.is_grantable)
       ) THEN
      RAISE EXCEPTION 'RECONCILE_EXPECTED_POSTFLIGHT: unexpected signature, body, owner or grants for %', v_fn.proname;
    END IF;
    v_checked := v_checked + 1;
  END LOOP;
  IF v_checked <> 2 THEN
    RAISE EXCEPTION 'RECONCILE_EXPECTED_POSTFLIGHT: expected exactly one wrapper and one implementation';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK: reconciliation requires the displayed balance and enforces whole-item quantities';
END;
$postflight$;

NOTIFY pgrst, 'reload schema';
