-- Team Board comment mention alerts: skip deactivated teammates and deleted tasks, and never block the save (KI 2026-12-04).
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270430020300_team_comment_mention_alert_edges.md
--
-- WHAT: notify_mentioned_users_in_comment() (last defined in 20270417055000) sent an alert to every profile it
--   found, deactivated or not, and also for a comment on a task that was deleted after the page opened.
-- BEHAVIOR: only active profiles are alerted. A comment (new or edited) on a deleted task sends nothing. A
--   problem while writing the alerts is logged as a warning and no longer fails the comment save. Everything else
--   is unchanged: new comments alert each mention once, edits alert only newly added people, removing and
--   re-adding someone alerts again (accepted), malformed or missing IDs are ignored.
-- This migration changes one function body, without rewriting existing rows.
-- ROLLBACK: a reviewed corrective migration may restore the 20270417055000 body.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  -- Exactly the body production runs today (20270417055000): refuse to replace anything else.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
     WHERE p.oid = to_regprocedure('public.notify_mentioned_users_in_comment()')
       AND md5(p.prosrc) = 'ebb67b7f20a6223d35b8dc14fe28752c'
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: notify_mentioned_users_in_comment() is not the expected 20270417055000 body';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.notify_mentioned_users_in_comment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old_mentions text[] := '{}';
  -- The signed-in user is the sender on every path; the author stands in only for server writes.
  v_actor uuid := coalesce(auth.uid(), NEW.created_by);
  v_actor_name text;
  v_note_title text;
  v_note_deleted_at timestamptz;
BEGIN
  IF NEW.deleted_at IS NOT NULL OR coalesce(cardinality(NEW.mentions), 0) = 0 THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.deleted_at IS NOT NULL OR OLD.mentions IS NOT DISTINCT FROM NEW.mentions THEN
      RETURN NEW;
    END IF;

    v_old_mentions := OLD.mentions;
  END IF;

  -- Alerts are a courtesy: whatever goes wrong while looking up or writing them (short of a cancelled statement)
  -- must never stop the comment from saving. The only trace of a skipped alert is a server warning, and a later
  -- edit does not resend it; the comment keeps its mentions.
  BEGIN
    -- A comment on a task deleted after the page opened still saves, but alerts nobody.
    SELECT title, deleted_at INTO v_note_title, v_note_deleted_at FROM public.team_notes WHERE id = NEW.note_id;
    IF v_note_deleted_at IS NOT NULL THEN
      RETURN NEW;
    END IF;

    SELECT full_name INTO v_actor_name FROM public.profiles WHERE id = v_actor;

    -- Compare profile IDs so different spellings of the same UUID count as one mention.
    WITH added_mentions AS (
      SELECT CASE WHEN pg_input_is_valid(mention, 'uuid') THEN mention::uuid END AS profile_id
      FROM unnest(NEW.mentions) AS m(mention)
      EXCEPT
      SELECT CASE WHEN pg_input_is_valid(mention, 'uuid') THEN mention::uuid END
      FROM unnest(v_old_mentions) AS m(mention)
    )
    INSERT INTO public.notifications (user_id, notification_type, title, message, related_entity_type, related_entity_id, created_by)
      SELECT recipient.id,
        'mention',
        'You were mentioned',
        coalesce(v_actor_name, 'Someone') || ' mentioned you in "' || coalesce(v_note_title, 'a task') || '"',
        'team_note',
        NEW.note_id,
        v_actor
      FROM added_mentions
      JOIN public.profiles AS recipient ON recipient.id = added_mentions.profile_id
      WHERE recipient.is_active IS TRUE;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'team comment mention alerts skipped for comment %: SQLSTATE %', NEW.id, SQLSTATE;
  END;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_mentioned_users_in_comment() FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
     WHERE p.oid = 'public.notify_mentioned_users_in_comment()'::regprocedure
       AND p.prosecdef AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND md5(p.prosrc) = 'eff2c7158dae3dad2f9a15c536b043d3'
  ) OR EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r(role_name)
     WHERE has_function_privilege(r.role_name, 'public.notify_mentioned_users_in_comment()', 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: notify_mentioned_users_in_comment body, security settings or grants not as expected';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_trigger t
       WHERE t.tgfoid = 'public.notify_mentioned_users_in_comment()'::regprocedure AND NOT t.tgisinternal) <> 1
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
     WHERE t.tgrelid = 'public.team_note_comments'::regclass AND t.tgname = 'notify_on_comment_mention'
       AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A') AND t.tgtype = 21 -- AFTER INSERT or UPDATE, FOR EACH ROW
       AND t.tgfoid = 'public.notify_mentioned_users_in_comment()'::regprocedure
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: expected the one enabled trigger notify_on_comment_mention (AFTER INSERT OR UPDATE) to call notify_mentioned_users_in_comment()';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
