-- Keep retired products out of replenishment while preserving actual open demand.
-- The read-only replacement keeps the original snapshot function grants.
CREATE OR REPLACE FUNCTION public.get_load_out_snapshot()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
SET default_transaction_isolation = 'repeatable read'
AS $function$
DECLARE
  v_stock jsonb;
  v_lines jsonb;
  v_positions jsonb;
BEGIN
  IF NOT (COALESCE(public.is_admin(), false) OR COALESCE(public.is_sales_rep(), false)) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Load-Out requires an active administrator or sales rep';
  END IF;

  -- The inventory implementation is VOLATILE. Verify the transaction's actual
  -- isolation, rather than relying on this function's STABLE marker alone.
  IF current_setting('transaction_isolation') NOT IN ('repeatable read', 'serializable') THEN
    RAISE EXCEPTION USING ERRCODE = '25000', MESSAGE = 'Load-Out requires a repeatable-read transaction';
  END IF;

  SELECT COALESCE(jsonb_agg(stock ORDER BY stock.product_id), '[]'::jsonb)
    INTO v_stock
  FROM (
    SELECT s.product_id, min(s.product_name) AS product_name,
           sum(s.quantity_available - s.quantity_prebooked) FILTER (WHERE s.inventory_id IS NOT NULL) AS free_now,
           -- The position RPC repeats the product-wide inbound total at each location.
           max(s.quantity_on_order) AS inbound,
           sum(s.reorder_point) AS reorder_point
    FROM jsonb_to_recordset(public.get_inventory_position()) AS s(
      inventory_id uuid, product_id uuid, product_name text, quantity_available numeric,
      quantity_prebooked numeric, quantity_on_order numeric, reorder_point numeric
    )
    GROUP BY s.product_id
  ) stock;

  SELECT COALESCE(jsonb_agg(line ORDER BY line.id), '[]'::jsonb)
    INTO v_lines
  FROM (
    SELECT i.id, o.id AS order_id, o.order_number, o.order_date, o.customer_id,
           COALESCE(c.farm_name, 'Unknown') AS customer_name, COALESCE(c.assigned_tier, 1) AS tier,
           i.product_id, i.product_name, i.unit_size, i.quantity_remaining,
           round(i.quantity_remaining * i.price_per_unit * 100)::text AS value_cents
    FROM public.orders o
    JOIN public.order_items i ON i.order_id = o.id
    LEFT JOIN public.customers c ON c.id = o.customer_id
    WHERE o.status IN ('confirmed', 'partially_fulfilled')
      AND i.quantity_remaining > 0
  ) line;

  WITH demand AS (
    SELECT d.product_id, min(d.product_name) AS product_name, sum(d.quantity_remaining) AS owed
    FROM jsonb_to_recordset(v_lines) AS d(product_id uuid, product_name text, quantity_remaining numeric)
    GROUP BY d.product_id
  ), positions AS (
    SELECT product_id, COALESCE(s.product_name, d.product_name) AS product_name,
           s.free_now, COALESCE(s.inbound, 0) AS inbound, s.free_now + COALESCE(s.inbound, 0) AS net,
           COALESCE(s.reorder_point, 0) AS reorder_point, COALESCE(d.owed, 0) AS owed
    FROM jsonb_to_recordset(v_stock) AS s(product_id uuid, product_name text, free_now numeric, inbound numeric, reorder_point numeric)
    FULL JOIN demand d USING (product_id)
  )
  SELECT COALESCE(jsonb_agg(result ORDER BY result.net IS NOT NULL,
    result.net - GREATEST(result.reorder_point, result.owed), result.product_id), '[]'::jsonb) INTO v_positions
  FROM (
    SELECT p.*,
           CASE WHEN p.free_now IS NULL THEN 'unknown'
                WHEN p.owed = 0 OR p.free_now >= p.owed THEN 'ready'
                WHEN p.net >= p.owed THEN 'po'
                ELSE 'short' END AS status,
           CASE WHEN p.net IS NULL THEN NULL
                WHEN p.owed = 0 THEN 0
                ELSE GREATEST(p.owed - p.net, 0) END AS short_by,
           CASE WHEN p.net IS NULL THEN CASE WHEN p.owed > 0 THEN 'unknown' END
                WHEN p.owed > 0 AND p.net < p.owed THEN
                  CASE WHEN catalog.is_active THEN 'reorder' ELSE 'short' END
                WHEN catalog.is_active AND (p.net < 0 OR (p.reorder_point > 0 AND p.net <= p.reorder_point))
                  THEN 'low' END AS low_stock
    FROM positions p
    LEFT JOIN public.products catalog ON catalog.id = p.product_id
  ) result;

  RETURN jsonb_build_object('positions', v_positions, 'lines', v_lines);
END;
$function$;
