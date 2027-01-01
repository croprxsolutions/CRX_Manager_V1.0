-- ============================================================================
-- 20270506210000_notice_farms_and_days
-- The notice after spraying is for the farms that were set to pay for the acres sprayed, each with its own last spray day.
-- ============================================================================
-- Contract: docs/plans/2026-12-29-notice-farms-and-days-CONTRACT.md.
--
-- WHY: the notice picks its farms from the split saved on the job, else today's Field Setup, else the job's customer. On a
--   tank-stock job billing uses the split in force on the day each pass was sprayed, so the notice could go to a farm that is
--   not billed and miss one that is. Every farm was also given the whole job's last day.
--
-- WHAT:
--   1. _job_post_notice_farms(job), private: the one place that decides who is told, and which day each farm sees.
--      - Tank-stock job: _field_job_pass_payers, billing's own answer for every kept pass above 0 acres. A farm's day is the
--        last of its own passes. A field is in field_ids only when the farm pays on every kept pass of that field. No kept pass:
--        nobody is told.
--      - Ordinary job: each field above 0 acres on the filed spray record, also one that later left the job: the split saved on
--        the job, else Field Setup now, else the field's owner, else the job's customer. The first three steps are Split Billing's
--        (resolve_line_split_vector); the last is a safety net. The day is the record's.
--      - Ordinary job, older completion record with no field rows: it does not say what was sprayed, so every field on the job, in
--        the same order. An ordinary job with no fields, and no record that lists any, keeps its customer unless it was ended unsprayed.
--      - With no day on record: the day the job was started, else the job's date. day_source says which.
--   2. preview_job_post_notice(job): the same list, read only, for the window before sending. Same sign-in, role and page rules as
--      sending. Farm names and days; no address, amount, field or invoice.
--   3. _record_job_post_notifications_replay_impl_20261015 (the body behind record_job_post_notifications) takes its farms from 1,
--      and its answer also gives each farm's spray_day and field_ids.
--   Invoices are not read: voiding, sending back or billing again does not change who was sprayed.
--
-- NOT CHANGED: the wrapper, signature, grants, role, actor, page and status checks, the retry key and its receipt, refusal codes
--   and words, notices already saved, the notice before spraying, bills, stock, commissions and spray records. A saved first answer
--   comes back as it was stored, less a farm that does not qualify now, and less any field the farm does not pay for now. Nothing is
--   added: a field that came to the farm meanwhile may have been sprayed on another day than the stored one. No row is written by
--   this file.
-- caller-analysis: _record_job_post_notifications_replay_impl_20261015 :: only the record_job_post_notifications wrapper; EXECUTE stays revoked from every API role
-- actor-binding-check: exempt (the new functions take no actor; the preview reads the caller from auth.uid())
--
-- NEEDS: 20270505030000 (who pays each pass), 20270504130000 (the body replaced here) and 20270506200000 (the page rule).
-- ORDER: with the screens that show the list, in the same step: this file, then the screens at once. Never without them, on the live
--   system or in the practice app: an old screen would give a farm that is told only now the whole job's last day, not its own.
-- APPLY: with the migration runner: one transaction, and the ledger row that the undo needs.
-- ROLLBACK: scripts/smoke/notice-farms-and-days-reverse.sql, after the screens that ask for the preview are back to the earlier ones,
--   in the same step.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE _notice_farms_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text;
BEGIN
  IF (SELECT transaction_id FROM _notice_farms_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'NOTICE_FARMS_PREFLIGHT: run this file as one transaction';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('_job_post_notice_farms', 'preview_job_post_notice')) THEN
    RAISE EXCEPTION 'NOTICE_FARMS_PREFLIGHT: this migration was already applied';
  END IF;
  -- The body replaced below, its wrapper, and every function that decides what the new ones answer.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_record_job_post_notifications_replay_impl_20261015', 'public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', '4c29597638e9b1c1853974fa862c616e', true, 'postgres=X/postgres'),
      ('record_job_post_notifications', 'public.record_job_post_notifications(uuid,text,text,uuid,text)', '66a2406dedbcbf315cb36f9982f9188c', true, 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres'),
      ('_field_job_pass_payers', 'public._field_job_pass_payers(uuid,uuid)', '3210d1a81b8fd87650889524a0b195ec', true, 'postgres=X/postgres'),
      ('_field_job_payer_options', 'public._field_job_payer_options(uuid)', 'e94a0fd2b128fed0f1d87addb1269687', true, 'postgres=X/postgres'),
      ('_field_job_setup_payers', 'public._field_job_setup_payers(uuid)', '7d49e116940d404a8f8af8215d58dab5', true, 'postgres=X/postgres'),
      ('_field_job_split_picks', 'public._field_job_split_picks(uuid)', 'fdf102c0048769a76e257b64b78f6386', true, 'postgres=X/postgres'),
      ('_field_split_in_force_20270303', 'public._field_split_in_force_20270303(uuid,date)', 'f2e287f1e72817ac87b2586ce3860715', false, 'postgres=X/postgres'),
      ('_field_job_open_correction', 'public._field_job_open_correction(uuid)', 'e433267f8e9e0a93a8dfed979c795a3d', true, 'postgres=X/postgres'),
      ('_job_sprayed_record_20270418', 'public._job_sprayed_record_20270418(uuid)', 'b1576877acbff5e2de4d9d14843f0a43', false, 'postgres=X/postgres'),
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
    RAISE EXCEPTION 'NOTICE_FARMS_PREFLIGHT: not as reviewed (body, owner, settings or grants): %', v_names;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Who is told, and each farm's day.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public._job_post_notice_farms(p_job_id uuid)
RETURNS TABLE(customer_id uuid, farm_name text, email text, account_number text, is_primary boolean,
  spray_day date, day_source text, field_ids uuid[])
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
#variable_conflict use_column
DECLARE
  v_customer        uuid;
  v_status          text;
  v_stock_path      text;
  v_job_date        date;
  v_ended_unsprayed boolean;
  v_record          uuid;
  v_silent          boolean;
  v_unclear         boolean;
  v_day             date;
  v_source          text := 'spray_record';
BEGIN
  SELECT j.customer_id, j.status, j.stock_path, j.job_date, j.field_ended_unsprayed_at IS NOT NULL
    INTO v_customer, v_status, v_stock_path, v_job_date, v_ended_unsprayed
    FROM public.jobs j WHERE j.id = p_job_id AND j.deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'JOB_NOT_FOUND: job % does not exist', p_job_id;
  END IF;
  IF v_status NOT IN ('completed', 'invoiced') THEN
    RAISE EXCEPTION 'JOB_NOT_POST_NOTIFIABLE: job % is % (post-notice requires completed or invoiced)', p_job_id, v_status;
  END IF;
  -- The acres may be the ones being corrected, so nobody is told until the correction is finished. A job whose last pass was
  -- removed by an earlier correction has no filed record left to carry the mark, so the correction itself is asked too.
  IF EXISTS (SELECT 1 FROM public.application_records ar WHERE ar.source_type = 'job' AND ar.source_id = p_job_id AND ar.being_corrected)
     OR public._field_job_open_correction(p_job_id) IS NOT NULL THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_BEING_CORRECTED: this job''s spray record is being corrected. Finish the correction, then send the notice. Nothing was sent.';
  END IF;

  IF v_stock_path = 'batch' THEN
    RETURN QUERY
    WITH pay AS MATERIALIZED (
      SELECT p.record_field_id, p.field_id, p.spray_day, p.customer_id FROM public._field_job_pass_payers(p_job_id) p
    ), passes AS (
      SELECT p.field_id, count(DISTINCT p.record_field_id) AS n FROM pay p GROUP BY p.field_id
    ), farm AS (
      SELECT p.customer_id, max(p.spray_day) AS last_day FROM pay p GROUP BY p.customer_id
    ), always AS (
      SELECT p.customer_id, p.field_id FROM pay p JOIN passes s ON s.field_id = p.field_id
       GROUP BY p.customer_id, p.field_id, s.n HAVING count(DISTINCT p.record_field_id) = s.n
    )
    SELECT c.id, c.farm_name::text, nullif(btrim(c.email), '')::text, c.account_number::text, c.id IS NOT DISTINCT FROM v_customer,
           f.last_day, 'spray_record'::text,
           ARRAY(SELECT a.field_id FROM always a WHERE a.customer_id = c.id ORDER BY a.field_id)
      FROM farm f JOIN public.customers c ON c.id = f.customer_id;
    RETURN;
  END IF;

  -- The completion record that kept the sprayed acres, the one billing reads; without one, every record filed for the job.
  v_record := public._job_sprayed_record_20270418(p_job_id);
  -- No record of this job says what was sprayed per field: none was filed, or it has no field rows.
  v_silent := v_record IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.application_records ar
    LEFT JOIN public.application_record_fields arf ON arf.application_record_id = ar.id
    WHERE ar.source_type = 'job' AND ar.source_id = p_job_id AND (ar.job_applied_record_id IS NOT NULL OR arf.id IS NOT NULL));
  -- An older completion record like that does not say who was sprayed.
  v_unclear := v_silent AND NOT v_ended_unsprayed
    AND EXISTS (SELECT 1 FROM public.application_records ar WHERE ar.source_type = 'job' AND ar.source_id = p_job_id);

  SELECT ar.application_date INTO v_day FROM public.application_records ar
   WHERE ar.source_type = 'job' AND ar.source_id = p_job_id AND (v_record IS NULL OR ar.id = v_record)
   ORDER BY ar.job_applied_record_id IS NOT NULL, ar.created_at, ar.id LIMIT 1;
  IF v_day IS NULL THEN
    SELECT (max(i.actual_start_time) AT TIME ZONE 'America/Chicago')::date INTO v_day FROM public.job_applied_info i WHERE i.job_id = p_job_id;
    v_source := 'job_start';
  END IF;
  IF v_day IS NULL THEN
    v_day := v_job_date;
    v_source := 'job_date';
  END IF;

  RETURN QUERY
  WITH sprayed AS (
    SELECT arf.field_id FROM public.application_records ar
      JOIN public.application_record_fields arf ON arf.application_record_id = ar.id AND arf.acres > 0
     WHERE ar.source_type = 'job' AND ar.source_id = p_job_id AND (v_record IS NULL OR ar.id = v_record)
    UNION
    SELECT jf.field_id FROM public.job_fields jf WHERE v_unclear AND jf.job_id = p_job_id AND jf.field_id IS NOT NULL
  ), payer AS (
    SELECT s.field_id, jfs.customer_id FROM sprayed s
      JOIN public.job_field_shares jfs ON jfs.job_id = p_job_id AND jfs.field_id = s.field_id
    UNION
    SELECT s.field_id, d.customer_id FROM sprayed s
      JOIN public.field_billing_defaults d ON d.field_id = s.field_id
     WHERE NOT EXISTS (SELECT 1 FROM public.job_field_shares x WHERE x.job_id = p_job_id AND x.field_id = s.field_id)
    UNION
    SELECT s.field_id, COALESCE(f.customer_id, v_customer) FROM sprayed s LEFT JOIN public.fields f ON f.id = s.field_id
     WHERE NOT EXISTS (SELECT 1 FROM public.job_field_shares x WHERE x.job_id = p_job_id AND x.field_id = s.field_id)
       AND NOT EXISTS (SELECT 1 FROM public.field_billing_defaults d WHERE d.field_id = s.field_id)
    UNION
    -- No fields, so no acres per field to check.
    SELECT NULL::uuid, v_customer
     WHERE v_silent AND NOT v_ended_unsprayed
       AND NOT EXISTS (SELECT 1 FROM public.job_fields jf WHERE jf.job_id = p_job_id AND jf.field_id IS NOT NULL)
  )
  SELECT c.id, c.farm_name::text, nullif(btrim(c.email), '')::text, c.account_number::text, c.id IS NOT DISTINCT FROM v_customer,
         v_day, v_source,
         CASE WHEN NOT v_silent THEN f.fields END
    FROM (SELECT p.customer_id, array_agg(p.field_id ORDER BY p.field_id) AS fields FROM payer p GROUP BY p.customer_id) f
    JOIN public.customers c ON c.id = f.customer_id;
