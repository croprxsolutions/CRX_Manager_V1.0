-- Reverse of 20270502120000_split_draft_cancel_and_resave_guard. Run as ONE transaction (psql -1), after the screen is rolled back.
-- Puts back the 20260720233000 save function byte for byte and the 20270430110100 activity_insert policy, and removes
-- cancel_field_app_split_draft and the split draft trigger on invoices. Cancelled invoices and their Timeline entries stay as they are. Changes no rows.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE split_draft_cancel_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $tx$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.split_draft_cancel_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.split_draft_cancel_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_REVERSE: run this file as one transaction (psql -1)';
  END IF;
END
$tx$;

DO $pre$
BEGIN
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('save_field_app_split_invoice', 'cancel_field_app_split_draft', '_refuse_split_draft_removal')) <> 3
     OR (SELECT count(*) FROM (VALUES
           ('public.save_field_app_split_invoice(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text)', '4a36aa971f6bda51eb08dd178a5255ba', ARRAY['authenticated', 'postgres', 'service_role']),
           ('public.cancel_field_app_split_draft(uuid,jsonb,text,uuid,text)', 'd39fcaba1b68b5db841b5cc8bd1fb0ff', ARRAY['authenticated', 'postgres']),
           ('public._refuse_split_draft_removal()', '5f69ba04e0c75ee496192a381ed354bc', ARRAY['postgres'])) f(signature, body_md5, grantees)
         JOIN pg_proc p ON p.oid = to_regprocedure(f.signature)
        WHERE md5(replace(p.prosrc, chr(13), '')) = f.body_md5 AND p.proowner = 'postgres'::regrole AND p.prosecdef
          AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
          AND ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                      FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1) = f.grantees) <> 3
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.invoices'::regclass AND tgname = 'trg_refuse_split_draft_removal'
                      AND tgfoid = to_regprocedure('public._refuse_split_draft_removal()')) THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_REVERSE: the new functions are not in place (not applied, changed since, or already reversed)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a'
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) = '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ''fieldappsplitdraftcancelled''::text))') THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_REVERSE: activity_insert was changed since; reverse that change first';
  END IF;
END
$pre$;

DROP TRIGGER trg_refuse_split_draft_removal ON public.invoices;
DROP FUNCTION public._refuse_split_draft_removal();
DROP FUNCTION public.cancel_field_app_split_draft(uuid, jsonb, text, uuid, text);

