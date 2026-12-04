-- PROOF-ONLY reverse of 20270416190000_m14_opening_balances.sql (prove-opening-balances-real-schema.mjs).
-- Production recovery is a reviewed forward migration. Refuses while any opening-balance row exists.
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.invoices WHERE invoice_type = 'opening_balance')
     OR EXISTS (SELECT 1 FROM public.prepay_credits WHERE source_type = 'opening_balance') THEN
    RAISE EXCEPTION 'M14_REVERSE: opening-balance rows exist; remove them by a reviewed migration first';
  END IF;
END;
$guard$;
DROP FUNCTION public.record_opening_balance(uuid, text, bigint, date, date, text, text);
DROP TRIGGER guard_opening_balance_invoice ON public.invoices;
DROP TRIGGER guard_opening_balance_lines ON public.invoice_items;
DROP FUNCTION public._guard_opening_balance_invoice_20270416();
DROP FUNCTION public._guard_opening_balance_lines_20270416();
DROP TRIGGER guard_opening_balance_credit ON public.prepay_credits;
DROP FUNCTION public._guard_opening_balance_credit_20270416();
ALTER TABLE public.invoices DROP CONSTRAINT invoices_invoice_type_check;
ALTER TABLE public.invoices ADD CONSTRAINT invoices_invoice_type_check
  CHECK (invoice_type = ANY (ARRAY['chemical_sale'::text, 'field_application'::text, 'misc_charge'::text, 'credit_memo'::text]));
ALTER TABLE public.financial_audit_log DROP CONSTRAINT financial_audit_log_operation_type_check;
ALTER TABLE public.financial_audit_log ADD CONSTRAINT financial_audit_log_operation_type_check
  CHECK ((operation_type = ANY (ARRAY['invoice_created'::text, 'invoice_posted'::text, 'invoice_unposted'::text, 'invoice_voided'::text, 'invoice_cancelled'::text, 'invoice_updated'::text, 'invoice_deleted'::text, 'invoice_marked_overdue'::text, 'payment_recorded'::text, 'payment_allocation'::text, 'payment_voided'::text, 'payment_allocated'::text, 'split_modified'::text, 'split_invoices_generated'::text, 'prepay_created'::text, 'prepay_applied'::text, 'prepay_credit_created'::text, 'prepay_batch_applied'::text, 'prepay_edited'::text, 'prepay_deleted'::text, 'prepay_reconciliation'::text, 'batch_prepay_apply'::text, 'write_off_recorded'::text, 'write_off_reversed'::text, 'write_off_applied'::text, 'finance_charge'::text, 'finance_charge_generated'::text, 'finance_charge_voided'::text, 'credit_memo_created'::text, 'credit_memo_applied'::text, 'credit_memo_unapplied'::text, 'return_created'::text, 'return_approved'::text, 'return_received'::text, 'return_credit_issued'::text, 'order_created'::text, 'order_updated'::text, 'order_voided'::text, 'order_cancelled'::text, 'order_restored'::text, 'delivery_created'::text, 'delivery_updated'::text, 'delivery_cancelled'::text, 'delivery_voided'::text, 'delivery_restored'::text, 'quote_converted'::text, 'blend_ticket_linked'::text, 'blend_ticket_unlinked'::text, 'commission_payment_created'::text, 'commission_payment_posted'::text, 'commission_payment_voided'::text, 'batch_post'::text, 'batch_void'::text, 'batch_payment'::text, 'period_reopened'::text, 'quote_status_reverted'::text, 'blend_ticket_approval_reversed'::text, 'cycle_count_completed'::text, 'vendor_bill_created'::text, 'vendor_bill_voided'::text, 'vendor_bill_updated'::text, 'vendor_payment_recorded'::text, 'vendor_payment_voided'::text, 'rup_sales_voided'::text, 'receiving_reversed'::text, 'payment_deleted'::text, 'allocation_set_deleted'::text, 'prepay_refunded_outside'::text, 'payment_returned'::text])));
