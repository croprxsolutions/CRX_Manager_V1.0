-- ============================================================================
-- ROLLED-BACK smoke: get_field_load opens a tank on an invoiced job to an active admin only, and save_field_work_pass is the
-- version whose edits can keep the saved crew and answers (#3941)
-- ----------------------------------------------------------------------------
-- Migration 20270504200000_admin_reads_invoiced_tank. Before it is applied the run ends with SMOKE_PREREQ.
--   S1  a signed-out caller is refused; role anon and service_role cannot execute the function
--   S2  an unknown tank is "not found" for an admin
--   S3  where an invoiced job has a tank: an active admin reads it, an active sales rep is refused
--   S4  the pass save refuses a signed-out caller, an unknown job and, where there is a batch job, a future time from the
--       office; anon and service_role cannot execute it
-- The last line names every check that had nothing to test.
-- Writes nothing. Every role, the correction itself, pass edits, stock and the invoice are proven on a disposable database by
-- prove-field-closed-job-fixes-real-schema.mjs.
--
-- HOW TO RUN: execute this whole file as ONE statement, as the table owner. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so everything is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_tank uuid;
  v_job uuid;
  v_read jsonb;
  v_error text;
  v_s3 text := 'not checked (no invoiced job has a tank)';
  v_s4 text := 'ok';
  v_fails text := '';
  v_pass jsonb;
BEGIN
  IF to_regprocedure('public.get_field_load(uuid)') IS NULL
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_field_load(uuid)'))
          IS DISTINCT FROM '4d4bb79c077eea0bcf377ccb7b8d317e' THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270504200000_admin_reads_invoiced_tank is not applied, or get_field_load changed since';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)')) IS DISTINCT FROM '81c95eb3b520c9bde2e7e59fed77e76f' THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270504200000_admin_reads_invoiced_tank is not applied, or save_field_work_pass changed since';
  END IF;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM profiles WHERE role = 'sales_rep' AND is_active
    AND NOT coalesce('jobs' = ANY (denied_pages), false) ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;

  -- S1
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    v_error := 'answered';
    v_read := get_field_load(gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN v_error := SQLERRM; END;
  IF v_error <> 'AUTH_REQUIRED' THEN v_fails := v_fails || format(' S1 signed out: %s;', v_error); END IF;
  IF has_function_privilege('anon', 'public.get_field_load(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_field_load(uuid)', 'EXECUTE') THEN
    v_fails := v_fails || ' S1: anon or service_role can execute it;';
  END IF;

  -- S2
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  BEGIN
    v_error := 'answered';
    v_read := get_field_load(gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN v_error := SQLERRM; END;
  IF v_error <> 'FIELD_LOAD_NOT_FOUND' THEN v_fails := v_fails || format(' S2 unknown tank: %s;', v_error); END IF;

  -- S3
  SELECT lj.load_id INTO v_tank FROM field_load_jobs lj JOIN jobs j ON j.id = lj.job_id
   WHERE j.invoice_id IS NOT NULL OR j.status = 'invoiced' LIMIT 1;
  IF v_tank IS NOT NULL THEN
    v_s3 := CASE WHEN v_rep IS NULL THEN 'admin only (no active sales rep)' ELSE 'ok' END;
    v_read := get_field_load(v_tank);
    IF v_read ->> 'load_id' IS DISTINCT FROM v_tank::text THEN v_fails := v_fails || ' S3: the admin did not get the tank;'; END IF;
    IF v_rep IS NOT NULL THEN
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
      BEGIN
        v_error := 'answered';
        v_read := get_field_load(v_tank);
      EXCEPTION WHEN OTHERS THEN v_error := SQLERRM; END;
      IF v_error <> 'FIELD_LOAD_ALREADY_INVOICED' THEN v_fails := v_fails || format(' S3 sales rep: %s;', v_error); END IF;
    END IF;
  END IF;

  -- S4
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    v_error := 'answered';
    v_read := save_field_work_pass(gen_random_uuid(), '{}'::jsonb, NULL, NULL, NULL, 'smoke-pass-1');
  EXCEPTION WHEN OTHERS THEN v_error := SQLERRM; END;
  IF v_error NOT LIKE 'FIELD_WORK_AUTH:%' THEN v_fails := v_fails || format(' S4 signed out: %s;', v_error); END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_pass := jsonb_build_object('applicator_id', v_admin, 'start_at', to_char((now() + interval '1 day') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  BEGIN
    v_error := 'answered';
    v_read := save_field_work_pass(gen_random_uuid(), v_pass, NULL, NULL, NULL, 'smoke-pass-2');
  EXCEPTION WHEN OTHERS THEN v_error := SQLERRM; END;
  IF v_error NOT LIKE 'FIELD_WORK_JOB_NOT_FOUND:%' THEN v_fails := v_fails || format(' S4 unknown job: %s;', v_error); END IF;
  SELECT j.id INTO v_job FROM jobs j WHERE j.stock_path = 'batch' AND j.deleted_at IS NULL LIMIT 1;
  IF v_job IS NULL THEN
    v_s4 := 'without the future time (no batch job)';
  ELSE
    BEGIN
      v_error := 'answered';
      v_read := save_field_work_pass(v_job, v_pass, NULL, NULL, NULL, 'smoke-pass-3');
    EXCEPTION WHEN OTHERS THEN v_error := SQLERRM; END;
    IF v_error NOT LIKE 'FIELD_PASS_TIME_INVALID: The start or finish time is in the future.%' THEN
      v_fails := v_fails || format(' S4 future time: %s;', v_error);
    END IF;
  END IF;
  IF has_function_privilege('anon', 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.save_field_work_pass(uuid,jsonb,uuid,integer,jsonb,text)', 'EXECUTE') THEN
    v_fails := v_fails || ' S4: anon or service_role can execute the pass save;';
  END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK invoiced tank read and pass save: S1 S2 ok, S3 %, S4 %', v_s3, v_s4;
END;
$smoke$;
