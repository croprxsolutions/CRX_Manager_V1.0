-- ============================================================================
-- 20270428170000_quote_per_acre_from_rate
-- A quote line's $/acre always comes from its rate, never from quantity ÷ acres (Mason 2026-12-14).
-- STATUS: NOT APPLIED. Main restamps at merge time.
-- ============================================================================
-- WHY: on a line whose quantity was typed by hand (calc_mode 'units_direct'), save_quote and the
--   rollover totals stored price_per_acre = price × quantity ÷ acres and oz_per_acre = quantity ÷ acres.
--   A grower who needs 47.9 gal but buys 50 gal (2.5 gal jugs) saw a higher $/acre on the quote and
--   PDF, and a 1-acre line with 2.5 gal showed 2.5 gal/acre of cost. Mason's rule: $/acre is price per
--   unit × rate, whatever quantity is bought; with no rate it is blank.
--
-- WHAT: one BEFORE INSERT OR UPDATE trigger on quote_items. For a 'units_direct' line only:
--     rate > 0: oz_per_acre    = ROUND(rate × rate-unit oz, 2)
--               price_per_acre = ROUND(price_per_unit × rate × rate-unit oz ÷ stock-unit oz, 2)
--               (the same formula save_quote already uses for 'rate_acres' lines)
--     no rate:  both NULL (blank)
--   Unit factors are looked up exactly as save_quote does (unit_conversions by lower-case unit, stock
--   unit COALESCE(inventory_unit, unit_size, 'Ea'), missing factor = 1). One trigger covers every
--   writer: save_quote's line UPDATE, _rollover_store_totals_20270417, duplicate and template copies.
--
-- NOT CHANGED: quantity, price_per_unit, total_price, profit, margin, quote totals, 'rate_acres' lines,
--   save_quote and rollover bodies, grants. Stored rows are not rewritten now: any quote's lines pick up
--   the new value at its next save (sent ones too, per Mason's "always from rate"); the PDF and email a
--   quote was already sent with keep the figure its version froze.
--
-- APPLY: as ONE transaction (the migration runner, or psql -1 with ON_ERROR_STOP).
-- ROLLBACK: scripts/smoke/quote-per-acre-from-rate-reverse.sql drops the trigger and function.
-- ============================================================================

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public._quote_item_per_acre_from_rate_20270428()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rate_oz numeric;
  v_inv_oz numeric;
BEGIN
  IF COALESCE(NEW.calc_mode, 'rate_acres') <> 'units_direct' THEN
    RETURN NEW;
  END IF;

  IF COALESCE(NEW.actual_rate, 0) <= 0 THEN
    NEW.oz_per_acre := NULL;
    NEW.price_per_acre := NULL;
    RETURN NEW;
  END IF;

  SELECT COALESCE(rc.factor_oz, 1), COALESCE(ic.factor_oz, 1)
    INTO v_rate_oz, v_inv_oz
    FROM public.products p
    LEFT JOIN public.unit_conversions rc ON LOWER(rc.unit) = LOWER(NEW.rate_unit)
    LEFT JOIN public.unit_conversions ic
      ON LOWER(ic.unit) = LOWER(COALESCE(p.inventory_unit, p.unit_size, 'Ea'))
   WHERE p.id = NEW.product_id;

  NEW.oz_per_acre := ROUND(NEW.actual_rate * COALESCE(v_rate_oz, 1), 2);
  NEW.price_per_acre := CASE
    WHEN COALESCE(v_inv_oz, 1) > 0
      THEN ROUND(COALESCE(NEW.price_per_unit, 0) * (NEW.actual_rate * COALESCE(v_rate_oz, 1) / COALESCE(v_inv_oz, 1)), 2)
    ELSE 0
  END;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public._quote_item_per_acre_from_rate_20270428() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trigger_d_quote_item_per_acre_from_rate ON public.quote_items;
CREATE TRIGGER trigger_d_quote_item_per_acre_from_rate
  BEFORE INSERT OR UPDATE ON public.quote_items
  FOR EACH ROW EXECUTE FUNCTION public._quote_item_per_acre_from_rate_20270428();

DO $postflight$
DECLARE
  v_fn regprocedure := to_regprocedure('public._quote_item_per_acre_from_rate_20270428()');
BEGIN
  IF v_fn IS NULL
     OR (SELECT prosecdef FROM pg_proc WHERE oid = v_fn)
     OR NOT ((SELECT proconfig FROM pg_proc WHERE oid = v_fn) @> ARRAY['search_path=public, pg_temp'])
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'QUOTE_PER_ACRE_FROM_RATE_POSTFLIGHT: function mode, search_path or grants';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'public.quote_items'::regclass
                    AND tgname = 'trigger_d_quote_item_per_acre_from_rate'
                    AND tgfoid = v_fn AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'QUOTE_PER_ACRE_FROM_RATE_POSTFLIGHT: trigger missing or disabled';
  END IF;
END
$postflight$;
