-- Migration: every active staff role can read the order printing setting (T1.5)
-- STATUS: LOCAL CANDIDATE — NOT APPLIED
-- Record: docs/reference/migrations.d/20270502200000_print_manufacturer_setting_readable.md
--
-- WHAT: settings_select (20270311020000) lets non-admins read only the keys listed for their role, so a sales rep,
--   driver, applicator or office user printing an order summary or pick list got no 'print_manufacturer_on_orders'
--   row and the app fell back to ON, even when the admin had turned the column off. One more branch inside the
--   active-profile group makes this one key readable by the staff roles: sales rep, driver, applicator, office
--   (admin already reads every key).
-- BEHAVIOR: an active sales rep, driver, applicator or office user reads 'print_manufacturer_on_orders'; every
--   other key reads exactly as before; entity-recipient logins, inactive profiles and anon still read nothing;
--   admin unchanged.
-- NOT CHANGED: settings_insert / settings_update (admin only), grants, data, functions. The rest of the USING
--   expression is the 20270311020000 one, re-emitted unchanged.
-- ROLLBACK: scripts/smoke/20270502200000_print_manufacturer_setting_readable-reverse.sql restores the 20270311020000
--   expression (pinned to this file's qual), proven by scripts/smoke/prove-print-manufacturer-setting-readable-real-schema.mjs.
-- SAFETY: the transaction check, preflight, ALTER POLICY (via EXECUTE) and postflight run in ONE DO block, so a
--   refused preflight can never be followed by the ALTER, even under plain psql without ON_ERROR_STOP. The block
--   fixes search_path to 'public, pg_temp' before reading pg_policies.qual, so the pins do not depend on the
--   applying session's search_path (Sol r1). The setting (set_config is_local = true) lasts to the end of the
--   transaction, not just the block; nothing runs after the block, and every name in the policy is
--   schema-qualified.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE print_mfr_setting_read_tx ON COMMIT DROP AS
  SELECT pg_current_xact_id()::text AS transaction_id;

DO $migration$
BEGIN
  -- Statement by statement (autocommit) the marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.print_mfr_setting_read_tx') IS NULL THEN
    RAISE EXCEPTION 'PRINT_MFR_SETTING_READ_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  -- Keep this a second IF: joined with OR it fails on the missing table instead.
  IF (SELECT transaction_id FROM pg_temp.print_mfr_setting_read_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PRINT_MFR_SETTING_READ_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;

  -- pg_policies.qual is deparsed against search_path: fix it, so the md5 pins mean the same in every session.
  -- is_local = true: this path holds until the transaction ends (commit or rollback), not only inside this block.
  PERFORM pg_catalog.set_config('search_path', 'public, pg_temp', true);

  -- Held to commit, so no other session can change this table's policies between the checks and the ALTER.
  LOCK TABLE public.app_settings IN ACCESS EXCLUSIVE MODE;

  -- Exactly the policy 20270311020000 left (md5 of pg_policies.qual), RLS on, and no other policy that reaches SELECT.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'app_settings' AND policyname = 'settings_select'
      AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[]
      AND md5(qual) = 'c7fe0ddaebf3f67ed25e2dc4377d9091'
  ) OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid = 'public.app_settings'::regclass AND relrowsecurity)
  OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'app_settings' AND policyname <> 'settings_select'
      AND cmd IN ('SELECT', 'ALL')
  ) THEN RAISE EXCEPTION 'PRINT_MFR_SETTING_READ_PRECHECK_FAIL'; END IF;

  -- In this block (not a separate statement), so a refused preflight above can never be followed by it.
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
      OR (
        ((SELECT public.is_sales_rep()) OR (SELECT public.is_driver()) OR (SELECT public.is_applicator()) OR (SELECT public.is_office()))
        AND setting_key = 'print_manufacturer_on_orders'
      )
    )
  )
$policy$;

  -- Postflight: one SELECT policy, RLS on, the new key and every old key, and the pinned result.
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'app_settings' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid = 'public.app_settings'::regclass AND relrowsecurity)
     OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'app_settings' AND policyname = 'settings_select'
      AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[]
      AND qual LIKE ALL (ARRAY['%is_active_profile()%', '%is_admin()%', '%is_sales_rep()%', '%is_driver()%',
        '%is_applicator()%', '%is_office()%', '%print_manufacturer_on_orders%',
        '%company_name%', '%company_phone%', '%company_email%', '%company_address%',
        '%label_rate_guardrail_mode%', '%applicator_print_options%', '%applicator_sheet_custom%',
        '%default_tier%', '%default_quote_valid_days%', '%booking_timing_windows%', '%sales_tax_rate%',
        '%prepay_bucket_labels%', '%per_line_split_billing_enabled%', '%fuel_surcharge%', '%crop_programs%',
        '%pre_application_notice_template%', '%post_application_notice_template%'])
  ) THEN RAISE EXCEPTION 'PRINT_MFR_SETTING_READ_POSTCHECK_FAIL'; END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$migration$;
