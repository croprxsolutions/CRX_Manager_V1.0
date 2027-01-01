-- Undoing a used credit puts exactly that amount back on the credit and on the invoice, once. Everything rolls back.
--   1. $300 of credit pays off a $300 invoice and $100 more goes on a past-due one. Undoing them makes the first owe $300
--      and open again, the second owe its full $500 and overdue again, and the $400 credit whole. The same request sent
--      twice is one undo. Who, when and why are kept.
--   2. Refused: an undo already done, an unknown one, no reason, a sales rep when the invoice or the credit is under
--      someone else's name, a field worker, someone else's name, a used key for another credit, and a credit used in a
--      month since closed.
--   3. A sales rep may undo it when both are under their own name; asking again after losing the invoice is refused.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_id uuid; v_memo uuid; v_paid uuid; v_late uuid; v_own_memo uuid; v_own uuid;
  v_app1 uuid; v_app2 uuid; v_app_own uuid;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_res2 jsonb; v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Credit Undo ' || v_tag) RETURNING id INTO v_customer;

  -- Under the admin's name: a $400 credit, a $300 invoice, a $500 invoice due 10 days ago. Under the rep's: a $50 credit and a $50 invoice.
  FOR v_case IN
    SELECT * FROM (VALUES
      (1, 'credit_memo', -40000, v_admin, 30), (2, 'chemical_sale', 30000, v_admin, 30), (3, 'chemical_sale', 50000, v_admin, -10),
      (4, 'credit_memo', -5000, v_rep, 30), (5, 'chemical_sale', 5000, v_rep, 30)
    ) AS c(n, kind, cents, rep, due_in)
  LOOP
    INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, salesman_id)
    VALUES ('[SMOKE] CU' || v_case.n || '-' || v_tag, v_customer, v_case.kind, 'draft', v_today + LEAST(v_case.due_in, 0), v_today + v_case.due_in, v_case.cents, v_case.rep, v_case.rep)
    RETURNING id INTO v_id;
    UPDATE invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE id = v_id;
    CASE v_case.n WHEN 1 THEN v_memo := v_id; WHEN 2 THEN v_paid := v_id; WHEN 3 THEN v_late := v_id; WHEN 4 THEN v_own_memo := v_id; ELSE v_own := v_id; END CASE;
  END LOOP;
  PERFORM apply_credit_memo_to_invoice(v_memo, v_paid, 30000, v_admin, 'smk-cul-a1-' || v_tag);
  PERFORM apply_credit_memo_to_invoice(v_memo, v_late, 10000, v_admin, 'smk-cul-a2-' || v_tag);
  PERFORM apply_credit_memo_to_invoice(v_own_memo, v_own, 5000, v_admin, 'smk-cul-a3-' || v_tag);
  SELECT id INTO STRICT v_app1 FROM credit_memo_applications WHERE target_invoice_id = v_paid;
  SELECT id INTO STRICT v_app2 FROM credit_memo_applications WHERE target_invoice_id = v_late;
  SELECT id INTO STRICT v_app_own FROM credit_memo_applications WHERE target_invoice_id = v_own;

  -- 1
  FOR v_id IN SELECT unnest(ARRAY[v_app1, v_app1, v_app2]) LOOP
    v_res2 := v_res;
    v_res := reverse_credit_memo_application(v_id, 'smoke wrong invoice', v_admin, 'smk-cul-' || v_id);
    IF v_id = v_app1 AND v_res2 IS NOT NULL AND v_res IS DISTINCT FROM v_res2 THEN RAISE EXCEPTION 'SMOKE_FAIL: the same undo sent twice answered % then %', v_res2, v_res; END IF;
  END LOOP;
  SELECT format('%s owes %s, %s owes %s, credit %s; undone by the admin %s, why %s, logged %s', a.status, a.balance_cents, b.status, b.balance_cents, m.balance_cents,
      p.reversed_by = v_admin AND p.reversed_at IS NOT NULL, p.reversal_reason,
      (SELECT count(*) FROM financial_audit_log WHERE operation_type = 'credit_memo_unapplied' AND entity_id = v_app1))
    INTO v_got FROM invoices a, invoices b, invoices m, credit_memo_applications p WHERE a.id = v_paid AND b.id = v_late AND m.id = v_memo AND p.id = v_app1;
  IF v_got IS DISTINCT FROM 'posted owes 30000, overdue owes 50000, credit -40000; undone by the admin t, why smoke wrong invoice, logged 1' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after undoing $300 and $100 of credit: %', v_got;
  END IF;

  -- 2
  FOR v_case IN
    SELECT * FROM (VALUES
      ('already undone',                  v_admin,  v_admin,  v_app1,            'why'::text, 'new'::text, 'CREDIT_APPLICATION_ALREADY_REVERSED%'),
      ('an unknown one',                  v_admin,  v_admin,  gen_random_uuid(), 'why',       'new',       'CREDIT_APPLICATION_NOT_FOUND%'),
      ('no reason',                       v_admin,  v_admin,  v_app_own,         ' ',         'new',       'REASON_REQUIRED%'),
      ('rep, someone else''s invoice',    v_rep,    v_rep,    v_app_own,         'why',       'new',       'INVOICE_SCOPE_DENIED%'),
      ('rep, someone else''s credit',     v_rep,    v_rep,    v_app_own,         'why',       'new',       'CREDIT_MEMO_SCOPE_DENIED%'),
      ('a field worker',                  v_worker, v_worker, v_app_own,         'why',       'new',       'INSUFFICIENT_ROLE%'),
      ('nobody signed in',                NULL,     NULL,     v_app_own,         'why',       'new',       'AUTH_REQUIRED%'),
      ('sent under another name',         v_rep,    v_admin,  v_app_own,         'why',       'new',       'ACTOR_MISMATCH%'),
      ('a used key, another credit',      v_admin,  v_admin,  v_app_own,         'why',       'smk-cul-' || v_app1, 'IDEMPOTENCY_ARGUMENT_MISMATCH%'),
      ('used in a month since closed',    v_admin,  v_admin,  v_app_own,         'why',       'new',       '%closed%')
    ) AS c(label, actor, sent_as, application, reason, request_key, expected)
  LOOP
    v_err := NULL;
    BEGIN
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
      CASE v_case.label
        WHEN 'rep, someone else''s invoice' THEN UPDATE invoices SET salesman_id = v_admin WHERE id = v_own;
        WHEN 'rep, someone else''s credit' THEN UPDATE invoices SET salesman_id = v_admin WHERE id = v_own_memo;
        WHEN 'used in a month since closed' THEN INSERT INTO accounting_periods (period_start, period_end, status)
          VALUES (date_trunc('month', v_today)::date, (date_trunc('month', v_today) + interval '1 month - 1 day')::date, 'closed')
          ON CONFLICT (period_start, period_end) DO UPDATE SET status = 'closed';
        ELSE NULL;
      END CASE;
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
      PERFORM reverse_credit_memo_application(v_case.application, v_case.reason, v_case.sent_as,
        CASE v_case.request_key WHEN 'new' THEN 'smk-cul-x-' || md5(v_case.label || v_tag) ELSE v_case.request_key END);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: undoing a credit was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;

  -- 3
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM reverse_credit_memo_application(v_app_own, 'smoke own', v_rep, 'smk-cul-own-' || v_tag);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SELECT format('%s owes %s, credit %s', a.status, a.balance_cents, m.balance_cents) INTO v_got FROM invoices a, invoices m WHERE a.id = v_own AND m.id = v_own_memo;
  IF v_got IS DISTINCT FROM 'posted owes 5000, credit -5000' THEN RAISE EXCEPTION 'SMOKE_FAIL: after the rep undid their own $50: %', v_got; END IF;
  UPDATE invoices SET salesman_id = v_admin WHERE id = v_own;
  v_err := NULL;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
    PERFORM reverse_credit_memo_application(v_app_own, 'smoke own', v_rep, 'smk-cul-own-' || v_tag);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'INVOICE_SCOPE_DENIED%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a rep who lost the invoice still got the saved answer: %', COALESCE(v_err, 'it was allowed');
  END IF;

  -- The database lets signed-in users run it, and nobody signed out.
  IF has_function_privilege('anon', 'public.reverse_credit_memo_application'::regproc, 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.reverse_credit_memo_application'::regproc, 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: reverse_credit_memo_application is open to signed-out callers, or closed to signed-in users';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
