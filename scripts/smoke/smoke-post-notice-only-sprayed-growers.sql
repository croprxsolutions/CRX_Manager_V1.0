-- ============================================================================
-- SMOKE TEST (rolled back by design): the notice after spraying goes only to customers with acres sprayed (20270504130000).
-- Run AFTER applying it; before, the second case fails. Ends in RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'.
-- Jobs are completed through the real complete_job as an admin. Invented customers and fields; no product, so no stock.
--   1. One payer; two growers with one at 0 (either one, the job's own customer too); a shared field; a job-only payer.
--   2. A field added in the field counts for the customer stored on its pass, and nobody new is told. Skipped once 20270507010000
--      is applied: from then on billing's own answer decides on a field-work job (smoke-notice-farms-and-days.sql).
--   3. An older completion record without the sprayed marker is read the same way; one with no field rows does not say who
--      was sprayed, so everyone on the job is told as before.
--   4. A job with no fields still tells its customer, unless its spray record lists fields: then the record decides.
--      The activity line names the job's customer only when that customer was told.
--   5. Nobody sprayed (all 0, or ended unsprayed): NO_RECIPIENTS, and no notice, activity or retry receipt is saved.
--   6. A retry with the same key returns the first answer and saves nothing more, less any customer who does not qualify
--      now; the applicator is still refused.
-- ============================================================================
DO $smoke$
DECLARE
  v_sfx text := substr(gen_random_uuid()::text, 1, 8);
  v_admin uuid; v_applicator uuid := gen_random_uuid();
  v_a uuid := gen_random_uuid(); v_b uuid := gen_random_uuid(); v_c uuid := gen_random_uuid();
  v_fa uuid := gen_random_uuid(); v_fa2 uuid := gen_random_uuid(); v_fb uuid := gen_random_uuid(); v_fs uuid := gen_random_uuid();
  v_job uuid; v_pass uuid; v_rec uuid; v_case jsonb; v_f jsonb; v_got text; v_key text; v_first jsonb; v_again jsonb; v_n bigint;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: no admin'; END IF;
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email) VALUES (v_applicator, v_applicator::text || '@fixture.example.test');
  INSERT INTO public.profiles (id, email, full_name, role, is_active)
    VALUES (v_applicator, v_applicator::text || '@fixture.example.test', '[SMOKE] PNS applicator', 'applicator', true);
  INSERT INTO public.customers (id, farm_name, email) VALUES
    (v_a, 'A [SMOKE] PNS ' || v_sfx, 'a-' || v_sfx || '@example.invalid'),
    (v_b, 'B [SMOKE] PNS ' || v_sfx, 'b-' || v_sfx || '@example.invalid'),
    (v_c, 'C [SMOKE] PNS ' || v_sfx, NULL);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES
    (v_fa, v_a, '[SMOKE] PNS a', 100), (v_fa2, v_a, '[SMOKE] PNS a2', 100), (v_fb, v_b, '[SMOKE] PNS b', 100), (v_fs, v_a, '[SMOKE] PNS shared', 100);
  -- Fields a and a2 have no saved payer, so the job's customer pays on them.
  INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES
    (v_fb, v_b, 100, true), (v_fs, v_a, 60, true), (v_fs, v_b, 40, false);
  SET LOCAL session_replication_role = origin;

  FOR v_case IN SELECT * FROM jsonb_array_elements(jsonb_build_array(
    -- name, the job's customer, [field, planned, sprayed], a job-only payer on the first field, who must be told
    jsonb_build_object('name', 'one payer, one of two fields at 0', 'customer', v_a, 'want', 'A',
      'fields', jsonb_build_array(jsonb_build_array(v_fa, 60, 30), jsonb_build_array(v_fa2, 40, 0))),
    jsonb_build_object('name', 'two growers, the second at 0', 'customer', v_a, 'want', 'A',
      'fields', jsonb_build_array(jsonb_build_array(v_fa, 60, 30), jsonb_build_array(v_fb, 40, 0))),
    jsonb_build_object('name', 'two growers, the job''s own customer at 0', 'customer', v_a, 'want', 'B',
      'fields', jsonb_build_array(jsonb_build_array(v_fa, 60, 0), jsonb_build_array(v_fb, 40, 40))),
    jsonb_build_object('name', 'two growers, both sprayed', 'customer', v_a, 'want', 'AB',
      'fields', jsonb_build_array(jsonb_build_array(v_fa, 60, 60), jsonb_build_array(v_fb, 40, 1))),
    jsonb_build_object('name', 'a shared field sprayed, one payer''s own field at 0', 'customer', v_a, 'want', 'AB',
      'fields', jsonb_build_array(jsonb_build_array(v_fs, 60, 60), jsonb_build_array(v_fb, 40, 0))),
    jsonb_build_object('name', 'a job-only payer at 0', 'customer', v_a, 'want', 'B', 'share', v_c,
      'fields', jsonb_build_array(jsonb_build_array(v_fa, 60, 0), jsonb_build_array(v_fb, 40, 40))),
    jsonb_build_object('name', 'a job-only payer sprayed', 'customer', v_a, 'want', 'C', 'share', v_c,
      'fields', jsonb_build_array(jsonb_build_array(v_fa, 60, 60), jsonb_build_array(v_fb, 40, 0))),
    jsonb_build_object('name', 'no fields', 'customer', v_a, 'want', 'A', 'fields', '[]'::jsonb),
    jsonb_build_object('name', 'no plan, nothing sprayed', 'customer', v_a, 'want', 'nobody',
      'fields', jsonb_build_array(jsonb_build_array(v_fa, 0, 0), jsonb_build_array(v_fb, 0, 0)))
  )) LOOP
    v_job := gen_random_uuid();
    v_key := 'smoke-pns-' || v_job;
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by)
      VALUES (v_job, '[SMOKE] PNS ' || v_job, (v_case->>'customer')::uuid, current_date, 'in_progress',
              COALESCE((SELECT sum((f->>1)::numeric) FROM jsonb_array_elements(v_case->'fields') f), 0), 'at_completion', v_admin);
    FOR v_f IN SELECT f FROM jsonb_array_elements(v_case->'fields') f LOOP
      INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (v_job, (v_f->>0)::uuid, (v_f->>1)::numeric, 0);
      IF v_case ? 'share' AND v_f->>0 = v_fa::text THEN
        INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES (v_job, v_fa, (v_case->>'share')::uuid, 100, true);
      END IF;
    END LOOP;
    IF v_case->>'name' = 'no plan, nothing sprayed' THEN UPDATE public.fields SET total_acres = 0 WHERE id IN (v_fa, v_fb); END IF;
    SET LOCAL session_replication_role = origin;
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    SET LOCAL ROLE authenticated;
    PERFORM public.complete_job(v_job, jsonb_build_object('field_acres', COALESCE((SELECT jsonb_agg(jsonb_build_object('field_id', f->>0, 'acres_applied', f->>2))
      FROM jsonb_array_elements(v_case->'fields') f), '[]'::jsonb)), v_admin, v_key || '-c');
    BEGIN
      v_first := public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, v_key);
      SELECT string_agg(left(r->>'farm_name', 1), '' ORDER BY r->>'farm_name') INTO v_got FROM jsonb_array_elements(v_first->'recipients') r;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'NO_RECIPIENTS: no customer on this job had acres sprayed%' THEN RAISE; END IF;
      v_got := 'nobody';
    END;
    RESET ROLE;
    IF v_got IS DISTINCT FROM v_case->>'want' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: % told %, expected %', v_case->>'name', v_got, v_case->>'want';
    END IF;
    SELECT count(*) INTO v_n FROM public.job_notifications WHERE job_id = v_job;
    IF v_n <> (CASE WHEN v_got = 'nobody' THEN 0 ELSE length(v_got) END) THEN RAISE EXCEPTION 'SMOKE_FAIL: % logged % notices', v_case->>'name', v_n; END IF;

    IF v_got = 'nobody' THEN
      IF EXISTS (SELECT 1 FROM public.idempotency_keys WHERE idempotency_key = v_key)
         OR EXISTS (SELECT 1 FROM public.activity_feed WHERE related_entity_id = v_job AND event_type = 'job_post_notification_sent') THEN
        RAISE EXCEPTION 'SMOKE_FAIL: a refused notice left a receipt or an activity line';
      END IF;
    ELSE
      IF (SELECT count(*) FILTER (WHERE customer_id IS NOT DISTINCT FROM CASE WHEN v_got LIKE '%A%' THEN v_a END) || '/' || count(*)
            FROM public.activity_feed WHERE related_entity_id = v_job AND event_type = 'job_post_notification_sent') <> '1/1' THEN
        RAISE EXCEPTION 'SMOKE_FAIL: the activity line of % names the wrong customer', v_case->>'name';
      END IF;
      SET LOCAL ROLE authenticated;
      v_again := public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, v_key);
      RESET ROLE;
      IF v_again IS DISTINCT FROM v_first OR v_n <> (SELECT count(*) FROM public.job_notifications WHERE job_id = v_job) THEN
        RAISE EXCEPTION 'SMOKE_FAIL: a retry of % did not return the first answer', v_case->>'name';
      END IF;
    END IF;

    IF v_case->>'name' = 'no plan, nothing sprayed' THEN
      -- The record has these fields at 0; taking them off the job afterwards does not make its customer sprayed.
      DELETE FROM public.job_fields WHERE job_id = v_job;
      SET LOCAL ROLE authenticated;
      BEGIN
        PERFORM public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, v_key || '-off');
        RAISE EXCEPTION 'SMOKE_FAIL: a job whose fields at 0 were taken off told its customer';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM NOT LIKE 'NO_RECIPIENTS%' THEN RAISE; END IF;
      END;
      RESET ROLE;
    END IF;

    IF v_case->>'name' = 'two growers, both sprayed' THEN
      -- The key's first answer names A and B. Once B has no acres, a retry leaves B out; once nobody has, it is refused.
      SET LOCAL session_replication_role = replica;
      UPDATE public.application_record_fields SET acres = 0 WHERE field_id = v_fb
        AND application_record_id IN (SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id = v_job);
      SET LOCAL session_replication_role = origin;
      SET LOCAL ROLE authenticated;
      v_again := public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, v_key);
      RESET ROLE;
      IF v_again IS DISTINCT FROM v_first || jsonb_build_object('recipients_with_email', 1, 'recipients', jsonb_build_array(v_first->'recipients'->0))
         OR v_again->'recipients'->0->>'customer_id' <> v_a::text THEN
        RAISE EXCEPTION 'SMOKE_FAIL: a retry after B went to 0 returned %', v_again;
      END IF;
      SET LOCAL session_replication_role = replica;
      UPDATE public.application_record_fields SET acres = 0
        WHERE application_record_id IN (SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id = v_job);
      SET LOCAL session_replication_role = origin;
      SET LOCAL ROLE authenticated;
      BEGIN
        PERFORM public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, v_key);
        RAISE EXCEPTION 'SMOKE_FAIL: a retry with nobody sprayed was not refused';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM NOT LIKE 'NO_RECIPIENTS%' THEN RAISE; END IF;
      END;
      RESET ROLE;
      IF (SELECT count(*) FROM public.job_notifications WHERE job_id = v_job) <> 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: a retry logged a notice'; END IF;
      -- An older record with no field rows does not say who was sprayed: both are told.
      SET LOCAL session_replication_role = replica;
      UPDATE public.application_records SET sprayed_revision = NULL WHERE source_type = 'job' AND source_id = v_job;
      DELETE FROM public.application_record_fields
        WHERE application_record_id IN (SELECT id FROM public.application_records WHERE source_type = 'job' AND source_id = v_job);
      SET LOCAL session_replication_role = origin;
      SET LOCAL ROLE authenticated;
      v_again := public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, v_key || '-unclear');
      RESET ROLE;
      IF jsonb_array_length(v_again->'recipients') <> 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: an unclear older record told %', v_again->'recipients'; END IF;
    END IF;

    IF v_case->>'name' = 'two growers, the second at 0' THEN
      IF NOT v_first ?& ARRAY['success', 'recipients_with_email', 'recipients_without_email', 'recipients']
         OR NOT v_first->'recipients'->0 ?& ARRAY['notification_id', 'customer_id', 'farm_name', 'email', 'has_email', 'email_idempotency_key', 'is_primary'] THEN
        RAISE EXCEPTION 'SMOKE_FAIL: the answer lost a field';
      END IF;
      -- An older completion record has no sprayed marker; its fields' acres are read the same way.
      SET LOCAL session_replication_role = replica;
      UPDATE public.application_records SET sprayed_revision = NULL WHERE source_type = 'job' AND source_id = v_job;
      SET LOCAL session_replication_role = origin;
      SET LOCAL ROLE authenticated;
      v_again := public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, v_key || '-old');
      RESET ROLE;
      IF jsonb_array_length(v_again->'recipients') <> 1 OR v_again->'recipients'->0->>'customer_id' <> v_a::text THEN
        RAISE EXCEPTION 'SMOKE_FAIL: an older record told %', v_again->'recipients';
      END IF;
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_applicator, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', v_applicator::text, true);
      SET LOCAL ROLE authenticated;
      BEGIN
        PERFORM public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_applicator, v_key || '-app');
        RAISE EXCEPTION 'SMOKE_FAIL: an applicator was not refused';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM NOT LIKE 'INSUFFICIENT_ROLE%' THEN RAISE; END IF;
      END;
      RESET ROLE;
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
      PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
    END IF;
  END LOOP;

  IF to_regprocedure('public._job_post_notice_farms(uuid)') IS NULL THEN
  -- A field-work job files one record per pass. Planned: a (0 acres) and b (sprayed 0 as planned). Sprayed: field a2, added
  -- in the field, with grower A stored on the pass. Only A is told; then the pass is stored under C, who is not on the job.
  v_job := gen_random_uuid(); v_pass := gen_random_uuid(); v_rec := gen_random_uuid();
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by)
    VALUES (v_job, '[SMOKE] PNS ' || v_job, v_a, current_date, 'completed', 100, 'batch', v_admin);
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (v_job, v_fa, 60, 0), (v_job, v_fb, 40, 1);
  INSERT INTO public.job_applied_records (id, job_id, applied_acres, application_date) VALUES (v_pass, v_job, 40, current_date);
  INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres, extra_field, extra_added_under_customer_id)
    VALUES (v_pass, v_fa2, 40, true, v_a);
  INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, application_date, product_data, job_applied_record_id)
    VALUES (v_rec, '[SMOKE] PNS ' || v_sfx, 'job', v_job, v_a, current_date, '[]'::jsonb, v_pass);
  INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES (v_rec, v_fa2, 40, 0);
  SET LOCAL session_replication_role = origin;
  SET LOCAL ROLE authenticated;
  v_first := public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, 'smoke-pns-extra-' || v_sfx);
  RESET ROLE;
  IF jsonb_array_length(v_first->'recipients') <> 1 OR v_first->'recipients'->0->>'customer_id' <> v_a::text THEN
    RAISE EXCEPTION 'SMOKE_FAIL: an added field told %', v_first->'recipients';
  END IF;
  SET LOCAL session_replication_role = replica;
  UPDATE public.job_applied_record_fields SET extra_added_under_customer_id = v_c WHERE application_record_id = v_pass;
  SET LOCAL session_replication_role = origin;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, 'smoke-pns-extra-c-' || v_sfx);
    RAISE EXCEPTION 'SMOKE_FAIL: a customer who is not on the job was told';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'NO_RECIPIENTS%' THEN RAISE; END IF;
  END;
  RESET ROLE;
  -- With no planned field left, only the added field stored under C was sprayed: the job's own customer is not told. Stored
  -- under the job's customer, that customer is.
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.job_fields WHERE job_id = v_job;
  SET LOCAL session_replication_role = origin;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, 'smoke-pns-extra-only-' || v_sfx);
    RAISE EXCEPTION 'SMOKE_FAIL: the job''s customer was told about another customer''s added field';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'NO_RECIPIENTS%' THEN RAISE; END IF;
  END;
  RESET ROLE;
  SET LOCAL session_replication_role = replica;
  UPDATE public.job_applied_record_fields SET extra_added_under_customer_id = v_a WHERE application_record_id = v_pass;
  SET LOCAL session_replication_role = origin;
  SET LOCAL ROLE authenticated;
  v_first := public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, 'smoke-pns-extra-own-' || v_sfx);
  RESET ROLE;
  IF jsonb_array_length(v_first->'recipients') <> 1 OR v_first->'recipients'->0->>'customer_id' <> v_a::text THEN
    RAISE EXCEPTION 'SMOKE_FAIL: an added field on a job without fields told %', v_first->'recipients';
  END IF;
  -- A pass record says what was sprayed even with no field rows: nobody.
  SET LOCAL session_replication_role = replica;
  DELETE FROM public.application_record_fields WHERE application_record_id = v_rec;
  SET LOCAL session_replication_role = origin;
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, 'smoke-pns-pass-empty-' || v_sfx);
    RAISE EXCEPTION 'SMOKE_FAIL: a pass record without field rows told someone';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'NO_RECIPIENTS%' THEN RAISE; END IF;
  END;
  RESET ROLE;
  END IF;

  -- Ended unsprayed: completed with no spray record, with fields and without.
  FOR v_n IN 0..1 LOOP
    v_job := gen_random_uuid();
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by, field_ended_unsprayed_at, field_ended_unsprayed_by)
      VALUES (v_job, '[SMOKE] PNS ' || v_job, v_a, current_date, 'completed', 60, 'batch', v_admin, now(), v_admin);
    IF v_n = 1 THEN INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (v_job, v_fa, 60, 0); END IF;
    SET LOCAL session_replication_role = origin;
    SET LOCAL ROLE authenticated;
    BEGIN
      PERFORM public.record_job_post_notifications(v_job, '[SMOKE] subject', '[SMOKE] message', v_admin, 'smoke-pns-ended-' || v_job);
      RAISE EXCEPTION 'SMOKE_FAIL: a job ended unsprayed told its customer';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'NO_RECIPIENTS%' THEN RAISE; END IF;
    END;
    RESET ROLE;
  END LOOP;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
