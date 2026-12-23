-- Turning a quote into an order, and what "accepted" means. Everything rolls back.
--   1. Only a sent quote, only the version on the screen, only an admin or sales rep.
--   2. The order carries the quote's prices, quote-time cost, totals and stock promise.
--   3. A second click or a retry gives back the same order, never a second one.
--   4. "Accepted" without an order is refused; a part-ordered booking cannot be converted, accepted or declined.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_p uuid; v_draft uuid; v_quote uuid; v_part uuid; v_order uuid;
  v_draft_rv bigint; v_rv bigint; v_part_rv bigint;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_err text; v_case record; v_line record; v_n numeric; v_i integer; v_id uuid; v_new_rv bigint;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Quote To Order ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Quote To Order ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke quote to order setup')), v_admin, 'smk-qto-p1-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-qto-a1-' || v_tag);

  -- Three 30-unit quotes at $10: one stays a draft, one is converted, one is part-ordered.
  FOR v_i IN 1..3 LOOP
    v_res := save_quote(NULL, jsonb_build_object('quote_number', '[SMOKE] QTO' || v_i || '-' || v_tag, 'customer_id', v_customer,
        'status', 'draft', 'tier', 1, 'commission_split', '{"splits": []}'::jsonb),
      jsonb_build_array(jsonb_build_object('section_name', 'Booked', 'sort_order', 0, 'items', jsonb_build_array(jsonb_build_object(
        'product_id', v_p, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 30, 'unit_size', 'gal', 'acres', 0)))),
      v_admin, 'smk-qto-save' || v_i || '-' || v_tag);
    v_id := (v_res->>'quote_id')::uuid;
    IF v_i > 1 THEN
      PERFORM create_quote_version(v_id, v_admin, 'presented', 'smk-qto-send' || v_i || '-' || v_tag, (v_res->>'row_version')::bigint);
    END IF;
    SELECT row_version INTO v_new_rv FROM quotes WHERE id = v_id;
    IF v_i = 1 THEN v_draft := v_id; v_draft_rv := v_new_rv;
    ELSIF v_i = 2 THEN v_quote := v_id; v_rv := v_new_rv;
    ELSE v_part := v_id;
    END IF;
  END LOOP;
  SELECT row_version INTO v_part_rv FROM quotes WHERE id = v_part;
  PERFORM draw_down_quote(v_part, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 10)), v_admin,
    'smk-qto-draw-' || v_tag, p_expected_row_version => v_part_rv);
  SELECT row_version INTO v_part_rv FROM quotes WHERE id = v_part;

  -- The catalog then moves to $9 cost and $15; the quotes keep theirs, still above today's cost.
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '9.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke quote to order price move')), v_admin, 'smk-qto-p2-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-qto-a2-' || v_tag);

  -- 1 and 4: refusals.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('convert an old screen',      v_admin, 'QUOTE_STALE_WRITE%'),
      ('convert with no version',    v_admin, 'QUOTE_STALE_WRITE%'),
      ('convert as a field worker',  v_worker, 'INSUFFICIENT_ROLE%'),
      ('convert a draft',            v_admin, 'BOOKING_CLOSED: cannot convert a draft quote%'),
      ('convert a part-ordered one', v_admin, 'BOOKING_PARTIALLY_DRAWN%'),
      ('accept a part-ordered one',  v_admin, 'BOOKING_PARTIALLY_DRAWN%'),
      ('decline a part-ordered one', v_admin, 'BOOKING_PARTIALLY_DRAWN%'),
      ('draft straight to accepted', v_admin, 'Invalid quote status transition%'),
      ('sent back to draft',         v_admin, 'Invalid quote status transition%')
    ) AS c(label, actor, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      CASE v_case.label
        WHEN 'convert an old screen' THEN
          PERFORM convert_quote_to_order(v_quote, v_admin, 'smk-qto-x1-' || v_tag, v_rv - 1);
        WHEN 'convert with no version' THEN
          PERFORM convert_quote_to_order(v_quote, v_admin, 'smk-qto-x2-' || v_tag);
        WHEN 'convert as a field worker' THEN
          PERFORM convert_quote_to_order(v_quote, v_worker, 'smk-qto-x3-' || v_tag, v_rv);
        WHEN 'convert a draft' THEN
          PERFORM _convert_quote_to_order_owner_impl(v_draft, v_admin, 'smk-qto-x4-' || v_tag);
        WHEN 'convert a part-ordered one' THEN
          PERFORM convert_quote_to_order(v_part, v_admin, 'smk-qto-x5-' || v_tag, v_part_rv);
        WHEN 'accept a part-ordered one' THEN
          UPDATE quotes SET status = 'accepted' WHERE id = v_part;
        WHEN 'decline a part-ordered one' THEN
          UPDATE quotes SET status = 'declined' WHERE id = v_part;
        WHEN 'draft straight to accepted' THEN
          UPDATE quotes SET status = 'accepted' WHERE id = v_draft;
        WHEN 'sent back to draft' THEN
          UPDATE quotes SET status = 'draft' WHERE id = v_quote;
      END CASE;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (%) expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 4: marking a quote accepted without an order is refused when the change is committed.
  v_err := NULL;
  BEGIN
    UPDATE quotes SET status = 'accepted' WHERE id = v_quote;
    SET CONSTRAINTS trg_quote_accepted_requires_order IMMEDIATE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  IF v_err IS NULL OR v_err NOT LIKE 'QUOTE_ACCEPTED_WITHOUT_ORDER%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a quote was marked accepted with no order: %', COALESCE(v_err, 'it was allowed');
  END IF;

  -- 2: the order is the quote, line for line, at the quote's own prices and cost.
  SELECT quantity_prebooked INTO v_n FROM inventory WHERE product_id = v_p AND location = 'Main Warehouse';
  v_res := convert_quote_to_order(v_quote, v_admin, 'smk-qto-ok-' || v_tag, v_rv);
  v_order := (v_res->>'order_id')::uuid;
  SELECT oi.total_units_needed, oi.price_per_unit, oi.cost_per_unit, oi.cost_at_time_cents, oi.total_price, oi.profit,
         oi.quantity_remaining, o.total_price AS order_total, o.total_cost AS order_cost, o.total_profit AS order_profit, o.customer_id
    INTO STRICT v_line FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.id = v_order AND o.quote_id = v_quote;
  IF (v_line.total_units_needed, v_line.price_per_unit, v_line.cost_per_unit, v_line.cost_at_time_cents, v_line.total_price, v_line.profit,
      v_line.quantity_remaining, v_line.order_total, v_line.order_cost, v_line.order_profit, v_line.customer_id)
     IS DISTINCT FROM (30::numeric, 10::numeric, 6::numeric, 600::bigint, 300::numeric, 120::numeric,
      30::numeric, 300::numeric, 180::numeric, 120::numeric, v_customer) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: expected 30 units at $10 (cost $6), $300 total and $120 profit; got %', v_line;
  END IF;
  IF (SELECT quantity_prebooked FROM inventory WHERE product_id = v_p AND location = 'Main Warehouse') IS DISTINCT FROM v_n + 30 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the order did not promise its 30 units from stock';
  END IF;
  SET CONSTRAINTS trg_quote_accepted_requires_order IMMEDIATE;

  -- 3: a retry and a second click both give the same order.
  IF (convert_quote_to_order(v_quote, v_admin, 'smk-qto-ok-' || v_tag, v_rv)->>'order_id')::uuid IS DISTINCT FROM v_order THEN
    RAISE EXCEPTION 'SMOKE_FAIL: retrying the same conversion did not return its order';
  END IF;
  SELECT row_version INTO v_new_rv FROM quotes WHERE id = v_quote;
  v_res := convert_quote_to_order(v_quote, v_admin, 'smk-qto-again-' || v_tag, v_new_rv);
  IF v_res->>'status' IS DISTINCT FROM 'already_converted' OR (v_res->>'order_id')::uuid IS DISTINCT FROM v_order
     OR (SELECT count(*) FROM orders WHERE quote_id = v_quote) <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a second conversion must return the first order: %', v_res;
  END IF;
  -- The same request key cannot be reused for another quote.
  v_err := NULL;
  BEGIN
    PERFORM convert_quote_to_order(v_part, v_admin, 'smk-qto-ok-' || v_tag, v_part_rv);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  IF v_err IS NULL OR v_err NOT LIKE 'IDEMPOTENCY_PAYLOAD_CONFLICT%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a used request key answered for another quote: %', COALESCE(v_err, 'it was allowed');
  END IF;

  -- 1: a sales rep converts their own quote; a declined one is refused.
  SET CONSTRAINTS trg_quote_accepted_requires_order DEFERRED;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  FOR v_i IN 4..5 LOOP
    v_res := save_quote(NULL, jsonb_build_object('quote_number', '[SMOKE] QTO' || v_i || '-' || v_tag, 'customer_id', v_customer,
        'status', 'draft', 'tier', 1, 'commission_split', '{"splits": []}'::jsonb),
      jsonb_build_array(jsonb_build_object('section_name', 'Booked', 'sort_order', 0, 'items', jsonb_build_array(jsonb_build_object(
        'product_id', v_p, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 30, 'unit_size', 'gal', 'acres', 0)))),
      v_rep, 'smk-qto-save' || v_i || '-' || v_tag);
    v_id := (v_res->>'quote_id')::uuid;
    PERFORM create_quote_version(v_id, v_rep, 'presented', 'smk-qto-send' || v_i || '-' || v_tag, (v_res->>'row_version')::bigint);
    IF v_i = 5 THEN UPDATE quotes SET status = 'declined' WHERE id = v_id; END IF;
    SELECT row_version INTO v_new_rv FROM quotes WHERE id = v_id;
    v_err := NULL;
    BEGIN PERFORM convert_quote_to_order(v_id, v_rep, 'smk-qto-rep' || v_i || '-' || v_tag, v_new_rv);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_i = 4 AND (SELECT count(*) FROM orders WHERE quote_id = v_id AND total_price = 450) <> 1 THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a sales rep could not turn their own quote into its $450 order: %', v_err;
    ELSIF v_i = 5 AND (v_err IS NULL OR v_err NOT LIKE 'BOOKING_CLOSED: cannot convert a declined quote%') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a declined quote was turned into an order: %', COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  SET CONSTRAINTS ALL IMMEDIATE;  -- the checks that wait for the commit, which this chain never reaches

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