CREATE OR REPLACE FUNCTION public.save_field_app_split_invoice(
  p_billing_set_id         uuid,
  p_source_job_id          uuid,
  p_invoice                jsonb,
  p_fields                 jsonb,
  p_lines                  jsonb,
  p_performed_by           uuid,
  p_application_service_id  uuid DEFAULT NULL,
  p_idempotency_key        text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_actor        uuid := auth.uid();
  v_request_hash text;
  v_cached       jsonb;
  v_set_group    uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH: p_performed_by must match the authenticated user';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true
                   AND role IN ('admin', 'sales_rep')) THEN
    RAISE EXCEPTION 'Not authorized: active admin or sales role required to save field application invoices';
  END IF;

  -- Feature-flag gate (Codex round-2 P1, 2026-07-18): this money RPC is granted to
  -- `authenticated`, so while the migrations are applied but the flag is OFF a direct
  -- PostgREST call could still create split invoices even though the page/nav are hidden.
  -- Refuse unless per_line_split_billing_enabled is explicitly 'true' in app_settings.
  IF COALESCE((SELECT setting_value FROM app_settings
                WHERE setting_key = 'per_line_split_billing_enabled'), 'false') <> 'true' THEN
    RAISE EXCEPTION 'SPLIT_BILLING_DISABLED: per-line split billing is not enabled'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Deterministic fingerprint of the request payload — a same-key retry with a
  -- CHANGED payload must be rejected, not silently replayed (mirrors
  -- post_invoice_group's IDEMPOTENCY_PAYLOAD_CONFLICT check).
  v_request_hash := md5(
    coalesce(p_billing_set_id::text, '') || '|' ||
    coalesce(p_source_job_id::text, '')  || '|' ||
    coalesce(p_invoice::text, '')        || '|' ||
    coalesce(p_fields::text, '')         || '|' ||
    coalesce(p_lines::text, '')          || '|' ||
    coalesce(p_application_service_id::text, '')
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('save_field_app_split_invoice:' || p_idempotency_key, 0));
    v_cached := check_idempotency(p_idempotency_key, 'save_field_app_split_invoice');
    IF v_cached IS NOT NULL THEN
      IF v_cached->>'request_hash' IS DISTINCT FROM v_request_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_CONFLICT';
      END IF;
      RETURN v_cached;
    END IF;
  END IF;

  -- Re-save: serialize on the set's immutable group id, then anchor-then-full-set
  -- FOR UPDATE the child invoices and assert none is posted/voided (same order as
  -- the live save/post wrappers).
  IF p_billing_set_id IS NOT NULL THEN
    SELECT invoice_group_id INTO v_set_group
      FROM field_app_billing_sets WHERE id = p_billing_set_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Billing set not found: %', p_billing_set_id;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(v_set_group, p_billing_set_id)::text, 0));

    PERFORM 1 FROM invoices
      WHERE field_app_billing_set_id = p_billing_set_id AND deleted_at IS NULL
      ORDER BY id LIMIT 1 FOR UPDATE;

    PERFORM 1 FROM invoices
      WHERE field_app_billing_set_id = p_billing_set_id AND deleted_at IS NULL
      ORDER BY id FOR UPDATE;

    -- Only a genuinely COMMITTED member (posted/paid/overdue) blocks a re-save. Fable-adversarial
    -- BLOCKER: 'cancelled'/'voided' are TERMINAL, not editable money — a child voided/cancelled via the
    -- live void_invoice stays attached (that path never detaches it), so blocking on them left the whole
    -- set uneditable forever and its co-owner's share unbillable. Exclude them here; the impl's PASS-2
    -- reuse (below) skips a non-editable child and mints a fresh one for a still-member customer.
    IF EXISTS (SELECT 1 FROM invoices
                WHERE field_app_billing_set_id = p_billing_set_id
                  AND deleted_at IS NULL
                  AND status NOT IN ('draft', 'unposted', 'cancelled', 'voided')) THEN
      RAISE EXCEPTION 'Cannot edit split billing set — a member invoice is already posted';
    END IF;
  END IF;

  RETURN public._save_field_app_split_invoice_impl(
    p_billing_set_id, p_source_job_id, p_invoice, p_fields, p_lines,
    p_performed_by, p_application_service_id, p_idempotency_key, v_request_hash
  );
END;
$fn$;

COMMENT ON FUNCTION public.save_field_app_split_invoice(uuid, uuid, jsonb, jsonb, jsonb, uuid, uuid, text) IS
  'Per-line split billing: SECURITY DEFINER save path. Builds a field_app_billing_set + lines, calls the shared compute_line_split_allocation engine, writes one draft child invoice per customer (invoice_items + invoice_line_shares + compat invoice_shares self-100% row), suppresses $0 children (send_disposition), and asserts the spec-5 SUM invariants. Posting stays post_invoice_group. Flag-gated, no caller until the Phase-5 UI ships OFF by default.';

ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type)
              AND event_type NOT LIKE 'po\_%'
              AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched'));

DO $post$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
       WHERE oid = to_regprocedure('public.save_field_app_split_invoice(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text)'))
       IS DISTINCT FROM '82003fe2895aa1d7c7810559f4fb771a'
     OR to_regproc('public.cancel_field_app_split_draft') IS NOT NULL OR to_regproc('public._refuse_split_draft_removal') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.invoices'::regclass AND tgname = 'trg_refuse_split_draft_removal')
     OR NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a'
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) = '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])))') THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_REVERSE: the earlier function or policy was not restored exactly';
  END IF;
END
$post$;
