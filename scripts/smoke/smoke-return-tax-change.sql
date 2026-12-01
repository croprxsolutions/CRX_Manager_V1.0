-- ============================================================================
-- ROLLED-BACK smoke: a return still credits after the sale's sales-tax box changes (issue #2066)
-- ----------------------------------------------------------------------------
-- Migration 20270409100000_return_tax_change_credit. Mason's rule (22 Nov): when tax changed after the return was
-- made, its credit re-prices to the taxed share, and is never more than the customer was charged on the posted
-- invoice, tax included.
--   A  Untaxed sale, return of 4 of 10 made and received at the order price; the box is ticked and the draft posts
--      taxed. The credit goes through at 4/10 of the posted total (tax included), not the order price, and the
--      return of the other 6 credits the rest: the two credits add up to the posted total, never more.
--   B  Same, but the box is ticked and the draft posts before the return is received: receive and credit both go
--      through at the taxed share, and the re-price is in the financial audit log.
--   C  Control: no tax change. The return credits the order price, as before.
--   D  Two returns of 4 made before the box is ticked: crediting one is refused while the other still carries the old
--      price (RETURN_REPRICE_OTHER_RETURN_PENDING) and nothing of the other changes; once the other is cancelled the
--      first credits 4/10 of the posted total.
--   E  A discount set on the draft after the whole sale was returned and received: the credit is the discounted
--      posted total, not refused because the stored order price is above what was billed.
--   F  create_return records how it priced each line: 'order_price' before the box is ticked, 'billed_share' after,
--      and a re-priced line keeps 'order_price' (its origin), so it re-prices again if more taxed lots post.
--   H  The first invoice posts untaxed, the box is ticked while the second is a draft, the return is received, then
--      the second posts: the credit is 4/10 of both posted invoices (only a POSTED tax or discount line re-prices).
--   G  While a return made before the tick is open, a newer return is refused (RETURN_OLDER_RETURN_AT_ORDER_PRICE);
--      once the older one is credited at its taxed share, the newer one is made and credits; each 4/10, together 8/10.
--   I  Mason's rule (26 Nov: "keep it simple"): 5 posted untaxed, the box ticked, 5 more on a taxed draft; a return of 8
--      waits while that lot is a draft (RETURN_UNITS_ON_DRAFT, post the draft first). Once it posts, the return
--      credits 8/10 of both lots (the tax included) with its tax in the ledger, and the return of the last 2 credits
--      the rest: together exactly what was charged, and the ledger refunds all the tax.
--   J  Units on no invoice at all stay refused once the sale has tax (RETURN_UNITS_NOT_INVOICED).
--   K  Same as I with the first lot posted TAXED: refused while the second lot is a draft, then 8/10 and the rest.
--   L  Tax-on comes from the order's box (Taha, 26 Nov): with the box ticked and the line on no live invoice at all,
--      a return made at the order price is refused (RETURN_UNITS_NOT_INVOICED), not credited at the order price.
--   M  A line from before this change ('unrecorded') keeps staging's refusal while a taxed draft holds the line:
--      5 posted untaxed, 5 on a taxed draft, an unrecorded return of 8 is refused (RETURN_SPLIT_SHARE_REPRICED).
--   N  A discount on another line's invoice counts for the whole sale (Taha, 27 Nov): line A posted with a discount,
--      line B on no invoice; a return of B is refused (RETURN_UNITS_NOT_INVOICED), not credited at the order price.
--   O  No draft, but another open return still carries the old, higher price: the refusal names that return
--      (RETURN_REPRICE_OTHER_RETURN_PENDING), never "post the draft".
--   P  create_return uses the same words as receive: 5 posted taxed and 5 on a taxed draft, a new return of 8 is
--      refused with RETURN_UNITS_ON_DRAFT.
--   Q  A sales rep who cannot read the posted invoice is refused for visibility first (RETURN_SPLIT_INVOICE_NOT_VISIBLE),
--      before any message that would describe the invoices.
--   R  A line billed at two prices is not re-priced automatically (Taha, 27 Nov: RETURN_REPRICE_MIXED_RATES; credit it by
--      hand until per-line pricing, A2): 5 billed and credited at the order price, the price changed (+$10, then -$1),
--      5 more billed taxed; a return of 1 is refused, never credited at a blend of the two prices.
--   S  At create, a rep who cannot read the draft keeps the old words (RETURN_QUANTITY_EXCEEDS_BILLED_SHARE), so the
--      refusal never reveals a draft the rep cannot see.
--   U  KNOWN LIMIT until A2 (pinned so A2 flips it): a return CREATED after a second, taxed lot at a higher price has
--      posted takes the pooled share at create (create_return's share pricing, as on staging): after 5 units were
--      credited at the first price, one returned unit of the second lot is credited more than that unit was billed.
--      With A2 applied (20270409110000) the case flips: that unit credits exactly what it was billed.
--   T  The posted-unit check runs even when the price does not change: a gal line with one posted lot in gal and one
--      in ea, the tax box ticked, a return at an unchanged price is refused at receive (RETURN_CREDIT_UNIT_MISMATCH)
--      before anything is restocked, not left for the credit to refuse.
--
-- Tax is written at commit (deferred triggers). This file runs as ONE statement, so each step ends with
-- SET CONSTRAINTS ALL IMMEDIATE / DEFERRED: the commit point of that call in the app.
--
-- HOW TO RUN: execute this whole file as ONE statement (psql -c, or Supabase MCP execute_sql).
-- It ALWAYS ends with RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so every fixture is rolled back.
-- Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_customer uuid;
  v_product public.products%ROWTYPE;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_order uuid;
  v_invoice uuid;
  v_item uuid;
  v_ret uuid;
  v_ret2 uuid;
  v_posted bigint;
  v_credit bigint;
  v_credit2 bigint;
  v_fails text := '';
BEGIN
  IF to_regclass('public.billing_m4_switch') IS NOT NULL THEN UPDATE public.billing_m4_switch SET enabled = true; END IF;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_customer FROM customers WHERE is_active = true ORDER BY created_at, id LIMIT 1;
  SELECT * INTO v_product FROM products
   WHERE is_active = true AND current_cost > 0 AND current_cost = round(current_cost, 2)
   ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_customer IS NULL OR v_product.id IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin, an active customer and an active product with a cost';
  END IF;

  EXECUTE $f$
    -- An untaxed sale of 10 at cost + $1.37, delivered, with its untaxed draft.
    CREATE FUNCTION pg_temp.rtx_sale(p_admin uuid, p_product uuid, p_cost numeric, p_customer uuid, p_tag text)
    RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_order uuid; v_delivery uuid;
    BEGIN
      INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
        VALUES ('SMK-RTX-' || p_tag, p_customer, CURRENT_DATE, 'confirmed', p_admin) RETURNING id INTO v_order;
      PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
      INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
        total_units_needed, total_price, quantity_delivered, quantity_remaining)
        VALUES (v_order, p_product, '[SMOKE] Return tax', 'gal', p_cost + 1.37, p_cost, 10, (p_cost + 1.37) * 10, 0, 10);
      PERFORM set_config('app.crx_below_cost_operation', '', true);
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        VALUES ('SMK-RTX-' || p_tag, v_order, p_customer, 'scheduled', CURRENT_DATE, p_admin) RETURNING id INTO v_delivery;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_delivery, oi.id, oi.product_id, oi.total_units_needed, 'gal' FROM order_items oi WHERE oi.order_id = v_order;
      PERFORM confirm_delivery(v_delivery, p_admin, 'smk-rtx-confirm-' || p_tag);
      PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', p_admin, NULL, NULL, NULL,
        'smk-rtx-complete-' || p_tag, NULL, 'no_proof', 'Rolled-back smoke; return tax change');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      IF NOT EXISTS (SELECT 1 FROM invoices WHERE delivery_id = v_delivery AND invoice_type <> 'credit_memo') THEN
        PERFORM create_invoice_for_unbilled_delivery(v_delivery, p_admin, 'smk-rtx-invoice-' || p_tag);
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      END IF;
      RETURN v_order;
    END $b$;
    -- A return of p_qty of the sale's one line, approved.
    CREATE FUNCTION pg_temp.rtx_return(p_admin uuid, p_customer uuid, p_order uuid, p_qty numeric, p_tag text)
    RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_ret uuid;
    BEGIN
      v_ret := (create_return(jsonb_build_object('customer_id', p_customer, 'order_id', p_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', p_qty, 'condition', 'unopened', 'restock', false))
           FROM order_items oi WHERE oi.order_id = p_order),
        'smk-rtx-ret-' || p_tag) ->> 'return_id')::uuid;
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM approve_return(v_ret, p_admin, 'smk-rtx-ap-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      RETURN v_ret;
    END $b$;
    -- Deliver p_qty more of the sale's line; its invoice is a draft.
    CREATE FUNCTION pg_temp.rtx_deliver(p_admin uuid, p_order uuid, p_customer uuid, p_qty numeric, p_tag text)
    RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_delivery uuid;
    BEGIN
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        VALUES ('SMK-RTX-' || p_tag, p_order, p_customer, 'scheduled', CURRENT_DATE, p_admin) RETURNING id INTO v_delivery;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_delivery, oi.id, oi.product_id, p_qty, 'gal' FROM order_items oi WHERE oi.order_id = p_order;
      PERFORM confirm_delivery(v_delivery, p_admin, 'smk-rtx-confirm-' || p_tag);
      PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', p_admin, NULL, NULL, NULL,
        'smk-rtx-complete-' || p_tag, NULL, 'no_proof', 'Rolled-back smoke; return tax change');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      IF NOT EXISTS (SELECT 1 FROM invoices WHERE delivery_id = v_delivery AND invoice_type <> 'credit_memo') THEN
        PERFORM create_invoice_for_unbilled_delivery(v_delivery, p_admin, 'smk-rtx-invoice-' || p_tag);
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      END IF;
      RETURN (SELECT id FROM invoices WHERE delivery_id = v_delivery AND invoice_type <> 'credit_memo');
    END $b$;
    -- An order of 10 at cost + $1.37, nothing delivered yet.
    CREATE FUNCTION pg_temp.rtx_order(p_admin uuid, p_product uuid, p_cost numeric, p_customer uuid, p_tag text)
    RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_order uuid;
    BEGIN
      INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
        VALUES ('SMK-RTX-' || p_tag, p_customer, CURRENT_DATE, 'confirmed', p_admin) RETURNING id INTO v_order;
      PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
      INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
        total_units_needed, total_price, quantity_delivered, quantity_remaining)
        VALUES (v_order, p_product, '[SMOKE] Return tax two lots', 'gal', p_cost + 1.37, p_cost, 10, (p_cost + 1.37) * 10, 0, 10);
      PERFORM set_config('app.crx_below_cost_operation', '', true);
      RETURN v_order;
    END $b$;
    -- The tax the ledger froze for a return's credit (negative: a refund).
    CREATE FUNCTION pg_temp.rtx_ledger(p_ret uuid) RETURNS bigint LANGUAGE sql AS $b$
      SELECT sum(c.tax_cents)::bigint FROM credit_memo_sales_tax c JOIN returns r ON r.credit_invoice_id = c.invoice_id
       WHERE r.id = p_ret $b$;
    CREATE FUNCTION pg_temp.rtx_tax(p_invoices uuid[]) RETURNS bigint LANGUAGE sql AS $b$
      SELECT coalesce(sum(extended_cents), 0)::bigint FROM invoice_items
       WHERE invoice_id = ANY (p_invoices) AND charge_type = 'sales_tax' $b$;
    CREATE FUNCTION pg_temp.rtx_step(p_call text) RETURNS void LANGUAGE plpgsql AS $b$
    BEGIN
      EXECUTE p_call;
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END $b$;
    CREATE FUNCTION pg_temp.rtx_credit(p_ret uuid) RETURNS bigint LANGUAGE sql AS $b$
      SELECT abs(i.total_amount_cents) FROM returns r JOIN invoices i ON i.id = r.credit_invoice_id WHERE r.id = p_ret $b$;
  $f$;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  -- No standing discount, so before the box is ticked the line is priced at the order price (not a share).
  UPDATE customers SET standing_discount_pct = 0 WHERE id = v_customer;

  -- A: ticked after the return is received.
  BEGIN
    v_order := pg_temp.rtx_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 'a-' || v_suffix);
    SELECT id INTO v_invoice FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo';
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 4, 'a-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-a-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-a-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-a-' || v_suffix));
    IF NOT EXISTS (SELECT 1 FROM invoice_items WHERE invoice_id = v_invoice AND charge_type = 'sales_tax') THEN
      RAISE EXCEPTION 'the posted sale has no tax line';
    END IF;
    v_posted := (SELECT total_amount_cents FROM invoices WHERE id = v_invoice);
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-ic-a-' || v_suffix));
      v_credit := pg_temp.rtx_credit(v_ret);
      IF v_credit IS DISTINCT FROM round(v_posted * 4 / 10.0)::bigint THEN
        v_fails := v_fails || format(' (A) the credit after the box was ticked is %s cents, want 4/10 of the posted %s (tax included);', v_credit, v_posted);
      END IF;
      -- #2091: the ledger records the tax inside this credit, as a refund (negative), at the sale's rate
      IF (SELECT sum(c.tax_cents) FROM credit_memo_sales_tax c JOIN returns r ON r.credit_invoice_id = c.invoice_id WHERE r.id = v_ret)
         IS DISTINCT FROM round(-v_credit * (SELECT sum(extended_cents) FROM invoice_items WHERE invoice_id = v_invoice AND charge_type = 'sales_tax')::numeric / v_posted)::bigint THEN
        v_fails := v_fails || ' (A) the tax ledger does not record the credit''s tax as a refund at the sale''s rate;';
      END IF;
      v_ret2 := pg_temp.rtx_return(v_admin, v_customer, v_order, 6, 'a2-' || v_suffix);
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret2, v_admin, 'smk-rtx-rc-a2-' || v_suffix));
      PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret2, v_admin, 'smk-rtx-ic-a2-' || v_suffix));
      v_credit2 := pg_temp.rtx_credit(v_ret2);
      IF v_credit + v_credit2 IS DISTINCT FROM v_posted THEN
        v_fails := v_fails || format(' (A) the two credits add up to %s cents, want the posted %s, never more;', v_credit + v_credit2, v_posted);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || ' (A) the credit after the box was ticked failed: ' || SQLERRM || ';';
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (A) setup failed: ' || SQLERRM || ';';
  END;

  -- B: ticked (and posted) after the return is made, before it is received.
  BEGIN
    v_order := pg_temp.rtx_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 'b-' || v_suffix);
    SELECT id INTO v_invoice FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo';
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 4, 'b-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-b-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-b-' || v_suffix));
    v_posted := (SELECT total_amount_cents FROM invoices WHERE id = v_invoice);
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-b-' || v_suffix));
      IF (SELECT extended_cents FROM return_items WHERE return_id = v_ret) IS DISTINCT FROM round(v_posted * 4 / 10.0)::bigint
         OR NOT EXISTS (SELECT 1 FROM financial_audit_log WHERE entity_type = 'return' AND entity_id = v_ret
                         AND operation_type = 'return_received' AND description LIKE 'Return re-priced%') THEN
        v_fails := v_fails || ' (B) receiving did not re-price the return to the taxed share, with an audit row;';
      END IF;
      PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-ic-b-' || v_suffix));
      v_credit := pg_temp.rtx_credit(v_ret);
      IF v_credit IS DISTINCT FROM round(v_posted * 4 / 10.0)::bigint THEN
        v_fails := v_fails || format(' (B) the credit is %s cents, want 4/10 of the posted %s (tax included);', v_credit, v_posted);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM financial_audit_log
                      WHERE entity_type = 'return' AND entity_id = v_ret AND description LIKE 'Return re-priced%') THEN
        v_fails := v_fails || ' (B) the re-price is not in the financial audit log;';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || ' (B) receiving or crediting after the box was ticked failed: ' || SQLERRM || ';';
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (B) setup failed: ' || SQLERRM || ';';
  END;

  -- C: control, no tax change: the order price.
  BEGIN
    v_order := pg_temp.rtx_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 'c-' || v_suffix);
    SELECT id INTO v_invoice FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo';
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-c-' || v_suffix));
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 4, 'c-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-c-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-ic-c-' || v_suffix));
    IF pg_temp.rtx_credit(v_ret) IS DISTINCT FROM round(4 * (v_product.current_cost + 1.37) * 100)::bigint THEN
      v_fails := v_fails || format(' (C) the untaxed return credits %s cents, want the order price;', pg_temp.rtx_credit(v_ret));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (C) the untaxed return failed: ' || SQLERRM || ';';
  END;

  -- D: two returns made before the box is ticked.
  BEGIN
    v_order := pg_temp.rtx_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 'd-' || v_suffix);
    SELECT id INTO v_invoice FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo';
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 4, 'd1-' || v_suffix);
    v_ret2 := pg_temp.rtx_return(v_admin, v_customer, v_order, 4, 'd2-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-d-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-d-' || v_suffix));
    v_posted := (SELECT total_amount_cents FROM invoices WHERE id = v_invoice);
    v_credit2 := (SELECT extended_cents FROM return_items WHERE return_id = v_ret2);
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-d1-' || v_suffix));
      v_fails := v_fails || ' (D) receiving one return while another still carries the old price was not refused;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_REPRICE_OTHER_RETURN_PENDING%' THEN
        v_fails := v_fails || ' (D) the refusal is not RETURN_REPRICE_OTHER_RETURN_PENDING: ' || SQLERRM || ';';
      END IF;
    END;
    IF (SELECT extended_cents FROM return_items WHERE return_id = v_ret2) IS DISTINCT FROM v_credit2 THEN
      v_fails := v_fails || ' (D) the other return''s price changed;';
    END IF;
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT cancel_return(%L, %L, %L, %L)', v_ret2, 'Recreate at the taxed price', v_admin, 'smk-rtx-cx-d2-' || v_suffix));
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-d1b-' || v_suffix));
      PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-ic-d1-' || v_suffix));
      IF pg_temp.rtx_credit(v_ret) IS DISTINCT FROM round(v_posted * 4 / 10.0)::bigint THEN
        v_fails := v_fails || format(' (D) after the other was cancelled the credit is %s cents, want 4/10 of the posted %s;', pg_temp.rtx_credit(v_ret), v_posted);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || ' (D) crediting after the other return was cancelled failed: ' || SQLERRM || ';';
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (D) setup failed: ' || SQLERRM || ';';
  END;

  -- E: a discount set after the whole sale was returned and received.
  BEGIN
    v_order := pg_temp.rtx_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 'e-' || v_suffix);
    SELECT id INTO v_invoice FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo';
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 10, 'e-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-e-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT set_invoice_standing_discount(%L, 10, %L)', v_invoice, 'smk-rtx-disc-e-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-e-' || v_suffix));
    IF NOT EXISTS (SELECT 1 FROM invoice_items WHERE invoice_id = v_invoice AND charge_type = 'standing_discount') THEN
      RAISE EXCEPTION 'the posted sale has no discount line';
    END IF;
    v_posted := (SELECT total_amount_cents FROM invoices WHERE id = v_invoice);
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-ic-e-' || v_suffix));
      IF pg_temp.rtx_credit(v_ret) IS DISTINCT FROM v_posted THEN
        v_fails := v_fails || format(' (E) the whole return credits %s cents, want the discounted posted %s;', pg_temp.rtx_credit(v_ret), v_posted);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || ' (E) crediting after a discount was set failed: ' || SQLERRM || ';';
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (E) setup failed: ' || SQLERRM || ';';
  END;

  -- F and G: how each line was priced; a newer return waits while an older order-price one is open.
  BEGIN
    v_order := pg_temp.rtx_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 'g-' || v_suffix);
    SELECT id INTO v_invoice FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo';
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 4, 'g1-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-g-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-g-' || v_suffix));
    v_posted := (SELECT total_amount_cents FROM invoices WHERE id = v_invoice);
    IF (SELECT priced_from FROM return_items WHERE return_id = v_ret) IS DISTINCT FROM 'order_price' THEN
      v_fails := v_fails || ' (F) create_return did not record order_price before the tick;';
    END IF;
    BEGIN
      v_ret2 := pg_temp.rtx_return(v_admin, v_customer, v_order, 4, 'g2-' || v_suffix);
      v_fails := v_fails || ' (G) a newer return was made while an older order-price return was open;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_OLDER_RETURN_AT_ORDER_PRICE%' THEN
        v_fails := v_fails || ' (G) the newer return was refused with the wrong code: ' || SQLERRM || ';';
      END IF;
    END;
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-g1-' || v_suffix));
      PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-ic-g1-' || v_suffix));
      IF (SELECT priced_from FROM return_items WHERE return_id = v_ret) IS DISTINCT FROM 'order_price' THEN
        v_fails := v_fails || ' (F) the re-priced line lost its order_price origin;';
      END IF;
      v_ret2 := pg_temp.rtx_return(v_admin, v_customer, v_order, 4, 'g3-' || v_suffix);
      IF (SELECT priced_from FROM return_items WHERE return_id = v_ret2) IS DISTINCT FROM 'billed_share' THEN
        v_fails := v_fails || ' (F) create_return did not record billed_share after the tick;';
      END IF;
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret2, v_admin, 'smk-rtx-rc-g3-' || v_suffix));
      PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret2, v_admin, 'smk-rtx-ic-g3-' || v_suffix));
      IF abs(pg_temp.rtx_credit(v_ret) - v_posted * 4 / 10.0) > 1 OR abs(pg_temp.rtx_credit(v_ret2) - v_posted * 4 / 10.0) > 1
         OR pg_temp.rtx_credit(v_ret) + pg_temp.rtx_credit(v_ret2) IS DISTINCT FROM round(v_posted * 8 / 10.0)::bigint THEN
        v_fails := v_fails || format(' (G) the two credits are %s and %s cents, want each 4/10 and together 8/10 of the posted %s;',
          pg_temp.rtx_credit(v_ret), pg_temp.rtx_credit(v_ret2), v_posted);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || ' (G) crediting the older return, then a newer one, failed: ' || SQLERRM || ';';
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (F/G) failed: ' || SQLERRM || ';';
  END;

  -- H: the first invoice posts untaxed; the box is ticked while the second is a draft; the return is received
  --    before the second posts. Only a POSTED tax line re-prices, so it is credited at the taxed share of both.
  DECLARE
    v_inv2 uuid;
  BEGIN
    INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
      VALUES ('SMK-RTX-h-' || v_suffix, v_customer, CURRENT_DATE, 'confirmed', v_admin) RETURNING id INTO v_order;
    PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
    INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
      total_units_needed, total_price, quantity_delivered, quantity_remaining)
      VALUES (v_order, v_product.id, '[SMOKE] Return tax two lots', 'gal', v_product.current_cost + 1.37, v_product.current_cost,
              10, (v_product.current_cost + 1.37) * 10, 0, 10);
    PERFORM set_config('app.crx_below_cost_operation', '', true);
    v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'h1-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-h1-' || v_suffix));
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 4, 'h-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-h-' || v_suffix));
    v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'h2-' || v_suffix);
    IF NOT EXISTS (SELECT 1 FROM invoice_items WHERE invoice_id = v_inv2 AND charge_type = 'sales_tax') THEN
      RAISE EXCEPTION 'the second (draft) invoice has no tax line';
    END IF;
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-h-' || v_suffix));
      PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_inv2, v_inv2, 'smk-rtx-post-h2-' || v_suffix));
      v_posted := (SELECT sum(total_amount_cents) FROM invoices WHERE id IN (v_invoice, v_inv2));
      PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-ic-h-' || v_suffix));
      IF pg_temp.rtx_credit(v_ret) IS DISTINCT FROM round(v_posted * 4 / 10.0)::bigint THEN
        v_fails := v_fails || format(' (H) the credit is %s cents, want 4/10 of both posted invoices %s;', pg_temp.rtx_credit(v_ret), v_posted);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || ' (H) crediting after a draft tax line, then its posting, failed: ' || SQLERRM || ';';
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (H) setup failed: ' || SQLERRM || ';';
  END;

  -- I and K: Mason's rule. A return of 8 waits while 5 of its units are on a taxed draft (I: the first lot posted
  --    untaxed; K: posted taxed); once the draft posts it credits, and the last 2 are returned.
  DECLARE
    v_inv2 uuid;
    v_case text;
    v_total bigint;
    v_tax bigint;
  BEGIN
    FOREACH v_case IN ARRAY ARRAY['I', 'K'] LOOP
      BEGIN
        v_order := pg_temp.rtx_order(v_admin, v_product.id, v_product.current_cost, v_customer, lower(v_case) || '-' || v_suffix);
        v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, lower(v_case) || '1-' || v_suffix);
        IF v_case = 'I' THEN
          PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-i1-' || v_suffix));
          PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-i-' || v_suffix));
          v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'i2-' || v_suffix);
        ELSE
          v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'k2-' || v_suffix);
        END IF;
        BEGIN
          v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 8, lower(v_case) || 'r1-' || v_suffix);
          IF v_case = 'K' THEN
            PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-k-' || v_suffix));
            PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-k1-' || v_suffix));
            IF pg_temp.rtx_tax(ARRAY[v_invoice]) <= 0 THEN RAISE EXCEPTION 'the first lot posted without tax'; END IF;
          END IF;
          IF pg_temp.rtx_tax(ARRAY[v_inv2]) <= 0
             OR (SELECT status FROM invoices WHERE id = v_inv2) NOT IN ('draft', 'unposted') THEN
            RAISE EXCEPTION 'the second lot is not a taxed draft';
          END IF;
          IF (SELECT priced_from FROM return_items WHERE return_id = v_ret) IS DISTINCT FROM 'order_price' THEN
            v_fails := v_fails || format(' (%s) the return of 8 was not priced at the order price;', v_case);
          END IF;
          -- both lots as they stand: the posted one and the taxed draft (one product line each, plus tax)
          v_total := (SELECT sum(total_amount_cents) FROM invoices WHERE id IN (v_invoice, v_inv2));
          v_tax := pg_temp.rtx_tax(ARRAY[v_invoice, v_inv2]);
          BEGIN
            PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc0-' || lower(v_case) || '-' || v_suffix));
            v_fails := v_fails || format(' (%s) a return of units on a taxed draft was received before the draft posted;', v_case);
          EXCEPTION WHEN OTHERS THEN
            IF SQLERRM NOT LIKE 'RETURN_UNITS_ON_DRAFT%' THEN
              v_fails := v_fails || format(' (%s) the refusal is not RETURN_UNITS_ON_DRAFT: %s;', v_case, SQLERRM);
            END IF;
          END;
          IF (SELECT status FROM returns WHERE id = v_ret) = 'received' THEN
            v_fails := v_fails || format(' (%s) the refused return was received anyway;', v_case);
          END IF;
          -- the draft posts and bills its 5 units; then the return credits
          PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_inv2, v_inv2, 'smk-rtx-post-' || lower(v_case) || '2-' || v_suffix));
          IF (SELECT sum(total_amount_cents) FROM invoices WHERE id IN (v_invoice, v_inv2)) IS DISTINCT FROM v_total THEN
            v_fails := v_fails || format(' (%s) posting the draft changed what was charged;', v_case);
          END IF;
          PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-' || lower(v_case) || '-' || v_suffix));
          PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-ic-' || lower(v_case) || '-' || v_suffix));
          v_credit := pg_temp.rtx_credit(v_ret);
          IF v_credit IS DISTINCT FROM round(v_total * 8 / 10.0)::bigint THEN
            v_fails := v_fails || format(' (%s) the credit of 8 is %s cents, want 8/10 of both posted lots %s (tax included);', v_case, v_credit, v_total);
          END IF;
          IF pg_temp.rtx_ledger(v_ret) IS DISTINCT FROM round(-v_credit * v_tax::numeric / v_total)::bigint THEN
            v_fails := v_fails || format(' (%s) the ledger froze %s cents tax for the credit, want %s (8/10 of both lots'' tax, as a refund);',
              v_case, pg_temp.rtx_ledger(v_ret), round(-v_credit * v_tax::numeric / v_total)::bigint);
          END IF;
          v_ret2 := pg_temp.rtx_return(v_admin, v_customer, v_order, 2, lower(v_case) || 'r2-' || v_suffix);
          PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret2, v_admin, 'smk-rtx-rc-' || lower(v_case) || '2-' || v_suffix));
          PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret2, v_admin, 'smk-rtx-ic-' || lower(v_case) || '2-' || v_suffix));
          v_credit2 := pg_temp.rtx_credit(v_ret2);
          IF v_credit + v_credit2 IS DISTINCT FROM v_total THEN
            v_fails := v_fails || format(' (%s) the two credits add up to %s cents, want exactly what was charged, %s;', v_case, v_credit + v_credit2, v_total);
          END IF;
          IF pg_temp.rtx_ledger(v_ret) + pg_temp.rtx_ledger(v_ret2) IS DISTINCT FROM -v_tax THEN
            v_fails := v_fails || format(' (%s) the ledger refunds %s cents tax in all, want all %s collected;', v_case,
              -(pg_temp.rtx_ledger(v_ret) + pg_temp.rtx_ledger(v_ret2)), v_tax);
          END IF;
        EXCEPTION WHEN OTHERS THEN
          v_fails := v_fails || format(' (%s) crediting units on a taxed draft failed: %s;', v_case, SQLERRM);
        END;
      EXCEPTION WHEN OTHERS THEN
        v_fails := v_fails || format(' (%s) setup failed: %s;', v_case, SQLERRM);
      END;
    END LOOP;
  END;

  -- J: units on no invoice at all stay refused once the sale has tax.
  DECLARE
    v_inv2 uuid;
  BEGIN
    v_order := pg_temp.rtx_order(v_admin, v_product.id, v_product.current_cost, v_customer, 'j-' || v_suffix);
    v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'j1-' || v_suffix);
    v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'j2-' || v_suffix);
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 8, 'j-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-j-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-j1-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT delete_invoices(ARRAY[%L]::uuid[], %L, %L)', v_inv2, v_admin, 'smk-rtx-del-j2-' || v_suffix));
    IF EXISTS (SELECT 1 FROM invoices WHERE id = v_inv2 AND deleted_at IS NULL) THEN
      RAISE EXCEPTION 'the second draft was not deleted';
    END IF;
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-j-' || v_suffix));
      v_fails := v_fails || ' (J) a return of units on no invoice was received on a taxed sale;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_UNITS_NOT_INVOICED%' THEN
        v_fails := v_fails || ' (J) the refusal is not RETURN_UNITS_NOT_INVOICED: ' || SQLERRM || ';';
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (J) setup failed: ' || SQLERRM || ';';
  END;

  -- L: the order's tax box, no live invoice of the line at all.
  BEGIN
    v_order := pg_temp.rtx_order(v_admin, v_product.id, v_product.current_cost, v_customer, 'l-' || v_suffix);
    v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'l1-' || v_suffix);
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 5, 'l-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-l-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT delete_invoices(ARRAY[%L]::uuid[], %L, %L)', v_invoice, v_admin, 'smk-rtx-del-l1-' || v_suffix));
    IF EXISTS (SELECT 1 FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
                WHERE i.order_id = v_order AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')) THEN
      RAISE EXCEPTION 'a live invoice still holds the line';
    END IF;
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-l-' || v_suffix));
      v_fails := v_fails || ' (L) a return of units on no invoice was received on a sale with the tax box ticked;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_UNITS_NOT_INVOICED%' THEN
        v_fails := v_fails || ' (L) the refusal is not RETURN_UNITS_NOT_INVOICED: ' || SQLERRM || ';';
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (L) setup failed: ' || SQLERRM || ';';
  END;

  -- M: a line from before this change, while a taxed draft holds the line.
  DECLARE
    v_inv2 uuid;
  BEGIN
    v_order := pg_temp.rtx_order(v_admin, v_product.id, v_product.current_cost, v_customer, 'm-' || v_suffix);
    v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'm1-' || v_suffix);
    v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'm2-' || v_suffix);
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 8, 'm-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-m1-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-m-' || v_suffix));
    IF pg_temp.rtx_tax(ARRAY[v_inv2]) <= 0 THEN RAISE EXCEPTION 'the second lot is not a taxed draft'; END IF;
    BEGIN
      -- as a line that existed when the migration applied
      EXECUTE format('UPDATE return_items SET priced_from = %L WHERE return_id = %L', 'unrecorded', v_ret);
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-m-' || v_suffix));
      v_fails := v_fails || ' (M) an unrecorded return of units on a taxed draft was received;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_SPLIT_SHARE_REPRICED%' THEN
        v_fails := v_fails || ' (M) the refusal is not RETURN_SPLIT_SHARE_REPRICED: ' || SQLERRM || ';';
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (M) setup failed: ' || SQLERRM || ';';
  END;

  -- N: a discounted invoice of line A makes line B's uninvoiced return wait.
  DECLARE
    v_item_a uuid;
    v_item_b uuid;
    v_d uuid;
    v_inv_b uuid;
  BEGIN
    INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
      VALUES ('SMK-RTX-n-' || v_suffix, v_customer, CURRENT_DATE, 'confirmed', v_admin) RETURNING id INTO v_order;
    PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
    INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
      total_units_needed, total_price, quantity_delivered, quantity_remaining)
      VALUES (v_order, v_product.id, '[SMOKE] Return tax line A', 'gal', v_product.current_cost + 1.37, v_product.current_cost,
              5, (v_product.current_cost + 1.37) * 5, 0, 5) RETURNING id INTO v_item_a;
    INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
      total_units_needed, total_price, quantity_delivered, quantity_remaining)
      VALUES (v_order, v_product.id, '[SMOKE] Return tax line B', 'gal', v_product.current_cost + 1.37, v_product.current_cost,
              5, (v_product.current_cost + 1.37) * 5, 0, 5) RETURNING id INTO v_item_b;
    PERFORM set_config('app.crx_below_cost_operation', '', true);
    FOREACH v_item IN ARRAY ARRAY[v_item_a, v_item_b] LOOP
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        VALUES ('SMK-RTX-n-' || v_item || '-' || v_suffix, v_order, v_customer, 'scheduled', CURRENT_DATE, v_admin) RETURNING id INTO v_d;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        VALUES (v_d, v_item, v_product.id, 5, 'gal');
      PERFORM confirm_delivery(v_d, v_admin, 'smk-rtx-confirm-n-' || v_item || v_suffix);
      PERFORM complete_delivery(v_d, 'No proof — recorded by office', v_admin, NULL, NULL, NULL,
        'smk-rtx-complete-n-' || v_item || v_suffix, NULL, 'no_proof', 'Rolled-back smoke; return tax change');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      IF NOT EXISTS (SELECT 1 FROM invoices WHERE delivery_id = v_d AND invoice_type <> 'credit_memo') THEN
        PERFORM create_invoice_for_unbilled_delivery(v_d, v_admin, 'smk-rtx-invoice-n-' || v_item || v_suffix);
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      END IF;
      IF v_item = v_item_a THEN
        v_invoice := (SELECT id FROM invoices WHERE delivery_id = v_d AND invoice_type <> 'credit_memo');
      ELSE
        v_inv_b := (SELECT id FROM invoices WHERE delivery_id = v_d AND invoice_type <> 'credit_memo');
      END IF;
    END LOOP;
    PERFORM pg_temp.rtx_step(format('SELECT set_invoice_standing_discount(%L, 10, %L)', v_invoice, 'smk-rtx-disc-n-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-n-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT delete_invoices(ARRAY[%L]::uuid[], %L, %L)', v_inv_b, v_admin, 'smk-rtx-del-n-' || v_suffix));
    IF EXISTS (SELECT 1 FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
                WHERE ii.order_item_id = v_item_b AND i.deleted_at IS NULL AND i.status NOT IN ('voided', 'cancelled')) THEN
      RAISE EXCEPTION 'line B is still on a live invoice';
    END IF;
    v_ret := (create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
      jsonb_build_array(jsonb_build_object('order_item_id', v_item_b, 'quantity', 2, 'condition', 'unopened', 'restock', false)),
      'smk-rtx-ret-n-' || v_suffix) ->> 'return_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.rtx_step(format('SELECT approve_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-ap-n-' || v_suffix));
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-n-' || v_suffix));
      v_fails := v_fails || ' (N) a return of an uninvoiced line was received on a sale with a discounted invoice;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_UNITS_NOT_INVOICED%' THEN
        v_fails := v_fails || ' (N) the refusal is not RETURN_UNITS_NOT_INVOICED: ' || SQLERRM || ';';
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (N) setup failed: ' || SQLERRM || ';';
  END;

  -- O: no draft at all; an older open return keeps the price from before a 50% discount.
  BEGIN
    v_order := pg_temp.rtx_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 'o-' || v_suffix);
    SELECT id INTO v_invoice FROM invoices WHERE order_id = v_order AND invoice_type <> 'credit_memo';
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 7, 'o1-' || v_suffix);
    v_ret2 := pg_temp.rtx_return(v_admin, v_customer, v_order, 3, 'o2-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT set_invoice_standing_discount(%L, 50, %L)', v_invoice, 'smk-rtx-disc-o-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-o-' || v_suffix));
    IF EXISTS (SELECT 1 FROM invoices WHERE order_id = v_order AND status IN ('draft', 'unposted') AND deleted_at IS NULL) THEN
      RAISE EXCEPTION 'a draft is left';
    END IF;
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret2, v_admin, 'smk-rtx-rc-o2-' || v_suffix));
      v_fails := v_fails || ' (O) a return was received while another return still had its old, higher price;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_REPRICE_OTHER_RETURN_PENDING%' THEN
        v_fails := v_fails || ' (O) the refusal is not RETURN_REPRICE_OTHER_RETURN_PENDING: ' || SQLERRM || ';';
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (O) setup failed: ' || SQLERRM || ';';
  END;

  -- P: create_return's words for units still on a taxed draft.
  DECLARE
    v_inv2 uuid;
  BEGIN
    v_order := pg_temp.rtx_order(v_admin, v_product.id, v_product.current_cost, v_customer, 'p-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-p-' || v_suffix));
    v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'p1-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-p1-' || v_suffix));
    v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'p2-' || v_suffix);
    IF pg_temp.rtx_tax(ARRAY[v_invoice]) <= 0 OR pg_temp.rtx_tax(ARRAY[v_inv2]) <= 0 THEN
      RAISE EXCEPTION 'the lots are not taxed';
    END IF;
    BEGIN
      v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 8, 'p-' || v_suffix);
      v_fails := v_fails || ' (P) a new return of units on a taxed draft was made;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_UNITS_ON_DRAFT%' THEN
        v_fails := v_fails || ' (P) the refusal is not RETURN_UNITS_ON_DRAFT: ' || SQLERRM || ';';
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (P) setup failed: ' || SQLERRM || ';';
  END;

  -- Q: a sales rep who cannot read the posted invoice, receiving a return of units on a taxed draft.
  DECLARE
    v_inv2 uuid;
    v_rep uuid;
  BEGIN
    SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
    IF v_rep IS NULL THEN RAISE EXCEPTION 'no active sales rep'; END IF;
    v_order := pg_temp.rtx_order(v_admin, v_product.id, v_product.current_cost, v_customer, 'q-' || v_suffix);
    v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'q1-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-q1-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-q-' || v_suffix));
    v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'q2-' || v_suffix);
    IF EXISTS (SELECT 1 FROM invoices WHERE id = v_invoice AND (created_by = v_rep OR salesman_id = v_rep)) THEN
      RAISE EXCEPTION 'the rep can read the posted invoice';
    END IF;
    BEGIN
      v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 8, 'q-' || v_suffix);
      PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_rep, 'smk-rtx-rc-q-' || v_suffix));
      v_fails := v_fails || ' (Q) a rep who cannot read the posted invoice received the return;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_SPLIT_INVOICE_NOT_VISIBLE%' THEN
        v_fails := v_fails || ' (Q) the rep''s refusal is not RETURN_SPLIT_INVOICE_NOT_VISIBLE: ' || SQLERRM || ';';
      END IF;
    END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || ' (Q) setup failed: ' || SQLERRM || ';';
  END;

  -- R: two prices on one line, with an earlier credit at the first.
  DECLARE
    v_inv2 uuid;
    v_delta numeric;
    v_ret_a uuid;
  BEGIN
    FOREACH v_delta IN ARRAY ARRAY[10, -1]::numeric[] LOOP
      BEGIN
        v_order := pg_temp.rtx_order(v_admin, v_product.id, v_product.current_cost, v_customer, 'r' || (v_delta > 0)::int || '-' || v_suffix);
        v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'r1' || (v_delta > 0)::int || '-' || v_suffix);
        PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-r1' || (v_delta > 0)::int || v_suffix));
        v_ret_a := pg_temp.rtx_return(v_admin, v_customer, v_order, 5, 'ra' || (v_delta > 0)::int || '-' || v_suffix);
        PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret_a, v_admin, 'smk-rtx-rc-ra' || (v_delta > 0)::int || v_suffix));
        PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret_a, v_admin, 'smk-rtx-ic-ra' || (v_delta > 0)::int || v_suffix));
        -- the price changes before the second delivery
        UPDATE order_items SET price_per_unit = price_per_unit + v_delta, total_price = (price_per_unit + v_delta) * total_units_needed
         WHERE order_id = v_order;
        v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'r2' || (v_delta > 0)::int || '-' || v_suffix);
        v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 1, 'rb' || (v_delta > 0)::int || '-' || v_suffix);
        PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-r' || (v_delta > 0)::int || v_suffix));
        PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_inv2, v_inv2, 'smk-rtx-post-r2' || (v_delta > 0)::int || v_suffix));
        IF (SELECT count(DISTINCT ii.unit_price_cents) FROM invoice_items ii
             WHERE ii.invoice_id IN (v_invoice, v_inv2) AND ii.charge_type IS NULL AND ii.product_id IS NOT NULL) <> 2 THEN
          RAISE EXCEPTION 'the two lots are not billed at two prices';
        END IF;
        BEGIN
          PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-rb' || (v_delta > 0)::int || v_suffix));
          v_fails := v_fails || format(' (R %s) a return of a line billed at two prices was re-priced and received at %s cents;',
            v_delta, (SELECT extended_cents FROM return_items WHERE return_id = v_ret));
        EXCEPTION WHEN OTHERS THEN
          IF SQLERRM NOT LIKE 'RETURN_REPRICE_MIXED_RATES%' THEN
            v_fails := v_fails || format(' (R %s) the refusal is not RETURN_REPRICE_MIXED_RATES: %s;', v_delta, SQLERRM);
          END IF;
        END;
      EXCEPTION WHEN OTHERS THEN
        v_fails := v_fails || format(' (R %s) setup failed: %s;', v_delta, SQLERRM);
      END;
    END LOOP;
  END;

  -- S: a rep who can read the posted invoice but not the draft keeps create_return's old words.
  DECLARE
    v_inv2 uuid;
    v_rep uuid;
  BEGIN
    SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
    IF v_rep IS NULL THEN RAISE EXCEPTION 'no active sales rep'; END IF;
    v_order := pg_temp.rtx_order(v_admin, v_product.id, v_product.current_cost, v_customer, 's-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-s-' || v_suffix));
    v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 's1-' || v_suffix);
    v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 's2-' || v_suffix);
    -- fixture only: the rep made the first lot; the draft stays the admin's. (Since #2771, 20270323130000, a
    -- main-customer invoice's salesman follows the sale's rep on every save and post, so the rep reads it as its creator.)
    UPDATE invoices SET salesman_id = v_rep, created_by = v_rep WHERE id = v_invoice;
    UPDATE invoices SET salesman_id = v_admin, created_by = v_admin WHERE id = v_inv2;
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-s1-' || v_suffix));
    IF pg_temp.rtx_tax(ARRAY[v_invoice]) <= 0 OR pg_temp.rtx_tax(ARRAY[v_inv2]) <= 0 THEN RAISE EXCEPTION 'the lots are not taxed'; END IF;
    BEGIN
      PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
      PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 8, 'condition', 'unopened', 'restock', false))
           FROM order_items oi WHERE oi.order_id = v_order), 'smk-rtx-ret-s-' || v_suffix);
      v_fails := v_fails || ' (S) the rep made a return of 8 with only 5 billed;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_QUANTITY_EXCEEDS_BILLED_SHARE%' THEN
        v_fails := v_fails || ' (S) the rep''s refusal is not RETURN_QUANTITY_EXCEEDS_BILLED_SHARE: ' || SQLERRM || ';';
      END IF;
    END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || ' (S) setup failed: ' || SQLERRM || ';';
  END;

  -- T: a posted lot in another unit, with the return's price unchanged.
  DECLARE
    v_inv2 uuid;
  BEGIN
    v_order := pg_temp.rtx_order(v_admin, v_product.id, v_product.current_cost, v_customer, 't-' || v_suffix);
    v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 't1-' || v_suffix);
    v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 't2-' || v_suffix);
    -- fixture only: the second lot is billed in another unit
    UPDATE invoice_items SET unit_size = 'ea' WHERE invoice_id = v_inv2 AND product_id IS NOT NULL AND charge_type IS NULL;
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-t1-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_inv2, v_inv2, 'smk-rtx-post-t2-' || v_suffix));
    IF NOT EXISTS (SELECT 1 FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
                    WHERE i.id = v_inv2 AND i.status IN ('posted', 'overdue', 'paid') AND ii.unit_size = 'ea') THEN
      RAISE EXCEPTION 'the second lot is not a posted ea lot';
    END IF;
    v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 2, 't-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-t-' || v_suffix));
    BEGIN
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-t-' || v_suffix));
      v_fails := v_fails || ' (T) a return of a line with a posted lot in another unit was received;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_CREDIT_UNIT_MISMATCH%' THEN
        v_fails := v_fails || ' (T) the refusal is not RETURN_CREDIT_UNIT_MISMATCH: ' || SQLERRM || ';';
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (T) setup failed: ' || SQLERRM || ';';
  END;

  -- U: KNOWN LIMIT until A2. A return created after the taxed second lot posted takes the pooled share.
  DECLARE
    v_inv2 uuid;
    v_ret_a uuid;
    v_unit2 bigint;
  BEGIN
    v_order := pg_temp.rtx_order(v_admin, v_product.id, v_product.current_cost, v_customer, 'u-' || v_suffix);
    v_invoice := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'u1-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_invoice, v_invoice, 'smk-rtx-post-u1-' || v_suffix));
    v_ret_a := pg_temp.rtx_return(v_admin, v_customer, v_order, 5, 'ua-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret_a, v_admin, 'smk-rtx-rc-ua-' || v_suffix));
    PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret_a, v_admin, 'smk-rtx-ic-ua-' || v_suffix));
    UPDATE order_items SET price_per_unit = price_per_unit + 10, total_price = (price_per_unit + 10) * total_units_needed
     WHERE order_id = v_order;
    PERFORM pg_temp.rtx_step(format('SELECT set_order_sales_tax(%L, true, %L)', v_order, 'smk-rtx-tax-u-' || v_suffix));
    v_inv2 := pg_temp.rtx_deliver(v_admin, v_order, v_customer, 5, 'u2-' || v_suffix);
    PERFORM pg_temp.rtx_step(format('SELECT post_invoice(%L, _invoice_post_version(%L), %L)', v_inv2, v_inv2, 'smk-rtx-post-u2-' || v_suffix));
    -- what one unit of the second lot was billed, tax included
    v_unit2 := round((SELECT total_amount_cents FROM invoices WHERE id = v_inv2) / 5.0)::bigint;
    BEGIN
      v_ret := pg_temp.rtx_return(v_admin, v_customer, v_order, 1, 'ub-' || v_suffix);
      PERFORM pg_temp.rtx_step(format('SELECT receive_return(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-rc-ub-' || v_suffix));
      PERFORM pg_temp.rtx_step(format('SELECT issue_return_credit(%L, %L, %L)', v_ret, v_admin, 'smk-rtx-ic-ub-' || v_suffix));
      IF to_regclass('public.return_item_sources') IS NOT NULL THEN
        -- A2 (20270409110000) flips it: the unit is credited exactly what it was billed, from its own invoice line
        IF (SELECT priced_from FROM return_items WHERE return_id = v_ret) IS DISTINCT FROM 'invoice_lines'
           OR pg_temp.rtx_credit(v_ret) IS DISTINCT FROM v_unit2 THEN
          v_fails := v_fails || format(' (U) with A2, one unit billed %s cents credits %s, want exactly what it was billed;',
            v_unit2, pg_temp.rtx_credit(v_ret));
        END IF;
      ELSIF (SELECT priced_from FROM return_items WHERE return_id = v_ret) IS DISTINCT FROM 'billed_share'
         OR pg_temp.rtx_credit(v_ret) <= v_unit2 THEN
        v_fails := v_fails || format(' (U) the known limit changed: one unit billed %s cents now credits %s (A2 should flip this case);',
          v_unit2, pg_temp.rtx_credit(v_ret));
      END IF;
      RAISE NOTICE 'RTX_KNOWN_LIMIT_U: one unit billed % cents, credited % cents (pooled share at create)', v_unit2, pg_temp.rtx_credit(v_ret);
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || ' (U) the pooled-share return failed: ' || SQLERRM || ';';
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (U) setup failed: ' || SQLERRM || ';';
  END;

  IF v_fails <> '' THEN
    RAISE EXCEPTION 'SMOKE_FAIL return tax change:%', v_fails;
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK return tax change: a return credits the taxed share after the box is ticked, before or after it is received, never more than the posted total; another return still at the old price is refused, never changed; a newer return waits for an older order-price one; a later discount credits the discounted total; create_return records how it priced each line; an untaxed return keeps the order price; units on a taxed draft wait until it posts, then credit at the taxed share with the tax in the ledger; units on no invoice stay refused, the order''s tax box included; a line from before this change keeps today''s refusal';
END
$smoke$;
