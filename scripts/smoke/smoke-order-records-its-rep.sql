-- ============================================================================
-- ROLLED-BACK smoke: a sale records its rep
-- ----------------------------------------------------------------------------
-- Migration 20270125173000_order_records_its_rep.
--   A  A sales rep's New Order (create_direct_order) records that rep
--   B  An admin's New Order with no rep chosen stays blank
--   C  A rep's new quote records that rep; a sale from it records the quote's rep, even when another person creates it
--   D  set_order_salesman: an admin sets and clears a rep (with audit entries); a rep is refused; a non-rep is
--      refused; a replay with the same key repeats its answer; a cancelled sale is refused
--   E  The anonymous role can't call set_order_salesman
--
-- HOW TO RUN: execute this whole file as ONE statement (psql -c, or Supabase MCP execute_sql).
-- It ALWAYS ends with RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so every fixture is rolled back.
-- Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_rep2 uuid;
  v_customer uuid;
  v_product public.products%ROWTYPE;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_order uuid;
  v_quote uuid;
  v_quote_rep uuid;
  v_res jsonb;
  v_err text;
  v_fails text := '';
BEGIN
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep2 FROM profiles WHERE role = 'sales_rep' AND is_active = true AND id <> v_rep ORDER BY created_at LIMIT 1;
  SELECT id INTO v_customer FROM customers WHERE is_active = true ORDER BY created_at, id LIMIT 1;
  SELECT * INTO v_product FROM products
   WHERE is_active = true AND current_cost > 0 AND current_cost = round(current_cost, 2)
   ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL OR v_customer IS NULL OR v_product.id IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin and sales rep, an active customer and an active product with a cost';
  END IF;
  IF to_regprocedure('public.set_order_salesman(uuid,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_FAIL order rep: set_order_salesman is missing (20270125173000 not applied)';
  END IF;

  -- A: a rep's New Order
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    v_res := create_direct_order(v_customer, CURRENT_DATE, '[SMOKE] order rep A', NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product.id, 'product_name', v_product.product_name, 'quantity', 2,
        'price_per_unit', v_product.current_cost + 1, 'unit_cost', v_product.current_cost, 'unit_size', 'gal')),
      v_rep, 'smk-orep-a-' || v_suffix, NULL);
    RESET ROLE;
    v_order := COALESCE((v_res ->> 'order_id')::uuid, (v_res ->> 'id')::uuid);
    IF (SELECT salesman_id FROM orders WHERE id = v_order) IS DISTINCT FROM v_rep THEN
      v_fails := v_fails || ' (A) a rep''s New Order did not record the rep;';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (A) a rep''s New Order failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;

  -- B: an admin's New Order stays blank
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    v_res := create_direct_order(v_customer, CURRENT_DATE, '[SMOKE] order rep B', NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product.id, 'product_name', v_product.product_name, 'quantity', 2,
        'price_per_unit', v_product.current_cost + 1, 'unit_cost', v_product.current_cost, 'unit_size', 'gal')),
      v_admin, 'smk-orep-b-' || v_suffix, NULL);
    RESET ROLE;
    v_order := COALESCE((v_res ->> 'order_id')::uuid, (v_res ->> 'id')::uuid);
    IF (SELECT salesman_id FROM orders WHERE id = v_order) IS NOT NULL THEN
      v_fails := v_fails || ' (B) an admin''s New Order got a rep without one being chosen;';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (B) an admin''s New Order failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;

  -- C: a sale from a rep's quote, created by someone else, gets the quote's rep
  v_quote_rep := v_rep;
  -- The quote is made with the rep signed in (a quote records its creator only when that's the signed-in user).
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  INSERT INTO quotes (quote_number, customer_id, created_by)
    VALUES ('SMK-OREP-Q-' || v_suffix, v_customer, v_quote_rep) RETURNING id INTO v_quote;
  -- ...and the sale is created with the admin signed in: the quote's rep still wins.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  INSERT INTO orders (order_number, quote_id, customer_id, order_date, status)
    VALUES ('SMK-OREP-C-' || v_suffix, v_quote, v_customer, CURRENT_DATE, 'confirmed')
    RETURNING id INTO v_order;
  IF (SELECT salesman_id FROM orders WHERE id = v_order) IS DISTINCT FROM v_quote_rep THEN
    v_fails := v_fails || ' (C) a sale from a rep''s quote did not record the quote''s rep;';
  END IF;
  IF (SELECT salesman_id FROM quotes WHERE id = v_quote) IS DISTINCT FROM v_quote_rep THEN
    v_fails := v_fails || ' (C) a rep''s new quote did not record its rep;';
  END IF;

  -- D: the office sets and clears a sale's rep (v_order is B's blank sale when C was skipped)
  SELECT id INTO v_order FROM orders WHERE order_name = '[SMOKE] order rep B' AND order_date = CURRENT_DATE
   ORDER BY created_at DESC LIMIT 1;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  UPDATE orders SET updated_at = now() - interval '1 day' WHERE id = v_order;
  BEGIN
    SET LOCAL ROLE authenticated;
    v_res := set_order_salesman(v_order, v_rep, 'smk-orep-d1-' || v_suffix);
    RESET ROLE;
    IF (SELECT salesman_id FROM orders WHERE id = v_order) IS DISTINCT FROM v_rep OR (v_res ->> 'changed')::boolean IS NOT TRUE
       OR (SELECT updated_at FROM orders WHERE id = v_order) < now() - interval '1 hour' THEN
      v_fails := v_fails || ' (D) the admin could not set the rep (or updated_at did not move);';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (D) setting the rep failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;
  BEGIN  -- the same key and request again repeats the answer
    SET LOCAL ROLE authenticated;
    v_res := set_order_salesman(v_order, v_rep, 'smk-orep-d1-' || v_suffix);
    RESET ROLE;
    IF (v_res ->> 'changed')::boolean IS NOT TRUE THEN
      v_fails := v_fails || ' (D) a replay did not repeat its first answer;';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (D) a replay failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;
  v_err := NULL;
  BEGIN  -- the same key with another rep is refused, not replayed
    SET LOCAL ROLE authenticated;
    PERFORM set_order_salesman(v_order, COALESCE(v_rep2, v_admin), 'smk-orep-d1-' || v_suffix);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE '%IDEMPOTENCY%' THEN
    v_fails := v_fails || ' (D) the same key with another rep was not refused: ' || COALESCE(v_err, 'it worked') || ';';
  END IF;
  v_err := NULL;
  BEGIN  -- an admin isn't a sales rep
    SET LOCAL ROLE authenticated;
    PERFORM set_order_salesman(v_order, v_admin, 'smk-orep-d2-' || v_suffix);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE 'ORDER_REP_NOT_A_REP%' THEN
    v_fails := v_fails || ' (D) a non-rep was accepted as a sale''s rep: ' || COALESCE(v_err, 'it worked') || ';';
  END IF;
  BEGIN
    SET LOCAL ROLE authenticated;
    v_res := set_order_salesman(v_order, NULL, 'smk-orep-d3-' || v_suffix);
    RESET ROLE;
    IF (SELECT salesman_id FROM orders WHERE id = v_order) IS NOT NULL THEN
      v_fails := v_fails || ' (D) clearing the rep did not clear it;';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (D) clearing the rep failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;
  IF (SELECT count(*) FROM financial_audit_log WHERE entity_id = v_order AND description IN ('Sales rep set', 'Sales rep cleared')) <> 2 THEN
    v_fails := v_fails || ' (D) the set and the clear did not each leave one audit entry;';
  END IF;
  -- a rep can't change a sale's rep
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  v_err := NULL;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_order_salesman(v_order, v_rep, 'smk-orep-d4-' || v_suffix);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE 'ORDER_REP_ADMIN_ONLY%' THEN
    v_fails := v_fails || ' (D) a rep could change a sale''s rep: ' || COALESCE(v_err, 'it worked') || ';';
  END IF;
  -- a cancelled sale can't change its rep
  UPDATE orders SET status = 'cancelled' WHERE id = v_order;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_err := NULL;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_order_salesman(v_order, v_rep, 'smk-orep-d5-' || v_suffix);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE 'ORDER_REP_ORDER_CLOSED%' THEN
    v_fails := v_fails || ' (D) a cancelled sale changed its rep: ' || COALESCE(v_err, 'it worked') || ';';
  END IF;

  -- E
  IF has_function_privilege('anon', 'public.set_order_salesman(uuid,uuid,text)', 'EXECUTE') THEN
    v_fails := v_fails || ' (E) the anonymous role can call set_order_salesman;';
  END IF;

  IF v_fails <> '' THEN
    RAISE EXCEPTION 'SMOKE_FAIL order rep:%', v_fails;
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK order rep: a rep''s New Order and a sale from a rep''s quote record the rep, an admin''s stays blank, and only an admin sets or clears a sale''s rep (audited, replay-safe, active reps only, not on a cancelled sale)';
END
$smoke$;
