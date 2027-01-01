-- Part of prove-commission-follows-credited-returns-real-schema.mjs (step 6n), which runs it as the superuser of its own
-- disposable container after SET crt.seed and crt.trials. Never a live chain: it always ends in an exception.
-- Random sales: billing at random prices and days, credits, voids, days passing into later months, month closes. After every
-- step the settle runs and the ledger is compared with a second calculation written here from the contract, not from the
-- migration. The prover swaps the ledger function's clock for crt.now first, so the calendar here really moves. Rolled back.
-- Triggers are off, so each step writes exactly what it says and the settle is called by hand.
SET session_replication_role = replica;
-- what the contract says the reports take back through a day, before rounding
CREATE FUNCTION pg_temp.want(p_order uuid, p_day date, p_booked numeric, p_total numeric) RETURNS numeric LANGUAGE sql AS $w$
  SELECT CASE WHEN x.bill >= p_booked AND x.units >= p_booked - 0.001 THEN p_total * x.took / p_booked
              WHEN x.bill > 0 THEN p_total * LEAST(x.bill, p_booked) / p_booked * LEAST(x.back / x.bill, 1) ELSE 0 END
    FROM (SELECT COALESCE(sum(l.extended_cents) FILTER (WHERE l.quantity > 0), 0) AS bill,
                 COALESCE(sum(l.quantity * round(oi.total_price * 100) / oi.total_units_needed) FILTER (WHERE l.quantity > 0), 0) AS units,
                 COALESCE(-sum(l.quantity * round(oi.total_price * 100) / oi.total_units_needed) FILTER (WHERE l.quantity < 0), 0) AS took,
                 COALESCE(-sum(l.quantity * s.extended_cents / s.quantity) FILTER (WHERE l.quantity < 0), 0) AS back
            FROM public.invoice_items l JOIN public.invoices i ON i.id = l.invoice_id AND i.status = 'posted' JOIN public.order_items oi ON oi.id = l.order_item_id
            LEFT JOIN public.invoice_items s ON s.id = l.return_credit_source_item_id LEFT JOIN public.invoices si ON si.id = s.invoice_id
           WHERE i.order_id = p_order AND i.invoice_date <= p_day AND (si.id IS NULL OR si.invoice_date <= p_day)) x $w$;
DO $fuzz$
DECLARE
  c_trials int := current_setting('crt.trials')::int;
  v_start date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_today date; v_m0 date;
  v_to orders; v_ti order_items; v_tc commissions; v_tv invoices; v_tl invoice_items;
  v_order uuid; v_n int; v_step int; v_kind int; v_total bigint; v_booked bigint; v_trial int;
  v_closed date; v_past text; v_day date; v_item record; v_line record; v_memo record;
  v_q numeric; v_p bigint; v_inv uuid; v_a numeric; v_b numeric; v_part numeric; v_left numeric; v_bill numeric; v_back numeric;
  v_want numeric; v_got numeric; v_rows int; v_cnt bigint; v_last_cnt bigint; v_take numeric; v_checks bigint := 0; v_steps bigint := 0; v_fulls bigint := 0; v_closes bigint := 0; v_msg text; v_sql text; v_quiet int; v_rolls bigint := 0; v_early bigint := 0;
