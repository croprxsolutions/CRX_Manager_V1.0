-- Migration: activity feed readable by admin, sales rep and office only
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270413160000_activity_feed_office_roles_only.md
-- Contract: docs/plans/2026-12-01-activity-feed-hides-money-from-crew-CONTRACT.md
--
-- WHAT: activity_select let every active profile read every activity_feed row. Invoice-post, payment and
--   returned-check rows carry dollar amounts and the customer in free text, so applicators and dispatched crew
--   could read billed totals. SELECT now needs an active admin, sales rep or office profile.
-- BEHAVIOR: Admin, sales rep and office read what they read today (the Customer timeline is the only screen that
--   reads the feed, and its route is limited to those three roles). Every other role reads no rows.
-- NOT CHANGED: activity_insert, grants, data, functions, views. Server-side writers still write the feed.
-- ROLLBACK: a reviewed corrective migration may restore USING ((SELECT public.is_active_profile())); that re-opens
--   the dollar amounts to crew and needs Mason's yes.
-- NOTE: 'office' is a role-name test, not is_office(), so this file does not depend on the office-role migration.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE activity_feed_office_roles_tx ON COMMIT DROP AS
  SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.activity_feed_office_roles_tx') IS NULL THEN
    RAISE EXCEPTION 'ACTIVITY_FEED_POLICY_NEEDS_TRANSACTION';
  END IF;

  -- Held to commit, so no other session can change this table's policies between the checks and the ALTER.
  LOCK TABLE public.activity_feed IN ACCESS EXCLUSIVE MODE;

  -- Exactly the policy 20260727174657 left, and no other policy that grants SELECT (it would still show the rows).
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'activity_feed' AND policyname = 'activity_select'
      AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[]
      AND regexp_replace(replace(qual, 'public.', ''), '\s+', '', 'g') = '(SELECTis_active_profile()ASis_active_profile)'
  ) OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid = 'public.activity_feed'::regclass AND relrowsecurity) -- RLS off would make any policy moot
  OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'activity_feed' AND policyname <> 'activity_select'
      AND cmd IN ('SELECT', 'ALL')
  ) THEN RAISE EXCEPTION 'ACTIVITY_FEED_POLICY_PRECHECK_FAIL'; END IF;
END
$preflight$;

ALTER POLICY activity_select ON public.activity_feed
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = (SELECT auth.uid())
         AND p.is_active = true
         AND p.role IN ('admin', 'sales_rep', 'office')
    )
  );

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_policies
       WHERE schemaname = 'public' AND tablename = 'activity_feed' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid = 'public.activity_feed'::regclass AND relrowsecurity)
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_policies
        WHERE schemaname = 'public' AND tablename = 'activity_feed' AND policyname = 'activity_select'
          AND qual LIKE '%admin%' AND qual LIKE '%sales_rep%' AND qual LIKE '%office%')
  THEN RAISE EXCEPTION 'ACTIVITY_FEED_POLICY_POSTFLIGHT_FAIL'; END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
