-- 20270505240000 (tank lists show added products). An invented tank mixed for two jobs: Alpha planned on the first, Beta on the second, Gamma
-- added at the tank, and Delta added and then taken out again (0). Each job's tank list and "Last mix" name its own product and Gamma.
-- Before the migration Gamma is missing. Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid; v_farm uuid := gen_random_uuid(); v_rig uuid := gen_random_uuid(); v_first uuid := gen_random_uuid(); v_second uuid := gen_random_uuid();
  v_load uuid := gen_random_uuid(); v_revision uuid := gen_random_uuid(); v_job uuid; v_list text; v_mix text; v_said text; v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name, account_number) VALUES (v_farm, '[SMOKE] Tank Farm ' || v_tag, '[SMOKE]-' || v_tag);
  INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, status) VALUES (v_rig, '[SMOKE] Rig ' || v_tag, 'ground', 'active');
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, stock_path) VALUES
    (v_first, '[SMOKE] T1 ' || v_tag, v_farm, CURRENT_DATE, 'in_progress', v_admin, 'batch'), (v_second, '[SMOKE] T2 ' || v_tag, v_farm, CURRENT_DATE, 'in_progress', v_admin, 'batch');
  INSERT INTO public.field_loads (id, vehicle_id, mixed_by_name, confirmed_by, finished_gallons, current_revision_id, confirmation_fingerprint)
    VALUES (v_load, v_rig, '[SMOKE]', v_admin, 100, v_revision, v_tag);
  INSERT INTO public.field_load_jobs (load_id, job_id) VALUES (v_load, v_first), (v_load, v_second);
  INSERT INTO public.field_load_revisions (id, load_id, revision_number, kind, performed_by) VALUES (v_revision, v_load, 1, 'confirm', v_admin);
  INSERT INTO public.field_load_inputs (load_id, revision_id, product_id, product_name, input_amount, input_unit, conversion_missing, originating_job_id) VALUES
    (v_load, v_revision, gen_random_uuid(), 'Alpha', 1, 'Gal', true, v_first), (v_load, v_revision, gen_random_uuid(), 'Beta', 1, 'Gal', true, v_second),
    (v_load, v_revision, gen_random_uuid(), 'Gamma', 1, 'Gal', true, NULL), (v_load, v_revision, gen_random_uuid(), 'Delta', 0, 'Gal', true, NULL);
  SET LOCAL session_replication_role = origin;

  SET LOCAL ROLE authenticated;
  FOREACH v_job IN ARRAY ARRAY[v_first, v_second] LOOP
    SELECT string_agg(i->>'product_name', '+') INTO v_list FROM jsonb_array_elements(public.get_job_field_loads(v_job)->0->'revisions'->0->'inputs') i;
    SELECT string_agg(i->>'product_name', '+') INTO v_mix FROM public.get_mixable_jobs() m, jsonb_array_elements(m.latest_mix) i WHERE m.job_id = v_job;
    v_said := concat_ws(', ', v_said, v_list, v_mix);
  END LOOP;
  RESET ROLE;
  IF v_said IS DISTINCT FROM 'Alpha+Gamma, Alpha+Gamma, Beta+Gamma, Beta+Gamma' THEN RAISE EXCEPTION 'SMOKE_FAIL: the lists say %', COALESCE(v_said, 'nothing'); END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
