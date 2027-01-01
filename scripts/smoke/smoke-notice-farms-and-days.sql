-- ============================================================================
-- SMOKE TEST (rolled back by design): which farms the notice after spraying is recorded for, and each farm's day (20270506210000).
-- Run AFTER applying it; before, the preview does not exist. Ends in RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'.
-- Invented farms and fields; no product, so no stock and no bill. The tank-stock job's finished passes are written with triggers off.
--   1. Tank-stock job of farm A: one field sprayed two days ago under A and yesterday under B, and a field of C with no split sprayed
--      three days ago. All three are on the list, each with its own last day; the shared field may be shown to neither A nor B.
--      Another field of C with no split, added in the field under B four days ago, counts for B: B's day stays yesterday.
--   2. Ordinary job of A: a sprayed field of C with no split anywhere is recorded for C, not A.
--   3. Preview and saved notice agree; the preview gives no address; it refuses while a correction is open.
--   4. A sales rep with only Field Invoices may ask; with both pages off, or as an applicator, not.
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
    (v_rep, v_rep || '@fixture.example.test', '[SMOKE] NF rep', 'sales_rep', true), (v_app, v_app || '@fixture.example.test', '[SMOKE] NF applicator', 'applicator', true);
  INSERT INTO public.customers (id, farm_name, email) VALUES
    (v_a, 'A [SMOKE] NF ' || v_tag, 'a-' || v_tag || '@example.invalid'), (v_b, 'B [SMOKE] NF ' || v_tag, 'b-' || v_tag || '@example.invalid'), (v_c, 'C [SMOKE] NF ' || v_tag, NULL);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (v_f1, v_a, '[SMOKE] NF one', 40), (v_f2, v_c, '[SMOKE] NF two', 40), (v_f3, v_c, '[SMOKE] NF three', 40);
  INSERT INTO public.field_billing_split_versions (id, field_id, version_number, effective_from) VALUES (v_v1, v_f1, 1, v_day - 30), (v_v2, v_f1, 2, v_day - 1);
  INSERT INTO public.field_billing_split_payers (version_id, customer_id, product_share_micro_pct, application_share_micro_pct)
    VALUES (v_v1, v_a, 100000000, 100000000), (v_v2, v_b, 100000000, 100000000);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by) VALUES
    (v_job, '[SMOKE] NF ' || v_job, v_a, v_day - 9, 'completed', 80, 'batch', v_admin), (v_plain, '[SMOKE] NF ' || v_plain, v_a, v_day - 9, 'in_progress', 40, 'at_completion', v_admin);
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (v_job, v_f1, 40, 0), (v_job, v_f2, 40, 1), (v_plain, v_f2, 40, 0);
  FOR v_case IN SELECT * FROM (VALUES (v_f1, 2, NULL::uuid), (v_f1, 1, NULL), (v_f2, 3, NULL), (v_f3, 4, v_b)) AS t(field_id, days_ago, added_under) LOOP
    v_pass := gen_random_uuid();
    INSERT INTO public.job_applied_records (id, job_id, applied_acres, application_date, spray_date) VALUES (v_pass, v_job, 10, v_day - v_case.days_ago, v_day - v_case.days_ago);
    INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres, extra_field, extra_added_under_customer_id)
      VALUES (v_pass, v_case.field_id, 10, v_case.added_under IS NOT NULL, v_case.added_under);
  END LOOP;
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM public.complete_job(v_plain, jsonb_build_object('field_acres', jsonb_build_array(jsonb_build_object('field_id', v_f2, 'acres_applied', 40))), v_admin, 'smoke-nf-done-' || v_tag);
  v_seen := public.preview_job_post_notice(v_job);
  v_sent := public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, 'smoke-nf-' || v_tag);
  RESET ROLE;
  -- Every item by name: a missing one would read as null and slip through a plain comparison.
  IF (SELECT string_agg(k, ',' ORDER BY k COLLATE "C") FROM jsonb_object_keys(v_seen) k) IS DISTINCT FROM 'farms,job_id' OR v_seen->>'job_id' IS DISTINCT FROM v_job::text
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_seen->'farms') f WHERE (SELECT string_agg(k, ',' ORDER BY k COLLATE "C") FROM jsonb_object_keys(f) k)
          IS DISTINCT FROM 'account_number,customer_id,day_source,farm_name,field_ids,has_email,spray_day') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the preview gives other items than expected: %', v_seen;
  END IF;
  SELECT string_agg(left(f->>'farm_name', 1) || (v_day - (f->>'spray_day')::date), ' ' ORDER BY f->>'farm_name') INTO v_got FROM jsonb_array_elements(v_seen->'farms') f;
  IF v_got IS DISTINCT FROM 'A2 B1 C3' THEN RAISE EXCEPTION 'SMOKE_FAIL: the preview lists %, expected A2 B1 C3 (farm, days ago)', v_got; END IF;
  IF (SELECT jsonb_object_agg(f->>'customer_id', f->'field_ids') FROM jsonb_array_elements(v_seen->'farms') f)
     IS DISTINCT FROM (SELECT jsonb_object_agg(f->>'customer_id', f->'field_ids') FROM jsonb_array_elements(v_sent->'recipients') f) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the preview gives a farm other fields than the notice records: %', v_seen;
  END IF;
  SELECT string_agg(left(f->>'farm_name', 1) || (v_day - (f->>'spray_day')::date) || ':' || jsonb_array_length(f->'field_ids'), ' ' ORDER BY f->>'farm_name') INTO v_got FROM jsonb_array_elements(v_sent->'recipients') f;
  IF v_got IS DISTINCT FROM 'A2:0 B1:1 C3:1' THEN RAISE EXCEPTION 'SMOKE_FAIL: the notice was recorded for %, expected A2:0 B1:1 C3:1 (farm, days ago, fields it may be shown)', v_got; END IF;
  IF v_seen::text LIKE '%@%' THEN RAISE EXCEPTION 'SMOKE_FAIL: the preview gives an address'; END IF;
  SELECT count(*) INTO v_n FROM public.job_notifications WHERE job_id = v_job;
  IF v_n <> 3 THEN RAISE EXCEPTION 'SMOKE_FAIL: % notices saved, expected 3', v_n; END IF;

  SET LOCAL ROLE authenticated;
  v_seen := public.preview_job_post_notice(v_plain);
  RESET ROLE;
  IF jsonb_array_length(v_seen->'farms') IS DISTINCT FROM 1 OR v_seen->'farms'->0->>'customer_id' IS DISTINCT FROM v_c::text
     OR (v_seen->'farms'->0->>'has_email')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'SMOKE_FAIL: an ordinary job with a field of C and no split lists %', v_seen->'farms';
  END IF;
  UPDATE public.application_records SET being_corrected = true WHERE source_type = 'job' AND source_id = v_plain;

  -- who, the pages switched off, the job, the refusal expected (NULL: answered).
  FOR v_case IN SELECT * FROM (VALUES
      (v_admin, NULL::text[], v_plain, 'APPLICATION_RECORD_BEING_CORRECTED%'), (v_rep, '{jobs}'::text[], v_job, NULL),
      (v_rep, '{jobs,field-invoices}'::text[], v_job, 'PAGE_ACCESS_DENIED%'), (v_app, NULL::text[], v_job, 'INSUFFICIENT_ROLE%')) AS t(who, off, job, refusal) LOOP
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
      PERFORM public.preview_job_post_notice(v_case.job);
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
