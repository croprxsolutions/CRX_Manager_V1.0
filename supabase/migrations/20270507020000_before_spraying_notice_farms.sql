-- ============================================================================
-- 20270507020000_before_spraying_notice_farms
-- The notice before spraying tells the farms responsible for the work still expected on the job.
-- ============================================================================
-- Contract: docs/plans/2026-12-29-before-spraying-notice-farms-CONTRACT.md.
--
-- WHY: the notice picks its farms from the split saved on the job, else today's Field Setup, else the job's customer, for every
--   planned field. On a tank-stock job billing uses the Field Setup split in force on the day of each pass, so the notice could
--   go to a farm that will not be billed and miss one that will. It also told farms whose fields are finished, and missed the
--   farm of a field the crew added with acres left. Nobody saw the list before sending.
--
-- WHAT:
--   1. _job_pre_notice_fields(job), private: the job's fields, and which of them still have work expected.
--      - Tank-stock job: the field-work screen's own count (get_field_job_work, 20270505070000) over planned fields and fields
--        with a kept pass. Still expected: planned less sprayed less closed acres are above 0; or the latest kept pass reports
--        acres left that were not closed since; or a planned field has no acres recorded; or two of the field's entries may be
--        the same pass (possible_double), so its count is not certain.
--      - Ordinary job: every planned field. Entries typed before completion never say a field is finished.
--      - One row without a field for each entry on a spot with no field linked: the acres it reported left (spot_acres). They are
--        added over all such entries, so they do not say how many spots there are.
--   2. _job_pre_notice_farms(job), private: the one place that decides who is told.
--      - Tank-stock job: everyone with a product or application share above 0 in the Field Setup split in force on the job's date,
--        or today once that has passed; else the field's owner.
--      - Ordinary job: the split saved on the job, else Field Setup now, else the field's owner.
--      - A job with no fields at all keeps its customer. A job whose fields are all finished has nobody to tell.
--   3. preview_job_pre_notice(job): the same list, read only, for the window before sending. Same sign-in, role and page rules as
--      sending. Farm names, the job's date and what the office should check; no address, share or amount.
--   4. _record_job_pre_notifications_replay_impl_20261015 (the body behind record_job_pre_notifications) takes its farms from 2,
--      and its answer also gives the job's date it used.
--
-- NOT CHANGED: the wrapper, signature, grants, role, actor, page and status checks, the retry key and its receipt, notices already
--   saved, the notice after spraying, bills, stock and spray records. A saved first answer comes back as it was stored, less a farm
--   that does not qualify now; when none is left it is refused as NO_RECIPIENTS_LEFT. No row is written by this file.
-- caller-analysis: _record_job_pre_notifications_replay_impl_20261015 :: only the record_job_pre_notifications wrapper; EXECUTE stays revoked from every API role
-- actor-binding-check: exempt (the new functions take no actor; the preview reads the caller from auth.uid())
--
-- NEEDS: 20270305190000 (split versions), 20270417120000 (field work), 20270505070000 (the field-work screen's count) and
--   20270506200000 (the page rule).
-- ORDER: after 20270507010000 and its screens, and with the screens that show this list, in the same step: this file, then the
--   screens at once. Never without them, on the live system or in the practice app: an old screen repeats a try that is refused for
--   good, does not say that a farm new on the list was left out of a repeated try, and writes its own date in the email.
-- APPLY: with the migration runner: one transaction, and the ledger row that the undo needs.
-- ROLLBACK: scripts/smoke/before-spraying-notice-farms-reverse.sql, after the screens that ask for the preview are back to the
--   earlier ones, in the same step.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE _before_notice_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text;
BEGIN
  IF (SELECT transaction_id FROM _before_notice_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'BEFORE_NOTICE_PREFLIGHT: run this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('_job_pre_notice_fields', '_job_pre_notice_farms', 'preview_job_pre_notice')) THEN
    RAISE EXCEPTION 'BEFORE_NOTICE_PREFLIGHT: this migration was already applied';
  END IF;
  -- The body replaced below, its wrapper, and what the new functions read.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_record_job_pre_notifications_replay_impl_20261015', 'public._record_job_pre_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', 'c1170f13c2eb180f6c9725ad1582e854', true, 'postgres=X/postgres'),
      ('record_job_pre_notifications', 'public.record_job_pre_notifications(uuid,text,text,uuid,text)', '61e21278b76e01d47415d731ab1a9cf3', true, 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
      ('_field_split_in_force_20270303', 'public._field_split_in_force_20270303(uuid,date)', 'f2e287f1e72817ac87b2586ce3860715', false, 'postgres=X/postgres'),
      ('_field_split_today_20270303', 'public._field_split_today_20270303()', 'a49b827f7fa6835cbea646342926fd0c', false, 'postgres=X/postgres'),
      ('_field_work_planned_acres', 'public._field_work_planned_acres(uuid,uuid)', '3301d1623b22a4d9176ece8a77503e01', false, 'postgres=X/postgres'),
      ('require_my_page', 'public.require_my_page(text[])', '8dd7d86a76ef1e548c925f8738e7b316', true, 'authenticated=X/postgres postgres=X/postgres'),
      ('my_page_is_on', 'public.my_page_is_on(text[])', 'e1e304c2fec55dfcc43d8b511fd4c6b1', true, 'authenticated=X/postgres postgres=X/postgres')
    ) AS pin(fn, sig, body_md5, secdef, grants)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR p.prosecdef IS DISTINCT FROM pin.secdef OR p.proowner <> 'postgres'::regrole
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) IS DISTINCT FROM pin.grants
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'BEFORE_NOTICE_PREFLIGHT: not as reviewed (body, owner, settings or grants): %', v_names;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. The job's fields, and which still have work expected.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public._job_pre_notice_fields(p_job_id uuid)
RETURNS TABLE(field_id uuid, field_name text, expected boolean, possible_double boolean, spot_acres numeric)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH job AS (
    SELECT j.id, j.stock_path = 'batch' AS tank FROM public.jobs j WHERE j.id = p_job_id
  ), kept AS MATERIALIZED (
    SELECT r.id, rf.field_id, rf.applied_acres, rf.acres_left, r.start_at, r.updated_at, r.review_decision IS NULL AS undecided,
           COALESCE(r.spray_date, r.application_date) AS day
      FROM job j
      JOIN public.job_applied_records r ON r.job_id = j.id AND r.review_decision IS DISTINCT FROM 'removed'
      JOIN public.job_applied_record_fields rf ON rf.application_record_id = r.id
     WHERE j.tank
  ), latest AS (
    SELECT DISTINCT ON (k.field_id) k.field_id, COALESCE(k.acres_left, 0) AS acres_left, k.updated_at
      FROM kept k WHERE k.field_id IS NOT NULL
     ORDER BY k.field_id, k.start_at DESC NULLS LAST, k.id DESC
  ), scope AS (
    SELECT s.field_id, bool_or(s.planned) AS planned
      FROM (SELECT jf.field_id, true AS planned FROM job j JOIN public.job_fields jf ON jf.job_id = j.id
            UNION ALL SELECT k.field_id, false FROM kept k WHERE k.field_id IS NOT NULL) s
     GROUP BY s.field_id
  ), counted AS (
    SELECT s.field_id, f.field_name, s.planned, COALESCE(l.acres_left, 0) AS reported_left,
           CASE WHEN s.planned THEN COALESCE(public._field_work_planned_acres(p_job_id, s.field_id), 0) ELSE 0 END AS planned_acres,
           COALESCE((SELECT sum(k.applied_acres) FROM kept k WHERE k.field_id = s.field_id), 0) AS sprayed_acres,
           -- A closure settles the planned acres unless a later save of the latest pass reports acres left.
           COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c
              WHERE c.job_id = p_job_id AND c.field_id = s.field_id AND NOT COALESCE(l.acres_left > 0 AND l.updated_at >= c.closed_at, false)
              ORDER BY c.closed_at DESC, c.id DESC LIMIT 1), 0) AS closed_acres,
           -- It settles the acres that pass reported only when it came after it.
           COALESCE((SELECT c.acres_closed FROM public.field_job_acre_closures c
              WHERE c.job_id = p_job_id AND c.field_id = s.field_id AND c.closed_at > l.updated_at
              ORDER BY c.closed_at DESC, c.id DESC LIMIT 1), 0) AS closed_since,
           EXISTS (SELECT 1 FROM kept k JOIN kept o ON o.field_id = k.field_id AND o.id <> k.id AND o.day = k.day
              WHERE k.field_id = s.field_id AND k.undecided AND k.applied_acres > 0 AND o.applied_acres > 0) AS possible_double
      FROM scope s JOIN public.fields f ON f.id = s.field_id LEFT JOIN latest l ON l.field_id = s.field_id
  )
  SELECT c.field_id, c.field_name::text,
         NOT (SELECT j.tank FROM job j)
           OR (c.planned AND c.planned_acres <= 0)
           OR c.planned_acres - c.sprayed_acres - c.closed_acres > 0
           OR c.reported_left > c.closed_since
           OR c.possible_double,
         c.possible_double, NULL::numeric
    FROM counted c
  UNION ALL
  SELECT NULL::uuid, NULL::text, false, false, k.acres_left FROM kept k WHERE k.field_id IS NULL AND k.acres_left > 0
