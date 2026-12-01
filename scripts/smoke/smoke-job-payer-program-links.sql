-- Run only on a disposable migrated database. The sentinel rolls back every fixture.
DO $smoke$
DECLARE
  v_actor uuid;
  v_driver uuid := gen_random_uuid();
  v_rep uuid := gen_random_uuid();
  v_booking_rep uuid := gen_random_uuid();
  v_office uuid := gen_random_uuid();
  v_product uuid;
  v_pricing jsonb;
  v_owner uuid;
  v_payer uuid;
  v_wrong_payer uuid;
  v_unavailable_payer uuid;
  v_field uuid;
  v_wrong_field uuid;
  v_job uuid;
  v_standalone_job uuid;
  v_save_payload jsonb;
  v_fields_payload jsonb;
  v_owner_only jsonb;
  v_constraint text;
  v_record uuid;
  v_owner_quote uuid;
  v_payer_quote uuid;
  v_wrong_season_quote uuid;
  v_owner_section uuid;
  v_payer_section uuid;
  v_other_section uuid;
  v_wrong_field_section uuid;
  v_wrong_season_section uuid;
  v_unavailable_section uuid;
  v_denied_actor uuid;
  v_result jsonb;
  v_report jsonb;
  v_summary jsonb;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_season integer := public.current_season();
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  SELECT id INTO STRICT v_actor FROM public.profiles WHERE is_active AND role = 'admin' ORDER BY id LIMIT 1;
  PERFORM set_config('request.jwt.claim.sub', v_actor::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',v_actor,'role','authenticated')::text, true);
  INSERT INTO auth.users (id, email) VALUES
    (v_driver, 'payer-smoke-driver-' || v_tag || '@example.invalid'),
    (v_rep, 'payer-smoke-rep-' || v_tag || '@example.invalid'),
    (v_booking_rep, 'payer-smoke-booking-rep-' || v_tag || '@example.invalid'),
    (v_office, 'payer-smoke-office-' || v_tag || '@example.invalid');
  INSERT INTO public.profiles (id, email, full_name, role, is_active, denied_pages) VALUES
    (v_driver, 'payer-smoke-driver-' || v_tag || '@example.invalid', 'Smoke Driver', 'driver', true, '{}'),
    (v_rep, 'payer-smoke-rep-' || v_tag || '@example.invalid', 'Smoke Rep', 'sales_rep', true, ARRAY['program-tracker']),
    (v_booking_rep, 'payer-smoke-booking-rep-' || v_tag || '@example.invalid', 'Smoke Booking Rep', 'sales_rep', true, '{}'),
    (v_office, 'payer-smoke-office-' || v_tag || '@example.invalid', 'Smoke Office', 'office', true, '{}')
    ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_active = true, denied_pages = EXCLUDED.denied_pages;
  INSERT INTO public.products (product_name, unit_size, epa_registration, product_form, inventory_unit)
    VALUES ('QA program product ' || v_tag, 'Gal', '999999-99999', 'liquid', 'Gal') RETURNING id INTO v_product;
  v_pricing := public.preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
    'product_id',v_product,'row_version',1,'pricing_mode','price_driven',
    'new_cost','1.00','tier1_price','2.00','tier2_price','2.00','tier3_price','2.00'
  )),v_actor,'payer-proof-price-preview-' || v_tag);
  IF v_pricing->>'status' IS DISTINCT FROM 'previewed'
     OR (v_pricing->>'apply_allowed')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SMOKE_SETUP pricing was not approved for the fixture: %',v_pricing;
  END IF;
  PERFORM public.apply_product_pricing_change_set((v_pricing->>'change_set_id')::uuid,
    v_pricing->>'request_fingerprint',v_actor,'payer-proof-price-apply-' || v_tag);

  INSERT INTO public.customers (farm_name) VALUES ('QA owner ' || v_tag) RETURNING id INTO v_owner;
  INSERT INTO public.customers (farm_name) VALUES ('QA payer ' || v_tag) RETURNING id INTO v_payer;
  INSERT INTO public.customers (farm_name) VALUES ('QA unbilled farm ' || v_tag) RETURNING id INTO v_wrong_payer;
  INSERT INTO public.fields (customer_id, field_name, total_acres)
    VALUES (v_owner, 'QA shared field ' || v_tag, 10) RETURNING id INTO v_field;
  INSERT INTO public.fields (customer_id, field_name, total_acres)
    VALUES (v_owner, 'QA unrelated field ' || v_tag, 10) RETURNING id INTO v_wrong_field;
  INSERT INTO public.quotes (quote_number, customer_id, created_by, is_planned, season)
    VALUES ('SMOKE-LINK-OWNER-' || v_tag, v_owner, v_booking_rep, true, v_season) RETURNING id INTO v_owner_quote;
  INSERT INTO public.quotes (quote_number, customer_id, created_by, is_planned, season)
    VALUES ('SMOKE-LINK-PAYER-' || v_tag, v_payer, v_actor, true, v_season) RETURNING id INTO v_payer_quote;
  INSERT INTO public.quotes (quote_number, customer_id, created_by, is_planned, season)
    VALUES ('SMOKE-LINK-OTHER-SEASON-' || v_tag, v_payer, v_actor, true, v_season + 1) RETURNING id INTO v_wrong_season_quote;
  INSERT INTO public.quote_sections (quote_id, section_name, field_id)
    VALUES (v_owner_quote, 'Owner plan', v_field) RETURNING id INTO v_owner_section;
  INSERT INTO public.quote_sections (quote_id, section_name, sort_order)
    VALUES (v_payer_quote, 'Explicit payer plan', 0) RETURNING id INTO v_payer_section;
  INSERT INTO public.quote_sections (quote_id, section_name, sort_order)
    VALUES (v_payer_quote, 'Unselected payer plan', 1) RETURNING id INTO v_other_section;
  INSERT INTO public.quote_sections (quote_id, section_name, field_id, sort_order)
    VALUES (v_payer_quote, 'Wrong field plan', v_wrong_field, 2) RETURNING id INTO v_wrong_field_section;
  INSERT INTO public.quote_sections (quote_id, section_name)
    VALUES (v_wrong_season_quote, 'Wrong season plan') RETURNING id INTO v_wrong_season_section;
  INSERT INTO public.quote_items (quote_id, section_id, product_id, acres, price_per_unit)
    VALUES (v_owner_quote,v_owner_section,v_product,10,1),
      (v_payer_quote,v_payer_section,v_product,10,1),
      (v_payer_quote,v_other_section,v_product,10,1);
  INSERT INTO public.jobs (job_number, customer_id, status, job_date, season, total_acres,
      quote_id, quote_section_id, created_by)
    VALUES ('SMOKE-LINK-' || v_tag, v_owner, 'scheduled', v_today, v_season + 1, 10,
      v_owner_quote, v_owner_section, v_actor) RETURNING id INTO v_job;
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES (v_job,v_field,10);
  INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary)
    VALUES (v_job,v_field,v_owner,60,true), (v_job,v_field,v_payer,40,false);

  SET LOCAL ROLE authenticated;
  IF has_table_privilege(current_user, 'public.job_payer_program_links', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL browser role has direct link-table access';
  END IF;
  IF NOT public.get_job_payer_program_links(v_job) @>
    jsonb_build_array(jsonb_build_object('payer_id',v_payer,'field_id',v_field,'section_id',NULL,'can_edit',true)) THEN
    RAISE EXCEPTION 'SMOKE_FAIL saved payer plan options missing';
  END IF;
  BEGIN
    PERFORM public.set_job_payer_program_link(v_job,NULL,NULL,NULL,NULL,'missing-target-' || v_tag);
    RAISE EXCEPTION 'SMOKE_FAIL unlink without a field or payer returned success';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYER_PROGRAM_PLAN_UNAVAILABLE' THEN RAISE; END IF;
  END;
  FOREACH v_unavailable_section IN ARRAY ARRAY[v_owner_section,v_wrong_field_section,v_wrong_season_section] LOOP
    BEGIN
      PERFORM public.set_job_payer_program_link(v_job,v_field,v_payer,v_unavailable_section,NULL,'wrong-' || v_tag);
      RAISE EXCEPTION 'SMOKE_FAIL unrelated plan accepted';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'PAYER_PROGRAM_PLAN_UNAVAILABLE' THEN RAISE; END IF;
    END;
  END LOOP;
  FOREACH v_unavailable_payer IN ARRAY ARRAY[v_owner,v_wrong_payer] LOOP
    BEGIN
      PERFORM public.set_job_payer_program_link(v_job,v_field,v_unavailable_payer,v_payer_section,NULL,'wrong-payer-' || v_tag);
      RAISE EXCEPTION 'SMOKE_FAIL an owner or unbilled farm was accepted as the payer';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'PAYER_PROGRAM_PLAN_UNAVAILABLE' THEN RAISE; END IF;
    END;
  END LOOP;
  BEGIN
    PERFORM public.set_job_payer_program_link(v_job,v_field,v_payer,v_payer_section,NULL,E'bad\tkey');
    RAISE EXCEPTION 'SMOKE_FAIL nonprinting replay key accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'IDEMPOTENCY_KEY_REQUIRED' THEN RAISE; END IF;
  END;
  v_result := public.set_job_payer_program_link(v_job,v_field,v_payer,v_payer_section,NULL,'link-' || v_tag);
  IF v_result IS DISTINCT FROM public.set_job_payer_program_link(v_job,v_field,v_payer,v_payer_section,NULL,'link-' || v_tag) THEN
    RAISE EXCEPTION 'SMOKE_FAIL same request did not replay exactly';
  END IF;
  BEGIN
    PERFORM public.set_job_payer_program_link(v_job,v_field,v_payer,v_other_section,v_payer_section,'link-' || v_tag);
    RAISE EXCEPTION 'SMOKE_FAIL replay key accepted a different request';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'IDEMPOTENCY_INTENT_MISMATCH' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.set_job_payer_program_link(v_job,v_field,v_payer,v_other_section,NULL,'stale-' || v_tag);
    RAISE EXCEPTION 'SMOKE_FAIL stale selection replaced a link';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYER_PROGRAM_LINK_CHANGED' THEN RAISE; END IF;
  END;
  SELECT item INTO STRICT v_result FROM jsonb_array_elements(public.get_payer_program_completion(v_season)) AS rows(item)
    WHERE item->>'section_id' = v_payer_section::text;
  IF NOT (v_result @> '{"completed_acres":0,"job_count":0,"status":"not_started"}') THEN
    RAISE EXCEPTION 'SMOKE_FAIL a plan link counted unconfirmed work: %',v_result;
  END IF;

  RESET ROLE;
  IF (SELECT count(*) FROM public.job_payer_program_link_events
      WHERE job_id = v_job AND field_id = v_field AND payer_id = v_payer
        AND previous_section_id IS NULL AND section_id = v_payer_section AND performed_by = v_actor
        AND description = format('Paying farm program for QA shared field %s changed from no plan to SMOKE-LINK-PAYER-%s · Explicit payer plan (section 1)',
          v_tag, v_tag)) <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL audit did not record the field and plan once';
  END IF;
  INSERT INTO public.job_applied_records (job_id, application_date, created_by, applied_acres)
    VALUES (v_job,v_today,v_actor,4) RETURNING id INTO v_record;
  INSERT INTO public.job_applied_record_fields (application_record_id, field_id, applied_acres)
    VALUES (v_record,v_field,4);
  INSERT INTO public.job_applied_records (job_id, application_date, created_by, applied_acres)
    VALUES (v_job,v_today,v_actor,5);

  SET LOCAL ROLE authenticated;
  v_report := public.get_payer_program_completion(v_season);
  IF NOT (v_report @> jsonb_build_array(
    jsonb_build_object('section_id',v_owner_section,'completed_acres',4,'job_count',1),
    jsonb_build_object('section_id',v_payer_section,'completed_acres',4,'job_count',1,'status','in_progress'),
    jsonb_build_object('section_id',v_other_section,'completed_acres',0,'job_count',0)
  )) THEN
    RAISE EXCEPTION 'SMOKE_FAIL linked work was omitted, counted twice, or credited to the wrong plan: %',v_report;
  END IF;
  v_summary := public.get_program_progress_summary();
  IF v_summary IS DISTINCT FROM (
    SELECT jsonb_build_object('completion_pct', COALESCE(ROUND(AVG(LEAST((item->>'completion_pct')::numeric, 100))), 0))
    FROM jsonb_array_elements(v_report) AS report(item)
  ) OR (v_summary->>'completion_pct')::numeric <= 0 THEN
    RAISE EXCEPTION 'SMOKE_FAIL Today did not return just the expected program percentage';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',v_rep,'role','authenticated')::text, true);
  IF NOT (public.get_program_completion(v_season) @> jsonb_build_array(
      jsonb_build_object('section_id',v_owner_section,'completed_acres',4),
      jsonb_build_object('section_id',v_payer_section,'completed_acres',0)))
      OR public.get_program_progress_summary() IS DISTINCT FROM v_summary THEN
    RAISE EXCEPTION 'SMOKE_FAIL a rep without Tracker access received payer details or lost the Today aggregate';
  END IF;
  BEGIN
    PERFORM public.get_payer_program_completion(v_season);
    RAISE EXCEPTION 'SMOKE_FAIL a rep without Tracker access could read payer plan totals';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'PAYER_PROGRAM_TRACKER_ACCESS_DENIED' THEN RAISE; END IF;
  END;
  BEGIN
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', v_actor::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',v_actor,'role','authenticated')::text, true);
    UPDATE public.profiles SET denied_pages = ARRAY['jobs'] WHERE id = v_rep;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',v_rep,'role','authenticated')::text, true);
    IF NOT (public.get_payer_program_completion(v_season) @> jsonb_build_array(jsonb_build_object(
        'section_id',v_payer_section,'completed_acres',4))) THEN
      RAISE EXCEPTION 'SMOKE_FAIL Tracker access without Jobs lost payer plan totals';
    END IF;
    BEGIN
      PERFORM public.get_job_payer_program_links(v_job);
      RAISE EXCEPTION 'SMOKE_FAIL Tracker access without Jobs could read specific payer links';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RAISE SQLSTATE 'PZ001' USING MESSAGE = 'Restore the rep access fixture';
  EXCEPTION WHEN SQLSTATE 'PZ001' THEN NULL;
  END;
  FOREACH v_denied_actor IN ARRAY ARRAY[v_driver,v_rep,v_office,NULL::uuid] LOOP
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_denied_actor::text, ''), true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',v_denied_actor,'role','authenticated')::text, true);
    BEGIN
      PERFORM public.get_job_payer_program_links(v_job);
      RAISE EXCEPTION 'SMOKE_FAIL denied user could read payer programs';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM public.set_job_payer_program_link(v_job,v_field,v_payer,NULL,v_payer_section,'denied-' || v_tag);
      RAISE EXCEPTION 'SMOKE_FAIL denied user could write payer programs';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_actor::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',v_actor,'role','authenticated')::text, true);
  UPDATE public.profiles SET denied_pages = '{}' WHERE id = v_rep;
  INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
    VALUES ('updated','Ordinary job event',v_actor,'job',v_job,v_payer);
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_office::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',v_office,'role','authenticated')::text, true);
  IF EXISTS (SELECT 1 FROM public.activity_feed WHERE related_entity_id = v_job AND description LIKE 'Paying farm program%')
     OR NOT EXISTS (SELECT 1 FROM public.activity_feed WHERE related_entity_id = v_job AND description = 'Ordinary job event') THEN
    RAISE EXCEPTION 'SMOKE_FAIL the shared feed leaked a link event or lost ordinary activity';
  END IF;
  IF has_table_privilege(current_user, 'public.job_payer_program_link_events', 'SELECT,INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL browser role has direct payer audit access';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',v_rep,'role','authenticated')::text, true);
  IF NOT (public.get_job_payer_program_links(v_job) @> jsonb_build_array(jsonb_build_object(
      'field_id',v_field,'payer_id',v_payer,'section_id',v_payer_section,'can_edit',false))) THEN
    RAISE EXCEPTION 'SMOKE_FAIL another sales rep did not get a read-only link';
  END IF;
  BEGIN
    PERFORM public.set_job_payer_program_link(v_job,v_field,v_payer,v_other_section,v_payer_section,'another-rep-' || v_tag);
    RAISE EXCEPTION 'SMOKE_FAIL another sales rep changed the booking attribution';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'PAYER_PROGRAM_NOT_OWNER' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claim.sub', v_booking_rep::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',v_booking_rep,'role','authenticated')::text, true);
  v_result := public.set_job_payer_program_link(v_job,v_field,v_payer,v_other_section,v_payer_section,'switch-' || v_tag);
  IF NOT (v_result @> jsonb_build_object('success',true,'section_id',v_other_section)) OR
     NOT (public.get_payer_program_completion(v_season) @> jsonb_build_array(
       jsonb_build_object('section_id',v_payer_section,'completed_acres',0),
       jsonb_build_object('section_id',v_other_section,'completed_acres',4))) THEN
    RAISE EXCEPTION 'SMOKE_FAIL switching linked plans did not move the credit';
  END IF;
  PERFORM public.set_job_payer_program_link(v_job,v_field,v_payer,v_payer_section,v_other_section,'switch-back-' || v_tag);
  PERFORM set_config('request.jwt.claim.sub', v_actor::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',v_actor,'role','authenticated')::text, true);

  RESET ROLE;
  IF (SELECT count(*) FROM public.job_payer_program_link_events
      WHERE job_id = v_job AND field_id = v_field AND payer_id = v_payer
        AND previous_section_id = v_payer_section AND section_id = v_other_section AND performed_by = v_booking_rep
        AND description = format('Paying farm program for QA shared field %s changed from SMOKE-LINK-PAYER-%s · Explicit payer plan (section 1) to SMOKE-LINK-PAYER-%s · Unselected payer plan (section 2)',
          v_tag, v_tag, v_tag)) <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL a plan switch did not record both plan names';
  END IF;
  UPDATE public.quote_sections SET field_id = v_wrong_field WHERE id = v_payer_section;
  IF NOT (public.get_payer_program_completion(v_season) @> jsonb_build_array(jsonb_build_object(
      'section_id',v_payer_section,'completed_acres',0))) THEN
    RAISE EXCEPTION 'SMOKE_FAIL a plan on a different field kept the payer credit';
  END IF;
  UPDATE public.quote_sections SET field_id = NULL WHERE id = v_payer_section;
  BEGIN
    UPDATE public.quote_sections SET section_name = 'Explicit payer plan' WHERE id = v_other_section;
    IF (SELECT count(DISTINCT choice->>'label')
        FROM jsonb_array_elements(public.get_job_payer_program_links(v_job)) link
        CROSS JOIN LATERAL jsonb_array_elements(link->'options') choice
        WHERE choice->>'id' IN (v_payer_section::text, v_other_section::text)) <> 2 THEN
      RAISE EXCEPTION 'SMOKE_FAIL two same-named sections cannot be distinguished';
    END IF;
    RAISE SQLSTATE 'PZ001' USING MESSAGE = 'Restore the other plan name for the remaining cases';
  EXCEPTION WHEN SQLSTATE 'PZ001' THEN NULL;
  END;
  BEGIN
    UPDATE public.quotes SET season = v_season WHERE id = v_wrong_season_quote;
    UPDATE public.quote_sections SET quote_id = v_wrong_season_quote WHERE id = v_payer_section;
    IF public.get_job_payer_program_links(v_job) @> jsonb_build_array(jsonb_build_object(
        'field_id',v_field,'payer_id',v_payer,'options',jsonb_build_array(jsonb_build_object('id',v_payer_section)))) THEN
      RAISE EXCEPTION 'SMOKE_FAIL a section moved to a different quote still looks active';
    END IF;
    BEGIN
      PERFORM public.set_job_payer_program_link(v_job,v_field,v_payer,v_payer_section,v_payer_section,'moved-' || v_tag);
      RAISE EXCEPTION 'SMOKE_FAIL a moved section was silently linked to a different quote';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'PAYER_PROGRAM_PLAN_UNAVAILABLE' THEN RAISE; END IF;
    END;
    RAISE SQLSTATE 'PZ001' USING MESSAGE = 'Roll back quote reassignment for the remaining cases';
  EXCEPTION WHEN SQLSTATE 'PZ001' THEN NULL;
  END;
  BEGIN
    DELETE FROM public.job_fields WHERE job_id = v_job AND field_id = v_field;
    IF NOT (public.get_payer_program_completion(v_season) @> jsonb_build_array(jsonb_build_object(
        'section_id',v_payer_section,'completed_acres',0))) THEN
      RAISE EXCEPTION 'SMOKE_FAIL a removed job field kept the payer credit';
    END IF;
    RAISE SQLSTATE 'PZ001' USING MESSAGE = 'Restore the job field for the remaining cases';
  EXCEPTION WHEN SQLSTATE 'PZ001' THEN NULL;
  END;
  DELETE FROM public.quote_sections WHERE id = v_payer_section;
  IF NOT (public.get_job_payer_program_links(v_job) @> jsonb_build_array(jsonb_build_object(
      'field_id',v_field,'payer_id',v_payer,'section_id',v_payer_section))) THEN
    RAISE EXCEPTION 'SMOKE_FAIL removing a section silently cleared the saved link';
  END IF;
  IF NOT (public.get_payer_program_completion(v_season) @> jsonb_build_array(jsonb_build_object(
      'section_id',v_other_section,'completed_acres',0))) THEN
    RAISE EXCEPTION 'SMOKE_FAIL the saved link moved to a different section';
  END IF;
  INSERT INTO public.quote_sections (id, quote_id, section_name)
    VALUES (v_payer_section, v_payer_quote, 'Re-saved payer plan');
  INSERT INTO public.quote_items (quote_id, section_id, product_id, acres, price_per_unit)
    VALUES (v_payer_quote,v_payer_section,v_product,10,1);
  IF NOT (public.get_payer_program_completion(v_season) @> jsonb_build_array(jsonb_build_object(
      'section_id',v_payer_section,'completed_acres',4))) THEN
    RAISE EXCEPTION 'SMOKE_FAIL re-saving the same section stopped its credit';
  END IF;
  BEGIN
    UPDATE public.jobs SET customer_id = v_payer, quote_id = v_payer_quote, quote_section_id = v_other_section
      WHERE id = v_job;
    RAISE EXCEPTION 'SMOKE_FAIL a booked job could be reassigned to a different customer and booking';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'BOOKING_HAS_JOB:%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.jobs SET status = 'cancelled' WHERE id = v_job;
    IF NOT (public.get_payer_program_completion(v_season) @> jsonb_build_array(jsonb_build_object(
        'section_id',v_payer_section,'completed_acres',0))) THEN
      RAISE EXCEPTION 'SMOKE_FAIL a cancelled job kept the payer credit';
    END IF;
    IF NOT (public.set_job_payer_program_link(v_job,v_field,v_payer,v_payer_section,NULL,'link-' || v_tag)
        @> jsonb_build_object('success',true,'section_id',v_payer_section)) THEN
      RAISE EXCEPTION 'SMOKE_FAIL changing job status broke a successful replay';
    END IF;
    RAISE SQLSTATE 'PZ001' USING MESSAGE = 'Roll back cancellation for the remaining cases';
  EXCEPTION WHEN SQLSTATE 'PZ001' THEN NULL;
  END;
  UPDATE public.quotes SET deleted_at = now() WHERE id = v_payer_quote;
  SET LOCAL ROLE authenticated;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.get_payer_program_completion(v_season)) AS rows(item)
      WHERE item->>'section_id' = v_payer_section::text) THEN
    RAISE EXCEPTION 'SMOKE_FAIL removed plan still appeared';
  END IF;
  RESET ROLE;
  UPDATE public.quotes SET deleted_at = NULL WHERE id = v_payer_quote;
  UPDATE public.profiles SET denied_pages = ARRAY['program-tracker'] WHERE id = v_rep;
  v_fields_payload := jsonb_build_array(jsonb_build_object('field_id',v_field,'acres_to_treat',10));
  v_owner_only := jsonb_build_array(jsonb_build_object('field_id',v_field,'customer_id',v_owner,'split_pct',100,'is_primary',true));
  v_save_payload := jsonb_build_object('customer_id',v_owner,'job_date',v_today,'total_acres',10,
    'field_shares', jsonb_build_array(
      jsonb_build_object('field_id',v_field,'customer_id',v_owner,'split_pct',60,'is_primary',true),
      jsonb_build_object('field_id',v_field,'customer_id',v_payer,'split_pct',40,'is_primary',false)));
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub',v_rep::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',v_rep,'role','authenticated')::text,true);
  PERFORM public.save_job(v_job,v_save_payload,v_fields_payload,'[]',v_rep,'keep-split-' || v_tag);
  SET CONSTRAINTS job_payer_program_links_saved_split_fk IMMEDIATE;
  SET CONSTRAINTS job_payer_program_links_saved_split_fk DEFERRED;
  BEGIN
    PERFORM public.save_job(v_job,jsonb_set(v_save_payload,'{field_shares}',v_owner_only),v_fields_payload,
      '[]',v_rep,'refused-split-' || v_tag);
    SET CONSTRAINTS job_payer_program_links_saved_split_fk IMMEDIATE;
    RAISE EXCEPTION 'SMOKE_FAIL job save removed a payer while its link was active';
  EXCEPTION WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint <> 'job_payer_program_links_saved_split_fk' THEN RAISE; END IF;
  END;
  PERFORM set_config('request.jwt.claim.sub',v_actor::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',v_actor,'role','authenticated')::text,true);
  IF NOT (public.get_payer_program_completion(v_season) @> jsonb_build_array(jsonb_build_object(
      'section_id',v_payer_section,'completed_acres',4))) THEN
    RAISE EXCEPTION 'SMOKE_FAIL refused split save removed payer plan credit';
  END IF;
  PERFORM public.set_job_payer_program_link(v_job,v_field,v_payer,NULL,v_payer_section,'unlink-' || v_tag);
  PERFORM set_config('request.jwt.claim.sub',v_rep::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',v_rep,'role','authenticated')::text,true);
  PERFORM public.save_job(v_job,jsonb_set(v_save_payload,'{field_shares}',v_owner_only),v_fields_payload,
    '[]',v_rep,'refused-split-' || v_tag);
  SET CONSTRAINTS job_payer_program_links_saved_split_fk IMMEDIATE;
  PERFORM set_config('request.jwt.claim.sub',v_actor::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',v_actor,'role','authenticated')::text,true);
  SELECT item INTO STRICT v_result FROM jsonb_array_elements(public.get_payer_program_completion(v_season)) AS rows(item)
    WHERE item->>'section_id' = v_payer_section::text;
  IF NOT (v_result @> '{"completed_acres":0,"job_count":0,"status":"not_started"}') THEN
    RAISE EXCEPTION 'SMOKE_FAIL a removed payer retained credit: %',v_result;
  END IF;
  IF public.get_job_payer_program_links(v_job) <> '[]'::jsonb THEN
    RAISE EXCEPTION 'SMOKE_FAIL unlinked payer did not leave the job';
  END IF;

  RESET ROLE;
  UPDATE public.profiles SET denied_pages = '{}' WHERE id = v_rep;
  INSERT INTO public.jobs (job_number,customer_id,status,job_date,season,total_acres,created_by)
    VALUES ('SMOKE-STANDALONE-' || v_tag,v_owner,'scheduled',v_today,v_season,10,v_booking_rep)
    RETURNING id INTO v_standalone_job;
  INSERT INTO public.job_fields (job_id,field_id,acres_to_treat) VALUES (v_standalone_job,v_field,10);
  INSERT INTO public.job_field_shares (job_id,field_id,customer_id,split_pct,is_primary)
    VALUES (v_standalone_job,v_field,v_owner,60,true),(v_standalone_job,v_field,v_payer,40,false);
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub',v_booking_rep::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',v_booking_rep,'role','authenticated')::text,true);
  IF NOT (public.get_job_payer_program_links(v_standalone_job) @> '[{"can_edit":true}]') THEN
    RAISE EXCEPTION 'SMOKE_FAIL standalone creator could not edit';
  END IF;
  PERFORM public.set_job_payer_program_link(v_standalone_job,v_field,v_payer,v_payer_section,NULL,'standalone-link-' || v_tag);
  PERFORM set_config('request.jwt.claim.sub',v_rep::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',v_rep,'role','authenticated')::text,true);
  IF NOT (public.get_job_payer_program_links(v_standalone_job) @> '[{"can_edit":false}]') THEN
    RAISE EXCEPTION 'SMOKE_FAIL another rep could edit a standalone job link';
  END IF;
  FOREACH v_unavailable_section IN ARRAY ARRAY[NULL::uuid,v_other_section] LOOP
    BEGIN
      PERFORM public.set_job_payer_program_link(v_standalone_job,v_field,v_payer,v_unavailable_section,
        v_payer_section,'standalone-peer-' || v_tag);
      RAISE EXCEPTION 'SMOKE_FAIL another rep changed a standalone job link';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'PAYER_PROGRAM_NOT_OWNER' THEN RAISE; END IF;
    END;
  END LOOP;
  RESET ROLE;
  UPDATE public.jobs SET created_by = NULL WHERE id = v_standalone_job;
  SET LOCAL ROLE authenticated;
  IF NOT (public.get_job_payer_program_links(v_standalone_job) @> '[{"can_edit":false}]') THEN
    RAISE EXCEPTION 'SMOKE_FAIL an ownerless standalone job was editable by a rep';
  END IF;
  PERFORM set_config('request.jwt.claim.sub',v_actor::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',v_actor,'role','authenticated')::text,true);
  PERFORM public.set_job_payer_program_link(v_standalone_job,v_field,v_payer,NULL,v_payer_section,'standalone-admin-' || v_tag);

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
