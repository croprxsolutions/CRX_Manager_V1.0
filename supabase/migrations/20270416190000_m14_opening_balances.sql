-- WRITTEN 2026-12-04. STATUS: NOT APPLIED.
-- WHY (M14, Mason 4 Nov): each customer's Chem Man balance is carried into CRX on switch day. It shows on statements
--   and aging, and is left out of sales on Month-End, the close receipt and the P&L, so December sales are not
--   overstated. A credit balance becomes prepay credit. No Chem Man import. Plan: vault Plans/2026-12-03 M14 opening
--   balances plan.md (Taha OK 3 Dec); design approved 3 Dec (canvas page m14).
-- WHAT:
--   1. invoices.invoice_type gains 'opening_balance'; financial_audit_log gains 'opening_balance_recorded'.
--   2. record_opening_balance(customer, 'owed' | 'credit', cents, as_of, due_date, note, key): active admin only, keyed
--      replay, as-of date in an open month (check_period_open) and not after today (Chicago).
--      owed: a draft opening-balance invoice with one charge line "Opening balance" (type other, qty 1, no cost), then
--        posted through post_invoice itself, so numbering, the invoice_posted audit row (as-of aging and statements
--        read it) and every posting check are the ones every invoice gets. Due date = the one typed, else the as-of date.
--      credit: one prepay credit, source_type and payment_method 'opening_balance', label "Opening balance", dated on
--        its as-of day; customers.prepay_balance_cents rises by the amount.
--      Either way one financial_audit_log row 'opening_balance_recorded' (credit_ids for a credit, invoice_id for owed).
--   3. Guard triggers: an opening-balance invoice is only created by (2); it never changes type, never goes back to
--      draft or unposted (unpost refused), and its amount and lines never change once posted. An opening credit's
--      amount can't be edited (deleting an unused one still works). Payments, prepay, write-off and
--      void (open month) work as on any invoice.
--   4. Re-emits (pinned bodies, md5 below): _month_close_figures_20270208 (invoices.* and close_receipt.* skip the type;
--      new figure opening_balances {owed_count, owed_cents, credit_count, credit_cents}); _get_bottom_line_pnl_cost_impl_20261019
--      (revenue and cost skip the type); _m9_check_records_20270225 (an opening-balance credit proven by exactly one
--      creation entry is a known source, so refunds, returned checks and the balance check keep working for its customer).
-- NOT CHANGED: aging, statements, Record Payment, prepay apply, commission (types chemical_sale/misc_charge), sales tax,
--   standing discount, early-pay, finance charges, payments received (a credit counts only when source_type = 'check').
-- BASE BODIES md5 (CR stripped): _month_close_figures_20270208 dff3bd085b807abb8ca2f8a0d8b3de48; _get_bottom_line_pnl_cost_impl_20261019
--   a96d82a6d5465535f33a28be6820b1b8; _m9_check_records_20270225 88c82a589b07b0bf273f2c816ba7f984.
-- ROLLBACK: proof-only scripts/smoke/opening-balances-reverse.sql; use a reviewed forward migration for production recovery.
-- ORDERING: after 20270301180000 (M9) and 20270405130000 (M8); preflight pins the reviewed bodies and constraints.
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE m14_opening_balances_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;
DO $tx$
BEGIN
  IF to_regclass('pg_temp.m14_opening_balances_tx') IS NULL
     OR (SELECT transaction_id FROM pg_temp.m14_opening_balances_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'M14_NOT_IN_TRANSACTION';
  END IF;
END;
$tx$;

DO $preflight$
DECLARE v_bad text;
BEGIN
  IF to_regprocedure('public.record_opening_balance(uuid,text,bigint,date,date,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'M14_PREFLIGHT: already applied';
  END IF;
  SELECT string_agg(f.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._month_close_figures_20270208(date,date)', 'dff3bd085b807abb8ca2f8a0d8b3de48'),
      ('public._get_bottom_line_pnl_cost_impl_20261019(date,date)', 'a96d82a6d5465535f33a28be6820b1b8'),
      ('public._m9_check_records_20270225(uuid,uuid,uuid[],uuid[],uuid[],bigint)', '88c82a589b07b0bf273f2c816ba7f984')) AS f(sig, md5)
   WHERE to_regprocedure(f.sig) IS NULL
      OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure(f.sig)) IS DISTINCT FROM f.md5;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'M14_PREFLIGHT: drifted: %', v_bad; END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('_month_close_figures_20270208', '_get_bottom_line_pnl_cost_impl_20261019', '_m9_check_records_20270225', 'record_opening_balance')) <> 3 THEN
    RAISE EXCEPTION 'M14_PREFLIGHT: an unexpected overload of a replaced or new function exists';
  END IF;
  IF (SELECT md5(pg_get_constraintdef(oid)) FROM pg_constraint WHERE conname = 'invoices_invoice_type_check' AND conrelid = 'public.invoices'::regclass)
       IS DISTINCT FROM 'd8ba2cd2a035c0cfd68ec20f6fdab95e'
     OR (SELECT md5(pg_get_constraintdef(oid)) FROM pg_constraint WHERE conname = 'financial_audit_log_operation_type_check' AND conrelid = 'public.financial_audit_log'::regclass)
       IS DISTINCT FROM '7ff1ec1491e3652862b2d9032a830ba5' THEN
    RAISE EXCEPTION 'M14_PREFLIGHT: invoices_invoice_type_check or financial_audit_log_operation_type_check drifted';
  END IF;
  IF EXISTS (SELECT 1 FROM public.invoices WHERE invoice_type = 'opening_balance')
     OR EXISTS (SELECT 1 FROM public.prepay_credits WHERE source_type = 'opening_balance') THEN
    RAISE EXCEPTION 'M14_PREFLIGHT: opening-balance rows already exist';
  END IF;
