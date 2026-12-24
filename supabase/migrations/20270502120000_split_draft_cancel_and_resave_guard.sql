-- Written 2026-12-22. STATUS: NOT APPLIED (local candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270502120000_split_draft_cancel_and_resave_guard.md.
--
-- WHY (#4430, #4461; Mason, 2026-12-22): an admin cancels a whole saved split draft, and a split that was cancelled stays cancelled.
--
-- WHAT:
--   1. cancel_field_app_split_draft (new): an active admin cancels every open invoice of one split, or none. It must match the
--      invoices and versions the admin saw, and it writes the reason on each customer's Timeline in the same transaction.
--   2. save_field_app_split_invoice: a split can be saved again only while every invoice in it is an open draft
--      (SPLIT_DRAFT_CLOSED), and the ownership check covers its deleted invoices too (SPLIT_SET_NOT_OWNED).
--   3. activity_insert: the event kind field_app_split_draft_cancelled is written only by the database, in any spelling that reads the same.
--   4. invoices: a trigger refuses to delete, cancel or void an open split draft unless that same transaction wrote its
--      cancellation entry (SPLIT_DRAFT_USE_CANCEL). Only cancel_field_app_split_draft writes one, so no other path skips the
--      version check or the reason. A re-save that drops a payer takes that invoice off the split and is not affected.
--
-- NOT CHANGED: _save_field_app_split_invoice_impl, delete_invoices, post_invoice_group and every void function; every row.
--   Those functions still handle every other invoice, and still void a posted invoice of a split.
--
-- HOW: save_field_app_split_invoice is the 20260720233000 body with only its re-save block replaced. That block let a split
--   with a voided or cancelled invoice be saved again, because it was then the only way to bill the rest. Now an admin cancels
--   what is left and the work is billed on a new split, or as a regular field invoice when it came from a job.
--
-- ROLLBACK: scripts/smoke/split-draft-cancel-reverse.sql, as its own reviewed migration. Roll the screen back first. No data to restore.
--
-- idempotency-body-check: exempt -- the cancel uses _claim_bound_lifecycle_idempotency; the save checks its key and its impl records it, unchanged.
--
-- ORDERING: after 20270430110100, whose activity_insert policy this extends. Not re-runnable.

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE split_draft_cancel_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $tx$
BEGIN
  -- Statement by statement (autocommit) the marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.split_draft_cancel_tx') IS NULL THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  -- Keep this a second IF: joined with OR it fails on the missing table instead.
  IF (SELECT transaction_id FROM pg_temp.split_draft_cancel_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
END
$tx$;

DO $preflight$
DECLARE
  v_fn record;
  v_oid oid;
  v_path CONSTANT text[] := ARRAY['search_path=public, pg_temp'];
BEGIN
  IF to_regproc('public.cancel_field_app_split_draft') IS NOT NULL OR to_regproc('public._refuse_split_draft_removal') IS NOT NULL THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_PREFLIGHT: already applied';
  END IF;
  -- The function replaced here, and the ones the new rules rely on.
  FOR v_fn IN SELECT * FROM (VALUES
      ('public.save_field_app_split_invoice(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text)', '82003fe2895aa1d7c7810559f4fb771a', v_path, ARRAY['authenticated', 'owner', 'service_role']),
      ('public._save_field_app_split_invoice_impl(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text,text)', '64acc9fc21ce7d251c34cefde4ac3ff9', v_path, ARRAY['owner']),
      ('public.delete_invoices(uuid[],uuid,text)', '769179e96bd9feee265577f66a317625', v_path, ARRAY['authenticated', 'owner', 'service_role']),
      ('public._delete_invoices_split_provenance_impl_20260719(uuid[],uuid,text)', '1ecacaa50f866e09cf504e1cdec93a46', v_path, ARRAY['owner']),
      ('public._claim_bound_lifecycle_idempotency(text,text,text,text,jsonb)', '0d6fe6c0c9ea71f11ce8cc233665eba2', v_path, ARRAY['owner']),
      ('public._bind_completed_lifecycle_idempotency(text,text,text,text,jsonb,jsonb)', '5c72187a25c2a5b7c807edda36bac2cd', v_path, ARRAY['owner']),
      ('public._invoice_post_version(uuid)', 'd351f2e930ff7196550c12bfca01dfbe', v_path || 'TimeZone=UTC'::text, ARRAY['owner', 'service_role']),
      ('public._lock_invoice_post_inputs(uuid[])', 'c319e7a8162f4a78b453c7632da5dab2', v_path, ARRAY['owner', 'service_role']),
      ('public.require_admin()', '83dbda095d67a37031d5cd093a605a78', v_path, ARRAY['authenticated', 'owner', 'service_role'])) f(signature, body_md5, config, grantees)
  LOOP
    v_oid := to_regprocedure(v_fn.signature);
    IF v_oid IS NULL OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = split_part(split_part(v_fn.signature, '(', 1), '.', 2)) <> 1
       OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM v_fn.body_md5
       OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_oid)
       OR (SELECT proconfig FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM v_fn.config
       OR (SELECT array_agg(g.who ORDER BY g.who) FROM (
             SELECT DISTINCT CASE WHEN a.grantee = p.proowner THEN 'owner' WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS who
               FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
              WHERE p.oid = v_oid AND a.privilege_type = 'EXECUTE') g) IS DISTINCT FROM v_fn.grantees THEN
      RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_PREFLIGHT: % is not the reviewed function (missing, changed, or different grants)', v_fn.signature;
    END IF;
  END LOOP;
  IF has_any_column_privilege('authenticated', 'public.invoices', 'INSERT, UPDATE') OR has_table_privilege('authenticated', 'public.invoices', 'DELETE') THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_PREFLIGHT: signed-in users can write invoices directly, which would go around these rules';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a'
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) = '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])))')
     OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a', '*')) <> 1 THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_PREFLIGHT: activity_insert is not the 20270430110100 policy';
  END IF;
