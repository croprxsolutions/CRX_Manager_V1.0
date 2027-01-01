-- Page off means off: the saves behind five job items follow the person's Page Access.
-- Contract: docs/plans/2026-12-29-page-off-means-off-CONTRACT.md.
--
--   Lot numbers on a spray record ............ Record Book page
--   Job tags, and tags on jobs ............... Job Schedule page
--   Saved loader worksheets .................. Job Schedule page
--   Job attachments (row and file) ........... Job Schedule page
--   Notice before spraying ................... Job Schedule page
--   Notice after spraying .................... Job Schedule or Field Invoices page
--   Marking a notice as sent ................. as for recording that notice
--
-- It only narrows: every role, assignment and ownership rule that applies today still applies, active admins are never stopped,
-- and nobody gains an action. No row, table grant, signature, default, return shape, function owner or read rule changes.
--
-- HOW: two small functions read the caller's own active profile. my_page_is_on answers yes or no; require_my_page refuses with the
-- PAGE_ACCESS_DENIED message the app already explains. They do not look at the role, so an assigned applicator keeps their own
-- attachment work while the page is on. (_require_page_access answers for sales reps only, and is left as it is.)
-- Tables: one extra RESTRICTIVE rule per kind of write. On the four public tables it refuses out loud, so a delete is never quietly
-- ignored. On storage.objects, which every bucket shares, it answers yes or no and looks only at the job-attachments bucket. The
-- page is read once per statement (a scalar subselect), not once per row. Changing a tag link, an attachment row or an attachment
-- file in place is not possible for anyone today and stays so; those three get their rule too, for a later rule that might open it.
-- The four functions are written out again whole rather than renamed behind a wrapper: each then checks the page after its own
-- sign-in and role checks, which keep their own message, and before any saved answer is read, so a retry is refused too.
-- A save the screen sends as two requests is two saves here as well: see "Half-done changes" in the contract.
--
-- NEEDS: 20270505070000 (it wrote the lot save this file starts from) and 20270504130000 (it wrote the choice of growers behind the
-- notice after spraying, which stays exactly as it is).
-- DEPLOY: this file first, then the send-email function, which asks my_page_is_on before it sends a job notice.
-- ROLLBACK: scripts/smoke/field-page-locks-reverse.sql, after the earlier send-email is back.
--
-- caller-analysis: set_application_record_lots :: same signature, grants, receipt; adds the page check after the second role check, before the receipt lookup. Caller: src/lib/lotRpc.ts.
-- caller-analysis: record_job_pre_notifications :: same signature, grants, receipt; adds the page check after the role check. Caller: src/pages/JobDetail.tsx.
-- caller-analysis: record_job_post_notifications :: same signature, grants, receipt; adds the page check after the role check. Callers: src/pages/JobDetail.tsx, src/pages/FieldApplicationInvoice.tsx.
-- caller-analysis: confirm_job_notification_sent :: same signature, grants, receipt; adds the same sign-in and role checks and then the page check at the top, for calls with and without a key, before the notice is looked up. Callers: the same two screens.
-- actor-binding-check: exempt (the two new functions read the caller from auth.uid() and take no actor; the rest bind theirs as before)

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE _page_locks_tx ON COMMIT DROP AS SELECT pg_current_xact_id() AS transaction_id;

