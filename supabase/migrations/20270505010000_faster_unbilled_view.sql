-- Migration: the units still to bill are worked out once, not once per delivered line (T1.3)
-- STATUS: LOCAL CANDIDATE — NOT APPLIED
-- Record: docs/reference/migrations.d/20270505010000_faster_unbilled_view.md
--
-- WHY: delivery_billing_remainders (20270409120000) looks up the billed units four times for every delivered line of
--   every order, and each lookup reads all the billed units there are. The time grows with the square of the history:
--   in the harness, Bill the rest took 0.7 s with 1,000 deliveries on file, 6 s with 3,000 and 23 s with 6,000.
-- WHAT: the billed units are summed once per key (on_delivery_line, on_delivery, on_order_line, on_order) and joined.
--   The same matches in the same order with the same arithmetic: a key has one row, so a join adds no rows.
-- NOT CHANGED: every figure, column (names, types, order), security_invoker, owner, grants and comment; every
--   function that reads the view; all data.
-- ROLLBACK: scripts/smoke/faster-unbilled-view-reverse.sql puts the 20270409120000 view back. Run it before that
--   migration's own reverse, which only accepts its own view.
-- PROOF: scripts/smoke/prove-faster-unbilled-view-real-schema.mjs.
-- SAFETY: checks, change and checks again run in ONE DO block, so a refused check is never followed by the change.
--   search_path is fixed first: pg_get_viewdef, and so the md5 pins, depend on it.

SET LOCAL lock_timeout = '5s';

DO $migration$
DECLARE
  v_kept text := $kept$SELECT concat_ws(' | ', c.relowner::regrole, c.relacl::text, c.reloptions::text, obj_description(c.oid, 'pg_class'),
      (SELECT string_agg(concat_ws(':', a.attname, format_type(a.atttypid, a.atttypmod), a.attacl::text, col_description(c.oid, a.attnum)), ',' ORDER BY a.attnum)
         FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped))
    FROM pg_class c WHERE c.oid = 'public.delivery_billing_remainders'::regclass$kept$;
  v_before text;
  v_after text;
