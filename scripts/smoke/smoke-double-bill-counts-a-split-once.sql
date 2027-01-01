-- 20270507130000 (Possible Double-Bill counts one split once). An invented job with two farms' invoices of one split is not flagged;
-- with an invoice of its own beside them, all three are. Before the migration the first case fails. Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid; v_farms uuid[]; v_job uuid := gen_random_uuid(); v_group uuid := gen_random_uuid(); v_flags int;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  SET LOCAL session_replication_role = replica;
  WITH made AS (INSERT INTO public.customers (id, farm_name, account_number)
    SELECT gen_random_uuid(), '[SMOKE] Split Farm ' || n || ' ' || v_tag, '[SMOKE]-' || n || v_tag FROM generate_series(1, 2) n RETURNING id)
  SELECT array_agg(id) INTO v_farms FROM made;
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by) VALUES (v_job, '[SMOKE] DBL ' || v_tag, v_farms[1], CURRENT_DATE, 'invoiced', v_admin);
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, job_id, invoice_group_id, created_by)
    SELECT '[SMOKE] DBL ' || n || ' ' || v_tag, v_farms[n], 'field_application', 'draft', CURRENT_DATE, v_job, v_group, v_admin FROM generate_series(1, 2) n;
  SET LOCAL session_replication_role = origin;

  SET LOCAL ROLE authenticated;
  PERFORM public.refresh_watchdog_flags(p_job_id => v_job);
  RESET ROLE;
  SELECT count(*) INTO v_flags FROM public.watchdog_flags WHERE job_id = v_job AND flag_type = 'double_bill';
  IF v_flags <> 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: one split of two farms is flagged as billed twice (% flags)', v_flags; END IF;

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.invoices (invoice_number, customer_id, invoice_type, status, invoice_date, job_id, created_by)
    VALUES ('[SMOKE] DBL 3 ' || v_tag, v_farms[1], 'field_application', 'draft', CURRENT_DATE, v_job, v_admin);
  SET LOCAL session_replication_role = origin;
  SET LOCAL ROLE authenticated;
  PERFORM public.refresh_watchdog_flags(p_job_id => v_job);
  RESET ROLE;
  SELECT count(*) INTO v_flags FROM public.watchdog_flags WHERE job_id = v_job AND flag_type = 'double_bill';
  IF v_flags <> 3 THEN RAISE EXCEPTION 'SMOKE_FAIL: a split and an invoice beside it gave % flags, expected 3', v_flags; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
