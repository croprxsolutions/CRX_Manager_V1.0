-- Reverse of 20270412120000_payments_received_one_list.sql (X3/X7). Apply as ONE transaction (psql -1 -v ON_ERROR_STOP=1).
-- Puts back the 20270301180000 (M9) body of _month_payments_received_20270208 (md5 ddcb4852..., CR stripped) and drops the
-- two functions and the payments.amount check the migration added. Payment History then needs its pre-X3/X7 build (it calls get_payments_received).
-- Proven by scripts/smoke/prove-payments-received-one-list-real-schema.mjs (ROLLBACK restores BEFORE).

SET LOCAL lock_timeout = '5s';

-- Only over the body 20270412120000 installed: a later migration's body is never overwritten.
DO $guard$
BEGIN
  PERFORM set_config('crx.x3x7_reverse_xid', pg_current_xact_id()::text, true);
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public._month_payments_received_20270208(date,date)'::regprocedure)
     IS DISTINCT FROM 'cc39c3a6cb0b647950e361bd02de3753' THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_REVERSE: _month_payments_received_20270208 is not the 20270412120000 body; re-check before rolling back';
  END IF;
END
$guard$;

-- ONE transaction: under autocommit the setting above is gone, so this stops before anything is replaced.
DO $one_transaction$
BEGIN
  IF current_setting('crx.x3x7_reverse_xid', true) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_REVERSE: apply this file as ONE transaction (psql -1 -v ON_ERROR_STOP=1)';
  END IF;
END
$one_transaction$;

CREATE OR REPLACE FUNCTION public._month_payments_received_20270208(p_start date, p_end date)
 RETURNS TABLE(payment_count bigint, total_cents bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH received AS (
    -- Record Payment: the whole check, including a part kept as prepay; a voided payment is inactive.
    SELECT COALESCE(a.total_payment_cents, a.total_allocated_cents, 0)::numeric AS cents, false AS m9_return
      FROM public.allocation_sets a
     WHERE a.entity_type = 'payment'
       AND a.is_active
       AND a.payment_date BETWEEN p_start AND p_end
    UNION ALL
    -- Prepayment Manager checks at their current amount; the bucket splits of one check (one call: one created_at and
    -- one source_reference, never edited) are one payment.
    SELECT sum(pc.original_amount_cents)::numeric, false AS m9_return
      FROM public.prepay_credits pc
     WHERE pc.source_type = 'check'
       AND pc.allocation_set_id IS NULL
       AND pc.original_amount_cents > 0
       AND (pc.created_at AT TIME ZONE 'America/Chicago')::date BETWEEN p_start AND p_end
     GROUP BY pc.customer_id, pc.created_at, pc.source_reference,
              -- M9: one payment per Prepayment Manager entry (its audit row), so two checks entered together count twice
              (SELECT fal.id FROM public.financial_audit_log fal
                WHERE fal.operation_type = 'prepay_credit_created' AND fal.new_values -> 'credit_ids' ? pc.id::text LIMIT 1)
    UNION ALL
    -- Legacy payments table (none live), not deleted; dollars kept exact and rounded once on the total.
    SELECT p.amount * 100, false AS m9_return
      FROM public.payments p
     WHERE p.deleted_at IS NULL
       AND p.payment_date BETWEEN p_start AND p_end
    UNION ALL
    -- M9: a returned (bounced) check comes off the month it was recorded in (always an open month), never the month
    -- it was received in; it is not a payment, so it is not counted.
    SELECT -mr.amount_cents::numeric, true
      FROM public.money_reversals mr
     WHERE mr.kind = 'returned_check'
       AND mr.entry_date BETWEEN p_start AND p_end
  )
  SELECT count(*) FILTER (WHERE NOT m9_return)::bigint, round(COALESCE(sum(cents), 0))::bigint FROM received;
$function$;

DROP FUNCTION public.get_payments_received(date, date, uuid);
DROP FUNCTION public._payments_received_rows_20270410(date, date);
ALTER TABLE public.payments DROP CONSTRAINT payments_amount_whole_cents_20270410;

DO $check$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public._month_payments_received_20270208(date,date)'::regprocedure)
     IS DISTINCT FROM 'ddcb48527532473765d70796cca66f50' THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_REVERSE: the M9 body did not come back';
  END IF;
END
$check$;