$function$;
COMMENT ON FUNCTION public._job_pre_notice_fields(uuid) IS
  'Private. The job''s fields and whether work is still expected on each, by the field-work screen''s own count on a tank-stock job. Each row without a field is one entry on a spot with no field linked, with the acres it reported left.';
REVOKE ALL ON FUNCTION public._job_pre_notice_fields(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Who is told.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public._job_pre_notice_farms(p_job_id uuid)
RETURNS TABLE(customer_id uuid, farm_name text, email text, account_number text, is_primary boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
#variable_conflict use_column
DECLARE
  v_customer uuid;
  v_status   text;
  v_tank     boolean;
  v_day      date;
BEGIN
  SELECT j.customer_id, j.status, j.stock_path = 'batch', GREATEST(j.job_date, public._field_split_today_20270303())
    INTO v_customer, v_status, v_tank, v_day
    FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOB_NOT_FOUND: job % does not exist', p_job_id;
  END IF;
  IF v_status NOT IN ('scheduled', 'in_progress') THEN
    RAISE EXCEPTION 'JOB_NOT_PRE_NOTIFIABLE: job % is % (pre-notice requires scheduled or in_progress)', p_job_id, v_status;
  END IF;

  RETURN QUERY
  WITH on_job AS MATERIALIZED (
    SELECT n.field_id, n.expected FROM public._job_pre_notice_fields(p_job_id) n WHERE n.field_id IS NOT NULL
  ), need AS (
    SELECT o.field_id FROM on_job o WHERE o.expected
  ), split AS (
    -- Tank-stock: the split in force on the day. The office can pick the job's own split only after closing.
    SELECT n.field_id, p.customer_id FROM need n
      JOIN public.field_billing_split_payers p ON p.version_id = public._field_split_in_force_20270303(n.field_id, v_day)
     WHERE v_tank AND (p.product_share_micro_pct > 0 OR p.application_share_micro_pct > 0)
    UNION
    SELECT n.field_id, s.customer_id FROM need n
      JOIN public.job_field_shares s ON s.job_id = p_job_id AND s.field_id = n.field_id
     WHERE NOT v_tank
    UNION
    SELECT n.field_id, d.customer_id FROM need n JOIN public.field_billing_defaults d ON d.field_id = n.field_id
     WHERE NOT v_tank AND NOT EXISTS (SELECT 1 FROM public.job_field_shares x WHERE x.job_id = p_job_id AND x.field_id = n.field_id)
  ), payer AS (
    SELECT s.customer_id FROM split s
    UNION
    SELECT f.customer_id FROM need n JOIN public.fields f ON f.id = n.field_id
     WHERE NOT EXISTS (SELECT 1 FROM split s WHERE s.field_id = n.field_id)
    UNION
    SELECT v_customer WHERE NOT EXISTS (SELECT 1 FROM on_job)
  )
  SELECT c.id, c.farm_name::text, nullif(btrim(c.email), '')::text, c.account_number::text, c.id IS NOT DISTINCT FROM v_customer
    FROM payer p JOIN public.customers c ON c.id = p.customer_id;
END;
$function$;
COMMENT ON FUNCTION public._job_pre_notice_farms(uuid) IS
  'Private. The farms told before spraying, one row each: who is responsible for the work still expected on the job, or the job''s customer when it has no fields.';
REVOKE ALL ON FUNCTION public._job_pre_notice_farms(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. The same list, before sending.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.preview_job_pre_notice(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_farms      jsonb;
  v_split_only jsonb;
  v_result     jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  PERFORM public.require_my_page(ARRAY['jobs']);

  -- split_only: on a tank-stock job, a farm on the job's own split for a field with work expected that is not told.
  -- An account number only where two farms, on either list, share a name.
  WITH told AS MATERIALIZED (
    SELECT t.* FROM public._job_pre_notice_farms(p_job_id) t
  ), split_only AS (
    SELECT DISTINCT s.customer_id
      FROM public._job_pre_notice_fields(p_job_id) n
      JOIN public.job_field_shares s ON s.job_id = p_job_id AND s.field_id = n.field_id
      JOIN public.jobs j ON j.id = p_job_id AND j.stock_path = 'batch'
     WHERE n.expected AND NOT EXISTS (SELECT 1 FROM told t WHERE t.customer_id = s.customer_id)
  ), named AS (
    SELECT l.*, count(*) OVER (PARTITION BY lower(btrim(regexp_replace(l.farm_name, '\s+', ' ', 'g')))) AS same_name
      FROM (SELECT t.customer_id, t.farm_name, t.account_number, t.email IS NOT NULL AS has_email, t.is_primary, true AS is_told FROM told t
            UNION ALL
            SELECT c.id, c.farm_name::text, c.account_number::text, NULL::boolean, false, false
              FROM split_only o JOIN public.customers c ON c.id = o.customer_id) l
  )
  SELECT jsonb_agg(jsonb_build_object('customer_id', n.customer_id, 'farm_name', n.farm_name,
             'account_number', CASE WHEN n.same_name > 1 THEN n.account_number END, 'has_email', n.has_email)
             ORDER BY n.is_primary DESC, n.farm_name, n.customer_id) FILTER (WHERE n.is_told),
         jsonb_agg(jsonb_build_object('customer_id', n.customer_id, 'farm_name', n.farm_name,
             'account_number', CASE WHEN n.same_name > 1 THEN n.account_number END)
             ORDER BY n.farm_name, n.customer_id) FILTER (WHERE NOT n.is_told)
    INTO v_farms, v_split_only
    FROM named n;

  -- A possible double entry is named by its field, with the field's farm where two fields on this job share that name.
  SELECT jsonb_build_object('job_id', p_job_id, 'job_date', j.job_date, 'marked_done', j.field_work_done_at IS NOT NULL,
           'no_fields', x.no_fields, 'double_entry_fields', x.doubles, 'unlinked_acres', x.spots,
           'farms', COALESCE(v_farms, '[]'::jsonb), 'split_only_farms', COALESCE(v_split_only, '[]'::jsonb))
    INTO v_result
    FROM public.jobs j
    CROSS JOIN (SELECT count(n.field_id) = 0 AS no_fields, trim_scale(COALESCE(sum(n.spot_acres), 0)) AS spots,
                       COALESCE(jsonb_agg(n.label ORDER BY n.label, n.field_id) FILTER (WHERE n.possible_double), '[]'::jsonb) AS doubles
                  FROM (SELECT t.*, t.field_name || CASE WHEN count(*) OVER (PARTITION BY lower(btrim(regexp_replace(t.field_name, '\s+', ' ', 'g')))) > 1
                                                         THEN ' (' || btrim(c.farm_name) || ')' ELSE '' END AS label
                          FROM public._job_pre_notice_fields(p_job_id) t
                          LEFT JOIN public.fields f ON f.id = t.field_id LEFT JOIN public.customers c ON c.id = f.customer_id) n) x
   WHERE j.id = p_job_id;
  RETURN v_result;
END;
$function$;
COMMENT ON FUNCTION public.preview_job_pre_notice(uuid) IS
  'Who the notice before spraying would tell now, the job''s date, and what the office should check first. Read only. Active admin or sales rep with Job Schedule.';
REVOKE ALL ON FUNCTION public.preview_job_pre_notice(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_job_pre_notice(uuid) TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Saving the notice: the same body, with its farms from 2.
-- ---------------------------------------------------------------------------------------------------------------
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
  v_recipient           record;
  v_qualifies           uuid[] := '{}';
  v_primary_told        uuid;
  v_job_date            date;
  v_spots               numeric;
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

  -- idempotency: a key that already ran for THIS op gets its cached result, less any farm that does not qualify now (below).
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'record_job_pre_notifications');
  END IF;

  -- Who is told now, and the job's date, read together. On a retry too this refuses a missing job and one that is no longer
  -- scheduled or in progress, so a retry after the job changed cannot re-drive a stale "upcoming application" notice.
  FOR v_recipient IN
    SELECT f.*, (SELECT j.job_date FROM jobs j WHERE j.id = p_job_id) AS job_date
      FROM public._job_pre_notice_farms(p_job_id) f ORDER BY f.is_primary DESC, f.farm_name, f.customer_id
  LOOP
    v_qualifies := v_qualifies || v_recipient.customer_id;
    v_job_date := v_recipient.job_date;
    IF v_recipient.is_primary THEN v_primary_told := v_recipient.customer_id; END IF;
    CONTINUE WHEN v_existing IS NOT NULL;  -- a retry logs nothing

    v_per_email_key := CASE
      WHEN v_recipient.email IS NULL OR p_idempotency_key IS NULL THEN NULL
      ELSE p_idempotency_key || ':' || v_recipient.customer_id::text
    END;

    INSERT INTO job_notifications
      (job_id, notification_type, customer_id, recipient_email, channel,
       subject, message, status, sent_at, sent_by, idempotency_key)
    VALUES
      (p_job_id, 'pre', v_recipient.customer_id, v_recipient.email, 'email',
       p_subject, p_message, 'failed', NULL, v_actor, v_per_email_key)
    RETURNING id INTO v_row_id;

    IF v_recipient.email IS NULL THEN
      v_failed_count := v_failed_count + 1;
    ELSE
      v_sent_count := v_sent_count + 1;
    END IF;

    v_recipients := v_recipients || jsonb_build_object(
      'notification_id', v_row_id,
      'customer_id', v_recipient.customer_id,
      'farm_name',   v_recipient.farm_name,
      'email',       v_recipient.email,
      'has_email',   (v_recipient.email IS NOT NULL),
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
    IF jsonb_array_length(v_recipients) = 0 THEN
      RAISE EXCEPTION 'NO_RECIPIENTS_LEFT: none of the farms in the first try is still on this job''s list, so nothing more was sent. Send the notice again to tell the farms that are.';
    END IF;
    RETURN v_existing || jsonb_build_object('recipients_with_email', v_sent_count,
      'recipients_without_email', v_failed_count, 'recipients', v_recipients);
  END IF;

  IF jsonb_array_length(v_recipients) = 0 THEN
    SELECT trim_scale(sum(n.spot_acres)) INTO v_spots FROM public._job_pre_notice_fields(p_job_id) n;
    IF v_spots > 0 THEN
      RAISE EXCEPTION 'NO_RECIPIENTS: The crew reported % acres left, added over all entries on spots with no field linked. Link the fields in Field work review to tell their farms. Nothing was sent.', v_spots;
    END IF;
    RAISE EXCEPTION 'NO_RECIPIENTS: No field on this job has acres left to spray. Nothing was sent.';
  END IF;

  INSERT INTO activity_feed
    (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES (
    'job_pre_notification_sent',
    'Pre-application notice recorded for ' || v_sent_count || ' recipient(s) with email'
      || CASE WHEN v_failed_count > 0
              THEN ' (' || v_failed_count || ' with no email on file)'
              ELSE '' END,
    v_actor, 'job', p_job_id, v_primary_told
  );

  v_result := jsonb_build_object(
    'success', true,
    'job_date', v_job_date,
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
-- Restated: the browser reaches this body only through the wrapper.
REVOKE ALL ON FUNCTION public._record_job_pre_notifications_replay_impl_20261015(uuid, text, text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION public._record_job_pre_notifications_replay_impl_20261015(uuid, text, text, uuid, text) IS
  'Private body of record_job_pre_notifications. Saves one notice per farm that _job_pre_notice_farms names, each as failed; confirm_job_notification_sent marks it sent after its email went out. Scheduled or in-progress jobs only; admin or sales rep.';

-- Default privileges can give a new function to a login the lines above do not name (a reporting login): it loses it here.
DO $new_function_grants$
DECLARE v_grant record;
BEGIN
  FOR v_grant IN SELECT DISTINCT p.oid::regprocedure AS fn, a.grantee::regrole AS login
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid IN ('public._job_pre_notice_fields(uuid)'::regprocedure,
         'public._job_pre_notice_farms(uuid)'::regprocedure,
         'public.preview_job_pre_notice(uuid)'::regprocedure)
       AND a.grantee NOT IN (0, p.proowner)
       AND NOT (p.proname = 'preview_job_pre_notice' AND a.grantee = 'authenticated'::regrole) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', v_grant.fn, v_grant.login);
  END LOOP;
END
$new_function_grants$;

DO $postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_job_pre_notice_fields', 'public._job_pre_notice_fields(uuid)', '0a999ed2995d40100b880873c22c5923', 's', 'postgres=X/postgres'),
      ('_job_pre_notice_farms', 'public._job_pre_notice_farms(uuid)', 'bcce9d0188e640dba2e169485fdbae3b', 's', 'postgres=X/postgres'),
      ('preview_job_pre_notice', 'public.preview_job_pre_notice(uuid)', 'c2bed58943525fb1b069d1f7063978f2', 's', 'authenticated=X/postgres postgres=X/postgres'),
      ('_record_job_pre_notifications_replay_impl_20261015', 'public._record_job_pre_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', 'b7ad6d6b7cd973d66e6f7ecffe5c5e4c', 'v', 'postgres=X/postgres'),
      ('record_job_pre_notifications', 'public.record_job_pre_notifications(uuid,text,text,uuid,text)', '61e21278b76e01d47415d731ab1a9cf3', 'v', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres')
    ) AS pin(fn, sig, body_md5, volatility, grants)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR NOT p.prosecdef OR p.provolatile <> pin.volatility::"char" OR p.proowner <> 'postgres'::regrole
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) IS DISTINCT FROM pin.grants
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'BEFORE_NOTICE_POSTFLIGHT: a function has the wrong body, mode, owner, settings or grants: %', v_names;
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';
