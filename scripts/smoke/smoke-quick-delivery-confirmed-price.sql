-- A quick delivery saves exactly the figures the user confirmed, or nothing. Everything rolls back.
--   1. 10 gallons for a tier 2 customer with a 5% standing discount: the preview shows $123.40, less $6.17, $117.23; sent
--      back as the confirmation, the order and the draft invoice carry those amounts. The same request sent twice, even after
--      the price level moved, is one delivery.
--   2. Refused, with nothing saved: the price level or the discount moved after the confirmation; a confirmation that is
--      not the preview's answer; a line price sent by an app that confirms nothing, when it is not the price saved.
--   3. Saved: that app's request at the right price; a no-invoice delivery whose discount moved.
--   4. A driver or field worker gets no preview, and nobody signed out may run either function.
DO $smoke$
DECLARE
  v_admin uuid; v_worker uuid; v_customer uuid; v_p uuid;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_items jsonb; v_seen jsonb; v_plain jsonb; v_res jsonb; v_res2 jsonb; v_err text; v_case record; v_got text; v_n bigint;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  UPDATE billing_m4_switch SET enabled = true;
  INSERT INTO customers (farm_name, assigned_tier, standing_discount_pct) VALUES ('[SMOKE] Quick Confirmed ' || v_tag, 2, 5) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Quick Confirmed ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  v_res := preview_product_pricing_changes('product_page', NULL, (SELECT jsonb_agg(jsonb_build_object(
      'product_id', id, 'row_version', pricing_version, 'pricing_mode', 'margin_driven',
      'new_cost', '6.17', 'tier1_margin_percent', '40', 'tier2_margin_percent', '50', 'tier3_margin_percent', '60',
      'change_reason', 'Rollback smoke quick confirmed setup')) FROM products WHERE id = v_p), v_admin, 'smk-qdc-p-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-qdc-a-' || v_tag);
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size) VALUES (v_p, 'Main Warehouse', 100, 0, 'Gal');
  v_items := jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 10));

  -- 1: previewed, confirmed, saved, sent again.
  v_seen := preview_quick_delivery(v_customer, v_items, false);
  v_plain := preview_quick_delivery(v_customer, v_items, true);
  IF v_seen IS DISTINCT FROM jsonb_build_object('order_total_cents', 12340,
       'lines', jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 10, 'unit', 'Gal', 'price_tier', 2, 'unit_price_cents', 1234, 'amount_cents', 12340)),
       'invoice', jsonb_build_object('discount_pct', 5, 'discount_cents', 617, 'sales_tax_cents', 0, 'total_cents', 11723)) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the preview of 10 gallons for a tier 2 customer with 5%% off: %', v_seen;
  END IF;
  v_res := create_quick_delivery(v_customer, v_items, NULL, v_today, NULL, v_admin, 'smk-qdc-1-' || v_tag, false, v_seen);
  SET CONSTRAINTS ALL IMMEDIATE;  -- what the commit would run
  SET CONSTRAINTS ALL DEFERRED;
  UPDATE customers SET assigned_tier = 3 WHERE id = v_customer;
  v_res2 := create_quick_delivery(v_customer, v_items, NULL, v_today, NULL, v_admin, 'smk-qdc-1-' || v_tag, false, v_seen);
  SELECT format('orders %s; order $%s, invoice %s cents, lines %s', (SELECT count(*) FROM orders WHERE customer_id = v_customer), trim_scale(o.total_price), n.total_amount_cents,
      (SELECT string_agg(extended_cents::text, ', ' ORDER BY sort_order) FROM invoice_items WHERE invoice_id = n.id))
    INTO v_got FROM orders o JOIN invoices n ON n.order_id = o.id WHERE o.id = (v_res->>'order_id')::uuid;
  IF v_got IS DISTINCT FROM 'orders 1; order $123.4, invoice 11723 cents, lines 12340, -617' OR v_res IS DISTINCT FROM v_res2 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the confirmed quick delivery, sent twice: %', v_got;
  END IF;

  -- 2 and 3: the customer's level and discount at the time of the save, and what was confirmed or sent.
  SELECT count(*) INTO v_n FROM orders;
  FOR v_case IN
    SELECT * FROM (VALUES
      ('the price level moved',              3, 5::numeric, false, v_seen,                             NULL::int, 'refused'),
      ('the discount moved',                 2, 10,         false, v_seen,                             NULL,      'refused'),
      ('not the preview''s answer',          2, 5,          false, v_seen || '{"order_total_cents": 1}', NULL,    'refused'),
      ('a price sent, none confirmed: old',  2, 5,          false, NULL,                               1111,      'refused'),
      ('a price sent, none confirmed',       2, 5,          false, NULL,                               1234,      'saved'),
      ('no invoice and the discount moved',  2, 10,         true,  v_plain,                            NULL,      'saved')
    ) AS c(label, tier, pct, skip, confirmed, sent, expected)
  LOOP
    UPDATE customers SET assigned_tier = v_case.tier, standing_discount_pct = v_case.pct WHERE id = v_customer;
    v_err := 'saved';
    BEGIN
      PERFORM create_quick_delivery(v_customer, CASE WHEN v_case.sent IS NULL THEN v_items ELSE jsonb_set(v_items, '{0,price_cents}', to_jsonb(v_case.sent)) END,
        NULL, v_today, NULL, v_admin, 'smk-qdc-2-' || md5(v_case.label || v_tag), v_case.skip, v_case.confirmed);
    EXCEPTION WHEN OTHERS THEN v_err := CASE WHEN SQLERRM LIKE 'QUICK_DELIVERY_PRICE_CHANGED%' THEN 'refused' ELSE SQLERRM END; END;
    IF v_err IS DISTINCT FROM v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a quick delivery (%): expected %, got %', v_case.label, v_case.expected, v_err;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM orders) - v_n <> 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: a refused quick delivery left an order'; END IF;

  -- 4: who may.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  v_err := 'allowed';
  BEGIN
    PERFORM preview_quick_delivery(v_customer, v_items, false);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err NOT LIKE 'INSUFFICIENT_ROLE%' THEN RAISE EXCEPTION 'SMOKE_FAIL: a driver or field worker asked for a preview: %', v_err; END IF;
  IF has_function_privilege('anon', 'public.preview_quick_delivery'::regproc, 'EXECUTE') OR has_function_privilege('anon', 'public.create_quick_delivery'::regproc, 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._create_quick_delivery_confirmed'::regproc, 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._quick_delivery_saved_figures'::regproc, 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a quick delivery function is open to callers it should not be';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
