-- SMOKE TEST (rolled back by design) for 20270506100000_logbooks_name_every_farm.
-- One invented aerial record on the fields of two farms, billed to both on one bill, read as a real active admin under RLS:
-- it is in both farms' and both fields' logbooks, the applicator's and the aerial one, once each, with both farms and both invoice
-- numbers. Every logbook but By Field puts each field's acres beside its name. Before the migration the second farm's is empty.
-- Run as ONE statement; it ALWAYS ends with SMOKE_PASS_ROLLBACK (pass) or another error (fail). Nothing is kept.
DO $smoke$
DECLARE
  v_admin uuid; v_farm uuid := gen_random_uuid(); v_other uuid := gen_random_uuid(); v_field uuid := gen_random_uuid(); v_second uuid := gen_random_uuid();
  v_plane uuid := gen_random_uuid(); v_record uuid := gen_random_uuid(); v_bill uuid := gen_random_uuid(); v_invoice uuid := gen_random_uuid();
  v_day date := DATE '2099-03-11'; v_tag text := substr(gen_random_uuid()::text, 1, 8); v_said text; v_names text; v_book record;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name, is_active) VALUES (v_farm, '[SMOKE] A ' || v_tag, true), (v_other, '[SMOKE] B ' || v_tag, true);
  INSERT INTO public.fields (id, customer_id, field_name, legal_description, county, state, total_acres, is_active) VALUES
    (v_field, v_farm, 'One', 'SW 1', 'Adams', 'IL', 100, true), (v_second, v_other, 'Two', 'NE 2', 'Clay', 'IL', 100, true);
  INSERT INTO public.vehicles (id, vehicle_name, vehicle_type, category, status) VALUES (v_plane, '[SMOKE] Plane ' || v_tag, 'air', 'spray', 'inactive');
  INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_group_id, status, created_by) VALUES
    (v_invoice, 'S1-' || v_tag, v_farm, v_bill, 'draft', v_admin), (gen_random_uuid(), 'S2-' || v_tag, v_other, v_bill, 'draft', v_admin);
  INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, applicator_id,
      vehicle_id, application_date, product_data, total_acres, season, created_by, invoice_id)
    VALUES (v_record, '[SMOKE] FARMS ' || v_tag, 'job', gen_random_uuid(), v_farm, v_field, v_admin,
      v_plane, v_day, '[]'::jsonb, 30.5, 2099, v_admin, v_invoice);
  INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES (v_record, v_second, 10.50, 2), (v_record, v_field, 20, 1);
  SET LOCAL session_replication_role = origin;

  v_names := 'One (20 ac), Two (10.5 ac) | One: SW 1; Two: NE 2 | 30.5';
  SET LOCAL ROLE authenticated;
  FOR v_book IN
    SELECT 'the first farm''s' AS book, v_names AS says, string_agg(concat_ws(' | ', l.customer_name, l.invoice_number, l.field_name, l.field_legal_description, trim_scale(l.total_acres)), ' & ') AS said
      FROM public.get_logbook_by_customer(v_farm, v_day, v_day) l WHERE l.record_id = v_record
    UNION ALL
    SELECT 'the second farm''s' AS book, v_names AS says, string_agg(concat_ws(' | ', l.customer_name, l.invoice_number, l.field_name, l.field_legal_description, trim_scale(l.total_acres)), ' & ') AS said
      FROM public.get_logbook_by_customer(v_other, v_day, v_day) l WHERE l.record_id = v_record
    UNION ALL
    SELECT 'the applicator''s' AS book, v_names AS says, string_agg(concat_ws(' | ', l.customer_name, l.invoice_number, l.field_name, l.field_legal_description, trim_scale(l.total_acres)), ' & ') AS said
      FROM public.get_logbook_by_applicator(v_admin, v_day, v_day) l WHERE l.record_id = v_record
    UNION ALL
    SELECT 'the aerial' AS book, v_names AS says, string_agg(concat_ws(' | ', l.customer_name, l.invoice_number, l.field_name, l.field_legal_description, trim_scale(l.total_acres)), ' & ') AS said
      FROM public.get_logbook_faa(v_day, v_day) l WHERE l.record_id = v_record
    UNION ALL
    SELECT 'the first field''s' AS book, 'One | SW 1 | 20' AS says, string_agg(concat_ws(' | ', l.customer_name, l.invoice_number, l.field_name, l.field_legal_description, trim_scale(l.total_acres)), ' & ') AS said
      FROM public.get_logbook_by_field(v_field, v_day, v_day) l WHERE l.record_id = v_record
    UNION ALL
    SELECT 'the second field''s' AS book, 'Two | NE 2 | 10.5' AS says, string_agg(concat_ws(' | ', l.customer_name, l.invoice_number, l.field_name, l.field_legal_description, trim_scale(l.total_acres)), ' & ') AS said
      FROM public.get_logbook_by_field(v_second, v_day, v_day) l WHERE l.record_id = v_record
  LOOP
    IF v_book.said IS DISTINCT FROM '[SMOKE] A ' || v_tag || ', [SMOKE] B ' || v_tag || ' | S1-' || v_tag || ', S2-' || v_tag || ' | ' || v_book.says THEN
      RAISE EXCEPTION 'SMOKE_FAIL: % logbook says %, expected both farms, both invoices and %', v_book.book, COALESCE(v_book.said, 'nothing'), v_book.says;
    END IF;
  END LOOP;
  SELECT field_county || ' | ' || COALESCE(field_state, 'no state') INTO v_said FROM public.get_logbook_faa(v_day, v_day) WHERE record_id = v_record;
  IF v_said IS DISTINCT FROM 'Adams IL, Clay IL | no state' THEN RAISE EXCEPTION 'SMOKE_FAIL: the aerial logbook''s county and state are %', v_said; END IF;
  RESET ROLE;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: every logbook names both farms, their acres and both invoices';
END
$smoke$;
