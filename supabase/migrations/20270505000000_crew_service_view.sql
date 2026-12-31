-- Migration: crew service view
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270505000000_crew_service_view.md
-- Contract: docs/plans/2026-12-31-crew-service-names-CONTRACT.md (same pattern as 20270417190000_crew_customer_columns).
--
-- WHAT: adds only; no existing read, rule, grant or row changes.
--   New read-only view application_services_crew: a service's id, name, active flag and list order. Rows: every service,
--   to any active profile (the application_services read rule today) or a role that bypasses RLS.
-- NEXT STEP: the service_recipe_office_read migration (numbered after this one), applied only after the app that reads this view is live.
-- ROLLBACK: scripts/smoke/crew-service-view-reverse.sql, only while no live app reads the view.

SET LOCAL lock_timeout = '1s';
-- The checks compare rule text, which names functions as this path sees them.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE crew_service_view_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.crew_service_view_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.crew_service_view_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF to_regclass('public.application_services_crew') IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: application_services_crew already exists (already applied?)';
  END IF;
  -- Hold the table's rules still between this check and the view.
  LOCK TABLE public.application_services IN SHARE ROW EXCLUSIVE MODE;
  -- The view repeats the read rule on application_services, so that rule must be the one it was written from, and the only one.
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'application_services' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR (SELECT qual FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'application_services' AND policyname = 'application_services_select'
            AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
        IS DISTINCT FROM '( SELECT is_active_profile() AS is_active_profile)' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: application_services_select is not the rule application_services_crew repeats';
  END IF;
  -- The view reads the table as its owner; that only filters correctly while the table keeps RLS on, unforced.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                  WHERE oid = 'public.application_services'::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: application_services must have row level security on and not forced';
  END IF;
END
$preflight$;

CREATE VIEW public.application_services_crew WITH (security_barrier = true) AS
SELECT s.id, s.name, s.is_active, s.sort_order
  FROM public.application_services s
 WHERE (SELECT r.rolbypassrls FROM pg_catalog.pg_roles r WHERE r.rolname = current_user)  -- owner inside definer functions, service_role
    OR (SELECT public.is_active_profile());
ALTER VIEW public.application_services_crew OWNER TO postgres;
REVOKE ALL ON public.application_services_crew FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.application_services_crew TO authenticated, service_role;
COMMENT ON VIEW public.application_services_crew IS 'Crew read path (2026-12-31): the application service fields field work uses. Rows = every service, to any active profile.';

DO $postflight$
BEGIN
  IF (SELECT transaction_id FROM pg_temp.crew_service_view_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: not the transaction the preflight ran in';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
                  WHERE c.oid = 'public.application_services_crew'::regclass AND r.rolname = 'postgres' AND r.rolbypassrls
                    AND c.reloptions = ARRAY['security_barrier=true']) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: application_services_crew must be a postgres-owned security_barrier view';
  END IF;
  IF (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_catalog.pg_attribute
       WHERE attrelid = 'public.application_services_crew'::regclass AND attnum > 0 AND NOT attisdropped)
     IS DISTINCT FROM 'id,name,is_active,sort_order' THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: application_services_crew does not have exactly its 4 columns';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.application_services_crew', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.application_services_crew', 'SELECT')
     OR has_any_column_privilege('anon', 'public.application_services_crew', 'SELECT')
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS g(role_name)
                 WHERE has_table_privilege(g.role_name, 'public.application_services_crew', 'DELETE,TRUNCATE,TRIGGER')
                    OR has_any_column_privilege(g.role_name, 'public.application_services_crew', 'INSERT,UPDATE,REFERENCES')) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: application_services_crew grants are wrong';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;

NOTIFY pgrst, 'reload schema';
