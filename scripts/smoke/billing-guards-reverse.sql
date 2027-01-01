-- Undo of 20270507090000_billing_guards.sql. One transaction. Newest first: it refuses while any later migration is in the
-- ledger, and before field-billing-list-and-double-bill-reverse.sql.
--
-- Puts refresh_watchdog_flags and the activity feed's insert rule back as 20270507080000 left them. Changes no row.
-- Takes its own row out of the migration ledger.
-- caller-analysis: refresh_watchdog_flags :: same name, arguments, answer and grants.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE name = '20270507090000_billing_guards') THEN
    RAISE EXCEPTION 'BILLING_GUARDS_REVERSE: 20270507090000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE me.name = '20270507090000_billing_guards' AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > me.name));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'BILLING_GUARDS_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  IF (SELECT count(*) FROM (VALUES
        ('public.refresh_watchdog_flags(uuid,numeric,numeric,text)', 'b3df95ff08b21dbc78e2f126c466c803', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
        ('public._refresh_watchdog_flags_impl_20270503(uuid,numeric,numeric,text)', '06c932d609b35787671628365e7ea8b5', 'postgres=X/postgres')) AS pin(sig, body_md5, grants)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND NOT p.proisstrict
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = pin.grants) <> 2 THEN
    RAISE EXCEPTION 'BILLING_GUARDS_REVERSE: a function is not as 20270507090000 wrote it. Find out what changed it first.';
  END IF;
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
     IS DISTINCT FROM 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
       || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
       || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) '
       || 'AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ALL (ARRAY[''fieldappsplitdraftcancelled''::text, ''fieldbillingstartdateset''::text, ''jobinvoicessentback''::text, ''jobinvoiced''::text])))' THEN
    RAISE EXCEPTION 'BILLING_GUARDS_REVERSE: the activity feed''s insert rule is not the one 20270507090000 wrote. Find out what changed it first.';
  END IF;
END
$reverse_preflight$;

ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type)
              AND event_type NOT LIKE 'po\_%'
              AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched')
              AND regexp_replace(lower(event_type), '[^a-z]', '', 'g') NOT IN ('fieldappsplitdraftcancelled', 'fieldbillingstartdateset', 'jobinvoicessentback'));

DROP FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric, text);
ALTER FUNCTION public._refresh_watchdog_flags_impl_20270503(uuid, numeric, numeric, text) RENAME TO refresh_watchdog_flags;
REVOKE ALL ON FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.refresh_watchdog_flags(uuid, numeric, numeric, text) TO authenticated, service_role;

DO $reverse_postflight$
BEGIN
  IF (SELECT count(*) FROM (VALUES
        ('public.refresh_watchdog_flags(uuid,numeric,numeric,text)', '06c932d609b35787671628365e7ea8b5', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres')) AS pin(sig, body_md5, grants)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND NOT p.proisstrict
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = pin.grants) <> 1 THEN
    RAISE EXCEPTION 'BILLING_GUARDS_REVERSE: the check was not put back as it was';
  END IF;
  IF (SELECT string_agg(polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text || ' ' || COALESCE(pg_get_expr(polwithcheck, polrelid), 'no check'), ';') FROM pg_policy
       WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a','*'))
     IS DISTINCT FROM 'activity_insert a {authenticated} ((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) '
       || 'AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) '
       || 'AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) '
       || 'AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ALL (ARRAY[''fieldappsplitdraftcancelled''::text, ''fieldbillingstartdateset''::text, ''jobinvoicessentback''::text])))' THEN
    RAISE EXCEPTION 'BILLING_GUARDS_REVERSE: the activity feed''s insert rule was not put back as it was';
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE name = '20270507090000_billing_guards';
NOTIFY pgrst, 'reload schema';
COMMIT;
