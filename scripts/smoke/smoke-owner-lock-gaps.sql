-- ============================================================================
-- SMOKE TEST (rolled back by design): the payer picked on a completed job, and splits made whole (20270510110000).
-- Run AFTER applying it; before, pick_completed_job_payer does not exist. Ends in RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'.
-- Invented farms and fields; no product, so no stock and no bill.
--   1. A completed ordinary job with nobody saved for a field: farm A is picked, then farm B with a new key. The second pick is saved,
--      both are in the activity feed, and the job page is told that the field was picked.
--   2. A field of that job with a split saved by hand is refused.
--   3. A scheduled job with one farm at 99.996%: the start makes it 100%.
--   4. A signed-in admin cannot read the table.
-- ============================================================================
DO $smoke$
DECLARE
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_day date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_admin uuid; v_got text;
  v_a uuid := gen_random_uuid(); v_b uuid := gen_random_uuid();
  v_f1 uuid := gen_random_uuid(); v_f2 uuid := gen_random_uuid(); v_f3 uuid := gen_random_uuid();
  v_done uuid := gen_random_uuid(); v_short uuid := gen_random_uuid();
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: no admin'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  -- Written with triggers off: a completed job from before the owner lock, and a share that no save stores any more.
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name) VALUES (v_a, 'A [SMOKE] OG ' || v_tag), (v_b, 'B [SMOKE] OG ' || v_tag);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (v_f1, v_a, '[SMOKE] OG one', 40), (v_f2, v_a, '[SMOKE] OG two', 40), (v_f3, v_a, '[SMOKE] OG three', 40);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by) VALUES
    (v_done, '[SMOKE] OG ' || v_done, v_a, v_day, 'completed', 80, 'at_completion', v_admin), (v_short, '[SMOKE] OG ' || v_short, v_a, v_day, 'scheduled', 40, 'at_completion', v_admin);
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (v_done, v_f1, 40, 0), (v_done, v_f2, 40, 1), (v_short, v_f3, 40, 0);
  INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES (v_done, v_f2, v_a, 60, true), (v_done, v_f2, v_b, 40, false), (v_short, v_f3, v_a, 99.996, true);
  SET LOCAL session_replication_role = origin;

  SET LOCAL ROLE authenticated;
  PERFORM public.pick_completed_job_payer(v_done, v_f1, v_a, 'smoke-og-1-' || v_tag);
  PERFORM public.pick_completed_job_payer(v_done, v_f1, v_b, 'smoke-og-2-' || v_tag);
  v_got := (public.get_job_page_payers(v_done)->'picked')::text;
  RESET ROLE;
  IF v_got IS DISTINCT FROM format('["%s"]', v_f1) THEN RAISE EXCEPTION 'SMOKE_FAIL: the job page is told these fields were picked: %', v_got; END IF;
  SELECT string_agg(left(c.farm_name, 1) || trim_scale(s.split_pct), '+') INTO v_got FROM public.job_field_shares s JOIN public.customers c ON c.id = s.customer_id WHERE s.job_id = v_done AND s.field_id = v_f1;
  v_got := v_got || ' ' || (SELECT count(*) FROM public.activity_feed WHERE event_type = 'job_payer_picked' AND related_entity_id = v_done);
  IF v_got IS DISTINCT FROM 'B100 2' THEN RAISE EXCEPTION 'SMOKE_FAIL: the farm saved and the lines in the feed are %, expected B100 2', v_got; END IF;

  v_got := NULL;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM public.pick_completed_job_payer(v_done, v_f2, v_b, 'smoke-og-3-' || v_tag);
  EXCEPTION WHEN raise_exception THEN
    v_got := split_part(SQLERRM, ':', 1);
  END;
  RESET ROLE;
  IF v_got IS DISTINCT FROM 'JOB_PAYER_PICK_REFUSED' THEN RAISE EXCEPTION 'SMOKE_FAIL: a field with a split saved by hand answered %', v_got; END IF;

  PERFORM public.start_job(v_short, v_admin, 'smoke-og-4-' || v_tag);
  SELECT left(c.farm_name, 1) || trim_scale(s.split_pct) INTO v_got FROM public.job_field_shares s JOIN public.customers c ON c.id = s.customer_id WHERE s.job_id = v_short;
  IF v_got IS DISTINCT FROM 'A100' THEN RAISE EXCEPTION 'SMOKE_FAIL: the split after the start is %, expected A100', v_got; END IF;

  v_got := NULL;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM 1 FROM public.job_payer_picks;
  EXCEPTION WHEN insufficient_privilege THEN
    v_got := 'denied';
  END;
  RESET ROLE;
  IF v_got IS DISTINCT FROM 'denied' THEN RAISE EXCEPTION 'SMOKE_FAIL: a signed-in admin can read job_payer_picks'; END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