DO $preflight$
DECLARE v_names text;
BEGIN
  IF (SELECT transaction_id FROM _page_locks_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'PAGE_LOCKS_PREFLIGHT: run this file as one transaction';
  END IF;
  IF to_regprocedure('public.my_page_is_on(text[])') IS NOT NULL OR to_regprocedure('public.require_my_page(text[])') IS NOT NULL THEN
    RAISE EXCEPTION 'PAGE_LOCKS_PREFLIGHT: this migration was already applied';
  END IF;
  -- The four bodies written again below, and the choice of growers behind the notice after spraying, must be the reviewed ones,
  -- each with one overload.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('set_application_record_lots', 'public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)', 'c5ca970e5e96cc00845648a5e1acd54b'),
      ('confirm_job_notification_sent', 'public.confirm_job_notification_sent(uuid,text,text,uuid,text)', '96d113ca62eec607cca5f143b1549e54'),
      ('record_job_pre_notifications', 'public.record_job_pre_notifications(uuid,text,text,uuid,text)', '7169d31cdb3fc6d3aa78f4f9ff103d55'),
      ('record_job_post_notifications', 'public.record_job_post_notifications(uuid,text,text,uuid,text)', '377a3d5ff06185328686bc30c81d0601'),
      ('_record_job_post_notifications_replay_impl_20261015', 'public._record_job_post_notifications_replay_impl_20261015(uuid,text,text,uuid,text)', '4c29597638e9b1c1853974fa862c616e')
    ) AS pin(fn, sig, body_md5)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM pin.body_md5 OR NOT p.prosecdef
      OR (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname = pin.fn) <> 1;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'PAGE_LOCKS_PREFLIGHT: a function is not the reviewed body: %', v_names;
  END IF;
  -- An extra rule does nothing on a table whose row security is off.
  SELECT string_agg(t.name, ', ') INTO v_names
    FROM unnest(ARRAY['public.job_tags', 'public.job_tag_assignments', 'public.job_loader_worksheets', 'public.job_attachments', 'storage.objects']) AS t(name)
    LEFT JOIN pg_class c ON c.oid = to_regclass(t.name)
   WHERE c.relrowsecurity IS NOT TRUE;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'PAGE_LOCKS_PREFLIGHT: missing, or row security is off: %', v_names;
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------
-- The caller's own page switches.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.my_page_is_on(p_pages text[])
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- A page name this function does not know would never be found switched off, so it is an error, not a yes.
  IF p_pages IS NULL OR cardinality(p_pages) = 0
     OR NOT p_pages <@ ARRAY['jobs', 'application-records', 'field-invoices'] THEN
    RAISE EXCEPTION 'PAGE_ACCESS_UNKNOWN_PAGE: %', COALESCE(array_to_string(p_pages, ', '), 'none');
  END IF;
  -- No sign-in, no profile or an inactive one: no. An active admin: yes. Anyone else: yes when at least one page is not switched off.
  -- The Season Reports page shares the Job Schedule switch: an older list may hold its name (LEGACY_PAGE_KEYS in src/lib/pagePermissions.ts).
  RETURN EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = auth.uid() AND p.is_active
       AND (p.role = 'admin' OR EXISTS (
         SELECT 1 FROM unnest(p_pages) AS asked(page)
          WHERE NOT COALESCE(p.denied_pages && CASE asked.page WHEN 'jobs' THEN ARRAY['jobs', 'field-season-reports'] ELSE ARRAY[asked.page] END, false))));
END;
$function$;
COMMENT ON FUNCTION public.my_page_is_on(text[]) IS
  'True when the signed-in person is active and is an admin, or has at least one of these pages not switched off in Page Access. Says nothing about their role. Pages: jobs, application-records, field-invoices.';
REVOKE ALL ON FUNCTION public.my_page_is_on(text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_page_is_on(text[]) TO authenticated;

CREATE FUNCTION public.require_my_page(p_pages text[])
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NOT public.my_page_is_on(p_pages) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: %', array_to_string(p_pages, ', ') USING ERRCODE = '42501';
  END IF;
  RETURN true;
END;
$function$;
COMMENT ON FUNCTION public.require_my_page(text[]) IS
  'my_page_is_on, but refuses with PAGE_ACCESS_DENIED instead of answering false.';
REVOKE ALL ON FUNCTION public.require_my_page(text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.require_my_page(text[]) TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Tags, tags on jobs, loader worksheets and attachments.
-- ---------------------------------------------------------------------------------------------------------------
CREATE POLICY job_tags_page_insert ON public.job_tags AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.require_my_page(ARRAY['jobs'])));
CREATE POLICY job_tags_page_update ON public.job_tags AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((SELECT public.require_my_page(ARRAY['jobs']))) WITH CHECK ((SELECT public.require_my_page(ARRAY['jobs'])));
CREATE POLICY job_tags_page_delete ON public.job_tags AS RESTRICTIVE FOR DELETE TO authenticated
  USING ((SELECT public.require_my_page(ARRAY['jobs'])));

CREATE POLICY job_tag_assignments_page_insert ON public.job_tag_assignments AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.require_my_page(ARRAY['jobs'])));
CREATE POLICY job_tag_assignments_page_update ON public.job_tag_assignments AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((SELECT public.require_my_page(ARRAY['jobs']))) WITH CHECK ((SELECT public.require_my_page(ARRAY['jobs'])));
CREATE POLICY job_tag_assignments_page_delete ON public.job_tag_assignments AS RESTRICTIVE FOR DELETE TO authenticated
  USING ((SELECT public.require_my_page(ARRAY['jobs'])));

