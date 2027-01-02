-- ============================================================================
-- SMOKE TEST (rolled back by design): a field invoice made from a job carries the date sprayed — 20270504120000.
-- Run AFTER applying it; before, the first check fails. Ends in RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'.
-- Through the real actions, on jobs planned 3 days ago and completed through complete_job as sprayed yesterday:
--   1. Transfer to Invoice stores the date sprayed. Grower B's field was filed at 0 acres: only A is billed, for 30 of 80 acres.
--   2. The split save stores it on both growers' invoices, and again when the same draft is saved a second time.
-- Then on rows written directly, for what no screen does:
--   3. A draft stores the completion record's date, on insert and when the planned date is written again.
--   4. An unrelated update leaves the date alone, and the amounts are untouched.
--      A plain save that names only invoice_type does not move an older draft either.
--   5. A job with no completion record keeps the date sent; so do an invoice with no job and another invoice type.
--   6. The record that kept the sprayed acres wins over an older one without them, and an unposted draft follows too.
-- Invoice numbers come from a sequence, so this chain skips some even on rollback. Record numbers are not used up.
-- ============================================================================
DO $smoke$
DECLARE
  v_sfx text := substr(gen_random_uuid()::text, 1, 8);
  v_admin uuid; v_cust uuid; v_job uuid; v_bare uuid; v_inv uuid; v_got date;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_planned date; v_sprayed date;
  v_cust_b uuid; v_field uuid := gen_random_uuid(); v_field_b uuid := gen_random_uuid(); v_prod uuid := gen_random_uuid(); v_real uuid; v_n int; v_res jsonb; v_said text;
