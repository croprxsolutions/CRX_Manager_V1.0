-- ============================================================================
-- ROLLED-BACK smoke: the same unit spelled differently on the order line and on its posted invoice line (Gal / gal)
-- is one unit in the return path (known issue 2026-12-15-return-unit-case); a different unit is still refused.
--   U1  order line 'Gal', invoice line 'gal': the preview (get_return_line_sources) lists the billed line.
--   U2  a return of 2 of that line is created, received and credited at the invoice line's price (not the order's), and
--       the credit line names the invoice line.
--   U3  over-credit limits hold: a pick of more than the line billed is refused; after crediting 4 of 5 a return of 2
--       is refused or priced no higher than the 1 unit left, and total credits never pass what was billed.
--   U4  billed as ' GAL' against an order line 'Gal': matches the same way.
--   U5  a different unit (order line 'Gal', invoice line 'qt'): no billed line is listed and a pick of that line is
--       refused.
--   U7  one order line billed under two spellings at one cost: a restocked return of all of it is credited with its cost reversal.
--   U8  both spelled alike: credited exactly as before.
--   U9  an old credit naming no line, written under the other spelling, still counts: the rest credits what is left.
--   U6  the helper: Gal/gal/GAL/gallons/gl match; gal/qt, oz/fl oz, gal/ea, gal/ac vs gal, blank vs ea, NULL vs ea do not.
-- HOW TO RUN: execute this whole file as ONE statement in a container (the prover does). It ALWAYS ends with an
-- exception, so every fixture is rolled back: SMOKE_PASS_ROLLBACK when every case passes, SMOKE_FAIL otherwise.
-- CONTAINER ONLY: it delivers, invoices and credits.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_customer uuid;
  v_payer uuid;
  v_product public.products%ROWTYPE;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_order uuid;
  v_inv uuid;
  v_inv_b uuid;
  v_line_a uuid;
  v_line_b uuid;
  v_ret uuid;
  v_ret2 uuid;
  v_credit bigint;
  v_credit2 bigint;
  v_want bigint;
  v_stock numeric;
  v_txt text;
  v_fails text := '';
