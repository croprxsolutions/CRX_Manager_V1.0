-- TEMPLATE, not a migration. The owner's "I approve" on one booking-confidence hold-drop list, for
-- one database, so <stamp>_booking_confidence_switch_on.sql can apply there.
--
-- When: only if scripts/smoke/booking-confidence-hold-drops.sql (read only) lists rows on that
-- database. Show the owner that exact list (live: Mason; staging: Taha, whose test data it is) and
-- get "I approve" on it. Then copy this file to
--   supabase/migrations/<stamp just before the switch-on>_booking_confidence_drops_approval_<env>.sql
-- and replace the four values below with: the list's md5 (its DROP_LIST_MD5 row), the database
-- (staging or live), who approved, and the date. Nothing else changes.
-- The switch-on refuses unless a row here has the md5 it computes from the real holds at apply
-- time, so a list that changed since the approval (a stale md5) is refused again.
-- An approval row for one database is harmless on another: its md5 matches only that list.

CREATE TABLE IF NOT EXISTS public.booking_confidence_switch_on_approval (
  list_md5    text        PRIMARY KEY CHECK (list_md5 ~ '^[0-9a-f]{32}$'),
  environment text        NOT NULL CHECK (environment IN ('staging', 'live', 'local')),
  approved_by text        NOT NULL CHECK (btrim(approved_by) <> ''),
  approved_on date        NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.booking_confidence_switch_on_approval IS
  'The owner''s "I approve" on a booking-confidence switch-on hold-drop list (by md5), one row per approved list. Written only by reviewed migrations.';
ALTER TABLE public.booking_confidence_switch_on_approval ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_confidence_switch_on_approval FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.booking_confidence_switch_on_approval TO authenticated;
DROP POLICY IF EXISTS booking_confidence_switch_on_approval_admin_read ON public.booking_confidence_switch_on_approval;
CREATE POLICY booking_confidence_switch_on_approval_admin_read ON public.booking_confidence_switch_on_approval
  FOR SELECT TO authenticated USING ((SELECT public.is_admin()));

INSERT INTO public.booking_confidence_switch_on_approval (list_md5, environment, approved_by, approved_on)
VALUES ('{{LIST_MD5}}', '{{ENVIRONMENT}}', '{{APPROVED_BY}}', '{{APPROVED_ON}}')
ON CONFLICT (list_md5) DO NOTHING;
