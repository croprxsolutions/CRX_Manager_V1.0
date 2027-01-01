-- 20270503090000 (field jobs, before the stock switch). Invented customer, field, product, rig and crew member; a real active admin.
-- One batch job, sprayed and closed: acres the office closed count until the pass is saved again; the completed job's
-- price is refused and its notes save; its sprayed tank cannot be corrected to no product and no stock moves.
-- The stock switch is turned on inside this transaction only. Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid;
  v_crew uuid := gen_random_uuid();
  v_grower uuid;
  v_field uuid;
  v_product uuid;
  v_rig uuid;
  v_job uuid;
  v_load uuid := gen_random_uuid();
  v_revision uuid;
  v_record uuid;
  v_payload jsonb;
  v_fields jsonb;
  v_line jsonb;
  v_pass jsonb;
  v_stock numeric;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  IF to_regprocedure('public._field_job_billed_plan(uuid)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270503090000_field_before_stock_switch is not applied';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'field_batch_stock_enabled';
  INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES (v_crew, 'smoke-' || v_tag || '@example.invalid',
    jsonb_build_object('full_name', '[SMOKE] Crew ' || v_tag, 'role', 'applicator'));
  INSERT INTO public.customers (farm_name) VALUES ('[SMOKE] Switch Grower ' || v_tag) RETURNING id INTO v_grower;
  INSERT INTO public.fields (customer_id, field_name, total_acres, state) VALUES (v_grower, '[SMOKE] Switch Field ' || v_tag, 20, 'IA') RETURNING id INTO v_field;
  INSERT INTO public.vehicles (vehicle_name, vehicle_type, status) VALUES ('[SMOKE] Switch Rig ' || v_tag, 'ground', 'active') RETURNING id INTO v_rig;
  INSERT INTO public.products (product_name, product_form, unit_size, inventory_unit, rate_unit, is_active)
    VALUES ('[SMOKE] Switch Product ' || v_tag, 'liquid', 'Gal', 'Gal', 'gal', true) RETURNING id INTO v_product;
  INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, quantity_on_order)
    VALUES (v_product, 'Main Warehouse', 100, 0, 0) ON CONFLICT (product_id, location) DO UPDATE SET quantity_available = 100;

  v_fields := jsonb_build_array(jsonb_build_object('field_id', v_field, 'acres_to_treat', 20, 'sort_order', 0));
  v_line := jsonb_build_object('product_id', v_product, 'quantity', 20, 'unit', 'gal', 'rate_per_acre', 1, 'rate_unit', 'gal', 'cost_per_unit_cents', 500,
    'price_per_unit_cents', 1250, 'warehouse', 'Main Warehouse', 'customer_supplied', false, 'source_vendor_id', NULL, 'sort_order', 0);
  v_payload := jsonb_build_object('customer_id', v_grower, 'job_date', CURRENT_DATE::text, 'total_acres', 20, 'vehicle_id', v_rig,
    'total_cost_cents', 0, 'total_price_cents', 0, 'chemicals_source_aware', true);
  v_job := (public.save_job(NULL, v_payload, v_fields, jsonb_build_array(v_line), v_admin, 'smk-switch-new-' || v_tag)->>'job_id')::uuid;
  UPDATE public.jobs SET carrier_rate_gpa = 10 WHERE id = v_job;

  PERFORM public.confirm_field_load(v_load, v_rig, '[SMOKE] Crew ' || v_tag, 200, 0, 0, 'ran_dry', ARRAY[v_job],
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'amount', 10, 'unit', 'gal', 'job_id', v_job)), 'smk-switch-load-' || v_tag);
  SELECT current_revision_id INTO v_revision FROM public.field_loads WHERE id = v_load;
  v_pass := jsonb_build_object('applicator_id', v_crew, 'vehicle_id', v_rig, 'start_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'field_id', v_field, 'applied_acres', 10, 'acres_left', 5, 'crew_member_ids', '[]'::jsonb, 'rup_values', '[]'::jsonb, 'segments', jsonb_build_array(
      jsonb_build_object('load_id', v_load, 'sprayed_revision_id', v_revision, 'observed_revision_id', v_revision, 'applied_acres', 10)));
  v_record := (public.save_field_work_pass(v_job, v_pass, NULL, NULL, NULL, 'smk-switch-pass-' || v_tag)->>'record_id')::uuid;

  PERFORM public.close_field_remaining_acres(v_job, v_field, 5, 'wet corner', 'smk-switch-acres-' || v_tag);
  IF public.get_field_job_work(v_job) #>> '{fields,0,closed_acres}' IS DISTINCT FROM '5' THEN RAISE EXCEPTION 'SMOKE_FAIL: the closed acres do not show'; END IF;
  -- As a later save would leave the pass: newer than the closure. Its acres show as open again, and the office closes them again.
  UPDATE public.field_job_acre_closures SET closed_at = now() - interval '1 hour' WHERE job_id = v_job;
  IF public.get_field_job_work(v_job) #>> '{fields,0,closed_acres}' IS DISTINCT FROM '0' THEN RAISE EXCEPTION 'SMOKE_FAIL: a closure from before the last save still counts'; END IF;
  IF (SELECT m.acres_left FROM public.get_mixable_jobs() m WHERE m.job_id = v_job) IS DISTINCT FROM 10 THEN RAISE EXCEPTION 'SMOKE_FAIL: the mixer still takes off a closure from before the last save'; END IF;
  PERFORM public.close_field_remaining_acres(v_job, v_field, 5, 'wet corner', 'smk-switch-acres-2-' || v_tag);

  PERFORM public.close_field_job(v_job, 'smk-switch-close-' || v_tag);
  -- The job page sends back the split it loaded; from 20270503250000 on the start has saved the owner's.
  v_payload := v_payload || jsonb_build_object('field_shares', COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', s.field_id,
    'customer_id', s.customer_id, 'split_pct', s.split_pct, 'is_primary', s.is_primary)) FROM public.job_field_shares s WHERE s.job_id = v_job), '[]'::jsonb));
  BEGIN
    PERFORM public.save_job(v_job, v_payload || jsonb_build_object('expected_version', public.job_edit_version(v_job)), v_fields,
      jsonb_build_array(v_line || '{"price_per_unit_cents":100}'::jsonb), v_admin, 'smk-switch-price-' || v_tag);
    RAISE EXCEPTION 'SMOKE_FAIL: a completed batch job took a new price';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'JOB_COMPLETED_CHEMICALS_LOCKED%' THEN RAISE; END IF;
  END;
  PERFORM public.save_job(v_job, v_payload || jsonb_build_object('expected_version', public.job_edit_version(v_job), 'notes', 'smoke note'), v_fields,
    jsonb_build_array(v_line), v_admin, 'smk-switch-notes-' || v_tag);

  PERFORM public.start_field_job_correction(v_job, 'smoke correction', 'smk-switch-start-' || v_tag);
  SELECT quantity_available INTO v_stock FROM public.inventory WHERE product_id = v_product AND location = 'Main Warehouse';
  BEGIN
    PERFORM public.correct_field_load(v_load, v_revision, 'smoke tank fix',
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'amount', 0, 'unit', 'gal', 'job_id', v_job)), 'smk-switch-fix-' || v_tag);
    RAISE EXCEPTION 'SMOKE_FAIL: a completed job''s sprayed tank was corrected to no product';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'FIELD_LOAD_CORRECTION_EMPTY%' THEN RAISE; END IF;
  END;
  IF (SELECT quantity_available FROM public.inventory WHERE product_id = v_product AND location = 'Main Warehouse') IS DISTINCT FROM v_stock THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the refused tank fix moved stock';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
