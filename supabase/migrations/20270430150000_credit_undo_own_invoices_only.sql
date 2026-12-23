-- ============================================================================
-- 20270430150000_credit_undo_own_invoices_only
-- A sales rep undoes credits only on their own invoices (Mason, 2026-12-22).
-- STATUS: NOT APPLIED. Main restamps at merge time.
-- ============================================================================
-- WHY: Mason's rule of 2026-12-22: the own-invoices rule for applying credits covers undoing them; admins are
--   unchanged. Contract docs/plans/2026-12-22-credit-undo-own-invoices-CONTRACT.md.
--
-- WHAT: re-emits reverse_credit_memo_application(uuid, text, uuid, text) (newest body 20261206110000, md5
--   pinned below; the same as the live body on 2026-12-22). It locks both invoices, the application and the
--   caller's profile row, reads the role again, then requires a sales rep's invoice (INVOICE_SCOPE_DENIED) and
--   credit memo (CREDIT_MEMO_SCOPE_DENIED) to be under their own name: they are its salesperson, or it has none
--   and they created it, the rule applying a credit uses (20270430010200, DECISION_LOG 2026-10-13). A retry gets
--   its saved result after those checks. Every other line is the 20261206110000 body.
--   Lock order: retry key, both invoices by id, application, profile FOR SHARE. The application used to be locked
--   before the invoices; void_invoice and the apply function lock the invoice first, and this now matches them.
--
-- NOT CHANGED: signature, defaults, owner, SECURITY DEFINER, search_path, EXECUTE grants (authenticated,
--   service_role; never anon), required reason, period check, balances, ledger and audit rows, and the internal
--   helper that void_invoice and unapply_credit_memo share. No table, column or policy changes and no rows change.
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- ROLLBACK: scripts/smoke/credit-undo-own-invoices-reverse.sql (one transaction) restores the 20261206110000
--   body. Recorded applications are not touched either way.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE credit_undo_own_invoices_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $tx$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.credit_undo_own_invoices_tx') IS NULL THEN
    RAISE EXCEPTION 'CREDIT_UNDO_OWN_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.credit_undo_own_invoices_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'CREDIT_UNDO_OWN_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
END
$tx$;

