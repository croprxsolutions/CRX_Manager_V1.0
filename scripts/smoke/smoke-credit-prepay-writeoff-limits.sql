-- Credits, prepay and write-offs reduce an invoice by exactly the amount used, never more. Everything rolls back.
--   1. Refused: more than the credit or prepay has left, more than the invoice owes, zero, another customer's
--      invoice, a draft invoice, a credit used on a credit, a draft credit, and a write-off by a sales rep.
--   2. A $1,000 invoice after a $300 credit, $200 prepay and $100 write-off owes $400; the last $400 marks it paid.
--   3. Taking the credit back and reversing the write-off make it owe exactly that much again.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_customer uuid; v_other uuid; v_id uuid;
  v_inv uuid; v_memo uuid; v_memo2 uuid; v_draft uuid; v_foreign uuid; v_memo_draft uuid; v_small uuid; v_prepay uuid; v_wo uuid; v_i integer;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name, prepay_balance_cents) VALUES ('[SMOKE] Credit Limits ' || v_tag, 0) RETURNING id INTO v_customer;
  INSERT INTO customers (farm_name, prepay_balance_cents) VALUES ('[SMOKE] Credit Limits Other ' || v_tag, 0) RETURNING id INTO v_other;

  -- 1 a $1,000 invoice, 2 a $300 credit, 3 a second $300 credit, 4 a draft, 5 another customer's, 6 a draft credit, 7 a $100 invoice.
  FOR v_case IN
    SELECT * FROM (VALUES
      (1, v_customer, 'chemical_sale', 100000), (2, v_customer, 'credit_memo', -30000), (3, v_customer, 'credit_memo', -30000),
      (4, v_customer, 'chemical_sale', 100000), (5, v_other, 'chemical_sale', 100000), (6, v_customer, 'credit_memo', -30000),
      (7, v_customer, 'chemical_sale', 10000)
    ) AS c(n, customer, kind, cents)
  LOOP
    v_i := v_case.n;
    INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, salesman_id)
    VALUES ('[SMOKE] CL' || v_i || '-' || v_tag, v_case.customer, v_case.kind, 'draft', v_today, v_today + 30, v_case.cents, v_admin, v_admin)
    RETURNING id INTO v_id;
    IF v_i NOT IN (4, 6) THEN UPDATE invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE id = v_id; END IF;
    CASE v_i WHEN 1 THEN v_inv := v_id; WHEN 2 THEN v_memo := v_id; WHEN 3 THEN v_memo2 := v_id; WHEN 4 THEN v_draft := v_id;
      WHEN 5 THEN v_foreign := v_id; WHEN 6 THEN v_memo_draft := v_id; ELSE v_small := v_id; END CASE;
  END LOOP;
  PERFORM create_prepay_check_splits(v_customer, 'SMK-PP-' || v_tag,
    jsonb_build_array(jsonb_build_object('label', 'Chemicals', 'amount_cents', 20000)), v_admin, 'smk-cpw-pp-' || v_tag, 20000);
  SELECT id INTO STRICT v_prepay FROM prepay_credits WHERE customer_id = v_customer;

  -- 1: refusals.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('credit: more than it has',     v_admin, 'AMOUNT_EXCEEDS_CREDIT%'),
      ('credit: more than is owed',    v_admin, 'AMOUNT_EXCEEDS_BALANCE%'),
      ('credit: zero',                 v_admin, 'INVALID_AMOUNT%'),
      ('credit: another customer',     v_admin, 'CUSTOMER_MISMATCH%'),
      ('credit: draft invoice',        v_admin, 'TARGET_NOT_OPEN%'),
      ('credit: on a credit',          v_admin, 'TARGET_IS_CREDIT_MEMO%'),
      ('credit: still a draft',        v_admin, 'CREDIT_MEMO_NOT_POSTED%'),
      ('credit: an ordinary invoice',  v_admin, 'NOT_A_CREDIT_MEMO%'),
      ('prepay: more than it has',     v_admin, 'Amount exceeds prepay balance%'),
      ('prepay: more than is owed',    v_admin, 'Amount exceeds invoice balance%'),
      ('prepay: zero',                 v_admin, 'Application amount must be positive%'),
      ('prepay: another customer',     v_admin, 'CUSTOMER_MISMATCH%'),
      ('prepay: draft invoice',        v_admin, 'Can only apply prepay to posted/overdue%'),
      ('write-off: more than is owed', v_admin, 'AMOUNT_EXCEEDS_BALANCE%'),
      ('write-off: zero',              v_admin, 'INVALID_AMOUNT%'),
      ('write-off: draft invoice',     v_admin, 'INVALID_INVOICE_STATUS%'),
      ('write-off: sales rep',         v_rep, 'INSUFFICIENT_ROLE%')
    ) AS c(label, actor, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      CASE v_case.label
        WHEN 'credit: more than it has' THEN
          PERFORM apply_credit_memo_to_invoice(v_memo, v_inv, 30001, v_admin, 'smk-cpw-1-' || v_tag);
        WHEN 'credit: more than is owed' THEN
          PERFORM apply_credit_memo_to_invoice(v_memo, v_small, 10001, v_admin, 'smk-cpw-2-' || v_tag);
        WHEN 'credit: zero' THEN
          PERFORM apply_credit_memo_to_invoice(v_memo, v_inv, 0, v_admin, 'smk-cpw-3-' || v_tag);
        WHEN 'credit: another customer' THEN
          PERFORM apply_credit_memo_to_invoice(v_memo, v_foreign, 100, v_admin, 'smk-cpw-4-' || v_tag);
        WHEN 'credit: draft invoice' THEN
          PERFORM apply_credit_memo_to_invoice(v_memo, v_draft, 100, v_admin, 'smk-cpw-5-' || v_tag);
        WHEN 'credit: on a credit' THEN
          PERFORM apply_credit_memo_to_invoice(v_memo, v_memo2, 100, v_admin, 'smk-cpw-6-' || v_tag);
        WHEN 'credit: still a draft' THEN
          PERFORM apply_credit_memo_to_invoice(v_memo_draft, v_inv, 100, v_admin, 'smk-cpw-7-' || v_tag);
        WHEN 'credit: an ordinary invoice' THEN
          PERFORM apply_credit_memo_to_invoice(v_small, v_inv, 100, v_admin, 'smk-cpw-8-' || v_tag);
        WHEN 'prepay: more than it has' THEN
          PERFORM apply_prepay_to_invoice(v_prepay, v_inv, 20001, v_admin, 'smk-cpw-9-' || v_tag);
        WHEN 'prepay: more than is owed' THEN
          PERFORM apply_prepay_to_invoice(v_prepay, v_small, 10001, v_admin, 'smk-cpw-10-' || v_tag);
        WHEN 'prepay: zero' THEN
          PERFORM apply_prepay_to_invoice(v_prepay, v_inv, 0, v_admin, 'smk-cpw-11-' || v_tag);
        WHEN 'prepay: another customer' THEN
          PERFORM apply_prepay_to_invoice(v_prepay, v_foreign, 100, v_admin, 'smk-cpw-12-' || v_tag);
        WHEN 'prepay: draft invoice' THEN
          PERFORM apply_prepay_to_invoice(v_prepay, v_draft, 100, v_admin, 'smk-cpw-13-' || v_tag);
        WHEN 'write-off: more than is owed' THEN
          PERFORM apply_write_off(v_inv, 100001, 'smoke', v_admin, 'smk-cpw-14-' || v_tag);
        WHEN 'write-off: zero' THEN
          PERFORM apply_write_off(v_inv, 0, 'smoke', v_admin, 'smk-cpw-15-' || v_tag);
        WHEN 'write-off: draft invoice' THEN
          PERFORM apply_write_off(v_draft, 100, 'smoke', v_admin, 'smk-cpw-16-' || v_tag);
        WHEN 'write-off: sales rep' THEN
          PERFORM apply_write_off(v_inv, 100, 'smoke', v_rep, 'smk-cpw-17-' || v_tag);
      END CASE;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (%) expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 2: 1000 - 300 - 200 - 100 = 400, then the last 400 settles it.
  PERFORM apply_credit_memo_to_invoice(v_memo, v_inv, 30000, v_admin, 'smk-cpw-a1-' || v_tag);
  SELECT format('owes %s, credit left %s, prepay left %s', i.balance_cents, m.balance_cents, p.balance_cents)
    INTO v_got FROM invoices i, invoices m, prepay_credits p WHERE i.id = v_inv AND m.id = v_memo AND p.id = v_prepay;
  IF v_got IS DISTINCT FROM 'owes 70000, credit left 0, prepay left 20000' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after a $300 credit on $1,000: %', v_got;
  END IF;
  PERFORM apply_prepay_to_invoice(v_prepay, v_inv, 20000, v_admin, 'smk-cpw-a2-' || v_tag);
  SELECT format('owes %s, prepay left %s, customer prepay %s', i.balance_cents, p.balance_cents, c.prepay_balance_cents)
    INTO v_got FROM invoices i, prepay_credits p, customers c WHERE i.id = v_inv AND p.id = v_prepay AND c.id = v_customer;
  IF v_got IS DISTINCT FROM 'owes 50000, prepay left 0, customer prepay 0' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after a $300 credit and $200 prepay on $1,000: %', v_got;
  END IF;
  PERFORM apply_write_off(v_inv, 10000, 'smoke', v_admin, 'smk-cpw-a3-' || v_tag);
  SELECT format('%s owes %s, credit left %s, prepay left %s, customer prepay %s', i.status, i.balance_cents, m.balance_cents, p.balance_cents, c.prepay_balance_cents)
    INTO v_got FROM invoices i, invoices m, prepay_credits p, customers c WHERE i.id = v_inv AND m.id = v_memo AND p.id = v_prepay AND c.id = v_customer;
  IF v_got IS DISTINCT FROM 'posted owes 40000, credit left 0, prepay left 0, customer prepay 0' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after a $300 credit, $200 prepay and $100 write-off on $1,000: %', v_got;
  END IF;
  PERFORM allocate_payment(v_customer, 40000, 'check', 'SMK-LAST-' || v_tag, NULL, v_today, NULL,
    jsonb_build_array(jsonb_build_object('invoice_id', v_inv, 'amount_cents', 40000)), v_admin, 'smk-cpw-pay-' || v_tag);
  SELECT status || ' owes ' || balance_cents INTO v_got FROM invoices WHERE id = v_inv;
  IF v_got IS DISTINCT FROM 'paid owes 0' THEN RAISE EXCEPTION 'SMOKE_FAIL: the invoice was settled in full but is %', v_got; END IF;

  -- 3: undo two of them.
  PERFORM unapply_credit_memo(v_memo, 'smoke', v_admin, 'smk-cpw-u1-' || v_tag);
  SELECT format('%s owes %s, credit left %s', i.status, i.balance_cents, m.balance_cents)
    INTO v_got FROM invoices i, invoices m WHERE i.id = v_inv AND m.id = v_memo;
  IF v_got IS DISTINCT FROM 'posted owes 30000, credit left -30000' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after taking the $300 credit back: %', v_got;
  END IF;
  SELECT id INTO STRICT v_wo FROM write_offs WHERE invoice_id = v_inv;
  PERFORM reverse_write_off(v_wo, 'smoke', v_admin, 'smk-cpw-u2-' || v_tag);
  v_err := NULL;
  BEGIN PERFORM reverse_write_off(v_wo, 'smoke', v_admin, 'smk-cpw-u3-' || v_tag); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  SELECT status || ' owes ' || balance_cents INTO v_got FROM invoices WHERE id = v_inv;
  IF v_got IS DISTINCT FROM 'posted owes 40000' OR v_err IS NULL OR v_err NOT LIKE 'Write-off has already been reversed%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after reversing the $100 write-off, once: %, second reversal %', v_got, COALESCE(v_err, 'was allowed');
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
