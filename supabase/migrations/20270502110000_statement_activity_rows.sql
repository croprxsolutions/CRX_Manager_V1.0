-- T2.1 (December close, Track 2): customer statements show, under each open invoice, the payments, prepayment,
-- credits, write-offs and returned checks that took it from its total to its balance (Chem Man style).
-- Re-emits get_detailed_statement_data from its newest definition (20270427150000_statement_amount_due_after_prepay.sql)
-- adding only: `customer_id` on each element of `shares` (the PDF tags "this account" by id; farm names are not
-- unique), whose `amount_cents` is now NULL on another payer's share (with acres it gives their private rate);
-- `job` on each transaction (a job billed as one invoice per grower, gathered across its invoice group:
--   { acres, shares: [{ customer_id, customer_name, share_pct, acres, amount_cents (this customer's own share only) }] },
--   or NULL when the invoice is not one of two or more invoices of one job); and an `activity` array on each element of `transactions`:
--   [{ kind: payment|prepay|credit|write_off|discount|returned_check, date, reference, description, amount_cents,
--      is_summary }]
--   dated rows oldest first (date, then the ledger row's created_at, then payment, prepay, credit, write-off, returned
--   check, then row id), all on or before the statement date, then the summary rows; reductions negative, a returned
--   check positive; total_amount_cents + sum(amount_cents) =
--   balance_cents on every row. Sources are the rows behind each generated-balance lever: paid_amount_cents = active
--   payment allocations (allocation_sets 'payment' + invoice_line_allocations) less returned-check cash lines;
--   prepay_applied_cents = prepay_applications less returned-check prepay lines; write_off_cents = unreversed
--   write_offs (kind write_off / early_pay_discount); credits = credit_memo_applications active at the cutoff (the
--   function's own cutoff rule). Every traced row is listed; when a lever's rows do not explain its column exactly (a
--   hand-edited or Chem Man-imported amount; a legacy payments row has no invoice), ONE undated row with is_summary
--   true carries the remainder: "Earlier payments (not itemised)", "Earlier prepayment applied", "Earlier write-offs
--   and discounts", "Earlier credits applied", or "Balance adjustment" when the remainder adds to the balance. So the
--   sum always holds and the statement never refuses because of it. Every other key, refusal, gate and figure is unchanged.
-- Owner, SECURITY DEFINER, STABLE, search_path and grants are unchanged (CREATE OR REPLACE keeps grants; the
-- REVOKE from PUBLIC and anon after it is a no-op that states the intent).
-- Read-only: nothing is posted, applied or moved. DB first: screens read `activity` only after this is applied.
-- Rollback: roll forward with a corrected function; never drop it while updated screens are live.


-- Preflight: refuse unless the function is exactly the reviewed 20270427150000 definition (body, owner, settings, grants).
DO $preflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'get_detailed_statement_data') <> 1 THEN
    RAISE EXCEPTION 'STATEMENT_ACTIVITY_PREFLIGHT: get_detailed_statement_data is missing or has more than one overload';
  END IF;
  IF to_regprocedure('public.require_billing_staff()') IS NULL THEN
    RAISE EXCEPTION 'STATEMENT_ACTIVITY_PREFLIGHT: require_billing_staff() is missing (the M8 office-role migration is not applied)';
  END IF;
  IF (SELECT md5(replace(p.prosrc, chr(13), '') || '|' || p.prosecdef::text || '|' || p.proisstrict::text || '|' || p.provolatile::text || '|' || p.proleakproof::text || '|' || p.proowner::regrole::text || '|' || COALESCE((SELECT string_agg(c, chr(31) ORDER BY c) FROM unnest(p.proconfig) AS u(c)), '<none>') || '|' || pg_get_function_arguments(p.oid) || '|' || CASE WHEN p.proacl IS NULL THEN '<default>' ELSE COALESCE((SELECT string_agg(g, chr(31) ORDER BY g) FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ':' || a.privilege_type || ':' || a.is_grantable::text || ':' || a.grantor::regrole::text AS g FROM aclexplode(p.proacl) a) x), '<empty>') END) FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_detailed_statement_data(uuid,date,text)'))
       IS DISTINCT FROM 'e9fe1f136d3344444c3f877e9251b2ec' THEN
    RAISE EXCEPTION 'STATEMENT_ACTIVITY_PREFLIGHT: get_detailed_statement_data drifted from the reviewed 20270427150000 definition (or this file is already applied)';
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
  v_finance_cents bigint;
  v_txn_list jsonb := '[]'::jsonb;
  v_days_aged integer;
  v_description text;
  v_grower_names text[];
  v_prepay bigint;
  v_activity jsonb;
  v_job jsonb;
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

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'customer_id', s.customer_id,
          'customer_name', s.customer_name,
          'split_percentage', s.split_percentage,
          'acres', s.acres,
          -- T2.1: another payer's amount is private like their price (amount / acres is their rate; rates are per
          -- customer and an older split invoice can price each grower differently).
          'amount_cents', CASE WHEN s.customer_id = p_customer_id THEN s.amount_cents END,
          'is_primary', s.is_primary,
          'price_per_acre_cents', CASE
            WHEN s.customer_id = p_customer_id THEN s.price_per_acre_cents
            ELSE NULL
          END,
          'pricing_note', CASE
            WHEN s.customer_id = p_customer_id THEN s.pricing_note
            ELSE NULL
          END
        ) ORDER BY s.sort_order
      ),
      '[]'::jsonb
    )
    INTO v_shares
    FROM invoice_shares s
    WHERE s.invoice_id = v_inv.id;

    SELECT array_agg(s.customer_name ORDER BY s.sort_order)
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

    SELECT COALESCE(sum(fc.amount_cents), 0)
    INTO v_finance_cents
    FROM finance_charges fc
    WHERE fc.invoice_id = v_inv.id;

    -- T2.1: the rows that took this invoice from its total to its statement balance, one lever at a time (cash paid,
    -- prepay applied, write-offs, credits active at the cutoff). Each traced row is listed; whatever a lever's rows do
    -- not explain (a hand-edited or Chem Man-imported amount; a legacy payments row has no invoice) is ONE undated
    -- summary row, so total_amount_cents + sum(activity) = balance_cents always holds.
    WITH raw AS (
      -- Dated like the running statement: the payment date, else the Chicago day the payment was recorded.
      SELECT 'paid' AS lever, 'payment' AS kind,
        COALESCE(a.payment_date, (a.created_at AT TIME ZONE 'America/Chicago')::date) AS d,
        COALESCE(n.cn, n.rn) AS ref,
        -- One "#" whichever screen saved the check: Record Payment fills check_number, Invoice Detail only the reference.
        'Payment received: ' || CASE
          WHEN n.cn IS NOT NULL THEN 'Check #' || n.cn
          WHEN a.payment_method = 'check' AND n.rn IS NOT NULL THEN 'Check #' || n.rn
          WHEN a.payment_method = 'ach' THEN 'ACH'
          ELSE initcap(replace(COALESCE(a.payment_method, 'other'), '_', ' ')) END AS descr,
        -sum(l.amount_cents)::bigint AS cents, 1 AS rnk, a.created_at AS ca, a.id AS sort_id
      FROM invoice_line_allocations l
      JOIN allocation_sets a ON a.id = l.allocation_set_id
      -- Check number and reference as printed: trimmed, one leading "#" dropped ("# 7788" -> "7788"), blank -> NULL.
      CROSS JOIN LATERAL (SELECT
        NULLIF(btrim(regexp_replace(btrim(a.check_number), '^#', '')), '') AS cn,
        NULLIF(btrim(regexp_replace(btrim(a.reference_number), '^#', '')), '') AS rn) n
      WHERE l.invoice_id = v_inv.id AND a.is_active AND a.entity_type = 'payment'
      GROUP BY a.id, n.cn, n.rn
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
      -- Its reference is normalised like a payment's (the return keeps the check's "#7788" as typed).
      SELECT CASE WHEN r.line_kind = 'invoice_payment' THEN 'paid' ELSE 'prepay' END, 'returned_check', mr.entry_date,
        n.rn, 'Returned check' || COALESCE(' #' || n.rn, ''),
        sum(r.amount_cents)::bigint, 5, mr.created_at, mr.id
      FROM money_reversal_lines r
      JOIN money_reversals mr ON mr.id = r.reversal_id
      CROSS JOIN LATERAL (SELECT NULLIF(btrim(regexp_replace(btrim(mr.reference), '^#', '')), '') AS rn) n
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

    -- T2.1: a job billed to several growers is one invoice per grower, linked by invoice_group_id, each with one 100%
    -- share. `job` gathers the whole job across those invoices, each counted only when it is on a statement of this
    -- cutoff (posted and dated by it, not voided or deleted by it): the job's acres and every grower's name, acres and
    -- acre share. Only this customer's own share carries an amount, and there is no job total: another grower's
    -- amount over their acres is their negotiated rate, which stays private (as price_per_acre does on `shares`).
    -- Job acres come from the job's saved fields (field_app_locations of the group, the figure each grower's rounded
    -- acres were taken from); a group with none (a job-page bill) sums its growers' acres. NULL unless two or more
    -- invoices of the group count.
    v_job := NULL;
    IF v_inv.invoice_group_id IS NOT NULL THEN
      WITH js AS (
        SELECT g.id AS inv_id, s.customer_id, s.customer_name, s.acres, s.amount_cents, s.is_primary
        FROM invoices g
        JOIN invoice_shares s ON s.invoice_id = g.id
        WHERE g.invoice_group_id = v_inv.invoice_group_id
          AND g.invoice_type <> 'credit_memo'
          AND public.statement_invoice_was_posted_as_of(g.id, g.posted_at, p_as_of_date)
          AND g.invoice_date <= p_as_of_date
          AND (g.voided_at IS NULL OR (g.voided_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
          AND (g.deleted_at IS NULL OR (g.deleted_at AT TIME ZONE 'America/Chicago')::date > p_as_of_date)
      ), tot AS (
        SELECT count(DISTINCT js.inv_id) AS n,
          COALESCE(
            (SELECT sum(fl.applied_acres) FROM field_app_locations fl WHERE fl.invoice_group_id = v_inv.invoice_group_id),
            sum(js.acres)) AS acres
        FROM js
      )
      SELECT CASE WHEN tot.n >= 2 THEN jsonb_build_object(
          'acres', tot.acres,
          'shares', (SELECT jsonb_agg(jsonb_build_object(
              'customer_id', js.customer_id,
              'customer_name', js.customer_name,
              'share_pct', CASE WHEN tot.acres > 0 THEN round(js.acres / tot.acres * 100, 2) END,
              'acres', js.acres,
              'amount_cents', CASE WHEN js.customer_id = p_customer_id THEN js.amount_cents END
            ) ORDER BY js.is_primary DESC, js.customer_name, js.customer_id, js.inv_id) FROM js)
        ) END
      INTO v_job
      FROM tot;
    END IF;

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
      'finance_charge_cents', v_finance_cents,
      'net_due_cents', v_inv.statement_balance_cents,
      'activity', v_activity,
      'job', v_job,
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
    'prepay_available_cents', v_prepay,
    'amount_due_cents', v_balance - v_open_credit_cents - v_prepay,
    'as_of_date', p_as_of_date,
    'mode', p_mode
  );
END;
$function$;

-- A no-op today (neither PUBLIC nor anon holds EXECUTE), stated so a re-emitted SECURITY DEFINER function always says so.
REVOKE ALL ON FUNCTION public.get_detailed_statement_data(uuid, date, text) FROM PUBLIC, anon;

-- Postflight: the re-emit kept owner, SECURITY DEFINER, STABLE, search_path and grants; the activity key is present.
DO $postflight$
DECLARE
  v_p pg_proc%ROWTYPE;
  v_oid oid := to_regprocedure('public.get_detailed_statement_data(uuid,date,text)');
BEGIN
  SELECT * INTO v_p FROM pg_proc WHERE oid = v_oid;
  IF v_p.proowner::regrole::text <> 'postgres' OR NOT v_p.prosecdef OR v_p.provolatile <> 's'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'] THEN
    RAISE EXCEPTION 'STATEMENT_ACTIVITY_POSTFLIGHT: owner, SECURITY DEFINER, STABLE or search_path changed';
  END IF;
  IF NOT has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_oid, 'EXECUTE')
     OR has_function_privilege('anon', v_oid, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM aclexplode(v_p.proacl) a WHERE a.grantee = 0) THEN
    RAISE EXCEPTION 'STATEMENT_ACTIVITY_POSTFLIGHT: grants changed (need authenticated and service_role, no anon or PUBLIC)';
  END IF;
  IF v_p.prosrc NOT LIKE '%''activity''%' OR v_p.prosrc NOT LIKE '%''job'', v_job%' OR v_p.prosrc NOT LIKE '%''customer_id'', s.customer_id%' OR v_p.prosrc NOT LIKE '%prepay_available_cents%' OR v_p.prosrc NOT LIKE '%amount_due_cents%' THEN
    RAISE EXCEPTION 'STATEMENT_ACTIVITY_POSTFLIGHT: the activity or share customer_id key (or an earlier payload key) is missing';
  END IF;
END
$postflight$;
