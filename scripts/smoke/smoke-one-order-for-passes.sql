-- 20270507040000 (one order for passes). An invented tank job with two passes on each of two fields, all started in the same minute. The pass
-- that finished first left 4 acres, the one that finished later left none. On one field the later pass has the lower id, on the other
-- the higher, and neither field may say acres are left. Before the migration one of them does. Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid; v_farm uuid := gen_random_uuid(); v_job uuid := gen_random_uuid(); v_a uuid := gen_random_uuid(); v_b uuid := gen_random_uuid();
  v_start timestamptz := date_trunc('minute', now()) - interval '1 day'; v_low uuid; v_high uuid; v_said text; v_tag text := substr(gen_random_uuid()::text, 1, 8); v_field uuid;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name, account_number) VALUES (v_farm, '[SMOKE] Pass Farm ' || v_tag, '[SMOKE]-' || v_tag);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (v_a, v_farm, 'A', 10), (v_b, v_farm, 'B', 10);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, stock_path) VALUES (v_job, '[SMOKE] P ' || v_tag, v_farm, CURRENT_DATE - 1, 'in_progress', v_admin, 'batch');
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES (v_job, v_a, 10), (v_job, v_b, 10);
  FOREACH v_field IN ARRAY ARRAY[v_a, v_b] LOOP
    SELECT min(x::text)::uuid, max(x::text)::uuid INTO v_low, v_high FROM (VALUES (gen_random_uuid()), (gen_random_uuid())) two(x);
    INSERT INTO public.job_applied_records (id, job_id, application_date, spray_date, start_at, end_at, applied_acres) VALUES
      (CASE WHEN v_field = v_a THEN v_high ELSE v_low END, v_job, CURRENT_DATE - 1, CURRENT_DATE - 1, v_start, v_start + interval '30 minutes', 6),
      (CASE WHEN v_field = v_a THEN v_low ELSE v_high END, v_job, CURRENT_DATE - 1, CURRENT_DATE - 1, v_start, v_start + interval '60 minutes', 4);
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres, acres_left) VALUES
      (CASE WHEN v_field = v_a THEN v_high ELSE v_low END, v_field, 6, 4), (CASE WHEN v_field = v_a THEN v_low ELSE v_high END, v_field, 4, NULL);
  END LOOP;
  SET LOCAL session_replication_role = origin;

  SET LOCAL ROLE authenticated;
  SELECT string_agg(concat_ws(' ', f->>'field_name', COALESCE((f->>'reported_acres_left')::numeric, 0)::float8), ', ' ORDER BY f->>'field_name') INTO v_said
    FROM jsonb_array_elements(public.get_field_job_work(v_job)->'fields') f;
  RESET ROLE;
  IF v_said IS DISTINCT FROM 'A 0, B 0' THEN RAISE EXCEPTION 'SMOKE_FAIL: acres reported left: %', COALESCE(v_said, 'none'); END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
