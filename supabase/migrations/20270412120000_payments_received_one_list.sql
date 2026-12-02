-- X3/X7: Payment History counts payments the way Month-End does (plan: Taha's vault, Plans/2026-12-01 X3-X7 Payment
-- History matches Month-End plan.md; Mason 1 Dec: "a returned check stays in the month it was paid and comes off in
-- the month it bounced. A closed month should never change").
--
-- WHY: Month-End counted payments in _month_payments_received_20270208 (four branches: Record Payments, Prepay
-- Credits checks, the old payments table, returned checks as a negative on the day they were recorded). Payment
-- History copied that rule into the screen and drifted: it dropped a returned check from the month it was paid and
-- never took it off the month it bounced (X3), so the count differed (X7), and Office saw other totals than admin.
--
-- WHAT:
-- 1. _payments_received_rows_20270410(p_start, p_end): the four branches, unchanged, one row each, with what a screen
--    shows (kind, day, customer, reference, signed cents, counts, payment / credit id, the paid day and the bank's
--    return day). An empty date means an open end. Read-only, SECURITY INVOKER, service_role only (as the old body).
-- 2. _month_payments_received_20270208 is re-emitted as a count and a sum over that list. Same signature, owner,
--    grants, volatility and search_path. Month-End's rule and numbers are unchanged: the postflight compares the old
--    and new result for every month that has a row and stops the apply on any difference (so review tokens and close
--    receipts cannot move).
-- 3. get_payments_received(p_from, p_to, p_customer_id): the same rows plus the farm name, for admin and Office
--    (require_billing_staff); everyone else is refused. Read-only; no reasons, no cost. Payment History reads it.
-- 4. A NOT VALID check on payments.amount (whole cents, finite) for new writes only. No row, trigger or policy change.
--
-- ROLLBACK: scripts/smoke/payments-received-one-list-reverse.sql restores the 20270301180000 body and drops the two
-- new functions, proven by scripts/smoke/prove-payments-received-one-list-real-schema.mjs.

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid = 'public._month_payments_received_20270208(date,date)'::regprocedure
         AND md5(replace(p.prosrc, chr(13), '')) = 'ddcb48527532473765d70796cca66f50'
         AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef AND p.provolatile = 's'
         AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql')
         AND pg_get_function_result(p.oid) = 'TABLE(payment_count bigint, total_cents bigint)'
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
         -- Grants as a set: exactly the owner and service_role (no PUBLIC, anon or authenticated, nothing else).
         AND (SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(p.proacl) x)
             = 'postgres=X/postgres,service_role=X/postgres') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname = '_month_payments_received_20270208') <> 1 THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_PREFLIGHT: _month_payments_received_20270208 changed (not the 20270301180000 body, or its header or grants changed)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
              AND proname IN ('_payments_received_rows_20270410', 'get_payments_received'))
     OR EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.payments'::regclass
                  AND conname = 'payments_amount_whole_cents_20270410') THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_PREFLIGHT: already applied';
  END IF;
  IF to_regprocedure('public.require_billing_staff()') IS NULL THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_PREFLIGHT: require_billing_staff() is missing (M8 Office first)';
  END IF;
  -- Writers to the four sources wait (seconds) until this commits, so the before and after figures read the same rows.
  -- The old payments table first and at its final strength: the check added below needs ACCESS EXCLUSIVE, so taking it
  -- now avoids upgrading a weaker lock mid-transaction (Sol r4 MED 6). Its writer is retired; live had 0 rows (1 Dec).
  LOCK TABLE public.payments IN ACCESS EXCLUSIVE MODE;
  -- financial_audit_log too: its Prepay Credits audit rows decide how buckets group into checks.
  LOCK TABLE public.allocation_sets, public.prepay_credits, public.money_reversals, public.financial_audit_log IN SHARE MODE;
  -- Every old payments-table row, deleted ones too, must already be whole cents, finite and within $10 trillion (what the
  -- check below requires of new writes), so both screens add exact cents and no old row is grandfathered past the
  -- check (Sol r4 HIGH 1, Taha option A). Nothing is rewritten: fix such a row first.
  IF EXISTS (SELECT 1 FROM public.payments p
              WHERE p.amount::text IN ('NaN', 'Infinity', '-Infinity')
                 OR p.amount <> round(p.amount, 2)
                 OR p.amount NOT BETWEEN -10000000000000 AND 10000000000000) THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_PREFLIGHT: an old payments-table row is not whole cents (a fraction of a cent, NaN, infinity or over $10 trillion); fix it first';
  END IF;
  PERFORM set_config('crx.x3x7_xid', pg_current_xact_id()::text, true);
  PERFORM set_config('crx.x3x7_acl', (SELECT coalesce(proacl::text, '') FROM pg_proc
    WHERE oid = 'public._month_payments_received_20270208(date,date)'::regprocedure), true);
END;
$preflight$;

