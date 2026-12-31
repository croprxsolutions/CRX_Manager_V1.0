-- Reverse of 20270504160000_service_recipe_office_read.sql. LAST RESORT: it widens the four read rules again, so it needs
-- Mason's yes and its own reviewed corrective migration. Prefer correcting application_services_crew or the screen.
SET LOCAL lock_timeout = '1s';
-- The checks compare rule text, which names functions as this path sees them.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE service_recipe_office_read_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $reverse$
DECLARE v record;
BEGIN
  IF to_regclass('pg_temp.service_recipe_office_read_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.service_recipe_office_read_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  LOCK TABLE public.application_services, public.blend_recipe_items, public.returns, public.return_items IN ACCESS EXCLUSIVE MODE;
  FOR v IN SELECT * FROM (VALUES
      ('application_services', 'authenticated', '(( SELECT is_admin() AS is_admin) OR ( SELECT is_office() AS is_office) OR ( SELECT is_sales_rep() AS is_sales_rep))'),
      ('blend_recipe_items', 'authenticated', '(( SELECT is_admin() AS is_admin) OR ( SELECT is_office() AS is_office) OR ( SELECT is_sales_rep() AS is_sales_rep))'),
      ('returns', 'public', '(( SELECT is_admin() AS is_admin) OR ( SELECT is_sales_rep() AS is_sales_rep))'),
      ('return_items', 'public', '(( SELECT is_admin() AS is_admin) OR ( SELECT is_sales_rep() AS is_sales_rep))')
    ) x(tbl, grantee, rule) LOOP
    IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = v.tbl AND cmd IN ('SELECT', 'ALL')) <> 1
       OR (SELECT qual FROM pg_catalog.pg_policies
            WHERE schemaname = 'public' AND tablename = v.tbl AND policyname = v.tbl || '_select' AND cmd = 'SELECT'
              AND permissive = 'PERMISSIVE' AND roles = ARRAY[v.grantee]::name[]) IS DISTINCT FROM v.rule THEN
      RAISE EXCEPTION 'REVERSE_FAIL: the read rule on % is not the 20270504160000 rule', v.tbl;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                    WHERE oid = format('public.%I', v.tbl)::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
      RAISE EXCEPTION 'REVERSE_FAIL: % must have row level security on and not forced', v.tbl;
    END IF;
  END LOOP;
END
$reverse$;

ALTER POLICY application_services_select ON public.application_services USING ((SELECT public.is_active_profile()));
ALTER POLICY blend_recipe_items_select ON public.blend_recipe_items USING ((SELECT public.is_active_profile()));
ALTER POLICY returns_select ON public.returns
  USING (public.is_admin() OR public.is_sales_rep() OR requested_by = (SELECT auth.uid()));
ALTER POLICY return_items_select ON public.return_items
  USING (public.is_admin() OR public.is_sales_rep() OR EXISTS (
    SELECT 1 FROM public.returns r WHERE r.id = return_items.return_id AND r.requested_by = (SELECT auth.uid())));

DO $reverse_postflight$
DECLARE v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
      ('application_services', 'authenticated', '( SELECT is_active_profile() AS is_active_profile)'),
      ('blend_recipe_items', 'authenticated', '( SELECT is_active_profile() AS is_active_profile)'),
      ('returns', 'public', '(is_admin() OR is_sales_rep() OR (requested_by = ( SELECT auth.uid() AS uid)))'),
      ('return_items', 'public', '(is_admin() OR is_sales_rep() OR (EXISTS ( SELECT 1 FROM returns r WHERE ((r.id = return_items.return_id) AND (r.requested_by = ( SELECT auth.uid() AS uid))))))')
    ) x(tbl, grantee, rule) LOOP
    IF (SELECT regexp_replace(qual, '\s+', ' ', 'g') FROM pg_catalog.pg_policies
         WHERE schemaname = 'public' AND tablename = v.tbl AND policyname = v.tbl || '_select' AND cmd = 'SELECT'
           AND permissive = 'PERMISSIVE' AND roles = ARRAY[v.grantee]::name[]) IS DISTINCT FROM v.rule THEN
      RAISE EXCEPTION 'REVERSE_FAIL: the earlier read rule on % did not come back', v.tbl;
    END IF;
  END LOOP;
  RAISE NOTICE 'REVERSE_OK';
END
$reverse_postflight$;
