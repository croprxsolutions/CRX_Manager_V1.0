-- ============================================================================
-- ROLLED-BACK smoke: a credited return reduces the rep's commission, and the profit reports take it back in the
-- credit's month (KI-13 return part, KI-184)
-- ----------------------------------------------------------------------------
-- RED-FIRST (8 Dec): written before 20270420090000_commission_follows_credited_returns.sql. On staging every return
-- case below fails with its own label; the controls (I, K) pass. After the migration the whole chain passes.
--
-- Mason, 3 Dec: "A credited return reduces the rep's commission (10 ordered, 6 billed, 2 returned → commission on 4).
-- Before M16 payouts." Every sale: 100 gal at $10.00, cost $6.00 ($400.00 profit), split 60/40 unless noted.
--   A  60 billed and posted, 20 returned and credited: rows $192.00 / $128.00 on $320.00; the P&L earns $160.00
--      (commission on 40 gal); the other 40 billed: still $320.00 and the P&L earns $320.00
--   B  M4 10% standing discount: 60 posted ($300.00), 20 returned: $144.00 / $96.00 on $240.00, P&L $120.00
--   C  60 posted, 20 returned, Cancel Remaining: $96.00 / $64.00 on $160.00, P&L $160.00
--   D  Partial returns: 100 posted, 10 then 15 returned: $360.00, then $300.00 ($180.00 / $120.00); P&L $300.00
--   E  Return after payment: 100 posted and paid in full, 25 returned: $180.00 / $120.00 on $300.00
--   F  Voided return: 100 posted, 20 returned ($320.00), the credit memo voided: back to $240.00 / $160.00 on $400.00,
--      P&L back to $400.00
--   G  Bill Split 50/50 (one rep, 100%): payer 2 returns 20 of its 50: $320.00; P&L $320.00
--   H  Closed month (M7): 100 billed last month, the month closed, 20 returned today: rows on $320.00; last month's
--      P&L figure does not move; this month's takes back $80.00
--   I  Control: 100 delivered, 60 billed, 20 returned before billing (X9: $0, no memo): rows stay $240.00 / $160.00
--      on $400.00
--   J  Replay: the same issue_return_credit retry key again changes nothing
--   K  Control: a sale with no return is never touched (no row history)
--   L  Invoice price (Taha, 8 Dec, Sol r2 HIGH 2): 60 billed at $12 on the $10 booking, 20 returned: the P&L earned
--      $288.00 ($720 of $1,000) and takes back $96.00 ($240 of $1,000) at the same price: $192.00; the rows drop by
--      the same $240 of $1,000: $182.40 / $121.60 on $304.00
--   M  The 60% row paid before 20 of 100 come back: it keeps $240.00, the other goes to $128.00; the P&L earns $320.00
--   N  Cents: 5 gal at $6.01 (5¢ profit) split 56/33/11, 4 returned: 1¢ left, no row below zero
--   O  A report range that ends before it starts earns nothing (Sol r2 MED 15)
--   Q  The 40% row cancelled (the live set is 60%), 100 billed, 50 returned: the 60% row goes to $120.00, its own share
--      of the $200.00 left (Sol r2 MED 11)
--   R  Billing and returns net before the cap (Sol r3 HIGH 4): 60 billed at $20, all 60 credited, the last 40 billed at
--      $10: the customer kept $400 of product, so $96.00 / $64.00 on $160.00 and the P&L earns $160.00, not $0
--   S  A row an older writer left off M4's base (60% at $120.00 on $200.00, unmarked), 20 of 100 returned: it keeps its
--      own amount less the 20%, $96.00, never rebased to $192.00 (Sol r3 HIGH 6); the 40% row $128.00
--   T  80 billed, 20 returned ($192.00 / $128.00), Cancel Remaining: it writes the same $192.00 / $128.00 as the new
--      amounts before returns, so they are taken down again: $144.00 / $96.00 on $240.00, P&L $240.00 (Sol r4 HIGH 1)
--   U  R's sale with the last 40 billed on an invoice dated next month: this month earns nothing (all it billed came
--      back), next month earns the $160.00 the kept product carries (Sol r4 HIGH 2: never released early)
--
-- CONTAINER ONLY: it delivers, invoices, pays, closes a month and credits. Tax is written at commit (deferred
-- triggers), so each step ends with SET CONSTRAINTS ALL IMMEDIATE / DEFERRED.
-- HOW TO RUN: execute this whole file as ONE statement in a rolled-back transaction (the prover does). It ALWAYS ends
-- with an exception: SMOKE_PASS_ROLLBACK when every case passes, SMOKE_FAIL otherwise.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep1 uuid;
  v_rep2 uuid;
  v_customer uuid;
  v_payer2 uuid;
  v_product uuid;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_month date := date_trunc('month', (now() AT TIME ZONE 'America/Chicago')::date)::date;
  v_last date;
  v_order uuid;
  v_inv uuid;
  v_ret uuid;
  v_got text;
  v_p0 bigint;
  v_p1 bigint;
  v_n bigint;
  v_fails text := '';