BEGIN
  PERFORM pg_catalog.set_config('search_path', 'public, pg_temp', true);
  IF to_regclass('public.delivery_billing_remainders') IS NULL
     OR md5(pg_get_viewdef('public.delivery_billing_remainders'::regclass)) IS DISTINCT FROM '4ee7859f10393920d59070dbaf4d4655'
     OR (SELECT reloptions FROM pg_class WHERE oid = 'public.delivery_billing_remainders'::regclass) IS DISTINCT FROM ARRAY['security_invoker=true']::text[] THEN
    RAISE EXCEPTION 'FASTER_UNBILLED_VIEW_PREFLIGHT: delivery_billing_remainders is not the reviewed 20270409120000 view (viewdef md5 4ee7859f10393920d59070dbaf4d4655, security_invoker), or this file already ran';
  END IF;
  EXECUTE v_kept INTO v_before;

  EXECUTE $view$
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
), on_delivery_line AS (
  -- The billed units by each of the four matches below, summed once and joined: a lookup per row read the whole of
  -- pools for every delivered line, so the time grew with the square of the history.
  SELECT p.delivery_id, p.order_item_id, p.product_id, sum(p.qty) AS qty FROM pools p
   WHERE p.delivery_id IS NOT NULL AND p.order_item_id IS NOT NULL GROUP BY p.delivery_id, p.order_item_id, p.product_id
), on_delivery AS (
  SELECT p.delivery_id, p.product_id, sum(p.qty) AS qty FROM pools p
   WHERE p.delivery_id IS NOT NULL AND p.order_item_id IS NULL GROUP BY p.delivery_id, p.product_id
), on_order_line AS (
  SELECT p.order_id, p.order_item_id, p.product_id, sum(p.qty) AS qty FROM pools p
   WHERE p.delivery_id IS NULL AND p.order_item_id IS NOT NULL GROUP BY p.order_id, p.order_item_id, p.product_id
), on_order AS (
  SELECT p.order_id, p.product_id, sum(p.qty) AS qty FROM pools p
   WHERE p.delivery_id IS NULL AND p.order_item_id IS NULL GROUP BY p.order_id, p.product_id
), step1 AS (
  SELECT dl.*, LEAST(dl.delivered_qty, COALESCE(p.qty, 0)) AS b1
    FROM delivered dl
    LEFT JOIN on_delivery_line p ON p.delivery_id = dl.delivery_id AND p.order_item_id = dl.order_item_id AND p.product_id = dl.product_id
), step2 AS (
  SELECT s.*, LEAST(s.delivered_qty - s.b1, GREATEST(COALESCE(p.qty, 0)
         - COALESCE(sum(s.delivered_qty - s.b1) OVER (PARTITION BY s.delivery_id, s.product_id ORDER BY s.order_item_id
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS b2
    FROM step1 s
    LEFT JOIN on_delivery p ON p.delivery_id = s.delivery_id AND p.product_id = s.product_id
), step3 AS (
  SELECT s.*, LEAST(s.delivered_qty - s.b1 - s.b2, GREATEST(COALESCE(p.qty, 0)
         - COALESCE(sum(s.delivered_qty - s.b1 - s.b2) OVER (PARTITION BY s.order_id, s.order_item_id, s.product_id
             ORDER BY s.completed_at, s.delivery_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS b3
    FROM step2 s
    LEFT JOIN on_order_line p ON p.order_id = s.order_id AND p.order_item_id = s.order_item_id AND p.product_id = s.product_id
), step4 AS (
  SELECT s.*, LEAST(s.delivered_qty - s.b1 - s.b2 - s.b3, GREATEST(COALESCE(p.qty, 0)
         - COALESCE(sum(s.delivered_qty - s.b1 - s.b2 - s.b3) OVER (PARTITION BY s.order_id, s.product_id
             ORDER BY s.completed_at, s.delivery_id, s.order_item_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0), 0)) AS b4
    FROM step3 s
    LEFT JOIN on_order p ON p.order_id = s.order_id AND p.product_id = s.product_id
), billed AS (
  SELECT s.delivery_id, s.order_id, s.completed_at, s.order_item_id, s.product_id, s.delivered_qty,
         s.b1 + s.b2 + s.b3 + s.b4 AS billed_qty,
         sum(s.b1 + s.b2 + s.b3 + s.b4) OVER (PARTITION BY s.order_item_id) AS line_billed_qty
    FROM step4 s
), pinned AS (
  -- X9 (Mason 26 Nov; Taha 30 Nov): the units a live or settled return holds, each pinned to the delivery it came off
  -- (return_item_holds; Sol r3 #3), so no bill on one delivery can move a hold onto another
  -- (rows exist only while the return is live or settled; totals only, for the deliveries the reader may read)
  SELECT h.delivery_id, h.order_item_id, h.qty FROM public._return_held_units_20270317() h
), netted AS (
  SELECT b.*, LEAST(b.delivered_qty - b.billed_qty, COALESCE(p.qty, 0)) AS returned_qty
    FROM billed b
    JOIN public.order_items line ON line.id = b.order_item_id
    LEFT JOIN pinned p ON p.delivery_id = b.delivery_id AND p.order_item_id = b.order_item_id AND b.product_id = line.product_id
), covered AS (
  SELECT n.delivery_id, n.order_id, n.order_item_id, n.product_id, n.delivered_qty, n.billed_qty, n.line_billed_qty,
         n.delivered_qty - n.billed_qty - n.returned_qty AS rest_qty,
         -- BILL_REST_ORDER_ROUNDING: this line and product's unbilled units on the order through this row
         sum(n.delivered_qty - n.billed_qty - n.returned_qty) OVER (PARTITION BY n.order_item_id, n.product_id
             ORDER BY n.completed_at, n.delivery_id ROWS UNBOUNDED PRECEDING) AS order_unbilled_through
    FROM netted n
)
SELECT c.delivery_id, c.order_id, c.order_item_id, c.product_id, c.delivered_qty, c.billed_qty,
       c.rest_qty AS unbilled_qty, c.line_billed_qty,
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
      FROM (VALUES (c.line_billed_qty + c.rest_qty, 1), (c.line_billed_qty, -1)) v(qty, sign)
  ) x
  CROSS JOIN LATERAL (
    SELECT sum(v.sign * CASE
             WHEN COALESCE(oi.total_units_needed, 0) <= 0 THEN round(GREATEST(v.qty, 0) * COALESCE(oi.price_per_unit, 0) * 100)
             ELSE round(round(COALESCE(oi.total_price, 0) * 100) * LEAST(GREATEST(v.qty, 0), oi.total_units_needed) / oi.total_units_needed)
           END)::bigint AS cents
      FROM (VALUES (c.line_billed_qty + c.order_unbilled_through, 1),
                   (c.line_billed_qty + c.order_unbilled_through - c.rest_qty, -1)) v(qty, sign)
  ) y
  $view$;

  EXECUTE v_kept INTO v_after;
  IF v_after IS DISTINCT FROM v_before
     OR md5(pg_get_viewdef('public.delivery_billing_remainders'::regclass)) IS DISTINCT FROM '449dd4fec29c7aa870f195b16c611fda' THEN
    RAISE EXCEPTION 'FASTER_UNBILLED_VIEW_POSTFLIGHT: delivery_billing_remainders is not the expected view, or its columns, options, owner, grants or comments moved';
  END IF;
  RAISE NOTICE 'FASTER_UNBILLED_VIEW_POSTFLIGHT_OK';
END
$migration$;
