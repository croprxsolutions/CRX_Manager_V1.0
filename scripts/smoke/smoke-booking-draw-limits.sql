-- What a partial order may take from a booking, and at what price. Everything rolls back.
--   1. Only an admin or sales rep, only from a live booking, only from the booking the screen showed.
--   2. Never a product that is not booked, never a zero, unreadable or endless quantity.
--   3. Never more than is left, before or after earlier orders, unless the rep picked a price for the extra.
--   4. Each order line is billed at the booked price even after the catalog price moves.
DO $smoke$
DECLARE
  v_admin uuid; v_worker uuid; v_customer uuid; v_p uuid; v_other uuid; v_quote uuid; v_rv bigint;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_err text; v_case record; v_line record; v_n numeric;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Draw Limits ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Draw Limits Booked ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Draw Limits Not Booked ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_other;
  -- $6 cost at 40 percent margin is $10.
  v_res := preview_product_pricing_changes('product_page', NULL, (
    SELECT jsonb_agg(jsonb_build_object('product_id', p.id, 'row_version', p.pricing_version, 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke draw limits setup')) FROM products p WHERE p.id IN (v_p, v_other)), v_admin, 'smk-dl-p1-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-dl-a1-' || v_tag);

  v_res := save_quote(NULL, jsonb_build_object('quote_number', '[SMOKE] DL-' || v_tag, 'customer_id', v_customer,
      'status', 'draft', 'tier', 1, 'commission_split', '{"splits": []}'::jsonb),
    jsonb_build_array(jsonb_build_object('section_name', 'Booked', 'sort_order', 0, 'items', jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 100, 'unit_size', 'gal', 'acres', 0)))),
    v_admin, 'smk-dl-save-' || v_tag);
  v_quote := (v_res->>'quote_id')::uuid;
  PERFORM create_quote_version(v_quote, v_admin, 'presented', 'smk-dl-send-' || v_tag, (v_res->>'row_version')::bigint);
  SELECT row_version INTO v_rv FROM quotes WHERE id = v_quote;

  -- The catalog then moves to $9 cost and $15; the booking stays at $10, still above today's cost.
  v_res := preview_product_pricing_changes('product_page', NULL, (
    SELECT jsonb_agg(jsonb_build_object('product_id', p.id, 'row_version', p.pricing_version, 'pricing_mode', 'margin_driven',
      'new_cost', '9.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke draw limits price move')) FROM products p WHERE p.id = v_p), v_admin, 'smk-dl-p2-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-dl-a2-' || v_tag);

  -- 1 and 2: each of these is refused, for its own reason.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('more than booked',      v_p,     '"101"',      NULL,     v_admin,     v_rv,      '%BOOKING_OVERDRAWN:%only 100%remaining%'),
      ('not on the booking',    v_other, '"1"',        NULL,     v_admin,     v_rv,      '%BOOKING_OVERDRAWN:%is not booked on this quote%'),
      ('nothing asked for',     v_p,     '"0"',        NULL,     v_admin,     v_rv,      '%EMPTY_DRAW:%'),
      ('less than nothing',     v_p,     '"-5"',       NULL,     v_admin,     v_rv,      '%EMPTY_DRAW:%'),
      ('not a number',          v_p,     '"ten"',     NULL,     v_admin,     v_rv,      '%BOOKING_QUANTITY_INVALID:%must be numeric%'),
      ('NaN',                   v_p,     '"NaN"',      NULL,     v_admin,     v_rv,      '%BOOKING_QUANTITY_INVALID:%'),
      ('endless',               v_p,     '"Infinity"', NULL,     v_admin,     v_rv,      '%BOOKING_QUANTITY_INVALID:%'),
      ('unknown extra price',   v_p,     '"101"',      'free',   v_admin,     v_rv,      '%DRAW_EXTRA_PRICE_INVALID:%'),
      ('screen out of date',    v_p,     '"1"',        NULL,     v_admin,     v_rv - 1,  '%QUOTE_STALE_WRITE: this booking changed%'),
      ('old screen, no version', v_p,    '"1"',        NULL,     v_admin,     NULL,      '%QUOTE_STALE_WRITE: this screen is out of date%'),
      ('field worker',          v_p,     '"1"',        NULL,     v_worker, v_rv,      'INSUFFICIENT_ROLE%')
    ) AS c(label, product, quantity, extra_price, actor, seen_version, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      PERFORM draw_down_quote(v_quote, jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('product_id', v_case.product,
        'quantity', v_case.quantity::jsonb, 'extra_price', v_case.extra_price))), v_case.actor,
        'smk-dl-' || md5(v_case.label) || v_tag, p_expected_row_version => v_case.seen_version);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (%) expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'an order was created');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM orders WHERE quote_id = v_quote) OR EXISTS (SELECT 1 FROM quote_product_draws WHERE quote_id = v_quote) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a refused partial order left something behind';
  END IF;

  -- 4: 60 units go out at the booked $10 and booked $6 cost, and the ledger and stock follow.
  v_res := draw_down_quote(v_quote, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 60)), v_admin,
    'smk-dl-60-' || v_tag, p_expected_row_version => v_rv);
  SELECT oi.total_units_needed, oi.price_per_unit, oi.cost_per_unit, oi.total_price, oi.profit, o.total_price AS order_total, o.total_profit AS order_profit
    INTO STRICT v_line FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.id = (v_res->>'order_id')::uuid;
  IF (v_line.total_units_needed, v_line.price_per_unit, v_line.cost_per_unit, v_line.total_price, v_line.profit, v_line.order_total, v_line.order_profit)
     IS DISTINCT FROM (60::numeric, 10::numeric, 6::numeric, 600::numeric, 240::numeric, 600::numeric, 240::numeric) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: expected 60 units at the booked $10 (cost $6), $600 total and $240 profit; got %', v_line;
  END IF;
  SELECT quantity_drawn INTO v_n FROM quote_product_draws WHERE quote_id = v_quote AND product_id = v_p;
  IF v_n IS DISTINCT FROM 60 THEN RAISE EXCEPTION 'SMOKE_FAIL: the booking shows % ordered, expected 60', v_n; END IF;
  SELECT quantity_prebooked INTO v_n FROM inventory WHERE product_id = v_p AND location = 'Main Warehouse';
  IF v_n IS DISTINCT FROM 60 THEN RAISE EXCEPTION 'SMOKE_FAIL: % units are promised in stock, expected 60', v_n; END IF;

  -- 3: with 40 left, 41 is refused and exactly 40 closes the booking.
  SELECT row_version INTO v_rv FROM quotes WHERE id = v_quote;
  v_err := NULL;
  BEGIN
    PERFORM draw_down_quote(v_quote, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 41)), v_admin,
      'smk-dl-41-' || v_tag, p_expected_row_version => v_rv);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  IF v_err IS NULL OR v_err NOT LIKE '%BOOKING_OVERDRAWN:%only 40%remaining%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: 41 of the 40 units left: %', COALESCE(v_err, 'an order was created');
  END IF;
  PERFORM draw_down_quote(v_quote, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 40)), v_admin,
    'smk-dl-40-' || v_tag, p_expected_row_version => v_rv);
  IF (SELECT status FROM quotes WHERE id = v_quote) IS DISTINCT FROM 'accepted'
     OR (SELECT SUM(total_price) FROM orders WHERE quote_id = v_quote) IS DISTINCT FROM 1000::numeric THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a fully ordered booking must be accepted and its orders must add up to the $1000 booked';
  END IF;
  SET CONSTRAINTS ALL IMMEDIATE;  -- the checks that wait for the commit, which this chain never reaches
  SET CONSTRAINTS ALL DEFERRED;

  -- 1: a deleted booking can no longer be ordered from.
  v_res := save_quote(NULL, jsonb_build_object('quote_number', '[SMOKE] DL2-' || v_tag, 'customer_id', v_customer,
      'status', 'draft', 'tier', 1, 'commission_split', '{"splits": []}'::jsonb),
    jsonb_build_array(jsonb_build_object('section_name', 'Booked', 'sort_order', 0, 'items', jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 5, 'unit_size', 'gal', 'acres', 0)))),
    v_admin, 'smk-dl-save2-' || v_tag);
  v_quote := (v_res->>'quote_id')::uuid;
  PERFORM create_quote_version(v_quote, v_admin, 'presented', 'smk-dl-send2-' || v_tag, (v_res->>'row_version')::bigint);
  UPDATE quotes SET deleted_at = now() WHERE id = v_quote RETURNING row_version INTO v_rv;
  v_err := NULL;
  BEGIN
    PERFORM draw_down_quote(v_quote, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 1)), v_admin,
      'smk-dl-del-' || v_tag, p_expected_row_version => v_rv);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  IF v_err IS NULL OR v_err NOT LIKE 'Quote not found%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a deleted booking was ordered from: %', COALESCE(v_err, 'an order was created');
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
