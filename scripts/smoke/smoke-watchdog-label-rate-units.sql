-- ============================================================================
-- ROLLED-BACK smoke: Watchdog's over-label flag across units and split lines
-- ----------------------------------------------------------------------------
-- Migration 20270502190000_watchdog_label_rate_units. Before it is applied the run ends with SMOKE_PREREQ.
--   S1  a dry line in ounces over a maximum in pounds is flagged; exactly at the maximum it is not
--   S2  a liquid line in ounces over a maximum in pints is flagged
--   S3  two lines of one product, each under a quart maximum and over it together, are both flagged
--   S4  weight against a volume maximum is not flagged
--   S5  the retry key: the same request returns its first answer without a new sweep; other arguments are refused
--   S6  role anon cannot run the sweep
-- Every sweep is for one invented job, so no other job's flags are touched.
-- NOT POSSIBLE HERE: the old function's answers, and the comparison with the screen's code; both are in
-- prove-watchdog-label-rate-units-local.mjs on a disposable database.
--
-- HOW TO RUN: execute this whole file as ONE statement, as the table owner. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so everything is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_tag text := substr(md5(random()::text), 1, 8);
  v_customer uuid;
  v_dry uuid;
  v_pint uuid;
  v_quart uuid;
  v_job uuid;
  v_over uuid;
  v_exact uuid;
  v_liquid uuid;
  v_weight uuid;
  v_split uuid[];
  v_key text := 'refresh_watchdog_flags:' || gen_random_uuid();
  v_first jsonb;
  v_flagged uuid[];
  v_fails text := '';
BEGIN
  IF to_regprocedure('public.refresh_watchdog_flags(uuid,numeric,numeric,text)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270502190000_watchdog_label_rate_units is not applied';
  END IF;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  INSERT INTO customers (farm_name) VALUES ('[SMOKE] watchdog units ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, sku, product_form, inventory_unit, category, max_label_rate, max_label_rate_unit)
    VALUES ('[SMOKE] dry ' || v_tag, 'SMK-D-' || v_tag, 'dry', 'Lb', 'Herbicide', 2, 'lb/A') RETURNING id INTO v_dry;
  INSERT INTO products (product_name, sku, product_form, inventory_unit, category, max_label_rate, max_label_rate_unit)
    VALUES ('[SMOKE] pint ' || v_tag, 'SMK-P-' || v_tag, 'liquid', 'Gal', 'Herbicide', 2, 'pt/A') RETURNING id INTO v_pint;
  INSERT INTO products (product_name, sku, product_form, inventory_unit, category, max_label_rate, max_label_rate_unit)
    VALUES ('[SMOKE] quart ' || v_tag, 'SMK-Q-' || v_tag, 'liquid', 'Gal', 'Herbicide', 1, 'qt/A') RETURNING id INTO v_quart;

  -- Three jobs, so the exact-maximum and weight-against-volume lines never add up with the over ones.
  INSERT INTO jobs (job_number, customer_id, job_date, status) VALUES ('SMK-' || v_tag || '-1', v_customer, current_date, 'scheduled') RETURNING id INTO v_job;
  INSERT INTO job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit) VALUES (v_job, v_dry, 0, 'Lb', 32, 'Dry oz') RETURNING id INTO v_exact;
  INSERT INTO job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit) VALUES (v_job, v_pint, 0, 'Gal', 400, 'Dry oz') RETURNING id INTO v_weight;
  UPDATE jobs SET status = 'in_progress' WHERE id = v_job;
  UPDATE jobs SET status = 'completed' WHERE id = v_job;
  PERFORM refresh_watchdog_flags(p_job_id => v_job);
  IF EXISTS (SELECT 1 FROM watchdog_flags WHERE entity_id IN (v_exact, v_weight)) THEN
    v_fails := v_fails || ' S1/S4: a rate at the maximum, or weight against volume, was flagged;';
  END IF;

  INSERT INTO jobs (job_number, customer_id, job_date, status) VALUES ('SMK-' || v_tag || '-2', v_customer, current_date, 'scheduled') RETURNING id INTO v_job;
  INSERT INTO job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit) VALUES (v_job, v_dry, 0, 'Lb', 40, 'Dry oz') RETURNING id INTO v_over;
  INSERT INTO job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit) VALUES (v_job, v_pint, 0, 'Gal', 40, 'oz') RETURNING id INTO v_liquid;
  WITH l AS (
    INSERT INTO job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit)
    VALUES (v_job, v_quart, 0, 'Gal', 24, 'oz'), (v_job, v_quart, 0, 'Gal', 1.5, 'Pt') RETURNING id
  ) SELECT array_agg(id) INTO v_split FROM l;
  UPDATE jobs SET status = 'in_progress' WHERE id = v_job;
  UPDATE jobs SET status = 'completed' WHERE id = v_job;
  v_first := refresh_watchdog_flags(p_job_id => v_job, p_idempotency_key => v_key);
  SELECT array_agg(entity_id) INTO v_flagged FROM watchdog_flags
   WHERE job_id = v_job AND flag_type = 'rate_over_label' AND severity = 'warning' AND detail ->> 'flag_reason' = 'label_max';
  IF NOT COALESCE(v_over = ANY (v_flagged), false) THEN v_fails := v_fails || ' S1: 40 Dry oz against 2 lb/A was not flagged;'; END IF;
  IF NOT COALESCE(v_liquid = ANY (v_flagged), false) THEN v_fails := v_fails || ' S2: 40 oz against 2 pt/A was not flagged;'; END IF;
  IF (SELECT count(*) FROM watchdog_flags WHERE entity_id = ANY (v_split) AND (detail ->> 'combined_rate')::numeric = 1.5) <> 2 THEN
    v_fails := v_fails || ' S3: 24 oz plus 1.5 pt against 1 qt/A was not flagged on both lines at 1.5;';
  END IF;

  -- S5: the line is lowered, so a real sweep would drop its flag.
  UPDATE job_chemicals SET rate_per_acre = 1 WHERE id = v_over;
  IF refresh_watchdog_flags(p_job_id => v_job, p_idempotency_key => v_key) IS DISTINCT FROM v_first
     OR NOT EXISTS (SELECT 1 FROM watchdog_flags WHERE entity_id = v_over) THEN
    v_fails := v_fails || ' S5: the repeat did not return the first answer, or swept again;';
  END IF;
  BEGIN
    PERFORM refresh_watchdog_flags(p_job_id => v_job, p_rate_fallback_multiple => 4, p_idempotency_key => v_key);
    v_fails := v_fails || ' S5: other arguments with the same key were accepted;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'IDEMPOTENCY_INTENT_MISMATCH%' THEN v_fails := v_fails || format(' S5: %s;', SQLERRM); END IF;
  END;

  -- S6
  IF has_function_privilege('anon', 'public.refresh_watchdog_flags(uuid,numeric,numeric,text)', 'EXECUTE') THEN
    v_fails := v_fails || ' S6: anon may run the sweep;';
  END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK watchdog label rate units: units, split lines, exact maximum and retry key hold';
END
$smoke$;
