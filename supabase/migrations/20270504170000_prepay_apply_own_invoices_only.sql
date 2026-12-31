-- ============================================================================
-- 20270504170000_prepay_apply_own_invoices_only
-- A sales rep applies prepay only to their own invoices (Mason, 2026-12-31).
-- STATUS: NOT APPLIED
-- ============================================================================
-- WHY: Mason's rule of 2026-12-31: prepay follows the rule of 2026-12-21 for credit memos. Admin and Office
--   are unchanged. Contract docs/plans/2026-12-31-prepay-own-invoices-CONTRACT.md.
--
-- WHAT: re-emits _apply_prepay_to_invoice_replay_impl_20261015, the only function that records a prepay
--   application (body from 20270405130000, md5 pinned below). After the credit and the invoice are locked it
--   locks the caller's profile row FOR SHARE and reads the role again, then requires a sales rep's invoice to be
--   under their own name (INVOICE_SCOPE_DENIED). A retry gets its saved result after those checks. The batch
--   path stays for admin and Office even if the caller's role changes while it waits. The role message now
--   names Office. Every other line is the earlier body.
--   Lock order: retry key, prepay credit, invoice, then the profile row FOR SHARE, as in 20270430010200.
--
-- NOT CHANGED: signature, defaults, owner, SECURITY DEFINER, search_path, grants (owner only; the app calls
--   apply_prepay_to_invoice), amounts, customer, status and period checks, balances, audit row.
--   No table, column or policy changes and no rows change.
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- ROLLBACK: scripts/smoke/prepay-own-invoices-reverse.sql (one transaction) restores the earlier body.
--   Applications already recorded are not touched either way.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE prepay_apply_own_invoices_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $tx$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.prepay_apply_own_invoices_tx') IS NULL THEN
    RAISE EXCEPTION 'PREPAY_APPLY_OWN_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.prepay_apply_own_invoices_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREPAY_APPLY_OWN_NOT_IN_TRANSACTION: apply this file as one transaction';
  END IF;
END
$tx$;

