-- A refund paid outside CRX takes exactly that much off the customer's prepay, once, and never more than is there.
-- Everything rolls back.
--   1. With a $100 check from yesterday and a $200 check from today, a $150 refund takes the older $100 and then $50 of the
--      newer: $150 is left on the customer and on the credits, the checks keep their original amounts, one entry dated
--      today keeps the day it was paid, and the money log shows -$150. The same request sent twice is one refund.
--   2. Refused: one cent more than is left, more than the picked credit holds, another customer's credit, the same
--      reference again unless the admin confirms it, zero, a minus amount, a day after today, no reference, no reason, a
--      sales rep, a field worker, someone else's name, no request key, a used key with another amount, and a closed month.
--   3. A picked credit is the only one drawn; the last cent can be refunded; and a saved refund cannot be changed or deleted.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_other uuid; v_newer uuid; v_older uuid; v_foreign uuid;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_res2 jsonb; v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name, prepay_balance_cents) VALUES ('[SMOKE] Refund Limits ' || v_tag, 0) RETURNING id INTO v_customer;
  INSERT INTO customers (farm_name, prepay_balance_cents) VALUES ('[SMOKE] Refund Limits Other ' || v_tag, 0) RETURNING id INTO v_other;

  -- $200 and $100 for this customer, $500 for another. The $100 is then dated a day earlier, so it is the oldest.
  FOR v_case IN SELECT * FROM (VALUES (1, v_customer, 20000), (2, v_customer, 10000), (3, v_other, 50000)) AS c(n, customer, cents) LOOP
    PERFORM create_prepay_check_splits(v_case.customer, 'SMK-RF' || v_case.n || '-' || v_tag,
      jsonb_build_array(jsonb_build_object('label', 'Chemicals', 'amount_cents', v_case.cents)), v_admin, 'smk-orl-pp' || v_case.n || '-' || v_tag, v_case.cents);
  END LOOP;
  SELECT id INTO STRICT v_newer FROM prepay_credits WHERE customer_id = v_customer AND original_amount_cents = 20000;
  SELECT id INTO STRICT v_older FROM prepay_credits WHERE customer_id = v_customer AND original_amount_cents = 10000;
  SELECT id INTO STRICT v_foreign FROM prepay_credits WHERE customer_id = v_other;
  UPDATE prepay_credits SET created_at = created_at - interval '1 day' WHERE id = v_older;

  -- 1: $150, sent twice.
  v_res := record_outside_refund(v_customer, 15000, v_today - 2, ' QuickBooks check 1042 ', 'smoke overpaid', NULL, v_admin, 'smk-orl-1-' || v_tag);
  v_res2 := record_outside_refund(v_customer, 15000, v_today - 2, ' QuickBooks check 1042 ', 'smoke overpaid', NULL, v_admin, 'smk-orl-1-' || v_tag);
  SELECT format('customer %s, older %s of %s, newer %s of %s; %s', c.prepay_balance_cents, o.balance_cents, o.original_amount_cents, n.balance_cents, n.original_amount_cents,
      (SELECT string_agg(format('%s %s, %s, entered today %s, paid 2 days ago %s, by the admin %s, lines %s, log %s', r.kind, r.amount_cents, r.reference, r.entry_date = v_today,
           r.occurred_on = v_today - 2, r.performed_by = v_admin,
           (SELECT string_agg(l.amount_cents::text, '+' ORDER BY l.amount_cents DESC) FROM money_reversal_lines l WHERE l.reversal_id = r.id),
           (SELECT string_agg(f.total_impact_cents::text, ',') FROM financial_audit_log f WHERE f.operation_type = 'prepay_refunded_outside' AND f.entity_id = v_customer)), '; ')
         FROM money_reversals r WHERE r.customer_id = v_customer))
    INTO v_got FROM customers c, prepay_credits o, prepay_credits n WHERE c.id = v_customer AND o.id = v_older AND n.id = v_newer;
  IF v_got IS DISTINCT FROM 'customer 15000, older 0 of 10000, newer 15000 of 20000; outside_refund 15000, QuickBooks check 1042, entered today t, paid 2 days ago t, by the admin t, lines 10000+5000, log -15000'
     OR v_res IS DISTINCT FROM v_res2 OR (v_res->>'prepay_balance_cents')::bigint IS DISTINCT FROM 15000 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after a $150 refund, sent twice: %; second answer %', v_got, v_res2;
  END IF;

  -- 2: refusals, with $150 left on the newer check.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('one cent more than is left',     v_admin,  v_admin,  15001::bigint, v_today,     'ref 2'::text, 'why'::text, NULL::uuid, 'new'::text, 'PREPAY_REFUND_EXCEEDS_AVAILABLE: refund $150.01 is more than the $150.00 prepay available%'),
      ('more than the picked credit',    v_admin,  v_admin,  1,             v_today,     'ref 2',       'why',       v_older,    'new',       'PREPAY_REFUND_EXCEEDS_AVAILABLE: refund $0.01 is more than the $0.00 prepay on that credit%'),
      ('another customer''s credit',     v_admin,  v_admin,  100,           v_today,     'ref 2',       'why',       v_foreign,  'new',       'CREDIT_NOT_FOUND%'),
      ('the same reference again',       v_admin,  v_admin,  100,           v_today,     'quickbooks CHECK 1042', 'why', NULL,    'new',       'REFUND_DUPLICATE_REFERENCE%'),
      ('zero',                           v_admin,  v_admin,  0,             v_today,     'ref 2',       'why',       NULL,       'new',       'INVALID_AMOUNT%'),
      ('minus one dollar',               v_admin,  v_admin,  -100,          v_today,     'ref 2',       'why',       NULL,       'new',       'INVALID_AMOUNT%'),
      ('paid tomorrow',                  v_admin,  v_admin,  100,           v_today + 1, 'ref 2',       'why',       NULL,       'new',       'PAID_ON_IN_FUTURE%'),
      ('no reference',                   v_admin,  v_admin,  100,           v_today,     '  ',          'why',       NULL,       'new',       'REFERENCE_REQUIRED%'),
      ('no reason',                      v_admin,  v_admin,  100,           v_today,     'ref 2',       ' ',         NULL,       'new',       'REASON_REQUIRED%'),
      ('a sales rep',                    v_rep,    v_rep,    100,           v_today,     'ref 2',       'why',       NULL,       'new',       'INSUFFICIENT_ROLE%'),
      ('a field worker',                 v_worker, v_worker, 100,           v_today,     'ref 2',       'why',       NULL,       'new',       'INSUFFICIENT_ROLE%'),
      ('sent under another name',        v_admin,  v_rep,    100,           v_today,     'ref 2',       'why',       NULL,       'new',       'ACTOR_MISMATCH%'),
      ('no request key',                 v_admin,  v_admin,  100,           v_today,     'ref 2',       'why',       NULL,       NULL,        'IDEMPOTENCY_KEY_REQUIRED%'),
      ('a used key, another amount',     v_admin,  v_admin,  14999,         v_today - 2, 'QuickBooks check 1042', 'smoke overpaid', NULL, 'smk-orl-1-' || v_tag, 'IDEMPOTENCY_INTENT_MISMATCH%'),
      ('this month is closed',           v_admin,  v_admin,  100,           v_today,     'ref 2',       'why',       NULL,       'new',       '%closed%')
    ) AS c(label, actor, sent_as, cents, paid_on, reference, reason, credit, request_key, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      IF v_case.label = 'this month is closed' THEN
        INSERT INTO accounting_periods (period_start, period_end, status)
        VALUES (date_trunc('month', v_today)::date, (date_trunc('month', v_today) + interval '1 month - 1 day')::date, 'closed')
        ON CONFLICT (period_start, period_end) DO UPDATE SET status = 'closed';
      END IF;
      PERFORM record_outside_refund(v_customer, v_case.cents, v_case.paid_on, v_case.reference, v_case.reason, v_case.credit, v_case.sent_as,
        CASE v_case.request_key WHEN 'new' THEN 'smk-orl-x-' || md5(v_case.label || v_tag) ELSE v_case.request_key END);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a refund was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 3: $300 more comes in, dated before the rest. $40 is drawn from the picked newer check only, on a confirmed second use
  -- of the reference; then all that is left goes, to the cent.
  PERFORM create_prepay_check_splits(v_customer, 'SMK-RF4-' || v_tag, jsonb_build_array(jsonb_build_object('label', 'Chemicals', 'amount_cents', 30000)), v_admin, 'smk-orl-pp4-' || v_tag, 30000);
  UPDATE prepay_credits SET created_at = created_at - interval '2 days' WHERE customer_id = v_customer AND original_amount_cents = 30000;
  PERFORM record_outside_refund(v_customer, 4000, v_today, 'QuickBooks check 1042', 'smoke second payment', v_newer, v_admin, 'smk-orl-2-' || v_tag, true);
  SELECT format('customer %s, credits %s', c.prepay_balance_cents, (SELECT string_agg(balance_cents::text, ' ' ORDER BY original_amount_cents) FROM prepay_credits WHERE customer_id = v_customer))
    INTO v_got FROM customers c WHERE c.id = v_customer;
  IF v_got IS DISTINCT FROM 'customer 41000, credits 0 11000 30000' THEN RAISE EXCEPTION 'SMOKE_FAIL: after $40 more off the picked credit: %', v_got; END IF;
  PERFORM record_outside_refund(v_customer, 41000, v_today, 'last check', 'smoke closing', NULL, v_admin, 'smk-orl-3-' || v_tag);
  SELECT format('customer %s, credits %s', c.prepay_balance_cents, (SELECT string_agg(balance_cents::text, ' ' ORDER BY original_amount_cents) FROM prepay_credits WHERE customer_id = v_customer))
    INTO v_got FROM customers c WHERE c.id = v_customer;
  IF v_got IS DISTINCT FROM 'customer 0, credits 0 0 0' THEN RAISE EXCEPTION 'SMOKE_FAIL: after refunding all that was left: %', v_got; END IF;
  SELECT format('%s left', prepay_balance_cents) INTO v_got FROM customers WHERE id = v_other;
  IF v_got IS DISTINCT FROM '50000 left' THEN RAISE EXCEPTION 'SMOKE_FAIL: another customer''s prepay moved: %', v_got; END IF;

  FOR v_case IN SELECT * FROM (VALUES ('change'), ('delete')) AS c(label) LOOP
    v_err := NULL;
    BEGIN
      IF v_case.label = 'change' THEN UPDATE money_reversals SET amount_cents = 1 WHERE customer_id = v_customer;
      ELSE DELETE FROM money_reversal_lines WHERE prepay_credit_id = v_newer; END IF;
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE 'MONEY_REVERSAL_IMMUTABLE%' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a saved refund could be %d: %', v_case.label, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;

  -- The database lets signed-in users run it, and nobody signed out.
  IF has_function_privilege('anon', 'public.record_outside_refund'::regproc, 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.record_outside_refund'::regproc, 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: record_outside_refund is open to signed-out callers, or closed to signed-in users';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
