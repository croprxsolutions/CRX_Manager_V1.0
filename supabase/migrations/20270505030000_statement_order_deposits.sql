-- ============================================================================
-- 20270505030000_statement_order_deposits
-- T2.4 (December close, Track 2): a customer statement does not subtract money held for an order.
-- LOCAL CANDIDATE — NOT APPLIED. Its number must stay above T1.3's order_deposits.
-- Merges together with T1.3's order deposits or not at all.
-- ============================================================================
-- WHY: rule D14. A deposit taken on an order (T1.3) is an ordinary prepay_credits row, so today's statement nets it
--   off the amount due like free prepayment. A deposit is never netted from what the customer owes and never pays
--   other invoices.
-- WHAT: re-emits get_detailed_statement_data from its newest definition (20270502140000_statement_activity_rows.sql)
--   changing only the prepayment figures at the end:
--   - held_for_orders: [{ order_number, held_cents }] from T1.3's _order_deposits_held(customer, as_of), rows with
--     money held, in order-number order; held_for_orders_cents: their sum. A past date reads what was held at the
--     end of that date (T1.3's ledger: holds minus releases dated on or before it); today or later reads what is
--     held now. Nothing moves held money by itself (T1.3 releases by hand), so held is never netted or applied here.
--   - prepay_available_cents = prepayment on file - held (free prepayment only).
--   - amount_due_cents = open invoices - unapplied credit memos - free prepayment (a held deposit is not subtracted).
--   - Held more than the prepayment on file: today the statement refuses PREPAY_HELD_FOR_ORDERS_DRIFT (T1.3 keeps
--     held within each credit's balance at every commit, so this is wrong data); for a past date it refuses
--     HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE (the prepayment changed after that date). Never clamped.
--   Every other key, refusal, gate and figure is unchanged; a customer with no deposits gets the same payload plus
--   held_for_orders [] and held_for_orders_cents 0.
-- AND get_ar_reminder_candidates (newest definition 20261204100000_ki18_batch1_chicago_today.sql), one figure changed:
--   its prepay_balance_cents is now the FREE prepayment (on file - held for orders, never below 0). The Aging page skips
--   a past-due reminder when unapplied credit memos plus this figure cover the overdue total. Mason, 25 Dec 2026: only
--   free prepay pauses a past-due reminder. No email is sent here.
-- Owner, SECURITY DEFINER, STABLE, search_path and grants are unchanged (CREATE OR REPLACE keeps grants; the REVOKE
-- from PUBLIC and anon after it is a no-op that states the intent). Read-only: nothing is posted, applied or moved.
-- APPLY: after order_deposits. DB first: the statement screens refuse a payload without the new keys.
-- ROLLBACK: scripts/smoke/statement-order-deposits-reverse.sql (one transaction) restores both earlier bodies.
-- ============================================================================

-- Preflight: refuse unless the function is exactly the reviewed 20270502140000 definition (body, owner, settings,
-- grants) and T1.3's held read is in place. A second apply stops here (the body is no longer the base).
DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'get_detailed_statement_data') <> 1 THEN
    RAISE EXCEPTION 'STATEMENT_DEPOSITS_PREFLIGHT: get_detailed_statement_data is missing or has more than one overload';
  END IF;
  IF to_regprocedure('public.require_billing_staff()') IS NULL THEN
    RAISE EXCEPTION 'STATEMENT_DEPOSITS_PREFLIGHT: require_billing_staff() is missing (the M8 office-role migration is not applied)';
  END IF;
  IF to_regprocedure('public._order_deposits_held(uuid,date)') IS NULL
     OR pg_get_function_result(to_regprocedure('public._order_deposits_held(uuid,date)'))
        IS DISTINCT FROM 'TABLE(order_id uuid, order_number text, held_cents bigint)' THEN
    RAISE EXCEPTION 'STATEMENT_DEPOSITS_PREFLIGHT: _order_deposits_held(uuid, date) is missing or not the expected shape (the T1.3 order-deposit migration is not applied)';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END) FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_detailed_statement_data(uuid,date,text)'))
       IS DISTINCT FROM '3179fddd9cfce4a6f5490f30a9192ad8' THEN
    RAISE EXCEPTION 'STATEMENT_DEPOSITS_PREFLIGHT: get_detailed_statement_data drifted from the reviewed 20270502140000 definition (or this file is already applied)';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) || '|' || p.prosecdef::text || '|' || p.proowner::regrole::text || '|' || array_to_string(p.proconfig, ',')
        FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_ar_reminder_candidates()'))
       IS DISTINCT FROM 'b7cf51451ae4f61d1ccc037f95042c16|true|postgres|search_path=public, pg_temp' THEN
    RAISE EXCEPTION 'STATEMENT_DEPOSITS_PREFLIGHT: get_ar_reminder_candidates drifted from the reviewed 20261204100000 definition';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.get_detailed_statement_data(p_customer_id uuid, p_as_of_date date, p_mode text DEFAULT 'summary'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_customer RECORD;
  v_aging jsonb;
  v_balance bigint := 0;
  v_open_credit_cents bigint := 0;
  v_inv RECORD;
  v_items jsonb;
  v_shares jsonb;
  v_txn_list jsonb := '[]'::jsonb;
  v_days_aged integer;
  v_description text;
  v_grower_names text[];
  v_prepay bigint;
  v_activity jsonb;
  v_held jsonb;
  v_held_cents bigint;
BEGIN
  PERFORM public.require_billing_staff();
  SELECT * INTO v_customer FROM customers WHERE id = p_customer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Customer not found: %', p_customer_id;
  END IF;

  -- Generic void_invoice deliberately zeroes the mutable money columns. Its
  -- audit snapshot is not a complete event ledger for every possible change
  -- between the cutoff and the void, so emitting a guessed historical balance
  -- would be unsafe. Credit-memo unapply is different: it preserves the memo's
  -- face amount and reverses applications in the immutable application ledger.
  IF EXISTS (
    SELECT 1
    FROM invoices i
    WHERE i.customer_id = p_customer_id
      AND public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date)
      AND i.invoice_date <= p_as_of_date
      AND (i.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date
      AND EXISTS (
        SELECT 1
        FROM financial_audit_log fal
        WHERE fal.entity_type = 'invoice'
          AND fal.entity_id = i.id
          AND fal.operation_type = 'invoice_voided'
      )
  ) THEN
    RAISE EXCEPTION 'HISTORICAL_VOID_RECONSTRUCTION_UNAVAILABLE: a later generic invoice void prevents a trustworthy statement at this cutoff';
  END IF;

  -- An invoice unposted after the cutoff becomes editable again.  The audit
  -- ledger records its posting interval but not every subsequent header or
  -- line-item edit, so today's mutable row cannot prove its former contents.
  IF EXISTS (
    SELECT 1
    FROM invoices i
    WHERE i.customer_id = p_customer_id
      AND public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date)
      AND i.invoice_date <= p_as_of_date
      AND EXISTS (
        SELECT 1
        FROM financial_audit_log fal
        WHERE fal.entity_type = 'invoice'
          AND fal.entity_id = i.id
          AND fal.operation_type = 'invoice_unposted'
          AND (fal.created_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date
      )
  ) THEN
    RAISE EXCEPTION 'HISTORICAL_UNPOST_RECONSTRUCTION_UNAVAILABLE: a later invoice unpost prevents a trustworthy statement at this cutoff';
  END IF;

  IF public.statement_customer_has_later_balance_activity(p_customer_id, p_as_of_date) THEN
    RAISE EXCEPTION 'HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE: later payment, prepay, or write-off activity prevents a trustworthy statement at this cutoff';
  END IF;

  -- The generated balance contains today's credit_applied_cents. Replace that
  -- one lever with applications active at the cutoff so a later application or
  -- reversal changes neither side of a regenerated historical statement.
  FOR v_inv IN
    SELECT i.*,
      (
        i.balance_cents
        + i.credit_applied_cents
        - credit_at_cutoff.applied_cents
      )::bigint AS statement_balance_cents
    FROM invoices i
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(cma.amount_cents), 0)::bigint AS applied_cents
      FROM credit_memo_applications cma
      WHERE cma.target_invoice_id = i.id
        AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
        AND (cma.reversed_at IS NULL OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    ) credit_at_cutoff
    WHERE i.customer_id = p_customer_id
      AND i.invoice_type <> 'credit_memo'
      AND public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date)
      AND (i.voided_at IS NULL OR (i.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND (i.deleted_at IS NULL OR (i.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND i.invoice_date <= p_as_of_date
      AND (
        i.balance_cents
        + i.credit_applied_cents
        - credit_at_cutoff.applied_cents
      ) > 0
    ORDER BY i.invoice_date, i.invoice_number
  LOOP
    v_balance := v_balance + v_inv.statement_balance_cents;
    v_days_aged := p_as_of_date - v_inv.invoice_date;

    IF v_inv.invoice_type = 'field_application' AND v_inv.crop_type IS NOT NULL THEN
      v_description := COALESCE(v_inv.crop_type, '')
        || ' - ' || COALESCE(v_inv.total_acres::text, '')
        || ' - ' || COALESCE(array_to_string(v_inv.field_names, ', '), '');
    ELSIF v_inv.invoice_type = 'chemical_sale' THEN
      v_description := 'Chemical Sale: ' || COALESCE(v_inv.header_notes, '');
    ELSE
      v_description := COALESCE(v_inv.header_notes, v_inv.invoice_type);
    END IF;

    -- T2.1 (Taha, 2026-12-23): a statement shows only this customer's own share. An invoice that carries another
    -- customer's share too (the older one-invoice split) returns no shares and prints as billed.
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'customer_id', s.customer_id,
          'customer_name', s.customer_name,
          'split_percentage', s.split_percentage,
          'acres', s.acres,
          'amount_cents', s.amount_cents,
          'is_primary', s.is_primary,
          'price_per_acre_cents', s.price_per_acre_cents,
          'pricing_note', s.pricing_note
        ) ORDER BY s.sort_order
      ),
      '[]'::jsonb
    )
    INTO v_shares
    FROM invoice_shares s
    WHERE s.invoice_id = v_inv.id
      AND s.customer_id = p_customer_id
      AND NOT EXISTS (
        SELECT 1 FROM invoice_shares o
        WHERE o.invoice_id = v_inv.id AND o.customer_id IS DISTINCT FROM p_customer_id
      );

    -- Grower names follow the same rule: this customer's own name only, and none ('{}') on an invoice that also
    -- carries another customer's share. An invoice with no shares keeps NULL, as before.
    SELECT CASE
      WHEN count(*) = 0 THEN NULL
      WHEN bool_or(s.customer_id IS DISTINCT FROM p_customer_id) THEN '{}'::text[]
      ELSE array_agg(s.customer_name ORDER BY s.sort_order)
    END
    INTO v_grower_names
    FROM invoice_shares s
    WHERE s.invoice_id = v_inv.id;

    v_items := '[]'::jsonb;
    IF p_mode = 'detailed' THEN
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'product_name', ii.description,
            'epa_registration', ii.epa_registration,
            'rate_per_acre', ii.rate_per_acre,
            'rate_unit', ii.rate_unit,
            'total_applied', ii.total_applied,
            'total_applied_unit', ii.total_applied_unit,
            'total_applied_gl_lb', ii.total_applied_gl_lb,
            'gl_lb_unit', ii.gl_lb_unit,
            'unit_price_cents', ii.unit_price_cents,
            'total_cost_cents', ii.extended_cents,
            'is_application_fee', COALESCE(ii.is_application_fee, false),
            'quantity', ii.quantity,
            'unit_size', ii.unit_size,
            'product_form', ii.product_form
          ) ORDER BY ii.sort_order
        ),
        '[]'::jsonb
      )
      INTO v_items
      FROM invoice_items ii
      WHERE ii.invoice_id = v_inv.id;
    END IF;

    -- T2.1: the rows that took this invoice from its total to its statement balance, one lever at a time (cash paid,
    -- prepay applied, write-offs, credits active at the cutoff). Each traced row is listed; whatever a lever's rows do
    -- not explain (a hand-edited or Chem Man-imported amount; a legacy payments row has no invoice) is ONE undated
    -- summary row, so total_amount_cents + sum(activity) = balance_cents always holds.
    WITH raw AS (
      -- Dated like the running statement: the payment date, else the Chicago day the payment was recorded.
      SELECT 'paid' AS lever, 'payment' AS kind,
        COALESCE(a.payment_date, (a.created_at AT TIME ZONE 'America/Chicago')::date) AS d,
        COALESCE(n.cn, CASE WHEN a.payment_method = 'check' THEN n.rc ELSE n.rn END) AS ref,
        -- One "#" whichever screen saved the check: Record Payment fills check_number, Invoice Detail only the reference.
        'Payment received: ' || CASE
          WHEN n.cn IS NOT NULL THEN 'Check #' || n.cn
          WHEN a.payment_method = 'check' AND n.rc IS NOT NULL THEN 'Check #' || n.rc
          WHEN a.payment_method = 'ach' THEN 'ACH'
          ELSE initcap(replace(COALESCE(a.payment_method, 'other'), '_', ' ')) END AS descr,
        -sum(l.amount_cents)::bigint AS cents, 1 AS rnk, a.created_at AS ca, a.id AS sort_id
      FROM invoice_line_allocations l
      JOIN allocation_sets a ON a.id = l.allocation_set_id
      -- As printed, blank -> NULL: a check number (cn), or a check's reference (rc), loses every leading "#" and space
      -- ("##7788", "# 7788" -> "7788"); any other reference (rn: ACH, wire) is only trimmed ("#ACH-397" stays).
      CROSS JOIN LATERAL (SELECT
        NULLIF(regexp_replace(btrim(a.check_number), '^[#[:space:]]+', ''), '') AS cn,
        NULLIF(regexp_replace(btrim(a.reference_number), '^[#[:space:]]+', ''), '') AS rc,
        NULLIF(btrim(a.reference_number), '') AS rn) n
      WHERE l.invoice_id = v_inv.id AND a.is_active AND a.entity_type = 'payment'
      GROUP BY a.id, n.cn, n.rc, n.rn
      UNION ALL
      SELECT 'prepay', 'prepay', (pa.applied_at AT TIME ZONE 'America/Chicago')::date, NULL, 'Prepayment applied',
        -pa.applied_amount_cents, 2, pa.applied_at, pa.id
      FROM prepay_applications pa
      WHERE pa.invoice_id = v_inv.id
      UNION ALL
      SELECT 'credit', 'credit', (cma.applied_at AT TIME ZONE 'America/Chicago')::date, NULLIF(btrim(cm.invoice_number), ''),
        'Credit memo' || COALESCE(' ' || NULLIF(btrim(cm.invoice_number), ''), '') || ' applied', -cma.amount_cents, 3,
        cma.applied_at, cma.id
      FROM credit_memo_applications cma
      JOIN invoices cm ON cm.id = cma.credit_memo_id
      WHERE cma.target_invoice_id = v_inv.id
        AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
        AND (cma.reversed_at IS NULL OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      UNION ALL
      SELECT 'write_off', CASE WHEN wo.kind = 'early_pay_discount' THEN 'discount' ELSE 'write_off' END,
        (wo.created_at AT TIME ZONE 'America/Chicago')::date, NULL,
        CASE WHEN wo.kind = 'early_pay_discount' THEN 'Early-pay discount' ELSE 'Write-off' END,
        -wo.amount_cents, 4, wo.created_at, wo.id
      FROM write_offs wo
      WHERE wo.invoice_id = v_inv.id AND wo.reversed_at IS NULL
      UNION ALL
      -- A returned check puts back what it paid, in cash (paid lever) and through its prepay (prepay lever).
      -- Its reference is normalised like a check's (the return keeps the check's "#7788" as typed).
      SELECT CASE WHEN r.line_kind = 'invoice_payment' THEN 'paid' ELSE 'prepay' END, 'returned_check', mr.entry_date,
        n.rn, 'Returned check' || COALESCE(' #' || n.rn, ''),
        sum(r.amount_cents)::bigint, 5, mr.created_at, mr.id
      FROM money_reversal_lines r
      JOIN money_reversals mr ON mr.id = r.reversal_id
      CROSS JOIN LATERAL (SELECT NULLIF(regexp_replace(btrim(mr.reference), '^[#[:space:]]+', ''), '') AS rn) n
      WHERE r.invoice_id = v_inv.id AND mr.kind = 'returned_check' AND r.line_kind IN ('invoice_payment', 'prepay_application')
      GROUP BY r.line_kind, mr.id, n.rn
    ), act AS (
      -- Every traced row on or before the cutoff (a returned check's cash and prepay parts are one row).
      SELECT raw.kind, raw.d, raw.ref, raw.descr, sum(raw.cents)::bigint AS cents, false AS is_summary, raw.rnk, raw.ca, raw.sort_id
      FROM raw
      WHERE raw.d <= p_as_of_date
      GROUP BY raw.kind, raw.d, raw.ref, raw.descr, raw.rnk, raw.ca, raw.sort_id
      UNION ALL
      -- Then one undated remainder row per lever whose column the traced rows do not fully explain.
      SELECT x.kind, NULL, NULL, CASE WHEN x.rem > 0 THEN 'Balance adjustment' ELSE x.descr END, x.rem, true, x.rnk, NULL, NULL
      FROM (
        SELECT lv.kind, lv.descr, lv.rnk,
          -lv.cents - COALESCE((SELECT sum(raw.cents) FROM raw WHERE raw.lever = lv.lever AND raw.d <= p_as_of_date), 0) AS rem
        FROM (VALUES
          ('paid', 'payment', 'Earlier payments (not itemised)', v_inv.paid_amount_cents::bigint, 6),
          ('prepay', 'prepay', 'Earlier prepayment applied', v_inv.prepay_applied_cents::bigint, 7),
          ('write_off', 'write_off', 'Earlier write-offs and discounts', v_inv.write_off_cents::bigint, 8),
          ('credit', 'credit', 'Earlier credits applied',
            (v_inv.balance_cents + v_inv.credit_applied_cents - v_inv.statement_balance_cents)::bigint, 9)
        ) AS lv(lever, kind, descr, cents, rnk)
      ) x
      WHERE x.rem <> 0
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'kind', act.kind, 'date', act.d, 'reference', act.ref, 'description', act.descr, 'amount_cents', act.cents,
        'is_summary', act.is_summary
      ) ORDER BY act.d, act.ca, act.rnk, act.sort_id), '[]'::jsonb)
    INTO v_activity
    FROM act;

    v_txn_list := v_txn_list || jsonb_build_object(
      'invoice_number', v_inv.invoice_number,
      'invoice_date', v_inv.invoice_date,
      'due_date', v_inv.due_date,
      'invoice_type', v_inv.invoice_type,
      'status', v_inv.status,
      'days_aged', v_days_aged,
      'description', v_description,
      'crop_type', v_inv.crop_type,
      'field_names', v_inv.field_names,
      'total_acres', v_inv.total_acres,
      'grower_names', v_grower_names,
      'total_amount_cents', v_inv.total_amount_cents,
      'paid_amount_cents', v_inv.paid_amount_cents,
      'prepay_applied_cents', v_inv.prepay_applied_cents,
      'balance_cents', v_inv.statement_balance_cents,
      'items', v_items,
      'shares', v_shares,
      -- T2.1: finance_charges.invoice_id is the charge's own generated invoice (every writer since 20260218200000), so
      -- the only charge "linked" to an invoice is the invoice itself: listing it again under that invoice repeated its
      -- whole amount. Always 0 now; the key stays so the payload keeps its shape.
      'finance_charge_cents', 0::bigint,
      'net_due_cents', v_inv.statement_balance_cents,
      'activity', v_activity,
      'price_per_acre', CASE
        WHEN v_inv.total_acres > 0 THEN
          round(v_inv.total_amount_cents / 100.0 / v_inv.total_acres, 2)
        ELSE NULL
      END
    );
  END LOOP;

  WITH statement_invoices AS (
    SELECT i.*,
      (
        i.balance_cents
        + i.credit_applied_cents
        - credit_at_cutoff.applied_cents
      )::bigint AS statement_balance_cents
    FROM invoices i
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(cma.amount_cents), 0)::bigint AS applied_cents
      FROM credit_memo_applications cma
      WHERE cma.target_invoice_id = i.id
        AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
        AND (cma.reversed_at IS NULL OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    ) credit_at_cutoff
    WHERE i.customer_id = p_customer_id
      AND i.invoice_type <> 'credit_memo'
      AND public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date)
      AND (i.voided_at IS NULL OR (i.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND (i.deleted_at IS NULL OR (i.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      AND i.invoice_date <= p_as_of_date
  )
  SELECT jsonb_build_object(
    'current_cents', COALESCE(sum(CASE WHEN p_as_of_date - COALESCE(i.due_date, i.invoice_date) <= 29 THEN i.statement_balance_cents ELSE 0 END), 0),
    'days_30_cents', COALESCE(sum(CASE WHEN p_as_of_date - COALESCE(i.due_date, i.invoice_date) BETWEEN 30 AND 59 THEN i.statement_balance_cents ELSE 0 END), 0),
    'days_60_cents', COALESCE(sum(CASE WHEN p_as_of_date - COALESCE(i.due_date, i.invoice_date) BETWEEN 60 AND 89 THEN i.statement_balance_cents ELSE 0 END), 0),
    'days_90_cents', COALESCE(sum(CASE WHEN p_as_of_date - COALESCE(i.due_date, i.invoice_date) BETWEEN 90 AND 119 THEN i.statement_balance_cents ELSE 0 END), 0),
    'over_120_cents', COALESCE(sum(CASE WHEN p_as_of_date - COALESCE(i.due_date, i.invoice_date) >= 120 THEN i.statement_balance_cents ELSE 0 END), 0)
  )
  INTO v_aging
  FROM statement_invoices i
  WHERE i.statement_balance_cents > 0;

  -- `balance_cents` is the memo's *current* generated balance.  A statement
  -- regenerated for an earlier date must instead replay the immutable credit
  -- application ledger as it stood on that date: applications made later do
  -- not reduce the historical credit, while an application reversed later was
  -- still consuming credit at the cutoff.
  SELECT COALESCE(SUM(
    GREATEST(-ci.total_amount_cents - COALESCE((
      SELECT SUM(cma.amount_cents)
      FROM credit_memo_applications cma
      WHERE cma.credit_memo_id = ci.id
        AND (cma.applied_at AT TIME ZONE 'America/Chicago')::date <= p_as_of_date
        AND (cma.reversed_at IS NULL OR (cma.reversed_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    ), 0), 0::bigint)
  ), 0)::bigint
  INTO v_open_credit_cents
  FROM invoices ci
  WHERE ci.customer_id = p_customer_id
    AND ci.invoice_type = 'credit_memo'
    AND public.statement_invoice_was_posted_as_of(ci.id, ci.posted_at, p_as_of_date)
    AND (ci.voided_at IS NULL OR (ci.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    AND (ci.deleted_at IS NULL OR (ci.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
    AND ci.invoice_date <= p_as_of_date;

  -- #3629: unapplied prepayment is netted off the amount due like credit memos.
  -- The cached customers.prepay_balance_cents must equal the sum of the credits'
  -- own balances; when it does not (or either is negative) the statement refuses
  -- instead of printing a wrong figure. Printing never posts or moves credit.
  SELECT COALESCE(SUM(pc.balance_cents), 0)::bigint
  INTO v_prepay
  FROM prepay_credits pc
  WHERE pc.customer_id = p_customer_id;

  IF v_customer.prepay_balance_cents IS DISTINCT FROM v_prepay OR v_prepay < 0 THEN
    RAISE EXCEPTION 'PREPAY_BALANCE_DRIFT: the stored prepayment balance does not match the prepayment credits, so a trustworthy statement cannot be printed';
  END IF;

  -- A past-dated statement may show prepayment only when the history guard
  -- above could test this customer (an invoice posted on or before the cutoff).
  IF v_prepay > 0
     AND p_as_of_date < (now() AT TIME ZONE 'America/Chicago')::date
     AND NOT EXISTS (
       SELECT 1
       FROM invoices i
       WHERE i.customer_id = p_customer_id
         AND i.invoice_date <= p_as_of_date
         AND public.statement_invoice_was_posted_as_of(i.id, i.posted_at, p_as_of_date)
     ) THEN
    RAISE EXCEPTION 'HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE: prepayment on file cannot be shown for a past statement date with no earlier posted invoice';
  END IF;

  -- T2.4 (rule D14): prepayment held for an order (T1.3) is never netted from what the customer owes. Each order with
  -- money held prints on its own line; only the rest of the prepayment (free) is netted. Held is read as of the
  -- statement date for a past date (T1.3's as-of rule), else as it stands now.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('order_number', h.order_number, 'held_cents', h.held_cents)
           ORDER BY h.order_number, h.order_id), '[]'::jsonb),
         COALESCE(sum(h.held_cents), 0)::bigint
  INTO v_held, v_held_cents
  FROM public._order_deposits_held(p_customer_id,
         CASE WHEN p_as_of_date < (now() AT TIME ZONE 'America/Chicago')::date THEN p_as_of_date END) h
  WHERE h.held_cents > 0;

  -- Held can never be more than the prepayment it is held from (T1.3's rule, at every commit). Today that means the
  -- data is wrong: refuse, as for PREPAY_BALANCE_DRIFT. For a past date the comparison is with TODAY's prepayment,
  -- so more held then than is on file now only means the prepayment changed after the date (held money applied or
  -- refunded later): that date cannot be shown truthfully. Never clamped.
  IF v_held_cents > v_prepay THEN
    IF p_as_of_date < (now() AT TIME ZONE 'America/Chicago')::date THEN
      RAISE EXCEPTION 'HISTORICAL_BALANCE_RECONSTRUCTION_UNAVAILABLE: prepayment held for orders at this date is more than the prepayment on file today, so the prepayment changed after it and a trustworthy statement cannot be printed for this date';
    END IF;
    RAISE EXCEPTION 'PREPAY_HELD_FOR_ORDERS_DRIFT: prepayment held for orders is more than the prepayment on file, so a trustworthy statement cannot be printed';
  END IF;

  RETURN jsonb_build_object(
    'customer', jsonb_build_object(
      'id', v_customer.id,
      'farm_name', v_customer.farm_name,
      'contact_name', v_customer.contact_name,
      'account_number', v_customer.account_number,
      'email', v_customer.email,
      'phone', v_customer.phone,
      'billing_address', v_customer.billing_address,
      'city', v_customer.city,
      'state', v_customer.state,
      'zip', v_customer.zip,
      'payment_terms', v_customer.payment_terms
    ),
    'transactions', v_txn_list,
    'aging', v_aging,
    'outstanding_balance_cents', v_balance,
    'open_credit_cents', v_open_credit_cents,
    'net_account_position_cents', v_balance - v_open_credit_cents,
    'prepay_available_cents', v_prepay - v_held_cents,
    'amount_due_cents', v_balance - v_open_credit_cents - (v_prepay - v_held_cents),
    'held_for_orders', v_held,
    'held_for_orders_cents', v_held_cents,
    'as_of_date', p_as_of_date,
    'mode', p_mode
  );
END;
$function$;

-- A no-op today (neither PUBLIC nor anon holds EXECUTE), stated so a re-emitted SECURITY DEFINER function always says so.
REVOKE ALL ON FUNCTION public.get_detailed_statement_data(uuid, date, text) FROM PUBLIC, anon;

CREATE OR REPLACE FUNCTION public.get_ar_reminder_candidates()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  result jsonb;
  _role  text;
  v_setting_raw text;
  v_num numeric;
  v_threshold int;
BEGIN
  -- Active admins only, from the profile (no JWT claim shortcut); NULL-safe.
  SELECT role INTO _role FROM public.profiles WHERE id = auth.uid() AND is_active = true;
  IF _role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'permission denied: admin role required';
  END IF;

  -- Configurable threshold (Settings > app_settings.ar_reminder_days). Robust: take the LEADING
  -- integer part (so '30', '30.0', ' 45 ' all read as 30/30/45 — NOT digit-stripping, which would
  -- turn '30.0'->300 or '1e2'->12), default 30 on blank/garbage/missing, clamp 1..3650 so a bad
  -- value can never break the report.
  SELECT setting_value INTO v_setting_raw FROM app_settings WHERE setting_key = 'ar_reminder_days';
  v_num := (regexp_match(COALESCE(v_setting_raw, ''), '^\s*(\d+)'))[1]::numeric;
  v_threshold := CASE WHEN v_num IS NULL THEN 30 ELSE LEAST(GREATEST(v_num, 1), 3650)::int END;

  SELECT COALESCE(jsonb_agg(row_to_json(cust_agg)::jsonb), '[]'::jsonb)
  INTO result
  FROM (
    SELECT
      c.id AS customer_id,
      c.farm_name,
      c.email,
      -- T2.4: free prepayment only. Money held for an order pays nothing else, so it never pauses a reminder. The key
      -- keeps its name, so an app version already open follows the same rule.
      GREATEST(c.prepay_balance_cents - COALESCE((SELECT sum(h.held_cents) FROM public._order_deposits_held(c.id) h), 0), 0)::bigint AS prepay_balance_cents,
      (SELECT COALESCE(-SUM(ci.balance_cents), 0)::bigint
         FROM invoices ci
        WHERE ci.customer_id = c.id
          AND ci.invoice_type = 'credit_memo'
          AND ci.status = 'posted'
          AND ci.balance_cents < 0
          AND ci.deleted_at IS NULL) AS open_credit_cents,
      MAX(((now() AT TIME ZONE 'America/Chicago')::date - COALESCE(i.due_date, i.invoice_date))) AS max_days_past_due,
      COALESCE(SUM(GREATEST(i.balance_cents, 0)), 0) / 100.0 AS total_balance,
      jsonb_agg(jsonb_build_object(
        'invoice_id', i.id,
        'invoice_number', i.invoice_number,
        'invoice_date', i.invoice_date,
        'balance_cents', i.balance_cents,
        'days_past_due', ((now() AT TIME ZONE 'America/Chicago')::date - COALESCE(i.due_date, i.invoice_date))
      ) ORDER BY i.invoice_date) AS invoices
    FROM invoices i
    JOIN customers c ON c.id = i.customer_id
    WHERE i.status IN ('posted', 'overdue')
      AND i.balance_cents > 0
      AND ((now() AT TIME ZONE 'America/Chicago')::date - COALESCE(i.due_date, i.invoice_date)) > v_threshold
      AND c.email IS NOT NULL
      AND c.email <> ''
    GROUP BY c.id, c.farm_name, c.email, c.prepay_balance_cents
    ORDER BY max_days_past_due DESC
  ) cust_agg;

  RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_ar_reminder_candidates() FROM PUBLIC, anon;

-- Postflight: the re-emit kept owner, SECURITY DEFINER, STABLE, search_path and grants; the new keys are present.
DO $postflight$
DECLARE
  v_p pg_proc%ROWTYPE;
  v_oid oid := to_regprocedure('public.get_detailed_statement_data(uuid,date,text)');
BEGIN
  SELECT * INTO v_p FROM pg_proc WHERE oid = v_oid;
  IF v_p.proowner::regrole::text <> 'postgres' OR NOT v_p.prosecdef OR v_p.provolatile <> 's'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'] THEN
    RAISE EXCEPTION 'STATEMENT_DEPOSITS_POSTFLIGHT: owner, SECURITY DEFINER, STABLE or search_path changed';
  END IF;
  IF NOT has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_oid, 'EXECUTE')
     OR has_function_privilege('anon', v_oid, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM aclexplode(v_p.proacl) a WHERE a.grantee = 0) THEN
    RAISE EXCEPTION 'STATEMENT_DEPOSITS_POSTFLIGHT: grants changed (need authenticated and service_role, no anon or PUBLIC)';
  END IF;
  IF v_p.prosrc NOT LIKE '%''held_for_orders''%' OR v_p.prosrc NOT LIKE '%''held_for_orders_cents''%'
     OR v_p.prosrc NOT LIKE '%''activity''%' OR v_p.prosrc NOT LIKE '%prepay_available_cents%' OR v_p.prosrc NOT LIKE '%amount_due_cents%' THEN
    RAISE EXCEPTION 'STATEMENT_DEPOSITS_POSTFLIGHT: the held_for_orders keys (or an earlier payload key) are missing';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) || '|' || p.prosecdef::text || '|' || p.proowner::regrole::text || '|' || array_to_string(p.proconfig, ',')
        FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_ar_reminder_candidates()'))
       IS DISTINCT FROM 'a12ebca95b393a6e833f17fe5441f87b|true|postgres|search_path=public, pg_temp' THEN
    RAISE EXCEPTION 'STATEMENT_DEPOSITS_POSTFLIGHT: get_ar_reminder_candidates is not as written';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.get_ar_reminder_candidates()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_ar_reminder_candidates()', 'EXECUTE') THEN
    RAISE EXCEPTION 'STATEMENT_DEPOSITS_POSTFLIGHT: get_ar_reminder_candidates grants changed';
  END IF;
END
$postflight$;
