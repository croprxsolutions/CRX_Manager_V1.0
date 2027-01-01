-- ============================================================================
-- SMOKE TEST (rolled back by design): cancel_return lifecycle guard
-- ----------------------------------------------------------------------------
-- THE CHAIN:
--   create_return -> approve_return -> receive_return -> failed active delete
--   probes -> failed NULL/forged actor cancel probes -> cancel_return ->
--   idempotent replay. The 7 units are first delivered and their invoice posted.
--
-- PASS contract: execute this whole file as ONE statement. It must terminate
-- with error text containing SMOKE_PASS_ROLLBACK. Any other error is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_suffix text := substr(md5(random()::text), 1, 8);
  v_customer_id uuid;
  v_product_id uuid;
  v_inventory_id uuid;
  v_pricing jsonb;
  v_order_id uuid;
  v_order_item_id uuid;
  v_return_id uuid;
  v_delivery uuid;
  v_photo uuid;
  v_res jsonb;
  v_res_replay jsonb;
  v_qty numeric;
  v_n int;
  v_status text;
  v_by uuid;
  v_reason text;
  v_ts timestamptz;
BEGIN
  SELECT id INTO v_admin
    FROM profiles
   WHERE role = 'admin'
     AND is_active = true
   ORDER BY created_at
   LIMIT 1;

  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: no active admin profile found';
  END IF;

  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text,
    true
  );

  INSERT INTO customers (farm_name)
  VALUES ('[SMOKE] Cancel Return Farm ' || v_suffix)
  RETURNING id INTO v_customer_id;

  INSERT INTO products (product_name, product_form, inventory_unit)
  VALUES ('[SMOKE] Cancel Return Product ' || v_suffix, 'liquid', 'Gal')
  RETURNING id INTO v_product_id;

  -- A sale line needs a cost basis (COST_BASIS_REQUIRED): price the product the governed way.
  v_pricing := preview_product_pricing_changes('product_page', NULL,
    jsonb_build_array(jsonb_build_object(
      'product_id', v_product_id,
      'row_version', (SELECT pricing_version FROM products WHERE id = v_product_id),
      'pricing_mode', 'price_driven', 'new_cost', '6.00',
      'tier1_price', '10.00', 'tier2_price', '10.00', 'tier3_price', '10.00'
    )), v_admin, 'smk-cancel-return-' || v_suffix || '-cost-preview');
  IF v_pricing->>'status' IS DISTINCT FROM 'previewed'
     OR (v_pricing->>'apply_allowed')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SMOKE_SETUP: governed cost preview refused: %', v_pricing;
  END IF;
  PERFORM apply_product_pricing_change_set(
    (v_pricing->>'change_set_id')::uuid, v_pricing->>'request_fingerprint', v_admin,
    'smk-cancel-return-' || v_suffix || '-cost-apply');

  INSERT INTO inventory (product_id, location, quantity_available)
  VALUES (v_product_id, 'Main Warehouse', 107)
  RETURNING id INTO v_inventory_id;

  INSERT INTO orders (order_number, customer_id, salesman_id)
  VALUES ('SMK-CANCEL-RETURN-' || v_suffix, v_customer_id, v_admin)
  RETURNING id INTO v_order_id;

  INSERT INTO order_items (
    order_id, product_id, product_name, price_per_unit, total_units_needed,
    unit_size, total_price, quantity_delivered, quantity_remaining
  ) VALUES (
    v_order_id, v_product_id, '[SMOKE] Cancel Return Product ' || v_suffix,
    10, 7, 'gal', 70, 0, 7
  )
  RETURNING id INTO v_order_item_id;

  -- A return comes off delivered units (20270409110000 and 20270409120000): deliver all 7 the way the app does,
  -- which draws the warehouse from 107 to the 100 the rest of the chain starts from.
  INSERT INTO deliveries (delivery_number, order_id, customer_id, scheduled_date, status, created_by)
  VALUES ('SMK-CANCEL-RETURN-D-' || v_suffix, v_order_id, v_customer_id,
    (now() AT TIME ZONE 'America/Chicago')::date, 'scheduled', v_admin)
  RETURNING id INTO v_delivery;
  INSERT INTO delivery_items (delivery_id, order_item_id, product_id, quantity, quantity_delivered, unit_size)
  VALUES (v_delivery, v_order_item_id, v_product_id, 7, 7, 'gal');
  UPDATE deliveries SET status = 'in_progress' WHERE id = v_delivery;
  INSERT INTO storage.objects (bucket_id, name, owner_id, metadata)
  VALUES ('delivery-photos', 'delivery-photos/' || v_delivery || '/ticket.jpg', v_admin::text,
    '{"size": 1024, "mimetype": "image/jpeg"}'::jsonb);
  -- 20270315083100: a ticket photo is refused unless it was saved with the lines the screen showed. The column is
  -- missing on older proof schemas, which take the second insert.
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'delivery_photos' AND column_name = 'lines_seen') THEN
    INSERT INTO delivery_photos (delivery_id, storage_path, image_url, uploaded_by, caption, sort_order, lines_seen)
    VALUES (v_delivery, 'delivery-photos/' || v_delivery || '/ticket.jpg', 'x', v_admin, 'Signed paper delivery ticket', 1,
      (SELECT jsonb_agg(jsonb_build_object('order_item_id', di.order_item_id, 'product_id', di.product_id,
              'quantity', di.quantity, 'delivered', di.quantity))
         FROM delivery_items di WHERE di.delivery_id = v_delivery))
    RETURNING id INTO v_photo;
  ELSE
    INSERT INTO delivery_photos (delivery_id, storage_path, image_url, uploaded_by, caption, sort_order)
    VALUES (v_delivery, 'delivery-photos/' || v_delivery || '/ticket.jpg', 'x', v_admin, 'Signed paper delivery ticket', 1)
    RETURNING id INTO v_photo;
  END IF;
  PERFORM complete_delivery(v_delivery, '[SMOKE] Receiver', v_admin, NULL, NULL, NULL,
    'smk-cancel-return-' || v_suffix || '-deliver', now(), 'paper_ticket', v_photo::text);
  SELECT quantity_available INTO v_qty FROM inventory WHERE id = v_inventory_id;
  IF v_qty IS DISTINCT FROM 100 THEN
    RAISE EXCEPTION 'SMOKE_SETUP: inventory after delivery = %, expected 100', v_qty;
  END IF;
  -- The delivery drafted an invoice; units on a draft cannot be returned (RETURN_UNITS_ON_DRAFT), so post it.
  PERFORM post_invoice(i.id, _invoice_post_version(i.id), 'smk-cancel-return-' || v_suffix || '-post')
    FROM invoices i WHERE i.order_id = v_order_id AND i.status = 'draft' AND i.deleted_at IS NULL;

  v_res := create_return(
    jsonb_build_object(
      'customer_id', v_customer_id,
      'order_id', v_order_id,
      'reason', 'overstock'
    ),
    jsonb_build_array(jsonb_build_object(
      'order_item_id', v_order_item_id,
      'quantity', 7,
      'condition', 'unopened',
      'restock', true
    )),
    'smk-cancel-return-' || v_suffix || '-create'
  );
  v_return_id := (v_res->>'return_id')::uuid;
  IF v_return_id IS NULL THEN
    RAISE EXCEPTION 'SMOKE_FAIL: create_return returned %', v_res;
  END IF;

  v_res := approve_return(v_return_id, v_admin, 'smk-cancel-return-' || v_suffix || '-approve');
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE
     OR v_res->>'status' IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: approve_return returned %', v_res;
  END IF;

  v_res := receive_return(v_return_id, v_admin, 'smk-cancel-return-' || v_suffix || '-receive');
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE
     OR v_res->>'status' IS DISTINCT FROM 'received'
     OR COALESCE((v_res->>'restocked_count')::int, -1) <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: receive_return returned %', v_res;
  END IF;

  SELECT quantity_available INTO v_qty FROM inventory WHERE id = v_inventory_id;
  IF v_qty IS DISTINCT FROM 107 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: inventory after receive = %, expected 107', v_qty;
  END IF;

  BEGIN
    UPDATE returns SET deleted_at = now() WHERE id = v_return_id;
    RAISE EXCEPTION 'SMOKE_FAIL: active return was soft-deleted directly';
  EXCEPTION WHEN OTHERS THEN
    v_reason := SQLERRM;
    IF v_reason LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF v_reason NOT LIKE 'RETURN_DELETE_STATUS_LOCKED%' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: expected active soft-delete rejection, got %', v_reason;
    END IF;
  END;

  BEGIN
    DELETE FROM returns WHERE id = v_return_id;
    RAISE EXCEPTION 'SMOKE_FAIL: active return was hard-deleted directly';
  EXCEPTION WHEN OTHERS THEN
    v_reason := SQLERRM;
    IF v_reason LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF v_reason NOT LIKE 'RETURN_DELETE_STATUS_LOCKED%' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: expected active hard-delete rejection, got %', v_reason;
    END IF;
  END;

  BEGIN
    PERFORM cancel_return(v_return_id, 'bad null actor', NULL::uuid,
      'smk-cancel-return-' || v_suffix || '-null-actor');
    RAISE EXCEPTION 'SMOKE_FAIL: cancel_return accepted NULL actor';
  EXCEPTION WHEN OTHERS THEN
    v_reason := SQLERRM;
    IF v_reason LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF v_reason NOT LIKE 'ACTOR_MISMATCH%' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: expected NULL actor mismatch, got %', v_reason;
    END IF;
  END;

  BEGIN
    PERFORM cancel_return(v_return_id, 'bad forged actor', gen_random_uuid(),
      'smk-cancel-return-' || v_suffix || '-forged-actor');
    RAISE EXCEPTION 'SMOKE_FAIL: cancel_return accepted forged actor';
  EXCEPTION WHEN OTHERS THEN
    v_reason := SQLERRM;
    IF v_reason LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
    IF v_reason NOT LIKE 'ACTOR_MISMATCH%' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: expected forged actor mismatch, got %', v_reason;
    END IF;
  END;

  SELECT status INTO v_status FROM returns WHERE id = v_return_id;
  SELECT quantity_available INTO v_qty FROM inventory WHERE id = v_inventory_id;
  IF v_status <> 'received' OR v_qty IS DISTINCT FROM 107 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: failed probes mutated status=% inventory=%', v_status, v_qty;
  END IF;

  v_res := cancel_return(v_return_id, 'customer cancelled return after receipt', v_admin,
    'smk-cancel-return-' || v_suffix || '-cancel');
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE
     OR v_res->>'status' IS DISTINCT FROM 'cancelled'
     OR COALESCE((v_res->>'was_received')::boolean, false) IS NOT TRUE
     OR COALESCE((v_res->>'reversed_count')::int, -1) <> 1
     OR COALESCE((v_res->>'reversed_quantity')::numeric, -1) <> 7
     OR COALESCE((v_res->>'skipped_count')::int, -1) <> 0 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: cancel_return returned %', v_res;
  END IF;

  SELECT status, cancelled_by, cancellation_reason, cancelled_at
    INTO v_status, v_by, v_reason, v_ts
    FROM returns
   WHERE id = v_return_id;
  IF v_status <> 'cancelled'
     OR v_by IS DISTINCT FROM v_admin
     OR v_reason IS DISTINCT FROM 'customer cancelled return after receipt'
     OR v_ts IS NULL THEN
    RAISE EXCEPTION 'SMOKE_FAIL: return after cancel status=%, by=%, reason=%, at=%',
      v_status, v_by, v_reason, v_ts;
  END IF;

  SELECT quantity_available INTO v_qty FROM inventory WHERE id = v_inventory_id;
  IF v_qty IS DISTINCT FROM 100 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: inventory after cancel = %, expected 100', v_qty;
  END IF;

  SELECT count(*) INTO v_n
    FROM return_items
   WHERE return_id = v_return_id
     AND restocked = false;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: expected 1 return_item reset to restocked=false, found %', v_n;
  END IF;

  SELECT count(*) INTO v_n
    FROM inventory_transactions
   WHERE product_id = v_product_id
     AND transaction_type = 'returned'
     AND quantity < 0
     AND performed_by IS NOT DISTINCT FROM v_admin
     AND notes LIKE 'Cancel of return%';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: expected 1 actor-stamped reversal transaction, found %', v_n;
  END IF;

  SELECT count(*) INTO v_n
    FROM activity_feed
   WHERE event_type = 'return_cancelled'
     AND related_entity_type = 'return'
     AND related_entity_id = v_return_id
     AND performed_by IS NOT DISTINCT FROM v_admin;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: expected 1 actor-stamped return_cancelled activity row, found %', v_n;
  END IF;

  v_res_replay := cancel_return(v_return_id, 'customer cancelled return after receipt', v_admin,
    'smk-cancel-return-' || v_suffix || '-cancel');
  IF v_res_replay IS DISTINCT FROM v_res THEN
    RAISE EXCEPTION 'SMOKE_FAIL: idempotent replay changed result from % to %', v_res, v_res_replay;
  END IF;

  SELECT count(*) INTO v_n
    FROM inventory_transactions
   WHERE product_id = v_product_id
     AND transaction_type = 'returned'
     AND quantity < 0;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: idempotent replay created duplicate reversal transactions: %', v_n;
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
