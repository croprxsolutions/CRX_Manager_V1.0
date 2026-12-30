-- Reverse of 20270502200000_print_manufacturer_setting_readable: restores the 20270311020000 settings_select
-- expression, so non-admins again read no 'print_manufacturer_on_orders' row (the app then prints with the column).
-- Apply as ONE transaction (psql -1 -v ON_ERROR_STOP=1). Proven by prove-print-manufacturer-setting-readable-real-schema.mjs.
-- The check, the ALTER (via EXECUTE) and the postflight are one DO block, so a refused check can never be followed by
-- the ALTER; search_path is fixed before reading pg_policies.qual, so the pins hold in any session.
SET LOCAL lock_timeout = '5s';

DO $reverse$
BEGIN
  PERFORM pg_catalog.set_config('search_path', 'public, pg_temp', true);
  LOCK TABLE public.app_settings IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'app_settings' AND policyname = 'settings_select'
      AND md5(qual) = 'e07813a26b4e044f05ab0c307f85d019'
  ) THEN
    RAISE EXCEPTION 'PRINT_MFR_SETTING_READ_REVERSE_PREFLIGHT: the installed policy is not the 20270502200000 one; nothing to reverse';
  END IF;

  EXECUTE $policy$
ALTER POLICY settings_select ON public.app_settings
  USING (
    (SELECT public.is_active_profile())
    AND (
      (SELECT public.is_admin())
      OR (
        ((SELECT public.is_sales_rep()) OR (SELECT public.is_driver()) OR (SELECT public.is_applicator()))
        AND setting_key IN ('company_name', 'company_phone', 'company_email', 'company_address')
      )
      OR (
        ((SELECT public.is_sales_rep()) OR (SELECT public.is_applicator()))
        AND setting_key IN ('label_rate_guardrail_mode', 'applicator_print_options', 'applicator_sheet_custom')
      )
      OR (
        (SELECT public.is_sales_rep())
        AND setting_key IN (
          'default_tier', 'default_quote_valid_days', 'booking_timing_windows',
          'sales_tax_rate', 'prepay_bucket_labels', 'per_line_split_billing_enabled',
          'fuel_surcharge', 'crop_programs', 'pre_application_notice_template',
          'post_application_notice_template'
        )
      )
    )
  )
$policy$;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'app_settings' AND policyname = 'settings_select'
      AND md5(qual) = 'c7fe0ddaebf3f67ed25e2dc4377d9091'
  ) THEN RAISE EXCEPTION 'PRINT_MFR_SETTING_READ_REVERSE_POSTCHECK_FAIL'; END IF;
  RAISE NOTICE 'REVERSE_OK';
END
$reverse$;