END;
$function$;
COMMENT ON FUNCTION public._job_post_notice_farms(uuid) IS
  'Private. The farms told after spraying, one row each: who was set to pay for acres sprayed, the last day of their own passes, and the fields they pay on in every pass. field_ids is null when the record does not say what was sprayed.';
REVOKE ALL ON FUNCTION public._job_post_notice_farms(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. The same list, before sending.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.preview_job_post_notice(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_farms jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  PERFORM public.require_my_page(ARRAY['jobs', 'field-invoices']);
  -- An account number only where two farms on this list share a name.
  SELECT jsonb_agg(jsonb_build_object('customer_id', f.customer_id, 'farm_name', f.farm_name,
           'account_number', CASE WHEN f.same_name > 1 THEN f.account_number END,
           'spray_day', f.spray_day, 'day_source', f.day_source, 'has_email', f.email IS NOT NULL,
           'field_ids', to_jsonb(f.field_ids))
           ORDER BY f.is_primary DESC, f.farm_name, f.customer_id)
    INTO v_farms
    FROM (SELECT t.*, count(*) OVER (PARTITION BY lower(btrim(regexp_replace(t.farm_name, '\s+', ' ', 'g')))) AS same_name
            FROM public._job_post_notice_farms(p_job_id) t) f;
  RETURN jsonb_build_object('job_id', p_job_id, 'farms', COALESCE(v_farms, '[]'::jsonb));
END;
$function$;
COMMENT ON FUNCTION public.preview_job_post_notice(uuid) IS
  'Who the notice after spraying would tell now, with each farm''s last spray day. Read only. Active admin or sales rep with Job Schedule or Field Invoices.';
REVOKE ALL ON FUNCTION public.preview_job_post_notice(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_job_post_notice(uuid) TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Saving the notice: the same body, with its farms from 1.
-- ---------------------------------------------------------------------------------------------------------------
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
  v_recipient           record;
  v_qualifies           uuid[] := '{}';
  v_fields_now          jsonb := '{}'::jsonb;
  v_primary_told        uuid;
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

  -- idempotency: a key that already ran for THIS op gets its cached result, less any customer who does not qualify now (below).
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'record_job_post_notifications');
  END IF;

  -- Who is told now. On a retry too this refuses a missing or unfinished job and one being corrected, so a retry after the job
  -- changed cannot re-drive a stale "application complete" notice.
  FOR v_recipient IN
    SELECT f.* FROM public._job_post_notice_farms(p_job_id) f ORDER BY f.is_primary DESC, f.farm_name, f.customer_id
  LOOP
    v_qualifies := v_qualifies || v_recipient.customer_id;
    v_fields_now := v_fields_now || jsonb_build_object(v_recipient.customer_id, v_recipient.field_ids);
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
      (p_job_id, 'post', v_recipient.customer_id, v_recipient.email, 'email',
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
      'is_primary',  v_recipient.is_primary,
      'spray_day',   v_recipient.spray_day,
      'field_ids',   v_recipient.field_ids
    );
  END LOOP;

  IF v_existing IS NOT NULL THEN
    -- A farm may be shown a stored field only while it still pays for it. A field it pays for only now is left out: the stored day
    -- may not be that field's. Null, then or now: the record does not say, so null. An answer saved before field_ids existed stays
    -- without them.
    SELECT COALESCE(jsonb_agg(CASE WHEN x.r ? 'field_ids' THEN x.r || jsonb_build_object('field_ids',
             CASE WHEN jsonb_typeof(x.r->'field_ids') = 'array' AND jsonb_typeof(v_fields_now->(x.r->>'customer_id')) = 'array' THEN
               (SELECT COALESCE(jsonb_agg(s.id ORDER BY s.ord), '[]'::jsonb) FROM jsonb_array_elements_text(x.r->'field_ids') WITH ORDINALITY s(id, ord)
                 WHERE v_fields_now->(x.r->>'customer_id') ? s.id)
             END) ELSE x.r END ORDER BY x.ord), '[]'::jsonb),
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
    v_actor, 'job', p_job_id, v_primary_told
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
COMMENT ON FUNCTION public._record_job_post_notifications_replay_impl_20261015(uuid, text, text, uuid, text) IS
  'Private body of record_job_post_notifications. Saves one notice per farm that _job_post_notice_farms names, each as failed; confirm_job_notification_sent marks it sent after its email went out. Completed or invoiced jobs only; admin or sales rep.';

-- Default privileges can give a new function to a login the lines above do not name (a reporting login): it loses it here.
DO $new_function_grants$
DECLARE v_grant record;
BEGIN
  FOR v_grant IN SELECT DISTINCT p.oid::regprocedure AS fn, a.grantee::regrole AS login
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid IN ('public._job_post_notice_farms(uuid)'::regprocedure, 'public.preview_job_post_notice(uuid)'::regprocedure)
       AND a.grantee NOT IN (0, p.proowner)
       AND NOT (p.proname = 'preview_job_post_notice' AND a.grantee = 'authenticated'::regrole) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', v_grant.fn, v_grant.login);
  END LOOP;
END
$new_function_grants$;

DO $postflight$
DECLARE v_names text;
BEGIN
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('_job_post_notice_farms', 'public._job_post_notice_farms(uuid)', '082f55b3c43bfab6d4d35c4cfd23cb1f', 's', 'postgres=X/postgres'),
      ('preview_job_post_notice', 'public.preview_job_post_notice(uuid)', '92c28842ac8c784edfdfad0d5e0a5c35', 's', 'authenticated=X/postgres postgres=X/postgres'),
      ('_record_job_post_notifications_replay_impl_20261015', 'public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', '5373adf2bcd1314c6b72ea40258c4b0c', 'v', 'postgres=X/postgres'),
      ('record_job_post_notifications', 'public.record_job_post_notifications(uuid,text,text,uuid,text)', '66a2406dedbcbf315cb36f9982f9188c', 'v', 'authenticated=X/postgres postgres=X/postgres service_role=X/postgres')
    ) AS pin(fn, sig, body_md5, volatility, grants)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5
      OR NOT p.prosecdef OR p.provolatile <> pin.volatility::"char" OR p.proowner <> 'postgres'::regrole
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR (SELECT string_agg(a::text, ' ' ORDER BY a::text COLLATE "C") FROM unnest(p.proacl) a) IS DISTINCT FROM pin.grants
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'NOTICE_FARMS_POSTFLIGHT: a function has the wrong body, mode, owner, settings or grants: %', v_names;
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';
