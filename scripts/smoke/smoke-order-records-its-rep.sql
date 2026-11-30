-- ============================================================================
-- ROLLED-BACK smoke: a sale records its rep
-- ----------------------------------------------------------------------------
-- Migration 20270125173000_order_records_its_rep (revised rule, Taha 19 Nov).
--   A  A sales rep's New Order (create_direct_order) records that rep
--   B  An admin's New Order with no rep chosen stays blank
--   C  A sale from a quote records the quote's own rep, else its creator if an active sales rep, whoever creates the
--      sale; never the person converting (an admin's quote converted by a rep stays blank); the quote isn't changed
--   C4 A sale linked to another customer's quote takes nothing from it
--   R  A booking another rep rolls over (rollover_quote_to_season) keeps the original rep, and so does its sale
--   R2 An admin's booking with no rep, rolled over and converted by a rep, stays blank (quote and sale)
--   F  An over-draw's extra sale records the booking order's rep, not the rep drawing; a booking with no rep stays blank
--   G  A Bill Split sale: the main customer's chemical-sale draft carries the sale's rep, and an admin saving it with
--      another rep keeps the sale's (no refusal); a payer's draft moved to its own rep keeps it (save_invoice)
--   FS A field-split sale's draft keeps its own rep when the admin saves it with another (Taha 30 Nov)
--   D  set_order_salesman: refused on a Bill Split sale with an open draft (ORDER_REP_DRAFTS_OPEN); an admin sets and
--      clears a rep (with audit entries); a rep is refused; a non-rep is refused; a replay repeats its answer; a
--      cancelled sale is refused
--   H  A plain sale's draft carries the sale's rep; with the draft open the admin can't change or clear the rep
--      (ORDER_REP_DRAFTS_OPEN, nothing moves); posted with the sale's rep; then the rep can't change (ORDER_REP_BILLED)
--   D  also: a screen with an old row_version is refused (ORDER_REP_STALE), so two admins can't overwrite each other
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
  v_payer2 uuid;
  v_product public.products%ROWTYPE;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_order uuid;
  v_order_b uuid;
  v_order_fs uuid;
  v_field uuid;
  v_ver bigint;
  v_quote uuid;
  v_line uuid;
  v_delivery uuid;
  v_inv1 uuid;
  v_inv2 uuid;
  v_header jsonb;
  v_items jsonb;
  v_res jsonb;
  v_err text;
  v_fails text := '';
BEGIN
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_rep2 FROM profiles WHERE role = 'sales_rep' AND is_active = true AND id <> v_rep ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_customer FROM customers WHERE is_active = true ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_payer2 FROM customers WHERE is_active = true AND id <> v_customer ORDER BY created_at, id LIMIT 1;
  SELECT * INTO v_product FROM products
   WHERE is_active = true AND current_cost > 0 AND current_cost = round(current_cost, 2)
     AND lower(COALESCE(inventory_unit, unit_size)) = 'gal'
   ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL OR v_rep2 IS NULL OR v_customer IS NULL OR v_payer2 IS NULL OR v_product.id IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin, two sales reps, two active customers and an active product with a cost';
  END IF;
  IF to_regprocedure('public.set_order_salesman(uuid,uuid,bigint,text)') IS NULL THEN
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
    IF v_order IS NULL OR NOT EXISTS (SELECT 1 FROM orders WHERE id = v_order) THEN
      v_fails := v_fails || ' (B) an admin''s New Order returned no sale;';
    ELSIF (SELECT salesman_id FROM orders WHERE id = v_order) IS NOT NULL THEN
      v_fails := v_fails || ' (B) an admin''s New Order got a rep without one being chosen;';
    ELSE
      v_order_b := v_order;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (B) an admin''s New Order failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;

  -- C1: a rep's quote (no rep named on it), the sale created with the admin signed in -> the quote's creator
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  INSERT INTO quotes (quote_number, customer_id, created_by)
    VALUES ('SMK-OREP-Q1-' || v_suffix, v_customer, v_rep) RETURNING id INTO v_quote;
  IF (SELECT salesman_id FROM quotes WHERE id = v_quote) IS NOT NULL THEN
    v_fails := v_fails || ' (C1) a new quote was given a rep (quotes are not changed);';
  END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  INSERT INTO orders (order_number, quote_id, customer_id, order_date, status)
    VALUES ('SMK-OREP-C1-' || v_suffix, v_quote, v_customer, CURRENT_DATE, 'confirmed') RETURNING id INTO v_order;
  IF (SELECT salesman_id FROM orders WHERE id = v_order) IS DISTINCT FROM v_rep THEN
    v_fails := v_fails || ' (C1) a sale from a rep''s quote did not record the quote''s creator;';
  END IF;
  -- C2: the quote's own rep wins over its creator, even when another rep converts it
  INSERT INTO quotes (quote_number, customer_id, created_by, salesman_id)
    VALUES ('SMK-OREP-Q2-' || v_suffix, v_customer, v_rep, v_rep2) RETURNING id INTO v_quote;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  INSERT INTO orders (order_number, quote_id, customer_id, order_date, status)
    VALUES ('SMK-OREP-C2-' || v_suffix, v_quote, v_customer, CURRENT_DATE, 'confirmed') RETURNING id INTO v_order;
  IF (SELECT salesman_id FROM orders WHERE id = v_order) IS DISTINCT FROM v_rep2 THEN
    v_fails := v_fails || ' (C2) a sale from a quote did not record the quote''s own rep;';
  END IF;
  -- C3: an admin's quote converted by a rep stays blank: never the person converting (Mason's rule)
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  INSERT INTO quotes (quote_number, customer_id, created_by)
    VALUES ('SMK-OREP-Q3-' || v_suffix, v_customer, v_admin) RETURNING id INTO v_quote;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep2, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep2::text, true);
  INSERT INTO orders (order_number, quote_id, customer_id, order_date, status)
    VALUES ('SMK-OREP-C3-' || v_suffix, v_quote, v_customer, CURRENT_DATE, 'confirmed') RETURNING id INTO v_order;
  IF (SELECT salesman_id FROM orders WHERE id = v_order) IS NOT NULL THEN
    v_fails := v_fails || ' (C3) a rep converting an admin''s quote became the sale''s rep;';
  END IF;

  -- C4: a sale linked to another customer's quote takes nothing from it
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  INSERT INTO quotes (quote_number, customer_id, created_by, salesman_id)
    VALUES ('SMK-OREP-Q4-' || v_suffix, v_customer, v_rep, v_rep) RETURNING id INTO v_quote;
  INSERT INTO orders (order_number, quote_id, customer_id, order_date, status)
    VALUES ('SMK-OREP-C4-' || v_suffix, v_quote, v_payer2, CURRENT_DATE, 'confirmed') RETURNING id INTO v_order;
  IF (SELECT salesman_id FROM orders WHERE id = v_order) IS NOT NULL THEN
    v_fails := v_fails || ' (C4) a sale took the rep of another customer''s quote;';
  END IF;

  -- R: a booking rolled over by another rep stays the original rep's (Taha 30 Nov): rep 1's quote names no rep, rep 2
  --    rolls it over (the real rollover_quote_to_season), and a sale from the new season's quote is rep 1's
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  INSERT INTO quotes (quote_number, customer_id, created_by)
    VALUES ('SMK-OREP-QR-' || v_suffix, v_customer, v_rep) RETURNING id INTO v_quote;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep2, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep2::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    v_res := rollover_quote_to_season(v_quote, COALESCE((SELECT season FROM quotes WHERE id = v_quote),
                                                         EXTRACT(YEAR FROM CURRENT_DATE)::int) + 1, v_rep2, 'smk-orep-r-' || v_suffix);
    RESET ROLE;
    v_quote := (v_res ->> 'quote_id')::uuid;
    IF v_quote IS NULL OR (SELECT salesman_id FROM quotes WHERE id = v_quote) IS DISTINCT FROM v_rep THEN
      v_fails := v_fails || ' (R) a quote rolled over by another rep did not keep the original rep;';
    ELSE
      PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
      INSERT INTO orders (order_number, quote_id, customer_id, order_date, status)
        VALUES ('SMK-OREP-R-' || v_suffix, v_quote, v_customer, CURRENT_DATE, 'confirmed') RETURNING id INTO v_order;
      IF (SELECT salesman_id FROM orders WHERE id = v_order) IS DISTINCT FROM v_rep THEN
        v_fails := v_fails || ' (R) a sale from a rolled-over booking did not record the original rep;';
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (R) the rollover failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;

  -- R2: an admin's booking with no rep, rolled over by rep 2 and converted by rep 2: the new quote and the sale stay
  --     blank, never the person rolling it over or converting it (Taha 30 Nov)
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  INSERT INTO quotes (quote_number, customer_id, created_by)
    VALUES ('SMK-OREP-QR2-' || v_suffix, v_customer, v_admin) RETURNING id INTO v_quote;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep2, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep2::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    v_res := rollover_quote_to_season(v_quote, COALESCE((SELECT season FROM quotes WHERE id = v_quote),
                                                         EXTRACT(YEAR FROM CURRENT_DATE)::int) + 1, v_rep2, 'smk-orep-r2-' || v_suffix);
    RESET ROLE;
    v_quote := (v_res ->> 'quote_id')::uuid;
    IF v_quote IS NULL OR (SELECT salesman_id FROM quotes WHERE id = v_quote) IS NOT NULL THEN
      v_fails := v_fails || ' (R2) an admin''s booking rolled over by a rep was given a rep;';
    ELSE
      INSERT INTO orders (order_number, quote_id, customer_id, order_date, status)
        VALUES ('SMK-OREP-R2-' || v_suffix, v_quote, v_customer, CURRENT_DATE, 'confirmed') RETURNING id INTO v_order;
      IF (SELECT salesman_id FROM orders WHERE id = v_order) IS NOT NULL THEN
        v_fails := v_fails || ' (R2) a sale from an admin''s rolled-over booking went to the rep who rolled it over;';
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (R2) the rollover failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;

  -- F: an over-draw's extra sale (draw-down's note, no quote link), written while rep 2 draws
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  INSERT INTO quotes (quote_number, customer_id, created_by)
    VALUES ('SMK-OREP-QF-' || v_suffix, v_customer, v_admin) RETURNING id INTO v_quote;
  INSERT INTO orders (order_number, quote_id, customer_id, order_date, status, salesman_id)
    VALUES ('SMK-OREP-F1-' || v_suffix, v_quote, v_customer, CURRENT_DATE, 'confirmed', v_rep);
  INSERT INTO orders (order_number, quote_id, customer_id, order_date, status)
    VALUES ('SMK-OREP-F2-' || v_suffix, v_quote, v_customer, CURRENT_DATE, 'confirmed');
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep2, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep2::text, true);
  INSERT INTO orders (order_number, customer_id, order_date, status, program_notes)
    VALUES ('SMK-OREP-F1X-' || v_suffix, v_customer, CURRENT_DATE, 'confirmed',
            'Taken over booking SMK-OREP-QF-' || v_suffix || ' (booking order SMK-OREP-F1-' || v_suffix || ')')
    RETURNING id INTO v_order;
  IF (SELECT salesman_id FROM orders WHERE id = v_order) IS DISTINCT FROM v_rep THEN
    v_fails := v_fails || ' (F) an over-draw''s extra sale did not record the booking''s rep;';
  END IF;
  INSERT INTO orders (order_number, customer_id, order_date, status, program_notes)
    VALUES ('SMK-OREP-F2X-' || v_suffix, v_customer, CURRENT_DATE, 'confirmed',
            'Taken over booking SMK-OREP-QF-' || v_suffix || ' (booking order SMK-OREP-F2-' || v_suffix || ')')
    RETURNING id INTO v_order;
  IF (SELECT salesman_id FROM orders WHERE id = v_order) IS NOT NULL THEN
    v_fails := v_fails || ' (F) the rep drawing a booking with no rep became the extra sale''s rep;';
  END IF;

  -- G: rep 1's Bill Split 50/50, delivered by the admin
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
    VALUES ('SMK-OREP-G-' || v_suffix, v_customer, CURRENT_DATE, 'confirmed', v_rep) RETURNING id INTO v_order;
  PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
  INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
    total_units_needed, total_price, quantity_delivered, quantity_remaining)
    VALUES (v_order, v_product.id, '[SMOKE] order rep G', 'gal', v_product.current_cost + 1, v_product.current_cost,
      10, (v_product.current_cost + 1) * 10, 0, 10) RETURNING id INTO v_line;
  PERFORM set_config('app.crx_below_cost_operation', '', true);
  INSERT INTO order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents, is_primary, sort_order)
    VALUES (v_order, v_customer, '[SMOKE] main', 50, 0, true, 1), (v_order, v_payer2, '[SMOKE] payer 2', 50, 0, false, 2);
  INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
    VALUES ('SMK-OREP-G-' || v_suffix, v_order, v_customer, 'scheduled', CURRENT_DATE, v_admin) RETURNING id INTO v_delivery;
  INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
    VALUES (v_delivery, v_line, v_product.id, 10, 'gal');
  PERFORM confirm_delivery(v_delivery, v_admin, 'smk-orep-confirm-' || v_suffix);
  PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', v_admin, NULL, NULL, NULL,
    'smk-orep-complete-' || v_suffix, NULL, 'no_proof', 'Rolled-back smoke; order rep');
  SELECT id INTO v_inv1 FROM invoices WHERE order_id = v_order AND customer_id = v_customer AND status NOT IN ('voided', 'cancelled');
  SELECT id INTO v_inv2 FROM invoices WHERE order_id = v_order AND customer_id = v_payer2 AND status NOT IN ('voided', 'cancelled');
  IF v_inv1 IS NULL OR v_inv2 IS NULL THEN
    RAISE EXCEPTION 'SMOKE_FAIL order rep: (G) the delivery did not draft two payer invoices';
  END IF;
  IF (SELECT salesman_id FROM invoices WHERE id = v_inv1) IS DISTINCT FROM v_rep THEN
    v_fails := v_fails || ' (G) the main customer''s draft did not carry the sale''s rep;';
  END IF;
  -- The admin moves payer 2's draft to rep 2, and saves the main draft naming rep 2, through save_invoice.
  FOREACH v_quote IN ARRAY ARRAY[v_inv2, v_inv1] LOOP
    SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type, 'status', i.status,
             'season', i.season, 'salesman_id', v_rep2, 'invoice_date', i.invoice_date, 'payment_terms', i.payment_terms,
             'header_notes', i.header_notes, 'footer_notes', i.footer_notes)
      INTO v_header FROM invoices i WHERE i.id = v_quote;
    SELECT jsonb_agg(jsonb_build_object('id', it.id, 'order_item_id', it.order_item_id, 'product_id', it.product_id,
             'description', it.description, 'quantity', it.quantity, 'unit_price_cents', it.unit_price_cents,
             'extended_cents', it.extended_cents, 'cost_cents', it.cost_cents, 'sort_order', it.sort_order,
             'unit_size', it.unit_size, 'notes', it.notes, 'charge_type', it.charge_type, 'vendor', it.vendor) ORDER BY it.sort_order)
      INTO v_items FROM invoice_items it WHERE it.invoice_id = v_quote;
    BEGIN
      PERFORM save_invoice(v_header, v_items, 'smk-orep-save-' || v_quote || '-' || v_suffix);
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || ' (G) saving a draft with another rep was refused: ' || SQLERRM || ';';
    END;
  END LOOP;
  IF (SELECT salesman_id FROM invoices WHERE id = v_inv2) IS DISTINCT FROM v_rep2 THEN
    v_fails := v_fails || ' (G) payer 2''s draft did not keep its own rep;';
  END IF;
  IF (SELECT salesman_id FROM invoices WHERE id = v_inv1) IS DISTINCT FROM v_rep THEN
    v_fails := v_fails || ' (G) the main customer''s draft left the sale''s rep;';
  END IF;

  -- FS: a field-split sale (its field billed 100% to the main customer), drafted before it had a rep, then given rep 1:
  --     its draft keeps its own rep when the admin saves it with rep 2 (Taha 30 Nov), unlike the Bill Split main draft
  --     above. save_invoice refuses to edit a governed field-split draft at all (SPLIT_INVOICE_EDIT_REQUIRES_REISSUE),
  --     which is fine: either way the rep doesn't move.
  INSERT INTO orders (order_number, customer_id, order_date, status)
    VALUES ('SMK-OREP-FS-' || v_suffix, v_customer, CURRENT_DATE, 'confirmed') RETURNING id INTO v_order_fs;
  PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
  INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
    total_units_needed, total_price, quantity_delivered, quantity_remaining)
    VALUES (v_order_fs, v_product.id, '[SMOKE] order rep FS', 'gal', v_product.current_cost + 1, v_product.current_cost,
      10, (v_product.current_cost + 1) * 10, 0, 10) RETURNING id INTO v_line;
  PERFORM set_config('app.crx_below_cost_operation', '', true);
  INSERT INTO fields (customer_id, field_name, total_acres)
    VALUES (v_customer, '[SMOKE] order rep field ' || v_suffix, 100) RETURNING id INTO v_field;
  INSERT INTO field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES (v_field, v_customer, 100, true);
  INSERT INTO order_item_field_allocations (order_item_id, field_id, acres) VALUES (v_line, v_field, 100);
  INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
    VALUES ('SMK-OREP-FS-' || v_suffix, v_order_fs, v_customer, 'scheduled', CURRENT_DATE, v_admin) RETURNING id INTO v_delivery;
  INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
    VALUES (v_delivery, v_line, v_product.id, 10, 'gal');
  PERFORM confirm_delivery(v_delivery, v_admin, 'smk-orep-confirm-fs-' || v_suffix);
  PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', v_admin, NULL, NULL, NULL,
    'smk-orep-complete-fs-' || v_suffix, NULL, 'no_proof', 'Rolled-back smoke; order rep FS');
  IF NOT EXISTS (SELECT 1 FROM invoices WHERE order_id = v_order_fs AND status = 'draft' AND deleted_at IS NULL) THEN
    PERFORM create_split_invoices_from_order(v_order_fs, v_admin, 'chemical_sale', 'smk-orep-fs-split-' || v_suffix);
  END IF;
  SELECT i.id INTO v_inv1 FROM invoices i JOIN split_invoice_provenance sip ON sip.invoice_id = i.id
   WHERE i.order_id = v_order_fs AND i.customer_id = v_customer AND i.status = 'draft' AND i.deleted_at IS NULL;
  IF v_inv1 IS NULL THEN
    v_fails := v_fails || ' (FS) the field split drafted no governed invoice;';
  ELSE
    UPDATE orders SET salesman_id = v_rep WHERE id = v_order_fs;
    v_err := COALESCE((SELECT salesman_id::text FROM invoices WHERE id = v_inv1), 'blank');
    IF v_err = v_rep::text THEN
      v_fails := v_fails || ' (FS) setup: the draft already carried rep 1;';
    END IF;
    SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type, 'status', i.status,
             'season', i.season, 'salesman_id', v_rep2, 'invoice_date', i.invoice_date, 'payment_terms', i.payment_terms,
             'header_notes', i.header_notes, 'footer_notes', i.footer_notes)
      INTO v_header FROM invoices i WHERE i.id = v_inv1;
    SELECT jsonb_agg(jsonb_build_object('id', it.id, 'order_item_id', it.order_item_id, 'product_id', it.product_id,
             'description', it.description, 'quantity', it.quantity, 'unit_price_cents', it.unit_price_cents,
             'extended_cents', it.extended_cents, 'cost_cents', it.cost_cents, 'sort_order', it.sort_order,
             'unit_size', it.unit_size, 'notes', it.notes, 'charge_type', it.charge_type, 'vendor', it.vendor) ORDER BY it.sort_order)
      INTO v_items FROM invoice_items it WHERE it.invoice_id = v_inv1;
    BEGIN
      PERFORM save_invoice(v_header, v_items, 'smk-orep-fs-save-' || v_suffix);
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'SPLIT_INVOICE_EDIT_REQUIRES_REISSUE%' THEN
        v_fails := v_fails || ' (FS) saving the field-split draft failed: ' || SQLERRM || ';';
      END IF;
    END;
    IF COALESCE((SELECT salesman_id::text FROM invoices WHERE id = v_inv1), 'blank') NOT IN (v_err, v_rep2::text) THEN
      v_fails := v_fails || ' (FS) a field-split draft took the sale''s rep;';
    END IF;
  END IF;

  -- D: a Bill Split sale with an open draft can't change its rep (Taha 30 Nov: void the drafts first)
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_err := NULL;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_order_salesman(v_order, v_rep2, (SELECT row_version FROM orders WHERE id = v_order), 'smk-orep-d0-' || v_suffix);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE 'ORDER_REP_DRAFTS_OPEN%' THEN
    v_fails := v_fails || ' (D) a Bill Split sale with a draft changed its rep: ' || COALESCE(v_err, 'it worked') || ';';
  END IF;

  -- H: a plain sale's draft follows a rep change (an over-the-counter sale: one customer, no split)
  INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
    VALUES ('SMK-OREP-H-' || v_suffix, v_customer, CURRENT_DATE, 'confirmed', v_rep) RETURNING id INTO v_order;
  PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
  INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
    total_units_needed, total_price, quantity_delivered, quantity_remaining)
    VALUES (v_order, v_product.id, '[SMOKE] order rep H', 'gal', v_product.current_cost + 1, v_product.current_cost,
      10, (v_product.current_cost + 1) * 10, 0, 10) RETURNING id INTO v_line;
  PERFORM set_config('app.crx_below_cost_operation', '', true);
  INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
    VALUES ('SMK-OREP-H-' || v_suffix, v_order, v_customer, 'scheduled', CURRENT_DATE, v_admin) RETURNING id INTO v_delivery;
  INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
    VALUES (v_delivery, v_line, v_product.id, 10, 'gal');
  PERFORM confirm_delivery(v_delivery, v_admin, 'smk-orep-confirm-h-' || v_suffix);
  PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', v_admin, NULL, NULL, NULL,
    'smk-orep-complete-h-' || v_suffix, NULL, 'no_proof', 'Rolled-back smoke; order rep H');
  SELECT id INTO v_inv1 FROM invoices WHERE order_id = v_order AND status = 'draft' AND deleted_at IS NULL;
  IF v_inv1 IS NULL OR (SELECT salesman_id FROM invoices WHERE id = v_inv1) IS DISTINCT FROM v_rep THEN
    v_fails := v_fails || ' (H) a plain sale''s draft did not carry the sale''s rep;';
  END IF;
  -- the office can't change or clear the rep while the draft is open (Taha 30 Nov, option a), and nothing moves
  FOREACH v_quote IN ARRAY ARRAY[v_rep2, NULL] LOOP
    v_err := NULL;
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM set_order_salesman(v_order, v_quote, (SELECT row_version FROM orders WHERE id = v_order), 'smk-orep-h1-' || COALESCE(v_quote::text, 'none') || '-' || v_suffix);
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    RESET ROLE;
    IF v_err IS NULL OR v_err NOT LIKE 'ORDER_REP_DRAFTS_OPEN%' THEN
      v_fails := v_fails || format(' (H) a rep change to %s with a draft open was not refused: %s;', COALESCE(v_quote::text, 'no rep'), COALESCE(v_err, 'it worked'));
    END IF;
  END LOOP;
  IF (SELECT salesman_id FROM orders WHERE id = v_order) IS DISTINCT FROM v_rep
     OR (SELECT salesman_id FROM invoices WHERE id = v_inv1) IS DISTINCT FROM v_rep THEN
    v_fails := v_fails || ' (H) a refused rep change still moved the sale or its draft;';
  END IF;
  -- once billed, the rep can't change either
  BEGIN
    PERFORM post_invoice(v_inv1, _invoice_post_version(v_inv1), 'smk-orep-h-post-' || v_suffix);
    IF (SELECT status FROM invoices WHERE id = v_inv1) <> 'posted' OR (SELECT salesman_id FROM invoices WHERE id = v_inv1) IS DISTINCT FROM v_rep THEN
      v_fails := v_fails || ' (H) the draft was not posted with the sale''s rep;';
    END IF;
    v_err := NULL;
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM set_order_salesman(v_order, v_rep2, (SELECT row_version FROM orders WHERE id = v_order), 'smk-orep-h2-' || v_suffix);
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    RESET ROLE;
    IF v_err IS NULL OR v_err NOT LIKE 'ORDER_REP_BILLED%' THEN
      v_fails := v_fails || ' (H) a billed sale changed its rep: ' || COALESCE(v_err, 'it worked') || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (H) posting the plain sale''s draft failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;

  -- D: the office sets and clears a sale's rep (B's blank sale)
  v_order := v_order_b;
  UPDATE orders SET updated_at = now() - interval '1 day' WHERE id = v_order;
  v_ver := (SELECT row_version FROM orders WHERE id = v_order);
  BEGIN
    SET LOCAL ROLE authenticated;
    v_res := set_order_salesman(v_order, v_rep, v_ver, 'smk-orep-d1-' || v_suffix);
    RESET ROLE;
    IF (SELECT salesman_id FROM orders WHERE id = v_order) IS DISTINCT FROM v_rep OR (v_res ->> 'changed')::boolean IS NOT TRUE
       OR (SELECT updated_at FROM orders WHERE id = v_order) < now() - interval '1 hour' THEN
      v_fails := v_fails || ' (D) the admin could not set the rep (or updated_at did not move);';
    END IF;
    IF (v_res ->> 'row_version')::bigint IS DISTINCT FROM (SELECT row_version FROM orders WHERE id = v_order)
       OR (v_res ->> 'row_version')::bigint <= v_ver THEN
      v_fails := v_fails || format(' (D) the setter did not return the sale''s new row_version: %s;', v_res);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (D) setting the rep failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;
  BEGIN  -- the same key and request again repeats the answer
    SET LOCAL ROLE authenticated;
    v_res := set_order_salesman(v_order, v_rep, v_ver, 'smk-orep-d1-' || v_suffix);
    RESET ROLE;
    IF (v_res ->> 'changed')::boolean IS NOT TRUE
       OR (v_res ->> 'row_version')::bigint IS DISTINCT FROM (SELECT row_version FROM orders WHERE id = v_order) THEN
      v_fails := v_fails || ' (D) a replay did not repeat its first answer;';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (D) a replay failed: ' || SQLERRM || ';';
  END;
  RESET ROLE;
  v_err := NULL;
  BEGIN  -- the same key with another rep is refused, not replayed
    SET LOCAL ROLE authenticated;
    PERFORM set_order_salesman(v_order, v_rep2, v_ver, 'smk-orep-d1-' || v_suffix);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE '%IDEMPOTENCY%' THEN
    v_fails := v_fails || ' (D) the same key with another rep was not refused: ' || COALESCE(v_err, 'it worked') || ';';
  END IF;
  v_err := NULL;
  BEGIN  -- a screen opened before that change (the old row_version) is refused, not applied (Taha 30 Nov)
    SET LOCAL ROLE authenticated;
    PERFORM set_order_salesman(v_order, v_rep2, v_ver, 'smk-orep-dstale-' || v_suffix);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE 'ORDER_REP_STALE%' OR (SELECT salesman_id FROM orders WHERE id = v_order) IS DISTINCT FROM v_rep THEN
    v_fails := v_fails || ' (D) a stale screen overwrote the rep: ' || COALESCE(v_err, 'it worked') || ';';
  END IF;
  v_err := NULL;
  BEGIN  -- an admin isn't a sales rep
    SET LOCAL ROLE authenticated;
    PERFORM set_order_salesman(v_order, v_admin, (SELECT row_version FROM orders WHERE id = v_order), 'smk-orep-d2-' || v_suffix);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE 'ORDER_REP_NOT_A_REP%' THEN
    v_fails := v_fails || ' (D) a non-rep was accepted as a sale''s rep: ' || COALESCE(v_err, 'it worked') || ';';
  END IF;
  BEGIN
    SET LOCAL ROLE authenticated;
    v_res := set_order_salesman(v_order, NULL, (SELECT row_version FROM orders WHERE id = v_order), 'smk-orep-d3-' || v_suffix);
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
    PERFORM set_order_salesman(v_order, v_rep, (SELECT row_version FROM orders WHERE id = v_order), 'smk-orep-d4-' || v_suffix);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE 'ORDER_REP_ADMIN_ONLY%' THEN
    v_fails := v_fails || ' (D) a rep could change a sale''s rep: ' || COALESCE(v_err, 'it worked') || ';';
  END IF;
  -- a cancelled sale can't change its rep (fixture: cancelled directly, under the override cancel_order itself uses)
  PERFORM set_config('app.admin_override', 'true', true);
  UPDATE orders SET status = 'cancelled' WHERE id = v_order;
  PERFORM set_config('app.admin_override', 'false', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_err := NULL;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_order_salesman(v_order, v_rep, (SELECT row_version FROM orders WHERE id = v_order), 'smk-orep-d5-' || v_suffix);
    RESET ROLE;
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err IS NULL OR v_err NOT LIKE 'ORDER_REP_ORDER_CLOSED%' THEN
    v_fails := v_fails || ' (D) a cancelled sale changed its rep: ' || COALESCE(v_err, 'it worked') || ';';
  END IF;

  -- E
  IF has_function_privilege('anon', 'public.set_order_salesman(uuid,uuid,bigint,text)', 'EXECUTE') THEN
    v_fails := v_fails || ' (E) the anonymous role can call set_order_salesman;';
  END IF;

  IF v_fails <> '' THEN
    RAISE EXCEPTION 'SMOKE_FAIL order rep:%', v_fails;
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK order rep: a rep''s New Order records the rep, a sale from a quote records the quote''s rep (never the converter), an over-draw keeps the booking''s rep, the main customer''s draft follows the sale while a payer''s keeps its own, and only an admin sets or clears a sale''s rep (audited, replay-safe, active reps only, not on a cancelled sale)';
END
$smoke$;
