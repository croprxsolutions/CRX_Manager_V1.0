-- Reverse of 20270430150000_credit_undo_own_invoices_only. Run as ONE transaction (psql -1).
-- Puts back the 20261206110000 body of reverse_credit_memo_application byte for byte (md5 checked at the end).
-- Recorded applications stay as they are. Deletes nothing.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE credit_undo_own_invoices_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $tx$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.credit_undo_own_invoices_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'CREDIT_UNDO_OWN_REVERSE: run this file as one transaction (psql -1)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.credit_undo_own_invoices_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'CREDIT_UNDO_OWN_REVERSE: run this file as one transaction (psql -1)';
  END IF;
END
$tx$;

DO $pre$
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
    RAISE EXCEPTION 'CREDIT_UNDO_OWN_REVERSE: the new body is not in place (not applied, or already reversed)';
  END IF;
END
$pre$;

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
      RETURN v_existing;
    END IF;
  END IF;

  SELECT * INTO v_app FROM credit_memo_applications WHERE id = p_application_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CREDIT_APPLICATION_NOT_FOUND: %', p_application_id; END IF;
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

REVOKE EXECUTE ON FUNCTION public.reverse_credit_memo_application(uuid, text, uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_credit_memo_application(uuid, text, uuid, text)
  TO authenticated, service_role;

DO $post$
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
    RAISE EXCEPTION 'CREDIT_UNDO_OWN_REVERSE: the 20261206110000 body is not back in place';
  END IF;
END
$post$;
