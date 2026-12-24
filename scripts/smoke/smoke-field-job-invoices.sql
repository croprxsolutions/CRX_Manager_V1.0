-- 20270503030000 (field job invoices). An invented customer, field and job; a real active admin.
-- A job that is not closed is never invoiced, whatever the start date; nothing is written; a set that does not exist cannot be
-- sent back; the start date and the billing records cannot be written or read directly, nor can
-- the feed line about a send-back. Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid;
  v_grower uuid;
  v_field uuid;
  v_job uuid;
  v_view jsonb;
  v_before bigint;
  v_open int := 0;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  IF to_regclass('public.field_job_billings') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270503030000_field_job_invoices is not applied';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  INSERT INTO public.customers (farm_name) VALUES ('[SMOKE] Billing Grower ' || v_tag) RETURNING id INTO v_grower;
  INSERT INTO public.fields (customer_id, field_name, total_acres) VALUES (v_grower, '[SMOKE] Billing Field ' || v_tag, 10) RETURNING id INTO v_field;
  v_job := (public.save_job(NULL, jsonb_build_object('customer_id', v_grower, 'job_date', (CURRENT_DATE + 5)::text, 'total_acres', 10,
      'total_cost_cents', 0, 'total_price_cents', 0, 'chemicals_source_aware', true),
    jsonb_build_array(jsonb_build_object('field_id', v_field, 'acres_to_treat', 10, 'sort_order', 0)), '[]'::jsonb, v_admin, 'smk-bill-job-' || v_tag)->>'job_id')::uuid;
  SELECT (SELECT count(*) FROM public.invoices) + (SELECT count(*) FROM public.field_job_billings) INTO v_before;

  SET LOCAL ROLE authenticated;
  v_view := public.get_field_job_invoices(v_job);
  IF v_view->'set' IS DISTINCT FROM 'null'::jsonb OR v_view->>'job_id' IS DISTINCT FROM v_job::text THEN RAISE EXCEPTION 'SMOKE_FAIL: a new job already shows invoices'; END IF;
  BEGIN
    PERFORM public.invoice_field_job(v_job, 'not-a-state', NULL, 'smk-bill-make-' || v_tag);
    v_open := v_open + 1;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM !~ '^FIELD_BILLING_(NOT_STARTED|NOT_READY)' THEN RAISE EXCEPTION 'SMOKE_FAIL: an open job was refused with %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM public.return_field_job_invoices(v_job, gen_random_uuid(), 'x', 'smoke', 'smk-bill-back-' || v_tag);
    v_open := v_open + 1;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM !~ '^FIELD_BILLING_SET_CHANGED' THEN RAISE EXCEPTION 'SMOKE_FAIL: an unknown set was refused with %', SQLERRM; END IF;
  END;
  BEGIN
    UPDATE public.app_settings SET setting_value = '2020-01-01' WHERE setting_key = 'field_billing_start_date';
    v_open := v_open + 1;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM !~ '^FIELD_BILLING_START_DATE_GUARDED' THEN RAISE EXCEPTION 'SMOKE_FAIL: a direct date write was refused with %', SQLERRM; END IF;
  END;
  BEGIN
    PERFORM 1 FROM public.field_job_billings;
    v_open := v_open + 1;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.activity_feed(event_type, description, performed_by) VALUES ('job_invoices_sent_back', 'smoke', v_admin);
    v_open := v_open + 1;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  IF v_open <> 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: % of 5 refused steps were allowed', v_open; END IF;
  IF (SELECT count(*) FROM public.invoices) + (SELECT count(*) FROM public.field_job_billings) <> v_before THEN RAISE EXCEPTION 'SMOKE_FAIL: a refused step wrote something'; END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
