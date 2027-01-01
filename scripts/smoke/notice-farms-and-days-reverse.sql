-- Undo of 20270507010000_notice_farms_and_days.sql. One transaction. Newest first: it refuses while any later migration is in the
-- ledger. The screens that ask for preview_job_post_notice go back to the earlier ones first, in the same step.
--
-- Puts back the notice body of 20270504130000 and takes the preview and the private list of farms away. Changes no row of the app's
-- data: notices already saved stay, and so do saved first answers (they carry two items the earlier body does not read).
-- Takes its own row out of the migration ledger.
-- caller-analysis: _record_job_post_notifications_replay_impl_20261015 :: same name, arguments and grants; only the record_job_post_notifications wrapper calls it.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_temp;

DO $reverse_preflight$
DECLARE v_names text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20270507010000' OR name = '20270507010000_notice_farms_and_days') THEN
    RAISE EXCEPTION 'NOTICE_FARMS_REVERSE: 20270507010000 is not in the ledger, so what came later is unknown';
  END IF;
  -- Anything later may count on what this file takes back. A row's version is its stamp, or on production the time it was applied.
  SELECT string_agg(COALESCE(l.name, 'version ' || l.version), ', ' ORDER BY l.version) INTO v_names
    FROM supabase_migrations.schema_migrations l, supabase_migrations.schema_migrations me
   WHERE (me.version = '20270507010000' OR me.name = '20270507010000_notice_farms_and_days')
     AND (l.version > me.version OR (l.name ~ '^[0-9]{14}_' AND l.name > '20270507010000_notice_farms_and_days'));
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'NOTICE_FARMS_REVERSE: later migrations are applied: %. Undo them first, newest first.', v_names;
  END IF;
  IF (SELECT count(*) FROM (VALUES
        ('public._job_post_notice_farms(uuid)', '082f55b3c43bfab6d4d35c4cfd23cb1f', 'postgres=X/postgres'),
        ('public.preview_job_post_notice(uuid)', '92c28842ac8c784edfdfad0d5e0a5c35', 'authenticated=X/postgres postgres=X/postgres'),
        ('public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', '5373adf2bcd1314c6b72ea40258c4b0c', 'postgres=X/postgres')) AS pin(sig, body_md5, grants)
      JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
     WHERE md5(replace(p.prosrc, chr(13), '')) = pin.body_md5 AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp']
       AND (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) = pin.grants) <> 3 THEN
    RAISE EXCEPTION 'NOTICE_FARMS_REVERSE: a function is not as 20270507010000 wrote it. Find out what changed it first.';
  END IF;
END
$reverse_preflight$;

