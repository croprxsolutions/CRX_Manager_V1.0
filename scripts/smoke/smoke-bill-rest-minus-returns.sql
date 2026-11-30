-- ============================================================================
-- ROLLED-BACK smoke: a return comes off the units on no invoice first, and Bill the rest subtracts them (X9)
-- ----------------------------------------------------------------------------
-- RED-FIRST (30 Nov): written before 20270409120000_bill_rest_minus_returns.sql. Against A2 (#2768) and #2763 every
-- X9 case below fails with its own label; the guard (8) already passes. After the migration the whole chain passes.
--
-- Mason (26 Nov): units returned before they are billed come off what is still owed when someone clicks Bill the
-- rest. Taha (30 Nov, Q1): a return comes off the line's unbilled units first; only the rest is credited from the
-- posted lines (A2's oldest first). Q4 (decided after Sol r1): approved, received or credited returns come off Bill
-- the rest.
--
--   1  10 delivered, the invoice lowered to 6 and posted, 4 returned: the return is $0, nothing is left to bill once
--      it is received, it closes credited at $0 with no memo, and Bill the rest is refused. (A2 alone: a $187.20
--      credit and Bill the rest still offers the 4, so the grower pays for 2 of the 6 he kept.)
--   2  The same, 5 returned: 4 come off unbilled, 1 is credited from the posted line at its billed $46.80.
--      2b: 6 returned: 2 credited ($93.60).
--   3  Two deliveries (6 billed 4, then 4 billed 2), 3 returned: they come off the newest delivery first (its 2, then 1
--      of the first): delivery 2 has nothing left, delivery 1 has 1 left at the line's allocation ($46.80), and Bill
--      the rest drafts exactly that.
--   4  Bill the rest after a return: the screen read 4 for $187.20, then 3 were received: that click is refused
--      (UNBILLED_SCOPE_CHANGED); the new 1 for $46.80 drafts; the return closes at $0. Billed 7, kept 7.
--   5  Sol r1 H4/H5 (Taha, 30 Nov, option c: approved or later returns come off Bill the rest): an approved return holds
--      the 4 unbilled units, so Bill the rest cannot bill them meanwhile (not at the order's new $50, not as a draft that
--      could be voided after a credit); received, it closes at $0 and the sale bills the 6 kept.
--   6  Two open returns never take the same unbilled units: the first takes the 4 ($0), the second is credited
--      from the posted line ($187.20); once both are received nothing is left to bill.
--   7  An approved return holds its units off Bill the rest (0 left); once cancelled they come back (4) and a new return
--      takes them again ($0).
--   8  Guard (passes today): a split payer still returns only what it was billed, credited on its own line.
--   9  #2763's case beside a return: 2.5 gal for $83.33 delivered 1.0 + 1.5, a whole-order invoice bills 0.5, then 0.5
--      returned: 1.5 left, and the screen's order_rest_cents (4999) is what Bill the rest drafts.
--  10  A sales rep who can read every invoice of the sale returns 4 of the 10/6 line: accepted, $0 (the rep's limit is
--      still what the posted lines billed).
--  11  The Returns preview reads the units a return takes first (get_return_line_sources.unbilled_first_qty = 4).
--  12-15  Sol round 1 (30 Nov): (12) a first invoice after the draft was voided leaves out units returned meanwhile,
--      and an all-returned delivery has nothing to bill; (13) guard: a rep's picked return is held to the whole line's
--      billed units; (14) when the return that held the unbilled units is cancelled, another takes them at receipt;
--      (15) units on a draft line naming no order line wait, as Bill the rest counts them billed.
--  16-21  Sol round 2 (30 Nov; Taha: one rule, no bill anywhere may include units a live or settled return holds, kept by
--      the order cap): (16) a draft of the units a live return holds is refused; (17) so is one of the units a return
--      closed at $0 holds; (18) a draft line in another unit holds a return, and a posted line naming no order line refuses
--      one; (19) cancelling the return that held the unbilled units hands them to the other at once; (20) a stale Bill the
--      rest click whose rest a return took gets UNBILLED_SCOPE_CHANGED; (21) a deleted delivery is never invoiced.
--  22-26  After Sol round 3 (Taha 30 Nov: fix 3 6 7, refuse 2 4 5): (22) a hold is pinned to the delivery it came off;
--      refused, credit by hand: (23) a pick while units on no invoice are free, (24) a line naming no order line for a
--      product on two order lines, (25) a return short of creditable lines after an older credit naming no line; (26) a
--      sales rep reads the Bill the rest view as the office does.
--  27  M8 (Office role, merged 30 Nov): Office bills the rest too, and the units a return holds are still subtracted;
--      Office reads only the totals, never the hold rows (Sol on the M8 rebuild, HIGH #2).
--  28  A soft-deleted return that is restored holds its units again; refused if they were billed meanwhile (HIGH #3).
--
-- Tax is written at commit (deferred triggers), so each step ends with SET CONSTRAINTS ALL IMMEDIATE / DEFERRED.
-- HOW TO RUN: execute this whole file as ONE statement in a container (the prover does). It ALWAYS ends with an
-- exception, so every fixture is rolled back: SMOKE_PASS_ROLLBACK when every case passes, SMOKE_FAIL otherwise.
-- CONTAINER ONLY: it delivers, invoices and credits.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_customer uuid;
  v_payer uuid;
  v_product public.products%ROWTYPE;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_order uuid;
  v_inv uuid;
  v_inv_b uuid;
  v_line uuid;
  v_ret uuid;
  v_ret2 uuid;
  v_credit bigint;
  v_n numeric;
  v_c bigint;
  v_txt text;
  v_r jsonb;
  v_fails text := '';
BEGIN
  IF to_regclass('public.billing_m4_switch') IS NOT NULL THEN UPDATE public.billing_m4_switch SET enabled = true; END IF;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_customer FROM customers WHERE is_active = true ORDER BY created_at, id LIMIT 1;
  SELECT id INTO v_payer FROM customers WHERE is_active = true AND id <> v_customer ORDER BY created_at, id LIMIT 1;
  SELECT * INTO v_product FROM products
   WHERE is_active = true AND current_cost > 0 AND current_cost < 30 AND current_cost = round(current_cost, 2)
   ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL OR v_customer IS NULL OR v_payer IS NULL OR v_product.id IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin and rep, two active customers and an active product costing under $30';
  END IF;

  EXECUTE $f$
    -- An order of p_qty at p_price (p_total when given), nothing delivered yet.
    CREATE FUNCTION pg_temp.x9_order(p_admin uuid, p_product uuid, p_cost numeric, p_customer uuid, p_price numeric,
      p_qty numeric, p_tag text, p_total numeric DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_order uuid;
    BEGIN
      INSERT INTO orders (order_number, customer_id, order_date, status, salesman_id)
        VALUES ('SMK-X9-' || p_tag, p_customer, CURRENT_DATE, 'confirmed', p_admin) RETURNING id INTO v_order;
      PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
      INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
        total_units_needed, total_price, quantity_delivered, quantity_remaining)
        VALUES (v_order, p_product, '[SMOKE] X9 line', 'gal', p_price, p_cost, p_qty, coalesce(p_total, p_price * p_qty), 0, p_qty);
      PERFORM set_config('app.crx_below_cost_operation', '', true);
      RETURN v_order;
    END $b$;
    -- Deliver p_qty of the order's line; returns its sale invoice (a draft), or NULL for a split order.
    CREATE FUNCTION pg_temp.x9_deliver(p_admin uuid, p_order uuid, p_customer uuid, p_qty numeric, p_tag text)
    RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_delivery uuid;
    BEGIN
      INSERT INTO deliveries (delivery_number, order_id, customer_id, status, scheduled_date, created_by)
        VALUES ('SMK-X9-' || p_tag, p_order, p_customer, 'scheduled', CURRENT_DATE, p_admin) RETURNING id INTO v_delivery;
      INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, unit_size)
        SELECT v_delivery, oi.id, oi.product_id, p_qty, 'gal' FROM order_items oi WHERE oi.order_id = p_order;
      PERFORM confirm_delivery(v_delivery, p_admin, 'smk-x9-confirm-' || p_tag);
      PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', p_admin, NULL, NULL, NULL,
        'smk-x9-complete-' || p_tag, NULL, 'no_proof', 'Rolled-back smoke; X9 bill the rest minus returns');
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      IF EXISTS (SELECT 1 FROM order_item_field_allocations f JOIN order_items oi ON oi.id = f.order_item_id
                  WHERE oi.order_id = p_order) THEN
        RETURN NULL;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM invoices WHERE delivery_id = v_delivery AND invoice_type <> 'credit_memo') THEN
        PERFORM create_invoice_for_unbilled_delivery(v_delivery, p_admin, 'smk-x9-invoice-' || p_tag);
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      END IF;
      RETURN (SELECT id FROM invoices WHERE delivery_id = v_delivery AND invoice_type <> 'credit_memo'
                AND status NOT IN ('voided', 'cancelled') AND deleted_at IS NULL);
    END $b$;
    CREATE FUNCTION pg_temp.x9_post(p_invoice uuid, p_tag text) RETURNS void LANGUAGE plpgsql AS $b$
    BEGIN
      PERFORM post_invoice(p_invoice, _invoice_post_version(p_invoice), 'smk-x9-post-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END $b$;
    -- A draft's one product line set to p_qty units (a short bill), through save_invoice.
    CREATE FUNCTION pg_temp.x9_short_bill(p_invoice uuid, p_qty numeric, p_tag text) RETURNS void LANGUAGE plpgsql AS $b$
    BEGIN
      PERFORM save_invoice(
        (SELECT jsonb_build_object('id', i.id, 'customer_id', i.customer_id, 'invoice_type', i.invoice_type) FROM invoices i WHERE i.id = p_invoice),
        (SELECT jsonb_agg(jsonb_build_object('id', ii.id, 'order_item_id', ii.order_item_id, 'product_id', ii.product_id,
            'description', ii.description, 'quantity', p_qty, 'unit_price_cents', ii.unit_price_cents,
            'extended_cents', round(p_qty * ii.unit_price_cents)::bigint, 'cost_cents', ii.cost_cents, 'unit_size', ii.unit_size))
           FROM invoice_items ii WHERE ii.invoice_id = p_invoice AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL),
        'smk-x9-short-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END $b$;
    -- 10 delivered at $46.80, the draft lowered to p_billed and posted; returns the posted invoice.
    CREATE FUNCTION pg_temp.x9_short_sale(p_admin uuid, p_product uuid, p_cost numeric, p_customer uuid, p_billed numeric,
      p_tag text) RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_order uuid; v_inv uuid;
    BEGIN
      v_order := pg_temp.x9_order(p_admin, p_product, p_cost, p_customer, 46.80, 10, p_tag);
      v_inv := pg_temp.x9_deliver(p_admin, v_order, p_customer, 10, p_tag);
      PERFORM pg_temp.x9_short_bill(v_inv, p_billed, p_tag);
      PERFORM pg_temp.x9_post(v_inv, p_tag);
      RETURN v_inv;
    END $b$;
    -- A return of p_qty of the order's one line (p_extra merged into the item), approved.
    CREATE FUNCTION pg_temp.x9_return(p_admin uuid, p_customer uuid, p_order uuid, p_qty numeric, p_tag text,
      p_extra jsonb DEFAULT '{}'::jsonb) RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_ret uuid;
    BEGIN
      v_ret := (create_return(jsonb_build_object('customer_id', p_customer, 'order_id', p_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', p_qty, 'condition', 'unopened', 'restock', false)
                          || p_extra)
           FROM order_items oi WHERE oi.order_id = p_order),
        'smk-x9-ret-' || p_tag) ->> 'return_id')::uuid;
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      PERFORM approve_return(v_ret, p_admin, 'smk-x9-ap-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      RETURN v_ret;
    END $b$;
    CREATE FUNCTION pg_temp.x9_receive(p_admin uuid, p_ret uuid, p_tag text) RETURNS void LANGUAGE plpgsql AS $b$
    BEGIN
      PERFORM receive_return(p_ret, p_admin, 'smk-x9-rc-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END $b$;
    -- Credit a received return: "status/credit cents/memo or no memo".
    CREATE FUNCTION pg_temp.x9_credit(p_admin uuid, p_ret uuid, p_tag text) RETURNS text LANGUAGE plpgsql AS $b$
    BEGIN
      PERFORM issue_return_credit(p_ret, p_admin, 'smk-x9-ic-' || p_tag);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      RETURN (SELECT r.status || '/' || coalesce(abs(i.total_amount_cents), r.total_credit_cents) || '/'
                     || CASE WHEN r.credit_invoice_id IS NULL THEN 'no memo' ELSE 'memo' END
                FROM returns r LEFT JOIN invoices i ON i.id = r.credit_invoice_id WHERE r.id = p_ret);
    END $b$;
    -- fixture only: an approved return line as code before A2 wrote it (no invoice lines recorded)
    CREATE FUNCTION pg_temp.x9_legacy_return(p_admin uuid, p_customer uuid, p_order uuid, p_qty numeric, p_unit_cents bigint)
    RETURNS uuid LANGUAGE plpgsql AS $b$
    DECLARE v_ret uuid;
    BEGIN
      INSERT INTO returns (return_number, customer_id, order_id, reason, requested_by, status, approved_by, approved_at)
        VALUES (next_return_number(), p_customer, p_order, 'other', p_admin, 'approved', p_admin, now()) RETURNING id INTO v_ret;
      INSERT INTO return_items (return_id, order_item_id, product_id, product_name, quantity, unit, unit_price_cents,
          extended_cents, condition, restock, sort_order, priced_from)
        SELECT v_ret, oi.id, oi.product_id, oi.product_name, p_qty, coalesce(oi.unit_size, 'ea'), p_unit_cents,
               round(p_qty * p_unit_cents)::bigint, 'unopened', false, 0, 'unrecorded'
          FROM order_items oi WHERE oi.order_id = p_order;
      RETURN v_ret;
    END $b$;
    -- What one return line is priced at.
    CREATE FUNCTION pg_temp.x9_priced(p_ret uuid) RETURNS bigint LANGUAGE sql AS $b$
      SELECT sum(extended_cents)::bigint FROM return_items WHERE return_id = p_ret $b$;
    -- What is left to bill on one delivery: "units/cents".
    CREATE FUNCTION pg_temp.x9_rest(p_delivery uuid) RETURNS text LANGUAGE sql AS $b$
      SELECT coalesce(sum(unbilled_qty), 0)::numeric(12,2) || '/' || coalesce(sum(unbilled_cents), 0)
        FROM delivery_billing_remainders WHERE delivery_id = p_delivery $b$;
    -- A return's credit lines as "source line id:cents" (cents negative).
    CREATE FUNCTION pg_temp.x9_credit_lines(p_ret uuid) RETURNS text LANGUAGE sql AS $b$
      SELECT string_agg(coalesce(ii.return_credit_source_item_id::text, 'none') || ':' || ii.extended_cents, ','
                        ORDER BY ii.return_credit_source_item_id::text, ii.extended_cents)
        FROM returns r JOIN invoice_items ii ON ii.invoice_id = r.credit_invoice_id
       WHERE r.id = p_ret AND ii.quantity < 0 $b$;
    CREATE FUNCTION pg_temp.x9_line(p_invoice uuid) RETURNS uuid LANGUAGE sql AS $b$
      SELECT ii.id FROM invoice_items ii WHERE ii.invoice_id = p_invoice AND ii.product_id IS NOT NULL
         AND ii.charge_type IS NULL AND ii.quantity > 0 ORDER BY ii.created_at, ii.id LIMIT 1 $b$;
    CREATE FUNCTION pg_temp.x9_order_of(p_invoice uuid) RETURNS uuid LANGUAGE sql AS $b$
      SELECT order_id FROM invoices WHERE id = p_invoice $b$;
    CREATE FUNCTION pg_temp.x9_delivery_of(p_invoice uuid) RETURNS uuid LANGUAGE sql AS $b$
      SELECT delivery_id FROM invoices WHERE id = p_invoice $b$;
    -- What the order's sale invoices bill: "cents/units".
    CREATE FUNCTION pg_temp.x9_billed(p_order uuid) RETURNS text LANGUAGE sql AS $b$
      SELECT coalesce(sum(ii.extended_cents), 0) || '/' || coalesce(sum(ii.quantity), 0)::numeric(12,2)
        FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
       WHERE i.order_id = p_order AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL
         AND i.status NOT IN ('voided', 'cancelled') AND ii.product_id IS NOT NULL AND ii.charge_type IS NULL $b$;
  $f$;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  -- No standing discount, so the only thing moving a price is the invoice line itself.
  UPDATE customers SET standing_discount_pct = 0 WHERE id IN (v_customer, v_payer);

  -- 1: 10 delivered, 6 billed and posted, 4 returned.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '1-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '1-' || v_suffix);
    IF pg_temp.x9_priced(v_ret) IS DISTINCT FROM 0 THEN
      v_fails := v_fails || format(' (1) the return of the 4 unbilled units is priced %s cents, want 0;', pg_temp.x9_priced(v_ret));
    END IF;
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '1-' || v_suffix);
    IF pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)) IS DISTINCT FROM '0.00/0' THEN
      v_fails := v_fails || format(' (1) once the 4 are received Bill the rest still offers %s, want 0.00/0;', pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)));
    END IF;
    v_txt := pg_temp.x9_credit(v_admin, v_ret, '1-' || v_suffix);
    IF v_txt IS DISTINCT FROM 'credited/0/no memo' THEN
      v_fails := v_fails || format(' (1) the return closed %s, want credited/0/no memo;', v_txt);
    END IF;
    BEGIN
      PERFORM create_invoice_for_unbilled_delivery(pg_temp.x9_delivery_of(v_inv), v_admin, 'smk-x9-rest-1' || v_suffix,
        'rest_delivery', 18720, 4);
      v_fails := v_fails || ' (1) Bill the rest billed the 4 returned units;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'UNBILLED_SCOPE_CHANGED%' THEN
        v_fails := v_fails || format(' (1) Bill the rest is refused with %s, want UNBILLED_SCOPE_CHANGED;', SQLERRM);
      END IF;
    END;
    IF pg_temp.x9_billed(v_order) IS DISTINCT FROM '28080/6.00' THEN
      v_fails := v_fails || format(' (1) the sale bills %s, want 28080/6.00 (the 6 kept);', pg_temp.x9_billed(v_order));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (1) setup failed: %s;', SQLERRM);
  END;

  -- 2 and 2b: 5 and 6 returned of the 10/6 line.
  DECLARE
    v_qty numeric;
    v_want bigint;
  BEGIN
    FOREACH v_qty IN ARRAY ARRAY[5, 6]::numeric[] LOOP
      v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '2-' || v_qty || '-' || v_suffix);
      v_order := pg_temp.x9_order_of(v_inv);
      v_line := pg_temp.x9_line(v_inv);
      v_want := (v_qty - 4) * 4680;
      v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, v_qty, '2-' || v_qty || '-' || v_suffix);
      PERFORM pg_temp.x9_receive(v_admin, v_ret, '2-' || v_qty || '-' || v_suffix);
      v_txt := pg_temp.x9_credit(v_admin, v_ret, '2-' || v_qty || '-' || v_suffix);
      IF v_txt IS DISTINCT FROM 'credited/' || v_want || '/memo' OR pg_temp.x9_credit_lines(v_ret) IS DISTINCT FROM v_line::text || ':-' || v_want
         OR pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)) IS DISTINCT FROM '0.00/0' THEN
        v_fails := v_fails || format(' (%s) a return of %s with 4 unbilled closed %s on lines [%s] leaving %s to bill, want %s from the posted line and nothing left;',
          CASE v_qty WHEN 5 THEN '2' ELSE '2b' END, v_qty, v_txt, pg_temp.x9_credit_lines(v_ret),
          pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)), v_want);
      END IF;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (2) setup failed: %s;', SQLERRM);
  END;

  -- 3: two deliveries, 6 billed 4 and 4 billed 2; 3 returned come off the newest delivery first.
  BEGIN
    v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '3-' || v_suffix);
    v_inv := pg_temp.x9_deliver(v_admin, v_order, v_customer, 6, '3a-' || v_suffix);
    PERFORM pg_temp.x9_short_bill(v_inv, 4, '3a-' || v_suffix);
    PERFORM pg_temp.x9_post(v_inv, '3a-' || v_suffix);
    v_inv_b := pg_temp.x9_deliver(v_admin, v_order, v_customer, 4, '3b-' || v_suffix);
    PERFORM pg_temp.x9_short_bill(v_inv_b, 2, '3b-' || v_suffix);
    PERFORM pg_temp.x9_post(v_inv_b, '3b-' || v_suffix);
    -- fixture only: in one transaction both completions read the same now(); the first was completed earlier
    UPDATE deliveries SET completed_at = completed_at - interval '1 hour' WHERE id = pg_temp.x9_delivery_of(v_inv);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 3, '3-' || v_suffix);
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '3-' || v_suffix);
    v_txt := pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)) || ' and ' || pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv_b));
    IF v_txt IS DISTINCT FROM '1.00/4680 and 0.00/0' THEN
      v_fails := v_fails || format(' (3) after 3 returned the deliveries have %s left, want 1.00/4680 and 0.00/0;', v_txt);
    ELSE
      v_r := create_invoice_for_unbilled_delivery(pg_temp.x9_delivery_of(v_inv), v_admin, 'smk-x9-rest-3' || v_suffix,
        'rest_delivery', 4680, 1);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      IF (v_r->>'total_cents')::bigint IS DISTINCT FROM 4680 OR pg_temp.x9_billed(v_order) IS DISTINCT FROM '32760/7.00' THEN
        v_fails := v_fails || format(' (3) Bill the rest drafted %s, the sale bills %s, want 4680 and 32760/7.00;', v_r->>'total_cents', pg_temp.x9_billed(v_order));
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (3) setup failed: %s;', SQLERRM);
  END;

  -- 4: the screen read 4 for $187.20; 3 are received before the click.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '4-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    IF pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)) IS DISTINCT FROM '4.00/18720' THEN
      RAISE EXCEPTION 'the screen does not start at 4.00/18720: %', pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv));
    END IF;
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 3, '4-' || v_suffix);
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '4-' || v_suffix);
    BEGIN
      PERFORM create_invoice_for_unbilled_delivery(pg_temp.x9_delivery_of(v_inv), v_admin, 'smk-x9-rest-4a' || v_suffix,
        'rest_delivery', 18720, 4);
      v_fails := v_fails || ' (4) Bill the rest drafted the 4 the screen read, though 3 were received since;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'UNBILLED_SCOPE_CHANGED%' THEN
        v_fails := v_fails || format(' (4) the stale click is refused with %s, want UNBILLED_SCOPE_CHANGED;', SQLERRM);
      END IF;
    END;
    BEGIN
      v_r := create_invoice_for_unbilled_delivery(pg_temp.x9_delivery_of(v_inv), v_admin, 'smk-x9-rest-4b' || v_suffix,
        'rest_delivery', 4680, 1);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      v_txt := pg_temp.x9_credit(v_admin, v_ret, '4-' || v_suffix);
      IF (v_r->>'total_cents')::bigint IS DISTINCT FROM 4680 OR v_txt IS DISTINCT FROM 'credited/0/no memo'
         OR pg_temp.x9_billed(v_order) IS DISTINCT FROM '32760/7.00' THEN
        v_fails := v_fails || format(' (4) the rest drafted %s, the return closed %s, the sale bills %s, want 4680, credited/0/no memo, 32760/7.00;',
          v_r->>'total_cents', v_txt, pg_temp.x9_billed(v_order));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (4) Bill the rest of the 1 left failed: %s;', SQLERRM);
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (4) setup failed: %s;', SQLERRM);
  END;

  -- 5 (Sol r1 H4, H5; Taha 30 Nov, option c): an approved return holds the 4 unbilled units, so Bill the rest cannot
  --    bill them meanwhile, at the order's new $50 or at all: no rest invoice exists to credit at another rate (H4), and
  --    no rest draft exists to be voided after a credit (H5). Received, the return closes at $0; the sale bills the 6.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '5-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '5-' || v_suffix);
    IF pg_temp.x9_priced(v_ret) IS DISTINCT FROM 0 OR pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)) IS DISTINCT FROM '0.00/0' THEN
      v_fails := v_fails || format(' (5) an approved return of the 4 unbilled is priced %s and leaves %s to bill, want 0 and 0.00/0 (approved or later);',
        pg_temp.x9_priced(v_ret), pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)));
    END IF;
    UPDATE order_items SET price_per_unit = 50, total_price = 500 WHERE order_id = v_order;  -- the order's price moves to $50
    FOREACH v_txt IN ARRAY ARRAY['18720', '20000'] LOOP
      BEGIN
        PERFORM create_invoice_for_unbilled_delivery(pg_temp.x9_delivery_of(v_inv), v_admin, 'smk-x9-rest-5-' || v_txt || v_suffix,
          'rest_delivery', v_txt::bigint, 4);
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
        v_fails := v_fails || format(' (5) Bill the rest drafted the 4 units an approved return holds (%s cents);', v_txt);
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'UNBILLED_SCOPE_CHANGED%' THEN
          v_fails := v_fails || format(' (5) Bill the rest of the held units is refused with %s, want UNBILLED_SCOPE_CHANGED;', SQLERRM);
        END IF;
      END;
    END LOOP;
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '5-' || v_suffix);
    v_txt := pg_temp.x9_credit(v_admin, v_ret, '5-' || v_suffix);
    IF v_txt IS DISTINCT FROM 'credited/0/no memo' OR pg_temp.x9_billed(v_order) IS DISTINCT FROM '28080/6.00'
       OR EXISTS (SELECT 1 FROM invoices WHERE order_id = v_order AND id <> v_inv AND invoice_type <> 'credit_memo') THEN
      v_fails := v_fails || format(' (5) the held return closed %s and the sale bills %s, want credited/0/no memo, 28080/6.00 and no other invoice;',
        v_txt, pg_temp.x9_billed(v_order));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (5) setup failed: %s;', SQLERRM);
  END;

  -- 6: two open returns of 4 on the 10/6 line.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '6-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '6a-' || v_suffix);
    v_ret2 := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '6b-' || v_suffix);
    IF (pg_temp.x9_priced(v_ret), pg_temp.x9_priced(v_ret2)) IS DISTINCT FROM (0::bigint, 18720::bigint) THEN
      v_fails := v_fails || format(' (6) two open returns of 4 are priced %s and %s, want 0 and 18720;', pg_temp.x9_priced(v_ret), pg_temp.x9_priced(v_ret2));
    END IF;
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '6a-' || v_suffix);
    PERFORM pg_temp.x9_receive(v_admin, v_ret2, '6b-' || v_suffix);
    v_txt := pg_temp.x9_credit(v_admin, v_ret, '6a-' || v_suffix) || ' and ' || pg_temp.x9_credit(v_admin, v_ret2, '6b-' || v_suffix);
    IF v_txt IS DISTINCT FROM 'credited/0/no memo and credited/18720/memo' OR pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)) IS DISTINCT FROM '0.00/0' THEN
      v_fails := v_fails || format(' (6) the two returns closed %s leaving %s to bill, want credited/0/no memo and credited/18720/memo, nothing left;',
        v_txt, pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (6) setup failed: %s;', SQLERRM);
  END;

  -- 7: an approved return holds its units off Bill the rest; once cancelled they come back, and a new return takes them.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '7-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '7a-' || v_suffix);
    IF pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)) IS DISTINCT FROM '0.00/0' THEN
      v_fails := v_fails || format(' (7) an approved return of the 4 unbilled leaves %s to bill, want 0.00/0;', pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)));
    END IF;
    PERFORM cancel_return(v_ret, 'Rolled-back smoke: X9 cancel', v_admin, 'smk-x9-cancel-7' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    v_txt := pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv));
    v_ret2 := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '7b-' || v_suffix);
    IF v_txt IS DISTINCT FROM '4.00/18720' OR pg_temp.x9_priced(v_ret2) IS DISTINCT FROM 0 THEN
      v_fails := v_fails || format(' (7) after a cancelled return %s is left to bill and a new return of 4 is priced %s, want 4.00/18720 and 0;',
        v_txt, pg_temp.x9_priced(v_ret2));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (7) setup failed: %s;', SQLERRM);
  END;

  -- 8: guard, a split payer (landlord billed 3 of 6 @ $30) returns 1, credited $30.00 on its own line.
  DECLARE
    v_field uuid;
    v_group uuid;
  BEGIN
    v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 30, 6, '8-' || v_suffix);
    INSERT INTO fields (customer_id, field_name, crop_type, total_acres)
      VALUES (v_customer, '[SMOKE] X9 split field ' || v_suffix, 'corn', 100) RETURNING id INTO v_field;
    INSERT INTO field_billing_defaults (field_id, customer_id, split_pct, is_primary)
      VALUES (v_field, v_customer, 50, true), (v_field, v_payer, 50, false);
    INSERT INTO order_item_field_allocations (order_item_id, field_id, acres)
      SELECT oi.id, v_field, 100 FROM order_items oi WHERE oi.order_id = v_order;
    PERFORM pg_temp.x9_deliver(v_admin, v_order, v_customer, 6, '8-' || v_suffix);
    IF NOT EXISTS (SELECT 1 FROM invoices WHERE order_id = v_order AND invoice_group_id IS NOT NULL) THEN
      PERFORM create_split_invoices_from_order(v_order, NULL, 'chemical_sale', 'smk-x9-split-8' || v_suffix);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    END IF;
    SELECT invoice_group_id INTO v_group FROM invoices WHERE order_id = v_order AND invoice_group_id IS NOT NULL LIMIT 1;
    PERFORM post_invoice_group(v_group, v_admin,
      (SELECT jsonb_object_agg(i.id, _invoice_post_version(i.id)) FROM invoices i WHERE i.invoice_group_id = v_group AND i.deleted_at IS NULL),
      'smk-x9-post-8' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    SELECT ii.id INTO v_line FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
     WHERE i.invoice_group_id = v_group AND i.customer_id = v_payer AND ii.quantity > 0 AND ii.product_id IS NOT NULL;
    v_ret := pg_temp.x9_return(v_admin, v_payer, v_order, 1, '8-' || v_suffix);
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '8-' || v_suffix);
    v_txt := pg_temp.x9_credit(v_admin, v_ret, '8-' || v_suffix);
    IF v_txt IS DISTINCT FROM 'credited/3000/memo' OR pg_temp.x9_credit_lines(v_ret) IS DISTINCT FROM v_line::text || ':-3000' THEN
      v_fails := v_fails || format(' (8) the landlord''s return of 1 closed %s on [%s], want 3000 on its own line;', v_txt, pg_temp.x9_credit_lines(v_ret));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (8) the split payer guard failed: %s;', SQLERRM);
  END;

  -- 9: #2763's rounding case beside a return of 0.5.
  DECLARE
    v_d1 uuid;
    v_d2 uuid;
    v_whole uuid;
  BEGIN
    v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 33.33, 2.5, '9-' || v_suffix, 83.33);
    v_d1 := pg_temp.x9_delivery_of(pg_temp.x9_deliver(v_admin, v_order, v_customer, 1.0, '9a-' || v_suffix));
    v_d2 := pg_temp.x9_delivery_of(pg_temp.x9_deliver(v_admin, v_order, v_customer, 1.5, '9b-' || v_suffix));
    UPDATE invoices SET status = 'cancelled' WHERE order_id = v_order AND delivery_id IS NOT NULL;  -- fixture only
    PERFORM save_invoice(jsonb_build_object('order_id', v_order, 'customer_id', v_customer, 'invoice_type', 'chemical_sale'),
      (SELECT jsonb_build_array(jsonb_build_object('order_item_id', oi.id, 'product_id', oi.product_id, 'description', '[SMOKE] X9 line',
         'quantity', 0.5, 'unit_price_cents', 3333, 'extended_cents', 1667, 'cost_cents', round(oi.cost_per_unit * 100), 'unit_size', 'gal'))
         FROM order_items oi WHERE oi.order_id = v_order), 'smk-x9-whole-9' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    SELECT id INTO v_whole FROM invoices WHERE order_id = v_order AND delivery_id IS NULL AND invoice_type <> 'credit_memo'
       AND status NOT IN ('voided', 'cancelled');
    PERFORM pg_temp.x9_post(v_whole, '9w-' || v_suffix);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 0.5, '9-' || v_suffix);
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '9-' || v_suffix);
    SELECT sum(unbilled_qty), sum(order_rest_cents)::bigint INTO v_n, v_c
      FROM delivery_billing_remainders WHERE order_id = v_order AND unbilled_qty > 0;
    IF v_n IS DISTINCT FROM 1.5 OR v_c IS DISTINCT FROM 4999 THEN
      v_fails := v_fails || format(' (9) beside a whole-order invoice and a return of 0.5 the screen reads %s units for %s, want 1.5 for 4999;', v_n, v_c);
    ELSE
      v_r := create_invoice_for_unbilled_delivery(v_d2, v_admin, 'smk-x9-rest-9' || v_suffix, 'rest_order', v_c, v_n);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      IF (v_r->>'total_cents')::bigint IS DISTINCT FROM 4999 OR pg_temp.x9_billed(v_order) IS DISTINCT FROM '6666/2.00' THEN
        v_fails := v_fails || format(' (9) Bill the rest drafted %s and the sale bills %s, want 4999 and 6666/2.00;', v_r->>'total_cents', pg_temp.x9_billed(v_order));
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (9) setup failed: %s;', SQLERRM);
  END;

  -- 10: a sales rep who can read every invoice of the sale returns 4 of the 10/6 line.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '10-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    UPDATE invoices SET salesman_id = v_rep WHERE id = v_inv;  -- fixture only: the rep can read the posted invoice
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
    BEGIN
      v_ret := (create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 4, 'condition', 'unopened'))
           FROM order_items oi WHERE oi.order_id = v_order), 'smk-x9-ret-10' || v_suffix) ->> 'return_id')::uuid;
      IF pg_temp.x9_priced(v_ret) IS DISTINCT FROM 0 THEN
        v_fails := v_fails || format(' (10) a rep''s return of the 4 unbilled is priced %s, want 0;', pg_temp.x9_priced(v_ret));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_fails := v_fails || format(' (10) a rep''s return of 4 of the 6 billed was refused: %s;', SQLERRM);
    END;
    BEGIN
      PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 3, 'condition', 'unopened'))
           FROM order_items oi WHERE oi.order_id = v_order), 'smk-x9-ret-10b' || v_suffix);
      v_fails := v_fails || ' (10) a rep returned 7 of a line billed for 6;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_QUANTITY_EXCEEDS_BILLED_SHARE%' THEN
        v_fails := v_fails || format(' (10) a rep''s 7th unit is refused with %s, want RETURN_QUANTITY_EXCEEDS_BILLED_SHARE;', SQLERRM);
      END IF;
    END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (10) setup failed: %s;', SQLERRM);
  END;

  -- 11: the Returns preview reads the units a return takes first.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '11-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    EXECUTE 'SELECT string_agg(DISTINCT unbilled_first_qty::text, '','') FROM public.get_return_line_sources($1, $2)'
      INTO v_txt USING v_order, v_customer;
    IF v_txt IS DISTINCT FROM '4' AND v_txt IS DISTINCT FROM '4.0000' THEN
      v_fails := v_fails || format(' (11) the preview reads %s units taken first, want 4;', v_txt);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (11) the preview read failed: %s;', SQLERRM);
  END;

  -- 12 (Sol r1 H1): a first invoice of a delivery whose draft was voided leaves out the units returned meanwhile; when
  --    all of them came back there is nothing to bill.
  BEGIN
    v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '12-' || v_suffix);
    v_inv := pg_temp.x9_deliver(v_admin, v_order, v_customer, 10, '12-' || v_suffix);
    v_line := pg_temp.x9_delivery_of(v_inv);
    UPDATE invoices SET status = 'cancelled' WHERE id = v_inv;  -- fixture only: the draft voided
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '12-' || v_suffix);
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '12-' || v_suffix);
    v_txt := pg_temp.x9_credit(v_admin, v_ret, '12-' || v_suffix);
    v_r := create_invoice_for_unbilled_delivery(v_line, v_admin, 'smk-x9-new-12' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    IF v_txt IS DISTINCT FROM 'credited/0/no memo' OR (v_r->>'total_cents')::bigint IS DISTINCT FROM 28080 THEN
      v_fails := v_fails || format(' (12) with 4 of 10 returned before any invoice the return closed %s and Create Invoice drafted %s, want credited/0/no memo and 28080 (the 6 kept);', v_txt, v_r->>'total_cents');
    END IF;
    v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 5, '12b-' || v_suffix);
    v_inv := pg_temp.x9_deliver(v_admin, v_order, v_customer, 5, '12b-' || v_suffix);
    v_line := pg_temp.x9_delivery_of(v_inv);
    UPDATE invoices SET status = 'cancelled' WHERE id = v_inv;  -- fixture only
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 5, '12b-' || v_suffix);
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '12b-' || v_suffix);
    BEGIN
      PERFORM create_invoice_for_unbilled_delivery(v_line, v_admin, 'smk-x9-new-12b' || v_suffix);
      v_fails := v_fails || ' (12) Create Invoice drafted a delivery all of whose units were returned;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'UNBILLED_ALL_RETURNED%' THEN
        v_fails := v_fails || format(' (12) an all-returned delivery is refused with %s, want UNBILLED_ALL_RETURNED;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (12) setup failed: %s;', SQLERRM);
  END;

  -- 13 (Sol r1 H2): guard: a rep's picked return is held to the whole line's billed units too.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '13-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    UPDATE invoices SET salesman_id = v_rep WHERE id = v_inv;  -- fixture only
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
    PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
      (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 4, 'condition', 'unopened'))
         FROM order_items oi WHERE oi.order_id = v_order), 'smk-x9-ret-13a' || v_suffix);
    BEGIN
      PERFORM create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
        (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 3, 'condition', 'unopened',
                                             'source_invoice_item_id', pg_temp.x9_line(v_inv)))
           FROM order_items oi WHERE oi.order_id = v_order), 'smk-x9-ret-13b' || v_suffix);
      v_fails := v_fails || ' (13) a rep returned 7 of a line billed for 6 by picking the posted line;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_QUANTITY_EXCEEDS_%' THEN
        v_fails := v_fails || format(' (13) the rep''s picked 7th unit is refused with %s;', SQLERRM);
      END IF;
    END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (13) setup failed: %s;', SQLERRM);
  END;

  -- 14 (Sol r1 H3): the return that held the unbilled units is cancelled; the other, priced from the posted line, takes
  --    them at receipt.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '14-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '14a-' || v_suffix);
    v_ret2 := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '14b-' || v_suffix);
    PERFORM cancel_return(v_ret, 'Rolled-back smoke: X9 cancel', v_admin, 'smk-x9-cancel-14' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    PERFORM pg_temp.x9_receive(v_admin, v_ret2, '14b-' || v_suffix);
    v_txt := pg_temp.x9_credit(v_admin, v_ret2, '14b-' || v_suffix);
    IF v_txt IS DISTINCT FROM 'credited/0/no memo' OR pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)) IS DISTINCT FROM '0.00/0' THEN
      v_fails := v_fails || format(' (14) after the first return was cancelled the second closed %s leaving %s to bill, want credited/0/no memo and nothing left;',
        v_txt, pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (14) setup failed: %s;', SQLERRM);
  END;

  -- 15 (Sol r1 H6): units on a draft line that names no order line wait too, as Bill the rest counts them billed.
  BEGIN
    v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '15-' || v_suffix);
    v_inv := pg_temp.x9_deliver(v_admin, v_order, v_customer, 6, '15a-' || v_suffix);
    PERFORM pg_temp.x9_post(v_inv, '15a-' || v_suffix);
    v_inv_b := pg_temp.x9_deliver(v_admin, v_order, v_customer, 4, '15b-' || v_suffix);
    UPDATE invoice_items SET order_item_id = NULL  -- fixture only: a legacy product-only draft line
     WHERE invoice_id = v_inv_b AND product_id IS NOT NULL AND charge_type IS NULL;
    BEGIN
      v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 10, '15-' || v_suffix);
      v_fails := v_fails || format(' (15) a return of 10 with 4 on a product-only draft was accepted at %s cents;', pg_temp.x9_priced(v_ret));
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_UNITS_ON_DRAFT%' THEN
        v_fails := v_fails || format(' (15) the refusal is %s, want RETURN_UNITS_ON_DRAFT;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (15) setup failed: %s;', SQLERRM);
  END;

  -- 16-19 (Sol r2; Taha 30 Nov: no bill anywhere may include units a live or settled return holds, one rule in the
  --    order cap): a held unit put on any bill is refused there, whatever the path.
  DECLARE
    v_draft uuid;
    v_settle boolean;
  BEGIN
    FOREACH v_settle IN ARRAY ARRAY[false, true] LOOP
      -- 16 (#2): an approved return holds the 4; 17 (#4): the return closed credited at $0 still holds them
      v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '16' || v_settle::int || '-' || v_suffix);
      v_order := pg_temp.x9_order_of(v_inv);
      v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '16' || v_settle::int || '-' || v_suffix);
      IF v_settle THEN
        PERFORM pg_temp.x9_receive(v_admin, v_ret, '17-' || v_suffix);
        PERFORM pg_temp.x9_credit(v_admin, v_ret, '17-' || v_suffix);
      END IF;
      BEGIN
        -- the invoice editor's own write: a new draft line billing the 4 again (as save_invoice and Bill the rest insert)
        INSERT INTO invoices (invoice_number, invoice_type, order_id, customer_id, delivery_id, status, invoice_date,
            total_amount_cents, total_cost_cents, created_by)
          VALUES (next_invoice_number('chemical_sale'), 'chemical_sale', v_order, v_customer, pg_temp.x9_delivery_of(v_inv),
            'draft', CURRENT_DATE, 0, 0, v_admin) RETURNING id INTO v_draft;
        INSERT INTO invoice_items (invoice_id, order_item_id, product_id, description, quantity, unit_price_cents,
            extended_cents, cost_cents, unit_size)
          SELECT v_draft, oi.id, oi.product_id, '[SMOKE] X9 held units', 4, 4680, 18720, round(oi.cost_per_unit * 100), 'gal'
            FROM order_items oi WHERE oi.order_id = v_order;
        SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
        v_fails := v_fails || format(' (%s) a draft billed the 4 units a %s return holds;', CASE WHEN v_settle THEN '17' ELSE '16' END,
          CASE WHEN v_settle THEN 'settled $0' ELSE 'live' END);
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'ORDER_INVOICE_EXCEEDS_DELIVERED%' THEN
          v_fails := v_fails || format(' (%s) the draft of held units is refused with %s, want ORDER_INVOICE_EXCEEDS_DELIVERED;',
            CASE WHEN v_settle THEN '17' ELSE '16' END, SQLERRM);
        END IF;
      END;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (16) setup failed: %s;', SQLERRM);
  END;

  -- 18 (#6): a draft line of the product in another unit holds a return as the view and the cap count it billed; a
  --    posted line naming no order line refuses one rather than close its units at $0.
  DECLARE
    v_posted boolean;
  BEGIN
    FOREACH v_posted IN ARRAY ARRAY[false, true] LOOP
      v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '18' || v_posted::int || '-' || v_suffix);
      v_inv := pg_temp.x9_deliver(v_admin, v_order, v_customer, 6, '18a' || v_posted::int || '-' || v_suffix);
      PERFORM pg_temp.x9_post(v_inv, '18a' || v_posted::int || '-' || v_suffix);
      v_inv_b := pg_temp.x9_deliver(v_admin, v_order, v_customer, 4, '18b' || v_posted::int || '-' || v_suffix);
      UPDATE invoice_items SET order_item_id = NULL,  -- fixture only: a legacy product-only line
             unit_size = CASE WHEN v_posted THEN unit_size ELSE 'ea' END  -- (the draft one in another unit)
       WHERE invoice_id = v_inv_b AND product_id IS NOT NULL AND charge_type IS NULL;
      IF v_posted THEN PERFORM pg_temp.x9_post(v_inv_b, '18b' || v_posted::int || '-' || v_suffix); END IF;
      BEGIN
        v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 10, '18' || v_posted::int || '-' || v_suffix);
        v_fails := v_fails || format(' (18) a return of 10 with 4 on a %s line was accepted at %s cents;',
          CASE WHEN v_posted THEN 'posted product-only' ELSE 'draft other-unit' END, pg_temp.x9_priced(v_ret));
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE (CASE WHEN v_posted THEN 'RETURN_UNITS_ON_UNLINKED_LINE%' ELSE 'RETURN_UNITS_ON_DRAFT%' END) THEN
          v_fails := v_fails || format(' (18) the return of 10 with 4 on a %s line is refused with %s;',
            CASE WHEN v_posted THEN 'posted product-only' ELSE 'draft other-unit' END, SQLERRM);
        END IF;
      END;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (18) setup failed: %s;', SQLERRM);
  END;

  -- 19 (#3): the return holding the unbilled units is cancelled before the other is received: the other takes them at
  --    once, so Bill the rest has nothing to offer meanwhile.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '19-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '19a-' || v_suffix);
    v_ret2 := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '19b-' || v_suffix);
    PERFORM cancel_return(v_ret, 'Rolled-back smoke: X9 cancel', v_admin, 'smk-x9-cancel-19' || v_suffix);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    IF pg_temp.x9_priced(v_ret2) IS DISTINCT FROM 0 OR pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)) IS DISTINCT FROM '0.00/0' THEN
      v_fails := v_fails || format(' (19) right after the first return was cancelled the second is priced %s and %s is left to bill, want 0 and 0.00/0;',
        pg_temp.x9_priced(v_ret2), pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (19) setup failed: %s;', SQLERRM);
  END;

  -- 20 (#10): the screen read 4 for $187.20; a return of all 4 is approved before the click: UNBILLED_SCOPE_CHANGED.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '20-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '20-' || v_suffix);
    BEGIN
      PERFORM create_invoice_for_unbilled_delivery(pg_temp.x9_delivery_of(v_inv), v_admin, 'smk-x9-rest-20' || v_suffix,
        'rest_delivery', 18720, 4);
      v_fails := v_fails || ' (20) the stale click drafted the 4 a return holds;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'UNBILLED_SCOPE_CHANGED%' THEN
        v_fails := v_fails || format(' (20) the stale click is refused with %s, want UNBILLED_SCOPE_CHANGED;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (20) setup failed: %s;', SQLERRM);
  END;

  -- 21 (#11): a deleted completed delivery is never invoiced.
  BEGIN
    v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '21-' || v_suffix);
    v_inv := pg_temp.x9_deliver(v_admin, v_order, v_customer, 10, '21-' || v_suffix);
    v_line := pg_temp.x9_delivery_of(v_inv);
    UPDATE invoices SET status = 'cancelled' WHERE id = v_inv;  -- fixture only: its draft voided
    -- fixture only: a completed delivery soft-deleted (no RPC leaves one; its guard is bypassed for this one write)
    ALTER TABLE deliveries DISABLE TRIGGER zz_delivery_void_needs_invoice_void;
    UPDATE deliveries SET deleted_at = now() WHERE id = v_line;
    ALTER TABLE deliveries ENABLE TRIGGER zz_delivery_void_needs_invoice_void;
    BEGIN
      PERFORM create_invoice_for_unbilled_delivery(v_line, v_admin, 'smk-x9-new-21' || v_suffix);
      v_fails := v_fails || ' (21) Create Invoice drafted a deleted delivery;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'DELIVERY_DELETED%' THEN
        v_fails := v_fails || format(' (21) a deleted delivery is refused with %s, want DELIVERY_DELETED;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (21) setup failed: %s;', SQLERRM);
  END;

  -- 22 (Sol r3 #3): a hold is pinned to the delivery it came off: D1 (5, its draft voided) and newer D2 (5, billed 1);
  --    the 4 returned come off D2, and a draft of 4 more on D2 is refused though the order as a whole has room.
  DECLARE
    v_draft uuid;
  BEGIN
    v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '22-' || v_suffix);
    v_inv := pg_temp.x9_deliver(v_admin, v_order, v_customer, 5, '22a-' || v_suffix);
    UPDATE invoices SET status = 'cancelled' WHERE id = v_inv;  -- fixture only: D1's draft voided
    UPDATE deliveries SET completed_at = completed_at - interval '1 hour' WHERE id = pg_temp.x9_delivery_of(v_inv);  -- fixture only
    v_inv_b := pg_temp.x9_deliver(v_admin, v_order, v_customer, 5, '22b-' || v_suffix);
    PERFORM pg_temp.x9_short_bill(v_inv_b, 1, '22b-' || v_suffix);
    PERFORM pg_temp.x9_post(v_inv_b, '22b-' || v_suffix);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '22-' || v_suffix);
    BEGIN
      INSERT INTO invoices (invoice_number, invoice_type, order_id, customer_id, delivery_id, status, invoice_date,
          total_amount_cents, total_cost_cents, created_by)
        VALUES (next_invoice_number('chemical_sale'), 'chemical_sale', v_order, v_customer, pg_temp.x9_delivery_of(v_inv_b),
          'draft', CURRENT_DATE, 0, 0, v_admin) RETURNING id INTO v_draft;
      INSERT INTO invoice_items (invoice_id, order_item_id, product_id, description, quantity, unit_price_cents,
          extended_cents, cost_cents, unit_size)
        SELECT v_draft, oi.id, oi.product_id, '[SMOKE] X9 D2 again', 4, 4680, 18720, round(oi.cost_per_unit * 100), 'gal'
          FROM order_items oi WHERE oi.order_id = v_order;
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      v_fails := v_fails || format(' (22) a draft of 4 more on D2 was accepted, moving the hold to D1 (D1 now leaves %s to bill);',
        pg_temp.x9_rest(pg_temp.x9_delivery_of(v_inv)));
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'ORDER_INVOICE_EXCEEDS_DELIVERED%' THEN
        v_fails := v_fails || format(' (22) the draft on D2 is refused with %s, want ORDER_INVOICE_EXCEEDS_DELIVERED;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (22) setup failed: %s;', SQLERRM);
  END;

  -- 23 (Sol r3 #2; refused): a staff pick while units on no invoice are free for the line.
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '23-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    BEGIN
      v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 2, '23-' || v_suffix,
        jsonb_build_object('source_invoice_item_id', pg_temp.x9_line(v_inv)));
      v_fails := v_fails || format(' (23) a return picked from the posted line while 4 units are unbilled was accepted at %s cents;', pg_temp.x9_priced(v_ret));
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_CREDIT_BY_HAND%' THEN
        v_fails := v_fails || format(' (23) the picked return is refused with %s, want RETURN_CREDIT_BY_HAND;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (23) setup failed: %s;', SQLERRM);
  END;

  -- 24 (Sol r3 #4; refused): an invoice line naming no order line, for a product the sale has on two order lines.
  DECLARE
    v_line_a uuid;
  BEGIN
    v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 5, '24-' || v_suffix);
    SELECT id INTO v_line_a FROM order_items WHERE order_id = v_order;
    PERFORM set_config('app.crx_below_cost_operation', 'create_direct_order', true);
    INSERT INTO order_items (order_id, product_id, product_name, unit_size, price_per_unit, cost_per_unit,
        total_units_needed, total_price, quantity_delivered, quantity_remaining)
      VALUES (v_order, v_product.id, '[SMOKE] X9 line B', 'gal', 46.80, v_product.current_cost, 5, 234.00, 0, 5);  -- fixture only
    PERFORM set_config('app.crx_below_cost_operation', '', true);
    v_inv := pg_temp.x9_deliver(v_admin, v_order, v_customer, 5, '24-' || v_suffix);
    UPDATE invoice_items SET order_item_id = NULL  -- fixture only: line B's invoice line names no order line
     WHERE invoice_id = v_inv AND order_item_id <> v_line_a AND product_id IS NOT NULL AND charge_type IS NULL;
    PERFORM pg_temp.x9_post(v_inv, '24-' || v_suffix);
    BEGIN
      v_ret := (create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
        jsonb_build_array(jsonb_build_object('order_item_id', v_line_a, 'quantity', 2, 'condition', 'unopened')),
        'smk-x9-ret-24' || v_suffix) ->> 'return_id')::uuid;
      v_fails := v_fails || format(' (24) a return beside a line naming no order line was accepted at %s cents;', pg_temp.x9_priced(v_ret));
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_CREDIT_BY_HAND%' THEN
        v_fails := v_fails || format(' (24) the return is refused with %s, want RETURN_CREDIT_BY_HAND;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (24) setup failed: %s;', SQLERRM);
  END;

  -- 25 (Sol r3 #5; refused): an older credit of 4 names no invoice line and has no return of this line behind it; a
  --    return of 7 of the 10 billed is 1 short of creditable lines, and is refused rather than closed at $0.
  BEGIN
    v_order := pg_temp.x9_order(v_admin, v_product.id, v_product.current_cost, v_customer, 46.80, 10, '25-' || v_suffix);
    v_inv := pg_temp.x9_deliver(v_admin, v_order, v_customer, 10, '25-' || v_suffix);
    v_ret := pg_temp.x9_legacy_return(v_admin, v_customer, v_order, 4, 4680);
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '25a-' || v_suffix);
    PERFORM pg_temp.x9_credit(v_admin, v_ret, '25a-' || v_suffix);
    PERFORM pg_temp.x9_post(v_inv, '25-' || v_suffix);
    UPDATE return_items SET order_item_id = NULL WHERE return_id = v_ret;  -- fixture only: a credit with no return row of the line
    BEGIN
      v_ret2 := pg_temp.x9_return(v_admin, v_customer, v_order, 7, '25b-' || v_suffix);
      v_fails := v_fails || format(' (25) a return 1 short of creditable lines was accepted at %s cents;', pg_temp.x9_priced(v_ret2));
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_CREDIT_BY_HAND%' THEN
        v_fails := v_fails || format(' (25) the short return is refused with %s, want RETURN_CREDIT_BY_HAND;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (25) setup failed: %s;', SQLERRM);
  END;

  -- 26 (Sol r3 #7): a sales rep reads the Bill the rest view under its own row policies and sees what the office sees:
  --    4 left before the return, nothing once the 4 are back.
  DECLARE
    v_before text;
    v_after text;
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '26-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    UPDATE orders SET salesman_id = v_rep WHERE id = v_order;  -- fixture only: the rep's own sale
    UPDATE invoices SET salesman_id = v_rep WHERE order_id = v_order;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT coalesce(sum(unbilled_qty), 0)::numeric(12,2)::text INTO v_before FROM delivery_billing_remainders WHERE order_id = v_order;
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 4, '26-' || v_suffix);
    PERFORM pg_temp.x9_receive(v_admin, v_ret, '26-' || v_suffix);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT coalesce(sum(unbilled_qty), 0)::numeric(12,2)::text INTO v_after FROM delivery_billing_remainders WHERE order_id = v_order;
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    IF (v_before, v_after) IS DISTINCT FROM ('4.00', '0.00') THEN
      v_fails := v_fails || format(' (26) as a sales rep the view reads %s before the return and %s after, want 4.00 and 0.00;', v_before, v_after);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    BEGIN EXECUTE 'RESET ROLE'; EXCEPTION WHEN OTHERS THEN NULL; END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (26) the rep''s read failed: %s;', SQLERRM);
  END;

  -- 27 (M8): Office bills the rest too, and the units a return holds are still subtracted: 10/6 posted, 3 returned;
  --    Office reads 1 left for $46.80 under its own row policies, and its Bill the rest drafts exactly that.
  DECLARE
    v_office uuid;
    v_read text;
  BEGIN
    SELECT id INTO v_office FROM profiles WHERE role = 'office' AND is_active = true ORDER BY created_at LIMIT 1;
    IF v_office IS NULL THEN RAISE EXCEPTION 'no active office user'; END IF;
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '27-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    v_ret := pg_temp.x9_return(v_admin, v_customer, v_order, 3, '27-' || v_suffix);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_office, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_office::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT coalesce(sum(unbilled_qty), 0)::numeric(12,2) || '/' || coalesce(sum(unbilled_cents), 0) INTO v_read
      FROM delivery_billing_remainders WHERE delivery_id = pg_temp.x9_delivery_of(v_inv);
    -- (Sol on the M8 rebuild, HIGH #2) Office reads the totals through the view, never which return holds what
    BEGIN
      PERFORM count(*) FROM return_item_holds;
      v_read := v_read || ' (and read the hold rows)';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'permission denied%' THEN v_read := v_read || ' (hold rows: ' || SQLERRM || ')'; END IF;
    END;
    EXECUTE 'RESET ROLE';
    BEGIN
      v_r := create_invoice_for_unbilled_delivery(pg_temp.x9_delivery_of(v_inv), v_office, 'smk-x9-rest-27' || v_suffix,
        'rest_delivery', 4680, 1);
      SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
      v_txt := 'drafted ' || (v_r->>'total_cents');
    EXCEPTION WHEN OTHERS THEN
      v_txt := 'refused: ' || split_part(SQLERRM, ':', 1);
    END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    IF (v_read, v_txt) IS DISTINCT FROM ('1.00/4680', 'drafted 4680') THEN
      v_fails := v_fails || format(' (27) Office reads %s and its Bill the rest of 1 for 4680 is %s, want 1.00/4680 and drafted 4680;', v_read, v_txt);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    BEGIN EXECUTE 'RESET ROLE'; EXCEPTION WHEN OTHERS THEN NULL; END;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_fails := v_fails || format(' (27) setup failed: %s;', SQLERRM);
  END;

  -- 28 (Sol on the M8 rebuild, HIGH #3): a soft-deleted return that is restored holds its units again; restored after
  --    the sale billed them meanwhile, it is refused.
  DECLARE
    v_delivery uuid;
    v_seen text := '';
  BEGIN
    v_inv := pg_temp.x9_short_sale(v_admin, v_product.id, v_product.current_cost, v_customer, 6, '28-' || v_suffix);
    v_order := pg_temp.x9_order_of(v_inv);
    v_delivery := pg_temp.x9_delivery_of(v_inv);
    v_ret := (create_return(jsonb_build_object('customer_id', v_customer, 'order_id', v_order, 'reason', 'damaged'),
      (SELECT jsonb_agg(jsonb_build_object('order_item_id', oi.id, 'quantity', 4, 'condition', 'unopened'))
         FROM order_items oi WHERE oi.order_id = v_order), 'smk-x9-ret-28' || v_suffix) ->> 'return_id')::uuid;
    UPDATE returns SET deleted_at = now() WHERE id = v_ret;  -- a requested return soft-deleted
    v_seen := pg_temp.x9_rest(v_delivery);
    UPDATE returns SET deleted_at = NULL WHERE id = v_ret;   -- and restored
    v_seen := v_seen || ' then ' || pg_temp.x9_rest(v_delivery);
    IF v_seen IS DISTINCT FROM '4.00/18720 then 0.00/0' THEN
      v_fails := v_fails || format(' (28) deleting then restoring a return of the 4 unbilled leaves %s to bill, want 4.00/18720 then 0.00/0;', v_seen);
    END IF;
    UPDATE returns SET deleted_at = now() WHERE id = v_ret;
    PERFORM create_invoice_for_unbilled_delivery(v_delivery, v_admin, 'smk-x9-rest-28' || v_suffix, 'rest_delivery', 18720, 4);
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    BEGIN
      UPDATE returns SET deleted_at = NULL WHERE id = v_ret;
      v_fails := v_fails || ' (28) a return was restored though its 4 units were billed while it was deleted;';
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'RETURN_RESTORE_UNITS_BILLED%' THEN
        v_fails := v_fails || format(' (28) the restore is refused with %s, want RETURN_RESTORE_UNITS_BILLED;', SQLERRM);
      END IF;
    END;
  EXCEPTION WHEN OTHERS THEN
    v_fails := v_fails || format(' (28) setup failed: %s;', SQLERRM);
  END;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: X9 bill the rest minus returns, cases 1-28';
END
$smoke$;
