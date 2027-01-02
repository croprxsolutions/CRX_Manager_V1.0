-- Editing a delivery changes only what was sent, never schedules more than the order has left, and moves no stock.
-- Everything rolls back.
--   1. A rep moves 6 of 10 to 7 on their own order, a new day and a driver, with 3 on another delivery: the load is 7, the
--      notes and time not sent are kept, the driver is told once, stock and the order do not move. Sent twice, saved once.
--   2. Refused: 8 when only 7 are free, a product line of another order, one line twice, not a number, a completed,
--      canceled or deleted delivery, new amounts once it has started, a form opened before someone else's change, a sales
--      rep on another rep's order or with the Deliveries page turned off, a field worker, someone else's name, no request
--      key, and a used key with another amount.
--   3. Unassigning names the driver it replaces, tells them, and is refused when the driver changed or the delivery has
--      started. A field can be emptied, but not set and emptied in one save. A started delivery can still change day.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_p uuid; v_inv uuid;
  v_order uuid; v_line uuid; v_order2 uuid; v_line2 uuid; v_ids uuid[] := '{}'; v_i integer;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_res2 jsonb; v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Edit Limits ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit)
  VALUES ('[SMOKE] Edit Limits ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  v_res := preview_product_pricing_changes('product_page', NULL, jsonb_build_array(jsonb_build_object(
      'product_id', v_p, 'row_version', (SELECT pricing_version FROM products WHERE id = v_p), 'pricing_mode', 'margin_driven',
      'new_cost', '6.00', 'tier1_margin_percent', '40', 'tier2_margin_percent', '40', 'tier3_margin_percent', '40',
      'change_reason', 'Rollback smoke edit limits setup')), v_admin, 'smk-edl-p-' || v_tag);
  PERFORM apply_product_pricing_change_set((v_res->>'change_set_id')::uuid, v_res->>'request_fingerprint', v_admin, 'smk-edl-a-' || v_tag);
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size)
  VALUES (v_p, 'Main Warehouse', 100, 0, 'Gal') RETURNING id INTO v_inv;

  -- The rep's order of 10, and one of 6 under the admin's name.
  FOR v_i IN 1..2 LOOP
    v_res := create_direct_order(v_customer, v_today, '[SMOKE] edit limits ' || v_i, NULL, jsonb_build_array(jsonb_build_object('product_id', v_p,
      'product_name', '[SMOKE] Edit Limits ' || v_tag, 'quantity', CASE v_i WHEN 1 THEN 10 ELSE 6 END, 'price_per_unit', 10, 'unit_cost', 6, 'unit_size', 'gal')),
      v_admin, 'smk-edl-o' || v_i || '-' || v_tag, NULL, NULL, CASE v_i WHEN 1 THEN v_rep END);
    IF v_i = 1 THEN v_order := (v_res->>'order_id')::uuid; ELSE v_order2 := (v_res->>'order_id')::uuid; END IF;
  END LOOP;
  SELECT id INTO STRICT v_line FROM order_items WHERE order_id = v_order;
  SELECT id INTO STRICT v_line2 FROM order_items WHERE order_id = v_order2;
  UPDATE orders SET salesman_id = v_admin WHERE id = v_order2; -- a database may have only one sales rep; anyone else's name will do
  -- 1 and 2 are the rep's 6 and 3. 3 to 6 are the admin's, 1 each: open, completed, canceled and deleted.
  FOR v_i IN 1..6 LOOP
    v_res := create_delivery_with_items(CASE WHEN v_i <= 2 THEN v_order ELSE v_order2 END, v_customer, v_today, jsonb_build_array(jsonb_build_object(
      'order_item_id', CASE WHEN v_i <= 2 THEN v_line ELSE v_line2 END, 'product_id', v_p, 'quantity', CASE v_i WHEN 1 THEN 6 WHEN 2 THEN 3 ELSE 1 END, 'unit_size', 'gal')),
      NULL, NULL, '8:00', 'smoke gate code', 'smk-edl-d' || v_i || '-' || v_tag);
    v_ids := v_ids || COALESCE((v_res->>'delivery_id')::uuid, (v_res->>'id')::uuid);
  END LOOP;
  PERFORM confirm_delivery(v_ids[4], v_admin, 'smk-edl-s4-' || v_tag);
  PERFORM complete_delivery(v_ids[4], 'No proof — recorded by office', v_admin, NULL, NULL, NULL, 'smk-edl-f4-' || v_tag, NULL, 'no_proof', 'Rollback smoke, no signature');
  PERFORM cancel_delivery(v_ids[5], 'smoke', v_admin, 'smk-edl-c5-' || v_tag);
  UPDATE deliveries SET deleted_at = now() WHERE id = v_ids[6];

  -- 1: the rep's edit, sent twice.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  FOR v_i IN 1..2 LOOP
    v_res2 := v_res;
    v_res := edit_delivery(v_ids[1], p_assigned_driver => v_worker, p_scheduled_date => v_today + 3, p_priority => 'high',
      p_items => jsonb_build_array(jsonb_build_object('order_item_id', v_line, 'product_id', v_p, 'quantity', 7, 'unit_size', 'gal')),
      p_performed_by => v_rep, p_idempotency_key => 'smk-edl-1-' || v_tag);
  END LOOP;
  SELECT format('load %s, in 3 days %s, driver set %s, %s, %s, %s, edited by the rep %s, %s; driver told %s, logged %s; %s on hand, %s promised, order %s with %s left',
      (SELECT string_agg(trim_scale(quantity)::text, '+') FROM delivery_items WHERE delivery_id = d.id), d.scheduled_date = v_today + 3, d.assigned_driver = v_worker,
      d.priority, d.scheduled_time, d.delivery_notes, d.last_edited_by = v_rep, d.status,
      (SELECT count(*) FROM notifications WHERE related_entity_id = d.id AND user_id = v_worker AND title = 'New Delivery Assigned'),
      (SELECT count(*) FROM activity_feed WHERE related_entity_id = d.id AND event_type = 'delivery_edited'),
      trim_scale(i.quantity_available), trim_scale(i.quantity_prebooked), o.status, trim_scale(l.quantity_remaining))
    INTO v_got FROM deliveries d, inventory i, orders o, order_items l WHERE d.id = v_ids[1] AND i.id = v_inv AND o.id = v_order AND l.id = v_line;
  IF v_got IS DISTINCT FROM 'load 7, in 3 days t, driver set t, high, 8:00, smoke gate code, edited by the rep t, scheduled; driver told 1, logged 1; 99 on hand, 15 promised, order confirmed with 10 left'
     OR v_res IS DISTINCT FROM v_res2 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after the rep''s edit, sent twice: %; answers % and %', v_got, v_res2, v_res;
  END IF;

  -- 2: refusals.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('8 with 7 free',                v_rep,    v_rep,    v_ids[1], v_line,  '8'::text, 'new'::text, 'Cannot schedule 8 units of % only 7 available (10 remaining on order, 3 on other deliveries)%'),
      ('another order''s line',        v_rep,    v_rep,    v_ids[1], v_line2, '1',       'new',       'Order item % not found on order%'),
      ('one line twice',               v_rep,    v_rep,    v_ids[1], v_line,  '3',       'new',       'DELIVERY_LINE_DUPLICATE%'),
      ('not a number',                 v_rep,    v_rep,    v_ids[1], v_line,  'NaN',     'new',       'Cannot schedule NaN units%'),
      ('already completed',            v_admin,  v_admin,  v_ids[4], v_line2, '1',       'new',       'Cannot edit a completed delivery%'),
      ('already canceled',             v_admin,  v_admin,  v_ids[5], v_line2, '1',       'new',       'Cannot edit a cancelled delivery%'),
      ('deleted',                      v_admin,  v_admin,  v_ids[6], v_line2, '1',       'new',       'Delivery not found%'),
      ('new amounts after it started', v_admin,  v_admin,  v_ids[2], v_line,  '1',       'new',       'Cannot edit delivery items once delivery is in progress%'),
      ('changed since the form',       v_rep,    v_rep,    v_ids[1], v_line,  '5',       'new',       'DELIVERY_CHANGED%'),
      ('rep, someone else''s order',   v_rep,    v_rep,    v_ids[3], v_line2, '1',       'new',       'DELIVERY_OTHER_REP%'),
      ('rep without the page',         v_rep,    v_rep,    v_ids[1], v_line,  '5',       'new',       'PAGE_ACCESS_DENIED%'),
      ('a driver or field worker',     v_worker, v_worker, v_ids[1], v_line,  '5',       'new',       'INSUFFICIENT_ROLE%'),
      ('sent under another name',      v_rep,    v_admin,  v_ids[1], v_line,  '5',       'new',       'ACTOR_MISMATCH%'),
      ('no request key',               v_rep,    v_rep,    v_ids[1], v_line,  '5',       NULL,        'IDEMPOTENCY_KEY_REQUIRED%'),
      ('a used key, another amount',   v_rep,    v_rep,    v_ids[1], v_line,  '6',       'smk-edl-1-' || v_tag, 'IDEMPOTENCY_INTENT_MISMATCH%')
    ) AS c(label, actor, sent_as, delivery, line, qty, request_key, expected)
  LOOP
    v_err := NULL;
    BEGIN
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
      CASE v_case.label
        WHEN 'new amounts after it started' THEN PERFORM confirm_delivery(v_ids[2], v_admin, 'smk-edl-s2-' || v_tag);
        WHEN 'rep without the page' THEN UPDATE profiles SET denied_pages = ARRAY['deliveries'] WHERE id = v_rep;
        ELSE NULL;
      END CASE;
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
      PERFORM edit_delivery(v_case.delivery, p_assigned_driver => v_worker, p_scheduled_date => v_today + 3, p_priority => 'high',
        p_items => jsonb_build_array(jsonb_build_object('order_item_id', v_case.line, 'product_id', v_p, 'quantity', v_case.qty, 'unit_size', 'gal'))
          || CASE v_case.label WHEN 'one line twice' THEN jsonb_build_array(jsonb_build_object('order_item_id', v_case.line, 'product_id', v_p, 'quantity', 4, 'unit_size', 'gal')) ELSE '[]' END,
        p_performed_by => v_case.sent_as,
        p_idempotency_key => CASE v_case.request_key WHEN 'new' THEN 'smk-edl-x-' || md5(v_case.label || v_tag) ELSE v_case.request_key END,
        p_expected_updated_at => CASE v_case.label WHEN 'changed since the form' THEN now() - interval '1 hour' END);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: an edit was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 3: the driver and the emptied fields.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('unassign, nobody named',      NULL::uuid, NULL::uuid, NULL::text, 'DRIVER_EXPECTED_REQUIRED%'),
      ('unassign, driver changed',    NULL,       v_rep,      NULL,       'DRIVER_CHANGED%'),
      ('unassign and assign',         v_worker,   v_worker,   NULL,       'DRIVER_CONFLICT%'),
      ('unassign after it started',   NULL,       v_worker,   NULL,       'DRIVER_CLEAR_STARTED%'),
      ('set and empty the notes',     NULL,       v_worker,   'new note', 'CLEAR_FIELDS_CONFLICT%')
    ) AS c(label, driver, expected_driver, notes, expected)
  LOOP
    v_err := NULL;
    BEGIN
      IF v_case.label = 'unassign after it started' THEN PERFORM confirm_delivery(v_ids[1], v_admin, 'smk-edl-s1-' || v_tag); END IF;
      PERFORM edit_delivery(v_ids[1], p_assigned_driver => v_case.driver, p_delivery_notes => v_case.notes, p_performed_by => v_admin,
        p_idempotency_key => 'smk-edl-y-' || md5(v_case.label || v_tag), p_clear_driver => true, p_expected_driver => v_case.expected_driver, p_clear_fields => ARRAY['notes']);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: an edit was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM edit_delivery(v_ids[1], p_performed_by => v_admin, p_idempotency_key => 'smk-edl-3-' || v_tag, p_clear_driver => true, p_expected_driver => v_worker, p_clear_fields => ARRAY['notes']);
  PERFORM confirm_delivery(v_ids[1], v_admin, 'smk-edl-s1b-' || v_tag);
  PERFORM edit_delivery(v_ids[1], p_scheduled_date => v_today + 4, p_performed_by => v_admin, p_idempotency_key => 'smk-edl-4-' || v_tag);
  SELECT format('driver %s, notes %s, time %s, load %s, in 4 days %s, %s; driver told %s', COALESCE(d.assigned_driver::text, 'none'), COALESCE(d.delivery_notes, 'none'), d.scheduled_time,
      (SELECT string_agg(trim_scale(quantity)::text, '+') FROM delivery_items WHERE delivery_id = d.id), d.scheduled_date = v_today + 4, d.status,
      (SELECT count(*) FROM notifications WHERE related_entity_id = d.id AND user_id = v_worker AND title = 'Delivery Unassigned'))
    INTO v_got FROM deliveries d WHERE d.id = v_ids[1];
  IF v_got IS DISTINCT FROM 'driver none, notes none, time 8:00, load 7, in 4 days t, in_progress; driver told 1' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after unassigning, emptying the notes, starting and moving the day: %', v_got;
  END IF;

  -- The database lets signed-in users run it, and nobody signed out.
  IF has_function_privilege('anon', 'public.edit_delivery'::regproc, 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.edit_delivery'::regproc, 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: edit_delivery is open to signed-out callers, or closed to signed-in users';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
