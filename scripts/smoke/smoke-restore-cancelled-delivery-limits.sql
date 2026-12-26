-- Bringing a canceled delivery back schedules the same load again, only when the order still has room. Everything rolls back.
--   1. A canceled 6 of 10 is brought back: scheduled, still 6, with no stock and no promise moved, and the reason is logged.
--      The same request sent twice is one restore.
--   2. Refused: when another delivery has since taken the room, a delivery that is not canceled, an unknown one, no reason,
--      a sales rep, and a request sent under someone else's name.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_customer uuid; v_p uuid; v_inv uuid; v_order uuid; v_line uuid; v_ids uuid[] := '{}'; v_i integer;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_res2 jsonb; v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Restore Limits ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Restore Limits ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke restore limits setup')), v_admin, 'smk-rdl-p-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-rdl-a-' || v_tag);
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
  VALUES (v_p, 'Main Warehouse', 100, 0, 'Gal') RETURNING id INTO v_inv;
  v_order := (create_direct_order(v_customer, v_today, '[SMOKE] restore limits', NULL, jsonb_build_array(jsonb_build_object('product_id', v_p,
    'product_name', '[SMOKE] Restore Limits ' || v_tag, 'quantity', 10, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'gal')), v_admin, 'smk-rdl-o-' || v_tag, NULL)->>'order_id')::uuid;
  SELECT id INTO STRICT v_line FROM order_items WHERE order_id = v_order;
  -- A load of 6 is canceled, then another load of 6 is made and canceled too.
  FOR v_i IN 1..2 LOOP
    v_res := create_delivery_with_items(v_order, v_customer, v_today, jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'product_id', v_p,
      'quantity', 6, 'unit_size', 'gal')), NULL, NULL, NULL, NULL, 'smk-rdl-d' || v_i || '-' || v_tag);
    v_ids := v_ids || COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'id')::uuid);
    PERFORM cancel_delivery(v_ids[v_i], 'smoke', v_admin, 'smk-rdl-c' || v_i || '-' || v_tag);
  END LOOP;

  -- 1: the first comes back, asked for twice.
  v_res := restore_cancelled_delivery(v_ids[1], 'smoke called back', v_admin, 'smk-rdl-r1-' || v_tag);
  v_res2 := restore_cancelled_delivery(v_ids[1], 'smoke called back', v_admin, 'smk-rdl-r1-' || v_tag);
  SELECT format('%s, load %s; %s on hand, %s promised, %s left, order %s; logged %s', d.status,
      (SELECT string_agg(trim_scale(quantity)::text, '+') FROM delivery_items WHERE delivery_id = d.id), trim_scale(i.quantity_available),
      trim_scale(i.quantity_prebooked), trim_scale(l.quantity_remaining), o.status,
      (SELECT count(*) FROM financial_audit_log WHERE operation_type = 'delivery_restored' AND entity_id = d.id AND description LIKE '%smoke called back'))
    INTO v_got FROM deliveries d, inventory i, order_items l, orders o WHERE d.id = v_ids[1] AND i.id = v_inv AND l.id = v_line AND o.id = v_order;
  IF v_got IS DISTINCT FROM 'scheduled, load 6; 100 on hand, 10 promised, 10 left, order confirmed; logged 1' OR v_res IS DISTINCT FROM v_res2 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after a canceled 6 of 10 came back, asked for twice: %', v_got;
  END IF;

  -- 2: refusals. The second 6 no longer fits: 4 are left.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('no room left on the order', v_admin, v_admin, v_ids[2],          'why'::text, 'DELIVERY_OVER_ORDER%only 4 left to schedule%'),
      ('not canceled',              v_admin, v_admin, v_ids[1],          'why',       'Only cancelled deliveries can be restored (current status: scheduled)%'),
      ('an unknown delivery',       v_admin, v_admin, gen_random_uuid(), 'why',       'Delivery not found%'),
      ('no reason',                 v_admin, v_admin, v_ids[2],          '  ',        'Reason is required%'),
      ('a sales rep',               v_rep,   v_rep,   v_ids[2],          'why',       'INSUFFICIENT_ROLE%'),
      ('sent under another name',   v_rep,   v_admin, v_ids[2],          'why',       'ACTOR_MISMATCH%')
    ) AS c(label, actor, sent_as, delivery, reason, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      PERFORM restore_cancelled_delivery(v_case.delivery, v_case.reason, v_case.sent_as, 'smk-rdl-x-' || md5(v_case.label || v_tag));
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a restore was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;

  -- No screen uses this one, so signed-in users may not run it.
  IF has_function_privilege('anon', 'public.restore_cancelled_delivery'::regproc, 'EXECUTE') OR has_function_privilege('authenticated', 'public.restore_cancelled_delivery'::regproc, 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: restore_cancelled_delivery is open to app users';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
