-- Team Board comments: a teammate @mentioned while a comment is edited now gets a notification (#2961).
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270417055000_team_comment_mention_on_edit.md
--
-- WHAT: notify_on_comment_mention fired only AFTER INSERT, so a mention added by editing a comment sent nothing.
--   It now also fires AFTER UPDATE OF mentions and notifies only people newly added to the list, once each.
-- BEHAVIOR: a new comment notifies its mentions as before (a repeated id now notifies once). An edit notifies only
--   added people; people already mentioned, removed mentions, and edits of a deleted comment (including one
--   restored in the same write) notify nobody. Removing someone and adding them back in a later edit notifies again.
--   Null, invalid and missing profile IDs are ignored. Alerts name the signed-in user who posted or edited, falling back to the author
--   for server writes without a signed-in user, and records that person as the notification's sender.
-- This migration changes the mention trigger and its function, without rewriting existing rows.
-- ROLLBACK: a reviewed corrective migration may restore the AFTER INSERT-only trigger and the 20260206201328
--   function body; edits then stop notifying again, and a malformed or unknown ID or a missing name again fails the
--   comment save.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  -- Exactly the live state: one AFTER INSERT row trigger calls this function. Another fix that added a second
  -- (edit) trigger would make every edit notify twice, so it is refused here.
  IF (SELECT count(*) FROM pg_catalog.pg_trigger t
       WHERE t.tgfoid = 'public.notify_mentioned_users_in_comment()'::regprocedure AND NOT t.tgisinternal) <> 1
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
     WHERE t.tgrelid = 'public.team_note_comments'::regclass AND t.tgname = 'notify_on_comment_mention'
       AND NOT t.tgisinternal AND t.tgtype = 5 -- AFTER INSERT, FOR EACH ROW
       AND t.tgfoid = 'public.notify_mentioned_users_in_comment()'::regprocedure
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: expected only the AFTER INSERT trigger notify_on_comment_mention to call notify_mentioned_users_in_comment()';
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

  SELECT full_name INTO v_actor_name FROM public.profiles WHERE id = v_actor;
  SELECT title INTO v_note_title FROM public.team_notes WHERE id = NEW.note_id;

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
    JOIN public.profiles AS recipient ON recipient.id = added_mentions.profile_id;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_mentioned_users_in_comment() FROM PUBLIC, anon, authenticated, service_role;

-- CREATE OR REPLACE swaps the trigger in place, so there is no moment without it.
CREATE OR REPLACE TRIGGER notify_on_comment_mention
  AFTER INSERT OR UPDATE OF mentions ON public.team_note_comments
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_mentioned_users_in_comment();

DO $postflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_attribute a ON a.attrelid = t.tgrelid AND a.attname = 'mentions' AND NOT a.attisdropped
     WHERE t.tgrelid = 'public.team_note_comments'::regclass AND t.tgname = 'notify_on_comment_mention'
       AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
       AND t.tgtype = 21 -- AFTER INSERT or UPDATE, FOR EACH ROW
       AND t.tgattr::text = a.attnum::text
       AND t.tgfoid = 'public.notify_mentioned_users_in_comment()'::regprocedure
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: expected enabled row trigger AFTER INSERT OR UPDATE OF mentions';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
     WHERE p.oid = 'public.notify_mentioned_users_in_comment()'::regprocedure
       AND p.prosecdef AND p.proconfig = ARRAY['search_path=public, pg_temp']
  ) OR EXISTS (
    SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r(role_name)
     WHERE has_function_privilege(r.role_name, 'public.notify_mentioned_users_in_comment()', 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: notify_mentioned_users_in_comment security settings or grants not as expected';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
