-- ============================================================================
-- ROLLED-BACK smoke: get_request_status, and the 30-day receipts of the two safe-save trial saves
-- ----------------------------------------------------------------------------
-- Migration 20270501190000_safe_save_request_status. Before it is applied the run ends with SMOKE_PREREQ.
--   S1  a real save_blend_recipe leaves a 30-day receipt; the lookup says saved with that recipe's id only
--   S2  the same request again returns the first answer and makes no second recipe
--   S3  an unknown key -> not_found; a receipt with no recorded person -> unclear, never saved
--   S4  another person's key, another operation's key, an empty key and a signed-out caller are refused
--   S5  another operation's receipt keeps 24 hours
--   S6  role anon cannot execute the function
-- NOT POSSIBLE HERE: in_progress (needs two sessions), a real delivery, and time passing; all three are proven by
-- prove-safe-save-request-status-real-schema.mjs on a disposable database.
--
-- HOW TO RUN: execute this whole file as ONE statement, as the table owner. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so everything is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_product uuid;
  v_key text;
  v_other_key text;
  v_first jsonb;
  v_again jsonb;
  v_status jsonb;
  v_name text := '[SMOKE] safe save ' || substr(md5(random()::text), 1, 8);
  v_bad text;
  v_items jsonb;
  v_fails text := '';
BEGIN
  IF to_regprocedure('public.get_request_status(text)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270501190000_safe_save_request_status is not applied';
  END IF;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  -- Not one whose family uses its approved rate: guard_blend_line_rate_source may refuse a recipe line for it.
  SELECT p.id INTO v_product FROM products p WHERE p.is_active = true AND NOT EXISTS (
    SELECT 1 FROM product_parent_members m JOIN product_parents pp ON pp.id = m.parent_id
     WHERE m.product_id = p.id AND pp.rate_source = 'approved') ORDER BY p.created_at LIMIT 1;
  IF v_admin IS NULL OR v_product IS NULL THEN
    RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin and an active product';
  END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_key := 'save_blend_recipe:' || v_admin || ':' || gen_random_uuid();
  v_items := jsonb_build_array(jsonb_build_object('product_id', v_product, 'product_name', '[SMOKE]', 'quantity', 1, 'unit', 'Gal',
    'rate_per_acre', 1, 'price_per_unit_cents', 100));

  -- S1
  v_first := save_blend_recipe(NULL, v_name, 'generic', v_items, p_idempotency_key => v_key);
  v_status := get_request_status(v_key);
  IF v_status IS DISTINCT FROM jsonb_build_object('state', 'saved', 'operation', 'save_blend_recipe', 'record_id', v_first ->> 'recipe_id') THEN
    v_fails := v_fails || format(' S1: %s;', v_status);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM idempotency_keys WHERE idempotency_key = v_key AND expires_at = now() + interval '30 days') THEN
    v_fails := v_fails || ' S1: the receipt does not last 30 days;';
  END IF;

  -- S2
  v_again := save_blend_recipe(NULL, v_name, 'generic', v_items, p_idempotency_key => v_key);
  IF v_again IS DISTINCT FROM v_first OR (SELECT count(*) FROM blend_recipes WHERE name = v_name) <> 1 THEN
    v_fails := v_fails || format(' S2: the repeat answered %s;', v_again);
  END IF;

  -- S3
  v_status := get_request_status('save_blend_recipe:' || v_admin || ':' || gen_random_uuid());
  IF v_status IS DISTINCT FROM '{"state":"not_found"}'::jsonb THEN v_fails := v_fails || format(' S3 unknown: %s;', v_status); END IF;
  v_other_key := 'save_blend_recipe:' || v_admin || ':' || gen_random_uuid();
  INSERT INTO idempotency_keys (idempotency_key, operation, result) VALUES (v_other_key, 'save_blend_recipe', v_first);
  v_status := get_request_status(v_other_key);
  IF v_status IS DISTINCT FROM '{"state":"unclear"}'::jsonb THEN v_fails := v_fails || format(' S3 unbound: %s;', v_status); END IF;

  -- S4
  FOREACH v_bad IN ARRAY ARRAY['save_blend_recipe:' || gen_random_uuid() || ':' || gen_random_uuid(),
                               'allocate_payment:' || v_admin || ':' || gen_random_uuid(), ''] LOOP
    BEGIN
      PERFORM get_request_status(v_bad);
      v_fails := v_fails || format(' S4: %L was answered;', v_bad);
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM NOT LIKE 'REQUEST_KEY_NOT_OWNED%' THEN v_fails := v_fails || format(' S4: %L -> %s;', v_bad, SQLERRM); END IF;
    END;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    PERFORM get_request_status(v_key);
    v_fails := v_fails || ' S4: a signed-out caller was answered;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'AUTH_REQUIRED%' THEN v_fails := v_fails || ' S4 signed out: ' || SQLERRM || ';'; END IF;
  END;

  -- S5
  v_other_key := 'smoke_operation:' || v_admin || ':' || gen_random_uuid();
  INSERT INTO idempotency_keys (idempotency_key, operation, result) VALUES (v_other_key, 'smoke_operation', '{}');
  IF NOT EXISTS (SELECT 1 FROM idempotency_keys WHERE idempotency_key = v_other_key AND expires_at = now() + interval '24 hours') THEN
    v_fails := v_fails || ' S5: another operation no longer keeps 24 hours;';
  END IF;

  -- S6
  IF has_function_privilege('anon', 'public.get_request_status(text)', 'EXECUTE') THEN
    v_fails := v_fails || ' S6: anon can execute the lookup;';
  END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK get_request_status: S1-S2 real recipe saved, found and not repeated, S3 unknown and unproven receipts never saved, S4 refusals, S5 other operations keep 24 hours, S6 anon has no right';
END;
$smoke$;
