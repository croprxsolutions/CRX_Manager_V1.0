-- ============================================================================
-- ROLLED-BACK smoke: a check taken on an order is held for that order (T1.3)
-- ----------------------------------------------------------------------------
-- Migration 20270505020000_order_deposits. One fake farm with a $4,800.00 order:
--   A  a $5,000.00 check taken on the order: one receipt, $4,800.00 held, $200.00 free prepay
--   B  the held credit cannot pay another invoice (ORDER_DEPOSIT_HELD); its free $200.00 can
--   C  a sales rep cannot take a payment (NOT_AUTHORIZED), nor take a hold off (INSUFFICIENT_ROLE)
--   E  an admin takes $300.00 of the hold off with a note (release_order_deposit): $4,500.00 held
--   D  the order is cancelled: the $4,500.00 is still held (nothing moves by itself); released by hand, nothing
--      is held and the rest of the check is free prepay
--
-- HOW TO RUN: execute this whole file as ONE statement. Container only (smoke-specs.json): the real-schema proof
-- runs it. It ALWAYS ends with RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so every fixture, receipt and ledger row is
-- rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_cust uuid;
  v_order uuid;
  v_other uuid;
  v_credit uuid;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_take jsonb;
  v_held text;
  v_fails text := '';
BEGIN
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin and an active sales rep';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  INSERT INTO customers (farm_name) VALUES ('[SMOKE] T1.3 Deposit Farm ' || v_suffix) RETURNING id INTO v_cust;
  -- Fixture shortcut: an order with one line for its whole total and nothing delivered, and a posted invoice with no
  -- sale behind it (the deposit rule reads the order's total, lines, status and customer, and the order's invoices).
  INSERT INTO orders (order_number, customer_id, order_date, status, total_price)
    VALUES ('[SMOKE] T13-' || v_suffix, v_cust, CURRENT_DATE, 'confirmed', 4800) RETURNING id INTO v_order;
  PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
  INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
      total_units_needed, total_price, quantity_delivered, quantity_remaining)
    SELECT v_order, p.id, '[SMOKE] T13 line', 'gal', 48, 0, 100, 4800, 0, 100
      FROM products p WHERE p.is_active = true ORDER BY p.created_at, p.id LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active product'; END IF;
  PERFORM set_config('app.crx_below_cost_operation', '', true);
  INSERT INTO invoices (customer_id, invoice_number, invoice_type, status, total_amount_cents, created_by, invoice_date, due_date)
    VALUES (v_cust, '[SMOKE] T13-OTHER ' || v_suffix, 'misc_charge', 'draft', 100000, v_admin, v_today, v_today + 30) RETURNING id INTO v_other;
  UPDATE invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE id = v_other;

  -- A
  SET LOCAL ROLE authenticated;
  v_take := take_order_payment(v_order, 500000, 'check', 'ST13-' || v_suffix, v_today, NULL, v_admin, 'smoke-t13-take-' || v_suffix,
    p_shown_customer_id => v_cust);
  RESET ROLE;
  -- The rules that run at commit run here, as the RPC's commit would run them.
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  v_credit := (v_take ->> 'receipt_credit_id')::uuid;
  SELECT string_agg(h.held_cents::text, ',') INTO v_held FROM get_order_deposits_held(v_cust, NULL) h;
  IF (v_take ->> 'held_cents') IS DISTINCT FROM '480000' OR (v_take ->> 'extra_to_prepay_cents') IS DISTINCT FROM '20000'
     OR v_held IS DISTINCT FROM '480000'
     OR (SELECT count(*) FROM prepay_credits WHERE customer_id = v_cust) <> 1 THEN
    v_fails := v_fails || format(' A: %s, held %s (want 480000 held, 20000 extra, one receipt);', v_take - 'order_summary', v_held);
  END IF;

  -- B
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM apply_prepay_to_invoice(v_credit, v_other, 100000, v_admin, 'smoke-t13-apply-' || v_suffix);
    RESET ROLE;
    SET CONSTRAINTS ALL IMMEDIATE;
    v_fails := v_fails || ' B: held money paid another invoice;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'ORDER_DEPOSIT_HELD%' THEN
      v_fails := v_fails || ' B: ' || SQLERRM || ';';
    END IF;
  END;
  RESET ROLE;
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE authenticated;
  PERFORM apply_prepay_to_invoice(v_credit, v_other, 20000, v_admin, 'smoke-t13-free-' || v_suffix);
  RESET ROLE;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  IF (SELECT prepay_applied_cents FROM invoices WHERE id = v_other) <> 20000 THEN
    v_fails := v_fails || ' B: the free $200.00 did not apply;';
  END IF;

  -- C
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM take_order_payment(v_order, 10000, 'check', 'ST13R-' || v_suffix, v_today, NULL, v_rep, 'smoke-t13-rep-' || v_suffix,
      p_shown_customer_id => v_cust);
    RESET ROLE;
    v_fails := v_fails || ' C: a rep took a payment;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'NOT_AUTHORIZED%' THEN
      v_fails := v_fails || ' C: ' || SQLERRM || ';';
    END IF;
  END;
  RESET ROLE;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM release_order_deposit(v_order, v_credit, 30000, '[SMOKE] wrong amount', v_rep, 'smoke-t13-rep-release-' || v_suffix);
    RESET ROLE;
    v_fails := v_fails || ' C: a rep released a hold;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'INSUFFICIENT_ROLE%' THEN
      v_fails := v_fails || ' C: ' || SQLERRM || ';';
    END IF;
  END;
  RESET ROLE;

  -- E
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM release_order_deposit(v_order, v_credit, 30000, '[SMOKE] wrong amount', v_admin, 'smoke-t13-release-' || v_suffix);
  RESET ROLE;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  SELECT string_agg(h.held_cents::text, ',') INTO v_held FROM get_order_deposits_held(v_cust, NULL) h;
  IF v_held IS DISTINCT FROM '450000'
     OR (SELECT count(*) FROM order_deposit_entries WHERE order_id = v_order AND reason = 'staff_released'
            AND note = '[SMOKE] wrong amount' AND created_by = v_admin) <> 1 THEN
    v_fails := v_fails || format(' E: held %s after releasing $300.00 (want 450000 and one staff_released row);', v_held);
  END IF;

  -- D
  SET LOCAL ROLE authenticated;
  PERFORM cancel_order(v_order, v_admin, 'smoke-t13-cancel-' || v_suffix);
  RESET ROLE;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  SELECT string_agg(h.held_cents::text, ',') INTO v_held FROM get_order_deposits_held(v_cust, NULL) h;
  IF v_held IS DISTINCT FROM '450000'
     OR (SELECT count(*) FROM order_deposit_entries WHERE order_id = v_order) <> 2 THEN
    v_fails := v_fails || format(' D: held %s after the cancel (want 450000 still held and no new entry);', v_held);
  END IF;
  SET LOCAL ROLE authenticated;
  PERFORM release_order_deposit(v_order, v_credit, 450000, '[SMOKE] order cancelled', v_admin, 'smoke-t13-release-rest-' || v_suffix);
  RESET ROLE;
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  SELECT string_agg(h.held_cents::text, ',') INTO v_held FROM get_order_deposits_held(v_cust, NULL) h;
  IF v_held IS NOT NULL
     OR (SELECT sum(balance_cents) FROM prepay_credits WHERE customer_id = v_cust) IS DISTINCT FROM 480000 THEN
    v_fails := v_fails || format(' D: held %s after the release (want none, 480000 free);', v_held);
  END IF;

  IF v_fails <> '' THEN
    RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails;
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK T1.3 order deposits: A $4,800.00 of a $5,000.00 check held, B held money pays no other invoice, C rep refused, E admin releases $300.00, D a cancel releases nothing; the rest is released by hand';
END;
$smoke$;