CREATE POLICY job_loader_worksheets_page_insert ON public.job_loader_worksheets AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.require_my_page(ARRAY['jobs'])));
CREATE POLICY job_loader_worksheets_page_update ON public.job_loader_worksheets AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((SELECT public.require_my_page(ARRAY['jobs']))) WITH CHECK ((SELECT public.require_my_page(ARRAY['jobs'])));
CREATE POLICY job_loader_worksheets_page_delete ON public.job_loader_worksheets AS RESTRICTIVE FOR DELETE TO authenticated
  USING ((SELECT public.require_my_page(ARRAY['jobs'])));

CREATE POLICY job_attachments_page_insert ON public.job_attachments AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.require_my_page(ARRAY['jobs'])));
CREATE POLICY job_attachments_page_update ON public.job_attachments AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((SELECT public.require_my_page(ARRAY['jobs']))) WITH CHECK ((SELECT public.require_my_page(ARRAY['jobs'])));
CREATE POLICY job_attachments_page_delete ON public.job_attachments AS RESTRICTIVE FOR DELETE TO authenticated
  USING ((SELECT public.require_my_page(ARRAY['jobs'])));

-- The files. Every other bucket passes on its name alone.
CREATE POLICY job_attachments_objects_page_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (bucket_id IS DISTINCT FROM 'job-attachments' OR (SELECT public.my_page_is_on(ARRAY['jobs'])));
CREATE POLICY job_attachments_objects_page_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (bucket_id IS DISTINCT FROM 'job-attachments' OR (SELECT public.my_page_is_on(ARRAY['jobs'])))
  WITH CHECK (bucket_id IS DISTINCT FROM 'job-attachments' OR (SELECT public.my_page_is_on(ARRAY['jobs'])));
CREATE POLICY job_attachments_objects_page_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
  USING (bucket_id IS DISTINCT FROM 'job-attachments' OR (SELECT public.my_page_is_on(ARRAY['jobs'])));

-- ---------------------------------------------------------------------------------------------------------------
-- The lot save. Body of 20270505070000 with the page check added.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_application_record_lots(
  p_application_record_id uuid,
  p_lots jsonb,
  p_performed_by uuid,
  p_expected_lots jsonb,
  p_idempotency_key text DEFAULT NULL,
  p_expected_record_version text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_current_lots jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: set_application_record_lots requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to set application record lots';
  END IF;

  PERFORM 1 FROM public.application_records
   WHERE id = p_application_record_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_NOT_FOUND: %', p_application_record_id;
  END IF;
  -- 2.5: the role is checked again after waiting for the record (Start and Finish hold it too), and held until the save.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  IF NOT (is_admin() OR is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to set application record lots';
  END IF;
  -- The Record Book page, read under the same hold and before a saved answer is looked up.
  PERFORM public.require_my_page(ARRAY['application-records']);

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'p_application_record_id', p_application_record_id,
    'p_lots', p_lots, 'p_expected_lots', p_expected_lots, 'p_expected_record_version', p_expected_record_version));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'set_application_record_lots', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    -- A correction that filed the record again after this save cleared its lots (they are in its history), so "saved" would no
    -- longer be true: the editor reads the record again. The retry carries the version the save was made on, which counts those filings.
    IF p_expected_record_version IS DISTINCT FROM public._application_record_lots_version(p_application_record_id)
       AND EXISTS (SELECT 1 FROM public.application_record_history h WHERE h.application_record_id = p_application_record_id) THEN
      RAISE EXCEPTION 'APPLICATION_RECORD_LOTS_STALE';
    END IF;
    RETURN v_replay->'result';
  END IF;

  -- 2.5: lots wait while the record is being corrected (checked under the record lock Start and Finish take). Finish copies the
  -- lots to history as the ones this record was filed with, so a lot typed mid-correction would go there under the wrong field.
  IF EXISTS (SELECT 1 FROM public.application_records WHERE id = p_application_record_id AND being_corrected) THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_BEING_CORRECTED: This spray record is being corrected. Finish the correction, then enter its lots.';
  END IF;

  -- 2.5: the record changed since the editor read it (a correction re-filed it, moved its field or acres, added or dropped a
  -- product), or the caller sent no version. Read under the record lock, so a Finish that was running has committed.
  IF p_expected_record_version IS DISTINCT FROM public._application_record_lots_version(p_application_record_id) THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_LOTS_STALE';
  END IF;

  -- Receipt reversal can clear the link without taking the application record lock.
  SELECT COALESCE(jsonb_object_agg(lot.id, lot.source_receiving_record_id), '{}'::jsonb)
    INTO v_current_lots
    FROM (
      SELECT id, source_receiving_record_id
        FROM public.application_record_lots
       WHERE application_record_id = p_application_record_id
       FOR UPDATE
    ) AS lot;
  IF p_expected_lots IS DISTINCT FROM v_current_lots THEN
    RAISE EXCEPTION 'APPLICATION_RECORD_LOTS_STALE';
  END IF;

  v_result := public._set_application_record_lots_replay_impl_20261015(
    p_application_record_id, p_lots, p_performed_by, p_idempotency_key);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'set_application_record_lots', v_fingerprint);
  RETURN v_result;
