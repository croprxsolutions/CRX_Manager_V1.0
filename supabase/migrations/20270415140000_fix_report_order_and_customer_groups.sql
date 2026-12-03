-- STATUS: NOT APPLIED
-- #2969: add one all-orders summary mode using the existing payer and filter rules.
-- #2970: keep profitability rows separate by customer ID and label duplicate farm names.
-- The two private implementations retain their signatures and execute grants. Their public
-- wrappers still enforce Sales Reports page access and admin-only profitability, respectively.
-- Rollback: restore the private implementations from 20261229150000_sales_reports_per_payer.sql and
-- 20270117130000_standing_discount_in_order_profit.sql in a follow-up migration. Roll back the Sales
-- Reports screen first if it already requests the total mode.

SET LOCAL lock_timeout = '10s';

DO $preflight$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(t.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._get_sales_summary_report_cost_impl_20261019(text,date,date,uuid,uuid[],uuid,text,integer)', '_get_sales_summary_report_cost_impl_20261019', 'ea9739c1ac0413a1fea7ddf06ed493aa', 'c222f5736bc0e766a8279b102717bf15', 'fa7a95dbbfc2648391db1f524d7a9301', ARRAY['postgres=X/postgres']),
      ('public.get_sales_summary_report(text,date,date,uuid,uuid[],uuid,text,integer)', 'get_sales_summary_report', 'af36f2d3f3903c535d65aa6fd9d2e04c', 'c222f5736bc0e766a8279b102717bf15', 'fa7a95dbbfc2648391db1f524d7a9301', ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres']),
      ('public._get_profitability_report_cost_impl_20261019(text,date,date)', '_get_profitability_report_cost_impl_20261019', 'a90588dd40003794cb44c87ee362ad12', 'dcfa12954003c07c9f224ab5e7943c50', '3015fe2bfbeed584669e0824c2acdd1f', ARRAY['postgres=X/postgres']),
      ('public.get_profitability_report(text,date,date)', 'get_profitability_report', '667edd25081e33ed4f94427b41f9ff62', 'dcfa12954003c07c9f224ab5e7943c50', '3015fe2bfbeed584669e0824c2acdd1f', ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres'])
    ) AS t(sig, fname, body_md5, args_md5, result_md5, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(t.sig)
   WHERE p.oid IS NULL
      OR (SELECT count(*) FROM pg_proc x JOIN pg_namespace n ON n.oid = x.pronamespace
           WHERE n.nspname = 'public' AND x.proname = t.fname) <> 1
      OR md5(replace(p.prosrc, chr(13), '')) <> t.body_md5
      OR md5(pg_get_function_arguments(p.oid)) <> t.args_md5
      OR md5(pg_get_function_result(p.oid)) <> t.result_md5
      OR p.proowner <> 'postgres'::regrole
      OR NOT p.prosecdef OR p.provolatile <> 's'
      OR p.prolang <> (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR NOT (p.proacl @> t.acl::aclitem[] AND p.proacl <@ t.acl::aclitem[])
      OR p.proacl IS NULL;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'PREFLIGHT_REPORT_NUMBERS_FUNCTION_DRIFT: %', v_bad;
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public._get_sales_summary_report_cost_impl_20261019(p_group_by text DEFAULT 'product'::text, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_product_id uuid DEFAULT NULL::uuid, p_customer_ids uuid[] DEFAULT NULL::uuid[], p_sales_rep_id uuid DEFAULT NULL::uuid, p_category text DEFAULT NULL::text, p_season integer DEFAULT NULL::integer)
 RETURNS TABLE(group_key text, group_id uuid, total_quantity numeric, total_revenue numeric, total_cost numeric, total_profit numeric, margin_pct numeric, order_count bigint, line_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND is_active = true
      AND role IN ('admin', 'sales_rep')
  ) THEN
    RAISE EXCEPTION 'Access denied: admin or sales_rep role required';
  END IF;

  -- One row per payer of each line (20261228100000); line_count counts sale lines.
  RETURN QUERY
  WITH filtered AS (
    SELECT
      oi.id AS order_item_id,
      oi.product_id,
      oi.product_name,
      lp.customer_id,
      c.farm_name,
      o.salesman_id,
      COALESCE(rep.full_name, 'Unassigned') AS rep_name,
      p.category,
      o.order_date,
      o.id AS order_id,
      lp.quantity,
      lp.revenue,
      lp.cost,
      lp.revenue - lp.cost AS profit
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    CROSS JOIN LATERAL public._sales_line_payers(oi.id) lp
    JOIN public.customers c ON c.id = lp.customer_id
    JOIN public.products p ON p.id = oi.product_id
    LEFT JOIN public.profiles rep ON rep.id = o.salesman_id
    WHERE o.deleted_at IS NULL
      AND o.status NOT IN ('cancelled', 'voided')
    AND COALESCE(oi.pricing_pending, false) = false -- see UNPRICED RUSH LINES
      AND (p_start_date IS NULL OR o.order_date >= p_start_date)
      AND (p_end_date IS NULL OR o.order_date <= p_end_date)
      AND (p_product_id IS NULL OR oi.product_id = p_product_id)
      AND (p_customer_ids IS NULL OR lp.customer_id = ANY(p_customer_ids))
      AND (p_sales_rep_id IS NULL OR o.salesman_id = p_sales_rep_id)
      AND (p_category IS NULL OR p.category = p_category)
      AND (p_season IS NULL OR o.season = p_season)
  )
  SELECT
    CASE p_group_by
      WHEN 'product' THEN f.product_name
      WHEN 'customer' THEN f.farm_name
      WHEN 'sales_rep' THEN f.rep_name
      WHEN 'month' THEN TO_CHAR(f.order_date, 'YYYY-MM')
      WHEN 'category' THEN COALESCE(f.category, 'Uncategorized')
      WHEN 'total' THEN 'All orders'
      ELSE f.product_name
    END AS group_key,
    CASE p_group_by
      WHEN 'product' THEN f.product_id
      WHEN 'customer' THEN f.customer_id
      WHEN 'sales_rep' THEN f.salesman_id
      ELSE NULL
    END AS group_id,
    SUM(f.quantity) AS total_quantity,
    SUM(f.revenue) AS total_revenue,
    SUM(f.cost) AS total_cost,
    SUM(f.profit) AS total_profit,
    CASE
      WHEN SUM(f.revenue) > 0 THEN ROUND((SUM(f.profit) / SUM(f.revenue)) * 100, 1)
      ELSE 0::numeric
    END AS margin_pct,
    COUNT(DISTINCT f.order_id) AS order_count,
    COUNT(DISTINCT f.order_item_id) AS line_count
  FROM filtered f
  GROUP BY
    CASE p_group_by
      WHEN 'product' THEN f.product_name
      WHEN 'customer' THEN f.farm_name
      WHEN 'sales_rep' THEN f.rep_name
      WHEN 'month' THEN TO_CHAR(f.order_date, 'YYYY-MM')
      WHEN 'category' THEN COALESCE(f.category, 'Uncategorized')
      WHEN 'total' THEN 'All orders'
      ELSE f.product_name
    END,
    CASE p_group_by
      WHEN 'product' THEN f.product_id
      WHEN 'customer' THEN f.customer_id
      WHEN 'sales_rep' THEN f.salesman_id
      ELSE NULL
    END
  ORDER BY SUM(f.revenue) DESC;
END;
$function$;

CREATE OR REPLACE FUNCTION public._get_profitability_report_cost_impl_20261019(p_group_by text, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date)
 RETURNS TABLE(group_key text, total_revenue numeric, total_cost numeric, total_profit numeric, margin_pct numeric, order_count bigint, units_sold numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND is_active = true
      AND role IN ('admin', 'sales_rep')
  ) THEN
    RAISE EXCEPTION 'Access denied: admin or sales_rep role required';
  END IF;

  IF p_group_by NOT IN ('customer', 'product', 'month') THEN
    RAISE EXCEPTION 'Invalid p_group_by: % (expected customer, product, or month)', p_group_by;
  END IF;

  RETURN QUERY
  WITH filtered AS (
    SELECT
      CASE p_group_by
        WHEN 'customer' THEN COALESCE(c.farm_name, 'Unknown')
        WHEN 'product' THEN oi.product_name
        ELSE TO_CHAR(COALESCE(o.order_date, o.created_at::date), 'YYYY-MM')
      END AS grp,
      CASE WHEN p_group_by = 'customer' THEN o.customer_id END AS customer_id,
      o.id AS order_id,
      oi.total_units_needed AS quantity,
      -- (discount) the line's share of the standing discount on its live invoices, as the P&L counts it
      (ROUND(oi.total_price, 2) + public._order_item_standing_discount_20270109(oi.id)) AS revenue,
      -- Round each LINE to whole cents before aggregating, matching
      -- get_sales_detail_report and get_sales_summary_report. Summing unrounded
      -- line costs and rounding only the group total lets a fractional quantity
      -- with a sub-cent extended cost contribute a different number here than
      -- in the sibling reports, so the reports this migration is supposed to
      -- unify would disagree on profit and margin.
      ROUND(COALESCE(oi.cost_at_time_cents / 100.0, oi.cost_per_unit, 0) * oi.total_units_needed, 2) AS cost
    FROM public.order_items oi
    JOIN public.orders o ON o.id = oi.order_id
    LEFT JOIN public.customers c ON c.id = o.customer_id
    WHERE o.deleted_at IS NULL
      -- Same inclusion rule as every other order-basis report in this
      -- migration. An allowlist here would silently disagree with the sales
      -- reports and the dashboard whenever a new order status is introduced.
      AND o.status NOT IN ('cancelled', 'voided', 'draft')
      AND COALESCE(oi.pricing_pending, false) = false -- see UNPRICED RUSH LINES
      -- Same effective date the month grouping uses. Filtering on the raw
      -- o.order_date while grouping on the COALESCE would drop every order with
      -- a NULL order_date the moment a caller supplies a date range, so those
      -- orders would appear in the unfiltered report and silently vanish from a
      -- filtered one.
      AND (p_start_date IS NULL OR COALESCE(o.order_date, o.created_at::date) >= p_start_date)
      AND (p_end_date IS NULL OR COALESCE(o.order_date, o.created_at::date) <= p_end_date)
  ), grouped AS (
    SELECT
      f.grp,
      f.customer_id,
      ROUND(SUM(f.revenue)::numeric, 2) AS total_revenue,
      ROUND(SUM(f.cost)::numeric, 2) AS total_cost,
      ROUND(SUM(f.revenue - f.cost)::numeric, 2) AS total_profit,
      CASE
        WHEN SUM(f.revenue) > 0 THEN ROUND((SUM(f.revenue - f.cost) / SUM(f.revenue)) * 100, 1)
        ELSE 0::numeric
      END AS margin_pct,
      COUNT(DISTINCT f.order_id) AS order_count,
      ROUND(SUM(f.quantity)::numeric, 2) AS units_sold
    FROM filtered f
    GROUP BY f.grp, f.customer_id
  )
  SELECT
    CASE WHEN p_group_by = 'customer' AND COUNT(*) OVER (PARTITION BY g.grp) > 1
      THEN g.grp || ' (' ||
        CASE WHEN COUNT(*) OVER (PARTITION BY g.grp, LEFT(g.customer_id::text, 8)) > 1
          THEN g.customer_id::text
          ELSE COALESCE(LEFT(g.customer_id::text, 8), 'no account')
        END || ')'
      ELSE g.grp
    END AS group_key,
    g.total_revenue, g.total_cost, g.total_profit, g.margin_pct, g.order_count, g.units_sold
  FROM grouped g
  ORDER BY g.total_revenue DESC;
END;
$function$;

DO $postflight$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(t.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public._get_sales_summary_report_cost_impl_20261019(text,date,date,uuid,uuid[],uuid,text,integer)', ARRAY['postgres=X/postgres']),
      ('public.get_sales_summary_report(text,date,date,uuid,uuid[],uuid,text,integer)', ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres']),
      ('public._get_profitability_report_cost_impl_20261019(text,date,date)', ARRAY['postgres=X/postgres']),
      ('public.get_profitability_report(text,date,date)', ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres'])
    ) AS t(sig, acl)
    LEFT JOIN pg_proc p ON p.oid = to_regprocedure(t.sig)
   WHERE p.oid IS NULL
      OR p.proowner <> 'postgres'::regrole
      OR NOT p.prosecdef
      OR p.provolatile <> 's'
      OR p.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']
      OR p.proacl IS NULL
      OR NOT (p.proacl @> t.acl::aclitem[] AND p.proacl <@ t.acl::aclitem[]);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'POSTFLIGHT_REPORT_NUMBERS_FUNCTION_DRIFT: %', v_bad;
  END IF;
END
$postflight$;
