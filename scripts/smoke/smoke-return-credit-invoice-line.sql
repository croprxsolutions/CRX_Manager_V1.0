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
--  12-21  Sol round 1 fixes, run only with A2 applied: (12) an old under-credit is not handed back on later units;
--      (13) an old credit naming no line counts at what it refunded; (14) parts keep a lot's 4 places; (15) an order-price
--      line with a lot in another unit is refused at receive; (16) unbilled units billed later wait on a draft, then are
--      credited; (17) the credit implementation itself re-checks; (18) a draft in another unit holds a return since 20270409120000 (before it, it did not);
--      (19) a rep gets the same words with or without a hidden draft; (20) an all-unbilled return has nothing to
--      credit; (21) the preview lists draft lines. (8) also holds each line to its full value.
--  20, 22-34  Sol round 2 (28 Nov): (20) an all-unbilled return closes credited at $0 with a note, no memo (Taha); (22) a
--      rep never sees a hidden draft in the preview; (23) a rep cannot receive a return priced from an invoice it cannot
--      read; (24) recorded parts on a voided invoice are refused, never swapped; (25) the receipt re-check agrees with
--      the whole-line budget; (26) an open old-way return holds re-pricing; (27) duplicate spellings of one line; (H7 create's line lock and H8 the credit's lock order are pinned in
--      src/__tests__/returnCreditInvoiceLineMigration.test.ts: in one transaction the lock is already held by posting)
--      (32) a retry key replays only its own return; (34) billed units with nothing left are refused as "credit by hand".
--  35-37  Sol round 3 (28 Nov): (35) units billed after the return was made are priced in even when an old credit holds
--      the line's budget; (36) a rep's preview shows 0 from credit memos it cannot read; (37) a return with no lines
--      never closes. (34) now expects RETURN_CREDIT_BY_HAND (Taha: billed at $0 or already credited is credited by hand).
--  38-41  Sol round 4 (29 Nov): (38) a rep's preview shows 0 used from credit memos it cannot read; (39) a rep reads a
--      return's source only with its invoice; (40) an all-unbilled return never closes at $0 in a closed period or when
--      deleted; (41) a retry key replays only to the user who used it. The prover's committed cases add: a create and a
--      service_role credit of one order both finish (H6, no deadlock); the $0 close works in its own transaction.
--  11  A return #2066 priced at the order price (on a line billed at $100 and then $110 with tax) is priced from its posted
--      line when it is received: one unit of the $110 lot, with an audit row (lifts #2066's RETURN_REPRICE_MIXED_RATES).
--
-- Fixtures on current staging (30 Nov): a rep reads an invoice as its creator (#2771 makes a main-customer invoice's
-- salesman follow the sale's rep on every save, so salesman_id alone no longer sticks), and case 40 cancels the
-- month's drafts inside its own undone block before closing the period (M7 refuses a month with unposted invoices).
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
  -- X9 (20270409120000): a return takes the units on no invoice first and holds them off Bill the rest. Cases 16, 18,
  -- 20, 23 and 35 assert that where it is applied, and A2's own rule on the older proof schemas.
  v_x9 boolean := to_regprocedure('public._return_unbilled_first_20270317(uuid,uuid,uuid)') IS NOT NULL;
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


  -- Sol round 1 fixes (27 Nov). These run only with A2 applied (they exercise A2's own rules); each failed on A2 before
  -- its fix and passes after.
  IF to_regclass('public.return_item_sources') IS NOT NULL THEN
  -- 12 (H1): an older credit of one unit at $50 on a 10-unit $1,000 lot is not handed back: one more unit credits $100.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 100, 10, '12-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 10, '12-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '12-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 50);
    v_ret := pg_temp.a2_legacy_return(v_admin, v_customer, v_order, 1, 5000, 'unrecorded');
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '12a-' || v_suffix);
    IF v_credit <> 5000 OR pg_temp.a2_credit_lines(v_ret) NOT LIKE pg_temp.a2_line(v_inv)::text || ':%' THEN
      RAISE EXCEPTION 'the old credit is % cents on [%], want 5000 on the lot', v_credit, pg_temp.a2_credit_lines(v_ret);
    END IF;
    PERFORM pg_temp.a2_price(v_order, 100);
    v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 1, '12b-' || v_suffix);
    v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, '12b-' || v_suffix);
    IF v_credit2 IS DISTINCT FROM 10000 THEN
      v_fails := v_fails || format(' (12) after an old $50 credit, one more $100 unit credited %s cents, want 10000;', v_credit2);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (12) setup failed: %s;', SQLERRM);
  END;

  -- 13 (H2): an old credit naming no line refunded $150 for one unit of a 3-unit $300 line: the other two credit only
  --      what is left ($150), never $350 in all.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 100, 3, '13-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, '13-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 150);
    v_ret := pg_temp.a2_legacy_return(v_admin, v_customer, v_order, 1, 15000, 'unrecorded');
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '13a-' || v_suffix);
    IF v_credit <> 15000 OR pg_temp.a2_credit_lines(v_ret) IS DISTINCT FROM 'none:-15000' THEN
      RAISE EXCEPTION 'the old credit is % cents on [%], want 15000 naming no line', v_credit, pg_temp.a2_credit_lines(v_ret);
    END IF;
    PERFORM pg_temp.a2_price(v_order, 100);
    PERFORM pg_temp.a2_post(v_inv, '13-' || v_suffix);
    v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 2, '13b-' || v_suffix);
    v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, '13b-' || v_suffix);
    IF v_credit2 IS DISTINCT FROM 15000 THEN
      v_fails := v_fails || format(' (13) after an old $150 credit naming no line, the other two units of a $300 line credited %s cents, want 15000 (what is left);', v_credit2);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (13) setup failed: %s;', SQLERRM);
  END;

  -- 14 (H3): two lots of 0.015 gal: a return of 0.01 then another 0.01 (0.005 from each lot) is received and credited.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 0.03, '14-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 0.015, '14a-' || v_suffix);
    UPDATE invoice_items SET created_at = created_at - interval '1 day' WHERE id = pg_temp.a2_line(v_inv);
    PERFORM pg_temp.a2_post(v_inv, '14a-' || v_suffix);
    v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 0.015, '14b-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv_b, '14b-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 0.01, '14a-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '14a-' || v_suffix);
    BEGIN
      v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 0.01, '14b-' || v_suffix);
      IF (SELECT array_agg(s.quantity ORDER BY s.quantity) FROM return_item_sources s JOIN return_items ri ON ri.id = s.return_item_id
           WHERE ri.return_id = v_ret2) IS DISTINCT FROM ARRAY[0.005, 0.005]::numeric[] THEN
        v_fails := v_fails || ' (14) a return of 0.01 across two 0.005 remainders did not record 0.005 from each;';
      END IF;
      v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, '14b-' || v_suffix);
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (14) a return of 0.01 across two 0.005 remainders failed: %s;', SQLERRM);
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (14) setup failed: %s;', SQLERRM);
  END;

  -- 15 (H4): an order-price return of 8 on a line posted as 5 gal and 5 ea is refused at receive, before any restock.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '15-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '15a-' || v_suffix);
    v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '15b-' || v_suffix);
    UPDATE invoice_items SET unit_size = 'ea' WHERE invoice_id = v_inv_b AND product_id IS NOT NULL AND charge_type IS NULL;
    PERFORM pg_temp.a2_post(v_inv, '15a-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv_b, '15b-' || v_suffix);
    v_ret := pg_temp.a2_legacy_return(v_admin, v_customer, v_order, 8, 4680, 'order_price');
    UPDATE return_items SET restock = true WHERE return_id = v_ret;
    v_stock := pg_temp.a2_stock(v_product.id);
    BEGIN
      PERFORM receive_return(v_ret, v_admin, 'smk-a2-rc-15-' || v_suffix);
      v_fails := v_fails || format(' (15) an order-price return on a line posted in two units was received (stock %s -> %s);', v_stock, pg_temp.a2_stock(v_product.id));
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_CREDIT_UNIT_MISMATCH%' THEN
        v_fails := v_fails || format(' (15) the refusal is not RETURN_CREDIT_UNIT_MISMATCH: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (15) setup failed: %s;', SQLERRM);
  END;

  -- 16 (H5): a return of 8 made when 3 were on no invoice: once the rest is billed as a draft, receive waits; once it
  --      posts, all 8 are credited from their lines.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 8, '16-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 8, '16-' || v_suffix);
    PERFORM pg_temp.a2_short_bill(v_inv, 5, '16-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '16a-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 8, '16-' || v_suffix);
    IF (SELECT extended_cents FROM return_items WHERE return_id = v_ret) <> 23400 THEN
      RAISE EXCEPTION 'the return of 8 is not priced 5 x $46.80 with 3 unbilled';
    END IF;
    IF v_x9 THEN
      BEGIN
        PERFORM create_invoice_for_unbilled_delivery(pg_temp.a2_delivery_of(v_inv), v_admin, 'smk-a2-rest-16' || v_suffix, 'rest_delivery');
        v_fails := v_fails || ' (16) Bill the rest billed the 3 units an approved return holds;';
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'UNBILLED_SCOPE_CHANGED%' THEN
          v_fails := v_fails || format(' (16) the held-units refusal is not UNBILLED_SCOPE_CHANGED: %s;', SQLERRM);
        END IF;
      END;
      v_credit := pg_temp.a2_settle(v_admin, v_ret, '16-' || v_suffix);
      IF v_credit IS DISTINCT FROM 23400 THEN
        v_fails := v_fails || format(' (16) the return of 8 with 3 never billed credited %s cents, want 23400 (5 x $46.80);', v_credit);
      END IF;
    ELSE
    PERFORM create_invoice_for_unbilled_delivery(pg_temp.a2_delivery_of(v_inv), v_admin, 'smk-a2-rest-16' || v_suffix, 'rest_delivery');
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    SELECT id INTO v_inv_b FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo' AND id <> v_inv
       AND deleted_at IS NULL AND status IN ('draft', 'unposted');
    IF v_inv_b IS NULL THEN RAISE EXCEPTION 'Bill the rest made no draft'; END IF;
    BEGIN
      PERFORM receive_return(v_ret, v_admin, 'smk-a2-rc-16a-' || v_suffix);
      v_fails := v_fails || ' (16) a return whose unbilled units are now on a draft was received (want RETURN_UNITS_ON_DRAFT);';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_UNITS_ON_DRAFT%' THEN
        v_fails := v_fails || format(' (16) the draft refusal is not RETURN_UNITS_ON_DRAFT: %s;', SQLERRM);
      END IF;
    END;
    PERFORM pg_temp.a2_post(v_inv_b, '16b-' || v_suffix);
    BEGIN
      v_credit := pg_temp.a2_settle(v_admin, v_ret, '16-' || v_suffix);
      IF v_credit IS DISTINCT FROM 37440 THEN
        v_fails := v_fails || format(' (16) once the rest posted, the return of 8 credited %s cents, want 37440 (8 x $46.80);', v_credit);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (16) once the rest posted, the return of 8 failed: %s;', SQLERRM);
    END;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (16) setup failed: %s;', SQLERRM);
  END;

  -- 17 (H6): the credit implementation itself (the service_role entry point) refuses a return whose source invoice
  --      was voided after receipt.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '17-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 10, '17-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '17-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 2, '17-' || v_suffix);
    PERFORM receive_return(v_ret, v_admin, 'smk-a2-rc-17-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM void_invoice(v_inv, 'Rolled-back smoke: source voided after receipt', 'smk-a2-void-17' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    BEGIN
      PERFORM _issue_return_credit_impl(v_ret, v_admin, 'smk-a2-ic-17-' || v_suffix);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      v_fails := v_fails || ' (17) the credit implementation credited a return whose source invoice was voided;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_SOURCE_LINE_CHANGED%' THEN
        v_fails := v_fails || format(' (17) the refusal is not RETURN_SOURCE_LINE_CHANGED: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (17) setup failed: %s;', SQLERRM);
  END;

  -- 18 (M12): a draft line in another unit holds a return of unbilled units since 20270409120000; before it, it did not.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 8, '18-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '18a-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '18a-' || v_suffix);
    v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, '18b-' || v_suffix);
    UPDATE invoice_items SET unit_size = 'ea' WHERE invoice_id = v_inv_b AND product_id IS NOT NULL AND charge_type IS NULL;
    BEGIN
      v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 8, '18-' || v_suffix);
      IF v_x9 THEN
        v_fails := v_fails || ' (18) a return beside a draft line in another unit was accepted (want RETURN_UNITS_ON_DRAFT);';
      ELSIF (SELECT extended_cents FROM return_items WHERE return_id = v_ret) IS DISTINCT FROM 23400 THEN
        v_fails := v_fails || ' (18) the return of 8 with an ea draft is not 5 x $46.80 and 3 with no credit;';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF NOT v_x9 THEN
        v_fails := v_fails || format(' (18) a draft line in another unit held the return: %s;', SQLERRM);
      ELSIF SQLERRM NOT LIKE 'RETURN_UNITS_ON_DRAFT%' THEN
        v_fails := v_fails || format(' (18) the draft refusal is not RETURN_UNITS_ON_DRAFT: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (18) setup failed: %s;', SQLERRM);
  END;

  -- 19 (M13): a sales rep asking for 3 units more than were billed gets the same words whether or not a draft it cannot
  --      read holds them.
  DECLARE
    v_rep uuid;
    v_words text[] := '{}';
    v_draft boolean;
  BEGIN
    SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
    IF v_rep IS NULL THEN RAISE EXCEPTION 'no active sales rep'; END IF;
    FOREACH v_draft IN ARRAY ARRAY[true, false] LOOP
      v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 8, '19' || v_draft::int || '-' || v_suffix);
      v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, CASE WHEN v_draft THEN 5 ELSE 8 END, '19a' || v_draft::int || '-' || v_suffix);
      IF NOT v_draft THEN PERFORM pg_temp.a2_short_bill(v_inv, 5, '19' || v_suffix); END IF;
      UPDATE invoices SET salesman_id = v_rep, created_by = v_rep WHERE id = v_inv;  -- fixture only: the rep can read the posted lot
      PERFORM pg_temp.a2_post(v_inv, '19a' || v_draft::int || '-' || v_suffix);
      IF v_draft THEN PERFORM pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, '19b-' || v_suffix); END IF;
      PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
      BEGIN
        PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
          (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 8, 'condition', 'unopened'))
             FROM order_items oi WHERE oi.order_id = v_order), 'smk-a2-ret-19' || v_draft::int || v_suffix);
        v_words := v_words || 'created'::text;
      EXCEPTION WHEN OTHERS THEN
        v_words := v_words || split_part(SQLERRM, ':', 1);
      END;
      PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    END LOOP;
    IF v_words IS DISTINCT FROM ARRAY['RETURN_QUANTITY_EXCEEDS_BILLED_SHARE', 'RETURN_QUANTITY_EXCEEDS_BILLED_SHARE'] THEN
      v_fails := v_fails || format(' (19) a rep got %s (hidden draft, then none), want the same words both times;', v_words);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (19) setup failed: %s;', SQLERRM);
  END;

  -- 20 (M17): a return whose units were all on no invoice has nothing to credit, and no credit memo is started.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 5, '20-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '20-' || v_suffix);
    PERFORM pg_temp.a2_short_bill(v_inv, 2, '20-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '20-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 2, '20a-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '20a-' || v_suffix);
    v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 3, '20b-' || v_suffix);
    PERFORM receive_return(v_ret2, v_admin, 'smk-a2-rc-20b-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    IF v_x9 THEN
      -- the first return of 2 is now the all-unbilled one; the 3 take 1 unbilled unit and both billed ones
      IF NOT EXISTS (SELECT 1 FROM returns WHERE id = v_ret AND status = 'credited' AND total_credit_cents = 0
                      AND credit_invoice_id IS NULL AND notes LIKE '%none of these units was billed%') THEN
        v_fails := v_fails || format(' (20) a return of only unbilled units is %s, want credited at $0 with a note and no memo;',
          (SELECT status || '/' || total_credit_cents || '/' || coalesce(credit_invoice_id::text, 'no memo') FROM returns WHERE id = v_ret));
      END IF;
      PERFORM issue_return_credit(v_ret2, v_admin, 'smk-a2-ic-20b-' || v_suffix);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      IF NOT EXISTS (SELECT 1 FROM returns WHERE id = v_ret2 AND status = 'credited' AND total_credit_cents = 9360
                      AND credit_invoice_id IS NOT NULL) THEN
        v_fails := v_fails || format(' (20) a return of 3 with 1 never billed is %s, want credited 9360 with a memo;',
          (SELECT status || '/' || total_credit_cents || '/' || coalesce(credit_invoice_id::text, 'no memo') FROM returns WHERE id = v_ret2));
      END IF;
    ELSE
    BEGIN
      PERFORM issue_return_credit(v_ret2, v_admin, 'smk-a2-ic-20b-' || v_suffix);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      IF NOT EXISTS (SELECT 1 FROM returns WHERE id = v_ret2 AND status = 'credited' AND total_credit_cents = 0
                      AND credit_invoice_id IS NULL AND notes LIKE '%none of these units was billed%') THEN
        v_fails := v_fails || format(' (20) a return of only unbilled units is %s, want credited at $0 with a note and no memo;',
          (SELECT status || '/' || total_credit_cents || '/' || coalesce(credit_invoice_id::text, 'no memo') FROM returns WHERE id = v_ret2));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (20) closing a return of only unbilled units failed: %s;', SQLERRM);
    END;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (20) setup failed: %s;', SQLERRM);
  END;

  -- 21 (M19): the Returns preview lists the draft lines too, so draft units read as "post it first".
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 8, '21-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '21a-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '21a-' || v_suffix);
    PERFORM pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, '21b-' || v_suffix);
    BEGIN
      EXECUTE 'SELECT string_agg(lot_qty::numeric(12,2)::text || CASE WHEN on_draft THEN ''d'' ELSE ''p'' END, '','' ORDER BY on_draft)
                 FROM get_return_line_sources($1, $2)' INTO v_txt USING v_order, v_customer;
      IF v_txt IS DISTINCT FROM '5.00p,3.00d' THEN
        v_fails := v_fails || format(' (21) the preview lines are [%s], want 5 posted and 3 on a draft;', v_txt);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (21) the preview does not list draft lines: %s;', SQLERRM);
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (21) setup failed: %s;', SQLERRM);
  END;

  -- Sol round 2 fixes (28 Nov). A2 only; each failed on A2 at 4f37eb4f7 and passes after its fix.
  -- 22 (H1): a sales rep never sees a draft it cannot read in the preview.
  DECLARE
    v_rep uuid;
  BEGIN
    SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 8, '22-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 5, '22a-' || v_suffix);
    UPDATE invoices SET salesman_id = v_rep, created_by = v_rep WHERE id = v_inv;
    PERFORM pg_temp.a2_post(v_inv, '22a-' || v_suffix);
    PERFORM pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, '22b-' || v_suffix);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
    EXECUTE 'SELECT count(*) FILTER (WHERE on_draft)::text || ''/'' || count(*) FROM get_return_line_sources($1, $2)'
      INTO v_txt USING v_order, v_customer;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    IF v_txt IS DISTINCT FROM '0/1' THEN
      v_fails := v_fails || format(' (22) a rep sees %s preview rows (drafts/all), want only its posted lot;', v_txt);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (22) setup failed: %s;', SQLERRM);
  END;

  -- 23 (H2): a rep cannot receive a return whose unbilled units were billed since on an invoice it cannot read.
  DECLARE
    v_rep uuid;
  BEGIN
    SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 8, '23-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 8, '23-' || v_suffix);
    PERFORM pg_temp.a2_short_bill(v_inv, 5, '23-' || v_suffix);
    UPDATE invoices SET salesman_id = v_rep, created_by = v_rep WHERE id = v_inv;
    PERFORM pg_temp.a2_post(v_inv, '23a-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 8, '23-' || v_suffix);
    IF v_x9 THEN
      -- the 3 unbilled are held, so no later invoice can bill them: the invoice it is priced from turns unreadable
      UPDATE invoices SET salesman_id = v_admin, created_by = v_admin WHERE id = v_inv;
      IF EXISTS (SELECT 1 FROM invoices WHERE id = v_inv AND (salesman_id = v_rep OR created_by = v_rep)) THEN
        RAISE EXCEPTION 'the invoice is still the rep''s';
      END IF;
    ELSE
      PERFORM create_invoice_for_unbilled_delivery(pg_temp.a2_delivery_of(v_inv), v_admin, 'smk-a2-rest-23' || v_suffix, 'rest_delivery');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      SELECT id INTO v_inv_b FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo' AND id <> v_inv
         AND deleted_at IS NULL AND status IN ('draft', 'unposted');
      UPDATE invoices SET salesman_id = v_admin, created_by = v_admin WHERE id = v_inv_b;
      PERFORM pg_temp.a2_post(v_inv_b, '23b-' || v_suffix);
    END IF;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
    BEGIN
      PERFORM receive_return(v_ret, v_rep, 'smk-a2-rc-23-' || v_suffix);
      v_txt := 'received at ' || (SELECT extended_cents FROM return_items WHERE return_id = v_ret);
    EXCEPTION WHEN OTHERS THEN
      v_txt := split_part(SQLERRM, ':', 1);
    END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    IF v_txt IS DISTINCT FROM 'RETURN_SPLIT_INVOICE_NOT_VISIBLE' THEN
      v_fails := v_fails || format(' (23) a rep receiving a return priced from an invoice it cannot read got: %s;', v_txt);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (23) setup failed: %s;', SQLERRM);
  END;

  -- 24 (H3): a return of 8 with 5 recorded from invoice A and 3 unbilled; A is voided and re-billed at another price: the
  --      recorded parts are refused, never silently swapped for the new invoice.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 8, '24-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 8, '24-' || v_suffix);
    PERFORM pg_temp.a2_short_bill(v_inv, 5, '24-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '24a-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 8, '24-' || v_suffix);
    PERFORM void_invoice(v_inv, 'Rolled-back smoke: re-billed at another price', 'smk-a2-void-24' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.a2_price(v_order, 50);
    PERFORM create_invoice_for_unbilled_delivery(pg_temp.a2_delivery_of(v_inv), v_admin, 'smk-a2-rebill-24' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    SELECT id INTO v_inv_b FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo' AND id <> v_inv
       AND deleted_at IS NULL AND status IN ('draft', 'unposted');
    PERFORM pg_temp.a2_post(v_inv_b, '24b-' || v_suffix);
    BEGIN
      PERFORM receive_return(v_ret, v_admin, 'smk-a2-rc-24-' || v_suffix);
      v_fails := v_fails || format(' (24) a return whose recorded invoice was voided was re-priced from the new one at %s cents;',
        (SELECT extended_cents FROM return_items WHERE return_id = v_ret));
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_SOURCE_LINE_CHANGED%' THEN
        v_fails := v_fails || format(' (24) the refusal is not RETURN_SOURCE_LINE_CHANGED: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (24) setup failed: %s;', SQLERRM);
  END;

  -- 25 (H4): lot A ($100) was credited $150 by an old return; one unit of lot B ($100) is held to the $50 left of the
  --      line, and the receipt re-check agrees (no endless "cancel and recreate").
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 100, 2, '25-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 1, '25a-' || v_suffix);
    UPDATE invoice_items SET created_at = created_at - interval '1 day' WHERE id = pg_temp.a2_line(v_inv);
    PERFORM pg_temp.a2_post(v_inv, '25a-' || v_suffix);
    v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 1, '25b-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv_b, '25b-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 150);
    v_ret := pg_temp.a2_legacy_return(v_admin, v_customer, v_order, 1, 15000, 'unrecorded');
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '25a-' || v_suffix);
    IF v_credit <> 15000 OR pg_temp.a2_credit_lines(v_ret) IS DISTINCT FROM pg_temp.a2_line(v_inv)::text || ':-15000' THEN
      RAISE EXCEPTION 'the old credit is % on [%], want 15000 on lot A', v_credit, pg_temp.a2_credit_lines(v_ret);
    END IF;
    PERFORM pg_temp.a2_price(v_order, 100);
    v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 1, '25b-' || v_suffix);
    BEGIN
      v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, '25b-' || v_suffix);
      IF v_credit2 IS DISTINCT FROM 5000 THEN
        v_fails := v_fails || format(' (25) one unit of lot B after a $150 credit on lot A credited %s cents, want 5000;', v_credit2);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (25) one unit of lot B after a $150 credit on lot A failed: %s;', SQLERRM);
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (25) setup failed: %s;', SQLERRM);
  END;

  -- 26 (H5): while an older open return of the line priced the old way is not credited, an order-price return is not
  --      re-priced at receive.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '26-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 10, '26-' || v_suffix);
    PERFORM pg_temp.a2_short_bill(v_inv, 5, '26-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '26-' || v_suffix);
    v_ret := pg_temp.a2_legacy_return(v_admin, v_customer, v_order, 5, 4680, 'unrecorded');
    v_ret2 := pg_temp.a2_legacy_return(v_admin, v_customer, v_order, 5, 4680, 'order_price');
    BEGIN
      PERFORM receive_return(v_ret2, v_admin, 'smk-a2-rc-26-' || v_suffix);
      v_fails := v_fails || ' (26) an order-price return was re-priced while an older old-way return of the line is open;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_OLDER_RETURN_AT_ORDER_PRICE%' THEN
        v_fails := v_fails || format(' (26) the refusal is not RETURN_OLDER_RETURN_AT_ORDER_PRICE: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (26) setup failed: %s;', SQLERRM);
  END;

  -- 27 (H6): one order line spelled in upper and lower case is a duplicate.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '27-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 10, '27-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '27-' || v_suffix);
    BEGIN
      PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
        (SELECT jsonb_build_array(
           jsonb_build_object('order_item_id', lower(oi.id::text), 'quantity', 4, 'condition', 'unopened'),
           jsonb_build_object('order_item_id', upper(oi.id::text), 'quantity', 4, 'condition', 'unopened'))
           FROM order_items oi WHERE oi.order_id = v_order), 'smk-a2-ret-27' || v_suffix);
      v_fails := v_fails || ' (27) two spellings of one order line made two return lines;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'DUPLICATE_RETURN_ORDER_ITEM%' THEN
        v_fails := v_fails || format(' (27) the refusal is not DUPLICATE_RETURN_ORDER_ITEM: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (27) setup failed: %s;', SQLERRM);
  END;

  -- 32 (#20): a retry key used for one return's credit never replays it for another return.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '32-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 10, '32-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '32-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 1, '32a-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '32a-' || v_suffix);
    v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 1, '32b-' || v_suffix);
    PERFORM receive_return(v_ret2, v_admin, 'smk-a2-rc-32b-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    BEGIN
      PERFORM _issue_return_credit_impl(v_ret2, v_admin, 'smk-a2-ic-32a-' || v_suffix);
      v_fails := v_fails || format(' (32) another return''s retry key was replayed (this return is %s);',
        (SELECT status FROM returns WHERE id = v_ret2));
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'IDEMPOTENCY_KEY_REUSED%' THEN
        v_fails := v_fails || format(' (32) the refusal is not IDEMPOTENCY_KEY_REUSED: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (32) setup failed: %s;', SQLERRM);
  END;

  -- 34 (#23; Sol r3 H1, Taha): units billed but whose line is already fully credited by an old credit are refused, to be
  --      credited by hand (their cost may need reversing); the return stays received.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 100, 3, '34-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, '34-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 300);
    v_ret := pg_temp.a2_legacy_return(v_admin, v_customer, v_order, 1, 30000, 'unrecorded');
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '34a-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 100);
    PERFORM pg_temp.a2_post(v_inv, '34-' || v_suffix);
    v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 2, '34b-' || v_suffix);
    PERFORM receive_return(v_ret2, v_admin, 'smk-a2-rc-34b-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    BEGIN
      PERFORM issue_return_credit(v_ret2, v_admin, 'smk-a2-ic-34b-' || v_suffix);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      v_fails := v_fails || format(' (34) billed units with nothing left to credit were closed (%s), want RETURN_CREDIT_BY_HAND;',
        (SELECT status || '/' || total_credit_cents FROM returns WHERE id = v_ret2));
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_CREDIT_BY_HAND%' THEN
        v_fails := v_fails || format(' (34) the refusal is not RETURN_CREDIT_BY_HAND: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (34) setup failed: %s;', SQLERRM);
  END;

  -- Sol round 3 fixes (28 Nov). A2 only; each failed on A2 at 40065ed53 and passes after its fix.
  -- 35 (H3): lot A ($100) credited $150 by an old return; a return of 2 records $50 from lot B and 1 unit on no invoice;
  --      once that unit is billed (lot C, $100), the return is priced again from B and C within what is left ($150).
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 100, 3, '35-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 1, '35a-' || v_suffix);
    UPDATE invoice_items SET created_at = created_at - interval '1 day' WHERE id = pg_temp.a2_line(v_inv);
    PERFORM pg_temp.a2_post(v_inv, '35a-' || v_suffix);
    v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 2, '35b-' || v_suffix);
    PERFORM pg_temp.a2_short_bill(v_inv_b, 1, '35-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv_b, '35b-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 150);
    v_ret := pg_temp.a2_legacy_return(v_admin, v_customer, v_order, 1, 15000, 'unrecorded');
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '35a-' || v_suffix);
    IF pg_temp.a2_credit_lines(v_ret) IS DISTINCT FROM pg_temp.a2_line(v_inv)::text || ':-15000' THEN
      RAISE EXCEPTION 'the old credit is not $150 on lot A: [%]', pg_temp.a2_credit_lines(v_ret);
    END IF;
    PERFORM pg_temp.a2_price(v_order, 100);
    v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 2, '35b-' || v_suffix);
    IF (SELECT extended_cents FROM return_items WHERE return_id = v_ret2) <> 5000 THEN
      RAISE EXCEPTION 'the return of 2 is not $50 from lot B with 1 unbilled';
    END IF;
    IF v_x9 THEN
      BEGIN
        PERFORM create_invoice_for_unbilled_delivery(pg_temp.a2_delivery_of(v_inv_b), v_admin, 'smk-a2-rest-35' || v_suffix, 'rest_delivery');
        v_fails := v_fails || ' (35) Bill the rest billed the unit an approved return holds;';
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'UNBILLED_SCOPE_CHANGED%' THEN
          v_fails := v_fails || format(' (35) the held-unit refusal is not UNBILLED_SCOPE_CHANGED: %s;', SQLERRM);
        END IF;
      END;
      v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, '35b-' || v_suffix);
      IF v_credit2 IS DISTINCT FROM 5000 THEN
        v_fails := v_fails || format(' (35) with 1 unit never billed the return credited %s cents, want 5000 (what is left of lot B);', v_credit2);
      END IF;
    ELSE
    PERFORM create_invoice_for_unbilled_delivery(pg_temp.a2_delivery_of(v_inv_b), v_admin, 'smk-a2-rest-35' || v_suffix, 'rest_delivery');
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    SELECT id INTO v_txt FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo' AND id NOT IN (v_inv, v_inv_b)
       AND deleted_at IS NULL AND status IN ('draft', 'unposted');
    PERFORM pg_temp.a2_post(v_txt::uuid, '35c-' || v_suffix);
    BEGIN
      v_credit2 := pg_temp.a2_settle(v_admin, v_ret2, '35b-' || v_suffix);
      IF v_credit2 IS DISTINCT FROM 15000 THEN
        v_fails := v_fails || format(' (35) once the unbilled unit was billed, the return credited %s cents, want 15000 (what is left of the line);', v_credit2);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (35) once the unbilled unit was billed, the return failed: %s;', SQLERRM);
    END;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (35) setup failed: %s;', SQLERRM);
  END;

  -- 36 (H4): a sales rep's preview shows 0 for old credits from a credit memo it cannot read.
  DECLARE
    v_rep uuid;
  BEGIN
    SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 100, 3, '36-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, '36-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 150);
    v_ret := pg_temp.a2_legacy_return(v_admin, v_customer, v_order, 1, 15000, 'unrecorded');
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '36a-' || v_suffix);
    PERFORM pg_temp.a2_price(v_order, 100);
    UPDATE invoices SET salesman_id = v_rep, created_by = v_rep WHERE id = v_inv;
    PERFORM pg_temp.a2_post(v_inv, '36-' || v_suffix);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
    EXECUTE 'SELECT string_agg(unlinked_cents::text, '','') FROM get_return_line_sources($1, $2)' INTO v_txt USING v_order, v_customer;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    IF v_txt IS DISTINCT FROM '0' THEN
      v_fails := v_fails || format(' (36) a rep''s preview shows %s cents from a credit memo it cannot read, want 0;', v_txt);
    END IF;
    EXECUTE 'SELECT string_agg(unlinked_cents::text, '','') FROM get_return_line_sources($1, $2)' INTO v_txt USING v_order, v_customer;
    IF v_txt IS DISTINCT FROM '15000' THEN
      v_fails := v_fails || format(' (36) an admin''s preview shows %s cents of old credits, want 15000;', v_txt);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (36) setup failed: %s;', SQLERRM);
  END;

  -- 37 (#8): a received return with no lines never closes at $0 (regression pin: the source check refuses it first).
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 2, '37-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 2, '37-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '37-' || v_suffix);
    INSERT INTO returns (return_number, customer_id, order_id, reason, requested_by, status, approved_by, approved_at, received_by, received_at)
      VALUES (next_return_number(), v_customer, v_order, 'other', v_admin, 'received', v_admin, now(), v_admin, now()) RETURNING id INTO v_ret;
    BEGIN
      PERFORM issue_return_credit(v_ret, v_admin, 'smk-a2-ic-37-' || v_suffix);
      v_fails := v_fails || format(' (37) a return with no lines was closed (%s);', (SELECT status FROM returns WHERE id = v_ret));
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_SOURCE_NOT_VERIFIED%' THEN
        v_fails := v_fails || format(' (37) the refusal is not RETURN_SOURCE_NOT_VERIFIED: %s;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (37) setup failed: %s;', SQLERRM);
  END;

  -- Sol round 4 fixes (30 Nov). A2 only; each failed on A2 at 9e0659da3 and passes after its fix.
  -- 38 (H1): a sales rep's preview shows 0 used on a line credited by a credit memo it cannot read.
  DECLARE
    v_rep uuid;
  BEGIN
    SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 100, 3, '38-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 3, '38-' || v_suffix);
    UPDATE invoices SET salesman_id = v_rep, created_by = v_rep WHERE id = v_inv;
    PERFORM pg_temp.a2_post(v_inv, '38-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 1, '38-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '38-' || v_suffix);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
    EXECUTE 'SELECT string_agg(used_qty::numeric(12,2)::text || ''/'' || used_cents, '','') FROM get_return_line_sources($1, $2)'
      INTO v_txt USING v_order, v_customer;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    IF v_txt IS DISTINCT FROM '0.00/0' THEN
      v_fails := v_fails || format(' (38) a rep''s preview shows %s used (qty/cents) from a credit memo it cannot read, want 0.00/0;', v_txt);
    END IF;
    EXECUTE 'SELECT string_agg(used_qty::numeric(12,2)::text || ''/'' || used_cents, '','') FROM get_return_line_sources($1, $2)'
      INTO v_txt USING v_order, v_customer;
    IF v_txt IS DISTINCT FROM '1.00/10000' THEN
      v_fails := v_fails || format(' (38) an admin''s preview shows %s used, want 1.00/10000;', v_txt);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (38) setup failed: %s;', SQLERRM);
  END;

  -- 39 (H2): a sales rep reads only the sources of a return that are on an invoice it can read.
  DECLARE
    v_rep uuid;
    v_seen integer;
  BEGIN
    SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 2, '39-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 1, '39a-' || v_suffix);
    UPDATE invoices SET salesman_id = v_rep, created_by = v_rep WHERE id = v_inv;
    PERFORM pg_temp.a2_post(v_inv, '39a-' || v_suffix);
    v_inv_b := pg_temp.a2_deliver(v_admin, v_order, v_customer, 1, '39b-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv_b, '39b-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 2, '39-' || v_suffix);
    IF (SELECT count(*) FROM return_item_sources s JOIN return_items ri ON ri.id = s.return_item_id WHERE ri.return_id = v_ret) <> 2 THEN
      RAISE EXCEPTION 'the return of 2 is not credited from both invoices';
    END IF;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
    BEGIN
      EXECUTE 'SET LOCAL ROLE authenticated';
      SELECT count(*) INTO v_seen FROM return_item_sources s JOIN return_items ri ON ri.id = s.return_item_id WHERE ri.return_id = v_ret;
      RAISE EXCEPTION 'A2_UNDO_ROLE';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM <> 'A2_UNDO_ROLE' THEN RAISE; END IF;
    END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    IF v_seen IS DISTINCT FROM 1 THEN
      v_fails := v_fails || format(' (39) a rep reads %s of the return''s 2 sources, want 1 (the one on the invoice it can read);', v_seen);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (39) setup failed: %s;', SQLERRM);
  END;

  -- 40 (H5): an all-unbilled return closes at $0 only where the credit itself could: never into a closed period, never
  --      when the return is deleted.
  BEGIN
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 8, '40-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 8, '40-' || v_suffix);
    PERFORM pg_temp.a2_short_bill(v_inv, 2, '40-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '40-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 2, '40a-' || v_suffix);
    v_credit := pg_temp.a2_settle(v_admin, v_ret, '40a-' || v_suffix);
    v_ret2 := pg_temp.a2_return(v_admin, v_customer, v_order, 3, '40b-' || v_suffix);
    PERFORM receive_return(v_ret2, v_admin, 'smk-a2-rc-40b-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    BEGIN
      -- fixture only (M7, 20270319130000: a month with unposted invoices cannot be closed): this chain's own drafts of
      -- the month are cancelled inside this block, which is undone below with the closed period
      UPDATE invoices SET status = 'cancelled'
       WHERE status IN ('draft', 'unposted') AND deleted_at IS NULL
         AND invoice_date BETWEEN date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date)::date
                              AND (date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date) + interval '1 month - 1 day')::date;
      INSERT INTO accounting_periods (period_start, period_end, status, closed_at, notes)
      VALUES (date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date)::date,
              (date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date) + interval '1 month - 1 day')::date,
              'closed', now(), 'Rolled-back smoke; A2 $0 close in a closed period');
      BEGIN
        PERFORM issue_return_credit(v_ret2, v_admin, 'smk-a2-ic-40p-' || v_suffix);
        v_txt := 'closed: ' || coalesce((SELECT status FROM returns WHERE id = v_ret2), 'no row');
      EXCEPTION WHEN OTHERS THEN
        v_txt := SQLERRM;
      END;
      RAISE EXCEPTION 'A2_UNDO_PERIOD';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM <> 'A2_UNDO_PERIOD' THEN RAISE; END IF;
    END;
    IF v_txt IS NULL OR v_txt NOT LIKE '%falls in closed accounting period%' THEN
      v_fails := v_fails || format(' (40) an all-unbilled return in a closed period got: %s;', v_txt);
    END IF;
    -- a deleted return still marked received (written as such: the RPCs never leave one)
    INSERT INTO returns (return_number, customer_id, order_id, reason, requested_by, status, approved_by, approved_at,
        received_by, received_at, deleted_at)
      VALUES (next_return_number(), v_customer, v_order, 'other', v_admin, 'received', v_admin, now(), v_admin, now(), now())
      RETURNING id INTO v_ret;
    INSERT INTO return_items (return_id, order_item_id, product_id, product_name, quantity, unit, unit_price_cents,
        extended_cents, condition, restock, sort_order, priced_from)
      -- 1 unit: all that is still on no invoice beside the returns of 2 and 3 (more would be a billed credit)
      SELECT v_ret, oi.id, oi.product_id, oi.product_name, 1, coalesce(oi.unit_size, 'ea'), 0, 0, 'unopened', false, 0, 'invoice_lines'
        FROM order_items oi WHERE oi.order_id = v_order;
    BEGIN
      PERFORM issue_return_credit(v_ret, v_admin, 'smk-a2-ic-40d-' || v_suffix);
      v_txt := 'closed: ' || coalesce((SELECT status FROM returns WHERE id = v_ret), 'no row');
    EXCEPTION WHEN OTHERS THEN
      v_txt := SQLERRM;
    END;
    IF v_txt IS NULL OR v_txt NOT LIKE 'RETURN_NOT_CREDITABLE%' THEN
      v_fails := v_fails || format(' (40) a deleted all-unbilled return got: %s;', v_txt);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (40) setup failed: %s;', SQLERRM);
  END;

  -- 41 (#14): a retry key replays a credit only to the user who used it.
  DECLARE
    v_admin2 uuid;
    v_key text := 'smk-a2-ic-41-' || v_suffix;
  BEGIN
    SELECT id INTO v_admin2 FROM profiles WHERE role = 'admin' AND is_active = true AND id <> v_admin ORDER BY created_at LIMIT 1;
    IF v_admin2 IS NULL THEN RAISE EXCEPTION 'needs a second active admin'; END IF;
    v_order := pg_temp.a2_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 2, '41-' || v_suffix);
    v_inv := pg_temp.a2_deliver(v_admin, v_order, v_customer, 2, '41-' || v_suffix);
    PERFORM pg_temp.a2_post(v_inv, '41-' || v_suffix);
    v_ret := pg_temp.a2_return(v_admin, v_customer, v_order, 1, '41-' || v_suffix);
    PERFORM receive_return(v_ret, v_admin, 'smk-a2-rc-41-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM _issue_return_credit_impl(v_ret, v_admin, v_key);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    BEGIN
      PERFORM _issue_return_credit_impl(v_ret, v_admin2, v_key);
      v_fails := v_fails || ' (41) the retry key replayed the credit for another supplied actor;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'ACTOR_MISMATCH%' THEN
        v_fails := v_fails || format(' (41) the supplied-actor refusal is not ACTOR_MISMATCH: %s;', SQLERRM);
      END IF;
    END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin2, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin2::text, true);
    BEGIN
      PERFORM _issue_return_credit_impl(v_ret, v_admin2, v_key);
      v_fails := v_fails || ' (41) the retry key replayed the credit for another signed-in user;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'IDEMPOTENCY_KEY_REUSED%' THEN
        v_fails := v_fails || format(' (41) the other-user refusal is not IDEMPOTENCY_KEY_REUSED: %s;', SQLERRM);
      END IF;
    END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    IF (_issue_return_credit_impl(v_ret, v_admin, v_key) ->> 'return_id') IS DISTINCT FROM v_ret::text THEN
      v_fails := v_fails || ' (41) the retry key no longer replays for the user who used it;';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (41) setup failed: %s;', SQLERRM);
  END;
  ELSE
    RAISE NOTICE 'A2 Sol round 1-4 cases 12-41 skipped: A2 is not applied';
  END IF;

  -- 8: never more than paid, over every credit this chain issued.
  SELECT string_agg(format('%s: %s cents for %s units, line allows %s', x.source, x.credited, x.qty, x.allowed), '; ')
    INTO v_txt
    FROM (
      SELECT coalesce(src.id::text, 'a credit line naming no sale line') AS source,
             sum(-cl.extended_cents) AS credited, sum(-cl.quantity) AS qty,
             CASE WHEN src.id IS NULL THEN -1  -- (Sol r1 M24) a credit line naming no sale line is always reported
                  ELSE least(public._standing_discount_net_cents_20261231(src.id),
                             ceil(public._standing_discount_net_cents_20261231(src.id) * sum(-cl.quantity) / src.quantity))::bigint
             END AS allowed
        FROM invoices ci
        JOIN orders o ON o.id = ci.order_id AND o.order_number LIKE 'SMK-A2-%' || v_suffix
         -- cases 13, 25 and 34 make old credits (no lot, or above a lot) on purpose
         AND o.order_number NOT LIKE 'SMK-A2-13-%' AND o.order_number NOT LIKE 'SMK-A2-25-%' AND o.order_number NOT LIKE 'SMK-A2-34-%'
         AND o.order_number NOT LIKE 'SMK-A2-35-%' AND o.order_number NOT LIKE 'SMK-A2-36-%'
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
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: A2 return credit line, cases 1-41';
END
$smoke$;
