-- 20270505100000 (each farm's Split Billing invoice carries its own acres). An invented split without a job, 59 acres of two farms, saved
-- twice: 50.8 and 8.2 on the invoices, the fee shared to the cent. Before the migration both invoices say 59. Terminal rollback.
-- This chain consumes invoice numbers even on rollback: they come from a sequence.
DO $smoke$
DECLARE
  v_admin uuid; v_a uuid := gen_random_uuid(); v_b uuid := gen_random_uuid(); v_own uuid := gen_random_uuid(); v_shared uuid := gen_random_uuid();
  v_set uuid; v_said text; v_tag text := substr(gen_random_uuid()::text, 1, 8);
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at, id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: active admin required'; END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  SET LOCAL session_replication_role = replica;
  INSERT INTO public.app_settings (setting_key, setting_value) VALUES ('per_line_split_billing_enabled', 'true') ON CONFLICT (setting_key) DO UPDATE SET setting_value = 'true';
  INSERT INTO public.customers (id, farm_name, assigned_tier, account_number) VALUES (v_a, '[SMOKE] Acres A ' || v_tag, 1, '[SMOKE]-A' || v_tag), (v_b, '[SMOKE] Acres B ' || v_tag, 1, '[SMOKE]-B' || v_tag);
  INSERT INTO public.fields (id, customer_id, field_name, total_acres) VALUES (v_own, v_a, 'Own', 40), (v_shared, v_b, 'Shared', 40);
  INSERT INTO public.field_billing_defaults (field_id, customer_id, split_pct, is_primary) VALUES (v_own, v_a, 100, true), (v_shared, v_a, 60, true), (v_shared, v_b, 40, false);
  SET LOCAL session_replication_role = origin;

  FOR v_save IN 1..2 LOOP
    v_set := (public.save_field_app_split_invoice(v_set, NULL, jsonb_build_object('invoice_date', (now() AT TIME ZONE 'America/Chicago')::date),
      jsonb_build_array(jsonb_build_object('field_id', v_own, 'applied_acres', 38.5), jsonb_build_object('field_id', v_shared, 'applied_acres', 20.5)),
      jsonb_build_array(jsonb_build_object('line_kind', 'flat_fee', 'description', '[SMOKE] fee', 'source_flat_cents', 10001)), v_admin, NULL, 'smoke-sfa-' || v_save || v_tag)->>'billing_set_id')::uuid;
    SELECT string_agg(total_acres || ' ac ' || total_amount_cents, ', ' ORDER BY total_amount_cents DESC) INTO v_said
      FROM public.invoices WHERE field_app_billing_set_id = v_set AND deleted_at IS NULL AND status = 'draft';
    -- 10001 cents by 50.8 and 8.2 of 59 acres.
    IF v_said IS DISTINCT FROM '50.80 ac 8611, 8.20 ac 1390' THEN RAISE EXCEPTION 'SMOKE_FAIL: save % put % on the invoices', v_save, v_said; END IF;
  END LOOP;
  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END
$smoke$;
