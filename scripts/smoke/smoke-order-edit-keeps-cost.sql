-- ============================================================================
-- ROLLED-BACK smoke: an order edit never re-costs a line (A1)
-- ----------------------------------------------------------------------------
-- Migration 20270410100000_order_edit_keeps_booked_cost (Mason, 2026-11-25: "An edit never re-costs a line,
-- including the edited line. Only a new product line or a product swap takes today's cost").
-- A rep books Herbicide (cost $36.47) 10 gal at $45.00 and Adjuvant (cost $5.00) 20 gal at $8.00; an admin
-- converts the booking to an order. Herbicide's cost then rises to $41.47 through the governed pricing path.
--   A  Mason's proof: the admin changes only the Adjuvant quantity (20 -> 25). The Herbicide line keeps $36.47
--      (cost_at_time_cents 3647) and its $85.30 profit; the order profit is $160.30 and the pending commission
--      follows it (it was re-costed to $41.47, $35.30, $110.30)
--   B  The admin edits the Herbicide line itself (12 gal at $46.00): it keeps $36.47, profit $114.36
--   C  The browser sends a $1.00 cost on the kept line and on a new line: kept $36.47, new line today's $3.00
--   D  A product swap takes today's cost ($12.00)
--   E  The rep lowers the Herbicide line to $35.00: refused for an admin (judged against the kept $36.47),
--      and the refusal shows the rep no cost
--
-- HOW TO RUN: execute this whole file as ONE statement (Supabase MCP execute_sql).
-- It ALWAYS ends with RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so every fixture, quote, order and
-- ledger row is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_c1 uuid;
  v_p1 uuid;
  v_p2 uuid;
  v_p3 uuid;
  v_p4 uuid;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_res jsonb;
  v_price_res jsonb;
  v_q uuid;
  v_order uuid;
  v_l1 uuid;
  v_l2 uuid;
  v_i1 jsonb;
  v_i2 jsonb;
  v_fails text := '';
BEGIN
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin and an active sales rep';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  INSERT INTO customers (farm_name) VALUES ('[SMOKE] A1 Kept Cost Farm ' || v_suffix) RETURNING id INTO v_c1;
  -- Four products, all inserted before any is priced (a pricing apply leaves its pricing mode set for the rest of
  -- the transaction), then priced through the governed path: Herbicide $36.47, Adjuvant $5.00, Swap $12.00, New $3.00.
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
    VALUES ('[SMOKE] A1 Herbicide ' || v_suffix, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p1;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
    VALUES ('[SMOKE] A1 Adjuvant ' || v_suffix, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p2;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
    VALUES ('[SMOKE] A1 Swap ' || v_suffix, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p3;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
    VALUES ('[SMOKE] A1 New ' || v_suffix, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p4;
  v_price_res := preview_product_pricing_changes('product_page', NULL,
    jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p1),
        'pricing_mode', 'margin_driven', 'new_cost', '36.47', 'tier1_margin_percent', '20', 'tier2_margin_percent', '25',
        'tier3_margin_percent', '30', 'change_reason', 'Rollback smoke A1 fixture setup'),
      jsonb_build_object('product_id', v_p2, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p2),
        'pricing_mode', 'margin_driven', 'new_cost', '5.00', 'tier1_margin_percent', '20', 'tier2_margin_percent', '25',
        'tier3_margin_percent', '30', 'change_reason', 'Rollback smoke A1 fixture setup'),
      jsonb_build_object('product_id', v_p3, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p3),
        'pricing_mode', 'margin_driven', 'new_cost', '12.00', 'tier1_margin_percent', '20', 'tier2_margin_percent', '25',
        'tier3_margin_percent', '30', 'change_reason', 'Rollback smoke A1 fixture setup'),
      jsonb_build_object('product_id', v_p4, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p4),
        'pricing_mode', 'margin_driven', 'new_cost', '3.00', 'tier1_margin_percent', '20', 'tier2_margin_percent', '25',
        'tier3_margin_percent', '30', 'change_reason', 'Rollback smoke A1 fixture setup')),
    v_admin, 'smk-a1-price-preview-' || v_suffix);
  PERFORM apply_product_pricing_change_set((v_price_res->>'change_set_id')::uuid,
    v_price_res->>'request_fingerprint', v_admin, 'smk-a1-price-apply-' || v_suffix);

  -- The rep books both lines and sends the booking; the admin converts it to an order.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  v_res := save_quote(NULL, jsonb_build_object(
      'quote_number', '[SMOKE] A1-' || v_suffix, 'customer_id', v_c1,
      'status', 'draft', 'tier', 1, 'commission_split',
      jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient', (SELECT full_name FROM profiles WHERE id = v_rep),
        'recipient_user_id', v_rep, 'percentage', 100)))),
    jsonb_build_array(jsonb_build_object('section_name', 'Products', 'sort_order', 0, 'items', jsonb_build_array(
      jsonb_build_object('id', null, 'client_key', '_k1', 'product_id', v_p1, 'sort_order', 0, 'notes', null,
        'calc_mode', 'units_direct', 'total_units_needed', 10, 'price_override', 45.00, 'price_per_unit', 45.00,
        'current_cost', 36.47, 'unit_size', 'gal', 'acres', 0),
      jsonb_build_object('id', null, 'client_key', '_k2', 'product_id', v_p2, 'sort_order', 1, 'notes', null,
        'calc_mode', 'units_direct', 'total_units_needed', 20, 'price_override', 8.00, 'price_per_unit', 8.00,
        'current_cost', 5.00, 'unit_size', 'gal', 'acres', 0)))),
    v_rep, 'smk-a1-save-' || v_suffix);
  v_q := (v_res->>'quote_id')::uuid;
  PERFORM create_quote_version(v_q, v_rep, 'presented', 'smk-a1-v1-' || v_suffix, (v_res->>'row_version')::bigint);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_res := convert_quote_to_order(v_q, v_admin, 'smk-a1-convert-' || v_suffix, (SELECT row_version FROM quotes WHERE id = v_q));
  v_order := (v_res->>'order_id')::uuid;
  SELECT id INTO v_l1 FROM order_items WHERE order_id = v_order AND product_id = v_p1;
  SELECT id INTO v_l2 FROM order_items WHERE order_id = v_order AND product_id = v_p2;
  IF (SELECT cost_at_time_cents FROM order_items WHERE id = v_l1) IS DISTINCT FROM 3647 THEN
    RAISE EXCEPTION 'SMOKE_SETUP: the converted Herbicide line is not booked at $36.47';
  END IF;

  -- Herbicide's catalog cost rises to $41.47.
  v_price_res := preview_product_pricing_changes('product_page', NULL,
    jsonb_build_array(jsonb_build_object('product_id', v_p1, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p1),
      'pricing_mode', 'margin_driven', 'new_cost', '41.47',
      'tier1_margin_percent', '20', 'tier2_margin_percent', '25', 'tier3_margin_percent', '30',
      'change_reason', 'Rollback smoke A1 cost rise')),
    v_admin, 'smk-a1-rise-preview-' || v_suffix);
  PERFORM apply_product_pricing_change_set((v_price_res->>'change_set_id')::uuid,
    v_price_res->>'request_fingerprint', v_admin, 'smk-a1-rise-apply-' || v_suffix);

  -- --------------------------------------------------------------------
  -- A: Mason's proof. Only the Adjuvant quantity changes; both lines are sent back, as the screen does.
  -- --------------------------------------------------------------------
  SELECT jsonb_build_object('id', id, 'product_id', product_id, 'product_name', product_name, 'unit_size', unit_size,
           'cost_per_unit', cost_per_unit, 'price_per_unit', price_per_unit, 'total_units_needed', total_units_needed)
    INTO v_i1 FROM order_items WHERE id = v_l1;
  SELECT jsonb_build_object('id', id, 'product_id', product_id, 'product_name', product_name, 'unit_size', unit_size,
           'cost_per_unit', cost_per_unit, 'price_per_unit', price_per_unit, 'total_units_needed', total_units_needed)
    INTO v_i2 FROM order_items WHERE id = v_l2;
  BEGIN
    PERFORM update_order_items(v_order, jsonb_build_array(v_i1, v_i2 || '{"total_units_needed": 25}'::jsonb),
      v_admin, 'smk-a1-edit-a-' || v_suffix, (SELECT row_version FROM orders WHERE id = v_order));
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (A) the edit was refused: ' || COALESCE(left(SQLERRM, 80), '') || ';';
  END;
  IF (SELECT cost_per_unit FROM order_items WHERE id = v_l1) IS DISTINCT FROM 36.47
     OR (SELECT cost_at_time_cents FROM order_items WHERE id = v_l1) IS DISTINCT FROM 3647
     OR (SELECT profit FROM order_items WHERE id = v_l1) IS DISTINCT FROM 85.30 THEN
    v_fails := v_fails || ' (A) the untouched line was re-costed to $'
      || COALESCE((SELECT cost_per_unit::numeric(12,2)::text FROM order_items WHERE id = v_l1), 'NULL') || ';';
  END IF;
  IF (SELECT total_profit FROM orders WHERE id = v_order) IS DISTINCT FROM 160.30
     OR (SELECT order_profit FROM commissions WHERE order_id = v_order AND status = 'pending' AND deleted_at IS NULL LIMIT 1) IS DISTINCT FROM 160.30 THEN
    v_fails := v_fails || ' (A) the order profit or the pending commission moved off $160.30;';
  END IF;

  -- --------------------------------------------------------------------
  -- B: the edited line itself keeps its cost (12 gal at $46.00).
  -- C: a $1.00 cost sent on the kept line and on a new line is ignored.
  -- --------------------------------------------------------------------
  SELECT jsonb_build_object('id', id, 'product_id', product_id, 'product_name', product_name, 'unit_size', unit_size,
           'cost_per_unit', cost_per_unit, 'price_per_unit', price_per_unit, 'total_units_needed', total_units_needed)
    INTO v_i2 FROM order_items WHERE id = v_l2;
  BEGIN
    PERFORM update_order_items(v_order, jsonb_build_array(
        v_i1 || '{"cost_per_unit": 1.00, "price_per_unit": 46.00, "total_units_needed": 12}'::jsonb, v_i2,
        jsonb_build_object('product_id', v_p4, 'product_name', '[SMOKE] A1 new', 'unit_size', 'gal',
          'cost_per_unit', 1.00, 'price_per_unit', 6.00, 'total_units_needed', 5)),
      v_admin, 'smk-a1-edit-b-' || v_suffix, (SELECT row_version FROM orders WHERE id = v_order));
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (B) the edit was refused: ' || COALESCE(left(SQLERRM, 80), '') || ';';
  END;
  IF (SELECT cost_per_unit FROM order_items WHERE id = v_l1) IS DISTINCT FROM 36.47
     OR (SELECT profit FROM order_items WHERE id = v_l1) IS DISTINCT FROM 114.36 THEN
    v_fails := v_fails || ' (B) the edited line did not keep $36.47;';
  END IF;
  IF (SELECT cost_per_unit FROM order_items WHERE order_id = v_order AND product_id = v_p4) IS DISTINCT FROM 3.00 THEN
    v_fails := v_fails || ' (C) the new line did not take today''s $3.00;';
  END IF;

  -- --------------------------------------------------------------------
  -- D: a product swap takes today's cost; swapping back takes today's $41.47.
  -- --------------------------------------------------------------------
  SELECT jsonb_agg(jsonb_build_object('id', id, 'product_id', product_id, 'product_name', product_name, 'unit_size', unit_size,
           'cost_per_unit', cost_per_unit, 'price_per_unit', price_per_unit, 'total_units_needed', total_units_needed))
    INTO v_i2 FROM order_items WHERE order_id = v_order AND id <> v_l1;
  SELECT jsonb_build_object('id', id, 'product_id', v_p3, 'product_name', product_name, 'unit_size', unit_size,
           'cost_per_unit', cost_per_unit, 'price_per_unit', price_per_unit, 'total_units_needed', total_units_needed)
    INTO v_i1 FROM order_items WHERE id = v_l1;
  BEGIN
    PERFORM update_order_items(v_order, jsonb_build_array(v_i1) || v_i2, v_admin, 'smk-a1-edit-d-' || v_suffix,
      (SELECT row_version FROM orders WHERE id = v_order));
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (D) the swap was refused: ' || COALESCE(left(SQLERRM, 80), '') || ';';
  END;
  IF (SELECT cost_per_unit FROM order_items WHERE id = v_l1) IS DISTINCT FROM 12.00
     OR (SELECT cost_at_time_cents FROM order_items WHERE id = v_l1) IS DISTINCT FROM 1200 THEN
    v_fails := v_fails || ' (D) the swapped line did not take today''s $12.00;';
  END IF;
  v_i1 := v_i1 || jsonb_build_object('product_id', v_p1);
  PERFORM update_order_items(v_order, jsonb_build_array(v_i1) || v_i2, v_admin, 'smk-a1-edit-d2-' || v_suffix,
    (SELECT row_version FROM orders WHERE id = v_order));
  IF (SELECT cost_per_unit FROM order_items WHERE id = v_l1) IS DISTINCT FROM 41.47 THEN
    v_fails := v_fails || ' (D) the line swapped back did not take today''s $41.47;';
  END IF;

  -- --------------------------------------------------------------------
  -- E: the rep lowers the kept line below its cost: an admin must approve; the rep sees no cost.
  -- --------------------------------------------------------------------
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  BEGIN
    PERFORM update_order_items(v_order, jsonb_build_array(v_i1 || '{"price_per_unit": 35.00}'::jsonb) || v_i2,
      v_rep, 'smk-a1-edit-e-' || v_suffix, (SELECT row_version FROM orders WHERE id = v_order));
    v_fails := v_fails || ' (E) a $35.00 price under the kept cost was saved by the rep;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'BELOW_COST_ADMIN_REQUIRED:%' OR SQLERRM LIKE '%locked_unit_cost_cents%' THEN
      v_fails := v_fails || ' (E) refused with the wrong error: ' || COALESCE(left(SQLERRM, 80), '') || ';';
    END IF;
  END;

  IF v_fails <> '' THEN
    RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails;
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: an order edit keeps each kept line''s booked cost (A1)';
END
$smoke$;
