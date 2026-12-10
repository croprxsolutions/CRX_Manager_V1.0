-- WHY (#2950): Add Inventory on the Inventory screen is restricted to administrators.
-- WHAT: Require an active admin before looking up a retry receipt, and again in the private implementation.
-- The public wrapper is from 20261102220000_receive_po_items_active_warehouse_only.sql.
-- The private implementation is from 20270412110000_whole_item_quantities_followups.sql.
-- ROLLBACK: Use a reviewed forward migration restoring those two definitions; there are no row changes to undo.
-- idempotency-body-check: exempt -- the wrapper delegates saving the receipt to the private implementation
-- and binds it to the request; the implementation keeps its existing check_idempotency/save_idempotency pair.

DO $preflight$
DECLARE
  v_expected record;
  v_fn pg_proc;
BEGIN
  FOR v_expected IN SELECT * FROM (VALUES
    ('manual_inventory_add', '4b06560562334b5b07c8951a6137b1b5', '7707048849ae1fd83486a0cd4e27bb92', '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'),
    ('_manual_inventory_add_replay_impl_20261015', 'f741844f6907c41ebf3329fa15b1a21c', '84c8fda817beae6d29b034ddbe8b2c75', '{postgres=X/postgres}')
  ) AS expected(fn, pre_md5, post_md5, acl)
  LOOP
    SELECT * INTO v_fn FROM pg_proc
     WHERE oid = to_regprocedure('public.' || v_expected.fn || '(uuid,text,numeric,text,uuid,text,numeric,text,numeric,numeric)');
    IF v_fn.oid IS NULL OR (
      SELECT count(*) FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace AND proname = v_expected.fn
    ) <> 1 THEN
      RAISE EXCEPTION 'MANUAL_ADD_ADMIN_PREFLIGHT: % missing or has an unexpected overload', v_expected.fn;
    END IF;
    IF md5(replace(v_fn.prosrc, chr(13), '')) NOT IN (v_expected.pre_md5, v_expected.post_md5)
       OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR NOT v_fn.prosecdef
       OR (SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(v_fn.proacl) g)::text IS DISTINCT FROM v_expected.acl
       OR pg_get_userbyid(v_fn.proowner) IS DISTINCT FROM 'postgres' THEN
      RAISE EXCEPTION 'MANUAL_ADD_ADMIN_PREFLIGHT: % body, settings, owner or grants drifted', v_expected.fn;
    END IF;
  END LOOP;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.manual_inventory_add(
  p_product_id uuid,
  p_location text,
  p_quantity numeric,
  p_unit_size text DEFAULT NULL::text,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_notes text DEFAULT NULL::text,
  p_unit_cost numeric DEFAULT NULL::numeric,
  p_idempotency_key text DEFAULT NULL::text,
  p_reorder_point numeric DEFAULT NULL::numeric,
  p_min_stock_level numeric DEFAULT NULL::numeric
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
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: manual_inventory_add requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM public.profiles
     WHERE id = v_actor
       AND role = 'admin'
       AND is_active = true
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: Only active admins can adjust inventory';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor,
    'product_id', p_product_id,
    'location', p_location,
    'quantity', p_quantity,
    'unit_size', p_unit_size,
    'notes', p_notes,
    'unit_cost', p_unit_cost,
    'reorder_point', p_reorder_point,
    'min_stock_level', p_min_stock_level
  ));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'manual_inventory_add', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  -- KI-85: refuse, never normalize, any location but Main Warehouse until transfers exist.
  -- The check share-locks the Main Warehouse row, so it is not deactivated or renamed before the add commits.
  IF v_replay IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.warehouses w
     WHERE w.is_active AND w.name = 'Main Warehouse'
       AND COALESCE(p_location, 'Main Warehouse') = 'Main Warehouse'
     FOR SHARE
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'UNKNOWN_STORAGE_LOCATION: stock can be added only to Main Warehouse until stock transfers between warehouses exist';
  END IF;
  -- On a saved replay the impl's own check_idempotency returns the stored result before any write
  -- (20260702141000), unchanged since 20261016140000; proven live 2026-11-02 (stock rose once).
  v_result := public._manual_inventory_add_replay_impl_20261015(p_product_id, p_location, p_quantity, p_unit_size, p_performed_by, p_notes, p_unit_cost, p_idempotency_key, p_reorder_point, p_min_stock_level);
  IF v_replay IS NULL THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'manual_inventory_add', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._manual_inventory_add_replay_impl_20261015(
  p_product_id      uuid,
  p_location        text,
  p_quantity        numeric,
  p_unit_size       text    DEFAULT NULL::text,
  p_performed_by    uuid    DEFAULT NULL::uuid,
  p_notes           text    DEFAULT NULL::text,
  p_unit_cost       numeric DEFAULT NULL::numeric,
  p_idempotency_key text    DEFAULT NULL::text,
  p_reorder_point   numeric DEFAULT NULL::numeric,
  p_min_stock_level numeric DEFAULT NULL::numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor    uuid;
  v_existing record;
  v_product  record;
  v_note     text;
  v_idemp_existing jsonb;
  v_result   jsonb;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role = 'admin') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: Only active admins can adjust inventory';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_idemp_existing := check_idempotency(p_idempotency_key, 'manual_inventory_add');
    IF v_idemp_existing IS NOT NULL THEN RETURN v_idemp_existing; END IF;
  END IF;

  SELECT * INTO v_existing
  FROM inventory WHERE product_id = p_product_id AND location = COALESCE(p_location, 'Main Warehouse');

  IF FOUND THEN
    RAISE EXCEPTION 'Inventory record already exists for this product at this location. Use Receive or Adjust instead.';
  END IF;

  SELECT * INTO v_product FROM products WHERE id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found';
  END IF;
  -- Whole-item products take whole quantities (20270314100000; D4: refuse, never round).
  PERFORM public._assert_whole_item_quantity(p_product_id, p_quantity);

  INSERT INTO inventory (product_id, location, quantity_available, unit_size, reorder_point, min_stock_level)
  VALUES (
    p_product_id,
    COALESCE(p_location, 'Main Warehouse'),
    GREATEST(p_quantity, 0),
    COALESCE(p_unit_size, v_product.unit_size),
    GREATEST(COALESCE(p_reorder_point, 0), 0),
    GREATEST(COALESCE(p_min_stock_level, 0), 0)
  );

  -- p_unit_cost is ignored: inventory notes are readable by sales reps, and cost is admin-only.
  v_note := COALESCE(p_notes, 'Initial inventory record created with ' || p_quantity || ' units');

  IF p_quantity > 0 THEN
    INSERT INTO inventory_transactions (
      product_id, transaction_type, quantity,
      to_location, performed_by, notes
    ) VALUES (
      p_product_id, 'adjusted', p_quantity,
      COALESCE(p_location, 'Main Warehouse'), v_actor,
      v_note
    );
  END IF;

  v_result := jsonb_build_object('success', true);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'manual_inventory_add', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

