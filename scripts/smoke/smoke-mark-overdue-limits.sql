-- The nightly job marks an invoice overdue only when it is posted, past its due date and still owes money. Everything rolls back.
--   1. Due yesterday and owing $100: marked, counted, and written to the money log once. Running it again marks nothing.
--   2. Left alone: due today, a draft, a deleted one, one already settled in full, and a credit memo.
--   3. Only the nightly job may run it, not a signed-in user.
DO $smoke$
DECLARE
  v_admin uuid; v_customer uuid; v_id uuid; v_ids uuid[] := '{}'; v_case record; v_got text; v_n int; v_again int;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Overdue ' || v_tag) RETURNING id INTO v_customer;
  PERFORM mark_overdue_invoices();  -- anything already waiting is marked first, so the count below is only ours

  FOR v_case IN
    SELECT * FROM (VALUES
      ('due yesterday', 'chemical_sale', 10000, -1), ('due today', 'chemical_sale', 10000, 0), ('draft', 'chemical_sale', 10000, -1),
      ('deleted', 'chemical_sale', 10000, -1), ('settled', 'chemical_sale', 0, -1), ('credit memo', 'credit_memo', -10000, -1)
    ) AS c(label, kind, cents, due_in)
  LOOP
    INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, due_date, total_amount_cents, created_by, salesman_id)
    VALUES ('[SMOKE] OD ' || v_case.label || ' ' || v_tag, v_customer, v_case.kind, 'draft', CURRENT_DATE - 1, CURRENT_DATE + v_case.due_in, v_case.cents, v_admin, v_admin)
    RETURNING id INTO v_id;
    v_ids := v_ids || v_id;
    IF v_case.label <> 'draft' THEN UPDATE invoices SET status = 'posted', posted_by = v_admin, posted_at = now() WHERE id = v_id; END IF;
    IF v_case.label = 'deleted' THEN UPDATE invoices SET deleted_at = now() WHERE id = v_id; END IF;
  END LOOP;

  v_n := (mark_overdue_invoices()->>'invoices_marked_overdue')::int;
  v_again := (mark_overdue_invoices()->>'invoices_marked_overdue')::int;
  SELECT string_agg(i.status, ', ' ORDER BY array_position(v_ids, i.id)) INTO v_got FROM invoices i WHERE i.id = ANY (v_ids);
  IF v_got IS DISTINCT FROM 'overdue, posted, draft, posted, posted, posted' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: due yesterday, due today, draft, deleted, settled, credit memo ended as: %', v_got;
  END IF;
  IF (v_n, v_again) IS DISTINCT FROM (1, 0) THEN RAISE EXCEPTION 'SMOKE_FAIL: the job counted % then %, expected 1 then 0', v_n, v_again; END IF;
  SELECT count(*) INTO v_n FROM financial_audit_log WHERE operation_type = 'invoice_marked_overdue' AND entity_id = ANY (v_ids);
  IF v_n <> 1 THEN RAISE EXCEPTION 'SMOKE_FAIL: % overdue entries in the money log, expected 1', v_n; END IF;

  IF has_function_privilege('authenticated', 'public.mark_overdue_invoices()', 'EXECUTE') OR has_function_privilege('anon', 'public.mark_overdue_invoices()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.mark_overdue_invoices()', 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: someone other than the nightly job may mark invoices overdue, or the job may not';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
