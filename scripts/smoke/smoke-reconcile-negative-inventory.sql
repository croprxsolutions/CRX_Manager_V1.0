-- #2957. Runs inside the disposable real-schema prover, then rolls back.
DO $smoke$
DECLARE
  v_admin uuid;
  v_each uuid := gen_random_uuid();
  v_gal uuid := gen_random_uuid();
  v_each_row uuid := gen_random_uuid();
  v_gal_row uuid := gen_random_uuid();
  v_key text := 'smoke-2957-' || v_each_row::text;
  v_result jsonb;
  v_retry jsonb;
BEGIN
  SELECT id INTO STRICT v_admin FROM public.profiles WHERE role = 'admin' AND is_active LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- The disposable schema has no seeded unit rows; live has Ea (both, 1 oz-factor) and Gal (liquid, 128).
  INSERT INTO public.unit_conversions (unit, factor_oz, unit_type)
  SELECT v.u, v.f, v.t FROM (VALUES ('Ea', 1::numeric, 'both'), ('Gal', 128::numeric, 'liquid')) v(u, f, t)
   WHERE NOT EXISTS (SELECT 1 FROM public.unit_conversions WHERE unit = v.u);
  INSERT INTO public.product_form_units (product_form, unit) VALUES ('each', 'Ea') ON CONFLICT DO NOTHING;

  INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
    rate_per_acre, pricing_version, is_active) VALUES
    (v_each, '[SMOKE] Reconcile Ea', v_each::text, 'each', 'Ea', 'Ea', 'Ea', 'Ea', 1, 1, true),
    (v_gal, '[SMOKE] Reconcile Gal', v_gal::text, 'liquid', 'Gal', 'Gal', 'Gal', 'Gal', 1, 1, true);
  INSERT INTO public.inventory (id, product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES
    (v_each_row, v_each, 'Main Warehouse', 'Ea', -10, 0, 0),
    (v_gal_row, v_gal, 'Main Warehouse', 'Gal', -10, 0, 0);

  -- AFTER probes (the before/after runner reuses the setup above).
  SET LOCAL ROLE authenticated;
  PERFORM public.adjust_inventory(v_each_row, 4, '[SMOKE] Stock moved after the screen opened', v_admin, v_key || '-adjust');
  RESET ROLE;

  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.reconcile_negative_inventory(v_each_row, 0, -10, '[SMOKE] Counted', v_admin, v_key || '-stale');
    RAISE EXCEPTION 'Stale reconciliation unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM = 'Stock changed since you opened this (now -6). Review the new balance and try again.', SQLERRM;
  END;

  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.reconcile_negative_inventory(v_each_row, 2.5, -6, '[SMOKE] Counted', v_admin, v_key || '-fraction');
    RAISE EXCEPTION 'Fractional Ea reconciliation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN
    ASSERT SQLERRM LIKE 'WHOLE_ITEMS_ONLY:%', SQLERRM;
  END;

  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.reconcile_negative_inventory(v_each_row, 0, NULL, '[SMOKE] Counted', v_admin, v_key || '-null');
    RAISE EXCEPTION 'Missing expected quantity unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM = 'Reload Inventory Cleanup to see the current stock balance, then try again.', SQLERRM;
  END;

  ASSERT (SELECT quantity_available FROM public.inventory WHERE id = v_each_row) = -6, 'A refusal changed the stock';
  ASSERT (SELECT count(*) FROM public.inventory_transactions WHERE product_id = v_each) = 1, 'A refusal wrote stock history';
  ASSERT NOT EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key IN
    (v_key || '-stale', v_key || '-fraction', v_key || '-null')), 'A refusal wrote a receipt';

  SET LOCAL ROLE authenticated;
  v_result := public.reconcile_negative_inventory(v_each_row, 0, -6, '[SMOKE] Counted', v_admin, v_key);
  v_retry := public.reconcile_negative_inventory(v_each_row, 0, -6.0, '[SMOKE] Counted', v_admin, v_key);
  PERFORM public.reconcile_negative_inventory(v_gal_row, 2.5, -10, '[SMOKE] Counted', v_admin, v_key || '-gal');
  RESET ROLE;
  SET CONSTRAINTS public.require_bound_replay_receipt_20261015 IMMEDIATE;
  SET CONSTRAINTS public.require_bound_replay_receipt_20261015 DEFERRED; -- checked above; later calls bind before commit

  ASSERT v_result @> '{"success":true,"old_quantity":-6,"new_quantity":0,"delta":6}'::jsonb, 'Wrong adjustment result';
  ASSERT v_retry = v_result, 'Exact retry did not return the first result';
  ASSERT (SELECT quantity_available FROM public.inventory WHERE id = v_each_row) = 0, 'Matching balance did not save';
  ASSERT (SELECT quantity_available FROM public.inventory WHERE id = v_gal_row) = 2.5, 'Fractional gallons did not save';
  ASSERT (SELECT count(*) FROM public.inventory_transactions WHERE product_id = v_each) = 2, 'Retry wrote stock history again';
  ASSERT (SELECT count(*) FROM public.inventory_transactions WHERE product_id = v_gal AND quantity = 12.5) = 1, 'Wrong gallon transaction';
  ASSERT (SELECT count(*) FROM public.idempotency_keys WHERE idempotency_key = v_key AND operation = 'reconcile_negative_inventory'
    AND request_actor_id = v_admin AND request_fingerprint IS NOT NULL) = 1, 'Reconciliation receipt was not bound';

  -- A balance with more digits than a JavaScript double keeps still matches what the screen sent back.
  UPDATE public.inventory SET quantity_available = -3.33333333333333333 WHERE id = v_gal_row;
  SET LOCAL ROLE authenticated;
  v_result := public.reconcile_negative_inventory(v_gal_row, 1, -3.3333333333333335, '[SMOKE] Counted', v_admin, v_key || '-long');
  RESET ROLE;
  ASSERT (SELECT quantity_available FROM public.inventory WHERE id = v_gal_row) = 1, 'Long-decimal balance could not be reconciled';
  SET CONSTRAINTS public.require_bound_replay_receipt_20261015 IMMEDIATE;

  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.reconcile_negative_inventory(v_each_row, 0, -10, '[SMOKE] Counted', v_admin, v_key);
    RAISE EXCEPTION 'A retry with a different expected balance unexpectedly succeeded';
  EXCEPTION WHEN OTHERS THEN
    ASSERT SQLERRM LIKE 'IDEMPOTENCY_INTENT_MISMATCH%', SQLERRM;
  END;

  ASSERT to_regprocedure('public.reconcile_negative_inventory(uuid,numeric,text,uuid,text)') IS NULL, 'Old wrapper remains';
  ASSERT to_regprocedure('public._reconcile_negative_inventory_replay_impl_20261015(uuid,numeric,text,uuid,text)') IS NULL, 'Old implementation remains';
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.reconcile_negative_inventory(v_each_row, 0, '[SMOKE] Counted'::text, v_admin, v_key);
    RAISE EXCEPTION 'The old call unexpectedly resolved';
  EXCEPTION WHEN undefined_function THEN
    NULL;
  END;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: stale/whole-item refusals, matching and gallon saves, receipt replay, old signatures gone';
END;
$smoke$;
