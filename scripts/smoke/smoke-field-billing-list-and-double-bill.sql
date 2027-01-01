-- 20270507080000 (field billing: the list's jobs on hold, and the double-bill check). An invented customer, field and job.
-- An unfinished job is not on hold, the answer has only its own two parts, a sweep of a job with no invoices flags no double bill,
-- and an applicator's role is refused. Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid; v_applicator uuid; v_grower uuid; v_field uuid; v_job uuid; v_view jsonb; v_open int := 0;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  IF to_regprocedure('public.get_field_jobs_on_hold()') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270507080000_field_billing_list_and_double_bill is not applied';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: active admin required'; END IF;
  SELECT id INTO v_applicator FROM public.profiles WHERE role = 'applicator' AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  INSERT INTO public.customers (farm_name) VALUES ('[SMOKE] Hold Grower ' || v_tag) RETURNING id INTO v_grower;
  INSERT INTO public.fields (customer_id, field_name, total_acres) VALUES (v_grower, '[SMOKE] Hold Field ' || v_tag, 10) RETURNING id INTO v_field;
  v_job := (public.save_job(NULL, jsonb_build_object('customer_id', v_grower, 'job_date', (CURRENT_DATE + 5)::text, 'total_acres', 10,
      'total_cost_cents', 0, 'total_price_cents', 0, 'chemicals_source_aware', true),
    jsonb_build_array(jsonb_build_object('field_id', v_field, 'acres_to_treat', 10, 'sort_order', 0)), '[]'::jsonb, v_admin, 'smk-hold-job-' || v_tag)->>'job_id')::uuid;

  SET LOCAL ROLE authenticated;
  v_view := public.get_field_jobs_on_hold();
  IF (SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(v_view) k) IS DISTINCT FROM 'jobs,start_date' THEN RAISE EXCEPTION 'SMOKE_FAIL: the answer has other parts'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_view->'jobs') j WHERE j->>'job_id' = v_job::text) THEN RAISE EXCEPTION 'SMOKE_FAIL: an unfinished job is on hold'; END IF;
  PERFORM public.refresh_watchdog_flags(p_job_id => v_job);
  RESET ROLE;
  IF EXISTS (SELECT 1 FROM public.watchdog_flags WHERE job_id = v_job AND flag_type = 'double_bill') THEN RAISE EXCEPTION 'SMOKE_FAIL: a job with no invoices is flagged as billed twice'; END IF;
  IF v_applicator IS NOT NULL THEN
    PERFORM set_config('request.jwt.claim.sub', v_applicator::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_applicator, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    BEGIN
      PERFORM public.get_field_jobs_on_hold();
      v_open := 1;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM !~ '^FIELD_WORK_OFFICE_ONLY' THEN RAISE EXCEPTION 'SMOKE_FAIL: an applicator was refused with %', SQLERRM; END IF;
    END;
    RESET ROLE;
    IF v_open <> 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: an applicator read the jobs on hold'; END IF;
  END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
