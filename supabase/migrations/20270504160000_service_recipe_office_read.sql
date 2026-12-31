-- Migration: service, recipe line and return reads by office roles
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270504160000_service_recipe_office_read.md
-- Contract: docs/plans/2026-12-31-crew-service-names-CONTRACT.md, step 2.
--
-- WHAT: application_services and blend_recipe_items are read by admin, Office and sales reps; returns and return_items by
--   admin and sales reps. Field crews read service names from application_services_crew.
-- NOT CHANGED: write rules, grants, functions, data. All three role checks already require an active profile.
-- ORDER: apply only after an app release that reads application_services_crew (20270504150000's PR) is live and crews have
--   reloaded. An older app would show crews "Service unavailable" on a job.
-- RECOVERY: correct the view or a screen; the reverse script puts the wider rules back and needs Mason's yes.

SET LOCAL lock_timeout = '1s';
-- The checks compare rule text, which names functions as this path sees them.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE service_recipe_office_read_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE v record;
BEGIN
  IF to_regclass('pg_temp.service_recipe_office_read_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.service_recipe_office_read_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  -- First, so neither the rules nor the view (its undo takes the same lock) can change after the checks below.
  LOCK TABLE public.application_services, public.blend_recipe_items, public.returns, public.return_items IN ACCESS EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                  WHERE oid = to_regclass('public.application_services_crew') AND relkind = 'v' AND relowner = 'postgres'::regrole
                    AND reloptions = ARRAY['security_barrier=true'] AND has_table_privilege('authenticated', oid, 'SELECT')
                    AND has_table_privilege('service_role', oid, 'SELECT') AND NOT has_any_column_privilege('anon', oid, 'SELECT')
                    AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS g(role_name)
                                     WHERE has_table_privilege(g.role_name, pg_class.oid, 'DELETE,TRUNCATE,TRIGGER')
                                        OR has_any_column_privilege(g.role_name, pg_class.oid, 'INSERT,UPDATE,REFERENCES'))) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: application_services_crew must exist as 20270504150000 made it';
  END IF;
  -- Still its 4 columns (no rate) and every service to any active profile.
  IF (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_catalog.pg_attribute
       WHERE attrelid = 'public.application_services_crew'::regclass AND attnum > 0 AND NOT attisdropped)
     IS DISTINCT FROM 'id,name,is_active,sort_order'
     OR regexp_replace(pg_get_viewdef('public.application_services_crew'::regclass), '\s+', '', 'g')
     IS DISTINCT FROM 'SELECTid,name,is_active,sort_orderFROMapplication_servicessWHERE((SELECTr.rolbypassrlsFROMpg_rolesrWHERE(r.rolname=CURRENT_USER))OR(SELECTis_active_profile()ASis_active_profile));' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: application_services_crew no longer has the columns or rows 20270504150000 gave it';
  END IF;
  FOR v IN SELECT * FROM (VALUES
      ('application_services', 'authenticated', '( SELECT is_active_profile() AS is_active_profile)'),
      ('blend_recipe_items', 'authenticated', '( SELECT is_active_profile() AS is_active_profile)'),
      ('returns', 'public', '(is_admin() OR is_sales_rep() OR (requested_by = ( SELECT auth.uid() AS uid)))'),
      ('return_items', 'public', '(is_admin() OR is_sales_rep() OR (EXISTS ( SELECT 1 FROM returns r WHERE ((r.id = return_items.return_id) AND (r.requested_by = ( SELECT auth.uid() AS uid))))))')
    ) x(tbl, grantee, rule) LOOP
    IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = v.tbl AND cmd IN ('SELECT', 'ALL')) <> 1
       OR (SELECT regexp_replace(qual, '\s+', ' ', 'g') FROM pg_catalog.pg_policies
            WHERE schemaname = 'public' AND tablename = v.tbl AND policyname = v.tbl || '_select' AND cmd = 'SELECT'
              AND permissive = 'PERMISSIVE' AND roles = ARRAY[v.grantee]::name[]) IS DISTINCT FROM v.rule THEN
      RAISE EXCEPTION 'PREFLIGHT_FAIL: the read rule on % is not the one this file was written against (already applied?)', v.tbl;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                    WHERE oid = format('public.%I', v.tbl)::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
      RAISE EXCEPTION 'PREFLIGHT_FAIL: % must have row level security on and not forced', v.tbl;
    END IF;
  END LOOP;
END
$preflight$;

-- (SELECT ...) runs each check once per statement.
ALTER POLICY application_services_select ON public.application_services
  USING ((SELECT public.is_admin()) OR (SELECT public.is_office()) OR (SELECT public.is_sales_rep()));
ALTER POLICY blend_recipe_items_select ON public.blend_recipe_items
  USING ((SELECT public.is_admin()) OR (SELECT public.is_office()) OR (SELECT public.is_sales_rep()));
-- Only an admin or a sales rep can request a return (create_return), so the separate requester clause is not needed.
ALTER POLICY returns_select ON public.returns
  USING ((SELECT public.is_admin()) OR (SELECT public.is_sales_rep()));
ALTER POLICY return_items_select ON public.return_items
  USING ((SELECT public.is_admin()) OR (SELECT public.is_sales_rep()));

DO $postflight$
DECLARE v record;
BEGIN
  IF (SELECT transaction_id FROM pg_temp.service_recipe_office_read_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: not the transaction the preflight ran in';
  END IF;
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
      RAISE EXCEPTION 'POSTFLIGHT_FAIL: expected one office-only read rule on %', v.tbl;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                    WHERE oid = format('public.%I', v.tbl)::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
      RAISE EXCEPTION 'POSTFLIGHT_FAIL: % must have row level security on and not forced', v.tbl;
    END IF;
  END LOOP;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