BEGIN
  v_planned := v_today - 3;
  v_sprayed := v_today - 1;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: no admin'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] FID ' || v_sfx) RETURNING id INTO v_cust;
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] FID other ' || v_sfx) RETURNING id INTO v_cust_b;

  -- ── The real billing actions ──────────────────────────────────────────────
  -- A product is born pricing-free, so price it through the governed preview/apply path: cost $5.00, every tier $15.00.
  INSERT INTO products (id, product_name, product_form, inventory_unit, unit_size, rate_unit)
    VALUES (v_prod, '[SMOKE] FID ' || v_sfx, 'liquid', 'Gal', 'Gal', 'Gal');
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object('product_id', v_prod, 'row_version', 1, 'pricing_mode', 'price_driven',
    'new_cost', '5.00', 'tier1_price', '15.00', 'tier2_price', '15.00', 'tier3_price', '15.00')), v_admin, 'smoke-fid-pp' || v_sfx);
  IF v_res->>'status' IS DISTINCT FROM 'previewed' OR (v_res->>'apply_allowed')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'SMOKE_SETUP: product pricing preview: %', v_res; END IF;
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smoke-fid-pa' || v_sfx);
  IF NOT EXISTS (SELECT 1 FROM products WHERE id = v_prod AND is_active AND current_cost = 5 AND tier1_price = 15 AND tier2_price = 15 AND tier3_price = 15) THEN
    RAISE EXCEPTION 'SMOKE_SETUP: the product is not priced';
  END IF;
  SET LOCAL session_replication_role = replica;
  INSERT INTO fields (id, customer_id, field_name, total_acres) VALUES (v_field, v_cust, '[SMOKE] FID A', 40), (v_field_b, v_cust_b, '[SMOKE] FID B', 40);
  INSERT INTO field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES (v_field, v_cust, 100, true), (v_field_b, v_cust_b, 100, true);
  INSERT INTO inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES (v_prod, 'Main Warehouse', 'Gal', 1000, 0, 0);
  INSERT INTO app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';
  SET LOCAL session_replication_role = origin;
  -- Since 20270508160000 a job bills the list price of the day it was sprayed, so the price is dated before then.
  SET LOCAL session_replication_role = replica;
  UPDATE cost_history SET changed_at = changed_at - interval '1 year' WHERE product_id = v_prod;
  SET LOCAL session_replication_role = origin;
  FOR v_n IN 1..2 LOOP
    v_real := gen_random_uuid();
    SET LOCAL session_replication_role = replica;
    INSERT INTO jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by)
      VALUES (v_real, '[SMOKE] FID-R' || v_n || ' ' || v_sfx, v_cust, v_planned, 'in_progress', 80, 'at_completion', v_admin);
    INSERT INTO job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (v_real, v_field, 40, 0), (v_real, v_field_b, 40, 1);
    INSERT INTO job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied) VALUES (v_real, v_prod, 20, 'Gal', 1500, 500, 0, false);
    SET LOCAL session_replication_role = origin;
    v_res := complete_job(v_real, jsonb_build_object('actual_start_time', (v_sprayed + time '12:00') AT TIME ZONE 'America/Chicago', 'field_acres', jsonb_build_array(
      jsonb_build_object('field_id', v_field, 'acres_applied', '30'), jsonb_build_object('field_id', v_field_b, 'acres_applied', CASE v_n WHEN 1 THEN '0' ELSE '10' END))), v_admin, 'smoke-fid-c' || v_n || v_sfx);
    IF (SELECT application_date FROM application_records WHERE source_id = v_real) IS DISTINCT FROM v_sprayed THEN RAISE EXCEPTION 'SMOKE_SETUP: the job is not filed under the day sprayed'; END IF;

    IF v_n = 1 THEN
      v_res := transfer_job_to_invoice(v_real, v_admin, 'smoke-fid-t' || v_sfx);
      SELECT string_agg(i.customer_id || ' ' || i.total_amount_cents, ', ') INTO v_said FROM invoices i WHERE i.job_id = v_real;
      -- 30 of 80 planned acres: 7.5 of 20 Gal at $15.00.
      IF v_said IS DISTINCT FROM v_cust || ' 11250' THEN RAISE EXCEPTION 'SMOKE_FAIL: Transfer to Invoice billed %', v_said; END IF;
      SELECT application_date INTO v_got FROM invoices WHERE job_id = v_real;
      IF v_got IS DISTINCT FROM v_sprayed THEN RAISE EXCEPTION 'SMOKE_FAIL: the new draft says %, sprayed %', v_got, v_sprayed; END IF;
      CONTINUE;
    END IF;
    v_inv := NULL;
    FOR v_n IN 1..2 LOOP
      v_res := save_field_app_split_invoice(v_inv, v_real, jsonb_build_object('invoice_date', v_today, 'header_notes', '[SMOKE] save ' || v_n, 'left_off_ok', jsonb_build_array(v_prod || ':10Gal')),
        jsonb_build_array(jsonb_build_object('field_id', v_field, 'applied_acres', 30), jsonb_build_object('field_id', v_field_b, 'applied_acres', 10)),
        jsonb_build_array(jsonb_build_object('line_kind', 'flat_fee', 'description', '[SMOKE] FID fee', 'source_flat_cents', 10001)), v_admin, NULL, 'smoke-fid-s' || v_n || v_sfx);
      v_inv := (v_res->>'billing_set_id')::uuid;
      SELECT string_agg(i.application_date || ' ' || i.total_amount_cents, ', ' ORDER BY i.total_amount_cents DESC) INTO v_said
        FROM invoices i WHERE i.field_app_billing_set_id = v_inv AND i.deleted_at IS NULL AND i.status = 'draft';
      IF v_said IS DISTINCT FROM v_sprayed || ' 7501, ' || v_sprayed || ' 2500' THEN RAISE EXCEPTION 'SMOKE_FAIL: split save % stored %', v_n, v_said; END IF;
    END LOOP;
  END LOOP;

  -- ── Rows written directly ─────────────────────────────────────────────────
  INSERT INTO jobs (job_number, customer_id, job_date, status) VALUES ('[SMOKE] FID-A ' || v_sfx, v_cust, v_planned, 'scheduled') RETURNING id INTO v_job;
  INSERT INTO jobs (job_number, customer_id, job_date, status) VALUES ('[SMOKE] FID-B ' || v_sfx, v_cust, v_planned, 'scheduled') RETURNING id INTO v_bare;
  INSERT INTO application_records (record_number, source_type, source_id, customer_id, application_date, product_data)
    VALUES ('[SMOKE] FID ' || v_sfx, 'job', v_job, v_cust, v_sprayed, '[]'::jsonb);

  INSERT INTO invoices (invoice_number, customer_id, invoice_type, status, invoice_date, application_date, job_id, season, created_by)
    VALUES ('[SMOKE] FID-1 ' || v_sfx, v_cust, 'field_application', 'draft', v_today, v_planned, v_job, compute_season(v_today), v_admin)
    RETURNING id, application_date INTO v_inv, v_got;
  IF v_got IS DISTINCT FROM v_sprayed THEN RAISE EXCEPTION 'SMOKE_FAIL: a draft written directly says %, sprayed %', v_got, v_sprayed; END IF;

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