END;
$preflight$;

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

  -- Re-save (20270501110000): serialize on the set's immutable group id, lock every invoice still linked to it, then allow it
  -- only while each one still in the split is an open draft. An invoice is still in the split while it carries the group id,
  -- deleted or not: a payer dropped by a re-save, or one replaced by an earlier rebuild, no longer does.
  IF p_billing_set_id IS NOT NULL THEN
    SELECT invoice_group_id INTO v_set_group
      FROM field_app_billing_sets WHERE id = p_billing_set_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Billing set not found: %', p_billing_set_id;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(v_set_group, p_billing_set_id)::text, 0));

    PERFORM 1 FROM invoices
      WHERE field_app_billing_set_id = p_billing_set_id
      ORDER BY id FOR UPDATE;

    -- Read again after the waits. Ownership comes before the state, so another rep learns nothing about the split.
    IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role = 'admin')
       AND EXISTS (SELECT 1 FROM invoices
                    WHERE field_app_billing_set_id = p_billing_set_id
                      AND invoice_group_id IS NOT NULL
                      AND NOT (salesman_id IS NOT DISTINCT FROM v_actor
                               OR (salesman_id IS NULL AND created_by IS NOT DISTINCT FROM v_actor))) THEN
      RAISE EXCEPTION 'SPLIT_SET_NOT_OWNED: this split belongs to another sales rep'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM invoices
                    WHERE field_app_billing_set_id = p_billing_set_id AND invoice_group_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM invoices
                   WHERE field_app_billing_set_id = p_billing_set_id
                     AND CASE WHEN invoice_group_id IS NOT NULL
                              THEN deleted_at IS NOT NULL OR status NOT IN ('draft', 'unposted')
                              ELSE deleted_at IS NULL AND status NOT IN ('draft', 'unposted', 'cancelled', 'voided') END) THEN
      RAISE EXCEPTION 'SPLIT_DRAFT_CLOSED: an invoice in this split was cancelled, deleted, voided or posted, so the split cannot be saved again';
    END IF;
  END IF;

  RETURN public._save_field_app_split_invoice_impl(
    p_billing_set_id, p_source_job_id, p_invoice, p_fields, p_lines,
    p_performed_by, p_application_service_id, p_idempotency_key, v_request_hash
  );
END;
$fn$;

COMMENT ON FUNCTION public.save_field_app_split_invoice(uuid, uuid, jsonb, jsonb, jsonb, uuid, uuid, text) IS
  'Per-line split billing: SECURITY DEFINER save path. Builds a field_app_billing_set + lines, calls the shared compute_line_split_allocation engine, writes one draft child invoice per customer (invoice_items + invoice_line_shares + compat invoice_shares self-100% row), suppresses $0 children (send_disposition), and asserts the spec-5 SUM invariants. An existing set is saved again only while every invoice in it is an open draft. Posting stays post_invoice_group. Flag-gated.';

