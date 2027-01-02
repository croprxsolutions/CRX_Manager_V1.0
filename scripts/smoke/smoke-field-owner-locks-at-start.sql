-- ============================================================================
-- SMOKE TEST (rolled back by design): a field's owner is locked for a job when the job starts (20270508180000).
-- Run AFTER applying it; before, job_field_owners does not exist. Ends in RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK'.
-- Invented farms and fields; no product, so no stock and no bill.
--   1. Ordinary job on a field of A with no split saved: sold to B before the start, B is saved at 100%; sold on to C, B stays, and
--      the notice before spraying tells B.
--   2. Ordinary job with one farm saved for a whole field, the earlier owner A or a farm C picked by hand: the start makes both the
--      owner B. The job page gets no locked owner before the start and B after it.
--   3. Tank-stock job on a field of A with no split saved: started by Job done, nothing is saved; sold to B, the
--      notice still tells A, and the job page is told A.
--   4. Cancelling a scheduled job writes nothing. A signed-in admin cannot read the table.
-- ============================================================================
DO $smoke$
DECLARE
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
  v_day date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_admin uuid; v_got text;
  v_a uuid := gen_random_uuid(); v_b uuid := gen_random_uuid(); v_c uuid := gen_random_uuid();
  v_f1 uuid := gen_random_uuid(); v_f2 uuid := gen_random_uuid(); v_f3 uuid := gen_random_uuid(); v_f4 uuid := gen_random_uuid(); v_f5 uuid := gen_random_uuid();
  v_plain uuid := gen_random_uuid(); v_saved uuid := gen_random_uuid(); v_tank uuid := gen_random_uuid(); v_off uuid := gen_random_uuid();
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: no admin'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  -- The jobs are written with triggers off, so each has the stock path it needs whatever the switch says.
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name) VALUES (v_a, 'A [SMOKE] OL ' || v_tag), (v_b, 'B [SMOKE] OL ' || v_tag), (v_c, 'C [SMOKE] OL ' || v_tag);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (v_f1, v_a, '[SMOKE] OL one', 40), (v_f2, v_a, '[SMOKE] OL two', 40),
    (v_f3, v_a, '[SMOKE] OL three', 40), (v_f4, v_a, '[SMOKE] OL four', 40), (v_f5, v_a, '[SMOKE] OL five', 40);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, total_acres, stock_path, created_by) VALUES
    (v_plain, '[SMOKE] OL ' || v_plain, v_c, v_day, 'scheduled', 40, 'at_completion', v_admin), (v_saved, '[SMOKE] OL ' || v_saved, v_c, v_day, 'scheduled', 80, 'at_completion', v_admin),
    (v_tank, '[SMOKE] OL ' || v_tank, v_c, v_day, 'scheduled', 40, 'batch', v_admin), (v_off, '[SMOKE] OL ' || v_off, v_c, v_day, 'scheduled', 40, 'at_completion', v_admin);
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES
    (v_plain, v_f1, 40, 0), (v_saved, v_f2, 40, 0), (v_saved, v_f3, 40, 1), (v_tank, v_f4, 40, 0), (v_off, v_f5, 40, 0);
  SET LOCAL session_replication_role = origin;
  INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES (v_saved, v_f2, v_a, 100, true), (v_saved, v_f3, v_c, 100, true);

  UPDATE public.fields SET customer_id = v_b WHERE id IN (v_f1, v_f2, v_f3);
  SET LOCAL ROLE authenticated;
  v_got := public.get_job_page_payers(v_saved)::text;
  RESET ROLE;
  IF v_got IS DISTINCT FROM '{"fields": [], "sprayed": [], "started": false}' THEN RAISE EXCEPTION 'SMOKE_FAIL: before the start the job page is told %', v_got; END IF;
  PERFORM public.start_job(v_plain, v_admin, 'smoke-ol-1-' || v_tag);
  PERFORM public.start_job(v_saved, v_admin, 'smoke-ol-2-' || v_tag);
  PERFORM public.set_field_job_done(v_tank, true, 'smoke-ol-3-' || v_tag);
  UPDATE public.jobs SET status = 'cancelled' WHERE id = v_off;
  UPDATE public.fields SET customer_id = v_c WHERE id = v_f1;
  UPDATE public.fields SET customer_id = v_b WHERE id = v_f4;

  SELECT string_agg(CASE s.field_id WHEN v_f1 THEN 'one ' WHEN v_f2 THEN 'two ' WHEN v_f3 THEN 'three ' WHEN v_f4 THEN 'four ' ELSE 'other ' END || left(c.farm_name, 1) || trim_scale(s.split_pct), ', ' ORDER BY s.field_id = v_f1 DESC, s.field_id = v_f2 DESC, s.field_id = v_f3 DESC, s.field_id)
    INTO v_got FROM public.job_field_shares s JOIN public.customers c ON c.id = s.customer_id WHERE s.job_id IN (v_plain, v_saved, v_tank, v_off);
  IF v_got IS DISTINCT FROM 'one B100, two B100, three B100' THEN RAISE EXCEPTION 'SMOKE_FAIL: the splits after the start are %', v_got; END IF;
  SELECT string_agg(left(c.farm_name, 1), '' ORDER BY o.field_id = v_f1 DESC, o.field_id = v_f2 DESC, o.field_id = v_f3 DESC, o.field_id)
    INTO v_got FROM public.job_field_owners o JOIN public.customers c ON c.id = o.owner_id WHERE o.job_id IN (v_plain, v_saved, v_tank, v_off);
  IF v_got IS DISTINCT FROM 'BBBA' THEN RAISE EXCEPTION 'SMOKE_FAIL: the locked owners are %, expected BBBA', v_got; END IF;

  SET LOCAL ROLE authenticated;
  v_got := left(public.preview_job_pre_notice(v_plain)->'farms'->0->>'farm_name', 1) || left(public.preview_job_pre_notice(v_tank)->'farms'->0->>'farm_name', 1)
    || left(public.get_job_page_payers(v_tank)->'fields'->0->'customer'->>'farm_name', 1);
  RESET ROLE;
  IF v_got IS DISTINCT FROM 'BAA' THEN RAISE EXCEPTION 'SMOKE_FAIL: the notice before spraying and the job page tell %, expected BAA', v_got; END IF;

  v_got := NULL;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM 1 FROM public.job_field_owners;
  EXCEPTION WHEN insufficient_privilege THEN
    v_got := 'denied';
  END;
  RESET ROLE;
  IF v_got IS DISTINCT FROM 'denied' THEN RAISE EXCEPTION 'SMOKE_FAIL: a signed-in admin can read job_field_owners'; END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
