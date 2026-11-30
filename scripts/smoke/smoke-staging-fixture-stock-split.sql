-- Disposable migrated database only. The final sentinel rolls back every fake row.
DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_office uuid;
  v_non_admin uuid;
  v_claims jsonb;
  v_writer uuid;
  v_tag text := substring(replace(gen_random_uuid()::text, '-', '') FROM 1 FOR 8);
  v_vendor text := 'Invented Atomic Split Vendor ' || v_tag;
  v_product jsonb;
  v_source uuid;
  v_target uuid;
  v_other_target uuid;
  v_other_tag text := (CASE WHEN left(v_tag, 1) = 'a' THEN 'b' ELSE 'a' END) || substr(v_tag, 2);
  v_parent uuid;
  v_source_parent uuid;
  v_po uuid;
  v_player_po uuid;
  v_line uuid;
  v_receipt uuid;
  v_derecho_receipt uuid;
  v_name text;
  v_kind text;
  v_fixture record;
  v_mismatch record;
  v_restriction text;
  v_customer uuid;
  v_bill_vendor uuid;
  v_application uuid;
  v_overflow text := 'Invented Split Overflow ' || v_tag;
  v_preview jsonb;
  v_done jsonb;
BEGIN
  SELECT id INTO STRICT v_admin FROM public.profiles WHERE role = 'admin' AND is_active LIMIT 1;
  SELECT id INTO STRICT v_rep FROM public.profiles WHERE role = 'sales_rep' AND is_active LIMIT 1;
  SELECT id INTO STRICT v_office FROM public.profiles WHERE role = 'driver' AND is_active LIMIT 1;
  v_claims := jsonb_build_object('sub',v_admin,'role','authenticated','iss','https://fsnjredpmakbmhwowjjt.supabase.co/auth/v1');

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', (v_claims - 'iss')::text, true);
  BEGIN
    PERFORM public.preview_staging_fixture_stock_split(NULL);
    RAISE EXCEPTION 'SMOKE_FAIL: missing issuer accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'STAGING_SPLIT_WRONG_ISSUER' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claims', (v_claims || '{"iss":"https://other.invalid/auth/v1"}')::text, true);
  BEGIN
    PERFORM public.split_staging_fixture_stock(NULL,NULL,NULL,NULL,NULL);
    RAISE EXCEPTION 'SMOKE_FAIL: wrong issuer reached split';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'STAGING_SPLIT_WRONG_ISSUER' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claims', v_claims::text, true);
  PERFORM public.admin_update_profile(v_office, 'office', NULL, NULL, NULL, NULL, v_tag || '-office');
  FOREACH v_non_admin IN ARRAY ARRAY[v_rep, v_office] LOOP
    PERFORM set_config('request.jwt.claim.sub', v_non_admin::text, true);
    PERFORM set_config('request.jwt.claims', (v_claims || jsonb_build_object('sub',v_non_admin))::text, true);
    IF v_non_admin = v_office AND public.is_office() IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'SMOKE_FAIL: Office test user was not assigned the Office role';
    END IF;
    BEGIN
      PERFORM public.preview_staging_fixture_stock_split(NULL);
      RAISE EXCEPTION 'SMOKE_FAIL: non-admin reached preview';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'STAGING_SPLIT_ADMIN_REQUIRED' THEN RAISE; END IF;
    END;
    BEGIN
      PERFORM public.split_staging_fixture_stock(NULL,NULL,NULL,NULL,NULL);
      RAISE EXCEPTION 'SMOKE_FAIL: non-admin reached split';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'STAGING_SPLIT_ADMIN_REQUIRED' THEN RAISE; END IF;
    END;
  END LOOP;

  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', v_claims::text, true);

  FOREACH v_kind IN ARRAY ARRAY['Shared','Player'] LOOP
    v_name := 'Fake Gen Blazer ' || v_kind || ' ' || v_tag;
    v_product := public.create_product_with_parent(
      jsonb_build_object('name',v_name,'product_form','liquid','category','Herbicide'),
      jsonb_build_object('product_name',v_name || ' 5 gal','sku','MIXED-' || v_kind || '-' || v_tag,
        'inventory_unit','Gal','container_size',5,'container_unit','Gal','container_type','Jug'),
      v_tag || '-product-' || v_kind);
    v_parent := (v_product->>'parent_id')::uuid;
    v_target := (v_product->>'product_id')::uuid;
    PERFORM public.upsert_parent_brand(v_parent,v_target,'Player',NULL,'Invented Manufacturer',true,NULL,NULL,
      p_idempotency_key=>v_tag || '-brand-' || v_kind);
    IF v_kind = 'Shared' THEN
      v_source := v_target;
      v_source_parent := v_parent;
    END IF;
  END LOOP;

  FOR v_fixture IN SELECT * FROM (VALUES ('PLAYER',60),('DERECHO',40)) AS lots(brand, gallons) LOOP
    v_writer := CASE WHEN v_fixture.brand = 'PLAYER' THEN v_rep ELSE v_admin END;
    PERFORM set_config('request.jwt.claim.sub', v_writer::text, true);
    PERFORM set_config('request.jwt.claims', (v_claims || jsonb_build_object('sub',v_writer))::text, true);
    v_po := (public.save_purchase_order(NULL,
      jsonb_build_object('vendor',v_vendor,'status','draft'),
      jsonb_build_array(jsonb_build_object('product_id',v_source,'product_name','Fake Gen Blazer Shared ' || v_tag || ' 5 gal',
        'quantity_ordered',v_fixture.gallons,'unit_cost_cents',1000,'unit_size','Gal')),
      v_writer,v_tag || '-order-' || v_fixture.brand)->>'po_id')::uuid;
    PERFORM public.submit_purchase_order(v_po,v_writer,v_tag || '-submit-' || v_fixture.brand);
    SELECT id INTO STRICT v_line FROM public.purchase_order_items WHERE purchase_order_id = v_po;
    PERFORM public.receive_po_items_with_excess_notice(jsonb_build_array(jsonb_build_object(
      'po_item_id',v_line,'quantity',v_fixture.gallons,'storage_location','Main Warehouse','condition','good',
      'lot_number','FAKE-' || v_fixture.brand || '-' || v_tag)),v_writer,v_tag || '-receive-' || v_fixture.brand,false);
    IF v_fixture.brand = 'PLAYER' THEN
      v_player_po := v_po;
      SELECT id INTO STRICT v_receipt FROM public.receiving_records WHERE purchase_order_id = v_po;
    ELSE
      SELECT id INTO STRICT v_derecho_receipt FROM public.receiving_records WHERE purchase_order_id = v_po;
    END IF;
  END LOOP;

  IF public.preview_staging_fixture_stock_split(v_source)->>'state' IS DISTINCT FROM 'unavailable' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: source without Derecho brand offered for split';
  END IF;
  BEGIN
    PERFORM public.split_staging_fixture_stock(v_source,v_receipt,v_target,100,v_tag || '-split');
    RAISE EXCEPTION 'SMOKE_FAIL: source without Derecho brand split';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'STAGING_SPLIT_BRAND_MISMATCH' THEN RAISE; END IF;
  END;
  PERFORM public.upsert_parent_brand(v_source_parent,v_source,'Derecho',NULL,'Invented Manufacturer',true,NULL,NULL,
    p_idempotency_key=>v_tag || '-brand-Derecho');
  SELECT po_item_id INTO STRICT v_line FROM public.receiving_records WHERE id = v_receipt;
  IF (SELECT cost_needs_review FROM public.purchase_order_items WHERE id = v_line) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the sales-rep receipt did not carry an unconfirmed cost';
  END IF;
  IF public.preview_staging_fixture_stock_split(v_source)->>'state' IS DISTINCT FROM 'unavailable' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: unconfirmed cost offered for split';
  END IF;
  BEGIN
    PERFORM public.split_staging_fixture_stock(v_source,v_receipt,v_target,100,v_tag || '-split');
    RAISE EXCEPTION 'SMOKE_FAIL: unconfirmed cost accepted for split';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'STAGING_SPLIT_COST_NEEDS_REVIEW' THEN RAISE; END IF;
  END;
  PERFORM public.set_purchase_order_item_costs(v_player_po,
    jsonb_build_array(jsonb_build_object('id',v_line,'unit_cost_cents',1000)),
    'Confirm synthetic supplier cost for Split stock proof',v_admin,v_tag || '-confirm-cost');
  v_name := 'Fake Gen Blazer Player ' || v_other_tag;
  v_product := public.create_product_with_parent(
    jsonb_build_object('name',v_name,'product_form','liquid','category','Herbicide'),
    jsonb_build_object('product_name',v_name || ' 5 gal','sku','MIXED-Player-' || v_other_tag,
      'inventory_unit','Gal','container_size',5,'container_unit','Gal','container_type','Jug'),
    v_tag || '-other-fixture');
  v_other_target := (v_product->>'product_id')::uuid;
  FOR v_mismatch IN SELECT * FROM (VALUES (v_derecho_receipt,v_target), (v_receipt,v_source),
      (v_receipt,v_other_target), (gen_random_uuid(),v_target)) AS test(receipt_id,target_id) LOOP
    BEGIN
      PERFORM public.split_staging_fixture_stock(v_source,v_mismatch.receipt_id,v_mismatch.target_id,100,v_tag || '-split');
      RAISE EXCEPTION 'SMOKE_FAIL: mismatched receipt or target accepted';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'STAGING_SPLIT_UNSUPPORTED_FIXTURE' THEN RAISE; END IF;
    END;
  END LOOP;
  RESET ROLE;
  UPDATE public.products SET sku = 'MIXED-Wrong-' || v_tag WHERE id = v_target;
  SET LOCAL ROLE authenticated;
  IF public.preview_staging_fixture_stock_split(v_source)->>'state' IS DISTINCT FROM 'unavailable' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: wrong SKU offered for split';
  END IF;
  RESET ROLE;
  UPDATE public.products SET sku = 'MIXED-Player-' || v_tag WHERE id = v_target;
  SELECT po_item_id INTO STRICT v_line FROM public.receiving_records WHERE id = v_receipt;
  UPDATE public.purchase_order_items SET quantity_ordered = 61 WHERE id = v_line;
  SET LOCAL ROLE authenticated;
  IF public.preview_staging_fixture_stock_split(v_source)->>'state' IS DISTINCT FROM 'unavailable' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: mismatched purchase-order quantity offered for split';
  END IF;
  RESET ROLE;
  UPDATE public.purchase_order_items SET quantity_ordered = 60 WHERE id = v_line;
  UPDATE public.products SET container_size = 10 WHERE id = v_target;
  SET LOCAL ROLE authenticated;
  IF public.preview_staging_fixture_stock_split(v_source)->>'state' IS DISTINCT FROM 'unavailable' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: wrong package size offered for split';
  END IF;
  RESET ROLE;
  UPDATE public.products SET container_size = 5 WHERE id = v_target;
  UPDATE public.products SET container_type = 'Drum' WHERE id IN (v_source, v_target);
  SET LOCAL ROLE authenticated;
  IF public.preview_staging_fixture_stock_split(v_source)->>'state' IS DISTINCT FROM 'unavailable' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: matching drums offered for split';
  END IF;
  BEGIN
    PERFORM public.split_staging_fixture_stock(v_source,v_receipt,v_target,100,v_tag || '-split');
    RAISE EXCEPTION 'SMOKE_FAIL: matching drums accepted for split';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'STAGING_SPLIT_UNSUPPORTED_FIXTURE' THEN RAISE; END IF;
  END;
  RESET ROLE;
  UPDATE public.products SET container_type = 'Jug' WHERE id IN (v_source, v_target);
  SET LOCAL ROLE authenticated;
  v_preview := public.preview_staging_fixture_stock_split(v_source);
  IF v_preview->>'state' IS DISTINCT FROM 'ready' OR v_preview->>'receipt_id' IS DISTINCT FROM v_receipt::text
     OR v_preview->>'target_id' IS DISTINCT FROM v_target::text OR (v_preview->>'shared_before')::numeric IS DISTINCT FROM 100 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: unexpected preview %', v_preview;
  END IF;
  BEGIN
    PERFORM public.split_staging_fixture_stock(v_source,v_receipt,v_target,100,NULL);
    RAISE EXCEPTION 'SMOKE_FAIL: missing key accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'STAGING_SPLIT_REQUEST_KEY_REQUIRED' THEN RAISE; END IF;
  END;
  -- Each nested transaction restores the valid fixture before the next case.
  FOREACH v_restriction IN ARRAY ARRAY['prebooked', 'on order', 'stocked destination', 'active hold',
      'prior movement', 'overflow warehouse', 'extra receipt', 'missing Derecho lot', 'wrong Derecho order line',
      'saved application link', 'closed receipt period', 'billed receipt'] LOOP
    BEGIN
      RESET ROLE;
      CASE v_restriction
        WHEN 'prebooked' THEN
          UPDATE public.inventory SET quantity_prebooked = 1 WHERE product_id = v_source;
        WHEN 'on order' THEN
          UPDATE public.inventory SET quantity_on_order = 1 WHERE product_id = v_source;
        WHEN 'stocked destination' THEN
          INSERT INTO public.inventory (product_id,location,quantity_available) VALUES (v_target,'Main Warehouse',1);
        WHEN 'active hold' THEN
          INSERT INTO public.customers (farm_name) VALUES ('Invented Split Customer ' || v_tag) RETURNING id INTO v_customer;
          INSERT INTO public.inventory_holds (product_id,customer_id,quantity,hold_type,source_id,created_by,is_active)
            VALUES (v_source,v_customer,1,'job',v_receipt,v_admin,true);
        WHEN 'prior movement' THEN
          INSERT INTO public.inventory_transactions (product_id,transaction_type,quantity,to_location,notes,performed_by)
            VALUES (v_source,'adjusted',1,'Main Warehouse','Synthetic movement check',v_admin);
        WHEN 'overflow warehouse' THEN
          INSERT INTO public.warehouses (name,is_active) VALUES (v_overflow,true);
          INSERT INTO public.inventory (product_id,location,quantity_available) VALUES (v_target,v_overflow,0);
        WHEN 'extra receipt' THEN
          INSERT INTO public.receiving_records (purchase_order_id,po_item_id,product_id,quantity_received,received_by,lot_number)
            SELECT purchase_order_id,po_item_id,v_source,1,v_admin,'FAKE-EXTRA-' || v_tag
            FROM public.receiving_records WHERE id = v_derecho_receipt;
        WHEN 'missing Derecho lot' THEN
          UPDATE public.receiving_records SET lot_number = 'FAKE-UNMATCHED-' || v_tag WHERE id = v_derecho_receipt;
        WHEN 'wrong Derecho order line' THEN
          UPDATE public.receiving_records SET po_item_id = v_line WHERE id = v_derecho_receipt;
        WHEN 'saved application link' THEN
          INSERT INTO public.customers (farm_name) VALUES ('Invented Split Trace ' || v_tag) RETURNING id INTO v_customer;
          INSERT INTO public.application_records (record_number,source_type,source_id,customer_id,application_date)
            VALUES ('FAKE-SPLIT-' || v_tag,'job',gen_random_uuid(),v_customer,current_date) RETURNING id INTO v_application;
          INSERT INTO public.application_record_lots (application_record_id,product_id,lot_number,source_receiving_record_id)
            VALUES (v_application,v_source,'FAKE-PLAYER-' || v_tag,v_receipt);
        WHEN 'closed receipt period' THEN
          INSERT INTO public.accounting_periods (period_start,period_end,status)
            VALUES ('2001-01-01','2001-01-31','closed')
            ON CONFLICT (period_start,period_end) DO UPDATE SET status = 'closed';
          UPDATE public.receiving_records SET received_at = '2001-01-15 12:00:00+00' WHERE id = v_receipt;
        WHEN 'billed receipt' THEN
          INSERT INTO public.vendors (name) VALUES (v_vendor) RETURNING id INTO v_bill_vendor;
      END CASE;
      SET LOCAL ROLE authenticated;
      IF v_restriction = 'billed receipt' THEN
        PERFORM public.create_vendor_bill(p_vendor_id => v_bill_vendor, p_purchase_order_id => v_player_po,
          p_bill_number => 'FAKE-SPLIT-' || v_tag, p_due_date => current_date + 30,
          p_subtotal_cents => 60000, p_idempotency_key => v_tag || '-bill');
      END IF;
      IF public.preview_staging_fixture_stock_split(v_source)->>'state' IS DISTINCT FROM 'unavailable' THEN
        RAISE EXCEPTION 'SMOKE_FAIL: % offered for split', v_restriction;
      END IF;
      BEGIN
        PERFORM public.split_staging_fixture_stock(v_source,v_receipt,v_target,
          (SELECT quantity_available FROM public.inventory WHERE product_id = v_source AND location = 'Main Warehouse'),
          v_tag || '-split');
        RAISE EXCEPTION 'SMOKE_FAIL: % accepted for split', v_restriction;
      EXCEPTION WHEN raise_exception THEN
        IF v_restriction = 'closed receipt period' AND SQLERRM LIKE 'Date % falls in closed accounting period%' THEN NULL;
        ELSIF v_restriction = 'billed receipt' AND SQLERRM LIKE 'RECEIVING_REVERSAL_BLOCKED_BY_VENDOR_BILL:%' THEN NULL;
        ELSIF SQLERRM <> (CASE v_restriction
            WHEN 'saved application link' THEN 'STAGING_SPLIT_SAVED_LOT_LINK'
            ELSE 'STAGING_SPLIT_STOCK_NOT_UNCOMMITTED' END) THEN RAISE; END IF;
      END;
      RAISE SQLSTATE 'P5601' USING MESSAGE = 'Rollback stock-eligibility smoke case';
    EXCEPTION WHEN SQLSTATE 'P5601' THEN NULL;
    END;
  END LOOP;
  BEGIN
    PERFORM public.split_staging_fixture_stock(v_source,v_receipt,v_target,99,v_tag || '-split');
    RAISE EXCEPTION 'SMOKE_FAIL: stale quantity accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'STAGING_SPLIT_PREVIEW_STALE' THEN RAISE; END IF;
  END;
  v_done := public.split_staging_fixture_stock(v_source,v_receipt,v_target,100,v_tag || '-split');
  IF v_done->>'state' IS DISTINCT FROM 'completed'
     OR public.split_staging_fixture_stock(v_source,v_receipt,v_target,100.0,v_tag || '-split') IS DISTINCT FROM v_done
     OR public.preview_staging_fixture_stock_split(v_source) IS DISTINCT FROM v_done
     OR (SELECT quantity_available FROM public.inventory WHERE product_id = v_source) IS DISTINCT FROM 40
     OR (SELECT quantity_available FROM public.inventory WHERE product_id = v_target) IS DISTINCT FROM 60 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: stock or completed replay differed';
  END IF;
  SELECT po_item_id INTO STRICT v_line FROM public.receiving_records WHERE id = (v_done->>'receipt_id')::uuid;
  IF (public.get_admin_cost_fields('purchase_order_items', ARRAY[v_line])->v_line::text->>'unit_cost_cents')::bigint
      IS DISTINCT FROM 1000 OR (SELECT cost_needs_review FROM public.purchase_order_items WHERE id = v_line) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'SMOKE_FAIL: replacement purchase order did not preserve confirmed unit cost in cents';
  END IF;
  IF (SELECT status FROM public.purchase_orders WHERE id = v_player_po) IS DISTINCT FROM 'cancelled'
     OR NOT EXISTS (SELECT 1 FROM public.financial_audit_log WHERE entity_id = v_receipt AND operation_type = 'receiving_reversed') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: original purchase order cancellation or receipt audit missing';
  END IF;
  BEGIN
    PERFORM public.split_staging_fixture_stock(v_source,v_receipt,v_target,100,v_tag || '-other-split');
    RAISE EXCEPTION 'SMOKE_FAIL: changed retry key accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'STAGING_SPLIT_CONFLICTING_RETRY' THEN RAISE; END IF;
  END;
  RESET ROLE;
  UPDATE public.profiles SET role = 'admin', is_active = false WHERE id = v_rep;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  PERFORM set_config('request.jwt.claims', (v_claims || jsonb_build_object('sub',v_rep))::text, true);
  BEGIN
    PERFORM public.preview_staging_fixture_stock_split(v_source);
    RAISE EXCEPTION 'SMOKE_FAIL: inactive admin reached preview';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'STAGING_SPLIT_ADMIN_REQUIRED' THEN RAISE; END IF;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', v_claims::text, true);
  UPDATE public.profiles SET is_active = true WHERE id = v_rep;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  PERFORM set_config('request.jwt.claims', (v_claims || jsonb_build_object('sub',v_rep))::text, true);
  BEGIN
    PERFORM public.split_staging_fixture_stock(v_source,v_receipt,v_target,100,v_tag || '-split');
    RAISE EXCEPTION 'SMOKE_FAIL: another admin replayed the split';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'STAGING_SPLIT_CONFLICTING_RETRY' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
