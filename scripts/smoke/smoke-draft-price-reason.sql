-- ============================================================================
-- ROLLED-BACK smoke: a draft invoice price change needs a reason, is logged, and is judged on the kept cost
-- ----------------------------------------------------------------------------
-- Migration 20270416180000_draft_price_change_needs_reason (decisions 8 + 15; Mason, 2026-11-22: "the screen shows
-- the booked/order price beside it and requires a short reason when they differ; who, old, new and why are logged.
-- Below-cost still needs an admin"; 2026-11-23: "A logged reason is enough, up or down").
-- A rep books Herbicide (cost $36.47) 10 gal at $40.00 and Adjuvant (cost $5.00) 20 gal at $8.00; an admin converts
-- the booking and delivers it; Herbicide's catalog cost then rises to $41.47. The delivery's draft invoice bills
-- Herbicide at $40.00 with the kept cost $36.47.
--   A  The rep raises Herbicide to $42.00 with no reason: refused PRICE_CHANGE_REASON_REQUIRED, no cost in it
--   B  The rep raises it to $41.00 (above the order price, under today's $41.47) with a reason: saved; one
--      financial_audit_log row (the rep, 4000 -> 4100, booked 4000, the reason); the line keeps its order line and
--      $36.47 cost
--   C  The rep lowers it to $39.00 with a reason (above the kept $36.47): saved and logged
--   D  The rep lowers it to $35.00 with a reason: BELOW_COST_ADMIN_REQUIRED, no cost shown, nothing written
--   E  A note-only re-save of the $39.00 draft: saved, no reason asked, no new log row
--   F  An older screen (no loaded price) raises it to $43.00 with a reason: INVOICE_SCREEN_OUT_OF_DATE, nothing written
--   Each price change sends the price the line had when the screen loaded (loaded_price_cents), as the screen does.
--
-- HOW TO RUN: execute this whole file as ONE statement (Supabase MCP execute_sql).
-- It ALWAYS ends with RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so every fixture is rolled back. Any other error text
-- is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_driver uuid;
  v_c1 uuid;
  v_p1 uuid;
  v_p2 uuid;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_res jsonb;
  v_price_res jsonb;
  v_q uuid;
  v_order uuid;
  v_del uuid := gen_random_uuid();
  v_inv uuid;
  v_hdr jsonb;
  v_items jsonb;
  v_herb_item jsonb;
  v_others jsonb;
  v_herb uuid;
  v_logs int;
  v_fails text := '';
BEGIN
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_driver FROM profiles WHERE role = 'driver' AND is_active = true ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL OR v_driver IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin, sales rep and driver';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  INSERT INTO customers (farm_name) VALUES ('[SMOKE] D815 Farm ' || v_suffix) RETURNING id INTO v_c1;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
    VALUES ('[SMOKE] D815 Herbicide ' || v_suffix, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p1;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
    VALUES ('[SMOKE] D815 Adjuvant ' || v_suffix, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p2;
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
    VALUES (v_p1, 'Main Warehouse', 1000, 0, 'Gal'), (v_p2, 'Main Warehouse', 1000, 0, 'Gal');
  v_price_res := preview_product_pricing_changes('product_page', NULL,
    jsonb_build_array(
      jsonb_build_object('product_id', v_p1, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p1),
        'pricing_mode', 'margin_driven', 'new_cost', '36.47', 'tier1_margin_percent', '20', 'tier2_margin_percent', '25',
        'tier3_margin_percent', '30', 'change_reason', 'Rollback smoke D815 fixture setup'),
      jsonb_build_object('product_id', v_p2, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p2),
        'pricing_mode', 'margin_driven', 'new_cost', '5.00', 'tier1_margin_percent', '20', 'tier2_margin_percent', '25',
        'tier3_margin_percent', '30', 'change_reason', 'Rollback smoke D815 fixture setup')),
    v_admin, 'smk-d815-price-preview-' || v_suffix);
  PERFORM apply_product_pricing_change_set((v_price_res->>'change_set_id')::uuid,
    v_price_res->>'request_fingerprint', v_admin, 'smk-d815-price-apply-' || v_suffix);

  -- The rep books both lines and sends the booking; the admin converts it to an order.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  v_res := save_quote(NULL, jsonb_build_object(
      'quote_number', '[SMOKE] D815-' || v_suffix, 'customer_id', v_c1,
      'status', 'draft', 'tier', 1, 'commission_split',
      jsonb_build_object('splits', jsonb_build_array(jsonb_build_object('recipient', (SELECT full_name FROM profiles WHERE id = v_rep),
        'recipient_user_id', v_rep, 'percentage', 100)))),
    jsonb_build_array(jsonb_build_object('section_name', 'Products', 'sort_order', 0, 'items', jsonb_build_array(
      jsonb_build_object('id', null, 'client_key', '_k1', 'product_id', v_p1, 'sort_order', 0, 'notes', null,
        'calc_mode', 'units_direct', 'total_units_needed', 10, 'price_override', 40.00, 'price_per_unit', 40.00,
        'current_cost', 36.47, 'unit_size', 'gal', 'acres', 0),
      jsonb_build_object('id', null, 'client_key', '_k2', 'product_id', v_p2, 'sort_order', 1, 'notes', null,
        'calc_mode', 'units_direct', 'total_units_needed', 20, 'price_override', 8.00, 'price_per_unit', 8.00,
        'current_cost', 5.00, 'unit_size', 'gal', 'acres', 0)))),
    v_rep, 'smk-d815-save-' || v_suffix);
  v_q := (v_res->>'quote_id')::uuid;
  PERFORM create_quote_version(v_q, v_rep, 'presented', 'smk-d815-v1-' || v_suffix, (v_res->>'row_version')::bigint);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_res := convert_quote_to_order(v_q, v_admin, 'smk-d815-convert-' || v_suffix, (SELECT row_version FROM quotes WHERE id = v_q));
  v_order := (v_res->>'order_id')::uuid;

  -- Deliver everything; the completion drafts the delivery's invoice.
  INSERT INTO deliveries (id, delivery_number, order_id, customer_id, scheduled_date, status, created_by, assigned_driver)
    VALUES (v_del, 'SMK-D815-' || v_suffix, v_order, v_c1, CURRENT_DATE, 'scheduled', v_admin, v_driver);
  INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
    SELECT v_del, oi.id, oi.product_id, oi.quantity_remaining, 0, 'Gal' FROM order_items oi WHERE oi.order_id = v_order;
  PERFORM confirm_delivery(v_del, v_admin, 'smk-d815-start-' || v_suffix);
  PERFORM complete_delivery(p_delivery_id => v_del, p_signed_by => 'No proof — recorded by office', p_performed_by => v_admin,
    p_quantities => NULL, p_idempotency_key => 'smk-d815-done-' || v_suffix, p_evidence => 'no_proof',
    p_evidence_ref => 'Rollback smoke, no signature');
  SELECT id INTO v_inv FROM invoices WHERE delivery_id = v_del AND deleted_at IS NULL AND status = 'draft';
  SELECT id INTO v_herb FROM invoice_items WHERE invoice_id = v_inv AND product_id = v_p1;
  IF v_herb IS NULL OR (SELECT unit_price_cents::text || '/' || cost_cents::text FROM invoice_items WHERE id = v_herb) <> '4000/3647' THEN
    RAISE EXCEPTION 'SMOKE_SETUP: the draft does not bill Herbicide at $40.00 with the kept $36.47 cost';
  END IF;

  -- Herbicide's catalog cost rises to $41.47.
  v_price_res := preview_product_pricing_changes('product_page', NULL,
    jsonb_build_array(jsonb_build_object('product_id', v_p1, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p1),
      'pricing_mode', 'margin_driven', 'new_cost', '41.47',
      'tier1_margin_percent', '20', 'tier2_margin_percent', '25', 'tier3_margin_percent', '30',
      'change_reason', 'Rollback smoke D815 cost rise')),
    v_admin, 'smk-d815-rise-preview-' || v_suffix);
  PERFORM apply_product_pricing_change_set((v_price_res->>'change_set_id')::uuid,
    v_price_res->>'request_fingerprint', v_admin, 'smk-d815-rise-apply-' || v_suffix);

  SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type, 'status', i.status,
           'season', i.season, 'salesman_id', i.salesman_id, 'invoice_date', i.invoice_date,
           'payment_terms', i.payment_terms, 'header_notes', i.header_notes, 'footer_notes', i.footer_notes)
    INTO v_hdr FROM invoices i WHERE i.id = v_inv;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);

  -- The draft's lines as the screen sends them back: the Herbicide line (patched per step) and the others.
  SELECT jsonb_build_object('id', it.id, 'order_item_id', it.order_item_id, 'product_id', it.product_id,
           'description', it.description, 'quantity', it.quantity, 'unit_size', it.unit_size, 'sort_order', it.sort_order,
           'unit_price_cents', it.unit_price_cents, 'extended_cents', it.extended_cents, 'cost_cents', it.cost_cents)
    INTO v_herb_item FROM invoice_items it WHERE it.id = v_herb;
  SELECT jsonb_agg(jsonb_build_object('id', it.id, 'order_item_id', it.order_item_id, 'product_id', it.product_id,
           'description', it.description, 'quantity', it.quantity, 'unit_size', it.unit_size, 'sort_order', it.sort_order,
           'unit_price_cents', it.unit_price_cents, 'extended_cents', it.extended_cents, 'cost_cents', it.cost_cents)
           ORDER BY it.sort_order)
    INTO v_others FROM invoice_items it WHERE it.invoice_id = v_inv AND it.id <> v_herb;

  -- A: a raise with no reason.
  v_items := jsonb_build_array(v_herb_item || '{"unit_price_cents": 4200, "extended_cents": 42000, "loaded_price_cents": 4000}'::jsonb) || COALESCE(v_others, '[]'::jsonb);
  BEGIN
    PERFORM save_invoice(v_hdr, v_items, 'smk-d815-a-' || v_suffix);
    v_fails := v_fails || ' (A) a $42.00 raise saved with no reason;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'PRICE_CHANGE_REASON_REQUIRED:%' OR SQLERRM LIKE '%cost_cents%' OR SQLERRM LIKE '%3647%' THEN
      v_fails := v_fails || ' (A) refused with the wrong error: ' || COALESCE(left(SQLERRM, 80), '') || ';';
    END IF;
  END;

  -- B: $41.00 with a reason.
  v_items := jsonb_build_array(v_herb_item || '{"unit_price_cents": 4100, "extended_cents": 41000, "loaded_price_cents": 4000, "price_change_reason": "Smoke: volume price"}'::jsonb) || COALESCE(v_others, '[]'::jsonb);
  BEGIN
    PERFORM save_invoice(v_hdr, v_items, 'smk-d815-b-' || v_suffix);
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (B) a $41.00 raise with a reason was refused: ' || COALESCE(left(SQLERRM, 80), '') || ';';
  END;
  IF (SELECT unit_price_cents::text || '/' || cost_cents::text || '/' || (order_item_id IS NOT NULL)::text
        FROM invoice_items WHERE id = v_herb) IS DISTINCT FROM '4100/3647/true' THEN
    v_fails := v_fails || ' (B) the line is not $41.00 on its order line at the kept $36.47;';
  END IF;
  SELECT count(*) INTO v_logs FROM financial_audit_log l
   WHERE l.entity_id = v_inv AND l.operation_type = 'invoice_updated' AND l.new_values->>'kind' = 'price_change'
     AND l.actor_user_id = v_rep AND (l.old_values->>'unit_price_cents')::bigint = 4000
     AND (l.new_values->>'unit_price_cents')::bigint = 4100 AND (l.new_values->>'booked_price_cents')::bigint = 4000
     AND l.new_values->>'reason' = 'Smoke: volume price';
  IF v_logs <> 1 THEN
    v_fails := v_fails || ' (B) the change was not logged once with who, old, new, booked and why;';
  END IF;

  -- C: $39.00 with a reason (above the kept $36.47).
  v_items := jsonb_build_array(v_herb_item || '{"unit_price_cents": 3900, "extended_cents": 39000, "loaded_price_cents": 4100, "price_change_reason": "Smoke: damaged jugs"}'::jsonb) || COALESCE(v_others, '[]'::jsonb);
  BEGIN
    PERFORM save_invoice(v_hdr, v_items, 'smk-d815-c-' || v_suffix);
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (C) a $39.00 price above the kept cost was refused: ' || COALESCE(left(SQLERRM, 80), '') || ';';
  END;
  IF (SELECT count(*) FROM financial_audit_log WHERE entity_id = v_inv AND new_values->>'kind' = 'price_change') <> 2 THEN
    v_fails := v_fails || ' (C) the $39.00 change was not logged;';
  END IF;

  -- D: $35.00 with a reason (under the kept $36.47).
  v_items := jsonb_build_array(v_herb_item || '{"unit_price_cents": 3500, "extended_cents": 35000, "loaded_price_cents": 3900, "price_change_reason": "Smoke: competitor"}'::jsonb) || COALESCE(v_others, '[]'::jsonb);
  BEGIN
    PERFORM save_invoice(v_hdr, v_items, 'smk-d815-d-' || v_suffix);
    v_fails := v_fails || ' (D) a $35.00 price under the kept cost was saved by the rep;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'BELOW_COST_ADMIN_REQUIRED:%' OR SQLERRM LIKE '%locked_unit_cost_cents%' THEN
      v_fails := v_fails || ' (D) refused with the wrong error: ' || COALESCE(left(SQLERRM, 80), '') || ';';
    END IF;
  END;

  -- E: a note-only re-save of the $39.00 draft.
  -- The draft as saved now, every line with a note.
  SELECT jsonb_agg(jsonb_build_object('id', it.id, 'order_item_id', it.order_item_id, 'product_id', it.product_id,
           'description', it.description, 'quantity', it.quantity, 'unit_size', it.unit_size, 'sort_order', it.sort_order,
           'unit_price_cents', it.unit_price_cents, 'extended_cents', it.extended_cents, 'cost_cents', it.cost_cents,
           'notes', 'Smoke note') ORDER BY it.sort_order)
    INTO v_items FROM invoice_items it WHERE it.invoice_id = v_inv;
  BEGIN
    PERFORM save_invoice(v_hdr, v_items, 'smk-d815-e-' || v_suffix);
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (E) a note-only re-save was refused: ' || COALESCE(left(SQLERRM, 80), '') || ';';
  END;
  IF (SELECT count(*) FROM financial_audit_log WHERE entity_id = v_inv AND new_values->>'kind' = 'price_change') <> 2 THEN
    v_fails := v_fails || ' (E) a note-only re-save wrote a price log row;';
  END IF;

  -- F: an older screen sends no loaded price (Sol r2 HIGH 6).
  v_items := jsonb_build_array(v_herb_item || '{"unit_price_cents": 4300, "extended_cents": 43000, "price_change_reason": "Smoke: old tab"}'::jsonb) || COALESCE(v_others, '[]'::jsonb);
  BEGIN
    PERFORM save_invoice(v_hdr, v_items, 'smk-d815-f-' || v_suffix);
    v_fails := v_fails || ' (F) a price change from an older screen was saved;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'INVOICE_SCREEN_OUT_OF_DATE:%' THEN
      v_fails := v_fails || ' (F) refused with the wrong error: ' || COALESCE(left(SQLERRM, 80), '') || ';';
    END IF;
  END;
  IF (SELECT unit_price_cents FROM invoice_items WHERE invoice_id = v_inv AND order_item_id IS NOT NULL
        AND product_id = (v_herb_item->>'product_id')::uuid) <> 3900 THEN
    v_fails := v_fails || ' (F) the older screen changed the price;';
  END IF;

  IF v_fails <> '' THEN
    RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails;
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: a draft price change needs a reason, is logged and is judged on the kept cost (d8/15)';
END
$smoke$;
