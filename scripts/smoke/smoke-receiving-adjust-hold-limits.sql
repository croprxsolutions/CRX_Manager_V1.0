-- Stock on hand changes only by what was received or adjusted, and never below zero. Everything rolls back.
--   1. A 10-unit purchase order takes 10 units in all: on hand goes 6, then 10, and an 11th is refused unless
--      an admin gives a reason. Zero, NaN, a draft purchase order and a field worker are refused.
--   2. An adjustment moves on hand by exactly its amount and logs it; it cannot go below zero, be zero or NaN,
--      or be made by a sales rep. The stock log cannot be edited or deleted.
--   3. A hold cannot promise more than is free; only an admin with a reason may; releasing it frees the stock.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_p uuid; v_vendor text; v_vendor_id uuid;
  v_po uuid; v_line uuid; v_draft_po uuid; v_draft_line uuid; v_inv uuid; v_hold uuid;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_err text; v_case record; v_got text; v_i integer; v_items jsonb;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Stock Limits ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Stock Limits ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  v_vendor := '[SMOKE] Stock Limits Vendor ' || v_tag;
  INSERT INTO vendors (name) VALUES (v_vendor) RETURNING id INTO v_vendor_id;
  v_items := jsonb_build_array(jsonb_build_object('product_id', v_p, 'product_name', '[SMOKE] Stock Limits ' || v_tag,
    'quantity_ordered', 10, 'unit_cost_cents', 600, 'unit_size', 'Gal'));
  FOR v_i IN 1..2 LOOP
    v_res := save_purchase_order(NULL, jsonb_build_object('vendor', v_vendor, 'status', 'draft'), v_items, v_admin, 'smk-rah-po' || v_i || '-' || v_tag);
    IF v_i = 1 THEN v_po := (v_res->>'po_id')::uuid; ELSE v_draft_po := (v_res->>'po_id')::uuid; END IF;
  END LOOP;
  SELECT id INTO STRICT v_line FROM purchase_order_items WHERE purchase_order_id = v_po;
  SELECT id INTO STRICT v_draft_line FROM purchase_order_items WHERE purchase_order_id = v_draft_po;
  PERFORM submit_purchase_order(v_po, v_admin, 'smk-rah-submit-' || v_tag);

  -- 1: receiving.
  PERFORM receive_po_items(jsonb_build_array(jsonb_build_object('po_item_id', v_line, 'quantity', 6)), v_admin, 'smk-rah-r1-' || v_tag);
  SELECT format('%s on hand, %s on order, %s received, %s', trim_scale(i.quantity_available), trim_scale(i.quantity_on_order), trim_scale(l.quantity_received), p.status)
    INTO v_got FROM inventory i, purchase_order_items l, purchase_orders p WHERE i.product_id = v_p AND l.id = v_line AND p.id = v_po;
  IF v_got IS DISTINCT FROM '6 on hand, 4 on order, 6 received, partially_received' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after receiving 6 of 10: %', v_got;
  END IF;
  FOR v_case IN
    SELECT * FROM (VALUES
      ('more than ordered',        v_admin,  v_line,       '5'::text, false, NULL::text, 'Cannot receive more than ordered%Ordered: 10, Already received: 6, Attempting: 5'),
      ('more, by a sales rep',     v_rep,    v_line,       '5',       true,  'extra jug', 'OVER_RECEIVE_ADMIN_REQUIRED%'),
      ('more, without a reason',   v_admin,  v_line,       '5',       true,  NULL,        'OVER_RECEIVE_REASON_REQUIRED%'),
      ('zero',                     v_admin,  v_line,       '0',       false, NULL,        'RECEIVING_QUANTITY_MUST_BE_POSITIVE%'),
      ('minus one',                v_admin,  v_line,       '-1',      false, NULL,        'RECEIVING_QUANTITY_MUST_BE_POSITIVE%'),
      ('not a number',             v_admin,  v_line,       'NaN',     false, NULL,        'Receiving quantity must be finite%'),
      ('a draft purchase order',   v_admin,  v_draft_line, '1',       false, NULL,        'Cannot receive against PO %status is draft%'),
      ('a field worker',           v_worker, v_line,       '1',       false, NULL,        'Only admin or sales_rep can receive PO items%')
    ) AS c(label, actor, line, qty, allow_over, reason, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      PERFORM receive_po_items(jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('po_item_id', v_case.line, 'quantity', v_case.qty,
        'over_receive_reason', v_case.reason))), v_case.actor, 'smk-rah-x-' || md5(v_case.label || v_tag), v_case.allow_over);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: receiving was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM receive_po_items(jsonb_build_array(jsonb_build_object('po_item_id', v_line, 'quantity', 4)), v_admin, 'smk-rah-r2-' || v_tag);
  SELECT id INTO STRICT v_inv FROM inventory WHERE product_id = v_p;
  SELECT format('%s on hand, %s on order, %s', trim_scale(i.quantity_available), trim_scale(i.quantity_on_order), p.status)
    INTO v_got FROM inventory i, purchase_orders p WHERE i.id = v_inv AND p.id = v_po;
  IF v_got IS DISTINCT FROM '10 on hand, 0 on order, fully_received' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after receiving all 10: %', v_got;
  END IF;

  -- 2: adjusting, and 3: holding, with 10 on hand and then 8.
  PERFORM adjust_inventory(v_inv, -2, 'smoke leak', v_admin, 'smk-rah-adj-' || v_tag);
  SELECT format('%s on hand, logged %s', trim_scale(quantity_available), (SELECT trim_scale(SUM(quantity)) FROM inventory_transactions WHERE product_id = v_p AND transaction_type <> 'received'))
    INTO v_got FROM inventory WHERE id = v_inv;
  IF v_got IS DISTINCT FROM '8 on hand, logged -2' THEN RAISE EXCEPTION 'SMOKE_FAIL: after taking 2 off 10: %', v_got; END IF;
  v_hold := (create_inventory_hold(v_p, v_customer, 5, 'manual', NULL, 'smoke', v_admin, false, NULL, 'smk-rah-h1-' || v_tag)->>'hold_id')::uuid;

  FOR v_case IN
    SELECT * FROM (VALUES
      ('adjust below zero',      v_admin, 'Adjustment would result in negative inventory%'),
      ('adjust by zero',         v_admin, 'Adjustment quantity cannot be zero%'),
      ('adjust by NaN',          v_admin, 'INVALID_ADJUSTMENT_QUANTITY%'),
      ('adjust as a sales rep',  v_rep, 'INSUFFICIENT_ROLE%'),
      ('edit the stock log',     v_admin, 'INVENTORY_TX_IMMUTABLE%'),
      ('delete the stock log',   v_admin, 'INVENTORY_TX_IMMUTABLE%'),
      ('hold more than is free', v_admin, 'INSUFFICIENT_HOLD_INVENTORY: only 3 units uncommitted%'),
      ('hold zero',              v_admin, 'INVALID_QUANTITY%'),
      ('rep overrides a hold',   v_rep, 'FORCE_REQUIRES_ADMIN%'),
      ('override, no reason',    v_admin, 'FORCE_REQUIRES_REASON%')
    ) AS c(label, actor, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      CASE v_case.label
        WHEN 'adjust below zero' THEN
          PERFORM adjust_inventory(v_inv, -8.01, 'smoke', v_admin, 'smk-rah-a1-' || v_tag);
        WHEN 'adjust by zero' THEN
          PERFORM adjust_inventory(v_inv, 0, 'smoke', v_admin, 'smk-rah-a2-' || v_tag);
        WHEN 'adjust by NaN' THEN
          PERFORM adjust_inventory(v_inv, 'NaN', 'smoke', v_admin, 'smk-rah-a3-' || v_tag);
        WHEN 'adjust as a sales rep' THEN
          PERFORM adjust_inventory(v_inv, 1, 'smoke', v_rep, 'smk-rah-a4-' || v_tag);
        WHEN 'edit the stock log' THEN
          UPDATE inventory_transactions SET quantity = 99 WHERE product_id = v_p;
        WHEN 'delete the stock log' THEN
          DELETE FROM inventory_transactions WHERE product_id = v_p;
        WHEN 'hold more than is free' THEN
          PERFORM create_inventory_hold(v_p, v_customer, 3.01, 'manual', NULL, 'smoke', v_admin, false, NULL, 'smk-rah-h2-' || v_tag);
        WHEN 'hold zero' THEN
          PERFORM create_inventory_hold(v_p, v_customer, 0, 'manual', NULL, 'smoke', v_admin, false, NULL, 'smk-rah-h3-' || v_tag);
        WHEN 'rep overrides a hold' THEN
          PERFORM create_inventory_hold(v_p, v_customer, 9, 'manual', NULL, 'smoke', v_rep, true, 'because', 'smk-rah-h4-' || v_tag);
        WHEN 'override, no reason' THEN
          PERFORM create_inventory_hold(v_p, v_customer, 9, 'manual', NULL, 'smoke', v_admin, true, ' ', 'smk-rah-h5-' || v_tag);
      END CASE;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (%) expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM release_inventory_hold(v_hold, v_admin, 'smk-rah-rel-' || v_tag);
  PERFORM create_inventory_hold(v_p, v_customer, 8, 'manual', NULL, 'smoke', v_admin, false, NULL, 'smk-rah-h6-' || v_tag);
  SELECT format('%s on hand, %s held', trim_scale(i.quantity_available), (SELECT trim_scale(SUM(quantity)) FROM inventory_holds WHERE product_id = v_p AND is_active))
    INTO v_got FROM inventory i WHERE i.id = v_inv;
  IF v_got IS DISTINCT FROM '8 on hand, 8 held' THEN RAISE EXCEPTION 'SMOKE_FAIL: after releasing 5 and holding all 8: %', v_got; END IF;

  -- 4: an admin may go over, with a reason: one unit found, a hold past what is free, and 11 received of 10 ordered.
  PERFORM adjust_inventory(v_inv, 1, 'smoke found one', v_admin, 'smk-rah-adj2-' || v_tag);
  PERFORM create_inventory_hold(v_p, v_customer, 2, 'manual', NULL, 'smoke', v_admin, true, 'because', 'smk-rah-h7-' || v_tag);
  SELECT format('%s on hand, %s held', trim_scale(i.quantity_available), (SELECT trim_scale(SUM(quantity)) FROM inventory_holds WHERE product_id = v_p AND is_active))
    INTO v_got FROM inventory i WHERE i.id = v_inv;
  IF v_got IS DISTINCT FROM '9 on hand, 10 held' THEN RAISE EXCEPTION 'SMOKE_FAIL: after finding 1 and an admin hold past what is free: %', v_got; END IF;
  PERFORM submit_purchase_order(v_draft_po, v_admin, 'smk-rah-submit2-' || v_tag);
  PERFORM receive_po_items(jsonb_build_array(jsonb_build_object('po_item_id', v_draft_line, 'quantity', 11, 'over_receive_reason', 'extra jug')),
    v_admin, 'smk-rah-r3-' || v_tag, true);
  SELECT format('%s on hand, %s received', trim_scale(i.quantity_available), trim_scale(l.quantity_received))
    INTO v_got FROM inventory i, purchase_order_items l WHERE i.id = v_inv AND l.id = v_draft_line;
  IF v_got IS DISTINCT FROM '20 on hand, 11 received' THEN RAISE EXCEPTION 'SMOKE_FAIL: after an admin received 11 of 10 with a reason: %', v_got; END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
