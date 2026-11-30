-- 20270322100000: Cancel Remaining releases only the undelivered part, and never a load a driver has out (A3).
--
-- WHY (Mason: decision 14, 22 Nov sheet, kept in the 25 Nov final plan; #crx-work 25 Nov 10:20 / 11:11 "Check A3";
--   plan: Vault Plans/2026-11-30 A3 Cancel Remaining plan.md, Taha's OK 30 Nov at its recommended answers).
--   Order of 10 gal: load 1 delivered 6 (billed, posted), the grower returns 2 (received, credited), load 2 (3 gal) is
--   Started by the driver, 1 gal is not scheduled. "I don't want the rest":
--   1. Cancel Remaining was refused for good: ORDER_HAS_RECEIVED_RETURN, or ORDER_COMMISSION_STATE_UNSAFE once any
--      commission row is cancelled (review #16). Nothing else releases the rest, so Close-Short stays blocked.
--   2. Past that, the return's credit memo (order id, no delivery id) tripped ORDER_LEVEL_INVOICE_ACTIVE.
--   3. When it did run, it cancelled every 'scheduled' OR 'in_progress' delivery: the Started load on the truck was
--      cancelled and its 3 gal released from stock and from the booking.
--
-- CHANGE (two shared bodies, so cancel_order and cancel_order_with_notice (#2680) both get it; no screen change):
--   _cancel_order_idem_impl_20260721   ORDER_HAS_RECEIVED_RETURN moves into the full-cancel branch only. A partly
--                                      delivered order with a received or credited return goes on to Cancel Remaining.
--   _close_undelivered_order_remainder_20260718
--     - ORDER_LOAD_OUT: any Started (in_progress) delivery on the order refuses the close before any write, naming the
--       load and its driver. Only 'scheduled' loads are still cancelled; the result lists them (cancelled_deliveries).
--     - A credit memo is not a whole-order invoice (invoice_type IS DISTINCT FROM 'credit_memo'); any other active
--       whole-order invoice still refuses ORDER_LEVEL_INVOICE_ACTIVE.
--     - A deleted order is not closed (ORDER_NOT_FOUND).
--     - A cancelled commission row is left exactly as it is (one still on a live payout batch refuses, as a pending one
--       does); only pending rows are re-split on the delivered profit
--       (no pending row: nothing re-split). Paid (ORDER_COMMISSIONS_PAID_VOID_BATCH_FIRST) and batched
--       (ORDER_HAS_BATCHED_COMMISSIONS) still refuse; pending rows that don't add to 100% still refuse
--       (COMMISSION_SPLIT_INVALID), now in plain words.
--
-- NOT CHANGED: what is released (ordered - delivered per line, from prebooked stock and, for a booking draw, from the
--   draw; the booking version moves through 20270319120000's trigger, so no bump here), delivered quantities,
--   completed deliveries and their invoices, returns and credit memos, full cancel, admin only, idempotency, lock
--   order (deliveries -> order -> invoices -> lines -> commissions -> quote), grants. M4's commission settle still runs
--   after, in cancel_order.
--
-- PINS: live stores _close_undelivered_order_remainder_20260718 with CRLF line ends (.gitattributes), so both bodies
--   are pinned on md5(replace(prosrc, chr(13), '')). Before the live apply, main reads the live hashes read only.
--
-- ROLLBACK (its own reviewed migration): scripts/smoke/cancel-remaining-a3-reverse.sql re-emits both bodies as
--   20260721152604 and 20260817120000 left them.

SET LOCAL lock_timeout = '5s';

-- Dropped at the end of its own statement outside a transaction, so the checks below refuse an autocommit apply.
CREATE TEMP TABLE cancel_remaining_a3_tx ON COMMIT DROP AS SELECT pg_current_xact_id()::text AS transaction_id;

DO $preflight$
BEGIN
  IF to_regclass('pg_temp.cancel_remaining_a3_tx') IS NULL THEN
    RAISE EXCEPTION 'CANCEL_REMAINING_A3_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF (SELECT transaction_id FROM pg_temp.cancel_remaining_a3_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'CANCEL_REMAINING_A3_PREFLIGHT: apply this file as one transaction';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('public._cancel_order_idem_impl_20260721(uuid,uuid,text)', 'f45063a92e0f5bedcca3d05ea74f7c01'),
        ('public._close_undelivered_order_remainder_20260718(uuid,uuid)', '33c4145d190d9c2679e588b2145426ad')
      ) AS expected(signature, body_hash)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(expected.signature)
     WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_hash
        OR p.prosecdef IS NOT TRUE
        OR ('search_path=public, pg_temp' = ANY (COALESCE(p.proconfig, ARRAY[]::text[]))) IS NOT TRUE
        OR has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
        OR has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'CANCEL_REMAINING_A3_PREFLIGHT: a body changed since this was written (or A3 is already applied)';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public._cancel_order_idem_impl_20260721(
  p_order_id uuid,
  p_performed_by uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_contract CONSTANT text := 'cancel_order_v1';
  v_existing jsonb;
  v_request jsonb;
  v_fingerprint text;
  v_result jsonb;
  v_order_status text;
  v_has_delivered_quantity boolean;
  v_has_completed_delivery boolean;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_performed_by IS NOT NULL AND p_performed_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = v_actor AND is_active = true AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  v_request := jsonb_build_object(
    'contract_version', v_contract,
    'actor_id', v_actor,
    'order_id', p_order_id
  );
  v_fingerprint := md5(v_request::text);

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public._claim_bound_lifecycle_idempotency(
      p_idempotency_key,
      'cancel_order',
      v_contract,
      v_fingerprint,
      v_request
    );
    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;
  END IF;

  -- complete_delivery locks its delivery before its parent order. Lock all
  -- deliveries deterministically first so cancellation follows the same order.
  PERFORM 1
    FROM public.deliveries
   WHERE order_id = p_order_id
   ORDER BY id
   FOR UPDATE;
  SELECT status INTO v_order_status
    FROM public.orders
   WHERE id = p_order_id
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND'; END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.order_items
     WHERE order_id = p_order_id AND COALESCE(quantity_delivered, 0) > 0
  ) INTO v_has_delivered_quantity;
  SELECT EXISTS (
    SELECT 1 FROM public.deliveries
     WHERE order_id = p_order_id AND deleted_at IS NULL AND status = 'completed'
  ) INTO v_has_completed_delivery;

  IF v_has_completed_delivery AND NOT v_has_delivered_quantity THEN
    RAISE EXCEPTION 'ORDER_DELIVERY_QUANTITY_DRIFT: completed delivery exists without delivered order-item quantity';
  END IF;

  -- The UI and state machine expose "Cancel Remaining" only for a genuinely
  -- partially fulfilled order. Keep the mature full-cancel path canonical for
  -- confirmed orders (including governed split-draft fixtures).
  -- A3: Cancel Remaining releases only the undelivered part. A received or
  -- credited return holds delivered units, which it never touches, so the return
  -- no longer blocks it.
  IF v_order_status = 'partially_fulfilled' THEN
    v_result := public._close_undelivered_order_remainder_20260718(
      p_order_id, v_actor
    );
  ELSE
    -- A full cancel must preserve received/credited return provenance. This
    -- check remains after exact idempotent replay so a completed request can
    -- still return its original response if later business state changes.
    IF EXISTS (
      SELECT 1 FROM public.returns r
       WHERE r.order_id = p_order_id
         AND r.deleted_at IS NULL
         AND r.status IN ('received', 'credited')
    ) THEN
      RAISE EXCEPTION 'ORDER_HAS_RECEIVED_RETURN';
    END IF;
    v_result := public._cancel_order_provenance_wrapper_20260719(
      p_order_id, v_actor, NULL
    ) || jsonb_build_object('mode', 'full_cancel', 'status', 'cancelled');
  END IF;

  -- The mature full-cancel implementation runs under a transaction-local
  -- admin override. Clear it before returning to the caller; the short-close
  -- helper already clears the same bracket internally.
  PERFORM set_config('app.admin_override', 'false', true);

  PERFORM public._bind_completed_lifecycle_idempotency(
    p_idempotency_key,
    'cancel_order',
    v_contract,
    v_fingerprint,
    v_request,
    v_result
  );
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._close_undelivered_order_remainder_20260718(
  p_order_id uuid,
  p_actor uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_order record;
  v_item record;
  v_draw_item record;
  v_draw_quote record;
  v_draw_fully_drawn boolean;
  v_undelivered numeric;
  v_prebooked numeric;
  v_quantity_drawn numeric;
  v_released_quantity numeric := 0;
  v_holds_released integer := 0;
  v_deliveries_cancelled integer := 0;
  v_remainders_cancelled integer := 0;
  v_commissions_recomputed integer := 0;
  v_total_profit numeric;
  v_split_total numeric;
  v_profit_cents bigint;
  v_item_snapshot jsonb;
  v_loads_out text;
  v_loads_out_count integer;
  v_cancelled_loads jsonb := '[]'::jsonb;
BEGIN
  IF p_actor IS NULL OR p_actor IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'ACTOR_MISMATCH';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = p_actor AND is_active = true AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'INSUFFICIENT_ROLE';
  END IF;

  SELECT * INTO v_order
    FROM public.orders
   WHERE id = p_order_id
   FOR UPDATE;
  -- A3: a deleted order is not closed (a detail tab kept open can still send it).
  IF NOT FOUND OR v_order.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ORDER_NOT_FOUND'; END IF;
  IF v_order.status NOT IN ('confirmed', 'partially_fulfilled') THEN
    RAISE EXCEPTION 'ORDER_REMAINDER_CLOSE_STATUS_INVALID: %', v_order.status;
  END IF;

  -- A3 (Mason, 25 Nov): never cancel a load a driver already has out. A Started
  -- (in_progress) load refuses the whole close before any write; the office
  -- completes or cancels that load first. The caller (_cancel_order_idem_impl_20260721)
  -- locks every delivery of the order before the order, so a driver cannot start
  -- a load between this check and the cancel below. Checked first, so the office
  -- hears about the truck before any other refusal.
  SELECT string_agg(
           COALESCE(d.delivery_number, 'without a number')
             || COALESCE(' with ' || NULLIF(btrim(p.full_name), ''),
                         CASE WHEN d.assigned_driver IS NOT NULL THEN ' with its assigned driver' ELSE '' END),
           ', ' ORDER BY d.delivery_number, d.id),
         count(*)
    INTO v_loads_out, v_loads_out_count
    FROM public.deliveries d
    LEFT JOIN public.profiles p ON p.id = d.assigned_driver
   WHERE d.order_id = p_order_id
     AND d.deleted_at IS NULL
     AND d.status = 'in_progress';
  IF v_loads_out_count = 1 THEN
    RAISE EXCEPTION 'ORDER_LOAD_OUT: delivery % is out. Complete it or cancel it, then Cancel Remaining', v_loads_out;
  ELSIF v_loads_out_count > 1 THEN
    RAISE EXCEPTION 'ORDER_LOAD_OUT: deliveries % are out. Complete or cancel them, then Cancel Remaining', v_loads_out;
  END IF;

  -- Lock/refuse the whole-order invoice immediately after the order and before
  -- commissions. void_invoice owns invoice -> commission; matching that order
  -- here prevents a close-vs-void deadlock while still serializing creation via
  -- the order lock held above.
  PERFORM 1
    FROM public.invoices
   WHERE order_id = p_order_id
     AND delivery_id IS NULL
     AND deleted_at IS NULL
     AND status NOT IN ('cancelled', 'voided')
   ORDER BY id
   FOR UPDATE;
  -- A3: a return's credit memo carries the order and no delivery. It credits
  -- delivered units, which this never touches, so it is not a whole-order invoice.
  IF EXISTS (
    SELECT 1 FROM public.invoices
     WHERE order_id = p_order_id
       AND delivery_id IS NULL
       AND deleted_at IS NULL
       AND status NOT IN ('cancelled', 'voided')
       AND invoice_type IS DISTINCT FROM 'credit_memo'
  ) THEN
    RAISE EXCEPTION 'ORDER_LEVEL_INVOICE_ACTIVE: cancel or void the active whole-order invoice before closing the undelivered remainder';
  END IF;

  PERFORM 1 FROM public.order_items
   WHERE order_id = p_order_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.deliveries
   WHERE order_id = p_order_id AND deleted_at IS NULL ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.commissions
   WHERE order_id = p_order_id AND deleted_at IS NULL ORDER BY id FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1 FROM public.order_items
     WHERE order_id = p_order_id AND COALESCE(quantity_delivered, 0) > 0
  ) THEN
    RAISE EXCEPTION 'ORDER_DELIVERY_QUANTITY_DRIFT: no delivered order-item quantity exists';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM public.delivery_items di
      JOIN public.deliveries d ON d.id = di.delivery_id
     WHERE d.order_id = p_order_id
       AND d.deleted_at IS NULL
       AND d.status = 'completed'
       AND (
         COALESCE(di.quantity_delivered, 0) < 0
         OR COALESCE(di.quantity_delivered, 0) > di.quantity
       )
  ) THEN
    RAISE EXCEPTION 'ORDER_DELIVERY_QUANTITY_DRIFT: completed delivery quantities must be between zero and the planned quantity';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM public.delivery_items di
      JOIN public.deliveries d ON d.id = di.delivery_id
      JOIN public.orders o ON o.id = d.order_id
      JOIN public.order_items oi ON oi.id = di.order_item_id
     WHERE d.order_id = p_order_id
       AND d.deleted_at IS NULL
       AND d.status = 'completed'
       AND (
         d.customer_id IS DISTINCT FROM o.customer_id
         OR oi.order_id IS DISTINCT FROM p_order_id
         OR oi.product_id IS DISTINCT FROM di.product_id
       )
  ) THEN
    RAISE EXCEPTION 'ORDER_DELIVERY_LINEAGE_INVALID: completed delivery customer, order item, and product must match the same order';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM public.order_items oi
      LEFT JOIN (
        SELECT di.order_item_id,
               SUM(COALESCE(di.quantity_delivered, 0)) AS completed_quantity
          FROM public.delivery_items di
          JOIN public.deliveries d ON d.id = di.delivery_id
         WHERE d.order_id = p_order_id
           AND d.deleted_at IS NULL
           AND d.status = 'completed'
         GROUP BY di.order_item_id
      ) delivered ON delivered.order_item_id = oi.id
     WHERE oi.order_id = p_order_id
       AND COALESCE(oi.quantity_delivered, 0)
             IS DISTINCT FROM COALESCE(delivered.completed_quantity, 0)
  ) THEN
    RAISE EXCEPTION 'ORDER_DELIVERY_QUANTITY_DRIFT: order-item delivered quantities do not match completed delivery-item history';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.commissions
     WHERE order_id = p_order_id AND deleted_at IS NULL AND status = 'paid'
  ) THEN
    RAISE EXCEPTION 'ORDER_COMMISSIONS_PAID_VOID_BATCH_FIRST';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM public.commissions c
      JOIN public.commission_payment_items cpi ON cpi.commission_id = c.id
      JOIN public.commission_payments cp ON cp.id = cpi.commission_payment_id
     WHERE c.order_id = p_order_id
       AND c.deleted_at IS NULL
       AND c.status IN ('pending', 'cancelled')  -- A3: a cancelled row no longer refuses below; its live batch still does
       AND cp.status <> 'voided'
  ) THEN
    RAISE EXCEPTION 'ORDER_HAS_BATCHED_COMMISSIONS';
  END IF;
  -- A3: a cancelled commission row (void and re-bill, Fix Delivery) is left
  -- exactly as it is; only pending rows are re-split below. Any other state is
  -- still unknown here and refused.
  IF EXISTS (
    SELECT 1 FROM public.commissions
     WHERE order_id = p_order_id AND deleted_at IS NULL
       AND status NOT IN ('pending', 'cancelled')
  ) THEN
    RAISE EXCEPTION 'ORDER_COMMISSION_STATE_UNSAFE';
  END IF;

  -- Booking draw-down locks the quote before inventory. Match that order here
  -- so a concurrent draw and remainder close cannot deadlock.
  IF COALESCE(v_order.booking_draw, false) AND v_order.quote_id IS NULL THEN
    RAISE EXCEPTION 'BOOKING_DRAW_QUOTE_MISSING: booking-draw order % has no source quote', p_order_id;
  END IF;
  IF COALESCE(v_order.booking_draw, false) AND v_order.quote_id IS NOT NULL THEN
    SELECT * INTO v_draw_quote
      FROM public.quotes
     WHERE id = v_order.quote_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'QUOTE_NOT_FOUND: booking-draw order % references missing quote %',
        p_order_id, v_order.quote_id;
    END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'order_item_id', oi.id,
           'product_id', oi.product_id,
           'before_total_units', oi.total_units_needed,
           'delivered_units', oi.quantity_delivered,
           'released_units', GREATEST(oi.total_units_needed - oi.quantity_delivered, 0)
         ) ORDER BY oi.id), '[]'::jsonb)
    INTO v_item_snapshot
    FROM public.order_items oi
   WHERE oi.order_id = p_order_id;

  PERFORM set_config('app.admin_override', 'true', true);

  -- A3: only loads not yet Started (a Started load refused above); the result
  -- names each one, so the office can tell its driver.
  WITH cancelled AS (
    UPDATE public.deliveries
       SET status = 'cancelled',
           cancelled_at = now(),
           cancelled_by = p_actor,
           cancel_reason = 'Undelivered remainder closed for order ' || v_order.order_number,
           updated_at = now()
     WHERE order_id = p_order_id
       AND deleted_at IS NULL
       AND status = 'scheduled'
    RETURNING id, delivery_number
  )
  SELECT count(*), COALESCE(jsonb_agg(delivery_number ORDER BY delivery_number, id), '[]'::jsonb)
    INTO v_deliveries_cancelled, v_cancelled_loads
    FROM cancelled;

  UPDATE public.delivery_remainders
     SET status = 'cancelled', updated_at = now()
   WHERE order_id = p_order_id
     AND status IN ('pending', 'scheduled');
  GET DIAGNOSTICS v_remainders_cancelled = ROW_COUNT;

  FOR v_item IN
    SELECT product_id,
           SUM(GREATEST(total_units_needed - COALESCE(quantity_delivered, 0), 0)) AS qty_undelivered
      FROM public.order_items
     WHERE order_id = p_order_id
     GROUP BY product_id
     ORDER BY product_id
  LOOP
    v_undelivered := v_item.qty_undelivered;
    IF v_undelivered <= 0 THEN CONTINUE; END IF;
    v_released_quantity := v_released_quantity + v_undelivered;

    SELECT quantity_prebooked INTO v_prebooked
      FROM public.inventory
     WHERE product_id = v_item.product_id AND location = 'Main Warehouse'
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVENTORY_PREBOOK_ROW_MISSING: product % has no Main Warehouse inventory row', v_item.product_id;
    END IF;
    IF COALESCE(v_prebooked, 0) < v_undelivered THEN
      RAISE EXCEPTION 'INVENTORY_PREBOOK_UNDERFLOW: product % has % prebooked but % undelivered units must be released',
        v_item.product_id, COALESCE(v_prebooked, 0), v_undelivered;
    END IF;
    UPDATE public.inventory
       SET quantity_prebooked = quantity_prebooked - v_undelivered,
           updated_at = now()
     WHERE product_id = v_item.product_id AND location = 'Main Warehouse';

    INSERT INTO public.inventory_transactions (
      product_id, transaction_type, quantity, to_location,
      order_id, performed_by, notes
    ) VALUES (
      v_item.product_id, 'released', v_undelivered, 'Main Warehouse',
      p_order_id, p_actor,
      'Released ' || v_undelivered || ' undelivered units — order ' ||
        v_order.order_number || ' remainder closed'
    );
  END LOOP;

  IF COALESCE(v_order.booking_draw, false) AND v_order.quote_id IS NOT NULL THEN
    FOR v_draw_item IN
      SELECT product_id,
             SUM(GREATEST(total_units_needed - COALESCE(quantity_delivered, 0), 0)) AS qty_undelivered
        FROM public.order_items
       WHERE order_id = p_order_id
       GROUP BY product_id
       ORDER BY product_id
    LOOP
      IF v_draw_item.qty_undelivered <= 0 THEN CONTINUE; END IF;
      SELECT quantity_drawn INTO v_quantity_drawn
        FROM public.quote_product_draws
       WHERE quote_id = v_order.quote_id
         AND product_id = v_draw_item.product_id
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'QUOTE_DRAW_ROW_MISSING: quote % product % has no draw row',
          v_order.quote_id, v_draw_item.product_id;
      END IF;
      IF COALESCE(v_quantity_drawn, 0) < v_draw_item.qty_undelivered THEN
        RAISE EXCEPTION 'QUOTE_DRAW_UNDERFLOW: quote % product % has % drawn but % undelivered units must be released',
          v_order.quote_id, v_draw_item.product_id,
          COALESCE(v_quantity_drawn, 0), v_draw_item.qty_undelivered;
      END IF;
      UPDATE public.quote_product_draws
         SET quantity_drawn = quantity_drawn - v_draw_item.qty_undelivered,
             updated_at = now()
       WHERE quote_id = v_order.quote_id
         AND product_id = v_draw_item.product_id;
    END LOOP;

    IF v_draw_quote.status = 'accepted' THEN
      SELECT COALESCE(bool_and(COALESCE(d.quantity_drawn, 0) >= b.booked), true)
        INTO v_draw_fully_drawn
        FROM (
          SELECT product_id, SUM(COALESCE(total_units_needed, 0)) AS booked
            FROM public.quote_items
           WHERE quote_id = v_order.quote_id
           GROUP BY product_id
        ) b
        LEFT JOIN public.quote_product_draws d
          ON d.quote_id = v_order.quote_id AND d.product_id = b.product_id
       WHERE b.booked > 0;

      IF NOT v_draw_fully_drawn THEN
        UPDATE public.quotes SET status = 'sent', updated_at = now()
         WHERE id = v_order.quote_id;
      END IF;
    END IF;
    PERFORM public._sync_planned_holds(v_order.quote_id, p_actor);
  ELSIF v_order.quote_id IS NOT NULL THEN
    UPDATE public.inventory_holds
       SET is_active = false, updated_at = now()
     WHERE source_id = v_order.quote_id AND is_active = true;
    GET DIAGNOSTICS v_holds_released = ROW_COUNT;
  END IF;

  UPDATE public.order_items
     SET total_units_needed = quantity_delivered,
         quantity_remaining = 0,
         -- CRX-MONEY-LIFECYCLE-001: scale the line's ALLOCATED total down to
         -- the delivered portion. Re-extending price x quantity here discarded
         -- the tier allocation and pushed the difference into the order header
         -- and pending commissions.
         total_price = public._allocated_cumulative_cents(id, quantity_delivered)::numeric / 100,
         profit = public._allocated_cumulative_cents(id, quantity_delivered)::numeric / 100
                  - ROUND(COALESCE(cost_per_unit, 0) * quantity_delivered, 2),
         net_margin = CASE
           WHEN price_per_unit > 0
             THEN ROUND(((price_per_unit - COALESCE(cost_per_unit, 0)) / price_per_unit) * 100, 2)
           ELSE 0
         END
   WHERE order_id = p_order_id;

  UPDATE public.orders
     SET status = 'fulfilled', updated_at = now()
   WHERE id = p_order_id;

  -- Keep the privileged trigger bypass narrowly bracketed. Leaving this GUC
  -- enabled would let later statements in the caller's transaction bypass
  -- unrelated immutability guards.
  PERFORM set_config('app.admin_override', 'false', true);

  SELECT ROUND(total_profit, 2) INTO v_total_profit
    FROM public.orders WHERE id = p_order_id;
  SELECT COALESCE(SUM(split_percentage), 0)
    INTO v_split_total
    FROM public.commissions
   WHERE order_id = p_order_id AND deleted_at IS NULL AND status = 'pending';

  IF EXISTS (
    SELECT 1 FROM public.commissions
     WHERE order_id = p_order_id AND deleted_at IS NULL AND status = 'pending'
  ) AND (
    abs(v_split_total - 100) > 0.01
    OR EXISTS (
      SELECT 1 FROM public.commissions
       WHERE order_id = p_order_id
         AND deleted_at IS NULL
         AND status = 'pending'
         AND split_percentage < 0
    )
  ) THEN
    -- A3: plain words. Shares are NOT NULL and 0-100 by constraint, so only the total can be off.
    RAISE EXCEPTION 'COMMISSION_SPLIT_INVALID: the open commission shares on order % add up to %, not 100%%. Fix the commission split, then Cancel Remaining',
      v_order.order_number, trim_scale(v_split_total) || '%';
  END IF;

  v_profit_cents := ROUND(GREATEST(COALESCE(v_total_profit, 0), 0) * 100)::bigint;
  WITH raw_allocations AS (
    SELECT c.id,
           c.split_percentage,
           (v_profit_cents::numeric * c.split_percentage / NULLIF(v_split_total, 0)) AS raw_cents
      FROM public.commissions c
     WHERE c.order_id = p_order_id
       AND c.deleted_at IS NULL
       AND c.status = 'pending'
  ), ranked AS (
    SELECT r.id,
           FLOOR(r.raw_cents)::bigint AS base_cents,
           row_number() OVER (
             ORDER BY (r.raw_cents - FLOOR(r.raw_cents)) DESC, r.id
           ) AS remainder_rank,
           SUM(FLOOR(r.raw_cents)::bigint) OVER () AS allocated_base_cents
      FROM raw_allocations r
  ), calculated AS (
    SELECT r.id,
           r.base_cents
             + CASE
                 WHEN r.remainder_rank <= v_profit_cents - r.allocated_base_cents THEN 1
                 ELSE 0
               END AS reconciled_cents
      FROM ranked r
  ), updated AS (
    UPDATE public.commissions c
       SET order_profit = COALESCE(v_total_profit, 0),
           commission_amount = calculated.reconciled_cents / 100.0
      FROM calculated
     WHERE c.id = calculated.id
     RETURNING c.id
  )
  SELECT count(*) INTO v_commissions_recomputed FROM updated;

  INSERT INTO public.financial_audit_log (
    operation_type, entity_type, entity_id, actor_role,
    old_values, new_values, total_impact_cents, description
  ) VALUES (
    'order_updated', 'order', p_order_id, 'admin',
    jsonb_build_object('status', v_order.status, 'items', v_item_snapshot),
    jsonb_build_object(
      'status', 'fulfilled',
      'released_quantity', v_released_quantity,
      'delivered_total_price', (SELECT total_price FROM public.orders WHERE id = p_order_id),
      'delivered_total_profit', v_total_profit,
      'commissions_recomputed', v_commissions_recomputed
    ),
    0,
    'Closed undelivered remainder for order ' || v_order.order_number ||
      '; delivered quantity remains fulfilled and billable'
  );

  INSERT INTO public.activity_feed (
    event_type, description, performed_by,
    related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'order_remainder_closed',
    'Closed ' || v_released_quantity || ' undelivered unit(s) on order ' ||
      v_order.order_number || '; delivered quantity remains fulfilled',
    p_actor, 'order', p_order_id, v_order.customer_id
  );

  RETURN jsonb_build_object(
    'success', true,
    'mode', 'remainder_closed',
    'status', 'fulfilled',
    'order_number', v_order.order_number,
    'released_quantity', v_released_quantity,
    'deliveries_cancelled', v_deliveries_cancelled,
    'cancelled_deliveries', v_cancelled_loads,
    'delivery_remainders_cancelled', v_remainders_cancelled,
    'holds_released', v_holds_released,
    'commissions_recomputed', v_commissions_recomputed,
    'commissions_cancelled', 0,
    'paid_commissions_flagged', 0,
    'draft_invoices_cancelled', 0,
    'posted_invoices_flagged', 0
  );
