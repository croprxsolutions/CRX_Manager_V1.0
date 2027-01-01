-- 20270507180000 (Field Profitability names each bill's own fields). An invented invoiced job on two fields: A pays all of Own (40 ac), A and B pay
-- 60/40 of Shared (20 ac), billed as one posted invoice each. A's 52 acres are 40 + 12 and B's 8 are all on Shared. Before the
-- migration both bills are "(unassigned field)" with 0 acres. Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid; v_a uuid := gen_random_uuid(); v_b uuid := gen_random_uuid(); v_own uuid := gen_random_uuid(); v_shared uuid := gen_random_uuid();
  v_job uuid := gen_random_uuid(); v_group uuid := gen_random_uuid(); v_ia uuid := gen_random_uuid(); v_ib uuid := gen_random_uuid();
  v_said text; v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name, assigned_tier, account_number) VALUES (v_a, '[SMOKE] Profit A ' || v_tag, 1, '[SMOKE]-A' || v_tag), (v_b, '[SMOKE] Profit B ' || v_tag, 1, '[SMOKE]-B' || v_tag);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (v_own, v_a, 'Own', 40), (v_shared, v_b, 'Shared', 20);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres, stock_path, invoice_id)
    VALUES (v_job, '[SMOKE]-' || v_tag, v_a, (now() AT TIME ZONE 'America/Chicago')::date, 'invoiced', v_admin, 60, 'at_completion', v_ia);
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat, sort_order) VALUES (v_job, v_own, 40, 0), (v_job, v_shared, 20, 1);
  INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES (v_job, v_own, v_a, 100, true), (v_job, v_shared, v_a, 60, true), (v_job, v_shared, v_b, 40, false);
  INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_type, status, season, created_by, posted_at, posted_by, total_amount_cents, total_cost_cents, invoice_group_id, job_id)
    VALUES (v_ia, '[SMOKE]-A' || v_tag, v_a, 'field_application', 'posted', 2099, v_admin, now(), v_admin, 10001, 5000, v_group, v_job), (v_ib, '[SMOKE]-B' || v_tag, v_b, 'field_application', 'posted', 2099, v_admin, now(), v_admin, 1540, 770, v_group, v_job);
  INSERT INTO public.invoice_shares (invoice_id, customer_id, customer_name, split_percentage, acres, amount_cents) VALUES (v_ia, v_a, 'A', 100, 52, 10001), (v_ib, v_b, 'B', 100, 8, 1540);
  SET LOCAL session_replication_role = origin;

  SELECT string_agg(concat_ws(' ', field_name, total_acres_applied::float8, revenue_cents, cost_cents), ', ' ORDER BY customer_name, field_name) INTO v_said
    FROM public.get_field_profitability('2099') WHERE customer_id IN (v_a, v_b);
  -- 10001 cents by 40 and 12 of 52 acres; B's whole bill on its one field.
  IF v_said IS DISTINCT FROM 'Own 40 7693 3846, Shared 12 2308 1154, Shared 8 1540 770' THEN RAISE EXCEPTION 'SMOKE_FAIL: the report said %', v_said; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
