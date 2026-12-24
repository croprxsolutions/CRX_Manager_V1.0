-- ============================================================================
-- SMOKE TEST (rolled back by design): a field invoice made from a job carries the date sprayed — 20270502210000.
-- Run AFTER applying it; before, the first check fails. Ends in RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'.
--   1. A draft inserted with the job's planned date stores the completion record's date.
--   2. Writing the planned date again (what the split save does) keeps the date sprayed.
--   3. An unrelated update leaves the date alone, and the amounts are untouched.
--      A plain save that names only invoice_type does not move an older draft either.
--   4. A job with no completion record keeps the date sent; so do an invoice with no job and another invoice type.
--   5. The record that kept the sprayed acres wins over an older one without them, and an unposted draft follows too.
-- The real Transfer to Invoice is driven by scripts/local-app/e2e/office-complete-sprayed-acres.spec.ts.
-- ============================================================================
DO $smoke$
DECLARE
  v_sfx text := substr(gen_random_uuid()::text, 1, 8);
  v_admin uuid; v_cust uuid; v_job uuid; v_bare uuid; v_inv uuid; v_got date;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_planned date; v_sprayed date;
BEGIN
  v_planned := v_today - 3;
  v_sprayed := v_today - 1;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: no admin'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] FID ' || v_sfx) RETURNING id INTO v_cust;
  INSERT INTO jobs (job_number, customer_id, job_date, status) VALUES ('[SMOKE] FID-A ' || v_sfx, v_cust, v_planned, 'scheduled') RETURNING id INTO v_job;
  INSERT INTO jobs (job_number, customer_id, job_date, status) VALUES ('[SMOKE] FID-B ' || v_sfx, v_cust, v_planned, 'scheduled') RETURNING id INTO v_bare;
  INSERT INTO application_records (record_number, source_type, source_id, customer_id, application_date, product_data)
    VALUES ('[SMOKE] FID ' || v_sfx, 'job', v_job, v_cust, v_sprayed, '[]'::jsonb);

  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, application_date, job_id, season, created_by)
    VALUES ('[SMOKE] FID-1 ' || v_sfx, v_cust, 'field_application', 'draft', v_today, v_planned, v_job, compute_season(v_today), v_admin)
    RETURNING id, application_date INTO v_inv, v_got;
  IF v_got IS DISTINCT FROM v_sprayed THEN RAISE EXCEPTION 'SMOKE_FAIL: the new draft says %, sprayed %', v_got, v_sprayed; END IF;

  UPDATE invoices SET application_date = v_planned, job_id = v_job WHERE id = v_inv RETURNING application_date INTO v_got;
  IF v_got IS DISTINCT FROM v_sprayed THEN RAISE EXCEPTION 'SMOKE_FAIL: saving again says %, sprayed %', v_got, v_sprayed; END IF;

  UPDATE invoices SET header_notes = '[SMOKE]' WHERE id = v_inv RETURNING application_date INTO v_got;
  IF v_got IS DISTINCT FROM v_sprayed OR EXISTS (SELECT 1 FROM invoices WHERE id = v_inv AND total_amount_cents <> 0) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: an unrelated update moved the date or an amount';
  END IF;

  UPDATE invoices SET status = 'unposted' WHERE id = v_inv;
  INSERT INTO application_records (record_number, source_type, source_id, customer_id, application_date, product_data, sprayed_revision, planned_acres)
    VALUES ('[SMOKE] FID-S ' || v_sfx, 'job', v_job, v_cust, v_today - 2, '[]'::jsonb, 1, 0);
  UPDATE invoices SET invoice_type = 'field_application' WHERE id = v_inv RETURNING application_date INTO v_got;
  IF v_got IS DISTINCT FROM v_sprayed THEN RAISE EXCEPTION 'SMOKE_FAIL: a plain save moved the date to %', v_got; END IF;
  UPDATE invoices SET application_date = v_planned WHERE id = v_inv RETURNING application_date INTO v_got;
  IF v_got IS DISTINCT FROM v_today - 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: the record with sprayed acres did not win: %', v_got; END IF;

  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, application_date, job_id, season, created_by)
    VALUES ('[SMOKE] FID-2 ' || v_sfx, v_cust, 'field_application', 'draft', v_today, v_planned, v_bare, compute_season(v_today), v_admin)
    RETURNING application_date INTO v_got;
  IF v_got IS DISTINCT FROM v_planned THEN RAISE EXCEPTION 'SMOKE_FAIL: a job without a spray record says %', v_got; END IF;

  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, application_date, season, created_by)
    VALUES ('[SMOKE] FID-3 ' || v_sfx, v_cust, 'field_application', 'draft', v_today, v_planned, compute_season(v_today), v_admin)
    RETURNING application_date INTO v_got;
  IF v_got IS DISTINCT FROM v_planned THEN RAISE EXCEPTION 'SMOKE_FAIL: an invoice without a job says %', v_got; END IF;

  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, application_date, job_id, season, created_by)
    VALUES ('[SMOKE] FID-4 ' || v_sfx, v_cust, 'chemical_sale', 'draft', v_today, v_planned, v_job, compute_season(v_today), v_admin)
    RETURNING application_date INTO v_got;
  IF v_got IS DISTINCT FROM v_planned THEN RAISE EXCEPTION 'SMOKE_FAIL: a chemical sale says %', v_got; END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
