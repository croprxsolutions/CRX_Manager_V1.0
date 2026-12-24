-- 20270503020000 (field job billing, before PR 2). Invented customers and field; a real active admin.
-- A job's payer split (job_field_shares) is written only by save_job: the save stores a new split and a changed one, a
-- signed-in admin's direct insert, update and delete are refused, no write policy is left, and reading still works.
-- Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid;
  v_grower uuid;
  v_landlord uuid;
  v_field uuid;
  v_job uuid;
  v_payload jsonb;
  v_fields jsonb;
  v_split text;
  v_open int := 0;
  v_seen int;
  v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  IF to_regprocedure('public._field_job_bill_basis(uuid)') IS NULL THEN
    RAISE EXCEPTION 'SMOKE_PREREQ: 20270503020000_field_billing_before_invoices is not applied';
  END IF;
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_FAIL: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  INSERT INTO public.customers (farm_name) VALUES ('[SMOKE] Split Grower ' || v_tag) RETURNING id INTO v_grower;
  INSERT INTO public.customers (farm_name) VALUES ('[SMOKE] Split Landlord ' || v_tag) RETURNING id INTO v_landlord;
  INSERT INTO public.fields (customer_id, field_name, total_acres) VALUES (v_grower, '[SMOKE] Split Field ' || v_tag, 10) RETURNING id INTO v_field;

  v_fields := jsonb_build_array(jsonb_build_object('field_id', v_field, 'acres_to_treat', 10, 'sort_order', 0));
  v_payload := jsonb_build_object('customer_id', v_grower, 'job_date', (CURRENT_DATE + 5)::text, 'total_acres', 10,
    'total_cost_cents', 0, 'total_price_cents', 0, 'chemicals_source_aware', true);

  -- A new job, then the same job with a changed split.
  v_job := (public.save_job(NULL, v_payload || jsonb_build_object('field_shares', jsonb_build_array(
      jsonb_build_object('field_id', v_field, 'customer_id', v_grower, 'split_pct', 70, 'is_primary', true),
      jsonb_build_object('field_id', v_field, 'customer_id', v_landlord, 'split_pct', 30, 'is_primary', false))),
    v_fields, '[]'::jsonb, v_admin, 'smk-split-new-' || v_tag)->>'job_id')::uuid;
  SELECT string_agg(s.split_pct::numeric(6,0)::text, '/' ORDER BY s.split_pct DESC) INTO v_split FROM public.job_field_shares s WHERE s.job_id = v_job;
  IF v_split IS DISTINCT FROM '70/30' THEN RAISE EXCEPTION 'SMOKE_FAIL: a new job stored the split %, not 70/30', v_split; END IF;
  PERFORM public.save_job(v_job, v_payload || jsonb_build_object('expected_version', public.job_edit_version(v_job), 'field_shares', jsonb_build_array(
      jsonb_build_object('field_id', v_field, 'customer_id', v_grower, 'split_pct', 60, 'is_primary', true),
      jsonb_build_object('field_id', v_field, 'customer_id', v_landlord, 'split_pct', 40, 'is_primary', false))),
    v_fields, '[]'::jsonb, v_admin, 'smk-split-change-' || v_tag);
  SELECT string_agg(s.split_pct::numeric(6,0)::text, '/' ORDER BY s.split_pct DESC) INTO v_split FROM public.job_field_shares s WHERE s.job_id = v_job;
  IF v_split IS DISTINCT FROM '60/40' THEN RAISE EXCEPTION 'SMOKE_FAIL: save_job stored the split %, not 60/40', v_split; END IF;

  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct) VALUES (v_job, v_field, v_grower, 100);
    v_open := v_open + 1;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.job_field_shares SET split_pct = 50 WHERE job_id = v_job;
    v_open := v_open + 1;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.job_field_shares WHERE job_id = v_job;
    v_open := v_open + 1;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SELECT count(*) INTO v_seen FROM public.job_field_shares WHERE job_id = v_job;
  RESET ROLE;
  IF v_open <> 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: % direct writes of a job''s payer split were accepted', v_open; END IF;
  IF v_seen <> 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: a signed-in admin reads % of the 2 split rows', v_seen; END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'job_field_shares' AND cmd <> 'SELECT') THEN
    RAISE EXCEPTION 'SMOKE_FAIL: job_field_shares still has a write policy';
  END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