CREATE OR REPLACE FUNCTION public._record_job_post_notifications_replay_impl_20261015(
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
  v_ended_unsprayed     boolean;
  v_sprayed_record_id   uuid;
  v_record_silent       boolean;
  v_record_unclear      boolean;
  v_recipient           record;
  v_qualifies           uuid[] := '{}';
  v_email               text;
  v_per_email_key       text;
  v_row_id              uuid;
  v_recipients          jsonb := '[]'::jsonb;
  v_sent_count          int := 0;
  v_failed_count        int := 0;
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
  SELECT j.customer_id, j.status, j.field_ended_unsprayed_at IS NOT NULL
    INTO v_primary_customer_id, v_job_status, v_ended_unsprayed
  FROM jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOB_NOT_FOUND: job % does not exist', p_job_id;
  END IF;

  -- LIFECYCLE GATE (bug-hunt B1): a POST-application notice only makes sense for a
  -- job whose work HAS happened — completed or invoiced. This gate now runs BEFORE the
  -- idempotency replay, so a retry after the job's status changed cannot re-drive a
  -- stale "application complete" notice on a job that is no longer completed/invoiced.
  IF v_job_status NOT IN ('completed', 'invoiced') THEN
    RAISE EXCEPTION 'JOB_NOT_POST_NOTIFIABLE: job % is % (post-notice requires completed or invoiced)', p_job_id, v_job_status;
  END IF;

  -- The filed acres may be the ones being corrected, so nobody is told until the correction is finished.
  IF EXISTS (SELECT 1 FROM application_records ar WHERE ar.source_type = 'job' AND ar.source_id = p_job_id AND ar.being_corrected) THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_BEING_CORRECTED: this job''s spray record is being corrected. Finish the correction, then send the notice. Nothing was sent.';
  END IF;

  -- idempotency: a key that already ran for THIS op gets its cached result, less any customer
  -- who does not qualify now (below) — ONLY reached once the lifecycle gate above has (re-)passed.
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'record_job_post_notifications');
  END IF;

  v_sprayed_record_id := _job_sprayed_record_20270418(p_job_id);
  -- No record of this job says what was sprayed per field: none was filed, or it has no field rows (see the header).
  v_record_silent := v_sprayed_record_id IS NULL AND NOT EXISTS (
    SELECT 1 FROM application_records ar
    LEFT JOIN application_record_fields arf ON arf.application_record_id = ar.id
    WHERE ar.source_type = 'job' AND ar.source_id = p_job_id
      AND (ar.job_applied_record_id IS NOT NULL OR arf.id IS NOT NULL));
  -- An older completion record like that does not say who was sprayed.
  v_record_unclear := v_record_silent AND NOT v_ended_unsprayed
    AND EXISTS (SELECT 1 FROM application_records ar WHERE ar.source_type = 'job' AND ar.source_id = p_job_id);

  -- Resolve the DISTINCT share customers with the SAME precedence the compliance
  -- resolver uses (get_job_billed_customers), as record_job_pre_notifications does, then
  -- keep those with acres sprayed on the filed spray record (20270504130000).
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
    -- What was sprayed. extra_customer_id: the customer stored on a field-work pass over a field added in the field.
    sprayed AS (
      SELECT DISTINCT arf.field_id,
             CASE WHEN pf.extra_field THEN COALESCE(pf.extra_added_under_customer_id, v_primary_customer_id) END AS extra_customer_id
      FROM application_records ar
      JOIN application_record_fields arf ON arf.application_record_id = ar.id AND arf.acres > 0
      LEFT JOIN job_applied_record_fields pf
        ON pf.application_record_id = ar.job_applied_record_id AND pf.field_id = arf.field_id
      WHERE ar.source_type = 'job' AND ar.source_id = p_job_id
        AND (v_sprayed_record_id IS NULL OR ar.id = v_sprayed_record_id)
    ),
    resolved AS (
      SELECT jfs.customer_id, jfs.field_id
      FROM job_field_shares jfs
      JOIN job_field_ids jfi ON jfi.field_id = jfs.field_id
      WHERE jfs.job_id = p_job_id AND jfs.customer_id IS NOT NULL

      UNION ALL

      SELECT fbd.customer_id, jfi.field_id
      FROM job_field_ids jfi
      JOIN field_billing_defaults fbd ON fbd.field_id = jfi.field_id
      WHERE jfi.field_id NOT IN (SELECT field_id FROM fields_with_share)
        AND fbd.customer_id IS NOT NULL

      UNION ALL

      SELECT v_primary_customer_id, jfi.field_id
      FROM job_field_ids jfi
      WHERE jfi.field_id NOT IN (SELECT field_id FROM fields_with_share)
        AND NOT EXISTS (
          SELECT 1 FROM field_billing_defaults fbd WHERE fbd.field_id = jfi.field_id
        )
        AND v_primary_customer_id IS NOT NULL

      UNION ALL

      -- No fields, so no acres per field to check.
      SELECT v_primary_customer_id, NULL::uuid
      WHERE NOT EXISTS (SELECT 1 FROM job_field_ids)
        AND v_primary_customer_id IS NOT NULL
        AND NOT v_ended_unsprayed
    )
    SELECT
      c.id AS customer_id,
      c.farm_name,
      c.email,
      (c.id = v_primary_customer_id) AS is_primary
    FROM (
      SELECT DISTINCT r.customer_id FROM resolved r
      WHERE v_record_unclear OR (r.field_id IS NULL AND v_record_silent)
         OR EXISTS (SELECT 1 FROM sprayed s WHERE s.extra_customer_id IS NULL AND s.field_id = r.field_id)
         OR EXISTS (SELECT 1 FROM sprayed s WHERE s.extra_customer_id = r.customer_id)
    ) d
    JOIN customers c ON c.id = d.customer_id
    ORDER BY (c.id = v_primary_customer_id) DESC, c.farm_name NULLS LAST
  LOOP
    v_qualifies := v_qualifies || v_recipient.customer_id;
    CONTINUE WHEN v_existing IS NOT NULL;  -- a retry logs nothing

    v_email := nullif(btrim(coalesce(v_recipient.email, '')), '');
    v_per_email_key := CASE
      WHEN v_email IS NULL OR p_idempotency_key IS NULL THEN NULL
      ELSE p_idempotency_key || ':' || v_recipient.customer_id::text
    END;

    INSERT INTO job_notifications
      (job_id, notification_type, customer_id, recipient_email, channel,
       subject, message, status, sent_at, sent_by, idempotency_key)
    VALUES
      (p_job_id, 'post', v_recipient.customer_id, v_email, 'email',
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

  IF v_existing IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(x.r ORDER BY x.ord), '[]'::jsonb),
           count(*) FILTER (WHERE (x.r->>'has_email')::boolean),
           count(*) FILTER (WHERE NOT (x.r->>'has_email')::boolean)
      INTO v_recipients, v_sent_count, v_failed_count
      FROM jsonb_array_elements(v_existing->'recipients') WITH ORDINALITY x(r, ord)
     WHERE (x.r->>'customer_id')::uuid = ANY (v_qualifies);
  END IF;

  IF jsonb_array_length(v_recipients) = 0 AND v_existing IS NOT NULL THEN
    RAISE EXCEPTION 'NO_RECIPIENTS: none of the growers in the first try has sprayed acres any more, so nothing more was sent. Send the notice again to tell any grower who does.';
  END IF;
  IF jsonb_array_length(v_recipients) = 0 THEN
    RAISE EXCEPTION 'NO_RECIPIENTS: no customer on this job had acres sprayed on its spray record. Nothing was sent.';
  END IF;
  IF v_existing IS NOT NULL THEN
    RETURN v_existing || jsonb_build_object('recipients_with_email', v_sent_count,
      'recipients_without_email', v_failed_count, 'recipients', v_recipients);
  END IF;

  INSERT INTO activity_feed
    (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES (
    'job_post_notification_sent',
    'Post-application notice recorded for ' || v_sent_count || ' recipient(s) with email'
      || CASE WHEN v_failed_count > 0
              THEN ' (' || v_failed_count || ' with no email on file)'
              ELSE '' END,
    v_actor, 'job', p_job_id,
    CASE WHEN v_primary_customer_id = ANY (v_qualifies) THEN v_primary_customer_id END
  );

  v_result := jsonb_build_object(
    'success', true,
    'recipients_with_email', v_sent_count,
    'recipients_without_email', v_failed_count,
    'recipients', v_recipients
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'record_job_post_notifications', v_result);
  END IF;

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public._record_job_post_notifications_replay_impl_20261015(uuid, text, text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
-- The words 20260628130000 gave it.
COMMENT ON FUNCTION public._record_job_post_notifications_replay_impl_20261015(uuid, text, text, uuid, text) IS
  'Field-app #41: records a per-recipient post-application notification log on a job '
  '(notification_type=post), resolving the job''s distinct share customers via the '
  'get_job_billed_customers precedence. Every row is recorded status=failed and only '
  'flips to sent via confirm_job_notification_sent after the outbound email succeeds. '
  'Lifecycle-gated to completed/invoiced. SECURITY DEFINER; admin/sales_rep only.';

DROP FUNCTION public.preview_job_post_notice(uuid);
DROP FUNCTION public._job_post_notice_farms(uuid);

DO $reverse_postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)')
         AND md5(replace(p.prosrc, chr(13), '')) = '4c29597638e9b1c1853974fa862c616e'
         AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp']
         AND p.proacl::text = '{postgres=X/postgres}') THEN
    RAISE EXCEPTION 'NOTICE_FARMS_REVERSE: the notice body was not put back as it was';
  END IF;
  IF to_regprocedure('public.preview_job_post_notice(uuid)') IS NOT NULL OR to_regprocedure('public._job_post_notice_farms(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'NOTICE_FARMS_REVERSE: a new function is still there';
  END IF;
END
$reverse_postflight$;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270507010000' OR name = '20270507010000_notice_farms_and_days';
NOTIFY pgrst, 'reload schema';
COMMIT;
