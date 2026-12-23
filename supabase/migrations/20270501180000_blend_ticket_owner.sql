-- ============================================================================
-- 20270501180000_blend_ticket_owner
-- A blend ticket is changed by its own sales rep or an admin (Mason, 2026-12-22; #3419).
-- ============================================================================
-- Contract: docs/plans/2026-12-22-blend-ticket-owner-CONTRACT.md.
--
-- THE RULE: an active admin may change any ticket. An active sales rep whose Blend Tickets page is on may change a
--   ticket that names them as salesperson, or that names no salesperson and was entered by them or by someone who is
--   an admin now (Mason, 2026-12-22). Every sales rep still reads every ticket.
--
-- WHAT:
--   can_change_blend_ticket: the rule, in one place.
--   can_change_blend_ticket_photo: the same rule for a stored photo, found by the ticket id its folder is named after.
--   _require_blend_tickets_page, _require_own_blend_tickets: private steps that refuse in plain codes.
--   Seven functions call them; every other line is the earlier body (pinned below), except that filing and price pick
--   drop the narrower salesperson check this one replaces:
--     batch_approve_blend_tickets, batch_reject_blend_tickets, save_blend_ticket, save_blend_ticket_fields,
--     create_application_record_from_blend_ticket, set_blend_ticket_product_quote_price,
--     update_blend_ticket_billing_status.
--   Row security: direct changes to tickets, their products and their fields follow the same rule; reading is unchanged.
--   Stored photos: once the ticket exists, adding, replacing and deleting its photos follow the same rule. Before that,
--   an upload works as it did: any active admin or sales rep adds, and the uploader or an admin replaces or deletes.
--   blend_tickets_guard_uploader: a signed-in person who is not an admin cannot change who entered a ticket.
--   blend_ticket_products_guard_owner, blend_ticket_fields_guard_owner: a direct change to a product or field row locks
--   its ticket and then asks the rule again, so an ownership change that landed during a wait counts.
--
-- NOT CHANGED: signatures, defaults, owners, SECURITY DEFINER, search_path, EXECUTE grants, retry-key rules, stock,
--   prices, invoices, and who can read. Billing a ticket and creating a ticket are untouched. No row changes.
--
-- idempotency-body-check: exempt -- each function keeps its own key check, receipt lookup and receipt binding.
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- ROLLBACK: scripts/smoke/blend-ticket-owner-reverse.sql (one transaction). No row is touched either way.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE blend_ticket_owner_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.blend_ticket_owner_tx') IS NULL THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.blend_ticket_owner_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname IN (
        'batch_approve_blend_tickets',
        'batch_reject_blend_tickets',
        'save_blend_ticket',
        'save_blend_ticket_fields',
        'create_application_record_from_blend_ticket',
        'set_blend_ticket_product_quote_price',
        'update_blend_ticket_billing_status')) <> 7 THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_PREFLIGHT: expected exactly one version of each function';
  END IF;
  SELECT string_agg(s.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.batch_approve_blend_tickets(uuid[],uuid,text)', '2de11901cbc9fefd85b0c3af61b94067'),
      ('public.batch_reject_blend_tickets(uuid[],uuid,text)', '9ce78a05f5fc37f8b2f64254126a92f1'),
      ('public.save_blend_ticket(uuid,jsonb,jsonb,uuid,text)', 'bbced7963adf0351be82e240e74eea86'),
      ('public.save_blend_ticket_fields(uuid,jsonb,uuid,text)', '449375166de57196bce6543059b2a40c'),
      ('public.create_application_record_from_blend_ticket(uuid,uuid,text)', 'efb64eaaad0af8d85e48731346fe2f81'),
      ('public.set_blend_ticket_product_quote_price(uuid,uuid,uuid,text)', 'f83024adedf51af3b8d81cd81b1d8bae'),
      ('public.update_blend_ticket_billing_status(uuid,text,uuid,text)', 'dd803dcbd5caee9437d526ad47d00ddf')) AS s(sig, md5)
   WHERE (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END) FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_PREFLIGHT: not the reviewed body (missing, drifted or already replaced): %', v_bad;
  END IF;
  IF (SELECT md5(string_agg(concat_ws('|', tablename, policyname, permissive, roles::text, cmd, qual, with_check), chr(10) ORDER BY tablename, policyname))
        FROM pg_policies WHERE (schemaname = 'public' AND tablename IN ('blend_tickets', 'blend_ticket_products', 'blend_ticket_fields'))
           OR (schemaname = 'storage' AND tablename = 'objects' AND policyname LIKE 'blend\_ticket\_images\_%')) IS DISTINCT FROM '62d6cf1341de81457ae713dc2e60a029' THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_PREFLIGHT: the row security rules are not the reviewed ones';
  END IF;