-- Cancels every open invoice of one saved split, or none. p_expected_versions is {invoice id: invoice_post_version} for the open
-- drafts the admin saw. The reason is not part of the request the key is bound to: a retry after a lost reply returns the first
-- answer, with the first reason.
CREATE FUNCTION public.cancel_field_app_split_draft(
  p_billing_set_id    uuid,
  p_expected_versions jsonb,
  p_reason            text,
  p_performed_by      uuid,
  p_idempotency_key   text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_contract CONSTANT text := 'cancel_field_app_split_draft_v1';
  v_reason text := btrim(p_reason, E' \t\r\n');
  v_expected jsonb;
  v_expected_ids uuid[];
  v_request jsonb;
  v_fingerprint text;
  v_replay jsonb;
  v_set_group uuid;
  v_ids uuid[];
  v_deleted integer;
  v_result jsonb;
BEGIN
  PERFORM public.require_admin();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS DISTINCT FROM v_actor THEN RAISE EXCEPTION 'ACTOR_MISMATCH'; END IF;
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: cancel_field_app_split_draft' USING ERRCODE = '22023';
  END IF;
  IF p_billing_set_id IS NULL THEN
    RAISE EXCEPTION 'SPLIT_CANCEL_SET_REQUIRED: choose the split to cancel' USING ERRCODE = '22023';
  END IF;
  -- Something a person can read: a letter or a number. Characters that show nothing do not count (four of them pass as letters).
  IF v_reason IS NULL OR regexp_replace(v_reason, '[\u115F\u1160\u3164\uFFA0]', '', 'g') !~ '[[:alnum:]]' THEN
    RAISE EXCEPTION 'SPLIT_CANCEL_REASON_REQUIRED: enter a reason in words' USING ERRCODE = '22023';
  END IF;

  -- The same rules and spelling of the version map as post_invoice_group.
  IF p_expected_versions IS NULL OR jsonb_typeof(p_expected_versions) <> 'object'
     OR p_expected_versions = '{}'::jsonb
     OR EXISTS (
       SELECT 1 FROM jsonb_each(p_expected_versions) e
        WHERE e.key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           OR jsonb_typeof(e.value) <> 'string'
           OR (e.value #>> '{}') !~ '[^[:space:]]'
     ) THEN
    RAISE EXCEPTION 'INVOICE_VERSION_REQUIRED: cancel_field_app_split_draft needs the version of every open invoice in the split the screen loaded'
      USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT e.key::uuid) <> count(*) FROM jsonb_each(p_expected_versions) e) THEN
    RAISE EXCEPTION 'INVOICE_VERSION_REQUIRED: cancel_field_app_split_draft was sent the same invoice twice'
      USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_object_agg(e.key::uuid::text, e.value), array_agg(e.key::uuid ORDER BY e.key::uuid)
    INTO v_expected, v_expected_ids
    FROM jsonb_each(p_expected_versions) e;

  v_request := jsonb_build_object(
    'contract_version', v_contract,
    'actor_id', v_actor,
    'billing_set_id', p_billing_set_id,
    'expected_versions', v_expected
  );
  v_fingerprint := md5(v_request::text);
  v_replay := public._claim_bound_lifecycle_idempotency(
    p_idempotency_key, 'cancel_field_app_split_draft', v_contract, v_fingerprint, v_request);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;

  SELECT invoice_group_id INTO v_set_group FROM public.field_app_billing_sets WHERE id = p_billing_set_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SPLIT_CANCEL_NOT_FOUND: this split was not found';
  END IF;

  -- Same locks, same order, as a save and a group post: the group, its invoices, then what an invoice's version covers.
  PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(v_set_group, p_billing_set_id)::text, 0));
  PERFORM 1 FROM public.invoices WHERE field_app_billing_set_id = p_billing_set_id ORDER BY id FOR UPDATE;
  SELECT array_agg(id ORDER BY id) INTO v_ids
    FROM public.invoices
   WHERE field_app_billing_set_id = p_billing_set_id AND invoice_group_id IS NOT NULL
     AND deleted_at IS NULL AND status IN ('draft', 'unposted');
  PERFORM 1 FROM public.invoice_items WHERE invoice_id = ANY (v_ids) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.invoice_shares WHERE invoice_id = ANY (v_ids) ORDER BY id FOR UPDATE;
  PERFORM public._lock_invoice_post_inputs(COALESCE(v_ids, '{}'::uuid[]));

  -- The waits above can outlast the admin's access.
  PERFORM public.require_admin();

  IF EXISTS (SELECT 1 FROM public.invoices
              WHERE field_app_billing_set_id = p_billing_set_id AND deleted_at IS NULL
                AND status NOT IN ('draft', 'unposted', 'cancelled', 'voided')) THEN
    RAISE EXCEPTION 'SPLIT_CANCEL_POSTED: an invoice in this split is posted. Nothing was cancelled.';
  END IF;
  IF v_ids IS NULL THEN
    RAISE EXCEPTION 'SPLIT_CANCEL_NOTHING_LEFT: this split has no open draft left. Nothing was cancelled.';
  END IF;
  IF v_ids IS DISTINCT FROM v_expected_ids
     OR EXISTS (SELECT 1 FROM unnest(v_ids) AS member(invoice_id)
                 WHERE public._invoice_post_version(member.invoice_id) IS DISTINCT FROM v_expected ->> member.invoice_id::text) THEN
    RAISE EXCEPTION 'INVOICE_CHANGED_SINCE_LOADED: this split changed after this screen loaded it. Nothing was cancelled.';
  END IF;

  -- Written first: trg_refuse_split_draft_removal lets a split draft go only when this entry exists. All of it commits or none.
  INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id, created_at)
  SELECT 'field_app_split_draft_cancelled',
         'Split draft ' || COALESCE(NULLIF(btrim(i.invoice_number), ''), 'with no number') || ' cancelled. Reason: ' || v_reason,
         v_actor, 'invoice', i.id, i.customer_id, transaction_timestamp()
    FROM public.invoices i
   WHERE i.id = ANY (v_ids)
   ORDER BY i.id;

  -- Its own statement: the check below has to see what the delete did.
  v_deleted := public.delete_invoices(v_ids, v_actor, NULL::text);
  IF v_deleted IS DISTINCT FROM cardinality(v_ids)
     OR EXISTS (SELECT 1 FROM public.invoices WHERE id = ANY (v_ids) AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'SPLIT_CANCEL_INCOMPLETE: not every invoice could be cancelled. Nothing was cancelled.';
  END IF;

  v_result := jsonb_build_object(
    'billing_set_id', p_billing_set_id,
    'invoice_ids', to_jsonb(v_ids),
    'cancelled_count', cardinality(v_ids),
    'reason', v_reason
  );
  PERFORM public._bind_completed_lifecycle_idempotency(
    p_idempotency_key, 'cancel_field_app_split_draft', v_contract, v_fingerprint, v_request, v_result);
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.cancel_field_app_split_draft(uuid, jsonb, text, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_field_app_split_draft(uuid, jsonb, text, uuid, text) TO authenticated;
COMMENT ON FUNCTION public.cancel_field_app_split_draft(uuid, jsonb, text, uuid, text) IS
  'Admin only. Cancels every open invoice of one saved split draft or none, bound to the invoice versions the admin saw, and records the reason on each customer''s Timeline in the same transaction.';

CREATE FUNCTION public._refuse_split_draft_removal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.activity_feed a
     WHERE a.event_type = 'field_app_split_draft_cancelled' AND a.related_entity_type = 'invoice'
       AND a.related_entity_id = OLD.id AND a.customer_id = OLD.customer_id AND a.created_at = transaction_timestamp()
  ) THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_USE_CANCEL: invoice % is part of a split draft. An admin cancels the whole split with Cancel draft on Split Billing. Nothing was changed.',
      COALESCE(NULLIF(btrim(OLD.invoice_number), ''), 'with no number');
  END IF;
  RETURN NEW;
END;
$guard$;
REVOKE ALL ON FUNCTION public._refuse_split_draft_removal() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION public._refuse_split_draft_removal() IS
  'Trigger function: an open invoice of a split draft is deleted, cancelled or voided only by cancel_field_app_split_draft.';

CREATE TRIGGER trg_refuse_split_draft_removal
  BEFORE UPDATE ON public.invoices
  FOR EACH ROW
  WHEN (OLD.field_app_billing_set_id IS NOT NULL AND OLD.invoice_group_id IS NOT NULL
        AND OLD.deleted_at IS NULL AND OLD.status IN ('draft', 'unposted')
        AND NEW.field_app_billing_set_id IS NOT NULL
        AND (NEW.deleted_at IS NOT NULL OR NEW.status IN ('cancelled', 'voided')))
  EXECUTE FUNCTION public._refuse_split_draft_removal();

ALTER POLICY activity_insert ON public.activity_feed
  WITH CHECK (performed_by = (SELECT auth.uid()) AND event_type NOT LIKE 'auth\_password\_reset%'
              AND event_type <> 'duplicate_check_recorded_anyway'
              AND NOT public._activity_is_billing(event_type, related_entity_type)
              AND event_type NOT LIKE 'po\_%'
              AND event_type NOT IN ('job_assigned', 'job_location_dispatched', 'job_location_undispatched')
              -- The Timeline turns underscores into spaces, so a different spelling would read the same.
              AND regexp_replace(lower(event_type), '[^a-z]', '', 'g') <> 'fieldappsplitdraftcancelled');

DO $postflight$
DECLARE
  v_fn record;
BEGIN
  FOR v_fn IN SELECT * FROM (VALUES
      ('public.save_field_app_split_invoice(uuid,uuid,jsonb,jsonb,jsonb,uuid,uuid,text)', '4a36aa971f6bda51eb08dd178a5255ba', ARRAY['authenticated', 'owner', 'service_role']),
      ('public.cancel_field_app_split_draft(uuid,jsonb,text,uuid,text)', 'd39fcaba1b68b5db841b5cc8bd1fb0ff', ARRAY['authenticated', 'owner']),
      ('public._refuse_split_draft_removal()', '5f69ba04e0c75ee496192a381ed354bc', ARRAY['owner'])) f(signature, body_md5, grantees)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p
         WHERE p.oid = to_regprocedure(v_fn.signature) AND p.proowner = 'postgres'::regrole AND p.prosecdef
           AND md5(replace(p.prosrc, chr(13), '')) = v_fn.body_md5
           AND p.proconfig = ARRAY['search_path=public, pg_temp']::text[]
           AND (SELECT array_agg(g.who ORDER BY g.who) FROM (
                 SELECT DISTINCT CASE WHEN a.grantee = p.proowner THEN 'owner' WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS who
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE') g) = v_fn.grantees)
       OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = split_part(split_part(v_fn.signature, '(', 1), '.', 2)) <> 1 THEN
      RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_POSTFLIGHT: % is not as reviewed', v_fn.signature;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
        WHERE t.tgrelid = 'public.invoices'::regclass AND t.tgname = 'trg_refuse_split_draft_removal' AND t.tgenabled = 'O'
          AND t.tgfoid = to_regprocedure('public._refuse_split_draft_removal()') AND t.tgtype = 19) THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_POSTFLIGHT: the split draft trigger is not on invoices';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policy
        WHERE polrelid = 'public.activity_feed'::regclass AND polname = 'activity_insert' AND polcmd = 'a'
          AND polroles = ARRAY['authenticated'::regrole]::oid[] AND polqual IS NULL
          AND pg_get_expr(polwithcheck, polrelid) = '((performed_by = ( SELECT auth.uid() AS uid)) AND (event_type !~~ ''auth\_password\_reset%''::text) AND (event_type <> ''duplicate_check_recorded_anyway''::text) AND (NOT _activity_is_billing(event_type, related_entity_type)) AND (event_type !~~ ''po\_%''::text) AND (event_type <> ALL (ARRAY[''job_assigned''::text, ''job_location_dispatched''::text, ''job_location_undispatched''::text])) AND (regexp_replace(lower(event_type), ''[^a-z]''::text, ''''::text, ''g''::text) <> ''fieldappsplitdraftcancelled''::text))')
     OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.activity_feed'::regclass AND polcmd IN ('a', '*')) <> 1 THEN
    RAISE EXCEPTION 'SPLIT_DRAFT_CANCEL_POSTFLIGHT: activity_insert does not reserve the split cancellation event';
  END IF;
END;
$postflight$;
