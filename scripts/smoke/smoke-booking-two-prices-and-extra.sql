-- One product booked at two prices, and units taken beyond the booking. Everything rolls back.
--   1. A partial order uses up the first booked line at its price before it starts the next line at its own.
--   2. All partial orders together bill exactly what the booking says, line for line and acre for acre.
--   3. Units over the booking go on a separate order, at the booked price or today's, whichever the rep picked,
--      at today's cost; the booking order never carries them. Stock promises both.
DO $smoke$
DECLARE
  v_admin uuid; v_customer uuid; v_a uuid; v_b uuid; v_quote uuid; v_rv bigint; v_got text;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Two Prices ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Two Prices A ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_a;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Two Prices B ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_b;
  v_res := preview_product_pricing_changes('product_page', NULL, (
    SELECT jsonb_agg(jsonb_build_object('product_id', p.id, 'row_version', p.pricing_version, 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke two prices setup')) FROM products p WHERE p.id IN (v_a, v_b)), v_admin, 'smk-btp-p1-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-btp-a1-' || v_tag);

  -- A: 40 units at $11 on 80 acres, then 60 at $12 on 240 acres. B: 10 at $9. The catalog price is $10.
  v_res := save_quote(NULL, jsonb_build_object('quote_number', '[SMOKE] BTP-' || v_tag, 'customer_id', v_customer,
      'status', 'draft', 'tier', 1, 'commission_split', '{"splits": []}'::jsonb),
    jsonb_build_array(jsonb_build_object('section_name', 'Booked', 'sort_order', 0, 'items', jsonb_build_array(
      jsonb_build_object('product_id', v_a, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 40, 'unit_size', 'gal', 'acres', 80, 'price_override', 11),
      jsonb_build_object('product_id', v_a, 'sort_order', 1, 'calc_mode', 'units_direct', 'total_units_needed', 60, 'unit_size', 'gal', 'acres', 240, 'price_override', 12),
      jsonb_build_object('product_id', v_b, 'sort_order', 2, 'calc_mode', 'units_direct', 'total_units_needed', 10, 'unit_size', 'gal', 'acres', 10, 'price_override', 9)))),
    v_admin, 'smk-btp-save-' || v_tag);
  v_quote := (v_res->>'quote_id')::uuid;
  PERFORM create_quote_version(v_quote, v_admin, 'presented', 'smk-btp-send-' || v_tag, (v_res->>'row_version')::bigint);

  -- 1: 50 of A is the 40 at $11 and 10 of the 60 at $12 (a sixth of its acres).
  SELECT row_version INTO v_rv FROM quotes WHERE id = v_quote;
  v_res := draw_down_quote(v_quote, jsonb_build_array(jsonb_build_object('product_id', v_a, 'quantity', 50)), v_admin,
    'smk-btp-d1-' || v_tag, p_expected_row_version => v_rv);
  SELECT string_agg(format('%s at %s, %s ac, total %s profit %s, %s%%', trim_scale(i.total_units_needed), trim_scale(i.price_per_unit), trim_scale(i.acres),
      trim_scale(i.total_price), trim_scale(i.profit), round(i.net_margin, 2)), '; ' ORDER BY i.price_per_unit)
    || (SELECT format(' = %s, profit %s, %s%%', trim_scale(total_price), trim_scale(total_profit), round(total_margin_pct, 2)) FROM orders WHERE id = (v_res->>'order_id')::uuid)
    INTO v_got FROM order_items i WHERE i.order_id = (v_res->>'order_id')::uuid;
  IF v_got IS DISTINCT FROM '40 at 11, 80 ac, total 440 profit 200, 45.45%; 10 at 12, 40 ac, total 120 profit 60, 50.00% = 560, profit 260, 46.43%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the first 50 units: %', v_got;
  END IF;

  -- 2 and 3: the last 50 of A plus 5 more at the booked price, and all 10 of B plus 4 more at today's.
  SELECT row_version INTO v_rv FROM quotes WHERE id = v_quote;
  v_res := draw_down_quote(v_quote, jsonb_build_array(
      jsonb_build_object('product_id', v_a, 'quantity', 55, 'extra_price', 'booked'),
      jsonb_build_object('product_id', v_b, 'quantity', 14, 'extra_price', 'today')), v_admin,
    'smk-btp-d2-' || v_tag, p_expected_row_version => v_rv);
  SELECT string_agg(format('%s at %s, %s ac, total %s profit %s', trim_scale(i.total_units_needed), trim_scale(i.price_per_unit), trim_scale(i.acres),
      trim_scale(i.total_price), trim_scale(i.profit)), '; ' ORDER BY i.price_per_unit DESC)
    || (SELECT format(' = %s, profit %s', trim_scale(total_price), trim_scale(total_profit)) FROM orders WHERE id = (v_res->>'order_id')::uuid)
    INTO v_got FROM order_items i WHERE i.order_id = (v_res->>'order_id')::uuid;
  IF v_got IS DISTINCT FROM '50 at 12, 200 ac, total 600 profit 300; 10 at 9, 10 ac, total 90 profit 30 = 690, profit 330' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the rest of the booking: %', v_got;
  END IF;
  SELECT string_agg(format('%s at %s, total %s profit %s, %s%%', trim_scale(i.total_units_needed), trim_scale(i.price_per_unit),
      trim_scale(i.total_price), trim_scale(i.profit), trim_scale(i.net_margin)), '; ' ORDER BY i.price_per_unit DESC)
    || format(' = %s, cost %s, profit %s, %s%%', trim_scale(max(o.total_price)), trim_scale(max(o.total_cost)), trim_scale(max(o.total_profit)), trim_scale(max(o.total_margin_pct)))
    INTO v_got FROM orders o JOIN order_items i ON i.order_id = o.id WHERE o.customer_id = v_customer AND o.quote_id IS NULL;
  IF v_got IS DISTINCT FROM '5 at 12, total 60 profit 30, 50%; 4 at 10, total 40 profit 16, 40% = 100, cost 54, profit 46, 46%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the units over the booking: %', v_got;
  END IF;
  -- Both booking orders together are the quote, to the cent.
  SELECT format('ordered %s, quoted %s, %s', trim_scale(SUM(o.total_price)), trim_scale(max(q.total_price)), max(q.status))
    INTO v_got FROM orders o JOIN quotes q ON q.id = o.quote_id WHERE o.quote_id = v_quote;
  IF v_got IS DISTINCT FROM 'ordered 1250, quoted 1250, accepted' THEN RAISE EXCEPTION 'SMOKE_FAIL: the finished booking: %', v_got; END IF;
  SELECT string_agg(trim_scale(quantity_prebooked)::text, ' and ' ORDER BY quantity_prebooked DESC) INTO v_got FROM inventory WHERE product_id IN (v_a, v_b);
  IF v_got IS DISTINCT FROM '105 and 14' THEN RAISE EXCEPTION 'SMOKE_FAIL: stock promises %, expected 105 of A and 14 of B', v_got; END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