BEGIN
  IF to_regclass('public.billing_m4_switch') IS NOT NULL THEN UPDATE public.billing_m4_switch SET enabled = true; END IF;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_customer FROM customers WHERE is_active = true ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_payer FROM customers WHERE is_active = true AND id <> v_customer ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL OR v_customer IS NULL OR v_payer IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin and two active customers';
  END IF;

  EXECUTE $f$
    -- An order of p_qty at p_price, nothing delivered yet.
    CREATE FUNCTION pg_temp.a2_order(p_admin uuid, p_product uuid, p_cost numeric, p_customer uuid, p_price numeric,
      p_qty numeric, p_tag text, p_unit text DEFAULT 'gal') RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_order uuid;
    BEGIN
      INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
        VALUES ('SMK-A2-' || p_tag, p_customer, CURRENT_DATE, 'confirmed', p_admin) RETURNING id INTO v_order;
      PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
      INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
        total_units_needed, total_price, quantity_delivered, quantity_remaining)
        VALUES (v_order, p_product, '[SMOKE] A2 line', p_unit, p_price, p_cost, p_qty, p_price * p_qty, 0, p_qty);
      PERFORM set_config('app.crx_below_cost_operation', '', true);
      RETURN v_order;
    END $b$;
    -- The order line's price moves (between deliveries, or after billing).
    CREATE FUNCTION pg_temp.a2_price(p_order uuid, p_price numeric) RETURNS void LANGUAGE sql AS $b$
      UPDATE order_items SET price_per_unit = p_price, total_price = p_price * total_units_needed WHERE order_id = p_order $b$;
    -- Deliver p_qty of the order's line; returns its sale invoice (a draft), or NULL for a split order.
    CREATE FUNCTION pg_temp.a2_deliver(p_admin uuid, p_order uuid, p_customer uuid, p_qty numeric, p_tag text, p_unit text DEFAULT 'gal')
    RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_delivery uuid;
    BEGIN
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        VALUES ('SMK-A2-' || p_tag, p_order, p_customer, 'scheduled', CURRENT_DATE, p_admin) RETURNING id INTO v_delivery;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_delivery, oi.id, oi.product_id, p_qty, p_unit FROM order_items oi WHERE oi.order_id = p_order;
      PERFORM confirm_delivery(v_delivery, p_admin, 'smk-a2-confirm-' || p_tag);
      PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', p_admin, NULL, NULL, NULL,
        'smk-a2-complete-' || p_tag, NULL, 'no_proof', 'Rolled-back smoke; return unit spelling');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      IF EXISTS (SELECT 1 FROM orders o WHERE o.id = p_order
                  AND EXISTS (SELECT 1 FROM order_item_field_allocations f JOIN order_items oi ON oi.id = f.order_item_id
                               WHERE oi.order_id = o.id)) THEN
        RETURN NULL;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM invoices WHERE delivery_id = v_delivery AND invoice_type <> 'credit_memo') THEN
        PERFORM create_invoice_for_unbilled_delivery(v_delivery, p_admin, 'smk-a2-invoice-' || p_tag);
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      END IF;
      RETURN (SELECT id FROM invoices WHERE delivery_id = v_delivery AND invoice_type <> 'credit_memo');
    END $b$;
    CREATE FUNCTION pg_temp.a2_post(p_invoice uuid, p_tag text) RETURNS void LANGUAGE plpgsql AS $b$
    BEGIN
      PERFORM post_invoice(p_invoice, _invoice_post_version(p_invoice), 'smk-a2-post-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END $b$;
    -- A return of p_qty of the order's one line (p_extra merged into the item), approved.
    CREATE FUNCTION pg_temp.a2_return(p_admin uuid, p_customer uuid, p_order uuid, p_qty numeric, p_tag text,
      p_extra jsonb DEFAULT '{}'::jsonb) RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_ret uuid;
    BEGIN
      v_ret := (create_return(jsonb_build_object('customer_id', p_customer, 'order_id', p_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', p_qty, 'condition', 'unopened', 'restock', false)
                          || p_extra)
           FROM order_items oi WHERE oi.order_id = p_order),
        'smk-a2-ret-' || p_tag) ->> 'return_id')::uuid;
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM approve_return(v_ret, p_admin, 'smk-a2-ap-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      RETURN v_ret;
    END $b$;
    -- Receive and credit a return; returns the credit in cents (positive).
    CREATE FUNCTION pg_temp.a2_settle(p_admin uuid, p_ret uuid, p_tag text) RETURNS bigint LANGUAGE plpgsql AS $b$
    BEGIN
      PERFORM receive_return(p_ret, p_admin, 'smk-a2-rc-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM issue_return_credit(p_ret, p_admin, 'smk-a2-ic-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      RETURN (SELECT abs(i.total_amount_cents) FROM returns r JOIN invoices i ON i.id = r.credit_invoice_id WHERE r.id = p_ret);
    END $b$;
    -- The posted sale line of an invoice for the order's line.
    CREATE FUNCTION pg_temp.a2_line(p_invoice uuid) RETURNS uuid LANGUAGE sql AS $b$
      SELECT ii.id FROM invoice_items ii WHERE ii.invoice_id = p_invoice AND ii.product_id IS NOT NULL
         AND ii.charge_type IS NULL AND ii.quantity > 0 ORDER BY ii.created_at, ii.id LIMIT 1 $b$;
    -- A return's credit lines as "source line id:cents" (cents negative), ordered by source line id (stable).
    CREATE FUNCTION pg_temp.a2_credit_lines(p_ret uuid) RETURNS text LANGUAGE sql AS $b$
      SELECT string_agg(coalesce(ii.return_credit_source_item_id::text, 'none') || ':' || ii.extended_cents, ','
                        ORDER BY ii.return_credit_source_item_id::text, ii.extended_cents)
        FROM returns r JOIN invoice_items ii ON ii.invoice_id = r.credit_invoice_id
       WHERE r.id = p_ret AND ii.quantity < 0 $b$;
    -- fixture only: an approved return line as code before A2 wrote it (no invoice lines recorded)
    CREATE FUNCTION pg_temp.a2_legacy_return(p_admin uuid, p_customer uuid, p_order uuid, p_qty numeric, p_unit_cents bigint,
      p_priced_from text) RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_ret uuid;
    BEGIN
      INSERT INTO returns (return_number, customer_id, order_id, reason, requested_by, status, approved_by, approved_at)
        VALUES (next_return_number(), p_customer, p_order, 'other', p_admin, 'approved', p_admin, now()) RETURNING id INTO v_ret;
      INSERT INTO return_items (return_id, order_item_id, product_id, product_name, quantity, unit, unit_price_cents,
          extended_cents, condition, restock, sort_order, priced_from)
        SELECT v_ret, oi.id, oi.product_id, oi.product_name, p_qty, coalesce(oi.unit_size, 'ea'), p_unit_cents,
               round(p_qty * p_unit_cents)::bigint, 'unopened', false, 0, p_priced_from
          FROM order_items oi WHERE oi.order_id = p_order;
      RETURN v_ret;
    END $b$;
    -- A draft's one product line set to p_qty units (a short bill), through save_invoice.
    CREATE FUNCTION pg_temp.a2_short_bill(p_invoice uuid, p_qty numeric, p_tag text) RETURNS void LANGUAGE plpgsql AS $b$
    BEGIN
      PERFORM save_invoice(
        (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = p_invoice),
        (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
            'description', ii.description, 'quantity', p_qty, 'unit_price_cents', ii.unit_price_cents,
            'extended_cents', round(p_qty * ii.unit_price_cents)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
           FROM invoice_items ii WHERE ii.invoice_id = p_invoice AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
        'smk-a2-short-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END $b$;
    CREATE FUNCTION pg_temp.a2_delivery_of(p_invoice uuid) RETURNS uuid LANGUAGE sql AS $b$
      SELECT delivery_id FROM invoices WHERE id = p_invoice $b$;
    CREATE FUNCTION pg_temp.a2_stock(p_product uuid) RETURNS numeric LANGUAGE sql AS $b$
      SELECT coalesce(sum(quantity_available), 0) FROM inventory WHERE product_id = p_product $b$;
  $f$;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  -- The chain's own product: $24 cost (U7's figure), $30 every tier, priced the governed way, with stock.
  INSERT INTO products (product_name, product_form, inventory_unit, unit_size)
    VALUES ('[SMOKE] Unit Herbicide ' || v_suffix, 'liquid', 'Gal', 'Gal') RETURNING * INTO v_product;
  DECLARE v_pricing jsonb;
  BEGIN
    v_pricing := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_product.id, 'row_version', v_product.pricing_version, 'pricing_mode', 'price_driven',
      'new_cost', '24.00', 'tier1_price', '30.00', 'tier2_price', '30.00', 'tier3_price', '30.00')),
      v_admin, 'smk-unit-preview-' || v_suffix);
    IF v_pricing->>'status' IS DISTINCT FROM 'previewed'
       OR (v_pricing->>'apply_allowed')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'SMOKE_SETUP: governed cost preview refused: %', v_pricing;
    END IF;
    PERFORM apply_product_pricing_change_set((v_pricing->>'change_set_id')::uuid, v_pricing->>'request_fingerprint',
      v_admin, 'smk-unit-apply-' || v_suffix);
  END;
  SELECT * INTO v_product FROM products WHERE id = v_product.id;
  IF v_product.current_cost IS DISTINCT FROM 24::numeric THEN
    RAISE EXCEPTION 'SMOKE_SETUP: governed cost fixture was not applied';
  END IF;
  INSERT INTO inventory (product_id, location, unit_size, quantity_available)
    VALUES (v_product.id, 'Main Warehouse', 'Gal', 100000);

  UPDATE customers SET standing_discount_pct = 0 WHERE id IN (v_customer, v_payer);

  -- U1 + U2: order line 'Gal', delivered and billed as 'gal' at $46.80; the order price has since moved to $48.80.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, 'u1-' || v_suffix, 'Gal');
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 10, 'u1-' || v_suffix, 'gal');
    PERFORM pg_temp.a2_post(v_inv, 'u1-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 48.80);
    v_line_a := pg_temp.a2_line(v_inv);
    IF (SELECT unit_size FROM invoice_items WHERE id = v_line_a) IS DISTINCT FROM 'gal'
       OR (SELECT unit_size FROM order_items WHERE order_id = v_order) IS DISTINCT FROM 'Gal' THEN
      RAISE EXCEPTION 'U1 setup: the spellings are not Gal on the order and gal on the invoice';
    END IF;
    EXECUTE 'SELECT count(*)::text FROM get_return_line_sources($1, $2) WHERE NOT on_draft AND invoice_item_id = $3 AND lot_qty = 10'
      INTO v_txt USING v_order, v_customer, v_line_a;
    IF v_txt IS DISTINCT FROM '1' THEN
      v_fails := v_fails || format(' (U1) the preview lists %s billed lines of 10 for the invoice line, want 1;', v_txt);
    END IF;
    BEGIN
      v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 2, 'u2-' || v_suffix);
      v_credit := pg_temp.a2_settle(v_admin, v_ret, 'u2-' || v_suffix);
      v_txt := pg_temp.a2_credit_lines(v_ret);
      IF v_credit IS DISTINCT FROM 9360 OR v_txt IS DISTINCT FROM v_line_a::text || ':-9360' THEN
        v_fails := v_fails || format(' (U2) a return of 2 credited %s cents on lines [%s], want 9360 on the invoice line;', v_credit, v_txt);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (U2) the return of 2 failed: %s;', SQLERRM);
    END;
    -- U3: more than the line billed is refused; credits never pass what was billed.
    BEGIN
      v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 9, 'u3a-' || v_suffix,
        jsonb_build_object('source_invoice_item_id', v_line_a));
      v_fails := v_fails || ' (U3) a pick of 9 from a line with 8 left was accepted;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE '%RETURN_QUANTITY_EXCEEDS%' THEN
        v_fails := v_fails || format(' (U3) the over-pick was refused with [%s], want RETURN_QUANTITY_EXCEEDS_*;', SQLERRM);
      END IF;
    END;
    BEGIN
      v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 8, 'u3b-' || v_suffix);
      v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, 'u3b-' || v_suffix);
      IF v_credit2 IS DISTINCT FROM 37440 THEN
        v_fails := v_fails || format(' (U3) the last 8 credited %s cents, want 37440;', v_credit2);
      END IF;
      IF (SELECT coalesce(sum(-ii.extended_cents), 0) FROM invoice_items ii WHERE ii.return_credit_source_item_id = v_line_a AND ii.quantity < 0)
         > (SELECT extended_cents FROM invoice_items WHERE id = v_line_a) THEN
        v_fails := v_fails || ' (U3) credits on the line pass what it billed;';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (U3) the last 8 failed: %s;', SQLERRM);
    END;
    BEGIN
      PERFORM pg_temp.a2_return(v_admin, v_customer, v_order, 1, 'u3c-' || v_suffix);
      v_fails := v_fails || ' (U3) a return of 1 more than was ever billed was accepted;';
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (U1) setup failed: %s;', SQLERRM);
  END;

  -- U4: order line 'Gal', invoice line billed as ' GAL'.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 5, 'u4-' || v_suffix, 'Gal');
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, 'u4-' || v_suffix, ' GAL');
    PERFORM pg_temp.a2_post(v_inv, 'u4-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 2, 'u4-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, 'u4-' || v_suffix);
    IF v_credit IS DISTINCT FROM 9360 OR pg_temp.a2_credit_lines(v_ret) IS DISTINCT FROM pg_temp.a2_line(v_inv)::text || ':-9360' THEN
      v_fails := v_fails || format(' (U4) a return of 2 on a GALLONS line credited %s cents on [%s];', v_credit, pg_temp.a2_credit_lines(v_ret));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (U4) failed: %s;', SQLERRM);
  END;

  -- U5: order line 'Gal', invoice line 'qt': a different unit, never matched.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 5, 'u5-' || v_suffix, 'Gal');
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, 'u5-' || v_suffix, 'gal');
    UPDATE invoice_items SET unit_size = 'qt' WHERE invoice_id = v_inv AND product_id IS NOT NULL;
    PERFORM pg_temp.a2_post(v_inv, 'u5-' || v_suffix);
    v_line_a := pg_temp.a2_line(v_inv);
    EXECUTE 'SELECT count(*)::text FROM get_return_line_sources($1, $2) WHERE NOT on_draft' INTO v_txt USING v_order, v_customer;
    IF v_txt IS DISTINCT FROM '0' THEN
      v_fails := v_fails || format(' (U5) %s billed lines are listed for a Gal order line billed in qt, want 0;', v_txt);
    END IF;
    BEGIN
      PERFORM pg_temp.a2_return(v_admin, v_customer, v_order, 2, 'u5-' || v_suffix,
        jsonb_build_object('source_invoice_item_id', v_line_a));
      v_fails := v_fails || ' (U5) a pick of a qt line for a Gal order line was accepted;';
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (U5) setup failed: %s;', SQLERRM);
  END;

  -- U7: one order line ('Gal') billed under two spellings at the same cost (5 'gal', 5 'Gal'); a restocked return of all
  -- 10 is credited, and the credit lines carry the cost reversal (the whole-cent cost ceiling does not refuse it).
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, 'u7-' || v_suffix, 'Gal');
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, 'u7a-' || v_suffix, 'gal');
    PERFORM pg_temp.a2_post(v_inv, 'u7a-' || v_suffix);
    v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, 'u7b-' || v_suffix, 'Gal');
    PERFORM pg_temp.a2_post(v_inv_b, 'u7b-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 10, 'u7-' || v_suffix,
      jsonb_build_object('restock', true, 'condition', 'unopened'));
    v_credit := pg_temp.a2_settle(v_admin, v_ret, 'u7-' || v_suffix);
    IF v_credit IS DISTINCT FROM 46800 THEN
      v_fails := v_fails || format(' (U7) a restocked return of 10 across two spellings credited %s cents, want 46800;', v_credit);
    END IF;
    IF (SELECT abs(coalesce(sum(ii.return_credit_cogs_cents), 0)) FROM returns r JOIN invoice_items ii ON ii.invoice_id = r.credit_invoice_id
         WHERE r.id = v_ret AND ii.quantity < 0) IS DISTINCT FROM 24000 THEN
      v_fails := v_fails || ' (U7) the credit lines reverse the wrong cost (want 10 x $24.00), so the cost ceiling was not exercised;';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (U7) the restocked return across two spellings failed: %s;', SQLERRM);
  END;

  -- U8: both spelled alike ('Gal' on the order and the delivery): exactly as before.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 5, 'u8-' || v_suffix, 'Gal');
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, 'u8-' || v_suffix, 'Gal');
    PERFORM pg_temp.a2_post(v_inv, 'u8-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 2, 'u8-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, 'u8-' || v_suffix);
    IF v_credit IS DISTINCT FROM 9360 OR pg_temp.a2_credit_lines(v_ret) IS DISTINCT FROM pg_temp.a2_line(v_inv)::text || ':-9360' THEN
      v_fails := v_fails || format(' (U8) a return of 2 with alike spellings credited %s cents on [%s];', v_credit, pg_temp.a2_credit_lines(v_ret));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (U8) failed: %s;', SQLERRM);
  END;

  -- U9: an old credit naming no line (written under the order's spelling 'Gal') took one unit of a 3-unit line billed as 'gal';
  -- the other two units still credit what is left (no more, no less), across the two spellings.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 100, 3, 'u9-' || v_suffix, 'Gal');
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, 'u9-' || v_suffix, 'gal');
    PERFORM pg_temp.a2_price(v_order, 150);
    v_ret := pg_temp.a2_legacy_return(v_admin, v_customer, v_order, 1, 15000, 'unrecorded');
    v_credit := pg_temp.a2_settle(v_admin, v_ret, 'u9a-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 100);
    PERFORM pg_temp.a2_post(v_inv, 'u9-' || v_suffix);
    v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 2, 'u9b-' || v_suffix);
    v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, 'u9b-' || v_suffix);
    IF v_credit2 IS DISTINCT FROM 15000 THEN
      v_fails := v_fails || format(' (U9) after an old $150 credit naming no line, the other two units credited %s cents across two spellings, want 15000;', v_credit2);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (U9) failed: %s;', SQLERRM);
  END;

  -- U6: the helper (it exists only once the fix is applied).
  IF to_regprocedure('public._return_unit_same_20261221(text,text)') IS NULL THEN
    v_fails := v_fails || ' (U6) the unit helper does not exist;';
  ELSE
    EXECUTE $q$
      SELECT string_agg(a || '|' || coalesce(b, 'NULL'), ', ')
        FROM (VALUES ('Gal', 'gal', true), (' GAL ', 'gal', true), ('gallons', 'Gal', true), ('gl', 'gal', true),
                     ('Qt', 'quart', true), ('LBS', 'lb', true), ('ea', 'ea', true), ('gal/ac', 'gal/ac', true),
                     ('gal', 'qt', false), ('oz', 'fl oz', false), ('gal', 'ea', false), ('gal/ac', 'gal', false),
                     ('', 'ea', false), ('gal', NULL, false), (NULL, 'ea', false), ('', '', true), ('', 'gal', false), ('gal per acre', 'gal', false), ('gal per acre' || chr(8203), 'gal', false), ('gal' || chr(160) || 'per acre', 'gal', false), ('GAL', ' gal ', true)) AS t(a, b, want)
       WHERE public._return_unit_same_20261221(a, b) IS DISTINCT FROM want
    $q$ INTO v_txt;
    IF v_txt IS NOT NULL THEN v_fails := v_fails || format(' (U6) the helper is wrong for: %s;', v_txt); END IF;
  END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: return unit spelling, cases U1-U9';
END
$smoke$;
