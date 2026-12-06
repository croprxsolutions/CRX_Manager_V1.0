-- Reverse of 20270417130000_crew_customer_columns.sql (run only as its own reviewed corrective migration, as one
-- transaction). Restores the two customers read rules it replaced and removes customers_crew. This re-opens every
-- customer column to applicators and dispatched crew, and breaks crew customer names on any app that reads customers_crew.
SET LOCAL lock_timeout = '1s';

CREATE TEMP TABLE crew_customer_columns_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $reverse_preflight$
BEGIN
  IF to_regclass('pg_temp.crew_customer_columns_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.crew_customer_columns_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  LOCK TABLE public.customers IN ACCESS EXCLUSIVE MODE;
  IF to_regclass('public.customers_crew') IS NULL
     OR (SELECT count(*) FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'customers' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR (SELECT qual FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'customers' AND policyname = 'customers_select')
        IS DISTINCT FROM '(is_admin() OR is_office() OR is_sales_rep())' THEN
    RAISE EXCEPTION 'REVERSE_FAIL: customers is not in the state 20270417130000 left it in';
  END IF;
END
$reverse_preflight$;

ALTER POLICY customers_select ON public.customers
  USING ((public.is_admin() OR public.is_office() OR public.is_sales_rep() OR (public.is_applicator() AND (EXISTS ( SELECT 1
   FROM public.jobs_crew j
  WHERE ((j.customer_id = customers.id) AND (j.applicator_id = ( SELECT auth.uid() AS uid)) AND (j.job_date >= (CURRENT_DATE - '7 days'::interval))))))));
CREATE POLICY customers_select_location_dispatchee ON public.customers AS PERMISSIVE FOR SELECT TO authenticated
  USING ((EXISTS ( SELECT 1
   FROM public.jobs_crew j
  WHERE ((j.customer_id = customers.id) AND public._is_dispatched_to_me(j.id)))));
DROP VIEW public.customers_crew;

DO $reverse_postflight$
BEGIN
  IF to_regclass('public.customers_crew') IS NOT NULL
     OR (SELECT count(*) FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'customers' AND cmd IN ('SELECT', 'ALL')) <> 2
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'customers' AND policyname = 'customers_select_location_dispatchee'
            AND roles = '{authenticated}'::name[]) THEN
    RAISE EXCEPTION 'REVERSE_FAIL: the restored customers read rules are not the two expected ones';
  END IF;
END
$reverse_postflight$;
