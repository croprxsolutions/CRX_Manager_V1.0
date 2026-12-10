-- ============================================================================
-- ROLLED-BACK smoke: Sales to check ignores a saved dash (#3033, 20270417110000)
-- ----------------------------------------------------------------------------
-- REQUIRES 20270417110000_sales_to_check_ignores_dash. Reads only.
--   R1  get_epa_sales_to_check answers an active admin with a list
--   R2  no row is "not_reviewed" with only a saved dash (no captured number, no brand)
--   R3  with no signed-in user it is refused
-- Posted-line cases run in scripts/smoke/prove-job-invoice-kept-no-epa-real-schema.mjs.
-- HOW TO RUN: execute this whole file as ONE statement. It ALWAYS ends with
-- RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK ...', so nothing persists. Any other error is a failure.
-- ============================================================================

DO $smoke$
DECLARE
  v_admin uuid;
  v_out jsonb;
  v_stuck int;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active = true ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;

  BEGIN
    PERFORM public.get_epa_sales_to_check();
    RAISE EXCEPTION 'SMOKE_FAIL: answered with no signed-in user';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'SMOKE_FAIL:%' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  v_out := public.get_epa_sales_to_check();
  IF jsonb_typeof(v_out) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'SMOKE_FAIL: not a list'; END IF;
  SELECT count(*) INTO v_stuck FROM jsonb_array_elements(v_out) e
   WHERE e->>'reason' = 'not_reviewed' AND e->>'saved_number' = chr(8212)
     AND e->>'epa_registration' IS NULL AND e->>'brand_key' IS NULL;
  IF v_stuck <> 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: % dash line(s) still listed as not reviewed', v_stuck; END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK sales to check: % row(s), no stuck dash line', jsonb_array_length(v_out);
END;
$smoke$;
