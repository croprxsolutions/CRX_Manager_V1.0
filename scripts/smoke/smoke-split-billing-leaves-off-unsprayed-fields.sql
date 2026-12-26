-- ============================================================================
-- SMOKE TEST (rolled back by design): Split Billing leaves off a field filed at 0 acres — 20270503150000.
-- Run AFTER applying it; before, the first case fails. Ends in RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'.
-- Each job is completed through complete_job with the acres shown, one grower per field, then billed through
-- save_field_app_split_invoice with a chemical line and a fee:
--   1. Two growers, 30 acres and 0: only the first is billed. The second typed at 10 acres is refused by name.
--   2. Three growers, 20, 0 and 10: two are billed. Leaving off a sprayed field is still refused.
--   3. Two growers, 30 and 10: both are billed, to the cent as before this change.
--   4. Two growers on a finished job whose record kept no acres, 30 and 10 typed: every field is needed, as before.
-- In each case nothing is saved by a refusal, the same draft can be saved again, and its amounts add up to the lines.
-- This chain consumes invoice numbers even on rollback: they come from a sequence.
-- ============================================================================
DO $smoke$
DECLARE
  v_sfx text := substr(gen_random_uuid()::text, 1, 8);
  v_admin uuid; v_prod uuid := gen_random_uuid(); v_job uuid; v_set uuid; v_res jsonb; v_case record; v_i int; v_said text; v_want text; v_err text;
  v_cust uuid[]; v_field uuid[]; v_all jsonb; v_billed jsonb; v_lines jsonb; v_acres jsonb;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: no admin'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  -- A product is born pricing-free, so price it through the governed preview/apply path: cost $5.00, every tier $15.00.
  INSERT INTO products (id, product_name, product_form, inventory_unit, unit_size, rate_unit)
    VALUES (v_prod, '[SMOKE] SUF ' || v_sfx, 'liquid', 'Gal', 'Gal', 'Gal');
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object('product_id', v_prod, 'row_version', 1, 'pricing_mode', 'price_driven',
    'new_cost', '5.00', 'tier1_price', '15.00', 'tier2_price', '15.00', 'tier3_price', '15.00')), v_admin, 'smoke-suf-pp' || v_sfx);
  IF v_res->>'status' IS DISTINCT FROM 'previewed' OR (v_res->>'apply_allowed')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'SMOKE_SETUP: product pricing preview: %', v_res; END IF;
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smoke-suf-pa' || v_sfx);
  IF NOT EXISTS (SELECT 1 FROM products WHERE id = v_prod AND is_active AND current_cost = 5 AND tier1_price = 15 AND tier2_price = 15 AND tier3_price = 15) THEN
    RAISE EXCEPTION 'SMOKE_SETUP: the product is not priced';
  END IF;
  SET LOCAL session_replication_role = replica;
  INSERT INTO inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order) VALUES (v_prod, 'Main Warehouse', 'Gal', 1000, 0, 0);
  INSERT INTO app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';
  FOR v_i IN 1..3 LOOP
    v_cust[v_i] := gen_random_uuid(); v_field[v_i] := gen_random_uuid();
    INSERT INTO customers (id, farm_name, assigned_tier) VALUES (v_cust[v_i], '[SMOKE] SUF ' || v_i || ' ' || v_sfx, 1);
    INSERT INTO fields (id, customer_id, field_name, total_acres) VALUES (v_field[v_i], v_cust[v_i], 'Field ' || v_i, 40);
    INSERT INTO field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES (v_field[v_i], v_cust[v_i], 100, true);
  END LOOP;
  SET LOCAL session_replication_role = origin;
  -- 3 Gal at $15.01 and a $100.01 fee: 14504 cents in all, so every split has odd cents to place.
  v_lines := jsonb_build_array(
    jsonb_build_object('line_kind', 'chemical', 'product_id', v_prod, 'description', '[SMOKE] SUF', 'source_quantity', 3, 'rate_unit', 'gal', 'manual_override', true, 'source_unit_price_cents', 1501),
    jsonb_build_object('line_kind', 'flat_fee', 'description', '[SMOKE] SUF fee', 'source_flat_cents', 10001));

  -- No two growers get equal parts: an even split places its odd cent by the grower's id, which is random here.
  FOR v_case IN SELECT * FROM (VALUES
      (1, 2, ARRAY[30, 0]::numeric[],     '1:14504'),
      (2, 3, ARRAY[20, 0, 10]::numeric[], '1:9669, 3:4835'),
      (3, 2, ARRAY[30, 10]::numeric[],    '1:10878, 2:3626'),
      (4, 2, NULL::numeric[],             '1:10878, 2:3626')) c(no, growers, filed, want) ORDER BY no LOOP
    v_job := gen_random_uuid();
    SET LOCAL session_replication_role = replica;
    INSERT INTO jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by)
      VALUES (v_job, '[SMOKE] SUF-' || v_case.no || ' ' || v_sfx, v_cust[1], v_today, CASE WHEN v_case.filed IS NULL THEN 'completed' ELSE 'in_progress' END, 40 * v_case.growers, 'at_completion', v_admin);
    INSERT INTO job_fields (job_id, field_id, acres_to_treat, sort_order) SELECT v_job, v_field[g], 40, g FROM generate_series(1, v_case.growers) g;
    INSERT INTO job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied) VALUES (v_job, v_prod, 20, 'Gal', 1500, 500, 0, false);
    SET LOCAL session_replication_role = origin;
    IF v_case.filed IS NOT NULL THEN
      SELECT jsonb_agg(jsonb_build_object('field_id', v_field[g], 'acres_applied', v_case.filed[g]::text)) INTO v_acres FROM generate_series(1, v_case.growers) g;
      PERFORM complete_job(v_job, jsonb_build_object('sprayed_on', v_today, 'field_acres', v_acres), v_admin, 'smoke-suf-c' || v_case.no || v_sfx);
    ELSIF _job_field_sprayed_20270418(v_job, v_field[1]) IS NOT NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: job 4 has a record with acres';
    END IF;
    SELECT jsonb_agg(jsonb_build_object('field_id', v_field[g], 'applied_acres', COALESCE(NULLIF(v_case.filed[g], 0), 50 - 20 * g))),
           jsonb_agg(jsonb_build_object('field_id', v_field[g], 'applied_acres', COALESCE(v_case.filed[g], 50 - 20 * g))) FILTER (WHERE COALESCE(v_case.filed[g], 1) > 0)
      INTO v_all, v_billed FROM generate_series(1, v_case.growers) g;

    -- What must be refused: the whole job when one of its fields is at 0, and a split without one of its sprayed fields.
    FOR v_i IN 1..2 LOOP
      CONTINUE WHEN v_i = 1 AND v_all = v_billed OR v_i = 2 AND jsonb_array_length(v_billed) = 1;
      BEGIN
        PERFORM save_field_app_split_invoice(NULL, v_job, jsonb_build_object('invoice_date', v_today), CASE v_i WHEN 1 THEN v_all ELSE v_billed - (-1) END, v_lines, v_admin, NULL, 'smoke-suf-r' || v_case.no || v_i || v_sfx);
        v_err := 'accepted';
      EXCEPTION WHEN invalid_parameter_value THEN v_err := SQLERRM;
      END;
      v_want := CASE v_i WHEN 1 THEN 'SPLIT_FIELD_NOT_SPRAYED: this job''s spray record has 0 acres for Field 2%, so it is not billed.%Nothing was saved.' ELSE 'SPLIT_JOB_FIELDS_INCOMPLETE:%' END;
      IF v_err NOT LIKE v_want THEN RAISE EXCEPTION 'SMOKE_FAIL: job %, refusal %: %', v_case.no, v_i, v_err; END IF;
      IF EXISTS (SELECT 1 FROM field_app_billing_sets WHERE source_job_id = v_job) OR (SELECT status FROM jobs WHERE id = v_job) <> 'completed' THEN
        RAISE EXCEPTION 'SMOKE_FAIL: job %, a refused split left something behind', v_case.no;
      END IF;
    END LOOP;

    v_set := NULL;
    FOR v_i IN 1..2 LOOP
      BEGIN
        v_res := save_field_app_split_invoice(v_set, v_job, jsonb_build_object('invoice_date', v_today, 'header_notes', '[SMOKE] save ' || v_i), v_billed, v_lines, v_admin, NULL, 'smoke-suf-s' || v_case.no || v_i || v_sfx);
      EXCEPTION WHEN invalid_parameter_value THEN RAISE EXCEPTION 'SMOKE_FAIL: job %, save %: %', v_case.no, v_i, SQLERRM;
      END;
      v_set := (v_res->>'billing_set_id')::uuid;
      SELECT string_agg(array_position(v_cust, i.customer_id) || ':' || i.total_amount_cents, ', ' ORDER BY array_position(v_cust, i.customer_id)) INTO v_said
        FROM invoices i WHERE i.field_app_billing_set_id = v_set AND i.deleted_at IS NULL AND i.status = 'draft';
      IF v_said IS DISTINCT FROM v_case.want THEN RAISE EXCEPTION 'SMOKE_FAIL: job %, save % billed %, expected %', v_case.no, v_i, v_said, v_case.want; END IF;
    END LOOP;
    IF (SELECT status FROM jobs WHERE id = v_job) <> 'invoiced' THEN RAISE EXCEPTION 'SMOKE_FAIL: job % is not marked invoiced', v_case.no; END IF;
    IF v_case.filed[2] = 0 AND EXISTS (SELECT 1 FROM field_app_locations l JOIN invoices i ON i.invoice_group_id = l.invoice_group_id WHERE i.field_app_billing_set_id = v_set AND l.field_id = v_field[2]) THEN
      RAISE EXCEPTION 'SMOKE_FAIL: job %, the field at 0 acres is on the invoice', v_case.no;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