END;
$preflight$;

-- The rule. Answers only for the person signed in, from the two columns of the ticket it is asked about.
CREATE FUNCTION public.can_change_blend_ticket(p_uploaded_by uuid, p_salesman_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles me
     WHERE me.id = auth.uid()
       AND me.is_active
       AND (me.role = 'admin'
            OR (me.role = 'sales_rep'
                AND NOT COALESCE('blend-tickets' = ANY (me.denied_pages), false)
                AND CASE
                      WHEN p_salesman_id IS NOT NULL THEN p_salesman_id = me.id
                      WHEN p_uploaded_by = me.id THEN true
                      ELSE EXISTS (SELECT 1 FROM public.profiles u WHERE u.id = p_uploaded_by AND u.role = 'admin')
                    END)));
$function$;
REVOKE ALL ON FUNCTION public.can_change_blend_ticket(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_change_blend_ticket(uuid, uuid) TO authenticated, service_role;

-- A photo is stored in a folder named after its ticket's id. When there is no such ticket yet, the caller's own answer stands.
CREATE FUNCTION public.can_change_blend_ticket_photo(p_object_name text, p_without_ticket boolean)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT COALESCE(
    (SELECT public.can_change_blend_ticket(bt.uploaded_by, bt.salesman_id)
       FROM public.blend_tickets bt
      WHERE bt.id::text = split_part(p_object_name, '/', 1)),
    p_without_ticket, false);
$function$;
REVOKE ALL ON FUNCTION public.can_change_blend_ticket_photo(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_change_blend_ticket_photo(text, boolean) TO authenticated, service_role;

CREATE FUNCTION public._require_blend_tickets_page()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = auth.uid() AND p.is_active
       AND (p.role = 'admin'
            OR (p.role = 'sales_rep' AND NOT COALESCE('blend-tickets' = ANY (p.denied_pages), false)))
  ) THEN
    RAISE EXCEPTION 'PAGE_ACCESS_DENIED: blend-tickets' USING ERRCODE = '42501';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public._require_blend_tickets_page() FROM PUBLIC, anon, authenticated, service_role;

-- Locks the tickets first (lowest id first), then decides in later statements, so a change that landed during the
-- wait counts. An id with no ticket is left for the caller to report, as before.
CREATE FUNCTION public._require_own_blend_tickets(p_ticket_ids uuid[])
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  PERFORM 1 FROM public.blend_tickets bt WHERE bt.id = ANY (p_ticket_ids) ORDER BY bt.id FOR UPDATE;
  PERFORM public._require_blend_tickets_page();
  IF EXISTS (
    SELECT 1 FROM public.blend_tickets bt
     WHERE bt.id = ANY (p_ticket_ids)
       AND NOT public.can_change_blend_ticket(bt.uploaded_by, bt.salesman_id)
  ) THEN
    RAISE EXCEPTION 'SALESMAN_SCOPE_DENIED: this blend ticket belongs to another sales rep';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public._require_own_blend_tickets(uuid[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.batch_approve_blend_tickets(p_ticket_ids uuid[], p_approved_by uuid, p_idempotency_key text DEFAULT NULL::text)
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: batch_approve_blend_tickets requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    v_actor uuid;
    v_count integer := 0;
    v_existing text;
  BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_approved_by IS NOT NULL AND p_approved_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  END;
  PERFORM public._require_blend_tickets_page();
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_ticket_ids', p_ticket_ids, 'p_approved_by', p_approved_by));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'batch_approve_blend_tickets', v_actor, v_fingerprint);
  IF v_replay IS NULL THEN
    PERFORM public._require_own_blend_tickets(p_ticket_ids);
  END IF;
  v_result := public._batch_approve_blend_tickets_replay_impl_20261015(p_ticket_ids, p_approved_by, p_idempotency_key);
  -- Once more after the write: a ticket that did not exist at the first check is refused too.
  IF v_replay IS NULL THEN
    PERFORM public._require_own_blend_tickets(p_ticket_ids);
  END IF;
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='batch_approve_blend_tickets'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'batch_approve_blend_tickets', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.batch_reject_blend_tickets(p_ticket_ids uuid[], p_rejected_by uuid, p_idempotency_key text DEFAULT NULL::text)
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: batch_reject_blend_tickets requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    v_actor uuid;
    v_count integer := 0;
    v_existing text;
  BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_rejected_by IS NOT NULL AND p_rejected_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  END;
  PERFORM public._require_blend_tickets_page();
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_ticket_ids', p_ticket_ids, 'p_rejected_by', p_rejected_by));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'batch_reject_blend_tickets', v_actor, v_fingerprint);
  IF v_replay IS NULL THEN
    PERFORM public._require_own_blend_tickets(p_ticket_ids);
  END IF;
  v_result := public._batch_reject_blend_tickets_replay_impl_20261015(p_ticket_ids, p_rejected_by, p_idempotency_key);
  -- Once more after the write: a ticket that did not exist at the first check is refused too.
  IF v_replay IS NULL THEN
    PERFORM public._require_own_blend_tickets(p_ticket_ids);
  END IF;
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='batch_reject_blend_tickets'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'batch_reject_blend_tickets', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.save_blend_ticket(p_ticket_id uuid, p_ticket_payload jsonb, p_products jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: save_blend_ticket requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    v_ticket public.blend_tickets%ROWTYPE;
    v_existing jsonb;
    v_result jsonb;
    v_actor uuid := auth.uid();
    v_effective_customer uuid;
    v_effective_job_id uuid;
  BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = v_actor
       AND is_active = true
       AND role IN ('admin', 'sales_rep')
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  END;
  PERFORM public._require_blend_tickets_page();
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_ticket_id', p_ticket_id, 'p_ticket_payload', p_ticket_payload, 'p_products', p_products));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'save_blend_ticket', v_actor, v_fingerprint);
  IF v_replay IS NULL THEN
    PERFORM public._require_own_blend_tickets(ARRAY[p_ticket_id]);
  END IF;
  v_result := public._save_blend_ticket_replay_impl_20261015(p_ticket_id, p_ticket_payload, p_products, p_performed_by, p_idempotency_key);
  -- Once more after the write: a ticket that did not exist at the first check is refused too.
  IF v_replay IS NULL THEN
    PERFORM public._require_own_blend_tickets(ARRAY[p_ticket_id]);
  END IF;
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='save_blend_ticket'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'save_blend_ticket', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.save_blend_ticket_fields(p_blend_ticket_id uuid, p_fields jsonb, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text)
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
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: save_blend_ticket_fields requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  -- The pinned body runs these statements before its own receipt lookup.
  DECLARE
    v_actor uuid;
    v_field jsonb;
    v_count integer := 0;
    v_existing text;
  BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;
  END;
  PERFORM public._require_blend_tickets_page();
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'p_blend_ticket_id', p_blend_ticket_id, 'p_fields', p_fields));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'save_blend_ticket_fields', v_actor, v_fingerprint);
  IF v_replay IS NULL THEN
    PERFORM public._require_own_blend_tickets(ARRAY[p_blend_ticket_id]);
  END IF;
  v_result := public._save_blend_ticket_fields_replay_impl_20261015(p_blend_ticket_id, p_fields, p_performed_by, p_idempotency_key);
  -- Once more after the write: a ticket that did not exist at the first check is refused too.
  IF v_replay IS NULL THEN
    PERFORM public._require_own_blend_tickets(ARRAY[p_blend_ticket_id]);
  END IF;
  IF v_replay IS NULL AND EXISTS (
    SELECT 1 FROM public.idempotency_keys k
    WHERE k.idempotency_key=p_idempotency_key AND k.operation='save_blend_ticket_fields'
      AND k.request_actor_id IS NULL AND k.request_fingerprint IS NULL
  ) THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'save_blend_ticket_fields', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_application_record_from_blend_ticket(
  p_blend_ticket_id uuid, p_performed_by uuid, p_idempotency_key text DEFAULT NULL::text
)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result uuid[];
  v_job_id uuid;
  v_job_path text;
  v_ticket record;
  v_record_id uuid;
  v_record_ids uuid[] := '{}';
  v_record_number text;
  v_product_data jsonb;
  v_season integer;
  v_applicator_id uuid;
  v_app_time time;
  v_first_field_id uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND p.role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to create application records from blend tickets';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: create_application_record_from_blend_ticket requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  PERFORM public._require_blend_tickets_page();
  -- Recheck batch page access before returning a cached result; this read intentionally takes no lock.
  SELECT j.stock_path INTO v_job_path
    FROM public.blend_tickets bt
    JOIN public.jobs j ON j.id = bt.job_id
   WHERE bt.id = p_blend_ticket_id;
  IF v_job_path = 'batch' AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role with jobs access required for batch blend tickets';
  END IF;
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object('actor_id', v_actor, 'blend_ticket_id', p_blend_ticket_id));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'create_app_record_from_bt', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay->'result') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    RETURN ARRAY(SELECT jsonb_array_elements_text(v_replay->'result'))::uuid[];
  END IF;

  -- Codex App P2: lock the job row before the ticket, the order Undo Filing and job completion use,
  -- then recheck the ticket's job link under both locks.
  SELECT bt.job_id INTO v_job_id FROM public.blend_tickets bt WHERE bt.id = p_blend_ticket_id;
  v_job_path := NULL; -- discard the unlocked pre-replay read; only the locked read decides the path
  IF v_job_id IS NOT NULL THEN
    SELECT j.stock_path INTO v_job_path FROM public.jobs j WHERE j.id = v_job_id FOR NO KEY UPDATE;
  END IF;
  SELECT bt.* INTO v_ticket FROM public.blend_tickets bt WHERE bt.id = p_blend_ticket_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Blend ticket not found: %', p_blend_ticket_id; END IF;
  IF v_ticket.job_id IS DISTINCT FROM v_job_id THEN
    -- Relinked while we waited (rare): the ticket lock now pins the link, so lock and read the new job.
    v_job_id := v_ticket.job_id;
    v_job_path := NULL;
    IF v_job_id IS NOT NULL THEN
      SELECT j.stock_path INTO v_job_path FROM public.jobs j WHERE j.id = v_job_id FOR NO KEY UPDATE;
    END IF;
  END IF;
  -- Job and ticket are locked: page and owner decide here, before either stock path (Mason, 2026-12-22).
  PERFORM public._require_own_blend_tickets(ARRAY[p_blend_ticket_id]);
  IF v_job_path IS DISTINCT FROM 'batch' THEN
    -- The deployed implementation remains the complete at_completion path.
    v_result := public._create_app_record_from_bt_replay_impl_20261015(p_blend_ticket_id, p_performed_by, p_idempotency_key);
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'create_app_record_from_bt', v_fingerprint);
    RETURN v_result;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.is_active
      AND (p.role = 'admin' OR (p.role = 'sales_rep' AND NOT coalesce('jobs' = ANY (p.denied_pages), false)))) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role with jobs access required for batch blend tickets';
  END IF;
  -- Sol r8 HIGH: same deleted-ticket refusal as the base writer (20270410150000).
  IF v_ticket.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'BLEND_TICKET_DELETED: blend ticket % was deleted; nothing was filed', p_blend_ticket_id;
  END IF;
  -- Codex App P2 (a7487492e): the job row is locked, so a cancelled or deleted batch job cannot take a filing
  -- whose load could then never be entered (the mirror of the cancel guard).
  IF EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = v_job_id AND (j.status = 'cancelled' OR j.deleted_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'BATCH_JOB_ENDED: this blend ticket''s batch job was cancelled or deleted; nothing was filed';
  END IF;
  IF v_ticket.review_status <> 'approved' THEN
    RAISE EXCEPTION 'Blend ticket must be approved. Current status: %', v_ticket.review_status;
  END IF;
  IF EXISTS (SELECT 1 FROM public.application_records ar WHERE ar.source_type = 'blend_ticket' AND ar.source_id = p_blend_ticket_id) THEN
    RAISE EXCEPTION 'Application record(s) already exist for this blend ticket';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'product_id', btp.product_id, 'product_name', btp.product_name,
      'quantity', btp.quantity, 'unit', btp.unit, 'rate_per_acre', btp.rate_per_acre,
      'rate_unit', btp.rate_per_acre_unit, 'epa_registration', p.epa_registration,
      'is_rup', COALESCE(p.is_rup, false)) ORDER BY btp.sequence_order), '[]'::jsonb)
    INTO v_product_data
    FROM public.blend_ticket_products btp LEFT JOIN public.products p ON p.id = btp.product_id
   WHERE btp.blend_ticket_id = p_blend_ticket_id;
  v_season := CASE WHEN EXTRACT(MONTH FROM COALESCE(v_ticket.ticket_date, v_ticket.upload_date)::date) >= 10
                   THEN EXTRACT(YEAR FROM COALESCE(v_ticket.ticket_date, v_ticket.upload_date)::date) + 1
                   ELSE EXTRACT(YEAR FROM COALESCE(v_ticket.ticket_date, v_ticket.upload_date)::date) END;
  BEGIN v_app_time := NULLIF(btrim(v_ticket.ticket_time), '')::time;
  EXCEPTION WHEN OTHERS THEN v_app_time := NULL; END;
  v_applicator_id := v_ticket.applicator_id;
  IF v_applicator_id IS NULL AND v_ticket.applicator_name IS NOT NULL THEN
    SELECT p.id INTO v_applicator_id FROM public.profiles p
     WHERE p.full_name = v_ticket.applicator_name AND p.role = 'applicator' ORDER BY p.id LIMIT 1;
  END IF;
  SELECT btf.field_id INTO v_first_field_id FROM public.blend_ticket_fields btf
   WHERE btf.blend_ticket_id = p_blend_ticket_id ORDER BY btf.sort_order LIMIT 1;
  v_record_number := public.next_application_record_number();
  INSERT INTO public.application_records (
    record_number, source_type, source_id, customer_id, applicator_id, field_id,
    application_date, application_time, product_data, total_acres,
    total_volume, total_volume_unit, weather_conditions, notes, season, created_by, stock_deducted
  ) VALUES (
    v_record_number, 'blend_ticket', p_blend_ticket_id,
    v_ticket.customer_id, v_applicator_id, COALESCE(v_first_field_id, v_ticket.field_id),
    COALESCE(v_ticket.ticket_date, v_ticket.upload_date)::date, v_app_time, v_product_data, v_ticket.total_acres,
    v_ticket.total_volume, v_ticket.total_volume_unit, NULL, v_ticket.notes, v_season, v_actor, false
  ) RETURNING id INTO v_record_id;
  v_record_ids := ARRAY[v_record_id];
  INSERT INTO public.application_record_lots(application_record_id, product_id, lot_number, created_by)
  SELECT v_record_id, d.product_id, d.lot_number, v_actor FROM (
    SELECT DISTINCT ON (btp.product_id, lower(btrim(btp.lot_number))) btp.product_id, btrim(btp.lot_number) AS lot_number
      FROM public.blend_ticket_products btp WHERE btp.blend_ticket_id = p_blend_ticket_id
       AND btp.product_id IS NOT NULL AND btp.lot_number IS NOT NULL AND btrim(btp.lot_number) <> ''
     ORDER BY btp.product_id, lower(btrim(btp.lot_number))) d;
  INSERT INTO public.application_record_fields(application_record_id, field_id, acres, sort_order)
  SELECT v_record_id, btf.field_id, COALESCE(btf.actual_acres, btf.planned_acres, f.total_acres, 0), COALESCE(btf.sort_order, 0)
    FROM public.blend_ticket_fields btf LEFT JOIN public.fields f ON f.id = btf.field_id
   WHERE btf.blend_ticket_id = p_blend_ticket_id ORDER BY btf.sort_order;
  INSERT INTO public.activity_feed(event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('application_record_created',
    'Application record ' || v_record_number || ' (' || v_record_id::text || ') created from blend ticket ' || v_ticket.ticket_number || ' (batch path; no inventory deducted)'
      -- Mason 2026-11-30 (Sol r4 HIGH, "warn now"): saved, but say when no load has taken this job's stock yet.
      || CASE WHEN NOT EXISTS (SELECT 1 FROM public.field_load_jobs flj WHERE flj.job_id = v_job_id)
              THEN '; warning: no field load entered yet for this job' ELSE '' END,
    v_actor, 'blend_ticket', p_blend_ticket_id, v_ticket.customer_id);
  PERFORM public.save_idempotency(p_idempotency_key, 'create_app_record_from_bt', to_jsonb(v_record_ids));
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'create_app_record_from_bt', v_fingerprint);
  RETURN v_record_ids;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_blend_ticket_product_quote_price(
  p_blend_ticket_product_id uuid,
  p_quote_item_id uuid,
  p_performed_by uuid,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor        uuid := auth.uid();
  v_ticket       public.blend_tickets%ROWTYPE;
  v_line         public.blend_ticket_products%ROWTYPE;
  v_section      uuid;
  v_quote_item   public.quote_items%ROWTYPE;
  v_price_cents  bigint;
  v_fingerprint  text;
  v_replay       jsonb;
  v_result       jsonb;
  v_rows         int;
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: set_blend_ticket_product_quote_price requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF NOT (public.is_admin() OR public.is_sales_rep()) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: admin or sales role required to pick a blend-ticket price';
  END IF;

  PERFORM public._require_blend_tickets_page();

  -- Lock the ticket first, as billing does, so a pick and a bill of the same ticket serialize.
  SELECT bt.* INTO v_ticket
    FROM public.blend_tickets bt
    JOIN public.blend_ticket_products btp ON btp.blend_ticket_id = bt.id
   WHERE btp.id = p_blend_ticket_product_id
     AND bt.deleted_at IS NULL
   FOR UPDATE OF bt;
  IF NOT FOUND THEN RAISE EXCEPTION 'BLEND_TICKET_PRODUCT_NOT_FOUND'; END IF;

  -- Own ticket (Mason, 2026-12-22), still before the replay lookup.
  PERFORM public._require_own_blend_tickets(ARRAY[v_ticket.id]);

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor,
    'blend_ticket_product_id', p_blend_ticket_product_id,
    'quote_item_id', p_quote_item_id
  ));
  v_replay := public.check_idempotency_intent(
    p_idempotency_key, 'set_blend_ticket_product_quote_price', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
    END IF;
    RETURN v_replay -> 'result';
  END IF;

  IF v_ticket.payment_status IS DISTINCT FROM 'unbilled' OR v_ticket.order_link_status = 'linked' THEN
    RAISE EXCEPTION 'BLEND_TICKET_QUOTE_PRICE_LOCKED: only an unbilled blend ticket that is not linked to an order can take a picked price';
  END IF;

  SELECT * INTO v_line FROM public.blend_ticket_products WHERE id = p_blend_ticket_product_id FOR UPDATE;
  -- The line must still belong to the ticket locked above (a concurrent edit could have moved it).
  IF NOT FOUND OR v_line.blend_ticket_id IS DISTINCT FROM v_ticket.id THEN
    RAISE EXCEPTION 'BLEND_TICKET_PRODUCT_NOT_FOUND';
  END IF;
  IF v_ticket.job_id IS NOT NULL THEN
    -- The job's section counts only when it belongs to the job's own quote (as billing requires).
    SELECT j.quote_section_id INTO v_section
      FROM public.jobs j
      JOIN public.quote_sections qs ON qs.id = j.quote_section_id
     WHERE j.id = v_ticket.job_id
       AND qs.quote_id = j.quote_id;
  END IF;
  SELECT * INTO v_quote_item FROM public.quote_items WHERE id = p_quote_item_id;
  -- The picked line must be on this ticket's job quote section, for this line's product, on a
  -- live quote of the ticket's own customer, with a usable price (zero or above, finite, whole
  -- cents). The same rule decides at billing whether the stored pick still counts.
  IF NOT FOUND
     OR v_quote_item.section_id IS DISTINCT FROM v_section
     OR v_quote_item.product_id IS DISTINCT FROM v_line.product_id
     OR NOT (v_quote_item.price_per_unit >= 0
             AND v_quote_item.price_per_unit < 'Infinity'::numeric
             AND v_quote_item.price_per_unit = ROUND(v_quote_item.price_per_unit, 2))
     OR NOT public._blend_quote_pick_valid_20261020(
              v_section, v_ticket.customer_id, v_line.product_id, (v_quote_item.price_per_unit * 100)::bigint) THEN
    RAISE EXCEPTION 'BLEND_TICKET_QUOTE_PRICE_INVALID_CHOICE: that price is not on this ticket''s quote for this product';
  END IF;
  v_price_cents := (v_quote_item.price_per_unit * 100)::bigint;

  -- The line triggers still refuse a ticket with a live invoice, an order link or an
  -- application record; this changes the one price column and nothing else. The flag lets the
  -- column guard (_guard_blend_ticket_price_pick_20261020) accept this one write.
  PERFORM set_config('app.crx_blend_quote_price_pick', '1', true);
  UPDATE public.blend_ticket_products
     SET unit_price_cents = v_price_cents
   WHERE id = v_line.id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM set_config('app.crx_blend_quote_price_pick', '', true);
  IF v_rows <> 1 THEN RAISE EXCEPTION 'BLEND_TICKET_PRODUCT_NOT_UPDATED'; END IF;

  INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id)
  VALUES (
    'blend_ticket_price_picked',
    'Quoted price $' || to_char(v_price_cents / 100.0, 'FM999999990.00') || ' picked for '
      || COALESCE(v_line.product_name, 'a product') || ' on blend ticket ' || COALESCE(v_ticket.ticket_number, ''),
    v_actor, 'blend_ticket', v_ticket.id
  );

  v_result := jsonb_build_object(
    'success', true,
    'blend_ticket_id', v_ticket.id,
    'blend_ticket_product_id', v_line.id,
    'quote_item_id', v_quote_item.id,
    'unit_price_cents', v_price_cents
  );
  PERFORM public.save_idempotency(p_idempotency_key, 'set_blend_ticket_product_quote_price', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'set_blend_ticket_product_quote_price', v_fingerprint);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_blend_ticket_billing_status(
  p_blend_ticket_id uuid,
  p_payment_status text DEFAULT NULL::text,
  p_performed_by uuid DEFAULT auth.uid(),
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_replay jsonb;
  v_result json;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: update_blend_ticket_billing_status requires p_idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  PERFORM require_admin_or_sales_rep();
  PERFORM public._require_blend_tickets_page();
  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'blend_ticket_id', p_blend_ticket_id, 'payment_status', p_payment_status));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'update_blend_ticket_billing_status', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL AND jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID';
  END IF;
  IF v_replay IS NULL THEN
    PERFORM public._require_own_blend_tickets(ARRAY[p_blend_ticket_id]);
  END IF;
  v_result := public._update_blend_ticket_billing_status_replay_impl_20261015(p_blend_ticket_id, p_payment_status, p_performed_by, p_idempotency_key);
  -- Once more after the write: a ticket that did not exist at the first check is refused too.
  IF v_replay IS NULL THEN
    PERFORM public._require_own_blend_tickets(ARRAY[p_blend_ticket_id]);
  END IF;
  -- A {success: false} answer is returned before any write, with no receipt: nothing to bind.
  IF v_replay IS NULL AND (v_result::jsonb -> 'success') IS DISTINCT FROM 'false'::jsonb THEN
    PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'update_blend_ticket_billing_status', v_fingerprint);
  END IF;
  RETURN v_result;
