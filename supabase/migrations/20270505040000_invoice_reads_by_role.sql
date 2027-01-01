-- Migration: invoice reads by role
-- STATUS: NOT APPLIED
-- Record: docs/reference/migrations.d/20270505040000_invoice_reads_by_role.md
-- Contract: docs/plans/2026-12-31-invoice-reads-recipe-saves-by-role-CONTRACT.md
--
-- WHAT: 1. invoices_select: admin and Office read every invoice; a sales rep reads the ones they created or are the
--          salesperson on. The invoice line, share, tax and billing-set rules look the invoice up, so they follow it.
--       2. get_invoice_early_pay repeats that rule, so it gets the same test.
--       3. The delivery completion reply names the draft invoices without their amounts, which no screen reads. Replies
--          already saved for a retry lose the same two amounts, so a retry reads like a new reply.
-- NOT CHANGED: every other line of both functions, their owner, grants, signatures and search_path; invoice, stock and
--   order rows; write rules. is_admin, is_office and is_sales_rep each require an active profile.
-- ORDER: works with the app already deployed; no screen depends on it.
-- RECOVERY: a reviewed forward migration that keeps the role test. scripts/smoke/invoice-reads-by-role-reverse.sql is for the
--   proof's throwaway database.
-- caller-analysis: _complete_delivery_body_impl_20270307 :: same name and signature; its only caller,
--   _complete_delivery_authorized_impl_20270122, passes the reply through. EXECUTE stays revoked from every client role.
-- caller-analysis: get_invoice_early_pay :: same name, signature and grants; called by the Invoice, Payments and Prepay
--   screens (admin, Office, sales reps) and the invoice PDF email (service role).
-- actor-binding-check: exempt -- the completion body is internal and keeps its own p_performed_by = auth.uid() check.
-- idempotency-body-check: exempt -- no new mutating entry point; the completion body keeps its key handling unchanged.

SET LOCAL lock_timeout = '1s';
-- The checks compare rule text, which names functions as this path sees them.
SET LOCAL search_path = public, pg_temp;

CREATE TEMP TABLE invoice_reads_by_role_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
DECLARE
  v record;
  v_locked boolean := false;
BEGIN
  IF to_regclass('pg_temp.invoice_reads_by_role_tx') IS NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.invoice_reads_by_role_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file as one transaction (psql -1 or the apply script)';
  END IF;
  -- Each statement below must see what a completion saved while this file waited for its locks.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: run this file at the read committed isolation level';
  END IF;
  -- First, so the rule cannot change after the checks below. Deliveries too: a completion reads its delivery before it
  -- reaches the body replaced here, so a running one finishes before this file starts, and a new one waits and then runs the
  -- new body. No older reply can be saved after the clearing below. Both locks are taken at once or not at all: a try that
  -- finds either table in use lets go of both, so this file never waits while holding one and nobody's save can deadlock on it.
  FOR i IN 1..20 LOOP
    BEGIN
      LOCK TABLE public.deliveries, public.invoices IN ACCESS EXCLUSIVE MODE NOWAIT;
      v_locked := true;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      PERFORM pg_sleep(0.1);
    END;
  END LOOP;
  IF NOT v_locked THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: deliveries or invoices stayed in use for 2 seconds; nothing changed, run this file again';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = 'invoices' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR (SELECT regexp_replace(qual, '\s+', ' ', 'g') FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'invoices' AND policyname = 'invoices_select' AND cmd = 'SELECT'
            AND permissive = 'PERMISSIVE' AND roles = ARRAY['public']::name[])
        IS DISTINCT FROM '(is_admin() OR is_office() OR (created_by = ( SELECT auth.uid() AS uid)) OR (salesman_id = ( SELECT auth.uid() AS uid)))' THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: invoices_select is not the rule this file was written against (already applied?)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid = 'public.invoices'::regclass AND relrowsecurity AND NOT relforcerowsecurity) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: invoices must have row level security on and not forced';
  END IF;
  FOR v IN SELECT * FROM (VALUES
      ('public.get_invoice_early_pay(uuid[])', 'd94690a2ed0cac0361de497e58da5353', 's'::"char", 'p_invoice_ids uuid[]'),
      ('public._complete_delivery_body_impl_20270307(uuid,text,uuid,jsonb,text,text,text,timestamp with time zone)', 'bbe9c44f7ade7d12f86bfe1c039d16ac', 'v'::"char",
       'p_delivery_id uuid, p_signed_by text, p_performed_by uuid DEFAULT NULL::uuid, p_quantities jsonb DEFAULT NULL::jsonb, p_issue_type text DEFAULT NULL::text, p_issue_notes text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text, p_completed_at timestamp with time zone DEFAULT NULL::timestamp with time zone')
    ) x(sig, body, volatility, arguments) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure(v.sig) AND md5(replace(p.prosrc, chr(13), '')) = v.body
                      AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp']
                      AND p.provolatile = v.volatility AND pg_get_function_arguments(p.oid) = v.arguments AND NOT p.proisstrict AND p.proparallel = 'u') THEN
      RAISE EXCEPTION 'PREFLIGHT_FAIL: % is not the reviewed function', v.sig;
    END IF;
  END LOOP;
  -- The table's own check would refuse such a complete_delivery row only at commit; stop here instead, for both operations.
  IF EXISTS (SELECT 1 FROM public.idempotency_keys WHERE operation IN ('complete_delivery', 'start_and_complete_delivery')
               AND (request_actor_id IS NULL OR request_fingerprint IS NULL)
               AND (result #> '{auto_invoice,total_cents}' IS NOT NULL OR jsonb_path_exists(result, 'strict $.bill_split_invoices[*] ? (@.type() == "object" && exists(@.total_cents))', '{}', true))) THEN
    RAISE EXCEPTION 'PREFLIGHT_FAIL: a saved completion reply has no recorded caller, so it cannot be updated; settle it first';
  END IF;
END
$preflight$;

-- 1. The rule. (SELECT ...) runs each check once per statement.
ALTER POLICY invoices_select ON public.invoices
  USING ((SELECT public.is_admin()) OR (SELECT public.is_office())
         OR ((SELECT public.is_sales_rep()) AND (created_by = (SELECT auth.uid()) OR salesman_id = (SELECT auth.uid()))));

-- 2. The early-pay reader: 20270420190000's text with the same test in its last condition.
CREATE OR REPLACE FUNCTION public.get_invoice_early_pay(p_invoice_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_service boolean := COALESCE(auth.role(), '') = 'service_role';
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_today_closed boolean;
BEGIN
  IF v_actor IS NULL AND NOT v_service THEN
    RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(cardinality(p_invoice_ids), 0) > 500 THEN
    RAISE EXCEPTION 'EARLY_PAY_READ_TOO_MANY: at most 500 invoices per read' USING ERRCODE = '22023';
  END IF;
  -- No month lock in a read: a close racing this read only changes the words, never money.
  v_today_closed := EXISTS (SELECT 1 FROM public.accounting_periods WHERE status = 'closed' AND v_today BETWEEN period_start AND period_end);
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'invoice_id', i.id,
             'offer_cents', COALESCE(i.discount_earned_cents, 0),
             'discount_date', i.discount_date,
             'base_cents', public._early_pay_discount_base_cents_20270410(i.id),
             'rate_pct', (SELECT (f.new_values ->> 'rate_pct')::numeric FROM public.financial_audit_log f
                           WHERE f.entity_type = 'invoice' AND f.entity_id = i.id AND f.operation_type = 'invoice_updated'
                             AND f.new_values ->> 'kind' = 'early_pay_offer'
                           ORDER BY f.created_at DESC, f.id DESC LIMIT 1),
             'taken_cents', COALESCE(w.amount_cents, 0),
             'taken_on', (w.created_at AT TIME ZONE 'America/Chicago')::date,
             -- the latest payment date counted, and why an open offer can no longer be earned (NULL = it still can)
             'paid_on', e.paid_on,
             'blocked', CASE WHEN w.id IS NOT NULL THEN NULL
                             WHEN e.reason IN ('offer_unapproved', 'write_off', 'unmatched_money', 'prepay', 'late', 'late_credit') THEN e.reason
                             WHEN v_today_closed AND COALESCE(i.discount_earned_cents, 0) > 0 THEN 'month_closed' END)
             ORDER BY i.id)
      FROM public.invoices i
      LEFT JOIN public.write_offs w ON w.invoice_id = i.id AND w.kind = 'early_pay_discount' AND w.reversed_at IS NULL
      CROSS JOIN LATERAL public._early_pay_eligibility_20270410(i.id) e
     WHERE i.id = ANY (p_invoice_ids)
       AND i.invoice_type = 'chemical_sale'
       -- invoices_select, the same test; the service role reads for the emailed PDF.
       AND (v_service OR public.is_admin() OR public.is_office()
            OR (public.is_sales_rep() AND (i.created_by = v_actor OR i.salesman_id = v_actor)))
  ), '[]'::jsonb);
