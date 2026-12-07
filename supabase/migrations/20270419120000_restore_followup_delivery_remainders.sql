-- #2179 and #2273: cancelling or voiding a follow-up puts what it carried back on the Delivery Remainders queue,
-- trips are undone newest first, and scheduling sends only what fits the order line now, keeping the rest listed.
-- CREATE OR REPLACE retains the ownership and ACLs on the three existing bodies.
-- Rollback: scripts/smoke/followup-delivery-remainders-reverse.sql.

-- Both checks must run in the same transaction so a failed postflight rolls back the change.
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE followup_remainders_tx ON COMMIT DROP AS
SELECT pg_current_xact_id()::text AS transaction_id;

-- Ignore CRLF differences in SQL that was previously applied from Windows.
DO $preflight$
DECLARE
  v_fn record;
  v_broken text;
BEGIN
  IF (SELECT transaction_id FROM pg_temp.followup_remainders_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'FOLLOWUP_REMAINDERS_TRANSACTION_REQUIRED';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'FOLLOWUP_REMAINDERS_PREFLIGHT: apply under READ COMMITTED so the chain check sees what the lock waited for';
  END IF;
  -- Newest first (Mason 2026-11-22) follows remainder links. Hold remainder writers until commit, and refuse while a
  -- live follow-up has lost its link (the old void deleted it), since the walk could not see that trip.
  -- Deliveries first: wait for any in-flight cancel or void (they hold delivery rows) before reading the links.
  LOCK TABLE public.deliveries IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.delivery_remainders IN SHARE ROW EXCLUSIVE MODE;
  -- A follow-up is one the scheduler wrote: only it records the creation entry below (notes are free text).
  v_broken := (
       SELECT string_agg(coalesce(nullif(btrim(g.delivery_number), ''), g.id::text), ', ') FROM public.deliveries g
        WHERE g.status NOT IN ('cancelled', 'voided') AND g.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM public.activity_feed a
                       WHERE a.event_type = 'delivery_created' AND a.related_entity_type = 'delivery'
                         AND a.related_entity_id = g.id AND a.description LIKE 'Follow-up delivery % created from %')
          AND NOT EXISTS (SELECT 1 FROM public.delivery_remainders dr WHERE dr.followup_delivery_id = g.id));
  IF v_broken IS NOT NULL THEN
    RAISE EXCEPTION 'FOLLOWUP_REMAINDERS_BROKEN_CHAIN: live follow-up deliveries with no remainder link: %; reconcile them before applying', v_broken;
  END IF;
  IF to_regprocedure('public._followup_reversal_quantities(uuid,uuid,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'FOLLOWUP_REMAINDERS_PREFLIGHT: unexpected reversal helper';
  END IF;
  FOR v_fn IN
    SELECT e.signature, e.body_md5, e.is_definer, p.*
    FROM (VALUES
        ('public._cancel_delivery_replay_impl_20261015(uuid,text,uuid,text)', 'da607864b6989e67b16c369a9983c6fe', true),
        ('public._void_delivery_replay_impl_20261015(uuid,text,uuid,text)', '54809f64a1f7361a495e368585cd501a', true),
        ('public._create_followup_delivery_replay_impl_20261015(uuid,date,uuid,text)', '286023631494a108ad1ecadec3011bff', true)
    ) AS e(signature, body_md5, is_definer)
    LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.signature)
  LOOP
    IF md5(replace(v_fn.prosrc, chr(13), '')) IS DISTINCT FROM v_fn.body_md5
       OR v_fn.proowner IS DISTINCT FROM 'postgres'::regrole
       OR v_fn.prosecdef IS DISTINCT FROM v_fn.is_definer
       OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR has_function_privilege('anon', v_fn.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn.oid, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'FOLLOWUP_REMAINDERS_PREFLIGHT: % differs from its reviewed body or security contract', v_fn.signature;
    END IF;
  END LOOP;
END;
$preflight$;

-- Quantities to put back on the queue for the rows this follow-up carried (Mason 2026-12-06: when unsure whether a
-- short item is still owed, keep it listed; scheduling re-checks and never sends more than was ordered).
-- Each linked row gets its own quantity back; the oldest row on a line also gets any amount an Edit Delivery added
-- to the load. Other pending rows are never touched. Only a certainly dead row (order closed or deleted, or the
-- line's product changed) gets 0, which the callers record as cancelled with its link kept.
CREATE FUNCTION public._followup_reversal_quantities(
  p_delivery_id uuid,
  p_order_id uuid,
  p_remainder_status text
) RETURNS TABLE (remainder_id uuid, restored_quantity numeric)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
  WITH linked AS (
    SELECT dr.id, dr.order_item_id, dr.product_id, dr.quantity_remaining,
      row_number() OVER (PARTITION BY dr.order_item_id ORDER BY dr.created_at, dr.id) AS rn,
      sum(dr.quantity_remaining) OVER (PARTITION BY dr.order_item_id) AS linked_total
    FROM public.delivery_remainders dr
    WHERE dr.order_id = p_order_id
      AND dr.followup_delivery_id = p_delivery_id
      AND dr.status = p_remainder_status
  ), planned AS (
    SELECT di.order_item_id, sum(di.quantity) AS quantity
    FROM public.delivery_items di
    WHERE di.delivery_id = p_delivery_id
    GROUP BY di.order_item_id
  ), restored AS (
    SELECT l.id,
      CASE WHEN oi.id IS NULL OR l.product_id IS DISTINCT FROM oi.product_id
             OR o.deleted_at IS NOT NULL OR o.status IN ('cancelled', 'voided') THEN 0
           ELSE l.quantity_remaining
             + CASE WHEN l.rn = 1 THEN GREATEST(COALESCE(p.quantity, 0) - l.linked_total, 0) ELSE 0 END
      END AS quantity
    FROM linked l
    LEFT JOIN public.order_items oi ON oi.id = l.order_item_id AND oi.order_id = p_order_id
    LEFT JOIN public.orders o ON o.id = p_order_id
    LEFT JOIN planned p ON p.order_item_id = l.order_item_id
  )
  SELECT id, GREATEST(quantity, 0) FROM restored;
$function$;
ALTER FUNCTION public._followup_reversal_quantities(uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._followup_reversal_quantities(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- Latest cancel body: 20270126110000_inventory_cleanup_ki161_163_150.sql.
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
    -- U2 (Codex P1): scope the invoice reversal to THIS delivery's own invoice or an
    -- order-level one (delivery_id IS NULL) — NEVER a sibling delivery's invoice. Was
    -- an unscoped per-order loop, which with per-delivery invoices would auto-cancel a
    -- sibling's draft/unposted invoice and raise a false posted-invoice review alert.
    FOR v_invoice IN SELECT * FROM invoices WHERE order_id = v_delivery.order_id AND status IN ('draft', 'posted', 'unposted') AND invoice_type <> 'credit_memo' AND deleted_at IS NULL AND (delivery_id = p_delivery_id OR delivery_id IS NULL)
      -- Lock each invoice so a concurrent post cannot slip between this read and the cancel below.
      ORDER BY id FOR UPDATE
    LOOP
      IF v_invoice.status IN ('draft', 'unposted') THEN
        UPDATE invoices SET status = 'cancelled', voided_by = v_actor, void_reason = 'Auto-cancelled: delivery ' || v_delivery.delivery_number || ' cancelled', updated_at = now() WHERE id = v_invoice.id;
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

-- Latest void body: 20261107120000_void_delivery_respects_voided_and_cancelled_orders.sql.
CREATE OR REPLACE FUNCTION public._void_delivery_replay_impl_20261015(p_delivery_id uuid, p_reason text, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor         uuid;
  v_delivery      record;
  v_item          record;
  v_posted_invoices_exist boolean := false;
  v_list_removed  integer := 0;
  v_order_confirmed boolean;
  v_order_fulfilled boolean;
  v_new_order_status text;
  v_order_status  text;
  v_closed_period record;
  v_effective_completion_date date;
  v_admin record;
  -- DELTA-IDEM BEGIN (#11 nightly-debug: canonical idempotency — cache/replay the rich result)
  v_existing jsonb;
  v_result jsonb;
  -- DELTA-IDEM END
  v_newer_followups text;
BEGIN
  -- Strict actor pattern (codex audit F1)
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;

  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Admin access required to void a completed delivery';
  END IF;

  IF p_reason IS NULL OR trim(p_reason) = '' THEN
    RAISE EXCEPTION 'Reason is required to void a delivery';
  END IF;

  -- DELTA-IDEM BEGIN (#11: canonical check — replay the cached rich payload, not a bare marker)
  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'void_delivery');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;
  -- DELTA-IDEM END

  SELECT * INTO v_delivery
  FROM deliveries
  WHERE id = p_delivery_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery not found: %', p_delivery_id;
  END IF;
  IF v_delivery.status != 'completed' THEN
    RAISE EXCEPTION 'Only completed deliveries can be voided (current status: %)', v_delivery.status;
  END IF;

  -- create_return and receive_return lock the parent order before they create
  -- or receive a return. Keep the established delivery -> order hierarchy used
  -- by completion, but never WAIT for the order while holding the delivery:
  -- waiting would oppose receive_return's return -> order -> delivery chain.
  -- Fail fast instead; the caller can retry after the concurrent lifecycle
  -- operation commits, at which point the active-return predicate below sees
  -- the fresh reservation and rejects the reversal.
  IF v_delivery.order_id IS NOT NULL THEN
    BEGIN
      SELECT status INTO v_order_status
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

  -- KI-102 (20261107120000): void_order already put this delivery's stock back; voiding it again would restore
  -- the same stock twice and reopen the voided order.
  IF v_order_status = 'voided' THEN
    RAISE EXCEPTION 'ORDER_VOIDED_DELIVERY_LOCKED: delivery % belongs to a voided order; its stock was already restored by the order void',
      v_delivery.delivery_number;
  END IF;

  -- Any active return reserves this delivery lineage until the return is
  -- rejected or cancelled. Reversing the delivery under a requested/approved
  -- return would let a later receipt add stock after the delivery already put
  -- the same stock back. Received/credited returns have already added it.
  -- Source-free legacy lines are conservatively order-wide; order-linked lines
  -- block only deliveries sharing that order line.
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

  -- A void reverses the completed delivery's accounting event, so period
  -- detection must use the actual Chicago completion business date rather
  -- than the schedule date. Keep the schedule date only as a legacy fallback.
  v_effective_completion_date := COALESCE(
    (v_delivery.completed_at AT TIME ZONE 'America/Chicago')::date,
    v_delivery.scheduled_date
  );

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
        ' voided for completion date ' || v_effective_completion_date::text ||
        ' which falls in CLOSED accounting period ' ||
        v_closed_period.period_start::text || ' to ' ||
        v_closed_period.period_end::text || '. Reason: ' || p_reason ||
        '. Operation proceeded; verify with finance.',
      v_actor, 'delivery', p_delivery_id, v_delivery.customer_id
    );

    FOR v_admin IN SELECT id FROM profiles WHERE role = 'admin' AND is_active = true
    LOOP
      INSERT INTO notifications (
        user_id, title, message, notification_type,
        related_entity_type, related_entity_id
      ) VALUES (
        v_admin.id,
        'Backdated Delivery Void',
        'Delivery ' || v_delivery.delivery_number ||
          ' was voided for completion date ' || v_effective_completion_date::text ||
          ' — that date is inside a CLOSED accounting period (' ||
          v_closed_period.period_start::text || ' to ' ||
          v_closed_period.period_end::text || '). Inventory was restored and ' ||
          'draft invoices were auto-cancelled. Verify the financial impact.',
        'period_warning', 'delivery', p_delivery_id
      );
    END LOOP;
  END IF;

  PERFORM set_config('app.admin_override', 'true', true);

  FOR v_item IN
    SELECT di.*, p.product_name
    FROM delivery_items di
    JOIN products p ON p.id = di.product_id
    WHERE di.delivery_id = p_delivery_id
      AND di.quantity_delivered > 0
  LOOP
    UPDATE inventory SET
      quantity_available = quantity_available + v_item.quantity_delivered,
      -- KI-94 (20261106230000): put back what completion took from the reservation, not the whole delivered
      -- quantity. A line completed before 20261106230000 has no record (NULL) and keeps the old restore.
      -- KI-101 (20261107120000): a cancelled order already released its reservation and nobody will deliver it,
      -- so the goods go back on the shelf but the reservation is not put back.
      quantity_prebooked = quantity_prebooked + CASE WHEN v_order_status = 'cancelled' THEN 0
        ELSE COALESCE(v_item.quantity_prebooked_released, v_item.quantity_delivered) END,
      updated_at = now()
    WHERE product_id = v_item.product_id AND location = 'Main Warehouse';
    -- Completion always takes stock from this row; never record a restore that changed nothing.
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVENTORY_ROW_MISSING: no Main Warehouse stock row for %', v_item.product_name;
    END IF;

    INSERT INTO inventory_transactions (
      product_id, transaction_type, quantity, from_location,
      order_id, delivery_id, performed_by, notes, requires_review
    ) VALUES (
      v_item.product_id, 'void_delivery_reversal', v_item.quantity_delivered, 'Main Warehouse',
      v_delivery.order_id, p_delivery_id, v_actor,
      'Delivery ' || v_delivery.delivery_number || ' voided: ' || p_reason
        || CASE WHEN v_order_status = 'cancelled'
             THEN ' (available restored; reservation not restored: the order is cancelled)'
             ELSE ' (available restored; reservation restored: '
               || COALESCE(v_item.quantity_prebooked_released, v_item.quantity_delivered) || ')'
               -- KI-94 follow-up (20261106233000): a line completed before 20261106230000 has no record of what completion
               -- took from the reservation, so the restore above may be too high; flag the row for the office to check.
               || CASE WHEN v_item.quantity_prebooked_released IS NULL
                    THEN ' [completed before the KI-94 fix: reserved stock may now be too high, check it]' ELSE '' END
           END,
      v_item.quantity_prebooked_released IS NULL AND v_order_status IS DISTINCT FROM 'cancelled'
    );

    -- KI-101: a cancelled order's lines keep nothing left to deliver (a full cancel zeroes quantity_remaining; a void never raises it).
    UPDATE order_items SET
      quantity_delivered = GREATEST(quantity_delivered - v_item.quantity_delivered, 0),
      quantity_remaining = quantity_remaining
        + CASE WHEN v_order_status = 'cancelled' THEN 0 ELSE v_item.quantity_delivered END
    WHERE id = v_item.order_item_id;
  END LOOP;

  -- Mason 2026-12-06 (option A, keep and warn): voiding a follow-up never loses its Delivery Remainders items.
  -- Mason 2026-12-07 (Sol round 6 finding 3): the void lists this trip's whole planned amount again (below), which
  -- already holds what this trip left undelivered, so that part of its own items is dropped, oldest rows first;
  -- only the rest (added by a cancelled newer trip) moves to the trip before it. Scheduling still re-checks the
  -- order line. A closed order's items are dead and are deleted below as before.
  WITH src AS (
    SELECT dr.original_delivery_id FROM public.delivery_remainders dr
     WHERE dr.followup_delivery_id = p_delivery_id AND dr.order_id = v_delivery.order_id
       AND dr.status = 'fulfilled'
       AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = v_delivery.order_id AND o.deleted_at IS NULL
                     AND o.status NOT IN ('cancelled', 'voided'))
     ORDER BY dr.created_at, dr.id LIMIT 1
  ), short AS (
    SELECT di.order_item_id, sum(GREATEST(di.quantity - COALESCE(di.quantity_delivered, 0), 0)) AS quantity
      FROM public.delivery_items di WHERE di.delivery_id = p_delivery_id GROUP BY di.order_item_id
  ), own AS (
    SELECT c.id, c.quantity_remaining - LEAST(c.quantity_remaining, GREATEST(COALESCE(s.quantity, 0)
             - (sum(c.quantity_remaining) OVER w - c.quantity_remaining), 0)) AS keep
      FROM public.delivery_remainders c LEFT JOIN short s ON s.order_item_id = c.order_item_id
     WHERE c.original_delivery_id = p_delivery_id AND c.order_id = v_delivery.order_id AND c.status = 'pending'
    WINDOW w AS (PARTITION BY c.order_item_id ORDER BY c.created_at, c.id)
  ), dropped AS (
    DELETE FROM public.delivery_remainders d USING own, src WHERE d.id = own.id AND own.keep <= 0
  )
  UPDATE public.delivery_remainders c
     SET original_delivery_id = src.original_delivery_id, quantity_remaining = own.keep, updated_at = now()
    FROM own, src
   WHERE c.id = own.id AND own.keep > 0;

  -- A linked successor keeps its link for reversal. Voiding a first trip keeps the legacy deletion of its
  -- items (the whole trip is undone); the activity entry below warns when the order still owes them.
  WITH gone AS (
    DELETE FROM delivery_remainders child
     WHERE child.original_delivery_id = p_delivery_id
       AND (
         child.status = 'pending' OR child.followup_delivery_id IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM delivery_remainders parent
            WHERE parent.followup_delivery_id = p_delivery_id
              AND parent.order_id = v_delivery.order_id
              AND parent.status = 'fulfilled'
         )
       )
    RETURNING child.status
  )
  SELECT count(*) FILTER (WHERE gone.status = 'pending') INTO v_list_removed FROM gone
   WHERE EXISTS (SELECT 1 FROM public.orders o WHERE o.id = v_delivery.order_id AND o.deleted_at IS NULL
                   AND o.status NOT IN ('cancelled', 'voided'));

  SELECT NOT EXISTS (
    SELECT 1 FROM order_items
    WHERE order_id = v_delivery.order_id AND quantity_remaining > 0
  ) INTO v_order_fulfilled;

  SELECT NOT EXISTS (
    SELECT 1 FROM order_items
    WHERE order_id = v_delivery.order_id AND quantity_remaining < total_units_needed
  ) INTO v_order_confirmed;

  v_new_order_status :=
    CASE
      -- KI-101 (20261107120000): voiding a delivery never reopens a cancelled order.
      WHEN v_order_status = 'cancelled' THEN 'cancelled'
      WHEN v_order_fulfilled  THEN 'fulfilled'
      WHEN v_order_confirmed  THEN 'confirmed'
      ELSE 'partially_fulfilled'
    END;

  UPDATE orders SET
    status = v_new_order_status,
    updated_at = now()
  WHERE id = v_delivery.order_id;

  -- U2 (Codex P1): scope the auto-cancel to THIS delivery's own draft invoice or an
  -- order-level one (delivery_id IS NULL) — was per-order, which would cancel a
  -- SIBLING delivery's draft invoice on void of this delivery.
  UPDATE invoices SET
    status      = 'cancelled',
    void_reason = 'Auto-cancelled: delivery ' || v_delivery.delivery_number || ' was voided by admin',
    updated_at  = now()
  WHERE order_id = v_delivery.order_id AND status = 'draft'
    AND invoice_type <> 'credit_memo'
    AND deleted_at IS NULL
    AND (delivery_id = p_delivery_id OR delivery_id IS NULL);

  -- U2 (Codex P1): read-only "posted invoice needs review" flag — scope it the same
  -- way so a SIBLING delivery's posted invoice (untouched by this void) no longer
  -- raises a false manual-review warning. No guard/blocking behaviour hangs off this
  -- flag, so scoping cannot loosen a safety check.
  SELECT EXISTS (
    SELECT 1 FROM invoices
    WHERE order_id = v_delivery.order_id AND status = 'posted'
      AND invoice_type <> 'credit_memo'
      AND deleted_at IS NULL
      AND (delivery_id = p_delivery_id OR delivery_id IS NULL)
  ) INTO v_posted_invoices_exist;

  UPDATE deliveries SET
    status     = 'voided',
    updated_at = now()
  WHERE id = p_delivery_id;

  -- F05 and ordinary schedulers lock these same order lines before using their capacity.
  BEGIN
    PERFORM 1 FROM public.order_items oi
     WHERE oi.order_id = v_delivery.order_id
       AND oi.id IN (
         SELECT dr.order_item_id FROM public.delivery_remainders dr
          WHERE dr.order_id = v_delivery.order_id AND dr.followup_delivery_id = p_delivery_id
            AND dr.status = 'fulfilled'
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
                           AND dr.status = 'fulfilled' ORDER BY dr.created_at, dr.id LIMIT 1) src
   WHERE di.delivery_id = p_delivery_id
     AND NOT EXISTS (SELECT 1 FROM public.delivery_remainders dr
                      WHERE dr.followup_delivery_id = p_delivery_id AND dr.order_id = v_delivery.order_id
                        AND dr.status = 'fulfilled' AND dr.order_item_id = di.order_item_id)
   GROUP BY src.original_delivery_id, di.order_item_id, di.product_id
  HAVING sum(di.quantity) > 0;

  UPDATE public.delivery_remainders dr
     SET status = CASE WHEN q.restored_quantity > 0 THEN 'pending' ELSE 'cancelled' END,
         quantity_remaining = CASE WHEN q.restored_quantity > 0 THEN q.restored_quantity ELSE dr.quantity_remaining END,
         followup_delivery_id = CASE WHEN q.restored_quantity > 0 THEN NULL ELSE dr.followup_delivery_id END,
         updated_at = now()
    FROM public._followup_reversal_quantities(p_delivery_id, v_delivery.order_id, 'fulfilled') q
   WHERE dr.id = q.remainder_id
     AND dr.followup_delivery_id = p_delivery_id AND dr.status = 'fulfilled';

  INSERT INTO financial_audit_log (
    operation_type, entity_type, entity_id, actor_user_id, actor_role,
    old_values, new_values, description
  ) VALUES (
    'delivery_voided', 'delivery', p_delivery_id, v_actor,
    (SELECT role FROM profiles WHERE id = v_actor),
    jsonb_build_object('status', 'completed'),
    jsonb_build_object('status', 'voided', 'order_status', v_new_order_status),
    'Delivery ' || v_delivery.delivery_number || ' voided: ' || p_reason
  );

  INSERT INTO activity_feed (
    event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'delivery_voided',
    'Delivery ' || v_delivery.delivery_number || ' voided: ' || p_reason
      || CASE WHEN v_list_removed > 0 THEN '. ' || v_list_removed
           || ' item(s) left Delivery Remainders; the order still owes them, schedule from the order.' ELSE '' END,
    v_actor, 'delivery', p_delivery_id, v_delivery.customer_id
  );

  -- DELTA-IDEM BEGIN (#11: build the rich result first, then cache it via the canonical helper + replay it)
  v_result := jsonb_build_object(
    'success',                true,
    'delivery_id',            p_delivery_id,
    'delivery_number',        v_delivery.delivery_number,
    'new_order_status',       v_new_order_status,
    'posted_invoices_exist',  v_posted_invoices_exist
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'void_delivery', v_result);
  END IF;

  PERFORM set_config('app.admin_override', 'false', true);

  RETURN v_result;
  -- DELTA-IDEM END
END;
$function$;

-- Latest schedule body: 20261204100000_ki18_batch1_chicago_today.sql.
CREATE OR REPLACE FUNCTION public._create_followup_delivery_replay_impl_20261015(p_original_delivery_id uuid, p_scheduled_date date DEFAULT NULL::date, p_performed_by uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid;
  v_original record;
  v_rem record;
  v_order_status text;
  v_order_deleted_at timestamptz;
  v_owed numeric;
  v_quantity numeric;
  v_new_del_id uuid;
  v_del_number text;
  v_item_count integer := 0;
  v_existing jsonb;
  v_result jsonb;
BEGIN
  v_actor := auth.uid();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := check_idempotency(p_idempotency_key, 'create_followup_delivery');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_original
  FROM deliveries
  WHERE id = p_original_delivery_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'DELIVERY_NOT_FOUND'; END IF;

  -- Reversals also hold the order after the delivery. Do not wait while
  -- holding the source delivery, since an order operation may need that lock.
  BEGIN
    SELECT o.status, o.deleted_at INTO v_order_status, v_order_deleted_at
      FROM public.orders o WHERE o.id = v_original.order_id
      FOR UPDATE NOWAIT;
    IF NOT FOUND OR v_order_deleted_at IS NOT NULL OR v_order_status IN ('cancelled', 'voided') THEN
      RAISE EXCEPTION 'NO_PENDING_REMAINDERS';
    END IF;

    PERFORM 1
      FROM public.order_items oi
     WHERE oi.order_id = v_original.order_id
       AND EXISTS (
         SELECT 1 FROM public.delivery_remainders dr
          WHERE dr.original_delivery_id = p_original_delivery_id
            AND dr.order_id = oi.order_id
            AND dr.order_item_id = oi.id
            AND dr.status = 'pending'
       )
     ORDER BY oi.id
     FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'DELIVERY_ORDER_BUSY_RETRY';
  END;

  FOR v_rem IN
    SELECT dr.*, oi.id AS line_id, oi.quantity_remaining AS order_remaining, oi.total_units_needed, oi.quantity_delivered
      FROM public.delivery_remainders dr
      LEFT JOIN public.order_items oi
        ON oi.id = dr.order_item_id AND oi.order_id = dr.order_id AND oi.product_id = dr.product_id
     WHERE dr.original_delivery_id = p_original_delivery_id
       AND dr.order_id = v_original.order_id
       AND dr.status = 'pending'
     ORDER BY dr.order_item_id, dr.id
     FOR UPDATE OF dr
  LOOP
    -- Use a fresh open-load total each time. An earlier row in this same
    -- follow-up can already have used some of this order line's capacity.
    -- Only a certainly dead row leaves the queue here: its line's product changed.
    IF v_rem.line_id IS NULL THEN
      UPDATE public.delivery_remainders SET status = 'cancelled', updated_at = now()
      WHERE id = v_rem.id;
      CONTINUE;
    END IF;

    v_owed := LEAST(COALESCE(v_rem.order_remaining, 0),
      COALESCE(v_rem.total_units_needed, 0) - COALESCE(v_rem.quantity_delivered, 0));
    v_quantity := LEAST(v_rem.quantity_remaining,
      v_owed - public._order_line_committed(v_rem.order_item_id, NULL, NULL));
    IF v_quantity < 0.01 THEN
      -- Mason 2026-12-06: keep it listed. An open load may be cancelled or a delivery voided, making it owed again.
      CONTINUE;
    END IF;

    IF v_new_del_id IS NULL THEN
      SELECT next_delivery_number() INTO v_del_number;

      INSERT INTO deliveries (
        delivery_number, order_id, customer_id, delivery_address_id,
        assigned_driver, scheduled_date, scheduled_time, delivery_notes,
        status, priority, created_by
      ) VALUES (
        v_del_number,
        v_original.order_id,
        v_original.customer_id,
        v_original.delivery_address_id,
        v_original.assigned_driver,
        COALESCE(p_scheduled_date, (now() AT TIME ZONE 'America/Chicago')::date + interval '1 day'),
        v_original.scheduled_time,
        'Follow-up for ' || v_original.delivery_number,
        'scheduled',
        v_original.priority,
        v_actor
      )
      RETURNING id INTO v_new_del_id;
    END IF;

    -- There is one delivery item per order line, even when several rows claim it.
    UPDATE public.delivery_items SET quantity = quantity + v_quantity
    WHERE delivery_id = v_new_del_id AND order_item_id = v_rem.order_item_id;
    IF NOT FOUND THEN
      INSERT INTO delivery_items (
        delivery_id, order_item_id, product_id, quantity, unit_size
      ) VALUES (
        v_new_del_id,
        v_rem.order_item_id,
        v_rem.product_id,
        v_quantity,
        v_rem.unit_size
      );
      v_item_count := v_item_count + 1;
    END IF;

    -- The part that does not fit now stays in the queue (Mason 2026-12-06: keep it listed when unsure).
    IF v_rem.quantity_remaining - v_quantity > 0 THEN
      INSERT INTO public.delivery_remainders (original_delivery_id, order_id, order_item_id, customer_id, product_id,
        quantity_remaining, unit_size, status, notes, created_at, reminder_sent_at, escalation_sent_at)
      VALUES (v_rem.original_delivery_id, v_rem.order_id, v_rem.order_item_id, v_rem.customer_id, v_rem.product_id,
        v_rem.quantity_remaining - v_quantity, v_rem.unit_size, 'pending', v_rem.notes, v_rem.created_at,
        v_rem.reminder_sent_at, v_rem.escalation_sent_at);
    END IF;

    UPDATE delivery_remainders SET
      status = 'scheduled',
      quantity_remaining = v_quantity,
      followup_delivery_id = v_new_del_id,
      updated_at = now()
    WHERE id = v_rem.id;
  END LOOP;

  -- With no delivery, keep the existing RPC error. This also rolls back queue edits.
  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'NO_PENDING_REMAINDERS';
  END IF;

  INSERT INTO activity_feed (
    event_type, description, performed_by,
    related_entity_type,
    related_entity_id,
    customer_id
  ) VALUES (
    'delivery_created',
    'Follow-up delivery ' || v_del_number || ' created from ' || v_original.delivery_number || ' remainders (' || v_item_count || ' items)',
    v_actor, 'delivery', v_new_del_id, v_original.customer_id
  );

  IF v_original.assigned_driver IS NOT NULL THEN
    INSERT INTO notifications (
      user_id,
      title,
      message,
      notification_type,
      related_entity_type,
      related_entity_id
    )
    VALUES (
      v_original.assigned_driver,
      'Follow-up Delivery Scheduled',
      'Follow-up delivery ' || v_del_number || ' created for remaining items from ' || v_original.delivery_number || '.',
      'delivery_update', 'delivery', v_new_del_id
    );
  END IF;

  v_result := jsonb_build_object(
    'status', 'created',
    'delivery_id', v_new_del_id,
    'delivery_number', v_del_number,
    'item_count', v_item_count
  );

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM save_idempotency(p_idempotency_key, 'create_followup_delivery', v_result);
  END IF;

  RETURN v_result;
END;
$function$;

DO $postflight$
DECLARE
  v_fn record;
BEGIN
  IF (SELECT transaction_id FROM pg_temp.followup_remainders_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'FOLLOWUP_REMAINDERS_TRANSACTION_REQUIRED';
  END IF;
  FOR v_fn IN
    SELECT e.signature, e.body_md5, e.is_definer, p.*
    FROM (VALUES
        ('public._cancel_delivery_replay_impl_20261015(uuid,text,uuid,text)', '837db9eafbea4f5e10ecf5f194afe79a', true),
        ('public._void_delivery_replay_impl_20261015(uuid,text,uuid,text)', '5e933902550584e9e5323839cd2bc5f5', true),
        ('public._create_followup_delivery_replay_impl_20261015(uuid,date,uuid,text)', 'f855d0af02d8e32438d28f100b565837', true),
        ('public._followup_reversal_quantities(uuid,uuid,text)', '70d3454cc1bd0ea34353e4771c042990', false)
    ) AS e(signature, body_md5, is_definer)
    LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(e.signature)
  LOOP
    IF md5(replace(v_fn.prosrc, chr(13), '')) IS DISTINCT FROM v_fn.body_md5
       OR v_fn.proowner IS DISTINCT FROM 'postgres'::regrole
       OR v_fn.prosecdef IS DISTINCT FROM v_fn.is_definer
       OR v_fn.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
       OR has_function_privilege('anon', v_fn.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn.oid, 'EXECUTE')
       OR has_function_privilege('service_role', v_fn.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'FOLLOWUP_REMAINDERS_POSTFLIGHT: % differs from its reviewed body or security contract', v_fn.signature;
    END IF;
  END LOOP;
END;
$postflight$;
