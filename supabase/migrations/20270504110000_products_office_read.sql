-- Migration: products office read
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270504110000_products_office_read.md
-- Contract: docs/plans/2026-12-30-crew-product-columns-CONTRACT.md, step 2.
--
-- WHAT: products_select is limited to admin, Office and sales reps. Every other active user reads products_crew.
-- NOT CHANGED: write rules, grants, functions, data. All three role checks already require an active profile.
-- ORDER: apply only after an app release that reads products_crew (20270504100000's PR) is live and crews have
--   reloaded. An older app would show crews blank product names, and its restricted-use check would find no products.
-- RECOVERY: correct the view or a screen; the reverse script puts the wider rule back and needs Mason's yes.

SET LOCAL lock_timeout = '1s';

CREATE TEMP TABLE products_office_read_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.products_office_read_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.products_office_read_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF to_regclass('public.products_crew') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: products_crew must exist (20270504100000)';
  END IF;
  LOCK TABLE public.products IN ACCESS EXCLUSIVE MODE;
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'products' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR (SELECT qual FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'products' AND policyname = 'products_select' AND cmd = 'SELECT'
            AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
        IS DISTINCT FROM '( SELECT is_active_profile() AS is_active_profile)' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: products_select is not the rule this file was written against (already applied?)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                  WHERE oid = 'public.products'::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: products must have row level security on and not forced';
  END IF;
END
$preflight$;

-- (SELECT ...) runs each check once per statement, as the earlier rule did.
ALTER POLICY products_select ON public.products
  USING ((SELECT public.is_admin()) OR (SELECT public.is_office()) OR (SELECT public.is_sales_rep()));

DO $postflight$
BEGIN
  IF (SELECT transaction_id FROM pg_temp.products_office_read_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: not the transaction the preflight ran in';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'products' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR (SELECT qual FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'products' AND policyname = 'products_select' AND cmd = 'SELECT'
            AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
        IS DISTINCT FROM '(( SELECT is_admin() AS is_admin) OR ( SELECT is_office() AS is_office) OR ( SELECT is_sales_rep() AS is_sales_rep))' THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: expected one office-only read rule on products';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
