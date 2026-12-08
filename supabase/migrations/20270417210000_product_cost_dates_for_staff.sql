-- =====================================================================================================
-- 20270417210000_product_cost_dates_for_staff.sql
--
-- WHAT: get_product_cost_dates(p_product_ids uuid[]) returns {product_id: 'YYYY-MM-DD' | null}, the
--   Central business date of each product's cost_updated_date, to an active admin, sales rep or office
--   user. Only the date the cost last changed: never the cost, margin or a price. Read-only.
--
-- WHY (Mason, 2026-12-06): beside each product a rep picks on a quote, order or invoice, a coloured dot
--   shows how old the cost is, so the rep knows a price may be out of date. products.cost_updated_date is
--   unreadable through the Data API for every role (20261022101000, cost and margin admin-only per Mason
--   2026-10-15). The date alone reveals no cost, so it is opened to the staff who sell, through this
--   SECURITY DEFINER function (the column privilege stays revoked, so an INVOKER function could not read
--   it). Drivers, applicators and entity recipients do not quote, order or invoice, and are refused.
--   Every active profile may read products (products_select), so these three roles are a subset; if
--   product reads ever narrow, narrow this function with them.
--   Contract: docs/plans/2026-12-06-cost-age-dot-CONTRACT.md.
--
-- ROLLBACK: DROP FUNCTION public.get_product_cost_dates(uuid[]); the deployed screens hide the dot when
--   the call fails.
-- =====================================================================================================

CREATE OR REPLACE FUNCTION public.get_product_cost_dates(p_product_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_out jsonb;
BEGIN
  -- is_admin / is_sales_rep / is_office each require an active profile.
  IF NOT (public.is_admin() OR public.is_sales_rep() OR public.is_office()) THEN
    RAISE EXCEPTION 'COST_DATES_NOT_ALLOWED: only admin, sales rep or office staff can see cost dates'
      USING ERRCODE = '42501';
  END IF;
  IF p_product_ids IS NULL OR cardinality(p_product_ids) = 0 THEN
    RETURN '{}'::jsonb;
  END IF;
  IF cardinality(p_product_ids) > 5000 THEN
    RAISE EXCEPTION 'COST_DATES_TOO_MANY_IDS: ask for at most 5000 products at a time';
  END IF;

  -- The Central calendar date only: the screen needs no time of day.
  SELECT jsonb_object_agg(p.id, to_char(p.cost_updated_date AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD'))
    INTO v_out
    FROM public.products p
   WHERE p.id = ANY(p_product_ids);
  RETURN COALESCE(v_out, '{}'::jsonb);
END;
$function$;

COMMENT ON FUNCTION public.get_product_cost_dates(uuid[]) IS
  'Date each product''s cost last changed (never the cost) for active admin, sales rep and office staff. Feeds the cost-age dot (2026-12-06).';

REVOKE ALL ON FUNCTION public.get_product_cost_dates(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_product_cost_dates(uuid[]) TO authenticated;

-- Proof: anon cannot execute it, authenticated can, and it is SECURITY DEFINER with a pinned search_path.
DO $proof$
DECLARE
  v_fn regprocedure := 'public.get_product_cost_dates(uuid[])'::regprocedure;
BEGIN
  IF has_function_privilege('anon', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'get_product_cost_dates: anon can execute it';
  END IF;
  IF NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'get_product_cost_dates: authenticated cannot execute it';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_fn AND prosecdef
                   AND proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION 'get_product_cost_dates: not SECURITY DEFINER with search_path public, pg_temp';
  END IF;
END
$proof$;
