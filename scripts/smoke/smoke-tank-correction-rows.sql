-- ============================================================================
-- ROLLED-BACK smoke: a tank correction files each row by the saved row it names (#4649)
-- ----------------------------------------------------------------------------
-- Migration 20270504210000_tank_correction_keeps_saved_rows. Before it is applied the run ends with SMOKE_PREREQ.
--   S1  no login can execute either private function
--   S2  where there is a tank: an active admin reads it, and each saved row is shown once, under its own input_id
--   S3  where there is a tank whose jobs are all open: a correction that names a saved row it does not have is refused
-- The last line names every check that had nothing to test.
-- Every row, supplier, warehouse and stock amount is proven on a disposable database by
-- prove-field-tank-correction-rows-real-schema.mjs.
--
-- HOW TO RUN: execute this whole file as ONE statement, as the table owner. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so everything is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_tank uuid;
  v_revision uuid;
  v_read jsonb;
  v_input jsonb;
  v_error text;
  v_differ integer;
  v_s2 text := 'not checked (no tank)';
  v_s3 text := 'not checked (no tank on open jobs)';
  v_fails text := '';
BEGIN
  IF (SELECT count(*) FROM pg_proc p JOIN (VALUES
        ('public._field_load_store_inputs(uuid,uuid,jsonb)', '58bc451313caa78c565003e83d277b90'),
        ('public._field_load_public_json(uuid)', '7b8f0879cec594bf3e43684156bd47e5'),
        -- or as 20270504230000 leaves it: the same with one key added, leftover_is_current
        ('public._field_load_public_json(uuid)', 'c60e1de24a5fc0e3b9edfb8fe9978fe5')) AS pin(sig, body_md5)
      ON p.oid = to_regprocedure(pin.sig) AND md5(replace(p.prosrc, chr(13), '')) = pin.body_md5) <> 2 THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270504210000_tank_correction_keeps_saved_rows is not applied, or one of its functions changed since';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;

  -- S1
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['public._field_load_store_inputs(uuid,uuid,jsonb)', 'public._field_load_public_json(uuid)']) AS fn(sig),
               unnest(ARRAY['anon', 'authenticated', 'service_role']) AS login(name)
              WHERE has_function_privilege(login.name, fn.sig, 'EXECUTE')) THEN
    v_fails := v_fails || ' S1: a login can execute a private function;';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  -- S2 (a tank on an invoiced job is left out: until 20270504200000 nobody reads one)
  SELECT l.id INTO v_tank FROM public.field_loads l
   WHERE EXISTS (SELECT 1 FROM public.field_load_inputs i WHERE i.revision_id = l.current_revision_id)
     AND NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                      WHERE lj.load_id = l.id AND (j.invoice_id IS NOT NULL OR j.status = 'invoiced'))
   ORDER BY l.confirmed_at DESC LIMIT 1;
  IF v_tank IS NOT NULL THEN
    v_s2 := 'ok';
    v_read := public.get_field_load(v_tank);
    -- Row by row, both ways: what is shown against what is saved. A row left out, shown twice or under another's id is a difference.
    WITH shown AS (
      SELECT r ->> 'revision_id' AS revision, i ->> 'input_id' AS id, i ->> 'product_id' AS product, i ->> 'unit' AS unit, i ->> 'warehouse_id' AS warehouse,
             i ->> 'originating_job_chemical_id' AS line, i ->> 'substitute_for' AS substitute, trim_scale((i ->> 'amount')::numeric) AS amount,
             i ->> 'source_vendor_id' AS supplier, i ->> 'source_label' AS supplier_name, i ->> 'customer_supplied' AS customers_own,
             trim_scale((i ->> 'rate_per_acre')::numeric) AS rate, i ->> 'rate_unit' AS rate_unit,
             i ->> 'warehouse' AS warehouse_name, i ->> 'originating_job_id' AS job, i ->> 'product_name' AS product_name,
             trim_scale((i ->> 'stock_amount')::numeric) AS stock_amount, i ->> 'stock_unit' AS stock_unit, i ->> 'conversion_missing' AS uncounted
        FROM jsonb_array_elements(v_read -> 'revisions') r, jsonb_array_elements(r -> 'inputs') i
    ), kept AS (
      SELECT f.revision_id::text, f.id::text, f.product_id::text, f.input_unit, f.warehouse_id::text,
             f.originating_job_chemical_id::text, f.substitute_for::text, trim_scale(f.input_amount),
             f.source_vendor_id::text, CASE WHEN f.source_customer_supplied THEN '(customer)' ELSE f.source_vendor_name END,
             f.source_customer_supplied::text, trim_scale(f.rate_per_acre), f.rate_unit,
             f.stock_location, f.originating_job_id::text, f.product_name, trim_scale(f.stock_amount), f.stock_unit, f.conversion_missing::text
        FROM public.field_load_inputs f JOIN public.field_load_revisions r ON r.id = f.revision_id WHERE r.load_id = v_tank
    )
    SELECT (SELECT count(*) FROM (TABLE shown EXCEPT ALL TABLE kept) x) + (SELECT count(*) FROM (TABLE kept EXCEPT ALL TABLE shown) y) INTO v_differ;
    IF v_differ > 0 THEN
      v_fails := v_fails || format(' S2: %s rows shown and saved do not match;', v_differ);
    END IF;
  END IF;

  -- S3
  SELECT l.id, l.current_revision_id INTO v_tank, v_revision FROM public.field_loads l
   WHERE EXISTS (SELECT 1 FROM public.field_load_inputs i WHERE i.revision_id = l.current_revision_id)
     AND NOT EXISTS (SELECT 1 FROM public.field_load_jobs lj JOIN public.jobs j ON j.id = lj.job_id
                      WHERE lj.load_id = l.id AND (j.invoice_id IS NOT NULL OR j.status NOT IN ('scheduled', 'in_progress')
                             OR j.stock_path <> 'batch' OR j.deleted_at IS NOT NULL))
     AND NOT EXISTS (SELECT 1 FROM public.field_loads d WHERE d.carried_in_from_load_id = l.id)
   ORDER BY l.confirmed_at DESC LIMIT 1;
  IF v_tank IS NOT NULL THEN
    v_s3 := 'ok';
    SELECT jsonb_build_array(jsonb_build_object('product_id', i.product_id, 'amount', i.input_amount, 'unit', i.input_unit,
        'warehouse_id', i.warehouse_id, 'saved_input_id', gen_random_uuid())) INTO v_input
      FROM public.field_load_inputs i WHERE i.revision_id = v_revision LIMIT 1;
    BEGIN
      v_error := 'saved';
      v_read := public.correct_field_load(v_tank, v_revision, 'smoke', v_input, 'smoke-tank-rows-' || v_tank::text);
    EXCEPTION WHEN OTHERS THEN v_error := SQLERRM; END;
    IF v_error NOT LIKE 'FIELD_LOAD_CORRECTION_ROW_INVALID:%' THEN v_fails := v_fails || format(' S3 unknown saved row: %s;', v_error); END IF;
  END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK tank correction rows: S1 ok, S2 %, S3 %', v_s2, v_s3;
END;
$smoke$;
