-- Smoke chain: the product setup workbook (REQUIRES 20261107080000, 20261107130000 and 20261108120000).
-- One DO block; always ends in SMOKE_PASS_ROLLBACK, so every product and log row it writes is rolled
-- back. Proves, as a real signed-in browser session (role authenticated with each live profile's
-- claims) and as a signed-out visitor (role anon), on an invented product:
--   * the installed bodies match their pinned migrations (the update body uses the #2952 pin
--     once its trigger is installed; the fingerprint helper is 20261108120000's); anon cannot execute
--     any of the five functions and a signed-in user cannot call the fingerprint helper or the update body;
--   * an admin downloads the product, previews a rate change for it, saves a setup change with
--     apply_product_setup, a same-key replay answers the same, and the downloaded (now old) row is
--     refused PRODUCT_SETUP_STALE;
--   * after #2952, direct product edits, the workbook and Label Review clear values carried forward
--     from a different EPA label and keep values supplied for the new number, even when equal;
--     first entry (including placeholder corrections) and removal reset ticks and keep values, formatting edits keep both, and
--     replacements report cleared fields, retain old values in history and refuse partial rates;
--   * an active sales rep, driver, applicator and commission-recipient profile are refused
--     ADMIN_REQUIRED by all three functions, and a signed-out visitor is refused EXECUTE.
-- Every other rule is proven on invented rows by scripts/smoke/prove-product-setup-workbook-real-schema.mjs.
DO $$
DECLARE
  v_admin uuid;
  v_uid uuid;
  v_role text;
  v_refused boolean;
  v_product uuid;
  v_legacy_format uuid;
  v_legacy_products uuid[];
  v_row jsonb;
  v_preview jsonb;
  v_first jsonb;
  v_again jsonb;
  v_sig text;
  v_md5 text;
  v_draft uuid;
  v_label_result jsonb;
  v_setup_result jsonb;
  v_epa text;
  v_setup jsonb;
  v_rate_changes jsonb;
  v_history_before bigint;
BEGIN
  FOR v_sig, v_md5 IN SELECT * FROM (VALUES
    ('public._product_setup_fingerprint(public.products)', 'ff3660ba6a4d3f7b1528a22f75985cdb'),
    ('public.get_product_setup_workbook()', '219acbf55ec555a29af3fe96250784a7'),
    ('public.preview_product_rates(jsonb)', '001a9d34bb4125c43daa4c22742415ab'),
    ('public._apply_product_setup_update(jsonb,uuid,text)', CASE
      WHEN to_regprocedure('public.track_product_epa_label_fields()') IS NOT NULL
        THEN 'bf0c6e902f847e0179947dd338c5b13d'
      ELSE '9c1385aa3c9ce2c40f48415195db79b5' END),
    ('public.apply_product_setup(jsonb,uuid,text)', '3d1f5d5d1fc8c8d046a388a23ee3f408')) AS pins(sig, body_md5) LOOP
    IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = v_sig::regprocedure) IS DISTINCT FROM v_md5 THEN
      RAISE EXCEPTION 'SMOKE_FAIL: % is not the pinned body', v_sig;
    END IF;
    IF has_function_privilege('anon', v_sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: anon can execute %', v_sig;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'public._product_setup_fingerprint(public.products)', 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a signed-in user can call the fingerprint helper';
  END IF;
  IF has_function_privilege('authenticated', 'public._apply_product_setup_update(jsonb,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a signed-in user can call the update body directly';
  END IF;

  SELECT p.id INTO v_admin FROM public.profiles p WHERE p.role = 'admin' AND p.is_active ORDER BY p.created_at LIMIT 1;
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'SMOKE_FAIL: need an active admin';
  END IF;
  INSERT INTO public.products (product_name, sku, inventory_unit, is_active, product_form)
  VALUES ('[SMOKE] setup workbook', 'SMOKE-SW-' || md5(clock_timestamp()::text), 'Gal', true, 'liquid')
  RETURNING id INTO v_product;

  IF to_regprocedure('public.track_product_epa_label_fields()') IS NOT NULL THEN
    -- Seed pre-guard spellings as postgres. Only valid EPA numbers are saved once the admin takes over.
    ALTER TABLE public.products DISABLE TRIGGER trg_validate_product_setup_fields;
    INSERT INTO public.products (product_name, sku, inventory_unit, is_active, product_form, epa_registration,
      rei_not_applicable, phi_not_applicable, max_label_rate, max_label_rate_unit)
    VALUES ('[SMOKE] setup legacy formatting', 'SMOKE-SW-' || v_product || '-format', 'Gal', true, 'liquid',
      ' 100- 9121 ', true, true, 2, 'oz')
    RETURNING id INTO v_legacy_format;
    WITH legacy AS (
      INSERT INTO public.products (product_name, sku, inventory_unit, is_active, product_form, epa_registration,
        rei_hours, phi_days, max_label_rate, max_label_rate_unit)
      SELECT '[SMOKE] setup legacy placeholder ' || n, 'SMOKE-SW-' || v_product || '-legacy-' || n, 'Gal', true, 'liquid',
        ' 100-9121-a ', 12, 7, 2, 'legacy unit'
      FROM generate_series(1, 3) n
      RETURNING id, sku
    )
    SELECT array_agg(id ORDER BY sku) INTO v_legacy_products FROM legacy;
    ALTER TABLE public.products ENABLE TRIGGER trg_validate_product_setup_fields;
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  SELECT r INTO v_row FROM jsonb_array_elements(public.get_product_setup_workbook()->'rows') r
    WHERE r->>'product_id' = v_product::text;
  v_preview := public.preview_product_rates(jsonb_build_array(jsonb_build_object('product_id', v_product,
    'rate_per_acre', '13', 'rate_unit', 'oz', 'suggested_rate', '13 oz/A', 'expected', jsonb_build_object(
    'rate_per_acre', v_row->'rate_per_acre', 'rate_unit', v_row->'rate_unit', 'suggested_rate', v_row->'suggested_rate',
    'pricing_version', v_row->'pricing_version', 'unit_size', v_row->'unit_size',
    'inventory_unit', v_row->'inventory_unit', 'product_form', v_row->'product_form'))));
  v_first := public.apply_product_setup(jsonb_build_array(jsonb_build_object('product_id', v_product,
    'setup_fingerprint', v_row->'setup_fingerprint', 'changes', jsonb_build_object('manufacturer', 'Smoke Co'))),
    v_admin, 'smoke-sw-set-' || v_product);
  v_again := public.apply_product_setup(jsonb_build_array(jsonb_build_object('product_id', v_product,
    'setup_fingerprint', v_row->'setup_fingerprint', 'changes', jsonb_build_object('manufacturer', 'Smoke Co'))),
    v_admin, 'smoke-sw-set-' || v_product);
  v_refused := false;
  BEGIN
    PERFORM public.apply_product_setup(jsonb_build_array(jsonb_build_object('product_id', v_product,
      'setup_fingerprint', v_row->'setup_fingerprint', 'changes', jsonb_build_object('manufacturer', 'Other Co'))),
      v_admin, 'smoke-sw-stale-' || v_product);
  EXCEPTION WHEN OTHERS THEN
    v_refused := SQLERRM LIKE 'PRODUCT_SETUP_STALE%';
  END;

  IF to_regprocedure('public.track_product_epa_label_fields()') IS NOT NULL THEN
    -- The interval constraints forbid a tick and its numeric value on the same row.
    -- Exercise the two ticks alongside a populated maximum rate, then test the numeric intervals below.
    UPDATE public.products SET rei_not_applicable = true, phi_not_applicable = true,
      max_label_rate = 2, max_label_rate_unit = 'oz' WHERE id = v_product;
    UPDATE public.products SET epa_registration = '100-9121' WHERE id = v_product;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product
                   AND NOT rei_not_applicable AND NOT phi_not_applicable
                   AND max_label_rate = 2 AND max_label_rate_unit = 'oz') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: first EPA entry must reset the ticks and keep the maximum rate';
    END IF;

    UPDATE public.products SET epa_registration = '100-9121' WHERE id = v_legacy_format;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_legacy_format AND epa_registration = '100-9121'
                   AND rei_not_applicable AND phi_not_applicable
                   AND max_label_rate = 2 AND max_label_rate_unit = 'oz') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: correcting legacy EPA whitespace changed the ticks or maximum rate';
    END IF;

    UPDATE public.products SET rei_not_applicable = true, phi_not_applicable = true WHERE id = v_product;
    UPDATE public.products SET epa_registration = NULL WHERE id = v_product;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product
                   AND NOT rei_not_applicable AND NOT phi_not_applicable
                   AND max_label_rate = 2 AND max_label_rate_unit = 'oz') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: EPA removal must reset the ticks and keep the maximum rate';
    END IF;

    UPDATE public.products SET epa_registration = '100-9120' WHERE id = v_product;
    UPDATE public.products SET rei_not_applicable = true, phi_not_applicable = true WHERE id = v_product;
    UPDATE public.products SET epa_registration = '100-9121' WHERE id = v_product;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product
                   AND NOT rei_not_applicable AND NOT phi_not_applicable
                   AND max_label_rate IS NULL AND max_label_rate_unit IS NULL) THEN
      RAISE EXCEPTION 'SMOKE_FAIL: EPA replacement must reset the ticks and clear the old maximum rate';
    END IF;
    UPDATE public.products SET epa_registration = NULL WHERE id = v_product;

    UPDATE public.products SET rei_hours = 12, phi_days = 7, max_label_rate = 2, max_label_rate_unit = 'oz'
    WHERE id = v_product;
    FOREACH v_epa IN ARRAY ARRAY['100-9121', NULL] LOOP
      UPDATE public.products SET epa_registration = v_epa WHERE id = v_product;
      IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product AND rei_hours = 12
                     AND phi_days = 7 AND max_label_rate = 2 AND max_label_rate_unit = 'oz') THEN
        RAISE EXCEPTION 'SMOKE_FAIL: direct first entry or removal cleared label values';
      END IF;
    END LOOP;
    FOREACH v_epa IN ARRAY ARRAY['100-9121', NULL] LOOP
      SELECT r INTO v_row FROM jsonb_array_elements(public.get_product_setup_workbook()->'rows') r
        WHERE r->>'product_id' = v_product::text;
      v_setup_result := public.apply_product_setup(jsonb_build_array(jsonb_build_object('product_id', v_product,
        'setup_fingerprint', v_row->'setup_fingerprint', 'changes', jsonb_build_object('epa_registration', v_epa))),
        v_admin, 'smoke-sw-boundary-' || COALESCE(v_epa, 'remove') || v_product);
      IF (v_setup_result #> '{rows,0,cleared}') IS DISTINCT FROM '[]'::jsonb
         OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product AND rei_hours = 12
                     AND phi_days = 7 AND max_label_rate = 2 AND max_label_rate_unit = 'oz') THEN
        RAISE EXCEPTION 'SMOKE_FAIL: workbook first entry or removal cleared label values';
      END IF;
    END LOOP;
    v_draft := public.create_label_draft(p_product_id => v_product, p_epa_registration => '100-9121',
      p_idempotency_key => 'smoke-sw-first-draft-' || v_product);
    v_label_result := public.commit_label_draft(p_draft_id => v_draft, p_decision => 'accepted',
      p_idempotency_key => 'smoke-sw-first-commit-' || v_product);
    IF (v_label_result->'cleared') IS DISTINCT FROM '[]'::jsonb
       OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product AND epa_registration = '100-9121'
                   AND rei_hours = 12 AND phi_days = 7 AND max_label_rate = 2 AND max_label_rate_unit = 'oz') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: Label Review first entry cleared label values';
    END IF;

    -- Correct the placeholder via each writer. The old intervals and rate belong to the first valid number.
    UPDATE public.products SET epa_registration = '100-9121' WHERE id = v_legacy_products[1];
    SELECT r INTO v_row FROM jsonb_array_elements(public.get_product_setup_workbook()->'rows') r
      WHERE r->>'product_id' = v_legacy_products[2]::text;
    v_setup_result := public.apply_product_setup(jsonb_build_array(jsonb_build_object('product_id', v_legacy_products[2],
      'setup_fingerprint', v_row->'setup_fingerprint', 'changes', jsonb_build_object('epa_registration', '100-9121'))),
      v_admin, 'smoke-sw-legacy-setup-' || v_product);
    v_draft := public.create_label_draft(p_product_id => v_legacy_products[3], p_epa_registration => '100-9121',
      p_idempotency_key => 'smoke-sw-legacy-draft-' || v_product);
    v_label_result := public.commit_label_draft(p_draft_id => v_draft, p_decision => 'accepted',
      p_idempotency_key => 'smoke-sw-legacy-review-' || v_product);
    IF (v_setup_result #> '{rows,0,cleared}') IS DISTINCT FROM '[]'::jsonb
       OR (v_label_result->'cleared') IS DISTINCT FROM '[]'::jsonb
       OR (SELECT count(*) FROM public.products WHERE id = ANY(v_legacy_products) AND epa_registration = '100-9121'
                   AND rei_hours = 12 AND phi_days = 7 AND max_label_rate = 2 AND max_label_rate_unit = 'legacy unit') <> 3 THEN
      RAISE EXCEPTION 'SMOKE_FAIL: correcting an invalid EPA placeholder did not preserve the old label values';
    END IF;

    SELECT r INTO v_row FROM jsonb_array_elements(public.get_product_setup_workbook()->'rows') r
      WHERE r->>'product_id' = v_legacy_products[2]::text;
    v_setup_result := public.apply_product_setup(jsonb_build_array(jsonb_build_object('product_id', v_legacy_products[2],
      'setup_fingerprint', v_row->'setup_fingerprint', 'changes', jsonb_build_object('epa_registration', '100-9122'))),
      v_admin, 'smoke-sw-legacy-rate-' || v_product);
    IF (v_setup_result #> '{rows,0,cleared}') IS DISTINCT FROM '["rei_hours","phi_days","max_label_rate"]'::jsonb
       OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_legacy_products[2] AND epa_registration = '100-9122'
                   AND rei_hours IS NULL AND phi_days IS NULL AND max_label_rate IS NULL AND max_label_rate_unit IS NULL) THEN
      RAISE EXCEPTION 'SMOKE_FAIL: workbook did not clear the unedited legacy rate and intervals on replacement';
    END IF;

    UPDATE public.products SET epa_registration = '100-9122', rei_hours = 12 WHERE id = v_product;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product AND rei_hours = 12
                   AND phi_days IS NULL AND max_label_rate IS NULL AND max_label_rate_unit IS NULL) THEN
      RAISE EXCEPTION 'SMOKE_FAIL: direct EPA edit did not preserve only the supplied interval';
    END IF;

    UPDATE public.products SET phi_days = 7, max_label_rate = 2, max_label_rate_unit = 'oz'
    WHERE id = v_product;
    SELECT r INTO v_row FROM jsonb_array_elements(public.get_product_setup_workbook()->'rows') r
      WHERE r->>'product_id' = v_product::text;
    v_setup := jsonb_build_object('product_id', v_product, 'setup_fingerprint', v_row->'setup_fingerprint');
    FOR v_rate_changes IN SELECT value FROM jsonb_array_elements('[
      {"max_label_rate_unit":"oz"}, {"max_label_rate":2}, {"max_label_rate":"  ","max_label_rate_unit":"oz"}
    ]'::jsonb) LOOP
      BEGIN
        PERFORM public.apply_product_setup(jsonb_build_array(v_setup || jsonb_build_object(
          'changes', jsonb_build_object('epa_registration', '100-9123') || v_rate_changes)),
          v_admin, 'smoke-sw-partial-rate-' || v_product);
        RAISE EXCEPTION 'SMOKE_FAIL: workbook accepted an incomplete replacement rate %', v_rate_changes;
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM NOT LIKE 'PRODUCT_SETUP_INVALID: enter a maximum label rate with its unit when replacing an EPA number:%' THEN
          RAISE;
        END IF;
      END;
    END LOOP;
    v_setup_result := public.apply_product_setup(jsonb_build_array(v_setup || jsonb_build_object(
      'changes', jsonb_build_object('epa_registration', '100-9123', 'phi_days', 7, 'max_label_rate', 2, 'max_label_rate_unit', 'oz'))),
      v_admin, 'smoke-sw-epa-' || v_product);
    IF (v_setup_result #> '{rows,0,cleared}') IS DISTINCT FROM '["rei_hours"]'::jsonb
       OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product AND rei_hours IS NULL
                   AND phi_days = 7 AND max_label_rate = 2 AND max_label_rate_unit = 'oz') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: workbook EPA edit did not honor the supplied and omitted fields';
    END IF;

    UPDATE public.products SET rei_not_applicable = true WHERE id = v_product;
    v_draft := public.create_label_draft(p_product_id => v_product, p_epa_registration => '100-9124',
      p_phi_days => 7, p_max_label_rate => 2, p_max_label_rate_unit => 'oz',
      p_idempotency_key => 'smoke-sw-draft-' || v_product);
    v_label_result := public.commit_label_draft(p_draft_id => v_draft, p_decision => 'accepted',
      p_force_overwrite => true, p_idempotency_key => 'smoke-sw-commit-' || v_product);
    IF (v_label_result->'cleared') IS DISTINCT FROM '[]'::jsonb
       OR NOT (v_label_result->'applied' ?& ARRAY['phi_days', 'max_label_rate', 'max_label_rate_unit'])
       OR v_label_result->'skipped' ?| ARRAY['phi_days', 'max_label_rate', 'max_label_rate_unit']
       OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product AND epa_registration = '100-9124'
                      AND rei_hours IS NULL AND NOT rei_not_applicable
                      AND phi_days = 7 AND max_label_rate = 2 AND max_label_rate_unit = 'oz') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: Label Review replacement failed to apply the proposed PHI and rate and clear the omitted REI';
    END IF;

    UPDATE public.products SET epa_registration = '100-9124' WHERE id = v_product;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product AND max_label_rate = 2) THEN
      RAISE EXCEPTION 'SMOKE_FAIL: re-saving the same EPA number cleared its rate';
    END IF;
    UPDATE public.products SET epa_registration = NULL WHERE id = v_product;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product
                   AND phi_days = 7 AND max_label_rate = 2 AND max_label_rate_unit = 'oz') THEN
      RAISE EXCEPTION 'SMOKE_FAIL: removing the EPA number cleared the label values';
    END IF;

    -- Both ways of sending one side of a rate must skip it without reusing the old pair.
    FOR v_rate_changes IN SELECT value FROM jsonb_array_elements('[
      {"max_label_rate":3}, {"max_label_rate_unit":"gal"}
    ]'::jsonb) LOOP
      UPDATE public.products SET epa_registration = '100-9124', rei_hours = 12, phi_days = 7,
        max_label_rate = 2, max_label_rate_unit = 'oz' WHERE id = v_product;
      SELECT max(id) INTO v_history_before FROM public.product_change_history WHERE product_id = v_product;
      v_draft := public.create_label_draft(p_product_id => v_product, p_epa_registration => '100-9125',
        p_max_label_rate => (v_rate_changes->>'max_label_rate')::numeric,
        p_max_label_rate_unit => v_rate_changes->>'max_label_rate_unit',
        p_idempotency_key => 'smoke-sw-partial-draft-' || v_rate_changes::text || v_product);
      v_label_result := public.commit_label_draft(p_draft_id => v_draft, p_decision => 'accepted',
        p_force_overwrite => true, p_idempotency_key => 'smoke-sw-partial-commit-' || v_draft);
      IF (v_label_result->'cleared') IS DISTINCT FROM '["rei_hours","phi_days","max_label_rate"]'::jsonb
         OR (v_label_result->'applied') IS DISTINCT FROM '["epa_registration"]'::jsonb
         OR (v_label_result->'skipped') IS DISTINCT FROM (SELECT jsonb_agg(key) FROM jsonb_object_keys(v_rate_changes) key)
         OR (v_label_result->'skip_reasons'->>(v_label_result->'skipped'->>0))
               IS DISTINCT FROM 'Enter a maximum label rate and its unit together.'
         OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product AND epa_registration = '100-9125'
                        AND rei_hours IS NULL AND phi_days IS NULL AND max_label_rate IS NULL AND max_label_rate_unit IS NULL) THEN
        RAISE EXCEPTION 'SMOKE_FAIL: Label Review did not report the skipped partial rate and cleared values: %', v_label_result;
      END IF;
      IF EXISTS (
        SELECT 1 FROM (VALUES ('rei_hours', '12'), ('phi_days', '7'),
                              ('max_label_rate', '2'), ('max_label_rate_unit', 'oz')) expected(field_name, old_value)
        WHERE NOT EXISTS (
          SELECT 1 FROM public.product_change_history h
          WHERE h.product_id = v_product AND h.id > v_history_before AND h.changed_by = v_admin
            AND h.field_name = expected.field_name AND h.old_value = expected.old_value AND h.new_value IS NULL
        )
      ) THEN
        RAISE EXCEPTION 'SMOKE_FAIL: product audit history did not preserve the old label values';
      END IF;
    END LOOP;
  END IF;
  EXECUTE 'RESET ROLE';

  IF v_row IS NULL OR v_preview IS NULL OR v_preview::text NOT LIKE '%"status": "change"%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the download or rate preview did not show the invented product: % / %', v_row, v_preview;
  END IF;
  IF (v_first->>'changed_count')::int <> 1 OR v_again IS DISTINCT FROM v_first
     OR (SELECT manufacturer FROM public.products WHERE id = v_product) IS DISTINCT FROM 'Smoke Co' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: apply_product_setup did not save once and replay: % / %', v_first, v_again;
  END IF;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'SMOKE_FAIL: an old downloaded row saved over a newer change';
  END IF;

  FOR v_role IN SELECT unnest(ARRAY['sales_rep', 'driver', 'applicator', 'entity_recipient']) LOOP
    SELECT p.id INTO v_uid FROM public.profiles p WHERE p.role = v_role AND p.is_active ORDER BY p.created_at LIMIT 1;
    IF v_uid IS NULL THEN
      RAISE EXCEPTION 'SMOKE_FAIL: no active % profile to probe with', v_role;
    END IF;
    FOR v_sig IN SELECT unnest(ARRAY['download', 'preview', 'apply']) LOOP
      v_refused := false;
      BEGIN
        PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
        PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
        EXECUTE 'SET LOCAL ROLE authenticated';
        IF v_sig = 'download' THEN
          PERFORM public.get_product_setup_workbook();
        ELSIF v_sig = 'preview' THEN
          PERFORM public.preview_product_rates('[]'::jsonb);
        ELSE
          PERFORM public.apply_product_setup('[]'::jsonb, v_uid, 'smoke-sw-' || v_role);
        END IF;
        EXECUTE 'RESET ROLE';
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'ADMIN_REQUIRED' THEN
          RAISE EXCEPTION 'SMOKE_FAIL: % (%) got an unexpected error: % %', v_role, v_sig, SQLSTATE, SQLERRM;
        END IF;
        v_refused := true;
      END;
      IF NOT v_refused THEN
        RAISE EXCEPTION 'SMOKE_FAIL: % ran %', v_role, v_sig;
      END IF;
    END LOOP;
  END LOOP;

  FOR v_sig IN SELECT unnest(ARRAY['download', 'preview', 'apply']) LOOP
    v_refused := false;
    BEGIN
      PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      EXECUTE 'SET LOCAL ROLE anon';
      IF v_sig = 'download' THEN
        PERFORM public.get_product_setup_workbook();
      ELSIF v_sig = 'preview' THEN
        PERFORM public.preview_product_rates('[]'::jsonb);
      ELSE
        PERFORM public.apply_product_setup('[]'::jsonb, NULL, 'smoke-sw-anon');
      END IF;
      EXECUTE 'RESET ROLE';
    EXCEPTION WHEN insufficient_privilege THEN
      v_refused := true;
    END;
    IF NOT v_refused THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a signed-out visitor ran %', v_sig;
    END IF;
  END LOOP;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$$;
