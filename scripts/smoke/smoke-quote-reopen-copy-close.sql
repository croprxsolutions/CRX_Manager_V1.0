-- Reopening, copying and closing short a quote. Everything rolls back.
--   1. Only an admin reopens a finished quote, with a reason, and never while its order is live.
--   2. A copy is a new draft at the source's sell prices and today's cost; the source does not change.
--   3. A booking with a live spray job cannot be closed short or moved to another customer.
--   4. Closing short works once, on a sent quote only, and nothing more can be ordered from it.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_customer2 uuid; v_p uuid; v_quote uuid; v_short uuid; v_copy uuid; v_job uuid; v_order uuid;
  v_rv bigint; v_i integer; v_id uuid;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_err text; v_case record; v_line record; v_sections jsonb;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Reopen Copy ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Reopen Copy Other ' || v_tag) RETURNING id INTO v_customer2;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Reopen Copy ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke reopen copy setup')), v_admin, 'smk-qrc-p1-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-qrc-a1-' || v_tag);

  -- Two sent quotes, 30 units at $10: one to convert, reopen and copy, one to close short.
  v_sections := jsonb_build_array(jsonb_build_object('section_name', 'Booked', 'sort_order', 0, 'items', jsonb_build_array(jsonb_build_object(
    'product_id', v_p, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 30, 'unit_size', 'gal', 'acres', 0))));
  FOR v_i IN 1..2 LOOP
    v_res := save_quote(NULL, jsonb_build_object('quote_number', '[SMOKE] QRC' || v_i || '-' || v_tag, 'customer_id', v_customer,
      'status', 'draft', 'tier', 1, 'commission_split', '{"splits": []}'::jsonb), v_sections, v_admin, 'smk-qrc-save' || v_i || '-' || v_tag);
    v_id := (v_res->>'quote_id')::uuid;
    PERFORM create_quote_version(v_id, v_admin, 'presented', 'smk-qrc-send' || v_i || '-' || v_tag, (v_res->>'row_version')::bigint);
    IF v_i = 1 THEN v_quote := v_id; ELSE v_short := v_id; END IF;
  END LOOP;
  SELECT row_version INTO v_rv FROM quotes WHERE id = v_quote;
  v_order := (convert_quote_to_order(v_quote, v_admin, 'smk-qrc-conv-' || v_tag, v_rv)->>'order_id')::uuid;
  INSERT INTO jobs (job_number, customer_id, status, job_date, quote_id, created_by)
  VALUES ('[SMOKE] J-' || v_tag, v_customer, 'scheduled', CURRENT_DATE, v_short, v_admin) RETURNING id INTO v_job;
  SELECT row_version INTO v_rv FROM quotes WHERE id = v_short;

  -- 1 and 3: refusals.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('reopen with a live order',    v_admin, 'Cannot revert accepted quote%'),
      ('reopen as a sales rep',       v_rep, 'INSUFFICIENT_ROLE%'),
      ('reopen without a reason',     v_admin, 'Reason is required%'),
      ('reopen without a key',        v_admin, 'IDEMPOTENCY_KEY_REQUIRED%'),
      ('reopen an open quote',        v_admin, 'Cannot revert quote in status "sent"%'),
      ('close short with a job',      v_admin, 'BOOKING_HAS_ACTIVE_JOBS: quote % still has 1 scheduled/in-progress job(s)%'),
      ('close it by hand, too',       v_admin, 'BOOKING_HAS%JOB%'),
      ('close short, field worker',   v_worker, 'INSUFFICIENT_ROLE%'),
      ('close short a converted one', v_admin, 'BOOKING_CLOSED%only sent or revised bookings%'),
      ('change its customer',         v_admin, 'BOOKING_HAS_JOB%customer cannot change%'),
      ('copy as a field worker',      v_worker, 'INSUFFICIENT_ROLE%')
    ) AS c(label, actor, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      CASE v_case.label
        WHEN 'reopen with a live order' THEN
          PERFORM revert_quote_status(v_quote, 'mistake', v_admin, 'smk-qrc-x1-' || v_tag);
        WHEN 'reopen as a sales rep' THEN
          PERFORM revert_quote_status(v_quote, 'mistake', v_rep, 'smk-qrc-x2-' || v_tag);
        WHEN 'reopen without a reason' THEN
          PERFORM revert_quote_status(v_quote, '  ', v_admin, 'smk-qrc-x3-' || v_tag);
        WHEN 'reopen without a key' THEN
          PERFORM revert_quote_status(v_quote, 'mistake', v_admin);
        WHEN 'reopen an open quote' THEN
          PERFORM revert_quote_status(v_short, 'mistake', v_admin, 'smk-qrc-x4-' || v_tag);
        WHEN 'close short with a job' THEN
          PERFORM close_quote_as_short(v_short, v_admin, 'smk-qrc-x5-' || v_tag);
        WHEN 'close it by hand, too' THEN
          UPDATE quotes SET status = 'closed_short' WHERE id = v_short;
        WHEN 'close short, field worker' THEN
          PERFORM close_quote_as_short(v_short, v_worker, 'smk-qrc-x6-' || v_tag);
        WHEN 'close short a converted one' THEN
          PERFORM close_quote_as_short(v_quote, v_admin, 'smk-qrc-x7-' || v_tag);
        WHEN 'change its customer' THEN
          PERFORM save_quote(v_short, jsonb_build_object('quote_number', '[SMOKE] QRC2-' || v_tag,
         'customer_id', v_customer2, 'status', 'revised', 'tier', 1, 'row_version_expected', v_rv, 'commission_split', '{"splits": []}'::jsonb), v_sections, v_admin, 'smk-qrc-x8-' || v_tag);
        WHEN 'copy as a field worker' THEN
          PERFORM duplicate_quote(v_quote, v_worker, 'smk-qrc-x9-' || v_tag);
      END CASE;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (%) expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 1: after the order is cancelled the quote reopens, with its whole quantity open again.
  PERFORM cancel_order(v_order, v_admin, 'smk-qrc-cancel-' || v_tag);
  PERFORM revert_quote_status(v_quote, 'mistake', v_admin, 'smk-qrc-reopen-' || v_tag);
  IF (SELECT status FROM quotes WHERE id = v_quote) IS DISTINCT FROM 'sent'
     OR EXISTS (SELECT 1 FROM quote_product_draws WHERE quote_id = v_quote AND quantity_drawn <> 0) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the reopened quote is not sent with its whole quantity open';
  END IF;

  -- 2: cost goes to $7; the copy sells at $10 and earns $3 a unit.
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '7.00', 'tier1_margin_percent', '50', 'tier2_margin_percent', '50', 'tier3_margin_percent', '50',
      'change_reason', 'Rollback smoke reopen copy cost move')), v_admin, 'smk-qrc-p2-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-qrc-a2-' || v_tag);
  v_res := duplicate_quote(v_quote, v_admin, 'smk-qrc-copy-' || v_tag);
  v_copy := (v_res->>'quote_id')::uuid;
  SELECT q.status, q.customer_id, qi.total_units_needed, qi.price_per_unit, qi.current_cost, qi.cost_at_quote_cents,
         qi.total_price, qi.profit, qi.net_margin, q.total_price AS quote_total, q.total_cost AS quote_cost, q.total_profit AS quote_profit, q.total_margin_pct
    INTO STRICT v_line FROM quotes q JOIN quote_items qi ON qi.quote_id = q.id WHERE q.id = v_copy;
  IF (v_line.status, v_line.customer_id, v_line.total_units_needed, v_line.price_per_unit, v_line.current_cost, v_line.cost_at_quote_cents,
      v_line.total_price, v_line.profit, v_line.net_margin, v_line.quote_total, v_line.quote_cost, v_line.quote_profit, v_line.total_margin_pct)
     IS DISTINCT FROM ('draft'::text, v_customer, 30::numeric, 10::numeric, 7::numeric, 700::bigint,
      300::numeric, 90::numeric, 30::numeric, 300::numeric, 210::numeric, 90::numeric, 30::numeric) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: expected a draft copy, 30 units at $10 with today''s $7 cost ($300, $90 profit); got %', v_line;
  END IF;
  IF (SELECT cost_at_quote_cents FROM quote_items WHERE quote_id = v_quote) IS DISTINCT FROM 600::bigint
     OR EXISTS (SELECT 1 FROM quote_versions WHERE quote_id = v_copy) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: copying changed the source, or the copy already counts as sent';
  END IF;
  IF (duplicate_quote(v_quote, v_admin, 'smk-qrc-copy-' || v_tag)->>'quote_id')::uuid IS DISTINCT FROM v_copy THEN
    RAISE EXCEPTION 'SMOKE_FAIL: retrying the same copy made another quote';
  END IF;

  -- 4: with the job cancelled the booking closes short, once, and is finished.
  UPDATE jobs SET status = 'cancelled' WHERE id = v_job;
  PERFORM close_quote_as_short(v_short, v_admin, 'smk-qrc-close-' || v_tag);
  SELECT row_version INTO v_rv FROM quotes WHERE id = v_short;
  v_err := NULL;
  BEGIN
    PERFORM draw_down_quote(v_short, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 1)), v_admin,
      'smk-qrc-late-' || v_tag, p_expected_row_version => v_rv);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF (SELECT status FROM quotes WHERE id = v_short) IS DISTINCT FROM 'closed_short' OR v_err IS NULL OR v_err NOT LIKE 'BOOKING_CLOSED%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a booking closed short was still open to orders: %', COALESCE(v_err, 'an order was created');
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
