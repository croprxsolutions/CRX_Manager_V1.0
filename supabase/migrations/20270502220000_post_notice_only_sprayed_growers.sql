-- ============================================================================
-- 20270502220000_post_notice_only_sprayed_growers
-- The notice after spraying goes only to customers who had acres sprayed (#3269, review round 6).
-- ============================================================================
-- Contract: docs/plans/2026-12-23-office-complete-sprayed-acres-CONTRACT.md.
--
-- WHY: record_job_post_notifications picks its customers from the job's fields and payers and never looks at the spray
--   record. When one grower's fields were all filed at 0 acres, that grower was still told their field was sprayed. A
--   field-work job ended unsprayed offered the same notice to everyone on it.
--
-- WHAT: one function body, public._record_job_post_notifications_replay_impl_20261015 (the body behind the wrapper;
--   newest text 20260701210000, renamed by 20261123110000). It finds the job's customers exactly as before, then keeps
--   a customer only when a field that customer was found on has more than 0 acres on the job's filed spray record:
--     - the record that kept the sprayed acres (_job_sprayed_record_20270418), the one billing reads;
--     - without one, every record filed for the job: one per pass on a field-work job, or an older completion record.
--   An older completion record with no field rows (completions before 20260430150000 filed none) does not say who was
--   sprayed: every customer on the job is told, as before. A field row at 0 counts as not sprayed on any record. A blank
--   plan was filed as 0 too, but a completion made today with 0 typed and no plan is stored in exactly the same way.
--   Acres of a field-work pass on a field added in the field (extra_field) count for the customer stored on that pass.
--   A job with no fields keeps its customer as before, because it has no acres per field, unless it was ended unsprayed or
--   its spray records do list fields (fields taken off the job later, or added in the field): then those records decide.
--   It only removes customers: nobody is told who was not told before.
--   While a correction is open on the job's spray record (being_corrected, set from its Start to its Finish) nobody is told and
--   nothing is saved: the acres may be the ones being corrected. The spray report refuses the same way.
--   A retry with a key already used returns the first answer without the customers who do not qualify now; it logs nothing.
--   When nobody is left it raises NO_RECIPIENTS, as it already did for a job with no customer, and saves nothing. On a retry it
--   says that of the customers in the first answer, because others may qualify now.
--   The activity line names the job's customer only when that customer is among those told.
--
-- NOT CHANGED: signature, grants, role and actor checks, the status check, the retry key and its receipt, the returned
--   shape, notices already sent or logged, and the notice sent before spraying.
-- caller-analysis: _record_job_post_notifications_replay_impl_20261015 :: only the record_job_post_notifications wrapper; EXECUTE stays revoked from every API role
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- ROLLBACK: scripts/smoke/post-notice-only-sprayed-growers-reverse.sql puts the earlier body back. No row is touched.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE post_notice_sprayed_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  -- Statement by statement (autocommit) the marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.post_notice_sprayed_tx') IS NULL THEN
    RAISE EXCEPTION 'POST_NOTICE_SPRAYED_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.post_notice_sprayed_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'POST_NOTICE_SPRAYED_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  -- The body replaced below, and the helper it now reads.
  SELECT string_agg(e.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', '7249113fd8b48cab67f5c42a4e0486dd', true, '{postgres=X/postgres}'),
      ('public._job_sprayed_record_20270418(uuid)', 'b1576877acbff5e2de4d9d14843f0a43', false, '{postgres=X/postgres}')
    ) AS e(sig, body_md5, secdef, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(e.sig)
   WHERE p.oid IS NULL
      OR md5(replace(p.prosrc, chr(13), '')) <> e.body_md5
      OR pg_get_userbyid(p.proowner) <> 'postgres' OR p.prosecdef IS DISTINCT FROM e.secdef
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR p.proacl::text IS DISTINCT FROM e.acl;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'POST_NOTICE_SPRAYED_PREFLIGHT: not the reviewed body, owner, search_path or grants: %', v_bad;
  END IF;
END
$preflight$;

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
  -- keep those with acres sprayed on the filed spray record (20270502220000).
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
-- Restated: the browser reaches this body only through the wrapper.
REVOKE ALL ON FUNCTION public._record_job_post_notifications_replay_impl_20261015(uuid, text, text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)')
         AND md5(replace(p.prosrc, chr(13), '')) = 'd5de2b9d8dae15d66eb634f84497141c'
         AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prosecdef
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']
         AND p.proacl::text = '{postgres=X/postgres}') THEN
    RAISE EXCEPTION 'POST_NOTICE_SPRAYED_POSTFLIGHT: the notice function has the wrong body, owner, mode, search_path or grants';
  END IF;
  IF (SELECT count(*) FROM pg_proc
       WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('record_job_post_notifications', '_record_job_post_notifications_replay_impl_20261015')) <> 2 THEN
    RAISE EXCEPTION 'POST_NOTICE_SPRAYED_POSTFLIGHT: an extra copy of the notice function exists';
  END IF;
  IF has_function_privilege('anon', 'public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.record_job_post_notifications(uuid,text,text,uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.record_job_post_notifications(uuid,text,text,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'POST_NOTICE_SPRAYED_POSTFLIGHT: who may call the notice functions changed';
  END IF;
END
$postflight$;
