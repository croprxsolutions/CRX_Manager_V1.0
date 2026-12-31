-- Reverse of 20270504110000_products_office_read.sql. LAST RESORT: it widens the products read rule again, so it needs
-- Mason's yes and its own reviewed corrective migration. Prefer correcting products_crew or the screen.
SET LOCAL lock_timeout = '1s';

CREATE TEMP TABLE products_office_read_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $reverse$
BEGIN
  IF to_regclass('pg_temp.products_office_read_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.products_office_read_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  LOCK TABLE public.products IN ACCESS EXCLUSIVE MODE;
  IF (SELECT qual FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'products' AND policyname = 'products_select')
     IS DISTINCT FROM '(( SELECT is_admin() AS is_admin) OR ( SELECT is_office() AS is_office) OR ( SELECT is_sales_rep() AS is_sales_rep))' THEN
    RAISE EXCEPTION 'REVERSE_FAIL: products_select is not the 20270504110000 rule';
  END IF;
END
$reverse$;

ALTER POLICY products_select ON public.products USING ((SELECT public.is_active_profile()));
