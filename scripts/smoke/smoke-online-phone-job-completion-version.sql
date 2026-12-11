-- #3271. Run only against the disposable local database. This chain consumes sequences even on rollback.
DO $smoke$
DECLARE
  v_crew uuid := gen_random_uuid();
  v_customer uuid := gen_random_uuid();
  v_field uuid := gen_random_uuid();
  v_product uuid := gen_random_uuid();
  v_stale uuid := gen_random_uuid();
  v_online uuid := gen_random_uuid();
  v_offline uuid := gen_random_uuid();
  v_initial timestamptz := now() - interval '2 minutes' + interval '123 microseconds';
  v_stale_version text;
  v_current_version text;
  v_offline_version timestamptz;
  v_stale_payload jsonb;
  v_current_payload jsonb;
  v_key text := gen_random_uuid()::text;
  v_action uuid := gen_random_uuid();
  v_result jsonb;
  v_receipt jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_crew, v_crew::text || '@fixture.example.test');
  INSERT INTO public.profiles (id, email, full_name, role, is_active)
    VALUES (v_crew, v_crew::text || '@fixture.example.test', 'Invented smoke applicator', 'applicator', true);
  INSERT INTO public.customers (id, farm_name) VALUES (v_customer, 'Invented phone completion farm');
  INSERT INTO public.fields (id, customer_id, field_name, total_acres)
    VALUES (v_field, v_customer, 'Invented phone completion field', 100);
  INSERT INTO public.products (id, product_name, sku, product_form, inventory_unit, unit_size, rate_unit, container_unit,
    rate_per_acre, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
  VALUES (v_product, 'Invented phone completion chemical', v_product::text, 'liquid', 'Gal', 'Gal', 'Gal', 'Gal',
    1, 5, 15, 15, 15, 1, true);
  INSERT INTO public.inventory (product_id, location, unit_size, quantity_available, quantity_prebooked, quantity_on_order)
    VALUES (v_product, 'Main Warehouse', 'Gal', 1000, 0, 0);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, applicator_id, total_acres, stock_path, updated_at)
    SELECT target, 'PHONE-PROOF-' || target::text, v_customer, current_date, 'in_progress', v_crew, 80, 'at_completion', v_initial
    FROM unnest(ARRAY[v_stale, v_online, v_offline]) AS target;
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order)
    SELECT target, v_field, 80, 0 FROM unnest(ARRAY[v_stale, v_online, v_offline]) AS target;
  INSERT INTO public.job_location_dispatches (job_id, job_field_id, applicator_id, dispatch_status)
    SELECT job_id, id, v_crew, 'dispatched' FROM public.job_fields WHERE job_id IN (v_stale, v_online);
  INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, rate_per_acre, rate_unit,
    price_per_unit_cents, cost_per_unit_cents, sort_order, customer_supplied, warehouse)
    SELECT target, v_product, 80, 'Gal', 1, 'Gal', 1500, 500, 0, false, 'Main Warehouse'
    FROM unnest(ARRAY[v_stale, v_online, v_offline]) AS target;
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_crew, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_crew::text, true);
  SET LOCAL ROLE authenticated;
  SELECT row->>'job_updated_at' INTO STRICT v_stale_version
    FROM public.get_dispatched_list(v_crew, NULL) AS row
   WHERE row->>'job_id' = v_stale::text AND (row->>'location_acres')::numeric = 80;
  IF v_stale_version::timestamptz IS DISTINCT FROM v_initial THEN
    RAISE EXCEPTION 'Phone stamp did not match the job version shown with the acres';
  END IF;
  SELECT row->>'job_updated_at' INTO STRICT v_current_version
    FROM public.get_dispatched_list(v_crew, NULL) AS row WHERE row->>'job_id' = v_online::text;
  SELECT updated_at INTO STRICT v_offline_version FROM public.jobs_crew WHERE id = v_offline;
  RESET ROLE;

  -- An office edit, on the same isolated rows the office screen updates.
  UPDATE public.jobs SET total_acres = 40 WHERE id = v_stale;
  UPDATE public.job_fields SET acres_to_treat = 40 WHERE job_id = v_stale;
  UPDATE public.job_chemicals SET quantity = 40 WHERE job_id = v_stale;

  v_stale_payload := jsonb_build_object('field_acres', jsonb_build_array(jsonb_build_object('field_id', v_field, 'acres_applied', 80)));
  v_current_payload := jsonb_build_object('field_acres', jsonb_build_array(jsonb_build_object('field_id', v_field, 'acres_applied', 40)));
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.complete_job(v_stale, v_stale_payload || jsonb_build_object('expected_job_updated_at', v_stale_version), v_crew, gen_random_uuid()::text);
    RAISE EXCEPTION 'Stale online completion was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'JOB_CHANGED_SINCE_LOADED:%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.complete_job(v_stale, v_stale_payload || '{"expected_job_updated_at":"not-a-timestamp"}'::jsonb, v_crew, gen_random_uuid()::text);
    RAISE EXCEPTION 'Malformed online completion version was accepted';
  EXCEPTION WHEN invalid_datetime_format THEN
    NULL;
  END;
  BEGIN
    PERFORM public.complete_job(v_stale, v_stale_payload || jsonb_build_object('expected_job_updated_at', v_stale_version), v_product, gen_random_uuid()::text);
    RAISE EXCEPTION 'Actor mismatch was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'p_performed_by does not match authenticated user%' THEN RAISE; END IF;
  END;
  v_receipt := public.stage_offline_action(gen_random_uuid(), 'complete_job', v_stale, 1, now(),
    v_stale_payload, gen_random_uuid()::text, v_stale_version::timestamptz);
  IF v_receipt->>'failure_code' IS DISTINCT FROM 'TARGET_STATE_CONFLICT' THEN
    RAISE EXCEPTION 'A stale offline action did not go to office review: %', v_receipt;
  END IF;
  RESET ROLE;

  IF NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = v_stale AND status = 'in_progress' AND total_acres = 40)
     OR EXISTS (SELECT 1 FROM public.application_records WHERE source_id = v_stale AND source_type = 'job')
     OR EXISTS (SELECT 1 FROM public.inventory_transactions WHERE job_id = v_stale)
     OR EXISTS (SELECT 1 FROM public.invoices WHERE job_id = v_stale)
     OR (SELECT quantity_available FROM public.inventory WHERE product_id = v_product) IS DISTINCT FROM 1000 THEN
    RAISE EXCEPTION 'Refusal changed the office edit, application record, stock or billing';
  END IF;

  SET LOCAL ROLE authenticated;
  v_result := public.complete_job(v_online, v_current_payload || jsonb_build_object('expected_job_updated_at', v_current_version), v_crew, v_key);
  IF v_result->'success' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'A current online version failed: %', v_result;
  END IF;
  IF (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(v_result) AS result(key))
     IS DISTINCT FROM ARRAY['application_record_id','field_count','job_id','record_number','short_stock_count','success'] THEN
    RAISE EXCEPTION 'Completion reply exposed fields outside its receipt contract';
  END IF;
  IF public.complete_job(v_online, v_current_payload || jsonb_build_object('expected_job_updated_at', v_current_version), v_crew, v_key)
     IS DISTINCT FROM v_result THEN
    RAISE EXCEPTION 'An exact online retry did not return the original result';
  END IF;
  v_receipt := public.stage_offline_action(v_action, 'complete_job', v_online, 1, now(), v_current_payload, v_key, v_current_version::timestamptz);
  IF v_receipt->>'status' IS DISTINCT FROM 'succeeded' OR v_receipt->'result' IS DISTINCT FROM v_result THEN
    RAISE EXCEPTION 'Offline retry of a committed online completion did not find its original result: %', v_receipt;
  END IF;

  v_action := gen_random_uuid();
  v_key := gen_random_uuid()::text;
  PERFORM public.stage_offline_action(v_action, 'complete_job', v_offline, 1, now(), v_current_payload, v_key, v_offline_version);
  v_receipt := public.process_offline_action(v_action, v_key);
  IF v_receipt->>'status' IS DISTINCT FROM 'succeeded' THEN
    RAISE EXCEPTION 'A current offline completion failed: %', v_receipt;
  END IF;
  PERFORM public.complete_job(v_stale, v_current_payload, v_crew, gen_random_uuid()::text);
  RESET ROLE;

  IF (SELECT count(*) FROM public.application_records
       WHERE source_type = 'job' AND source_id IN (v_stale, v_online, v_offline) AND total_acres = 40) <> 3
     OR (SELECT quantity_available FROM public.inventory WHERE product_id = v_product) IS DISTINCT FROM 880 THEN
    RAISE EXCEPTION 'Online, offline and unversioned completion must each record and deduct the applied amount once';
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
