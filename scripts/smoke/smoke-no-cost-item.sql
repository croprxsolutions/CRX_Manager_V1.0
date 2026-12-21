-- No-cost items (20270429170000): an admin marks a $0-cost product with no history, then it quotes at $0 with a
-- $0 cost, a $0.50 price is refused, and the mark is permanent. Only invented rows; the final exception rolls the
-- whole statement back. Full chain (convert, draw, copy, restore, commission): prove-no-cost-item-real-schema.mjs.
DO $smoke$
DECLARE
  v_admin uuid;
  v_water uuid := gen_random_uuid();
  v_customer uuid := gen_random_uuid();
  v_quote uuid;
  r jsonb;
  t text;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: no active admin to act as'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit)
  VALUES (v_water, '[SMOKE] no-cost water', 'gal', 'liquid', 'Gal');
  INSERT INTO public.customers (id, farm_name) VALUES (v_customer, '[SMOKE] no-cost farm');
  SELECT public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_water, 'row_version', (SELECT pricing_version FROM public.products WHERE id = v_water),
      'pricing_mode', 'price_driven', 'new_cost', '0.00', 'tier1_price', '0.00', 'tier2_price', '0.00',
      'tier3_price', '0.00', 'change_reason', 'smoke no-cost item')), v_admin, 'smoke-nc-preview-' || v_water)
    INTO r;
  PERFORM public.apply_product_pricing_change_set((r->>'change_set_id')::uuid, r->>'request_fingerprint', v_admin,
    'smoke-nc-apply-' || v_water);

  -- Before the mark: refused as "no cost entered".
  BEGIN
    PERFORM public.save_quote(NULL::uuid, jsonb_build_object('quote_number', 'QSMOKE-NC-1', 'customer_id', v_customer,
      'status', 'draft', 'tier', 1, 'commission_split', jsonb_build_object('splits', '[]'::jsonb)),
      jsonb_build_array(jsonb_build_object('section_name', 'North', 'sort_order', 0, 'items', jsonb_build_array(
        jsonb_build_object('product_id', v_water, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 100,
          'price_per_unit', 0, 'current_cost', 0, 'unit_size', 'Gal', 'acres', 0)))), v_admin, 'smoke-nc-q1-' || v_water);
    t := 'NOT REFUSED';
  EXCEPTION WHEN OTHERS THEN t := SQLERRM;
  END;
  IF t NOT LIKE 'COST_BASIS_REQUIRED%' THEN RAISE EXCEPTION 'SMOKE_FAIL: unmarked $0 product: %', t; END IF;

  PERFORM public.mark_product_no_cost_item(v_water, 'smoke: water is free', 'smoke-nc-mark-' || v_water);
  IF NOT (SELECT no_cost_item FROM public.products WHERE id = v_water) THEN RAISE EXCEPTION 'SMOKE_FAIL: not marked'; END IF;

  r := public.save_quote(NULL::uuid, jsonb_build_object('quote_number', 'QSMOKE-NC-2', 'customer_id', v_customer,
      'status', 'draft', 'tier', 1, 'commission_split', jsonb_build_object('splits', '[]'::jsonb)),
      jsonb_build_array(jsonb_build_object('section_name', 'North', 'sort_order', 0, 'items', jsonb_build_array(
        jsonb_build_object('product_id', v_water, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 100,
          'price_per_unit', 0, 'current_cost', 0, 'unit_size', 'Gal', 'acres', 0)))), v_admin, 'smoke-nc-q2-' || v_water);
  SELECT id INTO v_quote FROM public.quotes WHERE quote_number = 'QSMOKE-NC-2';
  IF (SELECT cost_at_quote_cents FROM public.quote_items WHERE quote_id = v_quote AND product_id = v_water) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: marked water line did not record a $0 cost';
  END IF;

  BEGIN
    PERFORM public.save_quote(NULL::uuid, jsonb_build_object('quote_number', 'QSMOKE-NC-3', 'customer_id', v_customer,
      'status', 'draft', 'tier', 1, 'commission_split', jsonb_build_object('splits', '[]'::jsonb)),
      jsonb_build_array(jsonb_build_object('section_name', 'North', 'sort_order', 0, 'items', jsonb_build_array(
        jsonb_build_object('product_id', v_water, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 100,
          'price_per_unit', 0.5, 'current_cost', 0, 'unit_size', 'Gal', 'acres', 0)))), v_admin, 'smoke-nc-q3-' || v_water);
    t := 'NOT REFUSED';
  EXCEPTION WHEN OTHERS THEN t := SQLERRM;
  END;
  IF t NOT LIKE 'NO_COST_ITEM_PRICE_MUST_BE_ZERO%' THEN RAISE EXCEPTION 'SMOKE_FAIL: $0.50 water: %', t; END IF;

  BEGIN
    UPDATE public.products SET no_cost_item = false WHERE id = v_water;
    t := 'NOT REFUSED';
  EXCEPTION WHEN OTHERS THEN t := SQLERRM;
  END;
  IF t NOT LIKE 'NO_COST_ITEM_PERMANENT%' THEN RAISE EXCEPTION 'SMOKE_FAIL: unmark: %', t; END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
