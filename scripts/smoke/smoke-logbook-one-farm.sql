-- SMOKE TEST (rolled back by design) for 20270507110000_logbook_one_farm.
-- One invented 30-acre record on the fields of two farms (20 and 10 acres), 300 gallons and 6 gallons of one product, billed to both,
-- read as a real active admin under RLS: each farm's By Customer logbook has it once, with that farm's own name, field, legal
-- description, acres, invoice and part of both amounts. By Applicator still names both farms. Before the migration the first farm's
-- logbook names both too.
-- Run as ONE statement; it ALWAYS ends with SMOKE_PASS_ROLLBACK (pass) or another error (fail). Nothing is kept.
DO $smoke$
DECLARE
  v_admin uuid; v_farms uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid()]; v_fields uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid()];
  v_record uuid := gen_random_uuid(); v_bill uuid := gen_random_uuid(); v_invoice uuid := gen_random_uuid();
  v_day date := DATE '2099-03-12'; v_tag text := substr(gen_random_uuid()::text, 1, 8); v_said text; v_want text[];
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: needs an active admin'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name, is_active) VALUES (v_farms[1], '[SMOKE] A ' || v_tag, true), (v_farms[2], '[SMOKE] B ' || v_tag, true);
  INSERT INTO public.fields (id, customer_id, field_name, legal_description, total_acres, is_active) VALUES
    (v_fields[1], v_farms[1], 'One', 'SW 1', 100, true), (v_fields[2], v_farms[2], 'Two', 'NE 2', 100, true);
  INSERT INTO public.invoices (id, invoice_number, customer_id, invoice_group_id, status, created_by) VALUES
    (v_invoice, 'S1-' || v_tag, v_farms[1], v_bill, 'draft', v_admin), (gen_random_uuid(), 'S2-' || v_tag, v_farms[2], v_bill, 'draft', v_admin);
  INSERT INTO public.application_records (id, record_number, source_type, source_id, customer_id, field_id, applicator_id,
      application_date, product_data, total_acres, total_volume, total_volume_unit, season, created_by, invoice_id)
    VALUES (v_record, '[SMOKE] ONE FARM ' || v_tag, 'job', gen_random_uuid(), v_farms[1], v_fields[1], v_admin,
      v_day, '[{"product_name":"[SMOKE] Product","quantity":6,"unit":"gal","rate_per_acre":0.2}]'::jsonb, 30, 300, 'gal', 2099, v_admin, v_invoice);
  INSERT INTO public.application_record_fields (application_record_id, field_id, acres, sort_order) VALUES (v_record, v_fields[1], 20, 1), (v_record, v_fields[2], 10, 2);
  SET LOCAL session_replication_role = origin;

  v_want := ARRAY['[SMOKE] A ' || v_tag || ' | S1-' || v_tag || ' | One | SW 1 | 20 ac | 200 gal | 4 at 0.2', '[SMOKE] B ' || v_tag || ' | S2-' || v_tag || ' | Two | NE 2 | 10 ac | 100 gal | 2 at 0.2'];
  SET LOCAL ROLE authenticated;
  FOR i IN 1..2 LOOP
    SELECT string_agg(concat_ws(' | ', l.customer_name, l.invoice_number, l.field_name, l.field_legal_description, trim_scale(l.total_acres) || ' ac',
             l.total_volume || ' ' || l.total_volume_unit, (l.product_data -> 0 ->> 'quantity') || ' at ' || (l.product_data -> 0 ->> 'rate_per_acre')), ' & ') INTO v_said
      FROM public.get_logbook_by_customer(v_farms[i], v_day, v_day) l WHERE l.record_id = v_record;
    IF v_said IS DISTINCT FROM v_want[i] THEN
      RAISE EXCEPTION 'SMOKE_FAIL: farm % reads %, expected only its own part: %', i, COALESCE(v_said, 'nothing'), v_want[i];
    END IF;
  END LOOP;
  SELECT string_agg(l.customer_name || ' | ' || trim_scale(l.total_acres), ' & ') INTO v_said
    FROM public.get_logbook_by_applicator(v_admin, v_day, v_day) l WHERE l.record_id = v_record;
  IF v_said IS DISTINCT FROM '[SMOKE] A ' || v_tag || ', [SMOKE] B ' || v_tag || ' | 30' THEN
    RAISE EXCEPTION 'SMOKE_FAIL: By Applicator reads %, expected both farms and the whole record', COALESCE(v_said, 'nothing');
  END IF;
  RESET ROLE;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK: each farm''s logbook holds only its own part of a shared record';
END
$smoke$;