END;
$function$;

REVOKE ALL ON FUNCTION public._cancel_order_idem_impl_20260721(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._close_undelivered_order_remainder_20260718(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

DO $postflight$
BEGIN
  IF (SELECT transaction_id FROM pg_temp.cancel_remaining_a3_tx) IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'CANCEL_REMAINING_A3_POSTFLIGHT: apply this file as one transaction';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (VALUES
        ('public._cancel_order_idem_impl_20260721(uuid,uuid,text)', '37bc26f8ad5d6025f9467abdb49a40a7'),
        ('public._close_undelivered_order_remainder_20260718(uuid,uuid)', '349906f271b2083490fdf6e6ea337491')
      ) AS expected(signature, body_hash)
      LEFT JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(expected.signature)
     WHERE md5(replace(p.prosrc, chr(13), '')) IS DISTINCT FROM expected.body_hash
        OR p.prosecdef IS NOT TRUE
        OR ('search_path=public, pg_temp' = ANY (COALESCE(p.proconfig, ARRAY[]::text[]))) IS NOT TRUE
        OR has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
        OR has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'CANCEL_REMAINING_A3_POSTFLIGHT: an installed body or its security is not the reviewed one';
  END IF;
  RAISE NOTICE 'CANCEL_REMAINING_A3_POSTFLIGHT_OK';
END
$postflight$;