DO $preflight$
BEGIN
  IF to_regprocedure('public._apply_prepay_to_invoice_replay_impl_20261015(uuid,uuid,bigint,uuid,text)') IS NULL
     OR (SELECT count(*) FROM pg_proc o
          WHERE o.pronamespace = 'public'::regnamespace AND o.proname = '_apply_prepay_to_invoice_replay_impl_20261015') <> 1
     OR EXISTS (
       SELECT 1 FROM pg_proc p
        WHERE p.oid = to_regprocedure('public._apply_prepay_to_invoice_replay_impl_20261015(uuid,uuid,bigint,uuid,text)')
          AND (md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM 'dcf4e049afaefc19d242b28e071478c7'
            OR p.proowner <> 'postgres'::regrole
            OR NOT p.prosecdef
            OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
            OR pg_get_function_arguments(p.oid) IS DISTINCT FROM
               'p_prepay_credit_id uuid, p_invoice_id uuid, p_amount_cents bigint, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text'
            OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                       FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
               IS DISTINCT FROM ARRAY['postgres'])
     ) THEN
    RAISE EXCEPTION 'PREFLIGHT_PREPAY_APPLY_DRIFT: _apply_prepay_to_invoice_replay_impl_20261015 differs from its pinned body, owner, mode, search_path, defaults or grants';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public._apply_prepay_to_invoice_replay_impl_20261015(p_prepay_credit_id uuid, p_invoice_id uuid, p_amount_cents bigint, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_credit    record;
  v_inv       record;
  v_app_id    uuid;
  v_actor     uuid;
  v_actor_role text;
  v_existing  jsonb;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;

  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  SELECT role INTO v_actor_role FROM profiles WHERE id = v_actor AND is_active = true;
  -- H1 fix: an inactive/absent profile yields NULL, and `NULL NOT IN (...)` is
  -- NOT TRUE, so the bare NOT IN would let a deactivated-but-authenticated user
  -- through. Guard the NULL explicitly.
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only active admins, Office and sales reps can apply prepayments';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    -- Kept, not returned yet: a retry gets it only after the checks on the locked rows below.
    v_existing := check_idempotency(p_idempotency_key, 'apply_prepay_to_invoice');
  END IF;

  SELECT * INTO v_credit FROM prepay_credits WHERE id = p_prepay_credit_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Prepay credit not found'; END IF;

  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;

  -- The locks above can wait: read the caller's access again, with the profile row held to commit, so the
  -- rules below use the role they have now.
  PERFORM 1 FROM profiles WHERE id = v_actor FOR SHARE;
  SELECT role INTO v_actor_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin', 'sales_rep', 'office') THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only active admins, Office and sales reps can apply prepayments';
  END IF;

  IF v_actor_role = 'sales_rep' THEN
    -- Only the batch path calls without a key, and it is for admin and Office: someone who became a sales rep
    -- while it waited does not finish it under a rep's rule.
    IF p_idempotency_key IS NULL THEN
      RAISE EXCEPTION 'INSUFFICIENT_ROLE: only admins and Office can apply prepayments in a batch';
    END IF;
    -- The invoice must be under the rep's own name (they are its salesperson, or it has none and they created
    -- it), the rule apply_credit_memo_to_invoice uses.
    IF NOT (v_inv.salesman_id IS NOT DISTINCT FROM v_actor
         OR (v_inv.salesman_id IS NULL AND v_inv.created_by IS NOT DISTINCT FROM v_actor)) THEN
      RAISE EXCEPTION 'INVOICE_SCOPE_DENIED: a sales rep applies prepay only to invoices under their own name';
    END IF;
  END IF;

  -- A result found before the locks still counts if its key expired and was purged during the wait.
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := COALESCE(check_idempotency(p_idempotency_key, 'apply_prepay_to_invoice'), v_existing);
    IF v_existing IS NOT NULL THEN
      RETURN (v_existing->>'application_id')::uuid;
    END IF;
  END IF;

  IF v_credit.customer_id IS DISTINCT FROM v_inv.customer_id THEN
    RAISE EXCEPTION 'CUSTOMER_MISMATCH: prepay credit % (customer %) cannot be applied to invoice % (customer %)',
      p_prepay_credit_id, v_credit.customer_id, p_invoice_id, v_inv.customer_id;
  END IF;

  IF v_inv.status NOT IN ('posted', 'overdue') THEN
    RAISE EXCEPTION 'Can only apply prepay to posted/overdue invoices (current status: %)', v_inv.status;
  END IF;

  PERFORM check_period_open((now() AT TIME ZONE 'America/Chicago')::date);

  IF p_amount_cents <= 0 THEN RAISE EXCEPTION 'Application amount must be positive'; END IF;

  IF p_amount_cents > v_credit.balance_cents THEN
    RAISE EXCEPTION 'Amount exceeds prepay balance ($%)', (v_credit.balance_cents / 100.0)::numeric(12,2);
  END IF;

  IF p_amount_cents > v_inv.balance_cents THEN
    RAISE EXCEPTION 'Amount exceeds invoice balance ($%)', (v_inv.balance_cents / 100.0)::numeric(12,2);
  END IF;

  INSERT INTO prepay_applications (prepay_credit_id, invoice_id, applied_amount_cents)
  VALUES (p_prepay_credit_id, p_invoice_id, p_amount_cents)
  RETURNING id INTO v_app_id;

  UPDATE customers SET
    prepay_balance_cents = GREATEST(COALESCE(prepay_balance_cents, 0) - p_amount_cents, 0),
    updated_at = now()
  WHERE id = v_inv.customer_id;

  UPDATE invoices SET
    prepay_applied_cents = prepay_applied_cents + p_amount_cents,
    status = CASE
      -- CREDIT-APPLY: include credit_applied_cents in the →paid recompute
      WHEN (total_amount_cents - (paid_amount_cents + prepay_applied_cents + p_amount_cents) - write_off_cents - credit_applied_cents) <= 0
      THEN 'paid' ELSE status END,
    updated_at = now()
  WHERE id = p_invoice_id;

  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id, actor_role,
    new_values, total_impact_cents, description
  ) VALUES (
    'prepay_applied', 'prepay', v_app_id, v_actor_role,
    jsonb_build_object(
      'prepay_credit_id', p_prepay_credit_id,
      'invoice_id', p_invoice_id,
      'invoice_number', v_inv.invoice_number,
      'amount_cents', p_amount_cents,
      'remaining_credit', v_credit.balance_cents - p_amount_cents
    ),
    p_amount_cents,
    'Applied $' || (p_amount_cents / 100.0)::numeric(12,2) || ' prepay to ' || v_inv.invoice_number
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(
      p_idempotency_key,
      'apply_prepay_to_invoice',
      jsonb_build_object('application_id', v_app_id)
    );
  END IF;

  RETURN v_app_id;
END;
$function$;

-- caller-analysis: _apply_prepay_to_invoice_replay_impl_20261015 :: called only by apply_prepay_to_invoice, a SECURITY DEFINER function owned by postgres; no app role may call it, before or after.
REVOKE ALL ON FUNCTION public._apply_prepay_to_invoice_replay_impl_20261015(uuid, uuid, bigint, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
BEGIN
  IF to_regprocedure('public._apply_prepay_to_invoice_replay_impl_20261015(uuid,uuid,bigint,uuid,text)') IS NULL
     OR (SELECT count(*) FROM pg_proc o
          WHERE o.pronamespace = 'public'::regnamespace AND o.proname = '_apply_prepay_to_invoice_replay_impl_20261015') <> 1
     OR EXISTS (
       SELECT 1 FROM pg_proc p
        WHERE p.oid = to_regprocedure('public._apply_prepay_to_invoice_replay_impl_20261015(uuid,uuid,bigint,uuid,text)')
          AND (md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM '527a2fd7b4ab5be5ee39e1da2fdf78e2'
            OR p.proowner <> 'postgres'::regrole
            OR NOT p.prosecdef
            OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
            OR pg_get_function_arguments(p.oid) IS DISTINCT FROM
               'p_prepay_credit_id uuid, p_invoice_id uuid, p_amount_cents bigint, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text'
            OR ARRAY(SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                       FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)
               IS DISTINCT FROM ARRAY['postgres'])
     ) THEN
    RAISE EXCEPTION 'PREPAY_APPLY_OWN_POSTFLIGHT: _apply_prepay_to_invoice_replay_impl_20261015 is not the new body with unchanged owner, mode, search_path, defaults and grants';
  END IF;
END
$postflight$;