DO $preflight$
BEGIN
  IF to_regprocedure('public.reverse_credit_memo_application(uuid,text,uuid,text)') IS NULL
     OR (SELECT count(*) FROM pg_proc o
          WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'reverse_credit_memo_application') <> 1
     OR EXISTS (
       SELECT 1 FROM pg_proc p
        WHERE p.oid = to_regprocedure('public.reverse_credit_memo_application(uuid,text,uuid,text)')
          AND (md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM 'a0719c71b5570459bf5aba94cdf5c3f5'
            OR p.proowner <> 'postgres'::regrole
            OR NOT p.prosecdef
            OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
            OR pg_get_function_arguments(p.oid) IS DISTINCT FROM
               'p_application_id uuid, p_reason text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text'
            OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                       FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
               IS DISTINCT FROM ARRAY['authenticated', 'postgres', 'service_role'])
     ) THEN
    RAISE EXCEPTION 'PREFLIGHT_CREDIT_UNDO_DRIFT: reverse_credit_memo_application differs from its pinned body, owner, mode, search_path, defaults or grants';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.reverse_credit_memo_application(p_application_id uuid, p_reason text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor      uuid;
  v_actor_role text;
  v_app        record;
  v_memo       record;
  v_target     record;
  v_existing   jsonb;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  SELECT role INTO v_actor_role FROM profiles WHERE id = v_actor AND is_active = true;
  -- Codex BLOCKER: NULL (inactive/absent profile) must be rejected — `NULL NOT IN (...)` is not true.
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only active admins and sales reps can reverse credit applications';
  END IF;
  IF p_reason IS NULL OR trim(p_reason) = '' THEN
    RAISE EXCEPTION 'REASON_REQUIRED: a reason is required to reverse a credit application';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'reverse_credit_memo_application');
    IF v_existing IS NOT NULL THEN
      -- Codex HIGH: bind idempotency to the application id (mirror the apply RPC) so a key reused
      -- for a DIFFERENT application can't silently return the first application's success.
      IF (v_existing->>'application_id')::uuid IS DISTINCT FROM p_application_id THEN
        RAISE EXCEPTION 'IDEMPOTENCY_ARGUMENT_MISMATCH: key % was already used to reverse a different application', p_idempotency_key;
      END IF;
    END IF;
  END IF;

  -- ---- lock both invoices by id, then the application (void_invoice and apply_credit_memo_to_invoice take the
  -- invoice first too). Which invoices an application joins never changes, so it is safe to read before the locks.
  SELECT * INTO v_app FROM credit_memo_applications WHERE id = p_application_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CREDIT_APPLICATION_NOT_FOUND: %', p_application_id; END IF;
  PERFORM 1 FROM invoices WHERE id = LEAST(v_app.credit_memo_id, v_app.target_invoice_id) FOR UPDATE;
  PERFORM 1 FROM invoices WHERE id = GREATEST(v_app.credit_memo_id, v_app.target_invoice_id) FOR UPDATE;
  SELECT * INTO v_app FROM credit_memo_applications WHERE id = p_application_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CREDIT_APPLICATION_NOT_FOUND: %', p_application_id; END IF;

  -- The locks above can wait: read the caller's access again, with the profile row held to commit, so the
  -- ownership rule below uses the role they have now.
  PERFORM 1 FROM profiles WHERE id = v_actor FOR SHARE;
  SELECT role INTO v_actor_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only active admins and sales reps can reverse credit applications';
  END IF;

  SELECT * INTO v_memo   FROM invoices WHERE id = v_app.credit_memo_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CREDIT_MEMO_NOT_FOUND'; END IF;
  SELECT * INTO v_target FROM invoices WHERE id = v_app.target_invoice_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'TARGET_INVOICE_NOT_FOUND'; END IF;

  -- Decided on the locked rows and before any saved result is returned, so a retry is checked like a first
  -- call: both records must be under a sales rep's own name (they are its salesperson, or it has none and they
  -- created it), the rule apply_credit_memo_to_invoice uses. Admins are not limited.
  IF v_actor_role = 'sales_rep' THEN
    IF NOT (v_target.salesman_id IS NOT DISTINCT FROM v_actor
         OR (v_target.salesman_id IS NULL AND v_target.created_by IS NOT DISTINCT FROM v_actor)) THEN
      RAISE EXCEPTION 'INVOICE_SCOPE_DENIED: a sales rep undoes credits only on invoices under their own name';
    END IF;
    IF NOT (v_memo.salesman_id IS NOT DISTINCT FROM v_actor
         OR (v_memo.salesman_id IS NULL AND v_memo.created_by IS NOT DISTINCT FROM v_actor)) THEN
      RAISE EXCEPTION 'CREDIT_MEMO_SCOPE_DENIED: a sales rep undoes only credit memos under their own name';
    END IF;
  END IF;

  -- Check the key again after the locks: a result already found before them still counts if its key expired and
  -- was purged during the wait.
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := COALESCE(check_idempotency(p_idempotency_key, 'reverse_credit_memo_application'), v_existing);
    IF v_existing IS NOT NULL THEN
      IF (v_existing->>'application_id')::uuid IS DISTINCT FROM p_application_id THEN
        RAISE EXCEPTION 'IDEMPOTENCY_ARGUMENT_MISMATCH: key % was already used to reverse a different application', p_idempotency_key;
      END IF;
      RETURN v_existing;
    END IF;
  END IF;

  IF v_app.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'CREDIT_APPLICATION_ALREADY_REVERSED: %', p_application_id;
  END IF;

  -- Codex HIGH: gate on the APPLICATION's own period (applied_at), NOT the memo's ISSUE date. Apply
  -- checks the Chicago date, so an application made in an open period must stay reversible in it even if
  -- the memo was issued in a since-closed period (mirrors void_payment gating on payment_date).
  -- KI-18 (Mason, 2026-11-07): the Chicago day the row was booked under, as its apply checked.
  PERFORM check_period_open((v_app.applied_at AT TIME ZONE 'America/Chicago')::date);

  PERFORM _reverse_credit_memo_application(p_application_id, v_actor, v_actor_role, p_reason);

  v_existing := jsonb_build_object(
    'success', true, 'application_id', p_application_id,
    'credit_memo_id', v_app.credit_memo_id, 'target_invoice_id', v_app.target_invoice_id,
    'amount_cents', v_app.amount_cents
  );
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'reverse_credit_memo_application', v_existing);
  END IF;
  RETURN v_existing;
END;
$function$;

-- caller-analysis: reverse_credit_memo_application :: no page or Edge Function calls it; a signed-in admin or sales rep does as authenticated, which the GRANT below re-establishes; the REVOKE narrows only PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.reverse_credit_memo_application(uuid, text, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_credit_memo_application(uuid, text, uuid, text)
  TO authenticated, service_role;

DO $postflight$
BEGIN
  IF to_regprocedure('public.reverse_credit_memo_application(uuid,text,uuid,text)') IS NULL
     OR (SELECT count(*) FROM pg_proc o
          WHERE o.pronamespace = 'public'::regnamespace AND o.proname = 'reverse_credit_memo_application') <> 1
     OR EXISTS (
       SELECT 1 FROM pg_proc p
        WHERE p.oid = to_regprocedure('public.reverse_credit_memo_application(uuid,text,uuid,text)')
          AND (md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM '02412618d6aa84a0da0abb4897b56fa6'
            OR p.proowner <> 'postgres'::regrole
            OR NOT p.prosecdef
            OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
            OR pg_get_function_arguments(p.oid) IS DISTINCT FROM
               'p_application_id uuid, p_reason text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text'
            OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                       FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
               IS DISTINCT FROM ARRAY['authenticated', 'postgres', 'service_role'])
     ) THEN
    RAISE EXCEPTION 'CREDIT_UNDO_OWN_POSTFLIGHT: reverse_credit_memo_application is not the new body with unchanged owner, mode, search_path, defaults and grants';
  END IF;
END
$postflight$;