BEGIN
  v_last := (v_month - interval '1 month')::date;
  IF to_regclass('public.billing_m4_switch') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs the M4 switch (20270117140000)';
  END IF;
  UPDATE public.billing_m4_switch SET enabled = true;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_rep1 FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_rep2 FROM profiles WHERE role = 'sales_rep' AND is_active = true AND id <> v_rep1 ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_customer FROM customers WHERE is_active = true ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_payer2 FROM customers WHERE is_active = true AND id <> v_customer ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_product FROM products WHERE is_active = true AND current_cost = 6 AND inventory_unit = 'Gal' ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL OR v_rep1 IS NULL OR v_rep2 IS NULL OR v_payer2 IS NULL OR v_product IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin, two active reps, two active customers and a $6/Gal product';
  END IF;
  UPDATE customers SET standing_discount_pct = 0 WHERE id IN (v_customer, v_payer2);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  EXECUTE $f$
    -- 100 gal at p_price, cost $6, through create_direct_order (mints commission on total_profit as every creator does).
    CREATE FUNCTION pg_temp.cr_sale(p_admin uuid, p_product uuid, p_customer uuid, p_payer2 uuid, p_split jsonb, p_tag text)
    RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_order uuid;
    BEGIN
      UPDATE customers SET default_commission_split = p_split WHERE id = p_customer;
      v_order := (create_direct_order(p_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT ' || p_tag, NULL,
        jsonb_build_array(jsonb_build_object('product_id', p_product, 'product_name', '[SMOKE] Commission follows returns',
          'quantity', 100, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'Gal')),
        p_admin, 'smk-crt-order-' || p_tag) ->> 'order_id')::uuid;
      IF p_payer2 IS NOT NULL THEN
        INSERT INTO order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents, is_primary, sort_order)
          VALUES (v_order, p_customer, '[SMOKE] main', 50, 0, true, 1), (v_order, p_payer2, '[SMOKE] payer 2', 50, 0, false, 2);
      END IF;
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      RETURN v_order;
    END $b$;
    -- Deliver p_qty and draft its invoice(s). Returns the delivery.
    CREATE FUNCTION pg_temp.cr_deliver(p_admin uuid, p_order uuid, p_qty numeric, p_tag text) RETURNS uuid
    LANGUAGE plpgsql AS $b$
    DECLARE v_delivery uuid;
    BEGIN
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        SELECT 'SMK-CRT-' || p_tag, p_order, o.customer_id, 'scheduled', (now() AT TIME ZONE 'America/Chicago')::date, p_admin
          FROM orders o WHERE o.id = p_order
        RETURNING id INTO v_delivery;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_delivery, oi.id, oi.product_id, p_qty, 'Gal' FROM order_items oi WHERE oi.order_id = p_order;
      PERFORM confirm_delivery(v_delivery, p_admin, 'smk-crt-confirm-' || p_tag);
      PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', p_admin, NULL, NULL, NULL,
        'smk-crt-complete-' || p_tag, NULL, 'no_proof', 'Rolled-back smoke; commission follows returns');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      IF NOT EXISTS (SELECT 1 FROM invoices WHERE delivery_id = v_delivery AND invoice_type <> 'credit_memo') THEN
        PERFORM create_invoice_for_unbilled_delivery(v_delivery, p_admin, 'smk-crt-invoice-' || p_tag);
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      END IF;
      RETURN v_delivery;
    END $b$;
    CREATE FUNCTION pg_temp.cr_draft(p_order uuid) RETURNS uuid LANGUAGE sql AS $b$
      SELECT id FROM invoices WHERE order_id = p_order AND status = 'draft' AND invoice_type = 'chemical_sale'
       ORDER BY created_at DESC, id LIMIT 1 $b$;
    CREATE FUNCTION pg_temp.cr_post(p_inv uuid, p_tag text) RETURNS void LANGUAGE plpgsql AS $b$
    BEGIN
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM post_invoice(p_inv, public._invoice_post_version(p_inv), 'smk-crt-post-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END $b$;
    -- A draft's product line set to p_qty (a short bill), through save_invoice.
    CREATE FUNCTION pg_temp.cr_short_bill(p_invoice uuid, p_qty numeric, p_tag text) RETURNS void LANGUAGE plpgsql AS $b$
    BEGIN
      PERFORM save_invoice(
        (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = p_invoice),
        (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
            'description', ii.description, 'quantity', p_qty, 'unit_price_cents', ii.unit_price_cents,
            'extended_cents', round(p_qty * ii.unit_price_cents)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
           FROM invoice_items ii WHERE ii.invoice_id = p_invoice AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
        'smk-crt-short-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END $b$;
    -- Return p_qty of the sale's line by p_customer: created, approved, received, credited. 'status/credit cents/memo'.
    CREATE FUNCTION pg_temp.cr_return(p_admin uuid, p_customer uuid, p_order uuid, p_qty numeric, p_tag text) RETURNS text
    LANGUAGE plpgsql AS $b$
    DECLARE v_ret uuid;
    BEGIN
      v_ret := (create_return(jsonb_build_object('customer_id', p_customer, 'order_id', p_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', p_qty, 'condition', 'unopened', 'restock', false))
           FROM order_items oi WHERE oi.order_id = p_order),
        'smk-crt-ret-' || p_tag) ->> 'return_id')::uuid;
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM approve_return(v_ret, p_admin, 'smk-crt-ap-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM receive_return(v_ret, p_admin, 'smk-crt-rc-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM issue_return_credit(v_ret, p_admin, 'smk-crt-ic-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      RETURN (SELECT r.status || '/' || coalesce(abs(i.total_amount_cents), r.total_credit_cents) || '/'
                     || CASE WHEN r.credit_invoice_id IS NULL THEN 'no memo' ELSE 'memo' END
                FROM returns r LEFT JOIN invoices i ON i.id = r.credit_invoice_id WHERE r.id = v_ret);
    END $b$;
    -- The sale's live commission rows: 'amount/amount|order_profit', largest share first.
    CREATE FUNCTION pg_temp.cr_rows(p_order uuid) RETURNS text LANGUAGE sql AS $b$
      SELECT COALESCE(string_agg(to_char(commission_amount, 'FM999990.00'), '/' ORDER BY split_percentage DESC, recipient)
             || '|' || to_char(max(order_profit), 'FM999990.00'), 'no rows')
        FROM commissions WHERE order_id = p_order AND deleted_at IS NULL AND status <> 'cancelled' $b$;
    -- What the profit reports earn (Bottom Line P&L, Monthly Summary, the Close receipt all read this) over a month.
    CREATE FUNCTION pg_temp.cr_pnl(p_month date) RETURNS bigint LANGUAGE sql AS $b$
      SELECT earned_cents FROM public._report_commission_cents_20270203(p_month, (p_month + interval '1 month - 1 day')::date) $b$;
    CREATE FUNCTION pg_temp.cr_split(p1 uuid, pct1 numeric, p2 uuid, pct2 numeric) RETURNS jsonb LANGUAGE sql AS $b$
      SELECT jsonb_build_object('splits', jsonb_agg(x)) FROM (
        SELECT jsonb_build_object('recipient', (SELECT full_name FROM profiles WHERE id = p1), 'recipient_user_id', p1, 'percentage', pct1) x
        UNION ALL
        SELECT jsonb_build_object('recipient', (SELECT full_name FROM profiles WHERE id = p2), 'recipient_user_id', p2, 'percentage', pct2)
         WHERE p2 IS NOT NULL) s $b$;
  $f$;

  -- A: Mason's example. 60 billed, 20 returned → commission on 40.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'a-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 60, 'a-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'a-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '240.00/160.00|400.00 earned 24000' THEN
      RAISE EXCEPTION 'setup: 60 posted reads %', v_got;
    END IF;
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'a-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/20000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '192.00/128.00|320.00 earned 16000' THEN
      v_fails := v_fails || ' (A) 10/6/2: after 20 of the 60 billed came back, want 192.00/128.00|320.00 earned 16000, got ' || v_got || ';';
    END IF;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 40, 'a2-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'a2-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '192.00/128.00|320.00 earned 32000' THEN
      v_fails := v_fails || ' (A) the other 40 billed: want 192.00/128.00|320.00 earned 32000, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (A) setup failed: ' || SQLERRM || ';';
  END;

  -- B: with M4's 10% standing discount.
  BEGIN
    UPDATE customers SET standing_discount_pct = 10 WHERE id = v_customer;
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'b-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 60, 'b-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'b-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order);
    IF v_got IS DISTINCT FROM '180.00/120.00|300.00' THEN RAISE EXCEPTION 'setup: 60 posted at 10%% off reads %', v_got; END IF;
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'b-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/18000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '144.00/96.00|240.00 earned 12000' THEN
      v_fails := v_fails || ' (B) discounted 60 billed, 20 returned: want 144.00/96.00|240.00 earned 12000, got ' || v_got || ';';
    END IF;
    UPDATE customers SET standing_discount_pct = 0 WHERE id = v_customer;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (B) setup failed: ' || SQLERRM || ';';
    UPDATE customers SET standing_discount_pct = 0 WHERE id = v_customer;
  END;

  -- C: Cancel Remaining after the credited return.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'c-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 60, 'c-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'c-' || v_suffix);
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'c-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/20000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    PERFORM cancel_order(v_order, v_admin, 'smk-crt-cancel-c-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '96.00/64.00|160.00 earned 16000' THEN
      v_fails := v_fails || ' (C) Cancel Remaining after the return: want 96.00/64.00|160.00 earned 16000, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (C) setup failed: ' || SQLERRM || ';';
  END;

  -- D: two partial returns.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'd-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'd-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'd-' || v_suffix);
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 10, 'd1-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/10000/memo' THEN RAISE EXCEPTION 'setup: the first return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order);
    IF v_got IS DISTINCT FROM '216.00/144.00|360.00' THEN
      v_fails := v_fails || ' (D) 10 of 100 returned: want 216.00/144.00|360.00, got ' || v_got || ';';
    END IF;
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 15, 'd2-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/15000/memo' THEN RAISE EXCEPTION 'setup: the second return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '180.00/120.00|300.00 earned 30000' THEN
      v_fails := v_fails || ' (D) 25 of 100 returned: want 180.00/120.00|300.00 earned 30000, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (D) setup failed: ' || SQLERRM || ';';
  END;

  -- E: the invoice paid in full, then 25 returned.
  BEGIN
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'e-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'e-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    PERFORM pg_temp.cr_post(v_inv, 'e-' || v_suffix);
    PERFORM allocate_payment(v_customer, 100000, 'check', NULL, 'CRT-E-' || v_suffix, NULL, NULL,
      jsonb_build_array(jsonb_build_object('invoice_id', v_inv, 'amount_cents', 100000)), v_admin, 'smk-crt-pay-e-' || v_suffix, NULL);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    IF (SELECT status FROM invoices WHERE id = v_inv) IS DISTINCT FROM 'paid' THEN
      RAISE EXCEPTION 'setup: the invoice is % after paying it in full', (SELECT status FROM invoices WHERE id = v_inv);
    END IF;
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 25, 'e-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/25000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order);
    IF v_got IS DISTINCT FROM '180.00/120.00|300.00' THEN
      v_fails := v_fails || ' (E) paid, then 25 returned: want 180.00/120.00|300.00, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (E) setup failed: ' || SQLERRM || ';';
  END;

  -- F: the return's credit memo voided puts the commission back.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'f-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'f-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'f-' || v_suffix);
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'f-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/20000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order);
    IF v_got IS DISTINCT FROM '192.00/128.00|320.00' THEN
      v_fails := v_fails || ' (F) 20 of 100 returned: want 192.00/128.00|320.00, got ' || v_got || ';';
    END IF;
    v_inv := (SELECT credit_invoice_id FROM returns WHERE order_id = v_order AND status = 'credited');
    PERFORM void_invoice(v_inv, 'Rolled-back smoke: return credited in error', 'smk-crt-void-f-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '240.00/160.00|400.00 earned 40000' THEN
      v_fails := v_fails || ' (F) the credit memo voided: want 240.00/160.00|400.00 earned 40000, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (F) setup failed: ' || SQLERRM || ';';
  END;

  -- G: Bill Split 50/50, payer 2 returns 20 of its 50.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, v_payer2, pg_temp.cr_split(v_rep1, 100, NULL, NULL), 'g-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'g-' || v_suffix);
    IF (SELECT count(*) FROM invoices WHERE order_id = v_order AND status = 'draft') <> 2 THEN
      RAISE EXCEPTION 'setup: the Bill Split did not draft two payers';
    END IF;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_inv := (SELECT invoice_group_id FROM invoices WHERE order_id = v_order AND status = 'draft' LIMIT 1);
    PERFORM post_invoice_group(v_inv, v_admin,
      (SELECT jsonb_object_agg(id, public._invoice_post_version(id)) FROM invoices WHERE invoice_group_id = v_inv AND deleted_at IS NULL),
      'smk-crt-g-post-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_got := pg_temp.cr_return(v_admin, v_payer2, v_order, 20, 'g-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/20000/memo' THEN RAISE EXCEPTION 'setup: payer 2''s return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '320.00|320.00 earned 32000' THEN
      v_fails := v_fails || ' (G) Bill Split, payer 2 returned 20: want 320.00|320.00 earned 32000, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (G) setup failed: ' || SQLERRM || ';';
  END;

  -- H: billed last month, the month closed, returned today.
  BEGIN
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'h-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'h-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    UPDATE invoices SET invoice_date = v_last + 14, due_date = v_last + 44 WHERE id = v_inv;  -- fixture: billed mid last month
    PERFORM pg_temp.cr_post(v_inv, 'h-' || v_suffix);
    PERFORM close_accounting_period((v_month - 1), v_admin, 'smk-crt-close-h-' || v_suffix,
      public.get_monthly_summary(v_last, (v_month - 1)) ->> 'review_token', true, true);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_p0 := pg_temp.cr_pnl(v_last);
    v_p1 := pg_temp.cr_pnl(v_month);
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'h-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/20000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order) || ' closed month ' || (pg_temp.cr_pnl(v_last) - v_p0) || ' open month ' || (pg_temp.cr_pnl(v_month) - v_p1);
    IF v_got IS DISTINCT FROM '192.00/128.00|320.00 closed month 0 open month -8000' THEN
      v_fails := v_fails || ' (H) closed month: want 192.00/128.00|320.00 closed month 0 open month -8000, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (H) setup failed: ' || SQLERRM || ';';
  END;

  -- I: control. 100 delivered, 60 billed, 20 returned before billing: X9 takes them off unbilled, $0, no memo.
  BEGIN
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'i-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'i-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    PERFORM pg_temp.cr_short_bill(v_inv, 60, 'i-' || v_suffix);
    PERFORM pg_temp.cr_post(v_inv, 'i-' || v_suffix);
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'i-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/0/no memo' THEN RAISE EXCEPTION 'setup: the unbilled return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order);
    IF v_got IS DISTINCT FROM '240.00/160.00|400.00' THEN
      v_fails := v_fails || ' (I) a $0 return of unbilled units moved commission: ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (I) setup failed: ' || SQLERRM || ';';
  END;

  -- J: replaying the credit's retry key changes nothing.
  BEGIN
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'j-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'j-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'j-' || v_suffix);
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'j-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/20000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_ret := (SELECT id FROM returns WHERE order_id = v_order);
    v_n := (SELECT count(*) FROM invoices WHERE order_id = v_order AND invoice_type = 'credit_memo');
    PERFORM issue_return_credit(v_ret, v_admin, 'smk-crt-ic-j-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_got := pg_temp.cr_rows(v_order) || ' memos ' || (SELECT count(*) FROM invoices WHERE order_id = v_order AND invoice_type = 'credit_memo');
    IF v_got IS DISTINCT FROM '192.00/128.00|320.00 memos ' || v_n THEN
      v_fails := v_fails || ' (J) the credit replayed: want 192.00/128.00|320.00 memos ' || v_n || ', got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (J) setup failed: ' || SQLERRM || ';';
  END;

  -- K: control. A sale with no return: rows as minted, no history.
  BEGIN
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'k-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'k-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'k-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' settled ' || (SELECT count(*) FROM commissions WHERE order_id = v_order AND discount_settled_at IS NOT NULL);
    IF v_got IS DISTINCT FROM '240.00/160.00|400.00 settled 0' THEN
      v_fails := v_fails || ' (K) a sale with no return was touched: ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (K) setup failed: ' || SQLERRM || ';';
  END;

  -- L: 60 billed at $12 on the $10 booking, 20 back: billing and the return at the same (invoice) price.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'l-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 60, 'l-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    PERFORM save_invoice(
      (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = v_inv),
      (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
          'description', ii.description, 'quantity', ii.quantity, 'unit_price_cents', 1200,
          'loaded_price_cents', ii.unit_price_cents, 'price_change_reason', 'Rolled-back smoke: priced up',
          'extended_cents', round(ii.quantity * 1200)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
         FROM invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
      'smk-crt-l-price-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_post(v_inv, 'l-' || v_suffix);
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'l-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/24000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '182.40/121.60|304.00 earned 19200' THEN
      v_fails := v_fails || ' (L) 60 billed at $12, 20 returned: want 182.40/121.60|304.00 earned 19200, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (L) setup failed: ' || SQLERRM || ';';
  END;

  -- M: a row paid before the return keeps its amount (M16 recovers it), and the profit reports take its share back too.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'm-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'm-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'm-' || v_suffix);
    UPDATE commissions SET status = 'paid'  -- fixture: paid before the return (payouts are off)
     WHERE order_id = v_order AND split_percentage = 60;
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'm-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/20000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '240.00/128.00|400.00 earned 32000' THEN
      v_fails := v_fails || ' (M) a row paid before the return: want 240.00/128.00|400.00 earned 32000, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (M) setup failed: ' || SQLERRM || ';';
  END;

  -- N: cents. 5 gal at $6.01 (5¢ profit), split 56/33/11, 4 returned: 1¢ left, and no row goes below zero (Sol r2 HIGH 1).
  BEGIN
    UPDATE customers SET default_commission_split = jsonb_build_object('splits', jsonb_build_array(
        jsonb_build_object('recipient', (SELECT full_name FROM profiles WHERE id = v_rep1), 'recipient_user_id', v_rep1, 'percentage', 56),
        jsonb_build_object('recipient', (SELECT full_name FROM profiles WHERE id = v_rep2), 'recipient_user_id', v_rep2, 'percentage', 33),
        jsonb_build_object('recipient', (SELECT full_name FROM profiles WHERE id = v_admin), 'recipient_user_id', v_admin, 'percentage', 11)))
     WHERE id = v_customer;
    v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT n-' || v_suffix, NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Commission follows returns',
        'quantity', 5, 'price_per_unit', 6.01, 'unit_cost', 6, 'unit_size', 'Gal')),
      v_admin, 'smk-crt-order-n-' || v_suffix) ->> 'order_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 5, 'n-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'n-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order);
    IF v_got IS DISTINCT FROM '0.03/0.02/0.00|0.05' THEN RAISE EXCEPTION 'setup: 5 posted reads %', v_got; END IF;
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 4, 'n-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/2404/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order) || ' lowest ' || (SELECT min(commission_amount) FROM commissions WHERE order_id = v_order AND deleted_at IS NULL);
    IF v_got IS DISTINCT FROM '0.01/0.00/0.00|0.01 lowest 0.00' THEN
      v_fails := v_fails || ' (N) 5¢ at 56/33/11, 4 of 5 returned: want 0.01/0.00/0.00|0.01 lowest 0.00, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (N) setup failed: ' || SQLERRM || ';';
  END;

  -- O: a range that ends before it starts (the month after this one, ending last month) earns nothing.
  BEGIN
    v_n := (SELECT earned_cents FROM public._report_commission_cents_20270203((v_month + interval '1 month')::date, v_month - 1));
    IF v_n IS DISTINCT FROM 0 THEN
      v_fails := v_fails || ' (O) a range ending before it starts: want 0, got ' || COALESCE(v_n::text, 'NULL') || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (O) setup failed: ' || SQLERRM || ';';
  END;

  -- Q: the 40% row cancelled before billing (fixture), so the sale's live set is the 60% row alone; 100 billed, 50 back.
  BEGIN
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'q-' || v_suffix);
    UPDATE commissions SET status = 'cancelled' WHERE order_id = v_order AND split_percentage = 40;  -- fixture
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'q-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'q-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order);
    IF v_got IS DISTINCT FROM '240.00|400.00' THEN RAISE EXCEPTION 'setup: 100 posted reads %', v_got; END IF;
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 50, 'q-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/50000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order);
    IF v_got IS DISTINCT FROM '120.00|200.00' THEN
      v_fails := v_fails || ' (Q) the 60% row alone, 50 of 100 returned: want 120.00|200.00, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (Q) setup failed: ' || SQLERRM || ';';
  END;

  -- R: 60 billed at $20, all 60 credited, then the last 40 billed at $10: billing and returns net before the booked cap.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'r-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 60, 'r-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    PERFORM save_invoice(
      (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = v_inv),
      (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
          'description', ii.description, 'quantity', ii.quantity, 'unit_price_cents', 2000,
          'loaded_price_cents', ii.unit_price_cents, 'price_change_reason', 'Rolled-back smoke: priced up',
          'extended_cents', round(ii.quantity * 2000)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
         FROM invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
      'smk-crt-r-price-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_post(v_inv, 'r-' || v_suffix);
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 60, 'r-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/120000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 40, 'r2-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'r2-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '96.00/64.00|160.00 earned 16000' THEN
      v_fails := v_fails || ' (R) 60 at $20 all returned, 40 kept at $10: want 96.00/64.00|160.00 earned 16000, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (R) setup failed: ' || SQLERRM || ';';
  END;

  -- S: a row an older writer left off M4's base keeps its own amount; a return takes its share and never rebases it.
  BEGIN
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 's-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 's-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 's-' || v_suffix);
    UPDATE commissions SET commission_amount = 120, order_profit = 200  -- fixture: a legacy writer's row, unmarked
     WHERE order_id = v_order AND split_percentage = 60;
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 's-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/20000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    v_got := pg_temp.cr_rows(v_order);
    IF v_got IS DISTINCT FROM '96.00/128.00|320.00' THEN
      v_fails := v_fails || ' (S) a legacy $120.00 row, 20 of 100 returned: want 96.00/128.00|320.00, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (S) setup failed: ' || SQLERRM || ';';
  END;

  -- T: Cancel Remaining writes the same amounts the return left as its new amounts before returns.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 't-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 80, 't-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 't-' || v_suffix);
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 20, 't-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/20000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    PERFORM cancel_order(v_order, v_admin, 'smk-crt-cancel-t-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '144.00/96.00|240.00 earned 24000' THEN
      v_fails := v_fails || ' (T) Cancel Remaining at the same amounts: want 144.00/96.00|240.00 earned 24000, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (T) setup failed: ' || SQLERRM || ';';
  END;

  -- U: R's sale, the kept 40 billed on an invoice dated next month: the release lands next month, not now.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_p1 := pg_temp.cr_pnl((v_month + interval '1 month')::date);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'u-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 60, 'u-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    PERFORM save_invoice(
      (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = v_inv),
      (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
          'description', ii.description, 'quantity', ii.quantity, 'unit_price_cents', 2000,
          'loaded_price_cents', ii.unit_price_cents, 'price_change_reason', 'Rolled-back smoke: priced up',
          'extended_cents', round(ii.quantity * 2000)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
         FROM invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
      'smk-crt-u-price-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_post(v_inv, 'u-' || v_suffix);
    v_got := pg_temp.cr_return(v_admin, v_customer, v_order, 60, 'u-' || v_suffix);
    IF v_got IS DISTINCT FROM 'credited/120000/memo' THEN RAISE EXCEPTION 'setup: the return closed %', v_got; END IF;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 40, 'u2-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    UPDATE invoices SET invoice_date = (v_month + interval '1 month')::date + 4, due_date = (v_month + interval '1 month')::date + 34
     WHERE id = v_inv;  -- fixture: the office dates it next month
    PERFORM pg_temp.cr_post(v_inv, 'u2-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' this month ' || (pg_temp.cr_pnl(v_month) - v_p0)
             || ' next month ' || (pg_temp.cr_pnl((v_month + interval '1 month')::date) - v_p1);
    IF v_got IS DISTINCT FROM '96.00/64.00|160.00 this month 0 next month 16000' THEN
      v_fails := v_fails || ' (U) the kept 40 billed next month: want 96.00/64.00|160.00 this month 0 next month 16000, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (U) setup failed: ' || SQLERRM || ';';
  END;

  IF v_fails IS NULL OR v_fails <> '' THEN  -- NULL: a case concatenated a NULL (Sol r1 MED 16), never a pass
    RAISE EXCEPTION 'SMOKE_FAIL:%', COALESCE(v_fails, ' a case wrote NULL into the failures');
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: commission follows credited returns (A-U)';
END
$smoke$;
