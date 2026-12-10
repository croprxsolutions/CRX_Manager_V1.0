-- Split stock gets its own activity feed line (known issue 2026-12-01, tracked #2835).
--
-- WHY: a split was only visible in the feed through the large-stock-change rule (trg_inventory_significant_change):
-- a small split left no line at all and a big one showed as two generic "inventory changed" lines.
-- WHAT: an AFTER INSERT trigger on product_stock_splits writes one activity_feed row per split naming both products,
-- the quantity moved, the container count, the lot (if any) and the reason (cut to 200 characters, with "..." when cut), attributed to the person who did it.
-- It runs in the split's own transaction, so a refused or rolled-back split leaves no line, and an idempotent replay
-- (which inserts no split row) adds none. split_product_stock itself is not changed. The generic large-change lines
-- still appear for big splits, as for any other stock change.
-- No stock, ledger, cost or split record is written. ROLLBACK: scripts/smoke/product-stock-split-activity-feed-reverse.sql.
CREATE FUNCTION public.trg_product_stock_split_activity_feed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
BEGIN
  INSERT INTO public.activity_feed (event_type, description, performed_by, related_entity_type, related_entity_id)
  SELECT 'stock_split',
         format('Split stock: %s %s moved from %s to %s (%s containers)%s: %s',
                trim_scale(NEW.quantity), NEW.stock_unit, src.product_name, tgt.product_name, NEW.containers,
                COALESCE(', lot ' || NEW.lot_number, ''), CASE WHEN length(NEW.reason) > 200 THEN left(NEW.reason, 197) || '...' ELSE NEW.reason END),
         NEW.performed_by, 'product_stock_split', NEW.id
    FROM public.products src, public.products tgt
   WHERE src.id = NEW.source_product_id AND tgt.id = NEW.target_product_id;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.trg_product_stock_split_activity_feed() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.trg_product_stock_split_activity_feed() FROM PUBLIC, anon, authenticated, service_role, metabase_ro;

CREATE TRIGGER trg_product_stock_split_activity_feed
  AFTER INSERT ON public.product_stock_splits
  FOR EACH ROW EXECUTE FUNCTION public.trg_product_stock_split_activity_feed();
