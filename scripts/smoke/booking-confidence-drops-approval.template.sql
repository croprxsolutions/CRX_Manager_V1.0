-- TEMPLATE, not a migration. The owner's "I approve" on one booking-confidence hold-drop list, for
-- one database, so <stamp>_booking_confidence_switch_on.sql can apply there.
--
-- When: only if scripts/smoke/booking-confidence-hold-drops.sql (read only) lists rows on that
-- database. Show the owner that exact list (live: Mason; staging: Taha, whose test data it is) and
-- get "I approve" on it. Then copy this file to
--   supabase/migrations/<stamp just before the switch-on>_booking_confidence_drops_approval_<env>.sql
-- and replace the five values below with the DROP_LIST_MD5 row's md5 and database id, the database
-- (staging or live), who approved, and the date. Nothing else changes. Write a ' in a name as ''.
-- Land it in the same release as the switch-on, before it (staging first, then live).
-- The switch-on refuses unless a row here has the md5 it computes from the real holds at apply
-- time, so a list that changed since the approval (a stale md5) is refused again.
-- An approval counts only on the database it names (database id = pg_control_system's
-- system_identifier), and only the newest approval for that database counts.

CREATE TABLE IF NOT EXISTS public.booking_confidence_switch_on_approval (
  list_md5    text        NOT NULL CHECK (list_md5 ~ '^[0-9a-f]{32}$'),
  database_id text        NOT NULL CHECK (database_id ~ '^[0-9]+$'),
  environment text        NOT NULL CHECK (environment IN ('staging', 'live', 'local')),
  approved_by text        NOT NULL CHECK (btrim(approved_by) <> ''),
  approved_on date        NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (database_id, list_md5)
);
COMMENT ON TABLE public.booking_confidence_switch_on_approval IS
  'The owner''s "I approve" on a booking-confidence switch-on hold-drop list (by md5), one row per approved list. Written only by reviewed migrations.';
ALTER TABLE public.booking_confidence_switch_on_approval ENABLE ROW LEVEL SECURITY;
-- Written only by reviewed migrations: no API role (service_role included) may write it.
REVOKE ALL ON public.booking_confidence_switch_on_approval FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.booking_confidence_switch_on_approval TO authenticated, service_role;
DROP POLICY IF EXISTS booking_confidence_switch_on_approval_admin_read ON public.booking_confidence_switch_on_approval;
CREATE POLICY booking_confidence_switch_on_approval_admin_read ON public.booking_confidence_switch_on_approval
  FOR SELECT TO authenticated USING ((SELECT public.is_admin()));

INSERT INTO public.booking_confidence_switch_on_approval (list_md5, database_id, environment, approved_by, approved_on)
VALUES ('{{LIST_MD5}}', '{{DATABASE_ID}}', '{{ENVIRONMENT}}', '{{APPROVED_BY}}', '{{APPROVED_ON}}')
ON CONFLICT (database_id, list_md5) DO UPDATE SET recorded_at = clock_timestamp(),
  environment = EXCLUDED.environment, approved_by = EXCLUDED.approved_by, approved_on = EXCLUDED.approved_on;
