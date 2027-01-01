-- Undo of 20270507020000_before_spraying_notice_farms.sql. One transaction. Newest first: it refuses while any later migration is in
-- the ledger. The screens that ask for preview_job_pre_notice go back to the earlier ones first, in the same step.
--
-- Puts back the notice body of 20260701210000 and takes the preview and the two private lists away. Changes no row of the app's
-- data: notices already saved stay, and so do saved first answers (they carry the job's date, which the earlier body does not read).
-- Takes its own row out of the migration ledger.
-- caller-analysis: _record_job_pre_notifications_replay_impl_20261015 :: same name, arguments and grants; only the record_job_pre_notifications wrapper calls it.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20270507020000' OR name = '20270507020000_before_spraying_notice_farms') THEN
    RAISE EXCEPTION 'BEFORE_NOTICE_REVERSE: 20270507020000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE (me.version = '20270507020000' OR me.name = '20270507020000_before_spraying_notice_farms')
     AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > '20270507020000_before_spraying_notice_farms'));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'BEFORE_NOTICE_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  IF (SELECT count(*) FROM (VALUES
        ('public._job_pre_notice_fields(uuid)', '0a999ed2995d40100b880873c22c5923', 'postgres=X/postgres'),
        ('public._job_pre_notice_farms(uuid)', 'bcce9d0188e640dba2e169485fdbae3b', 'postgres=X/postgres'),
        ('public.preview_job_pre_notice(uuid)', 'c2bed58943525fb1b069d1f7063978f2', 'authenticated=X/postgres postgres=X/postgres'),
        ('public._record_job_pre_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', 'b7ad6d6b7cd973d66e6f7ecffe5c5e4c', 'postgres=X/postgres')) AS pin(sig, body_md5, grants)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = pin.grants) <> 4 THEN
    RAISE EXCEPTION 'BEFORE_NOTICE_REVERSE: a function is not as 20270507020000 wrote it. Find out what changed it first.';
  END IF;
END
$reverse_preflight$;