DO $postflight$
DECLARE
  v_expected record;
  v_fn pg_proc;
BEGIN
  FOR v_expected IN SELECT * FROM (VALUES
    ('manual_inventory_add', '7707048849ae1fd83486a0cd4e27bb92', '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'),
    ('_manual_inventory_add_replay_impl_20261015', '84c8fda817beae6d29b034ddbe8b2c75', '{postgres=X/postgres}')
  ) AS expected(fn, post_md5, acl)
  LOOP
    SELECT * INTO v_fn FROM pg_proc
     WHERE oid = to_regprocedure('public.' || v_expected.fn || '(uuid,text,numeric,text,uuid,text,numeric,text,numeric,numeric)');
    IF v_fn.oid IS NULL OR (
      SELECT count(*) FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace AND proname = v_expected.fn
    ) <> 1 THEN
      RAISE EXCEPTION 'MANUAL_ADD_ADMIN_POSTFLIGHT: % missing or has an unexpected overload', v_expected.fn;
    END IF;
    IF md5(replace(v_fn.prosrc, chr(13), '')) IS DISTINCT FROM v_expected.post_md5
       OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR NOT v_fn.prosecdef
       OR (SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(v_fn.proacl) g)::text IS DISTINCT FROM v_expected.acl
       OR pg_get_userbyid(v_fn.proowner) IS DISTINCT FROM 'postgres' THEN
      RAISE EXCEPTION 'MANUAL_ADD_ADMIN_POSTFLIGHT: % body, settings, owner or grants drifted', v_expected.fn;
    END IF;
  END LOOP;
END;
$postflight$;
