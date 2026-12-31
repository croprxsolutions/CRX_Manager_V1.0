-- Reverse of 20270505000000_crew_service_view.sql (run only as its own reviewed corrective migration, as one transaction,
-- and only while no live app reads application_services_crew). Removes the view.
SET LOCAL lock_timeout = '1s';
-- The checks compare rule text, which names functions as this path sees them.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE crew_service_view_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $reverse_preflight$
BEGIN
  IF to_regclass('pg_temp.crew_service_view_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.crew_service_view_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'REVERSE_FAIL: run this file as one transaction';
  END IF;
  -- Hold the table's rules still between this check and the drop.
  LOCK TABLE public.application_services IN SHARE ROW EXCLUSIVE MODE;
  -- With the table already limited to office roles, removing the view would leave crews with no service names at all.
  IF to_regclass('public.application_services_crew') IS NULL
     OR (SELECT count(*) FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'application_services' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR (SELECT qual FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'application_services' AND policyname = 'application_services_select'
            AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = '{authenticated}'::name[])
        IS DISTINCT FROM '( SELECT is_active_profile() AS is_active_profile)' THEN
    RAISE EXCEPTION 'REVERSE_FAIL: application_services is not in the state 20270505000000 left it in';
  END IF;
  -- The app before the view reads these columns from the table itself.
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['id', 'name', 'is_active', 'sort_order']) AS c(name)
              WHERE NOT has_column_privilege('authenticated', 'public.application_services', c.name, 'SELECT')) THEN
    RAISE EXCEPTION 'REVERSE_FAIL: signed-in users cannot read service names from application_services';
  END IF;
END
$reverse_preflight$;

DROP VIEW public.application_services_crew;
NOTIFY pgrst, 'reload schema';
