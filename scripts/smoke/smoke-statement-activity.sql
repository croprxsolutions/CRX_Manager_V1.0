-- Rolled-back proof for 20270502110000_statement_activity_rows (T2.1): each statement invoice row carries
-- `activity`, the payments, prepayment, credits, write-offs and returned checks that brought it from its total to its
-- balance, oldest first, and total_amount_cents + sum(activity.amount_cents) = balance_cents on every row.
--
-- Synthetic customer "ZZ Test Farms (fake)", built through the app's own RPCs (record payment, apply credit memo,
-- apply prepay, write-off, returned check, opening balance, void). Every traced row is listed; what a lever's rows do
-- not explain (a hand-edited paid amount, as a Chem Man import has) is one undated summary row, so the sum holds.
-- The terminal exception rolls back every fixture. Container proof: prove-statement-activity-real-schema.mjs.

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_customer uuid;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_early date;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_f uuid; v_g uuid; v_h uuid; v_l uuid; v_m uuid; v_n uuid;
  v_void uuid; v_ob uuid; v_cm uuid;
  v_credit uuid;
  v_set_d uuid;
  v_set_m uuid;
  v_past_customer uuid; v_p1 uuid; v_pcm uuid;
  v_r_customer uuid; v_r uuid; v_set_r uuid;
  v_q_customer uuid; v_q uuid;
  v_field uuid; v_prod uuid; v_pricing jsonb; v_group uuid; v_job jsonb;
  v_set_q uuid;
  v_j1a uuid; v_j1b uuid; v_j2a uuid; v_j2b uuid; v_j2c uuid; v_j3a uuid; v_j3b uuid;
  v_e_customer uuid; v_e uuid;
  r jsonb;
  v_stmt jsonb;
  v_txn jsonb;
  v_got text;
  v_bad text;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM public.profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: need an active admin and an active sales rep'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  -- A second payment on F is dated earlier than the first one recorded (same month, so never a closed one).
  v_early := GREATEST(v_today - 3, date_trunc('month', v_today)::date);

  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) ' || v_suffix, 'ZZ-FAKE-' || v_suffix, true)
  RETURNING id INTO v_customer;

  -- A $3,691.36, B $9,876.93, C $1,949.75, D $500.00, F $1,000.00, G $400.00, H $300.00, L $200.00, M $100.00,
  -- N $150.00, a voided one, a credit memo.
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-A-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 20, v_today + 10, 369136, v_admin),
         ('ZZ-B-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 15, v_today + 15, 987693, v_admin),
         ('ZZ-C-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 10, v_today + 20, 194975, v_admin),
         ('ZZ-D-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 9, v_today + 21, 50000, v_admin),
         ('ZZ-F-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 8, v_today + 22, 100000, v_admin),
         ('ZZ-G-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 7, v_today + 23, 40000, v_admin),
         ('ZZ-H-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 6, v_today + 24, 30000, v_admin),
         ('ZZ-L-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 6, v_today + 24, 20000, v_admin),
         ('ZZ-M-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 6, v_today + 24, 10000, v_admin),
         ('ZZ-N-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 6, v_today + 24, 15000, v_admin),
         ('ZZ-V-' || v_suffix, v_customer, 'chemical_sale', 'draft', v_today - 5, v_today + 25, 77700, v_admin),
         ('ZZ-CM-' || v_suffix, v_customer, 'credit_memo', 'draft', v_today - 4, NULL, -31218, v_admin);
  UPDATE public.invoices SET status = 'posted', posted_at = now() WHERE customer_id = v_customer;
  SELECT id INTO v_a FROM public.invoices WHERE invoice_number = 'ZZ-A-' || v_suffix;
  SELECT id INTO v_b FROM public.invoices WHERE invoice_number = 'ZZ-B-' || v_suffix;
  SELECT id INTO v_c FROM public.invoices WHERE invoice_number = 'ZZ-C-' || v_suffix;
  SELECT id INTO v_d FROM public.invoices WHERE invoice_number = 'ZZ-D-' || v_suffix;
  SELECT id INTO v_f FROM public.invoices WHERE invoice_number = 'ZZ-F-' || v_suffix;
  SELECT id INTO v_g FROM public.invoices WHERE invoice_number = 'ZZ-G-' || v_suffix;
  SELECT id INTO v_h FROM public.invoices WHERE invoice_number = 'ZZ-H-' || v_suffix;
  SELECT id INTO v_l FROM public.invoices WHERE invoice_number = 'ZZ-L-' || v_suffix;
  SELECT id INTO v_m FROM public.invoices WHERE invoice_number = 'ZZ-M-' || v_suffix;
  SELECT id INTO v_n FROM public.invoices WHERE invoice_number = 'ZZ-N-' || v_suffix;
  SELECT id INTO v_void FROM public.invoices WHERE invoice_number = 'ZZ-V-' || v_suffix;
  SELECT id INTO v_cm FROM public.invoices WHERE invoice_number = 'ZZ-CM-' || v_suffix;

  -- D: a $500.00 check, then the bank returns it (first, while the customer's records are plain).
  r := public.allocate_payment(p_customer_id => v_customer, p_total_cents => 50000, p_payment_method => 'check',
         p_reference_number => NULL, p_check_number => 'ZZ4410' || v_suffix, p_payment_date => v_today, p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_d, 'amount_cents', 50000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-act-d-' || v_suffix);
  SELECT a.id INTO v_set_d FROM public.allocation_sets a
   WHERE a.entity_type = 'payment' AND a.customer_id = v_customer AND a.check_number = 'ZZ4410' || v_suffix;
  PERFORM public.record_returned_check(v_set_d, v_today, 'Bounced (fake)', v_admin, 'zz-act-ret-' || v_suffix, NULL);

  -- M and L: a $300.00 check pays $100.00 on M; the $200.00 over becomes prepay, applied to L; then the check is returned,
  -- which puts back both the cash on M and the prepay on L.
  r := public.allocate_payment(p_customer_id => v_customer, p_total_cents => 30000, p_payment_method => 'check',
         p_reference_number => NULL, p_check_number => 'ZZ6600' || v_suffix, p_payment_date => v_today, p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_m, 'amount_cents', 10000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-act-m-' || v_suffix);
  SELECT a.id INTO v_set_m FROM public.allocation_sets a
   WHERE a.entity_type = 'payment' AND a.customer_id = v_customer AND a.check_number = 'ZZ6600' || v_suffix;
  SELECT pc.id INTO v_credit FROM public.prepay_credits pc WHERE pc.allocation_set_id = v_set_m AND pc.source_type = 'overpayment';
  PERFORM public.apply_prepay_to_invoice(v_credit, v_l, 20000, v_admin, 'zz-act-pl-' || v_suffix);
  PERFORM public.record_returned_check(v_set_m, v_today, 'Bounced (fake)', v_admin, 'zz-act-ret2-' || v_suffix, NULL);

  -- One check #2214 for $8,000.00 pays $3,000.00 on A and $5,000.00 on B (each lists only its own share); then the
  -- $312.18 credit memo on B.
  r := public.allocate_payment(p_customer_id => v_customer, p_total_cents => 800000, p_payment_method => 'check',
         p_reference_number => NULL, p_check_number => '2214', p_payment_date => v_today, p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_a, 'amount_cents', 300000),
                                            jsonb_build_object('invoice_id', v_b, 'amount_cents', 500000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-act-ab-' || v_suffix);
  PERFORM public.apply_credit_memo_to_invoice(v_cm, v_b, 31218, v_admin, 'zz-act-cm-' || v_suffix);

  -- F: a check today, an ACH dated earlier (recorded second), $200.00 of prepay, a $10.00 write-off.
  r := public.allocate_payment(p_customer_id => v_customer, p_total_cents => 10000, p_payment_method => 'check',
         p_reference_number => NULL, p_check_number => 'ZZ3001' || v_suffix, p_payment_date => v_today, p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_f, 'amount_cents', 10000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-act-f1-' || v_suffix);
  r := public.allocate_payment(p_customer_id => v_customer, p_total_cents => 20000, p_payment_method => 'ach',
         p_reference_number => 'ZZ-ACH-' || v_suffix, p_check_number => NULL, p_payment_date => v_early, p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_f, 'amount_cents', 20000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-act-f2-' || v_suffix);
  -- $700.00 of prepay on file; $200.00 goes to F, $500.00 stays available.
  r := public.record_opening_balance(v_customer, 'credit', 70000, v_today, NULL, 'ZZ fake prepay', 'zz-act-pc-' || v_suffix, false);
  v_credit := (r ->> 'prepay_credit_id')::uuid;
  PERFORM public.apply_prepay_to_invoice(v_credit, v_f, 20000, v_admin, 'zz-act-pa-' || v_suffix);
  PERFORM public.apply_write_off(v_f, 1000, 'ZZ fake small balance', v_admin, 'zz-act-wo-' || v_suffix);

  -- G: a $50.00 cash payment, and $123.45 more paid that no ledger row explains (a hand-edited / imported amount).
  r := public.allocate_payment(p_customer_id => v_customer, p_total_cents => 5000, p_payment_method => 'cash',
         p_reference_number => NULL, p_check_number => NULL, p_payment_date => v_today, p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_g, 'amount_cents', 5000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-act-g-' || v_suffix);
  UPDATE public.invoices SET paid_amount_cents = paid_amount_cents + 12345 WHERE id = v_g;

  -- H: a $25.00 early-pay discount row, inserted directly to prove the label: a discount earned through the real path
  -- (case E below) pays the invoice in full, so it never sits on an open invoice of a statement.
  INSERT INTO public.write_offs (invoice_id, customer_id, amount_cents, reason, approved_by, created_by, kind)
  VALUES (v_h, v_customer, 2500, 'Early-pay discount (fake)', v_admin, v_admin, 'early_pay_discount');
  UPDATE public.invoices SET write_off_cents = write_off_cents + 2500 WHERE id = v_h;

  -- N: a $15.00 write-off row its invoice never counted (write_off_cents stays 0): listed, then put back by a summary row.
  INSERT INTO public.write_offs (invoice_id, customer_id, amount_cents, reason, approved_by, created_by)
  VALUES (v_n, v_customer, 1500, 'Orphan write-off (fake)', v_admin, v_admin);

  -- The voided invoice, and a Chem Man opening balance of $250.00.
  PERFORM public.void_invoice(v_void, 'ZZ fake void', 'zz-act-void-' || v_suffix);
  r := public.record_opening_balance(v_customer, 'owed', 25000, v_today, NULL, 'ZZ fake', 'zz-act-ob-' || v_suffix, false);
  v_ob := (r ->> 'invoice_id')::uuid;

  -- PROVER_PAYLOAD_POINT

  v_stmt := public.get_detailed_statement_data(v_customer, v_today, 'detailed');

  -- Every row: the activity explains the balance to the cent, dated by the statement, oldest first, known kinds only.
  SELECT string_agg(t ->> 'invoice_number', ', ') INTO v_bad
    FROM jsonb_array_elements(v_stmt -> 'transactions') t
   WHERE jsonb_typeof(t -> 'activity') IS DISTINCT FROM 'array'
      OR (t ->> 'total_amount_cents')::bigint
         + COALESCE((SELECT sum((x ->> 'amount_cents')::bigint) FROM jsonb_array_elements(t -> 'activity') x), 0)
         IS DISTINCT FROM (t ->> 'balance_cents')::bigint
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(t -> 'activity') WITH ORDINALITY x(e, n)
                  WHERE jsonb_typeof(x.e -> 'is_summary') IS DISTINCT FROM 'boolean'
                     OR (x.e ->> 'is_summary')::boolean IS DISTINCT FROM (x.e ->> 'date' IS NULL)
                     OR (x.e ->> 'date')::date > v_today
                     OR x.e ->> 'kind' NOT IN ('payment', 'prepay', 'credit', 'write_off', 'discount', 'returned_check')
                     OR x.e ->> 'description' IS NULL
                     OR (x.n > 1 AND (x.e ->> 'date')::date < ((t -> 'activity' -> (x.n::int - 2)) ->> 'date')::date)
                     OR (x.n > 1 AND NOT (x.e ->> 'is_summary')::boolean
                         AND ((t -> 'activity' -> (x.n::int - 2)) ->> 'is_summary')::boolean));
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: activity does not explain the balance (or is misdated, unordered, unknown) on %', v_bad; END IF;

  -- No invoice of this customer is one of several invoices of a job: `job` is present and null on every row.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_stmt -> 'transactions') t
              WHERE NOT (t ? 'job') OR jsonb_typeof(t -> 'job') IS DISTINCT FROM 'null') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a one-payer invoice carries a job block';
  END IF;

  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-A-' || v_suffix;
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description') || ' ' || COALESCE(x ->> 'reference', '-'), '; ')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'payment -300000 Payment received: Check #2214 2214' OR (v_txn ->> 'balance_cents')::bigint <> 69136 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: A activity % balance %', v_got, v_txn ->> 'balance_cents';
  END IF;

  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-B-' || v_suffix;
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description'), '; ')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'payment -500000 Payment received: Check #2214'
                            || '; credit -31218 Credit memo ZZ-CM-' || v_suffix || ' applied'
     OR (v_txn ->> 'balance_cents')::bigint <> 456475 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: B activity % balance %', v_got, v_txn ->> 'balance_cents';
  END IF;

  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-C-' || v_suffix;
  IF v_txn -> 'activity' IS DISTINCT FROM '[]'::jsonb OR (v_txn ->> 'balance_cents')::bigint <> 194975 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: C activity % balance %', v_txn -> 'activity', v_txn ->> 'balance_cents';
  END IF;

  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-D-' || v_suffix;
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description'), '; ')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'payment -50000 Payment received: Check #ZZ4410' || v_suffix
                            || '; returned_check 50000 Returned check #ZZ4410' || v_suffix
     OR (v_txn ->> 'balance_cents')::bigint <> 50000 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: D activity % balance %', v_got, v_txn ->> 'balance_cents';
  END IF;

  -- F: date first (the earlier ACH before today's check), then payment, prepay, write-off on the same day.
  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-F-' || v_suffix;
  -- The rows, always (sorted here); their order only when the ACH's date really is earlier (not on the 1st).
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description'), '; ' ORDER BY x ->> 'description')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'payment -20000 Payment received: ACH; payment -10000 Payment received: Check #ZZ3001'
                            || v_suffix || '; prepay -20000 Prepayment applied; write_off -1000 Write-off' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: F activity %', v_got;
  END IF;
  SELECT string_agg(x ->> 'description', '; ') INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_early < v_today AND v_got IS DISTINCT FROM 'Payment received: ACH; Payment received: Check #ZZ3001'
                            || v_suffix || '; Prepayment applied; Write-off' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: F order %', v_got;
  END IF;
  IF (v_txn ->> 'balance_cents')::bigint <> 49000 THEN RAISE EXCEPTION 'SMOKE_FAIL: F balance %', v_txn ->> 'balance_cents'; END IF;

  -- G: the ledger explains $50.00 of $173.45 paid: the cash row, then one undated summary row for the rest.
  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-G-' || v_suffix;
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description') || ' ' || COALESCE(x ->> 'date', 'undated')
                    || ' ' || (x ->> 'is_summary') || ' ' || COALESCE(x ->> 'reference', '-'), '; ')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'payment -5000 Payment received: Cash ' || v_today || ' false -; payment -12345 Earlier payments (not itemised) undated true -'
     OR (v_txn ->> 'balance_cents')::bigint <> 22655 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: G activity % balance %', v_got, v_txn ->> 'balance_cents';
  END IF;

  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-H-' || v_suffix;
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description'), '; ')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'discount -2500 Early-pay discount' THEN RAISE EXCEPTION 'SMOKE_FAIL: H activity %', v_got; END IF;

  -- M: the cash share and its return. L: the prepay the returned check had funded, and its return.
  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-M-' || v_suffix;
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description'), '; ')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'payment -10000 Payment received: Check #ZZ6600' || v_suffix
                            || '; returned_check 10000 Returned check #ZZ6600' || v_suffix
     OR (v_txn ->> 'balance_cents')::bigint <> 10000 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: M activity % balance %', v_got, v_txn ->> 'balance_cents';
  END IF;
  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-L-' || v_suffix;
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description'), '; ')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'prepay -20000 Prepayment applied; returned_check 20000 Returned check #ZZ6600' || v_suffix
     OR (v_txn ->> 'balance_cents')::bigint <> 20000 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: L activity % balance %', v_got, v_txn ->> 'balance_cents';
  END IF;

  -- N: write_off_cents is 0 but a write-off row exists: exactly that row and the one summary row the arithmetic needs.
  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-N-' || v_suffix;
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description') || ' ' || (x ->> 'is_summary'), '; ')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'write_off -1500 Write-off false; write_off 1500 Balance adjustment true'
     OR (v_txn ->> 'balance_cents')::bigint <> 15000 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: N activity % balance %', v_got, v_txn ->> 'balance_cents';
  END IF;

  -- The voided invoice is absent; the opening balance is present (no activity); amount due nets credits and $500 prepay.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-V-' || v_suffix) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the voided invoice is on the statement';
  END IF;
  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t
   WHERE t ->> 'invoice_number' = (SELECT invoice_number FROM public.invoices WHERE id = v_ob);
  IF v_txn IS NULL OR v_txn ->> 'invoice_type' <> 'opening_balance' OR v_txn -> 'activity' IS DISTINCT FROM '[]'::jsonb
     OR (v_txn ->> 'balance_cents')::bigint <> 25000 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: opening balance row %', v_txn;
  END IF;
  IF (v_stmt ->> 'prepay_available_cents')::bigint <> 50000
     OR (v_stmt ->> 'outstanding_balance_cents')::bigint <> 69136 + 456475 + 194975 + 50000 + 49000 + 22655 + 27500 + 20000 + 10000 + 15000 + 25000
     OR (v_stmt ->> 'amount_due_cents')::bigint IS DISTINCT FROM
        (v_stmt ->> 'outstanding_balance_cents')::bigint - (v_stmt ->> 'open_credit_cents')::bigint - 50000 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: totals outstanding % open credit % prepay % amount due %', v_stmt ->> 'outstanding_balance_cents',
      v_stmt ->> 'open_credit_cents', v_stmt ->> 'prepay_available_cents', v_stmt ->> 'amount_due_cents';
  END IF;

  -- A past-dated statement (01/15/1900; old dates keep every month open): a $15.00 credit memo application made
  -- 01/01/1900 and reversed 02/01/1900 was active at the cutoff, so it is listed and the balance is $5.00.
  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) past ' || v_suffix, 'ZZ-FAKE-P-' || v_suffix, true)
  RETURNING id INTO v_past_customer;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by)
  VALUES ('ZZ-P1-' || v_suffix, v_past_customer, 'chemical_sale', 'draft', DATE '1899-12-01', 2000, v_admin)
  RETURNING id INTO v_p1;
  UPDATE public.invoices SET status = 'posted', posted_at = TIMESTAMPTZ '1899-12-01 18:00:00+00' WHERE id = v_p1;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, posted_at, total_amount_cents, created_by)
  VALUES ('ZZ-PCM-' || v_suffix, v_past_customer, 'credit_memo', 'posted', DATE '1899-12-01', TIMESTAMPTZ '1899-12-01 18:00:00+00', -2000, v_admin)
  RETURNING id INTO v_pcm;
  INSERT INTO public.credit_memo_applications (credit_memo_id, target_invoice_id, amount_cents, applied_by, applied_at,
                                               reversed_at, reversed_by, reversal_reason)
  VALUES (v_pcm, v_p1, 1500, v_admin, TIMESTAMPTZ '1900-01-01 18:00:00+00', TIMESTAMPTZ '1900-02-01 18:00:00+00', v_admin,
          'reversed after the cutoff (fake)');
  v_stmt := public.get_detailed_statement_data(v_past_customer, DATE '1900-01-15', 'summary');
  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-P1-' || v_suffix;
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description') || ' ' || (x ->> 'date')
                    || ' ' || (x ->> 'is_summary'), '; ')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'credit -1500 Credit memo ZZ-PCM-' || v_suffix || ' applied 1900-01-01 false'
     OR (v_txn ->> 'balance_cents')::bigint <> 500
     OR (v_txn ->> 'total_amount_cents')::bigint - 1500 <> (v_txn ->> 'balance_cents')::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: past-dated P1 activity % balance %', v_got, v_txn ->> 'balance_cents';
  END IF;

  -- R (its own customer): one $500.00 check pays $300.00 on R directly; its $200.00 over becomes prepay, applied to the
  -- SAME invoice R; then the check is returned. The return has a cash line and a prepay line on R, and the statement
  -- shows ONE returned-check row for both ($500.00), so the check is not listed twice; the invariant still holds.
  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) returned ' || v_suffix, 'ZZ-FAKE-R-' || v_suffix, true)
  RETURNING id INTO v_r_customer;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-R-' || v_suffix, v_r_customer, 'chemical_sale', 'draft', v_today - 5, v_today + 25, 50000, v_admin)
  RETURNING id INTO v_r;
  UPDATE public.invoices SET status = 'posted', posted_at = now() WHERE id = v_r;
  r := public.allocate_payment(p_customer_id => v_r_customer, p_total_cents => 50000, p_payment_method => 'check',
         p_reference_number => NULL, p_check_number => 'ZZ7700' || v_suffix, p_payment_date => v_today, p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_r, 'amount_cents', 30000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-act-r-' || v_suffix);
  SELECT a.id INTO v_set_r FROM public.allocation_sets a
   WHERE a.entity_type = 'payment' AND a.customer_id = v_r_customer AND a.check_number = 'ZZ7700' || v_suffix;
  SELECT pc.id INTO v_credit FROM public.prepay_credits pc WHERE pc.allocation_set_id = v_set_r AND pc.source_type = 'overpayment';
  PERFORM public.apply_prepay_to_invoice(v_credit, v_r, 20000, v_admin, 'zz-act-pr-' || v_suffix);
  PERFORM public.record_returned_check(v_set_r, v_today, 'Bounced (fake)', v_admin, 'zz-act-ret3-' || v_suffix, NULL);
  IF (SELECT count(DISTINCT line_kind) FROM public.money_reversal_lines WHERE invoice_id = v_r) <> 2 THEN
    RAISE EXCEPTION 'SMOKE_SETUP: R''s return should have a cash line and a prepay line';
  END IF;
  v_stmt := public.get_detailed_statement_data(v_r_customer, v_today, 'summary');
  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-R-' || v_suffix;
  SELECT string_agg(x ->> 'kind' || ' ' || (x ->> 'amount_cents') || ' ' || (x ->> 'description'), '; ')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM 'payment -30000 Payment received: Check #ZZ7700' || v_suffix
                            || '; prepay -20000 Prepayment applied; returned_check 50000 Returned check #ZZ7700' || v_suffix
     OR (v_txn ->> 'balance_cents')::bigint <> 50000
     OR (v_txn ->> 'total_amount_cents')::bigint
        + (SELECT sum((x ->> 'amount_cents')::bigint) FROM jsonb_array_elements(v_txn -> 'activity') x)
        <> (v_txn ->> 'balance_cents')::bigint THEN
    RAISE EXCEPTION 'SMOKE_FAIL: R activity % balance %', v_got, v_txn ->> 'balance_cents';
  END IF;

  -- Q (its own customer): a check saved as "#7788" prints one "#"; a check saved with only a reference "# ZZ9911" (as
  -- Invoice Detail saves it) prints "Check #ZZ9911", the same words; `reference` comes back trimmed without the "#". (A payment with no payment date cannot be built:
  -- allocation_sets_payment_has_date, validated since 20270224120000, refuses one; the fallback is defensive.)
  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) checks ' || v_suffix, 'ZZ-FAKE-Q-' || v_suffix, true)
  RETURNING id INTO v_q_customer;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-Q-' || v_suffix, v_q_customer, 'chemical_sale', 'draft', v_today - 5, v_today + 25, 50000, v_admin)
  RETURNING id INTO v_q;
  UPDATE public.invoices SET status = 'posted', posted_at = now() WHERE id = v_q;
  r := public.allocate_payment(p_customer_id => v_q_customer, p_total_cents => 10000, p_payment_method => 'check',
         p_reference_number => NULL, p_check_number => '#7788' || v_suffix, p_payment_date => v_today, p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_q, 'amount_cents', 10000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-act-q1-' || v_suffix);
  r := public.allocate_payment(p_customer_id => v_q_customer, p_total_cents => 5000, p_payment_method => 'check',
         p_reference_number => '# ZZ9911' || v_suffix, p_check_number => NULL, p_payment_date => v_today, p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_q, 'amount_cents', 5000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-act-q2-' || v_suffix);
  -- The "#7788" check comes back: the return keeps "#7788" as its reference and prints one "#" too.
  SELECT a.id INTO v_set_q FROM public.allocation_sets a
   WHERE a.entity_type = 'payment' AND a.customer_id = v_q_customer AND a.check_number = '#7788' || v_suffix;
  PERFORM public.record_returned_check(v_set_q, v_today, 'Bounced (fake)', v_admin, 'zz-act-ret-q-' || v_suffix, NULL);
  v_stmt := public.get_detailed_statement_data(v_q_customer, v_today, 'summary');
  SELECT t INTO v_txn FROM jsonb_array_elements(v_stmt -> 'transactions') t WHERE t ->> 'invoice_number' = 'ZZ-Q-' || v_suffix;
  SELECT string_agg(x ->> 'amount_cents' || ' ' || (x ->> 'description') || ' [' || COALESCE(x ->> 'reference', 'none')
                    || '] ' || COALESCE(x ->> 'date', 'undated') || ' ' || (x ->> 'is_summary'), '; ' ORDER BY x ->> 'description')
    INTO v_got FROM jsonb_array_elements(v_txn -> 'activity') x;
  IF v_got IS DISTINCT FROM '-10000 Payment received: Check #7788' || v_suffix || ' [7788' || v_suffix || '] ' || v_today || ' false; '
                            || '-5000 Payment received: Check #ZZ9911' || v_suffix || ' [ZZ9911' || v_suffix || '] ' || v_today || ' false; '
                            || '10000 Returned check #7788' || v_suffix || ' [7788' || v_suffix || '] ' || v_today || ' false'
     OR (v_txn ->> 'balance_cents')::bigint <> 45000 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: Q check labels % balance %', v_got, v_txn ->> 'balance_cents';
  END IF;

  -- J: field jobs billed by the real split save (one invoice and one 100% share per grower), posted as a group.
  --   J1: 60% / 40% of 40 acres. Each grower's row carries `job`: 40 acres, both growers' names, acres and acre share,
  --       but only the viewer's own amount; the other grower's amount is null and there is no job total (amount over
  --       acres would be their private rate).
  --   J2: thirds of 10 acres (33.34 / 33.33 / 33.33). Today's split save hands the leftover hundredth to one grower
  --       (3.34 / 3.33 / 3.33); an older save rounded each third on its own (3.33 each, 9.99 in all), and the fixture
  --       sets the draft's shares to that. The job still reads 10.00 acres, from its saved fields, not 9.99.
  --   J3: 50 / 50, the second grower's invoice re-dated to tomorrow before posting. A statement as of today leaves it
  --       out, so the first grower's `job` is null.
  INSERT INTO public.products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('ZZ Fake Chem ' || v_suffix, 'Gal', 'liquid', 'Gal') RETURNING id INTO v_prod;
  v_pricing := public.preview_product_cost_basis_changes('product_page', NULL,
    jsonb_build_array(jsonb_build_object(
      'product_id', v_prod, 'row_version', (SELECT pricing_version FROM public.products WHERE id = v_prod),
      'pricing_mode', 'price_driven', 'new_cost', '1.00',
      'tier1_price', '10.00', 'tier2_price', '10.00', 'tier3_price', '10.00',
      'change_reason', 'ZZ fake cost', 'price_source', 'ZZ fake',
      'basis_type', 'manual_override', 'basis_source', 'product_page',
      'basis_reason', 'ZZ fake cost', 'basis_selection', false)),
    v_admin, 'zz-act-price-preview-' || v_suffix);
  PERFORM public.approve_pricing_change_set((v_pricing ->> 'change_set_id')::uuid, v_pricing ->> 'request_fingerprint',
    COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id', w ->> 'product_id', 'warning_codes', w -> 'warning_codes',
                                                  'reason', 'ZZ fake acknowledged'))
                FROM jsonb_array_elements(v_pricing -> 'warnings') AS w), '[]'::jsonb),
    NULL, v_admin, 'zz-act-price-approve-' || v_suffix);
  PERFORM public.apply_product_cost_basis_change_set((v_pricing ->> 'change_set_id')::uuid,
    v_pricing ->> 'request_fingerprint', v_admin, 'zz-act-price-apply-' || v_suffix);
  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) job 1-1 ' || v_suffix, 'ZZ-FAKE-J11-' || v_suffix, true) RETURNING id INTO v_j1a;
  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) job 1-2 ' || v_suffix, 'ZZ-FAKE-J12-' || v_suffix, true) RETURNING id INTO v_j1b;
  INSERT INTO public.fields (customer_id, field_name, crop_type, total_acres)
  VALUES (v_j1a, 'ZZ Fake Field 1 ' || v_suffix, 'corn', 40) RETURNING id INTO v_field;
  INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES (v_field, v_j1a, 60, true), (v_field, v_j1b, 40, false);
  r := public.save_field_app_invoice(NULL,
    jsonb_build_object('invoice_date', v_today::text, 'header_notes', 'ZZ fake job 1'),
    jsonb_build_array(jsonb_build_object(
      'field_id', v_field, 'map_number', 1, 'total_acres', 40, 'planted_acres', NULL,
      'applied_acres', 40, 'crop_type', NULL, 'wind_direction', NULL, 'sort_order', 0)),
    jsonb_build_array(jsonb_build_object(
      'product_id', v_prod, 'description', 'ZZ Fake Chem', 'quantity', 0, 'unit_size', 'Gal',
      'unit_price_cents', 1000, 'cost_cents', 100, 'sort_order', 0, 'rate_per_acre', 0.1,
      'rate_unit', 'Gal', 'manual_override', true)),
    v_admin, NULL, 'zz-act-job-1-' || v_suffix);
  v_group := (r ->> 'invoice_group_id')::uuid;
  IF v_group IS NULL OR (SELECT count(*) FROM public.invoices WHERE invoice_group_id = v_group) <> 2
     OR (SELECT count(*) FROM public.invoice_shares s JOIN public.invoices i ON i.id = s.invoice_id
          WHERE i.invoice_group_id = v_group AND s.split_percentage = 100) <> 2 THEN
    RAISE EXCEPTION 'SMOKE_SETUP: J1 split save did not make one invoice with one 100%% share per grower: %', r;
  END IF;
  PERFORM public.post_invoice_group(v_group, v_admin,
    (SELECT jsonb_object_agg(i.id, public._invoice_post_version(i.id)) FROM public.invoices i
      WHERE i.invoice_group_id = v_group AND i.deleted_at IS NULL),
    'zz-act-job-post-1-' || v_suffix);
  v_stmt := public.get_detailed_statement_data(v_j1a, v_today, 'detailed');
  SELECT t -> 'job' INTO v_job FROM jsonb_array_elements(v_stmt -> 'transactions') t
   WHERE t ->> 'invoice_number' = (SELECT invoice_number FROM public.invoices WHERE invoice_group_id = v_group AND customer_id = v_j1a);
  SELECT string_agg(x ->> 'customer_id' || ' ' || (x ->> 'share_pct') || ' ' || (x ->> 'acres') || ' '
                    || COALESCE(x ->> 'amount_cents', 'null'), '; ' ORDER BY ord)
    INTO v_got FROM jsonb_array_elements(v_job -> 'shares') WITH ORDINALITY AS e(x, ord);
  IF v_job IS NULL OR jsonb_typeof(v_job) <> 'object' OR v_job ? 'total_cents' OR (v_job ->> 'acres')::numeric <> 40
     OR v_got IS DISTINCT FROM v_j1a || ' 60.00 24.00 ' || (SELECT total_amount_cents FROM public.invoices WHERE invoice_group_id = v_group AND customer_id = v_j1a) || '; ' || v_j1b || ' 40.00 16.00 ' || 'null'
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_job -> 'shares') x WHERE x ? 'price_per_acre_cents' OR x ? 'pricing_note') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: J1 job block as seen by % is % (shares %)', v_j1a, v_job, v_got;
  END IF;
  v_stmt := public.get_detailed_statement_data(v_j1b, v_today, 'detailed');
  SELECT t -> 'job' INTO v_job FROM jsonb_array_elements(v_stmt -> 'transactions') t
   WHERE t ->> 'invoice_number' = (SELECT invoice_number FROM public.invoices WHERE invoice_group_id = v_group AND customer_id = v_j1b);
  SELECT string_agg(x ->> 'customer_id' || ' ' || (x ->> 'share_pct') || ' ' || (x ->> 'acres') || ' '
                    || COALESCE(x ->> 'amount_cents', 'null'), '; ' ORDER BY ord)
    INTO v_got FROM jsonb_array_elements(v_job -> 'shares') WITH ORDINALITY AS e(x, ord);
  IF v_job IS NULL OR jsonb_typeof(v_job) <> 'object' OR v_job ? 'total_cents' OR (v_job ->> 'acres')::numeric <> 40
     OR v_got IS DISTINCT FROM v_j1a || ' 60.00 24.00 ' || 'null' || '; ' || v_j1b || ' 40.00 16.00 ' || (SELECT total_amount_cents FROM public.invoices WHERE invoice_group_id = v_group AND customer_id = v_j1b)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_job -> 'shares') x WHERE x ? 'price_per_acre_cents' OR x ? 'pricing_note') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: J1 job block as seen by % is % (shares %)', v_j1b, v_job, v_got;
  END IF;

  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) job 2-1 ' || v_suffix, 'ZZ-FAKE-J21-' || v_suffix, true) RETURNING id INTO v_j2a;
  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) job 2-2 ' || v_suffix, 'ZZ-FAKE-J22-' || v_suffix, true) RETURNING id INTO v_j2b;
  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) job 2-3 ' || v_suffix, 'ZZ-FAKE-J23-' || v_suffix, true) RETURNING id INTO v_j2c;
  INSERT INTO public.fields (customer_id, field_name, crop_type, total_acres)
  VALUES (v_j2a, 'ZZ Fake Field 2 ' || v_suffix, 'corn', 10) RETURNING id INTO v_field;
  INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES (v_field, v_j2a, 33.34, true), (v_field, v_j2b, 33.33, false), (v_field, v_j2c, 33.33, false);
  r := public.save_field_app_invoice(NULL,
    jsonb_build_object('invoice_date', v_today::text, 'header_notes', 'ZZ fake job 2'),
    jsonb_build_array(jsonb_build_object(
      'field_id', v_field, 'map_number', 1, 'total_acres', 10, 'planted_acres', NULL,
      'applied_acres', 10, 'crop_type', NULL, 'wind_direction', NULL, 'sort_order', 0)),
    jsonb_build_array(jsonb_build_object(
      'product_id', v_prod, 'description', 'ZZ Fake Chem', 'quantity', 0, 'unit_size', 'Gal',
      'unit_price_cents', 1000, 'cost_cents', 100, 'sort_order', 0, 'rate_per_acre', 0.1,
      'rate_unit', 'Gal', 'manual_override', true)),
    v_admin, NULL, 'zz-act-job-2-' || v_suffix);
  v_group := (r ->> 'invoice_group_id')::uuid;
  IF v_group IS NULL OR (SELECT count(*) FROM public.invoices WHERE invoice_group_id = v_group) <> 3
     OR (SELECT count(*) FROM public.invoice_shares s JOIN public.invoices i ON i.id = s.invoice_id
          WHERE i.invoice_group_id = v_group AND s.split_percentage = 100) <> 3 THEN
    RAISE EXCEPTION 'SMOKE_SETUP: J2 split save did not make one invoice with one 100%% share per grower: %', r;
  END IF;
  UPDATE public.invoice_shares s SET acres = 3.33 FROM public.invoices i
   WHERE i.id = s.invoice_id AND i.invoice_group_id = v_group AND s.acres <> 3.33;
  IF (SELECT sum(s.acres) FROM public.invoice_shares s JOIN public.invoices i ON i.id = s.invoice_id
       WHERE i.invoice_group_id = v_group) <> 9.99 THEN
    RAISE EXCEPTION 'SMOKE_SETUP: J2 shares should read 3.33 acres each (9.99 in all)';
  END IF;
  PERFORM public.post_invoice_group(v_group, v_admin,
    (SELECT jsonb_object_agg(i.id, public._invoice_post_version(i.id)) FROM public.invoices i
      WHERE i.invoice_group_id = v_group AND i.deleted_at IS NULL),
    'zz-act-job-post-2-' || v_suffix);
  v_stmt := public.get_detailed_statement_data(v_j2a, v_today, 'detailed');
  SELECT t -> 'job' INTO v_job FROM jsonb_array_elements(v_stmt -> 'transactions') t
   WHERE t ->> 'invoice_number' = (SELECT invoice_number FROM public.invoices WHERE invoice_group_id = v_group AND customer_id = v_j2a);
  SELECT string_agg(x ->> 'customer_id' || ' ' || (x ->> 'share_pct') || ' ' || (x ->> 'acres') || ' '
                    || COALESCE(x ->> 'amount_cents', 'null'), '; ' ORDER BY ord)
    INTO v_got FROM jsonb_array_elements(v_job -> 'shares') WITH ORDINALITY AS e(x, ord);
  IF v_job IS NULL OR jsonb_typeof(v_job) <> 'object' OR v_job ? 'total_cents' OR (v_job ->> 'acres')::numeric <> 10
     OR v_got IS DISTINCT FROM v_j2a || ' 33.30 3.33 ' || (SELECT total_amount_cents FROM public.invoices WHERE invoice_group_id = v_group AND customer_id = v_j2a) || '; ' || v_j2b || ' 33.30 3.33 ' || 'null' || '; ' || v_j2c || ' 33.30 3.33 ' || 'null'
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_job -> 'shares') x WHERE x ? 'price_per_acre_cents' OR x ? 'pricing_note') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: J2 job block as seen by % is % (shares %)', v_j2a, v_job, v_got;
  END IF;

  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) job 3-1 ' || v_suffix, 'ZZ-FAKE-J31-' || v_suffix, true) RETURNING id INTO v_j3a;
  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) job 3-2 ' || v_suffix, 'ZZ-FAKE-J32-' || v_suffix, true) RETURNING id INTO v_j3b;
  INSERT INTO public.fields (customer_id, field_name, crop_type, total_acres)
  VALUES (v_j3a, 'ZZ Fake Field 3 ' || v_suffix, 'corn', 40) RETURNING id INTO v_field;
  INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES (v_field, v_j3a, 50, true), (v_field, v_j3b, 50, false);
  r := public.save_field_app_invoice(NULL,
    jsonb_build_object('invoice_date', v_today::text, 'header_notes', 'ZZ fake job 3'),
    jsonb_build_array(jsonb_build_object(
      'field_id', v_field, 'map_number', 1, 'total_acres', 40, 'planted_acres', NULL,
      'applied_acres', 40, 'crop_type', NULL, 'wind_direction', NULL, 'sort_order', 0)),
    jsonb_build_array(jsonb_build_object(
      'product_id', v_prod, 'description', 'ZZ Fake Chem', 'quantity', 0, 'unit_size', 'Gal',
      'unit_price_cents', 1000, 'cost_cents', 100, 'sort_order', 0, 'rate_per_acre', 0.1,
      'rate_unit', 'Gal', 'manual_override', true)),
    v_admin, NULL, 'zz-act-job-3-' || v_suffix);
  v_group := (r ->> 'invoice_group_id')::uuid;
  IF v_group IS NULL OR (SELECT count(*) FROM public.invoices WHERE invoice_group_id = v_group) <> 2
     OR (SELECT count(*) FROM public.invoice_shares s JOIN public.invoices i ON i.id = s.invoice_id
          WHERE i.invoice_group_id = v_group AND s.split_percentage = 100) <> 2 THEN
    RAISE EXCEPTION 'SMOKE_SETUP: J3 split save did not make one invoice with one 100%% share per grower: %', r;
  END IF;
  UPDATE public.invoices SET invoice_date = v_today + 1 WHERE invoice_group_id = v_group AND customer_id = v_j3b;
  PERFORM public.post_invoice_group(v_group, v_admin,
    (SELECT jsonb_object_agg(i.id, public._invoice_post_version(i.id)) FROM public.invoices i
      WHERE i.invoice_group_id = v_group AND i.deleted_at IS NULL),
    'zz-act-job-post-3-' || v_suffix);
  v_stmt := public.get_detailed_statement_data(v_j3a, v_today, 'detailed');
  SELECT t -> 'job' INTO v_job FROM jsonb_array_elements(v_stmt -> 'transactions') t
   WHERE t ->> 'invoice_number' = (SELECT invoice_number FROM public.invoices WHERE invoice_group_id = v_group AND customer_id = v_j3a);
  IF v_job IS NULL OR jsonb_typeof(v_job) <> 'null' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: J3 a sibling dated after the cutoff still makes a job block: %', v_job;
  END IF;

  -- E: an early-pay discount earned through the real path (2% offer, paid in full by its date) takes the rest off and
  -- marks the invoice paid, so it leaves the statement; the label is proved on H above.
  INSERT INTO public.customers (farm_name, account_number, is_active)
  VALUES ('ZZ Test Farms (fake) early pay ' || v_suffix, 'ZZ-FAKE-E-' || v_suffix, true)
  RETURNING id INTO v_e_customer;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by)
  VALUES ('ZZ-E-' || v_suffix, v_e_customer, 'chemical_sale', 'draft', v_today - 5, v_today + 25, 100000, v_admin)
  RETURNING id INTO v_e;
  UPDATE public.invoices SET status = 'posted', posted_at = now() WHERE id = v_e;
  r := public.set_invoice_early_pay_discount(v_e, 2, v_today + 5, 'zz-act-ep-' || v_suffix);
  r := public.allocate_payment(p_customer_id => v_e_customer, p_total_cents => 98000, p_payment_method => 'check',
         p_reference_number => NULL, p_check_number => 'ZZ8800' || v_suffix, p_payment_date => v_today, p_notes => NULL,
         p_allocations => jsonb_build_array(jsonb_build_object('invoice_id', v_e, 'amount_cents', 98000)),
         p_performed_by => v_admin, p_idempotency_key => 'zz-act-e-' || v_suffix);
  -- The discount is taken by a constraint trigger deferred to commit; fire it now (this block never commits).
  SET CONSTRAINTS ALL IMMEDIATE;
  IF (SELECT count(*) FROM public.write_offs WHERE invoice_id = v_e AND kind = 'early_pay_discount' AND reversed_at IS NULL) <> 1
     OR (SELECT status || ' ' || balance_cents FROM public.invoices WHERE id = v_e) IS DISTINCT FROM 'paid 0' THEN
    RAISE EXCEPTION 'SMOKE_SETUP: the early-pay discount was not taken: %',
      (SELECT status || ' ' || balance_cents || ' ' || write_off_cents FROM public.invoices WHERE id = v_e);
  END IF;
  v_stmt := public.get_detailed_statement_data(v_e_customer, v_today, 'summary');
  IF jsonb_array_length(v_stmt -> 'transactions') <> 0 OR (v_stmt ->> 'outstanding_balance_cents')::bigint <> 0 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: an invoice paid in full by its early-pay discount is still on the statement: %', v_stmt -> 'transactions';
  END IF;

  -- Reps are refused every customer's statement, another rep's included, as before.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  BEGIN
    PERFORM public.get_detailed_statement_data(v_customer, v_today, 'summary');
    RAISE EXCEPTION 'SMOKE_FAIL: a sales rep read the statement';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF SQLERRM IS DISTINCT FROM 'Permission denied: requires admin or office role' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: rep refusal raised %', SQLERRM;
    END IF;
  END;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
