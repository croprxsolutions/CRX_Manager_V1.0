-- Fix delivery undoes a completed delivery and everything billed on it in one step, so it can be entered again. Everything rolls back.
--   1. 6 of 10 went out on a posted $60 invoice that $20 of prepay and a $10 credit were used on. After the fix the delivery
--      and invoice are voided, the 6 are back on the shelf and promised again, the prepay and the credit are whole again,
--      the rep still has one pending commission, and 6 can be delivered again. The same request sent twice is one fix.
--   2. Refused: a sales rep, no reason, no request key, a plan that changed since it was shown, a delivery not completed or
--      already fixed, an open return, a payment or write-off on the invoice, an order billed on one invoice, a split
--      invoice, a payment on the order's draft, a closed month, a delivery billed outside CRX, and a commission
--      canceled earlier.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_customer uuid; v_p uuid; v_inv uuid; v_order uuid; v_line uuid; v_del uuid; v_open uuid;
  v_invoice uuid; v_memo uuid; v_prepay uuid; v_id uuid; v_i integer;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_res2 jsonb; v_token text; v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name, prepay_balance_cents, default_commission_split) VALUES ('[SMOKE] Fix Limits ' || v_tag, 0,
    jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient_user_id', v_rep, 'percentage', 100)))) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Fix Limits ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke fix limits setup')), v_admin, 'smk-fdl-p-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-fdl-a-' || v_tag);
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
  VALUES (v_p, 'Main Warehouse', 100, 0, 'Gal') RETURNING id INTO v_inv;
  v_order := (create_direct_order(v_customer, v_today, '[SMOKE] fix limits', NULL, jsonb_build_array(jsonb_build_object('product_id', v_p,
    'product_name', '[SMOKE] Fix Limits ' || v_tag, 'quantity', 10, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'gal')), v_admin, 'smk-fdl-o-' || v_tag, NULL)->>'order_id')::uuid;
  SELECT id INTO STRICT v_line FROM order_items WHERE order_id = v_order;

  -- 6 go out and are invoiced for $60; $20 of a $50 prepay and all of a $10 credit are used on it. 1 more is only scheduled.
  FOR v_i IN 1..2 LOOP
    v_res := create_delivery_with_items(v_order, v_customer, v_today, jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'product_id', v_p,
      'quantity', CASE v_i WHEN 1 THEN 6 ELSE 1 END, 'unit_size', 'gal')), NULL, NULL, NULL, NULL, 'smk-fdl-d' || v_i || '-' || v_tag);
    v_id := COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'id')::uuid);
    IF v_i = 1 THEN v_del := v_id; ELSE v_open := v_id; END IF;
  END LOOP;
  PERFORM confirm_delivery(v_del, v_admin, 'smk-fdl-s-' || v_tag);
  PERFORM complete_delivery(v_del, 'No proof — recorded by office', v_admin, NULL, NULL, NULL, 'smk-fdl-f-' || v_tag, NULL, 'no_proof', 'Rollback smoke, no signature');
  SELECT id INTO STRICT v_invoice FROM invoices WHERE delivery_id = v_del;
  PERFORM post_invoice(v_invoice, _invoice_post_version(v_invoice), 'smk-fdl-pi-' || v_tag);
  PERFORM create_prepay_check_splits(v_customer, 'SMK-FX-' || v_tag, jsonb_build_array(jsonb_build_object('label', 'Chemicals', 'amount_cents', 5000)), v_admin, 'smk-fdl-pp-' || v_tag, 5000);
  SELECT id INTO STRICT v_prepay FROM prepay_credits WHERE customer_id = v_customer;
  PERFORM apply_prepay_to_invoice(v_prepay, v_invoice, 2000, v_admin, 'smk-fdl-ap-' || v_tag);
  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, salesman_id)
  VALUES ('[SMOKE] FXC-' || v_tag, v_customer, 'credit_memo', 'draft', v_today, v_today + 30, -1000, v_admin, v_admin) RETURNING id INTO v_memo;
  UPDATE invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE id = v_memo;
  PERFORM apply_credit_memo_to_invoice(v_memo, v_invoice, 1000, v_admin, 'smk-fdl-ac-' || v_tag);
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  SELECT format('%s on hand, %s promised, delivery %s, order %s with %s left, invoice %s, prepay %s, credit %s, commissions %s', trim_scale(i.quantity_available),
      trim_scale(i.quantity_prebooked), d.status, o.status, trim_scale(l.quantity_remaining), n.status, c.prepay_balance_cents, m.balance_cents,
      (SELECT string_agg(status || ' ' || trim_scale(commission_amount), ', ' ORDER BY status) FROM commissions WHERE order_id = v_order))
    INTO v_got FROM inventory i, deliveries d, orders o, order_items l, invoices n, customers c, invoices m
   WHERE i.id = v_inv AND d.id = v_del AND o.id = v_order AND l.id = v_line AND n.id = v_invoice AND c.id = v_customer AND m.id = v_memo;
  IF v_got IS DISTINCT FROM '94 on hand, 4 promised, delivery completed, order partially_fulfilled with 4 left, invoice posted, prepay 3000, credit 0, commissions pending 40' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: before the fix: %', v_got;
  END IF;

  -- 2: refusals, each on this same delivery with one thing changed first.
  v_token := preview_fix_delivery(v_del)->>'plan_token';
  FOR v_case IN
    SELECT * FROM (VALUES
      ('a sales rep',                 'Admin access required to fix a delivery%'),
      ('no reason',                   'Reason is required to fix a delivery%'),
      ('no request key',              'IDEMPOTENCY_KEY_REQUIRED: fix_delivery%'),
      ('the plan changed since',      'FIX_DELIVERY_PREVIEW_STALE%'),
      ('not completed',               'FIX_DELIVERY_REFUSED: Only a completed delivery%'),
      ('an open return',              'FIX_DELIVERY_REFUSED: A return is open or done%'),
      ('a payment on its invoice',    'FIX_DELIVERY_REFUSED: A payment is applied%'),
      ('a write-off on its invoice',  'FIX_DELIVERY_REFUSED: A write-off is recorded%'),
      ('billed on one order invoice', 'FIX_DELIVERY_REFUSED: This order is billed on one invoice%'),
      ('money on the order''s draft', 'FIX_DELIVERY_REFUSED: A draft or unposted invoice%'),
      ('a split invoice',             'FIX_DELIVERY_REFUSED: This delivery or its order has a split invoice%'),
      ('the month is closed',         'FIX_DELIVERY_REFUSED: This delivery was completed in a closed month%'),
      ('billed outside CRX',          'FIX_DELIVERY_REFUSED: This delivery was billed outside CRX%'),
      ('commission canceled before',  'FIX_DELIVERY_REFUSED: This order''s commission was cancelled%')
    ) AS c(label, expected)
  LOOP
    v_err := NULL;
    BEGIN
      CASE v_case.label
        WHEN 'the plan changed since' THEN PERFORM apply_prepay_to_invoice(v_prepay, v_invoice, 100, v_admin, 'smk-fdl-x1-' || v_tag);
        WHEN 'an open return' THEN PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'overstock'),
          jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'quantity', 1, 'condition', 'unopened')), 'smk-fdl-x2-' || v_tag);
        WHEN 'a payment on its invoice' THEN PERFORM allocate_payment(v_customer, 100, 'check', 'SMK-FXP-' || v_tag, NULL, v_today, NULL,
          jsonb_build_array(jsonb_build_object('invoice_id', v_invoice, 'amount_cents', 100)), v_admin, 'smk-fdl-x3-' || v_tag);
        WHEN 'a write-off on its invoice' THEN PERFORM apply_write_off(v_invoice, 100, 'smoke', v_admin, 'smk-fdl-x4-' || v_tag);
        WHEN 'billed on one order invoice', 'money on the order''s draft', 'a split invoice' THEN
          PERFORM void_invoice(v_invoice, 'smoke', 'smk-fdl-x5-' || v_tag);
          INSERT INTO invoices (invoice_number, customer_id, order_id, invoice_type, status, invoice_date, due_date, total_amount_cents, paid_amount_cents, invoice_group_id, created_by)
          VALUES ('[SMOKE] FXO-' || v_tag, v_customer, v_order, 'chemical_sale', 'draft', v_today, v_today + 30, 1000,
            CASE v_case.label WHEN 'money on the order''s draft' THEN 100 ELSE 0 END, CASE v_case.label WHEN 'a split invoice' THEN gen_random_uuid() END, v_admin) RETURNING id INTO v_id;
          IF v_case.label = 'billed on one order invoice' THEN UPDATE invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE id = v_id; END IF;
        WHEN 'the month is closed' THEN INSERT INTO accounting_periods (period_start, period_end, status)
          VALUES (date_trunc('month', v_today)::date, (date_trunc('month', v_today) + interval '1 month - 1 day')::date, 'closed')
          ON CONFLICT (period_start, period_end) DO UPDATE SET status = 'closed';
        WHEN 'billed outside CRX' THEN
          PERFORM void_invoice(v_invoice, 'smoke', 'smk-fdl-x5-' || v_tag);
          INSERT INTO delivery_external_billings (delivery_id, reason) VALUES (v_del, 'smoke');
        WHEN 'commission canceled before' THEN UPDATE commissions SET status = 'cancelled' WHERE order_id = v_order;
        ELSE NULL;
      END CASE;
      v_id := CASE v_case.label WHEN 'not completed' THEN v_open ELSE v_del END;
      v_res := preview_fix_delivery(v_id);
      IF v_case.label = 'a sales rep' THEN PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true); END IF;
      PERFORM fix_delivery(v_id, CASE v_case.label WHEN 'no reason' THEN E' \t' ELSE 'smoke' END,
        CASE v_case.label WHEN 'the plan changed since' THEN v_token ELSE v_res->>'plan_token' END,
        CASE v_case.label WHEN 'no request key' THEN NULL ELSE 'smk-fdl-x-' || md5(v_case.label || v_tag) END);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a fix was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;

  -- 1: the fix, sent twice.
  v_res := fix_delivery(v_del, 'smoke wrong amount', v_token, 'smk-fdl-1-' || v_tag);
  v_res2 := fix_delivery(v_del, 'smoke wrong amount', v_token, 'smk-fdl-1-' || v_tag);
  SELECT format('%s on hand, %s promised, delivery %s, order %s with %s left, invoice %s, prepay %s, credit %s, commissions %s', trim_scale(i.quantity_available),
      trim_scale(i.quantity_prebooked), d.status, o.status, trim_scale(l.quantity_remaining), n.status, c.prepay_balance_cents, m.balance_cents,
      (SELECT string_agg(status || ' ' || trim_scale(commission_amount), ', ' ORDER BY status) FROM commissions WHERE order_id = v_order))
    INTO v_got FROM inventory i, deliveries d, orders o, order_items l, invoices n, customers c, invoices m
   WHERE i.id = v_inv AND d.id = v_del AND o.id = v_order AND l.id = v_line AND n.id = v_invoice AND c.id = v_customer AND m.id = v_memo;
  IF v_got IS DISTINCT FROM '100 on hand, 10 promised, delivery voided, order confirmed with 10 left, invoice voided, prepay 5000, credit -1000, commissions cancelled 40, pending 40' OR v_res IS DISTINCT FROM v_res2 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after the fix, sent twice: %', v_got;
  END IF;
  v_err := NULL;
  BEGIN PERFORM fix_delivery(v_del, 'smoke again', preview_fix_delivery(v_del)->>'plan_token', 'smk-fdl-2-' || v_tag); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'FIX_DELIVERY_REFUSED: Only a completed delivery%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a delivery already fixed was fixed again: %', COALESCE(v_err, 'it was allowed');
  END IF;

  -- The right amount, 5, goes out in its place and is billed.
  v_res := create_delivery_with_items(v_order, v_customer, v_today, jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'product_id', v_p,
    'quantity', 5, 'unit_size', 'gal')), NULL, NULL, NULL, NULL, 'smk-fdl-d3-' || v_tag);
  v_id := COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'id')::uuid);
  PERFORM confirm_delivery(v_id, v_admin, 'smk-fdl-s3-' || v_tag);
  PERFORM complete_delivery(v_id, 'No proof — recorded by office', v_admin, NULL, NULL, NULL, 'smk-fdl-f3-' || v_tag, NULL, 'no_proof', 'Rollback smoke, no signature');
  SELECT format('%s on hand, %s promised, invoices %s', trim_scale(i.quantity_available), trim_scale(i.quantity_prebooked),
      (SELECT string_agg(status || ' ' || total_amount_cents, ', ' ORDER BY status) FROM invoices WHERE order_id = v_order))
    INTO v_got FROM inventory i WHERE i.id = v_inv;
  IF v_got IS DISTINCT FROM '95 on hand, 5 promised, invoices draft 5000, voided 0' THEN RAISE EXCEPTION 'SMOKE_FAIL: after delivering 5 in its place: %', v_got; END IF;

  -- The database lets signed-in users run it, and nobody signed out.
  IF has_function_privilege('anon', 'public.fix_delivery'::regproc, 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.fix_delivery'::regproc, 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: fix_delivery is open to signed-out callers, or closed to signed-in users';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
