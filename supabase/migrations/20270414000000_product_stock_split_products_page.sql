-- Split stock: an Office user whose Products page is turned off is refused (Sol round 7 HIGH on #2856).
--
-- WHY: _product_stock_split_actor (20270413200000) checks the role only. An Office user whose Products page an admin
-- turned off in Settings > Page Access could still preview and split from a page already open, or through the API.
-- #2835 deferred this check to the screen PR (#2856), which this ships with.
-- WHAT: the same helper plus one check: a non-admin caller with 'products' in profiles.denied_pages is refused with
-- STOCK_SPLIT_PRODUCTS_PAGE_OFF. Admins are unchanged (Settings clears an admin's denied pages). Both callers use this
-- helper: preview_product_stock_split once; split_product_stock at the start and again after it holds the caller's
-- profile row FOR SHARE, so a Page Access change that lands after that check waits for the split to commit.
-- Same signature, SECURITY DEFINER, volatility, search_path, owner and grants (none).
-- ROLLBACK: scripts/smoke/product-stock-split-products-page-reverse.sql restores the 20270413200000 body.

DO $preflight$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
      WHERE p.oid = to_regprocedure('public._product_stock_split_actor()'))
     IS DISTINCT FROM 'c068acb6e5d7234094eaebc976e5b9e4' THEN
    RAISE EXCEPTION 'PREFLIGHT_SPLIT_ACTOR_DRIFT: _product_stock_split_actor is not the 20270413200000 body';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public._product_stock_split_actor() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT (public.is_admin() OR public.is_office()) THEN
    RAISE EXCEPTION 'STOCK_SPLIT_ROLE_REQUIRED: only admins and Office may split stock';
  END IF;
  -- Settings > Page Access: Split stock lives on the Products page.
  IF NOT public.is_admin() AND EXISTS (
    SELECT 1 FROM public.profiles
     WHERE id = auth.uid() AND 'products' = ANY (COALESCE(denied_pages, ARRAY[]::text[]))
  ) THEN
    RAISE EXCEPTION 'STOCK_SPLIT_PRODUCTS_PAGE_OFF: your Products page is turned off in Page Access';
  END IF;
  RETURN auth.uid();
END;
$function$;
ALTER FUNCTION public._product_stock_split_actor() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_stock_split_actor() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

DO $postflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = to_regprocedure('public._product_stock_split_actor()')
       AND md5(replace(p.prosrc, chr(13), '')) = 'f05088dd42f5ab73737ef3955d90828b'
       AND p.prosecdef AND p.provolatile = 's' AND p.proconfig @> ARRAY['search_path=public, pg_temp']
       AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'POSTFLIGHT_SPLIT_ACTOR: the new _product_stock_split_actor body, settings or grants did not install';
  END IF;
END;
$postflight$;

NOTIFY pgrst, 'reload schema';
