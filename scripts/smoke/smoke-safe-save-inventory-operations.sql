-- ============================================================================
-- ROLLED-BACK smoke: get_request_status for adding stock, releasing a hold and deleting an item
-- ----------------------------------------------------------------------------
-- Migration 20270501230000_safe_save_inventory_operations. Before it is applied the run ends with SMOKE_PREREQ.
--   S1  a real add, release and delete each leave a 30-day receipt; the lookup says saved with that record's id only
--   S2  each request again returns its first answer; the deleted stock does not come back
--   S3  a second release of the same hold answers already_released and stores no receipt
--   S4  a key for a save that is not on the list is refused
--   S5  another operation's receipt keeps 24 hours
--   S6  no app role can execute the list
-- NOT POSSIBLE HERE: in_progress (needs two sessions) and time passing; both are proven by
-- prove-safe-save-inventory-operations-real-schema.mjs on a disposable database.
--
-- HOW TO RUN: execute this whole file as ONE statement, as the table owner. It uses its own product, and ALWAYS ends
-- with RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so everything is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_product uuid := gen_random_uuid();
  v_hold uuid := gen_random_uuid();
  v_item uuid;
  v_add_key text;
  v_release_key text;
  v_retire_key text;
  v_other_key text;
  v_add jsonb;
  v_release jsonb;
  v_retire jsonb;
  v_reply jsonb;
  v_fails text := '';
BEGIN
  IF to_regprocedure('public._safe_save_id_field(text)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270501230000_safe_save_inventory_operations is not applied';
  END IF;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_add_key := 'manual_inventory_add:' || v_admin || ':' || gen_random_uuid();
  v_release_key := 'release_inventory_hold:' || v_admin || ':' || gen_random_uuid();
  v_retire_key := 'retire_inventory_item:' || v_admin || ':' || gen_random_uuid();
  INSERT INTO products (id, product_name, product_form, inventory_unit)
    VALUES (v_product, '[SMOKE] safe save ' || substr(md5(random()::text), 1, 8), 'liquid', 'Gal');

  -- S1
  v_add := manual_inventory_add(v_product, 'Main Warehouse', 5, 'Gal', v_admin, NULL, NULL, v_add_key, 0, 0);
  SELECT id INTO v_item FROM inventory WHERE product_id = v_product;
  -- A source_id keeps this row outside create_inventory_hold's insert guard.
  INSERT INTO inventory_holds (id, product_id, quantity, hold_type, source_id, created_by)
    VALUES (v_hold, v_product, 1, 'manual', gen_random_uuid(), v_admin);
  v_release := release_inventory_hold(v_hold, v_admin, v_release_key);
  v_retire := retire_inventory_item(v_item, v_admin, v_retire_key);
  IF get_request_status(v_add_key) IS DISTINCT FROM jsonb_build_object('state', 'saved', 'operation', 'manual_inventory_add', 'record_id', v_item) THEN
    v_fails := v_fails || format(' S1 add: %s;', get_request_status(v_add_key));
  END IF;
  IF get_request_status(v_release_key) IS DISTINCT FROM jsonb_build_object('state', 'saved', 'operation', 'release_inventory_hold', 'record_id', v_hold) THEN
    v_fails := v_fails || format(' S1 release: %s;', get_request_status(v_release_key));
  END IF;
  IF get_request_status(v_retire_key) IS DISTINCT FROM jsonb_build_object('state', 'saved', 'operation', 'retire_inventory_item', 'record_id', v_item) THEN
    v_fails := v_fails || format(' S1 delete: %s;', get_request_status(v_retire_key));
  END IF;
  IF (SELECT count(*) FROM idempotency_keys WHERE idempotency_key IN (v_add_key, v_release_key, v_retire_key)
        AND expires_at = now() + interval '30 days') <> 3 THEN
    v_fails := v_fails || ' S1: a receipt does not last 30 days;';
  END IF;

  -- S2
  IF manual_inventory_add(v_product, 'Main Warehouse', 5, 'Gal', v_admin, NULL, NULL, v_add_key, 0, 0) IS DISTINCT FROM v_add
     OR release_inventory_hold(v_hold, v_admin, v_release_key) IS DISTINCT FROM v_release
     OR retire_inventory_item(v_item, v_admin, v_retire_key) IS DISTINCT FROM v_retire THEN
    v_fails := v_fails || ' S2: a repeat did not return its first answer;';
  END IF;
  IF EXISTS (SELECT 1 FROM inventory WHERE product_id = v_product) THEN v_fails := v_fails || ' S2: deleted stock came back;'; END IF;

  -- S3
  v_other_key := 'release_inventory_hold:' || v_admin || ':' || gen_random_uuid();
  v_reply := release_inventory_hold(v_hold, v_admin, v_other_key);
  IF v_reply IS DISTINCT FROM '{"status":"already_released"}'::jsonb OR get_request_status(v_other_key) IS DISTINCT FROM '{"state":"not_found"}'::jsonb THEN
    v_fails := v_fails || format(' S3: %s;', v_reply);
  END IF;

  -- S4
  BEGIN
    PERFORM get_request_status('receive_po_items:' || v_admin || ':' || gen_random_uuid());
    v_fails := v_fails || ' S4: a save that is not on the list was answered;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'REQUEST_KEY_NOT_OWNED%' THEN v_fails := v_fails || ' S4: ' || SQLERRM || ';'; END IF;
  END;

  -- S5
  v_other_key := 'smoke_operation:' || v_admin || ':' || gen_random_uuid();
  INSERT INTO idempotency_keys (idempotency_key, operation, result) VALUES (v_other_key, 'smoke_operation', '{}');
  IF NOT EXISTS (SELECT 1 FROM idempotency_keys WHERE idempotency_key = v_other_key AND expires_at = now() + interval '24 hours') THEN
    v_fails := v_fails || ' S5: another operation no longer keeps 24 hours;';
  END IF;

  -- S6
  IF has_function_privilege('anon', 'public._safe_save_id_field(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._safe_save_id_field(text)', 'EXECUTE') THEN
    v_fails := v_fails || ' S6: an app role can execute the list;';
  END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK safe_save_inventory_operations: S1-S2 real add, release and delete found and not repeated, S3 already released stores nothing, S4 unlisted save refused, S5 other operations keep 24 hours, S6 no app role runs the list';
END;
$smoke$;