CREATE OR REPLACE FUNCTION public._month_close_figures_20270208(p_period_start date, p_period_end date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS
$function$
DECLARE
  v_payments record;
BEGIN
  SELECT * INTO v_payments FROM public._month_payments_received_20270208(p_period_start, p_period_end);
  RETURN jsonb_build_object(
    'period_start', p_period_start,
    'period_end', p_period_end,
    'invoices', jsonb_build_object(
      'posted_count', (SELECT count(*) FROM public.invoices WHERE invoice_date BETWEEN p_period_start AND p_period_end AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL),
      'total_amount_cents', COALESCE((SELECT sum(total_amount_cents - public._invoice_sales_tax_cents_20270109(id)) FROM public.invoices WHERE invoice_date BETWEEN p_period_start AND p_period_end AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL), 0),
      'total_cost_cents', COALESCE((SELECT sum(CASE
        WHEN inv.invoice_type = 'credit_memo'
         AND EXISTS (SELECT 1 FROM public.returns r WHERE r.credit_invoice_id = inv.id)
          THEN inv.total_cost_cents
        -- (KI-126) a fee line's cost is already extended by acres
        ELSE (SELECT COALESCE(sum(CASE WHEN ii.is_application_fee THEN ii.cost_cents
                                       ELSE ROUND(ii.cost_cents * ii.quantity)::bigint END), 0)
              FROM public.invoice_items ii WHERE ii.invoice_id = inv.id)
      END) FROM public.invoices inv WHERE inv.invoice_date BETWEEN p_period_start AND p_period_end AND inv.status IN ('posted', 'overdue', 'paid') AND inv.deleted_at IS NULL), 0),
      'draft_count', (SELECT count(*) FROM public.invoices WHERE invoice_date BETWEEN p_period_start AND p_period_end AND status IN ('draft', 'unposted') AND deleted_at IS NULL),
      'voided_count', (SELECT count(*) FROM public.invoices WHERE invoice_date BETWEEN p_period_start AND p_period_end AND status = 'voided' AND deleted_at IS NULL)
    ),
    -- (KI-129) money received: Record Payment, prepayment checks and live legacy rows
    'payments', jsonb_build_object('count', v_payments.payment_count, 'total_cents', v_payments.total_cents),
    -- M9: refunds paid outside CRX and returned checks recorded in the dates (returned checks are already netted out
    -- of payments received above).
    'refunds', (SELECT jsonb_build_object('count', count(*), 'total_cents', COALESCE(sum(mr.amount_cents), 0))
                  FROM public.money_reversals mr
                 WHERE mr.kind = 'outside_refund' AND mr.entry_date BETWEEN p_period_start AND p_period_end),
    'returned_checks', (SELECT jsonb_build_object('count', count(*), 'total_cents', COALESCE(sum(mr.amount_cents), 0))
                  FROM public.money_reversals mr
                 WHERE mr.kind = 'returned_check' AND mr.entry_date BETWEEN p_period_start AND p_period_end),
    'orders', jsonb_build_object('count', (SELECT count(*) FROM public.orders WHERE order_date BETWEEN p_period_start AND p_period_end AND deleted_at IS NULL AND status NOT IN ('cancelled', 'draft')), 'total_cents', COALESCE((SELECT sum((total_price * 100)::bigint) FROM public.orders WHERE order_date BETWEEN p_period_start AND p_period_end AND deleted_at IS NULL AND status NOT IN ('cancelled', 'draft')), 0)),
    'deliveries', jsonb_build_object('count', (SELECT count(*) FROM public.deliveries WHERE scheduled_date BETWEEN p_period_start AND p_period_end AND status NOT IN ('cancelled', 'voided') AND deleted_at IS NULL), 'completed_count', (SELECT count(*) FROM public.deliveries WHERE scheduled_date BETWEEN p_period_start AND p_period_end AND status = 'completed' AND deleted_at IS NULL)),
    'applications', jsonb_build_object('count', (SELECT count(*) FROM public.application_records WHERE application_date BETWEEN p_period_start AND p_period_end), 'total_acres', COALESCE((SELECT sum(total_acres) FROM public.application_records WHERE application_date BETWEEN p_period_start AND p_period_end), 0)),
    -- (KI-125) commission matched to the share of its sale billed in this period
    'commissions', (SELECT jsonb_build_object('earned_cents', r.earned_cents, 'paid_count', r.paid_count, 'basis', 'billed_share')
                       FROM public._report_commission_cents_20270203(p_period_start, p_period_end) r),
    'close_receipt', jsonb_build_object(
      'invoices_posted', (
        SELECT count(*) FROM public.invoices
         WHERE invoice_date BETWEEN p_period_start AND p_period_end
           AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL),
      'total_invoiced_cents', COALESCE((
        SELECT sum(total_amount_cents) FROM public.invoices
         WHERE invoice_date BETWEEN p_period_start AND p_period_end
           AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL), 0),
      'payments_received_cents', v_payments.total_cents,
      'refunds_paid_cents', COALESCE((SELECT sum(mr.amount_cents) FROM public.money_reversals mr
         WHERE mr.kind = 'outside_refund' AND mr.entry_date BETWEEN p_period_start AND p_period_end), 0),
      'returned_checks_cents', COALESCE((SELECT sum(mr.amount_cents) FROM public.money_reversals mr
         WHERE mr.kind = 'returned_check' AND mr.entry_date BETWEEN p_period_start AND p_period_end), 0),
      'orders_count', (
        SELECT count(*) FROM public.orders
         WHERE order_date BETWEEN p_period_start AND p_period_end AND deleted_at IS NULL),
      'deliveries_count', (
        SELECT count(*) FROM public.deliveries
         WHERE scheduled_date BETWEEN p_period_start AND p_period_end AND deleted_at IS NULL)
    )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public._get_bottom_line_pnl_cost_impl_20261019(p_start_date date, p_end_date date)
 RETURNS TABLE(line_item text, amount numeric, pct_of_revenue numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS
$function$
DECLARE
  v_revenue numeric := 0;
  v_cogs numeric := 0;
  v_gross_profit numeric := 0;
  v_commissions numeric := 0;
  v_net_profit numeric := 0;
BEGIN
  SELECT
    COALESCE(SUM(i.total_amount_cents - public._invoice_sales_tax_cents_20270109(i.id)), 0) / 100.0,
    COALESCE(SUM(CASE
      WHEN i.invoice_type = 'credit_memo'
       AND EXISTS (SELECT 1 FROM public.returns r WHERE r.credit_invoice_id = i.id)
        THEN i.total_cost_cents
      -- (KI-126) a fee line's cost is already extended by acres
      ELSE (SELECT COALESCE(SUM(CASE WHEN ii.is_application_fee THEN ii.cost_cents
                                     ELSE ROUND(ii.cost_cents * ii.quantity)::bigint END), 0)
            FROM public.invoice_items ii WHERE ii.invoice_id = i.id)
    END), 0) / 100.0
  INTO v_revenue, v_cogs
  FROM public.invoices i
  WHERE i.status IN ('posted', 'overdue', 'paid')
    AND i.invoice_date >= p_start_date
    AND i.invoice_date <= p_end_date
    AND i.deleted_at IS NULL;

  v_gross_profit := v_revenue - v_cogs;
  -- (KI-125) commission matched to the share of its sale billed in this period
  v_commissions := (SELECT r.earned_cents FROM public._report_commission_cents_20270203(p_start_date, p_end_date) r) / 100.0;
  v_net_profit := v_gross_profit - v_commissions;

  RETURN QUERY VALUES
    ('Revenue'::text, v_revenue, 100.0::numeric),
    ('Cost of Goods Sold', v_cogs, CASE WHEN v_revenue > 0 THEN ROUND(v_cogs / v_revenue * 100, 1) ELSE 0 END),
    ('Gross Profit', v_gross_profit, CASE WHEN v_revenue > 0 THEN ROUND(v_gross_profit / v_revenue * 100, 1) ELSE 0 END),
    ('Commissions', v_commissions, CASE WHEN v_revenue > 0 THEN ROUND(v_commissions / v_revenue * 100, 1) ELSE 0 END),
    ('Net Profit', v_net_profit, CASE WHEN v_revenue > 0 THEN ROUND(v_net_profit / v_revenue * 100, 1) ELSE 0 END);
END;
$function$;

CREATE OR REPLACE FUNCTION public._m9_check_records_20270225(
  p_customer_id uuid, p_allocation_set_id uuid, p_credit_ids uuid[], p_bucket_ids uuid[], p_invoice_ids uuid[],
  p_customer_debit bigint)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS
$function$
DECLARE
  v_code text;
BEGIN
  v_code := CASE
    -- every linked payment, allocation, invoice, credit and application is this customer's
    WHEN EXISTS (SELECT 1 FROM public.allocation_sets a WHERE a.id = p_allocation_set_id AND a.customer_id IS DISTINCT FROM p_customer_id)
      OR EXISTS (SELECT 1 FROM public.invoice_line_allocations l LEFT JOIN public.invoices i ON i.id = l.invoice_id
                  WHERE l.allocation_set_id = p_allocation_set_id
                    AND (l.bill_to_customer_id IS DISTINCT FROM p_customer_id OR i.customer_id IS DISTINCT FROM p_customer_id))
      OR EXISTS (SELECT 1 FROM public.prepay_credits pc WHERE pc.id = ANY (p_credit_ids) AND pc.customer_id IS DISTINCT FROM p_customer_id)
      OR EXISTS (SELECT 1 FROM public.prepay_applications pa JOIN public.invoices i ON i.id = pa.invoice_id
                  WHERE pa.prepay_credit_id = ANY (p_credit_ids) AND i.customer_id IS DISTINCT FROM p_customer_id)
      THEN 'CUSTOMER_MISMATCH'
    -- a Prepayment Manager check: every bucket its entry lists exists, is this customer's and is a check
    WHEN p_bucket_ids IS NOT NULL
         AND (cardinality(p_bucket_ids) = 0
              OR (SELECT count(*) FROM public.prepay_credits pc
                   WHERE pc.id = ANY (p_bucket_ids) AND pc.customer_id = p_customer_id
                     AND pc.source_type = 'check' AND pc.allocation_set_id IS NULL) <> cardinality(p_bucket_ids)
              -- the buckets are one receipt: one reference and one entry time
              OR (SELECT count(DISTINCT (pc.created_at, pc.source_reference)) FROM public.prepay_credits pc
                   WHERE pc.id = ANY (p_bucket_ids)) <> 1
              -- the entry is this customer's, for this check's reference
              OR EXISTS (SELECT 1 FROM public.financial_audit_log fal JOIN public.prepay_credits pc ON pc.id = p_bucket_ids[1]
                          WHERE fal.operation_type = 'prepay_credit_created' AND jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' AND fal.new_values -> 'credit_ids' @> jsonb_build_array(pc.id::text)
                            AND (fal.entity_id IS DISTINCT FROM p_customer_id
                                 OR (fal.new_values ->> 'reference_number') IS DISTINCT FROM pc.source_reference))
              -- each bucket is in exactly one entry
              OR EXISTS (SELECT 1 FROM unnest(p_bucket_ids) b(id)
                          WHERE (SELECT count(*) FROM public.financial_audit_log fal
                                  WHERE fal.operation_type = 'prepay_credit_created' AND jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' AND fal.new_values -> 'credit_ids' @> jsonb_build_array(b.id::text)) <> 1)
              -- no check bucket entered with them (same customer, reference and entry time) is missing from every entry
              OR EXISTS (SELECT 1 FROM public.prepay_credits o JOIN public.prepay_credits b ON b.id = ANY (p_bucket_ids)
                          WHERE o.customer_id = p_customer_id AND o.source_type = 'check' AND o.allocation_set_id IS NULL
                            AND o.created_at = b.created_at AND o.source_reference IS NOT DISTINCT FROM b.source_reference
                            AND NOT EXISTS (SELECT 1 FROM public.financial_audit_log fal
                                             WHERE fal.operation_type = 'prepay_credit_created' AND jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' AND fal.new_values -> 'credit_ids' @> jsonb_build_array(o.id::text))))
      THEN 'CHECK_BUCKETS'
    WHEN EXISTS (SELECT 1 FROM public.financial_audit_log fal
                  WHERE fal.operation_type = 'prepay_deleted'
                    AND (fal.entity_id = ANY (p_credit_ids)
                         -- a Prepayment Manager check deleted whole names every bucket
                         OR (jsonb_typeof(fal.new_values -> 'credit_ids') = 'array'
                             AND EXISTS (SELECT 1 FROM unnest(p_credit_ids) c(id)
                                          WHERE fal.new_values -> 'credit_ids' @> jsonb_build_array(c.id::text)))))
      THEN 'CREDIT_DELETED'
    WHEN EXISTS (SELECT 1 FROM public.financial_audit_log fal
                  WHERE fal.operation_type = 'prepay_edited' AND fal.entity_id = ANY (p_credit_ids)
                    AND (fal.old_values ->> 'original_amount_cents') IS DISTINCT FROM (fal.new_values ->> 'original_amount_cents'))
      THEN 'CREDIT_AMOUNT_EDITED'
    -- the check's face value (its buckets' amounts) is the total its entry recorded
    WHEN p_bucket_ids IS NOT NULL
         AND (SELECT fal.new_values -> 'total_cents' FROM public.financial_audit_log fal
               WHERE fal.operation_type = 'prepay_credit_created' AND jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' AND fal.new_values -> 'credit_ids' @> jsonb_build_array(p_bucket_ids[1]::text))
             IS DISTINCT FROM (SELECT to_jsonb(sum(pc.original_amount_cents)) FROM public.prepay_credits pc WHERE pc.id = ANY (p_bucket_ids))
      THEN 'CHECK_FACE_VALUE'
    -- a Record Payment: its allocated total is its invoice allocation rows, and those plus its prepay are the check
    WHEN EXISTS (SELECT 1 FROM public.allocation_sets a
                  WHERE a.id = p_allocation_set_id
                    AND (EXISTS (SELECT 1 FROM public.invoice_line_allocations l WHERE l.allocation_set_id = a.id
                                  AND (l.invoice_id IS NULL OR l.amount_cents <= 0))
                         OR COALESCE(a.total_allocated_cents, 0) IS DISTINCT FROM
                            (SELECT COALESCE(sum(l.amount_cents), 0) FROM public.invoice_line_allocations l WHERE l.allocation_set_id = a.id)
                         OR a.total_payment_cents IS DISTINCT FROM COALESCE(a.total_allocated_cents, 0)
                            + (SELECT COALESCE(sum(pc.original_amount_cents), 0) FROM public.prepay_credits pc
                                WHERE pc.allocation_set_id = a.id AND pc.source_type = 'overpayment')))
      THEN 'PAYMENT_TOTALS'
    -- each invoice touched: paid = its active payments' allocations less returned checks; prepay applied = its
    -- applications less the ones returned checks reversed
    WHEN EXISTS (SELECT 1 FROM public.invoices i
                  WHERE i.id = ANY (p_invoice_ids)
                    AND i.paid_amount_cents IS DISTINCT FROM
                        COALESCE((SELECT sum(l.amount_cents) FROM public.invoice_line_allocations l
                                    JOIN public.allocation_sets a ON a.id = l.allocation_set_id
                                   WHERE l.invoice_id = i.id AND a.is_active AND a.entity_type = 'payment'), 0)
                        - COALESCE((SELECT sum(r.amount_cents) FROM public.money_reversal_lines r
                                      WHERE r.invoice_id = i.id AND r.line_kind = 'invoice_payment'), 0))
      THEN 'INVOICE_PAID_MISMATCH'
    -- no active payment puts $0 or less on a touched invoice (a return must never drive paid below zero)
    WHEN EXISTS (SELECT 1 FROM public.invoice_line_allocations l JOIN public.allocation_sets a ON a.id = l.allocation_set_id
                  WHERE l.invoice_id = ANY (p_invoice_ids) AND a.is_active AND a.entity_type = 'payment' AND l.amount_cents <= 0)
      THEN 'INVOICE_NEGATIVE_ALLOCATION'
    WHEN EXISTS (SELECT 1 FROM public.invoices i
                  WHERE i.id = ANY (p_invoice_ids)
                    AND i.prepay_applied_cents IS DISTINCT FROM
                        COALESCE((SELECT sum(pa.applied_amount_cents) FROM public.prepay_applications pa WHERE pa.invoice_id = i.id), 0)
                        - COALESCE((SELECT sum(r.amount_cents) FROM public.money_reversal_lines r
                                      WHERE r.invoice_id = i.id AND r.line_kind = 'prepay_application'), 0))
      THEN 'INVOICE_PREPAY_MISMATCH'
    -- The whole customer (Sol round 4), not only what this touches: every credit's source payment is this customer's
    -- active payment (a voided one has $0 left), every application of its credits is on its own invoices, every credit
    -- agrees with its rows, and the stored balance is the credits' total.
    WHEN EXISTS (SELECT 1 FROM public.prepay_credits pc JOIN public.allocation_sets a ON a.id = pc.allocation_set_id
                  WHERE pc.customer_id = p_customer_id
                    AND (a.customer_id IS DISTINCT FROM p_customer_id OR a.entity_type IS DISTINCT FROM 'payment'
                         OR (NOT a.is_active AND (pc.original_amount_cents <> 0 OR pc.balance_cents <> 0))))
      THEN 'CREDIT_SOURCE_MISMATCH'
    -- every credit came from a Record Payment (overpayment, linked) or a Prepayment Manager check (check, unlinked)
    WHEN EXISTS (SELECT 1 FROM public.prepay_credits pc
                  WHERE pc.customer_id = p_customer_id
                    AND NOT ((pc.source_type = 'overpayment' AND pc.allocation_set_id IS NOT NULL)
                             OR (pc.source_type = 'check' AND pc.allocation_set_id IS NULL
                                 -- a Prepayment Manager check is proven by exactly one creation entry
                                 AND (SELECT count(*) FROM public.financial_audit_log fal
                                       WHERE fal.operation_type = 'prepay_credit_created'
                                         AND jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' AND fal.new_values -> 'credit_ids' @> jsonb_build_array(pc.id::text)) = 1)))
      THEN 'CREDIT_SOURCE_UNKNOWN'
    -- every Prepayment Manager entry naming one of the customer's check credits is one whole receipt of this
    -- customer: its buckets are all this customer's unlinked checks with the entry's reference and one entry time,
    -- they add up to the entry's recorded total, and no other check credit of that receipt sits outside it
    WHEN EXISTS (
      SELECT 1 FROM public.financial_audit_log fal
       WHERE fal.operation_type = 'prepay_credit_created'
         AND jsonb_typeof(fal.new_values -> 'credit_ids') = 'array'
         -- a check deleted whole (delete_prepay_credit, every bucket at $0) is no longer a receipt
         AND NOT (EXISTS (SELECT 1 FROM public.financial_audit_log d
                           WHERE d.operation_type = 'prepay_deleted' AND d.new_values ->> 'whole_check' = 'true'
                             AND jsonb_typeof(d.new_values -> 'credit_ids') = 'array'
                             AND (d.new_values -> 'credit_ids') @> (fal.new_values -> 'credit_ids')
                             AND (d.new_values -> 'credit_ids') <@ (fal.new_values -> 'credit_ids'))
                  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' THEN fal.new_values -> 'credit_ids' END) b(id)
                                    JOIN public.prepay_credits pc ON pc.id::text = b.id
                                   WHERE pc.original_amount_cents <> 0 OR pc.balance_cents <> 0))
         AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' THEN fal.new_values -> 'credit_ids' END) b(id)
                       JOIN public.prepay_credits pc ON pc.id::text = b.id
                      WHERE pc.customer_id = p_customer_id AND pc.source_type = 'check' AND pc.allocation_set_id IS NULL)
         AND (fal.entity_id IS DISTINCT FROM p_customer_id
              -- each bucket listed once
              OR jsonb_array_length(CASE WHEN jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' THEN fal.new_values -> 'credit_ids' END)
                 <> (SELECT count(DISTINCT b.id) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' THEN fal.new_values -> 'credit_ids' END) b(id))
              OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' THEN fal.new_values -> 'credit_ids' END) b(id)
                           LEFT JOIN public.prepay_credits pc ON pc.id::text = b.id
                          WHERE pc.id IS NULL OR pc.customer_id IS DISTINCT FROM p_customer_id
                             OR pc.source_type IS DISTINCT FROM 'check' OR pc.allocation_set_id IS NOT NULL
                             OR pc.source_reference IS DISTINCT FROM (fal.new_values ->> 'reference_number'))
              OR (SELECT count(DISTINCT pc.created_at) FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' THEN fal.new_values -> 'credit_ids' END) b(id)
                    JOIN public.prepay_credits pc ON pc.id::text = b.id) <> 1
              OR fal.new_values -> 'total_cents' IS DISTINCT FROM
                 (SELECT to_jsonb(sum(pc.original_amount_cents)) FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' THEN fal.new_values -> 'credit_ids' END) b(id)
                    JOIN public.prepay_credits pc ON pc.id::text = b.id)
              OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' THEN fal.new_values -> 'credit_ids' END) b(id)
                           JOIN public.prepay_credits pc ON pc.id::text = b.id
                           JOIN public.prepay_credits o ON o.customer_id = pc.customer_id AND o.source_type = 'check'
                                AND o.allocation_set_id IS NULL AND o.created_at = pc.created_at
                                AND o.source_reference IS NOT DISTINCT FROM pc.source_reference
                          WHERE NOT (jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' AND fal.new_values -> 'credit_ids' @> jsonb_build_array(o.id::text)))))
      THEN 'CHECK_ENTRY_MISMATCH'
    -- a Prepayment Manager entry recorded for this customer lists its buckets as an array of distinct ids
    WHEN EXISTS (SELECT 1 FROM public.financial_audit_log fal
                  WHERE fal.operation_type = 'prepay_credit_created' AND fal.entity_type = 'prepay_credit'
                    AND fal.entity_id = p_customer_id AND fal.new_values ? 'credit_ids'
                    AND (jsonb_typeof(fal.new_values -> 'credit_ids') IS DISTINCT FROM 'array'
                         OR jsonb_array_length(CASE WHEN jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' THEN fal.new_values -> 'credit_ids' END)
                            <> (SELECT count(DISTINCT b.id) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' THEN fal.new_values -> 'credit_ids' END) b(id))))
      THEN 'CHECK_ENTRY_MALFORMED'
    -- every active payment behind the customer's credits adds up (its invoice rows plus its prepay are the check)
    WHEN EXISTS (SELECT 1 FROM public.allocation_sets a
                  WHERE a.is_active
                    AND a.id IN (SELECT pc.allocation_set_id FROM public.prepay_credits pc WHERE pc.customer_id = p_customer_id)
                    AND (EXISTS (SELECT 1 FROM public.invoice_line_allocations l WHERE l.allocation_set_id = a.id
                                  AND (l.invoice_id IS NULL OR l.amount_cents <= 0))
                         OR EXISTS (SELECT 1 FROM public.prepay_credits pc WHERE pc.allocation_set_id = a.id
                                     AND pc.customer_id IS DISTINCT FROM a.customer_id)
                         OR COALESCE(a.total_allocated_cents, 0) IS DISTINCT FROM
                            (SELECT COALESCE(sum(l.amount_cents), 0) FROM public.invoice_line_allocations l WHERE l.allocation_set_id = a.id)
                         OR a.total_payment_cents IS DISTINCT FROM COALESCE(a.total_allocated_cents, 0)
                            + (SELECT COALESCE(sum(pc.original_amount_cents), 0) FROM public.prepay_credits pc
                                WHERE pc.allocation_set_id = a.id AND pc.source_type = 'overpayment')))
      THEN 'SOURCE_PAYMENT_TOTALS'
    WHEN EXISTS (SELECT 1 FROM public.prepay_applications pa
                   JOIN public.prepay_credits pc ON pc.id = pa.prepay_credit_id
                   JOIN public.invoices i ON i.id = pa.invoice_id
                  WHERE pc.customer_id = p_customer_id AND i.customer_id IS DISTINCT FROM p_customer_id)
      THEN 'APPLICATION_CUSTOMER_MISMATCH'
    WHEN EXISTS (SELECT 1 FROM public.prepay_credits pc
                  WHERE (pc.customer_id = p_customer_id OR pc.id = ANY (p_credit_ids))
                    AND pc.balance_cents IS DISTINCT FROM public._prepay_credit_computed_balance_20270225(pc.id))
      THEN 'CREDIT_DRIFT'
    WHEN (SELECT COALESCE(c.prepay_balance_cents, 0) FROM public.customers c WHERE c.id = p_customer_id)
         IS DISTINCT FROM (SELECT COALESCE(sum(pc.balance_cents), 0) FROM public.prepay_credits pc WHERE pc.customer_id = p_customer_id)
      THEN 'STORED_BALANCE_MISMATCH'
    WHEN (SELECT COALESCE(c.prepay_balance_cents, 0) FROM public.customers c WHERE c.id = p_customer_id) < p_customer_debit
      THEN 'STORED_BALANCE_LOW'
  END;
  IF v_code IS NOT NULL THEN
    RAISE EXCEPTION 'RECORD_NEEDS_HAND_CHECK: % (the records this touches do not agree; record it by hand)', v_code;
  END IF;
END;
$function$;
