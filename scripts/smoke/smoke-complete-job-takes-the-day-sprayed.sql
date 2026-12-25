-- ============================================================================
-- SMOKE TEST (rolled back by design): complete_job takes the day sprayed and works out the time (20270503130000).
-- Run AFTER applying it; before, the second case fails. Ends in RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'.
-- Jobs are completed through the real complete_job as an admin. Invented customer, field and product; the one job with product is
-- refused, so no stock moves.
--   1. Started today, started earlier and sprayed today, never stamped, an earlier day before the start, and the start day:
--      the spray record has the day sent, and the start is never after the completion.
--   2. A day still to come and anything but one plain day are refused, and nothing is saved.
--   3. A retry with the same key returns the first answer; the same key with another day is refused.
--   4. Without sprayed_on a sent start time is stored as sent.
--   5. A day sent without the acres of every field is refused, and nothing is saved.
--   6. A job with product and no planned acres is refused when a day is sent, and nothing is saved.
-- No record number is used up: next_application_record_number() is the highest number on file plus one, under a lock.
-- ============================================================================
DO $smoke$
DECLARE
  v_sfx text := substr(gen_random_uuid()::text, 1, 8);
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_admin uuid; v_cust uuid := gen_random_uuid(); v_field uuid := gen_random_uuid(); v_prod uuid := gen_random_uuid(); v_acres jsonb;
  v_job uuid; v_case record; v_first jsonb; v_again jsonb; v_bad jsonb; v_err text; v_filed date; v_start timestamptz; v_done timestamptz;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: no admin'; END IF;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name) VALUES (v_cust, '[SMOKE] CDS ' || v_sfx);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (v_field, v_cust, '[SMOKE] CDS', 100);
  INSERT INTO public.products (id, product_name, unit_size, product_form, inventory_unit) VALUES (v_prod, '[SMOKE] CDS ' || v_sfx, 'Gal', 'liquid', 'Gal');
  SET LOCAL session_replication_role = origin;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  v_acres := jsonb_build_object('field_acres', jsonb_build_array(jsonb_build_object('field_id', v_field, 'acres_applied', '30')));
  FOR v_case IN SELECT * FROM (VALUES
    ('started today',                     now(),                       v_today,     now()),
    ('started earlier, sprayed today',    now() - interval '3 days',   v_today,     now()),
    ('never stamped, sprayed today',      NULL::timestamptz,           v_today,     now()),
    ('an earlier day before the start',   now() - interval '3 days',   v_today - 9, (v_today - 9 + time '12:00') AT TIME ZONE 'America/Chicago'),
    ('the day it was started',            (v_today - 3 + time '07:15') AT TIME ZONE 'America/Chicago', v_today - 3, (v_today - 3 + time '07:15') AT TIME ZONE 'America/Chicago'),
    ('no day sent',                       now() - interval '3 days',   NULL::date,  now() - interval '3 days')
  ) AS c(name, started, day, want) LOOP
    v_job := gen_random_uuid();
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by)
      VALUES (v_job, '[SMOKE] CDS ' || v_job, v_cust, v_today - 20, 'in_progress', 40, 'at_completion', v_admin);
    INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (v_job, v_field, 40, 0);
    IF v_case.started IS NOT NULL THEN INSERT INTO public.job_applied_info (job_id, actual_start_time) VALUES (v_job, v_case.started); END IF;
    SET LOCAL session_replication_role = origin;

    SET LOCAL ROLE authenticated;
    FOR v_bad IN SELECT * FROM jsonb_array_elements(jsonb_build_array(v_today + 1, '12/25/2026', '2026-02-30', 'today', '2019-12-31', '0202-06-01', 20261225, v_today || ' 09:00')) LOOP
      BEGIN
        PERFORM public.complete_job(v_job, jsonb_build_object('sprayed_on', v_bad), v_admin, 'smoke-cds-bad-' || v_job);
        v_err := 'accepted';
      EXCEPTION WHEN invalid_parameter_value THEN v_err := SQLERRM;
      END;
      IF v_err !~ '^SPRAYED_ON_(FUTURE|INVALID): .*Nothing was completed\.$' THEN RAISE EXCEPTION 'SMOKE_FAIL: sprayed_on % gave %', v_bad, v_err; END IF;
    END LOOP;
    BEGIN
      PERFORM public.complete_job(v_job, jsonb_build_object('sprayed_on', v_today), v_admin, 'smoke-cds-bad-' || v_job);
      v_err := 'accepted';
    EXCEPTION WHEN invalid_parameter_value THEN v_err := SQLERRM;
    END;
    IF v_err !~ '^SPRAYED_ON_NEEDS_ACRES: .*Nothing was completed\.$' THEN RAISE EXCEPTION 'SMOKE_FAIL: a day without the acres gave %', v_err; END IF;
    RESET ROLE;
    IF (SELECT status FROM public.jobs WHERE id = v_job) <> 'in_progress' OR EXISTS (SELECT 1 FROM public.application_records WHERE source_id = v_job)
       OR EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key = 'smoke-cds-bad-' || v_job) THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a refused day saved something';
    END IF;

    SET LOCAL ROLE authenticated;
    -- An explicit null is the same as no day at all, also for a repeat.
    v_first := public.complete_job(v_job, CASE WHEN v_case.day IS NULL THEN '{"sprayed_on": null}'::jsonb ELSE v_acres || jsonb_build_object('sprayed_on', v_case.day) END, v_admin, 'smoke-cds-' || v_job);
    v_again := public.complete_job(v_job, CASE WHEN v_case.day IS NULL THEN '{}'::jsonb ELSE v_acres || jsonb_build_object('sprayed_on', v_case.day) END, v_admin, 'smoke-cds-' || v_job);
    BEGIN
      PERFORM public.complete_job(v_job, CASE WHEN v_case.day IS NULL THEN '{}'::jsonb ELSE v_acres END || jsonb_build_object('sprayed_on', v_today - 5), v_admin, 'smoke-cds-' || v_job);
      v_err := 'accepted';
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
    END;
    RESET ROLE;
    SELECT ar.application_date, jai.actual_start_time, j.completed_at INTO STRICT v_filed, v_start, v_done
      FROM public.jobs j JOIN public.job_applied_info jai ON jai.job_id = j.id
      JOIN public.application_records ar ON ar.source_type = 'job' AND ar.source_id = j.id WHERE j.id = v_job;
    IF v_filed IS DISTINCT FROM COALESCE(v_case.day, (v_case.started AT TIME ZONE 'America/Chicago')::date) OR v_start IS DISTINCT FROM v_case.want OR v_start > v_done THEN
      RAISE EXCEPTION 'SMOKE_FAIL: % filed %, start %, completed %', v_case.name, v_filed, v_start, v_done;
    END IF;
    IF v_again IS DISTINCT FROM v_first OR v_err <> 'IDEMPOTENCY_INTENT_MISMATCH' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: % retry gave %, another day gave %', v_case.name, v_again, v_err;
    END IF;
  END LOOP;

  v_job := gen_random_uuid();
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by)
    VALUES (v_job, '[SMOKE] CDS ' || v_job, v_cust, v_today, 'in_progress', 0, 'at_completion', v_admin);
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (v_job, v_field, 0, 0);
  INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, sort_order, customer_supplied) VALUES (v_job, v_prod, 20, 'Gal', 0, true);
  SET LOCAL session_replication_role = origin;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.complete_job(v_job, v_acres || jsonb_build_object('sprayed_on', v_today), v_admin, 'smoke-cds-' || v_job);
    v_err := 'accepted';
  EXCEPTION WHEN invalid_parameter_value THEN v_err := SQLERRM;
  END;
  RESET ROLE;
  IF v_err !~ '^SPRAYED_ON_NEEDS_PLAN: .*Nothing was completed\.$' THEN RAISE EXCEPTION 'SMOKE_FAIL: product without planned acres gave %', v_err; END IF;
  IF (SELECT status FROM public.jobs WHERE id = v_job) <> 'in_progress' OR EXISTS (SELECT 1 FROM public.application_records WHERE source_id = v_job)
     OR EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key = 'smoke-cds-' || v_job) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a refused job without planned acres saved something';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
