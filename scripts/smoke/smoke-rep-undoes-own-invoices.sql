-- ============================================================================
-- SMOKE TEST (rolled back by design): a sales rep unposts and sends back only invoices under their own name
-- (migration 20270510100000_rep_undoes_own_invoices_only.sql).
-- ----------------------------------------------------------------------------
-- Run AFTER applying 20270510100000. Needs one active admin and one active sales rep; everything else is its own.
--   OWN      the rep unposts an invoice they are the salesperson on.
--   NOT OWN  unpost_invoice, unpost_invoice_group (one member not theirs) and transfer_invoice_to_job refuse
--            INVOICE_SCOPE_DENIED and change nothing, also when the rep made the invoice.
--   ADMIN    the admin unposts the same invoice.
--   QUOTES   the app roles cannot write quotes.season or quotes.created_at.
-- Ends in RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'. Any other error = FAIL.
-- ============================================================================
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_cust uuid; v_own uuid; v_other uuid; v_draft uuid;
  v_group uuid := gen_random_uuid(); v_sfx text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active = true ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: need an active admin and an active sales rep'; END IF;
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] RUO ' || v_sfx) RETURNING id INTO v_cust;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- own: the rep's. other and draft: made by the rep, now the admin's. g1/g2: a set with one of each.
  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by, salesman_id, invoice_group_id)
    VALUES ('[SMOKE] RUO-own-' || v_sfx, v_cust, 'field_application', 'draft', CURRENT_DATE, 10000, v_rep, v_rep, NULL) RETURNING id INTO v_own;
  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by, salesman_id, invoice_group_id)
    VALUES ('[SMOKE] RUO-other-' || v_sfx, v_cust, 'field_application', 'draft', CURRENT_DATE, 10000, v_rep, v_admin, NULL) RETURNING id INTO v_other;
  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by, salesman_id, invoice_group_id)
    VALUES ('[SMOKE] RUO-draft-' || v_sfx, v_cust, 'field_application', 'draft', CURRENT_DATE, 10000, v_rep, v_admin, NULL) RETURNING id INTO v_draft;
  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by, salesman_id, invoice_group_id)
    VALUES ('[SMOKE] RUO-g1-' || v_sfx, v_cust, 'field_application', 'draft', CURRENT_DATE, 10000, v_rep, v_rep, v_group);
  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, total_amount_cents, created_by, salesman_id, invoice_group_id)
    VALUES ('[SMOKE] RUO-g2-' || v_sfx, v_cust, 'field_application', 'draft', CURRENT_DATE, 10000, v_rep, v_admin, v_group);
  UPDATE invoices SET status = 'posted', posted_by = v_admin, posted_at = now()
   WHERE id IN (v_own, v_other) OR invoice_group_id = v_group;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM unpost_invoice(v_other, v_rep, '[SMOKE] ruo-no-1-' || v_sfx);
    RAISE EXCEPTION 'SMOKE_FAIL: unpost_invoice let a rep change an invoice that is not under their own name';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'SMOKE_FAIL%' THEN RAISE; END IF;
    IF SQLERRM NOT LIKE 'INVOICE_SCOPE_DENIED:%' THEN RAISE EXCEPTION 'SMOKE_FAIL: unpost_invoice wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM unpost_invoice_group(v_group, v_rep, '[SMOKE] ruo-no-2-' || v_sfx);
    RAISE EXCEPTION 'SMOKE_FAIL: unpost_invoice_group let a rep change an invoice that is not under their own name';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'SMOKE_FAIL%' THEN RAISE; END IF;
    IF SQLERRM NOT LIKE 'INVOICE_SCOPE_DENIED:%' THEN RAISE EXCEPTION 'SMOKE_FAIL: unpost_invoice_group wrong refusal: %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM transfer_invoice_to_job(v_draft, v_rep, '[SMOKE] ruo-no-3-' || v_sfx);
    RAISE EXCEPTION 'SMOKE_FAIL: transfer_invoice_to_job let a rep change an invoice that is not under their own name';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'SMOKE_FAIL%' THEN RAISE; END IF;
    IF SQLERRM NOT LIKE 'INVOICE_SCOPE_DENIED:%' THEN RAISE EXCEPTION 'SMOKE_FAIL: transfer_invoice_to_job wrong refusal: %', SQLERRM; END IF;
  END;
  IF (SELECT count(*) FROM invoices WHERE customer_id = v_cust AND status = 'posted') <> 4 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a refused call changed an invoice'; END IF;

  PERFORM unpost_invoice(v_own, v_rep, '[SMOKE] ruo-own-' || v_sfx);
  IF (SELECT status FROM invoices WHERE id = v_own) <> 'unposted' THEN RAISE EXCEPTION 'SMOKE_FAIL: a rep could not unpost their own invoice'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM unpost_invoice(v_other, v_admin, '[SMOKE] ruo-admin-' || v_sfx);
  IF (SELECT status FROM invoices WHERE id = v_other) <> 'unposted' THEN RAISE EXCEPTION 'SMOKE_FAIL: an admin could not unpost the invoice'; END IF;

  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['season', 'created_at']) c, unnest(ARRAY['INSERT', 'UPDATE']) p
              WHERE has_column_privilege(r, 'public.quotes', c, p)) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: an app role can write quotes.season or quotes.created_at'; END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