-- Run as ONE transaction: under autocommit the preflight's setting is gone by now, so this stops before any DDL.
DO $one_transaction$
BEGIN
  IF current_setting('crx.x3x7_xid', true) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_PREFLIGHT: apply this file as ONE transaction (psql -1 -v ON_ERROR_STOP=1)';
  END IF;
END;
$one_transaction$;

-- Month-End's payments figure for every month that has a payment, a Prepay Credits check, an old payments row or a
-- returned check, before the change.
CREATE TEMP TABLE x3x7_before ON COMMIT DROP AS
SELECT m.m_start, (m.m_start + interval '1 month - 1 day')::date AS m_end, f.payment_count, f.total_cents
  FROM (SELECT DISTINCT date_trunc('month', d)::date AS m_start FROM (
          SELECT a.payment_date AS d FROM public.allocation_sets a WHERE a.payment_date IS NOT NULL
          UNION SELECT (pc.created_at AT TIME ZONE 'America/Chicago')::date FROM public.prepay_credits pc
          UNION SELECT p.payment_date FROM public.payments p
          UNION SELECT mr.entry_date FROM public.money_reversals mr) x) m
 CROSS JOIN LATERAL public._month_payments_received_20270208(m.m_start, (m.m_start + interval '1 month - 1 day')::date) f;

CREATE FUNCTION public._payments_received_rows_20270410(p_start date, p_end date)
RETURNS TABLE(kind text, day date, customer_id uuid, reference text, cents bigint, counts boolean,
              payment_id uuid, credit_id uuid, paid_on date, bank_returned_on date)
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  -- Record Payment: the whole check, including a part kept as prepay; a voided payment is inactive.
  SELECT 'payment', a.payment_date, a.customer_id, COALESCE(NULLIF(a.check_number, ''), NULLIF(a.reference_number, '')),
         COALESCE(a.total_payment_cents, a.total_allocated_cents, 0)::bigint, true, a.id, NULL::uuid, a.payment_date, NULL::date
    FROM public.allocation_sets a
   WHERE a.entity_type = 'payment'
     AND a.is_active
     AND a.payment_date BETWEEN COALESCE(p_start, '-infinity'::date) AND COALESCE(p_end, 'infinity'::date)
  UNION ALL
  -- Prepayment Manager checks at their current amount; the bucket splits of one check (one call: one created_at and one
  -- source_reference, never edited) are one payment, and two checks entered together are two (one audit row each).
  SELECT 'prepay_check', (pc.created_at AT TIME ZONE 'America/Chicago')::date, pc.customer_id,
         string_agg(DISTINCT COALESCE(NULLIF(pc.reference_number, ''), pc.source_reference), ', '),
         sum(pc.original_amount_cents)::bigint, true, NULL::uuid, NULL::uuid,
         (pc.created_at AT TIME ZONE 'America/Chicago')::date, NULL::date
    FROM public.prepay_credits pc
   WHERE pc.source_type = 'check'
     AND pc.allocation_set_id IS NULL
     AND pc.original_amount_cents > 0
     AND (pc.created_at AT TIME ZONE 'America/Chicago')::date BETWEEN COALESCE(p_start, '-infinity'::date) AND COALESCE(p_end, 'infinity'::date)
   GROUP BY pc.customer_id, pc.created_at, pc.source_reference,
            (SELECT fal.id FROM public.financial_audit_log fal
              WHERE fal.operation_type = 'prepay_credit_created' AND fal.new_values -> 'credit_ids' ? pc.id::text LIMIT 1)
  UNION ALL
  -- Legacy payments table (none live), not deleted. Every amount is whole cents (the preflight refused any other old
  -- row; payments_amount_whole_cents_20270410 refuses new ones), so amount * 100 is exact.
  SELECT 'legacy', p.payment_date, p.customer_id, NULLIF(p.reference_number, ''), (p.amount * 100)::bigint, true, NULL::uuid, NULL::uuid,
         p.payment_date, NULL::date
    FROM public.payments p
   WHERE p.deleted_at IS NULL
     AND p.payment_date BETWEEN COALESCE(p_start, '-infinity'::date) AND COALESCE(p_end, 'infinity'::date)
  UNION ALL
  -- A returned (bounced) check comes off the day it was recorded in CRX (always an open month), never the month it was
  -- received in; it is not a payment, so it is not counted. The paid day and the bank's date are shown as text.
  SELECT 'returned_check', mr.entry_date, mr.customer_id,
         COALESCE(NULLIF(mr.reference, ''), NULLIF(a.check_number, ''), NULLIF(a.reference_number, ''),
                  NULLIF(pc.reference_number, ''), pc.source_reference),
         -mr.amount_cents, false, mr.allocation_set_id, mr.prepay_credit_id,
         COALESCE(a.payment_date, (pc.created_at AT TIME ZONE 'America/Chicago')::date), mr.occurred_on
    FROM public.money_reversals mr
    LEFT JOIN public.allocation_sets a ON a.id = mr.allocation_set_id
    LEFT JOIN public.prepay_credits pc ON pc.id = mr.prepay_credit_id
   WHERE mr.kind = 'returned_check'
     AND mr.entry_date BETWEEN COALESCE(p_start, '-infinity'::date) AND COALESCE(p_end, 'infinity'::date);
