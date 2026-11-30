-- REVERSE of 20270317200000_bill_rest_minus_returns.sql (X9). Its own reviewed migration if ever needed; proved by
-- scripts/smoke/prove-bill-rest-minus-returns-real-schema.mjs (the bodies and the view come back byte for byte).
-- Re-emits #2763's view and the three A2 bodies exactly, then drops the three X9 helpers. Returns priced while X9 was
-- live keep their parts and cents; A2 prices a line with fewer parts than units again from the posted lines at receive.
-- Run as one transaction (psql -1).

SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF to_regprocedure('public._return_unbilled_first_20270317(uuid,uuid,uuid)') IS NULL
     OR position('returned_qty' in pg_get_viewdef('public.delivery_billing_remainders'::regclass)) = 0 THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_REVERSE_DRIFT: X9 is not installed';
  END IF;
END
$guard$;

CREATE OR REPLACE VIEW public.delivery_billing_remainders WITH (security_invoker = true) AS
WITH delivered AS (
  SELECT d.id AS delivery_id, d.order_id, d.completed_at, di.order_item_id, di.product_id,
         sum(round(COALESCE(di.quantity_delivered, 0), 4)) AS delivered_qty
    FROM public.deliveries d
    JOIN public.delivery_items di ON di.delivery_id = d.id
   WHERE d.status = 'completed' AND d.deleted_at IS NULL
     AND d.order_id IS NOT NULL AND di.order_item_id IS NOT NULL
   GROUP BY d.id, d.order_id, d.completed_at, di.order_item_id, di.product_id
), sale_lines AS (
  SELECT i.id AS invoice_id, i.order_id, i.delivery_id, ii.order_item_id,
         COALESCE(ii.product_id, oi.product_id) AS product_id, ii.quantity, ii.extended_cents
    FROM public.invoice_items ii
    JOIN public.invoices i ON i.id = ii.invoice_id
    LEFT JOIN public.order_items oi ON oi.id = ii.order_item_id
   WHERE i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL
     AND i.status NOT IN ('voided', 'cancelled') AND i.order_id IS NOT NULL
     AND ii.charge_type IS NULL AND COALESCE(ii.product_id, oi.product_id) IS NOT NULL
), pools AS (
  SELECT s.order_id, s.delivery_id, s.order_item_id, s.product_id, sum(s.quantity) AS qty
    FROM sale_lines s GROUP BY s.order_id, s.delivery_id, s.order_item_id, s.product_id
), step1 AS (
  SELECT dl.*, LEAST(dl.delivered_qty, COALESCE((SELECT sum(p.qty) FROM pools p
           WHERE p.delivery_id = dl.delivery_id AND p.order_item_id = dl.order_item_id AND p.product_id = dl.product_id), 0)) AS b1
    FROM delivered dl
), step2 AS (
  SELECT s.*, LEAST(s.delivered_qty - s.b1, GREATEST(COALESCE((SELECT sum(p.qty) FROM pools p
           WHERE p.delivery_id = s.delivery_id AND p.order_item_id IS NULL AND p.product_id = s.product_id), 0)
         - COALESCE(sum(s.delivered_qty - s.b1) OVER (PARTITION BY s.delivery_id, s.product_id ORDER BY s.order_item_id
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS b2
    FROM step1 s
), step3 AS (
  SELECT s.*, LEAST(s.delivered_qty - s.b1 - s.b2, GREATEST(COALESCE((SELECT sum(p.qty) FROM pools p
           WHERE p.delivery_id IS NULL AND p.order_id = s.order_id AND p.order_item_id = s.order_item_id AND p.product_id = s.product_id), 0)
         - COALESCE(sum(s.delivered_qty - s.b1 - s.b2) OVER (PARTITION BY s.order_id, s.order_item_id, s.product_id
             ORDER BY s.completed_at, s.delivery_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS b3
    FROM step2 s
), step4 AS (
  SELECT s.*, LEAST(s.delivered_qty - s.b1 - s.b2 - s.b3, GREATEST(COALESCE((SELECT sum(p.qty) FROM pools p
           WHERE p.delivery_id IS NULL AND p.order_id = s.order_id AND p.order_item_id IS NULL AND p.product_id = s.product_id), 0)
         - COALESCE(sum(s.delivered_qty - s.b1 - s.b2 - s.b3) OVER (PARTITION BY s.order_id, s.product_id
             ORDER BY s.completed_at, s.delivery_id, s.order_item_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS b4
    FROM step3 s
), covered AS (
  SELECT s.delivery_id, s.order_id, s.order_item_id, s.product_id, s.delivered_qty,
         s.b1 + s.b2 + s.b3 + s.b4 AS billed_qty,
         sum(s.b1 + s.b2 + s.b3 + s.b4) OVER (PARTITION BY s.order_item_id) AS line_billed_qty,
         -- BILL_REST_ORDER_ROUNDING: this line and product's unbilled units on the order through this row
         sum(s.delivered_qty - s.b1 - s.b2 - s.b3 - s.b4) OVER (PARTITION BY s.order_item_id, s.product_id
             ORDER BY s.completed_at, s.delivery_id ROWS UNBOUNDED PRECEDING) AS order_unbilled_through
    FROM step4 s
)
SELECT c.delivery_id, c.order_id, c.order_item_id, c.product_id, c.delivered_qty, c.billed_qty,
       c.delivered_qty - c.billed_qty AS unbilled_qty, c.line_billed_qty,
       GREATEST(x.cents, 0) AS unbilled_cents,
       -- BILL_REST_ORDER_ROUNDING: this row's share of billing the order's whole rest (rest_order). The rows of one
       -- order line and product telescope, so they add up to the line's rest priced once, as the server drafts it.
       GREATEST(y.cents, 0) AS order_rest_cents
  FROM covered c
  JOIN public.order_items oi ON oi.id = c.order_item_id
  CROSS JOIN LATERAL (
    SELECT sum(v.sign * CASE
             WHEN COALESCE(oi.total_units_needed, 0) <= 0 THEN round(GREATEST(v.qty, 0) * COALESCE(oi.price_per_unit, 0) * 100)
             ELSE round(round(COALESCE(oi.total_price, 0) * 100) * LEAST(GREATEST(v.qty, 0), oi.total_units_needed) / oi.total_units_needed)
           END)::bigint AS cents
      FROM (VALUES (c.line_billed_qty + c.delivered_qty - c.billed_qty, 1), (c.line_billed_qty, -1)) v(qty, sign)
  ) x
  CROSS JOIN LATERAL (
    SELECT sum(v.sign * CASE
             WHEN COALESCE(oi.total_units_needed, 0) <= 0 THEN round(GREATEST(v.qty, 0) * COALESCE(oi.price_per_unit, 0) * 100)
             ELSE round(round(COALESCE(oi.total_price, 0) * 100) * LEAST(GREATEST(v.qty, 0), oi.total_units_needed) / oi.total_units_needed)
           END)::bigint AS cents
      FROM (VALUES (c.line_billed_qty + c.order_unbilled_through, 1),
                   (c.line_billed_qty + c.order_unbilled_through - (c.delivered_qty - c.billed_qty), -1)) v(qty, sign)
  ) y;
COMMENT ON VIEW public.delivery_billing_remainders IS
  'A4: per completed delivery, order line and product, units delivered, billed (product lines on active non-credit invoices) and not billed, with the cents billing the rest would add (unbilled_cents: this delivery''s rest alone; order_rest_cents: its share of the order''s whole rest, so an order''s rows add up to what Bill the rest drafts on a whole-order invoice). Read under the reader''s own row policies (security_invoker).';
COMMENT ON COLUMN public.delivery_billing_remainders.order_rest_cents IS
  'Audit 2026-11-30 (#2666): this row''s share of billing the order''s whole rest; the rows of one order add up to the cents create_invoice_for_unbilled_delivery drafts for rest_order.';

CREATE OR REPLACE FUNCTION public._return_store_lot_allocation_20270315(p_return_item_id uuid, p_pick uuid DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ri record;
  v_share_only boolean;
  v_billed numeric;
  v_cents bigint;
  v_restricted boolean := NOT public.is_admin();
BEGIN
  SELECT ri.id, ri.return_id, ri.order_item_id, ri.quantity, r.order_id, r.customer_id, o.customer_id AS order_customer_id
    INTO v_ri
    FROM public.return_items ri
    JOIN public.returns r ON r.id = ri.return_id
    JOIN public.orders o ON o.id = r.order_id
   WHERE ri.id = p_return_item_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'RETURN_SOURCE_NOT_VERIFIED'; END IF;
  -- a field owner, or any payer of a split sale, may return only what it was billed (Mason's #1010 rule)
  v_share_only := v_ri.customer_id IS DISTINCT FROM v_ri.order_customer_id
    OR EXISTS (SELECT 1 FROM public.orders so WHERE so.id = v_ri.order_id AND COALESCE(so.needs_split_billing, false))
    OR EXISTS (SELECT 1 FROM public.order_item_field_allocations oifa
                 JOIN public.order_items alloc_oi ON alloc_oi.id = oifa.order_item_id
                WHERE alloc_oi.order_id = v_ri.order_id)
    OR EXISTS (SELECT 1 FROM public.split_invoice_provenance sp WHERE sp.order_id = v_ri.order_id);
  IF p_pick IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public._return_line_lots_20270315(v_ri.order_id, v_ri.order_item_id, v_ri.customer_id) l WHERE l.id = p_pick
  ) THEN
    RAISE EXCEPTION 'RETURN_INVOICE_LINE_NOT_ON_SALE: the picked invoice line is not a posted line of this product for this customer on this sale';
  END IF;
  DELETE FROM public.return_item_sources WHERE return_item_id = p_return_item_id;
  INSERT INTO public.return_item_sources (return_item_id, source_invoice_item_id, quantity, extended_cents)
  SELECT p_return_item_id, a.source_invoice_item_id, a.quantity, a.extended_cents
    FROM public._return_line_lot_allocation_20270315(v_ri.order_id, v_ri.order_item_id, v_ri.customer_id, v_ri.return_id,
                                                      v_ri.quantity, p_pick) a;
  SELECT coalesce(sum(s.quantity), 0), coalesce(sum(s.extended_cents), 0)::bigint INTO v_billed, v_cents
    FROM public.return_item_sources s WHERE s.return_item_id = p_return_item_id;
  IF v_billed < v_ri.quantity THEN
    IF p_pick IS NOT NULL THEN
      RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_INVOICE_LINE: the picked invoice line has fewer units left to return';
    END IF;
    IF v_share_only THEN
      IF NOT EXISTS (SELECT 1 FROM public._return_line_lots_20270315(v_ri.order_id, v_ri.order_item_id, v_ri.customer_id)) THEN
        RAISE EXCEPTION 'RETURN_SPLIT_SHARE_NOT_BILLED';
      END IF;
      RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_BILLED_SHARE';
    END IF;
    -- (Sol r1 M13) a caller who cannot read every live invoice of the order never learns whether a draft exists
    IF v_restricted AND EXISTS (
      SELECT 1 FROM public.invoices hidden
       WHERE hidden.order_id = v_ri.order_id
         AND hidden.invoice_type <> 'credit_memo'
         AND hidden.deleted_at IS NULL
         AND hidden.status IN ('draft', 'unposted', 'posted', 'overdue', 'paid')
         AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                  OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())
    ) THEN RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_BILLED_SHARE'; END IF;
    -- Units still on a draft wait until it is posted, with or without tax (Mason, 26 Nov; A2).
    IF EXISTS (
      SELECT 1 FROM public.invoice_items di JOIN public.invoices i ON i.id = di.invoice_id
        JOIN public.order_items oi ON oi.id = di.order_item_id
       WHERE di.order_item_id = v_ri.order_item_id AND di.quantity > 0
         -- (Sol r1 M12) only a draft line of this product in this unit can ever back the credit
         AND di.product_id = oi.product_id AND di.unit_size IS NOT DISTINCT FROM coalesce(oi.unit_size, 'ea')
         AND i.order_id = v_ri.order_id AND i.customer_id = v_ri.customer_id
         AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status IN ('draft', 'unposted')
    ) THEN
      RAISE EXCEPTION 'RETURN_UNITS_ON_DRAFT: some returned units are still on a draft invoice of this sale; post that invoice first';
    END IF;
    -- Units on no invoice of this sale get no credit (Taha, 27 Nov): Bill the rest takes them off what is still owed (X9).
  END IF;
  UPDATE public.return_items
     SET extended_cents = v_cents,
         -- the billed rate of the units' lines (a line returned in parts shows its own rate, not a rounded part)
         unit_price_cents = coalesce((
           SELECT round(sum(u.lot_cents::numeric / u.lot_qty * s.quantity) / sum(s.quantity))::bigint
             FROM public.return_item_sources s
             CROSS JOIN LATERAL public._return_lot_use_20270315(s.source_invoice_item_id, NULL) u
            WHERE s.return_item_id = p_return_item_id), 0),
         priced_from = 'invoice_lines'
   WHERE id = p_return_item_id;
END;
$function$;
CREATE OR REPLACE FUNCTION public._create_return_intent_impl_20260812(p_return jsonb, p_items jsonb DEFAULT '[]'::jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_return_id uuid;
  v_return_number text;
  v_order_id uuid;
  v_customer_id uuid;
  v_order_status text;
  v_item jsonb;
  v_order_item record;
  v_qty numeric;
  v_prior_qty numeric;
  v_count integer := 0;
  v_existing jsonb;
  -- Phase 3 addition: sorted advisory locks cover all products in this request.
  v_product_ids uuid[];
  -- Split-payer return (20261021155000): see the order check and the per-line share below.
  v_order_customer_id uuid;
  v_share record;
  v_extended bigint;
  v_unit_price bigint;
  v_return_item_id uuid;  -- (A2)
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_actor AND is_active = true AND role IN ('admin', 'sales_rep')
  ) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;

  IF p_idempotency_key IS NOT NULL THEN
    v_existing := public.check_idempotency(p_idempotency_key, 'create_return');
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  v_customer_id := nullif(p_return->>'customer_id', '')::uuid;
  v_order_id := nullif(p_return->>'order_id', '')::uuid;
  IF v_customer_id IS NULL THEN RAISE EXCEPTION 'CUSTOMER_REQUIRED'; END IF;
  IF v_order_id IS NULL THEN RAISE EXCEPTION 'RETURN_ORDER_REQUIRED'; END IF;
  IF coalesce(btrim(p_return->>'reason'), '') = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'ITEMS_REQUIRED'; END IF;

  -- Split-payer return (20261021155000): the order's customer, or a customer a posted governed
  -- split invoice of this order bills (a field owner such as a landlord), may return its goods.
  SELECT status, customer_id INTO v_order_status, v_order_customer_id FROM public.orders
  WHERE id = v_order_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND OR (
    v_order_customer_id IS DISTINCT FROM v_customer_id
    AND NOT public._return_customer_is_split_payer(v_order_id, v_customer_id)
  ) THEN RAISE EXCEPTION 'RETURN_ORDER_CUSTOMER_MISMATCH'; END IF;
  IF v_order_status IN ('voided', 'cancelled') THEN
    RAISE EXCEPTION 'RETURN_SOURCE_ORDER_INACTIVE';
  END IF;

  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) item WHERE nullif(item->>'order_item_id', '') IS NULL) THEN
    RAISE EXCEPTION 'RETURN_ORDER_ITEM_REQUIRED';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_items)) <>
     (SELECT count(DISTINCT (item->>'order_item_id')::uuid) FROM jsonb_array_elements(p_items) item) THEN
    RAISE EXCEPTION 'DUPLICATE_RETURN_ORDER_ITEM';
  END IF;

  PERFORM 1
  FROM public.order_items oi
  JOIN jsonb_array_elements(p_items) item
    ON oi.id = (item->>'order_item_id')::uuid
  WHERE oi.order_id = v_order_id
  ORDER BY oi.id
  FOR UPDATE OF oi;
  IF (SELECT count(*) FROM jsonb_array_elements(p_items)) <>
     (SELECT count(*) FROM public.order_items oi
      JOIN jsonb_array_elements(p_items) item ON oi.id = (item->>'order_item_id')::uuid
      WHERE oi.order_id = v_order_id) THEN
    RAISE EXCEPTION 'RETURN_ORDER_ITEM_MISMATCH';
  END IF;

  -- (A2; Sol r2 H7) the per-order-line locks receive, credit and a source void or edit take, in UUID order, before
  -- any line is priced from its invoices
  FOR v_return_item_id IN
    SELECT DISTINCT (item->>'order_item_id')::uuid FROM jsonb_array_elements(p_items) item ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(v_return_item_id::text, 361));
  END LOOP;
  v_return_item_id := NULL;

  -- Phase 3 addition: UUID-order locks and a policy re-read happen after all
  -- source order-item locks/validation and before creating any return rows.
  SELECT array_agg(DISTINCT oi.product_id ORDER BY oi.product_id)
    INTO v_product_ids
  FROM public.order_items oi
  JOIN jsonb_array_elements(p_items) item
    ON oi.id = (item->>'order_item_id')::uuid
  WHERE oi.order_id = v_order_id;
  PERFORM public.lock_phase3_product_policy_products(v_product_ids);
  PERFORM public.assert_phase3_return_policy(v_product_ids);

  v_return_number := public.next_return_number();
  INSERT INTO public.returns (
    return_number, customer_id, order_id, reason, reason_notes, notes, requested_by, status
  ) VALUES (
    v_return_number, v_customer_id, v_order_id, p_return->>'reason',
    p_return->>'reason_notes', p_return->>'notes', v_actor, 'requested'
  ) RETURNING id INTO v_return_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    SELECT * INTO v_order_item
    FROM public.order_items
    WHERE id = (v_item->>'order_item_id')::uuid AND order_id = v_order_id;

    v_qty := coalesce((v_item->>'quantity')::numeric, 0);
    IF v_qty <= 0 THEN RAISE EXCEPTION 'RETURN_QUANTITY_MUST_BE_POSITIVE'; END IF;
    -- A return holds 2 decimal places (return_items.quantity numeric(10,2)). A finer quantity, such as a Bill
    -- Split payer's 4-place share or a plain 2.125 line, would be stored rounded but priced in full, then refused at
    -- receive and left stuck; refuse it here in plain words (billing plan M2, 2026-11-09). After the wrapper's
    -- replay, so a retry of an earlier accepted request still answers as before.
    IF v_qty <> round(v_qty, 2) THEN
      RAISE EXCEPTION 'RETURN_QUANTITY_TOO_FINE: a return holds 2 decimal places; return a quantity like 0.70'
        USING ERRCODE = 'check_violation';
    END IF;
    IF coalesce(v_order_item.quantity_delivered, 0) <= 0 THEN
      RAISE EXCEPTION 'RETURN_SOURCE_NOT_DELIVERED';
    END IF;
    IF v_order_item.price_per_unit IS NULL THEN
      RAISE EXCEPTION 'RETURN_SOURCE_PRICE_MISSING';
    END IF;

    SELECT coalesce(sum(ri.quantity), 0) INTO v_prior_qty
    FROM public.return_items ri
    JOIN public.returns r ON r.id = ri.return_id
    WHERE ri.order_item_id = v_order_item.id
      AND r.deleted_at IS NULL
      AND r.status NOT IN ('rejected', 'cancelled');

    IF v_prior_qty + v_qty > v_order_item.quantity_delivered THEN
      RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_DELIVERED';
    END IF;

    -- (A2, Mason 25 Nov) Every line is priced from the returner's own POSTED invoice lines, unit by unit: the line staff
    -- pick (source_invoice_item_id), or oldest first. Never the order price. Its lines and cents are recorded in
    -- return_item_sources and the credit memo reverses exactly those (_return_store_lot_allocation_20270315).
    -- The price comes from the returner's invoices on this order, so a non-admin may create a return only when
    -- invoices_select lets it read every active invoice billing the returner here (it created it or is its
    -- salesperson), as the Returns lookups do.
    IF NOT public.is_admin() AND EXISTS (
      SELECT 1 FROM public.invoices hidden
       WHERE hidden.order_id = v_order_id
         AND hidden.customer_id = v_customer_id
         AND hidden.invoice_type <> 'credit_memo'
         AND hidden.deleted_at IS NULL
         AND hidden.status IN ('posted', 'overdue', 'paid')
         AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                  OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())
    ) THEN RAISE EXCEPTION 'RETURN_SPLIT_INVOICE_NOT_VISIBLE'; END IF;
    -- A posted sale line of this order line whose unit differs from the return's (an order line
    -- with no unit is returned as 'ea', and its invoice lines carry no unit) can never back the
    -- credit: _issue_return_credit_impl refuses every such return with this same code. Refuse it
    -- here, before anything is restocked, rather than as "not billed".
    IF EXISTS (
      SELECT 1
        FROM public.invoice_items ii
        JOIN public.invoices i ON i.id = ii.invoice_id
       WHERE ii.order_item_id = v_order_item.id
         AND ii.product_id = v_order_item.product_id
         AND ii.quantity > 0
         AND i.invoice_type <> 'credit_memo'
         AND i.status IN ('posted', 'overdue', 'paid')
         AND i.deleted_at IS NULL
         AND ii.unit_size IS DISTINCT FROM coalesce(v_order_item.unit_size, 'ea')
    ) THEN RAISE EXCEPTION 'RETURN_CREDIT_UNIT_MISMATCH'; END IF;
    -- (A2) An older open return of this line priced the old way (the order price, a pooled share, or from before #2066)
    -- holds units without naming their invoice lines; a newer one priced now could take the same units. Refuse until
    -- that one is credited or cancelled (#2066's rule, now for every older line not priced from invoice lines).
    IF EXISTS (
      SELECT 1 FROM public.return_items ori JOIN public.returns orr ON orr.id = ori.return_id
       WHERE ori.order_item_id = v_order_item.id AND orr.id <> v_return_id
         AND orr.order_id = v_order_id AND orr.customer_id = v_customer_id
         AND orr.deleted_at IS NULL AND orr.status IN ('requested', 'approved', 'received')
         AND orr.credit_invoice_id IS NULL AND ori.priced_from <> 'invoice_lines'
    ) THEN
      RAISE EXCEPTION 'RETURN_OLDER_RETURN_AT_ORDER_PRICE: an older return of this product for this customer was priced the old way and is not credited yet; credit or cancel it first';
    END IF;

    INSERT INTO public.return_items (
      return_id, order_item_id, product_id, product_name, quantity, unit,
      unit_price_cents, extended_cents, condition, restock, sort_order, notes, priced_from
    ) VALUES (
      v_return_id, v_order_item.id, v_order_item.product_id, v_order_item.product_name,
      v_qty, coalesce(v_order_item.unit_size, 'ea'),
      0, 0,  -- (A2) priced just below from its posted invoice lines
      coalesce(v_item->>'condition', 'unopened'),
      coalesce((v_item->>'restock')::boolean, false),
      coalesce((v_item->>'sort_order')::integer, v_count), v_item->>'notes',
      'invoice_lines'
    ) RETURNING id INTO v_return_item_id;
    PERFORM public._return_store_lot_allocation_20270315(
      v_return_item_id, nullif(v_item->>'source_invoice_item_id', '')::uuid);
    -- (Sol r1 M13) Units on no invoice get no credit (Taha, 27 Nov), but only an admin may return them: a sales rep is
    -- told what it may still return, whether or not a draft it cannot read exists.
    IF NOT public.is_admin() AND coalesce((SELECT sum(s.quantity) FROM public.return_item_sources s
                                            WHERE s.return_item_id = v_return_item_id), 0) < v_qty THEN
      RAISE EXCEPTION 'RETURN_QUANTITY_EXCEEDS_BILLED_SHARE';
    END IF;
    v_count := v_count + 1;
  END LOOP;

  INSERT INTO public.activity_feed (
    event_type, description, performed_by, related_entity_type, related_entity_id, customer_id
  ) VALUES (
    'return_requested', 'Return ' || v_return_number || ' requested for ' || v_count || ' product(s)',
    v_actor, 'return', v_return_id, v_customer_id
  );

  v_existing := jsonb_build_object(
    'success', true, 'return_id', v_return_id,
    'return_number', v_return_number, 'item_count', v_count
  );
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM public.save_idempotency(p_idempotency_key, 'create_return', v_existing);
  END IF;
  RETURN v_existing;
END;
$function$;
DROP FUNCTION public.get_return_line_sources(uuid, uuid);
CREATE FUNCTION public.get_return_line_sources(p_order_id uuid, p_customer_id uuid)
 RETURNS TABLE(order_item_id uuid, invoice_item_id uuid, invoice_number text, posted_at timestamptz,
               lot_qty numeric, lot_cents bigint, used_qty numeric, used_cents bigint, on_draft boolean,
               unlinked_qty numeric, unlinked_cents bigint)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_memos_hidden boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true AND role IN ('admin', 'sales_rep')
  ) THEN RAISE EXCEPTION 'INSUFFICIENT_ROLE'; END IF;
  -- Only for a caller who may read every live invoice billing this customer on this order (create_return's rule);
  -- anyone else gets nothing.
  IF NOT public.is_admin() AND EXISTS (
    SELECT 1 FROM public.invoices hidden
     WHERE hidden.order_id = p_order_id
       AND hidden.customer_id = p_customer_id
       AND hidden.invoice_type <> 'credit_memo'
       AND hidden.deleted_at IS NULL
       AND hidden.status IN ('posted', 'overdue', 'paid')
       AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())
  ) THEN RETURN; END IF;
  v_memos_hidden := NOT public.is_admin() AND EXISTS (
    SELECT 1 FROM public.invoices hidden
     WHERE hidden.order_id = p_order_id
       AND hidden.customer_id = p_customer_id
       AND hidden.invoice_type = 'credit_memo'
       AND hidden.deleted_at IS NULL
       AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid()));
  RETURN QUERY
  SELECT x.order_item_id, x.invoice_item_id, x.invoice_number, x.posted_at, x.lot_qty, x.lot_cents,
         -- (Sol r4 H1) what is used of a line counts its credit memos: 0 too, to a caller who cannot read them all
         CASE WHEN v_memos_hidden THEN 0 ELSE x.used_qty END,
         CASE WHEN v_memos_hidden THEN 0 ELSE x.used_cents END::bigint, x.on_draft,
         -- (Sol r3 H4) old credits naming no line come from credit memos: 0 to a caller who cannot read them all
         CASE WHEN v_memos_hidden THEN 0 ELSE coalesce(n.qty, 0) END,
         CASE WHEN v_memos_hidden THEN 0 ELSE coalesce(n.cents, 0) END::bigint
    FROM (
      SELECT oi.id AS order_item_id, ii.id AS invoice_item_id, i.invoice_number, l.posted_at, l.created_at,
             u.lot_qty, u.lot_cents, u.used_qty, u.used_cents, false AS on_draft
        FROM public.order_items oi
        CROSS JOIN LATERAL public._return_line_lots_20270315(p_order_id, oi.id, p_customer_id) l
        JOIN public.invoice_items ii ON ii.id = l.id
        JOIN public.invoices i ON i.id = ii.invoice_id
        CROSS JOIN LATERAL public._return_lot_use_20270315(l.id, NULL) u
       WHERE oi.order_id = p_order_id
      UNION ALL
      -- (Sol r1 M19) units on this customer's drafts of the line: create_return makes them wait until it is posted
      SELECT oi.id, di.id, i.invoice_number, NULL::timestamptz, di.created_at,
             di.quantity, public._standing_discount_net_cents_20261231(di.id), 0::numeric, 0::bigint, true
        FROM public.order_items oi
        JOIN public.invoice_items di ON di.order_item_id = oi.id AND di.product_id = oi.product_id
         AND di.unit_size IS NOT DISTINCT FROM coalesce(oi.unit_size, 'ea') AND di.quantity > 0
        JOIN public.invoices i ON i.id = di.invoice_id
       WHERE oi.order_id = p_order_id AND i.order_id = p_order_id AND i.customer_id = p_customer_id
         AND i.invoice_type <> 'credit_memo' AND i.deleted_at IS NULL AND i.status IN ('draft', 'unposted')
         -- (Sol r2 H1) only to a caller who may read every live invoice of the order, so a hidden draft never shows
         AND (public.is_admin() OR NOT EXISTS (
               SELECT 1 FROM public.invoices hidden
                WHERE hidden.order_id = p_order_id
                  AND hidden.invoice_type <> 'credit_memo'
                  AND hidden.deleted_at IS NULL
                  AND hidden.status IN ('draft', 'unposted', 'posted', 'overdue', 'paid')
                  AND NOT (hidden.created_by IS NOT DISTINCT FROM auth.uid()
                           OR hidden.salesman_id IS NOT DISTINCT FROM auth.uid())))
    ) x
    -- (Sol r2 #15) the line's credits that name no lot (matched as the allocator matches them)
    LEFT JOIN LATERAL (
      SELECT sum(-cl.quantity) AS qty, sum(-cl.extended_cents) AS cents
        FROM public.invoice_items cl
        JOIN public.invoices ci ON ci.id = cl.invoice_id
        JOIN public.order_items oi ON oi.id = cl.order_item_id
       WHERE cl.order_item_id = x.order_item_id AND cl.product_id = oi.product_id
         AND cl.unit_size IS NOT DISTINCT FROM coalesce(oi.unit_size, 'ea')
         AND cl.quantity < 0 AND cl.return_credit_source_item_id IS NULL
         AND ci.order_id = p_order_id AND ci.customer_id = p_customer_id
         AND ci.invoice_type = 'credit_memo' AND ci.deleted_at IS NULL AND ci.status IN ('posted', 'overdue', 'paid')
    ) n ON true
   ORDER BY x.order_item_id, x.on_draft, x.posted_at NULLS LAST, x.created_at, x.invoice_item_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_return_line_sources(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_return_line_sources(uuid, uuid) TO authenticated, service_role;
COMMENT ON COLUMN public.delivery_billing_remainders.unbilled_qty IS NULL;
DROP FUNCTION public._return_unbilled_first_20270317(uuid, uuid, uuid);
DROP FUNCTION public._return_units_on_no_invoice_20270317(uuid, uuid, uuid);
DROP FUNCTION public._return_share_only_20270317(uuid, uuid);

DO $post$
BEGIN
  IF (SELECT md5(pg_get_viewdef('public.delivery_billing_remainders'::regclass))) IS DISTINCT FROM '7f5c5cc4fe83876a30fb37b8f0acb113' THEN
    RAISE EXCEPTION 'BILL_REST_MINUS_RETURNS_REVERSE: the view is not #2763''s';
  END IF;
  RAISE NOTICE 'BILL_REST_MINUS_RETURNS_REVERSE_OK';
END
$post$;
