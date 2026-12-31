-- ============================================================================
-- ROLLED-BACK smoke: what the spray record counts against the whole tank, on a tank not accounted for
-- ----------------------------------------------------------------------------
-- Migration 20270504220000_field_tank_rates. Before it is applied the run ends with SMOKE_PREREQ.
--   S1  no login can execute the private function; only signed-in people can execute get_field_job_usage
--   S2  where there is a job with such a tank: an active admin reads it, every rate shown is for a tank the job flags
--       TANK_UNACCOUNTED, and the rate with the whole tank is above the recorded one
-- The last line names a check that had nothing to test.
-- Every rate, the label comparison and that nothing else changes are proven on a disposable database by
-- prove-field-tank-rates-real-schema.mjs.
--
-- HOW TO RUN: execute this whole file as ONE statement, as the table owner. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so everything is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_job uuid;
  v_read jsonb;
  v_s2 text := 'not checked (no such tank)';
  v_fails text := '';
BEGIN
  IF to_regprocedure('public._field_job_tank_rates(uuid)') IS NULL
     OR position('public._field_job_tank_rates(p_job_id)' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'public.get_field_job_usage(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270504220000_field_tank_rates is not applied, or get_field_job_usage was replaced without tank_rates since';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;

  -- S1
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS login(name)
              WHERE has_function_privilege(login.name, 'public._field_job_tank_rates(uuid)', 'EXECUTE')) THEN
    v_fails := v_fails || ' S1: a login can execute the private function;';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.get_field_job_usage(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_field_job_usage(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_field_job_usage(uuid)', 'EXECUTE') THEN
    v_fails := v_fails || ' S1: get_field_job_usage has the wrong grants;';
  END IF;

  -- S2
  SELECT j.id INTO v_job FROM public.jobs j
   WHERE j.stock_path = 'batch' AND j.deleted_at IS NULL AND EXISTS (
     -- Found without the function under test: a flagged tank this job sprayed, holding a product the record gives a rate for.
     SELECT 1 FROM jsonb_array_elements(public._field_job_flags(j.id)) x JOIN public.field_loads l ON l.id = (x ->> 'load_id')::uuid
       JOIN public.job_applied_record_segments s ON s.load_id = l.id AND s.applied_acres > 0 JOIN public.job_applied_record_fields f ON f.id = s.record_field_id
       JOIN public.job_applied_records r ON r.id = f.application_record_id AND r.job_id = j.id AND r.review_decision IS DISTINCT FROM 'removed'
       JOIN public.field_load_inputs i ON i.revision_id = public._field_work_effective_revision(s.sprayed_revision_id) AND i.input_amount > 0
      WHERE x ->> 'code' = 'TANK_UNACCOUNTED' AND EXISTS (SELECT 1 FROM jsonb_array_elements(public._field_work_pass_products(r.id)) e
              WHERE e ->> 'product_id' = i.product_id::text AND e ->> 'rate_per_acre' IS NOT NULL))
   ORDER BY j.created_at DESC LIMIT 1;
  IF v_job IS NOT NULL THEN
    v_s2 := 'ok';
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    v_read := public.get_field_job_usage(v_job);
    IF COALESCE(jsonb_array_length(v_read -> 'tank_rates'), 0) = 0 OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_read -> 'tank_rates') r
       WHERE ((r ->> 'whole_tank_rate')::numeric > (r ->> 'tank_rate')::numeric) IS NOT TRUE
          OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_read -> 'flags') f WHERE f ->> 'code' = 'TANK_UNACCOUNTED' AND f ->> 'load_id' = r ->> 'load_id')) THEN
      v_fails := v_fails || ' S2: a rate is missing, not above the recorded one, or for a tank that is not flagged;';
    END IF;
  END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK field tank rates: S1 ok, S2 %', v_s2;
END;
$smoke$;
