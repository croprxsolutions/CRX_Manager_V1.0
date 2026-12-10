-- Migration: crew customer columns
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270417190000_crew_customer_columns.md
-- Contract: docs/plans/2026-12-06-crew-customer-columns-CONTRACT.md (closes known-issues.d/2026-11-30-crew-customer-columns-database.md).
--
-- WHAT: field crew (applicators and dispatched crew) stop receiving private customer columns.
--   1. New read-only view customers_crew: id, farm_name, account_number, phone, contact_name, shipping_address, is_active
--      (Mason, 2026-12-06). Its row filter is today's two customers read rules, verbatim, OR'd with
--      "the current role bypasses RLS" (same pattern as jobs_crew, 20270308040000).
--   2. customers_select keeps only its office branch (admin, office, sales rep); customers_select_location_dispatchee is dropped.
-- BEHAVIOR: crew read the same customer rows as before through customers_crew, with 7 columns instead of every column
--   (no pricing tier, default service, commission split, prepay balance, credit limit, terms, notes, finance charges, email,
--   billing address, city/state/zip or acreage).
--   Admin, office and sales rep read customers exactly as before.
-- NOT CHANGED: write policies, grants on customers, function bodies, data. (get_notes_for_entity('customer', ...) runs as the
--   caller, so crew now get no customer-linked notes; only office customer pages call it.)
-- ROLLOUT: the app in the same PR reads customers_crew on every crew screen. From the live apply until the new app reaches
--   a crew device (release merge, deploy, and the service worker swapping bundles), the old app shows crew blank farm
--   names and an empty farm filter; nothing is saved wrong. Apply it right before the release merge.
-- ROLLBACK: a reviewed corrective migration running scripts/smoke/crew-customer-columns-reverse.sql (restores both rules,
--   drops the view). Only while the pre-PR app is deployed, or crew screens lose customer names.

-- Fail fast: the policy change takes an ACCESS EXCLUSIVE lock on customers; give up after 1s rather than queue every
-- customer read behind this transaction (nothing has changed on timeout; re-run).
SET LOCAL lock_timeout = '1s';

CREATE TEMP TABLE crew_customer_columns_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.crew_customer_columns_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.crew_customer_columns_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF to_regclass('public.customers_crew') IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: customers_crew already exists (already applied?)';
  END IF;
  IF to_regclass('public.jobs_crew') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: jobs_crew must exist (20270308040000)';
  END IF;

  -- Hold customers until commit so the rules checked here cannot change before ours commit.
  LOCK TABLE public.customers IN ACCESS EXCLUSIVE MODE;

  -- Exactly the two read rules this file was written against (texts copied into the view below).
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'customers' AND cmd IN ('SELECT', 'ALL')) <> 2 THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: customers has a read rule this file does not know';
  END IF;
  IF (SELECT qual FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'customers' AND policyname = 'customers_select' AND cmd = 'SELECT'
         AND permissive = 'PERMISSIVE' AND roles = '{public}'::name[])
     IS DISTINCT FROM
     '(is_admin() OR is_office() OR is_sales_rep() OR (is_applicator() AND (EXISTS ( SELECT 1
   FROM jobs_crew j
  WHERE ((j.customer_id = customers.id) AND (j.applicator_id = ( SELECT auth.uid() AS uid)) AND (j.job_date >= (CURRENT_DATE - ''7 days''::interval)))))))' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: customers_select is not the 20270405130000 rule';
  END IF;
  IF (SELECT qual FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'customers' AND policyname = 'customers_select_location_dispatchee'
         AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
     IS DISTINCT FROM
     '(EXISTS ( SELECT 1
   FROM jobs_crew j
  WHERE ((j.customer_id = customers.id) AND _is_dispatched_to_me(j.id))))' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: customers_select_location_dispatchee is not the 20270308040000 rule';
  END IF;

  -- The view reads customers as its owner; that only filters correctly while customers keeps RLS on, unforced.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                  WHERE oid = 'public.customers'::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: customers must have row level security on and not forced';
  END IF;
END
$preflight$;

-- 1. The crew read path: today's rows, only the columns field work needs.
CREATE VIEW public.customers_crew WITH (security_barrier = true) AS
SELECT customers.id, customers.farm_name, customers.account_number, customers.phone, customers.contact_name, customers.shipping_address, customers.is_active
  FROM public.customers customers
 WHERE (SELECT r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname = current_user)  -- owner inside definer functions, service_role
    OR (public.is_admin() OR public.is_office() OR public.is_sales_rep() OR (public.is_applicator() AND (EXISTS ( SELECT 1
          FROM public.jobs_crew j
         WHERE ((j.customer_id = customers.id) AND (j.applicator_id = ( SELECT auth.uid() AS uid)) AND (j.job_date >= (CURRENT_DATE - '7 days'::interval)))))))
    OR (EXISTS ( SELECT 1
          FROM public.jobs_crew j
         WHERE ((j.customer_id = customers.id) AND public._is_dispatched_to_me(j.id))));
ALTER VIEW public.customers_crew OWNER TO postgres;
REVOKE ALL ON public.customers_crew FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.customers_crew TO authenticated, service_role;
COMMENT ON VIEW public.customers_crew IS 'Crew read path (2026-12-06): customers id, farm_name, account_number, phone, contact_name, shipping_address, is_active; rows = the customers read rules before 20270417190000.';

-- 2. The base table is office-only for reads.
ALTER POLICY customers_select ON public.customers
  USING (public.is_admin() OR public.is_office() OR public.is_sales_rep());
DROP POLICY customers_select_location_dispatchee ON public.customers;

DO $postflight$
BEGIN
  IF (SELECT transaction_id FROM pg_temp.crew_customer_columns_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: not the transaction the preflight ran in';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'customers' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR (SELECT qual FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'customers' AND policyname = 'customers_select')
        IS DISTINCT FROM '(is_admin() OR is_office() OR is_sales_rep())' THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: expected one office-only read rule on customers';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
                  WHERE c.oid = 'public.customers_crew'::regclass AND r.rolname = 'postgres' AND r.rolbypassrls
                    AND c.reloptions @> ARRAY['security_barrier=true']
                    AND NOT COALESCE(c.reloptions @> ARRAY['security_invoker=true'], false)) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: customers_crew must be a postgres-owned security_barrier view';
  END IF;
  IF (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_catalog.pg_attribute
       WHERE attrelid = 'public.customers_crew'::regclass AND attnum > 0 AND NOT attisdropped)
     IS DISTINCT FROM 'id,farm_name,account_number,phone,contact_name,shipping_address,is_active' THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: customers_crew must expose exactly id, farm_name, account_number, phone, contact_name, shipping_address, is_active';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.customers_crew', 'SELECT')
     OR has_table_privilege('anon', 'public.customers_crew', 'SELECT')
     OR has_table_privilege('authenticated', 'public.customers_crew', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: customers_crew grants are wrong';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
