-- CONTAINER ONLY. Run prove-application-record-lots-stale-write-real-schema.mjs.
DO $smoke$
DECLARE
  v_admin uuid := '7c7a0000-0000-4000-8000-0000000000a1';
  v_rep uuid := '7c7a0000-0000-4000-8000-0000000000a2';
  v_driver uuid := '7c7a0000-0000-4000-8000-0000000000a3';
  v_applicator uuid := '7c7a0000-0000-4000-8000-0000000000a4';
  -- 20270417025000 added the expected lots; 20270502010000 added the record version. The prover starts before the first.
  v_record_versioned boolean := to_regprocedure('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)') IS NOT NULL;
  v_versioned boolean := v_record_versioned OR to_regprocedure('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text)') IS NOT NULL;
  v_save text := 'SELECT public.set_application_record_lots($1, $2, $3, $4, $5' || CASE WHEN v_record_versioned THEN ', $6)' ELSE ')' END;
  v_record_version text;
  v_customer uuid;
  v_record uuid;
  v_product uuid;
  v_po uuid;
  v_line uuid;
  v_receipt uuid;
  v_lot_a jsonb;
  v_lot_b jsonb;
  v_fix_a jsonb;
  v_old_version jsonb;
  v_new_version jsonb;
  v_receipt_version jsonb;
  v_initial_result jsonb;
  v_replay jsonb;
  v_linked_lot uuid;
  v_role uuid;
