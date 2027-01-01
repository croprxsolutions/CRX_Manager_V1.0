-- 20270507230000 (a $0 saved while the customer supplied a chemical is not its cost once CRX supplies it). An invented job line saved
-- at $0 as customer supplied is costed from the catalog when a sales rep saves it as supplied by CRX; before the migration it keeps $0.
-- A line that kept a real cost still keeps it. Terminal rollback.
DO $smoke$
DECLARE
  v_rep uuid; v_farm uuid := gen_random_uuid(); v_field uuid := gen_random_uuid(); v_product uuid := gen_random_uuid(); v_job uuid;
  v_tag text := substr(gen_random_uuid()::text, 1, 8); v_kept bigint; v_line jsonb; v_cost bigint; v_total bigint;
BEGIN
  SELECT id INTO v_rep FROM public.profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_rep IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active sales rep required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_rep::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_rep, 'role', 'authenticated')::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.customers (id, farm_name, account_number, assigned_tier, is_active) VALUES (v_farm, '[SMOKE] Supplied Farm ' || v_tag, '[SMOKE]-' || v_tag, 1, true);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres, is_active) VALUES (v_field, v_farm, '[SMOKE] Supplied Field', 10, true);
  INSERT INTO public.products (id, product_name, product_form, inventory_unit, unit_size, rate_unit, pricing_version, is_active)
    VALUES (v_product, '[SMOKE] Supplied Product ' || v_tag, 'liquid', 'Gal', 'Gal', 'Gal', 1, true);
  UPDATE public.products SET current_cost = 9, tier1_price = 12, tier2_price = 12, tier3_price = 12 WHERE id = v_product;
  SET LOCAL session_replication_role = origin;

  FOREACH v_kept IN ARRAY ARRAY[0, 700]::bigint[] LOOP
    v_line := jsonb_build_object('product_id', v_product, 'quantity', 10, 'unit', 'Gal', 'rate_per_acre', 1, 'rate_unit', 'Gal',
      'price_per_unit_cents', 1200, 'customer_supplied', true, 'sort_order', 0, 'driver', 'rate');
    SET LOCAL ROLE authenticated;
    v_job := (public.save_job(NULL, jsonb_build_object('customer_id', v_farm, 'job_date', CURRENT_DATE),
      jsonb_build_array(jsonb_build_object('field_id', v_field, 'acres_to_treat', 10, 'sort_order', 0)), jsonb_build_array(v_line), v_rep)->>'job_id')::uuid;
    RESET ROLE;
    -- The line as an admin may have left it: no cost, or the cost it had before the customer supplied it.
    SET LOCAL session_replication_role = replica;
    UPDATE public.job_chemicals SET cost_per_unit_cents = v_kept, catalog_cost_stock_cents = NULL, catalog_cost_factor = NULL WHERE job_id = v_job;
    SET LOCAL session_replication_role = origin;
    v_line := v_line || jsonb_build_object('customer_supplied', false, 'id', (SELECT id FROM public.job_chemicals WHERE job_id = v_job));
    SET LOCAL ROLE authenticated;
    PERFORM public.save_job(v_job, jsonb_build_object('customer_id', v_farm, 'job_date', CURRENT_DATE),
      jsonb_build_array(jsonb_build_object('field_id', v_field, 'acres_to_treat', 10, 'sort_order', 0)), jsonb_build_array(v_line), v_rep);
    RESET ROLE;
    SELECT c.cost_per_unit_cents, j.total_cost_cents INTO v_cost, v_total FROM public.job_chemicals c JOIN public.jobs j ON j.id = c.job_id WHERE c.job_id = v_job;
    IF v_cost IS DISTINCT FROM (CASE v_kept WHEN 0 THEN 900 ELSE v_kept END) OR v_total IS DISTINCT FROM v_cost * 10 THEN
      RAISE EXCEPTION 'SMOKE_FAIL: a line kept at % cents was saved at % a gallon, % for the job', v_kept, v_cost, v_total;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
