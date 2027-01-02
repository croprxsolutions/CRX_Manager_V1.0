-- Rolled-back proof for 20270502200000_print_manufacturer_setting_readable (T1.5): with print_manufacturer_on_orders
-- = 'false', every active staff role present (sales rep required; driver, applicator and office when one exists)
-- reads 'false'; an active entity-recipient login (when one exists) reads no row; none of them reads a non-listed key (auto_draft_invoice_on_job_completion); anon reads nothing; admin reads
-- both; a sales rep's UPDATE changes 0 rows. The terminal exception rolls back the setting rows it wrote.
-- Container proof (red before, green after, inactive profile, rep INSERT, reverse): prove-print-manufacturer-setting-readable-real-schema.mjs.

DO $smoke$
DECLARE
  v_admin uuid;
  v_rep uuid;
  v_uid uuid;
  v_role text;
  v_got text;
  v_n bigint;
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' AND is_active ORDER BY created_at LIMIT 1;
  SELECT id INTO v_rep FROM public.profiles WHERE role = 'sales_rep' AND is_active ORDER BY created_at LIMIT 1;
  IF v_admin IS NULL OR v_rep IS NULL THEN RAISE EXCEPTION 'SMOKE_SETUP: need an active admin and an active sales rep'; END IF;

  INSERT INTO public.app_settings (setting_key, setting_value)
  VALUES ('print_manufacturer_on_orders', 'false'), ('auto_draft_invoice_on_job_completion', 'true')
  ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value;

  FOR v_uid, v_role IN
    SELECT DISTINCT ON (role) id, role FROM public.profiles
     WHERE is_active AND role IN ('sales_rep', 'driver', 'applicator', 'office') ORDER BY role, created_at
  LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    v_got := coalesce((SELECT setting_value FROM public.app_settings WHERE setting_key = 'print_manufacturer_on_orders'), '<none>');
    IF v_got IS DISTINCT FROM 'false' THEN RESET ROLE; RAISE EXCEPTION 'SMOKE_FAIL: % read % for print_manufacturer_on_orders', v_role, v_got; END IF;
    IF EXISTS (SELECT 1 FROM public.app_settings WHERE setting_key = 'auto_draft_invoice_on_job_completion') THEN
      RESET ROLE; RAISE EXCEPTION 'SMOKE_FAIL: % read the non-listed key auto_draft_invoice_on_job_completion', v_role;
    END IF;
    RESET ROLE;
  END LOOP;

  -- Staff roles only: an active entity-recipient login reads no settings row at all (20270311020000).
  FOR v_uid IN SELECT id FROM public.profiles WHERE is_active AND role = 'entity_recipient' ORDER BY created_at LIMIT 1 LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO v_n FROM public.app_settings;
    RESET ROLE;
    IF v_n <> 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: an entity-recipient login read % setting row(s)', v_n; END IF;
  END LOOP;

  -- Writes stay admin only.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_rep, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  WITH u AS (UPDATE public.app_settings SET setting_value = 'true' WHERE setting_key = 'print_manufacturer_on_orders' RETURNING 1)
  SELECT count(*) INTO v_n FROM u;
  RESET ROLE;
  IF v_n <> 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: a sales rep changed % print_manufacturer_on_orders row(s)', v_n; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_n FROM public.app_settings WHERE setting_key IN ('print_manufacturer_on_orders', 'auto_draft_invoice_on_job_completion');
  RESET ROLE;
  IF v_n <> 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: admin read % of the 2 setting rows', v_n; END IF;

  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    SET LOCAL ROLE anon;
    SELECT count(*) INTO v_n FROM public.app_settings;
    RESET ROLE;
  EXCEPTION WHEN insufficient_privilege THEN
    v_n := 0;
  END;
  IF v_n <> 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: anon read % setting row(s)', v_n; END IF;

  RAISE EXCEPTION 'SMOKE_PASS_ROLLBACK';
END;
$smoke$;