BEGIN
  INSERT INTO public.customers (farm_name) VALUES ('[SMOKE] Lot save farm') RETURNING id INTO v_customer;
  INSERT INTO public.products (product_name, product_form, unit_size, inventory_unit)
  VALUES ('[SMOKE] Lot save product', 'liquid', 'Gal', 'Gal') RETURNING id INTO v_product;
  INSERT INTO public.application_records (record_number, source_type, source_id, customer_id, application_date, product_data, created_by)
  VALUES ('[SMOKE]-LOT-2951', 'blend_ticket', gen_random_uuid(), v_customer, current_date,
          jsonb_build_array(jsonb_build_object('product_id', v_product)), v_admin)
  RETURNING id INTO v_record;
  IF v_record_versioned THEN
    EXECUTE 'SELECT public._application_record_lots_version($1)' INTO STRICT v_record_version USING v_record;
  END IF;

  v_lot_a := jsonb_build_object('product_id', v_product, 'lot_number', 'A');
  v_lot_b := jsonb_build_object('product_id', v_product, 'lot_number', 'B');
  v_fix_a := jsonb_set(v_lot_a, '{lot_number}', '"A-fixed"'::jsonb);

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  IF v_versioned THEN
    EXECUTE v_save INTO v_initial_result USING v_record, jsonb_build_array(v_lot_a), v_admin,
      '{}'::jsonb, 'lot-2951-first', v_record_version;
  ELSE
    v_initial_result := public.set_application_record_lots(v_record, jsonb_build_array(v_lot_a), v_admin, 'lot-2951-first'::text);
  END IF;
  IF v_initial_result IS DISTINCT FROM '{"success":true,"count":1}'::jsonb THEN
    RAISE EXCEPTION 'SMOKE_FAIL: first save on empty record returned %', v_initial_result;
  END IF;
  SELECT jsonb_object_agg(id, source_receiving_record_id) INTO STRICT v_old_version
    FROM public.application_record_lots WHERE application_record_id = v_record;
  IF v_old_version IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: first lot missing'; END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  IF v_versioned THEN
    EXECUTE v_save USING v_record, jsonb_build_array(v_lot_a, v_lot_b), v_rep, v_old_version, 'lot-2951-add-b', v_record_version;
  ELSE
    PERFORM public.set_application_record_lots(v_record, jsonb_build_array(v_lot_a, v_lot_b), v_rep, 'lot-2951-add-b'::text);
  END IF;
  SELECT jsonb_object_agg(id, source_receiving_record_id) INTO v_new_version
    FROM public.application_record_lots WHERE application_record_id = v_record;
  IF v_new_version ?| ARRAY(SELECT jsonb_object_keys(v_old_version))
     OR NOT EXISTS (SELECT 1 FROM public.application_record_lots WHERE application_record_id = v_record AND lot_number = 'B') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: B missing or replacement reused a lot ID';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  IF NOT v_versioned THEN
    PERFORM public.set_application_record_lots(v_record, jsonb_build_array(v_fix_a), v_admin, 'lot-2951-fix-a'::text);
    IF (SELECT array_agg(lot_number) FROM public.application_record_lots WHERE application_record_id = v_record)
         IS DISTINCT FROM ARRAY['A-fixed'] THEN
      RAISE EXCEPTION 'SMOKE_FAIL: old RPC did not reproduce the lost lot';
    END IF;
    RAISE EXCEPTION 'LOT_SAVE_BEFORE_REPRODUCED';
  END IF;

  IF to_regprocedure('public.set_application_record_lots(uuid,jsonb,uuid,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'SMOKE_FAIL: old signature still exists';
  END IF;
  BEGIN
    EXECUTE v_save USING v_record, jsonb_build_array(v_fix_a), v_admin, v_old_version, 'lot-2951-fix-a', v_record_version;
    RAISE EXCEPTION 'SMOKE_FAIL: stale save succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'APPLICATION_RECORD_LOTS_STALE' THEN RAISE; END IF;
  END;
  EXECUTE v_save INTO v_replay USING v_record, jsonb_build_array(v_lot_a), v_admin, '{}'::jsonb, 'lot-2951-first', v_record_version;
  IF v_replay IS DISTINCT FROM v_initial_result
     OR (SELECT jsonb_object_agg(id, source_receiving_record_id) FROM public.application_record_lots WHERE application_record_id = v_record)
        IS DISTINCT FROM v_new_version THEN
    RAISE EXCEPTION 'SMOKE_FAIL: stale save or replay changed newer lots, or replay result changed';
  END IF;
  BEGIN
    EXECUTE v_save USING v_record, jsonb_build_array(v_lot_a), v_admin, v_new_version, 'lot-2951-first', v_record_version;
    RAISE EXCEPTION 'SMOKE_FAIL: original key accepted a different version';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'IDEMPOTENCY_INTENT_MISMATCH' THEN RAISE; END IF;
  END;

  FOREACH v_role IN ARRAY ARRAY[v_driver, v_applicator] LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_role, 'role', 'authenticated')::text, true);
    BEGIN
      EXECUTE v_save USING v_record, '[]'::jsonb, v_role, v_new_version, 'lot-2951-denied', v_record_version;
      RAISE EXCEPTION 'SMOKE_FAIL: non-office role could save';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'INSUFFICIENT_ROLE:%' THEN RAISE; END IF;
    END;
  END LOOP;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  EXECUTE v_save INTO v_replay USING v_record, jsonb_build_array(v_fix_a, v_lot_b), v_admin,
    v_new_version, 'lot-2951-fix-a', v_record_version;
  IF v_replay IS DISTINCT FROM '{"success":true,"count":2}'::jsonb
     OR (SELECT array_agg(lot_number ORDER BY lot_number) FROM public.application_record_lots WHERE application_record_id = v_record)
       IS DISTINCT FROM ARRAY['A-fixed','B'] THEN
    RAISE EXCEPTION 'SMOKE_FAIL: fresh save did not keep A-fixed and B';
  END IF;
  RESET ROLE;
  IF (SELECT count(*) FROM public.activity_feed WHERE related_entity_id = v_record
      AND event_type = 'application_record_lots_updated') <> 3 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: replay or refused save added an audit event';
  END IF;

  -- Receive and link B, then reverse the receipt. The FK clears the link in place.
  INSERT INTO public.inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
  VALUES (v_product, 'Main Warehouse', 50, 0, 'Gal');
  SET LOCAL ROLE authenticated;
  v_po := (public.save_purchase_order(NULL, '{"vendor":"[SMOKE] Lot supplier","status":"draft"}'::jsonb,
     jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE] Lot save product',
       'quantity_ordered', 10, 'unit_cost_cents', 600, 'unit_size', 'Gal')), v_admin, 'lot-2951-po')->>'po_id')::uuid;
  PERFORM public.submit_purchase_order(v_po, v_admin, 'lot-2951-submit');
  SELECT id INTO STRICT v_line FROM public.purchase_order_items WHERE purchase_order_id = v_po;
  PERFORM public.receive_po_items(jsonb_build_array(jsonb_build_object('po_item_id', v_line, 'quantity', 4,
    'storage_location', 'Main Warehouse', 'condition', 'good', 'lot_number', 'B')), v_admin, 'lot-2951-receive', false);
  SELECT id INTO STRICT v_receipt FROM public.receiving_records WHERE po_item_id = v_line AND lot_number = 'B';

  SELECT jsonb_object_agg(id, source_receiving_record_id) INTO v_new_version
    FROM public.application_record_lots WHERE application_record_id = v_record;
  EXECUTE v_save USING v_record,
    jsonb_build_array(v_fix_a, v_lot_b || jsonb_build_object('source_receiving_record_id', v_receipt)),
    v_admin, v_new_version, 'lot-2951-link', v_record_version;
  SELECT jsonb_object_agg(id, source_receiving_record_id) INTO v_receipt_version
    FROM public.application_record_lots WHERE application_record_id = v_record;
  SELECT id INTO STRICT v_linked_lot FROM public.application_record_lots
    WHERE application_record_id = v_record AND source_receiving_record_id = v_receipt;
  PERFORM public.reverse_receiving_record(v_receipt, '[SMOKE] reverse linked receipt', v_admin, 'lot-2951-reverse');
  IF NOT EXISTS (SELECT 1 FROM public.application_record_lots WHERE id = v_linked_lot AND source_receiving_record_id IS NULL) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: reversal did not keep the lot ID and clear the link';
  END IF;
  BEGIN
    EXECUTE v_save USING v_record, jsonb_build_array(v_fix_a, v_lot_b), v_admin,
      v_receipt_version, 'lot-2951-after-reversal', v_record_version;
    RAISE EXCEPTION 'SMOKE_FAIL: stale receipt version accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'APPLICATION_RECORD_LOTS_STALE' THEN RAISE; END IF;
  END;
  SET CONSTRAINTS ALL IMMEDIATE;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
