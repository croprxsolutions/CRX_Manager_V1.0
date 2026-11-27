-- One read-only snapshot of the stock and open demand used by Load-Out.
CREATE FUNCTION public.get_load_out_snapshot()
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
BEGIN
  IF NOT (COALESCE(public.is_admin(), false) OR COALESCE(public.is_sales_rep(), false)) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Load-Out requires an active administrator or sales rep';
  END IF;

  -- The inventory implementation is VOLATILE. Verify the transaction's actual
  -- isolation, rather than relying on this function's STABLE marker alone.
  IF current_setting('transaction_isolation') NOT IN ('repeatable read', 'serializable') THEN
    RAISE EXCEPTION USING ERRCODE = '25000', MESSAGE = 'Load-Out requires a repeatable-read transaction';
  END IF;

  SELECT COALESCE(jsonb_agg(stock ORDER BY stock.product_id, stock.inventory_id), '[]'::jsonb)
    INTO v_stock
  FROM (
    SELECT s.inventory_id, s.product_id, s.product_name, s.quantity_available,
           s.quantity_prebooked, s.quantity_on_order, s.net_position, s.reorder_point
    FROM jsonb_to_recordset(public.get_inventory_position()) AS s(
      inventory_id uuid, product_id uuid, product_name text, quantity_available numeric,
      quantity_prebooked numeric, quantity_on_order numeric, net_position numeric, reorder_point numeric
    )
    WHERE s.inventory_id IS NOT NULL
  ) stock;

  SELECT COALESCE(jsonb_agg(line ORDER BY line.id), '[]'::jsonb)
    INTO v_lines
  FROM (
    SELECT i.id, o.id AS order_id, o.order_number, o.order_date, o.customer_id,
           COALESCE(c.farm_name, 'Unknown') AS customer_name, COALESCE(c.assigned_tier, 1) AS tier,
           i.product_id, i.product_name, i.unit_size, i.price_per_unit, i.quantity_remaining
    FROM public.orders o
    JOIN public.order_items i ON i.order_id = o.id
    LEFT JOIN public.customers c ON c.id = o.customer_id
    WHERE o.status IN ('confirmed', 'partially_fulfilled')
      AND i.quantity_remaining > 0
  ) line;

  RETURN jsonb_build_object('stock', v_stock, 'lines', v_lines);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_load_out_snapshot() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_load_out_snapshot() TO authenticated;