END;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- The job notices. Bodies of 20261123110000 with the page check added.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_job_notification_sent(p_notification_id uuid, p_subject text DEFAULT NULL::text, p_message text DEFAULT NULL::text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  -- For a call with or without a key: first the checks this function already makes further down, in the same order and words, so
  -- nobody without the role learns anything about a notice. Then the page the notice belongs to. The person is held until the save,
  -- so a page switched off meanwhile waits for this call. A notice that does not exist is answered below, as before.
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  PERFORM public.require_my_page(CASE WHEN EXISTS (
      SELECT 1 FROM public.job_notifications n WHERE n.id = p_notification_id AND n.notification_type = 'pre')
    THEN ARRAY['jobs'] ELSE ARRAY['jobs', 'field-invoices'] END);
  -- Transition: a tab opened before the key-sending app update (PR #1518) confirms an email it
  -- already sent without a key. Refusing it would leave the notice unconfirmed and invite a resend,
  -- so a keyless call runs the unchanged body exactly as before 4e; it writes no receipt to bind.
  IF p_idempotency_key IS NULL THEN
    RETURN public._confirm_job_notification_sent_replay_impl_20261015(p_notification_id, p_subject, p_message, p_performed_by, NULL);
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    v_actor    uuid;
    v_role     text;
    v_existing jsonb;
    v_status   text;
    v_result   jsonb;
  BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_role IS NULL OR v_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales_rep required';
  END IF;
  END;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_notification_id', p_notification_id, 'p_subject', p_subject, 'p_message', p_message));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'confirm_job_notification_sent', v_actor, v_fingerprint);
  v_result := public._confirm_job_notification_sent_replay_impl_20261015(p_notification_id, p_subject, p_message, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='confirm_job_notification_sent'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'confirm_job_notification_sent', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_job_pre_notifications(p_job_id uuid, p_subject text, p_message text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: record_job_pre_notifications requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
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
  -- The Job Schedule page. The person is held until the save, so a page switched off meanwhile waits for this call.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  PERFORM public.require_my_page(ARRAY['jobs']);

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
  END;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_job_id', p_job_id, 'p_subject', p_subject, 'p_message', p_message));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'record_job_pre_notifications', v_actor, v_fingerprint);
  v_result := public._record_job_pre_notifications_replay_impl_20261015(p_job_id, p_subject, p_message, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='record_job_pre_notifications'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'record_job_pre_notifications', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_job_post_notifications(p_job_id uuid, p_subject text, p_message text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result jsonb;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: record_job_post_notifications requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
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
  -- Job Schedule or Field Invoices: this notice is sent from the job and from the field invoice. Held as for the notice before.
  PERFORM 1 FROM public.profiles WHERE id = v_actor FOR SHARE;
  PERFORM public.require_my_page(ARRAY['jobs', 'field-invoices']);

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

  -- LIFECYCLE GATE (bug-hunt B1): a POST-application notice only makes sense for a
  -- job whose work HAS happened — completed or invoiced. This gate now runs BEFORE the
  -- idempotency replay, so a retry after the job's status changed cannot re-drive a
  -- stale "application complete" notice on a job that is no longer completed/invoiced.
  IF v_job_status NOT IN ('completed', 'invoiced') THEN
    RAISE EXCEPTION 'JOB_NOT_POST_NOTIFIABLE: job % is % (post-notice requires completed or invoiced)', p_job_id, v_job_status;
  END IF;

  -- idempotency: return the cached result if this key already ran for THIS op —
  -- ONLY reached once the lifecycle gate above has (re-)passed for the CURRENT status.
  END;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_job_id', p_job_id, 'p_subject', p_subject, 'p_message', p_message));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'record_job_post_notifications', v_actor, v_fingerprint);
  v_result := public._record_job_post_notifications_replay_impl_20261015(p_job_id, p_subject, p_message, p_performed_by, p_idempotency_key);
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='record_job_post_notifications'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'record_job_post_notifications', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

DO $new_function_grants$
DECLARE
  v_private CONSTANT text[] := '{}';
  v_open CONSTANT text[] := ARRAY['my_page_is_on','require_my_page'];
  v_grant record;
BEGIN
  -- Default privileges can give a new function to a login the lines above do not name (a reporting login): it loses it here.
  FOR v_grant IN SELECT DISTINCT p.oid::regprocedure AS fn, a.grantee::regrole AS login
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY (v_private||v_open) AND a.grantee NOT IN (0, p.proowner)
       AND NOT (p.proname = ANY (v_open) AND a.grantee = 'authenticated'::regrole) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', v_grant.fn, v_grant.login);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
       WHERE p.pronamespace='public'::regnamespace AND p.proname = ANY (v_private||v_open) AND a.grantee <> p.proowner
         AND NOT (p.proname = ANY (v_open) AND a.grantee <> 0 AND a.grantee = 'authenticated'::regrole)) THEN
    RAISE EXCEPTION 'PAGE_LOCKS_POSTFLIGHT: a new function can be run by a login it was not meant for';
  END IF;
END
$new_function_grants$;

DO $postflight$
DECLARE v_names text;
BEGIN
  IF (SELECT transaction_id FROM _page_locks_tx) <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'PAGE_LOCKS_POSTFLIGHT: run this file as one transaction';
  END IF;
  -- Owner, setting and grants of every function: as before for the four, signed-in people only for the two new ones.
  SELECT string_agg(pin.sig, ', ' ORDER BY pin.sig) INTO v_names
    FROM (VALUES
      ('public.my_page_is_on(text[])', false),
      ('public.require_my_page(text[])', false),
      ('public.set_application_record_lots(uuid,jsonb,uuid,jsonb,text,text)', true),
      ('public.confirm_job_notification_sent(uuid,text,text,uuid,text)', true),
      ('public.record_job_pre_notifications(uuid,text,text,uuid,text)', true),
      ('public.record_job_post_notifications(uuid,text,text,uuid,text)', true)
    ) AS pin(sig, for_service)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(pin.sig)
   WHERE p.oid IS NULL OR NOT p.prosecdef OR p.proowner <> 'postgres'::regrole OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')
      OR has_function_privilege('service_role', p.oid, 'EXECUTE') <> pin.for_service;
  IF v_names IS NOT NULL THEN
    RAISE EXCEPTION 'PAGE_LOCKS_POSTFLIGHT: a function has another owner, setting or grant: %', v_names;
  END IF;
  IF (SELECT count(*) FROM pg_policies
       WHERE permissive = 'RESTRICTIVE' AND roles = '{authenticated}'
         AND (schemaname, tablename, policyname, cmd) IN (
           ('public', 'job_tags', 'job_tags_page_insert', 'INSERT'),
           ('public', 'job_tags', 'job_tags_page_update', 'UPDATE'),
           ('public', 'job_tags', 'job_tags_page_delete', 'DELETE'),
           ('public', 'job_tag_assignments', 'job_tag_assignments_page_insert', 'INSERT'),
           ('public', 'job_tag_assignments', 'job_tag_assignments_page_update', 'UPDATE'),
           ('public', 'job_tag_assignments', 'job_tag_assignments_page_delete', 'DELETE'),
           ('public', 'job_loader_worksheets', 'job_loader_worksheets_page_insert', 'INSERT'),
           ('public', 'job_loader_worksheets', 'job_loader_worksheets_page_update', 'UPDATE'),
           ('public', 'job_loader_worksheets', 'job_loader_worksheets_page_delete', 'DELETE'),
           ('public', 'job_attachments', 'job_attachments_page_insert', 'INSERT'),
           ('public', 'job_attachments', 'job_attachments_page_update', 'UPDATE'),
           ('public', 'job_attachments', 'job_attachments_page_delete', 'DELETE'),
           ('storage', 'objects', 'job_attachments_objects_page_insert', 'INSERT'),
           ('storage', 'objects', 'job_attachments_objects_page_update', 'UPDATE'),
           ('storage', 'objects', 'job_attachments_objects_page_delete', 'DELETE'))) <> 15 THEN
    RAISE EXCEPTION 'PAGE_LOCKS_POSTFLIGHT: the fifteen page rules are not all in place';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';
