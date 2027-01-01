-- 20270507090000 (billing guards). No fixture but the two signed-in people it needs from the database.
-- A signed-in admin cannot write the job invoiced history line by hand, in either spelling, and can still write an ordinary
-- one; a sales rep's check of one (unknown) job with odd limits is answered without an error. Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid; v_rep uuid; v_kind text; v_open int := 0;
BEGIN
  IF to_regprocedure('public._refresh_watchdog_flags_impl_20270503(uuid,numeric,numeric,text)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270507090000_billing_guards is not applied';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: active admin required'; END IF;
  SELECT id INTO v_rep FROM public.profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_rep IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: active sales rep required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  SET LOCAL ROLE authenticated;
  FOREACH v_kind IN ARRAY ARRAY['job_invoiced', 'Job Invoiced'] LOOP
    BEGIN
      INSERT INTO public.activity_feed (event_type, description, performed_by) VALUES (v_kind, '[SMOKE] typed by hand', v_admin);
      v_open := v_open + 1;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  INSERT INTO public.activity_feed (event_type, description, performed_by) VALUES ('job_updated', '[SMOKE] ordinary line', v_admin);
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  PERFORM public.refresh_watchdog_flags(gen_random_uuid(), NULL, -1);
  RESET ROLE;
  IF v_open <> 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: the job invoiced line was written by hand'; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
