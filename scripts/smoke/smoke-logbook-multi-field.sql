-- SMOKE TEST (rolled back by design) for 20270503140000_logbook_multi_field_records (#3807).
-- One [SMOKE] application on three fields (40, 25.5 and 10 acres), read as a real active admin under RLS:
--   a. By Field and the Field Dashboard show it once under each field, with that field's own acres;
--   b. By Customer and By Applicator show it once, with 75.5 acres and all three field names;
--   c. the FAA logbook shows it once, naming every field and county.
-- Fails before the migration: the second field shows nothing. The full cases (completed jobs, unsprayed fields, older
-- records, every role, undo) are in prove-logbook-multi-field-real-schema.mjs.
-- The acres 20270506100000 puts beside each name are left out here; smoke-logbooks-name-every-farm.sql checks those.
-- Run as ONE statement; it ALWAYS ends with SMOKE_PASS_ROLLBACK (pass) or another error (fail). Nothing is kept.
DO $smoke$
DECLARE
  v_admin uuid;
  v_customer uuid := gen_random_uuid();
  v_record uuid := gen_random_uuid();
  v_plane uuid := gen_random_uuid();
  v_fields uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  v_acres numeric[] := ARRAY[40, 25.5, 10];
  v_day date := DATE '2099-03-10';
  v_n integer;
  v_got text;
  v_dash jsonb;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  INSERT INTO public.customers (id, farm_name, is_active) VALUES (v_customer, '[SMOKE] Logbook farm', true);
  INSERT INTO public.fields (id, customer_id, field_name, county, state, total_acres, is_active)
    SELECT v_fields[i], v_customer, '[SMOKE] F' || i, 'Smoke' || i, 'IN', 100, true FROM generate_series(1, 3) i;
  INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, category, status) VALUES (v_plane, '[SMOKE] Plane', 'air', 'spray', 'inactive');
  INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, applicator_id,
      vehicle_id, application_date, product_data, total_acres, season, created_by)
    VALUES (v_record, '[SMOKE] LOGBOOK', 'job', gen_random_uuid(), v_customer, v_fields[1], v_admin,
      v_plane, v_day, '[{"product_name":"[SMOKE] Product","quantity":1,"unit":"Gal"}]'::jsonb, 75.5, 2099, v_admin);
  INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order)
    SELECT v_record, v_fields[i], v_acres[i], i FROM generate_series(1, 3) i;

  SET LOCAL ROLE authenticated;
  FOR v_n IN 1..3 LOOP
    SELECT string_agg(l.record_id::text || ' ' || l.field_name || ' ' || l.total_acres::float8, '; ') INTO v_got
      FROM public.get_logbook_by_field(v_fields[v_n], v_day, v_day) l;
    IF v_got IS DISTINCT FROM v_record::text || ' [SMOKE] F' || v_n || ' ' || v_acres[v_n]::float8 THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (a) By Field, field %: %', v_n, COALESCE(v_got, 'nothing');
    END IF;
    v_dash := public.get_field_dashboard(v_fields[v_n], 2099);
    IF jsonb_array_length(v_dash->'application_records') IS DISTINCT FROM 1
       OR (v_dash->'application_records'->0->>'total_acres')::numeric IS DISTINCT FROM v_acres[v_n]
       OR (v_dash->'season_summary'->>'total_applications')::integer IS DISTINCT FROM 1
       OR (v_dash->'season_summary'->>'total_acres_treated')::numeric IS DISTINCT FROM v_acres[v_n] THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (a) Field Dashboard, field %: %', v_n, v_dash->'season_summary';
    END IF;
  END LOOP;
  FOR v_got IN
    SELECT string_agg(regexp_replace(l.field_name, ' \([0-9.]+ ac\)', '', 'g') || ' ' || l.total_acres::float8, '; ') FROM public.get_logbook_by_customer(v_customer, v_day, v_day) l
    UNION ALL
    SELECT string_agg(regexp_replace(l.field_name, ' \([0-9.]+ ac\)', '', 'g') || ' ' || l.total_acres::float8, '; ') FROM public.get_logbook_by_applicator(v_admin, v_day, v_day) l
  LOOP
    IF v_got IS DISTINCT FROM '[SMOKE] F1, [SMOKE] F2, [SMOKE] F3 75.5' THEN
      RAISE EXCEPTION 'SMOKE_FAIL: (b) one row naming every field was expected: %', COALESCE(v_got, 'nothing');
    END IF;
  END LOOP;
  SELECT string_agg(regexp_replace(l.field_name, ' \([0-9.]+ ac\)', '', 'g') || ' ' || l.total_acres::float8 || ' ' || l.field_county, '; ') INTO v_got
    FROM public.get_logbook_faa(v_day, v_day) l WHERE l.record_id = v_record;
  IF v_got IS DISTINCT FROM '[SMOKE] F1, [SMOKE] F2, [SMOKE] F3 75.5 Smoke1 IN, Smoke2 IN, Smoke3 IN' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: (c) one FAA row with every field and county was expected: %', COALESCE(v_got, 'nothing');
  END IF;
  RESET ROLE;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: each field shows its own acres and the other logbooks name every field';
END
$smoke$;