END;
$function$;

-- Direct table changes follow the same rule. Tickets first, then their lines, as the app locks them.
ALTER POLICY blend_tickets_office_update ON public.blend_tickets
  USING (public.can_change_blend_ticket(uploaded_by, salesman_id))
  WITH CHECK (public.can_change_blend_ticket(uploaded_by, salesman_id));
-- Reading stays as it was: the two "all" rules also covered reading, so each gets a read rule of its own first.
CREATE POLICY blend_ticket_products_office_select ON public.blend_ticket_products
  FOR SELECT TO authenticated
  USING (public.is_admin() OR public.is_sales_rep());
CREATE POLICY blend_ticket_fields_office_select ON public.blend_ticket_fields
  FOR SELECT TO authenticated
  USING (public.is_admin() OR public.is_sales_rep());

ALTER POLICY blend_ticket_products_office_all ON public.blend_ticket_products
  USING (EXISTS (SELECT 1 FROM public.blend_tickets bt WHERE bt.id = blend_ticket_products.blend_ticket_id
                    AND public.can_change_blend_ticket(bt.uploaded_by, bt.salesman_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.blend_tickets bt WHERE bt.id = blend_ticket_products.blend_ticket_id
                    AND public.can_change_blend_ticket(bt.uploaded_by, bt.salesman_id)));
ALTER POLICY blend_ticket_fields_office_all ON public.blend_ticket_fields
  USING (EXISTS (SELECT 1 FROM public.blend_tickets bt WHERE bt.id = blend_ticket_fields.blend_ticket_id
                    AND public.can_change_blend_ticket(bt.uploaded_by, bt.salesman_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.blend_tickets bt WHERE bt.id = blend_ticket_fields.blend_ticket_id
                    AND public.can_change_blend_ticket(bt.uploaded_by, bt.salesman_id)));

-- Stored photos. Reading them is unchanged.
DROP POLICY blend_ticket_images_insert ON storage.objects;
DROP POLICY blend_ticket_images_update ON storage.objects;
DROP POLICY blend_ticket_images_delete ON storage.objects;
CREATE POLICY blend_ticket_images_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'blend-ticket-images'
    AND (public.is_admin()
         OR (public.is_sales_rep() AND public.can_change_blend_ticket_photo(name, true)))
  );
CREATE POLICY blend_ticket_images_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'blend-ticket-images'
    AND (public.is_admin()
         OR (public.is_sales_rep() AND public.can_change_blend_ticket_photo(name, owner_id = (SELECT auth.uid())::text)))
  )
  WITH CHECK (
    bucket_id = 'blend-ticket-images'
    AND (public.is_admin()
         OR (public.is_sales_rep() AND public.can_change_blend_ticket_photo(name, owner_id = (SELECT auth.uid())::text)))
  );
