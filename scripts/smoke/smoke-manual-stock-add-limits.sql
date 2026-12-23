-- Adding stock by hand starts a product's stock row with exactly what was typed, once, and only an admin may. Everything rolls back.
--   1. 12.5 gallons are added: on hand is 12.5 with none promised or on order, the stock log has one line for 12.5 by that
--      admin, and the reorder and minimum levels are kept. The same request sent twice adds it once.
--   2. Refused: a product that already has a stock row, a sales rep, a field worker, a request under someone else's name, no
--      request key, a used key with another amount, any place but Main Warehouse, an unknown product, not a number, and
--      part of a product sold by the whole item.
--   3. Zero or a minus amount starts the row at 0 with nothing in the stock log, never below zero. The typed cost is in
--      neither the stock row nor the stock log, which sales reps can read.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_p uuid; v_new uuid; v_each uuid; v_zero uuid; v_minus uuid;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_res2 jsonb; v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit) VALUES ('[SMOKE] Stock Add ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit) VALUES ('[SMOKE] Stock Add Other ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_new;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit) VALUES ('[SMOKE] Stock Add Zero ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_zero;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit) VALUES ('[SMOKE] Stock Add Minus ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_minus;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit) VALUES ('[SMOKE] Stock Add Each ' || v_tag, 'Ea', 'dry', 'Ea') RETURNING id INTO v_each;

  -- 1: added once, sent twice.
  v_res := manual_inventory_add(v_p, 'Main Warehouse', 12.5, NULL, v_admin, NULL, 987.65, 'smk-msa-1-' || v_tag, 5, 2);
  v_res2 := manual_inventory_add(v_p, 'Main Warehouse', 12.5, NULL, v_admin, NULL, 987.65, 'smk-msa-1-' || v_tag, 5, 2);
  SELECT format('%s on hand in %s, %s promised, %s on order, unit %s, reorder at %s, minimum %s; log: %s', trim_scale(i.quantity_available), i.location,
      trim_scale(i.quantity_prebooked), trim_scale(i.quantity_on_order), lower(i.unit_size), trim_scale(i.reorder_point), trim_scale(i.min_stock_level),
      (SELECT string_agg(format('%s %s to %s by the admin: %s', transaction_type, trim_scale(quantity), to_location, performed_by = v_admin), ', ')
         FROM inventory_transactions WHERE product_id = v_p))
    INTO v_got FROM inventory i WHERE i.product_id = v_p;
  IF v_got IS DISTINCT FROM '12.5 on hand in Main Warehouse, 0 promised, 0 on order, unit gal, reorder at 5, minimum 2; log: adjusted 12.5 to Main Warehouse by the admin: t'
     OR v_res IS DISTINCT FROM v_res2 THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after adding 12.5, sent twice: %; second answer %', v_got, v_res2;
  END IF;
  -- Looked for in dollars and in cents.
  IF EXISTS (SELECT 1 FROM inventory_transactions WHERE product_id = v_p AND to_jsonb(inventory_transactions)::text ~ '987\.65|: "?98765')
     OR EXISTS (SELECT 1 FROM inventory WHERE product_id = v_p AND to_jsonb(inventory)::text ~ '987\.65|: "?98765') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: the typed cost is in the stock row or the stock log, which sales reps can read';
  END IF;

  -- 2: refusals.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('it already has a stock row',  v_admin,  v_admin,  v_p,               'Main Warehouse', '5'::text, 'new'::text, 'Inventory record already exists%'),
      ('a sales rep',                 v_rep,    v_rep,    v_new,             'Main Warehouse', '5',       'new',       'INSUFFICIENT_ROLE%'),
      ('a field worker',              v_worker, v_worker, v_new,             'Main Warehouse', '5',       'new',       'INSUFFICIENT_ROLE%'),
      ('sent under another name',     v_admin,  v_rep,    v_new,             'Main Warehouse', '5',       'new',       'ACTOR_MISMATCH%'),
      ('no request key',              v_admin,  v_admin,  v_new,             'Main Warehouse', '5',       NULL,        'IDEMPOTENCY_KEY_REQUIRED%'),
      ('a used key, another amount',  v_admin,  v_admin,  v_p,               'Main Warehouse', '13',      'smk-msa-1-' || v_tag, 'IDEMPOTENCY_INTENT_MISMATCH%'),
      ('another place',               v_admin,  v_admin,  v_new,             'Back Lot',       '5',       'new',       'UNKNOWN_STORAGE_LOCATION%'),
      ('an unknown product',          v_admin,  v_admin,  gen_random_uuid(), 'Main Warehouse', '5',       'new',       'Product not found%'),
      ('not a number',                v_admin,  v_admin,  v_new,             'Main Warehouse', 'NaN',     'new',       '%inventory_quantity_available_finite_chk%'),
      ('part of a whole item',        v_admin,  v_admin,  v_each,            'Main Warehouse', '2.5',     'new',       'WHOLE_ITEMS_ONLY%')
    ) AS c(label, actor, sent_as, product, place, qty, request_key, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_case.actor, 'role', 'authenticated')::text, true);
    v_err := NULL;
    BEGIN
      PERFORM manual_inventory_add(v_case.product, v_case.place, v_case.qty::numeric, NULL, v_case.sent_as, NULL, 987.65,
        CASE v_case.request_key WHEN 'new' THEN 'smk-msa-x-' || md5(v_case.label || v_tag) ELSE v_case.request_key END, 5, 2);
    EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: adding stock was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 3: zero and minus 5; and 3 whole items are fine.
  PERFORM manual_inventory_add(v_zero, 'Main Warehouse', 0, NULL, v_admin, NULL, NULL, 'smk-msa-2-' || v_tag);
  PERFORM manual_inventory_add(v_minus, 'Main Warehouse', -5, NULL, v_admin, NULL, NULL, 'smk-msa-3-' || v_tag);
  PERFORM manual_inventory_add(v_each, 'Main Warehouse', 3, NULL, v_admin, NULL, NULL, 'smk-msa-4-' || v_tag);
  SELECT string_agg(format('%s on hand, %s logged', trim_scale(i.quantity_available), (SELECT count(*) FROM inventory_transactions t WHERE t.product_id = i.product_id)),
      '; ' ORDER BY array_position(ARRAY[v_zero, v_minus, v_each], i.product_id))
    INTO v_got FROM inventory i WHERE i.product_id IN (v_zero, v_minus, v_each);
  IF v_got IS DISTINCT FROM '0 on hand, 0 logged; 0 on hand, 0 logged; 3 on hand, 1 logged' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: after adding 0, minus 5 and 3 whole items: %', v_got;
  END IF;

  -- The database lets signed-in users run it, and nobody signed out.
  IF has_function_privilege('anon', 'public.manual_inventory_add'::regproc, 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.manual_inventory_add'::regproc, 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: manual_inventory_add is open to signed-out callers, or closed to signed-in users';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
