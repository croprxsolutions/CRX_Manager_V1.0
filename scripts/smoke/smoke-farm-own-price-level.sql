-- 20270506050000 (each farm on a field job pays its own price). An invented finished job on two fields: 60 acres paid by its customer at
-- price level 1 (30.00 a gallon) and 40 acres paid by another farm at level 3 (24.00). Create Invoice bills 6 gallons for 180.00 and 4 for
-- 96.00. Before the migration the other farm is billed 120.00. Uses invoice numbers. Terminal rollback.
-- smoke-allow-priced-product-insert: the price levels are what this checks; the row is made with triggers off and rolled back.
DO $smoke$
DECLARE
  v_admin uuid; v_home uuid := gen_random_uuid(); v_other uuid := gen_random_uuid(); v_product uuid := gen_random_uuid(); v_job uuid := gen_random_uuid();
  v_field_a uuid := gen_random_uuid(); v_field_b uuid := gen_random_uuid(); v_said text; v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name, account_number, assigned_tier) VALUES (v_home, '[SMOKE] Home ' || v_tag, '[SMOKE]-A' || v_tag, 1), (v_other, '[SMOKE] Other ' || v_tag, '[SMOKE]-B' || v_tag, 3);
  INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, current_cost, tier1_price, tier2_price, tier3_price, pricing_version, is_active)
    VALUES (v_product, '[SMOKE] Product ' || v_tag, 'liquid', 'Gal', 'Gal', 5, 30, 27, 24, 1, true);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES (v_field_a, v_home, '[SMOKE] A ' || v_tag, 60, true), (v_field_b, v_other, '[SMOKE] B ' || v_tag, 40, true);
  INSERT INTO public.jobs (id, job_number, customer_id, job_date, status, created_by, total_acres) VALUES (v_job, '[SMOKE] F ' || v_tag, v_home, CURRENT_DATE, 'completed', v_admin, 100);
  INSERT INTO public.job_fields (job_id, field_id, acres_to_treat) VALUES (v_job, v_field_a, 60), (v_job, v_field_b, 40);
  INSERT INTO public.job_field_shares (job_id, field_id, customer_id, split_pct, is_primary) VALUES (v_job, v_field_a, v_home, 100, true), (v_job, v_field_b, v_other, 100, true);
  INSERT INTO public.job_chemicals (job_id, product_id, quantity, unit, price_per_unit_cents, cost_per_unit_cents, customer_supplied) VALUES (v_job, v_product, 10, 'gal', 3000, 500, false);
  SET LOCAL session_replication_role = origin;

  SET LOCAL ROLE authenticated;
  PERFORM public.transfer_job_to_invoice(v_job, v_admin, 'smoke-farm-price-' || v_tag);
  RESET ROLE;
  SELECT string_agg(ii.quantity::numeric(10,1) || ' x ' || ii.unit_price_cents || ' = ' || i.total_amount_cents, ', ' ORDER BY i.total_amount_cents DESC) INTO v_said
    FROM public.invoices i JOIN public.invoice_items ii ON ii.invoice_id = i.id WHERE i.job_id = v_job;
  IF v_said IS DISTINCT FROM '6.0 x 3000 = 18000, 4.0 x 2400 = 9600' THEN RAISE EXCEPTION 'SMOKE_FAIL: billed %', COALESCE(v_said, 'nothing'); END IF;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