CREATE POLICY blend_ticket_images_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'blend-ticket-images'
    AND (public.is_admin()
         OR (public.is_sales_rep() AND public.can_change_blend_ticket_photo(name, owner_id = (SELECT auth.uid())::text)))
  );

-- Who entered a ticket now decides who may change it, so only an admin (or a server job with no user) changes it.
CREATE FUNCTION public._guard_blend_ticket_uploader()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'BLEND_TICKET_UPLOADER_LOCKED: only an admin can change who entered a blend ticket' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public._guard_blend_ticket_uploader() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER blend_tickets_guard_uploader
  BEFORE UPDATE OF uploaded_by ON public.blend_tickets
  FOR EACH ROW WHEN (OLD.uploaded_by IS DISTINCT FROM NEW.uploaded_by)
  EXECUTE FUNCTION public._guard_blend_ticket_uploader();

-- Row security reads the ticket as it was when the statement began. A direct change can then wait on the ticket's lock,
-- so ask again once the lock is held. Only direct changes: the functions above run as their owner and already asked.
CREATE FUNCTION public._guard_blend_ticket_line_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  PERFORM public._require_own_blend_tickets(CASE TG_OP
    WHEN 'INSERT' THEN ARRAY[NEW.blend_ticket_id]
    WHEN 'DELETE' THEN ARRAY[OLD.blend_ticket_id]
    ELSE ARRAY[OLD.blend_ticket_id, NEW.blend_ticket_id]
  END);
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$function$;
REVOKE ALL ON FUNCTION public._guard_blend_ticket_line_owner() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER blend_ticket_products_guard_owner
  BEFORE INSERT OR UPDATE OR DELETE ON public.blend_ticket_products
  FOR EACH ROW WHEN (current_user = 'authenticated')
  EXECUTE FUNCTION public._guard_blend_ticket_line_owner();