CREATE OR REPLACE FUNCTION public._record_job_pre_notifications_replay_impl_20261015(
  p_job_id          uuid,
  p_subject         text,
  p_message         text,
  p_performed_by    uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor               uuid;
  v_role                text;
  v_existing            jsonb;
  v_primary_customer_id uuid;
  v_job_status          text;
  v_recipient           record;
  v_email               text;
  v_per_email_key       text;
  v_row_id              uuid;
  v_recipients          jsonb := '[]'::jsonb;
  v_sent_count          int := 0;   -- recipients WITH an email (a send will be attempted)
  v_failed_count        int := 0;   -- recipients with NO email on file
  v_result              jsonb;
BEGIN
  -- actor / strict-actor / role gate (admin or sales_rep send notifications).
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;

  IF p_subject IS NULL OR btrim(p_subject) = '' THEN
    RAISE EXCEPTION 'INVALID_SUBJECT: a non-empty subject is required';
  END IF;
  IF p_message IS NULL OR btrim(p_message) = '' THEN
    RAISE EXCEPTION 'INVALID_MESSAGE: a non-empty message is required';
  END IF;

  -- Load the job's primary customer + status (also validates the job exists).
  SELECT j.customer_id, j.status INTO v_primary_customer_id, v_job_status
  FROM jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOB_NOT_FOUND: job % does not exist', p_job_id;
  END IF;

  -- LIFECYCLE GATE (Codex #40 P2 + bug-hunt B1): a PRE-application notice only makes
  -- sense for a job that has NOT happened yet — scheduled or in_progress. This gate
  -- now runs BEFORE the idempotency replay (B1), so a retry after the job's status
  -- changed cannot re-drive a stale "upcoming application" notice.
  IF v_job_status NOT IN ('scheduled', 'in_progress') THEN
    RAISE EXCEPTION 'JOB_NOT_PRE_NOTIFIABLE: job % is % (pre-notice requires scheduled or in_progress)', p_job_id, v_job_status;
  END IF;

  -- idempotency: return the cached result if this key already ran for THIS op —
  -- ONLY reached once the lifecycle gate above has (re-)passed for the CURRENT status.
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'record_job_pre_notifications');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  -- Resolve the DISTINCT share customers with the SAME precedence the compliance
  -- resolver uses, so a pre-notice targets exactly the parties a split-billed job
  -- bills: explicit job_field_shares, else field_billing_defaults, else the job's
  -- primary customer. Record one row per resolved customer.
  FOR v_recipient IN
    WITH job_field_ids AS (
      SELECT DISTINCT jf.field_id
      FROM job_fields jf
      WHERE jf.job_id = p_job_id AND jf.field_id IS NOT NULL
    ),
    fields_with_share AS (
      SELECT DISTINCT jfs.field_id
      FROM job_field_shares jfs
      JOIN job_field_ids jfi ON jfi.field_id = jfs.field_id
      WHERE jfs.job_id = p_job_id
    ),
    resolved AS (
      -- 1. Saved per-field shares (explicit split) — only fields on the job.
      SELECT jfs.customer_id
      FROM job_field_shares jfs
      JOIN job_field_ids jfi ON jfi.field_id = jfs.field_id
      WHERE jfs.job_id = p_job_id AND jfs.customer_id IS NOT NULL

      UNION ALL

      -- 2. field_billing_defaults for fields WITHOUT a saved share.
      SELECT fbd.customer_id
      FROM job_field_ids jfi
      JOIN field_billing_defaults fbd ON fbd.field_id = jfi.field_id
      WHERE jfi.field_id NOT IN (SELECT field_id FROM fields_with_share)
        AND fbd.customer_id IS NOT NULL

      UNION ALL

      -- 3. The job's PRIMARY customer for fields with neither.
      SELECT v_primary_customer_id
      FROM job_field_ids jfi
      WHERE jfi.field_id NOT IN (SELECT field_id FROM fields_with_share)
        AND NOT EXISTS (
          SELECT 1 FROM field_billing_defaults fbd WHERE fbd.field_id = jfi.field_id
        )
        AND v_primary_customer_id IS NOT NULL

      UNION ALL

      -- 4. SAFETY FALLBACK: a job with NO fields still has a primary customer.
      SELECT v_primary_customer_id
      WHERE NOT EXISTS (SELECT 1 FROM job_field_ids)
        AND v_primary_customer_id IS NOT NULL
    )
    SELECT
      c.id AS customer_id,
      c.farm_name,
      c.email,
      (c.id = v_primary_customer_id) AS is_primary
    FROM (SELECT DISTINCT r.customer_id FROM resolved r) d
    JOIN customers c ON c.id = d.customer_id
    ORDER BY (c.id = v_primary_customer_id) DESC, c.farm_name NULLS LAST
  LOOP
    v_email := nullif(btrim(coalesce(v_recipient.email, '')), '');
    v_per_email_key := CASE
      WHEN v_email IS NULL OR p_idempotency_key IS NULL THEN NULL
      ELSE p_idempotency_key || ':' || v_recipient.customer_id::text
    END;

    INSERT INTO job_notifications
      (job_id, notification_type, customer_id, recipient_email, channel,
       subject, message, status, sent_at, sent_by, idempotency_key)
    VALUES
      (p_job_id, 'pre', v_recipient.customer_id, v_email, 'email',
       p_subject, p_message, 'failed', NULL, v_actor, v_per_email_key)
    RETURNING id INTO v_row_id;

    IF v_email IS NULL THEN
      v_failed_count := v_failed_count + 1;
    ELSE
      v_sent_count := v_sent_count + 1;
    END IF;

    v_recipients := v_recipients || jsonb_build_object(
      'notification_id', v_row_id,
      'customer_id', v_recipient.customer_id,
      'farm_name',   v_recipient.farm_name,
      'email',       v_email,
      'has_email',   (v_email IS NOT NULL),
      'email_idempotency_key', v_per_email_key,
      'is_primary',  v_recipient.is_primary
    );
  END LOOP;

  IF jsonb_array_length(v_recipients) = 0 THEN
    RAISE EXCEPTION 'NO_RECIPIENTS: job % has no resolvable customer to notify', p_job_id;
  END IF;

  INSERT INTO activity_feed
    (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES (
    'job_pre_notification_sent',
    'Pre-application notice recorded for ' || v_sent_count || ' recipient(s) with email'
      || CASE WHEN v_failed_count > 0
              THEN ' (' || v_failed_count || ' with no email on file)'
              ELSE '' END,
    v_actor, 'job', p_job_id, v_primary_customer_id
  );

  v_result := jsonb_build_object(
    'success', true,
    'recipients_with_email', v_sent_count,
    'recipients_without_email', v_failed_count,
    'recipients', v_recipients
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'record_job_pre_notifications', v_result);
  END IF;

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public._record_job_pre_notifications_replay_impl_20261015(uuid, text, text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
-- The words 20260628120000 gave it.
COMMENT ON FUNCTION public._record_job_pre_notifications_replay_impl_20261015(uuid, text, text, uuid, text) IS
  'Field-app #40: records a per-recipient pre-application notification log on a job '
  '(notification_type=pre), resolving the job''s distinct share customers via the '
  'get_job_billed_customers precedence. Every row is recorded status=failed and only '
  'flips to sent via confirm_job_notification_sent after the outbound email succeeds. '
  'Lifecycle-gated to scheduled/in_progress. SECURITY DEFINER; admin/sales_rep only.';

DROP FUNCTION public.preview_job_pre_notice(uuid);
DROP FUNCTION public._job_pre_notice_farms(uuid);
DROP FUNCTION public._job_pre_notice_fields(uuid);

DO $reverse_postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._record_job_pre_notifications_replay_impl_20261015(uuid,text,text,uuid,text)')
         AND md5(replace(p.prosrc, chr(13), '')) = 'c1170f13c2eb180f6c9725ad1582e854'
         AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp']
         AND p.proacl::text = '{postgres=X/postgres}') THEN
    RAISE EXCEPTION 'BEFORE_NOTICE_REVERSE: the notice body was not put back as it was';
  END IF;
  IF to_regprocedure('public.preview_job_pre_notice(uuid)') IS NOT NULL OR to_regprocedure('public._job_pre_notice_farms(uuid)') IS NOT NULL
     OR to_regprocedure('public._job_pre_notice_fields(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'BEFORE_NOTICE_REVERSE: a new function is still there';
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270507020000' OR name = '20270507020000_before_spraying_notice_farms';
NOTIFY pgrst, 'reload schema';
COMMIT;
