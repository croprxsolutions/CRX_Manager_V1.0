-- 20270502180000: Reports > Profitability > By Customer keeps customers that share a farm name apart (#2970).
--
-- WHY: _get_profitability_report_cost_impl_20261019 grouped 'customer' rows by COALESCE(c.farm_name, 'Unknown').
--   Farm names are not unique, so two accounts both called "Smith Farms" showed as one combined row (revenue,
--   profit and order count added together), and Reports.tsx pages the result by group_key, which it relies on
--   being unique.
--
-- CHANGE (this function's body only; signature, return columns, SECURITY DEFINER, search_path, owner and grants
--   unchanged, so the public wrapper get_profitability_report needs no change):
--   - 'customer' groups by the order's customer id, not the name.
--   - group_key stays the farm name when it is unique in the result. When two or more customers in the result share
--     a name, each gets a short tag: " (#<account number>)" when that account number is unique among them, otherwise
--     " (<customer id>)" (rare: every customer gets an account number by default). If a tagged label still equals
--     another farm's real name, both rows use the customer id. Every order has a customer
--     (orders.customer_id is NOT NULL), so the 'Unknown' label is only a fallback, kept so a label is never NULL.
--   - 'product' and 'month' rows are unchanged (customer id is NULL there, so their grouping is the same).
--
-- PINS: preflight pins the 20270117130000 body (a90588dd40003794cb44c87ee362ad12) and its header; postflight pins this
--   body (f2985c5cea914240c1e81978b7ac7fee). md5 over the CR-stripped source.
--
-- ROLLBACK (its own reviewed migration if needed): re-emit the 20270117130000 body of this function.
-- Proof: node scripts/smoke/prove-profitability-by-customer-id-real-schema.mjs

SET LOCAL lock_timeout = '5s';

DO $preflight$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('crx:public._get_profitability_report_cost_impl_20261019'));
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._get_profitability_report_cost_impl_20261019(text,date,date)')
         AND md5(replace(p.prosrc, chr(13), '')) = 'a90588dd40003794cb44c87ee362ad12'
         AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's'
         AND p.proacl = ARRAY['postgres=X/postgres']::aclitem[]
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]) <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
          AND proname = '_get_profitability_report_cost_impl_20261019') <> 1 THEN
    RAISE EXCEPTION 'PROFITABILITY_BY_CUSTOMER_ID_PREFLIGHT: _get_profitability_report_cost_impl_20261019 is not the reviewed 20270117130000 body (or this migration is already applied), or its header changed';
  END IF;
END;
$preflight$;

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
      -- #2970: a customer row is one customer account, not one farm name (names are not unique).
      CASE WHEN p_group_by = 'customer' THEN c.id END AS cust_id,
      CASE WHEN p_group_by = 'customer' THEN NULLIF(btrim(c.account_number), '') END AS cust_acct,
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
  ),
  grouped AS (
    SELECT
      f.grp,
      f.cust_id,
      MAX(f.cust_acct) AS cust_acct,
      ROUND(SUM(f.revenue)::numeric, 2) AS total_revenue,
      ROUND(SUM(f.cost)::numeric, 2) AS total_cost,
      ROUND(SUM(f.revenue - f.cost)::numeric, 2) AS total_profit,
      CASE
        WHEN SUM(f.revenue) > 0 THEN ROUND((SUM(f.revenue - f.cost) / SUM(f.revenue)) * 100, 1)
        ELSE 0::numeric
      END AS margin_pct,
      COUNT(DISTINCT f.order_id) AS order_count,
      ROUND(SUM(f.quantity)::numeric, 2) AS units_sold,
      SUM(f.revenue) AS revenue_sort
    FROM filtered f
    GROUP BY f.grp, f.cust_id
  ),
  counted AS (
    SELECT g.*,
           COUNT(*) OVER (PARTITION BY g.grp) AS name_n,
           COUNT(*) OVER (PARTITION BY g.grp, g.cust_acct) AS acct_n
    FROM grouped g
  ),
  labelled AS (
    SELECT c.*,
           -- A repeated name gets a short tag so each customer row has its own label (#2970).
           CASE
             WHEN p_group_by <> 'customer' OR c.name_n = 1 THEN c.grp
             WHEN c.cust_id IS NULL THEN 'Unknown'
             WHEN c.cust_acct IS NOT NULL AND c.acct_n = 1 THEN c.grp || ' (#' || c.cust_acct || ')'
             ELSE c.grp || ' (' || c.cust_id::text || ')'
           END AS label
    FROM counted c
  )
  SELECT
    -- A farm whose real name already looks like another farm's tag: both fall back to the customer id.
    CASE
      WHEN k.cust_id IS NOT NULL AND COUNT(*) OVER (PARTITION BY k.label) > 1
        THEN k.grp || ' (' || k.cust_id::text || ')'
      ELSE k.label
    END AS group_key,
    k.total_revenue,
    k.total_cost,
    k.total_profit,
    k.margin_pct,
    k.order_count,
    k.units_sold
  FROM labelled k
  ORDER BY k.revenue_sort DESC;
END;
$function$;

DO $postflight$
BEGIN
  IF (SELECT count(*) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public._get_profitability_report_cost_impl_20261019(text,date,date)')
         AND md5(replace(p.prosrc, chr(13), '')) = 'f2985c5cea914240c1e81978b7ac7fee'
         AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.provolatile = 's'
         AND p.proacl = ARRAY['postgres=X/postgres']::aclitem[]
         AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]) <> 1 THEN
    RAISE EXCEPTION 'PROFITABILITY_BY_CUSTOMER_ID_POSTFLIGHT: the new body or its header did not land as reviewed';
  END IF;
END;
$postflight$;
