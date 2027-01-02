-- Merging an order's draft invoices: invoice lines never move to another invoice, so it is refused. Everything rolls back.
--   1. An order with one draft answers "nothing to merge", and the same request sent twice answers the same.
--   2. Refused: two real drafts from two deliveries, a used key for another order, no key, an unknown order,
--      a field worker, someone else's name, nobody signed in.
DO $smoke$
DECLARE
  v_admin uuid; v_worker uuid; v_customer uuid; v_product uuid; v_order uuid; v_other uuid; v_line uuid; v_delivery uuid;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_err text; v_case record; v_n int; v_qty int;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Merge Drafts ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Merge ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_product;
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_product, 'row_version', (SELECT pricing_version FROM products WHERE id = v_product), 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke merge drafts setup')), v_admin, 'smk-mdl-p-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-mdl-a-' || v_tag);
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
  VALUES (v_product, 'Main Warehouse', 100, 0, 'Gal');

  -- The first order gets one delivery (one draft), the second gets two (two drafts).
  FOR v_n IN 1..2 LOOP
    v_other := v_order;
    v_order := (create_direct_order(v_customer, v_today, 'smoke', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_product, 'product_name', 'smoke', 'quantity', 10, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'gal')),
      v_admin, 'smk-mdl-o' || v_n || '-' || v_tag)->>'order_id')::uuid;
    SELECT id INTO STRICT v_line FROM order_items WHERE order_id = v_order;
    FOR v_qty IN SELECT unnest(CASE v_n WHEN 1 THEN ARRAY[3] ELSE ARRAY[4, 5] END) LOOP
      v_delivery := (create_delivery_with_items(v_order, v_customer, v_today, jsonb_build_array(jsonb_build_object(
        'order_item_id', v_line, 'product_id', v_product, 'quantity', v_qty, 'unit_size', 'gal')), NULL, NULL, NULL, NULL,
        'smk-mdl-d' || v_qty || '-' || v_tag)->>'delivery_id')::uuid;
      PERFORM confirm_delivery(v_delivery, v_admin, 'smk-mdl-c' || v_qty || '-' || v_tag);
      PERFORM complete_delivery(v_delivery, 'No proof — recorded by office', v_admin, NULL, NULL, NULL,
        'smk-mdl-f' || v_qty || '-' || v_tag, NULL, 'no_proof', 'Rollback smoke reason');
    END LOOP;
  END LOOP;
  SELECT count(*) FILTER (WHERE order_id = v_other) * 10 + count(*) FILTER (WHERE order_id = v_order) INTO v_n
    FROM invoices WHERE order_id IN (v_other, v_order) AND status = 'draft';
  IF v_n <> 12 THEN RAISE EXCEPTION 'SMOKE_FAIL: setup expected 1 and 2 drafts, got %', v_n; END IF;

  -- 1
  v_res := consolidate_draft_invoices(v_other, v_admin, 'smk-mdl-one-' || v_tag);
  IF v_res->>'consolidated' IS DISTINCT FROM 'false' OR v_res IS DISTINCT FROM consolidate_draft_invoices(v_other, v_admin, 'smk-mdl-one-' || v_tag) THEN
    RAISE EXCEPTION 'SMOKE_FAIL: one draft was not answered "nothing to merge" both times: %', v_res;
  END IF;

  -- 2
  FOR v_case IN
    SELECT * FROM (VALUES
      ('two real drafts',              v_admin,  v_admin,  v_order,           'new'::text,             'INVOICE_ITEM_LINEAGE_IMMUTABLE%'),
      ('a used key, another order',    v_admin,  v_admin,  v_order,           'smk-mdl-one-' || v_tag, 'IDEMPOTENCY_%'),
      ('no key',                       v_admin,  v_admin,  v_order,           NULL,                    'IDEMPOTENCY_KEY_REQUIRED%'),
      ('an unknown order',             v_admin,  v_admin,  gen_random_uuid(), 'new',                   'ORDER_NOT_FOUND%'),
      ('a field worker',               v_worker, v_worker, v_order,           'new',                   'INSUFFICIENT_ROLE%'),
      ('sent under another name',      v_admin,  v_worker, v_order,           'new',                   'ACTOR_MISMATCH%'),
      ('nobody signed in',             NULL,     NULL,     v_order,           'new',                   'AUTH_REQUIRED%')
    ) AS c(label, actor, sent_as, order_id, request_key, expected)
  LOOP
    v_err := NULL;
    BEGIN
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
      PERFORM consolidate_draft_invoices(v_case.order_id, v_case.sent_as,
        CASE v_case.request_key WHEN 'new' THEN 'smk-mdl-x-' || md5(v_case.label || v_tag) ELSE v_case.request_key END);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: merging drafts was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