$function$;
ALTER FUNCTION public._payments_received_rows_20270410(date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._payments_received_rows_20270410(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._payments_received_rows_20270410(date, date) TO service_role;
COMMENT ON FUNCTION public._payments_received_rows_20270410(date, date) IS
  'X3/X7: every payment received and returned check, one row each, as Month-End counts them (_month_payments_received_20270208 sums this list). Empty dates mean an open end. Internal; read through get_payments_received.';

-- New old-payments-table writes must be whole cents, finite and within what a browser adds exactly (the writer is
-- retired: LEGACY_PAYMENT_PATH_DISABLED). NOT VALID: existing rows are neither checked nor rewritten.
ALTER TABLE public.payments ADD CONSTRAINT payments_amount_whole_cents_20270410
  CHECK (amount = round(amount, 2) AND amount BETWEEN -10000000000000 AND 10000000000000) NOT VALID;

CREATE OR REPLACE FUNCTION public._month_payments_received_20270208(p_start date, p_end date)
 RETURNS TABLE(payment_count bigint, total_cents bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- X3/X7: the shared list Payment History reads too. A returned check is a negative row on the day it was recorded
  -- and is not counted as a payment.
  SELECT count(*) FILTER (WHERE r.counts)::bigint, COALESCE(sum(r.cents), 0)::bigint
    FROM public._payments_received_rows_20270410(p_start, p_end) r
   WHERE p_start IS NOT NULL AND p_end IS NOT NULL;  -- an empty bound matches nothing, as BETWEEN NULL did
$function$;

CREATE FUNCTION public.get_payments_received(p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_customer_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  PERFORM public.require_billing_staff();
  -- One JSON array, so the screen's all-dates read is never cut at the API's row limit.
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'kind', r.kind, 'day', r.day, 'customer_id', r.customer_id, 'farm_name', c.farm_name,
             'reference', r.reference, 'cents', r.cents, 'counts', r.counts,
             'payment_id', r.payment_id, 'credit_id', r.credit_id, 'paid_on', r.paid_on,
             'bank_returned_on', r.bank_returned_on)
           ORDER BY r.day DESC, r.kind, r.customer_id, r.reference, r.cents, r.payment_id, r.credit_id, r.paid_on)
      FROM public._payments_received_rows_20270410(p_from, p_to) r
      LEFT JOIN public.customers c ON c.id = r.customer_id
     WHERE p_customer_id IS NULL OR r.customer_id = p_customer_id), '[]'::jsonb);
END;
$function$;
ALTER FUNCTION public.get_payments_received(date, date, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_payments_received(date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_payments_received(date, date, uuid) TO authenticated, service_role;
COMMENT ON FUNCTION public.get_payments_received(date, date, uuid) IS
  'X3/X7: Payment History''s payments received and returned checks, the rows Month-End counts, for admin and Office. Read-only.';

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  IF current_setting('crx.x3x7_xid', true) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_POSTFLIGHT: the preflight did not run in this transaction; apply this file as ONE transaction';
  END IF;
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid = 'public._month_payments_received_20270208(date,date)'::regprocedure
         AND md5(replace(p.prosrc, chr(13), '')) = 'cc39c3a6cb0b647950e361bd02de3753'
         AND p.proowner = 'postgres'::regrole AND NOT p.prosecdef AND p.provolatile = 's'
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]) <> 1 THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_POSTFLIGHT: _month_payments_received_20270208 is not the body this file installs';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.payments'::regclass
                  AND conname = 'payments_amount_whole_cents_20270410' AND contype = 'c' AND NOT convalidated) THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_POSTFLIGHT: payments_amount_whole_cents_20270410 is missing or was validated';
  END IF;
  IF (SELECT coalesce(proacl::text, '') FROM pg_proc WHERE oid = 'public._month_payments_received_20270208(date,date)'::regprocedure)
     IS DISTINCT FROM current_setting('crx.x3x7_acl', true) THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_POSTFLIGHT: _month_payments_received_20270208 grants changed across the replacement';
  END IF;
  SELECT string_agg(format('%s: was %s payments %s cents, now %s payments %s cents', b.m_start, b.payment_count, b.total_cents,
                           f.payment_count, f.total_cents), '; ' ORDER BY b.m_start)
    INTO v_bad
    FROM x3x7_before b
   CROSS JOIN LATERAL public._month_payments_received_20270208(b.m_start, b.m_end) f
   WHERE (f.payment_count, f.total_cents) IS DISTINCT FROM (b.payment_count, b.total_cents);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'PAYMENTS_RECEIVED_LIST_POSTFLIGHT: Month-End payments changed: %', v_bad;
  END IF;
  RAISE NOTICE 'PAYMENTS_RECEIVED_LIST_POSTFLIGHT_OK: % month(s) unchanged', (SELECT count(*) FROM x3x7_before);
END;
$postflight$;
