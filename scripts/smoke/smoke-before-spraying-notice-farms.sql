-- ============================================================================
-- SMOKE TEST (rolled back by design): who the notice before spraying tells (20270507020000).
-- Run AFTER applying it; before, the preview does not exist. Ends in RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'.
-- Invented farms and fields; no product, so no stock and no bill. Entries are written with triggers off.
--   1. Tank-stock job of farm A, saved under A's split: a field Field Setup now gives to B, a finished field of A, a field of C the
--      crew added with acres left, and a spot with no field linked. B and C are told, not A; the preview warns about A and the spot.
--   2. Ordinary job of A on a field of C with no split anywhere tells C, not A.
--   3. Preview and saved notice agree, with the job's date; the preview gives no address; a finished job has nobody to tell.
--   4. A sales rep needs Job Schedule; an applicator may not ask.
-- ============================================================================
DO $smoke$
DECLARE
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_day date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_admin uuid; v_rep uuid := gen_random_uuid(); v_app uuid := gen_random_uuid();
  v_a uuid := gen_random_uuid(); v_b uuid := gen_random_uuid(); v_c uuid := gen_random_uuid();
  v_f1 uuid := gen_random_uuid(); v_f2 uuid := gen_random_uuid(); v_f3 uuid := gen_random_uuid(); v_v1 uuid := gen_random_uuid(); v_v2 uuid := gen_random_uuid();
  v_job uuid := gen_random_uuid(); v_plain uuid := gen_random_uuid(); v_pass uuid; v_n int; v_case record; v_got text; v_seen jsonb; v_sent jsonb;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: no admin'; END IF;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_rep, v_rep || '@fixture.example.test'), (v_app, v_app || '@fixture.example.test');
  INSERT INTO public.profiles (id, email, full_name, role, is_active) VALUES
    (v_rep, v_rep || '@fixture.example.test', '[SMOKE] BN rep', 'sales_rep', true), (v_app, v_app || '@fixture.example.test', '[SMOKE] BN applicator', 'applicator', true);
  INSERT INTO public.customers (id, farm_name, email) VALUES
    (v_a, 'A [SMOKE] BN ' || v_tag, 'a-' || v_tag || '@example.invalid'), (v_b, 'B [SMOKE] BN ' || v_tag, 'b-' || v_tag || '@example.invalid'), (v_c, 'C [SMOKE] BN ' || v_tag, NULL);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (v_f1, v_a, '[SMOKE] BN one', 40), (v_f2, v_a, '[SMOKE] BN two', 40), (v_f3, v_c, '[SMOKE] BN three', 40);
  INSERT INTO public.field_billing_split_versions (id, field_id, version_number, effective_from) VALUES (v_v1, v_f1, 1, v_day - 30), (v_v2, v_f1, 2, v_day - 1);
  INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct)
    VALUES (v_v1, v_a, 100000000, 100000000), (v_v2, v_b, 100000000, 100000000);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by) VALUES
    (v_job, '[SMOKE] BN ' || v_job, v_a, v_day - 2, 'in_progress', 80, 'batch', v_admin), (v_plain, '[SMOKE] BN ' || v_plain, v_a, v_day + 2, 'scheduled', 40, 'at_completion', v_admin);
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (v_job, v_f1, 40, 0), (v_job, v_f2, 40, 1), (v_plain, v_f3, 40, 0);
  INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct) VALUES (v_job, v_f1, v_a, 100);
  FOR v_case IN SELECT * FROM (VALUES (v_f2, 40, NULL::numeric), (v_f3, 10, 25), (NULL::uuid, 0, 7)) AS t(field_id, acres, acres_left) LOOP
    v_pass := gen_random_uuid();
    INSERT INTO public.job_applied_records (id, job_id, applied_acres, application_date, spray_date, start_at) VALUES (v_pass, v_job, v_case.acres, v_day - 1, v_day - 1, now() - interval '1 day');
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres, acres_left, extra_field, extra_field_note)
      VALUES (v_pass, v_case.field_id, v_case.acres, v_case.acres_left, v_case.field_id IS DISTINCT FROM v_f2, CASE WHEN v_case.field_id IS NULL THEN '[SMOKE] a spot' END);
  END LOOP;
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  SET LOCAL ROLE authenticated;
  v_seen := public.preview_job_pre_notice(v_job);
  v_sent := public.record_job_pre_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, 'smoke-bn-' || v_tag);
  RESET ROLE;
  -- Every item by name: a missing one would read as null and slip through a plain comparison.
  IF (SELECT string_agg(k, ',' ORDER BY k COLLATE "C") FROM jsonb_object_keys(v_seen) k)
       IS DISTINCT FROM 'double_entry_fields,farms,job_date,job_id,marked_done,no_fields,split_only_farms,unlinked_acres' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the preview gives other items than expected: %', v_seen;
  END IF;
  SELECT string_agg(left(f->>'farm_name', 1) || CASE (f->>'has_email')::boolean WHEN true THEN '' WHEN false THEN '-' ELSE '?' END, ' ' ORDER BY f->>'farm_name') INTO v_got FROM jsonb_array_elements(v_seen->'farms') f;
  IF v_got IS DISTINCT FROM 'B C-' THEN RAISE EXCEPTION 'SMOKE_FAIL: the preview lists %, expected B C- (C has no email)', v_got; END IF;
  IF v_seen->'split_only_farms'->0->>'customer_id' IS DISTINCT FROM v_a::text OR jsonb_array_length(v_seen->'split_only_farms') IS DISTINCT FROM 1
     OR (v_seen->>'unlinked_acres')::numeric IS DISTINCT FROM 7 OR (v_seen->>'job_date')::date IS DISTINCT FROM v_day - 2 OR v_seen->>'job_id' IS DISTINCT FROM v_job::text
     OR (v_seen->>'no_fields')::boolean IS DISTINCT FROM false OR (v_seen->>'marked_done')::boolean IS DISTINCT FROM false OR v_seen->'double_entry_fields' IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the preview warns wrongly: %', v_seen - 'farms';
  END IF;
  IF v_seen::text LIKE '%@%' THEN RAISE EXCEPTION 'SMOKE_FAIL: the preview gives an address'; END IF;
  SELECT string_agg(left(f->>'farm_name', 1), ' ' ORDER BY f->>'farm_name') INTO v_got FROM jsonb_array_elements(v_sent->'recipients') f;
  IF v_got IS DISTINCT FROM 'B C' OR (v_sent->>'job_date')::date IS DISTINCT FROM v_day - 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: the notice told % for %', v_got, v_sent->>'job_date'; END IF;
  SELECT count(*) INTO v_n FROM public.job_notifications WHERE job_id = v_job AND notification_type = 'pre';
  IF v_n <> 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: % notices saved, expected 2', v_n; END IF;

  SET LOCAL ROLE authenticated;
  v_seen := public.preview_job_pre_notice(v_plain);
  RESET ROLE;
  IF jsonb_array_length(v_seen->'farms') IS DISTINCT FROM 1 OR v_seen->'farms'->0->>'customer_id' IS DISTINCT FROM v_c::text THEN
    RAISE EXCEPTION 'SMOKE_FAIL: an ordinary job on a field of C with no split told %', v_seen->'farms';
  END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.jobs SET status = 'completed' WHERE id = v_plain;
  SET LOCAL session_replication_role = origin;

  -- who, the pages switched off, the job, the refusal expected (NULL: answered).
  FOR v_case IN SELECT * FROM (VALUES
      (v_admin, NULL::text[], v_plain, 'JOB_NOT_PRE_NOTIFIABLE%'), (v_rep, '{fields,field-invoices}'::text[], v_job, NULL),
      (v_rep, '{jobs}'::text[], v_job, 'PAGE_ACCESS_DENIED%'), (v_app, NULL::text[], v_job, 'INSUFFICIENT_ROLE%')) AS t(who, off, job, refusal) LOOP
    IF v_case.off IS NOT NULL THEN
      SET LOCAL session_replication_role = replica;
      UPDATE public.profiles SET denied_pages = v_case.off WHERE id = v_case.who;
      SET LOCAL session_replication_role = origin;
    END IF;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.who, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_case.who::text, true);
    v_got := NULL;
    BEGIN
      SET LOCAL ROLE authenticated;
      PERFORM public.preview_job_pre_notice(v_case.job);
    EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
      v_got := SQLERRM;
    END;
    RESET ROLE;
    IF (v_case.refusal IS NULL) <> (v_got IS NULL) OR v_got NOT LIKE v_case.refusal THEN
      RAISE EXCEPTION 'SMOKE_FAIL: % with % off got %, expected %', v_case.who, v_case.off, COALESCE(v_got, 'an answer'), COALESCE(v_case.refusal, 'an answer');
    END IF;
  END LOOP;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
