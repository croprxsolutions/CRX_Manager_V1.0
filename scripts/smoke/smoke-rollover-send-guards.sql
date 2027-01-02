-- Next season's booking may hold only what is really left on last season's, once. Everything rolls back.
--   1. Rolling a half-ordered booking over copies only its remaining Firm quantity.
--   2. The new booking cannot be sent while a Firm section has no need date.
--   3. It cannot be sent holding more Firm quantity than last season's booking still has.
--   4. A second booking made from the same source cannot be sent, nor one made from an unsent rollover.
DO $smoke$
DECLARE
  v_admin uuid; v_customer uuid; v_p uuid; v_src uuid; v_new uuid; v_twin uuid; v_next uuid;
  v_rv bigint; v_new_rv bigint; v_season integer;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_err text; v_n numeric; v_sections jsonb;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Rollover Send ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Rollover Send ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke rollover send setup')), v_admin, 'smk-rsg-p1-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-rsg-a1-' || v_tag);

  -- Last season: 100 Firm units, 40 already ordered.
  v_sections := jsonb_build_array(jsonb_build_object('section_name', 'North', 'sort_order', 0, 'confidence', 'firm', 'needed_by_date', v_today + 30,
    'items', jsonb_build_array(jsonb_build_object('product_id', v_p, 'sort_order', 0, 'calc_mode', 'units_direct', 'total_units_needed', 100, 'unit_size', 'gal', 'acres', 0))));
  v_res := save_quote(NULL, jsonb_build_object('quote_number', '[SMOKE] RSG-' || v_tag, 'customer_id', v_customer, 'status', 'draft', 'tier', 1,
    'commission_split', '{"splits": []}'::jsonb, 'section_ids_v1', true), v_sections, v_admin, 'smk-rsg-save-' || v_tag);
  v_src := (v_res->>'quote_id')::uuid;
  PERFORM create_quote_version(v_src, v_admin, 'presented', 'smk-rsg-send-' || v_tag, (v_res->>'row_version')::bigint);
  SELECT row_version, COALESCE(season, EXTRACT(YEAR FROM v_today)::integer) INTO v_rv, v_season FROM quotes WHERE id = v_src;
  PERFORM draw_down_quote(v_src, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 40)), v_admin,
    'smk-rsg-draw-' || v_tag, p_expected_row_version => v_rv);

  -- 1: only the 60 left are carried.
  v_res := rollover_quote_to_season(v_src, v_season + 1, v_admin, 'smk-rsg-roll-' || v_tag);
  v_new := (v_res->>'quote_id')::uuid;
  SELECT SUM(total_units_needed) INTO v_n FROM quote_items WHERE quote_id = v_new;
  IF v_n IS DISTINCT FROM 60 THEN RAISE EXCEPTION 'SMOKE_FAIL: 60 units were left but % rolled over', v_n; END IF;

  -- 2: no need date, no send.
  UPDATE quote_sections SET confidence = 'firm', needed_by_date = NULL WHERE quote_id = v_new;
  SELECT row_version INTO v_new_rv FROM quotes WHERE id = v_new;
  v_err := NULL;
  BEGIN PERFORM create_quote_version(v_new, v_admin, 'presented', 'smk-rsg-x1-' || v_tag, v_new_rv);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'ROLLOVER_FIRM_NEEDS_DATE: North%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a rolled-over Firm section with no need date was sent: %', COALESCE(v_err, 'it was allowed');
  END IF;
  UPDATE quote_sections SET needed_by_date = v_today + 300 WHERE quote_id = v_new;

  -- 3: ten more units are ordered from last season, so 50 are left and the new booking's 60 are too many.
  SELECT row_version INTO v_rv FROM quotes WHERE id = v_src;
  PERFORM draw_down_quote(v_src, jsonb_build_array(jsonb_build_object('product_id', v_p, 'quantity', 10)), v_admin,
    'smk-rsg-draw2-' || v_tag, p_expected_row_version => v_rv);
  SELECT row_version INTO v_new_rv FROM quotes WHERE id = v_new;
  v_err := NULL;
  BEGIN PERFORM create_quote_version(v_new, v_admin, 'presented', 'smk-rsg-x2-' || v_tag, v_new_rv);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'ROLLOVER_SOURCE_CHANGED%now has 50 Gal Firm left, but this booking holds 60 (it copied 60)%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: next season was sent holding more than last season has left: %', COALESCE(v_err, 'it was allowed');
  END IF;

  -- 4: a booking made from the unsent rollover, then a twin from the same source.
  INSERT INTO quotes (quote_number, customer_id, status, tier, created_by, commission_split, is_planned)
  VALUES ('[SMOKE] RSG-N-' || v_tag, v_customer, 'draft', 1, v_admin, '{"splits": []}'::jsonb, true) RETURNING id INTO v_next;
  INSERT INTO quote_rollover_sources (quote_id, source_quote_id) VALUES (v_next, v_new);
  INSERT INTO quote_versions (quote_id, sent_by, snapshot_data) VALUES (v_next, v_admin, '{}'::jsonb);
  v_err := NULL;
  BEGIN UPDATE quotes SET status = 'sent' WHERE id = v_next; EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'ROLLOVER_SOURCE_NOT_SENT%hasn''t been sent yet%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a booking was sent before the one it came from: %', COALESCE(v_err, 'it was allowed');
  END IF;

  INSERT INTO quotes (quote_number, customer_id, status, tier, created_by, commission_split, is_planned)
  VALUES ('[SMOKE] RSG-T-' || v_tag, v_customer, 'draft', 1, v_admin, '{"splits": []}'::jsonb, true) RETURNING id INTO v_twin;
  INSERT INTO quote_rollover_sources (quote_id, source_quote_id) VALUES (v_twin, v_src);
  SELECT row_version INTO v_new_rv FROM quotes WHERE id = v_new;
  v_err := NULL;
  BEGIN PERFORM create_quote_version(v_new, v_admin, 'presented', 'smk-rsg-x3-' || v_tag, v_new_rv);
  EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  IF v_err IS NULL OR v_err NOT LIKE 'ROLLOVER_ALREADY_ROLLED%was also rolled over to [SMOKE] RSG-T-%' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: two bookings could hold the same remainder: %', COALESCE(v_err, 'it was allowed');
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
