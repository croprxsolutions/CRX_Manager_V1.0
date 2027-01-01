-- 20270506180000 (Lot Trace marks fields filed at 0 acres). An invented ordinary job's record with one lot on three fields: "Shared" of two
-- farms, and "Skipped" filed at 0 acres. The trace names all three, the two with their farm and the third with "(0 ac)". Before the
-- migration it says "Shared, Shared, Skipped". Terminal rollback.
DO $smoke$
DECLARE
  v_admin uuid; v_a uuid := gen_random_uuid(); v_b uuid := gen_random_uuid(); v_fields uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  v_record uuid := gen_random_uuid(); v_product uuid := gen_random_uuid(); v_said text; v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name, account_number) VALUES (v_a, 'Farm A', '[SMOKE]-A' || v_tag), (v_b, 'Farm B', '[SMOKE]-B' || v_tag);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (v_fields[1], v_a, 'Shared', 40), (v_fields[2], v_b, 'Shared', 40), (v_fields[3], v_a, 'Skipped', 40);
  INSERT INTO public.products (id, product_name, product_form, inventory_unit) VALUES (v_product, '[SMOKE] Product ' || v_tag, 'liquid', 'Gal');
  INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, application_date, total_acres)
    VALUES (v_record, '[SMOKE]-LOT-' || v_tag, 'job', gen_random_uuid(), v_a, v_fields[1], CURRENT_DATE, 70);
  INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES (v_record, v_fields[1], 40, 0), (v_record, v_fields[2], 30, 1), (v_record, v_fields[3], 0, 2);
  INSERT INTO public.application_record_lots (application_record_id, product_id, lot_number) VALUES (v_record, v_product, '[SMOKE]-' || v_tag);
  SET LOCAL session_replication_role = origin;

  SET LOCAL ROLE authenticated;
  SELECT string_agg(field_names, ' | ') INTO v_said FROM public.get_lot_application_trace('[SMOKE]-' || v_tag);
  RESET ROLE;
  IF v_said IS DISTINCT FROM 'Shared (Farm A), Shared (Farm B), Skipped (0 ac)' THEN RAISE EXCEPTION 'SMOKE_FAIL: the fields read %', COALESCE(v_said, 'none'); END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
