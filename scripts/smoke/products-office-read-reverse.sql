-- Reverse of 20270505020000_products_office_read.sql. LAST RESORT: it widens the three read rules again, so it needs
-- Mason's yes and its own reviewed corrective migration. Prefer correcting products_crew or the screen.
SET LOCAL lock_timeout = '1s';
-- The check compares rule text, which names functions as this path sees them.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE products_office_read_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $reverse$
DECLARE t text;
BEGIN
  IF to_regclass('pg_temp.products_office_read_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.products_office_read_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  LOCK TABLE public.products, public.product_rate_events, public.product_parent_events IN ACCESS EXCLUSIVE MODE;
  FOREACH t IN ARRAY ARRAY['products', 'product_rate_events', 'product_parent_events'] LOOP
    IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = t AND cmd IN ('SELECT', 'ALL')) <> 1
       OR (SELECT qual FROM pg_catalog.pg_policies
            WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_select' AND cmd = 'SELECT'
              AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
          IS DISTINCT FROM '(( SELECT is_admin() AS is_admin) OR ( SELECT is_office() AS is_office) OR ( SELECT is_sales_rep() AS is_sales_rep))' THEN
      RAISE EXCEPTION 'REVERSE_FAIL: the read rule on % is not the 20270505020000 rule', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                    WHERE oid = format('public.%I', t)::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
      RAISE EXCEPTION 'REVERSE_FAIL: % must have row level security on and not forced', t;
    END IF;
  END LOOP;
END
$reverse$;

ALTER POLICY products_select ON public.products USING ((SELECT public.is_active_profile()));
ALTER POLICY product_rate_events_select ON public.product_rate_events USING ((SELECT public.is_active_profile()));
ALTER POLICY product_parent_events_select ON public.product_parent_events USING ((SELECT public.is_active_profile()));

DO $reverse_check$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename IN ('products', 'product_rate_events', 'product_parent_events')
         AND policyname = tablename || '_select' AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[]
         AND qual = '( SELECT is_active_profile() AS is_active_profile)') <> 3 THEN
    RAISE EXCEPTION 'REVERSE_FAIL: the three earlier read rules are not back';
  END IF;
  RAISE NOTICE 'REVERSE_OK';
END
$reverse_check$;
