-- Canceling a delivery that has not gone out gives back its room on the order, and its stock promise only when the order
-- goes with it, exactly once. Everything rolls back.
--   1. Canceling 6 of 10 scheduled: nothing left the shelf, so on hand stays 100 and all 10 stay promised to the order,
--      which can be scheduled in full again. The same request twice is one cancel; a second request is refused.
--   2. With 4 of 10 already delivered, canceling the other 6 keeps the 4 delivered and their invoice. Canceling a delivery
--      made for the short part of another puts that short part back on the waiting list.
--   3. Canceling a quick delivery cancels its order: the promise is released once and its commission goes to $0.
--   4. Refused: a completed, canceled or deleted delivery, one with an open return, no request key, a driver or field
--      worker, a sales rep on another rep's order, and a request sent under someone else's name.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_p uuid; v_inv uuid;
  v_order uuid; v_line uuid; v_order2 uuid; v_line2 uuid; v_done uuid; v_done_invoice uuid; v_follow uuid; v_own uuid; v_late uuid;
  v_quick uuid; v_quick_order uuid; v_gone uuid; v_ids uuid[] := '{}'; v_i integer;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_res2 jsonb; v_err text; v_case record; v_got text; v_before text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name, assigned_sales_rep, default_commission_split) VALUES ('[SMOKE] Cancel Limits ' || v_tag, v_rep,
    jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient_user_id', v_rep, 'percentage', 100)))) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Cancel Limits ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke cancel limits setup')), v_admin, 'smk-cdl-p-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-cdl-a-' || v_tag);
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
  VALUES (v_p, 'Main Warehouse', 100, 0, 'Gal') RETURNING id INTO v_inv;

  -- An order of 10 for the rep, and one of 3 for the admin.
  FOR v_i IN 1..2 LOOP
    v_res := create_direct_order(v_customer, v_today, '[SMOKE] cancel limits ' || v_i, NULL, jsonb_build_array(jsonb_build_object('product_id', v_p,
      'product_name', '[SMOKE] Cancel Limits ' || v_tag, 'quantity', CASE v_i WHEN 1 THEN 10 ELSE 3 END, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'gal')),
      v_admin, 'smk-cdl-o' || v_i || '-' || v_tag, NULL, NULL, CASE v_i WHEN 1 THEN v_rep END);
    IF v_i = 1 THEN v_order := (v_res->>'order_id')::uuid; ELSE v_order2 := (v_res->>'order_id')::uuid; END IF;
  END LOOP;
  SELECT id INTO STRICT v_line FROM order_items WHERE order_id = v_order;
  SELECT id INTO STRICT v_line2 FROM order_items WHERE order_id = v_order2;
  UPDATE orders SET salesman_id = v_admin WHERE id = v_order2; -- a database may have only one sales rep; anyone else's name will do

  -- 1: the rep cancels 6 of 10, not started. The request is sent twice with one key, then again with a new one.
  v_res := create_delivery_with_items(v_order, v_customer, v_today, jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'product_id', v_p,
    'quantity', 6, 'unit_size', 'gal')), NULL, NULL, NULL, NULL, 'smk-cdl-d1-' || v_tag);
  v_own := COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'id')::uuid);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  v_res := cancel_delivery(v_own, 'smoke: customer called', v_rep, 'smk-cdl-c1-' || v_tag);
  v_res2 := cancel_delivery(v_own, 'smoke: customer called', v_rep, 'smk-cdl-c1-' || v_tag);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SELECT format('%s on hand, %s promised, %s delivered, %s left, order %s, delivery %s by the rep: %s, %s logged', trim_scale(i.quantity_available),
      trim_scale(i.quantity_prebooked), trim_scale(l.quantity_delivered), trim_scale(l.quantity_remaining), o.status, d.status, d.cancel_reason,
      (SELECT count(*) FROM activity_feed WHERE event_type = 'delivery_cancelled' AND related_entity_id = v_own))
    INTO v_got FROM inventory i, order_items l, orders o, deliveries d
   WHERE i.id = v_inv AND l.id = v_line AND o.id = v_order AND d.id = v_own AND d.cancelled_by = v_rep AND d.cancelled_at IS NOT NULL;
  IF v_got IS DISTINCT FROM '100 on hand, 13 promised, 0 delivered, 10 left, order confirmed, delivery cancelled by the rep: smoke: customer called, 1 logged'
     OR v_res IS DISTINCT FROM v_res2 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after the rep canceled 6 of 10, sent twice: %; second answer %', v_got, v_res2;
  END IF;

  -- 2: all 10 can be scheduled again: 4 go out, 6 stay scheduled and started, then those 6 are canceled.
  FOR v_i IN 1..2 LOOP
    v_res := create_delivery_with_items(v_order, v_customer, v_today, jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'product_id', v_p,
      'quantity', CASE v_i WHEN 1 THEN 4 ELSE 6 END, 'unit_size', 'gal')), NULL, NULL, NULL, NULL, 'smk-cdl-d2' || v_i || '-' || v_tag);
    v_ids := v_ids || COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'id')::uuid);
    PERFORM confirm_delivery(v_ids[v_i], v_admin, 'smk-cdl-s' || v_i || '-' || v_tag);
  END LOOP;
  v_done := v_ids[1];
  PERFORM complete_delivery(v_done, 'No proof — recorded by office', v_admin, NULL, NULL, NULL, 'smk-cdl-f1-' || v_tag, NULL, 'no_proof', 'Rollback smoke, no signature');
  SELECT id INTO STRICT v_done_invoice FROM invoices WHERE delivery_id = v_done;
  PERFORM cancel_delivery(v_ids[2], 'smoke', v_admin, 'smk-cdl-c2-' || v_tag);
  SELECT format('%s on hand, %s promised, %s delivered, %s left, order %s, deliveries %s and %s, invoice %s for %s', trim_scale(i.quantity_available),
      trim_scale(i.quantity_prebooked), trim_scale(l.quantity_delivered), trim_scale(l.quantity_remaining), o.status,
      (SELECT status FROM deliveries WHERE id = v_done), (SELECT status FROM deliveries WHERE id = v_ids[2]), n.status, n.total_amount_cents)
    INTO v_got FROM inventory i, order_items l, orders o, invoices n WHERE i.id = v_inv AND l.id = v_line AND o.id = v_order AND n.id = v_done_invoice;
  IF v_got IS DISTINCT FROM '96 on hand, 9 promised, 4 delivered, 6 left, order partially_fulfilled, deliveries completed and cancelled, invoice draft for 4000' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after canceling the 6 left of 10, 4 delivered: %', v_got;
  END IF;

  -- The admin's 3: 1 goes out and 2 are short. A delivery made for the 2 is canceled: they wait again.
  v_res := create_delivery_with_items(v_order2, v_customer, v_today, jsonb_build_array(jsonb_build_object('order_item_id', v_line2, 'product_id', v_p,
    'quantity', 3, 'unit_size', 'gal')), NULL, NULL, NULL, NULL, 'smk-cdl-d3-' || v_tag);
  v_late := COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'id')::uuid);
  PERFORM confirm_delivery(v_late, v_admin, 'smk-cdl-s3-' || v_tag);
  PERFORM complete_delivery(v_late, 'No proof — recorded by office', v_admin,
    (SELECT jsonb_object_agg(id, 1) FROM delivery_items WHERE delivery_id = v_late),
    'other', 'smoke short', 'smk-cdl-f3-' || v_tag, NULL, 'no_proof', 'Rollback smoke, no signature');
  v_res := create_followup_delivery(v_late, v_today, v_admin, 'smk-cdl-fu-' || v_tag);
  v_follow := COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'followup_delivery_id')::uuid, (v_res->>'id')::uuid);
  SELECT format('%s %s', trim_scale(quantity_remaining), status) INTO v_before FROM delivery_remainders WHERE original_delivery_id = v_late;
  PERFORM cancel_delivery(v_follow, 'smoke', v_admin, 'smk-cdl-c3-' || v_tag);
  SELECT format('before %s, after %s %s, linked to the canceled one: %s', v_before, trim_scale(quantity_remaining), status, followup_delivery_id IS NOT NULL)
    INTO v_got FROM delivery_remainders WHERE original_delivery_id = v_late;
  IF v_got IS DISTINCT FROM 'before 2 scheduled, after 2 pending, linked to the canceled one: f' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the 2 short units after their own delivery was canceled: %', v_got;
  END IF;

  -- 3: a quick delivery of 5, not invoiced yet; its order is then raised to 8, which promises 3 more.
  v_res := create_quick_delivery(v_customer, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 5)), NULL, v_today, NULL, v_admin, 'smk-cdl-q-' || v_tag, true);
  v_quick := (v_res->>'delivery_id')::uuid; v_quick_order := (v_res->>'order_id')::uuid;
  PERFORM update_order_items(v_quick_order, (SELECT jsonb_agg(jsonb_build_object('id', id, 'product_id', product_id, 'price_per_unit', price_per_unit, 'total_units_needed', 8))
    FROM order_items WHERE order_id = v_quick_order), v_admin, 'smk-cdl-qe-' || v_tag, (SELECT row_version FROM orders WHERE id = v_quick_order));
  SELECT format('%s on hand, %s promised, commission %s %s', trim_scale(i.quantity_available), trim_scale(i.quantity_prebooked), c.status, c.commission_amount)
    INTO v_before FROM inventory i, commissions c WHERE i.id = v_inv AND c.order_id = v_quick_order;
  PERFORM cancel_delivery(v_quick, 'smoke', v_admin, 'smk-cdl-c4-' || v_tag);
  SELECT format('%s, then %s on hand, %s promised, commission %s %s, order %s, released %s', v_before, trim_scale(i.quantity_available), trim_scale(i.quantity_prebooked),
      c.status, trim_scale(c.commission_amount), o.status,
      (SELECT string_agg(trim_scale(quantity)::text, ',') FROM inventory_transactions WHERE delivery_id = v_quick AND transaction_type = 'released'))
    INTO v_got FROM inventory i, commissions c, orders o WHERE i.id = v_inv AND c.order_id = v_quick_order AND o.id = v_quick_order;
  IF v_got IS DISTINCT FROM '95 on hand, 16 promised, commission pending 32.00, then 95 on hand, 8 promised, commission cancelled 0, order cancelled, released 8' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a quick delivery of 5, its order raised to 8, then canceled: %', v_got;
  END IF;

  -- 4: refusals. Three more deliveries, 2 on each order and 1 since deleted, and a return of 1 of the 4 that went out.
  v_ids := '{}';
  FOR v_i IN 1..3 LOOP
    v_res := create_delivery_with_items(CASE v_i WHEN 2 THEN v_order2 ELSE v_order END, v_customer, v_today, jsonb_build_array(jsonb_build_object(
      'order_item_id', CASE v_i WHEN 2 THEN v_line2 ELSE v_line END, 'product_id', v_p, 'quantity', CASE v_i WHEN 3 THEN 1 ELSE 2 END, 'unit_size', 'gal')),
      NULL, NULL, NULL, NULL, 'smk-cdl-d4' || v_i || '-' || v_tag);
    v_ids := v_ids || COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'id')::uuid);
  END LOOP;
  UPDATE deliveries SET deleted_at = now() WHERE id = v_ids[3];
  PERFORM post_invoice(v_done_invoice, _invoice_post_version(v_done_invoice), 'smk-cdl-pi-' || v_tag);
  PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'overstock'),
    jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'quantity', 1, 'condition', 'unopened')), 'smk-cdl-r-' || v_tag);
  FOR v_case IN
    SELECT * FROM (VALUES
      ('already completed',           v_admin,  v_admin,  v_done,    'new',  'DELIVERY_COMPLETED_USE_VOID%'),
      ('already canceled',            v_admin,  v_admin,  v_own,     'new',  'Cannot cancel a cancelled delivery%'),
      ('deleted',                     v_admin,  v_admin,  v_ids[3],  'new',  'Delivery not found%'),
      ('an open return on its line',  v_admin,  v_admin,  v_ids[1],  'new',  'DELIVERY_HAS_RECEIVED_RETURN%'),
      ('no request key',              v_admin,  v_admin,  v_ids[2],  NULL,  'IDEMPOTENCY_KEY_REQUIRED%'),
      ('the key of an earlier cancel', v_admin, v_admin,  v_ids[2],  'smk-cdl-c2-' || v_tag, 'IDEMPOTENCY_INTENT_MISMATCH%'),
      ('a driver or field worker',    v_worker, v_worker, v_ids[2],  'new',  'Not authorized to cancel deliveries%'),
      ('rep, someone else''s order',  v_rep,    v_rep,    v_ids[2],  'new',  'DELIVERY_OTHER_REP%'),
      ('rep, sent as the admin',      v_rep,    v_admin,  v_ids[2],  'new',  'actor mismatch%')
    ) AS c(label, actor, sent_as, delivery, request_key, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      PERFORM cancel_delivery(v_case.delivery, 'smoke', v_case.sent_as, CASE v_case.request_key WHEN 'new' THEN 'smk-cdl-x-' || md5(v_case.label || v_tag) ELSE v_case.request_key END);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a cancel was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;

  -- The database lets signed-in users run it, and nobody signed out.
  IF has_function_privilege('anon', 'public.cancel_delivery'::regproc, 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.cancel_delivery'::regproc, 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: cancel_delivery is open to signed-out callers, or closed to signed-in users';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