CREATE TRIGGER blend_ticket_fields_guard_owner
  BEFORE INSERT OR UPDATE OR DELETE ON public.blend_ticket_fields
  FOR EACH ROW WHEN (current_user = 'authenticated')
  EXECUTE FUNCTION public._guard_blend_ticket_line_owner();

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.blend_ticket_owner_tx') IS NULL THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.blend_ticket_owner_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT count(*) FROM pg_proc o WHERE o.pronamespace = 'public'::regnamespace AND o.proname IN (
        'batch_approve_blend_tickets',
        'batch_reject_blend_tickets',
        'save_blend_ticket',
        'save_blend_ticket_fields',
        'create_application_record_from_blend_ticket',
        'set_blend_ticket_product_quote_price',
        'update_blend_ticket_billing_status')) <> 7 THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_POSTFLIGHT: expected exactly one version of each function';
  END IF;
  SELECT string_agg(s.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.batch_approve_blend_tickets(uuid[],uuid,text)', 'b860d839754fa4ff1f3e94f4a10a895c'),
      ('public.batch_reject_blend_tickets(uuid[],uuid,text)', '8fc82562faf455c8caac7f7b3cbdada7'),
      ('public.save_blend_ticket(uuid,jsonb,jsonb,uuid,text)', '67ba72285d1fe9e0d21c5188ae3d9d55'),
      ('public.save_blend_ticket_fields(uuid,jsonb,uuid,text)', '8d97c669f08663d7adb7266bbcd25a27'),
      ('public.create_application_record_from_blend_ticket(uuid,uuid,text)', '74c6cf955cfe806839aec2c3b804c159'),
      ('public.set_blend_ticket_product_quote_price(uuid,uuid,uuid,text)', '9a1af5493063ad669acd33304d0ef6cd'),
      ('public.update_blend_ticket_billing_status(uuid,text,uuid,text)', 'd33e993ced3eb7302c5cf0834bf60339')) AS s(sig, md5)
   WHERE (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END) FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)) IS DISTINCT FROM s.md5;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_POSTFLIGHT: not the reviewed body (missing, drifted or already replaced): %', v_bad;
  END IF;
  IF (SELECT md5(string_agg(concat_ws('|', tablename, policyname, permissive, roles::text, cmd, qual, with_check), chr(10) ORDER BY tablename, policyname))
        FROM pg_policies WHERE (schemaname = 'public' AND tablename IN ('blend_tickets', 'blend_ticket_products', 'blend_ticket_fields'))
           OR (schemaname = 'storage' AND tablename = 'objects' AND policyname LIKE 'blend\_ticket\_images\_%')) IS DISTINCT FROM '4874c008e0cf13402e5d74dcd32548f3' THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_POSTFLIGHT: the row security rules are not the reviewed ones';
  END IF;