END;
$preflight$;

-- 1. The new invoice type and audit operation ---------------------------------------------------------------------------
ALTER TABLE public.invoices DROP CONSTRAINT invoices_invoice_type_check;
ALTER TABLE public.invoices ADD CONSTRAINT invoices_invoice_type_check
  CHECK (invoice_type = ANY (ARRAY['chemical_sale'::text, 'field_application'::text, 'misc_charge'::text, 'credit_memo'::text, 'opening_balance'::text]));
ALTER TABLE public.financial_audit_log DROP CONSTRAINT financial_audit_log_operation_type_check;
ALTER TABLE public.financial_audit_log ADD CONSTRAINT financial_audit_log_operation_type_check
  CHECK ((operation_type = ANY (ARRAY['invoice_created'::text, 'invoice_posted'::text, 'invoice_unposted'::text, 'invoice_voided'::text, 'invoice_cancelled'::text, 'invoice_updated'::text, 'invoice_deleted'::text, 'invoice_marked_overdue'::text, 'payment_recorded'::text, 'payment_allocation'::text, 'payment_voided'::text, 'payment_allocated'::text, 'split_modified'::text, 'split_invoices_generated'::text, 'prepay_created'::text, 'prepay_applied'::text, 'prepay_credit_created'::text, 'prepay_batch_applied'::text, 'prepay_edited'::text, 'prepay_deleted'::text, 'prepay_reconciliation'::text, 'batch_prepay_apply'::text, 'write_off_recorded'::text, 'write_off_reversed'::text, 'write_off_applied'::text, 'finance_charge'::text, 'finance_charge_generated'::text, 'finance_charge_voided'::text, 'credit_memo_created'::text, 'credit_memo_applied'::text, 'credit_memo_unapplied'::text, 'return_created'::text, 'return_approved'::text, 'return_received'::text, 'return_credit_issued'::text, 'order_created'::text, 'order_updated'::text, 'order_voided'::text, 'order_cancelled'::text, 'order_restored'::text, 'delivery_created'::text, 'delivery_updated'::text, 'delivery_cancelled'::text, 'delivery_voided'::text, 'delivery_restored'::text, 'quote_converted'::text, 'blend_ticket_linked'::text, 'blend_ticket_unlinked'::text, 'commission_payment_created'::text, 'commission_payment_posted'::text, 'commission_payment_voided'::text, 'batch_post'::text, 'batch_void'::text, 'batch_payment'::text, 'period_reopened'::text, 'quote_status_reverted'::text, 'blend_ticket_approval_reversed'::text, 'cycle_count_completed'::text, 'vendor_bill_created'::text, 'vendor_bill_voided'::text, 'vendor_bill_updated'::text, 'vendor_payment_recorded'::text, 'vendor_payment_voided'::text, 'rup_sales_voided'::text, 'receiving_reversed'::text, 'payment_deleted'::text, 'allocation_set_deleted'::text, 'prepay_refunded_outside'::text, 'payment_returned'::text, 'opening_balance_recorded'::text])));

