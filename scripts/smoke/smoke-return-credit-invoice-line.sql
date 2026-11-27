-- ============================================================================
-- ROLLED-BACK smoke: a return credits the exact posted invoice line it reverses (A2) and a damaged line
-- doesn't go back to stock by default (decision 17)
-- ----------------------------------------------------------------------------
-- RED-FIRST SKELETON (27 Nov): written before the A2 migration exists. Against the #2066 branch every A2 case
-- below must FAIL with its own label; the guards (7, 10) must already pass. The build adds the migration and the
-- prover's APPLY / AFTER steps, after which the whole chain passes.
--
-- Mason's rule (25 Nov, decision log 2026-11-25-taha-review-a2-return-credit-from-invoice-line): a return's credit is
-- priced from the exact posted invoice line it reverses, or a line staff pick; never the order price, never a
-- "newest invoice" default. Each returned unit is priced from its own posted line (oldest first when no line is
-- picked), so a credit is never more than the grower paid for those units.
--
--   1  Order $48.80, the posted invoice bills $46.80 (the order price moved after billing). A return of 2
--      credits $93.60, not $97.60.
--   2  Staff pick: lot A 5 @ $48.80, lot B 5 @ $46.80, order price now $50.00. A return of 2 picked from B's line
--      credits $93.60 and its credit line names B's line. 2b: picking 6 from B's line (5 billed there) is refused
--      with RETURN_QUANTITY_EXCEEDS_INVOICE_LINE.
--   3  Partial across two invoices: lot A 3 @ $48.80, lot B 3 @ $46.80, order price now $50.00. A return of 4 with no
--      pick credits 3 x 48.80 + 1 x 46.80 = $193.20 on two credit lines (A 3 = $146.40, B 1 = $46.80); the return of
--      the last 2 credits $93.60; together exactly what was billed ($286.80).
--   4  Sol r3 on #2066: lot 1 5 @ $100 returned and credited, then lot 2 5 @ $110 posted taxed. A return of 1 credits
--      one unit of lot 2 (1/5 of its posted total, tax included), never $130 and never refused as mixed rates.
--   5  The same with lot 2 at $50: one unit of lot 2, never $0.
--   6  Guard (passes today): a split payer (landlord billed 3 of 6 @ $30) returns 1 and is credited $30.00 on its own
--      line. Split invoicing bills the whole order once (it refuses a partly delivered order), so a payer has one line
--      per order line and its "two rates" case cannot arise; the per-line rule must keep this exact.
--   7  Guard (passes today): one taxed lot, a return of 3 of 10 credits 3/10 of the posted total, tax included.
--   8  Never more than paid: across every sale in this chain, the credits naming a posted sale line never exceed
--      that line's net cents for the credited quantity, and every credit line names the line it reverses.
--   9  Units still on a draft wait, with or without tax (Mason, 26 Nov): 5 posted, 5 on an untaxed draft, a return of
--      8 is refused with RETURN_UNITS_ON_DRAFT.
--  10  Guard (decision 17, passes today): a damaged line sent without the restock tick is received without
--      restocking (stock unchanged, restocked false); a damaged line staff ticked again does restock.
--  11  A return #2066 priced at the order price (on a line billed at $100 and then $110 with tax) is priced from its posted
--      line when it is received: one unit of the $110 lot, with an audit row (lifts #2066's RETURN_REPRICE_MIXED_RATES).
--
-- Tax is written at commit (deferred triggers), so each step ends with SET CONSTRAINTS ALL IMMEDIATE / DEFERRED.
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
  SELECT * INTO v_product FROM products
   WHERE is_active = true AND current_cost > 0 AND current_cost < 30 AND current_cost = round(current_cost, 2)
   ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_customer IS NULL OR v_payer IS NULL OR v_product.id IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin, two active customers and an active product costing under $30';
  END IF;

  EXECUTE $f$
    -- An order of p_qty at p_price, nothing delivered yet.
    CREATE FUNCTION pg_temp.a2_order(p_admin uuid, p_product uuid, p_cost numeric, p_customer uuid, p_price numeric,
      p_qty numeric, p_tag text) RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_order uuid;
    BEGIN
      INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
        VALUES ('SMK-A2-' || p_tag, p_customer, CURRENT_DATE, 'confirmed', p_admin) RETURNING id INTO v_order;
      PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
      INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
        total_units_needed, total_price, quantity_delivered, quantity_remaining)
        VALUES (v_order, p_product, '[SMOKE] A2 line', 'gal', p_price, p_cost, p_qty, p_price * p_qty, 0, p_qty);
      PERFORM set_config('app.crx_below_cost_operation', '', true);
      RETURN v_order;
    END $b$;
    -- The order line's price moves (between deliveries, or after billing).
    CREATE FUNCTION pg_temp.a2_price(p_order uuid, p_price numeric) RETURNS void LANGUAGE sql AS $b$
      UPDATE order_items SET price_per_unit = p_price, total_price = p_price * total_units_needed WHERE order_id = p_order $b$;
    -- Deliver p_qty of the order's line; returns its sale invoice (a draft), or NULL for a split order.
    CREATE FUNCTION pg_temp.a2_deliver(p_admin uuid, p_order uuid, p_customer uuid, p_qty numeric, p_tag text)
    RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_delivery uuid;
    BEGIN
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        VALUES ('SMK-A2-' || p_tag, p_order, p_customer, 'scheduled', CURRENT_DATE, p_admin) RETURNING id INTO v_delivery;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_delivery, oi.id, oi.product_id, p_qty, 'gal' FROM order_items oi WHERE oi.order_id = p_order;
      PERFORM confirm_delivery(v_delivery, p_admin, 'smk-a2-confirm-' || p_tag);
      PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', p_admin, NULL, NULL, NULL,
        'smk-a2-complete-' || p_tag, NULL, 'no_proof', 'Rolled-back smoke; A2 return credit line');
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
    CREATE FUNCTION pg_temp.a2_stock(p_product uuid) RETURNS numeric LANGUAGE sql AS $b$
      SELECT coalesce(sum(quantity_available), 0) FROM inventory WHERE product_id = p_product $b$;
  $f$;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  -- No standing discount, so the only thing moving a price is the invoice line itself.
  UPDATE customers SET standing_discount_pct = 0 WHERE id IN (v_customer, v_payer);

  -- 1: the posted invoice bills $46.80, the order says $48.80.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '1-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 10, '1-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '1-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 48.80);
    IF (SELECT unit_price_cents FROM invoice_items WHERE id = pg_temp.a2_line(v_inv)) <> 4680 THEN
      RAISE EXCEPTION 'the posted line is not billed at $46.80';
    END IF;
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 2, '1-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '1-' || v_suffix);
    IF v_credit IS DISTINCT FROM 9360 THEN
      v_fails := v_fails || format(' (1) a return of 2 billed at $46.80 credited %s cents, want 9360;', v_credit);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (1) the return of 2 billed at $46.80 failed: %s;', SQLERRM);
  END;

  -- 2: staff pick B's line.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 48.80, 10, '2-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '2a-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '2a-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 46.80);
    v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '2b-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv_b, '2b-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 50.00);
    v_line_b := pg_temp.a2_line(v_inv_b);
    IF (SELECT unit_price_cents FROM invoice_items WHERE id = v_line_b) <> 4680 THEN RAISE EXCEPTION 'lot B is not $46.80'; END IF;
    BEGIN
      v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 2, '2-' || v_suffix,
        jsonb_build_object('source_invoice_item_id', v_line_b));
      v_credit := pg_temp.a2_settle(v_admin, v_ret, '2-' || v_suffix);
      v_txt := pg_temp.a2_credit_lines(v_ret);
      IF v_credit IS DISTINCT FROM 9360 OR v_txt IS DISTINCT FROM v_line_b::text || ':-9360' THEN
        v_fails := v_fails || format(' (2) a return of 2 picked from lot B credited %s cents on lines [%s], want 9360 on B''s line;', v_credit, v_txt);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (2) the return of 2 picked from lot B failed: %s;', SQLERRM);
    END;
    BEGIN
      v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 6, '2b-' || v_suffix,
        jsonb_build_object('source_invoice_item_id', v_line_b));
      v_fails := v_fails || ' (2b) a return of 6 picked from a line billed for 5 was accepted;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_QUANTITY_EXCEEDS_INVOICE_LINE%' THEN
        v_fails := v_fails || format(' (2b) the over-pick refusal is not RETURN_QUANTITY_EXCEEDS_INVOICE_LINE: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (2) setup failed: %s;', SQLERRM);
  END;

  -- 3: partial across two invoices, no pick.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 48.80, 6, '3-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, '3a-' || v_suffix);
    -- fixture only: one transaction gives both lots the same created_at; make lot A the older one (while it is still
    -- a draft), as two real deliveries on two days would be
    UPDATE invoice_items SET created_at = created_at - interval '1 day' WHERE id = pg_temp.a2_line(v_inv);
    PERFORM pg_temp.a2_post(v_inv, '3a-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 46.80);
    v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, '3b-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv_b, '3b-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 50.00);
    v_line_a := pg_temp.a2_line(v_inv);
    v_line_b := pg_temp.a2_line(v_inv_b);
    IF (SELECT created_at FROM invoice_items WHERE id = v_line_a) >= (SELECT created_at FROM invoice_items WHERE id = v_line_b) THEN
      RAISE EXCEPTION 'lot A is not older than lot B';
    END IF;
    BEGIN
      v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 4, '3-' || v_suffix);
      v_credit := pg_temp.a2_settle(v_admin, v_ret, '3-' || v_suffix);
      v_txt := pg_temp.a2_credit_lines(v_ret);
      IF v_credit IS DISTINCT FROM 19320 OR v_txt IS DISTINCT FROM (
           SELECT string_agg(x.id::text || ':' || x.cents, ',' ORDER BY x.id::text, x.cents)
             FROM (VALUES (v_line_a, -14640), (v_line_b, -4680)) x(id, cents)) THEN
        v_fails := v_fails || format(' (3) a return of 4 across two invoices credited %s cents on lines [%s], want 19320 = A 14640 + B 4680;', v_credit, v_txt);
      END IF;
      v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 2, '3r-' || v_suffix);
      v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, '3r-' || v_suffix);
      v_want := (SELECT total_amount_cents FROM invoices WHERE id = v_inv) + (SELECT total_amount_cents FROM invoices WHERE id = v_inv_b);
      IF v_credit2 IS DISTINCT FROM 9360 OR v_credit + v_credit2 IS DISTINCT FROM v_want OR v_want <> 28680 THEN
        v_fails := v_fails || format(' (3) the last 2 credited %s cents (want 9360); both credits %s, billed %s (want 28680);', v_credit2, v_credit + v_credit2, v_want);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (3) the return across two invoices failed: %s;', SQLERRM);
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (3) setup failed: %s;', SQLERRM);
  END;

  -- 4 and 5: Sol r3 on #2066, a lot returned and credited, then a second lot at another rate (posted taxed).
  DECLARE
    v_second numeric;
    v_label text;
  BEGIN
    FOREACH v_second IN ARRAY ARRAY[110, 50]::numeric[] LOOP
      v_label := CASE WHEN v_second = 110 THEN '4' ELSE '5' END;
      BEGIN
        v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 100, 10, v_label || '-' || v_suffix);
        v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, v_label || 'a-' || v_suffix);
        PERFORM pg_temp.a2_post(v_inv, v_label || 'a-' || v_suffix);
        v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 5, v_label || 'a-' || v_suffix);
        v_credit := pg_temp.a2_settle(v_admin, v_ret, v_label || 'a-' || v_suffix);
        IF v_credit <> 50000 THEN RAISE EXCEPTION 'lot 1 credited % cents, want 50000', v_credit; END IF;
        PERFORM pg_temp.a2_price(v_order, v_second);
        v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, v_label || 'b-' || v_suffix);
        PERFORM set_order_sales_tax(v_order, true, 'smk-a2-tax-' || v_label || v_suffix);
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
        PERFORM pg_temp.a2_post(v_inv_b, v_label || 'b-' || v_suffix);
        v_want := round((SELECT total_amount_cents FROM invoices WHERE id = v_inv_b) / 5.0)::bigint;
        BEGIN
          v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 1, v_label || 'b-' || v_suffix);
          v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, v_label || 'b-' || v_suffix);
          IF v_credit2 IS DISTINCT FROM v_want THEN
            v_fails := v_fails || format(' (%s) after a $100 lot was credited, one unit of the $%s lot credited %s cents, want %s (1/5 of that lot, tax included);',
              v_label, v_second, v_credit2, v_want);
          END IF;
        EXCEPTION WHEN OTHERS THEN
          v_fails := v_fails || format(' (%s) one unit of the $%s lot after a credited $100 lot failed: %s;', v_label, v_second, SQLERRM);
        END;
      EXCEPTION WHEN OTHERS THEN
        v_fails := v_fails || format(' (%s) setup failed: %s;', v_label, SQLERRM);
      END;
    END LOOP;
  END;

  -- 6: guard, split payer. Split invoicing bills the whole order once (it refuses a partly delivered order), so a payer
  --    has one posted line per order line and cannot be billed one line at two rates; the split credit stays exact.
  DECLARE
    v_field uuid;
    v_group uuid;
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 30, 6, '6-' || v_suffix);
    INSERT INTO fields (customer_id, field_name, crop_type, total_acres)
      VALUES (v_customer, '[SMOKE] A2 split field ' || v_suffix, 'corn', 100) RETURNING id INTO v_field;
    INSERT INTO field_billing_defaults (field_id, customer_id, split_pct, is_primary)
      VALUES (v_field, v_customer, 50, true), (v_field, v_payer, 50, false);
    INSERT INTO order_item_field_allocations (order_item_id, field_id, acres)
      SELECT oi.id, v_field, 100 FROM order_items oi WHERE oi.order_id = v_order;
    PERFORM pg_temp.a2_deliver(v_admin, v_order, v_customer, 6, '6-' || v_suffix);
    IF NOT EXISTS (SELECT 1 FROM invoices WHERE order_id = v_order AND invoice_group_id IS NOT NULL) THEN
      PERFORM create_split_invoices_from_order(v_order, NULL, 'chemical_sale', 'smk-a2-split-6' || v_suffix);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END IF;
    SELECT invoice_group_id INTO v_group FROM invoices WHERE order_id = v_order AND invoice_group_id IS NOT NULL LIMIT 1;
    PERFORM post_invoice_group(v_group, v_admin,
      (SELECT jsonb_object_agg(i.id, _invoice_post_version(i.id)) FROM invoices i WHERE i.invoice_group_id = v_group AND i.deleted_at IS NULL),
      'smk-a2-post-6' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    SELECT ii.id INTO v_line_b FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
     WHERE i.invoice_group_id = v_group AND i.customer_id = v_payer AND ii.quantity > 0 AND ii.product_id IS NOT NULL;
    IF v_line_b IS NULL OR (SELECT quantity FROM invoice_items WHERE id = v_line_b) <> 3 THEN
      RAISE EXCEPTION 'the landlord is not billed 3 of the 6';
    END IF;
    v_ret := pg_temp.a2_return(v_admin, v_payer, v_order, 1, '6-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '6-' || v_suffix);
    v_txt := pg_temp.a2_credit_lines(v_ret);
    IF v_credit IS DISTINCT FROM 3000 OR v_txt IS DISTINCT FROM v_line_b::text || ':-3000' THEN
      v_fails := v_fails || format(' (6) the landlord''s return of 1 credited %s cents on lines [%s], want 3000 on its own line;', v_credit, v_txt);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (6) the split payer guard failed: %s;', SQLERRM);
  END;

  -- 7: guard, one taxed lot.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '7-' || v_suffix);
    PERFORM set_order_sales_tax(v_order, true, 'smk-a2-tax-7' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 10, '7-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '7-' || v_suffix);
    IF NOT EXISTS (SELECT 1 FROM invoice_items WHERE invoice_id = v_inv AND charge_type = 'sales_tax') THEN
      RAISE EXCEPTION 'the posted sale has no tax line';
    END IF;
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 3, '7-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '7-' || v_suffix);
    v_want := round((SELECT total_amount_cents FROM invoices WHERE id = v_inv) * 3 / 10.0)::bigint;
    IF v_credit IS DISTINCT FROM v_want THEN
      v_fails := v_fails || format(' (7) a return of 3 of a taxed lot of 10 credited %s cents, want %s;', v_credit, v_want);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (7) the taxed single-lot guard failed: %s;', SQLERRM);
  END;

  -- 9: units still on a draft wait, untaxed too.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '9-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '9a-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '9a-' || v_suffix);
    PERFORM pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '9b-' || v_suffix);
    BEGIN
      v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 8, '9-' || v_suffix);
      v_fails := v_fails || ' (9) a return of 8 with 3 of them on an untaxed draft was accepted (want RETURN_UNITS_ON_DRAFT);';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_UNITS_ON_DRAFT%' THEN
        v_fails := v_fails || format(' (9) the draft refusal is not RETURN_UNITS_ON_DRAFT: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (9) setup failed: %s;', SQLERRM);
  END;

  -- 10: guard, decision 17.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '10-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 10, '10-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '10-' || v_suffix);
    -- damaged, no restock key: the server's default
    v_ret := (create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
      (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 2, 'condition', 'damaged'))
         FROM order_items oi WHERE oi.order_id = v_order), 'smk-a2-ret-10a-' || v_suffix) ->> 'return_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM approve_return(v_ret, v_admin, 'smk-a2-ap-10a-' || v_suffix);
    v_stock := pg_temp.a2_stock(v_product.id);
    PERFORM receive_return(v_ret, v_admin, 'smk-a2-rc-10a-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    IF pg_temp.a2_stock(v_product.id) IS DISTINCT FROM v_stock
       OR EXISTS (SELECT 1 FROM return_items WHERE return_id = v_ret AND (restock OR restocked)) THEN
      v_fails := v_fails || format(' (10) a damaged line sent without the tick went back to stock (%s -> %s);', v_stock, pg_temp.a2_stock(v_product.id));
    END IF;
    -- damaged, staff ticked it again: restocks (decision 17 is a default, not a refusal)
    v_ret := (create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
      (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 2, 'condition', 'damaged', 'restock', true))
         FROM order_items oi WHERE oi.order_id = v_order), 'smk-a2-ret-10b-' || v_suffix) ->> 'return_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM approve_return(v_ret, v_admin, 'smk-a2-ap-10b-' || v_suffix);
    v_stock := pg_temp.a2_stock(v_product.id);
    PERFORM receive_return(v_ret, v_admin, 'smk-a2-rc-10b-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    IF pg_temp.a2_stock(v_product.id) IS DISTINCT FROM v_stock + 2 THEN
      v_fails := v_fails || format(' (10) a damaged line staff ticked again did not restock 2 (%s -> %s);', v_stock, pg_temp.a2_stock(v_product.id));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (10) the decision 17 guard failed: %s;', SQLERRM);
  END;

  -- 11: a return priced at the order price before A2 (#2066), on a line billed at two prices with tax, is priced from its
  --     posted line when it is received (lifts #2066's RETURN_REPRICE_MIXED_RATES), with an audit row.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 100, 10, '11-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '11a-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '11a-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 5, '11a-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '11a-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 110);
    v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '11b-' || v_suffix);
    PERFORM set_order_sales_tax(v_order, true, 'smk-a2-tax-11' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.a2_post(v_inv_b, '11b-' || v_suffix);
    v_want := round((SELECT total_amount_cents FROM invoices WHERE id = v_inv_b) / 5.0)::bigint;
    v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 1, '11b-' || v_suffix);
    -- fixture only: make it the line #2066's create_return wrote, at the order price, naming no invoice line
    UPDATE return_items SET priced_from = 'order_price', unit_price_cents = 11000, extended_cents = 11000 WHERE return_id = v_ret2;
    IF to_regclass('public.return_item_sources') IS NOT NULL THEN
      EXECUTE 'DELETE FROM return_item_sources s USING return_items ri WHERE ri.id = s.return_item_id AND ri.return_id = $1' USING v_ret2;
    END IF;
    BEGIN
      v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, '11b-' || v_suffix);
      IF v_credit2 IS DISTINCT FROM v_want
         OR NOT EXISTS (SELECT 1 FROM financial_audit_log WHERE entity_id = v_ret2 AND operation_type = 'return_received'
                         AND description LIKE '%posted invoice lines%') THEN
        v_fails := v_fails || format(' (11) an order-price return on a line billed at $100 and $110 credited %s cents, want %s, with an audit row;', v_credit2, v_want);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (11) the order-price return on a line billed at two prices failed: %s;', SQLERRM);
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (11) setup failed: %s;', SQLERRM);
  END;

  -- 8: never more than paid, over every credit this chain issued.
  SELECT string_agg(format('%s: %s cents for %s units, line allows %s', x.source, x.credited, x.qty, x.allowed), '; ')
    INTO v_txt
    FROM (
      SELECT coalesce(src.id::text, 'a credit line naming no sale line') AS source,
             sum(-cl.extended_cents) AS credited, sum(-cl.quantity) AS qty,
             CASE WHEN src.id IS NULL THEN 0
                  ELSE round(public._standing_discount_net_cents_20261231(src.id) * sum(-cl.quantity) / src.quantity)::bigint END AS allowed
        FROM invoices ci
        JOIN orders o ON o.id = ci.order_id AND o.order_number LIKE 'SMK-A2-%' || v_suffix
        JOIN invoice_items cl ON cl.invoice_id = ci.id AND cl.quantity < 0 AND cl.product_id IS NOT NULL
        LEFT JOIN invoice_items src ON src.id = cl.return_credit_source_item_id
       WHERE ci.invoice_type = 'credit_memo' AND ci.deleted_at IS NULL
       GROUP BY src.id, src.quantity
    ) x
   WHERE x.credited > x.allowed;
  IF v_txt IS NOT NULL THEN
    v_fails := v_fails || format(' (8) credited more than paid: %s;', v_txt);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM invoices ci JOIN orders o ON o.id = ci.order_id
                  WHERE o.order_number LIKE 'SMK-A2-%' || v_suffix AND ci.invoice_type = 'credit_memo') THEN
    v_fails := v_fails || ' (8) setup failed: no credit was issued, nothing to check;';
  END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: A2 return credit line, 11 cases';
END
$smoke$;
