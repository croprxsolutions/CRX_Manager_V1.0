-- 20270317100000: "Bill the rest" on a whole-order invoice is no longer refused by a rounding cent (audit 2026-11-30
-- on #2666, LOW).
--
-- WHY: delivery_billing_remainders (20270311010000) prices each delivery row's unbilled units on its own, from the
--   units already billed on the order line (unbilled_cents). For rest_order, create_invoice_for_unbilled_delivery
--   prices each order line's rest once, over all its deliveries, and needs p_expected_cents to match exactly. The
--   screens (Delivery Detail and the Integrity panel) sent the SUM of the rows, which rounds once per row. A 2.5 gal
--   line for $83.33, delivered 1.0 + 1.5, with a whole-order invoice billing 0.5: the rows say 1666 + 4999 = 6665,
--   the server drafts 6666, so every try was refused UNBILLED_SCOPE_CHANGED (reload shows the same 6665).
--
-- CHANGE: the view gets one new last column, order_rest_cents: each row's share of the order's whole rest. Within an
--   order line and product the rows telescope in completion order (allocation through the units unbilled up to and
--   including this row, minus through the ones before it, from the line's billed units), so the rows of one order
--   add up to exactly what rest_order drafts (same formula, _allocated_cumulative_cents inlined as unbilled_cents
--   is). The allocation only grows with quantity (for a line priced at or above zero), so no row is negative and
--   GREATEST per row equals the server's GREATEST per line; a row may round to a cent more or less than unbilled_cents.
--   The screens send the sum of order_rest_cents for a whole-order rest; a per-delivery rest (rest_delivery) keeps
--   using unbilled_cents, which already matches the server row for row. Marked BILL_REST_ORDER_ROUNDING.
--
-- NOT CHANGED: every existing column (names, types, order, values), security_invoker, grants, the server functions.
--   No table, row or function change.
--
-- ROLLBACK (its own reviewed migration, after the screens are reverted): scripts/smoke/bill-rest-whole-order-rounding-reverse.sql
--   re-creates the 20270311010000 view (pg_get_viewdef md5 948017ba81ca71028d29b7d0883ec8f8).

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  IF to_regclass('public.delivery_billing_remainders') IS NULL
     OR (SELECT md5(pg_get_viewdef('public.delivery_billing_remainders'::regclass))) IS DISTINCT FROM '948017ba81ca71028d29b7d0883ec8f8'
     OR (SELECT reloptions FROM pg_class WHERE oid = 'public.delivery_billing_remainders'::regclass) IS DISTINCT FROM ARRAY['security_invoker=true']::text[] THEN
    RAISE EXCEPTION 'BILL_REST_ROUNDING_PREFLIGHT: delivery_billing_remainders is not the reviewed 20270311010000 view (viewdef md5 948017ba81ca71028d29b7d0883ec8f8, security_invoker), or this migration already ran';
  END IF;
END
$preflight$;

-- The 20270311010000 view, unchanged but for order_rest_cents (and the running total it needs).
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

DO $postflight$
BEGIN
  IF (SELECT string_agg(attname || ':' || format_type(atttypid, atttypmod), ',' ORDER BY attnum)
        FROM pg_attribute WHERE attrelid = 'public.delivery_billing_remainders'::regclass AND attnum > 0 AND NOT attisdropped)
       IS DISTINCT FROM 'delivery_id:uuid,order_id:uuid,order_item_id:uuid,product_id:uuid,delivered_qty:numeric,billed_qty:numeric,unbilled_qty:numeric,line_billed_qty:numeric,unbilled_cents:bigint,order_rest_cents:bigint'
     OR (SELECT md5(pg_get_viewdef('public.delivery_billing_remainders'::regclass))) IS DISTINCT FROM '7f5c5cc4fe83876a30fb37b8f0acb113'
     OR (SELECT reloptions FROM pg_class WHERE oid = 'public.delivery_billing_remainders'::regclass) IS DISTINCT FROM ARRAY['security_invoker=true']::text[]
     OR has_table_privilege('anon', 'public.delivery_billing_remainders', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.delivery_billing_remainders', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.delivery_billing_remainders', 'SELECT')
     OR has_table_privilege('authenticated', 'public.delivery_billing_remainders', 'INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'BILL_REST_ROUNDING_POSTFLIGHT: delivery_billing_remainders is not the expected view, options or grants';
  END IF;
  RAISE NOTICE 'BILL_REST_ROUNDING_POSTFLIGHT_OK';
END
$postflight$;
