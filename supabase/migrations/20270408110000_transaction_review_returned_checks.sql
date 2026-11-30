-- Written 2026-11-30. Apply status is tracked in docs/reference/migrations.d/.
--
-- WHAT: Customer Transaction Review shows returned (bounced) checks (Sol, M8 round 2, HIGH 4). It listed a check's
--   payment allocations and prepay applications but not their M9 reversal, so after a $100 check that paid a $100
--   invoice bounced, the review still showed a $0 running balance while A/R, the invoice and the customer statement
--   showed $100 owed again. Now each returned check (money_reversals, kind returned_check) is a "Returned Check" row
--   on the day it was recorded (entry_date, as the statement dates it), with a debit of what the check had paid on
--   invoices (cash and prepay: its invoice_payment and prepay_application lines), each line counted only when the
--   credit it reverses is listed in this review (a payment line not when its payment is inactive, as Payment rows are
--   not; a prepay line not when its invoice is deleted, as Prepay Applied rows are not). Prepay Applied rows are now
--   dated by the Chicago business day (as the statement dates them), not the database session's calendar day, so a
--   prepay applied in the evening and its return land on the same day. The original payment and prepay rows stay, as on the statement. Refunds paid outside CRX change no balance
--   and are not listed (unchanged). Everything else is unchanged: admin or Office (M8's gate, kept), same columns, same order and running
--   balance rule, same grants.
-- HOW: CREATE OR REPLACE of the body pinned by the preflight (M8, 20270405130000) with one more UNION ALL branch.
-- ROLLBACK: a new forward migration re-emitting M8's body (20270405130000, md5 e16a5c2ddb53ca5eedfc6ed2065723da). No
--   data changes.
-- ============================================================================

SET LOCAL lock_timeout = '10s';

DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'get_customer_transaction_review') <> 1
     OR (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
          WHERE p.oid = 'public.get_customer_transaction_review(uuid,date,date)'::regprocedure) IS DISTINCT FROM 'e16a5c2ddb53ca5eedfc6ed2065723da'
     OR to_regclass('public.money_reversals') IS NULL OR to_regclass('public.money_reversal_lines') IS NULL THEN
    RAISE EXCEPTION 'TRANSACTION_REVIEW_RETURNED_CHECKS_PREFLIGHT: the review body is not the reviewed one (M8, 20270405130000) or M9 is missing';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.get_customer_transaction_review(p_customer_id uuid, p_start_date date, p_end_date date)
 RETURNS TABLE(transaction_date date, transaction_type text, reference_number text, description text, debit_cents bigint, credit_cents bigint, running_balance_cents bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM public.require_billing_staff();
  RETURN QUERY
  WITH all_transactions AS (
    SELECT i.invoice_date AS tx_date,
           'Invoice' AS tx_type,
           i.invoice_number AS ref_num,
           CASE i.invoice_type
             WHEN 'chemical_sale' THEN 'Chemical Sale'
             WHEN 'field_application' THEN 'Field Application'
             WHEN 'misc_charge' THEN 'Misc Charge'
             ELSE COALESCE(i.invoice_type, 'Invoice')
           END AS descr,
           i.total_amount_cents AS debit,
           0::bigint AS credit,
           i.id AS source_row_id
      FROM public.invoices i
     WHERE i.customer_id = p_customer_id
       AND i.status IN ('posted', 'paid', 'overdue')
       AND i.deleted_at IS NULL
       AND i.invoice_date BETWEEN p_start_date AND p_end_date

    UNION ALL

    SELECT als.payment_date,
           'Payment',
           COALESCE(als.reference_number, als.check_number, 'PMT-' || LEFT(als.id::text, 8)),
           COALESCE(als.payment_method, 'Payment') ||
             CASE WHEN als.check_number IS NOT NULL THEN ' #' || als.check_number ELSE '' END ||
             COALESCE(' — ' || als.notes, ''),
           0::bigint,
           ila.amount_cents,
           ila.id
      FROM public.allocation_sets als
      JOIN public.invoice_line_allocations ila ON ila.allocation_set_id = als.id
     WHERE als.customer_id = p_customer_id
       AND als.entity_type = 'payment'
       AND als.is_active = true
       AND als.payment_date BETWEEN p_start_date AND p_end_date

    UNION ALL

    -- Dated by the Chicago business day, as the statement and the Returned Check row are (Sol on the M8 rebuild).
    SELECT (pa.applied_at AT TIME ZONE 'America/Chicago')::date,
           'Prepay Applied',
           'PP-' || LEFT(pa.id::text, 8),
           'Prepay credit applied',
           0::bigint,
           pa.applied_amount_cents,
           pa.id
      FROM public.prepay_applications pa
      JOIN public.invoices i ON i.id = pa.invoice_id
     WHERE i.customer_id = p_customer_id
       AND i.deleted_at IS NULL
       AND (pa.applied_at AT TIME ZONE 'America/Chicago')::date BETWEEN p_start_date AND p_end_date

    UNION ALL

    SELECT w.created_at::date,
           'Write-Off',
           'WO-' || LEFT(w.id::text, 8),
           COALESCE(w.reason, 'Write-off'),
           0::bigint,
           w.amount_cents,
           w.id
      FROM public.write_offs w
     WHERE w.customer_id = p_customer_id
       AND w.reversed_at IS NULL
       AND w.created_at::date BETWEEN p_start_date AND p_end_date

    UNION ALL

    -- M9: a returned (bounced) check puts back what it paid on invoices (cash and prepay) on the day it was
    -- recorded; the original payment and prepay rows stay. Each line counts exactly when the credit it reverses is
    -- listed here: a payment line while its payment is active (Payment rows list active payments only; Sol round 3),
    -- a prepay line while its invoice is not deleted (as "Prepay Applied" rows are; Sol round 2).
    SELECT mr.entry_date,
           'Returned Check',
           COALESCE(mr.reference, 'RC-' || LEFT(mr.id::text, 8)),
           'Returned check' || COALESCE(' — bank date ' || to_char(mr.occurred_on, 'YYYY-MM-DD'), ''),
           COALESCE((SELECT sum(l.amount_cents) FROM public.money_reversal_lines l
                      JOIN public.invoices li ON li.id = l.invoice_id
                      WHERE l.reversal_id = mr.id
                        AND ((l.line_kind = 'invoice_payment'
                              AND EXISTS (SELECT 1 FROM public.allocation_sets ras
                                           WHERE ras.id = mr.allocation_set_id AND ras.is_active = true))
                             OR (l.line_kind = 'prepay_application' AND li.deleted_at IS NULL))), 0)::bigint,
           0::bigint,
           mr.id
      FROM public.money_reversals mr
     WHERE mr.customer_id = p_customer_id
       AND mr.kind = 'returned_check'
       AND mr.entry_date BETWEEN p_start_date AND p_end_date
  )
  SELECT t.tx_date,
         t.tx_type,
         t.ref_num,
         t.descr,
         t.debit,
         t.credit,
         (SUM(t.debit - t.credit) OVER (
           ORDER BY t.tx_date, t.tx_type, t.ref_num, t.source_row_id
           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
         ))::bigint
    FROM all_transactions t
   ORDER BY t.tx_date, t.tx_type, t.ref_num, t.source_row_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_customer_transaction_review(uuid, date, date)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_customer_transaction_review(uuid, date, date)
  TO authenticated, service_role;

DO $postflight$
DECLARE
  v_sig constant regprocedure := 'public.get_customer_transaction_review(uuid,date,date)'::regprocedure;
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM '077a53eb484ed1283066b7fee08847b4'
     OR NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_sig)
     OR (SELECT p.proconfig FROM pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
     OR has_function_privilege('anon', v_sig, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_sig, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
    RAISE EXCEPTION 'TRANSACTION_REVIEW_RETURNED_CHECKS_POSTFLIGHT: the review body, settings or grants are not this file''s';
  END IF;
END;
$postflight$;
