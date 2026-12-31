-- Reverse of 20270504170000_prepay_apply_own_invoices_only. Run as ONE transaction (psql -1 with ON_ERROR_STOP),
-- on production only as a reviewed corrective migration: run alone it would leave the ledger saying the rule is on.
-- Puts back the 20270405130000 body of _apply_prepay_to_invoice_replay_impl_20261015 byte for byte (md5 checked at the end).
-- Recorded applications stay as they are. Deletes nothing.
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE prepay_apply_own_invoices_reverse_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $tx$
BEGIN
  -- Under autocommit the ON COMMIT DROP marker is already gone here: refuse before any change.
  IF to_regclass('pg_temp.prepay_apply_own_invoices_reverse_tx') IS NULL THEN
    RAISE EXCEPTION 'PREPAY_APPLY_OWN_REVERSE: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.prepay_apply_own_invoices_reverse_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREPAY_APPLY_OWN_REVERSE: apply this file as one transaction';
  END IF;
END
$tx$;

DO $pre$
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
    RAISE EXCEPTION 'PREPAY_APPLY_OWN_REVERSE: the new body is not in place (not applied, already reversed or changed since)';
  END IF;
END
$pre$;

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
    RAISE EXCEPTION 'INSUFFICIENT_ROLE: only active admins and sales reps can apply prepayments';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'apply_prepay_to_invoice');
    IF v_existing IS NOT NULL THEN
      RETURN (v_existing->>'application_id')::uuid;
    END IF;
  END IF;

  SELECT * INTO v_credit FROM prepay_credits WHERE id = p_prepay_credit_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Prepay credit not found'; END IF;

  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;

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

REVOKE ALL ON FUNCTION public._apply_prepay_to_invoice_replay_impl_20261015(uuid, uuid, bigint, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

DO $post$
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
    RAISE EXCEPTION 'PREPAY_APPLY_OWN_REVERSE: the earlier body was not restored';
  END IF;
END
$post$;