END;
$postflight$;

-- The added objects: owned like the functions that call them, who may run them, and that the trigger is on.
DO $added$
DECLARE
  v_fn regprocedure;
BEGIN
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('can_change_blend_ticket', 'can_change_blend_ticket_photo', '_require_blend_tickets_page', '_require_own_blend_tickets', '_guard_blend_ticket_uploader',
                          '_guard_blend_ticket_line_owner')
        AND p.prosecdef
        AND p.proowner = (SELECT o.proowner FROM pg_proc o WHERE o.oid = 'public.save_blend_ticket(uuid,jsonb,jsonb,uuid,text)'::regprocedure)) <> 6 THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_POSTFLIGHT: the added functions differ in owner, security or number';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY[
    'public._require_blend_tickets_page()'::regprocedure,
    'public._require_own_blend_tickets(uuid[])'::regprocedure,
    'public._guard_blend_ticket_uploader()'::regprocedure,
    'public._guard_blend_ticket_line_owner()'::regprocedure
  ] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'BLEND_TICKET_OWNER_POSTFLIGHT: % must stay private', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY[
    'public.can_change_blend_ticket(uuid,uuid)'::regprocedure,
    'public.can_change_blend_ticket_photo(text,boolean)'::regprocedure
  ] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'BLEND_TICKET_OWNER_POSTFLIGHT: % grants differ', v_fn;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_trigger t WHERE t.tgenabled = 'O' AND (t.tgrelid, t.tgname::text) IN (
        ('public.blend_tickets'::regclass, 'blend_tickets_guard_uploader'),
        ('public.blend_ticket_products'::regclass, 'blend_ticket_products_guard_owner'),
        ('public.blend_ticket_fields'::regclass, 'blend_ticket_fields_guard_owner'))) <> 3 THEN
    RAISE EXCEPTION 'BLEND_TICKET_OWNER_POSTFLIGHT: an owner trigger is missing or off';
  END IF;
END;
$added$;
