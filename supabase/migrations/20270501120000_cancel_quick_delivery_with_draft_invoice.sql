-- Written 2026-12-22. STATUS: NOT APPLIED (local candidate). Apply status is tracked only in
-- docs/reference/migrations.d/20270501120000_cancel_quick_delivery_with_draft_invoice.md.
--
-- WHY: cancelling a quick delivery cancels the order it created, then cancels that order's open invoices. The invoice guard
--   (guard_invoice_terminal_order) only lets an invoice be cancelled on a cancelled order when its total, paid, prepay, write-off
--   and credit cents are all 0, and the cancel body left the total on it. So a quick delivery whose order had a draft
--   invoice with money on it could not be cancelled: ORDER_INVOICE_TERMINAL, the whole cancel rolled back (admin or rep).
--   Found on staging 2026-12-22 (DEL-00053); KNOWN_ISSUES KI-110 part 2, LOW.
--
-- WHAT: _cancel_delivery_replay_impl_20261015 (used by cancel_delivery and, per delivery, by batch_cancel_deliveries) now, when
--   the order is cancelled, voided or deleted, cancels each open draft or unposted invoice of the delivery (or of the order)
--   at zero money, as void_order and cancel_order already do. The update matches only an invoice with no payment, prepay,
--   write-off or credit on it; if one has any, the cancel stops with DELIVERY_CANCEL_INVOICE_HAS_APPLIED_MONEY and nothing is
--   saved (never silently wiped). An audit row (invoice_cancelled) keeps the invoice's original total. When the order stays
--   open (other live deliveries), the invoice branch is exactly as before.
--
--   A sales rep is refused (DELIVERY_CANCEL_UNPOSTED_ADMIN_ONLY, nothing saved) when the cancel closes the order and any invoice
--   to cancel is unposted (posted once, then reversed); an admin is allowed, and a never-posted draft still works for a rep.
--
--   A sales rep is also refused (DELIVERY_CANCEL_INVOICE_OF_OTHER_REP, nothing saved) when an invoice to zero is assigned to a different rep.
--
--   A governed Bill Split draft (one with a provenance row) is cancelled under the same one-transaction claim cancel_order and
--   void_order use: claim, cancel, refresh its provenance, prove the match, drop the claim.
--
-- NOT CHANGED: cancel_delivery and batch_cancel_deliveries (the rep checks of 20270501090000 stay), every signature, grant,
--   table, row and policy; posted invoices (still left, with an admin notification); the invoice guard.
--
-- HOW: the body is the live one (md5 pinned below, from 20270419200200) with only these edits (new variables, the order-closed read, the zero-money branch with the Bill Split claim), each next to a
--   20270501120000 comment or sitting next to one: two variables, the order-closed read, and the zero-money branch.
--
-- ROLLBACK (its own reviewed migration; this must be rolled back before a rollback of 20270419200200, whose reverse script pins the
--   older body): re-create _cancel_delivery_replay_impl_20261015 from 20270419200200 (CREATE OR
--   REPLACE; it must refuse if the body is not the one this file installed). No data to restore; cancelled invoices keep zero.
--
-- idempotency-body-check: exempt -- the impl checks and saves the request key exactly as before; the wrappers are unchanged.
--
-- ORDERING: after 20270501090000 (the body it starts from is the one 20270419200200 installed; preflight pins it).

SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_oid oid := to_regprocedure('public._cancel_delivery_replay_impl_20261015(uuid,text,uuid,text)');
BEGIN
  IF v_oid IS NULL
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM '837db9eafbea4f5e10ecf5f194afe79a'
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_oid)
     OR (SELECT proowner FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM 'postgres'::regrole
     OR (SELECT proconfig FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
     OR has_function_privilege('anon', v_oid, 'EXECUTE') OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'CANCEL_QUICK_DELIVERY_INVOICE_PREFLIGHT: the cancel body is missing, changed, or has different grants';
  END IF;
  IF to_regprocedure('public._split_invoice_content_claim(uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.invoices'::regclass AND tgname = 'guard_split_invoice_provenance_identity' AND tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.split_invoice_mutation_claims'::regclass AND contype = 'c'
                      AND pg_get_constraintdef(oid) LIKE '%cancel_order%') THEN
    RAISE EXCEPTION 'CANCEL_QUICK_DELIVERY_INVOICE_PREFLIGHT: the split-invoice guards this relies on are missing or changed';
  END IF;
  IF to_regprocedure('public.cancel_delivery(uuid,text,uuid,text)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public.cancel_delivery(uuid,text,uuid,text)')
                      AND strpos(prosrc, '_guard_rep_cancel_20270501') > 0) THEN
    RAISE EXCEPTION 'CANCEL_QUICK_DELIVERY_INVOICE_PREFLIGHT: apply 20270501090000 first';
  END IF;
END;
$preflight$;

-- Latest body before this file: 20270419200200_restore_followup_delivery_remainders.sql.
CREATE OR REPLACE FUNCTION public._cancel_delivery_replay_impl_20261015(p_delivery_id uuid, p_cancel_reason text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_delivery record; v_actor uuid; v_item record; v_items_restored integer := 0;
  v_prebooked_reincremented integer := 0; v_invoice record; v_draft_cancelled integer := 0;
  v_posted_notified integer := 0; v_admin record; v_order_has_remaining boolean; v_order_status text;
  v_result jsonb;
  v_quick_scheduled_exclusive boolean := false; v_prebooked_released integer := 0;
  v_qd_item record; v_release_qty numeric; v_actor_role text; v_paid_commissions integer := 0;
  v_prebooked_before numeric; v_newer_followups text;
  v_order_final boolean := false; v_invoice_role text; v_governed boolean; v_claim_count integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'authentication required'; END IF;
  IF p_performed_by IS NOT NULL AND auth.uid() IS DISTINCT FROM p_performed_by THEN RAISE EXCEPTION 'ACTOR_MISMATCH: actor mismatch'; END IF;
  v_actor := COALESCE(p_performed_by, auth.uid());

  -- Check the role before replaying a saved receipt, so a key alone never returns another user's result.
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')) THEN RAISE EXCEPTION 'Not authorized to cancel deliveries'; END IF;

  IF p_idempotency_key IS NOT NULL THEN
    DECLARE v_cached jsonb;
    BEGIN v_cached := check_idempotency(p_idempotency_key, 'cancel_delivery'); IF v_cached IS NOT NULL THEN RETURN v_cached; END IF; END;
  END IF;

  -- A soft-deleted delivery is hidden everywhere else, so it is never reversed here.
  SELECT * INTO v_delivery FROM deliveries WHERE id = p_delivery_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Delivery not found'; END IF;
  -- A completed delivery is undone only by the admin-only void_delivery (closed-month warning, audit trail).
  IF v_delivery.status = 'completed' THEN RAISE EXCEPTION 'DELIVERY_COMPLETED_USE_VOID: a completed delivery cannot be cancelled; an admin must void it instead'; END IF;
  IF v_delivery.status NOT IN ('scheduled', 'in_progress') THEN RAISE EXCEPTION 'Cannot cancel a % delivery', v_delivery.status; END IF;

  -- Match void_delivery's fail-fast delivery -> order serialization. Never
  -- wait for create_return/receive_return's order lock while this delivery is
  -- locked, because receive_return later locks the source delivery.
  IF v_delivery.order_id IS NOT NULL THEN
    BEGIN
      PERFORM 1
      FROM orders
      WHERE id = v_delivery.order_id
      FOR UPDATE NOWAIT;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'ORDER_NOT_FOUND';
      END IF;
    EXCEPTION
      WHEN lock_not_available THEN
        RAISE EXCEPTION 'DELIVERY_ORDER_BUSY_RETRY';
    END;
  END IF;

  -- Match void_delivery's fail-closed active-return lineage boundary. This
  -- also prevents the quick-delivery branch from directly cancelling an order
  -- whose merchandise is reserved by, or already restored through, a return.
  IF v_delivery.order_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM returns r
    JOIN return_items ri ON ri.return_id = r.id
    WHERE r.order_id = v_delivery.order_id
      AND r.deleted_at IS NULL
      AND r.status IN ('requested', 'approved', 'received', 'credited')
      AND (
        ri.order_item_id IS NULL
        OR EXISTS (
          SELECT 1 FROM delivery_items linked_di
          WHERE linked_di.delivery_id = p_delivery_id
            AND linked_di.order_item_id = ri.order_item_id
        )
      )
  ) THEN
    RAISE EXCEPTION 'DELIVERY_HAS_RECEIVED_RETURN';
  END IF;

  -- Mason 2026-11-22 (KI-188, "cancel newest first"): a later delivery in this one's follow-up chain is still live.
  -- Undoing this one first would strand the short items that delivery carries, so staff undo the newest trip first.
  v_newer_followups := (WITH RECURSIVE chain(id) AS (
          SELECT dr.followup_delivery_id FROM delivery_remainders dr
           WHERE dr.original_delivery_id = p_delivery_id AND dr.followup_delivery_id IS NOT NULL
             AND dr.order_id = v_delivery.order_id
          UNION
          SELECT dr.followup_delivery_id FROM chain c JOIN delivery_remainders dr ON dr.original_delivery_id = c.id
           WHERE dr.followup_delivery_id IS NOT NULL AND dr.order_id = v_delivery.order_id)
        SELECT string_agg(DISTINCT coalesce(nullif(btrim(g.delivery_number), ''), g.id::text), ', ')
          FROM chain c JOIN deliveries g ON g.id = c.id
         WHERE g.id <> p_delivery_id AND g.status NOT IN ('cancelled', 'voided') AND g.deleted_at IS NULL);
  IF v_newer_followups IS NOT NULL THEN
    RAISE EXCEPTION 'FOLLOWUP_STILL_OPEN: cancel or void the newer follow-up delivery % first', v_newer_followups;
  END IF;

  PERFORM set_config('app.admin_override', 'true', true);

  IF v_delivery.status IN ('completed', 'in_progress') THEN
    FOR v_item IN SELECT di.*, p.product_name FROM delivery_items di JOIN products p ON p.id = di.product_id WHERE di.delivery_id = p_delivery_id
    LOOP
      IF COALESCE(v_item.quantity_delivered, 0) > 0 THEN
        UPDATE inventory SET quantity_available = quantity_available + v_item.quantity_delivered, quantity_prebooked = quantity_prebooked + v_item.quantity_delivered, updated_at = now() WHERE product_id = v_item.product_id AND location = 'Main Warehouse';
        -- Completion always takes stock from this row; never record a restore that changed nothing.
        IF NOT FOUND THEN RAISE EXCEPTION 'INVENTORY_ROW_MISSING: no Main Warehouse stock row for %', v_item.product_name; END IF;
        v_prebooked_reincremented := v_prebooked_reincremented + 1;
        INSERT INTO inventory_transactions (product_id, transaction_type, quantity, to_location, order_id, delivery_id, performed_by, notes)
        VALUES (v_item.product_id, 'cancelled_delivery_reversal', v_item.quantity_delivered, 'Main Warehouse', v_delivery.order_id, p_delivery_id, v_actor, 'Delivery ' || v_delivery.delivery_number || ' cancelled — restored ' || v_item.quantity_delivered || ' units of ' || v_item.product_name);
        UPDATE order_items SET quantity_delivered = GREATEST(quantity_delivered - v_item.quantity_delivered, 0), quantity_remaining = quantity_remaining + v_item.quantity_delivered WHERE id = v_item.order_item_id;
        v_items_restored := v_items_restored + 1;
      END IF;
    END LOOP;
  END IF;

  IF v_delivery.order_id IS NOT NULL THEN
    -- Codex P2 (20260616171449): lock the order row so a concurrent update_order_items
    -- (which holds orders FOR UPDATE) cannot add/increase prebook in the window between
    -- the release loop and the order cancel. cancel_order locks the order the same way.
    SELECT status INTO v_order_status FROM orders WHERE id = v_delivery.order_id FOR UPDATE;

    IF COALESCE(v_delivery.is_quick_delivery, false) AND v_delivery.status IN ('scheduled', 'in_progress') THEN
      SELECT NOT EXISTS (
        SELECT 1 FROM deliveries
        WHERE order_id = v_delivery.order_id AND id <> p_delivery_id
          AND status NOT IN ('cancelled', 'voided')
      ) INTO v_quick_scheduled_exclusive;
    END IF;

    IF v_order_status IS NOT NULL AND v_order_status NOT IN ('cancelled', 'voided') THEN
      IF v_quick_scheduled_exclusive THEN
        -- Commission batch-freeze guard (overnight bug-hunt HIGH, 20260620): this branch
        -- auto-cancels the order and zeroes its pending commissions. A pending commission
        -- already committed to a non-voided commission_payments batch must not be silently
        -- cancelled — post_commission_payment would later resurrect it to 'paid'. Force the
        -- admin to void the payout first.
        IF EXISTS (
          SELECT 1
          FROM commissions cm
          JOIN commission_payment_items cpi ON cpi.commission_id = cm.id
          JOIN commission_payments cp ON cp.id = cpi.commission_payment_id
          WHERE cm.order_id = v_delivery.order_id
            AND cm.status = 'pending'
            AND cp.status <> 'voided'
        ) THEN
          RAISE EXCEPTION 'ORDER_HAS_BATCHED_COMMISSIONS: the order auto-cancelled by this quick delivery has pending commission(s) committed to an active commission payment batch. Void that payment first.';
        END IF;
        -- P2-1: release by ORDER_ITEMS (the booking source of truth) so edited/added quantities prebooked via
        -- update_order_items (which never touches delivery_items) are released too. Mirrors cancel_order.
        FOR v_qd_item IN SELECT product_id, total_units_needed, COALESCE(quantity_delivered, 0) AS quantity_delivered FROM order_items WHERE order_id = v_delivery.order_id
        LOOP
          v_release_qty := GREATEST(v_qd_item.total_units_needed - v_qd_item.quantity_delivered, 0);
          IF v_release_qty <= 0 THEN CONTINUE; END IF;
          -- KI-163: log only what is really released; the update below never takes prebooked under 0.
          SELECT quantity_prebooked INTO v_prebooked_before FROM inventory
           WHERE product_id = v_qd_item.product_id AND location = 'Main Warehouse' FOR UPDATE;
          v_release_qty := LEAST(v_release_qty, GREATEST(COALESCE(v_prebooked_before, 0), 0));
          IF v_release_qty <= 0 THEN CONTINUE; END IF;
          UPDATE inventory SET quantity_prebooked = GREATEST(quantity_prebooked - v_release_qty, 0), updated_at = now() WHERE product_id = v_qd_item.product_id AND location = 'Main Warehouse';
          INSERT INTO inventory_transactions (product_id, transaction_type, quantity, to_location, order_id, delivery_id, performed_by, notes)
          VALUES (v_qd_item.product_id, 'released', v_release_qty, 'Main Warehouse', v_delivery.order_id, p_delivery_id, v_actor, 'Released ' || v_release_qty || ' units — quick delivery ' || v_delivery.delivery_number || ' cancelled');
          v_prebooked_released := v_prebooked_released + 1;
        END LOOP;

        UPDATE orders SET status = 'cancelled', updated_at = now() WHERE id = v_delivery.order_id;
        UPDATE commissions SET status = 'cancelled', commission_amount = 0 WHERE order_id = v_delivery.order_id AND status = 'pending';

        -- P2-2: a quick order may have already-paid commissions — flag for admin review (mirror cancel_order).
        SELECT COUNT(*) INTO v_paid_commissions FROM commissions WHERE order_id = v_delivery.order_id AND status = 'paid';
        IF v_paid_commissions > 0 THEN
          FOR v_admin IN SELECT id FROM profiles WHERE role = 'admin' AND is_active = true LOOP
            INSERT INTO notifications (user_id, title, message, notification_type, related_entity_type, related_entity_id)
            VALUES (v_admin.id, 'Cancelled Order Has Paid Commissions',
              'Quick-delivery order auto-cancelled with delivery ' || v_delivery.delivery_number || ' has ' || v_paid_commissions || ' paid commission(s). Manual review required.',
              'cancellation_review', 'order', v_delivery.order_id);
          END LOOP;
        END IF;

        SELECT role INTO v_actor_role FROM profiles WHERE id = v_actor;
        INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, old_values, new_values, total_impact_cents, description)
        VALUES ('order_cancelled', 'order', v_delivery.order_id, COALESCE(v_actor_role, 'sales_rep'),
          jsonb_build_object('status', v_order_status),
          jsonb_build_object('status', 'cancelled', 'reason', 'Quick delivery ' || v_delivery.delivery_number || ' cancelled', 'prebook_lines_released', v_prebooked_released, 'paid_commissions_flagged', v_paid_commissions),
          0,
          'Auto-cancelled quick-delivery order on cancellation of delivery ' || v_delivery.delivery_number);
      ELSE
        SELECT EXISTS (SELECT 1 FROM order_items WHERE order_id = v_delivery.order_id AND quantity_remaining > 0) INTO v_order_has_remaining;
        IF v_order_has_remaining THEN
          IF EXISTS (SELECT 1 FROM order_items WHERE order_id = v_delivery.order_id AND quantity_delivered > 0) THEN
            UPDATE orders SET status = 'partially_fulfilled', updated_at = now() WHERE id = v_delivery.order_id;
          ELSE
            UPDATE orders SET status = 'confirmed', updated_at = now() WHERE id = v_delivery.order_id;
          END IF;
        END IF;
      END IF;
    END IF;
    UPDATE delivery_remainders SET status = 'cancelled', updated_at = now() WHERE original_delivery_id = p_delivery_id AND status = 'pending' AND followup_delivery_id IS NULL;
    UPDATE delivery_remainders SET status = 'fulfilled', updated_at = now() WHERE original_delivery_id = p_delivery_id AND status IN ('pending', 'scheduled') AND followup_delivery_id IS NOT NULL;
  END IF;

  UPDATE deliveries SET status = 'cancelled', cancelled_at = now(), cancelled_by = v_actor, cancel_reason = p_cancel_reason, updated_at = now() WHERE id = p_delivery_id;

  -- F05 and ordinary schedulers lock these same order lines before using their capacity.
  BEGIN
    PERFORM 1 FROM public.order_items oi
     WHERE oi.order_id = v_delivery.order_id
       AND oi.id IN (
         SELECT dr.order_item_id FROM public.delivery_remainders dr
          WHERE dr.order_id = v_delivery.order_id AND dr.followup_delivery_id = p_delivery_id
            AND dr.status = 'scheduled'
       )
     ORDER BY oi.id FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'DELIVERY_ORDER_BUSY_RETRY';
  END;

  -- A line Edit Delivery added to this follow-up has no row linking to it: list its planned amount too, under the
  -- same source delivery, unless the order is closed or the line's product changed.
  INSERT INTO public.delivery_remainders (original_delivery_id, order_id, order_item_id, customer_id, product_id,
    quantity_remaining, unit_size, status)
  SELECT src.original_delivery_id, v_delivery.order_id, di.order_item_id, v_delivery.customer_id, di.product_id,
    sum(di.quantity), max(di.unit_size), 'pending'
    FROM public.delivery_items di
    JOIN public.order_items oi ON oi.id = di.order_item_id AND oi.order_id = v_delivery.order_id AND oi.product_id = di.product_id
    JOIN public.orders o ON o.id = v_delivery.order_id AND o.deleted_at IS NULL AND o.status NOT IN ('cancelled', 'voided')
    CROSS JOIN LATERAL (SELECT dr.original_delivery_id FROM public.delivery_remainders dr
                         WHERE dr.followup_delivery_id = p_delivery_id AND dr.order_id = v_delivery.order_id
                           AND dr.status = 'scheduled' ORDER BY dr.created_at, dr.id LIMIT 1) src
   WHERE di.delivery_id = p_delivery_id
     AND NOT EXISTS (SELECT 1 FROM public.delivery_remainders dr
                      WHERE dr.followup_delivery_id = p_delivery_id AND dr.order_id = v_delivery.order_id
                        AND dr.status = 'scheduled' AND dr.order_item_id = di.order_item_id)
   GROUP BY src.original_delivery_id, di.order_item_id, di.product_id
  HAVING sum(di.quantity) > 0;

  UPDATE public.delivery_remainders dr
     SET status = CASE WHEN q.restored_quantity > 0 THEN 'pending' ELSE 'cancelled' END,
         quantity_remaining = CASE WHEN q.restored_quantity > 0 THEN q.restored_quantity ELSE dr.quantity_remaining END,
         followup_delivery_id = CASE WHEN q.restored_quantity > 0 THEN NULL ELSE dr.followup_delivery_id END,
         updated_at = now()
    FROM public._followup_reversal_quantities(p_delivery_id, v_delivery.order_id, 'scheduled') q
   WHERE dr.id = q.remainder_id
     AND dr.followup_delivery_id = p_delivery_id AND dr.status = 'scheduled';

  IF v_delivery.order_id IS NOT NULL THEN
    -- 20270501120000: when this cancel (or an earlier one) left the order cancelled, voided or deleted, the invoice guard
    -- only lets an open invoice be cancelled at zero money, so such a draft is zeroed first, as void_order does.
    SELECT (o.status IN ('cancelled', 'voided') OR o.deleted_at IS NOT NULL) INTO v_order_final FROM orders o WHERE o.id = v_delivery.order_id;
    v_order_final := COALESCE(v_order_final, false);
    SELECT role INTO v_invoice_role FROM profiles WHERE id = v_actor;
    -- A bulk cancel by a rep may already have cancelled an unposted invoice of this order in this same transaction (an earlier delivery, while the order was still open);
    -- closing the order now must not go around the admin-only rule. Such a cancel leaves an audit row stamped with this transaction's time.
    IF v_order_final AND v_invoice_role IS DISTINCT FROM 'admin' AND EXISTS (
         SELECT 1 FROM financial_audit_log f JOIN invoices i ON i.id = f.entity_id
          WHERE f.entity_type = 'invoice' AND f.operation_type = 'invoice_cancelled' AND i.order_id = v_delivery.order_id
            AND f.old_values ->> 'status' = 'unposted' AND f.created_at = now()) THEN
      RAISE EXCEPTION 'DELIVERY_CANCEL_UNPOSTED_ADMIN_ONLY: an invoice on this order was posted and then unposted, so only an admin can cancel this delivery; ask an admin';
    END IF;
    -- Likewise an invoice assigned to a different rep that an earlier step of this bulk cancel already cancelled.
    IF v_order_final AND v_invoice_role IS DISTINCT FROM 'admin' AND EXISTS (
         SELECT 1 FROM financial_audit_log f JOIN invoices i ON i.id = f.entity_id
          WHERE f.entity_type = 'invoice' AND f.operation_type = 'invoice_cancelled' AND i.order_id = v_delivery.order_id
            AND i.salesman_id IS NOT NULL AND i.salesman_id <> v_actor AND f.created_at = now()) THEN
      RAISE EXCEPTION 'DELIVERY_CANCEL_INVOICE_OF_OTHER_REP: an invoice on this order is assigned to another rep, so only that rep or an admin can cancel this delivery';
    END IF;
    -- U2 (Codex P1): scope the invoice reversal to THIS delivery's own invoice or an
    -- order-level one (delivery_id IS NULL) — NEVER a sibling delivery's invoice. Was
    -- an unscoped per-order loop, which with per-delivery invoices would auto-cancel a
    -- sibling's draft/unposted invoice and raise a false posted-invoice review alert.
    FOR v_invoice IN SELECT * FROM invoices WHERE order_id = v_delivery.order_id AND status IN ('draft', 'posted', 'unposted') AND invoice_type <> 'credit_memo' AND deleted_at IS NULL AND (delivery_id = p_delivery_id OR delivery_id IS NULL)
      -- Lock each invoice so a concurrent post cannot slip between this read and the cancel below.
      ORDER BY id FOR UPDATE
    LOOP
      IF v_invoice.status IN ('draft', 'unposted') AND v_order_final THEN
        -- Only an admin may cancel an invoice that was posted once and then unposted (Mason, 2026-12-22): a rep is refused, nothing is saved.
        -- A rep may not zero an invoice assigned to a different rep (the order may be unassigned while the invoice is not).
        IF v_invoice_role IS DISTINCT FROM 'admin' AND v_invoice.salesman_id IS NOT NULL AND v_invoice.salesman_id <> v_actor THEN
          RAISE EXCEPTION 'DELIVERY_CANCEL_INVOICE_OF_OTHER_REP: invoice % is assigned to another rep, so only that rep or an admin can cancel this delivery', v_invoice.invoice_number;
        END IF;
        IF v_invoice.status = 'unposted' AND v_invoice_role IS DISTINCT FROM 'admin' THEN
          RAISE EXCEPTION 'DELIVERY_CANCEL_UNPOSTED_ADMIN_ONLY: invoice % was posted and then unposted, so only an admin can cancel this delivery; ask an admin', v_invoice.invoice_number;
        END IF;
        -- An open draft or unposted invoice with no applied money is cancelled at zero (an unposted one was posted once; the audit row keeps its total). The update itself matches only an invoice with no
        -- payment, prepay, write-off or credit on it, so recorded money is never wiped, even by a write that lands meanwhile.
        -- A governed Bill Split draft (it has a provenance row) may change only under a same-transaction claim, as cancel_order and
        -- void_order do: claim it, cancel it, refresh its provenance, prove it matches, drop the claim.
        v_governed := EXISTS (SELECT 1 FROM split_invoice_provenance sp WHERE sp.invoice_id = v_invoice.id);
        IF v_governed THEN
          INSERT INTO split_invoice_mutation_claims (transaction_id, invoice_id, operation) VALUES (pg_current_xact_id(), v_invoice.id, 'cancel_order');
        END IF;
        UPDATE invoices SET status = 'cancelled', voided_by = v_actor, void_reason = 'Auto-cancelled: delivery ' || v_delivery.delivery_number || ' cancelled',
               total_amount_cents = 0, paid_amount_cents = 0, prepay_applied_cents = 0, write_off_cents = 0, updated_at = now()
         WHERE id = v_invoice.id
           AND COALESCE(paid_amount_cents, 0) = 0 AND COALESCE(prepay_applied_cents, 0) = 0
           AND COALESCE(write_off_cents, 0) = 0 AND COALESCE(credit_applied_cents, 0) = 0;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'DELIVERY_CANCEL_INVOICE_HAS_APPLIED_MONEY: invoice % has a payment, prepay, write-off or credit recorded on it; reverse that first, then cancel this delivery', v_invoice.invoice_number;
        END IF;
        IF v_governed THEN
          UPDATE split_invoice_provenance sp SET total_amount_cents = i.total_amount_cents, content_claim = _split_invoice_content_claim(i.id)
            FROM invoices i WHERE sp.invoice_id = i.id AND i.id = v_invoice.id AND i.status = 'cancelled'
             AND sp.order_id = i.order_id AND sp.invoice_group_id = i.invoice_group_id AND sp.customer_id = i.customer_id
             AND sp.invoice_type = i.invoice_type AND sp.season = i.season;
          IF EXISTS (SELECT 1 FROM invoices i LEFT JOIN split_invoice_provenance sp ON sp.invoice_id = i.id
                      WHERE i.id = v_invoice.id AND (i.status IS DISTINCT FROM 'cancelled' OR sp.total_amount_cents IS DISTINCT FROM i.total_amount_cents
                        OR sp.content_claim IS DISTINCT FROM _split_invoice_content_claim(i.id))) THEN
            RAISE EXCEPTION 'SPLIT_INVOICE_CANCEL_DELIVERY_PROVENANCE_REFRESH_FAILED';
          END IF;
          DELETE FROM split_invoice_mutation_claims c WHERE c.transaction_id = pg_current_xact_id() AND c.operation = 'cancel_order' AND c.invoice_id = v_invoice.id;
          GET DIAGNOSTICS v_claim_count = ROW_COUNT;
          IF v_claim_count IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'SPLIT_INVOICE_CANCEL_DELIVERY_CLAIM_LOST'; END IF;
        END IF;
        -- The audit row keeps the invoice's original total.
        INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, old_values, new_values, total_impact_cents, description)
        VALUES ('invoice_cancelled', 'invoice', v_invoice.id, COALESCE(v_invoice_role, 'sales_rep'),
          jsonb_build_object('status', v_invoice.status, 'total_cents', v_invoice.total_amount_cents),
          jsonb_build_object('status', 'cancelled', 'void_reason', 'Delivery cancelled'),
          -1 * COALESCE(v_invoice.total_amount_cents, 0),
          'Auto-cancelled ' || v_invoice.status || ' invoice ' || v_invoice.invoice_number || ' - delivery ' || v_delivery.delivery_number || ' cancelled and its order closed');
        v_draft_cancelled := v_draft_cancelled + 1;
      ELSIF v_invoice.status IN ('draft', 'unposted') THEN
        UPDATE invoices SET status = 'cancelled', voided_by = v_actor, void_reason = 'Auto-cancelled: delivery ' || v_delivery.delivery_number || ' cancelled', updated_at = now() WHERE id = v_invoice.id;
        IF true THEN
          -- 20270501120000: record it (money kept), so a later step of the same bulk cancel that closes the order can tell.
          INSERT INTO financial_audit_log (operation_type, entity_type, entity_id, actor_role, old_values, new_values, total_impact_cents, description)
          VALUES ('invoice_cancelled', 'invoice', v_invoice.id, COALESCE(v_invoice_role, 'sales_rep'),
            jsonb_build_object('status', v_invoice.status, 'total_cents', v_invoice.total_amount_cents, 'salesman_id', v_invoice.salesman_id),
            jsonb_build_object('status', 'cancelled', 'void_reason', 'Delivery cancelled'), 0,
            'Cancelled ' || v_invoice.status || ' invoice ' || v_invoice.invoice_number || ' - delivery ' || v_delivery.delivery_number || ' cancelled; its order stays open');
        END IF;
        v_draft_cancelled := v_draft_cancelled + 1;
      ELSIF v_invoice.status = 'posted' THEN
        FOR v_admin IN SELECT id FROM profiles WHERE role = 'admin' AND is_active = true LOOP
          INSERT INTO notifications (user_id, title, message, notification_type, related_entity_type, related_entity_id) VALUES (v_admin.id, 'Posted Invoice Needs Review', 'Delivery ' || v_delivery.delivery_number || ' cancelled but invoice ' || v_invoice.invoice_number || ' is posted.', 'invoice_review', 'invoice', v_invoice.id);
        END LOOP;
        v_posted_notified := v_posted_notified + 1;
      END IF;
    END LOOP;
  END IF;

  IF v_delivery.assigned_driver IS NOT NULL THEN
    INSERT INTO notifications (user_id, title, message, notification_type, related_entity_type, related_entity_id) VALUES (v_delivery.assigned_driver, 'Delivery Cancelled', 'Delivery ' || v_delivery.delivery_number || ' cancelled. Reason: ' || p_cancel_reason, 'delivery_update', 'delivery', p_delivery_id);
  END IF;

  INSERT INTO activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id, customer_id)
  VALUES ('delivery_cancelled', 'Delivery ' || v_delivery.delivery_number || ' cancelled. Reason: ' || p_cancel_reason || CASE WHEN v_items_restored > 0 THEN '. Restored ' || v_items_restored || ' items.' ELSE '' END, v_actor, 'delivery', p_delivery_id, v_delivery.customer_id);

  PERFORM set_config('app.admin_override', 'false', true);

  v_result := jsonb_build_object('success', true, 'delivery_id', p_delivery_id, 'items_restored', v_items_restored, 'prebooked_reincremented', v_prebooked_reincremented, 'prebooked_released', v_prebooked_released, 'paid_commissions_flagged', v_paid_commissions, 'draft_invoices_cancelled', v_draft_cancelled, 'posted_invoices_flagged', v_posted_notified);

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'cancel_delivery', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

DO $postflight$
DECLARE
  v_oid oid := to_regprocedure('public._cancel_delivery_replay_impl_20261015(uuid,text,uuid,text)');
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM 'bf62c6e16f14398c97cd4b985ae01b5f'
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_oid)
     OR (SELECT proowner FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM 'postgres'::regrole
     OR (SELECT proconfig FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
     OR has_function_privilege('anon', v_oid, 'EXECUTE') OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'CANCEL_QUICK_DELIVERY_INVOICE_POSTFLIGHT: the cancel body is not the reviewed one or has different grants';
  END IF;
END;
$postflight$;
