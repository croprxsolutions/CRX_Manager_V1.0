-- ============================================================================
-- ROLLED-BACK smoke: quote price lookup (T1.4 option 2)
-- ----------------------------------------------------------------------------
-- Migration 20270502230000_quote_price_lookup. Before it is applied the run ends with SMOKE_PREREQ.
--   S1  an admin is answered: an unknown customer has no quote price (NULL, with or without a quote line)
--   S2  a signed-out caller is refused (AUTH_REQUIRED)
--   S3  anon and service_role cannot execute the lookup; no API role can execute the helpers
-- NOT POSSIBLE HERE: real quotes (proven by prove-quote-price-lookup-real-schema.mjs on a disposable database).
--
-- HOW TO RUN: execute this whole file as ONE statement, as the owner. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so everything is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_fails text := '';
BEGIN
  IF to_regprocedure('public.get_quote_price_for_line(uuid,uuid,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270502230000_quote_price_lookup is not applied';
  END IF;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;

  -- S1
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  IF get_quote_price_for_line(gen_random_uuid(), gen_random_uuid(), 'gal') IS NOT NULL
     OR get_quote_price_for_line(gen_random_uuid(), gen_random_uuid(), 'gal', gen_random_uuid()) IS NOT NULL THEN
    v_fails := v_fails || ' S1: an unknown customer has a quote price;';
  END IF;

  -- S2
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    PERFORM get_quote_price_for_line(gen_random_uuid(), gen_random_uuid(), 'gal');
    v_fails := v_fails || ' S2: a signed-out lookup was answered;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'AUTH_REQUIRED%' THEN v_fails := v_fails || ' S2: ' || SQLERRM || ';'; END IF;
  END;

  -- S3
  IF has_function_privilege('anon', 'public.get_quote_price_for_line(uuid,uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_quote_price_for_line(uuid,uuid,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_quote_price_for_line(uuid,uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._quote_price_for_line_20270502(uuid,uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public._quote_price_for_line_20270502(uuid,uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._quote_price_for_line_20270502(uuid,uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._quote_units_same_20270502(text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._quote_unit_text_20270502(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._quote_units_same_20270502(text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._quote_unit_text_20270502(text)', 'EXECUTE') THEN
    v_fails := v_fails || ' S3: a role has a right it should not, or authenticated cannot call the lookup;';
  END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK quote price lookup: S1 an admin is answered, S2 signed-out refused, S3 authenticated only, helpers private';
END;
$smoke$;
