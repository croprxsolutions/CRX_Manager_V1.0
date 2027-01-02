-- A quick delivery writes one order, delivery and draft invoice at the customer's own price, and promises exactly what was
-- entered. Everything rolls back.
--   1. 2.5 and 3.33 gallons for a tier 2 customer: both billed at the tier 2 price to the cent, order and draft invoice
--      agree, 5.83 are promised and none leave the shelf, and the rep's pending commission is their share of the profit.
--      The same request sent twice is one delivery. A tier 3 customer pays tier 3; "no invoice" writes none.
--   2. More than is on the shelf still goes through, but says so, marks the promise for review and tells the admins, also for
--      a product with no stock row; so does going to or over a credit limit. Just inside both says nothing.
--   3. Refused: a driver or field worker, someone else's name, an unknown or inactive customer, an inactive product, no
--      products, zero, a minus amount, not a number, a commission split that is not 100%, a used key with another amount.
--      Office staff may.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_tier3 uuid; v_inactive uuid; v_limit uuid;
  v_p uuid; v_bare uuid; v_off uuid; v_inv uuid; v_id uuid; v_products uuid[] := '{}'; v_i integer;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_res2 jsonb; v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name, assigned_tier, default_commission_split) VALUES ('[SMOKE] Quick Limits ' || v_tag, 2,
    jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient_user_id', v_rep, 'percentage', 100)))) RETURNING id INTO v_customer;
  INSERT INTO customers (farm_name, assigned_tier) VALUES ('[SMOKE] Quick Limits Tier 3 ' || v_tag, 3) RETURNING id INTO v_tier3;
  INSERT INTO customers (farm_name, is_active) VALUES ('[SMOKE] Quick Limits Inactive ' || v_tag, false) RETURNING id INTO v_inactive;
  INSERT INTO customers (farm_name, credit_limit_cents) VALUES ('[SMOKE] Quick Limits Credit ' || v_tag, 10280) RETURNING id INTO v_limit;

  -- Three products at $6.17 cost: with 100 on hand, with no stock row, and one since switched off.
  FOR v_i IN 1..3 LOOP
    INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
    VALUES ('[SMOKE] Quick Limits ' || v_i || ' ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_id;
    v_products := v_products || v_id;
  END LOOP;
  v_res := preview_product_pricing_changes('product_page', NULL, (SELECT jsonb_agg(jsonb_build_object(
      'product_id', id, 'row_version', pricing_version, 'pricing_mode', 'margin_driven',
      'new_cost', '6.17', 'tier1_margin_percent', '40', 'tier2_margin_percent', '50', 'tier3_margin_percent', '60',
      'change_reason', 'Rollback smoke quick limits setup')) FROM products WHERE id = ANY (v_products)), v_admin, 'smk-qdl-p-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-qdl-a-' || v_tag);
  v_p := v_products[1]; v_bare := v_products[2]; v_off := v_products[3];
  PERFORM set_product_active(ARRAY[v_off], false, preview_product_active_change(ARRAY[v_off], false)->>'review_token', 'smk-qdl-off-' || v_tag);
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
  VALUES (v_p, 'Main Warehouse', 100, 0, 'Gal') RETURNING id INTO v_inv;

  -- 1: two lines of the same product, sent twice.
  FOR v_i IN 1..2 LOOP
    v_res2 := v_res;
    v_res := create_quick_delivery(v_customer, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 2.5), jsonb_build_object('product_id', v_p, 'quantity', 3.33)),
      v_worker, v_today, 'smoke gate', v_admin, 'smk-qdl-1-' || v_tag);
  END LOOP;
  SELECT format('orders %s; order %s $%s cost $%s profit $%s: %s; delivery %s quick %s: %s; invoice %s %s cents, lines %s; %s on hand, %s promised, logged %s; commission %s %s; short %s, over credit %s',
      (SELECT count(*) FROM orders WHERE customer_id = v_customer), o.status, trim_scale(o.total_price), trim_scale(o.total_cost), trim_scale(o.total_profit),
      (SELECT string_agg(format('%s at %s', trim_scale(total_units_needed), trim_scale(price_per_unit)), ', ' ORDER BY sort_order) FROM order_items WHERE order_id = o.id),
      d.status, d.is_quick_delivery, (SELECT string_agg(trim_scale(di.quantity)::text, ', ' ORDER BY di.quantity) FROM delivery_items di WHERE di.delivery_id = d.id),
      n.status, n.total_amount_cents, (SELECT string_agg(extended_cents::text, ', ' ORDER BY sort_order) FROM invoice_items WHERE invoice_id = n.id),
      trim_scale(i.quantity_available), trim_scale(i.quantity_prebooked),
      (SELECT string_agg(format('%s %s', transaction_type, trim_scale(quantity)), ', ' ORDER BY quantity) FROM inventory_transactions WHERE product_id = v_p),
      c.status, trim_scale(c.commission_amount), v_res->>'stock_warning', v_res->>'credit_warning')
    INTO v_got FROM orders o, deliveries d, invoices n, inventory i, commissions c
   WHERE o.id = (v_res->>'order_id')::uuid AND d.id = (v_res->>'delivery_id')::uuid AND d.order_id = o.id AND n.id = (v_res->>'invoice_id')::uuid
     AND n.delivery_id = d.id AND n.order_id = o.id AND i.id = v_inv AND c.order_id = o.id;
  IF v_got IS DISTINCT FROM 'orders 1; order confirmed $71.94 cost $35.98 profit $35.96: 2.5 at 12.34, 3.33 at 12.34; delivery scheduled quick t: 2.5, 3.33; '
       || 'invoice draft 7194 cents, lines 3085, 4109; 100 on hand, 5.83 promised, logged prebooked 2.5, prebooked 3.33; commission pending 35.96; short false, over credit false'
     OR v_res IS DISTINCT FROM v_res2 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a quick delivery of 2.5 and 3.33 for a tier 2 customer, sent twice: %', v_got;
  END IF;

  v_res := create_quick_delivery(v_tier3, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 2)), NULL, v_today, NULL, v_admin, 'smk-qdl-2-' || v_tag, true);
  SELECT format('$%s, invoice %s, invoices %s', trim_scale(o.total_price), COALESCE(v_res->>'invoice_number', 'none'), (SELECT count(*) FROM invoices WHERE order_id = o.id))
    INTO v_got FROM orders o WHERE o.id = (v_res->>'order_id')::uuid;
  IF v_got IS DISTINCT FROM '$30.86, invoice none, invoices 0' THEN RAISE EXCEPTION 'SMOKE_FAIL: 2 for a tier 3 customer, no invoice: %', v_got; END IF;

  -- 2: warnings. $92.52 then $10.28 against a $102.80 limit; then all that is free on the shelf, one more, and one with no stock row.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('inside the credit limit',     v_limit, v_p,    9::numeric, 'short false, over credit false, flagged f, admins told 0'),
      ('exactly at the credit limit', v_limit, v_p,    1,          'short false, over credit true, flagged f, admins told 1'),
      ('all that is free',            v_tier3, v_p,    82.17,      'short false, over credit false, flagged f, admins told 0'),
      ('one more than is free',       v_tier3, v_p,    1,          'short true, over credit false, flagged t, admins told 1'),
      ('no stock row',                v_tier3, v_bare, 1,          'short true, over credit false, flagged t, admins told 1')
    ) AS c(label, customer, product, qty, expected)
  LOOP
    v_res := create_quick_delivery(v_case.customer, jsonb_build_array(jsonb_build_object('product_id', v_case.product, 'quantity', v_case.qty)), NULL, v_today, NULL,
      v_admin, 'smk-qdl-w-' || md5(v_case.label || v_tag));
    SELECT format('short %s, over credit %s, flagged %s, admins told %s', v_res->>'stock_warning', v_res->>'credit_warning', t.requires_review,
        (SELECT count(*) FROM notifications WHERE user_id = v_admin AND ((notification_type = 'stock_warning' AND related_entity_id = (v_res->>'delivery_id')::uuid)
           OR (v_case.customer = v_limit AND notification_type = 'credit_warning' AND related_entity_id = v_limit))))
      INTO v_got FROM inventory_transactions t WHERE t.delivery_id = (v_res->>'delivery_id')::uuid AND t.transaction_type = 'prebooked';
    IF v_got IS DISTINCT FROM v_case.expected THEN RAISE EXCEPTION 'SMOKE_FAIL: a quick delivery (%): expected %, got %', v_case.label, v_case.expected, v_got; END IF;
  END LOOP;
  SELECT string_agg(format('%s on hand, %s promised', trim_scale(quantity_available), trim_scale(quantity_prebooked)), '; ' ORDER BY quantity_available DESC)
    INTO v_got FROM inventory WHERE product_id IN (v_p, v_bare);
  IF v_got IS DISTINCT FROM '100 on hand, 101 promised; 0 on hand, 1 promised' THEN RAISE EXCEPTION 'SMOKE_FAIL: after promising more than is on the shelf: %', v_got; END IF;

  -- 3: refusals.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('a driver or field worker',   v_worker, v_worker, v_tier3,           v_p,   '1'::text, 'new'::text, 'INSUFFICIENT_ROLE%'),
      ('sent under another name',    v_admin,  v_rep,    v_tier3,           v_p,   '1',       'new',       'ACTOR_MISMATCH%'),
      ('an unknown customer',        v_admin,  v_admin,  gen_random_uuid(), v_p,   '1',       'new',       'Customer not found%'),
      ('an inactive customer',       v_admin,  v_admin,  v_inactive,        v_p,   '1',       'new',       'Customer is inactive%'),
      ('an inactive product',        v_admin,  v_admin,  v_tier3,           v_off, '1',       'new',       'Product not found or inactive%'),
      ('no products',                v_admin,  v_admin,  v_tier3,           NULL,  NULL,      'new',       'At least one item is required%'),
      ('zero',                       v_admin,  v_admin,  v_tier3,           v_p,   '0',       'new',       '%chk_di_quantity%'),
      ('minus one',                  v_admin,  v_admin,  v_tier3,           v_p,   '-1',      'new',       'DELIVERY_EXCEEDS_ORDER%'),
      ('not a number',               v_admin,  v_admin,  v_tier3,           v_p,   'NaN',     'new',       'cannot convert NaN%'),
      ('a split that is not 100%',   v_admin,  v_admin,  v_customer,        v_p,   '1',       'new',       'Customer commission splits must sum to 100%'),
      ('a used key, another amount', v_admin,  v_admin,  v_tier3,           v_p,   '3',       'smk-qdl-2-' || v_tag, 'IDEMPOTENCY_INTENT_MISMATCH%')
    ) AS c(label, actor, sent_as, customer, product, qty, request_key, expected)
  LOOP
    v_err := NULL;
    BEGIN
      IF v_case.label = 'a split that is not 100%' THEN
        UPDATE customers SET default_commission_split = jsonb_set(default_commission_split, '{splits,0,percentage}', '90') WHERE id = v_customer;
      END IF;
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
      PERFORM create_quick_delivery(v_case.customer, CASE WHEN v_case.product IS NULL THEN '[]' ELSE jsonb_build_array(jsonb_build_object('product_id', v_case.product, 'quantity', v_case.qty)) END,
        NULL, v_today, NULL, v_case.sent_as, CASE v_case.request_key WHEN 'new' THEN 'smk-qdl-x-' || md5(v_case.label || v_tag) ELSE v_case.request_key END, true);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a quick delivery was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  UPDATE profiles SET role = 'office' WHERE id = v_worker;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  v_res := create_quick_delivery(v_tier3, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 1)), NULL, v_today, NULL, v_worker, 'smk-qdl-o-' || v_tag);
  IF NOT EXISTS (SELECT 1 FROM deliveries WHERE id = (v_res->>'delivery_id')::uuid AND created_by = v_worker) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: office staff could not make a quick delivery: %', v_res;
  END IF;

  -- The database lets signed-in users run it, and nobody signed out.
  IF has_function_privilege('anon', 'public.create_quick_delivery'::regproc, 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.create_quick_delivery'::regproc, 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: create_quick_delivery is open to signed-out callers, or closed to signed-in users';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
