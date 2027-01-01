-- 20270505220000 (Watchdog reads the spray record of a job finished with Complete Job). Two invented jobs, no as-applied entries. The second
-- was sprayed on 60 of its field's 80 acres, the day after the first (24 hour re-entry), though it was scheduled 30 days later. Both
-- warnings must come. Before the migration neither does. Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid; v_farm uuid := gen_random_uuid(); v_field uuid := gen_random_uuid(); v_product uuid := gen_random_uuid();
  v_first uuid := gen_random_uuid(); v_second uuid := gen_random_uuid(); v_said text; v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name, account_number) VALUES (v_farm, '[SMOKE] Watch Farm ' || v_tag, '[SMOKE]-' || v_tag);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (v_field, v_farm, 'Watched', 80);
  INSERT INTO public.products (id, product_name, product_form, inventory_unit, rei_hours) VALUES (v_product, '[SMOKE] Product ' || v_tag, 'liquid', 'Gal', 24);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, scheduled_time, status, created_by) VALUES
    (v_first, '[SMOKE] W1 ' || v_tag, v_farm, CURRENT_DATE - 40, '12:00', 'completed', v_admin), (v_second, '[SMOKE] W2 ' || v_tag, v_farm, CURRENT_DATE - 10, '08:00', 'completed', v_admin);
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES (v_first, v_field, 80), (v_second, v_field, 80);
  INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit) VALUES (v_first, v_product, 1, 'Gal');
  WITH filed AS (INSERT INTO public.application_records (record_number, source_type, source_id, customer_id, field_id, application_date, total_acres, planned_acres, sprayed_revision)
      VALUES ('[SMOKE]-W1-' || v_tag, 'job', v_first, v_farm, v_field, CURRENT_DATE - 6, 80, 80, 1), ('[SMOKE]-W2-' || v_tag, 'job', v_second, v_farm, v_field, CURRENT_DATE - 5, 60, 80, 1) RETURNING id, total_acres)
    INSERT INTO public.application_record_fields (application_record_id, field_id, acres) SELECT id, v_field, total_acres FROM filed;
  SET LOCAL session_replication_role = origin;

  SET LOCAL ROLE authenticated;
  PERFORM public.refresh_watchdog_flags(p_job_id => v_second);
  RESET ROLE;
  SELECT string_agg(concat_ws(' ', flag_type, detail->>'applied_acres', detail->>'hours_since_prior'), ', ' ORDER BY flag_type) INTO v_said FROM public.watchdog_flags WHERE job_id = v_second;
  IF v_said IS DISTINCT FROM 'acre_divergence 60, rei_not_cleared 20.0' THEN RAISE EXCEPTION 'SMOKE_FAIL: the warnings were %', COALESCE(v_said, 'none'); END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
