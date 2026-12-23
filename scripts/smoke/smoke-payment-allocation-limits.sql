-- A payment can pay only what is owed, once, and voiding it puts everything back. Everything rolls back.
--   1. Refused: more than the invoice owes, more than the payment, zero, a future date, an invoice that is a
--      draft or another customer's, a sales rep's payment on someone else's invoice, a field worker, a changed balance.
--   2. $700 on a $500 and a $300 invoice ($500 + $150): one is paid, one owes $150, $50 becomes prepay.
--   3. Voiding that payment reopens both invoices in full and removes the prepay; it can be voided once, by an admin.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_other uuid; v_id uuid; v_set uuid;
  v_a uuid; v_b uuid; v_draft uuid; v_foreign uuid; v_i integer;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name, prepay_balance_cents) VALUES ('[SMOKE] Payment Limits ' || v_tag, 0) RETURNING id INTO v_customer;
  INSERT INTO customers (farm_name, prepay_balance_cents) VALUES ('[SMOKE] Payment Limits Other ' || v_tag, 0) RETURNING id INTO v_other;

  -- Two open invoices ($500, $300), a draft, and another customer's open invoice.
  FOR v_i IN 1..4 LOOP
    INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, salesman_id)
    VALUES ('[SMOKE] PL' || v_i || '-' || v_tag, CASE WHEN v_i = 4 THEN v_other ELSE v_customer END, 'chemical_sale', 'draft',
      v_today, v_today + 30, CASE WHEN v_i = 1 THEN 50000 ELSE 30000 END, v_admin, v_admin) RETURNING id INTO v_id;
    IF v_i <> 3 THEN UPDATE invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE id = v_id; END IF;
    IF v_i = 1 THEN v_a := v_id; ELSIF v_i = 2 THEN v_b := v_id; ELSIF v_i = 3 THEN v_draft := v_id; ELSE v_foreign := v_id; END IF;
  END LOOP;

  -- 1: refusals.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('more than the invoice owes', v_admin,  60000, v_today,     jsonb_build_array(jsonb_build_object('invoice_id', v_a, 'amount_cents', 50001)), NULL::jsonb, 'Allocation ($500.01) exceeds balance ($500.00)%'),
      ('the same invoice twice',     v_admin,  60000, v_today,     jsonb_build_array(jsonb_build_object('invoice_id', v_a, 'amount_cents', 30000), jsonb_build_object('invoice_id', v_a, 'amount_cents', 30000)), NULL, 'Allocation ($300.00) exceeds balance ($200.00)%'),
      ('more than the payment',      v_admin,  40000, v_today,     jsonb_build_array(jsonb_build_object('invoice_id', v_a, 'amount_cents', 40001)), NULL, 'OVER_ALLOCATED%'),
      ('a zero payment',             v_admin,      0, v_today,     '[]'::jsonb, NULL, 'Payment amount must be positive%'),
      ('dated tomorrow',             v_admin,  10000, v_today + 1, '[]'::jsonb, NULL, 'PAYMENT_DATE_IN_FUTURE%'),
      ('on a draft invoice',         v_admin,  10000, v_today,     jsonb_build_array(jsonb_build_object('invoice_id', v_draft, 'amount_cents', 10000)), NULL, 'Invoice % not found or not eligible for payment%'),
      ('on another customer',        v_admin,  10000, v_today,     jsonb_build_array(jsonb_build_object('invoice_id', v_foreign, 'amount_cents', 10000)), NULL, 'Invoice % not found or not eligible for payment%'),
      ('rep, someone else''s invoice', v_rep,  10000, v_today,     jsonb_build_array(jsonb_build_object('invoice_id', v_a, 'amount_cents', 10000)), NULL, 'Invoice % not found or not eligible for payment%'),
      ('field worker',               v_worker, 10000, v_today,     '[]'::jsonb, NULL, 'Not authorized to allocate payments%'),
      ('balance changed since',      v_admin,  10000, v_today,     jsonb_build_array(jsonb_build_object('invoice_id', v_a, 'amount_cents', 10000)),
         jsonb_build_array(jsonb_build_object('invoice_id', v_a, 'balance_cents', 49999), jsonb_build_object('invoice_id', v_b, 'balance_cents', 30000)), 'STALE_INVOICE_LIST:%')
    ) AS c(label, actor, cents, paid_on, allocations, seen, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      PERFORM allocate_payment(v_customer, v_case.cents, 'check', 'SMK-' || md5(v_case.label || v_tag), NULL, v_case.paid_on, NULL,
        v_case.allocations, v_case.actor, 'smk-pal-x-' || md5(v_case.label || v_tag), p_expected_open_invoices => v_case.seen);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a payment was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 2: where the $700 went.
  v_res := allocate_payment(v_customer, 70000, 'check', 'SMK-PAY-' || v_tag, NULL, v_today, NULL,
    jsonb_build_array(jsonb_build_object('invoice_id', v_a, 'amount_cents', 50000), jsonb_build_object('invoice_id', v_b, 'amount_cents', 15000)),
    v_admin, 'smk-pal-pay-' || v_tag,
    p_expected_open_invoices => jsonb_build_array(jsonb_build_object('invoice_id', v_a, 'balance_cents', 50000), jsonb_build_object('invoice_id', v_b, 'balance_cents', 30000)));
  v_set := (v_res->>'allocation_set_id')::uuid;
  SELECT format('%s %s, %s %s, prepay %s, credit %s, set %s of %s', a.status, a.balance_cents, b.status, b.balance_cents, c.prepay_balance_cents,
      (SELECT SUM(balance_cents) FROM prepay_credits WHERE customer_id = v_customer), s.total_allocated_cents, s.total_payment_cents)
    INTO v_got FROM invoices a, invoices b, customers c, allocation_sets s
   WHERE a.id = v_a AND b.id = v_b AND c.id = v_customer AND s.id = v_set;
  IF v_got IS DISTINCT FROM 'paid 0, posted 15000, prepay 5000, credit 5000, set 65000 of 70000' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a $700 payment ($500 + $150, $50 left over) landed as: %', v_got;
  END IF;

  -- 3: the void.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  v_err := NULL;
  BEGIN PERFORM void_payment(v_set, 'smoke', v_rep, 'smk-pal-v0-' || v_tag); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'INSUFFICIENT_ROLE%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a sales rep voided a payment: %', COALESCE(v_err, 'it was allowed');
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM void_payment(v_set, 'smoke', v_admin, 'smk-pal-v1-' || v_tag);
  SELECT format('%s %s, %s %s, prepay %s, credit %s', a.status, a.balance_cents, b.status, b.balance_cents, c.prepay_balance_cents,
      (SELECT SUM(balance_cents) FROM prepay_credits WHERE customer_id = v_customer))
    INTO v_got FROM invoices a, invoices b, customers c WHERE a.id = v_a AND b.id = v_b AND c.id = v_customer;
  IF v_got IS DISTINCT FROM 'posted 50000, posted 30000, prepay 0, credit 0' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: voiding the payment left: %', v_got;
  END IF;
  v_err := NULL;
  BEGIN PERFORM void_payment(v_set, 'smoke', v_admin, 'smk-pal-v2-' || v_tag); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'Payment already voided%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the same payment was voided twice: %', COALESCE(v_err, 'it was allowed');
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