-- 2. The guard: only record_opening_balance creates one; it never goes back to draft; its lines never change -------------
CREATE FUNCTION public._guard_opening_balance_invoice_20270416()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.invoice_type = 'opening_balance'
       AND current_setting('crx.m14_opening_balance_insert', true) IS DISTINCT FROM NEW.customer_id::text THEN
      RAISE EXCEPTION 'OPENING_BALANCE_RECORD_ONLY: an opening balance is entered with Opening balance on the customer''s Financials';
    END IF;
    RETURN NEW;
  END IF;
  IF (OLD.invoice_type = 'opening_balance') IS DISTINCT FROM (NEW.invoice_type = 'opening_balance') THEN
    RAISE EXCEPTION 'OPENING_BALANCE_TYPE_LOCKED: an invoice cannot become, or stop being, an opening balance';
  END IF;
  -- Posted (or later): never back to draft or unposted, and its amount is the one entered (void_invoice zeroes the
  -- total in the same update that voids it).
  IF OLD.invoice_type = 'opening_balance' AND OLD.status NOT IN ('draft', 'unposted')
     AND (NEW.status IN ('draft', 'unposted')
          OR (NEW.total_amount_cents IS DISTINCT FROM OLD.total_amount_cents AND NEW.status IS DISTINCT FROM 'voided')) THEN
    RAISE EXCEPTION 'OPENING_BALANCE_LOCKED: an opening balance can''t be unposted or edited. Too high? Write off the extra. Too low? Add the missing part as another opening balance.';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._guard_opening_balance_invoice_20270416() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._guard_opening_balance_invoice_20270416() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_opening_balance_invoice
  BEFORE INSERT OR UPDATE OF invoice_type, status, total_amount_cents ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION public._guard_opening_balance_invoice_20270416();

CREATE FUNCTION public._guard_opening_balance_lines_20270416()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Any line write touching a posted (or later) opening-balance invoice, before or after the change; an update that
  -- changes nothing but updated_at is let through.
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'updated_at') = (to_jsonb(OLD) - 'updated_at') THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.invoices i
              WHERE i.id IN (CASE WHEN TG_OP <> 'INSERT' THEN OLD.invoice_id END, CASE WHEN TG_OP <> 'DELETE' THEN NEW.invoice_id END)
                AND i.invoice_type = 'opening_balance' AND i.status NOT IN ('draft', 'unposted')) THEN
    RAISE EXCEPTION 'OPENING_BALANCE_LOCKED: an opening balance can''t be unposted or edited. Too high? Write off the extra. Too low? Add the missing part as another opening balance.';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$function$;
ALTER FUNCTION public._guard_opening_balance_lines_20270416() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._guard_opening_balance_lines_20270416() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_opening_balance_lines
  BEFORE INSERT OR DELETE OR UPDATE ON public.invoice_items
  FOR EACH ROW EXECUTE FUNCTION public._guard_opening_balance_lines_20270416();

-- An opening credit's amount is the one entered, as the owed side's is: no edit up or down. Deleting an unused one
-- (delete_prepay_credit zeroes it) stays allowed; too low is fixed by another opening balance.
CREATE FUNCTION public._guard_opening_balance_credit_20270416()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF (OLD.source_type = 'opening_balance') IS DISTINCT FROM (NEW.source_type = 'opening_balance') THEN
    RAISE EXCEPTION 'OPENING_BALANCE_TYPE_LOCKED: a prepay credit cannot become, or stop being, an opening balance';
  END IF;
  IF OLD.source_type = 'opening_balance' AND NEW.original_amount_cents IS DISTINCT FROM OLD.original_amount_cents
     AND NOT (NEW.original_amount_cents = 0 AND OLD.balance_cents = OLD.original_amount_cents) THEN
    RAISE EXCEPTION 'OPENING_BALANCE_LOCKED: an opening credit''s amount can''t be edited. Too high and unused? Delete it and enter it again. Too low? Add the missing part as another opening balance.';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._guard_opening_balance_credit_20270416() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._guard_opening_balance_credit_20270416() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_opening_balance_credit
  BEFORE UPDATE OF original_amount_cents, source_type ON public.prepay_credits
  FOR EACH ROW EXECUTE FUNCTION public._guard_opening_balance_credit_20270416();

