-- 20270507250000 (each farm's own spray rate on a tank job). An invented closed tank job on two fields: 60 acres paid by its customer, 8.00 an acre
-- stored on the spray day, and 40 acres paid by another farm with its own rate, 9.50. The bill preview shows 480.00 and 380.00. Before the
-- migration the other farm is shown 320.00. Reads only the invented rows; terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid; v_home uuid := gen_random_uuid(); v_other uuid := gen_random_uuid(); v_service uuid := gen_random_uuid(); v_job uuid := gen_random_uuid(); v_said text;
  v_fields uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid()]; v_record uuid; v_version uuid; v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  IF to_regprocedure('public._field_job_payer_rates(uuid)') IS NULL THEN RAISE EXCEPTION 'SMOKE_PREREQ: 20270507250000_farm_own_spray_rate is not applied'; END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name, assigned_tier) VALUES (v_home, '[SMOKE] Home ' || v_tag, 1), (v_other, '[SMOKE] Other ' || v_tag, 1);
  INSERT INTO public.application_services (id, name, default_rate_per_acre_cents, is_active, bills_customer) VALUES (v_service, '[SMOKE] Spraying ' || v_tag, 1100, true, true);
  INSERT INTO public.customer_application_rates (customer_id, application_service_id, rate_per_acre_cents, season) VALUES (v_other, v_service, 950, 2026);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, season, stock_path, application_service_id)
    VALUES (v_job, '[SMOKE] R ' || v_tag, v_home, CURRENT_DATE, 'completed', v_admin, 100, 2026, 'batch', v_service);
  INSERT INTO public.field_job_service_rate_snapshots (job_id, service_id, rate_per_acre_cents, basis, captured_on, customer_id) VALUES (v_job, v_service, 800, 'customer_season', CURRENT_DATE, v_home);
  FOR i IN 1..2 LOOP
    v_record := gen_random_uuid(); v_version := gen_random_uuid();
    INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES (v_fields[i], CASE i WHEN 1 THEN v_home ELSE v_other END, '[SMOKE] ' || i || ' ' || v_tag, 100, true);
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES (v_job, v_fields[i], CASE i WHEN 1 THEN 60 ELSE 40 END);
    INSERT INTO public.field_billing_split_versions (id, field_id, version_number, effective_from) VALUES (v_version, v_fields[i], 1, '2026-01-01');
    INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct) VALUES (v_version, CASE i WHEN 1 THEN v_home ELSE v_other END, 100000000, 100000000);
    INSERT INTO public.job_applied_records (id, job_id, spray_date, application_date, created_by) VALUES (v_record, v_job, CURRENT_DATE, CURRENT_DATE, v_admin);
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres) VALUES (v_record, v_fields[i], CASE i WHEN 1 THEN 60 ELSE 40 END);
  END LOOP;
  SET LOCAL session_replication_role = origin;

  SET LOCAL ROLE authenticated;
  SELECT string_agg((l->>'unit_price_cents') || ' = ' || (l->>'amount_cents'), ', ' ORDER BY (l->>'amount_cents')::bigint DESC) INTO v_said
    FROM jsonb_array_elements(public.preview_field_job_invoices(v_job)->'payers') p CROSS JOIN LATERAL jsonb_array_elements(p->'lines') l WHERE l->>'kind' = 'service';
  RESET ROLE;
  IF v_said IS DISTINCT FROM '800 = 48000, 950 = 38000' THEN RAISE EXCEPTION 'SMOKE_FAIL: shown %', COALESCE(v_said, 'nothing'); END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