BEGIN
  SELECT format('INSERT INTO invoices (%1$s) SELECT %1$s FROM jsonb_populate_record($1, $2)', string_agg(quote_ident(attname), ', ')) INTO v_sql
    FROM pg_attribute WHERE attrelid = 'public.invoices'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '';
  PERFORM setseed(current_setting('crt.seed')::float8);
  DELETE FROM accounting_periods;
  SELECT * INTO v_tc FROM commissions WHERE order_id IS NOT NULL AND invoice_id IS NULL AND status = 'pending' AND replaces_commission_id IS NULL AND discount_settled_at IS NULL LIMIT 1;
  SELECT * INTO v_to FROM orders WHERE id = v_tc.order_id;
  SELECT * INTO v_ti FROM order_items WHERE order_id = v_to.id LIMIT 1;
  SELECT i.* INTO v_tv FROM invoices i WHERE i.invoice_type = 'chemical_sale' AND i.status = 'posted' AND i.order_id IS NOT NULL LIMIT 1;
  SELECT l.* INTO v_tl FROM invoice_items l WHERE l.invoice_id = v_tv.id AND l.product_id IS NOT NULL AND l.charge_type IS NULL LIMIT 1;
  CREATE TEMP TABLE other_sales ON COMMIT DROP AS  -- what the report says of the proof's other sales, through each day tried
    SELECT d::date AS day, (SELECT earned_cents FROM _report_commission_cents_20270203('1900-01-01', d::date)) AS cents
      FROM generate_series(v_start - 31, v_start + 800, interval '1 day') d;
  CREATE UNIQUE INDEX ON other_sales (day);
  FOR v_trial IN 1 .. c_trials LOOP
    DELETE FROM accounting_periods;
    DELETE FROM commission_return_takebacks WHERE order_id = v_order; DELETE FROM commissions WHERE order_id = v_order;  -- the last trial's, so the report below holds one random sale
    v_today := v_start - floor(random() * 31)::int;
    v_m0 := date_trunc('month', v_today)::date;
    v_closed := (v_m0 - interval '2 months')::date;  -- months before this are closed
    v_order := gen_random_uuid(); v_last_cnt := NULL;
    v_quiet := CASE WHEN random() < 0.5 THEN 1 + floor(random() * 7)::int ELSE 0 END;  -- steps taken before the change was applied
    v_n := 1 + floor(random() * 3)::int;
    FOR i IN 1 .. v_n LOOP
      v_q := (1 + floor(random() * 40)) / (CASE WHEN random() < 0.3 THEN 4 ELSE 1 END);
      v_a := (100 + floor(random() * 1500)) / 100;
      INSERT INTO order_items SELECT (jsonb_populate_record(v_ti, jsonb_build_object('id', gen_random_uuid(), 'order_id', v_order,
        'total_units_needed', v_q, 'quantity_delivered', v_q, 'quantity_remaining', 0, 'price_per_unit', v_a, 'total_price', round(v_q * v_a, 2)))).*;
    END LOOP;
    SELECT round(sum(total_price) * 100) INTO v_booked FROM order_items WHERE order_id = v_order;
    v_total := floor(random() * v_booked * 0.5);
    INSERT INTO orders SELECT (jsonb_populate_record(v_to, jsonb_build_object('id', v_order, 'order_number', 'FUZZ-' || v_trial || '-' || v_order,
      'total_price', v_booked / 100.0, 'total_profit', v_total / 100.0))).*;
    v_n := 1 + floor(random() * 3)::int;  -- reps
    v_a := v_total;
    FOR i IN 1 .. v_n LOOP
      v_b := CASE v_n WHEN 1 THEN 100 WHEN 2 THEN (ARRAY[60, 40])[i] ELSE (ARRAY[70, 15, 15])[i] END;
      v_p := CASE WHEN i = v_n THEN v_a ELSE LEAST(round(v_total * v_b / 100), v_a) END; v_a := v_a - v_p;
      INSERT INTO commissions SELECT (jsonb_populate_record(v_tc, jsonb_build_object('id', gen_random_uuid(), 'order_id', v_order,
        'split_percentage', v_b, 'commission_amount', v_p / 100.0, 'returned_cents', 0, 'order_profit', v_total / 100.0, 'recipient', 'FUZZ ' || i))).*;
    END LOOP;
    FOR v_step IN 1 .. 16 LOOP
      v_kind := floor(random() * 13)::int;
      -- a day in any open month, now and then next month
      v_day := CASE WHEN random() < 0.1 THEN v_today + 1 + floor(random() * 40)::int
                    ELSE v_closed + floor(random() * (v_today - v_closed + 1))::int END;
      v_inv := gen_random_uuid();
      IF v_kind <= 4 THEN  -- bill some of a line
        SELECT oi.*, oi.total_units_needed - COALESCE((SELECT sum(l.quantity) FROM invoice_items l WHERE l.order_item_id = oi.id AND l.quantity > 0), 0) AS open
          INTO v_item FROM order_items oi WHERE oi.order_id = v_order
           AND oi.total_units_needed > COALESCE((SELECT sum(l.quantity) FROM invoice_items l WHERE l.order_item_id = oi.id AND l.quantity > 0), 0) ORDER BY random() LIMIT 1;
        CONTINUE WHEN NOT FOUND;
        v_q := CASE WHEN random() < 0.6 THEN v_item.open ELSE round((v_item.open * random())::numeric, 2) END;
        CONTINUE WHEN v_q <= 0;
        v_p := round(v_item.price_per_unit * 100 * (CASE WHEN random() < 0.5 THEN 1 ELSE 0.5 + random() * 1.5 END)::numeric);
        EXECUTE v_sql USING v_tv, jsonb_build_object('id', v_inv, 'order_id', v_order, 'invoice_number', 'FUZZ-' || v_inv,
          'invoice_date', v_day, 'delivery_id', NULL, 'invoice_type', 'chemical_sale', 'status', 'posted');
        INSERT INTO invoice_items SELECT (jsonb_populate_record(v_tl, jsonb_build_object('id', gen_random_uuid(), 'invoice_id', v_inv, 'order_item_id', v_item.id,
          'quantity', v_q, 'unit_price_cents', v_p, 'extended_cents', round(v_q * v_p)))).*;
      ELSIF v_kind <= 7 THEN  -- credit some of a billed line, on any day, now and then before the day it was billed (an invoice dated ahead)
        SELECT l.*, i.invoice_date AS billed_on, l.quantity + COALESCE((SELECT sum(c.quantity) FROM invoice_items c JOIN invoices ci ON ci.id = c.invoice_id AND ci.status = 'posted'
                 WHERE c.return_credit_source_item_id = l.id), 0) AS open
          INTO v_line FROM invoice_items l JOIN invoices i ON i.id = l.invoice_id
         WHERE i.order_id = v_order AND i.invoice_type = 'chemical_sale' AND l.quantity > 0
           AND l.quantity + COALESCE((SELECT sum(c.quantity) FROM invoice_items c JOIN invoices ci ON ci.id = c.invoice_id AND ci.status = 'posted'
                 WHERE c.return_credit_source_item_id = l.id), 0) > 0 ORDER BY random() LIMIT 1;
        CONTINUE WHEN NOT FOUND;
        v_q := CASE WHEN random() < 0.5 THEN v_line.open ELSE round((v_line.open * random())::numeric, 2) END;
        CONTINUE WHEN v_q <= 0;
        IF v_day < v_line.billed_on THEN v_early := v_early + 1; END IF;
        EXECUTE v_sql USING v_tv, jsonb_build_object('id', v_inv, 'order_id', v_order, 'invoice_number', 'FUZZ-' || v_inv,
          'invoice_date', v_day, 'delivery_id', NULL, 'invoice_type', 'credit_memo', 'total_amount_cents', -100000, 'paid_amount_cents', 0, 'status', 'posted');
        INSERT INTO invoice_items SELECT (jsonb_populate_record(v_tl, jsonb_build_object('id', gen_random_uuid(), 'invoice_id', v_inv, 'order_item_id', v_line.order_item_id,
          'quantity', -v_q, 'extended_cents', -12345, 'return_credit_cogs_cents', 0, 'cost_cents', 0, 'return_credit_source_item_id', v_line.id))).*;
      ELSIF v_kind = 8 THEN  -- void a credit of an open month
        SELECT i.id, i.invoice_date INTO v_memo FROM invoices i WHERE i.order_id = v_order AND i.invoice_type = 'credit_memo' AND i.status = 'posted' AND i.invoice_date >= v_closed ORDER BY random() LIMIT 1;
        CONTINUE WHEN NOT FOUND;
        v_day := v_memo.invoice_date;
        UPDATE invoices SET status = 'voided' WHERE id = v_memo.id;
      ELSIF v_kind <= 11 THEN  -- days pass, often into the next month
        v_today := v_today + 1 + floor(random() * 40)::int;
        IF date_trunc('month', v_today)::date > v_m0 THEN v_rolls := v_rolls + 1; END IF;
        v_m0 := date_trunc('month', v_today)::date; v_day := v_today;
      ELSE  -- close the oldest open month
        CONTINUE WHEN v_closed >= v_m0;
        INSERT INTO accounting_periods (period_start, period_end, status) VALUES (v_closed, (v_closed + interval '1 month - 1 day')::date, 'closed');
        v_closed := (v_closed + interval '1 month')::date; v_closes := v_closes + 1;
      END IF;
      v_steps := v_steps + 1;
      v_msg := format('seed %s trial %s step %s kind %s day %s order %s', current_setting('crt.seed'), v_trial, v_step, v_kind, v_day, v_order);
      CONTINUE WHEN v_step <= v_quiet;
      PERFORM set_config('crt.now', (v_today + time '12:00')::text || ' America/Chicago', true);
      SELECT string_agg(id || ':' || recognized_on || ':' || cents, ',' ORDER BY id) INTO v_past FROM commission_return_takebacks WHERE order_id = v_order AND recognized_on < v_today;
      PERFORM _settle_order_commission_20270306(v_order);
      SELECT count(*) INTO v_cnt FROM commission_return_takebacks WHERE order_id = v_order;
      PERFORM _settle_order_commission_20270306(v_order);
      IF (SELECT count(*) FROM commission_return_takebacks WHERE order_id = v_order) <> v_cnt THEN RAISE EXCEPTION 'FUZZ: settling twice wrote again: %', v_msg; END IF;
      -- no day before today is ever written, so no past month moves, closed or open
      IF (SELECT string_agg(id || ':' || recognized_on || ':' || cents, ',' ORDER BY id) FROM commission_return_takebacks WHERE order_id = v_order AND recognized_on < v_today) IS DISTINCT FROM v_past THEN
        RAISE EXCEPTION 'FUZZ: a day before today moved: %', v_msg; END IF;
      -- days passing, or a month closing, change nothing by themselves (a day that was ahead already has its own entry)
      IF v_kind > 8 AND v_cnt <> v_last_cnt THEN RAISE EXCEPTION 'FUZZ: the calendar alone wrote a take-back: %', v_msg; END IF;
      v_last_cnt := v_cnt;
      -- the rows: what is left is the whole less the booked share of the units that came back
      SELECT COALESCE(sum(l.quantity * round(oi.total_price * 100) / oi.total_units_needed) FILTER (WHERE l.quantity > 0), 0),
             COALESCE(-sum(l.quantity * round(oi.total_price * 100) / oi.total_units_needed) FILTER (WHERE l.quantity < 0), 0)
        INTO v_part, v_take FROM invoice_items l JOIN invoices i ON i.id = l.invoice_id AND i.status = 'posted' JOIN order_items oi ON oi.id = l.order_item_id WHERE i.order_id = v_order;
      SELECT sum(commission_amount) * 100, min(commission_amount) INTO v_got, v_a FROM commissions WHERE order_id = v_order;
      IF v_a < 0 OR abs(v_got - (v_total - v_total * v_take / v_booked)) > 0.5001 THEN
        RAISE EXCEPTION 'FUZZ: rows hold % of %, want % back of %: %', v_got, v_total, v_take, v_booked, v_msg; END IF;
      -- the reports, through today and each day ahead
      FOR v_day IN SELECT d::date FROM generate_series(v_today, v_today + 45, interval '5 days') d LOOP
        v_want := pg_temp.want(v_order, v_day, v_booked, v_total);
        SELECT COALESCE(sum(cents), 0) INTO v_got FROM commission_return_takebacks WHERE order_id = v_order AND recognized_on <= v_day;
        v_checks := v_checks + 1;
        -- and the report itself: this sale's billed share less what came back, each rep's row rounded once
        SELECT COALESCE(sum(l.extended_cents), 0) INTO v_bill FROM invoice_items l JOIN invoices i ON i.id = l.invoice_id AND i.status = 'posted'
         WHERE i.order_id = v_order AND i.invoice_type = 'chemical_sale' AND i.invoice_date <= v_day;
        SELECT r.earned_cents - (SELECT cents FROM other_sales WHERE day = v_day) INTO STRICT v_got FROM _report_commission_cents_20270203('1900-01-01', v_day) r;
        IF v_got IS NULL THEN RAISE EXCEPTION 'FUZZ: no baseline for %', v_day; END IF;
        IF abs(v_got - (v_total * LEAST(v_bill, v_booked) / v_booked - v_want)) > 0.5001 * v_n THEN
          RAISE EXCEPTION 'FUZZ: through % the report says %, want %: %', v_day, v_got, round(v_total * LEAST(v_bill, v_booked) / v_booked - v_want, 3), v_msg; END IF;
        SELECT COALESCE(sum(cents), 0) INTO v_got FROM commission_return_takebacks WHERE order_id = v_order AND recognized_on <= v_day;
        IF abs(v_got - v_want) > 0.5 + v_n * 1.0 THEN
          RAISE EXCEPTION 'FUZZ: through % the reports take back %, want %: %', v_day, v_got, round(v_want, 3), v_msg; END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  IF v_rolls < c_trials OR v_closes < c_trials / 4 THEN RAISE EXCEPTION 'FUZZ: only % month changes and % closes were tried', v_rolls, v_closes; END IF;
  IF v_early < 5 THEN RAISE EXCEPTION 'FUZZ: only % credits were dated before their invoice', v_early; END IF;
  RAISE EXCEPTION 'FUZZ_PASS: % sales, % steps, % report days, % month changes, % month closes', c_trials, v_steps, v_checks, v_rolls, v_closes;
END
$fuzz$;
