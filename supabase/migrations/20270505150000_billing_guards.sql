-- 20270507090000_billing_guards
-- Two tightenings from the 2026-12-28 security review. Contract: docs/plans/2026-12-29-billing-guards-CONTRACT.md.
--
-- 1. activity_feed insert rule: the "job invoiced" history line joins the kinds only database functions write,
--    whatever its case, spaces or punctuation. Nothing else in the rule changes.
-- 2. refresh_watchdog_flags: the warning limits sent with the call are used for an admin only. Everyone else who may
--    run the check gets the standard limits (10% acres, 3x the suggested rate), without an error. The function every
--    screen calls keeps its name, arguments, defaults, answer and grants; the reviewed body of 20270507080000 moves,
--    untouched, to a private name that only it calls.
--
-- NEEDS FIRST: 20270507080000 (which needs 20270505090000 and 20270504070000). Without them it refuses and changes nothing.
--
-- caller-analysis: refresh_watchdog_flags :: WatchdogFlagBanner, OfficeCockpit and WatchdogExceptions call it as a signed-in user with the standard limits or none; same name, arguments, answer and grants.
-- ROLLBACK: scripts/smoke/billing-guards-reverse.sql (one transaction).
-- actor-binding-check: exempt (no public RPC takes an actor; callers are read from auth.uid())

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE _billing_guards_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text;
BEGIN
  IF (SELECT transaction_id FROM _billing_guards_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'BILLING_GUARDS_PREFLIGHT: run this file as one transaction';
  END IF;
  IF to_regprocedure('public._refresh_watchdog_flags_impl_20270503(uuid,numeric,numeric,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'BILLING_GUARDS_PREFLIGHT: this migration was already applied';
  END IF;
  IF to_regprocedure('public.get_field_jobs_on_hold()') IS NULL THEN
    RAISE EXCEPTION 'BILLING_GUARDS_PREFLIGHT: apply 20270507080000 (field billing list and double bill) first';
  END IF;
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
     IS DISTINCT FROM 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
       || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
       || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) '
       || 'AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ALL (ARRAY[''fieldappsplitdraftcancelled''::text, ''fieldbillingstartdateset''::text, ''jobinvoicessentback''::text])))' THEN
    RAISE EXCEPTION 'BILLING_GUARDS_PREFLIGHT: the activity feed''s insert rule is not the one 20270505090000 wrote. Find out what changed it first.';
  END IF;
  -- The rule does nothing unless row security is on.
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.activity_feed'::regclass) THEN
    RAISE EXCEPTION 'BILLING_GUARDS_PREFLIGHT: row security is off on activity_feed, so its rules are not enforced. Find out who turned it off first.';
  END IF;
  -- The line reserved below must keep being written: every function that names it has to run as its owner,
  -- which the feed's rule does not apply to.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_names FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     -- A quoted text the rule reads as the reserved kind: any case, with anything but letters between them.
     AND (p.prosrc || ' ' || COALESCE(pg_get_function_sqlbody(p.oid), ''))
         ~* '''[^a-z'']*j[^a-z'']*o[^a-z'']*b[^a-z'']*i[^a-z'']*n[^a-z'']*v[^a-z'']*o[^a-z'']*i[^a-z'']*c[^a-z'']*e[^a-z'']*d[^a-z'']*'''
     AND NOT (p.prosecdef AND p.proowner = 'postgres'::regrole);
  IF v_names IS NOT NULL OR (SELECT relforcerowsecurity OR relowner <> 'postgres'::regrole FROM pg_class WHERE oid = 'public.activity_feed'::regclass) THEN
    RAISE EXCEPTION 'BILLING_GUARDS_PREFLIGHT: a writer of the job invoiced line would be refused: %', COALESCE(v_names, 'the feed table''s owner or setting');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.refresh_watchdog_flags(uuid,numeric,numeric,text)')
       AND md5(replace(p.prosrc, chr(13), '')) = '06c932d609b35787671628365e7ea8b5' AND p.prosecdef AND p.proowner = 'postgres'::regrole
       AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND NOT p.proisstrict
       -- Exactly the owner and these two may run it, and nobody else.
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres')
     OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'refresh_watchdog_flags') <> 1 THEN
    RAISE EXCEPTION 'BILLING_GUARDS_PREFLIGHT: refresh_watchdog_flags is not the body, setting or grants 20270507080000 wrote';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Activity feed: 20270505090000's rule with one more reserved kind, 'jobinvoiced'.
-- ---------------------------------------------------------------------------------------------------------------
ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type)
              AND event_type NOT LIKE 'po\_%'
              AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched')
              AND regexp_replace(lower(event_type), '[^a-z]', '', 'g') NOT IN ('fieldappsplitdraftcancelled', 'fieldbillingstartdateset', 'jobinvoicessentback', 'jobinvoiced'));

-- ---------------------------------------------------------------------------------------------------------------
-- 2. The check's limits. The reviewed body keeps its work, access check and retry key under a private name.
-- ---------------------------------------------------------------------------------------------------------------
ALTER FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric, text) RENAME TO _refresh_watchdog_flags_impl_20270503;
REVOKE ALL ON FUNCTION public._refresh_watchdog_flags_impl_20270503(uuid, numeric, numeric, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.refresh_watchdog_flags(
  p_job_id                    uuid    DEFAULT NULL,
  p_acre_divergence_threshold numeric DEFAULT 10,
  p_rate_fallback_multiple    numeric DEFAULT 3,
  p_idempotency_key           text    DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- The warnings are shared by everyone, so only an admin chooses the limits they are worked out with.
  IF NOT public.is_admin() THEN
    p_acre_divergence_threshold := 10;
    p_rate_fallback_multiple := 3;
  END IF;
  -- Who may run it, and the retry key, are checked there.
  RETURN public._refresh_watchdog_flags_impl_20270503(p_job_id, p_acre_divergence_threshold, p_rate_fallback_multiple, p_idempotency_key);
END;
$function$;
COMMENT ON FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric, text) IS
  'Works out the Watchdog warnings again, for one job or all. Admin and sales rep; the limits sent are used for an admin only, everyone else gets the standard ones.';
REVOKE ALL ON FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric, text) TO authenticated, service_role;

DO $postflight$
BEGIN
  IF (SELECT transaction_id FROM _billing_guards_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'BILLING_GUARDS_POSTFLIGHT: run this file as one transaction';
  END IF;
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
     IS DISTINCT FROM 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
       || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
       || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) '
       || 'AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ALL (ARRAY[''fieldappsplitdraftcancelled''::text, ''fieldbillingstartdateset''::text, ''jobinvoicessentback''::text, ''jobinvoiced''::text])))' THEN
    RAISE EXCEPTION 'BILLING_GUARDS_POSTFLIGHT: the activity feed does not reserve the job invoiced line';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.activity_feed'::regclass) THEN
    RAISE EXCEPTION 'BILLING_GUARDS_POSTFLIGHT: row security is off on activity_feed';
  END IF;
  IF (SELECT count(*) FROM (VALUES
        ('public.refresh_watchdog_flags(uuid,numeric,numeric,text)', 'b3df95ff08b21dbc78e2f126c466c803', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
        ('public._refresh_watchdog_flags_impl_20270503(uuid,numeric,numeric,text)', '06c932d609b35787671628365e7ea8b5', 'postgres=X/postgres')) AS pin(sig, body_md5, grants)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND NOT p.proisstrict
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = pin.grants) <> 2 THEN
    RAISE EXCEPTION 'BILLING_GUARDS_POSTFLIGHT: a function has another body, owner, setting or grant';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';