-- 3. The writer -----------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.record_opening_balance(
  p_customer_id uuid,
  p_kind text,
  p_amount_cents bigint,
  p_as_of date,
  p_due_date date DEFAULT NULL::date,
  p_note text DEFAULT NULL::text,
  p_idempotency_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor       uuid := auth.uid();
  v_today       date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_note        text := NULLIF(regexp_replace(p_note, '^\s+|\s+$', '', 'g'), '');
  v_fingerprint text;
  v_replay      jsonb;
  v_farm        text;
  v_label       text;
  v_invoice_id  uuid;
  v_number      text;
  v_credit_id   uuid;
  v_result      jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  -- FOR SHARE holds off a deactivation or demotion until this call commits.
  PERFORM 1 FROM public.profiles WHERE id = v_actor AND is_active = true AND role = 'admin' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE: only an active admin can record an opening balance'; END IF;
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '\S' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: record_opening_balance requires p_idempotency_key';
  END IF;

  v_fingerprint := public._replay_fingerprint_20261015(jsonb_build_object(
    'actor_id', v_actor, 'customer_id', p_customer_id, 'kind', p_kind, 'amount_cents', p_amount_cents,
    'as_of', p_as_of, 'due_date', p_due_date, 'note', v_note));
  v_replay := public.check_idempotency_intent(p_idempotency_key, 'record_opening_balance', v_actor, v_fingerprint);
  IF v_replay IS NOT NULL THEN
    IF jsonb_typeof(v_replay -> 'result') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_RESULT_INVALID'; END IF;
    RETURN v_replay -> 'result';
  END IF;

  IF p_customer_id IS NULL THEN RAISE EXCEPTION 'CUSTOMER_REQUIRED: choose the customer'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('owed', 'credit') THEN
    RAISE EXCEPTION 'BAD_VALUE: the opening balance is either owed or credit';
  END IF;
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: enter an amount above $0.00';
  END IF;
  IF p_amount_cents > 100000000000 THEN RAISE EXCEPTION 'INVALID_AMOUNT: the amount is too large'; END IF;
  IF p_as_of IS NULL OR NOT isfinite(p_as_of) THEN RAISE EXCEPTION 'BAD_VALUE: the as-of date must be a real date'; END IF;
  IF p_as_of < DATE '2000-01-01' OR (p_due_date IS NOT NULL AND p_due_date < DATE '2000-01-01') THEN
    RAISE EXCEPTION 'BAD_VALUE: dates before 01/01/2000 are not accepted';
  END IF;
  IF p_as_of > v_today THEN
    RAISE EXCEPTION 'AS_OF_IN_FUTURE: as-of date % is after today (%) in Central time', p_as_of, v_today;
  END IF;
  IF p_due_date IS NOT NULL AND (p_kind = 'credit' OR NOT isfinite(p_due_date)) THEN
    RAISE EXCEPTION 'BAD_VALUE: a due date is only for an amount owed, and must be a real date';
  END IF;
  IF length(v_note) > 2000 THEN RAISE EXCEPTION 'BAD_VALUE: the note is at most 2000 characters'; END IF;

  -- The month first (M7 lock order), then the customer.
  PERFORM public.check_period_open(p_as_of);
  SELECT farm_name INTO v_farm FROM public.customers WHERE id = p_customer_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CUSTOMER_NOT_FOUND: %', p_customer_id; END IF;
  v_label := 'Opening balance from Chem Man (as of ' || to_char(p_as_of, 'MM/DD/YYYY') || ')' || COALESCE(' · ' || v_note, '');

  IF p_kind = 'owed' THEN
    -- Insert as a draft (enforce_invoice_draft_on_insert), one charge line, then the real post.
    PERFORM set_config('crx.m14_opening_balance_insert', p_customer_id::text, true);
    INSERT INTO public.invoices (customer_id, invoice_type, status, season, invoice_date, due_date, due_date_is_custom,
                                 header_notes, total_amount_cents, created_by)
    VALUES (p_customer_id, 'opening_balance', 'draft', public.compute_season(p_as_of), p_as_of,
            COALESCE(p_due_date, p_as_of), true, v_label, p_amount_cents, v_actor)
    RETURNING id INTO v_invoice_id;
    PERFORM set_config('crx.m14_opening_balance_insert', '', true);
    INSERT INTO public.invoice_items (invoice_id, description, quantity, unit_price_cents, extended_cents, cost_cents,
                                      sort_order, notes, charge_type)
    VALUES (v_invoice_id, 'Opening balance', 1, p_amount_cents, p_amount_cents, 0, 0, v_label, 'other');
    PERFORM public.post_invoice(v_invoice_id, public._invoice_post_version(v_invoice_id),
                                'record_opening_balance:' || p_idempotency_key);
    SELECT invoice_number INTO v_number FROM public.invoices WHERE id = v_invoice_id;
  ELSE
    INSERT INTO public.prepay_credits (customer_id, original_amount_cents, balance_cents, season, payment_method,
                                       source_type, bucket_label, notes, created_by, created_at)
    VALUES (p_customer_id, p_amount_cents, p_amount_cents, public.compute_season(p_as_of), 'opening_balance',
            'opening_balance', 'Opening balance', v_label, v_actor,
            -- Dated on its as-of day, as the owed invoice is (noon Central, or now when it is today).
            CASE WHEN p_as_of = v_today THEN now() ELSE (p_as_of + time '12:00') AT TIME ZONE 'America/Chicago' END)
    RETURNING id INTO v_credit_id;
    UPDATE public.customers
       SET prepay_balance_cents = COALESCE(prepay_balance_cents, 0) + p_amount_cents, updated_at = now()
     WHERE id = p_customer_id;
  END IF;

  INSERT INTO public.financial_audit_log (
    operation_type, entity_type, entity_id, actor_user_id, actor_role, new_values, total_impact_cents, description)
  VALUES (
    'opening_balance_recorded', 'customer', p_customer_id, v_actor, 'admin',
    jsonb_build_object('kind', p_kind, 'amount_cents', p_amount_cents, 'as_of', p_as_of, 'due_date', COALESCE(p_due_date, CASE WHEN p_kind = 'owed' THEN p_as_of END),
                       'note', v_note, 'invoice_id', v_invoice_id,
                       'credit_ids', CASE WHEN v_credit_id IS NOT NULL THEN jsonb_build_array(v_credit_id::text) END),
    CASE WHEN p_kind = 'owed' THEN p_amount_cents ELSE -p_amount_cents END,
    'Opening balance $' || round(p_amount_cents / 100.0, 2) || CASE WHEN p_kind = 'owed' THEN ' owed by ' ELSE ' in credit for ' END
      || COALESCE(v_farm, 'customer') || COALESCE(' (' || v_number || ')', ''));

  v_result := jsonb_build_object(
    'kind', p_kind, 'customer_id', p_customer_id, 'amount_cents', p_amount_cents, 'as_of', p_as_of,
    'invoice_id', v_invoice_id, 'invoice_number', v_number, 'prepay_credit_id', v_credit_id,
    'prepay_balance_cents', (SELECT prepay_balance_cents FROM public.customers WHERE id = p_customer_id));
  PERFORM public.save_idempotency(p_idempotency_key, 'record_opening_balance', v_result);
  PERFORM public._bind_replay_receipt_20261015(p_idempotency_key, 'record_opening_balance', v_fingerprint);
  RETURN v_result;
END;
$function$;
ALTER FUNCTION public.record_opening_balance(uuid, text, bigint, date, date, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_opening_balance(uuid, text, bigint, date, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_opening_balance(uuid, text, bigint, date, date, text, text) TO authenticated, service_role;

-- 4. Re-emitted bodies --------------------------------------------------------------------------------------------------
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
      'posted_count', (SELECT count(*) FROM public.invoices WHERE invoice_date BETWEEN p_period_start AND p_period_end AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL AND invoice_type <> 'opening_balance'),
      'total_amount_cents', COALESCE((SELECT sum(total_amount_cents - public._invoice_sales_tax_cents_20270109(id)) FROM public.invoices WHERE invoice_date BETWEEN p_period_start AND p_period_end AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL AND invoice_type <> 'opening_balance'), 0),
      'total_cost_cents', COALESCE((SELECT sum(CASE
        WHEN inv.invoice_type = 'credit_memo'
         AND EXISTS (SELECT 1 FROM public.returns r WHERE r.credit_invoice_id = inv.id)
          THEN inv.total_cost_cents
        -- (KI-126) a fee line's cost is already extended by acres
        ELSE (SELECT COALESCE(sum(CASE WHEN ii.is_application_fee THEN ii.cost_cents
                                       ELSE ROUND(ii.cost_cents * ii.quantity)::bigint END), 0)
              FROM public.invoice_items ii WHERE ii.invoice_id = inv.id)
      END) FROM public.invoices inv WHERE inv.invoice_date BETWEEN p_period_start AND p_period_end AND inv.status IN ('posted', 'overdue', 'paid') AND inv.deleted_at IS NULL AND inv.invoice_type <> 'opening_balance'), 0),
      'draft_count', (SELECT count(*) FROM public.invoices WHERE invoice_date BETWEEN p_period_start AND p_period_end AND status IN ('draft', 'unposted') AND deleted_at IS NULL AND invoice_type <> 'opening_balance'),
      'voided_count', (SELECT count(*) FROM public.invoices WHERE invoice_date BETWEEN p_period_start AND p_period_end AND status = 'voided' AND deleted_at IS NULL AND invoice_type <> 'opening_balance')
    ),
    -- M14: opening balances carried over from Chem Man, kept out of sales above. Owed = posted opening-balance invoices
    -- dated in the period (voided ones left out); credit = opening-balance prepay credits dated in the period.
    'opening_balances', jsonb_build_object(
      'owed_count', (SELECT count(*) FROM public.invoices WHERE invoice_type = 'opening_balance' AND invoice_date BETWEEN p_period_start AND p_period_end AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL),
      'owed_cents', COALESCE((SELECT sum(total_amount_cents) FROM public.invoices WHERE invoice_type = 'opening_balance' AND invoice_date BETWEEN p_period_start AND p_period_end AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL), 0),
      'credit_count', (SELECT count(*) FROM public.prepay_credits WHERE source_type = 'opening_balance' AND original_amount_cents > 0 AND (created_at AT TIME ZONE 'America/Chicago')::date BETWEEN p_period_start AND p_period_end),
      'credit_cents', COALESCE((SELECT sum(original_amount_cents) FROM public.prepay_credits WHERE source_type = 'opening_balance' AND original_amount_cents > 0 AND (created_at AT TIME ZONE 'America/Chicago')::date BETWEEN p_period_start AND p_period_end), 0)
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
           AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL AND invoice_type <> 'opening_balance'),
      'total_invoiced_cents', COALESCE((
        SELECT sum(total_amount_cents) FROM public.invoices
         WHERE invoice_date BETWEEN p_period_start AND p_period_end
           AND status IN ('posted', 'overdue', 'paid') AND deleted_at IS NULL AND invoice_type <> 'opening_balance'), 0),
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
    AND i.deleted_at IS NULL
    AND i.invoice_type <> 'opening_balance';  -- M14: an opening balance is not a sale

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
                                         AND jsonb_typeof(fal.new_values -> 'credit_ids') = 'array' AND fal.new_values -> 'credit_ids' @> jsonb_build_array(pc.id::text)) = 1)
                             -- M14: an opening balance carried over from Chem Man, proven by exactly one entry
                             OR (pc.source_type = 'opening_balance' AND pc.allocation_set_id IS NULL
                                 AND (SELECT count(*) FROM public.financial_audit_log fal
                                       WHERE fal.operation_type = 'opening_balance_recorded' AND fal.entity_id = pc.customer_id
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

DO $postflight$
DECLARE v_bad text;
BEGIN
  SELECT string_agg(f.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._month_close_figures_20270208(date,date)', '9af53bb7c6aecfcf3a13a7b52d40afdb'),
      ('public._get_bottom_line_pnl_cost_impl_20261019(date,date)', 'c4ba135be8bdfd0bbaecd70f111f79ca'),
      ('public._m9_check_records_20270225(uuid,uuid,uuid[],uuid[],uuid[],bigint)', 'b74b7eb1392a42b5bac30cc5630ff488')) AS f(sig, md5)
   WHERE (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = to_regprocedure(f.sig)) IS DISTINCT FROM f.md5;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'M14_POSTFLIGHT: not the expected body: %', v_bad; END IF;
  IF (SELECT array_agg(g.who ORDER BY g.who) FROM (
        SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS who
          FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
         WHERE p.oid = to_regprocedure('public.record_opening_balance(uuid,text,bigint,date,date,text,text)')
           AND a.privilege_type = 'EXECUTE') g) IS DISTINCT FROM ARRAY['authenticated', 'postgres', 'service_role']::text[]
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure('public.record_opening_balance(uuid,text,bigint,date,date,text,text)')) THEN
    RAISE EXCEPTION 'M14_POSTFLIGHT: record_opening_balance grants or security differ';
  END IF;
END;
$postflight$;
