-- #3211 (Mason, 2026-12-06, "Run review 7 + block bad units"): a product size's saved label maximum must use a unit
-- the rate check can read. The shared rate check (_product_rate_check_values, #2428) reads products.max_label_rate_unit
-- with _product_rate_max_unit after unit_fold_invisible; a unit it cannot read for any rate kind (litres, hectares,
-- a typo, or no unit at all) is refused here when the maximum or its unit is saved. A readable unit of another kind
-- (lb on a liquid) is still allowed: the rate check asks for an over-label reason for it.
-- Existing rows are not changed. The trigger fires only when the maximum or its unit actually changes, so other edits
-- to a size that already holds an unreadable unit still save; the pre-apply query in the record lists those rows.
-- Writes no rows.

CREATE FUNCTION public._product_label_max_unit_readable(p_unit text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT DISTINCT kind FROM public.product_rate_units) k
     CROSS JOIN LATERAL (SELECT public._product_rate_max_unit(public.unit_fold_invisible(p_unit), k.kind) AS parsed) m
      JOIN public.product_rate_units u ON u.code = m.parsed->>'unit'
     WHERE m.parsed->>'basis' IS NOT NULL);
$function$;
ALTER FUNCTION public._product_label_max_unit_readable(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._product_label_max_unit_readable(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public._products_label_max_unit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  IF NEW.max_label_rate > 0 AND NEW.max_label_rate < 'Infinity'::numeric
     AND (TG_OP = 'INSERT' OR NEW.max_label_rate IS DISTINCT FROM OLD.max_label_rate
          OR NEW.max_label_rate_unit IS DISTINCT FROM OLD.max_label_rate_unit)
     AND NOT public._product_label_max_unit_readable(NEW.max_label_rate_unit) THEN
    RAISE EXCEPTION 'PRODUCT_LABEL_MAX_UNIT_UNREADABLE: The maximum label rate unit "%" cannot be read. Use a unit such as fl oz/acre, pt/acre, qt/acre, gal/acre, lb/acre, dry oz/acre or fl oz/100 gal.',
      COALESCE(NEW.max_label_rate_unit, '')
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public._products_label_max_unit_guard() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._products_label_max_unit_guard() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER products_label_max_unit_guard
  BEFORE INSERT OR UPDATE OF max_label_rate, max_label_rate_unit ON public.products
  FOR EACH ROW EXECUTE FUNCTION public._products_label_max_unit_guard();
