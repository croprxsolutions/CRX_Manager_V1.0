-- The three tier prices a product is sold at. Everything rolls back.
--   1. Cost and margins in, prices out: price = cost / (1 - margin). Margin is profit on the price; markup is profit on the cost.
--   2. Prices in, margins out: the same sums the other way round. A cost above the price shows as a negative margin.
--   3. A price change that makes no sense is refused with its reason, and the product keeps its prices.
DO $smoke$
DECLARE
  v_admin uuid; v_p uuid; v_got text; v_case record; v_n integer := 0;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Pricing Math ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;

  FOR v_case IN
    SELECT * FROM (VALUES
      ('margins in', '{"pricing_mode": "margin_driven", "new_cost": "60.00", "tier1_margin_percent": "40", "tier2_margin_percent": "25", "tier3_margin_percent": "20"}'::jsonb,
        NULL, 'cost 60.00; 100.00 80.00 75.00; margin 0.4000 0.2500 0.2000; markup 0.6667 0.3333 0.2500'),
      ('prices in', '{"pricing_mode": "price_driven", "new_cost": "60.00", "tier1_price": "96.00", "tier2_price": "80.00", "tier3_price": "48.00"}',
        NULL, 'cost 60.00; 96.00 80.00 48.00; margin 0.3750 0.2500 -0.2500; markup 0.6000 0.3333 -0.2000'),
      ('a 100% margin', '{"pricing_mode": "margin_driven", "new_cost": "60.00", "tier1_margin_percent": "100", "tier2_margin_percent": "25", "tier3_margin_percent": "20"}',
        'PRICING_MARGIN_PERCENT_INVALID', NULL),
      ('a negative margin', '{"pricing_mode": "margin_driven", "new_cost": "60.00", "tier1_margin_percent": "-5", "tier2_margin_percent": "25", "tier3_margin_percent": "20"}',
        'PRICING_MARGIN_PERCENT_INVALID', NULL),
      ('margins on a $0 cost', '{"pricing_mode": "margin_driven", "new_cost": "0.00", "tier1_margin_percent": "40", "tier2_margin_percent": "25", "tier3_margin_percent": "20"}',
        'PRICING_COST_INVALID', NULL),
      ('a $0 price on a real cost', '{"pricing_mode": "price_driven", "new_cost": "60.00", "tier1_price": "96.00", "tier2_price": "0.00", "tier3_price": "72.00"}',
        'PRICING_ZERO_PRICE_BELOW_COST', NULL),
      ('half a cent', '{"pricing_mode": "price_driven", "new_cost": "60.00", "tier1_price": "96.005", "tier2_price": "80.00", "tier3_price": "72.00"}',
        'PRICING_DOLLARS_INVALID', NULL)
    ) AS c(label, change, refusal, expected)
  LOOP
    v_n := v_n + 1;
    v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(v_case.change || jsonb_build_object('product_id', v_p,
        'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'change_reason', 'Rollback smoke pricing math')),
      v_admin, format('smk-ppm-p%s-%s', v_n, v_tag));
    IF v_case.refusal IS NOT NULL THEN
      IF position(v_case.refusal IN v_res::text) = 0 THEN
        RAISE EXCEPTION 'SMOKE_FAIL: % must be refused with %, got %', v_case.label, v_case.refusal, v_res;
      END IF;
    ELSE
      PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, format('smk-ppm-a%s-%s', v_n, v_tag));
      SELECT format('cost %s; %s %s %s; margin %s %s %s; markup %s %s %s', round(current_cost, 2), round(tier1_price, 2), round(tier2_price, 2), round(tier3_price, 2),
          round(tier1_margin, 4), round(tier2_margin, 4), round(tier3_margin, 4), round(tier1_gross_margin, 4), round(tier2_gross_margin, 4), round(tier3_gross_margin, 4))
        INTO v_got FROM products WHERE id = v_p;
      IF v_got IS DISTINCT FROM v_case.expected THEN RAISE EXCEPTION 'SMOKE_FAIL: %: expected %, got %', v_case.label, v_case.expected, v_got; END IF;
    END IF;
  END LOOP;

  SELECT format('cost %s; %s %s %s', round(current_cost, 2), round(tier1_price, 2), round(tier2_price, 2), round(tier3_price, 2)) INTO v_got FROM products WHERE id = v_p;
  IF v_got IS DISTINCT FROM 'cost 60.00; 96.00 80.00 48.00' THEN RAISE EXCEPTION 'SMOKE_FAIL: a refused price change moved the prices: %', v_got; END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
