-- An order delivers and returns only what it holds, and stock follows exactly. Everything rolls back.
--   1. Ordering 10 of 100 promises 10; delivering 6 takes 6 off the shelf and leaves 4 promised.
--   2. Refused: scheduling a 5th unit when 4 are left, and completing the same delivery twice.
--   3. A return is refused above what was delivered and not yet returned, at zero, for an undelivered order,
--      or before it is approved; receiving it puts back exactly the returned units, once.
--   4. Voiding a delivery is for admins, and puts its stock and its promise back.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_p uuid; v_inv uuid; v_order uuid; v_line uuid; v_del uuid; v_del2 uuid; v_ret uuid;
  v_order2 uuid; v_line2 uuid; v_invoice uuid;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Delivery Limits ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Delivery Limits ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke delivery limits setup')), v_admin, 'smk-drl-p-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-drl-a-' || v_tag);
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
  VALUES (v_p, 'Main Warehouse', 100, 0, 'Gal') RETURNING id INTO v_inv;

  -- 1: order 10 (and a second order of 3, delivered at the end), deliver 6.
  v_order := (create_direct_order(v_customer, v_today, '[SMOKE] delivery limits', NULL, jsonb_build_array(jsonb_build_object('product_id', v_p,
    'product_name', '[SMOKE] Delivery Limits ' || v_tag, 'quantity', 10, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'gal')), v_admin, 'smk-drl-o1-' || v_tag, NULL)->>'order_id')::uuid;
  SELECT id INTO STRICT v_line FROM order_items WHERE order_id = v_order;
  SELECT format('%s on hand, %s promised', trim_scale(quantity_available), trim_scale(quantity_prebooked)) INTO v_got FROM inventory WHERE id = v_inv;
  IF v_got IS DISTINCT FROM '100 on hand, 10 promised' THEN RAISE EXCEPTION 'SMOKE_FAIL: after ordering 10 of 100: %', v_got; END IF;
  v_order2 := (create_direct_order(v_customer, v_today, '[SMOKE] delivery limits 2', NULL, jsonb_build_array(jsonb_build_object('product_id', v_p,
    'product_name', '[SMOKE] Delivery Limits ' || v_tag, 'quantity', 3, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'gal')), v_admin, 'smk-drl-o2-' || v_tag, NULL)->>'order_id')::uuid;
  SELECT id INTO STRICT v_line2 FROM order_items WHERE order_id = v_order2;
  v_res := create_delivery_with_items(v_order, v_customer, v_today, jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'product_id', v_p,
    'quantity', 6, 'unit_size', 'gal')), NULL, NULL, NULL, NULL, 'smk-drl-d1-' || v_tag);
  v_del := COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'id')::uuid);
  PERFORM confirm_delivery(v_del, v_admin, 'smk-drl-c1-' || v_tag);
  PERFORM complete_delivery(v_del, 'No proof — recorded by office', v_admin, NULL, NULL, NULL, 'smk-drl-f1-' || v_tag, NULL, 'no_proof', 'Rollback smoke, no signature');
  SELECT format('%s on hand, %s promised, %s delivered, %s left, %s', trim_scale(i.quantity_available), trim_scale(i.quantity_prebooked), trim_scale(l.quantity_delivered), trim_scale(l.quantity_remaining), o.status)
    INTO v_got FROM inventory i, order_items l, orders o WHERE i.id = v_inv AND l.id = v_line AND o.id = v_order;
  IF v_got IS DISTINCT FROM '94 on hand, 7 promised, 6 delivered, 4 left, partially_fulfilled' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after delivering 6 of 10, with 3 more on another order: %', v_got;
  END IF;

  -- Its invoice is posted, then a return of 2 is requested and not approved yet.
  SELECT id INTO STRICT v_invoice FROM invoices WHERE delivery_id = v_del;
  PERFORM post_invoice(v_invoice, _invoice_post_version(v_invoice), 'smk-drl-pi-' || v_tag);
  v_ret := (create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'overstock'),
    jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'quantity', 2, 'condition', 'unopened', 'restock', true)), 'smk-drl-r1-' || v_tag)->>'return_id')::uuid;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;

  -- 2 and 3: refusals.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('schedule 5 with 4 left',          v_admin, 'ITEM_OVER_REMAINING_INCL_ACTIVE%only 4 available%'),
      ('complete it again',               v_admin, 'Delivery must be in_progress to complete (current status: completed)%'),
      ('return 5 of 4 returnable',        v_admin, 'RETURN_QUANTITY_EXCEEDS_DELIVERED%'),
      ('return zero',                     v_admin, 'RETURN_QUANTITY_MUST_BE_POSITIVE%'),
      ('return an undelivered one',       v_admin, 'RETURN_SOURCE_NOT_DELIVERED%'),
      ('return on another order''s line', v_admin, 'RETURN_ORDER_ITEM_MISMATCH%'),
      ('receive before approval',         v_admin, 'RETURN_NOT_APPROVED%'),
      ('approve as a field worker',       v_worker, 'INSUFFICIENT_ROLE%'),
      ('void as a sales rep',             v_rep, 'Admin access required to void%')
    ) AS c(label, actor, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      CASE v_case.label
        WHEN 'schedule 5 with 4 left' THEN
          PERFORM create_delivery_with_items(v_order, v_customer, v_today, jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'product_id', v_p, 'quantity', 5, 'unit_size', 'gal')), NULL, NULL, NULL, NULL, 'smk-drl-x1-' || v_tag);
        WHEN 'complete it again' THEN
          PERFORM complete_delivery(v_del, 'No proof — recorded by office', v_admin, NULL, NULL, NULL, 'smk-drl-x2-' || v_tag, NULL, 'no_proof', 'Rollback smoke');
        WHEN 'return 5 of 4 returnable' THEN
          PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'overstock'), jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'quantity', 5, 'condition', 'unopened')), 'smk-drl-x3-' || v_tag);
        WHEN 'return zero' THEN
          PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'overstock'), jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'quantity', 0, 'condition', 'unopened')), 'smk-drl-x4-' || v_tag);
        WHEN 'return an undelivered one' THEN
          PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order2, 'reason', 'overstock'), jsonb_build_array(jsonb_build_object('order_item_id', v_line2, 'quantity', 1, 'condition', 'unopened')), 'smk-drl-x5-' || v_tag);
        WHEN 'return on another order''s line' THEN
          PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order2, 'reason', 'overstock'), jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'quantity', 1, 'condition', 'unopened')), 'smk-drl-x6-' || v_tag);
        WHEN 'receive before approval' THEN
          PERFORM receive_return(v_ret, v_admin, 'smk-drl-x7-' || v_tag);
        WHEN 'approve as a field worker' THEN
          PERFORM approve_return(v_ret, v_worker, 'smk-drl-x8-' || v_tag);
        WHEN 'void as a sales rep' THEN
          PERFORM void_delivery(v_del, 'smoke', v_rep, 'smk-drl-x9-' || v_tag);
      END CASE;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (%) expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 3: the 2 come back, once.
  PERFORM approve_return(v_ret, v_admin, 'smk-drl-ap-' || v_tag);
  PERFORM receive_return(v_ret, v_admin, 'smk-drl-rc-' || v_tag);
  v_err := NULL;
  BEGIN PERFORM receive_return(v_ret, v_admin, 'smk-drl-rc2-' || v_tag); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  SELECT format('%s on hand, %s promised', trim_scale(quantity_available), trim_scale(quantity_prebooked)) INTO v_got FROM inventory WHERE id = v_inv;
  IF v_got IS DISTINCT FROM '96 on hand, 7 promised' OR v_err IS NULL OR v_err NOT LIKE 'RETURN_NOT_APPROVED%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after 2 of 6 came back: %; receiving them again: %', v_got, COALESCE(v_err, 'was allowed');
  END IF;

  -- 4: not that delivery, some of it came back; but the other order's 3 go out and are voided.
  v_err := NULL;
  BEGIN PERFORM void_delivery(v_del, 'smoke', v_admin, 'smk-drl-v1-' || v_tag); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'DELIVERY_HAS_RECEIVED_RETURN%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a delivery with units already returned was voided: %', COALESCE(v_err, 'it was allowed');
  END IF;
  v_res := create_delivery_with_items(v_order2, v_customer, v_today, jsonb_build_array(jsonb_build_object('order_item_id', v_line2, 'product_id', v_p,
    'quantity', 3, 'unit_size', 'gal')), NULL, NULL, NULL, NULL, 'smk-drl-d2-' || v_tag);
  v_del2 := COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'id')::uuid);
  PERFORM confirm_delivery(v_del2, v_admin, 'smk-drl-c2-' || v_tag);
  PERFORM complete_delivery(v_del2, 'No proof — recorded by office', v_admin, NULL, NULL, NULL, 'smk-drl-f2-' || v_tag, NULL, 'no_proof', 'Rollback smoke, no signature');
  SELECT format('%s on hand, %s promised', trim_scale(quantity_available), trim_scale(quantity_prebooked)) INTO v_got FROM inventory WHERE id = v_inv;
  IF v_got IS DISTINCT FROM '93 on hand, 4 promised' THEN RAISE EXCEPTION 'SMOKE_FAIL: after delivering the other 3: %', v_got; END IF;
  PERFORM delete_invoices(ARRAY(SELECT id FROM invoices WHERE delivery_id = v_del2 AND status = 'draft'), v_admin, 'smk-drl-di-' || v_tag);
  PERFORM void_delivery(v_del2, 'smoke', v_admin, 'smk-drl-v2-' || v_tag);
  SELECT format('%s on hand, %s promised, %s delivered, %s left, %s', trim_scale(i.quantity_available), trim_scale(i.quantity_prebooked),
      trim_scale(l.quantity_delivered), trim_scale(l.quantity_remaining), d.status) INTO v_got
    FROM inventory i, order_items l, deliveries d WHERE i.id = v_inv AND l.id = v_line2 AND d.id = v_del2;
  IF v_got IS DISTINCT FROM '96 on hand, 7 promised, 0 delivered, 3 left, voided' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after voiding the delivery of 3: %', v_got;
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
