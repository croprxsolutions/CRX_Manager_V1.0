-- A spray job holds exactly the stock it needs, however often it is asked to, and says what is short. Everything rolls back.
--   1. A job needing 640 oz and 2 gallons of one product holds 7 gallons, one hold, asked for twice. A hold someone changed
--      by hand is put right. Product the customer brings is not held.
--   2. Short is what is missing after stock promised to orders and other holds: 10 on hand, 3 promised and a 2 gallon hold
--      leave this job 2 short. A hold that ran out does not count. A product with no stock row is short in full.
--   3. A canceled job holds nothing and is short of nothing.
--   4. Admins and sales reps may; a driver or field worker, someone else's name and a signed-out caller are refused.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_worker uuid; v_customer uuid; v_p uuid; v_bare uuid; v_brought uuid; v_job uuid; v_inv uuid; v_i integer;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_res jsonb; v_err text; v_case record; v_got text;
BEGIN
  SELECT id INTO STRICT v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_rep FROM profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  SELECT id INTO STRICT v_worker FROM profiles WHERE role IN ('applicator', 'driver') AND is_active ORDER BY created_at, id LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  INSERT INTO customers (farm_name) VALUES ('[SMOKE] Job Reserve ' || v_tag) RETURNING id INTO v_customer;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit) VALUES ('[SMOKE] Job Reserve ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_p;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit) VALUES ('[SMOKE] Job Reserve No Stock ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_bare;
  INSERT INTO products (product_name, unit_size, product_form, inventory_unit) VALUES ('[SMOKE] Job Reserve Brought ' || v_tag, 'gal', 'liquid', 'Gal') RETURNING id INTO v_brought;
  INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, unit_size) VALUES (v_p, 'Main Warehouse', 10, 3, 'Gal') RETURNING id INTO v_inv;
  INSERT INTO jobs (job_number, customer_id, job_date, status, created_by) VALUES ('[SMOKE] JR-' || v_tag, v_customer, v_today, 'scheduled', v_admin) RETURNING id INTO v_job;
  INSERT INTO job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, customer_supplied)
  VALUES (v_job, v_p, 640, 'oz', 1000, false), (v_job, v_p, 2, 'gal', 1000, false), (v_job, v_brought, 50, 'gal', 0, true);

  -- 1: the hold is spoiled by hand, then asked for twice, by a rep.
  UPDATE inventory_holds SET quantity = 99 WHERE source_id = v_job;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM reserve_job_inventory(v_job, v_rep);
  v_res := reserve_job_inventory(v_job, v_rep);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SELECT format('holds: %s; answer %s; stock row %s on hand, %s promised', (SELECT string_agg(format('%s %s active %s', CASE product_id WHEN v_p THEN 'product' ELSE 'other' END, trim_scale(quantity), is_active), ', ') FROM inventory_holds WHERE source_id = v_job AND hold_type = 'job'),
      v_res, trim_scale(quantity_available), trim_scale(quantity_prebooked)) INTO v_got FROM inventory WHERE id = v_inv;
  IF v_got IS DISTINCT FROM 'holds: product 7 active t; answer {"success": true, "shortfalls": []}; stock row 10 on hand, 3 promised' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: a job needing 7 of the 7 gallons free, asked for twice: %', v_got;
  END IF;

  -- 2: 2 gallons held for the last time today, 4 held until yesterday, and a second product with no stock row.
  FOR v_i IN 1..2 LOOP
    v_res := create_inventory_hold(v_p, v_customer, CASE v_i WHEN 1 THEN 2 ELSE 4 END, 'manual', NULL, 'smoke', v_admin, true, 'smoke', 'smk-jsr-h' || v_i || '-' || v_tag);
    UPDATE inventory_holds SET expires_at = v_today - (v_i - 1) WHERE id = (v_res->>'hold_id')::uuid;
  END LOOP;
  INSERT INTO job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, customer_supplied) VALUES (v_job, v_bare, 1.5, 'gal', 1000, false);
  v_res := reserve_job_inventory(v_job, v_admin);
  SELECT string_agg(format('%s %s', CASE (s->>'product_id')::uuid WHEN v_p THEN 'product' WHEN v_bare THEN 'no stock row' ELSE 'other' END, trim_scale((s->>'short')::numeric)), ', '
      ORDER BY (s->>'short')::numeric) INTO v_got FROM jsonb_array_elements(v_res->'shortfalls') s;
  IF v_got IS DISTINCT FROM 'no stock row 1.5, product 2' THEN RAISE EXCEPTION 'SMOKE_FAIL: what the job is short: %', v_got; END IF;

  -- 4: who may.
  FOR v_case IN
    SELECT * FROM (VALUES
      ('a driver or field worker', v_worker,   v_worker, 'INSUFFICIENT_ROLE%'),
      ('sent under another name',  v_rep,      v_admin,  'ACTOR_MISMATCH%'),
      ('signed out',               NULL::uuid, NULL,     'AUTH_REQUIRED%')
    ) AS c(label, actor, sent_as, expected)
  LOOP
    PERFORM set_config('request.jwt.claims', CASE WHEN v_case.actor IS NULL THEN '' ELSE json_build_object('sub', v_case.actor, 'role', 'authenticated')::text END, true);
    v_err := NULL;
    BEGIN PERFORM reserve_job_inventory(v_job, v_case.sent_as); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
    IF v_err IS NULL OR v_err NOT LIKE v_case.expected THEN
      RAISE EXCEPTION 'SMOKE_FAIL: reserving for a job was not refused (%): expected %, got %', v_case.label, v_case.expected, COALESCE(v_err, 'it was allowed');
    END IF;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 3: canceled.
  UPDATE jobs SET status = 'cancelled' WHERE id = v_job;
  v_res := reserve_job_inventory(v_job, v_admin);
  SELECT format('%s holds, short %s', (SELECT count(*) FROM inventory_holds WHERE source_id = v_job AND is_active), v_res->'shortfalls') INTO v_got;
  IF v_got IS DISTINCT FROM '0 holds, short []' THEN RAISE EXCEPTION 'SMOKE_FAIL: a canceled job still holds or needs stock: %', v_got; END IF;

  -- The database lets signed-in users run it, and nobody signed out.
  IF has_function_privilege('anon', 'public.reserve_job_inventory'::regproc, 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.reserve_job_inventory'::regproc, 'EXECUTE') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: reserve_job_inventory is open to signed-out callers, or closed to signed-in users';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END $smoke$;
