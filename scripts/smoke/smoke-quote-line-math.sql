-- What a quote line comes to. The server works every number out again and ignores what the screen sent.
-- Everything rolls back.
--   1. Rate on acres: 1.5 qt an acre on 160 acres is 60 gal (48 oz an acre).
--   2. Units typed directly stay as typed; the per-acre figures come only from the rate (1 pt is 16 oz an acre).
--   3. Unit price comes from the quote's tier; price per acre, total, profit and margin follow from it.
--   4. Profit is the rounded total minus the rounded cost, line by line, and the quote adds up its lines.
DO $smoke$
DECLARE
  v_admin uuid; v_customer uuid; v_a uuid; v_b uuid; v_quote uuid; v_got text; v_case record;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_wrong jsonb := '{"price_per_unit": 1, "current_cost": 1, "total_price": 1, "profit": 1, "net_margin": 1, "price_per_acre": 1, "oz_per_acre": 1}';
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Line Math ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Line Math A ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_a;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Line Math B ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_b;
  -- A costs $60.00 and sells at $100 / $80 / $75; B costs $7.35 and sells at $10.50 on every tier.
  v_res := preview_product_pricing_changes('product_page', NULL, (
    SELECT jsonb_agg(jsonb_build_object('product_id', p.id, 'row_version', p.pricing_version, 'pricing_mode', 'margin_driven',
      'new_cost', c.cost, 'tier1_margin_percent', c.m1, 'tier2_margin_percent', c.m2, 'tier3_margin_percent', c.m3,
      'change_reason', 'Rollback smoke line math setup'))
    FROM products p JOIN (VALUES (v_a, '60.00', '40', '25', '20'), (v_b, '7.35', '30', '30', '30')) AS c(id, cost, m1, m2, m3) ON c.id = p.id), v_admin, 'smk-qlm-p1-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-qlm-a1-' || v_tag);

  FOR v_case IN
    SELECT * FROM (VALUES
      (1, 'A 60 units, 48 oz/ac, $100.00, $37.50/ac, total 6000.00, profit 2400.00, 40.00%; B 2.5 units, 16 oz/ac, $10.50, $1.31/ac, total 26.25, profit 7.87, 29.98%; quote 6026.25 cost 3618.38 profit 2407.87 39.96%'),
      (2, 'A 60 units, 48 oz/ac, $80.00, $30.00/ac, total 4800.00, profit 1200.00, 25.00%; B 2.5 units, 16 oz/ac, $10.50, $1.31/ac, total 26.25, profit 7.87, 29.98%; quote 4826.25 cost 3618.38 profit 1207.87 25.03%'),
      (3, 'A 60 units, 48 oz/ac, $75.00, $28.13/ac, total 4500.00, profit 900.00, 20.00%; B 2.5 units, 16 oz/ac, $10.50, $1.31/ac, total 26.25, profit 7.87, 29.98%; quote 4526.25 cost 3618.38 profit 907.87 20.06%')
    ) AS c(tier, expected)
  LOOP
    v_res := save_quote(NULL, jsonb_build_object('quote_number', format('[SMOKE] QLM%s-%s', v_case.tier, v_tag), 'customer_id', v_customer,
        'status', 'draft', 'tier', v_case.tier, 'commission_split', '{"splits": []}'::jsonb, 'total_price', 1, 'total_cost', 1, 'total_profit', 1),
      jsonb_build_array(jsonb_build_object('section_name', 'All', 'sort_order', 0, 'items', jsonb_build_array(
        v_wrong || jsonb_build_object('product_id', v_a, 'sort_order', 0, 'calc_mode', 'rate_acres', 'actual_rate', 1.5, 'rate_unit', 'qt',
          'acres', 160, 'unit_size', 'gal', 'total_units_needed', 1),
        v_wrong || jsonb_build_object('product_id', v_b, 'sort_order', 1, 'calc_mode', 'units_direct', 'total_units_needed', 2.5,
          'actual_rate', 1, 'rate_unit', 'pt', 'acres', 10, 'unit_size', 'gal')))),
      v_admin, format('smk-qlm-s%s-%s', v_case.tier, v_tag));
    v_quote := (v_res->>'quote_id')::uuid;
    SELECT string_agg(format('%s %s units, %s oz/ac, $%s, $%s/ac, total %s, profit %s, %s%%', left(split_part(p.product_name, ' Line Math ', 2), 1),
          trim_scale(i.total_units_needed), trim_scale(i.oz_per_acre),
          round(i.price_per_unit, 2), round(i.price_per_acre, 2), round(i.total_price, 2), round(i.profit, 2), round(i.net_margin, 2)),
        '; ' ORDER BY i.sort_order)
      || (SELECT format('; quote %s cost %s profit %s %s%%', round(q.total_price, 2), round(q.total_cost, 2), round(q.total_profit, 2), round(q.total_margin_pct, 2))
            FROM quotes q WHERE q.id = v_quote)
      INTO v_got FROM quote_items i JOIN products p ON p.id = i.product_id WHERE i.quote_id = v_quote;
    IF v_got IS DISTINCT FROM v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: tier % quote: expected %, got %', v_case.tier, v_case.expected, v_got;
    END IF;
  END LOOP;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
