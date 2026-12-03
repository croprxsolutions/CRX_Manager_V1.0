-- Migration: Team Board workload access and comment mention notifications (#2961, #2962)
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270415150000_require_active_team_workload_caller.md
-- WHAT: Require an active caller for workload and send at most one alert per comment and recipient.
-- NOT CHANGED: Workload results for active callers, notification text on insert, and parent-note links.
-- ROLLBACK: Restore the prior workload and insert-only mention function definitions, then drop the
--   update-only trigger. Keep the mention receipts to preserve notification history.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE team_workload_comment_mentions_tx ON COMMIT DROP AS
  SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE
  v_workload pg_catalog.pg_proc;
BEGIN
  IF to_regclass('pg_temp.team_workload_comment_mentions_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: team workload and comment mentions need a single transaction';
  END IF;

  LOCK TABLE public.team_note_comments IN SHARE ROW EXCLUSIVE MODE;

  SELECT * INTO v_workload FROM pg_catalog.pg_proc
  WHERE oid = to_regprocedure('public.get_team_workload()');

  IF v_workload.oid IS NULL
     OR md5(replace(v_workload.prosrc, chr(13), '')) IS DISTINCT FROM '2915daf61d2444f8a2d065590ac20fdb'
     OR v_workload.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
     OR v_workload.prosecdef IS DISTINCT FROM true
     OR v_workload.proowner IS DISTINCT FROM 'postgres'::regrole
     OR (SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(v_workload.proacl) AS g)::text
       IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: get_team_workload body, security settings, owner or grants drifted';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = to_regprocedure('public.notify_mentioned_users_in_comment()')
      AND md5(replace(prosrc, chr(13), '')) = 'f0729e24e90eb66a2d8ea724510c0460'
      AND proconfig = ARRAY['search_path=public, pg_temp']
      AND prosecdef AND proowner = 'postgres'::regrole
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.team_note_comments'::regclass AND tgname = 'notify_on_comment_mention'
      AND tgfoid = to_regprocedure('public.notify_mentioned_users_in_comment()')
      AND tgenabled = 'O' AND tgtype = 5 AND tgattr::text = '' AND tgqual IS NULL
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: comment mention function or insert trigger drifted';
  END IF;

  -- The original insert audit row is the source for legacy mention deduplication.
  -- tgtype 29 is AFTER ROW INSERT OR UPDATE OR DELETE.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger AS t
    JOIN pg_catalog.pg_proc AS p ON p.oid = t.tgfoid
    WHERE t.tgrelid = 'public.team_note_comments'::regclass AND t.tgname = 'log_comment_changes'
      AND t.tgfoid = to_regprocedure('public.log_comment_activity()')
      AND t.tgenabled = 'O' AND t.tgtype = 29 AND t.tgattr::text = '' AND t.tgqual IS NULL
      AND md5(replace(p.prosrc, chr(13), '')) = 'dd58390a700cfadf4aa7f4e66aff1a06'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    WHERE i.indexrelid = to_regclass('public.idx_note_activity_log_note_id')
      AND i.indrelid = 'public.note_activity_log'::regclass AND a.attname = 'note_id'
      AND i.indisvalid AND i.indpred IS NULL
  ) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: comment creation audit trigger, function body or note_id index drifted';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.get_team_workload()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_result jsonb;
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  -- This definer function aggregates across assignees and drivers. Match the
  -- Team Board read policy by checking the caller before reading those rows.
  IF NOT public.is_active_profile() THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: active account required' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_agg(row_to_json(t) ORDER BY t.full_name)
  INTO v_result
  FROM (
    SELECT
      p.id,
      p.full_name,
      p.role,
      (SELECT count(*)
       FROM team_notes tn
       WHERE tn.assigned_to = p.id
         AND tn.is_completed = false
         AND tn.deleted_at IS NULL
      )::int AS open_tasks,
      (SELECT count(*)
       FROM team_notes tn
       WHERE tn.assigned_to = p.id
         AND tn.is_completed = false
         AND tn.deleted_at IS NULL
         AND tn.due_date < v_today
      )::int AS overdue_tasks,
      (SELECT count(*)
       FROM deliveries d
       WHERE d.assigned_driver = p.id
         AND d.scheduled_date = v_today
         AND d.status IN ('scheduled', 'in_progress')
      )::int AS today_deliveries,
      (SELECT count(*)
       FROM deliveries d
       WHERE d.assigned_driver = p.id
         AND d.scheduled_date >= date_trunc('week', v_today)
         AND d.scheduled_date < date_trunc('week', v_today) + interval '7 days'
         AND d.status IN ('scheduled', 'in_progress', 'completed')
      )::int AS week_deliveries
    FROM profiles p
    WHERE p.is_active = true
  ) t;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_team_workload() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_team_workload() TO authenticated, service_role;

-- The notification's related_entity_id still opens the parent note. Store the comment and
-- recipient separately so an inbox dismissal does not let a future edit send a second alert.
CREATE TABLE public.team_comment_mention_receipts (
  comment_id uuid NOT NULL REFERENCES public.team_note_comments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  notification_id uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id)
);

