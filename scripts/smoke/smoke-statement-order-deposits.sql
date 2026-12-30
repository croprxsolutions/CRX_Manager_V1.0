-- ============================================================================
-- ROLLED-BACK smoke: a customer statement does not subtract money held for an order (T2.4)
-- ----------------------------------------------------------------------------
-- Migration *_statement_order_deposits (re-emits get_detailed_statement_data). One fake farm:
--   A  a posted $1,000.00 invoice and a $5,000.00 check taken on a $4,800.00 order (T1.3's take_order_payment):
--      held_for_orders one row of $4,800.00, held_for_orders_cents 480000, prepay_available_cents 20000 (free only),
--      amount_due_cents 80000 (the held $4,800.00 is not subtracted)
--   B  the order is cancelled: the hold stays (T1.3: release is by hand); an admin releases it: nothing held, the
--      whole $5,000.00 is free prepayment, amount due -$4,000.00
--
-- HOW TO RUN: execute this whole file as ONE statement (needs the T1.3 order-deposit migration). It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so every fixture is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_cust uuid;
  v_order uuid;
  v_inv uuid;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_s jsonb;
  v_take jsonb;
  v_fails text := '';
BEGIN
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  INSERT INTO customers (farm_name) VALUES ('ZZ Test Farms (fake) T2.4 ' || v_suffix) RETURNING id INTO v_cust;
  -- Fixture shortcut (as smoke-order-deposits.sql): an order with one line for its whole total and nothing delivered,
  -- and a posted invoice with no sale behind it.
  INSERT INTO orders (order_number, customer_id, order_date, status, total_price)
    VALUES ('ORD-ZZ-T24-' || v_suffix, v_cust, CURRENT_DATE, 'confirmed', 4800) RETURNING id INTO v_order;
  PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
  INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
      total_units_needed, total_price, quantity_delivered, quantity_remaining)
    SELECT v_order, p.id, 'ZZ fake T2.4 line', 'gal', 48, 0, 100, 4800, 0, 100
      FROM products p WHERE p.is_active = true ORDER BY p.created_at, p.id LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active product'; END IF;
  PERFORM set_config('app.crx_below_cost_operation', '', true);
  INSERT INTO invoices (customer_id, invoice_number, invoice_type, status, total_amount_cents, created_by, invoice_date, due_date)
    VALUES (v_cust, 'ZZ-T24-' || v_suffix, 'misc_charge', 'draft', 100000, v_admin, v_today, v_today + 30) RETURNING id INTO v_inv;
  UPDATE invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE id = v_inv;

  -- A
  SET LOCAL ROLE authenticated;
  v_take := take_order_payment(v_order, 500000, 'check', 'ST24-' || v_suffix, v_today, NULL, v_admin, 'smoke-t24-take-' || v_suffix,
    p_shown_customer_id => v_cust);
  RESET ROLE;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE authenticated;
  v_s := get_detailed_statement_data(v_cust, v_today, 'summary');
  RESET ROLE;
  IF v_s -> 'held_for_orders' IS DISTINCT FROM jsonb_build_array(jsonb_build_object('order_number', 'ORD-ZZ-T24-' || v_suffix, 'held_cents', 480000))
     OR (v_s ->> 'held_for_orders_cents') IS DISTINCT FROM '480000'
     OR (v_s ->> 'prepay_available_cents') IS DISTINCT FROM '20000'
     OR (v_s ->> 'outstanding_balance_cents') IS DISTINCT FROM '100000'
     OR (v_s ->> 'amount_due_cents') IS DISTINCT FROM '80000' THEN
    v_fails := v_fails || format(' A: held %s (%s), available %s, due %s (want one row 480000, available 20000, due 80000);',
      v_s -> 'held_for_orders', v_s ->> 'held_for_orders_cents', v_s ->> 'prepay_available_cents', v_s ->> 'amount_due_cents');
  END IF;

  -- B
  SET LOCAL ROLE authenticated;
  PERFORM cancel_order(v_order, v_admin, 'smoke-t24-cancel-' || v_suffix);
  PERFORM release_order_deposit(v_order, (v_take ->> 'receipt_credit_id')::uuid, 480000, 'ZZ smoke release', v_admin,
    'smoke-t24-release-' || v_suffix);
  RESET ROLE;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE authenticated;
  v_s := get_detailed_statement_data(v_cust, v_today, 'summary');
  RESET ROLE;
  IF v_s -> 'held_for_orders' IS DISTINCT FROM '[]'::jsonb
     OR (v_s ->> 'held_for_orders_cents') IS DISTINCT FROM '0'
     OR (v_s ->> 'prepay_available_cents') IS DISTINCT FROM '500000'
     OR (v_s ->> 'amount_due_cents') IS DISTINCT FROM '-400000' THEN
    v_fails := v_fails || format(' B: held %s, available %s, due %s after the cancel and release (want [], 500000, -400000);',
      v_s -> 'held_for_orders', v_s ->> 'prepay_available_cents', v_s ->> 'amount_due_cents');
  END IF;

  IF v_fails <> '' THEN
    RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails;
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK T2.4 statement deposits: A $4,800.00 held prints on its own row and is not subtracted (due $800.00), B cancelled and released by hand: the whole check is free prepayment (due -$4,000.00)';
END;
$smoke$;