END;
$function$;

-- 3. The completion body: 20270227110000's text; only the two amounts in the reply go.
CREATE OR REPLACE FUNCTION public._complete_delivery_body_impl_20270307(p_delivery_id uuid, p_signed_by text, p_performed_by uuid DEFAULT NULL::uuid, p_quantities jsonb DEFAULT NULL::jsonb, p_issue_type text DEFAULT NULL::text, p_issue_notes text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text, p_completed_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_delivery record;
  v_item record;
  v_inv record;
  v_qty_to_deliver numeric;
  v_deduct_from_prebooked numeric;
  v_any_partial boolean := false;
  v_all_delivered boolean;
  v_linked_invoice record;
  v_result jsonb;
  v_existing jsonb;
  v_actor uuid;
  v_actor_role text;
  v_auto_invoice_id uuid;
  v_auto_invoice_number text;
  v_bill_split_ids uuid[];
  v_bill_split_failed boolean := false;
  v_auto_total_cents bigint := 0;
  v_auto_cost_cents bigint := 0;
  -- CRX-MONEY-LIFECYCLE-001: cents allocated to THIS delivery from the order
  -- line's stored total, rather than re-extended from price x quantity.
  v_line_alloc_cents bigint := 0;
  v_existing_active_invoice_count int;
  v_closed_period record;
  v_admin record;
  -- U9 stock-policy WARN-NOT-BLOCK
  v_short_count int := 0;
  v_stock_warnings text[] := '{}';
  v_short_product_ids uuid[] := '{}';
  v_effective_completion_date date;
  -- #1942 (Astra 36): what this delivery takes of each product across all its lines (lines can share one stock row).
  v_need jsonb;
  v_need_total numeric;
  v_inv_found boolean;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'p_performed_by does not match authenticated user';
  END IF;

  -- U15: optional backdate. Reject future timestamps (small clock-skew allowance);
  -- NULL = legacy behavior (now()/CURRENT_DATE).
  IF p_completed_at IS NOT NULL AND p_completed_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'COMPLETED_AT_IN_FUTURE: completion time cannot be in the future';
  END IF;

  v_effective_completion_date := COALESCE(
    (p_completed_at AT TIME ZONE 'America/Chicago')::date,
    (now() AT TIME ZONE 'America/Chicago')::date
  );

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'complete_delivery');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_delivery FROM deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Delivery not found: %', p_delivery_id; END IF;

  SELECT role INTO v_actor_role FROM profiles WHERE id = v_actor AND is_active = true;
  IF v_actor_role IS NULL OR NOT (
    v_actor_role IN ('admin', 'sales_rep')
    OR (v_actor_role = 'driver' AND v_delivery.assigned_driver IS NOT NULL AND v_actor = v_delivery.assigned_driver)
  ) THEN
    RAISE EXCEPTION 'Not authorized to complete this delivery';
  END IF;

  IF v_delivery.status != 'in_progress' THEN
    RAISE EXCEPTION 'Delivery must be in_progress to complete (current status: %). Call confirm_delivery() first.', v_delivery.status;
  END IF;

  -- PR-01 fix: column is `scheduled_date`, not `delivery_date`.
  SELECT id, period_start, period_end
    INTO v_closed_period
    FROM accounting_periods
   WHERE status = 'closed'
     AND v_effective_completion_date BETWEEN period_start AND period_end
   LIMIT 1;

  IF FOUND THEN
    INSERT INTO activity_feed (
      event_type, description, performed_by,
      related_entity_type, related_entity_id, customer_id
    ) VALUES (
      'backdated_delivery_in_closed_period',
      'WARNING: Delivery ' || v_delivery.delivery_number ||
        ' completed for ' || v_effective_completion_date::text ||
        ' which falls in CLOSED accounting period ' ||
        v_closed_period.period_start::text || ' to ' ||
        v_closed_period.period_end::text || '. Operation proceeded; verify with finance.',
      v_actor, 'delivery', p_delivery_id, v_delivery.customer_id
    );

    FOR v_admin IN SELECT id FROM profiles WHERE role = 'admin' AND is_active = true
    LOOP
      INSERT INTO notifications (
        user_id, title, message, notification_type,
        related_entity_type, related_entity_id
      ) VALUES (
        v_admin.id,
        'Backdated Delivery Completion',
        'Delivery ' || v_delivery.delivery_number ||
          ' was completed for ' || v_effective_completion_date::text ||
          ' — that date is inside a CLOSED accounting period (' ||
          v_closed_period.period_start::text || ' to ' ||
          v_closed_period.period_end::text || '). Inventory and lifecycle ' ||
          'changes proceeded. Verify the financial impact.',
        'period_warning', 'delivery', p_delivery_id
      );
    END LOOP;
  END IF;

  SELECT COALESCE(jsonb_object_agg(s.product_id::text, s.total), '{}'::jsonb) INTO v_need
    FROM (SELECT di.product_id, sum(CASE WHEN p_quantities IS NOT NULL AND p_quantities ? di.id::text
                   THEN GREATEST(0, LEAST((p_quantities ->> di.id::text)::numeric, di.quantity))
                   ELSE di.quantity END) AS total
            FROM delivery_items di
           WHERE di.delivery_id = p_delivery_id
           GROUP BY di.product_id) s;

  FOR v_item IN
    SELECT di.*, p.product_name FROM delivery_items di JOIN products p ON p.id = di.product_id
    WHERE di.delivery_id = p_delivery_id
  LOOP
    IF p_quantities IS NOT NULL AND p_quantities ? v_item.id::text THEN
      v_qty_to_deliver := GREATEST(0, LEAST((p_quantities->>v_item.id::text)::numeric, v_item.quantity));
    ELSE
      v_qty_to_deliver := v_item.quantity;
    END IF;
    IF v_qty_to_deliver < v_item.quantity THEN v_any_partial := true; END IF;
    IF v_qty_to_deliver = 0 THEN CONTINUE; END IF;
    SELECT * INTO v_inv FROM inventory WHERE product_id = v_item.product_id AND location = 'Main Warehouse' FOR UPDATE;
    v_inv_found := FOUND;
    v_need_total := (v_need ->> v_item.product_id::text)::numeric;
    -- U9: WARN-NOT-BLOCK (was: RAISE EXCEPTION 'Insufficient inventory ...').
    -- Same on-hand math; completion proceeds and stock is allowed to go negative.
    -- #1942: against the delivery's total for the product, once per product (its other lines are flagged below too).
    IF (NOT v_inv_found OR COALESCE(v_inv.quantity_available, 0) < v_need_total)
       AND NOT (v_item.product_id = ANY(v_short_product_ids)) THEN
      v_short_count := v_short_count + 1;
      v_short_product_ids := array_append(v_short_product_ids, v_item.product_id);
      v_stock_warnings := array_append(v_stock_warnings,
        v_item.product_name || ': need ' || v_need_total || ', only ' ||
        COALESCE(v_inv.quantity_available, 0) || ' on-hand');
      -- U9 (Codex R2 P2): seed a zero row when missing so the deduction UPDATE
      -- below lands and the on-hand aggregate goes visibly negative.
      IF NOT v_inv_found THEN
        INSERT INTO inventory (product_id, location, quantity_available, quantity_prebooked, manufactured_at_delivery)
        VALUES (v_item.product_id, 'Main Warehouse', 0, 0, true)  -- surfaces on /integrity-cleanup (P4-7 phantom-row flag)
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END LOOP;

  -- P2-D: authorize the post-completion delivery_items + lifecycle writes below.
  -- The enforce_delivery_items_parent_lock trigger blocks writes to a
  -- non-scheduled delivery's items; complete_delivery legitimately records
  -- quantity_delivered after flipping status to 'completed', so it sets the
  -- canonical admin_override escape hatch (transaction-local).
  SET LOCAL app.admin_override = 'true';

  UPDATE deliveries SET
    status = 'completed', completed_at = COALESCE(p_completed_at, now()), signed_by = p_signed_by,
    issue_type = COALESCE(p_issue_type, issue_type),
    issue_notes = CASE WHEN p_issue_notes IS NOT NULL THEN p_issue_notes ELSE issue_notes END
  WHERE id = p_delivery_id;

  FOR v_item IN
    SELECT di.*, p.product_name FROM delivery_items di JOIN products p ON p.id = di.product_id
    WHERE di.delivery_id = p_delivery_id
  LOOP
    IF p_quantities IS NOT NULL AND p_quantities ? v_item.id::text THEN
      v_qty_to_deliver := GREATEST(0, LEAST((p_quantities->>v_item.id::text)::numeric, v_item.quantity));
    ELSE
      v_qty_to_deliver := v_item.quantity;
    END IF;
    UPDATE delivery_items SET quantity_delivered = v_qty_to_deliver, quantity_prebooked_released = 0 WHERE id = v_item.id;
    IF v_qty_to_deliver = 0 THEN CONTINUE; END IF;

    UPDATE order_items SET
      quantity_delivered = quantity_delivered + v_qty_to_deliver,
      quantity_remaining = GREATEST(quantity_remaining - v_qty_to_deliver, 0)
    WHERE id = v_item.order_item_id;

    -- U9: flag the delivered ledger row for review when the product was short.
    INSERT INTO inventory_transactions (
      product_id, transaction_type, quantity, from_location,
      order_id, delivery_id, performed_by, notes, requires_review
    ) VALUES (
      v_item.product_id, 'delivered', v_qty_to_deliver, 'Main Warehouse',
      v_delivery.order_id, p_delivery_id, v_actor,
      'Delivery ' || v_delivery.delivery_number ||
        CASE WHEN v_qty_to_deliver < v_item.quantity
          THEN ' (partial: ' || v_qty_to_deliver || '/' || v_item.quantity || ')'
          ELSE '' END ||
        CASE WHEN v_item.product_id = ANY(v_short_product_ids)
          THEN ' [SHORT STOCK — review required]' ELSE '' END ||
        '. Signed by: ' || p_signed_by,
      v_item.product_id = ANY(v_short_product_ids)
    );

    SELECT * INTO v_inv FROM inventory WHERE product_id = v_item.product_id AND location = 'Main Warehouse';
    v_deduct_from_prebooked := LEAST(v_qty_to_deliver, COALESCE(v_inv.quantity_prebooked, 0));
    -- KI-94 (20261106230000): record what this line takes from the reservation; void_delivery puts back exactly this.
    UPDATE delivery_items SET quantity_prebooked_released = v_deduct_from_prebooked WHERE id = v_item.id;

    UPDATE inventory SET
      quantity_available = quantity_available - v_qty_to_deliver,
      quantity_prebooked = quantity_prebooked - v_deduct_from_prebooked,
      updated_at = now()
    WHERE product_id = v_item.product_id AND location = 'Main Warehouse';
  END LOOP;

  -- U2 (Codex P2): with per-delivery invoices now possible on one order, the
  -- tote copy must NOT stamp a SIBLING delivery's invoice — scope it to this
  -- delivery's own invoice or an order-level one (delivery_id IS NULL), the
  -- same shape as the auto-invoice guard below. Return-credit lines are
  -- immutable accounting provenance, not delivery-sale lines to relabel.
  UPDATE invoice_items ii
  SET tote_number = di.tote_number
  FROM delivery_items di
  JOIN invoices inv ON inv.order_id = v_delivery.order_id AND inv.deleted_at IS NULL
    AND inv.invoice_type <> 'credit_memo'
    AND (inv.delivery_id = p_delivery_id OR inv.delivery_id IS NULL)
  WHERE di.delivery_id = p_delivery_id
    AND ii.invoice_id = inv.id
    AND di.order_item_id = ii.order_item_id
    AND di.tote_number IS NOT NULL;

  IF v_any_partial THEN
    FOR v_item IN
      SELECT di.*, p.product_name FROM delivery_items di JOIN products p ON p.id = di.product_id
      WHERE di.delivery_id = p_delivery_id AND di.quantity_delivered < di.quantity
    LOOP
      INSERT INTO delivery_remainders (
        original_delivery_id, order_id, order_item_id,
        customer_id, product_id, quantity_remaining, unit_size
      ) VALUES (
        p_delivery_id, v_delivery.order_id, v_item.order_item_id,
        v_delivery.customer_id, v_item.product_id,
        v_item.quantity - v_item.quantity_delivered, v_item.unit_size
      );
    END LOOP;
  END IF;

  -- U2 #39: close out the remainder rows THIS follow-up delivery was created to satisfy.
  -- create_followup_delivery flips the parent's remainders 'pending'->'scheduled' and stamps
  -- followup_delivery_id = this delivery. Now that this delivery has completed, mark them
  -- 'fulfilled'. Any lines this follow-up ITSELF shorted are already captured as fresh
  -- 'pending' remainder rows by the v_any_partial INSERT above (original_delivery_id = this
  -- delivery), so this flip never loses outstanding quantity — it prevents the same shortfall
  -- being double-counted as both a stale 'scheduled' row and a new 'pending' row. Idempotent
  -- (guarded by status = 'scheduled'); targets rows disjoint from the ones just inserted.
  UPDATE delivery_remainders
     SET status = 'fulfilled', updated_at = now()
   WHERE followup_delivery_id = p_delivery_id
     AND status = 'scheduled';

  -- P2 fix (Codex 2026-07-10): serialize concurrent same-day FINAL deliveries on the SAME
  -- order. Two deliveries completing at once each read v_all_delivered under READ COMMITTED
  -- without seeing the other's uncommitted order_items decrement, so both could compute
  -- false and skip the Feature A auto-split (order falls back to manual split-billing — safe,
  -- but the auto-split silently doesn't fire). Take the orders row lock BEFORE the read: the
  -- second completion blocks here until the first commits, then sees the committed decrement.
  -- Lock ORDER is unchanged (deliveries -> inventory -> orders): the UPDATE orders just below
  -- already acquired this same row lock — this only moves the acquisition ahead of the read,
  -- adding no new lock pair (no new deadlock surface).
  IF v_delivery.order_id IS NOT NULL THEN
    PERFORM 1 FROM orders WHERE id = v_delivery.order_id FOR UPDATE;
  END IF;

  SELECT NOT EXISTS (
    SELECT 1 FROM order_items WHERE order_id = v_delivery.order_id AND quantity_remaining > 0
  ) INTO v_all_delivered;

  UPDATE orders SET
    status = CASE WHEN v_all_delivered THEN 'fulfilled' ELSE 'partially_fulfilled' END,
    updated_at = now()
  WHERE id = v_delivery.order_id;

  IF v_any_partial AND v_delivery.order_id IS NOT NULL THEN
    FOR v_linked_invoice IN
      SELECT * FROM invoices
      WHERE order_id = v_delivery.order_id AND status = 'draft' AND delivery_id = p_delivery_id
    LOOP
      UPDATE invoice_items ii SET
        quantity = di.quantity_delivered,
        extended_cents = public._allocated_delivery_cents(
                           ii.order_item_id, di.quantity_delivered, ii.invoice_id)
      FROM delivery_items di
      WHERE di.delivery_id = p_delivery_id AND ii.invoice_id = v_linked_invoice.id AND ii.order_item_id = di.order_item_id;
      -- Overnight bug-hunt LOW (20260620): also recompute the stored header cost so
      -- a partial completion doesn't leave total_cost_cents sized to the full qty.
      -- cost_cents is PER-UNIT cents; line cost = cost_cents * quantity (no *100).
      UPDATE invoices SET
        total_amount_cents = (SELECT COALESCE(SUM(extended_cents), 0) FROM invoice_items WHERE invoice_id = v_linked_invoice.id),
        total_cost_cents = (SELECT COALESCE(SUM(cost_cents * quantity), 0) FROM invoice_items WHERE invoice_id = v_linked_invoice.id),
        updated_at = now()
      WHERE id = v_linked_invoice.id;
    END LOOP;
  END IF;

  IF v_delivery.order_id IS NOT NULL THEN
    -- U2 #34: per-DELIVERY-aware guard (was per-ORDER). Block only if THIS delivery already
    -- has an active invoice, or an ORDER-LEVEL invoice (delivery_id IS NULL) already covers
    -- the whole order. An active invoice tied to a DIFFERENT delivery must NOT block this
    -- delivery — otherwise a follow-up delivery of shorted product is never billed.
    SELECT COUNT(*) INTO v_existing_active_invoice_count
    FROM invoices
    WHERE order_id = v_delivery.order_id
      AND status NOT IN ('voided', 'cancelled')
      AND invoice_type <> 'credit_memo'
      AND deleted_at IS NULL
      AND (delivery_id = p_delivery_id OR delivery_id IS NULL);

    IF v_existing_active_invoice_count = 0 THEN
      -- U7 SAFE-SCOPE (#43): a field/acre-allocated order must NOT be mono-billed
      -- 100% to the primary customer (that dead-ends the landlord's payment). Skip the
      -- auto-draft, flag the order for a manual per-owner split-billing pass, and notify
      -- the office. Non-allocated orders keep the EXACT auto-draft in the ELSE below.
      IF EXISTS (
        SELECT 1 FROM order_item_field_allocations oifa
        JOIN order_items oi ON oi.id = oifa.order_item_id
        WHERE oi.order_id = v_delivery.order_id
      ) THEN
        -- Codex pre-ship HIGH fix: only auto-split when the delivery's EFFECTIVE date is TODAY.
        -- create_split_invoices_from_order stamps invoice_date = CURRENT_DATE and takes no date arg, so
        -- auto-splitting a BACKDATED completion (p_completed_at in a prior/closed period) would silently
        -- date the drafts today and shift AR aging/terms — while the mono-bill path (below) respects the
        -- backdate. A backdated allocated order falls through to flag+notify (the office creates the split
        -- manually, exactly as before Feature A); same-day completions (the common case) auto-split.
        IF v_all_delivered
           AND v_effective_completion_date = (now() AT TIME ZONE 'America/Chicago')::date THEN
          -- the whole order is now delivered TODAY -> auto-create the per-owner split DRAFTS via the proven engine.
          BEGIN
            -- Marks this automatic split so the split wrapper keeps the order's salesperson for a
            -- rep who completes another rep's delivery (20261014210000). Transaction-local; a failed
            -- split rolls it back with this block, and it is cleared right after a successful one.
            PERFORM set_config('crx.order_invoice_autosplit', v_delivery.order_id::text, true);
            PERFORM create_split_invoices_from_order(
              v_delivery.order_id, NULL, 'chemical_sale',
              COALESCE(p_idempotency_key, p_delivery_id::text) || ':autosplit'
            );
            PERFORM set_config('crx.order_invoice_autosplit', '', true);
            -- create_split_invoices_from_order creates draft invoices per owner, clears
            -- needs_split_billing, and writes its own activity_feed + financial_audit_log rows.
            -- Add ONE activity_feed row noting the auto-creation on this delivery completion.
            INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
            VALUES (
              'split_invoices_auto_created',
              'Delivery ' || v_delivery.delivery_number || ' completed the order — per-owner split DRAFT invoices were auto-created (review + post them).',
              v_actor, 'order', v_delivery.order_id, v_delivery.customer_id
            );
          EXCEPTION WHEN OTHERS THEN
            -- Any reason the split cannot run yet (order not priced -> PRICING_INCOMPLETE, an
            -- edge race, a still-open sibling delivery, etc.): fall back to today's flag+notify.
            -- The subtransaction rolls back any partial split work; the delivery completion is UNAFFECTED.
        UPDATE orders SET needs_split_billing = true, updated_at = now()
          WHERE id = v_delivery.order_id;
        INSERT INTO activity_feed (
          event_type, description, performed_by,
          related_entity_type, related_entity_id, customer_id
        ) VALUES (
          'order_needs_split_billing',
          'Delivery ' || v_delivery.delivery_number || ' completed on a multi-owner (field/acre) order — auto-invoice skipped; create split invoices from the order to bill each owner.',
          v_actor, 'order', v_delivery.order_id, v_delivery.customer_id
        );
        FOR v_admin IN SELECT id FROM profiles WHERE role = 'admin' AND is_active = true
        LOOP
          INSERT INTO notifications (
            user_id, title, message, notification_type,
            related_entity_type, related_entity_id
          ) VALUES (
            v_admin.id,
            'Order needs split billing',
            'Delivery ' || v_delivery.delivery_number || ' completed on a field/acre-allocated order. The mono-bill auto-invoice was skipped — open the order and use "Create Split Invoices" to bill each owner their own payable invoice.',
            'split_billing', 'order', v_delivery.order_id
          );
        END LOOP;
        END;
      ELSE
        -- Partial delivery of an allocated order (product still remains): keep today's
        -- skip-and-queue exactly. (Per-delivery split billing for partial orders is a separate redesign.)
        UPDATE orders SET needs_split_billing = true, updated_at = now()
          WHERE id = v_delivery.order_id;
        INSERT INTO activity_feed (
          event_type, description, performed_by,
          related_entity_type, related_entity_id, customer_id
        ) VALUES (
          'order_needs_split_billing',
          'Delivery ' || v_delivery.delivery_number || ' completed on a multi-owner (field/acre) order — auto-invoice skipped; create split invoices from the order to bill each owner.',
          v_actor, 'order', v_delivery.order_id, v_delivery.customer_id
        );
        FOR v_admin IN SELECT id FROM profiles WHERE role = 'admin' AND is_active = true
        LOOP
          INSERT INTO notifications (
            user_id, title, message, notification_type,
            related_entity_type, related_entity_id
          ) VALUES (
            v_admin.id,
            'Order needs split billing',
            'Delivery ' || v_delivery.delivery_number || ' completed on a field/acre-allocated order. The mono-bill auto-invoice was skipped — open the order and use "Create Split Invoices" to bill each owner their own payable invoice.',
            'split_billing', 'order', v_delivery.order_id
          );
        END LOOP;
      END IF;
      ELSIF public._order_has_bill_split(v_delivery.order_id) THEN
        -- Billing plan M2: a Bill Split sale drafts one invoice per payer for this delivery. A failure here
        -- must not stop the driver completing the delivery: it rolls back only this block, and the office
        -- is told; Create Invoice on the delivery runs the same split again.
        BEGIN
          v_bill_split_ids := public._create_bill_split_delivery_invoices(p_delivery_id, v_effective_completion_date, v_actor);
          -- As Create Invoice does: the flag stays while another completed delivery is still unbilled.
          UPDATE orders SET needs_split_billing = false, updated_at = now()
           WHERE id = v_delivery.order_id AND needs_split_billing
             AND NOT EXISTS (
               SELECT 1 FROM deliveries d
                WHERE d.order_id = v_delivery.order_id AND d.id <> p_delivery_id
                  AND d.status = 'completed' AND d.deleted_at IS NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM invoices i
                     WHERE i.delivery_id = d.id AND i.status NOT IN ('voided', 'cancelled')
                       AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL));
        EXCEPTION WHEN OTHERS THEN
          v_bill_split_failed := true;
          INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
          VALUES ('bill_split_invoices_failed',
            'Delivery ' || v_delivery.delivery_number || ' completed, but its Bill Split invoices could not be drafted: ' || SQLERRM,
            v_actor, 'order', v_delivery.order_id, v_delivery.customer_id);
          FOR v_admin IN SELECT id FROM profiles WHERE role = 'admin' AND is_active = true
          LOOP
            INSERT INTO notifications (user_id, title, message, notification_type, related_entity_type, related_entity_id)
            VALUES (v_admin.id, 'Order needs split billing',
              'Delivery ' || v_delivery.delivery_number || ' completed, but its Bill Split invoices could not be drafted (' || SQLERRM || '). Use Create Invoice on the delivery.',
              'split_billing', 'order', v_delivery.order_id);
          END LOOP;
        END;
      ELSE
      v_auto_invoice_number := next_invoice_number('chemical_sale');
      INSERT INTO invoices (
        invoice_number, invoice_type, order_id, customer_id, delivery_id,
        status, invoice_date, total_amount_cents, total_cost_cents, created_by
      ) VALUES (
        v_auto_invoice_number, 'chemical_sale', v_delivery.order_id, v_delivery.customer_id, p_delivery_id,
        'draft', v_effective_completion_date, 0, 0, v_actor
      ) RETURNING id INTO v_auto_invoice_id;

      v_auto_total_cents := 0;
      v_auto_cost_cents := 0;
      FOR v_item IN
        SELECT di.id AS di_id, di.product_id, di.quantity_delivered, di.unit_size, di.order_item_id, di.tote_number,
               oi.price_per_unit, oi.cost_per_unit, oi.product_name AS oi_product_name,
               p.product_name AS p_name
          FROM delivery_items di
          JOIN order_items oi ON oi.id = di.order_item_id
          JOIN products p ON p.id = di.product_id
         WHERE di.delivery_id = p_delivery_id
           AND COALESCE(di.quantity_delivered, 0) > 0
      LOOP
        v_line_alloc_cents := public._allocated_delivery_cents(
                                v_item.order_item_id, v_item.quantity_delivered, NULL);
        v_auto_total_cents := v_auto_total_cents + v_line_alloc_cents;
        v_auto_cost_cents  := v_auto_cost_cents  + ROUND(v_item.quantity_delivered * COALESCE(v_item.cost_per_unit, 0) * 100)::bigint;
        INSERT INTO invoice_items (
          invoice_id, order_item_id, product_id, description,
          quantity, unit_price_cents, extended_cents, cost_cents,
          unit_size, tote_number
        ) VALUES (
          v_auto_invoice_id, v_item.order_item_id, v_item.product_id,
          COALESCE(v_item.oi_product_name, v_item.p_name),
          v_item.quantity_delivered,
          ROUND(v_item.price_per_unit * 100)::bigint,
          v_line_alloc_cents,
          ROUND(COALESCE(v_item.cost_per_unit, 0) * 100)::bigint,
          v_item.unit_size,
          v_item.tote_number
        );
      END LOOP;

      UPDATE invoices
         SET total_amount_cents = v_auto_total_cents,
             total_cost_cents   = v_auto_cost_cents
       WHERE id = v_auto_invoice_id;

      -- Overnight bug-hunt MED (20260620): provenance breadcrumb. Write the same
      -- financial_audit_log 'invoice_created' row create_invoice_from_order /
      -- create_invoice_for_unbilled_delivery write, so the append-only ledger
      -- records this auto-creator too (it previously logged only activity_feed).
      -- Draft-stage provenance; post_invoice still writes 'invoice_posted' later.
      INSERT INTO financial_audit_log (
        operation_type, entity_type, entity_id, actor_role,
        new_values, total_impact_cents, description
      ) VALUES (
        'invoice_created', 'invoice', v_auto_invoice_id,
        (SELECT role FROM profiles WHERE id = v_actor),
        jsonb_build_object(
          'invoice_number', v_auto_invoice_number,
          'delivery_id', p_delivery_id,
          'order_id', v_delivery.order_id,
          'customer_id', v_delivery.customer_id,
          'total_cents', v_auto_total_cents
        ),
        v_auto_total_cents,
        'Invoice ' || v_auto_invoice_number || ' auto-created on completion of delivery ' || v_delivery.delivery_number
      );
      END IF;
    END IF;
  END IF;

  -- U9: short-stock WARN emit (mirrors the backdated-period warn+notify pattern above).
  IF v_short_count > 0 THEN
    INSERT INTO activity_feed (
      event_type, description, performed_by,
      related_entity_type, related_entity_id, customer_id
    ) VALUES (
      'delivery_short_stock',
      'WARNING: Delivery ' || v_delivery.delivery_number || ' completed with ' || v_short_count ||
        ' product(s) short on stock: ' || array_to_string(v_stock_warnings, ' | ') ||
        '. Completion proceeded; on-hand inventory went negative — review with the warehouse.',
      v_actor, 'delivery', p_delivery_id, v_delivery.customer_id
    );
    FOR v_admin IN SELECT id FROM profiles WHERE role = 'admin' AND is_active = true
    LOOP
      INSERT INTO notifications (
        user_id, title, message, notification_type,
        related_entity_type, related_entity_id
      ) VALUES (
        v_admin.id,
        'Short Stock — Delivery ' || v_delivery.delivery_number,
        'Delivery ' || v_delivery.delivery_number || ' was completed but ' || v_short_count ||
          ' product(s) did not have enough on-hand stock: ' || array_to_string(v_stock_warnings, ' | ') ||
          '. The completion proceeded and inventory went negative; please review.',
        'stock_warning', 'delivery', p_delivery_id
      );
    END LOOP;
  END IF;

  INSERT INTO activity_feed (
    event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'delivery_completed',
    'Delivery ' || v_delivery.delivery_number || ' completed. Signed by: ' || p_signed_by ||
      CASE WHEN v_any_partial THEN ' (partial delivery — remainders created)' ELSE '' END ||
      CASE WHEN v_auto_invoice_id IS NOT NULL THEN ' [draft invoice ' || v_auto_invoice_number || ' auto-created]' ELSE '' END,
    v_actor, 'delivery', p_delivery_id, v_delivery.customer_id
  );

  -- U9: additive result fields — warnings[] + short_stock_count.
  v_result := jsonb_build_object(
    'status', CASE WHEN v_any_partial THEN 'partial' ELSE 'completed' END,
    'delivery_id', p_delivery_id,
    'order_fulfilled', v_all_delivered,
    'auto_invoice', CASE
      WHEN v_auto_invoice_id IS NOT NULL THEN
        jsonb_build_object('invoice_id', v_auto_invoice_id, 'invoice_number', v_auto_invoice_number)
      ELSE NULL
    END,
    'bill_split_failed', v_bill_split_failed,
    'bill_split_invoices', (SELECT jsonb_agg(jsonb_build_object('invoice_id', i.id, 'invoice_number', i.invoice_number) ORDER BY i.invoice_number)
                              FROM invoices i WHERE i.id = ANY (v_bill_split_ids)),
    'stock_warning', (v_short_count > 0),
    'short_stock_count', v_short_count,
    'warnings', to_jsonb(v_stock_warnings)
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'complete_delivery', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

-- Replies saved before this file: the same two amounts leave them; everything else in them stays.
-- The strict path matches what the rewrite handles, a list of objects; any other shape is left as it is.
UPDATE public.idempotency_keys k
   SET result = k.result
     || CASE WHEN jsonb_typeof(k.result -> 'auto_invoice') = 'object'
             THEN jsonb_build_object('auto_invoice', (k.result -> 'auto_invoice') - 'total_cents') ELSE '{}'::jsonb END
     || CASE WHEN jsonb_typeof(k.result -> 'bill_split_invoices') = 'array'
             THEN jsonb_build_object('bill_split_invoices', (
                    SELECT COALESCE(jsonb_agg(CASE jsonb_typeof(e.value) WHEN 'object' THEN e.value - 'total_cents' ELSE e.value END
                                              ORDER BY e.ordinality), '[]'::jsonb)
                      FROM jsonb_array_elements(k.result -> 'bill_split_invoices') WITH ORDINALITY e)) ELSE '{}'::jsonb END
 WHERE k.operation IN ('complete_delivery', 'start_and_complete_delivery')
   AND jsonb_typeof(k.result) = 'object'
   AND (k.result #> '{auto_invoice,total_cents}' IS NOT NULL OR jsonb_path_exists(k.result, 'strict $.bill_split_invoices[*] ? (@.type() == "object" && exists(@.total_cents))', '{}', true));

UPDATE public.offline_action_receipts r
   SET result = r.result
     || CASE WHEN jsonb_typeof(r.result -> 'auto_invoice') = 'object'
             THEN jsonb_build_object('auto_invoice', (r.result -> 'auto_invoice') - 'total_cents') ELSE '{}'::jsonb END
     || CASE WHEN jsonb_typeof(r.result -> 'bill_split_invoices') = 'array'
             THEN jsonb_build_object('bill_split_invoices', (
                    SELECT COALESCE(jsonb_agg(CASE jsonb_typeof(e.value) WHEN 'object' THEN e.value - 'total_cents' ELSE e.value END
                                              ORDER BY e.ordinality), '[]'::jsonb)
                      FROM jsonb_array_elements(r.result -> 'bill_split_invoices') WITH ORDINALITY e)) ELSE '{}'::jsonb END
 WHERE r.operation = 'complete_delivery'
   AND jsonb_typeof(r.result) = 'object'
   AND (r.result #> '{auto_invoice,total_cents}' IS NOT NULL OR jsonb_path_exists(r.result, 'strict $.bill_split_invoices[*] ? (@.type() == "object" && exists(@.total_cents))', '{}', true));

DO $postflight$
DECLARE v record;
BEGIN
  IF (SELECT transaction_id FROM pg_temp.invoice_reads_by_role_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: not the transaction the preflight ran in';
  END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'public' AND tablename = 'invoices' AND cmd IN ('SELECT', 'ALL')) <> 1
     OR (SELECT regexp_replace(qual, '\s+', ' ', 'g') FROM pg_catalog.pg_policies
          WHERE schemaname = 'public' AND tablename = 'invoices' AND policyname = 'invoices_select' AND cmd = 'SELECT'
            AND permissive = 'PERMISSIVE' AND roles = ARRAY['public']::name[])
        IS DISTINCT FROM '(( SELECT is_admin() AS is_admin) OR ( SELECT is_office() AS is_office) OR (( SELECT is_sales_rep() AS is_sales_rep) AND ((created_by = ( SELECT auth.uid() AS uid)) OR (salesman_id = ( SELECT auth.uid() AS uid)))))' THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: invoices_select is not the one rule this file sets';
  END IF;
  FOR v IN SELECT * FROM (VALUES
      ('public.get_invoice_early_pay(uuid[])', '9baa6cf41fbb2e4dcdddf92fcf8395c1', true, 's'::"char", 'p_invoice_ids uuid[]'),
      ('public._complete_delivery_body_impl_20270307(uuid,text,uuid,jsonb,text,text,text,timestamp with time zone)', '555e2a0dedb90c491e83a37a0d098a1a', false, 'v'::"char",
       'p_delivery_id uuid, p_signed_by text, p_performed_by uuid DEFAULT NULL::uuid, p_quantities jsonb DEFAULT NULL::jsonb, p_issue_type text DEFAULT NULL::text, p_issue_notes text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text, p_completed_at timestamp with time zone DEFAULT NULL::timestamp with time zone')
    ) x(sig, body, client, volatility, arguments) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                    WHERE p.oid = to_regprocedure(v.sig) AND md5(replace(p.prosrc, chr(13), '')) = v.body
                      AND p.prosecdef AND p.proowner = 'postgres'::regrole AND p.proconfig = ARRAY['search_path=public, pg_temp']
                      AND p.provolatile = v.volatility AND pg_get_function_arguments(p.oid) = v.arguments AND NOT p.proisstrict AND p.proparallel = 'u'
                      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
                      AND has_function_privilege('authenticated', p.oid, 'EXECUTE') = v.client
                      AND has_function_privilege('service_role', p.oid, 'EXECUTE') = v.client) THEN
      RAISE EXCEPTION 'POSTFLIGHT_FAIL: % text, owner, security or grants are not as reviewed', v.sig;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.idempotency_keys WHERE operation IN ('complete_delivery', 'start_and_complete_delivery')
               AND (result #> '{auto_invoice,total_cents}' IS NOT NULL OR jsonb_path_exists(result, 'strict $.bill_split_invoices[*] ? (@.type() == "object" && exists(@.total_cents))', '{}', true)))
     OR EXISTS (SELECT 1 FROM public.offline_action_receipts WHERE operation = 'complete_delivery'
               AND (result #> '{auto_invoice,total_cents}' IS NOT NULL OR jsonb_path_exists(result, 'strict $.bill_split_invoices[*] ? (@.type() == "object" && exists(@.total_cents))', '{}', true))) THEN
    RAISE EXCEPTION 'POSTFLIGHT_FAIL: a saved completion reply still carries an amount';
  END IF;
  RAISE NOTICE 'POSTFLIGHT_OK';
END
$postflight$;