ALTER TABLE public.team_comment_mention_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.team_comment_mention_receipts FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY team_comment_mention_receipts_owner ON public.team_comment_mention_receipts
  FOR ALL TO postgres USING (current_user = 'postgres') WITH CHECK (current_user = 'postgres');
COMMENT ON TABLE public.team_comment_mention_receipts IS
  'Private comment mention receipts. Row-level security is enabled and API roles have no table grants. The owner-run mention trigger claims each comment and recipient once.';

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.team_comment_mention_receipts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE OR REPLACE FUNCTION public.notify_mentioned_users_in_comment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  previous_mentions text[];
  mentioner_id uuid := NEW.created_by;
  mentioner_name text;
  note_title text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.deleted_at IS NOT NULL OR NOT public.is_active_profile() THEN
      RETURN NEW;
    END IF;
    previous_mentions := OLD.mentions;
    mentioner_id := auth.uid();
  END IF;

  SELECT full_name INTO mentioner_name
  FROM public.profiles
  WHERE id = mentioner_id;

  SELECT title INTO note_title
  FROM public.team_notes
  WHERE id = NEW.note_id AND (TG_OP = 'INSERT' OR deleted_at IS NULL);
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  WITH added AS (
    SELECT CASE WHEN pg_input_is_valid(current_mention.id, 'uuid') THEN current_mention.id::uuid END AS user_id
    FROM unnest(NEW.mentions) AS current_mention(id)
    EXCEPT
    SELECT CASE WHEN pg_input_is_valid(prior_mention.id, 'uuid') THEN prior_mention.id::uuid END
    FROM unnest(previous_mentions) AS prior_mention(id)
  ), claimed AS (
    INSERT INTO public.team_comment_mention_receipts (comment_id, user_id)
    SELECT NEW.id, added.user_id
    FROM added
    WHERE added.user_id <> NEW.created_by
      AND added.user_id <> mentioner_id
      AND EXISTS (
        SELECT 1 FROM public.profiles AS p
        WHERE p.id = added.user_id AND p.is_active = true
      )
      -- The old insert trigger sent the original recipients' alerts in the same
      -- transaction as the comment creation log. Use that snapshot for legacy alerts.
      AND (TG_OP = 'INSERT' OR NOT EXISTS (
        SELECT 1 FROM public.note_activity_log AS activity
        CROSS JOIN LATERAL jsonb_array_elements_text(
          CASE WHEN jsonb_typeof(activity.changes #> '{comment,mentions}') = 'array'
            THEN activity.changes #> '{comment,mentions}' ELSE '[]'::jsonb END
        ) AS original_mention(id)
        WHERE activity.note_id = OLD.note_id AND activity.user_id = OLD.created_by
          AND activity.action_type = 'commented' AND activity.changes #>> '{comment,id}' = NEW.id::text
          AND CASE WHEN pg_input_is_valid(original_mention.id, 'uuid') THEN original_mention.id::uuid END = added.user_id
      ))
    ON CONFLICT (comment_id, user_id) DO NOTHING
    RETURNING notification_id, user_id
  )
  INSERT INTO public.notifications (
    id, user_id, notification_type, title, message, related_entity_type, related_entity_id, created_by
  )
  SELECT claimed.notification_id, claimed.user_id,
    'mention',
    'You were mentioned',
    mentioner_name || ' mentioned you in "' || note_title || '"',
    'team_note',
    NEW.note_id,
    mentioner_id
  FROM claimed;

  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.notify_mentioned_users_in_comment() FROM PUBLIC, anon;

-- The existing notify_on_comment_mention trigger stays AFTER INSERT. An INSERT
-- trigger cannot use OLD in its WHEN clause, so only the update gets that condition.
CREATE TRIGGER notify_on_comment_mention_update
  AFTER UPDATE OF mentions ON public.team_note_comments
  FOR EACH ROW
  WHEN (OLD.mentions IS DISTINCT FROM NEW.mentions)
  EXECUTE FUNCTION public.notify_mentioned_users_in_comment();

DO $postflight$
DECLARE
  v_fn pg_catalog.pg_proc;
  v_expected record;
  v_mentions_fn regprocedure := 'public.notify_mentioned_users_in_comment()'::regprocedure;
  v_receipts regclass := 'public.team_comment_mention_receipts'::regclass;
BEGIN
  IF to_regclass('pg_temp.team_workload_comment_mentions_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.team_workload_comment_mentions_tx) IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: not the transaction that ran the preflight';
  END IF;

  -- Pin the complete new bodies, including the workload access gate and mention filters/receipt write.
  FOR v_expected IN SELECT * FROM (VALUES
    ('public.get_team_workload()', 'a5a27e1ad49d9b5b9de177849be54f85'),
    ('public.notify_mentioned_users_in_comment()', '13c0861a673808eb4e82b860f4727218')
  ) AS expected(signature, body_md5)
  LOOP
    SELECT * INTO v_fn FROM pg_catalog.pg_proc WHERE oid = to_regprocedure(v_expected.signature);
    IF v_fn.oid IS NULL
       OR md5(replace(v_fn.prosrc, chr(13), '')) IS DISTINCT FROM v_expected.body_md5
       OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR v_fn.prosecdef IS DISTINCT FROM true
       OR v_fn.proowner IS DISTINCT FROM 'postgres'::regrole
       OR has_function_privilege('anon', v_fn.oid, 'EXECUTE')
       OR EXISTS (
         SELECT 1 FROM aclexplode(coalesce(v_fn.proacl, acldefault('f', v_fn.proowner))) AS acl
         WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
       ) THEN
      RAISE EXCEPTION 'POSTFLIGHT_FAIL: % body, security settings, owner or grants differ', v_expected.signature;
    END IF;

    IF v_expected.signature = 'public.get_team_workload()'
       AND (SELECT array_agg(g::text ORDER BY g::text COLLATE "C") FROM unnest(v_fn.proacl) AS g)::text
         IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}' THEN
      RAISE EXCEPTION 'POSTFLIGHT_FAIL: get_team_workload grants differ';
    END IF;
  END LOOP;

  -- tgtype 5 is AFTER ROW INSERT. tgtype 17 is AFTER ROW UPDATE.
  IF (SELECT count(*) FROM pg_catalog.pg_trigger
      WHERE tgrelid = 'public.team_note_comments'::regclass AND tgfoid = v_mentions_fn) <> 2
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_trigger
       WHERE tgrelid = 'public.team_note_comments'::regclass AND tgfoid = v_mentions_fn
         AND tgname = 'notify_on_comment_mention' AND tgenabled = 'O'
         AND tgtype = 5 AND tgattr::text = '' AND tgqual IS NULL
     ) OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_trigger AS t
       JOIN pg_catalog.pg_attribute AS a ON a.attrelid = t.tgrelid AND a.attname = 'mentions' AND NOT a.attisdropped
       WHERE t.tgrelid = 'public.team_note_comments'::regclass AND t.tgfoid = v_mentions_fn
         AND t.tgname = 'notify_on_comment_mention_update' AND t.tgenabled = 'O'
         AND t.tgtype = 17 AND t.tgattr::text = a.attnum::text AND t.tgqual IS NOT NULL
         AND lower(pg_get_triggerdef(t.oid)) ~ ' when [(]+old[.]mentions is distinct from new[.]mentions[)]+ execute function '
     ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: comment mention insert/update triggers differ';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class
    WHERE oid = v_receipts AND relrowsecurity AND relowner = 'postgres'::regrole
  ) OR NOT has_table_privilege('postgres', v_receipts, 'INSERT')
    OR NOT has_table_privilege('postgres', v_receipts, 'SELECT')
    OR EXISTS (
      SELECT 1 FROM (VALUES ('anon'), ('authenticated'), ('service_role')) AS api(role_name)
      WHERE has_table_privilege(api.role_name::name, v_receipts,
              'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
        OR has_any_column_privilege(api.role_name::name, v_receipts, 'SELECT, INSERT, UPDATE, REFERENCES')
    ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: comment mention receipt RLS, owner or privileges differ';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint AS c
    JOIN pg_catalog.pg_attribute AS comment_col ON comment_col.attrelid = c.conrelid AND comment_col.attname = 'comment_id'
    JOIN pg_catalog.pg_attribute AS user_col ON user_col.attrelid = c.conrelid AND user_col.attname = 'user_id'
    WHERE c.conrelid = v_receipts AND c.contype = 'p'
      AND c.conkey = ARRAY[comment_col.attnum, user_col.attnum]
  ) OR NOT EXISTS (
    -- confdeltype 'c' is ON DELETE CASCADE.
    SELECT 1 FROM pg_catalog.pg_constraint AS c
    JOIN pg_catalog.pg_attribute AS comment_col ON comment_col.attrelid = c.conrelid AND comment_col.attname = 'comment_id'
    JOIN pg_catalog.pg_attribute AS target_col ON target_col.attrelid = c.confrelid AND target_col.attname = 'id'
    WHERE c.conrelid = v_receipts AND c.contype = 'f' AND c.convalidated
      AND c.confrelid = 'public.team_note_comments'::regclass AND c.confdeltype = 'c'
      AND c.conkey = ARRAY[comment_col.attnum] AND c.confkey = ARRAY[target_col.attnum]
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: comment mention receipt primary key or cascading comment foreign key differs';
  END IF;
END;
$postflight$;
