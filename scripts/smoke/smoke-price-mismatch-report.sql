-- ============================================================================
-- ROLLED-BACK smoke: Price Mismatches report (T1.4)
-- ----------------------------------------------------------------------------
-- Migration 20270502310000_price_mismatch_report. Before it is applied the run ends with SMOKE_PREREQ.
--   S1  no API role can read or write the kept quote prices, row security is on; the trigger is there and enabled
--   S2  an admin gets the report for today; an empty reason list fills 0 lines
--   S3  a signed-out caller is refused by both RPCs
--   S4  anon and service_role can execute neither RPC; no API role can execute the trigger function or the two lookup helpers
-- NOT POSSIBLE HERE: real sales (prove-price-mismatch-report-real-schema.mjs on a disposable database).
--
-- HOW TO RUN: execute this whole file as ONE statement, as the table owner. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so everything is rolled back. Any other error text is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_fails text := '';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '_keep_quote_price_20270502') THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270502310000_price_mismatch_report is not applied';
  END IF;
  SELECT id INTO v_admin FROM profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;

  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
              WHERE has_table_privilege(r, 'public.order_item_quote_prices', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                 OR has_any_column_privilege(r, 'public.order_item_quote_prices', 'SELECT, INSERT, UPDATE, REFERENCES'))
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.order_item_quote_prices'::regclass) THEN
    v_fails := v_fails || ' S1: the kept quote prices are open to an API role, or row security is off;';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.order_items'::regclass
                   AND tgname = 'zzzzz_keep_quote_price_20270502' AND tgenabled = 'O') THEN
    v_fails := v_fails || ' S1: the trigger is missing or off;';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM count(*) FROM get_price_mismatch_report(CURRENT_DATE, CURRENT_DATE);
  IF set_price_mismatch_reasons('[]'::jsonb, NULL, 'smoke-price-mismatch-' || gen_random_uuid()) <> 0 THEN v_fails := v_fails || ' S2: an empty list filled a line;'; END IF;

  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    PERFORM count(*) FROM get_price_mismatch_report(CURRENT_DATE, CURRENT_DATE);
    v_fails := v_fails || ' S3: a signed-out caller got the report;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'AUTH_REQUIRED%' THEN v_fails := v_fails || ' S3 report: ' || SQLERRM || ';'; END IF;
  END;
  BEGIN
    PERFORM set_price_mismatch_reasons('[]'::jsonb);
    v_fails := v_fails || ' S3: a signed-out caller gave a reason;';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE 'AUTH_REQUIRED%' THEN v_fails := v_fails || ' S3 reasons: ' || SQLERRM || ';'; END IF;
  END;

  IF EXISTS (SELECT 1 FROM pg_proc p, unnest(ARRAY['anon', 'authenticated', 'service_role']) r
              WHERE p.pronamespace = 'public'::regnamespace
                AND (p.proname IN ('_keep_quote_price_20270502', '_quote_version_proof_20270502', '_quote_possible_prices_20270502', '_quote_price_for_line_20270502')
                     OR (p.proname IN ('get_price_mismatch_report', 'set_price_mismatch_reasons') AND r <> 'authenticated'))
                AND has_function_privilege(r, p.oid, 'EXECUTE')) THEN
    v_fails := v_fails || ' S4: an API role has a right it should not;';
  END IF;

  IF v_fails <> '' THEN RAISE EXCEPTION 'SMOKE_FAIL:%', v_fails; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: price mismatch report';
END
$smoke$;
