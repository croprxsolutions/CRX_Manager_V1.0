-- ============================================================================
-- ROLLED-BACK smoke: a credited return reduces the rep's commission, and the profit reports take it back on the
-- day it happens (KI-13 return part, KI-184)
-- ----------------------------------------------------------------------------
-- RED-FIRST (8 Dec): written before 20270508150000_commission_follows_credited_returns.sql. On staging every return
-- case below fails with its own label; the controls (I, K, O, AG) pass. After the migration the whole chain passes.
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
--   L  60 billed at $12 on the $10 booking, 20 returned: 20 of 100 gal off the rows at any invoice price, $192.00 / $128.00
--      on $320.00; the P&L earned $288.00 ($720 of $1,000) and takes back a third of it (20 of 60 gal): $192.00
--   M  The 60% row paid before 20 of 100 come back: it keeps $240.00, the other goes to $128.00; the P&L earns $320.00
--   N  Cents: 5 gal at $6.01 (5¢ profit) split 56/33/11, 4 returned: 1¢ left, no row below zero
--   O  A report range that ends before it starts earns nothing
--   Q  The 40% row cancelled (the live set is 60%), 100 billed, 50 returned: the 60% row goes to $120.00, its own share
--      of the $200.00 left
--   R  60 billed at $20, all 60 credited, the last 40 billed at
--      $10: the customer kept 40 gal, so $96.00 / $64.00 on $160.00 and the P&L earns $160.00, not $0
--   S  A row an older writer left off M4's base (60% at $120.00 on $200.00, unmarked), 20 of 100 returned: it keeps its
--      own amount less the 20%, $96.00, never rebased to $192.00; the 40% row $128.00
--   T  80 billed, 20 returned ($192.00 / $128.00), Cancel Remaining: it writes the same $192.00 / $128.00 as the new
--      amounts before returns, so they are taken down again: $144.00 / $96.00 on $240.00, P&L $240.00
--   U  R's sale with the last 40 billed on an invoice dated next month: this month earns nothing (all it billed came
--      back), next month earns the $160.00 the kept product carries
--   P  B's discounted sale, the 60% row paid, 20 of 100 returned: $180.00 kept, $96.00, P&L $240.00; voided: $300.00
--   V  The season simulation's sale: 20 gal at $7.91 (cost $6.96), Bill Split 60/40, $5.08 freight on the 60% payer, the
--      40% payer returns 2.5 gal ($19.78 credit): $19.00 becomes $16.62 on a $16.62 base, P&L $16.62; a separate $166.40
--      sale does not move; the credit voided: $19.00 again. W: the same with two reps at 50/50: $8.31 each
--   X  Cents: the reports move by exactly what the rows moved, and a sale returned in parts to nothing leaves nothing
--   Y  Part-billed and everything billed back: the P&L earns nothing
--   Z  S's row keeps its writer's base through the return and its void
--   AA Billed in full below the booking (100 at $8): 50 returned, $120.00 / $80.00 on $200.00, P&L $160.00 (half of the
--      $320.00 it earned); the other 50 returned: nothing left on the rows or in the P&L
--   AB Billed in full above the booking (100 at $12): 16 returned, $201.60 / $134.40 on $336.00, P&L $336.00
--   AC Three reps at 70/15/15 on 68¢, an eighth returned: 41¢ / 9¢ / 9¢, and the P&L earns their 59¢ exactly
--   AD P's discounted sale, 20 back, then the 60% row paid at $144.00, then 10 more back: the 40% row $84.00, P&L $210.00
--   AE Two lines of 2.5 gal at $7.91 (each rounded up to $19.78), everything returned: nothing left, P&L $0
--   AF Two lines booked at $10, one billed at $8; that one returned whole: $176.00 left and the P&L earns $176.00
--   AG N's 5¢ sale, 1 back (1¢ off the first row), that row paid, the credit voided: the P&L earns the whole 5¢ again
--   AH 1.2 gal at $12.01 ($4.86 commission), 0.1 back: exactly 40.5¢, rounded up: $4.45 left and earned
--   AI 120.01 gal on a $370.83 commission, 13.39 back: 4,137.49996¢ is not a half cent: $41.37 off, $329.46 left
--   AJ Two lines at $10, one ordered as 50.00001 gal and billed (50 gal) at $20; 25 of it back: $88.00 off the rows and off
--      the P&L alike
--   AK 60 gal billed today and 40 of another product on an invoice dated next month; 20 of those credited today: this month
--      keeps the $231.12 it earned, next month earns $84.44 (half of the later invoice's share)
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
  v_product2 uuid;
  v_other uuid;
  v_reps int;
  v_label text;
  v_want text;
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
  SELECT id INTO v_product2 FROM products WHERE is_active = true AND current_cost = 6.96 AND inventory_unit = 'Gal' ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL OR v_rep1 IS NULL OR v_rep2 IS NULL OR v_payer2 IS NULL OR v_product IS NULL OR v_product2 IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin, two active reps, two active customers, a $6/Gal and a $6.96/Gal product';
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
    CREATE FUNCTION pg_temp.cr_deliver(p_admin uuid, p_order uuid, p_qty numeric, p_tag text, p_product uuid DEFAULT NULL) RETURNS uuid
    LANGUAGE plpgsql AS $b$
    DECLARE v_delivery uuid;
    BEGIN
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        SELECT 'SMK-CRT-' || p_tag, p_order, o.customer_id, 'scheduled', (now() AT TIME ZONE 'America/Chicago')::date, p_admin
          FROM orders o WHERE o.id = p_order
        RETURNING id INTO v_delivery;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_delivery, oi.id, oi.product_id, p_qty, 'Gal' FROM order_items oi WHERE oi.order_id = p_order AND (p_product IS NULL OR oi.product_id = p_product);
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
    -- The same for some of the lines: product id -> units.
    CREATE FUNCTION pg_temp.cr_return_lines(p_admin uuid, p_customer uuid, p_order uuid, p_units jsonb, p_tag text) RETURNS void
    LANGUAGE plpgsql AS $b$
    DECLARE v_ret uuid;
    BEGIN
      v_ret := (create_return(jsonb_build_object('customer_id', p_customer, 'order_id', p_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', (p_units ->> oi.product_id::text)::numeric,
                                             'condition', 'unopened', 'restock', false))
           FROM order_items oi WHERE oi.order_id = p_order AND p_units ? oi.product_id::text),
        'smk-crt-ret-' || p_tag) ->> 'return_id')::uuid;
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM approve_return(v_ret, p_admin, 'smk-crt-ap-' || p_tag);
      PERFORM receive_return(v_ret, p_admin, 'smk-crt-rc-' || p_tag);
      PERFORM issue_return_credit(v_ret, p_admin, 'smk-crt-ic-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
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

  -- L: 60 billed at $12 on the $10 booking, 20 back: 20 of 100 gal off the rows, a third of the earned part off the P&L.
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
    IF v_got IS DISTINCT FROM '192.00/128.00|320.00 earned 19200' THEN
      v_fails := v_fails || ' (L) 60 billed at $12, 20 returned: want 192.00/128.00|320.00 earned 19200, got ' || v_got || ';';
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

  -- N: cents. 5 gal at $6.01 (5¢ profit), split 56/33/11, 4 returned: 1¢ left, and no row goes below zero.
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

  -- R: 60 billed at $20, all 60 credited, then the last 40 billed at $10: the 40 kept gallons keep their commission.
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

  -- P: 10% standing discount, the 60% row already paid, 20 of 100 returned: the paid row keeps its amount, the pending one
  -- gives up its share, and the reports take both back. The credit voided: as before.
  BEGIN
    UPDATE customers SET standing_discount_pct = 10 WHERE id = v_customer;
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'p-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'p-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'p-' || v_suffix);
    UPDATE commissions SET status = 'paid' WHERE order_id = v_order AND split_percentage = 60;  -- fixture (payouts are off)
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'p-' || v_suffix);
    v_got := (SELECT string_agg(to_char(commission_amount, 'FM990.00'), '/' ORDER BY split_percentage DESC) FROM commissions WHERE order_id = v_order)
             || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '180.00/96.00 earned 24000' THEN
      v_fails := v_fails || ' (P) 10% off, the 60% row paid, 20 of 100 returned: want 180.00/96.00 earned 24000, got ' || v_got || ';';
    END IF;
    PERFORM void_invoice((SELECT credit_invoice_id FROM returns WHERE order_id = v_order AND status = 'credited'),
      'Rolled-back smoke: return credited in error', 'smk-crt-void-p-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_got := (SELECT string_agg(to_char(commission_amount, 'FM990.00'), '/' ORDER BY split_percentage DESC) FROM commissions WHERE order_id = v_order)
             || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '180.00/120.00 earned 30000' THEN
      v_fails := v_fails || ' (P) the credit voided: want 180.00/120.00 earned 30000, got ' || v_got || ';';
    END IF;
    UPDATE customers SET standing_discount_pct = 0 WHERE id = v_customer;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (P) setup failed: ' || SQLERRM || ';';
  END;

  -- V: the 2027 season simulation's sale. 20 gal at $7.91 (cost $6.96, $19.00 profit), Bill Split 60/40; the 60% payer
  -- also pays $5.08 freight; the 40% payer returns 2.5 of its 8 gal. W: the same sale with two reps at 50/50.
  FOR v_reps IN 1 .. 2 LOOP
    v_label := CASE v_reps WHEN 1 THEN 'V' ELSE 'W' END;
    BEGIN
      v_p0 := pg_temp.cr_pnl(v_month);
      UPDATE customers SET default_commission_split = CASE v_reps WHEN 1 THEN pg_temp.cr_split(v_rep1, 100, NULL, NULL)
                                                                  ELSE pg_temp.cr_split(v_rep1, 50, v_rep2, 50) END
       WHERE id = v_customer;
      -- a separate sale with $166.40 pending, which the return must not touch
      v_other := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT other ' || v_label, NULL,
        jsonb_build_array(jsonb_build_object('product_id', v_product2, 'product_name', '[SMOKE] Separate sale',
          'quantity', 160, 'price_per_unit', 8, 'unit_cost', 6.96, 'unit_size', 'Gal')),
        v_admin, 'smk-crt-other-' || v_label || v_suffix) ->> 'order_id')::uuid;
      v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT season ' || v_label, NULL,
        jsonb_build_array(jsonb_build_object('product_id', v_product2, 'product_name', '[SMOKE] Season sale',
          'quantity', 20, 'price_per_unit', 7.91, 'unit_cost', 6.96, 'unit_size', 'Gal')),
        v_admin, 'smk-crt-season-' || v_label || v_suffix) ->> 'order_id')::uuid;
      INSERT INTO order_shares (order_id, customer_id, customer_name, split_percentage, amount_cents, is_primary, sort_order)
        VALUES (v_order, v_customer, '[SMOKE] main', 60, 0, true, 1), (v_order, v_payer2, '[SMOKE] payer 2', 40, 0, false, 2);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM pg_temp.cr_deliver(v_admin, v_order, 20, v_label || v_suffix);
      v_inv := (SELECT id FROM invoices WHERE order_id = v_order AND customer_id = v_customer AND status = 'draft');
      PERFORM save_invoice(
        (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = v_inv),
        (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
            'description', ii.description, 'quantity', ii.quantity, 'unit_price_cents', ii.unit_price_cents,
            'extended_cents', ii.extended_cents, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
           FROM invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL)
          || jsonb_build_array(jsonb_build_object('description', 'Freight', 'quantity', 1, 'unit_price_cents', 508,
            'extended_cents', 508, 'cost_cents', 0, 'sort_order', 9, 'charge_type', 'freight')),
        'smk-crt-freight-' || v_label || v_suffix);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      v_inv := (SELECT invoice_group_id FROM invoices WHERE order_id = v_order AND status = 'draft' LIMIT 1);
      PERFORM post_invoice_group(v_inv, v_admin,
        (SELECT jsonb_object_agg(id, public._invoice_post_version(id)) FROM invoices WHERE invoice_group_id = v_inv AND deleted_at IS NULL),
        'smk-crt-season-post-' || v_label || v_suffix);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      v_got := (SELECT string_agg(total_amount_cents::text, '/' ORDER BY total_amount_cents DESC) FROM invoices
                 WHERE order_id = v_order AND status = 'posted') || ' ' || pg_temp.cr_rows(v_order)
               || ' other ' || pg_temp.cr_rows(v_other) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
      v_want := '10000/6328 ' || CASE v_reps WHEN 1 THEN '19.00' ELSE '9.50/9.50' END || '|19.00 other '
                || CASE v_reps WHEN 1 THEN '166.40' ELSE '83.20/83.20' END || '|166.40 earned 1900';
      IF v_got IS DISTINCT FROM v_want THEN RAISE EXCEPTION 'setup: posted reads %', v_got; END IF;
      v_got := pg_temp.cr_return(v_admin, v_payer2, v_order, 2.5, v_label || v_suffix);
      IF v_got IS DISTINCT FROM 'credited/1978/memo' THEN RAISE EXCEPTION 'setup: payer 2''s return closed %', v_got; END IF;
      v_got := pg_temp.cr_rows(v_order) || ' other ' || pg_temp.cr_rows(v_other) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
      v_want := CASE v_reps WHEN 1 THEN '16.62|16.62 other 166.40' ELSE '8.31/8.31|16.62 other 83.20/83.20' END || '|166.40 earned 1662';
      IF v_got IS DISTINCT FROM v_want THEN
        v_fails := v_fails || ' (' || v_label || ') 2.5 of 20 gal back: want ' || v_want || ', got ' || v_got || ';';
      END IF;
      -- paid after the return: the reports go on charging what was paid, to the cent
      UPDATE commissions SET status = 'paid' WHERE order_id = v_order;  -- fixture (payouts are off)
      PERFORM public._settle_order_commission_20270306(v_order);
      v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
      v_want := CASE v_reps WHEN 1 THEN '16.62' ELSE '8.31/8.31' END || '|16.62 earned 1662';
      IF v_got IS DISTINCT FROM v_want THEN
        v_fails := v_fails || ' (' || v_label || ') then paid: want ' || v_want || ', got ' || v_got || ';';
      END IF;
      UPDATE commissions SET status = 'pending' WHERE order_id = v_order;
      v_inv := (SELECT credit_invoice_id FROM returns WHERE order_id = v_order AND status = 'credited');
      PERFORM void_invoice(v_inv, 'Rolled-back smoke: return credited in error', 'smk-crt-void-' || v_label || v_suffix);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
      v_want := CASE v_reps WHEN 1 THEN '19.00' ELSE '9.50/9.50' END || '|19.00 earned 1900';
      IF v_got IS DISTINCT FROM v_want THEN
        v_fails := v_fails || ' (' || v_label || ') the credit voided: want ' || v_want || ', got ' || v_got || ';';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || ' (' || v_label || ') setup failed: ' || SQLERRM || ';';
    END;
  END LOOP;


  -- X: the reports follow the cents the rows really moved. A 10¢ profit sale at 50/50, 10% then 12% back: the rows give up
  -- 1¢ together (rounding each rep's report share apart would say 0¢ or 2¢); then everything back leaves nothing.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    UPDATE customers SET default_commission_split = pg_temp.cr_split(v_rep1, 50, v_rep2, 50) WHERE id = v_customer;
    v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT cents', NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Cents', 'quantity', 10,
        'price_per_unit', 6.01, 'unit_cost', 6, 'unit_size', 'Gal')), v_admin, 'smk-crt-x-' || v_suffix) ->> 'order_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 10, 'x-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'x-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '0.05/0.05|0.10 earned 10' THEN RAISE EXCEPTION 'setup: posted reads %', v_got; END IF;
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 1, 'x1-' || v_suffix);
    v_got := (SELECT sum(commission_amount)::text FROM commissions WHERE order_id = v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '0.09 earned 9' THEN v_fails := v_fails || ' (X) 10% back: want 0.09 earned 9, got ' || v_got || ';'; END IF;
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 0.2, 'x2-' || v_suffix);
    v_got := (SELECT sum(commission_amount)::text FROM commissions WHERE order_id = v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '0.09 earned 9' THEN v_fails := v_fails || ' (X) 12% back: want 0.09 earned 9, got ' || v_got || ';'; END IF;
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 8.8, 'x3-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '0.00/0.00|0.00 earned 0' THEN v_fails := v_fails || ' (X) all back: want 0.00/0.00|0.00 earned 0, got ' || v_got || ';'; END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (X) setup failed: ' || SQLERRM || ';';
  END;

  -- Y: part-billed, everything billed comes back: the reports earn nothing (the rows still hold the unbilled part).
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'y-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 33, 'y-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'y-' || v_suffix);
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 33, 'y-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '160.80/107.20|268.00 earned 0' THEN
      v_fails := v_fails || ' (Y) 33 billed, all 33 back: want 160.80/107.20|268.00 earned 0, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (Y) setup failed: ' || SQLERRM || ';';
  END;

  -- Z: S's row (a writer priced it on another base) keeps its own base through a return and its void; the sale's other row
  -- follows the sale's base both ways.
  BEGIN
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'z-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'z-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'z-' || v_suffix);
    UPDATE commissions SET commission_amount = 120, order_profit = 200 WHERE order_id = v_order AND split_percentage = 60;  -- fixture
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'z-' || v_suffix);
    v_got := (SELECT string_agg(commission_amount || ' on ' || order_profit, ', ' ORDER BY split_percentage DESC) FROM commissions WHERE order_id = v_order);
    IF v_got IS DISTINCT FROM '96.00 on 200, 128.00 on 320.00' THEN
      v_fails := v_fails || ' (Z) a writer''s base, returned: want 96.00 on 200, 128.00 on 320.00, got ' || v_got || ';';
    END IF;
    PERFORM void_invoice((SELECT credit_invoice_id FROM returns WHERE order_id = v_order AND status = 'credited'),
      'Rolled-back smoke: return credited in error', 'smk-crt-void-z-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_got := (SELECT string_agg(commission_amount || ' on ' || order_profit, ', ' ORDER BY split_percentage DESC) FROM commissions WHERE order_id = v_order);
    IF v_got IS DISTINCT FROM '120.00 on 200, 160.00 on 400.00' THEN
      v_fails := v_fails || ' (Z) the credit voided: want 120.00 on 200, 160.00 on 400.00, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (Z) setup failed: ' || SQLERRM || ';';
  END;

  -- AA: every gallon billed, below the booked price, then half and then all of it back.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'aa-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'aa-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    PERFORM save_invoice(
      (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = v_inv),
      (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
          'description', ii.description, 'quantity', ii.quantity, 'unit_price_cents', 800,
          'loaded_price_cents', ii.unit_price_cents, 'price_change_reason', 'Rolled-back smoke: repriced',
          'extended_cents', round(ii.quantity * 800)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
         FROM invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
      'smk-crt-aa-price-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_post(v_inv, 'aa-' || v_suffix);
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 50, 'aa-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '120.00/80.00|200.00 earned 16000' THEN
      v_fails := v_fails || ' (AA) 100 at $8, 50 back: want 120.00/80.00|200.00 earned 16000, got ' || v_got || ';';
    END IF;
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 50, 'aa2-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '0.00/0.00|0.00 earned 0' THEN
      v_fails := v_fails || ' (AA) 100 at $8, all back: want 0.00/0.00|0.00 earned 0, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AA) setup failed: ' || SQLERRM || ';';
  END;

  -- AB: every gallon billed, above the booked price: what was billed over the booking never absorbs a return.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'ab-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'ab-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    PERFORM save_invoice(
      (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = v_inv),
      (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
          'description', ii.description, 'quantity', ii.quantity, 'unit_price_cents', 1200,
          'loaded_price_cents', ii.unit_price_cents, 'price_change_reason', 'Rolled-back smoke: repriced',
          'extended_cents', round(ii.quantity * 1200)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
         FROM invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
      'smk-crt-ab-price-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_post(v_inv, 'ab-' || v_suffix);
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 16, 'ab-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '201.60/134.40|336.00 earned 33600' THEN
      v_fails := v_fails || ' (AB) 100 at $12, 16 back: want 201.60/134.40|336.00 earned 33600, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AB) setup failed: ' || SQLERRM || ';';
  END;

  -- AC: three reps, where one row's cents sit more than a cent from its own share: the reports still earn the rows.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    UPDATE customers SET default_commission_split = jsonb_build_object('splits', jsonb_build_array(
        jsonb_build_object('recipient', (SELECT full_name FROM profiles WHERE id = v_rep1), 'recipient_user_id', v_rep1, 'percentage', 70),
        jsonb_build_object('recipient', (SELECT full_name FROM profiles WHERE id = v_rep2), 'recipient_user_id', v_rep2, 'percentage', 15),
        jsonb_build_object('recipient', (SELECT full_name FROM profiles WHERE id = v_admin), 'recipient_user_id', v_admin, 'percentage', 15)))
     WHERE id = v_customer;
    v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT ac-' || v_suffix, NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Commission follows returns',
        'quantity', 2, 'price_per_unit', 6.34, 'unit_cost', 6, 'unit_size', 'Gal')),
      v_admin, 'smk-crt-order-ac-' || v_suffix) ->> 'order_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 2, 'ac-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'ac-' || v_suffix);
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 0.25, 'ac-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '0.41/0.09/0.09|0.59 earned 59' THEN
      v_fails := v_fails || ' (AC) an eighth back: want 0.41/0.09/0.09|0.59 earned 59, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AC) setup failed: ' || SQLERRM || ';';
  END;

  -- AD: a row paid after one return, then another return: the row still pending gives up its own share of both.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_order := pg_temp.cr_sale(v_admin, v_product, v_customer, NULL, pg_temp.cr_split(v_rep1, 60, v_rep2, 40), 'ad-' || v_suffix);
    UPDATE customers SET standing_discount_pct = 10 WHERE id = v_customer;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 100, 'ad-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'ad-' || v_suffix);
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 20, 'ad-' || v_suffix);
    UPDATE commissions SET status = 'paid' WHERE order_id = v_order AND split_percentage = 60;  -- fixture (payouts are off)
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 10, 'ad2-' || v_suffix);
    v_got := (SELECT string_agg(to_char(commission_amount, 'FM999990.00'), '/' ORDER BY split_percentage DESC)
                FROM commissions WHERE order_id = v_order AND deleted_at IS NULL AND status <> 'cancelled')
             || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '144.00/84.00 earned 21000' THEN
      v_fails := v_fails || ' (AD) 20 back, paid, 10 more back: want 144.00/84.00 earned 21000, got ' || v_got || ';';
    END IF;
    UPDATE customers SET standing_discount_pct = 0 WHERE id = v_customer;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AD) setup failed: ' || SQLERRM || ';';
  END;

  -- AE: line totals rounded up to the cent: everything back still leaves nothing.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    UPDATE customers SET default_commission_split = pg_temp.cr_split(v_rep1, 60, v_rep2, 40) WHERE id = v_customer;
    v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT ae-' || v_suffix, NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Commission follows returns',
          'quantity', 2.5, 'price_per_unit', 7.91, 'unit_cost', 6, 'unit_size', 'Gal'),
        jsonb_build_object('product_id', v_product2, 'product_name', '[SMOKE] Commission follows returns 2',
          'quantity', 2.5, 'price_per_unit', 7.91, 'unit_cost', 6.96, 'unit_size', 'Gal')),
      v_admin, 'smk-crt-order-ae-' || v_suffix) ->> 'order_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 2.5, 'ae-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'ae-' || v_suffix);
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 2.5, 'ae-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '0.00/0.00|0.00 earned 0' THEN
      v_fails := v_fails || ' (AE) rounded lines, all back: want 0.00/0.00|0.00 earned 0, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AE) setup failed: ' || SQLERRM || ';';
  END;

  -- AF: one of two lines billed below its booked price, and that one returned whole: the reports earn what the other line
  -- alone would.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    UPDATE customers SET default_commission_split = pg_temp.cr_split(v_rep1, 60, v_rep2, 40) WHERE id = v_customer;
    v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT af-' || v_suffix, NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Commission follows returns',
          'quantity', 50, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'Gal'),
        jsonb_build_object('product_id', v_product2, 'product_name', '[SMOKE] Commission follows returns 2',
          'quantity', 50, 'price_per_unit', 10, 'unit_cost', 6.96, 'unit_size', 'Gal')),
      v_admin, 'smk-crt-order-af-' || v_suffix) ->> 'order_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 50, 'af-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    PERFORM save_invoice(
      (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = v_inv),
      (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
          'description', ii.description, 'quantity', ii.quantity, 'unit_price_cents', CASE WHEN ii.product_id = v_product THEN 800 ELSE ii.unit_price_cents END,
          'loaded_price_cents', ii.unit_price_cents, 'price_change_reason', 'Rolled-back smoke: repriced',
          'extended_cents', round(ii.quantity * CASE WHEN ii.product_id = v_product THEN 800 ELSE ii.unit_price_cents END)::bigint,
          'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
         FROM invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
      'smk-crt-af-price-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_post(v_inv, 'af-' || v_suffix);
    v_ret := (create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
      (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 50, 'condition', 'unopened', 'restock', false))
         FROM order_items oi WHERE oi.order_id = v_order AND oi.product_id = v_product), 'smk-crt-ret-af-' || v_suffix) ->> 'return_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM approve_return(v_ret, v_admin, 'smk-crt-ap-af-' || v_suffix);
    PERFORM receive_return(v_ret, v_admin, 'smk-crt-rc-af-' || v_suffix);
    PERFORM issue_return_credit(v_ret, v_admin, 'smk-crt-ic-af-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '105.60/70.40|176.00 earned 17600' THEN
      v_fails := v_fails || ' (AF) the cheaper-billed line back: want 105.60/70.40|176.00 earned 17600, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AF) setup failed: ' || SQLERRM || ';';
  END;

  -- AG: a cent taken off a row that is then paid comes back to the reports when the credit is voided.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    UPDATE customers SET default_commission_split = pg_temp.cr_split(v_rep1, 60, v_rep2, 40) WHERE id = v_customer;
    v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT ag-' || v_suffix, NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Commission follows returns',
        'quantity', 5, 'price_per_unit', 6.01, 'unit_cost', 6, 'unit_size', 'Gal')),
      v_admin, 'smk-crt-order-ag-' || v_suffix) ->> 'order_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 5, 'ag-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'ag-' || v_suffix);
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 1, 'ag-' || v_suffix);
    UPDATE commissions SET status = 'paid' WHERE order_id = v_order AND split_percentage = 60;  -- fixture (payouts are off)
    v_inv := (SELECT credit_invoice_id FROM returns WHERE order_id = v_order AND status = 'credited');
    PERFORM void_invoice(v_inv, 'Rolled-back smoke: return credited in error', 'smk-crt-void-ag-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_got := 'earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM 'earned 5' THEN
      v_fails := v_fails || ' (AG) 1 of 5 back, paid, voided: want earned 5, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AG) setup failed: ' || SQLERRM || ';';
  END;

  -- AH: an exact half cent rounds up, whatever repeating decimals the units make on the way.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    UPDATE customers SET default_commission_split = pg_temp.cr_split(v_rep1, 100, NULL, NULL) WHERE id = v_customer;
    v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT ah-' || v_suffix, NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Commission follows returns',
        'quantity', 1.2, 'price_per_unit', 12.01, 'unit_cost', 6, 'unit_size', 'Gal')),
      v_admin, 'smk-crt-order-ah-' || v_suffix) ->> 'order_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    -- fixture: a writer's own amount that puts a twelfth on a half cent (so its base stays)
    UPDATE commissions SET commission_amount = 4.86, order_profit = 4.86 WHERE order_id = v_order;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 1.2, 'ah-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'ah-' || v_suffix);
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 0.1, 'ah-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '4.45|4.86 earned 445' THEN
      v_fails := v_fails || ' (AH) a twelfth back: want 4.45|4.86 earned 445, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AH) setup failed: ' || SQLERRM || ';';
  END;

  -- AI: a hair under a half cent rounds down: one rounding, never two.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    UPDATE customers SET default_commission_split = pg_temp.cr_split(v_rep1, 100, NULL, NULL) WHERE id = v_customer;
    v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT ai-' || v_suffix, NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Commission follows returns',
        'quantity', 120.01, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'Gal')),
      v_admin, 'smk-crt-order-ai-' || v_suffix) ->> 'order_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    -- fixture: a writer's own amount (so its base stays)
    UPDATE commissions SET commission_amount = 370.83, order_profit = 370.83 WHERE order_id = v_order;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 120.01, 'ai-' || v_suffix);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'ai-' || v_suffix);
    PERFORM pg_temp.cr_return(v_admin, v_customer, v_order, 13.39, 'ai-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '329.46|370.83 earned 32946' THEN
      v_fails := v_fails || ' (AI) 13.39 of 120.01 back: want 329.46|370.83 earned 32946, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AI) setup failed: ' || SQLERRM || ';';
  END;

  -- AJ: a line ordered with more decimals than an invoice line can hold is still billed in full.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    UPDATE customers SET default_commission_split = pg_temp.cr_split(v_rep1, 60, v_rep2, 40) WHERE id = v_customer;
    v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT aj-' || v_suffix, NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Commission follows returns',
          'quantity', 50.00001, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'Gal'),
        jsonb_build_object('product_id', v_product2, 'product_name', '[SMOKE] Commission follows returns 2',
          'quantity', 50, 'price_per_unit', 10, 'unit_cost', 6.96, 'unit_size', 'Gal')),
      v_admin, 'smk-crt-order-aj-' || v_suffix) ->> 'order_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 50, 'aj-' || v_suffix);
    v_inv := pg_temp.cr_draft(v_order);
    PERFORM save_invoice(
      (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = v_inv),
      (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
          'description', ii.description, 'quantity', ii.quantity, 'unit_price_cents', CASE WHEN ii.product_id = v_product THEN 2000 ELSE ii.unit_price_cents END,
          'loaded_price_cents', ii.unit_price_cents, 'price_change_reason', 'Rolled-back smoke: repriced',
          'extended_cents', round(ii.quantity * CASE WHEN ii.product_id = v_product THEN 2000 ELSE ii.unit_price_cents END)::bigint,
          'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
         FROM invoice_items ii WHERE ii.invoice_id = v_inv AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
      'smk-crt-aj-price-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_post(v_inv, 'aj-' || v_suffix);
    v_ret := (create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
      (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 25, 'condition', 'unopened', 'restock', false))
         FROM order_items oi WHERE oi.order_id = v_order AND oi.product_id = v_product), 'smk-crt-ret-aj-' || v_suffix) ->> 'return_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM approve_return(v_ret, v_admin, 'smk-crt-ap-aj-' || v_suffix);
    PERFORM receive_return(v_ret, v_admin, 'smk-crt-rc-aj-' || v_suffix);
    PERFORM issue_return_credit(v_ret, v_admin, 'smk-crt-ic-aj-' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_got := pg_temp.cr_rows(v_order) || ' earned ' || (pg_temp.cr_pnl(v_month) - v_p0);
    IF v_got IS DISTINCT FROM '158.40/105.60|264.00 earned 26400' THEN
      v_fails := v_fails || ' (AJ) 25 of 50.00001 back: want 158.40/105.60|264.00 earned 26400, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AJ) setup failed: ' || SQLERRM || ';';
  END;

  -- AK: a credit issued today on an invoice dated next month: nothing is taken back before that invoice earns anything.
  BEGIN
    v_p0 := pg_temp.cr_pnl(v_month);
    v_p1 := pg_temp.cr_pnl((v_month + interval '1 month')::date);
    UPDATE customers SET default_commission_split = pg_temp.cr_split(v_rep1, 60, v_rep2, 40) WHERE id = v_customer;
    v_order := (create_direct_order(v_customer, (now() AT TIME ZONE 'America/Chicago')::date, '[SMOKE] CRT ak-' || v_suffix, NULL,
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Commission follows returns',
          'quantity', 60, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'Gal'),
        jsonb_build_object('product_id', v_product2, 'product_name', '[SMOKE] Commission follows returns 2',
          'quantity', 40, 'price_per_unit', 10.96, 'unit_cost', 6.96, 'unit_size', 'Gal')),
      v_admin, 'smk-crt-order-ak-' || v_suffix) ->> 'order_id')::uuid;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 60, 'ak-' || v_suffix, v_product);
    PERFORM pg_temp.cr_post(pg_temp.cr_draft(v_order), 'ak-' || v_suffix);
    PERFORM pg_temp.cr_deliver(v_admin, v_order, 40, 'ak2-' || v_suffix, v_product2);
    v_inv := pg_temp.cr_draft(v_order);
    UPDATE invoices SET invoice_date = (v_month + interval '1 month')::date + 4, due_date = (v_month + interval '1 month')::date + 34
     WHERE id = v_inv;  -- fixture: the office dates it next month
    PERFORM pg_temp.cr_post(v_inv, 'ak2-' || v_suffix);
    PERFORM pg_temp.cr_return_lines(v_admin, v_customer, v_order, jsonb_build_object(v_product2, 20), 'ak-' || v_suffix);
    v_got := pg_temp.cr_rows(v_order) || ' this month ' || (pg_temp.cr_pnl(v_month) - v_p0)
             || ' next month ' || (pg_temp.cr_pnl((v_month + interval '1 month')::date) - v_p1);
    IF v_got IS DISTINCT FROM '189.34/126.22|315.56 this month 23112 next month 8444' THEN
      v_fails := v_fails || ' (AK) a credit on next month''s invoice: want 189.34/126.22|315.56 this month 23112 next month 8444, got ' || v_got || ';';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || ' (AK) setup failed: ' || SQLERRM || ';';
  END;

  IF v_fails IS NULL OR v_fails <> '' THEN  -- NULL: a case concatenated a NULL, never a pass
    RAISE EXCEPTION 'SMOKE_FAIL:%', COALESCE(v_fails, ' a case wrote NULL into the failures');
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: commission follows credited returns (A-AK)';
END
$smoke$;
